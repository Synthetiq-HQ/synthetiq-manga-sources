import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const here = new URL("./", import.meta.url);
const read = (path) => readFile(new URL(path, here), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));
// The gate only opens reviewed slugs, so the invented fixture title borrows one.
const SERIES = "https://toongrab.com/manga/eleceed";
const CHAPTER = `${SERIES}/chapter-21`;

async function setup(override = () => undefined, calls = []) {
  const fx = {};
  for (const name of ["listing", "search-empty", "details", "chapter"]) fx[name] = await read(`fixtures/${name}.html`);
  const answer = (body, status = 200) => ({ ok: status < 300, status, body });
  const context = vm.createContext({
    URL, setTimeout: (fn) => fn(), clearTimeout,
    fetchv2: async (url, headers, method) => {
      calls.push(url);
      assert.equal(new URL(url).hostname, "toongrab.com");
      assert.doesNotMatch(url, /\/api\//);
      assert.equal(method, "GET");
      assert.equal(headers.Referer, "https://toongrab.com/");
      const custom = override(url, fx);
      if (custom !== undefined) return typeof custom === "string" ? answer(custom) : custom;
      if (url.includes("search=zzz")) return answer(fx["search-empty"]);
      if (url.includes("/browse")) return answer(fx.listing);
      if (url === SERIES) return answer(fx.details);
      if (url === CHAPTER) return answer(fx.chapter);
      return answer("missing", 404);
    },
  });
  context.globalThis = context;
  new vm.Script(await read("index.js"), { filename: "index.js" }).runInContext(context);
  return context.SynthetiqModule;
}

test("ToonGrab lists only reviewed titles", async () => {
  const calls = [];
  const module = await setup(undefined, calls);
  const search = await module.searchResults("fixture one", 1);
  assert.equal(calls[0], "https://toongrab.com/browse?search=fixture%20one");
  assert.deepEqual(plain(search.items.map((item) => [item.id, item.title])), [[SERIES, "Fixture & Alpha"]], "unreviewed and excluded titles are hidden");
  assert.equal(search.items[0].image, "https://cdn.toongrab.com/covers/fixture%20alpha.webp");
  assert.equal(search.hasMore, true);
  assert.equal((await module.searchResults("fixture one", 2)).hasMore, false);
  assert.deepEqual(plain(await module.searchResults("zzz")), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("  ")), { items: [], hasMore: false });
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => [section.id, section.items.length])), [["popular", 1], ["latest", 1]]);
  await module.discoveryFeed("latest", 2);
  for (const url of ["https://toongrab.com/browse?sort=trending&period=day", "https://toongrab.com/browse", "https://toongrab.com/browse?page=2"]) assert.ok(calls.includes(url), url);
});

test("ToonGrab reads details, every chapter and the pages as printed", async () => {
  const module = await setup();
  const details = await module.extractDetails(SERIES);
  assert.equal(details.title, "Fixture & Alpha");
  assert.equal(details.description, "First line.\nSecond & last.");
  assert.deepEqual(plain(details.genres), ["Action", "Fantasy"]);
  assert.deepEqual([details.type, details.year, details.author, details.status], ["Manhwa", "2026", "Test Author", "Ongoing"]);
  const chapters = await module.extractChapters(SERIES);
  assert.deepEqual(plain(chapters.map((chapter) => [chapter.id, chapter.title, chapter.releaseDate])), [
    [CHAPTER, "Chapter 21: The End", "2026-12-18"],
    [`${SERIES}/chapter-20.5`, "Chapter 20.5", "2026-12-11"],
    [`${SERIES}/chapter-1`, "Chapter 1", null],
  ]);
  const pages = await module.extractImages(CHAPTER);
  assert.deepEqual(plain(pages.map((page) => page.url)), [
    "https://cdn.toongrab.com/Fixture%20Alpha/ch_21/page_001.webp?uid=guest&exp=4102444800&sig=fixture1",
    "https://cdn.toongrab.com/Fixture%20Alpha/ch_21/page_002.webp?uid=guest&exp=4102444800&sig=fixture2",
  ]);
  assert.equal(pages[0].headers.Referer, "https://toongrab.com/");
});

test("ToonGrab fails closed", async () => {
  const calls = [];
  const closed = await setup(undefined, calls);
  for (const slug of ["hundred-wives-all-saintesses-call-me-husband", "if-the-fairy-is-heartless-then-become-my-cultivation-furnace", "a-title-added-later"]) {
    await assert.rejects(() => closed.extractDetails(`https://toongrab.com/manga/${slug}`), /not on the reviewed list/);
    await assert.rejects(() => closed.extractChapters(`https://toongrab.com/manga/${slug}`), /not on the reviewed list/);
    await assert.rejects(() => closed.extractImages(`https://toongrab.com/manga/${slug}/chapter-1`), /not on the reviewed list/);
  }
  assert.equal(calls.length, 0, "unreviewed titles are refused before any request");

  const swap = (name, target, from, to) => (url, fx) => (url === target ? fx[name].replaceAll(from, to) : undefined);
  const run = async (override, method, id) => (await setup(override))[method](id);
  for (const method of ["extractDetails", "extractChapters", "extractImages"]) {
    const id = method === "extractImages" ? CHAPTER : SERIES;
    await assert.rejects(() => run(swap("details", SERIES, "Fantasy", "Ecchi"), method, id), /tagged "Ecchi"/);
    await assert.rejects(() => run(swap("details", SERIES, "First line", "A dual-cultivation art"), method, id), /adult-themed/);
    await assert.rejects(() => run((url, fx) => (url === SERIES ? fx.details.replace(/(\\?"genres?\\?":\s*)\[[^\]]*\]/g, "$1[]") : undefined), method, id), /genres could not be read/);
  }
  await assert.rejects(() => run(swap("chapter", CHAPTER, "manga-id-1", "manga-id-2"), "extractImages", CHAPTER), /does not belong/);
  await assert.rejects(() => run(swap("chapter", CHAPTER, "exp=4102444800", "exp=1600000000"), "extractImages", CHAPTER), /expired/);
  await assert.rejects(() => run(swap("chapter", CHAPTER, "https://cdn.toongrab.com/Fixture", "https://example.com/Fixture"), "extractImages", CHAPTER), /no readable pages/);
  await assert.rejects(() => run(swap("details", SERIES, '{\\"chapters\\":3}', '{\\"chapters\\":9}'), "extractChapters", SERIES), /incomplete/);
  await assert.rejects(() => run(() => "<title>Just a moment...</title>", "extractDetails", SERIES), /bot-check/);
  await assert.rejects(() => run(() => ({ ok: false, status: 403, body: "no" }), "discoveryHome"), /HTTP 403/);
  await assert.rejects(() => run(undefined, "extractDetails", "https://example.com/manga/eleceed"), /Invalid ToonGrab/);
  await assert.rejects(() => run(undefined, "extractImages", "https://example.com/manga/eleceed/chapter-1"), /Invalid ToonGrab/);
});
