import { eq } from "drizzle-orm";
import { createLogger } from "../logger.ts";
import { getConfig } from "../config/config.ts";
import { getDb } from "../db/connection.ts";
import { danmakuCache, pikpakTasks } from "../db/schema.ts";
import { DandanplayClient, DandanplayError } from "./client.ts";
import { generateDanmakuXml } from "./xml-generator.ts";
import { rawParser } from "../parser/raw-parser.ts";
import { buildEpisodeDeliveryKey, buildEpisodeIdentity, findNamedFile, isTimestampStale, normalizeEpisodeTitle } from "../episode-state/matching.ts";
import { getEpisodeDeliveryState, markDanmakuFresh, markDanmakuMissing, markDanmakuRetryableFailure, markEpisodeDelivered, recordDanmakuEpisodeMatch, touchDanmakuCheck } from "../episode-state/store.ts";
import type { EpisodeDeliveryRecord, RetryableEpisodeDanmakuStatus } from "../episode-state/store.ts";
import type { PikPakClient } from "../pikpak/client.ts";

const logger = createLogger("danmaku-service");
const DANMAKU_RETRY_BACKOFF_MS = [60 * 60 * 1000, 12 * 60 * 60 * 1000, 24 * 60 * 60 * 1000] as const;

export interface DanmakuDownloadRequest {
  animeTitle: string;
  episode: number;
  parentFolderId: string;
  videoFileName: string;
  pikpakFileId?: string;
  seasonNumber?: number;
  normalizedTitle?: string;
  forceRefresh?: boolean;
  resolvedEpisodeId?: number;
}

export interface DanmakuDownloadResult {
  success: boolean;
  episodeId?: number;
  xmlFileId?: string;
  skipped?: boolean;
  error?: string;
}

function isRetryableDanmakuStatus(status: string | null | undefined): status is RetryableEpisodeDanmakuStatus {
  return status === "error" || status === "not_found" || status === "search_error" || status === "comment_error" || status === "upload_error";
}

function getNextRetryAt(failureCount: number): string {
  const backoffIndex = Math.min(Math.max(failureCount, 1), DANMAKU_RETRY_BACKOFF_MS.length) - 1;
  return new Date(Date.now() + DANMAKU_RETRY_BACKOFF_MS[backoffIndex]).toISOString();
}

function hasActiveRetryCooldown(state: EpisodeDeliveryRecord): boolean {
  if (!isRetryableDanmakuStatus(state.danmakuStatus) || !state.danmakuNextRetryAt) {
    return false;
  }

  const nextRetryAt = Date.parse(state.danmakuNextRetryAt);
  return Number.isFinite(nextRetryAt) && nextRetryAt > Date.now();
}

function recordRetryableFailure(
  deliveryKey: ReturnType<typeof buildEpisodeDeliveryStateKey>,
  deliveryState: EpisodeDeliveryRecord | null,
  status: RetryableEpisodeDanmakuStatus,
  error: string,
  episodeId?: number | null
): EpisodeDeliveryRecord | null {
  if (!deliveryKey) {
    return null;
  }

  const failureCount = (deliveryState?.danmakuFailureCount ?? 0) + 1;
  const nextRetryAt = getNextRetryAt(failureCount);
  return markDanmakuRetryableFailure(deliveryKey, status, {
    failureCount,
    nextRetryAt,
    lastError: error,
    episodeId,
  });
}

/** Check if danmaku for this episodeId was already downloaded */
function isCached(episodeId: number): boolean {
  const db = getDb();
  const existing = db
    .select()
    .from(danmakuCache)
    .where(eq(danmakuCache.episodeId, episodeId))
    .get();
  return !!existing;
}

function isCachedByPikPakFileId(pikpakFileId: string): boolean {
  const db = getDb();
  const existing = db
    .select({ id: danmakuCache.id })
    .from(danmakuCache)
    .where(eq(danmakuCache.pikpakFileId, pikpakFileId))
    .get();
  return existing !== undefined;
}

/** Store a successful download record */
function upsertCacheRecord(episodeId: number, animeTitle: string, episodeTitle: string | null, pikpakFileId: string | null, xmlFileId: string | null) {
  const db = getDb();
  const existing = pikpakFileId
    ? db
      .select({ id: danmakuCache.id })
      .from(danmakuCache)
      .where(eq(danmakuCache.pikpakFileId, pikpakFileId))
      .get()
    : db
      .select({ id: danmakuCache.id })
      .from(danmakuCache)
      .where(eq(danmakuCache.episodeId, episodeId))
      .get();

  if (existing) {
    return db
      .update(danmakuCache)
      .set({
        episodeId,
        animeTitle,
        episodeTitle,
        pikpakFileId,
        xmlFileId,
        downloadedAt: new Date().toISOString(),
      })
      .where(eq(danmakuCache.id, existing.id))
      .returning()
      .get();
  }

  return db
    .insert(danmakuCache)
    .values({
      episodeId,
      animeTitle,
      episodeTitle,
      pikpakFileId,
      xmlFileId,
    })
    .returning()
    .get();
}

/** Get all cached danmaku records */
export function getCachedDanmaku() {
  const db = getDb();
  return db.select().from(danmakuCache).all();
}

function buildEpisodeDeliveryStateKey(request: DanmakuDownloadRequest) {
  const parsed = rawParser(request.videoFileName);
  const identityFromFile = buildEpisodeIdentity(parsed);
  if (request.normalizedTitle && request.seasonNumber) {
    return buildEpisodeDeliveryKey({
      normalizedTitle: request.normalizedTitle,
      seasonNumber: request.seasonNumber,
      episodeNumber: request.episode,
    }, request.parentFolderId);
  }

  if (identityFromFile) {
    return buildEpisodeDeliveryKey({
      normalizedTitle: request.normalizedTitle ?? identityFromFile.normalizedTitle,
      seasonNumber: request.seasonNumber ?? identityFromFile.seasonNumber,
      episodeNumber: request.episode,
    }, request.parentFolderId);
  }

  const normalizedTitle = request.normalizedTitle ?? normalizeEpisodeTitle(request.animeTitle);
  if (!normalizedTitle || request.episode <= 0) {
    return null;
  }

  return buildEpisodeDeliveryKey({
    normalizedTitle,
    seasonNumber: request.seasonNumber ?? 1,
    episodeNumber: request.episode,
  }, request.parentFolderId);
}

/**
 * Download danmaku for a renamed video file.
 * Flow: search → download comments → generate XML → upload to PikPak
 */
export async function downloadDanmaku(
  pikpakClient: PikPakClient,
  request: DanmakuDownloadRequest,
  ddpClient?: DandanplayClient
): Promise<DanmakuDownloadResult> {
  const config = getConfig();

  if (!config.dandanplay.enabled) {
    logger.debug("DanDanPlay disabled in config");
    return { success: false, skipped: true };
  }

  const client = ddpClient ?? new DandanplayClient();
  if (!client.isConfigured()) {
    logger.info("DanDanPlay not configured (missing appId/appSecret)");
    return { success: false, skipped: true };
  }

  const deliveryKey = buildEpisodeDeliveryStateKey(request);
  let deliveryState = deliveryKey ? getEpisodeDeliveryState(deliveryKey) : null;

  if (!request.forceRefresh && request.pikpakFileId && isCachedByPikPakFileId(request.pikpakFileId)) {
    logger.debug("Danmaku already cached for PikPak file", { pikpakFileId: request.pikpakFileId });
    if (deliveryKey) {
      touchDanmakuCheck(deliveryKey);
    }
    return { success: true, skipped: true };
  }

  const { animeTitle, episode, parentFolderId, videoFileName } = request;
  logger.info("Starting danmaku download", { animeTitle, episode, videoFileName });

  let matchedEpisodeId = request.resolvedEpisodeId ?? deliveryState?.danmakuEpisodeId ?? undefined;
  let matchedAnimeTitle = animeTitle;
  let matchedEpisodeTitle: string | null = null;

  if (matchedEpisodeId && matchedEpisodeId > 0) {
    logger.debug("Reusing stored DanDanPlay episode id", { animeTitle, episode, episodeId: matchedEpisodeId });
  } else {
    let episodes;
    try {
      episodes = await client.searchEpisodes(animeTitle, episode);
    } catch (e) {
      const msg = e instanceof DandanplayError ? e.message : String(e);
      logger.warn("Episode search failed", { animeTitle, episode, error: msg });
      deliveryState = recordRetryableFailure(deliveryKey, deliveryState, "search_error", `Search failed: ${msg}`);
      return { success: false, error: `Search failed: ${msg}` };
    }

    if (episodes.length === 0) {
      logger.warn("No matching episodes found", { animeTitle, episode });
      deliveryState = recordRetryableFailure(deliveryKey, deliveryState, "not_found", "No matching episodes");
      return { success: false, error: "No matching episodes" };
    }

    const matched = episodes[0];
    matchedEpisodeId = matched.episodeId;
    matchedAnimeTitle = matched.animeTitle;
    matchedEpisodeTitle = matched.episodeTitle;
    logger.info("Episode matched", { episodeId: matched.episodeId, episodeTitle: matched.episodeTitle });
    if (deliveryKey) {
      deliveryState = recordDanmakuEpisodeMatch(deliveryKey, { episodeId: matched.episodeId });
    }
  }

  if (!matchedEpisodeId || matchedEpisodeId <= 0) {
    return { success: false, error: "No matching episode id" };
  }

  // 2. Check cache
  if (!request.forceRefresh && isCached(matchedEpisodeId)) {
    logger.debug("Danmaku already cached", { episodeId: matchedEpisodeId });
    if (deliveryKey) {
      touchDanmakuCheck(deliveryKey);
    }
    return { success: true, episodeId: matchedEpisodeId, skipped: true };
  }

  // 3. Download comments
  let comments;
  try {
    comments = await client.getComments(matchedEpisodeId);
  } catch (e) {
    const msg = e instanceof DandanplayError ? e.message : String(e);
    logger.warn("Comment download failed", { episodeId: matchedEpisodeId, error: msg });
    deliveryState = recordRetryableFailure(deliveryKey, deliveryState, "comment_error", `Comment download failed: ${msg}`, matchedEpisodeId);
    return { success: false, episodeId: matchedEpisodeId, error: `Comment download failed: ${msg}` };
  }

  // 4. Generate XML
  const xml = generateDanmakuXml(matchedEpisodeId, comments);

  // 5. Upload XML to PikPak
  const xmlFileName = videoFileName.replace(/\.[^.]+$/, ".xml");
  let xmlFileId: string | null = null;
  try {
    const uploaded = await pikpakClient.uploadSmallFile(parentFolderId, xmlFileName, xml);
    xmlFileId = uploaded?.id ?? null;
    logger.info("Danmaku XML uploaded", { xmlFileName, xmlFileId });
  } catch (e) {
    logger.warn("XML upload failed", { xmlFileName, error: String(e) });
    deliveryState = recordRetryableFailure(deliveryKey, deliveryState, "upload_error", `Upload failed: ${String(e)}`, matchedEpisodeId);
    return { success: false, episodeId: matchedEpisodeId, error: `Upload failed: ${String(e)}` };
  }

  // 6. Cache the result
  upsertCacheRecord(matchedEpisodeId, matchedAnimeTitle, matchedEpisodeTitle, request.pikpakFileId ?? null, xmlFileId);
  if (deliveryKey) {
    markDanmakuFresh(deliveryKey, {
      xmlFileName,
      xmlFileId,
      episodeId: matchedEpisodeId,
    });
  }

  logger.info("Danmaku download complete", {
    episodeId: matchedEpisodeId,
    animeTitle: matchedAnimeTitle,
    comments: comments.length,
    xmlFileId,
  });

  return { success: true, episodeId: matchedEpisodeId, xmlFileId: xmlFileId ?? undefined };
}

export async function backfillDanmakuForRenamedTasks(
  pikpakClient: PikPakClient,
  ddpClient?: DandanplayClient
): Promise<number> {
  const config = getConfig();
  if (!config.dandanplay.enabled) {
    logger.debug("DanDanPlay disabled, skipping danmaku backfill");
    return 0;
  }

  const db = getDb();
  const renamedTasks = db
    .select()
    .from(pikpakTasks)
    .where(eq(pikpakTasks.status, "renamed"))
    .all();
  const refreshIntervalDays = config.dandanplay.refreshIntervalDays;

  let backfilled = 0;

  for (const task of renamedTasks) {
    if (!task.cloudPath || !task.renamedName) {
      continue;
    }

    if (task.pikpakFileId && isCachedByPikPakFileId(task.pikpakFileId)) {
      continue;
    }

    const parsed = rawParser(task.renamedName) ?? (task.originalName ? rawParser(task.originalName) : null);
    const animeTitle = parsed?.nameEn ?? parsed?.nameZh ?? parsed?.nameJp ?? null;
    if (!parsed || !animeTitle || parsed.episode <= 0) {
      logger.debug("Skipping danmaku backfill for unparseable renamed task", { taskId: task.id, renamedName: task.renamedName });
      continue;
    }

    const deliveryIdentity = buildEpisodeIdentity(parsed);
    if (!deliveryIdentity) {
      continue;
    }

    const deliveryKey = buildEpisodeDeliveryKey(deliveryIdentity, task.cloudPath);
    let deliveryState = getEpisodeDeliveryState(deliveryKey);
    if (!deliveryState) {
      deliveryState = markEpisodeDelivered(deliveryKey, {
        videoFileName: task.renamedName,
        videoFileId: task.pikpakFileId ?? null,
      });
    }

    const xmlFileName = task.renamedName.replace(/\.[^.]+$/, ".xml");
    let folderFiles = [];
    try {
      folderFiles = await pikpakClient.listFiles(task.cloudPath);
    } catch (error) {
      logger.warn("Failed to list PikPak folder during danmaku backfill", {
        taskId: task.id,
        cloudPath: task.cloudPath,
        error: String(error),
      });
    }

    const existingXml = findNamedFile(folderFiles, xmlFileName);
    const hasFreshDanmaku =
      deliveryState.danmakuStatus === "fresh" &&
      !isTimestampStale(deliveryState.danmakuUploadedAt, refreshIntervalDays);

    if (hasFreshDanmaku && existingXml) {
      touchDanmakuCheck(deliveryKey, {
        xmlFileName,
        xmlFileId: existingXml.id,
      });
      continue;
    }

    if (!deliveryState.danmakuUploadedAt && existingXml) {
      const existingXmlTimestamp = existingXml.modified_time || existingXml.created_time || null;
      if (!isTimestampStale(existingXmlTimestamp, refreshIntervalDays)) {
        deliveryState = markDanmakuFresh(deliveryKey, {
          xmlFileName,
          xmlFileId: existingXml.id,
          uploadedAt: existingXmlTimestamp,
        });
        continue;
      }
    }

    if (deliveryState.danmakuStatus === "fresh" && !existingXml) {
      deliveryState = markDanmakuMissing(deliveryKey, { xmlFileName });
    }

    if (hasActiveRetryCooldown(deliveryState)) {
      logger.debug("Skipping danmaku backfill due to active retry cooldown", {
        taskId: task.id,
        cloudPath: task.cloudPath,
        danmakuStatus: deliveryState.danmakuStatus,
        danmakuFailureCount: deliveryState.danmakuFailureCount,
        danmakuNextRetryAt: deliveryState.danmakuNextRetryAt,
        danmakuEpisodeId: deliveryState.danmakuEpisodeId,
      });
      continue;
    }

    const shouldRefresh =
      !!existingXml &&
      (deliveryState.danmakuStatus !== "fresh" || isTimestampStale(deliveryState.danmakuUploadedAt, refreshIntervalDays));

    if (shouldRefresh && existingXml) {
      const deleted = await pikpakClient.deleteFile(existingXml.id);
      if (!deleted) {
        logger.warn("Failed to delete stale danmaku XML before refresh", {
          taskId: task.id,
          xmlFileId: existingXml.id,
          xmlFileName,
        });
      }
    }

    try {
      const result = await downloadDanmaku(pikpakClient, {
        animeTitle,
        episode: parsed.episode,
        parentFolderId: task.cloudPath,
        videoFileName: task.renamedName,
        pikpakFileId: task.pikpakFileId ?? undefined,
        seasonNumber: deliveryIdentity.seasonNumber,
        normalizedTitle: deliveryIdentity.normalizedTitle,
        resolvedEpisodeId: deliveryState.danmakuEpisodeId ?? undefined,
        forceRefresh: !existingXml || shouldRefresh || deliveryState.danmakuStatus !== "fresh",
      }, ddpClient);

      if (result.success && !result.skipped) {
        backfilled += 1;
      }
    } catch (error) {
      deliveryState = recordRetryableFailure(
        deliveryKey,
        deliveryState,
        "error",
        `Unexpected backfill error: ${String(error)}`,
        deliveryState.danmakuEpisodeId ?? null,
      ) ?? deliveryState;
      logger.warn("Danmaku backfill failed for renamed task", { taskId: task.id, error: String(error) });
    }
  }

  logger.info("Danmaku backfill scan completed", { total: renamedTasks.length, backfilled });
  return backfilled;
}
