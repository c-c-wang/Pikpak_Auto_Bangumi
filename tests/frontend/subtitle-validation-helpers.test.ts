import { describe, expect, test } from "bun:test";
import {
  canIntervene,
  formatConfidence,
  toDecisionTagType,
  toStatusTagType,
} from "../../frontend/src/components/subtitle-validation-helpers";

describe("Subtitle validation UI helpers", () => {
  test("maps decision state to tag type", () => {
    expect(toDecisionTagType("pass")).toBe("success");
    expect(toDecisionTagType("fail")).toBe("error");
    expect(toDecisionTagType("uncertain")).toBe("warning");
  });

  test("maps remediation status to tag type", () => {
    expect(toStatusTagType("action-complete")).toBe("success");
    expect(toStatusTagType("failed")).toBe("error");
    expect(toStatusTagType("aborted")).toBe("warning");
    expect(toStatusTagType("pending-review")).toBe("info");
  });

  test("exposes intervention availability", () => {
    expect(canIntervene("pending-review")).toBe(true);
    expect(canIntervene("action-complete")).toBe(false);
  });

  test("formats confidence into percentage", () => {
    expect(formatConfidence(0.8234)).toBe("82%");
    expect(formatConfidence(1)).toBe("100%");
  });
});
