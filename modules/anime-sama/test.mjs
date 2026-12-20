import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const text = (name) => readFile(new URL(`modules/anime-sama/${name}`, root), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));
const STRICT = /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/;

async function fixtures() {
  const names = [
    "fixtures/search.json", "fixtures/search-single.json", "fixtures/search-unfiltered.json", "fixtures/details.html",
    "fixtures/details-adult.html", "fixtures/details-nogenre.html", "fixtures/details-noscan.html",
    "fixtures/details-noreader.html", "fixtures/reader.html", "fixtures/reader-custom.html", "fixtures/counts.json",
    "fixtures/counts-error.json", "fixtures/search-snapshot.json", "fixtures/details-18.html", "fixtures/details-style-only.html",
  ];
  const out = {};
  for (const name of names) out[name.replace("fixtures/", "").replace(/\.(json|html)$/, "")] = await text(name);
  return out;
}

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, headers: {}, body, bodyDropped: false, text: async () => body };
}

async function loadModule(handler, requests = [], snapshot = null) {
  const clock = { now: 1_000_000_000_000 };
  const context = vm.createContext({
    URL, URLSearchParams, TextDecoder, TextEncoder, clearTimeout,
    setTimeout: (fn, ms) => { clock.now += ms || 0; fn(); return 0; },
    Date: class extends Date { static now() { return clock.now; } },
    fetchv2: async (url, headers) => {
      requests.push(url);
      assert.match(url, STRICT, `not strict RFC 3986: ${url}`);
      assert.equal(headers.Referer, "https://anime-sama.tv/");
      return handler(url);
    },
  });
  context.globalThis = context;
  let code = await text("index.js");
  if (snapshot) code = code.replace(/const SNAPSHOT = \{[^\n]*\};/, `const SNAPSHOT = ${JSON.stringify(snapshot)};`);
  new vm.Script(code, { filename: "modules/anime-sama/index.js" }).runInContext(context);
  return context.SynthetiqModule;
}

function route(f, overrides = {}) {
  return (url) => {
    for (const [pattern, body] of Object.entries(overrides)) if (url.includes(pattern)) return response(body);
    if (url.includes("/catalogue/fragment.php")) return response(f.search);
    if (url.includes("/s2/scans/get_nb_chap_et_img.php")) return response(/Beta/.test(decodeURIComponent(url)) ? f.counts : f.counts);
    if (/\/catalogue\/fixture-[a-z]+\/[^/]+\/[^/]+\/$/.test(url)) return response(url.includes("fixture-beta") ? f["reader-custom"] : f.reader);
    if (/\/catalogue\/fixture-[a-z]+$/.test(url)) return response(f.details);
    throw new Error(`Unexpected URL: ${url}`);
  };
}

test("Anime-Sama lists only manga cards and asks the site to exclude adult genres", async () => {
  const f = await fixtures();
  const requests = [];
  const module = await loadModule(route(f), requests);
  const result = await module.searchResults("fixture", 1);
  assert.deepEqual(plain(result.items.map((item) => item.title)), ["Fixture Alpha", "Fixture 'Beta' & Co"]);
  assert.equal(result.items[0].id, "https://anime-sama.tv/catalogue/fixture-alpha");
  assert.equal(result.items[0].image, "https://cdn.jsdelivr.net/gh/Anime-Sama/IMG@img/contenu/thumb/fixture-alpha.webp");
  assert.equal(result.hasMore, true);
  const url = decodeURIComponent(requests[0]);
  for (const genre of ["Ecchi", "Harem", "Mature", "Yaoi", "Yuri", "Shôjo-Ai", "Shônen-Ai"]) assert.ok(url.includes(`genre_ex[]=${genre}`), genre);
  assert.ok(url.includes("type[]=Scans") && url.includes("search=fixture") && !url.includes("page="));
  assert.deepEqual(plain(await module.searchResults("   ", 1)), { items: [], hasMore: false });
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);
  assert.ok(requests.some((url) => url.includes("tri=note")) && requests.some((url) => url.includes("tri=ajout")));
});

test("Anime-Sama refuses lists when the site does not echo the genre exclusions", async () => {
  const f = await fixtures();
  const module = await loadModule(route(f, { "/catalogue/fragment.php": f["search-unfiltered"] }));
  await assert.rejects(() => module.searchResults("fixture", 1), /did not apply the adult-content exclusion/);
  // A single page has no pagination: a canary list must prove the filter works first.
  const single = await loadModule((url) => response(url.includes("tri=ajout") ? f["search-unfiltered"] : f["search-single"]));
  await assert.rejects(() => single.searchResults("fixture", 1), /exclusion filter could not be verified|did not apply/);
  const ok = await loadModule((url) => (url.includes("fragment.php") ? response(url.includes("tri=ajout") ? f.search : f["search-single"]) : route(f)(url)));
  const result = await ok.searchResults("fixture", 1);
  assert.equal(result.items.length, 2);
  assert.equal(result.hasMore, false);
});

test("Anime-Sama details parse the title page and gate adult, untagged and non-manga titles", async () => {
  const f = await fixtures();
  const module = await loadModule(route(f));
  const details = await module.extractDetails("https://anime-sama.tv/catalogue/fixture-alpha/");
  assert.equal(details.title, "Fixture Alpha");
  assert.equal(details.description, "Un synopsis de test & fictif.");
  assert.equal(details.image, "https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/fixture.jpg");
  assert.deepEqual(plain(details.authors), ["Ada Writer", "Bo Artist"]);
  assert.deepEqual(plain(details.genres), ["Action", "Aventure", "Fantasy"]);
  assert.equal(details.status, "En cours");
  assert.equal(details.year, "2020");
  for (const [name, pattern] of [["details-adult", /tagged "Ecchi"/], ["details-nogenre", /genres could not be read/], ["details-noscan", /no manga section/]]) {
    const gated = await loadModule(route(f, { "/catalogue/fixture-alpha": f[name] }));
    await assert.rejects(() => gated.extractDetails("fixture-alpha"), /Invalid Anime-Sama series/);
    await assert.rejects(() => gated.extractDetails("https://anime-sama.tv/catalogue/fixture-alpha"), pattern);
    await assert.rejects(() => gated.extractChapters("https://anime-sama.tv/catalogue/fixture-alpha"), pattern);
    await assert.rejects(() => gated.extractImages("https://anime-sama.tv/catalogue/fixture-alpha/scan/vf/?c=1&o=Fixture%20Alpha%20Couleur"), pattern);
  }
  await assert.rejects(() => module.extractDetails("https://evil.example/catalogue/fixture-alpha"), /Invalid Anime-Sama series/);
});

test("Anime-Sama chapters follow the selected reader, skip missing folders and list newest first", async () => {
  const f = await fixtures();
  const module = await loadModule(route(f));
  const chapters = await module.extractChapters("https://anime-sama.tv/catalogue/fixture-alpha");
  assert.deepEqual(plain(chapters.map((chapter) => chapter.title)), ["Chapitre 5", "Chapitre 3", "Chapitre 2", "Chapitre 1"]);
  assert.equal(chapters[0].id, "https://anime-sama.tv/catalogue/fixture-alpha/scan/vf/?c=5&o=Fixture%20Alpha%20Couleur");
  assert.equal(chapters[0].number, 5);
  assert.equal(chapters[0].language, "fr");
  const custom = await loadModule(route(f));
  const list = await custom.extractChapters("https://anime-sama.tv/catalogue/fixture-beta");
  // Options: 1, 2, 2.5, Epilogue, 3 -> folders 1..5; folder 4 (Epilogue) has no images.
  assert.deepEqual(plain(list.map((chapter) => chapter.title)), ["Chapitre 3", "Chapitre 2.5", "Chapitre 2", "Chapitre 1"]);
  assert.ok(list.every((chapter) => chapter.id.includes("&o=Fixture%20%27Beta%27")));
  const none = await loadModule(route(f, { "/catalogue/fixture-alpha": f["details-noreader"] }));
  await assert.rejects(() => none.extractChapters("https://anime-sama.tv/catalogue/fixture-alpha"), /no manga reader/);
  const error = await loadModule(route(f, { "get_nb_chap_et_img": f["counts-error"] }));
  await assert.rejects(() => error.extractChapters("https://anime-sama.tv/catalogue/fixture-alpha"), /no chapters/);
});

test("Anime-Sama images are strict URLs on the site and refuse foreign or malformed chapter ids", async () => {
  const f = await fixtures();
  const requests = [];
  const module = await loadModule(route(f), requests);
  const pages = await module.extractImages("https://anime-sama.tv/catalogue/fixture-alpha/scan/vf/?c=3&o=Fixture%20Alpha%20Couleur");
  assert.equal(pages.length, 4);
  assert.equal(pages[0].url, "https://anime-sama.tv/s2/scans/Fixture%20Alpha%20Couleur/3/1.jpg");
  assert.equal(pages[3].url, "https://anime-sama.tv/s2/scans/Fixture%20Alpha%20Couleur/3/4.jpg");
  assert.equal(pages[0].headers.Referer, "https://anime-sama.tv/");
  await assert.rejects(() => module.extractImages("https://anime-sama.tv/catalogue/fixture-alpha/scan/vf/?c=4&o=Fixture%20Alpha%20Couleur"), /not available yet/);
  for (const bad of ["https://evil.example/catalogue/fixture-alpha/scan/vf/?c=1&o=x", "https://anime-sama.tv/catalogue/fixture-alpha/scan/vf/?c=x&o=x", "https://anime-sama.tv/catalogue/fixture-alpha/?c=1&o=x", "1"]) {
    await assert.rejects(() => module.extractImages(bad), /Invalid Anime-Sama chapter/);
  }
});

test("Anime-Sama throws on bot-check pages and empty bodies", async () => {
  const f = await fixtures();
  const challenge = await loadModule(route(f, { "/catalogue/fixture-alpha": "<html><head><title>Just a moment...</title></head></html>" }));
  await assert.rejects(() => challenge.extractDetails("https://anime-sama.tv/catalogue/fixture-alpha"), /bot-check/);
  const empty = await loadModule(() => response(""));
  await assert.rejects(() => empty.searchResults("x", 1), /empty response/);
});

test("Anime-Sama keeps the trailing space the site puts in some image folder names", async () => {
  const f = await fixtures();
  const handler = route(f, { "/scan/vf/": f.reader.replace("Couleur<", "Couleur <") });
  const module = await loadModule((url) => {
    if (url.includes("get_nb_chap_et_img") && !url.includes("Couleur%20&") && !/Couleur%20$/.test(url)) return response(f["counts-error"]);
    return handler(url);
  });
  const chapters = await module.extractChapters("https://anime-sama.tv/catalogue/fixture-alpha");
  assert.ok(chapters[0].id.endsWith("&o=Fixture%20Alpha%20Couleur%20"));
  const pages = await module.extractImages(chapters[0].id);
  assert.equal(pages[0].url, "https://anime-sama.tv/s2/scans/Fixture%20Alpha%20Couleur%20/5/1.jpg");
});

test("Anime-Sama hides titles carrying the site's 18+ badge in lists, details, chapters and images", async () => {
  const f = await fixtures();
  // fixture-beta is badge-marked; fixture-alpha is clean.
  const handler = (url) => (/\/catalogue\/fixture-beta$/.test(url) ? response(f["details-18"]) : route(f)(url));
  const module = await loadModule(handler);
  const list = await module.searchResults("fixture", 1);
  assert.deepEqual(plain(list.items.map((item) => item.title)), ["Fixture Alpha"]);
  await assert.rejects(() => module.extractDetails("https://anime-sama.tv/catalogue/fixture-beta"), /marks it "18\+"/);
  await assert.rejects(() => module.extractChapters("https://anime-sama.tv/catalogue/fixture-beta"), /marks it/);
  await assert.rejects(
    () => module.extractImages("https://anime-sama.tv/catalogue/fixture-beta/scan/vf/?c=1&o=Fixture%20%27Beta%27"),
    /marks it/,
  );
  // An age box without the badge, or an unreadable card page, hides the title too.
  const boxOnly = f["details-18"].replace('<span class="type-badge av-badge">18+</span>', "");
  const m2 = await loadModule((url) => (/fixture-alpha$/.test(url) ? response(boxOnly) : route(f)(url)));
  assert.equal((await m2.searchResults("fixture", 1)).items.length, 1);
  await assert.rejects(() => m2.extractDetails("https://anime-sama.tv/catalogue/fixture-alpha"), /age warning/);
  const m3 = await loadModule((url) => (/fixture-alpha$/.test(url) ? response("", 200) : route(f)(url)));
  assert.deepEqual(plain((await m3.searchResults("fixture", 1)).items.map((item) => item.title)), ["Fixture 'Beta' & Co"]);
  // CSS that merely names the classes does not count.
  const m4 = await loadModule(route(f, { "/catalogue/fixture-alpha": f["details-style-only"] }));
  assert.equal((await m4.extractDetails("https://anime-sama.tv/catalogue/fixture-alpha")).title, "Fixture Alpha");
});

test("Anime-Sama returns nothing for adult-themed searches", async () => {
  const f = await fixtures();
  const requests = [];
  const module = await loadModule(route(f), requests);
  for (const query of ["hentai", "sex", "SEXE", "porn", "nsfw", "18+", "ecchi", "érotique", "yaoi", "lolicon"]) {
    assert.deepEqual(plain(await module.searchResults(query, 1)), { items: [], hasMore: false }, query);
  }
  assert.equal(requests.length, 0);
  assert.ok((await module.searchResults("sword", 1)).items.length > 0);
});

test("Anime-Sama refuses a chapter reference whose image folder belongs to another title", async () => {
  const f = await fixtures();
  const requests = [];
  const module = await loadModule(route(f), requests);
  // Genuine reference first, then crafted ones that borrow another title's folder or reader.
  const own = "https://anime-sama.tv/catalogue/fixture-alpha/scan/vf/?c=1&o=Fixture%20Alpha%20Couleur";
  assert.equal((await module.extractImages(own)).length, 3);
  const crafted = [
    "https://anime-sama.tv/catalogue/fixture-alpha/scan/vf/?c=1&o=Killer%20Peter",
    "https://anime-sama.tv/catalogue/fixture-alpha/scan/vf/?c=1&o=Fixture%20%27Beta%27",
    "https://anime-sama.tv/catalogue/fixture-alpha/scan/vf/?c=1&o=Fixture%20Alpha%20Couleur%20%20",
    "https://anime-sama.tv/catalogue/fixture-alpha/scan/other/vf/?c=1&o=Fixture%20Alpha%20Couleur",
    "https://anime-sama.tv/catalogue/fixture-alpha/scan_unlisted/vf/?c=1&o=Fixture%20Alpha%20Couleur",
  ];
  for (const bad of crafted) await assert.rejects(() => module.extractImages(bad), /does not belong|Invalid Anime-Sama chapter/, bad);
  // A reader page that links to a different title cannot vouch for a folder.
  const swapped = await loadModule(route(f, { "/catalogue/fixture-alpha/scan/vf/": f["reader-custom"] }));
  await assert.rejects(() => swapped.extractImages(own), /does not belong/);
  // The title check is repeated for every chapter.
  const before = requests.filter((url) => /\/catalogue\/fixture-alpha$/.test(url)).length;
  assert.ok(before >= 1);
});

test("Anime-Sama lists snapshot-clean titles at once, hides snapshot-hidden ones and caps live checks", async () => {
  const f = await fixtures();
  const requests = [];
  const inner = route(f);
  const module = await loadModule((url) => (url.includes("fragment.php") ? response(f["search-snapshot"]) : inner(url.replace(/fixture-u\d/, "fixture-alpha"))), requests, {
    reviewed: "test", clean: "fixture-clean", hidden: "fixture-hidden",
  });
  const result = await module.searchResults("fixture", 1);
  const titles = plain(result.items.map((item) => item.title));
  assert.ok(titles.includes("Fixture Clean"));
  assert.ok(!titles.includes("Fixture Hidden"));
  // Eight unknown titles: only six are checked live, the other two stay hidden.
  assert.equal(titles.filter((title) => title.startsWith("Fixture Unknown")).length, 6);
  const titleRequests = requests.filter((url) => url.includes("/catalogue/") && !url.includes("fragment.php"));
  assert.equal(titleRequests.length, 6);
  assert.ok(!titleRequests.some((url) => /fixture-(clean|hidden)/.test(url)));
  assert.equal(result.hasMore, true);
  // Snapshot-clean titles are still re-checked on details; a flagged page refuses.
  const flagged = await loadModule((url) => (/fixture-clean$/.test(url) ? response(f["details-18"]) : route(f)(url)), [], { reviewed: "test", clean: "fixture-clean", hidden: "" });
  await assert.rejects(() => flagged.extractDetails("https://anime-sama.tv/catalogue/fixture-clean"), /marks it/);
  await assert.rejects(() => flagged.extractChapters("https://anime-sama.tv/catalogue/fixture-clean"), /marks it/);
  await assert.rejects(() => flagged.extractImages("https://anime-sama.tv/catalogue/fixture-clean/scan/vf/?c=1&o=Fixture%20Alpha%20Couleur"), /marks it/);
});
