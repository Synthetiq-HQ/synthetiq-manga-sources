import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("./", import.meta.url);
const fx = (name) => readFile(new URL(`./fixtures/${name}`, root), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));
const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, body, text: async () => body, bodyDropped: false });
const BASE = "https://www.mangaverse.site";

async function loadModule(fetchv2) {
  const context = vm.createContext({ URL, URLSearchParams, TextDecoder, TextEncoder, setTimeout: (fn) => fn(), clearTimeout, fetchv2 });
  context.globalThis = context;
  new vm.Script(await readFile(new URL("./index.js", root), "utf8"), { filename: "modules/mangaverse/index.js" }).runInContext(context);
  return context.SynthetiqModule;
}

// Title pages for fixture-* slugs; the fixture series page belongs to fixture-alpha.
function asSlug(html, slug) {
  return html.split("fixture-alpha").join(slug);
}

async function make(overrides = {}) {
  const files = {};
  for (const name of ["search", "search-empty", "search-last", "details", "details-ecchi", "details-yetiskin", "details-nogenre", "details-long",
    "chapter", "chapter-locked", "chapter-locked-withpages", "chapter-adult", "chapter-noflag", "chapter-other-series", "chapter-foreign-host", "chapter-nopages"]) {
    files[name] = await fx(`${name}.html`);
  }
  files.sitemap = await fx("sitemap.xml");
  const requests = [];
  const module = await loadModule(async (url, headers) => {
    requests.push({ url, headers });
    assert.match(url, /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/, `not strict RFC 3986: ${url}`);
    if (overrides.fetch) {
      const custom = overrides.fetch(url, files);
      if (custom) return custom;
    }
    if (url.endsWith("/sitemap.xml")) return response(files.sitemap);
    if (url.startsWith(`${BASE}/kesfet?`)) {
      if (url.includes("q=zzzz")) return response(files["search-empty"]);
      return response(url.includes("sayfa=2") ? files["search-last"] : files.search);
    }
    const chapter = url.match(/\/seri\/([a-z0-9-]+)\/([0-9.]+)$/);
    if (chapter) {
      const name = { 1: "chapter", 5: "chapter-locked", 4: "chapter-locked-withpages", 9: "chapter-adult", 8: "chapter-noflag", 7: "chapter-other-series", 6: "chapter-foreign-host", 3: "chapter-nopages" }[chapter[2]] || "chapter";
      return response(asSlug(files[name], chapter[1]));
    }
    const series = url.match(/\/seri\/([a-z0-9-]+)$/);
    if (series) {
      const slug = series[1];
      const name = slug === "fixture-ecchi" ? "details-ecchi" : slug === "fixture-yetiskin" ? "details-yetiskin" : slug === "fixture-nogenre" ? "details-nogenre" : slug === "fixture-long" ? "details-long" : "details";
      return response(asSlug(files[name], slug));
    }
    return response("", 404);
  });
  return { module, requests };
}

test("Mangaverse parses search, feeds, details, open chapters and page images", async () => {
  const { module, requests } = await make();
  const search = plain(await module.searchResults("fixture", 1));
  // fixture-ecchi is tagged Ecchi on its own title page: hidden.
  assert.deepEqual(search.items.map((item) => item.title), ["Fixture & Alpha", "Fixture Beta"]);
  assert.equal(search.items[0].id, `${BASE}/seri/fixture-alpha`);
  assert.equal(search.items[0].image, "https://media.mangaverse.site/kapaklar/fixture-alpha.webp");
  assert.equal(search.hasMore, true);
  assert.deepEqual(plain(await module.searchResults("zzzz", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("   ", 1)), { items: [], hasMore: false });
  assert.equal((await module.searchResults("fixture", 2)).hasMore, false);
  assert.ok(requests.some((r) => r.url === `${BASE}/kesfet?q=fixture&sirala=populer`));
  assert.ok(requests.some((r) => r.url === `${BASE}/kesfet?q=fixture&sirala=populer&sayfa=2`));

  const details = plain(await module.extractDetails(search.items[0].id));
  assert.equal(details.title, "Fixture & Alpha");
  assert.equal(details.description, "Bir test serisi.\n\nİkinci satır & son.");
  assert.deepEqual(details.genres, ["Aksiyon", "Fantastik"]);
  assert.equal(details.type, "manhwa");
  assert.deepEqual(details.authors, ["Yazar Bir", "Çizer İki"]);
  assert.equal(details.status, "Güncel");
  assert.equal(details.year, "2026");

  // Chapters 5 (coins) and 4 (members only) are locked: never listed.
  const chapters = plain(await module.extractChapters(search.items[0].id));
  assert.deepEqual(chapters.map((chapter) => chapter.number), [3, 2.5, 2, 1]);
  assert.equal(chapters[1].title, "Bölüm 2.5 - Ara Bölüm");
  assert.equal(chapters[0].title, "Bölüm 3");
  assert.ok(chapters.every((chapter) => chapter.language === "tr" && chapter.id.startsWith(`${BASE}/seri/fixture-alpha/`)));

  const pages = plain(await module.extractImages(`${BASE}/seri/fixture-alpha/1`));
  assert.equal(pages.length, 3);
  assert.ok(pages.every((page) => page.url.startsWith("https://media.mangaverse.site/") && page.headers.Referer === `${BASE}/`));

  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["popular", "latest"]);
  assert.deepEqual(home.sections[0].items.map((item) => item.href.split("/").pop()), ["fixture-alpha", "fixture-beta"]);
  const feed = plain(await module.discoveryFeed("latest", 1));
  assert.equal(feed.hasMore, true);
  assert.ok(requests.some((r) => r.url === `${BASE}/kesfet?sirala=guncel`));

  await assert.rejects(() => module.extractDetails("https://example.com/seri/x"), /Invalid Mangaverse/);
  await assert.rejects(() => module.extractImages(`${BASE}/seri/fixture-alpha`), /Invalid Mangaverse/);
});

test("Mangaverse hides adult titles and refuses them in details, chapters and images", async () => {
  const { module } = await make();
  for (const slug of ["fixture-ecchi", "fixture-yetiskin", "fixture-nogenre"]) {
    await assert.rejects(() => module.extractDetails(`${BASE}/seri/${slug}`), /not available in this module/);
    await assert.rejects(() => module.extractChapters(`${BASE}/seri/${slug}`), /not available in this module/);
    await assert.rejects(() => module.extractImages(`${BASE}/seri/${slug}/1`), /not available in this module/);
  }
  // The site's own is_adult flag on the reader page: true or missing both refuse.
  await assert.rejects(() => module.extractImages(`${BASE}/seri/fixture-alpha/9`), /not available in this module/);
  await assert.rejects(() => module.extractImages(`${BASE}/seri/fixture-alpha/8`), /could not be read/);
});

test("Mangaverse never serves locked chapters and binds chapters to their title", async () => {
  const { module } = await make();
  await assert.rejects(() => module.extractImages(`${BASE}/seri/fixture-alpha/5`), /locked/);
  await assert.rejects(() => module.extractImages(`${BASE}/seri/fixture-alpha/4`), /locked/);
  await assert.rejects(() => module.extractImages(`${BASE}/seri/fixture-alpha/7`), /does not belong to the selected title/);
  await assert.rejects(() => module.extractImages(`${BASE}/seri/fixture-alpha/6`), /no readable pages/);
  await assert.rejects(() => module.extractImages(`${BASE}/seri/fixture-alpha/3`), /no readable pages/);
  // A chapter page that answers for another chapter number is refused.
  const { module: other } = await make({ fetch: (url, files) => (/fixture-alpha\/2$/.test(url) ? response(files.chapter) : null) });
  await assert.rejects(() => other.extractImages(`${BASE}/seri/fixture-alpha/2`), /does not belong to the selected title/);
});

test("Mangaverse completes long chapter lists from the sitemap without adding locked rows", async () => {
  const { module, requests } = await make({ fetch: (url, files) => (url.endsWith("/sitemap.xml") ? response(asSlug(files.sitemap, "fixture-long")) : null) });
  const chapters = plain(await module.extractChapters(`${BASE}/seri/fixture-long`));
  assert.equal(chapters.length, 151); // rows 51..150, sitemap 1..50 plus 50.5
  assert.deepEqual(chapters.slice(0, 2).map((c) => c.number), [150, 149]);
  assert.equal(chapters.at(-1).number, 1);
  assert.ok(chapters.some((c) => c.number === 50.5));
  assert.equal(new Set(chapters.map((c) => c.id)).size, chapters.length);
  assert.ok(requests.some((r) => r.url === `${BASE}/sitemap.xml`));
  // Chapters of other series in the sitemap are not mixed in.
  assert.ok(chapters.every((c) => c.id.startsWith(`${BASE}/seri/fixture-long/`)));
});

test("Mangaverse listings use the snapshot, cap live lookups and fail closed", async () => {
  const card = (slug) => `<div><a class="group block" href="/seri/${slug}"><img src="https://media.mangaverse.site/kapaklar/${slug}.webp" alt="${slug} kapağı"/><p class="line-clamp-2">${slug}</p></a></div>`;
  const slugs = Array.from({ length: 9 }, (_, i) => `fixture-unknown-${i}`);
  const { module, requests } = await make({ fetch: (url) => (url.startsWith(`${BASE}/kesfet?`) ? response(`<p>9 seri · sayfa 1/1</p>${slugs.map(card).join("")}`) : null) });
  const result = plain(await module.searchResults("fixture", 1));
  // Unknown titles: at most 5 live title-page checks per call, the rest hidden.
  assert.equal(result.items.length, 5);
  assert.equal(requests.filter((r) => /\/seri\/fixture-unknown-\d$/.test(r.url)).length, 5);
  // A transport failure on a title check hides the title.
  const { module: failing } = await make({ fetch: (url) => (url.startsWith(`${BASE}/kesfet?`) ? response(card("fixture-alpha")) : /\/seri\/fixture-alpha$/.test(url) ? response("", 500) : null) });
  assert.deepEqual(plain(await failing.searchResults("fixture", 1)).items, []);
  // A bot-check page is an error, not content.
  const { module: blocked } = await make({ fetch: () => response("<html><head><title>Just a moment...</title></head></html>") });
  await assert.rejects(() => blocked.searchResults("fixture", 1), /bot-check/);
});
