import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const text = (path) => readFile(new URL(path, root), "utf8");

async function loadModule(fetchv2) {
  const context = vm.createContext({ URL, URLSearchParams, TextDecoder, TextEncoder, setTimeout, clearTimeout, fetchv2 });
  context.globalThis = context;
  new vm.Script(await text("modules/bookaudiobooks/index.js"), { filename: "modules/bookaudiobooks/index.js" }).runInContext(context);
  return context.SynthetiqModule;
}

function response(body, status = 200, headers = {}) {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, headers: { "content-type": "application/json", ...headers }, body: raw, bodyDropped: false, text: async () => raw };
}

async function fixtures() {
  return {
    search: JSON.parse(await text("modules/bookaudiobooks/fixtures/search.json")),
    details: JSON.parse(await text("modules/bookaudiobooks/fixtures/details.json")),
    excluded: JSON.parse(await text("modules/bookaudiobooks/fixtures/details-excluded.json")),
  };
}

test("BookAudiobooks lists reviewed titles only and hides blocked or unreviewed posts", async () => {
  const f = await fixtures();
  const calls = [];
  const module = await loadModule(async (url) => {
    calls.push(url);
    return response(f.search, 200, { "x-wp-totalpages": "3" });
  });
  const result = await module.searchResults("circus", 1);
  assert.equal(f.search.length, 4);
  assert.equal(result.items.length, 2);
  assert.equal(result.hasMore, true);
  assert.ok(!result.items.some((item) => /Grey|Unreviewed/.test(item.title)));
  assert.equal(result.items[0].title, "The Night Circus");
  assert.equal(result.items[0].author, "Erin Morgenstern");
  assert.match(result.items[0].id, /^bookaudiobooks:post:\d+$/);
  assert.match(calls[0], /search=circus/);
  assert.equal((await module.searchResults("", 3)).hasMore, false);
});

test("BookAudiobooks reads ordered tracks and exact audio URLs on declared hosts", async () => {
  const f = await fixtures();
  const module = await loadModule(async (url) => {
    if (/\/posts\/1992\?/.test(url)) return response(f.details);
    throw new Error(`Unexpected URL ${url}`);
  });
  const details = await module.extractDetails("bookaudiobooks:post:1992");
  assert.equal(details.chapterCount, 3);
  assert.equal(details.author, "Erin Morgenstern");
  assert.match(details.description, /1873/);
  const chapters = await module.extractChapters("bookaudiobooks:post:1992");
  assert.deepEqual([...chapters.map((c) => c.number)], [1, 2, 3]);
  assert.equal(chapters[0].url, "bookaudiobooks:track:1992:1");
  const audio = await module.extractAudio(chapters[1].url);
  assert.equal(audio.tracks.length, 1);
  assert.equal(audio.tracks[0].url, "https://ipaudio6.com/wp-content/uploads/BOOKAUDIO/Night%20Circus/02.mp3");
  assert.equal(audio.tracks[0].format, "mp3");
  await assert.rejects(() => module.extractAudio("bookaudiobooks:track:1992:99"), /not found/);
  await assert.rejects(() => module.extractAudio("bookaudiobooks:track:abc"), /Invalid/);
});

test("BookAudiobooks rejects blocked posts, foreign hosts and non-JSON challenge pages", async () => {
  const f = await fixtures();
  const module = await loadModule(async (url) => {
    if (/\/posts\/580\?/.test(url)) return response(f.excluded);
    if (/\/posts\/1992\?/.test(url)) {
      const foreign = JSON.parse(JSON.stringify(f.details));
      foreign.content.rendered = foreign.content.rendered.replace(/ipaudio6\.com/g, "evil.example");
      return response(foreign);
    }
    return response("<html>Just a moment...</html>");
  });
  await assert.rejects(() => module.extractDetails("580"), /content-safety/);
  await assert.rejects(() => module.extractChapters("580"), /content-safety/);
  await assert.rejects(() => module.extractChapters("1992"), /no playable/);
  await assert.rejects(() => module.searchResults("x", 1), /invalid JSON/);
});

test("BookAudiobooks discovery exposes latest and A-Z feeds and rejects unknown ones", async () => {
  const f = await fixtures();
  const calls = [];
  const module = await loadModule(async (url) => { calls.push(url); return response(f.search); });
  const home = await module.discoveryHome();
  assert.deepEqual([...home.sections.map((s) => s.id)], ["latest", "catalogue"]);
  assert.ok(calls.some((u) => /orderby=title&order=asc/.test(u)));
  assert.equal((await module.discoveryFeed("latest", 1)).items.length, 2);
  await assert.rejects(() => module.discoveryFeed("nope", 1), /not supported/);
});
