import { eq, sql } from "drizzle-orm";
import { getDb } from "../db/connection.ts";
import { jimakuSubtitleCandidates } from "../db/schema.ts";
import { createLogger } from "../logger.ts";
import type { JimakuEpisodeMappingResult } from "./normalizer.ts";
import type { JimakuEntryPage, JimakuSubtitleItem } from "./scraper.ts";
import type { JimakuRolloutSubject } from "./runner.ts";

const logger = createLogger("jimaku-candidate-store");

export interface JimakuHarvestPersistResult {
  inserted: number;
  updated: number;
}

function ensureJimakuCandidateTables(): void {
  const db = getDb();
  db.run(sql`CREATE TABLE IF NOT EXISTS jimaku_subtitle_candidates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id INTEGER NOT NULL,
    subject_title TEXT NOT NULL,
    season_number INTEGER NOT NULL,
    entry_id INTEGER,
    entry_title TEXT,
    candidate_key TEXT NOT NULL UNIQUE,
    source_entry_id INTEGER,
    subtitle_name TEXT NOT NULL,
    download_url TEXT NOT NULL,
    source_size_bytes INTEGER,
    uploaded_at TEXT,
    match_status TEXT NOT NULL DEFAULT 'pending',
    match_confidence_basis_points INTEGER NOT NULL DEFAULT 0,
    matched_episode_number INTEGER,
    match_reason TEXT,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  db.run(sql`CREATE UNIQUE INDEX IF NOT EXISTS jimaku_subtitle_candidates_candidate_key_unique ON jimaku_subtitle_candidates(candidate_key)`);
  db.run(sql`CREATE INDEX IF NOT EXISTS jimaku_subtitle_candidates_subject_id_idx ON jimaku_subtitle_candidates(subject_id)`);
}

export function buildJimakuCandidateKey(
  subjectId: number,
  entryId: number,
  item: JimakuSubtitleItem,
): string {
  return [
    String(subjectId),
    String(entryId),
    item.name.trim(),
    String(item.sizeBytes),
    item.publishLabel.trim(),
  ].join("::");
}

export function recordJimakuHarvestedCandidates(
  subject: JimakuRolloutSubject,
  entry: JimakuEntryPage,
  items: JimakuSubtitleItem[],
  nowIso = new Date().toISOString(),
): JimakuHarvestPersistResult {
  ensureJimakuCandidateTables();
  const db = getDb();
  let inserted = 0;
  let updated = 0;

  for (const item of items) {
    const candidateKey = buildJimakuCandidateKey(subject.subjectId, entry.entryId, item);
    const existing = db
      .select()
      .from(jimakuSubtitleCandidates)
      .where(eq(jimakuSubtitleCandidates.candidateKey, candidateKey))
      .get();

    if (existing) {
      db
        .update(jimakuSubtitleCandidates)
        .set({
          subjectTitle: subject.titles[0] ?? entry.title,
          seasonNumber: subject.season,
          entryTitle: entry.title,
          subtitleName: item.name,
          downloadUrl: item.downloadUrl,
          sourceSizeBytes: item.sizeBytes,
          uploadedAt: item.publishLabel,
          lastSeenAt: nowIso,
          updatedAt: nowIso,
        })
        .where(eq(jimakuSubtitleCandidates.id, existing.id))
        .run();
      updated += 1;
      continue;
    }

    db.insert(jimakuSubtitleCandidates).values({
      subjectId: subject.subjectId,
      subjectTitle: subject.titles[0] ?? entry.title,
      seasonNumber: subject.season,
      entryId: entry.entryId,
      entryTitle: entry.title,
      candidateKey,
      sourceEntryId: entry.entryId,
      subtitleName: item.name,
      downloadUrl: item.downloadUrl,
      sourceSizeBytes: item.sizeBytes,
      uploadedAt: item.publishLabel,
      firstSeenAt: nowIso,
      lastSeenAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    }).run();
    inserted += 1;
  }

  logger.info("Jimaku harvested candidates recorded", {
    subjectId: subject.subjectId,
    entryId: entry.entryId,
    total: items.length,
    inserted,
    updated,
  });

  return { inserted, updated };
}

export function listJimakuHarvestedCandidates(subjectId?: number) {
  ensureJimakuCandidateTables();
  const db = getDb();
  const rows = db.select().from(jimakuSubtitleCandidates).all();
  return subjectId ? rows.filter((row) => row.subjectId === subjectId) : rows;
}

export function recordJimakuCandidateMatchResult(
  subject: JimakuRolloutSubject,
  entry: JimakuEntryPage,
  item: JimakuSubtitleItem,
  mapping: JimakuEpisodeMappingResult,
  matchThreshold: number,
  nowIso = new Date().toISOString(),
): void {
  ensureJimakuCandidateTables();
  const db = getDb();
  const candidateKey = buildJimakuCandidateKey(subject.subjectId, entry.entryId, item);
  const existing = db
    .select()
    .from(jimakuSubtitleCandidates)
    .where(eq(jimakuSubtitleCandidates.candidateKey, candidateKey))
    .get();

  if (!existing) {
    return;
  }

  const nextStatus = mapping.state === "matched" && !mapping.requiresManualConfirmation
    ? "matched"
    : mapping.confidence > 0 && mapping.confidence < matchThreshold
      ? "low_confidence"
      : "manual_review";

  db
    .update(jimakuSubtitleCandidates)
    .set({
      matchStatus: nextStatus,
      matchConfidence: Math.round(mapping.confidence * 10_000),
      matchedEpisodeNumber: mapping.target?.episode ?? null,
      matchReason: mapping.reason,
      updatedAt: nowIso,
    })
    .where(eq(jimakuSubtitleCandidates.id, existing.id))
    .run();
}