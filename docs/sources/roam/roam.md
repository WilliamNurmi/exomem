# Roam Research export

Roam graph exports in `data/roam/` are the ingestion input.

## Files

| File | Format | Notes |
|------|--------|-------|
| `<graph-name>-<timestamp>.json` | JSON | Canonical bulk export containing pages and nested blocks. |

The file name starts with the name of the Roam graph.

## Top-level JSON shape

The file is one JSON array of page objects:

```ts
type RoamExport = PageNode[];
```

## Page object schema

Page fields:

```ts
interface PageNode {
  uid: string;                      // page UID (stable ID)
  title: string;                    // page title
  "edit-time": number;              // epoch millis
  "create-time": number;            // epoch millis (optional in practice)
  ":edit/user": { ":user/uid": string };
  ":create/user"?: { ":user/uid": string };
  ":log/id"?: number;               // present for many Daily Notes pages
  ":children/view-type"?: ":bullet" | ":document" | ":numbered";
  children?: BlockNode[];
}
```

Notes:
- `uid`, `title`, `edit-time`, `:edit/user`: present on all pages.
- `:create/user`: can be missing.
- `children`: optional (pages without blocks have none).
- `:log/id`: optional, used by Daily Notes.

## Block object schema (recursive)

Blocks live under `children` and can nest recursively.

```ts
interface BlockNode {
  uid: string;                      // block UID (stable ID)
  string: string;                   // raw Roam markup text (can be empty)
  "edit-time": number;              // epoch millis
  "create-time"?: number;           // optional
  ":edit/user": { ":user/uid": string };
  ":create/user"?: { ":user/uid": string };
  children?: BlockNode[];

  // normalized reference list
  refs?: Array<{ uid: string }>;

  // same targets as refs, colon-key variant
  ":block/refs"?: Array<{ ":block/uid": string }>;

  ":children/view-type"?: ":bullet" | ":document" | ":numbered";
  heading?: 1 | 2 | 3;

  // rare, but present; preserve raw
  props?: Record<string, unknown>;
  ":block/props"?: Record<string, unknown>;
}
```

Notes:
- `uid`, `string`, `edit-time`, `:edit/user`: present on all blocks.
- `create-time` and `:create/user` are optional.
- `refs` and `:block/refs` always co-occur when present.
- Empty `string` blocks do occur.

## Graph semantics

### 1) Outline / containment graph

- Parent-child edges are explicit via `children`.
- Sibling order is the index position in the `children` array.
- There is no explicit `order` field; index must be persisted during ingestion.

### 2) Reference graph

- `refs[]` / `:block/refs[]` contain all referenced UIDs in a block.
- Targets can be both:
  - page UIDs
  - block UIDs
- A target can be unresolved (target UID not found in the export).

Important:
- `refs` gives targets, but not the reference subtype.
- Subtypes (page ref vs block ref vs alias vs embed) must be classified from `string`.

## Advanced syntax in `string` (implementation-critical)

### Page references (no child expansion)
- `[[Page Title]]`
- `#Tag` / `#[[Tag]]` (still page refs semantically)

### Block references (no child expansion)
- `((blockUid))`

### Page alias references (no child expansion)
- `[alias text]([[Page Title]])`

### Block alias references (no child expansion)
- `[alias text](((blockUid)))`

### Block embeds (expand target + descendants in rendered view)
- `{{embed: ((blockUid))}}`
- This is common and can appear multiple times in one block.

### Page embeds
- A rare form:
  - `{{embed: [[Page]] (othertext)}}`
- Parser should treat this as a page-embed-style construct (target page ref inside embed macro), even if extra text appears in macro payload.

### Other macros to preserve
- TODO/DONE macros: `{{[[TODO]]}}`, `{{[[DONE]]}}`
- Search/query macros can appear with props metadata (for example `props.query.not-by-page?`).

## Advanced example page

A single page can mix the advanced constructs, for example:

- A block that contains:
  - multiple block embeds (`{{embed: ((...))}}`)
  - plain block refs (`((...))`)
  - page alias refs (`[xxx-yy ➝]([[X-y]])`, etc.)
  - `refs` with mixed target types

- Another block that contains:
  - one block embed
  - multiple plain block refs
  - multiple block aliases (`[... ](((uid)))`)
  - nested children under the same parent block

A page like this is a good parser regression fixture for:
- embed extraction,
- alias extraction,
- mixed ref typing,
- render-vs-canonical behavior.

## Ingestion guidance for Exomem

Canonical representation:
- one `note_page` record per page UID
- one `note_block` record per block UID
- `outline_parent` edges from parent -> child with sibling order metadata
- `ref_page` / `ref_block` edges from block -> target UID based on registry lookup
- `embed_block` / `embed_page` edges derived from embed syntax in `string`
- alias metadata stored on edge metadata (alias text span/label), not as separate nodes

Retrieval representation:
- keep raw block text (`block_canonical`)
- generate rendered views that inline:
  - block refs as target text
  - embeds as target subtree (depth-limited, cycle-safe)
- chunk rendered page/block views for embedding

Parser robustness requirements:
- do not assume `create-time` exists on every block
- allow unresolved refs (preserve as metadata and warn)
- preserve rare `props` / `:block/props` payloads as raw metadata
- treat `refs` as target set; derive subtype from syntax parsing
