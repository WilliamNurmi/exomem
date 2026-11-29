CREATE TABLE chat_reaction_snapshots (
  id bigserial PRIMARY KEY,
  source_id uuid NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  snapshot_key text NOT NULL,
  UNIQUE(source_id, snapshot_key)
);

CREATE TABLE chat_reaction_observations (
  record_id uuid NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  snapshot_id bigint NOT NULL REFERENCES chat_reaction_snapshots(id) ON DELETE CASCADE,
  locator text NOT NULL,
  coverage text NOT NULL,
  continuity_key text,
  target_author text,
  target_parts jsonb NOT NULL,
  observed jsonb NOT NULL,
  effective jsonb NOT NULL,
  PRIMARY KEY(record_id,snapshot_id)
);
CREATE INDEX chat_reaction_lookup ON chat_reaction_observations USING gin (effective jsonb_path_ops);
CREATE VIEW current_chat_reactions AS
 SELECT DISTINCT ON (record_id) record_id,snapshot_id,coverage,observed,effective,locator
 FROM chat_reaction_observations ORDER BY record_id,snapshot_id DESC;
