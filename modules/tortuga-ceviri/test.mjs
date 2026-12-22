import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const text = (name) => readFile(new URL(`modules/tortuga-ceviri/${name}`, root), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));
const STRICT = /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/;
const BASE = "https://tortugaceviri.com";

async function fixtures() {
  const out = {};
  for (const name of ["listing", "search", "search-empty", "details", "details-adult", "chapter", "chapter-foreign-host", "chapter-noimages"]) {
    out[name] = await text(`fixtures/${name}.html`);
  }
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
      requests.push(url);
      assert.match(url, STRICT, `not strict RFC 3986: ${url}`);
      assert.equal(headers.Referer, `${BASE}/`);
      return handler(url);
    },
  });
  context.globalThis = context;
  new vm.Script(await text("index.js"), { filename: "modules/tortuga-ceviri/index.js" }).runInContext(context);
  return context.SynthetiqModule;
}

// Every title page is the same fixture (usogui) unless overridden.
function route(f, overrides = {}) {
  return (url) => {
    for (const [pattern, body] of Object.entries(overrides)) if (url.includes(pattern)) return response(body);
    if (url.includes("?m_orderby=")) return response(f.listing);
    if (url.includes("?s=")) return response(f.search);
    if (/\/manga\/berserk\/$/.test(url)) return response(f["details-adult"]);
    if (/\/manga\/[^/]+\/$/.test(url)) return response(f.details);
    if (/\/manga\/[^/]+\/[^/]+\/$/.test(url)) return response(f.chapter);
    throw new Error(`Unexpected URL: ${url}`);
  };
}

test("listing hides +18 cards, snapshot-hidden and unverified titles; reads the site pager", async () => {
  const f = await fixtures();
  const module = await loadModule(route(f));
  const popular = await module.discoveryFeed("popular", 1);
  // usogui is in the clean snapshot, issak is snapshot-hidden, berserk carries the badge; fixture-unknown is checked live and passes.
  assert.deepEqual(plain(popular.items.map((i) => i.title)), ["Usogui", "Fixture Unknown"]);
  assert.equal(popular.hasMore, true);
  assert.equal(popular.items[0].id, `${BASE}/manga/usogui/`);
  assert.equal(popular.items[0].image, `${BASE}/wp-content/uploads/2023/09/01v2-175x238.jpg`);
  assert.ok(!("adult" in popular.items[0]));
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((s) => s.id)), ["popular", "latest"]);
});

test("feed requests use the site's own ordering and paging", async () => {
  const f = await fixtures();
  const requests = [];
  const module = await loadModule(route(f), requests);
  await module.discoveryFeed("latest", 1);
  await module.discoveryFeed("popular", 3);
  assert.ok(requests.includes(`${BASE}/manga/?m_orderby=latest`));
  assert.ok(requests.includes(`${BASE}/manga/page/3/?m_orderby=views`));
});

test("search asks the site to drop adult titles and hides snapshot-hidden hits", async () => {
  const f = await fixtures();
  const requests = [];
  const module = await loadModule(route(f), requests);
  const result = await module.searchResults("usogui", 1);
  assert.deepEqual(plain(result.items.map((i) => i.title)), ["Usogui", "Fixture Unknown"]); // Ore Koi is snapshot-hidden
  assert.equal(result.hasMore, true);
  assert.equal(requests[0], `${BASE}/?s=usogui&post_type=wp-manga&adult=0`);
  await module.searchResults("çeviri deneme", 2);
  assert.ok(requests.some((u) => u === `${BASE}/page/2/?s=%C3%A7eviri+deneme&post_type=wp-manga&adult=0`));
  assert.deepEqual(plain(await module.searchResults("   ", 1)), { items: [], hasMore: false });
  const empty = await loadModule(route(f, { "?s=": f["search-empty"] }));
  assert.deepEqual(plain(await empty.searchResults("zzzz", 1)), { items: [], hasMore: false });
  const lost = await loadModule(route(f, { "?s=": "<html><body>weird</body></html>" }));
  await assert.rejects(() => lost.searchResults("zzzz", 1), /not recognised/);
});

test("titles outside the snapshot are checked live (capped) and refused when marked +18 or explicit", async () => {
  const f = await fixtures();
  const requests = [];
  const module = await loadModule(route(f, { "/manga/fixture-unknown/": f["details-adult"] }), requests);
  const result = await module.searchResults("usogui", 1);
  assert.deepEqual(plain(result.items.map((i) => i.title)), ["Usogui"]);
  // verdict is remembered: no second title-page request
  await module.searchResults("usogui", 1);
  assert.equal(requests.filter((u) => u.endsWith("/manga/fixture-unknown/")).length, 1);
  // Not more than maxLiveChecks title pages per call.
  const many = Array.from({ length: 9 }, (_, i) => f.search.match(/<div class="row c-tabs-item__content">[\s\S]*?(?=<div class="row c-tabs-item__content">|<\/div><\/div><\/div><div class="wp-pagenavi">)/g)[2].replace(/fixture-unknown/g, `new-title-${i}`).replace(/Fixture Unknown/g, `New Title ${i}`)).join("");
  const reqs2 = [];
  const capped = await loadModule(route(f, { "?s=": `<html><body class="search search-results">${many}</body></html>` }), reqs2);
  const out = await capped.searchResults("new", 1);
  assert.equal(out.items.length, 5);
  assert.equal(reqs2.filter((u) => /new-title-/.test(u)).length, 5);
  const explicit = f.search.replace(/fixture-unknown/g, "sexy-demo").replace(/Fixture Unknown/g, "Sexy Demo");
  const m2 = await loadModule(route(f, { "?s=": explicit }));
  assert.deepEqual(plain((await m2.searchResults("x", 1)).items.map((i) => i.title)), ["Usogui"]);
});

test("details parse the title page and refuse +18 titles regardless of the snapshot", async () => {
  const f = await fixtures();
  const module = await loadModule(route(f));
  const details = await module.extractDetails(`${BASE}/manga/usogui/`);
  assert.equal(details.title, "Usogui");
  assert.equal(details.id, `${BASE}/manga/usogui/`);
  assert.match(details.image, /^https:\/\/tortugaceviri\.com\/wp-content\/uploads\//);
  assert.ok(details.description.length > 20);
  assert.ok(details.authors.length >= 1);
  assert.deepEqual(plain(details.genres), []);
  assert.equal(await module.extractDetails("/manga/usogui").then((d) => d.id), `${BASE}/manga/usogui/`);
  await assert.rejects(() => module.extractDetails(`${BASE}/manga/berserk/`), /\+18/);
  await assert.rejects(() => module.extractChapters(`${BASE}/manga/berserk/`), /\+18/);
  await assert.rejects(() => module.extractDetails(`${BASE}/manga/some-hentai-title/`), /explicit word/);
  await assert.rejects(() => module.extractDetails("https://evil.example/manga/usogui/"), /Invalid/);
  const unreadable = await loadModule(route(f, { "/manga/usogui/": "<html><body>no profile</body></html>" }));
  await assert.rejects(() => unreadable.extractDetails(`${BASE}/manga/usogui/`), /cannot be checked/);
});

test("chapters keep only the selected series, skip premium rows and parse numbers and dates", async () => {
  const f = await fixtures();
  const module = await loadModule(route(f));
  const chapters = await module.extractChapters(`${BASE}/manga/usogui/`);
  assert.deepEqual(plain(chapters.map((c) => c.id)), [
    `${BASE}/manga/usogui/usogui-284-5/`,
    `${BASE}/manga/usogui/usogui-284/`,
    `${BASE}/manga/usogui/usogui-283/`,
    `${BASE}/manga/usogui/usogui-282/`,
  ]);
  assert.equal(chapters[0].number, 284.5);
  assert.equal(chapters[0].releaseDate, "2026-11-13");
  assert.equal(chapters[0].language, "tr");
  const truncated = await loadModule(route(f, { "/manga/usogui/": f.details.replace(/<\/html>\s*$/, "") }));
  await assert.rejects(() => truncated.extractChapters(`${BASE}/manga/usogui/`), /incomplete/);
});

test("images are bound to the chapter's own title and only allowed hosts are served", async () => {
  const f = await fixtures();
  const module = await loadModule(route(f));
  const pages = await module.extractImages(`${BASE}/manga/usogui/usogui-284/`);
  assert.equal(pages.length, 3);
  assert.deepEqual(plain(pages.map((p) => new URL(p.url).hostname)), ["c.mng1.lol", "c.mng1.lol", "tortugaceviri.com"]);
  assert.ok(pages.every((p) => p.headers.Referer === `${BASE}/` && STRICT.test(p.url) && !/\s/.test(p.url)));
  // chapter that is not in the series list, and an adult title's chapter, are refused
  await assert.rejects(() => module.extractImages(`${BASE}/manga/usogui/not-a-chapter/`), /does not belong/);
  await assert.rejects(() => module.extractImages(`${BASE}/manga/other-title/usogui-284/`), /does not belong/);
  await assert.rejects(() => module.extractImages(`${BASE}/manga/berserk/berserk-386/`), /\+18/);
  await assert.rejects(() => module.extractImages("https://evil.example/manga/usogui/usogui-284/"), /Invalid/);
  const foreign = await loadModule(route(f, { "/manga/usogui/usogui-284/": f["chapter-foreign-host"] }));
  await assert.rejects(() => foreign.extractImages(`${BASE}/manga/usogui/usogui-284/`), /unsupported host/);
  const none = await loadModule(route(f, { "/manga/usogui/usogui-284/": f["chapter-noimages"] }));
  await assert.rejects(() => none.extractImages(`${BASE}/manga/usogui/usogui-284/`), /no readable pages/);
});

test("bot-check pages are reported instead of parsed", async () => {
  const module = await loadModule(() => response("<html><head><title>Just a moment...</title></head></html>", 403));
  await assert.rejects(() => module.discoveryFeed("popular", 1), /bot-check/);
});

test("snapshot-hidden titles are refused by details, chapters and images, even without a +18 badge", async () => {
  const f = await fixtures();
  const module = await loadModule(route(f)); // every title page is a badge-free fixture
  for (const slug of ["kakegurui", "girls-of-the-wilds", "houkago-x-ponytail", "ore-koi", "jigokuren-love-in-hell", "maken-x", "akame-ga-kill", "vagabond", "nisekoi", "issak"]) {
    const series = `${BASE}/manga/${slug}/`;
    await assert.rejects(() => module.extractDetails(series), /hidden by the reviewed/, slug);
    await assert.rejects(() => module.extractChapters(series), /hidden by the reviewed/, slug);
    await assert.rejects(() => module.extractImages(`${series}${slug}-1/`), /hidden by the reviewed/, slug);
  }
  // a clean-snapshot title still reads
  assert.equal((await module.extractDetails(`${BASE}/manga/usogui/`)).title, "Usogui");
});
