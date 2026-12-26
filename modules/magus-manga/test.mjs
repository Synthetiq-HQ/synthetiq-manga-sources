import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("./", import.meta.url);
const plain = (value) => JSON.parse(JSON.stringify(value));
const fixture = async (name) => JSON.parse(await readFile(new URL(`fixtures/${name}.json`, root), "utf8"));
const API = "https://api.magustoon.org/api/v1";
const SERIES = "https://magustoon.org/series/101st-confession";

async function setup(patch = {}) {
  const calls = [];
  const context = vm.createContext({
    setTimeout: (fn) => fn(),
    fetchv2: async (url, headers) => {
      calls.push(url);
      assert.equal(headers.Referer, "https://magustoon.org/");
      assert.ok(url.startsWith(`${API}/series`));
      const path = url.slice(API.length).split("?")[0];
      const name = path === "/series" || path === "/series/search" ? "search"
        : /\/chapters\/[^/]+$/.test(path) ? "chapter" : /\/chapters$/.test(path) ? "chapters" : "details";
      if (typeof patch[name] === "string") return { ok: true, status: 200, text: async () => patch[name] };
      return { ok: true, status: 200, text: async () => JSON.stringify({ ...(await fixture(name)), ...patch[name] }) };
    },
  });
  vm.runInContext(await readFile(new URL("index.js", root), "utf8"), context);
  return { module: context.SynthetiqModule, calls };
}

test("Magus Manga lists reviewed comics only", async () => {
  const { module, calls } = await setup();
  const search = plain(await module.searchResults("it's", 1));
  assert.deepEqual(search, {
    items: [{ id: SERIES, href: SERIES, title: "101st Confession", image: "https://media.magustoon.org/upload/2026/12/101st-confession.webp" }],
    hasMore: true,
  });
  assert.match(calls[0], /q=it%27s&/);
  assert.deepEqual(plain(await module.discoveryHome()).sections.map((section) => section.items.length), [1, 1]);
  const before = calls.length;
  assert.deepEqual(plain(await module.searchResults("smut", 1)), { items: [], hasMore: false });
  await assert.rejects(() => module.extractDetails("https://magustoon.org/series/fixture-unreviewed"), /not on the reviewed list/);
  await assert.rejects(() => module.extractImages("https://magustoon.org/series/fixture-unreviewed/chapter-1"), /not on the reviewed list/);
  await assert.rejects(() => module.extractDetails("https://example.com/series/101st-confession"), /Invalid/);
  assert.equal(calls.length, before);
  await assert.rejects(async () => (await setup({ search: "<html>Just a moment</html>" })).module.searchResults("x", 1), /instead of data/);
});

test("Magus Manga lists free chapters only", async () => {
  const { module } = await setup();
  const details = plain(await module.extractDetails(SERIES));
  assert.equal(details.description, "A fixture & a story.");
  assert.deepEqual(details.genres, ["Romance", "Fantasy"]);
  assert.equal(details.status, "Ongoing");
  const chapters = plain(await module.extractChapters(SERIES));
  assert.deepEqual(chapters.map((chapter) => [chapter.id, chapter.title, chapter.releaseDate]), [
    [`${SERIES}/chapter-2`, "Chapter 2: side story", "2026-12-02"], [`${SERIES}/chapter-1`, "Chapter 1", "2026-12-01"],
  ]);
  const { data } = await fixture("chapters");
  await assert.rejects(async () => (await setup({ chapters: { data: data.slice(0, 2), totalItems: 2 } })).module.extractChapters(SERIES), /no free chapters/);
  await assert.rejects(async () => (await setup({ chapters: { totalItems: 60 } })).module.extractChapters(SERIES), /incomplete/);
});

test("Magus Manga opens free chapters of the selected, allowed title only", async () => {
  const chapter = `${SERIES}/chapter-1`;
  const pages = plain(await (await setup()).module.extractImages(chapter));
  assert.deepEqual(pages.map((page) => page.url.slice(-7)), ["01.webp", "02.webp", "03.webp"]);
  assert.equal(pages[0].headers.Referer, "https://magustoon.org/");
  const refuses = async (patch, pattern) => assert.rejects(async () => (await setup(patch)).module.extractImages(chapter), pattern);
  await refuses({ chapter: { requiresPurchase: true } }, /locked/);
  await refuses({ chapter: { price: 100 } }, /locked/);
  await refuses({ chapter: { isFree: undefined } }, /locked/);
  await refuses({ chapter: { images: [] } }, /no readable pages/);
  await refuses({ chapter: { totalImages: 9 } }, /incomplete/);
  await refuses({ chapter: { series: { slug: "other" } } }, /does not belong to the selected title/);
  await refuses({ chapter: { images: [{ url: "https://example.com/1.webp" }], totalImages: 1 } }, /unexpected host/);
  await refuses({ details: { genres: [{ name: "Smut" }] } }, /tagged "Smut"/);
  await refuses({ details: { genres: [{ name: "Manhwa" }] } }, /genres could not be read/);
  await refuses({ details: { dmcaAt: "2026-12-01" } }, /no longer public/);
  await refuses({ details: { description: "Rated 19+ only" } }, /flags adult content/);
});
