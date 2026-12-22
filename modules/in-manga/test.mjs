import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));
const dir = "modules/in-manga/fixtures";

const SERIES = "https://in-manga.com/crimson-reset/";
const CHAPTER = "https://in-manga.com/crimson-reset-%E0%B8%95%E0%B8%AD%E0%B8%99%E0%B8%97%E0%B8%B5%E0%B9%88-72/";
const ADULT = "https://in-manga.com/star-embracing-swordmaster/";

const ok = (body) => ({ ok: true, status: 200, text: async () => body });
const fail = (status) => ({ ok: false, status, text: async () => "" });

async function setup(handler = () => null) {
  const calls = [];
  const fx = {
    details: await read(`${dir}/details.html`),
    adult: await read(`${dir}/details-adult.html`),
    chapter: await read(`${dir}/chapter.html`),
    latest: await read(`${dir}/latest.html`),
    index: await read(`${dir}/search-index.json`),
  };
  const context = vm.createContext({
    URL, URLSearchParams, TextDecoder, TextEncoder, setTimeout: (fn) => fn(), clearTimeout,
    fetchv2: async (url, headers, method, body, options) => {
      calls.push({ url, headers, method, options });
      assert.equal(new URL(url).hostname, "in-manga.com");
      const custom = handler(url, fx);
      if (custom) return custom;
      if (/\/search-index\.json$/.test(url)) return ok(fx.index);
      if (/\/latest\//.test(url)) return ok(fx.latest);
      if (url === ADULT) return ok(fx.adult);
      if (url === SERIES) return ok(fx.details);
      if (url === CHAPTER) return ok(fx.chapter);
      return fail(404);
    },
  });
  context.globalThis = context;
  new vm.Script(await read("modules/in-manga/index.js"), { filename: "index.js" }).runInContext(context);
  return { module: context.SynthetiqModule, calls, fx };
}

const snapshotOf = async () => JSON.parse((await read("modules/in-manga/index.js")).match(/const SNAPSHOT = (\{[^\n]*\});/)[1]);

test("manifest has every required key and only the site host", async () => {
  const manifest = JSON.parse(await read("modules/in-manga/manifest.json"));
  for (const key of ["id", "familyID", "legacyIDs", "name", "version", "contractVersion", "minimumAppVersion", "contentType", "language", "contentRating", "releaseTrack", "status", "capabilities", "baseURL", "universalLink", "entry", "icon", "allowedHosts", "limits", "attribution"]) {
    assert.ok(manifest[key] !== undefined, key);
  }
  assert.deepEqual(manifest.allowedHosts, ["in-manga.com"]);
  assert.equal(manifest.language, "th");
  assert.equal(manifest.contentType, "pageImages");
  assert.equal(manifest.version, "0.1.0");
  assert.equal(manifest.releaseTrack, "beta");
});

test("snapshot is populated, disjoint, and the module fits maxScriptBytes", async () => {
  const snapshot = await snapshotOf();
  const clean = snapshot.clean.split(" ");
  const hidden = snapshot.hidden.split(" ");
  assert.ok(clean.length >= 400, "clean titles");
  assert.ok(hidden.length >= 10, "hidden titles");
  assert.equal(clean.some((slug) => hidden.includes(slug)), false);
  assert.ok(hidden.includes("star-embracing-swordmaster"));
  assert.ok(Buffer.byteLength(await read("modules/in-manga/index.js")) < 262144);
});

test("search runs over the catalogue index, hides mature titles, and returns nothing for nonsense or adult terms", async () => {
  const { module, calls } = await setup();
  const found = plain(await module.searchResults("crimson", 1));
  assert.deepEqual(found.items.map((item) => item.id), [SERIES]);
  assert.match(found.items[0].image, /^https:\/\/in-manga\.com\/img\/manga\/[A-Za-z0-9]+\/meta\/cover\.webp$/);
  assert.equal(calls.filter((call) => /search-index/.test(call.url)).length, 1);
  assert.equal(calls.every((call) => !/\/crimson-reset\/$/.test(call.url)), true, "clean snapshot titles need no per-title request");
  const nonsense = plain(await module.searchResults("zzqqxxnothing", 1));
  assert.deepEqual(nonsense, { items: [], hasMore: false });
  // The mature-tagged title is in the fixture index but never listed.
  assert.deepEqual(plain(await module.searchResults("star-embracing", 1)).items, []);
  assert.deepEqual(plain(await module.searchResults("", 1)).items, []);
  for (const term of ["ecchi", "hentai", "porn", "ผู้ใหญ่"]) {
    assert.deepEqual(plain(await module.searchResults(term, 1)).items, [], term);
  }
});

test("details parse title, genres, author and status; mature and untagged titles are refused", async () => {
  const { module, fx } = await setup();
  const details = plain(await module.extractDetails(SERIES));
  assert.equal(details.id, SERIES);
  assert.match(details.title, /^Crimson Reset/);
  assert.deepEqual(details.genres, ["ดราม่า", "ผจญภัย", "แฟนตาซี", "แอ็คชั่น"]);
  assert.equal(details.author, "Kim Hyungjoon, Moksu");
  assert.equal(details.status, "Ongoing");
  assert.ok(details.description.length > 40);
  assert.match(details.image, /^https:\/\/in-manga\.com\/img\/manga\//);
  await assert.rejects(module.extractDetails(ADULT), /tagged "mature"/);
  const { module: other } = await setup((url) => (url === SERIES ? ok(fx.details.replace(/<div class="fact-tags">[\s\S]*?<\/div>/, "")) : null));
  await assert.rejects(other.extractDetails(SERIES), /no readable category list/);
  await assert.rejects(module.extractDetails("https://in-manga.com/latest/"), /Invalid/);
  await assert.rejects(module.extractDetails("https://evil.example/crimson-reset/"), /Invalid/);
});

test("chapters list the whole series with strict URLs, numbers and ISO dates, newest first", async () => {
  const { module } = await setup();
  const chapters = plain(await module.extractChapters(SERIES));
  assert.equal(chapters.length, 73);
  assert.equal(chapters[0].title, "ตอนที่ 73");
  assert.equal(chapters[0].number, 73);
  assert.equal(chapters[0].releaseDate, "2026-12-22");
  assert.equal(chapters[72].number, 1);
  assert.equal(new Set(chapters.map((chapter) => chapter.id)).size, 73);
  for (const chapter of chapters) {
    assert.match(chapter.id, /^https:\/\/in-manga\.com\/crimson-reset-%E0%B8%95%E0%B8%AD%E0%B8%99%E0%B8%97%E0%B8%B5%E0%B9%88-[0-9.]+\/$/);
    assert.equal(chapter.language, "th");
  }
  await assert.rejects(module.extractChapters(ADULT), /tagged "mature"/);
});

test("a truncated chapter list is an error, not a shorter list", async () => {
  const { module, fx } = await setup((url) => (url === SERIES ? ok(fx.details.slice(0, fx.details.indexOf('data-chapter-search="ตอนที่ 5"'))) : null));
  await assert.rejects(module.extractChapters(SERIES), /incomplete/);
});

test("images: every page comes from the title's own folder, with the app Referer and image Accept", async () => {
  const { module, calls } = await setup();
  const pages = plain(await module.extractImages(CHAPTER));
  assert.equal(pages.length, 43);
  assert.equal(new Set(pages.map((page) => page.url)).size, 43);
  for (const page of pages) {
    assert.match(page.url, /^https:\/\/in-manga\.com\/images\/crimson-reset\/%E0%B8%95%E0%B8%AD%E0%B8%99%E0%B8%97%E0%B8%B5%E0%B9%88-72\/%E0%B8%AB%E0%B8%99%E0%B9%89%E0%B8%B2-\d+\.webp\?v=[0-9a-f]+$/);
    assert.equal(page.headers.Referer, "https://in-manga.com/");
  }
  assert.match(pages[0].url, /-1\.webp/);
  assert.ok(calls.some((call) => call.url === SERIES), "the owning title page is re-read first");
  // The module sends no User-Agent of its own: the site does not need one.
  assert.equal(calls.every((call) => !("User-Agent" in call.headers)), true);
});

test("images are refused for foreign chapters, locked pages, partial chapters and unknown chapters", async () => {
  const { module, fx } = await setup();
  // A crafted reference to a mature title's chapter is refused by the title gate.
  await assert.rejects(module.extractImages("https://in-manga.com/star-embracing-swordmaster-%E0%B8%95%E0%B8%AD%E0%B8%99%E0%B8%97%E0%B8%B5%E0%B9%88-1/"), /tagged "mature"/);
  // A chapter that is not in the series' own list is refused.
  await assert.rejects(module.extractImages("https://in-manga.com/crimson-reset-%E0%B8%95%E0%B8%AD%E0%B8%99%E0%B8%97%E0%B8%B5%E0%B9%88-999/"), /not part of this series/);
  for (const bad of ["https://in-manga.com/crimson-reset/", "https://in-manga.com/latest-%E0%B8%95%E0%B8%AD%E0%B8%99/", "crimson-reset", "https://evil.example/crimson-reset-%E0%B8%95%E0%B8%AD%E0%B8%99%E0%B8%97%E0%B8%B5%E0%B9%88-72/"]) {
    await assert.rejects(module.extractImages(bad), /Invalid/, bad);
  }
  const variant = async (transform) => (await setup((url) => (url === CHAPTER ? ok(transform(fx.chapter)) : null))).module;
  await assert.rejects((await variant((html) => html.replace('data-series-slug="crimson-reset"', 'data-series-slug="other-series"'))).extractImages(CHAPTER), /different series/);
  await assert.rejects((await variant((html) => html.replace("/images/crimson-reset/", "/images/other-series/"))).extractImages(CHAPTER), /outside the title's image folder/);
  await assert.rejects((await variant((html) => html.replace(/<img\b[^>]*data-page-index="42"[^>]*>/, ""))).extractImages(CHAPTER), /lists 42 of 43/);
  await assert.rejects((await variant((html) => html.replace('class="viewer-pages"', 'class="viewer-pages locked"'))).extractImages(CHAPTER), /locked/);
  await assert.rejects((await variant((html) => html.replace(/<img\b[^>]*data-page-index[^>]*>/g, ""))).extractImages(CHAPTER), /no readable pages/);
});

test("bot-check, empty and failing responses are errors", async () => {
  const challenge = (await setup(() => ({ ok: false, status: 403, text: async () => "<html><head><title>Just a moment...</title></head><body>cf-browser-verification</body></html>" }))).module;
  await assert.rejects(challenge.extractDetails(SERIES), /bot-check/);
  const empty = (await setup(() => ok("   "))).module;
  await assert.rejects(empty.extractChapters(SERIES), /empty response/);
  const down = (await setup(() => fail(500))).module;
  await assert.rejects(down.extractDetails(SERIES), /HTTP 500/);
});

test("latest feed and discovery home list tiles, drop snapshot-hidden titles and cap live checks", async () => {
  const snapshot = await snapshotOf();
  const hidden = snapshot.hidden.split(" ")[0];
  const clean = snapshot.clean.split(" ");
  const tile = (slug) => `<li><div class="tile"><a href="/${slug}/" class="tile-link"><div class="tile-art"><img src="/img/manga/x${slug.length}/meta/cover.webp" alt="" /></div><div class="tile-body"><p class="tile-name">Title ${slug}</p></div></a></div></li>`;
  const unknown = Array.from({ length: 9 }, (_, index) => `fixture-unknown-${index}`);
  const page = (slugs, next) => `<html><body><ul>${slugs.map(tile).join("")}</ul>${next ? '<a href="/latest/page/2/" class="paging-link">2</a>' : ""}</body></html>`;
  const { module, calls } = await setup((url, fx) => {
    if (/\/latest\/$/.test(url)) return ok(page([hidden, clean[0], ...unknown, clean[1]], true));
    if (/\/fixture-unknown-\d+\/$/.test(url)) return ok(fx.details);
    return null;
  });
  const feed = plain(await module.discoveryFeed("latest", 1));
  const ids = feed.items.map((item) => item.id.split("/")[3]);
  assert.ok(ids.includes(clean[0]) && ids.includes(clean[1]));
  assert.equal(ids.includes(hidden), false);
  assert.equal(calls.filter((call) => /fixture-unknown/.test(call.url)).length, 5, "live checks are capped per call");
  assert.equal(ids.filter((id) => /fixture-unknown/.test(id)).length, 5);
  assert.equal(feed.hasMore, true);
  assert.equal(calls.some((call) => call.url.endsWith(`/${clean[0]}/`) || call.url.endsWith(`/${hidden}/`)), false, "snapshot titles are not fetched");
  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["latest", "popular"]);
  assert.ok(home.sections.every((section) => section.items.length > 0));
  assert.equal(home.sections.flatMap((section) => section.items).some((item) => item.id === ADULT), false);
  // Popular feed is the rated catalogue index, gated the same way.
  const popular = plain(await module.discoveryFeed("popular", 1));
  assert.ok(popular.items.length > 0);
  assert.equal(popular.items.some((item) => item.id === ADULT), false);
});

test("live check results override the snapshot for an unknown title tagged mature", async () => {
  const { module, fx } = await setup((url) => (/\/fixture-new\/$/.test(url) ? ok(fx.adult) : null));
  const { items } = plain(await module.searchResults("crimson", 1));
  assert.equal(items.length, 1);
  await assert.rejects(module.extractDetails("https://in-manga.com/fixture-new/"), /tagged "mature"/);
});

test("a title containing the word coin (เหรียญ) is not mistaken for a locked chapter", async () => {
  const { module, fx } = await setup((url) => {
    if (url === CHAPTER) return ok(fx.chapter.replace(/data-series-title="[^"]*"/, 'data-series-title="Start with Trillions of Coins เริ่มต้นด้วยล้านๆเหรียญ"').replace('data-chapter-label="ตอนที่ 72"', 'data-chapter-label="ตอนที่ 72 เหรียญทอง"'));
    return null;
  });
  assert.equal(plain(await module.extractImages(CHAPTER)).length, 43);
  const { module: locked } = await setup((url) => (url === CHAPTER ? ok(fx.chapter.replace('id="viewer-pages"', 'id="viewer-pages" data-locked="true"')) : null));
  await assert.rejects(locked.extractImages(CHAPTER), /locked/);
});

test("Thai and English blurb words refuse a title in details, chapters and images", async () => {
  const snapshot = await snapshotOf();
  assert.ok(snapshot.hidden.split(" ").includes("berserk"));
  assert.ok(snapshot.hidden.split(" ").includes("kichiku-eiyuu-savage-hero"));
  for (const word of ["ราคะ", "หลับนอน", "เซ็กส์", "ร่วมรัก", "ลามก", "18+", "ผู้ใหญ่", "sexual"]) {
    const { module, fx } = await setup((url) => (url === SERIES ? ok(fx.details.replace(/<p class="blurb">/, `<p class="blurb">เรื่องนี้เต็มไปด้วย ${word} `)) : null));
    await assert.rejects(module.extractDetails(SERIES), /explicit word/, word);
    await assert.rejects(module.extractChapters(SERIES), /explicit word/, word);
    await assert.rejects(module.extractImages(CHAPTER), /explicit word/, word);
  }
});

test("snapshot-hidden titles are refused in details, chapters and images even when the page looks clean", async () => {
  const { module, fx } = await setup((url) => (/\/berserk\//.test(url) || /\/berserk-/.test(url) ? ok(fx.details) : null));
  await assert.rejects(module.extractDetails("https://in-manga.com/berserk/"), /reviewed-hidden/);
  await assert.rejects(module.extractChapters("https://in-manga.com/berserk/"), /reviewed-hidden/);
  await assert.rejects(module.extractImages("https://in-manga.com/berserk-%E0%B8%95%E0%B8%AD%E0%B8%99%E0%B8%97%E0%B8%B5%E0%B9%88-1/"), /reviewed-hidden/);
});
