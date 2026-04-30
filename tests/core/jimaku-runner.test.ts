import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { resolve } from "path";
import { closeDb, getDb } from "../../src/core/db/connection.ts";
import { listJimakuHarvestedCandidates } from "../../src/core/jimaku/candidate-store.ts";
import type { JimakuEpisodeCandidate } from "../../src/core/jimaku/normalizer.ts";
import {
  processJimakuSubject,
  runJimakuRollout,
  type JimakuRolloutSubject,
} from "../../src/core/jimaku/runner.ts";

const TEST_DIR = resolve("temp", "jimaku-runner-test");

function createEntryItem(name: string) {
  return {
    name,
    downloadUrl: "https://jimaku.cc/entry/5935/download/file.ass",
    sizeLabel: "1.2 MB",
    sizeBytes: 1_200_000,
    publishLabel: "2天前",
    extension: "ass",
    languageHints: ["CHS"],
    season: 2,
    episode: 1,
  };
}

function createCandidate(subjectId: number, episode: number, title = "[Oshi no Ko] 2nd Season"): JimakuEpisodeCandidate {
  return {
    subjectId,
    subjectTitle: title,
    aliases: ["Oshi no Ko 2nd Season"],
    season: 2,
    episode,
    episodeTitle: `Episode ${episode}`,
  };
}

function createSubject(subjectId: number, overrides: Partial<JimakuRolloutSubject> = {}): JimakuRolloutSubject {
  return {
    subjectId,
    season: 2,
    titles: ["Oshi no Ko 2nd Season", "【我推的孩子】第2季"],
    episodeCandidates: [createCandidate(subjectId, 1)],
    ...overrides,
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
  mock.restore();
});

describe("Jimaku rollout runner", () => {
  test("processes at most the configured number of subjects and enforces subject cadence", async () => {
    const processed: number[] = [];
    const waits: number[] = [];

    const result = await runJimakuRollout([
      createSubject(1),
      createSubject(2),
      createSubject(3),
    ], {
      maxSubjects: 2,
      subjectCadenceMs: 30_000,
      subjectTimeoutMs: 30_000,
      processSubject: async (subject) => {
        processed.push(subject.subjectId);
        return {
          subjectId: subject.subjectId,
          status: "harvested",
        };
      },
      waitImpl: async (ms) => {
        waits.push(ms);
      },
    });

    expect(processed).toEqual([1, 2]);
    expect(waits).toHaveLength(1);
    expect(waits[0]).toBeGreaterThanOrEqual(29_990);
    expect(waits[0]).toBeLessThanOrEqual(30_000);
    expect(result.results.map((item) => item.subjectId)).toEqual([1, 2]);
    expect(result.counts.harvested).toBe(2);
  });

  test("halts download flow on ambiguous mappings without manual confirmation", async () => {
    const stageDownload = mock(async () => ({ filePath: resolve(TEST_DIR, "unexpected.ass") }));

    const result = await processJimakuSubject(createSubject(77, {
      titles: ["Kamiina Botan"],
      season: 1,
      episodeCandidates: [
        {
          subjectId: 77,
          subjectTitle: "Kamiina Botan",
          aliases: [],
          season: 1,
          episode: 1,
          episodeTitle: "Episode 1",
        },
        {
          subjectId: 78,
          subjectTitle: "Kamiina Botan Specials",
          aliases: [],
          season: 1,
          episode: 1,
          episodeTitle: "Episode 1",
        },
      ],
    }), {
      mode: "download",
      maxPages: 1,
      allowedExtensions: ["ass"],
      preferredLanguages: ["CHS"],
      maxAgeDays: 30,
      stagingDir: TEST_DIR,
      searchEntries: async () => [{ entryId: 11837, title: "Kamiina Botan" }],
      fetchEntry: async () => ({
        entryId: 11837,
        title: "Kamiina Botan",
        pagination: { currentPage: 1, totalPages: 1, nextPage: null },
        items: [{
          ...createEntryItem("Kamiina Botan - 01.ass"),
          season: 1,
        }],
      }),
      manualConfirm: async () => false,
      stageDownload,
    });

    expect(result.status).toBe("manual_confirmation");
    expect(result.requiresManualConfirmation).toBe(true);
    expect(stageDownload).not.toHaveBeenCalled();
  });

  test("records per-subject failures and continues rollout", async () => {
    const result = await runJimakuRollout([
      createSubject(11),
      createSubject(12),
    ], {
      maxSubjects: 2,
      subjectCadenceMs: 0,
      subjectTimeoutMs: 30_000,
      processSubject: async (subject) => {
        if (subject.subjectId === 11) {
          throw new Error("search timeout");
        }

        return {
          subjectId: subject.subjectId,
          status: "harvested",
        };
      },
    });

    expect(result.results).toHaveLength(2);
    expect(result.results[0]).toMatchObject({
      subjectId: 11,
      status: "failed",
      reason: expect.stringContaining("search timeout"),
    });
    expect(result.results[1]).toMatchObject({
      subjectId: 12,
      status: "harvested",
    });
    expect(result.counts.failed).toBe(1);
    expect(result.counts.harvested).toBe(1);
  });

  test("falls back to later subject titles when one Jimaku search variant fails", async () => {
    const searchEntries = mock(async (query: string) => {
      if (query.includes("关于我转生变成史莱姆这档事")) {
        throw new Error("search timeout");
      }

      return [{ entryId: 11786, title: "Tensei Shitara Slime Datta Ken 4th Season" }];
    });

    const result = await processJimakuSubject(createSubject(515594, {
      titles: [
        "关于我转生变成史莱姆这档事 第四季",
        "Tensei Shitara Slime Datta Ken 4th Season",
      ],
      season: 4,
      episodeCandidates: [{
        subjectId: 515594,
        subjectTitle: "Tensei Shitara Slime Datta Ken 4th Season",
        aliases: ["关于我转生变成史莱姆这档事 第四季"],
        season: 4,
        episode: 1,
        episodeTitle: "Episode 1",
      }],
    }), {
      mode: "read-only",
      maxPages: 1,
      allowedExtensions: ["ass"],
      preferredLanguages: ["CHS"],
      maxAgeDays: 30,
      searchEntries,
      fetchEntry: async () => ({
        entryId: 11786,
        title: "Tensei Shitara Slime Datta Ken 4th Season",
        pagination: { currentPage: 1, totalPages: 1, nextPage: null },
        items: [{
          ...createEntryItem("[SubGroup] Tensei Shitara Slime Datta Ken S04E01 [CHS].ass"),
          season: 4,
        }],
      }),
    });

    expect(searchEntries).toHaveBeenCalledTimes(2);
    expect(result.status).toBe("harvested");
    expect(result.entryId).toBe(11786);
  });

  test("matches parsed season-episode titles without Bangumi episode candidates", async () => {
    const subject = createSubject(9001, {
      titles: [
        "Tensei Shitara Slime Datta Ken 4th Season",
        "关于我转生变成史莱姆这档事 第四季",
      ],
      season: 4,
      episodeCandidates: [],
    });

    const result = await processJimakuSubject(subject, {
      mode: "read-only",
      maxPages: 1,
      allowedExtensions: ["ass"],
      preferredLanguages: ["CHS"],
      matchThreshold: 0.8,
      maxAgeDays: 30,
      searchEntries: async () => [{ entryId: 11786, title: subject.titles[0]! }],
      fetchEntry: async () => ({
        entryId: 11786,
        title: subject.titles[0]!,
        pagination: { currentPage: 1, totalPages: 1, nextPage: null },
        items: [createEntryItem("[SubGroup] Tensei Shitara Slime Datta Ken 4th Season - 03 [CHS].ass")],
      }),
    });

    const rows = listJimakuHarvestedCandidates(subject.subjectId);
    expect(result.status).toBe("harvested");
    expect(result.requiresManualConfirmation).toBe(false);
    expect(rows[0]).toMatchObject({
      matchStatus: "matched",
      matchedEpisodeNumber: 3,
    });
  });

  test("uses sequence-assisted fallback as pending review when episode number is missing", async () => {
    const subject = createSubject(9002, {
      titles: ["[Oshi no Ko] 2nd Season", "【我推的孩子】第2季"],
      season: 2,
      episodeCandidates: [],
    });

    const result = await processJimakuSubject(subject, {
      mode: "download",
      maxPages: 1,
      allowedExtensions: ["ass"],
      preferredLanguages: ["CHS"],
      matchThreshold: 0.8,
      maxAgeDays: 30,
      stagingDir: TEST_DIR,
      searchEntries: async () => [{ entryId: 5935, title: subject.titles[0]! }],
      fetchEntry: async () => ({
        entryId: 5935,
        title: subject.titles[0]!,
        pagination: { currentPage: 1, totalPages: 1, nextPage: null },
        items: [createEntryItem("[SubGroup] [Oshi no Ko] 2nd Season [CHS].ass")],
      }),
    });

    const rows = listJimakuHarvestedCandidates(subject.subjectId);
    expect(result.status).toBe("manual_confirmation");
    expect(result.requiresManualConfirmation).toBe(true);
    expect(rows[0]).toMatchObject({
      matchStatus: "low_confidence",
      matchedEpisodeNumber: null,
    });
  });

  test("marks low-confidence titles as pending review instead of auto-processing", async () => {
    const subject = createSubject(9003, {
      titles: ["Any Subject", "任意番剧"],
      season: 1,
      episodeCandidates: [],
    });

    const result = await processJimakuSubject(subject, {
      mode: "download",
      maxPages: 1,
      allowedExtensions: ["ass"],
      preferredLanguages: ["CHS"],
      matchThreshold: 0.8,
      maxAgeDays: 30,
      stagingDir: TEST_DIR,
      searchEntries: async () => [{ entryId: 6001, title: subject.titles[0]! }],
      fetchEntry: async () => ({
        entryId: 6001,
        title: subject.titles[0]!,
        pagination: { currentPage: 1, totalPages: 1, nextPage: null },
        items: [createEntryItem("subtitle-pack-final.ass")],
      }),
    });

    const rows = listJimakuHarvestedCandidates(subject.subjectId);
    expect(result.status).toBe("manual_confirmation");
    expect(result.requiresManualConfirmation).toBe(true);
    expect(rows[0]).toMatchObject({
      matchStatus: "manual_review",
      matchedEpisodeNumber: null,
    });
  });

  test("delivers matched subtitles automatically when a delivery target is available", async () => {
    const deliverSubtitle = mock(async (request) => ({
      success: true,
      sidecarPath: request.targetVideoPath.replace(/\.mkv$/i, ".chs.ass"),
    }));

    const result = await processJimakuSubject(createSubject(5935), {
      mode: "delivery",
      maxPages: 1,
      allowedExtensions: ["ass"],
      preferredLanguages: ["CHS"],
      maxAgeDays: 30,
      stagingDir: TEST_DIR,
      searchEntries: async () => [
        { entryId: 715, title: "[Oshi no Ko]" },
        { entryId: 5935, title: "[Oshi no Ko] 2nd Season" },
      ],
      fetchEntry: async () => ({
        entryId: 5935,
        title: "[Oshi no Ko] 2nd Season",
        pagination: { currentPage: 1, totalPages: 1, nextPage: null },
        items: [createEntryItem("[SubGroup] [Oshi no Ko] S02E01 [CHS].ass")],
      }),
      resolveDeliveryTarget: async () => ({
        targetVideoPath: resolve(TEST_DIR, "[Oshi no Ko] S02E01.mkv"),
        deliveryMode: "local",
      }),
      deliverSubtitle,
    });

    expect(result.status).toBe("delivered");
    expect(result.entryId).toBe(5935);
    expect(deliverSubtitle).toHaveBeenCalledTimes(1);
    expect(deliverSubtitle.mock.calls[0]?.[0]).toMatchObject({
      subtitleName: "[SubGroup] [Oshi no Ko] S02E01 [CHS].ass",
      deliveryMode: "local",
      languageHints: ["CHS"],
    });
  });

  test("skips already finalized candidates on repeated runs", async () => {
    const subject = createSubject(7001);
    let downloadCount = 0;
    const stageDownload = mock(async () => {
      downloadCount += 1;
      const path = resolve(TEST_DIR, `repeat-run-${downloadCount}.ass`);
      writeFileSync(path, `subtitle-${downloadCount}`);
      return { filePath: path };
    });

    const baseOptions = {
      mode: "download" as const,
      maxPages: 1,
      allowedExtensions: ["ass"],
      preferredLanguages: ["CHS"],
      languageWhitelist: ["chinese"] as const,
      deletePolicy: "observe-only" as const,
      skipDownloadedCandidates: true,
      skipDeletedCandidates: true,
      skipRenamedCandidates: true,
      maxAgeDays: 30,
      stagingDir: TEST_DIR,
      searchEntries: async () => [{ entryId: 5935, title: "[Oshi no Ko] 2nd Season" }],
      fetchEntry: async () => ({
        entryId: 5935,
        title: "[Oshi no Ko] 2nd Season",
        pagination: { currentPage: 1, totalPages: 1, nextPage: null },
        items: [createEntryItem("[SubGroup] [Oshi no Ko] S02E01 [CHS].ass")],
      }),
      stageDownload,
    };

    const first = await processJimakuSubject(subject, baseOptions);
    const second = await processJimakuSubject(subject, baseOptions);

    expect(first.status).toBe("downloaded");
    expect(second.status).toBe("skipped");
    expect(second.reason).toContain("skip lifecycle finalized candidate");
    expect(downloadCount).toBe(1);
  });
});