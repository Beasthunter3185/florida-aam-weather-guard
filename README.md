# Florida AAM Weather Guard

AI-assisted, map-based weather and route-risk rehearsal for Florida student
pilots, general-aviation pilots, instructors, and future AAM operators.

> Educational prototype only. It is not certified for flight planning, dispatch,
> weather briefing, ATC, or operational decision-making.

## What it does

- Evaluates a Florida route across a T+0 to T+90 simulation.
- Combines AviationWeather METAR, TAF, PIREP, SIGMET, and G-AIRMET data.
- Applies deterministic aircraft limits, altitude relevance, battery/fuel
  reserve, airport availability, and vertical-clearance rules.
- Uses a collapsible setup panel and cached coarse statewide shading to keep
  aircraft, altitude, and mode changes responsive.
- Optimizes and compares direct, low-risk corridor, skirt, hold, return, and
  divert candidates.
- Tracks repeated advisory snapshots to estimate motion, growth, confidence,
  and uncertainty.
- Optionally incorporates a decoded MRMS radar-cell GeoJSON feed.
- Uses `gemini-3.5-flash-lite` only to rephrase already-computed deterministic
  assessment fields.

If `GEMINI_API_KEY` is absent or Gemini fails, the application remains fully
usable and returns a deterministic plain-English fallback.

The visible AI component is the **AI Plain-English Flight Briefing** card
directly beneath **Assess Risk** in the Timeline drawer. It runs after an
assessment and labels the source as Gemini or deterministic fallback.

## Quick local start

Requirements:

- Node.js 22 or newer
- npm
- Internet access for AviationWeather.gov and map tiles

```sh
git clone https://github.com/Beasthunter3185/florida-aam-weather-guard.git
cd florida-aam-weather-guard
npm ci
npm start
```

Open:

```text
http://127.0.0.1:8080
```

No API key is required for the map, simulations, deterministic engine, or
fallback briefing.

For a first run, select a **Calm Baseline** canned scenario. This avoids
external-feed latency and proves the complete interface works offline apart
from map tiles. The default port is `8080`; set `PORT` if it conflicts with
another local service.

## Tests

```sh
npm test
```

On an 8 GB machine, run the grid-heavy suite serially:

```sh
node --test --test-concurrency=1
```

The full suite covers airport and hazard normalization, vertical-altitude
logic, 91-frame weather simulation, prompt behavior, maneuver feasibility,
holding, FRAT, nowcasting, UI contracts, and deterministic briefing safeguards.
`data/fratValidationCases.js` contains three documented hand-check-style cases
for comparing VFR low-ceiling, nominal IFR, and stale-observation FRAT outcomes.
They are transparent prototype fixtures, not certified FAA operational records.

## Optional Gemini configuration

Copy the example:

```sh
cp .env.example .env
```

Add the key:

```dotenv
GEMINI_API_KEY=your_key_here
```

Do not expose this value in browser code. `server.js` reads the variable on the
server. Node does not load `.env` automatically in every shell, so either export
the values before startup:

```sh
set -a
source .env
set +a
npm start
```

or use a process manager that supports environment files.

In PowerShell, set process-local variables instead:

```powershell
$env:GEMINI_API_KEY="your_key_here"
$env:HOST="0.0.0.0"
$env:PORT="8080"
npm start
```

On Windows Command Prompt, use `set GEMINI_API_KEY=your_key_here` before
running `npm start`. Environment values take precedence over the values shown
in `.env.example`.

## Environment variables

| Variable | Default | Purpose |
|---|---:|---|
| `HOST` | `0.0.0.0` | Express listen address |
| `PORT` | `8080` | HTTP port |
| `GEMINI_API_KEY` | empty | Optional downstream briefing model |
| `AVIATIONWEATHER_CACHE_DIR` | `data/cache` | Persistent weather and nowcast snapshots |
| `AVIATIONWEATHER_USER_AGENT` | project identifier | Descriptive ingestion User-Agent |
| `NOWCAST_SAMPLE_INTERVAL_MS` | `600000` | Background sampling interval; minimum 300000 |
| `MRMS_CELL_FEED_URL` | empty | Optional decoded radar-cell GeoJSON endpoint |
| `AVIATIONWEATHER_USER_AGENT` | project identifier | Descriptive ingestion User-Agent |

## Responsible-AI boundary

The project intentionally separates responsibilities:

- `engine/` and `data/`: deterministic weather, altitude, reserve, route, FRAT,
  holding, nowcast, and maneuver logic.
- `services/weatherIngestion.js`: source fetching, normalization, pacing, and
  last-known-good snapshots.
- `server.js`: orchestration and the `/api/briefing` endpoint.
- `public/index.html`: interactive map and timeline.
- Gemini: wording only.

The `/api/briefing` contract is documented in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Gemini receives completed fields
such as current/corridor risk, whole-flight peak, route choices, FRAT, and
airport state. It cannot alter a score, select a route, or overwrite assessment
state.

## AI tools and acknowledgments

This project was built during the hackathon with the assistance of AI tools
and open software and data services:

- **GitHub Copilot using the Copilot SDK in VS Code** assisted with
  implementation, debugging, refactoring, automated tests, and documentation.
  Repository code, validation, configuration, and final integration were
  reviewed and executed by the project team.
- **Google Gemini** is integrated through the `@google/genai` SDK for the
  optional AI Plain-English Flight Briefing. Gemini receives completed
  deterministic assessment fields and does not calculate scores, select
  routes, determine feasibility, or override a safe HOLD.
- **AviationWeather.gov** provides the live METAR, TAF, PIREP, G-AIRMET, and
  SIGMET source data.
- **Leaflet** provides the interactive map, with base map tiles and map data
  supplied by the configured tile provider. The browser currently uses
  OpenStreetMap tiles through OpenStreetMap's public tile service.
- **Express** provides the Node.js HTTP application, and Node's built-in test
  runner supports the deterministic test suite.
- **NOAA MRMS** is an optional integration boundary. The repository accepts a
  decoded GeoJSON radar-cell feed, but the raw GRIB2 decoder and deployed MRMS
  provider are not included.

The project also depends on the software packages listed in
[`package.json`](package.json). No AI tool or model replaces the application's
deterministic assessment code, its data-provenance labels, or human pilot
approval.

## Data sources and freshness

The app uses AviationWeather.gov feeds for METAR, TAF, PIREP, G-AIRMET, and
SIGMET. Missing, stale, or malformed safety-critical observations produce a
safe hold or explicit unavailable state. Simulated scenarios are labeled.

Nowcasting retains repeated advisory snapshots for 90 minutes. Stable IDs are
required before a trajectory is projected. PIREPs corroborate nearby hazards
but are never chained into a storm-motion track.

For MRMS/GRIB2 setup and the expected decoded GeoJSON schema, see
[docs/DATA_PIPELINE.md](docs/DATA_PIPELINE.md).

## Guided demo walkthrough

1. Open a canned **Moderate** scenario.
2. Select aircraft and cruise altitude.
3. Run **Assess Risk**.
4. Inspect the current/corridor, peak/lookahead, and PAVE/FRAT scopes.
5. Compare feasible route choices with collapsed infeasible options.
6. Advance T+0–T+90.
7. Inspect predicted/observed/advisory source labels and altitude relevance.
8. Read the prominently displayed **AI Plain-English Flight Briefing**.
9. Change aircraft or altitude to demonstrate deterministic score changes.
10. Switch to live mode to show current feeds, stale-data handling, and
    deterministic fallback behavior.

## Limitations

- Educational prototype, not an operational flight-planning system.
- Runway, NOTAM, ATC clearance, charging, lighting, services, and terrain are
  not fully modeled.
- A route recommendation is not clearance or approval to fly.
- GRIB2 radar requires an external decoder unless `MRMS_CELL_FEED_URL` is
  supplied.
- Gemini output is only a grounded summary; the deterministic engine remains
  authoritative.
