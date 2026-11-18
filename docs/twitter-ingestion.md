# Twitter/X Ingestion

Twitter ingestion accepts an official Twitter/X archive ZIP with:

- `Your archive.html`
- `data/README.txt`
- `data/manifest.js`
- manifest-declared YTD datasets for:
  - `account`
  - `profile`
  - `tweets`
  - `noteTweet`
  - `like`
  - `directMessages`
  - `directMessagesGroup`
  - `messageEvent`
  - `follower`
  - `following`
  - `block`
  - `mute`
  - `screenNameChange`
  - `verified`
  - `phoneNumber`
  - `emailAddressChange`

The loader is manifest-driven. It parses:

- `window.__THAR_CONFIG = {...};`
- `window.YTD.<dataset>.partN = [...];`

## Canonical mappings

- `sources.key = twitter`
- `collections.collection_type_key = twitter_dm_conversation`
- `records.record_type_key = twitter_tweet`
- `records.record_type_key = twitter_note_tweet`
- `records.record_type_key = twitter_like`
- `records.record_type_key = twitter_dm_message`
- `records.record_type_key = twitter_dm_event`
- `records.record_type_key = twitter_dm_transcript`
- `record_relations.relation_type_key = reply_to`

Phase-1 scope:

- authored tweets and replies
- note tweets
- likes
- direct-message conversations
- group DMs and structural DM events
- locally archived tweet and DM media
- follower/following/block/mute sidecars as identity-enrichment evidence only

Deferred:

- bookmarks/API delta sync
- Grok
- ads and audit datasets
- deleted/community tweet variants outside the baseline archive path

## Chunking

- `twitter_tweet`, `twitter_note_tweet`, and `twitter_like` use shared document chunking:
  - `document_atomic`
  - `document_window`
- `twitter_dm_transcript` uses Messenger-style DM window chunking:
  - `message_window`

## Media path convention

Media assets stored inside the custody ZIP use:

- `MediaAsset.storagePath = zip://<absolute-archive-path>#<archive-entry-path>`

Examples:

- `zip:///abs/path/twitter.zip#data/tweets_media/2001-photo.jpg`
- `zip:///abs/path/twitter.zip#data/direct_messages_media/5001-photo.jpg`

Local archive media matching:

- tweet media: `data/tweets_media/<tweet_id>-<basename>`
- direct DM media: `data/direct_messages_media/<message_id>-<basename>`
- group DM media: `data/direct_messages_group_media/<message_id>-<basename>`

## Validation SQL

Counts by record type:

```sql
SELECT record_type_key, COUNT(*)
FROM records r
JOIN sources s ON s.id = r.source_id
WHERE s.key = 'twitter'
GROUP BY record_type_key
ORDER BY record_type_key;
```

DM collection counts:

```sql
SELECT collection_type_key, COUNT(*)
FROM collections c
JOIN sources s ON s.id = c.source_id
WHERE s.key = 'twitter'
GROUP BY collection_type_key;
```

Likes with unknown temporal fidelity:

```sql
SELECT COUNT(*)
FROM records r
JOIN sources s ON s.id = r.source_id
WHERE s.key = 'twitter'
  AND r.record_type_key = 'twitter_like'
  AND r.occurred_at IS NULL;
```

Transcript chunk counts:

```sql
SELECT tc.chunk_type_key, COUNT(*)
FROM text_chunks tc
JOIN record_versions rv ON rv.id = tc.record_version_id
JOIN records r ON r.id = rv.record_id
JOIN sources s ON s.id = r.source_id
WHERE s.key = 'twitter'
  AND r.record_type_key = 'twitter_dm_transcript'
GROUP BY tc.chunk_type_key;
```

Linked media assets by modality:

```sql
SELECT ma.modality, COUNT(*)
FROM media_assets ma
JOIN sources s ON s.id = ma.source_id
WHERE s.key = 'twitter'
GROUP BY ma.modality;
```
