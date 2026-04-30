import { z } from "zod";

export const PikPakConfigSchema = z.object({
  username: z.string().default(""),
  password: z.string().default(""),
  cloudBasePath: z.string().default("/Anime"),
  preferWebMode: z.boolean().default(true),
  refreshToken: z.string().default(""),
  deviceId: z.string().default(""),
  tokenCachePath: z.string().default("data/pikpak_token.json"),
});

const PIKPAK_DEFAULTS: z.input<typeof PikPakConfigSchema> = {};

export const RssConfigSchema = z.object({
  defaultPollIntervalMs: z.number().int().positive().default(300000),
  requestTimeoutMs: z.number().int().positive().default(30000),
  maxConsecutiveFailures: z.number().int().positive().default(10),
});

const RSS_DEFAULTS: z.input<typeof RssConfigSchema> = {};

export const RenameConfigSchema = z.object({
  enabled: z.boolean().default(true),
  method: z.enum(["pn", "advance", "none"]).default("advance"),
  template: z.string().default("{title} S{season}E{episode}.{ext}"),
  folderPattern: z.string().default("{title} ({year})/Season {season}"),
  maxRetries: z.number().int().min(0).default(3),
  retryBaseDelayMs: z.number().int().min(0).default(1000),
});

const RENAME_DEFAULTS: z.input<typeof RenameConfigSchema> = {};

export const TmdbConfigSchema = z.object({
  apiKey: z.string().default(""),
  language: z.enum(["zh-CN", "zh-TW", "en-US", "ja-JP"]).default("zh-CN"),
});

const TMDB_DEFAULTS: z.input<typeof TmdbConfigSchema> = {};

export const BangumiConfigSchema = z.object({
  token: z.string().default(""),
});

const BANGUMI_DEFAULTS: z.input<typeof BangumiConfigSchema> = {};

export const DandanplayConfigSchema = z.object({
  enabled: z.boolean().default(false),
  appId: z.string().default(""),
  appSecret: z.string().default(""),
  chConvert: z.number().int().min(0).max(2).default(1),
  refreshIntervalDays: z.number().int().min(1).default(7),
});

const DANDANPLAY_DEFAULTS: z.input<typeof DandanplayConfigSchema> = {};

export const SubtitleValidationConfigSchema = z.object({
  enabled: z.boolean().default(false),
  minConfidence: z.number().min(0).max(1).default(0.8),
  acceptedLanguageTags: z.array(z.string().min(1)).min(1).default(["chi", "chs", "zh"]),
  acceptedTitleKeywords: z.array(z.string().min(1)).min(1).default(["简体", "chs", "sc"]),
  remediationMode: z.enum(["dry-run", "manual-confirm", "full-auto"]).default("dry-run"),
  rolloutStage: z.enum(["observe-only", "manual-confirm", "full-auto"]).default("observe-only"),
  rolloutPercentage: z.number().int().min(0).max(100).default(0),
  rolloutSubscriptionIds: z.array(z.number().int().positive()).default([]),
  monitoringWindowHours: z.number().int().min(1).max(168).default(24),
  autoRollbackEnabled: z.boolean().default(true),
  falsePositiveRollbackThreshold: z.number().min(0).max(1).default(0.2),
  deleteCloudEnabled: z.boolean().default(false),
  maxFallbackAttempts: z.number().int().min(1).max(10).default(3),
  fallbackCooldownMinutes: z.number().int().min(0).max(1440).default(30),
});

const SUBTITLE_VALIDATION_DEFAULTS: z.input<typeof SubtitleValidationConfigSchema> = {};

export const JimakuNameDisplaySchema = z.enum(["japanese", "english", "romaji"]);
export const JimakuSortFieldSchema = z.enum(["name", "size", "date"]);
export const JimakuSortOrderSchema = z.enum(["asc", "desc"]);
export const JimakuUiLanguageSchema = z.enum(["en", "ja", "zh-CN"]);
export const JimakuExtensionSchema = z.enum(["ass", "srt", "ssa", "sub", "sup", "idx", "zip", "7z"]);

export const JimakuConfigSchema = z.object({
  enabled: z.boolean().default(false),
  bulkHarvestEnabled: z.boolean().default(true),
  preferredNameDisplay: JimakuNameDisplaySchema.default("japanese"),
  defaultTableSort: JimakuSortFieldSchema.default("date"),
  defaultTableSortOrder: JimakuSortOrderSchema.default("asc"),
  uiLanguage: JimakuUiLanguageSchema.default("en"),
  allowedExtensions: z.array(JimakuExtensionSchema).min(1).default(["ass", "srt"]),
  matchThreshold: z.number().min(0).max(1).default(0.6),
  languageWhitelist: z.array(z.enum(["chinese", "english", "japanese"]))
    .min(1)
    .default(["chinese"]),
  deletePolicy: z.enum(["observe-only", "delete-rejected"]).default("observe-only"),
  skipDownloadedCandidates: z.boolean().default(true),
  skipDeletedCandidates: z.boolean().default(true),
  skipRenamedCandidates: z.boolean().default(true),
  requestTimeoutMs: z.number().int().min(1000).max(120000).default(15000),
  rateLimitPerMinute: z.number().int().min(1).max(60).default(20),
  maxRetries: z.number().int().min(0).max(8).default(3),
  maxPages: z.number().int().min(1).max(20).default(5),
  maxSubjectsPerRun: z.number().int().min(1).max(50).default(10),
  subjectIntervalSeconds: z.number().int().min(1).max(300).default(30),
  subjectTimeoutSeconds: z.number().int().min(1).max(300).default(30),
});

const JIMAKU_DEFAULTS: z.input<typeof JimakuConfigSchema> = {};

export const GeneralConfigSchema = z.object({
  mode: z.enum(["server", "cli"]).default("server"),
  port: z.number().int().min(1).max(65535).default(7810),
  dbPath: z.string().default("data/pikpak-bangumi.db"),
  localLibraryRoots: z.array(z.string().min(1)).default([]),
  logLevel: z.enum(["DEBUG", "INFO", "WARN", "ERROR"]).default("INFO"),
  jwtSecret: z.string().default(""),
});

const GENERAL_DEFAULTS: z.input<typeof GeneralConfigSchema> = {};

export const AppConfigSchema = z
  .object({
    general: GeneralConfigSchema.optional(),
    pikpak: PikPakConfigSchema.optional(),
    rss: RssConfigSchema.optional(),
    rename: RenameConfigSchema.optional(),
    subtitleValidation: SubtitleValidationConfigSchema.optional(),
    dandanplay: DandanplayConfigSchema.optional(),
    jimaku: JimakuConfigSchema.optional(),
    tmdb: TmdbConfigSchema.optional(),
    bangumi: BangumiConfigSchema.optional(),
  })
  .transform((val) => ({
    general: GeneralConfigSchema.parse(val.general ?? GENERAL_DEFAULTS),
    pikpak: PikPakConfigSchema.parse(val.pikpak ?? PIKPAK_DEFAULTS),
    rss: RssConfigSchema.parse(val.rss ?? RSS_DEFAULTS),
    rename: RenameConfigSchema.parse(val.rename ?? RENAME_DEFAULTS),
    subtitleValidation: SubtitleValidationConfigSchema.parse(val.subtitleValidation ?? SUBTITLE_VALIDATION_DEFAULTS),
    dandanplay: DandanplayConfigSchema.parse(val.dandanplay ?? DANDANPLAY_DEFAULTS),
    jimaku: JimakuConfigSchema.parse(val.jimaku ?? JIMAKU_DEFAULTS),
    tmdb: TmdbConfigSchema.parse(val.tmdb ?? TMDB_DEFAULTS),
    bangumi: BangumiConfigSchema.parse(val.bangumi ?? BANGUMI_DEFAULTS),
  }));

export type AppConfig = z.infer<typeof AppConfigSchema>;
export type PikPakConfig = z.infer<typeof PikPakConfigSchema>;
export type RssConfig = z.infer<typeof RssConfigSchema>;
export type RenameConfig = z.infer<typeof RenameConfigSchema>;
export type SubtitleValidationConfig = z.infer<typeof SubtitleValidationConfigSchema>;
export type GeneralConfig = z.infer<typeof GeneralConfigSchema>;
export type DandanplayConfig = z.infer<typeof DandanplayConfigSchema>;
export type JimakuConfig = z.infer<typeof JimakuConfigSchema>;
export type TmdbConfig = z.infer<typeof TmdbConfigSchema>;
export type BangumiConfig = z.infer<typeof BangumiConfigSchema>;
