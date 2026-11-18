Best overall option (recommended): Telegram Desktop full export (JSON)

Telegram’s official Desktop exporter is the simplest way to get a whole-account dump (account info + contacts + sessions + chats + media references) in a stable, documented format.

Export steps
	1.	Install Telegram Desktop and sign in.
	•	You can’t do a full export from the mobile apps.
	•	On macOS, Privacy International notes you may need the cross‑platform Desktop build from Telegram’s desktop site.
	2.	In Telegram Desktop: Settings → Advanced → Export Telegram data.
	3.	Choose what to include (common choices for “whole account”):
	•	Personal info, contacts, sessions/web sessions, stories/profile pictures, chats (and media).
	4.	Choose JSON output (machine-readable) (optionally also HTML for quick browsing).
	5.	Start export; when done, use “Show My Data” to open the export folder.
	6.	Zip the resulting export folder as the ingestion input artifact.

⸻

Export format (what you’ll ingest)

Folder layout (official)

A full export typically looks like:
	•	result.json (main index + all messages)
	•	export_results.html (human-readable UI)
	•	chats/chat_XX/... (media buckets per chat: photos, videos, voice messages, files, stickers, etc.)
	•	profile_pictures/, stories/, and lists/other_data.json

All media is referenced from JSON by relative paths, e.g. chats/chat_01/photos/photo_...jpg.

Top-level JSON shape (high value fields)

result.json is a “Result” object containing (optionally) things like:
	•	personal_information (user id, phone, names, username, bio)
	•	contacts, frequent_contacts
	•	sessions, web_sessions
	•	other_data (e.g., username/phone changes, IPs, drafts, etc.)
	•	chats and left_chats

Chat + message objects (high value fields)
	•	chats.list[] → each Chat has id, name, type, messages[].
	•	messages[] → each Message has:
	•	id (unique within chat), type (message or service), date + date_unixtime
	•	from, from_id
	•	reply_to_message_id (when present)
	•	text is either a string OR an array mixing strings + entities; text_entities is always entity-shaped.
	•	Media fields like photo, media_type, mime_type, duration_seconds, location_information, poll, etc.

Important implementation note: Telegram warns that user_id / chat id may exceed 32-bit; the schema says they fit within ~52 significant bits (safe for 64‑bit integer/double), but in JS/TS you may still prefer storing as strings to avoid edge cases.

⸻

Limitations / gotchas you should plan around
	1.	Secret Chats are not in the Telegram cloud (device-specific), so a Desktop/cloud export won’t reliably capture them.
	2.	Public groups/channels: exports “will only contain messages sent by the user requesting the export” (i.e., not the full public history).
	3.	Media truncation: if you set media size thresholds/exclusions, media paths can be replaced by warnings instead of actual file references.
	4.	Text parsing: message.text can be a string or an array of mixed primitives + entity objects. Treat text_entities as the “normal form” for indexing/rendering.
	5.	Single-chat export shape differs: if the user exports one chat via the chat menu, the JSON file represents a single Chat object, not the full “Result” wrapper; HTML file name differs too (messages.html).

⸻

Alternative option (best when you need automation): Takeout API (MTProto)

If you want repeatable / incremental / headless exports (e.g., nightly deltas), Telegram provides a Takeout API to export account information programmatically.

Summary of approach
	•	Start a takeout session (account.initTakeoutSession) and wrap calls in invokeWithTakeout.
	•	Fetch dialogs/history/media via MTProto methods (pagination/ranges as needed).
	•	Finish the takeout session (account.finishTakeoutSession).

Practical implementation libraries
	•	Telethon (Python) supports takeout sessions (client.takeout()), specifically to reduce FloodWaits during export-heavy operations.
	•	Pyrogram (Python) also supports takeout sessions (takeout=True) for export workloads.

Tradeoffs vs Desktop export
	•	Pros: automation, better control over paging/ranges, easier to do “delta since last run”.
	•	Cons: you must handle auth (API ID/hash + user login/session), rate limits, and you’ll be producing your own raw format unless you deliberately emulate the Desktop result.json schema.

⸻

Not suitable for whole-account export: Bot API

Telegram’s Bot API is for bots and only delivers messages the bot is allowed to see (private chats with users, channels where it’s a member, etc.), not a user’s full account history.