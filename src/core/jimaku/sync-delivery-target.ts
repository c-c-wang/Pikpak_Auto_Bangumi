import { and, eq, inArray } from "drizzle-orm";
import { join } from "path";
import { getDb } from "../db/connection.ts";
import { episodeDeliveryState } from "../db/schema.ts";
import { normalizeEpisodeTitle } from "../episode-state/matching.ts";
import { createLogger } from "../logger.ts";
import type { JimakuEpisodeCandidate } from "./normalizer.ts";
import type { JimakuDeliveryTarget, JimakuRolloutSubject } from "./runner.ts";

const logger = createLogger("jimaku-sync-target");

export interface ResolveJimakuSyncDeliveryTargetOptions {
  stagingDir: string;
}

export async function resolveJimakuSyncDeliveryTarget(
  subject: JimakuRolloutSubject,
  target: JimakuEpisodeCandidate,
  options: ResolveJimakuSyncDeliveryTargetOptions,
): Promise<JimakuDeliveryTarget | null> {
  const db = getDb();
  const normalizedTitles = Array.from(new Set([
    normalizeEpisodeTitle(target.subjectTitle),
    ...target.aliases.map((alias) => normalizeEpisodeTitle(alias)),
  ].filter((title) => title.length > 0)));

  if (normalizedTitles.length === 0) {
    return null;
  }

  const deliveryRecord = db
    .select()
    .from(episodeDeliveryState)
    .where(and(
      inArray(episodeDeliveryState.normalizedTitle, normalizedTitles),
      eq(episodeDeliveryState.seasonNumber, target.season),
      eq(episodeDeliveryState.episodeNumber, target.episode),
      eq(episodeDeliveryState.videoStatus, "delivered"),
    ))
    .get();

  if (!deliveryRecord?.cloudPath || !deliveryRecord.videoFileName) {
    logger.warn("Jimaku sync delivery target unavailable", {
      subjectId: subject.subjectId,
      season: target.season,
      episode: target.episode,
    });
    return null;
  }

  return {
    targetVideoPath: join(options.stagingDir, String(subject.subjectId), deliveryRecord.videoFileName),
    deliveryMode: "cloud",
    cloudParentId: deliveryRecord.cloudPath,
  };
}