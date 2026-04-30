import { eq, sql } from "drizzle-orm";
import { existsSync, renameSync, rmSync, statSync } from "fs";
import { join, parse as parsePath } from "path";
import { getDb } from "../db/connection.ts";
import {
  jimakuSubtitleCandidates,
  jimakuSubtitleDecisionRecords,
  jimakuSubtitleLifecycleState,
} from "../db/schema.ts";
import { createLogger } from "../logger.ts";
import { buildJimakuCandidateKey } from "./candidate-store.ts";
import type { JimakuEntryPage, JimakuSubtitleItem } from "./scraper.ts";
import type { JimakuRolloutSubject } from "./runner.ts";

const logger = createLogger("jimaku-lifecycle");

export type JimakuLanguageTag = "chinese" | "english" | "japanese" | "mixed" | "unknown";
export type JimakuDeletePolicy = "observe-only" | "delete-rejected";
export type JimakuDecisionState = "keep" | "delete";

export interface JimakuLanguageClassification {
  languageTag: JimakuLanguageTag;
  evidence: string[];
}

export interface JimakuLifecycleProcessingResult {
  candidateId: number | null;
  languageTag: JimakuLanguageTag;
  decisionState: JimakuDecisionState;
  deleted: boolean;
  deleteReason: string | null;
  finalFilePath: string | null;
}

export interface JimakuCandidateLifecycleSnapshot {
  candidateId: number;
  currentStatus: "discovered" | "downloaded" | "language_checked" | "deleted" | "renamed";
  localFilePath: string | null;
  finalFilePath: string | null;
  lastActionReason: string | null;
}

function ensureLifecycleTables(): void {
  const db = getDb();
  db.run(sql`CREATE TABLE IF NOT EXISTS jimaku_subtitle_decision_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    candidate_id INTEGER NOT NULL,
    decision_state TEXT NOT NULL DEFAULT 'pending',
    language_tag TEXT NOT NULL DEFAULT 'unknown',
    language_evidence_json TEXT NOT NULL DEFAULT '[]',
    delete_reason TEXT,
    decided_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (candidate_id) REFERENCES jimaku_subtitle_candidates(id) ON DELETE CASCADE
  )`);
  db.run(sql`CREATE TABLE IF NOT EXISTS jimaku_subtitle_lifecycle_state (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    candidate_id INTEGER NOT NULL UNIQUE,
    current_status TEXT NOT NULL DEFAULT 'discovered',
    local_file_path TEXT,
    local_file_size_bytes INTEGER,
    final_file_name TEXT,
    final_file_path TEXT,
    last_action_name TEXT NOT NULL DEFAULT 'discover',
    last_action_reason TEXT,
    downloaded_at TEXT,
    language_checked_at TEXT,
    deleted_at TEXT,
    renamed_at TEXT,
    last_action_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (candidate_id) REFERENCES jimaku_subtitle_candidates(id) ON DELETE CASCADE
  )`);
}

function classifySubtitleLanguage(item: JimakuSubtitleItem): JimakuLanguageClassification {
  const hints = item.languageHints.map((hint) => hint.toLowerCase());
  const name = item.name.toLowerCase();
  const evidence = new Set<string>();
  let hasChinese = false;
  let hasEnglish = false;
  let hasJapanese = false;

  for (const hint of hints) {
    if (hint.includes("chs") || hint.includes("cht") || hint.includes("chi") || hint.includes("zh")) {
      hasChinese = true;
      evidence.add(`hint:${hint}`);
    }
    if (hint.includes("eng") || hint === "en") {
      hasEnglish = true;
      evidence.add(`hint:${hint}`);
    }
    if (hint.includes("jpn") || hint.includes("ja")) {
      hasJapanese = true;
      evidence.add(`hint:${hint}`);
    }
  }

  if (name.includes("简") || name.includes("繁") || name.includes("中文") || name.includes("中英")) {
    hasChinese = true;
    evidence.add("name:zh-keyword");
  }
  if (name.includes("english") || name.includes("eng") || name.includes("英文")) {
    hasEnglish = true;
    evidence.add("name:en-keyword");
  }
  if (name.includes("日本") || name.includes("日语") || name.includes("japanese") || name.includes("jpn")) {
    hasJapanese = true;
    evidence.add("name:jp-keyword");
  }

  const matches = Number(hasChinese) + Number(hasEnglish) + Number(hasJapanese);
  if (matches >= 2) {
    return { languageTag: "mixed", evidence: Array.from(evidence) };
  }
  if (hasChinese) {
    return { languageTag: "chinese", evidence: Array.from(evidence) };
  }
  if (hasEnglish) {
    return { languageTag: "english", evidence: Array.from(evidence) };
  }
  if (hasJapanese) {
    return { languageTag: "japanese", evidence: Array.from(evidence) };
  }

  return { languageTag: "unknown", evidence: Array.from(evidence) };
}

function resolveDecision(
  classification: JimakuLanguageClassification,
  whitelist: JimakuLanguageTag[],
): JimakuDecisionState {
  if (classification.languageTag === "mixed") {
    return whitelist.includes("chinese") ? "keep" : "delete";
  }
  return whitelist.includes(classification.languageTag) ? "keep" : "delete";
}

function getCandidateByKey(subject: JimakuRolloutSubject, entry: JimakuEntryPage, item: JimakuSubtitleItem) {
  const db = getDb();
  const candidateKey = buildJimakuCandidateKey(subject.subjectId, entry.entryId, item);
  return db
    .select()
    .from(jimakuSubtitleCandidates)
    .where(eq(jimakuSubtitleCandidates.candidateKey, candidateKey))
    .get();
}

export function getJimakuCandidateLifecycleSnapshot(
  subject: JimakuRolloutSubject,
  entry: JimakuEntryPage,
  item: JimakuSubtitleItem,
): JimakuCandidateLifecycleSnapshot | null {
  ensureLifecycleTables();
  const candidate = getCandidateByKey(subject, entry, item);
  if (!candidate) {
    return null;
  }

  const lifecycle = getDb()
    .select()
    .from(jimakuSubtitleLifecycleState)
    .where(eq(jimakuSubtitleLifecycleState.candidateId, candidate.id))
    .get();
  if (!lifecycle) {
    return null;
  }

  return {
    candidateId: candidate.id,
    currentStatus: lifecycle.currentStatus,
    localFilePath: lifecycle.localFilePath,
    finalFilePath: lifecycle.finalFilePath,
    lastActionReason: lifecycle.lastActionReason,
  };
}

function upsertLifecycle(
  candidateId: number,
  patch: Partial<typeof jimakuSubtitleLifecycleState.$inferInsert>,
  nowIso: string,
) {
  const db = getDb();
  const existing = db
    .select()
    .from(jimakuSubtitleLifecycleState)
    .where(eq(jimakuSubtitleLifecycleState.candidateId, candidateId))
    .get();

  if (existing) {
    db
      .update(jimakuSubtitleLifecycleState)
      .set({ ...patch, updatedAt: nowIso })
      .where(eq(jimakuSubtitleLifecycleState.id, existing.id))
      .run();
    return;
  }

  db.insert(jimakuSubtitleLifecycleState).values({
    candidateId,
    currentStatus: "discovered",
    createdAt: nowIso,
    updatedAt: nowIso,
    ...patch,
  }).run();
}

export function processDownloadedCandidateLifecycle(
  subject: JimakuRolloutSubject,
  entry: JimakuEntryPage,
  item: JimakuSubtitleItem,
  options: {
    localFilePath?: string | null;
    languageWhitelist: JimakuLanguageTag[];
    deletePolicy: JimakuDeletePolicy;
    renameRetained?: boolean;
    nowIso?: string;
  },
): JimakuLifecycleProcessingResult {
  ensureLifecycleTables();
  const db = getDb();
  const nowIso = options.nowIso ?? new Date().toISOString();
  const candidate = getCandidateByKey(subject, entry, item);
  if (!candidate) {
    return {
      candidateId: null,
      languageTag: "unknown",
      decisionState: "keep",
      deleted: false,
      deleteReason: "candidate missing",
      finalFilePath: null,
    };
  }

  const localFilePath = options.localFilePath ?? null;
  const fileSizeBytes = localFilePath && existsSync(localFilePath)
    ? statSync(localFilePath).size
    : null;

  upsertLifecycle(candidate.id, {
    currentStatus: "downloaded",
    localFilePath,
    localFileSizeBytes: fileSizeBytes,
    downloadedAt: nowIso,
    lastActionName: "download",
    lastActionReason: "subtitle downloaded",
    lastActionAt: nowIso,
  }, nowIso);

  const classification = classifySubtitleLanguage(item);
  const decisionState = resolveDecision(classification, options.languageWhitelist);
  const deleteReason = decisionState === "delete"
    ? `language ${classification.languageTag} not in whitelist`
    : null;

  db.insert(jimakuSubtitleDecisionRecords).values({
    candidateId: candidate.id,
    decisionState,
    languageTag: classification.languageTag,
    languageEvidenceJson: JSON.stringify(classification.evidence),
    deleteReason,
    decidedAt: nowIso,
    createdAt: nowIso,
    updatedAt: nowIso,
  }).run();

  upsertLifecycle(candidate.id, {
    currentStatus: "language_checked",
    lastActionName: "classify",
    lastActionReason: `classified as ${classification.languageTag}`,
    languageCheckedAt: nowIso,
    lastActionAt: nowIso,
  }, nowIso);

  if (decisionState === "delete" && options.deletePolicy === "delete-rejected") {
    let deleted = false;
    let deleteActionReason = deleteReason;

    if (!localFilePath) {
      deleteActionReason = "skip delete: no local subtitle file path";
    } else if (!existsSync(localFilePath)) {
      deleteActionReason = "skip delete: subtitle file already deleted or missing";
    } else {
      rmSync(localFilePath, { force: true });
      deleted = true;
      deleteActionReason = "deleted rejected subtitle by language policy";
    }

    upsertLifecycle(candidate.id, {
      currentStatus: "deleted",
      lastActionName: deleted ? "delete" : "skip",
      lastActionReason: deleteActionReason,
      deletedAt: nowIso,
      lastActionAt: nowIso,
    }, nowIso);

    logger.info("Jimaku subtitle delete policy applied", {
      candidateId: candidate.id,
      localFilePath,
      deleted,
      reason: deleteActionReason,
    });

    return {
      candidateId: candidate.id,
      languageTag: classification.languageTag,
      decisionState,
      deleted,
      deleteReason: deleteActionReason,
      finalFilePath: null,
    };
  }

  if (decisionState === "keep" && options.renameRetained !== false && localFilePath && existsSync(localFilePath)) {
    const parsed = parsePath(localFilePath);
    const normalizedTitle = sanitizeBaseName(subject.titles[0] ?? `subject-${subject.subjectId}`);
    const episode = item.episode ?? 1;
    const season = item.season ?? subject.season;
    const standardName = `${normalizedTitle} S${padEpisode(season)}E${padEpisode(episode)}.${toLanguageSuffix(classification.languageTag)}${parsed.ext}`;
    const finalFilePath = join(parsed.dir, standardName);

    if (finalFilePath !== localFilePath) {
      renameSync(localFilePath, finalFilePath);
      upsertLifecycle(candidate.id, {
        currentStatus: "renamed",
        finalFileName: standardName,
        finalFilePath,
        lastActionName: "rename",
        lastActionReason: "renamed retained subtitle to standard format",
        renamedAt: nowIso,
        lastActionAt: nowIso,
      }, nowIso);

      return {
        candidateId: candidate.id,
        languageTag: classification.languageTag,
        decisionState,
        deleted: false,
        deleteReason,
        finalFilePath,
      };
    }
  }

  return {
    candidateId: candidate.id,
    languageTag: classification.languageTag,
    decisionState,
    deleted: false,
    deleteReason,
    finalFilePath: null,
  };
}

export function listJimakuLifecycleStates() {
  ensureLifecycleTables();
  return getDb().select().from(jimakuSubtitleLifecycleState).all();
}

export function listJimakuDecisionRecords() {
  ensureLifecycleTables();
  return getDb().select().from(jimakuSubtitleDecisionRecords).all();
}

function sanitizeBaseName(value: string): string {
  return value.replace(/[<>:"/\\|?*]+/g, "_").replace(/\s+/g, " ").trim();
}

function toLanguageSuffix(languageTag: JimakuLanguageTag): string {
  if (languageTag === "chinese") {
    return "chs";
  }
  if (languageTag === "english") {
    return "eng";
  }
  if (languageTag === "japanese") {
    return "jpn";
  }
  if (languageTag === "mixed") {
    return "multi";
  }
  return "unknown";
}

function padEpisode(value: number): string {
  return String(value).padStart(2, "0");
}