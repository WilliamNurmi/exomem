# Twitter/X official account archive

This directory contains official X account archive ZIP files (`data/twitter/*.zip`). The archive is X-branded, but most machine-readable filenames still use legacy `twitter` terminology.

This document covers only the official account archive described in `docs/sources/twitter/export-options.md`.

All identifiers, usernames, display names, locations, and exact timestamps in example snippets below are intentionally redacted.

## Archive identity

- file: one official account archive ZIP under `data/twitter/`
- archive generation date and the `isPartialArchive` flag: in `data/manifest.js`
- root file: `Your archive.html`

## Archive layout

- `Your archive.html`
  - browser renderer for the archive
  - official `README.txt` says the renderer shows only a subset of the data
- `assets/**`
  - static web-app bundle for the renderer
  - large and not authoritative source data
- `data/README.txt`
  - official human-readable file descriptions
- `data/manifest.js`
  - authoritative archive inventory with file counts and media-directory references
- `data/*.js`
  - machine-readable payload files
- `data/*_media/`
  - local media folders referenced by some payloads

Practical ingestion rule:

- treat `data/manifest.js` as the discovery/index file instead of hardcoding one fixed filename set

## JS envelope conventions

Most data files are JavaScript assignments, not raw JSON files:

```js
window.YTD.<dataset>.partN = [ ... ];
```

Examples:

- `window.YTD.tweets.part0`
- `window.YTD.like.part0`
- `window.YTD.direct_messages.part0`

`manifest.js` uses a different root object:

```js
window.__THAR_CONFIG = { ... };
```

Notes:

- root payloads are arrays
- most rows are single-key wrapper objects such as `{ tweet: {...} }`
- numeric identifiers are usually string-serialized
- the wrapper format is multipart-capable (`part0`, `part1`, ...)
  - ingestion should not assume there is only one part per dataset
- timestamp formats vary by dataset
  - tweets use legacy Twitter `created_at` strings
  - DMs, note tweets, Grok, and account-history sidecars mostly use ISO timestamps

## Data modules

Any module can be empty or missing in a given archive; `data/manifest.js` says what is there.

Core social-memory modules:

- `tweets.js`
- `tweet-headers.js`
- `tweets_media/`
- `note-tweet.js`
- `like.js`
- `direct-messages.js`
- `direct-message-headers.js`
- `direct-messages-group.js`
- `direct-message-group-headers.js`
- `direct_messages_group_media/`
- `follower.js`
- `following.js`
- `account.js`, `profile.js`, `phone-number.js`, `email-address-change.js`, `verified.js`

Secondary modules:

- `grok-chat-item.js` and `grok_chat_media/`
- `community-note-rating.js`
- `block.js`
- `mute.js`
- `ip-audit.js`
- `device-token.js`
- `ni-devices.js`
- `key-registry.js`
- `message-event.js`
- `personalization.js`
- `ad-*.js`, `ads-revenue-sharing.js`

Further modules, not covered by the schema sections below:

- `community-tweet.js`
- `deleted-tweets.js` / `deleted-tweet-headers.js`
- `direct_messages_media/`
- `moment.js`, `moments_media/`, `moments_tweets_media/`
- `spaces-metadata.js`
- `audio-video-calls-in-dm*.js`
- `lists-*.js`
- several Periscope/article/catalog/app stubs

Bookmarks:

- bookmarks should not be assumed to exist in official archives
- if bookmarks matter, use the separate API supplement path documented in `export-options.md`

## Core schema sections

### 1) Account and profile metadata

`data/account.js`:

```json
[
  {
    "account": {
      "email": "...",
      "createdVia": "oauth:<client_id>",
      "username": "<current_username>",
      "accountId": "<account_id>",
      "createdAt": "<ISO timestamp>",
      "accountDisplayName": "<display_name>"
    }
  }
]
```

`data/profile.js`:

```json
[
  {
    "profile": {
      "description": {
        "bio": "...",
        "website": "",
        "location": "<location string>"
      },
      "avatarMediaUrl": "https://pbs.twimg.com/profile_images/..."
    }
  }
]
```

Related identity/history sidecars:

- `phone-number.js`
- `email-address-change.js`
- `screen-name-change.js`
- `verified.js`
- `verified-organization.js`
- `account-creation-ip.js`
- `account-timezone.js`

### 2) Tweets

`data/tweets.js` is an array of `{ tweet: ... }` objects.

Tweet fields include:

- `id`, `id_str`
- `created_at`
- `full_text`
- `source` (HTML anchor string, not a plain client name)
- `lang`
- `entities`
- `display_text_range`
- `favorite_count`, `retweet_count`
- `retweeted`, `favorited`, `truncated`
- `in_reply_to_status_id(_str)`
- `in_reply_to_user_id(_str)`
- `in_reply_to_screen_name`
- `edit_info`

Important notes:

- tweet rows carry `edit_info`

- `created_at` uses legacy Twitter date strings, not ISO timestamps
- numeric-looking fields are usually serialized as strings
- array order is not safe as a canonical chronological ordering
  - it is mostly recent-first, but out-of-order jumps occur
  - use `created_at` plus tweet id for deterministic ordering instead of array index
- `tweet-headers.js` mirrors the tweet set with a reduced header schema:
  - `tweet_id`
  - `user_id`
  - `created_at`

### 3) Note tweets

`data/note-tweet.js` is separate from `tweets.js` and uses a different schema:

```json
[
  {
    "noteTweet": {
      "noteTweetId": "...",
      "createdAt": "<ISO timestamp>",
      "updatedAt": "<ISO timestamp>",
      "lifecycle": { "name": "Active", "...": "..." },
      "core": {
        "text": "...",
        "urls": [],
        "mentions": [],
        "hashtags": [],
        "cashtags": []
      }
    }
  }
]
```

Note:

- regular rows have lifecycle `Active`

Ingestion implication:

- treat note tweets as a separate authored-post subtype, not as the same raw schema as classic tweets

### 4) Likes

`data/like.js` uses a thin schema:

```json
[
  {
    "like": {
      "tweetId": "...",
      "fullText": "...",
      "expandedUrl": "https://twitter.com/i/web/status/..."
    }
  }
]
```

Important limitation:

- the archive sample preserves liked tweet id/text/url, but no explicit like timestamp
- treat likes as valuable relationship data with weak temporal fidelity unless another archive revision adds timestamps

### 5) Direct messages

Both one-to-one and group DMs use the same top-level wrapper shape:

```json
[
  {
    "dmConversation": {
      "conversationId": "...",
      "messages": [ ... ]
    }
  }
]
```

#### One-to-one DMs: `direct-messages.js`

Notes:

- one-to-one conversations carry `messageCreate` events
- their media, when exported, is in `direct_messages_media/`

`messageCreate` fields:

- `id`
- `senderId`
- `recipientId`
- `createdAt`
- `text`
- `urls`
- `mediaUrls`
- `reactions`
- `editHistory`

Conversation id shape:

- one-to-one ids are hyphen-joined account ids, for example `<participant_id>-<participant_id>`

#### Group DMs: `direct-messages-group.js`

Important chunking behavior:

- the same group `conversationId` can appear in multiple top-level array items
- a long conversation spans several chunks
- within each chunk, messages/events are newest-first
- chunk order in the top-level array tends to be newest-to-oldest for a given conversation, but ingestion should rely on timestamps and ids, not chunk index alone

Event variants:

- `messageCreate`
- `participantsJoin`
- `participantsLeave`
- `conversationNameUpdate`
- `joinConversation`

Header sidecars:

- `direct-message-headers.js`
- `direct-message-group-headers.js`

These mirror the same conversation/chunk structure but are lossy:

- `messageCreate` is reduced to ids/senders/timestamps
- structural events are preserved with only minimal fields
- `direct-message-group-headers.js` is not a full structural mirror of the main group DM file
  - it drops `conversationNameUpdate` events that are present in `direct-messages-group.js`

DM event sidecar normalization:

- `message-event.js` uses different `conversationId` forms than the main DM exports
- one-to-one rows use colon-separated ids, for example `<participant_id>:<participant_id>`
- group rows use a `g<conversation_id>` prefix
- ingestion should normalize these forms before joining `message-event.js` back to the main DM conversation ids

### 6) Media linkage rules

Local media folders:

- `tweets_media/`
- `direct_messages_group_media/`
- `profile_media/`
- `grok_chat_media/`

Sample counts and extensions:

- tweets media: jpg, png, mp4
- group DM media: jpg, png, mp4
- Grok media: jpg
- profile media: jpg

Filename convention:

- tweet media files start with the parent tweet id, for example `<tweet_id>-...jpg`
- group DM media files start with the parent message id, for example `<message_id>-...jpg`
- multiple local media files can belong to the same parent record

DM payload note:

- DM `mediaUrls` point to remote `ton.twitter.com` / `video.twimg.com` URLs
- the local archive match is derived from the filename prefix, not from a direct local path field inside the JSON

### 7) Social graph and moderation lists

Thin wrapper formats:

- `follower.js`: `{ follower: { accountId, userLink } }`
- `following.js`: `{ following: { accountId, userLink } }`
- `block.js`: `{ blocking: { accountId, userLink } }`
- `mute.js`: `{ muting: { accountId, userLink } }`

Important limitation:

- these files preserve ids and intent/user links, but not display names, usernames, or relationship timestamps

### 8) Grok chat items

`data/grok-chat-item.js` is a separate archive stream, not part of DMs.

Schema outline:

- `grokMode`
- `accountId`
- `chatId`
- `createdAt`
- `sender`
- `message`
- `attachments[]` with `mediaId`, `fileName`, `mimeType`, `url`

Ingestion implication:

- if Grok is in scope later, model it as an AI-chat source stream separate from social DMs/posts

## Implications for the unified Exomem model

High-signal canonical mappings for a first ingester:

- Account identity:
  - primary user `Person`
  - `PersonIdentity.externalId = accountId`
  - optional username/display-name/profile-url fields from `account.js` + `profile.js`

- Authored posts:
  - classic tweets from `tweets.js`
  - note tweets from `note-tweet.js`
  - `Record.externalId = tweet id / noteTweetId`
  - preserve reply targets in metadata and/or relations

- Likes:
  - likely separate `Record` or relation-like record type keyed by liked `tweetId`
  - note missing like timestamps

- Direct messages:
  - `Collection` per DM conversation
  - one-to-one conversation ids can use the archive `conversationId` as-is
  - group conversation ids are stable numeric strings and can also be used as-is
  - `Record` per DM event/message using message id where present
  - preserve system events (`participantsJoin`, `participantsLeave`, etc.) as first-class records or structured metadata, not just discarded noise
  - normalize `message-event.js` conversation ids before joining them to the main DM corpus

- Media assets:
  - store local media files from archive folders
  - use filename numeric prefix as the deterministic join key back to parent tweet/message/Grok item

- Raw items:
  - preserve full wrapper object as raw payload because field presence varies substantially across datasets
  - do not coerce numeric-looking strings too early; keep raw JSON untouched for traceability

- Optional logical source split:
  - if the repository source model benefits from separating public/account activity from messaging activity, this one raw archive can later be represented as two logical sources such as `twitter_account` and `twitter_dm`

## Format drift checks for new exports

When validating a newly downloaded official archive, flag and review changes if any of the following occur:

- `manifest.js` is missing, stops using `window.__THAR_CONFIG`, or no longer lists authoritative dataset counts/media directories
- `data/*.js` stop using the `window.YTD.<dataset>.partN = ...` wrapper pattern
- datasets start spanning multiple `partN` files and ingestion still assumes only `part0`
- classic tweet timestamps move away from legacy `created_at` strings or ids stop being string-serialized
- likes gain or lose major fields, especially if timestamps appear/disappear
- DM event type sets change materially beyond the variants listed above
- group DM chunking behavior changes (for example one conversation no longer spans repeated `conversationId` chunks, or messages stop being newest-first within chunk)
- DM header files gain or lose structural event types relative to the full DM files
- `message-event.js` conversation-id normalization rules change relative to the main DM exports
- media filenames stop being prefixed by the parent tweet/message/media id
- bookmark files suddenly appear in the archive; if so, document them explicitly instead of assuming API-only coverage
- non-empty new high-signal datasets appear (for example Spaces, community tweets, deleted tweets, Grok, or future X-specific features) and are not yet mapped

## Scope reminder

This source description is intentionally limited to the official account archive ZIP in `data/twitter`.

Excluded here:

- API v2 supplement exports (bookmarks, delta sync, DM API reads)
- optional public-post backfill beyond normal account-archive coverage
