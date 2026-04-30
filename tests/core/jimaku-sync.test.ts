import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { resolve } from "path";
import { closeDb, getDb } from "../../src/core/db/connection.ts";
import { processJimakuSubject, type JimakuRolloutSubject } from "../../src/core/jimaku/runner.ts";
import {
  buildJimakuSyncSummary,
  listJimakuSyncStates,
  syncJimakuSubjects,
} from "../../src/core/jimaku/sync.ts";

const TEST_DIR = resolve("temp", "jimaku-sync-repeat-test");

function initTestDb() {
  const db = getDb(":memory:");
  db.run(sql`CREATE TABLE IF NOT EXISTS jimaku_subject_sync_state (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id INTEGER NOT NULL,
    subject_title TEXT NOT NULL,
    season_number INTEGER NOT NULL,
    sync_mode TEXT NOT NULL,
    run_status TEXT NOT NULL,
    entry_id INTEGER,
    entry_title TEXT,
    selected_subtitle_name TEXT,
    output_path TEXT,
    requires_manual_confirmation INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    last_synced_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(subject_id)
  )`);
  db.run(sql`CREATE TABLE IF NOT EXISTS jimaku_delivery_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subtitle_name TEXT NOT NULL,
    download_url TEXT NOT NULL,
    target_video_path TEXT NOT NULL,
    sidecar_path TEXT,
    cloud_parent_id TEXT,
    cloud_file_id TEXT,
    delivery_mode TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    error_message TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  db.run(sql`CREATE TABLE IF NOT EXISTS jimaku_subtitle_candidates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id INTEGER NOT NULL,
    subject_title TEXT NOT NULL,
    season_number INTEGER NOT NULL,
    entry_id INTEGER,
    entry_title TEXT,
    candidate_key TEXT NOT NULL UNIQUE,
    source_entry_id INTEGER,
    subtitle_name TEXT NOT NULL,
    download_url TEXT NOT NULL,
    source_size_bytes INTEGER,
    uploaded_at TEXT,
    match_status TEXT NOT NULL DEFAULT 'pending',
    match_confidence_basis_points INTEGER NOT NULL DEFAULT 0,
    matched_episode_number INTEGER,
    match_reason TEXT,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  db.run(sql`CREATE TABLE IF NOT EXISTS jimaku_subtitle_decision_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    candidate_id INTEGER NOT NULL,
    decision_state TEXT NOT NULL DEFAULT 'pending',
    language_tag TEXT NOT NULL DEFAULT 'unknown',
    language_evidence_json TEXT NOT NULL DEFAULT '[]',
    delete_reason TEXT,
    decided_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  db.run(sql`CREATE TABLE IF NOT EXISTS jimaku_subtitle_lifecycle_state (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    candidate_id INTEGER NOT NULL UNIQUE,
    current_status TEXT NOT NULL DEFAULT 'discovered',
    local_file_path TEXT,
    local_file_size_bytes INTEGER,
    final_file_name TEXT,
    final_file_path TEXT,
    last_action_name TEXT NOT NULL DEFAULT 'discover',
    last_action_reason TEXT,
    downloaded_at TEXT,
    language_checked_at TEXT,
    deleted_at TEXT,
    renamed_at TEXT,
    last_action_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
}

beforeEach(() => {
  closeDb();
  initTestDb();
  rmSync(TEST_DIR, { recursive: true, force: true });
  mkdirSync(TEST_DIR, { recursive: true });
});

afterEach(() => {
  closeDb();
  rmSync(TEST_DIR, { recursive: true, force: true });
});

describe("Jimaku sync service", () => {
  test("persists rollout results and returns a compact summary", async () => {
    const summary = await syncJimakuSubjects({
      mode: "download",
      maxSubjects: 2,
      subjectCadenceMs: 30_000,
      subjectTimeoutMs: 30_000,
    }, {
      prepareSubjects: async () => [
        {
          subjectId: 101,
          season: 1,
          titles: ["Alpha"],
          episodeCandidates: [],
        },
        {
          subjectId: 102,
          season: 2,
          titles: ["Beta Season 2"],
          episodeCandidates: [],
        },
      ],
      executeRollout: async () => ({
        counts: {
          harvested: 0,
          downloaded: 1,
          delivered: 0,
          manual_confirmation: 1,
          timed_out: 0,
          failed: 0,
          skipped: 0,
        },
        results: [
          {
            subjectId: 101,
            status: "downloaded",
            entryId: 5001,
            entryTitle: "Alpha",
            selectedSubtitleName: "Alpha - 01.ass",
            outputPath: "temp/alpha/Alpha - 01.ass",
          },
          {
            subjectId: 102,
            status: "manual_confirmation",
            entryId: 5002,
            entryTitle: "Beta Season 2",
            selectedSubtitleName: "Beta S02E01.ass",
            reason: "multiple episode targets scored similarly",
            requiresManualConfirmation: true,
          },
        ],
      }),
      nowIso: () => "2026-04-27T14:30:00.000Z",
    });

    const states = listJimakuSyncStates();
    expect(states).toHaveLength(2);
    expect(states[0]).toMatchObject({
      subjectId: 102,
      runStatus: "manual_confirmation",
      selectedSubtitleName: "Beta S02E01.ass",
    });
    expect(states[1]).toMatchObject({
      subjectId: 101,
      runStatus: "downloaded",
      outputPath: "temp/alpha/Alpha - 01.ass",
    });
    expect(summary.counts.downloaded).toBe(1);
    expect(summary.counts.manualConfirmation).toBe(1);
    expect(summary.metrics.parseStabilityRate).toBeNull();
    expect(summary.metrics.rollbackSuggested).toBe(false);
  });

  test("status summary includes matched delivery task state for push visibility", () => {
    const db = getDb();
    db.run(sql`INSERT INTO jimaku_subject_sync_state (
      subject_id, subject_title, season_number, sync_mode, run_status, entry_id, entry_title,
      selected_subtitle_name, output_path, requires_manual_confirmation, error_message,
      last_synced_at, created_at, updated_at
    ) VALUES (
      515594, 'Tensei Shitara Slime Datta Ken 4th Season', 4, 'delivery', 'delivered', 11786,
      'Tensei Shitara Slime Datta Ken 4th Season', '[SubGroup] Tensei Shitara Slime Datta Ken S04E01 [CHS].ass',
      'temp/slime/Tensei Shitara Slime Datta Ken S04E01.chs.ass', 0, NULL,
      '2026-04-27T14:31:00.000Z', '2026-04-27T14:31:00.000Z', '2026-04-27T14:31:00.000Z'
    )`);
    db.run(sql`INSERT INTO jimaku_delivery_tasks (
      subtitle_name, download_url, target_video_path, sidecar_path, cloud_parent_id, cloud_file_id,
      delivery_mode, status, error_message, created_at, updated_at
    ) VALUES (
      '[SubGroup] Tensei Shitara Slime Datta Ken S04E01 [CHS].ass',
      'https://jimaku.cc/entry/11786/download/file.ass',
      'temp/slime/Tensei Shitara Slime Datta Ken S04E01.mkv',
      'temp/slime/Tensei Shitara Slime Datta Ken S04E01.chs.ass',
      'cloud-folder-1', 'cloud-file-1', 'cloud', 'delivered', NULL,
      '2026-04-27T14:31:00.000Z', '2026-04-27T14:31:00.000Z'
    )`);

    const summary = buildJimakuSyncSummary();
    expect(summary.items).toHaveLength(1);
    expect(summary.items[0]).toMatchObject({
      subjectId: 515594,
      runStatus: "delivered",
      pushStatus: "delivered",
      cloudFileId: "cloud-file-1",
    });
    expect(summary.metrics.deliveryFailureRate).toBe(0);
    expect(summary.metrics.rollbackSuggested).toBe(false);
  });

  test("status summary tolerates backup databases without delivery task table", () => {
    const db = getDb();
    db.run(sql`DROP TABLE jimaku_delivery_tasks`);
    db.run(sql`INSERT INTO jimaku_subject_sync_state (
      subject_id, subject_title, season_number, sync_mode, run_status,
      requires_manual_confirmation, last_synced_at, created_at, updated_at
    ) VALUES (
      600001, 'Legacy Backup Subject', 1, 'download', 'downloaded',
      0, '2026-04-27T14:32:00.000Z', '2026-04-27T14:32:00.000Z', '2026-04-27T14:32:00.000Z'
    )`);

    const summary = buildJimakuSyncSummary();
    expect(summary.items).toHaveLength(1);
    expect(summary.items[0]).toMatchObject({
      subjectId: 600001,
      pushStatus: null,
      cloudFileId: null,
    });
  });

  test("delivery summary suggests rollback when failure rate breaches threshold", () => {
    const db = getDb();
    db.run(sql`INSERT INTO jimaku_subject_sync_state (
      subject_id, subject_title, season_number, sync_mode, run_status,
      requires_manual_confirmation, last_synced_at, created_at, updated_at
    ) VALUES
      (700001, 'Delivery Subject 1', 1, 'delivery', 'delivered', 0, '2026-04-27T14:33:00.000Z', '2026-04-27T14:33:00.000Z', '2026-04-27T14:33:00.000Z'),
      (700002, 'Delivery Subject 2', 1, 'delivery', 'failed', 0, '2026-04-27T14:33:01.000Z', '2026-04-27T14:33:01.000Z', '2026-04-27T14:33:01.000Z')
    `);

    const summary = buildJimakuSyncSummary({
      mode: "delivery",
      rollbackFailureRateThreshold: 0.4,
    });

    expect(summary.metrics.deliveryFailureRate).toBe(0.5);
    expect(summary.metrics.rollbackSuggested).toBe(true);
    expect(summary.metrics.rollbackReason).toContain("threshold 0.4");
  });

  test("repeated sync runs skip finalized subtitles and keep only incremental work", async () => {
    const subject: JimakuRolloutSubject = {
      subjectId: 880001,
      season: 2,
      titles: ["[Oshi no Ko] 2nd Season"],
      episodeCandidates: [{
        subjectId: 880001,
        subjectTitle: "[Oshi no Ko] 2nd Season",
        aliases: [],
        season: 2,
        episode: 1,
        episodeTitle: "Episode 1",
      }],
    };
    let downloadCount = 0;

    const executeRollout = async (subjects: JimakuRolloutSubject[]) => {
      const results = await Promise.all(subjects.map((item) => processJimakuSubject(item, {
        mode: "download",
        maxPages: 1,
        allowedExtensions: ["ass"],
        preferredLanguages: ["CHS"],
        languageWhitelist: ["chinese"],
        deletePolicy: "observe-only",
        skipDownloadedCandidates: true,
        skipDeletedCandidates: true,
        skipRenamedCandidates: true,
        matchThreshold: 0.8,
        maxAgeDays: 30,
        stagingDir: TEST_DIR,
        searchEntries: async () => [{ entryId: 5935, title: "[Oshi no Ko] 2nd Season" }],
        fetchEntry: async () => ({
          entryId: 5935,
          title: "[Oshi no Ko] 2nd Season",
          pagination: { currentPage: 1, totalPages: 1, nextPage: null },
          items: [{
            name: "[SubGroup] [Oshi no Ko] S02E01 [CHS].ass",
            downloadUrl: "https://jimaku.cc/entry/5935/download/file.ass",
            sizeLabel: "1.2 MB",
            sizeBytes: 1_200_000,
            publishLabel: "2天前",
            extension: "ass",
            languageHints: ["CHS"],
            season: 2,
            episode: 1,
          }],
        }),
        stageDownload: async () => {
          downloadCount += 1;
          const filePath = resolve(TEST_DIR, `sync-repeat-${downloadCount}.ass`);
          writeFileSync(filePath, `sync-repeat-${downloadCount}`);
          return { filePath };
        },
      })));

      const counts = {
        harvested: 0,
        downloaded: 0,
        delivered: 0,
        manual_confirmation: 0,
        timed_out: 0,
        failed: 0,
        skipped: 0,
      };
      for (const result of results) {
        counts[result.status] += 1;
      }

      return { results, counts };
    };

    const first = await syncJimakuSubjects({
      mode: "download",
      maxSubjects: 1,
      subjectCadenceMs: 0,
      subjectTimeoutMs: 30_000,
    }, {
      prepareSubjects: async () => [subject],
      executeRollout,
      nowIso: () => "2026-04-30T02:00:00.000Z",
    });

    const second = await syncJimakuSubjects({
      mode: "download",
      maxSubjects: 1,
      subjectCadenceMs: 0,
      subjectTimeoutMs: 30_000,
    }, {
      prepareSubjects: async () => [subject],
      executeRollout,
      nowIso: () => "2026-04-30T02:05:00.000Z",
    });

    expect(first.counts.downloaded).toBe(1);
    expect(second.counts.skipped).toBe(1);
    expect(downloadCount).toBe(1);
  });
});