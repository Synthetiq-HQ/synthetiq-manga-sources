import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const text = (name) => readFile(new URL(`modules/onma/${name}`, root), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));
const STRICT = /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/;
const BASE = "https://www.onma.me";

async function fixtures() {
  const out = {};
  for (const name of ["directory", "latest", "details", "details-adult", "details-nocats", "details-gamma", "chapter", "chapter-foreign", "chapter-partial"]) {
    out[name] = await text(`fixtures/${name}.html`);
  }
  return out;
}

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, headers: {}, body, bodyDropped: false, text: async () => body };
}

const SNAPSHOT = {
  hidden: ["fixture-beta", "fixture-delta"],
  clean: [["fixture-alpha", "Fixture Alpha", "ألفا ; Alpha Fixture"]],
};

async function loadModule(handler, requests = [], snapshot = SNAPSHOT) {
  const clock = { now: 1_000_000_000_000 };
  const context = vm.createContext({
    URL, URLSearchParams, TextDecoder, TextEncoder, clearTimeout,
    setTimeout: (fn, ms) => { clock.now += ms || 0; fn(); return 0; },
    Date: class extends Date { static now() { return clock.now; } },
    fetchv2: async (url, headers) => {
      requests.push(url);
      assert.match(url, STRICT, `not strict RFC 3986: ${url}`);
      assert.equal(headers.Referer, `${BASE}/`);
      assert.ok(new URL(url).hostname === "www.onma.me", `unexpected host ${url}`);
      return handler(url);
    },
  });
  context.globalThis = context;
  let code = await text("index.js");
  code = code.replace(/const SNAPSHOT = \{[^\n]*\};/, `const SNAPSHOT = ${JSON.stringify(snapshot)};`);
  new vm.Script(code, { filename: "modules/onma/index.js" }).runInContext(context);
  return context.SynthetiqModule;
}

function route(f, overrides = {}) {
  return (url) => {
    for (const [pattern, body] of Object.entries(overrides)) if (url.includes(pattern)) return response(body);
    if (url.includes("/manga-list")) return response(f.directory);
    if (url.includes("/latest-release")) return response(f.latest);
    if (/\/manga\/fixture-gamma$/.test(url)) return response(f["details-gamma"]);
    if (/\/manga\/fixture-beta$/.test(url)) return response(f["details-adult"]);
    if (/\/manga\/fixture-alpha\/[^/]+$/.test(url)) return response(f.chapter);
    if (/\/manga\/fixture-alpha$/.test(url)) return response(f.details);
    throw new Error(`Unexpected URL: ${url}`);
  };
}

test("Onma directory feed hides adult labels and snapshot-hidden titles, and live-checks unknown ones", async () => {
  const f = await fixtures();
  const requests = [];
  const module = await loadModule(route(f), requests);
  const feed = await module.discoveryFeed("all", 1);
  assert.deepEqual(plain(feed.items.map((item) => item.title)), ["Fixture Alpha", "Fixture Gamma"]);
  assert.equal(feed.items[0].id, `${BASE}/manga/fixture-alpha`);
  assert.equal(feed.items[0].image, `${BASE}/uploads/manga/fixture-alpha/cover/cover_250x350.jpg`);
  assert.equal(feed.hasMore, true);
  // Alpha is snapshot-clean (no request); beta carries an adult label; delta is hidden; gamma is unknown (one live check).
  assert.deepEqual(requests, [`${BASE}/manga-list`, `${BASE}/manga/fixture-gamma`]);
  const second = await module.discoveryFeed("all", 2);
  assert.ok(requests.includes(`${BASE}/manga-list?page=2`));
  assert.equal(second.items.length, 2);
});

test("Onma latest feed de-duplicates, hides adult titles and caps live checks", async () => {
  const f = await fixtures();
  const requests = [];
  const module = await loadModule(route(f), requests);
  const feed = await module.discoveryFeed("latest", 1);
  assert.deepEqual(plain(feed.items.map((item) => item.title)), ["Fixture Alpha", "Fixture Gamma"]);
  assert.equal(feed.hasMore, true);
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["latest", "all"]);

  // Many unknown titles: at most five live checks per call, the rest are hidden.
  const many = `<div class="mangalist">${Array.from({ length: 9 }, (_, i) => `<div class="manga-item"><a href="${BASE}/manga/unknown-${i}"><div class="right-image"><img src="/uploads/manga/unknown-${i}/cover/c.jpg"/></div></a><div class="content-left"><h3 class="manga-heading pull-right"><a href="${BASE}/manga/unknown-${i}">Unknown ${i}</a></h3></div></div>`).join("")}</div>`;
  const calls = [];
  const capped = await loadModule((url) => {
    calls.push(url);
    return url.includes("/latest-release") ? response(many) : response(f["details-gamma"]);
  });
  const result = await capped.discoveryFeed("latest", 1);
  assert.equal(calls.filter((url) => url.includes("/manga/unknown-")).length, 5);
  assert.equal(result.items.length, 5);
  await assert.rejects(() => (async () => (await loadModule(() => response("<html></html>"))).discoveryFeed("latest", 1))(), /returned no titles/);
});

test("Onma search uses the reviewed snapshot (names and alternative names) and never the robots-disallowed endpoint", async () => {
  const f = await fixtures();
  const requests = [];
  const module = await loadModule(route(f), requests);
  const byTitle = await module.searchResults("fixture alpha", 1);
  assert.deepEqual(plain(byTitle.items.map((item) => item.title)), ["Fixture Alpha"]);
  const byAlt = await module.searchResults("ألفا", 1);
  assert.deepEqual(plain(byAlt.items.map((item) => item.title)), ["Fixture Alpha"]);
  assert.deepEqual(plain(await module.searchResults("qqqzzz", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("   ", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("fixture", 2)), { items: [], hasMore: false });
  // Adult-themed query: nothing, and hidden titles never surface from the live letter page either.
  const adult = await module.searchResults("fixture beta", 1);
  assert.deepEqual(plain(adult.items), []);
  assert.ok(requests.every((url) => !/\/search|\/filterList/.test(url)), requests.join(" "));
  // A title newer than the snapshot is found on the live letter page and live-checked.
  const fresh = await module.searchResults("fixture gamma", 1);
  assert.deepEqual(plain(fresh.items.map((item) => item.title)), ["Fixture Gamma"]);
  assert.ok(requests.includes(`${BASE}/manga-list?alpha=F`));
});

test("Onma details and chapters are parsed and refused when adult, uncategorised or snapshot-hidden", async () => {
  const f = await fixtures();
  const requests = [];
  const module = await loadModule(route(f), requests);
  const details = await module.extractDetails(`${BASE}/manga/fixture-alpha`);
  assert.equal(details.title, "Fixture Alpha");
  assert.equal(details.status, "مستمرة");
  assert.equal(details.author, "Fixture Author");
  assert.equal(details.description, "وصف تجريبي للمانجا.");
  assert.ok(details.genres.includes("أكشن"));
  assert.equal(details.image, `${BASE}/uploads/manga/fixture-alpha/cover/cover_250x350.jpg`);

  const chapters = await module.extractChapters("fixture-alpha");
  assert.deepEqual(plain(chapters.map((chapter) => chapter.number)), [3, 2.5, 2, 1]);
  assert.equal(chapters[0].id, `${BASE}/manga/fixture-alpha/3`);
  assert.equal(chapters[0].releaseDate, "2026-12-17");
  assert.equal(chapters[0].language, "ar");
  assert.ok(chapters.every((chapter) => chapter.id.startsWith(`${BASE}/manga/fixture-alpha/`)));

  const adult = loadModule(route(f, { "/manga/fixture-alpha": f["details-adult"] }));
  await assert.rejects(async () => (await adult).extractDetails("fixture-alpha"), /excluded by content policy/);
  await assert.rejects(async () => (await adult).extractChapters("fixture-alpha"), /excluded by content policy/);
  const nocats = loadModule(route(f, { "/manga/fixture-alpha": f["details-nocats"] }));
  await assert.rejects(async () => (await nocats).extractDetails("fixture-alpha"), /excluded by content policy/);
  const before = requests.length;
  await assert.rejects(() => module.extractDetails("fixture-beta"), /excluded by content policy/);
  await assert.rejects(() => module.extractChapters("fixture-beta"), /excluded by content policy/);
  assert.equal(requests.length, before, "snapshot-hidden titles must not even be fetched");
  await assert.rejects(() => module.extractDetails("https://example.com/manga/fixture-alpha"), /Invalid Manga Online series/);
  await assert.rejects(() => module.extractDetails("https://www.onma.me/manga-list/category/mature"), /Invalid Manga Online series/);
});

test("Onma page images are bound to the title that passed the check", async () => {
  const f = await fixtures();
  const requests = [];
  const module = await loadModule(route(f), requests);
  const pages = await module.extractImages(`${BASE}/manga/fixture-alpha/3`);
  assert.deepEqual(plain(pages.map((page) => page.url)), [1, 2, 3].map((n) => `${BASE}/uploads/manga/fixture-alpha/chapters/3/0${n}.jpg`));
  assert.equal(pages[0].headers.Referer, `${BASE}/`);
  // Page number suffix and relative ids are accepted.
  assert.equal((await module.extractImages("fixture-alpha/3/2".replace(/^/, "manga/"))).length, 3);

  // A chapter id that is not one of the title's own chapters is refused (series page lists 3, 2.5, 2, 1).
  await assert.rejects(() => module.extractImages(`${BASE}/manga/fixture-alpha/99`), /does not belong to the selected title/);
  // A crafted reference to another title is checked against that title (adult, snapshot-hidden) and refused.
  await assert.rejects(() => module.extractImages(`${BASE}/manga/fixture-beta/3`), /excluded by content policy/);
  const unknownAdult = await loadModule(route(f, { "/manga/fixture-gamma": f["details-adult"] }));
  await assert.rejects(() => unknownAdult.extractImages(`${BASE}/manga/fixture-gamma/3`), /excluded by content policy/);
  // Images that point at another title's folder are dropped, and a short list is an error.
  const foreign = await loadModule(route(f, { "/manga/fixture-alpha/3": f["chapter-foreign"] }));
  await assert.rejects(() => foreign.extractImages(`${BASE}/manga/fixture-alpha/3`), /returned 2 of 3 pages/);
  const partial = await loadModule(route(f, { "/manga/fixture-alpha/3": f["chapter-partial"] }));
  await assert.rejects(() => partial.extractImages(`${BASE}/manga/fixture-alpha/3`), /returned 2 of 3 pages/);
  const empty = await loadModule(route(f, { "/manga/fixture-alpha/3": "<html><body>no pages</body></html>" }));
  await assert.rejects(() => empty.extractImages(`${BASE}/manga/fixture-alpha/3`), /no readable pages/);
  await assert.rejects(() => module.extractImages(`${BASE}/manga/fixture-alpha`), /Invalid Manga Online chapter/);
  await assert.rejects(() => module.extractImages("https://example.com/manga/fixture-alpha/3"), /Invalid Manga Online chapter/);
});

test("Onma refuses Cloudflare challenge pages", async () => {
  const f = await fixtures();
  const module = await loadModule(() => response("<html><head><title>Just a moment...</title></head></html>"));
  await assert.rejects(() => module.discoveryFeed("latest", 1), /bot-check/);
  const beacon = await loadModule(route(f));
  // The passive jsd beacon in normal pages is not a challenge.
  assert.ok((await beacon.discoveryFeed("latest", 1)).items.length > 0);
});
