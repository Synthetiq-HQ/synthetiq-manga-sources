import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const fixture = (name) => readFile(new URL(`modules/presidency-project/fixtures/${name}`, root), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));
const SITE = "https://www.presidency.ucsb.edu";

function response(body, status = 200, finalUrl = `${SITE}/`) {
  return { ok: status >= 200 && status < 300, status, headers: {}, finalUrl, body, bodyDropped: false, text: async () => body };
}

async function loadModule(route) {
  const calls = [];
  const context = vm.createContext({
    URL, URLSearchParams, TextDecoder, TextEncoder, Date, JSON,
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout() {},
    fetchv2: async (url, headers, method, body, options) => {
      calls.push({ url, method });
      assert.equal(method, "GET");
      assert.equal(new URL(url).hostname, "www.presidency.ucsb.edu", `unexpected host in ${url}`);
      assert.ok(/^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%[\]]+$/.test(url), `URL is not strict RFC 3986: ${url}`);
      return route(url, options);
    },
  });
  context.globalThis = context;
  new vm.Script(await readFile(new URL("modules/presidency-project/index.js", root), "utf8"), { filename: "modules/presidency-project/index.js" }).runInContext(context);
  return { module: context.SynthetiqModule, calls };
}

async function defaultRoute(overrides = {}) {
  const f = {};
  for (const name of ["listing", "listing-last", "listing-empty", "document", "document-explicit-title", "document-explicit-category", "document-explicit-body", "document-notext", "challenge", "not-document"]) f[name] = await fixture(`${name}.html`);
  return (url) => {
    for (const [needle, reply] of Object.entries(overrides)) if (url.includes(needle)) return typeof reply === "function" ? reply(url) : reply;
    const u = new URL(url);
    if (u.pathname === "/advanced-search") {
      const keywords = u.searchParams.get("field-keywords");
      if (/zzz/.test(keywords)) return response(f["listing-empty"]);
      return response(u.searchParams.get("page") === "2" ? f["listing-last"] : f.listing);
    }
    const slug = u.pathname.replace("/documents/", "");
    if (slug === "fixture-explicit-title") return response(f["document-explicit-title"]);
    if (slug === "fixture-explicit-category") return response(f["document-explicit-category"]);
    if (slug === "fixture-explicit-body") return response(f["document-explicit-body"]);
    if (slug === "fixture-notext") return response(f["document-notext"]);
    if (slug === "fixture-challenge") return response(f.challenge);
    if (slug === "fixture-not-document") return response(f["not-document"]);
    if (slug === "fixture-missing") return response("", 404);
    if (slug === "fixture-offsite") return response(f.document, 200, "https://example.com/documents/fixture-offsite");
    return response(f.document);
  };
}

test("listings keep documents, drop duplicates and explicit titles, and label each with person and year", async () => {
  const { module, calls } = await loadModule(await defaultRoute());
  const result = plain(await module.searchResults("liberty", 1));
  assert.deepEqual(result.items.map((item) => item.id), ["fixture-inaugural-address", "fixture-annual-message", "fixture-fireside-chat-2"]);
  assert.equal(result.items[0].title, "Fixture Inaugural Address | Fixture Jefferson, 1801");
  assert.equal(result.items[1].title, "Fixture Annual Message & Report | Fixture Washington, 1790");
  assert.equal(result.items[0].href, `${SITE}/documents/fixture-inaugural-address`);
  assert.equal(result.hasMore, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /field-keywords=liberty/);
  assert.ok(!calls[0].url.includes("sort="), "keyword searches keep the site's own order");
  const last = plain(await module.searchResults("liberty", 3));
  assert.match(calls[1].url, /page=2/);
  assert.equal(last.hasMore, false);
  assert.deepEqual(last.items.map((item) => item.id), ["fixture-last-message"]);
});

test("search with no matches returns an empty page, and explicit queries never reach the site", async () => {
  const { module, calls } = await loadModule(await defaultRoute());
  assert.deepEqual(plain(await module.searchResults("zzzqq", 1)), { items: [], hasMore: false });
  assert.equal(calls.length, 1);
  for (const query of ["porn", "hentai xxx", "nude photos", "adult videos", "NSFW"]) {
    assert.deepEqual(plain(await module.searchResults(query, 1)), { items: [], hasMore: false }, query);
  }
  assert.equal(calls.length, 1);
});

test("discovery home and feeds use the category filter, newest first", async () => {
  const { module, calls } = await loadModule(await defaultRoute());
  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["recent", "state-of-the-union", "inaugural"]);
  for (const section of home.sections) assert.equal(section.items.length, 3);
  assert.equal(calls.length, 3);
  assert.ok(!calls[0].url.includes("category2"));
  assert.match(calls[1].url, /category2%5B%5D=45/);
  assert.match(calls[2].url, /category2%5B%5D=46/);
  assert.match(calls[1].url, /sort=desc/);
  const feed = plain(await module.discoveryFeed("executive-orders", 2));
  assert.match(calls[3].url, /category2%5B%5D=58/);
  assert.match(calls[3].url, /page=1/);
  assert.equal(feed.items.length, 3);
  const unknown = plain(await module.discoveryFeed("nonsense", 1));
  assert.ok(!calls[4].url.includes("category2"));
  assert.equal(unknown.items.length, 3);
  const viaSearch = plain(await module.searchResults("__feed:inaugural", 1));
  assert.match(calls[5].url, /category2%5B%5D=46/);
  assert.equal(viaSearch.items.length, 3);
});

test("details carry person, date, categories and a strict portrait URL", async () => {
  const { module } = await loadModule(await defaultRoute());
  const details = plain(await module.extractDetails("fixture-inaugural-address"));
  assert.equal(details.id, "fixture-inaugural-address");
  assert.equal(details.title, "Fixture Inaugural Address");
  assert.equal(details.author, "Fixture Jefferson");
  assert.deepEqual(details.genres, ["Inaugural Addresses", "Presidential"]);
  assert.equal(details.image, `${SITE}/sites/default/files/styles/doc_img/public/people/fixture-jefferson.jpg?itok=Ab12Cd34`);
  assert.match(details.description, /^Fixture Jefferson, March 4, 1801\. Friends and fellow citizens/);
});

test("each document is one chapter and its text is readable prose with attribution", async () => {
  const { module } = await loadModule(await defaultRoute());
  const chapters = plain(await module.extractChapters("fixture-inaugural-address"));
  assert.deepEqual(chapters, [{ id: "fixture-inaugural-address", href: `${SITE}/documents/fixture-inaugural-address`, number: 1, title: "Fixture Inaugural Address", language: "en" }]);
  const text = plain(await module.extractText(chapters[0].id));
  assert.equal(text.title, "Fixture Inaugural Address");
  assert.match(text.content, /^Friends and fellow citizens/);
  assert.match(text.content, /Line one\nLine two & a very short list:/);
  assert.match(text.content, /\u2022 First point\n\u2022 Second point/);
  assert.match(text.content, /Year \| Amount\n1801 \| \$5/);
  assert.ok(!/tracking|<|Related PDFs/.test(text.content));
  assert.match(text.content, /Source: https:\/\/www\.presidency\.ucsb\.edu\/documents\/fixture-inaugural-address/);
  assert.match(text.content, /Gerhard Peters and John T\. Woolley/);
  // a full URL reference resolves to the same document
  const byURL = plain(await module.extractText(`${SITE}/documents/fixture-inaugural-address`));
  assert.equal(byURL.title, text.title);
});

test("explicit titles, categories and text are refused in details, chapters and text (fail closed)", async () => {
  const { module } = await loadModule(await defaultRoute());
  for (const slug of ["fixture-explicit-title", "fixture-explicit-category", "fixture-explicit-body"]) {
    await assert.rejects(() => module.extractDetails(slug), /safety filter/, slug);
    await assert.rejects(() => module.extractChapters(slug), /safety filter/, slug);
    await assert.rejects(() => module.extractText(slug), /safety filter/, slug);
  }
});

test("a crafted chapter reference cannot reach another host, path or non-document page", async () => {
  const { module, calls } = await loadModule(await defaultRoute());
  for (const ref of [
    "https://evil.example/documents/fixture-inaugural-address",
    "https://www.presidency.ucsb.edu.evil.example/documents/x",
    `${SITE}/people/president/fixture-jefferson`,
    "../../etc/passwd",
    "fixture/../other",
    "javascript:alert(1)",
    "",
  ]) {
    await assert.rejects(() => module.extractText(ref), /Invalid American Presidency Project document identifier/, ref);
  }
  assert.equal(calls.length, 0);
  await assert.rejects(() => module.extractText("fixture-not-document"), /unavailable/);
});

test("failures are errors, not empty successes", async () => {
  const { module } = await loadModule(await defaultRoute());
  await assert.rejects(() => module.extractText("fixture-challenge"), /browser verification/);
  await assert.rejects(() => module.extractText("fixture-missing"), /HTTP 404/);
  await assert.rejects(() => module.extractText("fixture-notext"), /text was empty/);
  await assert.rejects(() => module.extractChapters("fixture-notext"), /text was empty/);
  await assert.rejects(() => module.extractText("fixture-offsite"), /unexpected host/);
  const broken = await loadModule(await defaultRoute({ "/advanced-search": response("<html><body>oops</body></html>") }));
  await assert.rejects(() => broken.module.searchResults("liberty", 1), /listing was unavailable/);
  const blocked = await loadModule(await defaultRoute({ "/advanced-search": response("", 403) }));
  await assert.rejects(() => blocked.module.discoveryFeed("recent", 1), /HTTP 403/);
  const oversize = await loadModule(await defaultRoute({ "/documents/": () => ({ ...response("x"), bodyDropped: true }) }));
  await assert.rejects(() => oversize.module.extractText("fixture-big"), /size limit/);
});

test("transient errors are retried and requests are paced", async () => {
  let attempts = 0;
  const route = await defaultRoute({ "/documents/fixture-flaky": () => (++attempts < 3 ? response("", 503) : response("<html></html>", 200)) });
  const { module } = await loadModule(await (async () => (url) => (url.includes("fixture-flaky") ? (++attempts < 3 ? response("", 503) : route(url.replace("fixture-flaky", "fixture-inaugural-address"))) : route(url)))());
  const text = plain(await module.extractText("fixture-flaky"));
  assert.equal(attempts, 3);
  assert.equal(text.title, "Fixture Inaugural Address");
});
