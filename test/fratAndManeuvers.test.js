import test from "node:test";
import assert from "node:assert/strict";
import { buildPreflightFRAT } from "../engine/fratAutoFill.js";
import {
  calculateHoldingLapProfile,
  classifyHoldingAndManeuvers,
} from "../engine/holdingAndManeuvers.js";
import { FLORIDA_AIRPORTS } from "../data/floridaAirports.js";
import { AIRCRAFT_PRESETS } from "../engine/riskEngine.js";
import { FRAT_VALIDATION_CASES } from "../data/fratValidationCases.js";

test("missing live weather auto-fill produces a HOLD FRAT card", () => {
  const frat = buildPreflightFRAT({
    aircraft: AIRCRAFT_PRESETS.evtol_joby,
    origin: FLORIDA_AIRPORTS.KLAL,
    destination: FLORIDA_AIRPORTS.KMCO,
    alternate: FLORIDA_AIRPORTS.KMLB,
    liveMode: false,
  });

  assert.equal(frat.status, "HOLD");
  assert.equal(frat.safe_to_continue, false);
  assert.equal(frat.PAVE.Environment.status, "HOLD");
  assert.ok(frat.data_caveats.not_modeled.includes("NOTAMs"));
  assert.equal(frat.data_caveats.pirepAbsenceIsClearAirEvidence, false);
});

test("fresh observations and viable alternate can produce a safe FRAT", () => {
  const now = Date.now();
  const frat = buildPreflightFRAT({
    aircraft: AIRCRAFT_PRESETS.evtol_joby,
    origin: FLORIDA_AIRPORTS.KLAL,
    destination: FLORIDA_AIRPORTS.KMCO,
    alternate: FLORIDA_AIRPORTS.KMLB,
    metarsByStation: {
      KLAL: {
        observedAt: new Date(now).toISOString(),
        lat: FLORIDA_AIRPORTS.KLAL.lat,
        lon: FLORIDA_AIRPORTS.KLAL.lon,
      },
      KMCO: {
        observedAt: new Date(now).toISOString(),
        lat: FLORIDA_AIRPORTS.KMCO.lat,
        lon: FLORIDA_AIRPORTS.KMCO.lon,
      },
      KMLB: {
        observedAt: new Date(now).toISOString(),
        lat: FLORIDA_AIRPORTS.KMLB.lat,
        lon: FLORIDA_AIRPORTS.KMLB.lon,
      },
    },
    candidateAirports: [
      {
        icao: "KMLB",
        viable: true,
        needsSafeHold: false,
      },
    ],
    liveMode: true,
    now,
  });

  test("FRAT validation fixtures cover hold and safe planning bands", () => {
    assert.equal(FRAT_VALIDATION_CASES.length, 3);
    assert.ok(FRAT_VALIDATION_CASES.every(
      (item) => ["SAFE", "CAUTION", "HOLD"].includes(item.expected_environment_band)
    ));
    const stale = buildPreflightFRAT({
      aircraft: AIRCRAFT_PRESETS.evtol_joby,
      origin: FLORIDA_AIRPORTS.KLAL,
      destination: FLORIDA_AIRPORTS.KMCO,
      liveMode: true,
      now: Date.now(),
      metarsByStation: {
        KLAL: {
          observedAt: new Date(Date.now() - 120 * 60000).toISOString(),
          lat: FLORIDA_AIRPORTS.KLAL.lat,
          lon: FLORIDA_AIRPORTS.KLAL.lon,
        },
        KMCO: {
          observedAt: new Date(Date.now() - 120 * 60000).toISOString(),
          lat: FLORIDA_AIRPORTS.KMCO.lat,
          lon: FLORIDA_AIRPORTS.KMCO.lon,
        },
      },
    });
    assert.equal(stale.PAVE.Environment.status, "HOLD");
    assert.equal(stale.safe_to_continue, false);
  });

  assert.equal(frat.status, "SAFE");
  assert.equal(frat.safe_to_continue, true);
  assert.equal(frat.PAVE.Environment.status, "SAFE");
});

test("holding lap profile includes drift and estimated energy burn", () => {
  const profile = calculateHoldingLapProfile({
    holdMinutes: 12,
    crosswindKt: 18,
    cruiseSpeedKt: 174,
    batteryRangeNm: 130,
  });

  assert.equal(profile.lap_count, 3);
  assert.ok(profile.wind_drift_nm_per_lap > 0);
  assert.ok(profile.estimated_energy_burn_pct > 0);
});

test("5-bucket maneuver classifier distinguishes hold, divert, continuation and infeasible options", () => {
  const result = classifyHoldingAndManeuvers({
    aircraft: AIRCRAFT_PRESETS.evtol_joby,
    risk: {
      status: "HOLD (SAFE DEFAULT)",
      score: 100,
      metrics: {
        crosswind_kt: 12,
        arrival_battery_pct: 40,
      },
      pilot_options: [
        {
          id: "airborne_hold",
          kind: "hold",
          title: "Hold",
          feasible: true,
          extra_minutes: 10,
          extra_distance_nm: 29,
          resulting_battery_pct: 35,
        },
        {
          id: "nearest_airport_override",
          kind: "divert",
          divert_airport_code: "KMLB",
          title: "Divert",
          feasible: true,
          extra_minutes: 8,
          extra_distance_nm: 20,
          resulting_battery_pct: 35,
        },
        {
          id: "continue_current_route",
          kind: "forecast_continue",
          title: "Continue",
          feasible: true,
          extra_minutes: 0,
          extra_distance_nm: 0,
          resulting_battery_pct: 35,
        },
        {
          id: "skirt",
          kind: "skirt",
          title: "Skirt",
          feasible: false,
          extra_minutes: 5,
          extra_distance_nm: 10,
          resulting_battery_pct: 10,
        },
      ],
    },
    candidateAirports: [
      {
        icao: "KMLB",
        viable: true,
        needsSafeHold: false,
      },
    ],
  });

  test("no-option calm assessments receive baseline and holding candidates", () => {
    const result = classifyHoldingAndManeuvers({
      aircraft: AIRCRAFT_PRESETS.evtol_joby,
      risk: {
        status: "GO",
        score: 0,
        metrics: {
          crosswind_kt: 0,
          arrival_battery_pct: 64.6,
        },
        pilot_options: [],
      },
    });

    assert.ok(result.classifications.some((item) => item.kind === "monitor"));
    assert.ok(result.classifications.some((item) => item.kind === "hold"));
  });

  const hold = result.classifications.find((item) => item.kind === "hold");
  const divert = result.classifications.find((item) => item.kind === "divert");
  const continueOption = result.classifications.find((item) => item.kind === "forecast_continue");
  const skirt = result.classifications.find((item) => item.kind === "skirt");
  assert.equal(hold.bucket, "Must/Should Do");
  assert.equal(hold.holding_profile.lap_count, 2);
  assert.equal(divert.bucket, "Must/Should Do");
  assert.equal(continueOption.bucket, "Should Not Do");
  assert.equal(skirt.bucket, "Cannot Do");
  assert.deepEqual(
    result.not_modeled,
    [
      "runway length/surface",
      "NOTAMs",
      "ATC clearances",
      "lighting",
      "vertiport/charging availability",
    ]
  );
});
