import { assessDataFreshness } from "../services/dataFreshness.js";
import { FLORIDA_AIRPORTS } from "../data/floridaAirports.js";
import {
  annotateHazardAltitude,
  classifyReportTiming,
  hazardReason,
} from "./weatherState.js";

export function classifyCloudAltitudeBand({
  ceilingFt,
  cruiseAltitudeFt = 1500,
}) {
  if (typeof ceilingFt !== "number" || !Number.isFinite(ceilingFt)) {
    return {
      baseBand: "unknown",
      relation: "unknown",
      cloudTopFt: null,
    };
  }
  const baseBand =
    ceilingFt < 2000
      ? "low"
      : ceilingFt < 3500
        ? "mid"
        : "high";
  const relation =
    ceilingFt <= cruiseAltitudeFt - 500
      ? "below-cruise"
      : ceilingFt >= cruiseAltitudeFt + 500
        ? "above-cruise"
        : "at-cruise";
  const cloudTopFt =
    baseBand === "low"
      ? ceilingFt + 3000
      : baseBand === "mid"
        ? ceilingFt + 2500
        : ceilingFt + 2000;
  return {
    baseBand,
    relation,
    cloudTopFt: Number(Math.round(cloudTopFt / 100) * 100),
  };
}

export function mergeActiveHazards({
  inferredZones = [],
  placedEvents = [],
} = {}) {
  const inferred = Array.isArray(inferredZones)
    ? inferredZones.filter(Boolean).map((zone) => ({
        ...zone,
        origin: "inferred-live",
      }))
    : [];
  const placed = Array.isArray(placedEvents)
    ? placedEvents
        .filter((event) =>
          typeof event?.lat === "number" &&
          typeof event?.lon === "number"
        )
        .map((event, index) => {
          const preset = String(event.presetKey || "").toLowerCase();
          return {
            ...event,
            id: event.id || `USER-WX-${index + 1}`,
            origin: "user-placed",
            hazardType:
              preset.includes("large") || preset.includes("medium")
                ? "convective"
                : "modeled-weather",
            lat: Number(event.lat),
            lon: Number(event.lon),
            radiusNm: Math.max(8, Number(event.startRadiusNm) || 12),
            headingDeg: Number.isFinite(Number(event.headingDeg)) ? Number(event.headingDeg) : 90,
            speedKt: Number(event.speedKt) || 0,
            startMinute: Number(event.startMinute) || 0,
            durationMinutes: Number(event.durationMinutes) || 30,
            minAltFt: Number.isFinite(Number(event.minAltFt)) ? Number(event.minAltFt) : 0,
            maxAltFt: Number.isFinite(Number(event.maxAltFt))
              ? Math.max(Number(event.minAltFt) || 0, Number(event.maxAltFt))
              : 12000,
            sources: ["user-placed", event.presetKey || "custom"],
            sourceProducts: ["user-placed"],
          };
        })
    : [];
  const byId = new Map();
  for (const hazard of [...inferred, ...placed]) {
    if (!hazard?.id) continue;
    byId.set(hazard.id, hazard);
  }
  return Array.from(byId.values());
}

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
  cruiseAltitudeFt = 1500,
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
    const needsSafeHold =
      Boolean(taf && freshness.needsSafeHold) ||
      hazards.some((hazard) => hazard.product === "airsigmet");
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
      active_hazards: hazards.map((hazard) => {
        const annotated = annotateHazardAltitude(
          hazard,
          cruiseAltitudeFt
        );
        return {
          product: hazard.product,
          hazardType: hazard.hazardType || "unspecified",
          minAltFt: annotated.minAltFt,
          maxAltFt: annotated.maxAltFt,
          appliesAtAltitude: annotated.appliesAtAltitude,
          altitudeRelevance: annotated.altitudeRelevance,
          hazardReason: annotated.hazardReason,
          vertical_match: annotated.altitudeRelevance,
          horizontal_match:
            hazard.geometry?.type === "Point"
              ? "approximate 30 NM point radius"
              : "route point inside polygon",
        };
      }),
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

function geometryCenterAndRadius(geometry) {
  if (!geometry) return null;
  const pairs = [];
  const visit = (value) => {
    if (
      Array.isArray(value) &&
      value.length >= 2 &&
      Number.isFinite(Number(value[0])) &&
      Number.isFinite(Number(value[1]))
    ) {
      pairs.push([Number(value[0]), Number(value[1])]);
      return;
    }
    if (Array.isArray(value)) value.forEach(visit);
  };
  visit(geometry.coordinates);
  if (pairs.length === 0) return null;
  const lon = pairs.reduce((sum, pair) => sum + pair[0], 0) / pairs.length;
  const lat = pairs.reduce((sum, pair) => sum + pair[1], 0) / pairs.length;
  let maxDistance = 0;
  for (const [otherLon, otherLat] of pairs) {
    const latDelta = ((otherLat - lat) * Math.PI) / 180;
    const lonDelta = ((otherLon - lon) * Math.PI) / 180;
    const haversine =
      Math.sin(latDelta / 2) ** 2 +
      Math.cos((lat * Math.PI) / 180) *
        Math.cos((otherLat * Math.PI) / 180) *
        Math.sin(lonDelta / 2) ** 2;
    maxDistance = Math.max(
      maxDistance,
      3440.065 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine))
    );
  }
  return { lat, lon, radiusNm: Math.max(8, Math.min(80, maxDistance)) };
}

export function inferLiveHazardZones({
  metars = [],
  tafs = [],
  pireps = [],
  gairmets = [],
  sigmets = [],
  now = Date.now(),
} = {}) {
  const zones = [];
  let zoneIndex = 1;

  for (const record of [...gairmets, ...sigmets]) {
    if (!record) continue;
    const validFrom = timestampMs(record.validFrom);
    const validTo = timestampMs(record.validTo);
    if (validTo !== null && now > validTo) continue;
    if (validFrom !== null && now + 360 * 60000 < validFrom) continue;
    const center = geometryCenterAndRadius(record.geometry);
    if (!center) continue;
    const hazardType = String(record.hazardType || "").toLowerCase();
    zones.push({
      id: `INF-${String(record.sourceId || record.product || zoneIndex).replace(/[^A-Z0-9-]/gi, "-")}-${zoneIndex}`,
      sourceId: record.sourceId || null,
      product: record.product || null,
      origin: "inferred-live",
      hazardType:
        hazardType.includes("conv")
          ? "convective"
          : hazardType.includes("turb")
            ? "turbulence"
            : hazardType.includes("ice")
              ? "icing"
              : hazardType.includes("ifr")
                ? "ifr"
                : hazardType || "advisory",
      lat: center.lat,
      lon: center.lon,
      radiusNm: center.radiusNm,
      geometry: record.geometry,
      reportedAt: record.issuedAt || record.fetchedAt || null,
      issuedAt: record.issuedAt || record.fetchedAt || null,
      validFrom: record.validFrom,
      validTo: record.validTo,
      minAltFt: record.minAltFt ?? null,
      maxAltFt: record.maxAltFt ?? null,
      freezingLevelFt: record.freezingLevelFt ?? null,
      sources: [
        record.sourceId || record.product,
        record.rawText || record.hazardType || record.product,
      ].filter(Boolean),
      sourceProducts: [record.product].filter(Boolean),
      hazardReason: hazardReason(record),
    });
    zoneIndex += 1;
  }

  for (const metar of metars) {
    if (classifyReportTiming({
      sourceProducts: ["metar"],
      observedAt: metar.observedAt || metar.observedIso || null,
    }, now).expired) continue;
    const stationId = metar.stationId || metar.station;
    const airport =
      FLORIDA_AIRPORTS[stationId] ||
      Object.values(FLORIDA_AIRPORTS).find(
        (candidate) => candidate.metar_station_id === stationId
      );
    if (!airport) continue;
    const text = `${metar.rawOb || ""} ${metar.weather?.wxString || ""}`.toUpperCase();
    const gustSpread =
      typeof metar.weather?.wgst === "number" &&
      typeof metar.weather?.wspd === "number"
        ? metar.weather.wgst - metar.weather.wspd
        : 0;
    const cues = [];
    if (/\bTS\b|VCTS|CB|SQ|HEAVY\s+RA|\+\s*RA/.test(text)) cues.push("TS/VCTS/CB/squalls/heavy rain");
    if (gustSpread >= 15) cues.push(`gust-spread-${gustSpread}kt`);
    if (
      (metar.weather?.ceiling_ft !== null &&
        metar.weather?.ceiling_ft !== undefined &&
        metar.weather.ceiling_ft < 1000) ||
      (typeof metar.weather?.visib === "number" && metar.weather.visib < 3)
    ) {
      cues.push("localized-IFR-LIFR");
    }
    if (cues.length === 0) continue;
    zones.push({
      id: `INF-METAR-${stationId}-${zoneIndex}`,
      origin: "inferred-live",
      hazardType: cues.some((cue) => cue !== "localized-IFR-LIFR")
        ? "convective" : "ifr_lifr",
      lat: airport.lat,
      lon: airport.lon,
      radiusNm: 12,
      ceilingFt: metar.weather?.ceiling_ft ?? null,
      visibilitySm: metar.weather?.visib ?? null,
      windKt: metar.weather?.wspd ?? null,
      gustKt: metar.weather?.wgst ?? null,
      windDirectionDeg: metar.weather?.wdir ?? null,
      sources: [stationId, ...cues],
      sourceProducts: ["metar"],
      reportedAt: metar.observedAt || metar.observedIso || null,
      observedAt: metar.observedAt || metar.observedIso || null,
      hazardReason:
        cues.includes("localized-IFR-LIFR") && cues.length === 1
          ? "Low ceiling or visibility was reported below normal VFR minimums"
          : cues.some((cue) => cue.includes("gust-spread"))
            ? "A strong METAR gust spread indicates convective or outflow risk"
            : "Thunderstorm, cloud, squall, or heavy-rain cues were reported by METAR",
      validFrom: metar.observedAt || metar.observedIso || null,
      validTo: null,
    });
    zoneIndex += 1;
  }

  for (const taf of tafs) {
    const stationId = taf.stationId;
    const airport = FLORIDA_AIRPORTS[stationId];
    if (!airport) continue;
    const text = `${taf.rawText || ""} ${(taf.tafPeriods || [])
      .map((period) => `${period.changeType || ""} ${period.rawText || ""}`)
      .join(" ")}`.toUpperCase();
    const activePeriods = (taf.tafPeriods || []).filter((period) => {
      const from = timestampMs(period.fromTime);
      const to = timestampMs(period.toTime);
      return (
        (from === null || now >= from) &&
        (to === null || now <= to)
      );
    });
    const cues = [];
    if (/TS|VCTS|CB|SQ|\+RA|HEAVY\s+RA/.test(text)) cues.push("TS/VCTS/CB/TSRA cue");
    if (
      activePeriods.some(
        (period) =>
          (period.ceilingFt !== null &&
            period.ceilingFt !== undefined &&
            period.ceilingFt < 1000) ||
          (typeof period.visibilitySm === "number" && period.visibilitySm < 3)
      )
    ) {
      cues.push("TAF-IFR-LIFR");
    }
    const gustSpread = activePeriods.reduce((largest, period) => {
      const spread =
        typeof period.gustKt === "number" && typeof period.windKt === "number"
          ? period.gustKt - period.windKt
          : 0;
      return Math.max(largest, spread);
    }, 0);
    if (gustSpread >= 15) cues.push(`TAF-gust-spread-${gustSpread}kt`);
    if (cues.length === 0) continue;
    zones.push({
      id: `INF-TAF-${stationId}-${zoneIndex}`,
      origin: "inferred-live",
      hazardType: cues.some((cue) => cue !== "TAF-IFR-LIFR")
        ? "convective" : "ifr_lifr",
      lat: airport.lat,
      lon: airport.lon,
      radiusNm: 15,
      ceilingFt: activePeriods.find((period) =>
        typeof period.ceilingFt === "number"
      )?.ceilingFt ?? null,
      visibilitySm: activePeriods.find((period) =>
        typeof period.visibilitySm === "number"
      )?.visibilitySm ?? null,
      windKt: activePeriods.find((period) =>
        typeof period.windKt === "number"
      )?.windKt ?? null,
      gustKt: activePeriods.find((period) =>
        typeof period.gustKt === "number"
      )?.gustKt ?? null,
      windDirectionDeg: activePeriods.find((period) =>
        typeof period.windDirectionDeg === "number"
      )?.windDirectionDeg ?? null,
      sources: [stationId, ...cues],
      sourceProducts: ["taf"],
      reportedAt: taf.issuedAt || null,
      issuedAt: taf.issuedAt || null,
      hazardReason:
        cues.includes("TAF-IFR-LIFR") && cues.length === 1
          ? "TAF period predicts a low ceiling or reduced visibility"
          : cues.some((cue) => cue.includes("gust-spread"))
            ? "TAF predicts a strong gust spread and possible convection"
            : "TAF contains thunderstorm, squall, cloud, or heavy-rain cues",
      validFrom: taf.validFrom || null,
      validTo: taf.validTo || null,
    });
    zoneIndex += 1;
  }

  for (const report of pireps) {
    if (
      typeof report?.lat !== "number" ||
      typeof report?.lon !== "number" ||
      !["turbulence", "icing"].includes(report.hazardType)
    ) continue;
    if (classifyReportTiming({
      sourceProducts: ["pirep"],
      observedAt: report.observedAt || null,
    }, now).expired) continue;
    zones.push({
      id: `INF-PIREP-${zoneIndex++}`,
      origin: "inferred-live",
      hazardType: report.hazardType,
      lat: report.lat,
      lon: report.lon,
      radiusNm: 25,
      altitudeFt: report.altitudeFt ?? null,
      minAltFt: report.minAltFt ?? null,
      maxAltFt: report.maxAltFt ?? null,
      freezingLevelFt: report.freezingLevelFt ?? null,
      sources: [`PIREP:${report.stationId || "FLORIDA"}`],
      sourceProducts: ["pirep"],
      reportedAt: report.observedAt || null,
      observedAt: report.observedAt || null,
      hazardReason: hazardReason(report),
    });
  }

  const unique = new Map();
  for (const zone of zones) {
    const key = `${zone.lat.toFixed(2)}:${zone.lon.toFixed(2)}:${zone.hazardType}:${zone.minAltFt}:${zone.maxAltFt}:${zone.altitudeFt}:${zone.freezingLevelFt}`;
    if (!unique.has(key)) {
      unique.set(key, zone);
    } else {
      const existing = unique.get(key);
      existing.sources = Array.from(
        new Set([...(existing.sources || []), ...(zone.sources || [])])
      );
      existing.sourceProducts = Array.from(
        new Set([...(existing.sourceProducts || []), ...(zone.sourceProducts || [])])
      );
      existing.radiusNm = Math.max(existing.radiusNm || 0, zone.radiusNm || 0);
    }
  }
  return Array.from(unique.values());
}

export function hazardZoneToWeatherEvent(
  zone,
  assessmentTime = Date.now()
) {
  if (!zone) return null;
  const validFrom = Date.parse(zone.validFrom);
  const validTo = Date.parse(zone.validTo);
  const startMinute = Number.isFinite(validFrom)
    ? Math.max(0, Math.ceil((validFrom - assessmentTime) / 60000))
    : 0;
  const durationMinutes = Number.isFinite(validTo)
    ? Math.max(
        5,
        Math.floor((validTo - assessmentTime) / 60000) - startMinute
      )
    : 60;
  const hazardType = String(zone.hazardType || "").toLowerCase();
  const convective =
    hazardType.includes("convective") ||
    hazardType.includes("turbulence");
  const hasWind =
    Number.isFinite(Number(zone.windKt)) ||
    Number.isFinite(Number(zone.gustKt));
  return {
    id: zone.id,
    presetKey: convective ? "medium" : "small",
    shape: "cylinder",
    strengthProfile: "uniform",
    lat: zone.lat,
    lon: zone.lon,
    headingDeg: zone.headingDeg ?? 0,
    speedKt: zone.speedKt ?? 0,
    startMinute,
    startRadiusNm: zone.radiusNm,
    endRadiusNm: zone.radiusNm,
    durationMinutes,
    radialDecayPerNm: 0,
    minAltFt: zone.minAltFt ?? 0,
    maxAltFt: zone.maxAltFt ?? 45000,
    useCustomWind: hasWind,
    ...(hasWind
      ? {
          windKt: Number(zone.windKt) || 0,
          gustKt: Number(zone.gustKt ?? zone.windKt) || 0,
        }
      : {}),
    ...(Number.isFinite(Number(zone.visibilitySm))
      ? { visib: Number(zone.visibilitySm) }
      : {}),
    ...(Number.isFinite(Number(zone.ceilingFt))
      ? { ceiling_ft: Number(zone.ceilingFt) }
      : {}),
    wxString: convective ? "VCTS" : "",
    origin: "inferred-live",
    sourceReportIds: zone.sources,
    growthRateNmPerHour: zone.growthRateNmPerHour ?? 0,
    motionConfidence: zone.motionConfidence ?? 0,
    motionStatus: zone.motionStatus || "single snapshot",
  };
}

export function normalizeHazardFeature(feature, product) {
  const properties = feature?.properties || feature || {};
  const altitude = (feet, flightLevel) => {
    if (feet !== null && feet !== undefined && feet !== "" && Number.isFinite(Number(feet))) {
      return Number(feet);
    }
    if (flightLevel !== null && flightLevel !== undefined && flightLevel !== "" &&
        Number.isFinite(Number(flightLevel))) {
      return Number(flightLevel) * (product === "gairmet" ? 100 : 1);
    }
    return null;
  };
  return {
    sourceId:
      properties.seriesId ||
      properties.icaoId ||
      properties.id ||
      feature?.id ||
      null,
    product,
    issuedAt:
      properties.issueTime ||
      properties.issuedAt ||
      properties.reportTime ||
      null,
    validFrom: properties.validTimeFrom || properties.validFrom || properties.valid_start || properties.validTime || null,
    validTo: properties.validTimeTo || properties.validTo || properties.valid_end || null,
    minAltFt: altitude(properties.minAltFt ?? properties.altitudeLow1, properties.base),
    maxAltFt: altitude(properties.maxAltFt ?? properties.altitudeHi1, properties.top),
    freezingLevelFt: altitude(properties.freezingLevelFt, properties.level),
    altitudeUnits: "ft",
    hazardType: properties.hazard || properties.hazardType || properties.type || null,
    geometry: feature?.geometry || properties.geometry || null,
  };
}
