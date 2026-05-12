import { describe, test, expect, beforeEach, afterEach, mock } from "bun:test";
import { existsSync, rmSync, mkdirSync } from "fs";
import { sql } from "drizzle-orm";
import { loadConfig, updateConfig } from "../../src/core/config/config.ts";
import { getDb, closeDb } from "../../src/core/db/connection.ts";
import { DandanplayClient } from "../../src/core/danmaku/client.ts";
import { getEpisodeDeliveryState } from "../../src/core/episode-state/store.ts";

const TEST_CONFIG_PATH = "data/test-danmaku-backoff-config.json";

function initTestDb() {
  const db = getDb(":memory:");
  db.run(sql`CREATE TABLE IF NOT EXISTS danmaku_cache (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    episode_id INTEGER NOT NULL,
    anime_title TEXT NOT NULL,
    episode_title TEXT,
    pikpak_file_id TEXT,
    xml_file_id TEXT,
    downloaded_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  db.run(sql`CREATE TABLE IF NOT EXISTS episode_delivery_state (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    normalized_title TEXT NOT NULL,
    season_number INTEGER NOT NULL,
    episode_number INTEGER NOT NULL,
    cloud_path TEXT NOT NULL,
    video_status TEXT NOT NULL DEFAULT 'missing',
    video_file_name TEXT,
    video_file_id TEXT,
    video_verified_at TEXT,
    danmaku_status TEXT NOT NULL DEFAULT 'pending',
    danmaku_uploaded_at TEXT,
    danmaku_checked_at TEXT,
    danmaku_failure_count INTEGER NOT NULL DEFAULT 0,
    danmaku_next_retry_at TEXT,
    danmaku_last_error TEXT,
    danmaku_episode_id INTEGER,
    xml_file_name TEXT,
    xml_file_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  db.run(sql`CREATE TABLE IF NOT EXISTS pikpak_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rss_item_id INTEGER,
    magnet_url TEXT NOT NULL,
    pikpak_task_id TEXT,
    pikpak_file_id TEXT,
    cloud_path TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    original_name TEXT,
    renamed_name TEXT,
    error_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
}

function createMockPikPakClient() {
  return {
    uploadSmallFile: mock(() => Promise.resolve({ id: "xml_file_001", name: "test.xml", kind: "drive#file", parent_id: "folder1", size: "100", created_time: "", modified_time: "" })),
    listFiles: mock(() => Promise.resolve([])),
    deleteFile: mock(() => Promise.resolve(true)),
  } as any;
}

function createMockDdpClient(overrides?: Partial<DandanplayClient>) {
  return {
    isConfigured: () => true,
    searchEpisodes: mock(() =>
      Promise.resolve([
        {
          episodeId: 88001,
          animeId: 8800,
          animeTitle: "Backoff Anime",
          episodeTitle: "Episode 1",
          type: "tvseries",
          typeDescription: "TV",
          shift: 0,
        },
      ])
    ),
    getComments: mock(() =>
      Promise.resolve([
        { cid: 1, p: "10.0,1,16777215,user1", m: "Hello" },
      ])
    ),
    ...overrides,
  } as unknown as DandanplayClient;
}

function getDeliveryState(normalizedTitle: string, episodeNumber: number, cloudPath = "folder1") {
  return getEpisodeDeliveryState({
    normalizedTitle,
    seasonNumber: 1,
    episodeNumber,
    cloudPath,
  });
}

function assertDelayWithinWindow(nextRetryAt: string | null, minMs: number, maxMs: number) {
  expect(nextRetryAt).toBeTruthy();
  const delayMs = Date.parse(nextRetryAt!) - Date.now();
  expect(delayMs).toBeGreaterThan(minMs);
  expect(delayMs).toBeLessThan(maxMs);
}

beforeEach(() => {
  mkdirSync("data", { recursive: true });
  if (existsSync(TEST_CONFIG_PATH)) rmSync(TEST_CONFIG_PATH);
  closeDb();
  initTestDb();
  loadConfig(TEST_CONFIG_PATH);
  updateConfig({ dandanplay: { enabled: true, appId: "testId", appSecret: "testSecret" } });
});

afterEach(() => {
  closeDb();
  if (existsSync(TEST_CONFIG_PATH)) rmSync(TEST_CONFIG_PATH);
  mock.restore();
});

describe("danmaku failure backoff", () => {
  test("escalates no-result retry backoff from 1 hour to 12 hours after repeated eligible attempts", async () => {
    const db = getDb(":memory:");
    db.run(sql`INSERT INTO pikpak_tasks (
      rss_item_id, magnet_url, pikpak_task_id, pikpak_file_id,
      cloud_path, status, original_name, renamed_name, error_message,
      created_at, updated_at
    ) VALUES (
      NULL, 'magnet:?xt=urn:btih:missing01', 'task_missing_01', 'file_missing_01',
      'folder1', 'renamed', '[Test] Missing Anime - 01 [1080p].mkv', 'Missing Anime S01E01.mkv', NULL,
      datetime('now'), datetime('now')
    )`);

    const pikpak = createMockPikPakClient();
    const ddp = createMockDdpClient({
      searchEpisodes: mock(() => Promise.resolve([])) as any,
    } as any);

    const danmakuModule = await import("../../src/core/danmaku/service.ts") as Record<string, any>;
    const backfillDanmakuForRenamedTasks = danmakuModule.backfillDanmakuForRenamedTasks;

    await backfillDanmakuForRenamedTasks(pikpak, ddp);

    const firstState = getDeliveryState("missinganime", 1);
    expect(firstState?.danmakuStatus).toBe("not_found");
    expect(firstState?.danmakuFailureCount).toBe(1);
    assertDelayWithinWindow(firstState?.danmakuNextRetryAt ?? null, 55 * 60 * 1000, 65 * 60 * 1000);

    db.run(sql`UPDATE episode_delivery_state
      SET danmaku_next_retry_at = datetime('now', '-1 minute')
      WHERE normalized_title = 'missinganime' AND episode_number = 1`);

    await backfillDanmakuForRenamedTasks(pikpak, ddp);

    const secondState = getDeliveryState("missinganime", 1);
    expect(secondState?.danmakuStatus).toBe("not_found");
    expect(secondState?.danmakuFailureCount).toBe(2);
    assertDelayWithinWindow(secondState?.danmakuNextRetryAt ?? null, 11 * 60 * 60 * 1000, 13 * 60 * 60 * 1000);
    expect(ddp.searchEpisodes).toHaveBeenCalledTimes(2);
  });

  test("skips search errors during active cooldown and retries again after expiry", async () => {
    const db = getDb(":memory:");
    db.run(sql`INSERT INTO pikpak_tasks (
      rss_item_id, magnet_url, pikpak_task_id, pikpak_file_id,
      cloud_path, status, original_name, renamed_name, error_message,
      created_at, updated_at
    ) VALUES (
      NULL, 'magnet:?xt=urn:btih:searchfail02', 'task_search_fail_02', 'file_search_fail_02',
      'folder1', 'renamed', '[Test] Search Anime - 02 [1080p].mkv', 'Search Anime S01E02.mkv', NULL,
      datetime('now'), datetime('now')
    )`);

    let attempts = 0;
    const pikpak = createMockPikPakClient();
    const ddp = createMockDdpClient({
      searchEpisodes: mock(() => {
        attempts += 1;
        return Promise.reject(new Error(`timeout ${attempts}`));
      }) as any,
    } as any);

    const danmakuModule = await import("../../src/core/danmaku/service.ts") as Record<string, any>;
    const backfillDanmakuForRenamedTasks = danmakuModule.backfillDanmakuForRenamedTasks;

    await backfillDanmakuForRenamedTasks(pikpak, ddp);
    await backfillDanmakuForRenamedTasks(pikpak, ddp);
    expect(ddp.searchEpisodes).toHaveBeenCalledTimes(1);

    db.run(sql`UPDATE episode_delivery_state
      SET danmaku_next_retry_at = datetime('now', '-1 minute')
      WHERE normalized_title = 'searchanime' AND episode_number = 2`);

    await backfillDanmakuForRenamedTasks(pikpak, ddp);

    const state = getDeliveryState("searchanime", 2);
    expect(state?.danmakuStatus).toBe("search_error");
    expect(state?.danmakuFailureCount).toBe(2);
    expect(ddp.searchEpisodes).toHaveBeenCalledTimes(2);
  });

  test("legacy error rows retry successfully and clear failure metadata", async () => {
    const db = getDb(":memory:");
    db.run(sql`INSERT INTO pikpak_tasks (
      rss_item_id, magnet_url, pikpak_task_id, pikpak_file_id,
      cloud_path, status, original_name, renamed_name, error_message,
      created_at, updated_at
    ) VALUES (
      NULL, 'magnet:?xt=urn:btih:legacy03', 'task_legacy_03', 'file_legacy_03',
      'folder1', 'renamed', '[Test] Legacy Anime - 03 [1080p].mkv', 'Legacy Anime S01E03.mkv', NULL,
      datetime('now'), datetime('now')
    )`);
    db.run(sql`INSERT INTO episode_delivery_state (
      normalized_title, season_number, episode_number, cloud_path,
      video_status, video_file_name, video_file_id, video_verified_at,
      danmaku_status, danmaku_checked_at, danmaku_failure_count,
      danmaku_next_retry_at, danmaku_last_error,
      created_at, updated_at
    ) VALUES (
      'legacyanime', 1, 3, 'folder1',
      'delivered', 'Legacy Anime S01E03.mkv', 'file_legacy_03', datetime('now', '-2 day'),
      'error', datetime('now', '-2 day'), 2,
      datetime('now', '-1 minute'), 'legacy failure',
      datetime('now', '-2 day'), datetime('now', '-2 day')
    )`);

    const pikpak = createMockPikPakClient();
    const ddp = createMockDdpClient({
      searchEpisodes: mock(() => Promise.resolve([
        {
          episodeId: 88003,
          animeId: 8800,
          animeTitle: "Legacy Anime",
          episodeTitle: "Episode 3",
          type: "tvseries",
          typeDescription: "TV",
          shift: 0,
        },
      ])) as any,
    } as any);

    const danmakuModule = await import("../../src/core/danmaku/service.ts") as Record<string, any>;
    const backfillDanmakuForRenamedTasks = danmakuModule.backfillDanmakuForRenamedTasks;

    const backfilled = await backfillDanmakuForRenamedTasks(pikpak, ddp);

    const state = getDeliveryState("legacyanime", 3);
    expect(backfilled).toBe(1);
    expect(state?.danmakuStatus).toBe("fresh");
    expect(state?.danmakuFailureCount).toBe(0);
    expect(state?.danmakuNextRetryAt).toBeNull();
    expect(state?.danmakuLastError).toBeNull();
    expect(state?.danmakuEpisodeId).toBe(88003);
  });
});