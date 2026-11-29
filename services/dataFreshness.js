import { FLORIDA_AIRPORTS } from "../data/floridaAirports.js";

const PRODUCT_RULES = {
  metar: { freshMinutes: 45, agingMinutes: 90, critical: true },
  taf: { freshMinutes: 180, agingMinutes: 360, critical: true },
  pirep: { freshMinutes: 60, agingMinutes: 120, critical: false },
  gairmet: { freshMinutes: 180, agingMinutes: 360, critical: true },
  sigmet: { freshMinutes: 180, agingMinutes: 360, critical: true },
  airsigmet: { freshMinutes: 180, agingMinutes: 360, critical: true },
};

function timestampMs(timestamp) {
  if (typeof timestamp === "number") {
    return timestamp < 1e12 ? timestamp * 1000 : timestamp;
  }
  if (typeof timestamp === "string" && /^\d+(\.\d+)?$/.test(timestamp)) {
    const numeric = Number(timestamp);
    return numeric < 1e12 ? numeric * 1000 : numeric;
  }
  return Date.parse(timestamp);
}

export function getFreshnessState(product, timestamp, now = Date.now()) {
  if (!timestamp) return "missing";
  const parsedTimestamp = timestampMs(timestamp);
  if (!Number.isFinite(parsedTimestamp)) return "missing";
  const ageMinutes = Math.max(0, (now - parsedTimestamp) / 60000);
  const rules =
    PRODUCT_RULES[product] || { freshMinutes: 60, agingMinutes: 180 };
  if (ageMinutes <= rules.freshMinutes) return "fresh";
  if (ageMinutes <= rules.agingMinutes) return "aging";
  return "expired";
}

export function assessDataFreshness(product, timestamp, now = Date.now()) {
  const freshnessState = getFreshnessState(product, timestamp, now);
  const rules = PRODUCT_RULES[product] || { critical: false };
  const parsedTimestamp = timestamp ? timestampMs(timestamp) : NaN;
  return {
    freshnessState,
    ageMinutes: Number.isFinite(parsedTimestamp)
      ? Math.max(0, Math.round((now - parsedTimestamp) / 60000))
      : null,
    needsSafeHold: Boolean(
      rules.critical &&
        ["expired", "missing"].includes(freshnessState)
    ),
  };
}

export function assessObservationCoverage(airport, observation) {
  if (!observation) {
    return {
      observationAvailable: false,
      distanceNm: null,
      spatialUncertainty: "high",
      needsSafeHold: true,
    };
  }
  const distanceNm =
    typeof airport?.lat === "number" &&
    typeof airport?.lon === "number" &&
    typeof observation.lat === "number" &&
    typeof observation.lon === "number"
      ? distanceNmBetween(airport, observation)
      : null;
  return {
    observationAvailable: true,
    distanceNm:
      distanceNm === null ? null : Number(distanceNm.toFixed(1)),
    spatialUncertainty:
      distanceNm === null
        ? "unknown"
        : distanceNm > 20
          ? "high"
          : distanceNm > 8
            ? "moderate"
            : "low",
    needsSafeHold: false,
  };
}

export function resolveRegionalObservation(
  airport,
  metarsByStation = {}
) {
  if (!airport) return null;
  const mappedStation =
    airport.metar_station_id ||
    airport.icao ||
    airport.code ||
    null;
  const onField =
    airport.has_metar_sensor !== false && mappedStation
      ? metarsByStation[mappedStation]
      : null;
  if (onField) {
    const onFieldFreshness = assessDataFreshness(
      "metar",
      onField.observedAt || onField.observedIso
    );
    if (!onFieldFreshness.needsSafeHold) {
      return {
        observation: onField,
        stationId: mappedStation,
        regionalProxy: false,
        distanceNm: 0,
        freshness: onFieldFreshness,
      };
    }
  }

  let nearest = null;
  for (const candidate of Object.values(FLORIDA_AIRPORTS)) {
    if (!candidate.has_metar_sensor) continue;
    const stationId = candidate.metar_station_id || candidate.icao;
    const observation = metarsByStation[stationId];
    if (!observation) continue;
    const freshness = assessDataFreshness(
      "metar",
      observation.observedAt || observation.observedIso
    );
    if (freshness.needsSafeHold) continue;
    const distanceNm = distanceNmBetween(airport, candidate);
    if (!nearest || distanceNm < nearest.distanceNm) {
      nearest = {
        observation,
        stationId,
        regionalProxy: true,
        distanceNm: Number(distanceNm.toFixed(1)),
        freshness,
      };
    }
  }
  return nearest;
}

export function buildDataQualitySummary({
  airports = [],
  metarSnapshot = null,
  tafSnapshot = null,
  pirepSnapshot = null,
  gairmetSnapshot = null,
  sigmetSnapshot = null,
  now = Date.now(),
} = {}) {
  const metars = metarSnapshot?.data || [];
  const tafs = tafSnapshot?.data || [];
  const pireps = pirepSnapshot?.data || [];
  const gairmets = gairmetSnapshot?.data || [];
  const sigmets = sigmetSnapshot?.data || [];
  const reasons = [];
  const metarsByStation = Object.fromEntries(
    metars.map((record) => [
      record.stationId || record.station,
      record,
    ])
  );

  for (const airport of airports) {
    const stationId = airport.metar_station_id || airport.icao;
    if (airport.has_metar_sensor === false) {
      const proxy = resolveRegionalObservation(airport, metarsByStation);
      if (proxy) {
        reasons.push({
          type: "metar",
          stationId: proxy.stationId,
          status: "fresh",
          ageMinutes: proxy.freshness?.ageMinutes ?? null,
          regionalProxy: true,
          proxyStationId: proxy.stationId,
          distanceNm: proxy.distanceNm,
        });
      } else {
        reasons.push({
          type: "metar",
          stationId,
          status: "missing",
          regionalProxy: false,
        });
      }
      continue;
    }

    const record = metarsByStation[stationId];
    const freshness = assessDataFreshness(
      "metar",
      record?.observedAt || record?.observedIso,
      now
    );
    if (!record) {
      const proxy = resolveRegionalObservation(airport, metarsByStation);
      reasons.push({
        type: "metar",
        stationId,
        status: "missing",
        regionalProxy: Boolean(proxy),
        proxyStationId: proxy?.stationId || null,
        distanceNm: proxy?.distanceNm ?? null,
      });
    } else if (freshness.needsSafeHold) {
      const proxy = resolveRegionalObservation(airport, metarsByStation);
      reasons.push({
        type: "metar",
        stationId,
        status: proxy ? "aging" : freshness.freshnessState,
        ageMinutes: freshness.ageMinutes,
        regionalProxy: Boolean(proxy),
        proxyStationId: proxy?.stationId || null,
        distanceNm: proxy?.distanceNm ?? null,
      });
    }
  }

  for (const [product, snapshot, records] of [
    ["taf", tafSnapshot, tafs],
    ["pirep", pirepSnapshot, pireps],
    ["gairmet", gairmetSnapshot, gairmets],
    ["sigmet", sigmetSnapshot, sigmets],
  ]) {
    if (snapshot?.source === "unavailable" || !snapshot) {
      reasons.push({ type: product, status: "missing" });
      continue;
    }
    if (snapshot?.source?.includes("fallback") && records.length > 0) {
      reasons.push({
        type: "pirep" === product ? "pirep" : product,
        status: "aging",
        source: "cache-fallback",
        fetchedAt: snapshot.fetchedAt,
      });
    }
  }

  const missingOrExpired = reasons.filter(
    (reason) =>
      ["missing", "expired"].includes(reason.status) &&
      reason.regionalProxy !== true
  );
  return {
    overall: missingOrExpired.length > 0 ? "HOLD" : "NOMINAL",
    reasons,
    missingOrExpired,
  };
}

function distanceNmBetween(a, b) {
  const radians = (degrees) => (degrees * Math.PI) / 180;
  const lat1 = radians(a.lat);
  const lat2 = radians(b.lat);
  const deltaLat = lat2 - lat1;
  const deltaLon = radians(b.lon - a.lon);
  const haversine =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(lat1) *
      Math.cos(lat2) *
      Math.sin(deltaLon / 2) ** 2;
  return (
    3440.065 *
    2 *
    Math.atan2(
      Math.sqrt(haversine),
      Math.sqrt(1 - haversine)
    )
  );
}
