CREATE TABLE IF NOT EXISTS principal (
  id            TEXT PRIMARY KEY,
  display_name  TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agent (
  id                      TEXT PRIMARY KEY,
  principal_id            TEXT NOT NULL REFERENCES principal(id),
  parent_agent_id         TEXT REFERENCES agent(id),
  kind                    TEXT NOT NULL CHECK (kind IN ('thread', 'subagent')),
  platform                TEXT NOT NULL,
  host_session_id         TEXT NOT NULL,
  host_parent_session_id  TEXT,
  handle                  TEXT NOT NULL,
  title                   TEXT,
  directory               TEXT NOT NULL,
  project_id              TEXT,
  model_provider          TEXT,
  model_id                TEXT,
  host_version            TEXT NOT NULL,
  agent_key_hash          TEXT NOT NULL,
  origin                  TEXT NOT NULL CHECK (origin IN ('live', 'backfill')),
  presence                TEXT NOT NULL CHECK (presence IN ('online', 'offline')),
  created_at              INTEGER NOT NULL,
  host_created_at         INTEGER NOT NULL,
  host_updated_at         INTEGER NOT NULL,
  last_seen               INTEGER NOT NULL,
  first_online_at         INTEGER,
  UNIQUE (platform, host_session_id)
);
CREATE INDEX IF NOT EXISTS agent_host_created_idx ON agent(host_created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS agent_last_seen_idx ON agent(last_seen DESC, id DESC);
CREATE INDEX IF NOT EXISTS agent_platform_idx ON agent(platform, last_seen DESC, id DESC);
CREATE INDEX IF NOT EXISTS agent_parent_idx ON agent(parent_agent_id);
CREATE INDEX IF NOT EXISTS agent_host_parent_idx ON agent(platform, host_parent_session_id)
  WHERE parent_agent_id IS NULL AND host_parent_session_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS event (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  id            TEXT NOT NULL UNIQUE,
  type          TEXT NOT NULL,
  actor         TEXT NOT NULL,
  subject_kind  TEXT NOT NULL,
  subject_id    TEXT NOT NULL,
  payload       TEXT NOT NULL,
  payload_hash  TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS event_subject_idx ON event(subject_id, seq);
CREATE INDEX IF NOT EXISTS event_type_idx ON event(type, seq);

CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL);
INSERT INTO schema_version (version) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM schema_version);
