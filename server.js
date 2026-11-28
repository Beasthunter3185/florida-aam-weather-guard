import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import { GoogleGenAI } from "@google/genai";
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
  simulateFlightTimeline,
  fetchLiveMetar,
  fetchLiveMetars,
} from "./riskEngine.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const port = process.env.PORT || 8080;
const host = process.env.HOST || "127.0.0.1";

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const METAR_CACHE_TTL_MS = 5 * 60 * 1000;
let batchMetarCache = { fetchedAt: 0, data: null };

async function getCachedFloridaMetars() {
  const now = Date.now();
  if (batchMetarCache.data && now - batchMetarCache.fetchedAt < METAR_CACHE_TTL_MS) {
    return batchMetarCache.data;
  }
  const data = await fetchLiveMetars(Object.keys(FLORIDA_STATIONS));
  batchMetarCache = { fetchedAt: now, data };
  return data;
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
    const metars = await getCachedFloridaMetars();
    res.json({
      cached_at: new Date(batchMetarCache.fetchedAt).toISOString(),
      zones: FLORIDA_STATIONS,
      metars,
    });
  } catch (err) {
    res.status(502).json({ error: err.message });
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
    route_distance_nm = 35,
    flight_heading_deg = 65,
    data_age_minutes = 5,
    weather_events = [],
    step_minutes = DEFAULT_SIM_STEP_MINUTES,
    action_threshold = DEFAULT_ACTION_THRESHOLD,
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
  const cleanStation =
    String(station || "KLAL")
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "") || "KLAL";

  let weather = CLEAR_BASELINE_WEATHER;
  let stormLabel = CLEAR_BASELINE_WEATHER.label;
  let effectiveAgeMinutes = safeAgeMinutes;
  let liveMeta = null;
  let liveMetarsByStation = null;

  if (usesLiveZones) {
    try {
      liveMetarsByStation = await getCachedFloridaMetars();
      const primary =
        liveMetarsByStation[cleanStation] || (await fetchLiveMetar(cleanStation));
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
      };
    } catch (err) {
      const simulation = simulateFlightTimeline({
        aircraft,
        baselineWeather: null,
        liveMetarsByStation: null,
        origin,
        destination,
        routeDistanceNm: safeDistanceNm,
        flightHeadingDeg: safeHeadingDeg,
        dataAgeMinutes: 999,
        weatherEvents: weather_events,
        stepMinutes: safeStepMinutes,
        actionThreshold: safeActionThreshold,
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
      });

      return res.json({
        aircraft,
        is_simulated: false,
        storm_label: `Live METAR (${cleanStation}) Unavailable`,
        live_error: err.message,
        risk,
        simulation,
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
    origin,
    destination,
    routeDistanceNm: safeDistanceNm,
    flightHeadingDeg: safeHeadingDeg,
    dataAgeMinutes: effectiveAgeMinutes,
    weatherEvents: weather_events,
    stepMinutes: safeStepMinutes,
    actionThreshold: safeActionThreshold,
  });

  const risk = simulation.worst_case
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
      });

  res.json({
    aircraft,
    is_simulated: !usesLiveZones || (Array.isArray(weather_events) && weather_events.length > 0),
    storm_label: stormLabel,
    live_meta: liveMeta,
    risk,
    simulation,
  });
});

const BRIEFING_MODELS = ["gemini-3.5-flash-lite", "gemini-2.5-flash"];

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
    },
    overall_risk: {
      score: briefingNumber(overallRisk.score),
      status: briefingText(overallRisk.status, 40),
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
          }))
        : [],
    },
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
      ? ` Overall worst-case flight risk is ${assessment.overall_risk.score}/100 (${assessment.overall_risk.status || "status unavailable"}).`
      : "";

  return (
    `${aircraft.name} scored ${risk.score}/100 (${risk.status}) under "${storm_label}".` +
    `${currentText}${eventsText}${overallText} ` +
    `${triggersText} Recommended action: ${risk.action}${optimalText} ` +
    `Human pilot/operator approval is required before dispatch.`
  );
}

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
    "Do NOT recalculate or alter any numbers or risk statuses. Prioritize the current_conditions snapshot when present: summarize the wind, gust, crosswind, visibility, ceiling, battery, and active weather-cell influences affecting the aircraft now. Then explain the current risk and compare feasible route or diversion choices using their extra distance/time and resulting battery. Distinguish current risk from overall worst-case risk, and remind the pilot that human approval is required.",
    JSON.stringify(assessment),
  ].join("\n");

  for (const model of BRIEFING_MODELS) {
    for (let retry = 0; retry < 2; retry++) {
      try {
        const response = await ai.models.generateContent({
          model,
          contents: prompt,
        });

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

app.listen(port, host, () => {
  console.log(`Florida AAM Weather Guard running at http://${host}:${port}`);
});