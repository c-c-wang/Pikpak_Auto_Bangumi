import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { findMatchingLocalVideoFile, normalizeEpisodeTitle } from "../../src/core/episode-state/matching.ts";

describe("Local episode dedupe", () => {
  test("finds matching local video by parsed episode identity", () => {
    const root = join(process.cwd(), "temp", "local-dedupe-test");
    const seasonDir = join(root, "Tensei", "Season 04");
    mkdirSync(seasonDir, { recursive: true });

    const fileName = "Tensei Shitara Slime Datta Ken S04E03.mkv";
    writeFileSync(join(seasonDir, fileName), "dummy");

    const result = findMatchingLocalVideoFile(
      [root],
      {
        normalizedTitle: normalizeEpisodeTitle("Tensei Shitara Slime Datta Ken"),
        seasonNumber: 4,
        episodeNumber: 3,
      },
      null,
    );

    expect(result).not.toBeNull();
    expect(result?.fileName).toBe(fileName);

    rmSync(root, { recursive: true, force: true });
  });
});
