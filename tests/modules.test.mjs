import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../", import.meta.url);

async function text(path) {
  return readFile(new URL(path, root), "utf8");
}

async function json(path) {
  return JSON.parse(await text(path));
}

async function loadModule(path, bridges) {
  const context = vm.createContext({ URL, URLSearchParams, TextDecoder, TextEncoder, setTimeout, clearTimeout, ...bridges });
  context.globalThis = context;
  new vm.Script(await text(path), { filename: path }).runInContext(context);
  return context;
}

function response(body, status = 200, headers = {}) {
  return { ok: status >= 200 && status < 300, status, headers, body };
}

test("WeebCentral parses direct HTTP fixtures and preserves every chapter", async () => {
  const manifest = await json("modules/weebcentral/manifest.json");
  assert.ok(
    manifest.allowedHosts.includes("*.lowee.us"),
    "WeebCentral serves less-common series from official.lowee.us",
  );

  const fixtures = {
    search: await text("modules/weebcentral/fixtures/search.html"),
    details: await text("modules/weebcentral/fixtures/details.html"),
    chapters: await text("modules/weebcentral/fixtures/chapters.html"),
    images: await text("modules/weebcentral/fixtures/images.html"),
    expected: await json("modules/weebcentral/fixtures/expected.json"),
  };
  const calls = [];
  const module = await loadModule("modules/weebcentral/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(typeof url, "string");
      calls.push({ url, headers, method, body, options });
      if (url.includes("text=challenge")) {
        return response([
          "<title>400 | Weeb Central</title>",
          '<link rel="canonical" href="https://weebcentral.com/400">',
          '<a href="/series/random"><h2>Verification Required</h2></a>',
        ].join("\n"));
      }
      if (url.includes("/search/data?")) return response(fixtures.search);
      if (url.endsWith("/search")) {
        return response([
          '<input name="included_tag" value="Comedy">',
          '<input name="included_tag" value="Horror">',
        ].join("\n"));
      }
      if (url.endsWith("/full-chapter-list")) return response(fixtures.chapters);
      if (url.includes("/images?")) return response(fixtures.images);
      if (url.includes("/series/")) return response(fixtures.details);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(search)), fixtures.expected.search);
  assert.match(calls[0].url, /adult=False/);

  const challenge = await module.searchResults("challenge", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(challenge)), { items: [], hasMore: false });

  const home = await module.discoveryHome();
  assert.equal(home.sections.find((section) => section.id === "niche").items.length, 2);
  const nicheFeedCall = calls.find((call) => call.url.includes("sort=Subscribers"));
  assert.ok(nicheFeedCall, "Niche Gems must use a supported low-subscriber sort");
  assert.match(nicheFeedCall.url, /order=Ascending/);
  assert.equal(calls.some((call) => call.url.includes("sort=Oldest")), false);

  const nicheEnvelope = "__niche__:" + JSON.stringify({
    text: "",
    tags: ["Comedy", "Horror"],
    excludeTags: ["Romance"],
    status: "Ongoing",
  });
  const niche = await module.searchResults(nicheEnvelope, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(niche)), fixtures.expected.search);
  const nicheURL = new URL(calls.at(-1).url);
  assert.deepEqual(nicheURL.searchParams.getAll("included_tag"), ["Comedy", "Horror"]);
  assert.deepEqual(nicheURL.searchParams.getAll("excluded_tag"), ["Romance"]);
  assert.equal(nicheURL.searchParams.get("included_status"), "Ongoing");
  assert.equal(nicheURL.searchParams.get("offset"), "32");
  assert.equal(nicheURL.searchParams.get("adult"), "False");

  const tags = await module.extractTags();
  assert.ok(tags.includes("Comedy"));
  assert.ok(tags.includes("Horror"));

  const details = await module.extractDetails(search.items[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(details)), {
    ...fixtures.expected.details,
    genres: ["Adventure", "Comedy", "Horror"],
  });

  const chapters = await module.extractChapters(search.items[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(chapters)), fixtures.expected.chapters);

  const pages = await module.extractImages(chapters[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(pages)), fixtures.expected.images);
});

test("Atsu uses direct APIs, keeps complete chapters, and filters source-marked adult titles", async () => {
  const fixtures = {
    search: await text("modules/atsu/fixtures/search.json"),
    details: await text("modules/atsu/fixtures/details.html"),
    chapters: await text("modules/atsu/fixtures/chapters.json"),
    pages: await text("modules/atsu/fixtures/pages.json"),
    expected: await json("modules/atsu/fixtures/expected.json"),
  };
  const calls = [];
  const module = await loadModule("modules/atsu/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(method, "GET");
      assert.equal(body, null);
      assert.equal(headers.Referer, "https://atsu.moe/");
      calls.push({ url, options });
      if (url.includes("/collections/manga/documents/search?")) return response(fixtures.search);
      if (url.endsWith("/api/search/popular")) {
        return response(JSON.stringify({ items: JSON.parse(fixtures.search).hits.map((hit) => hit.document) }));
      }
      if (url.includes("/api/manga/info?mangaId=fixture-safe")) return response(fixtures.chapters);
      if (url.includes("/api/read/chapter?mangaId=fixture-safe&chapterId=fixture-chapter-1")) return response(fixtures.pages);
      if (url.endsWith("/manga/fixture-safe")) return response(fixtures.details);
      throw new Error(`Unexpected Atsu URL: ${url}`);
    },
  });

  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(search)), fixtures.expected.search);
  assert.equal(search.items.some((item) => item.id === "fixture-adult"), false);
  assert.equal(search.items.some((item) => item.id === "fixture-novel"), false);

  const details = await module.extractDetails(search.items[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(details)), fixtures.expected.details);

  const chapters = await module.extractChapters(details.id);
  assert.deepEqual(JSON.parse(JSON.stringify(chapters)), fixtures.expected.chapters);
  assert.equal(chapters.some((chapter) => chapter.id.includes("fixture-empty")), false);

  const images = await module.extractImages(chapters[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(images)), fixtures.expected.images);
  assert.ok(images.every((image) => image.url.startsWith("https://cdn.atsu.moe/static/pages/")));
  assert.ok(images.every((image) => !image.url.startsWith("https://atsu.moe/")));

  const discovery = await module.discoveryHome();
  assert.ok(discovery.sections.every((section) => section.items.every((item) => item.id !== "fixture-adult")));
  assert.ok(calls.every((call) => call.options.maxBytesHint <= 2 * 1024 * 1024));
});

test("Internet Archive format modules expose only safe, supported files", async () => {
  const fixtures = {
    search: await text("modules/internet-archive/fixtures/search.json"),
    open: await text("modules/internet-archive/fixtures/metadata-open.json"),
    statusOpen: await text("modules/internet-archive/fixtures/metadata-status-open.json"),
    closed: await text("modules/internet-archive/fixtures/metadata-closed.json"),
    unsupported: await text("modules/internet-archive/fixtures/metadata-unsupported.json"),
    oversized: await text("modules/internet-archive/fixtures/metadata-oversized.json"),
    book: await text("modules/internet-archive/fixtures/text.txt"),
    scandata: await text("modules/internet-archive/fixtures/scandata.xml"),
    expected: await json("modules/internet-archive/fixtures/expected.json"),
  };
  const fetchv2 = async (url) => {
    assert.equal(typeof url, "string");
    if (url.includes("/advancedsearch.php?")) return response(fixtures.search);
    if (url.includes("/metadata/open-fixture")) return response(fixtures.open);
    if (url.includes("/metadata/status-open-fixture")) return response(fixtures.statusOpen);
    if (url.includes("/metadata/closed-fixture")) return response(fixtures.closed);
    if (url.includes("/metadata/unsupported-fixture")) return response(fixtures.unsupported);
    if (url.includes("/metadata/oversized-fixture")) return response(fixtures.oversized);
    if (url.endsWith("/open-fixture/fixture_book_scandata.xml")) return response(fixtures.scandata);
    if (url.endsWith("/open-fixture/fixture_book_djvu.txt")) return response(fixtures.book);
    throw new Error(`Unexpected URL: ${url}`);
  };

  const scans = await loadModule("modules/internet-archive/index.js", {
    fetchv2,
  });
  const scanSearch = await scans.searchResults("fixture", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(scanSearch)), fixtures.expected.search);
  const scanDetails = await scans.extractDetails("open-fixture");
  assert.deepEqual(JSON.parse(JSON.stringify(scanDetails)), fixtures.expected.details);
  const scanChapters = await scans.extractChapters("open-fixture");
  assert.deepEqual(JSON.parse(JSON.stringify(scanChapters)), fixtures.expected.chapters);
  const scanPages = await scans.extractImages(scanChapters[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(scanPages)), fixtures.expected.images);
  const statusChapters = await scans.extractChapters("status-open-fixture");
  assert.equal(statusChapters.length, 1);
  assert.equal(statusChapters[0].title, "Full book (3 pages)");
  const statusPages = await scans.extractImages(statusChapters[0].id);
  assert.equal(statusPages.length, 3);
  assert.match(statusPages[0].url, /status_open_fixture_0001\.jp2/);
  assert.match(statusPages[2].url, /status_open_fixture_0003\.jp2/);
  assert.equal(typeof scans.extractText, "undefined");
  await assert.rejects(
    () => scans.extractChapters("closed-fixture"),
    /not explicitly open, licensed, and downloadable/,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(await scans.extractChapters("unsupported-fixture"))), []);

  const publications = await loadModule("modules/internet-archive-publications/index.js", {
    fetchv2,
  });
  const publicationSearch = await publications.searchResults("fixture", 1);
  assert.deepEqual(
    JSON.parse(JSON.stringify(publicationSearch.items.map((item) => item.id))),
    ["open-fixture", "rights-fixture"],
  );
  const resources = await publications.extractResources("open-fixture");
  assert.deepEqual(JSON.parse(JSON.stringify(resources.map((resource) => resource.format))), ["pdf", "epub"]);
  assert.ok(resources.every((resource) => !resource.url.includes("Private")));
  assert.ok(resources.every((resource) => resource.headers.Referer.endsWith("/open-fixture")));
  await assert.rejects(
    () => publications.extractResources("closed-fixture"),
    /not explicitly open, licensed, and downloadable/,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(await publications.extractResources("unsupported-fixture"))), []);

  const textModule = await loadModule("modules/internet-archive-text/index.js", {
    fetchv2,
  });
  const textSearch = await textModule.searchResults("fixture", 1);
  assert.deepEqual(
    JSON.parse(JSON.stringify(textSearch.items.map((item) => item.id))),
    ["open-fixture", "rights-fixture"],
  );
  const textChapters = await textModule.extractChapters("open-fixture");
  assert.equal(textChapters.length, 1);
  assert.equal(await textModule.extractText(textChapters[0].id), fixtures.book);
  await assert.rejects(
    () => textModule.extractChapters("closed-fixture"),
    /not explicitly open, licensed, and downloadable/,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(await textModule.extractChapters("unsupported-fixture"))), []);
  assert.deepEqual(JSON.parse(JSON.stringify(await textModule.extractChapters("oversized-fixture"))), []);
});

test("Internet Archive rejects invalid direct file references", async () => {
  const module = await loadModule("modules/internet-archive-text/index.js", {
    fetchv2: async (url) => {
      assert.equal(typeof url, "string");
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  await assert.rejects(() => module.extractText("https://archive.org/download/open-fixture/../secret.txt"), /Invalid Internet Archive file path/);
});

test("Internet Archive retries transient text requests and rejects dropped bodies", async () => {
  const fixtures = {
    open: await text("modules/internet-archive/fixtures/metadata-open.json"),
    book: await text("modules/internet-archive/fixtures/text.txt"),
  };
  let attempts = 0;
  const module = await loadModule("modules/internet-archive-text/index.js", {
    setTimeout: (callback) => callback(),
    fetchv2: async (url) => {
      if (url.includes("/metadata/open-fixture")) return response(fixtures.open);
      if (url.endsWith("/open-fixture/fixture_book_djvu.txt")) {
        attempts += 1;
        if (attempts === 1) return response(fixtures.book, 429);
        return response(fixtures.book);
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  assert.equal(await module.extractText("https://archive.org/download/open-fixture/fixture_book_djvu.txt"), fixtures.book);
  assert.equal(attempts, 2);

  const dropped = await loadModule("modules/internet-archive-text/index.js", {
    fetchv2: async (url) => {
      if (url.includes("/metadata/open-fixture")) return response(fixtures.open);
      const result = response(fixtures.book);
      result.bodyDropped = true;
      result.dropReason = "maxResponseBytes";
      return result;
    },
  });
  await assert.rejects(
    () => dropped.extractText("https://archive.org/download/open-fixture/fixture_book_djvu.txt"),
    /response was dropped/i,
  );
});

test("MangaKatana parses only the selected title's chapter table and thzq page images", async () => {
  const fixtures = {
    search: await text("modules/mangakatana/fixtures/search.html"),
    details: await text("modules/mangakatana/fixtures/details.html"),
    chapter: await text("modules/mangakatana/fixtures/chapter.html"),
    expected: await json("modules/mangakatana/fixtures/expected.json"),
  };
  const module = await loadModule("modules/mangakatana/index.js", {
    fetchv2: async (url) => {
      assert.equal(typeof url, "string");
      if (url.includes("?search=") || url.includes("&search=")) return response(fixtures.search);
      if (/\/manga\/fixture-alpha\.1001\/c\d+/.test(url)) return response(fixtures.chapter);
      if (url.includes("/manga/fixture-alpha.1001")) return response(fixtures.details);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(search)), fixtures.expected.search);

  const details = await module.extractDetails(search.items[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(details)), fixtures.expected.details);

  const chapters = await module.extractChapters(search.items[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(chapters)), fixtures.expected.chapters);

  const pages = await module.extractImages(chapters[2].id);
  assert.deepEqual(JSON.parse(JSON.stringify(pages)), fixtures.expected.images);

  // The header menu names every genre of the site; only the title's own count.
  const menu = '<body><a href="https://mangakatana.com/genre/adult"><span>Adult</span></a><div id="single_book">';
  const open = async (genre) => loadModule("modules/mangakatana/index.js", {
    fetchv2: async (url) => (url.includes("search=")
      ? response(fixtures.search.replace("Fixture Beta</a>\n    </h3>", `Fixture Beta</a>\n    </h3><div class="genres"><a href="https://mangakatana.com/genre/x">${genre}</a></div>`))
      : response(fixtures.details.replace("<body>", menu).replace(">Adventure<", `>${genre}<`))),
  });
  const ordinary = await open("Ecchi");
  assert.deepEqual([...(await ordinary.extractDetails(search.items[0].id)).genres], ["Action", "Ecchi"]);
  assert.equal((await ordinary.searchResults("fixture", 1)).items.length, 2);
  for (const genre of ["Adult", "Erotica", "Loli", "Shota"]) {
    const refused = await open(genre);
    await assert.rejects(() => refused.extractDetails(search.items[0].id), /for adults/);
    await assert.rejects(() => refused.extractChapters(search.items[0].id), /for adults/);
    assert.deepEqual([...(await refused.searchResults("fixture", 1)).items.map((item) => item.title)], ["Fixture Alpha"]);
  }
});

test("XComic filters ratings, picks one English source, follows every chapter page, and fails closed", async () => {
  const fixtures = {
    search: await text("modules/xcomic/fixtures/search.html"),
    details: await text("modules/xcomic/fixtures/details.html"),
    chapters: await text("modules/xcomic/fixtures/chapters.html"),
    chaptersPage2: await text("modules/xcomic/fixtures/chapters-page-2.html"),
    chapter: await text("modules/xcomic/fixtures/chapter.html"),
    expected: await json("modules/xcomic/fixtures/expected.json"),
  };
  const manifest = await json("modules/xcomic/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["xcomic.me", "*.img00.org", "*.img01.org", "*.img02.org"]);
  const requested = [];
  let overrides = {};
  // Controllable clock so the module's short-lived GET cache never masks a scenario.
  const clock = { now: 1_800_000_000_000 };
  const ClockDate = function (...args) { return new Date(...args); };
  ClockDate.now = () => clock.now;
  const module = await loadModule("modules/xcomic/index.js", {
    Date: ClockDate,
    fetchv2: async (url) => {
      assert.equal(typeof url, "string");
      requested.push(url);
      for (const [needle, reply] of Object.entries(overrides)) if (url.includes(needle)) return reply;
      if (url.includes("/search")) return response(fixtures.search);
      if (url.includes("/source/srcbig?page=2")) return response(fixtures.chaptersPage2);
      if (url.includes("/source/srcbig")) return response(fixtures.chapters);
      if (url.includes("/chapter/")) return response(fixtures.chapter);
      if (url.includes("/title/fx001a")) return response(fixtures.details);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));

  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(plain(search), fixtures.expected.search);
  assert.ok(requested[0].includes("/search?word=fixture"));
  const details = await module.extractDetails(search.items[0].id);
  assert.deepEqual(plain(details), fixtures.expected.details);
  const chapters = await module.extractChapters(search.items[0].id);
  assert.deepEqual(plain(chapters), fixtures.expected.chapters);
  assert.ok(requested.some((url) => url.endsWith("/source/srcbig?page=2")));
  assert.ok(chapters.every((chapter) => chapter.id.startsWith("https://xcomic.me/chapter/fxc30")));
  const pages = await module.extractImages(chapters[0].id);
  assert.deepEqual(plain(pages), fixtures.expected.images);

  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);
  await module.discoveryFeed("latest", 2);
  assert.ok(requested.some((url) => url.includes("sortby=field_update") && url.includes("page=2")));

  // Explicit titles are rejected even when reached by id.
  clock.now += 120_000;
  overrides = { "/title/fx001a": response(fixtures.details.replace(">Safe<", ">Pornographic<")) };
  await assert.rejects(() => module.extractDetails("fx001a"), /Safe and Suggestive/);
  await assert.rejects(() => module.extractChapters("fx001a"), /Safe and Suggestive/);

  // A challenge page, HTTP error, and malformed listing must throw.
  clock.now += 120_000;
  overrides = { "/search": response("<html><title>Just a moment...</title><body>challenge-platform</body></html>") };
  await assert.rejects(() => module.searchResults("fixture", 1), /challenge or unexpected page/);
  clock.now += 120_000;
  overrides = { "/search": response("", 403) };
  await assert.rejects(() => module.searchResults("fixture", 1), /HTTP 403/);
  clock.now += 120_000;
  overrides = { "/search": response('<html q:container="paused" q:route="/other"></html>') };
  await assert.rejects(() => module.searchResults("fixture", 1), /not recognised/);

  // A source page that belongs to another title, or a short chapter list, must throw.
  clock.now += 120_000;
  overrides = { "/source/srcbig": response(fixtures.chapters.replaceAll("/title/fx001a", "/title/other1")) };
  await assert.rejects(() => module.extractChapters("fx001a"), /does not belong/);
  clock.now += 120_000;
  overrides = { "/source/srcbig?page=2": response(fixtures.chaptersPage2.replace(/<div class="break-inside-avoid[\s\S]*?<\/dpv><\/div><\/div>/g, "")) };
  await assert.rejects(() => module.extractChapters("fx001a"), /incomplete/);

  // A chapter with no images, or fewer images than declared, must throw.
  clock.now += 120_000;
  overrides = { "/chapter/": response(fixtures.chapter.replace(/"imageUrls",4,\[[^\]]*\]/, '"imageUrls",4,[]')) };
  await assert.rejects(() => module.extractImages("https://xcomic.me/chapter/fxc301"), /no readable pages/);
  clock.now += 120_000;
  overrides = { "/chapter/": response(fixtures.chapter.replace('"pages",0,3', '"pages",0,5')) };
  await assert.rejects(() => module.extractImages("https://xcomic.me/chapter/fxc301"), /incomplete/);
  await assert.rejects(() => module.extractImages("https://evil.example/chapter/fxc301"), /Invalid XComic chapter/);
});

test("Demonic Scans parses lists, one title's chapters, and page images, and rejects bad pages", async () => {
  const fx = {
    search: await text("modules/demonicscans/fixtures/search.html"),
    latest: await text("modules/demonicscans/fixtures/latest.html"),
    popular: await text("modules/demonicscans/fixtures/popular.html"),
    details: await text("modules/demonicscans/fixtures/details.html"),
    chapter: await text("modules/demonicscans/fixtures/chapter.html"),
    chapterBlocked: await text("modules/demonicscans/fixtures/chapter-blocked.html"),
    detailsBlocked: await text("modules/demonicscans/fixtures/details-blocked.html"),
    genreForm: await text("modules/demonicscans/fixtures/genre-form.html"),
    genreEcchi: await text("modules/demonicscans/fixtures/genre-filter-ecchi.html"),
    genreEmpty: await text("modules/demonicscans/fixtures/genre-filter-empty.html"),
    expected: await json("modules/demonicscans/fixtures/expected.json"),
  };
  let mode = "ok";
  const module = await loadModule("modules/demonicscans/index.js", {
    fetchv2: async (url) => {
      assert.equal(typeof url, "string");
      assert.ok(url.startsWith("https://demonicscans.org/"));
      assert.match(url, /^[A-Za-z0-9\-._~:\/?#@!$&'()*+,;=%]+$/, `request URL must be strict RFC 3986: ${url}`);
      assert.ok(!/%(?![0-9A-Fa-f]{2})/.test(url), `request URL has a stray percent sign: ${url}`);
      if (mode === "challenge") return response("<html><head><title>Just a moment...</title></head></html>");
      if (mode === "empty") return response("");
      if (mode === "blank-chapter") return response("<html><body>nothing</body></html>");
      if (url.includes("/search.php?manga=")) return response(fx.search);
      if (url.includes("/lastupdates.php")) return response(fx.latest);
      if (url.includes("genre%5B%5D=19&") && url.includes("list=1&")) return response(fx.genreEcchi);
      if (url.includes("genre%5B%5D=")) return response(fx.genreEmpty);
      if (url.includes("/advanced.php?list=")) return response(fx.popular);
      if (url.includes("/advanced.php")) return response(fx.genreForm);
      if (url.includes("/chaptered.php?manga=9001&chapter=")) return response(fx.chapter);
      if (url.includes("/chaptered.php?manga=9002&chapter=")) return response(fx.chapterBlocked);
      if (url.endsWith("/manga/Fixture-Alpha")) return response(fx.details);
      if (url.endsWith("/manga/Fixture-Gamma-Ecchi")) return response(fx.detailsBlocked);
      throw new Error(`Unexpected URL: ${url}`);
    },
    setTimeout: (fn) => fn(),
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));

  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(plain(search), fx.expected.search);
  assert.deepEqual(plain(await module.discoveryFeed("popular", 1)), fx.expected.popular);
  assert.deepEqual(plain(await module.discoveryFeed("latest", 1)), fx.expected.latest);
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);

  assert.deepEqual(plain(await module.extractDetails(search.items[0].id)), fx.expected.details);
  const chapters = await module.extractChapters(search.items[0].id);
  assert.deepEqual(plain(chapters), fx.expected.chapters);
  assert.ok(chapters.every((chapter) => chapter.id.includes("manga=9001")), "other titles' chapters must be excluded");
  const pages = await module.extractImages(chapters[0].id);
  assert.deepEqual(plain(pages), fx.expected.images);

  await assert.rejects(() => module.extractDetails("https://example.com/manga/x"), /Invalid Demonic Scans/);
  await assert.rejects(() => module.extractImages("https://demonicscans.org/other.php"), /Invalid Demonic Scans/);

  // Content gate: adult/mature titles never appear in lists or search and are
  // refused by details, chapters and images (blocklist built from the site's
  // genre filter, compared with slugs fully percent-decoded).
  const everything = [
    ...search.items,
    ...(await module.discoveryFeed("popular", 1)).items,
    ...(await module.discoveryFeed("latest", 1)).items,
  ];
  assert.ok(everything.every((item) => !/Gamma|Delta/.test(item.title)), "blocked titles must be filtered from lists");
  await assert.rejects(() => module.extractDetails("https://demonicscans.org/manga/Fixture-Gamma-Ecchi"), /adult\/mature/);
  await assert.rejects(() => module.extractChapters("https://demonicscans.org/manga/Fixture-Delta-%28Doujin%29"), /adult\/mature/);
  await assert.rejects(() => module.extractDetails("https://demonicscans.org/manga/Fixture-Delta-%2528Doujin%2529"), /adult\/mature/);
  await assert.rejects(() => module.extractImages("https://demonicscans.org/chaptered.php?manga=9002&chapter=1"), /adult\/mature/);

  mode = "blank-chapter";
  await assert.rejects(() => module.extractImages("https://demonicscans.org/chaptered.php?manga=9001&chapter=9"), /no readable pages|did not identify its series/);
  mode = "challenge";
  await assert.rejects(() => module.extractImages("https://demonicscans.org/chaptered.php?manga=9001&chapter=8"), /bot-check/);
  mode = "empty";
  await assert.rejects(() => module.extractChapters("https://demonicscans.org/manga/Fixture-Uncached"), /empty response/);
});

test("Demonic Scans content gate fails closed when the genre filter is unreadable or incomplete", async () => {
  const dir = "modules/demonicscans/fixtures/";
  const fx = {
    popular: await text(dir + "popular.html"),
    form: await text(dir + "genre-form.html"),
    ecchi: await text(dir + "genre-filter-ecchi.html"),
  };
  const build = (mode) => loadModule("modules/demonicscans/index.js", {
    fetchv2: async (url) => {
      if (url.includes("genre%5B%5D=")) {
        if (mode === "unrecognised") return response("<html><body>nothing</body></html>");
        if (mode === "endless") return response(fx.ecchi);
        if (mode === "all-empty") return response(fx.form);
        return response(fx.ecchi);
      }
      if (url.includes("/advanced.php?list=")) return response(fx.popular);
      if (url.includes("/advanced.php")) {
        if (mode === "missing-genre") return response(fx.form.replace(/<li[^>]*>(?:(?!<\/li>)[\s\S])*Smut<\/li>/i, ""));
        return response(fx.form);
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
    setTimeout: (fn) => fn(),
  });
  await assert.rejects(async () => (await build("unrecognised")).discoveryFeed("popular", 1), /content filter page was not recognised/);
  await assert.rejects(async () => (await build("endless")).discoveryFeed("popular", 1), /content filter list was incomplete/);
  await assert.rejects(async () => (await build("all-empty")).discoveryFeed("popular", 1), /returned no titles/);
  await assert.rejects(async () => (await build("missing-genre")).discoveryFeed("popular", 1), /missing "smut"/);
  await assert.rejects(async () => (await build("missing-genre")).extractDetails("https://demonicscans.org/manga/Fixture-Alpha"), /missing "smut"/);
});

test("ManhuaPlus parses listings, the selected title's chapter list, and reader pages, and fails loudly on bad pages", async () => {
  const fixtures = {
    search: await text("modules/manhuaplus/fixtures/search.html"),
    details: await text("modules/manhuaplus/fixtures/details.html"),
    blocked: await text("modules/manhuaplus/fixtures/blocked.html"),
    genreAdult: await text("modules/manhuaplus/fixtures/genre-adult.html"),
    genreEmpty: await text("modules/manhuaplus/fixtures/genre-empty.html"),
    chapter: await text("modules/manhuaplus/fixtures/chapter.html"),
    chapterAjax: await text("modules/manhuaplus/fixtures/chapter-ajax.html"),
    ajax: await text("modules/manhuaplus/fixtures/ajax.json"),
    expected: await json("modules/manhuaplus/fixtures/expected.json"),
  };
  let override = null; // (url) => body | undefined, consulted before the routes
  let genreAdult = fixtures.genreAdult;
  const urls = [];
  const loadFresh = () => loadModule("modules/manhuaplus/index.js", {
    fetchv2: async (url, headers, method) => {
      assert.equal(typeof url, "string");
      urls.push(url);
      const forced = override === null ? undefined : override(url);
      if (forced !== undefined) return response(forced);
      if (url.endsWith("/ajax/image/list/chap/777")) {
        assert.equal(method, "POST");
        return response(fixtures.ajax);
      }
      if (/\/genres\/adult(?:\/|$)/.test(url)) return response(genreAdult);
      if (/\/genres\//.test(url)) return response(fixtures.genreEmpty);
      if (url.endsWith("/chapter-9")) return response(fixtures.chapterAjax);
      if (url.includes("/search") || url.includes("/all-manga/")) return response(fixtures.search);
      if (/\/manga\/fixture-alpha01\/chapter-/.test(url)) return response(fixtures.chapter);
      if (/\/manga\/fixture-gamma03\/chapter-/.test(url)) return response(fixtures.chapter);
      if (url.endsWith("/manga/fixture-alpha01")) return response(fixtures.details);
      if (url.endsWith("/manga/fixture-gamma03")) return response(fixtures.blocked);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const module = await loadFresh();
  const plain = (value) => JSON.parse(JSON.stringify(value));

  // The blocked title (fixture-gamma03, listed under the adult genre page) is
  // present in the raw listing but never returned.
  assert.match(fixtures.search, /fixture-gamma03/);
  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(plain(search), fixtures.expected.search);
  assert.equal(urls.at(-1), "https://manhuaplus.top/search?keyword=fixture");
  await module.searchResults("fixture two", 2);
  assert.equal(urls.at(-1), "https://manhuaplus.top/search/2/?keyword=fixture+two");
  await module.discoveryFeed("latest", 3);
  assert.equal(urls.at(-1), "https://manhuaplus.top/all-manga/3/?sort=latest-updated");
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);
  for (const section of home.sections) {
    assert.ok(section.items.every((item) => !/gamma03/.test(item.id)));
  }
  // Required genres and the genres the menu advertises with adult-looking slugs
  // (smut) are all crawled.
  for (const genre of ["adult", "mature", "ecchi", "loli", "shounen-ai", "smut"]) {
    assert.ok(urls.includes(`https://manhuaplus.top/genres/${genre}`), `genre ${genre} was not read`);
  }
  assert.ok(!urls.includes("https://manhuaplus.top/genres/harem"));

  assert.deepEqual(plain(await module.extractDetails(search.items[0].id)), fixtures.expected.details);
  const chapters = await module.extractChapters(search.items[0].id);
  assert.deepEqual(plain(chapters), fixtures.expected.chapters);
  assert.deepEqual(plain(await module.extractImages(chapters[3].id)), fixtures.expected.images);
  assert.deepEqual(
    plain(await module.extractImages("https://manhuaplus.top/manga/fixture-alpha01/chapter-9")),
    fixtures.expected.ajaxImages,
  );

  // Adult-tagged and blocklisted titles are refused everywhere.
  const gamma = "https://manhuaplus.top/manga/fixture-gamma03";
  await assert.rejects(() => module.extractDetails(gamma), /not available in this module/);
  await assert.rejects(() => module.extractChapters(gamma), /not available in this module/);
  await assert.rejects(() => module.extractImages(`${gamma}/chapter-1`), /not available in this module/);
  // Tagged on the title page but absent from every genre page: still refused.
  override = (url) => (url.endsWith("/manga/fixture-alpha05") ? fixtures.details.replace(/Fantasy/, "Mature") : undefined);
  await assert.rejects(() => module.extractDetails("fixture-alpha05"), /tagged "Mature"/);
  override = null;
  // Listed on a genre page but with harmless tags: still refused (blocklist wins).
  override = (url) => (url.endsWith("/manga/fixture-gamma03") ? fixtures.details : undefined);
  await assert.rejects(() => loadFresh().then((fresh) => fresh.extractDetails(gamma)), /not available in this module/);
  override = null;
  // Genre row missing or unreadable: refused, never assumed safe.
  const noGenres = fixtures.details.replace(/<li class="kind row">[\s\S]*?<\/li>/, "");
  override = (url) => (url.endsWith("/manga/fixture-alpha06") ? noGenres : undefined);
  await assert.rejects(() => module.extractDetails("fixture-alpha06"), /genres could not be read/);
  await assert.rejects(() => module.extractChapters("fixture-alpha06"), /genres could not be read/);
  await assert.rejects(() => module.extractImages("https://manhuaplus.top/manga/fixture-alpha06/chapter-1"), /genres could not be read/);
  override = null;

  await assert.rejects(() => module.extractImages("https://example.com/manga/x/chapter-1"), /Invalid ManhuaPlus chapter/);
  override = (url) => (url.endsWith("/manga/fixture-alpha03") || url.endsWith("/manga/fixture-alpha03/chapter-1") ? "<html><body><h1>Home</h1></body></html>" : undefined);
  await assert.rejects(() => module.extractImages("https://manhuaplus.top/manga/fixture-alpha03/chapter-1"), /genres could not be read/);
  override = (url) => (url.endsWith("/manga/fixture-alpha07/chapter-1") ? "<html><body><h1>Home</h1></body></html>" : url.endsWith("/manga/fixture-alpha07") ? fixtures.details : undefined);
  await assert.rejects(() => module.extractImages("https://manhuaplus.top/manga/fixture-alpha07/chapter-1"), /no readable pages/);
  override = () => fixtures.details.replace(/<div class="list-chapter"[\s\S]*<\/nav>/, "");
  await assert.rejects(() => module.extractChapters("https://manhuaplus.top/manga/fixture-alpha02"), /no chapters/);
  override = (url) => (url.endsWith("/manga/fixture-alpha04") ? "<html><body><h1>Home</h1></body></html>" : undefined);
  await assert.rejects(() => module.extractDetails("https://manhuaplus.top/manga/fixture-alpha04"), /did not contain a title/);
  override = null;

  // A bot-check page, an unrecognised listing, or an unusable blocklist must
  // never produce an unfiltered list. Each case uses a fresh module (no cache).
  const failClosed = async (forced, pattern) => {
    override = forced;
    const fresh = await loadFresh();
    await assert.rejects(() => fresh.searchResults("fixture", 1), pattern);
    await assert.rejects(() => fresh.discoveryFeed("popular", 1), pattern);
    await assert.rejects(() => fresh.extractDetails("fixture-alpha01"), pattern);
    await assert.rejects(() => fresh.extractChapters("fixture-alpha01"), pattern);
    await assert.rejects(() => fresh.extractImages("https://manhuaplus.top/manga/fixture-alpha01/chapter-1"), pattern);
    override = null;
  };
  await failClosed(() => "<html><head><title>Just a moment...</title></head><body>cf-challenge</body></html>", /bot-check/);
  await failClosed((url) => (/\/genres\//.test(url) ? "<html><body><h1>Home</h1></body></html>" : undefined), /genre menu was not recognised/);
  // Menu present but the adult genre page has no pager (layout change).
  await failClosed(
    (url) => (/\/genres\/adult/.test(url) ? fixtures.genreAdult.replace(/<li class="hidden">[^<]*<\/li>/, "") : undefined),
    /genre page "adult" was not recognised/,
  );
  // Menu lacks a required genre: the blocklist cannot be trusted.
  await failClosed(
    (url) => (/\/genres\//.test(url) ? fixtures.genreEmpty.replace(/<li><a [^>]*\/genres\/mature"[^>]*>[^<]*<\/a><\/li>/, "") : undefined),
    /genre menu was not recognised/,
  );
  // A multi-page genre whose first page is short: incomplete, refused.
  await failClosed(
    (url) => (/\/genres\/ecchi(?:\/|$)/.test(url) ? fixtures.genreAdult.replace("Page 1 / 1", "Page 1 / 3") : undefined),
    /was incomplete/,
  );
  // Unreadable (HTTP error) genre page.
  override = null;
  const erroring = await loadModule("modules/manhuaplus/index.js", {
    fetchv2: async (url) => (/\/genres\//.test(url) ? { ok: false, status: 404, body: "" } : response(fixtures.search)),
  });
  await assert.rejects(() => erroring.searchResults("fixture", 1), /HTTP 404/);
  // Unrecognised listing markup.
  override = (url) => (/\/search/.test(url) ? "<html><body><h1>Home</h1></body></html>" : undefined);
  await assert.rejects(() => loadFresh().then((fresh) => fresh.searchResults("not-a-listing", 1)), /not recognised/);
  override = null;
});

test("Dynasty Reader maps series and one-shots, hides NSFW, and fails loudly", async () => {
  const dir = "modules/dynasty-scans/fixtures/";
  const fixtures = {
    search: await text(`${dir}search.html`),
    details: await text(`${dir}details.json`),
    chapter: await text(`${dir}chapter.json`),
    latest: await text(`${dir}latest.json`),
    hiddenSeries: await text(`${dir}nsfw-series.json`),
    hiddenChapter: await text(`${dir}nsfw-chapter.json`),
    oneShot: await text(`${dir}oneshot.json`),
    expected: await json(`${dir}expected.json`),
  };
  const manifest = await json("modules/dynasty-scans/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["dynasty-scans.com"]);
  assert.equal(manifest.contentRating, "suggestive");
  assert.equal(manifest.releaseTrack, "beta");
  let override = null;
  const module = await loadModule("modules/dynasty-scans/index.js", {
    fetchv2: async (url, headers) => {
      assert.equal(typeof url, "string");
      assert.ok(url.startsWith("https://dynasty-scans.com/"), url);
      if (override) return override(url);
      if (url.includes("/search?")) return response(fixtures.search);
      if (url.includes("/chapters/added.json")) return response(fixtures.latest);
      if (url.includes("/series/fixture_alpha.json")) return response(fixtures.details);
      if (url.includes("/series/fixture_hidden.json")) return response(fixtures.hiddenSeries);
      if (url.includes("/chapters/fixture_oneshot.json")) return response(fixtures.oneShot);
      if (url.includes("/chapters/fixture_hidden_ch01.json")) return response(fixtures.hiddenChapter);
      if (url.includes("/chapters/fixture_alpha_ch01.json")) return response(fixtures.chapter);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const id = "https://dynasty-scans.com/series/fixture_alpha";
  const oneShot = "https://dynasty-scans.com/chapters/fixture_oneshot";

  assert.deepEqual(plain(await module.searchResults("fixture", 1)), fixtures.expected.search);
  const seenSearchURLs = [];
  override = (url) => { seenSearchURLs.push(url); return response(fixtures.search); };
  await module.searchResults("Out, Or?", 1);
  assert.ok(seenSearchURLs.length >= 1 && seenSearchURLs.every((url) => url.includes("q=Out%2C%20Or&")), seenSearchURLs.join(" "));
  override = null;
  assert.deepEqual(plain(await module.extractDetails(id)), fixtures.expected.details);
  assert.deepEqual(plain(await module.extractChapters(id)), fixtures.expected.chapters);
  assert.deepEqual(plain(await module.extractImages("https://dynasty-scans.com/chapters/fixture_alpha_ch01")), fixtures.expected.images);
  assert.deepEqual(plain(await module.extractDetails(oneShot)), fixtures.expected.oneShotDetails);
  assert.deepEqual(plain(await module.extractChapters(oneShot)), fixtures.expected.oneShotChapters);
  assert.deepEqual(plain(await module.extractImages(oneShot)), fixtures.expected.oneShotImages);
  assert.deepEqual(plain(await module.discoveryHome()), fixtures.expected.discoveryHome);
  assert.deepEqual(plain(await module.discoveryFeed("latest", 1)), fixtures.expected.discoveryFeed);

  await assert.rejects(() => module.extractDetails("https://dynasty-scans.com/series/fixture_hidden"), /NSFW/);
  await assert.rejects(() => module.extractChapters("https://dynasty-scans.com/series/fixture_hidden"), /NSFW/);
  await assert.rejects(() => module.extractImages("https://dynasty-scans.com/chapters/fixture_hidden_ch01"), /NSFW/);
  await assert.rejects(() => module.extractImages("https://dynasty-scans.com/series/fixture_alpha"), /chapter identifier/);
  await assert.rejects(() => module.extractDetails("https://evil.example/series/x"), /Invalid/);

  override = () => response("<html><title>Just a moment...</title></html>");
  await assert.rejects(() => module.extractChapters(id), /non-JSON/);
  await assert.rejects(() => module.searchResults("fixture", 1), /unexpected page/);
  override = () => response(JSON.stringify({ name: "Empty", taggings: [{ header: "Volume 1" }], tags: [] }));
  await assert.rejects(() => module.extractChapters(id), /no readable chapters/);
  override = () => response(JSON.stringify({ permalink: "fixture_alpha_ch01", pages: [], tags: [] }));
  await assert.rejects(() => module.extractImages("https://dynasty-scans.com/chapters/fixture_alpha_ch01"), /no readable pages/);
  override = () => response(JSON.stringify({ permalink: "x", pages: [{ url: "https://elsewhere.example/a.jpg" }], tags: [] }));
  await assert.rejects(() => module.extractImages("https://dynasty-scans.com/chapters/x"), /unexpected image host/);
});

test("OriYami hides adult titles everywhere, lists every chapter, and fails closed", async () => {
  const dir = "modules/oriyami/fixtures/";
  const fixtures = {
    search: await text(dir + "search.json"),
    popular: await text(dir + "popular.json"),
    latest: await text(dir + "latest.json"),
    details: await text(dir + "details.json"),
    manhwa: await text(dir + "details-manhwa.json"),
    excluded: await text(dir + "details-excluded.json"),
    nogenres: await text(dir + "details-nogenres.json"),
    chapter: await text(dir + "chapter.json"),
  };
  const manifest = await json("modules/oriyami/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["oriyami.com", "api.oriyami.com", "cdn.oriyami.com"]);
  const requested = [];
  let overrides = {};
  const clock = { now: 1_800_000_000_000 };
  const ClockDate = function (...args) { return new Date(...args); };
  ClockDate.now = () => clock.now;
  ClockDate.parse = Date.parse;
  const module = await loadModule("modules/oriyami/index.js", {
    Date: ClockDate,
    fetchv2: async (url) => {
      assert.equal(typeof url, "string");
      assert.ok(url.startsWith("https://api.oriyami.com/api/mangas/"), url);
      requested.push(url);
      for (const [needle, reply] of Object.entries(overrides)) if (url.includes(needle)) return reply;
      if (url.includes("/search/")) return response(fixtures.search);
      if (url.includes("/popular-list/")) return response(fixtures.popular);
      if (url.includes("/recently-updated/")) return response(fixtures.latest);
      if (url.includes("/chapters/")) return response(fixtures.chapter);
      if (url.includes("/fixture-safe/")) return response(fixtures.details);
      if (url.includes("/fixture-manhwa/")) return response(fixtures.manhwa);
      if (url.includes("/fixture-adult/")) return response(fixtures.excluded);
      if (url.includes("/fixture-nogenres/")) return response(fixtures.nogenres);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));

  // Search: the adult title, the title without genres and the duplicate are dropped.
  const search = plain(await module.searchResults("fixture", 1));
  assert.deepEqual(search.items.map((item) => item.title), ["Fixture Safe Title", "Fixture Manhwa Title"]);
  assert.deepEqual(search.items.map((item) => item.id), [
    "https://oriyami.com/manga/fixture-safe",
    "https://oriyami.com/manhwa/fixture-manhwa",
  ]);
  assert.equal(search.items[0].image, "https://cdn.oriyami.com/covers/fixture-safe-aaaa1111.jpg");
  assert.ok(requested[0].includes("/search/?q=fixture"));
  assert.deepEqual(plain(await module.searchResults("fixture", 2)), { items: [], hasMore: false });

  const details = plain(await module.extractDetails(search.items[0].id));
  assert.equal(details.title, "Fixture Safe Title");
  assert.equal(details.author, "Fixture Author, Second Author");
  assert.deepEqual(details.genres, ["Action", "Comedy"]);
  const chapters = plain(await module.extractChapters(search.items[0].id));
  assert.deepEqual(chapters.map((chapter) => chapter.number), [1, 2, 2.5, 3]);
  assert.equal(chapters[2].id, "https://oriyami.com/manga/fixture-safe/chapter-2.5");
  assert.equal(chapters[0].releaseDate, "2026-01-01T09:00:00.000Z");
  const pages = plain(await module.extractImages(chapters[1].id));
  assert.deepEqual(pages.map((page) => page.url), [1, 2, 3].map((n) => `https://cdn.oriyami.com/manga/fixture-safe/2/JPEG/${1000 + n}.jpg`));
  assert.ok(requested.some((url) => url.endsWith("/fixture-safe/chapters/2/")));

  // Discovery drops blocked rows in both feeds.
  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["popular", "latest"]);
  for (const section of home.sections) {
    assert.deepEqual(section.items.map((item) => item.title).sort(), ["Fixture Manhwa Title", "Fixture Safe Title"]);
  }
  const feed = plain(await module.discoveryFeed("popular", 1));
  assert.equal(feed.hasMore, true);
  await module.discoveryFeed("latest", 2);
  assert.ok(requested.some((url) => url.includes("/recently-updated/?page=2")));

  // Adult or unlabelled titles are refused by id in details, chapters and images.
  for (const slug of ["fixture-adult", "fixture-nogenres"]) {
    await assert.rejects(() => module.extractDetails(slug), /not available in this module/);
    await assert.rejects(() => module.extractChapters(`https://oriyami.com/manga/${slug}`), /not available in this module/);
    await assert.rejects(() => module.extractImages(`https://oriyami.com/manga/${slug}/chapter-1`), /not available in this module/);
  }
  assert.ok(!requested.some((url) => url.includes("/fixture-adult/chapters/")));

  // Challenge pages, HTTP errors, short lists and broken chapters must throw.
  clock.now += 700_000;
  overrides = { "/popular-list/": response("<html><title>Just a moment...</title></html>") };
  await assert.rejects(() => module.discoveryFeed("popular", 1), /challenge or unexpected page/);
  clock.now += 700_000;
  overrides = { "/popular-list/": response("", 403) };
  await assert.rejects(() => module.discoveryFeed("popular", 1), /HTTP 403/);
  clock.now += 700_000;
  overrides = { "/fixture-safe/": response(JSON.stringify({ ...JSON.parse(fixtures.details), chapters_count: 9 })) };
  await assert.rejects(() => module.extractChapters("fixture-safe"), /incomplete/);
  clock.now += 700_000;
  overrides = { "/fixture-safe/": response(JSON.stringify({ ...JSON.parse(fixtures.details), slug: "other-title" })) };
  await assert.rejects(() => module.extractDetails("fixture-safe"), /different title/);
  clock.now += 700_000;
  overrides = { "/chapters/": response(JSON.stringify({ ...JSON.parse(fixtures.chapter), pages: [], total_pages: 0 })) };
  await assert.rejects(() => module.extractImages("https://oriyami.com/manga/fixture-safe/chapter-2"), /no readable pages/);
  clock.now += 700_000;
  overrides = { "/chapters/": response(JSON.stringify({ ...JSON.parse(fixtures.chapter), total_pages: 5 })) };
  await assert.rejects(() => module.extractImages("https://oriyami.com/manga/fixture-safe/chapter-2"), /incomplete/);
  clock.now += 700_000;
  overrides = { "/chapters/": response(fixtures.chapter.replace("cdn.oriyami.com", "evil.example")) };
  await assert.rejects(() => module.extractImages("https://oriyami.com/manga/fixture-safe/chapter-2"), /unexpected image URL/);
  await assert.rejects(() => module.extractImages("https://evil.example/manga/fixture-safe/chapter-2"), /Invalid OriYami chapter/);
});

test("Mangapill parses search, details, the selected title's chapters, and page images behind the adult gate", async () => {
  const dir = "modules/mangapill/fixtures";
  const fixtures = {
    search: await text(`${dir}/search.html`),
    details: await text(`${dir}/details.html`),
    chapter: await text(`${dir}/chapter.html`),
    blocked: await text(`${dir}/blocked.html`),
    form: await text(`${dir}/filter-form.html`),
    expected: await json(`${dir}/expected.json`),
  };
  const requests = [];
  const module = await loadModule("modules/mangapill/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url, headers) => {
      requests.push(url);
      assert.equal(headers.Referer, "https://mangapill.com/");
      assert.match(url, /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/, `not strict RFC 3986: ${url}`);
      if (url.endsWith("/search?q=&type=&status=")) return response(fixtures.form);
      if (/[?&]genre=|type=doujinshi/.test(url)) return response(fixtures.blocked);
      if (url.includes("/search?q=fixture&")) return response(fixtures.search);
      if (url.includes("/search?q=&type=manga")) return response(fixtures.search);
      if (url.endsWith("/chapters")) return response(fixtures.search);
      if (url.includes("/chapters/9001-")) return response(fixtures.chapter);
      if (url.endsWith("/manga/9001/fixture-alpha") || url.endsWith("/manga/9001/fixture-alpha/")) return response(fixtures.details);
      if (url.endsWith("/manga/9001")) return response(fixtures.details);
      if (url.endsWith("/manga/9003/fixture-ecchi")) return response(fixtures.details.replace(">Adventure</a>", ">Ecchi</a>"));
      if (url.endsWith("/manga/9005/fixture-nogenre")) return response(fixtures.details.replace(/<a class="text-sm mr-1 text-brand"[^>]*>[^<]*<\/a>/g, ""));
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));

  // Cards with a blocked genre or type (9003, 9004) and cards whose genres
  // cannot be read (9005, 9006) are dropped; only the two safe titles remain.
  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(plain(search), fixtures.expected.search);
  assert.ok(requests[0].includes("/search?q=fixture&type=&status=&page=1"));
  assert.equal(search.items.some((item) => /ecchi|doujin|nogenre|unlisted/.test(item.id)), false);

  const details = await module.extractDetails(search.items[0].id);
  assert.deepEqual(plain(details), fixtures.expected.details);

  const chapters = await module.extractChapters(search.items[0].id);
  assert.deepEqual(plain(chapters), fixtures.expected.chapters);

  const pages = await module.extractImages(chapters[2].id);
  assert.deepEqual(plain(pages), fixtures.expected.images);

  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);
  // Popular is gated by the card genres, latest by the site's genre filters.
  assert.deepEqual(plain(home.sections[0].items.map((item) => item.id)), plain(search.items.map((item) => item.id)));
  assert.deepEqual(plain(home.sections[1].items.map((item) => item.id.split("/")[4])), ["9001", "9002", "9005", "9006"]);
  assert.deepEqual(plain((await module.discoveryFeed("latest", 2)).items), []);
  assert.ok(requests.some((url) => /genre=Ecchi&page=1$/.test(url)), "the blocklist reads the site's Ecchi filter");
  assert.ok(requests.some((url) => /genre=Shounen%20Ai&page=1$/.test(url)), "spaces in genre names are percent-encoded");

  await assert.rejects(() => module.extractDetails("https://example.com/manga/1/x"), /Invalid Mangapill/);
  await assert.rejects(() => module.extractImages("https://mangapill.com/manga/9001/fixture-alpha"), /Invalid Mangapill/);
});

test("Mangapill refuses adult titles everywhere and fails closed when genres cannot be read", async () => {
  const dir = "modules/mangapill/fixtures";
  const details = await text(`${dir}/details.html`);
  const chapter = await text(`${dir}/chapter.html`);
  const search = await text(`${dir}/search.html`);
  const form = await text(`${dir}/filter-form.html`);
  const blocked = await text(`${dir}/blocked.html`);
  const make = (variant) => loadModule("modules/mangapill/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url) => {
      if (url.endsWith("/search?q=&type=&status=")) return response(variant === "no-ecchi-filter" ? form.replace(/<label[^>]*>[\s\S]*?value="Ecchi"[\s\S]*?<\/label>/, "") : form);
      if (/[?&]genre=|type=doujinshi/.test(url)) return response(variant === "empty-filter" ? "<html><body>none</body></html>" : blocked);
      if (url.includes("/search?")) return response(search);
      if (url.endsWith("/chapters")) return response(search);
      if (url.includes("/chapters/9001-")) {
        if (variant === "foreign-owner") return response(chapter.replace('href="/manga/9001"', 'href="/manga/9002"'));
        if (variant === "no-owner") return response(chapter.replace(/<a href="\/manga\/9001"[^>]*>[^<]*<\/a>/, ""));
        return response(chapter);
      }
      if (url.includes("/manga/9001")) {
        if (variant === "adult-genre") return response(details.replace(">Adventure</a>", ">Mature</a>"));
        if (variant === "adult-type") return response(details.replace("<div>manga</div>", "<div>doujinshi</div>"));
        if (variant === "no-genres") return response(details.replace(/<a class="text-sm mr-1 text-brand"[^>]*>[^<]*<\/a>/g, ""));
        if (variant === "unknown-adult") return response(details.replace(">Adventure</a>", ">Hentai</a>"));
        return response(details);
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const series = "https://mangapill.com/manga/9001/fixture-alpha";
  const chapterURL = "https://mangapill.com/chapters/9001-10001000/fixture-alpha-chapter-1";
  for (const variant of ["adult-genre", "adult-type", "unknown-adult", "no-genres"]) {
    await assert.rejects(async () => (await make(variant)).extractDetails(series), /adult\/mature/, variant);
    await assert.rejects(async () => (await make(variant)).extractChapters(series), /adult\/mature/, variant);
    await assert.rejects(async () => (await make(variant)).extractImages(chapterURL), /adult\/mature/, variant);
  }
  await assert.rejects(async () => (await make("foreign-owner")).extractImages(chapterURL), /did not identify its series/);
  await assert.rejects(async () => (await make("no-owner")).extractImages(chapterURL), /did not identify its series/);
  // A genre filter that lost a blocked genre, or returns an unknown page, refuses the feed.
  await assert.rejects(async () => (await make("no-ecchi-filter")).discoveryFeed("latest", 1), /missing "ecchi"/);
  await assert.rejects(async () => (await make("empty-filter")).discoveryFeed("latest", 1), /content filter page was not recognised/);
});

test("Mangapill fails on challenge pages, empty bodies, missing chapters and zero images", async () => {
  const challenge = '<html><head><title>Just a moment...</title></head><body>cf-challenge</body></html>';
  const details = await text("modules/mangapill/fixtures/details.html");
  const chapter = await text("modules/mangapill/fixtures/chapter.html");
  const make = (body, status = 200) => loadModule("modules/mangapill/index.js", {
    fetchv2: async () => response(body, status),
    setTimeout: (fn) => fn(),
  });
  await assert.rejects(async () => (await make(challenge)).searchResults("x", 1), /bot-check/);
  await assert.rejects(async () => (await make("")).extractDetails("/manga/1/x"), /empty response/);
  await assert.rejects(async () => (await make("<html><body>nothing</body></html>")).searchResults("x", 1), /no-results marker/);
  await assert.rejects(async () => (await make("<h1>Title</h1><p>x</p>")).extractChapters("/manga/1/x"), /genres could not be read/);
  await assert.rejects(async () => (await make(details.replace(/<div id="chapters"[\s\S]*<\/main>/, "</main>"))).extractChapters("/manga/9001/fixture-alpha"), /no chapters/);
  const noPages = chapter.replace(/<img class="js-page"[^>]*>/g, "");
  const sequence = (body) => loadModule("modules/mangapill/index.js", {
    fetchv2: async (url) => response(url.includes("/chapters/") ? body : details),
    setTimeout: (fn) => fn(),
  });
  await assert.rejects(async () => (await sequence(noPages)).extractImages("/chapters/9001-10001000/fixture-alpha-chapter-1"), /no readable pages/);
  // Image URLs are made strict RFC 3986 (no literal brackets or spaces).
  const odd = chapter.replace("/1.jpeg?t=1700000000", "/a [1] b.jpeg");
  const strict = await (await sequence(odd)).extractImages("/chapters/9001-10001000/fixture-alpha-chapter-1");
  assert.ok(strict[0].url.endsWith("/a%20%5B1%5D%20b.jpeg"));
  await assert.rejects(async () => (await make("denied", 403)).extractDetails("/manga/2/y"), /HTTP 403/);
  const noResults = await (await make('<div class="font-black">No results found</div>')).searchResults("zzzz", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(noResults)), { items: [], hasMore: false });
});

test("MangaK filters adult titles, scopes chapters to the title, reads reader-page images, and fails closed", async () => {
  const dir = "modules/mangak/fixtures";
  const fixtures = {
    search: await text(`${dir}/search.json`),
    details: await text(`${dir}/details.json`),
    chapters: await text(`${dir}/chapters.json`),
    chapter: await text(`${dir}/chapter.html`),
    expected: await json(`${dir}/expected.json`),
  };
  const manifest = await json("modules/mangak/manifest.json");
  for (const host of ["mangak.io", "api.mangak.io", "rx.resmk.org", "*.qvzra.org", "*.tvzkf.org"]) {
    assert.ok(manifest.allowedHosts.includes(host), `${host} must be allowed`);
  }
  let overrides = {};
  const requested = [];
  const clock = { now: 1_800_000_000_000 };
  const ClockDate = function (...args) { return new Date(...args); };
  ClockDate.parse = Date.parse;
  ClockDate.now = () => clock.now;
  const module = await loadModule("modules/mangak/index.js", {
    Date: ClockDate,
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(typeof url, "string");
      assert.equal(method, "GET");
      assert.ok(["mangak.io", "api.mangak.io"].includes(new URL(url).hostname));
      assert.equal(headers.Referer, "https://mangak.io/");
      requested.push(url);
      for (const [needle, reply] of Object.entries(overrides)) {
        if (needle.startsWith("re:") ? new RegExp(needle.slice(3)).test(url) : url.includes(needle)) return reply;
      }
      if (url.includes("/titles/search?")) return response(fixtures.search);
      if (/api\.mangak\.io\/titles\/[^/]+\/chapters$/.test(url)) return response(fixtures.chapters);
      if (/api\.mangak\.io\/titles\/[^/?]+$/.test(url)) return response(fixtures.details);
      if (url.startsWith("https://mangak.io/titles/")) return response(fixtures.chapter);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const reset = () => { clock.now += 120_000; overrides = {}; };

  // Search hides adult-flagged, adult/smut/mature-tagged, untagged, censored
  // and explicit-word titles and removes duplicates.
  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(plain(search), fixtures.expected.search);
  assert.ok(requested[0].includes("titles/search?q=fixture&limit=60&page=1&content_rating=safe"));
  assert.deepEqual(plain(search.items.map((item) => item.title)), ["Fixture Alpha Quest", "Fixture Beta Tales"]);

  const details = await module.extractDetails(search.items[0].id);
  assert.deepEqual(plain(details), fixtures.expected.details);
  const chapters = await module.extractChapters(search.items[0].id);
  assert.deepEqual(plain(chapters), fixtures.expected.chapters);
  assert.ok(chapters.every((chapter) => chapter.id.includes("/titles/fxAlpha1-")), "foreign chapters are dropped");
  const pages = await module.extractImages(chapters[0].id);
  assert.deepEqual(plain(pages), fixtures.expected.images);
  // The short canonical form (no slugs) is accepted; the site redirects it.
  assert.equal((await module.extractImages("https://mangak.io/titles/fxAlpha1/fxChap03")).length, 3);

  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);
  await module.discoveryFeed("latest", 2);
  assert.ok(requested.some((url) => url.includes("sort=latest") && url.includes("page=2")));

  // Adult material is refused by id, whatever the listing says.
  const detailsJSON = JSON.parse(fixtures.details);
  const withTitle = (patch) => response(JSON.stringify({
    success: true,
    data: { title: { ...detailsJSON.data.title, ...patch }, latest_comments: [] },
  }));
  reset();
  overrides = { "re:api\\.mangak\\.io/titles/fxAlpha1$": withTitle({ content_rating: "erotica" }) };
  await assert.rejects(() => module.extractDetails("fxAlpha1"), /rating is erotica/);
  await assert.rejects(() => module.extractChapters("fxAlpha1"), /rating is erotica/);
  await assert.rejects(() => module.extractImages("https://mangak.io/titles/fxAlpha1/fxChap03"), /rating is erotica/);
  reset();
  overrides = { "re:api\\.mangak\\.io/titles/fxAlpha1$": withTitle({ content_rating: null }) };
  await assert.rejects(() => module.extractDetails("fxAlpha1"), /rating is unknown/);
  await assert.rejects(() => module.extractImages("https://mangak.io/titles/fxAlpha1/fxChap03"), /rating is unknown/);
  reset();
  overrides = { "re:api\\.mangak\\.io/titles/fxAlpha1$": withTitle({ content_rating: "suggestive" }) };
  await assert.rejects(() => module.extractDetails("fxAlpha1"), /rating is suggestive/);
  await module.searchResults("it's a [test] 100%", 1);
  assert.ok(requested.some((url) => url.includes("q=it%27s%20a%20%5Btest%5D%20100%25&")), "query is strictly encoded");
  assert.ok(requested.every((url) => !/[\[\]\s]/.test(url)), "no raw brackets or spaces in requests");
  reset();
  overrides = { "re:api\\.mangak\\.io/titles/fxAlpha1$": withTitle({ is_adult: true }) };
  await assert.rejects(() => module.extractDetails("fxAlpha1"), /adult-flag/);
  reset();
  overrides = { "re:api\\.mangak\\.io/titles/fxAlpha1$": withTitle({ genres: [{ slug: "action" }, { slug: "smut" }] }) };
  await assert.rejects(() => module.extractChapters("fxAlpha1"), /genre:smut/);
  reset();
  overrides = { "re:api\\.mangak\\.io/titles/fxAlpha1$": withTitle({ genres: [] }) };
  await assert.rejects(() => module.extractDetails("fxAlpha1"), /no-genres/);
  // The reader page's own title record is checked too.
  reset();
  overrides = { "https://mangak.io/titles/": response(fixtures.chapter.replace('"isAdult": false', '"isAdult": true').replace('"isAdult":false', '"isAdult":true')) };
  await assert.rejects(() => module.extractImages("https://mangak.io/titles/fxAlpha1/fxChap03"), /adult-flag/);

  // Short chapter lists, foreign titles, malformed ids, empty/failed/challenge bodies, and empty chapters fail.
  reset();
  overrides = { "re:api\\.mangak\\.io/titles/fxAlpha1$": withTitle({ stats: { chapters_count: 30 } }) };
  await assert.rejects(() => module.extractChapters("fxAlpha1"), /incomplete \(3 of 30\)/);
  reset();
  // A counter that runs a couple ahead of the real list is tolerated.
  overrides = { "re:api\\.mangak\\.io/titles/fxAlpha1$": withTitle({ stats: { chapters_count: 5 } }) };
  assert.equal((await module.extractChapters("fxAlpha1")).length, 3);
  reset();
  overrides = { "re:api\\.mangak\\.io/titles/fxAlpha1$": withTitle({ id: "fxOther1" }) };
  await assert.rejects(() => module.extractDetails("fxAlpha1"), /different title/);
  await assert.rejects(() => module.extractImages("https://evil.example/titles/fxAlpha1/fxChap03"), /Invalid MangaK chapter/);
  await assert.rejects(() => module.extractDetails("../evil"), /Invalid MangaK title/);
  reset();
  overrides = { "https://mangak.io/titles/": response(fixtures.chapter.replace('"id": "fxChap03"', '"id": "fxChapZZ"').replace('"id":"fxChap03"', '"id":"fxChapZZ"')) };
  await assert.rejects(() => module.extractImages("https://mangak.io/titles/fxAlpha1/fxChap03"), /different chapter/);
  reset();
  overrides = { "https://mangak.io/titles/": response(fixtures.chapter.replace(/"pages": ?\[[^\]]*\]/, '"pages":[]')) };
  await assert.rejects(() => module.extractImages("https://mangak.io/titles/fxAlpha1/fxChap03"), /no readable pages/);
  reset();
  overrides = { "https://mangak.io/titles/": response(fixtures.chapter.replace(/"url": ?"https:\/\/tx\.tvzkf\.org[^"]*"/, '"url":"http://insecure.example/x.webp"')) };
  await assert.rejects(() => module.extractImages("https://mangak.io/titles/fxAlpha1/fxChap03"), /incomplete/);
  reset();
  overrides = { "/titles/search": response("<html><title>Just a moment...</title><body>challenge-platform</body></html>", 403) };
  await assert.rejects(() => module.searchResults("fixture", 1), /bot-check/);
  reset();
  overrides = { "/titles/search": response("", 200) };
  await assert.rejects(() => module.searchResults("fixture", 1), /empty response/);
  reset();
  overrides = { "/titles/search": response("", 500) };
  await assert.rejects(() => module.searchResults("fixture", 1), /HTTP 500/);
  reset();
  overrides = { "/titles/search": response(JSON.stringify({ success: false, message: "boom" })) };
  await assert.rejects(() => module.searchResults("fixture", 1), /API reported a failure/);
  reset();
  overrides = { "/titles/search": response(JSON.stringify({ success: true, data: { items: [{ nope: 1 }], pagination: {} } })) };
  await assert.rejects(() => module.searchResults("fixture", 1), /not recognised/);
});

test("MangaDE gates adult genres, scopes chapters to the selected title, and fails closed", async () => {
  const fixtures = {
    search: await text("modules/mangade/fixtures/search.json"),
    details: await text("modules/mangade/fixtures/details.json"),
    blocked: await text("modules/mangade/fixtures/details-blocked.json"),
    untagged: await text("modules/mangade/fixtures/details-untagged.json"),
    chapter: await text("modules/mangade/fixtures/chapter.json"),
    expected: await json("modules/mangade/fixtures/expected.json"),
  };
  const manifest = await json("modules/mangade/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["mangade.io", "api.mangade.io", "s3-load.ttr.group"]);
  const requested = [];
  let overrides = {};
  const clock = { now: 1_800_000_000_000 };
  const ClockDate = function (...args) { return new Date(...args); };
  ClockDate.UTC = Date.UTC;
  ClockDate.now = () => clock.now;
  const module = await loadModule("modules/mangade/index.js", {
    Date: ClockDate,
    fetchv2: async (url) => {
      assert.equal(typeof url, "string");
      assert.ok(url.startsWith("https://api.mangade.io/api/"));
      requested.push(url);
      for (const [needle, reply] of Object.entries(overrides)) if (url.includes(needle)) return reply;
      if (url.includes("/api/chapters/9003/view")) return response(fixtures.chapter);
      if (url.includes("/api/comics/7002/view")) return response(fixtures.blocked);
      if (url.includes("/api/comics/7003/view")) return response(fixtures.untagged);
      if (url.includes("/api/comics/7001/view")) return response(fixtures.details);
      if (url.includes("/api/comics?")) return response(fixtures.search);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const next = () => { clock.now += 20 * 60_000; };

  // Adult-tagged (7002) and untagged (7003) rows are hidden; paging still advances.
  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(plain(search), fixtures.expected.search);
  assert.ok(requested[0].includes("/api/comics?page=1&size=20&name=fixture"));
  const details = await module.extractDetails(search.items[0].id);
  assert.deepEqual(plain(details), fixtures.expected.details);
  const chapters = await module.extractChapters(search.items[0].id);
  assert.deepEqual(plain(chapters), fixtures.expected.chapters);
  const pages = await module.extractImages(chapters[0].id);
  assert.deepEqual(plain(pages), fixtures.expected.images);

  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);
  await module.discoveryFeed("latest", 2);
  assert.ok(requested.some((url) => url.includes("sort=newest") && url.includes("page=2")));
  assert.ok(requested.some((url) => url.includes("sort=most-viewed")));

  // Adult and untagged titles are refused even when reached directly by id.
  await assert.rejects(() => module.extractDetails("7002"), /tagged "Ecchi"/);
  await assert.rejects(() => module.extractChapters("7002"), /not available/);
  await assert.rejects(() => module.extractDetails("7003"), /no genre tags/);
  await assert.rejects(
    () => module.extractImages("https://mangade.io/comic/fixture-blocked-7002/chapter-3?chapterId=9003"),
    /not available/,
  );
  next();
  overrides = { "/api/comics/7001/view": response(fixtures.details.replace('"Fantasy"', '"Adult"')) };
  await assert.rejects(() => module.extractDetails("7001"), /tagged "Adult"/);
  next();
  overrides = { "/api/comics/7001/view": response(fixtures.details.replace(/"genres": \[[\s\S]*?\n    \],/, "").replace('"genre_names": "Fantasy,Action",', "")) };
  await assert.rejects(() => module.extractDetails("7001"), /unverifiable/);

  next();
  overrides = { "/api/comics/7001/view": response(fixtures.details.replace("Fixture Alpha &amp; Friends", "Midara Fixture")) };
  await assert.rejects(() => module.extractDetails("7001"), /name is flagged/);

  // Untagged-by-genre but explicit synopsis, extra blocked genres, and spaced image URLs.
  next();
  overrides = { "/api/comics/7001/view": response(fixtures.details.replace("An invented fixture story.", "A sexual story.")) };
  await assert.rejects(() => module.extractDetails("7001"), /title text is flagged/);
  next();
  overrides = { "/api/comics/7001/view": response(fixtures.details.replace('"Fantasy"', '"Shounen ai"')) };
  await assert.rejects(() => module.extractDetails("7001"), /tagged "Shounen ai"/);
  next();
  overrides = { "/api/comics/7001/view": response(fixtures.details.replace('"Fantasy"', '"Yuri (GL)"')) };
  await assert.rejects(() => module.extractDetails("7001"), /tagged "Yuri \(GL\)"/);
  next();
  overrides = { "/api/comics/7001/view": response(fixtures.details.replace("Fixture Alpha &amp; Friends", "Borderline Bestial Corpse")) };
  await assert.rejects(() => module.extractDetails("7001"), /name is flagged/);
  next();
  overrides = { "/api/chapters/9003/view": response(fixtures.chapter.replace("1_image.jpg", "1 [a]%zz.jpg")) };
  const strictPages = await module.extractImages(chapters[0].id);
  assert.ok(strictPages.every((page) => !/[\s\[\]]/.test(page.url) && !/%(?![0-9A-Fa-f]{2})/.test(page.url)));
  assert.ok(strictPages.some((page) => page.url.includes("1%20%5Ba%5D%25zz.jpg")));

  // A listing row whose details cannot be verified is dropped, never shown.
  next();
  overrides = { "/api/comics/7001/view": response("", 500) };
  assert.deepEqual(plain(await module.searchResults("fixture", 1)).items, []);
  next();
  overrides = { "/api/comics/": response("", 500) };
  await assert.rejects(() => module.searchResults("fixture", 1), /HTTP 500/);

  // Challenge pages, HTTP errors and API errors must throw.
  next();
  overrides = { "/api/comics?": response("<html><title>Just a moment...</title></html>") };
  await assert.rejects(() => module.searchResults("fixture", 1), /challenge or unexpected page/);
  next();
  overrides = { "/api/comics?": response("", 403) };
  await assert.rejects(() => module.searchResults("fixture", 1), /HTTP 403/);
  next();
  overrides = { "/api/comics?": response('{"success":false,"message":"Error","data":null}') };
  await assert.rejects(() => module.searchResults("fixture", 1), /API reported an error/);

  // A chapter that the selected title does not list, or one from another title, must throw.
  next();
  overrides = { "/api/chapters/9003/view": response(fixtures.chapter.replace('"id": "7001"', '"id": "7999"')) };
  await assert.rejects(() => module.extractImages(chapters[0].id), /does not belong/);
  await assert.rejects(
    () => module.extractImages("https://mangade.io/comic/fixture-alpha-7001/chapter-9?chapterId=9999"),
    /does not belong/,
  );

  // Missing images, off-allowlist image hosts and malformed ids must throw.
  next();
  overrides = { "/api/chapters/9003/view": response(fixtures.chapter.replace(/"chapter_images": \[[\s\S]*?\n    \],/, '"chapter_images": [],')) };
  await assert.rejects(() => module.extractImages(chapters[0].id), /no readable pages/);
  next();
  overrides = { "/api/chapters/9003/view": response(fixtures.chapter.replace("s3-load.ttr.group/manga/en-uploads/7001/9003/1_image.jpg", "evil.example/1.jpg")) };
  await assert.rejects(() => module.extractImages(chapters[0].id), /unexpected host/);
  await assert.rejects(() => module.extractImages("https://evil.example/comic/x-7001/c?chapterId=9003"), /Invalid MangaDE chapter/);
  await assert.rejects(() => module.extractDetails("not-an-id"), /Invalid MangaDE title/);
});

test("Mangafox parses grids, both chapter tabs of the selected title only, and mobile reader images", async () => {
  const dir = "modules/fanfox/fixtures";
  const fixtures = {
    search: await text(`${dir}/search.html`),
    directory: await text(`${dir}/directory.html`),
    details: await text(`${dir}/details.html`),
    excluded: await text(`${dir}/details-excluded.html`),
    gated: await text(`${dir}/gated.html`),
    chapter: await text(`${dir}/chapter.html`),
    expected: await json(`${dir}/expected.json`),
  };
  const manifest = await json("modules/fanfox/manifest.json");
  assert.deepEqual(manifest.allowedHosts.slice().sort(), ["*.fanfox.net", "*.mangafox.me", "*.mfcdn.net", "fanfox.net", "mangafox.me", "mfcdn.net"]);
  const seen = [];
  const module = await loadModule("modules/fanfox/index.js", {
    fetchv2: async (url, headers, method) => {
      seen.push({ url, headers, method });
      const parsed = new URL(url);
      assert.equal(parsed.protocol, "https:");
      if (parsed.pathname === "/search") return response(fixtures.search);
      if (parsed.pathname.startsWith("/directory/")) return response(fixtures.directory);
      if (parsed.hostname === "m.fanfox.net" && parsed.pathname.startsWith("/roll_manga/")) return response(fixtures.chapter);
      if (parsed.hostname === "fanfox.net" && /^\/manga\/fixture_(alpha|beta|gamma)\//.test(parsed.pathname)) return response(fixtures.details);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));

  const search = await module.searchResults("fixture & more", 1);
  assert.deepEqual(plain(search), fixtures.expected.search);
  const searchURL = new URL(seen[0].url);
  assert.equal(searchURL.searchParams.get("title"), "fixture & more");
  assert.equal(searchURL.searchParams.get("page"), null);
  assert.equal(searchURL.searchParams.get("nogenres"), "19,22,23,25,27,28,31,33,34,36,37");
  assert.ok(seen.every((entry) => !("Cookie" in entry.headers) && !/adult=1/i.test(JSON.stringify(entry.headers))));
  await module.searchResults("fixture & more", 2);
  assert.equal(new URL(seen.at(-1).url).searchParams.get("page"), "2");

  assert.deepEqual(plain(await module.discoveryFeed("latest", 2)), fixtures.expected.directory);
  assert.ok(seen.some((entry) => entry.url === "https://fanfox.net/directory/2.html?latest"));
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);
  assert.ok(seen.some((entry) => entry.url === "https://fanfox.net/directory/"));

  const details = await module.extractDetails(search.items[0].id);
  assert.deepEqual(plain(details), fixtures.expected.details);
  const chapters = await module.extractChapters(details.id);
  assert.deepEqual(plain(chapters), fixtures.expected.chapters);
  assert.ok(chapters.every((chapter) => chapter.id.startsWith("https://fanfox.net/manga/fixture_alpha/")));

  seen.length = 0;
  const pages = await module.extractImages(chapters[0].id);
  assert.deepEqual(plain(pages), fixtures.expected.images);
  assert.ok(seen.some((entry) => entry.url === "https://m.fanfox.net/roll_manga/fixture_alpha/v02/c003/1.html"));
  assert.ok(seen.every((entry) => entry.headers.Cookie === undefined));
  assert.equal(pages[0].headers.Referer, "https://fanfox.net/");

  await assert.rejects(() => module.extractImages("https://fanfox.net/manga/fixture_alpha/"), /Invalid Mangafox chapter/);
  await assert.rejects(() => module.extractDetails("https://example.com/manga/x/"), /Invalid Mangafox series/);

  // Failure modes must throw rather than return empty success.
  const failing = await loadModule("modules/fanfox/index.js", {
    fetchv2: async (url) => {
      const parsedURL = new URL(url);
      if (parsedURL.pathname === "/search") return response(fixtures.search);
      const slug = parsedURL.pathname.split("/").filter(Boolean)[1];
      if (parsedURL.hostname === "m.fanfox.net") {
        const mobileSlug = parsedURL.pathname.split("/").filter(Boolean)[1];
        if (mobileSlug === "fixture_partial") return response(fixtures.chapter.replace("/3<", "/5<"));
        if (mobileSlug === "fixture_empty") return response("<html><body>nothing</body></html>");
        throw new Error(`Unexpected URL: ${url}`);
      }
      if (slug === "fixture_excluded") return response(fixtures.excluded);
      if (slug === "fixture_gated") return response(fixtures.gated);
      if (slug === "fixture_challenge") return response("<html><title>Just a moment...</title></html>");
      if (slug === "fixture_empty" || slug === "fixture_partial") return response(fixtures.details);
      if (slug === "fixture_nogenre") return response(fixtures.details.replace(/<p class="detail-info-right-tag-list">[\s\S]*?<\/p>/, ""));
      if (slug === "fixture_mature") return response(fixtures.details.replace(">Action<", ">Mature<").replace("title=\"Action\"", "title=\"Mature\""));
      if (slug === "fixture_blocked") return response("", 403);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  // Emitted URLs are strict RFC 3986: no spaces, brackets or bare percent signs.
  const strictPages = await (await loadModule("modules/fanfox/index.js", {
    fetchv2: async (url) => (new URL(url).hostname === "m.fanfox.net"
      ? response(fixtures.chapter.replace(/data-original="[^"]*01-001[^"]*"/, 'data-original="//zjcdn.mangafox.me/store/a b/[x]%/p 1.jpg?t=1&k=[2]"'))
      : response(fixtures.details)),
  })).extractImages("https://fanfox.net/manga/fixture_alpha/v01/c001/1.html");
  for (const page of strictPages) assert.ok(/^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/.test(page.url) && !/%(?![0-9A-Fa-f]{2})/.test(page.url), page.url);
  assert.ok(strictPages.some((page) => page.url.includes("a%20b/%5Bx%5D%25/p%201.jpg?t=1&k=%5B2%5D")));
  await assert.rejects(() => failing.extractDetails("fixture_excluded"), /excluded by content policy/);
  await assert.rejects(() => failing.extractChapters("fixture_excluded"), /excluded by content policy/);
  await assert.rejects(() => failing.extractDetails("fixture_gated"), /age-restriction/);
  await assert.rejects(() => failing.extractChapters("fixture_challenge"), /bot-check/);
  await assert.rejects(() => failing.extractDetails("fixture_nogenre"), /excluded by content policy/);
  await assert.rejects(() => failing.extractChapters("fixture_nogenre"), /excluded by content policy/);
  await assert.rejects(() => failing.extractDetails("fixture_mature"), /excluded by content policy/);
  await assert.rejects(() => failing.extractImages("https://fanfox.net/manga/fixture_excluded/c001/1.html"), /excluded by content policy/);
  await assert.rejects(() => failing.extractImages("https://fanfox.net/manga/fixture_nogenre/c001/1.html"), /excluded by content policy/);
  await assert.rejects(() => failing.extractImages("https://fanfox.net/manga/fixture_gated/c001/1.html"), /excluded by content policy/);
  assert.equal((await failing.searchResults("x", 1)).items.length, 0);
  await assert.rejects(() => failing.extractImages("https://fanfox.net/manga/fixture_empty/c001/1.html"), /no readable pages|chapter metadata/);
  await assert.rejects(() => failing.extractImages("https://fanfox.net/manga/fixture_partial/c001/1.html"), /3 of 5 pages/);
  await assert.rejects(() => failing.extractImages("https://fanfox.net/manga/fixture_blocked/c001/1.html"), /HTTP 403/);
});

test("Mangafox falls back to the desktop reader with a plain-string unpack and never evaluates it", async () => {
  const dir = "modules/fanfox/fixtures";
  const desktop = await text(`${dir}/chapter-desktop.html`);
  const funOne = await text(`${dir}/chapterfun-1.txt`);
  const funThree = await text(`${dir}/chapterfun-3.txt`);
  const unavailable = await text(`${dir}/chapter-unavailable.html`);
  const licensed = await text(`${dir}/chapter-licensed.html`);
  const seriesPage = await text(`${dir}/details.html`);
  const seen = [];
  const module = await loadModule("modules/fanfox/index.js", {
    eval: () => { throw new Error("eval must not be used"); },
    fetchv2: async (url) => {
      const parsed = new URL(url);
      // Series pages feed the content gate and are not part of the reader flow.
      if (/^\/manga\/[^/]+\/$/.test(parsed.pathname)) return response(seriesPage);
      seen.push(url);
      if (parsed.hostname === "m.fanfox.net") {
        return response(parsed.pathname.includes("/fixture_licensed/") ? licensed : unavailable);
      }
      if (parsed.pathname.endsWith("/chapterfun.ashx")) {
        assert.equal(parsed.searchParams.get("cid"), "9001");
        assert.equal(parsed.searchParams.get("key"), "4f1a9c3e7b2d5086");
        const page = parsed.searchParams.get("page");
        if (page === "1") return response(funOne);
        if (page === "3") return response(funThree);
        throw new Error(`Unexpected page ${page}`);
      }
      if (parsed.pathname === "/manga/fixture_alpha/c009/1.html") return response(desktop);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const pages = JSON.parse(JSON.stringify(await module.extractImages("https://fanfox.net/manga/fixture_alpha/c009/1.html")));
  assert.deepEqual(pages.map((page) => page.url), [
    "https://zjcdn.mangafox.me/store/manga/1/01-009.0/compressed/ufixture-000.jpg?token=aaa&ttl=1",
    "https://zjcdn.mangafox.me/store/manga/1/01-009.0/compressed/ufixture-001.jpg?token=bbb&ttl=1",
    "https://zjcdn.mangafox.me/store/manga/1/01-009.0/compressed/ufixture-002.jpg?token=ccc&ttl=1",
  ]);
  assert.equal(pages[0].headers.Referer, "https://fanfox.net/");
  assert.equal(seen.length, 4);
  // A licensed notice is final: no desktop fallback.
  seen.length = 0;
  await assert.rejects(
    () => module.extractImages("https://fanfox.net/manga/fixture_licensed/c001/1.html"),
    /licensed and not available/,
  );
  assert.equal(seen.length, 1);
});

test("MangaHere parses grids, both chapter tabs of the selected title only, and mobile reader images", async () => {
  const dir = "modules/mangahere/fixtures";
  const fixtures = {
    search: await text(`${dir}/search.html`),
    directory: await text(`${dir}/directory.html`),
    details: await text(`${dir}/details.html`),
    excluded: await text(`${dir}/details-excluded.html`),
    gated: await text(`${dir}/gated.html`),
    chapter: await text(`${dir}/chapter.html`),
    expected: await json(`${dir}/expected.json`),
  };
  const manifest = await json("modules/mangahere/manifest.json");
  assert.deepEqual(manifest.allowedHosts.slice().sort(), ["fmcdn.mangahere.com", "m.mangahere.cc", "www.mangahere.cc", "zjcdn.mangahere.org"]);
  const seen = [];
  const module = await loadModule("modules/mangahere/index.js", {
    fetchv2: async (url, headers, method) => {
      seen.push({ url, headers, method });
      const parsed = new URL(url);
      assert.equal(parsed.protocol, "https:");
      if (parsed.pathname === "/search") return response(fixtures.search);
      if (parsed.pathname.startsWith("/directory/")) return response(fixtures.directory);
      if (parsed.hostname === "m.mangahere.cc" && parsed.pathname.startsWith("/roll_manga/")) return response(fixtures.chapter);
      if (parsed.hostname === "www.mangahere.cc" && /^\/manga\/fixture_(alpha|beta|gamma)\//.test(parsed.pathname)) return response(fixtures.details);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));

  const search = await module.searchResults("fixture & more", 1);
  assert.deepEqual(plain(search), fixtures.expected.search);
  const searchURL = new URL(seen[0].url);
  assert.equal(searchURL.searchParams.get("title"), "fixture & more");
  assert.equal(searchURL.searchParams.get("page"), null);
  assert.equal(searchURL.searchParams.get("nogenres"), "10,22,24,25,26,28,29,31,33,35,36");
  assert.ok(seen.every((entry) => !("Cookie" in entry.headers) && !/adult=1/i.test(JSON.stringify(entry.headers))));
  await module.searchResults("fixture & more", 2);
  assert.equal(new URL(seen.at(-1).url).searchParams.get("page"), "2");

  assert.deepEqual(plain(await module.discoveryFeed("latest", 2)), fixtures.expected.directory);
  assert.ok(seen.some((entry) => entry.url === "https://www.mangahere.cc/directory/2.htm?latest"));
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);
  assert.ok(seen.some((entry) => entry.url === "https://www.mangahere.cc/directory/"));

  const details = await module.extractDetails(search.items[0].id);
  assert.deepEqual(plain(details), fixtures.expected.details);
  const chapters = await module.extractChapters(details.id);
  assert.deepEqual(plain(chapters), fixtures.expected.chapters);
  assert.ok(chapters.every((chapter) => chapter.id.startsWith("https://www.mangahere.cc/manga/fixture_alpha/")));

  seen.length = 0;
  const pages = await module.extractImages(chapters[0].id);
  assert.deepEqual(plain(pages), fixtures.expected.images);
  assert.ok(seen.some((entry) => entry.url === "https://m.mangahere.cc/roll_manga/fixture_alpha/v02/c003/1.html"));
  assert.ok(seen.every((entry) => entry.headers.Cookie === undefined));
  assert.equal(pages[0].headers.Referer, "https://www.mangahere.cc/");

  await assert.rejects(() => module.extractImages("https://www.mangahere.cc/manga/fixture_alpha/"), /Invalid MangaHere chapter/);
  await assert.rejects(() => module.extractDetails("https://example.com/manga/x/"), /Invalid MangaHere series/);

  // Failure modes must throw rather than return empty success.
  const failing = await loadModule("modules/mangahere/index.js", {
    fetchv2: async (url) => {
      const parsedURL = new URL(url);
      if (parsedURL.pathname === "/search") return response(fixtures.search);
      const slug = parsedURL.pathname.split("/").filter(Boolean)[1];
      if (parsedURL.hostname === "m.mangahere.cc") {
        const mobileSlug = parsedURL.pathname.split("/").filter(Boolean)[1];
        if (mobileSlug === "fixture_partial") return response(fixtures.chapter.replace("/3<", "/5<"));
        if (mobileSlug === "fixture_empty") return response("<html><body>nothing</body></html>");
        throw new Error(`Unexpected URL: ${url}`);
      }
      if (slug === "fixture_excluded") return response(fixtures.excluded);
      if (slug === "fixture_gated") return response(fixtures.gated);
      if (slug === "fixture_challenge") return response("<html><title>Just a moment...</title></html>");
      if (slug === "fixture_empty" || slug === "fixture_partial") return response(fixtures.details);
      if (slug === "fixture_nogenre") return response(fixtures.details.replace(/<p class="detail-info-right-tag-list">[\s\S]*?<\/p>/, ""));
      if (slug === "fixture_mature") return response(fixtures.details.replace(">Action<", ">Mature<").replace("title=\"Action\"", "title=\"Mature\""));
      if (slug === "fixture_blocked") return response("", 403);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  // Emitted URLs are strict RFC 3986: no spaces, brackets or bare percent signs.
  const strictPages = await (await loadModule("modules/mangahere/index.js", {
    fetchv2: async (url) => (new URL(url).hostname === "m.mangahere.cc"
      ? response(fixtures.chapter.replace(/data-original="[^"]*01-001[^"]*"/, 'data-original="//zjcdn.mangahere.org/store/a b/[x]%/p 1.jpg?t=1&k=[2]"'))
      : response(fixtures.details)),
  })).extractImages("https://www.mangahere.cc/manga/fixture_alpha/v01/c001/1.html");
  for (const page of strictPages) assert.ok(/^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/.test(page.url) && !/%(?![0-9A-Fa-f]{2})/.test(page.url), page.url);
  assert.ok(strictPages.some((page) => page.url.includes("a%20b/%5Bx%5D%25/p%201.jpg?t=1&k=%5B2%5D")));
  await assert.rejects(() => failing.extractDetails("fixture_excluded"), /excluded by content policy/);
  await assert.rejects(() => failing.extractChapters("fixture_excluded"), /excluded by content policy/);
  await assert.rejects(() => failing.extractDetails("fixture_gated"), /age-restriction/);
  await assert.rejects(() => failing.extractChapters("fixture_challenge"), /bot-check/);
  await assert.rejects(() => failing.extractDetails("fixture_nogenre"), /excluded by content policy/);
  await assert.rejects(() => failing.extractChapters("fixture_nogenre"), /excluded by content policy/);
  await assert.rejects(() => failing.extractDetails("fixture_mature"), /excluded by content policy/);
  await assert.rejects(() => failing.extractImages("https://www.mangahere.cc/manga/fixture_excluded/c001/1.html"), /excluded by content policy/);
  await assert.rejects(() => failing.extractImages("https://www.mangahere.cc/manga/fixture_nogenre/c001/1.html"), /excluded by content policy/);
  await assert.rejects(() => failing.extractImages("https://www.mangahere.cc/manga/fixture_gated/c001/1.html"), /excluded by content policy/);
  assert.equal((await failing.searchResults("x", 1)).items.length, 0);
  await assert.rejects(() => failing.extractImages("https://www.mangahere.cc/manga/fixture_empty/c001/1.html"), /no readable pages|chapter metadata/);
  await assert.rejects(() => failing.extractImages("https://www.mangahere.cc/manga/fixture_partial/c001/1.html"), /3 of 5 pages/);
  await assert.rejects(() => failing.extractImages("https://www.mangahere.cc/manga/fixture_blocked/c001/1.html"), /HTTP 403/);
});

test("MangaHere falls back to the desktop reader with a plain-string unpack and never evaluates it", async () => {
  const dir = "modules/mangahere/fixtures";
  const desktop = await text(`${dir}/chapter-desktop.html`);
  const funOne = await text(`${dir}/chapterfun-1.txt`);
  const funThree = await text(`${dir}/chapterfun-3.txt`);
  const unavailable = await text(`${dir}/chapter-unavailable.html`);
  const licensed = await text(`${dir}/chapter-licensed.html`);
  const seriesPage = await text(`${dir}/details.html`);
  const seen = [];
  const module = await loadModule("modules/mangahere/index.js", {
    eval: () => { throw new Error("eval must not be used"); },
    fetchv2: async (url) => {
      const parsed = new URL(url);
      // Series pages feed the content gate and are not part of the reader flow.
      if (/^\/manga\/[^/]+\/$/.test(parsed.pathname)) return response(seriesPage);
      seen.push(url);
      if (parsed.hostname === "m.mangahere.cc") {
        return response(parsed.pathname.includes("/fixture_licensed/") ? licensed : unavailable);
      }
      if (parsed.pathname.endsWith("/chapterfun.ashx")) {
        assert.equal(parsed.searchParams.get("cid"), "9001");
        assert.equal(parsed.searchParams.get("key"), "4f1a9c3e7b2d5086");
        const page = parsed.searchParams.get("page");
        if (page === "1") return response(funOne);
        if (page === "3") return response(funThree);
        throw new Error(`Unexpected page ${page}`);
      }
      if (parsed.pathname === "/manga/fixture_alpha/c009/1.html") return response(desktop);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const pages = JSON.parse(JSON.stringify(await module.extractImages("https://www.mangahere.cc/manga/fixture_alpha/c009/1.html")));
  assert.deepEqual(pages.map((page) => page.url), [
    "https://zjcdn.mangahere.org/store/manga/1/01-009.0/compressed/ufixture-000.jpg?token=aaa&ttl=1",
    "https://zjcdn.mangahere.org/store/manga/1/01-009.0/compressed/ufixture-001.jpg?token=bbb&ttl=1",
    "https://zjcdn.mangahere.org/store/manga/1/01-009.0/compressed/ufixture-002.jpg?token=ccc&ttl=1",
  ]);
  assert.equal(pages[0].headers.Referer, "https://www.mangahere.cc/");
  assert.equal(seen.length, 4);
  // A licensed notice is final: no desktop fallback.
  seen.length = 0;
  await assert.rejects(
    () => module.extractImages("https://www.mangahere.cc/manga/fixture_licensed/c001/1.html"),
    /licensed/,
  );
  assert.equal(seen.length, 1);
});

// Flight chunks are JSON-escaped inside the HTML, so edit them in escaped form.
const aniverseEdit = (html, from, to) => html.split(JSON.stringify(from).slice(1, -1)).join(JSON.stringify(to).slice(1, -1));
const aniverseGenres = (html, list) => html.replace(/\\"genres\\":\[[^\]]*\]/, `\\"genres\\":${JSON.stringify(list).replace(/"/g, '\\"')}`);

test("Aniverse parses search, feeds, details, free chapters and page images behind the adult gate", async () => {
  const dir = "modules/aniverse/fixtures";
  const fx = {
    details: await text(`${dir}/details.html`),
    chapter: await text(`${dir}/chapter.html`),
    locked: await text(`${dir}/chapter-locked.html`),
    listing: await text(`${dir}/listing.json`),
    quick: await text(`${dir}/search.json`),
    home: await text(`${dir}/home.html`),
  };
  const requests = [];
  const make = (variants = {}) => loadModule("modules/aniverse/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url) => {
      requests.push(url);
      assert.match(url, /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/, `not strict RFC 3986: ${url}`);
      if (url.includes("/api/anime/quicksearch?q=zzzz")) return response("[]");
      if (url.includes("/api/anime/quicksearch?")) return response(fx.quick);
      if (url.includes("/api/manga?")) return response(fx.listing);
      if (url.endsWith("/manga")) return response(fx.home);
      if (url.includes("/read/")) return response(variants.chapter || fx.chapter);
      const slug = url.split("/manga/")[1];
      if (slug === "fixture-ecchi") return response(aniverseEdit(fx.details, '"Adventure"', '"Ecchi"'));
      if (slug === "fixture-adultflag") return response(aniverseEdit(fx.details, '"isAdult":false', '"isAdult":true'));
      if (slug === "fixture-nogenre") return response(aniverseGenres(fx.details, []));
      if (slug === "fixture-tagged") return response(aniverseEdit(fx.details, '"Shounen"', '"Explicit Sex"'));
      if (slug === "fixture-broken") return response("<html><body>nothing</body></html>");
      return response(variants.details || fx.details);
    },
  });
  const module = await make();
  const plain = (value) => JSON.parse(JSON.stringify(value));

  const search = plain(await module.searchResults("fixture", 1));
  assert.deepEqual(search.items.map((item) => item.title), ["Fixture Alpha", "Fixture & Beta"]);
  assert.equal(search.items[0].id, "https://aniverse.fr/manga/fixture-alpha");
  assert.equal(search.hasMore, false);
  assert.deepEqual(plain(await module.searchResults("zzzz", 1)), { items: [], hasMore: false });

  const details = plain(await module.extractDetails(search.items[0].id));
  assert.equal(details.title, "Fixture Alpha");
  assert.equal(details.description, "Un manga de test.\n\nDeuxième ligne & fin.");
  assert.deepEqual(details.genres, ["Action", "Adventure"]);
  assert.deepEqual(details.authors, ["Auteur Un", "Artiste Deux"]);
  assert.equal(details.status, "En cours");
  assert.equal(details.year, "2020");
  assert.equal(details.image, "https://cdn.onefy.me/t/manga/00000000-0000-4000-8000-000000000001/poster-aaaa1111.png");

  // Chapter 3 is paid early access (premiumUntil in the future): never listed.
  const chapters = plain(await module.extractChapters(search.items[0].id));
  assert.deepEqual(chapters.map((chapter) => chapter.number), [2.5, 2, 1]);
  assert.equal(chapters[1].title, "Chapitre 2 - Le départ");
  assert.equal(chapters[2].title, "Chapitre 1");
  assert.ok(chapters.every((chapter) => chapter.language === "fr" && chapter.id.startsWith("https://aniverse.fr/read/fixture-alpha/")));

  const pages = plain(await module.extractImages(chapters[2].id));
  assert.equal(pages.length, 3);
  assert.ok(pages.every((page) => page.url.startsWith("https://cdn.onefy.me/raw/manga/") && page.headers.Referer === "https://aniverse.fr/"));

  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["popular", "latest"]);
  assert.deepEqual(home.sections[0].items.map((item) => item.href.split("/").pop()), ["fixture-alpha", "fixture-beta"]);
  assert.deepEqual(home.sections[1].items.map((item) => item.href.split("/").pop()), ["fixture-alpha", "fixture-beta"]);
  assert.equal(home.sections[1].items[1].title, "Fixture & Beta");
  assert.deepEqual(plain((await module.discoveryFeed("popular", 2)).items), []);
  assert.equal((await module.discoveryFeed("latest", 2)).hasMore, true);

  await assert.rejects(() => module.extractDetails("https://example.com/manga/x"), /Invalid Aniverse/);
  await assert.rejects(() => module.extractImages("https://aniverse.fr/manga/fixture-alpha"), /Invalid Aniverse/);
  // Chapters must belong to the selected series.
  await assert.rejects(() => module.extractImages("https://aniverse.fr/read/other-series/00000000-0000-4000-8000-000000000011"), /does not belong/);
  await assert.rejects(() => module.extractImages("https://aniverse.fr/read/fixture-alpha/00000000-0000-4000-8000-000000000099"), /does not belong/);
});

test("Aniverse listings use the reviewed snapshot, cap live lookups and allow a lone Nudity tag", async () => {
  const dir = "modules/aniverse/fixtures";
  const listing = JSON.parse(await text(`${dir}/listing.json`));
  const details = await text(`${dir}/details.html`);
  const card = (slug) => ({ ...listing.items[0], slug, title: slug, id: slug });
  const requests = [];
  const mk = (items) => loadModule("modules/aniverse/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url) => {
      requests.push(url);
      if (url.includes("/api/manga?")) return response(JSON.stringify({ items, page: 1, hasNextPage: false }));
      return response(aniverseEdit(details, '"Shounen"', '"Nudity"'));
    },
  });
  // Snapshot-blocked and snapshot-known slugs need no title-page request.
  const module = await mk([card("puppy-lovers"), card("hana-fuda"), card("1-2-love")]);
  const feed = JSON.parse(JSON.stringify(await module.discoveryFeed("latest", 1)));
  assert.deepEqual(feed.items.map((item) => item.title), ["1-2-love"]);
  assert.equal(requests.filter((url) => url.includes("/manga/")).length, 0);
  // The snapshot-blocked title is refused at details even if its page looks clean.
  await assert.rejects(() => module.extractDetails("https://aniverse.fr/manga/puppy-lovers"), /adult\/mature/);
  // Unknown titles are looked up live, at most 6 per call; the rest stay hidden.
  const unknown = await mk(Array.from({ length: 8 }, (_, i) => card(`fixture-new-${i}`)));
  const before = requests.length;
  const result = JSON.parse(JSON.stringify(await unknown.discoveryFeed("latest", 1)));
  assert.equal(result.items.length, 6);
  assert.equal(requests.length - before, 7);
  // A lone "Nudity" tag on a safe-genre title does not hide it.
  const one = await unknown.extractDetails("https://aniverse.fr/manga/fixture-new-0");
  assert.equal(one.title, "Fixture Alpha");
});

test("Aniverse refuses adult titles, locked chapters and unreadable pages (fail closed)", async () => {
  const dir = "modules/aniverse/fixtures";
  const details = await text(`${dir}/details.html`);
  const chapter = await text(`${dir}/chapter.html`);
  const locked = await text(`${dir}/chapter-locked.html`);
  const make = (variant) => loadModule("modules/aniverse/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url) => {
      if (url.includes("/read/")) return response(variant === "locked" ? locked : variant === "premium-row" ? aniverseEdit(chapter, '"id":"00000000-0000-4000-8000-000000000011"', '"id":"00000000-0000-4000-8000-000000000011","premiumUntil":"2099-01-01T00:00:00.000Z"') : variant === "redirected" ? "<html><body>sign-in</body></html>" : chapter);
      if (variant === "adult-genre") return response(aniverseEdit(details, '"Adventure"', '"Hentai"'));
      if (variant === "mature") return response(aniverseEdit(details, '"Adventure"', '"Mature"'));
      if (variant === "adult-flag") return response(aniverseEdit(details, '"isAdult":false', '"isAdult":true'));
      if (variant === "no-flag") return response(aniverseEdit(details, '"isAdult":false,', ''));
      if (variant === "no-genres") return response(aniverseGenres(details, []));
      if (variant === "explicit-tag") return response(aniverseEdit(details, '"Shounen"', '"Explicit Sex"'));
      return response(details);
    },
  });
  const series = "https://aniverse.fr/manga/fixture-alpha";
  const chapterURL = "https://aniverse.fr/read/fixture-alpha/00000000-0000-4000-8000-000000000011";
  for (const variant of ["adult-genre", "mature", "adult-flag", "no-flag", "no-genres", "explicit-tag"]) {
    await assert.rejects(async () => (await make(variant)).extractDetails(series), /adult\/mature/, variant);
    await assert.rejects(async () => (await make(variant)).extractChapters(series), /adult\/mature/, variant);
    await assert.rejects(async () => (await make(variant)).extractImages(chapterURL), /adult\/mature/, variant);
  }
  await assert.rejects(async () => (await make("locked")).extractImages(chapterURL), /not readable without an account|locked/);
  await assert.rejects(async () => (await make("redirected")).extractImages(chapterURL), /not readable without an account/);
  await assert.rejects(async () => (await make("premium-row")).extractImages(chapterURL), /locked/);
});

test("Aniverse fails on challenge pages, empty bodies and unreadable payloads", async () => {
  const challenge = '<html><head><title>Just a moment...</title></head><body>cf-challenge</body></html>';
  const make = (body, status = 200) => loadModule("modules/aniverse/index.js", {
    fetchv2: async () => response(body, status),
    setTimeout: (fn) => fn(),
  });
  await assert.rejects(async () => (await make(challenge)).extractDetails("/manga/x"), /bot-check/);
  await assert.rejects(async () => (await make("")).extractDetails("/manga/x"), /empty response/);
  await assert.rejects(async () => (await make("<html></html>")).extractDetails("/manga/x"), /did not contain title data/);
  await assert.rejects(async () => (await make("denied", 403)).extractDetails("/manga/y"), /HTTP 403/);
  await assert.rejects(async () => (await make("{}")).searchResults("x", 1), /did not return a list/);
  await assert.rejects(async () => (await make('{"items":[]}')).discoveryFeed("latest", 1), /no titles/);
});

test("MangaBuddy parses Comizy search, safe details, ordered chapters, and reader pages", async () => {
  const fixtures = {
    search: await text("modules/mangabuddy/fixtures/search.json"),
    details: await text("modules/mangabuddy/fixtures/details.html"),
    chapters: await text("modules/mangabuddy/fixtures/chapters.json"),
    chapter: await text("modules/mangabuddy/fixtures/chapter.html"),
    latest: await text("modules/mangabuddy/fixtures/latest.html"),
    ranking: await text("modules/mangabuddy/fixtures/ranking.html"),
    expected: await json("modules/mangabuddy/fixtures/expected.json"),
  };
  const module = await loadModule("modules/mangabuddy/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(typeof url, "string");
      assert.equal(method, "GET");
      assert.equal(body, null);
      const parsed = new URL(url);
      if (parsed.hostname === "api.comizy.io") {
        assert.equal(options.responseClass, "json");
        if (parsed.pathname === "/titles/search") return response(fixtures.search);
        if (parsed.pathname === "/titles/fixture-safe-id/chapters") return response(fixtures.chapters);
      }
      assert.equal(parsed.hostname, "comizy.io");
      assert.equal(options.responseClass, "html");
      if (parsed.pathname === "/fixture-chronicle") return response(fixtures.details);
      if (parsed.pathname.startsWith("/fixture-chronicle/")) return response(fixtures.chapter);
      if (parsed.pathname === "/fixture-adult") {
        return response(fixtures.details.replace('"isAdult":false', '"isAdult":true'));
      }
      if (parsed.pathname === "/latest") return response(fixtures.latest);
      if (parsed.pathname === "/ranking") return response(fixtures.ranking);
      throw new Error(`Unexpected MangaBuddy URL: ${url}`);
    },
  });

  assert.deepEqual(JSON.parse(JSON.stringify(await module.searchResults("fixture", 1))), fixtures.expected.search);
  const details = await module.extractDetails(fixtures.expected.search.items[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(details)), fixtures.expected.details);

  const chapters = await module.extractChapters(details.id);
  assert.deepEqual(JSON.parse(JSON.stringify(chapters)), fixtures.expected.chapters);
  assert.equal(chapters.some((chapter) => /1-4/.test(chapter.title)), false, "omnibus range row is omitted");
  assert.deepEqual(JSON.parse(JSON.stringify(await module.extractImages(chapters[0].id))), fixtures.expected.images);

  assert.deepEqual(JSON.parse(JSON.stringify(await module.discoveryHome())), fixtures.expected.discovery);
  assert.deepEqual(
    JSON.parse(JSON.stringify(await module.discoveryFeed("popular", 1))),
    { items: fixtures.expected.discovery.sections[0].items, hasMore: false },
  );
  await assert.rejects(
    () => module.extractDetails("https://comizy.io/fixture-adult"),
    /marked this title as adult/i,
  );
});

test("MangaBuddy paginates, retries transient API responses, and coalesces shared title loads", async () => {
  const fixtures = {
    search: await text("modules/mangabuddy/fixtures/search.json"),
    details: await text("modules/mangabuddy/fixtures/details.html"),
    chapters: await text("modules/mangabuddy/fixtures/chapters.json"),
    latest: await text("modules/mangabuddy/fixtures/latest.html"),
    ranking: await text("modules/mangabuddy/fixtures/ranking.html"),
  };
  const calls = [];
  let retryAttempts = 0;
  let inFlightHTML = 0;
  let maxInFlightHTML = 0;
  const withMore = (fixture, hasMore) => hasMore
    ? fixture.replace(/"has_next":false/, '"has_next":true')
    : fixture;
  const module = await loadModule("modules/mangabuddy/index.js", {
    setTimeout: (callback) => { callback(); return 0; },
    clearTimeout: () => {},
    fetchv2: async (url, headers, method, body, options) => {
      const parsed = new URL(url);
      calls.push({ url, headers, method, body, options });
      assert.equal(method, "GET");
      assert.equal(body, null);

      if (parsed.hostname === "api.comizy.io") {
        assert.equal(options.responseClass, "json");
        if (parsed.pathname === "/titles/search") {
          if (parsed.searchParams.get("q") === "retry") {
            retryAttempts += 1;
            if (retryAttempts === 1) return response("temporary upstream failure", 503);
          }
          const payload = JSON.parse(fixtures.search);
          payload.data.pagination = {
            has_next: parsed.searchParams.get("page") === "2",
          };
          return response(JSON.stringify(payload));
        }
        if (parsed.pathname === "/titles/fixture-safe-id/chapters") return response(fixtures.chapters);
      }

      assert.equal(parsed.hostname, "comizy.io");
      assert.equal(options.responseClass, "html");
      inFlightHTML += 1;
      maxInFlightHTML = Math.max(maxInFlightHTML, inFlightHTML);
      try {
        await Promise.resolve();
        if (parsed.pathname === "/fixture-chronicle") return response(fixtures.details);
        if (parsed.pathname === "/latest") {
          return response(withMore(fixtures.latest, parsed.searchParams.has("page")));
        }
        if (parsed.pathname === "/ranking") {
          return response(withMore(fixtures.ranking, parsed.searchParams.has("page")));
        }
      } finally {
        inFlightHTML -= 1;
      }
      throw new Error(`Unexpected MangaBuddy URL: ${url}`);
    },
  });

  const pagedSearch = await module.searchResults({
    text: "fixture",
    tags: ["Fantasy"],
    excludeTags: ["Horror"],
    status: "Ongoing",
  }, 2);
  assert.equal(pagedSearch.items.length, 1);
  assert.equal(pagedSearch.hasMore, true);
  const searchCall = calls.find((call) => {
    const parsed = new URL(call.url);
    return parsed.hostname === "api.comizy.io" && parsed.pathname === "/titles/search"
      && parsed.searchParams.get("page") === "2";
  });
  assert.ok(searchCall, "search page 2 must be requested");
  assert.equal(new URL(searchCall.url).searchParams.get("q"), "fixture");

  const retried = await module.searchResults("retry", 1);
  assert.equal(retried.items.length, 1);
  assert.equal(retryAttempts, 2, "a transient API failure should be retried once");

  const [details, chapters] = await Promise.all([
    module.extractDetails("https://comizy.io/fixture-chronicle"),
    module.extractChapters("https://comizy.io/fixture-chronicle"),
  ]);
  assert.equal(details.title, "Fixture Chronicle");
  assert.equal(chapters.length, 4);
  assert.equal(
    calls.filter((call) => new URL(call.url).pathname === "/fixture-chronicle").length,
    1,
    "concurrent details and chapters must share one title HTML request",
  );
  await module.extractDetails("https://comizy.io/fixture-chronicle");
  assert.equal(
    calls.filter((call) => new URL(call.url).pathname === "/fixture-chronicle").length,
    1,
    "cached title details must not refetch HTML",
  );

  const latestPage = await module.discoveryFeed("latest", 2);
  assert.equal(latestPage.items.length, 1);
  assert.equal(latestPage.hasMore, true);
  assert.deepEqual(
    JSON.parse(JSON.stringify(await module.searchResults("__feed:latest", 2))),
    JSON.parse(JSON.stringify(latestPage)),
  );
  const rankingPage = await module.discoveryFeed("ranking", 2);
  assert.equal(rankingPage.items.length, 1);
  assert.equal(rankingPage.hasMore, true);

  const home = await module.discoveryHome();
  assert.equal(home.sections.length, 2);
  assert.equal(home.sections[0].id, "popular");
  assert.equal(home.sections[1].id, "latest");
  assert.equal(maxInFlightHTML, 2, "home sections should load concurrently");
});

test("MangaBuddy rejects malformed, challenged, out-of-scope, and unsafe data", async () => {
  const fixtures = {
    details: await text("modules/mangabuddy/fixtures/details.html"),
    chapter: await text("modules/mangabuddy/fixtures/chapter.html"),
  };
  const fallbackChapter = `<!doctype html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: { pageProps: { initialChapter: {
      pages: [],
      images: ["https://x1.cmzcdn.org/e/fallback.webp"],
    } } },
  })}</script>`;
  const unsafeChapter = fixtures.chapter.replace(
    /https:\/\/x[12]\.cmzcdn\.org\/e\/[^" ]+/g,
    "https://evil.example/e/bad",
  );
  const module = await loadModule("modules/mangabuddy/index.js", {
    setTimeout: (callback) => { callback(); return 0; },
    clearTimeout: () => {},
    fetchv2: async (url, headers, method, body, options) => {
      const parsed = new URL(url);
      assert.equal(method, "GET");
      assert.equal(body, null);
      if (parsed.hostname === "api.comizy.io" && parsed.pathname === "/titles/search") {
        assert.equal(options.responseClass, "json");
        const query = parsed.searchParams.get("q");
        if (query === "challenge") return response("<html>captcha</html>");
        if (query === "dropped") return { ok: true, status: 200, bodyDropped: true, dropReason: "maxBytesHint" };
        if (query === "malformed") return response(JSON.stringify({ success: true, data: {} }));
        if (query === "not-found") return response("missing", 404);
      }
      assert.equal(parsed.hostname, "comizy.io");
      assert.equal(options.responseClass, "html");
      if (parsed.pathname === "/fixture-empty-title") {
        return response(fixtures.details.replace('"name":"Fixture Chronicle"', '"name":""'));
      }
      if (parsed.pathname === "/fixture-missing") return response("<html><body>missing data</body></html>");
      if (parsed.pathname === "/fixture-chronicle/fallback") return response(fallbackChapter);
      if (parsed.pathname === "/fixture-chronicle/unsafe") return response(unsafeChapter);
      throw new Error(`Unexpected MangaBuddy URL: ${url}`);
    },
  });

  await assert.rejects(() => module.searchResults("challenge"), /challenge page/i);
  await assert.rejects(() => module.searchResults("dropped"), /response was dropped/i);
  await assert.rejects(() => module.searchResults("malformed"), /no item list/i);
  await assert.rejects(() => module.searchResults("not-found"), /HTTP 404/i);
  await assert.rejects(
    () => module.extractDetails("https://evil.example/fixture-chronicle"),
    /Invalid MangaBuddy title identifier/i,
  );
  await assert.rejects(
    () => module.extractDetails("https://comizy.io/latest"),
    /Invalid MangaBuddy title identifier/i,
  );
  await assert.rejects(
    () => module.extractDetails("https://comizy.io/fixture-missing"),
    /did not contain Next data/i,
  );
  await assert.rejects(
    () => module.extractDetails("https://comizy.io/fixture-empty-title"),
    /did not contain a title/i,
  );

  const fallbackImages = await module.extractImages("https://comizy.io/fixture-chronicle/fallback");
  assert.equal(fallbackImages.length, 1);
  assert.equal(fallbackImages[0].url, "https://x1.cmzcdn.org/e/fallback.webp");
  await assert.rejects(
    () => module.extractImages("https://comizy.io/fixture-chronicle/unsafe"),
    /no readable page images/i,
  );
});

test("MGRead (LikeManga) parses search, details, paginated chapters, and CDN page images", async () => {
  const fixtures = {
    search: await text("modules/mgread/fixtures/search.html"),
    details: await text("modules/mgread/fixtures/details.html"),
    chapter: await text("modules/mgread/fixtures/chapter.html"),
    expected: await json("modules/mgread/fixtures/expected.json"),
  };
  const module = await loadModule("modules/mgread/index.js", {
    fetchv2: async (url) => {
      assert.equal(typeof url, "string");
      if (url.includes("?s=") || url.includes("/?s=")) return response(fixtures.search);
      if (url.includes("/chapter-")) return response(fixtures.chapter);
      if (url.includes("/manga/fixture-alpha")) return response(fixtures.details);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(search)), fixtures.expected.search);

  const details = await module.extractDetails(search.items[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(details)), fixtures.expected.details);

  const chapters = await module.extractChapters(search.items[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(chapters)), fixtures.expected.chapters);

  const pages = await module.extractImages(chapters[1].id);
  assert.deepEqual(JSON.parse(JSON.stringify(pages)), fixtures.expected.images);
});

async function mangaReadHarness(fixtures, state) {
  const row = (slug, genresHTML) => `<div class="row c-tabs-item__content"><div class="post-title"><h3 class="h4"><a href="https://www.mangaread.org/manga/${slug}/">${slug}</a></h3></div><div class="post-content_item mg_genres "><div class="summary-content">${genresHTML}</div></div></div>`;
  const resultsPage = (total, rows) => `<html><body><h1>${total} results for "x"</h1>${rows.join("")}</body></html>`;
  const titlePage = (bodyClass, genresHTML) => fixtures.details
    .replace(/<body class="[^"]*">/, `<body class="${bodyClass}">`)
    .replace(/<div class="genres-content">[\s\S]*?<\/div>/, genresHTML === null ? "" : `<div class="genres-content">${genresHTML}</div>`);
  const seen = [];
  const module = await loadModule("modules/mangaread/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(typeof url, "string");
      assert.equal(new URL(url).hostname, "www.mangaread.org");
      assert.equal(options.responseClass, "html");
      seen.push(url);
      const mode = state.mode;
      if (mode === "challenge") {
        return response("<html><head><title>Just a moment...</title></head><body>cf-browser-verification</body></html>", 403);
      }
      if (mode === "empty") return response("   ");
      if (mode === "no-images") return response("<html><body><div class=\"reading-content\"></div></body></html>");
      if (url.includes("?s=")) {
        // Every search / feed request asks the site for adult=0; the adult=1
        // request is the flag-list read.
        assert.ok(url.includes("adult=0") || url.includes("adult=1"), url);
        if (url.includes("adult=1")) {
          if (mode === "blocklist-short") return response(resultsPage(3, [row("fixture-flagged", "<a>Action</a>")]));
          if (mode === "blocklist-broken") return response("<html><body>nothing here</body></html>");
          return response(fixtures.adultFlag);
        }
        if (url.includes("s=fullmore") && url.includes("/page/2/")) return response(fixtures.search);
        if (url.includes("s=full")) {
          const rows = Array.from({ length: 12 }, (_, i) => row(`full-${i}`, "<a>Action</a>"));
          return response(resultsPage(url.includes("s=fullmore") ? 20 : 12, rows));
        }
        if (url.includes("/page/2/")) return response("", 404);
        if (url.includes("s=nothing")) return response("<html><body><h2>No matches found. Try a different search...</h2></body></html>");
        if (url.includes("m_orderby=")) return response(fixtures.listing);
        return response(fixtures.search);
      }
      if (/\/manga\/fixture-alpha\/chapter-/.test(url)) {
        if (mode === "adult-chapter-flag") return response(fixtures.chapter.replace(/<body class="/, '<body class="adult-content '));
        return response(fixtures.chapter);
      }
      if (url === "https://www.mangaread.org/manga/fixture-alpha/") {
        if (mode === "adult-body") return response(titlePage("manga-page adult-content censored", "<a>Action</a>"));
        if (mode === "adult-genre") return response(titlePage("manga-page", "<a>Action</a>, <a>Shounen Ai</a>"));
        if (mode === "no-genres") return response(titlePage("manga-page", null));
        return response(fixtures.details);
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  return { module, seen };
}

async function mangaReadFixtures() {
  return {
    search: await text("modules/mangaread/fixtures/search.html"),
    listing: await text("modules/mangaread/fixtures/listing.html"),
    adultFlag: await text("modules/mangaread/fixtures/adult-flag.html"),
    details: await text("modules/mangaread/fixtures/details.html"),
    chapter: await text("modules/mangaread/fixtures/chapter.html"),
    expected: await json("modules/mangaread/fixtures/expected.json"),
  };
}

test("MangaRead (Madara) parses search, listings, series-owned chapters, and page images, and fails closed", async () => {
  const fixtures = await mangaReadFixtures();
  const manifest = await json("modules/mangaread/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["www.mangaread.org"]);
  const state = { mode: "ok" };
  const { module, seen } = await mangaReadHarness(fixtures, state);
  const plain = (value) => JSON.parse(JSON.stringify(value));

  const search = await module.searchResults("fixture", 1);
  // Ecchi, Shounen Ai, the site's adult-flag list entry and the genre-less
  // row are removed; the duplicate row is merged.
  assert.deepEqual(plain(search), fixtures.expected.search);
  assert.deepEqual(plain(await module.searchResults("fixture", 2)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("nothing", 1)), { items: [], hasMore: false });
  // hasMore comes from the "N results for" total.
  assert.equal((await module.searchResults("full", 1)).hasMore, false);
  assert.equal((await module.searchResults("fullmore", 1)).hasMore, true);

  assert.deepEqual(plain(await module.searchResults("__feed:popular", 1)), fixtures.expected.listing);
  assert.ok(seen.some((url) => url.includes("m_orderby=views") && url.includes("adult=0")));
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);
  assert.deepEqual(plain((await module.discoveryFeed("latest", 1)).items), fixtures.expected.listing.items);

  assert.deepEqual(plain(await module.extractDetails(search.items[0].id)), fixtures.expected.details);
  const chapters = await module.extractChapters(search.items[0].id);
  assert.deepEqual(plain(chapters), fixtures.expected.chapters);
  assert.equal(chapters.some((chapter) => chapter.number === 99), false);
  const pages = await module.extractImages(chapters[2].id);
  assert.deepEqual(plain(pages), fixtures.expected.images);

  await assert.rejects(() => module.extractChapters("https://www.mangaread.org/manga/../evil/"), /Invalid MangaRead series/);
  await assert.rejects(() => module.extractImages("https://www.mangaread.org/manga/fixture-alpha/"), /Invalid MangaRead chapter/);

  state.mode = "no-images";
  await assert.rejects(() => module.extractImages("https://www.mangaread.org/manga/fixture-alpha/chapter-9/"), /no readable pages/i);
  state.mode = "challenge";
  await assert.rejects(() => module.searchResults("challenge-query", 1), /bot-check/i);
  state.mode = "empty";
  await assert.rejects(() => module.extractDetails("https://www.mangaread.org/manga/fixture-empty/"), /empty response/i);
});

test("Aqua Manga (Madara) parses search, filtered listings, chapters, and page images, and refuses adult-tagged titles", async () => {
  const dir = "modules/aquamanga/fixtures";
  const fixtures = {
    search: await text(`${dir}/search.html`),
    listing: await text(`${dir}/listing.html`),
    blocked: await text(`${dir}/blocked.html`),
    details: await text(`${dir}/details.html`),
    ajax: await text(`${dir}/ajax-chapters.html`),
    chapter: await text(`${dir}/chapter.html`),
    expected: await json(`${dir}/expected.json`),
  };
  const manifest = await json("modules/aquamanga/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["aquamanga.io"]);
  assert.equal(manifest.releaseTrack, "beta");
  let mode = "ok";
  const calls = [];
  const module = await loadModule("modules/aquamanga/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(typeof url, "string");
      assert.equal(new URL(url).hostname, "aquamanga.io");
      assert.equal(options.responseClass, "html");
      calls.push(`${method} ${url}`);
      if (mode === "challenge") {
        return response("<html><head><title>Just a moment...</title></head><body>cf-browser-verification</body></html>", 403);
      }
      if (mode === "empty") return response("   ");
      if (mode === "no-images") return response("<html><body><div class=\"reading-content\"></div></body></html>");
      if (mode === "blocked-chapter") {
        return response(fixtures.chapter.replace('"genre":["Action","Adventure"]', '"genre":["Action","Ecchi"]'));
      }
      if (mode === "adult-title") {
        return response(fixtures.details.replace(">Adventure</a>", ">Mature</a>"));
      }
      if (/genre%5B%5D=adult/.test(url)) {
        assert.match(url, /genre%5B%5D=mature/);
        assert.match(url, /genre%5B%5D=ecchi/);
        return response(fixtures.blocked);
      }
      if (url.includes("?s=")) {
        if (url.includes("/page/2/")) return response("", 404);
        if (url.includes("s=nothing")) return response("<html><body><h2>No matches found. Try a different search...</h2></body></html>");
        if (url.includes("s=bigset")) return response(fixtures.search.replace("3 results for", "45 results for"));
        return response(fixtures.search);
      }
      if (/\/manga\/(?:page\/\d+\/)?\?m_orderby=(views|latest)/.test(url)) return response(fixtures.listing);
      if (url === "https://aquamanga.io/manga/fixture-partial/ajax/chapters/") {
        assert.equal(method, "POST");
        return response(fixtures.ajax.replace(/fixture-alpha/g, "fixture-partial"));
      }
      if (url === "https://aquamanga.io/manga/fixture-partial/") {
        // Lists 3 chapters but advertises 5.
        return response(fixtures.details.replace(/fixture-alpha/g, "fixture-partial").replace('data-total="3"', 'data-total="5"'));
      }
      if (/\/manga\/fixture-alpha\/chapter-/.test(url)) return response(fixtures.chapter);
      if (url === "https://aquamanga.io/manga/fixture-alpha/") {
        return response(fixtures.details);
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));

  // Search keeps clean rows and drops the Mature-tagged one; hasMore comes from
  // the "N results for" total (20 per page).
  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(plain(search), fixtures.expected.search);
  assert.equal(search.items.some((item) => /blocked/.test(item.id)), false);
  assert.deepEqual(plain(await module.searchResults("fixture", 2)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("nothing", 1)), { items: [], hasMore: false });
  assert.equal((await module.searchResults("bigset", 1)).hasMore, true);

  // Listings are filtered against the site's own genre-filter list.
  assert.deepEqual(plain(await module.searchResults("__feed:popular", 1)), fixtures.expected.listing);
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);
  assert.deepEqual(plain((await module.discoveryFeed("latest", 1)).items), fixtures.expected.listing.items);
  assert.equal(calls.filter((call) => /genre%5B%5D=adult/.test(call)).length, 1, "blocklist is cached across feeds");

  assert.deepEqual(plain(await module.extractDetails(search.items[0].id)), fixtures.expected.details);
  const chapters = await module.extractChapters(search.items[0].id);
  assert.deepEqual(plain(chapters), fixtures.expected.chapters);
  assert.equal(chapters.some((chapter) => chapter.number === 99), false);
  const pages = await module.extractImages(chapters[2].id);
  assert.deepEqual(plain(pages), fixtures.expected.images);
  // The ajax / homepage doubled-slug form maps to the same canonical id.
  assert.deepEqual(
    plain(await module.extractImages("https://aquamanga.io/manga/fixture-alpha/fixture-alpha/chapter-1/")),
    fixtures.expected.images,
  );

  // A title page advertising more chapters than it lists falls back to ajax.
  const full = await module.extractChapters("https://aquamanga.io/manga/fixture-partial/");
  assert.deepEqual(plain(full.map((chapter) => chapter.id)), [
    "https://aquamanga.io/manga/fixture-partial/chapter-5/",
    "https://aquamanga.io/manga/fixture-partial/chapter-4-5/",
    "https://aquamanga.io/manga/fixture-partial/chapter-3/",
    "https://aquamanga.io/manga/fixture-partial/chapter-2-the-second-one/",
    "https://aquamanga.io/manga/fixture-partial/chapter-1/",
  ]);
  assert.equal(full[1].releaseDate, "2026-12-03");

  await assert.rejects(() => module.extractChapters("https://aquamanga.io/manga/../evil/"), /Invalid Aqua Manga series/);
  await assert.rejects(() => module.extractImages("https://aquamanga.io/manga/fixture-alpha/"), /Invalid Aqua Manga chapter/);

  // Content gate: adult-tagged titles are refused in details, chapters, and images.
  mode = "adult-title";
  await assert.rejects(() => module.extractDetails("https://aquamanga.io/manga/fixture-adult/"), /tagged "Mature"/);
  await assert.rejects(() => module.extractChapters("https://aquamanga.io/manga/fixture-adult/"), /tagged "Mature"/);
  mode = "blocked-chapter";
  await assert.rejects(() => module.extractImages("https://aquamanga.io/manga/fixture-alpha/chapter-7/"), /tagged "Ecchi"/);

  mode = "no-images";
  await assert.rejects(() => module.extractImages("https://aquamanga.io/manga/fixture-alpha/chapter-9/"), /no readable pages/i);
  mode = "challenge";
  await assert.rejects(() => module.searchResults("challenge-query", 1), /bot-check/i);
  mode = "empty";
  await assert.rejects(() => module.extractDetails("https://aquamanga.io/manga/fixture-empty/"), /empty response/i);

  // Fail closed: if the genre filter is ignored (whole catalogue returned),
  // listings are refused rather than shown unfiltered.
  const unfiltered = await loadModule("modules/aquamanga/index.js", {
    fetchv2: async () => response(fixtures.listing.replace("3 series found", "2,275 series found")),
  });
  await assert.rejects(() => unfiltered.searchResults("__feed:popular", 1), /content filter/i);
});

test("MangaRead content gate refuses flagged, tagged and genre-less titles everywhere and fails closed", async () => {
  const fixtures = await mangaReadFixtures();
  const alpha = "https://www.mangaread.org/manga/fixture-alpha/";
  const chapterURL = "https://www.mangaread.org/manga/fixture-alpha/chapter-1/";
  // A fresh module (and fetch cache) per case.
  for (const [mode, pattern] of [
    ["adult-body", /flagged adult/],
    ["adult-genre", /tagged "Shounen Ai"/],
    ["no-genres", /no genre data/],
  ]) {
    const { module } = await mangaReadHarness(fixtures, { mode });
    await assert.rejects(() => module.extractDetails(alpha), pattern, `details ${mode}`);
    const chapters = await mangaReadHarness(fixtures, { mode });
    await assert.rejects(() => chapters.module.extractChapters(alpha), pattern, `chapters ${mode}`);
    const images = await mangaReadHarness(fixtures, { mode });
    await assert.rejects(() => images.module.extractImages(chapterURL), pattern, `images ${mode}`);
  }
  // A chapter page carrying the site's adult flag is refused even when the
  // title page looks clean.
  const flagged = await mangaReadHarness(fixtures, { mode: "adult-chapter-flag" });
  await assert.rejects(() => flagged.module.extractImages(chapterURL), /flagged adult/);
  // An incomplete or unreadable adult flag list refuses to list anything.
  for (const mode of ["blocklist-short", "blocklist-broken"]) {
    const { module } = await mangaReadHarness(fixtures, { mode });
    await assert.rejects(() => module.searchResults("fixture", 1), /adult flag list/, mode);
    await assert.rejects(() => module.searchResults("__feed:latest", 1), /adult flag list/, mode);
  }
});

test("Mangasushi (Madara) filters adult-tagged titles, parses ajax chapters and page images, and fails closed", async () => {
  const dir = "modules/mangasushi/fixtures";
  const fixtures = {
    search: await text(`${dir}/search.html`),
    listing: await text(`${dir}/listing.html`),
    details: await text(`${dir}/details.html`),
    detailsAdult: await text(`${dir}/details-adult.html`),
    detailsUntagged: await text(`${dir}/details-untagged.html`),
    chapters: await text(`${dir}/chapters.html`),
    chapter: await text(`${dir}/chapter.html`),
    expected: await json(`${dir}/expected.json`),
  };
  const manifest = await json("modules/mangasushi/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["mangasushi.org"]);
  const adultSlug = "isekai-ni-shoukan-saretan-dakedo-nandemo-kireteshimau-kennou-wo-teni-ireta-node-easy-mode-deshita";
  let mode = "ok";
  let ajaxCalls = 0;
  const module = await loadModule("modules/mangasushi/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(typeof url, "string");
      assert.equal(new URL(url).hostname, "mangasushi.org");
      assert.equal(options.responseClass, "html");
      if (mode === "challenge") {
        return response("<html><head><title>Just a moment...</title></head><body>cf-browser-verification</body></html>", 403);
      }
      if (mode === "empty") return response("   ");
      if (mode === "no-images") return response("<html><body><div class=\"reading-content\"></div></body></html>");
      if (url.includes("ajax/chapters")) {
        assert.equal(method, "POST");
        ajaxCalls += 1;
        return response(fixtures.chapters);
      }
      if (/[?&]m_orderby=(views|latest)/.test(url)) {
        assert.match(url, /[?&]s=&post_type=wp-manga/);
        return response(fixtures.listing);
      }
      if (url.includes("?s=")) {
        if (url.includes("s=full")) {
          const offset = url.includes("/page/2/") && !url.includes("fullsame") ? 12 : 0;
          const rows = Array.from({ length: 12 }, (_, i) => `<div class="row c-tabs-item__content"><div class="post-title"><h3 class="h4"><a href="https://mangasushi.org/manga/full-${i + offset}/">Full ${i + offset}</a></h3></div><div class="post-content_item mg_genres"><div class="summary-content"><a href="https://mangasushi.org/manga-genre/action/">Action</a></div></div></div>`);
          return response(`<html><body>${rows.join("")}</body></html>`);
        }
        if (url.includes("/page/2/")) return response("", 404);
        if (url.includes("s=nothing")) return response("<html><body><h2>No matches found. Try a different search...</h2></body></html>");
        return response(fixtures.search);
      }
      if (url === "https://mangasushi.org/manga/lonely-attack-on-the-different-world/") return response(fixtures.details);
      if (url === `https://mangasushi.org/manga/${adultSlug}/`) return response(fixtures.detailsAdult);
      if (url === "https://mangasushi.org/manga/the-girl-i-like-forgot-her-glasses/") return response(fixtures.detailsUntagged);
      if (/\/manga\/lonely-attack-on-the-different-world\/chapter-/.test(url)) return response(fixtures.chapter);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));

  // The adult-tagged card and the card without any genre list are filtered out.
  const search = await module.searchResults("lonely", 1);
  assert.deepEqual(plain(search), fixtures.expected.search);
  assert.equal(search.items.some((item) => item.id.includes(adultSlug)), false);
  assert.deepEqual(plain(await module.searchResults("lonely", 2)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("nothing", 1)), { items: [], hasMore: false });
  // hasMore follows the unfiltered page size and peeks at the next page.
  assert.equal((await module.searchResults("full", 1)).hasMore, true);
  // A repeated full page (no new ids) is not "more".
  assert.equal((await module.searchResults("fullsame", 1)).hasMore, false);

  assert.deepEqual(plain(await module.searchResults("__feed:popular", 1)), fixtures.expected.listing);
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);
  assert.deepEqual(plain((await module.discoveryFeed("latest", 1)).items), fixtures.expected.listing.items);

  assert.deepEqual(plain(await module.extractDetails(search.items[0].id)), fixtures.expected.details);
  const chapters = await module.extractChapters(search.items[0].id);
  assert.deepEqual(plain(chapters), fixtures.expected.chapters);
  assert.ok(ajaxCalls >= 1);
  assert.equal(chapters.some((chapter) => chapter.number === 9), false);
  const pages = await module.extractImages(chapters[2].id);
  assert.deepEqual(plain(pages), fixtures.expected.images);

  // Adult-tagged and untagged titles are refused at details and chapter time.
  const adultID = `https://mangasushi.org/manga/${adultSlug}/`;
  await assert.rejects(() => module.extractDetails(adultID), /tagged "adult"/);
  const before = ajaxCalls;
  await assert.rejects(() => module.extractChapters(adultID), /tagged "adult"/);
  assert.equal(ajaxCalls, before);
  await assert.rejects(() => module.extractDetails("the-girl-i-like-forgot-her-glasses"), /no genre information/);

  await assert.rejects(() => module.extractChapters("https://mangasushi.org/manga/../evil/"), /Invalid Mangasushi series/);
  await assert.rejects(() => module.extractImages("https://mangasushi.org/manga/lonely-attack-on-the-different-world/"), /Invalid Mangasushi chapter/);

  mode = "no-images";
  await assert.rejects(() => module.extractImages("https://mangasushi.org/manga/lonely-attack-on-the-different-world/chapter-9/"), /no readable pages/i);
  mode = "challenge";
  await assert.rejects(() => module.searchResults("challenge-query", 1), /bot-check/i);
  mode = "empty";
  await assert.rejects(() => module.extractDetails("https://mangasushi.org/manga/fixture-empty/"), /empty response/i);
});

test("Hayalistic (Madara, tr) filters adult/untagged/age-marked titles, lists unlocked chapters, binds images to the checked title, and fails closed", async () => {
  const dir = "modules/hayalistic/fixtures";
  const fx = {};
  for (const name of ["search", "search-empty", "listing", "details", "details-adult", "details-untagged", "details-marker", "details-locked", "details-fixture-r19", "details-fixture-rdereceli", "details-fixture-cinsel", "search-hidden", "chapter", "chapter-offhost"]) {
    fx[name] = await text(`${dir}/${name}.html`);
  }
  const manifest = await json("modules/hayalistic/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["hayalistic.site", "*.hayalistic.site"]);
  assert.equal(manifest.language, "tr");
  let mode = "ok";
  let ajaxCalls = 0;
  const detailsFor = {
    "calinan-kocam": () => fx.details,
    "fixture-adult": () => fx["details-adult"],
    "fixture-untagged": () => fx["details-untagged"],
    "fixture-marker": () => fx["details-marker"],
    "fixture-locked": () => fx["details-locked"],
    "fixture-r19": () => fx["details-fixture-r19"],
    "fixture-rdereceli": () => fx["details-fixture-rdereceli"],
    "fixture-cinsel": () => fx["details-fixture-cinsel"],
  };
  const requested = [];
  const module = await loadModule("modules/hayalistic/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(new URL(url).hostname, "hayalistic.site");
      assert.equal(options.responseClass, "html");
      assert.equal(headers.Referer.startsWith("https://hayalistic.site/"), true);
      requested.push(url);
      if (mode === "challenge") return response("<html><head><title>Just a moment...</title></head><body>cf-browser-verification</body></html>", 403);
      if (mode === "empty") return response("   ");
      if (url.includes("ajax/chapters")) { ajaxCalls += 1; return response("<ul></ul>"); }
      if (/[?&]m_orderby=(views|latest)/.test(url)) return response(fx.listing);
      if (url.includes("?s=")) {
        if (url.includes("/page/2/")) return response("", 404);
        if (url.includes("s=hidden")) return response(fx["search-hidden"]);
        if (url.includes("s=zzz")) return response(fx["search-empty"]);
        return response(fx.search);
      }
      const chapter = url.match(/^https:\/\/hayalistic\.site\/manga\/([a-z0-9-]+)\/(bolum-[0-9-]+)\/$/);
      if (chapter) return response(mode === "offhost" ? fx["chapter-offhost"] : mode === "no-images" ? "<html><body><div class=\"reading-content\"></div></body></html>" : fx.chapter);
      const series = url.match(/^https:\/\/hayalistic\.site\/manga\/([a-z0-9-]+)\/$/);
      if (series && detailsFor[series[1]]) return response(detailsFor[series[1]]());
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));

  // Search: the Yetiskin-tagged, genre-less and "+16" cards are hidden.
  const search = await module.searchResults("kocam", 1);
  assert.equal(search.items.length, 3);
  assert.ok(search.items.every((item) => item.id.startsWith("https://hayalistic.site/manga/")));
  assert.equal(search.items.some((item) => /fixture-/.test(item.id)), false);
  assert.deepEqual(plain(await module.searchResults("kocam", 2)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("zzz", 1)), { items: [], hasMore: false });
  // Snapshot-hidden slugs never appear in listings, and are refused by direct id without any request.
  const hiddenSearch = await module.searchResults("hidden", 1);
  assert.equal(hiddenSearch.items.length, 1);
  assert.equal(hiddenSearch.items.some((item) => item.id.includes("kardes-koruma-operasyonu")), false);
  for (const slug of ["erkek-basrolle-hapishanede-tanistim", "kardes-koruma-operasyonu", "canavar-veliahtin-karisi-oldum", "mese-agacinin-altinda"]) {
    const before = requested.length;
    const hiddenID = `https://hayalistic.site/manga/${slug}/`;
    await assert.rejects(() => module.extractDetails(hiddenID), /is hidden/);
    await assert.rejects(() => module.extractChapters(hiddenID), /is hidden/);
    await assert.rejects(() => module.extractImages(`${hiddenID}bolum-1/`), /is hidden/);
    assert.equal(requested.length, before);
  }
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);
  // The main feed uses the site's stable alphabetical order (the "views" order repeats titles between pages).
  assert.ok(requested.some((url) => /m_orderby=alphabet/.test(url)));
  assert.equal(requested.some((url) => /m_orderby=views/.test(url)), false);
  assert.equal(home.sections[0].items.length, 3);
  assert.equal((await module.discoveryFeed("latest", 1)).items.length, 3);

  const id = "https://hayalistic.site/manga/calinan-kocam/";
  const details = await module.extractDetails(id);
  assert.equal(details.title, "Çalınan Kocam");
  assert.deepEqual(plain(details.genres), ["Romantik", "Shoujo"]);
  assert.equal(details.status, "Devam Ediyor");
  assert.equal(details.image, "https://hayalistic.site/wp-content/uploads/2026/12/Calinan-Kocam_cover.webp");

  const chapters = await module.extractChapters(id);
  assert.equal(chapters.length, 21);
  assert.equal(chapters[0].id, "https://hayalistic.site/manga/calinan-kocam/bolum-20/");
  assert.equal(chapters[0].number, 20);
  assert.equal(chapters[0].releaseDate, "2026-12-18");
  assert.equal(chapters[0].language, "tr");
  assert.ok(chapters.every((chapter) => chapter.id.startsWith(id)));
  assert.equal(ajaxCalls, 0);

  const pages = await module.extractImages(chapters[0].id);
  assert.equal(pages.length, 4);
  for (const page of pages) {
    assert.match(page.url, /^https:\/\/cdn\.hayalistic\.site\/manga_[0-9a-f]+\/[0-9a-f]+\/page_\d+_001\.webp$/);
    assert.equal(page.headers.Referer, "https://hayalistic.site/");
  }

  // Refused: adult-tagged, untagged and age-marked titles (details, chapters, images).
  for (const [slug, pattern] of [["fixture-r19", /adult description/], ["fixture-rdereceli", /adult description/], ["fixture-cinsel", /adult description/], ["fixture-adult", /tagged "yetiskin"/], ["fixture-untagged", /no genre information/], ["fixture-marker", /age marker/]]) {
    await assert.rejects(() => module.extractDetails(`https://hayalistic.site/manga/${slug}/`), pattern);
    await assert.rejects(() => module.extractChapters(`https://hayalistic.site/manga/${slug}/`), pattern);
    await assert.rejects(() => module.extractImages(`https://hayalistic.site/manga/${slug}/bolum-20/`), pattern);
  }
  // Locked rows are never listed; ownership: a chapter not in the checked title's list is refused.
  const lockedChapters = await module.extractChapters("https://hayalistic.site/manga/fixture-locked/");
  assert.equal(lockedChapters.length, 20);
  assert.equal(lockedChapters.some((chapter) => chapter.id.endsWith("/bolum-20/")), false);
  await assert.rejects(() => module.extractImages("https://hayalistic.site/manga/fixture-locked/bolum-20/"), /not part of an available title/);
  await assert.rejects(() => module.extractImages("https://hayalistic.site/manga/calinan-kocam/bolum-999/"), /not part of an available title/);

  await assert.rejects(() => module.extractChapters("https://hayalistic.site/manga/../evil/"), /Invalid Hayalistic series/);
  await assert.rejects(() => module.extractImages("https://hayalistic.site/manga/calinan-kocam/"), /Invalid Hayalistic chapter/);

  mode = "offhost";
  await assert.rejects(() => module.extractImages(chapters[1].id), /no readable pages/i);
  mode = "no-images";
  await assert.rejects(() => module.extractImages(chapters[2].id), /no readable pages/i);
  mode = "challenge";
  await assert.rejects(() => module.searchResults("challenge-query", 1), /bot-check/i);
  mode = "empty";
  await assert.rejects(() => module.extractDetails("https://hayalistic.site/manga/fixture-empty/"), /empty response/i);
});

test("Mgeko parses browse API search, gated listings, series chapters, and page images, and refuses adult-tagged titles", async () => {
  const dir = "modules/mgeko/fixtures";
  const fx = {
    search: await text(`${dir}/search.json`),
    searchHTML: await text(`${dir}/search.html`),
    searchPage2: await text(`${dir}/search-page-2.html`),
    searchEmpty: await text(`${dir}/search-empty.html`),
    ink: await text(`${dir}/ink.json`),
    probeOk: await text(`${dir}/probe-ok.json`),
    probeLeak: await text(`${dir}/probe-leak.json`),
    details: await text(`${dir}/details.html`),
    adult: await text(`${dir}/details-adult.html`),
    noGenres: await text(`${dir}/details-no-genres.html`),
    chapters: await text(`${dir}/chapters.html`),
    chapter: await text(`${dir}/chapter.html`),
    expected: await json(`${dir}/expected.json`),
  };
  const manifest = await json("modules/mgeko/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["www.mgeko.cc", "imgsrv5.com"]);
  let mode = "ok";
  const calls = [];
  const module = await loadModule("modules/mgeko/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(new URL(url).hostname, "www.mgeko.cc");
      assert.equal(method, "GET");
      calls.push(url);
      if (mode === "challenge") return response("<html><head><title>Just a moment...</title></head></html>", 403);
      if (mode === "empty") return response("  ");
      if (url.includes("/browse-comics/data/")) {
        if (!/include_genres=/.test(url)) assert.match(url, /exclude_genres=Mature%2CHarem%2CSuggestive/);
        if (/include_genres=Mature(?:&|$)/.test(url)) return response(mode === "leak" ? fx.probeLeak : fx.probeOk);
        if (url.includes("page=9")) return response(fx.search.replace('"page": 1', '"page": 3'));
        return response(fx.search);
      }
      if (url.includes("/browse-comics/ink/?")) return response(fx.ink);
      if (url.includes("/search/?")) {
        if (url.includes("search=nothing")) return response(fx.searchEmpty);
        if (url.includes("results=2") || url.includes("results=9")) return response(fx.searchPage2);
        return response(fx.searchHTML);
      }
      if (url.endsWith("/all-chapters/")) {
        return response(fx.chapters);
      }
      if (url.includes("/reader/")) return response(mode === "no-images" ? "<html><a href=\"/manga/fixture-alpha/\" class=\"navChapter\"></a></html>" : fx.chapter);
      if (url.includes("/manga/fixture-adult/")) return response(fx.adult);
      if (url.includes("/manga/fixture-nogenre/")) return response(fx.noGenres);
      if (url.includes("/manga/fixture-alpha/")) return response(fx.details);
      throw new Error(`Unexpected URL: ${url}`);
    },
    setTimeout: (fn) => fn(),
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const alpha = "https://www.mgeko.cc/manga/fixture-alpha/";

  // Text search uses the /search/ page: the blocked-tag title, the
  // ecchi-titled row and the duplicate are dropped; hasMore follows the pager.
  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(plain(search), fx.expected.textSearch);
  assert.equal(search.items.some((item) => /ecchi|adult/i.test(item.title + item.id)), false);
  assert.deepEqual(plain((await module.searchResults("fixture", 2)).items.map((item) => item.title)), ["Fixture Gamma"]);
  assert.equal((await module.searchResults("fixture", 2)).hasMore, false);
  // A page past the end (site repeats the last page) is "no more".
  assert.deepEqual(plain(await module.searchResults("fixture", 9)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("nothing", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("", 1)), { items: [], hasMore: false });
  // Feeds come from the browse API; hasMore follows num_pages.
  assert.deepEqual(plain(await module.searchResults("__feed:popular", 1)), fx.expected.search);
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest", "new"]);
  assert.deepEqual(plain((await module.discoveryFeed("latest", 1)).items), fx.expected.search.items);
  assert.equal(calls.filter((call) => /include_genres=Mature(?:&|$)/.test(call)).length, 1, "gate probe is cached");
  // Rows the library JSON does not cover are checked on their title page.
  const uncovered = await loadModule("modules/mgeko/index.js", {
    fetchv2: async (url) => {
      if (url.includes("/browse-comics/data/")) return response(fx.probeOk);
      if (url.includes("/browse-comics/ink/?")) return response(JSON.stringify({ results: [], pages: 1 }));
      if (url.includes("/search/?")) return response(fx.searchHTML);
      if (url.includes("/manga/fixture-alpha/")) return response(fx.details);
      return response(fx.adult);
    },
    setTimeout: (fn) => fn(),
  });
  assert.deepEqual(plain((await uncovered.searchResults("fixture", 1)).items.map((item) => item.title)), ["Fixture Alpha"]);

  assert.deepEqual(plain(await module.extractDetails(alpha)), fx.expected.details);
  const chapters = await module.extractChapters(alpha);
  assert.deepEqual(plain(chapters), fx.expected.chapters);
  assert.ok(chapters.some((chapter) => /old-title-name/.test(chapter.id)), "chapters from the title's former slug are kept");
  assert.deepEqual(plain(await module.extractImages(chapters[0].id)), fx.expected.images);
  assert.equal((await module.extractImages(chapters[0].id)).some((page) => /credits/.test(page.url)), false);

  await assert.rejects(() => module.extractDetails("https://www.mgeko.cc/browse-comics/"), /Invalid Mgeko series/);
  await assert.rejects(() => module.extractImages("https://www.mgeko.cc/manga/fixture-alpha/"), /Invalid Mgeko chapter/);

  // Content gate: tagged titles are refused in details, chapters and images.
  await assert.rejects(() => module.extractDetails("https://www.mgeko.cc/manga/fixture-adult/"), /tagged "SUGGESTIVE"/);
  await assert.rejects(() => module.extractChapters("https://www.mgeko.cc/manga/fixture-adult/"), /tagged "SUGGESTIVE"/);
  await assert.rejects(() => module.extractDetails("https://www.mgeko.cc/manga/fixture-nogenre/"), /did not list genres/);
  const adultModule = await loadModule("modules/mgeko/index.js", {
    fetchv2: async (url) => (url.includes("/reader/") ? response(fx.chapter.replace(/fixture-alpha/g, "fixture-adult")) : response(fx.adult)),
    setTimeout: (fn) => fn(),
  });
  await assert.rejects(() => adultModule.extractImages("https://www.mgeko.cc/reader/en/fixture-adult-chapter-1-eng-li/"), /tagged "SUGGESTIVE"/);

  // Fail closed when the site stops honouring the exclude list.
  mode = "leak";
  const leaky = await loadModule("modules/mgeko/index.js", {
    fetchv2: async (url) => response(/include_genres=Mature(?:&|$)/.test(url) ? fx.probeLeak : fx.search),
    setTimeout: (fn) => fn(),
  });
  await assert.rejects(() => leaky.searchResults("fixture", 1), /content filter did not apply/);

  // Incomplete chapter list is refused instead of returned partially.
  const partial = await loadModule("modules/mgeko/index.js", {
    fetchv2: async (url) => {
      if (url.endsWith("/all-chapters/")) {
        return response(fx.chapters.replace(/<li data-chapterno[^>]*>\s*<a href="\/reader\/en\/fixture-alpha-chapter-3-eng-li\/"[\s\S]*?<\/li>/, ""));
      }
      return response(fx.details);
    },
    setTimeout: (fn) => fn(),
  });
  await assert.rejects(() => partial.extractChapters(alpha), /incomplete/);
  mode = "no-images";
  await assert.rejects(() => module.extractImages("https://www.mgeko.cc/reader/en/fixture-alpha-chapter-9-eng-li/"), /no readable pages/);
  mode = "challenge";
  await assert.rejects(() => module.extractDetails("https://www.mgeko.cc/manga/fixture-challenge/"), /bot-check/);
  mode = "empty";
  await assert.rejects(() => module.extractDetails("https://www.mgeko.cc/manga/fixture-empty/"), /empty response/);
});

test("MangaMikan parses search, filtered listings, series-owned chapters, and page images, and refuses adult-tagged titles", async () => {
  const dir = "modules/mangamikan/fixtures";
  const fixtures = {
    search: await text(`${dir}/search.html`),
    searchEmpty: await text(`${dir}/search-empty.html`),
    listing: await text(`${dir}/listing.html`),
    blocked: await text(`${dir}/blocked.html`),
    details: await text(`${dir}/details.html`),
    chapter: await text(`${dir}/chapter.html`),
    expected: await json(`${dir}/expected.json`),
  };
  const manifest = await json("modules/mangamikan/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["mangamikan.com"]);
  assert.equal(manifest.releaseTrack, "beta");
  let mode = "ok";
  const calls = [];
  const make = () => loadModule("modules/mangamikan/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(typeof url, "string");
      assert.equal(new URL(url).hostname, "mangamikan.com");
      assert.equal(method, "GET");
      assert.equal(options.responseClass, "html");
      calls.push(url);
      if (mode === "challenge") {
        return response("<html><head><title>Just a moment...</title></head><body>cf-browser-verification</body></html>", 403);
      }
      if (mode === "empty") return response("   ");
      if (/[?&]genre=(?:ecchi|harem)/.test(url)) {
        if (mode === "gate-empty") return response(fixtures.listing.replace(/<article[\s\S]*<\/article>/, ""));
        if (mode === "gate-unfiltered") return response(fixtures.listing);
        return response(fixtures.blocked);
      }
      if (/[?&]genre=/.test(url)) return response(fixtures.searchEmpty);
      if (url.includes("/search?q=nothing")) return response(fixtures.searchEmpty);
      if (url.includes("/search?q=bigset")) return response(fixtures.search.replace("3 found", "60 found"));
      if (url.includes("/search?q=")) return response(fixtures.search);
      if (url === "https://mangamikan.com/latest" || url.startsWith("https://mangamikan.com/manga?sort=popular")) return response(fixtures.listing);
      if (url === "https://mangamikan.com/title/fixture-alpha") {
        if (mode === "adult-title") return response(fixtures.details.replace(">Drama</a>", ">Mature</a>"));
        if (mode === "no-genres") return response(fixtures.details.replace(/<nav class="chips[\s\S]*?<\/nav>/, ""));
        if (mode === "partial") return response(fixtures.details.replace("3 available", "5 available"));
        return response(fixtures.details);
      }
      if (url === "https://mangamikan.com/title/fixture-ecchi") return response(fixtures.details.replace("fixture-alpha", "fixture-ecchi"));
      if (url === "https://mangamikan.com/read/103") {
        if (mode === "no-images") return response(fixtures.chapter.replace(/<figure[\s\S]*<\/figure>/, ""));
        if (mode === "short") return response(fixtures.chapter.replace('data-page-count="3"', 'data-page-count="9"'));
        return response(fixtures.chapter);
      }
      if (url === "https://mangamikan.com/read/104") return response(fixtures.chapter.replace('data-manga-slug="fixture-alpha"', 'data-manga-slug="fixture-ecchi"'));
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const module = await make();
  const plain = (value) => JSON.parse(JSON.stringify(value));

  // Search and listings drop the ecchi-tagged title (looked up through the
  // site's own genre filter); hasMore comes from the pager / "N found" total.
  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(plain(search), fixtures.expected.search);
  assert.equal(search.items.some((item) => /ecchi/.test(item.id)), false);
  assert.equal((await module.searchResults("bigset", 1)).hasMore, true);
  assert.deepEqual(plain(await module.searchResults("nothing", 1)), { items: [], hasMore: false });
  const popular = await module.discoveryFeed("popular", 2);
  assert.deepEqual(plain(popular), fixtures.expected.listing);
  assert.ok(calls.some((url) => url === "https://mangamikan.com/manga?sort=popular&page=2"));
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);

  const details = await module.extractDetails("https://mangamikan.com/title/fixture-alpha");
  assert.deepEqual(plain(details), fixtures.expected.details);
  await assert.rejects(() => module.extractDetails("https://mangamikan.com/title/fixture-ecchi"), /adult\/mature/);

  const chapters = await module.extractChapters("https://mangamikan.com/title/fixture-alpha");
  assert.deepEqual(plain(chapters), fixtures.expected.chapters);
  assert.equal(chapters.some((chapter) => /999/.test(chapter.id)), false);
  await assert.rejects(() => module.extractChapters("https://mangamikan.com/title/fixture-ecchi"), /adult\/mature/);

  const images = await module.extractImages("https://mangamikan.com/read/103");
  assert.deepEqual(plain(images.map((page) => page.url)), fixtures.expected.images);
  assert.equal(images[0].headers.Referer, "https://mangamikan.com/");
  await assert.rejects(() => module.extractImages("https://mangamikan.com/read/104"), /adult\/mature/);

  mode = "adult-title";
  await assert.rejects(async () => (await make()).extractDetails("https://mangamikan.com/title/fixture-alpha"), /tagged "Mature"/);
  mode = "no-genres";
  await assert.rejects(async () => (await make()).extractChapters("https://mangamikan.com/title/fixture-alpha"), /did not list genres/);
  mode = "partial";
  await assert.rejects(async () => (await make()).extractChapters("https://mangamikan.com/title/fixture-alpha"), /incomplete \(3\/5\)/);
  mode = "short";
  await assert.rejects(async () => (await make()).extractImages("https://mangamikan.com/read/103"), /incomplete \(3\/9\)/);
  mode = "no-images";
  await assert.rejects(async () => (await make()).extractImages("https://mangamikan.com/read/103"), /no readable pages/i);
  mode = "challenge";
  await assert.rejects(async () => (await make()).searchResults("challenge-query", 1), /bot-check/i);
  mode = "empty";
  await assert.rejects(async () => (await make()).extractDetails("https://mangamikan.com/title/fixture-alpha"), /empty response/i);
  await assert.rejects(async () => (await make()).extractDetails("https://example.com/title/x"), /Invalid MangaMikan series/);

  // Fail closed: an empty or ignored genre filter refuses listings.
  for (const gate of ["gate-empty", "gate-unfiltered"]) {
    mode = gate;
    const gated = await loadModule("modules/mangamikan/index.js", {
      fetchv2: async (url) => {
        if (/[?&]genre=ecchi/.test(url)) {
          return gate === "gate-empty"
            ? response(fixtures.listing.replace(/<article[\s\S]*<\/article>/, ""))
            : response(fixtures.listing);
        }
        if (/[?&]genre=/.test(url)) return response(fixtures.searchEmpty);
        return response(fixtures.listing);
      },
    });
    await assert.rejects(() => gated.searchResults("__feed:latest", 1), /content filter/i);
  }
});

test("MangaTown parses search, listings, chapters, and page images, hides licensed and adult-tagged titles", async () => {
  const dir = "modules/mangatown/fixtures";
  const fixtures = {
    search: await text(`${dir}/search.html`),
    details: await text(`${dir}/details.html`),
    adult: await text(`${dir}/adult.html`),
    licensed: await text(`${dir}/licensed.html`),
    chapter1: await text(`${dir}/chapter.html`),
    chapter2: await text(`${dir}/chapter-2.html`),
    strip: await text(`${dir}/chapter-strip.html`),
  };
  const manifest = await json("modules/mangatown/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["www.mangatown.com", "fmcdn.mangahere.com", "zjcdn.mangahere.org"]);
  assert.equal(manifest.releaseTrack, "beta");
  let mode = "ok";
  const calls = [];
  const module = await loadModule("modules/mangatown/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(typeof url, "string");
      assert.equal(new URL(url).protocol, "https:");
      assert.equal(new URL(url).hostname, "www.mangatown.com");
      assert.equal(method, "GET");
      assert.equal(options.responseClass, "html");
      calls.push(url);
      if (mode === "challenge") {
        return response("<html><head><title>Just a moment...</title></head><body>cf-browser-verification</body></html>", 403);
      }
      if (mode === "empty") return response("   ");
      if (mode === "all-fail") return response("", 500);
      if (/\/search\?/.test(url) || /\/(?:hot|latest)\/(?:\d+\.htm)?$/.test(url)) {
        if (/name=nothing/.test(url)) return response('<html><body><div class="search_result"><dl><div>No Manga Series</div></dl></div></body></html>');
        if (/\/(?:hot|latest)\/2\.htm$/.test(url)) return response("", 404);
        return response(fixtures.search);
      }
      if (/\/manga\/fixture_alpha\/v01\/c001\/$/.test(url)) return response(fixtures.strip);
      if (/\/manga\/fixture_alpha\/(?:v01\/)?c\d+(?:\.\d+)?\/2\.html$/.test(url)) return response(fixtures.chapter2);
      if (/\/manga\/fixture_alpha\/c00[3]\/$|\/manga\/fixture_alpha\/c002\.5\/$/.test(url)) {
        if (mode === "no-images") return response(fixtures.chapter1.replace(/<img[^>]*id="image"[^>]*>/, ""));
        return response(fixtures.chapter1);
      }
      if (/\/manga\/fixture_alpha\/$/.test(url)) return response(fixtures.details);
      if (/\/manga\/fixture_beta\/$/.test(url)) return response(fixtures.details.replace(/Fixture Alpha/g, "Fixture Beta"));
      if (/\/manga\/fixture_smut_card\/$/.test(url)) return response(fixtures.adult);
      if (/\/manga\/fixture_hidden_adult\/$/.test(url)) {
        // The card showed two harmless genres; the title page has the full list.
        return response(fixtures.details.replace(/Fixture Alpha/g, "Fixture Hidden Adult").replace(">Fantasy</a>", ">Mature</a>"));
      }
      if (/\/manga\/fixture_licensed\/$/.test(url)) return response(fixtures.licensed);
      if (/\/manga\/fixture_yaoi\/$/.test(url)) return response(fixtures.details.replace(">Shounen</a>", ">Yaoi</a>"));
      if (/\/manga\/fixture_nogenre\/$/.test(url)) return response(fixtures.details.replace(/<li><b>Genre\(s\):<\/b>.*?<\/li>/, ""));
      return response("Not found", 404);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));

  // Search keeps Alpha and Beta. The Smut-card (visible genre), the hidden
  // Mature (only on its title page) and the licensed title are all dropped.
  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(plain(search.items.map((item) => item.id)), [
    "https://www.mangatown.com/manga/fixture_alpha/",
    "https://www.mangatown.com/manga/fixture_beta/",
  ]);
  assert.deepEqual(plain(search.items[0]), {
    id: "https://www.mangatown.com/manga/fixture_alpha/",
    href: "https://www.mangatown.com/manga/fixture_alpha/",
    title: "Fixture Alpha",
    image: "https://fmcdn.mangahere.com/store/manga/90001/ocover.jpg?token=abc&ttl=1&v=0",
  });
  assert.equal(search.hasMore, true);
  assert.match(calls.find((url) => url.includes("/search?")), /genres%5BSmut%5D=2/);
  assert.equal(calls.some((url) => url.includes("fixture_smut_card")), false, "card-visible adult genre is dropped before any fetch");
  assert.ok(calls.some((url) => url.includes("fixture_hidden_adult")), "titles with hidden genres are verified on their own page");
  assert.deepEqual(plain(await module.searchResults("nothing", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("   ", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("__feed:popular", 2)), { items: [], hasMore: false });
  const page2 = await module.searchResults("fixture", 2);
  assert.match(calls.find((url) => url.includes("page=2&name=fixture")), /page=2&name=fixture/);
  assert.equal(page2.hasMore, false);

  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);
  assert.equal(home.sections[0].items.length, 2);
  assert.ok(calls.some((url) => url === "https://www.mangatown.com/hot/"));
  assert.ok(calls.some((url) => url === "https://www.mangatown.com/latest/"));
  assert.equal((await module.discoveryFeed("latest", 1)).items.length, 2);

  const details = await module.extractDetails(search.items[0].id);
  assert.deepEqual(plain(details), {
    id: "https://www.mangatown.com/manga/fixture_alpha/",
    href: "https://www.mangatown.com/manga/fixture_alpha/",
    url: "https://www.mangatown.com/manga/fixture_alpha/",
    title: "Fixture Alpha",
    description: "An invented fixture story about testing parsers & pagination.",
    image: "https://fmcdn.mangahere.com/store/manga/90001/ocover.jpg?token=abc&ttl=1&v=0",
    authors: ["Fixture Writer"],
    author: "Fixture Writer",
    artists: ["Fixture Artist"],
    genres: ["Action", "Fantasy"],
    status: "Ongoing",
    alternativeTitles: ["Alpha Fixture", "Fixture A"],
  });

  // Chapters: only the title's own list (not the sidebar), source order kept,
  // decimal and volume-prefixed ids understood.
  const chapters = await module.extractChapters(search.items[0].id);
  assert.deepEqual(plain(chapters.map((chapter) => [chapter.id, chapter.title, chapter.number, chapter.releaseDate])), [
    ["https://www.mangatown.com/manga/fixture_alpha/c003/", "Fixture Alpha 3", 3, "2026-05-01"],
    ["https://www.mangatown.com/manga/fixture_alpha/c002.5/", "Fixture Alpha 2.5 - The Half Chapter", 2.5, "2026-04-02"],
    ["https://www.mangatown.com/manga/fixture_alpha/v01/c001/", "Fixture Alpha 1 - The Beginning", 1, null],
  ]);
  assert.equal(chapters.some((chapter) => /fixture_other/.test(chapter.id)), false);

  // Images: one request per page, in order, with the hot-link Referer.
  const pages = await module.extractImages(chapters[0].id);
  assert.deepEqual(plain(pages), [
    "https://zjcdn.mangahere.org/store/manga/90001/003.0/compressed/f001.jpg",
    "https://zjcdn.mangahere.org/store/manga/90001/003.0/compressed/f002.jpg",
  ].map((url) => ({ url, headers: { Accept: "image/avif,image/webp,image/*,*/*", Referer: "https://www.mangatown.com/" } })));
  assert.ok(calls.includes("https://www.mangatown.com/manga/fixture_alpha/c003/2.html"));
  assert.deepEqual(plain(await module.extractImages("https://www.mangatown.com/manga/fixture_alpha/c003/2.html")), plain(pages));

  await assert.rejects(() => module.extractChapters("https://www.mangatown.com/manga/../evil/"), /Invalid MangaTown series/);
  await assert.rejects(() => module.extractImages("https://www.mangatown.com/manga/fixture_alpha/"), /Invalid MangaTown chapter/);
  await assert.rejects(() => module.extractDetails("https://evil.example/manga/fixture_alpha/"), /Invalid MangaTown series/);

  // Content gate and licensed titles are refused in details, chapters, images.
  await assert.rejects(() => module.extractDetails("https://www.mangatown.com/manga/fixture_smut_card/"), /tagged "Smut"/);
  await assert.rejects(() => module.extractChapters("https://www.mangatown.com/manga/fixture_smut_card/"), /tagged "Smut"/);
  await assert.rejects(() => module.extractImages("https://www.mangatown.com/manga/fixture_smut_card/c003/"), /tagged "Smut"/);
  await assert.rejects(() => module.extractDetails("https://www.mangatown.com/manga/fixture_yaoi/"), /tagged "Yaoi"/);
  await assert.rejects(() => module.extractDetails("https://www.mangatown.com/manga/fixture_nogenre/"), /no genre information/);
  await assert.rejects(() => module.extractDetails("https://www.mangatown.com/manga/fixture_licensed/"), /licensed/);
  await assert.rejects(() => module.extractChapters("https://www.mangatown.com/manga/fixture_licensed/"), /licensed/);
  await assert.rejects(() => module.extractImages("https://www.mangatown.com/manga/fixture_licensed/c001/"), /licensed/);

  // Long-strip (webtoon) chapters list every image on the one page.
  const strip = await module.extractImages(chapters[2].id);
  assert.deepEqual(plain(strip.map((page) => page.url)), [1, 2, 3].map((n) => `https://zjcdn.mangahere.org/store/manga/90001/001.0/compressed/u00${n}.jpg`));
  assert.equal(strip[0].headers.Referer, "https://www.mangatown.com/");

  mode = "no-images";
  await assert.rejects(() => module.extractImages("https://www.mangatown.com/manga/fixture_alpha/c002.5/"), /no readable pages/i);
  mode = "challenge";
  await assert.rejects(() => module.searchResults("challenge-query", 1), /bot-check/i);
  mode = "empty";
  await assert.rejects(() => module.extractDetails("https://www.mangatown.com/manga/fixture_gamma/"), /empty response/i);
  // Fail closed: if titles cannot be verified at all the error is surfaced
  // rather than an unfiltered (or silently empty) list.
  mode = "ok";
  const failing = await loadModule("modules/mangatown/index.js", {
    fetchv2: async (url) => (/\/search\?/.test(url) ? response(fixtures.search.replace(/Smut/g, "Drama")) : response("", 500)),
  });
  await assert.rejects(() => failing.searchResults("fixture", 1), /HTTP 500/);
});

test("MangaCherri parses search, gated listings, series-owned chapters, and page images, and refuses adult-tagged titles", async () => {
  const dir = "modules/mangacherri/fixtures";
  const fixtures = {
    search: await text(`${dir}/search.html`),
    searchEmpty: await text(`${dir}/search-empty.html`),
    listing: await text(`${dir}/listing.html`),
    details: await text(`${dir}/details.html`),
    chapter: await text(`${dir}/chapter.html`),
    expected: await json(`${dir}/expected.json`),
  };
  const manifest = await json("modules/mangacherri/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["mangacherri.com"]);
  assert.equal(manifest.releaseTrack, "beta");
  let mode = "ok";
  const calls = [];
  const make = () => loadModule("modules/mangacherri/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(typeof url, "string");
      assert.equal(new URL(url).hostname, "mangacherri.com");
      assert.equal(method, "GET");
      assert.equal(options.responseClass, "html");
      calls.push(url);
      if (mode === "challenge") {
        return response("<html><head><title>Just a moment...</title></head><body>cf-browser-verification</body></html>", 403);
      }
      if (mode === "empty") return response("   ");
      if (url.includes("/search?q=nothing")) return response(fixtures.searchEmpty);
      if (url.includes("/search?q=bigset")) return response(fixtures.search.replace("<strong>4</strong>", "<strong>60</strong>"));
      if (url.includes("/search?q=nochips")) return response(fixtures.search.replace(/<div class="cherri-detail__chips">[\s\S]*?<\/div>/, ""));
      if (url.includes("/search?q=")) return response(fixtures.search);
      if (url.startsWith("https://mangacherri.com/latest?sort=updated") || url.startsWith("https://mangacherri.com/manga?sort=popular")) return response(fixtures.listing);
      if (url === "https://mangacherri.com/title/fixture-alpha") {
        if (mode === "adult-title") return response(fixtures.details.replace(">Drama</a>", ">Ecchi</a>"));
        if (mode === "harem-title") return response(fixtures.details.replace(">Drama</a>", ">Harem</a>"));
        if (mode === "text-title") return response(fixtures.details.replace("A deterministic parser fixture", "An erotic parser fixture"));
        if (mode === "no-genres") return response(fixtures.details.replace(/<nav class="cherri-detail__chips">[\s\S]*?<\/nav>/, ""));
        if (mode === "partial") return response(fixtures.details.replace("<strong>3</strong>", "<strong>5</strong>"));
        return response(fixtures.details);
      }
      if (url === "https://mangacherri.com/title/fixture-harem") return response(fixtures.details.replace(">Drama</a>", ">Harem</a>"));
      if (url === "https://mangacherri.com/read/103") {
        if (mode === "no-images") return response(fixtures.chapter.replace(/<figure[\s\S]*<\/figure>/, ""));
        if (mode === "short") return response(fixtures.chapter.replace('data-page-count="3"', 'data-page-count="9"'));
        return response(fixtures.chapter);
      }
      if (url === "https://mangacherri.com/read/104") return response(fixtures.chapter.replace('data-manga-slug="fixture-alpha" data-manga-title', 'data-manga-slug="fixture-harem" data-manga-title'));
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const module = await make();
  const plain = (value) => JSON.parse(JSON.stringify(value));

  // Search and listings drop the harem-tagged card and the card whose
  // description is explicitly sexual; hasMore comes from the pager / total.
  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(plain(search), fixtures.expected.search);
  assert.equal(search.items.some((item) => /harem|text/.test(item.id)), false);
  assert.equal((await module.searchResults("bigset", 1)).hasMore, true);
  assert.deepEqual(plain(await module.searchResults("nothing", 1)), { items: [], hasMore: false });
  await assert.rejects(() => module.searchResults("nochips", 1), /did not list genres/);
  const popular = await module.discoveryFeed("popular", 2);
  assert.deepEqual(plain(popular), fixtures.expected.listing);
  assert.ok(calls.some((url) => url === "https://mangacherri.com/manga?sort=popular&page=2"));
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);

  const details = await module.extractDetails("https://mangacherri.com/title/fixture-alpha");
  assert.deepEqual(plain(details), fixtures.expected.details);
  await assert.rejects(() => module.extractDetails("https://mangacherri.com/title/fixture-harem"), /tagged "Harem"/);

  const chapters = await module.extractChapters("https://mangacherri.com/title/fixture-alpha");
  assert.deepEqual(plain(chapters), fixtures.expected.chapters);
  assert.equal(chapters.some((chapter) => /999/.test(chapter.id)), false);
  await assert.rejects(() => module.extractChapters("https://mangacherri.com/title/fixture-harem"), /adult\/mature/);

  const images = await module.extractImages("https://mangacherri.com/read/103");
  assert.deepEqual(plain(images.map((page) => page.url)), fixtures.expected.images);
  assert.equal(images[0].headers.Referer, "https://mangacherri.com/");
  await assert.rejects(() => module.extractImages("https://mangacherri.com/read/104"), /adult\/mature/);

  mode = "adult-title";
  await assert.rejects(async () => (await make()).extractDetails("https://mangacherri.com/title/fixture-alpha"), /tagged "Ecchi"/);
  mode = "text-title";
  await assert.rejects(async () => (await make()).extractChapters("https://mangacherri.com/title/fixture-alpha"), /described with "erotic"/);
  await assert.rejects(async () => (await make()).extractImages("https://mangacherri.com/read/103"), /described with "erotic"/);
  mode = "no-genres";
  await assert.rejects(async () => (await make()).extractChapters("https://mangacherri.com/title/fixture-alpha"), /did not list genres/);
  await assert.rejects(async () => (await make()).extractImages("https://mangacherri.com/read/103"), /did not list genres/);
  mode = "partial";
  await assert.rejects(async () => (await make()).extractChapters("https://mangacherri.com/title/fixture-alpha"), /incomplete \(3\/5\)/);
  mode = "short";
  await assert.rejects(async () => (await make()).extractImages("https://mangacherri.com/read/103"), /incomplete \(3\/9\)/);
  mode = "no-images";
  await assert.rejects(async () => (await make()).extractImages("https://mangacherri.com/read/103"), /no readable pages/i);
  mode = "challenge";
  await assert.rejects(async () => (await make()).searchResults("challenge-query", 1), /bot-check/i);
  mode = "empty";
  await assert.rejects(async () => (await make()).extractDetails("https://mangacherri.com/title/fixture-alpha"), /empty response/i);
  await assert.rejects(async () => (await make()).extractDetails("https://example.com/title/x"), /Invalid MangaCherri series/);
});

test("MangaBerri parses browse search, filtered listings, series-owned chapters, and page images, and refuses adult-tagged titles", async () => {
  const dir = "modules/mangaberri/fixtures";
  const fixtures = {
    search: await text(`${dir}/search.html`),
    searchEmpty: await text(`${dir}/search-empty.html`),
    listing: await text(`${dir}/listing.html`),
    blocked: await text(`${dir}/blocked.html`),
    details: await text(`${dir}/details.html`),
    chapter: await text(`${dir}/chapter.html`),
    expected: await json(`${dir}/expected.json`),
  };
  const manifest = await json("modules/mangaberri/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["mangaberri.com"]);
  assert.equal(manifest.releaseTrack, "beta");
  let mode = "ok";
  const calls = [];
  const make = () => loadModule("modules/mangaberri/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(typeof url, "string");
      assert.equal(new URL(url).hostname, "mangaberri.com");
      assert.equal(method, "GET");
      assert.equal(options.responseClass, "html");
      calls.push(url);
      if (mode === "challenge") {
        return response("<html><head><title>Just a moment...</title></head><body>cf-browser-verification</body></html>", 403);
      }
      if (mode === "empty") return response("   ");
      if (/[?&]genre=(?:Ecchi|Harem)/.test(url)) {
        if (mode === "gate-empty") return response(fixtures.searchEmpty);
        if (mode === "gate-unfiltered") return response(fixtures.listing);
        return response(fixtures.blocked);
      }
      if (/[?&]genre=/.test(url)) return response(fixtures.searchEmpty);
      if (url.includes("/browse?q=nothing")) return response(fixtures.searchEmpty);
      if (url.includes("/browse?q=bigset")) return response(fixtures.search.replace("</section>", '<a class="button" href="https://mangaberri.com/browse?q=bigset&page=2">Next →</a></section>'));
      if (url.includes("/browse?q=")) return response(fixtures.search);
      if (url === "https://mangaberri.com/browse?sort=latest" || url.startsWith("https://mangaberri.com/browse?sort=popular")) return response(fixtures.listing);
      if (url === "https://mangaberri.com/title/fixture-alpha") {
        if (mode === "adult-title") return response(fixtures.details.replace(">Drama</a>", ">Mature</a>"));
        if (mode === "no-genres") return response(fixtures.details.replace(/<div class="tags">[\s\S]*?<\/div>/, ""));
        if (mode === "partial") return response(fixtures.details.replace("Chapters <span>3</span>", "Chapters <span>5</span>"));
        return response(fixtures.details);
      }
      if (url === "https://mangaberri.com/title/fixture-ecchi") return response(fixtures.details.replace(/fixture-alpha/g, "fixture-ecchi"));
      if (url === "https://mangaberri.com/read/fixture-alpha/103") {
        if (mode === "no-images") return response(fixtures.chapter.replace(/<figure>[\s\S]*<\/figure>/, ""));
        if (mode === "short") return response(fixtures.chapter.replace("3 pages", "9 pages"));
        if (mode === "foreign-owner") return response(fixtures.chapter.replace('href="https://mangaberri.com/title/fixture-alpha">', 'href="https://mangaberri.com/title/fixture-gamma">'));
        return response(fixtures.chapter);
      }
      if (url === "https://mangaberri.com/read/fixture-ecchi/104") return response(fixtures.chapter.replace(/fixture-alpha/g, "fixture-ecchi"));
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const module = await make();
  const plain = (value) => JSON.parse(JSON.stringify(value));

  // Search and listings drop the ecchi-tagged title (looked up through the
  // site's own genre filter); hasMore comes from the pager's Next link.
  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(plain(search), fixtures.expected.search);
  assert.equal(search.items.some((item) => /ecchi/.test(item.id)), false);
  assert.equal((await module.searchResults("bigset", 1)).hasMore, true);
  assert.deepEqual(plain(await module.searchResults("nothing", 1)), { items: [], hasMore: false });
  const before = calls.length;
  assert.deepEqual(plain(await module.searchResults("ab", 1)), { items: [], hasMore: false });
  assert.equal(calls.length, before, "queries under 3 characters never reach the site");
  const popular = await module.discoveryFeed("popular", 2);
  assert.deepEqual(plain(popular), fixtures.expected.listing);
  assert.ok(calls.some((url) => url === "https://mangaberri.com/browse?sort=popular&page=2"));
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);

  const details = await module.extractDetails("https://mangaberri.com/title/fixture-alpha");
  assert.deepEqual(plain(details), fixtures.expected.details);
  await assert.rejects(() => module.extractDetails("https://mangaberri.com/title/fixture-ecchi"), /adult\/mature/);

  // Chapters and volumes of the selected series only: no RAW panel entry and
  // no related-widget chapter from another series.
  const chapters = await module.extractChapters("https://mangaberri.com/title/fixture-alpha");
  assert.deepEqual(plain(chapters), fixtures.expected.chapters);
  assert.equal(chapters.some((chapter) => /999|\/120$/.test(chapter.id)), false);
  await assert.rejects(() => module.extractChapters("https://mangaberri.com/title/fixture-ecchi"), /adult\/mature/);

  const images = await module.extractImages("https://mangaberri.com/read/fixture-alpha/103");
  assert.deepEqual(plain(images.map((page) => page.url)), fixtures.expected.images);
  assert.equal(images[0].headers.Referer, "https://mangaberri.com/");
  await assert.rejects(() => module.extractImages("https://mangaberri.com/read/fixture-ecchi/104"), /adult\/mature/);

  mode = "adult-title";
  await assert.rejects(async () => (await make()).extractDetails("https://mangaberri.com/title/fixture-alpha"), /tagged "Mature"/);
  mode = "no-genres";
  await assert.rejects(async () => (await make()).extractChapters("https://mangaberri.com/title/fixture-alpha"), /did not list genres/);
  mode = "partial";
  await assert.rejects(async () => (await make()).extractChapters("https://mangaberri.com/title/fixture-alpha"), /incomplete \(4\/6\)/);
  mode = "short";
  await assert.rejects(async () => (await make()).extractImages("https://mangaberri.com/read/fixture-alpha/103"), /incomplete \(3\/9\)/);
  mode = "no-images";
  await assert.rejects(async () => (await make()).extractImages("https://mangaberri.com/read/fixture-alpha/103"), /no readable pages/i);
  mode = "foreign-owner";
  await assert.rejects(async () => (await make()).extractImages("https://mangaberri.com/read/fixture-alpha/103"), /different series/);
  mode = "challenge";
  await assert.rejects(async () => (await make()).searchResults("challenge-query", 1), /bot-check/i);
  mode = "empty";
  await assert.rejects(async () => (await make()).extractDetails("https://mangaberri.com/title/fixture-alpha"), /empty response/i);
  await assert.rejects(async () => (await make()).extractDetails("https://example.com/title/x"), /Invalid MangaBerri series/);
  await assert.rejects(async () => (await make()).extractImages("https://mangaberri.com/read/123"), /Invalid MangaBerri chapter/);

  // Fail closed: an empty or ignored genre filter refuses listings.
  for (const gate of ["gate-empty", "gate-unfiltered"]) {
    mode = gate;
    await assert.rejects(async () => (await make()).searchResults("fixture", 1), /content filter/i);
  }
});

test("ManhuaBuddy parses search, verified listings, series-owned chapters, and page images, and fails closed on adult or untagged titles", async () => {
  const dir = "modules/manhuabuddy/fixtures";
  const fixtures = {
    search: await text(`${dir}/search.html`),
    listing: await text(`${dir}/listing.html`),
    details: await text(`${dir}/details.html`),
    chapter: await text(`${dir}/chapter.html`),
    comma: await text(`${dir}/chapter-comma.html`),
    expected: await json(`${dir}/expected.json`),
  };
  const manifest = await json("modules/manhuabuddy/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["manhuabuddy.com", "*.manhuabuddy.com"]);
  assert.equal(manifest.releaseTrack, "beta");
  let mode = "ok";
  const calls = [];
  const module = await loadModule("modules/manhuabuddy/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(typeof url, "string");
      assert.equal(new URL(url).hostname, "manhuabuddy.com");
      assert.equal(method, "GET");
      assert.equal(options.responseClass, "html");
      calls.push(url);
      if (mode === "challenge") {
        return response("<html><head><title>Just a moment...</title></head><body>cf-browser-verification</body></html>", 403);
      }
      if (mode === "empty") return response("   ");
      if (mode === "no-images") {
        return response(url.includes("/chapter-") ? '<div class="chapter-content"></div>' : fixtures.details);
      }
      if (url.includes("/search?s=")) {
        if (url.includes("s=nothing")) return response('<html><body><div class="list_wrap"><p>No matches found. Try a different search...</p></div></body></html>');
        if (url.includes("s=garbage")) return response("<html><body>unrelated</body></html>");
        return response(fixtures.search);
      }
      if (/\/(?:top-manhua|new-manga)(?:\?page=\d+)?$/.test(url)) return response(fixtures.listing);
      if (url.endsWith("/manhwa/fixture-adult")) return response(fixtures.details.replace(">Adventure</a>", ">Mature</a>"));
      if (url.endsWith("/manhwa/fixture-untagged")) return response(fixtures.details.replace(/<span class="line-text">Genres<\/span>/, ""));
      if (url.endsWith("/manhwa/fixture-sexy")) return response(fixtures.details.replace("<h1>Fixture Alpha</h1>", "<h1>Post-Breakup Sex</h1>"));
      if (url.endsWith("/manhwa/fixture-harem")) return response(fixtures.details.replace(/<div class="desc">Read/, '<div class="desc">A slave-only harem. Read'));
      if (url.endsWith("/manhwa/fixture-offline")) return response("", 500);
      if (url.endsWith("/chapter-1-comma")) return response(fixtures.comma);
      if (url.endsWith("/chapter-1-broken")) return response(fixtures.comma.replace("/ Third Part/chapter-1/0.jpg", "/images/manga/x/0"));
      if (/\/manhwa\/fixture-alpha\/chapter-/.test(url)) return response(fixtures.chapter);
      if (/\/manhwa\/fixture-(?:alpha|beta-its-here|gamma)$/.test(url)) return response(fixtures.details);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));

  // Search cards link to /read-hentai/<slug>; ids are canonical /manhwa/ urls.
  // The adult-tagged and the untagged (unverifiable) cards are dropped.
  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(plain(search), fixtures.expected.search);
  assert.equal(search.items.some((item) => /adult|untagged|sidebar/.test(item.id)), false);
  assert.deepEqual(plain(await module.searchResults("fixture", 2)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("nothing", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("   ", 1)), { items: [], hasMore: false });
  await assert.rejects(() => module.searchResults("garbage", 1), /not recognised/i);

  // Listings are verified card by card; hasMore comes from the pagination.
  assert.deepEqual(plain(await module.searchResults("__feed:popular", 1)), fixtures.expected.listing);
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);
  assert.deepEqual(plain((await module.discoveryFeed("latest", 1)).items), fixtures.expected.listing.items);
  assert.equal((await module.discoveryFeed("latest", 2)).hasMore, false);
  assert.equal(calls.filter((call) => call.endsWith("/manhwa/fixture-alpha")).length, 1, "title verdicts are cached across listings");

  assert.deepEqual(plain(await module.extractDetails(search.items[0].id)), fixtures.expected.details);
  const chapters = await module.extractChapters(search.items[0].id);
  assert.deepEqual(plain(chapters), fixtures.expected.chapters);
  assert.equal(chapters.some((chapter) => chapter.number === 9), false, "other series chapters are ignored");
  assert.equal(new Set(chapters.map((chapter) => chapter.id)).size, chapters.length);
  const pages = await module.extractImages(chapters[0].id);
  assert.deepEqual(plain(pages), fixtures.expected.images);
  assert.equal(pages.every((page) => page.headers.Referer === "https://manhuabuddy.com/"), true);

  // Series folder names containing a comma are split by the site; rejoined here.
  assert.deepEqual(plain((await module.extractImages("https://manhuabuddy.com/manhwa/fixture-alpha/chapter-1-comma")).map((page) => page.url)), [
    "https://cdn.manhuabuddy.com/images/manga/Fixture%20Comma%20(Test),%20Second%20Part,%20Third%20Part/chapter-1/0.jpg",
    "https://cdn.manhuabuddy.com/images/manga/Fixture%20Comma%20(Test),%20Second%20Part,%20Third%20Part/chapter-1/1.jpg",
  ]);
  await assert.rejects(() => module.extractImages("https://manhuabuddy.com/manhwa/fixture-alpha/chapter-1-broken"), /malformed page address/);

  await assert.rejects(() => module.extractChapters("https://manhuabuddy.com/manhwa/../evil"), /Invalid ManhuaBuddy series/);
  await assert.rejects(() => module.extractImages("https://manhuabuddy.com/manhwa/fixture-alpha"), /Invalid ManhuaBuddy chapter/);
  await assert.rejects(() => module.extractImages("https://evil.example/manhwa/fixture-alpha/chapter-3-ch103"), /Invalid ManhuaBuddy chapter/);

  // Content gate: adult-tagged and untagged titles are refused everywhere.
  await assert.rejects(() => module.extractDetails("https://manhuabuddy.com/manhwa/fixture-adult"), /tagged "Mature"/);
  await assert.rejects(() => module.extractChapters("https://manhuabuddy.com/manhwa/fixture-adult"), /tagged "Mature"/);
  await assert.rejects(() => module.extractImages("https://manhuabuddy.com/manhwa/fixture-adult/chapter-3-ch103"), /tagged "Mature"/);
  await assert.rejects(() => module.extractDetails("https://manhuabuddy.com/manhwa/fixture-untagged"), /no genre tags/);
  await assert.rejects(() => module.extractImages("https://manhuabuddy.com/manhwa/fixture-untagged/chapter-3-ch103"), /no genre tags/);
  await assert.rejects(() => module.extractDetails("https://manhuabuddy.com/manhwa/fixture-sexy"), /adult marker "Sex"/);
  await assert.rejects(() => module.extractChapters("https://manhuabuddy.com/manhwa/fixture-sexy"), /adult marker/);
  await assert.rejects(() => module.extractImages("https://manhuabuddy.com/manhwa/fixture-harem/chapter-3-ch103"), /adult marker/);
  // Adult search terms are answered locally and never reach the site.
  const before = calls.length;
  assert.deepEqual(plain(await module.searchResults("hentai", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("sex", 1)), { items: [], hasMore: false });
  assert.equal(calls.length, before);
  // Emitted image URLs are strict RFC 3986 (no space, brackets or bare percent).
  for (const page of await module.extractImages("https://manhuabuddy.com/manhwa/fixture-alpha/chapter-1-comma")) {
    assert.equal(/[\s\[\]"<>]|%(?![0-9A-Fa-f]{2})/.test(page.url), false);
  }

  mode = "no-images";
  await assert.rejects(() => module.extractImages("https://manhuabuddy.com/manhwa/fixture-zero/chapter-1-ch1"), /no readable pages/i);
  mode = "challenge";
  await assert.rejects(() => module.searchResults("challenge-query", 1), /bot-check/i);
  mode = "empty";
  await assert.rejects(() => module.extractDetails("https://manhuabuddy.com/manhwa/fixture-empty"), /empty response/i);
});

test("Poseidon Scans parses search, free-only chapters, page images and fails closed on adult/unknown categories", async () => {
  const fixtures = {
    search: await text("modules/poseidon-scans/fixtures/search.json"),
    latest: await text("modules/poseidon-scans/fixtures/latest.json"),
    details: await text("modules/poseidon-scans/fixtures/details.rsc"),
    pages: await text("modules/poseidon-scans/fixtures/pages.rsc"),
    expected: await json("modules/poseidon-scans/fixtures/expected.json"),
  };
  const urls = [];
  const module = await loadModule("modules/poseidon-scans/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(typeof url, "string");
      assert.match(url, /^[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+$/, "URLs must be strict RFC 3986");
      assert.equal(new URL(url).hostname, "poseidon-scans.net");
      urls.push(url);
      if (url.includes("/api/search")) return response(fixtures.search);
      if (url.includes("/api/manga/lastchapters")) return response(fixtures.latest);
      if (url.includes("/chapter/")) {
        assert.equal(options.maxBytesHint, 16 * 1024 * 1024, "chapter page uses the manifest response ceiling");
        return response(fixtures.pages);
      }
      if (url.endsWith("/serie/fixture-ecchi")) return response(fixtures.details.replace('"slug":"fixture-one"', '"slug":"fixture-ecchi"').replace('"name":"Aventure"', '"name":"Ecchi"'));
      if (url.endsWith("/serie/fixture-explicit")) return response(fixtures.details.replace('"slug":"fixture-one"', '"slug":"fixture-explicit"').replace('"isExplicit":false', '"isExplicit":true'));
      if (url.endsWith("/serie/fixture-mature")) return response(fixtures.details.replace('"slug":"fixture-one"', '"slug":"fixture-mature"').replace("A deterministic source fixture.", "**Contenu mature** fixture."));
      if (url.includes("/serie/")) return response(fixtures.details);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  // Ecchi, Harem and unknown-category titles are hidden from listings.
  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(search)), fixtures.expected.search);
  const latest = await module.searchResults("__feed:latest", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(latest.items.map((item) => item.title))), ["Fixture One"]);

  const details = await module.extractDetails(search.items[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(details)), fixtures.expected.details);

  // Premium (early access) chapter 0.5 is never listed or served.
  const chapters = await module.extractChapters(search.items[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(chapters)), fixtures.expected.chapters);

  const pages = await module.extractImages(chapters[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(pages)), fixtures.expected.images);
  for (const page of pages) {
    const imageURL = new URL(page.url);
    assert.equal(imageURL.pathname, "/_next/image");
    assert.equal(imageURL.searchParams.get("w"), "1200");
    assert.match(imageURL.searchParams.get("url") || "", /^https:\/\/poseidon-scans\.net\/api\/chapters\//);
  }
  await assert.rejects(() => module.extractImages("https://poseidon-scans.net/serie/fixture-one/chapter/0.5"), /Premium/);

  for (const slug of ["fixture-ecchi", "fixture-explicit", "fixture-mature"]) {
    await assert.rejects(() => module.extractDetails(`https://poseidon-scans.net/serie/${slug}`), /excluded/);
    await assert.rejects(() => module.extractChapters(`https://poseidon-scans.net/serie/${slug}`), /excluded/);
    await assert.rejects(() => module.extractImages(`https://poseidon-scans.net/serie/${slug}/chapter/2`), /excluded/);
  }

  const discovery = await module.discoveryHome();
  assert.ok(discovery.sections.length > 0);
  assert.equal(discovery.sections[0].items[0].title, "Fixture One");
  assert.ok(discovery.sections.every((section) => section.items.every((item) => item.title === "Fixture One")));
});

test("Poseidon Scans does not retry a timed-out chapter handler", async () => {
  const detailsFixture = await text("modules/poseidon-scans/fixtures/details.rsc");
  let chapterCalls = 0;
  const module = await loadModule("modules/poseidon-scans/index.js", {
    fetchv2: async (url) => {
      if (/\/chapter\/2$/.test(url)) {
        chapterCalls += 1;
        throw new Error("fixture timeout");
      }
      return response(detailsFixture);
    },
  });
  await assert.rejects(
    module.extractImages("https://poseidon-scans.net/serie/fixture-one/chapter/2"),
    /fixture timeout/,
  );
  assert.equal(chapterCalls, 1, "a chapter timeout must not fan out into nested retries");
});

test("Poseidon Scans refuses a bot-check page instead of returning empty data", async () => {
  const module = await loadModule("modules/poseidon-scans/index.js", {
    fetchv2: async () => response("<html><head><title>Just a moment...</title></head><body>cf-chl</body></html>"),
  });
  await assert.rejects(() => module.searchResults("fixture", 1), /bot-check/);
});

test("xkcd serves the single series from the official JSON API", async () => {
  const fixtures = {
    latest: await text("modules/xkcd/fixtures/info-latest.json"),
    sample: await text("modules/xkcd/fixtures/info-sample.json"),
    archive: await text("modules/xkcd/fixtures/archive.html"),
    expected: await json("modules/xkcd/fixtures/expected.json"),
  };
  const module = await loadModule("modules/xkcd/index.js", {
    fetchv2: async (url, headers, method, body) => {
      assert.equal(typeof url, "string");
      assert.equal(method, "GET");
      assert.equal(body, null);
      assert.equal(headers.Referer, "https://xkcd.com/");
      if (url === "https://xkcd.com/info.0.json") return response(fixtures.latest);
      if (url === "https://xkcd.com/100/info.0.json") return response(fixtures.sample);
      if (url === "https://xkcd.com/archive/") return response(fixtures.archive);
      throw new Error(`Unexpected xkcd URL: ${url}`);
    },
  });

  const search = await module.searchResults("xkcd", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(search)), fixtures.expected.search);

  const popular = await module.searchResults("__feed:popular", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(popular)), fixtures.expected.search);

  const latest = await module.searchResults("__feed:latest", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(latest)), fixtures.expected.search);

  const emptyQuery = await module.searchResults("", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(emptyQuery)), fixtures.expected.search);

  const noMatch = await module.searchResults("zzz-no-match-token", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(noMatch)), fixtures.expected.noMatch);

  const titleSearch = await module.searchResults("gravity", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(titleSearch)), fixtures.expected.titleSearch);

  const details = await module.extractDetails(fixtures.expected.details.id);
  assert.deepEqual(JSON.parse(JSON.stringify(details)), fixtures.expected.details);

  const chapters = await module.extractChapters(fixtures.expected.details.id);
  assert.equal(chapters.length, fixtures.expected.chapters.count);
  assert.deepEqual(JSON.parse(JSON.stringify(chapters[0])), fixtures.expected.chapters.first);
  assert.deepEqual(JSON.parse(JSON.stringify(chapters[chapters.length - 1])), fixtures.expected.chapters.last);

  const pages = await module.extractImages(chapters[chapters.length - 100].id);
  assert.equal(chapters[chapters.length - 100].id, "https://xkcd.com/100/");
  assert.deepEqual(JSON.parse(JSON.stringify(pages)), fixtures.expected.images);

  const home = await module.discoveryHome();
  assert.deepEqual(JSON.parse(JSON.stringify(home)), {
    sections: [{ id: "latest", title: "Latest", items: fixtures.expected.search.items }],
  });
});

const singleSeriesModules = [
  "black-clover",
  "kagurabachi",
  "beginning-after-the-end",
  "solo-leveling",
  "gachiakuta",
  "haikyuu",
  "onepiece-manga-online",
];

test("One Piece preserves decimal chapters, excludes unrelated links, and rejects unavailable pages", async () => {
  const fixtures = {
    home: await text("modules/onepiece-manga-online/fixtures/home.html"),
    chapter: await text("modules/onepiece-manga-online/fixtures/chapter.html"),
    emptyChapter: await text("modules/onepiece-manga-online/fixtures/chapter-empty.html"),
    challenge: await text("modules/onepiece-manga-online/fixtures/challenge.html"),
    expected: await json("modules/onepiece-manga-online/fixtures/expected.json"),
  };
  const module = await loadModule("modules/onepiece-manga-online/index.js", {
    fetchv2: async (url) => {
      assert.equal(typeof url, "string");
      if (/\/manga\//i.test(url)) return response(fixtures.chapter);
      return response(fixtures.home);
    },
  });

  assert.deepEqual(JSON.parse(JSON.stringify(await module.searchResults("one piece", 1))), fixtures.expected.search);
  assert.deepEqual(JSON.parse(JSON.stringify(await module.extractDetails(fixtures.expected.details.id))), fixtures.expected.details);
  const chapters = await module.extractChapters(fixtures.expected.details.id);
  assert.deepEqual(JSON.parse(JSON.stringify(chapters)), fixtures.expected.chapters);
  assert.equal(chapters.some((chapter) => chapter.number === 1054.5), true);
  assert.equal(chapters.some((chapter) => chapter.number === 99), false);
  assert.equal(chapters.filter((chapter) => chapter.number === 1000).length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(await module.extractImages(chapters[2].id))), fixtures.expected.images);
  assert.deepEqual(JSON.parse(JSON.stringify(await module.discoveryHome())), {
    sections: [{ id: "latest", title: "Latest", items: fixtures.expected.search.items }],
  });

  const emptyChapterModule = await loadModule("modules/onepiece-manga-online/index.js", {
    fetchv2: async (url) => response(/\/manga\//i.test(url) ? fixtures.emptyChapter : fixtures.home),
  });
  await assert.rejects(
    () => emptyChapterModule.extractImages(fixtures.expected.chapters[0].id),
    /chapter 1192 is not available yet/i,
  );

  const emptyHomeModule = await loadModule("modules/onepiece-manga-online/index.js", {
    fetchv2: async () => response("<html><body></body></html>"),
  });
  await assert.rejects(
    () => emptyHomeModule.extractChapters(fixtures.expected.details.id),
    /returned no owned chapter links/i,
  );

  const gateTopModule = await loadModule("modules/onepiece-manga-online/index.js", {
    fetchv2: async (url) => {
      if (url.includes("one-piece-chapter-1192/")) return response(fixtures.emptyChapter);
      if (/\/manga\//i.test(url)) return response(fixtures.chapter);
      return response(fixtures.home);
    },
  });
  const trimmedChapters = await gateTopModule.extractChapters(fixtures.expected.details.id);
  assert.equal(trimmedChapters.some((chapter) => chapter.number === 1192), false);
  assert.equal(trimmedChapters[0].number, 1054.5);
  assert.equal(trimmedChapters.length, 3);

  const challengeModule = await loadModule("modules/onepiece-manga-online/index.js", {
    fetchv2: async () => response(fixtures.challenge),
  });
  await assert.rejects(
    () => challengeModule.searchResults("one piece", 1),
    /challenge or access-denied/i,
  );
});

test("Attack on Titan collapses aliases, orders chapters, and de-duplicates lazy reader images", async () => {
  const fixtures = {
    home: await text("modules/attack-on-titan/fixtures/home.html"),
    chapter: await text("modules/attack-on-titan/fixtures/chapter.html"),
    emptyChapter: await text("modules/attack-on-titan/fixtures/chapter-empty.html"),
    challenge: await text("modules/attack-on-titan/fixtures/challenge.html"),
    expected: await json("modules/attack-on-titan/fixtures/expected.json"),
  };
  const calls = [];
  const module = await loadModule("modules/attack-on-titan/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(typeof url, "string");
      assert.equal(method, "GET");
      assert.equal(body, null);
      assert.equal(options.followRedirects, true);
      assert.equal(options.responseClass, "html");
      calls.push(url);
      if (/\/manga\/.*chapter/i.test(url)) return response(fixtures.chapter);
      return response(fixtures.home);
    },
  });

  assert.deepEqual(
    JSON.parse(JSON.stringify(await module.searchResults("attack titan", 1))),
    fixtures.expected.search,
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(await module.searchResults("shingeki no kyojin", 1))),
    fixtures.expected.search,
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(await module.searchResults("__feed:popular", 1))),
    fixtures.expected.search,
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(await module.searchResults("zzz-no-match-token", 1))),
    { items: [], hasMore: false },
  );

  const details = await module.extractDetails(fixtures.expected.details.id);
  assert.deepEqual(JSON.parse(JSON.stringify(details)), fixtures.expected.details);

  const chapters = await module.extractChapters(fixtures.expected.details.id);
  assert.deepEqual(JSON.parse(JSON.stringify(chapters)), fixtures.expected.chapters);
  assert.equal(chapters.length, 5);
  assert.equal(chapters[0].number, 139.5);
  assert.equal(chapters[0].title, "Attack on Titan Chapter 139.5");
  assert.equal(chapters.some((chapter) => chapter.title.includes("Chapter 140")), false);
  assert.equal(new Set(chapters.map((chapter) => chapter.number)).size, chapters.length);

  const pages = await module.extractImages(chapters[2].id);
  assert.deepEqual(JSON.parse(JSON.stringify(pages)), fixtures.expected.images);
  assert.equal(new Set(pages.map((page) => page.url)).size, 4);
  assert.ok(pages.every((page) => /^https:\/\/cdn\.(mangagoa\.xyz|readkakegurui\.com)\//.test(page.url)));
  assert.ok(calls.every((url) => !url.includes("evil.example")));

  const emptyChapterModule = await loadModule("modules/attack-on-titan/index.js", {
    fetchv2: async (url) => response(
      /\/manga\/.*chapter/i.test(url) ? fixtures.emptyChapter : fixtures.home,
    ),
  });
  await assert.rejects(
    () => emptyChapterModule.extractImages(chapters[2].id),
    /chapter 138 is not available yet/i,
  );

  const challengeModule = await loadModule("modules/attack-on-titan/index.js", {
    fetchv2: async () => response(fixtures.challenge),
  });
  await assert.rejects(
    () => challengeModule.searchResults("attack titan", 1),
    /challenge or access-denied/i,
  );
  await assert.rejects(
    () => module.extractImages("https://evil.example/manga/attack-on-titan-chapter-1/"),
    /invalid Attack on Titan chapter identifier/i,
  );
});

test("SNAFU Comics parses catalogue, archive pages, and comic images", async () => {
  const fixtures = {
    allComics: await text("modules/snafu/fixtures/all-comics.html"),
    home: await text("modules/snafu/fixtures/home.html"),
    archive: await text("modules/snafu/fixtures/archive.html"),
    page: await text("modules/snafu/fixtures/page.html"),
    expected: await json("modules/snafu/fixtures/expected.json"),
  };
  const module = await loadModule("modules/snafu/index.js", {
    fetchv2: async (url) => {
      assert.equal(typeof url, "string");
      if (url.endsWith("/all-comics")) return response(fixtures.allComics);
      if (url === "https://www.snafu-comics.com/" || url.endsWith("snafu-comics.com")) {
        return response(fixtures.home);
      }
      if (url.includes("/archive")) return response(fixtures.archive);
      if (url.includes("/powerpuffgirls/")) return response(fixtures.page);
      if (url.endsWith("/powerpuffgirls")) return response(fixtures.archive);
      throw new Error(`Unexpected SNAFU URL: ${url}`);
    },
  });

  const search = await module.searchResults("powerpuff", 1);
  assert.equal(search.items.length, 1);
  assert.equal(search.items[0].title, "Powerpuff Girls D");

  const popular = await module.searchResults("__feed:popular", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(popular)), fixtures.expected.search);

  const details = await module.extractDetails("https://www.snafu-comics.com/powerpuffgirls");
  assert.deepEqual(JSON.parse(JSON.stringify(details)), fixtures.expected.details);

  const chapters = await module.extractChapters("https://www.snafu-comics.com/powerpuffgirls");
  assert.deepEqual(JSON.parse(JSON.stringify(chapters)), fixtures.expected.chapters);

  const pages = await module.extractImages(chapters[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(pages)), fixtures.expected.images);

  const home = await module.discoveryHome();
  assert.ok(home.sections.some((s) => s.id === "popular" && s.items.length >= 1));
  assert.ok(home.sections.some((s) => s.id === "latest" && s.items.length >= 1));
});

test("Comic Growl parses search, series details, paginated chapters, and scrambled viewer pages", async () => {
  const fixtures = {
    home: await text("modules/comicgrowl/fixtures/home.html"),
    search: await text("modules/comicgrowl/fixtures/search.html"),
    series: await text("modules/comicgrowl/fixtures/series.html"),
    seriesPage1: await text("modules/comicgrowl/fixtures/series-page-1.html"),
    episode: await text("modules/comicgrowl/fixtures/episode.html"),
    contents: await text("modules/comicgrowl/fixtures/contents.json"),
    expected: await json("modules/comicgrowl/fixtures/expected.json"),
  };
  const module = await loadModule("modules/comicgrowl/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(typeof url, "string");
      assert.equal(method, "GET");
      assert.equal(body, null);
      const u = String(url);
      if (u === "https://comic-growl.com/" || u === "https://comic-growl.com") return response(fixtures.home);
      if (u.startsWith("https://comic-growl.com/search")) return response(fixtures.search);
      if (u === "https://comic-growl.com/series/02674f27ad178") return response(fixtures.series);
      if (u === "https://comic-growl.com/series/02674f27ad178/1") return response(fixtures.seriesPage1);
      if (u === "https://comic-growl.com/episodes/4c599dfd47b2f") return response(fixtures.episode);
      if (u.includes("/api/book/contentsInfo")) return response(fixtures.contents, 200, "application/json");
      throw new Error(`Unexpected Comic Growl URL: ${u}`);
    },
  });

  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(search)), fixtures.expected.search);

  const details = await module.extractDetails(search.items[1].id);
  assert.deepEqual(JSON.parse(JSON.stringify(details)), fixtures.expected.details);

  const chapters = await module.extractChapters(details.id);
  assert.equal(chapters.length, fixtures.expected.chapters.count);
  assert.deepEqual(JSON.parse(JSON.stringify(chapters[0])), fixtures.expected.chapters.first);
  assert.deepEqual(JSON.parse(JSON.stringify(chapters[chapters.length - 1])), fixtures.expected.chapters.last);

  const pages = await module.extractImages(chapters[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(pages)), fixtures.expected.images);
  assert.equal(pages[0].scrambled, true);
  assert.deepEqual(JSON.parse(JSON.stringify(pages[0].tiles)), fixtures.expected.images[0].tiles);

  const home = await module.discoveryHome();
  assert.ok(home.sections.some((s) => s.id === "popular" && s.items.length >= 1));
  assert.ok(home.sections.some((s) => s.id === "latest" && s.items.length >= 1));
});

test("Comic Fury parses search profiles, external archive chapters, and comic page images", async () => {
  const fixtures = {
    search: await text("modules/comicfury/fixtures/search.html"),
    details: await text("modules/comicfury/fixtures/details.html"),
    archive: await text("modules/comicfury/fixtures/archive.html"),
    page1: await text("modules/comicfury/fixtures/page-1.html"),
    page2: await text("modules/comicfury/fixtures/page-2.html"),
    expected: await json("modules/comicfury/fixtures/expected.json"),
  };
  const module = await loadModule("modules/comicfury/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(typeof url, "string");
      assert.equal(method, "GET");
      assert.equal(body, null);
      const u = String(url);
      if (u.includes("/search.php")) return response(fixtures.search);
      if (u.includes("/comicprofile.php")) return response(fixtures.details);
      if (u.includes("/goto.php")) {
        return {
          status: 302,
          ok: true,
          headers: { location: "https://gleaminghearts.thecomicseries.com" },
          finalUrl: u,
          body: "",
          bodyDropped: false,
          dropReason: null,
          bodyBytes: 0,
          contentType: "text/html",
          error: null,
          text: async () => "",
          json: async () => { throw new Error("not json"); },
        };
      }
      if (u.includes("/archive/")) return response(fixtures.archive);
      if (u.includes("/comics/1/")) return response(fixtures.page1);
      if (u.includes("/comics/2/")) return response(fixtures.page2);
      if (u.match(/\/comics\/([0-9]+)\//)) return response(fixtures.page1);
      throw new Error(`Unexpected Comic Fury URL: ${u}`);
    },
  });

  const search = await module.searchResults("gleaming", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(search)), fixtures.expected.search);

  const details = await module.extractDetails(search.items[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(details)), fixtures.expected.details);

  const chapters = await module.extractChapters(details.id);
  assert.equal(chapters.length, fixtures.expected.chapters.count);
  assert.deepEqual(JSON.parse(JSON.stringify(chapters[0])), fixtures.expected.chapters.first);
  assert.deepEqual(JSON.parse(JSON.stringify(chapters[chapters.length - 1])), fixtures.expected.chapters.last);

  const pages = await module.extractImages(chapters[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(pages)), fixtures.expected.images);

  const home = await module.discoveryHome();
  assert.ok(home.sections.some((s) => s.id === "popular" && s.items.length >= 1));
});

test("Comic Fury parses archive layout variants and the /archive/comics fallback", async () => {
  const fixtures = {
    chapterTable: await text("modules/comicfury/fixtures/archive-chapter-title-table.html"),
    headTable: await text("modules/comicfury/fixtures/archive-chapterhead-table.html"),
    listing: await text("modules/comicfury/fixtures/archive-comics-listing.html"),
    landing: await text("modules/comicfury/fixtures/archive-landing.html"),
    page1: await text("modules/comicfury/fixtures/page-1.html"),
  };
  const calls = [];
  const module = await loadModule("modules/comicfury/index.js", {
    fetchv2: async (url) => {
      const u = String(url);
      calls.push(u);
      if (u.startsWith("https://chaptertitle.thecomicseries.com/")) {
        if (u.endsWith("/archive/comics")) return response(fixtures.listing);
        if (u.endsWith("/archive/")) return response(fixtures.chapterTable);
      }
      if (u.startsWith("https://headtable.thecomicseries.com/")) {
        if (u.endsWith("/archive/")) return response(fixtures.headTable);
        if (u.includes("/comics/pl/")) return response(fixtures.page1);
      }
      if (u.startsWith("https://landing.thecomicseries.com/")) {
        if (u.endsWith("/archive/comics")) return response(fixtures.listing);
        if (u.endsWith("/archive/")) return response(fixtures.landing);
      }
      if (u.startsWith("https://customfury.example/")) {
        if (u.endsWith("/archive/")) return response(fixtures.chapterTable);
      }
      throw new Error(`Unexpected Comic Fury URL: ${u}`);
    },
  });

  // Grouped chapter_title tables (pages link to /comics/<N>/).
  const chapterTitle = await module.extractChapters("https://chaptertitle.thecomicseries.com/");
  assert.equal(chapterTitle.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(chapterTitle.map((c) => c.title))), ["Prologue", "Chapter Three"]);
  assert.deepEqual(JSON.parse(JSON.stringify(chapterTitle.map((c) => c.number))), [1, 2]);

  // Headed archive tables (chapterhead h2 + /comics/pl/<id>/ rows).
  const headTable = await module.extractChapters("https://headtable.thecomicseries.com/");
  assert.equal(headTable.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(headTable.map((c) => c.title))), ["Part 1", "Part 2"]);
  const headImages = await module.extractImages(headTable[0].id);
  assert.ok(headImages.length >= 1, "headed-table pages must resolve to images");
  assert.ok(calls.some((u) => u.includes("/comics/pl/2641725/")), "page URLs come from the pl/ rows");

  // /archive/ landing pages fall back to the /archive/comics listing.
  const fallback = await module.extractChapters("https://landing.thecomicseries.com/");
  assert.equal(fallback.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(fallback.map((c) => c.title))), ["OFFICIAL I HOPE SO ETSY STORE", "Chapter 1 - Soul of a Survivor"]);
  assert.ok(
    calls.some((u) => u === "https://landing.thecomicseries.com/archive/comics"),
    "expected the /archive/comics listing to be fetched as a fallback",
  );

  // Resolved domain roots outside the known host list (custom domains).
  const custom = await module.extractChapters("https://customfury.example/");
  assert.equal(custom.length, 2);
  assert.equal(custom[0].id, "https://customfury.example/archive/#chapter-1");
});

test("Dragon Ball Multiverse single-series module parses accueil chapters and page images", async () => {
  const fixtures = {
    accueil: await text("modules/dbmultiverse/fixtures/accueil.html"),
    page: await text("modules/dbmultiverse/fixtures/page-sample.html"),
    expected: await json("modules/dbmultiverse/fixtures/expected.json"),
  };
  const module = await loadModule("modules/dbmultiverse/index.js", {
    fetchv2: async (url) => {
      assert.equal(typeof url, "string");
      if (url.endsWith("/en/accueil.html")) return response(fixtures.accueil);
      if (/\/en\/page-\d+\.html/.test(url)) return response(fixtures.page);
      throw new Error(`Unexpected DBM URL: ${url}`);
    },
  });

  const noMatch = await module.searchResults("zzz-no-match-token", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(noMatch)), { items: [], hasMore: false });

  for (const query of ["dragon ball", "Multiverse", "dbm", "", "__feed:popular", "__feed:latest"]) {
    const search = await module.searchResults(query, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(search)), fixtures.expected.search);
  }

  const details = await module.extractDetails(fixtures.expected.details.id);
  assert.deepEqual(JSON.parse(JSON.stringify(details)), fixtures.expected.details);

  const chapters = await module.extractChapters(fixtures.expected.details.id);
  assert.equal(chapters.length, fixtures.expected.chapters.count);
  assert.deepEqual(JSON.parse(JSON.stringify(chapters[0])), fixtures.expected.chapters.first);
  assert.deepEqual(JSON.parse(JSON.stringify(chapters[chapters.length - 1])), fixtures.expected.chapters.last);

  const pages = await module.extractImages(chapters[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(pages)), fixtures.expected.images);

  const home = await module.discoveryHome();
  assert.deepEqual(JSON.parse(JSON.stringify(home)), {
    sections: [{ id: "latest", title: "Latest", items: fixtures.expected.search.items }],
  });
});

for (const slug of singleSeriesModules) {
  test(`${slug} single-series module parses home chapters and page images`, async () => {
    const fixtures = {
      home: await text(`modules/${slug}/fixtures/home.html`),
      chapter: await text(`modules/${slug}/fixtures/chapter.html`),
      expected: await json(`modules/${slug}/fixtures/expected.json`),
    };
    const module = await loadModule(`modules/${slug}/index.js`, {
      fetchv2: async (url) => {
        assert.equal(typeof url, "string");
        if (/\/manga\/.*chapter/i.test(url) || /-chapter-\d/i.test(url)) return response(fixtures.chapter);
        return response(fixtures.home);
      },
    });

    const search = await module.searchResults("zzz-no-match-token", 1);
    assert.equal(search.items.length, 0);

    const openSearch = await module.searchResults("__feed:popular", 1);
    assert.deepEqual(JSON.parse(JSON.stringify(openSearch)), fixtures.expected.search);

    const details = await module.extractDetails(fixtures.expected.details.id);
    assert.deepEqual(JSON.parse(JSON.stringify(details)), fixtures.expected.details);

    const chapters = await module.extractChapters(fixtures.expected.details.id);
    assert.deepEqual(JSON.parse(JSON.stringify(chapters)), fixtures.expected.chapters);

    const pages = await module.extractImages(chapters[2].id);
    assert.deepEqual(JSON.parse(JSON.stringify(pages)), fixtures.expected.images);
  });
}

test("The Beginning After The End parses alternate slug shapes and trims unreadable chapters", async () => {
  const fixtures = {
    home: await text("modules/beginning-after-the-end/fixtures/home.html"),
    chapter: await text("modules/beginning-after-the-end/fixtures/chapter.html"),
    empty: await text("modules/beginning-after-the-end/fixtures/chapter-empty.html"),
    expected: await json("modules/beginning-after-the-end/fixtures/expected.json"),
  };
  const module = await loadModule("modules/beginning-after-the-end/index.js", {
    fetchv2: async (url) => {
      assert.equal(typeof url, "string");
      if (/beginning-after-the-end-chapter-1\/$/i.test(url)) return response(fixtures.empty);
      if (/-chapter-\d/i.test(url)) return response(fixtures.chapter);
      return response(fixtures.home);
    },
  });

  const chapters = await module.extractChapters(fixtures.expected.details.id);
  assert.equal(chapters.length, 4);
  assert.equal(chapters.some((chapter) => chapter.number === 1), false, "unreadable chapter 1 is trimmed from the tail");
  assert.equal(chapters[chapters.length - 1].number, 2);
  assert.ok(chapters[0].id.includes("/uncategorized/"), "uncategorized chapter links are accepted");
  assert.ok(chapters.some((chapter) => chapter.number === 2.5), "dash-decimal chapter slugs parse as decimals");
});

test("NovelFire parses search, details, complete chapters, and chapter text", async () => {
  const fixtures = {
    search: await text("modules/novelfire/fixtures/search.html"),
    searchPage2: await text("modules/novelfire/fixtures/search-page-2.html"),
    home: await text("modules/novelfire/fixtures/home.html"),
    details: await text("modules/novelfire/fixtures/details.html"),
    unsafeDetails: await text("modules/novelfire/fixtures/details-unsafe.html"),
    chapters: await text("modules/novelfire/fixtures/chapters.html"),
    chaptersPage2: await text("modules/novelfire/fixtures/chapters-page-2.html"),
    chapter: await text("modules/novelfire/fixtures/chapter.html"),
  };
  const module = await loadModule("modules/novelfire/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(method, "GET");
      assert.equal(body, null);
      assert.equal(headers.Referer, "https://novelfire.net/");
      assert.equal(options.followRedirects, true);
      if (url.includes("/search?keyword=fixture&page=2")) return response(fixtures.searchPage2);
      if (url.includes("/search?keyword=fixture")) return response(fixtures.search);
      if (url.endsWith("/genre-all/sort-popular/status-all/all-novel")) return response(fixtures.home);
      if (url.endsWith("/genre-all/sort-new/status-all/all-novel")) return response(fixtures.home);
      if (url.endsWith("/book/fixture-chronicle/chapters")) return response(fixtures.chapters);
      if (url.endsWith("/book/fixture-chronicle/chapters?page=2")) return response(fixtures.chaptersPage2);
      if (url.endsWith("novelphoenix.com/novel/fixture-chronicle/chapter-1")) return response(fixtures.chapter);
      if (url.endsWith("/book/fixture-unsafe")) return response(fixtures.unsafeDetails);
      if (url.endsWith("/book/fixture-chronicle")) return response(fixtures.details);
      throw new Error(`Unexpected NovelFire URL: ${url}`);
    },
  });

  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(search)), {
    items: [{
      id: "fixture-chronicle",
      href: "https://novelfire.net/book/fixture-chronicle",
      title: "Fixture Chronicle",
      image: "https://novelfire.net/server-1/fixture-chronicle.jpg",
      chapterCount: 12,
    }],
    hasMore: true,
  });

  const nextSearch = await module.searchResults("fixture", 2);
  assert.deepEqual(JSON.parse(JSON.stringify(nextSearch)), {
    items: [{
      id: "fixture-sequel",
      href: "https://novelfire.net/book/fixture-sequel",
      title: "Fixture Sequel",
      image: "https://novelfire.net/server-1/fixture-sequel.jpg",
      chapterCount: 8,
    }],
    hasMore: false,
  });

  const details = await module.extractDetails(search.items[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(details)), {
    id: "fixture-chronicle",
    href: "https://novelfire.net/book/fixture-chronicle",
    title: "Fixture Chronicle",
    author: "Sample Author",
    status: "Ongoing",
    image: "https://novelfire.net/server-1/fixture-chronicle.jpg",
    description: "A synthetic fixture description.",
    genres: ["Fantasy"],
  });
  await assert.rejects(() => module.extractDetails("fixture-unsafe"), /safety filter/i);

  const chapters = await module.extractChapters(details.id);
  assert.equal(chapters.length, 2);
  assert.equal(chapters[0].number, 1);
  assert.equal(chapters[1].number, 2);

  const chapter = await module.extractText(chapters[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(chapter)), {
    title: "Chapter 1",
    content: "Fixture paragraph one.\n\nFixture paragraph two; just a moment passed.",
  });

  const home = await module.discoveryHome();
  assert.equal(home.sections.length, 2);
  assert.equal(home.sections[0].items.length, 1);
});

test("MangaWorld parses archive search, series details, chapter list, and reader page images, and hides adult series", async () => {
  const fixtures = {
    search: await text("modules/mangaworld/fixtures/search.html"),
    details: await text("modules/mangaworld/fixtures/details.html"),
    reader: await text("modules/mangaworld/fixtures/chapter.html"),
    expected: await json("modules/mangaworld/fixtures/expected.json"),
  };
  const requested = [];
  const module = await loadModule("modules/mangaworld/index.js", {
    fetchv2: async (url) => {
      assert.equal(typeof url, "string");
      assert.match(url, /^https:\/\/www\.mangaworld\.me\//);
      requested.push(url);
      if (/\/read\//.test(url)) return response(fixtures.reader);
      if (/\/archive\?/.test(url)) return response(fixtures.search);
      return response(fixtures.details);
    },
  });

  const search = await module.searchResults("cat", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(search)), fixtures.expected.search);
  // The fixture also holds an adult-genre card and a card without genres: both hidden.
  assert.equal(search.items.length, 3);
  assert.ok(!search.items.some((item) => /Re\/member/.test(item.title)));

  const feed = await module.searchResults("__feed:popular", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(feed)), fixtures.expected.feed);
  assert.ok(requested.some((url) => /sort=most_read/.test(url)));

  const seriesURL = "https://www.mangaworld.me/manga/5079/a-cat-s-tale";
  const details = await module.extractDetails(seriesURL);
  assert.deepEqual(JSON.parse(JSON.stringify(details)), fixtures.expected.details);
  assert.equal(details.title, "A Cat's Tale");

  const chapters = await module.extractChapters(seriesURL);
  assert.deepEqual(JSON.parse(JSON.stringify(chapters)), fixtures.expected.chapters);
  assert.equal(chapters.length, 12);

  const readerURL = `${seriesURL}/read/6b1ad7ae295a334611091535`;
  const pages = await module.extractImages(readerURL);
  assert.deepEqual(JSON.parse(JSON.stringify(pages)), fixtures.expected.images);
  assert.equal(pages.length, 2);
  assert.ok(pages.every((p) => /^https:\/\/cdn\.mangaworld\.me\/chapters\//.test(p.url)));
  assert.ok(pages.every((p) => p.headers.Referer === "https://www.mangaworld.me/"));

  const discovery = await module.discoveryHome();
  assert.deepEqual(JSON.parse(JSON.stringify(discovery)), fixtures.expected.discovery);
  assert.ok(discovery.sections.length >= 2, "home rails parsed");

  // Adult series: details, chapters and reader content all refuse (fail-closed).
  const adultDetails = fixtures.details.replace(/genre=seinen">Seinen/, 'genre=hentai">Hentai');
  assert.notEqual(adultDetails, fixtures.details);
  const adultModule = await loadModule("modules/mangaworld/index.js", {
    fetchv2: async (url) => response(/\/read\//.test(url) ? fixtures.reader : adultDetails),
  });
  await assert.rejects(adultModule.extractDetails(seriesURL));
  await assert.rejects(adultModule.extractChapters(seriesURL));
  await assert.rejects(adultModule.extractImages(readerURL));

  // Newly hidden genres (doujinshi, maturo, ecchi, yaoi, yuri) are refused too.
  for (const [slug, label] of [["doujinshi", "Doujinshi"], ["maturo", "Maturo"], ["ecchi", "Ecchi"], ["yaoi", "Yaoi"], ["yuri", "Yuri"]]) {
    const hidden = fixtures.details.replace(/genre=seinen">Seinen/, `genre=${slug}">${label}`);
    const hiddenModule = await loadModule("modules/mangaworld/index.js", {
      fetchv2: async (url) => response(/\/read\//.test(url) ? fixtures.reader : hidden),
    });
    await assert.rejects(hiddenModule.extractDetails(seriesURL), undefined, slug);
    await assert.rejects(hiddenModule.extractChapters(seriesURL), undefined, slug);
    await assert.rejects(hiddenModule.extractImages(readerURL), undefined, slug);
    const hiddenCards = fixtures.search.replace(/genre=drammatico">Drammatico/, `genre=${slug}">${label}`);
    const cardModule = await loadModule("modules/mangaworld/index.js", { fetchv2: async () => response(hiddenCards) });
    assert.equal((await cardModule.searchResults("cat", 1)).items.length, 2, slug);
  }

  // All-digit and id: queries are plain keyword searches and never throw.
  const queried = [];
  const digitModule = await loadModule("modules/mangaworld/index.js", {
    fetchv2: async (url) => { queried.push(url); return response(fixtures.search); },
  });
  for (const q of ["86", "1999", "id:3834"]) {
    const result = await digitModule.searchResults(q, 1);
    assert.equal(result.items.length, 3);
  }
  assert.ok(queried.every((url) => /\/archive\?keyword=(86|1999|3834)$/.test(url)), queried.join(","));
  const emptyModule = await loadModule("modules/mangaworld/index.js", { fetchv2: async () => response("<main></main>") });
  assert.deepEqual(JSON.parse(JSON.stringify(await emptyModule.searchResults("123456789", 1))), { items: [], hasMore: false });

  // A reader URL not listed by its series, or on another host, is refused.
  await assert.rejects(module.extractImages(`${seriesURL}/read/6b1ad7ae295a33461109ffff`));
  await assert.rejects(module.extractImages("https://www.mangaworld.mx/manga/5079/a-cat-s-tale/read/6b1ad7ae295a334611091535"));
});

test("YSK Comics parses JSON search, detail chapters, and CDN page images", async () => {
  const fixtures = {
    search: await text("modules/yskcomics/fixtures/search.json"),
    details: await text("modules/yskcomics/fixtures/details.json"),
    chapters: await text("modules/yskcomics/fixtures/chapters.json"),
    images: await text("modules/yskcomics/fixtures/images.json"),
    expected: await json("modules/yskcomics/fixtures/expected.json"),
  };
  const calls = [];
  const module = await loadModule("modules/yskcomics/index.js", {
    fetchv2: async (url) => {
      calls.push(url);
      assert.equal(typeof url, "string");
      if (url.includes("/search-comics-home")) return response(fixtures.search);
      if (url.includes("/chapters/") && url.includes("/images")) return response(fixtures.images);
      if (url.includes("/comics/") && url.includes("/chapters")) return response(fixtures.chapters);
      if (url.includes("/comics/")) return response(fixtures.details);
      return response(fixtures.details);
    },
  });

  const search = await module.searchResults("moon knight", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(search)), fixtures.expected.search);

  const details = await module.extractDetails("moon-knight-2016");
  assert.deepEqual(JSON.parse(JSON.stringify(details)), fixtures.expected.details);

  const chapters = await module.extractChapters(details.id);
  assert.deepEqual(JSON.parse(JSON.stringify(chapters)), fixtures.expected.chapters);

  const pages = await module.extractImages(chapters[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(pages)), fixtures.expected.images);

  const requestCount = calls.length;
  const shortSearch = await module.searchResults("ab", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(shortSearch)), { items: [], hasMore: false });
  assert.equal(calls.length, requestCount, "short search terms must not hit the network");
});

test("MangaBall is retired and fails closed with a clear message", async () => {
  const module = await loadModule("modules/mangaball/index.js", {
    fetchv2: async () => {
      throw new Error("retired sources must not fetch the network");
    },
  });

  const retired = /retired/i;
  await assert.rejects(() => module.searchResults("fixture", 1), retired);
  await assert.rejects(() => module.extractDetails("https://mangaball.net/title-detail/fixture-ball-aaaaaaaaaaaaaaaaaaaaaaaa/"), retired);
  await assert.rejects(() => module.extractChapters("https://mangaball.net/title-detail/fixture-ball-aaaaaaaaaaaaaaaaaaaaaaaa/"), retired);
  await assert.rejects(() => module.extractImages("https://mangaball.net/chapter-detail/fixture/"), retired);
  await assert.rejects(() => module.discoveryHome(), retired);
  await assert.rejects(() => module.discoveryFeed("popular", 1), retired);
});

test("Comix uses browser-owned pagination and lazy reader evidence", async () => {
  const fixtures = {
    home: await text("modules/comix/fixtures/home.html"),
    search: await json("modules/comix/fixtures/search.json"),
    details: await text("modules/comix/fixtures/details.html"),
    chapters: await json("modules/comix/fixtures/chapters.json"),
    pages: await json("modules/comix/fixtures/pages.json"),
    expected: await json("modules/comix/fixtures/expected.json"),
  };
  const calls = [];
  const progress = [];
  const module = await loadModule("modules/comix/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(method, "GET");
      assert.equal(body, null);
      assert.equal(headers.Referer, "https://comix.to/");
      assert.equal(options.responseClass, "html");
      calls.push({ kind: "fetchv2", url });
      if (url === "https://comix.to/") return response(fixtures.home);
      if (url.includes("/title/fx123-fixture-alpha")) return response(fixtures.details);
      throw new Error(`Unexpected Comix fetch URL: ${url}`);
    },
    pagev2: async (task) => {
      assert.equal(new URL(task.url).hostname, "comix.to");
      assert.equal(task.captureResponseBodies, false);
      calls.push({ kind: "pagev2", task });
      if (task.url.includes("/browse?")) {
        assert.match(task.returnScript, /lrow__title-link/);
        return { evaluatedData: JSON.stringify(fixtures.search), events: [], cookies: {} };
      }
      if (/\/title\/fx123-fixture-alpha\/\d+-chapter-/i.test(task.url)) {
        assert.match(task.actionScript, /synthetiq-comix-images-complete/);
        return { evaluatedData: JSON.stringify(fixtures.pages), events: [], cookies: {} };
      }
      if (task.url.includes("/title/fx123-fixture-alpha")) {
        assert.match(task.actionScript, /synthetiq-comix-chapters-complete/);
        assert.match(task.actionScript, /button\[aria-label/);
        return { evaluatedData: JSON.stringify(fixtures.chapters), events: [], cookies: {} };
      }
      throw new Error(`Unexpected Comix page URL: ${task.url}`);
    },
    reportProgress: async (payload) => {
      progress.push(payload);
      return { ok: true };
    },
  });

  assert.deepEqual(JSON.parse(JSON.stringify(await module.searchResults("fixture", 1))), fixtures.expected.search);
  assert.deepEqual(JSON.parse(JSON.stringify(await module.searchResults("fixture", 2))), { items: [], hasMore: false });

  const discovery = await module.discoveryHome();
  assert.deepEqual(JSON.parse(JSON.stringify(discovery)), fixtures.expected.discovery);
  assert.deepEqual(
    JSON.parse(JSON.stringify(await module.discoveryFeed("latest", 1))),
    { items: fixtures.expected.discovery.sections[1].items, hasMore: false },
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(await module.discoveryFeed("latest", 2))),
    { items: fixtures.expected.search.items, hasMore: false },
  );
  const discoveryPageCall = calls.find((call) => call.kind === "pagev2" && call.task.url.endsWith("/browse?page=2"));
  assert.ok(discoveryPageCall);
  assert.doesNotMatch(discoveryPageCall.task.returnScript, /slice\(/, "discovery pages are not arbitrarily trimmed");

  const details = await module.extractDetails(fixtures.expected.details.id);
  assert.deepEqual(JSON.parse(JSON.stringify(details)), fixtures.expected.details);
  const detailCallCount = calls.filter((call) => call.kind === "fetchv2" && call.url.includes("/title/fx123-fixture-alpha")).length;
  assert.deepEqual(JSON.parse(JSON.stringify(await module.extractDetails(details.id))), fixtures.expected.details);
  assert.equal(
    calls.filter((call) => call.kind === "fetchv2" && call.url.includes("/title/fx123-fixture-alpha")).length,
    detailCallCount,
    "details are reused during the short cache window",
  );

  const chapters = await module.extractChapters(details.id);
  assert.deepEqual(JSON.parse(JSON.stringify(chapters)), fixtures.expected.chapters);
  assert.equal(chapters.length, 3, "duplicate chapter releases are deduplicated by URL, not number");
  assert.equal(chapters[0].number, 12.5, "decimal chapter numbers remain sortable");
  assert.equal(progress[0].stage, "chapters");
  const chapterCallCount = calls.filter((call) => call.kind === "pagev2" && call.task.waitForSelector === "#synthetiq-comix-chapters-complete").length;
  assert.deepEqual(JSON.parse(JSON.stringify(await module.extractChapters(details.id))), fixtures.expected.chapters);
  assert.equal(
    calls.filter((call) => call.kind === "pagev2" && call.task.waitForSelector === "#synthetiq-comix-chapters-complete").length,
    chapterCallCount,
    "chapters are reused during the short cache window",
  );
  const chapterCall = calls.find((call) => call.kind === "pagev2" && call.task.waitForSelector === "#synthetiq-comix-chapters-complete");
  assert.match(chapterCall.task.actionScript, /iframe/);
  assert.match(chapterCall.task.actionScript, /Promise\.all/);
  assert.match(chapterCall.task.actionScript, /Last page/);
  assert.match(chapterCall.task.actionScript, /marker\.hidden = false/);

  const pages = await module.extractImages(chapters[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(pages)), fixtures.expected.images);
  assert.ok(pages.every((page) => {
    const host = new URL(page.url).hostname;
    return host.endsWith(".wowpic1.store") || host.endsWith(".wowpic2.store");
  }));
  const imageCall = calls.find((call) => call.kind === "pagev2" && call.task.waitForSelector === "#synthetiq-comix-images-complete");
  assert.ok(imageCall);
  assert.match(imageCall.task.actionScript, /wowpic1\.store/);
  assert.match(imageCall.task.actionScript, /wowpic2\.store/);
  await assert.rejects(
    () => module.extractDetails("https://example.invalid/title/fx123-fixture-alpha"),
    /Invalid Comix title identifier/,
  );
});

test("Asura Scans uses public API data, filters locked chapters, and preserves page order", async () => {
  const fixtures = {
    search: await text("modules/asura-scans/fixtures/search.json"),
    searchPage2: await text("modules/asura-scans/fixtures/search-page-2.json"),
    details: await text("modules/asura-scans/fixtures/details.json"),
    chapters: await text("modules/asura-scans/fixtures/chapters.html"),
    chapter: await text("modules/asura-scans/fixtures/chapter.json"),
    chapter3: await text("modules/asura-scans/fixtures/chapter-3.json"),
    locked: await text("modules/asura-scans/fixtures/locked-chapter.json"),
    expected: await json("modules/asura-scans/fixtures/expected.json"),
  };
  const invalidPageFixture = JSON.parse(fixtures.chapter);
  invalidPageFixture.data.chapter.number = 2;
  invalidPageFixture.data.chapter.pages = invalidPageFixture.data.chapter.pages.map((page) => ({
    ...page,
    url: page.url.replace("/1/", "/2/"),
  }));
  invalidPageFixture.data.chapter.pages[1].url = "https://outside.invalid/not-an-asura-page.webp";
  const differentSeriesFixture = JSON.parse(fixtures.chapter);
  differentSeriesFixture.data.chapter.number = 5;
  differentSeriesFixture.data.series.public_url = "/comics/different-series-08677664";
  differentSeriesFixture.data.chapter.pages = differentSeriesFixture.data.chapter.pages.map((page) => ({
    ...page,
    url: page.url.replace("/1/", "/5/"),
  }));
  const calls = [];
  const module = await loadModule("modules/asura-scans/index.js", {
    fetchv2: async (url, headers, method, body) => {
      assert.equal(method, "GET");
      assert.equal(body, null);
      calls.push({ url: String(url), headers });
      const parsed = new URL(url);
      if (parsed.pathname === "/api/search") {
        if (parsed.searchParams.get("q") === "challenge") return response("<title>Just a moment...</title>");
        return response(parsed.searchParams.get("offset") === "20" ? fixtures.searchPage2 : fixtures.search);
      }
      if (parsed.pathname === "/api/series" && parsed.search) return response(fixtures.search);
      if (parsed.pathname === "/api/series/fixture-chronicle-08677664/chapters/4") return response(fixtures.locked);
      if (parsed.pathname === "/api/series/fixture-chronicle-08677664/chapters/3") return response(fixtures.chapter3);
      if (parsed.pathname === "/api/series/fixture-chronicle-08677664/chapters/2") return response(JSON.stringify(invalidPageFixture));
      if (parsed.pathname === "/api/series/fixture-chronicle-08677664/chapters/5") return response(JSON.stringify(differentSeriesFixture));
      if (parsed.pathname.startsWith("/api/series/fixture-chronicle-08677664/chapters/")) return response(fixtures.chapter);
      if (parsed.pathname === "/api/series/fixture-chronicle-08677664") return response(fixtures.details);
      if (parsed.pathname === "/comics/fixture-chronicle-08677664") return response(fixtures.chapters);
      throw new Error(`Unexpected Asura Scans fixture URL: ${url}`);
    },
  });

  const manifest = await json("modules/asura-scans/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["asurascans.com", "api.asurascans.com", "cdn.asurascans.com"]);

  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(search)), fixtures.expected.search);
  assert.deepEqual(JSON.parse(JSON.stringify(await module.searchResults("fixture", 2))), fixtures.expected.page2);
  await assert.rejects(() => module.searchResults("challenge", 1), /browser challenge/i);

  const details = await module.extractDetails(search.items[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(details)), fixtures.expected.details);

  const chapters = await module.extractChapters(details.id);
  assert.deepEqual(JSON.parse(JSON.stringify(chapters)), fixtures.expected.chapters);
  assert.equal(chapters.some((chapter) => chapter.number === 4), false, "future early-access chapter must be hidden");
  assert.equal(chapters.some((chapter) => chapter.number === 99), false, "unrelated series chapter must be hidden");
  assert.deepEqual(JSON.parse(JSON.stringify(chapters.map((chapter) => chapter.number))), [1, 2, 3]);

  const pages = await module.extractImages(chapters[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(pages)), fixtures.expected.images);
  assert.ok(pages.every((page) => page.headers.Referer === chapters[0].id));
  const restoredPages = await module.extractImages(chapters[2].id);
  assert.ok(restoredPages.every((page) => page.url.includes("/chapters-restored/")));
  await assert.rejects(
    () => module.extractImages(chapters[1].id),
    /invalid or duplicate page manifest/i,
  );
  await assert.rejects(
    () => module.extractImages("https://asurascans.com/comics/fixture-chronicle-08677664/chapter/5"),
    /different series/i,
  );
  await assert.rejects(
    () => module.extractImages("https://asurascans.com/comics/fixture-chronicle-08677664/chapter/4"),
    /locked|not publicly available/i,
  );
  await assert.rejects(
    () => module.extractDetails("https://cdn.asurascans.com/comics/fixture-chronicle-08677664"),
    /outside the source host/i,
  );

  const discovery = await module.discoveryHome();
  assert.deepEqual(JSON.parse(JSON.stringify(discovery)), {
    sections: [
      { id: "popular", title: "Popular", items: fixtures.expected.search.items },
      { id: "latest", title: "Latest", items: fixtures.expected.search.items },
    ],
  });
  assert.ok(calls.some((call) => call.url.includes("api.asurascans.com/api/search")));
  assert.ok(calls.some((call) => call.url.includes("api.asurascans.com/api/series?")));
});

test("Asura Scans accepts stitched page folders and wrapped details, and hides adult series", async () => {
  const stitched = {
    data: {
      access_gate: "",
      is_locked: false,
      series: { slug: "fixture-chronicle", public_url: "/comics/fixture-chronicle-a2cee785" },
      chapter: {
        number: 0,
        page_count: 2,
        series_slug: "fixture-chronicle",
        pages: [
          { url: "https://cdn.asurascans.com/asura-images/chapters-stitched/fixture-chronicle/0/001-bf54f2b4.webp?v=1758372600" },
          { url: "https://cdn.asurascans.com/asura-images/chapters-stitched/fixture-chronicle/0/002-515bc931.webp?v=1758372600" },
        ],
      },
    },
  };
  const detailsBody = {
    data: {
      series: {
        slug: "fixture-chronicle",
        title: "Fixture Chronicle",
        description: "<p>x</p>",
        type: "manhwa",
        status: "ongoing",
        public_url: "/comics/fixture-chronicle-a2cee785",
        genres: [{ name: "Action" }],
      },
    },
  };
  const adultBody = { series: { ...detailsBody.data.series, genres: [{ name: "Action" }, { name: "Mature" }] } };
  const listBody = {
    data: [
      { slug: "ok-title", title: "Ok Title", type: "manhwa", public_url: "/comics/ok-title-a2cee785", genres: [{ name: "Action" }] },
      { slug: "adult-title", title: "Adult Title", type: "manhwa", public_url: "/comics/adult-title-a2cee785", genres: [{ name: "Ecchi" }] },
      { slug: "adult-flag", title: "Flagged", type: "manhwa", public_url: "/comics/adult-flag-a2cee785", is_adult: true, genres: [] },
    ],
    meta: { has_more: false },
  };
  const module = await loadModule("modules/asura-scans/index.js", {
    fetchv2: async (url) => {
      const parsed = new URL(url);
      if (parsed.pathname === "/api/search") return response(JSON.stringify(listBody));
      if (parsed.pathname.endsWith("/chapters/0")) return response(JSON.stringify(stitched));
      if (parsed.pathname === "/api/series/fixture-chronicle-a2cee785") return response(JSON.stringify(detailsBody));
      if (parsed.pathname === "/api/series/adult-chronicle-a2cee785") return response(JSON.stringify(adultBody));
      throw new Error(`Unexpected Asura Scans fixture URL: ${url}`);
    },
  });
  const variants = {
    merged: ["chapters-merged", "162595", "001.webp?v=1791877385", true],
    "other folder": ["chapters-future2", "17.5", "001.jpg", true],
    covers: ["covers", "162595", "001.webp", false],
    "non-image": ["chapters-merged", "162595", "001.html", false],
    traversal: ["chapters-merged", "..", "001.webp", false],
  };
  for (const [label, [folder, seg, file, ok]] of Object.entries(variants)) {
    const body = JSON.parse(JSON.stringify(stitched));
    body.data.chapter.page_count = 1;
    body.data.chapter.pages = [{ url: `https://cdn.asurascans.com/asura-images/${folder}/fixture-chronicle/${seg}/${file}` }];
    const m = await loadModule("modules/asura-scans/index.js", { fetchv2: async () => response(JSON.stringify(body)) });
    const run = () => m.extractImages("https://asurascans.com/comics/fixture-chronicle-a2cee785/chapter/0");
    if (ok) assert.equal((await run()).length, 1, label);
    else await assert.rejects(run, /invalid/i, label);
  }
  const otherHost = JSON.parse(JSON.stringify(stitched));
  otherHost.data.chapter.pages[1].url = otherHost.data.chapter.pages[1].url.replace("cdn.asurascans.com", "evil.example.com");
  const hostModule = await loadModule("modules/asura-scans/index.js", { fetchv2: async () => response(JSON.stringify(otherHost)) });
  await assert.rejects(() => hostModule.extractImages("https://asurascans.com/comics/fixture-chronicle-a2cee785/chapter/0"), /invalid/i);
  const pages = await module.extractImages("https://asurascans.com/comics/fixture-chronicle-a2cee785/chapter/0");
  assert.equal(pages.length, 2);
  assert.ok(pages.every((page) => page.url.includes("/chapters-stitched/") && /\?v=\d+$/.test(page.url)));
  const details = await module.extractDetails("https://asurascans.com/comics/fixture-chronicle-a2cee785");
  assert.equal(details.title, "Fixture Chronicle");
  await assert.rejects(
    () => module.extractDetails("https://asurascans.com/comics/adult-chronicle-a2cee785"),
    /adult content is excluded|different series/i,
  );
  const results = await module.searchResults("title", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(results.items.map((item) => item.title))), ["Ok Title"]);
});

test("MangaDex (Español) uses the public API with es/es-la scoping and deduplicated chapters", async () => {
  const fixtures = {
    search: await json("modules/mangadex-es/fixtures/search.json"),
    details: await json("modules/mangadex-es/fixtures/details.json"),
    chapters: await json("modules/mangadex-es/fixtures/chapters.json"),
    chaptersEmpty: await json("modules/mangadex-es/fixtures/chapters-empty.json"),
    images: await json("modules/mangadex-es/fixtures/images.json"),
  };
  const calls = [];
  const module = await loadModule("modules/mangadex-es/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(typeof url, "string");
      calls.push({ url, headers, method, body, options });
      const u = String(url);
      if (u.includes("/at-home/server/deadbeef-")) {
        return response('{"result":"error","errors":[{"status":404}]}', 404);
      }
      if (/\/at-home\/server\//.test(u)) return response(JSON.stringify(fixtures.images));
      if (u.includes("1a2b3c4d-5e6f-4a8b-9c0d-1e2f3a4b5c6d") && /\/feed/.test(u)) {
        return response(JSON.stringify(fixtures.chaptersEmpty));
      }
      if (/\/manga\/[0-9a-f-]{36}\/feed/.test(u)) return response(JSON.stringify(fixtures.chapters));
      if (/\/manga\/[0-9a-f-]{36}\?/.test(u)) return response(JSON.stringify(fixtures.details));
      if (u.includes("/manga?")) return response(JSON.stringify(fixtures.search));
      throw new Error(`Unexpected MangaDex URL: ${u}`);
    },
  });

  const search = await module.searchResults("sombra", 1);
  const searchItems = [
    {
      id: "https://mangadex.org/title/7c9e1a2b-3d4f-4a5b-8c6d-7e8f9a0b1c2d",
      href: "https://mangadex.org/title/7c9e1a2b-3d4f-4a5b-8c6d-7e8f9a0b1c2d",
      url: "https://mangadex.org/title/7c9e1a2b-3d4f-4a5b-8c6d-7e8f9a0b1c2d",
      title: "La Sombra del Fénix",
      image: "https://uploads.mangadex.org/covers/7c9e1a2b-3d4f-4a5b-8c6d-7e8f9a0b1c2d/fixture-cover-phoenix.jpg.256.jpg",
    },
    {
      id: "https://mangadex.org/title/1a2b3c4d-5e6f-4a8b-9c0d-1e2f3a4b5c6d",
      href: "https://mangadex.org/title/1a2b3c4d-5e6f-4a8b-9c0d-1e2f3a4b5c6d",
      url: "https://mangadex.org/title/1a2b3c4d-5e6f-4a8b-9c0d-1e2f3a4b5c6d",
      title: "Rusty Lanterns",
      image: "https://uploads.mangadex.org/covers/1a2b3c4d-5e6f-4a8b-9c0d-1e2f3a4b5c6d/fixture-cover-lanterns.jpg.256.jpg",
    },
  ];
  assert.deepEqual(JSON.parse(JSON.stringify(search)), { items: searchItems, hasMore: false });
  const searchURL = calls[0].url;
  assert.ok(searchURL.includes("title=sombra"));
  assert.ok(searchURL.includes("availableTranslatedLanguage[]=es-la"));
  assert.ok(searchURL.includes("availableTranslatedLanguage[]=es"));
  assert.ok(searchURL.includes("contentRating[]=safe"));
  assert.ok(searchURL.includes("contentRating[]=suggestive"));
  assert.ok(!searchURL.includes("contentRating[]=erotica"));
  assert.equal(searchURL.includes("contentRating[]=pornographic"), false);
  assert.equal(searchURL.includes("translatedLanguage[]"), false);

  // Details accept the canonical title URL, normalizing case, and prefer the
  // es-la title/description while keeping author/artist/genre metadata.
  const details = await module.extractDetails("https://mangadex.org/title/7C9E1A2B-3D4F-4A5B-8C6D-7E8F9A0B1C2D");
  assert.deepEqual(JSON.parse(JSON.stringify(details)), {
    id: "https://mangadex.org/title/7c9e1a2b-3d4f-4a5b-8c6d-7e8f9a0b1c2d",
    href: "https://mangadex.org/title/7c9e1a2b-3d4f-4a5b-8c6d-7e8f9a0b1c2d",
    url: "https://mangadex.org/title/7c9e1a2b-3d4f-4a5b-8c6d-7e8f9a0b1c2d",
    title: "La Sombra del Fénix",
    description: "Una historia de prueba sobre un fénix que nunca existió.\nSolo para fixtures.",
    image: "https://uploads.mangadex.org/covers/7c9e1a2b-3d4f-4a5b-8c6d-7e8f9a0b1c2d/fixture-cover-phoenix.jpg",
    authors: ["Fixture Author", "Fixture Artist"],
    author: "Fixture Author",
    genres: ["Action", "Reincarnation"],
    status: "Ongoing",
  });

  // Duplicate scan groups collapse, es-la wins over es for the same chapter,
  // external/unavailable/page-less chapters are skipped, and unnumbered
  // specials keep their title without a number (newest chapter first).
  const chapters = await module.extractChapters(details.id);
  assert.equal(chapters.length, 5);
  assert.deepEqual(JSON.parse(JSON.stringify(chapters)), [
    {
      id: "https://mangadex.org/chapter/11aa22bb-33cc-44dd-8ee0-ff11aa22bb06",
      href: "https://mangadex.org/chapter/11aa22bb-33cc-44dd-8ee0-ff11aa22bb06",
      url: "https://mangadex.org/chapter/11aa22bb-33cc-44dd-8ee0-ff11aa22bb06",
      language: "es",
      title: "Cap. 4 - La revelación",
      number: 4,
      releaseDate: "2023-01-22T12:00:00+00:00",
    },
    {
      id: "https://mangadex.org/chapter/11aa22bb-33cc-44dd-8ee0-ff11aa22bb04",
      href: "https://mangadex.org/chapter/11aa22bb-33cc-44dd-8ee0-ff11aa22bb04",
      url: "https://mangadex.org/chapter/11aa22bb-33cc-44dd-8ee0-ff11aa22bb04",
      language: "es",
      title: "Cap. 3",
      number: 3,
      releaseDate: "2023-01-15T12:00:00+00:00",
    },
    {
      id: "https://mangadex.org/chapter/11aa22bb-33cc-44dd-8ee0-ff11aa22bb02",
      href: "https://mangadex.org/chapter/11aa22bb-33cc-44dd-8ee0-ff11aa22bb02",
      url: "https://mangadex.org/chapter/11aa22bb-33cc-44dd-8ee0-ff11aa22bb02",
      language: "es",
      title: "Cap. 2 - El enfrentamiento",
      number: 2,
      releaseDate: "2023-01-08T12:00:00+00:00",
    },
    {
      id: "https://mangadex.org/chapter/11aa22bb-33cc-44dd-8ee0-ff11aa22bb01",
      href: "https://mangadex.org/chapter/11aa22bb-33cc-44dd-8ee0-ff11aa22bb01",
      url: "https://mangadex.org/chapter/11aa22bb-33cc-44dd-8ee0-ff11aa22bb01",
      language: "es",
      title: "Cap. 1",
      number: 1,
      releaseDate: "2023-01-01T12:00:00+00:00",
    },
    {
      id: "https://mangadex.org/chapter/11aa22bb-33cc-44dd-8ee0-ff11aa22bb09",
      href: "https://mangadex.org/chapter/11aa22bb-33cc-44dd-8ee0-ff11aa22bb09",
      url: "https://mangadex.org/chapter/11aa22bb-33cc-44dd-8ee0-ff11aa22bb09",
      language: "es",
      title: "Especial de Año Nuevo",
      releaseDate: "2023-02-01T12:00:00+00:00",
    },
  ]);
  assert.equal(calls.some((call) => call.url.includes("11aa22bb-33cc-44dd-8ee0-ff11aa22bb03")), false);
  assert.equal(calls.some((call) => call.url.includes("11aa22bb-33cc-44dd-8ee0-ff11aa22bb05")), false);

  // Titles whose Spanish chapters were pulled still resolve cleanly: the
  // module mirrors MangaDex and returns an empty list instead of an error,
  // and opening them annotates the description so the empty chapter list
  // reads as intentional.
  const ghostChapters = await module.extractChapters("https://mangadex.org/title/1a2b3c4d-5e6f-4a8b-9c0d-1e2f3a4b5c6d");
  assert.deepEqual(JSON.parse(JSON.stringify(ghostChapters)), []);
  const ghostDetails = await module.extractDetails("https://mangadex.org/title/1a2b3c4d-5e6f-4a8b-9c0d-1e2f3a4b5c6d");
  assert.ok(ghostDetails.description.startsWith("⚠️ Sin capítulos en español disponibles en MangaDex."));

  const images = await module.extractImages(chapters[0].id);
  assert.deepEqual(JSON.parse(JSON.stringify(images)), [
    {
      url: "https://fixture-node.mangadex.network/data/0f0e0d0c0b0a0908070605040302010f/1-fixture.png",
      headers: { Accept: "image/avif,image/webp,image/*,*/*", Referer: "https://mangadex.org/" },
    },
    {
      url: "https://fixture-node.mangadex.network/data/0f0e0d0c0b0a0908070605040302010f/2-fixture.png",
      headers: { Accept: "image/avif,image/webp,image/*,*/*", Referer: "https://mangadex.org/" },
    },
    {
      url: "https://fixture-node.mangadex.network/data/0f0e0d0c0b0a0908070605040302010f/3-fixture.png",
      headers: { Accept: "image/avif,image/webp,image/*,*/*", Referer: "https://mangadex.org/" },
    },
  ]);

  const discovery = await module.discoveryHome();
  assert.deepEqual(JSON.parse(JSON.stringify(discovery)), {
    sections: [
      { id: "popular", title: "Popular en español", items: searchItems },
      { id: "latest", title: "Actualizaciones recientes", items: searchItems },
    ],
  });
  assert.ok(calls.some((call) => call.url.includes("order[followedCount]=desc")));
  assert.ok(calls.some((call) => call.url.includes("order[latestUploadedChapter]=desc")));

  const unknownFeed = await module.discoveryFeed("nope");
  assert.deepEqual(JSON.parse(JSON.stringify(unknownFeed)), { items: [], hasMore: false });

  await assert.rejects(
    () => module.extractDetails("https://evil.example/title/7c9e1a2b-3d4f-4a5b-8c6d-7e8f9a0b1c2d"),
    /Invalid MangaDex manga identifier/,
  );
  await assert.rejects(() => module.extractChapters("not-a-uuid"), /Invalid MangaDex manga identifier/);
  await assert.rejects(
    () => module.extractImages("https://mangadex.org/title/7c9e1a2b-3d4f-4a5b-8c6d-7e8f9a0b1c2d"),
    /Invalid MangaDex chapter identifier/,
  );
});

test("Inkora uses the public spacely.tech JSON API with site chapter ids and proxied page images", async () => {
  const fixtures = {
    search: await json("modules/inkora/fixtures/search.json"),
    home: await json("modules/inkora/fixtures/home.json"),
    details: await json("modules/inkora/fixtures/details.json"),
    images: await json("modules/inkora/fixtures/images.json"),
  };
  const calls = [];
  const module = await loadModule("modules/inkora/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(typeof url, "string");
      calls.push({ url, headers, method, body, options });
      const u = String(url);
      if (/\/manhwa\/index\/read\//.test(u)) {
        if (u.includes("mk-evil-fixture")) {
          return response(JSON.stringify({
            chapterId: "mk-evil-fixture",
            pages: [{ page: 1, img: "https://evil.example/pages/1.webp" }],
          }));
        }
        return response(JSON.stringify(fixtures.images));
      }
      if (/\/manhwa\/index\/info\//.test(u)) return response(JSON.stringify(fixtures.details));
      if (/\/advanced-search\?/.test(u)) return response(JSON.stringify(fixtures.home));
      if (/\/manhwa\/inkora\/search\?/.test(u)) return response(JSON.stringify(fixtures.search));
      throw new Error(`Unexpected Inkora URL: ${u}`);
    },
  });

  const search = await module.searchResults("solo leveling", 1);
  const searchItems = [
    {
      id: "al-105398",
      href: "https://inkora.spacely.tech/manhwa/al-105398",
      url: "https://inkora.spacely.tech/manhwa/al-105398",
      title: "Solo Leveling",
      image: "https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx105398-b673Vt5ZSuz3.jpg",
    },
    {
      id: "al-179445",
      href: "https://inkora.spacely.tech/manhwa/al-179445",
      url: "https://inkora.spacely.tech/manhwa/al-179445",
      title: "Solo Leveling: Ragnarok",
      image: "https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx179445-ho0nb7baJ1a5.jpg",
    },
    {
      id: "al-201652",
      href: "https://inkora.spacely.tech/manhwa/al-201652",
      url: "https://inkora.spacely.tech/manhwa/al-201652",
      title: "The Privilege of the Second Life is Power Leveling",
      image: "https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx201652-Y5UtAmjHjAQL.jpg",
    },
  ];
  assert.deepEqual(JSON.parse(JSON.stringify(search)), { items: searchItems, hasMore: false });
  assert.ok(calls[0].url.includes("q=solo%20leveling"));
  assert.ok(calls[0].url.includes("per_page=30"));

  // The platform answers sub-3-character queries with an empty envelope;
  // resolve them locally instead of spending a network call.
  const callsBeforeShort = calls.length;
  const short = await module.searchResults("ab", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(short)), { items: [], hasMore: false });
  assert.equal(calls.length, callsBeforeShort);

  // Browse + discovery feeds ride the platform's advanced-search endpoint.
  const homeItems = [
    {
      id: "al-105398",
      href: "https://inkora.spacely.tech/manhwa/al-105398",
      url: "https://inkora.spacely.tech/manhwa/al-105398",
      title: "Solo Leveling",
      image: "https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx105398-b673Vt5ZSuz3.jpg",
    },
    {
      id: "al-119257",
      href: "https://inkora.spacely.tech/manhwa/al-119257",
      url: "https://inkora.spacely.tech/manhwa/al-119257",
      title: "Omniscient Reader",
      image: "https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx119257-Pi21aq3ey9GG.jpg",
    },
    {
      id: "al-85143",
      href: "https://inkora.spacely.tech/manhwa/al-85143",
      url: "https://inkora.spacely.tech/manhwa/al-85143",
      title: "Tower of God",
      image: "https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx85143-23oup3ETbFJk.jpg",
    },
  ];
  const popular = await module.searchResults("__feed:popular", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(popular)), { items: homeItems, hasMore: true });
  assert.ok(calls.at(-1).url.includes("/advanced-search?"));
  assert.ok(calls.at(-1).url.includes("sort=views_7d"));

  const browse = await module.searchResults("", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(browse)), { items: homeItems, hasMore: true });

  // Details accept the canonical series URL and normalize to the plain id.
  const details = await module.extractDetails("https://inkora.spacely.tech/manhwa/al-105398");
  assert.equal(details.id, "al-105398");
  assert.equal(details.href, "https://inkora.spacely.tech/manhwa/al-105398");
  assert.equal(details.url, "https://inkora.spacely.tech/manhwa/al-105398");
  assert.equal(details.title, "Solo Leveling");
  assert.ok(details.description.startsWith("In a world where awakened beings"));
  assert.equal(
    details.image,
    "https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx105398-b673Vt5ZSuz3.jpg",
  );
  assert.deepEqual(JSON.parse(JSON.stringify(details.authors)), ["Chu-Gong", "Seong-Rak Jang"]);
  assert.equal(details.author, "Chu-Gong");
  assert.deepEqual(JSON.parse(JSON.stringify(details.genres)), ["Action", "Adventure", "Fantasy", "Drama", "Shounen"]);
  assert.equal(details.status, "Completed");

  // Chapter ids are the platform's own reader ids (mb-/mk-/ks- prefixes),
  // sorted newest-first with decimal chapters lifted into their true spot.
  const chapters = await module.extractChapters("al-105398");
  assert.deepEqual(JSON.parse(JSON.stringify(chapters)), [
    {
      id: "mk-VYPXzEYz-w80N9aaD",
      href: "https://inkora.spacely.tech/manhwa/al-105398/read/mk-VYPXzEYz-w80N9aaD",
      url: "https://inkora.spacely.tech/manhwa/al-105398/read/mk-VYPXzEYz-w80N9aaD",
      title: "Chapter 268",
      number: 268,
      releaseDate: "2023-01-26T19:39:15.000Z",
      language: "en",
    },
    {
      id: "mk-VYPXzEYz-6YlRNnk2",
      href: "https://inkora.spacely.tech/manhwa/al-105398/read/mk-VYPXzEYz-6YlRNnk2",
      url: "https://inkora.spacely.tech/manhwa/al-105398/read/mk-VYPXzEYz-6YlRNnk2",
      title: "Chapter side-story-1",
      number: 267,
      releaseDate: "2023-01-20T14:11:21.000Z",
      language: "en",
    },
    {
      id: "mk-VYPXzEYz-z8NybZm2",
      href: "https://inkora.spacely.tech/manhwa/al-105398/read/mk-VYPXzEYz-z8NybZm2",
      url: "https://inkora.spacely.tech/manhwa/al-105398/read/mk-VYPXzEYz-z8NybZm2",
      title: "Chapter 266",
      number: 266,
      releaseDate: "2023-01-13T12:09:12.000Z",
      language: "en",
    },
    {
      id: "ks-22015-level-up-alone-2",
      href: "https://inkora.spacely.tech/manhwa/al-105398/read/ks-22015-level-up-alone-2",
      url: "https://inkora.spacely.tech/manhwa/al-105398/read/ks-22015-level-up-alone-2",
      title: "Chapter 2",
      number: 2,
      releaseDate: null,
      language: "en",
    },
    {
      id: "mk-VYPXzEYz-DMG9v608",
      href: "https://inkora.spacely.tech/manhwa/al-105398/read/mk-VYPXzEYz-DMG9v608",
      url: "https://inkora.spacely.tech/manhwa/al-105398/read/mk-VYPXzEYz-DMG9v608",
      title: "Chapter 1.1",
      number: 1.1,
      releaseDate: "2026-06-24T12:02:40.000Z",
      language: "en",
    },
    {
      id: "ks-22015-level-up-alone-1",
      href: "https://inkora.spacely.tech/manhwa/al-105398/read/ks-22015-level-up-alone-1",
      url: "https://inkora.spacely.tech/manhwa/al-105398/read/ks-22015-level-up-alone-1",
      title: "Chapter 1",
      number: 1,
      releaseDate: null,
      language: "en",
    },
    {
      id: "mk-VYPXzEYz-DVM9kXwY",
      href: "https://inkora.spacely.tech/manhwa/al-105398/read/mk-VYPXzEYz-DVM9kXwY",
      url: "https://inkora.spacely.tech/manhwa/al-105398/read/mk-VYPXzEYz-DVM9kXwY",
      title: "Chapter 0.1",
      number: 0.1,
      releaseDate: "2026-06-24T12:02:39.000Z",
      language: "en",
    },
  ]);

  // Page images come back in page order through the platform image proxy.
  const images = await module.extractImages(chapters[0].id);
  assert.equal(images.length, 6);
  assert.equal(
    images[0].url,
    "https://api.spacely.tech/manhwa/inkora/image-proxy?ref=aHR0cHM6Ly9yeC5xdnpyZS5vcmcvci9wLzFmZTNkYjRhLzM3NzRiOTk1L2Q2MjVmMGE5NGM1NC53ZWJw",
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(images[0].headers)),
    { Accept: "image/avif,image/webp,image/*,*/*" },
  );
  assert.ok(images.every((page) => page.url.startsWith("https://api.spacely.tech/manhwa/")));
  const imagesViaReaderURL = await module.extractImages(
    "https://inkora.spacely.tech/manhwa/al-105398/read/mk-VYPXzEYz-DVM9kXwY",
  );
  assert.equal(imagesViaReaderURL.length, 6);
  await assert.rejects(
    () => module.extractImages("https://inkora.spacely.tech/manhwa/al-105398/read/"),
    /Invalid Inkora chapter identifier/,
  );
  await assert.rejects(
    () => module.extractImages("mk-evil-fixture"),
    /unexpected chapter image host/,
  );

  const discovery = await module.discoveryHome();
  assert.deepEqual(
    JSON.parse(JSON.stringify(discovery.sections.map((section) => section.id))),
    ["popular", "latest"],
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(discovery.sections[0].items)),
    homeItems,
  );
  assert.ok(calls.some((call) => call.url.includes("sort=views_7d")));
  assert.ok(calls.some((call) => call.url.includes("sort=latest")));

  const unknownFeed = await module.discoveryFeed("nope");
  assert.deepEqual(JSON.parse(JSON.stringify(unknownFeed)), { items: [], hasMore: false });

  await assert.rejects(
    () => module.extractDetails("https://evil.example/manhwa/al-105398"),
    /Invalid Inkora series identifier/,
  );
  await assert.rejects(() => module.extractChapters("not-an-id"), /Invalid Inkora series identifier/);
  await assert.rejects(
    () => module.extractImages("https://evil.example/manhwa/al-105398/read/mk-VYPXzEYz-DVM9kXwY"),
    /Invalid Inkora chapter identifier/,
  );
});

test("MangaDoom gates every title by its categories, parses one title's chapters, and reads page images", async () => {
  const dir = "modules/mangadoom/fixtures";
  const fx = {
    search: await text(`${dir}/search.html`),
    popular: await text(`${dir}/popular.html`),
    latest: await text(`${dir}/latest.html`),
    details: await text(`${dir}/details.html`),
    beta: await text(`${dir}/details-beta.html`),
    adult: await text(`${dir}/details-adult.html`),
    nocategories: await text(`${dir}/details-nocategories.html`),
    chapter: await text(`${dir}/chapter.html`),
    expected: await json(`${dir}/expected.json`),
  };
  const manifest = await json("modules/mangadoom/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["manga-doom.com", "9giiu0g54k8c.redirectto.cc"]);
  let mode = "ok";
  const calls = [];
  const load = () => loadModule("modules/mangadoom/index.js", {
    fetchv2: async (url) => {
      assert.equal(typeof url, "string");
      assert.equal(new URL(url).hostname, "manga-doom.com");
      calls.push(url);
      if (mode === "challenge") return response("<html><head><title>Just a moment...</title></head><body>cf-browser-verification</body></html>", 403);
      if (mode === "empty") return response("   ");
      if (mode === "no-images" && /\/1$/.test(url)) return response("<html><body>nothing here</body></html>");
      if (mode === "foreign-images" && /\/1$/.test(url)) {
        return response(fx.chapter.replace(/9giiu0g54k8c\.redirectto\.cc/g, "www.funmanga.com"));
      }
      if (mode === "partial-images" && /\/1$/.test(url)) {
        return response(fx.chapter.replace("9giiu0g54k8c.redirectto.cc\\/s16\\/manga\\/9001\\/chapters\\/3\\/2.jpg", "evil.example\\/2.jpg"));
      }
      if (mode === "legacy-cover" && /fixture-beta$/.test(url)) {
        return response(fx.beta.replace("https://9giiu0g54k8c.redirectto.cc/s16/manga/9001/cover.jpg", "https://manga-doom.com/pictures/3/cover.jpg"));
      }
      if (mode === "no-categories" && /fixture-alpha$/.test(url)) return response(fx.nocategories);
      if (mode === "truncated-list" && /fixture-alpha$/.test(url)) return response(fx.details.slice(0, fx.details.indexOf("2.5")));
      if (/\/advanced-search\?term=nothing/.test(url)) {
        return response('<div id="search-results"><div class="content"><h5>Results</h5></div></div><nav class="centered-numbering-pagination"></nav>');
      }
      if (/\/advanced-search\?.*page=2/.test(url) && mode === "hidden-next") {
        return response(fx.search.replace(/<div class="row">[\s\S]*?<div class="manga-separator"><\/div>/g, (card) => (/fixture-adult/.test(card) ? card : "")));
      }
      if (/\/advanced-search\?/.test(url)) return response(fx.search);
      if (/\/popular-manga(?:\/\d+)?$/.test(url)) return response(fx.popular);
      if (/\/latest-chapters(?:\/\d+)?$/.test(url)) return response(fx.latest);
      if (/\/fixture-alpha\/3\/1$/.test(url)) return response(fx.chapter);
      if (/\/fixture-adult$/.test(url)) return response(fx.adult);
      if (/\/fixture-beta$/.test(url)) return response(fx.beta);
      if (/\/fixture-alpha$/.test(url) || /\/fixture-lolicon-saga$/.test(url)) return response(fx.details);
      if (/\/fixture-down$/.test(url)) return response("down", 500);
      if (/\/fixture-fragment$/.test(url)) return response(fx.details.replace(/(<dt>\s*Categories\s*:?\s*<\/dt>\s*<dd>)/i, "$1<a href=\"/x\">Adult Comics</a>"));
      if (/\/fixture-desc$/.test(url)) return response(fx.details.replace(/(<div\b[^>]*class="[^"]*\bnote\b[^"]*"[^>]*>)/i, "$1Sexual content. "));
      if (/\/fixture-spaces\/3\/1$/.test(url)) return response(fx.chapter.replace("9giiu0g54k8c.redirectto.cc\\/s16\\/manga\\/9001\\/chapters\\/3\\/2.jpg", "manga-doom.com\\/a b[1]%zz.jpg"));
      if (/\/fixture-spaces$/.test(url)) return response(fx.details);
      throw new Error(`Unexpected URL: ${url}`);
    },
    setTimeout: (fn) => fn(),
  });
  let module = await load();
  const plain = (value) => JSON.parse(JSON.stringify(value));

  // Search keeps clean titles and drops the Smut-tagged one; sidebar rows are ignored.
  const search = await module.searchResults("fixture query", 1);
  assert.deepEqual(plain(search), fx.expected.search);
  assert.equal(search.items.some((item) => /adult|sidebar/.test(item.id)), false);
  assert.match(calls.find((call) => call.includes("advanced-search")), /advanced-search\?term=fixture\+query$/);
  assert.match(calls.find((call) => call.includes("fixture-adult")), /fixture-adult$/, "every listed title is checked");
  assert.deepEqual(plain(await module.searchResults("nothing", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("   ", 1)), { items: [], hasMore: false });

  // Discovery feeds are gated the same way.
  assert.deepEqual(plain(await module.discoveryFeed("popular", 1)), fx.expected.popular);
  assert.deepEqual(plain(await module.discoveryFeed("latest", 1)), fx.expected.latest);
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);
  assert.ok(home.sections.every((section) => section.items.every((item) => !/adult/.test(item.id))));

  const details = await module.extractDetails(search.items[0].id);
  assert.deepEqual(plain(details), fx.expected.details);
  const chapters = await module.extractChapters(search.items[0].id);
  assert.deepEqual(plain(chapters), fx.expected.chapters);
  assert.equal(chapters.some((chapter) => /other-series/.test(chapter.id)), false, "other titles' chapters are excluded");
  const pages = await module.extractImages(chapters[0].id);
  assert.deepEqual(plain(pages), fx.expected.images);
  assert.deepEqual(plain(await module.extractImages("https://www.manga-doom.com/fixture-alpha/3/all-pages")), fx.expected.images);

  await assert.rejects(() => module.extractDetails("https://example.com/fixture-alpha"), /Invalid MangaDoom series/);
  await assert.rejects(() => module.extractDetails("https://manga-doom.com/category/smut"), /Invalid MangaDoom series/);
  await assert.rejects(() => module.extractImages("https://manga-doom.com/fixture-alpha"), /Invalid MangaDoom chapter/);

  // Content gate: adult-tagged titles are refused everywhere, fail closed.
  // Tags alone are not trusted: an explicit word in the title or slug also blocks.
  await assert.rejects(() => module.extractDetails("https://manga-doom.com/fixture-lolicon-saga"), /explicit word/);
  await assert.rejects(() => module.extractChapters("https://manga-doom.com/fixture-lolicon-saga"), /explicit word/);
  await assert.rejects(() => module.extractImages("https://manga-doom.com/fixture-lolicon-saga/3"), /explicit word/);
  await assert.rejects(() => module.extractDetails("https://manga-doom.com/fixture-adult"), /tagged "Smut"/);
  await assert.rejects(() => module.extractChapters("https://manga-doom.com/fixture-adult"), /tagged "Smut"/);
  await assert.rejects(() => module.extractImages("https://manga-doom.com/fixture-adult/3"), /tagged "Smut"/);
  await assert.rejects(() => module.extractDetails("https://manga-doom.com/fixture-fragment"), /tagged "Adult Comics"/);
  await assert.rejects(() => module.extractDetails("https://manga-doom.com/fixture-desc"), /explicit word/);
  const strict = await module.extractImages("https://manga-doom.com/fixture-spaces/3");
  assert.ok(strict.every((page) => !/[\s\[\]]|%(?![0-9A-Fa-f]{2})/.test(page.url)), "image URLs are strict RFC 3986");
  assert.ok(strict.some((page) => page.url.endsWith("/a%20b%5B1%5D%25zz.jpg")));
  mode = "no-categories";
  module = await load();
  await assert.rejects(() => module.extractDetails("https://manga-doom.com/fixture-alpha"), /category list/);
  assert.deepEqual(plain((await module.searchResults("fresh", 1)).items.map((item) => item.title)), ["Fixture Beta"]);
  mode = "ok";

  // hasMore follows the site's own pager; a search page spans three site pages.
  mode = "hidden-next";
  module = await load();
  calls.length = 0;
  assert.deepEqual(plain(await module.searchResults("fixture query", 1)), fx.expected.search);
  assert.equal(calls.some((call) => /page=4/.test(call)), false, "a search page spans three site pages and never probes beyond them");
  mode = "ok";

  // Titles whose pages live on dead legacy hosts are not listed, but still open.
  mode = "legacy-cover";
  module = await load();
  assert.deepEqual(plain((await module.searchResults("legacy", 1)).items.map((item) => item.title)), ["Fixture Alpha"]);
  assert.equal((await module.extractDetails("https://manga-doom.com/fixture-beta")).title, "Fixture Beta");
  mode = "ok";

  mode = "truncated-list";
  module = await load();
  await assert.rejects(() => module.extractChapters("https://manga-doom.com/fixture-alpha"), /incomplete|no chapters/i);
  mode = "foreign-images";
  module = await load();
  await assert.rejects(() => module.extractImages("https://manga-doom.com/fixture-alpha/3"), /outside the allowed hosts/);
  mode = "partial-images";
  module = await load();
  await assert.rejects(() => module.extractImages("https://manga-doom.com/fixture-alpha/3"), /partial chapter/);
  mode = "no-images";
  module = await load();
  await assert.rejects(() => module.extractImages("https://manga-doom.com/fixture-alpha/3"), /no readable pages/i);
  mode = "challenge";
  module = await load();
  await assert.rejects(() => module.extractDetails("https://manga-doom.com/fixture-alpha"), /bot-check/i);
  await assert.rejects(() => module.searchResults("challenge-query", 1), /bot-check/i);
  mode = "empty";
  module = await load();
  await assert.rejects(() => module.searchResults("empty-query", 1), /empty response/i);
});

test("MangaDoom lists snapshot-clean titles without per-title requests, hides snapshot-flagged ones, and caps live checks", async () => {
  const dir = "modules/mangadoom/fixtures";
  const searchHTML = await text(`${dir}/search.html`);
  const detailsHTML = await text(`${dir}/details.html`);
  const source = await text("modules/mangadoom/index.js");
  const snapshot = JSON.parse(source.match(/const SNAPSHOT = (\{[^\n]*\});/)[1]);
  const clean = snapshot.clean.split(" ");
  const hidden = snapshot.hidden.split(" ");
  const unreadable = snapshot.unreadable.split(" ");
  assert.ok(clean.length >= 500 && hidden.length >= 5000 && unreadable.length >= 1000, "snapshot is populated");
  assert.equal(clean.some((slug) => hidden.includes(slug) || unreadable.includes(slug)), false, "sets are disjoint");
  assert.ok(Buffer.byteLength(source) < 262144, "script fits maxScriptBytes");
  const card = (slug) => `<div class="row"><div class="col-md-4"><a href="https://manga-doom.com/${slug}"><img src="https://manga-doom.com/pictures/1/${slug}.jpg" class="img-responsive"></a></div><div class="col-md-8"><dl class="dl-horizontal"><dt class="manga-title"><a href="https://manga-doom.com/${slug}">Title ${slug}</a></dt></dl></div></div><div class="manga-separator"></div>`;
  const page = (slugs, next) => `<html><body><div class="container"><div id="search-results">${slugs.map(card).join("")}<nav><ul class="pagination">${next ? '<li class="next"><a href="/x">&raquo;</a></li>' : ""}</ul></nav></div></div></body></html>`;
  const unknown = Array.from({ length: 9 }, (_, index) => `fixture-unknown-${index}`);
  const calls = [];
  const module = await loadModule("modules/mangadoom/index.js", {
    fetchv2: async (url) => {
      calls.push(url);
      if (/advanced-search/.test(url)) {
        const number = Number((url.match(/page=(\d+)/) || [0, 1])[1]);
        if (number === 1) return response(page([hidden[0], clean[0], unreadable[0]], true));
        if (number === 2) return response(page(unknown, true));
        return response(page([clean[1]], false));
      }
      return response(detailsHTML);
    },
    setTimeout: (fn) => fn(),
  });
  const result = await module.searchResults("broad", 1);
  const ids = result.items.map((item) => item.id.split("/").pop());
  assert.ok(ids.includes(clean[0]) && ids.includes(clean[1]), "snapshot-clean titles are listed");
  assert.equal(ids.includes(hidden[0]), false);
  assert.equal(ids.includes(unreadable[0]), false);
  assert.equal(calls.some((call) => call.endsWith(`/${clean[0]}`) || call.endsWith(`/${hidden[0]}`)), false, "snapshot titles are not fetched");
  assert.equal(calls.filter((call) => /fixture-unknown/.test(call)).length, 5, "live checks are capped per call");
  assert.equal(ids.filter((id) => /fixture-unknown/.test(id)).length, 5);
  assert.equal(result.hasMore, false);
  // A snapshot-clean title is still re-checked live by details, chapters and images.
  calls.length = 0;
  await module.extractDetails(`https://manga-doom.com/${clean[0]}`);
  assert.ok(calls.some((call) => call.endsWith(`/${clean[0]}`)), "details re-reads the title page");
});

test("MangaFreak parses search, filtered listings, series-owned chapters, and page images, and refuses adult-tagged titles", async () => {
  const dir = "modules/mangafreak/fixtures";
  const fixtures = {
    find: await text(`${dir}/find.html`),
    search: await text(`${dir}/search.html`),
    searchEmpty: await text(`${dir}/search-empty.html`),
    popular: await text(`${dir}/popular.html`),
    latest: await text(`${dir}/latest.html`),
    details: await text(`${dir}/details.html`),
    chapter: await text(`${dir}/chapter.html`),
    expected: await json(`${dir}/expected.json`),
  };
  const manifest = await json("modules/mangafreak/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["mangafreak.me", "ww3.mangafreak.me", "images.mangafreak.me"]);
  assert.equal(manifest.releaseTrack, "beta");
  let mode = "ok";
  const calls = [];
  const detailsFor = (slug) => {
    if (slug === "Fixture_Blocked") {
      return fixtures.details.replace(/Fixture_Alpha/g, slug).replace(">Adventure</a>", ">Mature</a>");
    }
    if (slug === "Fixture_Nogenre") {
      return fixtures.details.replace(/Fixture_Alpha/g, slug).replace(/<a href="\/Genre\/[^>]*>[^<]*<\/a>\s*/g, "");
    }
    return fixtures.details.replace(/Fixture_Alpha/g, slug);
  };
  const module = await loadModule("modules/mangafreak/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(typeof url, "string");
      assert.equal(new URL(url).hostname, "ww3.mangafreak.me");
      assert.equal(options.responseClass, "html");
      assert.equal(method, "GET");
      calls.push(url);
      if (mode === "challenge") {
        return response("<html><head><title>Just a moment...</title></head><body>cf-browser-verification</body></html>", 403);
      }
      if (mode === "empty") return response("   ");
      if (mode === "no-images" && /\/Read1_/.test(url)) return response("<html><body><div class=\"slideshow-container\"></div></body></html>");
      if (mode === "partial-images" && /\/Read1_/.test(url)) return response(fixtures.chapter.replace(/<img id="gohere"[^>]*_3\.jpg"[^>]*>/, ""));
      if (mode === "truncated-chapters" && url.endsWith("/Manga/Fixture_Trunc")) {
        return response(fixtures.details.replace(/Fixture_Alpha/g, "Fixture_Trunc").replace(/<tr>\s*<td><a class="chapter-link" href="\/Read1_Fixture_Trunc_3"[\s\S]*?<\/tr>/, ""));
      }
      if (mode === "no-table-end" && url.endsWith("/Manga/Fixture_Notable")) {
        return response(fixtures.details.replace(/Fixture_Alpha/g, "Fixture_Notable").replace("</table>", ""));
      }
      if (url === "https://ww3.mangafreak.me/Find") return response(fixtures.find);
      if (url.startsWith("https://ww3.mangafreak.me/Find/")) {
        if (url.includes("/nothing/")) return response(fixtures.searchEmpty);
        return response(fixtures.search);
      }
      if (url === "https://ww3.mangafreak.me/Genre/All/1") return response(fixtures.popular);
      if (url === "https://ww3.mangafreak.me/Genre/All/2") return response("", 404);
      if (url === "https://ww3.mangafreak.me/Latest_Releases/1") return response(fixtures.latest);
      const series = url.match(/^https:\/\/ww3\.mangafreak\.me\/Manga\/([A-Za-z0-9_]+)$/);
      if (series) return response(detailsFor(series[1]));
      if (/\/Read1_Fixture_Alpha_3$/.test(url)) return response(fixtures.chapter);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));

  // Search: the site-side genre exclusion is requested, and rows tagged Ecchi
  // or carrying no genre list are dropped; the mangaka section is ignored.
  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(plain(search), fixtures.expected.search);
  const searchCall = calls.find((call) => call.includes("/Find/fixture/Genre/"));
  assert.match(searchCall, /\/Find\/fixture\/Genre\/[02]+\/Status\/0\/Type\/0$/);
  const code = searchCall.match(/\/Genre\/([02]+)\//)[1];
  const names = ["Act", "Actions", "Add", "Adult", "Adventure", "Animated", "Comedy", "Demons", "Drama", "Ecchi", "Fantasy", "Full Color", "Gender Bender", "Harem", "Historica", "Horror", "Isekai", "Josei", "Mature", "Mecha", "Mystery", "Romance", "Shounen", "Smut", "Yaoi"];
  assert.equal(code.length, names.length, "the commented-out genre option must not shift the exclusion code");
  for (const [index, name] of names.entries()) {
    assert.equal(code[index] === "2", ["Adult", "Ecchi", "Harem", "Mature", "Smut", "Yaoi"].includes(name), `exclusion flag for ${name}`);
  }
  assert.deepEqual(plain(await module.searchResults("fixture", 2)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("nothing", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("   ", 1)), { items: [], hasMore: false });

  // Listings carry no genres, so every card is checked against its title page.
  assert.deepEqual(plain(await module.searchResults("__feed:popular", 1)), fixtures.expected.popular);
  assert.deepEqual(plain(await module.searchResults("__feed:popular", 2)), { items: [], hasMore: false });
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);
  assert.deepEqual(plain(home.sections[1].items), fixtures.expected.latest);
  assert.deepEqual(plain((await module.discoveryFeed("latest", 1)).items), fixtures.expected.latest);
  assert.equal(calls.filter((call) => call.endsWith("/Manga/Fixture_Alpha")).length, 1, "title genres are cached");

  // Details, chapters (newest first, series-owned only) and images.
  assert.deepEqual(plain(await module.extractDetails(search.items[0].id)), fixtures.expected.details);
  assert.deepEqual(plain(await module.extractDetails("Fixture_Alpha")), fixtures.expected.details);
  const chapters = await module.extractChapters(search.items[0].id);
  assert.deepEqual(plain(chapters), fixtures.expected.chapters);
  assert.equal(chapters.some((chapter) => /Colored|Other_Title/.test(chapter.id)), false);
  const pages = await module.extractImages("https://ww3.mangafreak.me/Read1_Fixture_Alpha_3");
  assert.deepEqual(plain(pages), fixtures.expected.images);
  assert.deepEqual(
    plain(await module.extractImages("https://mangafreak.me/Read1_Fixture_Alpha_3")),
    fixtures.expected.images,
  );

  await assert.rejects(() => module.extractDetails("https://ww3.mangafreak.me/Manga/../evil"), /Invalid MangaFreak series/);
  await assert.rejects(() => module.extractImages("https://ww3.mangafreak.me/Manga/Fixture_Alpha"), /Invalid MangaFreak chapter/);
  await assert.rejects(() => module.extractImages("https://evil.example/Read1_Fixture_Alpha_3"), /Invalid MangaFreak chapter/);

  // Content gate: Mature-tagged and genre-less titles are refused everywhere.
  await assert.rejects(() => module.extractDetails("Fixture_Blocked"), /tagged "Mature"/);
  await assert.rejects(() => module.extractChapters("Fixture_Blocked"), /tagged "Mature"/);
  await assert.rejects(() => module.extractImages("https://ww3.mangafreak.me/Read1_Fixture_Blocked_3"), /tagged "Mature"/);
  await assert.rejects(() => module.extractDetails("Fixture_Nogenre"), /no readable genre/);
  await assert.rejects(() => module.extractImages("https://ww3.mangafreak.me/Read1_Fixture_Nogenre_3"), /no readable genre/);

  mode = "no-images";
  await assert.rejects(() => module.extractImages("https://ww3.mangafreak.me/Read1_Fixture_Alpha_4"), /no readable pages/i);
  mode = "partial-images";
  await assert.rejects(() => module.extractImages("https://ww3.mangafreak.me/Read1_Fixture_Alpha_5"), /2 of 3 pages/);
  mode = "truncated-chapters";
  await assert.rejects(() => module.extractChapters("Fixture_Trunc"), /incomplete/i);
  mode = "no-table-end";
  await assert.rejects(() => module.extractChapters("Fixture_Notable"), /truncated/i);
  mode = "challenge";
  await assert.rejects(() => module.searchResults("challenge-query", 1), /bot-check/i);
  mode = "empty";
  await assert.rejects(() => module.extractDetails("Fixture_Empty"), /empty response/i);
});

test("ReadManga parses search, listings, series-owned chapters and page images, and fails closed on adult genres", async () => {
  const dir = "modules/readmanga/fixtures";
  const fixtures = {
    search: await text(`${dir}/search.html`),
    empty: await text(`${dir}/empty.html`),
    details: await text(`${dir}/details.html`),
    adult: await text(`${dir}/details-adult.html`),
    nogenre: await text(`${dir}/details-nogenre.html`),
    chapter: await text(`${dir}/chapter.html`),
    expected: await json(`${dir}/expected.json`),
  };
  const manifest = await json("modules/readmanga/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["readmanga.cc", "bcdn.readmanga.cc"]);
  assert.equal(manifest.releaseTrack, "beta");
  let mode = "ok";
  const calls = [];
  const module = await loadModule("modules/readmanga/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(typeof url, "string");
      assert.equal(new URL(url).hostname, "readmanga.cc");
      assert.equal(method, "GET");
      assert.equal(options.responseClass, "html");
      calls.push(url);
      if (mode === "challenge") {
        return response("<html><head><title>Just a moment...</title></head><body>cf-browser-verification</body></html>", 403);
      }
      if (mode === "empty") return response("   ");
      if (mode === "no-images") return response("<html><body><div class=\"reader\"></div></body></html>");
      if (/\/browse/.test(url)) {
        if (url.includes("title=nothing") || url.includes("page=9")) return response(fixtures.empty);
        return response(fixtures.search);
      }
      if (/\/read\//.test(url)) return response(fixtures.chapter);
      if (url.endsWith("/manga/fixture-adult")) return response(fixtures.adult);
      if (url.endsWith("/manga/fixture-nogenre")) return response(fixtures.nogenre);
      if (url.endsWith("/manga/fixture-partial")) {
        // Read Latest points at a chapter the list does not contain.
        return response(fixtures.details.replace(/fixture-alpha/g, "fixture-partial").replace("chapter-4.5\"\n> Read Latest", "chapter-7\"\n> Read Latest"));
      }
      if (url.endsWith("/manga/fixture-alpha")) return response(fixtures.details);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));

  // Search keeps clean cards; Ecchi, Adult and genre-less cards are dropped.
  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(plain(search), fixtures.expected.search);
  assert.equal(search.items.some((item) => /ecchi|adult|nogenre/.test(item.id)), false);
  assert.deepEqual(plain(await module.searchResults("nothing", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("   ", 1)), { items: [], hasMore: false });
  assert.match(calls.at(-1), /^https:\/\/readmanga\.cc\/browse\?title=nothing$/);
  await module.searchResults("two words", 2);
  assert.equal(calls.at(-1), "https://readmanga.cc/browse?title=two+words&page=2");

  const popular = await module.searchResults("__feed:popular", 1);
  assert.deepEqual(plain(popular.items), fixtures.expected.search.items);
  assert.ok(calls.includes("https://readmanga.cc/browse/hot-manga"));
  assert.deepEqual(plain(await module.discoveryFeed("latest", 2)).items.length, 2);
  assert.ok(calls.includes("https://readmanga.cc/browse/latest-manga?page=2"));
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);

  assert.deepEqual(plain(await module.extractDetails(search.items[0].id)), fixtures.expected.details);
  const chapters = await module.extractChapters("https://readmanga.cc/manga/fixture-alpha");
  assert.deepEqual(plain(chapters), fixtures.expected.chapters);
  assert.equal(chapters.some((chapter) => /fixture-other/.test(chapter.id)), false, "other series' links are ignored");
  const pages = await module.extractImages(chapters[1].id);
  assert.deepEqual(plain(pages), fixtures.expected.images);
  assert.equal(pages.some((page) => /fixture-other|evil\.example/.test(page.url)), false);

  // An incomplete chapter list (Read Latest missing from it) is refused.
  await assert.rejects(() => module.extractChapters("https://readmanga.cc/manga/fixture-partial"), /incomplete/);

  await assert.rejects(() => module.extractChapters("https://readmanga.cc/manga/../evil"), /Invalid ReadManga series/);
  await assert.rejects(() => module.extractDetails("https://evil.example/manga/fixture-alpha"), /Invalid ReadManga series/);
  await assert.rejects(() => module.extractImages("https://readmanga.cc/manga/fixture-alpha"), /Invalid ReadManga chapter/);
  await assert.rejects(() => module.extractImages("https://readmanga.cc/read/fixture-alpha/chapter-x"), /Invalid ReadManga chapter/);

  // Content gate: tagged or genre-less titles are refused everywhere.
  await assert.rejects(() => module.extractDetails("https://readmanga.cc/manga/fixture-adult"), /tagged "Ecchi"/);
  await assert.rejects(() => module.extractChapters("https://readmanga.cc/manga/fixture-adult"), /tagged "Ecchi"/);
  await assert.rejects(() => module.extractImages("https://readmanga.cc/read/fixture-adult/chapter-1"), /tagged "Ecchi"/);
  await assert.rejects(() => module.extractDetails("https://readmanga.cc/manga/fixture-nogenre"), /genres could not be read/);
  await assert.rejects(() => module.extractImages("https://readmanga.cc/read/fixture-nogenre/chapter-1"), /genres could not be read/);

  const fresh = async () => loadModule("modules/readmanga/index.js", { fetchv2: async (url) => {
    if (mode === "challenge") return response("<title>Just a moment...</title>", 403);
    if (mode === "empty") return response("   ");
    if (/\/read\//.test(url)) return response("<html><body>no pictures</body></html>");
    return response(fixtures.details);
  } });
  mode = "no-images";
  await assert.rejects(async () => (await fresh()).extractImages("https://readmanga.cc/read/fixture-alpha/chapter-9"), /no readable pages/i);
  mode = "challenge";
  await assert.rejects(async () => (await fresh()).searchResults("challenge-query", 1), /bot-check/i);
  mode = "empty";
  await assert.rejects(async () => (await fresh()).extractDetails("https://readmanga.cc/manga/fixture-alpha"), /empty response/i);
});

test("The Anarchist Library parses OPDS search, listings, details and file resources, and excludes sexual content fail-closed", async () => {
  const dir = "modules/anarchist-library/fixtures";
  const fixtures = {
    search: await text(`${dir}/search.xml`),
    empty: await text(`${dir}/search-empty.xml`),
    latest: await text(`${dir}/latest.html`),
    details: await text(`${dir}/details.json`),
    blocked: await text(`${dir}/details-blocked.json`),
    malformed: await text(`${dir}/details-malformed.json`),
  };
  const manifest = await json("modules/anarchist-library/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["theanarchistlibrary.org"]);
  assert.equal(manifest.contentType, "publication");
  assert.equal(manifest.releaseTrack, "beta");
  assert.equal(manifest.version, "0.1.0");
  const calls = [];
  let mode = "ok";
  const make = () => loadModule("modules/anarchist-library/index.js", {
    ANARCHIST_LIBRARY_MIN_INTERVAL_MS: 0,
    fetchv2: async (url) => {
      calls.push(url);
      assert.equal(new URL(url).hostname, "theanarchistlibrary.org");
      if (mode === "challenge") return response("<html><title>Just a moment...</title></html>");
      if (mode === "missing") return response("nope", 404);
      if (url.includes("/opds/search")) return response(url.includes("nothing") ? fixtures.empty : fixtures.search);
      if (url.includes("/search?")) return response(fixtures.latest);
      if (url.endsWith("/blocked-text/json")) return response(fixtures.blocked);
      if (url.endsWith("/malformed-text/json")) return response(fixtures.malformed);
      if (url.endsWith("/json")) return response(fixtures.details);
      return response("unexpected", 500);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));
  let module = await make();

  const search = plain(await module.searchResults("mutual aid", 2));
  assert.deepEqual(search.items.map((item) => item.id), ["fixture-author-mutual-aid", "two-authors-joint-essay"]);
  assert.equal(search.hasMore, true);
  assert.equal(search.items[0].href, "https://theanarchistlibrary.org/library/fixture-author-mutual-aid");
  assert.equal(search.items[0].author, "Fixture Author");
  assert.equal(search.items[1].author, "First Author, Second Author");
  const searchURL = new URL(calls[0]);
  assert.equal(searchURL.pathname, "/opds/search");
  assert.equal(searchURL.searchParams.get("page"), "2");
  const sent = searchURL.searchParams.get("query");
  assert.match(sent, /^\(mutual aid\) AND NOT \(topic:sex OR topic:sexual\*/);
  assert.match(sent, /title:porn\*/);

  await module.searchResults('x) OR (topic:history" ', 1);
  const injected = new URL(calls[calls.length - 1]).searchParams.get("query");
  assert.match(injected, /^\(x OR topic history\) AND NOT \(/);
  await module.searchResults("", 1);
  assert.match(new URL(calls[calls.length - 1]).searchParams.get("query"), /^\(the OR and OR of OR a\) AND NOT \(/);

  assert.deepEqual(plain(await module.searchResults("nothing", 1)), { items: [], hasMore: false });

  const details = plain(await module.extractDetails("fixture-author-mutual-aid"));
  assert.equal(details.id, "fixture-author-mutual-aid");
  assert.equal(details.title, "Mutual Aid");
  assert.deepEqual(details.authors, ["Fixture Author", "Second Author"]);
  assert.deepEqual(details.genres, ["mutual aid", "evolution", "anarcho-communism"]);
  assert.equal(details.releaseDate, "1902");
  assert.equal(details.description, "A Factor of Evolution\n\nFixture Journal, 25 (1), pp. 1-10.\n\nDigitised by the archive.\nFree to share.");
  assert.equal((await module.extractDetails("https://theanarchistlibrary.org/library/fixture-author-mutual-aid.epub")).id, "fixture-author-mutual-aid");

  const resources = plain(await module.extractResources("fixture-author-mutual-aid"));
  assert.deepEqual(resources.map((resource) => resource.format), ["epub", "pdf"]);
  assert.equal(resources[0].url, "https://theanarchistlibrary.org/library/fixture-author-mutual-aid.epub");
  assert.equal(resources[1].url, "https://theanarchistlibrary.org/library/fixture-author-mutual-aid.pdf");
  assert.ok(resources.every((resource) => resource.headers.Referer === "https://theanarchistlibrary.org/library/fixture-author-mutual-aid"));

  const latest = plain(await module.discoveryFeed("latest", 1));
  assert.deepEqual(latest.items.map((item) => item.id), ["black-rose-the-platform-at-100", "laura-hall-indigenist-intersectionality"]);
  assert.equal(latest.items[0].title, "The Platform at 100: Voices & Interviews");
  assert.equal(latest.items[0].author, "Black Rose Anarchist Federation");
  assert.equal(latest.hasMore, true);
  const latestURL = new URL(calls[calls.length - 1]);
  assert.equal(latestURL.pathname, "/search");
  assert.equal(latestURL.searchParams.get("sort"), "pubdate_desc");
  const topic = plain(await module.discoveryFeed("anarchism", 1));
  assert.equal(topic.items.length, 2);
  assert.match(decodeURIComponent(calls[calls.length - 1]), /\(topic anarchism\) AND NOT/);
  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["latest", "anarchism", "history"]);
  assert.ok(home.sections.every((section) => section.items.length > 0));

  // Sexual content: refused at details and at file URLs, even for a harmless-looking title.
  await assert.rejects(() => module.extractDetails("blocked-text"), /sexual content is excluded/);
  await assert.rejects(() => module.extractResources("blocked-text"), /sexual content is excluded/);
  await assert.rejects(() => module.extractDetails("malformed-text"), /incomplete/);
  await assert.rejects(() => module.extractResources("malformed-text"), /incomplete/);
  await assert.rejects(() => module.extractDetails("../etc/passwd"), /Invalid Anarchist Library text identifier/);
  await assert.rejects(() => module.extractResources("https://example.com/x"), /Invalid Anarchist Library text identifier/);

  mode = "challenge";
  module = await make();
  await assert.rejects(() => module.searchResults("x", 1), /did not return an OPDS feed/);
  await assert.rejects(() => module.extractDetails("fixture-author-mutual-aid"), /unreadable text header/);
  mode = "missing";
  module = await make();
  await assert.rejects(() => module.extractDetails("fixture-author-mutual-aid"), /HTTP 404/);
});

test("Unglue.it lists only safe EPUB/PDF titles on allowed file hosts, falls back when search is busy, and fails closed", async () => {
  const fixtures = {
    feed: await text("modules/unglueit/fixtures/feed.xml"),
    last: await text("modules/unglueit/fixtures/feed-last.xml"),
    empty: await text("modules/unglueit/fixtures/empty.xml"),
    busy: await text("modules/unglueit/fixtures/busy.txt"),
    redirects: await json("modules/unglueit/fixtures/redirects.json"),
    expected: await json("modules/unglueit/fixtures/expected.json"),
  };
  const manifest = await json("modules/unglueit/manifest.json");
  assert.equal(manifest.contentType, "publication");
  assert.deepEqual(manifest.allowedHosts, [
    "unglue.it", "files.unglue.it", "archive.org", "*.archive.org",
    "github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com",
  ]);
  const requested = [];
  let overrides = {};
  const module = await loadModule("modules/unglueit/index.js", {
    // Skip the module's 1 request/second spacing inside tests.
    setTimeout: (callback) => { callback(); return 0; },
    fetchv2: async (url, headers, method, body, options) => {
      assert.equal(typeof url, "string");
      assert.equal(method, "GET");
      requested.push({ url, options });
      for (const [needle, reply] of Object.entries(overrides)) if (url.includes(needle)) return reply;
      if (url.startsWith("https://archive.org/download/dark")) return response("", 403, { "Content-Type": "text/html" });
      if (url.startsWith("https://archive.org/download/")) return response("", 302, { Location: "https://ia800000.us.archive.org/fixture.pdf" });
      if (url.startsWith("https://github.com/")) return response("", 302, { Location: "https://release-assets.githubusercontent.com/fixture" });
      const download = url.match(/\/download_ebook\/(\d+)\//);
      if (download) {
        assert.equal(options.followRedirects, false, "download probes must not follow redirects");
        const location = fixtures.redirects[download[1]];
        return location ? response("", 302, { Location: location }) : response("", 404);
      }
      if (/\/api\/opds\/s\.busy/.test(url) || /\/api\/opds\/kw\.busy/.test(url)) return response(fixtures.busy, 503);
      if (/\/api\/opds\/s\.fallback/.test(url)) return response(fixtures.busy, 503);
      if (/\/api\/opds\/s\.none/.test(url) || /\/api\/opds\/kw\.none/.test(url)) return response(fixtures.empty);
      if (url.includes("page=1")) return response(fixtures.last);
      if (/\/api\/opds\//.test(url)) return response(fixtures.feed);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));

  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(plain(search), fixtures.expected.search);
  assert.ok(requested[0].url.startsWith("https://unglue.it/api/opds/s.fixture/?order_by=popular&page=0"));
  // Hidden: OAPEN host, adult keyword, adult description, mobi-only, unknown publisher host.
  assert.deepEqual(plain(search.items.map((item) => item.id)), ["1001", "1005", "1006", "1009"]);
  assert.equal(search.items.some((item) => /oapen|Erotica|Mobi|Unknown|Quiet/.test(item.title)), false);
  // Google cover hosts are not allowed, so that item has no image.
  assert.equal("image" in search.items[1], false);
  assert.equal(search.items[0].image, "https://files.unglue.it/c1001-large.jpg");
  assert.equal(search.hasMore, true);

  const page2 = await module.searchResults("fixture", 2);
  assert.ok(requested.some((call) => call.url.includes("page=1")));
  assert.equal(page2.hasMore, false);

  const details = await module.extractDetails("1001");
  assert.deepEqual(plain(details), fixtures.expected.details);
  const resources = await module.extractResources("1006");
  assert.deepEqual(plain(resources), fixtures.expected.resources);
  assert.ok(resources.every((resource) => resource.url.startsWith("https://unglue.it/download_ebook/")));

  // Titles outside the host allowlist or flagged adult are refused by id too.
  assert.deepEqual(plain(await module.extractResources("1002")), []);
  await assert.rejects(() => module.extractDetails("1002"), /supported host/);
  await assert.rejects(() => module.extractDetails("1003"), /adult/);
  await assert.rejects(() => module.extractResources("1008"), /adult/);
  assert.deepEqual(plain(await module.extractResources("1004")), []);
  // A dark/removed Internet Archive item (403 one hop further) is only caught when opened.
  assert.deepEqual(plain(await module.extractResources("1009")), []);
  await assert.rejects(() => module.extractDetails("1009"), /supported host/);
  await assert.rejects(() => module.extractDetails("9999"), /not available/);
  await assert.rejects(() => module.extractDetails("../1001"), /Invalid Unglue.it work id/);
  await assert.rejects(() => module.extractResources("https://evil.example/work/1001/"), /Invalid Unglue.it work id/);

  // Busy title search falls back to the keyword facet, then to an empty result.
  const fallback = await module.searchResults("fallback query", 1);
  assert.ok(requested.some((call) => call.url.includes("/api/opds/kw.fallback%20query/")));
  // 1009 was proven dark by the details call above, so the cached verdict now hides it.
  assert.deepEqual(plain(fallback.items.map((item) => item.id)), ["1001", "1005", "1006"]);
  assert.deepEqual(plain(await module.searchResults("busy", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("none", 1)), { items: [], hasMore: false });
  // Query characters are stripped/encoded; nothing can escape the OPDS path.
  await module.searchResults("a/b?c#d'(e)", 1);
  assert.ok(requested.some((call) => call.url.includes("/api/opds/s.a%20b%20c%20d%27%28e%29/")));

  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);
  assert.ok(home.sections.every((section) => section.items.length > 0));
  assert.ok(requested.some((call) => call.url.includes("/api/opds/all/?order_by=newest")));
  const latest = await module.discoveryFeed("latest", 2);
  assert.equal(latest.hasMore, false);

  // Challenge pages, HTTP errors, malformed feeds and unprobeable files fail closed.
  overrides = { "/api/opds/s.error": response("", 500) };
  await assert.rejects(() => module.searchResults("error", 1), /HTTP 500/);
  overrides = { "/api/opds/s.challenge": response("<html><title>Just a moment...</title>challenge-platform</html>") };
  await assert.rejects(() => module.searchResults("challenge", 1), /bot-check/);
  overrides = { "/api/opds/s.garbage": response("<html>hello</html>") };
  await assert.rejects(() => module.searchResults("garbage", 1), /malformed/);
  const afterProbeFailure = await loadModule("modules/unglueit/index.js", {
    setTimeout: (callback) => { callback(); return 0; },
    fetchv2: async (url) => {
      if (url.includes("/download_ebook/9001/")) return response("", 500);
      if (url.includes("/download_ebook/")) return response("", 302, { location: "https://files.unglue.it/x.epub" });
      return response(fixtures.feed);
    },
  });
  const survivors = await afterProbeFailure.searchResults("fixture", 1);
  assert.equal(survivors.items.some((item) => item.id === "1001"), false, "an unprobeable file is hidden, not guessed");
  assert.ok(survivors.items.length > 0);
});

test("WEBTOON lists only non-mature Originals, scopes chapters to the series and returns Referer-bound page images", async () => {
  const dir = "modules/webtoons/fixtures";
  const fixtures = {
    listing: await text(`${dir}/search.html`),
    details: await text(`${dir}/details.html`),
    viewer: await text(`${dir}/chapter.html`),
  };
  const manifest = await json("modules/webtoons/manifest.json");
  for (const host of ["www.webtoons.com", "webtoon-phinf.pstatic.net", "swebtoon-phinf.pstatic.net"]) {
    assert.ok(manifest.allowedHosts.includes(host), host);
  }
  assert.ok(manifest.capabilities.includes("imageRequest"));
  const requests = [];
  let overrides = {};
  const make = () => loadModule("modules/webtoons/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url, headers) => {
      requests.push(url);
      assert.equal(headers.Referer, "https://www.webtoons.com/");
      assert.match(url, /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/, `not strict RFC 3986: ${url}`);
      assert.doesNotMatch(url, /\/search\?/, "the site's robots.txt disallows /search");
      for (const [needle, body] of Object.entries(overrides)) if (url.includes(needle)) return response(body);
      if (/\/viewer\?/.test(url)) return response(fixtures.viewer);
      if (/\/list\?title_no=9001/.test(url)) return response(fixtures.details);
      if (/\/genres\/|\/ranking\/|\/originals\//.test(url)) return response(fixtures.listing);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const module = await make();
  const series = "https://www.webtoons.com/en/romance/fixture-alpha/list?title_no=9001";

  // Mature (true), unrated (missing flag), Canvas and blocked-genre cards are dropped.
  const search = plain(await module.searchResults("fixture", 1));
  assert.deepEqual(search.items.map((item) => item.title), ["Fixture Alpha", "Fixture & Beta"]);
  assert.equal(search.items[0].id, series);
  // Covers use the Referer-free host.
  assert.equal(search.items[0].image, "https://swebtoon-phinf.pstatic.net/20260101_1/0000000000001aaaaa_JPEG/1)%20Thumb%20Alpha.jpg?type=q90");
  assert.deepEqual(plain(await module.searchResults("other author", 1)).items.map((item) => item.title), ["Fixture & Beta"]);
  assert.deepEqual(plain(await module.searchResults("nothing-matches-this", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("   ", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("mature", 1)).items, []);

  const details = plain(await module.extractDetails(series));
  assert.equal(details.title, "Fixture Alpha");
  assert.deepEqual(details.authors, ["Fixture Author", "Second Author"]);
  assert.deepEqual(details.genres, ["Romance"]);
  assert.equal(details.description, "A deterministic fixture summary & more.");
  assert.equal(details.status, "Ongoing");
  assert.equal(details.image, "https://swebtoon-phinf.pstatic.net/20260101_1/0000000000001aaaaa_JPEG/Thumb_Alpha.jpg?type=crop540_540");

  // Episodes 5-3 come from the list page, 2-1 from the reader's episode strip.
  const chapters = plain(await module.extractChapters(series));
  assert.deepEqual(chapters.map((chapter) => chapter.number), [5, 4, 3, 2, 1]);
  assert.deepEqual(chapters.map((chapter) => chapter.title), ["Episode 5", "Episode 4: Fish & Chips", "Episode 3", "Episode 2", "Episode 1: The Start"]);
  assert.equal(chapters[0].releaseDate, "2026-03-05");
  assert.equal(chapters[4].releaseDate, null);
  assert.ok(chapters.every((chapter) => /^https:\/\/www\.webtoons\.com\/en\/romance\/fixture-alpha\/episode-\d\/viewer\?title_no=9001&episode_no=\d$/.test(chapter.id)));

  // Page images: only the manifest's image hosts, each bound to the webtoons.com Referer.
  const pages = plain(await module.extractImages(chapters[4].id));
  assert.deepEqual(pages.map((page) => page.url), [
    "https://webtoon-phinf.pstatic.net/20260101_1/page1.jpg?type=q90",
    "https://webtoon-phinf.pstatic.net/20260101_1/page%202.jpg?type=q90",
    "https://webtoon-phinf.pstatic.net/20260101_1/page3.jpg?type=q90",
  ]);
  assert.ok(pages.every((page) => page.headers.Referer === "https://www.webtoons.com/"));

  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["popular", "trending", "latest"]);
  assert.ok(home.sections.every((section) => section.items.length === 2));
  assert.deepEqual(plain(await module.discoveryFeed("popular", 2)), { items: [], hasMore: false });
  assert.equal(plain(await module.discoveryFeed("genre-fantasy", 1)).items.length, 2);

  // Identifiers: foreign hosts, Canvas and other paths are rejected before any request.
  const before = requests.length;
  await assert.rejects(() => module.extractDetails("https://example.com/en/romance/x/list?title_no=1"), /Invalid WEBTOON/);
  await assert.rejects(() => module.extractDetails("https://www.webtoons.com/en/canvas/x/list?title_no=1"), /Invalid WEBTOON/);
  await assert.rejects(() => module.extractImages("https://www.webtoons.com/en/canvas/x/ep/viewer?title_no=1&episode_no=1"), /Invalid WEBTOON/);
  await assert.rejects(() => module.extractImages(series), /Invalid WEBTOON/);
  assert.equal(requests.length, before);

  // Fail closed: mature, unsuitable, unrated, Canvas flags and foreign pages all refuse the title.
  const refusals = [
    ["isMatureTitle: false", "isMatureTitle: true"],
    ["unsuitableForChildren : false", "unsuitableForChildren : true"],
    ["isChallenge : false", "isChallenge : true"],
  ];
  for (const [from, to] of refusals) {
    overrides = { "/list?title_no=9001": fixtures.details.replace(from, to) };
    await assert.rejects(async () => (await make()).extractDetails(series), /mature|unsuitable|Original/i, to);
    await assert.rejects(async () => (await make()).extractChapters(series), /mature|unsuitable|Original/i, to);
  }
  overrides = { "/list?title_no=9001": fixtures.details.replace(/unsuitableForChildren\s*:\s*false/, "") };
  await assert.rejects(async () => (await make()).extractDetails(series), /flag is missing/);
  overrides = { "/list?title_no=9001": fixtures.details.replace(/isMatureTitle:\s*false/, "") };
  await assert.rejects(async () => (await make()).extractDetails(series), /rating is missing/);
  overrides = { "/list?title_no=9001": fixtures.details.replace("g_romance\">Romance", "g_romance\">Adult Romance") };
  await assert.rejects(async () => (await make()).extractDetails(series), /genre/);
  overrides = { "/list?title_no=9001": fixtures.details.replace("titleNo: 9001, ageGradeNotice", "titleNo: 9999, ageGradeNotice").replace(/titleNo: 9001, isChallenge/, "titleNo: 9999, isChallenge") };
  await assert.rejects(async () => (await make()).extractDetails(series), /did not match/);

  const episode = chapters[4].id;
  for (const [from, to] of [["isMatureTitle: false", "isMatureTitle: true"], ["unsuitableForChildren: false", "unsuitableForChildren: true"], ["isChallenge: false", "isChallenge: true"]]) {
    overrides = { "/viewer?": fixtures.viewer.replace(from, to) };
    await assert.rejects(async () => (await make()).extractImages(episode), /mature|unsuitable|Original/i, to);
  }
  overrides = { "/viewer?": fixtures.viewer.replace(/isMatureTitle: false,\s*/, "") };
  await assert.rejects(async () => (await make()).extractImages(episode), /rating is missing/);
  overrides = { "/viewer?": fixtures.viewer.replace("titleNo: 9001,\n    episodeNo", "titleNo: 777,\n    episodeNo") };
  await assert.rejects(async () => (await make()).extractImages(episode), /did not identify the selected title/);
  overrides = { "/viewer?": fixtures.viewer.replace("episodeNo: 1,", "episodeNo: 3,") };
  await assert.rejects(async () => (await make()).extractImages(episode), /did not match the requested episode/);
  overrides = { "/viewer?": fixtures.viewer.replace(/<img[^>]*class="_images"[^>]*>/g, "") };
  await assert.rejects(async () => (await make()).extractImages(episode), /no readable pages/);

  // Listings with no readable rating flag are refused instead of listed unfiltered.
  overrides = { "/ranking/popular": fixtures.listing.replace(/data-title-unsuitable-for-children=/g, "data-other=") };
  await assert.rejects(async () => (await make()).discoveryFeed("popular", 1), /not recognised|could not be read/);

  // Locked episodes (lock/paid/coin/pass markers) are never listed.
  const locked = fixtures.details.replace(
    'id="episode_4" data-episode-no="4">',
    'id="episode_4" data-episode-no="4"><span class="ico_lock">locked</span>',
  );
  overrides = { "/list?title_no=9001": locked };
  const unlocked = plain(await (await make()).extractChapters(series));
  assert.deepEqual(unlocked.map((chapter) => chapter.number), [5, 3, 2, 1]);

  // Challenge pages and empty bodies are failures.
  overrides = { "/list?title_no=9001": '<html><head><title>Just a moment...</title></head><body>cf-challenge</body></html>' };
  await assert.rejects(async () => (await make()).extractDetails(series), /bot-check/);
  overrides = { "/list?title_no=9001": "" };
  await assert.rejects(async () => (await make()).extractDetails(series), /empty response/);
});

test("ReadNovelFull hides adult titles in listings, details, chapters and text, and reads the selected title only", async () => {
  const dir = "modules/readnovelfull/fixtures";
  const fx = {
    search: await text(`${dir}/search.html`),
    empty: await text(`${dir}/search-empty.html`),
    details: await text(`${dir}/details.html`),
    unsafe: await text(`${dir}/details-unsafe.html`),
    sequel: await text(`${dir}/details-sequel.html`),
    noGenre: await text(`${dir}/details-nogenre.html`),
    chapters: await text(`${dir}/chapters.html`),
    chapter: await text(`${dir}/chapter.html`),
    locked: await text(`${dir}/chapter-locked.html`),
    versioned: await text(`${dir}/details-versioned.html`),
    versionedChapters: await text(`${dir}/chapters-versioned.html`),
  };
  const manifest = await json("modules/readnovelfull/manifest.json");
  assert.equal(manifest.contentType, "text");
  assert.ok(manifest.allowedHosts.includes("*.readnovelfull.com"));
  const calls = [];
  const module = await loadModule("modules/readnovelfull/index.js", {
    fetchv2: async (url, headers, method, body, options) => {
      calls.push(url);
      assert.equal(method, "GET");
      assert.equal(body, null);
      assert.equal(new URL(url).protocol, "https:");
      assert.ok(/(^|\.)readnovelfull\.com$/.test(new URL(url).hostname));
      assert.equal(options.followRedirects, true);
      if (url.includes("keyword=zzz")) return response(fx.empty);
      if (url.includes("/novel-list/")) return response(fx.search);
      if (url.endsWith("/fixture-chronicle.html")) return response(fx.details);
      if (url.endsWith("/fixture-adult.html")) return response(fx.unsafe);
      if (url.endsWith("/fixture-sequel.html")) return response(fx.sequel);
      if (url.endsWith("/mystery.html")) return response(fx.noGenre);
      if (url.endsWith("/fixture-versioned-v1.html")) return response(fx.versioned);
      if (url.endsWith("/ajax/chapter-archive?novelId=80")) return response(fx.versionedChapters);
      if (url.endsWith("/fixture-versioned/chapter-2.html")) return response(fx.chapter);
      if (url.endsWith("/ajax/chapter-archive?novelId=77")) return response(fx.chapters);
      if (url.endsWith("/fixture-chronicle/chapter-1-t1.html")) return response(fx.chapter);
      if (url.endsWith("/fixture-sequel/chapter-1-t1.html")) return response(fx.locked);
      throw new Error(`Unexpected ReadNovelFull URL: ${url}`);
    },
  });

  const search = await module.searchResults("fixture", 1);
  assert.deepEqual([...search.items.map((item) => item.id)], ["fixture-chronicle", "fixture-sequel"]);
  assert.equal(search.hasMore, true);
  assert.equal(search.items[0].image, "https://img.readnovelfull.com/thumb/t-300x439/fixture-chronicle-1.jpg");
  assert.equal((await module.searchResults("zzz", 1)).items.length, 0);
  assert.equal((await module.searchResults("milf stories", 1)).items.length, 0, "explicit queries are refused");
  const home = await module.discoveryHome();
  assert.deepEqual([...home.sections.map((s) => s.id)], ["popular", "latest"]);
  assert.ok(home.sections.every((s) => !s.items.some((item) => item.id === "fixture-adult")));
  assert.ok((await module.discoveryFeed("hot", 2)).items.length > 0);

  const details = await module.extractDetails("fixture-chronicle");
  assert.equal(details.title, "Fixture Chronicle");
  assert.equal(details.author, "Some Author");
  assert.deepEqual([...details.genres], ["Fantasy", "Xuanhuan"]);
  assert.equal(details.chapterCount, 3);
  await assert.rejects(() => module.extractDetails("fixture-adult"), /safety filter/);
  await assert.rejects(() => module.extractChapters("fixture-adult"), /safety filter/);
  await assert.rejects(() => module.extractText("fixture-adult/chapter-1-x"), /safety filter/);
  await assert.rejects(() => module.extractDetails("mystery"), /safety filter/, "unknown genres fail closed");
  await assert.rejects(() => module.extractDetails("https://evil.example/x"), /Invalid/);

  const chapters = await module.extractChapters("fixture-chronicle");
  assert.deepEqual([...chapters.map((c) => c.id)], ["fixture-chronicle/chapter-1-t1", "fixture-chronicle/chapter-2-t2", "fixture-chronicle/chapter-3-t3"]);
  assert.equal(chapters[0].href, "https://readnovelfull.com/fixture-chronicle/chapter-1-t1.html");
  assert.equal(chapters[1].number, 2);

  const chapter = await module.extractText(chapters[0].id);
  assert.equal(chapter.title, "Chapter 1, The Start");
  assert.ok(chapter.content.includes("reading every word with care & patience."));
  assert.ok(!chapter.content.includes("ads()"));
  assert.ok(!/<\w/.test(chapter.content));
  const versioned = await module.extractChapters("fixture-versioned-v1");
  assert.deepEqual([...versioned.map((c) => c.id)], ["fixture-versioned-v1/fixture-versioned/chapter-1", "fixture-versioned-v1/fixture-versioned/chapter-2"]);
  assert.ok((await module.extractText(versioned[1].id)).content.length > 200);
  assert.ok((await module.extractText(versioned[1].href)).content.length > 200, "chapter URLs resolve through the owning title");
  await assert.rejects(() => module.extractText("fixture-versioned-v1/other-book/chapter-2"), /Invalid/);
  await assert.rejects(() => module.extractText("fixture-sequel/chapter-1-t1"), /empty or incomplete|locked/);
  await assert.rejects(() => module.extractText("https://evil.example/a/chapter-1"), /Invalid/);
});

test("SushiScan parses search, details, chapters and reader images behind the adult gate", async () => {
  const dir = "modules/sushiscan/fixtures";
  const fx = {};
  for (const name of ["search", "catalogue", "search-empty", "details", "details-ecchi", "details-nogenre", "details-novel", "details-empty", "chapter", "chapter-noimages", "chapter-noowner", "blocked-challenge"]) {
    fx[name] = await text(`${dir}/${name}.html`);
  }
  const manifest = await json("modules/sushiscan/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["sushiscan.net", "*.sushiscan.net"]);
  assert.equal(manifest.language, "fr");
  assert.equal(manifest.contentType, "pageImages");
  assert.ok(manifest.limits.timeoutMilliseconds <= 30000);
  const requests = [];
  const make = (overrides = {}) => loadModule("modules/sushiscan/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url, headers) => {
      requests.push(url);
      assert.equal(headers.Referer, "https://sushiscan.net/");
      assert.match(url, /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/, `not strict RFC 3986: ${url}`);
      for (const [pattern, body] of Object.entries(overrides)) if (new RegExp(pattern).test(url)) return response(body);
      if (/\/catalogue\/\?order=/.test(url)) return response(fx.catalogue);
      if (url.includes("?s=zzz")) return response(fx["search-empty"]);
      if (url.includes("?s=fixture")) return response(fx.search);
      if (url.endsWith("/catalogue/fixture-alpha/") || url.endsWith("/catalogue/fixture-beta/")) return response(fx.details);
      if (url.endsWith("/catalogue/fixture-ecchi/")) return response(fx["details-ecchi"]);
      if (url.endsWith("/catalogue/fixture-nogenre/")) return response(fx["details-nogenre"]);
      if (url.endsWith("/fixture-alpha-chapitre-3/")) return response(fx.chapter);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const module = await make();

  // Listings need no blocklist crawl: snapshot-blocked, wrong-type and
  // adult-named cards are dropped without a request; snapshot-safe cards pass;
  // unknown cards are checked on their title page (Ecchi and no-genre dropped).
  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(plain(search.items.map((item) => item.id)), [
    "https://sushiscan.net/catalogue/one-piece/",
    "https://sushiscan.net/catalogue/fixture-beta/",
  ]);
  assert.equal(search.items[1].title, "Fixture & Beta");
  assert.equal(search.items[0].image, "https://sushiscan.net/wp-content/uploads/one-piece.jpg?ver=1");
  assert.equal(search.hasMore, true);
  assert.deepEqual(requests.filter((url) => url.includes("/catalogue/")), [
    "https://sushiscan.net/catalogue/fixture-beta/",
    "https://sushiscan.net/catalogue/fixture-ecchi/",
    "https://sushiscan.net/catalogue/fixture-nogenre/",
  ]);
  assert.ok(requests.some((url) => url.endsWith("/?s=fixture")));
  assert.deepEqual(plain(await module.searchResults("zzz", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("   ", 1)), { items: [], hasMore: false });

  const details = await module.extractDetails("https://sushiscan.net/catalogue/fixture-alpha/");
  assert.equal(details.title, "Fixture Alpha");
  assert.equal(details.author, "Auteur Test");
  assert.deepEqual(plain(details.genres), ["Aventure", "Fantastique"]);
  assert.equal(details.status, "En Cours");
  assert.equal(details.type, "Manga");
  assert.equal(details.description, "Un r\u00e9sum\u00e9 de test.\nDeuxi\u00e8me ligne & fin.");

  const chapters = await module.extractChapters("https://sushiscan.net/catalogue/fixture-alpha/");
  assert.deepEqual(plain(chapters.map((chapter) => [chapter.title, chapter.number, chapter.releaseDate, chapter.language])), [
    ["Chapitre 3", 3, "2025-09-17", "fr"],
    ["Chapitre 2", 2, "2025-06-30", "fr"],
    ["Chapitre 1", 1, "2025-02-14", "fr"],
    ["Volume 1", 1, "2020-12-01", "fr"],
  ]);
  assert.equal(chapters[0].id, "https://sushiscan.net/fixture-alpha-chapitre-3/");

  const pages = await module.extractImages(chapters[0].id);
  assert.deepEqual(plain(pages.map((page) => page.url)), [
    "https://c.sushiscan.net/wp-content/uploads95/FixtureAlpha-01.webp",
    "https://c.sushiscan.net/wp-content/uploads95/FixtureAlpha-02.webp",
    "https://c.sushiscan.net/wp-content/uploads95/FixtureAlpha-03.webp",
  ]);
  assert.equal(pages[0].headers.Referer, "https://sushiscan.net/");

  const before = requests.length;
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);
  assert.equal(requests.length - before, 2, "cold home is two listing requests (no blocklist crawl)");
  assert.ok(requests.some((url) => url.endsWith("/catalogue/?order=popular")));
  assert.ok(requests.some((url) => url.endsWith("/catalogue/?order=update")));
  assert.equal((await module.discoveryFeed("latest", 1)).hasMore, true);
  assert.equal((await module.discoveryFeed("latest", 2)).hasMore, false);
  assert.ok(requests.some((url) => url.endsWith("/catalogue/?order=update&page=2")));

  await assert.rejects(() => module.extractDetails("https://example.com/catalogue/x/"), /Invalid SushiScan/);
  await assert.rejects(() => module.extractImages("https://sushiscan.net/catalogue/fixture-alpha/"), /Invalid SushiScan/);
  await assert.rejects(() => module.extractImages("https://example.com/fixture-alpha-chapitre-3/"), /Invalid SushiScan/);
});

test("SushiScan refuses adult titles everywhere and fails closed when metadata cannot be read", async () => {
  const dir = "modules/sushiscan/fixtures";
  const read = async (name) => text(`${dir}/${name}.html`);
  const fx = { search: await read("search"), details: await read("details"), chapter: await read("chapter"), challenge: await read("blocked-challenge") };
  const make = (detailsBody, extra = {}) => loadModule("modules/sushiscan/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url) => {
      for (const [pattern, body] of Object.entries(extra)) if (new RegExp(pattern).test(url)) return typeof body === "object" ? body : response(body);
      if (url.includes("?s=")) return response(fx.search);
      if (url.endsWith("/catalogue/fixture-alpha/")) return response(detailsBody);
      if (url.includes("-chapitre-")) return response(fx.chapter);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const series = "https://sushiscan.net/catalogue/fixture-alpha/";
  const chapterURL = "https://sushiscan.net/fixture-alpha-chapitre-3/";
  for (const [name, variant, reason] of [
    ["ecchi", "details-ecchi", /Ecchi/],
    ["no genre", "details-nogenre", /genres could not be read/],
    ["novel type", "details-novel", /not a readable comic type/],
  ]) {
    const module = await make(await read(variant));
    await assert.rejects(() => module.extractDetails(series), reason, name);
    await assert.rejects(() => module.extractChapters(series), reason, name);
    await assert.rejects(() => module.extractImages(chapterURL), reason, name);
  }

  // Unknown titles whose page cannot be read are hidden, and lookups are bounded.
  const unreadable = await make(fx.details, { "/catalogue/fixture-beta/": { ok: false, status: 500, body: "no" } });
  assert.deepEqual(JSON.parse(JSON.stringify((await unreadable.searchResults("fixture", 1)).items.map((item) => item.title))), ["One Piece"]);

  // Chapter pages without a series link or without images are refused.
  const noOwner = await make(fx.details, { "-chapitre-": await read("chapter-noowner") });
  await assert.rejects(() => noOwner.extractImages(chapterURL), /did not identify its series/);
  const noImages = await make(fx.details, { "-chapitre-": await read("chapter-noimages") });
  await assert.rejects(() => noImages.extractImages(chapterURL), /no readable pages/);
  const noChapters = await make(await read("details-empty"));
  await assert.rejects(() => noChapters.extractChapters(series), /no chapters/);

  // Challenge pages, empty bodies and HTTP errors throw.
  await assert.rejects(async () => (await make(fx.challenge)).extractDetails(series), /bot-check/);
  await assert.rejects(async () => (await make("")).extractDetails(series), /empty response/);
  const failing = await make(fx.details, { "catalogue/fixture-alpha": { ok: false, status: 403, body: "no" } });
  await assert.rejects(() => failing.extractDetails(series), /HTTP 403/);
});

test("Azora Manga hides adult/unknown/novel titles, never serves paid chapters, and binds chapters to their series", async () => {
  const dir = "modules/azora-manga/fixtures";
  const read = (name) => text(`${dir}/${name}`);
  const fx = {
    search: await read("search.json"),
    details: await read("details.html"),
    adult: await read("details-adult.html"),
    rated: await read("details-rated.html"),
    chapter: await read("chapter.html"),
    otherSeries: await read("chapter-other-series.html"),
    protectedChapter: await read("chapter-protected.html"),
  };
  const manifest = await json("modules/azora-manga/manifest.json");
  assert.deepEqual(manifest.allowedHosts.slice().sort(), ["azorafly.com", "storage.azorafly.com"]);
  assert.equal(manifest.language, "ar");
  const series = "https://azorafly.com/series/fixture-alpha";
  const make = async (pages = {}) => {
    const seen = [];
    const context = await loadModule("modules/azora-manga/index.js", {
      fetchv2: async (url, headers) => {
        seen.push({ url, headers });
        const parsed = new URL(url);
        assert.equal(parsed.hostname, "azorafly.com");
        if (parsed.pathname === "/api/query") return response(pages.search ?? fx.search);
        if (/^\/series\/fixture-adult\/?$/.test(parsed.pathname)) return response(fx.adult);
        if (/^\/series\/fixture-alpha\/chapter-\d+$/.test(parsed.pathname)) return response(pages.chapter ?? fx.chapter);
        if (/^\/series\/fixture-alpha\/?$/.test(parsed.pathname)) return response(pages.details ?? fx.details);
        return response("not found", 404);
      },
    });
    return { module: context.SynthetiqModule, seen };
  };

  // Listing: only the clean image-type titles survive (adult tag, ecchi tag, no genres, novel, no chapters, explicit title).
  const { module, seen } = await make();
  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(JSON.parse(JSON.stringify(search.items.map((item) => item.title))), ["Fixture Alpha", "Fixture & Beta"]);
  assert.equal(search.hasMore, true);
  assert.equal(search.items[0].id, series);
  assert.equal(search.items[0].image, "https://storage.azorafly.com/upload/series/featured/aaa/alpha.jpg");
  assert.equal(search.items[1].image, undefined, "covers outside the CDN host are dropped");
  assert.ok(search.items[1].genres.includes("حريم عكسي"));
  assert.ok(seen[0].url.startsWith("https://azorafly.com/api/query?"));
  assert.match(seen[0].url, /searchTerm=fixture/);
  assert.match(seen[0].url, /seriesType=MANHWA%2CMANGA%2CMANHUA/);
  const home = await module.discoveryHome();
  assert.deepEqual(JSON.parse(JSON.stringify(home.sections.map((section) => section.id))), ["popular", "latest"]);
  assert.ok(seen.some((entry) => /orderBy=totalViews/.test(entry.url)));
  assert.ok(seen.some((entry) => /orderBy=lastChapterAddedAt/.test(entry.url)));

  // Details.
  const details = await module.extractDetails(series);
  assert.equal(details.title, "Fixture Alpha");
  assert.equal(details.description, "ملخص الحبكة & أكثر.\nسطر ثان.");
  assert.deepEqual(JSON.parse(JSON.stringify(details.authors)), ["Fixture Author", "Fixture Artist"]);
  assert.equal(details.status, "Ongoing");

  // Chapters: coin-locked, short-link-locked and permanently locked chapters are never listed.
  const chapters = await module.extractChapters(series);
  assert.deepEqual(JSON.parse(JSON.stringify(chapters.map((chapter) => chapter.number))), [1, 2]);
  assert.ok(chapters.every((chapter) => chapter.id.startsWith(`${series}/chapter-`) && chapter.language === "ar"));
  assert.equal(chapters.some((chapter) => "_slug" in chapter || "_sourceIDs" in chapter), false);

  // Images: ordered by the site's order field, with the app Referer, and never for locked chapters.
  const pages = await module.extractImages(`${series}/chapter-1`);
  assert.deepEqual(JSON.parse(JSON.stringify(pages.map((page) => page.url))), [
    "https://storage.azorafly.com/upload/series/fixture-alpha/uuid/page-0001.jpg",
    "https://storage.azorafly.com/upload/series/fixture-alpha/uuid/page-0002.jpg",
    "https://storage.azorafly.com/upload/series/fixture-alpha/uuid/page-0003.jpg",
  ]);
  assert.equal(pages[0].headers.Referer, "https://azorafly.com/");
  for (const locked of ["chapter-3", "chapter-4", "chapter-5", "chapter-99"]) {
    await assert.rejects(() => module.extractImages(`${series}/${locked}`), /locked|paid|does not belong/, locked);
  }

  // Ownership and safety re-checks.
  await assert.rejects(() => module.extractImages("https://azorafly.com/series/fixture-adult/chapter-1"), /not available/);
  await assert.rejects(() => module.extractDetails("https://azorafly.com/series/fixture-adult"), /not available/);
  await assert.rejects(() => module.extractChapters("https://azorafly.com/series/fixture-adult"), /not available/);
  await assert.rejects(() => module.extractDetails("https://example.com/series/fixture-alpha"), /outside the source host/);
  await assert.rejects(() => module.extractDetails("https://azorafly.com/series/fixture-alpha/chapter-1"), /Invalid Azora Manga series/);
  await assert.rejects(() => module.extractImages(series), /Invalid Azora Manga chapter/);
  const other = await make({ chapter: fx.otherSeries });
  await assert.rejects(() => other.module.extractImages(`${series}/chapter-1`), /different series/);
  const protectedFetch = await make({ chapter: fx.protectedChapter });
  await assert.rejects(() => protectedFetch.module.extractImages(`${series}/chapter-1`), /authenticated fetch/);
  const rated = await make({ details: fx.rated });
  await assert.rejects(() => rated.module.extractDetails(series), /not available/);

  // Challenge pages, empty bodies and HTTP errors throw.
  await assert.rejects(async () => (await make({ details: "<title>Just a moment...</title>" })).module.extractDetails(series), /challenge/);
  await assert.rejects(async () => (await make({ details: "" })).module.extractDetails(series), /empty response/);
  const failing = await loadModule("modules/azora-manga/index.js", { fetchv2: async () => response("no", 403) });
  await assert.rejects(() => failing.SynthetiqModule.extractDetails(series), /HTTP 403/);
});

test("Vortex Scans parses the JSON listing, series pages, public chapters and page images behind the adult gate", async () => {
  const dir = "modules/vortex-scans/fixtures";
  const fx = {
    search: await text(`${dir}/search.json`),
    details: await text(`${dir}/details.html`),
    chapter: await text(`${dir}/chapter.html`),
  };
  const requests = [];
  const module = await loadModule("modules/vortex-scans/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url, headers) => {
      requests.push({ url, headers });
      assert.match(url, /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/, `not strict RFC 3986: ${url}`);
      assert.equal(headers["User-Agent"], undefined);
      if (url.includes("/api/query?") && url.includes("searchTerm=zzzz")) return response('{"posts":[],"totalCount":0}');
      if (url.includes("/api/query?")) return response(fx.search);
      if (/\/series\/fixture-alpha\/chapter-5$/.test(url)) return response(fx.chapter);
      if (/\/series\/fixture-alpha$/.test(url)) return response(fx.details);
      // Unknown listed series get a live safety check on their own page.
      if (/\/series\/fixture-[^/]+$/.test(url)) return response(fx.details.split("fixture-alpha").join(decodeURIComponent(url.split("/").pop())));
      throw new Error(`unexpected request ${url}`);
    },
  });
  const manifest = await json("modules/vortex-scans/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["vortexscans.org", "storage.vortexscans.org"]);

  const search = await module.searchResults("fixture", 1);
  assert.deepEqual([...search.items.map((item) => item.title)], ["Fixture Alpha", "Fixture Beta & Co", "Fixture Foreign Cover"]);
  assert.equal(search.items[1].id, "https://vortexscans.org/series/fixture-beta%27s-tale");
  assert.equal(search.items[1].image, "https://storage.vortexscans.org/upload/2025/05/09/cover_1.webp");
  assert.equal(search.items[2].image, undefined);
  assert.equal(search.hasMore, false);
  assert.equal((await module.searchResults("zzzz", 1)).items.length, 0);
  assert.deepEqual([...(await module.searchResults({ text: "x", tags: ["Fantasy"] }, 1)).items.map((item) => item.title)], ["Fixture Alpha"]);
  const home = await module.discoveryHome();
  assert.deepEqual([...home.sections.map((section) => section.id)], ["popular", "latest"]);
  assert.ok(requests.some((r) => r.url.includes("orderBy=rating")) && requests.some((r) => r.url.includes("orderBy=latest")));
  assert.equal((await module.discoveryFeed("latest", 1)).items.length, 3);

  const series = "https://vortexscans.org/series/fixture-alpha";
  const details = await module.extractDetails(series);
  assert.equal(details.title, "Fixture Alpha");
  assert.match(details.description, /returns/);
  assert.deepEqual([...details.genres], ["Action", "Fantasy"]);
  assert.equal(details.author, "Fixture Author, Fixture Artist");

  const chapters = await module.extractChapters(series);
  // chapter-4 is coin-locked, chapter-3 has a future unlock date, chapter-0 carries a price: none are listed.
  assert.deepEqual([...chapters.map((chapter) => chapter.number)], [1, 2, 5]);
  assert.equal(chapters[0].title, "Chapter 1");
  assert.ok(chapters.every((chapter) => !/null|undefined/.test(chapter.title)));
  // Two records share the slug of chapter 2 (a re-upload the site's reader cannot address separately): listed once.
  assert.equal(new Set(chapters.map((chapter) => chapter.id)).size, chapters.length);
  assert.equal(chapters[1].title, "Chapter 2 - The Gate {open}");
  assert.ok(chapters.every((chapter) => chapter.id.startsWith(`${series}/chapter-`) && chapter.language === "en"));

  const pages = await module.extractImages(chapters[2].id);
  assert.equal(pages.length, 3);
  // An apostrophe in the image path is percent-encoded instead of refusing the chapter.
  assert.equal(pages[1].url, "https://storage.vortexscans.org/upload/series/fixture-alpha-folder/aaaa-bbbb/page-0002_0001_it%27s-1.webp");
  assert.ok(pages.every((page) => /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/.test(page.url) && !page.url.includes("'")));
  assert.ok(pages.every((page) => page.url.startsWith("https://storage.vortexscans.org/upload/series/") && page.headers.Referer === "https://vortexscans.org/"));
});

test("Vortex Scans hides reviewed non-safe series and limits live checks for unknown ones", async () => {
  const details = await text("modules/vortex-scans/fixtures/details.html");
  const card = (slug) => ({ id: 1, slug, postTitle: slug, featuredImage: null, isNovel: false, seriesType: "MANHWA", seriesStatus: "ONGOING", genres: [{ name: "Action" }], chapters: [] });
  const slugs = ["absolute-domination", "solo-leveling", ...Array.from({ length: 8 }, (_, n) => `fixture-new-${n}`)];
  let seriesFetches = 0;
  const module = await loadModule("modules/vortex-scans/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url) => {
      if (url.includes("/api/query?")) return response(JSON.stringify({ posts: slugs.map(card), totalCount: 10 }));
      seriesFetches += 1;
      return response(details.split("fixture-alpha").join(decodeURIComponent(url.split("/").pop())));
    },
  });
  const result = await module.discoveryFeed("popular", 1);
  const titles = [...result.items.map((item) => item.title)];
  assert.ok(!titles.includes("absolute-domination"), "reviewed non-safe series must be hidden");
  assert.ok(titles.includes("solo-leveling"), "reviewed clean series is listed without a fetch");
  assert.equal(seriesFetches, 5);
  assert.equal(titles.length, 6);
});

test("Vortex Scans refuses adult, untagged, locked and foreign content (fail closed)", async () => {
  const dir = "modules/vortex-scans/fixtures";
  const details = await text(`${dir}/details.html`);
  const chapter = await text(`${dir}/chapter.html`);
  const lockedChapter = await text(`${dir}/chapter-locked.html`);
  const edit = (html, from, to) => html.split(from).join(to);
  const make = (variant) => loadModule("modules/vortex-scans/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url) => {
      if (/\/chapter-5$/.test(url)) {
        if (variant === "locked-page") return response(lockedChapter);
        if (variant === "other-series") return response(edit(chapter, 'mangaslug:"fixture-alpha"', 'mangaslug:"someone-else"'));
        if (variant === "other-chapter") return response(edit(chapter, 'chapterslug:"chapter-5"', 'chapterslug:"chapter-6"'));
        if (variant === "foreign-image") return response(edit(chapter, "https://storage.vortexscans.org/upload/series/fixture-alpha-folder/aaaa-bbbb/page-0002", "https://evil.example/upload/series/x/page-0002"));
        if (variant === "gap") return response(edit(chapter, "order:1,", "order:7,"));
        if (variant === "no-images") return response(edit(chapter, "publicImages:$R[72]=[", "publicImages:$R[72]=[]//"));
        return response(chapter);
      }
      if (variant === "mature") return response(edit(details, 'name:"Action"', 'name:"Mature"'));
      if (variant === "harem") return response(edit(details, 'name:"Action"', 'name:"Harem"'));
      if (variant === "ecchi") return response(edit(details, 'name:"Fantasy"', 'name:"Ecchi"'));
      if (variant === "rated") return response(edit(details, 'contentRating:"safe"', 'contentRating:"suggestive"'));
      if (variant === "untagged") return response(details.replace(/genres:\$R\[69\]=\[[^\]]*\]/, "genres:$R[69]=[]"));
      if (variant === "novel") return response(edit(details, "isNovel:!1,featuredImage", "isNovel:!0,featuredImage"));
      if (variant === "wrong-slug") return response(edit(details, 'id:1,slug:"fixture-alpha"', 'id:1,slug:"other"'));
      if (variant === "short-list") return response(edit(details, "chapters:7,covers", "chapters:8,covers"));
      if (variant === "dup-locked") return response(details.replace(/(\$R\[207\]=\{[\s\S]*?)isLocked:!1/, "$1isLocked:!0"));
      if (variant === "all-locked") return response(edit(details, "isLocked:!1", "isLocked:!0"));
      if (variant === "challenge") return response("<html><title>Just a moment...</title></html>");
      return response(details);
    },
  });
  const series = "https://vortexscans.org/series/fixture-alpha";
  const chapterURL = `${series}/chapter-5`;
  for (const variant of ["mature", "harem", "ecchi", "rated", "untagged", "novel"]) {
    await assert.rejects(async () => (await make(variant)).extractDetails(series), /not available/, variant);
    await assert.rejects(async () => (await make(variant)).extractChapters(series), /not available/, variant);
    await assert.rejects(async () => (await make(variant)).extractImages(chapterURL), /not available/, variant);
  }
  await assert.rejects(async () => (await make("wrong-slug")).extractDetails(series), /different series/);
  await assert.rejects(async () => (await make("short-list")).extractChapters(series), /incomplete/);
  // If any record behind a shared slug is locked, the slug is never listed or served.
  assert.deepEqual([...(await (await make("dup-locked")).extractChapters(series)).map((chapter) => chapter.number)], [1, 5]);
  await assert.rejects(async () => (await make("dup-locked")).extractImages(`${series}/chapter-2`), /not a public chapter/);
  await assert.rejects(async () => (await make("all-locked")).extractChapters(series), /no public chapters/);
  await assert.rejects(async () => (await make("challenge")).extractDetails(series), /challenge/);
  // A locked chapter (4), a timed chapter (3) and a priced chapter (0) are refused before any page request.
  for (const locked of ["chapter-4", "chapter-3", "chapter-0", "chapter-9"]) {
    await assert.rejects(async () => (await make("ok")).extractImages(`${series}/${locked}`), /not a public chapter/, locked);
  }
  await assert.rejects(async () => (await make("locked-page")).extractImages(chapterURL), /locked/);
  await assert.rejects(async () => (await make("other-series")).extractImages(chapterURL), /different chapter/);
  await assert.rejects(async () => (await make("other-chapter")).extractImages(chapterURL), /different chapter/);
  await assert.rejects(async () => (await make("foreign-image")).extractImages(chapterURL), /invalid or duplicate/);
  await assert.rejects(async () => (await make("gap")).extractImages(chapterURL), /incomplete/);
  await assert.rejects(async () => (await make("no-images")).extractImages(chapterURL), /no readable page images/);
  await assert.rejects(async () => (await make("ok")).extractDetails("https://evil.example/series/fixture-alpha"), /outside the source host/);
  await assert.rejects(async () => (await make("ok")).extractImages(series), /Invalid Vortex Scans chapter/);
  await assert.rejects(async () => (await make("ok")).extractDetails(`${series}/chapter-5`), /Invalid Vortex Scans series/);
});

test("Flame Comics reads page JSON, hides adult/unreadable series, and binds chapters to their series", async () => {
  const dir = "modules/flame-comics/fixtures";
  const read = (name) => text(`${dir}/${name}`);
  const manifest = await json("modules/flame-comics/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["flamecomics.xyz", "cdn.flamecomics.xyz"]);
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const make = async (overrides = {}) => {
    const seen = [];
    const files = {
      "/browse": "search.html",
      "/": "home.html",
      "/series/11": "details.html",
      "/series/14": "details-ecchi.html",
      "/series/15": "details-notags.html",
      "/series/16": "details-draft.html",
      chapter: "chapter.html",
      ...overrides,
    };
    const context = await loadModule("modules/flame-comics/index.js", {
      fetchv2: async (url, headers) => {
        seen.push(url);
        assert.equal(headers.Referer, "https://flamecomics.xyz/");
        const parsed = new URL(url);
        assert.equal(parsed.hostname, "flamecomics.xyz");
        const name = files[parsed.pathname] || (/^\/series\/\d+\/[A-Za-z0-9]+$/.test(parsed.pathname) ? files.chapter : null);
        if (!name) return response("missing", 404);
        return response(await read(name));
      },
    });
    return { module: context.SynthetiqModule, seen };
  };

  const { module, seen } = await make();
  const search = plain(await module.searchResults("fixture", 1));
  assert.deepEqual(search.items.map((item) => item.id), [
    "https://flamecomics.xyz/series/11",
    "https://flamecomics.xyz/series/12",
    "https://flamecomics.xyz/series/13",
    "https://flamecomics.xyz/series/20",
  ]);
  assert.equal(search.items[1].title, "Fixture Beta & Co");
  assert.equal(search.items[0].image, "https://cdn.flamecomics.xyz/uploads/images/series/11/thumbnail.webp");
  assert.equal(search.hasMore, false);
  assert.deepEqual(plain(await module.searchResults("zzzz nothing", 1)), { items: [], hasMore: false });
  assert.equal(plain(await module.searchResults("ecchi", 1)).items.length, 0);
  assert.equal(plain(await module.searchResults("soon", 1)).items.length, 0, "coming-soon series have no chapters and stay hidden");
  assert.equal(plain(await module.searchResults("hentai", 1)).items.length, 0);
  assert.equal(seen.filter((url) => url.endsWith("/browse")).length, 1, "catalogue is cached");

  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["popular", "latest"]);
  assert.deepEqual(home.sections[1].items.slice(0, 2).map((item) => item.id), [
    "https://flamecomics.xyz/series/13",
    "https://flamecomics.xyz/series/11",
  ]);
  const everything = [...home.sections.flatMap((section) => section.items), ...search.items];
  assert.ok(everything.every((item) => !/ecchi|mature|hentai|uncategorised|russian/i.test(item.title)));
  const latest = plain(await module.discoveryFeed("latest", 1));
  assert.equal(latest.items.length, 4);
  assert.equal(plain(await module.discoveryFeed("popular", 2)).items.length, 0);

  const details = plain(await module.extractDetails("https://flamecomics.xyz/series/11"));
  assert.equal(details.title, "Fixture Alpha");
  assert.equal(details.description, "A deterministic parser fixture & summary.");
  assert.deepEqual(details.genres, ["Action", "Fantasy"]);
  await assert.rejects(() => module.extractDetails("https://flamecomics.xyz/series/14"), /excluded by content policy/);
  await assert.rejects(() => module.extractDetails("https://flamecomics.xyz/series/15"), /excluded by content policy/);
  await assert.rejects(() => module.extractDetails("https://flamecomics.xyz/series/16"), /not published/);
  await assert.rejects(() => module.extractDetails("https://flamecomics.xyz/series/12"), /did not match|HTTP 404/);
  await assert.rejects(() => module.extractDetails("https://flamecomics.xyz/series/../../x"), /Invalid Flame Comics series/);

  const chapters = plain(await module.extractChapters("https://flamecomics.xyz/series/11"));
  assert.deepEqual(chapters.map((chapter) => chapter.number), [3, 2.5, 2, 1]);
  assert.deepEqual(chapters.map((chapter) => chapter.id), [
    "https://flamecomics.xyz/series/11/aaaaaaaa00000030",
    "https://flamecomics.xyz/series/11/aaaaaaaa00000025",
    "https://flamecomics.xyz/series/11/aaaaaaaa00000020",
    "https://flamecomics.xyz/series/11/aaaaaaaa00000010",
  ]);
  assert.equal(chapters[2].title, "Chapter 2 - Second Step");
  assert.equal(chapters[3].releaseDate, "2020-09-14");
  await assert.rejects(() => module.extractChapters("https://flamecomics.xyz/series/14"), /excluded by content policy/);

  const pages = plain(await module.extractImages("https://flamecomics.xyz/series/11/aaaaaaaa00000010"));
  assert.deepEqual(pages.map((page) => page.url), [
    "https://cdn.flamecomics.xyz/uploads/images/series/11/aaaaaaaa00000010/FX%20000.jpg",
    "https://cdn.flamecomics.xyz/uploads/images/series/11/aaaaaaaa00000010/FX-001.jpg",
    "https://cdn.flamecomics.xyz/uploads/images/series/11/aaaaaaaa00000010/FX-002.jpg",
    "https://cdn.flamecomics.xyz/uploads/images/series/11/aaaaaaaa00000010/FX-010.jpg",
  ]);
  assert.ok(pages.every((page) => page.headers.Referer === "https://flamecomics.xyz/"));

  const refuse = async (file, id, pattern) => {
    const { module: variant } = await make({ chapter: file });
    await assert.rejects(() => variant.extractImages(id), pattern);
  };
  const owned = "https://flamecomics.xyz/series/11/aaaaaaaa00000010";
  await refuse("chapter-draft.html", owned, /not published/);
  await refuse("chapter-adult.html", owned, /excluded by content policy/);
  await refuse("chapter-notags.html", owned, /excluded by content policy/);
  await refuse("chapter-future.html", owned, /not released/);
  await refuse("chapter-noimages.html", owned, /no readable pages/);
  await refuse("chapter-traversal.html", owned, /unreadable page entry/);
  await refuse("chapter-otherseries.html", owned, /did not match/);
  await refuse("challenge.html", owned, /bot-check/);
  await assert.rejects(() => module.extractImages("https://flamecomics.xyz/series/11/aaaaaaaa00000099"), /did not match/);
  await assert.rejects(() => module.extractImages("https://flamecomics.xyz/series/11"), /Invalid Flame Comics chapter/);
  await assert.rejects(() => module.extractImages("https://flamecomics.xyz/series/11/../12/aaaaaaaa00000010"), /Invalid Flame Comics chapter/);
});

test("Team-X hides Ecchi/Harem titles, gates every title by its genres, reads the full chapter list and page images", async () => {
  const dir = "modules/team-x/fixtures";
  const fx = {
    home: await text(`${dir}/home.html`),
    search: await text(`${dir}/search.html`),
    series: await text(`${dir}/series.html`),
    details: await text(`${dir}/details.html`),
    ecchi: await text(`${dir}/details-ecchi.html`),
    untagged: await text(`${dir}/details-untagged.html`),
    locked: await text(`${dir}/details-all-locked.html`),
    chapter: await text(`${dir}/chapter.html`),
  };
  const manifest = await json("modules/team-x/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["fareeqx.com", "cdn.fareeqx.com"]);
  assert.equal(manifest.language, "ar");
  assert.equal(manifest.releaseTrack, "beta");
  let mode = "ok";
  const calls = [];
  const load = () => loadModule("modules/team-x/index.js", {
    fetchv2: async (url) => {
      assert.equal(typeof url, "string");
      assert.equal(new URL(url).hostname, "fareeqx.com");
      calls.push(url);
      if (mode === "challenge") return response("<html><head><title>Just a moment...</title></head><body>cf-browser-verification</body></html>", 403);
      if (mode === "empty") return response("   ");
      if (mode === "no-images" && /\/3$/.test(url)) return response("<html><body>login</body></html>");
      if (mode === "foreign-images" && /\/3$/.test(url)) return response(fx.chapter.replace(/cdn\.fareeqx\.com/g, "evil.example"));
      if (mode === "partial-images" && /\/3$/.test(url)) return response(fx.chapter.replace("cdn.fareeqx.com/uploads/manga_aa11/3/002.webp", "evil.example/2.webp"));
      if (mode === "no-select" && /\/2\.5$/.test(url)) return response("<html><body>nothing</body></html>");
      if (/\/search\?keyword=nothing/.test(url)) return response('<div class="tx-search"><div class="tx-grid"></div></div>');
      if (/\/search\?keyword=/.test(url)) return response(fx.search);
      if (/\/series(?:\?page=\d+)?$/.test(url)) return response(fx.series);
      if (/^https:\/\/fareeqx\.com\/?$/.test(url)) return response(fx.home);
      if (/\/series\/fixture-alpha\/(?:1|2|2\.5|3)$/.test(url)) return response(fx.chapter);
      if (/\/series\/fixture-fresh\/\d+$/.test(url)) return response(fx.chapter);
      if (/\/series\/(?:fixture-sexy-saga|the-man-from-hell)\/?$/.test(url)) return response(fx.details);
      if (/\/series\/fixture-alpha$/.test(url)) return response(mode === "all-locked" ? fx.locked : fx.details);
      if (/\/series\/fixture-alpha\?page=2$/.test(url)) return response(mode === "all-locked" ? fx.details : fx.locked);
      if (/\/series\/fixture-fresh$/.test(url)) return response(fx.ecchi);
      if (/\/series\/fixture-bare$/.test(url)) return response(fx.untagged);
      if (/\/series\/fixture-down$/.test(url)) return response("down", 500);
      if (/\/series\/fixture-desc$/.test(url)) return response(fx.details.replace("وصف تجريبي", "Sexual content"));
      if (/\/series\/fixture-fragment$/.test(url)) return response(fx.details.replace("دراما", "Adult Comics"));
      if (/\/series\/fixture-hm$/.test(url)) return response(fx.details.replace("دراما", "حريم"));
      throw new Error(`Unexpected URL: ${url}`);
    },
    setTimeout: (fn) => fn(),
  });
  let module = await load();
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const ids = (result) => plain(result.items.map((item) => item.id.split("/").pop()));

  // Search: snapshot-hidden (Ecchi/Harem), explicit-word and foreign-host cards are dropped.
  const search = await module.searchResults("fixture query", 1);
  assert.deepEqual(ids(search), ["fixture-alpha", "fixture-beta"]);
  assert.equal(search.items[1].title, "Fixture Beta & Co");
  assert.equal(search.items[0].image, "https://cdn.fareeqx.com/images/manga/thumbnail_fixture-alpha.jpg");
  assert.equal(search.hasMore, true);
  assert.match(calls.find((call) => call.includes("/search")), /\/search\?keyword=fixture\+query$/);
  assert.deepEqual(plain(await module.searchResults("nothing", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("   ", 1)), { items: [], hasMore: false });

  // Feeds and home.
  const all = await module.discoveryFeed("all", 2);
  assert.deepEqual(ids(all), ["fixture-alpha", "fixture-beta"]);
  assert.equal(all.hasMore, true);
  assert.ok(calls.some((call) => /\/series\?page=2$/.test(call)));
  assert.deepEqual(ids(await module.discoveryFeed("popular", 1)), ["fixture-alpha", "fixture-beta"]);
  assert.deepEqual(ids(await module.discoveryFeed("latest", 1)), ["fixture-beta", "fixture-alpha"]);
  assert.deepEqual(plain(await module.discoveryFeed("latest", 2)), { items: [], hasMore: false });
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest", "all"]);
  assert.ok(home.sections.every((section) => section.items.every((item) => !/the-man-from-hell|martial-peak|apotheosis|slider/.test(item.id))));

  // Details, chapters (full list from the chapter <select>), images.
  const details = await module.extractDetails(search.items[0].id);
  assert.equal(details.title, "Fixture Alpha");
  assert.deepEqual(plain(details.genres), ["أكشن", "فنون قتال", "دراما"]);
  assert.equal(details.status, "مستمرة");
  assert.equal(details.author, "Fixture Artist");
  assert.equal(details.image, "https://cdn.fareeqx.com/images/manga/fixture-alpha.jpg");
  const chapters = await module.extractChapters(search.items[0].id);
  assert.deepEqual(plain(chapters.map((chapter) => chapter.id.split("/series/")[1])), ["fixture-alpha/2.5", "fixture-alpha/2", "fixture-alpha/1"], "locked chapter 3 is not listed");
  assert.deepEqual(plain(chapters.map((chapter) => chapter.number)), [2.5, 2, 1]);
  assert.equal(chapters.some((chapter) => /other-series/.test(chapter.id)), false, "other titles' chapters are excluded");
  const pages = await module.extractImages("https://fareeqx.com/series/fixture-alpha/3");
  assert.equal(pages.length, 3, "ad images outside the reader class are ignored");
  assert.equal(pages[0].url, "https://cdn.fareeqx.com/uploads/manga_aa11/3/001.webp");
  assert.equal(pages[0].headers.Referer, "https://fareeqx.com/");
  assert.ok(pages.every((page) => !/[\s\[\]]|%(?![0-9A-Fa-f]{2})/.test(page.url)), "image URLs are strict RFC 3986");
  assert.ok(pages.some((page) => page.url.endsWith("/a%20b%5B1%5D%25zz.webp")));

  await assert.rejects(() => module.extractDetails("https://example.com/series/fixture-alpha"), /Invalid Team-X series/);
  await assert.rejects(() => module.extractDetails("https://fareeqx.com/plans"), /Invalid Team-X series/);
  await assert.rejects(() => module.extractImages("https://fareeqx.com/series/fixture-alpha"), /Invalid Team-X chapter/);

  // Content gate: refused everywhere, fail closed. A chapter reference of a refused title is refused.
  for (const slug of ["fixture-fresh", "fixture-hm"]) {
    await assert.rejects(() => module.extractDetails(`https://fareeqx.com/series/${slug}`), /tagged/);
    await assert.rejects(() => module.extractChapters(`https://fareeqx.com/series/${slug}`), /tagged/);
    await assert.rejects(() => module.extractImages(`https://fareeqx.com/series/${slug}/3`), /tagged/);
  }
  await assert.rejects(() => module.extractDetails("https://fareeqx.com/series/fixture-fragment"), /tagged "Adult Comics"/);
  await assert.rejects(() => module.extractDetails("https://fareeqx.com/series/fixture-desc"), /explicit word/);
  await assert.rejects(() => module.extractDetails("https://fareeqx.com/series/fixture-sexy-saga"), /explicit word/);
  await assert.rejects(() => module.extractImages("https://fareeqx.com/series/the-man-from-hell/1"), /Ecchi/);
  await assert.rejects(() => module.extractDetails("https://fareeqx.com/series/fixture-bare"), /category list/);
  await assert.rejects(() => module.extractDetails("https://fareeqx.com/series/fixture-down"), /HTTP 500/);

  // A page of all-locked chapters makes the next page be read; the free ones there are kept.
  mode = "all-locked";
  module = await load();
  calls.length = 0;
  assert.deepEqual(plain((await module.extractChapters("https://fareeqx.com/series/fixture-alpha")).map((chapter) => chapter.number)), [2, 1]);
  assert.ok(calls.some((call) => /fixture-alpha\?page=2$/.test(call)));
  mode = "no-select";
  module = await load();
  await assert.rejects(() => module.extractChapters("https://fareeqx.com/series/fixture-alpha"), /no chapters/);
  mode = "foreign-images";
  module = await load();
  await assert.rejects(() => module.extractImages("https://fareeqx.com/series/fixture-alpha/3"), /outside the allowed hosts/);
  mode = "partial-images";
  module = await load();
  await assert.rejects(() => module.extractImages("https://fareeqx.com/series/fixture-alpha/3"), /partial chapter/);
  mode = "no-images";
  module = await load();
  await assert.rejects(() => module.extractImages("https://fareeqx.com/series/fixture-alpha/3"), /no readable pages/i);
  mode = "challenge";
  module = await load();
  await assert.rejects(() => module.extractDetails("https://fareeqx.com/series/fixture-alpha"), /bot-check/i);
  await assert.rejects(() => module.searchResults("challenge-query", 1), /bot-check/i);
  mode = "empty";
  module = await load();
  await assert.rejects(() => module.searchResults("empty-query", 1), /empty response/i);

  const snapshot = JSON.parse((await text("modules/team-x/index.js")).match(/const SNAPSHOT = (\{[^\n]*\});/)[1]);
  assert.ok(snapshot.hidden.split(" ").length >= 60, "Ecchi/Harem snapshot is populated");
});

test("WebTon lists, searches and reads pages through the JSON API with a fail-closed adult filter", async () => {
  const dir = "modules/webton/fixtures";
  const fx = {
    search: await text(`${dir}/search.json`),
    details: await text(`${dir}/details.json`),
    chapters: await text(`${dir}/chapters.json`),
    chapter: await text(`${dir}/chapter.json`),
  };
  const requests = [];
  const make = (override = {}) => loadModule("modules/webton/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url, headers) => {
      requests.push(url);
      assert.match(url, /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/, `not strict RFC 3986: ${url}`);
      assert.equal(new URL(url).hostname, "web-ton.net");
      assert.equal(headers.Referer, "https://web-ton.net/");
      if (override.fetch) {
        const hit = override.fetch(url);
        if (hit) return hit;
      }
      if (url.includes("search=zzzz")) return response(JSON.stringify({ count: 0, next: null, previous: null, results: [] }));
      if (url.includes("/api/v1/series/?") && url.includes("page=9")) return response(JSON.stringify({ detail: "Geçersiz sayfa." }), 404);
      if (url.includes("/api/v1/series/?")) return response(fx.search);
      if (/\/api\/v1\/series\/[^/]+\/chapters\/\?page=1$/.test(url)) return response(fx.chapters);
      if (/\/api\/v1\/series\/fixture-alpha\/$/.test(url)) return response(fx.details);
      if (/\/api\/v1\/chapters\/5001\/$/.test(url)) return response(fx.chapter);
      return response("{}", 404);
    },
  });

  const module = (await make()).SynthetiqModule;
  const search = await module.searchResults("fixture", 1);
  // Hidden: Ecchi genre, age_rating 13, missing rating, and the reviewed snapshot slug.
  assert.deepEqual(Array.from(search.items.map((item) => item.id)), [
    "https://web-ton.net/seri/fixture-alpha",
    "https://web-ton.net/seri/fixture-beta",
  ]);
  assert.equal(search.hasMore, true);
  assert.equal(search.items[0].image, "https://web-ton.net/api/v1/media/assets/346a8528-b4d3-499d-8e70-2dffc7282089.webp");
  assert.ok(requests.some((url) => url.includes("search=fixture") && url.includes("page=1")));
  assert.equal((await module.searchResults("zzzz", 1)).items.length, 0);
  const past = await module.searchResults("fixture", 9);
  assert.deepEqual([past.items.length, past.hasMore], [0, false]);

  const popular = await module.discoveryFeed("popular", 1);
  assert.ok(requests.some((url) => url.includes("ordering=popular")));
  assert.equal(popular.items.length, 2);
  const home = await module.discoveryHome();
  assert.deepEqual(Array.from(home.sections.map((section) => section.id)), ["popular", "latest"]);

  const details = await module.extractDetails("https://web-ton.net/seri/fixture-alpha");
  assert.equal(details.title, "Fixture Alpha");
  assert.deepEqual(Array.from(details.genres), ["Romantizm", "Dram"]);
  assert.equal(details.author, "Fixture Yazar");

  const chapters = await module.extractChapters("https://web-ton.net/seri/fixture-alpha");
  assert.deepEqual(Array.from(chapters.map((chapter) => chapter.number)), [1, 2, 3]);
  assert.ok(chapters.every((chapter) => chapter.language === "tr" && chapter.id.startsWith("https://web-ton.net/seri/fixture-alpha/")));
  assert.equal(chapters[1].title, "Bölüm 2 - Özel");

  const pages = await module.extractImages(chapters[0].id);
  assert.equal(pages.length, 3, "the video entry is not a page");
  assert.ok(pages.every((page) => /^https:\/\/web-ton\.net\/api\/v1\/media\/assets\/[0-9a-f-]{36}\.webp$/.test(page.url) && page.headers.Referer === "https://web-ton.net/"));

  // Ownership: a chapter id that belongs to another title, or a foreign host, is refused.
  await assert.rejects(() => module.extractImages("https://web-ton.net/seri/fixture-beta/5001"), /does not belong/);
  await assert.rejects(() => module.extractImages("https://web-ton.net/seri/fixture-alpha"), /Invalid WebTon/);
  await assert.rejects(() => module.extractDetails("https://evil.example/seri/fixture-alpha"), /outside the source host/);
  await assert.rejects(() => module.extractChapters("https://web-ton.net/seri/fixture-alpha/5001"), /Invalid WebTon/);

  // Title/slug word screen: listings hide these even when genres and rating look clean.
  const words = (await make({
    fetch: (url) => (url.includes("/api/v1/series/?")
      ? response(JSON.stringify({ count: 3, next: null, results: [
        { ...JSON.parse(fx.details), slug: "giji-harem", title: "Giji" },
        { ...JSON.parse(fx.details), slug: "fixture-words", title: "Fixture Loli Anthology" },
        { ...JSON.parse(fx.details), slug: "fixture-clean", title: "Clean" },
      ] }))
      : null),
  })).SynthetiqModule;
  assert.deepEqual(Array.from((await words.searchResults("x", 1)).items.map((item) => item.title)), ["Clean"]);

  // Adult / unrated / snapshot titles are refused in details, chapters and images (re-checked live).
  const adultSeries = (patch) => (url) => {
    if (/\/api\/v1\/series\/fixture-alpha\/$/.test(url)) return response(JSON.stringify({ ...JSON.parse(fx.details), ...patch }));
    if (/\/api\/v1\/chapters\/5001\/$/.test(url)) {
      const chapter = JSON.parse(fx.chapter);
      return response(JSON.stringify({ ...chapter, series: { ...chapter.series, ...patch } }));
    }
    return null;
  };
  for (const patch of [
    { age_rating: "13" },
    { age_rating: null },
    { genres: [{ name: "Ecchi" }] },
    { genres: [{ name: "Harem" }] },
    { tags: [{ name: "Adult" }] },
    { slug: "fixture-alpha", is_adult: true },
    { title: "Fixture Harem Route" },
    { original_title: "Loli Anthology" },
    { alternative_titles: ["Yetişkin Fixture"] },
    { alternative_titles: ["Fixture 18+"] },
  ]) {
    const hidden = (await make({ fetch: adultSeries(patch) })).SynthetiqModule;
    await assert.rejects(() => hidden.extractDetails("https://web-ton.net/seri/fixture-alpha"), /not available/);
    await assert.rejects(() => hidden.extractChapters("https://web-ton.net/seri/fixture-alpha"), /not available/);
    await assert.rejects(() => hidden.extractImages("https://web-ton.net/seri/fixture-alpha/5001"), /not available/);
  }

  // An incomplete chapter list is an error, not a partial list.
  const short = (await make({
    fetch: (url) => (/\/chapters\/\?page=1$/.test(url)
      ? response(JSON.stringify({ count: 30, next: "https://webton.com.tr/x", results: JSON.parse(fx.chapters).results }))
      : /\/chapters\/\?page=2$/.test(url) ? response(JSON.stringify({ count: 30, results: [] })) : null),
  })).SynthetiqModule;
  await assert.rejects(() => short.extractChapters("https://web-ton.net/seri/fixture-alpha"), /incomplete/);
  assert.ok(requests.every((url) => !url.includes("webton.com.tr")), "the API's next links are never followed");
});

test("LelManga parses MangaStream listings, search, details, chapters and reader images behind the adult gate", async () => {
  const dir = "modules/lelmanga/fixtures";
  const fx = {};
  for (const name of ["search", "catalogue", "catalogue-last", "search-empty", "details", "details-ecchi", "details-mature", "details-nogenre", "details-novel", "details-notype", "details-empty", "chapter", "chapter-noimages", "chapter-noowner", "chapter-locked", "blocked-challenge"]) {
    fx[name] = await text(`${dir}/${name}.html`);
  }
  const manifest = await json("modules/lelmanga/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["www.lelmanga.com", "lelmanga.com", "*.lelmanga.com"]);
  assert.equal(manifest.language, "fr");
  assert.equal(manifest.contentType, "pageImages");
  assert.ok(manifest.limits.timeoutMilliseconds <= 30000);
  const requests = [];
  const make = (overrides = {}) => loadModule("modules/lelmanga/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url, headers) => {
      requests.push(url);
      assert.equal(headers.Referer, "https://www.lelmanga.com/");
      assert.match(url, /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/, `not strict RFC 3986: ${url}`);
      for (const [pattern, body] of Object.entries(overrides)) if (new RegExp(pattern).test(url)) return response(body);
      if (/\/manga\?order=update&page=2$/.test(url)) return response(fx["catalogue-last"]);
      if (/\/manga\?order=/.test(url)) return response(fx.catalogue);
      if (url.includes("?s=zzz")) return response(fx["search-empty"]);
      if (url.includes("?s=fixture")) return response(fx.search);
      if (url.endsWith("/manga/fixture-alpha") || url.endsWith("/manhua/fixture-beta")) return response(fx.details);
      if (url.endsWith("/manga/fixture-ecchi")) return response(fx["details-ecchi"]);
      if (url.endsWith("/manga/fixture-nogenre")) return response(fx["details-nogenre"]);
      if (url.endsWith("/fixture-alpha-3")) return response(fx.chapter);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const module = await make();

  // Snapshot-blocked, wrong-type, untyped and adult-named cards are dropped
  // without a request; snapshot-safe cards pass; unknown cards are checked on
  // their title page (Ecchi and no-genre dropped).
  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(plain(search.items.map((item) => item.id)), [
    "https://www.lelmanga.com/manhwa/100-year-old-top-chef",
    "https://www.lelmanga.com/manhua/fixture-beta",
  ]);
  assert.equal(search.items[1].title, "Fixture & Beta");
  assert.equal(search.items[0].image, "https://www.lelmanga.com/wp-content/uploads/2026/11/chef-lm240.webp");
  assert.equal(search.hasMore, true);
  assert.deepEqual(requests.filter((url) => /\/(?:manga|manhwa|manhua)\/[^/?]+$/.test(url)), [
    "https://www.lelmanga.com/manhua/fixture-beta",
    "https://www.lelmanga.com/manga/fixture-ecchi",
    "https://www.lelmanga.com/manga/fixture-nogenre",
  ]);
  assert.deepEqual(plain(await module.searchResults("zzz", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("   ", 1)), { items: [], hasMore: false });

  const details = await module.extractDetails("https://www.lelmanga.com/manga/fixture-alpha");
  assert.equal(details.title, "Fixture Alpha");
  assert.equal(details.author, "Auteur Test");
  assert.deepEqual(plain(details.authors), ["Auteur Test", "Artiste Test"]);
  assert.deepEqual(plain(details.genres), ["Aventure", "Fantastique"]);
  assert.equal(details.status, "En cours");
  assert.equal(details.type, "Manga");
  assert.equal(details.image, "https://www.lelmanga.com/wp-content/uploads/2026/07/fixture-alpha.jpeg");
  assert.equal(details.description, "Un r\u00e9sum\u00e9 de test.\nDeuxi\u00e8me ligne & fin.");

  const chapters = await module.extractChapters("https://www.lelmanga.com/manga/fixture-alpha");
  assert.deepEqual(plain(chapters.map((chapter) => [chapter.title, chapter.number, chapter.releaseDate, chapter.language])), [
    ["Chapitre 3", 3, "2026-12-20", "fr"],
    ["Chapitre 2.5", 2.5, "2026-06-30", "fr"],
    ["Chapitre 1", 1, "2026-02-14", "fr"],
  ]);
  assert.equal(chapters[0].id, "https://www.lelmanga.com/fixture-alpha-3");

  const pages = await module.extractImages(chapters[0].id);
  assert.deepEqual(plain(pages.map((page) => page.url)), [
    "https://www.lelmanga.com/wp-content/uploads/2026/12/fixture-alpha-3/001.webp?lmv=1797218677",
    "https://www.lelmanga.com/wp-content/uploads/2026/12/fixture-alpha-3/002.webp?lmv=1797218677",
    "https://www.lelmanga.com/wp-content/uploads/2026/12/fixture-alpha-3/003.webp?lmv=1797218677",
    "https://www.lelmanga.com/wp-content/uploads/2026/12/fixture-alpha-3/004.webp?lmv=1797218677",
    "https://www.lelmanga.com/wp-content/uploads/2024/01/old-05.jpg?lmv=1705849556",
  ]);
  assert.equal(pages[0].headers.Referer, "https://www.lelmanga.com/");

  const before = requests.length;
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);
  assert.deepEqual(plain(home.sections[0].items.map((item) => item.id)), [
    "https://www.lelmanga.com/manhwa/100-year-old-top-chef",
    "https://www.lelmanga.com/manhua/fixture-beta",
  ]);
  assert.ok(requests.slice(before).filter((url) => /\/manga\?order=/.test(url)).length === 2);
  assert.ok(requests.some((url) => url.endsWith("/manga?order=popular")));
  assert.ok(requests.some((url) => url.endsWith("/manga?order=update")));
  assert.equal((await module.discoveryFeed("latest", 1)).hasMore, true);
  assert.equal((await module.discoveryFeed("latest", 2)).hasMore, false);

  await assert.rejects(() => module.extractDetails("https://example.com/manga/x"), /Invalid LelManga/);
  await assert.rejects(() => module.extractDetails("https://www.lelmanga.com/genres/action"), /Invalid LelManga/);
  await assert.rejects(() => module.extractImages("https://www.lelmanga.com/manga/fixture-alpha"), /Invalid LelManga/);
  await assert.rejects(() => module.extractImages("https://example.com/fixture-alpha-3"), /Invalid LelManga/);
});

test("LelManga refuses adult titles everywhere and fails closed when metadata cannot be read", async () => {
  const dir = "modules/lelmanga/fixtures";
  const read = async (name) => text(`${dir}/${name}.html`);
  const fx = { search: await read("search"), details: await read("details"), chapter: await read("chapter"), challenge: await read("blocked-challenge") };
  const make = (detailsBody, extra = {}) => loadModule("modules/lelmanga/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url) => {
      for (const [pattern, body] of Object.entries(extra)) if (new RegExp(pattern).test(url)) return typeof body === "object" ? body : response(body);
      if (url.includes("?s=")) return response(fx.search);
      if (url.endsWith("/manga/fixture-alpha")) return response(detailsBody);
      if (url.endsWith("/fixture-alpha-3")) return response(fx.chapter);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const series = "https://www.lelmanga.com/manga/fixture-alpha";
  const chapterURL = "https://www.lelmanga.com/fixture-alpha-3";
  for (const [name, variant, reason] of [
    ["ecchi", "details-ecchi", /Ecchi/],
    ["erotica", "details-mature", /Erotica/],
    ["no genre", "details-nogenre", /genres could not be read/],
    ["novel type", "details-novel", /not a readable comic type/],
    ["no type", "details-notype", /not a readable comic type/],
  ]) {
    const module = await make(await read(variant));
    await assert.rejects(() => module.extractDetails(series), reason, name);
    await assert.rejects(() => module.extractChapters(series), reason, name);
    await assert.rejects(() => module.extractImages(chapterURL), reason, name);
  }

  // Unknown titles whose page cannot be read are hidden.
  const unreadable = await make(fx.details, { "/manhua/fixture-beta": { ok: false, status: 500, body: "no" } });
  assert.deepEqual(JSON.parse(JSON.stringify((await unreadable.searchResults("fixture", 1)).items.map((item) => item.title))), ["100-Year-Old Top Chef"]);

  // Chapter pages without a series link, locked readers or without images are refused.
  const noOwner = await make(fx.details, { "fixture-alpha-3$": await read("chapter-noowner") });
  await assert.rejects(() => noOwner.extractImages(chapterURL), /did not identify its series/);
  const locked = await make(fx.details, { "fixture-alpha-3$": await read("chapter-locked") });
  await assert.rejects(() => locked.extractImages(chapterURL), /locked/);
  const noImages = await make(fx.details, { "fixture-alpha-3$": await read("chapter-noimages") });
  await assert.rejects(() => noImages.extractImages(chapterURL), /no readable pages/);
  const noChapters = await make(await read("details-empty"));
  await assert.rejects(() => noChapters.extractChapters(series), /no chapters/);

  // Challenge pages, empty bodies and HTTP errors throw.
  await assert.rejects(async () => (await make(fx.challenge)).extractDetails(series), /bot-check/);
  await assert.rejects(async () => (await make("")).extractDetails(series), /empty response/);
  const failing = await make(fx.details, { "manga/fixture-alpha": { ok: false, status: 403, body: "no" } });
  await assert.rejects(() => failing.extractDetails(series), /HTTP 403/);
});

test("LelManga lists snapshot-clean titles without per-title requests and caps live checks", async () => {
  const source = await text("modules/lelmanga/index.js");
  const blocked = source.match(/SNAPSHOT_BLOCKED = new Set\(`\n([\s\S]*?)\n`/)[1].split("\n");
  const safe = source.match(/SNAPSHOT_SAFE = new Set\(`\n([\s\S]*?)\n`/)[1].split("\n");
  assert.ok(blocked.length > 100 && safe.length > 800);
  assert.equal(blocked.filter((slug) => safe.includes(slug)).length, 0, "no slug is both blocked and safe");
  assert.ok([...blocked, ...safe].every((slug) => /^[a-z0-9][a-z0-9._%-]*$/.test(slug)));
  const unknown = Array.from({ length: 12 }, (_, index) => `fixture-unknown-${index}`);
  const html = `<div class="listupd">${unknown.map((slug) => `<div class="bs"><div class="bsx"><a href="https://www.lelmanga.com/manga/${slug}" title="T ${slug}"><span class="type Manga"></span><img src="https://www.lelmanga.com/wp-content/uploads/a.webp"/><div class="tt">T ${slug}</div></a></div></div>`).join("")}</div>`;
  const detailsHTML = await text("modules/lelmanga/fixtures/details.html");
  let detailRequests = 0;
  const module = await loadModule("modules/lelmanga/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url) => {
      if (url.includes("?s=")) return response(html);
      detailRequests += 1;
      return response(detailsHTML);
    },
  });
  const result = await module.searchResults("many", 1);
  assert.equal(detailRequests, 6, "at most six live checks per call");
  assert.equal(result.items.length, 6, "unchecked unknown titles are hidden");
});

test("LelManga refuses snapshot-blocked ids, normalises genre names strictly and screens descriptions", async () => {
  const details = await text("modules/lelmanga/fixtures/details.html");
  const chapter = await text("modules/lelmanga/fixtures/chapter.html");
  const withGenres = (genres) => details.replace(/<span class="mgen">[\s\S]*?<\/span>/, `<span class="mgen">${genres.map((g) => `<a href="https://www.lelmanga.com/genres/x" rel="tag">${g}</a>`).join(" ")}</span>`);
  const withDescription = (value) => details.replace("<p>Un r\u00e9sum\u00e9 de test.</p>", `<p>${value}</p>`);
  const make = (body, chapterBody = chapter) => loadModule("modules/lelmanga/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url) => {
      if (/\/(?:manga|manhwa|manhua)\/[^/?]+$/.test(url)) return response(body);
      return response(chapterBody);
    },
  });
  // 1. Snapshot-blocked ids are refused in details, chapters and images (the
  // chapter page links to its blocked series), even with clean page metadata.
  const blockedChapter = chapter.replace(/\/manga\/fixture-alpha/g, "/manhwa/saved-by-your-haze");
  const blocked = await make(details, blockedChapter);
  for (const id of ["manhwa/saved-by-your-haze", "manhua/leur-histoire", "manga/lily", "manhwa/body", "manhwa/surveillance-du-fils-de-lamie-de-maman"]) {
    await assert.rejects(() => blocked.extractDetails(`https://www.lelmanga.com/${id}`), /reviewed adult/, id);
    await assert.rejects(() => blocked.extractChapters(`https://www.lelmanga.com/${id}`), /reviewed adult/, id);
  }
  await assert.rejects(() => blocked.extractImages("https://www.lelmanga.com/fixture-alpha-3"), /reviewed adult/);
  // 2. Apostrophes, entities, accents, zero-width and full-width characters.
  for (const genre of ["Girl&#039;s Love", "Boy\u2019s Love", "Girls Love", "Sexe", "Sexy", "&Eacute;rotisme", "Erotisme", "Nudit&eacute;", "P&eacute;dophilie", "18+", "BL", "GL", "Ec\u200bchi", "\uff25\uff43\uff43\uff48\uff49", "Mat\u200dure"]) {
    const module = await make(withGenres(["Aventure", genre]));
    await assert.rejects(() => module.extractDetails("https://www.lelmanga.com/manga/fixture-alpha"), /adult\/mature/, genre);
  }
  assert.ok((await (await make(withGenres(["Aventure", "Sports"]))).extractDetails("https://www.lelmanga.com/manga/fixture-alpha")).title);
  // 3. Descriptions that flag adult content.
  for (const marker of ["Contenu mature : lecteurs avertis.", "Contenu pour adultes", "R\u00e9serv\u00e9 aux adultes", "Série +18", "Série 18+"]) {
    const module = await make(withDescription(marker));
    await assert.rejects(() => module.extractDetails("https://www.lelmanga.com/manga/fixture-alpha"), /description flags adult/, marker);
    await assert.rejects(() => module.extractChapters("https://www.lelmanga.com/manga/fixture-alpha"), /description flags adult/, marker);
    await assert.rejects(() => module.extractImages("https://www.lelmanga.com/fixture-alpha-3"), /description flags adult/, marker);
  }
});

test("TruyenQQ gates titles by card tags, snapshot and title page, parses chapters, and reads owned page images", async () => {
  const dir = "modules/truyenqq/fixtures";
  const fx = {};
  for (const name of ["search", "search-empty", "feed", "details", "details-adult", "details-nogenre", "details-nohead", "chapter"]) fx[name] = await text(`${dir}/${name}.html`);
  const manifest = await json("modules/truyenqq/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["truyenqqko.com", "hinhhinh.com", "*.hinhhinh.com", "truyenvua.com", "*.truyenvua.com", "hinhtruyen.com", "*.hinhtruyen.com", "tintruyen.net", "*.tintruyen.net"]);
  assert.equal(manifest.baseURL, "https://truyenqqko.com");
  assert.equal(manifest.language, "vi");
  let mode = "ok";
  const calls = [];
  const load = () => loadModule("modules/truyenqq/index.js", {
    fetchv2: async (url, headers, method, body) => {
      assert.equal(new URL(url).hostname, "truyenqqko.com");
      assert.equal(headers["User-Agent"], undefined, "no browser User-Agent is needed or sent");
      calls.push(`${method} ${url}${body ? ` ${body}` : ""}`);
      if (mode === "challenge") return response("<html><head><title>Just a moment...</title></head><body>cf-browser-verification</body></html>", 403);
      if (mode === "empty") return response("   ");
      if (/\/frontend\/search\/search$/.test(url)) {
        assert.equal(method, "POST");
        assert.match(headers["Content-Type"], /x-www-form-urlencoded/);
        return response(/nothing/.test(body) ? fx["search-empty"] : mode === "junk-search" ? "<html>oops</html>" : fx.search);
      }
      if (/\/tim-kiem-nang-cao/.test(url)) return response(mode === "leaky-feed" ? fx.feed.replace(">Adventure<", ">Ecchi<").replace(">Action<", ">Harem<").replace(">Drama<", ">Mature<") : fx.feed);
      if (/fixture-adult-990300$|fixture-tagged-990500$/.test(url)) return response(fx["details-adult"]);
      if (/fixture-nohead-990970$/.test(url)) return response(fx["details-nohead"]);
      const wording = url.match(/fixture-word(\d)-9909(?:7\d)$/);
      if (wording) {
        const bad = ["họ có quan hệ xác thịt", "cô ấy bị ép làm món đồ chơi", "tớ muốn làm người lớn", "truyện H nặng", "Adult romance", "cảnh dâm đãng", "hiến thân", "yêu cầu cậu ấy \"ấy ấy\"", "18+ only", "scenes of sex"][Number(wording[1])];
        return response(fx.details.replace("Một câu chuyện thử nghiệm về cuộc phiêu lưu.", bad));
      }
      if (/fixture-altname-990980$/.test(url)) return response(fx.details.replace("Tên gốc: Fixture<br />", "Tên gọi khác: Hot Smut Story<br />"));
      if (/fixture-nogenre-990900$/.test(url)) return response(fx["details-nogenre"]);
      if (/fixture-down-990950$/.test(url)) return response("down", 500);
      if (/fixture-agedup-990960$/.test(url)) return response(fx.details.replace("<p class=\"col-xs-9\">13+</p>", "<p class=\"col-xs-9\">18+</p>"));
      if (/fixture-alpha-990100-chap-3$/.test(url)) {
        if (mode === "no-images") return response(fx.chapter.replace(/<img decoding[^>]*>/g, ""));
        if (mode === "alt-hosts") return response(fx.chapter.replaceAll("hinhhinh.com", "i125.truyenvua.com"));
        if (mode === "foreign-images") return response(fx.chapter.replace(/hinhhinh\.com/g, "evil.example"));
        if (mode === "partial-images") return response(fx.chapter.replaceAll("hinhhinh.com/990100/3/1.jpg", "evil.example/990100/3/1.jpg"));
        if (mode === "other-series-images") return response(fx.chapter.replaceAll("hinhhinh.com/990100/3/1.jpg", "hinhhinh.com/555/3/1.jpg"));
        return response(fx.chapter);
      }
      if (/other-series-990200-chap-1$/.test(url)) return response(fx.chapter); // names fixture-alpha-990100 as its owner
      if (/-chap-/.test(url)) return response(fx.chapter);
      if (/fixture-alpha-990100$/.test(url) || /fixture-notag-990600$/.test(url) || /fixture-clean-two-990800$/.test(url) || /other-series-990200$/.test(url)) {
        if (mode === "truncated-list" && /alpha/.test(url)) return response(fx.details.slice(0, fx.details.indexOf("Chương 2.5")));
        return response(fx.details);
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
    setTimeout: (fn) => fn(),
  });
  let module = await load();
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const alpha = "https://truyenqqko.com/truyen-tranh/fixture-alpha-990100";

  // Search: POST form, clean title kept, adult-tagged (live check) and explicit-word titles dropped.
  const search = plain(await module.searchResults("fixture query", 1));
  assert.deepEqual(search, {
    items: [{ id: alpha, href: alpha, title: "Fixture Alpha", image: "https://i.hinhhinh.com/ebook/80x105/fixture-alpha.jpg?gt=hdfgdfg&mobile=2" }],
    hasMore: false,
  });
  assert.ok(calls.some((call) => call === "POST https://truyenqqko.com/frontend/search/search search=fixture%20query&type=0"));
  assert.equal(calls.some((call) => /fixture-adult-990300$/.test(call)), false, "a title with an explicit word (adult) is dropped without a request");
  assert.equal(calls.some((call) => /hentai/.test(call)), false, "explicit-word titles are dropped without a request");
  assert.deepEqual(plain(await module.searchResults("nothing", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("   ", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("fixture query", 2)), { items: [], hasMore: false });

  // Feeds: the request asks the site to exclude every adult genre; card tags are read.
  calls.length = 0;
  const latest = plain(await module.discoveryFeed("latest", 1));
  assert.match(calls[0], /\/tim-kiem-nang-cao\?status=-1&country=0&sort=2&category=&notcategory=48,50,68,97,47,70,75,45,86,98,96,66,73,94,93&minchapter=0$/);
  assert.deepEqual(latest.items.map((item) => item.title), ["Fixture Alpha", "Fixture NoTag", "Fixture Clean Two"]);
  assert.equal(latest.hasMore, true);
  assert.equal(latest.items[2].image, "", "covers on hosts outside the allowlist are dropped");
  assert.equal(latest.items.some((item) => /tagged|nochapter/.test(item.id)), false);
  assert.match((await module.discoveryFeed("popular", 2)).items.length ? calls.at(-1) : "", /trang-2\?status=-1&country=0&sort=4/);
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["latest", "popular"]);

  // Details / chapters / images: only the selected title's chapters, strict URLs, owned images.
  const details = plain(await module.extractDetails(alpha));
  assert.deepEqual(details.genres, ["Adventure", "Comedy"]);
  assert.equal(details.author, "Author One, Author Two");
  assert.equal(details.status, "Đang ra");
  assert.equal(details.description, "Một câu chuyện thử nghiệm về cuộc phiêu lưu.");
  assert.equal(details.image, "https://i178.hinhhinh.com/ebook/190x247/fixture-alpha.jpg?gt=hdfgdfg&mobile=2");
  const chapters = plain(await module.extractChapters(alpha));
  assert.deepEqual(chapters.map((chapter) => [chapter.id.split("/").pop(), chapter.number, chapter.releaseDate]), [
    ["fixture-alpha-990100-chap-3", 3, "2026-12-22"],
    ["fixture-alpha-990100-chap-2-5", 2.5, "2026-12-01"],
    ["fixture-alpha-990100-chap-1", 1, "2026-10-01"],
  ]);
  assert.equal(chapters.some((chapter) => /other-series/.test(chapter.id)), false, "other titles' chapters are excluded (does not belong to the selected title)");
  const pages = plain(await module.extractImages(chapters[0].id));
  assert.deepEqual(pages.map((page) => page.url), [0, 1, 2].map((n) => `https://hinhhinh.com/990100/3/${n}.jpg?gt=hdfgdfg`));
  assert.ok(pages.every((page) => page.headers.Referer === "https://truyenqqko.com/"));
  assert.deepEqual(plain(await module.extractImages("https://truyenqq.com/truyen-tranh/fixture-alpha-990100-chap-3")).length, 3);

  // Identifiers and ownership.
  await assert.rejects(() => module.extractDetails("https://example.com/truyen-tranh/fixture-alpha-990100"), /Invalid TruyenQQ series/);
  await assert.rejects(() => module.extractDetails("https://truyenqqko.com/the-loai/ecchi-50"), /Invalid TruyenQQ series/);
  await assert.rejects(() => module.extractImages(alpha), /Invalid TruyenQQ chapter/);
  await assert.rejects(() => module.extractImages("https://truyenqqko.com/truyen-tranh/other-series-990200-chap-1"), /does not belong to the selected title/);

  // Content gate: refused everywhere, fail closed.
  for (const adult of ["fixture-adult-990300", "fixture-tagged-990500"]) {
    const url = `https://truyenqqko.com/truyen-tranh/${adult}`;
    await assert.rejects(() => module.extractDetails(url), /age warning|tagged|explicit word/);
    await assert.rejects(() => module.extractChapters(url), /age warning|tagged|explicit word/);
    await assert.rejects(() => module.extractImages(`${url}-chap-1`), /age warning|tagged|explicit word/);
  }
  await assert.rejects(() => module.extractDetails("https://truyenqqko.com/truyen-tranh/fixture-hentai-saga-990400"), /explicit word/);
  await assert.rejects(() => module.extractDetails("https://truyenqqko.com/truyen-tranh/fixture-nogenre-990900"), /genre list/);
  await assert.rejects(() => module.extractDetails("https://truyenqqko.com/truyen-tranh/fixture-agedup-990960"), /rated 18\+/);
  await assert.rejects(() => module.extractDetails("https://truyenqqko.com/truyen-tranh/fixture-down-990950"), /HTTP 500/);

  // Descriptions: a page with no <h3> still yields prose (generic SEO paragraphs dropped).
  const nohead = plain(await module.extractDetails("https://truyenqqko.com/truyen-tranh/fixture-nohead-990970"));
  assert.equal(nohead.description, "Cậu bé Chihiro luyện tập rèn kiếm mỗi ngày.");
  // Adult / coercive wording in description or alternative titles is refused in details, chapters and images.
  for (let n = 0; n < 10; n += 1) {
    const url = `https://truyenqqko.com/truyen-tranh/fixture-word${n}-99097${n}`;
    await assert.rejects(() => module.extractDetails(url), /explicit word/, `wording ${n}`);
    await assert.rejects(() => module.extractChapters(url), /explicit word/);
    await assert.rejects(() => module.extractImages(`${url}-chap-1`), /explicit word/);
  }
  await assert.rejects(() => module.extractDetails("https://truyenqqko.com/truyen-tranh/fixture-altname-990980"), /explicit word/);
  // Innocent wording is not mistaken for adult wording ("đặc sắc", "đam mê", "màu sắc").
  assert.ok((await module.extractDetails(alpha)).description.length > 0);

  // Real descriptions of mainstream titles whose text holds "xuất sắc" / "sâu sắc" etc. must pass.
  const real = await json(`${dir}/real-descriptions.json`);
  assert.equal(real.length, 7);
  for (const entry of real) {
    const html = fx.details.replace(/<h1>[^<]*<\/h1>/, `<h1>${entry.title}</h1>`).replace(/<div class="story-detail-info detail-content">[\s\S]*?<\/div>\n<div class="list_chapter">/, `<div class="story-detail-info detail-content">${entry.info}</div>\n<div class="list_chapter">`);
    assert.match(html, /story-detail-info/);
    const m2 = await loadModule("modules/truyenqq/index.js", { fetchv2: async () => response(html), setTimeout: (fn) => fn() });
    const out = await m2.extractDetails(`https://truyenqqko.com/truyen-tranh/${entry.slug}`);
    assert.ok(out.description.length > 100, `${entry.slug} keeps its description`);
    await assert.rejects(() => m2.extractChapters(`https://truyenqqko.com/truyen-tranh/${entry.slug}`), /no chapters/, "the gate passes (only the fixture chapter list is foreign)");
  }
  // Suggestive titles and phrases are refused.
  for (const bad of ["cuoc-song-ve-dem-cua-nguoi-vo-18-tuoi-3625", "thanh-nu-xin-hay-dung-ngay-nhung-tro-quai-dan-cua-co-di-12754"]) {
    await assert.rejects(() => module.extractDetails(`https://truyenqqko.com/truyen-tranh/${bad}`), /explicit word|HTTP|Unexpected/);
  }

  // A feed that stops honouring the genre exclusion is refused rather than served.
  mode = "leaky-feed";
  module = await load();
  await assert.rejects(() => module.discoveryFeed("latest", 1), /no longer filtering adult genres/);
  mode = "alt-hosts";
  module = await load();
  assert.ok((await module.extractImages(`${alpha}-chap-3`)).every((page) => page.url.startsWith("https://i125.truyenvua.com/990100/3/")), "the site's other image CDNs are accepted");
  mode = "truncated-list";
  module = await load();
  await assert.rejects(() => module.extractChapters(alpha), /incomplete|no chapters/i);
  for (const [name, pattern] of [["foreign-images", /outside the allowed hosts/], ["partial-images", /partial chapter/], ["other-series-images", /partial chapter/], ["no-images", /no readable pages/i]]) {
    mode = name;
    module = await load();
    await assert.rejects(() => module.extractImages(`${alpha}-chap-3`), pattern, name);
  }
  mode = "junk-search";
  module = await load();
  await assert.rejects(() => module.searchResults("x", 1), /not recognised/);
  mode = "challenge";
  module = await load();
  await assert.rejects(() => module.extractDetails(alpha), /bot-check/i);
  await assert.rejects(() => module.searchResults("challenge-query", 1), /bot-check/i);
  mode = "empty";
  module = await load();
  await assert.rejects(() => module.searchResults("empty-query", 1), /empty response/i);
});

test("TruyenQQ snapshot hides adult ids, lists clean ids without requests, and caps live checks", async () => {
  const source = await text("modules/truyenqq/index.js");
  assert.ok(Buffer.byteLength(source) < 262144, "script fits maxScriptBytes");
  const snapshot = JSON.parse(source.match(/const SNAPSHOT = (\{[^\n]*\});/)[1]);
  const decode = (value) => {
    let current = 0;
    return value.split(",").filter(Boolean).map((token) => (current += parseInt(token, 36)));
  };
  const hidden = decode(snapshot.hidden);
  const clean = decode(snapshot.clean);
  assert.ok(hidden.length >= 1000 && clean.length >= 5000, "snapshot is populated");
  assert.ok([4073, 8077, 3625, 12754].every((id) => hidden.includes(id)), "reviewed-hidden ids stay hidden");
  const cleanSet = new Set(clean);
  assert.equal(hidden.some((id) => cleanSet.has(id)), false, "sets are disjoint");
  const item = (id, title) => `<li><a href="https://truyenqqko.com/truyen-tranh/title-${id}"><div class="search_info"><p class="name">${title}</p><p>Chương 1</p></div></a></li>`;
  const unknown = Array.from({ length: 9 }, (_, index) => 800000 + index);
  const calls = [];
  const details = await text("modules/truyenqq/fixtures/details.html");
  const module = await loadModule("modules/truyenqq/index.js", {
    fetchv2: async (url) => {
      calls.push(url);
      if (/\/frontend\/search\/search$/.test(url)) {
        return response([hidden[0], clean[0], clean[1], ...unknown].map((id) => item(id, `Title ${id}`)).join(""));
      }
      return response(details);
    },
    setTimeout: (fn) => fn(),
  });
  const result = JSON.parse(JSON.stringify(await module.searchResults("many", 1)));
  const ids = result.items.map((entry) => Number(entry.id.match(/-(\d+)$/)[1]));
  assert.equal(ids.includes(hidden[0]), false, "snapshot-hidden id is dropped");
  assert.ok(ids.includes(clean[0]) && ids.includes(clean[1]), "snapshot-clean ids are listed");
  assert.equal(calls.filter((call) => /\/truyen-tranh\//.test(call)).length, 4, "at most 4 live title checks per call; the rest stay hidden");
  assert.equal(ids.filter((id) => unknown.includes(id)).length, 4);
});

test("Toonary lists only G/PG titles, gates details/chapters/images, hides paid episodes and binds images to the chapter", async () => {
  const dir = "modules/toonary/fixtures";
  const names = ["latest", "latest-page3", "popular", "popular-page2", "search-empty", "details", "details-nc", "details-yaoi", "details-nogenre", "details-r", "details-wrong-slug", "chapter", "chapter-foreign", "chapter-offhost", "chapter-locked", "chapter-legacy", "chapter-legacy-other"];
  const fx = {};
  for (const name of names) fx[name] = await text(`${dir}/${name}.html`);
  const manifest = await json("modules/toonary/manifest.json");
  assert.deepEqual(manifest.allowedHosts.slice().sort(), ["storage.toonary.com", "toonary.com", "www.toonary.com"]);
  assert.equal(manifest.language, "th");
  const requests = [];
  const make = (variants = {}) => loadModule("modules/toonary/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url) => {
      requests.push(url);
      assert.match(url, /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/, `not strict RFC 3986: ${url}`);
      assert.ok(manifest.allowedHosts.includes(new URL(url).hostname), `host not allowed: ${url}`);
      const parsed = new URL(url);
      if (parsed.pathname === "/latest") {
        if (parsed.searchParams.get("q") === "zzzz") return response(fx["search-empty"]);
        return response(parsed.searchParams.get("page") === "3" ? fx["latest-page3"] : fx.latest);
      }
      if (parsed.pathname === "/popular") return response(parsed.searchParams.get("page") === "2" ? fx["popular-page2"] : fx.popular);
      if (parsed.pathname.includes("/episode/")) {
        if (variants.chapter) return response(variants.chapter);
        // Every reader serves episode 1's images, so any other episode must be refused.
        return response(fx.chapter);
      }
      return response(variants.details || fx.details);
    },
  });
  const module = await make();
  const plain = (value) => JSON.parse(JSON.stringify(value));

  // Only the two clean, rated G/PG titles survive: NC, R, a BL (yaoi) genre,
  // missing genres, a missing rating, an explicit name and the duplicate are hidden.
  const latest = plain(await module.discoveryFeed("latest", 1));
  assert.deepEqual(latest.items.map((item) => item.title), ["Fixture Alpha - ฟิกเจอร์อัลฟา", "Fixture & Beta - เบต้า"]);
  assert.equal(latest.items[0].id, "https://toonary.com/content/fixture-alpha");
  assert.match(latest.items[0].image, /^https:\/\/storage\.toonary\.com\//);
  assert.equal(latest.hasMore, true);
  assert.equal((await module.discoveryFeed("latest", 3)).hasMore, false);
  const popular = plain(await module.discoveryFeed("popular", 1));
  assert.deepEqual(popular.items.map((item) => item.id.split("/").pop()), ["fixture-alpha", "fixture-beta"]);
  assert.ok(requests.some((url) => url === "https://toonary.com/popular?page=2"), "popular spans several site pages");
  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["latest", "popular"]);
  assert.ok(home.sections.every((section) => section.items.every((item) => !/NC|Fixture R|Yaoi|NoGenre|NoRating|Hentai|Side/.test(item.title))));

  const search = plain(await module.searchResults("fixture", 1));
  assert.deepEqual(search.items.map((item) => item.title), ["Fixture Alpha - ฟิกเจอร์อัลฟา", "Fixture & Beta - เบต้า"]);
  assert.ok(requests.some((url) => url === "https://toonary.com/latest?q=fixture"));
  assert.deepEqual(plain(await module.searchResults("zzzz", 1)), { items: [], hasMore: false });
  for (const explicit of ["hentai", "sex", "yaoi", "18+", "adult", "  "]) {
    const before = requests.length;
    assert.deepEqual(plain(await module.searchResults(explicit, 1)), { items: [], hasMore: false });
    assert.equal(requests.length, before, `explicit query "${explicit}" must not reach the site`);
  }

  const details = plain(await module.extractDetails(search.items[0].id));
  assert.equal(details.title, "Fixture Alpha - ฟิกเจอร์อัลฟา");
  assert.equal(details.description, "เรื่องย่อ & ทดสอบ\nบรรทัดสอง");
  assert.deepEqual(details.genres, ["Drama - ไทย", "Manhwa - ไทย"]);
  assert.equal(details.type, "manhwa");
  assert.match(details.image, /^https:\/\/storage\.toonary\.com\//);

  // Premium, future unlockAt, future publishedAt and a missing premium flag are never listed.
  const chapters = plain(await module.extractChapters("https://toonary.com/content/fixture-alpha/"));
  assert.deepEqual(chapters.map((chapter) => chapter.number), [2.5, 2, 1, 0]);
  assert.equal(chapters[1].title, "ตอนที่ 2 - ชื่อตอน");
  assert.equal(chapters[0].title, "ตอนที่ 2.5");
  assert.equal(chapters[0].id, "https://toonary.com/content/fixture-alpha/episode/2.5");
  assert.ok(chapters.every((chapter) => chapter.language === "th" && chapter.id.startsWith("https://toonary.com/content/fixture-alpha/episode/")));

  const pages = plain(await module.extractImages("https://toonary.com/content/fixture-alpha/episode/1"));
  assert.equal(pages.length, 3);
  assert.ok(pages.every((page) => /^https:\/\/storage\.toonary\.com\/derived\/.*\/content\/cidfixturealpha\/episodes\/ep1\//.test(page.url) && page.headers.Referer === "https://toonary.com/"));

  // Older episodes keep their images under /content/<titleId>/<episodeNo>/.
  const legacy = plain(await (await make({ chapter: fx["chapter-legacy"] })).extractImages("https://toonary.com/content/fixture-alpha/episode/1"));
  assert.equal(legacy.length, 2);
  await assert.rejects(async () => (await make({ chapter: fx["chapter-legacy-other"] })).extractImages("https://toonary.com/content/fixture-alpha/episode/1"), /does not belong to the selected chapter/);

  // Locked / paid / unknown episodes are refused even when the reader would serve images.
  for (const no of ["3", "4", "5", "6", "99"]) {
    await assert.rejects(() => module.extractImages(`https://toonary.com/content/fixture-alpha/episode/${no}`), /locked|does not belong/, `episode ${no}`);
  }
  // A reader that serves another chapter's (or title's, or host's) images is refused.
  await assert.rejects(() => module.extractImages("https://toonary.com/content/fixture-alpha/episode/2"), /does not belong to the selected chapter/);
  await assert.rejects(async () => (await make({ chapter: fx["chapter-foreign"] })).extractImages("https://toonary.com/content/fixture-alpha/episode/1"), /does not belong to the selected chapter/);
  await assert.rejects(async () => (await make({ chapter: fx["chapter-offhost"] })).extractImages("https://toonary.com/content/fixture-alpha/episode/1"), /does not belong to the selected chapter/);
  await assert.rejects(async () => (await make({ chapter: fx["chapter-locked"] })).extractImages("https://toonary.com/content/fixture-alpha/episode/1"), /not readable/);

  // Fail-closed gate on every handler.
  for (const [variant, pattern] of [["details-nc", /rated NC/], ["details-r", /rated R/], ["details-yaoi", /yaoi/i], ["details-nogenre", /genres could not be read/]]) {
    const gated = await make({ details: fx[variant] });
    await assert.rejects(() => gated.extractDetails("https://toonary.com/content/fixture-alpha"), pattern, variant);
    await assert.rejects(() => gated.extractChapters("https://toonary.com/content/fixture-alpha"), /adult\/mature content is excluded/, variant);
    await assert.rejects(() => gated.extractImages("https://toonary.com/content/fixture-alpha/episode/1"), /adult\/mature content is excluded/, variant);
  }
  // A title page whose data belongs to another slug is not accepted.
  await assert.rejects(async () => (await make({ details: fx["details-wrong-slug"] })).extractDetails("https://toonary.com/content/fixture-alpha"), /did not contain title data/);

  await assert.rejects(() => module.extractDetails("https://example.com/content/x"), /Invalid Toonary/);
  await assert.rejects(() => module.extractChapters("https://toonary.com/latest"), /Invalid Toonary/);
  await assert.rejects(() => module.extractImages("https://toonary.com/content/fixture-alpha"), /Invalid Toonary/);
  await assert.rejects(() => module.extractImages("https://toonary.com/content/fixture-alpha/episode/x"), /Invalid Toonary/);
});

test("Toonary treats a missing pager as one page, hides harem-premise and reviewed titles, and skips NC queries", async () => {
  const dir = "modules/toonary/fixtures";
  const single = await text(`${dir}/search-single.html`);
  const harem = await text(`${dir}/details-harem.html`);
  const empty = await text(`${dir}/search-empty.html`);
  const requests = [];
  const module = await loadModule("modules/toonary/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url) => {
      requests.push(url);
      if (url.includes("/latest?")) return response(url.includes("q=nothing") ? empty : single);
      return response(harem);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const result = plain(await module.searchResults("dandadan", 1));
  assert.deepEqual(result.items.map((item) => item.id.split("/").pop()), ["fixture-alpha"]);
  assert.equal(result.hasMore, false);
  assert.equal(requests.filter((url) => url.includes("/latest?")).length, 1, "a single page needs no further site page");
  assert.deepEqual(plain(await module.searchResults("nothing", 1)), { items: [], hasMore: false });
  for (const query of ["NC", "nc", " NC "]) {
    const before = requests.length;
    assert.deepEqual(plain(await module.searchResults(query, 1)), { items: [], hasMore: false });
    assert.equal(requests.length, before);
  }
  await assert.rejects(() => module.extractDetails("https://toonary.com/content/fixture-alpha"), /harem premise/);
  await assert.rejects(() => module.extractChapters("https://toonary.com/content/fixture-alpha"), /harem premise/);
  await assert.rejects(() => module.extractImages("https://toonary.com/content/fixture-alpha/episode/1"), /harem premise/);
});

test("MangaSwan gates titles by explicit-word screen and snapshot, lists chapters through the theme's AJAX paging, and binds images to the checked owner", async () => {
  const dir = "modules/mangaswan/fixtures";
  const fx = {};
  for (const name of ["home", "search", "search-empty", "details", "details-adult", "details-nodesc", "details-short", "details-long", "chapter", "chapter-foreign", "chapter-noimages", "chapter-noowner"]) {
    fx[name] = await text(`${dir}/${name}.html`);
  }
  fx.ajaxChapters = await text(`${dir}/ajax-chapters.json`);
  fx.ajaxGrid = await text(`${dir}/ajax-grid.json`);
  const manifest = await json("modules/mangaswan/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["www.mangaswan.com", "cdn.mangaswan.com"]);
  const source = await text("modules/mangaswan/index.js");
  let mode = "ok";
  const calls = [];
  const load = () => loadModule("modules/mangaswan/index.js", {
    fetchv2: async (url, headers, method, body) => {
      assert.equal(typeof url, "string");
      assert.equal(new URL(url).hostname, "www.mangaswan.com");
      assert.equal(headers["User-Agent"], undefined, "no browser User-Agent is faked");
      calls.push({ url, method, body });
      if (mode === "challenge") return response("<html><head><title>Just a moment...</title></head><body>cf-browser-verification</body></html>", 403);
      if (mode === "empty") return response("   ");
      if (/admin-ajax\.php$/.test(url)) {
        assert.equal(method, "POST");
        assert.match(body, /action=mangaverse_load_more/);
        assert.match(body, /nonce=abc123def4/);
        if (mode === "stale-nonce" && /nonce=abc123def4/.test(body) && !calls.some((c) => c.refreshed)) {
          calls[calls.length - 1].refreshed = true;
          return response("0", 403);
        }
        if (/type=series_grid/.test(body)) return response(fx.ajaxGrid);
        if (/type=series&/.test(body) && /category_id=278/.test(body)) return response(fx.ajaxChapters);
        throw new Error(`Unexpected AJAX body: ${body}`);
      }
      if (/\/en\/\?s=nothing/.test(url)) return response(fx["search-empty"]);
      if (/\/en\/\?s=/.test(url)) return response(fx.search);
      if (/\/en\/$/.test(url)) return response(fx.home);
      if (/\/manga\/(?:my-dress-up-darling|goodnight-punpun)\.html$/.test(url)) return response(fx.details);
      if (/\/fixture-long\/fixture-long-chapter-3\.html$/.test(url)) return response(fx.chapter.replace("manga/fixture-alpha.html", "manga/fixture-long.html"));
      if (/\/manga\/fixture-adult\.html$/.test(url)) return response(fx["details-adult"]);
      if (/\/manga\/fixture-nodesc\.html$/.test(url)) return response(fx["details-nodesc"]);
      if (/\/manga\/fixture-beta\.html$/.test(url)) return response(fx["details-short"]);
      if (/\/manga\/fixture-long\.html$/.test(url)) return response(fx["details-long"]);
      if (/\/manga\/fixture-alpha\.html$/.test(url)) return response(fx.details);
      if (/\/manga\/fixture-unknown\.html$/.test(url)) return response(fx.details.replace("Fixture Alpha", "Fixture Unknown"));
      if (/\/fixture-alpha\/fixture-alpha-chapter-12\.html$/.test(url)) return response(mode === "no-images" ? fx["chapter-noimages"] : mode === "foreign" ? fx["chapter-foreign"] : mode === "no-owner" ? fx["chapter-noowner"] : fx.chapter);
      if (/\/fixture-beta\/fixture-beta-chapter-1\.html$/.test(url)) return response(fx.chapter); // owner link names fixture-alpha
      if (/\/fixture-adult\/fixture-adult-chapter-3\.html$/.test(url)) return response(fx.chapter.replace("manga/fixture-alpha.html", "manga/fixture-adult.html"));
      if (/\/fixture-alpha\/fixture-alpha-chapter-9\.html$/.test(url)) return response(fx.chapter.replace("manga/fixture-alpha.html", "manga/fixture-beta.html"));
      throw new Error(`Unexpected URL: ${url}`);
    },
    setTimeout: (fn) => fn(),
  });
  let module = await load();
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const ids = (result) => plain(result.items.map((item) => item.title));

  // Search: clean titles are kept, the explicit one is dropped, entities are decoded, chapter hits are ignored.
  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(ids(search), ["Fixture Alpha", "Fixture Beta's Day"]);
  assert.equal(search.hasMore, false);
  assert.equal(search.items[0].id, "https://www.mangaswan.com/en/manga/fixture-alpha.html");
  assert.equal(search.items[0].image, "https://www.mangaswan.com/wp-content/uploads/fixture-alpha.webp");
  assert.equal(search.items[1].image, "");
  assert.match(calls.find((call) => call.url.includes("?s=")).url, /\/en\/\?s=fixture&lang=en$/);
  assert.deepEqual(plain(await module.searchResults("nothing", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("   ", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("fixture", 2)), { items: [], hasMore: false });

  // Home: featured and all-series sections; adult and over-long titles are hidden.
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["featured", "all"]);
  assert.deepEqual(plain(home.sections[0].items.map((item) => item.title)), ["Fixture Alpha"]);
  assert.deepEqual(plain(home.sections[1].items.map((item) => item.title)), ["Fixture Alpha", "Fixture Beta's Day", "Fixture Unknown"]);

  // Feed page 2 goes through the theme's AJAX endpoint with the page nonce.
  const feed = await module.discoveryFeed("all", 2);
  assert.deepEqual(ids(feed), ["Fixture Beta's Day"]);
  assert.equal(feed.hasMore, false);
  assert.deepEqual(ids(await module.discoveryFeed("featured", 1)), ["Fixture Alpha"]);

  // Details.
  const alpha = "https://www.mangaswan.com/en/manga/fixture-alpha.html";
  const details = await module.extractDetails(alpha);
  assert.equal(details.title, "Fixture Alpha");
  assert.match(details.description, /bakery/);
  assert.equal(details.image, "https://www.mangaswan.com/wp-content/uploads/fixture-alpha.webp");
  await assert.rejects(() => module.extractDetails("https://www.mangaswan.com/en/manga/fixture-adult.html"), /adult content is excluded/);
  await assert.rejects(() => module.extractDetails("https://www.mangaswan.com/en/manga/fixture-nodesc.html"), /cannot be checked/);
  await assert.rejects(() => module.extractDetails("https://evil.example/en/manga/fixture-alpha.html"), /Invalid MangaSwan series/);
  await assert.rejects(() => module.extractDetails("https://www.mangaswan.com/en/fixture-alpha/fixture-alpha-chapter-1.html"), /Invalid MangaSwan series/);

  // Chapters: first 10 from the title page, the rest through AJAX; only this title's directory is accepted.
  const chapters = await module.extractChapters(alpha);
  assert.equal(chapters.length, 13);
  assert.equal(chapters[0].title, "Chapter 12");
  assert.equal(chapters[0].number, 12);
  assert.equal(chapters[0].id, "https://www.mangaswan.com/en/fixture-alpha/fixture-alpha-chapter-12.html");
  assert.equal(chapters.at(-1).number, 0.5);
  assert.equal(new Set(chapters.map((chapter) => chapter.id)).size, 13);
  assert.ok(chapters.every((chapter) => chapter.id.startsWith("https://www.mangaswan.com/en/fixture-alpha/")));
  const shortList = await module.extractChapters("https://www.mangaswan.com/en/manga/fixture-beta.html");
  assert.deepEqual(plain(shortList.map((chapter) => chapter.number)), [3, 2, 1]);
  await assert.rejects(() => module.extractChapters("https://www.mangaswan.com/en/manga/fixture-long.html"), /too long to list completely/);
  // Hidden titles are refused everywhere by direct id: too long for the time limit, or hidden in the reviewed snapshot.
  await assert.rejects(() => module.extractDetails("https://www.mangaswan.com/en/manga/fixture-long.html"), /too long to list completely/);
  await assert.rejects(() => module.extractImages("https://www.mangaswan.com/en/fixture-long/fixture-long-chapter-3.html"), /too long to list completely/);
  for (const hidden of ["my-dress-up-darling", "goodnight-punpun"]) {
    await assert.rejects(() => module.extractDetails(`https://www.mangaswan.com/en/manga/${hidden}.html`), /adult content is excluded/);
    await assert.rejects(() => module.extractChapters(`https://www.mangaswan.com/en/manga/${hidden}.html`), /adult content is excluded/);
  }
  await assert.rejects(() => module.extractChapters("https://www.mangaswan.com/en/manga/fixture-adult.html"), /adult content is excluded/);

  // Images: only the page images of the entry content, deduplicated, on the CDN host, with the Referer.
  const pages = await module.extractImages(chapters[0].id);
  assert.equal(pages.length, 3);
  assert.equal(pages[0].url, "https://cdn.mangaswan.com/cdn/Fixture%20EN/Fixture%20Alpha/Chapter%2012/page-0001.webp");
  assert.equal(pages[0].headers.Referer, "https://www.mangaswan.com/");
  assert.ok(pages.every((page) => new URL(page.url).hostname === "cdn.mangaswan.com"));

  // Ownership: a chapter reference whose owner is another/unscreened title is refused.
  await assert.rejects(() => module.extractImages("https://www.mangaswan.com/en/fixture-adult/fixture-adult-chapter-3.html"), /adult content is excluded/);
  await assert.rejects(() => module.extractImages("https://www.mangaswan.com/en/fixture-alpha/fixture-alpha-chapter-9.html"), /does not belong to the title that was checked/);
  await assert.rejects(() => module.extractImages("https://www.mangaswan.com/en/manga/fixture-alpha.html"), /Invalid MangaSwan chapter/);
  await assert.rejects(() => module.extractImages("https://evil.example/en/fixture-alpha/fixture-alpha-chapter-12.html"), /Invalid MangaSwan chapter/);

  // Failure modes throw instead of returning partial data.
  mode = "no-images"; module = await load();
  await assert.rejects(() => module.extractImages(chapters[0].id), /no readable pages/);
  mode = "foreign"; module = await load();
  await assert.rejects(() => module.extractImages(chapters[0].id), /unsupported host/);
  mode = "no-owner"; module = await load();
  await assert.rejects(() => module.extractImages(chapters[0].id), /does not name its series/);
  mode = "challenge"; module = await load();
  await assert.rejects(() => module.searchResults("fixture", 1), /bot-check/);
  mode = "empty"; module = await load();
  await assert.rejects(() => module.discoveryHome(), /empty response/);
  mode = "stale-nonce"; module = await load();
  assert.deepEqual(ids(await module.discoveryFeed("all", 2)), ["Fixture Beta's Day"]);

  // Source-level guards (the module never fakes a browser identity or reads outside its hosts).
  assert.ok(!/User-Agent/i.test(source));
  assert.ok(source.includes("does not belong to the title that was checked"));
});

test("MangaClub gates titles by explicit-word screen and snapshot, lists chapters through the theme's AJAX paging, and binds images to the checked owner", async () => {
  const dir = "modules/mangaclub/fixtures";
  const fx = {};
  for (const name of ["home", "search", "search-empty", "details", "details-adult", "details-nodesc", "details-short", "details-long", "chapter", "chapter-foreign", "chapter-noimages", "chapter-noowner"]) {
    fx[name] = await text(`${dir}/${name}.html`);
  }
  fx.ajaxChapters = await text(`${dir}/ajax-chapters.json`);
  fx.ajaxGrid = await text(`${dir}/ajax-grid.json`);
  const manifest = await json("modules/mangaclub/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["www.mangaclub.net", "mangaclub.net", "cdn.mangaclub.net", "www.mangaswan.com"]);
  const source = await text("modules/mangaclub/index.js");
  let mode = "ok";
  const calls = [];
  const load = () => loadModule("modules/mangaclub/index.js", {
    fetchv2: async (url, headers, method, body) => {
      assert.equal(typeof url, "string");
      assert.equal(new URL(url).hostname, "www.mangaclub.net");
      assert.equal(headers["User-Agent"], undefined, "no browser User-Agent is faked");
      calls.push({ url, method, body });
      if (mode === "challenge") return response("<html><head><title>Just a moment...</title></head><body>cf-browser-verification</body></html>", 403);
      if (mode === "empty") return response("   ");
      if (/admin-ajax\.php$/.test(url)) {
        assert.equal(method, "POST");
        assert.match(body, /action=mangaverse_load_more/);
        assert.match(body, /nonce=abc123def4/);
        if (mode === "stale-nonce" && /nonce=abc123def4/.test(body) && !calls.some((c) => c.refreshed)) {
          calls[calls.length - 1].refreshed = true;
          return response("0", 403);
        }
        if (/type=series_grid/.test(body)) return response(fx.ajaxGrid);
        if (/type=series&/.test(body) && /category_id=278/.test(body)) return response(fx.ajaxChapters);
        throw new Error(`Unexpected AJAX body: ${body}`);
      }
      if (/\/de\/\?s=nothing/.test(url)) return response(fx["search-empty"]);
      if (/\/de\/\?s=/.test(url)) return response(fx.search);
      if (/\/de\/$/.test(url)) return response(fx.home);
      if (/\/fixture-long\/fixture-long-kapitel-3\.html$/.test(url)) return response(fx.chapter.replace("manga/fixture-alpha.html", "manga/fixture-long.html"));
      if (/\/manga\/fixture-adult\.html$/.test(url)) return response(fx["details-adult"]);
      if (/\/manga\/fixture-german\.html$/.test(url)) return response(fx.details.replace("Two friends open a tiny bakery", "Eine Verführung im Schlafgemach"));
      if (/\/manga\/fixture-nodesc\.html$/.test(url)) return response(fx["details-nodesc"]);
      if (/\/manga\/fixture-beta\.html$/.test(url)) return response(fx["details-short"]);
      if (/\/manga\/fixture-long\.html$/.test(url)) return response(fx["details-long"]);
      if (/\/manga\/fixture-alpha\.html$/.test(url)) return response(fx.details);
      if (/\/manga\/fixture-unknown\.html$/.test(url)) return response(fx.details.replace("Fixture Alpha", "Fixture Unknown"));
      if (/\/fixture-alpha\/fixture-alpha-kapitel-12\.html$/.test(url)) return response(mode === "no-images" ? fx["chapter-noimages"] : mode === "foreign" ? fx["chapter-foreign"] : mode === "no-owner" ? fx["chapter-noowner"] : fx.chapter);
      if (/\/fixture-beta\/fixture-beta-kapitel-1\.html$/.test(url)) return response(fx.chapter); // owner link names fixture-alpha
      if (/\/fixture-adult\/fixture-adult-kapitel-3\.html$/.test(url)) return response(fx.chapter.replace("manga/fixture-alpha.html", "manga/fixture-adult.html"));
      if (/\/fixture-alpha\/fixture-alpha-kapitel-9\.html$/.test(url)) return response(fx.chapter.replace("manga/fixture-alpha.html", "manga/fixture-beta.html"));
      throw new Error(`Unexpected URL: ${url}`);
    },
    setTimeout: (fn) => fn(),
  });
  let module = await load();
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const ids = (result) => plain(result.items.map((item) => item.title));

  // Search: clean titles are kept, the explicit one is dropped, entities are decoded, chapter hits are ignored.
  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(ids(search), ["Fixture Alpha", "Fixture Beta's Day"]);
  assert.equal(search.hasMore, false);
  assert.equal(search.items[0].id, "https://www.mangaclub.net/de/manga/fixture-alpha.html");
  assert.equal(search.items[0].image, "https://www.mangaclub.net/wp-content/uploads/fixture-alpha.webp");
  assert.equal(search.items[1].image, "");
  assert.match(calls.find((call) => call.url.includes("?s=")).url, /\/de\/\?s=fixture&lang=de$/);
  assert.deepEqual(plain(await module.searchResults("nothing", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("   ", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("fixture", 2)), { items: [], hasMore: false });

  // Home: the all-series section (the German home has no featured slider); adult and over-long titles are hidden.
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["all"]);
  assert.deepEqual(plain(home.sections[0].items.map((item) => item.title)), ["Fixture Alpha", "Fixture Beta's Day", "Fixture Unknown"]);

  // Feed page 2 goes through the theme's AJAX endpoint with the page nonce.
  const feed = await module.discoveryFeed("all", 2);
  assert.deepEqual(ids(feed), ["Fixture Beta's Day"]);
  assert.equal(feed.hasMore, false);

  // Details.
  const alpha = "https://www.mangaclub.net/de/manga/fixture-alpha.html";
  const details = await module.extractDetails(alpha);
  assert.equal(details.title, "Fixture Alpha");
  assert.match(details.description, /bakery/);
  assert.equal(details.image, "https://www.mangaclub.net/wp-content/uploads/fixture-alpha.webp");
  await assert.rejects(() => module.extractDetails("https://www.mangaclub.net/de/manga/fixture-adult.html"), /adult content is excluded/);
  await assert.rejects(() => module.extractDetails("https://www.mangaclub.net/de/manga/fixture-nodesc.html"), /cannot be checked/);
  await assert.rejects(() => module.extractDetails("https://www.mangaclub.net/de/manga/fixture-german.html"), /adult content is excluded/);
  await assert.rejects(() => module.extractDetails("https://evil.example/de/manga/fixture-alpha.html"), /Invalid MangaClub series/);
  await assert.rejects(() => module.extractDetails("https://www.mangaclub.net/de/fixture-alpha/fixture-alpha-kapitel-1.html"), /Invalid MangaClub series/);

  // Chapters: first 10 from the title page, the rest through AJAX; only this title's directory is accepted.
  const chapters = await module.extractChapters(alpha);
  assert.equal(chapters.length, 13);
  assert.equal(chapters[0].title, "Kapitel 12");
  assert.equal(chapters[0].number, 12);
  assert.equal(chapters[0].id, "https://www.mangaclub.net/de/fixture-alpha/fixture-alpha-kapitel-12.html");
  assert.equal(chapters.at(-1).number, 0.5);
  assert.equal(new Set(chapters.map((chapter) => chapter.id)).size, 13);
  assert.ok(chapters.every((chapter) => chapter.id.startsWith("https://www.mangaclub.net/de/fixture-alpha/")));
  const shortList = await module.extractChapters("https://www.mangaclub.net/de/manga/fixture-beta.html");
  assert.deepEqual(plain(shortList.map((chapter) => chapter.number)), [3, 2, 1]);
  await assert.rejects(() => module.extractChapters("https://www.mangaclub.net/de/manga/fixture-long.html"), /too long to list completely/);
  await assert.rejects(() => module.extractDetails("https://www.mangaclub.net/de/manga/fixture-long.html"), /too long to list completely/);
  await assert.rejects(() => module.extractImages("https://www.mangaclub.net/de/fixture-long/fixture-long-kapitel-3.html"), /too long to list completely/);
  await assert.rejects(() => module.extractChapters("https://www.mangaclub.net/de/manga/fixture-adult.html"), /adult content is excluded/);

  // Images: only the page images of the entry content, deduplicated, on the CDN host, with the Referer.
  const pages = await module.extractImages(chapters[0].id);
  assert.equal(pages.length, 3);
  assert.equal(pages[0].url, "https://cdn.mangaclub.net/cdn/Fixture%20EN/Fixture%20Alpha/Kapitel%2012/page-0001.webp");
  assert.equal(pages[0].headers.Referer, "https://www.mangaclub.net/");
  assert.ok(pages.every((page) => new URL(page.url).hostname === "cdn.mangaclub.net"));

  // Ownership: a chapter reference whose owner is another/unscreened title is refused.
  await assert.rejects(() => module.extractImages("https://www.mangaclub.net/de/fixture-adult/fixture-adult-kapitel-3.html"), /adult content is excluded/);
  await assert.rejects(() => module.extractImages("https://www.mangaclub.net/de/fixture-alpha/fixture-alpha-kapitel-9.html"), /does not belong to the title that was checked/);
  await assert.rejects(() => module.extractImages("https://www.mangaclub.net/de/manga/fixture-alpha.html"), /Invalid MangaClub chapter/);
  await assert.rejects(() => module.extractImages("https://evil.example/de/fixture-alpha/fixture-alpha-kapitel-12.html"), /Invalid MangaClub chapter/);

  // Failure modes throw instead of returning partial data.
  mode = "no-images"; module = await load();
  await assert.rejects(() => module.extractImages(chapters[0].id), /no readable pages/);
  mode = "foreign"; module = await load();
  await assert.rejects(() => module.extractImages(chapters[0].id), /unsupported host/);
  mode = "no-owner"; module = await load();
  await assert.rejects(() => module.extractImages(chapters[0].id), /does not name its series/);
  mode = "challenge"; module = await load();
  await assert.rejects(() => module.searchResults("fixture", 1), /bot-check/);
  mode = "empty"; module = await load();
  await assert.rejects(() => module.discoveryHome(), /empty response/);
  mode = "stale-nonce"; module = await load();
  assert.deepEqual(ids(await module.discoveryFeed("all", 2)), ["Fixture Beta's Day"]);

  // Source-level guards (the module never fakes a browser identity or reads outside its hosts).
  assert.ok(!/User-Agent/i.test(source));
  assert.ok(source.includes("does not belong to the title that was checked"));
});

test("ManhuaPan serves only reviewed titles, refuses hidden/unknown ids and locked or foreign data, and labels variant chapters", async () => {
  const dir = "modules/manhuapan/fixtures";
  const fx = {
    home: await text(`${dir}/home.json`),
    details: await text(`${dir}/details.json`),
    locked: await text(`${dir}/details-locked.json`),
    adultTag: await text(`${dir}/details-adult-tag.json`),
    mismatch: await text(`${dir}/details-mismatch.json`),
    chapter: await text(`${dir}/chapter.json`),
    otherTitle: await text(`${dir}/chapter-other-title.json`),
    foreignImage: await text(`${dir}/chapter-foreign-image.json`),
  };
  const manifest = await json("modules/manhuapan/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["www.manhuapan.com", "img.fzacg.com"]);
  assert.equal(manifest.language, "zh");
  const source = await text("modules/manhuapan/index.js");
  const snapshot = JSON.parse(source.match(/const SNAPSHOT = (\{.*\});/)[1]);
  assert.ok(snapshot.clean.length >= 60, "at least 60 reviewed-clean titles");
  const cleanSlugs = new Set(snapshot.clean.map((row) => row[0]));
  assert.equal(snapshot.hidden.filter((slug) => cleanSlugs.has(slug)).length, 0, "no title is both clean and hidden");
  for (const adult of ["quanyuan-aomijia", "yishijie-shushu", "qing-zhi-luwei", "gantz", "wo-bei-shui-chengle-mei", "zai-yishijie-migong-kai-hougong", "darkness", "strawberry-100"]) {
    assert.ok(snapshot.hidden.includes(adult) && !cleanSlugs.has(adult), `${adult} must be hidden`);
  }

  const plain = (value) => JSON.parse(JSON.stringify(value));
  const calls = [];
  let mode = "ok";
  const bodies = { ok: fx.details, locked: fx.locked, adultTag: fx.adultTag, mismatch: fx.mismatch };
  const ctx = await loadModule("modules/manhuapan/index.js", {
    fetchv2: async (url, headers) => {
      calls.push(url);
      assert.equal(headers.Referer, "https://www.manhuapan.com/");
      assert.ok(["www.manhuapan.com", "img.fzacg.com"].includes(new URL(url).hostname));
      if (new URL(url).hostname === "img.fzacg.com") {
        assert.equal(headers.Range, "bytes=0-1023");
        return response("", mode === "dead-images" ? 404 : 206);
      }
      if (mode === "challenge") return response("<html><title>Just a moment...</title>cf-chl-captcha</html>", 403);
      if (mode === "empty") return response("  ");
      if (/\/__data\.json$/.test(url) && new URL(url).pathname === "/__data.json") return response(fx.home);
      const chapterMatch = new URL(url).pathname.match(/^\/([^/]+)\/([^/]+)\/__data\.json$/);
      if (chapterMatch) {
        if (mode === "other-title") return response(fx.otherTitle);
        if (mode === "foreign-image") return response(fx.foreignImage);
        if (chapterMatch[2] === "missing") return response("<html>404</html>", 404);
        return response(fx.chapter);
      }
      return response(bodies[mode] || fx.details);
    },
  });
  const id = "https://www.manhuapan.com/naruto/";

  // Search / listings come from the shipped snapshot only.
  const search = await ctx.searchResults("火影", 1);
  assert.deepEqual(plain(search.items.map((item) => item.title)), ["火影忍者"]);
  assert.equal(search.items[0].id, id);
  assert.equal(search.items[0].image, "https://www.manhuapan.com/img/manhua/1.jpg");
  const noCover = (await ctx.searchResults("柯南", 1)).items[0];
  assert.equal(noCover.image, "https://www.manhuapan.com/img/manhua/none.jpg", "titles without a cover file use the site placeholder");
  assert.equal((await ctx.searchResults("zzzxqv123", 1)).items.length, 0);
  for (const adult of ["后宫", "成人", "ecchi", "夜之蜜语", "天降之物"]) assert.equal((await ctx.searchResults(adult, 1)).items.length, 0, adult);
  assert.equal(calls.length, 0, "search must not touch the network");
  const home = await ctx.discoveryHome();
  assert.equal(home.sections[0].items[0].id, id, "latest feed puts the freshly updated reviewed title first");
  for (const item of home.sections.flatMap((section) => section.items)) {
    assert.ok(cleanSlugs.has(decodeURIComponent(new URL(item.id).pathname.split("/")[1])));
    assert.notEqual(item.id, "https://www.manhuapan.com/fixture-adult/");
  }

  // Details and chapters.
  const details = await ctx.extractDetails(id);
  assert.equal(details.title, "火影忍者");
  assert.deepEqual(plain(details.genres), ["忍者", "热血", "友情"]);
  assert.equal(details.status, "Completed");
  const chapters = await ctx.extractChapters(id);
  assert.deepEqual(plain(chapters.map((chapter) => chapter.title)), [
    "700话", "699话", "699尝鲜版 [试看/尝鲜版]", "博人传第28话", "外传：满月照耀下的路 [外传/特别]",
    "698网友汉化 [非官方/汉化/外文版]", "1话", "3话",
  ], "site order kept, variants labelled, other title's chapter dropped");
  assert.deepEqual(plain(chapters.map((chapter) => chapter.number)), [700, 699, null, null, null, null, 1, 3]);
  assert.ok(chapters.every((chapter) => chapter.id.startsWith("https://www.manhuapan.com/naruto/")));
  assert.equal(chapters[3].id, "https://www.manhuapan.com/naruto/brz28/");

  // Images.
  const pages = await ctx.extractImages("https://www.manhuapan.com/naruto/1/");
  assert.deepEqual(plain(pages.map((page) => page.url)), [
    "https://img.fzacg.com/2020/12/a001.jpg", "https://img.fzacg.com/2020/12/a002.jpg", "https://img.fzacg.com/2020/12/a003.webp",
  ]);
  assert.ok(pages.every((page) => page.headers.Referer === "https://www.manhuapan.com/"));

  // Hidden, unknown and malformed ids are refused without any request.
  calls.length = 0;
  for (const slug of ["gantz", "darkness", "fixture-adult", "not-in-snapshot", "..", "naruto%2F..%2Fgantz"]) {
    const sid = `https://www.manhuapan.com/${slug}/`;
    await assert.rejects(() => ctx.extractDetails(sid), /not available|not in the reviewed|Invalid/, `details ${slug}`);
    await assert.rejects(() => ctx.extractChapters(sid), /not available|not in the reviewed|Invalid/, `chapters ${slug}`);
    await assert.rejects(() => ctx.extractImages(`${sid}1/`), /not available|not in the reviewed|Invalid/, `images ${slug}`);
  }
  for (const bad of ["https://evil.example/naruto/1/", "https://www.manhuapan.com/naruto/", "https://www.manhuapan.com/naruto/1/2/", "https://www.manhuapan.com/naruto/1/?x=1", "naruto"]) {
    await assert.rejects(() => ctx.extractImages(bad), /Invalid|allowlist/, bad);
  }
  await assert.rejects(() => ctx.extractDetails("https://www.manhuapan.com/naruto/1/"), /Invalid/);
  assert.equal(calls.length, 0, "refused ids must not reach the network");

  // Live safety re-checks.
  mode = "locked";
  await assert.rejects(() => ctx.extractChapters(id), /locked or paid/);
  mode = "adultTag";
  await assert.rejects(() => ctx.extractDetails(id), /not available/);
  await assert.rejects(() => ctx.extractChapters(id), /not available/);
  mode = "mismatch";
  await assert.rejects(() => ctx.extractChapters(id), /does not match the reviewed/);
  mode = "other-title";
  await assert.rejects(() => ctx.extractImages("https://www.manhuapan.com/naruto/1/"), /does not belong/);
  mode = "foreign-image";
  await assert.rejects(() => ctx.extractImages("https://www.manhuapan.com/naruto/1/"), /unsupported page image/);
  mode = "dead-images";
  await assert.rejects(() => ctx.extractImages("https://www.manhuapan.com/naruto/1/"), /pages are missing on the site/);
  mode = "ok";
  await assert.rejects(() => ctx.extractImages("https://www.manhuapan.com/naruto/missing/"), /HTTP 404/);
  mode = "challenge";
  await assert.rejects(() => ctx.extractDetails(id), /HTTP 403|challenge/);
  mode = "empty";
  await assert.rejects(() => ctx.extractDetails(id), /empty response/);
});

test("Komikcast parses search, feeds, details, chapters and reader images behind the adult gate", async () => {
  const dir = "modules/komikcast/fixtures";
  const fx = {};
  for (const name of ["search", "catalogue", "search-empty", "details", "details-ecchi", "details-nogenre", "details-novel", "details-yuri", "chapter", "chapter-noimages", "chapter-noowner", "chapter-foreign", "blocked-challenge"]) {
    fx[name] = await text(`${dir}/${name}.html`);
  }
  const manifest = await json("modules/komikcast/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["komikcast.ac", "v2.komikcast.ac", "komikcast-media.sgp1.vultrobjects.com"]);
  assert.equal(manifest.language, "id");
  assert.equal(manifest.baseURL, "https://v2.komikcast.ac");
  assert.equal(manifest.contentType, "pageImages");
  assert.ok(manifest.limits.timeoutMilliseconds <= 30000);
  const requests = [];
  const make = (overrides = {}) => loadModule("modules/komikcast/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url, headers) => {
      requests.push(url);
      assert.equal(headers.Referer, "https://v2.komikcast.ac/");
      assert.match(url, /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/, `not strict RFC 3986: ${url}`);
      for (const [pattern, body] of Object.entries(overrides)) if (new RegExp(pattern).test(url)) return typeof body === "object" ? body : response(body);
      if (url.includes("sort=updated") || url.includes("sort=popular")) return response(fx.catalogue);
      if (url.includes("q=zzz")) return response(fx["search-empty"]);
      if (url.includes("q=fixture")) return response(fx.search);
      if (url.endsWith("comic=moriagaranai-date") || url.endsWith("comic=fixture-unknown-clean")) return response(fx.details);
      if (url.endsWith("comic=fixture-unknown-ecchi")) return response(fx["details-ecchi"]);
      if (url.endsWith("chapter=431632")) return response(fx.chapter);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const module = await make();

  // Snapshot-blocked, wrong-format and adult-named cards are dropped without a
  // request; snapshot-safe cards pass; unknown cards are checked on their own
  // title page (Ecchi dropped).
  const feed = await module.discoveryFeed("latest", 1);
  assert.deepEqual(plain(feed.items.map((item) => item.id)), [
    "https://v2.komikcast.ac/index.php?comic=moriagaranai-date",
    "https://v2.komikcast.ac/index.php?comic=tenmaku-no-jaadugar",
    "https://v2.komikcast.ac/index.php?comic=fixture-unknown-clean",
  ]);
  for (const hidden of ["valhalla-otintin-brothel", "fixture-unknown-ecchi", "fixture-novel", "fixture-sex-title", "fixture-zero", "fixture-waiting", "the-first-night-with-the-duke", "fixture-plain-slug-oppai-momitai", "immature-succubus"]) {
    assert.ok(!feed.items.some((item) => item.id.endsWith(hidden)), `${hidden} must be hidden`);
  }
  assert.ok(!requests.some((url) => /valhalla|fixture-novel|fixture-sex|fixture-zero|fixture-waiting|first-night|oppai|succubus/.test(url)), "hidden cards cost no request");
  assert.equal(feed.hasMore, true);
  assert.ok(feed.items[0].image.startsWith("https://v2.komikcast.ac/image.php?id="));

  const search = await module.searchResults("fixture", 1);
  assert.deepEqual(plain(search.items.map((item) => item.title)), ["Moriagaranai Date"]);
  assert.equal(search.hasMore, false);
  assert.deepEqual(plain(await module.searchResults("zzz", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("   ", 1)), { items: [], hasMore: false });

  const series = "https://v2.komikcast.ac/index.php?comic=moriagaranai-date";
  const details = await module.extractDetails(series);
  assert.equal(details.title, "Moriagaranai Date");
  assert.equal(details.author, "Suzuyuki");
  assert.deepEqual(plain(details.genres), ["Comedy", "Slice of Life", "Romance", "Josei"]);
  assert.equal(details.status, "Berjalan");
  assert.equal(details.format, "Manga");
  assert.ok(details.description.startsWith("Kencan yang Gagal"));
  assert.equal(details.image, "https://v2.komikcast.ac/image.php?id=171993&variant=cover");

  const chapters = await module.extractChapters(series);
  assert.equal(chapters.length, 28);
  assert.deepEqual(plain([chapters[0].title, chapters[0].number, chapters[0].releaseDate, chapters[0].language]), ["Chapter 25", 25, "2026-12-22", "id"]);
  assert.equal(chapters[0].id, "https://v2.komikcast.ac/index.php?chapter=431632");
  assert.ok(chapters.some((chapter) => chapter.number === 23.5));
  assert.equal(new Set(chapters.map((chapter) => chapter.id)).size, 28);

  const pages = await module.extractImages(chapters[0].id);
  assert.equal(pages.length, 23);
  assert.match(pages[1].url, /^https:\/\/komikcast-media\.sgp1\.vultrobjects\.com\/komikcast-ac\/library\/manga\/moriagaranai-date\/chapter-0025\/0002-[0-9a-f]+\.webp$/);
  assert.equal(pages[0].headers.Referer, "https://v2.komikcast.ac/");
  assert.equal(new Set(pages.map((page) => page.url)).size, 23);

  const before = requests.length;
  const home = await module.discoveryHome();
  assert.deepEqual(plain(home.sections.map((section) => section.id)), ["popular", "latest"]);
  assert.ok(requests.length - before <= 2, "cold home is at most two listing requests");
  assert.ok(requests.some((url) => url.endsWith("index.php?page=catalog&sort=popular")));
  assert.ok(requests.some((url) => url.endsWith("index.php?page=catalog&sort=updated&p=2")) === false);
  await module.discoveryFeed("latest", 2);
  assert.ok(requests.some((url) => url.endsWith("index.php?page=catalog&sort=updated&p=2")));

  await assert.rejects(() => module.extractDetails("https://example.com/index.php?comic=x"), /Invalid Komikcast/);
  await assert.rejects(() => module.extractDetails("https://v2.komikcast.ac/index.php?chapter=1"), /Invalid Komikcast/);
  await assert.rejects(() => module.extractImages(series), /Invalid Komikcast/);
  await assert.rejects(() => module.extractImages("https://example.com/index.php?chapter=431632"), /Invalid Komikcast/);
});

test("Komikcast refuses adult titles everywhere, binds chapters to their title and fails closed", async () => {
  const dir = "modules/komikcast/fixtures";
  const read = async (name) => text(`${dir}/${name}.html`);
  const fx = { search: await read("search"), details: await read("details"), chapter: await read("chapter"), challenge: await read("blocked-challenge") };
  const make = (detailsBody, extra = {}) => loadModule("modules/komikcast/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url) => {
      for (const [pattern, body] of Object.entries(extra)) if (new RegExp(pattern).test(url)) return typeof body === "object" ? body : response(body);
      if (url.includes("q=")) return response(fx.search);
      if (url.endsWith("comic=moriagaranai-date")) return response(detailsBody);
      if (url.includes("index.php?chapter=")) return response(fx.chapter);
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  const series = "https://v2.komikcast.ac/index.php?comic=moriagaranai-date";
  const chapterURL = "https://v2.komikcast.ac/index.php?chapter=431632";
  for (const [name, variant, reason] of [
    ["ecchi", "details-ecchi", /Ecchi/],
    ["girls love", "details-yuri", /Girls/],
    ["no genre", "details-nogenre", /genres could not be read/],
    ["novel format", "details-novel", /not a readable comic format/],
  ]) {
    const module = await make(await read(variant));
    await assert.rejects(() => module.extractDetails(series), reason, name);
    await assert.rejects(() => module.extractChapters(series), reason, name);
    await assert.rejects(() => module.extractImages(chapterURL), reason, name);
  }

  // Title/slug word screen on direct ids (details, chapters, images).
  for (const slug of ["i-took-away-the-tyrants-virginity", "oppai-momitai-tte-sakendara-imouto-no-tomodachi-to-tsukiau", "ore-no-pantsu-ga-nerawareteita", "i-stole-the-male-leads-first-night", "the-first-night-with-the-duke", "netorare-tsuihousareta-saikyou-kishi-danchou", "kanojo-wo-charamake", "immature-succubus", "tobioriru-chokuzen-no-doukyuusei-ni-sekkusu-shiyou-to-teianshite-mita"]) {
    const screened = await make(fx.details, { [`comic=${slug}$`]: fx.details });
    await assert.rejects(() => screened.extractDetails(`https://v2.komikcast.ac/index.php?comic=${slug}`), /adult-themed/, slug);
    await assert.rejects(() => screened.extractChapters(`https://v2.komikcast.ac/index.php?comic=${slug}`), /adult-themed/, slug);
  }

  // A chapter that is not listed on its own (checked) title is refused, and so
  // is a chapter page that points at an adult title.
  const stranger = await make(fx.details, { "chapter=999": fx.chapter });
  await assert.rejects(() => stranger.extractImages("https://v2.komikcast.ac/index.php?chapter=999"), /does not belong/);
  const foreign = await make(await read("details-ecchi"), { "chapter=431632": await read("chapter-foreign"), "comic=valhalla-otintin-brothel": await read("details-ecchi") });
  await assert.rejects(() => foreign.extractImages(chapterURL), /Ecchi/);

  // Chapter pages without a series link or without images are refused.
  const noOwner = await make(fx.details, { "chapter=431632": await read("chapter-noowner") });
  await assert.rejects(() => noOwner.extractImages(chapterURL), /did not identify its series/);
  const noImages = await make(fx.details, { "chapter=431632": await read("chapter-noimages") });
  await assert.rejects(() => noImages.extractImages(chapterURL), /incomplete|no readable pages/);

  // Challenge pages, empty bodies and HTTP errors throw.
  await assert.rejects(async () => (await make(fx.challenge)).extractDetails(series), /bot-check/);
  await assert.rejects(async () => (await make("")).extractDetails(series), /empty response/);
  const failing = await make(fx.details, { "comic=moriagaranai-date": { ok: false, status: 403, body: "no" } });
  await assert.rejects(() => failing.extractDetails(series), /HTTP 403/);
});

const leerRetarget = (html, url) => {
  const [, id, slug] = url.match(/\/manga\/([a-z0-9]+)\/([a-z0-9-]+)\//);
  return html.split("aaaa1111").join(id).split("fixture-alpha").join(slug);
};

test("LeerCapitulo parses grids, details, chapters and page images behind the adult gate", async () => {
  const dir = "modules/leercapitulo/fixtures";
  const fx = {
    grid: await text(`${dir}/grid.html`),
    empty: await text(`${dir}/grid-empty.html`),
    details: await text(`${dir}/details.html`),
    ecchi: await text(`${dir}/details-ecchi.html`),
    theme: await text(`${dir}/details-theme.html`),
    nogenre: await text(`${dir}/details-nogenre.html`),
    chapter: await text(`${dir}/chapter.html`),
    emptyChapter: await text(`${dir}/chapter-empty.html`),
  };
  const manifest = await json("modules/leercapitulo/manifest.json");
  assert.equal(manifest.baseURL, "https://www.leercapitulo.co");
  assert.ok(manifest.allowedHosts.includes("*.t34798ndc.com") && manifest.allowedHosts.includes("www.leercapitulo.co") === false ? manifest.allowedHosts.includes("*.leercapitulo.co") : true);
  const requests = [];
  const make = (variant = "") => loadModule("modules/leercapitulo/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url) => {
      requests.push(url);
      assert.match(url, /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/, `not strict RFC 3986: ${url}`);
      if (url.includes("q=zzzz")) return response(fx.empty);
      if (/\/manga\/\?/.test(url)) return response(fx.grid);
      if (url.includes("/leer/")) return response(variant === "empty-chapter" ? fx.emptyChapter : fx.chapter);
      if (url.includes("/manga/")) {
        if (variant === "ecchi") return response(fx.ecchi);
        if (variant === "theme") return response(fx.theme);
        if (variant === "nogenre") return response(fx.nogenre);
        if (url.includes("/zzzz9999/")) return response(fx.details.replace("<h1", "<h2").replace("</h1>", "</h2>"));
        return response(leerRetarget(fx.details, url));
      }
      return response("", 404);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const module = await make();

  // alpha is blocked by nothing and live-checked; the title containing "hentai" never reaches a request.
  const search = plain(await module.searchResults("fixture", 1));
  assert.deepEqual(search.items.map((item) => item.title), ["Fixture Alpha", "Fixture & Beta", "Fixture Unknown"]);
  assert.equal(search.items[0].id, "https://www.leercapitulo.co/manga/aaaa1111/fixture-alpha/");
  assert.equal(search.items[0].image, "https://www.leercapitulo.co/covers/ab/aaaa1111.jpg?v1");
  assert.equal(requests.some((url) => url.includes("dddd4444")), false);
  assert.equal(search.hasMore, true);
  assert.ok(requests.includes("https://www.leercapitulo.co/manga/?q=fixture"));
  assert.deepEqual(plain(await module.searchResults("zzzz", 1)), { items: [], hasMore: false });
  // Adult-themed queries return nothing and make no request.
  const before = requests.length;
  for (const q of ["hentai", "sexo", "ecchi", "yaoi", "milf", "R18"]) assert.deepEqual(plain(await module.searchResults(q, 1)), { items: [], hasMore: false }, q);
  assert.equal(requests.length, before);
  assert.ok(requests.some((url) => url.endsWith("/manga/?q=fixture&page=2")) === false);
  await module.searchResults("fixture", 2);
  assert.ok(requests.some((url) => url.endsWith("/manga/?q=fixture&page=2")));

  const details = plain(await module.extractDetails(search.items[0].id));
  assert.equal(details.title, "Fixture Alpha");
  assert.match(details.description, /^Una historia de prueba & aventuras\.\nSegunda linea\./);
  assert.deepEqual(details.genres, ["Action", "Fantasy"]);
  assert.deepEqual(details.authors, ["Autor Uno", "Autor Dos"]);
  assert.equal(details.status, "Ongoing");
  assert.equal(details.type, "manhwa");
  assert.equal(details.image, "https://www.leercapitulo.co/covers/8f/e060.jpg?v1");

  // Rows of other series and duplicate rows are dropped; newest first.
  const chapters = plain(await module.extractChapters(search.items[0].id));
  assert.deepEqual(chapters.map((chapter) => chapter.number), [2.5, 2, 1]);
  assert.equal(chapters[0].id, "https://www.leercapitulo.co/leer/aaaa1111/fixture-alpha/2.5/");
  assert.ok(chapters.every((chapter) => chapter.language === "es"));
  assert.equal(chapters[2].releaseDate, "2026-12-03T00:00:00.000Z");

  const pages = plain(await module.extractImages("https://www.leercapitulo.co/leer/aaaa1111/fixture-alpha/2/"));
  assert.deepEqual(pages.map((page) => page.url), [1, 2, 3].map((i) => `https://es1s11-1.t34798ndc.com/p${i}.webp`));
  assert.ok(pages.every((page) => page.headers.Referer === "https://www.leercapitulo.co/"));

  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["popular", "latest"]);
  assert.ok(requests.includes("https://www.leercapitulo.co/manga/?sort=popular"));
  assert.ok(requests.includes("https://www.leercapitulo.co/manga/?sort=latest"));
  assert.ok(home.sections[0].items.length >= 1);
  assert.ok(requests.includes("https://www.leercapitulo.co/manga/?sort=popular") && (await module.discoveryFeed("latest", 3)).items.length >= 0);
  assert.ok(requests.includes("https://www.leercapitulo.co/manga/?sort=latest&page=3"));

  await assert.rejects(() => module.extractDetails("https://example.com/manga/aaaa1111/x/"), /Invalid LeerCapitulo/);
  await assert.rejects(() => module.extractImages("https://www.leercapitulo.co/manga/aaaa1111/fixture-alpha/"), /Invalid LeerCapitulo/);
  // A chapter reference whose page belongs to another series is refused.
  await assert.rejects(() => module.extractImages("https://www.leercapitulo.co/leer/aaaa1111/fixture-alpha/9/"), /does not belong/);
  await assert.rejects(() => module.extractImages("https://www.leercapitulo.co/leer/bbbb2222/fixture-beta/2/"), /does not belong/);
  await assert.rejects(() => (make("empty-chapter")).then((m) => m.extractImages("https://www.leercapitulo.co/leer/aaaa1111/fixture-alpha/2/")), /no readable pages/);
});

test("LeerCapitulo refuses adult genres and themes, unreadable genres and the reviewed adult list (fail closed)", async () => {
  const dir = "modules/leercapitulo/fixtures";
  const details = await text(`${dir}/details.html`);
  const ecchi = await text(`${dir}/details-ecchi.html`);
  const theme = await text(`${dir}/details-theme.html`);
  const nogenre = await text(`${dir}/details-nogenre.html`);
  const chapter = await text(`${dir}/chapter.html`);
  const grid = await text(`${dir}/grid.html`);
  const pageFor = { ecchi, theme, nogenre };
  const make = (variant) => loadModule("modules/leercapitulo/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url) => {
      if (/\/manga\/\?/.test(url)) return response(grid);
      return response(url.includes("/leer/") ? chapter : leerRetarget(pageFor[variant] || details, url));
    },
  });
  const series = "https://www.leercapitulo.co/manga/aaaa1111/fixture-alpha/";
  const chapterURL = "https://www.leercapitulo.co/leer/aaaa1111/fixture-alpha/2/";
  for (const variant of ["ecchi", "theme", "nogenre"]) {
    const module = await make(variant);
    await assert.rejects(() => module.extractDetails(series), /adult\/mature/, variant);
    await assert.rejects(() => module.extractChapters(series), /adult\/mature/, variant);
    await assert.rejects(() => module.extractImages(chapterURL), /adult\/mature/, variant);
    assert.deepEqual(JSON.parse(JSON.stringify((await module.searchResults("fixture", 1)).items)), [], variant);
  }
  // An adult-looking title is refused even when its badges look clean.
  const slugModule = await make("");
  await assert.rejects(() => slugModule.extractDetails("https://www.leercapitulo.co/manga/aaaa1111/my-hentai-story/"), /adult\/mature/);
  // Challenge pages are errors, not empty results.
  const blocked = await loadModule("modules/leercapitulo/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async () => response("<html><head><title>Just a moment...</title></head></html>"),
  });
  await assert.rejects(() => blocked.searchResults("fixture", 1), /bot-check/);
});

test("LeerCapitulo uses the reviewed snapshot and caps live lookups per call", async () => {
  const dir = "modules/leercapitulo/fixtures";
  const details = await text(`${dir}/details.html`);
  const card = (id) => `<article class="lc-card"><a class="lc-card-cover" href="/manga/${id}/t-${id}/"><img src="/covers/ab/${id}.jpg"></a><a class="lc-card-name d-block" href="/manga/${id}/t-${id}/">T ${id}</a></article>`;
  const requests = [];
  const make = (ids) => loadModule("modules/leercapitulo/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url) => {
      requests.push(url);
      if (/\/manga\/\?/.test(url)) return response(`<html><input id="f-q">${ids.map(card).join("")}</html>`);
      return response(leerRetarget(details, url));
    },
  });
  const manifest = await text("modules/leercapitulo/index.js");
  const blockedID = (manifest.match(/blocked: "([a-z0-9]+)\|/) || [])[1];
  const knownID = (manifest.match(/known: "([a-z0-9]+)\|/) || [])[1];
  assert.ok(blockedID && knownID, "snapshot must ship blocked and known ids");
  const module = await make([blockedID, knownID, ...Array.from({ length: 8 }, (_, i) => `newid${i}xx`)]);
  const feed = JSON.parse(JSON.stringify(await module.discoveryFeed("popular", 1)));
  assert.equal(feed.items[0].href.includes(`/manga/${knownID}/`), true);
  assert.equal(feed.items.some((item) => item.href.includes(`/manga/${blockedID}/`)), false);
  // grid request + 4 live lookups, the other 4 unknown titles stay hidden.
  assert.equal(requests.length, 5);
  assert.equal(feed.items.length, 5);
});

test("LeerCapitulo word screen hides adult titles/synopses and decimal chapters compare numerically", async () => {
  const dir = "modules/leercapitulo/fixtures";
  const details = await text(`${dir}/details.html`);
  const chapter = await text(`${dir}/chapter.html`);
  const page = (edit) => loadModule("modules/leercapitulo/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url) => response(url.includes("/leer/") ? chapter.replace("/fixture-alpha/2.5/", "/fixture-alpha/2.50/") : edit(leerRetarget(details, url))),
  });
  const base = "https://www.leercapitulo.co/manga/aaaa1111/";
  const cases = {
    pantsu: [(h) => h.replace("Fixture Alpha</h1>", "Que ensene mis pantsus</h1>"), "fixture-alpha"],
    loli: [(h) => h, "las-loli-son-herederas"],
    emparejamiento: [(h) => h.replace("Fixture Alpha</h1>", "Sistema de emparejamiento femenino</h1>"), "fixture-alpha"],
    bragas: [(h) => h.replace("Una historia de prueba", "Con las bragas al aire"), "fixture-alpha"],
    alias: [(h) => h.replace("Alias Uno", "Hentai Alias"), "fixture-alpha"],
  };
  for (const [name, [edit, slug]] of Object.entries(cases)) {
    const module = await page(edit);
    await assert.rejects(() => module.extractDetails(`${base}${slug}/`), /adult\/mature/, name);
    await assert.rejects(() => module.extractChapters(`${base}${slug}/`), /adult\/mature/, name);
  }
  const clean = await page((h) => h);
  assert.equal((await clean.extractDetails(`${base}fixture-alpha/`)).title, "Fixture Alpha");
  // List says 2.5, reader dropdown says 2.50.
  const pages = await clean.extractImages("https://www.leercapitulo.co/leer/aaaa1111/fixture-alpha/2.5/");
  assert.equal(pages.length, 3);
  await assert.rejects(() => clean.extractImages("https://www.leercapitulo.co/leer/aaaa1111/fixture-alpha/2.6/"), /does not belong/);
});

test("LeerCapitulo ranks search cards (exact, prefix, all words) before spending live lookups and reads page 2", async () => {
  const details = await text("modules/leercapitulo/fixtures/details.html");
  const card = (id, title) => `<article class="lc-card"><a class="lc-card-cover" href="/manga/${id}/t-${id}/"><img src="/covers/ab/${id}.jpg"></a><a class="lc-card-name d-block" href="/manga/${id}/t-${id}/">${title}</a></article>`;
  const page1 = ["Other One", "Other Two", "Other Three", "Other Four", "Other Five", "The Great Kingdom Wars"].map((t, i) => card(`pageone${i}xx`, t)).join("") + '<a href="/manga/?q=kingdom&amp;page=2">2</a>';
  const page2 = card("pagetwo0xx", "Kingdom") + card("pagetwo1xx", "Kingdom Hearts");
  const requests = [];
  const module = await loadModule("modules/leercapitulo/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url) => {
      requests.push(url);
      if (url.includes("&page=2")) return response(`<html><input id="f-q">${page2}</html>`);
      if (/\/manga\/\?/.test(url)) return response(`<html><input id="f-q">${page1}</html>`);
      return response(leerRetarget(details, url));
    },
  });
  const result = JSON.parse(JSON.stringify(await module.searchResults("kingdom", 1)));
  assert.deepEqual(result.items.slice(0, 2).map((item) => item.title), ["Kingdom", "Kingdom Hearts"]);
  assert.ok(requests.some((url) => url.endsWith("q=kingdom&page=2")));
  // 2 grid pages + 4 live lookups; the best-ranked cards were checked first.
  assert.equal(requests.length, 6);
  assert.equal(result.items.length, 4);
  assert.equal(result.items[2].title, "The Great Kingdom Wars");
});


function imageProbe(url) {
  // Ranged first-page probe: id=bm90YW5pbWFnZQ is a 404 text body, id=bG9nbw a 12 KB logo.
  if (url.includes("id=bm90YW5pbWFnZQ")) return response("Erreur scan 404", 404, { "content-type": "text/plain" });
  if (url.includes("id=dGV4dA")) return { ...response("Erreur scan", 200, { "content-type": "text/plain" }), contentType: "text/plain" };
  const total = url.includes("id=bG9nbw") ? 12000 : 500000;
  return { ...response("", 206, { "content-range": `bytes 0-2047/${total}`, "content-type": "image/jpeg" }), contentType: "image/jpeg" };
}

test("DreamScan parses search, feeds, details, chapters and page images behind the adult gate", async () => {
  const dir = "modules/dreamscan/fixtures";
  const fx = {
    catalog: await text(`${dir}/catalog.json`),
    search: await text(`${dir}/search.json`),
    series: await text(`${dir}/series.json`),
    read: await text(`${dir}/read.json`),
  };
  const manifest = await json("modules/dreamscan/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["dreamscan.cc", "*.mangadex.network"]);
  const requests = [];
  const headersSeen = [];
  const module = await loadModule("modules/dreamscan/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url, headers) => {
      requests.push(url);
      headersSeen.push(headers);
      assert.match(url, /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/, `not strict RFC 3986: ${url}`);
      assert.ok(url.startsWith("https://dreamscan.cc/"));
      if (/\/proxy\/scan\?|mangadex\.network/.test(url)) return imageProbe(url);
      if (url.includes("/api/search?q=zzzz")) return response("[]");
      if (url.includes("/api/search?")) return response(fx.search);
      if (url.includes("/api/catalog?")) return response(fx.catalog);
      if (url.includes("/api/read/")) return response(fx.read);
      if (url.endsWith("/api/manga/fixture-alpha")) return response(fx.series);
      if (url.endsWith("/api/manga/fixture-beta")) return response(JSON.stringify({ ...JSON.parse(fx.series), slug: "fixture-beta", title: "Fixture & Beta", type: "Webtoon" }));
      if (url.endsWith("/api/manga/fixture-new")) return response(JSON.stringify({ ...JSON.parse(fx.series), slug: "fixture-new", title: "Fixture New", genres: [] }));
      if (url.endsWith("/api/manga/fixture-ecchi")) return response(JSON.stringify({ ...JSON.parse(fx.series), slug: "fixture-ecchi", genres: ["Ecchi"] }));
      if (url.endsWith("/api/manga/fixture-flagged")) return response(JSON.stringify({ ...JSON.parse(fx.series), slug: "fixture-flagged", isNsfw: true }));
      if (url.endsWith("/api/manga/fixture-noflag")) {
        const { isNsfw, ...rest } = JSON.parse(fx.series);
        return response(JSON.stringify({ ...rest, slug: "fixture-noflag" }));
      }
      if (url.endsWith("/api/manga/fixture-other")) return response(JSON.stringify({ ...JSON.parse(fx.series), slug: "fixture-other", chapters: [] }));
      if (url.endsWith("/api/manga/fixture-gone")) return response(JSON.stringify({ error: true, message: "Manga introuvable" }));
      return response("<html>nothing</html>", 404);
    },
  });
  const plain = (value) => JSON.parse(JSON.stringify(value));

  const search = plain(await module.searchResults("fixture", 1));
  // Flagged, adult-genre, harem, unflagged-record and comic rows are all hidden.
  assert.deepEqual(search.items.map((item) => item.title), ["Fixture Alpha", "Fixture & Beta"]);
  assert.equal(search.items[0].id, "https://dreamscan.cc/manga/fixture-alpha");
  assert.equal(search.items[0].image, "https://dreamscan.cc/covers/fixture-alpha.jpg");
  assert.deepEqual(plain(await module.searchResults("zzzz", 1)), { items: [], hasMore: false });
  assert.deepEqual(plain(await module.searchResults("fixture", 2)), { items: [], hasMore: false });

  const details = plain(await module.extractDetails(search.items[0].id));
  assert.equal(details.title, "Fixture Alpha");
  assert.equal(details.description, "Un manga de test.\n\nDeuxième ligne & fin.");
  assert.deepEqual(details.genres, ["Action", "Aventure"]);
  assert.deepEqual(details.authors, ["Auteur Un"]);
  assert.equal(details.status, "En Cours");

  // Paid / locked rows are never listed; mixed languages are labelled.
  const chapters = plain(await module.extractChapters(search.items[0].id));
  assert.deepEqual(chapters.map((chapter) => chapter.number), [3, 2.5, 2, 1, 1]);
  assert.ok(chapters.every((chapter) => /^https:\/\/dreamscan\.cc\/read\/[A-Za-z0-9._%-]+\?manga=fixture-alpha$/.test(chapter.id)));
  assert.ok(chapters.some((chapter) => chapter.language === "en" && chapter.title.endsWith("[EN]")));
  assert.ok(!chapters.some((chapter) => /chapitre-4|chapitre-5/.test(chapter.id)));

  const first = chapters.find((chapter) => chapter.id.includes("fixture-alpha-chapitre-1"));
  const pages = plain(await module.extractImages(first.id));
  assert.equal(pages.length, 3); // foreign hosts, odd queries and the duplicate are dropped
  assert.ok(pages.every((page) => /^https:\/\/(?:dreamscan\.cc\/proxy\/scan\?id=|cmdxd98sb0x3yprd\.mangadex\.network\/data\/)/.test(page.url)));
  // Site-hosted pages keep the Referer; MangaDex@Home pages send none, with an honest User-Agent.
  for (const page of pages) {
    if (page.url.startsWith("https://dreamscan.cc/")) {
      assert.equal(page.headers.Referer, "https://dreamscan.cc/");
      assert.ok(!("User-Agent" in page.headers));
    } else {
      assert.ok(!("Referer" in page.headers));
      assert.equal(page.headers["User-Agent"], "SynthetiqBooks/2.5 (iOS)");
    }
  }
  assert.ok(pages.some((page) => page.url.startsWith("https://dreamscan.cc/")));
  assert.ok(pages.some((page) => page.url.includes(".mangadex.network/")));
  assert.ok(pages[1].url.endsWith("&fallback=fixture&p=2&ch=01&total=5"));

  const home = plain(await module.discoveryHome());
  assert.deepEqual(home.sections.map((section) => section.id), ["popular", "latest", "webtoons"]);
  // Flagged, comic, sexual-title, odd-slug and duplicate cards are dropped.
  assert.deepEqual(home.sections[0].items.map((item) => item.title), ["Fixture Alpha", "Fixture & Beta"]);
  assert.ok(requests.some((url) => url.includes("/api/catalog?page=1&category=manga&sort=popular&nsfw=1")));
  assert.ok(requests.some((url) => url.includes("category=webtoon")));
  assert.equal((await module.discoveryFeed("latest", 2)).hasMore, true);
  assert.ok(headersSeen.every((h) => h.Referer === "https://dreamscan.cc/" && !("User-Agent" in h)));

  await assert.rejects(() => module.extractDetails("https://example.com/manga/x"), /Invalid DreamScan/);
  await assert.rejects(() => module.extractImages("https://dreamscan.cc/manga/fixture-alpha"), /Invalid DreamScan/);
  await assert.rejects(() => module.extractDetails("https://dreamscan.cc/manga/fixture-gone"), /introuvable/);
});

test("DreamScan refuses flagged, unflagged-record and adult-genre titles at every step and enforces chapter ownership", async () => {
  const dir = "modules/dreamscan/fixtures";
  const series = await text(`${dir}/series.json`);
  const read = await text(`${dir}/read.json`);
  const module = await loadModule("modules/dreamscan/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url) => {
      if (/\/proxy\/scan\?|mangadex\.network/.test(url)) return imageProbe(url);
      const slug = (url.match(/\/api\/manga\/([^/?]+)$/) || [])[1];
      if (url.includes("/api/read/")) {
        if (url.endsWith("fixture-alpha-chapitre-9")) return response(JSON.stringify({ ...JSON.parse(read), chapterSlug: "fixture-alpha-chapitre-9", mangaSlug: "someone-else" }));
        if (url.endsWith("fixture-alpha-chapitre-8")) return response(JSON.stringify({ ...JSON.parse(read), chapterSlug: "fixture-alpha-chapitre-8", images: [] }));
        return response(read);
      }
      const base = JSON.parse(series);
      if (slug === "fixture-flagged") return response(JSON.stringify({ ...base, slug, isNsfw: true }));
      if (slug === "fixture-noflag") { delete base.isNsfw; return response(JSON.stringify({ ...base, slug })); }
      if (slug === "fixture-ecchi") return response(JSON.stringify({ ...base, slug, genres: ["Action", "Ecchi"] }));
      if (slug === "fixture-comic") return response(JSON.stringify({ ...base, slug, type: "Comics", isComic: true }));
      if (slug === "fixture-album") return response(JSON.stringify({ ...base, slug, editor: "Glénat", chapters: [{ num: "01", slug: "bdp-fixture-01", title: "Tome 01", remoteTome: "tome-01", remoteFolder: "fixture" }] }));
      if (slug === "fixture-mismatch") return response(JSON.stringify({ ...base, slug: "other" }));
      if (slug === "fixture-alpha") {
        base.chapters.push({ num: "Chapitre 9", slug: "fixture-alpha-chapitre-9", title: "Chapitre 9", lang: "fr" });
        base.chapters.push({ num: "Chapitre 8", slug: "fixture-alpha-chapitre-8", title: "Chapitre 8", lang: "fr" });
        return response(JSON.stringify(base));
      }
      return response("{}", 404);
    },
  });
  for (const slug of ["fixture-flagged", "fixture-noflag", "fixture-ecchi", "fixture-comic", "fixture-album"]) {
    const id = `https://dreamscan.cc/manga/${slug}`;
    await assert.rejects(() => module.extractDetails(id), /adult\/mature|outside this module/, slug);
    await assert.rejects(() => module.extractChapters(id), /adult\/mature|outside this module/, slug);
    await assert.rejects(() => module.extractImages(`https://dreamscan.cc/read/fixture-alpha-chapitre-1?manga=${slug}`), /adult\/mature|outside this module/, slug);
  }
  await assert.rejects(() => module.extractDetails("https://dreamscan.cc/manga/fixture-mismatch"), /does not match/);
  // A chapter that is not in the selected title's list, or whose reader names another title, is refused.
  await assert.rejects(() => module.extractImages("https://dreamscan.cc/read/other-chapter?manga=fixture-alpha"), /does not belong/);
  await assert.rejects(() => module.extractImages("https://dreamscan.cc/read/fixture-alpha-chapitre-9?manga=fixture-alpha"), /does not belong/);
  await assert.rejects(() => module.extractImages("https://dreamscan.cc/read/fixture-alpha-chapitre-8?manga=fixture-alpha"), /no readable pages/);
  await assert.rejects(() => module.extractImages("https://dreamscan.cc/read/..%2Fx?manga=fixture-alpha"), /Invalid DreamScan/);
});

test("DreamScan listings cap live title lookups, hide unreadable titles and keep the reviewed snapshot", async () => {
  const dir = "modules/dreamscan/fixtures";
  const catalog = JSON.parse(await text(`${dir}/catalog.json`));
  const series = JSON.parse(await text(`${dir}/series.json`));
  const source = await text("modules/dreamscan/index.js");
  const snapshot = source.match(/const SNAPSHOT = \{\s*blocked: "([^"]*)",\s*known: "([^"]*)",\s*empty: "([^"]*)",/);
  assert.ok(snapshot, "snapshot block present");
  const blocked = new Set(snapshot[1].split("|").filter(Boolean));
  const known = new Set(snapshot[2].split("|").filter(Boolean));
  assert.ok(blocked.size >= 150 && known.size >= 1000, "snapshot is populated");
  assert.equal([...blocked].filter((slug) => known.has(slug)).length, 0, "no title is both blocked and known");
  for (const slug of ["nisekoi", "citrus", "a-couple-of-cuckoos", "ms-divascans-can-even-a-demon-be-saved", "ms-valirscans-i-hate-this-kind-of-reverse-harem"]) {
    assert.ok(blocked.has(slug) && !known.has(slug), `${slug} is hidden`);
  }
  const requests = [];
  const make = (items) => loadModule("modules/dreamscan/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url) => {
      requests.push(url);
      if (url.includes("/api/catalog?")) return response(JSON.stringify({ ...catalog, items }));
      const slug = (url.match(/\/api\/manga\/([^/?]+)$/) || [])[1];
      if (slug === "nogenre-title") return response(JSON.stringify({ ...series, slug, genres: [] }));
      if (slug === "nochapter-title") return response(JSON.stringify({ ...series, slug, chapters: [] }));
      return response(JSON.stringify({ ...series, slug }));
    },
  });
  const card = (slug) => ({ slug, title: `Title ${slug}`, cover: `/covers/${slug}.jpg`, type: "Manga" });
  const plain = (value) => JSON.parse(JSON.stringify(value));
  // Unknown titles are looked up live, at most 5 per call; the rest stay hidden.
  const unknown = await make(Array.from({ length: 8 }, (_, i) => card(`fixture-new-${i}`)));
  const before = requests.length;
  const feed = plain(await unknown.discoveryFeed("latest", 1));
  assert.equal(feed.items.length, 5);
  assert.equal(requests.length - before, 6);
  // Unreadable genres and chapter-less titles are hidden.
  const odd = await make([card("nogenre-title"), card("nochapter-title"), card("fixture-good")]);
  assert.deepEqual(plain(await odd.discoveryFeed("popular", 1)).items.map((item) => item.href.split("/").pop()), ["fixture-good"]);
  // Snapshot-blocked titles never reach a request; snapshot-known titles need no lookup.
  const [blockedSlug] = [...blocked].filter((slug) => /^[a-z0-9-]+$/.test(slug));
  const [knownSlug] = [...known];
  const snap = await make([card(blockedSlug), card(knownSlug)]);
  const mark = requests.length;
  const result = plain(await snap.discoveryFeed("latest", 1));
  assert.deepEqual(result.items.map((item) => item.href.split("/").pop()), [knownSlug]);
  assert.equal(requests.length - mark, 1, "only the catalog request");
  await assert.rejects(() => snap.extractDetails(`https://dreamscan.cc/manga/${blockedSlug}`), /adult\/mature/);
  // Flagged rows are dropped even when the title is unknown.
  const flagged = await make([{ ...card("fixture-flag"), isNsfw: true }]);
  assert.deepEqual(plain(await flagged.discoveryFeed("latest", 1)).items, []);
});

test("DreamScan refuses girls-love/boys-love, harem, bed and 18+ titles, nsfw rows, dead pages and logo-only chapters", async () => {
  const dir = "modules/dreamscan/fixtures";
  const series = JSON.parse(await text(`${dir}/series.json`));
  const read = JSON.parse(await text(`${dir}/read.json`));
  const records = {
    "fx-shojoai": { genres: ["Drame", "Shôjo-aï"] },
    "fx-shonenai": { genres: ["Shonen-aï"] },
    "fx-yuri": { genres: ["Yuri"] },
    "fx-glove": { genres: ["Girls Love"] },
    "fx-blove": { genres: ["Boys Love"] },
    "fx-bed": { title: "Come to My Bed Right Now" },
    "fx-harem": { title: "Reverse Harem Story" },
    "fx-18": { title: "Night 19+" },
    "fx-syn": { synopsis: "A classic harem comedy." },
    "fx-altflag": { nsfw: true },
    "fx-harlequin": { title: "Harlequin Story" },
    "fx-harlequin-pub": { translationTeam: { name: "Harlequin" } },
    "fx-harlequin-syn": { synopsis: "Une romance Harlequin." },
    "fx-clean": {},
  };
  const chapterImages = {
    "fixture-alpha-chapitre-1": read.images,
    "fixture-alpha-chapitre-2": ["/proxy/scan?id=bm90YW5pbWFnZQ"],
    "fixture-alpha-chapitre-3": ["/proxy/scan?id=bG9nbw"],
    "fixture-alpha-chapitre-4": ["/proxy/scan?id=dGV4dA"],
  };
  const module = await loadModule("modules/dreamscan/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url) => {
      if (/\/proxy\/scan\?|mangadex\.network/.test(url)) return imageProbe(url);
      if (url.includes("/api/read/")) {
        const chapterSlug = decodeURIComponent(url.split("/api/read/")[1]);
        return response(JSON.stringify({ ...read, chapterSlug, images: chapterImages[chapterSlug] || read.images }));
      }
      const slug = (url.match(/\/api\/manga\/([^/?]+)$/) || [])[1];
      if (slug in records) return response(JSON.stringify({ ...series, slug, title: `Title ${slug}`, ...records[slug] }));
      if (slug === "fixture-alpha") {
        return response(JSON.stringify({ ...series, chapters: [1, 2, 3, 4].map((n) => ({ num: `Chapitre ${n}`, slug: `fixture-alpha-chapitre-${n}`, title: `Chapitre ${n}`, lang: "fr" })) }));
      }
      if (url.includes("/api/catalog?")) return response(JSON.stringify({ items: [{ slug: "fx-listed", title: "Listed", cover: "/covers/x.jpg", type: "Manga", nsfw: true }, { slug: "fx-listed2", title: "Listed Two", cover: "/covers/y.jpg", type: "Manga", isAdult: true }], hasNext: false }));
      return response("{}", 404);
    },
  });
  for (const slug of Object.keys(records).filter((name) => name !== "fx-clean")) {
    await assert.rejects(() => module.extractDetails(`https://dreamscan.cc/manga/${slug}`), /not available in this module/, slug);
    await assert.rejects(() => module.extractChapters(`https://dreamscan.cc/manga/${slug}`), /not available in this module/, slug);
  }
  assert.equal((await module.extractDetails("https://dreamscan.cc/manga/fx-clean")).title, "Title fx-clean");
  assert.deepEqual(JSON.parse(JSON.stringify((await module.discoveryFeed("latest", 1)).items)), []);
  const id = (n) => `https://dreamscan.cc/read/fixture-alpha-chapitre-${n}?manga=fixture-alpha`;
  assert.equal((await module.extractImages(id(1))).length, 3);
  await assert.rejects(() => module.extractImages(id(2)), /no readable pages \(first page returned HTTP 404\)/);
  await assert.rejects(() => module.extractImages(id(3)), /only a small logo image/);
  await assert.rejects(() => module.extractImages(id(4)), /first page is not an image/);
});

// --- Orion Scans ---
test("Orion Scans parses listing pages, series pages, public chapters and page images behind the adult gate", async () => {
  const dir = "modules/orion-scans/fixtures";
  const [listing, details, chapter] = await Promise.all(["listing", "details", "chapter"].map((name) => text(`${dir}/${name}.html`)));
  const requests = [];
  const module = await loadModule("modules/orion-scans/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url, headers) => {
      requests.push(url);
      assert.match(url, /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/, `not strict RFC 3986: ${url}`);
      assert.ok(!url.includes("/api/"), "the site's robots rules exclude /api/");
      if (url.includes("searchTerm=zzzz")) return response("x initialPosts:$R[1]=[],initialTotalCount:0,x");
      if (url.includes("/series/?")) return response(listing);
      if (url.endsWith("/fixture-alpha/chapter-5")) return response(chapter);
      if (url.endsWith("/series/fixture-alpha")) return response(details);
      throw new Error(`unexpected request ${url}`);
    },
  });
  const manifest = await json("modules/orion-scans/manifest.json");
  assert.deepEqual(manifest.allowedHosts, ["orion-scans.com", "storage.orion-scans.com"]);
  // Harem, ecchi, mature, shotacon, untagged, novel, reviewed, adult-title and coin-only cards are all hidden.
  const search = await module.searchResults("fixture", 1);
  assert.deepEqual([...search.items.map((item) => item.title)], ["Fixture Alpha", 'Fixture Beta "Tale" & Co', "Fixture Foreign Cover"]);
  assert.equal(search.items[1].id, "https://orion-scans.com/series/fixture-beta%27s-%22tale%22");
  assert.equal(search.items[0].image, "https://storage.orion-scans.com/public/upload/series/featured/a/1.png");
  assert.equal(search.items[2].image, undefined);
  assert.equal(search.hasMore, true);
  assert.equal((await module.searchResults("fixture", 3)).hasMore, false);
  assert.equal((await module.searchResults("zzzz", 1)).items.length, 0);
  const before = requests.length;
  for (const query of ["hentai", "ecchi", "harem"]) assert.equal((await module.searchResults(query, 1)).items.length, 0);
  assert.equal(requests.length, before, "adult searches are never sent");
  const home = await module.discoveryHome();
  assert.deepEqual([...home.sections.map((section) => section.id)], ["popular", "latest"]);
  assert.ok(requests.some((url) => url.includes("sortBy=popular")) && requests.some((url) => url.includes("sortBy=latest_chapters")));

  const series = "https://orion-scans.com/series/fixture-alpha";
  const info = await module.extractDetails(series);
  assert.equal(info.title, "Fixture Alpha", "strikethrough marks are removed");
  assert.deepEqual([...info.genres], ["Action", "Fantasy"]);
  // chapter-4 is coin-locked, chapter-3 has a future unlock date, chapter-0 carries a price: none are listed.
  const chapters = await module.extractChapters(series);
  assert.deepEqual([...chapters.map((entry) => entry.number)], [1, 2, 5]);
  const pages = await module.extractImages(chapters[2].id);
  assert.equal(pages.length, 3);
  assert.equal(pages[1].url, "https://storage.orion-scans.com/public/upload/series/fixture-alpha-folder/aaaa-bbbb/page-0002_0001_it%27s-1.webp");
  assert.ok(pages.every((page) => page.headers.Referer === "https://orion-scans.com/"));
});

test("Orion Scans refuses adult, untagged, locked and foreign content (fail closed)", async () => {
  const dir = "modules/orion-scans/fixtures";
  const details = await text(`${dir}/details.html`);
  const chapter = await text(`${dir}/chapter.html`);
  const lockedChapter = await text(`${dir}/chapter-locked.html`);
  const edit = (html, from, to) => html.split(from).join(to);
  const make = (variant) => loadModule("modules/orion-scans/index.js", {
    setTimeout: (fn) => fn(),
    fetchv2: async (url) => {
      if (/\/chapter-5$/.test(url)) {
        if (variant === "locked-page") return response(lockedChapter);
        if (variant === "other-series") return response(edit(chapter, 'mangaslug:"fixture-alpha"', 'mangaslug:"someone-else"'));
        if (variant === "other-chapter") return response(edit(chapter, 'chapterslug:"chapter-5"', 'chapterslug:"chapter-6"'));
        if (variant === "foreign-image") return response(edit(chapter, "https://storage.orion-scans.com/public/upload/series/fixture-alpha-folder/aaaa-bbbb/page-0002", "https://evil.example/upload/series/x/page-0002"));
        if (variant === "gap") return response(edit(chapter, "order:1,", "order:7,"));
        if (variant === "no-images") return response(edit(chapter, "publicImages:$R[72]=[", "publicImages:$R[72]=[]//"));
        return response(chapter);
      }
      if (variant === "wording") return response(edit(details, "A fixture hero", "An erotic hero"));
      if (variant === "mature") return response(edit(details, 'name:"Action"', 'name:"Mature"'));
      if (variant === "harem") return response(edit(details, 'name:"Action"', 'name:"Harem"'));
      if (variant === "ecchi") return response(edit(details, 'name:"Fantasy"', 'name:"Ecchi"'));
      if (variant === "rated") return response(edit(details, 'contentRating:null', 'contentRating:"suggestive"'));
      if (variant === "untagged") return response(details.replace(/genres:\$R\[69\]=\[[^\]]*\]/, "genres:$R[69]=[]"));
      if (variant === "novel") return response(edit(details, "isNovel:!1,featuredImage", "isNovel:!0,featuredImage"));
      if (variant === "wrong-slug") return response(edit(details, 'id:1,slug:"fixture-alpha"', 'id:1,slug:"other"'));
      if (variant === "short-list") return response(edit(details, "chapters:7,covers", "chapters:8,covers"));
      if (variant === "dup-locked") return response(details.replace(/(\$R\[207\]=\{[\s\S]*?)isLocked:!1/, "$1isLocked:!0"));
      if (variant === "all-locked") return response(edit(details, "isLocked:!1", "isLocked:!0"));
      if (variant === "challenge") return response("<html><title>Just a moment...</title></html>");
      return response(details);
    },
  });
  const series = "https://orion-scans.com/series/fixture-alpha";
  const chapterURL = `${series}/chapter-5`;
  for (const variant of ["wording", "mature", "harem", "ecchi", "rated", "untagged", "novel"]) {
    await assert.rejects(async () => (await make(variant)).extractDetails(series), /not available/, variant);
    await assert.rejects(async () => (await make(variant)).extractChapters(series), /not available/, variant);
    await assert.rejects(async () => (await make(variant)).extractImages(chapterURL), /not available/, variant);
  }
  await assert.rejects(async () => (await make("wrong-slug")).extractDetails(series), /different series/);
  await assert.rejects(async () => (await make("short-list")).extractChapters(series), /incomplete/);
  // If any record behind a shared slug is locked, the slug is never listed or served.
  assert.deepEqual([...(await (await make("dup-locked")).extractChapters(series)).map((chapter) => chapter.number)], [1, 5]);
  await assert.rejects(async () => (await make("dup-locked")).extractImages(`${series}/chapter-2`), /not a public chapter/);
  await assert.rejects(async () => (await make("all-locked")).extractChapters(series), /no public chapters/);
  await assert.rejects(async () => (await make("challenge")).extractDetails(series), /challenge/);
  // A locked chapter (4), a timed chapter (3) and a priced chapter (0) are refused before any page request.
  for (const locked of ["chapter-4", "chapter-3", "chapter-0", "chapter-9"]) {
    await assert.rejects(async () => (await make("ok")).extractImages(`${series}/${locked}`), /not a public chapter/, locked);
  }
  await assert.rejects(async () => (await make("locked-page")).extractImages(chapterURL), /locked/);
  await assert.rejects(async () => (await make("other-series")).extractImages(chapterURL), /different chapter/);
  await assert.rejects(async () => (await make("other-chapter")).extractImages(chapterURL), /different chapter/);
  await assert.rejects(async () => (await make("foreign-image")).extractImages(chapterURL), /invalid or duplicate/);
  await assert.rejects(async () => (await make("gap")).extractImages(chapterURL), /incomplete/);
  await assert.rejects(async () => (await make("no-images")).extractImages(chapterURL), /no readable page images/);
  await assert.rejects(async () => (await make("ok")).extractDetails("https://evil.example/series/fixture-alpha"), /outside the source host/);
  await assert.rejects(async () => (await make("ok")).extractImages(series), /Invalid Orion Scans chapter/);
  await assert.rejects(async () => (await make("ok")).extractDetails(`${series}/chapter-5`), /Invalid Orion Scans series/);
});
