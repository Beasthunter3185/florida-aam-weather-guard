import { FLORIDA_AIRPORTS } from "../data/floridaAirports.js";

function timestampMs(value) {
  if (typeof value === "number") return value < 1e12 ? value * 1000 : value;
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const numeric = Number(value);
    return numeric < 1e12 ? numeric * 1000 : numeric;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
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

function flightCategory(visibilitySm, ceilingFt) {
  if (
    (visibilitySm !== null && visibilitySm < 1) ||
    (ceilingFt !== null && ceilingFt < 500)
  ) {
    return "LIFR";
  }
  if (
    (visibilitySm !== null && visibilitySm < 3) ||
    (ceilingFt !== null && ceilingFt < 1000)
  ) {
    return "IFR";
  }
  if (
    (visibilitySm !== null && visibilitySm < 5) ||
    (ceilingFt !== null && ceilingFt <= 3000)
  ) {
    return "MVFR";
  }
  return "VFR";
}

function coverageLabel(ceilingFt) {
  if (ceilingFt !== null && ceilingFt < 1000) return "OVC";
  if (ceilingFt !== null && ceilingFt <= 3000) return "BKN";
  if (ceilingFt !== null && ceilingFt <= 6500) return "SCT";
  return "CLR";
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

function inferredZoneAt(zone, minute) {
  const movementFactor = Math.min(1, minute / 60);
  const bearingRad =
    typeof zone.headingDeg === "number"
      ? (zone.headingDeg * Math.PI) / 180
      : (90 * Math.PI) / 180;
  const speedKt =
    typeof zone.speedKt === "number" ? zone.speedKt : 8;
  const movedNm = speedKt * (minute / 60);
  const latOffsetNm = Math.cos(bearingRad) * movedNm;
  const lonOffsetNm = Math.sin(bearingRad) * movedNm;
  return {
    lat: zone.lat + latOffsetNm / 60,
    lon: zone.lon + lonOffsetNm / (60 * Math.cos((zone.lat * Math.PI) / 180)),
    radiusNm: (zone.radiusNm || 12) * (1 + movementFactor * 0.12),
  };
}

export function generateStatewideTimeline({
  metars = [],
  tafs = [],
  pireps = [],
  inferredZones = [],
  aircraft = null,
  origin = { lat: 27.9889, lon: -82.0186 },
  destination = { lat: 28.4312, lon: -81.3081 },
  now = Date.now(),
} = {}) {
  const metarByStation = Object.fromEntries(
    metars.map((metar) => [
      metar.stationId || metar.station,
      metar,
    ])
  );
  const tafByStation = Object.fromEntries(
    tafs.map((taf) => [taf.stationId, taf])
  );
  const timeline = [];

  for (let minute = 0; minute <= 60; minute += 1) {
    const arrivalMs = now + minute * 60000;
    const regional = Object.values(FLORIDA_AIRPORTS).map((airport) => {
      const mappedStation =
        airport.metar_station_id || airport.icao;
      const metar = metarByStation[mappedStation] || null;
      const taf = tafByStation[mappedStation] || null;
      const period = taf ? periodAt(taf.tafPeriods, arrivalMs) : null;
      const baselineWeather = metar?.weather || null;
      const windKt =
        period?.windKt ??
        baselineWeather?.wspd ??
        null;
      const gustKt =
        period?.gustKt ??
        baselineWeather?.wgst ??
        windKt;
      const visibilitySm =
        period?.visibilitySm ??
        baselineWeather?.visib ??
        null;
      const ceilingFt =
        period?.ceilingFt ??
        baselineWeather?.ceiling_ft ??
        null;
      const category = flightCategory(visibilitySm, ceilingFt);
      let status =
        category === "LIFR" || category === "IFR"
          ? "RED"
          : category === "MVFR"
            ? "YELLOW"
            : "GREEN";
      if (
        typeof gustKt === "number" &&
        aircraft &&
        gustKt > aircraft.max_gust_kt * 0.8
      ) {
        status = gustKt >= aircraft.max_gust_kt ? "RED" : "YELLOW";
      }

      const sources = [];
      if (metar) sources.push(mappedStation);
      if (period) sources.push(`TAF:${mappedStation}`);
      let hazardType = null;
      let hazardSource = null;
      for (const zone of inferredZones) {
        const moved = inferredZoneAt(zone, minute);
        if (distanceNm(airport, moved) <= moved.radiusNm) {
          status = "RED";
          hazardType = zone.hazardType || "hazard";
          hazardSource = zone.sources || zone.sourceProducts || [];
          sources.push(...hazardSource);
        }
      }
      for (const pirep of pireps) {
        if (
          typeof pirep.lat === "number" &&
          typeof pirep.lon === "number" &&
          distanceNm(airport, { lat: pirep.lat, lon: pirep.lon }) <= 25
        ) {
          status = pirep.hazardType === "pilot_report" ? status : "RED";
          hazardType = hazardType || pirep.hazardType || "pilot_report";
          sources.push(`PIREP:${pirep.stationId || "FLORIDA"}`);
        }
      }

      const radiusNm =
        category === "LIFR" || category === "IFR"
          ? 55
          : category === "MVFR"
            ? 45
            : 38;
      return {
        icao: airport.icao,
        name: airport.name,
        lat: airport.lat,
        lon: airport.lon,
        minute,
        status,
        flightCategory: category,
        coverage: coverageLabel(ceilingFt),
        ceilingFt,
        visibilitySm,
        windKt,
        gustKt,
        radiusNm,
        sources: Array.from(new Set(sources)),
        hazardType,
        origin: hazardType ? "inferred-live" : "regional-weather",
        cloudSheet: {
          coverage: coverageLabel(ceilingFt),
          ceilingFt,
          radiusNm,
        },
      };
    });

    const progress = minute / 60;
    const corridorPosition = {
      lat:
        origin.lat +
        (destination.lat - origin.lat) * progress,
      lon:
        origin.lon +
        (destination.lon - origin.lon) * progress,
    };
    let corridorStatus = "GREEN";
    let corridorWeather = null;
    let nearestRegional = null;
    for (const region of regional) {
      const candidateDistance = distanceNm(corridorPosition, region);
      if (
        !nearestRegional ||
        candidateDistance < nearestRegional.distance
      ) {
        nearestRegional = {
          ...region,
          distance: candidateDistance,
        };
      }
    }
    if (nearestRegional) {
      corridorWeather = nearestRegional;
      corridorStatus = nearestRegional.status;
    }

    const corridorBatteryPct =
      aircraft?.battery_range_nm &&
      Number.isFinite(Number(aircraft.battery_range_nm))
        ? Number(
            Math.max(
              0,
              100 -
                ((distanceNm(origin, destination) * progress) /
                  Number(aircraft.battery_range_nm)) *
                  100
            ).toFixed(1)
          )
        : null;

    timeline.push({
      time_minute: minute,
      valid_at: new Date(arrivalMs).toISOString(),
      regional,
      corridor: {
        status: corridorStatus,
        aircraft_position: corridorPosition,
        nearest_station:
          corridorWeather?.icao ||
          corridorWeather?.name ||
          null,
        flightCategory:
          corridorWeather?.flightCategory ||
          "VFR",
        coverage:
          corridorWeather?.coverage ||
          "CLR",
        ceilingFt:
          corridorWeather?.ceilingFt ??
          null,
        visibilitySm:
          corridorWeather?.visibilitySm ??
          null,
        windKt:
          corridorWeather?.windKt ??
          null,
        gustKt:
          corridorWeather?.gustKt ??
          null,
        projectedBatteryPct:
          corridorBatteryPct,
      },
      cloudSheets: regional
        .filter((region) => region.coverage !== "CLR")
        .map((region) => ({
          icao: region.icao,
          lat: region.lat,
          lon: region.lon,
          coverage: region.coverage,
          ceilingFt: region.ceilingFt,
          radiusNm: region.radiusNm,
          status: region.status,
          origin: "station-taf-pirep",
        })),
    });
  }

  return timeline;
}
