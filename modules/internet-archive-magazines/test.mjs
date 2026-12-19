import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");
const fixture = (name) => read(`modules/internet-archive-magazines/fixtures/${name}`);

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, headers: {}, body, bodyDropped: false, text: async () => body, json: async () => JSON.parse(body) };
}

async function loadModule(fetchv2) {
  const context = vm.createContext({ URL, URLSearchParams, TextDecoder, TextEncoder, setTimeout, clearTimeout, fetchv2 });
  context.globalThis = context;
  new vm.Script(await read("modules/internet-archive-magazines/index.js"), { filename: "index.js" }).runInContext(context);
  return context.SynthetiqModule;
}

const plain = (value) => JSON.parse(JSON.stringify(value));

async function setup() {
  const calls = [];
  const search = await fixture("search.json");
  const metadata = {
    "open-magazine-1": await fixture("metadata-open.json"),
    "open-magazine-2": await fixture("metadata-pdf-only.json"),
    "mens-fixture": await fixture("metadata-adult.json"),
    "restricted-fixture": await fixture("metadata-restricted.json"),
    "erotic-fixture": await fixture("metadata-adult-text.json"),
    "unclassifiable-fixture": await fixture("metadata-unclassifiable.json"),
    "wrongscope-fixture": await fixture("metadata-wrongscope.json"),
  };
  const module = await loadModule(async (url, headers, method) => {
    calls.push({ url, headers, method });
    if (url.startsWith("https://archive.org/advancedsearch.php?")) return response(search);
    const match = url.match(/^https:\/\/archive\.org\/metadata\/([^/?]+)/);
    if (match && metadata[match[1]]) return response(metadata[match[1]]);
    return response("{}", 404);
  });
  return { module, calls };
}

test("search is scoped to the two collections and applies the fail-closed gate", async () => {
  const { module, calls } = await setup();
  const result = await module.searchResults("magazine", 1);
  assert.deepEqual(plain(result.items.map((item) => item.id)), ["open-magazine-1", "open-magazine-2", "french-fixture"]);
  assert.equal(result.hasMore, true);
  const query = decodeURIComponent(new URL(calls[0].url).searchParams.get("q"));
  assert.match(query, /collection:\(magazine_rack OR computermagazines\)/);
  assert.match(query, /mediatype:texts/);
  assert.match(query, /-access-restricted-item:true/);
  assert.match(query, /-collection:\(deemphasize OR "no-preview" OR adultmagazines/);
  assert.match(query, /mensmagazines_post70s/);
  assert.match(query, /title:\(magazine\)/);
  assert.equal(result.items[0].href, "https://archive.org/details/open-magazine-1");
});

test("search escapes user text so it cannot inject Lucene clauses", async () => {
  const { module, calls } = await setup();
  await module.searchResults('byte" OR collection:everything -x', 1);
  const query = decodeURIComponent(new URL(calls[0].url).searchParams.get("q"));
  assert.ok(!query.includes('byte"'));
  assert.match(query, /title:\(byte AND collection AND everything AND x\)/);
});

test("home has one popular and one latest section per collection", async () => {
  const { module, calls } = await setup();
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), [
    "magazine-rack-popular", "magazine-rack-latest", "computer-magazines-popular", "computer-magazines-latest",
  ]);
  assert.ok(home.sections.every((section) => section.items.length === 3));
  const queries = calls.map((call) => decodeURIComponent(new URL(call.url).searchParams.get("q")));
  assert.match(queries[0], /collection:\(magazine_rack\)/);
  assert.match(queries[2], /collection:\(computermagazines\)/);
  const feed = await module.discoveryFeed("computer-magazines-latest", 2);
  assert.equal(feed.items.length, 3);
});

test("details and resources hide adult, restricted, unclassifiable and out-of-scope items", async () => {
  const { module } = await setup();
  for (const id of ["mens-fixture", "restricted-fixture", "erotic-fixture", "unclassifiable-fixture", "wrongscope-fixture"]) {
    await assert.rejects(() => module.extractDetails(id), /hidden by the magazine content filter/, id);
    await assert.rejects(() => module.extractResources(id), /hidden by the magazine content filter/, id);
  }
  await assert.rejects(() => module.extractDetails("not a valid id!"), /Invalid Internet Archive identifier/);
});

test("details map metadata and resources list EPUB first, then PDFs, public files only", async () => {
  const { module } = await setup();
  const details = plain(await module.extractDetails("open-magazine-1"));
  assert.equal(details.title, "Fixture Computer Magazine Issue 1");
  assert.equal(details.description, "An issue about home computers .");
  assert.equal(details.author, "Fixture Press");
  assert.equal(details.image, "https://archive.org/services/img/open-magazine-1");
  const resources = plain(await module.extractResources("open-magazine-1"));
  assert.deepEqual(resources, [
    { format: "epub", url: "https://archive.org/download/open-magazine-1/Fixture%20Mag%201.epub", fileName: "Fixture Mag 1.epub", size: 2097152, headers: { Referer: "https://archive.org/details/open-magazine-1" } },
    { format: "pdf", url: "https://archive.org/download/open-magazine-1/Fixture%20Mag%201.pdf", fileName: "Fixture Mag 1.pdf", size: 5242880, headers: { Referer: "https://archive.org/details/open-magazine-1" } },
    { format: "pdf", url: "https://archive.org/download/open-magazine-1/Fixture%20Mag%201_text.pdf", fileName: "Fixture Mag 1_text.pdf", size: 4096, headers: { Referer: "https://archive.org/details/open-magazine-1" } },
    { format: "pdf", url: "https://archive.org/download/open-magazine-1/sub/dir.pdf", fileName: "sub/dir.pdf", size: 5000, headers: { Referer: "https://archive.org/details/open-magazine-1" } },
  ]);
  const pdfOnly = plain(await module.extractResources("open-magazine-2"));
  assert.deepEqual(pdfOnly.map((resource) => resource.fileName), ["Rack Mag_text.pdf", "Rack Mag.pdf"]);
});
