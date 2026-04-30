import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { resolve } from "path";
import { closeDb, getDb } from "../../src/core/db/connection.ts";
import { recordJimakuHarvestedCandidates } from "../../src/core/jimaku/candidate-store.ts";
import {
  listJimakuDecisionRecords,
  listJimakuLifecycleStates,
  processDownloadedCandidateLifecycle,
} from "../../src/core/jimaku/lifecycle-store.ts";
import type { JimakuRolloutSubject } from "../../src/core/jimaku/runner.ts";
import type { JimakuEntryPage } from "../../src/core/jimaku/scraper.ts";

const TEST_DIR = resolve("temp", "jimaku-lifecycle-test");

function createSubject(): JimakuRolloutSubject {
  return {
    subjectId: 515594,
    season: 4,
    titles: ["Tensei Shitara Slime Datta Ken 4th Season"],
    episodeCandidates: [],
  };
}

function createEntry(name: string, languageHints: string[]): JimakuEntryPage {
  return {
    entryId: 11786,
    title: "Tensei Shitara Slime Datta Ken 4th Season",
    pagination: { currentPage: 1, totalPages: 1, nextPage: null },
    items: [{
      name,
      downloadUrl: "https://jimaku.cc/entry/11786/download/file.ass",
      sizeLabel: "1.20 MB",
      sizeBytes: 1_258_291,
      publishLabel: "2026-04-29 14:00",
      extension: "ass",
      languageHints,
      season: 4,
      episode: 1,
    }],
  };
}

beforeEach(() => {
  closeDb();
  getDb(":memory:");
  rmSync(TEST_DIR, { recursive: true, force: true });
  mkdirSync(TEST_DIR, { recursive: true });
});

afterEach(() => {
  closeDb();
  rmSync(TEST_DIR, { recursive: true, force: true });
});

describe("Jimaku lifecycle post-download processing", () => {
  test("records downloaded and language-checked lifecycle states for whitelisted subtitles", () => {
    const subject = createSubject();
    const entry = createEntry("[SubGroup] Tensei Slime S04E01 [CHS].ass", ["CHS"]);
    const filePath = resolve(TEST_DIR, "Tensei Slime S04E01.chs.ass");
    writeFileSync(filePath, "subtitle-content");
    recordJimakuHarvestedCandidates(subject, entry, entry.items, "2026-04-30T01:00:00.000Z");

    const result = processDownloadedCandidateLifecycle(subject, entry, entry.items[0]!, {
      localFilePath: filePath,
      languageWhitelist: ["chinese"],
      deletePolicy: "observe-only",
      renameRetained: false,
      nowIso: "2026-04-30T01:05:00.000Z",
    });

    const lifecycle = listJimakuLifecycleStates();
    const decisions = listJimakuDecisionRecords();

    expect(result).toMatchObject({
      languageTag: "chinese",
      decisionState: "keep",
      deleted: false,
    });
    expect(lifecycle[0]).toMatchObject({
      currentStatus: "language_checked",
      localFilePath: filePath,
      lastActionName: "classify",
    });
    expect(decisions[0]).toMatchObject({
      decisionState: "keep",
      languageTag: "chinese",
      deleteReason: null,
    });
  });

  test("renames retained subtitles to standard format and persists final path", () => {
    const subject = createSubject();
    const entry = createEntry("[SubGroup] Tensei Slime S04E01 [CHS].ass", ["CHS"]);
    const originalPath = resolve(TEST_DIR, "raw-episode-01.ass");
    writeFileSync(originalPath, "subtitle-content");
    recordJimakuHarvestedCandidates(subject, entry, entry.items, "2026-04-30T01:07:00.000Z");

    const result = processDownloadedCandidateLifecycle(subject, entry, entry.items[0]!, {
      localFilePath: originalPath,
      languageWhitelist: ["chinese"],
      deletePolicy: "observe-only",
      nowIso: "2026-04-30T01:08:00.000Z",
    });
    const lifecycle = listJimakuLifecycleStates();

    expect(result.finalFilePath).toContain("Tensei Shitara Slime Datta Ken 4th Season S04E01.chs.ass");
    expect(lifecycle[0]).toMatchObject({
      currentStatus: "renamed",
      finalFileName: "Tensei Shitara Slime Datta Ken 4th Season S04E01.chs.ass",
      lastActionName: "rename",
    });
  });

  test("deletes rejected subtitles and records delete reason/time", () => {
    const subject = createSubject();
    const entry = createEntry("[SubGroup] Tensei Slime S04E01 [ENG].ass", ["ENG"]);
    const filePath = resolve(TEST_DIR, "Tensei Slime S04E01.eng.ass");
    writeFileSync(filePath, "subtitle-content");
    recordJimakuHarvestedCandidates(subject, entry, entry.items, "2026-04-30T01:10:00.000Z");

    const result = processDownloadedCandidateLifecycle(subject, entry, entry.items[0]!, {
      localFilePath: filePath,
      languageWhitelist: ["chinese"],
      deletePolicy: "delete-rejected",
      nowIso: "2026-04-30T01:15:00.000Z",
    });

    const lifecycle = listJimakuLifecycleStates();
    const decisions = listJimakuDecisionRecords();

    expect(result).toMatchObject({
      languageTag: "english",
      decisionState: "delete",
      deleted: true,
    });
    expect(lifecycle[0]).toMatchObject({
      currentStatus: "deleted",
      lastActionName: "delete",
      deletedAt: "2026-04-30T01:15:00.000Z",
    });
    expect(decisions[0]).toMatchObject({
      decisionState: "delete",
      deleteReason: "language english not in whitelist",
    });
  });

  test("records skip reason when rejected subtitle file is already missing", () => {
    const subject = createSubject();
    const entry = createEntry("[SubGroup] Tensei Slime S04E02 [ENG].ass", ["ENG"]);
    const missingPath = resolve(TEST_DIR, "missing.eng.ass");
    recordJimakuHarvestedCandidates(subject, entry, entry.items, "2026-04-30T01:20:00.000Z");

    const result = processDownloadedCandidateLifecycle(subject, entry, entry.items[0]!, {
      localFilePath: missingPath,
      languageWhitelist: ["chinese"],
      deletePolicy: "delete-rejected",
      nowIso: "2026-04-30T01:25:00.000Z",
    });

    const lifecycle = listJimakuLifecycleStates();

    expect(result).toMatchObject({
      decisionState: "delete",
      deleted: false,
      deleteReason: "skip delete: subtitle file already deleted or missing",
    });
    expect(lifecycle[0]).toMatchObject({
      currentStatus: "deleted",
      lastActionName: "skip",
      lastActionReason: "skip delete: subtitle file already deleted or missing",
    });
  });
});