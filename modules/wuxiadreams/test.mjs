import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const fixture = (name) => readFile(new URL(`modules/wuxiadreams/fixtures/${name}`, root), "utf8");
const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, body, text: async () => body });
const plain = (value) => JSON.parse(JSON.stringify(value));

async function load(routes) {
  const calls = [];
  const fetchv2 = async (url, headers, method) => {
    calls.push({ url, headers, method });
    assert.equal(new URL(url).protocol, "https:");
    assert.ok(["wuxiadreams.com"].includes(new URL(url).hostname), url);
    for (const [pattern, handler] of routes) {
      if (pattern.test(url)) return typeof handler === "function" ? handler(url) : response(await fixture(handler));
    }
    return response("not found", 404);
  };
  const context = vm.createContext({ URL, URLSearchParams, TextDecoder, TextEncoder, Date, JSON, setTimeout: (fn) => { fn(); return 0; }, clearTimeout() {}, fetchv2 });
  context.globalThis = context;
  new vm.Script(await readFile(new URL("modules/wuxiadreams/index.js", root), "utf8"), { filename: "modules/wuxiadreams/index.js" }).runInContext(context);
  const module = Object.fromEntries(Object.entries(context.SynthetiqModule).map(([name, fn]) => [name, async (...args) => plain(await fn(...args))]));
  return { module, calls };
}

const detailRoutes = [
  [/\/novel\/fixture-sky-sword\?page=2/, "details-page-2.html"],
  [/\/novel\/fixture-sky-sword\/chapter-1$/, "chapter.html"],
  [/\/novel\/fixture-sky-sword$/, "details.html"],
  [/\/novel\/fixture-mature-saga/, "details-adult.html"],
  [/\/novel\/fixture-harem-lord/, "details-harem.html"],
  [/\/novel\/fixture-unlisted-adult/, "details-words.html"],
  [/\/novel\/fixture-no-summary/, "details-no-summary.html"],
  [/\/novel\/fixture-no-tags/, "details-no-tags.html"],
];

test("manifest allows exactly the page and cover hosts", async () => {
  const manifest = JSON.parse(await readFile(new URL("modules/wuxiadreams/manifest.json", root), "utf8"));
  assert.deepEqual(manifest.allowedHosts, ["wuxiadreams.com", "www.wuxiadreams.com", "cdn.wuxiadreams.com"]);
  assert.equal(manifest.contentType, "text");
  assert.deepEqual(manifest.legacyIDs, []);
});

test("listing: unknown titles are live-checked, adult ones and unreadable ones are hidden", async () => {
  const { module, calls } = await load([[/\/novels\?sort=update$/, "home.html"], ...detailRoutes]);
  const result = await module.searchResults("__feed:latest");
  assert.deepEqual(result.items.map((item) => item.id), ["fixture-sky-sword"]);
  assert.equal(result.items[0].href, "https://wuxiadreams.com/novel/fixture-sky-sword");
  assert.equal(result.items[0].image, "https://cdn.wuxiadreams.com/covers/s1/cover.jpeg?v=1");
  assert.equal(result.items[0].chapterCount, 120);
  assert.equal(result.hasMore, true);
  // "The Lust Empress" is dropped by its title without any request.
  assert.equal(calls.some((call) => /fixture-lust-empress/.test(call.url)), false);
  // The mature-tagged, wording-flagged and summary-less titles were checked and hidden.
  assert.ok(calls.some((call) => /fixture-mature-saga/.test(call.url)));
});

test("listing: live checks are capped per call", async () => {
  const cards = Array.from({ length: 9 }, (_, i) => `<a href="/novel/fixture-extra-${i}"><img src="https://cdn.wuxiadreams.com/c/${i}.jpg"><h3>Extra ${i}</h3></a>`).join("");
  const page = `<html><body><h1>All Novels</h1>Showing 1 - 9 of 9 novels ${cards}</body></html>`;
  const detail = await fixture("details.html");
  const { module, calls } = await load([[/\/novels/, () => response(page)], [/\/novel\/fixture-extra-/, () => response(detail.replace("fixture-sky-sword", "fixture-extra"))]]);
  const result = await module.searchResults("__feed:latest");
  assert.equal(calls.filter((call) => /\/novel\/fixture-extra-/.test(call.url)).length, 5);
  assert.ok(result.items.length <= 5);
});

test("search: nonsense returns an empty list, adult wording returns nothing without a request", async () => {
  const { module, calls } = await load([[/q=zzzqqq/, "search-empty.html"], [/q=sky%20sword/, "search.html"], ...detailRoutes]);
  assert.deepEqual(await module.searchResults("zzzqqq"), { items: [], hasMore: false, page: 1 });
  const found = await module.searchResults("sky sword");
  assert.equal(found.items[0].title, "Sky Sword Chronicle");
  const before = calls.length;
  assert.deepEqual(await module.searchResults("sex"), { items: [], hasMore: false, page: 1 });
  assert.deepEqual(await module.searchResults("harem"), { items: [], hasMore: false, page: 1 });
  assert.equal(calls.length, before);
});

test("discovery home has latest and top sections; feeds paginate", async () => {
  const { module, calls } = await load([[/\/novels/, "search.html"], ...detailRoutes]);
  const home = await module.discoveryHome();
  assert.deepEqual(home.sections.map((section) => section.id), ["latest", "top"]);
  assert.ok(calls.some((call) => /sort=score/.test(call.url)));
  const feed = await module.discoveryFeed("top", 3);
  assert.ok(calls.some((call) => /sort=score&page=3/.test(call.url)));
  assert.equal(feed.page, 3);
});

test("details return the title and refuse mature, harem, wording-flagged and unreadable titles", async () => {
  const { module } = await load(detailRoutes);
  const details = await module.extractDetails("https://wuxiadreams.com/novel/fixture-sky-sword");
  assert.equal(details.id, "fixture-sky-sword");
  assert.equal(details.title, "Sky Sword Chronicle");
  assert.equal(details.author, "Fixture Author");
  assert.equal(details.chapterCount, 5);
  assert.deepEqual(details.genres, ["Xianxia", "Action", "Adventure", "Fantasy"]);
  assert.match(details.description, /Sky Sword Peak/);
  await assert.rejects(() => module.extractDetails("fixture-mature-saga"), /tagged "mature"/);
  await assert.rejects(() => module.extractDetails("fixture-harem-lord"), /tagged "harem"/);
  await assert.rejects(() => module.extractDetails("fixture-unlisted-adult"), /explicit word/);
  await assert.rejects(() => module.extractDetails("fixture-no-summary"), /no readable summary/);
  await assert.rejects(() => module.extractDetails("fixture-no-tags"), /no readable tag list/);
  await assert.rejects(() => module.extractDetails("https://example.com/novel/fixture-sky-sword"), /Invalid/);
  await assert.rejects(() => module.extractDetails("../etc/passwd"), /Invalid/);
});

test("chapters are read across list pages and owned by the requested novel", async () => {
  const { module } = await load(detailRoutes);
  const chapters = await module.extractChapters("fixture-sky-sword");
  assert.deepEqual(chapters.map((chapter) => chapter.number), [1, 2, 3, 4, 5]);
  assert.equal(chapters[0].id, "fixture-sky-sword-chapter-1");
  assert.equal(chapters[0].href, "https://wuxiadreams.com/novel/fixture-sky-sword/chapter-1");
  assert.equal(chapters[3].title, "Chapter 4 The Ridge");
  assert.ok(chapters.every((chapter) => chapter.id.startsWith("fixture-sky-sword-chapter-")));
  await assert.rejects(() => module.extractChapters("fixture-mature-saga"), /tagged "mature"/);
});

test("chapter lists beyond the page cap are derived only when the numbering leaves exactly room, else bisected", async () => {
  const entry = (slug, n) => `<a href="/novel/${slug}/chapter-${n}"><span>Chapter ${n}</span></a>`;
  const base = await fixture("details.html");
  // numbers[page] -> chapter numbers on that list page (15 pages, last one partial); `gapAt` skips one number.
  const build = (gapAt) => {
    const gaps = [].concat(gapAt);
    const all = [];
    for (let n = 1; all.length < 1432; n += 1) if (!gaps.includes(n)) all.push(n);
    return (page) => all.slice((page - 1) * 100, page * 100);
  };
  const run = async (gapAt) => {
    const numbersFor = build(gapAt);
    const pageFor = (page) => base
      .replace(/<a href="\/novel\/fixture-sky-sword\/chapter-[\s\S]*?<\/nav>/, `${numbersFor(page).map((n) => entry("fixture-sky-sword", n)).join("")}<nav>${Array.from({ length: 15 }, (_, i) => `<a href="?page=${i + 1}&#38;sort=asc">${i + 1}</a>`).join("")}</nav>`)
      .replace(/(Chapters<\/span>\s*<span[^>]*>)5</, "$11432<");
    const { module, calls } = await load([[/\/novel\/fixture-sky-sword(?:\?page=(\d+).*)?$/, (url) => response(pageFor(Number((url.match(/page=(\d+)/) || [0, 1])[1])))]]);
    return { chapters: await module.extractChapters("fixture-sky-sword"), calls };
  };
  const contiguous = await run(0);
  assert.equal(contiguous.chapters.length, 1432);
  assert.equal(contiguous.chapters[1431].number, 1432);
  assert.equal(contiguous.chapters[1300].title, "Chapter 1301");
  assert.equal(contiguous.calls.length, 9, "first eight pages and the last page");
  // A gap inside the pages that are read costs nothing extra.
  const early = await run(250);
  assert.equal(early.calls.length, 9);
  assert.equal(early.chapters.length, 1432);
  assert.equal(early.chapters.some((chapter) => chapter.number === 250), false);
  assert.equal(early.chapters[1431].number, 1433);
  // A gap in the unread middle is located by bisection and is not invented.
  const middle = await run(1000);
  assert.equal(middle.chapters.length, 1432);
  assert.equal(middle.chapters.some((chapter) => chapter.number === 1000), false);
  assert.ok(middle.calls.length > 9 && middle.calls.length <= 15, `bisected in ${middle.calls.length} requests`);
  assert.deepEqual(middle.chapters.map((chapter) => chapter.number).filter((n, i, all) => i && n - all[i - 1] !== 1), [1001]);
  // Gaps on every unread page: the budget runs out, every number in the unresolved spans is listed
  // (a few may not exist on the site) and every real chapter is present.
  const spread = await run([850, 950, 1050, 1150, 1250, 1350]);
  const real = build([850, 950, 1050, 1150, 1250, 1350]);
  const realNumbers = Array.from({ length: 15 }, (_, i) => real(i + 1)).flat();
  assert.ok(spread.calls.length <= 12);
  assert.ok(realNumbers.every((n) => spread.chapters.some((chapter) => chapter.number === n)));
  assert.ok(spread.chapters.length >= 1432 && spread.chapters.length <= 1432 + 6);
});

test("chapter text is returned only for a title that passes the gate and for its own chapter", async () => {
  const { module } = await load([...detailRoutes, [/\/novel\/fixture-mature-saga\/chapter-1$/, "chapter.html"], [/\/novel\/fixture-harem-lord\/chapter-1$/, "chapter.html"]]);
  const text = await module.extractText("fixture-sky-sword-chapter-1");
  assert.equal(text.title, "Chapter 1 Fixture Title 1");
  assert.match(text.content, /^The wind rose over the Sky Sword Peak/);
  assert.match(text.content, /"Master," he whispered, "I am coming\."/);
  assert.equal(text.content.includes("data-ad-slot"), false);
  const byURL = await module.extractText("https://wuxiadreams.com/novel/fixture-sky-sword/chapter-1");
  assert.equal(byURL.content, text.content);
  // A crafted reference to another title's chapter is refused by the gate of that title.
  await assert.rejects(() => module.extractText("fixture-mature-saga-chapter-1"), /tagged "mature"/);
  await assert.rejects(() => module.extractText("fixture-harem-lord-chapter-1"), /tagged "harem"/);
  await assert.rejects(() => module.extractText("fixture-unlisted-adult-chapter-1"), /explicit word/);
  await assert.rejects(() => module.extractText("not a chapter"), /Invalid/);
  await assert.rejects(() => module.extractText("https://example.com/novel/fixture-sky-sword/chapter-1"), /Invalid/);
});

test("a chapter number the site skips is reported clearly", async () => {
  const { module } = await load([[/\/novel\/fixture-sky-sword\/chapter-9$/, () => response("not found", 404)], ...detailRoutes]);
  await assert.rejects(() => module.extractText("fixture-sky-sword-chapter-9"), /does not exist on the site/);
});

test("chapter text refuses locked, foreign, empty and challenge pages", async () => {
  const run = async (name, pattern) => {
    const { module } = await load([[/\/novel\/fixture-sky-sword\/chapter-1$/, name], ...detailRoutes.filter(([p]) => !/chapter-1/.test(String(p)))]);
    await assert.rejects(() => module.extractText("fixture-sky-sword-chapter-1"), pattern);
  };
  await run("chapter-locked.html", /locked/);
  await run("chapter-foreign.html", /does not belong/);
  const challenge = load([[/\/novel\/fixture-sky-sword\/chapter-1$/, () => response("<html><head><title>Just a moment...</title></head><body>cf-chl-</body></html>", 200)], ...detailRoutes.filter(([p]) => !/chapter-1/.test(String(p)))]);
  await assert.rejects(async () => (await challenge).module.extractText("fixture-sky-sword-chapter-1"), /browser verification/);
  const empty = await load([[/\/novel\/fixture-sky-sword\/chapter-1$/, () => response("   ")], ...detailRoutes.filter(([p]) => !/chapter-1/.test(String(p)))]);
  await assert.rejects(() => empty.module.extractText("fixture-sky-sword-chapter-1"), /empty/);
});

test("shipped snapshot is populated, disjoint, and every hidden/clean slug is well formed", async () => {
  const source = await readFile(new URL("modules/wuxiadreams/index.js", root), "utf8");
  const snapshot = JSON.parse(source.match(/const SNAPSHOT = (\{[^\n]*\});/)[1]);
  const clean = snapshot.clean.split(" ").filter(Boolean);
  const hidden = snapshot.hidden.split(" ").filter(Boolean);
  const unreadable = snapshot.unreadable.split(" ").filter(Boolean);
  assert.ok(clean.length >= 200 && hidden.length >= 200 && unreadable.length >= 200, `snapshot populated (${clean.length} clean, ${hidden.length} hidden, ${unreadable.length} unreadable)`);
  assert.equal(clean.some((slug) => hidden.includes(slug) || unreadable.includes(slug)), false, "sets are disjoint");
  assert.equal(hidden.some((slug) => unreadable.includes(slug)), false, "sets are disjoint");
  assert.ok([...clean, ...hidden, ...unreadable].every((slug) => /^[a-z0-9][a-z0-9-]{0,199}$/.test(slug)));
  assert.ok(Buffer.byteLength(source) < 262144, "script fits maxScriptBytes");
  // A snapshot-hidden title is refused without any network request.
  const calls = [];
  const context = vm.createContext({ URL, URLSearchParams, TextDecoder, TextEncoder, Date, JSON, setTimeout: (fn) => { fn(); return 0; }, fetchv2: async (url) => { calls.push(url); return response(await fixture("details.html")); } });
  context.globalThis = context;
  new vm.Script(source).runInContext(context);
  await assert.rejects(() => context.SynthetiqModule.extractDetails(hidden[0]), /not available/);
  await assert.rejects(() => context.SynthetiqModule.extractText(`${hidden[0]}-chapter-1`), /not available/);
  assert.equal(calls.length, 0);
});
