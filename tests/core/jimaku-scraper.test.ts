import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import {
  JimakuParseError,
  JimakuRequestError,
  fetchJimakuEntry,
  filterJimakuSubtitleItems,
  parseJimakuSuggestionPayload,
  parseJimakuEntryHtml,
  searchJimakuEntries,
} from "../../src/core/jimaku/scraper.ts";

const entryFixture = readFileSync("tests/fixtures/jimaku-entry.fixture.html", "utf-8");

describe("Jimaku scraper", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = originalFetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("parses Jimaku entry rows, pagination metadata, and normalized subtitle fields from fixture", () => {
    const entry = parseJimakuEntryHtml(entryFixture, 11837);

    expect(entry.entryId).toBe(11837);
    expect(entry.title).toBe("Kamiina Botan, Yoeru Sugata wa Yuri no Hana");
    expect(entry.pagination).toEqual({
      currentPage: 1,
      totalPages: 3,
      nextPage: 2,
    });
    expect(entry.items).toHaveLength(4);
    expect(entry.items[0]).toMatchObject({
      name: "[Haruhana] Kamiina Botan, Yoeru Sugata wa Yuri no Hana - 01 [WebRip][HEVC-10bit 1080p][CHS, JPN].ass",
      extension: "ass",
      languageHints: ["CHS", "JPN"],
      publishLabel: "2周前",
      episode: 1,
      season: 1,
    });
    expect(entry.items[0].downloadUrl).toContain("/entry/11837/download/");
    expect(entry.items[0].sizeBytes).toBeGreaterThan(166000);
    expect(entry.items[3]).toMatchObject({
      extension: "srt",
      languageHints: ["ja[cc]"],
      season: 1,
      episode: 1,
    });
  });

  test("filters Jimaku subtitles by extension, recency, and preferred language ordering", () => {
    const entry = parseJimakuEntryHtml(entryFixture, 11837);
    const filtered = filterJimakuSubtitleItems(entry.items, {
      allowedExtensions: ["ass", "srt"],
      preferredLanguages: ["CHS", "JPN"],
      maxAgeDays: 14,
      now: new Date("2026-04-27T12:00:00Z"),
    });

    expect(filtered).toHaveLength(3);
    expect(filtered[0].languageHints).toContain("CHS");
    expect(filtered[filtered.length - 1].publishLabel).toBe("23小时前");
    expect(filtered.find((item) => item.name.includes("NanakoRaws"))).toBeUndefined();
  });

  test("parses Jimaku public search suggestions into discoverable entry ids", () => {
    const suggestions = parseJimakuSuggestionPayload(
      JSON.stringify([
        "Oshi no Ko",
        [
          "715: [Oshi no Ko]",
          "5935: [Oshi no Ko] 2nd Season",
          "11429: [Oshi no Ko] 3rd Season",
        ],
        [],
        [],
      ]),
    );

    expect(suggestions).toEqual([
      { entryId: 715, title: "[Oshi no Ko]" },
      { entryId: 5935, title: "[Oshi no Ko] 2nd Season" },
      { entryId: 11429, title: "[Oshi no Ko] 3rd Season" },
    ]);
  });

  test("fetches Jimaku public search suggestions and respects result limits", async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify([
      "Oshi no Ko",
      [
        "715: [Oshi no Ko]",
        "5935: [Oshi no Ko] 2nd Season",
        "11429: [Oshi no Ko] 3rd Season",
      ],
      [],
      [],
    ]), { status: 200 })) as typeof fetch;

    const suggestions = await searchJimakuEntries("Oshi no Ko", {
      limit: 2,
      requestTimeoutMs: 15000,
    });

    expect(suggestions).toEqual([
      { entryId: 715, title: "[Oshi no Ko]" },
      { entryId: 5935, title: "[Oshi no Ko] 2nd Season" },
    ]);
  });

  test("retries transient Jimaku fetch failures before succeeding", async () => {
    let attempts = 0;
    globalThis.fetch = (async () => {
      attempts += 1;
      if (attempts < 3) {
        return new Response("busy", { status: 503 });
      }
      return new Response(entryFixture, { status: 200 });
    }) as typeof fetch;

    const entry = await fetchJimakuEntry(11837, {
      maxRetries: 2,
      requestTimeoutMs: 15000,
      rateLimitPerMinute: 30,
    });

    expect(attempts).toBe(3);
    expect(entry.items).toHaveLength(4);
  });

  test("throws parse drift error when Jimaku entry title is missing", () => {
    expect(() => parseJimakuEntryHtml("<html><body><table></table></body></html>", 11837)).toThrow(JimakuParseError);
  });

  test("accepts entry pages that render the title as h1.title", () => {
    const entry = parseJimakuEntryHtml(`
      <html>
        <body>
          <h1 class="title">Tensei Shitara Slime Datta Ken 4th Season</h1>
          <table class="file-list">
            <tbody>
              <tr>
                <td class="name"><a href="/entry/11786/download/file.ass">[SubGroup] Tensei Shitara Slime Datta Ken S04E01 [CHS].ass</a></td>
                <td class="size">1.2 MB</td>
                <td class="date">1天前</td>
              </tr>
            </tbody>
          </table>
        </body>
      </html>
    `, 11786);

    expect(entry.title).toBe("Tensei Shitara Slime Datta Ken 4th Season");
    expect(entry.items).toHaveLength(1);
    expect(entry.items[0]?.downloadUrl).toContain("/entry/11786/download/file.ass");
  });

  test("parses live Jimaku div entry layout with data-extra payload", () => {
    const entry = parseJimakuEntryHtml(`
      <html>
        <body>
          <h1 class="title">Otonari no Tenshi-sama ni Itsunomanika Dame Ningen ni Sareteita Ken 2nd Season</h1>
          <div class="files" data-columns="4">
            <div class="table-headers">
              <span class="table-header" data-sort-by="name">Name</span>
              <span class="table-header" data-sort-by="size">Size</span>
              <span class="table-header" data-sort-by="last-modified">Date</span>
            </div>
            <div class="entry" data-extra="{&quot;url&quot;:&quot;/entry/11809/download/%5Bshincaps%5D%20Otonari%20no%20Tenshi-sama%20ni%20Itsunomanika%20Dame%20Ningen%20ni%20Sareteita%20Ken%202%20-%2001%20(AT-X%201440x1080%20MPEG2%20AAC).ass&quot;,&quot;name&quot;:&quot;[shincaps] Otonari no Tenshi-sama ni Itsunomanika Dame Ningen ni Sareteita Ken 2 - 01 (AT-X 1440x1080 MPEG2 AAC).ass&quot;,&quot;size&quot;:71796,&quot;last_modified&quot;:&quot;2026-04-07T13:40:53.011183724Z&quot;}">
              <span class="table-data file-bulk"><input autocomplete="off" type="checkbox"></span>
              <a class="table-data file-name" href="/entry/11809/download/%5Bshincaps%5D%20Otonari%20no%20Tenshi-sama%20ni%20Itsunomanika%20Dame%20Ningen%20ni%20Sareteita%20Ken%202%20-%2001%20(AT-X%201440x1080%20MPEG2%20AAC).ass">[shincaps] Otonari no Tenshi-sama ni Itsunomanika Dame Ningen ni Sareteita Ken 2 - 01 (AT-X 1440x1080 MPEG2 AAC).ass</a>
              <span class="table-data file-size">71.79 kB</span>
              <span class="table-data file-modified" title="2026-04-07 13:40:53+00:00">2026-04-07 13:40:53+00:00</span>
            </div>
            <div class="entry" data-extra="{&quot;url&quot;:&quot;/entry/11809/download/%E3%81%8A%E9%9A%A3%E3%81%AE%E5%A4%A9%E4%BD%BF%E6%A7%98%E3%81%AB%E3%81%84%E3%81%A4%E3%81%AE%E9%96%93%E3%81%AB%E3%81%8B%E9%A7%84%E7%9B%AE%E4%BA%BA%E9%96%93%E3%81%AB%E3%81%95%E3%82%8C%E3%81%A6%E3%81%84%E3%81%9F%E4%BB%B6.S02E01.ja-jp%5Bsdh%5D.srt&quot;,&quot;name&quot;:&quot;お隣の天使様にいつの間にか駄目人間にされていた件.S02E01.ja-jp[sdh].srt&quot;,&quot;size&quot;:30760,&quot;last_modified&quot;:&quot;2026-04-07T13:40:53.011183724Z&quot;}">
              <span class="table-data file-bulk"><input autocomplete="off" type="checkbox"></span>
              <a class="table-data file-name" href="/entry/11809/download/%E3%81%8A%E9%9A%A3%E3%81%AE%E5%A4%A9%E4%BD%BF%E6%A7%98%E3%81%AB%E3%81%84%E3%81%A4%E3%81%AE%E9%96%93%E3%81%AB%E3%81%8B%E9%A7%84%E7%9B%AE%E4%BA%BA%E9%96%93%E3%81%AB%E3%81%95%E3%82%8C%E3%81%A6%E3%81%84%E3%81%9F%E4%BB%B6.S02E01.ja-jp%5Bsdh%5D.srt">お隣の天使様にいつの間にか駄目人間にされていた件.S02E01.ja-jp[sdh].srt</a>
              <span class="table-data file-size">30.76 kB</span>
              <span class="table-data file-modified" title="2026-04-07 13:40:53+00:00">2026-04-07 13:40:53+00:00</span>
            </div>
          </div>
        </body>
      </html>
    `, 11809);

    expect(entry.title).toBe("Otonari no Tenshi-sama ni Itsunomanika Dame Ningen ni Sareteita Ken 2nd Season");
    expect(entry.items).toHaveLength(2);
    expect(entry.items[0]).toMatchObject({
      name: "[shincaps] Otonari no Tenshi-sama ni Itsunomanika Dame Ningen ni Sareteita Ken 2 - 01 (AT-X 1440x1080 MPEG2 AAC).ass",
      extension: "ass",
      publishLabel: "2026-04-07 13:40:53+00:00",
    });
    expect(entry.items[1]?.languageHints).toEqual(["ja-jp[sdh]"]);

    const filtered = filterJimakuSubtitleItems(entry.items, {
      allowedExtensions: ["ass", "srt"],
      preferredLanguages: ["CHS", "CHT", "JPN", "ja[cc]"],
      maxAgeDays: 3650,
      now: new Date("2026-04-27T12:00:00Z"),
    });

    expect(filtered).toHaveLength(2);
  });

  test("throws request error after retry exhaustion", async () => {
    globalThis.fetch = (async () => new Response("busy", { status: 503 })) as typeof fetch;

    await expect(fetchJimakuEntry(11837, {
      maxRetries: 1,
      requestTimeoutMs: 15000,
      rateLimitPerMinute: 30,
    })).rejects.toThrow(JimakuRequestError);
  });
});