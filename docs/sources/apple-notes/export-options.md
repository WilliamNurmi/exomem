Best practical whole‑account export (today): local macOS exporter via Notes app (AppleScript)

Apple Notes doesn’t expose a public, supported API for bulk export of an iCloud Notes account. The most reliable “export everything” approach is to let macOS sync iCloud Notes locally, then extract via the Notes app automation interface (AppleScript). Open‑source tooling exists and produces an export bundle you can ingest repeatedly.

Recommended tool: storizzi/notes-exporter (CLI, incremental, export bundle)

Why this is the best fit for an ingestion pipeline:
	•	Bulk export of the whole library from iCloud Notes (as synced to macOS), not one note at a time.
	•	Export bundle includes raw HTML + derived formats + tracking JSON, making it easy to re-run and diff/ingest.
	•	Folder/account grouping supported via configurable subdirectory naming.

Export steps (high level)
	1.	On a Mac, ensure Notes is fully synced with iCloud (leave Notes open long enough to finish syncing).
	2.	Clone and run the script (exportnotes.zsh). The project describes a default run and a forced full export mode.
	3.	For a one‑off full export, run with --update-all to regenerate everything (useful for first ingest).

Export format (what you get on disk)
By default it exports to ~/Downloads/AppleNotesExport and creates:
	•	data/ JSON tracking files (export status + modification date tracking, and deletion marking)
	•	raw/ raw HTML dump (images embedded as base64)
	•	html/ processed HTML (embedded images extracted and replaced with local links)
	•	text/ plain text note bodies
	•	attachments/ extracted images referenced by exported documents

It can also convert to Markdown/PDF/DOCX, but those are optional and add extra dependencies.

Limitations
	•	macOS‑only (explicitly uses AppleScript + Notes.app).
	•	Export is based on what Notes.app exposes; some exotic content types may require additional handling (this varies by OS version and note content).
	•	Primary attachment handling called out is images (other attachment types may need verification in your target dataset).

⸻

Strong “official” alternative (if you’re on macOS Tahoe 26 / iPadOS 26): bulk Export as Markdown

Apple Notes now supports Markdown export, and multiple notes can be exported at once on macOS 26 (“Tahoe”) according to AppleInsider.
On iPadOS 26, the export is under File → Export as Markdown in the new menu bar.

Steps
	•	macOS 26: select multiple notes, then File → Export as Markdown.
	•	iPadOS 26: File → Export as Markdown, then save to Files.

Export format
	•	Notes creates a folder containing the Markdown file(s) and an Attachments subfolder for images (shown for single-note export; also reported to work for multi‑select).

Limitations (important for ingestion)
	•	Folder hierarchy not recreated on bulk export (you likely lose the original Notes folder structure unless you export folder‑by‑folder).
	•	Bulk export attachment bugs have been observed (images/handwriting saved but referenced incorrectly as FallbackImage.png, plus an SQLite DB appears in the export).
	•	Markdown support is described as basic/common syntax; more advanced constructs may not translate cleanly.

⸻

Other alternatives worth knowing

Apple “Data & Privacy” export (privacy.apple.com)

You can request Notes data and receive ZIP downloads, but multiple reports indicate it is lossy:
	•	Plain text output + attachments, with formatting lost; handwritten notes reported lost.
	•	Reports of tables missing, links stripped, and images not clearly placed in the document.

This is best treated as a last resort for completeness when you cannot use a Mac/iPad export workflow.

iPad drag‑and‑drop to Files (RTFD)

A documented workaround: multi-select notes on iPad, drag as a bundle into Files; Notes converts them to RTFD files that preserve formatting and attachments.
Limitations include observed issues with scanned documents and unreliable behaviour with non‑iCloud file providers.

Other third‑party exporter (GUI)

kzaremski/apple-notes-exporter is a macOS app that bulk exports Apple Notes (including iCloud), aiming to preserve folder hierarchy and formatting; it supports multiple export formats and notes HTML is the “native” format it targets.

⸻

Bottom line recommendation for Exomem ingestion
	•	If you want repeatable “export bundle” ingestion with structure + tracking, use a macOS AppleScript‑based exporter (recommended: storizzi/notes-exporter).
	•	If you want zero third‑party tooling and can accept structural loss / potential attachment bugs, use bulk Export as Markdown on macOS Tahoe 26 / iPadOS 26.