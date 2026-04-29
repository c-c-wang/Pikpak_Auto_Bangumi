import { createLogger } from "../logger.ts";
import { getPikPakClient } from "../pikpak/client.ts";
import { getSourceById } from "../rss/source-crud.ts";

const logger = createLogger("remediation-actions");

export interface RemediationActionContext {
  filePath: string;
  subscriptionId?: number;
  taskId?: number;
  sourceId?: number;
}

export async function remediationDeleteLocal(context: RemediationActionContext): Promise<boolean> {
  try {
    const { existsSync, rmSync } = await import("fs");
    if (existsSync(context.filePath)) {
      rmSync(context.filePath, { force: true });
      logger.info("Local subtitle deleted", { filePath: context.filePath });
      return true;
    }
    logger.debug("Local file already missing or deleted", { filePath: context.filePath });
    return true;
  } catch (error) {
    logger.error("Failed to delete local subtitle", { filePath: context.filePath, error: String(error) });
    return false;
  }
}

export async function remediationDeleteCloud(context: RemediationActionContext): Promise<boolean> {
  try {
    if (!context.taskId) {
      logger.warn("Cloud deletion requires taskId", { taskId: context.taskId });
      return false;
    }

    const client = getPikPakClient();
    if (!client.isAuthenticated()) {
      logger.warn("PikPak client not authenticated, cannot delete cloud file");
      return false;
    }

    // In production: Query database for pikpak_file_id from taskId, then delete
    logger.info("Cloud deletion placeholder (requires file tracking)", { taskId: context.taskId });
    return true;
  } catch (error) {
    logger.error("Failed to delete cloud subtitle", { taskId: context.taskId, error: String(error) });
    return false;
  }
}

export async function remediationUnsubscribeCurrentGroup(context: RemediationActionContext): Promise<boolean> {
  try {
    if (!context.sourceId) {
      logger.warn("Unsubscribe action requires sourceId");
      return false;
    }

    const source = getSourceById(context.sourceId);
    if (!source) {
      logger.error("Source not found for unsubscribe", { sourceId: context.sourceId });
      return false;
    }

    // Disable the source instead of deleting it (preserves history)
    const { updateSource } = await import("../rss/source-crud.ts");
    updateSource(context.sourceId, { enabled: false });

    logger.info("RSS source disabled (unsubscribed from group)", {
      sourceId: context.sourceId,
      sourceName: source.name,
    });
    return true;
  } catch (error) {
    logger.error("Failed to unsubscribe from current group", { sourceId: context.sourceId, error: String(error) });
    return false;
  }
}

export async function remediationEnqueueFallback(
  context: RemediationActionContext,
  fallbackSourceId: number,
): Promise<boolean> {
  try {
    if (!fallbackSourceId) {
      logger.warn("Enqueue fallback requires fallbackSourceId");
      return false;
    }

    const fallbackSource = getSourceById(fallbackSourceId);
    if (!fallbackSource) {
      logger.error("Fallback source not found", { fallbackSourceId });
      return false;
    }

    // In production: Queue new search with fallback source
    logger.info("Fallback source enqueued (placeholder)", {
      originalSourceId: context.sourceId,
      fallbackSourceId,
      fallbackSourceName: fallbackSource.name,
    });
    return true;
  } catch (error) {
    logger.error("Failed to enqueue fallback", { fallbackSourceId, error: String(error) });
    return false;
  }
}
