import test from "node:test";
import assert from "node:assert/strict";
import { FLORIDA_AIRPORTS } from "../data/floridaAirports.js";
import { FLORIDA_BOUNDS } from "../data/floridaBoundary.js";
import { CANNED_SCENARIOS, getCannedScenario } from "../data/cannedScenarios.js";
import {
  annotateHazardAltitude,
  classifyHazardAltitude,
  classifyReportTiming,
  classifyModeledCellTiming,
  evaluatePlaybackPrompt,
  resolveDecisionPromptPause,
  verticalClearanceFt,
} from "../engine/weatherState.js";
import {
  AIRCRAFT_PRESETS,
  CLEAR_BASELINE_WEATHER,
  DEFAULT_ACTION_THRESHOLD,
  DEFAULT_SIM_STEP_MINUTES,
  FLORIDA_STATIONS,
  computeSegmentRisk,
  deriveWholeFlightWorstCase,
  destinationPoint,
  estimateAircraftResilience,
  evaluateCandidateAirports,
  evaluateLowAltitudeBand,
  evaluatePromptTrigger,
  evaluate3DLookahead,
  buildSkirtWaypoints,
  isHardStopRisk,
  resolveManeuverUnpause,
  formatCurrentVsPeakRisk,
  resolveArrivalState,
  isCumulativeManeuverFeasible,
  evaluateWeatherEventAtTime,
  normalizeWeatherEvent,
  resolveAircraft,
  sampleEventWeatherAtPoint,
  simulateFlightTimeline,
} from "../engine/riskEngine.js";

const origin = { lat: 27.5, lon: -81, code: "KLAL" };
const aircraftPos = { lat: 27.75, lon: -80.7 };
const destination = { lat: 28, lon: -80.4, code: "KMCO" };

test("hazard altitude uses real bounds and reports missing vertical extent", () => {
  const hazard = { hazardType: "icing", minAltFt: 2000, maxAltFt: 4000, hazardReason: "Reported icing" };
  assert.equal(annotateHazardAltitude(hazard, 1000).relation, "above-cruise");
  assert.equal(annotateHazardAltitude(hazard, 3000).appliesAtAltitude, true);
  assert.equal(annotateHazardAltitude(hazard, 5000).relation, "below-cruise");
  assert.equal(annotateHazardAltitude(hazard, 3000).hazardReason, "Reported icing");
  const missing = classifyHazardAltitude({ hazardType: "turbulence", cruiseAltitudeFt: 1500 });
  assert.equal(missing.appliesAtAltitude, null);
  assert.equal(missing.minAltFt, null);
  assert.equal(missing.maxAltFt, null);
  assert.match(missing.relevance, /Potentially relevant.*vertical extent not reported/);
  const lowerBound = classifyHazardAltitude({ hazardType: "icing", minAltFt: 2000, cruiseAltitudeFt: 3000 });
  assert.equal(lowerBound.appliesAtAltitude, null);
  assert.match(lowerBound.relevance, /top not reported/);
  assert.equal(classifyHazardAltitude({ hazardType: "icing", minAltFt: 2000, cruiseAltitudeFt: 1500 }).appliesAtAltitude, false);
  const upperBound = classifyHazardAltitude({ hazardType: "turbulence", maxAltFt: 3000, cruiseAltitudeFt: 1500 });
  assert.equal(upperBound.appliesAtAltitude, null);
  assert.match(upperBound.relevance, /base not reported/);
  assert.equal(classifyHazardAltitude({ hazardType: "turbulence", maxAltFt: 3000, cruiseAltitudeFt: 4000 }).appliesAtAltitude, false);
  assert.equal(classifyHazardAltitude({ hazardType: "convective", cruiseAltitudeFt: 1500 }).appliesAtAltitude, true);
  assert.equal(classifyHazardAltitude({ hazardType: "icing", freezingLevelFt: 3000, cruiseAltitudeFt: 1500 }).relation, "above-cruise");
  assert.equal(verticalClearanceFt(2000, 1500), 500);
  assert.equal(verticalClearanceFt(null, 1500), null);
});

test("weather cells normalize and apply their effective altitude band", () => {
  const within = simulateFlightTimeline({
    aircraft: AIRCRAFT_PRESETS.regional_ctol,
    baselineWeather: CLEAR_BASELINE_WEATHER,
    origin,
    destination,
    routeDistanceNm: 5,
    cruiseAltitudeFt: 1500,
    weatherEvents: [{
      id: "ALT-BAND",
      presetKey: "medium",
      lat: origin.lat,
      lon: origin.lon,
      speedKt: 0,
      durationMinutes: 30,
      startRadiusNm: 15,
      minAltFt: 1000,
      maxAltFt: 2500,
    }],
  });

  const above = simulateFlightTimeline({
    aircraft: AIRCRAFT_PRESETS.regional_ctol,
    baselineWeather: CLEAR_BASELINE_WEATHER,
    origin,
    destination,
    routeDistanceNm: 5,
    cruiseAltitudeFt: 4000,
    weatherEvents: [{
      id: "ALT-BAND",
      presetKey: "medium",
      lat: origin.lat,
      lon: origin.lon,
      speedKt: 0,
      durationMinutes: 30,
      startRadiusNm: 15,
      minAltFt: 1000,
      maxAltFt: 2500,
    }],
  });
  assert.equal(within.timeline[0].weather_events[0].minAltFt, 1000);
  assert.equal(within.timeline[0].weather_events[0].maxAltFt, 2500);
  assert.equal(within.timeline[0].intersecting_event_id, "ALT-BAND");
  assert.equal(above.timeline[0].intersecting_event_id, null);
  assert.equal(above.timeline[0].weather_events[0].appliesAtAltitude, false);
  assert.ok(within.timeline[0].risk.score > above.timeline[0].risk.score);
});

test("report timing distinguishes observations, forecasts, and expiration", () => {
  const now = Date.parse("2026-11-30T19:00:00Z");
  const observed = classifyReportTiming({
    sourceProducts: ["pirep"],
    observedAt: "2026-11-30T17:15:00Z",
  }, now);
  assert.equal(observed.reportClass, "observed");
  assert.equal(observed.sourceLabel, "Observed (Past/Current)");
  assert.equal(observed.ageMinutes, 105);
  assert.equal(observed.expired, false);
  assert.equal(observed.aging, true);

  const expired = classifyReportTiming({
    sourceProducts: ["metar"],
    observedAt: "2026-11-30T17:00:00Z",
  }, now);
  assert.equal(expired.expired, true);
  assert.equal(expired.visible, false);

  const forecast = classifyReportTiming({
    sourceProducts: ["taf"],
    issuedAt: "2026-11-30T18:00:00Z",
    validFrom: "2026-11-30T19:00:00Z",
    validTo: "2026-11-30T22:00:00Z",
  }, now);
  assert.equal(forecast.reportClass, "forecast");
  assert.equal(forecast.sourceLabel, "Forecast / Advisory");
  assert.equal(forecast.visible, true);
  assert.equal(forecast.expiresInMinutes, 180);

  const modeled = classifyReportTiming({
    origin: "user-placed",
    validFrom: "2026-11-30T18:45:00Z",
    validTo: "2026-11-30T19:30:00Z",
  }, now);
  assert.equal(modeled.reportClass, "modeled");
  assert.equal(modeled.sourceLabel, "Forecast / Modeled");

  const cellAtThirty = classifyModeledCellTiming({
    startMinute: 5,
    durationMinutes: 20,
  }, 30, now);
  assert.equal(cellAtThirty.expired, true);
  assert.equal(cellAtThirty.expiresInMinutes, -5);
});

test("calm canned scenarios expose exactly three ascending levels", () => {
  assert.deepEqual(CANNED_SCENARIOS.map((scenario) => scenario.level), [1, 2, 3]);
  assert.deepEqual(CANNED_SCENARIOS.map((scenario) => scenario.id), ["mild", "moderate", "severe"]);
  assert.ok(CANNED_SCENARIOS.every((scenario) => scenario.cells.every(
    (cell) => Number(cell.minAltFt) <= Number(cell.maxAltFt)
  )));
  const copy = getCannedScenario("moderate");
  copy.cells[0].lat = 0;
  assert.notEqual(getCannedScenario("moderate").cells[0].lat, 0);
});

test("playback prompts distinguish threshold, cell entry, and new actionable lookahead", () => {
  const entry = { risk: { score: 45, status: "CAUTION", triggers: [], forecast_first_exposure_minute: 10, pilot_options: [] } };
  const previous = { score: 30, hazardIds: [], forecastIds: [] };
  assert.equal(evaluatePlaybackPrompt({ entry, previous, threshold: 50 }).shouldPrompt, false);
  assert.equal(evaluatePlaybackPrompt({ entry: { risk: { ...entry.risk, score: 50 } }, previous, threshold: 50 }).reason, "threshold-crossing");
  const inCell = { ...entry, active_event_ids: ["A"], risk: { ...entry.risk, event_entry_prompt: true } };
  assert.equal(evaluatePlaybackPrompt({ entry: inCell, previous }).reason, "event-entry");
  assert.equal(evaluatePlaybackPrompt({ entry: inCell, previous: { ...previous, hazardIds: ["A"] } }).shouldPrompt, false);
  const forecast = { risk: { ...entry.risk, preemptive_skirt_available: true, preemptive_event_ids: ["B"], pilot_options: [{ proactive_skirt_candidate: true, feasible: true }] } };
  assert.equal(evaluatePlaybackPrompt({ entry: forecast, previous }).reason, "preemptive-hazard");
  assert.equal(evaluatePlaybackPrompt({ entry: forecast, previous: { ...previous, forecastIds: ["B"] } }).shouldPrompt, false);
  assert.equal(evaluatePlaybackPrompt({ entry: { risk: { score: 0, status: "HOLD", triggers: [] } }, previous }).reason, "hard-stop");
});

test("initial and playback prompts both honor the pause setting", () => {
  const initial = resolveDecisionPromptPause({
    shouldPrompt: true,
    pauseEnabled: true,
    fromPlayback: false,
  });
  const playback = resolveDecisionPromptPause({
    shouldPrompt: true,
    pauseEnabled: true,
    fromPlayback: true,
  });
  const disabled = resolveDecisionPromptPause({
    shouldPrompt: true,
    pauseEnabled: false,
    fromPlayback: true,
  });

  assert.deepEqual(initial, { pause: true, stopPlayback: false });
  assert.deepEqual(playback, { pause: true, stopPlayback: true });
  assert.deepEqual(disabled, { pause: false, stopPlayback: false });
});

test("playback prompts cluster same-type cells and cool down minor shifts", () => {
  const base = {
    time_minute: 10,
    active_event_ids: ["A", "B"],
    active_event_conditions: [
      { event_id: "A", hazard_type: "convective" },
      { event_id: "B", hazard_type: "convective" },
    ],
    risk: {
      score: 52,
      status: "CAUTION",
      triggers: [],
      event_entry_prompt: true,
    },
  };
  const previous = {
    time_minute: 9,
    score: 50,
    hazardIds: ["A"],
    hazardSignature: "convective|entry",
    lastPromptMinute: 9,
  };
  const clustered = evaluatePlaybackPrompt({ entry: base, previous });
  assert.equal(clustered.shouldPrompt, false);
  assert.equal(clustered.hazardSignature, "convective|entry");
  const later = evaluatePlaybackPrompt({
    entry: {
      ...base,
      time_minute: 12,
      risk: { ...base.risk, score: 65 },
    },
    previous,
  });
  assert.equal(later.shouldPrompt, false);
  const changed = evaluatePlaybackPrompt({
    entry: {
      ...base,
      time_minute: 15,
      risk: { ...base.risk, score: 60, event_entry_prompt: true },
    },
    previous: { ...previous, lastPromptMinute: 8, score: 45, hazardIds: ["old"] },
  });
  assert.equal(changed.shouldPrompt, true);
});

test("low-risk corridor maneuvers expose objective route-risk metrics", () => {
  const corridorOrigin = { lat: 28, lon: -82 };
  const corridorDestination = { lat: 28.5, lon: -81 };
  const result = simulateFlightTimeline({
    aircraft: AIRCRAFT_PRESETS.regional_ctol,
    baselineWeather: CLEAR_BASELINE_WEATHER,
    origin: corridorOrigin,
    destination: corridorDestination,
    routeDistanceNm: 60,
    actionThreshold: 50,
    weatherEvents: [{
      id: "CORRIDOR-H",
      presetKey: "medium",
      lat: 28.25,
      lon: -81.5,
      speedKt: 0,
      durationMinutes: 30,
      startRadiusNm: 6,
    }],
  });
  const options = result.timeline.flatMap((entry) => entry.risk.pilot_options || []);
  const lowRisk = options.find(
    (option) =>
      option.kind === "low_risk_corridor" ||
      option.risk_minimizing === true
  );
  assert.ok(lowRisk, "a lower-risk lateral corridor should be offered");
  assert.ok(Number.isFinite(lowRisk.expected_average_risk));
  assert.ok(Number.isFinite(lowRisk.expected_peak_risk));
  assert.ok(Number.isFinite(lowRisk.risk_margin_below_threshold));
  assert.ok(lowRisk.expected_peak_risk <= 100);
});

test("airport availability and weather-expiry hold are deterministic", () => {
  const clearMetars = Object.fromEntries(
    Object.values(FLORIDA_AIRPORTS).map((airport) => [
      airport.metar_station_id,
      {
        station: airport.metar_station_id,
        observedAt: new Date().toISOString(),
        lat: airport.lat,
        lon: airport.lon,
        weather: CLEAR_BASELINE_WEATHER,
      },
    ])
  );
  const airports = evaluateCandidateAirports({
    aircraft: AIRCRAFT_PRESETS.regional_ctol,
    position: { lat: 28, lon: -82 },
    metarsByStation: clearMetars,
  });
  assert.ok(airports.length > 0);
  const availableAirport = airports.find(
    (airport) => airport.availability === "AVAILABLE"
  );
  assert.ok(availableAirport);
  assert.equal(availableAirport.takeoff_available, true);
  assert.equal(availableAirport.landing_available, true);

  const event = {
    id: "EXPIRING",
    active: true,
    expired: false,
    minutesUntilStart: 0,
    remainingMinutes: 7,
    presetKey: "medium",
    strengthProfile: "uniform",
    radialDecayPerNm: 0,
    windKt: 35,
    gustKt: 45,
    visib: 1,
    ceiling_ft: 600,
    wxString: "TSRA",
    position: { lat: 28.1, lon: -81.8 },
    radiusNm: 12,
    headingDeg: 90,
    speedKt: 0,
  };
  const risk = computeSegmentRisk({
    aircraft: AIRCRAFT_PRESETS.regional_ctol,
    weather: {
      wspd: 35,
      wgst: 45,
      wdir: 180,
      visib: 1,
      ceiling_ft: 600,
      wxString: "TSRA",
    },
    routeDistanceNm: 35,
    flownDistanceNm: 5,
    aircraftPos: event.position,
    origin: { lat: 28, lon: -82 },
    destination: { lat: 28.4, lon: -81.3 },
    intersectingEvent: event,
    activeEventSnapshots: [event],
    actionThreshold: 50,
  });
  const hold = risk.pilot_options.find(
    (option) => option.holding_until_weather_clear === true
  );
  assert.ok(hold);
  assert.equal(hold.holding_until_weather_clear, true);
  assert.equal(hold.clearance_wait_minutes, 7);
  assert.ok(hold.extra_minutes >= 7);
});
const severeWeather = {
  wspd: 20,
  wgst: 50,
  wdir: 155,
  visib: 10,
  ceiling_ft: 10000,
  wxString: "",
};

function distanceNmBetween(a, b) {
  const toRadians = (degrees) => (degrees * Math.PI) / 180;
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);
  const deltaLat = lat2 - lat1;
  const deltaLon = toRadians(b.lon - a.lon);
  const haversine =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLon / 2) ** 2;
  return 3440.065 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

function computeRisk({
  rangeNm = 130,
  routeDistanceNm = 60,
  flownDistanceNm = 25,
  stepMinutes = DEFAULT_SIM_STEP_MINUTES,
  currentPosition = aircraftPos,
  flightOrigin = origin,
  flightDestination = destination,
} = {}) {
  return computeSegmentRisk({
    aircraft: {
      ...AIRCRAFT_PRESETS.evtol_joby,
      battery_range_nm: rangeNm,
    },
    weather: severeWeather,
    routeDistanceNm,
    flownDistanceNm,
    flightHeadingDeg: 65,
    dataAgeMinutes: 5,
    aircraftPos: currentPosition,
    origin: flightOrigin,
    destination: flightDestination,
    stepMinutes,
  });
}

test("airborne hold and return are separate options with the configured hold interval", () => {
  const risk = computeRisk({ stepMinutes: 7 });
  const hold = risk.pilot_options.find((option) => option.kind === "hold");
  const returnOption = risk.pilot_options.find(
    (option) => option.kind === "return"
  );

  assert.ok(hold);
  assert.equal(hold.id, "airborne_hold");
  assert.equal(hold.extra_minutes, 7);
  assert.ok(returnOption);
  assert.equal(returnOption.id, "return_to_origin");
  assert.equal(returnOption.extra_minutes, 0);
  assert.equal(returnOption.route_waypoints.at(-1).lat, origin.lat);
  assert.equal(returnOption.route_waypoints.at(-1).lon, origin.lon);
  assert.ok(returnOption.remaining_flight_minutes > 0);
});

test("event timeline retains station risk when an altered path clears a cell", () => {
  const simulation = simulateFlightTimeline({
    aircraft: AIRCRAFT_PRESETS.regional_ctol,
    baselineWeather: { wspd: 0, wgst: 38, wdir: 65, visib: 10, ceiling_ft: 10000, wxString: "" },
    origin: FLORIDA_AIRPORTS.KLAL,
    destination: FLORIDA_AIRPORTS.KMCO,
    flightHeadingDeg: 65,
    weatherEvents: [{
      id: "WX-BASELINE",
      lat: FLORIDA_AIRPORTS.KLAL.lat,
      lon: FLORIDA_AIRPORTS.KLAL.lon,
      presetKey: "medium",
      startRadiusNm: 8,
      durationMinutes: 30,
    }],
  });
  const entry = simulation.timeline[0];
  assert.match(entry.weather_source, /^event:/);
  assert.equal(entry.baseline_weather_source, "baseline");
  assert.equal(entry.baseline_risk.score, 45);
});

test("airborne hold reserve includes the hold interval and the remaining route", () => {
  const risk = computeRisk({ rangeNm: 55 });
  const hold = risk.pilot_options.find((option) => option.kind === "hold");
  const returnOption = risk.pilot_options.find(
    (option) => option.kind === "return"
  );

  assert.equal(hold.feasible, false);
  assert.equal(returnOption.feasible, false);
  assert.ok(
    hold.resulting_battery_pct <
      risk.metrics.arrival_battery_pct
  );
});

test("airborne holds are capped and route to a circuit outside the active threat", () => {
  const event = {
    active: true,
    expired: false,
    id: "WX-LONG",
    position: { lat: 28.1, lon: -81.8 },
    radiusNm: 14,
    remainingMinutes: 90,
    appliesAtAltitude: true,
    headingDeg: 90,
    speedKt: 6,
    strengthProfile: "uniform",
  };
  const risk = computeSegmentRisk({
    aircraft: AIRCRAFT_PRESETS.regional_ctol,
    weather: severeWeather,
    routeDistanceNm: 50,
    flownDistanceNm: 10,
    flightHeadingDeg: 65,
    dataAgeMinutes: 5,
    aircraftPos: event.position,
    origin,
    destination,
    intersectingEvent: event,
    activeEventSnapshots: [event],
  });
  const holds = risk.pilot_options.filter(
    (option) => option.kind === "hold"
  );
  assert.equal(holds.length, 1);
  assert.ok(holds[0].extra_minutes <= 10);
  assert.equal(holds[0].max_airborne_hold_minutes, 10);
  assert.ok(holds[0].route_waypoints.length >= 8);
  assert.ok(holds[0].hold_loiter_minutes > 0);
  const holdingFix = holds[0].route_waypoints[1];
  assert.ok(
    distanceNmBetween(holdingFix, event.position) >
      event.radiusNm + 2
  );
});

test("risk reserve check uses estimated battery at destination, not only battery already spent", () => {
  const risk = computeSegmentRisk({
    aircraft: {
      ...AIRCRAFT_PRESETS.evtol_joby,
      battery_range_nm: 45,
    },
    weather: {
      wspd: 0,
      wgst: 0,
      wdir: 0,
      visib: 10,
      ceiling_ft: 10000,
      wxString: "",
    },
    routeDistanceNm: 60,
    flownDistanceNm: 0,
    flightHeadingDeg: 65,
    dataAgeMinutes: 5,
  });

  assert.equal(risk.metrics.current_battery_pct, 100);
  assert.ok(risk.metrics.arrival_battery_pct < 20);
  assert.ok(risk.triggers.some((trigger) => trigger.startsWith("BATTERY_RESERVE_BREACH")));
});

test("ground hold remains separate and does not add airborne hold burn", () => {
  const risk = computeRisk({
    flownDistanceNm: 0,
    currentPosition: origin,
    routeDistanceNm: 40,
  });
  const groundHold = risk.pilot_options.find(
    (option) => option.kind === "ground_hold"
  );

  assert.ok(groundHold);
  assert.equal(groundHold.extra_minutes, DEFAULT_SIM_STEP_MINUTES);
  assert.equal(groundHold.feasible, true);
  assert.equal(
    groundHold.resulting_battery_pct,
    risk.metrics.arrival_battery_pct
  );
});

test("epicenter weather intensity decreases outward and fades its convective score", () => {
  const event = normalizeWeatherEvent({
    id: "WX-FALLOFF",
    presetKey: "medium",
    strengthProfile: "epicenter",
    radialDecayPerNm: 0.1,
    lat: 28.1,
    lon: -81.9,
    startRadiusNm: 10,
    durationMinutes: 30,
  });
  const snapshot = evaluateWeatherEventAtTime(event, 0);
  const centerWeather = sampleEventWeatherAtPoint(snapshot, snapshot.position);
  const fringeWeather = sampleEventWeatherAtPoint(snapshot, {
    lat: 28.1,
    lon: -81.77,
  });

  assert.ok(centerWeather.weather.wgst > fringeWeather.weather.wgst);
  assert.ok(centerWeather.weather.intensity_factor > fringeWeather.weather.intensity_factor);
  assert.equal(fringeWeather.weather.wxString, "");
});

test("inside-cell assessment offers a relative exit and an overlapping low-intensity corridor", () => {
  const eventA = {
    id: "WX-A",
    active: true,
    position: { lat: 28.1, lon: -81.9 },
    radiusNm: 10.5,
    strengthProfile: "epicenter",
    radialDecayPerNm: 0.09,
    windKt: 22,
    gustKt: 34,
    headingDeg: 110,
    speedKt: 8,
    remainingMinutes: 35,
    lifeDecayRatio: 1,
  };
  const eventB = {
    ...eventA,
    id: "WX-B",
    position: { lat: 28.12, lon: -81.62 },
    headingDeg: 290,
  };
  const risk = computeSegmentRisk({
    aircraft: AIRCRAFT_PRESETS.regional_ctol,
    weather: severeWeather,
    routeDistanceNm: 60,
    flownDistanceNm: 20,
    flightHeadingDeg: 65,
    dataAgeMinutes: 5,
    aircraftPos: eventA.position,
    origin,
    destination: { lat: 28.5, lon: -81.0 },
    intersectingEvent: eventA,
    activeEventSnapshots: [eventA, eventB],
  });

  const escape = risk.pilot_options.find((option) => option.kind === "escape");
  const corridor = risk.pilot_options.find(
    (option) => option.id === "thread_gap"
  );
  assert.ok(escape);
  assert.ok(escape.escape_exit_minutes > 0);
  assert.equal(escape.escape_event_id, eventA.id);
  assert.ok(corridor);
  assert.match(corridor.title, /Thread Through Lower-Intensity Corridor/);
  assert.ok(corridor.feasible);
  assert.equal(corridor.forecast_lookahead_minutes, 10);
  assert.ok(corridor.forecast_hazard_index > 0);
  assert.ok(corridor.forecast_hazard_index <= 100);

  const skirt = risk.pilot_options.find((option) => option.id === "skirt_left");
  const routeDistanceNm = skirt.route_waypoints.reduce(
    (total, point, index, points) =>
      index === 0
        ? total
        : total + distanceNmBetween(points[index - 1], point),
    0
  );
  const expectedGroundspeed = skirt.avg_groundspeed_kt;
  const expectedBatteryPct = Math.round(
    100 *
      (1 -
        ((20 + routeDistanceNm) *
          (AIRCRAFT_PRESETS.regional_ctol.cruise_speed_kt /
            expectedGroundspeed)) /
          AIRCRAFT_PRESETS.regional_ctol.battery_range_nm) *
      10
  ) / 10;
  assert.ok(Math.abs(skirt.resulting_battery_pct - expectedBatteryPct) <= 0.2);
});

test("entering a cell prompts below the risk threshold and offers bounded edge skirts", () => {
  const event = {
    id: "WX-ENTRY",
    active: true,
    position: { lat: 27.77, lon: -80.72 },
    radiusNm: 10,
    strengthProfile: "uniform",
    windKt: 10,
    gustKt: 15,
    headingDeg: 90,
    speedKt: 0,
    remainingMinutes: 30,
    minutesUntilStart: 0,
    lifeDecayRatio: 1,
  };
  const risk = computeSegmentRisk({
    aircraft: AIRCRAFT_PRESETS.regional_ctol,
    weather: CLEAR_BASELINE_WEATHER,
    routeDistanceNm: distanceNmBetween(aircraftPos, destination),
    flownDistanceNm: 0,
    flightHeadingDeg: 45,
    dataAgeMinutes: 5,
    aircraftPos,
    origin,
    destination,
    intersectingEvent: event,
    activeEventSnapshots: [event],
  });
  const skirts = risk.pilot_options.filter(
    (option) =>
      option.kind === "skirt" ||
      option.kind === "low_risk_corridor"
  );
  const feasibleSkirts = skirts.filter((option) => option.feasible);

  assert.ok(risk.score < DEFAULT_ACTION_THRESHOLD);
  assert.equal(risk.event_entry_prompt, true);
  assert.deepEqual(risk.event_entry_event_ids, [event.id]);
  assert.ok(skirts.length >= 2);
  assert.ok(feasibleSkirts.length > 0);
  assert.ok(
    feasibleSkirts.every(
      (option) =>
        Number.isFinite(option.route_economy.score) &&
        option.route_economy.battery_cost >= 0 &&
        option.route_economy.time_cost >= 0
    )
  );
  assert.equal(
    risk.optimal_decision.id,
    [...feasibleSkirts].sort(
      (a, b) => a.route_economy.score - b.route_economy.score
    )[0].id
  );
  assert.ok(skirts.every((option) => option.route_waypoints.length >= 3));
  assert.ok(
    skirts.every(
      (option) =>
        option.escape_event_id === event.id &&
        option.escape_leg_segment_count === 4 &&
        option.route_waypoints[0].lat === aircraftPos.lat &&
        option.route_waypoints.at(-1).lat === destination.lat
    )
  );
});

test("a skirt clears its target cell while leaving later cells for a new prompt", () => {
  const destinationPoint = { lat: 28, lon: -80.4 };
  const targetEvent = {
    id: "WX-TARGET",
    active: true,
    position: { lat: 27.77, lon: -80.72 },
    radiusNm: 10,
    strengthProfile: "uniform",
    windKt: 10,
    gustKt: 15,
    headingDeg: 90,
    speedKt: 0,
    remainingMinutes: 30,
    minutesUntilStart: 0,
    lifeDecayRatio: 1,
  };
  const laterEvent = {
    ...targetEvent,
    id: "WX-LATER",
    position: destinationPoint,
    radiusNm: 6,
  };
  const risk = computeSegmentRisk({
    aircraft: AIRCRAFT_PRESETS.regional_ctol,
    weather: CLEAR_BASELINE_WEATHER,
    routeDistanceNm: 40,
    flownDistanceNm: 0,
    flightHeadingDeg: 45,
    dataAgeMinutes: 5,
    aircraftPos,
    origin,
    destination: destinationPoint,
    intersectingEvent: targetEvent,
    activeEventSnapshots: [targetEvent, laterEvent],
  });
  const skirts = risk.pilot_options.filter(
    (option) => option.id === "skirt_left" || option.id === "skirt_right"
  );

  assert.equal(risk.event_entry_event_ids.includes(laterEvent.id), false);
  assert.ok(skirts.some((option) => option.feasible));
  assert.ok(
    skirts
      .filter((option) => option.feasible)
      .every(
        (option) =>
          !option.intersected_event_ids.includes(targetEvent.id)
      )
  );
  assert.ok(
    skirts.every(
      (option) =>
        option.hazard_check_segment_count < option.route_waypoints.length - 1
    )
  );
  assert.ok(
    skirts.every(
      (option) =>
        option.route_waypoints.at(-1).lat === destinationPoint.lat &&
        option.route_waypoints.at(-1).lon === destinationPoint.lon
    )
  );
});

test("a feasible skirt can prompt before the planned route reaches a storm", () => {
  const event = {
    id: "WX-AHEAD",
    active: true,
    position: { lat: 27.9, lon: -80.56 },
    radiusNm: 5,
    strengthProfile: "uniform",
    windKt: 20,
    gustKt: 32,
    headingDeg: 270,
    speedKt: 3,
    remainingMinutes: 30,
    minutesUntilStart: 0,
    lifeDecayRatio: 1,
  };
  const riskInput = {
    aircraft: AIRCRAFT_PRESETS.regional_ctol,
    weather: CLEAR_BASELINE_WEATHER,
    routeDistanceNm: distanceNmBetween(aircraftPos, destination),
    flownDistanceNm: 0,
    flightHeadingDeg: 45,
    dataAgeMinutes: 1,
    aircraftPos,
    origin,
    destination,
    activeEventSnapshots: [event],
  };
  const risk = computeSegmentRisk(riskInput);
  const proactiveSkirts = risk.pilot_options.filter(
    (option) => option.proactive_skirt_candidate
  );

  assert.equal(risk.status, "GO");
  assert.equal(risk.preemptive_skirt_available, true);
  assert.ok(risk.forecast_first_exposure_minute > 0);
  assert.ok(risk.forecast_first_exposure_minute <= 10);
  assert.ok(proactiveSkirts.length > 0);
  assert.ok(proactiveSkirts.every((option) => option.feasible));
  assert.ok(
    proactiveSkirts.some(
      (option) =>
        option.forecast_peak_hazard_index <=
        risk.forecast_peak_hazard_index - 20
    )
  );
  assert.ok(
    risk.pilot_options.some(
      (option) =>
        option.id === "continue_current_route" &&
        option.kind === "forecast_continue" &&
        option.feasible === false &&
        option.allow_override === true
    )
  );
});

test("a risk-reducing preemptive skirt remains available with target-cell residual exposure", () => {
  const event = {
    id: "WX-PREEMPTIVE-EDGE",
    active: true,
    position: { lat: 27.75, lon: -80.46 },
    radiusNm: 12,
    strengthProfile: "uniform",
    windKt: 14,
    gustKt: 22,
    headingDeg: 90,
    speedKt: 0,
    remainingMinutes: 45,
    minutesUntilStart: 0,
    lifeDecayRatio: 1,
    visib: 6,
    ceiling_ft: 3500,
    wxString: "VCSH",
  };
  const risk = computeSegmentRisk({
    aircraft: AIRCRAFT_PRESETS.regional_ctol,
    weather: CLEAR_BASELINE_WEATHER,
    routeDistanceNm: 30,
    flownDistanceNm: 0,
    flightHeadingDeg: 45,
    dataAgeMinutes: 1,
    aircraftPos,
    origin,
    destination,
    activeEventSnapshots: [event],
  });
  const residualSkirts = risk.pilot_options.filter(
    (option) =>
      option.proactive_skirt_candidate && option.residual_exposure_allowed
  );

  assert.equal(risk.preemptive_skirt_available, true);
  assert.ok(residualSkirts.length > 0);
  assert.ok(
    residualSkirts.every(
      (option) =>
        option.feasible &&
        option.intersected_event_ids.includes(event.id) &&
        option.forecast_peak_hazard_index <=
          risk.forecast_peak_hazard_index - 20 &&
        option.forecast_hazard_index <= risk.forecast_hazard_index &&
        option.detail.includes(`Residual modeled exposure: ${event.id}`)
    )
  );
});

test("three overlapping weather presets are all included in entry and skirt checks", () => {
  const events = [
    {
      id: "WX-SMALL",
      presetKey: "small",
      shape: "cylinder",
      strengthProfile: "uniform",
      lat: 27.99,
      lon: -82.50,
      headingDeg: 65,
      speedKt: 4,
      startMinute: 0,
      durationMinutes: 30,
      startRadiusNm: 8,
      endRadiusNm: 8,
    },
    {
      id: "WX-MEDIUM",
      presetKey: "medium",
      shape: "cylinder",
      strengthProfile: "epicenter",
      radialDecayPerNm: 0.09,
      lat: 27.95,
      lon: -82.44,
      headingDeg: 110,
      speedKt: 8,
      startMinute: 0,
      durationMinutes: 35,
      startRadiusNm: 8.5,
      endRadiusNm: 8.5,
    },
    {
      id: "WX-LARGE",
      presetKey: "large",
      shape: "cone",
      strengthProfile: "epicenter",
      radialDecayPerNm: 0.07,
      lat: 28.01,
      lon: -82.57,
      headingDeg: 290,
      speedKt: 10,
      startMinute: 0,
      durationMinutes: 40,
      startRadiusNm: 9,
      endRadiusNm: 13,
    },
  ].map((event) =>
    evaluateWeatherEventAtTime(normalizeWeatherEvent(event), 0)
  );
  const risk = computeSegmentRisk({
    aircraft: AIRCRAFT_PRESETS.regional_ctol,
    weather: CLEAR_BASELINE_WEATHER,
    routeDistanceNm: 70,
    flownDistanceNm: 0,
    flightHeadingDeg: 65,
    dataAgeMinutes: 5,
    aircraftPos: { lat: 27.9755, lon: -82.5332 },
    origin: { lat: 27.9755, lon: -82.5332 },
    destination: { lat: 28.4312, lon: -81.3081 },
    intersectingEvent: events[0],
    activeEventSnapshots: events,
  });
  const skirts = risk.pilot_options.filter((option) => option.kind === "skirt");

  assert.equal(risk.event_entry_prompt, true);
  assert.deepEqual(
    risk.event_entry_event_ids,
    ["WX-LARGE", "WX-MEDIUM", "WX-SMALL"]
  );
  assert.ok(skirts.length >= 2);
  assert.ok(skirts.every((option) => option.route_waypoints.length >= 3));
  assert.ok(
    skirts.every(
      (option) =>
        option.feasible === false || option.intersects_other_hazard === false
    )
  );
});

test("three-cell demo has a feasible preemptive route around all modeled cells", () => {
  const demoOrigin = { lat: 27.9755, lon: -82.5332, code: "KTPA" };
  const demoDestination = { lat: 28.4312, lon: -81.3081, code: "KMCO" };
  const eventDefinitions = [
    {
      id: "WX-SMALL",
      presetKey: "small",
      shape: "cylinder",
      strengthProfile: "uniform",
      lat: 28.0,
      lon: -82.45,
      headingDeg: 65,
      speedKt: 4,
      startMinute: 0,
      durationMinutes: 30,
      startRadiusNm: 8,
      endRadiusNm: 8,
    },
    {
      id: "WX-MEDIUM",
      presetKey: "medium",
      shape: "cylinder",
      strengthProfile: "epicenter",
      radialDecayPerNm: 0.09,
      lat: 28.1,
      lon: -82.2,
      headingDeg: 110,
      speedKt: 8,
      startMinute: 0,
      durationMinutes: 35,
      startRadiusNm: 8.5,
      endRadiusNm: 8.5,
    },
    {
      id: "WX-LARGE",
      presetKey: "large",
      shape: "cone",
      strengthProfile: "epicenter",
      radialDecayPerNm: 0.07,
      lat: 28.22,
      lon: -81.92,
      headingDeg: 290,
      speedKt: 10,
      startMinute: 0,
      durationMinutes: 40,
      startRadiusNm: 9,
      endRadiusNm: 13,
    },
  ];
  const events = eventDefinitions.map((event) =>
    evaluateWeatherEventAtTime(normalizeWeatherEvent(event), 0)
  );
  const risk = computeSegmentRisk({
    aircraft: AIRCRAFT_PRESETS.regional_ctol,
    weather: CLEAR_BASELINE_WEATHER,
    routeDistanceNm: distanceNmBetween(demoOrigin, demoDestination),
    flownDistanceNm: 0,
    flightHeadingDeg: 65,
    dataAgeMinutes: 1,
    aircraftPos: demoOrigin,
    origin: demoOrigin,
    destination: demoDestination,
    intersectingEvent: events[0],
    activeEventSnapshots: events,
  });
  const preemptiveRoute = risk.pilot_options.find(
    (option) => option.id === "preemptive_route"
  );

  assert.equal(risk.score, 0);
  assert.ok(preemptiveRoute);
  assert.equal(preemptiveRoute.feasible, true);
  assert.deepEqual(preemptiveRoute.intersected_event_ids, []);
  assert.ok(preemptiveRoute.route_waypoints.length > 2);
  assert.equal(
    preemptiveRoute.route_waypoints.at(-1).lat,
    demoDestination.lat
  );
  assert.equal(
    preemptiveRoute.route_waypoints.at(-1).lon,
    demoDestination.lon
  );

  const currentMinute = 4;
  const currentPosition = destinationPoint(
    demoOrigin,
    65,
    (AIRCRAFT_PRESETS.regional_ctol.cruise_speed_kt * currentMinute) / 60
  );
  const currentEvents = eventDefinitions.map((event) =>
    evaluateWeatherEventAtTime(
      normalizeWeatherEvent(event),
      currentMinute
    )
  );
  const midFlightRisk = computeSegmentRisk({
    aircraft: AIRCRAFT_PRESETS.regional_ctol,
    weather: CLEAR_BASELINE_WEATHER,
    routeDistanceNm: distanceNmBetween(currentPosition, demoDestination),
    flownDistanceNm: 11.3,
    flightHeadingDeg: 67,
    dataAgeMinutes: 1,
    aircraftPos: currentPosition,
    origin: demoOrigin,
    destination: demoDestination,
    intersectingEvent: currentEvents[0],
    activeEventSnapshots: currentEvents,
  });
  const midFlightPreemptiveRoute = midFlightRisk.pilot_options.find(
    (option) => option.id === "preemptive_route"
  );

  assert.ok(midFlightPreemptiveRoute);
  assert.equal(midFlightPreemptiveRoute.feasible, true);
  assert.ok(midFlightPreemptiveRoute.escape_event_ids.includes("WX-MEDIUM"));
  assert.deepEqual(midFlightPreemptiveRoute.intersected_event_ids, []);
});

test("relative exit is feasible when a moving cell is receding from the route", () => {
  const event = {
    id: "WX-RECEDING",
    active: true,
    position: aircraftPos,
    radiusNm: 10.5,
    strengthProfile: "epicenter",
    radialDecayPerNm: 0.09,
    windKt: 22,
    gustKt: 34,
    headingDeg: 180,
    speedKt: 10,
    remainingMinutes: 35,
    lifeDecayRatio: 1,
  };
  const risk = computeSegmentRisk({
    aircraft: AIRCRAFT_PRESETS.regional_ctol,
    weather: severeWeather,
    routeDistanceNm: 60,
    flownDistanceNm: 20,
    flightHeadingDeg: 0,
    dataAgeMinutes: 5,
    aircraftPos,
    origin: { lat: 27.5, lon: -81.9 },
    destination: { lat: 28.8, lon: -81.9 },
    intersectingEvent: event,
    activeEventSnapshots: [event],
  });
  const escape = risk.pilot_options.find((option) => option.kind === "escape");

  assert.ok(escape);
  assert.equal(escape.feasible, true);
  assert.ok(escape.relative_exit_speed_kt > 0);
});

test("nearest-airport diversion exits an intersected cell before routing to an alternate", () => {
  const event = {
    id: "WX-DIVERT",
    active: true,
    position: aircraftPos,
    radiusNm: 10,
    strengthProfile: "uniform",
    windKt: 25,
    gustKt: 40,
    headingDeg: 180,
    speedKt: 8,
    remainingMinutes: 35,
    lifeDecayRatio: 1,
  };
  const risk = computeSegmentRisk({
    aircraft: AIRCRAFT_PRESETS.regional_ctol,
    weather: severeWeather,
    routeDistanceNm: 60,
    flownDistanceNm: 20,
    flightHeadingDeg: 65,
    aircraftPos,
    origin,
    destination,
    intersectingEvent: event,
    activeEventSnapshots: [event],
  });
  const divert = risk.pilot_options.find(
    (option) => option.id === "nearest_airport_override"
  );

  assert.ok(divert);
  assert.equal(divert.kind, "divert");
  assert.equal(divert.nearest_airport_override, true);
  assert.equal(divert.escape_event_id, event.id);
  assert.ok(divert.escape_exit_minutes > 0);
  assert.ok(divert.remaining_flight_minutes >= divert.escape_exit_minutes);
  assert.ok(divert.feasible);
  assert.notEqual(divert.divert_airport_code, destination.code);
  assert.equal(
    divert.route_waypoints.at(-1).lat,
    FLORIDA_STATIONS[divert.divert_airport_code].lat
  );
  assert.ok(divert.remaining_flight_minutes > 0);
});

test("nearest-airport diversion is direct outside a cell and remains reserve-limited", () => {
  const risk = computeSegmentRisk({
    aircraft: {
      ...AIRCRAFT_PRESETS.regional_ctol,
      battery_range_nm: 30,
    },
    weather: severeWeather,
    routeDistanceNm: 60,
    flownDistanceNm: 25,
    flightHeadingDeg: 65,
    aircraftPos,
    origin,
    destination,
  });
  const divert = risk.pilot_options.find(
    (option) => option.id === "nearest_airport_override"
  );

  assert.ok(divert);
  assert.equal(divert.escape_event_id, undefined);
  assert.equal(divert.route_waypoints.length, 5);
  assert.equal(divert.nearest_airport_override, true);
  assert.equal(divert.feasible, false);

  const staleRisk = computeSegmentRisk({
    aircraft: AIRCRAFT_PRESETS.regional_ctol,
    weather: severeWeather,
    routeDistanceNm: 60,
    flownDistanceNm: 25,
    flightHeadingDeg: 65,
    dataAgeMinutes: 120,
    aircraftPos,
    origin,
    destination,
  });
  const staleDivert = staleRisk.pilot_options.find(
    (option) => option.id === "nearest_airport_override"
  );
  assert.ok(staleDivert);
  assert.equal(staleDivert.battery_estimated, true);
  assert.equal(typeof staleDivert.resulting_battery_pct, "number");
  assert.ok(staleDivert.resulting_battery_pct > 0);
});

test("custom aircraft profiles are normalized and trainer presets remain available", () => {
  assert.equal(
    resolveAircraft(undefined, null).name,
    AIRCRAFT_PRESETS.regional_ctol.name
  );
  const custom = resolveAircraft("custom", {
    name: "  Florida Trainer  ",
    max_gust_kt: 200,
    max_crosswind_kt: 10,
    cruise_speed_kt: 120,
    battery_range_nm: 400,
    min_reserve_pct: 25,
    rating: "VFR",
    min_ceiling_ft: 1200,
    min_visibility_sm: 3,
    ifr_certified: false,
  });

  assert.equal(custom.name, "Florida Trainer");
  assert.equal(custom.max_gust_kt, 120);
  assert.equal(custom.ifr_certified, false);
  assert.equal(custom.rating, "VFR");
  assert.equal(custom.min_ceiling_ft, 1200);
  assert.equal(custom.min_visibility_sm, 3);
  assert.equal(AIRCRAFT_PRESETS.ga_trainer_c152.ifr_certified, false);
  assert.equal(AIRCRAFT_PRESETS.ga_trainer_pa28.cruise_speed_kt, 125);
  assert.equal(AIRCRAFT_PRESETS.ga_trainer_da40.cruise_speed_kt, 145);
});

test("cruise altitude and aircraft rating change deterministic low-altitude risk", () => {
  const vfr500 = evaluateLowAltitudeBand({
    aircraft: AIRCRAFT_PRESETS.ga_piston_vfr,
    cruiseAltitudeFt: 500,
    visibilitySm: 4,
    ceilingFt: 1200,
    gustKt: 18,
    crosswindKt: 10,
  });
  const vfr5000 = evaluateLowAltitudeBand({
    aircraft: AIRCRAFT_PRESETS.ga_piston_vfr,
    cruiseAltitudeFt: 5000,
    visibilitySm: 4,
    ceilingFt: 1200,
    gustKt: 18,
    crosswindKt: 10,
  });
  const ifr5000 = evaluateLowAltitudeBand({
    aircraft: AIRCRAFT_PRESETS.ga_piston_ifr,
    cruiseAltitudeFt: 5000,
    visibilitySm: 4,
    ceilingFt: 1200,
    gustKt: 18,
    crosswindKt: 10,
  });

  assert.ok(vfr5000.score > vfr500.score);
  assert.notEqual(vfr5000.score, ifr5000.score);
  const lowConvective = evaluateLowAltitudeBand({
    aircraft: AIRCRAFT_PRESETS.ga_piston_vfr,
    cruiseAltitudeFt: 500,
    visibilitySm: 10,
    ceilingFt: 10000,
    gustKt: 5,
    crosswindKt: 5,
    convective: true,
  });
  const highConvective = evaluateLowAltitudeBand({
    aircraft: AIRCRAFT_PRESETS.ga_piston_vfr,
    cruiseAltitudeFt: 5000,
    visibilitySm: 10,
    ceilingFt: 10000,
    gustKt: 5,
    crosswindKt: 5,
    convective: true,
  });
  assert.ok(lowConvective.score > highConvective.score);
});

test("VFR, IFR, eVTOL, and UAS presets receive distinct deterministic scores", () => {
  const weather = {
    visibilitySm: 4,
    ceilingFt: 1800,
    gustKt: 24,
    crosswindKt: 10,
  };
  const c152 = evaluateLowAltitudeBand({
    aircraft: AIRCRAFT_PRESETS.ga_trainer_c152,
    cruiseAltitudeFt: 1000,
    ...weather,
  });
  const c172 = evaluateLowAltitudeBand({
    aircraft: AIRCRAFT_PRESETS.ga_trainer_c172,
    cruiseAltitudeFt: 1000,
    ...weather,
  });
  const archer = evaluateLowAltitudeBand({
    aircraft: AIRCRAFT_PRESETS.evtol_archer,
    cruiseAltitudeFt: 1000,
    ...weather,
  });
  const cargo = evaluateLowAltitudeBand({
    aircraft: AIRCRAFT_PRESETS.cargo_drone,
    cruiseAltitudeFt: 1000,
    ...weather,
  });

  const scores = [
    c152.score,
    c172.score,
    archer.score,
    cargo.score,
  ];
  assert.ok(new Set(scores).size >= 3);
  assert.ok(c152.score > c172.score);
  assert.ok(cargo.score > archer.score);

  const lowAltitude = evaluateLowAltitudeBand({
    aircraft: AIRCRAFT_PRESETS.ga_piston_vfr,
    cruiseAltitudeFt: 1000,
    visibilitySm: 4,
    ceilingFt: 1200,
    gustKt: 18,
    crosswindKt: 10,
  });
  const highAltitude = evaluateLowAltitudeBand({
    aircraft: AIRCRAFT_PRESETS.ga_piston_vfr,
    cruiseAltitudeFt: 5000,
    visibilitySm: 4,
    ceilingFt: 1200,
    gustKt: 18,
    crosswindKt: 10,
  });
  assert.notEqual(lowAltitude.score, highAltitude.score);
  assert.ok(highAltitude.score > lowAltitude.score);
});

test("unchanged 50-point baseline steps do not trigger repeat prompts", () => {
  const previous = {
    time_minute: 10,
    risk: { score: 50, status: "CAUTION", triggers: [] },
  };
  const current = {
    time_minute: 11,
    risk: { score: 50, status: "CAUTION", triggers: [] },
  };
  const decision = evaluatePromptTrigger({
    previousEntry: previous,
    currentEntry: current,
    threshold: 50,
  });
  assert.equal(decision.shouldPrompt, false);
  assert.equal(decision.reason, "unchanged");
});

test("route timeline uses elapsed position, TAF period, and cruise altitude", () => {
  const now = Date.now();
  const aircraft = AIRCRAFT_PRESETS.ga_piston_vfr;
  const liveMetarsByStation = {
    KLAL: {
      station: "KLAL",
      stationId: "KLAL",
      dataAgeMinutes: 0,
      source: "live",
      weather: {
        wspd: 12,
        wgst: 18,
        wdir: 90,
        visib: 4,
        ceiling_ft: 1800,
      },
    },
  };
  const tafsByStation = {
    KLAL: {
      stationId: "KLAL",
      tafPeriods: [
        {
          fromTime: now,
          toTime: now + 3600000,
          windKt: 12,
          gustKt: 18,
          windDirectionDeg: 90,
          visibilitySm: 4,
          ceilingFt: 1200,
        },
      ],
    },
  };
  const common = {
    aircraft,
    baselineWeather: CLEAR_BASELINE_WEATHER,
    liveMetarsByStation,
    tafsByStation,
    origin: FLORIDA_AIRPORTS.KLAL,
    destination: FLORIDA_AIRPORTS.KMCO,
    routeDistanceNm: 55,
    stepMinutes: 10,
    actionThreshold: 50,
  };
  const low = simulateFlightTimeline({
    ...common,
    cruiseAltitudeFt: 1000,
  });
  const high = simulateFlightTimeline({
    ...common,
    cruiseAltitudeFt: 5000,
  });

  assert.equal(low.timeline[0].weather_source.includes("taf-live-zone"), true);
  assert.equal(
    low.timeline[0].aircraft_position.lat !==
      high.timeline[high.timeline.length - 1].aircraft_position.lat,
    true
  );
  assert.notEqual(
    low.timeline[0].risk.score,
    high.timeline[0].risk.score
  );
});

test("prompt trigger fires on severity, new hazard, hard stop, and reserve breach", () => {
  const severity = evaluatePromptTrigger({
    previousEntry: {
      risk: { score: 30, status: "GO", triggers: [] },
    },
    currentEntry: {
      risk: { score: 50, status: "CAUTION", triggers: [] },
    },
  });
  assert.equal(severity.shouldPrompt, true);

  const newHazard = evaluatePromptTrigger({
    previousEntry: {
      risk: { score: 50, status: "CAUTION", triggers: [] },
      active_event_ids: [],
    },
    currentEntry: {
      risk: {
        score: 50,
        status: "CAUTION",
        triggers: [],
        event_entry_event_ids: ["CELL-A"],
      },
      active_event_ids: ["CELL-A"],
    },
  });
  assert.equal(newHazard.shouldPrompt, true);

  const reserveBreach = evaluatePromptTrigger({
    previousEntry: {
      risk: { score: 50, status: "CAUTION", triggers: [] },
    },
    currentEntry: {
      risk: {
        score: 90,
        status: "NO-GO / HOLD",
        triggers: ["BATTERY_RESERVE_BREACH"],
        metrics: { arrival_battery_pct: 15 },
      },
    },
    reservePct: 20,
  });
  assert.equal(reserveBreach.shouldPrompt, true);
  assert.equal(reserveBreach.hardStop, true);
  assert.equal(isHardStopRisk(reserveBreach.currentEntry || {
    risk: {
      status: "NO-GO / HOLD",
      triggers: ["BATTERY_RESERVE_BREACH"],
      metrics: { arrival_battery_pct: 15 },
    },
  }, 20), true);
});

test("maneuver choice clears prompt pause and resumes only without a hard stop", () => {
  const safeChoice = resolveManeuverUnpause({
    pausedForPrompt: true,
    entry: {
      risk: {
        status: "CAUTION",
        triggers: [],
      },
    },
    chosen: { feasible: true, kind: "skirt" },
  });
  assert.equal(safeChoice.resume, true);
  assert.equal(safeChoice.pausedForPrompt, false);

  const hardStopChoice = resolveManeuverUnpause({
    pausedForPrompt: true,
    entry: {
      risk: {
        status: "NO-GO / HOLD",
        triggers: ["BATTERY_RESERVE_BREACH"],
      },
    },
    chosen: { feasible: true, kind: "hold" },
  });
  assert.equal(hardStopChoice.resume, false);
  assert.equal(hardStopChoice.pausedForPrompt, true);
});

test("current step risk and forecast peak risk have separate labels", () => {
  const labels = formatCurrentVsPeakRisk({
    entry: {
      time_minute: 12,
      risk: {
        score: 5,
        forecast_peak_hazard_index: 51,
      },
    },
    lookaheadMinutes: 15,
  });
  assert.match(labels.currentLabel, /Current Risk \(T\+12m\)/);
  assert.match(labels.currentLabel, /5\/100/);
  assert.match(labels.peakLabel, /Lookahead Peak/);
  assert.match(labels.peakLabel, /51\/100/);
});

test("whole-flight worst case includes route lookahead exposure without overwriting current risk", () => {
  const currentEntry = {
    time_minute: 0,
    risk: {
      score: 0,
      status: "GO",
      action: "Nominal corridor conditions.",
      forecast_peak_hazard_index: 86,
    },
  };
  const wholeFlight = deriveWholeFlightWorstCase([currentEntry]);

  assert.equal(currentEntry.risk.score, 0);
  assert.equal(currentEntry.risk.status, "GO");
  assert.equal(wholeFlight.risk.scope, "whole-flight");
  assert.equal(wholeFlight.risk.current_corridor_risk, 0);
  assert.equal(wholeFlight.risk.route_lookahead_peak_risk, 86);
  assert.equal(wholeFlight.risk.score, 86);
  assert.equal(wholeFlight.risk.status, "NO-GO / HOLD");
});

test("arrival locks the flight and cumulative reserve blocks looping detours", () => {
  const normalArrival = resolveArrivalState({
    currentMinute: 60,
    totalFlightMinutes: 60,
  });
  assert.equal(normalArrival.state, "ARRIVED");
  assert.equal(normalArrival.arrived, true);
  assert.equal(normalArrival.clearActiveManeuver, true);
  assert.equal(normalArrival.clearPromptOptions, true);
  assert.equal(normalArrival.canContinueAfterArrival, false);

  const divertArrival = resolveArrivalState({
    currentMinute: 35,
    totalFlightMinutes: 60,
    divertArrivalMinute: 35,
  });
  assert.equal(divertArrival.state, "ARRIVED");

  const tightReserve = isCumulativeManeuverFeasible({
    aircraft: { reservePct: 20, min_reserve_pct: 20 },
    resultingBatteryPct: 18,
    cumulativeExtraMinutes: 20,
    cumulativeExtraDistanceNm: 30,
  });
  assert.equal(tightReserve.feasible, false);
  const safeReserve = isCumulativeManeuverFeasible({
    aircraft: { reservePct: 20, min_reserve_pct: 20 },
    resultingBatteryPct: 45,
    cumulativeExtraMinutes: 5,
    cumulativeExtraDistanceNm: 8,
  });
  assert.equal(safeReserve.feasible, true);
});

test("bounded skirt geometry stays in Florida and uses a 3-point dogleg", () => {
  const left = buildSkirtWaypoints({
    aircraftPos: { lat: 27.95, lon: -82.45 },
    destination: { lat: 28.43, lon: -81.31 },
    center: { lat: 28.15, lon: -81.7 },
    headingDeg: 65,
    radiusNm: 18,
    side: "left",
  });
  const right = buildSkirtWaypoints({
    aircraftPos: { lat: 27.95, lon: -82.45 },
    destination: { lat: 28.43, lon: -81.31 },
    center: { lat: 28.15, lon: -81.7 },
    headingDeg: 65,
    radiusNm: 18,
    side: "right",
  });
  assert.equal(left.length, 3);
  assert.equal(right.length, 3);
  for (const point of [...left, ...right]) {
    assert.ok(point.lat >= FLORIDA_BOUNDS.minLat);
    assert.ok(point.lat <= FLORIDA_BOUNDS.maxLat);
    assert.ok(point.lon >= FLORIDA_BOUNDS.minLon);
    assert.ok(point.lon <= FLORIDA_BOUNDS.maxLon);
  }
  assert.notDeepEqual(left[1], right[1]);
});

test("3D altitude lookahead distinguishes ceiling margin and cruise altitude", () => {
  const low = evaluate3DLookahead({
    aircraft: AIRCRAFT_PRESETS.ga_piston_vfr,
    cruiseAltitudeFt: 1000,
    windKt: 18,
    crosswindKt: 10,
    ceilingFt: 1200,
    visibilitySm: 4,
    batteryPct: 60,
    reservePct: 20,
  });
  const high = evaluate3DLookahead({
    aircraft: AIRCRAFT_PRESETS.ga_piston_vfr,
    cruiseAltitudeFt: 5000,
    windKt: 18,
    crosswindKt: 10,
    ceilingFt: 1200,
    visibilitySm: 4,
    batteryPct: 60,
    reservePct: 20,
  });
  assert.equal(low.verticalMarginFt, 200);
  assert.equal(high.verticalMarginFt, -3800);
  assert.ok(high.score >= low.score);
  assert.deepEqual(low.lookaheadMinutes, [0, 5, 15, 30, 45, 60]);
  assert.equal(low.cloudLayer, "BKN");
});

test("active maneuver remains committed unless score worsens or hazards change", () => {
  const activeManeuver = {
    initialScore: 50,
    initialTier: "caution",
    hazardIds: ["CELL-A"],
  };
  const unchanged = evaluatePromptTrigger({
    previousEntry: {
      risk: { score: 50, status: "CAUTION", triggers: [] },
      active_event_ids: ["CELL-A"],
    },
    currentEntry: {
      risk: { score: 50, status: "CAUTION", triggers: [] },
      active_event_ids: ["CELL-A"],
    },
    activeManeuver,
  });
  assert.equal(unchanged.shouldPrompt, false);

  const improving = evaluatePromptTrigger({
    previousEntry: {
      risk: { score: 60, status: "CAUTION", triggers: [] },
      active_event_ids: ["CELL-A"],
    },
    currentEntry: {
      risk: { score: 30, status: "GO", triggers: [] },
      active_event_ids: [],
    },
    activeManeuver,
  });
  assert.equal(improving.shouldPrompt, false);

  const worsening = evaluatePromptTrigger({
    previousEntry: {
      risk: { score: 50, status: "CAUTION", triggers: [] },
      active_event_ids: ["CELL-A"],
    },
    currentEntry: {
      risk: { score: 65, status: "REROUTE / DIVERT", triggers: [] },
      active_event_ids: ["CELL-A", "CELL-B"],
    },
    activeManeuver,
  });
  assert.equal(worsening.shouldPrompt, true);
});

test("default step is one minute and resilience estimates use normalized model limits", () => {
  assert.equal(DEFAULT_SIM_STEP_MINUTES, 1);
  assert.equal(estimateAircraftResilience(AIRCRAFT_PRESETS.regional_ctol), 89);
  assert.equal(estimateAircraftResilience(AIRCRAFT_PRESETS.ga_trainer_c152), 41);
  assert.equal(
    estimateAircraftResilience({
      max_gust_kt: 80,
      max_crosswind_kt: 50,
      battery_range_nm: 1000,
      ifr_certified: true,
    }),
    100
  );
});
