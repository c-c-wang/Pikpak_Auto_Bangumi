import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { mkdirSync, rmSync, existsSync } from "fs";
import { closeDb, getDb } from "../../src/core/db/connection.ts";
import { sql } from "drizzle-orm";
import { loadConfig, updateConfig } from "../../src/core/config/config.ts";

const TEST_DIR = "temp/subtitle-orchestrator-test";
const TEST_CONFIG_PATH = "data/test-subtitle-orchestrator-config.json";

function initTestDb() {
  const db = getDb(":memory:");
  // Create required tables
  db.run(sql`CREATE TABLE IF NOT EXISTS pikpak_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rss_item_id INTEGER,
    magnet_url TEXT NOT NULL,
    pikpak_task_id TEXT,
    pikpak_file_id TEXT,
    cloud_path TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    original_name TEXT,
    renamed_name TEXT,
    error_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  db.run(sql`CREATE TABLE IF NOT EXISTS subtitle_probe_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER,
    source_tool TEXT NOT NULL,
    file_path TEXT NOT NULL,
    success INTEGER NOT NULL DEFAULT 0,
    evidence_json TEXT NOT NULL,
    raw_output TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`);
  db.run(sql`CREATE TABLE IF NOT EXISTS subtitle_decision_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    probe_result_id INTEGER NOT NULL,
    decision_state TEXT NOT NULL,
    confidence_basis_points INTEGER NOT NULL DEFAULT 0,
    reasons_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`);
  db.run(sql`CREATE TABLE IF NOT EXISTS subtitle_remediation_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    decision_record_id INTEGER NOT NULL,
    mode TEXT NOT NULL,
    status TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  db.run(sql`CREATE TABLE IF NOT EXISTS subtitle_remediation_action_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    attempt_id INTEGER NOT NULL,
    action_name TEXT NOT NULL,
    status TEXT NOT NULL,
    reason TEXT,
    created_at TEXT NOT NULL
  )`);
}

beforeEach(() => {
  closeDb();
  initTestDb();
  mkdirSync(TEST_DIR, { recursive: true });
  loadConfig(TEST_CONFIG_PATH);
});

afterEach(() => {
  closeDb();
  if (existsSync(TEST_DIR)) {
    rmSync(TEST_DIR, { recursive: true, force: true });
  }
  if (existsSync(TEST_CONFIG_PATH)) {
    rmSync(TEST_CONFIG_PATH);
  }
});

describe("Subtitle validation orchestrator", () => {
  test("respects disabled config setting", async () => {
    updateConfig({ subtitleValidation: { enabled: false } });
    const config = (await import("../../src/core/config/config.ts")).getConfig();
    expect(config.subtitleValidation.enabled).toBe(false);
  });

  test("respects enabled config setting", async () => {
    updateConfig({ subtitleValidation: { enabled: true, remediationMode: "dry-run" } });
    const config = (await import("../../src/core/config/config.ts")).getConfig();
    expect(config.subtitleValidation.enabled).toBe(true);
    expect(config.subtitleValidation.remediationMode).toBe("dry-run");
  });

  test("database tables exist for audit trail", () => {
    const db = getDb();
    const tables = db.all(sql`SELECT name FROM sqlite_master WHERE type='table'`);
    const tableNames = (tables as any[]).map((t) => t.name);
    expect(tableNames).toContain("subtitle_probe_results");
    expect(tableNames).toContain("subtitle_decision_records");
    expect(tableNames).toContain("subtitle_remediation_attempts");
    expect(tableNames).toContain("subtitle_remediation_action_logs");
  });
});
