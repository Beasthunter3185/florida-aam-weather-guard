---
name: Project Architecture
description: Architecture, repository structure, and safety boundaries for Florida AAM Weather Guard
alwaysApply: true
---

# Florida AAM Weather Guard

This repository is an ES-module Node.js and Express application.

## Application structure

- `server.js`: Express server, API routes, and optional Gemini integration.
- `engine/`: deterministic weather, FRAT, holding, maneuver, route-risk, grid,
  and timeline logic.
- `services/weatherIngestion.js`: weather fetching, normalization, freshness,
  pacing, and persistent cache snapshots.
- `data/`: aircraft, airport, scenario, and validation fixtures.
- `public/index.html`: browser-based map and assessment interface.
- `test/`: Node.js built-in test suite.
- `docs/ARCHITECTURE.md`: architecture and AI-responsibility boundary.

## Runtime flow

Weather data is obtained by the ingestion service, processed by the engine, and
presented through `public/index.html`. `server.js` provides the API layer.

## Safety boundary

`engine/` and `data/` are responsible for deterministic calculations. The
optional AI briefing endpoint may only rephrase completed deterministic values.
It must never calculate or override a risk score, route, maneuver, feasibility
decision, or HOLD.

## Development conventions

- Preserve ES-module syntax.
- Follow existing JavaScript naming and formatting.
- Prefer focused changes over unrelated refactoring.
- Add or update tests for behavior changes.
- Do not commit credentials, `.env` values, or downloaded model files.
- Never expose `GEMINI_API_KEY` to browser code.

## Commands

Run the application:

```sh
npm start
```

Run tests:

```sh
npm test
```

Run the suite serially:

```sh
npm run test:ci
```

Before modifying files, inspect the relevant implementation and tests. After a
change, run the smallest applicable test suite and report the result.

