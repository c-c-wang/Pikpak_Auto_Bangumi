import { createLogger } from "../logger.ts";
import { getConfig } from "../config/config.ts";
import { emitNotification } from "../notification/center.ts";
import { recordSubtitleProbeResult, recordSubtitleDecision, recordRemediationAttempt, recordRemediationActionLogs } from "./store.ts";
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

const logger = createLogger("subtitle-orchestrator");

export interface SubtitleValidationRequest {
  taskId: number | null;
  filePath: string;
  subscriptionId?: number;
  sourceId?: number;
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

  // Step 3: Emit notification for fail decisions
  if (decision.state === "fail") {
    emitNotification({
      type: "subtitle_validation_fail",
      level: "warn",
      message: `Subtitle validation failed for ${request.episodeTitle || "episode"}`,
      context: {
        filePath: request.filePath,
        groupName: request.groupName,
        reasons: decision.reasons,
        confidence: decision.confidence,
      },
    });
  }

  // Step 4: If decision is pass or uncertain, skip remediation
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

  // Step 5: Run remediation workflow for fail decisions
  const remediationPolicy: RemediationPolicy = {
    mode: policy.remediationMode,
    deleteCloudEnabled: policy.deleteCloudEnabled,
    maxFallbackAttempts: policy.maxFallbackAttempts,
    fallbackCooldownMinutes: policy.fallbackCooldownMinutes,
  };

  const targetContext: RemediationTargetContext = {
    localFilePath: request.filePath,
    subscriptionId: request.subscriptionId,
    fallbackCandidates: [], // Placeholder: populate from config or database
    fallbackAttemptCount: 0,
  };

  const dependencies: RemediationExecutionDependencies = {
    manualApproval: async () => {
      logger.info("Manual approval required for remediation", { filePath: request.filePath });
      return false;
    },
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

  // Emit remediation completion notification
  emitNotification({
    type: "subtitle_remediation_complete",
    level: remediation.status === "action-complete" ? "info" : "warn",
    message: `Subtitle remediation ${remediation.status} for ${request.episodeTitle || "episode"}`,
    context: {
      filePath: request.filePath,
      status: remediation.status,
      reason: remediation.reason,
    },
  });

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
