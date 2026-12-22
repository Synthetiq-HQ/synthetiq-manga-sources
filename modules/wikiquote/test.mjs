import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);

async function text(path) {
  return readFile(new URL(path, root), "utf8");
}

async function fixture(name) {
  return JSON.parse(await text(`modules/wikiquote/fixtures/${name}`));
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
  new vm.Script(await text("modules/wikiquote/index.js"), { filename: "modules/wikiquote/index.js" }).runInContext(context);
  return context.SynthetiqModule;
}

const plain = (value) => JSON.parse(JSON.stringify(value));

// A tiny stand-in for the MediaWiki Action API built from recorded response shapes.
async function mediaWiki(overrides = {}) {
  const files = {};
  for (const name of ["lookup", "search-title", "search-text", "search-empty", "members", "members-page-2", "toc-author", "toc-stub", "parse-early", "parse-intro", "parse-misattributed", "parse-changed", "parse-wrongpage", "parse-empty", "parse-captions", "parse-stub", "lookup-continue"]) {
    files[name] = await fixture(`${name}.json`);
  }
  const calls = [];
  const fetchv2 = async (url, headers, method, body, options) => {
    const parsed = new URL(url);
    const p = Object.fromEntries(parsed.searchParams);
    calls.push({ url, headers, method, body, options, params: p });
    assert.equal(parsed.origin + parsed.pathname, "https://en.wikiquote.org/w/api.php");
    assert.equal(method, "GET");
    if (overrides.before) {
      const early = await overrides.before(p, calls.length);
      if (early) return early;
    }
    if (p.generator === "search") {
      if (/nothing/.test(p.gsrsearch)) return response(files["search-empty"]);
      return response(p.gsrsearch.startsWith("intitle:") ? files["search-title"] : files["search-text"]);
    }
    if (p.generator === "categorymembers") {
      assert.equal(p.gcmnamespace, "0");
      return response(p.gcmcontinue ? files["members-page-2"] : files.members);
    }
    if (p.action === "parse" && p.prop === "tocdata") {
      if (p.page === "Fixture Author") return response(files["toc-author"]);
      if (p.page === "Fixture Stub") return response(files["toc-stub"]);
      return response({ error: { code: "missingtitle", info: "missing" } });
    }
    if (p.action === "parse") {
      if (p.page === "Fixture Stub") return response(p.section ? files["parse-wrongpage"] : files["parse-stub"]);
      if (p.page === "Fixture Author") {
        if (p.section === "2") return response(files["parse-early"]);
        if (p.section === "1") return response(files["parse-intro"]);
        if (p.section === "4") return response(overrides.changed ? files["parse-changed"] : overrides.captions ? files["parse-captions"] : files["parse-misattributed"]);
        if (p.section === "3") return response(files["parse-wrongpage"]);
        if (p.section === "5") return response(files["parse-empty"]);
      }
      return response({ error: { code: "missingtitle", info: "missing" } });
    }
    if (p.action === "query" && p.titles) {
      const wanted = p.titles.split("|");
      const pages = [];
      const redirects = [];
      for (const title of wanted) {
        if (title === "Fixture Alias") {
          redirects.push({ from: "Fixture Alias", to: "Fixture Author" });
          pages.push(files.lookup.query.pages.find((page) => page.title === "Fixture Author"));
        } else {
          pages.push(files.lookup.query.pages.find((page) => page.title === title) || { ns: 0, title, missing: true });
        }
      }
      if (overrides.lookupContinues && !p.clcontinue) return response({ continue: { clcontinue: "11|x", continue: "||" }, query: { pages } });
      if (overrides.lookupContinues && p.clcontinue && overrides.lookupContinues === "forever") return response({ continue: { clcontinue: "11|y", continue: "||" }, query: { pages: [] } });
      return response({ batchcomplete: true, query: { redirects, pages } });
    }
    throw new Error(`Unexpected Wikiquote request: ${url}`);
  };
  return { fetchv2, calls };
}

const authorID = "https://en.wikiquote.org/wiki/Fixture_Author";

test("Wikiquote search leads with title matches and excludes adult, redirect, list and disambiguation pages", async () => {
  const { fetchv2, calls } = await mediaWiki();
  const delays = [];
  const module = await loadModule(fetchv2, delays);
  const result = plain(await module.searchResults("fixture author", 1));
  assert.deepEqual(result.items.map((item) => item.title), ["Fixture Author", "Fixture Stub", "Fixture Theme"]);
  assert.equal(result.hasMore, true);
  assert.deepEqual(result.items[0], {
    id: authorID,
    href: authorID,
    url: authorID,
    title: "Fixture Author",
    image: "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a1/Fixture_author.jpg/320px-Fixture_author.jpg?utm_source=en.wikiquote.org&utm_campaign=api&utm_content=thumbnail",
    author: "",
    genres: ["Novelists from the United States"],
    status: "Quotations (CC BY-SA 4.0)",
    language: "en",
  });
  const titles = result.items.map((item) => item.title).join("|");
  for (const hidden of ["Erotic", "Studio Person", "Listing", "Garden", "Redirect", "List of"]) assert.equal(titles.includes(hidden), false, `${hidden} must be excluded`);
  assert.ok(calls.every((call) => call.url.startsWith("https://en.wikiquote.org/w/api.php?")));
  assert.ok(calls.every((call) => /SynthetiqBooks-Wikiquote/.test(call.headers["User-Agent"]) && call.headers["Api-User-Agent"] === call.headers["User-Agent"]));
  assert.ok(calls.every((call) => !/[ '()]/.test(call.url)), "API URLs are strictly encoded");
  assert.ok(delays.length >= calls.length - 1 && delays.every((ms) => ms <= 1050), "requests are spaced out");

  const before = calls.length;
  const second = plain(await module.searchResults("fixture author", 2));
  assert.equal(second.items.some((item) => result.items.some((first) => first.id === item.id)), false, "page 2 never repeats a page from page 1");
  assert.equal(calls.slice(before).filter((call) => call.params.gsrsearch && call.params.gsrsearch.startsWith("intitle:")).length, 0, "title matches only lead page 1");
  assert.deepEqual(plain(await module.searchResults("nothing here", 1)), { items: [], hasMore: false });
  for (const adult of ["porn", "sex", "hentai", "erotic stories", "nude"]) {
    const callsBefore = calls.length;
    assert.deepEqual(plain(await module.searchResults(adult, 1)), { items: [], hasMore: false }, `adult query "${adult}" returns nothing`);
    assert.equal(calls.length, callsBefore, "adult queries are refused without a request");
  }
});

test("Wikiquote details carry the licence line and refuse adult, list and out-of-scope identifiers", async () => {
  const { fetchv2 } = await mediaWiki();
  const module = await loadModule(fetchv2);
  const details = plain(await module.extractDetails(authorID));
  assert.equal(details.id, authorID);
  assert.equal(details.title, "Fixture Author");
  assert.deepEqual(details.authors, ["Wikiquote contributors"]);
  assert.match(details.description, /^Fixture Author \(born 1950\) is an invented American novelist used for tests\. See also: nothing\. \u2014 Quotations from English Wikiquote, available under CC BY-SA 4\.0 \(https:\/\/creativecommons\.org\/licenses\/by-sa\/4\.0\/\)\.$/);
  assert.match(details.image, /^https:\/\/thumb\.wikimedia\.org\//);
  const viaAlias = plain(await module.extractDetails("https://en.wikiquote.org/wiki/Fixture_Alias"));
  assert.equal(viaAlias.id, authorID, "redirects resolve to the owning page");

  for (const title of ["Erotic_Fixture", "Fixture_Studio_Person", "Fixture_Garden"]) {
    await assert.rejects(module.extractDetails(`https://en.wikiquote.org/wiki/${title}`), /adult\/sexual material is excluded/);
    await assert.rejects(module.extractChapters(`https://en.wikiquote.org/wiki/${title}`), /adult\/sexual material is excluded/);
    await assert.rejects(module.extractText(`https://en.wikiquote.org/wiki/${title}#Quotes`), /adult\/sexual material is excluded/);
  }
  await assert.rejects(module.extractDetails("https://en.wikiquote.org/wiki/Fixture_Listing"), /disambiguation/);
  await assert.rejects(module.extractDetails("https://en.wikiquote.org/wiki/Fixture_Redirect"), /disambiguation/);
  await assert.rejects(module.extractDetails("https://en.wikiquote.org/wiki/Fixture_Missing"), /not found/);
  await assert.rejects(module.extractDetails("https://en.wikiquote.org/wiki/Category:Fixtures"), /not a main-namespace page/);
  await assert.rejects(module.extractDetails("https://evil.example/wiki/Fixture_Author"), /Invalid Wikiquote page host/);
  await assert.rejects(module.extractDetails("https://en.wikiquote.org.evil.example/wiki/Fixture_Author"), /Invalid Wikiquote page host/);
  await assert.rejects(module.extractDetails("Fixture Author"), /Invalid Wikiquote page identifier/);
  await assert.rejects(module.extractDetails("https://en.wikiquote.org/wiki/Fixture%7CAuthor"), /Invalid Wikiquote page identifier/);
});

test("Wikiquote chapters are the top-level sections, split when long, without links, notes or adult headings", async () => {
  const { fetchv2 } = await mediaWiki();
  const module = await loadModule(fetchv2);
  const chapters = plain(await module.extractChapters(authorID));
  assert.deepEqual(chapters.map((chapter) => [chapter.number, chapter.title]), [
    [1, "Quotes \u2014 Introduction"],
    [2, "Quotes \u2014 Early works (1975)"],
    [3, "Quotes \u2014 Late works"],
    [4, "Misattributed"],
  ]);
  assert.deepEqual(chapters.map((chapter) => chapter.id), [
    `${authorID}#%7Eintro%7EQuotes`,
    `${authorID}#Early_works_%281975%29`,
    `${authorID}#Late_works`,
    `${authorID}#Misattributed`,
  ]);
  assert.ok(chapters.every((chapter) => chapter.language === "en" && chapter.href === chapter.id));
  const single = plain(await module.extractChapters("https://en.wikiquote.org/wiki/Fixture_Stub"));
  assert.deepEqual(single.map((chapter) => [chapter.number, chapter.title, chapter.id]), [[1, "Fixture Stub", "https://en.wikiquote.org/wiki/Fixture_Stub"]]);
});

test("Wikiquote text keeps quotations and sources, drops explicit items, figures and notes, and ends with the licence line", async () => {
  const { fetchv2, calls } = await mediaWiki();
  const module = await loadModule(fetchv2);
  const early = plain(await module.extractText(`${authorID}#Early_works_%281975%29`));
  assert.equal(early.title, "Quotes \u2014 Early works (1975)");
  assert.equal(early.content, [
    "\u2022 The lantern swung & creaked above the quay.",
    "    \u2013 From The Quay (1975), p. 12",
    "",
    "\u2022 Roll on, grey tide,",
    "And bear us far from home.",
    "    \u2013 First verse",
    "    \u2013 Second note",
    "",
    "A free paragraph with \u201ccurly quotes\u201d.",
    "",
    "Narrator: We sail at dawn.",
    "",
    "\u2014",
    "Text from English Wikiquote, \u201cFixture Author\u201d (https://en.wikiquote.org/wiki/Fixture_Author), available under CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/). Authors are listed in the page history.",
  ].join("\n"));
  for (const hidden of ["sex", "porn", "Caption", "[1]", "Edit this page", "NewPP"]) assert.equal(early.content.includes(hidden), false, `${hidden} must not appear`);
  assert.ok(calls.some((call) => call.params.action === "parse" && call.params.section === "2" && call.params.page === "Fixture Author"));

  const intro = plain(await module.extractText(`${authorID}#%7Eintro%7EQuotes`));
  assert.equal(intro.title, "Quotes \u2014 Introduction");
  assert.match(intro.content, /^Quotes are listed by date\.\n\n\u2022 Opening quotation\./);
  assert.equal(intro.content.includes("next chapter"), false, "an introduction stops at the first sub-section");
  assert.match((await module.extractText(`${authorID}#Misattributed`)).content, /^\u2022 A misattributed saying\./);
  assert.match((await module.extractText("https://en.wikiquote.org/wiki/Fixture_Stub")).content, /^\u2022 A proverb about patience\./);
});

test("Wikiquote content is bound to the page that passed the safety check", async () => {
  const { fetchv2 } = await mediaWiki();
  const module = await loadModule(fetchv2);
  await assert.rejects(module.extractText(`${authorID}#Not_A_Section`), /does not belong to the requested page/);
  await assert.rejects(module.extractText(`${authorID}#See_also`), /not available/);
  await assert.rejects(module.extractText(`${authorID}#Sexuality`), /not available/);
  await assert.rejects(module.extractText(`${authorID}#Pointer`), /does not belong to the requested page/);
  await assert.rejects(module.extractText(`${authorID}#Late_works`), /does not belong to the requested page/, "a response for another page is refused");
  await assert.rejects(module.extractText(authorID), /needs a section reference/);
  await assert.rejects(module.extractText("https://en.wikiquote.org/wiki/Fixture_Stub#Quotes"), /does not belong to the requested page/);
  await assert.rejects(module.extractText("https://en.wikiquote.org/wiki/Erotic_Fixture#Quotes"), /adult\/sexual material is excluded/);
  await assert.rejects(module.extractText("https://en.wikiquote.org/wiki/Category:Fixture#Quotes"), /not a main-namespace page/);
  await assert.rejects(module.extractText("https://evil.example/wiki/Fixture_Author#Misattributed"), /Invalid Wikiquote chapter host/);
  const captions = await mediaWiki({ captions: true });
  const captionOnly = await (await loadModule(captions.fetchv2)).extractText(`${authorID}#Misattributed`);
  assert.match(captionOnly.content, /^A caption that is a quotation of its own\.\n\n\u2014\nText from English Wikiquote/, "captions are used only when nothing else is left, and are filtered too");
  const changed = await mediaWiki({ changed: true });
  await assert.rejects((await loadModule(changed.fetchv2)).extractText(`${authorID}#Misattributed`), /changed while reading/);
});

test("Wikiquote discovery pages categories, drops adult members and repeats", async () => {
  const { fetchv2, calls } = await mediaWiki();
  const module = await loadModule(fetchv2);
  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["literary-works", "philosophers", "novelists-us"]);
  assert.ok(home.sections.every((section) => section.items.map((item) => item.title).join("|") === "Fixture Author|Fixture Stub"));
  const feed = plain(await module.discoveryFeed("themes", 1));
  assert.equal(feed.hasMore, true);
  assert.deepEqual(feed.items.map((item) => item.title), ["Fixture Author", "Fixture Stub"]);
  const next = plain(await module.discoveryFeed("themes", 2));
  assert.deepEqual(next.items.map((item) => item.title), ["Fixture Theme"], "pages already shown on page 1 are not repeated");
  assert.equal(next.hasMore, false);
  assert.ok(calls.some((call) => call.params.gcmcontinue === "page|464958|9"));
  assert.deepEqual(plain(await module.discoveryFeed("no-such-feed", 1)), { items: [], hasMore: false });
  const cold = await loadModule((await mediaWiki()).fetchv2);
  assert.ok((await cold.discoveryFeed("themes", 2)).items.length > 0, "a feed page can be opened without visiting the first one");
});

test("Wikiquote retries rate limits and fails closed on bad responses or unfinished category lists", async () => {
  let attempt = 0;
  const limited = await mediaWiki({
    before: async (params) => {
      if (params.generator === "search" && attempt < 2) {
        attempt += 1;
        return attempt === 1 ? response({ error: { code: "ratelimited", info: "slow down" } }) : response("slow down", 429);
      }
      return null;
    },
  });
  const module = await loadModule(limited.fetchv2);
  assert.ok((await module.searchResults("fixture author", 2)).items.length > 0);
  assert.equal(attempt, 2);

  const blocked = await loadModule(async () => response("<html>Too many requests</html>"));
  await assert.rejects(blocked.searchResults("x", 1), /non-JSON/);
  const forbidden = await loadModule(async () => response("denied", 403));
  await assert.rejects(forbidden.searchResults("x", 1), /HTTP 403/);
  const empty = await loadModule(async () => ({ ok: true, status: 200, body: "", text: async () => "" }));
  await assert.rejects(empty.searchResults("x", 1), /empty response/);

  const partial = await mediaWiki({ lookupContinues: true });
  assert.equal((await (await loadModule(partial.fetchv2)).extractDetails(authorID)).title, "Fixture Author", "property continuations are followed to the end");
  const endless = await mediaWiki({ lookupContinues: "forever" });
  await assert.rejects((await loadModule(endless.fetchv2)).extractDetails(authorID), /safety filter/);
});

test("Wikiquote module exposes the text handlers and stays on the declared hosts", async () => {
  const manifest = JSON.parse(await text("modules/wikiquote/manifest.json"));
  assert.equal(manifest.contentType, "text");
  assert.equal(manifest.id, "wikiquote");
  assert.deepEqual(manifest.allowedHosts.sort(), ["en.wikiquote.org", "thumb.wikimedia.org", "upload.wikimedia.org"]);
  assert.match(manifest.attribution.author, /CC BY-SA/);
  const { fetchv2 } = await mediaWiki();
  const module = await loadModule(fetchv2);
  for (const handler of ["searchResults", "extractDetails", "extractChapters", "extractText", "discoveryHome", "discoveryFeed"]) {
    assert.equal(typeof module[handler], "function", handler);
  }
});
