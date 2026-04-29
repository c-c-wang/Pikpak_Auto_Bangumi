import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import {
  decideSubtitleValidation,
  normalizeProbeEvidence,
  type SubtitleValidationPolicy,
} from "../../src/core/subtitle-validation/decision-engine.ts";
import {
  checkProbeAvailability,
  probeSubtitleTracks,
} from "../../src/core/subtitle-validation/probe-adapter.ts";

const fixtures = JSON.parse(
  readFileSync("tests/fixtures/subtitle-validation/tri-state-fixtures.json", "utf-8"),
) as Record<string, unknown>;

const policy: SubtitleValidationPolicy = {
  minConfidence: 0.8,
  acceptedLanguageTags: ["chi", "chs", "zh"],
  acceptedTitleKeywords: ["简体", "chs", "sc"],
};

describe("Subtitle validation decision engine", () => {
  test("returns pass for strong CHS evidence", () => {
    const result = decideSubtitleValidation(fixtures.pass as any, policy);
    expect(result.state).toBe("pass");
    expect(result.confidence).toBeGreaterThanOrEqual(0.8);
    expect(result.evidence[0]?.matchedBy).toContain("language");
  });

  test("returns fail for confirmed non-CHS subtitle tracks", () => {
    const result = decideSubtitleValidation(fixtures.fail as any, policy);
    expect(result.state).toBe("fail");
    expect(result.reasons.join(" ")).toContain("no simplified chinese evidence");
  });

  test("returns uncertain when evidence is low confidence", () => {
    const result = decideSubtitleValidation(fixtures.uncertain as any, policy);
    expect(result.state).toBe("uncertain");
    expect(result.confidence).toBeLessThan(policy.minConfidence);
  });

  test("normalizes probe evidence with confidence scoring", () => {
    const evidence = normalizeProbeEvidence(fixtures.pass as any, policy);
    expect(evidence).toHaveLength(1);
    expect(evidence[0]).toMatchObject({
      languageTag: "chi",
      confidence: expect.any(Number),
    });
  });
});

describe("Subtitle probe adapter", () => {
  test("uses ffprobe primary output when available", () => {
    const result = probeSubtitleTracks("sample.mkv", {
      runCommand: (command) => {
        if (command === "ffprobe") {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              streams: [{ index: 2, codec_name: "ass", tags: { language: "chi", title: "CHS" }, disposition: { default: 1 } }],
            }),
            stderr: "",
          };
        }
        return { exitCode: 1, stdout: "", stderr: "not found" };
      },
    });

    expect(result.success).toBe(true);
    expect(result.tool).toBe("ffprobe");
    expect(result.tracks).toHaveLength(1);
  });

  test("falls back to mediainfo when ffprobe lacks subtitle tracks", () => {
    const result = probeSubtitleTracks("sample.mkv", {
      runCommand: (command) => {
        if (command === "ffprobe") {
          return { exitCode: 0, stdout: JSON.stringify({ streams: [] }), stderr: "" };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify({ media: { track: [{ "@type": "Text", ID: "3", Language: "chi", Title: "简体", CodecID: "S_TEXT/ASS", Default: "Yes" }] } }),
          stderr: "",
        };
      },
    });

    expect(result.success).toBe(true);
    expect(result.tool).toBe("mediainfo");
    expect(result.tracks[0]?.languageTag).toBe("chi");
  });

  test("reports local probe tool availability", () => {
    const availability = checkProbeAvailability({
      runCommand: (command) => ({
        exitCode: command === "ffprobe" ? 0 : 1,
        stdout: "",
        stderr: "",
      }),
    });

    expect(availability).toEqual({ ffprobe: true, mediainfo: false });
  });
});
