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

export function resolveAircraft(presetKey, customAircraft) {
  const base = AIRCRAFT_PRESETS[presetKey] || AIRCRAFT_PRESETS.evtol_joby;
  if (!customAircraft || typeof customAircraft !== "object") {
    return { ...base };
  }
  return {
    name: String(customAircraft.name || base.name).slice(0, 60),
    max_gust_kt: Number(customAircraft.max_gust_kt ?? base.max_gust_kt),
    max_crosswind_kt: Number(customAircraft.max_crosswind_kt ?? base.max_crosswind_kt),
    cruise_speed_kt: Math.max(Number(customAircraft.cruise_speed_kt ?? base.cruise_speed_kt), 20),
    battery_range_nm: Math.max(Number(customAircraft.battery_range_nm ?? base.battery_range_nm), 5),
    min_reserve_pct: Number(customAircraft.min_reserve_pct ?? base.min_reserve_pct),
    ifr_certified:
      customAircraft.ifr_certified !== undefined
        ? Boolean(customAircraft.ifr_certified)
        : base.ifr_certified,
  };
}

export const FLORIDA_STATIONS = {
  KLAL: "Lakeland Linder / SunTrax Hub (KLAL)",
  KTPA: "Tampa International (KTPA)",
  KMCO: "Orlando International (KMCO)",
  KDAB: "Daytona Beach International (KDAB)",
};

export async function fetchLiveMetar(station = "KLAL") {
  const cleanStation = String(station || "KLAL").toUpperCase().replace(/[^A-Z0-9]/g, "") || "KLAL";
  const url = `https://aviationweather.gov/api/data/metar?ids=${encodeURIComponent(cleanStation)}&format=json`;

  const res = await fetch(url, {
    headers: {
      "User-Agent": "Florida-AAM-Weather-Guard/1.0 (hackathon-demo)",
    },
  });

  if (!res.ok || res.status === 204) {
    throw new Error(`No live METAR available for ${cleanStation} (HTTP ${res.status})`);
  }

  const rows = await res.json();
  const obs = Array.isArray(rows) ? rows[0] : null;
  if (!obs) {
    throw new Error(`Empty METAR payload for ${cleanStation}`);
  }

  console.log("LIVE METAR OBS:", {
    station: cleanStation,
    rawOb: obs.rawOb,
    obsTime: obs.obsTime,
    reportTime: obs.reportTime,
    wspd: obs.wspd,
    wgst: obs.wgst,
    wdir: obs.wdir,
  });
  if (!obs) {
    throw new Error(`Empty METAR payload for ${cleanStation}`);
  }

  // Extract lowest cloud base as ceiling_ft if present
  const clouds = Array.isArray(obs.clouds) ? obs.clouds : [];
  const ceilingLayer = clouds.find((c) => ["BKN", "OVC", "VV"].includes(c.cover) && typeof c.base === "number");
  const ceilingFt = ceilingLayer ? ceilingLayer.base : 10000;

  // Compute age in minutes from obsTime (epoch seconds) or reportTime
  let ageMinutes = 5;
  if (typeof obs.obsTime === "number") {
    ageMinutes = Math.max(0, Math.round((Date.now() - obs.obsTime * 1000) / 60000));
  } else if (obs.reportTime) {
    const parsedMs = Date.parse(obs.reportTime);
    if (!Number.isNaN(parsedMs)) {
      ageMinutes = Math.max(0, Math.round((Date.now() - parsedMs) / 60000));
    }
  }

  // Visibility may come as a number or string like "10+"
  const rawVis = typeof obs.visib === "string" ? parseFloat(obs.visib) : Number(obs.visib ?? 10);

  return {
    station: cleanStation,
    label: `Live METAR (${cleanStation}) — ${obs.rawOb || "Current Observation"}`,
    rawOb: obs.rawOb || "",
    dataAgeMinutes: ageMinutes,
    weather: {
      wspd: Number(obs.wspd ?? 0),
      wgst: obs.wgst != null ? Number(obs.wgst) : Number(obs.wspd ?? 0),
      wdir: Number(obs.wdir ?? 0),
      visib: Number.isFinite(rawVis) ? rawVis : 10.0,
      ceiling_ft: ceilingFt,
      wxString: String(obs.wxString || ""),
    },
  };
}

export function computeSegmentRisk({
  aircraft,
  weather,
  routeDistanceNm = 35,
  flightHeadingDeg = 65,
  dataAgeMinutes = 5,
}) {
  // Responsible AI Rule: Stale (>60m) or missing telemetry triggers Safe Hold
  if (dataAgeMinutes > 60 || weather?.wspd === undefined || weather?.wspd === null) {
    return {
      score: 100,
      status: "HOLD (SAFE DEFAULT)",
      action: "Weather telemetry stale (>60 min) or missing. Default to Ground Hold.",
      triggers: ["STALE_OR_MISSING_TELEMETRY"],
      metrics: { data_age_minutes: dataAgeMinutes },
    };
  }

  let score = 0;
  const triggers = [];

  const windSpd = Number(weather.wspd);
  const gustSpd = Number(weather.wgst ?? windSpd);
  const windDir = Number(weather.wdir ?? flightHeadingDeg);
  const visSm = Number(weather.visib ?? 10.0);
  const ceilingFt = Number(weather.ceiling_ft ?? 10000);
  const wx = String(weather.wxString ?? "");

  const angleRad = ((windDir - Number(flightHeadingDeg)) * Math.PI) / 180;
  const crosswindKt = Math.round(Math.abs(gustSpd * Math.sin(angleRad)) * 10) / 10;
  const headwindKt = Math.round(windSpd * Math.cos(angleRad) * 10) / 10;

  // 1. Gust & Crosswind Evaluation
  if (gustSpd >= aircraft.max_gust_kt) {
    score += 45;
    triggers.push(`GUST_EXCEEDS_LIMIT (${gustSpd}kt >= ${aircraft.max_gust_kt}kt)`);
  } else if (gustSpd >= aircraft.max_gust_kt * 0.8) {
    score += 20;
    triggers.push(`GUST_CAUTION (${gustSpd}kt / ${aircraft.max_gust_kt}kt max)`);
  }

  if (crosswindKt >= aircraft.max_crosswind_kt) {
    score += 35;
    triggers.push(`CROSSWIND_EXCEEDS_LIMIT (${crosswindKt}kt >= ${aircraft.max_crosswind_kt}kt)`);
  }

  // 2. Headwind Battery Reserve Burn Calculation
  const effectiveGroundspeed = Math.max(aircraft.cruise_speed_kt - headwindKt, 15.0);
  const adjustedDistance = Number(routeDistanceNm) * (aircraft.cruise_speed_kt / effectiveGroundspeed);
  const arrivalBatteryPct =
    Math.round(100.0 * (1.0 - adjustedDistance / aircraft.battery_range_nm) * 10) / 10;

  if (arrivalBatteryPct < aircraft.min_reserve_pct) {
    score += 50;
    triggers.push(
      `BATTERY_RESERVE_BREACH (${arrivalBatteryPct}% < ${aircraft.min_reserve_pct}% min)`
    );
  }

  // 3. Visibility & Ceiling vs. IFR Capability
  const visMin = aircraft.ifr_certified ? 1.0 : 3.0;
  const ceilMin = aircraft.ifr_certified ? 500 : 1000;
  if (visSm < visMin || ceilingFt < ceilMin) {
    score += 35;
    triggers.push(`BELOW_WEATHER_MINIMUMS (${visSm}SM / ${ceilingFt}ft)`);
  }

  // 4. Convective Activity Check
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
    action = "Monitor gusts/battery burn; verify +15% energy reserve.";
  } else if (score <= 80) {
    status = "REROUTE / DIVERT";
    action = "Corridor limits exceeded. Divert to SunTrax Hub (KLAL).";
  } else {
    status = "NO-GO / HOLD";
    action = "Severe hazard. Immediate Ground Hold / abort departure.";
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
  };
}