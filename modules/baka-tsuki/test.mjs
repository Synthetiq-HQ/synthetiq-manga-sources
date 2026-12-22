import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import { fakeApi } from "./fixtures/fake-api.mjs";

const root = new URL("../../", import.meta.url);
const plain = (value) => JSON.parse(JSON.stringify(value));

function response(body, status = 200) {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, headers: { "content-type": "application/json" }, body: payload, bodyDropped: false, text: async () => payload };
}

async function loadModule(overrides = {}) {
  const calls = [];
  const delays = [];
  const fetchv2 = async (url, headers, method, body, options) => {
    const parsed = new URL(url);
    calls.push({ url, headers, method, options, params: Object.fromEntries(parsed.searchParams) });
    assert.equal(parsed.origin + parsed.pathname, "https://www.baka-tsuki.org/project/api.php");
    assert.equal(method, "GET");
    if (overrides.before) {
      const early = await overrides.before(calls[calls.length - 1].params, calls.length);
      if (early) return early;
    }
    try {
      return response(await fakeApi(url, overrides));
    } catch (error) {
      return response({ error: { code: "fixture", info: String(error.message) } }, 200);
    }
  };
  const fastTimeout = (callback, ms) => {
    delays.push(ms);
    callback();
    return 0;
  };
  const context = vm.createContext({ URL, URLSearchParams, TextDecoder, TextEncoder, setTimeout: fastTimeout, clearTimeout, fetchv2 });
  context.globalThis = context;
  const source = await readFile(new URL("modules/baka-tsuki/index.js", root), "utf8");
  new vm.Script(source, { filename: "modules/baka-tsuki/index.js" }).runInContext(context);
  return { module: context.SynthetiqModule, calls, delays };
}

const id = (title) => `https://www.baka-tsuki.org/project/index.php?title=${encodeURIComponent(title.replace(/ /g, "_")).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
const sagaID = id("Fixture Saga");

test("Baka-Tsuki feeds show clean English projects and hide adult, abandoned, foreign and unverifiable ones", async () => {
  const { module, calls, delays } = await loadModule();
  const result = plain(await module.discoveryFeed("light-novels", 1));
  const titles = result.items.map((item) => item.title);
  assert.deepEqual(titles, ["Fixture Saga", "Fixture Unknown", "Hyouka"]);
  assert.equal(result.hasMore, false);
  assert.deepEqual(result.items[0], {
    id: sagaID,
    href: sagaID,
    url: sagaID,
    title: "Fixture Saga",
    image: "https://www.baka-tsuki.org/project/thumb.php?f=Fixture_Saga_cover.jpg&width=320",
    author: "",
    genres: ["Fantasy", "Adventure"],
    status: "Completed",
    language: "en",
  });
  for (const hidden of ["Ecchi", "Abandoned", "Spanish", "Mystery", "Unknown Adult", "Strike Witches", "Mature", "Not A Novel"]) {
    assert.equal(titles.some((title) => title.includes(hidden)), false, `${hidden} must be hidden`);
  }
  assert.ok(calls.every((call) => /SynthetiqBooks-BakaTsuki/.test(call.headers["User-Agent"])));
  assert.ok(calls.every((call) => !/[ '()]/.test(call.url)), "API URLs are strictly encoded");
  assert.ok(delays.length >= calls.length - 1 && delays.every((ms) => ms <= 1100), "requests are spaced out");
  assert.equal(calls.filter((call) => call.params.prop === "revisions").length, 1, "unknown-genre titles are checked in one batched live request");

  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["light-novels", "web-novels"]);
  assert.deepEqual(plain((await module.discoveryFeed("web-novels", 1)).items.map((item) => item.title)), ["Fixture Web Serial"]);
  assert.deepEqual(plain(await module.discoveryFeed("nope", 1)), { items: [], hasMore: false });
});

test("Baka-Tsuki feed pagination follows the category continuation without repeats", async () => {
  const { module } = await loadModule({ feedLimit: 3 });
  const first = plain(await module.discoveryFeed("light-novels", 1));
  assert.equal(first.hasMore, true);
  const second = plain(await module.discoveryFeed("light-novels", 2));
  const seen = new Set(first.items.map((item) => item.id));
  assert.equal(second.items.some((item) => seen.has(item.id)), false);
  const walked = (await (await loadModule({ feedLimit: 3 })).module.discoveryFeed("light-novels", 3));
  assert.ok(Array.isArray(walked.items));
});

test("Baka-Tsuki search matches catalogue titles, never returns hidden projects and handles no results", async () => {
  const { module, calls } = await loadModule();
  assert.deepEqual(plain((await module.searchResults("fixture saga", 1)).items.map((item) => item.title)), ["Fixture Saga"]);
  const before = calls.length;
  assert.deepEqual(plain((await module.searchResults("hyouka", 1)).items.map((item) => item.title)), ["Hyouka"]);
  assert.ok(calls.slice(before).every((call) => call.params.list !== "categorymembers"), "the catalogue list is cached");
  for (const query of ["strike witches", "hentai", "ecchi", "fixture ecchi", "zzzzqqxx", "fixture abandoned"]) {
    assert.deepEqual(plain(await module.searchResults(query, 1)), { items: [], hasMore: false }, query);
  }
  const web = plain(await module.searchResults("web serial", 1));
  assert.equal(web.items[0].title, "Fixture Web Serial");
  const blank = plain(await module.searchResults("", 1));
  assert.ok(blank.items.length > 0);
});

test("Baka-Tsuki details are complete and refuse adult, removed, foreign, unknown and out-of-scope projects", async () => {
  const { module } = await loadModule();
  const details = plain(await module.extractDetails(sagaID));
  assert.equal(details.id, sagaID);
  assert.equal(details.title, "Fixture Saga");
  assert.equal(details.author, "Ada Writer");
  assert.deepEqual(details.authors, ["Ada Writer"]);
  assert.match(details.description, /^A courier crosses an invented continent/);
  assert.equal(details.status, "Completed");
  assert.match(details.image, /^https:\/\/www\.baka-tsuki\.org\/project\/thumb\.php\?/);
  assert.equal(plain(await module.extractDetails(id("Fixture Unknown"))).author, "Cy Scribe");

  const refusals = [
    ["Fixture Ecchi Tale", /adult\/sexual material is excluded/],
    ["Fixture Mature Saga", /adult\/sexual material is excluded/],
    ["Strike Witches", /adult\/sexual material is excluded/],
    ["Fixture Hidden Words", /adult\/sexual material is excluded/],
    ["Fixture Unknown Adult", /adult\/sexual material is excluded/],
    ["Fixture Mystery Box", /no recognisable genre/],
    ["Fixture Abandoned Tale", /no readable text/],
    ["Fixture Spanish Tale ~ (Spanish)", /not an English translation/],
    ["Not A Novel", /not found in the English catalogue/],
    ["Fixture Missing", /not found in the English catalogue/],
  ];
  for (const [title, pattern] of refusals) {
    await assert.rejects(module.extractDetails(id(title)), pattern, title);
    await assert.rejects(module.extractChapters(id(title)), pattern, title);
  }
  for (const bad of [
    "https://www.baka-tsuki.org/project/index.php?title=User:Someone",
    "https://www.baka-tsuki.org/project/index.php?title=Category:Light_novel_(English)",
    "https://www.baka-tsuki.org/project/index.php?title=Fixture_Saga&action=edit",
    "https://www.baka-tsuki.org/project/index.php?title=Fixture_Saga%7CX",
    "https://evil.example/project/index.php?title=Fixture_Saga",
    "http://www.baka-tsuki.org/project/index.php?title=Fixture_Saga",
    "https://www.baka-tsuki.org/wiki/Fixture_Saga",
    "not a url",
  ]) {
    await assert.rejects(module.extractDetails(bad), /Invalid Baka-Tsuki|not a main-namespace/, bad);
  }
});

test("Baka-Tsuki chapters are readable text pages in link order with transclusion, foreign, adult and stub pages removed", async () => {
  const { module } = await loadModule();
  const chapters = plain(await module.extractChapters(sagaID));
  assert.deepEqual(chapters.map((chapter) => chapter.title), [
    "Volume 1 Prologue", "Volume 1 Chapter 1", "Volume 1 Chapter 2", "Volume 1 Chapter 10", "Volume 1 Epilogue", "Volume 2 Chapter 2", "Volume 3",
  ]);
  assert.deepEqual(chapters.map((chapter) => chapter.number), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(chapters[1].id, id("Fixture Saga:Volume 1 Chapter 1"));
  assert.ok(chapters.every((chapter) => chapter.language === "en" && chapter.href === chapter.id));
  await assert.rejects(module.extractChapters(id("Fixture Unknown")), /no readable chapters/);
});

test("Baka-Tsuki chapter text is cleaned, English, non-adult and bound to the owning project", async () => {
  const { module, calls } = await loadModule();
  const text = plain(await module.extractText(id("Fixture Saga:Volume 1 Chapter 1")));
  assert.equal(text.title, "Volume 1 Chapter 1");
  assert.match(text.content, /The courier walked along the road/);
  assert.match(text.content, /lighthouse on the far horizon\. It was the kind/);
  for (const noise of ["Hover note", "Back to", "Return to", "Forward to", "Illustration caption", "[1]", "<", "Main Page"]) {
    assert.equal(text.content.includes(noise), false, `${noise} must be removed`);
  }
  assert.ok(calls.some((call) => call.params.action === "parse" && call.params.page === "Fixture Saga:Volume 1 Chapter 1"));

  await assert.rejects(module.extractText(id("Fixture Saga:Volume 1 Chapter 2")), /text was empty/);
  await assert.rejects(module.extractText(id("Fixture Saga:Volume 1 Chapter 10")), /not in English/);
  await assert.rejects(module.extractText(id("Fixture Saga:Volume 1 Epilogue")), /adult\/sexual material is excluded/);
  await assert.rejects(module.extractText(id("Fixture Saga:Volume 3")), /adult\/sexual material is excluded/);
  await assert.rejects(module.extractText(id("Fixture Saga:Volume 2 Chapter 2")), /does not belong to the requested project/);
  // Ownership: chapters of hidden, unknown or non-catalogue projects, project pages and non-chapter pages are refused.
  await assert.rejects(module.extractText(id("Fixture Ecchi Tale:Volume 1 Chapter 1")), /adult\/sexual material is excluded/);
  await assert.rejects(module.extractText(id("Strike Witches:Volume 1 Chapter 1")), /adult\/sexual material is excluded/);
  await assert.rejects(module.extractText(id("Fixture Mystery Box:Volume 1 Chapter 1")), /no recognisable genre/);
  await assert.rejects(module.extractText(id("Fixture Abandoned Tale:Volume 1 Chapter 1")), /no readable text/);
  await assert.rejects(module.extractText(id("Nowhere Project:Volume 1 Chapter 1")), /does not belong to a catalogue project/);
  await assert.rejects(module.extractText(id("Not A Novel:Volume 1 Chapter 1")), /does not belong to a catalogue project/);
  await assert.rejects(module.extractText(sagaID), /no project|does not belong/);
  await assert.rejects(module.extractText(id("Fixture Saga:Registration Page")), /not a readable chapter/);
  await assert.rejects(module.extractText(id("Fixture Saga:Volume 1 Illustrations")), /not a readable chapter/);
  await assert.rejects(module.extractText(id("Fixture Saga:Volumen 2 Capítulo 1")), /not a readable chapter/);
  await assert.rejects(module.extractText("https://www.baka-tsuki.org/project/index.php?title=Template:Status"), /not a main-namespace/);
  await assert.rejects(module.extractText("https://example.com/project/index.php?title=Fixture_Saga:Volume_1_Chapter_1"), /Invalid Baka-Tsuki/);
});

test("Baka-Tsuki fails closed when category data cannot be completed or the API errors", async () => {
  const { module } = await loadModule({ lookupContinues: true });
  await assert.rejects(module.extractDetails(sagaID), /could not be completed/);
  const failing = await loadModule({ before: async () => response("<html>blocked</html>") });
  await assert.rejects(failing.module.discoveryFeed("light-novels", 1), /non-JSON/);
  const limited = await loadModule({ before: async (_params, count) => (count < 3 ? response({}, 429) : null) });
  assert.ok((await limited.module.discoveryFeed("light-novels", 1)).items.length > 0, "retries transient HTTP 429");
});

test("Baka-Tsuki manifest and snapshot are consistent", async () => {
  const manifest = JSON.parse(await readFile(new URL("modules/baka-tsuki/manifest.json", root), "utf8"));
  assert.equal(manifest.contentType, "text");
  assert.equal(manifest.language, "en");
  assert.deepEqual(manifest.allowedHosts, ["www.baka-tsuki.org"]);
  assert.deepEqual(manifest.legacyIDs, []);
  const source = await readFile(new URL("modules/baka-tsuki/index.js", root), "utf8");
  const set = (name) => new Set([...new RegExp(`const ${name} = new Set\\(\\[([\\s\\S]*?)\\]\\);`).exec(source)[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`)));
  const hidden = set("HIDDEN_TITLES");
  const noText = set("NO_TEXT_TITLES");
  const clean = set("VERIFIED_CLEAN_TITLES");
  assert.ok(hidden.size > 40 && noText.size > 40 && clean.size > 50);
  for (const title of clean) assert.equal(hidden.has(title) || noText.has(title), false, `${title} is both clean and hidden`);
  for (const title of ["Hagure Yuusha no Aesthetica", "Shinmai Maou no Keiyakusha", "Strike Witches", "Masou Gakuen HxH", "Incredible Loli Change"]) {
    assert.ok(hidden.has(title), `${title} must stay hidden`);
  }
});
