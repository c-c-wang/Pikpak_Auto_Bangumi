import { parse } from "node-html-parser";
import { createLogger } from "../logger.ts";

const logger = createLogger("jimaku");
const JIMAKU_BASE_URL = "https://jimaku.cc";

type FetchLike = typeof fetch;

interface RequestBucket {
  windowStartedAt: number;
  count: number;
}

const rateLimitBuckets = new Map<string, RequestBucket>();

export interface JimakuSubtitleItem {
  name: string;
  downloadUrl: string;
  sizeLabel: string;
  sizeBytes: number;
  publishLabel: string;
  extension: string;
  languageHints: string[];
  season: number | null;
  episode: number | null;
}

export interface JimakuPagination {
  currentPage: number;
  totalPages: number;
  nextPage: number | null;
}

export interface JimakuEntryPage {
  entryId: number;
  title: string;
  pagination: JimakuPagination;
  items: JimakuSubtitleItem[];
}

export interface JimakuSearchResult {
  entryId: number;
  title: string;
}

export interface JimakuFetchOptions {
  maxRetries: number;
  requestTimeoutMs: number;
  rateLimitPerMinute: number;
  page?: number;
  fetchImpl?: FetchLike;
}

export interface JimakuSearchOptions {
  requestTimeoutMs: number;
  limit?: number;
  anime?: boolean;
  rateLimitPerMinute?: number;
  fetchImpl?: FetchLike;
}

export interface JimakuFilterOptions {
  allowedExtensions: string[];
  preferredLanguages: string[];
  maxAgeDays: number;
  now?: Date;
}

export class JimakuRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "JimakuRequestError";
  }
}

export class JimakuParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JimakuParseError";
  }
}

function toAbsoluteJimakuUrl(value: string): string {
  return new URL(value, JIMAKU_BASE_URL).toString();
}

function parseSizeToBytes(label: string): number {
  const match = label.trim().match(/^(\d+(?:\.\d+)?)\s*(B|kB|MB|GB)$/i);
  if (!match) {
    return 0;
  }

  const value = Number(match[1]);
  const unit = match[2].toLowerCase();
  const multiplier = unit === "gb"
    ? 1024 ** 3
    : unit === "mb"
      ? 1024 ** 2
      : unit === "kb"
        ? 1024
        : 1;

  return Math.round(value * multiplier);
}

function parseLanguageHints(name: string): string[] {
  const hints = new Set<string>();
  const bracketPattern = /\[([^\]]+)\]/g;

  for (const match of name.matchAll(bracketPattern)) {
    const previousChar = match.index && match.index > 0 ? name[match.index - 1] : "";
    if (previousChar && /[A-Za-z]/.test(previousChar)) {
      continue;
    }

    const value = match[1].trim();
    if (/^[A-Za-z]{2,3}(?:\[[A-Za-z]+\])?(?:\s*,\s*[A-Za-z]{2,3}(?:\[[A-Za-z]+\])?)*$/u.test(value)) {
      for (const part of value.split(",")) {
        hints.add(part.trim());
      }
    }
  }

  const dottedHints = name.match(/([a-z]{2}(?:-[a-z]{2})?\[[a-z]+\])/giu) ?? [];
  for (const hint of dottedHints) {
    hints.add(hint);
  }

  return Array.from(hints);
}

function extractSeasonEpisode(name: string): { season: number | null; episode: number | null } {
  const seasonEpisode = name.match(/S(\d{1,2})E(\d{1,3})/i);
  if (seasonEpisode) {
    return {
      season: Number(seasonEpisode[1]),
      episode: Number(seasonEpisode[2]),
    };
  }

  const episodeOnlyPatterns = [
    /(?:^|\s|-|\[)(\d{1,3})(?:\]|\s|$)/,
    /第\s*(\d{1,3})\s*[話话]/u,
  ];

  for (const pattern of episodeOnlyPatterns) {
    const match = name.match(pattern);
    if (match) {
      return { season: 1, episode: Number(match[1]) };
    }
  }

  return { season: null, episode: null };
}

function parsePagination(rootHtml: ReturnType<typeof parse>): JimakuPagination {
  const nav = rootHtml.querySelector("nav.pagination");
  if (!nav) {
    return { currentPage: 1, totalPages: 1, nextPage: null };
  }

  const pageValues = nav.querySelectorAll("a.page")
    .map((node) => Number(node.text.trim()))
    .filter((value) => Number.isFinite(value) && value > 0);
  const currentPage = Number(nav.querySelector("a.page.current")?.text.trim() || "1");
  const nextHref = nav.querySelector("a.next")?.getAttribute("href") ?? "";
  const nextMatch = nextHref.match(/[?&]page=(\d+)/i);

  return {
    currentPage,
    totalPages: pageValues.length > 0 ? Math.max(...pageValues) : currentPage,
    nextPage: nextMatch ? Number(nextMatch[1]) : null,
  };
}

function estimateAgeDays(label: string, now = new Date()): number {
  const trimmed = label.trim();
  const absoluteTimestamp = new Date(trimmed.includes("T") ? trimmed : trimmed.replace(" ", "T"));
  if (!Number.isNaN(absoluteTimestamp.getTime())) {
    return Math.max((now.getTime() - absoluteTimestamp.getTime()) / (24 * 60 * 60 * 1000), 0);
  }

  const match = trimmed.match(/^(\d+)\s*(分钟|小時|小时|天|周|週|month|months|day|days|hour|hours|minute|minutes)/iu);
  if (!match) {
    return Number.POSITIVE_INFINITY;
  }

  const value = Number(match[1]);
  const unit = match[2].toLowerCase();
  if (unit.includes("分钟") || unit.includes("minute")) {
    return value / (60 * 24);
  }
  if (unit.includes("小") || unit.includes("hour")) {
    return value / 24;
  }
  if (unit.includes("天") || unit.includes("day")) {
    return value;
  }
  if (unit.includes("周") || unit.includes("週")) {
    return value * 7;
  }
  if (unit.includes("month")) {
    return value * 30;
  }

  return Number.POSITIVE_INFINITY;
}

function formatSizeLabelFromBytes(sizeBytes: number | null | undefined): string {
  if (!sizeBytes || sizeBytes <= 0) {
    return "";
  }

  if (sizeBytes >= 1024 ** 3) {
    return `${(sizeBytes / (1024 ** 3)).toFixed(2)} GB`;
  }
  if (sizeBytes >= 1024 ** 2) {
    return `${(sizeBytes / (1024 ** 2)).toFixed(2)} MB`;
  }
  if (sizeBytes >= 1024) {
    return `${(sizeBytes / 1024).toFixed(2)} kB`;
  }

  return `${sizeBytes} B`;
}

interface JimakuLiveEntryExtra {
  url?: string;
  name?: string;
  size?: number;
  last_modified?: string;
}

function parseLiveEntryExtra(rawValue: string | null | undefined): JimakuLiveEntryExtra {
  if (!rawValue) {
    return {};
  }

  try {
    return JSON.parse(rawValue) as JimakuLiveEntryExtra;
  } catch {
    return {};
  }
}

function buildSubtitleItem(name: string, downloadUrl: string, sizeLabel: string, publishLabel: string): JimakuSubtitleItem {
  const extension = name.slice((name.lastIndexOf(".") - 1 >>> 0) + 2).toLowerCase();
  const seasonEpisode = extractSeasonEpisode(name);

  return {
    name,
    downloadUrl: toAbsoluteJimakuUrl(downloadUrl),
    sizeLabel,
    sizeBytes: parseSizeToBytes(sizeLabel),
    publishLabel,
    extension,
    languageHints: parseLanguageHints(name),
    season: seasonEpisode.season,
    episode: seasonEpisode.episode,
  } satisfies JimakuSubtitleItem;
}

function parseLegacyEntryRows(root: ReturnType<typeof parse>): JimakuSubtitleItem[] {
  return root.querySelectorAll("table.file-list tbody tr").map((row) => {
    const anchor = row.querySelector("td.name a");
    const name = anchor?.text.trim() ?? "";
    if (!name) {
      throw new JimakuParseError("Jimaku subtitle row missing name");
    }

    const sizeLabel = row.querySelector("td.size")?.text.trim() ?? "";
    const publishLabel = row.querySelector("td.date")?.text.trim() ?? "";
    return buildSubtitleItem(name, anchor?.getAttribute("href") ?? "", sizeLabel, publishLabel);
  });
}

function parseLiveEntryRows(root: ReturnType<typeof parse>): JimakuSubtitleItem[] {
  return root.querySelectorAll("div.files div.entry").map((row) => {
    const extra = parseLiveEntryExtra(row.getAttribute("data-extra"));
    const anchor = row.querySelector("a[href*='/download/']");
    const name = anchor?.text.trim() ?? extra.name?.trim() ?? "";
    if (!name) {
      throw new JimakuParseError("Jimaku subtitle row missing name");
    }

    const sizeLabel = row.querySelector(".file-size")?.text.trim()
      ?? formatSizeLabelFromBytes(extra.size)
      ?? "";
    const publishLabel = row.querySelector(".file-modified")?.getAttribute("title")?.trim()
      ?? row.querySelector(".file-modified")?.text.trim()
      ?? extra.last_modified?.trim()
      ?? "";
    return buildSubtitleItem(name, anchor?.getAttribute("href") ?? extra.url ?? "", sizeLabel, publishLabel);
  });
}

export function parseJimakuSuggestionPayload(payload: string): JimakuSearchResult[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch (error) {
    throw new JimakuParseError(`Jimaku suggestion payload is invalid JSON: ${String(error)}`);
  }

  if (!Array.isArray(parsed) || !Array.isArray(parsed[1])) {
    throw new JimakuParseError("Jimaku suggestion payload shape is invalid");
  }

  return parsed[1]
    .filter((value): value is string => typeof value === "string")
    .map((value) => {
      const match = value.match(/^\s*(\d+)\s*:\s*(.+?)\s*$/u);
      if (!match) {
        return null;
      }

      return {
        entryId: Number(match[1]),
        title: match[2].trim(),
      } satisfies JimakuSearchResult;
    })
    .filter((value): value is JimakuSearchResult => value !== null);
}

function enforceRateLimit(limitPerMinute: number): void {
  const now = Date.now();
  const bucketKey = `${limitPerMinute}`;
  const current = rateLimitBuckets.get(bucketKey);

  if (!current || now - current.windowStartedAt >= 60_000) {
    rateLimitBuckets.set(bucketKey, { windowStartedAt: now, count: 1 });
    return;
  }

  if (current.count >= limitPerMinute) {
    throw new JimakuRequestError("Jimaku rate limit exceeded", 429);
  }

  current.count += 1;
}

export async function searchJimakuEntries(query: string, options: JimakuSearchOptions): Promise<JimakuSearchResult[]> {
  const trimmedQuery = query.trim();
  if (!trimmedQuery) {
    return [];
  }

  if (options.rateLimitPerMinute) {
    enforceRateLimit(options.rateLimitPerMinute);
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const url = new URL(`${JIMAKU_BASE_URL}/opensearch/suggest`);
  url.searchParams.set("anime", String(options.anime ?? true));
  url.searchParams.set("query", trimmedQuery);

  logger.info("Jimaku suggestion request", {
    query: trimmedQuery,
    anime: options.anime ?? true,
  });

  const response = await fetchImpl(url, {
    headers: {
      Accept: "application/json,text/plain,*/*",
      "User-Agent": "Pikpak-Auto-Bangumi/0.1.0",
    },
    signal: AbortSignal.timeout(options.requestTimeoutMs),
  });

  if (!response.ok) {
    throw new JimakuRequestError(`Jimaku suggestion request failed: ${response.status}`, response.status);
  }

  const suggestions = parseJimakuSuggestionPayload(await response.text());
  return suggestions.slice(0, Math.max(options.limit ?? 10, 0));
}

export function parseJimakuEntryHtml(html: string, entryId: number): JimakuEntryPage {
  const root = parse(html);
  const title = root.querySelector(".entry-title")?.text.trim()
    ?? root.querySelector("h1.title")?.text.trim()
    ?? root.querySelector(".page-header h1")?.text.trim()
    ?? root.querySelector("h1")?.text.trim();
  if (!title) {
    throw new JimakuParseError("Jimaku entry title not found");
  }

  const legacyItems = parseLegacyEntryRows(root);
  const items = legacyItems.length > 0 ? legacyItems : parseLiveEntryRows(root);

  logger.info("Jimaku entry parsed", { entryId, itemCount: items.length, title });
  return {
    entryId,
    title,
    pagination: parsePagination(root),
    items,
  };
}

export function filterJimakuSubtitleItems(
  items: JimakuSubtitleItem[],
  options: JimakuFilterOptions,
): JimakuSubtitleItem[] {
  const allowedExtensions = new Set(options.allowedExtensions.map((item) => item.toLowerCase()));
  const preferredLanguages = options.preferredLanguages.map((item) => item.toLowerCase());

  return items
    .filter((item) => allowedExtensions.has(item.extension))
    .filter((item) => estimateAgeDays(item.publishLabel, options.now) <= options.maxAgeDays)
    .sort((left, right) => {
      const leftScore = left.languageHints.reduce((score, hint) => {
        const index = preferredLanguages.indexOf(hint.toLowerCase());
        return index === -1 ? score : Math.max(score, preferredLanguages.length - index);
      }, left.languageHints.length > 0 ? 1 : 0);
      const rightScore = right.languageHints.reduce((score, hint) => {
        const index = preferredLanguages.indexOf(hint.toLowerCase());
        return index === -1 ? score : Math.max(score, preferredLanguages.length - index);
      }, right.languageHints.length > 0 ? 1 : 0);

      if (leftScore !== rightScore) {
        return rightScore - leftScore;
      }

      return estimateAgeDays(left.publishLabel, options.now) - estimateAgeDays(right.publishLabel, options.now);
    });
}

export async function fetchJimakuEntry(entryId: number, options: JimakuFetchOptions): Promise<JimakuEntryPage> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const pageParam = options.page && options.page > 1 ? `?page=${options.page}` : "";
  const url = `${JIMAKU_BASE_URL}/entry/${entryId}${pageParam}`;

  for (let attempt = 0; attempt <= options.maxRetries; attempt += 1) {
    enforceRateLimit(options.rateLimitPerMinute);
    logger.info("Jimaku request", { entryId, attempt: attempt + 1, url });

    const response = await fetchImpl(url, {
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "User-Agent": "Pikpak-Auto-Bangumi/0.1.0",
      },
      signal: AbortSignal.timeout(options.requestTimeoutMs),
    });

    if (response.ok) {
      return parseJimakuEntryHtml(await response.text(), entryId);
    }

    logger.warn("Jimaku request failed", { entryId, attempt: attempt + 1, status: response.status });
    if (attempt === options.maxRetries) {
      throw new JimakuRequestError(`Jimaku request failed: ${response.status}`, response.status);
    }
  }

  throw new JimakuRequestError("Jimaku request failed: exhausted retries", 500);
}