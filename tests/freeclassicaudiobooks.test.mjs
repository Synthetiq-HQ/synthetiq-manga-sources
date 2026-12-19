import assert from "node:assert/strict";
import legacy from "node:assert";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const fixtures = new URL("../modules/freeclassicaudiobooks/fixtures/", import.meta.url);
const fixture = (name) => readFile(new URL(name, fixtures), "utf8");

async function loadModule(routes, calls = []) {
  const source = await readFile(new URL("../modules/freeclassicaudiobooks/index.js", import.meta.url), "utf8");
  const context = vm.createContext({
    URL, URLSearchParams, TextDecoder, TextEncoder, console, setTimeout, clearTimeout,
    fetchv2: async (url) => {
      calls.push(String(url));
      const route = routes(String(url));
      if (!route) return { ok: false, status: 404, body: "", bodyDropped: false, headers: { get: () => "" } };
      return { ok: true, status: 200, body: route.body, finalUrl: route.finalUrl || String(url), bodyDropped: false, headers: { get: () => "text/html" } };
    },
  });
  new vm.Script(source, { filename: "modules/freeclassicaudiobooks/index.js" }).runInContext(context);
  return context.SynthetiqModule;
}

async function standardRoutes() {
  const [home, p2, p3, details, adult, empty] = await Promise.all(["home.html", "page2.html", "page3.html", "details.html", "details-adult.html", "details-empty.html"].map(fixture));
  return (url) => {
    if (url.endsWith("/page2.htm")) return { body: p2 };
    if (url.endsWith("/page3.htm")) return { body: p3 };
    if (url === "https://www.freeclassicaudiobooks.com/") return { body: home };
    if (url.endsWith("/audiobooks/Adult/mp3")) return { body: adult };
    if (url.endsWith("/audiobooks/Pilgrim/mp3")) return { body: empty };
    if (url.endsWith("/audiobooks/Huck/mp3")) return { body: details, finalUrl: "https://www.freeclassicaudiobooks.com/audiobooks/Huck/mp3/" };
    return null;
  };
}

test("catalogue merges pages, dedupes titles and hides adult, folder and off-site entries", async () => {
  const calls = [];
  const module = await loadModule(await standardRoutes(), calls);
  const all = await module.searchResults("", 1);
  const titles = all.items.map((item) => item.title);
  legacy.deepEqual(titles, ["Huckleberry Finn", "Pilgrim's Progress", "Metamorphosis", "Alice in Wonderland", "Pride and Prejudice", "The Sign of the Four"]);
  assert.equal(all.hasMore, false);
  assert.equal(all.items[0].author, "Mark Twain");
  assert.equal(all.items[2].id, "freeclassicaudiobooks:audiobooks/authors/K/Kafka%2C%20Franz/Metamorphosis/mp3");
  assert.equal(all.items[2].url, "https://www.freeclassicaudiobooks.com/audiobooks/authors/K/Kafka%2C%20Franz/Metamorphosis/mp3");
  assert.equal(titles.some((title) => /adult|bible|science fiction/i.test(title)), false);
  await module.searchResults("alice", 1);
  assert.equal(calls.length, 3, "catalogue is cached per run");
});

test("search is a local token filter and returns nothing for unknown text", async () => {
  const module = await loadModule(await standardRoutes());
  legacy.deepEqual((await module.searchResults("twain")).items.map((i) => i.title), ["Huckleberry Finn"]);
  legacy.deepEqual((await module.searchResults("PRIDE prejudice")).items.map((i) => i.title), ["Pride and Prejudice"]);
  assert.equal((await module.searchResults("zzzqqq")).items.length, 0);
  assert.equal((await module.searchResults("adult romance")).items.length, 0);
});

test("details, chapters and audio use only the title's own mp3 files", async () => {
  const module = await loadModule(await standardRoutes());
  const id = "freeclassicaudiobooks:audiobooks/Huck/mp3";
  const details = await module.extractDetails(id);
  assert.equal(details.title, "Huckleberry Finn");
  assert.equal(details.chapterCount, 3);
  assert.match(details.description, /Read by Annie Coleman/);
  const chapters = await module.extractChapters(id);
  legacy.deepEqual(chapters.map((c) => c.title), ["Part 1", "Part 2", "Part 3"]);
  assert.equal(chapters[0].id, "freeclassicaudiobooks:track:audiobooks/Huck/mp3/huckfinn_01_twain_32kb.mp3");
  const audio = await module.extractAudio(chapters[1].id);
  assert.equal(audio.tracks[0].url, "https://www.freeclassicaudiobooks.com/audiobooks/Huck/mp3/huckfinn_02_twain_32kb.mp3");
  assert.equal(audio.tracks[0].format, "mp3");
});

test("adult pages, empty pages and foreign IDs are rejected", async () => {
  const module = await loadModule(await standardRoutes());
  await assert.rejects(() => module.extractDetails("freeclassicaudiobooks:audiobooks/Adult/mp3"), /content-safety filter/i);
  await assert.rejects(() => module.extractChapters("freeclassicaudiobooks:audiobooks/Pilgrim/mp3"), /no playable/i);
  await assert.rejects(() => module.extractChapters("https://example.com/audiobooks/Huck/mp3"), /Invalid/i);
  await assert.rejects(() => module.extractChapters("freeclassicaudiobooks:../etc/passwd"), /Invalid/i);
  await assert.rejects(() => module.extractAudio("freeclassicaudiobooks:track:audiobooks/Huck/mp3/x.zip"), /Invalid/i);
  await assert.rejects(() => module.extractAudio("https://evil.example.com/a.mp3"), /Invalid/i);
});

test("bot-check or failed catalogue pages throw instead of returning an empty list", async () => {
  const blocked = await loadModule(() => ({ body: "<html>Just a moment... challenge-platform</html>" }));
  await assert.rejects(() => blocked.searchResults("alice"), /bot-check/i);
  const down = await loadModule(() => null);
  await assert.rejects(() => down.discoveryHome(), /HTTP 404/);
});

test("discovery exposes popular and catalogue feeds", async () => {
  const module = await loadModule(await standardRoutes());
  const home = await module.discoveryHome();
  assert.equal(home.sections[0].id, "popular");
  assert.equal(home.sections[0].items.length, 3);
  assert.equal((await module.discoveryFeed("catalogue", 1)).items.length, 6);
  await assert.rejects(() => module.discoveryFeed("nope", 1), /not supported/);
});

test("manifest is a beta audio module limited to the source host", async () => {
  const manifest = JSON.parse(await readFile(new URL("modules/freeclassicaudiobooks/manifest.json", root), "utf8"));
  assert.equal(manifest.contentType, "audio");
  assert.equal(manifest.version, "0.1.0");
  assert.equal(manifest.releaseTrack, "beta");
  legacy.deepEqual(manifest.allowedHosts, ["freeclassicaudiobooks.com", "www.freeclassicaudiobooks.com", "*.freeclassicaudiobooks.com"]);
  const index = JSON.parse(await readFile(new URL("index.json", root), "utf8"));
  assert.ok(index.modules.some((entry) => entry.id === "freeclassicaudiobooks"));
});
