export const FRAT_VALIDATION_CASES = [
  {
    id: "low-cloud-vfr",
    description: "Training-style VFR planning example: low clouds and reduced visibility.",
    recorded_checks: {
      ceiling_ft: 900,
      visibility_sm: 2,
      gust_kt: 20,
      crosswind_kt: 14,
    },
    expected_environment_band: "HOLD",
    expected_note:
      "Ceiling, visibility, or both are below the modeled VFR training minimums.",
  },
  {
    id: "nominal-ifr-metar",
    description: "Recorded-check style IFR example: fresh nominal weather and viable reserve.",
    recorded_checks: {
      ceiling_ft: 5000,
      visibility_sm: 10,
      gust_kt: 12,
      crosswind_kt: 5,
    },
    expected_environment_band: "SAFE",
    expected_note:
      "The supplied modeled checks remain within the selected IFR profile.",
  },
  {
    id: "expired-weather",
    description: "Stale-data example: a pilot cannot treat aging weather as clear.",
    recorded_checks: {
      observation_age_minutes: 120,
    },
    expected_environment_band: "HOLD",
    expected_note:
      "Expired safety-critical observations trigger the deterministic safe hold.",
  },
];
