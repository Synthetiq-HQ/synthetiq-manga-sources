import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const text = (name) => readFile(new URL(name, import.meta.url), "utf8");
const manifest = JSON.parse(await text("./manifest.json"));
const details = await text("./fixtures/details.html");
const chapter = await text("./fixtures/chapter.html");
const plain = (value) => JSON.parse(JSON.stringify(value));
const requests = [];

async function load(route) {
  const context = vm.createContext({
    URL,
    setTimeout: (callback) => callback(),
    fetchv2: async (url) => {
      requests.push(url);
      const reply = route(url);
      const { body, status = 200, finalUrl = url } = typeof reply === "string" ? { body: reply } : reply;
      return { body, status, finalUrl, ok: status >= 200 && status < 300, bodyDropped: false };
    },
  });
  context.globalThis = context;
  new vm.Script(await text("./index.js")).runInContext(context);
  return context.SynthetiqModule;
}

const BASE = "https://ww7.readjujutsukaisen.com";
const KEY = "OjfBIjJNWj0XH3d3SnmhrINJ";
const SERIES = `${BASE}/series/${KEY}/jujutsu-kaisen`;
const CHAPTER = `${BASE}/chapters/FixtureChapter01AAAAAAAA`;
const route = (edit = {}) => (url) => (url.includes("/chapters/") ? (edit.chapter || ((v) => v))(chapter) : (edit.details || ((v) => v))(details));

test("jujutsu-kaisen lists only reviewed series and never sends a query to the mixed catalogue", async () => {
  const module = await load(route());
  requests.length = 0;
  const all = plain(await module.searchResults("", 1));
  assert.equal(all.items.length, 6);
  assert.equal(all.hasMore, false);
  assert.ok(all.items.every((item) => item.image.startsWith("https://cdn.readjujutsukaisen.com/") && item.id.startsWith(`${BASE}/series/`)));
  assert.equal(plain(await module.searchResults("jujutsu kaisen", 1)).items[0].id, SERIES);
  for (const query of ["hentai", "ecchi", "spy family", "zzzz", "???"]) assert.equal((await module.searchResults(query, 1)).items.length, 0, query);
  assert.equal((await module.searchResults("", 2)).items.length, 0);
  assert.equal(requests.length, 0);
  assert.equal((await module.discoveryHome()).sections[0].items.length, 6);
  assert.equal(requests.length, 1);
});

test("jujutsu-kaisen reads details, the full chapter list and ordered pages", async () => {
  const module = await load(route());
  const info = plain(await module.extractDetails(SERIES));
  assert.equal(info.description, "A fixture hero & friends.");
  assert.equal(info.status, "Completed");
  const chapters = plain(await module.extractChapters(SERIES));
  assert.deepEqual(chapters.map((entry) => entry.number), [2.5, 2, 1]);
  assert.equal(chapters[2].id, CHAPTER);
  const pages = plain(await module.extractImages(CHAPTER));
  assert.deepEqual(pages.map((page) => page.url.split("/").pop()), ["1.jpeg", "2.jpeg", "3.jpeg"]);
  assert.ok(pages.every((page) => page.headers.Referer === `${BASE}/`));
  assert.ok(manifest.allowedHosts.includes(new URL(pages[0].url).hostname));
  // A renumbered "ww" host still opens stored ids.
  assert.equal((await module.extractChapters(SERIES.replace(/ww\d+/, "ww12"))).length, 3);
});

test("jujutsu-kaisen fails closed on other series, adult labels, gaps and blocks", async () => {
  const ok = await load(route());
  for (const id of [`${BASE}/series/2HQ4oSA1q5xJ5xdH736WvCPo/hero-killer`, "https://evil.example/series/x", `http://ww7.readjujutsukaisen.com/series/${KEY}/x`]) {
    await assert.rejects(() => ok.extractDetails(id), /unsupported/);
    await assert.rejects(() => ok.extractChapters(id), /unsupported/);
  }
  await assert.rejects(() => ok.extractImages(SERIES), /unsupported/);
  await assert.rejects(() => ok.extractImages(`${BASE}/chapters/FixtureChapter02AAAAAAAA`), /different chapter/);
  const chapterCase = async (edit, pattern) => {
    const module = await load(route({ chapter: edit }));
    await assert.rejects(() => module.extractImages(CHAPTER), pattern);
  };
  await chapterCase((html) => html.replace(KEY, "2HQ4oSA1q5xJ5xdH736WvCPo"), /supported series/);
  await chapterCase((html) => html.replace("all 3 pages", "all 4 pages"), /incomplete/);
  await chapterCase((html) => html.replace("Page 2", "Page 5"), /not readable/);
  await chapterCase((html) => html.replace(/cdn\.readjujutsukaisen\.com(\/file\/mangap\/1\/10001000\/2)/, "evil.example$1"), /not readable/);
  const detailsCase = async (edit, pattern) => {
    const module = await load(route({ details: edit }));
    await assert.rejects(() => module.extractChapters(SERIES), pattern);
  };
  await detailsCase((html) => html.replace(">Shounen<", ">Ecchi<"), /adult content/);
  await detailsCase((html) => html.replace("<dd>3</dd>", "<dd>4</dd>"), /incomplete/);
  await detailsCase((html) => html.replace(KEY, "LcifqmvAciQm69GsN6KhgtGE"), /different series/);
  await detailsCase(() => "<title>Just a moment...</title>", /challenge/);
  await detailsCase(() => ({ body: "slow down", status: 429 }), /wait about 30 seconds/);
});
