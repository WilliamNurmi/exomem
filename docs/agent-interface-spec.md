## Exomem Agent Query Interface Spec (MCP-first, source-agnostic) — v3 (record+passage contract; internals opt-in)

### Goals

- **Few, composable tools** for tight agent loops: *search → open → expand → refine*.
- **Agent-facing primitives**: `Source`, `Collection`, `Record`, `RecordVersion`, `Passage`, `RecordRelation`, `Person`.
- **Hybrid retrieval** (now + future): semantic + lexical (BM25) + graph traversal + filters (time, source, collection, person, location, metadata).
- **Readable full reads** in **Markdown**, with **follow-up identifiers** (recordId, recordVersionId, passageRef).
- **Single-user** read interface (no permissions model yet).
- **MCP resources are part of the interface (required)** for fetching full record views without bloating tool responses.

---

## Stability tiers (contract vs internals)

- **Contract**: the default tool surfaces intended for agents.
- **Aspirational**: behavior that may not be implemented yet; clients MUST check `capabilities.features` (and fall back when false).
- **Internals (debug)**: retrieval implementation details (chunk ids, chunk types/profiles, windows, heavy provenance). Only returned when explicitly requested. Not stable.

---

## Conceptual model (what agents should think in)

Agent-facing entities:

- **Source**: platform/dataset (`sources.key`, `categoryKey`)
- **Collection**: container/grouping (Messenger thread, Roam graph root, future: “Listening History” stream)
- **Record**: canonical node/event (may be long: an entire thread transcript, a Roam page, etc.)
- **RecordVersion**: versioned normalised content for a record (current + history)
- **Passage**: a cleaned, deduplicated excerpt window within a record version (what agents open and quote)
- **RecordRelation**: typed directed edge between records (`outline_parent`, `ref_*`, `embed_*`, etc.)
- **Person / PersonIdentity**: cross-source entity resolution for people and accounts

Internal (debug-only) entities:

- **TextChunk**: retrieval unit (semantic/lexical target), typed by `chunkTypeKey + profileKey`

---

## Identifier strategy (stable + ergonomic)

Agents should not be forced to juggle UUIDs, but UUIDs must always be returned for follow-ups.

### Standard reference types

```ts
type IdRef = { id: string }; // UUID
type ExternalRef = { sourceKey: string; recordTypeKey: string; externalId: string };
type RecordRef = IdRef | ExternalRef;

// Opaque, server-defined identifier for an excerpt window inside a record version.
// Agents must treat this as an opaque string (do not parse).
type PassageRef = string;
```

Server responses should always include:

* `record.id` (UUID)
* `record.externalRef` (when available)
* `passage.passageRef` for any returned passages

---

## Passages (agent-facing unit)

By default, agents operate on **Passages** instead of raw retrieval chunks:

* A Passage is a cleaned, deduplicated excerpt window inside a specific record version.
* `search` returns one or more passages per record (grouped mode).
* Each Passage includes a `passageRef` that can be passed to `get` to open/expand context without exposing chunk ids.
* Overlapping underlying hits MUST be merged into a single passage (no repeated overlap text).

---

## Text views (canonical vs rendered vs agent)

Agents need predictable “what am I searching/reading”.
Agents should not need to choose retrieval internals (chunkType/profile/windows); the server selects those via defaults unless `includeInternals` is explicitly requested.

### TextViewKey

* `canonical`: minimal normalised text (no expansion)
* `rendered`: retrieval-/reading-friendly expanded text (Roam refs/embeds inlined; transcripts labelled; chats include attachment descriptions)
* `agent`: `rendered` + a small metadata header (time/source/people/collection) for readability

### View source selection (internals)

Internals: the server should prefer precomputed chunk views by convention:

* Roam block rendered: `chunkTypeKey="block_rendered"`
* Roam page rendered sections: `chunkTypeKey="page_rendered_section"` (assembled in order)
* Transcript segments: chunked with `startMs/endMs`
* Chat messages: typically `RecordVersion.bodyText` (optionally also chunked)

If a view isn’t precomputed for a record type, fall back to:

* `RecordVersion.bodyText` (canonical), or
* best-available configured default chunk type/profile for that view

Expose these mappings via `capabilities` only when `includeInternals` is requested.

---

## Filter language (minimal but expressive)

Common filter object shared by search/list/expand:

```ts
type TimeRange = { gte?: string; lte?: string }; // ISO timestamps

type PersonFilter = {
  personIds?: string[];
  identityIds?: string[];
  nameQuery?: string;            // server may resolve
  rolesAnyOf?: string[];         // record_participants.role_key
  includeAuthor?: boolean;       // also match Record.author*
  includeParticipants?: boolean; // match record_participants
};

type LocationFilter = {
  capturedAt?: TimeRange;
};

type MetadataPredicate =
  | { path: string; op: "exists" }
  | { path: string; op: "eq"; value: any }
  | { path: string; op: "contains"; value: any }; // JSON containment

type ExomemFilter = {
  sourceKeys?: string[];
  sourceCategoryKeys?: string[];

  collectionIds?: string[];
  collectionTypeKeys?: string[];

  recordTypeKeys?: string[];
  modalities?: Array<"TEXT"|"AUDIO"|"IMAGE"|"VIDEO"|"LOCATION"|"MIXED">;

  occurredAt?: TimeRange;   // Record.occurredAt
  startAt?: TimeRange;      // RecordVersion.startAt
  endAt?: TimeRange;        // RecordVersion.endAt

  people?: PersonFilter;
  location?: LocationFilter;
  metadata?: MetadataPredicate[];

  // Optional graph constraints (useful for “only blocks that reference X”)
  hasOutgoingRelations?: { relationTypeKeys?: string[]; to?: RecordRef };
  hasIncomingRelations?: { relationTypeKeys?: string[]; from?: RecordRef };
};
```

---

## MCP server surface

### Server name

* `exomem`

### Client behavior caveats (observed 2026-03-02)

* Claude Desktop truncates tool descriptions to the first '.' or to the first 79 characters in its default tool list UI.
* Neither Claude Desktop nor Codex do currently surface `initialize.instructions` in their default tool context views.
* Therefore, keep critical service context in `about`/`capabilities` tool descriptions and in the leading sentence of the `about`/`capabilities` payloads.
  * Claude Desktop sorts tools alphabetically: hence `about`

### Tool contract (titles, annotations, access) — tool contract version 1

Single source of truth: `src/mcp/contract.ts` (`EXOMEM_TOOL_CONTRACT`, `TOOL_CONTRACT_VERSION`). Bump the version whenever a tool name, title, annotation or input schema changes; the exomem.io relay refuses link daemons below its minimum so every host sees one stable schema. Both directories require a `title` and all four hints on every tool.

| Tool | Title | readOnly | destructive | idempotent | openWorld | Access through exomem.io |
| --- | --- | --- | --- | --- | --- | --- |
| `about` | About Exomem | true | false | true | false | anonymous |
| `capabilities` | Exomem capabilities | true | false | true | false | anonymous |
| `search` | Search memories | true | false | true | false | sign-in |
| `get` | Open memory record | true | false | true | false | sign-in |
| `expand` | Expand record context | true | false | true | false | sign-in |
| `list_collections` | List collections | true | false | true | false | sign-in |
| `list_records` | List records | true | false | true | false | sign-in |
| `resolve_person` | Find person | true | false | true | false | sign-in |
| `log_feedback` | Report Exomem feedback | false | false | false | false | sign-in |

Every tool also carries `_meta.securitySchemes` for ChatGPT's mixed auth: anonymous tools list `[{"type":"noauth"},{"type":"oauth2","scopes":["exomem:read"]}]`, protected tools `[{"type":"oauth2","scopes":["exomem:read"]}]`, and `log_feedback` the scope `exomem:feedback`. OpenAI's auth page shows the field at the top level of the tool descriptor; the MCP SDK drops unknown top-level fields, so it sits under `_meta`. The relay answers unauthenticated calls to protected tools with HTTP 401 and a `WWW-Authenticate` challenge.

Descriptions stay behavioural: what the tool returns and its limits. No steering language ("prefer", "always use"), no instructions about how the host should present or confirm things, and no references to other plugins or host tools. References to Exomem's own tools ("open refs with get") are fine.

### Channels, server instructions and the demo notice

* **Channel** (`src/mcp/context.ts`): `direct` (stdio, or local HTTP without a channel header) or `relay` (the link daemon sets `X-Exomem-Channel: relay`). The header can only narrow what a caller sees, never widen it; the bearer token is the only access control on the local HTTP server.
* **Server instructions** (`src/mcp/instructions.ts`): the shared text plus, on `direct`, the local dogfooding-log note with its file path; on `relay`, a channel-neutral paragraph (exomem.io reaches the user's own Exomem; local-only sources are invisible; device-less accounts get a demo workspace whose results say so; feedback goes through `log_feedback`). The relay text is identical for the demo workspace and for every device because directory scanners cache it.
* **Demo notice**: an instance started with `EXOMEM_MCP_DEMO_MODE=true` prefixes every tool result (success or error) with the text block `Demo workspace: synthetic sample memories, not your data. Set up your own Exomem: https://exomem.io/setup`, and the `about`/`capabilities` payload starts `service.description` with the same sentence.
* **`capabilities.access`**: `{ channel, remoteExposurePolicy: 'applied' | 'not_applied' }`. **`capabilities.feedback`**: `{ tool: 'log_feedback', dogfoodingLogPath?, note }`; on `direct` the path is the file `log_feedback` writes to (`EXOMEM_FEEDBACK_LOG_PATH`), on `relay` it is omitted.

### Remote exposure policy

`config/remote-exposure.json` (gitignored per deployment; absent file or absent key = visible) holds a plain remote-visible flag per source key and per collection id: `{ "version": 1, "sources": { "<sourceKey>": { "remote": false } }, "collections": { "<collectionId>": { "remote": false } } }`. Nothing in Exomem models what the data is about. `pnpm exposure:set <sourceKey|collectionId> --local-only|--remote` edits it and `pnpm exposure:show` lists what is hidden; a running server re-reads the file when its modification time changes, and a malformed file refuses policy-scoped requests.

The policy applies on the channels in `EXOMEM_MCP_POLICY_CHANNELS` (default `relay`). Enforcement lives in the query layer (`src/query/exposure-policy.ts`, `src/query/visibility-exclusions.ts`): `search`, `list_records`, `list_collections`, `resolve_person` and `capabilities` receive internal exclusion filters compiled into SQL (people are visible only through visible records, and identities from hidden sources are dropped); `get`, record resources and `expand` focus records from hidden sources or collections fail with "not available on this connection", and `expand` drops hidden neighbours and subgraph edges. Public tool input schemas are strict and never accept the internal `exclude` fields. Known limit: relation filters (`hasOutgoingRelations.to`, `hasIncomingRelations.from`) do not apply the exclusions to the related endpoint, so a caller who already holds a hidden record's id or external ref can learn whether visible records link to it; hidden content itself is never returned. Identity details (usernames, profile URLs) follow source visibility, not collection visibility: a person reachable through any visible record shows every identity from visible sources.

### `log_feedback`

Input `{ kind: 'bug' | 'friction' | 'gap' | 'idea' | 'win', area: string (≤60), finding: string (≤500) }`. On a direct connection, appends one line `- YYYY-MM-DD [kind] area — finding (via log_feedback, <channel>[, demo])` to the device's gitignored `docs/dogfooding-log.md`, creating it with a heading when missing; through exomem.io the relay answers the call itself and keeps the note itself, so relayed feedback never reaches the device. Fields are collapsed to one line and truncated. The description allows only made-up examples or limited details the user agreed to share.

### Transports

* stdio: `pnpm mcp:stdio` (direct channel).
* Streamable HTTP: `pnpm mcp:http` (see `docs/mcp-http.md`): stateless, `POST /mcp` only, `GET`/`DELETE /mcp` → 405, `GET /healthz` → `{ status, serverVersion, toolContractVersion, demo }`, bearer token `EXOMEM_MCP_TOKEN` compared in constant time, 256 KiB request cap, loopback `Host` check when bound to loopback, one access-log line per request with method and tool name only.

### Resources (required)

Expose full record reads via MCP Resources so clients can fetch large content without tool payload bloat.

**Resource URI patterns (required):**

* `exomem://record/{recordId}?view={canonical|rendered|agent}&version={current|<n>}` — the record as `text/markdown`.
* `exomem://asset/{assetId}?variant={original|thumbnail}` — the bytes of a media asset as a base64 `blob` with its `mimeType`. `original` (the default) is the stored file and is refused above 3,000,000 bytes, because every answer travels base64-encoded inside one JSON-RPC message and the exomem.io link carries at most 4 MiB per answer; the error names the thumbnail URI. `thumbnail` exists for images only: a JPEG resized to fit 512 × 512 px. Audio and other modalities have no thumbnail.

Tool outputs should include:

* `resources.recordMarkdownUri` for the relevant record.
* `related.assets[].uri` and `related.assets[].thumbnailUri` on `get` when `include.assets` is set.

Storage paths never leave the device: hosts address assets only through these URIs. The device resolves an asset's stored path as an absolute file path, a `zip://<archive>#<entry>` pointer, or a path relative to the input path of the source's latest successful import batch (the Obsidian vault, for example), so a moved vault needs a re-ingestion before its assets resolve again. Visibility follows the remote exposure policy: an asset is readable when its source is not local-only and at least one record linking it is visible.

(No chunk or collection resources for now.)

### Tool payload budgets (contract)

Tool responses are safe-by-default to keep MCP transports stable:

* Excerpts/snippets are truncated.
* Heavy blocks (internals, raw ingestion provenance) are omitted unless explicitly requested.
* Use `resources.recordMarkdownUri` for full reads instead of expecting tools to return entire documents.

---

## Tools (core set)

### 1) `about`

Purpose: same as `capabilities` (exact same handler/output), but intended as a short service-oriented entrypoint in clients that only show tool descriptions.

---

### 2) `capabilities`

Purpose: allow agents to discover keys and safe defaults. Internal retrieval configuration is hidden by default and can be requested explicitly.

**Input**

```ts
{
  includeStats?: boolean;       // counts, last ingestion runs, etc.

  // Debug-only: chunk types, profiles, view mappings, etc.
  includeInternals?: boolean;   // preferred
  includeMappings?: boolean;    // deprecated alias for includeInternals
}
```

**Output (shape)**

```ts
{
  service: {
    name: string;
    description: string;
    aliasNote: string; // "about and capabilities are the same tool and return identical payloads"
  };

  serverVersion: string;
  schemaVersion: string;

  features: {
    semanticSearch: boolean;
    lexicalSearch: boolean;
    hybridSearch: boolean;
    rerank: boolean;
    locationSearch: boolean;
    resources: boolean; // should be true when record resources are implemented
  };

  sources: Array<{ sourceKey: string; name: string; categoryKey: string }>;

  recordTypeKeys: string[];
  relationTypeKeys: string[];

  defaults: {
    search: {
      mode: "hybrid"|"semantic"|"lexical";
      topK: number;
    };
    get: {
      textView: "canonical"|"rendered"|"agent";
      format: "markdown"|"json"|"both";
      maxChars: number;
    };
  };

  stats?: any; // only when includeStats=true

  // Present only when includeInternals/includeMappings=true.
  internals?: {
    chunkTypes: Array<{ chunkTypeKey: string; profileKeys: string[] }>;
    viewMappings: Array<{
      recordTypeKey: string;
      views: {
        canonical?: { chunkTypeKey?: string; profileKey?: string; fallback: "bodyText"|"none" };
        rendered?:  { chunkTypeKey?: string; profileKey?: string; fallback: "bodyText"|"none" };
        agent?:     { derivedFrom: "rendered"|"canonical"; header: boolean };
      };
    }>;
  };
}
```

---

### 3) `search`

Purpose: primary retrieval tool. Returns **record-oriented hits** with one or more merged, deduplicated **passages** per record.

**Input**

```ts
{
  query: string;
  mode?: "semantic"|"lexical"|"hybrid";
  textView?: "canonical"|"rendered"; // which view to search over by default

  filter?: ExomemFilter;

  // topK is the maximum number of returned passages across all records.
  // (It is NOT the number of records.)
  topK?: number;              // default 20, cap 100
  cursor?: string;            // pagination token

  includeInternals?: boolean;           // default false (debug-only)

  includeHighlights?: boolean;
  includeFacets?: boolean;    // sourceKey, recordTypeKey, year, collectionId, personId, etc.

  // Debug-only overrides (only meaningful when includeInternals=true)
  chunkTypeKeys?: string[];   // override defaults
  profileKey?: string;        // override defaults (single profile)
}
```

**Output**

```ts
{
  hits: Array<{
    hitType: "record";
    // For record hits, score is typically derived from the best (anchor) passage.
    score?: { semantic?: number; lexical?: number; hybrid?: number };

    record: {
      id: string;
      externalRef?: { sourceKey: string; recordTypeKey: string; externalId?: string };
      sourceKey: string;
      collectionId?: string;
      recordTypeKey: string;
      modality: string;
      occurredAt?: string;
      title?: string;
      author?: { personId?: string; displayName?: string };
      participantsPreview?: Array<{ personId: string; displayName?: string; roleKey: string }>;
    };

    // Always present: the record version the hit/passages refer to.
    version: {
      id: string; // recordVersionId
      version?: number;
    };

    passages: Array<{
      passageRef: string;            // opaque
      text: string;                  // truncated excerpt; non-overlapping (deduped)

      // Stable anchor: rank/score of the best underlying raw hit merged into this passage.
      anchorRank?: number;           // 1-based
      score?: { semantic?: number; lexical?: number; hybrid?: number };

      // Source-specific orientation (optional): e.g. date label for chats, outline path label for notes.
      orientingLabel?: string;

      // How many raw hits were merged/suppressed into this single passage window.
      additionalMatchesCount?: number;
    }>;

    // Debug-only internals are opt-in. Omitted unless includeInternals=true.
    internals?: {
      // e.g. which chunks were merged into each passage, view mapping choices, etc.
      // Exact shape is not stable.
      [key: string]: any;
    };

    resources: {
      recordMarkdownUri: string;   // exomem://record/{recordId}?view=agent&version=current
    };
  }>;

  facets?: any;
  nextCursor?: string;
}
```

**Record hits (contract)**

* Each hit MUST be `hitType="record"` and contain one or more `passages[]`.
* The server selects passages by score/rank, but SHOULD return them in appearance order within the record (time order for chats, outline order for pages).
* `topK` counts returned passages (after merging/suppression), not records.
* Overlapping raw hits MUST be merged; `anchorRank` refers to the best underlying raw hit merged into that passage.

---

### 4) `get`

Purpose: read a record in full in a **readable** format, with pagination for large content.
Supports opening either a whole record or a specific **passageRef** returned by `search`.

**Input**

```ts
{
  // Target selection:
  // - ref: open a record
  // - passageRef: open a specific passage hit returned by search (recommended)
  // - textChunkId: debug-only chunk opening (not part of the default agent contract)
  target:
    | { ref: RecordRef }
    | { passageRef: string }
    | { textChunkId: string };

  version?: "current" | number;      // default current (ignored if passageRef/textChunkId implies a specific recordVersionId)
  textView?: "canonical"|"rendered"|"agent"; // default agent
  format?: "markdown"|"json"|"both";          // default markdown

  include?: {
    metadata?: boolean;
    participants?: boolean;
    reactions?: boolean;             // effective observed and retained reactions on the message
    reactionSnapshot?: string;       // read that source snapshot's observation instead of the latest
    relationsSummary?: boolean;      // counts by relationTypeKey in/out
    rawProvenance?: boolean;         // raw items + import batch/run ids
    assets?: boolean;                // record_version_assets + media_assets as exomem://asset URIs; thumbnails of the first 4 images also arrive as image content blocks
    locations?: boolean;             // record_locations summary
  };

  includeInternals?: boolean;        // default false (debug-only)

  // For long content:
  sectionCursor?: string;            // opaque pagination cursor for sectioned reads
  maxChars?: number;                 // default ~20k, cap ~100k

  // Debug-only options (only meaningful when includeInternals=true and target.textChunkId is used):
  chunkWindow?: {
    before?: number;                 // default 2
    after?: number;                  // default 2
  };
}
```

**Output**

```ts
{
  record: {
    id: string;
    externalRef?: { sourceKey: string; recordTypeKey: string; externalId?: string };
    sourceKey: string;
    collectionId?: string;
    recordTypeKey: string;
    modality: string;
    occurredAt?: string;
    metadata?: any;
  };

  version: {
    id: string;                      // recordVersionId
    version: number;
    title?: string;
    languageCode?: string;
    startAt?: string;
    endAt?: string;
    durationMs?: number;
    localTimezone?: string;
    localUtcOffsetMinutes?: number;
    metadata?: any;
  };

  // Primary readable payload.
  // Contract:
  // - format="markdown" -> return text only
  // - format="json" -> return sections only
  // - format="both" -> return both (explicit opt-in)
  text?: string;                     // markdown if requested

  // Section/paging payload for long reads and passage windows.
  // Sections are agent-facing "passages", not raw chunks.
  focusPassageRef?: string;
  sections?: Array<{
    passageRef: string;
    text: string;                    // markdown-compatible
    orientingLabel?: string;         // citation summary when available (e.g. date/time bounds, outline path)
  }>;
  nextSectionCursor?: string;

  // Debug-only internals are opt-in. Omitted unless includeInternals=true.
  internals?: {
    [key: string]: any;
  };

  related?: {
    reactions?: {
      snapshot: string; coverage: string; locator: string;
      items: Array<{
        emoji: string; actor: string | null; actorKey: string | null; at: string | null;
        status: "observed" | "retained"; snapshot: string;
        part?: string; eventId?: string; actorSnapshot?: string; timeSnapshot?: string;
        unattributedCount?: number; // observed total beyond the individually listed reactions
      }>;
    };
    participants?: Array<{ personId: string; displayName?: string; roleKey: string }>;
    assets?: Array<{
      id: string;
      modality: string;              // IMAGE | AUDIO | ...
      roleKey: string;               // e.g. referenced_asset, primary_audio
      mimeType?: string;
      fileSizeBytes?: number;
      width?: number;
      height?: number;
      uri: string;                   // exomem://asset/{id}?variant=original
      thumbnailUri?: string;         // images only: exomem://asset/{id}?variant=thumbnail
    }>;
    locations?: Array<{ latitude: number; longitude: number; capturedAt?: string }>;
    relationsSummary?: { outgoing: Record<string, number>; incoming: Record<string, number> };
    rawProvenance?: {
      importBatchId?: string;
      ingestionRunId?: string;
      rawItems?: Array<{ id: string; sourcePath: string; sha256?: string; mimeType?: string }>;
    };
  };

  resources: {
    recordMarkdownUri: string;        // required
  };
}
```

**Passage-target opening behavior (contract)**

* If `target.passageRef` is provided:

  * Server resolves `{recordId, recordVersionId, anchor}` from the passageRef.
  * Server sets `focusPassageRef` and returns a clean, deduplicated passage window around the anchor.
  * Chunk/profile/window ids MUST NOT be required for this flow and MUST NOT be returned unless `includeInternals=true`.
  * Server SHOULD merge overlapping underlying windows so returned text does not repeat content.
  * Server SHOULD include a compact, agent-facing citation summary (for example `orientingLabel`) when available.

**Chunk-target opening behavior (internals/debug only)**

* If `includeInternals=true` and `target.textChunkId` is provided:
  * Server MAY expose chunk-window opening (for debugging) and include raw chunk ids/windows under `internals`.

---

### 5) `expand`

Purpose: “expand this record into neighbourhood” across outline + backlinks + graph hops, generalising Roam requirements and applying to other sources (threads, time-adjacent events, etc).

**Input**

```ts
{
  ref: RecordRef;

  textView?: "canonical"|"rendered"; // used for returned snippets

  outline?: {
    relationTypeKey?: "outline_parent"; // default outline_parent
    ancestorsDepth?: number;            // default 2
    childrenDepth?: number;             // default 1
    includeSiblings?: boolean;          // default true
    siblingLimit?: number;              // default 20
  };

  temporalContext?: {
    withinCollection?: boolean;         // default true
    before?: number;                    // default 10
    after?: number;                     // default 10
  };

  links?: {
    outgoing?: { relationTypeKeys?: string[]; limit?: number }; // default limit 50
    incoming?: { relationTypeKeys?: string[]; limit?: number }; // backlinks
    hops?: number;                                             // 0–2
  };

  include?: {
    recordSnippets?: boolean;           // small text snippets for neighbours
    edgeMetadata?: boolean;             // include RecordRelation.metadata
  };
}
```

**Output**

```ts
{
  focus: { record: any };

  outline?: {
    ancestors: Array<{ record: any; edge?: any }>;
    siblings: Array<{ record: any; edge?: any }>;
    children: Array<{ record: any; edge?: any }>;
  };

  temporal?: {
    before: Array<{ record: any }>;
    after: Array<{ record: any }>;
  };

  links?: {
    outgoing: Array<{ relationTypeKey: string; to: { record: any }; metadata?: any }>;
    incoming: Array<{ relationTypeKey: string; from: { record: any }; metadata?: any }>;
    subgraph?: { nodes: any[]; edges: any[] }; // when hops=2
  };

  resources?: {
    focusRecordMarkdownUri: string; // recommended convenience, still points to record resource
  };
}
```

---

### 6) `list_collections`

Purpose: find conversation threads, Roam graph roots, future playlists, etc.

**Input**

```ts
{
  query?: string;                 // title/path search
  filter?: {
    sourceKeys?: string[];
    collectionTypeKeys?: string[];
    personId?: string;            // collections where person participates (derived)
  };
  limit?: number;                 // default 20
  cursor?: string;
}
```

**Output**

```ts
{
  collections: Array<{
    id: string;
    sourceKey: string;
    collectionTypeKey: string;
    externalId?: string;
    externalPath?: string;
    title?: string;
    isPending?: boolean;
    isStillParticipant?: boolean;
    metadata?: any;
  }>;
  nextCursor?: string;
}
```

---

### 7) `list_records`

Purpose: timeline browsing, thread browsing, “all track plays during X”, “all notes in 2019”, etc.

**Input**

```ts
{
  filter?: ExomemFilter;
  reaction?: { emoji?: string; actor?: string; actorKey?: string; status?: "observed"|"retained" };
  sort?: "occurredAt_asc"|"occurredAt_desc"|"startAt_asc"|"startAt_desc";
  limit?: number;                  // default 50
  cursor?: string;
  includeSnippets?: boolean;
  textView?: "canonical"|"rendered";
}
```

The reaction constraint matches all supplied fields on a single current reaction, including targets with only media. Use `reaction: {}` to find messages with any effective reaction. `observed` means supplied by the snapshot. `retained` means the available export evidence supports keeping a prior observation. The actor key is source-specific. Reopening a result with `include.reactions` supplies its snapshot and available evidence. A target without an observation for the requested snapshot omits the related reactions section.

**Output**

```ts
{
  records: Array<{
    id: string;
    externalRef?: any;
    sourceKey: string;
    collectionId?: string;
    recordTypeKey: string;
    modality: string;
    occurredAt?: string;
    title?: string;
    snippet?: string;
    resources: {
      recordMarkdownUri: string;   // required
    };
  }>;
  nextCursor?: string;
}
```

---

### 8) `resolve_person`

Purpose: agents can reliably pivot on people without guessing ids.

**Input**

```ts
{
  query: string;                  // name/username/email-like tokens
  sourceKey?: string;             // optional: constrain to source identities
  limit?: number;                 // default 10
}
```

**Output**

```ts
{
  matches: Array<{
    person: { id: string; displayName?: string; isPrimaryUser: boolean };
    identities: Array<{
      id: string;
      sourceKey: string;
      externalId?: string;
      username?: string;
      displayName?: string;
      profileUrl?: string;
    }>;
    score: number;                // 0..1
    reasons: string[];
  }>;
}
```

---

### 9) `log_feedback`

Purpose: lets an agent record a one-line finding about the Exomem service itself, also when it reaches Exomem through exomem.io and cannot write local files. Not a memory tool: it never returns memory content. See *`log_feedback`* under *MCP server surface* for the input and the line format.

---

## Key conventions (to standardise across future sources)

### Record type naming (examples)

* `note_page`, `note_block` (Roam/Logseq/Obsidian class)
* `chat_message` (Messenger/WhatsApp/Telegram class)
* `audio_transcript_segment`
* `music_track_play`
* `web_page`, `bookmark`, `email_message` (future)

### Relation type naming (minimum reusable set)

* Outline: `outline_parent` (ordered via metadata)
* References: `ref_page`, `ref_block`, `ref_record` (generic fallback)
* Embeds/transclusion: `embed_page`, `embed_block`, `embed_record`
* Conversation structure (future): `reply_to`, `thread_root`

---

## Example agent workflows

### “Open this search hit (passage) and read around it”

1. `search { query: "...", ... }` → pick `hits[0].passages[0].passageRef`
2. `get { target:{ passageRef:"..." }, textView:"agent", maxChars:20000 }`

### “What predictions did Priya make about AI some 2–5 years ago?”

1. `resolve_person { query:"Priya" }` → pick `personId`
2. `search { query:"predict* AI", mode:"hybrid", filter:{ people:{ personIds:[...], includeAuthor:true }, occurredAt:{gte:..., lte:...} } }`
3. Open top hit by passage:
   `get { target:{ passageRef:"..." } }`
4. Expand for more context if needed:
   `expand { ref:{id:"<recordId>"} , temporalContext:{before:20, after:20} }`

### “All listening history tracks on the first evening in Lisbon”

1. Find the time window via notes/chats:
   `search { query:"first evening Lisbon with Maya", filter:{ recordTypeKeys:["note_page","note_block","chat_message"] } }`
2. Open best hit and determine date range:
   `get { target:{ passageRef:"..." } }`
3. List track plays in that window:
   `list_records { filter:{ recordTypeKeys:["music_track_play"], occurredAt:{gte:"...", lte:"..."} }, sort:"occurredAt_asc" }`

---

## Implementation notes (non-contract; grounded in current schema)

* `search`: `text_chunks` + `chunk_embeddings` (semantic); lexical later over `text_chunks.text` (or materialised view/index).
  * The agent-facing unit is a Passage, which may be assembled by merging/suppressing overlapping chunk hits.
* `get`:

  * Record/Version: `records` + `record_versions`
  * Passage-target mode: resolve `passageRef` → `{recordVersionId, anchor}` and assemble a deduplicated window (internally may use `text_chunks` + `text_chunk_sources`)
  * Chunk-target mode: debug-only
  * Assets: `record_version_assets` + `media_assets`; bytes are served by the `exomem://asset` resource (`src/query/asset-service.ts`), never inlined as paths
  * Photo records (future photo sources): the record body is the searchable text of the photo — caption, OCR text and recognised face names — and the image itself is reachable through `related.assets` and the asset resource. Search hits on photos therefore behave like any other text hit, and `get` with `include.assets` adds the thumbnail.
  * Locations: `record_locations`
* `expand`:

  * Outline/backlinks/graph: `record_relations`
  * Temporal context: `records` within same `collectionId`, ordered by `occurredAt` (or future `sourceOrderKey`)
* Recommended traversal indexes:

  * `(from_record_id, relation_type_key)`
  * `(to_record_id, relation_type_key)`
