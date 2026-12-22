import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const fixture = (name) => readFile(new URL(`modules/classicshorts/fixtures/${name}`, root), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, headers: {}, body, bodyDropped: false, text: async () => body };
}

async function loadModule(overrides = {}) {
  const calls = [];
  const context = vm.createContext({
    URL, URLSearchParams, TextDecoder, TextEncoder, Date, JSON,
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout() {},
    fetchv2: async (url, headers, method) => {
      calls.push(url);
      assert.equal(method, "GET");
      const parsed = new URL(url);
      assert.equal(parsed.protocol, "https:");
      assert.ok(["www.classicshorts.com", "classicshorts.com"].includes(parsed.hostname), `unexpected host ${parsed.hostname}`);
      for (const [needle, reply] of Object.entries(overrides)) if (url.includes(needle)) return reply;
      const group = url.match(/\/abc\/([a-z]-[a-z])\.html$/);
      if (group) return response(await fixture(`group-${group[1]}.html`));
      if (url.endsWith("/stories/lotry.html")) return response(await fixture("story-stub.html"));
      if (url.endsWith("/stories/raunchy.html")) return response(await fixture("story-explicit.html"));
      if (url.endsWith("/stories/vrtclfld.html")) return response(await fixture("story-hardwrap.html"));
      if (/\/stories\/[A-Za-z0-9_-]+\.html$/.test(url)) return response(await fixture("story.html"));
      return response("", 404);
    },
  });
  context.globalThis = context;
  new vm.Script(await readFile(new URL("modules/classicshorts/index.js", root), "utf8"), { filename: "modules/classicshorts/index.js" }).runInContext(context);
  return { module: context.SynthetiqModule, calls };
}

test("lists the five index pages, hides reviewed titles and filters locally", async () => {
  const { module, calls } = await loadModule();
  const all = plain(await module.searchResults("", 1));
  const titles = all.items.map((item) => item.title);
  assert.deepEqual(titles, ["An Affair of State", "Araby", "Eva Is Inside Her Cat", "The Gift of the Magi", "The Magic Shop & Other Tales", "The Black Cat", "A Fixture Tale", "The Tell-Tale Heart", "The Vertical Fields"]);
  assert.equal(titles.includes("Moonlight"), false, "reviewed adult-themed title is hidden");
  assert.equal(titles.includes("The Lottery"), false, "removed story is hidden");
  assert.equal(all.hasMore, false);
  assert.equal(calls.length, 5, "one request per index page");
  assert.deepEqual(plain(all.items[0]), {
    id: "https://www.classicshorts.com/stories/aos.html",
    href: "https://www.classicshorts.com/stories/aos.html",
    title: "An Affair of State",
    author: "Guy de Maupassant",
    image: "",
    genres: ["Short story"],
  });
  assert.equal(all.items.find((item) => /eva/.test(item.id)).author, "Gabriel Garcia Marquez");
  assert.equal(all.items.find((item) => /gift/.test(item.id)).author, "O. Henry (William Sydney Porter)");
  assert.deepEqual(plain(await module.searchResults("POE")).items.map((item) => item.title), ["The Black Cat", "The Tell-Tale Heart"]);
  assert.deepEqual(plain(await module.searchResults("maupassant araby")).items, []);
  assert.deepEqual(plain(await module.searchResults("zzzqqq")), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("moonlight")).items, []);
  assert.equal(calls.length, 5, "searches reuse the cached catalogue");
});

test("discovery home and feeds", async () => {
  const { module } = await loadModule();
  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["a-d", "e-h", "i-m", "n-s", "t-z"]);
  assert.equal(home.sections[0].items.length, 2);
  assert.deepEqual(plain(await module.discoveryFeed("n-s", 1)).items.map((item) => item.title), ["The Black Cat", "A Fixture Tale"]);
  assert.equal(plain(await module.discoveryFeed("authors", 1)).items[0].author, "Edgar Allan Poe");
  assert.deepEqual(plain(await module.discoveryFeed("nope", 1)), { items: [], hasMore: false });
});

test("details, chapters and text for a story", async () => {
  const { module } = await loadModule();
  const id = "https://www.classicshorts.com/stories/aos.html";
  const details = plain(await module.extractDetails(id));
  assert.equal(details.title, "An Affair of State");
  assert.equal(details.author, "Guy de Maupassant");
  assert.match(details.description, /1850-1893/);
  assert.match(details.description, /3,642 words/);
  const chapters = plain(await module.extractChapters(id));
  assert.deepEqual(chapters, [{ id, href: id, number: 1, title: "An Affair of State", language: "en" }]);
  const text = plain(await module.extractText(chapters[0].id));
  assert.equal(text.title, "An Affair of State");
  assert.match(text.content, /^An Affair of State\nGuy de Maupassant\n\nParis had just heard of the disaster of Sedan\./);
  assert.match(text.content, /caf\u00e9s of the smallest villages/);
  assert.match(text.content, /"Long live the Republic!"/);
  assert.equal(/<|dictionary\.reference/.test(text.content), false);
  assert.deepEqual(plain(await module.extractText("/stories/aos.html")).title, "An Affair of State");
});

test("hard-wrapped source lines become one paragraph; <br> stays a line break", async () => {
  const { module } = await loadModule();
  const text = plain(await module.extractText("https://www.classicshorts.com/stories/vrtclfld.html"));
  assert.match(text.content, /Christmas Eve around 1942, when I was a boy, after having the traditional punch/);
  assert.match(text.content, /greater action\.\nA second line/);
});

test("refuses hidden, unlisted, removed, explicit, foreign and malformed references", async () => {
  const { module } = await loadModule();
  for (const id of [
    "https://www.classicshorts.com/stories/moonlight.html", // reviewed and hidden
    "https://www.classicshorts.com/stories/Moonlight.html", // case variant of a hidden title
    "https://www.classicshorts.com/stories/lotry.html", // removed by the site owner
    "https://www.classicshorts.com/stories/notlisted.html", // not on any index page
    "https://www.classicshorts.com/stories/raunchy.html", // listed, but the content gate trips
    "https://evil.example/stories/aos.html",
    "https://www.classicshorts.com/stories/../bib.html",
    "https://www.classicshorts.com/bib.html",
    "javascript:alert(1)",
    "",
  ]) {
    await assert.rejects(module.extractText(id), undefined, id);
    await assert.rejects(module.extractChapters(id), undefined, id);
    await assert.rejects(module.extractDetails(id), undefined, id);
  }
});

test("fails closed on challenge pages, empty bodies and HTTP errors", async () => {
  const challenge = await loadModule({ "/stories/aos.html": response(await fixture("story-challenge.html")) });
  await assert.rejects(challenge.module.extractText("https://www.classicshorts.com/stories/aos.html"), /verification/);
  const empty = await loadModule({ "/abc/a-d.html": response("") });
  await assert.rejects(empty.module.searchResults("poe"), /empty/);
  const down = await loadModule({ "/abc/a-d.html": response("nope", 404) });
  await assert.rejects(down.module.searchResults("poe"), /HTTP 404/);
});
