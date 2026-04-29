import { existsSync, rmSync } from "fs";
import { emitNotification, type NotificationEvent } from "../notification/center.ts";
import type { SubtitleDecisionResult } from "./decision-engine.ts";

export type RemediationMode = "dry-run" | "manual-confirm" | "full-auto";
export type RemediationWorkflowStatus =
  | "pending-review"
  | "action-running"
  | "action-complete"
  | "aborted"
  | "failed";

export interface RemediationActionRecord {
  name: "delete-local" | "delete-cloud" | "unsubscribe-current-group" | "enqueue-fallback-group";
  status: "planned" | "executed" | "skipped" | "failed";
  reason?: string;
}

export interface RemediationWorkflowResult {
  status: RemediationWorkflowStatus;
  actions: RemediationActionRecord[];
  reason: string;
  nextFallbackCandidateId?: number;
}

export interface RemediationPolicy {
  mode: RemediationMode;
  deleteCloudEnabled: boolean;
  maxFallbackAttempts: number;
  fallbackCooldownMinutes: number;
  actionMaxRetries?: number;
}

export interface RemediationTargetContext {
  localFilePath?: string | null;
  cloudFileId?: string | null;
  subscriptionId?: number | null;
  fallbackCandidates?: number[];
  fallbackAttemptCount?: number;
  lastFallbackAttemptAt?: string | null;
}

export interface RemediationExecutionDependencies {
  now?: () => Date;
  manualApproval?: () => Promise<boolean>;
  deleteCloudFile?: (cloudFileId: string) => Promise<boolean>;
  unsubscribeCurrentGroup?: (subscriptionId: number) => Promise<boolean>;
  enqueueFallbackGroup?: (subscriptionId: number, fallbackCandidateId: number) => Promise<boolean>;
  emitNotificationEvent?: (event: Omit<NotificationEvent, "id" | "createdAt">) => NotificationEvent;
  completedActions?: RemediationActionRecord["name"][];
}

function buildPlan(policy: RemediationPolicy): RemediationActionRecord[] {
  return [
    { name: "delete-local", status: "planned" },
    {
      name: "delete-cloud",
      status: policy.deleteCloudEnabled ? "planned" : "skipped",
      reason: policy.deleteCloudEnabled ? undefined : "cloud deletion disabled",
    },
    { name: "unsubscribe-current-group", status: "planned" },
    { name: "enqueue-fallback-group", status: "planned" },
  ];
}

function withRetries(operation: () => Promise<boolean>, retries: number): Promise<boolean> {
  return (async () => {
    for (let attempt = 1; attempt <= retries; attempt += 1) {
      const ok = await operation();
      if (ok) {
        return true;
      }
    }
    return false;
  })();
}

function resolveFallbackCandidate(context: RemediationTargetContext): {
  candidateId?: number;
  blockedReason?: string;
} {
  const candidates = context.fallbackCandidates ?? [];
  const attempts = context.fallbackAttemptCount ?? 0;

  if (attempts >= candidates.length) {
    return { blockedReason: "fallback chain exhausted" };
  }

  return { candidateId: candidates[attempts] };
}

function isCooldownActive(context: RemediationTargetContext, now: Date, cooldownMinutes: number): boolean {
  if (!context.lastFallbackAttemptAt || cooldownMinutes <= 0) {
    return false;
  }

  const lastAttempt = new Date(context.lastFallbackAttemptAt).getTime();
  const elapsedMs = now.getTime() - lastAttempt;
  return elapsedMs < cooldownMinutes * 60_000;
}

function executeLocalDelete(context: RemediationTargetContext): boolean {
  if (!context.localFilePath) {
    return true;
  }

  if (!existsSync(context.localFilePath)) {
    return true;
  }

  rmSync(context.localFilePath, { force: true });
  return true;
}

export async function runRemediationWorkflow(
  decision: SubtitleDecisionResult,
  policy: RemediationPolicy,
  context: RemediationTargetContext,
  dependencies: RemediationExecutionDependencies = {},
): Promise<RemediationWorkflowResult> {
  const actions = buildPlan(policy);
  const emit = dependencies.emitNotificationEvent ?? emitNotification;
  const now = dependencies.now ?? (() => new Date());
  const completedActionSet = new Set(dependencies.completedActions ?? []);

  if (decision.state !== "fail") {
    return {
      status: "aborted",
      actions,
      reason: `decision is ${decision.state}, remediation skipped`,
    };
  }

  emit({
    type: "subtitle_validation_fail",
    level: "warn",
    message: "Subtitle validation failed and remediation is about to run",
    context: {
      confidence: decision.confidence,
      reasons: decision.reasons,
      mode: policy.mode,
    },
  });

  if ((context.fallbackAttemptCount ?? 0) >= policy.maxFallbackAttempts) {
    const reason = "fallback limit reached";
    emit({ type: "subtitle_remediation_completed", level: "warn", message: reason, context: { status: "exhausted" } });
    return {
      status: "aborted",
      actions,
      reason,
    };
  }

  if (isCooldownActive(context, now(), policy.fallbackCooldownMinutes)) {
    const reason = "fallback cooldown active";
    emit({ type: "subtitle_remediation_completed", level: "info", message: reason, context: { status: "cooldown" } });
    return {
      status: "aborted",
      actions,
      reason,
    };
  }

  const fallbackSelection = resolveFallbackCandidate(context);
  if (!fallbackSelection.candidateId) {
    const reason = fallbackSelection.blockedReason ?? "no fallback candidate available";
    emit({ type: "subtitle_remediation_completed", level: "warn", message: reason, context: { status: "exhausted" } });
    return {
      status: "aborted",
      actions,
      reason,
    };
  }

  if (policy.mode === "dry-run") {
    return {
      status: "pending-review",
      actions,
      reason: "dry-run mode recorded remediation plan only",
      nextFallbackCandidateId: fallbackSelection.candidateId,
    };
  }

  if (policy.mode === "manual-confirm") {
    const approved = dependencies.manualApproval ? await dependencies.manualApproval() : false;
    if (!approved) {
      return {
        status: "aborted",
        actions,
        reason: "manual remediation approval rejected",
        nextFallbackCandidateId: fallbackSelection.candidateId,
      };
    }
  }

  const retryCount = Math.max(policy.actionMaxRetries ?? 2, 1);

  for (const action of actions) {
    if (action.status === "skipped") {
      continue;
    }

    if (completedActionSet.has(action.name)) {
      action.status = "skipped";
      action.reason = "already completed in previous attempt";
      continue;
    }

    let ok = false;
    if (action.name === "delete-local") {
      ok = await withRetries(async () => executeLocalDelete(context), retryCount);
    } else if (action.name === "delete-cloud") {
      if (!context.cloudFileId || !dependencies.deleteCloudFile) {
        action.status = "skipped";
        action.reason = "cloud file id or handler not available";
        continue;
      }
      ok = await withRetries(async () => dependencies.deleteCloudFile!(context.cloudFileId!), retryCount);
    } else if (action.name === "unsubscribe-current-group") {
      if (!context.subscriptionId || !dependencies.unsubscribeCurrentGroup) {
        action.status = "failed";
        action.reason = "subscription id or unsubscribe handler missing";
        emit({ type: "subtitle_remediation_completed", level: "error", message: "remediation failed", context: { failedAction: action.name } });
        return {
          status: "failed",
          actions,
          reason: `remediation action failed: ${action.name}`,
          nextFallbackCandidateId: fallbackSelection.candidateId,
        };
      }
      ok = await withRetries(async () => dependencies.unsubscribeCurrentGroup!(context.subscriptionId!), retryCount);
    } else {
      if (!context.subscriptionId || !dependencies.enqueueFallbackGroup) {
        action.status = "failed";
        action.reason = "fallback enqueue dependencies missing";
        emit({ type: "subtitle_remediation_completed", level: "error", message: "remediation failed", context: { failedAction: action.name } });
        return {
          status: "failed",
          actions,
          reason: `remediation action failed: ${action.name}`,
          nextFallbackCandidateId: fallbackSelection.candidateId,
        };
      }
      ok = await withRetries(
        async () => dependencies.enqueueFallbackGroup!(context.subscriptionId!, fallbackSelection.candidateId!),
        retryCount,
      );
    }

    if (!ok) {
      action.status = "failed";
      emit({ type: "subtitle_remediation_completed", level: "error", message: "remediation failed", context: { failedAction: action.name } });
      return {
        status: "failed",
        actions,
        reason: `remediation action failed: ${action.name}`,
        nextFallbackCandidateId: fallbackSelection.candidateId,
      };
    }

    action.status = "executed";
  }

  emit({ type: "subtitle_remediation_completed", level: "info", message: "remediation actions completed", context: { status: "action-complete" } });
  return {
    status: "action-complete",
    actions,
    reason: "remediation actions completed",
    nextFallbackCandidateId: fallbackSelection.candidateId,
  };
}
