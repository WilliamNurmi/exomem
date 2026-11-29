# Last.fm listening history

Last.fm scrobbles record the time a user started listening, the artist, the track and, when available, the album. A listener can accumulate history across players and streaming services. The timestamp and track identify a listen even when its playback duration and device are unknown. [Last.fm scrobbling](https://www.last.fm/api/scrobbling)

## Get the export

Enter your Last.fm username in Last.fm Stats, let all pages of history load, then choose its dataset export in JSON or CSV format. Keep the downloaded filename beginning with `lastfmstats-`. Place the file in the Last.fm source directory and run `pnpm ingest:lastfm`. The importer runs offline with respect to Last.fm and takes the username from the file contents. Use `--source-dir` to select a file or directory and `--dry-run` to preview the sync. [Last.fm Stats](https://lastfmstats.com/) · [Exporter source](https://github.com/felhag/lastfm-stats-web)

An invented JSON dataset follows.

```json
{"username":"demo","scrobbles":[{"artist":"Robin Halden","track":"Paper Moons","album":"Winter Garden","date":1577880000000}]}
```

The equivalent semicolon-delimited CSV uses UTC epoch milliseconds. AlbumId is optional.

```csv
Artist;Album;AlbumId;Track;Date#demo
Robin Halden;Winter Garden;;Paper Moons;1577880000000
```

## Read a listening timeline

Use `list_records` with `sourceKeys: ["lastfm"]`, a date range and ascending time order, or search by track, artist or album. Overlapping downloads for one username share records, and a shorter export preserves earlier scrobbles. Distinct scrobbles at the same timestamp in an export keep separate records. Each version links to its raw dataset. The same listen can also appear in another service’s export. Choose a source when computing listening totals.
