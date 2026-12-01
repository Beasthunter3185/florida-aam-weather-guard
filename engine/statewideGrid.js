import {
  pointInFloridaBoundary,
} from "../data/floridaBoundary.js";
import { FLORIDA_AIRPORTS } from "../data/floridaAirports.js";
import {
  evaluateLowAltitudeBand,
  evaluateWeatherEventAtTime,
  normalizeWeatherEvent,
  sampleEventWeatherAtPoint,
} from "./riskEngine.js";
import { classifyCloudAltitudeBand } from "./cloudAndHazardLayers.js";
import {
  classifyHazardAltitude,
  classifyReportTiming,
  verticalClearanceFt,
} from "./weatherState.js";
import { applyAdvisoryNowcastAtMinute } from "./nowcast.js";

function timestampMs(value) {
  if (typeof value === "number") return value < 1e12 ? value * 1000 : value;
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const numeric = Number(value);
    return numeric < 1e12 ? numeric * 1000 : numeric;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function distanceNm(a, b) {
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

function periodAt(periods, arrivalMs) {
  return (periods || []).find((period) => {
    const from = timestampMs(period.fromTime);
    const to = timestampMs(period.toTime);
    return (
      (from === null || arrivalMs >= from) &&
      (to === null || arrivalMs < to)
    );
  }) || null;
}

function coverageLabel(ceilingFt) {
  if (typeof ceilingFt !== "number") return "CLR";
  if (ceilingFt < 1000) return "OVC";
  if (ceilingFt <= 3000) return "BKN";
  if (ceilingFt <= 6500) return "SCT";
  return "CLR";
}

function flightCategory(visibilitySm, ceilingFt) {
  if (
    (typeof visibilitySm === "number" && visibilitySm < 1) ||
    (typeof ceilingFt === "number" && ceilingFt < 500)
  ) {
    return "LIFR";
  }
  if (
    (typeof visibilitySm === "number" && visibilitySm < 3) ||
    (typeof ceilingFt === "number" && ceilingFt < 1000)
  ) {
    return "IFR";
  }
  if (
    (typeof visibilitySm === "number" && visibilitySm < 5) ||
    (typeof ceilingFt === "number" && ceilingFt <= 3000)
  ) {
    return "MVFR";
  }
  return "VFR";
}

function movedZone(zone, minute) {
  if (zone.projected === true && Number.isFinite(zone.motionConfidence)) {
    return applyAdvisoryNowcastAtMinute(zone, minute);
  }
  const bearingDeg =
    typeof zone.headingDeg === "number" ? zone.headingDeg : 90;
  const speedKt =
    typeof zone.speedKt === "number" ? zone.speedKt : 0;
  const bearing = (bearingDeg * Math.PI) / 180;
  const movedNm = speedKt * (minute / 60);
  return {
    lat: zone.lat + (Math.cos(bearing) * movedNm) / 60,
    lon:
      zone.lon +
      (Math.sin(bearing) * movedNm) /
        (60 * Math.cos((zone.lat * Math.PI) / 180)),
    radiusNm: Math.max(12, Number(zone.radiusNm) || 12),
  };
}

const FLORIDA_GRID_CACHE = new Map();

function buildFloridaGrid(spacingDeg = 0.0225) {
  const cacheKey = Number(spacingDeg).toFixed(4);
  if (FLORIDA_GRID_CACHE.has(cacheKey)) {
    return FLORIDA_GRID_CACHE.get(cacheKey);
  }
  const cells = [];
  for (let lat = 24.25; lat <= 31.1; lat += spacingDeg) {
    for (let lon = -87.65; lon <= -79.7; lon += spacingDeg) {
      if (pointInFloridaBoundary(lat, lon)) {
        cells.push({
          lat: Number(lat.toFixed(4)),
          lon: Number(lon.toFixed(4)),
          halfSpacing: spacingDeg / 2,
        });
      }
    }
  }
  FLORIDA_GRID_CACHE.set(cacheKey, cells);
  return cells;
}

function idwWeather(point, records) {
  const totals = Object.fromEntries(
    ["wspd", "wgst", "visib", "ceiling_ft"].map(
      (field) => [field, { weightedSum: 0, weightSum: 0 }]
    )
  );
  for (const record of records) {
    const weight =
      1 / Math.max(1, distanceNm(point, record) ** 2);
    for (const field of Object.keys(totals)) {
      const value = record.weather?.[field];
      if (typeof value !== "number") continue;
      totals[field].weightedSum += value * weight;
      totals[field].weightSum += weight;
    }
  }
  return Object.fromEntries(
    Object.entries(totals).map(([field, total]) => [
      field,
      total.weightSum > 0
        ? total.weightedSum / total.weightSum
        : null,
    ])
  );
}

export function generateStatewideGrid({
  metars = [],
  tafs = [],
  pireps = [],
  inferredZones = [],
  aircraft = null,
  cruiseAltitudeFt = 1500,
  now = Date.now(),
  spacingDeg = 0.0225,
  startMinute = 0,
  endMinute = 90,
} = {}) {
  const grid = buildFloridaGrid(spacingDeg);
  const safeStartMinute = Math.min(
    90,
    Math.max(
      0,
      Number.isFinite(Number(startMinute))
        ? Number(startMinute)
        : 0
    )
  );
  const safeEndMinute = Math.min(
    90,
    Math.max(
      0,
      Number.isFinite(Number(endMinute))
        ? Number(endMinute)
        : 90
    )
  );
  const metarRecords = metars
    .map((metar) => {
      const stationId = metar.stationId || metar.station;
      const airport =
        FLORIDA_AIRPORTS[stationId] ||
        Object.values(FLORIDA_AIRPORTS).find(
          (candidate) => candidate.metar_station_id === stationId
        );
      return {
        lat: metar.lat ?? airport?.lat,
        lon: metar.lon ?? airport?.lon,
        stationId,
        weather: metar.weather,
      };
    })
    .filter(
      (record) =>
        typeof record.lat === "number" &&
        typeof record.lon === "number"
    );

  const tafByStation = Object.fromEntries(
    tafs.map((taf) => [taf.stationId, taf])
  );
  const tafRecords = Object.entries(tafByStation)
    .map(([stationId, taf]) => {
      const airport =
        FLORIDA_AIRPORTS[stationId] ||
        Object.values(FLORIDA_AIRPORTS).find(
          (candidate) => candidate.metar_station_id === stationId
        );
      return airport ? { ...airport, taf } : null;
    })
    .filter(Boolean);
  const validPireps = pireps.filter(
    (pirep) =>
      typeof pirep.lat === "number" &&
      typeof pirep.lon === "number" &&
      !classifyReportTiming(
        { sourceProducts: ["pirep"], observedAt: pirep.observedAt },
        now
      ).expired
  );
  const timeline = [];

  for (let minute = safeStartMinute; minute <= safeEndMinute; minute += 1) {
    const arrivalMs = now + minute * 60000;
    const gridCells = [];
    const cloudCells = [];
    const movedZones = inferredZones.map((zone) => ({
      zone,
      moved: movedZone(zone, minute),
    }));

    for (const point of grid) {
      const interpolated = idwWeather(point, metarRecords);
      let windKt = interpolated.wspd;
      let gustKt = interpolated.wgst;
      let visibilitySm = interpolated.visib;
      let ceilingFt = interpolated.ceiling_ft;

      let nearestTaf = null;
      let nearestDistance = Infinity;
      for (const record of tafRecords) {
        const candidateDistance = distanceNm(point, record);
        if (candidateDistance < nearestDistance) {
          nearestDistance = candidateDistance;
          nearestTaf = record.taf;
        }
      }
      const period = nearestTaf
        ? periodAt(nearestTaf.tafPeriods, arrivalMs)
        : null;
      if (period) {
        if (typeof period.windKt === "number") windKt = period.windKt;
        if (typeof period.gustKt === "number") gustKt = period.gustKt;
        if (typeof period.visibilitySm === "number") {
          visibilitySm = period.visibilitySm;
        }
        if (typeof period.ceilingFt === "number") {
          ceilingFt = period.ceilingFt;
        }
      }

      if (typeof windKt !== "number") windKt = 0;
      if (typeof gustKt !== "number") gustKt = windKt;
      if (typeof visibilitySm !== "number") visibilitySm = 10;
      if (typeof ceilingFt !== "number") ceilingFt = 10000;

      let convective = false;
      let hazardType = null;
      let hazardSources = [];
      let hazardReason = null;
      let altitudeRelevance =
        "No modeled hazard at your cruise altitude";
      let hazardMinAltFt = null;
      let hazardMaxAltFt = null;
      let hazardAppliesAtAltitude = false;
      let hazardPenalty = 0;
      let selectedHazardPriority = -1;
      for (const { zone, moved } of movedZones) {
        if (zone.origin === "user-placed" &&
            (minute < zone.startMinute || minute > zone.startMinute + zone.durationMinutes)) continue;
        const validFrom = timestampMs(zone.validFrom);
        const validTo = timestampMs(zone.validTo);
        if ((validFrom !== null && arrivalMs < validFrom) ||
            (validTo !== null && arrivalMs > validTo)) continue;
        const separation = distanceNm(point, moved);
        const coreRadius =
          typeof moved.radiusNm === "number"
            ? moved.radiusNm
            : 18;
        const isPlacedEvent = zone.origin === "user-placed";
        const influenceRadius =
          isPlacedEvent ? coreRadius : coreRadius + 12;
        if (separation <= influenceRadius) {
          const altitude = classifyHazardAltitude({
            hazardType: zone.hazardType,
            cruiseAltitudeFt,
            minAltFt: zone.minAltFt,
            maxAltFt: zone.maxAltFt,
            altitudeFt: zone.altitudeFt,
            ceilingFt: zone.ceilingFt,
            freezingLevelFt: zone.freezingLevelFt,
          });
          const isConvective =
            String(zone.hazardType || "")
              .toLowerCase()
              .includes("conv");
          const applicable = altitude.appliesAtAltitude !== false;
          convective = convective || (isConvective && applicable);
          if (isPlacedEvent && applicable) {
            const eventSnapshot =
              evaluateWeatherEventAtTime(
                normalizeWeatherEvent(zone),
                minute
              );
            const sampled =
              sampleEventWeatherAtPoint(eventSnapshot, point);
            if (
              eventSnapshot.active &&
              sampled.distNm <= eventSnapshot.radiusNm
            ) {
              windKt = Math.max(
                windKt,
                Number(sampled.weather.wspd) || 0
              );
              gustKt = Math.max(
                gustKt,
                Number(sampled.weather.wgst) || 0
              );
              visibilitySm = Math.min(
                visibilitySm,
                Number(sampled.weather.visib)
              );
              ceilingFt = Math.min(
                ceilingFt,
                Number(sampled.weather.ceiling_ft)
              );
            }
          }
          const type = String(zone.hazardType || "").toLowerCase();
          if (applicable && (type.includes("turb") || type.includes("ic") || type.includes("freez") || type.includes("fzlvl"))) {
            hazardPenalty = Math.max(hazardPenalty, 35);
          }
          const priority = applicable ? 1 : 0;
          if (priority > selectedHazardPriority) {
            selectedHazardPriority = priority;
            hazardType = zone.hazardType || null;
            hazardReason = zone.hazardReason || hazardType;
            altitudeRelevance = altitude.relevance;
            hazardMinAltFt = altitude.minAltFt;
            hazardMaxAltFt = altitude.maxAltFt;
          }
          hazardAppliesAtAltitude =
            hazardAppliesAtAltitude || applicable;
          hazardSources = [
            ...hazardSources,
            ...(zone.sources || zone.sourceProducts || []),
          ];
        }
      }

      let nearestPirep = null;
      for (const pirep of validPireps) {
        if (classifyReportTiming(
          { sourceProducts: ["pirep"], observedAt: pirep.observedAt },
          arrivalMs
        ).expired) continue;
        if (
          distanceNm(point, pirep) <= 25
        ) {
          nearestPirep = pirep;
          break;
        }
      }
      if (
        nearestPirep &&
        ["turbulence", "icing"].includes(nearestPirep.hazardType)
      ) {
        const altitude = classifyHazardAltitude({
          hazardType: nearestPirep.hazardType,
          cruiseAltitudeFt,
          minAltFt: nearestPirep.minAltFt,
          maxAltFt: nearestPirep.maxAltFt,
          altitudeFt: nearestPirep.altitudeFt,
          freezingLevelFt: nearestPirep.freezingLevelFt,
        });
        const applicable = altitude.appliesAtAltitude !== false;
        if (applicable) hazardPenalty = Math.max(hazardPenalty, 35);
        const priority = applicable ? 1 : 0;
        if (priority > selectedHazardPriority) {
          hazardType = nearestPirep.hazardType;
          hazardReason =
            nearestPirep.hazardReason || `${nearestPirep.hazardType} PIREP`;
          altitudeRelevance = altitude.relevance;
          hazardMinAltFt = altitude.minAltFt;
          hazardMaxAltFt = altitude.maxAltFt;
        }
        hazardAppliesAtAltitude =
          hazardAppliesAtAltitude || applicable;
        hazardSources.push(
          `PIREP:${nearestPirep.stationId || "FLORIDA"}`
        );
      }

      const localWindDirection =
        90 +
        ((point.lat - 24.25) / 7) * 40 +
        ((point.lon + 87.65) / 8) * 20;
      const angle =
        ((localWindDirection - 65) * Math.PI) / 180;
      const crosswindKt =
        Math.abs(gustKt * Math.sin(angle));

      const lowAltitude = evaluateLowAltitudeBand({
        aircraft,
        cruiseAltitudeFt,
        visibilitySm,
        ceilingFt,
        gustKt,
        crosswindKt,
        convective,
        hazardPenalty,
      });
      let status = lowAltitude.status;
      if (
        lowAltitude.score < 35 &&
        typeof gustKt === "number" &&
        aircraft &&
        gustKt >= aircraft.max_gust_kt * 0.8
      ) {
        status =
          gustKt >= aircraft.max_gust_kt ? "RED" : "YELLOW";
      }

      const category = flightCategory(visibilitySm, ceilingFt);
      const coverage = coverageLabel(ceilingFt);
      const cell = {
        lat: point.lat,
        lon: point.lon,
        halfSpacing: point.halfSpacing,
        status,
        riskScore: lowAltitude.score,
        flightCategory: category,
        coverage,
        ceilingFt:
          Number(Math.round(ceilingFt / 100) * 100),
        verticalClearanceFt: verticalClearanceFt(ceilingFt, cruiseAltitudeFt),
        visibilitySm:
          Math.round(visibilitySm * 10) / 10,
        windKt:
          Math.round(windKt * 10) / 10,
        gustKt:
          Math.round(gustKt * 10) / 10,
        crosswindKt:
          Math.round(crosswindKt * 10) / 10,
        convective,
        hazardType,
        hazardReason,
        altitudeRelevance,
        hazardAppliesAtAltitude,
        hazardMinAltFt,
        hazardMaxAltFt,
        hazardPenalty,
        sources: Array.from(new Set(hazardSources)),
        triggers: lowAltitude.triggers,
      };
      gridCells.push(cell);
      if (coverage !== "CLR") {
        const cloudBand = classifyCloudAltitudeBand({
          ceilingFt,
          cruiseAltitudeFt,
        });
        cloudCells.push({
          lat: point.lat,
          lon: point.lon,
          halfSpacing: point.halfSpacing,
          coverage,
          ceilingFt: cell.ceilingFt,
          cloudTopFt: cloudBand.cloudTopFt,
          baseBand: cloudBand.baseBand,
          relation: cloudBand.relation,
          cruiseAltitudeFt,
          status,
        });
      }
    }

    timeline.push({
      time_minute: minute,
      valid_at: new Date(arrivalMs).toISOString(),
      gridCells,
      cloudCells,
      corridor: {
        status: "GREEN",
        cruiseAltitudeFt,
      },
    });
  }

  return timeline;
}

export function generateFloridaGridPoints(spacingDeg = 0.0225) {
  return buildFloridaGrid(spacingDeg);
}
