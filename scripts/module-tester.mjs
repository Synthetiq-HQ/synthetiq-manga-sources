#!/usr/bin/env node
/**
 * App-shaped live probe (Node vm) — NOT a full iOS one-to-one harness.
 *
 * Exercises module script handlers the way the app's ModuleSourceReader path
 * roughly does:
 *   load → discoveryHome / searchResults → extractDetails → extractChapters →
 *   extractImages | extractText | extractResources
 *
 * Does NOT cover: module install/activate, WebKit pagev2 fidelity, library,
 * offline downloads, image policy, or UI. Prefer EngineTests on device for those.
 *
 * Usage:
 *   node scripts/module-tester.mjs                 # all modules in index.json (live)
 *   node scripts/module-tester.mjs comicfury      # one module
 *   node scripts/module-tester.mjs --fixtures      # fixture-only path (no network)
 *   node scripts/module-tester.mjs --limit 2
 *   node scripts/module-tester.mjs --report        # write reports/module-test-latest.{json,html}
 *   node scripts/module-tester.mjs --report --out reports/custom
 *   node scripts/module-tester.mjs comicfury --query "colony" --limit 3
 */
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flags = new Set();
const positionals = [];
let query = "a";
let queryProvided = false;
let itemLimit = 3;

// A few sources reject or ignore the generic "a" probe (HTTP validation
// errors or zero matches) which produced false health failures. Give them
// verified queries so health runs exercise the module itself.
const MODULE_DEFAULT_QUERIES = {
  dbmultiverse: "dragon ball",
  mangaworld: "one piece",
  juinjutsu: "fixture",
  yskcomics: "one piece",
  "mangadex-es": "berserk",
  librivox: "sherlock",
  inkora: "solo leveling",
  mangaberri: "kagurabachi",
  aniverse: "fixture",
  "scan-vf": "one",
  "tcb-scans": "one piece",
  "vortex-scans": "fixture",
  mangaverse: "fixture",
  openmanga: "one piece",
  webton: "fixture",
  lelmanga: "fixture",
  truyenqq: "fixture",
  toonary: "fixture",
  leercapitulo: "fixture",
  dreamscan: "fixture",
  "orion-scans": "fixture",
  "thunder-scans": "fixture",
  "magus-manga": "fixture",
  "anarchist-library": "kropotkin",
  wikisource: "pride and prejudice",
  pulpmags: "argosy",
  wikiquote: "fixture author",
  "baka-tsuki": "fixture saga",
  novelcool: "fixture",
  freeclassicaudiobooks: "huckleberry",
  classicshorts: "poe",
  "manga-scantrad": "fixture",
  trmanga: "love",
  "in-manga": "crimson",
  "madara-scans": "fixture",
  "lagoon-scans": "fixture",
  "lelscan-vf": "fixture",
  "sing-manga": "fixture",
  "tritinia-scans": "fixture",
  toongrab: "fixture",
};
let paginationPages = 1;
let includeTags = [];
let excludeTags = [];
let publicationStatus = "";
let expectedTitle = "";
let reportOutBase = path.join(root, "reports", "module-test-latest");

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === "--fixtures") {
    flags.add("--fixtures");
    continue;
  }
  if (arg === "--skip-discovery") {
    flags.add("--skip-discovery");
    continue;
  }
  if (arg === "--report") {
    flags.add("--report");
    continue;
  }
  if (arg === "--query") {
    query = args[i + 1] || "a";
    queryProvided = true;
    i += 1;
    continue;
  }
  if (arg === "--limit") {
    itemLimit = Math.max(1, Number(args[i + 1]) || 3);
    i += 1;
    continue;
  }
  if (arg === "--pages") {
    paginationPages = Math.max(1, Math.min(10, Number(args[i + 1]) || 1));
    i += 1;
    continue;
  }
  if (arg === "--include-tags") {
    includeTags = String(args[i + 1] || "").split(",").map((value) => value.trim()).filter(Boolean);
    i += 1;
    continue;
  }
  if (arg === "--exclude-tags") {
    excludeTags = String(args[i + 1] || "").split(",").map((value) => value.trim()).filter(Boolean);
    i += 1;
    continue;
  }
  if (arg === "--status") {
    publicationStatus = String(args[i + 1] || "").trim();
    i += 1;
    continue;
  }
  if (arg === "--expect-title") {
    expectedTitle = String(args[i + 1] || "").trim();
    i += 1;
    continue;
  }
  if (arg === "--out") {
    reportOutBase = path.resolve(root, args[i + 1] || reportOutBase);
    i += 1;
    continue;
  }
  if (arg.startsWith("--")) {
    flags.add(arg);
    continue;
  }
  positionals.push(arg);
}
const useFixtures = flags.has("--fixtures");
const skipDiscovery = flags.has("--skip-discovery");
const writeReport = flags.has("--report") || flags.has("--html") || flags.has("--json");

function parseJSON(text) {
  return JSON.parse(text);
}

async function loadIndex() {
  return parseJSON(await readFile(path.join(root, "index.json"), "utf8"));
}

async function loadFlagshipMatrix() {
  try {
    return parseJSON(await readFile(path.join(root, "certification", "flagship-matrix.json"), "utf8"));
  } catch {
    return null;
  }
}

// A module may require the app's real WKWebView pagev2 bridge (token signing,
// interactive challenges). The node harness cannot exercise those flows, so a
// live run reports them as "requires on-device" instead of a false FAIL.
function requiresOnDeviceBridge(entry) {
  if (!entry) return null;
  return entry.nodeLive === false && typeof entry.requiresIOSReason === "string"
    ? entry.requiresIOSReason
    : null;
}

async function loadModuleScript(slug) {
  return readFile(path.join(root, "modules", slug, "index.js"), "utf8");
}

async function loadManifest(slug) {
  try {
    return parseJSON(await readFile(path.join(root, "modules", slug, "manifest.json"), "utf8"));
  } catch {
    return null;
  }
}

function createCookieJar(host) {
  return { host: String(host || "").toLowerCase(), values: new Map() };
}

function updateCookieJar(response, requestURL, jar) {
  if (!jar || !requestURL || requestURL.hostname.toLowerCase() !== jar.host) return;
  const setCookies = typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : [];
  for (const setCookie of setCookies) {
    const pair = String(setCookie).split(";", 1)[0];
    const separator = pair.indexOf("=");
    if (separator <= 0) continue;
    const name = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1).trim();
    if (!name) continue;
    if (/max-age\s*=\s*0/i.test(setCookie)) jar.values.delete(name);
    else jar.values.set(name, value);
  }
}

async function networkResponse(url, headers = {}, method = "GET", body = null, options = {}) {
  const started = Date.now();
  const requestURL = new URL(url);
  const requestHeaders = new Headers(headers || {});
  if (options.implicitCookies !== false
      && options.cookieJar
      && requestURL.hostname.toLowerCase() === options.cookieJar.host
      && !requestHeaders.has("Cookie")) {
    const cookieHeader = [...options.cookieJar.values.entries()]
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
    if (cookieHeader) requestHeaders.set("Cookie", cookieHeader);
  }
  const response = await fetch(url, {
    method,
    headers: requestHeaders,
    body,
    redirect: options.followRedirects === false ? "manual" : "follow",
    signal: AbortSignal.timeout(Math.max(10_000, Number(options.timeoutMilliseconds) || 25_000)),
  });
  updateCookieJar(response, requestURL, options.cookieJar);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const limit = Number(options.maxBytesHint) || 16 * 1024 * 1024;
  const dropped = bytes.length > limit;
  const textBody = dropped ? "" : new TextDecoder().decode(bytes);
  return {
    status: response.status,
    ok: response.ok,
    headers: Object.fromEntries(response.headers.entries()),
    finalUrl: response.url,
    body: textBody,
    bodyDropped: dropped,
    dropReason: dropped ? "maxBytesHint" : null,
    bodyBytes: bytes.length,
    bodyMagicHex: Buffer.from(bytes.slice(0, 16)).toString("hex"),
    contentType: response.headers.get("content-type") || "",
    error: null,
    durationMs: Date.now() - started,
    text: async () => textBody,
    json: async () => JSON.parse(textBody),
  };
}

function isAllowedHost(host, allowedHosts) {
  const normalized = String(host || "").toLowerCase();
  return (allowedHosts || []).some((entry) => {
    const allowed = String(entry || "").toLowerCase();
    if (allowed.startsWith("*.")) {
      const suffix = allowed.slice(2);
      return normalized.endsWith(`.${suffix}`);
    }
    return normalized === allowed;
  });
}

function looksLikeImage(response) {
  const contentType = String(response.contentType || "").toLowerCase();
  if (contentType.startsWith("image/")) return true;

  const magic = String(response.bodyMagicHex || "");
  if (magic.slice(8, 16) === "66747970") return true; // ISO BMFF (AVIF/HEIF)
  return [
    "89504e470d0a1a0a", // PNG
    "ffd8ff", // JPEG
    "47494638", // GIF
    "52494646", // RIFF/WebP (the WebP marker follows at byte 8)
  ].some((prefix) => magic.startsWith(prefix));
}

function looksLikeAudio(response) {
  const contentType = String(response.contentType || "").toLowerCase();
  if (contentType.startsWith("audio/")) return true;
  const magic = String(response.bodyMagicHex || "").toLowerCase();
  return [
    "494433", // ID3-tagged MP3
    "fffb", "fff3", "fff2", "ffe3", // MPEG audio frame sync
    "4f676753", // OggS
  ].some((prefix) => magic.startsWith(prefix));
}

function fixtureResponse(body, status = 200, finalUrl = "https://fixture.invalid/") {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {},
    finalUrl,
    body,
    bodyDropped: false,
    dropReason: null,
    bodyBytes: Buffer.byteLength(body),
    contentType: "text/html",
    error: null,
    durationMs: 0,
    text: async () => body,
    json: async () => JSON.parse(body),
  };
}

async function createRuntime(slug, mode) {
  const source = await loadModuleScript(slug);
  const calls = [];
  const lifecycle = [];

  let bridges;
  if (mode === "fixtures") {
    const home =
      (await readFile(path.join(root, "modules", slug, "fixtures", "home.html"), "utf8").catch(() => null))
      || (await readFile(path.join(root, "modules", slug, "fixtures", "search.html"), "utf8").catch(() => null))
      || (await readFile(path.join(root, "modules", slug, "fixtures", "home.json"), "utf8").catch(() => null))
      || (await readFile(path.join(root, "modules", slug, "fixtures", "search.json"), "utf8").catch(() => null));
    const chapter =
      (await readFile(path.join(root, "modules", slug, "fixtures", "chapter.html"), "utf8").catch(() => null))
      || (await readFile(path.join(root, "modules", slug, "fixtures", "images.html"), "utf8").catch(() => null))
      || (await readFile(path.join(root, "modules", slug, "fixtures", "images.json"), "utf8").catch(() => null))
      || (await readFile(path.join(root, "modules", slug, "fixtures", "pages.json"), "utf8").catch(() => null))
      || (await readFile(path.join(root, "modules", slug, "fixtures", "chapter.json"), "utf8").catch(() => null))
      || (await readFile(path.join(root, "modules", slug, "fixtures", "chapter-1.html"), "utf8").catch(() => null));
    const chapterList =
      (await readFile(path.join(root, "modules", slug, "fixtures", "chapters.html"), "utf8").catch(() => null))
      || (await readFile(path.join(root, "modules", slug, "fixtures", "chapters.json"), "utf8").catch(() => null));
    const details =
      (await readFile(path.join(root, "modules", slug, "fixtures", "details.html"), "utf8").catch(() => null))
      || (await readFile(path.join(root, "modules", slug, "fixtures", "details.json"), "utf8").catch(() => null));
    const sourceInfo = await readFile(path.join(root, "modules", slug, "fixtures", "chapters.json"), "utf8").catch(() => null);
    const sourcePages = await readFile(path.join(root, "modules", slug, "fixtures", "pages.json"), "utf8").catch(() => null);
    const search =
      (await readFile(path.join(root, "modules", slug, "fixtures", "search.html"), "utf8").catch(() => null))
      || (await readFile(path.join(root, "modules", slug, "fixtures", "search.json"), "utf8").catch(() => null));
    const fixture = (name) => readFile(path.join(root, "modules", slug, "fixtures", name), "utf8").catch(() => null);
    const special = {
      metadataOpen: await fixture("metadata-open.json"),
      metadataClosed: await fixture("metadata-closed.json"),
      text: await fixture("text.txt"),
      detailsExcluded: await fixture("details-excluded.json"),
      chaptersPage1: await fixture("chapters-page-1.json"),
      chaptersPage2: await fixture("chapters-page-2.json"),
      chaptersPage2Html: await fixture("chapters-page-2.html"),
      novelfireChaptersPage2: await fixture("chapters-page-2.html"),
      novelfireSearchPage2: await fixture("search-page-2.html"),
      imagesJSON: await fixture("images.json"),
      chapterJSON: await fixture("chapter.json"),
      discoveryJSON: await fixture("discovery.json"),
      mangabuddyLatest: await fixture("latest.html"),
      mangabuddyRanking: await fixture("ranking.html"),
      asuraSearchPage2: await fixture("search-page-2.json"),
      asuraLockedChapter: await fixture("locked-chapter.json"),
      asuraChapter3: await fixture("chapter-3.json"),
      mgekoChapters: await fixture("chapters.html"),
    };

    bridges = {
      fetchv2: async (url, headers, method, body, options) => {
        calls.push({ kind: "fetchv2", url: String(url) });
        const u = String(url);
        if (slug === "classicshorts") {
          // Classic Short Stories: five static title-index pages plus one static page per story.
          const group = u.match(/\/abc\/([a-z]-[a-z])\.html$/);
          if (group) return fixtureResponse(await fixture(`group-${group[1]}.html`), 200, u);
          if (/\/stories\/lotry\.html$/.test(u)) return fixtureResponse(await fixture("story-stub.html"), 200, u);
          if (/\/stories\/raunchy\.html$/.test(u)) return fixtureResponse(await fixture("story-explicit.html"), 200, u);
          if (/\/stories\/vrtclfld\.html$/.test(u)) return fixtureResponse(await fixture("story-hardwrap.html"), 200, u);
          return fixtureResponse(await fixture("story.html"), 200, u);
        }
        if (slug === "livius") {
          // Livius.org: search/home/feeds come from the shipped index; every article page is server-rendered HTML.
          return fixtureResponse(await fixture("article.html"), 200, u);
        }
        if (slug === "scp-wiki") {
          // SCP Foundation: Crom GraphQL (POST) for lists/search, wiki HTML for pages.
          const scp = async (name) => fixtureResponse(await fixture(name), 200, u);
          if (u === "https://api.crom.avn.sh/graphql") {
            const payload = JSON.parse(body);
            if (payload.query.includes("searchPages")) return scp(/zzz/.test(payload.variables.q) ? "search-empty.json" : "search.json");
            if (payload.query.includes("page(url:")) return scp("page.json");
            if (payload.variables.tag) return scp(payload.variables.after ? "series-page-2.json" : "series-page-1.json");
            return scp(payload.variables.after ? "feed-page-2.json" : "feed.json");
          }
          return scp("chapter.html");
        }
        if (slug === "presidency-project") {
          // The American Presidency Project: one HTML listing endpoint, one HTML page per document.
          if (/\/advanced-search\?/.test(u)) return fixtureResponse(await fixture(/field-keywords=zzz/.test(u) ? "listing-empty.html" : "listing.html"), 200, u);
          return fixtureResponse(await fixture("document.html"), 200, u);
        }
        if (slug === "wanderers-library") {
          // The Wanderers' Library: Crom GraphQL (POST) for lists/search, wiki HTML for pages.
          const wl = async (name) => fixtureResponse(await fixture(name), 200, u);
          if (u === "https://api.crom.avn.sh/graphql") {
            const payload = JSON.parse(body);
            if (payload.query.includes("searchPages")) return wl(/zzz/.test(payload.variables.q) ? "search-empty.json" : "search.json");
            if (payload.query.includes("page(url:")) return wl("page.json");
            if (payload.variables.popular) return wl("home.json");
            return wl(payload.variables.after ? "feed-page-2.json" : "feed.json");
          }
          return wl("chapter.html");
        }
        if (slug === "novelcool") {
          // NovelCool is server-rendered HTML: listings, one details page that also
          // carries the chapter list, and a chapter page that links back to its novel.
          if (/\/chapter\//.test(u) && chapter) return fixtureResponse(chapter, 200, u);
          if (/\/novel\//.test(u) && details) return fixtureResponse(details, 200, u);
          if (/\/category\//.test(u) && (await fixture("category.html"))) return fixtureResponse(await fixture("category.html"), 200, u);
          if (/\/category\/popular\.html/.test(u) && (await fixture("popular.html"))) return fixtureResponse(await fixture("popular.html"), 200, u);
          if (search) return fixtureResponse(search, 200, u);
        }
        if (slug === "freeclassicaudiobooks") {
          // Free Classic AudioBooks: the catalogue is three static list pages;
          // every title page is a plain HTML listing of mp3 files.
          if (/\/page2\.htm$/.test(u)) return fixtureResponse(await fixture("page2.html"), 200, u);
          if (/\/page3\.htm$/.test(u)) return fixtureResponse(await fixture("page3.html"), 200, u);
          if (/^https:\/\/www\.freeclassicaudiobooks\.com\/?$/.test(u)) return fixtureResponse(await fixture("home.html"), 200, u);
          if (/\/audiobooks\/Adult\//.test(u)) return fixtureResponse(await fixture("details-adult.html"), 200, u);
          if (/\/audiobooks\/Huck\/mp3\/?$/.test(u)) return fixtureResponse(await fixture("details.html"), 200, u.replace(/\/?$/, "/"));
        }
        if (slug === "wikibooks") {
          // Wikibooks is a MediaWiki Action API source: every call is
          // api.php?action=..., routed to a JSON fixture by its parameters.
          const q = Object.fromEntries(new URL(u).searchParams);
          const wb = async (name) => fixtureResponse(await fixture(name), 200, u);
          if (q.list === "search") return wb("search.json");
          if (q.list === "categorymembers") return wb(q.cmcontinue ? "members-page-2.json" : "members.json");
          if (q.list === "allpages") return wb("allpages.json");
          if (q.generator === "allpages") return wb("redirects.json");
          if (q.action === "parse") return wb(q.page === "Fixture Python" ? "root.json" : "chapter.json");
          if (q.titles && String(q.titles).includes("/")) {
            return fixtureResponse(JSON.stringify({ query: { pages: [{ pageid: 201, ns: 0, title: q.titles, categories: [{ ns: 14, title: "Category:Books by completion status/all books" }] }] } }), 200, u);
          }
          if (q.titles === "Fixture Python") return wb(String(q.prop).includes("extracts") ? "verdicts-details.json" : "verdicts.json");
          if (q.titles) return wb("verdicts.json");
        }
        if (slug === "unglueit") {
          // Unglue.it OPDS: every catalogue/work request returns the shared feed
          // fixture; /download_ebook/<id>/ answers with the fixture redirect.
          const feedXml = await fixture("feed.xml");
          const redirects = JSON.parse((await fixture("redirects.json")) || "{}");
          if (/^https:\/\/(?:archive\.org|github\.com)\//.test(u)) {
            return { ...fixtureResponse("", 302, u), ok: false, headers: { location: "https://ia800000.us.archive.org/fixture.pdf" } };
          }
          const download = u.match(/\/download_ebook\/(\d+)\//);
          if (download) {
            const location = redirects[download[1]];
            if (!location) return fixtureResponse("", 404, u);
            return { ...fixtureResponse("", 302, u), ok: false, headers: { location } };
          }
          if (feedXml && /\/api\/opds\//.test(u)) return fixtureResponse(feedXml, 200, u);
        }
        if (slug === "dynasty-scans") {
          // Dynasty Reader: search is server-rendered HTML; everything else is
          // the site's own .json endpoints.
          const latestJSON = await fixture("latest.json");
          const oneShotJSON = await fixture("oneshot.json");
          if (/\/search\?/.test(u) && search) return fixtureResponse(search, 200, u);
          if (/\/chapters\/added\.json/.test(u) && latestJSON) return fixtureResponse(latestJSON, 200, u);
          if (/\/chapters\/fixture_oneshot\.json/.test(u) && oneShotJSON) return fixtureResponse(oneShotJSON, 200, u);
          if (/\/chapters\/[^/]+\.json/.test(u) && chapter) return fixtureResponse(chapter, 200, u);
          if (/\/series\/[^/]+\.json/.test(u) && details) return fixtureResponse(details, 200, u);
        }
        if (slug === "yskcomics") {
          const homeFixture = await fixture("home.html");
          const imagesFixture = await fixture("images.json");
          const chaptersFixture = await fixture("chapters.json");
          if (u.includes("/search-comics-home") && search) return fixtureResponse(search);
          if (u.includes("/chapters/") && u.includes("/images") && imagesFixture) return fixtureResponse(imagesFixture);
          if (u.includes("/comics/") && u.includes("/chapters") && chaptersFixture) return fixtureResponse(chaptersFixture);
          if (u.includes("pages_by_index") && pages) return fixtureResponse(pages);
          if (u.includes("ysk-comics.com/en") && homeFixture) return fixtureResponse(homeFixture);
          if (details) return fixtureResponse(details);
        }
        if (slug === "demonicscans") {
          // Demonic Scans: the content-gate blocklist reads the genre form
          // (advanced.php) and each blocked genre's filter list (genre%5B%5D=<id>)
          // before the feeds, search, chapter pages and title page.
          if (/[?&]genre(?:%5B|\[)(?:%5D|\])=19&/i.test(u) && /[?&]list=1&/i.test(u)) return fixtureResponse(await fixture("genre-filter-ecchi.html"));
          if (/[?&]genre(?:%5B|\[)(?:%5D|\])=/i.test(u)) return fixtureResponse(await fixture("genre-filter-empty.html"));
          if (/\/advanced\.php\?list=/i.test(u)) return fixtureResponse(await fixture("popular.html"));
          if (/\/advanced\.php/i.test(u)) return fixtureResponse(await fixture("genre-form.html"));
          if (/\/lastupdates\.php/i.test(u)) return fixtureResponse(await fixture("latest.html"));
        }
        if (slug === "atsu") {
          if (/\/api\/read\/chapter/i.test(u) && sourcePages) return fixtureResponse(sourcePages);
          if (/\/api\/manga\/info/i.test(u) && sourceInfo) return fixtureResponse(sourceInfo);
          if (/\/collections\/manga\/documents\/search/i.test(u) && home) return fixtureResponse(home);
          if (/\/manga\//i.test(u) && details) return fixtureResponse(details);
          if (home) return fixtureResponse(home);
        }
        if (slug === "pulpmags") {
          // Pulp Magazines Project: details/resources re-fetch the series page.
          if (/\/content\/view\/issues\//i.test(u) && details) return fixtureResponse(details, 200, u);
        }
        if (slug === "internet-archive-magazines") {
          // Collection-scoped Internet Archive search + metadata API.
          if (/\/metadata\//i.test(u) && special.metadataOpen) return fixtureResponse(special.metadataOpen);
          if (/\/advancedsearch\.php/i.test(u) && search) return fixtureResponse(search);
        }
        if (slug === "internet-archive") {
          if (/\/metadata\/open-fixture/i.test(u) && special.metadataOpen) return fixtureResponse(special.metadataOpen);
          if (/\/metadata\/(?:closed|rights)-fixture/i.test(u) && special.metadataClosed) return fixtureResponse(special.metadataClosed);
          if (/\/download\/open-fixture\//i.test(u) && special.text) return fixtureResponse(special.text);
          if (home) return fixtureResponse(home);
        }
        if (slug === "wuxiaworld") {
          // Wuxiaworld: lite browse/search/TOC pages plus www novel and chapter pages (embedded page state).
          // The fixtures describe "fixture-chronicle"; rewrite it to whichever title the module asks for.
          const wuxiaSlug = (u.match(/wuxiaworld\.com\/novel\/([a-z0-9-]+)/) || [])[1] || "fixture-chronicle";
          const wuxia = (body) => fixtureResponse(String(body).replaceAll("fixture-chronicle", wuxiaSlug));
          if (/lite\.wuxiaworld\.com\/novels\?q=/.test(u) && search) return fixtureResponse(search);
          if (/lite\.wuxiaworld\.com\/novels/.test(u) && home) return fixtureResponse(home);
          if (/lite\.wuxiaworld\.com\/novel\//.test(u) && chapterList) return wuxia(chapterList);
          const wuxiaChapter = u.match(/www\.wuxiaworld\.com\/novel\/[a-z0-9-]+\/([a-z0-9-]+)$/);
          if (wuxiaChapter) {
            const number = Number((wuxiaChapter[1].match(/-(\d+)$/) || [])[1] || 0);
            const page = number <= 2 ? chapter : await fixture("chapter-locked.html");
            return wuxia(String(page).replaceAll("FIXTURE-CHAPTER", wuxiaChapter[1]));
          }
          if (/www\.wuxiaworld\.com\/novel\//.test(u) && details) return wuxia(details);
        }
if (slug === "novelfire") {
          if (/\/search\?keyword=.*(?:&|%26)page=2/.test(u) && special.novelfireSearchPage2) return fixtureResponse(special.novelfireSearchPage2);
          if (/\/search\?keyword=/.test(u) && search) return fixtureResponse(search);
          if (/\/book\/[^/]+\/chapters\?page=2/.test(u) && special.novelfireChaptersPage2) return fixtureResponse(special.novelfireChaptersPage2);
          if (/\/book\/[^/]+\/chapters/.test(u) && chapterList) return fixtureResponse(chapterList);
          if (/\/book\/[^/]+\/chapter-\d+/.test(u) && chapter) return fixtureResponse(chapter);
          if (/\/book\//.test(u) && details) return fixtureResponse(details);
          if (home) return fixtureResponse(home);
        }
        if (slug === "manga-scantrad") {
          // Manga Scantrad (Madara, French): search/feeds share one card template; the full
          // chapter list is the series ajax POST; chapter pages expose data-mst-reader-src images.
          // Series fixtures describe "fixture-alpha"; re-serve them for whichever title is asked for.
          const series = u.match(/\/manga\/([a-z0-9%-]+)\//)?.[1] || "fixture-alpha";
          const forSeries = (body) => fixtureResponse(String(body).replaceAll("fixture-alpha", series));
          if (/\/ajax\/chapters\/$/.test(u) && chapterList) return forSeries(chapterList);
          if (/[?&]s=/.test(u) && search) return fixtureResponse(search);
          if (/\/manga\/[^/]+\/[^/]+\/$/.test(u) && chapter) return forSeries(chapter);
          if (/\/manga\/[^/]+\/$/.test(u) && details) return forSeries(details);
        }
        if (slug === "lightnovelheaven") {
          // LightNovelHeaven: Madara search cards carry genres; title pages, the series ajax chapter list
          // and chapter pages are re-served per requested series so snapshot-clean titles resolve too.
          const series = u.match(/\/series\/([a-z0-9%-]+)\//)?.[1] || "fixture-quest";
          const forSeries = (body) => body && body.replaceAll("fixture-quest", series);
          if (/\/ajax\/chapters\/$/.test(u) && chapterList) return fixtureResponse(forSeries(chapterList));
          if (/\/series\/[a-z0-9%-]+\/(?:chapter|side-story)-[a-z0-9-]+\/$/.test(u) && chapter) return fixtureResponse(forSeries(chapter));
          if (/\/series\/[a-z0-9%-]+\/$/.test(u) && details) return fixtureResponse(forSeries(details));
          if (/[?&]s=/.test(u) && search) return fixtureResponse(search);
        }
        if (slug === "wuxiadreams") {
          if (/\/novels(?:\?|$)/.test(u) && search) return fixtureResponse(search);
          if (/\/novel\/[^/?]+\/chapter-\d+/.test(u) && chapter) return fixtureResponse(chapter);
          if (/\/novel\/[^/?]+\?page=2/.test(u)) return fixtureResponse(await fixture("details-page-2.html"));
          if (/\/novel\/[^/?]+$/.test(u) && details) return fixtureResponse(details);
        }
        if (slug === "readnovelfull") {
          // ReadNovelFull: listings carry no genres, so every title page is read for the adult gate.
          if (/\/ajax\/chapter-archive/.test(u) && chapterList) return fixtureResponse(chapterList);
          if (/\/fixture-adult\.html/.test(u)) return fixtureResponse(await fixture("details-unsafe.html"));
          if (/\/fixture-sequel\.html/.test(u)) return fixtureResponse(await fixture("details-sequel.html"));
          if (/\/[a-z0-9-]+\/chapter-[a-z0-9-]+\.html/.test(u) && chapter) return fixtureResponse(chapter);
          if (/\/novel-list\//.test(u) && search) return fixtureResponse(search);
          if (details) return fixtureResponse(details);
        }
        if (slug === "poseidon-scans") {
          // Poseidon Scans is a JSON/Next-flight API source: /api/search and
          // /api/manga/lastchapters for feeds, /serie/<slug> (flight data) for
          // details+chapters, and /serie/<slug>/chapter/<n> (flight data) for
          // pages. Resolve most-specific routes first, mirroring other API
          // modules so the generic fixture runner exercises the same contract.
          const flightDetails = await fixture("details.rsc");
          const flightChapters = await fixture("chapters.rsc");
          const flightPages = await fixture("pages.rsc");
          const flightHome = await fixture("latest.json") || search;
          if (/\/api\/manga\/lastchapters/i.test(u) && flightHome) return fixtureResponse(flightHome);
          if (/\/api\/search/i.test(u) && search) return fixtureResponse(search);
          if (/\/chapter\/[0-9.]+/.test(u) && flightPages) return fixtureResponse(flightPages);
          if (/\/serie\//i.test(u) && flightDetails) return fixtureResponse(flightDetails);
          if (flightHome) return fixtureResponse(flightHome);
        }
        if (slug === "mangaworld") {
          if (/\/read\/[0-9a-f]+/.test(u) && chapter) return fixtureResponse(chapter);
          if (/archive\?/.test(u) && search) return fixtureResponse(search);
          if (/mangaworld\.mx\/?$/.test(u) && home) return fixtureResponse(home);
          if (details) return fixtureResponse(details);
        }
        if (slug === "mangaball") {
          if (/\/api\/v1\/smart-search\/search\//i.test(u) && search) return fixtureResponse(search);
          if (/\/api\/v1\/chapter\/chapter-listing-by-title-id\//i.test(u) && chapterList) return fixtureResponse(chapterList);
          if (/\/api\/v1\/title\/search\//i.test(u) && special.discoveryJSON) {
            const type = new URLSearchParams(body || "").get("search_type");
            const discoveryPayload = JSON.parse(special.discoveryJSON);
            return fixtureResponse(JSON.stringify(discoveryPayload[type === "getLatestTable" ? "latest" : "popular"]));
          }
          if (/\/title-detail\//i.test(u) && details) return fixtureResponse(details);
          if (/\/chapter-detail\//i.test(u) && chapter) return fixtureResponse(chapter);
          if (home) return fixtureResponse(home);
        }
        if (slug === "ccel") {
          // CCEL: format indexes define the catalogue, /ccel/<author>/<work>/
          // is the work page, /search is the site search.
          if (/\/index\/format\/epub/.test(u)) return fixtureResponse(await fixture("format-epub.html"), 200, u);
          if (/\/index\/format\/pdf/.test(u)) return fixtureResponse(await fixture("format-pdf.html"), 200, u);
          if (/\/search\?/.test(u)) return fixtureResponse(await fixture("search.html"), 200, u);
          if (/\/ccel\//.test(u) && details) return fixtureResponse(details, 200, u);
        }
        if (slug === "webtoons") {
          // WEBTOON: genre / ranking / day listings share one card fixture; the
          // reader page carries images and the episode strip, the list page
          // carries details and the newest episodes.
          // The fixture title/episode numbers are swapped for the requested ones
          // (the module checks that a page belongs to the requested series).
          const requestedTitle = (u.match(/title_no=(\d+)/i) || [])[1];
          const requestedEpisode = (u.match(/episode_no=(\d+)/i) || [])[1];
          const forTitle = (body) => (requestedTitle ? body.replaceAll("9001", requestedTitle) : body);
          if (/\/viewer\?/i.test(u) && chapter) {
            return fixtureResponse(forTitle(requestedEpisode ? chapter.replace("episodeNo: 1,", `episodeNo: ${requestedEpisode},`) : chapter), 200, u);
          }
          if (/\/list\?title_no=/i.test(u) && details) return fixtureResponse(forTitle(details), 200, u);
          if (search) return fixtureResponse(search, 200, u);
        }
        if (slug === "mangarw") {
          // Series pages carry the series id in their breadcrumb; the reader
          // page links back to the series it belongs to (the one just opened).
          const seriesMatch = u.match(/\/manga\/[^/]+\/(\d+)(?:\?|$)/);
          if (seriesMatch && details) {
            globalThis.__mangarwSeries = seriesMatch[1];
            return fixtureResponse(details.replaceAll("/100\"", `/${seriesMatch[1]}\"`));
          }
          if (/\/read\?id=/i.test(u) && chapter) {
            return fixtureResponse(chapter.replaceAll("/100\"", `/${globalThis.__mangarwSeries || "100"}\"`));
          }
          if (home) return fixtureResponse(home);
        }
        if (slug === "fanfox" || slug === "mangahere") {
          // Search and directory share one grid fixture; the mobile roll
          // reader serves page images, the series page serves details and
          // the chapter list.
          if (/\/roll_manga\//i.test(u) && chapter) return fixtureResponse(chapter);
          if (/\/manga\/[^/]+\/?(?:\?|$)/i.test(u) && details) return fixtureResponse(details);
          if (home) return fixtureResponse(home);
        }
        if (slug === "mangabuddy") {
          if (/api\.comizy\.io\/titles\/search/i.test(u) && search) return fixtureResponse(search);
          if (/api\.comizy\.io\/titles\/[^/]+\/chapters/i.test(u) && chapterList) return fixtureResponse(chapterList);
          if (/comizy\.io\/ranking(?:\?|$)/i.test(u) && special.mangabuddyRanking) return fixtureResponse(special.mangabuddyRanking);
          if (/comizy\.io\/latest(?:\?|$)/i.test(u) && special.mangabuddyLatest) return fixtureResponse(special.mangabuddyLatest);
          if (/comizy\.io\/[^/]+\/[^/]+(?:\?|$)/i.test(u) && chapter) return fixtureResponse(chapter);
          if (/comizy\.io\/[^/]+(?:\?|$)/i.test(u) && details) return fixtureResponse(details);
        }
        if (slug === "asura-scans") {
          if (/\/api\/search\?/i.test(u)) {
            const parsed = new URL(u);
            if (parsed.searchParams.get("offset") === "20" && special.asuraSearchPage2) {
              return fixtureResponse(special.asuraSearchPage2, 200);
            }
            if (search) return fixtureResponse(search, 200);
          }
          if (/\/api\/series\/[^/]+\/chapters\//i.test(u)) {
            if (/\/chapters\/4(?:\?|$)/i.test(u) && special.asuraLockedChapter) {
              return fixtureResponse(special.asuraLockedChapter, 200);
            }
            if (/\/chapters\/3(?:\?|$)/i.test(u) && special.asuraChapter3) {
              return fixtureResponse(special.asuraChapter3, 200);
            }
            if (chapter) return fixtureResponse(chapter, 200);
          }
          if (/\/api\/series\/[^/]+$/i.test(u) && details) return fixtureResponse(details, 200);
          if (/\/api\/series\?/i.test(u) && search) return fixtureResponse(search, 200);
          if (/\/comics\/[^/]+\/chapter\//i.test(u) && chapter) return fixtureResponse(chapter, 200);
          if (/\/comics\/[^/]+$/i.test(u) && chapterList) return fixtureResponse(chapterList, 200);
          if (home) return fixtureResponse(home, 200);
        }
        if (slug === "xcomic") {
          // XComic lists chapters on /source/<id> pages (paginated) that the
          // title page links to; /search renders the card listing.
          if (/\/source\/[^/?]+\?page=2(?:&|$)/i.test(u) && special.chaptersPage2Html) return fixtureResponse(special.chaptersPage2Html);
          if (/\/source\//i.test(u) && chapterList) return fixtureResponse(chapterList);
        }
        if (slug === "mangaread") {
          // Feeds and the adult flag list are search-endpoint requests (content
          // gate), so route them to their own fixtures before plain search.
          const listing = await fixture("listing.html");
          const adultFlag = await fixture("adult-flag.html");
          if (/[?&]adult=1/i.test(u) && adultFlag) return fixtureResponse(adultFlag);
          if (/[?&]m_orderby=/i.test(u) && listing) return fixtureResponse(listing);
          if (/[?&]s=/i.test(u) && search) return fixtureResponse(search);
          if (/\/manga\/[^/]+\/[^/]+/i.test(u) && chapter) return fixtureResponse(chapter);
          if (details) return fixtureResponse(details);
        }
        if (slug === "aquamanga") {
          // Aqua Manga: genre-filter listing (content-gate blocklist) first,
          // then discovery feeds, search, chapter pages and the title page.
          const blocked = await fixture("blocked.html");
          const listing = await fixture("listing.html");
          if (/[?&]genre(?:%5B|\[)/i.test(u) && blocked) return fixtureResponse(blocked);
          if (/[?&]m_orderby=/i.test(u) && listing) return fixtureResponse(listing);
          if (/[?&]s=/i.test(u) && search) return fixtureResponse(search);
          if (/\/manga\/[^/]+\/[^/]+/i.test(u) && chapter) return fixtureResponse(chapter);
          if (details) return fixtureResponse(details);
        }
        if (slug === "hayalistic") {
          const listing = await fixture("listing.html");
          if (/[?&]m_orderby=/i.test(u) && listing) return fixtureResponse(listing);
          if (/[?&]s=/i.test(u) && search) return fixtureResponse(search);
          if (/\/manga\/[^/]+\/[^/]+/i.test(u) && chapter) return fixtureResponse(chapter);
          if (details) return fixtureResponse(details);
        }
        if (slug === "mangasushi") {
          // Empty ?s= searches with m_orderby are the discovery feeds; the
          // chapter list comes from the Madara ajax endpoint.
          const listing = await fixture("listing.html");
          if (/[?&]m_orderby=/i.test(u) && listing) return fixtureResponse(listing);
          if (/[?&]s=/i.test(u) && search) return fixtureResponse(search);
          if (/\/ajax\/chapters\/?$/i.test(u) && chapterList) return fixtureResponse(chapterList);
          if (/\/manga\/[^/]+\/[^/]+/i.test(u) && chapter) return fixtureResponse(chapter);
          if (details) return fixtureResponse(details);
        }
        if (slug === "manhuaplus") {
          // Listings (/search, /all-manga/<n>/) must not fall into the generic
          // "manga/" details route; chapter pages are /manga/<slug>/chapter-N.
          if (/\/genres\/adult(?:\/|$)/i.test(u)) {
            const adult = await fixture("genre-adult.html");
            if (adult) return fixtureResponse(adult);
          }
          if (/\/genres\//i.test(u)) {
            const empty = await fixture("genre-empty.html");
            if (empty) return fixtureResponse(empty);
          }
          if (/\/search|\/all-manga\//i.test(u) && search) return fixtureResponse(search);
          if (/\/manga\/[^/]+\/chapter-/i.test(u) && chapter) return fixtureResponse(chapter);
          if (details) return fixtureResponse(details);
        }
        if (slug === "readmanga") {
          // ReadManga: /browse listings + search, /read/<slug>/chapter-N
          // reader pages, /manga/<slug> title pages (genres + chapter list).
          if (/\/browse(?:\/|\?|$)/i.test(u) && search) return fixtureResponse(search);
          if (/\/read\//i.test(u) && chapter) return fixtureResponse(chapter);
          if (/\/manga\//i.test(u) && details) return fixtureResponse(details);
        }
        if (slug === "bookaudiobooks") {
          // BookAudiobooks: WordPress REST API. /posts/<id> is a single post, /posts?... a listing.
          if (/\/wp\/v2\/posts\/\d+/i.test(u) && details) return fixtureResponse(details);
          if (/\/wp\/v2\/posts\?/i.test(u) && search) return fixtureResponse(search);
        }
        if (slug === "oriyami") {
          // OriYami is a JSON API source on api.oriyami.com: /search/ for
          // search, /popular-list/ and /recently-updated/ for discovery,
          // /<slug>/ for details + chapters, /<slug>/chapters/<n>/ for pages.
          if (/\/chapters\/[^/]+\/$/i.test(u) && chapter) return fixtureResponse(chapter);
          if (/\/popular-list\//i.test(u) && (await fixture("popular.json"))) return fixtureResponse(await fixture("popular.json"));
          if (/\/recently-updated\//i.test(u) && (await fixture("latest.json"))) return fixtureResponse(await fixture("latest.json"));
          if (/\/search\//i.test(u) && search) return fixtureResponse(search);
          if (/\/fixture-adult\/$/i.test(u) && special.detailsExcluded) return fixtureResponse(special.detailsExcluded);
          if (/\/fixture-manhwa\/$/i.test(u) && (await fixture("details-manhwa.json"))) return fixtureResponse(await fixture("details-manhwa.json"));
          if (/\/api\/mangas\/[^/]+\/$/i.test(u) && details) return fixtureResponse(details);
        }
        if (slug === "mgeko") {
          // Mgeko: JSON browse API (feeds, blocked-title list, content-gate
          // probe), HTML /search/ page, all-chapters page, reader, title page.
          if (/\/browse-comics\/data\//i.test(u)) {
            if (/include_genres=Mature(?:&|$)/i.test(u)) return fixtureResponse(await fixture("probe-ok.json"));
            if (/include_genres=/i.test(u)) return fixtureResponse(await fixture("blocked.json"));
            return fixtureResponse(await fixture("search.json"));
          }
          if (/\/search\/\?/i.test(u)) return fixtureResponse(await fixture("search.html"));
          if (/\/all-chapters\//i.test(u) && special.mgekoChapters) return fixtureResponse(special.mgekoChapters);
          if (/\/reader\//i.test(u) && chapter) return fixtureResponse(chapter);
          if (details) return fixtureResponse(details);
        }
        if (slug === "mangafreak") {
          // MangaFreak: /Find search + genre box, /Genre/All and /Latest_Releases
          // listings (every card is verified against its /Manga/<slug> page),
          // /Read1_<slug>_<n> chapter pages.
          const popular = await fixture("popular.html");
          const latest = await fixture("latest.html");
          const find = await fixture("find.html");
          if (/\/Find$/i.test(u) && find) return fixtureResponse(find);
          if (/\/Find\//i.test(u) && search) return fixtureResponse(search);
          if (/\/Genre\/All\//i.test(u) && popular) return fixtureResponse(popular);
          if (/\/Latest_Releases\//i.test(u) && latest) return fixtureResponse(latest);
          if (/\/Read1_/i.test(u) && chapter) return fixtureResponse(chapter);
          if (details) {
            const owner = (u.match(/\/Manga\/([A-Za-z0-9_]+)/) || [])[1];
            return fixtureResponse(owner ? details.replace(/Fixture_Alpha/g, owner) : details);
          }
        }
        if (slug === "mangamikan") {
          // MangaMikan: the genre-filter listing (content-gate blocklist) first,
          // then search, feeds, reader pages and the title page.
          const blocked = await fixture("blocked.html");
          const listing = await fixture("listing.html");
          if (/[?&]genre=/i.test(u) && blocked) return fixtureResponse(blocked);
          if (/\/search\?/i.test(u) && search) return fixtureResponse(search);
          if ((/\/latest/i.test(u) || /sort=popular/i.test(u)) && listing) return fixtureResponse(listing);
          if (/\/read\/\d+/i.test(u) && chapter) return fixtureResponse(chapter);
          if (details) return fixtureResponse(details);
        }
        if (slug === "mangatown") {
          // MangaTown: listings/search share one card fixture, chapter pages
          // are page 1 (chapter.html) and N.html (chapter-2.html), every title
          // page resolves to the details fixture.
          const chapterTwo = await fixture("chapter-2.html");
          if (/\/search\?|\/(?:hot|latest)\//i.test(u) && search) return fixtureResponse(search);
          if (/\/c\d+(?:\.\d+)?\/\d+\.html$/i.test(u) && chapterTwo) return fixtureResponse(chapterTwo);
          if (/\/c\d+(?:\.\d+)?\/$/i.test(u) && chapter) return fixtureResponse(chapter);
          if (details) return fixtureResponse(details);
        }
        if (slug === "mangacherri") {
          // MangaCherri: search/feed listings, reader pages and the title page.
          const listing = await fixture("listing.html");
          if (/\/search\?/i.test(u) && search) return fixtureResponse(search);
          if ((/\/latest/i.test(u) || /sort=popular/i.test(u)) && listing) return fixtureResponse(listing);
          if (/\/read\/\d+/i.test(u) && chapter) return fixtureResponse(chapter);
          if (details) return fixtureResponse(details);
        }
        if (slug === "mangaberri") {
          // MangaBerri: the genre-filter listing (content-gate blocklist) first,
          // then search / feeds (one /browse page), reader pages and the title page.
          const blocked = await fixture("blocked.html");
          const listing = await fixture("listing.html");
          if (/\/browse\?[^#]*genre=/i.test(u) && blocked) return fixtureResponse(blocked);
          if (/\/browse\?[^#]*q=/i.test(u) && search) return fixtureResponse(search);
          if (/\/browse/i.test(u) && listing) return fixtureResponse(listing);
          if (/\/read\/[^/]+\/\d+/i.test(u) && chapter) return fixtureResponse(chapter);
          if (details) return fixtureResponse(details);
        }
        if (slug === "anarchist-library") {
          // The Anarchist Library: OPDS search, an HTML listing for the latest feed
          // and the per-text JSON header that gates details and file URLs.
          const opds = await fixture("search.xml");
          const latest = await fixture("latest.html");
          const header = await fixture("details.json");
          if (/\/opds\/search/i.test(u) && opds) return fixtureResponse(opds, 200, u);
          if (/\/search\?/i.test(u) && latest) return fixtureResponse(latest, 200, u);
          if (/\/json$/i.test(u) && header) return fixtureResponse(header, 200, u);
        }
        if (slug === "scan-vf") {
          // Scan-VF: manga-list (two pages, categories on every card), latest-release,
          // the series page (details + chapters) and the chapter reader page.
          if (/\/manga-list\?page=2/i.test(u)) return fixtureResponse(await fixture("list-2.html"), 200, u);
          if (/\/manga-list(?:\?|$)/i.test(u)) return fixtureResponse(await fixture("list-1.html"), 200, u);
          if (/\/latest-release/i.test(u)) return fixtureResponse(await fixture("latest.html"), 200, u);
          // Series and chapter fixtures describe "boruto"; re-serve them for the requested series.
          const requested = (u.match(/scan-vf\.net\/([^/?]+)/i) || [])[1] || "boruto";
          const forSeries = (body) => body.replaceAll("scan-vf.net/boruto", `scan-vf.net/${requested}`).replaceAll("/manga/boruto/", `/manga/${requested}/`);
          if (/scan-vf\.net\/[^/]+\/[^/]+$/i.test(u) && chapter) return fixtureResponse(forSeries(chapter), 200, u);
          if (details) return fixtureResponse(forSeries(details), 200, u);
        }
        if (slug === "anime-sama") {
          // Anime-Sama: catalogue fragment JSON (search / feeds), the title page,
          // the reader page (image folder name) and the chapter-count API.
          if (/\/catalogue\/fragment\.php/i.test(u) && search) return fixtureResponse(search);
          if (/get_nb_chap_et_img\.php/i.test(u)) return fixtureResponse(await fixture("counts.json"));
          if (/\/catalogue\/[a-z0-9-]+\/[^/]+\/[^/]+\/$/i.test(u)) return fixtureResponse(await fixture("reader.html"));
          if (/\/catalogue\/[a-z0-9-]+$/i.test(u) && details) return fixtureResponse(details);
        }
        if (slug === "orion-scans") {
          // Orion Scans: listing pages, series pages and chapter pages (seroval payloads in the HTML).
          const listing = await fixture("listing.html");
          if (/\/series\/\?/i.test(u) && listing) return fixtureResponse(listing);
          const requested = decodeURIComponent((u.match(/\/series\/([^/?#]+)/) || [])[1] || "fixture-alpha").replace(/"/g, '\\"');
          const rewrite = (body) => body.split("fixture-alpha").join(requested);
          const requestedChapter = decodeURIComponent((u.match(/\/(chapter-[^/?#]+)$/) || [])[1] || "chapter-5");
          if (/\/series\/[^/]+\/chapter-[^/]+$/i.test(u) && chapter) return fixtureResponse(rewrite(chapter).replace(/chapterslug:"chapter-5"/, `chapterslug:"${requestedChapter}"`).replace(/(chapter:\$R\[\d+\]=\{id:11,slug:)"chapter-5"/, `$1"${requestedChapter}"`));
          if (details) return fixtureResponse(rewrite(details));
        }
        if (slug === "vortex-scans") {
          // Vortex Scans: /api/query JSON listing, series pages and chapter pages (seroval payloads).
          const listing = await fixture("search.json");
          if (/\/api\/query\?/i.test(u) && listing) return fixtureResponse(listing);
          // The fixtures describe "fixture-alpha"; serve them under whichever listed series is requested.
          const requested = decodeURIComponent((u.match(/\/series\/([^/?#]+)/) || [])[1] || "fixture-alpha");
          const rewrite = (body) => body.split("fixture-alpha").join(requested);
          const requestedChapter = decodeURIComponent((u.match(/\/(chapter-[^/?#]+)$/) || [])[1] || "chapter-5");
          if (/\/series\/[^/]+\/chapter-[^/]+$/i.test(u) && chapter) return fixtureResponse(rewrite(chapter).replace(/chapterslug:"chapter-5"/, `chapterslug:"${requestedChapter}"`).replace(/(chapter:\$R\[\d+\]=\{id:11,slug:)"chapter-5"/, `$1"${requestedChapter}"`));
          if (details) return fixtureResponse(rewrite(details));
        }
        if (slug === "webton") {
          // WebTon: /api/v1 JSON. The fixtures describe "fixture-alpha"; rewrite them to whichever title the module asks for.
          const asSlug = (body, wanted) => String(body).split("fixture-alpha").join(wanted);
          const seriesMatch = u.match(/\/api\/v1\/series\/([^/?]+)\/(?:chapters\/\?page=\d+)?$/i);
          if (seriesMatch && seriesMatch[1] !== "") globalThis.__webtonSlug = seriesMatch[1];
          const wanted = globalThis.__webtonSlug || "fixture-alpha";
          if (/\/api\/v1\/series\/[^/?]+\/chapters\/\?page=/i.test(u) && sourceInfo) return fixtureResponse(sourceInfo, 200, u);
          if (/\/api\/v1\/chapters\/\d+\/$/i.test(u) && chapter) {
            const body = JSON.parse(asSlug(chapter, wanted));
            body.id = Number(u.match(/\/chapters\/(\d+)\/$/)[1]);
            return fixtureResponse(JSON.stringify(body), 200, u);
          }
          if (/\/api\/v1\/series\/[^/?]+\/$/i.test(u) && details) return fixtureResponse(asSlug(details, wanted), 200, u);
          if (/\/api\/v1\/series\/\?/i.test(u) && search) return fixtureResponse(search, 200, u);
        }
        if (slug === "toonary") {
          // Toonary: Next.js flight payloads. /latest and /popular listings
          // (rating + genres on every card), /content/<slug> title pages and
          // /content/<slug>/episode/<no> reader pages.
          const latest = await fixture("latest.html");
          const popular = await fixture("popular.html");
          const empty = await fixture("search-empty.html");
          if (/\/latest\?q=zzzz/i.test(u) && empty) return fixtureResponse(empty);
          if (/\/latest(?:\?|$)/i.test(u) && latest) return fixtureResponse(latest);
          if (/\/popular(?:\?|$)/i.test(u) && popular) return fixtureResponse(popular);
          // Fixtures describe fixture-alpha; every listed fixture title is
          // served as itself (own slug, title id and episode image paths).
          const own = (html) => {
            const wanted = (u.match(/\/content\/([^/?#]+)/i) || [])[1];
            const number = (u.match(/\/episode\/([0-9.]+)/i) || [])[1];
            const episodeID = number ? `ep${number.replace(".", "")}` : "ep1";
            return wanted
              ? html.split("fixture-alpha").join(wanted).split("cidfixturealpha").join(`cid${wanted.replace(/-/g, "")}`).split("/episodes/ep1/").join(`/episodes/${episodeID}/`)
              : html;
          };
          if (/\/episode\//i.test(u) && chapter) return fixtureResponse(own(chapter));
          if (details) return fixtureResponse(own(details));
        }
        if (slug === "leercapitulo") {
          // LeerCapitulo: catalogue / search grids, reader pages and title pages.
          const grid = await fixture("grid.html");
          if (/\/manga\/\?/i.test(u) && grid) return fixtureResponse(grid);
          if (/\/leer\//i.test(u) && chapter) return fixtureResponse(chapter);
          if (details) return fixtureResponse(details);
        }
        if (slug === "thunder-scans") {
          // Thunder Scans (MangaThemesia): ?order= listings, ?s= search, title pages
          // and reader pages.
          if (/[?&]order=/i.test(u) && (await fixture("catalogue.html"))) return fixtureResponse(await fixture("catalogue.html"));
          if (/[?&]s=/i.test(u) && search) return fixtureResponse(search);
          if (/\/comics\/[^/?]+\/$/i.test(u) && details) return fixtureResponse(details);
          if (chapter) return fixtureResponse(chapter);
        }
        if (slug === "magus-manga") {
          // Magus Manga: JSON API (listing, search, title, chapter list, chapter).
          const route = u.replace(/^https:\/\/api\.magustoon\.org\/api\/v1/, "").split("?")[0];
          const chapterMatch = route.match(/^\/series\/[^/]+\/chapters\/([^/]+)$/);
          if (route === "/series" || route === "/series/search") return fixtureResponse(await fixture("search.json"));
          if (chapterMatch) return fixtureResponse(JSON.stringify({ ...JSON.parse(await fixture("chapter.json")), slug: decodeURIComponent(chapterMatch[1]) }));
          if (/\/chapters$/.test(route)) return fixtureResponse(await fixture("chapters.json"));
          return fixtureResponse(await fixture("details.json"));
        }
        if (slug === "dreamscan") {
          // DreamScan: JSON catalog / search / series / reader endpoints.
          if (/\/api\/search\?/i.test(u) && (await fixture("search.json"))) return fixtureResponse(await fixture("search.json"));
          if (/\/api\/catalog\?/i.test(u) && (await fixture("catalog.json"))) return fixtureResponse(await fixture("catalog.json"));
          if (/\/api\/read\//i.test(u) && (await fixture("read.json"))) {
            // The reader response names the requested chapter, as the live API does.
            const read = JSON.parse(await fixture("read.json"));
            read.chapterSlug = decodeURIComponent(u.split("/api/read/")[1].split("?")[0]);
            return fixtureResponse(JSON.stringify(read));
          }
          if (/\/api\/manga\//i.test(u) && (await fixture("series.json"))) return fixtureResponse(await fixture("series.json"));
        }
        if (slug === "aniverse") {
          // Aniverse: JSON search/listing endpoints, the /manga trending page,
          // reader pages (flight payload) and title pages.
          const listing = await fixture("listing.json");
          const quick = await fixture("search.json");
          const trending = await fixture("home.html");
          if (/\/api\/anime\/quicksearch\?/i.test(u) && quick) return fixtureResponse(quick);
          if (/\/api\/manga\?/i.test(u) && listing) return fixtureResponse(listing);
          if (/\/manga$/i.test(u) && trending) return fixtureResponse(trending);
          if (/\/read\/[^/]+\/[0-9a-f-]{36}/i.test(u) && chapter) return fixtureResponse(chapter);
          if (details) return fixtureResponse(details);
        }
        if (slug === "mangapill") {
          // Mangapill: the genre filter form and filter listings (content-gate
          // blocklist), search / feed listings, reader pages and the title page.
          const form = await fixture("filter-form.html");
          const blocked = await fixture("blocked.html");
          if (/\/search\?q=&type=&status=$/i.test(u) && form) return fixtureResponse(form);
          if (/[?&]genre=|type=doujinshi/i.test(u) && blocked) return fixtureResponse(blocked);
          if ((/\/search\?/i.test(u) || /\/chapters$/i.test(u)) && search) return fixtureResponse(search);
          if (/\/chapters\/\d+-\d+\//i.test(u) && chapter) return fixtureResponse(chapter);
          if (details) return fixtureResponse(details);
        }
        if (slug === "tcb-scans") {
          // TCB Scans: /projects (search + popular), / (latest), series pages and chapter pages.
          if (/\/projects$/i.test(u) && search) return fixtureResponse(search);
          if (/\/chapters\/\d+\//i.test(u) && chapter) return fixtureResponse(chapter);
          if (/\/mangas\/\d+\//i.test(u) && details) return fixtureResponse(details);
          if (home) return fixtureResponse(home);
        }
        if (slug === "flame-comics") {
          // Flame Comics: /browse and the home page embed the catalogue as page JSON; series and chapter pages likewise.
          if (/\/browse$/.test(u) && search) return fixtureResponse(search);
          if (/flamecomics\.xyz\/?$/.test(u) && (await fixture("home.html"))) return fixtureResponse(await fixture("home.html"));
          // The fixtures describe series 11; re-serve them under whichever series the module asks for.
          const owner = (u.match(/\/series\/(\d+)/) || [])[1] || "11";
          const forSeries = (body) => body.replaceAll('"series_id":11', `"series_id":${owner}`).replaceAll("/series/11/", `/series/${owner}/`).replaceAll("aaaaaaaa00000010", (u.match(/\/series\/\d+\/([A-Za-z0-9]+)$/) || [])[1] || "aaaaaaaa00000010");
          if (/\/series\/\d+\/[A-Za-z0-9]+$/.test(u) && chapter) return fixtureResponse(forSeries(chapter));
          if (/\/series\/\d+$/.test(u) && details) return fixtureResponse(forSeries(details));
        }
        if (slug === "mangaverse") {
          // Mangaverse: /kesfet listings and search (HTML cards), title pages
          // (JSON-LD + flight chapter rows) and reader pages (flight payload).
          // The fixtures describe fixture-alpha; rewrite them for whichever slug is asked for.
          const forSlug = (body, name) => (body ? body.split("fixture-alpha").join(name) : body);
          if (/\/kesfet\?/i.test(u) && search) return fixtureResponse(search);
          const chapterURL = u.match(/\/seri\/([a-z0-9-]+)\/([0-9.]+)$/);
          if (chapterURL && chapter) return fixtureResponse(forSlug(chapter, chapterURL[1]).replace('\\"number\\":1,\\"title\\"', `\\"number\\":${chapterURL[2]},\\"title\\"`));
          const seriesURL = u.match(/\/seri\/([a-z0-9-]+)$/);
          if (seriesURL && details) return fixtureResponse(forSlug(details, seriesURL[1]));
        }
        if (slug === "lelmanga") {
          // LelManga (MangaStream theme): /manga?order= listings, ?s= search,
          // reader pages and title pages (unknown listed titles are checked on
          // their own page).
          if (/\/manga\?order=/i.test(u) && (await fixture("catalogue.html"))) return fixtureResponse(await fixture("catalogue.html"));
          if (/[?&]s=/i.test(u) && search) return fixtureResponse(search);
          if (/\/(?:manga|manhwa|manhua|comic)\/[^/?]+$/i.test(u) && details) return fixtureResponse(details);
          if (chapter) return fixtureResponse(chapter);
        }
        if (slug === "sushiscan") {
          // SushiScan: search / catalogue listings, reader pages and title pages
          // (unknown listed titles are checked on their own page).
          if (/\/catalogue\/\?order=/i.test(u) && (await fixture("catalogue.html"))) return fixtureResponse(await fixture("catalogue.html"));
          if (/[?&]s=/i.test(u) && search) return fixtureResponse(search);
          if (/\/catalogue\/[^/?]+\/?$/i.test(u) && details) return fixtureResponse(details);
          if (chapter) return fixtureResponse(chapter);
        }
        if (slug === "openmanga") {
          // OpenManga: JSON API (search, title record, chapter list, chapter
          // record, page list, tag list). The tester checks that each answer
          // belongs to the requested title/chapter, so the fixture slug and
          // chapter id are swapped for the ones in the request.
          const alpha = "fixture-alpha";
          const fixtureChapter = "22222222-2222-4222-8222-222222222201";
          if (/\/api\/tags$/i.test(u)) return fixtureResponse(await fixture("tags.json"));
          if (/\/api\/manga\/search\?/i.test(u) && search) return fixtureResponse(search);
          if (/\/api\/manga\/[0-9a-f-]{36}\/chapters/i.test(u) && chapterList) return fixtureResponse(chapterList);
          const titleMatch = u.match(/\/api\/manga\/([a-z0-9-]+)$/i);
          if (titleMatch && details) {
            special.openmangaSlug = titleMatch[1];
            return fixtureResponse(details.replaceAll(alpha, titleMatch[1]));
          }
          const pagesMatch = u.match(/\/api\/chapters\/([0-9a-f-]{36})\/pages$/i);
          if (pagesMatch) return fixtureResponse((await fixture("pages.json")).replaceAll(fixtureChapter, pagesMatch[1]));
          const chapterMatch = u.match(/\/api\/chapters\/([0-9a-f-]{36})$/i);
          if (chapterMatch) {
            return fixtureResponse((await fixture("chapter.json")).replaceAll(fixtureChapter, chapterMatch[1]).replaceAll(alpha, special.openmangaSlug || alpha));
          }
        }
        if (slug === "komikcast") {
          // Komikcast: catalogue listings (feeds and search), reader pages and
          // title pages (unknown listed titles are checked on their own page).
          if (/[?&]chapter=/i.test(u) && chapter) return fixtureResponse(chapter);
          if (/[?&]q=/i.test(u) && search) return fixtureResponse(search);
          if (/[?&]comic=/i.test(u) && details) return fixtureResponse(details);
          if (/page=catalog/i.test(u) && (await fixture("catalogue.html"))) return fixtureResponse(await fixture("catalogue.html"));
        }
        if (slug === "mangak") {
          // MangaK: api.mangak.io JSON for search / details / chapters, and the
          // site's reader page (__NEXT_DATA__) for page images. The tester
          // checks that each answer belongs to the requested title, so the
          // fixture title id is swapped for the id in the request.
          const requestedTitle = (u.match(/\/titles\/([A-Za-z0-9]{5,16})/) || [])[1];
          const forTitle = (body) => (requestedTitle ? body.replaceAll("fxAlpha1", requestedTitle) : body);
          if (/api\.mangak\.io\/titles\/search\?/i.test(u) && search) return fixtureResponse(search);
          if (/api\.mangak\.io\/titles\/[^/?]+\/chapters(?:\?|$)/i.test(u) && chapterList) return fixtureResponse(forTitle(chapterList));
          if (/api\.mangak\.io\/titles\/[^/?]+(?:\?|$)/i.test(u) && details) return fixtureResponse(forTitle(details));
          const requestedChapter = (u.match(/\/titles\/[^/]+\/([A-Za-z0-9]{5,16})/) || [])[1];
          if (/mangak\.io\/titles\/[^/]+\/[^/]+/i.test(u) && chapter) {
            return fixtureResponse(forTitle(requestedChapter ? chapter.replaceAll("fxChap03", requestedChapter) : chapter));
          }
        }
        if (slug === "mangade") {
          // MangaDE JSON API: /api/comics (list), /api/comics/<id>/view
          // (details + chapter list + genres) and /api/chapters/<id>/view.
          const chapterMatch = u.match(/\/api\/chapters\/(\d+)\/view/i);
          if (chapterMatch && chapter) {
            // Every chapter of the fixture title serves the same page set.
            const body = JSON.parse(chapter);
            body.data.id = chapterMatch[1];
            return fixtureResponse(JSON.stringify(body));
          }
          if (/\/api\/comics\/7002\/view/i.test(u)) return fixtureResponse(await fixture("details-blocked.json"));
          if (/\/api\/comics\/7003\/view/i.test(u)) return fixtureResponse(await fixture("details-untagged.json"));
          if (/\/api\/comics\/\d+\/view/i.test(u) && details) return fixtureResponse(details);
          if (/\/api\/comics\?/i.test(u) && search) return fixtureResponse(search);
        }
        if (slug === "manhuabuddy") {
          // ManhuaBuddy: search / listing cards carry no genres, so every
          // title page is read for the content gate; chapter pages hold images.
          const listing = await fixture("listing.html");
          if (/\/search\?s=/i.test(u) && search) return fixtureResponse(search);
          if (/\/(?:top-manhua|top-manhwa|top-manga|new-manga)(?:\?|$)/i.test(u) && listing) return fixtureResponse(listing);
          if (/\/manhwa\/[^/]+\/[^/]+/i.test(u) && chapter) return fixtureResponse(chapter);
          if (details) return fixtureResponse(details);
        }
        if (slug === "onma") {
          // Manga Online (onma.me): /manga-list + /latest-release cards,
          // /manga/<slug> title page, /manga/<slug>/<chapter> reader page.
          // The title and reader fixtures are rewritten to the requested slug
          // because chapters and images are bound to the title's own slug.
          const directory = await fixture("directory.html");
          const latest = await fixture("latest.html");
          const forSlug = (body) => {
            const requested = (u.match(/\/manga\/([^/?#]+)/i) || [])[1];
            const token = (u.match(/\/manga\/[^/?#]+\/([^/?#]+)/i) || [])[1];
            const renamed = requested ? body.replace(/fixture-alpha/g, requested) : body;
            return token ? renamed.replace(/\/chapters\/3\//g, `/chapters/${token}/`) : renamed;
          };
          if (/\/manga-list/i.test(u) && directory) return fixtureResponse(directory);
          if (/\/latest-release/i.test(u) && latest) return fixtureResponse(latest);
          if (/\/manga\/[^/]+\/[^/]+$/i.test(u) && chapter) return fixtureResponse(forSlug(chapter));
          if (details) return fixtureResponse(forSlug(details));
        }
        if (slug === "azora-manga") {
          // Azora Manga: /api/query (JSON listing), /series/<slug> (title page with chapter list)
          // and /series/<slug>/<chapter> (chapter page with page images).
          if (/\/api\/query\?/i.test(u) && search) return fixtureResponse(search);
          // The fixture pages describe "fixture-alpha"; rewrite them to whichever title the module asks for.
          const requested = u.match(/\/series\/([^/?]+)/i)?.[1];
          const retitle = (body) => (requested ? body.replaceAll("fixture-alpha", decodeURIComponent(requested)) : body);
          const chapterSlug = u.match(/\/series\/[^/?]+\/(chapter-(\d+))/i);
          if (chapterSlug && chapter) {
            return fixtureResponse(retitle(chapter)
              .replace('chapterslug:"chapter-1"', `chapterslug:"${chapterSlug[1]}"`)
              .replace('id:101,slug:"chapter-1",number:1', `id:${100 + Number(chapterSlug[2])},slug:"${chapterSlug[1]}",number:${chapterSlug[2]}`));
          }
          if (/\/series\/[^/?]+\/?$/i.test(u) && details) return fixtureResponse(retitle(details));
        }
        if (slug === "tortuga-ceviri") {
          // Tortuga Ceviri: /manga/?m_orderby= listings, /?s= search, /manga/<slug>/
          // title pages (+18 badge gate) and /manga/<slug>/<chapter>/ readers.
          const listing = await fixture("listing.html");
          const adult = await fixture("details-adult.html");
          if (/\?m_orderby=/i.test(u) && listing) return fixtureResponse(listing);
          if (/\?s=/i.test(u) && search) return fixtureResponse(search);
          if (/\/manga\/(?:berserk|fixture-unknown)\/$/i.test(u) && adult) return fixtureResponse(adult);
          if (/\/manga\/[^/]+\/[^/]+\/$/i.test(u) && chapter) return fixtureResponse(chapter);
          if (details) return fixtureResponse(details);
        }
        if (slug === "team-x") {
          // Team-X: /search, /series listing, home sections, /series/<slug>/<n>
          // chapter pages (page images + chapter <select>) and title pages.
          const homePage = await fixture("home.html");
          const listing = await fixture("series.html");
          if (/\/search\?keyword=/i.test(u) && search) return fixtureResponse(search);
          if (/\/series(?:\?page=\d+)?$/i.test(u) && listing) return fixtureResponse(listing);
          if (/^https:\/\/fareeqx\.com\/?$/i.test(u) && homePage) return fixtureResponse(homePage);
          if (/\/series\/[^/]+\/[^/]+$/i.test(u) && chapter) return fixtureResponse(chapter);
          if (details) return fixtureResponse(details);
        }
        if (slug === "juinjutsu") {
          // Juin Jutsu: FoOlSlide. /search/ (POST), /directory/, /latest/, /series/<slug>/ and /read/<slug>/...
          const adultSeries = await fixture("series-adult.html");
          const adultChapter = await fixture("chapter-adult.html");
          const beta = await fixture("details-beta.html");
          if (/\/search\//i.test(u) && search) return fixtureResponse(search);
          if (/\/directory\//i.test(u) && search) return fixtureResponse(search);
          if (/\/latest\//i.test(u) && (await fixture("latest.html"))) return fixtureResponse(await fixture("latest.html"));
          if (/\/series\/fixture-adult\//i.test(u) && adultSeries) return fixtureResponse(adultSeries);
          if (/\/read\/fixture-adult\//i.test(u) && adultChapter) return fixtureResponse(adultChapter);
          if (/\/read\//i.test(u) && chapter) return fixtureResponse(chapter);
          if (/\/series\/fixture-beta\//i.test(u) && beta) return fixtureResponse(beta);
          if (details) return fixtureResponse(details);
        }
        if (slug === "trmanga") {
          // TRManga: /webtoon-listesi (search + feeds), /webtoon/<slug> (title page with the
          // full chapter list) and /webtoon/<slug>/<n> (page images). Fixtures use one
          // title, re-slugged to whatever the module asks for so ownership checks hold.
          const m = u.match(/\/webtoon\/([^/?#]+)(?:\/([0-9.-]+))?$/);
          if (/\/webtoon-listesi\?/i.test(u) && search) {
            return fixtureResponse(/q=zzz/i.test(u) ? await fixture("search-empty.html") : search, 200, u);
          }
          if (m && m[2] && chapter) return fixtureResponse(chapter.replace(/endless-yearning\/1\b/g, `${m[1]}/${m[2]}`), 200, u);
          if (m && details) return fixtureResponse(details.replace(/endless-yearning/g, m[1]), 200, u);
        }
        if (slug === "mangaswan") {
          // MangaSwan: home, ?s= search, title pages, admin-ajax load-more
          // (series_grid / chapters) and chapter pages. Unknown titles are
          // checked through their title page, so every title has one.
          const home = await fixture("home.html");
          const adult = await fixture("details-adult.html");
          if (/admin-ajax\.php$/i.test(u)) {
            return fixtureResponse(/type=series_grid/.test(String(options?.body ?? body ?? "")) ? await fixture("ajax-grid.json") : await fixture("ajax-chapters.json"));
          }
          if (/\/en\/\?s=/i.test(u) && search) return fixtureResponse(search);
          if (/\/en\/$/i.test(u) && home) return fixtureResponse(home);
          if (/\/fixture-alpha\/fixture-alpha-chapter-[\d-]+\.html$/i.test(u) && chapter) return fixtureResponse(chapter);
          if (/\/manga\/fixture-adult\.html$/i.test(u) && adult) return fixtureResponse(adult);
          if (details) return fixtureResponse(details);
        }
        if (slug === "mangaclub") {
          // MangaClub: home, ?s= search, title pages, admin-ajax load-more
          // (series_grid / chapters) and chapter pages. Unknown titles are
          // checked through their title page, so every title has one.
          const home = await fixture("home.html");
          const adult = await fixture("details-adult.html");
          if (/admin-ajax\.php$/i.test(u)) {
            return fixtureResponse(/type=series_grid/.test(String(options?.body ?? body ?? "")) ? await fixture("ajax-grid.json") : await fixture("ajax-chapters.json"));
          }
          if (/\/de\/\?s=/i.test(u) && search) return fixtureResponse(search);
          if (/\/de\/$/i.test(u) && home) return fixtureResponse(home);
          if (/\/fixture-alpha\/fixture-alpha-kapitel-[\d-]+\.html$/i.test(u) && chapter) return fixtureResponse(chapter);
          if (/\/manga\/fixture-adult\.html$/i.test(u) && adult) return fixtureResponse(adult);
          if (details) return fixtureResponse(details);
        }
        if (slug === "manhuapan") {
          // ManhuaPan: SvelteKit "<page>/__data.json" twins. Root = home data,
          // /<slug>/__data.json = title + chapter list, /<slug>/<chapter>/__data.json = page paths.
          // The fixtures describe "naruto"; rewrite them for whichever reviewed title is asked.
          const decode = (nodes) => {
            const resolve = (i) => {
              const v = nodes[i];
              if (Array.isArray(v)) return v.map((x) => (Number.isInteger(x) && x >= 0 ? resolve(x) : x));
              if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, Number.isInteger(x) && x >= 0 ? resolve(x) : x]));
              return v;
            };
            return resolve(0);
          };
          const encode = (root) => {
            const nodes = [];
            const add = (v) => {
              if (v && typeof v === "object") {
                const i = nodes.push(null) - 1;
                nodes[i] = Array.isArray(v) ? v.map(add) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, add(x)]));
                return i;
              }
              return nodes.push(v) - 1;
            };
            add(root);
            return nodes;
          };
          const respond = (text, rewrite) => {
            const json = JSON.parse(text);
            const data = decode(json.nodes[1].data);
            rewrite(data);
            json.nodes[1].data = encode(data);
            return fixtureResponse(JSON.stringify(json), 200, u);
          };
          const entries = [...readFileSync(path.join(root, "modules", slug, "index.js"), "utf8").matchAll(/\["([^"]+)",(\d+),"([^"]+)","[^"]*"(?:,[01])?\]/g)];
          const entryFor = (s) => entries.find((m) => decodeURIComponent(s) === m[1]);
          if (/^https:\/\/img\.fzacg\.com\//i.test(u)) return fixtureResponse("", 206, u);
          if (/^https:\/\/www\.manhuapan\.com\/__data\.json$/i.test(u) && home) return fixtureResponse(home, 200, u);
          let m = u.match(/^https:\/\/www\.manhuapan\.com\/([^/]+)\/([^/]+)\/__data\.json$/i);
          if (m && chapter && entryFor(m[1])) return respond(chapter, (d) => { d.comicTitle = entryFor(m[1])[3]; });
          m = u.match(/^https:\/\/www\.manhuapan\.com\/([^/]+)\/__data\.json$/i);
          if (m && details && entryFor(m[1])) {
            const e = entryFor(m[1]);
            return respond(details, (d) => {
              d.mhinfo.id = Number(e[2]); d.mhinfo.title = e[3]; d.mhinfo.url = e[1];
              for (const c of d.mhlist) if (c.cid === 1) c.cid = Number(e[2]);
            });
          }
        }
        if (slug === "mangadoom") {
          // MangaDoom: /advanced-search, /popular-manga, /latest-chapters,
          // /<slug>/<chapter>/1 (page images) and /<slug> (title page).
          // Every listed title is gated through its title page, so
          // fixture-adult and fixture-beta get their own title pages.
          const adult = await fixture("details-adult.html");
          const beta = await fixture("details-beta.html");
          const popular = await fixture("popular.html");
          const latest = await fixture("latest.html");
          if (/\/advanced-search\?/i.test(u) && search) return fixtureResponse(search);
          if (/\/popular-manga/i.test(u) && popular) return fixtureResponse(popular);
          if (/\/latest-chapters/i.test(u) && latest) return fixtureResponse(latest);
          if (/\/[^/]+\/[^/]+\/1$/i.test(u) && chapter) return fixtureResponse(chapter);
          if (/\/fixture-adult$/i.test(u) && adult) return fixtureResponse(adult);
          if (/\/fixture-beta$/i.test(u) && beta) return fixtureResponse(beta);
          if (details) return fixtureResponse(details);
        }
        if (slug === "madara-scans") {
          // Madara Scans: listings, search, the title page and reader pages.
          if (/[?&]s=/i.test(u) && search) return fixtureResponse(search, 200, u);
          if (/order/i.test(u) && (await fixture("listing.html"))) return fixtureResponse(await fixture("listing.html"), 200, u);
          if (/fixture-alpha-chapter-/i.test(u) && chapter) return fixtureResponse(chapter, 200, u);
          if (/fixture-adult|fixture-untagged/i.test(u)) return fixtureResponse(await fixture("details-adult.html"), 200, u);
          if (details) return fixtureResponse(details, 200, u);
        }
        if (slug === "lelscan-vf") {
          // Lelscan-VF: home, catalogue/search, the title page and reader pages.
          if (/\/manga\/fixture-alpha\/[0-9.]+$/i.test(u) && chapter) return fixtureResponse(chapter, 200, u);
          if (/\/manga\/fixture-alpha$/i.test(u) && details) return fixtureResponse(details, 200, u);
          if (/fixture-adult|fixture-untagged/i.test(u)) return fixtureResponse(await fixture("details-adult.html"), 200, u);
          if (/\/manga(?:\?|$)/i.test(u)) return fixtureResponse(await fixture("listing.html"), 200, u);
          if (/\/\?page=/i.test(u)) return fixtureResponse(await fixture("older.html"), 200, u);
          return fixtureResponse(await fixture("home.html"), 200, u);
        }
        if (slug === "lagoon-scans") {
          // Lagoon Scans: listings, search, the title page and reader pages.
          if (/[?&]s=/i.test(u) && search) return fixtureResponse(search, 200, u);
          if (/order/i.test(u) && (await fixture("listing.html"))) return fixtureResponse(await fixture("listing.html"), 200, u);
          if (/fixture-alpha-chapter-/i.test(u) && chapter) return fixtureResponse(chapter, 200, u);
          if (/fixture-adult|fixture-untagged/i.test(u)) return fixtureResponse(await fixture("details-adult.html"), 200, u);
          if (details) return fixtureResponse(details, 200, u);
        }
        if (slug === "toongrab") {
          // ToonGrab: browse listings and search, the title page and reader pages.
          const number = (u.match(/\/chapter-([0-9.]+)$/) || [])[1];
          if (/\/browse/i.test(u) && (await fixture("listing.html"))) return fixtureResponse(await fixture("listing.html"), 200, u);
          if (number && chapter) return fixtureResponse(chapter.split('\\"chapterNumber\\":21,\\"title').join(`\\"chapterNumber\\":${number},\\"title`), 200, u);
          if (details) return fixtureResponse(details, 200, u);
        }
        if (slug === "sing-manga") {
          // SingManga: listings, search, the title page and reader pages.
          if (/[?]/.test(u)) return fixtureResponse(await fixture("listing.html"), 200, u);
          if (/\/manga\/fixture-alpha\/$/i.test(u) && details) return fixtureResponse(details, 200, u);
          if (/fixture-adult|fixture-untagged/i.test(u)) return fixtureResponse(await fixture("details-adult.html"), 200, u);
          if (/\/fixture-alpha-[0-9]/i.test(u) && chapter) return fixtureResponse(chapter, 200, u);
        }
        if (slug === "tritinia-scans") {
          // Tritinia Scans: listings, search, the title page, the AJAX chapter list and reader pages.
          if (/[?&]s=/i.test(u) && search) return fixtureResponse(search, 200, u);
          if (/order/i.test(u) && (await fixture("listing.html"))) return fixtureResponse(await fixture("listing.html"), 200, u);
          if (/ajax.chapters/i.test(u) && (await fixture("chapters.html"))) return fixtureResponse(await fixture("chapters.html"), 200, u);
          if (/fixture-alpha.ch-/i.test(u) && chapter) return fixtureResponse(chapter, 200, u);
          if (/fixture-adult|fixture-untagged/i.test(u)) return fixtureResponse(await fixture("details-adult.html"), 200, u);
          if (details) return fixtureResponse(details, 200, u);
        }
        if (slug === "in-manga") {
          // In-Manga: /search-index.json (search), /latest/ (tiles), /<slug>/ (title page with
          // genres + chapter list), /<slug>-<chapter>/ (page images). fixture-adult is the
          // mature-tagged title page.
          const adult = await fixture("details-adult.html");
          const latest = await fixture("latest.html");
          const index = await fixture("search-index.json");
          if (/\/search-index\.json$/i.test(u) && index) return fixtureResponse(index, 200, u);
          if (/\/latest\//i.test(u) && latest) return fixtureResponse(latest, 200, u);
          if (/\/star-embracing-swordmaster\/$/i.test(u) && adult) return fixtureResponse(adult, 200, u);
          if (/%E0%B8%95%E0%B8%AD%E0%B8%99/i.test(u) && chapter) return fixtureResponse(chapter, 200, u);
          if (details) return fixtureResponse(details, 200, u);
        }
        if (slug === "truyenqq") {
          // TruyenQQ: POST quick search, /tim-kiem-nang-cao feeds (server-side
          // genre exclusion + card tags), chapter pages and /truyen-tranh/<slug>-<id>
          // title pages (unknown listed titles are checked on their own page).
          const feed = await fixture("feed.html");
          const adult = await fixture("details-adult.html");
          if (/\/frontend\/search\/search$/i.test(u) && search) return fixtureResponse(search);
          if (/\/tim-kiem-nang-cao/i.test(u) && feed) return fixtureResponse(feed);
          if (/-chap-\d/i.test(u) && chapter) return fixtureResponse(chapter);
          if (/fixture-(?:adult|tagged)-\d+$/i.test(u) && adult) return fixtureResponse(adult);
          if (details) return fixtureResponse(details);
        }
        if (slug === "ichi-the-witch") {
          if (/\/chapter\//i.test(u) && chapter) return fixtureResponse(chapter, 200, u);
          if (details) return fixtureResponse(details, 200, u);
        }
        if (slug === "bleach") {
          // The fixtures describe the main series; serve them under whichever listed series or chapter is requested.
          const key = new URL(u).pathname.split("/")[2];
          if (/\/chapters\//.test(u) && chapter) return fixtureResponse(chapter.replace(/(data-current-chapter-id=")[^"]*/, `$1${key}`), 200, u);
          if (details) return fixtureResponse(details.replace(/(data-series-id=")[^"]*/, `$1${key}`), 200, u);
        }
        if (slug === "jujutsu-kaisen") {
          // The fixtures describe the main series; serve them under whichever listed series or chapter is requested.
          const key = new URL(u).pathname.split("/")[2];
          if (/\/chapters\//.test(u) && chapter) return fixtureResponse(chapter.replace(/(data-current-chapter-id=")[^"]*/, `$1${key}`), 200, u);
          if (details) return fixtureResponse(details.replace(/(data-series-id=")[^"]*/, `$1${key}`), 200, u);
        }
        if (slug === "sakamoto-days") {
          if (/\/chapter\//i.test(u) && chapter) return fixtureResponse(chapter, 200, u);
          if (details) return fixtureResponse(details, 200, u);
        }
        if (slug === "one-punch-man") {
          if (/\/chapter\//i.test(u) && chapter) return fixtureResponse(chapter, 200, u);
          if (details) return fixtureResponse(details, 200, u);
        }
        if (slug === "openlibrary") {
          // Open Library: /search.json (listing, ia:"<id>" lookups), /works/<id>.json
          // (description), then archive.org advancedsearch + /metadata/<id>.
          const olJSON = async (name, status = 200) => fixtureResponse(await fixture(name), status, u);
          if (/openlibrary\.org\/search\.json/.test(u)) {
            const q = decodeURIComponent((u.match(/[?&]q=([^&]*)/) || [])[1] || "");
            if (/ia:"adventureofsherl0000unse"/.test(q)) return olJSON("lookup-sherlock.json");
            if (/ia:"quietgardens0000writ"/.test(q)) return olJSON("lookup-adult.json");
            if (/ia:"/.test(q)) return olJSON("search-empty.json");
            return olJSON(/zzzz/.test(q) ? "search-empty.json" : "search.json");
          }
          if (/openlibrary\.org\/works\/OL262421W\.json/.test(u)) return olJSON("work.json");
          if (/archive\.org\/advancedsearch\.php/.test(u)) return olJSON("ia-available.json");
          if (/archive\.org\/metadata\/adventureofsherl0000unse/.test(u)) return olJSON("ia-metadata.json");
          return fixtureResponse("not found", 404, u);
        }
        if (slug === "gutenberg") {
          // Project Gutenberg OPDS: bookshelf/subject feeds feed the adult
          // blocklist, search.opds lists books and /ebooks/<id>.opds is the
          // per-book catalogue record.
          if (/\/ebooks\/bookshelf\/(?:703|33)\.opds/i.test(u)) return fixtureResponse(await fixture(/start_index=26/.test(u) ? "shelf-page-2.xml" : "shelf-page-1.xml"), 200, u);
          if (/\/ebooks\/subject\/\d+\.opds/i.test(u)) return fixtureResponse(await fixture("subject.xml"), 200, u);
          if (/\/ebooks\/search\.opds\//i.test(u)) return fixtureResponse(await fixture("search.xml"), 200, u);
          if (/\/ebooks\/\d+\.opds$/i.test(u)) return fixtureResponse((await fixture("details.xml")).replaceAll("90001", (u.match(/\/ebooks\/(\d+)\.opds$/) || [])[1]), 200, u);
        }
        if (slug === "librivox") {
          // LibriVox fetchBook hits api/feed/audiobooks/?...&id=<n>; the
          // catalogue calls use limit/offset, searches use /advanced_search,
          // and slug book pages resolve their /rss/<id> link first.
          const bookPage = await fixture("page.html");
          const bookPage2 = await fixture("page-2.html");
          if (/\/fixture-audio-book\/?$/.test(u) && bookPage) return fixtureResponse(bookPage);
          if (/\/second-fixture-audio-book\/?$/.test(u) && bookPage2) return fixtureResponse(bookPage2);
          if (/advanced_search/i.test(u) && search) return fixtureResponse(search);
          if (/[?&]id=\d+/.test(u) && details) return fixtureResponse(details);
          if (home) return fixtureResponse(home);
        }
        if (slug === "fulllengthaudiobooks") {
          // WordPress REST API: /posts/<id> is a single post, /posts?... a listing.
          const single = /\/wp-json\/wp\/v2\/posts\/(\d+)/.exec(u);
          if (single) {
            const body = await fixture(single[1] === "103" ? "details-excluded.json" : "details.json");
            if (body) return fixtureResponse(body);
          }
          if (search) return fixtureResponse(search);
        }
        if (slug === "mangadex-es") {
          // MangaDex is a JSON API source: /manga for search and discovery,
          // /manga/<uuid> for details, /manga/<uuid>/feed for chapters and
          // /at-home/server/<uuid> for page images.
          if (/\/manga\/[0-9a-f-]{36}\/feed/i.test(u) && chapterList) return fixtureResponse(chapterList);
          if (/\/manga\/[0-9a-f-]{36}(?:\?|$)/i.test(u) && details) return fixtureResponse(details);
          if (/\/manga\?/i.test(u) && search) return fixtureResponse(search);
          if (/\/at-home\/server\//i.test(u) && special.imagesJSON) return fixtureResponse(special.imagesJSON);
          if (search) return fixtureResponse(search);
        }
        if (slug === "wikiquote") {
          // Wikiquote: every call is the MediaWiki Action API; route by its parameters.
          const p = Object.fromEntries(new URL(u).searchParams);
          const wq = async (name) => fixtureResponse(await fixture(name), 200, u);
          if (p.generator === "search") return wq(p.gsrsearch.startsWith("intitle:") ? "search-title.json" : "search-text.json");
          if (p.generator === "categorymembers") return wq(p.gcmcontinue ? "members-page-2.json" : "members.json");
          if (p.action === "parse" && p.prop === "tocdata") return wq(p.page === "Fixture Stub" ? "toc-stub.json" : "toc-author.json");
          if (p.action === "parse") return wq(p.page === "Fixture Stub" ? "parse-stub.json" : ({ 1: "parse-intro.json", 4: "parse-misattributed.json" })[p.section] || "parse-early.json");
          if (p.action === "query" && p.titles) {
            const lookup = JSON.parse(await fixture("lookup.json"));
            const pages = p.titles.split("|").map((title) => lookup.query.pages.find((page) => page.title === title) || { ns: 0, title, missing: true });
            return fixtureResponse(JSON.stringify({ batchcomplete: true, query: { pages } }), 200, u);
          }
        }
        if (slug === "baka-tsuki") {
          // Baka-Tsuki: every call is the MediaWiki Action API; answered by the shared fake in fixtures/fake-api.mjs.
          const { fakeApi } = await import(new URL("../modules/baka-tsuki/fixtures/fake-api.mjs", import.meta.url));
          return fixtureResponse(JSON.stringify(await fakeApi(u)));
        }
        if (slug === "wikisource") {
          // Wikisource: every call is the MediaWiki Action API; route by its parameters.
          const p = Object.fromEntries(new URL(u).searchParams);
          const lookup = JSON.parse(await fixture("lookup.json"));
          if (p.list === "search") return fixtureResponse(await fixture(p.srsearch.startsWith("intitle:") ? "search-title.json" : "search-text.json"));
          if (p.list === "categorymembers") return fixtureResponse(await fixture("members.json"));
          if (p.generator === "allpages") return fixtureResponse(await fixture(p.gapprefix === "Fixture Voyage/" ? "allpages-voyage.json" : "allpages-empty.json"));
          if (p.action === "parse") return fixtureResponse(await fixture("parse-chapter.json"));
          if (p.action === "query" && /links/.test(p.prop || "")) return fixtureResponse(await fixture("links.json"));
          if (p.action === "query" && p.prop === "revisions") return fixtureResponse(await fixture("wikitext-voyage.json"));
          if (p.action === "query" && p.titles) {
            const pages = p.titles.split("|").map((title) => lookup.query.pages.find((page) => page.title === title) || { ns: 0, title, missing: true });
            return fixtureResponse(JSON.stringify({ batchcomplete: true, query: { pages } }));
          }
        }
        if (slug === "inkora") {
          // Inkora serves its catalogue from the spacely.tech JSON API:
          // /manhwa/inkora/search + /advanced-search for lists, /manhwa/index/
          // info/<id> for details + the site's chapter list, /manhwa/index/
          // read/<chapterId> for page images.
          if (/\/manhwa\/index\/read\//i.test(u) && special.imagesJSON) return fixtureResponse(special.imagesJSON);
          if (/\/manhwa\/index\/info\//i.test(u) && details) return fixtureResponse(details);
          if (/\/advanced-search\?/i.test(u) && home) return fixtureResponse(home);
          if (/\/manhwa\/inkora\/search\?/i.test(u) && search) return fixtureResponse(search);
          if (search) return fixtureResponse(search);
        }
        // WeebCentral uses /series/<id> for details and
        // /series/<id>/full-chapter-list for chapters. Resolve the more
        // specific chapter route first so the generic fixture runner exercises
        // the same contract as the dedicated module tests.
        if (/full-chapter-list/i.test(u) && chapterList) return fixtureResponse(chapterList);
        if ((/chapter|images|at-home|pages|token/i.test(u) || /\/manga\/[^/]+\/c\d+/i.test(u)) && chapter) return fixtureResponse(chapter);
        if (/details|manga\/|title\/|\/series\//i.test(u) && details) return fixtureResponse(details);
        if (!home) throw new Error(`No fixtures available for ${slug}`);
        return fixtureResponse(home);
      },
      pagev2: async (task) => {
        calls.push({ kind: "pagev2", url: String(task.url) });
        if (slug === "comix") {
          const u = String(task.url);
          let payload = null;
          if (/\/browse\?/.test(u) && search) payload = search;
          else if (/\/title\/fx123-fixture-alpha\/\d+-chapter-/i.test(u) && sourcePages) payload = sourcePages;
          else if (/\/title\/fx123-fixture-alpha(?:\?|$)/i.test(u) && chapterList) payload = chapterList;
          if (payload) {
            return {
              finalURL: u,
              title: "",
              html: null,
              cookies: {},
              events: [],
              evaluatedData: typeof payload === "string" ? payload : JSON.stringify(payload),
            };
          }
        }
        if (slug === "mangafire") {
          const { pathname } = new URL(String(task.url));
          let payload = null;
          if (pathname === "/browse") payload = search;
          else if (pathname.includes("/chapter/")) payload = sourcePages;
          else if (task.actionScript.includes("readTitlePage")) payload = details;
          else payload = await fixture(task.actionScript.includes('"oldestFirst":true') ? "chapters-page-2.json" : "chapters-page-1.json");
          if (payload) {
            return {
              finalURL: String(task.url),
              title: "",
              html: null,
              cookies: {},
              events: [],
              evaluatedData: `{"ok":true,"value":${payload}}`,
            };
          }
        }
        throw new Error("Fixture mode does not implement pagev2 for this module.");
      },
      reportProgress: async (payload) => {
        lifecycle.push({ at: Date.now(), kind: "reportProgress", payload: payload ?? null });
        return { ok: true };
      },
    };
  } else {
    const cookieJar = createCookieJar("mangaball.net");
    bridges = {
      fetchv2: (url, headers, method, body, options = {}) => {
        calls.push({ kind: "fetchv2", url: String(url) });
        // MangaBall must work even when the app's native cookie store does not
        // implicitly attach cookies to a request. Its module now propagates the
        // session cookie explicitly, so exercise that stricter bridge here.
        return networkResponse(url, headers, method, body, {
          ...options,
          cookieJar,
          implicitCookies: false,
        });
      },
      pagev2: async (task) => {
        calls.push({ kind: "pagev2", url: String(task && task.url) });
        const response = await networkResponse(task.url, task.headers || {}, "GET", null, {
          followRedirects: true,
          maxBytesHint: task.maxResponseCharacters || 1_000_000,
          timeoutMilliseconds: task.timeoutMilliseconds,
        });
        if (!response.ok || response.bodyDropped) {
          throw new Error(`pagev2 failed for ${task.url}`);
        }
        return {
          finalURL: response.finalUrl,
          title: "",
          html: task.includeHTML ? response.body : null,
          events: [],
          cookies: {},
          evaluatedData: response.body,
        };
      },
      reportProgress: async (payload) => {
        lifecycle.push({ at: Date.now(), kind: "reportProgress", payload: payload ?? null });
        return { ok: true };
      },
    };
  }

  const context = vm.createContext({
    URL,
    URLSearchParams,
    TextDecoder,
    TextEncoder,
    console,
    setTimeout,
    clearTimeout,
    ...bridges,
  });
  context.globalThis = context;
  new vm.Script(source, { filename: `modules/${slug}/index.js` }).runInContext(context);
  assert.equal(typeof context.SynthetiqModule, "object", `${slug} must export SynthetiqModule`);
  return { module: context.SynthetiqModule, calls, lifecycle };
}

function pickTerminal(module) {
  if (typeof module.extractImages === "function") return "images";
  if (typeof module.extractText === "function") return "text";
  if (typeof module.extractResources === "function") return "resources";
  if (typeof module.extractAudio === "function") return "audio";
  return null;
}

function summarizeItem(item) {
  if (!item || typeof item !== "object") return { ok: false, reason: "missing item" };
  const id = item.id || item.href || item.url;
  const title = item.title || item.name;
  if (!id || !title) return { ok: false, reason: "missing id/title" };
  return {
    ok: true,
    id: String(id).slice(0, 120),
    title: String(title).slice(0, 80),
    image: item.image ? String(item.image).slice(0, 120) : null,
  };
}

async function timed(fn) {
  const started = Date.now();
  try {
    const value = await fn();
    return { ok: true, value, durationMs: Date.now() - started, error: null };
  } catch (error) {
    return {
      ok: false,
      value: null,
      durationMs: Date.now() - started,
      error: String(error && error.message ? error.message : error),
    };
  }
}

async function testModule(slug, mode, indexEntry, activeQuery = query) {
  const started = Date.now();
  const manifest = await loadManifest(slug);
  const report = {
    module: slug,
    moduleID: indexEntry?.id || manifest?.id || slug,
    name: indexEntry?.name || manifest?.name || slug,
    version: indexEntry?.version || manifest?.version || null,
    contentType: indexEntry?.contentType || manifest?.contentType || null,
    releaseTrack: indexEntry?.releaseTrack || manifest?.releaseTrack || null,
    mode,
    passed: false,
    stages: {},
    timingsMs: {},
    lifecycle: [],
    error: null,
    durationMs: 0,
  };

  try {
    const loadResult = await timed(() => createRuntime(slug, mode));
    report.timingsMs.load = loadResult.durationMs;
    if (!loadResult.ok) throw new Error(loadResult.error);
    const { module, calls, lifecycle } = loadResult.value;
    report.lifecycle = lifecycle;
    report.stages.load = {
      ok: true,
      durationMs: loadResult.durationMs,
      handlers: Object.keys(module),
      terminal: pickTerminal(module),
    };

    // Discovery and search are independent contracts. A healthy home feed must
    // never hide a broken requested query (the old tester did exactly that).
    if (!skipDiscovery && typeof module.discoveryHome === "function") {
      const homeResult = await timed(() => module.discoveryHome());
      report.timingsMs.discoveryHome = homeResult.durationMs;
      if (homeResult.ok) {
        const home = homeResult.value;
        const sections = home && Array.isArray(home.sections) ? home.sections : [];
        const popular =
          sections.find((s) => /popular|trending/i.test(`${s.id || ""} ${s.title || ""}`)) || sections[0];
        const discoveryPage = {
          items: (popular && popular.items) || [],
          hasMore: false,
        };
        report.stages.discoveryHome = {
          ok: discoveryPage.items.length > 0,
          durationMs: homeResult.durationMs,
          sections: sections.map((s) => ({ id: s.id, title: s.title, count: (s.items || []).length })),
        };
      } else {
        report.stages.discoveryHome = {
          ok: false,
          durationMs: homeResult.durationMs,
          error: homeResult.error,
        };
      }
      assert.equal(report.stages.discoveryHome.ok, true, report.stages.discoveryHome.error || "discoveryHome returned no items");
    }

    const effectiveQuery = includeTags.length || excludeTags.length || publicationStatus
      ? { text: activeQuery === "*" ? "" : activeQuery, tags: includeTags, excludeTags, status: publicationStatus }
      : activeQuery;
    const searchResult = await timed(() => module.searchResults(effectiveQuery, 1));
    report.timingsMs.searchResults = searchResult.durationMs;
    if (!searchResult.ok) throw new Error(searchResult.error);
    const page = searchResult.value;
    report.stages.searchResults = {
      ok: Array.isArray(page.items) && page.items.length > 0,
      durationMs: searchResult.durationMs,
      count: Array.isArray(page.items) ? page.items.length : 0,
      hasMore: !!page.hasMore,
      query: effectiveQuery,
      expectedTitle: expectedTitle || null,
      sample: (page.items || []).slice(0, 3).map(summarizeItem),
    };
    assert.ok(page.items && page.items.length > 0, "search/discovery returned no items");

    const paginationItems = [...page.items];
    const paginationSeen = new Set(page.items.map((item) => String(item.id || item.href || item.url)));
    let paginationHasMore = !!page.hasMore;
    for (let requestedPage = 2; requestedPage <= paginationPages && paginationHasMore; requestedPage += 1) {
      const next = await module.searchResults(effectiveQuery, requestedPage);
      assert.ok(Array.isArray(next.items) && next.items.length > 0, `page ${requestedPage} was empty while hasMore was true`);
      for (const item of next.items) {
        const identity = String(item.id || item.href || item.url);
        assert.ok(identity, `page ${requestedPage} returned an item without identity`);
        assert.equal(paginationSeen.has(identity), false, `page ${requestedPage} repeated ${identity}`);
        paginationSeen.add(identity);
        paginationItems.push(item);
      }
      paginationHasMore = !!next.hasMore;
    }
    report.stages.pagination = {
      ok: true,
      requestedPages: paginationPages,
      uniqueItems: paginationItems.length,
      hasMore: paginationHasMore,
    };

    const candidateLimit = Math.max(itemLimit, 8);
    const searchCandidates = page.items.slice(0, candidateLimit);
    const normalizedExpectedTitle = expectedTitle.toLowerCase();
    const candidates = expectedTitle
      ? searchCandidates.filter((item) => String(item.title || item.name || "").toLowerCase().includes(normalizedExpectedTitle))
      : searchCandidates;
    report.stages.searchResults.expectedCandidateCount = candidates.length;
    if (expectedTitle) {
      assert.ok(candidates.length > 0, `search returned no displayed result matching ${expectedTitle}`);
    }
    const detailsResults = [];
    const chapterAttempts = [];
    let details = null;
    let chapters = [];
    let terminalReport = null;
    let lastError = null;
    let detailsMs = 0;
    let chaptersMs = 0;
    let terminalMs = 0;

    for (const item of candidates) {
      try {
        const dResult = await timed(() => module.extractDetails(item.id || item.href || item.url));
        detailsMs += dResult.durationMs;
        if (!dResult.ok) throw new Error(dResult.error);
        const d = dResult.value;
        assert.ok(d && (d.title || d.name), "details missing title");
        if (expectedTitle) {
          assert.ok(
            String(d.title || d.name).toLowerCase().includes(expectedTitle.toLowerCase()),
            `resolved ${d.title || d.name} instead of ${expectedTitle}`,
          );
        }
        const detailGenres = Array.isArray(d.genres) ? d.genres.map((value) => String(value).toLowerCase()) : [];
        for (const tag of includeTags) {
          assert.ok(detailGenres.includes(tag.toLowerCase()), `details did not preserve required tag ${tag}`);
        }
        for (const tag of excludeTags) {
          assert.equal(detailGenres.includes(tag.toLowerCase()), false, `details contained excluded tag ${tag}`);
        }
        detailsResults.push({ ok: true, id: item.id, title: d.title || d.name, durationMs: dResult.durationMs });

        let itemChapters = [];
        if (typeof module.extractChapters === "function") {
          const cResult = await timed(() => module.extractChapters(d.id || d.href || d.url || item.id));
          chaptersMs += cResult.durationMs;
          if (!cResult.ok) throw new Error(cResult.error);
          itemChapters = cResult.value;
          assert.ok(Array.isArray(itemChapters) && itemChapters.length > 0, "empty chapters");
          chapterAttempts.push({ ok: true, id: item.id, count: itemChapters.length, durationMs: cResult.durationMs });
        } else {
          chapterAttempts.push({ ok: true, id: item.id, skipped: true });
        }

        const terminal = pickTerminal(module);
        if (terminal === "images") {
          const proofChapters = [itemChapters[0], itemChapters[itemChapters.length - 1]]
            .filter(Boolean)
            .filter((chapter, index, values) => values.findIndex((value) => value.id === chapter.id) === index);
          const chapterProofs = [];
          for (const chapter of proofChapters) {
            const pResult = await timed(() => module.extractImages(chapter.id || chapter.href || chapter.url));
            terminalMs += pResult.durationMs;
            if (!pResult.ok) throw new Error(pResult.error);
            const pages = pResult.value;
            assert.ok(Array.isArray(pages) && pages.length > 0, `no page images for ${chapter.title || chapter.id}`);
            const urls = pages.map((p) => (typeof p === "string" ? p : p && p.url)).filter(Boolean);
            assert.ok(urls.every((u) => String(u).startsWith("https://")), "non-HTTPS page image");

            let deliveries = [];
            if (mode === "live") {
              const sampleIndexes = [...new Set([0, Math.floor((pages.length - 1) / 2), pages.length - 1])];
              deliveries = await Promise.all(sampleIndexes.map(async (index) => {
                const page = pages[index];
                const url = typeof page === "string" ? page : page.url;
                const headers = typeof page === "string" ? {} : (page.headers || {});
                const parsedURL = new URL(url);
                assert.ok(
                  isAllowedHost(parsedURL.hostname, manifest.allowedHosts),
                  `image host is not declared by manifest: ${parsedURL.hostname}`
                );
                const imageResult = await timed(() => networkResponse(
                  url,
                  headers,
                  "GET",
                  null,
                  { timeoutMilliseconds: manifest.limits?.timeoutMilliseconds, maxBytesHint: manifest.limits?.maxResponseBytes }
                ));
                if (!imageResult.ok) throw new Error(imageResult.error);
                const image = imageResult.value;
                assert.ok(image.ok, `page ${index + 1} returned HTTP ${image.status}`);
                assert.ok(image.bodyBytes > 0, `page ${index + 1} response was empty`);
                assert.ok(looksLikeImage(image), `page ${index + 1} did not look like an image (${image.contentType || "unknown content type"})`);
                return {
                  ok: true,
                  page: index + 1,
                  durationMs: imageResult.durationMs,
                  status: image.status,
                  contentType: image.contentType || null,
                  bytes: image.bodyBytes,
                  host: parsedURL.hostname,
                };
              }));
            }
            chapterProofs.push({
              id: chapter.id || chapter.href || chapter.url,
              title: chapter.title || null,
              count: pages.length,
              first: String(urls[0]).slice(0, 140),
              durationMs: pResult.durationMs,
              deliveries,
            });
          }

          terminalReport = {
            kind: "images",
            ok: chapterProofs.length > 0,
            durationMs: chapterProofs.reduce((sum, proof) => sum + proof.durationMs, 0),
            count: chapterProofs[0]?.count || 0,
            first: chapterProofs[0]?.first || null,
            title: d.title || d.name,
            chapters: chapterProofs,
            deliveries: chapterProofs.flatMap((proof) => proof.deliveries),
          };
        } else if (terminal === "text") {
          const section = itemChapters[0];
          const tResult = await timed(() => module.extractText(section.id || section.href || section.url));
          terminalMs += tResult.durationMs;
          if (!tResult.ok) throw new Error(tResult.error);
          const text = tResult.value;
          const content = typeof text === "string" ? text : text && (text.content || text.text || text.html);
          assert.ok(content && String(content).length > 0, "empty text");
          terminalReport = {
            kind: "text",
            ok: true,
            durationMs: tResult.durationMs,
            bytes: Buffer.byteLength(String(content)),
            title: d.title || d.name,
          };
        } else if (terminal === "resources") {
          const rResult = await timed(() => module.extractResources(d.id || d.href || d.url));
          terminalMs += rResult.durationMs;
          if (!rResult.ok) throw new Error(rResult.error);
          const resources = rResult.value;
          assert.ok(Array.isArray(resources) && resources.length > 0, "no publication resources");
          terminalReport = {
            kind: "resources",
            ok: true,
            durationMs: rResult.durationMs,
            count: resources.length,
            formats: resources.map((r) => r.format || r.type).filter(Boolean),
            title: d.title || d.name,
          };
        } else if (terminal === "audio") {
          const trackChapter = itemChapters[0];
          const aResult = await timed(() => module.extractAudio(trackChapter.id || trackChapter.href || trackChapter.url));
          terminalMs += aResult.durationMs;
          if (!aResult.ok) throw new Error(aResult.error);
          const audio = aResult.value;
          const tracks = Array.isArray(audio)
            ? audio
            : (audio && (audio.tracks || audio.resources || audio.items)) || [];
          assert.ok(tracks.length > 0, "no playable audio tracks");
          const firstTrack = tracks[0];
          const trackURL = typeof firstTrack === "string" ? firstTrack : firstTrack && firstTrack.url;
          assert.ok(trackURL && String(trackURL).startsWith("https://"), "audio track URL must be HTTPS");

          let deliveries = [];
          if (mode === "live") {
            const parsedTrackURL = new URL(trackURL);
            assert.ok(
              isAllowedHost(parsedTrackURL.hostname, manifest.allowedHosts),
              `audio host is not declared by manifest: ${parsedTrackURL.hostname}`
            );
            const audioResult = await timed(() => networkResponse(
              trackURL,
              { ...(firstTrack && firstTrack.headers || {}), Range: "bytes=0-2047" },
              "GET",
              null,
              { timeoutMilliseconds: manifest.limits?.timeoutMilliseconds, maxBytesHint: manifest.limits?.maxResponseBytes }
            ));
            if (!audioResult.ok) throw new Error(audioResult.error);
            const track = audioResult.value;
            assert.ok(track.ok, `audio track returned HTTP ${track.status}`);
            assert.ok(track.status === 200 || track.status === 206, `audio track returned unexpected HTTP ${track.status}`);
            assert.ok(track.bodyBytes > 0, "audio track response was empty");
            assert.ok(looksLikeAudio(track), `audio track did not look like audio (${track.contentType || "unknown content type"})`);
            deliveries = [{
              ok: true,
              status: track.status,
              contentType: track.contentType || null,
              bytes: track.bodyBytes,
              host: parsedTrackURL.hostname,
            }];
          }

          terminalReport = {
            kind: "audio",
            ok: true,
            durationMs: aResult.durationMs,
            count: tracks.length,
            first: String(trackURL).slice(0, 140),
            title: d.title || d.name,
            deliveries,
          };
        } else {
          throw new Error("Module has no terminal content handler");
        }

        details = d;
        chapters = itemChapters;
        break;
      } catch (error) {
        lastError = String(error.message || error);
        detailsResults.push({ ok: false, id: item.id, error: lastError });
        chapterAttempts.push({ ok: false, id: item.id, error: lastError });
      }
    }

    report.timingsMs.extractDetails = detailsMs;
    report.timingsMs.extractChapters = chaptersMs;
    report.timingsMs.terminal = terminalMs;

    report.stages.extractDetails = {
      ok: detailsResults.some((r) => r.ok),
      durationMs: detailsMs,
      tried: detailsResults.length,
      results: detailsResults,
    };
    report.stages.extractChapters = {
      ok: chapters.length > 0 || chapterAttempts.some((a) => a.skipped),
      durationMs: chaptersMs,
      count: chapters.length,
      attempts: chapterAttempts,
      sample: chapters.slice(0, 3).map((c) => ({
        id: String(c.id || c.href || "").slice(0, 120),
        title: c.title || c.name || null,
        number: c.number ?? null,
      })),
    };
    if (terminalReport) {
      const stageName = `extract${terminalReport.kind[0].toUpperCase()}${terminalReport.kind.slice(1)}`;
      report.stages[stageName] = terminalReport;
    }
    assert.ok(details && terminalReport, lastError || "no full read path succeeded");

    report.stages.bridgeCalls = {
      fetchv2: calls.filter((c) => c.kind === "fetchv2").length,
      pagev2: calls.filter((c) => c.kind === "pagev2").length,
    };
    report.stages.lifecycle = {
      ok: true,
      progressEvents: lifecycle.filter((e) => e.kind === "reportProgress").length,
      notes: lifecycle.length
        ? `Module emitted ${lifecycle.length} progress event(s) via reportProgress.`
        : "No reportProgress lifecycle events during this run.",
    };
    report.passed = true;
  } catch (error) {
    report.passed = false;
    report.error = String(error && error.stack ? error.stack : error);
  }

  report.durationMs = Date.now() - started;
  report.timingsMs.total = report.durationMs;
  return report;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function stageStatus(stage) {
  if (!stage) return "skip";
  return stage.ok ? "pass" : "fail";
}

function renderHTML(summary) {
  const rows = summary.reports
    .map((r) => {
      const stages = [
        "load",
        "discoveryHome",
        "searchResults",
        "extractDetails",
        "extractChapters",
        "extractImages",
        "extractText",
        "extractResources",
      ];
      const stageCells = stages
        .map((name) => {
          const st = r.stages[name];
          if (!st) return `<td class="skip">—</td>`;
          const label = st.ok ? "OK" : "FAIL";
          const ms = st.durationMs != null ? ` ${st.durationMs}ms` : "";
          return `<td class="${st.ok ? "pass" : "fail"}">${label}${ms}</td>`;
        })
        .join("");
      return `<tr class="${r.passed ? "pass-row" : "fail-row"}">
        <td><strong>${escapeHtml(r.name || r.module)}</strong><br><code>${escapeHtml(r.module)}</code></td>
        <td>${escapeHtml(r.version || "")}</td>
        <td>${escapeHtml(r.contentType || "")}</td>
        <td>${escapeHtml(r.releaseTrack || "")}</td>
        <td class="${r.passed ? "pass" : "fail"}">${r.passed ? "PASS" : "FAIL"}</td>
        <td>${r.durationMs}ms</td>
        ${stageCells}
        <td class="error">${escapeHtml(r.error ? r.error.split("\n")[0] : "")}</td>
      </tr>`;
    })
    .join("\n");

  const timingBars = summary.reports
    .map((r) => {
      const total = Math.max(1, r.durationMs || 1);
      const parts = Object.entries(r.timingsMs || {})
        .filter(([k]) => k !== "total")
        .map(([k, v]) => {
          const pct = Math.max(2, Math.round((Number(v) / total) * 100));
          return `<div class="bar-seg" style="width:${pct}%" title="${escapeHtml(k)}: ${v}ms">${escapeHtml(k)}</div>`;
        })
        .join("");
      return `<div class="timing-row"><div class="timing-label">${escapeHtml(r.module)}</div><div class="bar">${parts}</div><div class="timing-ms">${r.durationMs}ms</div></div>`;
    })
    .join("\n");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<title>Synthetiq Module Probe Report (app-shaped, Node vm)</title>
<style>
  :root { color-scheme: dark; --bg:#0b0d12; --card:#151a22; --text:#e8eef7; --muted:#9aa7b8; --pass:#3dd68c; --fail:#ff6b6b; --skip:#6b7280; --accent:#6ea8fe; }
  body { margin:0; font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif; background:var(--bg); color:var(--text); }
  header { padding:28px 32px; border-bottom:1px solid #243041; background:linear-gradient(180deg,#121826,#0b0d12); }
  h1 { margin:0 0 8px; font-size:28px; }
  .meta { color:var(--muted); font-size:14px; }
  .stats { display:flex; gap:16px; margin-top:16px; flex-wrap:wrap; }
  .stat { background:var(--card); border:1px solid #243041; border-radius:12px; padding:12px 16px; min-width:120px; }
  .stat strong { display:block; font-size:22px; }
  main { padding:24px 32px 48px; }
  table { width:100%; border-collapse:collapse; background:var(--card); border-radius:12px; overflow:hidden; }
  th, td { padding:10px 12px; border-bottom:1px solid #243041; text-align:left; font-size:13px; vertical-align:top; }
  th { background:#1b2330; color:var(--muted); font-weight:600; }
  .pass { color:var(--pass); font-weight:700; }
  .fail { color:var(--fail); font-weight:700; }
  .skip { color:var(--skip); }
  .error { color:#f5a97f; max-width:280px; word-break:break-word; }
  code { font-size:12px; color:var(--accent); }
  h2 { margin-top:32px; }
  .timing-row { display:grid; grid-template-columns:160px 1fr 80px; gap:10px; align-items:center; margin:8px 0; }
  .bar { display:flex; height:22px; background:#1b2330; border-radius:6px; overflow:hidden; }
  .bar-seg { background:linear-gradient(90deg,#3b82f6,#22c55e); color:#041018; font-size:10px; display:flex; align-items:center; justify-content:center; overflow:hidden; white-space:nowrap; }
  .timing-ms { text-align:right; color:var(--muted); font-variant-numeric:tabular-nums; }
  .lifecycle { background:var(--card); border:1px solid #243041; border-radius:12px; padding:16px; margin-top:12px; color:var(--muted); font-size:13px; }
</style>
</head>
<body>
<header>
  <h1>Synthetiq Module Probe Report</h1>
  <div class="meta">App-shaped Node vm probe — not a full iOS install/WebKit/library harness.</div>
  <div class="meta">Mode: <strong>${escapeHtml(summary.mode)}</strong> · Generated: ${escapeHtml(summary.generatedAt)} · Query: ${escapeHtml(summary.query)} · Item limit: ${summary.itemLimit}</div>
  <div class="stats">
    <div class="stat"><strong class="pass">${summary.passed}</strong>Passed</div>
    <div class="stat"><strong class="fail">${summary.failed}</strong>Failed</div>
    <div class="stat"><strong>${summary.total}</strong>Total</div>
    <div class="stat"><strong>${summary.totalDurationMs}ms</strong>Wall time</div>
  </div>
</header>
<main>
  <h2>Modules</h2>
  <table>
    <thead>
      <tr>
        <th>Module</th><th>Ver</th><th>Type</th><th>Track</th><th>Result</th><th>Total</th>
        <th>Load</th><th>Home</th><th>Search</th><th>Details</th><th>Chapters</th><th>Images</th><th>Text</th><th>Resources</th>
        <th>Error</th>
      </tr>
    </thead>
    <tbody>
      ${rows}
    </tbody>
  </table>

  <h2>Stage timings</h2>
  ${timingBars}

  <h2>Lifecycle notes</h2>
  <div class="lifecycle">
    ${summary.reports
      .map((r) => {
        const note = r.stages?.lifecycle?.notes || "—";
        return `<div><strong>${escapeHtml(r.module)}</strong>: ${escapeHtml(note)}</div>`;
      })
      .join("")}
  </div>

  <h2>How to re-run</h2>
  <div class="lifecycle">
    <code>npm run test:module:report</code> · fixtures: <code>npm run test:module:report:fixtures</code> · subset: <code>npm run test:module -- comicfury --report</code>
  </div>
</main>
</body>
</html>`;
}

const index = await loadIndex();
const indexBySlug = new Map(
  index.modules.map((entry) => {
    const parts = String(entry.manifest.path).split("/");
    return [parts[1], entry];
  }),
);
const allSlugs = [...indexBySlug.keys()];
const selected = positionals.length ? positionals : allSlugs;
const mode = useFixtures ? "fixtures" : "live";
const wallStarted = Date.now();

const flagshipMatrix = await loadFlagshipMatrix();
const matrixBySlug = new Map(
  (flagshipMatrix?.modules || []).map((entry) => [entry.slug || entry.id, entry]),
);

const reports = [];
for (const slug of selected) {
  process.stderr.write(`Testing ${slug} (${mode})...\n`);
  const matrixEntry = matrixBySlug.get(slug);
  const bridgeReason = mode === "live" ? requiresOnDeviceBridge(matrixEntry) : null;
  if (bridgeReason) {
    reports.push({
      module: slug,
      moduleID: indexBySlug.get(slug)?.id || slug,
      name: indexBySlug.get(slug)?.name || slug,
      version: indexBySlug.get(slug)?.version || null,
      mode,
      passed: true,
      skipped: true,
      skipReason: bridgeReason,
      stages: {},
      timingsMs: {},
      lifecycle: [],
      error: null,
      durationMs: 0,
    });
    process.stderr.write(`  SKIP ${slug} in live mode — requires on-device: ${bridgeReason}\n`);
    continue;
  }
  // eslint-disable-next-line no-await-in-loop
  const moduleQuery = queryProvided ? query : MODULE_DEFAULT_QUERIES[slug] || query;
  const report = await testModule(slug, mode, indexBySlug.get(slug), moduleQuery);
  reports.push(report);
  process.stderr.write(
    `  ${report.passed ? "PASS" : "FAIL"} ${slug} in ${report.durationMs}ms`
      + (report.error ? ` — ${report.error.split("\n")[0]}` : "")
      + "\n",
  );
}

const summary = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  mode,
  query,
  itemLimit,
  passed: reports.filter((r) => r.passed).length,
  failed: reports.filter((r) => !r.passed && !r.skipped).length,
  skipped: reports.filter((r) => r.skipped).length,
  total: reports.length,
  totalDurationMs: Date.now() - wallStarted,
  reports,
};

if (writeReport) {
  const jsonPath = reportOutBase.endsWith(".json") ? reportOutBase : `${reportOutBase}.json`;
  const htmlPath = reportOutBase.endsWith(".json")
    ? reportOutBase.replace(/\.json$/i, ".html")
    : `${reportOutBase}.html`;
  await mkdir(path.dirname(jsonPath), { recursive: true });
  await writeFile(jsonPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  await writeFile(htmlPath, renderHTML(summary), "utf8");
  process.stderr.write(`Wrote ${jsonPath}\nWrote ${htmlPath}\n`);
}

console.log(JSON.stringify(summary, null, 2));
process.exit(summary.failed === 0 ? 0 : 1);
