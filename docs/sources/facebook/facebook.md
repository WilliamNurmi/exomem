# Facebook export (source overview)

This directory contains Meta/Facebook data-export ZIP archives (`data/facebook/*.zip`).

For ingestion and schema management, the export is split into two logical source keys:

1. `facebook_account`: all non-Messenger account/activity export data.
2. `facebook_messenger`: Messenger-specific export data under `your_facebook_activity/messages/**`.

This file is the parent source description and primarily documents the `facebook_account` format.
Messenger-specific details are documented in `docs/sources/facebook/facebook-messenger.md`.

## Core metadata archive detection (current ingestion behavior)

When multiple ZIP archives are present, the current Messenger ingestion identifies the core metadata archive using archive-entry signatures, not ZIP filename patterns.

Briefly:

- Scan all `*.zip` files in the source directory.
- Select archives containing `message_*.json` in a supported conversation folder under `your_facebook_activity/messages/`.
- Require exactly one matching archive; zero or multiple matches are treated as ingestion errors.
- Validate required Messenger root files exist in that archive:
  - `your_facebook_activity/messages/messaging_settings.json`
  - `your_facebook_activity/messages/your_chat_settings_on_web.json`
  - `your_facebook_activity/messages/information_about_your_devices.json`
  - `your_facebook_activity/messages/secret_conversations.json`

In a split export this rule identifies the single JSON-metadata archive; the remaining archives carry media.

Note: this deterministic selection is currently implemented in the Messenger ingester. A dedicated `facebook_account` ingester has not yet been added.

Non-Messenger account format details for source key `facebook_account`:

## Scope of the account-data archive

The non-Messenger JSON subset:

- all non-Messenger files are JSON files
- root sections:
  - `your_facebook_activity/`
  - `preferences/`
  - `logged_information/`
  - `security_and_login_information/`
  - `personal_information/`
  - `connections/`
  - `ads_information/`
  - `apps_and_websites_off_of_facebook/`

## High-level module map

### `your_facebook_activity/`

Examples:

- `posts/` (`your_posts__check_ins__photos_and_videos_1.json`, `album/*.json`, `your_videos.json`)
- `groups/` (`your_groups.json`, `group_posts_and_comments.json`, `your_group_messages/*.json`)
- `facebook_marketplace/` (`conversations_you_had_as_a_buyer.json`, `settings.json`)
- `events/`, `pages/`, `facebook_payments/`, `stories/`, `saved_items_and_collections/`, `comments_and_reactions/`

### `preferences/`

Examples:

- `preferences/preferences/privacy_settings.json`
- `preferences/feed/feed.json`
- `preferences/memories/settings.json`

### `logged_information/`

Examples:

- `location/device_location.json`
- `interactions/recently_viewed.json`
- `search/your_search_history.json`
- `notifications/notifications.json`

### `security_and_login_information/`

Examples:

- `logins_and_logouts.json`
- `where_you're_logged_in.json`
- `recognized_devices.json`
- `ip_address_activity.json`

### `personal_information/`

Examples:

- `profile_information/profile_information.json`
- `profile_information/contact_info.json`
- `other_personal_information/emails_we_sent_you.json`

### `connections/`

Examples:

- `friends/your_friends.json`
- `friends/sent_friend_requests.json`
- `followers/who_you've_followed.json`

### `ads_information/`

Examples:

- `ad_preferences.json`
- `advertisers_you've_interacted_with.json`
- `messenger_threads_you_started_by_clicking_on_an_ad.json`

### `apps_and_websites_off_of_facebook/`

Examples:

- `your_apps.json`
- `connected_apps_and_websites.json`
- `your_activity_off_meta_technologies.json`

## JSON archetypes

### 1) DSAR card envelope

Most common shape:

```json
{
  "media": [],
  "label_values": [
    { "label": "...", "value": "..." },
    { "label": "...", "timestamp_value": 1700000000 },
    { "label": "...", "vec": [ { "value": "..." } ] },
    { "label": "...", "dict": [ ... ] }
  ],
  "fbid": "..."
}
```

Notes:

- `label_values` is heterogeneous and must be treated as semi-structured payload.
- leaf fields inside items can be `value`, `timestamp_value`, `vec`, `dict`, `title`, `href`.

### 2) Domain object wrapper (`*_v2`, `*_v3`, etc.)

Examples:

- `connections/friends/your_friends.json`:
  - root key `friends_v2`
  - array entries with fields like `name`, `timestamp`
- `security_and_login_information/logins_and_logouts.json`:
  - root key `account_accesses_v2`
  - array entries with `action`, `timestamp`, `site`, `ip_address`

### 3) Root array documents

Many files are arrays at root with object items.

Examples:

- `your_facebook_activity/messages/information_about_your_devices.json`
- `your_facebook_activity/messages/your_end-to-end_encryption_enabled_messenger_device.json`

### 4) Special case: group message containers

`your_facebook_activity/groups/your_group_messages/*.json`:

```json
{
  "thread_name": "...",
  "messages": []
}
```

These `messages` arrays can be empty.

## Timestamp and encoding notes

- Many non-Messenger files use epoch seconds (`timestamp`).
- Messenger thread files use `timestamp_ms` (milliseconds); see `docs/sources/facebook/facebook-messenger.md`.
- Text fields contain mojibake in multiple files (example pattern: `\u00c3\u00b6`).
  - Ingestion should preserve raw text and run a post-processing normalization step for display/search quality.

## Format drift checks for new exports

When validating a newly downloaded Facebook export, flag and review changes if any of the following occur:

- major root sections are missing/renamed (for example `your_facebook_activity`, `preferences`, `logged_information`, `security_and_login_information`)
- new top-level JSON archetypes appear beyond the 4 patterns documented above
- previously wrapper-based files (`*_v2`, `*_v3`) change root key naming or container type (object vs array)
- timestamp field granularity changes (seconds vs milliseconds) in established non-Messenger entities
- DSAR card envelope fields change (for example `label_values` replaced or significantly reshaped)

## Source mapping summary

- `facebook_account`: all export paths except Messenger conversation payloads.
- `facebook_messenger`: `your_facebook_activity/messages/**` (documented in `docs/sources/facebook/facebook-messenger.md`).
