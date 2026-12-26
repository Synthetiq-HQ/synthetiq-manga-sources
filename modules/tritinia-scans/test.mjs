import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const here = new URL("./", import.meta.url);
const read = (path) => readFile(new URL(path, here), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));
const SERIES = "https://tritinia.org/manga/fixture-alpha/";
const CHAPTER = "https://tritinia.org/manga/fixture-alpha/ch-3/";

async function setup(override = () => undefined, calls = []) {
  const fx = {};
  for (const name of ["listing", "search", "search-empty", "details", "details-adult", "details-untagged", "chapter", "chapters"]) fx[name] = await read(`fixtures/${name}.html`);
  const answer = (body, status = 200) => ({ ok: status < 300, status, body });
  const context = vm.createContext({
    URL, setTimeout: (fn) => fn(), clearTimeout,
    fetchv2: async (url, headers, method) => {
      calls.push(url);
      assert.equal(new URL(url).hostname, "tritinia.org");
      assert.equal(headers.Referer, "https://tritinia.org/");
      assert.match(url, /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/);
      const custom = override(url, fx);
      if (custom !== undefined) return typeof custom === "string" ? answer(custom) : custom;
      if (url.includes("s=zzz")) return answer(fx["search-empty"]);
      if (url.includes("?s=")) return answer(fx.search);
      if (url.includes("order")) return answer(fx.listing);
      if (url.endsWith("/ajax/chapters/")) { assert.equal(method, "POST"); return answer(fx.chapters); }
      if (url.endsWith("/manga/fixture-adult/")) return answer(fx["details-adult"]);
      if (url.endsWith("/manga/fixture-untagged/")) return answer(fx["details-untagged"]);
      if (url === SERIES) return answer(fx.details);
      if (/fixture-alpha\/ch-\d/.test(url)) return answer(fx.chapter);
      return answer("missing", 404);
    },
  });
  context.globalThis = context;
  new vm.Script(await read("index.js"), { filename: "index.js" }).runInContext(context);
  return context.SynthetiqModule;
}

test("Tritinia Scans lists only reviewed or live-checked clean titles", async () => {
  const calls = [];
  const module = await setup(undefined, calls);
  const search = await module.searchResults("fixture one", 2);
  assert.equal(calls[0], "https://tritinia.org/page/2/?s=fixture%20one&post_type=wp-manga");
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
  for (const url of ["https://tritinia.org/manga/?m_orderby=views", "https://tritinia.org/manga/?m_orderby=latest", "https://tritinia.org/manga/page/2/?m_orderby=latest"]) assert.ok(calls.includes(url), url);
});

test("Tritinia Scans reads details, free chapters and pages", async () => {
  const module = await setup();
  const details = await module.extractDetails(SERIES);
  assert.equal(details.title, "Fixture & Alpha");
  assert.equal(details.description, "First line.\nSecond & last.");
  assert.deepEqual(plain(details.genres), ["Action", "Fantasy"]);
  assert.deepEqual([details.type, details.year, details.author], ["Manga", "2026", "Test Author"]);
  const chapters = await module.extractChapters(SERIES);
  assert.deepEqual(plain(chapters.map((chapter) => [chapter.id, chapter.number, chapter.releaseDate])), [
    ["https://tritinia.org/manga/fixture-alpha/ch-3/", 3, "2026-12-18"],
    ["https://tritinia.org/manga/fixture-alpha/ch-2-5-extra/", 2.5, "2026-11-02"],
    ["https://tritinia.org/manga/fixture-alpha/ch-1/", 1, "2026-10-05"],
  ], "locked and foreign rows are not listed");
  const pages = await module.extractImages(CHAPTER);
  assert.equal(pages.length, 2);
  assert.equal(pages[0].url, "https://tritinia.org/wp-content/uploads/WP-manga/a%201.png");
  assert.equal(pages[0].headers.Referer, "https://tritinia.org/");
});

test("Tritinia Scans fails closed", async () => {
  for (const [variant, reason] of [["details-adult", /Ecchi/], ["details-untagged", /genres could not be read/]]) {
    const swap = (url, fx) => (url === SERIES ? fx[variant] : undefined);
    await assert.rejects(async () => (await setup(swap)).extractDetails(SERIES), reason);
    await assert.rejects(async () => (await setup(swap)).extractChapters(SERIES), reason);
    await assert.rejects(async () => (await setup(swap)).extractImages(CHAPTER), reason);
  }
  await assert.rejects(async () => (await setup()).extractDetails("https://tritinia.org/manga/1f6602db-faf1-4bce-b4dd-2a22d6827909/"), /HTTP 404/);
  await assert.rejects(async () => (await setup((url, fx) => (url.endsWith("/1f6602db-faf1-4bce-b4dd-2a22d6827909/") ? fx.details : undefined))).extractDetails("https://tritinia.org/manga/1f6602db-faf1-4bce-b4dd-2a22d6827909/"), /exclusion list/);
  const page = (from, to) => (url, fx) => (url === CHAPTER ? fx.chapter.replaceAll(from, to) : undefined);
  await assert.rejects(async () => (await setup(page("/manga/fixture-alpha/", "/manga/other-title/"))).extractImages(CHAPTER), /did not match the selected title/);
  await assert.rejects(async () => (await setup(page("var chapter_preloaded_images", "var x_images"))).extractImages(CHAPTER), /did not contain a reader/);
  // Long-strip chapters inside a volume use numbered image tags; ads and site images are ignored.
  const strip = `<ol class="breadcrumb"><li><a href="${SERIES}">x</a></li></ol><div class="reading-content"><img id=0 src="https://tritinia.org/wp-content/uploads/WP-manga/data/m/001.png"/><img src="https://ads.example/x.png"/><img id=1 src="https://tritinia.org/wp-content/uploads/WP-manga/data/m/002.jpg"/></div>`;
  const stripModule = await setup((url) => (url.endsWith("/volume-1/ch-3/") ? strip : undefined));
  assert.deepEqual(plain((await stripModule.extractImages(`${SERIES}volume-1/ch-3/`)).map((page) => page.url.split("/").at(-1))), ["001.png", "002.jpg"]);
  await assert.rejects(async () => (await setup((url, fx) => (url.endsWith("/ajax/chapters/") ? fx.chapters.replace(/<li[\s\S]*<\/li>/, "") : undefined))).extractChapters(SERIES), /no chapters/);
  await assert.rejects(async () => (await setup(() => "<title>Just a moment...</title>")).extractDetails(SERIES), /bot-check/);
  await assert.rejects(async () => (await setup(() => ({ ok: false, status: 403, body: "no" }))).discoveryHome(), /HTTP 403/);
  await assert.rejects(async () => (await setup()).extractDetails("https://example.com/manga/x/"), /Invalid Tritinia Scans/);
  await assert.rejects(async () => (await setup()).extractImages("https://example.com/x-chapter-1/"), /Invalid Tritinia Scans/);
});
