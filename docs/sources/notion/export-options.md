Best option (most complete, lowest friction): native “Export all workspace content” (HTML)

Why this is the best default for “export everything”:
	•	It’s the official, whole-workspace export path.
	•	Exports all pages + uploaded files in one ZIP.
	•	HTML exports can include comments (page + block level), including resolved and unresolved comments, plus referenced files/pages/users.

Export steps (whole workspace)
	1.	Open Notion desktop app or web (whole-workspace export is desktop/web only).
	2.	Go to Settings → Workspace → General → Export all workspace content.
	3.	Choose export format:
	•	HTML (recommended) for maximum fidelity (esp. comments).
	•	Markdown & CSV if you prioritise text/CSV parsing convenience (see format notes below).
	•	PDF is available for full-workspace export only on Business/Enterprise and is usually not ideal for ingestion.
	4.	Notion delivers a download link via email (or in-app inbox if email notifications are off). The link expires after 7 days.
	5.	Expect long runtimes on big workspaces: exports can take up to ~30 hours.

Export format you’ll get
	•	Workspace export ZIP includes a sitemap index.html linking exported pages (HTML/Markdown).
	•	HTML export: pages as .html, subpages organised into folders (if included), and images/assets exported alongside.
	•	Markdown & CSV export:
	•	Non-database pages → .md
	•	Full-page databases → .csv
	•	Database item “subpages” → separate Markdown files
	•	Some blocks (e.g., callouts) may be exported as HTML because there’s no Markdown equivalent.

Key limitations / gotchas (native export)
	•	Permissions-bound: pages the exporter doesn’t have access to (e.g., other users’ private pages) are not included; some content may also be excluded by teamspace settings.
	•	Export may be disabled by workspace/teamspace security (“Disable export”).
	•	Large workspaces can fail with an error; workaround is exporting top-level pages in smaller batches with “Include subpages”.
	•	Database export limitations:
	•	You can’t export a Form view (export from Table view instead).
	•	You can’t export all database views at once; only current or default view.
	•	Notion notes you can’t instantly recreate a workspace by reuploading the export.

⸻

Alternative 1: Public Notion API “crawl” (structured JSON snapshot)

When it’s better: you want stable IDs + timestamps + structured properties for normalisation, and you can accept API constraints.

How it works (high level)
	•	Create an internal integration, grant read capabilities, then share pages/databases with the integration.
	•	Pull:
	•	pages + properties (Retrieve page)
	•	content blocks (Retrieve block children recursively)
	•	databases via query endpoints (Query database / data source)
	•	comments via comments endpoints (with comment capability enabled)

API limitations that matter for “export everything”
	•	You cannot rely on Search to enumerate everything: Notion explicitly says Search is not guaranteed to return all documents an integration can access and indexing may lag.
	•	Rate limits: ~3 requests/second per integration on average; must handle 429 + Retry-After.
	•	Property truncation: Retrieve page returns max 25 references in certain property types; you may need extra calls (Retrieve page property) to get complete lists.
	•	Comments: API can read open comments, but cannot retrieve resolved comments, and can’t start new threads or edit comments.
	•	Files: Notion-hosted file URLs are temporary signed URLs that expire after ~1 hour; you must download and store them promptly.
	•	Linked databases: Notion’s API does not support linked data sources; you need access to the original database/data source.

Bottom line: the API is good for a structured mirror, but it’s not a clean “export whole account/workspace in one go” mechanism.

⸻

Alternative 2: Unofficial “backup exporters” using token_v2 (private endpoints)

These tools effectively automate the same export you’d do manually, often via Notion’s private endpoints and session cookies.

Examples:
	•	darobin/notion-backup (exports HTML + Markdown ZIPs; not maintained)
	•	jckleiner/notion-backup (also not maintained; manual token_v2 cookie copy required)

Common limitations:
	•	Require manually extracting session cookies like token_v2; tokens invalidate when you log out / session expires.
	•	Brittle: tools can break when Notion changes internal behaviour.
	•	Higher security risk (handling powerful session tokens).

⸻

Practical recommendation for Exomem ingestion
	•	Use native “Export all workspace content” as HTML as your canonical “raw” snapshot (best coverage; includes comments in HTML exports).
	•	If you also want easier downstream text/DB parsing, do a second export as Markdown & CSV.
	•	Add a Notion API ingester later if/when you need structured IDs/timestamps and incremental sync—just plan around Search non-exhaustiveness + rate limits + expiring file URLs.