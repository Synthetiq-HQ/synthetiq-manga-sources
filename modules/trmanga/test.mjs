import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const text = (name) => readFile(new URL(`modules/trmanga/fixtures/${name}`, root), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, body, text: async () => body };
}

async function load(handler) {
  const calls = [];
  const context = vm.createContext({
    URL, URLSearchParams, setTimeout: (fn) => fn(), clearTimeout, Date,
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(new URL(url).hostname, "trmanga.com");
      assert.equal(method, "GET");
      assert.equal(headers.Referer, "https://trmanga.com/");
      assert.equal(options.responseClass, "html");
      calls.push(url);
      return handler(url);
    },
  });
  context.globalThis = context;
  new vm.Script(await readFile(new URL("modules/trmanga/index.js", root), "utf8")).runInContext(context);
  return { module: context.SynthetiqModule, calls };
}

const fx = {
  search: await text("search.html"),
  last: await text("search-last.html"),
  empty: await text("search-empty.html"),
  details: await text("details.html"),
  adult: await text("details-adult.html"),
  locked: await text("details-locked.html"),
  chapter: await text("chapter.html"),
};

function site(extra = () => null) {
  return (url) => {
    const early = extra(url);
    if (early) return early;
    if (url.includes("/webtoon-listesi")) {
      assert.match(url, /yetiskin=0&haric=yetiskin,bl,gl,yaoi,yuri,shoujo-ai,shounen-ai,harem/);
      if (url.includes("q=nothing")) return response(fx.empty);
      return response(url.includes("page=2") ? fx.last : fx.search);
    }
    if (/\/webtoon\/endless-yearning\/1$/.test(url)) return response(fx.chapter);
    if (/\/webtoon\/endless-yearning$/.test(url)) return response(fx.details);
    if (/\/webtoon\/other-title$/.test(url)) return response(fx.adult);
    if (/\/webtoon\/locked-title\/[0-9]+$/.test(url)) return response(fx.chapter);
    if (/\/webtoon\/members-title\/[0-9]+$/.test(url)) return response('<html><body><h2>Üyelere Özel Seri</h2></body></html>');
    if (/\/webtoon\/members-title$/.test(url)) return response(fx.details.replace(/endless-yearning/g, "members-title"));
    if (/\/webtoon\/benimle-aya-uc(?:\/[0-9]+)?$/.test(url)) throw new Error("hidden titles must not be fetched");
    if (/\/webtoon\/locked-title$/.test(url)) return response(fx.locked.replace(/endless-yearning/g, "locked-title"));
    throw new Error(`Unexpected URL: ${url}`);
  };
}

test("TRManga lists clean titles only and hides 16+ badged cards", async () => {
  const { module, calls } = await load(site());
  const search = plain(await module.searchResults("sevgi", 1));
  assert.equal(search.items.length, 2);
  assert.ok(search.items.every((item) => item.id.startsWith("https://trmanga.com/webtoon/")));
  assert.equal(search.items.some((item) => /phantom-whispers|mysterious-village/.test(item.id)), false);
  assert.equal(search.hasMore, true);
  assert.match(calls[0], /webtoon-listesi\?q=sevgi&yetiskin=0&haric=/);
  assert.equal(plain(await module.searchResults("sevgi", 2)).hasMore, false);
  assert.deepEqual(plain(await module.searchResults("nothing", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("a", 1)), { items: [], hasMore: false });
  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["popular", "latest"]);
  assert.ok(calls.some((call) => call.includes("sort=views&yetiskin=0&haric=")));
  const adultCards = (fx.search.match(/badge-fill-error[^>]*>16\+/g) || []).length;
  assert.equal(adultCards, 1);
  // 4 cards: one 16+ badged (hidden), one licensed placeholder-cover card (hidden).
  assert.equal((fx.search.match(/<a href="\/webtoon\//g) || []).length, 4);
  assert.deepEqual(search.items.map((item) => item.id.split("/").pop()), ["i-became-the-male-leads-female-friend", "if-you-wish-to-have-me"]);
  // A licensed/removed title has the placeholder cover and is not listed.
  const placeholder = fx.search.replace(/<a href="\/webtoon\/mysterious-village"[\s\S]*$/, "")
    + '<a href="/webtoon/gone-title" class="group flex" title="Gone"><div><img src="/book.jpg" alt="Gone"><span data-cover-ov class="badge badge-fill-success">Devam Ediyor</span></div></a></div></body></html>';
  const gated = await load(site((url) => (url.includes("q=telif") ? response(placeholder) : null)));
  const gatedItems = plain(await gated.module.searchResults("telif", 1)).items;
  assert.equal(gatedItems.some((item) => /gone-title/.test(item.id)), false);
  assert.equal(gatedItems.length, 2);
});

test("TRManga details, chapters and images are gated and owned by the checked title", async () => {
  const { module } = await load(site());
  const details = plain(await module.extractDetails("https://trmanga.com/webtoon/endless-yearning"));
  assert.equal(details.title, "Endless Yearning");
  assert.deepEqual(details.genres, ["Dram", "Romantik", "Shoujo", "Okul", "Manga"]);
  assert.equal(details.image, "https://cdn.trmanga.com/webtoon/cover/69/69f4d62fc9b23_3079.jpeg");
  const chapters = plain(await module.extractChapters("https://trmanga.com/webtoon/endless-yearning"));
  assert.deepEqual(chapters.map((chapter) => chapter.number), [42, 41, 1]);
  assert.ok(chapters.every((chapter) => chapter.id.startsWith("https://trmanga.com/webtoon/endless-yearning/") && chapter.language === "tr"));
  const pages = plain(await module.extractImages("https://trmanga.com/webtoon/endless-yearning/1"));
  assert.equal(pages.length, 4);
  assert.ok(pages.every((page) => page.url.startsWith("https://cdn.trmanga.com/images/") && page.headers.Referer === "https://trmanga.com/"));
  // A chapter number that is not in the title's own list is refused.
  await assert.rejects(() => module.extractImages("https://trmanga.com/webtoon/endless-yearning/7"), /does not belong/);
  await assert.rejects(() => module.extractImages("https://evil.example/webtoon/endless-yearning/1"), /Invalid TRManga chapter/);
  await assert.rejects(() => module.extractDetails("https://evil.example/webtoon/endless-yearning"), /Invalid TRManga series/);
});

test("TRManga refuses 16+ titles, locked chapters, bot checks and empty pages", async () => {
  const { module } = await load(site());
  for (const handler of ["extractDetails", "extractChapters"]) {
    await assert.rejects(() => module[handler]("https://trmanga.com/webtoon/other-title"), /16\+/);
  }
  await assert.rejects(() => module.extractImages("https://trmanga.com/webtoon/other-title/1"), /16\+/);
  // The 16+ badge is not on every mature title: a mature genre alone also refuses it.
  const unbadged = await load(site((url) => (url.endsWith("/endless-yearning")
    ? response(fx.details.replace('href="/tur/dram" class="badge badge-soft', 'href="/tur/yetiskin" class="badge badge-soft'))
    : null)));
  for (const handler of ["extractDetails", "extractChapters"]) {
    await assert.rejects(() => unbadged.module[handler]("https://trmanga.com/webtoon/endless-yearning"), /16\+/);
  }
  await assert.rejects(() => unbadged.module.extractImages("https://trmanga.com/webtoon/endless-yearning/1"), /16\+/);
  const locked = plain(await module.extractChapters("https://trmanga.com/webtoon/locked-title"));
  assert.deepEqual(locked.map((chapter) => chapter.number), [42, 41]);

  const challenge = await load(site((url) => (url.includes("endless-yearning") ? response("<title>Just a moment...</title>", 200) : null)));
  await assert.rejects(() => challenge.module.extractDetails("https://trmanga.com/webtoon/endless-yearning"), /bot-check/);
  const empty = await load(site((url) => (url.includes("endless-yearning") ? response("   ") : null)));
  await assert.rejects(() => empty.module.extractDetails("https://trmanga.com/webtoon/endless-yearning"), /empty/);
  const unknown = await load(site((url) => (url.endsWith("/endless-yearning") ? response("<html><body>?</body></html>") : null)));
  await assert.rejects(() => unknown.module.extractChapters("https://trmanga.com/webtoon/endless-yearning"), /not recognised/);
  const noImages = await load(site((url) => (url.endsWith("/endless-yearning/1") ? response('<html><head><link rel="canonical" href="https://trmanga.com/webtoon/endless-yearning/1"></head></html>') : null)));
  await assert.rejects(() => noImages.module.extractImages("https://trmanga.com/webtoon/endless-yearning/1"), /no readable page images/);
  const foreign = await load(site((url) => (url.endsWith("/endless-yearning/1") ? response(fx.chapter.replace(/cdn\.trmanga\.com/g, "evil.example")) : null)));
  await assert.rejects(() => foreign.module.extractImages("https://trmanga.com/webtoon/endless-yearning/1"), /no readable page images/);
});

test("TRManga hides empty (0 views) series and members-only series, and refuses them cleanly", async () => {
  const empty = fx.search.replace("#eye\"></use></svg>81.1K", "#eye\"></use></svg>0");
  assert.notEqual(empty, fx.search);
  const { module } = await load(site((url) => (url.includes("q=bos") ? response(empty) : null)));
  const ids = plain(await module.searchResults("bos", 1)).items.map((item) => item.id.split("/").pop());
  assert.deepEqual(ids, ["i-became-the-male-leads-female-friend"]);
  // Snapshot-hidden slugs are never listed or fetched.
  const hiddenCard = fx.search.replace(/\/webtoon\/if-you-wish-to-have-me/g, "/webtoon/benimle-aya-uc");
  const listed = await load(site((url) => (url.includes("q=gizli") ? response(hiddenCard) : null)));
  assert.equal(plain(await listed.module.searchResults("gizli", 1)).items.some((item) => /benimle-aya-uc/.test(item.id)), false);
  for (const handler of ["extractDetails", "extractChapters"]) {
    await assert.rejects(() => listed.module[handler]("https://trmanga.com/webtoon/benimle-aya-uc"), /not readable/);
  }
  await assert.rejects(() => listed.module.extractImages("https://trmanga.com/webtoon/benimle-aya-uc/1"), /not readable/);
  // A members-only series that is not in the snapshot is detected on its chapter page.
  await assert.rejects(() => module.extractChapters("https://trmanga.com/webtoon/members-title"), /members-only/);
  const memberChapter = await load(site((url) => (url.endsWith("/endless-yearning/1")
    ? response(fx.chapter + "<h2>Üyelere Özel Seri</h2>") : null)));
  await assert.rejects(() => memberChapter.module.extractImages("https://trmanga.com/webtoon/endless-yearning/1"), /members-only/);
});
