export type DecisionState = "pass" | "fail" | "uncertain";
export type RemediationStatus = "pending-review" | "action-running" | "action-complete" | "aborted" | "failed";

export function toDecisionTagType(state: DecisionState): "success" | "error" | "warning" {
  if (state === "pass") {
    return "success";
  }
  if (state === "fail") {
    return "error";
  }
  return "warning";
}

export function toStatusTagType(status: RemediationStatus): "success" | "error" | "warning" | "info" {
  if (status === "action-complete") {
    return "success";
  }
  if (status === "failed") {
    return "error";
  }
  if (status === "aborted") {
    return "warning";
  }
  return "info";
}

export function canIntervene(status: RemediationStatus): boolean {
  return status === "pending-review";
}

export function formatConfidence(value: number): string {
  return `${Math.round(value * 100)}%`;
}
