function finiteNumber(value) {
  return value !== null && value !== undefined && value !== "" &&
    Number.isFinite(Number(value)) ? Number(value) : null;
}

export function verticalClearanceFt(ceilingFt, cruiseAltitudeFt) {
  const ceiling = finiteNumber(ceilingFt);
  const altitude = finiteNumber(cruiseAltitudeFt);
  return ceiling === null || altitude === null ? null : ceiling - altitude;
}

export function altitudeWindExposure(cruiseAltitudeFt = 1500) {
  const altitudeFt = Math.min(
    5000,
    Math.max(500, finiteNumber(cruiseAltitudeFt) ?? 1500)
  );
  return {
    altitudeFt,
    gustFactor: Number(
      (1 + Math.max(0, altitudeFt - 1500) / 10000).toFixed(3)
    ),
    crosswindFactor: Number(
      (1 + Math.max(0, altitudeFt - 2000) / 14000).toFixed(3)
    ),
  };
}

export function hazardReason(hazard = {}) {
  const type = String(hazard.hazardType || hazard.hazard_type || "").toLowerCase();
  const sources = (hazard.sources || []).map(String).join(" ");
  if (type.includes("conv")) {
    return sources.includes("gust-spread")
      ? "Convective cell with strong gust spread and possible updrafts"
      : "Convective cloud with updrafts, gusts, and rapidly changing conditions";
  }
  if (type.includes("turb")) {
    return "Reported or forecast turbulence";
  }
  if (type.includes("ice") || type.includes("icing")) {
    return "Icing risk near a reported layer or freezing level";
  }
  if (type.includes("ifr") || type.includes("lifr")) {
    return "Low ceiling or reduced visibility below the aircraft operating minimums";
  }
  if (type.includes("freez") || type.includes("fzlvl") || sources.toLowerCase().includes("freez")) {
    return "Freezing-level exposure where visible moisture may produce icing";
  }
  if (type.includes("modeled-weather")) {
    return "Modeled winds and gusts may affect aircraft limits";
  }
  return "Weather advisory or model cue indicates a localized hazard";
}

export function classifyHazardAltitude({
  hazardType = "",
  cruiseAltitudeFt = 1500,
  minAltFt = null,
  maxAltFt = null,
  ceilingFt = null,
  cloudTopFt = null,
  freezingLevelFt = null,
  altitudeFt = null,
} = {}) {
  const cruiseFt = Math.min(
    5000,
    Math.max(500, finiteNumber(cruiseAltitudeFt) ?? 1500)
  );
  const type = String(hazardType).toLowerCase();
  let minimum = finiteNumber(minAltFt);
  let maximum = finiteNumber(maxAltFt);
  const reportedAltitude = finiteNumber(altitudeFt);
  const ceiling = finiteNumber(ceilingFt);
  const cloudTop = finiteNumber(cloudTopFt);
  const freezing = finiteNumber(freezingLevelFt);

  if (minimum === null && maximum === null) {
    if (reportedAltitude !== null) {
      minimum = Math.max(0, reportedAltitude - 1000);
      maximum = reportedAltitude + 1000;
    } else if (
      type.includes("cloud") &&
      ceiling !== null
    ) {
      minimum = ceiling;
      maximum = cloudTop;
    } else if ((type.includes("freez") || type.includes("fzlvl") || type.includes("ic")) && freezing !== null) {
      minimum = freezing;
    } else if (type.includes("conv")) {
      minimum = 0;
      maximum = 45000;
    }
  }
  let appliesAtAltitude = null;
  let relation = "unknown";
  let relevance = "Altitude relevance unknown — vertical extent not reported";
  if (minimum !== null && cruiseFt < minimum) {
    appliesAtAltitude = false;
    relation = "above-cruise";
    relevance = "Above your cruise altitude — clear vertically";
  } else if (maximum !== null && cruiseFt > maximum) {
    appliesAtAltitude = false;
    relation = "below-cruise";
    relevance = "Below your cruise altitude — clear vertically";
  } else if (minimum !== null && maximum !== null) {
    appliesAtAltitude = true;
    relation = "within";
    relevance = "Active at your cruise altitude";
  }

  return {
    cruiseAltitudeFt: cruiseFt,
    minAltFt: minimum,
    maxAltFt: maximum,
    appliesAtAltitude,
    relation,
    relevance,
  };
}

export function annotateHazardAltitude(
  hazard,
  cruiseAltitudeFt = 1500
) {
  const altitude = classifyHazardAltitude({
    hazardType: hazard?.hazardType,
    cruiseAltitudeFt,
    minAltFt: hazard?.minAltFt,
    maxAltFt: hazard?.maxAltFt,
    ceilingFt: hazard?.ceilingFt,
    cloudTopFt: hazard?.cloudTopFt,
    freezingLevelFt: hazard?.freezingLevelFt,
    altitudeFt: hazard?.altitudeFt,
  });
  return {
    ...hazard,
    hazardReason: hazard?.hazardReason || hazardReason(hazard),
    ...altitude,
    altitudeRelevance: altitude.relevance,
  };
}

export function annotateHazardsForAltitude(
  hazards = [],
  cruiseAltitudeFt = 1500
) {
  return hazards.map((hazard) =>
    annotateHazardAltitude(hazard, cruiseAltitudeFt)
  );
}

export function evaluatePlaybackPrompt({
  entry,
  previous = null,
  activeManeuver = null,
  threshold = 50,
  reservePct = null,
} = {}) {
  const risk = entry?.risk || {};
  const score = finiteNumber(risk.score) ?? 0;
  const previousScore = finiteNumber(previous?.score);
  const arrivalBattery = finiteNumber(risk.metrics?.arrival_battery_pct);
  const reserve = finiteNumber(reservePct);
  const text = `${risk.status || ""} ${(risk.triggers || []).join(" ")}`.toUpperCase();
  const hardStop = /HOLD|SAFE DEFAULT|STALE|MISSING_TELEMETRY|RESERVE_BREACH|GUST_EXCEEDS_LIMIT|CROSSWIND_EXCEEDS_LIMIT/.test(text) ||
    (arrivalBattery !== null && reserve !== null && arrivalBattery < reserve);
  const hazardIds = [...new Set([
    ...(entry?.active_event_ids || []),
    ...(risk.event_entry_event_ids || []),
    entry?.intersecting_event_id,
  ].filter(Boolean))];
  const previousIds = new Set(previous?.hazardIds || []);
  const newHazard = hazardIds.some((id) => !previousIds.has(id));
  const forecastIds = risk.preemptive_event_ids || [];
  const forecastAvailable = risk.preemptive_skirt_available === true &&
    (risk.pilot_options || []).some((option) =>
      option.proactive_skirt_candidate && option.feasible !== false
    );
  const knownForecastIds = new Set(
    activeManeuver?.hazardIds || previous?.forecastIds || []
  );
  const newForecast = forecastAvailable &&
    forecastIds.some((id) => !knownForecastIds.has(id));
  let reason = "unchanged";
  if (hardStop) reason = "hard-stop";
  else if (newHazard && (risk.event_entry_prompt || score >= threshold)) reason = "event-entry";
  else if (newForecast) reason = "preemptive-hazard";
  else if (score >= threshold && previousScore !== null && previousScore < threshold) reason = "threshold-crossing";
  else if (activeManeuver && score >= threshold && score >= activeManeuver.initialScore + 10) reason = "risk-worsened";
  return { shouldPrompt: reason !== "unchanged", reason, hardStop, hazardIds, forecastIds };
}

export function evaluateAltitudeWeatherRisk({
  aircraft = {},
  cruiseAltitudeFt = 1500,
  gustKt = 0,
  crosswindKt = 0,
  visibilitySm = 10,
  ceilingFt = 10000,
  convective = false,
  convectiveIntensity = 1,
  reserveBreached = false,
  hazardMinAltFt = null,
  hazardMaxAltFt = null,
} = {}) {
  const altitude = altitudeWindExposure(cruiseAltitudeFt);
  const effectiveGustKt =
    Math.round(Number(gustKt || 0) * altitude.gustFactor * 10) / 10;
  const effectiveCrosswindKt =
    Math.round(Number(crosswindKt || 0) * altitude.crosswindFactor * 10) / 10;
  const ifrCertified = Boolean(
    aircraft.ifr_certified ?? aircraft.ifrCapable
  );
  const maxGustKt = finiteNumber(
    aircraft.max_gust_kt ?? aircraft.maxGustKt
  );
  const maxCrosswindKt = finiteNumber(
    aircraft.max_crosswind_kt ?? aircraft.maxCrosswindKt
  );
  const visibilityMinimum = finiteNumber(
    ifrCertified
      ? aircraft.minVisSmIfr
      : aircraft.min_visibility_sm ?? aircraft.minVisSmVfr
  ) ?? (ifrCertified ? 1 : 3);
  const ceilingMinimum = finiteNumber(
    ifrCertified
      ? aircraft.minCeilingFtIfr
      : aircraft.minCeilingFtVfr ?? aircraft.min_ceiling_ft
  ) ?? (ifrCertified ? 500 : 1000);
  const hazardAltitude = classifyHazardAltitude({
    hazardType: convective ? "convective" : "weather",
    cruiseAltitudeFt,
    minAltFt: hazardMinAltFt,
    maxAltFt: hazardMaxAltFt,
  });
  const triggers = [];
  let score = 0;

  if (
    maxGustKt !== null &&
    effectiveGustKt >= maxGustKt
  ) {
    score += 45;
    triggers.push(
      `GUST_EXCEEDS_LIMIT (${effectiveGustKt}kt altitude-adjusted >= ${maxGustKt}kt)`
    );
  } else if (
    maxGustKt !== null &&
    effectiveGustKt >= maxGustKt * 0.8
  ) {
    score += 20;
    triggers.push(
      `GUST_CAUTION (${effectiveGustKt}kt altitude-adjusted / ${maxGustKt}kt max)`
    );
  }
  if (
    maxCrosswindKt !== null &&
    effectiveCrosswindKt >= maxCrosswindKt
  ) {
    score += 35;
    triggers.push(
      `CROSSWIND_EXCEEDS_LIMIT (${effectiveCrosswindKt}kt altitude-adjusted >= ${maxCrosswindKt}kt)`
    );
  }
  if (
    Number(visibilitySm) < visibilityMinimum ||
    Number(ceilingFt) < ceilingMinimum
  ) {
    score += 35;
    triggers.push(
      `BELOW_WEATHER_MINIMUMS (${visibilitySm}SM / ${ceilingFt}ft)`
    );
  }
  if (Number(ceilingFt) <= altitude.altitudeFt) {
    score += ifrCertified ? 45 : 70;
    triggers.push(
      `CLOUD_BASE_PENETRATION (${ceilingFt}ft <= ${altitude.altitudeFt}ft cruise)`
    );
  } else if (Number(ceilingFt) <= altitude.altitudeFt + 500) {
    score += 35;
    triggers.push(
      `CLOUD_CLEARANCE_CAUTION (${ceilingFt}ft within 500ft of ${altitude.altitudeFt}ft cruise)`
    );
  }
  if (convective && hazardAltitude.appliesAtAltitude !== false) {
    score += Math.round(
      50 * Math.min(1, Math.max(0, Number(convectiveIntensity) || 0))
    );
    triggers.push(
      `CONVECTIVE_HAZARD_AT_${altitude.altitudeFt}FT`
    );
  }
  if (reserveBreached) {
    score += 50;
    triggers.push("BATTERY_RESERVE_BREACH");
  }

  return {
    score: Math.min(100, score),
    status: score <= 30 ? "GO" : score <= 60 ? "CAUTION" :
      score <= 80 ? "REROUTE / DIVERT" : "NO-GO / HOLD",
    triggers,
    effectiveGustKt,
    effectiveCrosswindKt,
    altitude,
    hazardAltitude,
  };
}
