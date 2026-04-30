import type { SubtitleValidationConfig } from "../config/schema.ts";
import type { RemediationMode } from "./remediation-workflow.ts";

export interface SubtitleValidationRolloutRequest {
  taskId: number | null;
  filePath: string;
  subscriptionId?: number;
}

export interface SubtitleValidationRolloutMetrics {
  totalFailInWindow: number;
  manualRejectedInWindow: number;
  falsePositiveRate: number;
}

export interface EffectiveRolloutDecision {
  inRolloutScope: boolean;
  effectiveMode: RemediationMode;
  reason: string;
}

function hashToBucket(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = ((hash << 5) - hash + input.charCodeAt(i)) | 0;
  }
  return Math.abs(hash % 100);
}

function isSubscriptionScoped(subscriptionId: number | undefined, scopedIds: number[]): boolean {
  if (scopedIds.length === 0) {
    return true;
  }
  if (!subscriptionId) {
    return false;
  }
  return scopedIds.includes(subscriptionId);
}

export function resolveEffectiveRemediationMode(
  policy: SubtitleValidationConfig,
  request: SubtitleValidationRolloutRequest,
  metrics: SubtitleValidationRolloutMetrics,
): EffectiveRolloutDecision {
  const rolloutKey = `${request.subscriptionId ?? "none"}:${request.taskId ?? "none"}:${request.filePath}`;
  const bucket = hashToBucket(rolloutKey);
  const scoped = isSubscriptionScoped(request.subscriptionId, policy.rolloutSubscriptionIds);
  const inRolloutScope = scoped && bucket < policy.rolloutPercentage;

  if (!inRolloutScope) {
    return {
      inRolloutScope: false,
      effectiveMode: "dry-run",
      reason: "outside rollout scope, forced to dry-run",
    };
  }

  if (policy.rolloutStage === "observe-only") {
    return {
      inRolloutScope: true,
      effectiveMode: "dry-run",
      reason: "rollout stage is observe-only",
    };
  }

  if (policy.rolloutStage === "manual-confirm") {
    return {
      inRolloutScope: true,
      effectiveMode: "manual-confirm",
      reason: "rollout stage is manual-confirm",
    };
  }

  if (
    policy.autoRollbackEnabled
    && metrics.totalFailInWindow > 0
    && metrics.falsePositiveRate > policy.falsePositiveRollbackThreshold
  ) {
    return {
      inRolloutScope: true,
      effectiveMode: "manual-confirm",
      reason: "false positive rate exceeded threshold, auto-rollback to manual-confirm",
    };
  }

  if (policy.remediationMode === "full-auto") {
    return {
      inRolloutScope: true,
      effectiveMode: "full-auto",
      reason: "rollout stage allows full-auto and policy is full-auto",
    };
  }

  return {
    inRolloutScope: true,
    effectiveMode: "manual-confirm",
    reason: "rollout stage is full-auto but remediation policy is not full-auto",
  };
}
