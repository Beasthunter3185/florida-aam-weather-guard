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

app.post("/api/briefing", async (req, res) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(503).json({
      error: "GEMINI_API_KEY is not configured. Deterministic risk assessment remains active.",
    });
  }

  try {
    const ai = new GoogleGenAI({ apiKey });
    const assessment = req.body?.assessment;
    const prompt = [
      "You are an aviation safety assistant summarizing a deterministic flight risk calculation for an AAM flight dispatcher.",
      "Do NOT recalculate or alter any numbers or risk statuses; only explain them clearly in 3-4 concise sentences and remind the operator that human approval is required.",
      JSON.stringify(assessment),
    ].join("\n");

    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: prompt,
    });

    res.json({ briefing: response.text });
  } catch (err) {
    res.status(500).json({ error: err.message || "Failed to generate briefing" });
  }
});

app.listen(port, "127.0.0.1", () => {
  console.log(`Florida AAM Weather Guard running at http://127.0.0.1:${port}`);
});