import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const here = new URL("./", import.meta.url);
const read = (path) => readFile(new URL(path, here), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));
const BASE = "https://www.lelscanfr.com";
const SERIES = `${BASE}/manga/fixture-alpha`;
const CHAPTER = `${SERIES}/3`;

async function setup(override = () => undefined, calls = []) {
  const fx = {};
  for (const name of ["home", "older", "listing", "search-empty", "details", "details-adult", "details-untagged", "chapter"]) fx[name] = await read(`fixtures/${name}.html`);
  const answer = (body, status = 200) => ({ ok: status < 300, status, body });
  const context = vm.createContext({
    URL, setTimeout: (fn) => fn(), clearTimeout,
    fetchv2: async (url, headers, method) => {
      calls.push(url);
      assert.equal(new URL(url).hostname, "www.lelscanfr.com");
      assert.equal(headers.Referer, `${BASE}/`);
      assert.equal(method, "GET");
      assert.match(url, /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/);
      const custom = override(url, fx);
      if (custom !== undefined) return typeof custom === "string" ? answer(custom) : custom;
      if (url === `${BASE}/`) return answer(fx.home);
      if (url.startsWith(`${BASE}/?page=`)) return answer(fx.older);
      if (url.includes("title=zzz")) return answer(fx["search-empty"]);
      if (/\/manga(?:\?|$)/.test(url)) return answer(fx.listing);
      if (url === SERIES) return answer(fx.details);
      if (url === `${BASE}/manga/fixture-adult`) return answer(fx["details-adult"]);
      if (url === `${BASE}/manga/fixture-untagged`) return answer(fx["details-untagged"]);
      if (url.startsWith(`${SERIES}/`)) return answer(fx.chapter);
      return answer("missing", 404);
    },
  });
  context.globalThis = context;
  new vm.Script(await read("index.js"), { filename: "index.js" }).runInContext(context);
  return context.SynthetiqModule;
}

test("Lelscan-VF lists only reviewed or live-checked clean titles", async () => {
  const calls = [];
  const module = await setup(undefined, calls);
  const search = await module.searchResults("l'été & co", 2);
  assert.equal(calls[0], `${BASE}/manga?title=l%27%C3%A9t%C3%A9%20%26%20co&page=2`);
  assert.deepEqual(plain(search.items.map((item) => item.title)), ["Known Clean Title", "Fixture & Alpha"]);
  assert.equal(search.items[1].id, SERIES);
  assert.equal(search.items[1].image, `${BASE}/storage/covers/fixture-alpha.webp`);
  assert.equal(search.hasMore, true);
  assert.ok(!calls.some((url) => /berserk|fixture-card-adult/.test(url)), "blocked cards cost no request");
  assert.deepEqual(plain(await module.searchResults("zzz")), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("  ")), { items: [], hasMore: false });
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => [section.id, section.items.length])), [["popular", 2], ["latest", 1]]);
  assert.deepEqual(plain(await module.discoveryFeed("latest", 2)).items.map((item) => item.id), [SERIES]);
  assert.equal((await module.discoveryFeed("latest", 1)).hasMore, true);
  assert.equal((await module.discoveryFeed("popular", 1)).hasMore, false);
  await module.discoveryFeed("new", 3);
  for (const url of [`${BASE}/`, `${BASE}/?page=2`, `${BASE}/manga?page=3`]) assert.ok(calls.includes(url), url);
});

test("Lelscan-VF reads details, the whole chapter index and the largest images", async () => {
  const module = await setup();
  const details = await module.extractDetails(SERIES);
  assert.equal(details.title, "Fixture & Alpha");
  assert.equal(details.description, "Un héros adulte.\nSeconde ligne.");
  assert.deepEqual(plain(details.genres), ["Action", "Fantastique"]);
  assert.deepEqual([details.type, details.year, details.author, details.status], ["Manga", "2018", "Test Author", "En cours"]);
  assert.deepEqual(plain(details.authors), ["Test Author"]);
  const chapters = await module.extractChapters(SERIES);
  assert.deepEqual(plain(chapters.map((chapter) => [chapter.id, chapter.number, chapter.language])), [
    [`${SERIES}/3`, 3, "fr"], [`${SERIES}/2.5`, 2.5, "fr"], [`${SERIES}/1`, 1, "fr"],
  ], "chapter 1 comes from the page index, the locked row and another title's row are not listed");
  const pages = await module.extractImages(CHAPTER);
  assert.deepEqual(plain(pages.map((page) => page.url.split("/3/")[1])), ["a.webp", "b.webp", "c%20d.webp"]);
  assert.equal(pages[0].headers.Referer, `${BASE}/`);
});

test("Lelscan-VF fails closed", async () => {
  const swap = (name) => (url, fx) => (url === SERIES ? fx[name].replaceAll("fixture-adult", "fixture-alpha").replaceAll("fixture-untagged", "fixture-alpha") : undefined);
  for (const [variant, reason] of [["details-adult", /Adulte/], ["details-untagged", /no readable genres/]]) {
    for (const call of ["extractDetails", "extractChapters"]) await assert.rejects(async () => (await setup(swap(variant)))[call](SERIES), reason);
    await assert.rejects(async () => (await setup(swap(variant))).extractImages(CHAPTER), reason);
  }
  const edit = (target, from, to) => (url, fx) => (url === target ? (target === SERIES ? fx.details : fx.chapter).replaceAll(from, to) : undefined);
  for (const genre of ["Érotique", "Mature", "Ecchi", "Smut", "Harem", "Yaoi", "Shônen-ai", "Hentai", "+18", "Boys Love"]) {
    await assert.rejects(async () => (await setup(edit(SERIES, ">Fantastique<", `>${genre}<`))).extractDetails(SERIES), /is tagged/, genre);
  }
  await assert.rejects(async () => (await setup(edit(SERIES, "Seconde ligne", "Contenu &eacute;rotique"))).extractDetails(SERIES), /description is adult/);
  await assert.rejects(async () => (await setup((url, fx) => (url === `${BASE}/manga/berserk` ? fx.details.replaceAll("fixture-alpha", "berserk") : undefined))).extractDetails(`${BASE}/manga/berserk`), /exclusion list/);
  await assert.rejects(async () => (await setup(edit(SERIES, "Chapitres (4)", "Chapitres (9)"))).extractChapters(SERIES), /incomplete/);
  // A chapter the site lists twice is in its total twice, but is shown once.
  const twice = (url, fx) => (url === SERIES ? fx.details.replace("Chapitres (4)", "Chapitres (5)").replace('"3","4"]', '"3","3","4"]') : undefined);
  assert.equal((await (await setup(twice)).extractChapters(SERIES)).length, 3);
  await assert.rejects(async () => (await setup(edit(SERIES, '"slug":"fixture-alpha"', '"slug":"other"'))).extractDetails(SERIES), /another title/);
  await assert.rejects(async () => (await setup()).extractImages(`${SERIES}/4`), /locked or does not belong/);
  await assert.rejects(async () => (await setup()).extractImages(`${SERIES}/77`), /locked or does not belong/);
  await assert.rejects(async () => (await setup(edit(CHAPTER, '"slug":"fixture-alpha"', '"slug":"other"'))).extractImages(CHAPTER), /did not identify/);
  await assert.rejects(async () => (await setup(edit(CHAPTER, "chapter-image", "x"))).extractImages(CHAPTER), /no readable pages/);
  await assert.rejects(async () => (await setup(edit(CHAPTER, "/storage/content/fixture-alpha/", "/storage/content/other/"))).extractImages(CHAPTER), /unexpected image/);
  await assert.rejects(async () => (await setup(() => "<title>Just a moment...</title>")).extractDetails(SERIES), /bot-check/);
  const calls = [];
  await assert.rejects(async () => (await setup(() => ({ ok: false, status: 429, body: "no" }), calls)).discoveryHome(), /HTTP 429/);
  assert.equal(calls.length, 1, "a refusal is not retried");
  await assert.rejects(async () => (await setup()).extractDetails("https://example.com/manga/x"), /Invalid Lelscan-VF/);
  await assert.rejects(async () => (await setup()).extractImages("https://example.com/manga/x/1"), /Invalid Lelscan-VF/);
});
