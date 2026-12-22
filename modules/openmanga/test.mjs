import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const fixture = async (name) => JSON.parse(await readFile(new URL(`modules/openmanga/fixtures/${name}`, root), "utf8"));
const plain = (value) => JSON.parse(JSON.stringify(value));
const API = "https://api.openmanga.net/api";
const S = "11111111-1111-4111-8111-1111111111";
const CH = "22222222-2222-4222-8222-222222222201";

function response(value, status = 200) {
  const body = typeof value === "string" ? value : JSON.stringify(value);
  return { ok: status >= 200 && status < 300, status, headers: {}, body, bodyDropped: false, text: async () => body };
}

async function loadModule(route) {
  const calls = [];
  const context = vm.createContext({
    URL, URLSearchParams, TextDecoder, TextEncoder, Date, JSON,
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout() {},
    fetchv2: async (url, headers, method) => {
      calls.push({ url, headers });
      assert.equal(method, "GET");
      assert.ok(["api.openmanga.net", "openmanga.net"].includes(new URL(url).hostname), `unexpected host ${url}`);
      assert.equal(headers.Referer, "https://openmanga.net/");
      return route(url);
    },
  });
  context.globalThis = context;
  new vm.Script(await readFile(new URL("modules/openmanga/index.js", root), "utf8"), { filename: "modules/openmanga/index.js" }).runInContext(context);
  return { module: context.SynthetiqModule, calls };
}

async function defaultRoute(overrides = {}) {
  const files = {
    [`${API}/tags`]: await fixture("tags.json"),
    [`${API}/manga/fixture-alpha`]: await fixture("details.json"),
    [`${API}/manga/fixture-adult`]: await fixture("details-adult.json"),
    [`${API}/manga/fixture-etti`]: await fixture("details-tagged.json"),
    [`${API}/manga/fixture-notags`]: await fixture("details-notags.json"),
    [`${API}/manga/fixture-beta`]: await fixture("details-beta.json"),
    [`${API}/manga/${S}01/chapters?limit=200`]: await fixture("chapters-page-1.json"),
    [`${API}/manga/${S}01/chapters?limit=200&cursor=Y3Vyc29yMQ`]: await fixture("chapters-page-2.json"),
    [`${API}/chapters/${CH}`]: await fixture("chapter.json"),
    [`${API}/chapters/${CH}/pages`]: await fixture("pages.json"),
    ...overrides,
  };
  return (url) => {
    if (url.startsWith(`${API}/manga/search?`)) return response(overrides.search || files.search || { items: [] });
    return files[url] ? response(files[url]) : response({ error: "missing" }, 404);
  };
}

test("listing keeps only approved, allowed-rating titles without adult title words", async () => {
  const search = await fixture("search.json");
  const { module, calls } = await loadModule(await defaultRoute({ search }));
  const result = plain(await module.searchResults("fixture", 1));
  assert.deepEqual(result.items.map((item) => item.id), [
    "https://openmanga.net/manga/fixture-alpha",
    "https://openmanga.net/manga/fixture-beta",
  ]);
  assert.equal(result.hasMore, false);
  assert.match(result.items[0].image, /^https:\/\/api\.openmanga\.net\/manga-images\//);
  const request = calls.find((call) => call.url.includes("/manga/search?")).url;
  assert.match(request, /[?&]q=fixture\b/);
  for (const rating of ["6plus", "12plus", "16plus"]) assert.ok(request.includes(`age_rating=${rating}`));
  assert.ok(!request.includes("18plus"));
  for (const id of [56, 57, 125, 103, 7]) assert.ok(request.includes(`tags_ex=${id}`), `tags_ex=${id}`);
  assert.ok(!request.includes("tags_ex=3"));
});

test("pagination uses offsets and discovery builds two sections", async () => {
  const search = await fixture("search.json");
  search.has_more = true;
  const { module, calls } = await loadModule(await defaultRoute({ search }));
  const page2 = await module.searchResults("", 2);
  assert.equal(page2.hasMore, true);
  assert.ok(calls.some((call) => call.url.includes("offset=24")));
  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["popular", "latest"]);
  assert.ok(calls.some((call) => call.url.includes("sort=updated_at")));
  assert.ok((await module.discoveryFeed("latest", 1)).items.length > 0);
});

test("listing refuses to run when the blocked tag ids cannot be resolved", async () => {
  const route = await defaultRoute({ [`${API}/tags`]: { tags: [{ id: 3, slug: "boevik", name: "x", type: "genre" }] } });
  const { module } = await loadModule(route);
  await assert.rejects(() => module.searchResults("x", 1), /refusing to list/);
});

test("details pass for a safe title and refuse adult, tagged, unrated-tag and foreign titles", async () => {
  const { module } = await loadModule(await defaultRoute());
  const details = plain(await module.extractDetails("https://openmanga.net/manga/fixture-alpha"));
  assert.equal(details.title, "Фикстура Альфа");
  assert.deepEqual(details.genres, ["Боевик", "Комедия"]);
  assert.equal(details.contentRating, "16plus");
  await assert.rejects(() => module.extractDetails("https://openmanga.net/manga/fixture-adult"), /age-rating:18plus/);
  await assert.rejects(() => module.extractDetails("https://openmanga.net/manga/fixture-etti"), /tag:etti/);
  await assert.rejects(() => module.extractDetails("https://openmanga.net/manga/fixture-notags"), /no tag list/);
  await assert.rejects(() => module.extractDetails("not a title!"), /Invalid OpenManga/);
  const wrong = await loadModule(await defaultRoute({ [`${API}/manga/fixture-alpha`]: await fixture("details-beta.json") }));
  await assert.rejects(() => wrong.module.extractDetails("fixture-alpha"), /different title/);
});

test("chapters follow the cursor, prefer originals, hide unpublished and never serve adult titles", async () => {
  const { module } = await loadModule(await defaultRoute());
  const chapters = plain(await module.extractChapters("https://openmanga.net/manga/fixture-alpha"));
  assert.deepEqual(chapters.map((chapter) => chapter.number), [3, 2, 1]);
  assert.equal(chapters[0].id, "https://openmanga.net/manga/fixture-alpha/chapter/22222222-2222-4222-8222-222222222203");
  assert.equal(chapters[0].title, "Глава 3");
  assert.equal(chapters[1].title, "Том 1 Глава 2 — Fixture");
  assert.ok(chapters.every((chapter) => chapter.language === "ru"));
  await assert.rejects(() => module.extractChapters("https://openmanga.net/manga/fixture-adult"), /not served/);
  await assert.rejects(() => module.extractChapters("https://openmanga.net/manga/fixture-etti"), /not served/);
});

test("images are bound to the title and chapter and keep the site Referer", async () => {
  const { module } = await loadModule(await defaultRoute());
  const id = `https://openmanga.net/manga/fixture-alpha/chapter/${CH}`;
  const pages = plain(await module.extractImages(id));
  assert.equal(pages.length, 3);
  assert.ok(pages.every((page) => page.url.startsWith(`https://api.openmanga.net/manga-images/cold/chapters/${CH}/pages/`)));
  assert.ok(pages.every((page) => page.headers.Referer === "https://openmanga.net/"));
  assert.deepEqual(pages.map((page) => page.url.split("/").pop()), ["1.webp", "2.webp", "3.webp"]);
  await assert.rejects(() => module.extractImages("https://openmanga.net/manga/fixture-alpha"), /Invalid OpenManga/);
  await assert.rejects(() => module.extractImages("https://openmanga.net/manga/fixture-adult/chapter/" + CH), /not served/);
  // A chapter that belongs to another title is refused.
  const other = await loadModule(await defaultRoute({ [`${API}/chapters/${CH}`]: await fixture("chapter-other-title.json") }));
  await assert.rejects(() => other.module.extractImages(id), /different chapter|does not belong/);
  const crossed = await loadModule(await defaultRoute({
    [`${API}/chapters/${CH}`]: { ...(await fixture("chapter.json")), manga_id: `${S}02`, manga_slug: "fixture-beta" },
  }));
  await assert.rejects(() => crossed.module.extractImages(id), /does not belong/);
});

test("images refuse pending, future, partial and foreign-host chapters", async () => {
  const id = `https://openmanga.net/manga/fixture-alpha/chapter/${CH}`;
  const pending = await loadModule(await defaultRoute({ [`${API}/chapters/${CH}`]: { ...(await fixture("chapter.json")), content_status: "pending" } }));
  await assert.rejects(() => pending.module.extractImages(id), /not approved/);
  const future = await loadModule(await defaultRoute({ [`${API}/chapters/${CH}`]: await fixture("chapter-future.json") }));
  await assert.rejects(() => future.module.extractImages(id), /not published/);
  const processing = await loadModule(await defaultRoute({ [`${API}/chapters/${CH}/pages`]: await fixture("pages-processing.json") }));
  await assert.rejects(() => processing.module.extractImages(id), /incomplete/);
  const foreign = await loadModule(await defaultRoute({ [`${API}/chapters/${CH}/pages`]: await fixture("pages-foreign.json") }));
  await assert.rejects(() => foreign.module.extractImages(id), /incomplete/);
  const short = await loadModule(await defaultRoute({ [`${API}/chapters/${CH}`]: { ...(await fixture("chapter.json")), pages_count: 9 } }));
  await assert.rejects(() => short.module.extractImages(id), /incomplete/);
});

test("HTTP failures and bot-check bodies are errors, not empty results", async () => {
  const down = await loadModule(() => response({ error: "boom" }, 500));
  await assert.rejects(() => down.module.searchResults("x", 1), /HTTP 500/);
  const challenge = await loadModule(() => response("<html>Just a moment...</html>"));
  await assert.rejects(() => challenge.module.extractDetails("fixture-alpha"), /bot-check/);
});

test("adult-themed wording, doujinshi, loli/shota and snapshot titles are hidden everywhere", async () => {
  const base = await fixture("details.json");
  const variants = {
    "school-infirmary-nurse-that-wants-to-teach-adult-stuff": { slug: "school-infirmary-nurse-that-wants-to-teach-adult-stuff", title: "Школьная медсестра" },
    "kimetsu-no-yaiba-shinobu-x-tanjirou-doujinshi": { slug: "kimetsu-no-yaiba-shinobu-x-tanjirou-doujinshi", title: "Клинок" },
    "gintama-dj-loli-samurai": { slug: "gintama-dj-loli-samurai", title: "Гинтама" },
    "slug-dj-only": { slug: "some-title-dj-extra", title: "Что-то" },
    "desc-doujinshi": { slug: "desc-doujinshi", description: "Это додзинси по мотивам." },
    "desc-adult": { slug: "desc-adult", description: "Манга для взрослых с эротическими сценами." },
    "desc-sex": { slug: "desc-sex", description: "A story with explicit sex scenes." },
    "desc-18": { slug: "desc-18", description: "Контент 18+." },
    "desc-loli": { slug: "desc-loli", description: "Лоли-героиня." },
    "alt-hentai": { slug: "alt-hentai", alt_titles: ["Some Hentai Story"] },
    "tag-name-doujin": { slug: "tag-name-doujin", tags: [{ id: 1, slug: "x1", name: "Додзинси", type: "tag" }] },
    "succubus-title": { slug: "succubus-title", title: "Succubus Story" },
    "succubus-ru": { slug: "succ-ru", title: "Суккуб-сан" },
    "snapshot-six": { slug: "seirou-opera", title: "Opera" },
    "snapshot-only": { slug: "tonari-no-yamada", title: "Тонари" },
  };
  const rows = Object.entries(variants).map(([key, patch], index) => ({ ...base, id: `${S}${50 + index}`, ...patch }));
  const { module } = await loadModule(await defaultRoute({
    search: { has_more: false, items: [...rows, ...(await fixture("search.json")).items.slice(0, 1)] },
    ...Object.fromEntries(rows.map((row) => [`${API}/manga/${row.slug}`, row])),
  }));
  const listed = await module.searchResults("x", 1);
  assert.deepEqual(plain(listed.items).map((item) => item.id), ["https://openmanga.net/manga/fixture-alpha"]);
  for (const row of rows) {
    const id = `https://openmanga.net/manga/${row.slug}`;
    await assert.rejects(() => module.extractDetails(id), /not served/, `details ${row.slug}`);
    await assert.rejects(() => module.extractChapters(id), /not served/, `chapters ${row.slug}`);
    await assert.rejects(() => module.extractImages(`${id}/chapter/${CH}`), /not served/, `images ${row.slug}`);
  }
});

test("clean descriptions with ordinary words stay visible", async () => {
  const base = await fixture("details.json");
  const row = { ...base, slug: "plain-title", description: "Школьная комедия о дружбе, героях и приключениях. Sixth sense, Essex." };
  const { module } = await loadModule(await defaultRoute({ search: { has_more: false, items: [row] }, [`${API}/manga/plain-title`]: row }));
  assert.equal((await module.searchResults("x", 1)).items.length, 1);
  assert.equal((await module.extractDetails("plain-title")).title, "Фикстура Альфа");
});
