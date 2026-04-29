import { describe, expect, test } from "bun:test";
import {
  mergeJimakuSettings,
  sortJimakuRows,
} from "../../frontend/src/jimaku-ui";

describe("Jimaku UI helpers", () => {
  test("sortJimakuRows sorts by configured field and order", () => {
    const rows = [
      { name: "B subtitle", sizeBytes: 200, publishLabel: "2天前", mappingConfidence: 0.9 },
      { name: "A subtitle", sizeBytes: 100, publishLabel: "1天前", mappingConfidence: 0.5 },
      { name: "C subtitle", sizeBytes: 50, publishLabel: "23小时前", mappingConfidence: 0.8 },
    ];

    expect(sortJimakuRows(rows, "name", "asc").map((row) => row.name)).toEqual([
      "A subtitle",
      "B subtitle",
      "C subtitle",
    ]);
    expect(sortJimakuRows(rows, "size", "desc").map((row) => row.sizeBytes)).toEqual([200, 100, 50]);
  });

  test("mergeJimakuSettings keeps defaults while applying persisted overrides", () => {
    expect(mergeJimakuSettings({
      preferredNameDisplay: "english",
      defaultTableSortOrder: "desc",
    })).toEqual({
      preferredNameDisplay: "english",
      defaultTableSort: "date",
      defaultTableSortOrder: "desc",
      uiLanguage: "en",
    });
  });
});