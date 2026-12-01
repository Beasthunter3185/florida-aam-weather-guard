# Weather data pipeline

## Supported source feeds

| Source | Role | Fields retained |
|---|---|---|
| AviationWeather METAR | Observed airport/corridor conditions | station, observation time, wind/gust, visibility, ceiling, weather |
| AviationWeather TAF | Forecast periods | issue time, valid period, wind, visibility, ceiling |
| AviationWeather PIREP | Corroboration | observation time, location, altitude, turbulence/icing |
| G-AIRMET | Forecast/advisory polygon | source ID, geometry, issue/validity, altitude band |
| SIGMET | Forecast/advisory polygon | source ID, geometry, issue/validity, altitude band |
| Optional decoded MRMS cells | Radar-derived convective cells | stable cell ID, polygon, observation time, reflectivity |

## Acquisition and caching

`services/weatherIngestion.js`:

1. paces AviationWeather requests;
2. normalizes records;
3. filters advisories to Florida;
4. applies freshness and validity;
5. writes last-known-good snapshots under `data/cache/`;
6. persists advisory history in `advisory-history.json`.

Production operators should mount persistent storage and set
`AVIATIONWEATHER_CACHE_DIR`. Set `AVIATIONWEATHER_USER_AGENT` to a descriptive
project or operator identifier for weather-service requests.

## Advisory nowcast

`engine/nowcast.js` matches repeated source IDs and records:

- centroid;
- effective polygon radius;
- sampled timestamp;
- motion heading and speed;
- radius growth rate;
- confidence;
- uncertainty;
- historical track points;
- prediction-vs-current position error once enough samples exist.

At least two consistent samples are required for a preliminary projection.
Additional samples and PIREP/METAR corroboration increase confidence. Implausible
speeds or discontinuous geometry suppress projection.

## MRMS/GRIB2 boundary

This repository intentionally does not decode compressed GRIB2 files.
`MRMS_CELL_FEED_URL` must return decoded GeoJSON.

Minimal feature:

```json
{
  "type": "Feature",
  "id": "cell-123",
  "geometry": {
    "type": "Polygon",
    "coordinates": [[[ -82.0, 28.1 ], [ -81.8, 28.1 ],
      [ -81.8, 28.3 ], [ -82.0, 28.3 ], [ -82.0, 28.1 ]]]
  },
  "properties": {
    "cellId": "cell-123",
    "observedAt": "2026-11-30T23:05:00Z",
    "validTo": "2026-11-30T23:35:00Z",
    "hazardType": "convective",
    "reflectivityDbz": 52,
    "minAltFt": 0,
    "maxAltFt": 45000
  }
}
```

The decoder service is expected to:

1. download the latest MRMS GRIB2 product;
2. decompress and decode reflectivity;
3. crop to Florida;
4. threshold meaningful reflectivity;
5. cluster neighboring pixels;
6. assign persistent `cellId` values;
7. produce polygon GeoJSON.

Keep the decoder endpoint bound to localhost unless authentication and a
rate limit are configured.

## Verification metrics

Each nowcast response can expose:

- sample count;
- mean position error;
- maximum position error;
- projected track count;
- corroborated track count.

These metrics support transparent evaluation: a low-confidence or
single-snapshot track is not presented as a confident storm forecast.
