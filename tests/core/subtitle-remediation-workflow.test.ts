import { describe, expect, test } from "bun:test";
import { runRemediationWorkflow } from "../../src/core/subtitle-validation/remediation-workflow.ts";

const failDecision = {
  state: "fail" as const,
  confidence: 0,
  reasons: ["no chs"],
  evidence: [],
};

describe("Subtitle remediation workflow", () => {
  test("dry-run records plan without destructive mutation", async () => {
    const result = await runRemediationWorkflow(failDecision, {
      mode: "dry-run",
      deleteCloudEnabled: true,
    });

    expect(result.status).toBe("pending-review");
    expect(result.actions.every((action) => action.status === "planned" || action.status === "skipped")).toBe(true);
  });

  test("manual-confirm blocks when approval is rejected", async () => {
    const result = await runRemediationWorkflow(failDecision, {
      mode: "manual-confirm",
      deleteCloudEnabled: true,
    }, {
      manualApproval: async () => false,
    });

    expect(result.status).toBe("aborted");
    expect(result.reason).toContain("rejected");
  });

  test("full-auto executes actions in order", async () => {
    const calls: string[] = [];
    const result = await runRemediationWorkflow(failDecision, {
      mode: "full-auto",
      deleteCloudEnabled: false,
    }, {
      executeAction: async (actionName) => {
        calls.push(actionName);
        return true;
      },
    });

    expect(result.status).toBe("action-complete");
    expect(calls).toEqual([
      "delete-local",
      "unsubscribe-current-group",
      "enqueue-fallback-group",
    ]);
  });

  test("transitions to failed when an action fails", async () => {
    const result = await runRemediationWorkflow(failDecision, {
      mode: "full-auto",
      deleteCloudEnabled: true,
    }, {
      executeAction: async (actionName) => actionName !== "unsubscribe-current-group",
    });

    expect(result.status).toBe("failed");
    expect(result.reason).toContain("unsubscribe-current-group");
  });
});
