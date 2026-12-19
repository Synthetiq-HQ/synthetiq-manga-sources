import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

const root = new URL("../modules/ccel/", import.meta.url);
const source = await readFile(new URL("index.js", root), "utf8");
const manifest = JSON.parse(await readFile(new URL("manifest.json", root), "utf8"));
const fixture = (name) => readFile(new URL(`fixtures/${name}`, root), "utf8");
const fixtures = {
  epub: await fixture("format-epub.html"),
  pdf: await fixture("format-pdf.html"),
  details: await fixture("details.html"),
  nofree: await fixture("details-nofree.html"),
  search: await fixture("search.html"),
  empty: await fixture("search-empty.html"),
};
const plain = (value) => JSON.parse(JSON.stringify(value));
const ok = (body, extra = {}) => ({ ok: true, status: 200, body, finalUrl: "https://www.ccel.org/", ...extra });

function runtime(route) {
  const calls = [];
  const context = vm.createContext({
    URL,
    setTimeout: (fn) => { fn(); return 0; },
    fetchv2: async (url, headers, method, body, options) => {
      calls.push({ url, headers, method, body, options });
      const custom = route && route(url);
      if (custom) return custom;
      if (url.endsWith("/index/format/epub")) return ok(fixtures.epub);
      if (url.endsWith("/index/format/pdf")) return ok(fixtures.pdf);
      if (url.includes("/search?")) return ok(url.includes("zzqx") ? fixtures.empty : fixtures.search);
      if (url.includes("/ccel/lawrence/practice/")) return ok(fixtures.details);
      throw new Error(`Unexpected URL ${url}`);
    },
  });
  context.globalThis = context;
  vm.runInContext(source, context, { timeout: 2000 });
  return { module: context.SynthetiqModule, calls };
}

test("manifest is a beta publication module restricted to ccel.org", () => {
  assert.equal(manifest.contentType, "publication");
  assert.equal(manifest.version, "0.1.0");
  assert.equal(manifest.releaseTrack, "beta");
  assert.deepEqual(manifest.allowedHosts, ["ccel.org", "www.ccel.org"]);
  for (const capability of ["search", "details", "resources", "discovery"]) assert.ok(manifest.capabilities.includes(capability));
});

test("only publication handlers and discovery are exported", () => {
  assert.deepEqual(Object.keys(runtime().module).sort(), ["discoveryFeed", "discoveryHome", "extractDetails", "extractResources", "searchResults"]);
});

test("search matches title or author locally, paginates and keeps stable ids", async () => {
  const { module, calls } = runtime();
  const byTitle = plain(await module.searchResults("presence of god", 1));
  assert.equal(byTitle.items[0].id, "lawrence/practice");
  assert.equal(byTitle.items[0].href, "https://www.ccel.org/ccel/lawrence/practice/");
  assert.equal(byTitle.hasMore, false);
  const byAuthor = plain(await module.searchResults("Teresa", 1));
  assert.deepEqual(byAuthor.items.map((item) => item.id), ["teresa/life"]);
  assert.equal(calls.filter((call) => call.url.includes("/index/format/")).length, 2, "indexes load once");
  const all = plain(await module.discoveryFeed("all", 1));
  assert.equal(all.items.length, 20);
  assert.equal(all.hasMore, true);
  const second = plain(await module.discoveryFeed("all", 2));
  assert.ok(second.items.length > 0);
  assert.equal(new Set([...all.items, ...second.items].map((item) => item.id)).size, all.items.length + second.items.length);
});

test("a query with no local or site result is an empty successful page", async () => {
  const { module } = runtime();
  assert.deepEqual(plain(await module.searchResults("zzqxjkvv", 1)), { items: [], hasMore: false });
});

test("site search fallback hides works that have no free EPUB or PDF", async () => {
  const { module, calls } = runtime();
  const result = plain(await module.searchResults("grace and obedience", 1));
  assert.deepEqual(result.items.map((item) => item.id), ["lawrence/practice"]);
  assert.equal(result.hasMore, true);
  assert.match(result.items[0].image, /^https:\/\/www\.ccel\.org\/ccel\/lawrence\/practice\/files\//);
  assert.ok(result.items[0].description.length > 20);
  assert.match(calls.at(-1).url, /\/search\?text=grace%20and%20obedience&booksOnly=on&orderBy=Popularity$/);
});

test("discovery exposes popular and classic feeds", async () => {
  const { module } = runtime();
  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["popular", "classics"]);
  assert.deepEqual(home.sections[0].items.map((item) => item.id), ["lawrence/practice"]);
  const classics = plain(await module.discoveryFeed("classics", 1));
  assert.ok(classics.items.length > 0);
  const popular = plain(await module.discoveryFeed("popular", 2));
  assert.equal(popular.items[0].id, "lawrence/practice");
});

test("details and resources come from the work page, EPUB before PDF", async () => {
  const { module, calls } = runtime();
  const details = plain(await module.extractDetails("lawrence/practice"));
  assert.equal(details.id, "lawrence/practice");
  assert.equal(details.title, "Practice of the Presence of God: The Best Rule of Holy Life");
  assert.equal(details.author, "Brother Lawrence");
  assert.match(details.description, /Brother Lawrence is one of the most admired/);
  assert.deepEqual(details.formats, ["epub", "pdf"]);
  const resources = plain(await module.extractResources("https://www.ccel.org/ccel/lawrence/practice/"));
  assert.deepEqual(resources.map((r) => [r.format, r.url, r.fileName]), [
    ["epub", "https://www.ccel.org/ccel/l/lawrence/practice/cache/practice.epub", "practice.epub"],
    ["pdf", "https://www.ccel.org/ccel/l/lawrence/practice/cache/practice.pdf", "practice.pdf"],
  ]);
  assert.equal(calls.filter((call) => call.url.includes("/ccel/lawrence/practice/")).length, 1, "work page is cached");
  for (const call of calls) {
    assert.equal(call.method, "GET");
    assert.ok(manifest.allowedHosts.includes(new URL(call.url).hostname));
  }
});

test("works without a free EPUB/PDF, unknown ids and bad ids are refused", async () => {
  const { module } = runtime((url) => (url.includes("/ccel/lawrence/practice/") ? ok(fixtures.nofree) : null));
  await assert.rejects(() => module.extractResources("lawrence/practice"), /free EPUB or PDF/);
  await assert.rejects(() => module.extractDetails("chesterton/thingsconsidered"), /free EPUB or PDF/);
  await assert.rejects(() => module.extractDetails("../etc/passwd"), /Invalid CCEL/);
  await assert.rejects(() => module.extractDetails("justonesegment"), /Invalid CCEL/);
});

test("bot checks, HTTP errors, empty bodies, partial indexes and off-site redirects fail loudly", async () => {
  await assert.rejects(() => runtime((url) => (url.endsWith("/epub") ? ok("<html>" + "x".repeat(300) + "Just a moment...</html>") : null)).module.searchResults("a"), /bot-check/);
  await assert.rejects(() => runtime((url) => (url.endsWith("/epub") ? { ok: false, status: 403, body: "" } : null)).module.searchResults("a"), /HTTP 403/);
  await assert.rejects(() => runtime((url) => (url.endsWith("/epub") ? ok("") : null)).module.searchResults("a"), /empty page/);
  const tiny = fixtures.epub.replace(/<p class="List2">[\s\S]*<\/p>/, '<p class="List2"><a href="/ccel/a/b.html">One</a></p>');
  await assert.rejects(() => runtime((url) => (url.endsWith("/epub") ? ok(tiny) : null)).module.searchResults("a"), /incomplete/);
  await assert.rejects(() => runtime((url) => (url.endsWith("/epub") ? ok(fixtures.epub, { finalUrl: "https://example.com/" }) : null)).module.searchResults("a"), /redirected away/);
});
