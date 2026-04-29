import { eq } from "drizzle-orm";
import { dirname, join, parse } from "path";
import { existsSync, mkdirSync, writeFileSync } from "fs";
import { getDb } from "../db/connection.ts";
import { jimakuDeliveryTasks } from "../db/schema.ts";
import { createLogger } from "../logger.ts";
import { emitNotification } from "../notification/center.ts";
import { triggerSubtitleProbe } from "../subtitle-validation/probe-hook.ts";
import type { PikPakClient } from "../pikpak/client.ts";

const logger = createLogger("jimaku-delivery");

type FetchLike = typeof fetch;

export interface JimakuDeliveryRequest {
  subtitleName: string;
  downloadUrl: string;
  targetVideoPath: string;
  deliveryMode: "local" | "cloud" | "both";
  cloudParentId?: string;
  languageHints: string[];
  uploadMaxRetries?: number;
  fetchImpl?: FetchLike;
}

export interface JimakuDeliveryResult {
  success: boolean;
  skipped?: boolean;
  reason?: string;
  sidecarPath?: string;
  cloudFileId?: string;
  error?: string;
}

function normalizeLanguageSuffix(languageHints: string[]): string | null {
  const first = languageHints[0]?.trim().toLowerCase();
  if (!first) {
    return null;
  }

  if (first === "chs") {
    return "chs";
  }
  if (first === "cht") {
    return "cht";
  }
  if (first === "jpn" || first.startsWith("ja[")) {
    return "ja";
  }

  return first.replace(/[^a-z0-9]+/g, "-");
}

function buildSidecarPath(targetVideoPath: string, subtitleName: string, languageHints: string[]): string {
  const video = parse(targetVideoPath);
  const subtitle = parse(subtitleName);
  const languageSuffix = normalizeLanguageSuffix(languageHints);
  const sidecarName = languageSuffix
    ? `${video.name}.${languageSuffix}${subtitle.ext}`
    : `${video.name}${subtitle.ext}`;

  return join(video.dir, sidecarName);
}

function createTask(request: JimakuDeliveryRequest, sidecarPath: string | null) {
  const db = getDb();
  return db.insert(jimakuDeliveryTasks).values({
    subtitleName: request.subtitleName,
    downloadUrl: request.downloadUrl,
    targetVideoPath: request.targetVideoPath,
    sidecarPath,
    cloudParentId: request.cloudParentId ?? null,
    deliveryMode: request.deliveryMode,
  }).returning().get();
}

function updateTask(id: number, update: { sidecarPath?: string | null; cloudFileId?: string | null; status: "pending" | "delivered" | "skipped" | "error"; errorMessage?: string | null; }) {
  const db = getDb();
  return db.update(jimakuDeliveryTasks)
    .set({
      sidecarPath: update.sidecarPath,
      cloudFileId: update.cloudFileId,
      status: update.status,
      errorMessage: update.errorMessage ?? null,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(jimakuDeliveryTasks.id, id))
    .returning()
    .get();
}

async function downloadSubtitle(downloadUrl: string, fetchImpl: FetchLike): Promise<Uint8Array> {
  const response = await fetchImpl(downloadUrl, {
    headers: {
      Accept: "application/octet-stream,text/plain,*/*",
      "User-Agent": "Pikpak-Auto-Bangumi/0.1.0",
    },
  });
  if (!response.ok) {
    throw new Error(`Subtitle download failed: ${response.status}`);
  }

  return new Uint8Array(await response.arrayBuffer());
}

async function uploadWithRetry(
  pikpakClient: PikPakClient,
  parentId: string,
  fileName: string,
  content: Uint8Array,
  maxRetries: number,
): Promise<string | null> {
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const uploaded = await pikpakClient.uploadSmallFile(parentId, fileName, content);
      return uploaded?.id ?? null;
    } catch (error) {
      logger.warn("Jimaku cloud upload failed", {
        parentId,
        fileName,
        attempt: attempt + 1,
        error: String(error),
      });
      if (attempt === maxRetries) {
        throw error;
      }
    }
  }

  return null;
}

export function getJimakuDeliveryTasks() {
  const db = getDb();
  return db.select().from(jimakuDeliveryTasks).all();
}

export async function deliverJimakuSubtitle(
  request: JimakuDeliveryRequest,
  pikpakClient?: PikPakClient,
): Promise<JimakuDeliveryResult> {
  const fetchImpl = request.fetchImpl ?? globalThis.fetch;
  const sidecarPath = buildSidecarPath(request.targetVideoPath, request.subtitleName, request.languageHints);
  const task = createTask(request, sidecarPath);

  if (request.deliveryMode === "local" && existsSync(sidecarPath)) {
    updateTask(task.id, {
      sidecarPath,
      cloudFileId: null,
      status: "skipped",
      errorMessage: "duplicate sidecar already exists",
    });
    return {
      success: true,
      skipped: true,
      sidecarPath,
      reason: "duplicate sidecar already exists",
    };
  }

  try {
    const content = await downloadSubtitle(request.downloadUrl, fetchImpl);
    let cloudFileId: string | null = null;
    let wroteLocal = false;

    if (request.deliveryMode === "local" || request.deliveryMode === "both") {
      if (!existsSync(sidecarPath)) {
        mkdirSync(dirname(sidecarPath), { recursive: true });
        writeFileSync(sidecarPath, content);
        wroteLocal = true;
      }
    }

    if (request.deliveryMode === "cloud" || request.deliveryMode === "both") {
      if (!pikpakClient || !request.cloudParentId) {
        throw new Error("Cloud delivery requires PikPak client and cloud parent id");
      }

      cloudFileId = await uploadWithRetry(
        pikpakClient,
        request.cloudParentId,
        parse(sidecarPath).base,
        content,
        request.uploadMaxRetries ?? 0,
      );
    }

    updateTask(task.id, {
      sidecarPath,
      cloudFileId,
      status: "delivered",
    });

    logger.info("Jimaku subtitle delivered", {
      subtitleName: request.subtitleName,
      sidecarPath,
      cloudFileId,
      deliveryMode: request.deliveryMode,
      wroteLocal,
    });

    // Trigger subtitle validation on local delivery completion
    if (wroteLocal) {
      triggerSubtitleProbe({
        taskId: task.id,
        filePath: sidecarPath,
        subscriptionId: undefined,
        episodeTitle: request.subtitleName,
      });
    }

    emitNotification({
      type: "jimaku_delivery_success",
      level: "info",
      message: `Jimaku subtitle delivered: ${request.subtitleName}`,
      context: {
        sidecarPath,
        cloudFileId,
        deliveryMode: request.deliveryMode,
      },
    });

    return {
      success: true,
      sidecarPath,
      cloudFileId: cloudFileId ?? undefined,
    };
  } catch (error) {
    updateTask(task.id, {
      sidecarPath,
      cloudFileId: null,
      status: "error",
      errorMessage: String(error),
    });
    return {
      success: false,
      sidecarPath,
      error: String(error),
    };
  }
}