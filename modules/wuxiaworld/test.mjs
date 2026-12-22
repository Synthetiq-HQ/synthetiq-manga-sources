import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const fixture = (name) => readFile(new URL(`modules/wuxiaworld/fixtures/${name}`, root), "utf8");
const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, body, text: async () => body });

/**
 * Router: lite browse/search/TOC pages and www novel/chapter pages.
 * `freeUpTo` = highest chapter number that the fake site serves as free; later ones are teasers.
 */
async function load({ details = "details.html", freeUpTo = 2, chapterFixture, tocFixture = "chapters.html", extra = [] } = {}) {
  const calls = [];
  const fetchv2 = async (url, headers, method) => {
    calls.push({ url, headers, method });
    for (const [pattern, handler] of extra) if (pattern.test(url)) return handler(url);
    if (/^https:\/\/lite\.wuxiaworld\.com\/novels\?q=nothing/.test(url)) return response(await fixture("search-empty.html"));
    if (/^https:\/\/lite\.wuxiaworld\.com\/novels\?q=/.test(url)) return response(await fixture("search.html"));
    if (/^https:\/\/lite\.wuxiaworld\.com\/novels\?[^#]*after=120/.test(url)) return response(await fixture("home-page-2.html"));
    if (/^https:\/\/lite\.wuxiaworld\.com\/novels/.test(url)) return response(await fixture("home.html"));
    if (/^https:\/\/lite\.wuxiaworld\.com\/novel\/[a-z0-9-]+(?:\?toc=\d+)?$/.test(url)) return response(await fixture(tocFixture));
    const chapter = url.match(/^https:\/\/www\.wuxiaworld\.com\/novel\/([a-z0-9-]+)\/([a-z0-9-]+)$/);
    if (chapter) {
      const number = Number((chapter[2].match(/-(\d+)$/) || [])[1] || 0);
      const name = chapterFixture || (number <= freeUpTo ? "chapter.html" : "chapter-locked.html");
      return response((await fixture(name)).replaceAll("FIXTURE-CHAPTER", chapter[2]));
    }
    if (/^https:\/\/www\.wuxiaworld\.com\/novel\/[a-z0-9-]+$/.test(url)) return response(await fixture(details));
    throw new Error(`Unexpected Wuxiaworld URL: ${url}`);
  };
  const context = vm.createContext({ URL, URLSearchParams, TextDecoder, TextEncoder, Date, JSON, setTimeout: (fn) => { fn(); return 0; }, clearTimeout() {}, fetchv2 });
  context.globalThis = context;
  new vm.Script(await readFile(new URL("modules/wuxiaworld/index.js", root), "utf8"), { filename: "modules/wuxiaworld/index.js" }).runInContext(context);
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const module = Object.fromEntries(Object.entries(context.SynthetiqModule).map(([name, fn]) => [name, async (...args) => plain(await fn(...args))]));
  return { module, calls };
}

test("feeds hide snapshot-adult titles, keep verified ones and live-check unknown titles", async () => {
  const { module, calls } = await load();
  const feed = await module.discoveryFeed("popular", 1);
  assert.deepEqual(feed.items.map((item) => item.id), ["a-will-eternal", "overgeared", "fixture-chronicle"]);
  assert.equal(feed.items[0].href, "https://www.wuxiaworld.com/novel/a-will-eternal");
  assert.equal(feed.items[0].image, "https://cdn.wuxiaworld.com/images/covers/awe.webp?v=1");
  assert.equal(feed.items[2].title, "Fixture & Chronicle");
  assert.equal(feed.hasMore, true);
  assert.equal(calls.filter((call) => /\/novel\/fixture-chronicle$/.test(call.url)).length, 1, "unknown title is checked live once");
  assert.equal(calls.some((call) => /against-the-gods/.test(call.url)), false, "hidden title is never fetched");
  assert.equal(calls[0].headers.Referer, "https://www.wuxiaworld.com/");
});

test("an unknown title whose live check fails or is adult is hidden", async () => {
  const adult = await load({ details: "details-adult.html" });
  assert.deepEqual((await adult.module.discoveryFeed("popular", 1)).items.map((item) => item.id), ["a-will-eternal", "overgeared"]);
  const broken = await load({ extra: [[/\/novel\/fixture-chronicle$/, () => response("nope", 500)]] });
  assert.deepEqual((await broken.module.discoveryFeed("popular", 1)).items.map((item) => item.id), ["a-will-eternal", "overgeared"]);
  const unrated = await load({ details: "details-nogenre.html" });
  assert.equal((await unrated.module.discoveryFeed("popular", 1)).items.some((item) => item.id === "fixture-chronicle"), false);
});

test("at most four unknown titles are checked per call, the rest are hidden", async () => {
  const cells = Array.from({ length: 7 }, (_, index) => `<td class="novel-cell"><p class="title"><a href="/novel/unknown-title-${index}">Unknown ${index}</a></p></td>`).join("");
  const { module, calls } = await load({ extra: [[/^https:\/\/lite\.wuxiaworld\.com\/novels/, () => response(`<table>${cells}</table>`)]] });
  const feed = await module.discoveryFeed("popular", 1);
  assert.equal(calls.filter((call) => /www\.wuxiaworld\.com\/novel\/unknown-title/.test(call.url)).length, 4);
  assert.equal(feed.items.length, 0);
});

test("home, latest sorting, cursor pagination and search", async () => {
  const { module, calls } = await load();
  const home = await module.discoveryHome();
  assert.deepEqual(home.sections.map((section) => section.id), ["popular", "latest"]);
  assert.ok(calls.some((call) => /novels\?sort=popular$/.test(call.url)));
  assert.ok(calls.some((call) => /novels\?sort=new$/.test(call.url)));
  const page2 = await module.discoveryFeed("popular", 2);
  assert.deepEqual(page2.items.map((item) => item.id), ["overgeared"]);
  assert.equal(page2.hasMore, false);
  assert.ok(calls.some((call) => /novels\?sort=popular&after=120$/.test(call.url)));
  const search = await module.searchResults("will eternal");
  assert.deepEqual(search.items.map((item) => item.id), ["a-will-eternal"], "adult snapshot title is hidden from search");
  assert.ok(calls.some((call) => /novels\?q=will%20eternal&sort=popular$/.test(call.url)));
  assert.deepEqual(await module.searchResults("nothing"), { items: [], hasMore: false });
});

test("details parse and unsafe, unrated, delisted or no-free titles are refused", async () => {
  const { module } = await load();
  const details = await module.extractDetails("fixture-chronicle");
  assert.equal(details.title, "Fixture Chronicle");
  assert.equal(details.author, "Fixture Author");
  assert.equal(details.status, "Ongoing");
  assert.equal(details.image, "https://cdn.wuxiaworld.com/images/covers/fixture.webp?v=abc123");
  assert.equal(details.description, "A fixture novel & its hero.\nSecond paragraph.");
  assert.deepEqual(details.genres, ["Fantasy", "Action"]);
  assert.equal((await module.extractDetails("https://www.wuxiaworld.com/novel/fixture-chronicle")).id, "fixture-chronicle");
  for (const name of ["details-adult.html", "details-harem.html", "details-nogenre.html", "details-delisted.html", "details-nofree.html"]) {
    const refused = await load({ details: name });
    await assert.rejects(refused.module.extractDetails("fixture-chronicle"), /unavailable/, name);
    await assert.rejects(refused.module.extractChapters("fixture-chronicle"), /unavailable/, name);
  }
  await assert.rejects(module.extractDetails("../secret"), /Invalid/);
});

test("chapters list only verified free chapters and stop at the first locked one", async () => {
  const { module, calls } = await load();
  const chapters = await module.extractChapters("fixture-chronicle");
  assert.deepEqual(chapters.map((chapter) => chapter.id), ["fixture-chronicle/fc-glossary", "fixture-chronicle/fc-chapter-1", "fixture-chronicle/fc-chapter-2"]);
  assert.deepEqual(chapters.map((chapter) => chapter.number), [undefined, 1, 2]);
  assert.equal(chapters[1].href, "https://www.wuxiaworld.com/novel/fixture-chronicle/fc-chapter-1");
  assert.equal(chapters[1].title, "Chapter 1: Start");
  const probed = calls.filter((call) => /www\.wuxiaworld\.com\/novel\/fixture-chronicle\/fc-/.test(call.url)).map((call) => call.url.split("/").pop());
  assert.deepEqual(probed.sort(), ["fc-chapter-2", "fc-chapter-3"], "the boundary is verified with one free and one locked page");
  assert.equal(calls.some((call) => /fc-chapter-4/.test(call.url)), false);
  assert.equal((await module.extractChapters("fixture-chronicle")).length, 3);
});

test("a wrong free-chapter hint falls back to searching for the real boundary", async () => {
  const lowHint = await load({ freeUpTo: 1 });
  assert.deepEqual((await lowHint.module.extractChapters("fixture-chronicle")).map((chapter) => chapter.id), ["fixture-chronicle/fc-glossary", "fixture-chronicle/fc-chapter-1"]);
  const highHint = await load({ freeUpTo: 4 });
  assert.equal((await highHint.module.extractChapters("fixture-chronicle")).length, 5);
  const none = await load({ freeUpTo: -1 });
  await assert.rejects(none.module.extractChapters("fixture-chronicle"), /no free chapters/);
});

test("chapter lists ignore entries that belong to another title", async () => {
  const { module } = await load({ tocFixture: "chapters-foreign.html" });
  await assert.rejects(module.extractChapters("fixture-chronicle"), /empty/);
});

test("text returns free prose and refuses locked, mismatched or unsafe chapters", async () => {
  const { module, calls } = await load();
  const text = await module.extractText("fixture-chronicle/fc-chapter-1");
  assert.equal(text.title, "Chapter 1: Fixture");
  assert.match(text.content, /^Fixture paragraph one for chapter 1\. It is long enough to read like real prose & it keeps going/);
  assert.match(text.content, /“quotes”|"quotes"/);
  assert.equal(text.content.split("\n\n").length, 3);
  assert.equal(calls.at(-1).url, "https://www.wuxiaworld.com/novel/fixture-chronicle/fc-chapter-1");
  assert.equal((await module.extractText("https://www.wuxiaworld.com/novel/fixture-chronicle/fc-chapter-2")).title, "Chapter 1: Fixture");
  await assert.rejects(module.extractText("fixture-chronicle/fc-chapter-3"), /locked/);
  await assert.rejects((await load({ chapterFixture: "chapter-ld-locked.html" })).module.extractText("fixture-chronicle/fc-chapter-1"), /locked/);
  await assert.rejects((await load({ chapterFixture: "chapter-other-novel.html" })).module.extractText("fixture-chronicle/fc-chapter-1"), /locked/, "chapter whose novelId differs is refused");
  await assert.rejects((await load({ chapterFixture: "chapter-adult.html" })).module.extractText("fixture-chronicle/fc-chapter-1"), /unavailable/);
  for (const bad of ["fc-chapter-1", "a/b/c", "../x/y", "https://evil.example/novel/a/b", ""]) await assert.rejects(module.extractText(bad), /Invalid/, bad);
});

test("challenge pages and empty bodies are errors, not content", async () => {
  const challenge = await load({ extra: [[/^https:\/\/lite\.wuxiaworld\.com\/novels/, () => response("<html><head><title>Just a moment...</title></head></html>")]] });
  await assert.rejects(challenge.module.discoveryFeed("popular", 1), /verification/);
  const empty = await load({ extra: [[/^https:\/\/lite\.wuxiaworld\.com\/novels/, () => response("")]] });
  await assert.rejects(empty.module.discoveryFeed("popular", 1), /empty/);
});
