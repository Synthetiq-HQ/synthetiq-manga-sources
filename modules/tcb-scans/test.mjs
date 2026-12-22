import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const dir = new URL("./", import.meta.url);
const read = (name) => readFile(new URL(name, dir), "utf8");
const BASE = "https://tcbonepiecechapters.com";

async function load(fetchv2) {
  const context = vm.createContext({ URL, URLSearchParams, TextDecoder, TextEncoder, setTimeout, clearTimeout, fetchv2 });
  context.globalThis = context;
  new vm.Script(await read("index.js"), { filename: "modules/tcb-scans/index.js" }).runInContext(context);
  return context.SynthetiqModule;
}
const ok = (body) => ({ ok: true, status: 200, body, text: async () => body });

async function fixtures() {
  return {
    search: await read("fixtures/search.html"),
    home: await read("fixtures/home.html"),
    details: await read("fixtures/details.html"),
    chapter: await read("fixtures/chapter.html"),
  };
}

function router(fx, seen = [], overrides = {}) {
  return async (url) => {
    seen.push(url);
    if (overrides[url]) return overrides[url];
    if (url === `${BASE}/projects`) return ok(fx.search);
    if (url === `${BASE}/`) return ok(fx.home);
    if (/\/mangas\/5\/one-piece$/.test(url)) return ok(fx.details);
    if (/\/chapters\/8017\//.test(url)) return ok(fx.chapter);
    return { ok: false, status: 404, body: "" };
  };
}

test("manifest has the required key set and only the two hosts", async () => {
  const manifest = JSON.parse(await read("manifest.json"));
  for (const key of ["id", "familyID", "legacyIDs", "name", "version", "contractVersion", "minimumAppVersion", "contentType", "language", "contentRating", "releaseTrack", "status", "capabilities", "baseURL", "universalLink", "entry", "icon", "allowedHosts", "limits", "attribution"]) {
    assert.ok(key in manifest, key);
  }
  assert.deepEqual(manifest.allowedHosts.slice().sort(), ["cdn.onepiecechapters.com", "tcbonepiecechapters.com"]);
  assert.equal(manifest.version, "0.1.0");
});

test("search lists only reviewed series, filters by query, hides unreviewed", async () => {
  const fx = await fixtures();
  const module = await load(router(fx));
  const all = await module.searchResults("", 1);
  assert.deepEqual(Array.from(all.items, (item) => item.title), ["Ace Novel - Manga Adaptation", "Black Clover", "One Piece"]);
  assert.ok(all.items.every((item) => item.id.startsWith(`${BASE}/mangas/`) && item.image.startsWith("https://cdn.onepiecechapters.com/")));
  assert.equal(all.items.some((item) => /unreviewed/i.test(item.title)), false);
  assert.deepEqual(Array.from((await module.searchResults("clover", 1)).items, (item) => item.title), ["Black Clover"]);
  assert.equal((await module.searchResults("zzzz nothing", 1)).items.length, 0);
  assert.equal((await module.searchResults("one", 2)).items.length, 0);
});

test("discovery home returns popular and latest sections; latest follows the home page", async () => {
  const fx = await fixtures();
  const module = await load(router(fx));
  const home = await module.discoveryHome();
  assert.deepEqual(Array.from(home.sections, (section) => section.id), ["popular", "latest"]);
  assert.equal(home.sections[1].items[0].title, "One Piece");
  assert.equal((await module.discoveryFeed("latest", 1)).items.length, 3);
});

test("details and chapters belong to the requested reviewed series", async () => {
  const fx = await fixtures();
  const module = await load(router(fx));
  const id = `${BASE}/mangas/5/one-piece`;
  const details = await module.extractDetails(id);
  assert.equal(details.title, "One Piece");
  assert.match(details.description, /Luffy/);
  assert.match(details.image, /^https:\/\/cdn\.onepiecechapters\.com\//);
  const chapters = await module.extractChapters(id);
  assert.deepEqual(Array.from(chapters, (chapter) => chapter.number), [1202, 1201, 1200, 1]);
  assert.ok(chapters.every((chapter) => chapter.id.startsWith(`${BASE}/chapters/`) && chapter.id.includes("one-piece-")));
  assert.equal(chapters.some((chapter) => /bleach/.test(chapter.id)), false);
  assert.equal(chapters[0].title, "Chapter 1202 - I Want to Live");
  await assert.rejects(() => module.extractDetails(`${BASE}/mangas/99/fixture-unreviewed`), /unreviewed/);
  await assert.rejects(() => module.extractChapters(`${BASE}/mangas/5/not-one-piece`), /unreviewed/);
  await assert.rejects(() => module.extractChapters("https://evil.example/mangas/5/one-piece"), /Invalid/);
});

test("images: CDN-only, strict URLs, Referer, chapter ownership enforced", async () => {
  const fx = await fixtures();
  const seen = [];
  const module = await load(router(fx, seen));
  const pages = await module.extractImages(`${BASE}/chapters/8017/one-piece-chapter-1202`);
  assert.equal(pages.length, 4);
  assert.ok(pages.every((page) => page.url.startsWith("https://cdn.onepiecechapters.com/file/CDN-M-A-N/") && page.headers.Referer === `${BASE}/`));
  assert.ok(pages.every((page) => !/[\s\[\]"<>]/.test(page.url)));
  await assert.rejects(() => module.extractImages(`${BASE}/mangas/5/one-piece`), /Invalid/);
  await assert.rejects(() => module.extractImages("https://evil.example/chapters/8017/one-piece-chapter-1202"), /Invalid/);
  // chapter whose page links to a different series than its slug
  const swapped = fx.chapter.replace(/\/mangas\/5\/one-piece/g, "/mangas/2/bleach");
  const other = await load(router(fx, [], { [`${BASE}/chapters/8017/one-piece-chapter-1202`]: ok(swapped) }));
  await assert.rejects(() => other.extractImages(`${BASE}/chapters/8017/one-piece-chapter-1202`), /does not belong/);
  // chapter whose series is not reviewed
  const unknown = fx.chapter.replace(/\/mangas\/5\/one-piece/g, "/mangas/99/one-piece");
  const unreviewed = await load(router(fx, [], { [`${BASE}/chapters/8017/one-piece-chapter-1202`]: ok(unknown) }));
  await assert.rejects(() => unreviewed.extractImages(`${BASE}/chapters/8017/one-piece-chapter-1202`), /reviewed/);
});

test("fail closed: zero images, empty body, HTTP errors, adult text, bot check", async () => {
  const fx = await fixtures();
  const url = `${BASE}/chapters/8017/one-piece-chapter-1202`;
  const noImages = await load(router(fx, [], { [url]: ok(fx.chapter.replace(/<img class="fixed-ratio-content"[^>]*\/>/g, "")) }));
  await assert.rejects(() => noImages.extractImages(url), /no readable page images/);
  const foreignImages = await load(router(fx, [], { [url]: ok(fx.chapter.replace(/https:\/\/cdn\.onepiecechapters\.com/g, "https://other.example")) }));
  await assert.rejects(() => foreignImages.extractImages(url), /no readable page images/);
  const empty = await load(async () => ok(""));
  await assert.rejects(() => empty.searchResults("one", 1), /empty response/);
  const blocked = await load(async () => ({ ok: false, status: 403, body: "no" }));
  await assert.rejects(() => blocked.searchResults("one", 1), /HTTP 403/);
  const adult = await load(router(fx, [], { [url]: ok(fx.chapter.replace(/<title>[^<]*/, "<title>Hentai Chapter")) }));
  await assert.rejects(() => adult.extractImages(url), /adult/);
  const adultSeries = await load(router(fx, [], { [`${BASE}/mangas/5/one-piece`]: ok(fx.details.replace(/<h1([^>]*)>One Piece/, "<h1$1>One Piece Ecchi")) }));
  await assert.rejects(() => adultSeries.extractDetails(`${BASE}/mangas/5/one-piece`), /adult/);
  await assert.rejects(() => adultSeries.extractChapters(`${BASE}/mangas/5/one-piece`), /adult/);
  const challenge = await load(async () => ok("<html>Just a moment...</html>"));
  await assert.rejects(() => challenge.searchResults("one", 1), /bot-check/);
});
