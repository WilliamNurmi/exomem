# MCP Read-Side Fixtures

These fixtures are sanitized and synthetic, but preserve realistic source shapes.

## Coverage

- `messenger-export/`
  - `inbox/fake_dm_thread/message_1.json`: direct-message thread with text + reaction + duplicate timestamp rows.
  - `inbox/fake_group_thread/message_1.json`: group thread with overlapping participants and media-only content.
  - `e2ee_cutover/fake_e2ee_thread/message_1.json`: E2EE thread including call event and share object.
  - thread JSON uses numeric-suffix `thread_path` slugs so fixture archives can be ingested by the real Messenger ingester.
- `roam-export/graph.json`
  - single graph containing page refs, block refs, block embed syntax, aliases, deep outline, empty page, and unresolved refs.
- `expected/`
  - representative expected JSON/markdown snapshots for search/get/expand style assertions.

## Notes

- Names, titles, ids, and text are synthetic.
- Timestamps preserve realistic spacing for timeline/expansion tests.
- Fixtures are intentionally small for deterministic test setup.
