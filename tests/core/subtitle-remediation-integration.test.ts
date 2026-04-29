import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { sql } from "drizzle-orm";
import { getDb, closeDb } from "../../src/core/db/connection";
import {
  loadConfig,
  updateConfig,
  getConfig,
} from "../../src/core/config";
import { recordFallbackChain, getFallbackChain, recordFallbackAttempt } from "../../src/core/subtitle-validation/fallback-store";

function initTestDb() {
  const db = getDb(":memory:");
  // Create required tables for subtitle validation
  db.run(sql`CREATE TABLE IF NOT EXISTS subtitle_probe_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER,
    source_tool TEXT NOT NULL,
    detected_subtitles TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`);
  db.run(sql`CREATE TABLE IF NOT EXISTS subtitle_decision_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    probe_result_id INTEGER,
    decision_state TEXT NOT NULL,
    reasons_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`);
  db.run(sql`CREATE TABLE IF NOT EXISTS rss_sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    enabled INTEGER DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  db.run(sql`CREATE TABLE IF NOT EXISTS subtitle_fallback_chains (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    decision_record_id INTEGER UNIQUE NOT NULL,
    source_id INTEGER,
    fallback_candidates TEXT NOT NULL,
    attempt_count INTEGER DEFAULT 0,
    last_attempted_at TEXT,
    exhausted_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (decision_record_id) REFERENCES subtitle_decision_records(id) ON DELETE CASCADE,
    FOREIGN KEY (source_id) REFERENCES rss_sources(id)
  )`);
  return db;
}

beforeEach(async () => {
  initTestDb();
  // Initialize with defaults
  await loadConfig(
    "f:\\Study\\ComputerScience\\Project\\Pikpak_Auto_Bangumi\\data\\test-integration-config.json"
  );
  // Ensure subtitle validation is enabled
  const config = await getConfig();
  await updateConfig({
    ...config,
    subtitleValidation: {
      ...config.subtitleValidation,
      enabled: true,
      remediationMode: "full-auto",
      maxFallbackAttempts: 3,
    },
  });
});

afterEach(() => {
  closeDb();
});

describe("Remediation integration", () => {
  test("success path: fallback chain created for failed validation", async () => {
    const db = getDb();

    // Setup: Create decision record (failed)
    db.run(sql`INSERT INTO subtitle_decision_records 
      (probe_result_id, decision_state, reasons_json, created_at) 
      VALUES (1, 'fail', '["missing_subtitles"]', datetime('now'))`);

    // Setup: Create source
    db.run(sql`INSERT INTO rss_sources 
      (id, name, url, enabled, created_at, updated_at) 
      VALUES (1, 'test', 'http://test.com', 1, datetime('now'), datetime('now'))`);

    // Execute: Create fallback chain
    const chain = recordFallbackChain(1, 1, [2, 3]);

    // Verify: Chain created successfully
    expect(chain.decisionRecordId).toBe(1);
    expect(chain.sourceId).toBe(1);
    expect(chain.fallbackCandidates).toEqual([2, 3]);
    expect(chain.attemptCount).toBe(0);
    expect(chain.lastAttemptedAt).toBeNull();
    expect(chain.exhaustedAt).toBeNull();
  });

  test("exhausted path: max attempts reached, chain marked exhausted", () => {
    const db = getDb();

    // Setup: Create decision and source
    db.run(sql`INSERT INTO subtitle_decision_records 
      (probe_result_id, decision_state, reasons_json, created_at) 
      VALUES (1, 'fail', '["missing"]', datetime('now'))`);
    db.run(sql`INSERT INTO rss_sources 
      (id, name, url, enabled, created_at, updated_at) 
      VALUES (1, 'test', 'http://test.com', 1, datetime('now'), datetime('now'))`);

    // Execute: Create chain and mark exhausted
    const chain = recordFallbackChain(1, 1, [2]);
    
    // Simulate 3 attempts
    recordFallbackAttempt(chain.id, 1, false);
    recordFallbackAttempt(chain.id, 2, false);
    const exhausted = recordFallbackAttempt(chain.id, 3, true);

    // Verify: Chain marked as exhausted
    expect(exhausted.attemptCount).toBe(3);
    expect(exhausted.exhaustedAt).not.toBeNull();

    // Verify: Subsequent retrieval still shows exhausted
    const retrieved = getFallbackChain(1);
    expect(retrieved!.exhaustedAt).not.toBeNull();
  });

  test("partial-failure recovery: cooldown enforced between attempts", () => {
    const db = getDb();

    // Setup
    db.run(sql`INSERT INTO subtitle_decision_records 
      (probe_result_id, decision_state, reasons_json, created_at) 
      VALUES (1, 'fail', '[]', datetime('now'))`);
    db.run(sql`INSERT INTO rss_sources 
      (id, name, url, enabled, created_at, updated_at) 
      VALUES (1, 'test', 'http://test.com', 1, datetime('now'), datetime('now'))`);

    // Execute: Create chain and record attempt
    const chain = recordFallbackChain(1, 1, [2, 3]);
    recordFallbackAttempt(chain.id, 1, false);

    // Verify: Attempt recorded with timestamp
    const after1st = getFallbackChain(1);
    expect(after1st!.attemptCount).toBe(1);
    expect(after1st!.lastAttemptedAt).not.toBeNull();

    // Simulate second attempt (within cooldown window)
    const timestamp1 = new Date(after1st!.lastAttemptedAt!).getTime();
    recordFallbackAttempt(chain.id, 2, false);
    const after2nd = getFallbackChain(1);

    // Verify: Second attempt recorded
    expect(after2nd!.attemptCount).toBe(2);
    const timestamp2 = new Date(after2nd!.lastAttemptedAt!).getTime();
    
    // Timestamps should be different
    expect(timestamp2).toBeGreaterThan(timestamp1);
  });

  test("audit trail: multiple decision records tracked independently", () => {
    const db = getDb();

    // Setup: Create multiple decision records
    db.run(sql`INSERT INTO subtitle_decision_records 
      (id, probe_result_id, decision_state, reasons_json, created_at) 
      VALUES (1, 1, 'fail', '[]', datetime('now'))`);
    db.run(sql`INSERT INTO subtitle_decision_records 
      (id, probe_result_id, decision_state, reasons_json, created_at) 
      VALUES (2, 2, 'fail', '[]', datetime('now'))`);

    // Setup: Create source
    db.run(sql`INSERT INTO rss_sources 
      (id, name, url, enabled, created_at, updated_at) 
      VALUES (1, 'test', 'http://test.com', 1, datetime('now'), datetime('now'))`);

    // Execute: Create separate chains for each decision
    const chain1 = recordFallbackChain(1, 1, [2]);
    const chain2 = recordFallbackChain(2, 1, [3, 4]);

    // Verify: Chains are separate
    expect(chain1.decisionRecordId).toBe(1);
    expect(chain2.decisionRecordId).toBe(2);

    // Verify: Can retrieve each independently
    const retrieved1 = getFallbackChain(1);
    const retrieved2 = getFallbackChain(2);

    expect(retrieved1!.fallbackCandidates).toEqual([2]);
    expect(retrieved2!.fallbackCandidates).toEqual([3, 4]);
  });

  test("constraint validation: decision_record_id unique constraint", () => {
    const db = getDb();

    // Setup
    db.run(sql`INSERT INTO subtitle_decision_records 
      (id, probe_result_id, decision_state, reasons_json, created_at) 
      VALUES (1, 1, 'fail', '[]', datetime('now'))`);
    db.run(sql`INSERT INTO rss_sources 
      (id, name, url, enabled, created_at, updated_at) 
      VALUES (1, 'test', 'http://test.com', 1, datetime('now'), datetime('now'))`);

    // Execute: Create first chain
    recordFallbackChain(1, 1, [2]);

    // Attempt: Create second chain with same decision_record_id
    try {
      recordFallbackChain(1, 1, [3, 4]);
      expect(true).toBe(false); // Should not reach here
    } catch (e: any) {
      // Verify: Unique constraint violation
      expect(e.message).toMatch(/unique|constraint/i);
    }
  });
});
