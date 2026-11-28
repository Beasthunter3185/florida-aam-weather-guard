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

function buildFallbackBriefing(assessment) {
  const { aircraft, risk, storm_label } = assessment;
  const triggersText =
    Array.isArray(risk.triggers) && risk.triggers.length > 0
      ? `Triggers: ${risk.triggers.join("; ")}.`
      : "No hazard thresholds exceeded.";
  const optimalText = risk.optimal_decision
    ? ` Optimal choice: ${risk.optimal_decision.title} (${risk.optimal_decision.reason}).`
    : "";

  return (
    `${aircraft.name} scored ${risk.score}/100 (${risk.status}) under "${storm_label}". ` +
    `${triggersText} Recommended action: ${risk.action}${optimalText} ` +
    `Human pilot/operator approval is required before dispatch.`
  );
}

app.post("/api/briefing", async (req, res) => {
  const assessment = req.body?.assessment;
  if (!assessment?.risk) {
    return res.status(400).json({ error: "Missing assessment payload." });
  }

  const fallbackBriefing = buildFallbackBriefing(assessment);
  const apiKey = normalizeApiKey(process.env.GEMINI_API_KEY);

  if (!apiKey) {
    return res.json({
      briefing: fallbackBriefing,
      source: "deterministic-fallback",
      debug: {
        key_present: false,
        reason: "GEMINI_API_KEY is not set in the server environment.",
      },
    });
  }

  const ai = new GoogleGenAI({ apiKey });
  const prompt = [
    "You are an aviation safety assistant summarizing a deterministic flight risk calculation for an AAM or GA flight dispatcher/pilot.",
    "Do NOT recalculate or alter any numbers or risk statuses; explain the risk, compare the optimal reroute/skirt or diversion choice given extra distance/time/battery reserve, and remind the pilot that human approval is required.",
    JSON.stringify(assessment),
  ].join("\n");

  const attempts = [];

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
            debug: {
              key_present: true,
              key_length: apiKey.length,
              attempts,
            },
          });
        }

        attempts.push({ model, retry, error: "Empty response text" });
      } catch (err) {
        const errorMsg = err?.message || String(err);
        attempts.push({ model, retry, error: errorMsg });
        console.warn(`[briefing] model=${model} retry=${retry} error=${errorMsg}`);

        if (
          errorMsg.includes("API_KEY_INVALID") ||
          errorMsg.includes("401") ||
          errorMsg.includes("403")
        ) {
          return res.json({
            briefing: fallbackBriefing,
            source: "deterministic-fallback",
            debug: {
              key_present: true,
              key_length: apiKey.length,
              auth_or_permission_error: true,
              error: errorMsg,
              attempts,
            },
          });
        }

        if (isTransientCapacityError(err) && retry === 0) {
          const jitterMs = 350 + Math.floor(Math.random() * 400);
          await sleep(jitterMs);
          continue;
        }
        break;
      }
    }
  }

  return res.json({
    briefing: fallbackBriefing,
    source: "deterministic-fallback",
    debug: {
      key_present: true,
      key_length: apiKey.length,
      reason: "Models busy or unavailable; served deterministic fallback.",
      attempts,
    },
  });
});

app.listen(port, host, () => {
  console.log(`Florida AAM Weather Guard running at http://${host}:${port}`);
});