import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const fixture = (name) => readFile(new URL(`modules/mangarw/fixtures/${name}`, root), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));

async function load(routes) {
  const calls = [];
  const fetchv2 = async (url, headers, method, body, options) => {
    calls.push({ url, headers, method, options });
    const parsed = new URL(url);
    assert.equal(parsed.origin, "https://mangarw.com");
    assert.equal(method, "GET");
    const key = decodeURIComponent(parsed.pathname + parsed.search);
    for (const [pattern, file] of routes) {
      if (key.startsWith(pattern)) {
        const picked = typeof file === "function" ? file(key) : file;
        const html = picked === null ? null : picked.startsWith("<") ? picked : await fixture(picked);
        if (html === null) return { ok: false, status: 404, headers: {}, body: "" };
        return { ok: true, status: 200, headers: {}, body: html };
      }
    }
    return { ok: false, status: 404, headers: {}, body: "" };
  };
  const context = vm.createContext({
    URL, URLSearchParams, TextDecoder, TextEncoder, Uint8Array, fetchv2,
    setTimeout: (callback) => { callback(); return 0; }, clearTimeout,
  });
  context.globalThis = context;
  new vm.Script(await readFile(new URL("modules/mangarw/index.js", root), "utf8")).runInContext(context);
  return { module: context, calls };
}

const KNOWN = "https://mangarw.com/manga/%E3%83%86%E3%82%B9%E3%83%88%E6%BC%AB%E7%94%BB/100";
const BLOCKED = "https://mangarw.com/manga/%E3%83%96%E3%83%A9%E3%83%83%E3%82%AF%E3%83%9C%E3%83%83%E3%82%AF%E3%82%B9/10201";

test("manifest declares every key the app needs and only the observed hosts", async () => {
  const manifest = JSON.parse(await readFile(new URL("modules/mangarw/manifest.json", root), "utf8"));
  assert.deepEqual(manifest.allowedHosts.slice().sort(), ["cdn.mangaraw123.com", "mangarw.com", "storage.mangabuzz.org"]);
  assert.equal(manifest.language, "ja");
  assert.deepEqual(manifest.legacyIDs, []);
  assert.equal(manifest.contentType, "pageImages");
});

test("home, feeds and search hide snapshot-blocked and adult-titled cards and cap live lookups", async () => {
  const { module, calls } = await load([
    ["/browse?q=", "browse.html"],
    ["/browse?sort=latest&page=3", "browse-last.html"],
    ["/browse", "browse.html"],
    ["/manga/", (key) => (key.includes("/99999") ? "series-unknown.html" : key.includes("/99998") ? "series-unknown-adult.html" : null)],
    ["/", "home.html"],
  ]);
  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["popular", "latest"]);
  const popular = home.sections[0].items.map((item) => item.title);
  assert.deepEqual(popular, ["テスト漫画", "試験の物語", "青い朝"]);
  // The latest list drops the adult-worded title; the unknown title is checked live.
  assert.deepEqual(home.sections[1].items.map((item) => item.title), ["青い朝", "新作テスト"]);
  assert.equal(home.sections[0].items[0].image, "https://cdn.mangaraw123.com/covers/test-a.jpg");
  assert.equal(home.sections[0].items[0].id, KNOWN);
  assert.ok(calls.every((call) => !("User-Agent" in call.headers)));

  const feed = plain(await module.discoveryFeed("latest", 1));
  assert.deepEqual(feed.items.map((item) => item.title), ["テスト漫画", "試験の物語", "新作テスト"]);
  assert.equal(feed.hasMore, true);
  assert.ok(calls.some((call) => call.url === "https://mangarw.com/browse?sort=latest"));
  assert.equal(plain(await module.discoveryFeed("latest", 2)).items.length, 3);
  const last = plain(await module.discoveryFeed("latest", 3));
  assert.equal(last.hasMore, false);

  const found = plain(await module.searchResults("テスト", 1));
  assert.ok(found.items.every((item) => item.title !== "ブラックボックス"));
  assert.ok(calls.some((call) => call.url === "https://mangarw.com/browse?q=%E3%83%86%E3%82%B9%E3%83%88"));
  const before = calls.length;
  assert.deepEqual(plain(await module.searchResults("エロ漫画", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("hentai", 1)), { items: [], hasMore: false });
  assert.equal(calls.length, before);
});

test("unknown titles beyond the live-lookup budget are hidden", async () => {
  const cards = Array.from({ length: 9 }, (_, index) => {
    const id = 99000 + index;
    return `<li><a href="/manga/x/${id}" title="t${index}"><div><img src="data:," data-src="https://cdn.mangaraw123.com/c.jpg"/></div></a></li>`;
  }).join("");
  const { module, calls } = await load([
    ["/browse", () => `<ul>${cards}</ul>`],
    ["/manga/", "series-unknown.html"],
  ]);
  const found = plain(await module.searchResults("x", 1));
  // series-unknown.html is for id 99999, so ownership fails and nothing is shown.
  assert.equal(found.items.length, 0);
  assert.equal(calls.filter((call) => call.url.includes("/manga/")).length, 5);
});

test("details and chapters read the selected series only and refuse blocked or unreadable ones", async () => {
  const routes = [
    ["/manga/テスト漫画/100", "series.html"],
    ["/manga/ブラックボックス/10201", "series-adult.html"],
    ["/manga/ジャンルなし/10202", "series-nogenre.html"],
    ["/manga/新作テスト/99999", "series-unknown.html"],
    ["/manga/未知の作品/99998", "series-unknown-adult.html"],
    ["/manga/テスト漫画/104", "series-incomplete.html"],
  ];
  const { module, calls } = await load(routes);
  const details = plain(await module.extractDetails(KNOWN));
  assert.equal(details.title, "テスト漫画");
  assert.deepEqual(details.genres, ["Action", "Sports"]);
  assert.equal(details.status, "Ongoing");
  assert.equal(details.description, "架空の説明文です。");
  assert.equal(details.image, "https://cdn.mangaraw123.com/covers/test-a.jpg");

  const chapters = plain(await module.extractChapters(KNOWN));
  assert.deepEqual(chapters.map((chapter) => chapter.title), ["第3話", "第2話", "第1.5話", "第1話"]);
  assert.deepEqual(chapters.map((chapter) => chapter.number), [3, 2, 1.5, 1]);
  assert.equal(chapters[0].id, "https://mangarw.com/read?id=700003&series=100");
  assert.equal(chapters[0].releaseDate, "2026-12-20");
  assert.ok(chapters.every((chapter) => !chapter.id.includes("555")));

  // Blocked by snapshot: refused without even a network request.
  const before = calls.length;
  await assert.rejects(() => module.extractDetails(BLOCKED), /content policy/);
  await assert.rejects(() => module.extractChapters(BLOCKED), /content policy/);
  assert.equal(calls.length, before);
  // Unknown to the snapshot, no genres -> refused (fail closed).
  await assert.rejects(() => module.extractDetails("https://mangarw.com/manga/%E3%82%B8%E3%83%A3%E3%83%B3%E3%83%AB%E3%81%AA%E3%81%97/10202"), /genres could not be read/);
  // Unknown id with an adult word in the description -> refused.
  await assert.rejects(() => module.extractDetails("https://mangarw.com/manga/%E6%9C%AA%E7%9F%A5%E3%81%AE%E4%BD%9C%E5%93%81/99998"), /content policy/);
  // Unknown id with a clean page passes the live check.
  assert.equal(plain(await module.extractDetails("https://mangarw.com/manga/%E6%96%B0%E4%BD%9C%E3%83%86%E3%82%B9%E3%83%88/99999")).title, "新作テスト");
  // A chapter list shorter than the declared count is an incomplete list.
  await assert.rejects(() => module.extractChapters("https://mangarw.com/manga/%E3%83%86%E3%82%B9%E3%83%88%E6%BC%AB%E7%94%BB/104"), /incomplete|belong|content policy/);
  await assert.rejects(() => module.extractDetails("https://example.com/manga/x/100"), /Invalid/);
});

test("images are bound to the series the chapter reference was issued for", async () => {
  const { module, calls } = await load([
    ["/read?id=700003", "read.html"],
    ["/read?id=700004", "read-other.html"],
    ["/read?id=800001", "read-adult.html"],
    ["/manga/", "series.html"],
  ]);
  const pages = plain(await module.extractImages("https://mangarw.com/read?id=700003&series=100"));
  assert.deepEqual(pages.map((page) => page.url), [
    "https://storage.mangabuzz.org/library/9/1/0.webp",
    "https://storage.mangabuzz.org/library/9/1/1.webp",
    "https://storage.mangabuzz.org/library/9/1/2%20b.webp",
  ]);
  assert.equal(pages[0].headers.Referer, "https://mangarw.com/");
  assert.ok(calls.some((call) => call.url === "https://mangarw.com/read?id=700003"));
  // The reader page belongs to series 104, not the 100 the reference claims.
  await assert.rejects(() => module.extractImages("https://mangarw.com/read?id=700004&series=100"), /does not belong/);
  // A reader page of a blocked series is refused even with a matching reference.
  await assert.rejects(() => module.extractImages("https://mangarw.com/read?id=800001&series=10201"), /content policy/);
  await assert.rejects(() => module.extractImages("https://mangarw.com/read?id=700003"), /Invalid/);
  await assert.rejects(() => module.extractImages("https://mangarw.com/read?id=700003&series=100&x=1"), /Invalid/);
});

test("challenge pages and empty chapters raise errors", async () => {
  const challenge = await load([["/", () => "<title>Just a moment...</title>"]]);
  await assert.rejects(() => challenge.module.discoveryHome(), /bot-check/);
  const empty = await load([["/read?id=1", "read-adult.html"], ["/manga/", () => "<html><h1>x</h1></html>"]]);
  await assert.rejects(() => empty.module.extractImages("https://mangarw.com/read?id=1&series=100"), /does not belong/);
});

test("sexual wording in titles, alternative titles and descriptions is refused, and listed titles never refuse on open", async () => {
  const card = (id, title) => `<li><a href="/manga/x/${id}" title="${title}"><div><img src="data:," data-src="https://cdn.mangaraw123.com/c.jpg"/></div></a></li>`;
  const titles = ["性的にこらしめる", "カラダ目当て", "俺の×××", "貞操逆転異世界でスケベな美女たち", "ド貧乳の悩み", "夜伽の姫", "濡れた制服", "抱かれたい男"];
  const { module, calls } = await load([
    ["/browse", () => `<ul>${card(100, "テスト漫画")}${titles.map((title, index) => card(99100 + index, title)).join("")}</ul>`],
    ["/manga/", "series-unknown.html"],
  ]);
  const found = plain(await module.searchResults("テスト", 1));
  assert.deepEqual(found.items.map((item) => item.title), ["テスト漫画"]);
  assert.equal(calls.filter((call) => call.url.includes("/manga/")).length, 0);

  // Snapshot-hidden ids from the re-test (sexual titles, no-genre and description-flagged ones).
  const hiddenIDs = [1693, 5399, 4944, 2433, 416, 5325];
  for (const id of hiddenIDs) {
    await assert.rejects(() => module.extractDetails(`https://mangarw.com/manga/x/${id}`), /content policy/);
    await assert.rejects(() => module.extractChapters(`https://mangarw.com/manga/x/${id}`), /content policy/);
  }
  const hiddenCards = await load([["/browse", () => `<ul>${hiddenIDs.map((id) => card(id, `作品${id}`)).join("")}</ul>`]]);
  assert.equal(plain(await hiddenCards.module.searchResults("作品", 1)).items.length, 0);
  assert.equal(hiddenCards.calls.filter((call) => call.url.includes("/manga/")).length, 0);

  const live = await load([
    ["/manga/x/99997", "series-alt-adult.html"],
    ["/manga/x/99996", "series-desc-adult.html"],
  ]);
  await assert.rejects(() => live.module.extractDetails("https://mangarw.com/manga/x/99997"), /adult marker/);
  await assert.rejects(() => live.module.extractDetails("https://mangarw.com/manga/x/99996"), /description carries an adult marker/);
});
