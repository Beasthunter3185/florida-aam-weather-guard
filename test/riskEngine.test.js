import test from "node:test";
import assert from "node:assert/strict";
import {
  AIRCRAFT_PRESETS,
  CLEAR_BASELINE_WEATHER,
  DEFAULT_ACTION_THRESHOLD,
  DEFAULT_SIM_STEP_MINUTES,
  FLORIDA_STATIONS,
  computeSegmentRisk,
  destinationPoint,
  estimateAircraftResilience,
  evaluateWeatherEventAtTime,
  normalizeWeatherEvent,
  resolveAircraft,
  sampleEventWeatherAtPoint,
} from "../riskEngine.js";

const origin = { lat: 27.5, lon: -81, code: "KLAL" };
const aircraftPos = { lat: 27.75, lon: -80.7 };
const destination = { lat: 28, lon: -80.4, code: "KMCO" };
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

test("entering a cell prompts below the risk threshold and offers dense edge skirts", () => {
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
  const skirts = risk.pilot_options.filter((option) => option.kind === "skirt");
  const feasibleSkirts = skirts.filter((option) => option.feasible);

  assert.ok(risk.score < DEFAULT_ACTION_THRESHOLD);
  assert.equal(risk.event_entry_prompt, true);
  assert.deepEqual(risk.event_entry_event_ids, [event.id]);
  assert.equal(skirts.length, 2);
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
  assert.ok(skirts.every((option) => option.route_waypoints.length >= 30));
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
  assert.ok(skirts.every((option) => option.route_waypoints.length >= 30));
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
    ifr_certified: false,
  });

  assert.equal(custom.name, "Florida Trainer");
  assert.equal(custom.max_gust_kt, 120);
  assert.equal(custom.ifr_certified, false);
  assert.equal(AIRCRAFT_PRESETS.ga_trainer_c152.ifr_certified, false);
  assert.equal(AIRCRAFT_PRESETS.ga_trainer_pa28.cruise_speed_kt, 125);
  assert.equal(AIRCRAFT_PRESETS.ga_trainer_da40.cruise_speed_kt, 145);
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
