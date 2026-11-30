const BUCKETS = [
  "Must/Should Do",
  "Can Do",
  "May Do",
  "Should Not Do",
  "Cannot Do",
];

function isReversal(option) {
  const text = `${option.id || ""} ${option.title || ""} ${option.detail || ""}`.toLowerCase();
  return text.includes("reversal") || text.includes("180") || text.includes("return");
}

export function calculateHoldingLapProfile({
  holdMinutes = 0,
  crosswindKt = 0,
  cruiseSpeedKt = 100,
  batteryRangeNm = 100,
  lapMinutes = 5,
  resultingBatteryPct = null,
}) {
  const safeHoldMinutes = Math.max(0, Number(holdMinutes) || 0);
  const lapCount = safeHoldMinutes > 0 ? Math.ceil(safeHoldMinutes / lapMinutes) : 0;
  const driftNmPerLap =
    (Math.max(0, Number(crosswindKt) || 0) * lapMinutes) / 60;
  const estimatedEnergyBurnPct =
    resultingBatteryPct !== null
      ? Math.max(
          0,
          100 -
            (Number(resultingBatteryPct) || 0)
        )
      : batteryRangeNm > 0
        ? (lapCount * cruiseSpeedKt * (lapMinutes / 60) / batteryRangeNm) * 100
        : null;
  return {
    lap_minutes: lapMinutes,
    lap_count: lapCount,
    wind_drift_nm_per_lap: Number(driftNmPerLap.toFixed(2)),
    estimated_energy_burn_pct:
      estimatedEnergyBurnPct === null
        ? null
        : Number(estimatedEnergyBurnPct.toFixed(1)),
  };
}

export function classifyHoldingAndManeuvers({
  aircraft,
  risk,
  forecastFrame = null,
  candidateAirports = [],
  dataMissing = false,
}) {
  const suppliedOptions = Array.isArray(risk?.pilot_options) ? risk.pilot_options : [];
  let options = suppliedOptions.slice();
  if (options.length === 0) {
    const arrivalBattery =
      typeof risk?.metrics?.arrival_battery_pct === "number"
        ? risk.metrics.arrival_battery_pct
        : null;
    options.push({
      id: "baseline_continuation",
      kind: "monitor",
      title: "Baseline Continuation",
      feasible:
        !dataMissing &&
        (arrivalBattery === null || arrivalBattery >= (aircraft?.min_reserve_pct ?? 20)),
      extra_minutes: 0,
      extra_distance_nm: 0,
      resulting_battery_pct: arrivalBattery,
    });
    options.push({
      id: "airborne_hold",
      kind: "hold",
      title: "Holding Circuit",
      feasible:
        !dataMissing &&
        (arrivalBattery === null ||
          arrivalBattery - 3 >= (aircraft?.min_reserve_pct ?? 20)),
      extra_minutes: 5,
      extra_distance_nm: 0,
      resulting_battery_pct:
        arrivalBattery === null
          ? null
          : Number(Math.max(0, arrivalBattery - 3).toFixed(1)),
    });
    const viableAlternate = candidateAirports.find(
      (airport) => airport.viable && !airport.needsSafeHold
    );
    if (viableAlternate) {
      options.push({
        id: "alternate_precautionary_field",
        kind: "divert",
        divert_airport_code: viableAlternate.icao,
        title: `Alternate / Precautionary Field (${viableAlternate.icao})`,
        feasible: true,
        extra_minutes: viableAlternate.estimated_flight_minutes ?? 0,
        extra_distance_nm: viableAlternate.distance_nm ?? 0,
        resulting_battery_pct: viableAlternate.projected_arrival_battery_pct ?? null,
      });
    }
  }
  const status = String(risk?.status || "");
  const red = status.includes("NO-GO") || status.includes("HOLD") || status.includes("RED");
  const thresholdTriggered = Number(risk?.score || 0) >= 80;
  const batteryAvailable = typeof risk?.metrics?.arrival_battery_pct === "number";
  const reservePct = aircraft?.min_reserve_pct ?? 20;
  const crosswindKt =
    typeof risk?.metrics?.crosswind_kt === "number"
      ? risk.metrics.crosswind_kt
      : forecastFrame?.crosswind_kt ?? 0;

  const classified = options.map((option) => {
    const kind = String(option.kind || "");
    const isContinuation =
      kind === "monitor" ||
      kind === "forecast_continue" ||
      option.id === "continue_current_route";
    const isHold = kind === "hold" || kind === "ground_hold";
    const isSkirtOrEscape =
      kind === "skirt" || kind === "escape" || kind === "thread";
    const isAlternate = kind === "divert";
    let bucket = "May Do";
    let reason = "Modeled as feasible, but the scenario does not require this maneuver.";

    if (
      dataMissing ||
      !option.feasible ||
      option.resulting_battery_pct !== null &&
      typeof option.resulting_battery_pct === "number" &&
      option.resulting_battery_pct < reservePct
    ) {
      bucket = "Cannot Do";
      reason = "Data is missing or the modeled reserve, weather, or energy check fails.";
    } else if (isHold) {
      bucket = red || thresholdTriggered ? "Must/Should Do" : "Can Do";
      reason = red
        ? "Hold is the conservative modeled response to the active no-go/hold condition."
        : "Holding is feasible but not the safest modeled need when the corridor remains green.";
    } else if (isAlternate) {
      const candidate = candidateAirports.find(
        (airport) => airport.icao === option.divert_airport_code
      );
      if (candidate?.needsSafeHold || candidate?.viable === false) {
        bucket = "Cannot Do";
        reason = "The alternate/precautionary field is missing weather or fails modeled checks.";
      } else {
        bucket = red || thresholdTriggered ? "Must/Should Do" : "Can Do";
        reason = red
          ? "Divert is a conservative modeled action under no-go/hold conditions."
          : "Divert is feasible, with reserve and alternate checks modeled.";
      }
    } else if (isSkirtOrEscape) {
      bucket = red ? "Must/Should Do" : "May Do";
      reason = red
        ? "Skirt/escape reduces modeled exposure and remains reserve-feasible."
        : "The lateral maneuver is feasible but not required while conditions remain acceptable.";
    } else if (isReversal(option)) {
      bucket = red ? "Must/Should Do" : "Should Not Do";
      reason = red
        ? "A reversal is recommended when continuing exposes the aircraft to the active hazard."
        : "Reversal adds modeled distance and is not required in the current green/caution state.";
    } else if (isContinuation) {
      bucket =
        red || thresholdTriggered
          ? "Should Not Do"
          : "Must/Should Do";
      reason =
        red || thresholdTriggered
          ? "Baseline continuation conflicts with the active no-go/hold condition."
          : "Baseline continuation remains feasible and is the most direct modeled option.";
    } else if (option.feasible) {
      bucket = red ? "Can Do" : "May Do";
    }

    const holdingProfile =
      isHold
        ? calculateHoldingLapProfile({
            holdMinutes: option.extra_minutes,
            crosswindKt,
            cruiseSpeedKt: aircraft?.cruise_speed_kt,
            batteryRangeNm: aircraft?.battery_range_nm,
            resultingBatteryPct: option.resulting_battery_pct,
          })
        : null;

    return {
      id: option.id,
      title: option.title,
      kind: kind,
      bucket,
      feasible: option.feasible === true,
      reason,
      extra_distance_nm: option.extra_distance_nm ?? 0,
      extra_minutes: option.extra_minutes ?? 0,
      resulting_battery_pct: option.resulting_battery_pct ?? null,
      battery_estimated:
        option.battery_estimated === true ||
        dataMissing ||
        typeof option.resulting_battery_pct !== "number",
      holding_profile: holdingProfile,
      not_modeled: [
        "runway length/surface",
        "NOTAMs",
        "ATC clearances",
        "lighting",
        "vertiport/charging availability",
      ],
    };
  });

  const bucketOrder = Object.fromEntries(
    BUCKETS.map((bucket, index) => [bucket, index])
  );
  classified.sort(
    (a, b) =>
      (bucketOrder[a.bucket] ?? 99) - (bucketOrder[b.bucket] ?? 99) ||
      (a.extra_distance_nm ?? 999) - (b.extra_distance_nm ?? 999)
  );

  return {
    buckets: BUCKETS,
    classifications: classified,
    overall_status: risk?.status || "UNKNOWN",
    not_modeled: [
      "runway length/surface",
      "NOTAMs",
      "ATC clearances",
      "lighting",
      "vertiport/charging availability",
    ],
  };
}
