import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { getDb } from "../db/connection.ts";
import {
  subtitleDecisionRecords,
  subtitleProbeResults,
  subtitleRemediationActionLogs,
  subtitleRemediationAttempts,
} from "../db/schema.ts";
import type { SubtitleDecisionResult, SubtitleEvidence } from "./decision-engine.ts";
import type { SubtitleProbeResult } from "./probe-adapter.ts";
import type { RemediationActionRecord, RemediationMode, RemediationWorkflowStatus } from "./remediation-workflow.ts";

function toBasisPoints(value: number): number {
  return Math.max(Math.min(Math.round(value * 10000), 10000), 0);
}

function fromBasisPoints(value: number): number {
  return Number((value / 10000).toFixed(4));
}

export function recordSubtitleProbeResult(params: {
  taskId?: number | null;
  filePath: string;
  result: SubtitleProbeResult;
}): number {
  const db = getDb();
  const inserted = db.insert(subtitleProbeResults).values({
    taskId: params.taskId ?? null,
    sourceTool: params.result.tool,
    filePath: params.filePath,
    success: params.result.success,
    evidenceJson: JSON.stringify(params.result.tracks),
    rawOutput: params.result.rawOutput,
  }).returning({ id: subtitleProbeResults.id }).get();

  return inserted.id;
}

export function recordSubtitleDecision(params: {
  probeResultId: number;
  decision: SubtitleDecisionResult;
}): number {
  const db = getDb();
  const inserted = db.insert(subtitleDecisionRecords).values({
    probeResultId: params.probeResultId,
    decisionState: params.decision.state,
    confidence: toBasisPoints(params.decision.confidence),
    reasonsJson: JSON.stringify(params.decision.reasons),
  }).returning({ id: subtitleDecisionRecords.id }).get();

  return inserted.id;
}

export function recordRemediationAttempt(params: {
  decisionRecordId: number;
  mode: RemediationMode;
  status: RemediationWorkflowStatus;
  reason: string;
}): number {
  const db = getDb();
  const inserted = db.insert(subtitleRemediationAttempts).values({
    decisionRecordId: params.decisionRecordId,
    mode: params.mode,
    status: params.status,
    reason: params.reason,
  }).returning({ id: subtitleRemediationAttempts.id }).get();

  return inserted.id;
}

export function recordRemediationActionLogs(attemptId: number, actions: RemediationActionRecord[]): void {
  const db = getDb();
  if (actions.length === 0) {
    return;
  }

  db.insert(subtitleRemediationActionLogs).values(
    actions.map((action) => ({
      attemptId,
      actionName: action.name,
      status: action.status,
      reason: action.reason ?? null,
    })),
  ).run();
}

export function listSubtitleDecisionHistory(): Array<{
  decisionRecordId: number;
  probeResultId: number;
  filePath: string;
  sourceTool: string;
  state: "pass" | "fail" | "uncertain";
  confidence: number;
  reasons: string[];
  evidence: SubtitleEvidence[];
  createdAt: string;
}> {
  const db = getDb();
  const rows = db
    .select()
    .from(subtitleDecisionRecords)
    .orderBy(desc(subtitleDecisionRecords.createdAt))
    .all();

  return rows.map((decision) => {
    const probe = db.select().from(subtitleProbeResults).where(eq(subtitleProbeResults.id, decision.probeResultId)).get();
    return {
      decisionRecordId: decision.id,
      probeResultId: decision.probeResultId,
      filePath: probe?.filePath ?? "",
      sourceTool: probe?.sourceTool ?? "ffprobe",
      state: decision.decisionState,
      confidence: fromBasisPoints(decision.confidence),
      reasons: JSON.parse(decision.reasonsJson) as string[],
      evidence: JSON.parse(probe?.evidenceJson ?? "[]") as SubtitleEvidence[],
      createdAt: decision.createdAt,
    };
  });
}

export function listRemediationAuditTrail(): Array<{
  attemptId: number;
  decisionRecordId: number;
  mode: RemediationMode;
  status: RemediationWorkflowStatus;
  reason: string;
  createdAt: string;
  updatedAt: string;
  actor: "system" | "operator";
  actions: RemediationActionRecord[];
}> {
  const db = getDb();
  const attempts = db.select().from(subtitleRemediationAttempts).orderBy(desc(subtitleRemediationAttempts.createdAt)).all();
  return attempts.map((attempt) => {
    const actions = db.select().from(subtitleRemediationActionLogs).where(eq(subtitleRemediationActionLogs.attemptId, attempt.id)).all();
    return {
      attemptId: attempt.id,
      decisionRecordId: attempt.decisionRecordId,
      mode: attempt.mode,
      status: attempt.status,
      reason: attempt.reason,
      createdAt: attempt.createdAt,
      updatedAt: attempt.updatedAt,
      actor: attempt.reason.startsWith("manual") ? "operator" : "system",
      actions: actions.map((action) => ({
        name: action.actionName as RemediationActionRecord["name"],
        status: action.status,
        reason: action.reason ?? undefined,
      })),
    };
  });
}

export function applyManualIntervention(
  attemptId: number,
  action: "approve" | "reject",
): {
  attemptId: number;
  status: RemediationWorkflowStatus;
  reason: string;
} {
  const db = getDb();
  const now = new Date().toISOString();
  const status: RemediationWorkflowStatus = action === "approve" ? "pending-review" : "aborted";
  const reason = action === "approve"
    ? "manual remediation approved, waiting next pipeline run"
    : "manual remediation rejected";

  db
    .update(subtitleRemediationAttempts)
    .set({
      status,
      reason,
      updatedAt: now,
    })
    .where(eq(subtitleRemediationAttempts.id, attemptId))
    .run();

  return {
    attemptId,
    status,
    reason,
  };
}

export function getRolloutMonitoringSnapshot(windowHours: number): {
  windowHours: number;
  from: string;
  to: string;
  decisions: {
    pass: number;
    fail: number;
    uncertain: number;
  };
  attempts: {
    pendingReview: number;
    completed: number;
    failed: number;
    aborted: number;
  };
  manualRejectedInWindow: number;
  falsePositiveRate: number;
} {
  const db = getDb();
  const to = new Date();
  const from = new Date(to.getTime() - windowHours * 3600_000);
  const fromIso = from.toISOString();

  const decisions = db
    .select()
    .from(subtitleDecisionRecords)
    .where(gte(subtitleDecisionRecords.createdAt, fromIso))
    .all();

  const decisionCounts = {
    pass: decisions.filter((d) => d.decisionState === "pass").length,
    fail: decisions.filter((d) => d.decisionState === "fail").length,
    uncertain: decisions.filter((d) => d.decisionState === "uncertain").length,
  };

  const attempts = db
    .select()
    .from(subtitleRemediationAttempts)
    .where(gte(subtitleRemediationAttempts.createdAt, fromIso))
    .all();

  const attemptsByStatus = {
    pendingReview: attempts.filter((a) => a.status === "pending-review").length,
    completed: attempts.filter((a) => a.status === "action-complete").length,
    failed: attempts.filter((a) => a.status === "failed").length,
    aborted: attempts.filter((a) => a.status === "aborted").length,
  };

  const manualRejectedInWindow = attempts.filter((a) => a.reason.includes("manual remediation rejected")).length;
  const falsePositiveRate = decisionCounts.fail === 0
    ? 0
    : Number((manualRejectedInWindow / decisionCounts.fail).toFixed(4));

  return {
    windowHours,
    from: fromIso,
    to: to.toISOString(),
    decisions: decisionCounts,
    attempts: attemptsByStatus,
    manualRejectedInWindow,
    falsePositiveRate,
  };
}

export function listSubtitleDecisionHistoryByIds(decisionRecordIds: number[]): ReturnType<typeof listSubtitleDecisionHistory> {
  if (decisionRecordIds.length === 0) {
    return [];
  }

  const db = getDb();
  const rows = db
    .select()
    .from(subtitleDecisionRecords)
    .where(inArray(subtitleDecisionRecords.id, decisionRecordIds))
    .all();

  return rows.map((decision) => {
    const probe = db.select().from(subtitleProbeResults).where(eq(subtitleProbeResults.id, decision.probeResultId)).get();
    return {
      decisionRecordId: decision.id,
      probeResultId: decision.probeResultId,
      filePath: probe?.filePath ?? "",
      sourceTool: probe?.sourceTool ?? "ffprobe",
      state: decision.decisionState,
      confidence: fromBasisPoints(decision.confidence),
      reasons: JSON.parse(decision.reasonsJson) as string[],
      evidence: JSON.parse(probe?.evidenceJson ?? "[]") as SubtitleEvidence[],
      createdAt: decision.createdAt,
    };
  });
}
