---
title: Local-first software talk
event: Nordic Dev Days 2026
date: 2026-03-31
location: Copenhagen
tags:
  - talk
created: 2026-02-20
---

# Local-first software: your data, your device, your sync

Talk at Nordic Dev Days, Copenhagen, 2026-03-31. 30 minutes plus Q&A.

## Outline

1. Story: losing three days of conference notes on a night train when the laptop died and the notes app had never synced.
2. What local-first means: the device is the source of truth; the cloud is a peer.
3. Sync with CRDTs, explained with a shopping list.
4. Live demo: two devices edit offline, then merge.
5. Trade-offs: storage growth, deletes and tombstones, permissions.

## Rehearsal feedback (from [[Maya Lindqvist]], 2026-03-20)

- Slide 14 with the sync diagram was too dense. Split it into the offline edits and the merge.
- I rushed the demo. Pause before conflict resolution.
- Open with the train story; people remember stories, not CRDTs.

## After the talk

- The train story landed and the demo worked the first time.
- Q&A: someone asked how deletes work in a CRDT. I fumbled it. Better answer: a delete is a tombstone that every replica keeps until all peers have seen it, then it can be compacted.
- About 120 people in the room; three asked for the slides.
