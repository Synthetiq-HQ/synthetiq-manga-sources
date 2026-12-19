import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const moduleRoot = new URL("./", import.meta.url);
const read = (name) => readFile(new URL(`./${name}`, moduleRoot), "utf8");

async function loadModule(fetchv2) {
  const context = vm.createContext({ URL, URLSearchParams, TextDecoder, TextEncoder, setTimeout, clearTimeout, fetchv2 });
  context.globalThis = context;
  new vm.Script(await read("index.js"), { filename: "modules/fulllengthaudiobooks/index.js" }).runInContext(context);
  return context.SynthetiqModule;
}

function response(body, status = 200, headers = {}) {
  return { ok: status >= 200 && status < 300, status, headers, body, bodyDropped: false };
}

async function fixtureModule(calls = []) {
  const search = await read("fixtures/search.json");
  const details = await read("fixtures/details.json");
  const excluded = await read("fixtures/details-excluded.json");
  return loadModule(async (url, headers, method) => {
    calls.push(String(url));
    assert.equal(method, "GET");
    const single = /\/posts\/(\d+)/.exec(url);
    if (single) return response(single[1] === "103" ? excluded : single[1] === "106" ? JSON.stringify(JSON.parse(search)[5]) : details);
    return response(search, 200, { "x-wp-totalpages": "3" });
  });
}

test("search hides adult, romance, generic-only and keyword titles and cleans titles", async () => {
  const calls = [];
  const module = await fixtureModule(calls);
  const result = await module.searchResults("fixture", 1);
  assert.deepEqual([...result.items.map((item) => item.title)], ["Fixture Quest", "Second Fixture", "Foreign Host"]);
  assert.equal(result.items[0].author, "Jane Doe");
  assert.equal(result.items[0].id, "fulllengthaudiobooks:post:101");
  assert.match(result.items[0].image, /^https:\/\/fulllengthaudiobooks\.com\//);
  assert.equal(result.hasMore, true);
  const url = new URL(calls[0]);
  assert.match(url.searchParams.get("categories_exclude"), /2305/);
  assert.equal(url.searchParams.get("search"), "fixture");
});

test("explicit queries return nothing and feeds page", async () => {
  const module = await fixtureModule();
  assert.deepEqual(JSON.parse(JSON.stringify(await module.searchResults("erotica", 1))), { items: [], hasMore: false });
  const feed = await module.discoveryFeed("fantasy", 2);
  assert.ok(feed.items.length > 0);
  await assert.rejects(() => module.discoveryFeed("nope", 1), /not supported/);
  const home = await module.discoveryHome();
  assert.ok(home.sections.length > 0);
});

test("details, chapters and audio resolve tracks on allowed media hosts only", async () => {
  const module = await fixtureModule();
  const details = await module.extractDetails("fulllengthaudiobooks:post:101");
  assert.equal(details.chapterCount, 3);
  const chapters = await module.extractChapters("fulllengthaudiobooks:post:101");
  assert.deepEqual([...chapters.map((chapter) => chapter.id)], [1, 2, 3].map((n) => `fulllengthaudiobooks:track:101:${n}`));
  const audio = await module.extractAudio(chapters[1].id);
  assert.equal(audio.tracks[0].url, "https://ipaudio4.com/wp-content/uploads/AUDIO/Fixture%20Quest/02.mp3");
  assert.equal(audio.tracks[0].format, "mp3");
  assert.equal(new URL(audio.tracks[0].url).search, "");
  await assert.rejects(() => module.extractAudio("fulllengthaudiobooks:track:101:9"), /not found/);
  await assert.rejects(() => module.extractAudio("bad"), /Invalid/);
});

test("tracks on hosts outside the manifest are dropped", async () => {
  const module = await fixtureModule();
  await assert.rejects(() => module.extractChapters("fulllengthaudiobooks:post:106"), /no playable/);
});

test("excluded posts are rejected for details, chapters and audio", async () => {
  const module = await fixtureModule();
  await assert.rejects(() => module.extractDetails("fulllengthaudiobooks:post:103"), /content-safety/);
  await assert.rejects(() => module.extractChapters("fulllengthaudiobooks:post:103"), /content-safety/);
  await assert.rejects(() => module.extractAudio("fulllengthaudiobooks:track:103:1"), /content-safety/);
});

test("HTML bot-check pages, empty bodies and HTTP errors throw", async () => {
  for (const reply of [response("<html>Just a moment...</html>"), response("  "), response("{}", 503)]) {
    const module = await loadModule(async () => reply);
    await assert.rejects(() => module.searchResults("x", 1));
  }
});
