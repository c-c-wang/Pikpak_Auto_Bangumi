import { eq } from "drizzle-orm";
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
  actions: RemediationActionRecord[];
}> {
  const db = getDb();
  const attempts = db.select().from(subtitleRemediationAttempts).all();
  return attempts.map((attempt) => {
    const actions = db.select().from(subtitleRemediationActionLogs).where(eq(subtitleRemediationActionLogs.attemptId, attempt.id)).all();
    return {
      attemptId: attempt.id,
      decisionRecordId: attempt.decisionRecordId,
      mode: attempt.mode,
      status: attempt.status,
      reason: attempt.reason,
      actions: actions.map((action) => ({
        name: action.actionName as RemediationActionRecord["name"],
        status: action.status,
        reason: action.reason ?? undefined,
      })),
    };
  });
}
