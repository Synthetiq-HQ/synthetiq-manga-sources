import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const moduleRoot = new URL("./", import.meta.url);
const read = (name) => readFile(new URL(`./${name}`, moduleRoot), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));

async function loadModule(fetchv2, delays = []) {
  const context = vm.createContext({
    URL, URLSearchParams, TextDecoder, TextEncoder, Date, Math, fetchv2,
    setTimeout: (fn, ms) => { delays.push(ms); return setImmediate(fn); },
    clearTimeout,
  });
  context.globalThis = context;
  new vm.Script(await read("index.js"), { filename: "modules/gutenberg/index.js" }).runInContext(context);
  return context.SynthetiqModule;
}

function response(body, url, status = 200) {
  return { ok: status >= 200 && status < 300, status, headers: {}, finalUrl: url, body, bodyDropped: false, text: async () => body };
}

async function router(overrides = {}) {
  const files = {};
  for (const name of ["search", "search-empty", "search-unknown-icon", "shelf-page-1", "shelf-page-2", "subject", "details", "details-adult-shelf", "details-adult-subject", "details-audio", "details-noepub", "details-mismatch", "details-gender", "details-adult-shelf33", "details-sex-subject"]) {
    files[name] = await read(`fixtures/${name}.xml`);
  }
  const calls = [];
  const fetchv2 = async (url, headers, method, body, options) => {
    const u = String(url);
    calls.push({ url: u, headers, method, body, options });
    assert.equal(method, "GET");
    assert.equal(body, null);
    assert.ok(u.startsWith("https://www.gutenberg.org/"), `unexpected host: ${u}`);
    assert.doesNotMatch(u, /[ '"<>]/, "URL must be strict RFC 3986");
    if (overrides.handler) {
      const custom = overrides.handler(u);
      if (custom) return custom;
    }
    if (u.includes("/ebooks/bookshelf/33.opds")) return response(files["shelf-page-2"], u);
    if (u.includes("/ebooks/bookshelf/703.opds")) return response(u.includes("start_index=26") ? files["shelf-page-2"] : files["shelf-page-1"], u);
    if (/\/ebooks\/subject\/\d+\.opds/.test(u)) return response(files.subject, u);
    if (u.includes("/ebooks/search.opds/")) {
      if (u.includes("query=zzzz")) return response(files["search-empty"], u);
      if (u.includes("query=icon")) return response(files["search-unknown-icon"], u);
      return response(files.search, u);
    }
    const match = u.match(/\/ebooks\/(\d+)\.opds$/);
    if (match) {
      const map = { 90001: "details", 90010: "details-adult-shelf", 90011: "details-adult-subject", 90006: "details-audio", 90012: "details-noepub", 90013: "details-mismatch", 90014: "details-gender", 90015: "details-adult-shelf33", 90016: "details-sex-subject" };
      if (map[match[1]]) return response(files[map[match[1]]], u);
      return response("<html>404</html>", u, 404);
    }
    throw new Error(`Unexpected URL: ${u}`);
  };
  return { fetchv2, calls };
}

test("search returns only readable, non-adult books and builds strict OPDS URLs", async () => {
  const { fetchv2, calls } = await router();
  const module = await loadModule(fetchv2);
  const expected = JSON.parse(await read("fixtures/expected.json"));
  const result = plain(await module.searchResults("fixture (tale)'s", 2));
  assert.deepEqual(result, expected.search);
  const listCall = calls.find((call) => call.url.includes("/ebooks/search.opds/"));
  assert.equal(listCall.url, "https://www.gutenberg.org/ebooks/search.opds/?query=fixture%20%28tale%29%27s&start_index=26");
  // adult shelves 703 (paged to the end) and 33, plus the three subject lists
  assert.ok(calls.some((call) => call.url.endsWith("/ebooks/bookshelf/703.opds?start_index=26")));
  assert.ok(calls.some((call) => call.url.endsWith("/ebooks/bookshelf/33.opds?start_index=1")));
  assert.equal(calls.filter((call) => /\/ebooks\/subject\//.test(call.url)).length, 3);
  // second search in the same runtime reuses the loaded blocklist
  const before = calls.length;
  await module.searchResults("fixture", 1);
  assert.equal(calls.length, before + 1);
});

test("empty searches are empty, unknown media icons fail closed, challenge pages throw", async () => {
  const { fetchv2 } = await router();
  const module = await loadModule(fetchv2);
  assert.deepEqual(plain(await module.searchResults("zzzz no match", 1)), { items: [], hasMore: false });
  await assert.rejects(() => module.searchResults("icon", 1), /list format changed/);

  const html = await loadModule((await router({ handler: (u) => response("<!DOCTYPE html><title>Just a moment</title>", u) })).fetchv2);
  await assert.rejects(() => html.searchResults("fixture", 1), /not an OPDS feed/);

  const limited = await router({ handler: (u) => response("slow down", u, 429) });
  const blockedModule = await loadModule(limited.fetchv2);
  await assert.rejects(() => blockedModule.searchResults("fixture", 1), /HTTP 429/);
  assert.equal(limited.calls.length, 1, "no retry storm after 429");

  const offsite = await loadModule((await router({ handler: (u) => ({ ...response("<feed></feed>", u), finalUrl: "https://evil.example/x" }) })).fetchv2);
  await assert.rejects(() => offsite.searchResults("fixture", 1), /unexpected host/);
});

test("the list-level adult filter must load or the module refuses to list", async () => {
  const { fetchv2 } = await router({ handler: (u) => (u.includes("/bookshelf/703") ? response("oops", u, 500) : null) });
  const module = await loadModule(fetchv2);
  await assert.rejects(() => module.searchResults("fixture", 1), /HTTP 500/);
});

test("discovery uses popular and latest feeds with OPDS paging", async () => {
  const { fetchv2, calls } = await router();
  const module = await loadModule(fetchv2);
  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["popular", "latest"]);
  assert.ok(home.sections.every((section) => section.items.length === 2));
  assert.ok(calls.some((call) => call.url === "https://www.gutenberg.org/ebooks/search.opds/?sort_order=downloads&start_index=1"));
  assert.ok(calls.some((call) => call.url === "https://www.gutenberg.org/ebooks/search.opds/?sort_order=release_date&start_index=1"));
  await module.discoveryFeed("latest", 3);
  assert.ok(calls.some((call) => call.url === "https://www.gutenberg.org/ebooks/search.opds/?sort_order=release_date&start_index=51"));
  const feed = await module.discoveryFeed("popular", 1);
  assert.equal(feed.hasMore, true);
});

test("details and resources come from the catalogue record and use cache file URLs", async () => {
  const { fetchv2, calls } = await router();
  const module = await loadModule(fetchv2);
  const expected = JSON.parse(await read("fixtures/expected.json"));
  assert.deepEqual(plain(await module.extractDetails("90001")), expected.details);
  const resources = plain(await module.extractResources("https://www.gutenberg.org/ebooks/90001"));
  assert.deepEqual(resources, expected.resources);
  assert.ok(resources.every((resource) => new URL(resource.url).hostname === "www.gutenberg.org"));
  assert.equal(calls.filter((call) => call.url.endsWith("/ebooks/90001.opds")).length, 1, "record cached between calls");
  await module.extractResources("gutenberg:90001");
  await module.extractResources("90001.opds");
});

test("adult, non-text, EPUB-less and mismatched records are refused", async () => {
  const { fetchv2 } = await router();
  const module = await loadModule(fetchv2);
  await assert.rejects(() => module.extractDetails("90010"), /adult content is excluded: adult category/);
  await assert.rejects(() => module.extractResources("90010"), /adult content is excluded/);
  await assert.rejects(() => module.extractDetails("90011"), /adult content is excluded: adult subject/);
  await assert.rejects(() => module.extractDetails("90015"), /adult content is excluded: adult category/);
  await assert.rejects(() => module.extractDetails("90016"), /adult content is excluded: adult subject/);
  // broad gender/sexuality studies topics are not adult content
  assert.equal((await module.extractDetails("90014")).title, "Fixture Studies in Gender");
  await assert.rejects(() => module.extractDetails("90006"), /not a text book/);
  await assert.rejects(() => module.extractResources("90012"), /no EPUB/);
  await assert.rejects(() => module.extractDetails("90013"), /record mismatch/);
  await assert.rejects(() => module.extractDetails("99999"), /HTTP 404/);
  for (const bad of ["", "abc", "../1", "https://evil.example/ebooks/1", "12345678", "1661;rm"]) {
    await assert.rejects(() => module.extractDetails(bad), /Invalid Project Gutenberg ebook identifier/);
  }
});

test("a book on the loaded adult blocklist is refused even when its record looks clean", async () => {
  const { fetchv2 } = await router();
  const module = await loadModule(fetchv2);
  await module.searchResults("fixture", 1); // loads the blocklist (90003, 90004, 90005)
  await assert.rejects(() => module.extractDetails("90003"), /adult content is excluded: listed on an adult shelf/);
});

test("requests are spaced at least one second apart", async () => {
  const { fetchv2, calls } = await router();
  const delays = [];
  const module = await loadModule(fetchv2, delays);
  await module.searchResults("fixture", 1);
  assert.ok(calls.length >= 6);
  const total = delays.filter((ms) => ms > 100).reduce((sum, ms) => sum + ms, 0);
  assert.ok(total >= (calls.length - 1) * 900, `waited ${total}ms across ${calls.length} requests`);
});
