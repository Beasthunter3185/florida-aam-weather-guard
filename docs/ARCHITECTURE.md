# Architecture and AI boundary

## Runtime flow

```text
AviationWeather.gov / optional radar GeoJSON
                    |
                    v
services/weatherIngestion.js
  - pacing and timeout handling
  - normalization
  - freshness labels
  - persistent advisory history
                    |
                    v
engine/cloudAndHazardLayers.js + engine/nowcast.js
  - inferred hazards
  - advisory matching
  - motion/growth/confidence
  - corroboration and uncertainty
                    |
                    v
engine/statewideGrid.js + engine/riskEngine.js
  - T+0 through T+90 deterministic state
  - altitude applicability
  - route/path exposure
  - reserve, airport, FRAT, hold, and maneuver checks
                    |
                    v
public/index.html
  - map, controls, timeline, choices, validation
                    |
                    v
server.js /api/briefing
  - sanitizes completed deterministic results
  - Gemini rephrases only; deterministic fallback always exists
```

## Key implementation areas

- **Deterministic risk:** `engine/riskEngine.js`
- **Altitude and prompt behavior:** `engine/weatherState.js`
- **Advisory/radar nowcasting:** `engine/nowcast.js`
- **Hazard inference:** `engine/cloudAndHazardLayers.js`
- **Statewide T+90 interpolation:** `engine/statewideGrid.js` and
  `engine/statewideTimeline.js`
- **Data acquisition and cache:** `services/weatherIngestion.js`
- **PAVE/FRAT scoring:** `engine/fratAutoFill.js` averages four 0-100 categories
  (Pilot, Aircraft, Environment, External) back to a 0-100 score.
- **Five-bucket maneuver classification:** `engine/holdingAndManeuvers.js`
  independently classifies pilot options by action priority and feasibility.
- **AI endpoint and compact payload:** `server.js`, beginning at
  `/api/briefing`; look for `compactBriefingAssessment` and
  `buildFallbackBriefing`
- **Interactive interface:** `public/index.html`

## Risk-score scopes

The application preserves four distinct deterministic measures:

- **Current/corridor risk:** the assessed risk for the displayed timeline
  entry.
- **Route lookahead exposure:** the average and peak modeled hazard exposure
  for a candidate route ahead of the aircraft.
- **Whole-flight worst case:** the maximum of timeline segment risk and valid
  route-lookahead peaks.
- **FRAT/PAVE score:** preflight planning factors, including weather provenance
  and data quality.

The FRAT value averages four category scores and is therefore never a 500-point
total. The five maneuver buckets are ordinal option labels, not five score
components. Overall FRAT status can still be HOLD below an 80-point average when
a critical category imposes a safety hard stop.

These measures retain separate labels in the UI and briefing. A current risk
of `0` can coexist with a later route-lookahead peak of `86`, while the
whole-flight value represents that later exposure.

Explicit canned and custom scenarios are modeled data, not missing live data.
They receive normal deterministic scores. Missing or expired required live
telemetry still creates a conservative HOLD, and hard aircraft or reserve
stops remain independent of the briefing model.

## `/api/briefing` contract

Request:

```json
{
  "assessment": {
    "aircraft": {},
    "simulation": {},
    "overall_risk": {},
    "scoped_risk": {},
    "current_conditions": {},
    "risk": {},
    "preflight_frats": {},
    "maneuver_classification": {},
    "weather_products": {},
    "dataQuality": {}
  }
}
```

Response:

```json
{
  "briefing": "Plain-English summary",
  "source": "gemini-3.5-flash-lite"
}
```

Without a key or after a model failure:

```json
{
  "briefing": "Deterministic fallback summary",
  "source": "deterministic-fallback"
}
```

Gemini cannot:

- recalculate or change a score;
- make an airport feasible;
- change a route or altitude;
- select a maneuver;
- suppress a safe hold;
- modify the browser or simulation state.

The prompt explicitly requires preserving supplied values and labeling
current/corridor, route-lookahead, whole-flight, and FRAT scopes separately.

## Responsible-AI behavior

- Source timestamps, freshness, and observed/forecast/modeled status are
  retained and displayed.
- Missing safety-critical data produces a conservative hold rather than a
  “clear” default.
- Inferred and projected outputs carry confidence or uncertainty.
- Human-selected overrides remain explicit and logged.
- The app shows a prototype disclaimer and operational limitations.
- Gemini is not needed to run or test the deterministic experience.

## Tests

The tests are Node's built-in test suite:

```sh
npm test
```

For memory-constrained environments:

```sh
npm run test:ci
```

The most expensive tests intentionally verify the complete 91-frame statewide
grid.

## Repository and secret handling

Secret-bearing `.env` variants are excluded from Git with `.gitignore` patterns.
`.env.example` is the only intentionally committed environment file and contains
empty placeholders or safe defaults. The server reads `GEMINI_API_KEY` from
process environment variables only; it does not bundle or return the key, and
the browser calls `/api/briefing` rather than a Gemini endpoint directly.
