import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { FLORIDA_AIRPORTS } from "../data/floridaAirports.js";
import { buildForecastFrames } from "../engine/cloudAndHazardLayers.js";
import {
  assessDataFreshness,
  assessObservationCoverage,
} from "../services/dataFreshness.js";
import {
  AIRCRAFT_PRESETS,
  computeSegmentRisk,
  evaluateCandidateAirports,
  parseMetarObservation,
  simulateFlightTimeline,
} from "../riskEngine.js";

test("Florida airport catalog has coordinates and an explicit observation mapping", () => {
  for (const airport of Object.values(FLORIDA_AIRPORTS)) {
    assert.ok(airport.icao);
    assert.ok(Number.isFinite(airport.lat) && airport.lat >= 24 && airport.lat <= 32);
    assert.ok(Number.isFinite(airport.lon) && airport.lon >= -88 && airport.lon <= -79);
    assert.ok(airport.metar_station_id);
    assert.ok(FLORIDA_AIRPORTS[airport.metar_station_id]);
  }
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

test("route timeline never applies a distant station METAR outside its coverage radius", () => {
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
  assert.equal(simulation.timeline[0].weather_source, "none");
  assert.equal(simulation.timeline[0].risk.status, "HOLD (SAFE DEFAULT)");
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
