import { eq, sql } from "drizzle-orm";
import { initBangumi, isBangumiConfigured } from "../bangumi/index.ts";
import { getConfig, resolveConfigPath } from "../config/config.ts";
import { closeDb, getDb } from "../db/connection.ts";
import {
  jimakuDeliveryTasks,
  jimakuSubtitleCandidates,
  jimakuSubtitleDecisionRecords,
  jimakuSubtitleLifecycleState,
  jimakuSubjectSyncState,
} from "../db/schema.ts";
import { createLogger } from "../logger.ts";
import { getPikPakClient } from "../pikpak/client.ts";
import {
  prepareJimakuRolloutSubjects,
  processJimakuSubject,
  runJimakuRollout,
  type JimakuRolloutMode,
  type JimakuRolloutResult,
  type JimakuRolloutSubject,
  type JimakuRolloutStatus,
  type JimakuSubjectRunResult,
} from "./runner.ts";
import { resolveJimakuSyncDeliveryTarget } from "./sync-delivery-target.ts";

const logger = createLogger("jimaku-sync");

export type JimakuSyncStateRecord = typeof jimakuSubjectSyncState.$inferSelect;

export interface JimakuSyncOptions {
  dbPath?: string;
  mode: JimakuRolloutMode;
  maxSubjects: number;
  subjectCadenceMs: number;
  subjectTimeoutMs: number;
  stagingDir?: string;
  statusOnly?: boolean;
  manualConfirm?: (result: JimakuSubjectRunResult) => Promise<boolean> | boolean;
  rollbackFailureRateThreshold?: number;
}

export interface JimakuSyncSummaryItem {
  subjectId: number;
  subjectTitle: string;
  seasonNumber: number;
  syncMode: JimakuRolloutMode;
  runStatus: JimakuRolloutStatus;
  entryId: number | null;
  entryTitle: string | null;
  selectedSubtitleName: string | null;
  outputPath: string | null;
  requiresManualConfirmation: boolean;
  errorMessage: string | null;
  lastSyncedAt: string;
  pushStatus: string | null;
  cloudFileId: string | null;
  lifecycleStatus: string | null;
  languageDecision: string | null;
  deleteStatus: string | null;
  renameStatus: string | null;
}

export interface JimakuSyncSummary {
  dbPath?: string;
  mode: JimakuRolloutMode;
  maxSubjects: number;
  counts: {
    harvested: number;
    downloaded: number;
    delivered: number;
    manualConfirmation: number;
    timedOut: number;
    failed: number;
    skipped: number;
  };
  metrics: {
    parseStabilityRate: number | null;
    deliveryFailureRate: number | null;
    rollbackSuggested: boolean;
    rollbackReason: string | null;
  };
  items: JimakuSyncSummaryItem[];
}

interface JimakuSyncDependencies {
  prepareSubjects?: () => Promise<JimakuRolloutSubject[]>;
  executeRollout?: (subjects: JimakuRolloutSubject[]) => Promise<JimakuRolloutResult>;
  nowIso?: () => string;
}

function roundRate(value: number): number {
  return Number(value.toFixed(4));
}

function buildRolloutMetrics(
  counts: JimakuSyncSummary["counts"],
  mode: JimakuRolloutMode,
  rollbackFailureRateThreshold: number,
): JimakuSyncSummary["metrics"] {
  const parseDenominator = counts.harvested + counts.failed + counts.timedOut;
  const parseStabilityRate = parseDenominator > 0
    ? roundRate(counts.harvested / parseDenominator)
    : null;

  const deliveryDenominator = counts.delivered + counts.failed;
  const deliveryFailureRate = deliveryDenominator > 0
    ? roundRate(counts.failed / deliveryDenominator)
    : null;

  const rollbackSuggested = mode === "delivery"
    && deliveryFailureRate !== null
    && deliveryFailureRate >= rollbackFailureRateThreshold;

  return {
    parseStabilityRate,
    deliveryFailureRate,
    rollbackSuggested,
    rollbackReason: rollbackSuggested
      ? `delivery failure rate ${deliveryFailureRate} reached threshold ${rollbackFailureRateThreshold}`
      : null,
  };
}

function findLatestByCandidateId<T extends { candidateId: number; createdAt: string }>(
  rows: T[],
  candidateId: number,
): T | null {
  const matched = rows.filter((row) => row.candidateId === candidateId);
  if (matched.length === 0) {
    return null;
  }

  return matched.sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0] ?? null;
}

function createSummaryCounts(): JimakuSyncSummary["counts"] {
  return {
    harvested: 0,
    downloaded: 0,
    delivered: 0,
    manualConfirmation: 0,
    timedOut: 0,
    failed: 0,
    skipped: 0,
  };
}

function mapStatusToCountKey(status: JimakuRolloutStatus): keyof JimakuSyncSummary["counts"] {
  switch (status) {
    case "manual_confirmation":
      return "manualConfirmation";
    case "timed_out":
      return "timedOut";
    default:
      return status;
  }
}

function getNowIso(): string {
  return new Date().toISOString();
}

function activateDb(dbPath?: string): string {
  const config = getConfig();
  const resolvedDbPath = resolveConfigPath(dbPath ?? config.general.dbPath);
  closeDb();
  getDb(resolvedDbPath);
  return resolvedDbPath;
}

function ensureJimakuSyncTables(): void {
  const db = getDb();
  db.run(sql`CREATE TABLE IF NOT EXISTS jimaku_delivery_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subtitle_name TEXT NOT NULL,
    download_url TEXT NOT NULL,
    target_video_path TEXT NOT NULL,
    sidecar_path TEXT,
    cloud_parent_id TEXT,
    cloud_file_id TEXT,
    delivery_mode TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    error_message TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  db.run(sql`CREATE TABLE IF NOT EXISTS jimaku_subject_sync_state (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id INTEGER NOT NULL,
    subject_title TEXT NOT NULL,
    season_number INTEGER NOT NULL,
    sync_mode TEXT NOT NULL,
    run_status TEXT NOT NULL,
    entry_id INTEGER,
    entry_title TEXT,
    selected_subtitle_name TEXT,
    output_path TEXT,
    requires_manual_confirmation INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    last_synced_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  db.run(sql`CREATE UNIQUE INDEX IF NOT EXISTS jimaku_subject_sync_state_subject_id_unique ON jimaku_subject_sync_state(subject_id)`);
}

function ensureBangumiReady(): void {
  const config = getConfig();
  if (!isBangumiConfigured()) {
    initBangumi(config.bangumi.token);
  }
}

function sortStates(states: JimakuSyncStateRecord[]): JimakuSyncStateRecord[] {
  return [...states].sort((left, right) => {
    const updatedCompare = right.updatedAt.localeCompare(left.updatedAt);
    if (updatedCompare !== 0) {
      return updatedCompare;
    }

    return right.subjectId - left.subjectId;
  });
}

function upsertJimakuSyncState(
  subject: JimakuRolloutSubject,
  result: JimakuSubjectRunResult,
  mode: JimakuRolloutMode,
  timestamp: string,
): JimakuSyncStateRecord {
  const db = getDb();
  const existing = db
    .select()
    .from(jimakuSubjectSyncState)
    .where(eq(jimakuSubjectSyncState.subjectId, subject.subjectId))
    .get();
  const values = {
    subjectId: subject.subjectId,
    subjectTitle: subject.titles[0] ?? result.entryTitle ?? `subject-${subject.subjectId}`,
    seasonNumber: subject.season,
    syncMode: mode,
    runStatus: result.status,
    entryId: result.entryId ?? null,
    entryTitle: result.entryTitle ?? null,
    selectedSubtitleName: result.selectedSubtitleName ?? null,
    outputPath: result.outputPath ?? null,
    requiresManualConfirmation: result.requiresManualConfirmation ?? false,
    errorMessage: result.reason ?? null,
    lastSyncedAt: timestamp,
    updatedAt: timestamp,
  };

  if (existing) {
    return db
      .update(jimakuSubjectSyncState)
      .set(values)
      .where(eq(jimakuSubjectSyncState.id, existing.id))
      .returning()
      .get();
  }

  return db
    .insert(jimakuSubjectSyncState)
    .values({
      ...values,
      createdAt: timestamp,
    })
    .returning()
    .get();
}

export function listJimakuSyncStates(subjectIds?: number[]): JimakuSyncStateRecord[] {
  const db = getDb();
  const states = db.select().from(jimakuSubjectSyncState).all();
  const filtered = subjectIds?.length
    ? states.filter((state) => subjectIds.includes(state.subjectId))
    : states;

  return sortStates(filtered);
}

export function buildJimakuSyncSummary(options: {
  dbPath?: string;
  mode?: JimakuRolloutMode;
  maxSubjects?: number;
  subjectIds?: number[];
  rollbackFailureRateThreshold?: number;
} = {}): JimakuSyncSummary {
  ensureJimakuSyncTables();
  const db = getDb();
  const states = listJimakuSyncStates(options.subjectIds);
  let deliveryTasks: Array<typeof jimakuDeliveryTasks.$inferSelect> = [];
  let subtitleCandidates: Array<typeof jimakuSubtitleCandidates.$inferSelect> = [];
  let lifecycleStates: Array<typeof jimakuSubtitleLifecycleState.$inferSelect> = [];
  let decisionRecords: Array<typeof jimakuSubtitleDecisionRecords.$inferSelect> = [];
  try {
    deliveryTasks = db.select().from(jimakuDeliveryTasks).all();
  } catch (error) {
    logger.warn("Jimaku delivery tasks unavailable while building sync summary", { error: String(error) });
  }
  try {
    subtitleCandidates = db.select().from(jimakuSubtitleCandidates).all();
    lifecycleStates = db.select().from(jimakuSubtitleLifecycleState).all();
    decisionRecords = db.select().from(jimakuSubtitleDecisionRecords).all();
  } catch (error) {
    logger.warn("Jimaku lifecycle tables unavailable while building sync summary", { error: String(error) });
  }
  const counts = createSummaryCounts();

  const items = states.map((state) => {
    counts[mapStatusToCountKey(state.runStatus)] += 1;
    const matchedTask = deliveryTasks.find((task) => {
      if (state.outputPath && task.sidecarPath === state.outputPath) {
        return true;
      }

      return !!state.selectedSubtitleName && task.subtitleName === state.selectedSubtitleName;
    });
    const matchedCandidate = subtitleCandidates
      .filter((candidate) => candidate.subjectId === state.subjectId && candidate.subtitleName === state.selectedSubtitleName)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
    const matchedLifecycle = matchedCandidate
      ? lifecycleStates.find((item) => item.candidateId === matchedCandidate.id)
      : null;
    const matchedDecision = matchedCandidate
      ? findLatestByCandidateId(decisionRecords, matchedCandidate.id)
      : null;
    const deleteStatus = matchedDecision?.decisionState === "delete"
      ? (matchedLifecycle?.currentStatus === "deleted" ? "deleted" : "pending")
      : null;
    const renameStatus = matchedLifecycle?.currentStatus === "renamed"
      ? "renamed"
      : null;

    return {
      subjectId: state.subjectId,
      subjectTitle: state.subjectTitle,
      seasonNumber: state.seasonNumber,
      syncMode: state.syncMode,
      runStatus: state.runStatus,
      entryId: state.entryId,
      entryTitle: state.entryTitle,
      selectedSubtitleName: state.selectedSubtitleName,
      outputPath: state.outputPath,
      requiresManualConfirmation: state.requiresManualConfirmation,
      errorMessage: state.errorMessage,
      lastSyncedAt: state.lastSyncedAt,
      pushStatus: matchedTask?.status ?? null,
      cloudFileId: matchedTask?.cloudFileId ?? null,
      lifecycleStatus: matchedLifecycle?.currentStatus ?? null,
      languageDecision: matchedDecision?.languageTag ?? null,
      deleteStatus,
      renameStatus,
    } satisfies JimakuSyncSummaryItem;
  });

  return {
    dbPath: options.dbPath,
    mode: options.mode ?? states[0]?.syncMode ?? "read-only",
    maxSubjects: options.maxSubjects ?? states.length,
    counts,
    metrics: buildRolloutMetrics(
      counts,
      options.mode ?? states[0]?.syncMode ?? "read-only",
      options.rollbackFailureRateThreshold ?? 0.3,
    ),
    items,
  };
}

async function createPikPakClientIfNeeded(mode: JimakuRolloutMode) {
  if (mode !== "delivery") {
    return undefined;
  }

  const config = getConfig();
  const client = getPikPakClient({
    tokenPath: resolveConfigPath(config.pikpak.tokenCachePath),
    deviceId: config.pikpak.deviceId || undefined,
    refreshToken: config.pikpak.refreshToken || undefined,
  });
  const authenticated = await client.authenticate(
    config.pikpak.username || undefined,
    config.pikpak.password || undefined,
  );

  if (!authenticated) {
    throw new Error("PikPak authentication failed for Jimaku delivery sync");
  }

  return client;
}

async function runDefaultJimakuRollout(
  subjects: JimakuRolloutSubject[],
  options: JimakuSyncOptions,
  nowIso: () => string,
): Promise<JimakuRolloutResult> {
  const config = getConfig();
  const resolvedStagingDir = resolveConfigPath(options.stagingDir ?? "data/jimaku-sync-downloads");
  const pikpakClient = await createPikPakClientIfNeeded(options.mode);

  return runJimakuRollout(subjects, {
    maxSubjects: options.maxSubjects,
    subjectCadenceMs: options.subjectCadenceMs,
    subjectTimeoutMs: options.subjectTimeoutMs,
    onSubjectCompleted: (subject, result) => {
      const timestamp = nowIso();
      upsertJimakuSyncState(subject, result, options.mode, timestamp);
      logger.info("Jimaku sync state updated", {
        subjectId: subject.subjectId,
        status: result.status,
      });
    },
    processSubject: async (subject) => processJimakuSubject(subject, {
      mode: options.mode,
      maxPages: config.jimaku.maxPages,
      allowedExtensions: config.jimaku.allowedExtensions,
      preferredLanguages: ["CHS", "CHT", "JPN", "ja[cc]"],
      languageWhitelist: config.jimaku.languageWhitelist,
      deletePolicy: config.jimaku.deletePolicy,
      skipDownloadedCandidates: config.jimaku.skipDownloadedCandidates,
      skipDeletedCandidates: config.jimaku.skipDeletedCandidates,
      skipRenamedCandidates: config.jimaku.skipRenamedCandidates,
      matchThreshold: config.jimaku.matchThreshold,
      maxAgeDays: 3650,
      stagingDir: resolvedStagingDir,
      requestTimeoutMs: Math.max(config.jimaku.requestTimeoutMs, options.subjectTimeoutMs),
      maxRetries: config.jimaku.maxRetries,
      rateLimitPerMinute: config.jimaku.rateLimitPerMinute,
      pikpakClient,
      manualConfirm: options.manualConfirm,
      resolveDeliveryTarget: options.mode === "delivery"
        ? async (rolloutSubject, _item, target) => resolveJimakuSyncDeliveryTarget(rolloutSubject, target, {
          stagingDir: resolvedStagingDir,
        })
        : undefined,
    }),
  });
}

export async function syncJimakuSubjects(
  options: JimakuSyncOptions,
  dependencies: JimakuSyncDependencies = {},
): Promise<JimakuSyncSummary> {
  const activeDbPath = options.dbPath
    ? activateDb(options.dbPath)
    : dependencies.prepareSubjects || dependencies.executeRollout
      ? undefined
      : activateDb();
  const nowIso = dependencies.nowIso ?? getNowIso;

  ensureJimakuSyncTables();
  ensureBangumiReady();

  if (options.statusOnly) {
    return buildJimakuSyncSummary({
      dbPath: options.dbPath ?? activeDbPath,
      mode: options.mode,
      maxSubjects: options.maxSubjects,
      rollbackFailureRateThreshold: options.rollbackFailureRateThreshold,
    });
  }

  const subjects = dependencies.prepareSubjects
    ? await dependencies.prepareSubjects()
    : await prepareJimakuRolloutSubjects({
      dbPath: activeDbPath,
      maxSubjects: options.maxSubjects,
    });

  const rollout = dependencies.executeRollout
    ? await dependencies.executeRollout(subjects)
    : await runDefaultJimakuRollout(subjects, options, nowIso);

  for (const result of rollout.results) {
    const subject = subjects.find((item) => item.subjectId === result.subjectId);
    if (!subject) {
      continue;
    }

    upsertJimakuSyncState(subject, result, options.mode, nowIso());
  }

  const summary = buildJimakuSyncSummary({
    dbPath: options.dbPath ?? activeDbPath,
    mode: options.mode,
    maxSubjects: options.maxSubjects,
    subjectIds: subjects.map((subject) => subject.subjectId),
    rollbackFailureRateThreshold: options.rollbackFailureRateThreshold,
  });

  if (summary.metrics.rollbackSuggested) {
    logger.warn("Jimaku delivery rollback suggested", {
      reason: summary.metrics.rollbackReason,
      failureRate: summary.metrics.deliveryFailureRate,
      threshold: options.rollbackFailureRateThreshold ?? 0.3,
    });
  }

  return summary;
}