import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const fixture = async (name) => JSON.parse(await readFile(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const source = await readFile(new URL("./index.js", import.meta.url), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));
const title = "https://mangafire.to/title/fixture-fixture-alpha";

function load(answer) {
  const tasks = [];
  const context = vm.createContext({
    URL,
    setTimeout,
    clearTimeout,
    fetchv2: async () => { throw new Error("MangaFire must not make direct requests"); },
    pagev2: async (task) => {
      tasks.push(task);
      new vm.Script(task.actionScript);
      const value = await answer(task);
      return { finalURL: task.url, evaluatedData: JSON.stringify(value.error ? { ok: false, error: value.error } : { ok: true, value }) };
    },
  });
  context.globalThis = context;
  new vm.Script(source).runInContext(context);
  return { module: context.SynthetiqModule, tasks };
}

const answers = {
  async standard(task) {
    const { pathname } = new URL(task.url);
    if (pathname === "/browse") return fixture("search.json");
    if (pathname.includes("/chapter/")) return fixture("pages.json");
    if (task.actionScript.includes("readTitlePage")) return fixture("details.json");
    return fixture(task.actionScript.includes('"oldestFirst":true') ? "chapters-page-2.json" : "chapters-page-1.json");
  },
};

test("MangaFire reads rendered pages through pagev2 only", async () => {
  const expected = await fixture("expected.json");
  const { module, tasks } = load(answers.standard);
  assert.deepEqual(plain(await module.searchResults("fixture", 1)), expected.search);
  assert.deepEqual(plain(await module.extractDetails(title)), expected.details);
  assert.deepEqual(plain(await module.extractChapters(title)), expected.chapters);
  assert.deepEqual(plain(await module.extractImages(expected.chapters[0].id)), expected.images);
  for (const task of tasks) {
    assert.ok(task.timeoutMilliseconds <= 30_000);
    assert.equal(task.waitForSelector, "#synthetiq-mangafire-complete");
    assert.equal(task.captureResponseBodies, false);
    assert.ok(!task.url.includes("/api/"));
  }
  assert.doesNotMatch(source, /\bFunction\s*\(|\beval\s*\(|\bvrf\b|\/api\//);
});

test("MangaFire joins the two halves of a very long chapter list once each", async () => {
  const { module, tasks } = load(answers.standard);
  const chapters = await module.extractChapters(title);
  assert.deepEqual(Array.from(chapters, (chapter) => chapter.number), [12.5, 12, 11]);
  assert.equal(tasks.length, 2);
  assert.match(tasks[1].actionScript, /"known":\["\/title\/fixture-fixture-alpha\/chapter\/9k01abc"/);

  const partial = load(async () => fixture("chapters-page-1.json"));
  await assert.rejects(() => partial.module.extractChapters(title), /too long to load completely/);
});

test("MangaFire only dates chapters when the site names a day", async () => {
  const ages = ["7 min ago", "3 hr ago", "Yesterday", "6 days ago", "1 week ago", "2 months ago", "1 year ago", ""];
  const { module } = load(async () => ({
    complete: true,
    chapters: ages.map((age, index) => ({ path: `/title/fixture-fixture-alpha/chapter/c${index}`, label: `Ch. ${index}`, name: "", age })),
  }));
  const dates = Array.from(await module.extractChapters(title), (chapter) => chapter.releaseDate);
  assert.deepEqual(dates.map(Boolean), [true, true, true, true, false, false, false, false]);
  const days = (Date.now() - Date.parse(dates[3])) / 86_400_000;
  assert.ok(days >= 6 && days < 7.01);
});

test("MangaFire browse links use the site's own filters and keep adult ratings out", async () => {
  const { module, tasks } = load(answers.standard);
  await module.searchResults(`__niche__:${JSON.stringify({ text: "", tags: ["Horror", "School Life", "Shounen"], excludeTags: ["Romance"], status: "Completed" })}`, 2);
  await module.discoveryFeed("latest", 1);
  await module.searchResults("a & b", 1);
  const [niche, latest, search] = tasks.map((task) => Object.fromEntries(new URL(task.url).searchParams));
  assert.deepEqual(niche, {
    sort: "views_7d:desc", content_rating: "safe,suggestive", statuses: "finished", genres_in: "530",
    theme_ids: "268959", demographics: "268918", genres_ex: "7,268929,268930,268932,26", page: "2",
  });
  assert.equal(latest.sort, "chapter_updated_at:desc");
  assert.equal(search.keyword, "a & b");
  assert.equal(search.content_rating, "safe,suggestive");
  const tags = await module.extractTags();
  assert.equal(new Set(tags).size, tags.length);
  assert.ok(!tags.some((tag) => /adult|hentai|smut|ecchi|loli|shota/i.test(tag)));
});

test("MangaFire keeps library identifiers and refuses mismatched or excluded pages", async () => {
  const details = await fixture("details.json");
  const kept = load(async () => ({ ...details, path: "/title/fixture-renamed" }));
  assert.equal((await kept.module.extractDetails(title)).id, title);
  const bare = load(async () => ({ ...details, path: "/title/fixture" }));
  assert.equal((await bare.module.extractDetails("fixture")).id, title);

  const adult = load(async () => ({ ...details, badges: ["Erotica"] }));
  await assert.rejects(() => adult.module.extractDetails(title), /content policy/);

  const pages = await fixture("pages.json");
  const legacy = load(async () => pages);
  assert.equal((await legacy.module.extractImages(`${title}/chapter/4812345`)).length, 3, "old numeric chapter links stay readable");
  const wrong = load(async () => ({ ...pages, series: "/title/other-title" }));
  await assert.rejects(() => wrong.module.extractImages(`${title}/chapter/4812345`), /different title/);
  const gone = load(async () => ({ error: "MangaFire page error 404: Chapter not found" }));
  await assert.rejects(() => gone.module.extractImages(`${title}/chapter/4812345`), /Refresh this title/);
  const short = load(async () => ({ ...pages, total: 4 }));
  await assert.rejects(() => short.module.extractImages(`${title}/chapter/9k01abc`), /3 of 4 pages/);
  const host = load(async () => ({ ...pages, pages: [[1, "https://example.com/a.jpg"]], total: 1 }));
  await assert.rejects(() => host.module.extractImages(`${title}/chapter/9k01abc`), /unexpected image host/);
});

// Runs the in-page script against a minimal stand-in for the site's document.
async function runBrowseScript({ current, numbers, title: documentTitle = "MangaFire" }) {
  const { module, tasks } = load(answers.standard);
  await module.searchResults("fixture", 1);
  const node = (text, extra = {}) => ({ textContent: text, getAttribute: () => null, querySelector: () => null, ...extra });
  const buttons = numbers.map((number) => node(String(number)));
  const nav = { querySelector: () => node(String(current)), querySelectorAll: () => buttons };
  const link = node("", {
    getAttribute: () => "/title/fx-one",
    querySelector: (selector) => (selector === "img" ? { src: "https://s.mfcdn.nl/a@100.webp" } : node(" One ")),
  });
  let finished;
  const done = new Promise((resolve) => { finished = resolve; });
  const context = vm.createContext({
    setTimeout,
    clearTimeout,
    performance: { now: () => 26_000 },
    MutationObserver: class { observe() {} disconnect() {} },
    document: {
      title: documentTitle,
      body: { appendChild: finished },
      createElement: () => ({}),
      querySelector: (selector) => (selector.includes("pagination") ? nav : (selector.includes("aria-busy") ? {} : null)),
      querySelectorAll: () => [link],
    },
  });
  new vm.Script(tasks[0].actionScript).runInContext(context);
  await done;
  return JSON.parse(vm.runInContext(tasks[0].returnScript, context));
}

test("MangaFire finds the next page from page numbers, not the arrow", async () => {
  // Near the end the site hides its arrow while later pages still exist.
  const middle = await runBrowseScript({ current: 21, numbers: [19, 20, 21, 22, 23] });
  assert.deepEqual(middle, { ok: true, value: { items: [{ path: "/title/fx-one", title: "One", image: "https://s.mfcdn.nl/a@100.webp" }], hasMore: true } });
  assert.equal((await runBrowseScript({ current: 23, numbers: [19, 20, 21, 22, 23] })).value.hasMore, false);
});

test("MangaFire reports a browser check instead of continuing", async () => {
  const result = await runBrowseScript({ current: 1, numbers: [1], title: "Just a moment..." });
  assert.equal(result.ok, false);
  assert.match(result.error, /browser check/);
});
