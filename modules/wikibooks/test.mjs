import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const fixtureText = (name) => readFile(new URL(`modules/wikibooks/fixtures/${name}`, root), "utf8");
const fixtureJSON = async (name) => JSON.parse(await fixtureText(name));
const plain = (value) => JSON.parse(JSON.stringify(value));

function response(body, status = 200) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, headers: {}, body: text, bodyDropped: false, text: async () => text };
}

async function loadModule(fetchv2) {
  const context = vm.createContext({
    URL, URLSearchParams, TextDecoder, TextEncoder, Date, JSON,
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout() {},
    fetchv2,
  });
  context.globalThis = context;
  new vm.Script(await fixtureTextModule(), { filename: "modules/wikibooks/index.js" }).runInContext(context);
  return context.SynthetiqModule;
}
const fixtureTextModule = () => readFile(new URL("modules/wikibooks/index.js", root), "utf8");

async function fixtures() {
  const names = ["search", "search-empty", "verdicts", "verdicts-details", "verdict-chapter", "verdict-uncatalogued", "verdict-missing", "members", "members-page-2", "root", "allpages", "redirects", "chapter", "chapter-empty", "chapter-missing", "chapter-redirect-out", "verdict-other"];
  const out = {};
  for (const name of names) out[name] = await fixtureJSON(`${name}.json`);
  return out;
}

// Routes an API URL to a fixture by its parameters, recording every call.
function makeRouter(f, overrides = {}) {
  const calls = [];
  const fetchv2 = async (url, headers, method, body, options) => {
    calls.push({ url, headers, method, body, options });
    const u = new URL(url);
    assert.equal(u.origin + u.pathname, "https://en.wikibooks.org/w/api.php");
    const p = Object.fromEntries(u.searchParams);
    for (const [needle, reply] of Object.entries(overrides)) {
      if (url.includes(needle)) return typeof reply === "function" ? reply(p) : reply;
    }
    if (p.list === "search") return response(/zzz/.test(p.srsearch) ? f["search-empty"] : f.search);
    if (p.list === "categorymembers") return response(p.cmcontinue ? f["members-page-2"] : f.members);
    if (p.list === "allpages") return response(f.allpages);
    if (p.generator === "allpages") return response(f.redirects);
    if (p.action === "parse") {
      if (p.page === "Fixture Python") return response(f.root);
      if (p.page === "Fixture Python/Basics") return response(f.chapter);
      if (p.page === "Fixture Python/Appendix") return response(f["chapter-empty"]);
      if (p.page === "Fixture Python/Away") return response(f["chapter-redirect-out"]);
      if (p.page === "Fixture Python/Gone") return response(f["chapter-missing"]);
      return response(f.chapter);
    }
    if (p.prop && p.titles) {
      if (p.titles === "Fixture Python" && p.prop.includes("extracts")) return response(f["verdicts-details"]);
      if (p.titles === "Fixture Orphan") return response(f["verdict-uncatalogued"]);
      if (p.titles === "Fixture Missing") return response(f["verdict-missing"]);
      if (p.titles === "Fixture Other Book") return response(f["verdict-other"]);
      if (p.titles.startsWith("Talk:")) return response(f["verdict-chapter"]);
      if (p.titles.includes("/")) return response({ query: { pages: [{ pageid: 201, ns: 0, title: p.titles, categories: [{ ns: 14, title: "Category:Books by completion status/all books" }] }] } });
      if (p.titles === "Fixture Sexual Studies") return response({ query: { pages: f.verdicts.query.pages.filter((page) => page.pageid === 102) } });
      if (p.titles === "Fixture Python") return response({ query: { pages: f.verdicts.query.pages.filter((page) => page.pageid === 101) } });
      return response(f.verdicts);
    }
    throw new Error(`Unexpected URL: ${url}`);
  };
  return { fetchv2, calls };
}

test("Wikibooks search hides adult books, maps Wikijunior, and reports paging", async () => {
  const f = await fixtures();
  const { fetchv2, calls } = makeRouter(f);
  const module = await loadModule(fetchv2);

  const search = plain(await module.searchResults('python "fixture":* incategory:Evil', 1));
  assert.deepEqual(search.items.map((item) => item.id), ["Fixture Python", "Wikijunior:Fixture Animals"]);
  assert.equal(search.hasMore, true);
  assert.deepEqual(search.items[0], {
    id: "Fixture Python",
    href: "https://en.wikibooks.org/wiki/Fixture_Python",
    url: "https://en.wikibooks.org/wiki/Fixture_Python",
    title: "Fixture Python",
    image: "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/Fixture.svg/330px-Fixture.svg.png",
    author: "Wikibooks contributors",
    description: "A book about Python & friends.",
    genres: ["Fixture studies", "Examples"],
  });
  assert.equal(search.items[1].title, "Wikijunior: Fixture Animals");
  assert.equal(search.items[1].href, "https://en.wikibooks.org/wiki/Wikijunior:Fixture_Animals");

  const searchURL = new URL(calls[0].url);
  assert.equal(searchURL.searchParams.get("srsearch"), 'python fixture incategory Evil incategory:"Books by completion status/all books"');
  assert.equal(searchURL.searchParams.get("srnamespace"), "0|110");
  assert.equal(calls[0].method, "GET");
  assert.match(calls[0].headers["Api-User-Agent"], /SynthetiqBooks/);
  assert.ok(calls.every((call) => call.url.startsWith("https://en.wikibooks.org/w/api.php?")));

  await module.searchResults("python", 3);
  assert.equal(new URL(calls.find((call) => call.url.includes("sroffset=40")).url).searchParams.get("sroffset"), "40");

  assert.deepEqual(plain(await module.searchResults("zzzqqxx", 1)), { items: [], hasMore: false });
  const blank = plain(await module.searchResults("   ", 1));
  assert.deepEqual(blank.items.map((item) => item.id), ["Fixture Python", "Wikijunior:Fixture Animals"]);
});

test("Wikibooks discovery paginates category feeds and keeps only catalogued safe books", async () => {
  const f = await fixtures();
  const { fetchv2, calls } = makeRouter(f);
  const module = await loadModule(fetchv2);
  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["featured", "print", "nearly-complete"]);
  assert.deepEqual(home.sections[0].items.map((item) => item.id), ["Fixture Python", "Wikijunior:Fixture Animals"]);
  const page2 = plain(await module.discoveryFeed("featured", 2));
  assert.deepEqual(page2.items.map((item) => item.id), ["Fixture Python"]);
  assert.equal(page2.hasMore, false);
  assert.ok(calls.some((call) => call.url.includes("cmcontinue=page%7CFIXTURE%7C103")));
  assert.deepEqual(plain(await module.discoveryFeed("nope", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.discoveryFeed("featured", 99)), { items: [], hasMore: false });
});

test("Wikibooks details, ordered chapters and converted chapter text", async () => {
  const f = await fixtures();
  const { fetchv2, calls } = makeRouter(f);
  const module = await loadModule(fetchv2);

  const details = plain(await module.extractDetails("https://en.wikibooks.org/wiki/Fixture_Python"));
  assert.equal(details.id, "Fixture Python");
  assert.equal(details.title, "Fixture Python");
  assert.equal(details.description, "Fixture Python is an invented open textbook used only by the deterministic tests. It has more than one sentence.");
  assert.deepEqual(details.genres, ["Fixture studies", "Examples"]);
  assert.equal(details.image, "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/Fixture.svg/330px-Fixture.svg.png");

  const chapters = plain(await module.extractChapters("Fixture Python"));
  assert.deepEqual(chapters.map((chapter) => chapter.id), [
    "Fixture Python",
    "Fixture Python/Basics",
    "Fixture Python/Basics/Strings",
    "Fixture Python/Lists & Tuples",
    "Fixture Python/New name",
    "Fixture Python/Basics/Numbers",
    "Fixture Python/Appendix",
  ]);
  assert.deepEqual(chapters.map((chapter) => chapter.number), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(chapters[0].title, "Overview");
  assert.equal(chapters[2].title, "Basics \u203a Strings");
  assert.equal(chapters[3].href, "https://en.wikibooks.org/wiki/Fixture_Python/Lists_%26_Tuples");
  assert.ok(!chapters.some((chapter) => /Print version|Nude|Other_Book|Other Book/.test(chapter.id)), "print version, other books and excluded chapters are never listed");
  const listing = calls.find((call) => call.url.includes("list=allpages"));
  assert.match(listing.url, /apprefix=Fixture%20Python%2F/);
  assert.match(listing.url, /apfilterredir=nonredirects/);

  const text = plain(await module.extractText(chapters[1].id));
  assert.equal(text.title, "Basics");
  assert.equal(text.content, [
    "Variables hold values. They can be named freely & reused.",
    "",
    "Example",
    "",
    "x = 1",
    "if x:",
    "    print(x)",
    "",
    "\u2022 First item",
    "\u2022 Second linked item",
    "  \u2022 Nested item",
    "",
    "1. Step one",
    "2. Step two",
    "",
    "Name | Value",
    "pi | 3.14",
    "",
    "Area is A=\u03c0r^2 and a fraction a/(b+1).",
    "",
    "A caption.",
    "",
    "1. A reference note.",
  ].join("\n"));
  assert.ok(!/Navigation junk|Next: Lists|ignored tex|edit|\[1\]|color:red/.test(text.content));
});

test("Wikibooks fails closed on adult, uncatalogued, missing and hostile identifiers", async () => {
  const f = await fixtures();
  const { fetchv2 } = makeRouter(f);
  const module = await loadModule(fetchv2);
  await assert.rejects(() => module.extractDetails("Fixture Sexual Studies"), /adult\/sexual topics are excluded/);
  await assert.rejects(() => module.extractChapters("Fixture Sexual Studies"), /adult\/sexual topics are excluded/);
  await assert.rejects(() => module.extractText("Fixture Sexual Studies/Chapter 1"), /adult\/sexual topics are excluded/);
  await assert.rejects(() => module.extractDetails("Fixture Orphan"), /not a catalogued/);
  await assert.rejects(() => module.extractDetails("Fixture Missing"), /does not exist/);
  await assert.rejects(() => module.extractDetails("Fixture Python/Basics"), /chapter, not a book/);
  await assert.rejects(() => module.extractText("Talk:Fixture Python/Basics"), /not a book/);
  await assert.rejects(() => module.extractDetails("https://evil.example/wiki/Fixture_Python"), /Invalid Wikibooks book identifier/);
  await assert.rejects(() => module.extractDetails("http://en.wikibooks.org/wiki/Fixture_Python"), /Invalid Wikibooks book identifier/);
  await assert.rejects(() => module.extractDetails("Fixture|Python"), /Invalid Wikibooks book identifier/);
  await assert.rejects(() => module.extractDetails(""), /Missing Wikibooks book identifier/);
  await assert.rejects(() => module.extractText("Fixture Python/Nude Gallery"), /adult\/sexual topics are excluded/);
  await assert.rejects(() => module.extractText("Fixture Python/Away"), /not a catalogued/);
  await assert.rejects(() => module.extractText("Fixture Python/Gone"), /does not exist/);
  await assert.rejects(() => module.extractText("Fixture Python/Appendix"), /no readable text/);
});

test("Wikibooks rejects challenge pages, HTTP errors and malformed API replies, and retries rate limits", async () => {
  const f = await fixtures();
  const limited = await fixtureText("rate-limit.txt");
  const blocked = await fixtureText("blocked.html");

  let module = await loadModule(makeRouter(f, { "list=search": response(blocked) }).fetchv2);
  await assert.rejects(() => module.searchResults("fixture", 1), /non-JSON/);
  module = await loadModule(makeRouter(f, { "list=search": response("", 403) }).fetchv2);
  await assert.rejects(() => module.searchResults("fixture", 1), /HTTP 403/);
  module = await loadModule(makeRouter(f, { "list=search": response("") }).fetchv2);
  await assert.rejects(() => module.searchResults("fixture", 1), /empty body/);
  module = await loadModule(makeRouter(f, { "list=search": response({ error: { code: "badvalue" } }) }).fetchv2);
  await assert.rejects(() => module.searchResults("fixture", 1), /badvalue/);
  module = await loadModule(makeRouter(f, { "list=search": response("[1,2]") }).fetchv2);
  await assert.rejects(() => module.searchResults("fixture", 1), /unexpected payload/);
  module = await loadModule(makeRouter(f, { "list=search": { ...response("{}"), bodyDropped: true } }).fetchv2);
  await assert.rejects(() => module.searchResults("fixture", 1), /size limit/);

  // Rate limit: two 429s then success is retried; a permanent 429 fails.
  let hits = 0;
  module = await loadModule(makeRouter(f, { "list=search": () => (++hits <= 2 ? response(limited, 429) : response(f.search)) }).fetchv2);
  assert.equal((await module.searchResults("fixture", 1)).items.length, 2);
  assert.equal(hits, 3);
  module = await loadModule(makeRouter(f, { "list=search": () => response(limited, 429) }).fetchv2);
  await assert.rejects(() => module.searchResults("fixture", 1), /rate limit/);
  module = await loadModule(makeRouter(f, { "list=search": () => response(limited, 200) }).fetchv2);
  await assert.rejects(() => module.searchResults("fixture", 1), /rate limit/);

  // Unverifiable categories fail closed (continuation never finishes).
  module = await loadModule(makeRouter(f, { "prop=categories": () => response({ continue: { clcontinue: "x|y", continue: "||" }, query: { pages: [] } }) }).fetchv2);
  await assert.rejects(() => module.extractDetails("Fixture Python"), /incomplete/);

  // A listing that cannot be finished must not be returned half-complete.
  module = await loadModule(makeRouter(f, { "list=allpages": () => response({ continue: { apcontinue: "Z", continue: "-||" }, query: { allpages: [{ ns: 0, title: "Fixture Python/Basics" }] } }) }).fetchv2);
  await assert.rejects(() => module.extractChapters("Fixture Python"), /incomplete/);
});

test("Wikibooks request pacing keeps at least one second between requests", async () => {
  const f = await fixtures();
  const { fetchv2 } = makeRouter(f);
  const sleeps = [];
  const context = vm.createContext({
    URL, URLSearchParams, Date, JSON,
    setTimeout: (fn, ms) => { sleeps.push(ms); fn(); return 0; },
    fetchv2,
  });
  context.globalThis = context;
  new vm.Script(await fixtureTextModule()).runInContext(context);
  await context.SynthetiqModule.searchResults("fixture", 1);
  assert.ok(sleeps.length >= 1 && sleeps.every((ms) => ms > 0 && ms <= 1000), `expected pacing sleeps, got ${JSON.stringify(sleeps)}`);
});

test("Wikibooks manifest only allows the Wikimedia hosts it uses", async () => {
  const manifest = await fixtureJSON("../manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["en.wikibooks.org", "upload.wikimedia.org", "thumb.wikimedia.org"]);
  assert.equal(manifest.contentType, "text");
  assert.equal(manifest.version, "0.1.0");
  assert.equal(manifest.releaseTrack, "beta");
});
