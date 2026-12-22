import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const fixture = (name) => readFile(new URL(`modules/livius/fixtures/${name}`, root), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));
const BASE = "https://www.livius.org/articles/person/hannibal-3-barca";

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, headers: {}, body, bodyDropped: false, text: async () => body };
}

async function loadModule(route) {
  const calls = [];
  const context = vm.createContext({
    URL, URLSearchParams, TextDecoder, TextEncoder, Date, JSON,
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout() {},
    fetchv2: async (url, headers, method) => {
      calls.push(url);
      assert.equal(method, "GET");
      assert.equal(new URL(url).hostname, "www.livius.org", `unexpected host ${url}`);
      assert.ok(!url.includes("/search"), "robots.txt disallows /search");
      return route(url);
    },
  });
  context.globalThis = context;
  new vm.Script(await readFile(new URL("modules/livius/index.js", root), "utf8"), { filename: "modules/livius/index.js" }).runInContext(context);
  return { module: context.SynthetiqModule, calls };
}

async function defaultRoute() {
  const pages = {
    [BASE]: await fixture("article.html"),
    [`${BASE}/hannibal-in-the-alps`]: await fixture("part.html"),
  };
  return (url) => (pages[url] ? response(pages[url]) : response("missing", 404));
}

test("search runs on the reviewed index without requesting the disallowed search page", async () => {
  const { module, calls } = await loadModule(await defaultRoute());
  const result = plain(await module.searchResults("hannibal", 1));
  assert.ok(result.items.some((item) => item.id === BASE && item.title === "Hannibal Barca"));
  assert.equal(result.items[0].title.startsWith("Hannibal"), true);
  assert.equal(plain(await module.searchResults("zzzxqv nonsense", 1)).items.length, 0);
  assert.equal(plain(await module.searchResults("erotic brothel", 1)).items.length, 0);
  assert.equal(plain(await module.searchResults("greek homosexuality", 1)).items.length, 0);
  assert.equal(calls.length, 0);
});

test("home and feeds are served from the index and page", async () => {
  const { module, calls } = await loadModule(await defaultRoute());
  const home = plain(await module.discoveryHome());
  assert.ok(home.sections.length >= 10);
  assert.ok(home.sections.every((section) => section.items.length > 0));
  const first = plain(await module.discoveryFeed("person", 1));
  const second = plain(await module.discoveryFeed("person", 2));
  assert.equal(first.items.length, 30);
  assert.equal(first.hasMore, true);
  assert.notEqual(first.items[0].id, second.items[0].id);
  assert.deepEqual(plain(await module.discoveryFeed("nope", 1)), { items: [], hasMore: false });
  assert.equal(calls.length, 0);
});

test("details, chapters and text carry the article, its parts and the attribution", async () => {
  const { module } = await loadModule(await defaultRoute());
  const details = plain(await module.extractDetails(BASE));
  assert.equal(details.title, "Hannibal Barca");
  assert.equal(details.author, "Jona Lendering");
  assert.deepEqual(details.genres, ["Punic", "General"]);
  assert.equal(details.image, "https://www.livius.org/storage/5560/conversions/hannibal_coin-article.jpg");
  assert.match(details.description, /all rights reserved/);

  const chapters = plain(await module.extractChapters(BASE));
  assert.deepEqual(chapters.map((chapter) => chapter.title), ["Introduction", "Youth (247-219)", "From Saguntum to Cannae", "Hannibal in the Alps"]);
  assert.ok(chapters.every((chapter) => chapter.id.startsWith(`${BASE}`)), "only parts nested under the article are listed");
  assert.deepEqual(chapters.map((chapter) => chapter.number), [1, 2, 3, 4]);

  const intro = plain(await module.extractText(chapters[0].id));
  assert.match(intro.content, /crossed the Alps/);
  const youth = plain(await module.extractText(chapters[1].id));
  assert.match(youth.content, /about to lose a long war\./);
  assert.match(youth.content, /\[Fixture footnote\.\]/);
  assert.doesNotMatch(youth.content, /note\s*\[/);
  assert.doesNotMatch(youth.content, /A coin/);
  assert.match(youth.content, /Livius\.org/);
  assert.match(youth.content, /Author: Jona Lendering/);
  const cannae = plain(await module.extractText(chapters[2].id));
  assert.match(cannae.content, /\u2022 First item/);
  assert.match(cannae.content, /Day 1 \| March/);
  const part = plain(await module.extractText(chapters[3].id));
  assert.match(part.content, /route is disputed/);
});

test("ids outside the reviewed catalogue or another article's tree are refused", async () => {
  const { module, calls } = await loadModule(await defaultRoute());
  for (const bad of [
    "https://www.livius.org/articles/person/not-in-the-snapshot",
    "https://www.livius.org/articles/person/greek-homosexuality",
    "https://www.livius.org/articles/concept/greek-homosexuality",
    "https://www.livius.org/pictures/a/maps",
    "https://www.livius.org/search?query=hannibal",
    "https://evil.example/articles/person/hannibal-3-barca",
    "http://www.livius.org/articles/person/hannibal-3-barca",
    "not a url",
    "",
  ]) {
    await assert.rejects(() => module.extractDetails(bad), undefined, bad);
    await assert.rejects(() => module.extractText(bad), undefined, bad);
  }
  assert.equal(calls.length, 0);
});

test("pages with unsafe tags or dense adult wording, challenge pages and missing pages fail closed", async () => {
  for (const [name, expected] of [["article-unsafe-body.html", /safety filter/], ["article-unsafe-tag.html", /safety filter/], ["challenge.html", /verification/]]) {
    const body = await fixture(name);
    const { module } = await loadModule(() => response(body));
    await assert.rejects(() => module.extractDetails(BASE), expected, name);
    await assert.rejects(() => module.extractChapters(BASE), expected, name);
    await assert.rejects(() => module.extractText(`${BASE}#section=0`), expected, name);
  }
  const { module } = await loadModule(() => response("gone", 404));
  await assert.rejects(() => module.extractDetails(BASE), /HTTP 404/);
});

test("multi-word searches ignore stop words, case and accents and rank phrase matches first", async () => {
  const { module, calls } = await loadModule(await defaultRoute());
  const titles = async (query) => plain(await module.searchResults(query, 1)).items.map((item) => item.title);
  assert.deepEqual(await titles("Battle of Marathon"), ["Marathon (490 BCE)"]);
  assert.deepEqual(await titles("battle OF the marathon"), ["Marathon (490 BCE)"]);
  assert.equal((await titles("Alexander the Great"))[0], "Alexander the Great");
  assert.equal((await titles("ALEXANDER great"))[0], "Alexander the Great");
  const roman = await titles("Roman Empire");
  assert.ok(roman.length > 0 && /roman|empire/i.test(roman[0]));
  assert.equal((await titles("hannibal"))[0].startsWith("Hannibal"), true);
  assert.equal((await titles("Hann\u00edbal barca"))[0], "Hannibal Barca");
  assert.deepEqual(await titles("zzzqqxx nonsense"), []);
  assert.equal(calls.length, 0);
});

test("all named and numeric HTML entities are decoded in titles and text", async () => {
  const html = (await fixture("article.html"))
    .replace("<h1>Hannibal Barca</h1>", "<h1>Hannibal &amp; &Scaron;ar&scaron;</h1>")
    .replace("was about to lose a long war.", "was about to lose a long war: &scaron; &tau; &Omega; &eacute; &ccedil; &Zcaron; &lstrok; &#353; &#x3C4; &amp;scaron; &hellip; &mdash; &frac12; &nbsp;x &notanentity;.");
  const { module } = await loadModule(() => response(html));
  const details = plain(await module.extractDetails(BASE));
  assert.equal(details.title, "Hannibal & \u0160ar\u0161");
  const chapters = plain(await module.extractChapters(BASE));
  const text = plain(await module.extractText(chapters[1].id)).content;
  assert.match(text, /: \u0161 \u03c4 \u03a9 \u00e9 \u00e7 \u017d \u0142 \u0161 \u03c4 \u0161 \u2026 \u2014 \u00bd x &notanentity;\./);
  assert.doesNotMatch(text, /&(?:[a-z]+|#\d+|#x[0-9a-f]+);(?<!&notanentity;)/i);
});
