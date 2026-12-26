import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("./", import.meta.url);
const plain = (value) => JSON.parse(JSON.stringify(value));
const fixture = (name) => readFile(new URL(`fixtures/${name}.html`, root), "utf8");
const BASE = "https://en-thunderscans.com";
const SERIES = `${BASE}/comics/fixture-alpha/`;

async function setup(overrides = {}) {
  const calls = [];
  const context = vm.createContext({
    setTimeout: (fn) => fn(),
    fetchv2: async (url, headers) => {
      calls.push(url);
      assert.equal(headers.Referer, `${BASE}/`);
      let name = "";
      for (const [part, value] of Object.entries(overrides)) if (url.includes(part)) name = value;
      if (!name && url.includes("order=")) name = "catalogue";
      if (!name && url.includes("s=zzz")) name = "search-empty";
      if (!name && url.includes("?s=")) name = "search";
      if (!name && url.endsWith("/fixture-adult/")) name = "details-adult";
      if (!name && url === SERIES) name = "details";
      if (!name && url.includes("-chapter-")) name = "chapter";
      if (!name) return { ok: false, status: 404, text: async () => "" };
      const body = name.startsWith("<") ? name : await fixture(name);
      return { ok: true, status: 200, text: async () => body };
    },
  });
  vm.runInContext(await readFile(new URL("index.js", root), "utf8"), context);
  return { module: context.SynthetiqModule, calls };
}

test("Thunder Scans lists only checked, readable comics", async () => {
  const { module, calls } = await setup();
  const search = plain(await module.searchResults("fixture", 1));
  assert.deepEqual(search.items, [{
    id: SERIES, href: SERIES, title: "Fixture Alpha & Co", image: `${BASE}/wp-content/uploads/2026/12/fixture-alpha.webp`,
  }]);
  assert.equal(search.hasMore, true);
  assert.ok(!calls.some((url) => url.includes("novel")));
  assert.deepEqual(plain(await module.searchResults("zzz", 1)), { items: [], hasMore: false });
  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.items.length), [1, 1]);
  await assert.rejects(async () => (await setup({ "?s=": "<html>other</html>" })).module.searchResults("x", 1), /not recognised/);
  await assert.rejects(async () => (await setup({ "?s=": "<title>Just a moment...</title>" })).module.searchResults("x", 1), /bot-check/);
});

test("Thunder Scans details and chapters leave out coin-locked chapters", async () => {
  const { module } = await setup();
  const details = plain(await module.extractDetails(SERIES));
  assert.equal(details.title, "Fixture Alpha & Co");
  assert.equal(details.type, "Manhwa");
  assert.equal(details.status, "Ongoing");
  assert.equal(details.author, "Fixture Author");
  assert.deepEqual(details.genres, ["Action", "Fantasy"]);
  const chapters = plain(await module.extractChapters(SERIES));
  assert.deepEqual(chapters.map((chapter) => [chapter.number, chapter.releaseDate]), [[2, "2026-12-02"], [1, "2026-12-01"]]);
  // A badge the module has never seen hides the chapter too.
  const odd = (await fixture("details")).replace("December 2, 2026</span>", "December 2, 2026</span><b>VIP</b>");
  assert.deepEqual(plain(await (await setup({ "/fixture-alpha/": odd })).module.extractChapters(SERIES)).map((c) => c.number), [1]);
  await assert.rejects(async () => (await setup({ "/fixture-alpha/": "details-all-locked" })).module.extractChapters(SERIES), /no free chapters/);
});

test("Thunder Scans opens free chapters only and binds them to a checked title", async () => {
  const chapter = `${BASE}/fixture-alpha-chapter-1/`;
  const pages = plain(await (await setup()).module.extractImages(chapter));
  assert.deepEqual(pages.map((page) => page.url), [1, 2, 3].map((n) => `${BASE}/wp-content/uploads/manga/abc/00${n}.jpg`));
  assert.equal(pages[0].headers.Referer, `${BASE}/`);
  const refuses = async (overrides, pattern) => assert.rejects(async () => (await setup(overrides)).module.extractImages(chapter), pattern);
  await refuses({ "-chapter-": "chapter-locked" }, /locked/);
  await refuses({ "-chapter-": "chapter-noowner" }, /did not identify its series/);
  await refuses({ "-chapter-": "chapter-noimages" }, /no readable pages/);
  await refuses({ "-chapter-": (await fixture("chapter")).replace('"protected": false', '"protected": true') }, /locked or not an image/);
  await refuses({ "/fixture-alpha/": "details-adult" }, /tagged "Mature"/);
  await refuses({ "/fixture-alpha/": "details-nogenre" }, /genres could not be read/);
});

test("Thunder Scans refuses adult titles, foreign hosts and non-chapter pages", async () => {
  const { module, calls } = await setup();
  await assert.rejects(() => module.extractDetails(SERIES.replace("alpha", "adult")), /tagged "Mature"/);
  await assert.rejects(() => module.extractChapters(SERIES.replace("alpha", "adult")), /tagged "Mature"/);
  const before = calls.length;
  await assert.rejects(() => module.extractDetails("https://example.com/comics/x/"), /Invalid/);
  await assert.rejects(() => module.extractImages("https://example.com/x-chapter-1/"), /Invalid/);
  await assert.rejects(() => module.extractImages(`${BASE}/login/`), /Invalid/);
  assert.equal(calls.length, before);
});
