import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { Elysia } from "elysia";
import { loadConfig } from "../../src/core/config/config.ts";
import { jimakuRoutes } from "../../src/server/routes/jimaku.ts";

const TEST_CONFIG_PATH = "data/test-jimaku-routes-config.json";
const originalFetch = globalThis.fetch;
const entryFixture = readFileSync("tests/fixtures/jimaku-entry.fixture.html", "utf-8");

describe("Jimaku routes", () => {
  beforeEach(() => {
    loadConfig(TEST_CONFIG_PATH);
    globalThis.fetch = originalFetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("GET /api/jimaku/entry/:id returns parsed items with mapping confidence", async () => {
    globalThis.fetch = (async () => new Response(entryFixture, { status: 200 })) as typeof fetch;

    const app = new Elysia().use(jimakuRoutes);
    const response = await app.handle(new Request("http://localhost/api/jimaku/entry/11837"));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.entryId).toBe(11837);
    expect(data.title).toBe("Kamiina Botan, Yoeru Sugata wa Yuri no Hana");
    expect(data.items).toHaveLength(4);
    expect(data.items[0]).toMatchObject({
      extension: "ass",
      mappingState: expect.any(String),
      mappingConfidence: expect.any(Number),
    });
  });
});