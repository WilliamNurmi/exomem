Reality check: what Apple does not offer
	•	No “download all Messages/iMessage” export from iCloud.com: Messages in iCloud is end‑to‑end encrypted and not accessible via a browser.
	•	No server-side content export from Apple: Apple states it doesn’t store iMessage content/attachments and can’t decrypt them.
	•	The Apple “Data & Privacy” download flow (privacy.apple.com) appears not to include Messages (users report there’s no Messages option).
	•	No public API to read a user’s message history (macOS at least; iOS APIs are limited to special cases, not history access).

Implication: A “whole account” export must be device-based (macOS local DB and/or iPhone local backup).

⸻

Best overall option (recommended for Exomem): device-local DB snapshot + attachments

This aligns with Exomem’s “raw-first” principle: keep the highest-fidelity raw artefacts, then normalise.

Option A — Export from macOS Messages database (best if you have a Mac that has synced everything)

What you get (format)
	•	chat.db (SQLite) + Attachments/ (and often StickerCache/) from ~/Library/Messages. The default DB path is ~/Library/Messages/chat.db.

Export steps
	1.	On the Mac, ensure Messages has had time to sync and download history/attachments (practically: leave it online; consider “Keep Messages” set to “Forever” on your devices, otherwise old messages may already be deleted).
	2.	Quit the Messages app (to reduce DB churn).
	3.	Grant Full Disk Access to the tool you’ll use (Terminal / your ingestion binary), otherwise macOS may block access to ~/Library/Messages.
	4.	Create a consistent DB snapshot + copy attachments, e.g.

mkdir -p /path/to/imessage_export_raw
sqlite3 ~/Library/Messages/chat.db ".backup '/path/to/imessage_export_raw/chat.db'"
rsync -a ~/Library/Messages/Attachments /path/to/imessage_export_raw/
rsync -a ~/Library/Messages/StickerCache /path/to/imessage_export_raw/ 2>/dev/null || true

(You can also tar/zip this directory as the “export”.)

Limitations
	•	You only export what’s present locally on that Mac (if Messages retention was set to 30 days/1 year, older history may be gone; if attachments were offloaded/not downloaded, they won’t be present).
	•	Group metadata, tapbacks, replies, stickers, edits etc are all representable in the DB, but require correct parsing (Apple stores some rich text in encoded forms).

⸻

Option B — Export from an iPhone local backup (best if the Mac isn’t fully synced / you want phone as source of truth)

What you get (format)
	•	An iTunes/Finder-style backup directory containing the Messages DB: HomeDomain/Library/SMS/sms.db (SQLite) inside the backup (the file is stored under a hashed filename, but maps to that logical path).

Export steps (official Apple tooling)
	1.	Create a local backup via Finder (macOS) / Apple Devices app / iTunes.
	2.	Decide encryption:
	•	Encrypted backups include additional sensitive datasets (passwords, Wi‑Fi settings, Health, call history).
	•	For messages-only export, encryption is optional, but if you do encrypt, you must keep the password.

For an existing backup run `pnpm export:iphone apple-messages "/path/to/backup"` and
use the printed import command. See [Apple Messages](apple-messages.md#completed-iphone-backups).

Export steps (cross-platform CLI)
	•	Use libimobiledevice’s idevicebackup2 to create a backup on Linux/macOS (useful for headless flows). idevicebackup2 is specifically for creating/restoring iOS backups.

Limitations
	•	If you use iCloud Messages, some older attachments can be offloaded and may not be present in the local dataset/backup unless downloaded. (See iMazing’s warning below; the same underlying limitation applies: if it’s not on-device, extractors won’t get it.)

⸻

Best export tooling (if you want a supported “export directory” automatically): ReagentX imessage-exporter (open source)

If you want a repeatable export command rather than “copy hidden DB files”, this is currently the best-maintained option.

Why this is the best tool choice
	•	Actively maintained; latest release 3.3.2 on 2026‑02‑06.
	•	Supports iMessage feature coverage including iMessage/RCS/SMS/MMS, replies, attachments, tapbacks, stickers, edited messages, etc.
	•	Works on macOS/Linux/Windows; can export from macOS DB or an iOS backup directory; can optionally copy/convert attachments.

Export format it produces
	•	Exports to txt or html and can copy attachments into the export folder.
(For Exomem ingestion, you’ll likely prefer the raw DB snapshot approach; treat imessage-exporter as a helper for users who need a guided export.)

Install (macOS)
	•	cargo install imessage-exporter (recommended); brew install imessage-exporter exists but may lag releases. Prebuilt binaries are available on GitHub releases.

Example commands
	•	macOS DB → HTML + attachments converted:

imessage-exporter -f html -c full


	•	iPhone backup directory → TXT:

imessage-exporter -f txt -p ~/iphone_backup_latest -a iOS -o backup_export


	•	If iOS backup is encrypted, pass the password:

imessage-exporter -f html -p ~/iphone_backup_latest -a iOS -x 'your_password' -o backup_export



These flags and defaults (including default DB path and default output ~/imessage_export) are documented.

Limitations
	•	Output is human-facing (txt/html) rather than a canonical structured interchange format (JSON). For “raw-first + reingestion”, copying the SQLite DB(s) is still the highest-fidelity export.
	•	Attachments may be missing if they are only in iCloud/offloaded/not downloaded.

⸻

Commercial alternative (good UX, less control): iMazing

Useful if you want “any user can click Export” and you can ingest CSV/PDF/text.

Export formats
	•	PDF, text, Excel/CSV, and a forensic/eDiscovery format (RSMF) are supported.

Notable limitation
	•	With iCloud Messages enabled, older attachments may be offloaded and become unavailable; iMazing will show a placeholder for missing attachments.

⸻

Recommendation for Exomem (pragmatic)
	1.	Primary supported export: a zipped folder containing:
	•	chat.db snapshot (macOS) and Attachments/ (+ StickerCache/ if present).
This matches “raw-first” and preserves maximum metadata and reingestion capability.
	2.	Secondary supported export: iPhone local backup directory (Finder/iTunes or idevicebackup2), from which you ingest sms.db (+ attachments if present).
	3.	Optional helper: document imessage-exporter as the “one command” way to produce a user-friendly export folder, especially for iOS backups and non-macOS environments.