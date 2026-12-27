import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const here = new URL("./", import.meta.url);
const read = (path) => readFile(new URL(path, here), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));
const BASE = "https://www.sing-manga.com";
const SERIES = `${BASE}/manga/fixture-alpha/`;
const CHAPTER = "https://www.sing-manga.com/fixture-alpha-3/";
const seriesURL = (name) => SERIES.replace("fixture-alpha", name);

async function setup(override = () => undefined, calls = []) {
  const fx = {};
  for (const name of ["listing", "search-empty", "details", "details-adult", "details-untagged", "chapter"]) fx[name] = await read(`fixtures/${name}.html`);
  const answer = (body, status = 200) => ({ ok: status < 300, status, body });
  const context = vm.createContext({
    URL, setTimeout: (fn) => fn(), clearTimeout,
    fetchv2: async (url, headers, method) => {
      calls.push(url);
      assert.equal(new URL(url).origin, BASE);
      assert.equal(headers.Referer, `${BASE}/`);
      assert.equal(method, "GET");
      assert.match(url, /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/);
      const custom = override(url, fx);
      if (custom !== undefined) return typeof custom === "string" ? answer(custom) : custom;
      if (/=zzz/.test(url)) return answer(fx["search-empty"]);
      if (url === SERIES) return answer(fx.details);
      if (url === seriesURL("fixture-adult")) return answer(fx["details-adult"]);
      if (url === seriesURL("fixture-untagged")) return answer(fx["details-untagged"]);
      if (url.includes("fixture-alpha") && !/[?]/.test(url)) return answer(fx.chapter);
      if (/[?]/.test(url)) return answer(fx.listing);
      return answer("missing", 404);
    },
  });
  context.globalThis = context;
  new vm.Script(await read("index.js"), { filename: "index.js" }).runInContext(context);
  return context.SynthetiqModule;
}

test("SingManga lists only reviewed or live-checked clean titles", async () => {
  const calls = [];
  const module = await setup(undefined, calls);
  const search = await module.searchResults("l'or & co", 2);
  assert.equal(calls[0], `${BASE}/page/2/?s=l%27or%20%26%20co`);
  assert.deepEqual(plain(search.items.map((item) => item.title)), ["Known Clean Title", "Fixture & Alpha"]);
  assert.equal(search.items[1].id, SERIES);
  assert.equal(search.items[1].image, "https://www.sing-manga.com/wp-content/uploads/fixture-alpha.jpg");
  assert.equal(search.hasMore, true);
  assert.ok(!calls.some((url) => /fixture-(?:title|novel|flagged|sidebar)/.test(url)), "titles hidden from their card cost no request");
  assert.deepEqual(plain(await module.searchResults("zzz")), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("  ")), { items: [], hasMore: false });
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => [section.id, section.items.length])), [["popular", 2], ["latest", 2]]);
  assert.equal((await module.discoveryFeed("latest", 1)).hasMore, true);
  await module.discoveryFeed("popular", 2);
  for (const path of ["/manga/?order=popular", "/manga/?order=update", "/manga/?page=2&order=popular"]) assert.ok(calls.includes(`${BASE}${path}`), path);
});

test("SingManga reads details, free chapters and page images", async () => {
  const module = await setup();
  const details = await module.extractDetails(SERIES);
  assert.equal(details.title, "Fixture & Alpha");
  assert.equal(details.description, "ชายหนุ่มโตเป็นผู้ใหญ่\nบรรทัดที่สอง");
  assert.deepEqual(plain(details.genres), ["Manhwa", "แฟนตาซี", "Action"]);
  assert.deepEqual([details.type, details.year, details.author, details.status], ["Manhwa", "2020", "Test Author", "Ongoing"]);
  assert.deepEqual(plain(details.authors), ["Test Author"]);
  const chapters = await module.extractChapters(SERIES);
  assert.deepEqual(plain(chapters.map((chapter) => [chapter.number, chapter.releaseDate, chapter.language])), [[3, "2026-12-25", "th"], [2.5, "2025-03-01", "th"], [1, "2025-02-09", "th"]], "the locked row is not listed");
  assert.equal(chapters[0].id, CHAPTER);
  // Chapter 1 filed late still comes last; a repeated number keeps the site's own order.
  const order = async (from, to) => plain((await (await setup((url, fx) => (url === SERIES ? fx.details.replace(from, to) : undefined))).extractChapters(SERIES)).map((chapter) => chapter.number));
  assert.deepEqual(await order(">Chapter 3<", ">Chapter 0.5<"), [2.5, 1, 0.5]);
  assert.deepEqual(await order(">Chapter 3<", ">Chapter 1<"), [1, 2.5, 1]);
  const pages = await module.extractImages(CHAPTER);
  assert.deepEqual(plain(pages.map((page) => page.url)), ["a.jpg", "b.jpg", "c%20d.jpg"].map((name) => `https://img3.sing-manga.com/2026/${name}`));
  assert.equal(pages[0].headers.Referer, `${BASE}/`);
});

test("SingManga fails closed", async () => {
  const swap = (name) => (url, fx) => (url === SERIES ? fx[name].replace(/fixture-(?:adult|untagged)/g, "fixture-alpha") : undefined);
  for (const [variant, reason] of [["details-adult", /is tagged/], ["details-untagged", /no readable genres/]]) {
    for (const call of ["extractDetails", "extractChapters"]) await assert.rejects(async () => (await setup(swap(variant)))[call](SERIES), reason);
    await assert.rejects(async () => (await setup(swap(variant))).extractImages(CHAPTER), reason);
  }
  const edit = (target, from, to) => (url, fx) => {
    if (url !== target) return undefined;
    const source = target === SERIES ? fx.details : fx.chapter;
    assert.ok(source.includes(from), from);
    return source.replaceAll(from, to);
  };
  for (const genre of ["ผู้ใหญ่", "อีโรติก", "ฮาเร็ม", "วาย", "ยูริ", "ติดเรท", "18+", "๑๘+", "Mature", "Adult", "Ecchi", "Smut", "Harem", "Yaoi"]) {
    await assert.rejects(async () => (await setup(edit(SERIES, "แฟนตาซี", genre))).extractDetails(SERIES), /is tagged/, genre);
  }
  for (const text of ["สำหรับผู้ใหญ่เท่านั้น", "เนื้อหาทางเพศ", "20+", "อายุต่ำกว่า 18 ปี"]) {
    await assert.rejects(async () => (await setup(edit(SERIES, "บรรทัดที่สอง", text))).extractDetails(SERIES), /description is adult/, text);
  }
  await assert.rejects(async () => (await setup()).extractDetails(seriesURL("king-star-emperor")), /exclusion list|HTTP 404/);
  await assert.rejects(async () => (await setup((url, fx) => (url === seriesURL("king-star-emperor") ? fx.details.replaceAll("fixture-alpha", "king-star-emperor") : undefined))).extractDetails(seriesURL("king-star-emperor")), /exclusion list/);
  assert.equal((await (await setup(edit(SERIES, "แฟนตาซี", "วายร้าย"))).extractDetails(SERIES)).genres[1], "วายร้าย", "a villain genre is not a boys' love genre");
  await assert.rejects(async () => (await setup()).extractImages(`${BASE}/fixture-alpha-2/`), /locked or does not belong/);
  await assert.rejects(async () => (await setup()).extractImages(`${BASE}/fixture-alpha-77/`), /locked or does not belong/);
  await assert.rejects(async () => (await setup(edit(CHAPTER, 'class="allc"', 'class="x"'))).extractImages(CHAPTER), /did not identify/);
  await assert.rejects(async () => (await setup(edit(CHAPTER, "/manga/fixture-alpha/", "/manga/fixture-adult/"))).extractImages(CHAPTER), /is tagged/);
  await assert.rejects(async () => (await setup(edit(CHAPTER, "img3.sing-manga.com", "img3.flash-manga.com"))).extractImages(CHAPTER), /no longer online/);
  assert.equal((await (await setup(edit(CHAPTER, "img3.sing-manga.com", "img3.slow-manga.com"))).extractImages(CHAPTER))[0].url, "https://img3.slowmanga.net/2026/a.jpg");
  await assert.rejects(async () => (await setup(edit(CHAPTER, "img3.sing-manga.com", "example.com"))).extractImages(CHAPTER), /unexpected image host/);
  await assert.rejects(async () => (await setup(edit(CHAPTER, '"protected":false', '"protected":true'))).extractImages(CHAPTER), /protected/);
  await assert.rejects(async () => (await setup(() => "<title>Just a moment...</title>")).extractDetails(SERIES), /bot-check/);
  for (const status of [403, 429]) {
    const calls = [];
    await assert.rejects(async () => (await setup(() => ({ ok: false, status, body: "no" }), calls)).discoveryHome(), new RegExp(`HTTP ${status}`));
    assert.equal(calls.length, 1, "a refusal is not retried");
  }
  await assert.rejects(async () => (await setup()).extractDetails("https://example.com/manga/x/"), /Invalid/);
  await assert.rejects(async () => (await setup()).extractImages("https://example.com/x-chapter-1/"), /Invalid/);
});
