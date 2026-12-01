import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FLORIDA_AIRPORTS } from "../data/floridaAirports.js";
import { parseMetarObservation } from "../engine/riskEngine.js";
import { normalizeHazardFeature } from "../engine/cloudAndHazardLayers.js";
import { assessDataFreshness } from "./dataFreshness.js";
import { snapshotAdvisories } from "../engine/nowcast.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SNAPSHOT_DIR = process.env.AVIATIONWEATHER_CACHE_DIR
  ? path.resolve(process.env.AVIATIONWEATHER_CACHE_DIR)
  : path.join(__dirname, "..", "data", "cache");
const FALLBACK_SNAPSHOT_PATH = path.join(
  __dirname,
  "..",
  "data",
  "weatherFallback.json"
);
const BASE_URL = "https://aviationweather.gov/api/data";
const USER_AGENT =
  process.env.AVIATIONWEATHER_USER_AGENT ||
  "florida-aam-weather-guard/1.0 (server-side weather ingestion)";
const REQUEST_GAP_MS = 650;
const REQUEST_TIMEOUT_MS = 12000;
const PRODUCT_TTLS_MS = {
  metar: 5 * 60 * 1000,
  taf: 15 * 60 * 1000,
  pirep: 10 * 60 * 1000,
  gairmet: 15 * 60 * 1000,
  airsigmet: 15 * 60 * 1000,
};
const RADAR_CELL_FEED_URL = process.env.MRMS_CELL_FEED_URL || "";

const memoryCache = new Map();
const inFlightProducts = new Map();
const advisoryHistory = [];
let nextRequestAt = 0;
let requestQueue = Promise.resolve();

function uniqueStationIds() {
  return [
    ...new Set(
      Object.values(FLORIDA_AIRPORTS)
        .map((airport) => airport.metar_station_id)
        .filter(Boolean)
    ),
  ];
}

function safeProductKey(product) {
  return String(product).replace(/[^a-z0-9-]/gi, "");
}

async function readDiskSnapshot(product) {
  try {
    const raw = await readFile(
      path.join(SNAPSHOT_DIR, `${safeProductKey(product)}.json`),
      "utf8"
    );
    const snapshot = JSON.parse(raw);
    if (snapshot && Array.isArray(snapshot.data)) {
      if (product === "gairmet") {
        snapshot.data = snapshot.data.map((record) =>
          record.altitudeUnits === "ft" ? record : {
            ...record,
            minAltFt: null,
            maxAltFt: null,
            freezingLevelFt: null,
          }
        );
      }
      return snapshot;
    }
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
  try {
    const raw = await readFile(FALLBACK_SNAPSHOT_PATH, "utf8");
    const bundle = JSON.parse(raw);
    const snapshot = bundle[product];
    return snapshot && Array.isArray(snapshot.data) ? snapshot : null;
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function saveSnapshot(product, snapshot) {
  await mkdir(SNAPSHOT_DIR, { recursive: true });
  await writeFile(
    path.join(SNAPSHOT_DIR, `${safeProductKey(product)}.json`),
    JSON.stringify(snapshot),
    "utf8"
  );
}

async function persistAdvisoryHistory() {
  await mkdir(SNAPSHOT_DIR, { recursive: true });
  await writeFile(
    path.join(SNAPSHOT_DIR, "advisory-history.json"),
    JSON.stringify(advisoryHistory),
    "utf8"
  );
}

async function restoreAdvisoryHistory() {
  if (advisoryHistory.length > 0) return;
  try {
    const raw = await readFile(
      path.join(SNAPSHOT_DIR, "advisory-history.json"),
      "utf8"
    );
    const saved = JSON.parse(raw);
    if (!Array.isArray(saved)) return;
    const cutoff = Date.now() - 90 * 60000;
    advisoryHistory.push(
      ...saved.filter((sample) => Number(sample?.sampledAt) >= cutoff)
    );
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
}

function requestJson(url) {
  const task = requestQueue.then(async () => {
    const delay = Math.max(0, nextRequestAt - Date.now());
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    nextRequestAt = Date.now() + REQUEST_GAP_MS;
    const controller =
      typeof AbortController === "function"
        ? new AbortController()
        : null;
    const timeout =
      controller
        ? setTimeout(
            () => controller.abort(),
            REQUEST_TIMEOUT_MS
          )
        : null;
    let response;
    try {
      response = await fetch(url, {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "application/geo+json, application/json",
        },
        signal: controller?.signal,
      });
    } finally {
      if (timeout) clearTimeout(timeout);
    }
    if (response.status === 204) {
      return [];
    }
    if (!response.ok) {
      throw new Error(`AviationWeather.gov request failed (HTTP ${response.status})`);
    }
    return response.json();
  });
  requestQueue = task.catch(() => {});
  return task;
}

function normalizeTaf(row) {
  const stationId = String(row?.icaoId || row?.stationId || "").toUpperCase();
  const periods = Array.isArray(row?.fcsts) ? row.fcsts : Array.isArray(row?.tafPeriods) ? row.tafPeriods : [];
  return {
    stationId,
    issuedAt: row?.issueTime || row?.issuedAt || null,
    validFrom: row?.validTimeFrom || row?.validFrom || null,
    validTo: row?.validTimeTo || row?.validTo || null,
    fetchedAt: new Date().toISOString(),
    rawText: row?.rawTAF || row?.rawText || "",
    tafPeriods: periods.map((period) => ({
      fromTime: period?.timeFrom ?? period?.fromTime ?? null,
      toTime: period?.timeTo ?? period?.toTime ?? null,
      windKt: finiteOrNull(period?.wspd ?? period?.windKt),
      gustKt: finiteOrNull(period?.wgst ?? period?.gustKt),
      windDirectionDeg: finiteOrNull(period?.wdir ?? period?.windDirectionDeg),
      visibilitySm: finiteOrNull(period?.visib ?? period?.visibilitySm),
      ceilingFt: ceilingFromClouds(period?.clouds) ?? finiteOrNull(period?.ceilingFt),
      changeType: period?.fcstChange || period?.changeType || "base",
      probability: finiteOrNull(period?.probability),
    })),
  };
}

function normalizePirep(row) {
  const properties = row?.properties || row || {};
  const turbulence =
    properties.turbulence || properties.turbulenceType || properties.turbulenceIntensity || properties.tbInt1;
  const icing = properties.icing || properties.icingType || properties.icingIntensity || properties.icgInt1;
  const flightLevel = finiteOrNull(properties.fltlvl);
  return {
    stationId: properties.icaoId || properties.stationId || null,
    observedAt: properties.obsTime || properties.reportTime || null,
    lat: finiteOrNull(properties.lat ?? row?.geometry?.coordinates?.[1]),
    lon: finiteOrNull(properties.lon ?? row?.geometry?.coordinates?.[0]),
    altitudeFt: finiteOrNull(properties.altitude ?? properties.altFt) ??
      (flightLevel === null ? null : flightLevel * 100),
    hazardType: turbulence
      ? "turbulence"
      : icing
        ? "icing"
        : properties.clouds
          ? "clouds"
          : "pilot_report",
    rawText: properties.rawOb || properties.rawText || null,
  };
}

function normalizeRadarCellFeature(feature) {
  const properties = feature?.properties || feature || {};
  if (!feature?.geometry?.coordinates) return null;
  const timestamp =
    properties.observedAt ||
    properties.observation_time ||
    properties.validTime ||
    new Date().toISOString();
  return {
    sourceId:
      String(
        properties.cellId ||
        properties.id ||
        feature.id ||
        "RADAR-CELL"
      ),
    product: "mrms-radar",
    hazardType: properties.hazardType || "convective",
    geometry: feature.geometry,
    issuedAt: timestamp,
    validFrom: timestamp,
    validTo:
      properties.validTo ||
      new Date(Date.parse(timestamp) + 30 * 60000).toISOString(),
    minAltFt: finiteOrNull(properties.minAltFt) ?? 0,
    maxAltFt: finiteOrNull(properties.maxAltFt) ?? 45000,
    reflectivityDbz: finiteOrNull(properties.reflectivityDbz),
    rawText:
      properties.description ||
      "MRMS-derived reflectivity cell",
    altitudeUnits: "ft",
  };
}

async function fetchRadarCells() {
  if (!RADAR_CELL_FEED_URL) {
    return {
      data: [],
      source: "not-configured",
      fetchedAt: null,
    };
  }
  try {
    const payload = await requestJson(RADAR_CELL_FEED_URL);
    const rows = asRows(payload);
    const data = rows.map(normalizeRadarCellFeature).filter(Boolean);
    const snapshot = {
      data,
      source: "mrms-decoded-geojson",
      fetchedAt: new Date().toISOString(),
    };
    advisoryHistory.push(
      ...snapshotAdvisories(snapshot.data, snapshot.fetchedAt)
    );
    const cutoff = Date.now() - 90 * 60000;
    while (
      advisoryHistory.length > 0 &&
      advisoryHistory[0].sampledAt < cutoff
    ) advisoryHistory.shift();
    await persistAdvisoryHistory();
    return snapshot;
  } catch (error) {
    return {
      data: [],
      source: "unavailable",
      fetchedAt: null,
      error: error.message,
    };
  }
}

function finiteOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function ceilingFromClouds(clouds) {
  if (!Array.isArray(clouds)) return null;
  const layer = clouds
    .filter((cloud) => ["BKN", "OVC", "VV"].includes(cloud?.cover))
    .map((cloud) => finiteOrNull(cloud.base))
    .filter((base) => base !== null && base >= 0)
    .sort((a, b) => a - b)[0];
  return layer ?? 10000;
}

function asRows(payload) {
  if (Array.isArray(payload)) return payload;
  return Array.isArray(payload?.features) ? payload.features : [];
}

function overlapsFloridaBounds(geometry) {
  if (!geometry?.coordinates) return true;
  const coordinatePairs = [];
  const visit = (value) => {
    if (
      Array.isArray(value) &&
      value.length >= 2 &&
      Number.isFinite(Number(value[0])) &&
      Number.isFinite(Number(value[1]))
    ) {
      coordinatePairs.push([Number(value[0]), Number(value[1])]);
      return;
    }
    if (Array.isArray(value)) value.forEach(visit);
  };
  visit(geometry.coordinates);
  if (coordinatePairs.length === 0) return true;
  const longitudes = coordinatePairs.map(([lon]) => lon);
  const latitudes = coordinatePairs.map(([, lat]) => lat);
  return (
    Math.max(...longitudes) >= -87.7 &&
    Math.min(...longitudes) <= -79.8 &&
    Math.max(...latitudes) >= 24.3 &&
    Math.min(...latitudes) <= 31.1
  );
}

function addItemFreshness(record, product, now = Date.now()) {
  const timestamp =
    product === "metar"
      ? record.observedAt
      : product === "taf"
        ? record.issuedAt || record.fetchedAt
        : product === "pirep"
          ? record.observedAt
          : record.fetchedAt;
  const freshness = assessDataFreshness(product, timestamp, now);
  let freshnessState = freshness.freshnessState;
  if (
    ["gairmet", "airsigmet"].includes(product) &&
    record.validFrom &&
    record.validTo
  ) {
    const from = freshnessTimestampMs(record.validFrom);
    const to = freshnessTimestampMs(record.validTo);
    if (from !== null && to !== null && now > to) freshnessState = "expired";
    else if (from !== null && to !== null && now >= from && now <= to) freshnessState = "fresh";
  }
  return {
    ...record,
    freshnessState,
    ageMinutes: freshness.ageMinutes,
    needsSafeHold:
      ["metar", "taf", "gairmet", "airsigmet"].includes(product) &&
      ["expired", "missing"].includes(freshnessState),
  };
}

function freshnessTimestampMs(value) {
  if (typeof value === "number") return value < 1e12 ? value * 1000 : value;
  if (typeof value === "string" && /^\d+(\.\d+)?$/.test(value)) {
    const numeric = Number(value);
    return numeric < 1e12 ? numeric * 1000 : numeric;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function fetchProductOnce(product, urlFactory, normalizer = (row) => row) {
  const cached = memoryCache.get(product);
  if (cached && Date.now() - Date.parse(cached.fetchedAt) < PRODUCT_TTLS_MS[product]) {
    return cached;
  }

  try {
    const rows = [];
    for (const url of urlFactory()) {
      rows.push(...asRows(await requestJson(url)));
    }
    if (
      rows.length === 0 &&
      ["metar", "taf"].includes(product)
    ) {
      const fallback = cached || (await readDiskSnapshot(product));
      if (fallback) {
        const cacheSnapshot = {
          ...fallback,
          data: fallback.data.map((record) =>
            addItemFreshness({ ...record, source: "cache-fallback" }, product)
          ),
          source: "cache-fallback",
          fetchedAt: fallback.fetchedAt,
          error: "AviationWeather.gov returned HTTP 204 (no METAR/TAF records).",
        };
        memoryCache.set(product, cacheSnapshot);
        return cacheSnapshot;
      }
    }
    const fetchedAt = new Date().toISOString();
    const snapshot = {
      data: rows
        .map((row) => normalizer(row))
        .filter(Boolean)
        .filter(
          (record) =>
            !["gairmet", "airsigmet"].includes(product) ||
            overlapsFloridaBounds(record.geometry)
        )
        .map((record) => ({
          ...record,
          ...(product === "metar"
            ? {
                lat: finiteOrNull(record.lat) ??
                  FLORIDA_AIRPORTS[record.stationId]?.lat ??
                  null,
                lon: finiteOrNull(record.lon) ??
                  FLORIDA_AIRPORTS[record.stationId]?.lon ??
                  null,
              }
            : {}),
          source: "aviationweather.gov",
          fetchedAt,
        }))
        .map((record) => addItemFreshness(record, product)),
      source: "aviationweather.gov",
      fetchedAt,
    };
    memoryCache.set(product, snapshot);
    if (["gairmet", "airsigmet"].includes(product)) {
      await restoreAdvisoryHistory();
      advisoryHistory.push(
        ...snapshotAdvisories(snapshot.data, snapshot.fetchedAt)
      );
      const cutoff = Date.now() - 90 * 60000;
      while (
        advisoryHistory.length > 0 &&
        advisoryHistory[0].sampledAt < cutoff
      ) advisoryHistory.shift();
      await persistAdvisoryHistory();
    }
    try {
      await saveSnapshot(product, snapshot);
    } catch (error) {
      console.warn(
        `[weather-ingestion] ${product} snapshot could not be written to disk: ${error.message}`
      );
    }
    return snapshot;
  } catch (error) {
    const fallback = cached || (await readDiskSnapshot(product));
    if (fallback) {
      memoryCache.set(product, {
        ...fallback,
        data: fallback.data.map((record) =>
          addItemFreshness({ ...record, source: "cache-fallback" }, product)
        ),
        source: "cache-fallback",
      });
      return {
        ...fallback,
        data: fallback.data.map((record) => ({
          ...addItemFreshness({ ...record, source: "cache-fallback" }, product),
        })),
        source: "cache-fallback",
        error: error.message,
      };
    }
    return {
      data: [],
      source: "unavailable",
      fetchedAt: null,
      error: error.message,
    };
  }
}

function fetchProduct(product, urlFactory, normalizer) {
  if (inFlightProducts.has(product)) return inFlightProducts.get(product);
  const task = fetchProductOnce(product, urlFactory, normalizer).finally(() => {
    inFlightProducts.delete(product);
  });
  inFlightProducts.set(product, task);
  return task;
}

function idsUrl(product, ids) {
  const url = new URL(`${BASE_URL}/${product}`);
  url.searchParams.set("ids", ids.join(","));
  url.searchParams.set("format", "json");
  return url.toString();
}

function floridaBoundsUrl(product, hours) {
  const url = new URL(`${BASE_URL}/${product}`);
  url.searchParams.set("format", product === "pirep" ? "json" : "geojson");
  if (product === "pirep") {
    url.searchParams.set("bbox", "24.3,-87.7,31.1,-79.8");
    url.searchParams.set("age", String(hours));
  }
  return url.toString();
}

export async function fetchWeatherSnapshot({ stations = uniqueStationIds() } = {}) {
  await restoreAdvisoryHistory();
  const ids = [...new Set(stations.map((station) => String(station).toUpperCase()))];
  const batches = [];
  for (let i = 0; i < ids.length; i += 20) batches.push(ids.slice(i, i + 20));
  const [metar, taf, pirep, gairmet, airsigmet] = await Promise.all([
    fetchProduct("metar", () => batches.map((batch) => idsUrl("metar", batch)), (row) =>
      parseMetarObservation(row, row?.icaoId)
    ),
    fetchProduct("taf", () => batches.map((batch) => idsUrl("taf", batch)), normalizeTaf),
    fetchProduct("pirep", () => [floridaBoundsUrl("pirep", 3)], normalizePirep),
    fetchProduct("gairmet", () => [floridaBoundsUrl("gairmet", 6)], (row) =>
      normalizeHazardFeature(row, "gairmet")
    ),
    fetchProduct("airsigmet", () => [floridaBoundsUrl("airsigmet", 6)], (row) =>
      normalizeHazardFeature(row, "airsigmet")
    ),
  ]);
  const radar = await fetchRadarCells();
  return {
    fetchedAt: new Date().toISOString(),
    metar,
    taf,
    pirep,
    gairmet,
    airsigmet,
    radar,
    advisoryHistory: advisoryHistory.map((sample) => ({ ...sample })),
  };
}

export function normalizeTafRecord(row) {
  return normalizeTaf(row);
}
