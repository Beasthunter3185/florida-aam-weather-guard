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
  resolveAircraft,
  computeSegmentRisk,
  simulateFlightTimeline,
  fetchLiveMetar,
} from "./riskEngine.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const port = process.env.PORT || 8080;

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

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
    available_storms: Object.keys(STORM_PRESETS),
    stations: FLORIDA_STATIONS,
  });
});

app.post("/api/assess", async (req, res) => {
  const {
    aircraft_preset = "evtol_joby",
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
  } = req.body || {};

  const aircraft = resolveAircraft(aircraft_preset, custom_aircraft);
  const isLive = storm_preset === "live";
  const safeDistanceNm = Math.max(1, toFiniteNumber(route_distance_nm, 35));
  const safeHeadingDeg = toFiniteNumber(flight_heading_deg, 65);
  const safeAgeMinutes = Math.max(0, toFiniteNumber(data_age_minutes, 5));
  const safeStepMinutes = Math.max(1, toFiniteNumber(step_minutes, DEFAULT_SIM_STEP_MINUTES));
  const cleanStation =
    String(station || "KLAL")
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "") || "KLAL";

  let weather;
  let stormLabel;
  let effectiveAgeMinutes = safeAgeMinutes;
  let liveMeta = null;

  if (isLive) {
    try {
      const live = await fetchLiveMetar(cleanStation);
      weather = live.weather;
      stormLabel = live.label;
      effectiveAgeMinutes = live.dataAgeMinutes;
      liveMeta = { station: live.station, rawOb: live.rawOb };
    } catch (err) {
      const simulation = simulateFlightTimeline({
        aircraft,
        baselineWeather: null,
        origin,
        destination,
        routeDistanceNm: safeDistanceNm,
        flightHeadingDeg: safeHeadingDeg,
        dataAgeMinutes: 999,
        weatherEvents: weather_events,
        stepMinutes: safeStepMinutes,
      });

      const risk = computeSegmentRisk({
        aircraft,
        weather: null,
        routeDistanceNm: safeDistanceNm,
        flightHeadingDeg: safeHeadingDeg,
        dataAgeMinutes: 999,
        aircraftPos: origin,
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
    // Use calm corridor baseline outside active placed events so placed cells drive time-step variation
    weather = CLEAR_BASELINE_WEATHER;
    const presetInfo = STORM_PRESETS[storm_preset];
    stormLabel = presetInfo
      ? `${CLEAR_BASELINE_WEATHER.label} (Event default: ${presetInfo.label})`
      : CLEAR_BASELINE_WEATHER.label;
  }

  const simulation = simulateFlightTimeline({
    aircraft,
    baselineWeather: weather,
    origin,
    destination,
    routeDistanceNm: safeDistanceNm,
    flightHeadingDeg: safeHeadingDeg,
    dataAgeMinutes: effectiveAgeMinutes,
    weatherEvents: weather_events,
    stepMinutes: safeStepMinutes,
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
      });

  res.json({
    aircraft,
    is_simulated: !isLive,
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
  const optionsText =
    Array.isArray(risk.pilot_options) && risk.pilot_options.length > 0
      ? ` Pilot options: ${risk.pilot_options.map((o) => `${o.title} (${o.feasible ? "feasible" : "constrained"})`).join("; ")}.`
      : "";

  return (
    `${aircraft.name} scored ${risk.score}/100 (${risk.status}) under "${storm_label}". ` +
    `${triggersText} Recommended action: ${risk.action}${optionsText} ` +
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
    "You are an aviation safety assistant summarizing a deterministic flight risk calculation for an AAM flight dispatcher.",
    "Do NOT recalculate or alter any numbers or risk statuses; explain the risk, whether skirting around active weather is viable given extra distance/time/battery reserve, and what pilot options apply when not GO. Remind the operator that human approval is required.",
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

app.listen(port, "127.0.0.1", () => {
  console.log(`Florida AAM Weather Guard running at http://127.0.0.1:${port}`);
});