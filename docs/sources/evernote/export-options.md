Evernote full-account export options (as of 2026-02-27)

Best practical option for a whole-account dump: evernote-backup → ENEX per notebook

If the goal is “export everything without clicking notebook-by-notebook”, the most complete/automatable approach today is the open-source CLI evernote-backup, which syncs your account into a local SQLite DB and then exports to ENEX.

Why this is the best default
	•	Automates all notebooks export into one .enex per notebook (or one file per note if you prefer).
	•	Export step is offline once synced (useful for repeatable “raw-first” snapshots).
	•	Doesn’t depend on Evernote’s desktop UI limits like “select max N notes”. (You still get ENEX as the portable format.)

Export steps (macOS)

brew install evernote-backup
evernote-backup init-db
evernote-backup sync
evernote-backup export output_dir/

	•	Homebrew install is explicitly recommended for macOS.
	•	The project itself documents the “3 commands” flow above.
	•	Optional flags:
	•	--include-trash to include trashed notes in the export.
	•	--single-notes to export one .enex per note (useful to avoid giant notebook files).

Export format
	•	Output is ENEX (.enex), Evernote’s XML export format; Evernote documents it and provides a DTD (“Evernote Export DTD”).
	•	ENEX is typically the best ingestion raw format because it’s structured (notes + metadata + embedded resources/attachments), compared with HTML which is presentation-oriented.

Limitations / caveats
	•	Tasks & reminders: evernote-backup states tasks/reminders are not accessible via the current public API; syncing them requires extracting an official desktop app auth token and using --include-tasks --token ... (it uses a “new sync API” that isn’t available to third-party apps).
	•	Token expiry: if auth expires, you may need to reauthorise (evernote-backup reauth).
	•	Note history (old revisions): bulk exports don’t capture full per-note revision history; Evernote’s “Note history” UI allows exporting an individual version as ENEX, implying this is a manual per-note/per-version operation.

⸻

Official option (most “supported”): Evernote Desktop export (ENEX or HTML)

Evernote’s own guidance is clear: exports are only available in the desktop app, not Evernote Web.

Export steps (Mac/Windows)
	1.	Open Evernote desktop app
	2.	Select a notebook or specific notes
	3.	Right-click → Export…
	4.	Choose format: ENEX, single-page HTML, or multi-page HTML
	5.	Select which attributes to include (tags, created date, author, etc.)
	6.	Export (saved to Desktop)

Formats + what you get
	•	ENEX: Evernote XML export.
	•	Single-page HTML: 1 HTML file for all notes + 1 resources folder.
	•	Multi-page HTML: 1 HTML per note + resources folder + index.

Limitations
	•	Selection export limit: Evernote “supports exporting up to 100 notes at a time, or entire notebooks.”
	•	ENEX splitting: you can select a max ENEX chunk size between 300 MB and 2 GB.
	•	Notebook structure metadata: community consensus is that ENEX itself does not preserve notebook membership if you export a mixed selection; practical workaround is exporting notebook-by-notebook with meaningful filenames.
	•	Tasks export behaviour can be inconsistent (forum reports tasks appear in HTML even when unchecked; and tasks may not appear in ENEX depending on export settings).

⸻

API option (build your own exporter)

Evernote’s Cloud API exists and uses OAuth 1.0 (HMAC-SHA1), requiring an API key (oauth_consumer_key).
However, the practical viability is currently poor:
	•	Evernote’s dev docs say developer tokens are currently unavailable except for proven necessity (pushing you to OAuth).
	•	Community reports (Jan 2026) that API key requests are temporarily suspended.
	•	Community reports that developer tokens are “currently not providing”, and that the API is “down level” while Evernote is undergoing new development.

Net: API-based full export is not a reliable near-term path unless you already have an approved key and can live with feature gaps (notably tasks/reminders).

⸻

Privacy request fallback (least predictable)

Evernote provides a privacy web form for individual users to submit privacy requests (including account deletion). It’s a channel of last resort if you cannot access desktop export, but the returned data/package format isn’t documented in a way that’s useful for ingestion planning.

⸻

Recommendation for Exomem ingestion

Use evernote-backup → ENEX-per-notebook as the default acquisition path (repeatable and closest to “whole account” without UI friction). Keep a note in the importer spec that tasks/reminders and note history are not guaranteed in bulk exports and may need separate handling/explicit out-of-scope.