import type { SubtitleProbeResult, SubtitleProbeTrack } from "./probe-adapter.ts";

export type SubtitleDecisionState = "pass" | "fail" | "uncertain";

export interface SubtitleValidationPolicy {
  minConfidence: number;
  acceptedLanguageTags: string[];
  acceptedTitleKeywords: string[];
}

export interface SubtitleEvidence {
  tool: "ffprobe" | "mediainfo";
  trackIndex: number;
  languageTag: string | null;
  title: string | null;
  codec: string | null;
  confidence: number;
  matchedBy: Array<"language" | "title">;
}

export interface SubtitleDecisionResult {
  state: SubtitleDecisionState;
  confidence: number;
  reasons: string[];
  evidence: SubtitleEvidence[];
}

function normalizeTag(value: string | null): string {
  return (value ?? "").trim().toLowerCase();
}

function scoreTrack(track: SubtitleProbeTrack, policy: SubtitleValidationPolicy): SubtitleEvidence {
  const matchedBy: Array<"language" | "title"> = [];
  const languageTag = normalizeTag(track.languageTag);
  const title = normalizeTag(track.title);

  if (policy.acceptedLanguageTags.some((accepted) => languageTag.includes(accepted.toLowerCase()))) {
    matchedBy.push("language");
  }

  if (policy.acceptedTitleKeywords.some((keyword) => title.includes(keyword.toLowerCase()))) {
    matchedBy.push("title");
  }

  let confidence = 0;
  if (matchedBy.includes("language")) {
    confidence += 0.7;
  }
  if (matchedBy.includes("title")) {
    confidence += 0.3;
  }

  return {
    tool: "ffprobe",
    trackIndex: track.index,
    languageTag: track.languageTag,
    title: track.title,
    codec: track.codec,
    confidence: Number(confidence.toFixed(4)),
    matchedBy,
  };
}

export function normalizeProbeEvidence(
  result: SubtitleProbeResult,
  policy: SubtitleValidationPolicy,
): SubtitleEvidence[] {
  return result.tracks.map((track) => ({
    ...scoreTrack(track, policy),
    tool: result.tool,
  }));
}

export function decideSubtitleValidation(
  result: SubtitleProbeResult,
  policy: SubtitleValidationPolicy,
): SubtitleDecisionResult {
  if (!result.success) {
    return {
      state: "uncertain",
      confidence: 0,
      reasons: [result.error ?? "subtitle probe failed"],
      evidence: [],
    };
  }

  const evidence = normalizeProbeEvidence(result, policy);
  if (evidence.length === 0) {
    return {
      state: "uncertain",
      confidence: 0,
      reasons: ["no subtitle tracks found"],
      evidence,
    };
  }

  const topEvidence = [...evidence].sort((a, b) => b.confidence - a.confidence)[0]!;
  if (topEvidence.confidence >= policy.minConfidence) {
    return {
      state: "pass",
      confidence: topEvidence.confidence,
      reasons: ["simplified chinese subtitle evidence passed threshold"],
      evidence,
    };
  }

  const hasExplicitLanguageTags = evidence.some((item) => normalizeTag(item.languageTag).length > 0);
  if (hasExplicitLanguageTags && evidence.every((item) => item.confidence < policy.minConfidence)) {
    return {
      state: "fail",
      confidence: topEvidence.confidence,
      reasons: ["subtitle tracks detected but no simplified chinese evidence reached threshold"],
      evidence,
    };
  }

  return {
    state: "uncertain",
    confidence: topEvidence.confidence,
    reasons: ["subtitle evidence below confidence threshold"],
    evidence,
  };
}
