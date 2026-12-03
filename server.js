import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import { GoogleGenAI } from "@google/genai";
import { FLORIDA_AIRPORTS, getAirport } from "./data/floridaAirports.js";
import { CANNED_SCENARIOS } from "./data/cannedScenarios.js";
import {
  assessDataFreshness,
  assessObservationCoverage,
  resolveRegionalObservation,
  buildDataQualitySummary,
} from "./services/dataFreshness.js";
import { fetchWeatherSnapshot } from "./services/weatherIngestion.js";
import {
  buildForecastFrames,
  inferLiveHazardZones,
  mergeActiveHazards,
} from "./engine/cloudAndHazardLayers.js";
import { buildPreflightFRAT } from "./engine/fratAutoFill.js";
import { classifyHoldingAndManeuvers } from "./engine/holdingAndManeuvers.js";
import { generateStatewideTimeline } from "./engine/statewideTimeline.js";
import { generateStatewideGrid } from "./engine/statewideGrid.js";
import { annotateHazardsForAltitude } from "./engine/weatherState.js";
import {
  buildAdvisoryNowcast,
  corroborateAdvisoryNowcast,
  summarizeNowcastValidation,
} from "./engine/nowcast.js";
import {
  AIRCRAFT_PRESETS,
  STORM_PRESETS,
  CLEAR_BASELINE_WEATHER,
  FLORIDA_STATIONS,
  DEFAULT_SIM_STEP_MINUTES,
  DEFAULT_ACTION_THRESHOLD,
  resolveAircraft,
  estimateAircraftResilience,
  computeSegmentRisk,
  evaluateCandidateAirports,
  simulateFlightTimeline,
  evaluateLowAltitudeBand,
} from "./engine/riskEngine.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const port = process.env.PORT || 8080;
const host = process.env.HOST || "0.0.0.0";

app.use(express.json());
app.get("/engine/weatherState.js", (req, res) => {
  res.type("text/javascript").sendFile(
    path.join(__dirname, "engine", "weatherState.js")
  );
});
app.use(express.static(path.join(__dirname, "public")));

const METAR_CACHE_TTL_MS = 5 * 60 * 1000;
let batchMetarCache = { fetchedAt: 0, data: null, snapshot: null };
let weatherSnapshotRequest = null;
const WEATHER_STATE_CACHE_TTL_MS = 5 * 60 * 1000;
const weatherStateCache = new Map();
const NOWCAST_SAMPLE_INTERVAL_MS = Math.max(
  5 * 60000,
  Number(process.env.NOWCAST_SAMPLE_INTERVAL_MS) || 10 * 60000
);
let nowcastSamplerStarted = false;

function startNowcastSampler() {
  if (nowcastSamplerStarted) return;
  nowcastSamplerStarted = true;
  const timer = setInterval(() => {
    getWeatherSnapshot().catch((error) =>
      console.warn(
        `[nowcast-sampler] snapshot failed: ${error?.message || error}`
      )
    );
  }, NOWCAST_SAMPLE_INTERVAL_MS);
  timer.unref?.();
}

async function getWeatherSnapshot() {
  startNowcastSampler();
  const now = Date.now();
  if (
    batchMetarCache.snapshot &&
    now - batchMetarCache.fetchedAt < METAR_CACHE_TTL_MS
  ) {
    return batchMetarCache.snapshot;
  }

  if (weatherSnapshotRequest) return weatherSnapshotRequest;
  weatherSnapshotRequest = (async () => {
    const snapshot = await fetchWeatherSnapshot();
    const data = Object.fromEntries(
      snapshot.metar.data.map((record) => [record.stationId || record.station, record])
    );
    batchMetarCache = { fetchedAt: Date.now(), data, snapshot };
    return snapshot;
  })();
  try {
    return await weatherSnapshotRequest;
  } finally {
    weatherSnapshotRequest = null;
  }
}

function getAirportWeather(snapshot) {
  const metars = Object.fromEntries(
    (snapshot?.metar?.data || []).map((record) => [record.stationId || record.station, record])
  );
  return Object.values(FLORIDA_AIRPORTS).map((airport) => {
    const observation = metars[airport.metar_station_id] || null;
    const coverage = assessObservationCoverage(
      airport,
      observation
        ? {
            lat: observation.lat ?? getAirport(observation.stationId)?.lat,
            lon: observation.lon ?? getAirport(observation.stationId)?.lon,
          }
        : null
    );
    const freshness = assessDataFreshness(
      "metar",
      observation?.observedAt || observation?.observedIso
    );
    const missingCriticalFields = observation
      ? ["wspd", "wgst", "wdir", "visib", "ceiling_ft"].filter(
          (field) => observation.weather?.[field] === null || observation.weather?.[field] === undefined
        )
      : ["observation"];
    return {
      ...airport,
      observation: observation
        ? {
            stationId: observation.stationId,
            observedAt: observation.observedAt,
            ageMinutes: observation.ageMinutes,
            freshnessState: freshness.freshnessState,
            source: observation.source,
            rawText: observation.rawOb,
            weather: observation.weather,
          }
        : null,
      coverage,
      missingCriticalFields,
      needsSafeHold:
        !observation ||
        freshness.needsSafeHold ||
        missingCriticalFields.length > 0 ||
        ["high", "unknown"].includes(coverage.spatialUncertainty),
    };
  });
}

function toFiniteNumber(value, fallback) {
  if (value === null || value === undefined || value === "") return fallback;
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    service: "Florida AAM Weather Risk Guard (Node.js + HTML)",
    available_aircraft: Object.keys(AIRCRAFT_PRESETS),
    aircraft_catalog: Object.entries(AIRCRAFT_PRESETS)
      .map(([key, aircraft]) => ({
        key,
        name: aircraft.name,
        rating: aircraft.rating || (aircraft.ifr_certified ? "IFR" : "VFR"),
        aircraft,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    aircraft_resilience: Object.fromEntries(
      Object.entries(AIRCRAFT_PRESETS).map(([key, aircraft]) => [
        key,
        estimateAircraftResilience(aircraft),
      ])
    ),
    available_storms: Object.keys(STORM_PRESETS),
    stations: FLORIDA_STATIONS,
  });
});

app.get("/api/live-zones", async (req, res) => {
  try {
    const snapshot = await getWeatherSnapshot();
    const metars = Object.fromEntries(
      snapshot.metar.data.map((record) => [record.stationId || record.station, record])
    );
    res.json({
      cached_at: new Date(batchMetarCache.fetchedAt).toISOString(),
      zones: FLORIDA_STATIONS,
      metars,
      airports: getAirportWeather(snapshot),
      products: {
        metar: { source: snapshot.metar.source, fetchedAt: snapshot.metar.fetchedAt, error: snapshot.metar.error || null },
        taf: { source: snapshot.taf.source, fetchedAt: snapshot.taf.fetchedAt, error: snapshot.taf.error || null },
        pirep: { source: snapshot.pirep.source, fetchedAt: snapshot.pirep.fetchedAt, error: snapshot.pirep.error || null },
        gairmet: { source: snapshot.gairmet.source, fetchedAt: snapshot.gairmet.fetchedAt, error: snapshot.gairmet.error || null },
        airsigmet: { source: snapshot.airsigmet.source, fetchedAt: snapshot.airsigmet.fetchedAt, error: snapshot.airsigmet.error || null },
      },
    });
  } catch (err) {
    console.error("[weather-state] request failed", {
      message: err?.message,
      stack: err?.stack,
      minute: req.query.minute,
    });
    res.status(503).json({ error: err.message, fallback: true });
  }
});

app.get("/api/airports", (req, res) => {
  res.json({
    airports: Object.values(FLORIDA_AIRPORTS)
      .sort((a, b) => a.name.localeCompare(b.name)),
  });
});
app.get("/api/canned-scenarios", (req, res) => {
  res.json({ scenarios: CANNED_SCENARIOS });
});

function compactGridTimeline(gridTimeline) {
  return (Array.isArray(gridTimeline) ? gridTimeline : []).map((frame) => ({
    time_minute: frame.time_minute,
    valid_at: frame.valid_at,
    gridCells: (frame.gridCells || []).map((cell) => [
      cell.lat,
      cell.lon,
      cell.halfSpacing,
      cell.status,
      cell.riskScore,
      cell.flightCategory,
      cell.coverage,
      cell.ceilingFt,
      cell.visibilitySm,
      cell.windKt,
      cell.gustKt,
      cell.crosswindKt,
      Boolean(cell.convective),
      cell.hazardType,
      cell.hazardReason,
      cell.altitudeRelevance,
      Boolean(cell.hazardAppliesAtAltitude),
      cell.hazardMinAltFt,
      cell.hazardMaxAltFt,
    ]),
    cloudCells: (frame.cloudCells || []).map((cell) => [
      cell.lat,
      cell.lon,
      cell.halfSpacing,
      cell.coverage,
      cell.ceilingFt,
      cell.cloudTopFt,
      cell.baseBand,
      cell.relation,
      cell.cruiseAltitudeFt,
      cell.status,
    ]),
  }));
}

app.get("/api/weather-state", async (req, res) => {
  try {
    const mode = String(req.query.mode || "live");
    const aircraftPreset =
      String(req.query.aircraft_preset || "regional_ctol");
    let placedWeatherEvents = [];
    if (typeof req.query.weather_events === "string") {
      try {
        const parsed = JSON.parse(req.query.weather_events);
        placedWeatherEvents = Array.isArray(parsed) ? parsed : [];
      } catch {
        placedWeatherEvents = [];
      }
    }
    if (mode === "live") placedWeatherEvents = [];
    let customAircraft = null;
    if (typeof req.query.custom_aircraft === "string") {
      try {
        customAircraft = JSON.parse(req.query.custom_aircraft);
      } catch {
        customAircraft = null;
      }
    }
    const cruiseAltitudeFt = Math.min(
      5000,
      Math.max(
        500,
        toFiniteNumber(req.query.cruise_altitude_ft, 1500)
      )
    );
    const gridSpacingDeg = Math.min(
      0.18,
      Math.max(
        0.045,
        toFiniteNumber(req.query.grid_spacing, 0.18)
      )
    );
    const requestedMinute =
      req.query.minute === undefined
        ? null
        : Math.min(
            90,
            Math.max(
              0,
              toFiniteNumber(req.query.minute, 0)
            )
          );
    const weatherStateKey = JSON.stringify({
      mode,
      aircraftPreset,
      customAircraft,
      placedWeatherEvents,
      cruiseAltitudeFt,
      gridSpacingDeg,
      minute: requestedMinute,
    });
    const cachedWeatherState =
      weatherStateCache.get(weatherStateKey);
    if (
      cachedWeatherState &&
      Date.now() - cachedWeatherState.cachedAt <
        WEATHER_STATE_CACHE_TTL_MS
    ) {
      return res.json(cachedWeatherState.payload);
    }
    const aircraft =
      resolveAircraft(
        aircraftPreset,
        customAircraft
      );
    const snapshot =
      mode === "calm"
        ? null
        : await getWeatherSnapshot();
    const metars = snapshot?.metar?.data || [];
    const tafs = snapshot?.taf?.data || [];
    const pireps = snapshot?.pirep?.data || [];
    const gairmets = snapshot?.gairmet?.data || [];
    const sigmets = snapshot?.airsigmet?.data || [];
    const radar = snapshot?.radar?.data || [];
    const inferredHazardZones = inferLiveHazardZones({
      metars,
      tafs,
      pireps,
      sigmets,
      gairmets: [...gairmets, ...radar],
    });
    const advisoryLikeZones = inferredHazardZones.filter((zone) =>
        (zone.sourceProducts || []).some((product) =>
          ["gairmet", "airsigmet", "mrms-radar"].includes(product)
        )
      );
    const nowcastZones = corroborateAdvisoryNowcast(
      buildAdvisoryNowcast(
      advisoryLikeZones,
      snapshot?.advisoryHistory || [],
      Date.now()
      ),
      { metars, pireps, now: Date.now() }
    );
    const nowcastValidation =
      summarizeNowcastValidation(nowcastZones);
    console.info("[weather-nowcast]", {
      advisory_tracks: nowcastZones.length,
      projected_tracks: nowcastZones.filter(
        (zone) => zone.projected === true
      ).length,
      corroborated_tracks: nowcastZones.filter(
        (zone) => zone.corroboration?.status === "corroborated"
      ).length,
      validation: nowcastValidation,
    });
    const nowcastById = new Map(
      nowcastZones.map((zone) => [
        `${zone.product}:${zone.sourceId || ""}`,
        zone,
      ])
    );
    const combinedHazardZones = annotateHazardsForAltitude(
      mergeActiveHazards({
        inferredZones: inferredHazardZones.map(
          (zone) =>
            nowcastById.get(`${zone.product}:${zone.sourceId || ""}`) ||
            zone
        ),
        placedEvents: placedWeatherEvents,
      }),
      cruiseAltitudeFt
    );
    const timeline = generateStatewideTimeline({
      metars,
      tafs,
      pireps,
      inferredZones: combinedHazardZones,
      aircraft,
      origin: { lat: 27.9889, lon: -82.0186 },
      destination: { lat: 28.4312, lon: -81.3081 },
    });
    const gridTimeline = generateStatewideGrid({
      metars,
      tafs,
      pireps,
      inferredZones: combinedHazardZones,
      aircraft,
      cruiseAltitudeFt,
      spacingDeg: gridSpacingDeg,
      startMinute:
        requestedMinute === null ? 0 : requestedMinute,
      endMinute: requestedMinute === null ? 90 : requestedMinute,
    });
    const resolvedCustom = customAircraft
      ? resolveAircraft("custom", customAircraft)
      : null;
    const catalogPresets = [
      ...Object.entries(AIRCRAFT_PRESETS).map(([key, preset]) => ({
        key,
        preset,
      })),
      ...(resolvedCustom
        ? [{
            key: aircraftPreset.startsWith("custom:")
              ? aircraftPreset
              : "custom",
            preset: resolvedCustom,
          }]
        : []),
    ];
    const statusFromAssessment = (assessment) =>
      assessment.status === "RED"
        ? "NO-GO"
        : assessment.status === "YELLOW"
          ? "CAUTION"
          : "GO";
    const aircraftCatalogTimeline = gridTimeline.map((frame) => {
      const catalog = catalogPresets.map(({ key, preset }) => {
        let highestScore = 0;
        let highestAssessment = null;
        for (const cell of frame.gridCells || []) {
          const assessment = evaluateLowAltitudeBand({
            aircraft: preset,
            cruiseAltitudeFt,
            visibilitySm: cell.visibilitySm,
            ceilingFt: cell.ceilingFt,
            gustKt: cell.gustKt,
            crosswindKt: cell.crosswindKt,
            convective: Boolean(cell.convective),
            hazardPenalty: cell.hazardPenalty,
          });
          if (assessment.score > highestScore) {
            highestScore = assessment.score;
            highestAssessment = assessment;
          }
        }
        return {
          key,
          name: preset.name,
          rating: preset.rating || (preset.ifrCapable || preset.ifr_certified ? "IFR" : "VFR"),
          riskScore: highestScore,
          status: highestAssessment
            ? statusFromAssessment(highestAssessment)
            : "GO",
          aircraft: preset,
        };
      });
      return {
        time_minute: frame.time_minute,
        catalog,
      };
    });
    const aircraftCatalog =
      aircraftCatalogTimeline.find((entry) =>
        entry.time_minute === (requestedMinute ?? 0)
      )?.catalog ||
      aircraftCatalogTimeline[0]?.catalog ||
      [];
    console.info("[weather-state] frame", {
      minute: requestedMinute,
      frameCount: gridTimeline.length,
      gridCellCount:
        gridTimeline[0]?.gridCells?.length ||
        0,
    });
    const weatherStatePayload = {
      minutes: 91,
      resolution: "1-minute",
      window: "t+0 through t+90",
      aircraft,
      cruiseAltitudeFt,
      gridCellCount: gridTimeline[0]?.gridCells?.length || 0,
      aircraftCatalog,
      aircraftCatalogTimeline,
      source: snapshot?.metar?.source || "canned-calm",
      fetchedAt: snapshot?.fetchedAt || null,
      inferredHazardZones: combinedHazardZones,
      nowcast_hazards: combinedHazardZones.filter(
        (zone) => zone.projected === true
      ),
      nowcast_validation: nowcastValidation,
      timeline,
      gridTimeline: compactGridTimeline(gridTimeline),
    };
    weatherStateCache.set(weatherStateKey, {
      cachedAt: Date.now(),
      payload: weatherStatePayload,
    });
    if (weatherStateCache.size > 32) {
      const oldestKey =
        weatherStateCache.keys().next().value;
      if (oldestKey) weatherStateCache.delete(oldestKey);
    }
    res.json(weatherStatePayload);
  } catch (err) {
    console.error("[weather-state] request failed", {
      message: err?.message,
      stack: err?.stack,
      minute: req.query.minute,
    });
    res.status(503).json({ error: err.message, fallback: true });
  }
});

app.get("/api/weather-products", async (req, res) => {
  try {
    const snapshot = await getWeatherSnapshot();
    res.json({
      fetchedAt: snapshot.fetchedAt,
      airports: getAirportWeather(snapshot),
      metars: snapshot.metar,
      tafs: snapshot.taf,
      pireps: snapshot.pirep,
      gairmets: snapshot.gairmet,
      airsigmets: snapshot.airsigmet,
    });
  } catch (err) {
    res.status(503).json({ error: err.message, fallback: true });
  }
});

app.post("/api/assess", async (req, res) => {
  const {
    aircraft_preset = "regional_ctol",
    custom_aircraft = null,
    storm_preset = "live",
    station = "KLAL",
    origin = null,
    destination = null,
    alternate = null,
    route_distance_nm = 35,
    flight_heading_deg = 65,
    data_age_minutes = 5,
    weather_events = [],
    step_minutes = DEFAULT_SIM_STEP_MINUTES,
    action_threshold = DEFAULT_ACTION_THRESHOLD,
    cruise_altitude_ft = 1500,
  } = req.body || {};

  const aircraft = resolveAircraft(aircraft_preset, custom_aircraft);
  const usesLiveZones = storm_preset === "live" || storm_preset === "hybrid";
  const safeDistanceNm = Math.max(1, toFiniteNumber(route_distance_nm, 35));
  const safeHeadingDeg = toFiniteNumber(flight_heading_deg, 65);
  const safeAgeMinutes = Math.max(0, toFiniteNumber(data_age_minutes, 5));
  const safeStepMinutes = Math.max(1, toFiniteNumber(step_minutes, DEFAULT_SIM_STEP_MINUTES));
  const safeActionThreshold = Math.min(
    100,
    Math.max(1, toFiniteNumber(action_threshold, DEFAULT_ACTION_THRESHOLD))
  );
  const safeCruiseAltitudeFt = Math.min(
    5000,
    Math.max(500, toFiniteNumber(cruise_altitude_ft, 1500))
  );
  const cleanStation =
    String(station || "KLAL")
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "") || "KLAL";
  const cleanAlternate =
    String(alternate || "")
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "") || null;

  let weather = CLEAR_BASELINE_WEATHER;
  let stormLabel = CLEAR_BASELINE_WEATHER.label;
  let effectiveAgeMinutes = safeAgeMinutes;
  let liveMeta = null;
  let liveMetarsByStation = null;
  let timelineLiveMetars = null;
  let tafsByStation = null;
  let weatherSnapshot = null;
  let inferredHazardZones = [];
  let effectiveWeatherEvents = Array.isArray(weather_events)
    ? weather_events.slice()
    : [];
  if (storm_preset === "live") effectiveWeatherEvents = [];

  if (usesLiveZones) {
    try {
      weatherSnapshot = await getWeatherSnapshot();
      liveMetarsByStation = Object.fromEntries(
        weatherSnapshot.metar.data.map((record) => [record.stationId || record.station, record])
      );
      tafsByStation = Object.fromEntries(
        weatherSnapshot.taf.data.map((record) => [record.stationId, record])
      );
      inferredHazardZones = inferLiveHazardZones({
        metars: weatherSnapshot.metar.data,
        tafs: weatherSnapshot.taf.data,
        pireps: weatherSnapshot.pirep.data,
        gairmets: [
          ...weatherSnapshot.gairmet.data,
          ...(weatherSnapshot.radar?.data || []),
        ],
        sigmets: weatherSnapshot.airsigmet.data,
      });
      inferredHazardZones = corroborateAdvisoryNowcast(
        buildAdvisoryNowcast(
          inferredHazardZones,
          weatherSnapshot.advisoryHistory || [],
          Date.now()
        ),
        {
          metars: weatherSnapshot.metar.data,
          pireps: weatherSnapshot.pirep.data,
          now: Date.now(),
        }
      );
      inferredHazardZones = annotateHazardsForAltitude(
        inferredHazardZones,
        safeCruiseAltitudeFt
      );
      const assessmentTime = Date.now();
      const inferredEvents = inferredHazardZones.filter(
        (zone) => zone.appliesAtAltitude !== false
      ).map((zone) => {
        const validFrom = Date.parse(zone.validFrom);
        const validTo = Date.parse(zone.validTo);
        const startMinute = Number.isFinite(validFrom)
          ? Math.max(0, Math.ceil((validFrom - assessmentTime) / 60000))
          : 0;
        const durationMinutes = Number.isFinite(validTo)
          ? Math.max(5, Math.floor((validTo - assessmentTime) / 60000) - startMinute)
          : 60;
        return {
          id: zone.id,
          presetKey:
            zone.hazardType.includes("convective") ||
            zone.hazardType.includes("turbulence")
              ? "medium"
              : "small",
          shape: "cylinder",
          strengthProfile: "uniform",
          lat: zone.lat,
          lon: zone.lon,
          headingDeg: zone.headingDeg ?? 0,
          speedKt: zone.speedKt ?? 0,
          startMinute,
          startRadiusNm: zone.radiusNm,
          endRadiusNm: zone.radiusNm,
          durationMinutes,
          radialDecayPerNm: 0,
          origin: "inferred-live",
          sourceReportIds: zone.sources,
          growthRateNmPerHour: zone.growthRateNmPerHour ?? 0,
          motionConfidence: zone.motionConfidence ?? 0,
          motionStatus: zone.motionStatus || "single snapshot",
        };
      });
      effectiveWeatherEvents = [
        ...effectiveWeatherEvents,
        ...inferredEvents,
      ];
      const airport = getAirport(cleanStation);
      const stationId = airport?.metar_station_id || cleanStation;
      const resolved = resolveRegionalObservation(
        airport || { lat: origin?.lat, lon: origin?.lon, metar_station_id: stationId, icao: cleanStation },
        liveMetarsByStation
      );
      const primary = resolved?.observation || liveMetarsByStation[stationId];
      if (!primary) {
        throw new Error(
          `METAR feed missing for ${cleanStation}; no fresh nearby reporting station is available within the 29-airport catalog.`
        );
      }
      timelineLiveMetars = {
        [resolved?.stationId || primary.stationId || primary.station || stationId]:
          primary,
      };
      weather = primary.weather;
      stormLabel =
        storm_preset === "hybrid"
          ? `Hybrid: Live Florida Zones + Custom Events (Ref: ${primary.station})`
          : `Live Florida METAR Zones (Ref: ${primary.station})`;
      effectiveAgeMinutes = primary.dataAgeMinutes;
      liveMeta = {
        station: primary.station,
        rawOb: primary.rawOb,
        observedIso: primary.observedIso,
        fetchedAtIso: new Date(batchMetarCache.fetchedAt).toISOString(),
        station_count: Object.keys(liveMetarsByStation).length,
        source: primary.source || weatherSnapshot.metar.source,
        airport: airport || null,
        mapped_station_id: stationId,
        freshness: assessDataFreshness("metar", primary.observedAt || primary.observedIso),
        regionalProxy: resolved?.regionalProxy === true,
        resolved_station_id: resolved?.stationId || primary.stationId || primary.station,
        distance_nm: resolved?.distanceNm ?? 0,
      };
    } catch (err) {
      const simulation = simulateFlightTimeline({
        aircraft,
        baselineWeather: null,
        liveMetarsByStation,
        tafsByStation,
        origin,
        destination,
        routeDistanceNm: safeDistanceNm,
        flightHeadingDeg: safeHeadingDeg,
        dataAgeMinutes: 999,
        weatherEvents: effectiveWeatherEvents,
        stepMinutes: safeStepMinutes,
        actionThreshold: safeActionThreshold,
        cruiseAltitudeFt: safeCruiseAltitudeFt,
      });

      const risk = computeSegmentRisk({
        aircraft,
        weather: null,
        routeDistanceNm: safeDistanceNm,
        flightHeadingDeg: safeHeadingDeg,
        dataAgeMinutes: 999,
        aircraftPos: origin,
        origin,
        destination,
        actionThreshold: safeActionThreshold,
        stepMinutes: safeStepMinutes,
        cruiseAltitudeFt: safeCruiseAltitudeFt,
      });
      const frats = buildPreflightFRAT({
        aircraft,
        origin,
        destination,
        alternate: cleanAlternate ? getAirport(cleanAlternate) : null,
        metarsByStation: {},
        liveMode: false,
        dataMode: "missing",
        weatherEventCount: effectiveWeatherEvents.length,
      });
      const maneuvers = classifyHoldingAndManeuvers({
        aircraft,
        risk,
        candidateAirports: [],
        dataMissing: true,
      });
      const dataQuality = buildDataQualitySummary({
        airports: Object.values(FLORIDA_AIRPORTS),
        metarSnapshot: null,
        tafSnapshot: null,
        pirepSnapshot: null,
        gairmetSnapshot: null,
        sigmetSnapshot: null,
      });

      return res.json({
        aircraft,
        is_simulated: false,
        storm_label: `Live METAR (${cleanStation}) Unavailable`,
        live_error: err.message,
        risk,
        simulation,
        preflight_frats: frats,
        maneuver_classification: maneuvers,
        dataQuality,
        weather_products: weatherSnapshot
          ? {
              source: weatherSnapshot.metar.source,
              fetchedAt: weatherSnapshot.fetchedAt,
              airports: getAirportWeather(weatherSnapshot),
            }
          : null,
      });
    }
  } else {
    weather = CLEAR_BASELINE_WEATHER;
    stormLabel = "Calm Corridor Baseline + Custom Weather Events";
  }

  const simulation = simulateFlightTimeline({
    aircraft,
    baselineWeather: weather,
    liveMetarsByStation,
    tafsByStation,
    origin,
    destination,
    routeDistanceNm: safeDistanceNm,
    flightHeadingDeg: safeHeadingDeg,
    dataAgeMinutes: effectiveAgeMinutes,
    weatherEvents: effectiveWeatherEvents,
    stepMinutes: safeStepMinutes,
    actionThreshold: safeActionThreshold,
    cruiseAltitudeFt: safeCruiseAltitudeFt,
  });

  const risk = simulation.whole_flight_worst_case
    ? simulation.whole_flight_worst_case.risk
    : simulation.worst_case
    ? simulation.worst_case.risk
    : computeSegmentRisk({
        aircraft,
        weather,
        routeDistanceNm: safeDistanceNm,
        flightHeadingDeg: safeHeadingDeg,
        dataAgeMinutes: effectiveAgeMinutes,
        aircraftPos: origin,
        origin,
        destination,
        liveMetarsByStation,
        actionThreshold: safeActionThreshold,
        stepMinutes: safeStepMinutes,
        cruiseAltitudeFt: safeCruiseAltitudeFt,
      });

  const calmMetarsByStation = usesLiveZones
    ? null
    : Object.fromEntries(
        Object.values(FLORIDA_AIRPORTS).map((airport) => [
          airport.metar_station_id,
          {
            station: airport.metar_station_id,
            stationId: airport.metar_station_id,
            source: "calm-baseline",
            observedAt: new Date().toISOString(),
            observedIso: new Date().toISOString(),
            lat: airport.lat,
            lon: airport.lon,
            weather: { ...CLEAR_BASELINE_WEATHER },
          },
        ])
      );
  const airportEvaluations = evaluateCandidateAirports({
    aircraft,
    position: origin,
    flightHeadingDeg: safeHeadingDeg,
    metarsByStation: liveMetarsByStation || calmMetarsByStation || {},
    tafs: weatherSnapshot?.taf?.data || [],
  });
  const forecastFrames = usesLiveZones
    ? buildForecastFrames({
        aircraft,
        timeline: simulation.timeline,
        tafs: weatherSnapshot?.taf?.data || [],
        pireps: weatherSnapshot?.pirep?.data || [],
        gairmets: weatherSnapshot?.gairmet?.data || [],
        airsigmets: weatherSnapshot?.airsigmet?.data || [],
        fetchedAt: weatherSnapshot?.fetchedAt,
        cruiseAltitudeFt: safeCruiseAltitudeFt,
      })
    : simulation.timeline.map((step) => {
        const score = Number(step.risk?.score || 0);
        const batteryPct =
          typeof aircraft.battery_range_nm === "number" &&
          aircraft.battery_range_nm > 0
            ? Number(
                Math.max(
                  0,
                  100 -
                    ((Number(step.flown_nm) || 0) /
                      aircraft.battery_range_nm) *
                      100
                ).toFixed(1)
              )
            : null;
        return {
          time_minute: step.time_minute,
          valid_at: new Date().toISOString(),
          status: score >= 80 ? "RED" : score >= 50 ? "YELLOW" : "GREEN",
          weather_source: step.weather_source,
          wind_kt: step.risk?.metrics?.wind_kt ?? null,
          gust_kt: step.risk?.metrics?.gust_kt ?? null,
          crosswind_kt: step.risk?.metrics?.crosswind_kt ?? null,
          visibility_sm: step.risk?.metrics?.vis_sm ?? null,
          ceiling_ft: step.risk?.metrics?.ceiling_ft ?? null,
          freshness_state: "canned-simulation",
          needsSafeHold: false,
          projected_battery_pct: batteryPct,
          active_hazards: Array.isArray(step.active_event_ids)
            ? step.active_event_ids.map((id) => ({
                product: "modeled-weather-cell",
                hazardType: id,
              }))
            : [],
          nearby_pireps: [],
          pirep_absence_is_clear_air_evidence: false,
        };
      });
  const dataQuality = buildDataQualitySummary({
    airports: Object.values(FLORIDA_AIRPORTS),
    metarSnapshot: weatherSnapshot?.metar || null,
    tafSnapshot: weatherSnapshot?.taf || null,
    pirepSnapshot: weatherSnapshot?.pirep || null,
    gairmetSnapshot: weatherSnapshot?.gairmet || null,
    sigmetSnapshot: weatherSnapshot?.airsigmet || null,
  });
  const selectedAlternateAirport = cleanAlternate
    ? getAirport(cleanAlternate)
    : airportEvaluations.find(
        (airport) =>
          airport.icao &&
          airport.icao !== origin?.code &&
          airport.icao !== destination?.code &&
          airport.viable
      ) || airportEvaluations[0] || null;
  const preflightFRAT = buildPreflightFRAT({
    aircraft,
    origin,
    destination,
    alternate: selectedAlternateAirport,
    metarsByStation: liveMetarsByStation || {},
    tafs: weatherSnapshot?.taf?.data || [],
    pireps: weatherSnapshot?.pirep?.data || [],
    gairmets: weatherSnapshot?.gairmet?.data || [],
    airsigmets: weatherSnapshot?.airsigmet?.data || [],
    forecastFrame:
      forecastFrames.length > 0
        ? forecastFrames[0]
        : null,
    candidateAirports: airportEvaluations,
    liveMode: usesLiveZones,
    dataMode: usesLiveZones ? "live" : "modeled",
    weatherEventCount: effectiveWeatherEvents.length,
  });
  const requiredWeatherDataMissing =
    usesLiveZones &&
    (
      String(risk.status || "").includes("SAFE DEFAULT") ||
      preflightFRAT.PAVE?.Environment?.factors?.some((factor) =>
        /unavailable|stale|expired/i.test(factor)
      )
    );
  const maneuverClassification = classifyHoldingAndManeuvers({
    aircraft,
    risk,
    forecastFrame:
      forecastFrames.length > 0
        ? forecastFrames[0]
        : null,
    candidateAirports: airportEvaluations,
    dataMissing: requiredWeatherDataMissing,
  });

  res.json({
    aircraft,
    is_simulated:
      !usesLiveZones ||
      effectiveWeatherEvents.some((event) => event.origin !== "inferred-live") ||
      (usesLiveZones && inferredHazardZones.length > 0),
    storm_label: stormLabel,
    live_meta: liveMeta,
    risk,
    simulation,
    preflight_frats: preflightFRAT,
    maneuver_classification: maneuverClassification,
    dataQuality,
    weather_products: usesLiveZones
      ? {
          source: weatherSnapshot?.metar?.source || "unavailable",
          fetchedAt: weatherSnapshot?.fetchedAt || null,
          airports: getAirportWeather(weatherSnapshot),
          forecast_frames: forecastFrames,
          candidate_airports: airportEvaluations,
          inferred_hazard_zones: inferredHazardZones,
          nowcast_validation:
            summarizeNowcastValidation(inferredHazardZones),
          dataQuality,
          product_status: Object.fromEntries(
            ["metar", "taf", "pirep", "gairmet", "airsigmet"].map((product) => [
              product,
              {
                source: weatherSnapshot?.[product]?.source || "unavailable",
                fetchedAt: weatherSnapshot?.[product]?.fetchedAt || null,
                error: weatherSnapshot?.[product]?.error || null,
              },
            ])
          ),
        }
      : {
          source: "canned-simulation",
          fetchedAt: null,
          airports: [],
          forecast_frames: forecastFrames,
          candidate_airports: airportEvaluations,
          product_status: {},
        },
  });
});

// AI boundary: this is the only model selection in the server. Gemini receives
// a compact copy of completed deterministic outputs and never selects routes,
// calculates risk, decides feasibility, or mutates simulation state.
const BRIEFING_MODELS = ["gemini-3.5-flash-lite"];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeApiKey(rawKey) {
  if (!rawKey || typeof rawKey !== "string") return "";
  return rawKey.trim().replace(/^["']|["']$/g, "");
}

function isTransientCapacityError(err) {
  const msg = String(err?.message || "").toLowerCase();
  const status = Number(err?.status || err?.code || 0);
  return (
    status === 503 ||
    status === 429 ||
    msg.includes("503") ||
    msg.includes("high demand") ||
    msg.includes("overloaded") ||
    msg.includes("unavailable") ||
    msg.includes("429") ||
    msg.includes("resource_exhausted")
  );
}

function briefingText(value, maxLength = 240) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function briefingNumber(value) {
  return typeof value === "number" && Number.isFinite(value)
    ? Number(value.toFixed(2))
    : null;
}

function compactBriefingMetrics(metrics) {
  const fields = [
    "wind_kt",
    "gust_kt",
    "crosswind_kt",
    "headwind_kt",
    "vis_sm",
    "ceiling_ft",
    "current_battery_pct",
    "arrival_battery_pct",
    "data_age_minutes",
  ];
  return Object.fromEntries(
    fields.map((field) => [field, briefingNumber(metrics?.[field])])
  );
}

function compactBriefingAssessment(input) {
  const risk = input.risk || {};
  const current = input.current_conditions || null;
  const position = current?.aircraft_position || {};
  const aircraft = input.aircraft || {};
  const optimal = risk.optimal_decision || {};
  const overallRisk = input.overall_risk || {};
  const weatherProducts = input.weather_products || null;
  const frat = input.preflight_frats || null;
  const maneuvers = input.maneuver_classification || null;
  const dataQuality = input.dataQuality || null;

  return {
    aircraft: {
      name: briefingText(aircraft.name, 100) || "Aircraft",
      cruise_speed_kt: briefingNumber(aircraft.cruise_speed_kt),
      battery_range_nm: briefingNumber(aircraft.battery_range_nm),
      min_reserve_pct: briefingNumber(aircraft.min_reserve_pct),
      max_gust_kt: briefingNumber(aircraft.max_gust_kt),
      max_crosswind_kt: briefingNumber(aircraft.max_crosswind_kt),
      ifr_certified: Boolean(aircraft.ifr_certified),
    },
    storm_label: briefingText(input.storm_label, 120) || "weather scenario",
    simulation: {
      action_threshold: briefingNumber(input.simulation?.action_threshold),
      total_flight_minutes: briefingNumber(
        input.simulation?.total_flight_minutes
      ),
      route: briefingText(input.simulation?.route, 160),
      cruise_altitude_ft: briefingNumber(
        input.simulation?.cruise_altitude_ft
      ),
      average_risk: briefingNumber(input.simulation?.average_risk),
      peak_risk: briefingNumber(input.simulation?.peak_risk),
      peak_minute: briefingNumber(input.simulation?.peak_minute),
      main_hazards: Array.isArray(input.simulation?.main_hazards)
        ? input.simulation.main_hazards
            .slice(0, 6)
            .map((hazard) => briefingText(hazard, 80))
        : [],
      active_maneuver: briefingText(
        input.simulation?.active_maneuver,
        120
      ),
    },
    overall_risk: {
      score: briefingNumber(overallRisk.score),
      status: briefingText(overallRisk.status, 40),
      scope: "worst-case whole-flight assessment",
    },
    scoped_risk: {
      current_corridor_risk: briefingNumber(
        input.scoped_risk?.current_corridor_risk
      ),
      current_corridor_status: briefingText(
        input.scoped_risk?.current_corridor_status,
        40
      ),
      whole_flight_peak_risk: briefingNumber(
        input.scoped_risk?.whole_flight_peak_risk
      ),
      frat_score: briefingNumber(input.scoped_risk?.frat_score),
      frat_status: briefingText(input.scoped_risk?.frat_status, 40),
    },
    current_conditions: current
      ? {
          time_minute: briefingNumber(current.time_minute),
          flown_nm: briefingNumber(current.flown_nm),
          aircraft_heading_deg: briefingNumber(
            current.aircraft_heading_deg
          ),
          aircraft_position: {
            lat: briefingNumber(position.lat),
            lon: briefingNumber(position.lon),
          },
          active_events: Array.isArray(current.active_events)
            ? current.active_events.slice(0, 8).map((event) => ({
                event_id: briefingText(event?.event_id, 80),
                distance_nm: briefingNumber(event?.distance_nm),
                radius_nm: briefingNumber(event?.radius_nm),
                intensity: briefingNumber(event?.intensity),
              }))
            : [],
          weather_source: briefingText(current.weather_source, 200),
          metrics: compactBriefingMetrics(current.metrics),
        }
      : null,
    risk: {
      score: briefingNumber(risk.score),
      status: briefingText(risk.status, 40),
      action: briefingText(risk.action, 500),
      triggers: Array.isArray(risk.triggers)
        ? risk.triggers
            .slice(0, 8)
            .map((trigger) => briefingText(trigger, 120))
        : [],
      metrics: compactBriefingMetrics(risk.metrics),
      optimal_decision: optimal.title
        ? {
            title: briefingText(optimal.title, 120),
            kind: briefingText(optimal.kind, 40),
            reason: briefingText(optimal.reason, 240),
          }
        : null,
      pilot_options: Array.isArray(risk.pilot_options)
        ? risk.pilot_options.slice(0, 8).map((option) => ({
            title: briefingText(option?.title, 120),
            feasible: option?.feasible === true,
            extra_distance_nm: briefingNumber(option?.extra_distance_nm),
            extra_minutes: briefingNumber(option?.extra_minutes),
            resulting_battery_pct: briefingNumber(
              option?.resulting_battery_pct
            ),
            detail: briefingText(option?.detail, 240),
            expected_average_risk: briefingNumber(option?.expected_average_risk),
            expected_peak_risk: briefingNumber(option?.expected_peak_risk),
            risk_margin_below_threshold: briefingNumber(
              option?.risk_margin_below_threshold
            ),
          }))
        : [],
    },
    weather_products: weatherProducts
      ? {
          source: briefingText(weatherProducts.source, 40),
          product_status: Object.fromEntries(
            Object.entries(weatherProducts.product_status || {}).map(
              ([product, state]) => [
                briefingText(product, 20),
                {
                  source: briefingText(state?.source, 40),
                  fetchedAt: briefingText(state?.fetchedAt, 40),
                  error: briefingText(state?.error, 120),
                },
              ]
            )
          ),
          current_frame: weatherProducts.current_frame
            ? {
                time_minute: briefingNumber(weatherProducts.current_frame.time_minute),
                valid_at: briefingText(weatherProducts.current_frame.valid_at, 40),
                status: briefingText(weatherProducts.current_frame.status, 20),
                weather_source: briefingText(weatherProducts.current_frame.weather_source, 60),
                wind_kt: briefingNumber(weatherProducts.current_frame.wind_kt),
                gust_kt: briefingNumber(weatherProducts.current_frame.gust_kt),
                visibility_sm: briefingNumber(weatherProducts.current_frame.visibility_sm),
                ceiling_ft: briefingNumber(weatherProducts.current_frame.ceiling_ft),
                freshness_state: briefingText(
                  weatherProducts.current_frame.freshness_state,
                  20
                ),
                needsSafeHold: weatherProducts.current_frame.needsSafeHold === true,
                nearby_pireps: Array.isArray(
                  weatherProducts.current_frame.nearby_pireps
                )
                  ? weatherProducts.current_frame.nearby_pireps.slice(0, 5).map((report) => ({
                      hazardType: briefingText(report?.hazardType, 40),
                      altitudeFt: briefingNumber(report?.altitudeFt),
                    }))
                  : [],
                active_hazards: Array.isArray(
                  weatherProducts.current_frame.active_hazards
                )
                  ? weatherProducts.current_frame.active_hazards.slice(0, 5).map((hazard) => ({
                      product: briefingText(hazard?.product, 20),
                      hazardType: briefingText(hazard?.hazardType, 40),
                      minAltFt: briefingNumber(hazard?.minAltFt),
                      maxAltFt: briefingNumber(hazard?.maxAltFt),
                      vertical_match: briefingText(hazard?.vertical_match, 80),
                    }))
                  : [],
                pirep_absence_is_clear_air_evidence: false,
              }
            : null,
          candidate_airports: Array.isArray(weatherProducts.candidate_airports)
            ? weatherProducts.candidate_airports.slice(0, 6).map((airport) => ({
                icao: briefingText(airport?.icao, 8),
                viable: airport?.viable === true,
                distance_nm: briefingNumber(airport?.distance_nm),
                estimated_flight_minutes: briefingNumber(
                  airport?.estimated_flight_minutes
                ),
                projected_arrival_battery_pct: briefingNumber(
                  airport?.projected_arrival_battery_pct
                ),
                freshness_state: briefingText(airport?.freshness_state, 20),
                observation_station: briefingText(airport?.observation_station, 8),
                observation_distance_nm: briefingNumber(
                  airport?.observation_distance_nm
                ),
                spatial_uncertainty: briefingText(
                  airport?.spatial_uncertainty,
                  20
                ),
                needsSafeHold: airport?.needsSafeHold === true,
                failed_checks: Array.isArray(airport?.failed_checks)
                  ? airport.failed_checks.slice(0, 8).map((check) => briefingText(check, 40))
                  : [],
                unmodeled_checks_required: Array.isArray(
                  airport?.unmodeled_checks_required
                )
                  ? airport.unmodeled_checks_required
                      .slice(0, 8)
                      .map((check) => briefingText(check, 60))
                  : [],
              }))
            : [],
        }
      : null,
    preflight_frats: frat
      ? {
          overall_score: briefingNumber(frat.overall_score),
          status: briefingText(frat.status, 20),
          safe_to_continue: frat.safe_to_continue === true,
          origin: frat.origin,
          destination: frat.destination,
          alternate: frat.alternate,
          PAVE: Object.fromEntries(
            Object.entries(frat.PAVE || {}).map(([category, value]) => [
              category,
              {
                status: briefingText(value?.status, 20),
                score: briefingNumber(value?.score),
                factors: Array.isArray(value?.factors)
                  ? value.factors.slice(0, 6).map((factor) => briefingText(factor, 160))
                  : [],
              },
            ])
          ),
          data_caveats: frat.data_caveats || null,
        }
      : null,
    maneuver_classification: maneuvers
      ? {
          overall_status: briefingText(maneuvers.overall_status, 40),
          classifications: Array.isArray(maneuvers.classifications)
            ? maneuvers.classifications.slice(0, 10).map((maneuver) => ({
                id: briefingText(maneuver.id, 80),
                title: briefingText(maneuver.title, 120),
                kind: briefingText(maneuver.kind, 40),
                bucket: briefingText(maneuver.bucket, 40),
                feasible: maneuver.feasible === true,
                reason: briefingText(maneuver.reason, 240),
                extra_distance_nm: briefingNumber(maneuver.extra_distance_nm),
                extra_minutes: briefingNumber(maneuver.extra_minutes),
                resulting_battery_pct: briefingNumber(
                  maneuver.resulting_battery_pct
                ),
                battery_estimated: maneuver.battery_estimated === true,
                holding_profile: maneuver.holding_profile || null,
              }))
            : [],
          not_modeled: Array.isArray(maneuvers.not_modeled)
            ? maneuvers.not_modeled
            : [],
        }
      : null,
    dataQuality: dataQuality
      ? {
          overall: briefingText(dataQuality.overall, 20),
          reasons: Array.isArray(dataQuality.reasons)
            ? dataQuality.reasons.slice(0, 12).map((reason) => ({
                type: briefingText(reason.type, 20),
                stationId: briefingText(reason.stationId, 12),
                status: briefingText(reason.status, 20),
                ageMinutes: briefingNumber(reason.ageMinutes),
                regionalProxy: reason.regionalProxy === true,
                proxyStationId: briefingText(reason.proxyStationId, 12),
                distanceNm: briefingNumber(reason.distanceNm),
              }))
            : [],
        }
      : null,
  };
}

function buildFallbackBriefing(assessment) {
  const { aircraft, risk, storm_label } = assessment;
  const triggersText =
    Array.isArray(risk.triggers) && risk.triggers.length > 0
      ? `Triggers: ${risk.triggers.join("; ")}.`
      : "No hazard thresholds exceeded.";
  const optimalText = risk.optimal_decision
    ? ` Optimal choice: ${risk.optimal_decision.title} (${risk.optimal_decision.reason}).`
    : "";
  const current = assessment.current_conditions;
  const metrics = current?.metrics || risk.metrics;
  const currentText = current
    ? ` At T+${current.time_minute ?? "?"}m, modeled conditions are wind ${metrics.wind_kt ?? "unavailable"} kt, gust ${metrics.gust_kt ?? "unavailable"} kt, crosswind ${metrics.crosswind_kt ?? "unavailable"} kt, visibility ${metrics.vis_sm ?? "unavailable"} sm, ceiling ${metrics.ceiling_ft ?? "unavailable"} ft, and battery ${metrics.current_battery_pct ?? "unavailable"}%.`
    : "";
  const wholeFlightText =
    assessment.simulation?.peak_risk !== null
      ? ` Whole-flight summary for ${assessment.simulation.route || "the route"} at ${assessment.simulation.cruise_altitude_ft ?? "?"} ft MSL: average risk ${assessment.simulation.average_risk ?? "?"}/100, peak risk ${assessment.simulation.peak_risk}/100 at T+${assessment.simulation.peak_minute ?? "?"}m. ${assessment.simulation.main_hazards?.length ? `Main modeled hazards: ${assessment.simulation.main_hazards.join(", ")}.` : ""} ${assessment.simulation.active_maneuver ? `Active maneuver: ${assessment.simulation.active_maneuver}.` : ""}`
      : "";
  const scopedRisk = assessment.scoped_risk || {};
  const scopedRiskText =
    scopedRisk.current_corridor_risk !== null &&
    scopedRisk.current_corridor_risk !== undefined
      ? ` Scope check: current/corridor risk ${scopedRisk.current_corridor_risk}/100 (${scopedRisk.current_corridor_status || "status unavailable"}); whole-flight peak risk ${scopedRisk.whole_flight_peak_risk ?? "unavailable"}/100; FRAT ${scopedRisk.frat_score ?? "unavailable"}/100 (${scopedRisk.frat_status || "status unavailable"}). These are separate deterministic measures.`
      : "";
  const eventsText =
    current?.active_events?.length > 0
      ? ` Active modeled cells: ${current.active_events
          .map(
            (event) =>
              `${event.event_id} (${event.distance_nm ?? "?"} nm from center)`
          )
          .join(", ")}.`
      : "";
  const overallText =
    assessment.overall_risk?.score !== null &&
    assessment.overall_risk?.score !== undefined
      ? ` Whole-flight worst-case assessment is ${assessment.overall_risk.score}/100 (${assessment.overall_risk.status || "status unavailable"}); it is separate from the current timeline entry.`
      : "";
  const weatherProducts = assessment.weather_products;
  const frame = weatherProducts?.current_frame;
  const forecastText = frame
    ? ` At T+${frame.time_minute ?? "?"}m, forecast status is ${frame.status || "unavailable"} with ${frame.freshness_state || "unknown"} data; projected ceiling ${frame.ceiling_ft ?? "unavailable"} ft and visibility ${frame.visibility_sm ?? "unavailable"} SM.`
    : "";
  const viableAirports = Array.isArray(weatherProducts?.candidate_airports)
    ? weatherProducts.candidate_airports.filter((airport) => airport.viable)
    : [];
  const airportsText = viableAirports.length
    ? ` Modeled viable airport candidates: ${viableAirports
        .slice(0, 4)
        .map(
          (airport) =>
            `${airport.icao} at ${airport.distance_nm ?? "?"} NM with ${airport.projected_arrival_battery_pct ?? "?"}% projected arrival battery; METAR ${airport.observation_station || "unknown"} is ${airport.observation_distance_nm ?? "?"} NM away (${airport.spatial_uncertainty || "unknown"} uncertainty)`
        )
        .join(", ")}. Verify each candidate's runway, NOTAMs, lighting, and services separately.`
    : " No candidate airport passed all modeled checks; missing or stale safety data is not treated as nominal.";
  const productSources = Object.entries(weatherProducts?.product_status || {})
    .map(([product, state]) => `${product}=${state.source || "unknown"}`)
    .join(", ");
  const productSourceText = productSources
    ? ` Product sources: ${productSources}.`
    : "";
  const hazardText =
    frame?.active_hazards?.length > 0
      ? ` The T+ frame has ${frame.active_hazards.length} active hazard intersection(s) with deterministic altitude relevance: ${frame.active_hazards
          .slice(0, 3)
          .map((hazard) =>
            `${hazard.hazardType || hazard.product || "hazard"} (${hazard.vertical_match || "altitude relevance unavailable"})`
          )
          .join("; ")}.`
      : "";
  const pirepText = frame
    ? ` Nearby PIREPs: ${frame.nearby_pireps?.length || 0}; no PIREP does not prove smooth or clear air.`
    : "";
  const dataQuality = assessment.dataQuality;
  const qualityText =
    dataQuality?.reasons?.length > 0
      ? ` Data quality: ${dataQuality.reasons
          .slice(0, 8)
          .map((reason) =>
            `${reason.type}${reason.stationId ? ` ${reason.stationId}` : ""}: ${reason.status}${reason.ageMinutes !== null && reason.ageMinutes !== undefined ? ` (${reason.ageMinutes} min)` : ""}${reason.regionalProxy ? ` via proxy ${reason.proxyStationId} ${reason.distanceNm ?? "?"} NM away` : ""}`
          )
          .join("; ")}.`
      : "";
  const frat = assessment.preflight_frats;
  const fratText = frat
    ? ` Preflight FRAT: ${frat.status} (${frat.overall_score}/100), with PAVE pilot ${frat.PAVE?.Pilot?.status || "unknown"}, aircraft ${frat.PAVE?.Aircraft?.status || "unknown"}, environment ${frat.PAVE?.Environment?.status || "unknown"}, and external ${frat.PAVE?.External?.status || "unknown"}.`
    : "";
  const maneuvers = assessment.maneuver_classification;
  const maneuverText = maneuvers?.classifications?.length
    ? ` Maneuver buckets: ${maneuvers.classifications
        .slice(0, 5)
        .map((item) => `${item.title} = ${item.bucket}`)
        .join("; ")}.`
    : "";

  return (
    `${aircraft.name} scored ${risk.score}/100 (${risk.status}) under "${storm_label}".` +
    `${wholeFlightText}${scopedRiskText}${currentText}${eventsText}${overallText}${forecastText}${productSourceText}${hazardText}${pirepText}${qualityText}${fratText}${maneuverText}${airportsText} ` +
    `${triggersText} Recommended action: ${risk.action}${optimalText} ` +
    `Human pilot/operator approval is required before dispatch.`
  );
}

/**
 * Downstream summarizer endpoint.
 *
 * Required input is an assessment already produced by the deterministic
 * engine. The endpoint sanitizes that payload, creates a deterministic
 * fallback briefing first, and only then asks Gemini to rephrase it.
 */
// Downstream summarizer endpoint for reviewers and code readers:
// deterministic assessment in, compact plain-English wording out.
app.post("/api/briefing", async (req, res) => {
  const input = req.body?.assessment;
  if (!input?.risk || typeof input.risk !== "object") {
    return res.status(400).json({ error: "Missing assessment payload." });
  }

  const assessment = compactBriefingAssessment(input);
  const fallbackBriefing = buildFallbackBriefing(assessment);
  const apiKey = normalizeApiKey(process.env.GEMINI_API_KEY);

  if (!apiKey) {
    return res.json({
      briefing: fallbackBriefing,
      source: "deterministic-fallback",
    });
  }

  const ai = new GoogleGenAI({ apiKey });
  const prompt = [
    "You are an aviation safety assistant summarizing a deterministic flight risk calculation for an AAM or GA flight dispatcher/pilot.",
    "Summarize only the deterministic assessment below. Do NOT calculate, infer, rank, or change any score, status, route, altitude, or recommendation. Preserve every supplied number exactly and always label scope: current/corridor risk, route-lookahead exposure, whole-flight peak, and FRAT score are separate measures. Never combine them into a single GO/NO-GO claim. If a field is unavailable, say unavailable. Keep the response concise: current risk, route and whole-flight peaks, deterministic recommendation, weather freshness, and required caveats. Distinguish observed weather, regional proxies, and forecasts. Never describe absent PIREPs as proof of clear air. Human pilot approval is required.",
    JSON.stringify(assessment),
  ].join("\n");

  for (const model of BRIEFING_MODELS) {
    for (let retry = 0; retry < 2; retry++) {
      try {
        const responsePromise =
          ai.models.generateContent({
            model,
            contents: prompt,
          });
        const timeoutPromise =
          new Promise((_, reject) =>
            setTimeout(
              () => reject(
                new Error("Gemini briefing request timed out")
              ),
              12000
            )
          );
        const response =
          await Promise.race([
            responsePromise,
            timeoutPromise,
          ]);

        if (response?.text) {
          return res.json({
            briefing: response.text.trim(),
            source: model,
          });
        }
      } catch (err) {
        const errorMsg = err?.message || String(err);

        if (
          errorMsg.includes("API_KEY_INVALID") ||
          errorMsg.includes("401") ||
          errorMsg.includes("403")
        ) {
          console.warn(
            "[briefing] Gemini authentication or permission failure; serving deterministic fallback."
          );
          return res.json({
            briefing: fallbackBriefing,
            source: "deterministic-fallback",
          });
        }

        if (isTransientCapacityError(err) && retry === 0) {
          const jitterMs = 350 + Math.floor(Math.random() * 400);
          await sleep(jitterMs);
          continue;
        }
        console.warn(
          `[briefing] Gemini request failed for ${model}; serving deterministic fallback.`
        );
        break;
      }
    }
  }

  return res.json({
    briefing: fallbackBriefing,
    source: "deterministic-fallback",
  });
});

process.on("unhandledRejection", (error) => {
  console.error("[process] unhandledRejection", error);
});

process.on("uncaughtException", (error) => {
  console.error("[process] uncaughtException", error);
});

app.listen(port, host, () => {
  console.log(`Florida AAM Weather Guard running at http://${host}:${port}`);
  setTimeout(() => {
    getWeatherSnapshot()
      .then(() => console.log("[startup] live weather snapshot preloaded"))
      .catch((error) =>
        console.warn(`[startup] live weather preload failed: ${error?.message || error}`)
      );
  }, 1000);
});