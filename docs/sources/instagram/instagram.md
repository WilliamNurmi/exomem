# Instagram direct messages

Run `pnpm ingest:instagram` to import direct messages from an Instagram profile’s JSON export. The importer keeps the original ZIPs and creates one collection per conversation, individual message records and a searchable transcript. In Exomem, filter search or collection lists by the source key `instagram`.

## Request and stage the export

1. In Meta Accounts Center, open **Your information and permissions → Export your information → Create export**. Select the **Instagram** profile and choose **Export to device**. Facebook, Instagram and Threads can appear as separate choices. [Meta Accounts Center](https://accountscenter.facebook.com/info_and_permissions/dyi/)
2. Include **Messages**, or keep **All available information** to keep the rest of your archive as well. Set **Date range** to **All time** and **Format** to **JSON**. Choose a media quality and start the export.
3. Download every ZIP part when Meta notifies you. Keep the unchanged parts of one export together in `data/instagram/`. Import a later download from a separate folder with `pnpm ingest:instagram --source-dir=/path/to/export`.
4. Run `pnpm ingest:instagram --dry-run` to inspect the import counts or `pnpm ingest:instagram` to import and embed the transcripts.

## Export structure

A full export can include connections, personal information, login and security information, preferences, ads, logged activity and media. The importer reads numbered thread pages under `your_instagram_activity/messages/<category>/<thread>/` and checks the optional Instagram profile file for the account owner's display name. Other sections and binary media stay in the ZIP. A Facebook export uses a separate message root. [Messenger export format](../facebook/facebook-messenger.md)

An invented example from `your_instagram_activity/messages/inbox/example_10000000000101/message_1.json` illustrates the layout.

```json
{
  "title": "Map club",
  "thread_path": "inbox/example_10000000000101",
  "participants": [{ "name": "Robin Halden" }, { "name": "Maya Lindqvist" }],
  "is_still_participant": true,
  "magic_words": [],
  "messages": [
    {
      "sender_name": "Maya Lindqvist",
      "timestamp_ms": 1700000000000,
      "content": "I found the blue map.",
      "reactions": [{ "reaction": "👍", "actor": "Robin Halden", "timestamp": 1700000100 }]
    }
  ]
}
```

- **Threads and pages.** Inbox and message requests use the same page shape. A request can carry `is_pending` and a group can carry `joinable_mode`. A thread folder ends in a numeric ID or consists entirely of digits. Numbered pages contain reverse-chronological messages. The transcript uses the enclosing event's millisecond timestamp.
- **Events.** Text, shared captions and shared links are searchable. Shares can also identify the original owner or shared profile. Reactions include the actor and reaction, calls can carry a duration, and attachments in `photos`, `videos` and `audio_files` can carry a local URI and a creation timestamp in seconds. Events without searchable text still have individual records.
- **Provenance.** Every message version links to the exported message object and the full page. The message raw item identifies the page and array index. Original text, unknown fields and media references remain available even when normalized text differs.
- **Re-exports.** Pages can shift and a thread can move from requests to the inbox. The importer uses the numeric thread ID, message time and event content to match observations. Changed reactions update the existing message. Without a native message ID, edited text can create a second observation and identical same-time events can only be distinguished by occurrence. Earlier messages remain in the transcript after a shorter export.
- **People.** Sender and participant names are scoped to Instagram. The optional profile file can identify the owner by display name. Equal display names within one Instagram export may represent different people.

### Reactions and replies

Import distinct exports oldest first. The original pages preserve reaction arrays, including any source timestamps. Instagram uses the same reaction history as Messenger. Missing actor names remain unknown. A newer comparable list can retire a missing reaction on an intact target when the actor remains identifiable and present. Missing accounts, missing messages, stripped media and exports without comparable reaction data retain the earlier evidence. The reaction summary also works for messages that contain only media. Reactors are identified by the exported label, which may be shared by several accounts. For the documented JSON format, Exomem creates a reply edge only if a supported native target is available. The pages described here supply none.
