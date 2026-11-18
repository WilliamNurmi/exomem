# Location data

Raw GPS history exported from the "Location Log" iOS application goes to `data/location/`.

## Files

The exporter typically produces a JSON file named like:

`LocationLog <end-date> to <start-date>.json`

Treat the filename as source metadata only; ingest should rely on per-row timestamps.

## JSON structure (sanitized example)

```jsonc
{
  "latitude": 12.345678,
  "longitude": 23.456789,
  "date": "2025-01-01T12:00:00+00:00",
  // "horizontal_accuracy": 5.0,
  // "vertical_accuracy": 8.0,
  // "speed": 0.48
}
```

## Implications for the unified data model

Required columns

1. `timestamp` (UTC)
2. `latitude` (double)
3. `longitude` (double)
4. `source` = "LocationLog"

Optional columns

- `horizontal_accuracy` (metres)
- `vertical_accuracy` (metres)
- `speed` (m/s)

Records should be stored as a time-series that can later be aggregated into trajectories or stay-points and cross-referenced with other media captured in the same timeframe.
