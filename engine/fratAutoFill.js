import { FLORIDA_AIRPORTS, getAirport } from "../data/floridaAirports.js";
import { assessDataFreshness, assessObservationCoverage } from "../services/dataFreshness.js";

function formatAirport(code, fallback) {
  if (code && typeof code === "object") {
    return code.code || code.icao
      ? {
          code: code.code || code.icao,
          name: code.name || fallback?.name || code.code || code.icao,
          lat: code.lat,
          lon: code.lon,
        }
      : fallback;
  }
  return getAirport(code) || fallback || null;
}

function riskStatus(score) {
  if (score >= 80) return "HOLD";
  if (score >= 50) return "CAUTION";
  return "SAFE";
}

export function buildPreflightFRAT({
  aircraft,
  origin,
  destination,
  alternate,
  metarsByStation = {},
  tafs = [],
  pireps = [],
  gairmets = [],
  airsigmets = [],
  forecastFrame = null,
  candidateAirports = [],
  liveMode = false,
  dataMode = liveMode ? "live" : "missing",
  weatherEventCount = 0,
  now = Date.now(),
}) {
  const selectedOrigin = formatAirport(origin);
  const selectedDestination = formatAirport(destination);
  const selectedAlternate =
    formatAirport(alternate) ||
    candidateAirports.find((airport) => airport.icao && airport.icao !== selectedDestination?.icao)?.airport ||
    candidateAirports.find((airport) => airport.icao && airport.viable) ||
    null;

  const airportRecords = [selectedOrigin, selectedDestination, selectedAlternate].filter(Boolean);
  const factors = {};
  let score = 0;

  const pilotFactor = {
    status: "SAFE",
    score: 5,
    factors: [
      "Human pilot/operator approval is required.",
      aircraft?.name ? `Selected profile: ${aircraft.name}.` : "Aircraft profile unavailable.",
    ],
  };
  if (!aircraft) {
    pilotFactor.status = "HOLD";
    pilotFactor.score = 100;
  }
  score += pilotFactor.score;
  factors.Pilot = pilotFactor;

  const aircraftFactors = [];
  let aircraftScore = 5;
  if (!aircraft) {
    aircraftFactors.push("Aircraft limits and reserve are unavailable.");
    aircraftScore = 100;
  } else {
    aircraftFactors.push(
      `Gust limit ${aircraft.max_gust_kt} kt; crosswind limit ${aircraft.max_crosswind_kt} kt.`
    );
    aircraftFactors.push(
      `Simulated range ${aircraft.battery_range_nm} NM; minimum reserve ${aircraft.min_reserve_pct}%.`
    );
  }
  if (weatherEventCount > 0) {
    aircraftFactors.push(`${weatherEventCount} modeled moving weather event(s).`);
  }
  const forecastBattery =
    typeof forecastFrame?.projected_battery_pct === "number"
      ? forecastFrame.projected_battery_pct
      : null;
  if (
    aircraft &&
    forecastBattery !== null &&
    forecastBattery < aircraft.min_reserve_pct
  ) {
    aircraftFactors.push(
      `Projected T+ battery ${forecastBattery}% is below reserve ${aircraft.min_reserve_pct}%.`
    );
    aircraftScore = Math.max(aircraftScore, 100);
  }
  factors.Aircraft = {
    status: aircraftScore >= 80 ? "HOLD" : aircraftScore >= 50 ? "CAUTION" : "SAFE",
    score: aircraftScore,
    factors: aircraftFactors,
  };
  score += aircraftScore;

  const environmentFactors = [];
  let environmentScore = 5;
  if (dataMode === "missing") {
    environmentFactors.push("Required live/cached weather products are unavailable.");
    environmentScore = 100;
  } else if (dataMode === "modeled") {
    environmentFactors.push(
      "Modeled or canned weather is available for this educational scenario; live operational freshness is not implied."
    );
  } else {
    for (const airport of airportRecords) {
      if (!airport) continue;
      const mappedStation = airport.metar_station_id || airport.icao || airport.code;
      const observation = metarsByStation[mappedStation] || null;
      const observationTime =
        observation?.observedAt || observation?.observedIso || observation?.observed_at || null;
      const freshness = assessDataFreshness("metar", observationTime, now);
      const coverage = assessObservationCoverage(
        airport,
        observation
          ? {
              lat: observation.lat ?? getAirport(mappedStation)?.lat,
              lon: observation.lon ?? getAirport(mappedStation)?.lon,
            }
          : null
      );
      const code = airport.icao || airport.code || mappedStation;
      if (!observation) {
        environmentFactors.push(`${code}: METAR unavailable for the mapped station ${mappedStation}.`);
        environmentScore = 100;
      } else if (freshness.needsSafeHold) {
        environmentFactors.push(
          `${code}: METAR ${mappedStation} is ${freshness.freshnessState} (${freshness.ageMinutes ?? "?"} min).`
        );
        environmentScore = 100;
      } else if (coverage.spatialUncertainty !== "low") {
        environmentFactors.push(
          `${code}: observing station ${mappedStation} is ${coverage.distanceNm ?? "?"} NM away (${coverage.spatialUncertainty} uncertainty).`
        );
        environmentScore = Math.max(environmentScore, 75);
      } else {
        environmentFactors.push(
          `${code}: ${mappedStation} METAR is ${freshness.freshnessState}.`
        );
      }
    }
  }
  if (forecastFrame) {
    if (forecastFrame.ceiling_ft !== null && forecastFrame.ceiling_ft < 1000) {
      environmentFactors.push(`Projected ceiling ${forecastFrame.ceiling_ft} ft.`);
      environmentScore = Math.max(environmentScore, 90);
    }
    if (forecastFrame.visibility_sm !== null && forecastFrame.visibility_sm < 3) {
      environmentFactors.push(`Projected visibility ${forecastFrame.visibility_sm} SM.`);
      environmentScore = Math.max(environmentScore, 90);
    }
  }
  factors.Environment = {
    status: environmentScore >= 80 ? "HOLD" : environmentScore >= 50 ? "CAUTION" : "SAFE",
    score: environmentScore,
    factors: environmentFactors,
  };
  score += environmentScore;

  const externalFactors = [];
  let externalScore = 5;
  if (gairmets.length > 0) {
    externalFactors.push(`${gairmets.length} G-AIRMET record(s) supplied.`);
  }
  if (airsigmets.length > 0) {
    externalFactors.push(`${airsigmets.length} SIGMET record(s) supplied.`);
    externalScore = Math.max(externalScore, 75);
  }
  externalFactors.push(
    pireps.length > 0
      ? `${pireps.length} nearby/captured PIREP record(s); absence is not proof of clear air.`
      : "No PIREP records in the supplied window; absence is not proof of smooth or clear air."
  );
  const viableAlternates = candidateAirports.filter((airport) => airport.viable);
  if (!selectedAlternate) {
    externalFactors.push("No alternate/precautionary field is currently modeled.");
    externalScore = Math.max(externalScore, 50);
  } else {
    externalFactors.push(
      `${selectedAlternate.icao || selectedAlternate.code || "Alternate"} is ${
        selectedAlternate.viable ? "modeled viable" : "not modeled viable"
      }.`
    );
  }
  externalFactors.push(
    "Runway length/surface, NOTAMs, ATC clearances, lighting, and charging/vertiport availability are not modeled."
  );
  factors.External = {
    status: externalScore >= 80 ? "HOLD" : externalScore >= 50 ? "CAUTION" : "SAFE",
    score: externalScore,
    factors: externalFactors,
  };
  score += externalScore;

  const pirepAbsent = pireps.length === 0;
  // PAVE has four 0-100 categories. Normalize their total to one 0-100 score;
  // status also preserves category-level HOLD hard stops.
  const overallScore = Math.round(score / 4);
  const holdRequired =
    dataMode === "missing" ||
    environmentScore >= 80 ||
    aircraftScore >= 80 ||
    externalScore >= 80 ||
    Object.values(factors).some((factor) => factor.status === "HOLD");
  const alternateCode =
    selectedAlternate?.icao ||
    selectedAlternate?.code ||
    viableAlternates[0]?.icao ||
    null;

  return {
    overall_score: overallScore,
    status: holdRequired ? "HOLD" : riskStatus(overallScore),
    safe_to_continue: !holdRequired,
    data_mode: dataMode,
    origin: selectedOrigin
      ? {
          code: selectedOrigin.icao || selectedOrigin.code,
          name: selectedOrigin.name,
        }
      : null,
    destination: selectedDestination
      ? {
          code: selectedDestination.icao || selectedDestination.code,
          name: selectedDestination.name,
        }
      : null,
    alternate: alternateCode
      ? {
          code: alternateCode,
          name: selectedAlternate?.name || alternateCode,
        }
      : null,
    aircraft: aircraft
      ? {
          name: aircraft.name,
          gust_limit_kt: aircraft.max_gust_kt,
          crosswind_limit_kt: aircraft.max_crosswind_kt,
          min_reserve_pct: aircraft.min_reserve_pct,
        }
      : null,
    PAVE: factors,
    data_caveats: {
      liveMode,
      pirepAbsenceIsClearAirEvidence: false,
      missingOrDistantObservationTriggersHold: true,
      pirepAbsent,
      not_modeled: [
        "runway length/surface",
        "NOTAMs",
        "ATC clearances",
        "lighting",
        "vertiport/charging availability",
      ],
    },
  };
}
