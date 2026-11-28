export const DEFAULT_SIM_STEP_MINUTES = 5;

export const CLEAR_BASELINE_WEATHER = {
  label: "Clear Corridor Baseline",
  wspd: 0,
  wgst: 0,
  wdir: 0,
  visib: 10.0,
  ceiling_ft: 10000,
  wxString: "",
};

export const AIRCRAFT_PRESETS = {
  evtol_joby: {
    name: "Joby S4 (Tilt-Rotor Air Taxi)",
    max_gust_kt: 30,
    max_crosswind_kt: 20,
    cruise_speed_kt: 174,
    battery_range_nm: 130,
    min_reserve_pct: 20.0,
    ifr_certified: true,
  },
  evtol_archer: {
    name: "Archer Midnight (eVTOL)",
    max_gust_kt: 28,
    max_crosswind_kt: 18,
    cruise_speed_kt: 130,
    battery_range_nm: 87,
    min_reserve_pct: 20.0,
    ifr_certified: true,
  },
  regional_ctol: {
    name: "Regional Electric CTOL (9-Pax)",
    max_gust_kt: 38,
    max_crosswind_kt: 25,
    cruise_speed_kt: 175,
    battery_range_nm: 300,
    min_reserve_pct: 20.0,
    ifr_certified: true,
  },
  cargo_drone: {
    name: "Part 135 Autonomous Cargo UAS",
    max_gust_kt: 20,
    max_crosswind_kt: 14,
    cruise_speed_kt: 65,
    battery_range_nm: 40,
    min_reserve_pct: 20.0,
    ifr_certified: false,
  },
};

export const STORM_PRESETS = {
  live: null,
  calm: CLEAR_BASELINE_WEATHER,
  hybrid: CLEAR_BASELINE_WEATHER,
  small: {
    label: "Small: Sea-Breeze Gusts",
    wspd: 14,
    wgst: 22,
    wdir: 90,
    visib: 6.0,
    ceiling_ft: 3500,
    wxString: "VCSH",
  },
  medium: {
    label: "Medium: I-4 Squall Line",
    wspd: 22,
    wgst: 34,
    wdir: 240,
    visib: 2.0,
    ceiling_ft: 1200,
    wxString: "-TSRA",
  },
  large: {
    label: "Large: Severe Microburst Cell",
    wspd: 30,
    wgst: 48,
    wdir: 270,
    visib: 0.5,
    ceiling_ft: 500,
    wxString: "+TSRA SQ",
  },
};

export const FLORIDA_STATIONS = {
  KLAL: {
    code: "KLAL",
    name: "Lakeland Linder / SunTrax Hub (KLAL)",
    lat: 27.9889,
    lon: -82.0186,
    zoneRadiusNm: 22,
  },
  KTPA: {
    code: "KTPA",
    name: "Tampa International (KTPA)",
    lat: 27.9755,
    lon: -82.5332,
    zoneRadiusNm: 24,
  },
  KMCO: {
    code: "KMCO",
    name: "Orlando International (KMCO)",
    lat: 28.4312,
    lon: -81.3081,
    zoneRadiusNm: 24,
  },
  KDAB: {
    code: "KDAB",
    name: "Daytona Beach International (KDAB)",
    lat: 29.1799,
    lon: -81.0581,
    zoneRadiusNm: 22,
  },
  KMLB: {
    code: "KMLB",
    name: "Melbourne Orlando Intl / Space Coast (KMLB)",
    lat: 28.1028,
    lon: -80.6458,
    zoneRadiusNm: 22,
  },
  KRSW: {
    code: "KRSW",
    name: "Southwest Florida Intl / Fort Myers (KRSW)",
    lat: 26.5362,
    lon: -81.7552,
    zoneRadiusNm: 24,
  },
  KPBI: {
    code: "KPBI",
    name: "Palm Beach International (KPBI)",
    lat: 26.6832,
    lon: -80.0956,
    zoneRadiusNm: 22,
  },
  KFLL: {
    code: "KFLL",
    name: "Fort Lauderdale-Hollywood Intl (KFLL)",
    lat: 26.0726,
    lon: -80.1527,
    zoneRadiusNm: 22,
  },
  KMIA: {
    code: "KMIA",
    name: "Miami International (KMIA)",
    lat: 25.7959,
    lon: -80.287,
    zoneRadiusNm: 24,
  },
  KJAX: {
    code: "KJAX",
    name: "Jacksonville International (KJAX)",
    lat: 30.4941,
    lon: -81.6879,
    zoneRadiusNm: 25,
  },
};

function safeNum(val, fallback) {
  if (val === null || val === undefined || val === "") return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

function toDeg(rad) {
  return (rad * 180) / Math.PI;
}

export function distanceNmBetween(a, b) {
  const R_NM = 3440.065;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon;
  return 2 * R_NM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function destinationPoint(start, bearingDeg, distanceNm) {
  const R_NM = 3440.065;
  const angDist = distanceNm / R_NM;
  const brng = toRad(bearingDeg);
  const lat1 = toRad(start.lat);
  const lon1 = toRad(start.lon);

  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(angDist) +
      Math.cos(lat1) * Math.sin(angDist) * Math.cos(brng)
  );
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(brng) * Math.sin(angDist) * Math.cos(lat1),
      Math.cos(angDist) - Math.sin(lat1) * Math.sin(lat2)
    );

  return {
    lat: Number(toDeg(lat2).toFixed(5)),
    lon: Number((((toDeg(lon2) + 540) % 360) - 180).toFixed(5)),
  };
}

export function resolveAircraft(presetKey, customAircraft) {
  const base = AIRCRAFT_PRESETS[presetKey] || AIRCRAFT_PRESETS.evtol_joby;
  if (!customAircraft || typeof customAircraft !== "object") {
    return { ...base };
  }
  return {
    name: String(customAircraft.name || base.name).slice(0, 60),
    max_gust_kt: Math.max(1, safeNum(customAircraft.max_gust_kt, base.max_gust_kt)),
    max_crosswind_kt: Math.max(
      1,
      safeNum(customAircraft.max_crosswind_kt, base.max_crosswind_kt)
    ),
    cruise_speed_kt: Math.max(20, safeNum(customAircraft.cruise_speed_kt, base.cruise_speed_kt)),
    battery_range_nm: Math.max(5, safeNum(customAircraft.battery_range_nm, base.battery_range_nm)),
    min_reserve_pct: Math.min(
      80,
      Math.max(0, safeNum(customAircraft.min_reserve_pct, base.min_reserve_pct))
    ),
    ifr_certified:
      customAircraft.ifr_certified !== undefined
        ? Boolean(customAircraft.ifr_certified)
        : base.ifr_certified,
  };
}

export function normalizeWeatherEvent(raw, idx = 0) {
  const presetKey = ["small", "medium", "large"].includes(raw?.presetKey)
    ? raw.presetKey
    : "medium";
  const startRadiusNm = Math.max(1, safeNum(raw?.startRadiusNm, 8));
  const shape = raw?.shape === "cone" ? "cone" : "cylinder";
  const defaultConeEnd = Math.max(
    startRadiusNm + 4,
    Math.round(startRadiusNm * 1.4 * 10) / 10
  );
  const endRadiusNm =
    shape === "cone"
      ? Math.max(1, safeNum(raw?.endRadiusNm, defaultConeEnd))
      : startRadiusNm;

  return {
    id: String(raw?.id || `wx-${idx + 1}`),
    presetKey,
    lat: safeNum(raw?.lat, 28.15),
    lon: safeNum(raw?.lon, -81.65),
    headingDeg: ((safeNum(raw?.headingDeg, 90) % 360) + 360) % 360,
    speedKt: Math.max(0, safeNum(raw?.speedKt, 15)),
    startMinute: Math.max(0, safeNum(raw?.startMinute, 0)),
    durationMinutes: Math.max(5, safeNum(raw?.durationMinutes, 30)),
    startRadiusNm,
    endRadiusNm,
    shape,
  };
}

export function evaluateWeatherEventAtTime(event, elapsedMinutes) {
  const relMinute = elapsedMinutes - event.startMinute;
  const active = relMinute >= 0 && relMinute <= event.durationMinutes;
  const expired = relMinute > event.durationMinutes;
  const remainingMinutes =
    relMinute < 0
      ? event.durationMinutes
      : Math.max(0, Math.round(event.durationMinutes - relMinute));

  const clampedRel = Math.max(0, Math.min(relMinute, event.durationMinutes));
  const progress =
    event.durationMinutes > 0 ? clampedRel / event.durationMinutes : 1;

  const traveledNm = event.speedKt * (clampedRel / 60);
  const position = destinationPoint(
    { lat: event.lat, lon: event.lon },
    event.headingDeg,
    traveledNm
  );

  const radiusNm =
    event.shape === "cone"
      ? event.startRadiusNm + (event.endRadiusNm - event.startRadiusNm) * progress
      : event.startRadiusNm;

  return {
    id: event.id,
    presetKey: event.presetKey,
    shape: event.shape,
    active,
    expired,
    progress: Number(progress.toFixed(2)),
    remainingMinutes,
    position,
    radiusNm: Number(radiusNm.toFixed(1)),
  };
}

function parseMetarObservation(obs, fallbackStation) {
  const cleanStation = String(obs?.icaoId || fallbackStation || "KLAL")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");

  const clouds = Array.isArray(obs?.clouds) ? obs.clouds : [];
  const ceilingLayer = clouds.find(
    (c) =>
      ["BKN", "OVC", "VV"].includes(c.cover) &&
      typeof c.base === "number" &&
      c.base >= 0
  );
  const ceilingFt = ceilingLayer ? ceilingLayer.base : 10000;

  let ageMinutes = 5;
  if (typeof obs?.obsTime === "number") {
    ageMinutes = Math.max(0, Math.round((Date.now() - obs.obsTime * 1000) / 60000));
  } else if (obs?.reportTime) {
    const parsedMs = Date.parse(obs.reportTime);
    if (!Number.isNaN(parsedMs)) {
      ageMinutes = Math.max(0, Math.round((Date.now() - parsedMs) / 60000));
    }
  }

  const rawVis =
    typeof obs?.visib === "string"
      ? parseFloat(obs.visib)
      : Number(obs?.visib ?? 10);

  const parsedWdir =
    typeof obs?.wdir === "number" && Number.isFinite(obs.wdir) ? obs.wdir : 0;

  return {
    station: cleanStation,
    label: `Live METAR (${cleanStation}) — ${obs?.rawOb || "Current Observation"}`,
    rawOb: obs?.rawOb || "",
    dataAgeMinutes: ageMinutes,
    weather: {
      wspd: safeNum(obs?.wspd, 0),
      wgst:
        obs?.wgst != null
          ? safeNum(obs.wgst, safeNum(obs?.wspd, 0))
          : safeNum(obs?.wspd, 0),
      wdir: parsedWdir,
      visib: Number.isFinite(rawVis) ? rawVis : 10.0,
      ceiling_ft: ceilingFt,
      wxString: String(obs?.wxString || ""),
    },
  };
}

export async function fetchLiveMetar(station = "KLAL") {
  const cleanStation =
    String(station || "KLAL")
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "") || "KLAL";
  const batch = await fetchLiveMetars([cleanStation]);
  if (!batch[cleanStation]) {
    throw new Error(`No live METAR available for ${cleanStation}`);
  }
  return batch[cleanStation];
}

// Batch-fetch live METAR observations for multiple Florida stations in one API call
export async function fetchLiveMetars(stations = Object.keys(FLORIDA_STATIONS)) {
  const cleanList = Array.from(
    new Set(
      (Array.isArray(stations) ? stations : [stations])
        .map((s) =>
          String(s || "")
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, "")
        )
        .filter(Boolean)
    )
  );
  if (cleanList.length === 0) return {};

  const url = `https://aviationweather.gov/api/data/metar?ids=${encodeURIComponent(
    cleanList.join(",")
  )}&format=json`;

  const res = await fetch(url, {
    headers: {
      "User-Agent": "Florida-AAM-Weather-Guard/1.0 (hackathon-demo)",
    },
  });

  if (!res.ok || res.status === 204) {
    throw new Error(`No live METAR available for ${cleanList.join(",")} (HTTP ${res.status})`);
  }

  const rows = await res.json();
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(`Empty METAR payload for ${cleanList.join(",")}`);
  }

  const byStation = {};
  for (const obs of rows) {
    if (!obs) continue;
    const code = String(obs.icaoId || "").toUpperCase();
    if (!code) continue;
    console.log("LIVE METAR OBS:", {
      station: code,
      rawOb: obs.rawOb,
      obsTime: obs.obsTime,
      reportTime: obs.reportTime,
      wspd: obs.wspd,
      wgst: obs.wgst,
      wdir: obs.wdir,
    });
    byStation[code] = parseMetarObservation(obs, code);
  }

  return byStation;
}

function calcArrivalBatteryPct({ aircraft, distanceNm, headwindKt }) {
  const effectiveGroundspeed = Math.max(aircraft.cruise_speed_kt - headwindKt, 15.0);
  const adjustedDistance =
    Math.max(0, distanceNm) * (aircraft.cruise_speed_kt / effectiveGroundspeed);
  const arrivalBatteryPct =
    Math.round(100.0 * (1.0 - adjustedDistance / aircraft.battery_range_nm) * 10) / 10;
  return { arrivalBatteryPct, effectiveGroundspeed };
}

function buildPilotOptions({
  status,
  aircraft,
  routeDistanceNm,
  flownDistanceNm,
  headwindKt,
  effectiveGroundspeed,
  arrivalBatteryPct,
  intersectingEvent,
  activeZone,
  aircraftPos,
}) {
  if (status === "GO") return [];

  const options = [];
  const hazardRadiusNm = intersectingEvent
    ? safeNum(intersectingEvent.radiusNm, 8)
    : activeZone
    ? safeNum(activeZone.zoneRadiusNm, 15)
    : 8;
  const skirtRadiusNm = hazardRadiusNm + 2;
  const skirtExtraNm =
    Math.round(((Math.PI * skirtRadiusNm) / 2 - skirtRadiusNm * 0.4) * 10) / 10;
  const skirtExtraMin = Math.max(
    1,
    Math.round((skirtExtraNm / effectiveGroundspeed) * 60)
  );
  const skirtTotalDistanceNm = safeNum(routeDistanceNm, 35) + skirtExtraNm;
  const skirtBattery = calcArrivalBatteryPct({
    aircraft,
    distanceNm: skirtTotalDistanceNm,
    headwindKt,
  });
  const skirtBatteryOk = skirtBattery.arrivalBatteryPct >= aircraft.min_reserve_pct;

  if (status === "CAUTION") {
    options.push({
      id: "monitor_proceed",
      title: "Proceed With Heightened Monitoring",
      feasible: true,
      detail: `Stay on corridor (${arrivalBatteryPct}% est. battery vs. ${aircraft.min_reserve_pct}% min reserve) while tracking gusts, crosswind, and battery burn.`,
    });
    if (intersectingEvent || activeZone) {
      const targetLabel = intersectingEvent
        ? intersectingEvent.id
        : `${activeZone.code} zone`;
      options.push({
        id: "skirt_early",
        title: `Preemptive Skirt Around ${targetLabel}`,
        feasible: skirtBatteryOk,
        extra_distance_nm: skirtExtraNm,
        extra_minutes: skirtExtraMin,
        resulting_battery_pct: skirtBattery.arrivalBatteryPct,
        detail: `Skirting ~${skirtExtraNm} NM (+${skirtExtraMin} min) yields ${skirtBattery.arrivalBatteryPct}% arrival battery (${
          skirtBatteryOk ? "within" : "below"
        } ${aircraft.min_reserve_pct}% reserve).`,
      });
    }
  }

  if (
    status === "REROUTE / DIVERT" ||
    status === "NO-GO / HOLD" ||
    status === "HOLD (SAFE DEFAULT)"
  ) {
    const targetLabel = intersectingEvent
      ? `${intersectingEvent.id} Cell`
      : activeZone
      ? `${activeZone.code} Weather Zone`
      : "Corridor Hazard";

    options.push({
      id: "skirt_storm",
      title: `Skirt Around ${targetLabel}`,
      feasible: skirtBatteryOk && status !== "NO-GO / HOLD",
      extra_distance_nm: skirtExtraNm,
      extra_minutes: skirtExtraMin,
      resulting_battery_pct: skirtBattery.arrivalBatteryPct,
      detail: `Traversing ~${skirtExtraNm} NM extra (+${skirtExtraMin} min) leaves ${skirtBattery.arrivalBatteryPct}% arrival battery (${
        skirtBatteryOk ? "sufficient" : "insufficient"
      } for ${aircraft.min_reserve_pct}% reserve).`,
    });

    if (aircraftPos) {
      let nearest = null;
      for (const st of Object.values(FLORIDA_STATIONS)) {
        const d = distanceNmBetween(aircraftPos, st);
        if (!nearest || d < nearest.distNm) {
          nearest = { ...st, distNm: d };
        }
      }
      if (nearest) {
        const divertTotalNm = safeNum(flownDistanceNm, 0) + nearest.distNm;
        const divertBattery = calcArrivalBatteryPct({
          aircraft,
          distanceNm: divertTotalNm,
          headwindKt,
        });
        const divertOk = divertBattery.arrivalBatteryPct >= aircraft.min_reserve_pct;
        options.push({
          id: "divert_alternate",
          title: `Divert to ${nearest.code}`,
          feasible: divertOk,
          divert_leg_nm: Math.round(nearest.distNm * 10) / 10,
          resulting_battery_pct: divertBattery.arrivalBatteryPct,
          detail: `${nearest.name} is ~${
            Math.round(nearest.distNm * 10) / 10
          } NM away; estimated battery at divert landing is ${
            divertBattery.arrivalBatteryPct
          }% (${divertOk ? "feasible" : "reserve risk"}).`,
        });
      }
    }

    options.push({
      id: "hold_position",
      title:
        flownDistanceNm && flownDistanceNm > 0
          ? "Hold / Loiter Clear or Return"
          : "Hold on Ground",
      feasible: true,
      detail:
        flownDistanceNm && flownDistanceNm > 0
          ? "Hold clear of active weather cell/zone, await cell decay or movement, or return to departure pad if reserves tighten."
          : "Maintain ground hold until weather improves or telemetry refreshes; pilot/dispatcher sign-off required.",
    });
  }

  return options;
}

export function computeSegmentRisk({
  aircraft,
  weather,
  routeDistanceNm = 35,
  flightHeadingDeg = 65,
  dataAgeMinutes = 5,
  flownDistanceNm = null,
  intersectingEvent = null,
  activeZone = null,
  aircraftPos = null,
}) {
  if (
    dataAgeMinutes > 60 ||
    weather?.wspd === undefined ||
    weather?.wspd === null
  ) {
    const status = "HOLD (SAFE DEFAULT)";
    const action =
      "Weather telemetry stale (>60 min) or missing. Default to Ground Hold.";
    return {
      score: 100,
      status,
      action,
      triggers: ["STALE_OR_MISSING_TELEMETRY"],
      metrics: { data_age_minutes: dataAgeMinutes },
      pilot_options: buildPilotOptions({
        status,
        aircraft,
        routeDistanceNm,
        flownDistanceNm,
        headwindKt: 0,
        effectiveGroundspeed: aircraft.cruise_speed_kt,
        arrivalBatteryPct: 0,
        intersectingEvent,
        activeZone,
        aircraftPos,
      }),
    };
  }

  let score = 0;
  const triggers = [];

  const windSpd = safeNum(weather.wspd, 0);
  const gustSpd = safeNum(weather.wgst, windSpd);
  const windDir = safeNum(weather.wdir, flightHeadingDeg);
  const visSm = safeNum(weather.visib, 10.0);
  const ceilingFt = safeNum(weather.ceiling_ft, 10000);
  const wx = String(weather.wxString ?? "");

  const angleRad =
    ((windDir - safeNum(flightHeadingDeg, 65)) * Math.PI) / 180;
  const crosswindKt =
    Math.round(Math.abs(gustSpd * Math.sin(angleRad)) * 10) / 10;
  const headwindKt = Math.round(windSpd * Math.cos(angleRad) * 10) / 10;

  if (gustSpd >= aircraft.max_gust_kt) {
    score += 45;
    triggers.push(`GUST_EXCEEDS_LIMIT (${gustSpd}kt >= ${aircraft.max_gust_kt}kt)`);
  } else if (gustSpd >= aircraft.max_gust_kt * 0.8) {
    score += 20;
    triggers.push(`GUST_CAUTION (${gustSpd}kt / ${aircraft.max_gust_kt}kt max)`);
  }

  if (crosswindKt >= aircraft.max_crosswind_kt) {
    score += 35;
    triggers.push(
      `CROSSWIND_EXCEEDS_LIMIT (${crosswindKt}kt >= ${aircraft.max_crosswind_kt}kt)`
    );
  }

  const distanceToEvaluate =
    flownDistanceNm !== null
      ? Math.max(
          0,
          Math.min(
            safeNum(flownDistanceNm, routeDistanceNm),
            safeNum(routeDistanceNm, 35)
          )
        )
      : safeNum(routeDistanceNm, 35);

  const { arrivalBatteryPct, effectiveGroundspeed } = calcArrivalBatteryPct({
    aircraft,
    distanceNm: distanceToEvaluate,
    headwindKt,
  });

  if (arrivalBatteryPct < aircraft.min_reserve_pct) {
    score += 50;
    triggers.push(
      `BATTERY_RESERVE_BREACH (${arrivalBatteryPct}% < ${aircraft.min_reserve_pct}% min)`
    );
  }

  const visMin = aircraft.ifr_certified ? 1.0 : 3.0;
  const ceilMin = aircraft.ifr_certified ? 500 : 1000;
  if (visSm < visMin || ceilingFt < ceilMin) {
    score += 35;
    triggers.push(`BELOW_WEATHER_MINIMUMS (${visSm}SM / ${ceilingFt}ft)`);
  }

  if (wx.includes("TS") || wx.includes("SQ") || wx.includes("GR")) {
    score += 50;
    triggers.push(`CONVECTIVE_HAZARD (${wx})`);
  }

  score = Math.min(score, 100);

  let status;
  let action;
  if (score <= 30) {
    status = "GO";
    action = "Nominal corridor conditions. Proceed as planned.";
  } else if (score <= 60) {
    status = "CAUTION";
    action =
      "Monitor gusts/battery burn; verify reserve margin or consider early skirt.";
  } else if (score <= 80) {
    status = "REROUTE / DIVERT";
    action =
      "Corridor limits exceeded. Evaluate storm skirt battery margin or divert to alternate.";
  } else {
    status = "NO-GO / HOLD";
    action =
      "Severe hazard. Hold or abort/reroute with human pilot/dispatcher approval.";
  }

  return {
    score,
    status,
    action,
    triggers,
    metrics: {
      wind_kt: windSpd,
      gust_kt: gustSpd,
      crosswind_kt: crosswindKt,
      headwind_kt: headwindKt,
      arrival_battery_pct: arrivalBatteryPct,
      vis_sm: visSm,
      ceiling_ft: ceilingFt,
      data_age_minutes: dataAgeMinutes,
    },
    pilot_options: buildPilotOptions({
      status,
      aircraft,
      routeDistanceNm,
      flownDistanceNm,
      headwindKt,
      effectiveGroundspeed,
      arrivalBatteryPct,
      intersectingEvent,
      activeZone,
      aircraftPos,
    }),
  };
}

function findNearestLiveZone(aircraftPos, liveMetarsByStation) {
  if (!aircraftPos || !liveMetarsByStation) return null;
  let best = null;

  for (const [code, st] of Object.entries(FLORIDA_STATIONS)) {
    const metar = liveMetarsByStation[code];
    if (!metar) continue;
    const distNm = distanceNmBetween(aircraftPos, st);
    const radiusNm = st.zoneRadiusNm || 22;
    if (!best || distNm < best.distNm) {
      best = {
        code,
        name: st.name,
        zoneRadiusNm: radiusNm,
        distNm: Number(distNm.toFixed(1)),
        insideZone: distNm <= radiusNm,
        metar,
      };
    }
  }
  return best;
}

export function simulateFlightTimeline({
  aircraft,
  baselineWeather,
  liveMetarsByStation = null,
  origin,
  destination,
  routeDistanceNm = 35,
  flightHeadingDeg = 65,
  dataAgeMinutes = 5,
  weatherEvents = [],
  stepMinutes = DEFAULT_SIM_STEP_MINUTES,
}) {
  const safeStep = Math.max(1, safeNum(stepMinutes, DEFAULT_SIM_STEP_MINUTES));
  const totalDistanceNm = Math.max(1, safeNum(routeDistanceNm, 35));
  const heading = safeNum(flightHeadingDeg, 65);
  const events = Array.isArray(weatherEvents)
    ? weatherEvents.map((ev, i) => normalizeWeatherEvent(ev, i))
    : [];

  const totalFlightMinutes = Math.max(
    safeStep,
    Math.ceil(((totalDistanceNm / aircraft.cruise_speed_kt) * 60) / safeStep) *
      safeStep
  );

  const timeline = [];
  let worstStep = null;

  for (let t = 0; t <= totalFlightMinutes; t += safeStep) {
    const progress = Math.min(1, t / totalFlightMinutes);
    const flownNm = Number((totalDistanceNm * progress).toFixed(1));

    const aircraftPos =
      origin && destination
        ? {
            lat: Number(
              (origin.lat + (destination.lat - origin.lat) * progress).toFixed(5)
            ),
            lon: Number(
              (origin.lon + (destination.lon - origin.lon) * progress).toFixed(5)
            ),
          }
        : null;

    const nearestZone = liveMetarsByStation
      ? findNearestLiveZone(aircraftPos, liveMetarsByStation)
      : null;

    let activeWeather = baselineWeather ? { ...baselineWeather } : null;
    let stepAgeMinutes = dataAgeMinutes;
    let weatherSource = baselineWeather ? "baseline" : "none";

    if (nearestZone?.metar) {
      activeWeather = { ...nearestZone.metar.weather };
      stepAgeMinutes = nearestZone.metar.dataAgeMinutes;
      weatherSource = `live-zone:${nearestZone.code}`;
    }

    const activeEventSnapshots = [];
    let intersectingEvent = null;
    let closestDistNm = Infinity;

    for (const ev of events) {
      const snap = evaluateWeatherEventAtTime(ev, t);
      activeEventSnapshots.push(snap);

      if (snap.active && aircraftPos) {
        const distNm = distanceNmBetween(aircraftPos, snap.position);
        if (distNm <= snap.radiusNm && distNm < closestDistNm) {
          closestDistNm = distNm;
          intersectingEvent = snap;
        }
      }
    }

    if (intersectingEvent && STORM_PRESETS[intersectingEvent.presetKey]) {
      // Custom placed weather event overrides/intensifies the segment when intersecting
      activeWeather = { ...STORM_PRESETS[intersectingEvent.presetKey] };
      stepAgeMinutes = 0;
      weatherSource = `event:${intersectingEvent.id}`;
    }

    const risk = computeSegmentRisk({
      aircraft,
      weather: activeWeather,
      routeDistanceNm: totalDistanceNm,
      flightHeadingDeg: heading,
      dataAgeMinutes: stepAgeMinutes,
      flownDistanceNm: flownNm,
      intersectingEvent,
      activeZone: nearestZone,
      aircraftPos,
    });

    const stepRecord = {
      time_minute: t,
      progress: Number(progress.toFixed(2)),
      flown_nm: flownNm,
      aircraft_position: aircraftPos,
      active_zone_code: nearestZone ? nearestZone.code : null,
      active_zone_inside: nearestZone ? nearestZone.insideZone : false,
      weather_source: weatherSource,
      intersecting_event_id: intersectingEvent ? intersectingEvent.id : null,
      weather_events: activeEventSnapshots,
      risk,
    };

    timeline.push(stepRecord);

    if (!worstStep || stepRecord.risk.score > worstStep.risk.score) {
      worstStep = stepRecord;
    }
  }

  return {
    step_minutes: safeStep,
    total_flight_minutes: totalFlightMinutes,
    worst_case: worstStep,
    timeline,
  };
}