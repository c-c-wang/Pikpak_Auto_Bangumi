import { describe, expect, test } from "bun:test";
import { resolveEffectiveRemediationMode } from "../../src/core/subtitle-validation/rollout.ts";
import type { SubtitleValidationConfig } from "../../src/core/config/schema.ts";

function buildPolicy(overrides: Partial<SubtitleValidationConfig> = {}): SubtitleValidationConfig {
  return {
    enabled: true,
    minConfidence: 0.8,
    acceptedLanguageTags: ["chi", "chs", "zh"],
    acceptedTitleKeywords: ["简体", "chs", "sc"],
    remediationMode: "full-auto",
    rolloutStage: "full-auto",
    rolloutPercentage: 100,
    rolloutSubscriptionIds: [],
    monitoringWindowHours: 24,
    autoRollbackEnabled: true,
    falsePositiveRollbackThreshold: 0.2,
    deleteCloudEnabled: false,
    maxFallbackAttempts: 3,
    fallbackCooldownMinutes: 30,
    ...overrides,
  };
}

describe("Subtitle rollout policy", () => {
  test("forces dry-run when outside rollout percentage", () => {
    const decision = resolveEffectiveRemediationMode(
      buildPolicy({ rolloutPercentage: 0 }),
      { taskId: 1, filePath: "/tmp/ep1.mkv", subscriptionId: 10 },
      { totalFailInWindow: 10, manualRejectedInWindow: 0, falsePositiveRate: 0 },
    );

    expect(decision.effectiveMode).toBe("dry-run");
    expect(decision.inRolloutScope).toBe(false);
  });

  test("uses manual-confirm in manual stage", () => {
    const decision = resolveEffectiveRemediationMode(
      buildPolicy({ rolloutStage: "manual-confirm", rolloutPercentage: 100 }),
      { taskId: 1, filePath: "/tmp/ep1.mkv", subscriptionId: 10 },
      { totalFailInWindow: 10, manualRejectedInWindow: 1, falsePositiveRate: 0.1 },
    );

    expect(decision.effectiveMode).toBe("manual-confirm");
    expect(decision.inRolloutScope).toBe(true);
  });

  test("auto-rolls back to manual-confirm on high false-positive rate", () => {
    const decision = resolveEffectiveRemediationMode(
      buildPolicy({
        rolloutStage: "full-auto",
        remediationMode: "full-auto",
        falsePositiveRollbackThreshold: 0.2,
      }),
      { taskId: 1, filePath: "/tmp/ep1.mkv", subscriptionId: 10 },
      { totalFailInWindow: 20, manualRejectedInWindow: 7, falsePositiveRate: 0.35 },
    );

    expect(decision.effectiveMode).toBe("manual-confirm");
    expect(decision.reason).toContain("auto-rollback");
  });

  test("supports full-auto when metrics are healthy", () => {
    const decision = resolveEffectiveRemediationMode(
      buildPolicy({ rolloutStage: "full-auto", remediationMode: "full-auto" }),
      { taskId: 1, filePath: "/tmp/ep1.mkv", subscriptionId: 10 },
      { totalFailInWindow: 20, manualRejectedInWindow: 1, falsePositiveRate: 0.05 },
    );

    expect(decision.effectiveMode).toBe("full-auto");
    expect(decision.inRolloutScope).toBe(true);
  });
});
