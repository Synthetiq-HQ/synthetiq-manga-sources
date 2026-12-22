import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const text = (name) => readFile(new URL(`modules/scan-vf/${name}`, root), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));
const STRICT = /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/;
const BASE = "https://www.scan-vf.net";

async function fixtures() {
  const names = ["list-1", "list-2", "latest", "details", "details-special", "details-ecchi", "details-nogenre",
    "details-empty", "chapter", "chapter-partial", "chapter-external", "chapter-empty"];
  const out = {};
  for (const name of names) out[name] = await text(`fixtures/${name}.html`);
  return out;
}

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, headers: {}, body, bodyDropped: false, text: async () => body };
}

async function loadModule(handler, requests = []) {
  const clock = { now: 1_000_000_000_000 };
  const context = vm.createContext({
    URL, URLSearchParams, TextDecoder, TextEncoder, clearTimeout,
    setTimeout: (fn, ms) => { clock.now += ms || 0; fn(); return 0; },
    Date: class extends Date { static now() { return clock.now; } },
    fetchv2: async (url, headers) => {
      requests.push({ url, at: clock.now });
      assert.match(url, STRICT, `not strict RFC 3986: ${url}`);
      assert.equal(new URL(url).hostname, "www.scan-vf.net");
      assert.equal(headers.Referer, `${BASE}/`);
      return handler(url);
    },
  });
  context.globalThis = context;
  new vm.Script(await text("index.js"), { filename: "modules/scan-vf/index.js" }).runInContext(context);
  return context.SynthetiqModule;
}

// Series/chapter fixtures describe "boruto"; serve them for the requested series.
function route(f, overrides = {}) {
  return (url) => {
    for (const [pattern, body] of Object.entries(overrides)) if (url.includes(pattern)) return response(body);
    if (url.includes("/manga-list?page=2")) return response(f["list-2"]);
    if (url.includes("/manga-list")) return response(f["list-1"]);
    if (url.includes("/latest-release")) return response(f.latest);
    const path = new URL(url).pathname.split("/").filter(Boolean);
    if (path.length === 2) return response(f.chapter.replaceAll("/boruto/", `/${path[0]}/`));
    if (path.length === 1) return response(f.details.replaceAll("scan-vf.net/boruto", `scan-vf.net/${path[0]}`));
    throw new Error(`Unexpected URL: ${url}`);
  };
}

test("Scan-VF lists only clean titles that have chapters, and hides adult, empty and unknown ones", async () => {
  const f = await fixtures();
  const module = await loadModule(route(f));
  const popular = plain(await module.discoveryFeed("popular", 1));
  const titles = popular.items.map((item) => item.title);
  assert.ok(titles.includes("One Piece") && titles.includes("Boruto") && titles.includes("Solo Leveling"));
  for (const hidden of ["Fairy Tail", "Platinum End", "Haikyuu"]) assert.ok(!titles.includes(hidden), hidden);
  assert.equal(popular.items[0].id, `${BASE}/one_piece`);
  assert.match(popular.items[0].image, /^https:\/\/www\.scan-vf\.net\/uploads\/manga\//);
  const latest = plain(await module.discoveryFeed("latest", 1));
  assert.deepEqual(latest.items.map((item) => item.title), ["One Piece", "Boruto"]);
  assert.equal(latest.hasMore, true);
  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["popular", "latest"]);
});

test("Scan-VF search matches titles locally, ignores accents and refuses adult or empty queries", async () => {
  const f = await fixtures();
  const requests = [];
  const module = await loadModule(route(f), requests);
  assert.deepEqual(plain((await module.searchResults("one piece", 1)).items.map((i) => i.title)), ["One Piece"]);
  assert.deepEqual(plain((await module.searchResults("DR STONE", 1)).items.map((i) => i.title)), ["Dr. Stone"]);
  assert.deepEqual(plain(await module.searchResults("fairy", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("platinum end", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("hentai", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("   ", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("one", 2)), { items: [], hasMore: false });
  // The catalogue is read once (two list pages) and reused.
  assert.equal(requests.filter((entry) => entry.url.includes("/manga-list")).length, 2);
  // Request pacing stays at or below one request per second.
  for (let index = 1; index < requests.length; index += 1) assert.ok(requests[index].at - requests[index - 1].at >= 1000);
});

test("Scan-VF fails closed when the catalogue cards carry no category list", async () => {
  const f = await fixtures();
  const stripped = f["list-1"].replace(/white-space:\s*nowrap;\s*width:\s*95%;">[^<]*<\/div>/g, 'white-space: nowrap; width: 95%;"></div>');
  const module = await loadModule(route(f, { "/manga-list": stripped }));
  assert.deepEqual(plain((await module.discoveryFeed("popular", 1)).items), []);
});

test("Scan-VF details and chapters re-check the series page and refuse excluded titles", async () => {
  const f = await fixtures();
  const module = await loadModule(route(f));
  const details = plain(await module.extractDetails(`${BASE}/boruto`));
  assert.equal(details.title, "Boruto");
  assert.deepEqual(details.genres, ["Fantasy", "One Shot"]);
  assert.deepEqual(details.authors, ["Kishimoto Masashi"]);
  assert.equal(details.status, "En cours");
  assert.match(details.description, /Boruto Uzumaki/);
  const chapters = plain(await module.extractChapters("boruto"));
  assert.equal(chapters.length, 4);
  assert.equal(chapters[0].id, `${BASE}/boruto/chapitre-117`);
  assert.equal(chapters[0].number, 117);
  assert.equal(chapters[0].releaseDate, "2026-09-16");
  assert.equal(chapters[0].language, "fr");
  assert.ok(chapters.every((chapter) => chapter.id.startsWith(`${BASE}/boruto/`)));

  const excluded = await loadModule(route(f, { "/boruto": f["details-ecchi"] }));
  await assert.rejects(() => excluded.extractDetails(`${BASE}/boruto`), /excluded by content policy/);
  await assert.rejects(() => excluded.extractChapters(`${BASE}/boruto`), /excluded by content policy/);
  await assert.rejects(() => excluded.extractImages(`${BASE}/boruto/chapitre-117`), /excluded by content policy/);
  const nogenre = await loadModule(route(f, { "/boruto": f["details-nogenre"] }));
  await assert.rejects(() => nogenre.extractDetails(`${BASE}/boruto`), /excluded by content policy/);
  // The reviewed snapshot hides a title even when its page looks clean.
  for (const slug of ["platinum-end", "fairy-tail", "fairy-tail-100-years-quest"]) {
    await assert.rejects(() => module.extractDetails(`${BASE}/${slug}`), /reviewed adult snapshot/);
    await assert.rejects(() => module.extractImages(`${BASE}/${slug}/chapitre-1`), /reviewed adult snapshot/);
  }
  const empty = await loadModule(route(f, { "/boruto": f["details-empty"] }));
  await assert.rejects(() => empty.extractChapters(`${BASE}/boruto`), /no chapters/);
  await assert.rejects(() => module.extractDetails("https://example.com/boruto"), /Invalid Scan-VF series/);
  await assert.rejects(() => module.extractDetails(`${BASE}/manga-list`), /Invalid Scan-VF series/);
});

test("Scan-VF keeps bonus and episode chapter slugs and binds images to the selected title", async () => {
  const f = await fixtures();
  const requests = [];
  const module = await loadModule(route(f, { "/boruto": f["details-special"] }), requests);
  const chapters = plain(await module.extractChapters(`${BASE}/boruto`));
  assert.deepEqual(chapters.map((chapter) => chapter.id), [
    `${BASE}/boruto/chapitre-117`, `${BASE}/boruto/chapitre-9%20%28bonus%29`, `${BASE}/boruto/episode-118`,
  ]);
  assert.equal(chapters[2].number, 118);

  const owned = await loadModule(route(f), requests);
  const pages = plain(await owned.extractImages(`${BASE}/boruto/chapitre-117`));
  assert.deepEqual(pages.map((page) => page.url), [1, 2, 3].map((n) => `${BASE}/uploads/manga/boruto/chapters/chapitre-117/0${n}.jpg`));
  assert.equal(pages[0].headers.Referer, `${BASE}/`);
  // A chapter reference that is not in the title's own chapter list is refused before the reader page is fetched.
  const before = requests.length;
  await assert.rejects(() => owned.extractImages(`${BASE}/boruto/chapitre-999`), /does not belong to the selected title/);
  assert.ok(!requests.slice(before).some((entry) => entry.url.endsWith("/boruto/chapitre-999")));
  await assert.rejects(() => owned.extractImages(`${BASE}/boruto`), /Invalid Scan-VF chapter/);
  await assert.rejects(() => owned.extractImages("https://example.com/boruto/chapitre-117"), /Invalid Scan-VF chapter/);
});

test("Scan-VF refuses partial, external, empty and challenge pages", async () => {
  const f = await fixtures();
  const run = (name) => loadModule(route(f, { "/boruto/chapitre-117": f[name] })).then((m) => m.extractImages(`${BASE}/boruto/chapitre-117`));
  await assert.rejects(() => run("chapter-partial"), /3 of 4 pages/);
  await assert.rejects(() => run("chapter-external"), /externally hosted/);
  await assert.rejects(() => run("chapter-empty"), /no readable pages/);
  const challenge = await loadModule(() => response("<html><head><title>Just a moment...</title></head></html>"));
  await assert.rejects(() => challenge.discoveryFeed("popular", 1), /bot-check/);
  const blocked = await loadModule(() => response("forbidden", 403));
  await assert.rejects(() => blocked.discoveryFeed("popular", 1), /HTTP 403/);
  // Cloudflare's passive analytics script that every page embeds is not a challenge.
  const passive = f["list-1"].replace("</div>\n<div class=\"row\">", "<script src=\"/cdn-cgi/challenge-platform/scripts/jsd/main.js\"></script></div>\n<div class=\"row\">");
  const ok = await loadModule(route(f, { "/manga-list": passive }));
  assert.ok((await ok.discoveryFeed("popular", 1)).items.length > 0);
});
