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
}

export interface RemediationPolicy {
  mode: RemediationMode;
  deleteCloudEnabled: boolean;
}

export interface RemediationExecutionDependencies {
  executeAction?: (actionName: RemediationActionRecord["name"]) => Promise<boolean>;
  manualApproval?: () => Promise<boolean>;
}

function buildPlan(policy: RemediationPolicy): RemediationActionRecord[] {
  const actions: RemediationActionRecord[] = [
    { name: "delete-local", status: "planned" },
    {
      name: "delete-cloud",
      status: policy.deleteCloudEnabled ? "planned" : "skipped",
      reason: policy.deleteCloudEnabled ? undefined : "cloud deletion disabled",
    },
    { name: "unsubscribe-current-group", status: "planned" },
    { name: "enqueue-fallback-group", status: "planned" },
  ];
  return actions;
}

export async function runRemediationWorkflow(
  decision: SubtitleDecisionResult,
  policy: RemediationPolicy,
  dependencies: RemediationExecutionDependencies = {},
): Promise<RemediationWorkflowResult> {
  const actions = buildPlan(policy);

  if (decision.state !== "fail") {
    return {
      status: "aborted",
      actions,
      reason: `decision is ${decision.state}, remediation skipped`,
    };
  }

  if (policy.mode === "dry-run") {
    return {
      status: "pending-review",
      actions,
      reason: "dry-run mode recorded remediation plan only",
    };
  }

  if (policy.mode === "manual-confirm") {
    const approved = dependencies.manualApproval ? await dependencies.manualApproval() : false;
    if (!approved) {
      return {
        status: "aborted",
        actions,
        reason: "manual remediation approval rejected",
      };
    }
  }

  const executeAction = dependencies.executeAction ?? (async () => true);
  for (const action of actions) {
    if (action.status === "skipped") {
      continue;
    }

    const ok = await executeAction(action.name);
    if (!ok) {
      action.status = "failed";
      return {
        status: "failed",
        actions,
        reason: `remediation action failed: ${action.name}`,
      };
    }

    action.status = "executed";
  }

  return {
    status: "action-complete",
    actions,
    reason: "remediation actions completed",
  };
}
