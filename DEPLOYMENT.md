# Cloud Run deployment and Gemini key

The app reads `GEMINI_API_KEY` on the server. Keep the key in Google Cloud
Secret Manager and expose it to the Cloud Run revision as a secret-backed
environment variable. Do not put it in `public/`, source control, build
arguments, or browser settings.

Enable the required services and create a dedicated runtime identity:

```sh
gcloud services enable run.googleapis.com secretmanager.googleapis.com \
  cloudbuild.googleapis.com artifactregistry.googleapis.com \
  --project=PROJECT_ID

gcloud iam service-accounts create weather-guard-runtime \
  --project=PROJECT_ID
```

## Set up the secret

In Google Cloud Console, open **Security > Secret Manager**, create a secret
named `gemini-api-key`, and add the Gemini API key as a new secret version.
The value is stored in Secret Manager, not in this repository.

Assign the Cloud Run service a dedicated runtime service account, then grant
that account access to this secret only:

```sh
gcloud secrets add-iam-policy-binding gemini-api-key \
  --project=PROJECT_ID \
  --member="serviceAccount:weather-guard-runtime@PROJECT_ID.iam.gserviceaccount.com" \
  --role="roles/secretmanager.secretAccessor"
```

## Deploy

Deploy with the secret mapped to the server's existing `GEMINI_API_KEY`
environment variable. Cloud Run provides `PORT`; `HOST=0.0.0.0` makes the
Express server reachable inside the container.

```sh
gcloud run deploy florida-aam-weather-guard \
  --project=PROJECT_ID \
  --region=REGION \
  --source=. \
  --service-account=weather-guard-runtime@PROJECT_ID.iam.gserviceaccount.com \
  --set-env-vars=HOST=0.0.0.0 \
  --set-secrets=GEMINI_API_KEY=gemini-api-key:latest \
  --allow-unauthenticated
```

The equivalent Cloud Console flow is **Cloud Run > Edit & deploy new
revision > Variables & Secrets**: add `HOST=0.0.0.0`, then add
`GEMINI_API_KEY` as an environment variable referencing the `gemini-api-key`
secret. Select the dedicated runtime service account under **Security**.

The browser only calls the app's `/api/briefing` endpoint; the API key remains
on the server and is not included in the page or API response. With
`--allow-unauthenticated`, anyone can call that endpoint and consume Gemini
quota. For a public service, add appropriate authentication or request
rate-limiting and quota monitoring before production use.

## AviationWeather.gov data cache

Weather products are fetched by the Node server with a descriptive `User-Agent`
and paced requests. Last-known-good snapshots are written under `data/cache/`
(ignored by Git); set `AVIATIONWEATHER_CACHE_DIR` to use another writable
directory. The Cloud Run filesystem is ephemeral, so these snapshots survive
only while that instance remains available unless a persistent volume or
external cache is configured. `data/weatherFallback.json` is an intentionally
empty offline fallback: missing live weather is reported as unavailable and
requires a safe hold; it is never presented as clear conditions. Canned
simulation scenarios remain usable offline.

## Simulation controls

The cruise altitude affects deterministic weather and clearance scores. Hazard
popups show the modeled vertical relationship; unknown vertical extents are
not treated as proof of clearance. The bottom map strip controls independent
layers and resets the floating HUD; weather-cell overlays start hidden and can
be enabled there. Playback pauses for threshold crossings,
new cell entries, actionable preemptive opportunities, or hard stops; current
risk and route lookahead are separate estimates. These are educational models,
not operational guidance. After a maneuver changes the route, the original
route's lookahead is marked unavailable rather than shown as the new route's
forecast. Full Reset, mode changes, and Clear Canvas restart playback and clear
flight trails and maneuver overlays without removing the selected flight setup
or custom weather cells. Weather layers and the planned route remain visible
according to the selected mode and layer controls. Gemini only summarizes the
resulting assessment.

The live-weather controller caches T+0 through T+90 frame windows per
aircraft/altitude/scenario signature, with server-side weather-state reuse.
The browser preserves cached signatures for quick aircraft, altitude, and mode
changes. The default statewide shading grid is coarse (`0.18` degrees) to reduce
loading work; route and assessment calculations remain separate. Playback swaps
among ready frames locally and waits on an uncached signature without clearing
the current map. Marker summaries remain hover-only; click opens the detailed map panel,
which closes from its × control, Escape, or an outside click. The compact
aircraft and cruise-altitude switcher remains sticky for flight and weather
workflows.

Weather-cell visibility is split into observed reports (METAR/PIREP),
forecast advisories (TAF/SIGMET/G-AIRMET), and custom/modeled cells. Report
metadata shows whether it is past/current or predictive, its issue/observation
time and validity window, and its remaining lifetime. METAR and PIREP hazards
age out at the engine-defined TTL; forecast windows and custom-cell lifetimes
expire at simulation time. Expired reports can be hidden independently.

Custom cells can define a 0–45,000 ft MSL effective vertical band. The calm
baseline includes three canned levels (mild, moderate, severe) for repeatable
scenario testing. Use **Edit Cells** to select and drag placed cells or adjust
their exact radius, motion, duration, and altitude band. Live-only mode locks
custom editing and ignores preserved custom cells for scoring until a
custom-capable mode is selected.

## Advisory and radar nowcasting

Live mode persists G-AIRMET/SIGMET and decoded radar-cell snapshots under the
configured weather cache directory for 90 minutes. The server samples weather
every 10 minutes after the first live request (`NOWCAST_SAMPLE_INTERVAL_MS`
can override the interval, minimum 5 minutes). Advisory motion requires
consistent repeated source IDs; PIREPs corroborate confidence but are never
chained into a movement track.

For an MRMS-derived cell feed, set `MRMS_CELL_FEED_URL` to an endpoint returning
GeoJSON Feature/FeatureCollection data. Each feature should provide a polygon
and `cellId`, `observedAt`, optional `reflectivityDbz`, and optional
`minAltFt`/`maxAltFt`. The repository remains responsible only for deterministic
tracking; the external decoder/provider must convert GRIB2 MRMS data to the
documented GeoJSON shape. Current, projected, confidence, and validation fields
are deterministic; Gemini only summarizes them.

Decision prompts cluster same-category overlapping hazards and use a short
cooldown plus risk hysteresis so minor score movement does not repeatedly pause
playback. Candidate routes may include deterministic lateral low-risk corridors;
each option reports its modeled average risk, peak risk, and margin below the
decision threshold. Gemini briefings consume only those already-computed values
for concise wording and never recalculate or override them.
