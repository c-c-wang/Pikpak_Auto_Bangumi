import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { closeDb, getDb } from "../../src/core/db/connection.ts";
import {
  buildJimakuCandidateKey,
  listJimakuHarvestedCandidates,
  recordJimakuHarvestedCandidates,
} from "../../src/core/jimaku/candidate-store.ts";
import type { JimakuRolloutSubject } from "../../src/core/jimaku/runner.ts";
import type { JimakuEntryPage } from "../../src/core/jimaku/scraper.ts";

function createSubject(): JimakuRolloutSubject {
  return {
    subjectId: 515594,
    season: 4,
    titles: ["Tensei Shitara Slime Datta Ken 4th Season", "关于我转生变成史莱姆这档事 第四季"],
    episodeCandidates: [],
  };
}

function createEntry(items: JimakuEntryPage["items"]): JimakuEntryPage {
  return {
    entryId: 11786,
    title: "Tensei Shitara Slime Datta Ken 4th Season",
    pagination: {
      currentPage: 1,
      totalPages: 1,
      nextPage: null,
    },
    items,
  };
}

beforeEach(() => {
  closeDb();
  getDb(":memory:");
});

afterEach(() => {
  closeDb();
});

describe("Jimaku candidate harvest store", () => {
  test("records harvested subtitle candidates with source metadata on first run", () => {
    const subject = createSubject();
    const entry = createEntry([
      {
        name: "[SubGroup] Tensei Shitara Slime Datta Ken S04E01 [CHS].ass",
        downloadUrl: "https://jimaku.cc/entry/11786/download/1",
        sizeLabel: "1.20 MB",
        sizeBytes: 1_258_291,
        publishLabel: "2026-04-29 14:00",
        extension: "ass",
        languageHints: ["CHS"],
        season: 4,
        episode: 1,
      },
    ]);

    const result = recordJimakuHarvestedCandidates(subject, entry, entry.items, "2026-04-29T15:20:00.000Z");
    const rows = listJimakuHarvestedCandidates(subject.subjectId);

    expect(result).toEqual({ inserted: 1, updated: 0 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      subjectId: 515594,
      entryId: 11786,
      subtitleName: "[SubGroup] Tensei Shitara Slime Datta Ken S04E01 [CHS].ass",
      downloadUrl: "https://jimaku.cc/entry/11786/download/1",
      sourceSizeBytes: 1_258_291,
      uploadedAt: "2026-04-29 14:00",
    });
    expect(rows[0]?.candidateKey).toBe(buildJimakuCandidateKey(subject.subjectId, entry.entryId, entry.items[0]!));
  });

  test("upserts incremental harvests without duplicating already indexed candidates", () => {
    const subject = createSubject();
    const existingItem = {
      name: "[SubGroup] Tensei Shitara Slime Datta Ken S04E01 [CHS].ass",
      downloadUrl: "https://jimaku.cc/entry/11786/download/1",
      sizeLabel: "1.20 MB",
      sizeBytes: 1_258_291,
      publishLabel: "2026-04-29 14:00",
      extension: "ass",
      languageHints: ["CHS"],
      season: 4,
      episode: 1,
    } as const;
    const newItem = {
      name: "[SubGroup] Tensei Shitara Slime Datta Ken S04E02 [CHS].ass",
      downloadUrl: "https://jimaku.cc/entry/11786/download/2",
      sizeLabel: "1.25 MB",
      sizeBytes: 1_310_720,
      publishLabel: "2026-04-29 14:05",
      extension: "ass",
      languageHints: ["CHS"],
      season: 4,
      episode: 2,
    } as const;

    recordJimakuHarvestedCandidates(subject, createEntry([existingItem]), [existingItem], "2026-04-29T15:20:00.000Z");
    const result = recordJimakuHarvestedCandidates(
      subject,
      createEntry([existingItem, newItem]),
      [existingItem, newItem],
      "2026-04-29T16:00:00.000Z",
    );

    const rows = listJimakuHarvestedCandidates(subject.subjectId);
    const existingRow = rows.find((row) => row.subtitleName === existingItem.name);
    const newRow = rows.find((row) => row.subtitleName === newItem.name);

    expect(result).toEqual({ inserted: 1, updated: 1 });
    expect(rows).toHaveLength(2);
    expect(existingRow?.lastSeenAt).toBe("2026-04-29T16:00:00.000Z");
    expect(newRow).toMatchObject({
      subtitleName: newItem.name,
      uploadedAt: "2026-04-29 14:05",
    });
  });
});