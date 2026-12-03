import { FLORIDA_AIRPORTS } from "../data/floridaAirports.js";
import { FLORIDA_BOUNDS } from "../data/floridaBoundary.js";
import { AIRCRAFT_PRESETS as SHARED_AIRCRAFT_PRESETS } from "../data/aircraftProfiles.js";
import {
  assessDataFreshness,
  assessObservationCoverage,
} from "../services/dataFreshness.js";
import {
  altitudeWindExposure,
  classifyHazardAltitude,
} from "./weatherState.js";

export const DEFAULT_SIM_STEP_MINUTES = 1;
export const DEFAULT_ACTION_THRESHOLD = 50;
const PREEMPTIVE_SKIRT_TRIGGER_INDEX = 45;
const PREEMPTIVE_SKIRT_MIN_REDUCTION = 20;

function finiteAircraftNumber(value) {
  return value !== null &&
    value !== undefined &&
    value !== "" &&
    Number.isFinite(Number(value))
      ? Number(value)
      : null;
}

export const CLEAR_BASELINE_WEATHER = {
  label: "Clear Corridor Baseline",
  wspd: 0,
  wgst: 0,
  wdir: 0,
  visib: 10.0,
  ceiling_ft: 10000,
  wxString: "",
};

export const AIRCRAFT_PRESETS = SHARED_AIRCRAFT_PRESETS;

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

export function evaluateLowAltitudeBand({
  aircraft,
  cruiseAltitudeFt = 1500,
  visibilitySm = null,
  ceilingFt = null,
  gustKt = null,
  crosswindKt = null,
  convective = false,
  hazardType = "convective",
  hazardMinAltFt = null,
  hazardMaxAltFt = null,
  hazardPenalty = 0,
}) {
  const triggers = [];
  let score = 0;
  const finiteAircraftNumber = (value) =>
    value !== null &&
    value !== undefined &&
    value !== "" &&
    Number.isFinite(Number(value))
      ? Number(value)
      : null;
  const ifrCapable =
    typeof aircraft?.ifrCapable === "boolean"
      ? aircraft.ifrCapable
      : Boolean(aircraft?.ifr_certified);
  const rating =
    String(aircraft?.rating || (ifrCapable ? "IFR" : "VFR")).toUpperCase();
  const ratedIfr = ifrCapable && rating === "IFR";
  const maxGustKt =
    finiteAircraftNumber(aircraft?.maxGustKt) ??
    finiteAircraftNumber(aircraft?.max_gust_kt);
  const maxCrosswindKt =
    finiteAircraftNumber(aircraft?.maxCrosswindKt) ??
    finiteAircraftNumber(aircraft?.max_crosswind_kt);
  const ratingMinimumCeiling =
    ratedIfr
      ? (finiteAircraftNumber(aircraft?.minCeilingFtIfr) ??
        finiteAircraftNumber(aircraft?.min_ceiling_ft) ??
        500)
      : (finiteAircraftNumber(aircraft?.minCeilingFtVfr) ??
        finiteAircraftNumber(aircraft?.min_ceiling_ft) ??
        1000);
  const ratingMinimumVisibility =
    ratedIfr
      ? (finiteAircraftNumber(aircraft?.minVisSmIfr) ?? 1)
      : (finiteAircraftNumber(aircraft?.minVisSmVfr) ??
        finiteAircraftNumber(aircraft?.min_visibility_sm) ??
        3);
  const altitudeExposure =
    altitudeWindExposure(cruiseAltitudeFt);
  const effectiveGustKt =
    typeof gustKt === "number"
      ? gustKt * altitudeExposure.gustFactor
      : gustKt;
  const effectiveCrosswindKt =
    typeof crosswindKt === "number"
      ? crosswindKt * altitudeExposure.crosswindFactor
      : crosswindKt;
  const hazardAltitude = classifyHazardAltitude({
    hazardType,
    cruiseAltitudeFt,
    minAltFt: hazardMinAltFt,
    maxAltFt: hazardMaxAltFt,
  });
  const convectiveAtAltitude =
    convective && hazardAltitude.appliesAtAltitude !== false;

  if (
    typeof ceilingFt === "number" &&
    ceilingFt <= cruiseAltitudeFt
  ) {
    score += ratedIfr ? 45 : 70;
    triggers.push(
      `CLOUD_BASE_PENETRATION (${ceilingFt}ft <= ${cruiseAltitudeFt}ft cruise)`
    );
  } else if (
    typeof ceilingFt === "number" &&
    ceilingFt <= cruiseAltitudeFt + 500
  ) {
    score += 35;
    triggers.push(
      `CLOUD_CLEARANCE_CAUTION (${ceilingFt}ft within 500ft of ${cruiseAltitudeFt}ft cruise)`
    );
  }

  const visibilityMinimum = ratingMinimumVisibility;
  if (
    (typeof visibilitySm === "number" && visibilitySm < visibilityMinimum) ||
    (typeof ceilingFt === "number" && ceilingFt < ratingMinimumCeiling)
  ) {
    if (typeof visibilitySm === "number" && visibilitySm < visibilityMinimum) {
      score += ratedIfr ? 45 : 70;
      triggers.push(
        `VISIBILITY_BELOW_RATING_MINIMUM (${visibilitySm}SM < ${visibilityMinimum}SM)`
      );
    }
    if (
      typeof ceilingFt === "number" &&
      ceilingFt < ratingMinimumCeiling
    ) {
      score += ratedIfr ? 35 : 55;
      triggers.push(
        `CEILING_BELOW_RATING_MINIMUM (${ceilingFt}ft < ${ratingMinimumCeiling}ft)`
      );
    }
  }

  if (
    typeof effectiveGustKt === "number" &&
    maxGustKt !== null &&
    effectiveGustKt >= maxGustKt
  ) {
    score += ratedIfr ? 35 : 45;
    triggers.push(`GUST_LIMIT (${gustKt}kt >= ${maxGustKt}kt)`);
  } else if (
    typeof effectiveGustKt === "number" &&
    maxGustKt !== null &&
    effectiveGustKt >= maxGustKt * 0.8
  ) {
    const gustRatio = effectiveGustKt / maxGustKt;
    const gustPenalty = gustRatio >= 0.95 ? 30 : gustRatio >= 0.9 ? 25 : 20;
    score += gustPenalty;
    triggers.push(`GUST_Caution (${gustKt}kt / ${maxGustKt}kt)`);
  }

  if (
    typeof effectiveCrosswindKt === "number" &&
    maxCrosswindKt !== null &&
    effectiveCrosswindKt >= maxCrosswindKt
  ) {
    score += ratedIfr ? 30 : 35;
    triggers.push(
      `CROSSWIND_LIMIT (${crosswindKt}kt >= ${maxCrosswindKt}kt)`
    );
  } else if (
    typeof effectiveCrosswindKt === "number" &&
    maxCrosswindKt !== null &&
    effectiveCrosswindKt >= maxCrosswindKt * 0.8
  ) {
    score += effectiveCrosswindKt >= maxCrosswindKt * 0.9 ? 18 : 12;
    triggers.push(`CROSSWIND_Caution (${effectiveCrosswindKt}kt / ${maxCrosswindKt}kt)`);
  }

  if (convectiveAtAltitude) {
    const convectiveImpact =
      cruiseAltitudeFt < 2000
        ? 50
        : cruiseAltitudeFt < 3500
          ? 45
          : cruiseAltitudeFt < 5000
            ? 35
            : 28;
    score += convectiveImpact;
    triggers.push(
      `CONVECTIVE_OR_OUTFLOW_ZONE_AT_${cruiseAltitudeFt}FT`
    );
  }
  if (hazardPenalty > 0) {
    score += hazardPenalty;
    triggers.push("TURBULENCE_OR_ICING_AT_CRUISE_ALTITUDE");
  }

  const batteryRangeNm =
    finiteAircraftNumber(aircraft?.batteryRangeNm) ??
    finiteAircraftNumber(aircraft?.battery_range_nm);
  const reservePct =
    finiteAircraftNumber(aircraft?.reservePct) ??
    finiteAircraftNumber(aircraft?.min_reserve_pct);
  if (batteryRangeNm !== null && batteryRangeNm < 100) {
    score += 6;
    triggers.push(`SHORT_MODELED_RANGE (${batteryRangeNm}NM)`);
  } else if (batteryRangeNm !== null && batteryRangeNm < 250) {
    score += 3;
    triggers.push(`LIMITED_MODELED_RANGE (${batteryRangeNm}NM)`);
  }
  if (reservePct !== null && reservePct < 20) {
    score += 4;
    triggers.push(`LOW_RESERVE_THRESHOLD (${reservePct}%)`);
  }

  score = Math.min(100, score);
  return {
    score,
    status:
      score >= 80
        ? "RED"
        : score >= 35
          ? "YELLOW"
          : "GREEN",
    triggers,
    effective_gust_kt: Number(effectiveGustKt?.toFixed?.(1) ?? effectiveGustKt),
    effective_crosswind_kt: Number(
      effectiveCrosswindKt?.toFixed?.(1) ?? effectiveCrosswindKt
    ),
    altitude_wind_exposure: altitudeExposure,
    hazard_altitude: hazardAltitude,
  };
}

export function riskSeverityTier(scoreOrStatus) {
  const score =
    typeof scoreOrStatus === "number"
      ? scoreOrStatus
      : null;
  const status = String(
    typeof scoreOrStatus === "string" ? scoreOrStatus : ""
  ).toUpperCase();
  if (
    score !== null
      ? score > 80
      : status.includes("HOLD") ||
        status.includes("NO-GO") ||
        status.includes("NOGO")
  ) return "hard";
  if (
    score !== null
      ? score > 60
      : status.includes("REROUTE") || status.includes("DIVERT")
  ) return "reroute";
  if (
    score !== null
      ? score >= 31
      : status.includes("CAUTION") || status.includes("YELLOW")
  ) return "caution";
  return "go";
}

function entryRiskScore(entry) {
  return finiteAircraftNumber(
    entry?.risk?.score ??
      entry?.score
  ) ?? 0;
}

function entryHazardIds(entry) {
  return new Set(
    [
      ...(Array.isArray(entry?.active_event_ids)
        ? entry.active_event_ids
        : []),
      ...(entry?.intersecting_event_id
        ? [entry.intersecting_event_id]
        : []),
      ...(Array.isArray(entry?.risk?.event_entry_event_ids)
        ? entry.risk.event_entry_event_ids
        : []),
    ].filter(Boolean)
  );
}

function entryHazardSignature(entry) {
  const types = [
    ...(Array.isArray(entry?.active_event_conditions)
      ? entry.active_event_conditions
      : []),
  ]
    .map((condition) =>
      String(condition?.hazard_type || condition?.hazardType || "modeled-weather")
    )
    .filter(Boolean);
  return [...new Set(types)]
    .sort()
    .join("+") ||
    (entryHazardIds(entry).size > 0 ? "modeled-weather" : "");
}

export function isHardStopRisk(entry, reservePct = null) {
  const risk = entry?.risk || entry || {};
  const status = String(risk.status || "").toUpperCase();
  const triggers = Array.isArray(risk.triggers)
    ? risk.triggers.map((trigger) => String(trigger).toUpperCase())
    : [];
  const arrivalBattery =
    finiteAircraftNumber(
      risk.metrics?.arrival_battery_pct ??
        entry?.adjusted_battery_pct ??
        entry?.projected_battery_pct
    );
  const reserve =
    finiteAircraftNumber(reservePct);
  return (
    status.includes("HOLD") ||
    status.includes("SAFE DEFAULT") ||
    triggers.some((trigger) =>
      trigger.includes("STALE") ||
      trigger.includes("MISSING_TELEMETRY") ||
      trigger.includes("RESERVE_BREACH") ||
      trigger.includes("GUST_EXCEEDS_LIMIT") ||
      trigger.includes("CROSSWIND_EXCEEDS_LIMIT")
    ) ||
    (arrivalBattery !== null && reserve !== null && arrivalBattery < reserve)
  );
}

export function evaluatePromptTrigger({
  previousEntry = null,
  currentEntry,
  activeManeuver = null,
  threshold = DEFAULT_ACTION_THRESHOLD,
  reservePct = null,
}) {
  if (!currentEntry) {
    return { shouldPrompt: false, reason: "no-current-step", hardStop: false };
  }
  const score = entryRiskScore(currentEntry);
  const previousScore =
    previousEntry ? entryRiskScore(previousEntry) : null;
  const currentTier = riskSeverityTier(score);
  const previousTier =
    previousScore !== null
      ? riskSeverityTier(previousScore)
      : "go";
  const hardStop = isHardStopRisk(currentEntry, reservePct);
  const firstExposure =
    finiteAircraftNumber(
      currentEntry?.risk?.forecast_first_exposure_minute
    );
  const lookaheadHazard =
    firstExposure !== null &&
    firstExposure >= 5 &&
    firstExposure <= 15;
  const currentHazards = entryHazardIds(currentEntry);
  const previousHazards =
    previousEntry ? entryHazardIds(previousEntry) : new Set();
  const newHazard =
    entryHazardSignature(currentEntry) !== entryHazardSignature(previousEntry) ||
    (currentHazards.size > 0 &&
      previousHazards.size === 0) ||
    Boolean(currentEntry?.risk?.event_entry_prompt);

  if (activeManeuver) {
    const activeScore =
      finiteAircraftNumber(activeManeuver.initialScore) ?? score;
    const activeTier =
      riskSeverityTier(activeManeuver.initialTier || activeScore);
    const activeHazards = new Set(activeManeuver.hazardIds || []);
    const newlyThreatenedHazard =
      activeManeuver.hazardSignature
        ? entryHazardSignature(currentEntry) !== activeManeuver.hazardSignature
        : Array.from(currentHazards).some((id) => !activeHazards.has(id));
    const reserveBreached =
      isHardStopRisk(currentEntry, reservePct) &&
      String(
        (Array.isArray(currentEntry?.risk?.triggers)
          ? currentEntry.risk.triggers
          : []
        ).join(" ")
      ).toUpperCase().includes("RESERVE");
    const activeWorsened =
      currentTier === "hard" ||
      (["reroute", "hard"].includes(currentTier) &&
        ["go", "caution"].includes(activeTier)) ||
      score >= activeScore + 10 ||
      newlyThreatenedHazard ||
      lookaheadHazard ||
      reserveBreached ||
      hardStop;
    return {
      shouldPrompt: activeWorsened,
      reason:
        hardStop
          ? "hard-stop"
          : reserveBreached
            ? "reserve-breach"
            : newlyThreatenedHazard || newHazard
              ? "new-hazard"
              : lookaheadHazard
                ? "lookahead-hazard"
                : score >= activeScore + 10
                  ? "risk-worsened"
                  : "unchanged-or-improving",
      hardStop,
    };
  }

  const crossedHigherTier =
    previousScore !== null &&
    ["caution", "reroute", "hard"].indexOf(currentTier) >
      ["caution", "reroute", "hard"].indexOf(previousTier);
  const meaningfulDelta =
    previousScore !== null &&
    score - previousScore >= 10;
  const thresholdCrossing =
    previousScore !== null &&
    previousScore < threshold &&
    score >= threshold;
  const shouldPrompt =
    hardStop ||
    (previousScore !== null &&
      (crossedHigherTier ||
        meaningfulDelta ||
        thresholdCrossing ||
        newHazard ||
        lookaheadHazard));

  return {
    shouldPrompt,
    reason:
      hardStop
        ? "hard-stop"
        : crossedHigherTier
          ? "severity-tier-change"
          : meaningfulDelta
            ? "risk-step-change"
            : thresholdCrossing
              ? "threshold-crossing"
              : newHazard
                ? "new-hazard"
                : lookaheadHazard
                  ? "lookahead-hazard"
                  : "unchanged",
    hardStop,
  };
}

export function evaluate3DLookahead({
  aircraft,
  cruiseAltitudeFt = 1500,
  windKt = 0,
  gustKt = 0,
  crosswindKt = 0,
  ceilingFt = null,
  visibilitySm = null,
  activeHazards = [],
  aircraftPosition = null,
  groundSpeedKt = null,
  batteryPct = null,
  reservePct = null,
  forecastMinutes = [0, 5, 15, 30, 45, 60],
}) {
  const altitude = Math.min(
    5000,
    Math.max(500, finiteAircraftNumber(cruiseAltitudeFt) ?? 1500)
  );
  const ceiling =
    finiteAircraftNumber(ceilingFt);
  const visibility =
    finiteAircraftNumber(visibilitySm);
  const verticalMargin =
    ceiling !== null ? Number((ceiling - altitude).toFixed(0)) : null;
  const cloudLayer =
    ceiling === null
      ? "UNKNOWN"
      : ceiling < 1000
        ? "OVC"
        : ceiling <= 3000
          ? "BKN"
          : "SCT";
  const ifrCapable =
    typeof aircraft?.ifrCapable === "boolean"
      ? aircraft.ifrCapable
      : Boolean(aircraft?.ifr_certified);
  const altitudeWindFactor =
    1 +
    Math.max(
      -0.25,
      Math.min(0.50, (altitude - 1500) / 7000)
    );
  const effectiveWindKt =
    Math.max(0, Number(finiteAircraftNumber(windKt) ?? 0) * altitudeWindFactor);
  const effectiveCrosswindKt =
    Math.max(
      0,
      Number(finiteAircraftNumber(crosswindKt) ?? 0) * altitudeWindFactor
    );
  let nearestHazardNm = null;
  let etaToHazardMin = null;
  let activeSource = null;
  for (const hazard of activeHazards) {
    const hazardAltitude = classifyHazardAltitude({
      hazardType: hazard?.hazardType || hazard?.presetKey,
      cruiseAltitudeFt: altitude,
      minAltFt: hazard?.minAltFt,
      maxAltFt: hazard?.maxAltFt,
    });
    if (hazardAltitude.appliesAtAltitude === false) continue;
    if (
      hazard?.active &&
      aircraftPosition &&
      typeof hazard.lat === "number" &&
      typeof hazard.lon === "number"
    ) {
      const distance = distanceNmBetween(
        aircraftPosition,
        { lat: hazard.lat, lon: hazard.lon }
      );
      if (nearestHazardNm === null || distance < nearestHazardNm) {
        nearestHazardNm = distance;
        activeSource =
          hazard.source ||
          hazard.origin ||
          hazard.weatherSource ||
          "live";
      }
    } else if (
      hazard?.active &&
      aircraftPosition &&
      typeof hazard.position?.lat === "number" &&
      typeof hazard.position?.lon === "number"
    ) {
      const distance = distanceNmBetween(
        aircraftPosition,
        hazard.position
      );
      if (nearestHazardNm === null || distance < nearestHazardNm) {
        nearestHazardNm = distance;
        activeSource =
          hazard.source ||
          hazard.origin ||
          hazard.weatherSource ||
          "live";
      }
    }
  }
  if (
    nearestHazardNm !== null &&
    finiteAircraftNumber(groundSpeedKt) !== null &&
    groundSpeedKt > 0
  ) {
    etaToHazardMin =
      (nearestHazardNm / groundSpeedKt) * 60;
  }

  let score = 0;
  const triggers = [];
  if (verticalMargin !== null && verticalMargin < 0) {
    score += ifrCapable ? 45 : 70;
    triggers.push("ALTITUDE_CLOUD_PENETRATION");
  } else if (verticalMargin !== null && verticalMargin <= 500) {
    score += 35;
    triggers.push("MINIMAL_VERTICAL_CLOUD_MARGIN");
  }
  if (verticalMargin !== null && verticalMargin > 500) {
    const separationBonus =
      verticalMargin >= 2500 ? 0 : 8 - Math.round(verticalMargin / 500);
    score = Math.max(0, score - separationBonus);
  }
  if (
    visibility !== null &&
    visibility < (ifrCapable ? 1 : 3)
  ) {
    score += ifrCapable ? 45 : 70;
    triggers.push("3D_VISIBILITY_MINIMUM");
  }
  const maxGust =
    finiteAircraftNumber(aircraft?.maxGustKt) ??
    finiteAircraftNumber(aircraft?.max_gust_kt);
  const maxCrosswind =
    finiteAircraftNumber(aircraft?.maxCrosswindKt) ??
    finiteAircraftNumber(aircraft?.max_crosswind_kt);
  if (maxGust !== null && effectiveWindKt >= maxGust * 0.8) {
    score += effectiveWindKt >= maxGust ? 35 : 20;
    triggers.push("3D_ALTTITUDE_WIND_LIMIT");
  }
  if (maxCrosswind !== null && effectiveCrosswindKt >= maxCrosswind * 0.8) {
    score += effectiveCrosswindKt >= maxCrosswind ? 35 : 18;
    triggers.push("3D_CROSSWIND_LIMIT");
  }
  if (nearestHazardNm !== null && nearestHazardNm <= 25) {
    const proximityPenalty =
      nearestHazardNm <= 5
        ? 45
        : nearestHazardNm <= 12
          ? 35
          : nearestHazardNm <= 25
            ? 20
            : 0;
    score += proximityPenalty;
    triggers.push("NEAREST_CELL_PROXIMITY");
  }
  if (
    batteryPct !== null &&
    reservePct !== null &&
    batteryPct < reservePct
  ) {
    score += 50;
    triggers.push("3D_BATTERY_RESERVE_BREACH");
  }

  score = Math.min(100, Math.round(score));
  return {
    altitudeFt: altitude,
    verticalMarginFt: verticalMargin,
    cloudLayer,
    effectiveWindKt: Number(effectiveWindKt.toFixed(1)),
    effectiveCrosswindKt: Number(effectiveCrosswindKt.toFixed(1)),
    nearestCellNm:
      nearestHazardNm === null
        ? null
        : Number(nearestHazardNm.toFixed(1)),
    etaToHazardMin:
      etaToHazardMin === null
        ? null
        : Number(etaToHazardMin.toFixed(0)),
    activeSource,
    lookaheadMinutes: forecastMinutes,
    score,
    status:
      score >= 80
        ? "RED"
        : score >= 35
          ? "YELLOW"
          : "GREEN",
    triggers,
  };
}

export function resolveManeuverUnpause({
  pausedForPrompt = false,
  entry = null,
  chosen = null,
}) {
  const risk = entry?.risk || entry || {};
  const status =
    String(risk.status || "").toUpperCase();
  const triggers =
    Array.isArray(risk.triggers)
      ? risk.triggers.map((trigger) => String(trigger).toUpperCase())
      : [];
  const hardStop =
    status.includes("HOLD") ||
    status.includes("SAFE DEFAULT") ||
    triggers.some((trigger) =>
      trigger.includes("RESERVE_BREACH") ||
      trigger.includes("GUST_EXCEEDS_LIMIT") ||
      trigger.includes("CROSSWIND_EXCEEDS_LIMIT") ||
      trigger.includes("STALE") ||
      trigger.includes("MISSING")
    );
  const chosenFeasible =
    !chosen ||
    chosen.feasible !== false;
  return {
    pausedForPrompt:
      Boolean(pausedForPrompt) && hardStop,
    resume:
      Boolean(pausedForPrompt) &&
      !hardStop &&
      chosenFeasible,
    hardStop,
  };
}

export function formatCurrentVsPeakRisk({
  entry = null,
  lookaheadMinutes = 15,
} = {}) {
  const current =
    finiteAircraftNumber(
      entry?.risk?.score ??
        entry?.score
    ) ?? 0;
  const peak =
    finiteAircraftNumber(
      entry?.risk?.forecast_peak_hazard_index ??
        entry?.forecast_peak_hazard_index
    ) ?? current;
  return {
    currentLabel:
      `Current Risk (T+${entry?.time_minute ?? 0}m): ${current}/100`,
    peakLabel:
      `Lookahead Peak (next ${lookaheadMinutes} min): ${peak}/100`,
  };
}

export function resolveArrivalState({
  currentMinute = 0,
  totalFlightMinutes = 0,
  divertArrivalMinute = null,
  activeManeuver = null,
}) {
  const elapsed =
    Math.max(0, Number(currentMinute) || 0);
  const total =
    Math.max(0, Number(totalFlightMinutes) || 0);
  const arrivalMinute =
    divertArrivalMinute !== null &&
    Number.isFinite(Number(divertArrivalMinute))
      ? Number(divertArrivalMinute)
      : total;
  const arrived =
    elapsed >= arrivalMinute &&
    arrivalMinute > 0;
  return {
    state: arrived ? "ARRIVED" : "EN_ROUTE",
    arrived,
    clearActiveManeuver: arrived,
    clearPromptOptions: arrived,
    canContinueAfterArrival: false,
  };
}

export function isCumulativeManeuverFeasible({
  aircraft,
  resultingBatteryPct,
  projectedBatteryPct,
  cumulativeExtraMinutes = 0,
  cumulativeExtraDistanceNm = 0,
  elapsedBatteryBurnPct = 0,
}) {
  const reserve =
    finiteAircraftNumber(aircraft?.reservePct) ??
    finiteAircraftNumber(aircraft?.min_reserve_pct) ??
    20;
  const battery =
    finiteAircraftNumber(resultingBatteryPct) ??
    finiteAircraftNumber(projectedBatteryPct);
  const adjustedBattery =
    battery === null
      ? null
      : battery -
        finiteAircraftNumber(elapsedBatteryBurnPct) -
        Math.max(
          0,
          finiteAircraftNumber(cumulativeExtraMinutes) ?? 0
        ) *
          0.02 -
        Math.max(
          0,
          finiteAircraftNumber(cumulativeExtraDistanceNm) ?? 0
        ) /
          500;
  return {
    feasible:
      adjustedBattery === null ||
      adjustedBattery >= reserve,
    adjustedBatteryPct:
      adjustedBattery === null
        ? null
        : Number(Math.max(0, adjustedBattery).toFixed(1)),
    reservePct: reserve,
  };
}

export function estimateAircraftResilience(aircraft) {
  const normalizedMeasures = [
    Math.min(1, Math.max(0, safeNum(aircraft?.max_gust_kt, 0)) / 40),
    Math.min(1, Math.max(0, safeNum(aircraft?.max_crosswind_kt, 0)) / 25),
    Math.min(1, Math.max(0, safeNum(aircraft?.battery_range_nm, 0)) / 500),
    aircraft?.ifr_certified ? 1 : 0,
  ];
  return Math.round(
    (normalizedMeasures.reduce((total, measure) => total + measure, 0) /
      normalizedMeasures.length) *
      100
  );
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

export function bearingDegBetween(a, b) {
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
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

function pointToSegmentDistanceNm(point, start, end) {
  const referenceLat = toRad((point.lat + start.lat + end.lat) / 3);
  const toLocal = ({ lat, lon }) => ({
    x: toRad(lon) * Math.cos(referenceLat) * 3440.065,
    y: toRad(lat) * 3440.065,
  });
  const p = toLocal(point);
  const a = toLocal(start);
  const b = toLocal(end);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  const fraction =
    lengthSquared > 0
      ? Math.min(
          1,
          Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared)
        )
      : 0;
  return Math.hypot(p.x - (a.x + fraction * dx), p.y - (a.y + fraction * dy));
}

export function findPreemptiveRoute({
  start,
  destination,
  activeEventSnapshots = [],
  clearanceNm = 2.5,
  cruiseSpeedKt = 100,
}) {
  if (!start || !destination || !Array.isArray(activeEventSnapshots)) return null;

  const directDistanceNm = distanceNmBetween(start, destination);
  if (directDistanceNm <= 0) return null;
  const groundSpeedKt = Math.max(15, safeNum(cruiseSpeedKt, 100));
  const obstacles = activeEventSnapshots
    .filter((event) => event && !event.expired && event.position)
    .map((event) => {
      const minutesUntilStart = Math.max(
        0,
        safeNum(event.minutesUntilStart, 0)
      );
      const directEtaMinutes =
        (distanceNmBetween(start, event.position) / groundSpeedKt) * 60;
      if (
        minutesUntilStart > directEtaMinutes ||
        directEtaMinutes - minutesUntilStart >
          safeNum(event.remainingMinutes, Infinity)
      ) {
        return null;
      }

      const eventElapsedMinutes = Math.max(
        0,
        directEtaMinutes - minutesUntilStart
      );
      const center =
        eventElapsedMinutes > 0 && event.speedKt > 0
          ? destinationPoint(
              event.position,
              event.headingDeg,
              (event.speedKt * eventElapsedMinutes) / 60
            )
          : event.position;
      const radiusNm = Math.max(0, safeNum(event.radiusNm, 0));
      const bufferedRadiusNm = radiusNm + Math.max(0, clearanceNm);
      if (
        pointToSegmentDistanceNm(center, start, destination) >
          bufferedRadiusNm + 12 &&
        distanceNmBetween(start, center) > bufferedRadiusNm
      ) {
        return null;
      }
      return {
        id: event.id,
        center,
        radiusNm,
        bufferedRadiusNm,
        startsInside:
          event.active === true &&
          distanceNmBetween(start, event.position) <= radiusNm,
      };
    })
    .filter(Boolean);

  if (obstacles.length === 0) return null;

  const nodes = [
    { point: start, isStart: true },
    { point: destination, isDestination: true },
  ];
  const ringSegments = 16;
  for (const obstacle of obstacles) {
    const nodeRadius =
      obstacle.bufferedRadiusNm / Math.cos(Math.PI / ringSegments);
    for (let segment = 0; segment < ringSegments; segment += 1) {
      nodes.push({
        point: destinationPoint(
          obstacle.center,
          (segment * 360) / ringSegments,
          nodeRadius
        ),
        obstacleId: obstacle.id,
      });
    }
  }

  const edgeDistance = (a, b) => distanceNmBetween(a.point, b.point);
  const edgeIsClear = (a, b) => {
    for (const obstacle of obstacles) {
      const startInside =
        a.isStart &&
        distanceNmBetween(a.point, obstacle.center) <=
          obstacle.bufferedRadiusNm;
      if (
        startInside &&
        distanceNmBetween(b.point, obstacle.center) >
          obstacle.bufferedRadiusNm
      ) {
        continue;
      }
      if (
        pointToSegmentDistanceNm(obstacle.center, a.point, b.point) <
        obstacle.bufferedRadiusNm - 0.05
      ) {
        return false;
      }
    }
    return true;
  };

  const distances = nodes.map(() => Infinity);
  const previous = nodes.map(() => -1);
  const visited = new Set();
  distances[0] = 0;

  while (visited.size < nodes.length) {
    let currentIndex = -1;
    for (let index = 0; index < nodes.length; index += 1) {
      if (
        !visited.has(index) &&
        (currentIndex < 0 || distances[index] < distances[currentIndex])
      ) {
        currentIndex = index;
      }
    }
    if (currentIndex < 0 || !Number.isFinite(distances[currentIndex])) break;
    if (currentIndex === 1) break;
    visited.add(currentIndex);

    for (let nextIndex = 1; nextIndex < nodes.length; nextIndex += 1) {
      if (visited.has(nextIndex) || nextIndex === currentIndex) continue;
      if (!edgeIsClear(nodes[currentIndex], nodes[nextIndex])) continue;
      const distance = edgeDistance(nodes[currentIndex], nodes[nextIndex]);
      const currentToDestination = distanceNmBetween(
        nodes[currentIndex].point,
        destination
      );
      const nextToDestination = distanceNmBetween(
        nodes[nextIndex].point,
        destination
      );
      const backwardPenalty = Math.max(
        0,
        nextToDestination - currentToDestination
      );
      const nextDistance =
        distances[currentIndex] + distance + backwardPenalty * 0.15;
      if (nextDistance < distances[nextIndex]) {
        distances[nextIndex] = nextDistance;
        previous[nextIndex] = currentIndex;
      }
    }
  }

  if (!Number.isFinite(distances[1])) return null;
  const path = [];
  for (let index = 1; index >= 0; index = previous[index]) {
    path.push(index);
    if (index === 0) break;
  }
  if (path[path.length - 1] !== 0) return null;
  path.reverse();
  const waypoints = path.map((index) => nodes[index].point);
  const escapeEventIds = obstacles
    .filter((obstacle) => obstacle.startsInside)
    .map((obstacle) => obstacle.id);
  return {
    waypoints,
    escapeEventIds,
    distanceNm: waypoints.reduce(
      (total, point, index) =>
        index === 0
          ? total
          : total + distanceNmBetween(waypoints[index - 1], point),
      0
    ),
    directDistanceNm,
  };
}

export function resolveAircraft(presetKey, customAircraft) {
  const base = AIRCRAFT_PRESETS[presetKey] || AIRCRAFT_PRESETS.regional_ctol;
  if (!customAircraft || typeof customAircraft !== "object") {
    return { ...base };
  }
  const customName = String(customAircraft.name || "").trim();
  const customIfr =
    typeof customAircraft.ifr_certified === "boolean"
      ? customAircraft.ifr_certified
      : base.ifr_certified;
  return {
    name: (customName || "Custom aircraft").slice(0, 60),
    rating:
      typeof customAircraft.rating === "string"
        ? customAircraft.rating
        : base.rating || (customIfr ? "IFR" : "VFR"),
    ifrCapable: customIfr,
    max_gust_kt: Math.min(
      120,
      Math.max(1, safeNum(customAircraft.max_gust_kt, base.max_gust_kt))
    ),
    maxGustKt: Math.min(
      120,
      Math.max(1, safeNum(customAircraft.maxGustKt ?? customAircraft.max_gust_kt, base.maxGustKt ?? base.max_gust_kt))
    ),
    max_crosswind_kt: Math.max(
      1,
      Math.min(60, safeNum(customAircraft.max_crosswind_kt, base.max_crosswind_kt))
    ),
    maxCrosswindKt: Math.max(
      1,
      Math.min(60, safeNum(customAircraft.maxCrosswindKt ?? customAircraft.max_crosswind_kt, base.maxCrosswindKt ?? base.max_crosswind_kt))
    ),
    cruise_speed_kt: Math.min(
      450,
      Math.max(20, safeNum(customAircraft.cruise_speed_kt, base.cruise_speed_kt))
    ),
    cruiseKt: Math.min(
      450,
      Math.max(20, safeNum(customAircraft.cruiseKt ?? customAircraft.cruise_speed_kt, base.cruiseKt ?? base.cruise_speed_kt))
    ),
    battery_range_nm: Math.min(
      5000,
      Math.max(5, safeNum(customAircraft.battery_range_nm, base.battery_range_nm))
    ),
    batteryRangeNm: Math.min(
      5000,
      Math.max(5, safeNum(customAircraft.batteryRangeNm ?? customAircraft.battery_range_nm, base.batteryRangeNm ?? base.battery_range_nm))
    ),
    min_reserve_pct: Math.min(
      80,
      Math.max(0, safeNum(customAircraft.min_reserve_pct, base.min_reserve_pct))
    ),
    reservePct: Math.min(
      80,
      Math.max(0, safeNum(customAircraft.reservePct ?? customAircraft.min_reserve_pct, base.reservePct ?? base.min_reserve_pct))
    ),
    min_ceiling_ft: Math.min(
      10000,
      Math.max(100, safeNum(customAircraft.min_ceiling_ft, base.min_ceiling_ft))
    ),
    minCeilingFtVfr: customIfr
      ? (base.minCeilingFtVfr ?? 1000)
      : Math.min(10000, Math.max(100, safeNum(customAircraft.minCeilingFtVfr ?? customAircraft.min_ceiling_ft, base.minCeilingFtVfr ?? 1000))),
    minCeilingFtIfr: customIfr
      ? Math.min(10000, Math.max(100, safeNum(customAircraft.minCeilingFtIfr ?? customAircraft.min_ceiling_ft, base.minCeilingFtIfr ?? 500)))
      : null,
    min_visibility_sm: Math.min(
      10,
      Math.max(0.1, safeNum(customAircraft.min_visibility_sm, base.min_visibility_sm))
    ),
    minVisSmVfr: customIfr
      ? (base.minVisSmVfr ?? 3)
      : Math.min(10, Math.max(0.1, safeNum(customAircraft.minVisSmVfr ?? customAircraft.min_visibility_sm, base.minVisSmVfr ?? 3))),
    minVisSmIfr: customIfr
      ? Math.min(10, Math.max(0.1, safeNum(customAircraft.minVisSmIfr ?? customAircraft.min_visibility_sm, base.minVisSmIfr ?? 1)))
      : null,
    ifr_certified: customIfr,
  };
}

export function normalizeWeatherEvent(raw, idx = 0) {
  const presetKey = ["small", "medium", "large"].includes(raw?.presetKey)
    ? raw.presetKey
    : "medium";
  const presetBase = STORM_PRESETS[presetKey] || STORM_PRESETS.medium;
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

  const strengthProfile =
    raw?.strengthProfile === "epicenter" ? "epicenter" : "uniform";
  const useCustomWind = Boolean(raw?.useCustomWind);
  const baseWindKt = useCustomWind
    ? Math.max(0, safeNum(raw?.windKt, presetBase.wspd))
    : presetBase.wspd;
  const gustRatio =
    presetBase.wspd > 0 ? presetBase.wgst / presetBase.wspd : 1.45;
  const baseGustKt = useCustomWind
    ? Math.max(baseWindKt, safeNum(raw?.gustKt, Math.round(baseWindKt * gustRatio)))
    : presetBase.wgst;
  const radialDecayPerNm =
    strengthProfile === "epicenter"
      ? Math.min(0.25, Math.max(0, safeNum(raw?.radialDecayPerNm, 0.05)))
      : 0;
  const minAltFt = Math.min(
    18000,
    Math.max(0, safeNum(raw?.minAltFt, 0))
  );
  const maxAltFt = Math.min(
    45000,
    Math.max(minAltFt, safeNum(raw?.maxAltFt, 12000))
  );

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
    strengthProfile,
    useCustomWind,
    windKt: baseWindKt,
    gustKt: baseGustKt,
    radialDecayPerNm,
    visib: safeNum(raw?.visib, presetBase.visib),
    ceiling_ft: safeNum(raw?.ceiling_ft, presetBase.ceiling_ft),
    wxString: raw?.wxString !== undefined ? String(raw.wxString) : presetBase.wxString,
    growthRateNmPerHour: Math.min(
      8,
      Math.max(-8, safeNum(raw?.growthRateNmPerHour, 0))
    ),
    motionConfidence: Math.min(
      1,
      Math.max(0, safeNum(raw?.motionConfidence, 0))
    ),
    motionStatus:
      String(raw?.motionStatus || "steady"),
    minAltFt,
    maxAltFt,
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

  // Lifecycle decay over final 30% of event lifetime
  const decayStartProgress = 0.7;
  const lifeDecayRatio =
    progress <= decayStartProgress
      ? 1.0
      : Math.max(0.55, 1.0 - ((progress - decayStartProgress) / (1 - decayStartProgress)) * 0.45);

  const traveledNm = event.speedKt * (clampedRel / 60);
  const position = destinationPoint(
    { lat: event.lat, lon: event.lon },
    event.headingDeg,
    traveledNm
  );

  const baseRadiusNm =
    event.shape === "cone"
      ? event.startRadiusNm + (event.endRadiusNm - event.startRadiusNm) * progress
      : event.startRadiusNm;
  const radiusNm = Number((baseRadiusNm * (expired ? 0.5 : lifeDecayRatio)).toFixed(1));
  const growthRateNm =
    (Number(event.growthRateNmPerHour) || 0) *
    (Math.max(0, clampedRel) / 60);
  const growthAdjustedRadiusNm = Math.max(
    2,
    Number((radiusNm + growthRateNm).toFixed(1))
  );

  return {
    id: event.id,
    minutesUntilStart: Math.max(0, event.startMinute - elapsedMinutes),
    presetKey: event.presetKey,
    shape: event.shape,
    strengthProfile: event.strengthProfile,
    windKt: Number((event.windKt * lifeDecayRatio).toFixed(1)),
    gustKt: Number((event.gustKt * lifeDecayRatio).toFixed(1)),
    radialDecayPerNm: event.radialDecayPerNm,
    lifeDecayRatio: Number(lifeDecayRatio.toFixed(2)),
    headingDeg: event.headingDeg,
    speedKt: event.speedKt,
    visib: event.visib,
    ceiling_ft: event.ceiling_ft,
    wxString: event.wxString,
    minAltFt: event.minAltFt,
    maxAltFt: event.maxAltFt,
    active,
    expired,
    progress: Number(progress.toFixed(2)),
    remainingMinutes,
    position,
    radiusNm: growthAdjustedRadiusNm,
  };
}

export function sampleEventWeatherAtPoint(eventSnap, point) {
  const distNm = point ? distanceNmBetween(point, eventSnap.position) : 0;
  let radialFactor = 1.0;

  if (eventSnap.strengthProfile === "epicenter") {
    // Strongest at center (dist=0), weakening with distance at constant decay rate per NM
    const rawDrop = eventSnap.radialDecayPerNm * distNm;
    radialFactor = Math.max(0.25, 1.0 - rawDrop);
  }

  const combinedFactor = radialFactor;
  const wspd = Math.round(eventSnap.windKt * combinedFactor * 10) / 10;
  const wgst = Math.max(
    wspd,
    Math.round(eventSnap.gustKt * combinedFactor * 10) / 10
  );

  // Outer fringe of an epicenter cell improves visibility/ceiling slightly vs. core
  const visSm =
    eventSnap.strengthProfile === "epicenter" && radialFactor < 0.6
      ? Math.min(10, Number((eventSnap.visib + (1 - radialFactor) * 4).toFixed(1)))
      : eventSnap.visib;
  const ceilingFt =
    eventSnap.strengthProfile === "epicenter" && radialFactor < 0.6
      ? Math.min(10000, Math.round(eventSnap.ceiling_ft + (1 - radialFactor) * 2000))
      : eventSnap.ceiling_ft;
  const wxString =
    eventSnap.strengthProfile === "epicenter" && radialFactor < 0.45
      ? ""
      : eventSnap.wxString;

  return {
    distNm: Number(distNm.toFixed(1)),
    radialFactor: Number(radialFactor.toFixed(2)),
    weather: {
      wspd,
      wgst,
      wdir: eventSnap.headingDeg,
      visib: visSm,
      ceiling_ft: ceilingFt,
      wxString,
      intensity_factor: radialFactor,
    },
  };
}

export function parseMetarObservation(obs, fallbackStation) {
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
  const ceilingFt = ceilingLayer
    ? ceilingLayer.base
    : Array.isArray(obs?.clouds)
      ? 10000
      : null;

  let ageMinutes = 5;
  let observedIso = null;
  if (
    typeof obs?.obsTime === "number" ||
    (typeof obs?.obsTime === "string" && /^\d+$/.test(obs.obsTime))
  ) {
    const obsSeconds =
      typeof obs.obsTime === "number"
        ? obs.obsTime
        : Number(obs.obsTime);
    ageMinutes = Math.max(
      0,
      Math.round((Date.now() - obsSeconds * 1000) / 60000)
    );
    observedIso = new Date(obsSeconds * 1000).toISOString();
  } else if (obs?.reportTime) {
    const parsedMs = Date.parse(obs.reportTime);
    if (!Number.isNaN(parsedMs)) {
      ageMinutes = Math.max(0, Math.round((Date.now() - parsedMs) / 60000));
      observedIso = new Date(parsedMs).toISOString();
    }

  }

  const rawVis = parseVisibilitySm(obs?.visib);

  const parsedWdir =
    typeof obs?.wdir === "number" && Number.isFinite(obs.wdir)
      ? obs.wdir
      : 0;

  return {
    station: cleanStation,
    stationId: cleanStation,
    label: `Live METAR (${cleanStation}) — ${obs?.rawOb || "Current Observation"}`,
    rawOb: obs?.rawOb || "",
    observedIso,
    observedAt: observedIso,
    dataAgeMinutes: ageMinutes,
    ageMinutes,
    weather: {
      wspd: obs?.wspd === null || obs?.wspd === undefined ? null : safeNum(obs.wspd, null),
      wgst:
        obs?.wgst != null
          ? safeNum(obs.wgst, safeNum(obs?.wspd, null))
          : obs?.wspd === null || obs?.wspd === undefined
            ? null
            : safeNum(obs.wspd, null),
      wdir: parsedWdir,
      visib: rawVis,
      ceiling_ft: ceilingFt,
      wxString: String(obs?.wxString || ""),
    },
  };
}

function parseVisibilitySm(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string" || !value.trim()) return null;
  const normalized = value.trim().replace(/SM$/i, "").replace(/^P/i, "");
  const lessThan = normalized.startsWith("M");
  const text = lessThan ? normalized.slice(1) : normalized;
  const mixed = text.match(/^(\d+)\s+(\d+)\/(\d+)$/);
  const fraction = text.match(/^(\d+)\/(\d+)$/);
  let visibility = null;
  if (mixed && Number(mixed[3]) > 0) {
    visibility = Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]);
  } else if (fraction && Number(fraction[2]) > 0) {
    visibility = Number(fraction[1]) / Number(fraction[2]);
  } else {
    visibility = Number.parseFloat(text);
  }
  if (!Number.isFinite(visibility)) return null;
  return lessThan ? visibility / 2 : visibility;
}

function forecastTimestamp(value) {
  if (typeof value === "number") return value < 1e12 ? value * 1000 : value;
  if (typeof value === "string" && /^\d+(\.\d+)?$/.test(value)) {
    const numeric = Number(value);
    return numeric < 1e12 ? numeric * 1000 : numeric;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function evaluateCandidateAirports({
  aircraft,
  position,
  flightHeadingDeg = 0,
  metarsByStation = {},
  tafs = [],
  now = Date.now(),
}) {
  return Object.values(FLORIDA_AIRPORTS)
    .map((airport) => {
      const observation = metarsByStation[airport.metar_station_id] || null;
      const weather = observation?.weather || null;
      const distanceNm =
        position && Number.isFinite(position.lat) && Number.isFinite(position.lon)
          ? distanceNmBetween(position, airport)
          : null;
      const flightMinutes =
        distanceNm === null || !aircraft?.cruise_speed_kt
          ? null
          : Math.ceil((distanceNm / aircraft.cruise_speed_kt) * 60);
      const arrivalTime = now + (flightMinutes || 0) * 60000;
      const taf = tafs.find(
        (record) =>
          record.stationId === airport.metar_station_id &&
          (record.tafPeriods || []).some((period) => {
            const from = forecastTimestamp(period.fromTime);
            const to = forecastTimestamp(period.toTime);
            return from !== null && to !== null && arrivalTime >= from && arrivalTime < to;
          })
      );
      const forecast = taf?.tafPeriods?.find((period) => {
        const from = forecastTimestamp(period.fromTime);
        const to = forecastTimestamp(period.toTime);
        return from !== null && to !== null && arrivalTime >= from && arrivalTime < to;
      });
      const forecastFreshness = assessDataFreshness(
        "taf",
        taf?.issuedAt || taf?.fetchedAt,
        now
      );
      const windKt = forecast?.windKt ?? weather?.wspd ?? null;
      const gustKt = forecast?.gustKt ?? weather?.wgst ?? windKt;
      const windDirection = forecast?.windDirectionDeg ?? weather?.wdir ?? null;
      const airportHeadingDeg = position
        ? bearingDegBetween(position, airport)
        : flightHeadingDeg;
      const angle =
        windDirection === null
          ? null
          : ((windDirection - airportHeadingDeg) * Math.PI) / 180;
      const crosswindKt =
        windKt === null || angle === null ? null : Math.abs(windKt * Math.sin(angle));
      const headwindKt =
        windKt === null || angle === null ? 0 : windKt * Math.cos(angle);
      const ceilingFt = forecast?.ceilingFt ?? weather?.ceiling_ft ?? null;
      const visibilitySm = forecast?.visibilitySm ?? weather?.visib ?? null;
      const observationTime = observation?.observedIso || observation?.observedAt || null;
      const freshness = assessDataFreshness("metar", observationTime, now);
      const observationAirport = FLORIDA_AIRPORTS[airport.metar_station_id];
      const coverage = assessObservationCoverage(
        airport,
        observation
          ? {
              lat: observation.lat ?? observationAirport?.lat,
              lon: observation.lon ?? observationAirport?.lon,
            }
          : null
      );
      const groundSpeedKt = Math.max(15, aircraft.cruise_speed_kt - headwindKt);
      const equivalentDistanceNm =
        distanceNm === null ? null : (distanceNm * aircraft.cruise_speed_kt) / groundSpeedKt;
      const arrivalBatteryPct =
        equivalentDistanceNm === null || !aircraft?.battery_range_nm
          ? null
          : Number(
              Math.max(0, (1 - equivalentDistanceNm / aircraft.battery_range_nm) * 100).toFixed(1)
            );
      const checks = {
        observation: Boolean(observation),
        observation_fresh: !freshness.needsSafeHold,
        crosswind: crosswindKt !== null && crosswindKt <= aircraft.max_crosswind_kt,
        gust: gustKt !== null && gustKt <= aircraft.max_gust_kt,
        visibility: visibilitySm !== null && visibilitySm >= 3,
        ceiling: ceilingFt !== null && ceilingFt >= (aircraft.ifr_certified ? 500 : 1000),
        battery_reserve:
          arrivalBatteryPct !== null && arrivalBatteryPct >= aircraft.min_reserve_pct,
      };
      const missingSafetyData =
        !checks.observation ||
        windKt === null ||
        gustKt === null ||
        crosswindKt === null ||
        visibilitySm === null ||
        ceilingFt === null ||
        coverage.spatialUncertainty === "high" ||
        coverage.spatialUncertainty === "unknown" ||
        freshness.needsSafeHold;
      const futureValues = [forecast?.gustKt, forecast?.visibilitySm, forecast?.ceilingFt];
      const currentValues = [weather?.wgst, weather?.visib, weather?.ceiling_ft];
      const trendScores = futureValues.map((future, index) => {
        const current = currentValues[index];
        if (!Number.isFinite(future) || !Number.isFinite(current)) return 0;
        const improves = index === 0 ? future < current : future > current;
        const worsens = index === 0 ? future > current : future < current;
        return improves ? 1 : worsens ? -1 : 0;
      });
      const trendScore = trendScores.reduce((total, score) => total + score, 0);
      const weatherTrend = !forecast
        ? "current_observation_only"
        : trendScore > 0
          ? "improving"
          : trendScore < 0
            ? "worsening"
            : "steady_or_mixed";
      const failedChecks = Object.entries(checks)
        .filter(([, passed]) => !passed)
        .map(([name]) => name);
      return {
        ...airport,
        distance_nm: distanceNm === null ? null : Number(distanceNm.toFixed(1)),
        estimated_flight_minutes: flightMinutes,
        approach_heading_deg: Number(airportHeadingDeg.toFixed(1)),
        observation_station: observation?.station || airport.metar_station_id,
        observation_source: observation?.source || null,
        observation_age_minutes: observation?.dataAgeMinutes ?? null,
        observation_distance_nm: coverage.distanceNm,
        spatial_uncertainty: coverage.spatialUncertainty,
        freshness_state: freshness.freshnessState,
        forecast_freshness_state: forecastFreshness.freshnessState,
        forecast_applied: Boolean(forecast),
        weather_trend: weatherTrend,
        wind_kt: windKt,
        gust_kt: gustKt,
        crosswind_kt: crosswindKt === null ? null : Number(crosswindKt.toFixed(1)),
        headwind_kt: Number(headwindKt.toFixed(1)),
        visibility_sm: visibilitySm,
        ceiling_ft: ceilingFt,
        projected_arrival_battery_pct: arrivalBatteryPct,
        needsSafeHold: missingSafetyData,
        viable: !missingSafetyData && failedChecks.length === 0,
        takeoff_available:
          !missingSafetyData &&
          checks.crosswind &&
          checks.gust &&
          checks.visibility &&
          checks.ceiling,
        landing_available:
          !missingSafetyData &&
          checks.crosswind &&
          checks.gust &&
          checks.visibility &&
          checks.ceiling,
        availability: missingSafetyData
          ? "UNAVAILABLE — weather data incomplete"
          : failedChecks.length > 0
            ? "RESTRICTED"
            : "AVAILABLE",
        failed_checks: failedChecks,
      };
    })
    .sort((a, b) => (a.distance_nm ?? Infinity) - (b.distance_nm ?? Infinity));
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
      "User-Agent": "Florida-AAM-Weather-Guard/1.0",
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
    byStation[code] = parseMetarObservation(obs, code);
  }

  return byStation;
}

function calcArrivalBatteryPct({
  aircraft,
  distanceNm,
  headwindKt,
  extraMinutes = 0,
}) {
  const effectiveGroundspeed = Math.max(aircraft.cruise_speed_kt - headwindKt, 15.0);
  const extraHours = Math.max(0, safeNum(extraMinutes, 0)) / 60;
  const extraEquivalentNm = extraHours * effectiveGroundspeed;
  const adjustedDistance =
    (Math.max(0, distanceNm) + extraEquivalentNm) *
    (aircraft.cruise_speed_kt / effectiveGroundspeed);
  const arrivalBatteryPct =
    Math.round(100.0 * (1.0 - adjustedDistance / aircraft.battery_range_nm) * 10) / 10;
  return { arrivalBatteryPct, effectiveGroundspeed };
}

function findCellEscape({
  aircraftPos,
  event,
  aircraft,
  destination,
  flightHeadingDeg,
}) {
  const radiusNm = Math.max(0, safeNum(event?.radiusNm, 0));
  if (!aircraftPos || !event?.position || radiusNm <= 0) return null;

  const distanceToCenterNm = distanceNmBetween(aircraftPos, event.position);
  if (distanceToCenterNm >= radiusNm) return null;

  const groundSpeedKt = Math.max(15, aircraft.cruise_speed_kt * 0.85);
  const radialBearing =
    distanceToCenterNm > 0.1
      ? bearingDegBetween(event.position, aircraftPos)
      : safeNum(flightHeadingDeg, 0);
  const destinationBearing = destination
    ? bearingDegBetween(aircraftPos, destination)
    : safeNum(flightHeadingDeg, 0);
  const candidates = [
    radialBearing,
    destinationBearing,
    destinationBearing - 45,
    destinationBearing + 45,
    radialBearing - 45,
    radialBearing + 45,
    radialBearing - 90,
    radialBearing + 90,
    0,
    45,
    90,
    135,
    180,
    225,
    270,
    315,
  ].map((bearing) => ((bearing % 360) + 360) % 360);

  const latScaleNm = 60;
  const lonScaleNm =
    60 * Math.cos(toRad((aircraftPos.lat + event.position.lat) / 2));
  const relativeStart = {
    x: (aircraftPos.lon - event.position.lon) * lonScaleNm,
    y: (aircraftPos.lat - event.position.lat) * latScaleNm,
  };
  const stormVelocity = {
    x: event.speedKt * Math.sin(toRad(event.headingDeg)),
    y: event.speedKt * Math.cos(toRad(event.headingDeg)),
  };

  let best = null;
  for (const bearing of new Set(candidates)) {
    const aircraftVelocity = {
      x: groundSpeedKt * Math.sin(toRad(bearing)),
      y: groundSpeedKt * Math.cos(toRad(bearing)),
    };
    const relativeVelocity = {
      x: aircraftVelocity.x - stormVelocity.x,
      y: aircraftVelocity.y - stormVelocity.y,
    };
    const a =
      relativeVelocity.x * relativeVelocity.x +
      relativeVelocity.y * relativeVelocity.y;
    if (a <= 0) continue;

    const b =
      2 *
      (relativeStart.x * relativeVelocity.x +
        relativeStart.y * relativeVelocity.y);
    const c =
      relativeStart.x * relativeStart.x +
      relativeStart.y * relativeStart.y -
      (radiusNm + 0.5) * (radiusNm + 0.5);
    const discriminant = b * b - 4 * a * c;
    if (discriminant < 0) continue;

    const exitHours = (-b + Math.sqrt(discriminant)) / (2 * a);
    if (!Number.isFinite(exitHours) || exitHours <= 0) continue;

    const exitMinutes = exitHours * 60;
    const exitPoint = destinationPoint(
      aircraftPos,
      bearing,
      groundSpeedKt * exitHours + 0.5
    );
    const onwardMinutes = destination
      ? (distanceNmBetween(exitPoint, destination) / groundSpeedKt) * 60
      : 0;
    const totalMinutes = exitMinutes + onwardMinutes;

    if (!best || totalMinutes < best.totalMinutes) {
      best = {
        bearingDeg: Number(bearing.toFixed(1)),
        exitPoint,
        exitMinutes: Math.ceil(exitMinutes),
        relativeExitSpeedKt: Number(
          ((radiusNm + 0.5 - distanceToCenterNm) / exitHours).toFixed(1)
        ),
        totalMinutes,
      };
    }
  }

  return best;
}

function buildSmoothCurvePoints(points, samplesPerLeg = 4) {
  if (!Array.isArray(points) || points.length < 2) return points || [];
  const sampled = [points[0]];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    for (let s = 1; s <= samplesPerLeg; s++) {
      const frac = s / samplesPerLeg;
      sampled.push({
        lat: Number((a.lat + (b.lat - a.lat) * frac).toFixed(5)),
        lon: Number((a.lon + (b.lon - a.lon) * frac).toFixed(5)),
      });
    }
  }
  return sampled;
}

export function buildSkirtWaypoints({
  aircraftPos,
  destination,
  center,
  headingDeg,
  radiusNm,
  side,
  startsInside,
}) {
  if (!aircraftPos) return [];
  const safeDestination =
    destination || destinationPoint(
      aircraftPos,
      (headingDeg + 360) % 360,
      35
    );
  const routeBearing =
    distanceNmBetween(aircraftPos, safeDestination) > 0.1
      ? bearingDegBetween(aircraftPos, safeDestination)
      : (headingDeg + 360) % 360;
  const routeDistanceNm = distanceNmBetween(
    aircraftPos,
    safeDestination
  );
  const centerPoint = center || aircraftPos;
  const centerBearing =
    distanceNmBetween(aircraftPos, centerPoint) > 0.1
      ? bearingDegBetween(aircraftPos, centerPoint)
      : routeBearing;
  const centerDistance = distanceNmBetween(
    aircraftPos,
    centerPoint
  );
  const routeAngle =
    ((centerBearing - routeBearing) * Math.PI) / 180;
  const alongRouteNm = Math.max(
    0,
    Math.min(
      routeDistanceNm,
      centerDistance * Math.cos(routeAngle)
    )
  );
  const midpoint =
    alongRouteNm > 0.1
      ? destinationPoint(
          aircraftPos,
          routeBearing,
          alongRouteNm
        )
      : { lat: aircraftPos.lat, lon: aircraftPos.lon };
  const safetyBufferNm = Math.max(
    8,
    Math.min(
      20,
      Math.max(
        8,
        (Number(radiusNm) || 12) + 12
      )
    )
  );
  const lateralBearing =
    (routeBearing +
      (side === "left" ? -90 : 90) +
      360) %
    360;
  const offsetPoint = destinationPoint(
    midpoint,
    lateralBearing,
    safetyBufferNm
  );
  const boundedPoint = {
    lat: Number(
      Math.min(
        FLORIDA_BOUNDS.maxLat,
        Math.max(FLORIDA_BOUNDS.minLat, offsetPoint.lat)
      ).toFixed(5)
    ),
    lon: Number(
      Math.min(
        FLORIDA_BOUNDS.maxLon,
        Math.max(FLORIDA_BOUNDS.minLon, offsetPoint.lon)
      ).toFixed(5)
    ),
  };
  const boundedAircraft = {
    lat: Number(
      Math.min(
        FLORIDA_BOUNDS.maxLat,
        Math.max(FLORIDA_BOUNDS.minLat, aircraftPos.lat)
      ).toFixed(5)
    ),
    lon: Number(
      Math.min(
        FLORIDA_BOUNDS.maxLon,
        Math.max(FLORIDA_BOUNDS.minLon, aircraftPos.lon)
      ).toFixed(5)
    ),
  };
  const boundedDestination = destination
    ? {
        lat: Number(
          Math.min(
            FLORIDA_BOUNDS.maxLat,
            Math.max(FLORIDA_BOUNDS.minLat, destination.lat)
          ).toFixed(5)
        ),
        lon: Number(
          Math.min(
            FLORIDA_BOUNDS.maxLon,
            Math.max(FLORIDA_BOUNDS.minLon, destination.lon)
          ).toFixed(5)
        ),
      }
    : boundedPoint;
  return [
    boundedAircraft,
    boundedPoint,
    boundedDestination,
  ];
}

function routeEconomyScore({
  peakExposure = 0,
  averageExposure = 0,
  baselineBatteryPct,
  candidateBatteryPct,
  extraMinutes = 0,
  residualExposure = false,
}) {
  const batteryCost =
    Number.isFinite(baselineBatteryPct) &&
    Number.isFinite(candidateBatteryPct)
      ? Math.max(0, baselineBatteryPct - candidateBatteryPct) * 1.25
      : 100;
  const exposureCost = peakExposure * 0.5 + averageExposure * 0.25;
  const timeCost = Math.max(0, safeNum(extraMinutes, 0)) * 0.35;
  const residualCost = residualExposure ? 15 : 0;
  return {
    score: Number(
      (batteryCost + exposureCost + timeCost + residualCost).toFixed(1)
    ),
    battery_cost: Number(batteryCost.toFixed(1)),
    exposure_cost: Number(exposureCost.toFixed(1)),
    time_cost: Number(timeCost.toFixed(1)),
    residual_exposure_cost: residualCost,
  };
}

function pointAlongRouteAtDistance(points, targetDistanceNm) {
  let distanceCoveredNm = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i];
    const end = points[i + 1];
    const segmentDistanceNm = distanceNmBetween(start, end);
    if (distanceCoveredNm + segmentDistanceNm >= targetDistanceNm) {
      const fraction =
        segmentDistanceNm > 0
          ? (targetDistanceNm - distanceCoveredNm) / segmentDistanceNm
          : 0;
      return {
        lat: start.lat + (end.lat - start.lat) * fraction,
        lon: start.lon + (end.lon - start.lon) * fraction,
      };
    }
    distanceCoveredNm += segmentDistanceNm;
  }
  return points[points.length - 1];
}

function evaluateShortHorizonExposure({
  waypoints,
  aircraft,
  headwindKt,
  activeEventSnapshots,
  routeDistanceNm,
}) {
  const groundSpeedKt = Math.max(aircraft.cruise_speed_kt - headwindKt, 15);
  const sampleMinutes = [];
  let exposureTotal = 0;
  let peakExposure = 0;
  const eventExposureById = new Map();

  for (let minute = 1; minute <= 10; minute += 1) {
    const distanceAlongRouteNm = (groundSpeedKt * minute) / 60;
    if (distanceAlongRouteNm > routeDistanceNm) break;

    const aircraftPosition = pointAlongRouteAtDistance(
      waypoints,
      distanceAlongRouteNm
    );
    let minuteExposure = 0;

    for (const event of activeEventSnapshots) {
      if (event.expired) continue;
      const minutesUntilStart = event.active
        ? 0
        : safeNum(event.minutesUntilStart, Infinity);
      const eventElapsedMinutes = Math.max(0, minute - minutesUntilStart);
      if (
        minutesUntilStart > minute ||
        eventElapsedMinutes > event.remainingMinutes
      ) {
        continue;
      }

      const projectedEvent = {
        ...event,
        position: destinationPoint(
          event.position,
          event.headingDeg,
          (event.speedKt * eventElapsedMinutes) / 60
        ),
      };
      const sampled = sampleEventWeatherAtPoint(
        projectedEvent,
        aircraftPosition
      );
      const radiusNm = Math.max(0, safeNum(event.radiusNm, 0));
      const distanceNm = sampled.distNm;
      const proximityFactor =
        distanceNm <= radiusNm
          ? 0.5 + 0.5 * (1 - distanceNm / Math.max(radiusNm, 1))
          : distanceNm < radiusNm + 2
          ? 0.5 * ((radiusNm + 2 - distanceNm) / 2)
          : 0;
      const intensityFactor =
        event.strengthProfile === "epicenter" ? sampled.radialFactor : 1;
      const eventExposure = proximityFactor * intensityFactor;
      minuteExposure = Math.max(minuteExposure, eventExposure);
      if (eventExposure > 0) {
        const eventExposureRecord = eventExposureById.get(event.id) || {
          id: event.id,
          first_exposure_minute: minute,
          first_position: projectedEvent.position,
          peak_exposure: 0,
          peak_position: projectedEvent.position,
        };
        if (eventExposure > eventExposureRecord.peak_exposure) {
          eventExposureRecord.peak_exposure = eventExposure;
          eventExposureRecord.peak_position = projectedEvent.position;
        }
        eventExposureById.set(event.id, eventExposureRecord);
      }
    }

    sampleMinutes.push(minute);
    exposureTotal += minuteExposure;
    peakExposure = Math.max(peakExposure, minuteExposure);
  }

  return {
    forecast_lookahead_minutes:
      sampleMinutes[sampleMinutes.length - 1] || 0,
    forecast_hazard_index: sampleMinutes.length
      ? Math.round((exposureTotal / sampleMinutes.length) * 100)
      : 0,
    forecast_peak_hazard_index: Math.round(peakExposure * 100),
    forecast_event_exposures: Array.from(eventExposureById.values()).map(
      (event) => ({
        ...event,
        peak_exposure: Math.round(event.peak_exposure * 100),
      })
    ),
  };
}

function evaluateLowRiskCorridorOptions({
  aircraftPos,
  destination,
  aircraft,
  flownDistanceNm,
  headwindKt,
  activeEventSnapshots,
  directRemainingNm,
  directRouteForecast,
  cumulativeExtraMinutes,
  actionThreshold,
  intersectingEvent = null,
}) {
  if (
    !aircraftPos ||
    !destination ||
    !Array.isArray(activeEventSnapshots) ||
    activeEventSnapshots.length === 0
  ) return [];
  const directBearing = bearingDegBetween(aircraftPos, destination);
  const candidates = [];
  for (const direction of [-1, 1]) {
    for (const offsetNm of [2.5, 5, 10, 15, 20]) {
      const offsetPoint = destinationPoint(
        {
          lat: (aircraftPos.lat + destination.lat) / 2,
          lon: (aircraftPos.lon + destination.lon) / 2,
        },
        (directBearing + direction * 90 + 360) % 360,
        offsetNm
      );
      const midpoint = {
        lat: Math.min(FLORIDA_BOUNDS.maxLat, Math.max(FLORIDA_BOUNDS.minLat, offsetPoint.lat)),
        lon: Math.min(FLORIDA_BOUNDS.maxLon, Math.max(FLORIDA_BOUNDS.minLon, offsetPoint.lon)),
      };
      const evaluation = evaluateCandidatePath({
        id: `low_risk_corridor_${direction < 0 ? "left" : "right"}_${offsetNm}`,
        kind: "low_risk_corridor",
        title: `Low-Risk ${direction < 0 ? "Left" : "Right"} Corridor +${offsetNm} NM`,
        rawWaypoints: [aircraftPos, midpoint, destination],
        aircraft,
        flownDistanceNm,
        defaultHeadwindKt: headwindKt,
        activeEventSnapshots,
        targetLabel: "low-risk corridor",
        extraMinutes: cumulativeExtraMinutes,
        escapeEventId: intersectingEvent?.id || null,
        escapeLegSegmentCount: intersectingEvent ? 4 : 0,
        extraMeta: intersectingEvent
          ? {
              escape_event_id: intersectingEvent.id,
              escape_leg_segment_count: 4,
            }
          : {},
      });
      const routeDistanceNm = evaluation.route_waypoints.reduce(
        (distance, point, index, points) =>
          index === 0
            ? distance
            : distance + distanceNmBetween(points[index - 1], point),
        0
      );
      const extraDistanceNm = Math.max(
        0,
        Number((routeDistanceNm - directRemainingNm).toFixed(1))
      );
      const expectedAverageRisk = safeNum(
        evaluation.forecast_hazard_index,
        0
      );
      const expectedPeakRisk = safeNum(
        evaluation.forecast_peak_hazard_index,
        0
      );
      if (
        expectedPeakRisk < directRouteForecast.forecast_peak_hazard_index &&
        evaluation.feasible
      ) {
        candidates.push({
          ...evaluation,
          risk_minimizing: true,
          extra_distance_nm: extraDistanceNm,
          extra_minutes: Math.ceil(
            (extraDistanceNm / Math.max(evaluation.avg_groundspeed_kt, 15)) * 60
          ),
          expected_average_risk: expectedAverageRisk,
          expected_peak_risk: expectedPeakRisk,
          risk_margin_below_threshold: Math.max(
            0,
            actionThreshold - expectedPeakRisk
          ),
          detail:
            `${direction < 0 ? "Left" : "Right"} lateral corridor offset ${offsetNm} NM. ` +
            `Expected average risk ${expectedAverageRisk}/100, peak risk ${expectedPeakRisk}/100, ` +
            `${Math.max(0, actionThreshold - expectedPeakRisk)}/100 below threshold; adds ~${extraDistanceNm} NM.`,
        });
      }
    }
  }
  return candidates.sort(
    (a, b) =>
      a.expected_peak_risk - b.expected_peak_risk ||
      a.expected_average_risk - b.expected_average_risk ||
      a.extra_distance_nm - b.extra_distance_nm
  ).slice(0, 2);
}

function evaluateCandidatePath({
  id,
  kind,
  title,
  rawWaypoints,
  aircraft,
  flownDistanceNm,
  defaultHeadwindKt,
  activeEventSnapshots,
  targetLabel,
  extraMinutes = 0,
  escapeEventId = null,
  escapeEventIds = [],
  escapeLegSegmentCount = 0,
  hazardCheckSegmentCount = null,
  protectedEventId = null,
  extraMeta = {},
}) {
  const waypoints = buildSmoothCurvePoints(rawWaypoints, 4);
  let legDistanceNm = 0;
  let totalHeadwindWeighted = 0;
  let totalRelSpeedWeighted = 0;
  let intersectsOtherHazard = false;
  const intersectedEventIds = new Set();
  const intersectedEventDetails = new Map();
  const escapedEventIds = new Set([escapeEventId, ...escapeEventIds]);
  const effectiveGroundspeed = Math.max(aircraft.cruise_speed_kt, 15);

  for (let i = 0; i < waypoints.length - 1; i++) {
    const p1 = waypoints[i];
    const p2 = waypoints[i + 1];
    const segNm = distanceNmBetween(p1, p2);
    if (segNm <= 0) continue;

    const segHdg = bearingDegBetween(p1, p2);
    const mid = {
      lat: (p1.lat + p2.lat) / 2,
      lon: (p1.lon + p2.lon) / 2,
    };

    let segHeadwind = defaultHeadwindKt;
    let segRelSpeed = aircraft.cruise_speed_kt;
    let strongestSampledGust = -1;

    for (const evSnap of activeEventSnapshots) {
      const etaMinutes =
        ((legDistanceNm + segNm / 2) / effectiveGroundspeed) * 60;
      const minutesUntilStart = evSnap.active
        ? 0
        : safeNum(evSnap.minutesUntilStart, Infinity);
      const eventElapsedMinutes = Math.max(0, etaMinutes - minutesUntilStart);
      if (
        minutesUntilStart > etaMinutes ||
        eventElapsedMinutes > evSnap.remainingMinutes
      ) {
        continue;
      }
      const projectedSnap =
        eventElapsedMinutes > 0 && evSnap.speedKt > 0
          ? {
              ...evSnap,
              position: destinationPoint(
                evSnap.position,
                evSnap.headingDeg,
                (evSnap.speedKt * eventElapsedMinutes) / 60
              ),
            }
          : evSnap;
      const dMid = distanceNmBetween(mid, projectedSnap.position);
      const sampled = sampleEventWeatherAtPoint(projectedSnap, mid);
      const isInitialEscapeLeg =
        escapedEventIds.has(evSnap.id) &&
        (i < escapeLegSegmentCount ||
          distanceNmBetween(p1, evSnap.position) <= evSnap.radiusNm);
      const crossesHighIntensity =
        dMid <= evSnap.radiusNm + 0.5 &&
        (evSnap.strengthProfile !== "epicenter" ||
          sampled.radialFactor >= 0.55);
      const withinHazardCheck =
        hazardCheckSegmentCount === null || i < hazardCheckSegmentCount;
      const mustClearProtectedEvent = evSnap.id === protectedEventId;
      if (
        !isInitialEscapeLeg &&
        (withinHazardCheck || mustClearProtectedEvent) &&
        crossesHighIntensity
      ) {
        intersectsOtherHazard = true;
        intersectedEventIds.add(evSnap.id);
        if (!intersectedEventDetails.has(evSnap.id)) {
          intersectedEventDetails.set(evSnap.id, {
            event_id: evSnap.id,
            eta_minutes: Number(
              (((legDistanceNm + segNm / 2) / effectiveGroundspeed) * 60).toFixed(
                1
              )
            ),
            distance_nm: Number(dMid.toFixed(1)),
            radius_nm: Number(evSnap.radiusNm.toFixed(1)),
            radial_factor: sampled.radialFactor,
            strength_profile: evSnap.strengthProfile,
          });
        }
      }

      if (
        dMid <= evSnap.radiusNm * 1.6 &&
        sampled.weather.wgst > strongestSampledGust
      ) {
        const angRad =
          ((sampled.weather.wdir - segHdg) * Math.PI) / 180;
        segHeadwind = sampled.weather.wspd * Math.cos(angRad);
        const gs = Math.max(aircraft.cruise_speed_kt - segHeadwind, 15.0);
        const stormTowardRad =
          ((evSnap.headingDeg - segHdg) * Math.PI) / 180;
        const stormAlongTrackKt = evSnap.speedKt * Math.cos(stormTowardRad);
        segRelSpeed = Math.max(10, Math.abs(gs - stormAlongTrackKt));
        strongestSampledGust = sampled.weather.wgst;
      }

      if (
        escapedEventIds.has(evSnap.id) &&
        distanceNmBetween(p2, evSnap.position) > evSnap.radiusNm + 0.5
      ) {
        escapedEventIds.delete(evSnap.id);
      }
    }

    legDistanceNm += segNm;
    totalHeadwindWeighted += segHeadwind * segNm;
    totalRelSpeedWeighted += segRelSpeed * segNm;
  }

  const avgHeadwindKt =
    legDistanceNm > 0
      ? Math.round((totalHeadwindWeighted / legDistanceNm) * 10) / 10
      : defaultHeadwindKt;
  const avgRelSpeedKt =
    legDistanceNm > 0
      ? Math.round((totalRelSpeedWeighted / legDistanceNm) * 10) / 10
      : aircraft.cruise_speed_kt;

  const {
    arrivalBatteryPct,
    effectiveGroundspeed: energyGroundspeed,
  } = calcArrivalBatteryPct({
    aircraft,
    distanceNm: safeNum(flownDistanceNm, 0) + legDistanceNm,
    headwindKt: avgHeadwindKt,
    extraMinutes,
  });

  const feasible = arrivalBatteryPct >= aircraft.min_reserve_pct && !intersectsOtherHazard;
  const shortHorizonExposure = evaluateShortHorizonExposure({
    waypoints,
    aircraft,
    headwindKt: avgHeadwindKt,
    activeEventSnapshots,
    routeDistanceNm: legDistanceNm,
  });

  return {
    id,
    kind,
    title,
    feasible,
    intersects_other_hazard: intersectsOtherHazard,
    intersected_event_ids: Array.from(intersectedEventIds),
    intersected_event_details: Array.from(intersectedEventDetails.values()),
    avg_groundspeed_kt: Math.round(energyGroundspeed * 10) / 10,
    avg_relative_speed_kt: avgRelSpeedKt,
    resulting_battery_pct: arrivalBatteryPct,
    route_waypoints: waypoints,
    ...shortHorizonExposure,
    ...extraMeta,
  };
}

function buildPilotOptions({
  score,
  status,
  actionThreshold = DEFAULT_ACTION_THRESHOLD,
  stepMinutes = DEFAULT_SIM_STEP_MINUTES,
  aircraft,
  routeDistanceNm,
  flownDistanceNm,
  flightHeadingDeg,
  headwindKt,
  effectiveGroundspeed,
  arrivalBatteryPct,
  cumulativeExtraMinutes = 0,
  batteryEstimateAvailable = true,
  intersectingEvent,
  activeZone,
  activeEventSnapshots = [],
  aircraftPos,
  origin,
  destination,
  liveMetarsByStation,
}) {
  const traveledDistanceNm = Math.max(0, safeNum(flownDistanceNm, 0));
  const directRemainingNm =
    aircraftPos && destination
      ? distanceNmBetween(aircraftPos, destination)
      : Math.max(0, safeNum(routeDistanceNm, 35) - traveledDistanceNm);
  const directRouteForecast =
    batteryEstimateAvailable &&
    aircraftPos &&
    destination &&
    activeEventSnapshots.length > 0
      ? evaluateShortHorizonExposure({
          waypoints: [aircraftPos, destination],
          aircraft,
          headwindKt,
          activeEventSnapshots,
          routeDistanceNm: directRemainingNm,
        })
      : {
          forecast_hazard_index: 0,
          forecast_peak_hazard_index: 0,
          forecast_lookahead_minutes: 0,
          forecast_event_exposures: [],
        };
  const forecastApproach = !intersectingEvent
    ? directRouteForecast.forecast_event_exposures
      .filter(
        (event) =>
          event.peak_exposure >= PREEMPTIVE_SKIRT_TRIGGER_INDEX
      )
        .sort(
          (a, b) => a.first_exposure_minute - b.first_exposure_minute
        )[0] || null
    : null;
  const forecastEventSnapshot = forecastApproach
    ? activeEventSnapshots.find((event) => event.id === forecastApproach.id)
    : null;
  const proactiveHazard =
    forecastApproach && forecastEventSnapshot
      ? {
          event: forecastEventSnapshot,
          position: forecastApproach.first_position,
          firstExposureMinute: forecastApproach.first_exposure_minute,
        }
      : null;
  const forecastOnly =
    Boolean(proactiveHazard) &&
    score < actionThreshold &&
    !intersectingEvent;
  const needsOptions =
    status !== "GO" ||
    score >= actionThreshold ||
    forecastOnly ||
    Boolean(intersectingEvent);
  if (!needsOptions) {
    return {
      options: [],
      optimal_decision: null,
      preemptive_skirt_available: false,
      preemptive_event_ids: [],
      forecast_hazard_index: directRouteForecast.forecast_hazard_index,
      forecast_peak_hazard_index:
        directRouteForecast.forecast_peak_hazard_index,
      forecast_lookahead_minutes:
        directRouteForecast.forecast_lookahead_minutes,
    };
  }

  const options = [];
  options.push(...evaluateLowRiskCorridorOptions({
    aircraftPos,
    destination,
    aircraft,
    flownDistanceNm,
    headwindKt,
    activeEventSnapshots,
    directRemainingNm,
    directRouteForecast,
    cumulativeExtraMinutes,
    actionThreshold,
    intersectingEvent,
  }));
  const targetEvent = intersectingEvent || proactiveHazard?.event;
  const hazardRadiusNm = targetEvent
    ? safeNum(targetEvent.radiusNm, 8)
    : activeZone
    ? safeNum(activeZone.zoneRadiusNm, 15)
    : 8;
  const targetLabel = targetEvent
    ? targetEvent.id
    : activeZone
    ? `${activeZone.code} Zone`
    : "Corridor Hazard";
  const directArrivalBatteryPct = batteryEstimateAvailable
    ? calcArrivalBatteryPct({
        aircraft,
        distanceNm: traveledDistanceNm + directRemainingNm,
        headwindKt,
        extraMinutes: cumulativeExtraMinutes,
      }).arrivalBatteryPct
    : null;

  if (
    (status === "CAUTION" && score < actionThreshold) ||
    forecastOnly
  ) {
    options.push({
      id: forecastOnly ? "continue_current_route" : "monitor_proceed",
      kind: forecastOnly ? "forecast_continue" : "monitor",
      title: forecastOnly
        ? "Continue on Current Route"
        : "Proceed With Heightened Monitoring",
      feasible:
        !forecastOnly &&
        batteryEstimateAvailable &&
        directArrivalBatteryPct >= aircraft.min_reserve_pct,
      allow_override:
        forecastOnly &&
        batteryEstimateAvailable &&
        directArrivalBatteryPct >= aircraft.min_reserve_pct,
      extra_distance_nm: 0,
      extra_minutes: 0,
      resulting_battery_pct: directArrivalBatteryPct,
      route_waypoints:
        aircraftPos && destination ? [aircraftPos, destination] : null,
      detail: batteryEstimateAvailable
        ? forecastOnly
          ? `Modeled event ${proactiveHazard.event.id} may affect the planned route in about ${proactiveHazard.firstExposureMinute} min. Continuing is your choice; projected arrival battery is ${directArrivalBatteryPct}% (reserve ${aircraft.min_reserve_pct}%).`
          : `Stay on planned corridor (${directArrivalBatteryPct}% est. arrival battery vs. ${aircraft.min_reserve_pct}% min reserve) while tracking gusts and crosswind.`
        : "Battery reserve cannot be verified with the available weather/telemetry; remain on the ground.",
    });
  }

  const hazardCenter = intersectingEvent?.position
    ? intersectingEvent.position
    : proactiveHazard?.position
    ? proactiveHazard.position
    : activeZone
    ? FLORIDA_STATIONS[activeZone.code] || FLORIDA_AIRPORTS[activeZone.code]
    : null;
  const skirtHeadingDeg =
    proactiveHazard && destination
      ? bearingDegBetween(aircraftPos, destination)
      : flightHeadingDeg;
  const startsInsideTargetEvent = Boolean(
    intersectingEvent &&
      aircraftPos &&
      distanceNmBetween(aircraftPos, intersectingEvent.position) <=
        intersectingEvent.radiusNm
  );

  if (aircraftPos && hazardCenter) {
    const escape = intersectingEvent
      ? findCellEscape({
          aircraftPos,
          event: intersectingEvent,
          aircraft,
          destination,
          flightHeadingDeg,
        })
      : null;

    if (escape && destination) {
      const rawWaypoints = [
        aircraftPos,
        escape.exitPoint,
        destination,
      ];
      let escapeEval = evaluateCandidatePath({
        id: "escape_cell",
        kind: "escape",
        title: `Exit ${targetLabel} by Shortest Relative-Track Path`,
        rawWaypoints,
        aircraft,
        flownDistanceNm,
        defaultHeadwindKt: headwindKt,
        activeEventSnapshots,
        targetLabel,
        extraMinutes: cumulativeExtraMinutes,
        escapeEventId: intersectingEvent.id,
        escapeLegSegmentCount: 4,
        protectedEventId: intersectingEvent.id,
        extraMeta: {
          escape_event_id: intersectingEvent.id,
          escape_leg_segment_count: 4,
          escape_exit_minutes: escape.exitMinutes,
          relative_exit_speed_kt: escape.relativeExitSpeedKt,
        },
      });

      const routeDistance = escapeEval.route_waypoints.reduce(
        (total, point, index, points) =>
          index === 0
            ? total
            : total + distanceNmBetween(points[index - 1], point),
        0
      );
      const extraDistanceNm = Math.max(
        0,
        Number((routeDistance - directRemainingNm).toFixed(1))
      );
      const extraMinutes = Math.max(
        0,
        Math.ceil(
          (extraDistanceNm / Math.max(escapeEval.avg_groundspeed_kt, 15)) * 60
        )
      );
      escapeEval = evaluateCandidatePath({
        id: "escape_cell",
        kind: "escape",
        title: `Exit ${targetLabel} by Shortest Relative-Track Path`,
        rawWaypoints,
        aircraft,
        flownDistanceNm,
        defaultHeadwindKt: headwindKt,
        activeEventSnapshots,
        targetLabel,
        extraMinutes: cumulativeExtraMinutes,
        escapeEventId: intersectingEvent.id,
        escapeLegSegmentCount: 4,
        protectedEventId: intersectingEvent.id,
        extraMeta: {
          escape_event_id: intersectingEvent.id,
          escape_leg_segment_count: 4,
          escape_exit_minutes: escape.exitMinutes,
          relative_exit_speed_kt: escape.relativeExitSpeedKt,
        },
      });
      options.push({
        ...escapeEval,
        extra_distance_nm: extraDistanceNm,
        extra_minutes: extraMinutes,
        detail: `Estimated relative exit in ${escape.exitMinutes} min at ~${escape.relativeExitSpeedKt} kt separation rate; route adds ~${extraDistanceNm} NM. This is a simplified moving-cell estimate, not a safety guarantee.`,
      });
    }

    for (const side of ["left", "right"]) {
      const rawWaypoints = buildSkirtWaypoints({
        aircraftPos,
        destination,
        center: hazardCenter,
        headingDeg: skirtHeadingDeg,
        radiusNm: hazardRadiusNm,
        side,
        startsInside: startsInsideTargetEvent,
      });
      const hazardCheckSegmentCount =
        Math.max(0, rawWaypoints.length - (destination ? 2 : 1)) * 4;

      const sideLabel = side === "left" ? "Left (Port)" : "Right (Starboard)";
      const skirtTitle = forecastOnly
        ? `Pre-emptive Skirt ${sideLabel} Around ${targetLabel}`
        : startsInsideTargetEvent
        ? `Exit and Skirt ${sideLabel} Around ${targetLabel}`
        : `Skirt ${sideLabel} Around ${targetLabel}`;
      const skirtEscapeMeta = startsInsideTargetEvent
        ? {
            escape_event_id: intersectingEvent.id,
            escape_leg_segment_count: 4,
          }
        : {};
      let baseEval = evaluateCandidatePath({
        id: `skirt_${side}`,
        kind: "skirt",
        title: skirtTitle,
        rawWaypoints,
        aircraft,
        flownDistanceNm,
        defaultHeadwindKt: headwindKt,
        activeEventSnapshots,
        targetLabel,
        extraMinutes: cumulativeExtraMinutes,
        escapeEventId: skirtEscapeMeta.escape_event_id,
        escapeLegSegmentCount: skirtEscapeMeta.escape_leg_segment_count || 0,
        hazardCheckSegmentCount,
        protectedEventId: targetEvent?.id || null,
      });

      let totalLeg = 0;
      for (let i = 0; i < baseEval.route_waypoints.length - 1; i++) {
        totalLeg += distanceNmBetween(
          baseEval.route_waypoints[i],
          baseEval.route_waypoints[i + 1]
        );
      }
      const extraDistanceNm = Math.max(
        0.5,
        Math.round((totalLeg - directRemainingNm) * 10) / 10
      );
      const extraMinutes = Math.max(
        1,
        Math.round((extraDistanceNm / Math.max(baseEval.avg_groundspeed_kt, 15)) * 60)
      );
      baseEval = evaluateCandidatePath({
        id: `skirt_${side}`,
        kind: "skirt",
        title: skirtTitle,
        rawWaypoints,
        aircraft,
        flownDistanceNm,
        defaultHeadwindKt: headwindKt,
        activeEventSnapshots,
        targetLabel,
        extraMinutes: cumulativeExtraMinutes,
        extraMeta: {
          hazard_check_segment_count: hazardCheckSegmentCount,
          target_event_id: targetEvent?.id || null,
          proactive_skirt_candidate: forecastOnly,
          forecast_event_id: forecastOnly ? proactiveHazard.event.id : null,
          forecast_first_exposure_minute: forecastOnly
            ? proactiveHazard.firstExposureMinute
            : null,
          direct_forecast_peak_hazard_index:
            directRouteForecast.forecast_peak_hazard_index,
          direct_forecast_hazard_index:
            directRouteForecast.forecast_hazard_index,
          ...skirtEscapeMeta,
        },
        escapeEventId: skirtEscapeMeta.escape_event_id,
        escapeLegSegmentCount: skirtEscapeMeta.escape_leg_segment_count || 0,
        hazardCheckSegmentCount,
        protectedEventId: targetEvent?.id || null,
      });

      const riskReductionPoints =
        directRouteForecast.forecast_peak_hazard_index -
        baseEval.forecast_peak_hazard_index;
      const residualExposureAllowed =
        forecastOnly &&
        riskReductionPoints >= 20 &&
        baseEval.forecast_hazard_index <=
          directRouteForecast.forecast_hazard_index;
      if (residualExposureAllowed) {
        baseEval.feasible =
          baseEval.resulting_battery_pct >= aircraft.min_reserve_pct;
        baseEval.intersected_event_ids = Array.from(
          new Set([
            ...(Array.isArray(baseEval.intersected_event_ids)
              ? baseEval.intersected_event_ids
              : []),
            targetEvent?.id ||
              (forecastOnly ? proactiveHazard.event.id : null),
          ].filter(Boolean))
        );
      }
      baseEval.residual_exposure_allowed = residualExposureAllowed;
      baseEval.risk_reduction_points = riskReductionPoints;

      options.push({
        ...baseEval,
        extra_distance_nm: extraDistanceNm,
        extra_minutes: extraMinutes,
        detail: `${sideLabel} arc adds ~${extraDistanceNm} NM (+${extraMinutes} min @ ${baseEval.avg_groundspeed_kt} kt avg GS, rel ${baseEval.avg_relative_speed_kt} kt), leaving ${baseEval.resulting_battery_pct}% battery${
          residualExposureAllowed
            ? ` · Residual modeled exposure: ${baseEval.intersected_event_ids.join(", ")}. ${
                baseEval.intersected_event_details
                .map(
                  (event) =>
                    `${event.event_id} at ~${event.eta_minutes} min, ${event.distance_nm} NM from center (${event.radius_nm} NM radius, ${Math.round(
                      event.radial_factor * 100
                    )}% modeled strength)`
                )
                .join("; ")}. The 10-min peak falls by ${riskReductionPoints} points (${directRouteForecast.forecast_peak_hazard_index} to ${baseEval.forecast_peak_hazard_index}/100) with no increase in average exposure.`
            : baseEval.intersects_other_hazard
            ? ` · WARNING: modeled event crossing: ${baseEval.intersected_event_details
                .map(
                  (event) =>
                    `${event.event_id} at ~${event.eta_minutes} min, ${event.distance_nm} NM from center (${event.radius_nm} NM radius, ${Math.round(
                      event.radial_factor * 100
                    )}% modeled strength)`
                )
                .join("; ")}`
            : ""
        }.${
          forecastOnly
            ? ` Forecast: planned-route peak exposure ${directRouteForecast.forecast_peak_hazard_index}/100; this skirt peaks at ${baseEval.forecast_peak_hazard_index}/100, with first exposure expected in ${proactiveHazard.firstExposureMinute} min.`
            : ""
        }`,
      });
    }

    // Offer a clear gap or a lower-intensity overlap corridor between epicenter cells.
    const activeStorms = activeEventSnapshots.filter((s) => s.active);
    if (activeStorms.length >= 2) {
      let bestPair = null;
      for (let i = 0; i < activeStorms.length; i++) {
        for (let j = i + 1; j < activeStorms.length; j++) {
          const a = activeStorms[i];
          const b = activeStorms[j];
          const centerDist = distanceNmBetween(a.position, b.position);
          const gapNm = centerDist - (a.radiusNm + b.radiusNm);
          const midpoint = {
            lat: Number(((a.position.lat + b.position.lat) / 2).toFixed(5)),
            lon: Number(((a.position.lon + b.position.lon) / 2).toFixed(5)),
          };
          const midpointFactors = [
            sampleEventWeatherAtPoint(a, midpoint).radialFactor,
            sampleEventWeatherAtPoint(b, midpoint).radialFactor,
          ];
          const maxMidpointFactor = Math.max(...midpointFactors);
          const isModeledCorridor =
            a.strengthProfile === "epicenter" &&
            b.strengthProfile === "epicenter" &&
            maxMidpointFactor <= 0.6;
          if (
            (gapNm >= 4 || isModeledCorridor) &&
            (!bestPair ||
              (gapNm >= 4 && bestPair.gapNm < 4) ||
              (gapNm >= 4 &&
                bestPair.gapNm >= 4 &&
                gapNm > bestPair.gapNm) ||
              (gapNm < 4 &&
                bestPair.gapNm < 4 &&
                maxMidpointFactor < bestPair.maxMidpointFactor))
          ) {
            bestPair = { a, b, gapNm, midpoint, maxMidpointFactor };
          }
        }
      }

      if (bestPair) {
        const midGap = bestPair.midpoint;
        const escapePairIncludesPrimary =
          escape &&
          (bestPair.a.id === intersectingEvent?.id ||
            bestPair.b.id === intersectingEvent?.id);
        const escapeEventId = escapePairIncludesPrimary
          ? intersectingEvent.id
          : null;
        const baseCorridorTitle =
          bestPair.gapNm >= 4
            ? `Thread Through Clear Gap Between ${bestPair.a.id} & ${bestPair.b.id} (${bestPair.gapNm.toFixed(1)} NM gap)`
            : `Thread Through Lower-Intensity Corridor Between ${bestPair.a.id} & ${bestPair.b.id}`;
        const routeVariants = [];
        if (bestPair.gapNm >= 4 || !destination) {
          routeVariants.push({
            side: "direct",
            waypoints: [aircraftPos, midGap, ...(destination ? [destination] : [])],
          });
        } else {
          const downstreamEvent =
            distanceNmBetween(bestPair.a.position, destination) <
            distanceNmBetween(bestPair.b.position, destination)
              ? bestPair.a
              : bestPair.b;
          const upstreamEvent =
            downstreamEvent.id === bestPair.a.id ? bestPair.b : bestPair.a;
          const pairBearing = bearingDegBetween(
            upstreamEvent.position,
            downstreamEvent.position
          );
          const destinationBearing = bearingDegBetween(
            downstreamEvent.position,
            destination
          );
          for (const sideOfPair of [-1, 1]) {
            const entryBearing = (pairBearing + sideOfPair * 90 + 360) % 360;
            const arcDegrees =
              ((destinationBearing - entryBearing + 540) % 360) - 180;
            const arcSegments = Math.max(1, Math.ceil(Math.abs(arcDegrees) / 30));
            const arcPoints = [
              destinationPoint(
                downstreamEvent.position,
                entryBearing,
                downstreamEvent.radiusNm + 1
              ),
            ];
            for (let segment = 1; segment <= arcSegments; segment += 1) {
              const bearing =
                entryBearing + (arcDegrees * segment) / arcSegments;
              arcPoints.push(
                destinationPoint(
                  downstreamEvent.position,
                  bearing,
                  downstreamEvent.radiusNm + 1
                )
              );
            }
            routeVariants.push({
              side: sideOfPair > 0 ? "right-flank" : "left-flank",
              waypoints: [aircraftPos, midGap, ...arcPoints, destination],
            });
          }
        }

        const candidateGapOptions = routeVariants.map((variant) => {
          const corridorTitle =
            variant.side === "direct"
              ? baseCorridorTitle
              : `${baseCorridorTitle} · ${variant.side}`;
          const evaluationArgs = {
            id: "thread_gap",
            kind: "skirt",
            title: corridorTitle,
            rawWaypoints: variant.waypoints,
            aircraft,
            flownDistanceNm,
            defaultHeadwindKt: headwindKt,
            activeEventSnapshots,
            targetLabel: `${bestPair.a.id}/${bestPair.b.id} gap`,
            escapeEventId,
            escapeLegSegmentCount: escapeEventId ? 4 : 0,
            extraMeta: {
              escape_event_id: escapeEventId,
              escape_leg_segment_count: escapeEventId ? 4 : 0,
            },
          };
          const firstEvaluation = evaluateCandidatePath({
            ...evaluationArgs,
            extraMinutes: cumulativeExtraMinutes,
          });
          const totalDistanceNm = firstEvaluation.route_waypoints.reduce(
            (total, point, index, points) =>
              index === 0
                ? total
                : total + distanceNmBetween(points[index - 1], point),
            0
          );
          const extraDistanceNm = Math.max(
            0.2,
            Number((totalDistanceNm - directRemainingNm).toFixed(1))
          );
          const extraMinutes = Math.max(
            1,
            Math.round(
              (extraDistanceNm /
                Math.max(firstEvaluation.avg_groundspeed_kt, 15)) *
                60
            )
          );
          const finalEvaluation = evaluateCandidatePath({
            ...evaluationArgs,
            extraMinutes: cumulativeExtraMinutes,
          });
          return {
            ...finalEvaluation,
            extraDistanceNm,
            extraMinutes,
            side: variant.side,
          };
        });
        candidateGapOptions.sort(
          (a, b) =>
            Number(b.feasible) - Number(a.feasible) ||
            Number(a.intersects_other_hazard) -
              Number(b.intersects_other_hazard) ||
            a.forecast_hazard_index - b.forecast_hazard_index ||
            a.extraDistanceNm - b.extraDistanceNm
        );
        const gapEval = candidateGapOptions[0];

        options.push({
          ...gapEval,
          extra_distance_nm: gapEval.extraDistanceNm,
          extra_minutes: gapEval.extraMinutes,
          detail: `${
            bestPair.gapNm >= 4
              ? `Gap clearance ${bestPair.gapNm.toFixed(1)} NM`
              : `Modeled corridor intensity ≤${bestPair.maxMidpointFactor.toFixed(2)} at midpoint`
          }; ${gapEval.side === "direct" ? "direct gap route" : `${gapEval.side} arc around downstream event`}, adds ~${gapEval.extraDistanceNm} NM (+${gapEval.extraMinutes} min @ ${gapEval.avg_groundspeed_kt} kt avg GS), est. ${gapEval.resulting_battery_pct}% battery${
            gapEval.intersects_other_hazard ? " · clips hazard edge" : ""
          }. Lower modeled intensity is not a real-world safety assessment.`,
        });
      }
    }

    if (destination && activeEventSnapshots.length > 0) {
      const preemptiveRoute = findPreemptiveRoute({
        start: aircraftPos,
        destination,
        activeEventSnapshots,
        clearanceNm: 2.5,
        cruiseSpeedKt: effectiveGroundspeed,
      });
      if (preemptiveRoute && preemptiveRoute.waypoints.length > 2) {
        const preemptiveEvaluation = evaluateCandidatePath({
          id: "preemptive_route",
          kind: "skirt",
          title: "Preemptive Route Around Storm Cells",
          rawWaypoints: preemptiveRoute.waypoints,
          aircraft,
          flownDistanceNm,
          defaultHeadwindKt: headwindKt,
          activeEventSnapshots,
          targetLabel: "storm cells",
          escapeEventIds: preemptiveRoute.escapeEventIds,
          escapeLegSegmentCount: 1,
          extraMinutes: cumulativeExtraMinutes,
          extraMeta: {
            preemptive_route: true,
            escape_event_ids: preemptiveRoute.escapeEventIds,
            escape_leg_segment_count: 1,
          },
        });
        const extraDistanceNm = Math.max(
          0,
          Number(
            (preemptiveRoute.distanceNm - directRemainingNm).toFixed(1)
          )
        );
        const extraMinutes = Math.max(
          0,
          Math.ceil(
            (extraDistanceNm /
              Math.max(preemptiveEvaluation.avg_groundspeed_kt, 15)) *
              60
          )
        );
        options.push({
          ...preemptiveEvaluation,
          extra_distance_nm: extraDistanceNm,
          extra_minutes: extraMinutes,
          detail: `Pathfinds around modeled storm cells while favoring progress toward the destination; adds ~${extraDistanceNm} NM (+${extraMinutes} min). This simplified route is not real-world flight guidance.`,
        });
      }
    }
  } else {
    const skirtRadiusNm = hazardRadiusNm + 2.5;
    const skirtExtraNm =
      Math.round(((Math.PI * skirtRadiusNm) / 2 - skirtRadiusNm * 0.4) * 10) / 10;
    const skirtExtraMin = Math.max(
      1,
      Math.round((skirtExtraNm / effectiveGroundspeed) * 60)
    );
    const skirtBattery = calcArrivalBatteryPct({
      aircraft,
      distanceNm: safeNum(routeDistanceNm, 35) + skirtExtraNm,
      headwindKt,
      extraMinutes: cumulativeExtraMinutes,
    });
    const feasible = skirtBattery.arrivalBatteryPct >= aircraft.min_reserve_pct;
    options.push({
      id: "skirt_storm",
      kind: "skirt",
      title: `Skirt Around ${targetLabel}`,
      feasible,
      extra_distance_nm: skirtExtraNm,
      extra_minutes: skirtExtraMin,
      resulting_battery_pct: skirtBattery.arrivalBatteryPct,
      route_waypoints: null,
      detail: `Skirting ~${skirtExtraNm} NM (+${skirtExtraMin} min) leaves ${skirtBattery.arrivalBatteryPct}% arrival battery (${
        feasible ? "sufficient" : "insufficient"
      } for ${aircraft.min_reserve_pct}% reserve).`,
    });
  }

  // Keep the nearest modeled airport distinct from the ordinary alternate choices.
  if (aircraftPos) {
    const rankedAlternates = Object.values(FLORIDA_STATIONS)
      .filter((station) => station.code !== destination?.code)
      .map((st) => ({
        ...st,
        distNm: distanceNmBetween(aircraftPos, st),
      }))
      .sort((a, b) => a.distNm - b.distNm);

    const nearestAirport = rankedAlternates[0];
    if (nearestAirport && batteryEstimateAvailable) {
      const escape = intersectingEvent
        ? findCellEscape({
            aircraftPos,
            event: intersectingEvent,
            aircraft,
            destination: nearestAirport,
            flightHeadingDeg,
          })
        : null;
      const divertWaypoints = escape
        ? [aircraftPos, escape.exitPoint, nearestAirport]
        : [aircraftPos, nearestAirport];
      const escapeMeta = escape
        ? {
            escape_event_id: intersectingEvent.id,
            escape_leg_segment_count: 4,
            escape_exit_minutes: escape.exitMinutes,
            relative_exit_speed_kt: escape.relativeExitSpeedKt,
          }
        : {};
      const nearestArgs = {
        id: "nearest_airport_override",
        kind: "divert",
        title: `Divert to Nearest Modeled Airport (${nearestAirport.code})`,
        rawWaypoints: divertWaypoints,
        aircraft,
        flownDistanceNm,
        defaultHeadwindKt: headwindKt,
        activeEventSnapshots,
        targetLabel: nearestAirport.code,
        escapeEventId: escape ? intersectingEvent.id : null,
        escapeLegSegmentCount: escape ? 4 : 0,
        extraMeta: {
          divert_leg_nm: Math.round(nearestAirport.distNm * 10) / 10,
          divert_airport_code: nearestAirport.code,
          divert_airport_name: nearestAirport.name,
          ...escapeMeta,
        },
      };
      const initialEvaluation = evaluateCandidatePath({
        ...nearestArgs,
        extraMinutes: cumulativeExtraMinutes,
      });
      const routeDistanceNm = initialEvaluation.route_waypoints.reduce(
        (total, point, index, points) =>
          index === 0
            ? total
            : total + distanceNmBetween(points[index - 1], point),
        0
      );
      const divertGroundspeed = Math.max(
        initialEvaluation.avg_groundspeed_kt,
        15
      );
      const routeMinutes = Math.ceil(
        (routeDistanceNm / divertGroundspeed) * 60
      );
      const exitAndOnwardMinutes = escape
        ? escape.exitMinutes +
          Math.ceil(
            (distanceNmBetween(escape.exitPoint, nearestAirport) /
              divertGroundspeed) *
              60
          )
        : 0;
      const divertMinutes = Math.max(
        1,
        routeMinutes,
        exitAndOnwardMinutes
      );
      const plannedRemainingMinutes =
        (directRemainingNm / Math.max(effectiveGroundspeed, 15)) * 60;
      const extraMinutes = Math.max(
        0,
        Math.ceil(divertMinutes - plannedRemainingMinutes)
      );
      const divertEval = evaluateCandidatePath({
        ...nearestArgs,
        extraMinutes: cumulativeExtraMinutes,
        extraMeta: {
          ...nearestArgs.extraMeta,
          divert_leg_nm: Number(routeDistanceNm.toFixed(1)),
          divert_leg_minutes: divertMinutes,
          remaining_flight_minutes: divertMinutes,
          nearest_airport_override: true,
        },
      });
      const altWx = liveMetarsByStation?.[nearestAirport.code]?.weather;
      const altWxNote = altWx
        ? ` Live ${nearestAirport.code}: ${altWx.wspd}G${altWx.wgst}kt, ${altWx.visib}SM.`
        : ` Weather at ${nearestAirport.code} is unknown.`;
      options.push({
        ...divertEval,
        extra_minutes: extraMinutes,
        detail: `Nearest modeled airport ${nearestAirport.code} is ${routeDistanceNm.toFixed(
          1
        )} NM by this route (~${divertMinutes} min total${
          escape ? `, estimated cell exit in ${escape.exitMinutes} min` : ""
        }; +${extraMinutes} min vs. the planned remaining leg).${altWxNote} Airport/runway suitability, NOTAMs, and services are not modeled.`,
      });
    }

    for (const alt of rankedAlternates.slice(1, 3)) {
      let divertEval = evaluateCandidatePath({
        id: `divert_${alt.code}`,
        kind: "divert",
        title: `Divert to ${alt.code}`,
        rawWaypoints: [aircraftPos, { lat: alt.lat, lon: alt.lon }],
        aircraft,
        flownDistanceNm,
        defaultHeadwindKt: headwindKt,
        activeEventSnapshots,
        targetLabel: alt.code,
        extraMinutes: cumulativeExtraMinutes,
        extraMeta: {
          divert_leg_nm: Math.round(alt.distNm * 10) / 10,
        },
      });

      const divertMinutes = Math.max(
        1,
        Math.ceil((alt.distNm / Math.max(divertEval.avg_groundspeed_kt, 15)) * 60)
      );
      const plannedRemainingMinutes =
        (directRemainingNm / Math.max(effectiveGroundspeed, 15)) * 60;
      const extraMinutes = Math.max(
        0,
        Math.ceil(divertMinutes - plannedRemainingMinutes)
      );
      divertEval = evaluateCandidatePath({
        id: `divert_${alt.code}`,
        kind: "divert",
        title: `Divert to ${alt.code}`,
        rawWaypoints: [aircraftPos, { lat: alt.lat, lon: alt.lon }],
        aircraft,
        flownDistanceNm,
        defaultHeadwindKt: headwindKt,
        activeEventSnapshots,
        targetLabel: alt.code,
        extraMinutes: cumulativeExtraMinutes,
        extraMeta: {
          divert_leg_nm: Math.round(alt.distNm * 10) / 10,
          divert_leg_minutes: divertMinutes,
          remaining_flight_minutes: divertMinutes,
          divert_airport_code: alt.code,
          divert_airport_name: alt.name,
        },
      });

      const altWx = liveMetarsByStation?.[alt.code]?.weather;
      const altWxNote = altWx
        ? ` · Live ${alt.code}: ${altWx.wspd}G${altWx.wgst}kt, ${altWx.visib}SM`
        : "";

      options.push({
        ...divertEval,
        extra_minutes: extraMinutes,
        detail: `${alt.name} is ~${
          Math.round(alt.distNm * 10) / 10
        } NM away (~${divertMinutes} min total; +${extraMinutes} min vs. planned); arrival battery est. ${divertEval.resulting_battery_pct}% (${
          divertEval.feasible ? "feasible" : "reserve/storm risk"
        })${altWxNote}.`,
      });
    }
  }

  const holdExtraMinutes = Math.max(
    1,
    safeNum(stepMinutes, DEFAULT_SIM_STEP_MINUTES)
  );
  const isAirborne = traveledDistanceNm > 0;
  const clearanceWaitMinutes = Math.min(
    90,
    Math.max(
      0,
      ...activeEventSnapshots
        .filter((event) =>
          event.active ||
          (event.minutesUntilStart !== undefined &&
            event.minutesUntilStart <= 90)
        )
        .map((event) =>
          Math.ceil(
            safeNum(event.minutesUntilStart, 0) +
            safeNum(event.remainingMinutes, 0)
          )
        )
    )
  );
  const maxAirborneHoldMinutes = 10;
  const activeThreat =
    activeEventSnapshots.find(
      (event) =>
        event.active &&
        aircraftPos &&
        event.appliesAtAltitude !== false &&
        distanceNmBetween(aircraftPos, event.position) <=
          event.radiusNm + 0.5
    ) ||
    activeEventSnapshots.find(
      (event) => event.active && event.appliesAtAltitude !== false
    ) ||
    null;
  const holdEscape =
    isAirborne && activeThreat
      ? findCellEscape({
          aircraftPos,
          event: activeThreat,
          aircraft,
          destination,
          flightHeadingDeg,
        })
      : null;
  const escapeMinutes =
    isAirborne ? Math.min(maxAirborneHoldMinutes, holdEscape?.exitMinutes || 0) : 0;
  const holdFix =
    holdEscape && activeThreat
      ? destinationPoint(
          activeThreat.position,
          bearingDegBetween(activeThreat.position, holdEscape.exitPoint),
          Math.max(
            activeThreat.radiusNm + 3,
            distanceNmBetween(activeThreat.position, holdEscape.exitPoint) + 1.5
          )
        )
      : aircraftPos;
  const reassessMinutes =
    Math.min(
      maxAirborneHoldMinutes,
      Math.max(
        holdExtraMinutes,
        escapeMinutes +
          Math.min(
            5,
            Math.max(0, clearanceWaitMinutes)
          )
      )
    );
  const holdPath =
    aircraftPos && holdFix
      ? [
          aircraftPos,
          holdFix,
          ...[0, 45, 90, 135, 180, 225, 270, 315, 360].map(
            (bearing) =>
              destinationPoint(
                holdFix,
                bearing,
                1.25
              )
          ),
        ]
      : null;
  const holdBatteryPct = batteryEstimateAvailable
    ? calcArrivalBatteryPct({
        aircraft,
        distanceNm: traveledDistanceNm + directRemainingNm,
        headwindKt,
        extraMinutes:
          cumulativeExtraMinutes +
          (isAirborne ? reassessMinutes : 0),
      }).arrivalBatteryPct
    : null;
  const groundHoldBatteryPct = batteryEstimateAvailable
    ? directArrivalBatteryPct
    : null;

  if (isAirborne && aircraftPos && origin) {
    const returnEval = evaluateCandidatePath({
      id: "return_to_origin",
      kind: "return",
      title: "Return to Origin",
      rawWaypoints: [
        aircraftPos,
        { lat: origin.lat, lon: origin.lon },
      ],
      aircraft,
      flownDistanceNm: traveledDistanceNm,
      defaultHeadwindKt: headwindKt,
      activeEventSnapshots,
      targetLabel: origin.name || origin.code || "Origin",
      extraMinutes: cumulativeExtraMinutes,
      extraMeta: {
        return_leg_nm: Math.round(
          distanceNmBetween(aircraftPos, origin) * 10
        ) / 10,
      },
    });
    const returnRouteDistanceNm = returnEval.route_waypoints.reduce(
      (totalDistance, point, index, points) =>
        index === 0
          ? totalDistance
          : totalDistance + distanceNmBetween(points[index - 1], point),
      0
    );
    const returnDurationMinutes = Math.max(
      1,
      Math.ceil(
        (returnRouteDistanceNm / Math.max(returnEval.avg_groundspeed_kt, 15) * 60) /
          holdExtraMinutes
      ) * holdExtraMinutes
    );

    options.push({
      ...returnEval,
      feasible: batteryEstimateAvailable && returnEval.feasible,
      title: "Return to Origin",
      extra_minutes: 0,
      remaining_flight_minutes: returnDurationMinutes,
      resulting_battery_pct: batteryEstimateAvailable
        ? returnEval.resulting_battery_pct
        : null,
      detail: batteryEstimateAvailable
        ? `Return to departure via a ${returnRouteDistanceNm.toFixed(1)} NM route (~${returnDurationMinutes} min); projected battery ${returnEval.resulting_battery_pct}% (reserve ${aircraft.min_reserve_pct}%).${
            returnEval.intersects_other_hazard ? " Route intersects an active hazard." : ""
          }`
        : "Return-route battery feasibility is unknown with the available weather/telemetry.",
    });
  }

  options.push({
    id: isAirborne ? "airborne_hold" : "ground_hold",
    kind: isAirborne ? "hold" : "ground_hold",
    title: isAirborne
      ? `Exit Threat and Reassess (${reassessMinutes} min max)`
      : `Hold on Ground (${holdExtraMinutes} min)`,
    feasible: isAirborne
      ? batteryEstimateAvailable &&
        holdBatteryPct >= aircraft.min_reserve_pct
      : true,
    extra_minutes: isAirborne ? reassessMinutes : holdExtraMinutes,
    hold_exit_minutes: escapeMinutes,
    hold_loiter_minutes:
      isAirborne ? Math.max(0, reassessMinutes - escapeMinutes) : 0,
    max_airborne_hold_minutes: maxAirborneHoldMinutes,
    holding_until_weather_clear:
      clearanceWaitMinutes > 0 &&
      reassessMinutes >= Math.min(clearanceWaitMinutes, maxAirborneHoldMinutes),
    clearance_wait_minutes: clearanceWaitMinutes,
    estimated_lap_count:
      isAirborne
        ? Math.max(1, Math.ceil((reassessMinutes - escapeMinutes) / 5))
        : 0,
    resulting_battery_pct: isAirborne ? holdBatteryPct : groundHoldBatteryPct,
    route_waypoints: holdPath,
    detail: isAirborne
      ? batteryEstimateAvailable
        ? `Fly the shortest modeled path away from the threat${
            escapeMinutes > 0 ? ` (~${escapeMinutes} min)` : ""
          }, enter a 1.25 NM holding circuit, and reassess by ${reassessMinutes} min. Airborne holding is capped at ${maxAirborneHoldMinutes} min; projected arrival battery is ${holdBatteryPct}% (reserve ${aircraft.min_reserve_pct}%).`
        : "Exit the threat toward a bounded holding circuit and reassess; battery reserve cannot be verified with the available telemetry."
      : `Wait on the ground for ${holdExtraMinutes} min, then reassess before departure. Ground holding does not consume airborne battery.`,
  });

  // Explicit risky option so pilots/testers can experience "bad" choices
  if (aircraftPos && destination && !forecastOnly) {
    options.push({
      id: "push_through",
      kind: "risky_direct",
      title: "Push Through Direct Track (Risky)",
      feasible: false,
      resulting_battery_pct: arrivalBatteryPct,
      route_waypoints: [aircraftPos, destination],
      detail: `Maintains direct track through hazard (${arrivalBatteryPct}% est. battery). High exposure to gusts, crosswind, or convection.`,
    });
  }

  for (const option of options) {
    option.expected_average_risk =
      Number.isFinite(option.expected_average_risk)
        ? option.expected_average_risk
        : safeNum(option.forecast_hazard_index, directRouteForecast.forecast_hazard_index);
    option.expected_peak_risk =
      Number.isFinite(option.expected_peak_risk)
        ? option.expected_peak_risk
        : safeNum(option.forecast_peak_hazard_index, directRouteForecast.forecast_peak_hazard_index);
    option.risk_margin_below_threshold = Math.max(
      0,
      Number(actionThreshold - option.expected_peak_risk)
    );
    option.route_economy = routeEconomyScore({
      peakExposure: safeNum(
        option.forecast_peak_hazard_index,
        directRouteForecast.forecast_peak_hazard_index
      ),
      averageExposure: safeNum(
        option.forecast_hazard_index,
        directRouteForecast.forecast_hazard_index
      ),
      baselineBatteryPct: directArrivalBatteryPct,
      candidateBatteryPct: option.resulting_battery_pct,
      extraMinutes: option.extra_minutes,
      residualExposure: option.residual_exposure_allowed,
    });
  }

  let optimal = null;
  const safeSkirts = options
    .filter((o) =>
      (o.kind === "skirt" || o.kind === "low_risk_corridor") &&
      o.feasible
    )
    .sort(
      (a, b) => a.route_economy.score - b.route_economy.score
    );
  const safeDiverts = options
    .filter((o) => o.kind === "divert" && o.feasible)
    .sort((a, b) => (a.divert_leg_nm ?? 999) - (b.divert_leg_nm ?? 999));
  const safeProactiveSkirts = options
    .filter(
      (option) =>
        option.proactive_skirt_candidate &&
        option.feasible &&
        option.forecast_peak_hazard_index <=
          directRouteForecast.forecast_peak_hazard_index -
            PREEMPTIVE_SKIRT_MIN_REDUCTION
    )
    .sort(
      (a, b) => a.route_economy.score - b.route_economy.score
    );

  if (forecastOnly) {
    if (safeProactiveSkirts.length === 0) {
      return {
        options: [],
        optimal_decision: null,
        preemptive_skirt_available: false,
        preemptive_event_ids: [],
        forecast_hazard_index: directRouteForecast.forecast_hazard_index,
        forecast_peak_hazard_index:
          directRouteForecast.forecast_peak_hazard_index,
        forecast_lookahead_minutes:
          directRouteForecast.forecast_lookahead_minutes,
      };
    }

    const continueOption = options.find(
      (option) => option.id === "continue_current_route"
    );
    const promptOptions = [
      ...(continueOption ? [continueOption] : []),
      ...safeProactiveSkirts,
    ];
    const optimal = safeProactiveSkirts[0];
    return {
      options: promptOptions,
      optimal_decision: {
        id: optimal.id,
        title: optimal.title,
        kind: optimal.kind,
        reason: optimal.detail,
      },
      preemptive_skirt_available: true,
      preemptive_event_ids: [proactiveHazard.event.id],
      forecast_hazard_index: directRouteForecast.forecast_hazard_index,
      forecast_peak_hazard_index:
        directRouteForecast.forecast_peak_hazard_index,
      forecast_lookahead_minutes:
        directRouteForecast.forecast_lookahead_minutes,
      forecast_first_exposure_minute:
        proactiveHazard.firstExposureMinute,
    };
  }

  if (score < actionThreshold && options[0]?.kind === "monitor") {
    optimal = options[0];
  } else if (score <= 80 && safeSkirts.length > 0) {
    optimal = safeSkirts[0];
  } else if (safeDiverts.length > 0) {
    optimal = safeDiverts[0];
  } else if (safeSkirts.length > 0) {
    optimal = safeSkirts[0];
  } else {
    optimal =
      options.find((o) => o.kind === "hold" && o.feasible) ||
      options.find((o) => o.feasible) ||
      null;
  }

  return {
    options,
    optimal_decision: optimal
      ? {
          id: optimal.id,
          title: optimal.title,
          kind: optimal.kind,
          reason: optimal.detail,
        }
      : null,
    preemptive_skirt_available: false,
    preemptive_event_ids: [],
    forecast_hazard_index: directRouteForecast.forecast_hazard_index,
    forecast_peak_hazard_index:
      directRouteForecast.forecast_peak_hazard_index,
    forecast_lookahead_minutes:
      directRouteForecast.forecast_lookahead_minutes,
  };
}

export function classifyRiskScore(score) {
  const normalizedScore = Math.min(
    100,
    Math.max(0, Math.round(safeNum(score, 0)))
  );
  if (normalizedScore <= 30) {
    return {
      score: normalizedScore,
      status: "GO",
      action: "Nominal corridor conditions. Proceed as planned.",
    };
  }
  if (normalizedScore <= 60) {
    return {
      score: normalizedScore,
      status: "CAUTION",
      action:
        "Monitor gusts/battery burn; verify reserve margin or consider early skirt.",
    };
  }
  if (normalizedScore <= 80) {
    return {
      score: normalizedScore,
      status: "REROUTE / DIVERT",
      action:
        "Corridor limits exceeded. Evaluate storm skirt battery margin or divert to alternate.",
    };
  }
  return {
    score: normalizedScore,
    status: "NO-GO / HOLD",
    action:
      "Severe hazard. Hold or abort/reroute with human pilot/dispatcher approval.",
  };
}

export function deriveWholeFlightWorstCase(timeline = [], fallback = null) {
  let worstCase = fallback
    ? {
        ...fallback,
        risk: { ...fallback.risk },
      }
    : null;

  for (const stepRecord of timeline) {
    const currentRisk = stepRecord?.risk || {};
    const currentScore = Number(currentRisk.score) || 0;
    const lookaheadPeak = Number(currentRisk.forecast_peak_hazard_index) || 0;
    const candidateScore = Math.max(0, currentScore, lookaheadPeak);
    const existingScore = Math.max(
      0,
      Number(worstCase?.risk?.score) || 0
    );
    if (!worstCase || candidateScore > existingScore) {
      const classification = classifyRiskScore(candidateScore);
      worstCase = {
        ...stepRecord,
        risk: {
          ...currentRisk,
          score: classification.score,
          status: classification.status,
          action: `${classification.action} Peak includes route lookahead hazard exposure.`,
          scope: "whole-flight",
          current_corridor_risk: currentScore,
          route_lookahead_peak_risk: lookaheadPeak,
        },
      };
    }
  }

  if (worstCase?.risk && !worstCase.risk.scope) {
    worstCase = {
      ...worstCase,
      risk: {
        ...worstCase.risk,
        scope: "whole-flight",
        current_corridor_risk: Number(worstCase.risk.score) || 0,
        route_lookahead_peak_risk:
          Number(worstCase.risk.forecast_peak_hazard_index) || 0,
      },
    };
  }
  return worstCase;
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
  activeEventSnapshots = [],
  aircraftPos = null,
  origin = null,
  destination = null,
  liveMetarsByStation = null,
  actionThreshold = DEFAULT_ACTION_THRESHOLD,
  extraMinutes = 0,
  stepMinutes = DEFAULT_SIM_STEP_MINUTES,
  dataQuality = null,
  cruiseAltitudeFt = 1500,
}) {
  const safeStep = Math.max(1, safeNum(stepMinutes, DEFAULT_SIM_STEP_MINUTES));
  const eventEntryEventIds = intersectingEvent
    ? Array.from(
        new Set([
          ...activeEventSnapshots
            .filter(
              (event) =>
                event.active &&
                aircraftPos &&
                distanceNmBetween(aircraftPos, event.position) <= event.radiusNm
            )
            .map((event) => event.id),
          intersectingEvent.id,
        ])
      ).sort()
    : [];
  if (
    dataAgeMinutes > 90 ||
    weather?.wspd === undefined ||
    weather?.wspd === null ||
    weather?.wgst === undefined ||
    weather?.wgst === null
  ) {
    const status = "HOLD (SAFE DEFAULT)";
    const qualityReasons =
      dataQuality?.reasons
        ?.filter((reason) => ["missing", "expired"].includes(reason.status))
        .slice(0, 6)
        .map((reason) =>
          `${reason.type.toUpperCase()} ${reason.stationId ? `${reason.stationId} ` : ""}${reason.status}${reason.ageMinutes !== undefined ? ` (${reason.ageMinutes} min)` : ""}`
        ) || [];
    const action =
      qualityReasons.length > 0
        ? `Weather telemetry hold: ${qualityReasons.join("; ")}. Default to Ground Hold.`
        : dataAgeMinutes > 90
          ? `Weather telemetry stale (>90 min). Default to Ground Hold.`
          : "Required wind/wind-gust telemetry is missing. Default to Ground Hold.";
    const remainingDistanceNm =
      aircraftPos && destination
        ? distanceNmBetween(aircraftPos, destination)
        : Math.max(
            0,
            safeNum(routeDistanceNm, 35) -
              safeNum(flownDistanceNm, 0)
          );
    const estimatedArrivalBattery =
      calcArrivalBatteryPct({
        aircraft,
        distanceNm: remainingDistanceNm,
        headwindKt: 0,
        extraMinutes,
      }).arrivalBatteryPct;
    const {
      options,
      optimal_decision,
      preemptive_skirt_available,
      preemptive_event_ids,
      forecast_hazard_index,
      forecast_peak_hazard_index,
      forecast_lookahead_minutes,
      forecast_first_exposure_minute,
    } = buildPilotOptions({
      score: 100,
      status,
      actionThreshold,
      stepMinutes: safeStep,
      aircraft,
      routeDistanceNm,
      flownDistanceNm,
      flightHeadingDeg,
      headwindKt: 0,
      effectiveGroundspeed: aircraft.cruise_speed_kt,
      arrivalBatteryPct: estimatedArrivalBattery,
      cumulativeExtraMinutes: extraMinutes,
      batteryEstimateAvailable: true,
      intersectingEvent,
      activeZone,
      activeEventSnapshots,
      aircraftPos,
      origin,
      destination,
      liveMetarsByStation,
    });
    return {
      score: 100,
      status,
      action,
      triggers: [
        "STALE_OR_MISSING_TELEMETRY",
        ...qualityReasons.map((reason) => `DATA_QUALITY_${reason.replace(/\s+/g, "_").toUpperCase()}`),
      ],
      metrics: {
        data_age_minutes: dataAgeMinutes,
        arrival_battery_pct: estimatedArrivalBattery,
        current_battery_pct: calcArrivalBatteryPct({
          aircraft,
          distanceNm: safeNum(flownDistanceNm, 0),
          headwindKt: 0,
          extraMinutes,
        }).arrivalBatteryPct,
        wind_kt: 0,
        gust_kt: 0,
        crosswind_kt: 0,
        headwind_kt: 0,
        vis_sm: 10,
        ceiling_ft: 10000,
      },
      pilot_options: options.map((option) => ({
        ...option,
        battery_estimated: true,
      })),
      optimal_decision,
      preemptive_skirt_available,
      preemptive_event_ids,
      forecast_hazard_index,
      forecast_peak_hazard_index,
      forecast_lookahead_minutes,
      forecast_first_exposure_minute,
      event_entry_prompt: Boolean(intersectingEvent),
      event_entry_event_ids: eventEntryEventIds,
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
  const cruiseAlt = Math.min(
    5000,
    Math.max(500, safeNum(cruiseAltitudeFt, 1500))
  );
  const altitudeExposure =
    altitudeWindExposure(cruiseAlt);
  const weatherIntensityFactor = Math.min(
    1,
    Math.max(0, safeNum(weather.intensity_factor, 1))
  );

  const angleRad =
    ((windDir - safeNum(flightHeadingDeg, 65)) * Math.PI) / 180;
  const crosswindKt =
    Math.round(Math.abs(gustSpd * Math.sin(angleRad)) * 10) / 10;
  const headwindKt = Math.round(windSpd * Math.cos(angleRad) * 10) / 10;
  const effectiveGustKt =
    Math.round(gustSpd * altitudeExposure.gustFactor * 10) / 10;
  const effectiveCrosswindKt =
    Math.round(crosswindKt * altitudeExposure.crosswindFactor * 10) / 10;

  if (effectiveGustKt >= aircraft.max_gust_kt) {
    score += 45;
    triggers.push(`GUST_EXCEEDS_LIMIT (${effectiveGustKt}kt altitude-adjusted >= ${aircraft.max_gust_kt}kt)`);
  } else if (effectiveGustKt >= aircraft.max_gust_kt * 0.8) {
    score += 20;
    triggers.push(`GUST_CAUTION (${effectiveGustKt}kt altitude-adjusted / ${aircraft.max_gust_kt}kt max)`);
  }

  if (effectiveCrosswindKt >= aircraft.max_crosswind_kt) {
    score += 35;
    triggers.push(
      `CROSSWIND_EXCEEDS_LIMIT (${effectiveCrosswindKt}kt altitude-adjusted >= ${aircraft.max_crosswind_kt}kt)`
    );
  }

  const distanceFlown =
    flownDistanceNm !== null
      ? Math.max(
          0,
          Math.min(
            safeNum(flownDistanceNm, routeDistanceNm),
            safeNum(routeDistanceNm, 35)
          )
        )
      : safeNum(routeDistanceNm, 35);

  const remainingDistance =
    aircraftPos && destination
        ? distanceNmBetween(aircraftPos, destination)
        : Math.max(0, safeNum(routeDistanceNm, 35) - distanceFlown);
  const currentBatteryPct = calcArrivalBatteryPct({
    aircraft,
    distanceNm: distanceFlown,
    headwindKt,
    extraMinutes,
  }).arrivalBatteryPct;
  const { arrivalBatteryPct, effectiveGroundspeed } = calcArrivalBatteryPct({
    aircraft,
    distanceNm: distanceFlown + remainingDistance,
    headwindKt,
    extraMinutes,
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
  if (ceilingFt <= cruiseAlt) {
    score += aircraft.ifr_certified ? 45 : 70;
    triggers.push(
      `CLOUD_BASE_PENETRATION (${ceilingFt}ft <= ${cruiseAlt}ft cruise)`
    );
  } else if (ceilingFt <= cruiseAlt + 500) {
    score += 35;
    triggers.push(
      `CLOUD_CLEARANCE_CAUTION (${ceilingFt}ft within 500ft of ${cruiseAlt}ft cruise)`
    );
  }

  if (wx.includes("TS") || wx.includes("SQ") || wx.includes("GR")) {
    const convectiveScore = Math.round(50 * weatherIntensityFactor);
    score += convectiveScore;
    triggers.push(
      `CONVECTIVE_HAZARD (${wx}, modeled intensity ${weatherIntensityFactor.toFixed(2)}x)`
    );
  }

  score = Math.min(score, 100);

  const lowAltitudeAssessment = evaluateLowAltitudeBand({
    aircraft,
    cruiseAltitudeFt: cruiseAlt,
    visibilitySm: visSm,
    ceilingFt,
    gustKt: gustSpd,
    crosswindKt,
    convective:
      wx.includes("TS") ||
      wx.includes("SQ") ||
      wx.includes("GR"),
    hazardPenalty: 0,
  });
  if (lowAltitudeAssessment.score > score) {
    score = lowAltitudeAssessment.score;
    triggers.push(
      ...lowAltitudeAssessment.triggers.map(
        (trigger) => `LOW_ALTITUDE_MODEL_${trigger}`
      )
    );
  }

  const threeDimensional = evaluate3DLookahead({
    aircraft,
    cruiseAltitudeFt,
    windKt: windSpd,
    gustKt: effectiveGustKt,
    crosswindKt: effectiveCrosswindKt,
    ceilingFt,
    visibilitySm: visSm,
    activeHazards: activeEventSnapshots,
    aircraftPosition: aircraftPos,
    groundSpeedKt: effectiveGroundspeed,
    batteryPct: arrivalBatteryPct,
    reservePct: aircraft?.min_reserve_pct,
  });
  const altitudeAdjustedPenalty =
    threeDimensional.score > 0
      ? Math.min(35, Math.round(threeDimensional.score * 0.25))
      : 0;

  const { status, action } = classifyRiskScore(score);

  const {
    options,
    optimal_decision,
    preemptive_skirt_available,
    preemptive_event_ids,
    forecast_hazard_index,
    forecast_peak_hazard_index,
    forecast_lookahead_minutes,
    forecast_first_exposure_minute,
  } = buildPilotOptions({
    score,
    status,
    actionThreshold,
    stepMinutes: safeStep,
    aircraft,
    routeDistanceNm,
    flownDistanceNm,
    flightHeadingDeg,
    headwindKt,
    effectiveGroundspeed,
    arrivalBatteryPct,
    cumulativeExtraMinutes: extraMinutes,
    intersectingEvent,
    activeZone,
    activeEventSnapshots,
    aircraftPos,
    origin,
    destination,
    liveMetarsByStation,
  });

  return {
    score,
    status,
    action,
    triggers,
    metrics: {
      wind_kt: windSpd,
      gust_kt: gustSpd,
      crosswind_kt: crosswindKt,
      effective_gust_kt: effectiveGustKt,
      effective_crosswind_kt: effectiveCrosswindKt,
      altitude_wind_exposure: altitudeExposure,
      headwind_kt: headwindKt,
      current_battery_pct: currentBatteryPct,
      arrival_battery_pct: arrivalBatteryPct,
      vis_sm: visSm,
      ceiling_ft: ceilingFt,
      data_age_minutes: dataAgeMinutes,
      cruise_altitude_ft: threeDimensional.altitudeFt,
      vertical_margin_ft: threeDimensional.verticalMarginFt,
      cloud_layer: threeDimensional.cloudLayer,
      effective_wind_kt: threeDimensional.effectiveWindKt,
      effective_crosswind_kt: threeDimensional.effectiveCrosswindKt,
      nearest_cell_nm: threeDimensional.nearestCellNm,
      eta_to_hazard_min: threeDimensional.etaToHazardMin,
      active_hazard_source: threeDimensional.activeSource,
    },
    pilot_options: options,
    optimal_decision,
    preemptive_skirt_available,
    preemptive_event_ids,
    forecast_hazard_index,
    forecast_peak_hazard_index,
    forecast_lookahead_minutes,
    forecast_first_exposure_minute,
    event_entry_prompt: Boolean(intersectingEvent),
    event_entry_event_ids: eventEntryEventIds,
  };
}

function findNearestLiveZone(aircraftPos, liveMetarsByStation) {
  if (!aircraftPos || !liveMetarsByStation) return null;
  let best = null;

  for (const [code, metar] of Object.entries(liveMetarsByStation)) {
    if (!metar) continue;
    const airport =
      FLORIDA_AIRPORTS[code] ||
      Object.values(FLORIDA_AIRPORTS).find(
        (candidate) => candidate.metar_station_id === code
      ) ||
      {
        name: code,
        lat: metar.lat,
        lon: metar.lon,
      };
    if (
      !Number.isFinite(Number(airport?.lat)) ||
      !Number.isFinite(Number(airport?.lon))
    ) {
      continue;
    }
    const distNm = distanceNmBetween(aircraftPos, airport);
    const radiusNm = Math.max(
      40,
      FLORIDA_STATIONS[code]?.zoneRadiusNm || 40
    );
    if (!best || distNm < best.distNm) {
      best = {
        code,
        name: airport.name,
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
  tafsByStation = null,
  origin,
  destination,
  routeDistanceNm = 35,
  flightHeadingDeg = 65,
  dataAgeMinutes = 5,
  weatherEvents = [],
  stepMinutes = DEFAULT_SIM_STEP_MINUTES,
  actionThreshold = DEFAULT_ACTION_THRESHOLD,
  cruiseAltitudeFt = 1500,
}) {
  const safeStep = Math.max(1, safeNum(stepMinutes, DEFAULT_SIM_STEP_MINUTES));
  const safeThreshold = Math.min(
    100,
    Math.max(1, safeNum(actionThreshold, DEFAULT_ACTION_THRESHOLD))
  );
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

    let nearestZone = liveMetarsByStation
      ? findNearestLiveZone(aircraftPos, liveMetarsByStation)
      : null;
    if (!nearestZone && liveMetarsByStation) {
      let [fallbackCode, fallbackMetar] =
        Object.entries(liveMetarsByStation).find(
          ([, metar]) => metar?.weather
        ) || [];
      if (!fallbackMetar && baselineWeather) {
        fallbackCode = "regional-proxy";
        fallbackMetar = {
          station: "regional-proxy",
          dataAgeMinutes: dataAgeMinutes,
          weather: baselineWeather,
        };
      }
      if (fallbackCode && fallbackMetar) {
        nearestZone = {
          code: fallbackCode,
          name: fallbackMetar.station || fallbackCode,
          zoneRadiusNm: 40,
          distNm: null,
          insideZone: false,
          metar: fallbackMetar,
        };
      }
    }

    if (nearestZone?.metar) {
      const stationCode = nearestZone.code;
      const taf =
        tafsByStation?.[stationCode] ||
        tafsByStation?.[nearestZone.metar?.station] ||
        null;
      const arrivalTime = Date.now() + t * 60000;
      const period = Array.isArray(taf?.tafPeriods)
        ? taf.tafPeriods.find((candidate) => {
            const fromValue =
              typeof candidate.fromTime === "number"
                ? candidate.fromTime
                : Date.parse(candidate.fromTime);
            const toValue =
              typeof candidate.toTime === "number"
                ? candidate.toTime
                : Date.parse(candidate.toTime);
            return (
              (!Number.isFinite(fromValue) || arrivalTime >= fromValue) &&
              (!Number.isFinite(toValue) || arrivalTime < toValue)
            );
          }) || null
        : null;
      if (period) {
        nearestZone = {
          ...nearestZone,
          taf,
          tafPeriod: period,
        };
      }
    }

    let activeWeather =
      liveMetarsByStation || !baselineWeather ? null : { ...baselineWeather };
    let stepAgeMinutes = liveMetarsByStation ? 999 : dataAgeMinutes;
    let weatherSource = activeWeather ? "baseline" : "none";

    if (nearestZone?.metar) {
      const period = nearestZone.tafPeriod;
      const metarWeather = nearestZone.metar.weather || {};
      activeWeather = {
        wspd: period?.windKt ?? metarWeather.wspd,
        wgst: period?.gustKt ?? metarWeather.wgst,
        wdir: period?.windDirectionDeg ?? metarWeather.wdir,
        visib: period?.visibilitySm ?? metarWeather.visib,
        ceiling_ft: period?.ceilingFt ?? metarWeather.ceiling_ft,
        wxString: metarWeather.wxString ?? "",
      };
      stepAgeMinutes = nearestZone.metar.dataAgeMinutes;
      const source = String(
        nearestZone.metar.source ||
          nearestZone.metar.freshnessState ||
          "live"
      ).toLowerCase();
      weatherSource =
        source.includes("cache")
          ? `cached-zone:${nearestZone.code}`
          : source.includes("proxy")
            ? `regional-proxy:${nearestZone.code}`
            : period
              ? `taf-live-zone:${nearestZone.code}`
              : `live-zone:${nearestZone.code}`;
    }

    const baselineWeatherAtStep = activeWeather;
    const baselineAgeMinutes = stepAgeMinutes;
    const baselineWeatherSource = weatherSource;
    const activeEventSnapshots = [];
    let intersectingEvent = null;
    let closestDistNm = Infinity;

    // Localized weather events take priority over nearby airport weather stations
    for (const ev of events) {
      const snap = evaluateWeatherEventAtTime(ev, t);
      activeEventSnapshots.push(snap);

      const altitude = classifyHazardAltitude({
        hazardType: ev.presetKey === "small" ? "modeled-weather" : "convective",
        cruiseAltitudeFt,
        minAltFt: snap.minAltFt,
        maxAltFt: snap.maxAltFt,
      });
      snap.appliesAtAltitude = altitude.appliesAtAltitude;
      snap.altitudeRelevance = altitude.relevance;
      if (snap.active && altitude.appliesAtAltitude !== false && aircraftPos) {
        const distNm = distanceNmBetween(aircraftPos, snap.position);
        if (distNm <= snap.radiusNm && distNm < closestDistNm) {
          closestDistNm = distNm;
          intersectingEvent = snap;
        }
      }
    }

    if (intersectingEvent && aircraftPos) {
      const sampled = sampleEventWeatherAtPoint(intersectingEvent, aircraftPos);
      activeWeather = sampled.weather;
      stepAgeMinutes = 0;
      weatherSource = `event:${intersectingEvent.id} (${intersectingEvent.strengthProfile}, r=${sampled.radialFactor}x)`;
    }
    const applicableEventSnapshots = activeEventSnapshots.filter(
      (snapshot) => snapshot.appliesAtAltitude !== false
    );

    const risk = computeSegmentRisk({
      aircraft,
      weather: activeWeather,
      routeDistanceNm: totalDistanceNm,
      flightHeadingDeg: heading,
      dataAgeMinutes: stepAgeMinutes,
      flownDistanceNm: flownNm,
      intersectingEvent,
      activeZone: nearestZone,
      activeEventSnapshots: applicableEventSnapshots,
      aircraftPos,
      origin,
      destination,
      liveMetarsByStation,
      actionThreshold: safeThreshold,
      stepMinutes: safeStep,
      cruiseAltitudeFt: Math.min(
        5000,
        Math.max(500, safeNum(cruiseAltitudeFt, 1500))
      ),
    });

    const baselineRisk = intersectingEvent ? computeSegmentRisk({
      aircraft,
      weather: baselineWeatherAtStep,
      routeDistanceNm: totalDistanceNm,
      flightHeadingDeg: heading,
      dataAgeMinutes: baselineAgeMinutes,
      flownDistanceNm: flownNm,
      activeZone: nearestZone,
      activeEventSnapshots: applicableEventSnapshots,
      aircraftPos,
      origin,
      destination,
      liveMetarsByStation,
      actionThreshold: safeThreshold,
      stepMinutes: safeStep,
      cruiseAltitudeFt,
    }) : null;

    const stepRecord = {
      time_minute: t,
      progress: Number(progress.toFixed(2)),
      flown_nm: flownNm,
      aircraft_position: aircraftPos,
      active_zone_code: nearestZone ? nearestZone.code : null,
      active_zone_inside: nearestZone ? nearestZone.insideZone : false,
      weather_source: weatherSource,
      baseline_weather_source: baselineRisk ? baselineWeatherSource : null,
      baseline_risk: baselineRisk,
      intersecting_event_id: intersectingEvent ? intersectingEvent.id : null,
      weather_events: activeEventSnapshots,
      threshold_triggered: risk.score >= safeThreshold,
      risk,
    };

    timeline.push(stepRecord);

    if (!worstStep || stepRecord.risk.score > worstStep.risk.score) {
      worstStep = stepRecord;
    }
  }

  const wholeFlightWorstCase = deriveWholeFlightWorstCase(
    timeline,
    worstStep
  );

  return {
    step_minutes: safeStep,
    action_threshold: safeThreshold,
    total_flight_minutes: totalFlightMinutes,
    worst_case: worstStep,
    whole_flight_worst_case: wholeFlightWorstCase,
    timeline,
  };
}