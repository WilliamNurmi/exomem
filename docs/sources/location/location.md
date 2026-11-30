# Location history

Export a time range from Location Log as JSON or GPX. Place the original files in `$DATA_DIR/location/` and run `pnpm ingest:location`. Use `--input-path=path/to/export.gpx` for a single file, or pass a directory to import its immediate JSON and GPX files together. Use `--dry-run` to inspect the planned changes.

## Completed iPhone backups

If the local phone backup includes the Location Log app database, run
`pnpm export:iphone location "/path/to/backup"` on that computer. Enter any backup password
in the local terminal prompt. The exporter retains the original SQLite files and a checksum
inventory, validates the database with its sidecars, and writes a JSON export. It truncates
Apple epoch timestamps to milliseconds and checks each against the stored local calendar and
UTC offset. Use the printed `pnpm ingest:location --input-path=...` command. The app's JSON
or GPX export is also suitable when the database is absent.

## Location Log JSON

Each object in the top-level array supplies a latitude, longitude and timestamp with an explicit offset. The importer converts `dateAndTimeUTC` to a UTC instant. The original export retains any separate local date, clock and timezone fields.

```json
[
  {
    "latitude": 12.25,
    "longitude": -24.5,
    "dateAndTimeUTC": "2025-01-01T12:00:00+0200",
    "year": 2025,
    "month": 1,
    "day": 1,
    "timeZone": "+0200"
  }
]
```

## GPX tracks

Each GPX 1.1 track point supplies decimal coordinates and an offset-bearing time. A file can contain several tracks and segments.

```xml
<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="Example">
  <trk><trkseg><trkpt lat="12.25" lon="-24.5">
    <time>2025-01-01T10:00:00Z</time>
  </trkpt></trkseg></trk>
</gpx>
```

## Reading the timeline

The examples above describe one observation. Matching UTC instants and coordinates share a `location_fix` record. Each contributing export remains available through raw provenance. Shorter or overlapping exports preserve previously imported fixes.

Use MCP `list_records` with `filter.sourceKeys: ["location_log"]` and `filter.location.capturedAt` to browse a time range. Open a result with `get` and `include.locations` for its coordinates. Use `include.rawProvenance` for the checksums of its source files.
