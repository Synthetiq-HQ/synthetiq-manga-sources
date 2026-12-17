"use strict";

(() => {
  // ===========================================================================
  // ReadManga (readmanga.cc) - plain HTML pageImages source.
  //
  // Site layout:
  //   search    <base>/browse?title=<q>&page=N          (10 cards per page)
  //   listings  <base>/browse/latest-manga?page=N, /browse/hot-manga?page=N
  //   title     <base>/manga/<slug>        (full chapter list is inline)
  //   chapter   <base>/read/<slug>/chapter-<n>
  //   images    https://bcdn.readmanga.cc/comic/<slug>/<chapter>/<page>.<ext>
  //
  // CONTENT GATE (fail closed). Every listing/search card and every title page
  // shows the title's genre tags. A title is shown only when its genre list was
  // read AND contains none of BLOCKED_GENRES. Chapter pages carry no genres, so
  // extractImages re-reads the owning title page before returning any image.
  // ===========================================================================
  const SITE = {
    name: "ReadManga",
    baseURL: "https://readmanga.cc",
    imageHosts: ["bcdn.readmanga.cc", "readmanga.cc"],
    language: "en",
    feeds: {
      popular: { title: "Popular", path: "/browse/hot-manga" },
      latest: { title: "Latest Updates", path: "/browse/latest-manga" },
    },
    pageSize: 10,
    minRequestSpacing: 400,
    blockedGenres: [
      "adult", "mature", "erotica", "ecchi", "suggestive", "sexual violence",
      "loli", "lolicon", "shota", "doujinshi", "yaoi", "harem",
    ],
    // Refused too if the site ever introduces them.
    extraBlockedGenres: ["smut", "hentai", "nsfw", "18", "r18", "r-18", "porn", "pornographic", "lemon", "sexual content", "boys love"],
  };

  const BASE_URL = SITE.baseURL;
  const IMAGE_HOSTS = new Set(SITE.imageHosts);
  const HTML_HEADERS = { Accept: "text/html,application/xhtml+xml", Referer: `${BASE_URL}/` };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 522, 524]);
  const MAX_ATTEMPTS = 3;
  const GET_CACHE_TTL = 45_000;
  const getCache = new Map();
  let lastRequestAt = 0;

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', hellip: "…", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”" };
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_, decimal) => String.fromCodePoint(parseInt(decimal, 10)))
      .replace(/&([a-z]+);/gi, (match, name) => named[name.toLowerCase()] || match);
  }

  function stripHTML(value) {
    return decodeEntities(
      String(value || "")
        .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
        .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
        .replace(/<\/p\s*>/gi, "\n")
        .replace(/<br\s*\/?\s*>/gi, "\n")
        .replace(/<[^>]+>/g, " "),
    )
      .replace(/[ \t ]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }

  function attribute(tag, name) {
    const match = String(tag || "").match(new RegExp(`\\b${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, "i"));
    return match ? decodeEntities(match[2].trim()) : "";
  }

  async function responseText(response) {
    if (!response) return "";
    if (typeof response.text === "function") {
      const value = await response.text();
      if (typeof value === "string") return value;
    }
    if (typeof response.body === "string") return response.body;
    return "";
  }

  // A Cloudflare interstitial / challenge must be reported, never parsed.
  function looksLikeChallenge(html) {
    const head = String(html || "").slice(0, 6000);
    return /<title>\s*(?:Just a moment|Attention Required|Access denied|Checking your browser)/i.test(head)
      || /cf-browser-verification|id=["']challenge-form["']|\/cdn-cgi\/challenge-platform\/h\/[a-z]\/orchestrate/i.test(head);
  }

  async function fetchDirect(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${SITE.name} requires the fetchv2 bridge.`);
    const cacheKey = `GET ${url}`;
    if (!options.noCache) {
      const cached = getCache.get(cacheKey);
      if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.body;
    }
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1000 * (attempt - 1));
      const spacingWait = lastRequestAt + SITE.minRequestSpacing - Date.now();
      if (spacingWait > 0) await sleep(spacingWait);
      lastRequestAt = Date.now();
      let response = null;
      try {
        response = await globalThis.fetchv2(url, { ...HTML_HEADERS, ...(options.headers || {}) }, "GET", null, {
          followRedirects: true,
          maxBytesHint: options.maxBytesHint || null,
          responseClass: "html",
        });
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        continue;
      }
      const status = Number(response && response.status);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        const body = await responseText(response).catch(() => "");
        if (looksLikeChallenge(body)) {
          throw new Error(`${SITE.name} is showing a bot-check page (HTTP ${status}); it cannot be read without a browser.`);
        }
        if (status === 404) throw new Error(`${SITE.name} page was not found (HTTP 404).`);
        lastError = new Error(`${SITE.name} request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) {
        throw new Error(`${SITE.name} response was dropped: ${response.dropReason || "size policy"}.`);
      }
      const body = await responseText(response);
      if (looksLikeChallenge(body)) {
        throw new Error(`${SITE.name} is showing a bot-check page; it cannot be read without a browser.`);
      }
      if (body && body.trim()) {
        if (!options.noCache) {
          if (getCache.size >= 16) getCache.delete(getCache.keys().next().value);
          getCache.set(cacheKey, { at: Date.now(), body });
        }
        return body;
      }
      lastError = new Error(`${SITE.name} returned an empty response.`);
    }
    throw lastError || new Error(`${SITE.name} request failed.`);
  }

  function absoluteURL(value) {
    const input = String(value || "").trim();
    if (!input) return "";
    if (input.startsWith("https://")) return input;
    if (input.startsWith("//")) return `https:${input}`;
    if (input.startsWith("/")) return `${BASE_URL}${input}`;
    return "";
  }

  // --- identifiers ----------------------------------------------------------------

  const ESCAPED_BASE = BASE_URL.replace(/[.*+?^${}()|[\]\\\/]/g, "\\$&");
  const SLUG = "[a-z0-9][a-z0-9._~%-]*";
  const CHAPTER_SEGMENT = "chapter-[0-9]+(?:\\.[0-9]+)?";

  // Series id: <base>/manga/<slug>. Accepts a URL, a /manga/<slug> path or a bare slug.
  function normalizedSeriesURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:${ESCAPED_BASE})?\\/?manga\\/(${SLUG})(?:\\/|[?#]|$)`, "i"));
    if (match) return `${BASE_URL}/manga/${match[1].toLowerCase()}`;
    if (new RegExp(`^${SLUG}$`, "i").test(input)) return `${BASE_URL}/manga/${input.toLowerCase()}`;
    throw new Error(`Invalid ${SITE.name} series identifier.`);
  }

  // Chapter id: <base>/read/<slug>/chapter-<n>.
  function normalizedChapterURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:${ESCAPED_BASE})?\\/?read\\/(${SLUG})\\/(${CHAPTER_SEGMENT})(?:\\/|[?#]|$)`, "i"));
    if (match) return `${BASE_URL}/read/${match[1].toLowerCase()}/${match[2].toLowerCase()}`;
    throw new Error(`Invalid ${SITE.name} chapter identifier.`);
  }

  function slugOf(seriesURL) {
    return seriesURL.slice(`${BASE_URL}/manga/`.length);
  }

  // --- content gate -----------------------------------------------------------------

  function normalizeGenre(value) {
    return stripHTML(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  const BLOCKED_GENRES = new Set(
    [...SITE.blockedGenres, ...SITE.extraBlockedGenres].map(normalizeGenre).filter(Boolean),
  );

  function blockedGenre(genres) {
    return (genres || []).find((genre) => BLOCKED_GENRES.has(normalizeGenre(genre))) || null;
  }

  // A title whose genre list is missing cannot be verified and is refused.
  function assertAllowedGenres(genres) {
    if (!genres || !genres.length) {
      throw new Error(`${SITE.name} title genres could not be read; refusing it because adult content cannot be ruled out.`);
    }
    const hit = blockedGenre(genres);
    if (hit) {
      throw new Error(`${SITE.name} title is tagged "${hit}" and is not available in this module (adult/mature content is excluded).`);
    }
  }

  function genreLinks(fragment) {
    return Array.from(String(fragment || "").matchAll(/<a\b[^>]*href=["'][^"']*\/browse\/genre\/[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi))
      .map((match) => stripHTML(match[1]))
      .filter(Boolean);
  }

  const GATE_TTL = 10 * 60 * 1000;
  const gateCache = new Map();

  // Verdicts from full title pages already read by this module (listing cards
  // are never trusted for this, only the title page itself).
  function rememberGate(slug, genres) {
    if (gateCache.size >= 64) gateCache.delete(gateCache.keys().next().value);
    gateCache.set(slug, { at: Date.now(), genres });
  }

  // --- listings and search ----------------------------------------------------------

  const CARD_START = /<div\b[^>]*class=["']mx-auto md:col-span-2["'][^>]*>/gi;

  function hasNextPage(html) {
    return /<a\b[^>]*\brel=["']next["']/i.test(String(html)) || /\brel=["']next["'][^>]*\bhref=/i.test(String(html));
  }

  function listingRecognised(html) {
    return /<div\b[^>]*class=["'][^"']*\bgrid-cols-1 gap-8\b/i.test(String(html)) && /name=["']title["']/i.test(String(html));
  }

  // Cards carry the title's genres; a card without a readable genre list is
  // returned with genres: null and dropped by the caller (fail closed).
  function parseCards(html) {
    const text = String(html);
    const starts = [];
    let match;
    CARD_START.lastIndex = 0;
    while ((match = CARD_START.exec(text)) !== null) starts.push(match.index);
    const items = [];
    const seen = new Set();
    starts.forEach((start, index) => {
      const block = text.slice(start, index + 1 < starts.length ? starts[index + 1] : text.length);
      const link = block.match(/<a\b[^>]*href=(["'])([^"']*\/manga\/[^"']+)\1[^>]*>/i);
      if (!link) return;
      let id;
      try { id = normalizedSeriesURL(absoluteURL(decodeEntities(link[2]))); } catch (_) { return; }
      if (seen.has(id)) return;
      const heading = block.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i);
      const title = stripHTML(heading ? heading[1] : attribute(link[0], "title"));
      if (!title) return;
      const img = block.match(/<img\b[^>]*\bsrc=[^>]*\/comic\/[^>]*>/i);
      const genres = genreLinks(block);
      seen.add(id);
      items.push({ id, href: id, title, image: img ? absoluteURL(attribute(img[0], "src")) : "", genres: genres.length ? genres : null });
    });
    return items;
  }

  function feedName(query) {
    const match = String(query || "").match(/^__feed:(\w+)$/);
    return match && SITE.feeds[match[1]] ? match[1] : null;
  }

  function listingURL(feed, page) {
    return `${BASE_URL}${SITE.feeds[feed].path}${page > 1 ? `?page=${page}` : ""}`;
  }

  function searchURL(query, page) {
    const text = encodeURIComponent(String(query || "").trim().slice(0, 200)).replace(/%20/g, "+");
    return `${BASE_URL}/browse?title=${text}${page > 1 ? `&page=${page}` : ""}`;
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const feed = feedName(query);
    if (!feed && !String(query || "").trim()) return { items: [], hasMore: false };
    const html = await fetchDirect(feed ? listingURL(feed, currentPage) : searchURL(query, currentPage), {
      maxBytesHint: 2 * 1024 * 1024,
    });
    if (!listingRecognised(html)) {
      throw new Error(`${SITE.name} ${feed ? "listing" : "search"} page was not recognised.`);
    }
    const raw = parseCards(html);
    if (!raw.length && feed && currentPage <= 1) {
      throw new Error(`${SITE.name} listing page was not recognised (no results markup).`);
    }
    const items = raw
      .filter((item) => item.genres && !blockedGenre(item.genres))
      .map(({ genres, ...item }) => item);
    return { items, hasMore: hasNextPage(html) };
  }

  // --- details ------------------------------------------------------------------------

  function titleHeaderRegion(html) {
    const text = String(html);
    const start = text.search(/<h1\b/i);
    if (start < 0) return "";
    const rest = text.slice(start);
    const end = rest.search(/id=["']default-tab["']|id=["']chapters-tab["']/i);
    return end > 0 ? rest.slice(0, end) : rest.slice(0, 20000);
  }

  function parseDetailsHTML(html, id) {
    const header = titleHeaderRegion(html);
    const heading = header.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    const title = stripHTML(heading ? heading[1] : "");
    if (!title) throw new Error(`${SITE.name} details did not contain a title.`);

    const genres = genreLinks(header);
    assertAllowedGenres(genres);

    const cover = String(html).match(/<img\b[^>]*\bsrc=["'][^"']*\/comic\/[^"']*\/cover\/[^"']*["'][^>]*>/i);
    const image = cover ? absoluteURL(attribute(cover[0], "src")) : "";

    const authorBlock = header.match(/Author:\s*<b>([\s\S]*?)<\/b>/i);
    const authors = authorBlock
      ? stripHTML(authorBlock[1]).split(/\s*[,;]\s*/).map((name) => name.trim()).filter((name) => name && !/^n\/a$/i.test(name))
      : [];

    const statusBlock = header.match(/<h3\b[^>]*>\s*Status\s*<\/h3>\s*<p\b[^>]*>([\s\S]*?)<\/p>/i);
    const status = (statusBlock ? stripHTML(statusBlock[1]) : "") || "Unknown";

    const summary = header.match(/<h2\b[^>]*>[^<]*summary[^<]*<\/h2>\s*<p\b[^>]*>([\s\S]*?)<\/p>/i);
    // The site prefixes every summary with a generated "You are reading X, a
    // manga that covering ..." sentence; the real synopsis follows it.
    const description = summary
      ? stripHTML(summary[1])
        .replace(/\s+/g, " ")
        .replace(/^You are reading .*?, a manga that covering [^.]*?\s*\.\s*/i, "")
        .replace(/\s+([,.;:])/g, "$1")
        .trim()
      : "";

    rememberGate(slugOf(id), genres);
    return {
      id,
      href: id,
      url: id,
      title,
      description,
      image,
      authors,
      author: authors.join(", "),
      genres,
      status,
    };
  }

  // --- chapters -------------------------------------------------------------------------

  // Only the title's own chapter links count (the page also links other
  // titles in widgets): ownership is enforced by the /read/<slug>/ prefix.
  function parseChaptersHTML(html, seriesURL) {
    const slug = slugOf(normalizedSeriesURL(seriesURL));
    const chapters = [];
    const seen = new Set();
    const pattern = /<a\b[^>]*>([\s\S]*?)<\/a>/gi;
    let anchor;
    const text = String(html);
    while ((anchor = pattern.exec(text)) !== null) {
      const tag = anchor[0].match(/^<a\b[^>]*>/i)[0];
      if (!/\bdata-chapter=/i.test(tag)) continue;
      let id;
      try { id = normalizedChapterURL(absoluteURL(decodeEntities(attribute(tag, "href")))); } catch (_) { continue; }
      if (!id.startsWith(`${BASE_URL}/read/${slug}/`) || seen.has(id)) continue;
      const heading = anchor[1].match(/<h5\b[^>]*>([\s\S]*?)<\/h5>/i);
      const title = stripHTML(heading ? heading[1] : "");
      if (!title) continue;
      const numberText = attribute(tag, "data-chapter") || (id.match(/chapter-([0-9]+(?:\.[0-9]+)?)$/) || [])[1];
      const number = Number(numberText);
      seen.add(id);
      chapters.push({
        id,
        href: id,
        url: id,
        title,
        number: Number.isFinite(number) ? number : null,
        releaseDate: null, // the site only shows relative times ("4 months ago")
        language: SITE.language,
      });
    }
    return chapters;
  }

  async function fetchSeriesPage(href) {
    return fetchDirect(href, { maxBytesHint: 8 * 1024 * 1024 });
  }

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    return parseDetailsHTML(await fetchSeriesPage(href), href);
  }

  async function extractChapters(id) {
    const href = normalizedSeriesURL(id);
    const page = await fetchSeriesPage(href);
    const genres = genreLinks(titleHeaderRegion(page));
    assertAllowedGenres(genres);
    rememberGate(slugOf(href), genres);
    let chapters = parseChaptersHTML(page, href);
    if (!chapters.length) throw new Error(`${SITE.name} returned no chapters for this series.`);
    const slug = slugOf(href);
    const button = (label) => {
      const link = String(page).match(new RegExp(`href=["']([^"']*/read/${slug}/chapter-[0-9.]+)["']\\s*>\\s*Read ${label}`, "i"));
      try { return link ? normalizedChapterURL(link[1]) : null; } catch (_) { return null; }
    };
    // The site lists one not-yet-published placeholder above "Read Latest"
    // (its reader page only says "Coming Soon..."); chapters newer than the
    // "Read Latest" target are dropped.
    const latest = button("Latest");
    if (latest) {
      const latestChapter = chapters.find((chapter) => chapter.id === latest);
      if (!latestChapter) throw new Error(`${SITE.name} chapter list is incomplete (missing ${latest}).`);
      if (latestChapter.number !== null) {
        chapters = chapters.filter((chapter) => chapter.number === null || chapter.number <= latestChapter.number);
      }
    }
    // Completeness: the "Read First" target must be in the list too.
    const first = button("First");
    if (first && !chapters.some((chapter) => chapter.id === first)) {
      throw new Error(`${SITE.name} chapter list is incomplete (missing ${first}).`);
    }
    return chapters;
  }

  // --- images ---------------------------------------------------------------------------

  function parseImagesHTML(html, slug) {
    const pages = [];
    const seen = new Set();
    const pattern = /<img\b[^>]*>/gi;
    const wanted = new RegExp(`^https://([a-z0-9.-]+)/comic/${slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/[^/]+/[0-9]+\\.(?:jpe?g|png|webp|avif|gif)$`, "i");
    let match;
    while ((match = pattern.exec(String(html))) !== null) {
      const url = absoluteURL(attribute(match[0], "src"));
      const parsed = url.match(wanted);
      if (!parsed || !IMAGE_HOSTS.has(parsed[1].toLowerCase()) || seen.has(url)) continue;
      seen.add(url);
      pages.push({
        url,
        headers: { Accept: "image/avif,image/webp,image/*,*/*", Referer: `${BASE_URL}/` },
      });
    }
    return pages;
  }

  async function extractImages(id) {
    const href = normalizedChapterURL(id);
    const slug = href.slice(`${BASE_URL}/read/`.length).split("/")[0];
    // Chapter pages carry no genres, so the owning title page is verified first.
    const known = gateCache.get(slug);
    let genres = known && Date.now() - known.at < GATE_TTL ? known.genres : null;
    if (!genres) {
      genres = genreLinks(titleHeaderRegion(await fetchSeriesPage(`${BASE_URL}/manga/${slug}`)));
      assertAllowedGenres(genres);
      rememberGate(slug, genres);
    }
    assertAllowedGenres(genres);
    const html = await fetchDirect(href, { maxBytesHint: 4 * 1024 * 1024 });
    const pages = parseImagesHTML(html, slug);
    if (!pages.length) {
      const soon = /Coming Soon/i.test(html) ? " (the site lists this chapter but has not published its pages yet)" : "";
      throw new Error(`${SITE.name} chapter returned no readable pages${soon}.`);
    }
    return pages;
  }

  // --- discovery ------------------------------------------------------------------------

  async function discoveryHome() {
    const sections = [];
    for (const [feed, config] of Object.entries(SITE.feeds)) {
      const result = await searchResults(`__feed:${feed}`, 1);
      sections.push({ id: feed, title: config.title, items: result.items });
    }
    return { sections };
  }

  async function discoveryFeed(feedID, page = 1) {
    const requested = String(feedID || "").toLowerCase();
    const feed = SITE.feeds[requested] ? requested : Object.keys(SITE.feeds)[0];
    return searchResults(`__feed:${feed}`, page);
  }

  const handlers = { searchResults, extractDetails, extractChapters, extractImages, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
