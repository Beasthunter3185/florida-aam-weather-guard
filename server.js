import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import { GoogleGenAI } from "@google/genai";
import {
  AIRCRAFT_PRESETS,
  STORM_PRESETS,
  FLORIDA_STATIONS,
  resolveAircraft,
  computeSegmentRisk,
  fetchLiveMetar,
} from "./riskEngine.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const port = process.env.PORT || 8080;

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    service: "Florida AAM Weather Risk Guard (Node.js + HTML)",
    available_aircraft: Object.keys(AIRCRAFT_PRESETS),
    available_storms: Object.keys(STORM_PRESETS),
  });
});

app.post("/api/assess", async (req, res) => {
  const {
    aircraft_preset = "evtol_joby",
    custom_aircraft = null,
    storm_preset = "medium",
    station = "KLAL",
    route_distance_nm = 35,
    flight_heading_deg = 65,
    data_age_minutes = 5,
  } = req.body || {};

  const aircraft = resolveAircraft(aircraft_preset, custom_aircraft);
  const isSimulated = storm_preset !== "live";

  let weather;
  let stormLabel;
  let effectiveAgeMinutes = Number(data_age_minutes ?? 5);
  let liveMeta = null;

  if (!isSimulated) {
    try {
      const live = await fetchLiveMetar(station);
      weather = live.weather;
      stormLabel = live.label;
      effectiveAgeMinutes = live.dataAgeMinutes;
      liveMeta = { station: live.station, rawOb: live.rawOb };
    } catch (err) {
      // Safe fallback: trigger stale/missing telemetry safe hold rather than assuming clear skies
      const risk = computeSegmentRisk({
        aircraft,
        weather: null,
        routeDistanceNm: route_distance_nm,
        flightHeadingDeg: flight_heading_deg,
        dataAgeMinutes: 999,
      });
      return res.json({
        aircraft,
        is_simulated: false,
        storm_label: `Live METAR (${station}) Unavailable`,
        live_error: err.message,
        risk,
      });
    }
  } else {
    weather = STORM_PRESETS[storm_preset] || STORM_PRESETS.medium;
    stormLabel = weather.label;
  }

  const risk = computeSegmentRisk({
    aircraft,
    weather,
    routeDistanceNm: route_distance_nm,
    flightHeadingDeg: flight_heading_deg,
    dataAgeMinutes: effectiveAgeMinutes,
  });

  res.json({
    aircraft,
    is_simulated: isSimulated,
    storm_label: stormLabel,
    live_meta: liveMeta,
    risk,
  });
});

const BRIEFING_MODELS = ["gemini-3.5-flash-lite", "gemini-2.5-flash"];

function toFiniteNumber(value, fallback) {
  if (value === null || value === undefined || value === "") return fallback;
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}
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

  return (
    `${aircraft.name} scored ${risk.score}/100 (${risk.status}) under "${storm_label}". ` +
    `${triggersText} Recommended action: ${risk.action} ` +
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
    "Do NOT recalculate or alter any numbers or risk statuses; only explain them clearly in 3-4 concise sentences and remind the operator that human approval is required.",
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

        // If auth/request is invalid (400/401/403), don't waste time retrying models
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