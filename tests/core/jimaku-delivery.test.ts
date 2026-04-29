import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { resolve } from "path";
import { sql } from "drizzle-orm";
import { closeDb, getDb } from "../../src/core/db/connection.ts";
import {
  deliverJimakuSubtitle,
  getJimakuDeliveryTasks,
} from "../../src/core/jimaku/delivery.ts";
import type { PikPakClient } from "../../src/core/pikpak/client.ts";

const TEST_DIR = resolve("temp", "jimaku-delivery-test");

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

function createMockPikPakClient(uploadImpl?: () => Promise<{ id: string } | null>) {
  return {
    uploadSmallFile: mock(uploadImpl ?? (() => Promise.resolve({ id: "subtitle_cloud_001" }))),
  } as unknown as PikPakClient;
}

beforeEach(() => {
  closeDb();
  initTestDb();
  rmSync(TEST_DIR, { recursive: true, force: true });
  mkdirSync(TEST_DIR, { recursive: true });
});

afterEach(() => {
  closeDb();
  rmSync(TEST_DIR, { recursive: true, force: true });
  mock.restore();
});

describe("Jimaku delivery pipeline", () => {
  test("places subtitle as local sidecar and persists delivered task", async () => {
    const videoPath = resolve(TEST_DIR, "Kamiina Botan S01E01.mkv");
    writeFileSync(videoPath, "video");

    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock(() => Promise.resolve(new Response("subtitle-body", { status: 200 }))) as typeof fetch;

    try {
      const result = await deliverJimakuSubtitle({
        subtitleName: "[Haruhana] Kamiina Botan, Yoeru Sugata wa Yuri no Hana - 01 [CHS, JPN].ass",
        downloadUrl: "https://jimaku.cc/entry/11837/download/file.ass",
        targetVideoPath: videoPath,
        deliveryMode: "local",
        languageHints: ["CHS", "JPN"],
      });

      expect(result.success).toBe(true);
      expect(result.sidecarPath).toEndWith("Kamiina Botan S01E01.chs.ass");
      expect(existsSync(result.sidecarPath!)).toBe(true);
      expect(getJimakuDeliveryTasks()[0]).toMatchObject({
        status: "delivered",
        deliveryMode: "local",
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("skips duplicate local sidecar placement and records dedupe decision", async () => {
    const videoPath = resolve(TEST_DIR, "Kamiina Botan S01E01.mkv");
    const sidecarPath = resolve(TEST_DIR, "Kamiina Botan S01E01.chs.ass");
    writeFileSync(videoPath, "video");
    writeFileSync(sidecarPath, "subtitle-body");

    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock(() => Promise.resolve(new Response("subtitle-body", { status: 200 }))) as typeof fetch;

    try {
      const result = await deliverJimakuSubtitle({
        subtitleName: "[Haruhana] Kamiina Botan, Yoeru Sugata wa Yuri no Hana - 01 [CHS].ass",
        downloadUrl: "https://jimaku.cc/entry/11837/download/file.ass",
        targetVideoPath: videoPath,
        deliveryMode: "local",
        languageHints: ["CHS"],
      });

      expect(result.skipped).toBe(true);
      expect(result.reason).toContain("duplicate");
      expect(getJimakuDeliveryTasks()[0]).toMatchObject({
        status: "skipped",
        sidecarPath,
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("uploads subtitle to PikPak when cloud mode is enabled", async () => {
    const videoPath = resolve(TEST_DIR, "Kamiina Botan S01E01.mkv");
    writeFileSync(videoPath, "video");
    const pikpak = createMockPikPakClient();

    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock(() => Promise.resolve(new Response("subtitle-body", { status: 200 }))) as typeof fetch;

    try {
      const result = await deliverJimakuSubtitle({
        subtitleName: "[Haruhana] Kamiina Botan, Yoeru Sugata wa Yuri no Hana - 01 [CHS].ass",
        downloadUrl: "https://jimaku.cc/entry/11837/download/file.ass",
        targetVideoPath: videoPath,
        deliveryMode: "cloud",
        cloudParentId: "folder-001",
        languageHints: ["CHS"],
      }, pikpak);

      expect(result.success).toBe(true);
      expect(result.cloudFileId).toBe("subtitle_cloud_001");
      expect(pikpak.uploadSmallFile).toHaveBeenCalledWith("folder-001", "Kamiina Botan S01E01.chs.ass", expect.any(Uint8Array));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("retries transient cloud upload failure before succeeding", async () => {
    const videoPath = resolve(TEST_DIR, "Kamiina Botan S01E01.mkv");
    writeFileSync(videoPath, "video");
    let attempts = 0;
    const pikpak = createMockPikPakClient(async () => {
      attempts += 1;
      if (attempts < 3) {
        throw new Error("temporary upload failure");
      }
      return { id: "subtitle_cloud_002" };
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock(() => Promise.resolve(new Response("subtitle-body", { status: 200 }))) as typeof fetch;

    try {
      const result = await deliverJimakuSubtitle({
        subtitleName: "[Haruhana] Kamiina Botan, Yoeru Sugata wa Yuri no Hana - 01 [CHS].ass",
        downloadUrl: "https://jimaku.cc/entry/11837/download/file.ass",
        targetVideoPath: videoPath,
        deliveryMode: "cloud",
        cloudParentId: "folder-001",
        languageHints: ["CHS"],
        uploadMaxRetries: 2,
      }, pikpak);

      expect(result.success).toBe(true);
      expect(result.cloudFileId).toBe("subtitle_cloud_002");
      expect(attempts).toBe(3);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});