import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync, mkdirSync } from "fs";
import { resolve } from "path";
import { Elysia } from "elysia";
import { sql } from "drizzle-orm";
import { loadConfig } from "../../src/core/config/config.ts";
import { closeDb, getDb } from "../../src/core/db/connection.ts";
import { deliverJimakuSubtitle } from "../../src/core/jimaku/delivery.ts";
import { clearNotifications, listNotifications } from "../../src/core/notification/center.ts";
import { jimakuRoutes } from "../../src/server/routes/jimaku.ts";
import type { PikPakClient } from "../../src/core/pikpak/client.ts";

const TEST_DIR = resolve("temp", "jimaku-notification-test");
const TEST_CONFIG_PATH = "data/test-jimaku-notification-config.json";
const originalFetch = globalThis.fetch;
const entryFixture = readFileSync("tests/fixtures/jimaku-entry.fixture.html", "utf-8");

function initTestDb() {
  const db = getDb(":memory:");
  db.run(sql`CREATE TABLE IF NOT EXISTS jimaku_delivery_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subtitle_name TEXT NOT NULL,
    download_url TEXT NOT NULL,
    target_video_path TEXT NOT NULL,
    sidecar_path TEXT,
    cloud_parent_id TEXT,
    cloud_file_id TEXT,
    delivery_mode TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    error_message TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
}

function createMockPikPakClient() {
  return {
    uploadSmallFile: mock(() => Promise.resolve({ id: "subtitle_cloud_notify_001" })),
  } as unknown as PikPakClient;
}

describe("Jimaku notifications", () => {
  beforeEach(() => {
    closeDb();
    initTestDb();
    loadConfig(TEST_CONFIG_PATH);
    clearNotifications();
    rmSync(TEST_DIR, { recursive: true, force: true });
    mkdirSync(TEST_DIR, { recursive: true });
    globalThis.fetch = originalFetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearNotifications();
    closeDb();
    rmSync(TEST_DIR, { recursive: true, force: true });
    mock.restore();
  });

  test("emits ingestion failure notification when Jimaku fetch fails", async () => {
    globalThis.fetch = (async () => new Response("busy", { status: 503 })) as typeof fetch;

    const app = new Elysia().use(jimakuRoutes);
    const response = await app.handle(new Request("http://localhost/api/jimaku/entry/11837"));

    expect(response.status).toBe(502);
    expect(listNotifications()[0]).toMatchObject({
      type: "jimaku_ingestion_failure",
      level: "error",
    });
  });

  test("emits mapping conflict notification for low-confidence subtitle rows", async () => {
    const conflictFixture = entryFixture.replace(
      "[shincaps] Kamiina Botan, Yoeru Sugata wa Yuri no Hana - 03 (AT-X 1440x1080 MPEG2 AAC).ass",
      "subtitle-pack-final.zip",
    );
    globalThis.fetch = (async () => new Response(conflictFixture, { status: 200 })) as typeof fetch;

    const app = new Elysia().use(jimakuRoutes);
    const response = await app.handle(new Request("http://localhost/api/jimaku/entry/11837"));

    expect(response.status).toBe(200);
    expect(listNotifications().some((event) => event.type === "jimaku_mapping_conflict")).toBe(true);
  });

  test("emits delivery success notification after subtitle delivery completes", async () => {
    const videoPath = resolve(TEST_DIR, "Kamiina Botan S01E01.mkv");
    writeFileSync(videoPath, "video");
    const pikpak = createMockPikPakClient();
    globalThis.fetch = mock(() => Promise.resolve(new Response("subtitle-body", { status: 200 }))) as typeof fetch;

    const result = await deliverJimakuSubtitle({
      subtitleName: "[Haruhana] Kamiina Botan, Yoeru Sugata wa Yuri no Hana - 01 [CHS].ass",
      downloadUrl: "https://jimaku.cc/entry/11837/download/file.ass",
      targetVideoPath: videoPath,
      deliveryMode: "cloud",
      cloudParentId: "folder-001",
      languageHints: ["CHS"],
    }, pikpak);

    expect(result.success).toBe(true);
    expect(listNotifications().some((event) => event.type === "jimaku_delivery_success")).toBe(true);
  });
});