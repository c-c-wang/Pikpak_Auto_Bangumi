import { Elysia, t } from "elysia";
import { getConfig } from "../../core/config/config.ts";
import { fetchJimakuEntry } from "../../core/jimaku/scraper.ts";
import { mapJimakuSubtitleToEpisode, normalizeJimakuSubtitleName } from "../../core/jimaku/normalizer.ts";
import { createLogger } from "../../core/logger.ts";
import { emitNotification } from "../../core/notification/center.ts";

const logger = createLogger("api-jimaku");

export const jimakuRoutes = new Elysia({ prefix: "/api/jimaku" })
  .get("/entry/:id", async ({ params, set }) => {
    try {
      const config = getConfig();
      const entry = await fetchJimakuEntry(params.id, {
        maxRetries: config.jimaku.maxRetries,
        requestTimeoutMs: config.jimaku.requestTimeoutMs,
        rateLimitPerMinute: config.jimaku.rateLimitPerMinute,
      });

      const items = entry.items.map((item) => {
        const normalized = normalizeJimakuSubtitleName(item.name);
        const mapping = normalized.episode === null
          ? {
              state: "unmapped" as const,
              confidence: 0,
              requiresManualConfirmation: true,
            }
          : mapJimakuSubtitleToEpisode(normalized, [{
              subjectId: entry.entryId,
              subjectTitle: entry.title,
              aliases: [],
              season: normalized.season ?? 1,
              episode: normalized.episode,
              episodeTitle: normalized.episode ? `Episode ${normalized.episode}` : null,
            }]);

        if (mapping.requiresManualConfirmation) {
          emitNotification({
            type: "jimaku_mapping_conflict",
            level: "warn",
            message: `Jimaku subtitle needs manual mapping review: ${item.name}`,
            context: {
              entryId: entry.entryId,
              subtitleName: item.name,
              mappingState: mapping.state,
            },
          });
        }

        return {
          ...item,
          mappingState: mapping.state,
          mappingConfidence: mapping.confidence,
          requiresManualConfirmation: mapping.requiresManualConfirmation,
        };
      });

      logger.info("Jimaku entry served", { entryId: entry.entryId, itemCount: items.length });
      return {
        ...entry,
        items,
      };
    } catch (error) {
      logger.warn("Jimaku entry request failed", { entryId: params.id, error: String(error) });
      emitNotification({
        type: "jimaku_ingestion_failure",
        level: "error",
        message: `Jimaku entry fetch failed: ${params.id}`,
        context: {
          entryId: params.id,
          error: String(error),
        },
      });
      set.status = 502;
      return {
        error: String(error),
      };
    }
  }, {
    params: t.Object({
      id: t.Numeric(),
    }),
  });