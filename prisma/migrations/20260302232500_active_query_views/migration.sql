CREATE VIEW "active_sources" AS
SELECT
  s.*
FROM "sources" s
WHERE s."deleted_at" IS NULL;

CREATE VIEW "active_people" AS
SELECT
  p.*
FROM "people" p
WHERE p."deleted_at" IS NULL;

CREATE VIEW "active_person_identities" AS
SELECT
  pi.*
FROM "person_identities" pi
JOIN "active_sources" s
  ON s."id" = pi."source_id"
WHERE pi."deleted_at" IS NULL;

CREATE VIEW "active_collections" AS
SELECT
  c.*
FROM "collections" c
JOIN "active_sources" s
  ON s."id" = c."source_id"
WHERE c."deleted_at" IS NULL;

CREATE VIEW "active_records" AS
SELECT
  r.*
FROM "records" r
JOIN "active_sources" s
  ON s."id" = r."source_id"
LEFT JOIN "active_collections" c
  ON c."id" = r."collection_id"
WHERE r."deleted_at" IS NULL
  AND (r."collection_id" IS NULL OR c."id" IS NOT NULL);

CREATE VIEW "active_media_assets" AS
SELECT
  ma.*
FROM "media_assets" ma
JOIN "active_sources" s
  ON s."id" = ma."source_id"
WHERE ma."deleted_at" IS NULL;

CREATE VIEW "active_raw_items" AS
SELECT
  ri.*
FROM "raw_items" ri
JOIN "active_sources" s
  ON s."id" = ri."source_id"
WHERE ri."deleted_at" IS NULL;
