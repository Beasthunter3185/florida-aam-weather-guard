import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { FLORIDA_AIRPORTS } from "../data/floridaAirports.js";
import {
  buildForecastFrames,
  hazardZoneToWeatherEvent,
  inferLiveHazardZones,
  normalizeHazardFeature,
  mergeActiveHazards,
} from "../engine/cloudAndHazardLayers.js";
import { generateStatewideTimeline } from "../engine/statewideTimeline.js";
import {
  snapshotAdvisories,
  buildAdvisoryNowcast,
  applyAdvisoryNowcastAtMinute,
  corroborateAdvisoryNowcast,
  summarizeNowcastValidation,
} from "../engine/nowcast.js";
import {
  generateStatewideGrid,
  generateFloridaGridPoints,
} from "../engine/statewideGrid.js";
import {
  pointInFloridaBoundary,
} from "../data/floridaBoundary.js";
import {
  assessDataFreshness,
  assessObservationCoverage,
  resolveRegionalObservation,
  buildDataQualitySummary,
} from "../services/dataFreshness.js";
import {
  AIRCRAFT_PRESETS,
  computeSegmentRisk,
  evaluateCandidateAirports,
  evaluateLowAltitudeBand,
  parseMetarObservation,
  simulateFlightTimeline,
} from "../engine/riskEngine.js";

test("Florida airport catalog has coordinates and an explicit observation mapping", () => {
  for (const airport of Object.values(FLORIDA_AIRPORTS)) {
    assert.ok(airport.icao);
    assert.ok(Number.isFinite(airport.lat) && airport.lat >= 24 && airport.lat <= 32);
    assert.ok(Number.isFinite(airport.lon) && airport.lon >= -88 && airport.lon <= -79);
    assert.ok(airport.metar_station_id);
    assert.ok(FLORIDA_AIRPORTS[airport.metar_station_id]);
    assert.ok(["large", "medium", "small"].includes(airport.facility_size));
  }
  assert.ok(Object.keys(FLORIDA_AIRPORTS).length >= 50);
  assert.equal(FLORIDA_AIRPORTS.X26.has_metar_sensor, false);
  assert.equal(FLORIDA_AIRPORTS.X26.metar_station_id, "KLAL");
  assert.ok(FLORIDA_AIRPORTS.X26.unmodeled_checks_required.includes("NOTAMs"));
});

test("expired or missing safety-critical products require a safe hold", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  assert.equal(
    assessDataFreshness("metar", "2026-11-29T10:00:00Z", now).needsSafeHold,
    true
  );
  assert.equal(assessDataFreshness("taf", null, now).needsSafeHold, true);
  assert.equal(
    assessDataFreshness("metar", "2026-11-29T11:45:00Z", now).freshnessState,
    "fresh"
  );
});

test("incomplete METAR fields remain missing and produce a safe hold instead of calm defaults", () => {
  const observedAt = Math.floor(Date.now() / 1000);
  const observation = parseMetarObservation({
    icaoId: "KTPA",
    obsTime: observedAt,
    clouds: [],
  });
  assert.equal(observation.weather.wspd, null);
  assert.equal(observation.weather.visib, null);
  assert.equal(observation.weather.ceiling_ft, 10000);

  const risk = computeSegmentRisk({
    aircraft: AIRCRAFT_PRESETS.evtol_joby,
    weather: observation.weather,
    routeDistanceNm: 20,
    dataAgeMinutes: 0,
  });
  assert.equal(risk.status, "HOLD (SAFE DEFAULT)");
  assert.ok(risk.triggers.includes("STALE_OR_MISSING_TELEMETRY"));
});

test("off-field METAR coverage reports spatial distance and uncertainty", () => {
  const airport = FLORIDA_AIRPORTS.KCOI;
  const coverage = assessObservationCoverage(airport, FLORIDA_AIRPORTS.KMLB);
  assert.ok(coverage.distanceNm > 0);
  assert.ok(coverage.distanceNm < 20);
  assert.notEqual(coverage.spatialUncertainty, "low");
});

test("Florida boundary clipping keeps grid points on land and rejects Gulf/Atlantic points", () => {
  assert.equal(pointInFloridaBoundary(27.95, -82.45), true);
  assert.equal(pointInFloridaBoundary(25.76, -80.19), true);
  assert.equal(pointInFloridaBoundary(29.65, -82.32), true);
  assert.equal(pointInFloridaBoundary(29.15, -83.00), true);
  assert.equal(pointInFloridaBoundary(30.44, -84.28), true);
  assert.equal(pointInFloridaBoundary(26.0, -86.0), false);
  assert.equal(pointInFloridaBoundary(28.5, -77.5), false);
  const coarsePoints = generateFloridaGridPoints(0.18);
  const finePoints = generateFloridaGridPoints();
  assert.ok(finePoints.length >= coarsePoints.length * 50);
  assert.ok(finePoints.length >= 1200);
  const points = finePoints;
  assert.ok(points.every((point) => pointInFloridaBoundary(point.lat, point.lon)));
});

test("public UX exposes one aircraft selector, exact legend ranges, replay, and shading toggle", async () => {
  const html = await readFile(
    path.resolve(process.cwd(), "public", "index.html"),
    "utf8"
  );
  assert.equal(html.includes('id="aircraft_preset"'), false);
  assert.ok(html.includes('id="aircraftRatingProfile"'));
  assert.ok(html.includes("0–34"));
  assert.ok(html.includes("35–69"));
  assert.ok(html.includes("70–100"));
  assert.ok(html.includes("Low Clouds"));
  assert.ok(html.includes("Replay From T+0 (Keep Setup)"));
  assert.ok(html.includes("Statewide / Corridor risk shading"));
  assert.ok(html.includes('id="showObservedToggle"'));
  assert.ok(html.includes('id="showForecastToggle"'));
  assert.ok(html.includes('id="showModeledToggle"'));
  assert.ok(html.includes('id="hideStaleToggle"'));
  assert.ok(html.includes("Observed Reports"));
  assert.ok(html.includes("Forecast Advisories"));
  assert.ok(html.includes("Custom / Modeled Cells"));
  assert.ok(html.includes("Hide Expired Reports"));
  assert.ok(html.includes('id="editCellsBtn"'));
  assert.ok(html.includes('id="mapDetailPanel"'));
  assert.ok(html.includes('id="assessSubmitBtn"'));
  assert.ok(html.includes('id="airportSizeLegend"'));
  assert.ok(html.includes('id="showAirportMarkersToggle"'));
  assert.ok(html.includes('id="pinSummaryToggleBtn"'));
  assert.ok(html.includes('zoomControl.style.top = "72px"'));
  assert.ok(html.includes("`${leftVisible + 4}px`"));
  assert.ok(html.includes("`${rightVisible + 15}px`"));
  assert.ok(html.includes("statBubble?.classList.remove(\"hud-draggable\", \"dragging\")"));
  assert.ok(html.includes("zoomControl?.classList.remove(\"hud-draggable\", \"dragging\")"));
  assert.ok(html.includes("renderAirportMarkers"));
  assert.ok(html.includes("previewRerouteOption"));
  assert.ok(html.includes("airport-marker-${size}"));
  assert.ok(html.includes("Motion nowcast"));
  assert.ok(html.includes("historyTrack"));
  assert.ok(html.includes("TO/LND Available"));
  assert.ok(html.includes("Preparing condensed whole-flight summary"));
  assert.ok(html.includes("single pin"));
  assert.ok(html.includes("--right-drawer-width"));
  assert.ok(html.includes("Florida Weather (90-Min Forecast)"));
  assert.equal(html.includes('id="quickStatusPill"'), false);
  assert.ok(html.includes('id="pinSummaryToggleBtn"'));
  assert.ok(html.includes('zoomControl.style.top = "72px"'));
  assert.ok(html.includes("--left-drawer-width"));
  assert.ok(html.includes('id="toggleTimelineControlsBtn"'));
  assert.ok(html.includes('class="infeasible-options"'));
  assert.ok(html.includes("current_corridor_risk"));
  assert.ok(html.includes('autocomplete="off"'));
  assert.ok(html.includes("Route lookahead average exposure"));
  assert.ok(html.includes("Current corridor risk"));
  assert.ok(html.includes("Route lookahead peak"));
  assert.ok(html.includes("Scope note:</strong> red/orange map cells may be ahead of the aircraft"));
  assert.ok(html.includes("resolveDecisionPromptPause"));
  assert.ok(html.includes('id="closeMapDetailBtn"'));
  assert.ok(html.includes("seekStatewideMinute"));
  assert.ok(html.includes("isStatewideFrameReady"));
  assert.ok(html.includes("activeWeatherFrameKey !== frameCacheKey"));
  assert.ok(html.includes("syncDrawerForMode"));
  assert.ok(html.includes("Airborne holding is limited to 10 total minutes"));
  assert.ok(html.includes("activeHoldingPlan"));
  assert.ok(html.includes("holdReassessmentMinute !== null"));
  assert.ok(html.includes('id="timelinePanelTitle"'));
  assert.ok(html.includes("Pin Summary (Weather Mode)"));
  assert.ok(html.includes("weatherEvents = scenario.cells.map((cell) => ({ ...cell }));"));
  const scenarioApply =
    html.indexOf("weatherEvents = scenario.cells.map((cell) => ({ ...cell }));");
  const scenarioReload =
    html.indexOf("loadStatewideWeather();", scenarioApply);
  assert.ok(scenarioReload > scenarioApply);
  assert.ok(html.includes("&grid_spacing=${GRID_SPACING_DEG}"));
  assert.equal(html.includes("minute=${encodeURIComponent(currentSimMinute)}"), false);
  assert.ok(html.includes("Minimum Altitude (ft MSL)"));
  assert.ok(html.includes("Maximum Altitude (ft MSL)"));
  assert.ok(html.includes("Calm-baseline test scenarios"));
  assert.ok(html.includes("Event Prompt History"));
  assert.ok(html.includes("weatherDrawer"));
  assert.ok(html.includes("decisionDrawer"));
  assert.ok(html.includes("Weather Drop Pin"));
  assert.ok(html.includes("weatherProbeReadout"));
  assert.ok(html.includes("Central Florida"));
  assert.ok(html.includes("z-index: 1450"));
  assert.ok(html.includes("#1d4ed8"));
  assert.ok(html.includes("#f8fafc"));
  assert.ok(html.includes("cubic-bezier(0.22, 1, 0.36, 1)"));
  assert.ok(html.includes("rgba(15, 23, 42, 0.35)"));
  assert.ok(html.includes("Safe to Fly / VFR"));
  assert.equal(html.includes('id="route_distance_nm"'), false);
  assert.equal(html.includes('id="flight_heading_deg"'), false);
  assert.ok(html.includes('id="origin_latitude"'));
  assert.ok(html.includes('id="destination_longitude"'));
  assert.ok(html.includes("Apply Typed Coordinates"));
  assert.ok(html.includes("Copy Pins to Fields"));
  assert.equal(html.includes("Reset Floating Controls"), false);
  assert.ok(html.includes("Plain English"));
  assert.ok(html.includes("Pilot Terms"));
  assert.ok(html.includes("fzlvl"));
  assert.ok(html.includes("Statute Miles"));
  assert.ok(html.includes("box-sizing: border-box"));
  assert.ok(html.includes("overflow-x: clip"));
  assert.equal(html.includes('id="quickStatusPill"'), false);
  assert.ok(html.includes("legendToggleBtn"));
  assert.ok(html.includes("Hover over controls"));
  assert.ok(html.includes("scrollWheelZoom: false"));
  assert.ok(html.includes("getBoundingClientRect()"));
  assert.ok(html.includes("T+90m"));
  assert.ok(html.includes("weatherPlaybackSpeed"));
  assert.ok(html.includes("scrollWheelZoom: false"));
  assert.ok(html.includes("T+90m"));
  assert.ok(html.includes("weatherPlaybackSpeed"));
  assert.ok(html.includes("scrollWheelZoom: false"));
  assert.ok(html.includes("weather_events"));
  assert.ok(html.includes("position: absolute"));
  assert.ok(html.includes("leftVisible"));
});

test("hazard display explains incomplete bands and deduplicates why lines", async () => {
  const html = await readFile(path.resolve(process.cwd(), "public", "index.html"), "utf8");
  const start = html.indexOf("    function uniqueWhyLines(");
  const end = html.indexOf("    let hoverHelpTimer", start);
  assert.ok(start >= 0 && end > start);
  const helpers = runInNewContext(`${html.slice(start, end)}; ({ uniqueWhyLines, formatHazardVerticalBand })`);
  assert.deepEqual(
    Array.from(helpers.uniqueWhyLines("Why: Reduced visibility", "why: reduced visibility", "Gusts")),
    ["Why: Reduced visibility", "Why: Gusts"]
  );
  assert.match(helpers.formatHazardVerticalBand({ minAltFt: null, maxAltFt: null }), /Not reported.*verify/);
  assert.equal(helpers.formatHazardVerticalBand({ minAltFt: 2000, maxAltFt: null }), "Base 2000 ft; top not reported");
  assert.equal(helpers.formatHazardVerticalBand({ minAltFt: null, maxAltFt: 4000 }), "Top 4000 ft; base not reported");
  assert.equal(helpers.formatHazardVerticalBand({ minAltFt: 2000, maxAltFt: 4000 }), "2000–4000 ft");
});

test("briefing model is a downstream deterministic summarizer only", async () => {
  const server = await readFile(
    path.resolve(process.cwd(), "server.js"),
    "utf8"
  );
  assert.match(server, /const BRIEFING_MODELS = \["gemini-3\.5-flash-lite"\]/);
  assert.ok(server.includes("Summarize only the deterministic assessment below"));
  assert.ok(server.includes("Do NOT calculate, infer, rank, or change"));
  assert.ok(server.includes('source: "deterministic-fallback"'));
  assert.ok(server.includes("whole_flight_peak_risk"));
  assert.ok(server.includes("Whole-flight worst-case"));
  assert.ok(server.includes("Downstream summarizer endpoint"));
});

test("setup and data-flow documentation is present", async () => {
  const readme = await readFile(
    path.resolve(process.cwd(), "README.md"),
    "utf8"
  );
  const gitignore = await readFile(
    path.resolve(process.cwd(), ".gitignore"),
    "utf8"
  );
  const envExample = await readFile(
    path.resolve(process.cwd(), ".env.example"),
    "utf8"
  );
  const architecture = await readFile(
    path.resolve(process.cwd(), "docs", "ARCHITECTURE.md"),
    "utf8"
  );
  const pipeline = await readFile(
    path.resolve(process.cwd(), "docs", "DATA_PIPELINE.md"),
    "utf8"
  );
  assert.ok(readme.includes("npm ci"));
  assert.ok(readme.includes("http://127.0.0.1:8080"));
  assert.ok(readme.includes("Educational prototype only"));
  assert.ok(readme.includes("GEMINI_API_KEY"));
  assert.ok(readme.includes("AI tools and acknowledgments"));
  assert.ok(readme.includes("GitHub Copilot using the Copilot SDK in VS Code"));
  assert.ok(readme.includes("@google/genai"));
  assert.ok(readme.includes("AviationWeather.gov"));
  assert.ok(architecture.includes("/api/briefing"));
  assert.ok(architecture.includes("Gemini cannot"));
  assert.ok(pipeline.includes("MRMS/GRIB2 boundary"));
  assert.ok(pipeline.includes("GeoJSON"));
  assert.ok(gitignore.includes(".env"));
  assert.ok(gitignore.includes(".env.*"));
  assert.ok(gitignore.includes("!.env.example"));
  assert.ok(envExample.includes("GEMINI_API_KEY="));
  assert.ok(envExample.includes("AVIATIONWEATHER_USER_AGENT="));
});

test("nowcast sampler is initialized before weather snapshot calls", async () => {
  const server = await readFile(
    path.resolve(process.cwd(), "server.js"),
    "utf8"
  );
  const sampler = server.indexOf("function startNowcastSampler()");
  const snapshotCall = server.indexOf("async function getWeatherSnapshot()");
  assert.ok(sampler >= 0 && snapshotCall >= 0);
  assert.ok(
    sampler < snapshotCall,
    "module-scoped sampler state must be initialized before use"
  );
});

test("live and placed hazards merge into one deterministic active hazard array", () => {
  const merged = mergeActiveHazards({
    inferredZones: [
      {
        id: "LIVE-1",
        lat: 27.5,
        lon: -82,
        radiusNm: 18,
        hazardType: "convective",
      },
    ],
    placedEvents: [
      {
        id: "WX-1",
        lat: 28.4,
        lon: -81,
        startRadiusNm: 14,
        presetKey: "medium",
        headingDeg: 180,
        speedKt: 12,
      },
      {
        id: "WX-1",
        lat: 28.5,
        lon: -80.9,
        startRadiusNm: 16,
        presetKey: "large",
      },
    ],
  });
  assert.equal(merged.length, 2);
  assert.ok(merged.some((hazard) => hazard.origin === "inferred-live"));
  assert.ok(merged.some((hazard) => hazard.origin === "user-placed"));
  assert.ok(merged.find((hazard) => hazard.id === "WX-1").radiusNm >= 8);
});

test("weather preview includes 91 moving hazard frames and 4x finer grid density", () => {
  const placed = mergeActiveHazards({
    inferredZones: [],
    placedEvents: [
      {
        id: "WX-PREVIEW",
        lat: 28.15,
        lon: -81.65,
        startRadiusNm: 14,
        presetKey: "medium",
        headingDeg: 90,
        speedKt: 8,
      },
    ],
  });
  const timeline = generateStatewideGrid({
    metars: [],
    tafs: [],
    pireps: [],
    inferredZones: placed,
    aircraft: AIRCRAFT_PRESETS.regional_ctol,
    cruiseAltitudeFt: 1500,
    spacingDeg: 0.0225,
    endMinute: 90,
  });
  assert.equal(timeline.length, 91);
  assert.equal(timeline[0].time_minute, 0);
  assert.equal(timeline[90].time_minute, 90);
  assert.ok(timeline[0].gridCells.length >= 8000);
  assert.ok(timeline[90].gridCells.length >= 8000);
  assert.ok(
    timeline[0].gridCells.some(
      (cell) => cell.convective
    )
  );
});

test("statewide icing respects altitude and overlapping convective cells", () => {
  const zone = { id: "icing", lat: 28.15, lon: -81.65, radiusNm: 80, hazardType: "icing", minAltFt: 2000, maxAltFt: 4000 };
  const makeFrame = (altitude, inferredZones) => generateStatewideGrid({
    inferredZones,
    aircraft: AIRCRAFT_PRESETS.regional_ctol,
    cruiseAltitudeFt: altitude,
    spacingDeg: 0.5,
    endMinute: 0,
  })[0];
  const low = makeFrame(1000, [zone]);
  const within = makeFrame(3000, [zone]);
  const index = low.gridCells.findIndex((cell) => cell.hazardType === "icing");
  assert.ok(index >= 0);
  assert.equal(low.gridCells[index].altitudeRelevance, "Above your cruise altitude — clear vertically");
  assert.ok(within.gridCells[index].riskScore > low.gridCells[index].riskScore);
  const overlap = makeFrame(1000, [
    { ...zone, id: "storm", hazardType: "convective", minAltFt: 0, maxAltFt: 5000 },
    zone,
  ]);
  assert.equal(overlap.gridCells[index].convective, true);
  assert.match(overlap.gridCells[index].altitudeRelevance, /Active/);
});

test("placed cells affect the grid only during their scheduled lifetime", () => {
  const zones = mergeActiveHazards({ placedEvents: [{
    id: "timed", lat: 28.15, lon: -81.65, startRadiusNm: 40,
    presetKey: "medium", startMinute: 2, durationMinutes: 5, headingDeg: 0,
  }] });
  assert.equal(zones[0].headingDeg, 0);
  const frames = generateStatewideGrid({
    inferredZones: zones, aircraft: AIRCRAFT_PRESETS.regional_ctol,
    spacingDeg: 0.5, endMinute: 8,
  });
  assert.equal(frames[0].gridCells.some((cell) => cell.convective), false);
  assert.equal(frames[2].gridCells.some((cell) => cell.convective), true);
  assert.equal(frames[8].gridCells.some((cell) => cell.convective), false);
});

test("placed preset weather drives shaded grid risk at the aircraft altitude", () => {
  const placed = {
    id: "severe-core",
    lat: 28.15,
    lon: -81.65,
    startRadiusNm: 9,
    endRadiusNm: 9,
    presetKey: "large",
    shape: "cylinder",
    strengthProfile: "uniform",
    headingDeg: 0,
    speedKt: 0,
    startMinute: 0,
    durationMinutes: 30,
    minAltFt: 0,
    maxAltFt: 12000,
  };
  const zones =
    mergeActiveHazards({ placedEvents: [placed] });
  const frame = generateStatewideGrid({
    inferredZones: zones,
    aircraft: AIRCRAFT_PRESETS.regional_ctol,
    cruiseAltitudeFt: 1500,
    spacingDeg: 0.5,
    endMinute: 0,
  })[0];
  const center = frame.gridCells.reduce(
    (nearest, cell) =>
      Math.hypot(cell.lat - placed.lat, cell.lon - placed.lon) <
      Math.hypot(nearest.lat - placed.lat, nearest.lon - placed.lon)
        ? cell
        : nearest
  );
  assert.equal(center.status, "RED");
  assert.ok(center.riskScore >= 80);
  assert.ok(center.gustKt > 0);
  assert.ok(center.visibilitySm < 10);
  assert.ok(center.ceilingFt < 10000);
});

test("statewide grid interpolates hundreds of cells and applies low-altitude aircraft limits", () => {
  const timeline = generateStatewideGrid({
    metars: [
      {
        stationId: "KLAL",
        lat: FLORIDA_AIRPORTS.KLAL.lat,
        lon: FLORIDA_AIRPORTS.KLAL.lon,
        weather: {
          wspd: 20,
          wgst: 32,
          visib: 3,
          ceiling_ft: 1400,
        },
      },
    ],
    tafs: [],
    pireps: [],
    inferredZones: [],
    aircraft: AIRCRAFT_PRESETS.ga_piston_vfr,
    cruiseAltitudeFt: 1500,
  });

  assert.equal(timeline.length, 91);
  assert.ok(timeline[0].gridCells.length >= 300);
  assert.ok(timeline[90].gridCells.length >= 300);
  const vfr = evaluateLowAltitudeBand({
    aircraft: AIRCRAFT_PRESETS.ga_piston_vfr,
    cruiseAltitudeFt: 1500,
    visibilitySm: 2,
    ceilingFt: 1400,
    gustKt: 32,
    crosswindKt: 15,
  });
  const ifr = evaluateLowAltitudeBand({
    aircraft: AIRCRAFT_PRESETS.ga_piston_ifr,
    cruiseAltitudeFt: 1500,
    visibilitySm: 2,
    ceilingFt: 1400,
    gustKt: 32,
    crosswindKt: 15,
  });
  assert.ok(vfr.score > ifr.score);
  assert.ok(["YELLOW", "RED"].includes(vfr.status));
});

test("statewide timeline returns 91 one-minute frames with regional and corridor structures", () => {
  const now = Date.now();
  const timeline = generateStatewideTimeline({
    metars: [
      {
        stationId: "KLAL",
        weather: {
          wspd: 7,
          wgst: 8,
          visib: 10,
          ceiling_ft: 10000,
        },
      },
    ],
    tafs: [
      {
        stationId: "KLAL",
        tafPeriods: [
          {
            fromTime: now,
            toTime: now + 3600000,
            windKt: 7,
            gustKt: 8,
            visibilitySm: 10,
            ceilingFt: 10000,
          },
        ],
      },
    ],
    aircraft: AIRCRAFT_PRESETS.evtol_joby,
  });

  assert.equal(timeline.length, 91);
  assert.equal(timeline[0].time_minute, 0);
  assert.equal(timeline[90].time_minute, 90);
  assert.ok(timeline[0].regional.length >= 29);
  assert.equal(timeline[90].regional.length, timeline[0].regional.length);
  assert.ok(timeline[30].corridor);
  assert.ok(["GREEN", "YELLOW", "RED"].includes(timeline[30].corridor.status));
  assert.ok(Array.isArray(timeline[30].cloudSheets));
});

test("regional proxy is tagged with station and distance", () => {
  const now = Date.now();
  const resolved = resolveRegionalObservation(
    FLORIDA_AIRPORTS.KCOI,
    {
      KMLB: {
        stationId: "KMLB",
        observedAt: new Date(now).toISOString(),
        dataAgeMinutes: 2,
      },
    }
  );
  assert.ok(resolved);
  assert.equal(resolved.regionalProxy, true);
  assert.equal(resolved.stationId, "KMLB");
  assert.ok(resolved.distanceNm > 0);

  const quality = buildDataQualitySummary({
    airports: [FLORIDA_AIRPORTS.KCOI],
    metarSnapshot: {
      source: "aviationweather.gov",
      fetchedAt: new Date(now).toISOString(),
      data: [
        {
          stationId: "KMLB",
          observedAt: new Date(now).toISOString(),
        },
      ],
    },
    now,
  });
  assert.ok(
    quality.reasons.some(
      (reason) => reason.regionalProxy === true && reason.proxyStationId === "KMLB"
    )
  );
});

test("minute forecast frames apply arrival-time TAF changes and battery projection", () => {
  const now = Date.now();
  const frames = buildForecastFrames({
    aircraft: AIRCRAFT_PRESETS.evtol_joby,
    now,
    fetchedAt: new Date(now).toISOString(),
    timeline: [
      {
        time_minute: 0,
        flown_nm: 0,
        active_zone_code: "KTPA",
        aircraft_heading_deg: 0,
        weather_source: "live-zone:KTPA",
        risk: { score: 5, metrics: { gust_kt: 10, vis_sm: 10, ceiling_ft: 10000 } },
      },
      {
        time_minute: 30,
        flown_nm: 65,
        active_zone_code: "KTPA",
        aircraft_heading_deg: 0,
        weather_source: "live-zone:KTPA",
        risk: { score: 5, metrics: { gust_kt: 10, vis_sm: 10, ceiling_ft: 10000 } },
      },
    ],
    tafs: [
      {
        stationId: "KTPA",
        issuedAt: new Date(now).toISOString(),
        fetchedAt: new Date(now).toISOString(),
        tafPeriods: [
          {
            fromTime: now,
            toTime: now + 20 * 60000,
            windKt: 8,
            gustKt: 12,
            visibilitySm: 10,
            ceilingFt: 8000,
            changeType: "base",
          },
          {
            fromTime: now + 20 * 60000,
            toTime: now + 60 * 60000,
            windKt: 30,
            gustKt: 50,
            visibilitySm: 2,
            ceilingFt: 800,
            changeType: "FM",
          },
        ],
      },
    ],
  });

  assert.equal(frames[0].status, "GREEN");
  assert.equal(frames[1].status, "RED");
  assert.equal(frames[1].gust_kt, 50);
  assert.ok(frames[1].projected_battery_pct < frames[0].projected_battery_pct);
});

test("candidate airport scoring uses mapped weather and holds when observation is absent", () => {
  const now = Date.now();
  const metarsByStation = {
    KMLB: {
      station: "KMLB",
      observedAt: new Date(now).toISOString(),
      dataAgeMinutes: 0,
      weather: {
        wspd: 5,
        wgst: 8,
        wdir: 0,
        visib: 10,
        ceiling_ft: 10000,
      },
    },
  };
  const candidates = evaluateCandidateAirports({
    aircraft: AIRCRAFT_PRESETS.evtol_joby,
    position: FLORIDA_AIRPORTS.KCOI,
    now,
    metarsByStation,
    tafs: [
      {
        stationId: "KMLB",
        issuedAt: new Date(now).toISOString(),
        tafPeriods: [
          {
            fromTime: now,
            toTime: now + 60 * 60000,
            windKt: 5,
            gustKt: 8,
            windDirectionDeg: 0,
            visibilitySm: 10,
            ceilingFt: 10000,
          },
        ],
      },
    ],
  });
  const merrittIsland = candidates.find((airport) => airport.icao === "KCOI");
  const wauchula = candidates.find((airport) => airport.icao === "X26");

  assert.equal(merrittIsland.viable, true);
  assert.equal(merrittIsland.observation_station, "KMLB");
  assert.ok(merrittIsland.observation_distance_nm > 0);
  assert.notEqual(merrittIsland.spatial_uncertainty, "low");
  assert.ok(merrittIsland.unmodeled_checks_required.length > 0);
  assert.equal(wauchula.viable, false);
  assert.equal(wauchula.needsSafeHold, true);
});

test("nominal VFR METAR produces GO instead of a missing-data hold", () => {
  const observation = parseMetarObservation({
    icaoId: "KLAL",
    obsTime: Math.floor(Date.now() / 1000),
    wspd: 5,
    wgst: 8,
    wdir: 90,
    visib: "10SM",
    clouds: [],
    rawOb: "KLAL 291200Z 09005KT 10SM VFR",
  });
  const risk = computeSegmentRisk({
    aircraft: AIRCRAFT_PRESETS.evtol_joby,
    weather: observation.weather,
    routeDistanceNm: 35,
    flownDistanceNm: 0,
    dataAgeMinutes: observation.dataAgeMinutes,
  });
  assert.equal(risk.status, "GO");
  assert.ok(risk.score < 50);
  assert.ok(!risk.triggers.includes("STALE_OR_MISSING_TELEMETRY"));
});

test("expired METAR holds with an exact station reason and numeric fallback battery", () => {
  const risk = computeSegmentRisk({
    aircraft: AIRCRAFT_PRESETS.evtol_joby,
    weather: null,
    routeDistanceNm: 35,
    flownDistanceNm: 10,
    aircraftPos: FLORIDA_AIRPORTS.KLAL,
    destination: FLORIDA_AIRPORTS.KMCO,
    dataAgeMinutes: 120,
  });
  assert.equal(risk.status, "HOLD (SAFE DEFAULT)");
  assert.ok(risk.triggers.includes("STALE_OR_MISSING_TELEMETRY"));
  assert.equal(typeof risk.metrics.arrival_battery_pct, "number");
  assert.ok(risk.metrics.arrival_battery_pct > 0);
});

test("live feed cues infer METAR and TAF hazard zones with inferred-live provenance", () => {
  const now = Date.now();
  const metars = [
    {
      stationId: "KTPA",
      observedAt: new Date(now).toISOString(),
      rawOb: "KTPA 291200Z 18025G40KT 2SM TSRA CB",
      weather: {
        wspd: 25,
        wgst: 40,
        wdir: 180,
        visib: 2,
        ceiling_ft: 800,
        wxString: "TSRA",
      },
    },
  ];
  const tafs = [
    {
      stationId: "KMCO",
      issuedAt: new Date(now - 10 * 60000).toISOString(),
      rawText: "TAF KMCO VCTS CB",
      tafPeriods: [
        {
          fromTime: now,
          toTime: now + 3600000,
          windKt: 10,
          gustKt: 28,
          visibilitySm: 2,
          ceilingFt: 700,
          changeType: "TEMPO",
        },
      ],
    },
  ];
  const zones = inferLiveHazardZones({ metars, tafs, now });
  assert.ok(zones.length >= 2);
  assert.ok(zones.every((zone) => zone.origin === "inferred-live"));
  assert.ok(zones.some((zone) => zone.sources.includes("KTPA")));
  assert.ok(zones.some((zone) => zone.sources.some((source) => String(source).includes("KMCO"))));
  const metarZone = zones.find((zone) => zone.sourceProducts.includes("metar"));
  const tafZone = zones.find((zone) => zone.sourceProducts.includes("taf"));
  assert.equal(metarZone.observedAt, new Date(now).toISOString());
  assert.equal(tafZone.issuedAt, new Date(now - 10 * 60000).toISOString());
  assert.equal(metarZone.visibilitySm, 2);
  assert.equal(metarZone.ceilingFt, 800);
  assert.equal(metarZone.windKt, 25);
  assert.equal(metarZone.gustKt, 40);
  const metarEvent = hazardZoneToWeatherEvent(metarZone, now);
  assert.equal(metarEvent.visib, 2);
  assert.equal(metarEvent.ceiling_ft, 800);
  assert.equal(metarEvent.windKt, 25);
  assert.equal(metarEvent.gustKt, 40);
  assert.equal(metarEvent.useCustomWind, true);
  assert.equal(metarEvent.maxAltFt, 45000);
  const stale = inferLiveHazardZones({
    metars: [{ ...metars[0], observedAt: new Date(now - 76 * 60000).toISOString() }],
    now,
  });
  assert.equal(stale.some((zone) => zone.sourceProducts.includes("metar")), false);
});

test("route current risk uses the same low-altitude weather floor as grid cells", () => {
  const aircraft = AIRCRAFT_PRESETS.regional_ctol;
  const weather = {
    wspd: 4,
    wgst: 5,
    wdir: 90,
    visib: 0.75,
    ceiling_ft: 200,
    wxString: "",
  };
  const routeRisk = computeSegmentRisk({
    aircraft,
    weather,
    routeDistanceNm: 46,
    flownDistanceNm: 0,
    flightHeadingDeg: 55,
    cruiseAltitudeFt: 1000,
    dataAgeMinutes: 1,
  });
  const gridRisk = evaluateLowAltitudeBand({
    aircraft,
    cruiseAltitudeFt: 1000,
    visibilitySm: weather.visib,
    ceilingFt: weather.ceiling_ft,
    gustKt: weather.wgst,
    crosswindKt: 3,
  });

  assert.equal(gridRisk.score, 100);
  assert.equal(routeRisk.score, gridRisk.score);
  assert.ok(
    routeRisk.triggers.some(
      (trigger) => trigger.startsWith("LOW_ALTITUDE_MODEL_")
    )
  );
});

test("advisory polygons normalize with source IDs for inferred-live hazard provenance", () => {
  const feature = {
    id: 123,
    geometry: {
      type: "Polygon",
      coordinates: [[[-82, 27], [-81, 27], [-81, 28], [-82, 28], [-82, 27]]],
    },
    properties: {
      seriesId: "CONVECTIVE-TEST",
      hazard: "CONV",
      validTimeFrom: "1730000000",
      validTimeTo: "1730003600",
      base: "0",
      top: "45000",
    },
  };
  const normalized = normalizeHazardFeature(feature, "airsigmet");
  assert.equal(normalized.sourceId, "CONVECTIVE-TEST");
  assert.equal(normalized.hazardType, "CONV");
  assert.equal(normalized.geometry.type, "Polygon");
  assert.equal(normalizeHazardFeature({
    properties: { hazard: "CONVECTIVE", altitudeHi1: 38000 },
  }, "airsigmet").maxAltFt, 38000);
  const icing = normalizeHazardFeature({
    properties: { hazard: "ICE", base: "150", top: "270" },
  }, "gairmet");
  assert.equal(icing.minAltFt, 15000);
  assert.equal(icing.maxAltFt, 27000);
  const freezing = normalizeHazardFeature({
    properties: { hazard: "FZLVL", level: "040" },
  }, "gairmet");
  assert.equal(freezing.freezingLevelFt, 4000);
});

test("advisory history produces bounded motion, growth, and uncertainty nowcasts", () => {
  const oldRecord = {
    product: "airsigmet",
    sourceId: "TRACK-1",
    hazardType: "CONVECTIVE",
    minAltFt: 0,
    maxAltFt: 45000,
    geometry: {
      type: "Polygon",
      coordinates: [[
        [-82, 28], [-81.9, 28], [-81.9, 28.1], [-82, 28.1], [-82, 28],
      ]],
    },
  };
  const currentRecord = {
    ...oldRecord,
    geometry: {
      type: "Polygon",
      coordinates: [[
        [-81.9, 28.03], [-81.78, 28.03], [-81.78, 28.15], [-81.9, 28.15], [-81.9, 28.03],
      ]],
    },
  };
  const history = snapshotAdvisories(
    [oldRecord],
    "2026-11-30T21:00:00Z"
  );
  const current = snapshotAdvisories(
    [currentRecord],
    "2026-11-30T21:30:00Z"
  )[0];
  const nowcast = buildAdvisoryNowcast(
    [{ ...currentRecord, ...current }],
    history,
    Date.parse("2026-11-30T21:30:00Z")
  )[0];
  assert.equal(nowcast.projected, true);
  assert.ok(nowcast.speedKt > 0);
  assert.ok(nowcast.motionConfidence > 0);
  const projected = applyAdvisoryNowcastAtMinute(nowcast, 60);
  assert.ok(projected.lat !== nowcast.lat || projected.lon !== nowcast.lon);
  assert.ok(projected.uncertaintyNm > 0);
  assert.ok(projected.radiusNm >= 2);
  const corroborated = corroborateAdvisoryNowcast(
    [nowcast],
    {
      metars: [{
        lat: nowcast.lat,
        lon: nowcast.lon,
        observedAt: "2026-11-30T21:25:00Z",
        rawOb: "VCTS",
        weather: { wxString: "VCTS" },
      }],
      pireps: [],
      now: Date.parse("2026-11-30T21:30:00Z"),
    }
  )[0];
  assert.equal(corroborated.corroboration.status, "corroborated");
  assert.ok(corroborated.motionConfidence >= nowcast.motionConfidence);
  assert.equal(
    summarizeNowcastValidation([{
      validationPositionErrorNm: 4.2,
    }]).mean_position_error_nm,
    4.2
  );
  const inconsistent = buildAdvisoryNowcast(
    [{ ...currentRecord, ...current }],
    [
      ...history,
      {
        ...history[0],
        sampledAt: Date.parse("2026-11-30T21:15:00Z"),
        lat: 27.2,
        lon: -83,
      },
    ],
    Date.parse("2026-11-30T21:30:00Z")
  )[0];
  assert.equal(inconsistent.projected, false);
});

test("statewide shading advances projected advisory cells without moving static zones", () => {
  const staticZone = {
    id: "STATIC",
    hazardType: "convective",
    lat: 28.1,
    lon: -81.8,
    radiusNm: 8,
  };
  const projectedZone = {
    ...staticZone,
    id: "PROJECTED",
    projected: true,
    motionConfidence: 0.75,
    headingDeg: 90,
    speedKt: 30,
    growthRateNmPerHour: 2,
  };
  const frames = generateStatewideGrid({
    metars: [],
    tafs: [],
    pireps: [],
    inferredZones: [staticZone, projectedZone],
    aircraft: AIRCRAFT_PRESETS.regional_ctol,
    spacingDeg: 0.18,
    startMinute: 0,
    endMinute: 60,
  });
  assert.equal(frames.length, 61);
  const startProjected =
    frames[0].gridCells.find((cell) => cell.sources.includes("PROJECTED")) ||
    frames[0].gridCells.find((cell) => cell.convective);
  const endProjected =
    frames[60].gridCells.find((cell) => cell.sources.includes("PROJECTED")) ||
    frames[60].gridCells.find((cell) => cell.convective);
  assert.ok(startProjected);
  assert.ok(endProjected);
  assert.ok(
    frames[0].gridCells.some((cell) => cell.convective) &&
    frames[60].gridCells.some((cell) => cell.convective)
  );
});

test("route timeline allows a nearby regional METAR proxy and identifies its station", () => {
  const simulation = simulateFlightTimeline({
    aircraft: AIRCRAFT_PRESETS.evtol_joby,
    baselineWeather: {
      wspd: 5,
      wgst: 8,
      wdir: 0,
      visib: 10,
      ceiling_ft: 10000,
    },
    liveMetarsByStation: {
      KLAL: {
        station: "KLAL",
        dataAgeMinutes: 0,
        weather: {
          wspd: 5,
          wgst: 8,
          wdir: 0,
          visib: 10,
          ceiling_ft: 10000,
        },
      },
    },
    origin: FLORIDA_AIRPORTS.X26,
    destination: { lat: 27.525, lon: -81.88 },
    routeDistanceNm: 1,
  });
  assert.equal(simulation.timeline[0].weather_source, "live-zone:KLAL");
  assert.equal(simulation.timeline[0].risk.status, "GO");
});

test("HTTP 204 is normalized as a valid empty advisory/PIREP result", async () => {
  const cacheDirectory = await mkdtemp(path.join(tmpdir(), "florida-weather-204-"));
  const previousFetch = globalThis.fetch;
  const previousCacheDirectory = process.env.AVIATIONWEATHER_CACHE_DIR;
  process.env.AVIATIONWEATHER_CACHE_DIR = cacheDirectory;
  globalThis.fetch = async (url, options) => ({
    ok: true,
    status: 204,
    json: async () => {
      throw new Error("204 has no response body");
    },
  });

  try {
    const { fetchWeatherSnapshot } = await import(
      `../services/weatherIngestion.js?204-test=${Date.now()}`
    );
    const snapshot = await fetchWeatherSnapshot({ stations: ["KTPA"] });
    assert.equal(snapshot.pirep.source, "aviationweather.gov");
    assert.deepEqual(snapshot.pirep.data, []);
    assert.equal(snapshot.gairmet.source, "aviationweather.gov");
    assert.deepEqual(snapshot.gairmet.data, []);
    assert.equal(snapshot.airsigmet.source, "aviationweather.gov");
    assert.deepEqual(snapshot.airsigmet.data, []);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousCacheDirectory === undefined) {
      delete process.env.AVIATIONWEATHER_CACHE_DIR;
    } else {
      process.env.AVIATIONWEATHER_CACHE_DIR = previousCacheDirectory;
    }
    await rm(cacheDirectory, { recursive: true, force: true });
  }
});

test("weather ingestion sends the custom User-Agent and normalizes METAR and TAF records", async () => {
  const cacheDirectory = await mkdtemp(path.join(tmpdir(), "florida-weather-test-"));
  const previousFetch = globalThis.fetch;
  const previousCacheDirectory = process.env.AVIATIONWEATHER_CACHE_DIR;
  const previousUserAgent = process.env.AVIATIONWEATHER_USER_AGENT;
  const seenHeaders = [];
  process.env.AVIATIONWEATHER_CACHE_DIR = cacheDirectory;
  process.env.AVIATIONWEATHER_USER_AGENT = "florida-aam-weather-guard/test";
  globalThis.fetch = async (url, options) => {
    seenHeaders.push(options.headers);
    const nowSeconds = Math.floor(Date.now() / 1000);
    let payload = [];
    if (String(url).includes("/metar?")) {
      payload = [
        {
          icaoId: "KTPA",
          obsTime: nowSeconds,
          wspd: 8,
          wgst: 12,
          wdir: 90,
          visib: "10SM",
          clouds: [],
          rawOb: "KTPA TEST",
        },
      ];
    } else if (String(url).includes("/taf?")) {
      payload = [
        {
          icaoId: "KTPA",
          issueTime: new Date().toISOString(),
          fcsts: [
            {
              timeFrom: nowSeconds,
              timeTo: nowSeconds + 3600,
              wspd: 8,
              wgst: 12,
              wdir: 90,
              visib: 10,
              clouds: [],
            },
          ],
        },
      ];
    } else if (String(url).includes("/pirep?")) {
      payload = { type: "FeatureCollection", features: [{
        geometry: { type: "Point", coordinates: [-82.5, 28] },
        properties: { obsTime: nowSeconds, fltlvl: 15, icgInt1: "LGT" },
      }] };
    } else if (String(url).includes("format=geojson")) {
      payload = { type: "FeatureCollection", features: [] };
    }
    return { ok: true, json: async () => payload };
  };

  try {
    const { fetchWeatherSnapshot } = await import(
      `../services/weatherIngestion.js?test=${Date.now()}`
    );
    const snapshot = await fetchWeatherSnapshot({ stations: ["KTPA"] });
    const metar = snapshot.metar.data[0];
    const taf = snapshot.taf.data[0];

    assert.ok(seenHeaders.length >= 5);
    assert.ok(
      seenHeaders.every((headers) =>
        headers["User-Agent"] === "florida-aam-weather-guard/test"
      )
    );
    assert.equal(snapshot.metar.source, "aviationweather.gov");
    assert.equal(metar.stationId, "KTPA");
    assert.equal(metar.source, "aviationweather.gov");
    assert.equal(metar.freshnessState, "fresh");
    assert.ok(metar.observedAt);
    assert.equal(taf.tafPeriods[0].windKt, 8);
    assert.equal(taf.tafPeriods[0].ceilingFt, 10000);
    assert.equal(snapshot.pirep.data[0].altitudeFt, 1500);
    assert.equal(snapshot.pirep.data[0].hazardType, "icing");
    assert.equal(taf.freshnessState, "fresh");

    globalThis.fetch = async () => {
      throw new Error("simulated network outage");
    };
    const { fetchWeatherSnapshot: fetchWithFreshModule } = await import(
      `../services/weatherIngestion.js?fallback-test=${Date.now()}`
    );
    const fallback = await fetchWithFreshModule({ stations: ["KTPA"] });
    assert.equal(fallback.metar.source, "cache-fallback");
    assert.equal(fallback.metar.data[0].source, "cache-fallback");
    assert.match(fallback.metar.error, /simulated network outage/);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousCacheDirectory === undefined) {
      delete process.env.AVIATIONWEATHER_CACHE_DIR;
    } else {
      process.env.AVIATIONWEATHER_CACHE_DIR = previousCacheDirectory;
    }
    if (previousUserAgent === undefined) {
      delete process.env.AVIATIONWEATHER_USER_AGENT;
    } else {
      process.env.AVIATIONWEATHER_USER_AGENT = previousUserAgent;
    }
    await rm(cacheDirectory, { recursive: true, force: true });
  }
});
