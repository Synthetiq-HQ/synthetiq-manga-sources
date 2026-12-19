import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const fixture = (name) => readFile(new URL(`modules/novelcool/fixtures/${name}`, root), "utf8");
const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, body, text: async () => body });

async function load(routes) {
  const calls = [];
  const fetchv2 = async (url, headers, method) => {
    calls.push({ url, headers, method });
    for (const [pattern, handler] of routes) {
      if (pattern.test(url)) return typeof handler === "function" ? handler(url, calls.length) : response(await fixture(handler));
    }
    throw new Error(`Unexpected NovelCool URL: ${url}`);
  };
  const context = vm.createContext({ URL, URLSearchParams, TextDecoder, TextEncoder, Date, JSON, setTimeout: (fn) => { fn(); return 0; }, clearTimeout() {}, fetchv2 });
  context.globalThis = context;
  new vm.Script(await readFile(new URL("modules/novelcool/index.js", root), "utf8"), { filename: "modules/novelcool/index.js" }).runInContext(context);
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const module = Object.fromEntries(Object.entries(context.SynthetiqModule).map(([name, fn]) => [name, async (...args) => plain(await fn(...args))]));
  return { module, calls };
}

test("search keeps novels only and hides adult, untagged and manga entries", async () => {
  const { module, calls } = await load([[/\/search\?name=quest$/, "search.html"]]);
  const result = await module.searchResults("quest");
  assert.deepEqual(result.items.map((item) => item.id), ["Fixture-Quest", "original/id-9001"]);
  assert.equal(result.items[0].href, "https://www.novelcool.com/novel/Fixture-Quest.html");
  assert.equal(result.items[0].image, "https://img.novelcool.com/logo/202001/aa/Fixture_Quest.jpg");
  assert.equal(result.hasMore, true);
  assert.equal(result.items.some((item) => item.id === "original/id-239352"), false, "snapshot-blocked title is hidden from listings");
  assert.equal(calls[0].method, "GET");
});

test("search pages through manga-only pages and reports the empty result", async () => {
  const { module } = await load([
    [/name=manga&page=2/, "search-manga-only.html"],
    [/name=manga&page=3/, "search-page-3.html"],
    [/name=nothing/, "search-empty.html"],
  ]);
  const paged = await module.searchResults("manga", 2);
  assert.deepEqual(paged.items.map((item) => item.id), ["Fixture-Last"]);
  assert.equal(paged.hasMore, false);
  const empty = await module.searchResults("nothing");
  assert.deepEqual(empty, { items: [], hasMore: false, page: 1 });
});

test("discovery feeds list popular and category novels", async () => {
  const { module, calls } = await load([[/popular\.html/, "popular.html"], [/(?:Web\+Novel|Fantasy)(?:_2)?\.html/, "category.html"]]);
  const home = await module.discoveryHome();
  assert.deepEqual(home.sections.map((section) => section.id), ["web-novel", "fantasy"]);
  assert.equal(home.sections[0].items.length, 1);
  const feed = await module.discoveryFeed("web-novel", 2);
  assert.equal(feed.hasMore, true);
  assert.ok(calls.some((call) => /Web\+Novel_2\.html$/.test(call.url)));
  const popular = await module.discoveryFeed("popular", 2);
  assert.deepEqual(popular, { items: [], hasMore: false });
});

test("details parse and unsafe or non-novel titles are refused", async () => {
  const routes = [
    [/Fixture-Evening\.html/, "details-adult-tag.html"], [/Fixture-Desire\.html/, "details-adult-text.html"],
    [/Fixture-Untagged\.html/, "details-no-tags.html"], [/Fixture-Manga\.html/, "details-manga.html"], [/Fixture-Quest\.html/, "details.html"],
  ];
  const { module } = await load(routes);
  const details = await module.extractDetails("https://www.novelcool.com/novel/Fixture-Quest.html");
  assert.equal(details.id, "Fixture-Quest");
  assert.equal(details.title, "Fixture Quest");
  assert.equal(details.author, "Fixture Author");
  assert.equal(details.status, "Ongoing");
  assert.deepEqual(details.genres, ["Fantasy", "Adventure"]);
  for (const id of ["Fixture-Evening", "Fixture-Desire", "Fixture-Untagged"]) {
    await assert.rejects(() => module.extractDetails(id), /safety filter/);
    await assert.rejects(() => module.extractChapters(id), /safety filter/);
  }
  await assert.rejects(() => module.extractDetails("Fixture-Manga"), /not a novel/);
  await assert.rejects(() => module.extractDetails("a/b/c"), /Invalid/);
  await assert.rejects(() => module.extractDetails("other/thing"), /Invalid/);
});

test("chapters come back in reading order, owned by the selected book, and incomplete lists fail", async () => {
  const { module } = await load([[/Fixture-Incomplete\.html/, "details-incomplete.html"], [/Fixture-Quest\.html/, "details.html"]]);
  const chapters = await module.extractChapters("Fixture-Quest");
  assert.deepEqual(chapters.map((chapter) => chapter.number), [1, 2, 3]);
  assert.equal(chapters[0].id, "Fixture-Quest-Chapter-1/101");
  assert.equal(chapters[0].href, "https://www.novelcool.com/chapter/Fixture-Quest-Chapter-1/101/");
  assert.equal(chapters[0].title, "Fixture Quest Chapter 1");
  assert.equal(chapters[0].releaseDate, "2020-01-01T00:00:00.000Z");
  assert.equal(chapters.some((chapter) => /Other-Book/.test(chapter.id)), false);
  await assert.rejects(() => module.extractChapters("Fixture-Incomplete"), /incomplete/);
  const empty = await load([[/Fixture-Empty\.html/, "details-no-chapters.html"]]);
  assert.deepEqual(await empty.module.extractChapters("Fixture-Empty"), []);
});

test("chapter text is extracted, vetted against its novel and empty text fails", async () => {
  const { module, calls } = await load([
    [/\/chapter\/Fixture-Quest-Chapter-1\/101\//, "chapter.html"], [/\/chapter\/Empty\/5\//, "chapter-empty.html"], [/Fixture-Quest\.html/, "details.html"],
  ]);
  const text = await module.extractText("Fixture-Quest-Chapter-1/101");
  assert.equal(text.title, "Fixture Quest Chapter 1");
  assert.equal(text.content, 'The invented hero woke before dawn.\n\n(Hero) "Today we travel & learn."');
  assert.ok(calls.some((call) => /Fixture-Quest\.html$/.test(call.url)), "unvetted book is checked first");
  const before = calls.length;
  await module.extractText("https://www.novelcool.com/chapter/Fixture-Quest-Chapter-1/101/");
  assert.equal(calls.length, before + 1, "vetted book is not fetched again");
  await assert.rejects(() => module.extractText("Empty/5"), /empty/);
  await assert.rejects(() => module.extractText("not-an-id"), /Invalid/);
});

test("server errors are retried and challenge pages are refused", async () => {
  let attempts = 0;
  const { module } = await load([[/search\?name=retry/, async () => (++attempts < 3 ? response("", 504) : response(await fixture("search.html")))]]);
  const result = await module.searchResults("retry");
  assert.equal(result.items.length, 2);
  assert.equal(attempts, 3);
  const challenged = await load([[/search\?name=blocked/, () => response("<html><head><title>Just a moment...</title></head></html>")]]);
  await assert.rejects(() => challenged.module.searchResults("blocked"), /browser verification/);
  const missing = await load([[/search\?name=gone/, () => response("", 404)]]);
  await assert.rejects(() => missing.module.searchResults("gone"), /HTTP 404/);
});
