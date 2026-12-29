CREATE TABLE IF NOT EXISTS reports (
  ticket TEXT PRIMARY KEY,
  request_key TEXT NOT NULL UNIQUE,
  payload TEXT NOT NULL,
  created INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER NOT NULL,
  delivered INTEGER
);
CREATE INDEX IF NOT EXISTS pending ON reports(retry_at) WHERE delivered IS NULL;
CREATE INDEX IF NOT EXISTS recent_reports ON reports(created);
