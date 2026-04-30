import { describe, expect, test } from "bun:test";
import {
  mapJimakuSubtitleToEpisode,
  normalizeJimakuSubtitleName,
} from "../../src/core/jimaku/normalizer.ts";

describe("Jimaku subtitle normalizer", () => {
  test("normalizes mixed naming styles into structured metadata", () => {
    const normalized = normalizeJimakuSubtitleName(
      "[Haruhana] Kamiina Botan, Yoeru Sugata wa Yuri no Hana - 01 [WebRip][HEVC-10bit 1080p][CHS, JPN].ass",
    );

    expect(normalized.group).toBe("Haruhana");
    expect(normalized.season).toBe(1);
    expect(normalized.episode).toBe(1);
    expect(normalized.extension).toBe("ass");
    expect(normalized.languageHints).toEqual(["CHS", "JPN"]);
    expect(normalized.mappingState).toBe("parsed");
    expect(normalized.titleTokens).toContain("kamiina");
    expect(normalized.titleTokens).toContain("botan");
  });

  test("preserves low-confidence fallback when subtitle filename cannot be parsed", () => {
    const normalized = normalizeJimakuSubtitleName("subtitle-pack-final.zip");

    expect(normalized.mappingState).toBe("low-confidence");
    expect(normalized.rawName).toBe("subtitle-pack-final.zip");
    expect(normalized.episode).toBeNull();
  });

  test("maps normalized subtitle to a high-confidence episode target", () => {
    const normalized = normalizeJimakuSubtitleName(
      "上伊那ぼたん、酔へる姿は百合の花.S01E01.第1話.WEBRip.Netflix.ja[cc].srt",
    );

    const result = mapJimakuSubtitleToEpisode(normalized, [
      {
        subjectId: 11837,
        subjectTitle: "Kamiina Botan, Yoeru Sugata wa Yuri no Hana",
        aliases: ["上伊那ぼたん、酔へる姿は百合の花"],
        season: 1,
        episode: 1,
        episodeTitle: "Episode 1",
      },
      {
        subjectId: 11837,
        subjectTitle: "Kamiina Botan, Yoeru Sugata wa Yuri no Hana",
        aliases: ["上伊那ぼたん、酔へる姿は百合の花"],
        season: 1,
        episode: 2,
        episodeTitle: "Episode 2",
      },
    ]);

    expect(result.state).toBe("matched");
    expect(result.requiresManualConfirmation).toBe(false);
    expect(result.target).toMatchObject({
      subjectId: 11837,
      episode: 1,
    });
    expect(result.confidence).toBeGreaterThanOrEqual(0.8);
  });

  test("parses season-word title patterns such as 4th season - 03", () => {
    const normalized = normalizeJimakuSubtitleName(
      "[SubGroup] Tensei Shitara Slime Datta Ken 4th Season - 03 [CHS].ass",
    );

    expect(normalized.mappingState).toBe("parsed");
    expect(normalized.season).toBe(4);
    expect(normalized.episode).toBe(3);
    expect(normalized.titleTokens).toContain("tensei");
    expect(normalized.titleTokens).toContain("slime");
  });

  test("marks ambiguous mapping when multiple targets score similarly", () => {
    const normalized = normalizeJimakuSubtitleName("Kamiina Botan - 01.ass");
    const result = mapJimakuSubtitleToEpisode(normalized, [
      {
        subjectId: 1,
        subjectTitle: "Kamiina Botan",
        aliases: [],
        season: 1,
        episode: 1,
        episodeTitle: "Episode 1",
      },
      {
        subjectId: 2,
        subjectTitle: "Kamiina Botan Specials",
        aliases: [],
        season: 1,
        episode: 1,
        episodeTitle: "Episode 1",
      },
    ]);

    expect(result.state).toBe("ambiguous");
    expect(result.requiresManualConfirmation).toBe(true);
    expect(result.target).toBeNull();
    expect(result.candidates.length).toBe(2);
  });
});