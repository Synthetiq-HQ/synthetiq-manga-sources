import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const fixture = (name) => readFile(new URL(`modules/manga-scantrad/fixtures/${name}`, root), "utf8");
const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, body, text: async () => body });
const plain = (value) => JSON.parse(JSON.stringify(value));
const B = "https://manga-scantrad.com";

async function load(routes) {
  const calls = [];
  const fetchv2 = async (url, headers, method, body, options) => {
    calls.push({ url, headers, method, body, options });
    assert.ok(["manga-scantrad.com"].includes(new URL(url).hostname), `unexpected host ${url}`);
    for (const [pattern, handler] of routes) {
      if (pattern.test(url)) return typeof handler === "function" ? handler(url) : response(await fixture(handler));
    }
    throw new Error(`Unexpected URL: ${url}`);
  };
  const context = vm.createContext({ URL, URLSearchParams, TextDecoder, TextEncoder, Date, JSON, setTimeout: (fn) => { fn(); return 0; }, clearTimeout() {}, fetchv2 });
  context.globalThis = context;
  new vm.Script(await readFile(new URL("modules/manga-scantrad/index.js", root), "utf8"), { filename: "index.js" }).runInContext(context);
  const module = Object.fromEntries(Object.entries(context.SynthetiqModule).map(([name, fn]) => [name, async (...args) => plain(await fn(...args))]));
  return { module, calls };
}

const SERIES = [[/\/manga\/fixture-alpha\/$/, "details.html"]];

test("search keeps clean cards and hides adult-tagged and genre-less ones", async () => {
  const { module, calls } = await load([[/\?s=fixture&post_type=wp-manga$/, "search.html"]]);
  const result = await module.searchResults("fixture");
  assert.deepEqual(result.items.map((item) => item.id), [`${B}/manga/fixture-alpha/`, `${B}/manga/fixture-beta/`]);
  assert.equal(result.items[1].title, "Fixture Bêta");
  assert.equal(result.items[0].image, `${B}/wp-content/uploads/2026/06/fixture-alpha-193x278.jpg`);
  assert.equal(result.hasMore, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers.Referer, `${B}/`);
  assert.equal(calls[0].headers["User-Agent"], undefined);
});

test("search pages, empty results and blank queries", async () => {
  const { module, calls } = await load([
    [/\/page\/2\/\?s=fixture/, "search-last.html"],
    [/\/page\/3\/\?s=fixture/, () => response("nf", 404)],
    [/s=nothing/, "search-empty.html"],
  ]);
  const second = await module.searchResults("fixture", 2);
  assert.equal(second.items.length, 1);
  assert.equal(second.hasMore, false);
  assert.deepEqual(await module.searchResults("fixture", 3), { items: [], hasMore: false });
  assert.deepEqual(await module.searchResults("nothing"), { items: [], hasMore: false });
  assert.deepEqual(await module.searchResults("   "), { items: [], hasMore: false });
  assert.equal(calls.length, 3);
});

test("an unrecognised search page is an error", async () => {
  const { module } = await load([[/.*/, () => response("<html><body>maintenance</body></html>")]]);
  await assert.rejects(() => module.searchResults("fixture"), /not recognised/);
});

test("feeds use the search endpoint ordering and discovery has popular and latest", async () => {
  const { module, calls } = await load([[/m_orderby=/, "search.html"]]);
  const home = await module.discoveryHome();
  assert.deepEqual(home.sections.map((section) => section.id), ["popular", "latest"]);
  assert.equal(home.sections[0].items.length, 2);
  assert.ok(calls[0].url.endsWith("/?s=&post_type=wp-manga&m_orderby=views"));
  assert.ok(calls[1].url.endsWith("/?s=&post_type=wp-manga&m_orderby=latest"));
  const page2 = await module.discoveryFeed("latest", 2);
  assert.equal(page2.items.length, 2);
  assert.ok(calls[2].url.endsWith("/page/2/?s=&post_type=wp-manga&m_orderby=latest"));
});

test("details parse the title page and refuse blocked, genre-less and mismatched titles", async () => {
  const { module } = await load(SERIES);
  const details = await module.extractDetails("fixture-alpha");
  assert.deepEqual(details, {
    id: `${B}/manga/fixture-alpha/`,
    href: `${B}/manga/fixture-alpha/`,
    url: `${B}/manga/fixture-alpha/`,
    title: "Fixture Alpha",
    description: "Un héros inventé part en quête.\nDeuxième paragraphe.",
    image: `${B}/wp-content/uploads/2026/06/fixture-alpha-193x278.jpg`,
    authors: ["Fixture Writer"],
    author: "Fixture Writer",
    genres: ["Action", "Aventure", "Comédie"],
    status: "OnGoing",
  });
  for (const [file, pattern] of [["details-hentai.html", /tagged "Hentai"/], ["details-nogenre.html", /no readable genre/], ["details-wrong-canonical.html", /does not match/]]) {
    const { module: other } = await load([[/fixture-alpha\/$/, file]]);
    await assert.rejects(() => other.extractDetails("fixture-alpha"), pattern, file);
    await assert.rejects(() => other.extractChapters("fixture-alpha"), pattern, file);
  }
  for (const bad of ["../etc/passwd", "https://evil.example/manga/fixture-alpha/", "a b"]) {
    await assert.rejects(() => module.extractDetails(bad), /Invalid/, bad);
  }
});

test("chapters come from the ajax POST, are owned by the series and skip locked rows", async () => {
  const { module, calls } = await load([[/\/ajax\/chapters\/$/, "chapters.html"], ...SERIES]);
  const chapters = await module.extractChapters("fixture-alpha");
  assert.deepEqual(chapters.map((chapter) => chapter.id), [`${B}/manga/fixture-alpha/chapitre-3/`, `${B}/manga/fixture-alpha/chapitre-2-5/`, `${B}/manga/fixture-alpha/chapitre-1/`]);
  assert.deepEqual(chapters.map((chapter) => chapter.number), [3, 2.5, 1]);
  assert.deepEqual(chapters.map((chapter) => chapter.releaseDate), ["2026-06-25", "2026-06-20", null]);
  assert.equal(chapters.some((chapter) => /fixture-other/.test(chapter.id)), false);
  assert.equal(chapters.every((chapter) => chapter.language === "fr"), true);
  const post = calls.find((call) => /ajax\/chapters/.test(call.url));
  assert.equal(post.method, "POST");
  assert.equal(post.url, `${B}/manga/fixture-alpha/ajax/chapters/`);
  const empty = await load([[/\/ajax\/chapters\/$/, () => response("<ul></ul>")], ...SERIES]);
  await assert.rejects(() => empty.module.extractChapters("fixture-alpha"), /no chapters/);
});

test("images are read from data-mst-reader-src on allowed hosts and bound to the checked title", async () => {
  const { module, calls } = await load([
    [/\/chapitre-3\/$/, "chapter.html"],
    [/\/chapitre-4\/$/, "chapter-noimages.html"],
    [/\/chapitre-5\/$/, "chapter-other-series.html"],
    ...SERIES,
  ]);
  const pages = await module.extractImages(`${B}/manga/fixture-alpha/chapitre-3/`);
  assert.equal(pages.length, 3, "the third-party host image is dropped");
  assert.equal(pages[0].url, "https://stockage.manga-scantrad.com/manga_x/abc/1.webp?mst_rev=7fc6");
  assert.equal(pages[0].headers.Referer, `${B}/`);
  assert.ok(calls.some((call) => call.url === `${B}/manga/fixture-alpha/`), "the title page gate ran first");
  await assert.rejects(() => module.extractImages(`${B}/manga/fixture-alpha/chapitre-4/`), /no readable pages/);
  await assert.rejects(() => module.extractImages(`${B}/manga/fixture-alpha/chapitre-5/`), /does not belong/);
  for (const bad of [`${B}/manga/fixture-alpha/`, "chapitre-3", "https://evil.example/manga/fixture-alpha/chapitre-3/"]) {
    await assert.rejects(() => module.extractImages(bad), /Invalid/, bad);
  }
});

test("a blocked-genre title is refused for images even when the chapter page is clean", async () => {
  const { module } = await load([[/\/chapitre-3\/$/, "chapter.html"], [/fixture-alpha\/$/, "details-hentai.html"]]);
  await assert.rejects(() => module.extractImages(`${B}/manga/fixture-alpha/chapitre-3/`), /tagged "Hentai"/);
});

test("challenge pages and empty bodies are errors", async () => {
  const challenge = await load([[/.*/, () => response("<html><head><title>Just a moment...</title></head><body>cf-browser-verification</body></html>", 403)]]);
  await assert.rejects(() => challenge.module.searchResults("x"), /bot-check/);
  const empty = await load([[/.*/, () => response("   ")]]);
  await assert.rejects(() => empty.module.extractDetails("fixture-alpha"), /empty/);
});

test("adult-themed search words return nothing without any request", async () => {
  const { module, calls } = await load([]);
  for (const query of ["sex", "sexe", "hentai", "ecchi", "smut", "érotique", "adulte", "mature", "yaoi", "R-18", "porn", "harem", "nsfw", "18+"]) {
    assert.deepEqual(await module.searchResults(query), { items: [], hasMore: false }, query);
  }
  assert.equal(calls.length, 0);
});

test("accented adult genres and snapshot-hidden titles are refused", async () => {
  for (const genre of ["Shônen Ai", "Érotique", "Érotisme", "Shôjo Ai"]) {
    const details = (await fixture("details.html")).replace(">Aventure</a>", `>${genre}</a>`);
    const { module } = await load([[/fixture-alpha\/$/, () => response(details)]]);
    await assert.rejects(() => module.extractDetails("fixture-alpha"), /tagged/, genre);
    const search = (await fixture("search.html")).replace(">Fantaisie</a>", `>${genre}</a>`);
    const { module: s } = await load([[/s=fixture/, () => response(search)]]);
    assert.equal((await s.searchResults("fixture")).items.some((item) => /fixture-beta/.test(item.id)), false, genre);
  }
  const hidden = (await fixture("details.html")).replace(/fixture-alpha/g, "the-girls-of-the-wild-s");
  const { module } = await load([[/the-girls-of-the-wild-s\/$/, () => response(hidden)]]);
  await assert.rejects(() => module.extractDetails("the-girls-of-the-wild-s"), /content filter/);
  await assert.rejects(() => module.extractChapters("the-girls-of-the-wild-s"), /content filter/);
  const card = (await fixture("search.html")).replace(/fixture-beta/g, "the-girls-of-the-wild-s");
  const { module: s } = await load([[/s=fixture/, () => response(card)]]);
  assert.equal((await s.searchResults("fixture")).items.some((item) => /wild-s/.test(item.id)), false);
});
