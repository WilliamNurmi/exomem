# Spotify listening history

Request **Extended streaming history** on Spotify’s Account Privacy page for the most detailed timeline. **Account data** also includes recent history with minute precision. Download the ZIP and keep it intact. [Spotify’s field guide](https://support.spotify.com/us/article/understanding-your-data/)

Verify the package selection on the account page. If Spotify emails a confirmation link, follow it and verify that the request is in preparation. The later delivery notice opens the download.

Run `pnpm ingest:spotify` with the ZIP in the Spotify source directory. You can also supply extracted history JSON. Use `--source-dir` to select a different directory or `--dry-run` to preview the import. A dry run records a batch and its metrics.

## Organizing exports

For one account, place ZIPs directly in the source directory or retain Spotify’s standard extracted folder names. For multiple accounts, put every export for each account under its own stable top-level directory, using a neutral label such as `first/` or `second/`. Keep each extracted drop’s shards together in a directory of their own. Preserve the account label on future imports, since it determines collection identity. A reissued or renamed ZIP under the same account can overlap earlier downloads.

## History files

Extended exports contain arrays in `Streaming_History_Audio_*.json` and `Streaming_History_Video_*.json`. Legacy `endsong_*.json` audio members use the same extended fields. An invented track row looks like this.

```json
{
  "ts": "2020-01-01T12:00:30Z",
  "ms_played": 30000,
  "master_metadata_track_name": "Paper Moons",
  "master_metadata_album_artist_name": "Robin Halden",
  "master_metadata_album_album_name": "Winter Garden",
  "spotify_track_uri": "spotify:track:10000000000101",
  "skipped": false
}
```

Episode rows use `episode_name`, `episode_show_name` and `spotify_episode_uri`. Audiobook rows can carry `audiobook_title`, `audiobook_chapter_title` and `audiobook_chapter_uri`. Either file family can contain music or spoken-word items. The importer retains zero-duration plays and nullable playback flags. Catalog identifiers, titles and credits can be missing. Unidentified extended plays remain available in the timeline.

Basic exports contain `StreamingHistory_music_*.json`, `StreamingHistory_podcast_*.json`, or older `StreamingHistory0.json` and its numbered shards. An invented podcast row follows.

```json
{
  "endTime": "2020-01-01 12:00",
  "msPlayed": 30000,
  "podcastName": "Garden Radio",
  "episodeName": "A Winter Walk"
}
```

Basic music rows use `artistName` and `trackName`. Both history formats report the UTC **end** of a play. Milliseconds played measure listening duration. The importer retains the timestamp precision and leaves the start time unknown.

## Reading plays

Each account has a Listening History collection. Use `list_records` with `sourceKeys: ["spotify"]`, an `occurredAt` range and ascending time order to reconstruct an evening. The record types are `music_track_play`, `podcast_episode_play`, `audiobook_chapter_play` and `spotify_unidentified_play`. Search catalog titles and credits, then open a hit with `get`. Each version links to the history member and row that support it.

One drop can contain several plays of the same item at the same instant. The importer preserves the greatest multiplicity reported in a single drop, matches exact observations first, and retains older evidence when a later download is shorter. When editions disagree, it prefers the observation with more catalog and playback fields, fills missing details from the other observations, and links the contributing rows. Basic rows match detailed plays by account, UTC minute, item kind, exact title and creator, and duration. Competing matches are counted in import metrics. The original history JSON remains available as raw evidence. Other account-package files stay in the original export.
