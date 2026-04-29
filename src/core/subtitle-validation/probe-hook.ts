import { createLogger } from "../logger.ts";
import type { SubtitleValidationRequest } from "./orchestrator.ts";

const logger = createLogger("subtitle-probe-hook");

export type SubtitleProbeHandler = (request: SubtitleValidationRequest) => Promise<void> | void;

let probeHandler: SubtitleProbeHandler | null = null;

export function setSubtitleProbeHandler(handler: SubtitleProbeHandler): void {
  probeHandler = handler;
  logger.info("Subtitle probe handler registered", { hasHandler: handler !== null });
}

export async function triggerSubtitleProbe(request: SubtitleValidationRequest): Promise<void> {
  if (!probeHandler) {
    logger.debug("No subtitle probe handler registered", { filePath: request.filePath });
    return;
  }

  try {
    logger.info("Triggering subtitle probe", {
      filePath: request.filePath,
      taskId: request.taskId,
    });
    await Promise.resolve(probeHandler(request));
  } catch (error) {
    logger.error("Subtitle probe handler failed", {
      filePath: request.filePath,
      error: String(error),
    });
  }
}
