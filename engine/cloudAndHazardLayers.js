import { assessDataFreshness } from "../services/dataFreshness.js";

function timestampMs(value) {
  if (typeof value === "number") return value < 1e12 ? value * 1000 : value;
  if (typeof value === "string" && /^\d+(\.\d+)?$/.test(value)) {
    const numeric = Number(value);
    return numeric < 1e12 ? numeric * 1000 : numeric;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function periodAt(periods, timeMs) {
  return (periods || []).find((period) => {
    const from = timestampMs(period.fromTime);
    const to = timestampMs(period.toTime);
    return from !== null && to !== null && timeMs >= from && timeMs < to;
  }) || null;
}

function includesPoint(geometry, point) {
  if (!geometry?.type || !Array.isArray(geometry.coordinates) || !point) return false;
  if (geometry.type === "Point") {
    const [lon, lat] = geometry.coordinates;
    const latDelta = ((lat - point.lat) * Math.PI) / 180;
    const lonDelta = ((lon - point.lon) * Math.PI) / 180;
    const haversine =
      Math.sin(latDelta / 2) ** 2 +
      Math.cos((point.lat * Math.PI) / 180) *
        Math.cos((lat * Math.PI) / 180) *
        Math.sin(lonDelta / 2) ** 2;
    const distanceNm = 3440.065 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
    return distanceNm <= 30;
  }
  const polygons =
    geometry.type === "Polygon"
      ? [geometry.coordinates]
      : geometry.type === "MultiPolygon"
        ? geometry.coordinates
        : [];
  const insideRing = (ring) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      const intersects =
        yi > point.lat !== yj > point.lat &&
        point.lon < ((xj - xi) * (point.lat - yi)) / (yj - yi || Number.EPSILON) + xi;
      if (intersects) inside = !inside;
    }
    return inside;
  };
  return polygons.some(
    (polygon) =>
      polygon.length > 0 &&
      insideRing(polygon[0]) &&
      !polygon.slice(1).some((hole) => insideRing(hole))
  );
}

export function buildForecastFrames({
  aircraft,
  timeline = [],
  tafs = [],
  pireps = [],
  gairmets = [],
  airsigmets = [],
  fetchedAt = new Date().toISOString(),
  now = Date.now(),
}) {
  return timeline.map((step) => {
    const arrivalMs = now + Math.max(0, Number(step.time_minute) || 0) * 60000;
    const activeTaf = (record) => periodAt(record.tafPeriods, arrivalMs);
    const taf =
      tafs.find(
        (record) => record.stationId === step.active_zone_code && activeTaf(record)
      ) || tafs.find((record) => activeTaf(record));
    const period = taf ? periodAt(taf.tafPeriods, arrivalMs) : null;
    const point = step.aircraft_position;
    const hazards = [...gairmets, ...airsigmets].filter(
      (record) =>
        (!record.validFrom || arrivalMs >= timestampMs(record.validFrom)) &&
        (!record.validTo || arrivalMs <= timestampMs(record.validTo)) &&
        includesPoint(record.geometry, point)
    );
    const nearbyPireps = pireps.filter((report) => {
      const observedAt = timestampMs(report.observedAt);
      if (
        observedAt === null ||
        arrivalMs - observedAt > 120 * 60000 ||
        typeof report.lat !== "number" ||
        typeof report.lon !== "number" ||
        !point
      ) {
        return false;
      }
      const latDelta = ((report.lat - point.lat) * Math.PI) / 180;
      const lonDelta = ((report.lon - point.lon) * Math.PI) / 180;
      const haversine =
        Math.sin(latDelta / 2) ** 2 +
        Math.cos((point.lat * Math.PI) / 180) *
          Math.cos((report.lat * Math.PI) / 180) *
          Math.sin(lonDelta / 2) ** 2;
      const distanceNm = 3440.065 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
      return distanceNm <= 30;
    });
    const ceilingFt = period?.ceilingFt ?? step.risk?.metrics?.ceiling_ft ?? null;
    const visibilitySm = period?.visibilitySm ?? step.risk?.metrics?.vis_sm ?? null;
    const windKt = period?.windKt ?? step.risk?.metrics?.wind_kt ?? null;
    const gustKt = period?.gustKt ?? step.risk?.metrics?.gust_kt ?? null;
    const freshness = taf
      ? assessDataFreshness("taf", taf.issuedAt || taf.fetchedAt || fetchedAt, now)
      : assessDataFreshness("taf", null, now);
    const needsSafeHold = freshness.needsSafeHold || hazards.some((hazard) => hazard.product === "airsigmet");
    const windDirection = period?.windDirectionDeg;
    const windAngle =
      typeof windDirection === "number" &&
      typeof step.aircraft_heading_deg === "number"
        ? ((windDirection - step.aircraft_heading_deg) * Math.PI) / 180
        : null;
    const crosswindKt =
      windKt !== null && windAngle !== null
        ? Math.abs(windKt * Math.sin(windAngle))
        : step.risk?.metrics?.crosswind_kt ?? null;
    const windLimitExceeded =
      (typeof gustKt === "number" && gustKt > (aircraft?.max_gust_kt ?? Infinity)) ||
      (typeof crosswindKt === "number" &&
        crosswindKt > (aircraft?.max_crosswind_kt ?? Infinity));
    const elapsedHours = Math.max(0, Number(step.time_minute) || 0) / 60;
    const batteryPct =
      typeof aircraft?.battery_range_nm === "number" && aircraft.battery_range_nm > 0
        ? Number(
            Math.max(
              0,
              100 -
                ((Number(step.flown_nm) || 0) / aircraft.battery_range_nm) * 100
            ).toFixed(1)
          )
        : null;
    const batteryReserveBreach =
      batteryPct !== null && batteryPct < (aircraft?.min_reserve_pct ?? 0);
    const status =
      needsSafeHold ||
      String(step.risk?.status || "").startsWith("HOLD") ||
      windLimitExceeded ||
      batteryReserveBreach ||
      hazards.some((hazard) => hazard.product === "airsigmet")
        ? "RED"
        : hazards.length > 0 ||
            (typeof step.risk?.score === "number" && step.risk.score >= 50) ||
            (ceilingFt !== null && ceilingFt < 3000) ||
            (visibilitySm !== null && visibilitySm < 5)
          ? "YELLOW"
          : "GREEN";
    return {
      time_minute: step.time_minute,
      valid_at: new Date(arrivalMs).toISOString(),
      status,
      weather_source: period ? `taf:${taf.stationId}` : step.weather_source,
      wind_kt: windKt,
      gust_kt: period?.gustKt ?? step.risk?.metrics?.gust_kt ?? null,
      crosswind_kt: crosswindKt,
      visibility_sm: visibilitySm,
      ceiling_ft: ceilingFt,
      active_hazards: hazards.map((hazard) => ({
        product: hazard.product,
        hazardType: hazard.hazardType || "unspecified",
        minAltFt: hazard.minAltFt ?? null,
        maxAltFt: hazard.maxAltFt ?? null,
        vertical_match: "unknown; aircraft altitude is not modeled",
        horizontal_match:
          hazard.geometry?.type === "Point"
            ? "approximate 30 NM point radius"
            : "route point inside polygon",
      })),
      nearby_pireps: nearbyPireps.slice(0, 5).map((report) => ({
        hazardType: report.hazardType,
        altitudeFt: report.altitudeFt,
        observedAt: report.observedAt,
      })),
      pirep_absence_is_clear_air_evidence: false,
      freshness_state: freshness.freshnessState,
      needsSafeHold,
      projected_battery_pct: batteryPct,
      elapsed_hours: Number(elapsedHours.toFixed(2)),
    };
  });
}

export function normalizeHazardFeature(feature, product) {
  const properties = feature?.properties || feature || {};
  const minAltFt = properties.minAltFt ?? properties.base;
  const maxAltFt = properties.maxAltFt ?? properties.top;
  return {
    product,
    validFrom: properties.validTimeFrom || properties.validFrom || properties.valid_start || null,
    validTo: properties.validTimeTo || properties.validTo || properties.valid_end || null,
    minAltFt: minAltFt !== null && minAltFt !== undefined && minAltFt !== "" &&
        Number.isFinite(Number(minAltFt))
      ? Number(minAltFt)
      : null,
    maxAltFt: maxAltFt !== null && maxAltFt !== undefined && maxAltFt !== "" &&
        Number.isFinite(Number(maxAltFt))
      ? Number(maxAltFt)
      : null,
    hazardType: properties.hazard || properties.hazardType || properties.type || null,
    geometry: feature?.geometry || properties.geometry || null,
  };
}
