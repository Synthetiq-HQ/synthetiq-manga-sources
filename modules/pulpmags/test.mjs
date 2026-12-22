import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));

async function setup(overrides = {}) {
  const calls = [];
  const page = await read("modules/pulpmags/fixtures/details.html");
  const context = vm.createContext({
    URL, URLSearchParams, TextDecoder, TextEncoder, setTimeout, clearTimeout,
    fetchv2: async (url, headers, method) => {
      calls.push({ url, headers, method });
      if (overrides[url]) return overrides[url];
      if (url === "https://www.pulpmags.org/content/view/issues/argosy.html") return { ok: true, status: 200, text: async () => page };
      return { ok: false, status: 404, text: async () => "" };
    },
  });
  context.globalThis = context;
  new vm.Script(await read("modules/pulpmags/index.js"), { filename: "index.js" }).runInContext(context);
  return { module: context.SynthetiqModule, calls };
}

test("search finds a series by name without any request and builds strict URLs", async () => {
  const { module, calls } = await setup();
  const result = plain(await module.searchResults("argosy", 1));
  assert.ok(result.items.length >= 10);
  assert.equal(calls.length, 0);
  const first = result.items[0];
  assert.match(first.id, /^argosy\/[a-z]{3}\d{8}$/);
  assert.match(first.image, /^https:\/\/www\.pulpmags\.org\/content\/view\/issues\/assets\/cov\/[A-Za-z0-9%_.'-]+$/);
  assert.match(first.href, /^https:\/\/www\.pulpmags\.org\/content\/view\/issues\/argosy\.html#/);
});

test("search matches issue labels and returns nothing for nonsense and adult terms", async () => {
  const { module } = await setup();
  const byYear = plain(await module.searchResults("1905", 1));
  assert.ok(byYear.items.some((item) => item.id === "argosy/arg19050800"));
  assert.equal(plain(await module.searchResults("zzqqxxnotamagazine")).items.length, 0);
  for (const query of ["sex", "erotic", "nude", "porn", "saucy", "breezy", "snappy", "ginger"]) {
    assert.equal(plain(await module.searchResults(query)).items.length, 0, query);
  }
});

test("hidden series never appear in search, home or feeds", async () => {
  const { module } = await setup();
  const hidden = /^(?:breezy-stories|saucy-stories|snappy-stories|snappy-magazine|live-stories|ginger-stories|merry-magazine|thrills-incorporated|dime-mystery-magazine|cavalier|world-fiction|wide-awake-magazine)\//;
  const ids = [];
  for (let page = 1; page <= 20; page += 1) {
    const result = plain(await module.searchResults("", page));
    result.items.forEach((item) => ids.push(item.id));
    if (!result.hasMore) break;
  }
  assert.ok(ids.length > 200);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.filter((id) => hidden.test(id)).length, 0);
  const home = plain(await module.discoveryHome());
  assert.ok(home.sections.length >= 5);
  assert.equal(home.sections.flatMap((section) => section.items).filter((item) => hidden.test(item.id)).length, 0);
  assert.ok(plain(await module.discoveryFeed("scifi", 1)).items.length > 0);
});

test("details and resources come from the live series page and return the site's PDF", async () => {
  const { module, calls } = await setup();
  const details = plain(await module.extractDetails("argosy/arg19050800"));
  assert.equal(details.title, "Argosy (August 1905)");
  const resources = plain(await module.extractResources("argosy/arg19050800"));
  assert.deepEqual(resources.map((resource) => [resource.format, resource.url]), [["pdf", "https://www.pulpmags.org/collections/pdf/arg19050800.pdf"]]);
  assert.equal(resources[0].headers.Referer, "https://www.pulpmags.org/");
  assert.ok(calls.every((call) => call.url.startsWith("https://www.pulpmags.org/")));
});

test("ownership: ids for hidden, unknown or unlisted issues are refused", async () => {
  const { module } = await setup();
  await assert.rejects(() => module.extractResources("saucy-stories/sau19190500"), /hidden/);
  await assert.rejects(() => module.extractResources("breezy-stories/bre19160300"), /hidden/);
  await assert.rejects(() => module.extractResources("not-a-series/abc19050800"), /reviewed catalogue/);
  await assert.rejects(() => module.extractResources("argosy/ams19260500"), /not listed/);
  await assert.rejects(() => module.extractResources("argosy/../../etc"), /Invalid/);
  await assert.rejects(() => module.extractDetails("https://evil.example/argosy.html#arg19050800"), /Invalid/);
});

test("an empty or challenge page is an error, not an empty list", async () => {
  const { module } = await setup({ "https://www.pulpmags.org/content/view/issues/argosy.html": { ok: true, status: 200, text: async () => "<html>Just a moment...</html>" } });
  await assert.rejects(() => module.extractDetails("argosy/arg19050800"));
});
