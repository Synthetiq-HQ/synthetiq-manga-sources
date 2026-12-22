import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const plain = (value) => JSON.parse(JSON.stringify(value));
const BASE = "https://juinjutsureader.ovh";
const fixture = (name) => readFile(new URL(`modules/juinjutsu/fixtures/${name}`, root), "utf8");

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, headers: {}, body, bodyDropped: false, text: async () => body };
}

async function loadModule(overrides = {}) {
  const calls = [];
  const f = Object.fromEntries(await Promise.all(["directory", "latest", "search", "details", "details-beta", "series-adult", "chapter", "chapter-adult", "chapter-foreign"].map(async (n) => [n, await fixture(`${n}.html`)])));
  const fetchv2 = async (url, headers, method, body, options) => {
    const parsed = new URL(url);
    calls.push({ url, headers, method, body, options });
    assert.equal(parsed.hostname, "juinjutsureader.ovh");
    const path = parsed.pathname;
    if (overrides.route) {
      const early = overrides.route(path, f);
      if (early !== undefined) return response(early);
    }
    if (path === "/search/") return response(f.search);
    if (path.startsWith("/directory/")) return response(f.directory);
    if (path.startsWith("/latest/")) return response(f.latest);
    if (path === "/series/fixture-adult/") return response(f["series-adult"]);
    if (path === "/series/fixture-beta/") return response(f["details-beta"]);
    if (path.startsWith("/series/")) return response(f.details);
    if (path.startsWith("/read/fixture-adult/")) return response(f["chapter-adult"]);
    if (path.startsWith("/read/fixture-beta/")) return response(f["chapter-foreign"]);
    if (path.startsWith("/read/")) return response(f.chapter);
    return response("not found", 404);
  };
  const context = vm.createContext({ URL, URLSearchParams, TextDecoder, TextEncoder, setTimeout: (cb) => { cb(); return 0; }, clearTimeout, fetchv2 });
  context.globalThis = context;
  const source = await readFile(new URL("modules/juinjutsu/index.js", root), "utf8");
  new vm.Script(source, { filename: "modules/juinjutsu/index.js" }).runInContext(context);
  return { module: context.SynthetiqModule, calls };
}

test("manifest has the required keys, one host and no User-Agent need", async () => {
  const manifest = JSON.parse(await readFile(new URL("modules/juinjutsu/manifest.json", root), "utf8"));
  assert.deepEqual(manifest.allowedHosts, ["juinjutsureader.ovh"]);
  assert.equal(manifest.language, "it");
  assert.deepEqual(manifest.legacyIDs, []);
  assert.equal(manifest.baseURL, BASE);
  const { module, calls } = await loadModule();
  await module.extractChapters(`${BASE}/series/fixture-alpha`);
  assert.ok(calls.every((c) => !Object.keys(c.headers).some((k) => k.toLowerCase() === "user-agent")));
});

test("directory feed lists clean titles, hides the site's adult gate, checks unknown titles live (max 5)", async () => {
  const { module, calls } = await loadModule();
  const result = plain(await module.discoveryFeed("series", 1));
  assert.deepEqual(result.items.map((i) => i.title), ["Fixture Alpha", "Fixture & Beta"]);
  assert.equal(result.items[0].id, `${BASE}/series/fixture-alpha`);
  assert.match(result.items[0].image, /^https:\/\/juinjutsureader\.ovh\/content\/comics\/fixture-alpha_abc123\/thumb_/);
  assert.equal(result.hasMore, true);
  assert.ok(calls.filter((c) => c.url.includes("/series/")).length <= 5);
  assert.ok(calls.some((c) => c.url === `${BASE}/directory/`));
  await module.discoveryFeed("series", 2);
  assert.ok(calls.some((c) => c.url === `${BASE}/directory/2/`));
});

test("snapshot-hidden titles are never listed and cost no request; snapshot-clean titles need no check", async () => {
  const card = (slug, title) => `<div class="series_element"><div class="title"><a href="${BASE}/series/${slug}/" title="${title}">${title}</a></div></div>`;
  const { module, calls } = await loadModule({
    route: (path) => (path.startsWith("/directory/")
      ? card("baka-to-boing", "Baka to Boing") + card("lily", "Lily") + card("sono-il-protagonista-di-un-harem-manga-ma-sono-gay-e-ogni-giorno-e-un-inferno", "x") + card("one-piece", "One Piece") + card("hentai-something", "Hentai Something")
      : undefined),
  });
  const result = plain(await module.discoveryFeed("series", 1));
  assert.deepEqual(result.items.map((i) => i.title), ["One Piece"]);
  assert.equal(calls.filter((c) => c.url.includes("/series/")).length, 0);
});

test("latest feed groups by series, fills snapshot covers and hides adult gates", async () => {
  const { module } = await loadModule({
    route: (path) => (path.startsWith("/latest/")
      ? `<div class="list_elements"><div class="group"><div class="title_manga"><a href="${BASE}/series/one-piece/" title="One Piece">One Piece</a></div><div class="element"></div></div><div class="group"><div class="title_manga"><a href="${BASE}/series/fixture-adult/" title="Fixture Adult Gate">Fixture Adult Gate</a></div></div><a class="gbuttonrightleft btn" href="x">Successivo</a></div>`
      : undefined),
  });
  const result = plain(await module.discoveryFeed("latest", 1));
  assert.deepEqual(result.items.map((i) => i.title), ["One Piece"]);
  assert.match(result.items[0].image, /^https:\/\/juinjutsureader\.ovh\/content\/comics\/one-piece_/);
  assert.equal(result.hasMore, true);
  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((s) => s.id), ["latest", "series"]);
});

test("search posts the form and filters adult results; empty and nonsense queries return nothing", async () => {
  const { module, calls } = await loadModule();
  const result = plain(await module.searchResults("fixture", 1));
  const post = calls.find((c) => c.url === `${BASE}/search/`);
  assert.equal(post.method, "POST");
  assert.equal(post.body, "search=fixture");
  assert.equal(post.headers["Content-Type"], "application/x-www-form-urlencoded");
  assert.deepEqual(result.items.map((i) => i.title), ["Fixture Alpha", "Fixture & Beta"]);
  assert.equal(result.hasMore, false);
  assert.deepEqual(plain(await module.searchResults("fixture", 2)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("", 1)), { items: [], hasMore: false });
  const none = await loadModule({ route: (path) => (path === "/search/" ? "<div class=\"series_content\"></div>" : undefined) });
  assert.deepEqual(plain(await none.module.searchResults("zzzz", 1)), { items: [], hasMore: false });
});

test("details parse author, description (SEO line removed) and refuse the adult gate", async () => {
  const { module } = await loadModule();
  const details = plain(await module.extractDetails(`${BASE}/series/fixture-alpha/`));
  assert.equal(details.title, "Fixture alpha");
  assert.deepEqual(details.authors, ["Fixture Author", "Fixture Artist"]);
  assert.equal(details.description, "A fixture summary for the parser.");
  assert.equal(details.image, `${BASE}/content/comics/fixture-alpha_abc123/thumb_cover.jpg`);
  await assert.rejects(() => module.extractDetails(`${BASE}/series/fixture-adult/`), /adult-content gate/);
  await assert.rejects(() => module.extractDetails("https://evil.example/series/x/"), /Invalid/);
});

test("chapters are newest-first, owned by the series and refused for adult-gated series", async () => {
  const { module } = await loadModule();
  const chapters = plain(await module.extractChapters(`${BASE}/series/fixture-alpha`));
  assert.deepEqual(chapters.map((c) => c.number), [3, 2.5, 1]);
  assert.equal(chapters[0].id, `${BASE}/read/fixture-alpha/it/0/3/`);
  assert.equal(chapters[0].releaseDate, "2026-12-20");
  assert.equal(chapters[0].language, "it");
  const beta = plain(await module.extractChapters(`${BASE}/series/fixture-beta`));
  assert.ok(beta.every((c) => c.id.startsWith(`${BASE}/read/fixture-beta/`)));
  await assert.rejects(() => module.extractChapters(`${BASE}/series/fixture-adult`), /content policy/);
  await assert.rejects(() => module.extractChapters(`${BASE}/series/harem-title`), /content policy|Invalid/);
});

test("images: hidden pages skipped, strict URLs, Referer header, ownership enforced", async () => {
  const { module, calls } = await loadModule();
  const pages = plain(await module.extractImages(`${BASE}/read/fixture-alpha/it/0/3/`));
  assert.deepEqual(pages.map((p) => p.url), [
    `${BASE}/content/comics/fixture-alpha_abc123/3-0-tre_def456/00.jpg`,
    `${BASE}/content/comics/fixture-alpha_abc123/3-0-tre_def456/01.png`,
    `${BASE}/content/comics/fixture-alpha_abc123/3-0-tre_def456/03%20a.jpg`,
  ]);
  assert.ok(pages.every((p) => p.headers.Referer === `${BASE}/`));
  // the series safety check runs first, then the chapter page
  assert.equal(calls[0].url, `${BASE}/series/fixture-alpha/`);
  // pages of another series are refused (chapter of fixture-beta serves foreign files)
  await assert.rejects(() => module.extractImages(`${BASE}/read/fixture-beta/it/0/3/`), /does not belong/);
  // adult-gated series: refused at the series check
  await assert.rejects(() => module.extractImages(`${BASE}/read/fixture-adult/it/0/1/`), /content policy/);
  // crafted ids
  for (const bad of ["https://evil.example/read/fixture-alpha/it/0/3/", `${BASE}/read/../x/it/0/1/`, `${BASE}/series/fixture-alpha`, `${BASE}/read/fixture-alpha/it/0/`]) {
    await assert.rejects(() => module.extractImages(bad), /Invalid/);
  }
});

test("a chapter page that turns into the adult gate is refused, and group-suffixed chapter ids parse", async () => {
  const { module } = await loadModule({ route: (path, f) => (path.startsWith("/read/") ? f["chapter-adult"] : undefined) });
  await assert.rejects(() => module.extractImages(`${BASE}/read/fixture-alpha/it/0/3/`), /adult-content gate/);
  const ok = await loadModule();
  const pages = await ok.module.extractImages(`${BASE}/read/fixture-alpha/it/0/1/0/juin-jutsu-team/`);
  assert.ok(pages.length > 0);
  assert.equal(ok.calls[1].url, `${BASE}/read/fixture-alpha/it/0/1/0/juin-jutsu-team/`);
});

test("bot-check pages and empty responses throw", async () => {
  const challenge = await loadModule({ route: () => "<title>Just a moment...</title>" });
  await assert.rejects(() => challenge.module.discoveryFeed("series", 1), /bot-check/);
  const empty = await loadModule({ route: (path) => (path.startsWith("/series/") ? "<html></html>" : undefined) });
  await assert.rejects(() => empty.module.extractChapters(`${BASE}/series/fixture-alpha`), /content policy/);
});
