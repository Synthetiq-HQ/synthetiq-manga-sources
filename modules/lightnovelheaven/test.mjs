import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const fixture = (name) => readFile(new URL(`modules/lightnovelheaven/fixtures/${name}`, root), "utf8");
const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, body, text: async () => body });
const plain = (value) => JSON.parse(JSON.stringify(value));

async function load(routes) {
  const calls = [];
  const fetchv2 = async (url, headers, method, body, options) => {
    calls.push({ url, headers, method, body, options });
    for (const [pattern, handler] of routes) {
      if (pattern.test(url)) return typeof handler === "function" ? handler(url, calls.length) : response(await fixture(handler));
    }
    throw new Error(`Unexpected LightNovelHeaven URL: ${url}`);
  };
  const context = vm.createContext({ URL, URLSearchParams, TextDecoder, TextEncoder, Date, JSON, setTimeout: (fn) => { fn(); return 0; }, clearTimeout() {}, fetchv2 });
  context.globalThis = context;
  new vm.Script(await readFile(new URL("modules/lightnovelheaven/index.js", root), "utf8"), { filename: "modules/lightnovelheaven/index.js" }).runInContext(context);
  const module = Object.fromEntries(Object.entries(context.SynthetiqModule).map(([name, fn]) => [name, async (...args) => plain(await fn(...args))]));
  return { module, calls };
}

const DETAIL_ROUTES = [
  [/\/series\/fixture-quest\/$/, "details.html"],
  [/\/series\/fixture-disguised\/$/, "details-disguised-summary.html"],
  [/\/series\/fixture-tagged\/$/, "details-mature.html"],
  [/\/series\/fixture-nogenre\/$/, "details-nogenre.html"],
  [/\/series\/fixture-wrongcanon\/$/, "details-wrong-canonical.html"],
];

test("search hides blocked genres, explicit titles, snapshot-hidden and unverifiable titles", async () => {
  const { module, calls } = await load([[/\?s=fixture&post_type=wp-manga$/, "search.html"], ...DETAIL_ROUTES]);
  const result = await module.searchResults("fixture");
  const ids = result.items.map((item) => item.id);
  assert.ok(ids.includes("fixture-quest"), "clean unknown title passes its live check");
  assert.ok(ids.includes("supreme-crazy-wife"), "snapshot-clean title is listed");
  for (const hidden of ["fixture-smut-title", "fixture-seduced", "fixture-disguised", "fixture-nogenre", "lovers-beyond-the-mirror"]) {
    assert.equal(ids.includes(hidden), false, `${hidden} must be hidden`);
  }
  assert.equal(result.items[0].href, "https://lightnovelheaven.com/series/fixture-quest/");
  assert.equal(result.items[0].image, "https://lightnovelheaven.com/wp-content/uploads/2023/08/fixture-quest-193x278.jpg");
  assert.equal(result.hasMore, false);
  assert.ok(calls.every((call) => call.method === "GET"));
  assert.ok(calls.every((call) => call.headers.Referer.startsWith("https://lightnovelheaven.com/")));
  // fixture-quest and fixture-disguised each needed one live check; snapshot titles need none.
  assert.equal(calls.filter((call) => /\/series\//.test(call.url)).length, 2);
});

test("unknown titles get at most five live checks per call and the rest stay hidden", async () => {
  const cards = [];
  for (let index = 0; index < 8; index += 1) {
    cards.push(`<div class="row c-tabs-item__content"><h3 class="h4"><a href="https://lightnovelheaven.com/series/fixture-quest/">Q${index}</a></h3><div class="mg_genres"><div class="summary-content"><a>Fantasy</a></div></div></div>`);
  }
  const unique = cards.map((card, index) => card.replace("fixture-quest/", `unknown-${index}/`));
  const { module, calls } = await load([[/\?s=many/, () => response(`<html>${unique.join("")}</html>`)], [/\/series\/unknown-\d\/$/, "details.html"]]);
  const result = await module.searchResults("many");
  assert.equal(calls.filter((call) => /\/series\/unknown-/.test(call.url)).length, 5);
  assert.equal(result.items.length, 0, "details canonical is another series, so none verify");
});

test("adult-themed search words return nothing without any request", async () => {
  const { module, calls } = await load([]);
  for (const query of ["sex", "smut", "erotic", "adult", "harem", "mature", "ecchi", "yaoi", "R-19"]) {
    assert.deepEqual(await module.searchResults(query), { items: [], hasMore: false }, query);
  }
  assert.equal(calls.length, 0);
});

test("feeds span site pages, report hasMore and treat a 404 page as empty", async () => {
  const source = await readFile(new URL("modules/lightnovelheaven/index.js", root), "utf8");
  const snapshotSlugs = [...source.match(/CLEAN_SLUGS = new Set\(\[([\s\S]*?)\]\)/)[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]).slice(0, 12);
  assert.equal(snapshotSlugs.length, 12);
  const twelve = snapshotSlugs.map((slug, i) => `<div class="row c-tabs-item__content"><h3 class="h4"><a href="https://lightnovelheaven.com/series/${slug}/">T${i}</a></h3><div class="mg_genres"><div class="summary-content"><a>Fantasy</a></div></div></div>`).join("") + '<nav class="navigation-ajax"><a id="navigation-ajax" class="btn load-ajax">LOAD MORE</a></nav>';
  const { module, calls } = await load([
    [/\/page\/4\/\?/, () => response("not found", 404)],
    [/\/page\/3\/\?/, () => response(twelve)],
    [/\/page\/2\/\?/, () => response(twelve)],
    [/post_type=wp-manga&m_orderby=views$/, () => response(twelve)],
    [/m_orderby=latest$/, () => response("not found", 404)],
  ]);
  const first = await module.discoveryFeed("popular", 1);
  assert.equal(first.hasMore, true);
  assert.deepEqual(first.items.map((item) => item.id), snapshotSlugs, "duplicates across site pages are removed");
  assert.ok(calls[0].url.endsWith("?s=&post_type=wp-manga&m_orderby=views"));
  assert.ok(calls[1].url.includes("/page/2/?s=&post_type=wp-manga&m_orderby=views"));
  const second = await module.discoveryFeed("popular", 2);
  assert.equal(second.hasMore, false, "site page 4 does not exist");
  const latest = await module.discoveryFeed("latest", 9999);
  assert.deepEqual(latest, { items: [], hasMore: false });
});

test("details re-check the live title page and refuse blocked, unverifiable or mismatched titles", async () => {
  const { module } = await load(DETAIL_ROUTES);
  const details = await module.extractDetails("fixture-quest");
  assert.deepEqual(details, {
    id: "fixture-quest",
    href: "https://lightnovelheaven.com/series/fixture-quest/",
    title: "Fixture Quest",
    author: "Fixture Author",
    status: "OnGoing",
    image: "https://lightnovelheaven.com/wp-content/uploads/2023/08/fixture-quest-193x278.jpg",
    description: "A young swordsman sets out to find the lost fixture sword.\n\nAlong the way he learns what friendship means.",
    genres: ["Action", "Fantasy"],
  });
  for (const id of ["fixture-tagged", "fixture-disguised", "fixture-nogenre", "fixture-wrongcanon", "lovers-beyond-the-mirror"]) {
    await assert.rejects(() => module.extractDetails(id), /safety filter|does not match|HTTP|Unexpected/i, id);
  }
  await assert.rejects(() => module.extractDetails("../etc/passwd"), /Invalid/);
  await assert.rejects(() => module.extractDetails("https://evil.example/series/fixture-quest/"), /Invalid/);
});

test("snapshot-hidden titles are refused even when the live page looks clean", async () => {
  const clean = (await fixture("details.html")).replaceAll("fixture-quest", "lovers-beyond-the-mirror");
  const { module } = await load([[/\/series\/lovers-beyond-the-mirror\/$/, () => response(clean)]]);
  await assert.rejects(() => module.extractDetails("lovers-beyond-the-mirror"), /safety filter/);
  await assert.rejects(() => module.extractChapters("lovers-beyond-the-mirror"), /safety filter/);
  await assert.rejects(() => module.extractText("lovers-beyond-the-mirror/chapter-1"), /safety filter/);
});

test("chapters are owned by the selected series, ordered oldest first, with a POST to the series ajax endpoint", async () => {
  const { module, calls } = await load([[/\/ajax\/chapters\/$/, "chapters.html"], ...DETAIL_ROUTES]);
  const chapters = await module.extractChapters("fixture-quest");
  assert.deepEqual(chapters.map((chapter) => chapter.id), ["fixture-quest/chapter-1", "fixture-quest/chapter-2", "fixture-quest/chapter-2-5", "fixture-quest/side-story-1", "fixture-quest/chapter-3"]);
  assert.deepEqual(chapters.map((chapter) => chapter.number), [1, 2, 2.5, 4, 3]);
  assert.equal(chapters[0].href, "https://lightnovelheaven.com/series/fixture-quest/chapter-1/");
  assert.equal(chapters[0].releaseDate, "July 27, 2024");
  assert.equal(chapters.some((chapter) => /some-other-series|evil\.example/.test(chapter.id + chapter.href)), false);
  const post = calls.find((call) => /ajax\/chapters/.test(call.url));
  assert.equal(post.method, "POST");
  assert.equal(post.url, "https://lightnovelheaven.com/series/fixture-quest/ajax/chapters/");
  await assert.rejects(() => module.extractChapters("fixture-tagged"), /safety filter|Unexpected/);
});

test("chapter text strips ads, keeps paragraphs and is bound to the checked title", async () => {
  const { module, calls } = await load([
    [/\/series\/fixture-quest\/chapter-1\/$/, "chapter.html"],
    [/\/series\/fixture-quest\/chapter-2\/$/, "chapter-other-series.html"],
    [/\/series\/fixture-quest\/chapter-3\/$/, "chapter-explicit.html"],
    [/\/series\/fixture-quest\/chapter-4\/$/, "chapter-empty.html"],
    ...DETAIL_ROUTES,
  ]);
  const text = await module.extractText("fixture-quest/chapter-1");
  assert.equal(text.title, "Chapter 1");
  assert.match(text.content, /^Chapter 1: The First Fixture\n\nA snowflake slowly fell/);
  assert.match(text.content, /“Nothing here,” he said\./);
  assert.doesNotMatch(text.content, /Advertisement/);
  assert.ok(calls.some((call) => /\/series\/fixture-quest\/$/.test(call.url)), "the title page was re-checked first");
  await assert.rejects(() => module.extractText("fixture-quest/chapter-2"), /does not belong/);
  await assert.rejects(() => module.extractText("fixture-quest/chapter-4"), /empty/);
  await assert.rejects(() => module.extractText("fixture-tagged/chapter-1"), /safety filter|Unexpected/);
  for (const bad of ["chapter-1", "fixture-quest", "https://evil.example/series/fixture-quest/chapter-1/", "fixture-quest/../chapter-1", "fixture-quest/chapter 1"]) {
    await assert.rejects(() => module.extractText(bad), /Invalid|Unexpected/, bad);
  }
});

test("sexual chapter text is refused", async () => {
  const { module } = await load([[/\/chapter-3\/$/, "chapter-explicit.html"], ...DETAIL_ROUTES]);
  await assert.rejects(() => module.extractText("fixture-quest/chapter-3"), /safety filter/);
});

test("challenge pages and empty bodies are errors", async () => {
  const challenge = load([[/.*/, () => response("<html><head><title>Just a moment...</title></head><body>cf-chl-</body></html>")]]);
  await assert.rejects(async () => (await challenge).module.extractDetails("fixture-quest"), /verification/);
  const empty = load([[/.*/, () => response("")]]);
  await assert.rejects(async () => (await empty).module.extractDetails("fixture-quest"), /empty/);
});

test("home lists popular and latest rails", async () => {
  const card = '<div class="row c-tabs-item__content"><h3 class="h4"><a href="https://lightnovelheaven.com/series/supreme-crazy-wife/">Supreme Crazy Wife</a></h3><div class="mg_genres"><div class="summary-content"><a>Fantasy</a></div></div></div>';
  const { module } = await load([[/m_orderby=/, () => response(`<html>${card}</html>`)]]);
  const home = await module.discoveryHome();
  assert.deepEqual(home.sections.map((section) => section.id), ["popular", "latest"]);
  assert.equal(home.sections[0].items.length, 1);
});
