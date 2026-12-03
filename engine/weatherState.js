function finiteNumber(value) {
  return value !== null && value !== undefined && value !== "" &&
    Number.isFinite(Number(value)) ? Number(value) : null;
}

function timestampMs(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return value < 1e12 ? value * 1000 : value;
  if (typeof value === "string" && /^\d+(\.\d+)?$/.test(value)) {
    const number = Number(value);
    return number < 1e12 ? number * 1000 : number;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export const REPORT_TYPE_TTL_MS = Object.freeze({
  metar: 75 * 60000,
  pirep: 120 * 60000,
  taf: 6 * 60 * 60000,
  gairmet: 4 * 60 * 60000,
  airsigmet: 4 * 60 * 60000,
});

export function classifyReportTiming(report = {}, effectiveTime = Date.now()) {
  const products = (report.sourceProducts || report.products || [
    report.product,
  ]).filter(Boolean).map((product) => String(product).toLowerCase());
  const observedProduct = products.find((product) =>
    product === "metar" || product === "pirep" || product.includes("pilot_report")
  );
  const forecastProduct = products.find((product) =>
    ["taf", "gairmet", "airsigmet"].includes(product)
  );
  const isModeled =
    report.origin === "user-placed" ||
    products.includes("user-placed") ||
    report.modeled === true;
  const reportClass = isModeled
    ? "modeled"
    : observedProduct
      ? "observed"
      : "forecast";
  const sourceLabel = isModeled
    ? "Forecast / Modeled"
    : reportClass === "observed"
      ? "Observed (Past/Current)"
      : "Forecast / Advisory";
  const reportedAtMs = timestampMs(
    report.observedAt ?? report.observedIso ?? report.reportedAt ?? report.issuedAt
  );
  const validFromMs = timestampMs(report.validFrom);
  let validToMs = timestampMs(report.validTo ?? report.expiresAt);
  if (validToMs === null && reportedAtMs !== null) {
    const ttlMs = isModeled
      ? 90 * 60000
      : REPORT_TYPE_TTL_MS[observedProduct || forecastProduct] ?? 120 * 60000;
    validToMs = reportedAtMs + ttlMs;
  }
  const effectiveMs = timestampMs(effectiveTime) ?? Date.now();
  const ageMs = reportedAtMs === null ? null : Math.max(0, effectiveMs - reportedAtMs);
  const ageMinutes = ageMs === null ? null : Math.floor(ageMs / 60000);
  const expiresInMinutes = validToMs === null
    ? null
    : Math.ceil((validToMs - effectiveMs) / 60000);
  const notStarted = validFromMs !== null && effectiveMs < validFromMs;
  const expired = validToMs !== null && effectiveMs > validToMs;
  const aging =
    !expired &&
    !notStarted &&
    validToMs !== null &&
    expiresInMinutes <= 30;
  return {
    reportClass,
    sourceLabel,
    sourceType:
      reportClass === "observed"
        ? "observed"
        : reportClass === "modeled"
          ? "modeled"
          : "forecast",
    reportedAt: reportedAtMs === null ? null : new Date(reportedAtMs).toISOString(),
    validFrom: validFromMs === null ? null : new Date(validFromMs).toISOString(),
    validTo: validToMs === null ? null : new Date(validToMs).toISOString(),
    ageMinutes,
    expiresInMinutes,
    expired,
    notStarted,
    aging,
    visible: !expired && !notStarted,
  };
}

export function annotateHazardReport(hazard, effectiveTime = Date.now()) {
  return {
    ...hazard,
    ...classifyReportTiming(hazard, effectiveTime),
  };
}

export function classifyModeledCellTiming(
  cell = {},
  simulationMinute = 0,
  referenceTime = Date.now()
) {
  const referenceMs = timestampMs(referenceTime) ?? Date.now();
  const startMinute = Math.max(0, finiteNumber(cell.startMinute) ?? 0);
  const durationMinutes = Math.max(1, finiteNumber(cell.durationMinutes) ?? 30);
  return classifyReportTiming({
    ...cell,
    origin: "user-placed",
    modeled: true,
    validFrom: new Date(referenceMs + startMinute * 60000).toISOString(),
    validTo: new Date(referenceMs + (startMinute + durationMinutes) * 60000).toISOString(),
  }, referenceMs + Math.max(0, finiteNumber(simulationMinute) ?? 0) * 60000);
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
  let relevance = "Potentially relevant at your cruise altitude — vertical extent not reported; verify";
  if (minimum !== null && maximum === null) {
    relevance = "Potentially relevant at your cruise altitude — top not reported; verify";
  } else if (minimum === null && maximum !== null) {
    relevance = "Potentially relevant at your cruise altitude — base not reported; verify";
  }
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
  cruiseAltitudeFt = 1500,
  effectiveTime = Date.now()
) {
  return hazards.map((hazard) =>
    annotateHazardReport(
      annotateHazardAltitude(hazard, cruiseAltitudeFt),
      effectiveTime
    )
  );
}

export function evaluatePlaybackPrompt({
  entry,
  previous = null,
  activeManeuver = null,
  threshold = 50,
  reservePct = null,
  cooldownMinutes = 5,
  hysteresisPoints = 6,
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
  const hazardTypes = [...new Set(
    (entry?.active_event_conditions || [])
      .map((condition) => condition.hazard_type || condition.hazardType || "modeled-weather")
      .filter(Boolean)
  )];
  const hazardSignature = hazardTypes.length
    ? `${hazardTypes.sort().join("+")}|${risk.event_entry_prompt ? "entry" : "approach"}`
    : hazardIds.length
      ? `weather-events|${risk.event_entry_prompt ? "entry" : "approach"}`
      : null;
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
  const sameSignature =
    hazardSignature !== null &&
    hazardSignature === previous?.hazardSignature;
  const minute = finiteNumber(entry?.time_minute);
  const lastPromptMinute = finiteNumber(previous?.lastPromptMinute);
  const inCooldown =
    sameSignature &&
    minute !== null &&
    lastPromptMinute !== null &&
    minute - lastPromptMinute >= 0 &&
    minute - lastPromptMinute < cooldownMinutes;
  const minorShift =
    sameSignature &&
    previousScore !== null &&
    Math.abs(score - previousScore) < hysteresisPoints;
  const meaningfulWorsening =
    previousScore !== null &&
    score >= previousScore + hysteresisPoints;
  let reason = "unchanged";
  if (hardStop) reason = "hard-stop";
  else if (!inCooldown && newHazard && !minorShift && (risk.event_entry_prompt || score >= threshold)) reason = "event-entry";
  else if (!inCooldown && newForecast) reason = "preemptive-hazard";
  else if (
    !inCooldown &&
    score >= threshold &&
    previousScore !== null &&
    previousScore < threshold &&
    (meaningfulWorsening || !sameSignature)
  ) reason = "threshold-crossing";
  else if (!inCooldown && activeManeuver && score >= threshold && score >= activeManeuver.initialScore + 10 && meaningfulWorsening) reason = "risk-worsened";
  return {
    shouldPrompt: reason !== "unchanged",
    reason,
    hardStop,
    hazardIds,
    hazardSignature,
    forecastIds,
    lastPromptMinute: reason === "unchanged" ? lastPromptMinute : minute,
  };
}

export function resolveDecisionPromptPause({
  shouldPrompt = false,
  pauseEnabled = false,
  fromPlayback = false,
} = {}) {
  const pause = Boolean(shouldPrompt && pauseEnabled);
  return {
    pause,
    stopPlayback: Boolean(pause && fromPlayback),
  };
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
