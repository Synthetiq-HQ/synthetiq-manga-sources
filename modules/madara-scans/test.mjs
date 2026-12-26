import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const here = new URL("./", import.meta.url);
const read = (path) => readFile(new URL(path, here), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));
const SERIES = "https://madarascans.net/series/fixture-alpha/";
const CHAPTER = "https://madarascans.net/fixture-alpha-chapter-3/";

async function setup(override = () => undefined, calls = []) {
  const fx = {};
  for (const name of ["listing", "search", "search-empty", "details", "details-adult", "details-untagged", "chapter"]) fx[name] = await read(`fixtures/${name}.html`);
  const answer = (body, status = 200) => ({ ok: status < 300, status, body });
  const context = vm.createContext({
    URL, setTimeout: (fn) => fn(), clearTimeout,
    fetchv2: async (url, headers, method) => {
      calls.push(url);
      assert.equal(new URL(url).hostname, "madarascans.net");
      assert.equal(headers.Referer, "https://madarascans.net/");
      assert.match(url, /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/);
      const custom = override(url, fx);
      if (custom !== undefined) return typeof custom === "string" ? answer(custom) : custom;
      if (url.includes("s=zzz")) return answer(fx["search-empty"]);
      if (url.includes("?s=")) return answer(fx.search);
      if (url.includes("order")) return answer(fx.listing);
      assert.equal(method, "GET");
      if (url.endsWith("/series/fixture-adult/")) return answer(fx["details-adult"]);
      if (url.endsWith("/series/fixture-untagged/")) return answer(fx["details-untagged"]);
      if (url === SERIES) return answer(fx.details);
      if (/fixture-alpha-chapter-\d/.test(url)) return answer(fx.chapter);
      return answer("missing", 404);
    },
  });
  context.globalThis = context;
  new vm.Script(await read("index.js"), { filename: "index.js" }).runInContext(context);
  return context.SynthetiqModule;
}

test("Madara Scans lists only reviewed or live-checked clean titles", async () => {
  const calls = [];
  const module = await setup(undefined, calls);
  const search = await module.searchResults("fixture one", 2);
  assert.equal(calls[0], "https://madarascans.net/page/2/?s=fixture%20one");
  assert.deepEqual(plain(search.items.map((item) => item.title)), ["Known Clean Title", "Fixture & Alpha"]);
  assert.equal(search.items[1].id, SERIES);
  assert.ok(search.items[1].image.startsWith("https://"));
  assert.doesNotMatch(search.items[1].image, /\s|dflazy/);
  assert.equal(search.hasMore, true);
  assert.deepEqual(plain(await module.searchResults("zzz")), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("  ")), { items: [], hasMore: false });
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => [section.id, section.items.length])), [["popular", 2], ["latest", 2]]);
  await module.discoveryFeed("latest", 2);
  for (const url of ["https://madarascans.net/series/?order=popular", "https://madarascans.net/series/?order=update", "https://madarascans.net/series/?page=2&order=update"]) assert.ok(calls.includes(url), url);
});

test("Madara Scans reads details, free chapters and pages", async () => {
  const module = await setup();
  const details = await module.extractDetails(SERIES);
  assert.equal(details.title, "Fixture & Alpha");
  assert.equal(details.description, "First line.\nSecond & last.");
  assert.deepEqual(plain(details.genres), ["Action", "Fantasy"]);
  assert.deepEqual([details.type, details.year, details.author], ["Manga", "2026", "Test Author"]);
  const chapters = await module.extractChapters(SERIES);
  assert.deepEqual(plain(chapters.map((chapter) => [chapter.id, chapter.number, chapter.releaseDate])), [
    ["https://madarascans.net/fixture-alpha-chapter-3/", 3, "2026-12-18"],
    ["https://madarascans.net/fixture-alpha-chapter-2-5/", 2.5, "2026-11-02"],
    ["https://madarascans.net/fixture-alpha-chapter-1/", 1, "2026-10-05"],
  ], "locked and foreign rows are not listed");
  const pages = await module.extractImages(CHAPTER);
  assert.equal(pages.length, 2);
  assert.equal(pages[0].url, "https://madarascans.net/wp-content/uploads/a%201.jpg");
  assert.equal(pages[0].headers.Referer, "https://madarascans.net/");
});

test("Madara Scans fails closed", async () => {
  for (const [variant, reason] of [["details-adult", /Ecchi/], ["details-untagged", /genres could not be read/]]) {
    const swap = (url, fx) => (url === SERIES ? fx[variant] : undefined);
    await assert.rejects(async () => (await setup(swap)).extractDetails(SERIES), reason);
    await assert.rejects(async () => (await setup(swap)).extractChapters(SERIES), reason);
    await assert.rejects(async () => (await setup(swap)).extractImages(CHAPTER), reason);
  }
  await assert.rejects(async () => (await setup()).extractDetails("https://madarascans.net/series/a-former-pastors-guide-to-surviving-another-world/"), /HTTP 404/);
  await assert.rejects(async () => (await setup((url, fx) => (url.endsWith("/a-former-pastors-guide-to-surviving-another-world/") ? fx.details : undefined))).extractDetails("https://madarascans.net/series/a-former-pastors-guide-to-surviving-another-world/"), /exclusion list/);
  // The locked chapter page exists, but the title page does not list it as free.
  await assert.rejects(() => (async () => (await setup()).extractImages("https://madarascans.net/fixture-alpha-chapter-4/"))(), /locked or does not belong/);
  const page = (from, to) => (url, fx) => (url === CHAPTER ? fx.chapter.replaceAll(from, to) : undefined);
  await assert.rejects(async () => (await setup(page("class=\"allc\"", "class=\"x\""))).extractImages(CHAPTER), /did not identify its series/);
  await assert.rejects(async () => (await setup(page("ts_reader.run", "ts_reader.stop"))).extractImages(CHAPTER), /reader data/);
  await assert.rejects(async () => (await setup((url, fx) => (url === SERIES ? fx.details.replace(/<li[\s\S]*<\/li>/, "") : undefined))).extractChapters(SERIES), /no chapters/);
  await assert.rejects(async () => (await setup(() => "<title>Just a moment...</title>")).extractDetails(SERIES), /bot-check/);
  await assert.rejects(async () => (await setup(() => ({ ok: false, status: 403, body: "no" }))).discoveryHome(), /HTTP 403/);
  await assert.rejects(async () => (await setup()).extractDetails("https://example.com/series/x/"), /Invalid Madara Scans/);
  await assert.rejects(async () => (await setup()).extractImages("https://example.com/x-chapter-1/"), /Invalid Madara Scans/);
});
