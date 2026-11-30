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
layers and resets the floating HUD. Playback pauses for threshold crossings,
new cell entries, actionable preemptive opportunities, or hard stops; current
risk and route lookahead are separate estimates. These are educational models,
not operational guidance. After a maneuver changes the route, the original
route's lookahead is marked unavailable rather than shown as the new route's
forecast. Gemini only summarizes the resulting assessment.
