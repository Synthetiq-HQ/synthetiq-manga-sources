import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const fixture = (name) => readFile(new URL(`modules/wanderers-library/fixtures/${name}`, root), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));
const HOME = "https://wanderers-library.wikidot.com/";

function response(body, status = 200, finalUrl = HOME) {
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
      assert.ok(["wanderers-library.wikidot.com", "api.crom.avn.sh"].includes(host), `unexpected host ${host}`);
      return route(url, method, body ? JSON.parse(body) : null, options);
    },
  });
  context.globalThis = context;
  new vm.Script(await readFile(new URL("modules/wanderers-library/index.js", root), "utf8"), { filename: "modules/wanderers-library/index.js" }).runInContext(context);
  return { module: context.SynthetiqModule, calls };
}

async function defaultRoute(overrides = {}) {
  const f = {};
  for (const name of ["feed", "feed-page-2", "home", "search", "search-empty", "page"]) f[name] = await fixture(`${name}.json`);
  for (const name of ["chapter", "page-nsfw", "page-explicit", "page-mild", "page-untagged", "page-short", "page-challenge", "page-missing"]) f[name] = await fixture(`${name}.html`);
  return (url, method, body) => {
    for (const [needle, reply] of Object.entries(overrides)) if (url.includes(needle)) return typeof reply === "function" ? reply(url, body) : reply;
    if (url === "https://api.crom.avn.sh/graphql") {
      assert.equal(method, "POST");
      if (body.query.includes("searchPages")) return response(/zzz/.test(body.variables.q) ? f["search-empty"] : f.search);
      if (body.query.includes("page(url:")) return response(f.page);
      if (body.variables.popular) return response(f.home);
      return response(body.variables.after ? f["feed-page-2"] : f.feed);
    }
    const slug = url.split("/").pop();
    const map = { "fixture-nsfw": "page-nsfw", "fixture-explicit": "page-explicit", "fixture-unknown-bad": "page-mild", "fixture-untagged": "page-untagged", "fixture-short": "page-short", gone: "page-missing", challenge: "page-challenge" };
    return response(f[map[slug] || "chapter"]);
  };
}

test("lists feeds, hides unsafe pages and limits live checks", async () => {
  const { module, calls } = await loadModule(await defaultRoute());
  const popular = plain(await module.searchResults("__feed:popular", 1));
  // tagged, hub, untagged and unsafe-title nodes never appear; unknown pages are scanned live (at most 5 per call).
  assert.deepEqual(popular.items.map((item) => item.id), ["fixture-lantern", "fixture-unknown-clean", "fixture-poem"]);
  assert.equal(popular.items[0].image, "https://wanderers-library.wdfiles.com/local--files/fixture-lantern/lantern.jpg");
  assert.equal(popular.hasMore, true);
  assert.ok(calls.filter((call) => call.url.endsWith("/fixture-explicit") || call.url.endsWith("/fixture-lantern")).length >= 2);
  assert.ok(calls.filter((call) => !call.url.includes("crom")).length <= 5);
  const page2 = plain(await module.discoveryFeed("popular", 2));
  assert.deepEqual(page2.items.map((item) => item.id), ["fixture-second"]);
  assert.equal(page2.hasMore, false);
});

test("home loads three sections with one index request", async () => {
  const { module, calls } = await loadModule(await defaultRoute());
  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["popular", "latest", "verse"]);
  assert.equal(calls.filter((call) => call.url.includes("crom")).length, 1);
  assert.ok(home.sections[0].items.length >= 1);
  assert.ok(calls.filter((call) => !call.url.includes("crom")).length <= 5);
});

test("search filters unsafe results, adult-themed queries and handles no results", async () => {
  const { module, calls } = await loadModule(await defaultRoute());
  const result = plain(await module.searchResults("lantern", 1));
  assert.deepEqual(result.items.map((item) => item.id), ["fixture-lantern", "fixture-unknown-clean", "fixture-poem"]);
  assert.deepEqual(plain(await module.searchResults("zzzz", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("lantern", 2)), { items: [], hasMore: false });
  const before = calls.length;
  assert.deepEqual(plain(await module.searchResults("erotic sex story", 1)), { items: [], hasMore: false });
  assert.equal(calls.length, before, "adult-themed queries make no request");
});

test("details, single chapter and text carry attribution", async () => {
  const { module } = await loadModule(await defaultRoute());
  const details = plain(await module.extractDetails("fixture-lantern"));
  assert.equal(details.title, "The Fixture Lantern");
  assert.equal(details.author, "Fixture Author");
  assert.match(details.description, /CC BY-SA 3\.0/);
  assert.match(details.description, /lantern hung/);
  assert.deepEqual(details.genres, ["prose", "drama"]);
  const chapters = plain(await module.extractChapters("fixture-lantern"));
  assert.deepEqual(chapters.map((chapter) => chapter.id), ["fixture-lantern"]);
  const text = plain(await module.extractText("fixture-lantern"));
  assert.match(text.content, /read aloud & nobody ignored it\.\[1\]/);
  assert.match(text.content, /\u2022 First item\n\u2022 Second item/);
  assert.match(text.content, /Hidden log text that must be kept\./);
  assert.ok(!/invisible text|Menu junk|script text|rating: \+9/.test(text.content));
  assert.ok(!/Translations|More From This Author|More By|Other Works|Wing Entries|Restless Wanderer|Evil Hidden|Zebra Title|hide block/i.test(text.content), "navigation footer stripped");
  assert.match(text.content, /Hidden log text that must be kept\.\n\n---\n"The Fixture Lantern"/);
  assert.match(text.content, /"The Fixture Lantern" by Fixture Author\. Source: https:\/\/wanderers-library\.wikidot\.com\/fixture-lantern\. .*CC BY-SA 3\.0/s);
});

test("fails closed for tagged, explicit, suggestive, untagged, unreadable, missing and challenged pages", async () => {
  const { module } = await loadModule(await defaultRoute());
  for (const id of ["fixture-nsfw", "fixture-explicit", "fixture-unknown-bad", "fixture-untagged"]) {
    await assert.rejects(module.extractDetails(id), /safety filter/);
    await assert.rejects(module.extractChapters(id), /safety filter/);
    await assert.rejects(module.extractText(id), /safety filter/);
  }
  await assert.rejects(module.extractText("fixture-short"), /no readable text/);
  await assert.rejects(module.extractText("gone"), /does not exist/);
  await assert.rejects(module.extractText("challenge"), /verification/);
  await assert.rejects(module.extractText("../etc/passwd"), /Invalid/);
  await assert.rejects(module.extractText("https://example.com/x"), /Invalid/);
});

test("rejects index errors and redirects to other hosts", async () => {
  const { module } = await loadModule(await defaultRoute({ "api.crom.avn.sh": () => response(JSON.stringify({ errors: [{ message: "boom" }] })) }));
  await assert.rejects(module.searchResults("anything", 1), /index returned an error/);
  const redirected = await loadModule(await defaultRoute({ "fixture-lantern": () => response("<html></html>", 200, "https://evil.example/x") }));
  await assert.rejects(redirected.module.extractText("fixture-lantern"), /unexpected host/);
});

test("reviewed snapshot lists clean pages without a fetch and drops hidden pages", async () => {
  const node = (slug, title) => ({ node: { url: `http://wanderers-library.wikidot.com/${slug}`, wikidotInfo: { title, tags: ["entry", "prose"], rating: 5, thumbnailUrl: null } } });
  const feed = JSON.stringify({ data: { pages: { edges: [node("a-loaf-story", "A Loaf Story"), node("a-restless-wanderer-on-the-earth", "A Restless Wanderer"), node("fixture-new", "Brand New")], pageInfo: { hasNextPage: false, endCursor: null } } } });
  const { module, calls } = await loadModule(await defaultRoute({ "api.crom.avn.sh": () => response(feed) }));
  const result = plain(await module.discoveryFeed("popular", 1));
  assert.deepEqual(result.items.map((item) => item.id), ["a-loaf-story", "fixture-new"]);
  assert.deepEqual(calls.filter((call) => !call.url.includes("crom")).map((call) => call.url), [HOME + "fixture-new"]);
  // details/content re-check live even for snapshot-clean ids
  await module.extractText("a-loaf-story");
  assert.ok(calls.some((call) => call.url === HOME + "a-loaf-story"));
});

test("hidden titles are refused by details, chapters and text without a fetch", async () => {
  const { module, calls } = await loadModule(await defaultRoute());
  for (const id of ["a-restless-wanderer-on-the-earth", "evil", "p-partnerships"]) {
    await assert.rejects(module.extractDetails(id), /safety filter/);
    await assert.rejects(module.extractChapters(id), /safety filter/);
    await assert.rejects(module.extractText(id), /safety filter/);
  }
  assert.equal(calls.filter((call) => !call.url.includes("crom")).length, 0);
});
