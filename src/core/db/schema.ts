import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";

// RSS Sources
export const rssSources = sqliteTable("rss_sources", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  url: text("url").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  pollIntervalMs: integer("poll_interval_ms").notNull().default(300000),
  bangumiSubjectId: integer("bangumi_subject_id"),
  mikanBangumiId: integer("mikan_bangumi_id"),
  lastSuccessAt: text("last_success_at"),
  lastErrorAt: text("last_error_at"),
  lastError: text("last_error"),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  createdAt: text("created_at").notNull().$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at").notNull().$defaultFn(() => new Date().toISOString()),
});

// RSS Items (processed entries)
export const rssItems = sqliteTable("rss_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sourceId: integer("source_id").notNull().references(() => rssSources.id, { onDelete: "cascade" }),
  guid: text("guid").notNull(),
  title: text("title").notNull(),
  link: text("link"),
  magnetUrl: text("magnet_url"),
  torrentUrl: text("torrent_url"),
  homepage: text("homepage"),
  processed: integer("processed", { mode: "boolean" }).notNull().default(false),
  replayStatus: text("replay_status", { enum: ["pending", "filtered", "submitted", "duplicate", "error"] }).notNull().default("pending"),
  decisionReason: text("decision_reason"),
  linkedTaskId: integer("linked_task_id").references(() => pikpakTasks.id),
  createdAt: text("created_at").notNull().$defaultFn(() => new Date().toISOString()),
});

// Filter Rules
export const filterRules = sqliteTable("filter_rules", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  pattern: text("pattern").notNull(),
  mode: text("mode", { enum: ["include", "exclude"] }).notNull(),
  sourceId: integer("source_id").references(() => rssSources.id, { onDelete: "cascade" }),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull().$defaultFn(() => new Date().toISOString()),
});

// PikPak Tasks
export const pikpakTasks = sqliteTable("pikpak_tasks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  rssItemId: integer("rss_item_id").references(() => rssItems.id),
  magnetUrl: text("magnet_url").notNull(),
  pikpakTaskId: text("pikpak_task_id"),
  pikpakFileId: text("pikpak_file_id"),
  cloudPath: text("cloud_path"),
  status: text("status", { enum: ["pending", "downloading", "complete", "error", "renamed"] }).notNull().default("pending"),
  originalName: text("original_name"),
  renamedName: text("renamed_name"),
  errorMessage: text("error_message"),
  createdAt: text("created_at").notNull().$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at").notNull().$defaultFn(() => new Date().toISOString()),
});

// Episode Delivery State
export const episodeDeliveryState = sqliteTable("episode_delivery_state", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  normalizedTitle: text("normalized_title").notNull(),
  seasonNumber: integer("season_number").notNull(),
  episodeNumber: integer("episode_number").notNull(),
  cloudPath: text("cloud_path").notNull(),
  videoStatus: text("video_status", { enum: ["delivered", "missing"] }).notNull().default("missing"),
  videoFileName: text("video_file_name"),
  videoFileId: text("video_file_id"),
  videoVerifiedAt: text("video_verified_at"),
  danmakuStatus: text("danmaku_status", { enum: ["pending", "fresh", "missing", "error"] }).notNull().default("pending"),
  danmakuUploadedAt: text("danmaku_uploaded_at"),
  danmakuCheckedAt: text("danmaku_checked_at"),
  xmlFileName: text("xml_file_name"),
  xmlFileId: text("xml_file_id"),
  createdAt: text("created_at").notNull().$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at").notNull().$defaultFn(() => new Date().toISOString()),
});

// Danmaku Cache
export const danmakuCache = sqliteTable("danmaku_cache", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  episodeId: integer("episode_id").notNull(),
  animeTitle: text("anime_title").notNull(),
  episodeTitle: text("episode_title"),
  pikpakFileId: text("pikpak_file_id"),
  xmlFileId: text("xml_file_id"),
  downloadedAt: text("downloaded_at").notNull().$defaultFn(() => new Date().toISOString()),
});

// Jimaku Subtitle Delivery Tasks
export const jimakuDeliveryTasks = sqliteTable("jimaku_delivery_tasks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  subtitleName: text("subtitle_name").notNull(),
  downloadUrl: text("download_url").notNull(),
  targetVideoPath: text("target_video_path").notNull(),
  sidecarPath: text("sidecar_path"),
  cloudParentId: text("cloud_parent_id"),
  cloudFileId: text("cloud_file_id"),
  deliveryMode: text("delivery_mode", { enum: ["local", "cloud", "both"] }).notNull(),
  status: text("status", { enum: ["pending", "delivered", "skipped", "error"] }).notNull().default("pending"),
  errorMessage: text("error_message"),
  createdAt: text("created_at").notNull().$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at").notNull().$defaultFn(() => new Date().toISOString()),
});

export const jimakuSubjectSyncState = sqliteTable("jimaku_subject_sync_state", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  subjectId: integer("subject_id").notNull().unique(),
  subjectTitle: text("subject_title").notNull(),
  seasonNumber: integer("season_number").notNull(),
  syncMode: text("sync_mode", { enum: ["read-only", "download", "delivery"] }).notNull(),
  runStatus: text("run_status", {
    enum: ["harvested", "downloaded", "delivered", "manual_confirmation", "timed_out", "failed", "skipped"],
  }).notNull(),
  entryId: integer("entry_id"),
  entryTitle: text("entry_title"),
  selectedSubtitleName: text("selected_subtitle_name"),
  outputPath: text("output_path"),
  requiresManualConfirmation: integer("requires_manual_confirmation", { mode: "boolean" }).notNull().default(false),
  errorMessage: text("error_message"),
  lastSyncedAt: text("last_synced_at").notNull().$defaultFn(() => new Date().toISOString()),
  createdAt: text("created_at").notNull().$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at").notNull().$defaultFn(() => new Date().toISOString()),
});

// Local Subtitle Validation Persistence
export const subtitleProbeResults = sqliteTable("subtitle_probe_results", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  taskId: integer("task_id").references(() => pikpakTasks.id),
  sourceTool: text("source_tool", { enum: ["ffprobe", "mediainfo"] }).notNull(),
  filePath: text("file_path").notNull(),
  success: integer("success", { mode: "boolean" }).notNull().default(false),
  evidenceJson: text("evidence_json").notNull(),
  rawOutput: text("raw_output").notNull().default(""),
  createdAt: text("created_at").notNull().$defaultFn(() => new Date().toISOString()),
});

export const subtitleDecisionRecords = sqliteTable("subtitle_decision_records", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  probeResultId: integer("probe_result_id").notNull().references(() => subtitleProbeResults.id, { onDelete: "cascade" }),
  decisionState: text("decision_state", { enum: ["pass", "fail", "uncertain"] }).notNull(),
  confidence: integer("confidence_basis_points").notNull().default(0),
  reasonsJson: text("reasons_json").notNull(),
  createdAt: text("created_at").notNull().$defaultFn(() => new Date().toISOString()),
});

export const subtitleRemediationAttempts = sqliteTable("subtitle_remediation_attempts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  decisionRecordId: integer("decision_record_id").notNull().references(() => subtitleDecisionRecords.id, { onDelete: "cascade" }),
  mode: text("mode", { enum: ["dry-run", "manual-confirm", "full-auto"] }).notNull(),
  status: text("status", {
    enum: ["pending-review", "action-running", "action-complete", "aborted", "failed"],
  }).notNull(),
  reason: text("reason").notNull().default(""),
  createdAt: text("created_at").notNull().$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at").notNull().$defaultFn(() => new Date().toISOString()),
});

export const subtitleRemediationActionLogs = sqliteTable("subtitle_remediation_action_logs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  attemptId: integer("attempt_id").notNull().references(() => subtitleRemediationAttempts.id, { onDelete: "cascade" }),
  actionName: text("action_name").notNull(),
  status: text("status", { enum: ["planned", "executed", "skipped", "failed"] }).notNull(),
  reason: text("reason"),
  createdAt: text("created_at").notNull().$defaultFn(() => new Date().toISOString()),
});

export const subtitleFallbackChains = sqliteTable("subtitle_fallback_chains", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  decisionRecordId: integer("decision_record_id").notNull().unique().references(() => subtitleDecisionRecords.id, { onDelete: "cascade" }),
  sourceId: integer("source_id").references(() => rssSources.id),
  fallbackCandidates: text("fallback_candidates").notNull().default("[]"), // JSON array
  attemptCount: integer("attempt_count").notNull().default(0),
  lastAttemptedAt: text("last_attempted_at"),
  exhaustedAt: text("exhausted_at"),
  createdAt: text("created_at").notNull().$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at").notNull().$defaultFn(() => new Date().toISOString()),
});
