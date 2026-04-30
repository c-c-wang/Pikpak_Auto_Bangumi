import { mkdirSync, statSync, writeFileSync } from "fs";
import { basename, join, resolve } from "path";
import { createLogger } from "../logger.ts";
import { getConfig, resolveConfigPath } from "../config/config.ts";
import { closeDb, getDb } from "../db/connection.ts";
import { getEpisodes, getSubject, initBangumi, isBangumiConfigured } from "../bangumi/index.ts";
import { type JimakuDeliveryRequest, deliverJimakuSubtitle, type JimakuDeliveryResult } from "./delivery.ts";
import {
  filterJimakuSubtitleItems,
  fetchJimakuEntry,
  searchJimakuEntries,
  type JimakuEntryPage,
  type JimakuSearchResult,
  type JimakuSubtitleItem,
} from "./scraper.ts";
import {
  mapJimakuSubtitleToEpisode,
  normalizeJimakuSubtitleName,
  type JimakuEpisodeMappingResult,
  type JimakuEpisodeCandidate,
  type NormalizedJimakuSubtitle,
} from "./normalizer.ts";
import {
  recordJimakuCandidateMatchResult,
  recordJimakuHarvestedCandidates,
  type JimakuHarvestPersistResult,
} from "./candidate-store.ts";
import {
  getJimakuCandidateLifecycleSnapshot,
  processDownloadedCandidateLifecycle,
  type JimakuDeletePolicy,
  type JimakuLanguageTag,
} from "./lifecycle-store.ts";
import { parseSeasonNumberFromText } from "../parser/raw-parser.ts";
import { getEnabledSources } from "../rss/source-crud.ts";
import type { PikPakClient } from "../pikpak/client.ts";

const logger = createLogger("jimaku-runner");

export type JimakuRolloutMode = "read-only" | "download" | "delivery";
export type JimakuRolloutStatus =
  | "harvested"
  | "downloaded"
  | "delivered"
  | "manual_confirmation"
  | "timed_out"
  | "failed"
  | "skipped";

export interface JimakuRolloutSubject {
  subjectId: number;
  season: number;
  titles: string[];
  episodeCandidates: JimakuEpisodeCandidate[];
}

export interface JimakuDeliveryTarget {
  targetVideoPath: string;
  deliveryMode: "local" | "cloud" | "both";
  cloudParentId?: string;
}

export interface JimakuStageDownloadResult {
  filePath: string;
}

export interface JimakuSubjectRunResult {
  subjectId: number;
  status: JimakuRolloutStatus;
  entryId?: number;
  entryTitle?: string;
  selectedSubtitleName?: string;
  reason?: string;
  requiresManualConfirmation?: boolean;
  outputPath?: string;
}

export interface JimakuRolloutResult {
  results: JimakuSubjectRunResult[];
  counts: Record<JimakuRolloutStatus, number>;
}

export interface PrepareJimakuRolloutSubjectsOptions {
  dbPath?: string;
  maxSubjects?: number;
}

export interface ProcessJimakuSubjectOptions {
  mode: JimakuRolloutMode;
  maxPages: number;
  allowedExtensions: string[];
  preferredLanguages: string[];
  languageWhitelist?: JimakuLanguageTag[];
  deletePolicy?: JimakuDeletePolicy;
  skipDownloadedCandidates?: boolean;
  skipDeletedCandidates?: boolean;
  skipRenamedCandidates?: boolean;
  matchThreshold?: number;
  maxAgeDays: number;
  stagingDir?: string;
  requestTimeoutMs?: number;
  maxRetries?: number;
  rateLimitPerMinute?: number;
  pikpakClient?: PikPakClient;
  searchEntries?: (query: string) => Promise<JimakuSearchResult[]>;
  fetchEntry?: (entryId: number, page: number) => Promise<JimakuEntryPage>;
  recordHarvestedCandidates?: (
    subject: JimakuRolloutSubject,
    entry: JimakuEntryPage,
    items: JimakuSubtitleItem[],
  ) => JimakuHarvestPersistResult;
  stageDownload?: (subject: JimakuRolloutSubject, item: JimakuSubtitleItem) => Promise<JimakuStageDownloadResult>;
  manualConfirm?: (result: JimakuSubjectRunResult) => Promise<boolean> | boolean;
  resolveDeliveryTarget?: (subject: JimakuRolloutSubject, item: JimakuSubtitleItem, target: JimakuEpisodeCandidate) => Promise<JimakuDeliveryTarget | null>;
  deliverSubtitle?: (request: JimakuDeliveryRequest) => Promise<JimakuDeliveryResult>;
}

export interface RunJimakuRolloutOptions extends Partial<ProcessJimakuSubjectOptions> {
  maxSubjects: number;
  subjectCadenceMs: number;
  subjectTimeoutMs: number;
  processSubject?: (subject: JimakuRolloutSubject) => Promise<JimakuSubjectRunResult>;
  onSubjectCompleted?: (subject: JimakuRolloutSubject, result: JimakuSubjectRunResult) => Promise<void> | void;
  waitImpl?: (ms: number) => Promise<void>;
}

export interface RunJimakuRolloutFromDatabaseOptions extends Partial<ProcessJimakuSubjectOptions> {
  mode: JimakuRolloutMode;
  dbPath?: string;
  maxSubjects?: number;
  subjectCadenceMs?: number;
  subjectTimeoutMs?: number;
}

function createInitialCounts(): Record<JimakuRolloutStatus, number> {
  return {
    harvested: 0,
    downloaded: 0,
    delivered: 0,
    manual_confirmation: 0,
    timed_out: 0,
    failed: 0,
    skipped: 0,
  };
}

function uniqueStrings(values: Array<string | null | undefined>): string[] {
  return Array.from(new Set(values.map((value) => value?.trim() ?? "").filter((value) => value.length > 0)));
}

function tokenize(value: string): string[] {
  return value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function overlapScore(left: string, right: string): number {
  const leftTokens = tokenize(left);
  const rightTokens = new Set(tokenize(right));
  if (leftTokens.length === 0 || rightTokens.size === 0) {
    return 0;
  }

  const overlap = leftTokens.filter((token) => rightTokens.has(token)).length;
  return overlap / leftTokens.length;
}

function scoreTitleTokens(left: string[], right: string[]): number {
  if (left.length === 0 || right.length === 0) {
    return 0;
  }

  const rightSet = new Set(right);
  const overlap = left.filter((token) => rightSet.has(token)).length;
  return overlap / left.length;
}

function scoreSearchResult(subject: JimakuRolloutSubject, result: JimakuSearchResult): number {
  const titleScore = Math.max(...subject.titles.map((title) => overlapScore(title, result.title)), 0);
  const resultSeason = parseSeasonNumberFromText(result.title);
  const seasonScore = subject.season <= 1
    ? (resultSeason === null || resultSeason === 1 ? 0.35 : 0)
    : resultSeason === subject.season ? 0.35 : 0;

  return titleScore + seasonScore;
}

function sanitizeFileName(value: string): string {
  return value.replace(/[<>:"/\\|?*]+/g, "_").replace(/\s+/g, " ").trim();
}

async function defaultStageDownload(subject: JimakuRolloutSubject, item: JimakuSubtitleItem, stagingDir: string): Promise<JimakuStageDownloadResult> {
  const response = await fetch(item.downloadUrl, {
    headers: {
      Accept: "application/octet-stream,text/plain,*/*",
      "User-Agent": "Pikpak-Auto-Bangumi/0.1.0",
    },
  });

  if (!response.ok) {
    throw new Error(`Jimaku subtitle download failed: ${response.status}`);
  }

  const targetDir = join(resolve(stagingDir), String(subject.subjectId));
  mkdirSync(targetDir, { recursive: true });
  const filePath = join(targetDir, sanitizeFileName(item.name) || basename(new URL(item.downloadUrl).pathname));
  writeFileSync(filePath, new Uint8Array(await response.arrayBuffer()));
  return { filePath };
}

async function collectEntryItems(
  entryId: number,
  maxPages: number,
  fetchEntryImpl: (entryId: number, page: number) => Promise<JimakuEntryPage>,
): Promise<JimakuEntryPage> {
  let page = 1;
  let merged: JimakuEntryPage | null = null;

  while (page <= maxPages) {
    const current = await fetchEntryImpl(entryId, page);
    if (!merged) {
      merged = current;
    } else {
      merged.items.push(...current.items);
      merged.pagination = current.pagination;
    }

    if (!current.pagination.nextPage || current.pagination.nextPage <= page) {
      break;
    }

    page = current.pagination.nextPage;
  }

  if (!merged) {
    throw new Error(`Jimaku entry ${entryId} returned no pages`);
  }

  return merged;
}

function pickSearchResult(subject: JimakuRolloutSubject, suggestions: JimakuSearchResult[]): JimakuSearchResult | null {
  const scored = suggestions
    .map((result) => ({ result, score: scoreSearchResult(subject, result) }))
    .sort((left, right) => right.score - left.score);

  return scored[0]?.result ?? null;
}

function mapJimakuSubtitleWithLocalFallback(
  subject: JimakuRolloutSubject,
  normalized: NormalizedJimakuSubtitle,
  index: number,
  matchThreshold: number,
): JimakuEpisodeMappingResult {
  if (normalized.mappingState === "low-confidence" && normalized.titleTokens.length === 0) {
    return {
      state: "unmapped",
      confidence: 0,
      target: null,
      candidates: [],
      requiresManualConfirmation: true,
      reason: "subtitle filename could not be parsed confidently",
    };
  }

  const subjectTokens = uniqueStrings(subject.titles.flatMap((title) => tokenize(title)));
  const titleScore = scoreTitleTokens(normalized.titleTokens, subjectTokens);
  const seasonMatches = normalized.season === null || normalized.season === subject.season;

  if (!seasonMatches || titleScore === 0) {
    return {
      state: "unmapped",
      confidence: 0,
      target: null,
      candidates: [],
      requiresManualConfirmation: true,
      reason: "local subject titles did not match normalized subtitle metadata",
    };
  }

  const inferredTarget: JimakuEpisodeCandidate = {
    subjectId: subject.subjectId,
    subjectTitle: subject.titles[0] ?? `subject-${subject.subjectId}`,
    aliases: subject.titles.slice(1),
    season: normalized.season ?? subject.season,
    episode: normalized.episode ?? index + 1,
    episodeTitle: null,
  };
  const confidence = normalized.episode !== null
    ? Number((0.55 + titleScore * 0.45).toFixed(4))
    : Number((0.45 + titleScore * 0.25).toFixed(4));

  if (normalized.episode !== null && confidence >= matchThreshold) {
    return {
      state: "matched",
      confidence,
      target: inferredTarget,
      candidates: [{ target: inferredTarget, score: confidence }],
      requiresManualConfirmation: false,
      reason: "local fallback matched parsed season and episode from subtitle title",
    };
  }

  return {
    state: "unmapped",
    confidence,
    target: null,
    candidates: [{ target: inferredTarget, score: confidence }],
    requiresManualConfirmation: true,
    reason: normalized.episode !== null
      ? "local fallback confidence below automatic threshold"
      : "episode inferred from candidate order, pending review",
  };
}

function rankSubtitleItem(subject: JimakuRolloutSubject, item: JimakuSubtitleItem, index: number, matchThreshold: number) {
  const normalized = normalizeJimakuSubtitleName(item.name);
  const mapping = subject.episodeCandidates.length > 0
    ? mapJimakuSubtitleToEpisode(normalized, subject.episodeCandidates)
    : mapJimakuSubtitleWithLocalFallback(subject, normalized, index, matchThreshold);
  const mappingRank = mapping.state === "matched" ? 3 : mapping.state === "ambiguous" ? 2 : 1;

  return {
    index,
    item,
    normalized,
    mapping,
    mappingRank,
  };
}

function buildManualConfirmationResult(
  subject: JimakuRolloutSubject,
  entryId: number,
  entryTitle: string,
  item: JimakuSubtitleItem,
  reason: string,
): JimakuSubjectRunResult {
  return {
    subjectId: subject.subjectId,
    status: "manual_confirmation",
    entryId,
    entryTitle,
    selectedSubtitleName: item.name,
    reason,
    requiresManualConfirmation: true,
  };
}

async function discoverSubjectEntry(
  subject: JimakuRolloutSubject,
  searchEntriesImpl: (query: string) => Promise<JimakuSearchResult[]>,
): Promise<JimakuSearchResult | null> {
  for (const title of subject.titles) {
    try {
      const suggestions = await searchEntriesImpl(title);
      const selected = pickSearchResult(subject, suggestions);
      if (selected) {
        return selected;
      }
    } catch (error) {
      logger.warn("Jimaku subject discovery variant failed", {
        subjectId: subject.subjectId,
        title,
        error: String(error),
      });
    }
  }

  return null;
}

export async function prepareJimakuRolloutSubjects(
  options: PrepareJimakuRolloutSubjectsOptions = {},
): Promise<JimakuRolloutSubject[]> {
  if (options.dbPath) {
    closeDb();
    getDb(options.dbPath);
  }

  const subjectIds = Array.from(new Set(
    getEnabledSources()
      .map((source) => source.bangumiSubjectId)
      .filter((subjectId): subjectId is number => Number.isInteger(subjectId) && subjectId > 0),
  )).slice(0, options.maxSubjects ?? Number.MAX_SAFE_INTEGER);

  const subjects: JimakuRolloutSubject[] = [];
  for (const subjectId of subjectIds) {
    const subject = await getSubject(subjectId);
    if (!subject) {
      logger.warn("Skipping Jimaku rollout subject because Bangumi subject metadata is unavailable", { subjectId });
      continue;
    }

    const season = parseSeasonNumberFromText(subject.nameCn) ?? parseSeasonNumberFromText(subject.name) ?? 1;
    let episodes = null;
    try {
      episodes = await getEpisodes(subjectId, 200);
    } catch (error) {
      logger.warn("Bangumi episodes fetch failed during Jimaku rollout preparation", {
        subjectId,
        error: String(error),
      });
    }

    const episodeCandidates = (episodes ?? [])
      .map((episode) => ({
        subjectId,
        subjectTitle: subject.name,
        aliases: uniqueStrings([subject.nameCn]),
        season,
        episode: episode.ep ?? episode.sort,
        episodeTitle: episode.nameCn ?? episode.name,
      }))
      .filter((episode) => episode.episode > 0);

    subjects.push({
      subjectId,
      season,
      titles: uniqueStrings([subject.name, subject.nameCn]),
      episodeCandidates,
    });
  }

  logger.info("Jimaku rollout subjects prepared", { count: subjects.length, subjectIds });
  return subjects;
}

export async function processJimakuSubject(
  subject: JimakuRolloutSubject,
  options: ProcessJimakuSubjectOptions,
): Promise<JimakuSubjectRunResult> {
  const searchEntriesImpl = options.searchEntries
    ?? ((query: string) => searchJimakuEntries(query, {
      requestTimeoutMs: options.requestTimeoutMs ?? 15_000,
      limit: 10,
      rateLimitPerMinute: options.rateLimitPerMinute,
    }));
  const fetchEntryImpl = options.fetchEntry
    ?? ((entryId: number, page: number) => fetchJimakuEntry(entryId, {
      maxRetries: options.maxRetries ?? 3,
      requestTimeoutMs: options.requestTimeoutMs ?? 15_000,
      rateLimitPerMinute: options.rateLimitPerMinute ?? 20,
      page,
    }));
  const deliverSubtitleImpl = options.deliverSubtitle
    ?? ((request: JimakuDeliveryRequest) => deliverJimakuSubtitle(request, options.pikpakClient));
  const recordHarvestedCandidatesImpl = options.recordHarvestedCandidates
    ?? ((currentSubject: JimakuRolloutSubject, entry: JimakuEntryPage, items: JimakuSubtitleItem[]) => recordJimakuHarvestedCandidates(currentSubject, entry, items));
  const matchThreshold = options.matchThreshold ?? 0.8;
  const languageWhitelist = options.languageWhitelist ?? ["chinese"];
  const deletePolicy = options.deletePolicy ?? "observe-only";
  const skipDownloadedCandidates = options.skipDownloadedCandidates ?? true;
  const skipDeletedCandidates = options.skipDeletedCandidates ?? true;
  const skipRenamedCandidates = options.skipRenamedCandidates ?? true;

  const discoveredEntry = await discoverSubjectEntry(subject, searchEntriesImpl);
  if (!discoveredEntry) {
    return {
      subjectId: subject.subjectId,
      status: "skipped",
      reason: "no Jimaku entry suggestion matched subject titles",
    };
  }

  const entry = await collectEntryItems(discoveredEntry.entryId, options.maxPages, fetchEntryImpl);
  const harvestResult = recordHarvestedCandidatesImpl(subject, entry, entry.items);
  logger.info("Jimaku subject harvest indexed", {
    subjectId: subject.subjectId,
    entryId: entry.entryId,
    itemCount: entry.items.length,
    inserted: harvestResult.inserted,
    updated: harvestResult.updated,
  });
  const filteredItems = filterJimakuSubtitleItems(entry.items, {
    allowedExtensions: options.allowedExtensions,
    preferredLanguages: options.preferredLanguages,
    maxAgeDays: options.maxAgeDays,
  });

  if (filteredItems.length === 0) {
    return {
      subjectId: subject.subjectId,
      status: "skipped",
      entryId: entry.entryId,
      entryTitle: entry.title,
      reason: "no Jimaku subtitles matched rollout filters",
    };
  }

  const ranked = filteredItems
    .map((item, index) => {
      const rankedItem = rankSubtitleItem(subject, item, index, matchThreshold);
      recordJimakuCandidateMatchResult(subject, entry, item, rankedItem.mapping, matchThreshold);
      return rankedItem;
    })
    .sort((left, right) => right.mappingRank - left.mappingRank || right.mapping.confidence - left.mapping.confidence || left.index - right.index);
  const selected = ranked[0]!;

  const lifecycleSnapshot = getJimakuCandidateLifecycleSnapshot(subject, entry, selected.item);
  if (
    lifecycleSnapshot
    && ((skipDownloadedCandidates && ["downloaded", "language_checked"].includes(lifecycleSnapshot.currentStatus))
      || (skipDeletedCandidates && lifecycleSnapshot.currentStatus === "deleted")
      || (skipRenamedCandidates && lifecycleSnapshot.currentStatus === "renamed"))
  ) {
    return {
      subjectId: subject.subjectId,
      status: "skipped",
      entryId: entry.entryId,
      entryTitle: entry.title,
      selectedSubtitleName: selected.item.name,
      reason: `skip lifecycle finalized candidate: ${lifecycleSnapshot.currentStatus}`,
      outputPath: lifecycleSnapshot.finalFilePath ?? lifecycleSnapshot.localFilePath,
    };
  }

  if (options.mode === "read-only") {
    return {
      subjectId: subject.subjectId,
      status: "harvested",
      entryId: entry.entryId,
      entryTitle: entry.title,
      selectedSubtitleName: selected.item.name,
      reason: `mapping=${selected.mapping.state}; confidence=${selected.mapping.confidence}`,
      requiresManualConfirmation: selected.mapping.requiresManualConfirmation,
    };
  }

  if (selected.mapping.requiresManualConfirmation) {
    const manualResult = buildManualConfirmationResult(
      subject,
      entry.entryId,
      entry.title,
      selected.item,
      selected.mapping.reason,
    );
    const approved = options.manualConfirm ? await options.manualConfirm(manualResult) : false;
    if (!approved) {
      return manualResult;
    }
  }

  if (options.mode === "download") {
    if (!options.stagingDir && !options.stageDownload) {
      return {
        subjectId: subject.subjectId,
        status: "failed",
        entryId: entry.entryId,
        entryTitle: entry.title,
        selectedSubtitleName: selected.item.name,
        reason: "stagingDir is required for Jimaku download mode",
      };
    }

    const download = options.stageDownload
      ? await options.stageDownload(subject, selected.item)
      : await defaultStageDownload(subject, selected.item, options.stagingDir!);
    const downloadedBytes = statSync(download.filePath).size;
    const lifecycleResult = processDownloadedCandidateLifecycle(subject, entry, selected.item, {
      localFilePath: download.filePath,
      languageWhitelist,
      deletePolicy,
    });
    logger.info("Jimaku download lifecycle recorded", {
      subjectId: subject.subjectId,
      entryId: entry.entryId,
      subtitleName: selected.item.name,
      downloadedBytes,
    });
    return {
      subjectId: subject.subjectId,
      status: "downloaded",
      entryId: entry.entryId,
      entryTitle: entry.title,
      selectedSubtitleName: selected.item.name,
      outputPath: lifecycleResult.finalFilePath ?? download.filePath,
    };
  }

  const target = selected.mapping.target;
  if (!target || !options.resolveDeliveryTarget) {
    return {
      subjectId: subject.subjectId,
      status: "failed",
      entryId: entry.entryId,
      entryTitle: entry.title,
      selectedSubtitleName: selected.item.name,
      reason: "delivery target resolver is required for automatic delivery",
    };
  }

  const deliveryTarget = await options.resolveDeliveryTarget(subject, selected.item, target);
  if (!deliveryTarget) {
    return {
      subjectId: subject.subjectId,
      status: "skipped",
      entryId: entry.entryId,
      entryTitle: entry.title,
      selectedSubtitleName: selected.item.name,
      reason: "no delivery target available for matched subtitle",
    };
  }

  const deliveryResult = await deliverSubtitleImpl({
    subtitleName: selected.item.name,
    downloadUrl: selected.item.downloadUrl,
    targetVideoPath: deliveryTarget.targetVideoPath,
    deliveryMode: deliveryTarget.deliveryMode,
    cloudParentId: deliveryTarget.cloudParentId,
    languageHints: selected.item.languageHints,
  });

  if (!deliveryResult.success) {
    return {
      subjectId: subject.subjectId,
      status: "failed",
      entryId: entry.entryId,
      entryTitle: entry.title,
      selectedSubtitleName: selected.item.name,
      reason: deliveryResult.error ?? "Jimaku delivery failed",
      outputPath: deliveryResult.sidecarPath,
    };
  }

  const lifecycleResult = processDownloadedCandidateLifecycle(subject, entry, selected.item, {
    localFilePath: deliveryResult.sidecarPath ?? null,
    languageWhitelist,
    deletePolicy,
  });

  return {
    subjectId: subject.subjectId,
    status: "delivered",
    entryId: entry.entryId,
    entryTitle: entry.title,
    selectedSubtitleName: selected.item.name,
    outputPath: lifecycleResult.finalFilePath ?? deliveryResult.sidecarPath,
  };
}

export async function runJimakuRollout(
  subjects: JimakuRolloutSubject[],
  options: RunJimakuRolloutOptions,
): Promise<JimakuRolloutResult> {
  const waitImpl = options.waitImpl ?? (async (ms: number) => {
    if (ms > 0) {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
    }
  });
  const counts = createInitialCounts();
  const results: JimakuSubjectRunResult[] = [];
  const selectedSubjects = subjects.slice(0, options.maxSubjects);

  for (let index = 0; index < selectedSubjects.length; index += 1) {
    const subject = selectedSubjects[index]!;
    const startedAt = Date.now();
    const subjectPromise = Promise.resolve()
      .then(() => options.processSubject
        ? options.processSubject(subject)
        : processJimakuSubject(subject, {
          mode: options.mode ?? "read-only",
          maxPages: options.maxPages ?? 1,
          allowedExtensions: options.allowedExtensions ?? ["ass", "srt"],
          preferredLanguages: options.preferredLanguages ?? ["CHS", "CHT", "JPN", "ja[cc]"],
          languageWhitelist: options.languageWhitelist,
          deletePolicy: options.deletePolicy,
          skipDownloadedCandidates: options.skipDownloadedCandidates,
          skipDeletedCandidates: options.skipDeletedCandidates,
          skipRenamedCandidates: options.skipRenamedCandidates,
          matchThreshold: options.matchThreshold,
          maxAgeDays: options.maxAgeDays ?? 3650,
          stagingDir: options.stagingDir,
          requestTimeoutMs: options.requestTimeoutMs,
          maxRetries: options.maxRetries,
          rateLimitPerMinute: options.rateLimitPerMinute,
          pikpakClient: options.pikpakClient,
          searchEntries: options.searchEntries,
          fetchEntry: options.fetchEntry,
          stageDownload: options.stageDownload,
          manualConfirm: options.manualConfirm,
          resolveDeliveryTarget: options.resolveDeliveryTarget,
          deliverSubtitle: options.deliverSubtitle,
        }))
      .catch((error) => ({
        subjectId: subject.subjectId,
        status: "failed" as const,
        reason: String(error),
      }));

    const timeoutResult = await Promise.race<JimakuSubjectRunResult | null>([
      subjectPromise,
      new Promise<JimakuSubjectRunResult>((resolvePromise) => {
        setTimeout(() => {
          resolvePromise({
            subjectId: subject.subjectId,
            status: "timed_out",
            reason: `subject exceeded timeout after ${options.subjectTimeoutMs}ms`,
          });
        }, options.subjectTimeoutMs);
      }),
    ]);

    const result = timeoutResult ?? {
      subjectId: subject.subjectId,
      status: "failed" as const,
      reason: "subject returned no rollout result",
    };
    results.push(result);
    counts[result.status] += 1;

    if (options.onSubjectCompleted) {
      await options.onSubjectCompleted(subject, result);
    }

    logger.info("Jimaku rollout subject completed", {
      subjectId: subject.subjectId,
      status: result.status,
      entryId: result.entryId ?? null,
    });

    const elapsed = Date.now() - startedAt;
    const waitMs = Math.max(options.subjectCadenceMs - elapsed, 0);
    if (index < selectedSubjects.length - 1 && waitMs > 0) {
      await waitImpl(waitMs);
    }
  }

  return { results, counts };
}

export async function runJimakuRolloutFromDatabase(
  options: RunJimakuRolloutFromDatabaseOptions,
): Promise<JimakuRolloutResult> {
  const config = getConfig();
  if (!isBangumiConfigured()) {
    initBangumi(config.bangumi.token);
  }
  const resolvedDbPath = resolveConfigPath(options.dbPath ?? config.general.dbPath);
  const maxSubjects = options.maxSubjects ?? config.jimaku.maxSubjectsPerRun;
  const subjectTimeoutMs = options.subjectTimeoutMs ?? config.jimaku.subjectTimeoutSeconds * 1000;
  const subjects = await prepareJimakuRolloutSubjects({
    dbPath: resolvedDbPath,
    maxSubjects,
  });

  return runJimakuRollout(subjects, {
    maxSubjects,
    subjectCadenceMs: options.subjectCadenceMs ?? config.jimaku.subjectIntervalSeconds * 1000,
    subjectTimeoutMs,
    mode: options.mode,
    maxPages: options.maxPages ?? config.jimaku.maxPages,
    allowedExtensions: options.allowedExtensions ?? config.jimaku.allowedExtensions,
    preferredLanguages: options.preferredLanguages ?? ["CHS", "CHT", "JPN", "ja[cc]"],
    languageWhitelist: options.languageWhitelist ?? config.jimaku.languageWhitelist,
    deletePolicy: options.deletePolicy ?? config.jimaku.deletePolicy,
    skipDownloadedCandidates: options.skipDownloadedCandidates ?? config.jimaku.skipDownloadedCandidates,
    skipDeletedCandidates: options.skipDeletedCandidates ?? config.jimaku.skipDeletedCandidates,
    skipRenamedCandidates: options.skipRenamedCandidates ?? config.jimaku.skipRenamedCandidates,
    matchThreshold: options.matchThreshold ?? config.jimaku.matchThreshold,
    maxAgeDays: options.maxAgeDays ?? 3650,
    stagingDir: options.stagingDir ?? resolveConfigPath("data/jimaku-rollout-downloads"),
    requestTimeoutMs: options.requestTimeoutMs ?? Math.max(config.jimaku.requestTimeoutMs, subjectTimeoutMs),
    maxRetries: options.maxRetries ?? config.jimaku.maxRetries,
    rateLimitPerMinute: options.rateLimitPerMinute ?? config.jimaku.rateLimitPerMinute,
    pikpakClient: options.pikpakClient,
    searchEntries: options.searchEntries,
    fetchEntry: options.fetchEntry,
    stageDownload: options.stageDownload,
    manualConfirm: options.manualConfirm,
    resolveDeliveryTarget: options.resolveDeliveryTarget,
    deliverSubtitle: options.deliverSubtitle,
  });
}