import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync } from "fs";
import { Elysia } from "elysia";
import { isBangumiConfigured, initBangumi } from "../../src/core/bangumi/client.ts";
import { getConfig, loadConfig, updateConfig } from "../../src/core/config/config.ts";
import { configRoutes } from "../../src/server/routes/config.ts";

const TEST_CONFIG_PATH = "data/test-config-api.json";

describe("Config API", () => {
  beforeEach(() => {
    mkdirSync("data", { recursive: true });
    if (existsSync(TEST_CONFIG_PATH)) {
      rmSync(TEST_CONFIG_PATH);
    }
    loadConfig(TEST_CONFIG_PATH);
    initBangumi("");
  });

  afterEach(() => {
    if (existsSync(TEST_CONFIG_PATH)) {
      rmSync(TEST_CONFIG_PATH);
    }
  });

  test("PATCH /api/config hot reloads Bangumi token and masks it in response", async () => {
    const app = new Elysia().use(configRoutes);
    const response = await app.handle(new Request("http://localhost/api/config/", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bangumi: { token: "new-bangumi-token" } }),
    }));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(isBangumiConfigured()).toBe(true);
    expect(data.bangumi.token).toBe("***");
  });

  test("PATCH /api/config persists Jimaku settings", async () => {
    const app = new Elysia().use(configRoutes);
    const response = await app.handle(new Request("http://localhost/api/config/", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jimaku: {
          enabled: true,
          bulkHarvestEnabled: false,
          preferredNameDisplay: "english",
          defaultTableSort: "name",
          defaultTableSortOrder: "desc",
          uiLanguage: "ja",
          allowedExtensions: ["ass"],
          matchThreshold: 0.7,
          languageWhitelist: ["chinese", "english"],
          deletePolicy: "delete-rejected",
          skipDownloadedCandidates: false,
          skipDeletedCandidates: true,
          skipRenamedCandidates: false,
          rateLimitPerMinute: 30,
        },
      }),
    }));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.jimaku.enabled).toBe(true);
    expect(data.jimaku.bulkHarvestEnabled).toBe(false);
    expect(data.jimaku.preferredNameDisplay).toBe("english");
    expect(data.jimaku.defaultTableSort).toBe("name");
    expect(data.jimaku.defaultTableSortOrder).toBe("desc");
    expect(data.jimaku.uiLanguage).toBe("ja");
    expect(data.jimaku.allowedExtensions).toEqual(["ass"]);
    expect(data.jimaku.matchThreshold).toBe(0.7);
    expect(data.jimaku.languageWhitelist).toEqual(["chinese", "english"]);
    expect(data.jimaku.deletePolicy).toBe("delete-rejected");
    expect(data.jimaku.skipDownloadedCandidates).toBe(false);
    expect(data.jimaku.skipDeletedCandidates).toBe(true);
    expect(data.jimaku.skipRenamedCandidates).toBe(false);
    expect(data.jimaku.rateLimitPerMinute).toBe(30);
  });

  test("PATCH /api/config preserves masked sensitive fields", async () => {
    updateConfig({
      general: { jwtSecret: "original-jwt-secret" },
      pikpak: { password: "FAKE_TEST_PASSWORD", refreshToken: "FAKE_TEST_REFRESH_TOKEN" },
      dandanplay: { enabled: true, appId: "real-app-id", appSecret: "original-ddp-secret" },
      tmdb: { apiKey: "original-tmdb-key" },
      bangumi: { token: "original-bangumi-token" },
    });

    const app = new Elysia().use(configRoutes);
    const response = await app.handle(new Request("http://localhost/api/config/", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        general: { port: 8800, jwtSecret: "***" },
        pikpak: { password: "***", refreshToken: "***" },
        dandanplay: { appSecret: "***" },
        tmdb: { apiKey: "***" },
        bangumi: { token: "***" },
      }),
    }));
    const data = await response.json();
    const updated = getConfig();

    expect(response.status).toBe(200);
    expect(updated.general.port).toBe(8800);
    expect(updated.general.jwtSecret).toBe("original-jwt-secret");
    expect(updated.pikpak.password).toBe("FAKE_TEST_PASSWORD");
    expect(updated.pikpak.refreshToken).toBe("FAKE_TEST_REFRESH_TOKEN");
    expect(updated.dandanplay.appSecret).toBe("original-ddp-secret");
    expect(updated.tmdb.apiKey).toBe("original-tmdb-key");
    expect(updated.bangumi.token).toBe("original-bangumi-token");
    expect(data.general.jwtSecret).toBe("***");
    expect(data.pikpak.password).toBe("***");
    expect(data.pikpak.refreshToken).toBe("***");
    expect(data.dandanplay.appSecret).toBe("***");
    expect(data.tmdb.apiKey).toBe("***");
    expect(data.bangumi.token).toBe("***");
  });
});