Best overall alternative for “whole account” export

Extract from device backups (Android/iOS) and export to structured JSON using WhatsApp-Chat-Exporter. This is the closest you can get today to a complete, one-pass export of all chats + message history + metadata + media pointers (vs per-chat manual exports).

⸻

Export steps (recommended path)

iOS (iPhone/iPad)
	1.	Create a local device backup (Finder on macOS; Apple Devices/iTunes on Windows).
	2.	Extract WhatsApp artefacts from the backup, at minimum:
	•	ChatStorage.sqlite (primary message history DB)
	•	Media folders (images/videos/audio/docs) from the WhatsApp app group container
	3.	Run WhatsApp-Chat-Exporter pointing at the backup to produce:
	•	JSON (single file or per-chat), and/or
	•	HTML transcripts (+ optional media copying).

Android
	1.	Create/refresh a local WhatsApp backup and copy the WhatsApp folders off the device (notably the backups + media).
	2.	Collect inputs:
	•	Backup DB: msgstore.db.crypt14 or msgstore.db.crypt15
	•	Optional but useful: wa.db (contacts, groups, names)
	•	Media directory (exchanged files)
	3.	Decrypt + export using WhatsApp-Chat-Exporter to JSON/HTML.
	4.	If the user has enabled end-to-end encrypted backups, you’ll need their backup secret (password / key) to decrypt CRYPT15 backups.

⸻

Export format (what you get)

Raw artefacts (best for “raw-first” custody)
	•	Android
	•	Encrypted SQLite backup: msgstore.db.crypt14 / msgstore.db.crypt15
	•	Contact/group DB: wa.db
	•	Media folders (images/videos/audio/docs).
	•	WhatsApp’s primary database (msgstore.db) is described as containing message text, calls, and conversation-related details (locations, media filenames, etc.).
	•	iOS
	•	ChatStorage.sqlite in the iTunes/Finder backup (primary message history DB).
	•	Additional iOS-side DBs (contacts/keys) and media folders are also available in the WhatsApp app group container.

Exporter output (ingestion-friendly)

WhatsApp-Chat-Exporter can output:
	•	JSON to a single file (default result.json) or JSON per chat
	•	HTML transcripts
	•	Optional “text export similar to WhatsApp’s official export”
	•	Media copy/move options for output packaging.

⸻

Limitations / gotchas
	1.	WhatsApp’s built-in export is not “whole account”

	•	Export chat is per conversation, and has hard limits:
	•	10,000 latest messages when including media
	•	40,000 messages without media
	•	Only the most recent media is attached (size constrained).

	2.	Backup encryption may block decryption without user-held secrets

	•	WhatsApp offers end-to-end encrypted backups secured by a password or 64‑digit key; WhatsApp and the backup provider can’t read them.
	•	On Android, enabling this can result in CRYPT15 backups and requires a second secret (password/key) not stored plainly in app folders.

	3.	Official APIs aren’t a solution for personal-history export

	•	The WhatsApp Business Platform / Cloud API is for businesses automating messaging with customers, not for bulk-exporting a consumer account’s historic chats.

⸻

Other alternatives considered

A) “Request account info report” (in-app)
	•	Useful for account metadata (settings/devices/groups etc.), typically delivered as a ZIP with HTML/JSON, but it’s not a full chat export.

B) Commercial GUI extraction tools
	•	Example: iPhone Backup Extractor can export WhatsApp data from iPhone backups to PDF/CSV/HTML (good for human reading; often less ideal for structured ingestion vs JSON).

C) Unofficial “linked-device / WhatsApp Web” APIs (third-party)
	•	Example: Whapi.Cloud states it connects via a linked-device session (QR/pairing like WhatsApp Web) and streams events via HTTP/webhooks.
	•	Practically: good for forward capture, but brittle as a “download my entire historical account” mechanism and riskier operationally.

⸻

Practical recommendation for Exomem’s ingestion model

Treat the device backup folder + media as the canonical raw input, and use WhatsApp-Chat-Exporter JSON as the normalised/portable intermediate. This preserves re-ingestion ability while giving you a clean JSON payload to map into Collection/Record/MediaAsset.