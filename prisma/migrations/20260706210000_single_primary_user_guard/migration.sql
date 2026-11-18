-- Enforce the single-primary-user invariant at the database level: test and
-- ingest runs must not be able to reintroduce duplicate primary users
-- (fixture/dev artifacts did exactly that once). At most one active people
-- row may carry is_primary_user; soft-deleted rows are exempt.
CREATE UNIQUE INDEX "people_single_primary_user_guard"
  ON "people" ((true))
  WHERE "is_primary_user" AND "deleted_at" IS NULL;
