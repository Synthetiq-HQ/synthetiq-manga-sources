import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const fixture = (name) => readFile(new URL(`modules/scp-wiki/fixtures/${name}`, root), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));

function response(body, status = 200, finalUrl = "https://scp-wiki.wikidot.com/") {
  return { ok: status >= 200 && status < 300, status, headers: {}, finalUrl, body, bodyDropped: false, text: async () => body };
}

async function loadModule(route) {
  const calls = [];
  const context = vm.createContext({
    URL, URLSearchParams, TextDecoder, TextEncoder, Date, JSON,
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout() {},
    fetchv2: async (url, headers, method, body, options) => {
      calls.push({ url, method, body });
      const host = new URL(url).hostname;
      assert.ok(["scp-wiki.wikidot.com", "api.crom.avn.sh"].includes(host), `unexpected host ${host}`);
      return route(url, method, body ? JSON.parse(body) : null, options);
    },
  });
  context.globalThis = context;
  new vm.Script(await readFile(new URL("modules/scp-wiki/index.js", root), "utf8"), { filename: "modules/scp-wiki/index.js" }).runInContext(context);
  return { module: context.SynthetiqModule, calls };
}

async function defaultRoute(overrides = {}) {
  const f = {};
  for (const name of ["feed", "feed-page-2", "search", "search-empty", "series-page-1", "series-page-2", "page", "chapter", "page-adult", "page-sexual", "page-untagged", "page-missing", "page-challenge"]) {
    f[name] = await fixture(name.startsWith("page-") && name !== "page-2" && /adult|sexual|untagged|missing|challenge/.test(name) ? `${name}.html` : (name === "chapter" ? "chapter.html" : `${name}.json`));
  }
  return (url, method, body) => {
    for (const [needle, reply] of Object.entries(overrides)) if (url.includes(needle)) return typeof reply === "function" ? reply(url, body) : reply;
    if (url === "https://api.crom.avn.sh/graphql") {
      assert.equal(method, "POST");
      if (body.query.includes("searchPages")) return response(/zzz/.test(body.variables.q) ? f["search-empty"] : f.search);
      if (body.query.includes("page(url:")) return response(f.page);
      if (body.variables.tag) return response(body.variables.after ? f["series-page-2"] : f["series-page-1"]);
      return response(body.variables.after ? f["feed-page-2"] : f.feed);
    }
    const slug = url.split("/").pop();
    if (slug === "scp-9002") return response(f["page-adult"]);
    if (slug === "scp-9003") return response(f["page-sexual"]);
    if (slug === "scp-9004") return response(f["page-untagged"]);
    if (slug === "gone") return response(f["page-missing"]);
    if (slug === "challenge") return response(f["page-challenge"]);
    return response(f.chapter);
  };
}

test("SCP Foundation lists feeds and hides adult, untagged and non-article pages", async () => {
  const { module } = await loadModule(await defaultRoute());
  const popular = plain(await module.searchResults("__feed:popular", 1));
  assert.deepEqual(popular.items.map((item) => item.id), ["scp-9001", "fixture-tale"]);
  assert.equal(popular.items[0].title, "SCP-9001 - The Fixture Lantern");
  assert.equal(popular.items[0].image, "https://scp-wiki.wdfiles.com/local--files/scp-9001/lantern.jpg");
  assert.equal(popular.hasMore, true);
  const page2 = plain(await module.discoveryFeed("popular", 2));
  assert.deepEqual(page2.items.map((item) => item.id), ["scp-9010"]);
  assert.equal(page2.hasMore, false);
  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["series", "popular", "tales", "latest"]);
  assert.equal(home.sections[0].items.length, 10);
});

test("SCP Foundation search filters unsafe results and handles no results", async () => {
  const { module } = await loadModule(await defaultRoute());
  const result = plain(await module.searchResults("lantern", 1));
  assert.deepEqual(result.items.map((item) => item.id), ["scp-9001", "fixture-tale"]);
  assert.deepEqual(plain(await module.searchResults("zzzz", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("lantern", 2)), { items: [], hasMore: false });
  const series = plain(await module.searchResults("series iv", 1));
  assert.equal(series.items[0].id, "crom-series-4");
});

test("SCP Foundation details, single-section chapter and text carry attribution", async () => {
  const { module } = await loadModule(await defaultRoute());
  const details = plain(await module.extractDetails("scp-9001"));
  assert.equal(details.title, "SCP-9001 - The Fixture Lantern");
  assert.equal(details.author, "Fixture Author");
  assert.match(details.description, /invented lantern/);
  assert.match(details.description, /CC BY-SA 3\.0/);
  assert.ok(!details.genres.includes("_licensebox"));
  const chapters = plain(await module.extractChapters("scp-9001"));
  assert.deepEqual(chapters.map((chapter) => chapter.id), ["scp-9001"]);
  const text = plain(await module.extractText("scp-9001"));
  assert.equal(text.title, "SCP-9001");
  assert.match(text.content, /Item #: SCP-9001/);
  assert.match(text.content, /invented lantern\[1\] that glows when read aloud & ignored/);
  assert.match(text.content, /\u2022 First item\n\u2022 Second item/);
  assert.match(text.content, /Cell A \| Cell B/);
  assert.match(text.content, /\[Open the log\]\n\nHidden log text that must be kept\./);
  assert.match(text.content, /\[Tab One\]\n\nFirst tab body\.\n\n\[Tab Two\]\n\nSecond tab body\./);
  assert.match(text.content, /1\. An invented footnote\./);
  assert.ok(!/invisible text|Menu junk|script text|rating: \+9|prev \| next|Close the log/.test(text.content));
  assert.match(text.content, /"SCP-9001" by Fixture Author\. Source: https:\/\/scp-wiki\.wikidot\.com\/scp-9001\. .*CC BY-SA 3\.0/s);
});

test("SCP Foundation series chapters are complete, ordered and filtered", async () => {
  const { module, calls } = await loadModule(await defaultRoute());
  const details = plain(await module.extractDetails("crom-series-1"));
  assert.equal(details.title, "SCP Series I");
  assert.match(details.description, /CC BY-SA 3\.0/);
  const chapters = plain(await module.extractChapters("crom-series-1"));
  assert.deepEqual(chapters.map((chapter) => chapter.id), ["scp-001", "scp-002", "scp-003", "scp-003-j"]);
  assert.equal(chapters[0].title, "SCP-001 - Proposal");
  const before = calls.length;
  await module.extractChapters("crom-series-1");
  assert.equal(calls.length, before, "chapter list is cached");
  await assert.rejects(module.extractChapters("crom-series-99"), /Invalid/);
});

test("SCP Foundation fails closed for adult, sexual, untagged, missing and challenged pages", async () => {
  const { module } = await loadModule(await defaultRoute());
  for (const id of ["scp-9002", "scp-9003", "scp-9004"]) {
    await assert.rejects(module.extractDetails(id), /safety filter/);
    await assert.rejects(module.extractChapters(id), /safety filter/);
    await assert.rejects(module.extractText(id), /safety filter/);
  }
  await assert.rejects(module.extractText("gone"), /does not exist/);
  await assert.rejects(module.extractText("challenge"), /verification/);
  await assert.rejects(module.extractText("../etc/passwd"), /Invalid/);
});

test("SCP Foundation rejects incomplete series lists and index errors", async () => {
  const loop = JSON.stringify({ data: { pages: { edges: [], pageInfo: { hasNextPage: true, endCursor: "again" } } } });
  const { module } = await loadModule(await defaultRoute({ "api.crom.avn.sh": (url, body) => (body.query.includes("searchPages") ? response(JSON.stringify({ errors: [{ message: "boom" }] })) : response(loop)) }));
  await assert.rejects(module.extractChapters("crom-series-2"), /incomplete/);
  await assert.rejects(module.searchResults("anything", 1), /index returned an error/);
});
