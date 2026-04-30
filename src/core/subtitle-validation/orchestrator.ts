import { createLogger } from "../logger.ts";
import { getConfig } from "../config/config.ts";
import {
  recordSubtitleProbeResult,
  recordSubtitleDecision,
  recordRemediationAttempt,
  recordRemediationActionLogs,
  getRolloutMonitoringSnapshot,
} from "./store.ts";
import { probeSubtitleTracks } from "./probe-adapter.ts";
import { decideSubtitleValidation } from "./decision-engine.ts";
import {
  runRemediationWorkflow,
  type RemediationPolicy,
  type RemediationTargetContext,
  type RemediationExecutionDependencies,
} from "./remediation-workflow.ts";
import {
  remediationDeleteLocal,
  remediationDeleteCloud,
  remediationUnsubscribeCurrentGroup,
  remediationEnqueueFallback,
  type RemediationActionContext,
} from "./remediation-actions.ts";
import { recordFallbackChain, getFallbackChain, recordFallbackAttempt } from "./fallback-store.ts";
import { resolveEffectiveRemediationMode } from "./rollout.ts";

const logger = createLogger("subtitle-orchestrator");

export interface SubtitleValidationRequest {
  taskId: number | null;
  filePath: string;
  subscriptionId?: number;
  sourceId?: number;
  fallbackCandidates?: number[];
  episodeTitle?: string;
  groupName?: string;
}

export interface SubtitleValidationResult {
  taskId: number | null;
  filePath: string;
  probeResultId: number;
  decisionRecordId: number;
  decisionState: "pass" | "fail" | "uncertain";
  confidence: number;
  remediationAttemptId?: number;
  remediationStatus?: string;
  shouldEnqueueFallback: boolean;
}

export async function validateSubtitleWithRemediation(
  request: SubtitleValidationRequest,
): Promise<SubtitleValidationResult> {
  const config = getConfig();
  const policy = config.subtitleValidation;

  if (!policy.enabled) {
    logger.debug("Subtitle validation disabled in config", { filePath: request.filePath });
    return {
      taskId: request.taskId,
      filePath: request.filePath,
      probeResultId: -1,
      decisionRecordId: -1,
      decisionState: "pass",
      confidence: 1,
      shouldEnqueueFallback: false,
    };
  }

  // Step 1: Probe subtitle tracks
  logger.info("Starting subtitle validation", { filePath: request.filePath, taskId: request.taskId });
  const probeResult = probeSubtitleTracks(request.filePath);
  const probeResultId = recordSubtitleProbeResult({
    taskId: request.taskId,
    filePath: request.filePath,
    result: probeResult,
  });

  // Step 2: Make decision
  const decision = decideSubtitleValidation(probeResult, {
    minConfidence: policy.minConfidence,
    acceptedLanguageTags: policy.acceptedLanguageTags,
    acceptedTitleKeywords: policy.acceptedTitleKeywords,
  });
  const decisionRecordId = recordSubtitleDecision({ probeResultId, decision });

  logger.info("Subtitle decision made", {
    filePath: request.filePath,
    state: decision.state,
    confidence: decision.confidence,
    reasons: decision.reasons,
  });

  // Step 3: If decision is pass or uncertain, skip remediation
  if (decision.state !== "fail") {
    return {
      taskId: request.taskId,
      filePath: request.filePath,
      probeResultId,
      decisionRecordId,
      decisionState: decision.state,
      confidence: decision.confidence,
      shouldEnqueueFallback: false,
    };
  }

  const rolloutMetrics = getRolloutMonitoringSnapshot(policy.monitoringWindowHours);
  const rolloutDecision = resolveEffectiveRemediationMode(policy, {
    taskId: request.taskId,
    filePath: request.filePath,
    subscriptionId: request.subscriptionId,
  }, {
    totalFailInWindow: rolloutMetrics.decisions.fail,
    manualRejectedInWindow: rolloutMetrics.manualRejectedInWindow,
    falsePositiveRate: rolloutMetrics.falsePositiveRate,
  });

  logger.info("Resolved effective remediation mode", {
    filePath: request.filePath,
    inRolloutScope: rolloutDecision.inRolloutScope,
    effectiveMode: rolloutDecision.effectiveMode,
    reason: rolloutDecision.reason,
  });

  // Step 4: Run remediation workflow for fail decisions
  const remediationPolicy: RemediationPolicy = {
    mode: rolloutDecision.effectiveMode,
    deleteCloudEnabled: policy.deleteCloudEnabled,
    maxFallbackAttempts: policy.maxFallbackAttempts,
    fallbackCooldownMinutes: policy.fallbackCooldownMinutes,
  };

  // Initialize or fetch fallback chain
  let fallbackChain = getFallbackChain(decisionRecordId);
  const fallbackCandidates = request.fallbackCandidates ?? [];

  if (!fallbackChain && fallbackCandidates.length > 0) {
    fallbackChain = recordFallbackChain(decisionRecordId, request.sourceId ?? null, fallbackCandidates);
    logger.info("Fallback chain created", {
      decisionRecordId,
      candidateCount: fallbackCandidates.length,
    });
  }

  // Check if chain is exhausted or cooling down
  if (fallbackChain) {
    if (fallbackChain.exhaustedAt) {
      logger.info("Fallback chain already exhausted", { decisionRecordId });
      return {
        taskId: request.taskId,
        filePath: request.filePath,
        probeResultId,
        decisionRecordId,
        decisionState: decision.state,
        confidence: decision.confidence,
        shouldEnqueueFallback: false,
      };
    }

    // Check cooldown
    if (fallbackChain.lastAttemptedAt) {
      const now = new Date();
      const lastAttempt = new Date(fallbackChain.lastAttemptedAt).getTime();
      const elapsedMs = now.getTime() - lastAttempt;
      const cooldownMs = policy.fallbackCooldownMinutes * 60_000;

      if (elapsedMs < cooldownMs) {
        logger.info("Fallback cooldown active", {
          decisionRecordId,
          nextRetryAt: new Date(lastAttempt + cooldownMs).toISOString(),
        });
        return {
          taskId: request.taskId,
          filePath: request.filePath,
          probeResultId,
          decisionRecordId,
          decisionState: decision.state,
          confidence: decision.confidence,
          shouldEnqueueFallback: false,
        };
      }
    }

    // Check if max attempts reached
    if (fallbackChain.attemptCount >= policy.maxFallbackAttempts) {
      logger.info("Fallback attempts exhausted", {
        decisionRecordId,
        attempts: fallbackChain.attemptCount,
        maxAttempts: policy.maxFallbackAttempts,
      });
      recordFallbackAttempt(decisionRecordId, fallbackChain.attemptCount, true);
      return {
        taskId: request.taskId,
        filePath: request.filePath,
        probeResultId,
        decisionRecordId,
        decisionState: decision.state,
        confidence: decision.confidence,
        shouldEnqueueFallback: false,
      };
    }
  }

  const targetContext: RemediationTargetContext = {
    localFilePath: request.filePath,
    subscriptionId: request.subscriptionId,
    fallbackCandidates,
    fallbackAttemptCount: fallbackChain?.attemptCount ?? 0,
    lastFallbackAttemptAt: fallbackChain?.lastAttemptedAt ?? null,
  };

  const dependencies: RemediationExecutionDependencies = {
    deleteCloudFile: async (cloudFileId: string) => {
      const actionContext: RemediationActionContext = {
        filePath: request.filePath,
        taskId: request.taskId ?? undefined,
      };
      return remediationDeleteCloud(actionContext);
    },
    unsubscribeCurrentGroup: async (subscriptionId: number) => {
      const actionContext: RemediationActionContext = {
        filePath: request.filePath,
        subscriptionId,
        sourceId: request.sourceId,
      };
      return remediationUnsubscribeCurrentGroup(actionContext);
    },
    enqueueFallbackGroup: async (subscriptionId: number, fallbackSourceId: number) => {
      const actionContext: RemediationActionContext = {
        filePath: request.filePath,
        subscriptionId,
        sourceId: request.sourceId,
      };
      return remediationEnqueueFallback(actionContext, fallbackSourceId);
    },
  };

  const remediation = await runRemediationWorkflow(decision, remediationPolicy, targetContext, dependencies);

  const remediationAttemptId = recordRemediationAttempt({
    decisionRecordId,
    mode: remediationPolicy.mode,
    status: remediation.status,
    reason: remediation.reason,
  });
  recordRemediationActionLogs(remediationAttemptId, remediation.actions);

  logger.info("Remediation workflow completed", {
    filePath: request.filePath,
    status: remediation.status,
    actions: remediation.actions.map((a) => a.name),
  });

  // Update fallback attempt tracking
  if (fallbackChain && remediation.status === "action-complete") {
    const nextAttemptCount = fallbackChain.attemptCount + 1;
    const isExhausted = nextAttemptCount >= policy.maxFallbackAttempts;
    recordFallbackAttempt(decisionRecordId, nextAttemptCount, isExhausted);
    logger.info("Fallback attempt recorded", {
      decisionRecordId,
      attemptCount: nextAttemptCount,
      exhausted: isExhausted,
    });
  }

  return {
    taskId: request.taskId,
    filePath: request.filePath,
    probeResultId,
    decisionRecordId,
    decisionState: decision.state,
    confidence: decision.confidence,
    remediationAttemptId,
    remediationStatus: remediation.status,
    shouldEnqueueFallback: remediation.status === "action-complete",
  };
}
