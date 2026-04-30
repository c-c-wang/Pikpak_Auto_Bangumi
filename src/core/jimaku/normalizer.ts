import { createLogger } from "../logger.ts";
import { rawParser } from "../parser/raw-parser.ts";

const logger = createLogger("jimaku-normalizer");

const STOP_WORDS = new Set([
  "webrip",
  "webdl",
  "web",
  "hevc",
  "10bit",
  "aac",
  "ass",
  "srt",
  "netflix",
  "at",
  "tv",
  "x264",
  "x265",
  "1080p",
  "1440x1080",
]);

export interface NormalizedJimakuSubtitle {
  rawName: string;
  normalizedTitle: string | null;
  titleTokens: string[];
  season: number | null;
  episode: number | null;
  extension: string;
  languageHints: string[];
  group: string | null;
  mappingState: "parsed" | "low-confidence";
}

export interface JimakuEpisodeCandidate {
  subjectId: number;
  subjectTitle: string;
  aliases: string[];
  season: number;
  episode: number;
  episodeTitle: string | null;
}

export interface JimakuEpisodeMappingResult {
  state: "matched" | "ambiguous" | "unmapped";
  confidence: number;
  target: JimakuEpisodeCandidate | null;
  candidates: Array<{ target: JimakuEpisodeCandidate; score: number }>;
  requiresManualConfirmation: boolean;
  reason: string;
}

function parseLanguageHints(name: string): string[] {
  const hints = new Set<string>();
  const bracketPattern = /\[([^\]]+)\]/g;

  for (const match of name.matchAll(bracketPattern)) {
    const previousChar = match.index && match.index > 0 ? name[match.index - 1] : "";
    if (previousChar && /[A-Za-z]/.test(previousChar)) {
      continue;
    }

    const value = match[1].trim();
    if (/^[A-Za-z]{2,3}(?:\[[A-Za-z]+\])?(?:\s*,\s*[A-Za-z]{2,3}(?:\[[A-Za-z]+\])?)*$/u.test(value)) {
      for (const part of value.split(",")) {
        hints.add(part.trim());
      }
    }
  }

  const dottedHints = name.match(/([a-z]{2}\[[a-z]+\])/giu) ?? [];
  for (const hint of dottedHints) {
    hints.add(hint);
  }

  return Array.from(hints);
}

function getExtension(name: string): string {
  return name.slice((name.lastIndexOf(".") - 1 >>> 0) + 2).toLowerCase();
}

function getLeadingGroup(name: string): string | null {
  const match = name.match(/^[\[【]([^\]】]+)[\]】]/u);
  return match?.[1]?.trim() ?? null;
}

function tokenize(value: string | null | undefined): string[] {
  if (!value) {
    return [];
  }

  return value
    .replace(/[._-]+/g, " ")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu)?.filter((token) => !STOP_WORDS.has(token)) ?? [];
}

function uniqueTokens(values: string[]): string[] {
  return Array.from(new Set(values.filter((token) => token.length > 0)));
}

function fallbackSeasonEpisode(name: string): { season: number | null; episode: number | null } {
  const basename = name.replace(/\.[A-Za-z0-9]{2,4}$/u, "");
  const seasonEpisode = basename.match(/S(\d{1,2})E(\d{1,3})/i);
  if (seasonEpisode) {
    return {
      season: Number(seasonEpisode[1]),
      episode: Number(seasonEpisode[2]),
    };
  }

  const seasonWordPatterns = [
    /(\d{1,2})(?:st|nd|rd|th)\s+season\s*[- ]\s*(\d{1,3})/i,
    /season\s*(\d{1,2})\s*[- ]\s*(\d{1,3})/i,
    /第\s*(\d{1,2})\s*季\s*[- ]\s*(\d{1,3})/u,
  ];

  for (const pattern of seasonWordPatterns) {
    const match = basename.match(pattern);
    if (match) {
      return {
        season: Number(match[1]),
        episode: Number(match[2]),
      };
    }
  }

  const patterns = [
    /(?:^|\s|-|\[)(\d{1,3})(?:\]|\s|$)/,
    /第\s*(\d{1,3})\s*[話话]/u,
  ];

  for (const pattern of patterns) {
    const match = basename.match(pattern);
    if (match) {
      return { season: 1, episode: Number(match[1]) };
    }
  }

  return { season: null, episode: null };
}

function buildFallbackTitle(name: string): string | null {
  const stripped = name
    .replace(/^[\[【][^\]】]+[\]】]\s*/u, "")
    .replace(/\.[A-Za-z0-9]{2,4}$/u, "")
    .replace(/S\d{1,2}E\d{1,3}/giu, " ")
    .replace(/\d{1,2}(?:st|nd|rd|th)\s+season\s*[- ]\s*\d{1,3}/giu, " ")
    .replace(/season\s*\d{1,2}\s*[- ]\s*\d{1,3}/giu, " ")
    .replace(/第\s*\d{1,2}\s*季\s*[- ]\s*\d{1,3}/gu, " ")
    .replace(/第\s*\d+\s*[話话]/gu, " ")
    .replace(/\[[^\]]+\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/[-._]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return stripped.length > 0 ? stripped : null;
}

function scoreCandidate(normalized: NormalizedJimakuSubtitle, candidate: JimakuEpisodeCandidate): number {
  if (normalized.episode !== null && normalized.episode !== candidate.episode) {
    return 0;
  }

  const candidateTokens = uniqueTokens([
    ...tokenize(candidate.subjectTitle),
    ...candidate.aliases.flatMap((alias) => tokenize(alias)),
    ...tokenize(candidate.episodeTitle),
  ]);

  const matchedTokens = normalized.titleTokens.filter((token) => candidateTokens.includes(token));
  const titleCoverage = normalized.titleTokens.length === 0
    ? 0
    : matchedTokens.length / normalized.titleTokens.length;
  const seasonScore = normalized.season === null || normalized.season === candidate.season ? 0.15 : 0;
  const episodeScore = normalized.episode === null || normalized.episode === candidate.episode ? 0.35 : 0;

  return Number((Math.min(titleCoverage, 1) * 0.5 + seasonScore + episodeScore).toFixed(4));
}

export function normalizeJimakuSubtitleName(rawName: string): NormalizedJimakuSubtitle {
  const parsed = rawParser(rawName);
  const extension = getExtension(rawName);
  const languageHints = parseLanguageHints(rawName);
  const group = getLeadingGroup(rawName);

  if (parsed) {
    const titleTokens = uniqueTokens([
      ...tokenize(parsed.nameEn),
      ...tokenize(parsed.nameZh),
      ...tokenize(parsed.nameJp),
    ]);
    const normalizedTitle = parsed.nameEn ?? parsed.nameZh ?? parsed.nameJp;
    const mappingState = parsed.episode > 0 && titleTokens.length > 0 ? "parsed" : "low-confidence";

    return {
      rawName,
      normalizedTitle,
      titleTokens,
      season: parsed.season > 0 ? parsed.season : 1,
      episode: parsed.episode > 0 ? parsed.episode : null,
      extension,
      languageHints,
      group,
      mappingState,
    };
  }

  const fallbackTitle = buildFallbackTitle(rawName);
  const fallback = fallbackSeasonEpisode(rawName);
  const titleTokens = uniqueTokens(tokenize(fallbackTitle));
  const mappingState = fallback.episode !== null && titleTokens.length > 0 ? "parsed" : "low-confidence";

  logger.debug("Jimaku subtitle normalized via fallback parser", {
    rawName,
    titleTokenCount: titleTokens.length,
    season: fallback.season,
    episode: fallback.episode,
    mappingState,
  });

  return {
    rawName,
    normalizedTitle: fallbackTitle,
    titleTokens,
    season: fallback.season,
    episode: fallback.episode,
    extension,
    languageHints,
    group,
    mappingState,
  };
}

export function mapJimakuSubtitleToEpisode(
  normalized: NormalizedJimakuSubtitle,
  candidates: JimakuEpisodeCandidate[],
): JimakuEpisodeMappingResult {
  if (normalized.mappingState === "low-confidence") {
    return {
      state: "unmapped",
      confidence: 0,
      target: null,
      candidates: [],
      requiresManualConfirmation: true,
      reason: "subtitle filename could not be parsed confidently",
    };
  }

  const scored = candidates
    .map((target) => ({ target, score: scoreCandidate(normalized, target) }))
    .filter((candidate) => candidate.score > 0)
    .sort((left, right) => right.score - left.score);

  if (scored.length === 0) {
    return {
      state: "unmapped",
      confidence: 0,
      target: null,
      candidates: [],
      requiresManualConfirmation: true,
      reason: "no candidate matched normalized subtitle metadata",
    };
  }

  const top = scored[0]!;
  const runnerUp = scored[1] ?? null;
  if (runnerUp && top.score - runnerUp.score <= 0.05) {
    return {
      state: "ambiguous",
      confidence: top.score,
      target: null,
      candidates: scored.slice(0, 3),
      requiresManualConfirmation: true,
      reason: "multiple episode targets scored similarly",
    };
  }

  if (top.score >= 0.8) {
    return {
      state: "matched",
      confidence: top.score,
      target: top.target,
      candidates: scored.slice(0, 3),
      requiresManualConfirmation: false,
      reason: "subtitle matched target episode with high confidence",
    };
  }

  return {
    state: "unmapped",
    confidence: top.score,
    target: null,
    candidates: scored.slice(0, 3),
    requiresManualConfirmation: true,
    reason: "best candidate confidence below automatic threshold",
  };
}