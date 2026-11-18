# Messenger SQL Query Examples

These are practical examples for reconstructing Messenger chats from canonical tables.

## 1) Two-person DM (primary user + target person)

Replace the UUID in `target` with the current `people.id` of the person you want.

```sql
WITH me AS (
  SELECT id
  FROM people
  WHERE is_primary_user = true
  LIMIT 1
),
target AS (
  SELECT '00000000-0000-0000-0000-000000000000'::uuid AS id
),
dm_thread AS (
  SELECT cm.collection_id
  FROM collection_members cm
  GROUP BY cm.collection_id
  HAVING COUNT(DISTINCT cm.person_id) = 2
     AND BOOL_OR(cm.person_id = (SELECT id FROM me))
     AND BOOL_OR(cm.person_id = (SELECT id FROM target))
)
SELECT
  p.display_name,
  rv.body_text AS clean_text,
  r.occurred_at AS ts
FROM records r
JOIN dm_thread t
  ON t.collection_id = r.collection_id
JOIN record_versions rv
  ON rv.id = r.current_version_id
JOIN people p
  ON p.id = r.author_person_id
WHERE r.record_type_key = 'messenger_message'
  AND rv.body_text IS NOT NULL
ORDER BY r.occurred_at ASC, r.id ASC;
```

## 2) Single group chat by Messenger thread path


```sql
SELECT
  p.display_name,
  rv.body_text AS clean_text,
  r.occurred_at AS ts
FROM records r
JOIN record_versions rv
  ON rv.id = r.current_version_id
JOIN collections c
  ON c.id = r.collection_id
JOIN people p
  ON p.id = r.author_person_id
WHERE c.external_path = 'inbox/<thread_slug>'
  AND r.record_type_key = 'messenger_message'
  AND rv.body_text IS NOT NULL
ORDER BY r.occurred_at ASC, r.id ASC;
```

## 3) Messages with reactions (raw payload details)

Reaction details (emoji + actor + optional timestamp) are currently preserved in
the linked `raw_items.payload_json.reactions` array.

```sql
SELECT
  p.display_name,
  rv.body_text AS clean_text,
  r.occurred_at AS ts,
  r.metadata->>'has_reactions' AS has_reactions,
  ri.payload_json->'reactions' AS reactions
FROM records r
JOIN record_versions rv
  ON rv.id = r.current_version_id
JOIN collections c
  ON c.id = r.collection_id
JOIN people p
  ON p.id = r.author_person_id
JOIN record_version_raw_items rvri
  ON rvri.record_version_id = rv.id
JOIN raw_items ri
  ON ri.id = rvri.raw_item_id
WHERE c.external_path = 'inbox/<thread_slug>'
  AND r.record_type_key = 'messenger_message'
  AND COALESCE((r.metadata->>'has_reactions')::boolean, false) = true
ORDER BY r.occurred_at ASC, r.id ASC;
```
