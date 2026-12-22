import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const moduleRoot = new URL("./", import.meta.url);
const read = (name) => readFile(new URL(`./${name}`, moduleRoot), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));

async function loadModule(fetchv2, delays = []) {
  const context = vm.createContext({
    URL, URLSearchParams, TextDecoder, TextEncoder, Date, Math, JSON, fetchv2,
    setTimeout: (fn, ms) => { delays.push(ms); return setImmediate(fn); },
    clearTimeout,
  });
  context.globalThis = context;
  new vm.Script(await read("index.js"), { filename: "modules/openlibrary/index.js" }).runInContext(context);
  return context.SynthetiqModule;
}

function response(body, url, status = 200) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, headers: {}, finalUrl: url, body: text, bodyDropped: false, text: async () => text, json: async () => JSON.parse(text) };
}

const FIXTURES = ["search", "search-empty", "ia-available", "lookup-sherlock", "lookup-adult", "lookup-borrowable", "lookup-nosubject", "work", "work-adult", "ia-metadata", "ia-metadata-restricted", "ia-metadata-other", "ia-metadata-nofiles", "busy"];

async function router(overrides = {}) {
  const files = {};
  for (const name of FIXTURES) files[name] = JSON.parse(await read(`fixtures/${name}.json`));
  const manifest = JSON.parse(await read("manifest.json"));
  const calls = [];
  const fetchv2 = async (url, headers, method, body, options) => {
    const u = String(url);
    calls.push({ url: u, headers, method, body, options });
    assert.equal(method, "GET");
    assert.equal(body, null);
    assert.doesNotMatch(u, /[ '"<>]/, `URL must be strict RFC 3986: ${u}`);
    const { hostname, pathname, searchParams } = new URL(u);
    assert.ok(manifest.allowedHosts.includes(hostname), `host not in allowedHosts: ${hostname}`);
    assert.match(headers["User-Agent"], /^SynthetiqBooks\//);
    if (overrides.handler) {
      const custom = overrides.handler(u, searchParams);
      if (custom) return custom;
    }
    if (hostname === "openlibrary.org" && pathname === "/search.json") {
      const q = searchParams.get("q");
      assert.match(q, /ebook_access:public/, "every Open Library query must demand public access");
      if (/ia:"/.test(q)) {
        if (q.includes("adventureofsherl0000unse")) return response(files["lookup-sherlock"], u);
        if (q.includes("quietgardens0000writ")) return response(files["lookup-adult"], u);
        if (q.includes("borrowonly0000auth")) return response(files["lookup-borrowable"], u);
        if (q.includes("untitlednotes0000writ")) return response(files["lookup-nosubject"], u);
        if (q.includes("alicesadventures00carr_9")) return response(files["lookup-sherlock"], u); // wrong record for this id
        return response(files["search-empty"], u);
      }
      if (/zzzz/.test(q)) return response(files["search-empty"], u);
      return response(files.search, u);
    }
    if (hostname === "openlibrary.org" && pathname === "/works/OL262421W.json") return response(files.work, u);
    if (hostname === "openlibrary.org" && pathname === "/works/OL900001W.json") return response(files["work-adult"], u);
    if (hostname === "archive.org" && pathname === "/advancedsearch.php") {
      const q = searchParams.get("q");
      assert.match(q, /mediatype:texts/);
      assert.match(q, /-access-restricted-item:true/);
      return response(files["ia-available"], u);
    }
    if (hostname === "archive.org" && pathname === "/metadata/adventureofsherl0000unse") return response(overrides.metadata || files["ia-metadata"], u);
    if (hostname === "archive.org" && pathname === "/metadata/alicesadventures00carr_9") return response(files["ia-metadata-other"], u);
    return response("not found", u, 404);
  };
  return { fetchv2, calls };
}

test("search lists only clean, public, downloadable EPUB/PDF books", async () => {
  const { fetchv2, calls } = await router();
  const module = await loadModule(fetchv2);
  const result = plain(await module.searchResults("sherlock holmes", 1));
  assert.deepEqual(result.items.map((item) => item.id), ["adventureofsherl0000unse", "alicesadventures00carr_9"]);
  assert.equal(result.hasMore, true);
  const [sherlock, alice] = result.items;
  assert.equal(sherlock.title, "The Adventures of Sherlock Holmes [12 stories]");
  assert.equal(sherlock.author, "Arthur Conan Doyle");
  assert.equal(sherlock.href, "https://openlibrary.org/books/OL47078012M");
  assert.equal(sherlock.image, "https://covers.openlibrary.org/b/id/6717853-M.jpg");
  assert.equal(alice.image, "https://archive.org/services/img/alicesadventures00carr_9");
  // One Open Library search plus ONE batched archive.org check - no per-card requests.
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /^https:\/\/openlibrary\.org\/search\.json\?q=ebook_access%3Apublic/);
  assert.equal(calls[1].url.startsWith("https://archive.org/advancedsearch.php?"), true);
  const joined = JSON.stringify(result);
  for (const hidden of ["Quiet Gardens", "Untitled Notes", "Sex Life", "Sounds of the Sea", "Borrow Only", "Private Cabinet", "Livre francais", "Modern Novel", "Woman of Pleasure"]) assert.doesNotMatch(joined, new RegExp(hidden));
});

test("adult-themed and empty searches return nothing without leaking", async () => {
  const { fetchv2, calls } = await router();
  const module = await loadModule(fetchv2);
  for (const query of ["erotica", "hardcore porn", "sex stories", "nude"]) {
    assert.deepEqual(plain(await module.searchResults(query, 1)), { items: [], hasMore: false });
  }
  assert.equal(calls.length, 0, "adult queries must not even reach the network");
  assert.deepEqual(plain(await module.searchResults("zzzz", 1)), { items: [], hasMore: false });
});

test("user text is reduced to plain terms before it reaches the query", async () => {
  const { fetchv2, calls } = await router();
  const module = await loadModule(fetchv2);
  await module.searchResults('alice" OR ebook_access:borrowable (x) ', 1);
  const q = new URL(calls[0].url).searchParams.get("q");
  assert.match(q, /ebook_access:public/);
  assert.doesNotMatch(q, /ebook_access:borrowable|"| or /);
  assert.match(q, /\(alice ebook access borrowable x\)$/);
});

test("requests to one host are spaced at least a second apart", async () => {
  const { fetchv2 } = await router();
  const delays = [];
  const module = await loadModule(fetchv2, delays);
  await module.searchResults("sherlock", 1);
  await module.searchResults("sherlock", 2);
  assert.ok(delays.some((ms) => ms > 0 && ms <= 1000), `expected pacing delays, got ${delays}`);
});

test("discovery home and feeds list the same verified items", async () => {
  const { fetchv2 } = await router();
  const module = await loadModule(fetchv2);
  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["popular", "rated"]);
  for (const section of home.sections) assert.equal(section.items.length, 2);
  const feed = plain(await module.discoveryFeed("rated", 3));
  assert.equal(feed.items.length, 2);
  assert.equal(typeof feed.hasMore, "boolean");
});

test("details come from the verified public edition and carry the work description", async () => {
  const { fetchv2 } = await router();
  const module = await loadModule(fetchv2);
  const details = plain(await module.extractDetails("adventureofsherl0000unse"));
  assert.equal(details.id, "adventureofsherl0000unse");
  assert.equal(details.title, "The Adventures of Sherlock Holmes [12 stories]");
  assert.match(details.description, /Twelve classic detective stories/);
  assert.equal(details.language, "en");
  const byURL = plain(await module.extractDetails("https://archive.org/details/adventureofsherl0000unse"));
  assert.equal(byURL.id, details.id);
});

test("details refuse adult, unclassified, borrow-only and unlisted items (fail closed)", async () => {
  const { fetchv2 } = await router();
  const module = await loadModule(fetchv2);
  await assert.rejects(module.extractDetails("quietgardens0000writ"), /adult or unclassified/);
  await assert.rejects(module.extractDetails("untitlednotes0000writ"), /adult or unclassified/);
  await assert.rejects(module.extractDetails("borrowonly0000auth"), /fully public/);
  await assert.rejects(module.extractDetails("not-in-open-library"), /fully public/);
  await assert.rejects(module.extractDetails("bad id/with spaces"), /Invalid/);
});

test("an adult work description blocks the details call", async () => {
  const { fetchv2 } = await router({
    handler: (u) => (u.includes("/works/OL262421W.json") ? response({ description: "A sexually explicit novel." }, u) : null),
  });
  const module = await loadModule(fetchv2);
  await assert.rejects(module.extractDetails("adventureofsherl0000unse"), /adult content is excluded/);
});

test("a failing description lookup does not break details", async () => {
  const { fetchv2 } = await router({
    handler: (u) => (u.includes("/works/OL262421W.json") ? response("nope", u, 404) : null),
  });
  const module = await loadModule(fetchv2);
  const details = plain(await module.extractDetails("adventureofsherl0000unse"));
  assert.equal(details.description, "");
});

test("resources are the item's own EPUB then PDF files, without encrypted, empty or private files", async () => {
  const { fetchv2 } = await router();
  const module = await loadModule(fetchv2);
  const resources = plain(await module.extractResources("adventureofsherl0000unse"));
  assert.deepEqual(resources.map((resource) => resource.format), ["epub", "pdf", "pdf"]);
  assert.deepEqual(resources.map((resource) => resource.fileName), ["adventureofsherl0000unse.epub", "adventureofsherl0000unse.pdf", "sub dir/odd name's (1).pdf"]);
  assert.equal(resources[0].url, "https://archive.org/download/adventureofsherl0000unse/adventureofsherl0000unse.epub");
  assert.equal(resources[2].url, "https://archive.org/download/adventureofsherl0000unse/sub%20dir/odd%20name%27s%20%281%29.pdf");
  assert.equal(resources[0].size, 5111175);
  assert.equal(resources[0].headers.Referer, "https://archive.org/details/adventureofsherl0000unse");
  for (const resource of resources) assert.doesNotMatch(resource.url, /[ '"<>()]/);
  assert.ok(!resources.some((resource) => /lcp|secret|empty/.test(resource.url)));
});

test("resources refuse restricted items, mismatched metadata and items without a file", async () => {
  for (const [name, pattern] of [["ia-metadata-restricted", /restricted/], ["ia-metadata-other", /does not belong/], ["ia-metadata-nofiles", /no freely downloadable/]]) {
    const metadata = JSON.parse(await read(`fixtures/${name}.json`));
    const { fetchv2 } = await router({ metadata });
    const module = await loadModule(fetchv2);
    await assert.rejects(module.extractResources("adventureofsherl0000unse"), pattern, name);
  }
});

test("a crafted identifier for another title cannot borrow this title's verification or files", async () => {
  const { fetchv2, calls } = await router();
  const module = await loadModule(fetchv2);
  // Open Library answers with Sherlock's record for the Alice id: it must be refused.
  await assert.rejects(module.extractResources("alicesadventures00carr_9"), /fully public/);
  assert.ok(!calls.some((call) => call.url.includes("/metadata/")), "no archive.org metadata may be read for an unverified id");
  await assert.rejects(module.extractResources("quietgardens0000writ"), /adult or unclassified/);
  await assert.rejects(module.extractResources("https://example.com/details/adventureofsherl0000unse"), /Invalid/);
});

test("a busy Open Library answer is retried, then reported as a failure", async () => {
  let seen = 0;
  const first = await router({ handler: (u) => (u.includes("openlibrary.org/search.json") && (seen += 1) === 1 ? response({ detail: "Search is temporarily unavailable. Please try again shortly." }, u) : null) });
  const module = await loadModule(first.fetchv2);
  assert.equal((await module.searchResults("sherlock", 1)).items.length, 2);
  const always = await router({ handler: (u) => (u.includes("openlibrary.org/search.json") ? response({ detail: "Search is temporarily unavailable." }, u, 503) : null) });
  const failing = await loadModule(always.fetchv2);
  await assert.rejects(failing.searchResults("sherlock", 1), /HTTP 503/);
});

test("an archive.org availability failure fails closed instead of listing unverified books", async () => {
  const { fetchv2 } = await router({ handler: (u) => (u.includes("advancedsearch.php") ? response("oops", u, 500) : null) });
  const module = await loadModule(fetchv2);
  await assert.rejects(module.searchResults("sherlock", 1), /HTTP 500/);
});

test("manifest declares every required key and hosts used by the module", async () => {
  const manifest = JSON.parse(await read("manifest.json"));
  for (const key of ["id", "familyID", "legacyIDs", "name", "version", "contractVersion", "minimumAppVersion", "contentType", "language", "contentRating", "releaseTrack", "status", "capabilities", "baseURL", "universalLink", "entry", "icon", "allowedHosts", "limits", "attribution"]) assert.ok(key in manifest, key);
  assert.deepEqual(manifest.legacyIDs, []);
  assert.equal(manifest.contentType, "publication");
  assert.equal(manifest.version, "0.1.0");
  assert.equal(manifest.releaseTrack, "beta");
  for (const host of ["openlibrary.org", "covers.openlibrary.org", "archive.org", "*.archive.org", "*.us.archive.org", "*.ca.archive.org", "*.eu.archive.org"]) assert.ok(manifest.allowedHosts.includes(host), host);
});
