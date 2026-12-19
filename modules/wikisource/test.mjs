import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);

async function text(path) {
  return readFile(new URL(path, root), "utf8");
}

async function fixture(name) {
  return JSON.parse(await text(`modules/wikisource/fixtures/${name}`));
}

function response(body, status = 200) {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { "content-type": "application/json" },
    body: payload,
    bodyDropped: false,
    text: async () => payload,
  };
}

async function loadModule(fetchv2, delays = []) {
  const fastTimeout = (callback, ms) => {
    delays.push(ms);
    callback();
    return 0;
  };
  const context = vm.createContext({ URL, URLSearchParams, TextDecoder, TextEncoder, setTimeout: fastTimeout, clearTimeout, fetchv2 });
  context.globalThis = context;
  new vm.Script(await text("modules/wikisource/index.js"), { filename: "modules/wikisource/index.js" }).runInContext(context);
  return context.SynthetiqModule;
}

const plain = (value) => JSON.parse(JSON.stringify(value));

// A tiny stand-in for the MediaWiki Action API built from recorded response shapes.
async function mediaWiki(overrides = {}) {
  const files = {};
  for (const name of ["lookup", "search-title", "search-text", "search-empty", "links", "allpages-voyage", "allpages-empty", "allpages-huge", "wikitext-voyage", "parse-chapter", "parse-wrongwork", "parse-empty", "members"]) {
    files[name] = await fixture(`${name}.json`);
  }
  const calls = [];
  const fetchv2 = async (url, headers, method, body, options) => {
    const parsed = new URL(url);
    calls.push({ url, headers, method, body, options, params: Object.fromEntries(parsed.searchParams) });
    const p = Object.fromEntries(parsed.searchParams);
    assert.equal(parsed.origin + parsed.pathname, "https://en.wikisource.org/w/api.php");
    assert.equal(method, "GET");
    if (overrides.before) {
      const early = await overrides.before(p, calls.length);
      if (early) return early;
    }
    if (p.list === "search") {
      if (/nothing/.test(p.srsearch)) return response(files["search-empty"]);
      return response(p.srsearch.startsWith("intitle:") ? files["search-title"] : files["search-text"]);
    }
    if (p.list === "categorymembers") {
      if (p.cmcontinue) return response({ batchcomplete: true, query: { categorymembers: [{ pageid: 2, ns: 0, title: "Fixture Voyage" }, { pageid: 8, ns: 0, title: "Fixture Voyage Extended" }] } });
      return response(files.members);
    }
    if (p.generator === "allpages") {
      if (p.gapprefix === "Fixture Voyage/") return response(files["allpages-voyage"]);
      if (p.gapprefix === "Fixture Hugefolio/") return response(files["allpages-huge"]);
      return response(files["allpages-empty"]);
    }
    if (p.action === "parse") {
      if (p.page === "Fixture Voyage/Chapter 1") return response(files["parse-chapter"]);
      if (p.page === "Fixture Voyage/Redirected") return response(files["parse-wrongwork"]);
      if (p.page === "Fixture Voyage/Chapter 2") return response(files["parse-empty"]);
      return response({ error: { code: "missingtitle", info: "missing" } });
    }
    if (p.action === "query" && /links/.test(p.prop || "")) return response(files.links);
    if (p.action === "query" && p.prop === "revisions") return response(files["wikitext-voyage"]);
    if (p.action === "query" && p.titles) {
      const wanted = p.titles.split("|");
      const pages = wanted.map((title) => files.lookup.query.pages.find((page) => page.title === title) || { ns: 0, title, missing: true });
      if (overrides.lookupContinues) return response({ query: { pages }, continue: { clcontinue: "x|y", continue: "||" } });
      return response({ batchcomplete: true, query: { pages } });
    }
    throw new Error(`Unexpected Wikisource request: ${url}`);
  };
  return { fetchv2, calls };
}

const voyageID = "https://en.wikisource.org/wiki/Fixture_Voyage";

test("Wikisource search leads with title matches, expands version lists and excludes adult or compendium pages", async () => {
  const { fetchv2, calls } = await mediaWiki();
  const delays = [];
  const module = await loadModule(fetchv2, delays);
  const result = plain(await module.searchResults("fixture voyage", 1));
  assert.deepEqual(result.items.map((item) => item.title), ["Fixture Voyage", "Fixture Poem (1850)", "Fixture Voyage Extended"]);
  assert.equal(result.hasMore, true);
  const voyage = result.items[0];
  assert.deepEqual(voyage, {
    id: voyageID,
    href: voyageID,
    url: voyageID,
    title: "Fixture Voyage",
    image: "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a1/Fixture_cover.jpg/320px-Fixture_cover.jpg",
    author: "A. Writer",
    genres: ["Adventure novels", "Novels"],
    status: "Completed",
    language: "en",
  });
  assert.equal(result.items[1].id, "https://en.wikisource.org/wiki/Fixture_Poem_%281850%29", "ids use strict RFC 3986 percent-encoding");
  const titles = result.items.map((item) => item.title).join("|");
  for (const hidden of ["Garden", "Erotic", "Encyclopaedia", "Manual", "Versions"]) assert.equal(titles.includes(hidden), false, `${hidden} must be excluded`);
  assert.ok(calls.every((call) => call.url.startsWith("https://en.wikisource.org/w/api.php?")));
  assert.ok(calls.every((call) => /SynthetiqBooks-Wikisource/.test(call.headers["User-Agent"]) && call.headers["Api-User-Agent"] === call.headers["User-Agent"]));
  assert.ok(calls.every((call) => !/[ '()]/.test(call.url)), "API URLs are strictly encoded");
  assert.ok(delays.length >= calls.length - 1 && delays.every((ms) => ms <= 1100), "requests are spaced out");

  const before = calls.length;
  const second = plain(await module.searchResults("fixture voyage", 2));
  assert.equal(second.items.some((item) => result.items.some((first) => first.id === item.id)), false, "page 2 never repeats a work from page 1");
  assert.equal(calls.slice(before).filter((call) => call.params.srsearch && call.params.srsearch.startsWith("intitle:")).length, 0, "title matches only lead page 1");
  assert.deepEqual(plain(await module.searchResults("nothing here", 1)), { items: [], hasMore: false });
});

test("Wikisource details are complete and refuse adult, navigation, compendium and out-of-scope identifiers", async () => {
  const { fetchv2 } = await mediaWiki();
  const module = await loadModule(fetchv2);
  const details = plain(await module.extractDetails(voyageID));
  assert.equal(details.id, voyageID);
  assert.equal(details.title, "Fixture Voyage");
  assert.equal(details.author, "A. Writer");
  assert.deepEqual(details.authors, ["A. Writer"]);
  assert.match(details.description, /^by A\. Writer, illustrated by B\. Painter \(1901\) \u2014 An invented sea story used for tests\./);
  assert.match(details.image, /^https:\/\/thumb\.wikimedia\.org\//);

  for (const title of ["Fixture_Garden", "Erotic_Fixture_Tales", "Fixture_Manual"]) {
    await assert.rejects(module.extractDetails(`https://en.wikisource.org/wiki/${title}`), /adult\/sexual material is excluded/);
    await assert.rejects(module.extractChapters(`https://en.wikisource.org/wiki/${title}/Part_1`), /adult\/sexual material is excluded/);
    await assert.rejects(module.extractText(`https://en.wikisource.org/wiki/${title}/Part_1`), /adult\/sexual material is excluded/);
  }
  await assert.rejects(module.extractDetails("https://en.wikisource.org/wiki/Fixture_Encyclopaedia"), /not a readable text/);
  await assert.rejects(module.extractDetails("https://en.wikisource.org/wiki/Fixture_Versions"), /not a readable text/);
  await assert.rejects(module.extractDetails("https://en.wikisource.org/wiki/Fixture_Missing"), /not found/);
  await assert.rejects(module.extractDetails("https://en.wikisource.org/wiki/Author:A._Writer"), /not a main-namespace text/);
  await assert.rejects(module.extractDetails("https://evil.example/wiki/Fixture_Voyage"), /Invalid Wikisource work host/);
  await assert.rejects(module.extractDetails("https://en.wikisource.org.evil.example/wiki/Fixture_Voyage"), /Invalid Wikisource work host/);
  await assert.rejects(module.extractDetails("Fixture Voyage"), /Invalid Wikisource work identifier/);
  await assert.rejects(module.extractDetails("https://en.wikisource.org/wiki/Fixture%7CVoyage"), /Invalid Wikisource work identifier/);
});

test("Wikisource chapters follow the table of contents, stay inside the work and skip containers and adult pages", async () => {
  const { fetchv2 } = await mediaWiki();
  const module = await loadModule(fetchv2);
  const chapters = plain(await module.extractChapters(voyageID));
  assert.deepEqual(chapters.map((chapter) => [chapter.number, chapter.title]), [
    [1, "Preface"],
    [2, "Chapter 1"],
    [3, "Chapter 2"],
    [4, "Volume 1 \u2014 Chapter 3"],
    [5, "Chapter 10"],
  ]);
  assert.ok(chapters.every((chapter) => chapter.id.startsWith(`${voyageID}/`) && chapter.language === "en"));
  assert.equal(chapters.some((chapter) => /Interlude|Other/.test(chapter.id)), false);
  assert.equal(chapters[3].id, `${voyageID}/Volume_1/Chapter_3`);

  const single = plain(await module.extractChapters("https://en.wikisource.org/wiki/Fixture_Poem_%281850%29"));
  assert.deepEqual(single.map((chapter) => [chapter.number, chapter.title, chapter.id]), [[1, "Fixture Poem (1850)", "https://en.wikisource.org/wiki/Fixture_Poem_%281850%29"]]);

  await assert.rejects(module.extractChapters("https://en.wikisource.org/wiki/Fixture_Hugefolio"), /too many sub-pages/);
});

test("Wikisource text keeps prose and verse but drops navigation, page numbers and markers", async () => {
  const { fetchv2 } = await mediaWiki();
  const module = await loadModule(fetchv2);
  const chapter = plain(await module.extractText(`${voyageID}/Chapter_1`));
  assert.equal(chapter.title, "Chapter 1");
  assert.equal(chapter.content, [
    "CHAPTER I.",
    "",
    "The lantern swung & creaked above the quay. Nobody spoke, and the tide kept on.",
    "",
    "Roll on, grey tide,",
    "And bear us far from home;",
    "The night is wide,",
    "The stars are all our own.",
    "",
    "\u201cWe sail at dawn,\u201d said the captain \u2014 and no one doubted him.",
    "",
    "- A note about the lantern.",
  ].join("\n"));
  await assert.rejects(module.extractText(`${voyageID}/Chapter_2`), /text was empty/);
  await assert.rejects(module.extractText(`${voyageID}/Redirected`), /does not belong to the requested work/);
  await assert.rejects(module.extractText("https://en.wikisource.org/wiki/Page:Fixture.djvu/1"), /not a main-namespace text/);
});

test("Wikisource discovery pages categories, drops adult members and collapses sub-pages to works", async () => {
  const { fetchv2, calls } = await mediaWiki();
  const module = await loadModule(fetchv2);
  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["featured", "novels", "children"]);
  assert.ok(home.sections.every((section) => section.items.map((item) => item.title).join("|") === "Fixture Voyage|Fixture Poem (1850)"));
  const feed = plain(await module.discoveryFeed("featured", 1));
  assert.equal(feed.hasMore, true);
  const next = plain(await module.discoveryFeed("featured", 2));
  assert.deepEqual(next.items.map((item) => item.title), ["Fixture Voyage Extended"], "works already shown on page 1 are not repeated");
  assert.equal(next.hasMore, false);
  assert.ok(calls.some((call) => call.params.cmcontinue === "page|464958|9"));
  assert.deepEqual(plain(await module.discoveryFeed("no-such-feed", 1)), { items: [], hasMore: false });
});

test("Wikisource retries rate limits and fails closed on bad responses or unfinished category lists", async () => {
  let attempt = 0;
  const limited = await mediaWiki({
    before: async (params) => {
      if (params.list === "search" && attempt < 2) {
        attempt += 1;
        return attempt === 1 ? response({ error: { code: "ratelimited", info: "slow down" } }) : response("slow down", 429);
      }
      return null;
    },
  });
  const delays = [];
  const module = await loadModule(limited.fetchv2, delays);
  assert.ok((await module.searchResults("fixture voyage", 2)).items.length > 0);
  assert.equal(attempt, 2);

  let busy = 0;
  const busyBackend = await mediaWiki({
    before: async (params) => {
      if (params.list === "search" && busy < 1) {
        busy += 1;
        return response({ error: { code: "cirrussearch-too-busy-error", info: "busy" } });
      }
      return null;
    },
  });
  assert.ok((await (await loadModule(busyBackend.fetchv2)).searchResults("fixture voyage", 2)).items.length > 0);
  assert.equal(busy, 1);

  const blocked = await loadModule(async () => response("<html>Too many requests</html>"));
  await assert.rejects(blocked.searchResults("x", 1), /non-JSON/);
  const forbidden = await loadModule(async () => response("denied", 403));
  await assert.rejects(forbidden.searchResults("x", 1), /HTTP 403/);
  const empty = await loadModule(async () => ({ ok: true, status: 200, body: "", text: async () => "" }));
  await assert.rejects(empty.searchResults("x", 1), /empty response/);

  const partial = await mediaWiki({ lookupContinues: true });
  const unfinished = await loadModule(partial.fetchv2);
  await assert.rejects(unfinished.extractDetails(voyageID), /safety filter/);
});

test("Wikisource module exposes the text handlers and stays on the declared hosts", async () => {
  const manifest = JSON.parse(await text("modules/wikisource/manifest.json"));
  assert.equal(manifest.contentType, "text");
  assert.deepEqual(manifest.allowedHosts.sort(), ["en.wikisource.org", "thumb.wikimedia.org", "upload.wikimedia.org"]);
  assert.equal(manifest.allowedHosts.some((host) => /ws-export/.test(host)), false, "ws-export disallows automated clients in robots.txt");
  const { fetchv2 } = await mediaWiki();
  const module = await loadModule(fetchv2);
  for (const handler of ["searchResults", "extractDetails", "extractChapters", "extractText", "discoveryHome", "discoveryFeed"]) {
    assert.equal(typeof module[handler], "function", handler);
  }
});
