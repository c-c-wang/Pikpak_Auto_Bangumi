import { parse } from "node-html-parser";
import { parseJimakuEntryHtml } from "./src/core/jimaku/scraper.ts";

const url = "https://jimaku.cc/entry/11809";
const headers = {
    "Accept": "text/html,application/xhtml+xml",
    "User-Agent": "Pikpak-Auto-Bangumi/0.1.0",
};

async function run() {
    const response = await fetch(url, { headers });
    const html = await response.text();
    const root = parse(html);

    console.log("--- parseJimakuEntryHtml result ---");
    try {
        const result = parseJimakuEntryHtml(html, 11809);
        console.log(`Title: ${result.title}, Item count: ${result.items.length}`);
    } catch (e) {
        console.log("Error calling parseJimakuEntryHtml:", e.message);
    }

    console.log("\n--- Selectors ---");
    const selectors = [
        "table.file-list",
        "table.file-list tbody tr",
        "table.table tbody tr",
        "tbody tr",
        "tr"
    ];
    selectors.forEach(sel => {
        console.log(`${sel}: ${root.querySelectorAll(sel).length}`);
    });

    console.log("\n--- table.file-list outerHTML (collapsed) ---");
    const fileList = root.querySelector("table.file-list");
    if (fileList) {
        const collapsed = fileList.outerHTML.replace(/\s+/g, " ").substring(0, 1000);
        console.log(collapsed);
    } else {
        console.log("table.file-list not found");
    }

    console.log("\n--- First 5 tr elements ---");
    const trs = root.querySelectorAll("tr").slice(0, 5);
    trs.forEach((tr, i) => {
        const hasNameLink = tr.querySelector("td.name a") !== null;
        console.log(`${i + 1}: <${tr.tagName}> class="${tr.classNames}", has td.name a: ${hasNameLink}`);
    });
}

run();
