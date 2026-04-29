import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { closeDb, getDb } from "../../src/core/db/connection.ts";
import { decideSubtitleValidation, type SubtitleValidationPolicy } from "../../src/core/subtitle-validation/decision-engine.ts";
import {
  listRemediationAuditTrail,
  listSubtitleDecisionHistory,
  recordRemediationActionLogs,
  recordRemediationAttempt,
  recordSubtitleDecision,
  recordSubtitleProbeResult,
} from "../../src/core/subtitle-validation/store.ts";

function initTestDb() {
  const db = getDb(":memory:");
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

const policy: SubtitleValidationPolicy = {
  minConfidence: 0.8,
  acceptedLanguageTags: ["chi", "chs", "zh"],
  acceptedTitleKeywords: ["简体", "chs", "sc"],
};

beforeEach(() => {
  closeDb();
  initTestDb();
});

afterEach(() => {
  closeDb();
});

describe("Subtitle validation persistence", () => {
  test("persists probe/decision/remediation records and replays audit trail", () => {
    const probeResultId = recordSubtitleProbeResult({
      filePath: "temp/video.mkv",
      result: {
        tool: "ffprobe",
        success: true,
        tracks: [{ index: 2, languageTag: "chi", title: "简体", codec: "ass", dispositionDefault: true }],
        rawOutput: "{}",
      },
    });

    const decision = decideSubtitleValidation({
      tool: "ffprobe",
      success: true,
      tracks: [{ index: 2, languageTag: "chi", title: "简体", codec: "ass", dispositionDefault: true }],
      rawOutput: "{}",
    }, policy);

    const decisionRecordId = recordSubtitleDecision({ probeResultId, decision });
    const attemptId = recordRemediationAttempt({
      decisionRecordId,
      mode: "manual-confirm",
      status: "action-complete",
      reason: "approved by operator",
    });

    recordRemediationActionLogs(attemptId, [
      { name: "delete-local", status: "executed" },
      { name: "enqueue-fallback-group", status: "executed" },
    ]);

    const history = listSubtitleDecisionHistory();
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      decisionRecordId,
      probeResultId,
      filePath: "temp/video.mkv",
      state: "pass",
    });

    const auditTrail = listRemediationAuditTrail();
    expect(auditTrail).toHaveLength(1);
    expect(auditTrail[0]).toMatchObject({
      attemptId,
      mode: "manual-confirm",
      status: "action-complete",
      actions: [
        { name: "delete-local", status: "executed" },
        { name: "enqueue-fallback-group", status: "executed" },
      ],
    });
  });
});
