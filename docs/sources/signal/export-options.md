Recommendation: use Signal Desktop → “Export chat history” (official)

Best fit for Exomem because it’s built-in, cross‑platform, and produces a machine‑readable JSON export of all chats, with an option to include media.

Export steps (Desktop)
	1.	Open Signal Desktop (ensure it’s the device that actually contains the history you want).
	2.	Go to Settings → Chats → Export chat history → Export.
	3.	Confirm the warning dialog.
	4.	(Optional) tick “Include media (larger file size)”.
	5.	Click Continue, choose a destination folder, complete OS auth prompt if shown, wait for completion.

Export format
	•	Machine‑readable JSON containing all chats.
	•	Optional inclusion of media (expect large exports).
	•	The UI text does not specify the exact on-disk layout (single JSON vs folder with JSON+assets). Treat it as “a filesystem export” and ingest a directory tree.

Key limitations
	•	Disappearing messages will not be exported.
	•	The export is explicitly “be careful / do not share” because it’s stored on disk and other apps may access it depending on OS permissions.
	•	Export completeness depends on the device’s local history. When linking devices, Signal can prompt whether to transfer message history; if history wasn’t transferred to that desktop install, exports from that desktop may be incomplete.
	•	There are active bug reports of the new export failing in some cases (example: Signal Desktop 7.90.0 on Windows).

⸻

Alternatives (when Desktop export isn’t sufficient)

1) Android “On‑device backups” (official; encrypted .backup)

Use when you have Android and want a full, restorable archive directly from the primary device.

Steps
	1.	On Android: Signal Settings → Backups → On-device backups → Turn on.
	2.	Record the 30‑digit passphrase (required to restore).
	3.	Create a backup and copy the resulting signal-year-month-date-time.backup file off-device.

Format
	•	Encrypted file: signal-YYYY-MM-DD-HH-MM-SS.backup (filename format documented).
	•	Location varies; Signal shows “Backup folder”. Older versions used /sdcard/Signal/Backups.

Limitations
	•	Without the 30‑digit passphrase, the backup can’t be restored/decrypted.
	•	This is a restore format, not a friendly export format; you’ll likely want a tool to decode/transform it.

2) signalbackup-tools (third‑party; converts Android backups and can process Desktop DB)

Best when you want to turn encrypted Android backups into something you can ingest (HTML, etc.), or when you want a pragmatic export path from a Desktop database without using Signal’s new JSON export.
	•	The project explicitly targets Signal Android backup files, and also provides a mode to export the Signal Desktop database to HTML (--exportdesktophtml).
	•	Per its docs snippet, --exportdesktophtml works by creating an empty Android backup, importing Desktop into it, then exporting to HTML, inheriting limitations from both stages.

Limitations
	•	Third‑party parsing can break when Signal changes formats; treat as “best effort”.
	•	Produces HTML (great for human audit), but you may prefer JSON for ingestion (so you’ll parse HTML or use the official Desktop JSON export instead).

3) signal-export (Python tool) (third‑party; Desktop → Markdown/HTML + attachments)

Useful when you want per-chat files that are easy to browse and attach media alongside.
	•	Exports chats from Signal Desktop to Markdown and HTML, with attachments stored in folders and linked.

Limitations
	•	Not official; depends on Desktop DB internals and may lag behind app changes.
	•	Output is human-friendly, not necessarily schema-stable for ingestion.

4) signal-cli (unofficial “API client”)

Relevant if you want automation for sending/receiving messages, bots, or forward capture from now onward.
	•	Provides a CLI that supports registering, verifying, sending and receiving messages, built on a patched library extracted from Signal Android sources.

Limitation for “export whole account”
	•	It’s not a reliable “download my entire historical account archive” mechanism; it’s primarily for interacting with the service and messages as they arrive (history lives on devices and is transferred device‑to‑device).

5) “Requesting your account data” (official; account report only, not messages)

Separately from chat history, Signal provides an account data report export from the mobile app:
	•	Path: Settings → Account → Your account data → Export as TXT/JSON (share the file).
	•	The report is generated at export time and “is not stored by Signal on your device” (per the support snippet).

Limitation
	•	This is “account report” scope, not a full message archive.

6) iOS restore paths (official)

For iPhone-centric histories, Signal’s official pathways focus on restore/transfer (not plaintext export), including Signal Secure Backups and iOS device transfer in supported scenarios.

⸻

Practical choice for Exomem ingestion
	•	Primary ingest input: Signal Desktop Export chat history (JSON).
	•	Fallback ingest input (Android users): Encrypted .backup + transform via signalbackup-tools (or ingest by implementing a .backup decoder).
	•	Supplemental: “Account data” JSON/TXT export (for account metadata) via mobile settings.