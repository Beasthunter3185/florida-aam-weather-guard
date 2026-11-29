const PRODUCT_RULES = {
  metar: { freshMinutes: 45, agingMinutes: 90, critical: true },
  taf: { freshMinutes: 180, agingMinutes: 360, critical: true },
  pirep: { freshMinutes: 60, agingMinutes: 120, critical: false },
  gairmet: { freshMinutes: 180, agingMinutes: 360, critical: true },
  airsigmet: { freshMinutes: 180, agingMinutes: 360, critical: true },
};

function timestampMs(timestamp) {
  if (typeof timestamp === "number") return timestamp < 1e12 ? timestamp * 1000 : timestamp;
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
  const rules = PRODUCT_RULES[product] || { freshMinutes: 60, agingMinutes: 180 };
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
    needsSafeHold: Boolean(rules.critical && ["expired", "missing"].includes(freshnessState)),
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
    distanceNm: distanceNm === null ? null : Number(distanceNm.toFixed(1)),
    spatialUncertainty:
      distanceNm === null ? "unknown" : distanceNm > 20 ? "high" : distanceNm > 8 ? "moderate" : "low",
    needsSafeHold: false,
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
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLon / 2) ** 2;
  return 3440.065 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}
