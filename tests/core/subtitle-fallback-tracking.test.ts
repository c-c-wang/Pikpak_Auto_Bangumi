import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { mkdirSync, rmSync, existsSync } from "fs";
import { closeDb, getDb } from "../../src/core/db/connection.ts";
import { sql } from "drizzle-orm";
import { loadConfig, updateConfig } from "../../src/core/config/config.ts";
import { recordFallbackChain, getFallbackChain, recordFallbackAttempt } from "../../src/core/subtitle-validation/fallback-store.ts";

const TEST_CONFIG_PATH = "data/test-fallback-config.json";

function initTestDb() {
  const db = getDb(":memory:");
  db.run(sql`CREATE TABLE IF NOT EXISTS subtitle_decision_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    probe_result_id INTEGER NOT NULL,
    decision_state TEXT NOT NULL,
    confidence_basis_points INTEGER NOT NULL DEFAULT 0,
    reasons_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`);
  db.run(sql`CREATE TABLE IF NOT EXISTS subtitle_fallback_chains (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    decision_record_id INTEGER NOT NULL UNIQUE,
    source_id INTEGER,
    fallback_candidates TEXT NOT NULL DEFAULT '[]',
    attempt_count INTEGER NOT NULL DEFAULT 0,
    last_attempted_at TEXT,
    exhausted_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (decision_record_id) REFERENCES subtitle_decision_records(id) ON DELETE CASCADE
  )`);
  db.run(sql`CREATE TABLE IF NOT EXISTS rss_sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    poll_interval_ms INTEGER NOT NULL DEFAULT 300000,
    bangumi_subject_id INTEGER,
    mikan_bangumi_id INTEGER,
    last_success_at TEXT,
    last_error_at TEXT,
    last_error TEXT,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
}

beforeEach(() => {
  closeDb();
  initTestDb();
  loadConfig(TEST_CONFIG_PATH);
  updateConfig({ subtitleValidation: { enabled: true, remediationMode: "dry-run" } });
});

afterEach(() => {
  closeDb();
  if (existsSync(TEST_CONFIG_PATH)) {
    rmSync(TEST_CONFIG_PATH);
  }
});

describe("Fallback chain tracking", () => {
  test("records new fallback chain with candidates", () => {
    const db = getDb();
    // Create decision record
    db.run(sql`INSERT INTO subtitle_decision_records 
      (probe_result_id, decision_state, reasons_json, created_at) 
      VALUES (1, 'fail', '[]', datetime('now'))`);
    // Create source
    db.run(sql`INSERT INTO rss_sources 
      (name, url, enabled, created_at, updated_at) 
      VALUES ('test', 'http://test.com', 1, datetime('now'), datetime('now'))`);

    const chain = recordFallbackChain(1, 1, [2, 3, 4]);

    expect(chain.decisionRecordId).toBe(1);
    expect(chain.sourceId).toBe(1);
    expect(chain.fallbackCandidates).toEqual([2, 3, 4]);
    expect(chain.attemptCount).toBe(0);
    expect(chain.exhaustedAt).toBeNull();
  });

  test("retrieves fallback chain from database", () => {
    const db = getDb();
    // Create source
    db.run(sql`INSERT INTO rss_sources 
      (name, url, enabled, created_at, updated_at) 
      VALUES ('test', 'http://test.com', 1, datetime('now'), datetime('now'))`);
    db.run(sql`INSERT INTO subtitle_decision_records 
      (probe_result_id, decision_state, reasons_json, created_at) 
      VALUES (1, 'fail', '[]', datetime('now'))`);

    recordFallbackChain(1, 1, [2, 3]);
    const retrieved = getFallbackChain(1);

    expect(retrieved).not.toBeNull();
    expect(retrieved!.fallbackCandidates).toEqual([2, 3]);
  });

  test("records fallback attempt increments count", () => {
    const db = getDb();
    // Create source
    db.run(sql`INSERT INTO rss_sources 
      (name, url, enabled, created_at, updated_at) 
      VALUES ('test', 'http://test.com', 1, datetime('now'), datetime('now'))`);
    db.run(sql`INSERT INTO subtitle_decision_records 
      (probe_result_id, decision_state, reasons_json, created_at) 
      VALUES (1, 'fail', '[]', datetime('now'))`);

    recordFallbackChain(1, 1, [2, 3]);
    const updated = recordFallbackAttempt(1, 1, false);

    expect(updated.attemptCount).toBe(1);
    expect(updated.exhaustedAt).toBeNull();
    expect(updated.lastAttemptedAt).not.toBeNull();
  });

  test("marks chain as exhausted when limit reached", () => {
    const db = getDb();
    // Create source
    db.run(sql`INSERT INTO rss_sources 
      (name, url, enabled, created_at, updated_at) 
      VALUES ('test', 'http://test.com', 1, datetime('now'), datetime('now'))`);
    db.run(sql`INSERT INTO subtitle_decision_records 
      (probe_result_id, decision_state, reasons_json, created_at) 
      VALUES (1, 'fail', '[]', datetime('now'))`);

    recordFallbackChain(1, 1, [2, 3]);
    const exhausted = recordFallbackAttempt(1, 3, true);

    expect(exhausted.exhaustedAt).not.toBeNull();
  });

  test("tracks last attempted timestamp for cooldown", () => {
    const db = getDb();
    // Create source
    db.run(sql`INSERT INTO rss_sources 
      (name, url, enabled, created_at, updated_at) 
      VALUES ('test', 'http://test.com', 1, datetime('now'), datetime('now'))`);
    db.run(sql`INSERT INTO subtitle_decision_records 
      (probe_result_id, decision_state, reasons_json, created_at) 
      VALUES (1, 'fail', '[]', datetime('now'))`);

    recordFallbackChain(1, 1, [2]);
    const before = new Date();
    recordFallbackAttempt(1, 1, false);
    const after = new Date();
    
    const retrieved = getFallbackChain(1);
    const attemptTime = new Date(retrieved!.lastAttemptedAt!).getTime();

    expect(attemptTime).toBeGreaterThanOrEqual(before.getTime());
    expect(attemptTime).toBeLessThanOrEqual(after.getTime());
  });
});
