# Google Maps Timeline

Run `pnpm ingest:google-maps --input-path=path/to/Timeline.json` to import a phone export. For a legacy Takeout ZIP, unpack it and pass its Location History directory. The importer reads JSON recursively and skips the account's Settings.json. The default input directory is `$DATA_DIR/google-maps/`. Add `--dry-run` to see the file, observation and distinct point counts before importing.

On Android, open Settings → Location → Location services → Timeline → Export Timeline data. On iPhone, open Google Maps → profile → Settings → Location & Privacy → Export Timeline data, then save the JSON to Files. [Android instructions](https://support.google.com/maps/answer/6258979?co=GENIE.Platform%3DAndroid&hl=en) · [iPhone instructions](https://support.google.com/maps/answer/6258979?co=GENIE.Platform%3DiOS&hl=en)

## Phone exports

Android exports can contain both device positions and timestamped points along a Timeline path. The position's timestamp identifies when the device recorded it. [Android format reference](https://github.com/eartharoid/google-timeline-to-exiftool#extracted-data)

```json
{
  "rawSignals": [
    { "position": { "LatLng": "12.25°, -24.5°", "timestamp": "2025-01-01T10:00:00Z", "accuracyMeters": 10 } }
  ],
  "semanticSegments": [
    { "timelinePath": [{ "point": "12.5°, -24.75°", "time": "2025-01-01T10:05:00Z" }] }
  ]
}
```

The iPhone export is a list of segments. A path point's minute offset is measured from its segment's start instant. The example point was recorded at 10:05 UTC. [iPhone format example](https://support.google.com/maps/thread/283700209?hl=en)

```json
[
  {
    "startTime": "2025-01-01T12:00:00+02:00",
    "endTime": "2025-01-01T12:30:00+02:00",
    "timelinePath": [{ "point": "geo:12.5,-24.75", "durationMinutesOffsetFromStartTime": "5" }]
  }
]
```

## Legacy Takeout

The raw history file stores integer coordinates in ten-millionths of a degree. A position carries either an ISO timestamp or an older Unix millisecond timestamp. [Records.json format](https://locationhistoryformat.com/reference/records/)

```json
{
  "locations": [
    { "latitudeE7": 122500000, "longitudeE7": -245000000, "timestampMs": "1735725600000" }
  ]
}
```

Monthly `timelineObjects` files can include timestamped `simplifiedRawPath.points` under activity segments or visits, including child visits. It also reads timed parking positions marked `FROM_RAW_LOCATION`. The importer reads `timelineEdits[].rawSignal.signal.position` when an edit contains a recorded position. [Monthly file format](https://locationhistoryformat.com/reference/semantic/) · [Timeline Edits format](https://locationhistoryformat.com/reference/timeline-edits/)

## Reading the results

Each distinct UTC millisecond and coordinate pair becomes one `location_fix` within the `google_maps` source. Repeated imports attach each contributing file to the existing record. Different coordinates at the same time remain separate. The original JSON preserves any finer timestamp precision, accuracy, altitude, motion estimates, inferred places, trip endpoints and untimed waypoints. An export containing only inferred visits can yield zero points and still be stored in full.

Use MCP `list_records` with `filter.sourceKeys: ["google_maps"]` and a `filter.location.capturedAt` range. Open a result with `get` and `include.locations` for the coordinates or `include.rawProvenance` for the original file checksums.
