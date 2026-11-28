import test from "node:test";
import assert from "node:assert/strict";
import {
  AIRCRAFT_PRESETS,
  DEFAULT_SIM_STEP_MINUTES,
  FLORIDA_STATIONS,
  computeSegmentRisk,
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
    dataAgeMinutes: 61,
    aircraftPos,
    origin,
    destination,
  });
  assert.equal(
    staleRisk.pilot_options.find(
      (option) => option.id === "nearest_airport_override"
    ),
    undefined
  );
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
