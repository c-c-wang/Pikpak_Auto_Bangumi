const url = "https://jimaku.cc/entry/11786";
const headers = {
  "Accept": "text/html,application/xhtml+xml",
  "User-Agent": "Pikpak-Auto-Bangumi/0.1.0"
};

async function testFetch() {
  try {
    const response = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(15000)
    });
    if (response.ok) {
      return { success: true };
    } else {
      return { success: false, error: `Status ${response.status} ${response.statusText}` };
    }
  } catch (e) {
    return { success: false, error: e.toString() };
  }
}

async function run(count) {
  const results = [];
  for (let i = 0; i < count; i++) {
    results.push(await testFetch());
  }
  const summary = results.reduce((acc, res) => {
    if (res.success) {
      acc.success++;
    } else {
      acc.failure++;
      acc.errors.push(res.error);
    }
    return acc;
  }, { success: 0, failure: 0, errors: [] });
  console.log(JSON.stringify(summary, null, 2));
}

run(20);
