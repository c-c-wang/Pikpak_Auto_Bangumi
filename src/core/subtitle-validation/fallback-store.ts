import { eq } from "drizzle-orm";
import { getDb } from "../db/connection.ts";
import { subtitleFallbackChains } from "../db/schema.ts";
import { createLogger } from "../logger.ts";

const logger = createLogger("fallback-store");

export interface FallbackChainRecord {
  id: number;
  decisionRecordId: number;
  sourceId: number | null;
  fallbackCandidates: number[];
  attemptCount: number;
  lastAttemptedAt: string | null;
  exhaustedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export function recordFallbackChain(
  decisionRecordId: number,
  sourceId: number | null,
  fallbackCandidates: number[],
): FallbackChainRecord {
  const db = getDb();
  const now = new Date().toISOString();
  const result = db
    .insert(subtitleFallbackChains)
    .values({
      decisionRecordId,
      sourceId,
      fallbackCandidates: JSON.stringify(fallbackCandidates),
      attemptCount: 0,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get() as any;

  return {
    ...result,
    fallbackCandidates: JSON.parse(result.fallbackCandidates),
  };
}

export function getFallbackChain(decisionRecordId: number): FallbackChainRecord | null {
  const db = getDb();
  const row = db
    .select()
    .from(subtitleFallbackChains)
    .where(eq(subtitleFallbackChains.decisionRecordId, decisionRecordId))
    .get();

  if (!row) return null;

  return {
    ...row,
    fallbackCandidates: JSON.parse(row.fallbackCandidates),
  } as FallbackChainRecord;
}

export function recordFallbackAttempt(
  decisionRecordId: number,
  attemptCount: number,
  exhausted: boolean = false,
): FallbackChainRecord {
  const db = getDb();
  const now = new Date().toISOString();
  const update: Record<string, unknown> = {
    attemptCount,
    lastAttemptedAt: now,
    updatedAt: now,
  };

  if (exhausted) {
    update.exhaustedAt = now;
  }

  return db
    .update(subtitleFallbackChains)
    .set(update)
    .where(eq(subtitleFallbackChains.decisionRecordId, decisionRecordId))
    .returning()
    .get() as FallbackChainRecord;
}
