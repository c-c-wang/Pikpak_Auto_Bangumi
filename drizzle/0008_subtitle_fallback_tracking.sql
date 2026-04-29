-- Add subtitle remediation fallback tracking table
CREATE TABLE IF NOT EXISTS subtitle_fallback_chains (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  decision_record_id INTEGER NOT NULL UNIQUE,
  source_id INTEGER,
  fallback_candidates TEXT NOT NULL DEFAULT '[]', -- JSON array of source IDs
  attempt_count INTEGER NOT NULL DEFAULT 0,
  last_attempted_at TEXT,
  exhausted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (decision_record_id) REFERENCES subtitle_decision_records(id) ON DELETE CASCADE,
  FOREIGN KEY (source_id) REFERENCES rss_sources(id)
);

CREATE INDEX IF NOT EXISTS idx_fallback_chains_decision ON subtitle_fallback_chains(decision_record_id);
CREATE INDEX IF NOT EXISTS idx_fallback_chains_exhausted ON subtitle_fallback_chains(exhausted_at);
