import { Elysia, t } from "elysia";
import { createLogger } from "../../core/logger.ts";
import { getConfig, updateConfig } from "../../core/config/config.ts";
import {
  applyManualIntervention,
  getRolloutMonitoringSnapshot,
  listRemediationAuditTrail,
  listSubtitleDecisionHistory,
} from "../../core/subtitle-validation/store.ts";

const logger = createLogger("api-subtitle-validation");

export const subtitleValidationRoutes = new Elysia({ prefix: "/api/subtitle-validation" })
  .get("/decisions", ({ query }) => {
    logger.debug("GET /api/subtitle-validation/decisions", query);
    const all = listSubtitleDecisionHistory();
    const byState = query.state ? all.filter((item) => item.state === query.state) : all;
    const offset = query.offset ?? 0;
    const limit = query.limit ?? 50;
    const items = byState.slice(offset, offset + limit);
    return {
      total: byState.length,
      offset,
      limit,
      items,
    };
  }, {
    query: t.Object({
      state: t.Optional(t.Union([t.Literal("pass"), t.Literal("fail"), t.Literal("uncertain")])),
      offset: t.Optional(t.Numeric({ minimum: 0 })),
      limit: t.Optional(t.Numeric({ minimum: 1, maximum: 200 })),
    }),
  })
  .get("/audit", ({ query }) => {
    logger.debug("GET /api/subtitle-validation/audit", query);
    const all = listRemediationAuditTrail();
    const byDecision = query.decisionRecordId
      ? all.filter((item) => item.decisionRecordId === query.decisionRecordId)
      : all;
    const byStatus = query.status
      ? byDecision.filter((item) => item.status === query.status)
      : byDecision;

    return {
      total: byStatus.length,
      items: byStatus,
    };
  }, {
    query: t.Object({
      decisionRecordId: t.Optional(t.Numeric({ minimum: 1 })),
      status: t.Optional(
        t.Union([
          t.Literal("pending-review"),
          t.Literal("action-running"),
          t.Literal("action-complete"),
          t.Literal("aborted"),
          t.Literal("failed"),
        ]),
      ),
    }),
  })
  .post("/attempts/:attemptId/intervention", ({ params, body }) => {
    logger.info("POST /api/subtitle-validation/attempts/:attemptId/intervention", {
      attemptId: params.attemptId,
      action: body.action,
    });

    const result = applyManualIntervention(params.attemptId, body.action);
    return {
      success: true,
      ...result,
    };
  }, {
    params: t.Object({
      attemptId: t.Numeric({ minimum: 1 }),
    }),
    body: t.Object({
      action: t.Union([t.Literal("approve"), t.Literal("reject")]),
    }),
  })
  .get("/rollout", () => {
    const config = getConfig();
    const monitoring = getRolloutMonitoringSnapshot(config.subtitleValidation.monitoringWindowHours);

    return {
      policy: {
        stage: config.subtitleValidation.rolloutStage,
        percentage: config.subtitleValidation.rolloutPercentage,
        subscriptionIds: config.subtitleValidation.rolloutSubscriptionIds,
        remediationMode: config.subtitleValidation.remediationMode,
        autoRollbackEnabled: config.subtitleValidation.autoRollbackEnabled,
        falsePositiveRollbackThreshold: config.subtitleValidation.falsePositiveRollbackThreshold,
      },
      monitoring,
      rollbackPlaybook: [
        "Set subtitleValidation.rolloutStage to manual-confirm",
        "Set subtitleValidation.rolloutPercentage to 0",
        "Review latest failed decisions and manual interventions",
      ],
    };
  })
  .patch("/rollout", ({ body }) => {
    logger.info("PATCH /api/subtitle-validation/rollout", body);

    const updated = updateConfig({
      subtitleValidation: {
        ...getConfig().subtitleValidation,
        ...body,
      },
    });

    return {
      success: true,
      subtitleValidation: updated.subtitleValidation,
    };
  }, {
    body: t.Object({
      rolloutStage: t.Optional(t.Union([
        t.Literal("observe-only"),
        t.Literal("manual-confirm"),
        t.Literal("full-auto"),
      ])),
      rolloutPercentage: t.Optional(t.Numeric({ minimum: 0, maximum: 100 })),
      rolloutSubscriptionIds: t.Optional(t.Array(t.Numeric({ minimum: 1 }))),
      autoRollbackEnabled: t.Optional(t.Boolean()),
      falsePositiveRollbackThreshold: t.Optional(t.Numeric({ minimum: 0, maximum: 1 })),
      monitoringWindowHours: t.Optional(t.Numeric({ minimum: 1, maximum: 168 })),
      remediationMode: t.Optional(t.Union([
        t.Literal("dry-run"),
        t.Literal("manual-confirm"),
        t.Literal("full-auto"),
      ])),
    }),
  });
