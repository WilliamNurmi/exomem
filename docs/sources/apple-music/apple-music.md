# Apple Music listening history

## Export the Music library on a Mac

Run `pnpm export:apple-music`. If macOS asks whether the terminal can control Music, allow it. The exporter reads the active library and saves a snapshot under `$DATA_DIR/apple-music` (default `data/apple-music`). It reports the number of library tracks and how many have listening evidence. The snapshot contains only those tracks’ catalog fields, persistent identifiers, play counts and last-played dates. Repeating an unchanged export produces the same filename.

Music exposes a cumulative play count and, when available, the most recent play date. It can hold tracks that have never been played. A snapshot with zero played tracks is a valid export. These counters can come from a synced library. They do not identify the playback device. [Apple’s media-item reference](https://developer.apple.com/documentation/ituneslibrary/itlibmediaitem)

An invented snapshot with one played track follows.

```json
{
  "format": "apple_music_library_v1",
  "libraryId": "1000000000000001",
  "libraryTrackCount": 2,
  "tracks": [
    {
      "trackId": "1000000000000002",
      "title": "Paper Moons",
      "artist": "Robin Halden",
      "album": "Winter Garden",
      "playCount": 3,
      "lastPlayedAt": "2020-01-01T12:03:00.000Z"
    }
  ]
}
```

Purchased music may prompt for computer authorization. Choose **Account → Authorizations → Authorize This Computer** in Music and use the account that purchased the track. Local audio you own can be added by dragging the file into Music and played without a subscription. Catalog streaming requires an active subscription or trial. [Apple’s authorization guide](https://support.apple.com/en-us/118292) · [Adding music on Mac](https://support.apple.com/guide/music/mus0f01bdce4/mac)

## Request account playback activity

Sign in to Apple’s Data and Privacy portal, choose **Request a copy of your data**, select **Apple Media Services information**, and complete the request. Apple emails when the download is ready. Place all downloaded parts in the Apple Music source directory. The importer reads supported files inside the Apple Media Services ZIP, including an inner Apple Media Services ZIP. It also accepts extracted files. Use exports for one Apple account per Exomem database so companion files without account identifiers can be matched reliably. Availability depends on the activity Apple retained for the account. [Apple Data and Privacy](https://privacy.apple.com/) · [Apple Music and privacy](https://www.apple.com/legal/privacy/data/en/apple-music/)

An invented event follows.

```csv
Event ID,Event Type,Event Start Timestamp,Event End Timestamp,Play Duration Milliseconds,Song Name,Artist Name,Album Name,End Reason Type
10000000000101,PLAY_END,2020-01-01T12:00:00Z,2020-01-01T12:03:00Z,180000,Paper Moons,Robin Halden,Winter Garden,NATURAL_END_OF_TRACK
```

A play record represents a playback segment. The importer reads play-end events, including skips and pauses. Start markers, lyric displays, failed loads and scrub-end rows remain in the raw CSV. The reported duration describes listening time. Start, end and event timestamps are used when supplied. Companion files can supply missing artist and album fields. The importer matches catalog identifiers and considers title, album, artist and reported playback day/hour when resolving a title. Conflicting credits stay unresolved. Raw files that supply a credit link to the resulting record.

### Companion files

| Apple file | Information retained |
| --- | --- |
| Play History Daily Tracks CSV | One daily summary per track with the reported play count, skip count, duration and hours. The date has day precision. |
| Track Play History and Recently Played Tracks CSV | Track descriptions and references for matching. Reported counts and last-played times produce separate account summaries. |
| Library Tracks JSON or CSV | Title, artist, album and catalog identifiers for matching, plus a summary when the library reports listening evidence. |
| Recently Played Containers, Top Content and Play Statistics CSV | Searchable summaries with the report's own labels and values. A reported playback date provides the timeline position when present. |

An invented daily row follows.

```csv
Date Played,Hours,Track Identifier,Track Description,Play Count,Skip Count,Play Duration Milliseconds,End Reason Type
20200101,"12, 18",10000000000101,Robin Halden - Paper Moons,3,0,540000,NATURAL_END_OF_TRACK
```

A library entry for the same catalog item can contain `{"Title":"Paper Moons","Artist":"Robin Halden","Album":"Winter Garden","Apple Music Track Identifier":10000000000101}`. The account's library file is an array of entries.

Use `apple_music_daily_track_summary` for reported totals by track and date. Its midnight timestamp is a date index for range queries. The reported hours belong to the whole summary. When any contributing report omits its hours, the listed hours are partial and matching can use the entire date. The summary identifies how many detailed segments match that track and day. Disjoint hours and different reported categories, such as different end reasons, can be combined across downloads. When reports overlap, the importer chooses the largest total supported by disjoint reports for each of plays, skips and listening duration. Each metric records whether its coverage is partial, in which case its value is a lower bound. Use the daily total once wherever it exists. Playback segments provide timing and can include pauses, so their count can differ from Apple's play count. Use `apple_music_account_track_summary` for the account export’s track or container counters. Each distinct observed last-played date or count is preserved. Those counters may span many days and overlap other history files.

## Ingest and retrieve history

Use `apple_music_report_summary` for aggregate report rows, including album or playlist counts and rankings. Each summary links to the original row's CSV. A report can overlap the more detailed track history.

Run `pnpm ingest:apple-music` or pass `--source-dir` with a directory or a single supported file. Add `--dry-run` to preview the changes. A dry run writes batch metrics. Each imported version links back to its source export. Re-importing the same files preserves record and version identities. Earlier observations survive a shorter export.

Use `list_records` with `sourceKeys: ["apple_music"]`. Filter by `music_track_play` for account playback events. Filter by `apple_music_library_play_summary` for cumulative library counts. Each distinct count and last-played date observed for a track has its own summary. Use the count on a single summary when reporting a track’s total. Adding counts across snapshots would count earlier plays repeatedly. A positive count with an unknown date remains undated. Search by title, artist or album to find matching records across history types.
