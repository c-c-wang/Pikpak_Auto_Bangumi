ALTER TABLE episode_delivery_state ADD COLUMN danmaku_failure_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE episode_delivery_state ADD COLUMN danmaku_next_retry_at TEXT;
ALTER TABLE episode_delivery_state ADD COLUMN danmaku_last_error TEXT;
ALTER TABLE episode_delivery_state ADD COLUMN danmaku_episode_id INTEGER;