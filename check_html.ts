const url = "https://jimaku.cc/entry/11809";
const headers = {
    "Accept": "text/html,application/xhtml+xml",
    "User-Agent": "Pikpak-Auto-Bangumi/0.1.0",
};
async function run() {
    const response = await fetch(url, { headers });
    const html = await response.text();
    console.log(`HTML Length: ${html.length}`);
    console.log("HTML Start:", html.substring(0, 500));
}
run();
