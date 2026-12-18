"use strict";

(() => {
  // ===========================================================================
  // SITE CONFIG - the only block that should change when this file is reused
  // for another site running the same engine (the MangaMikan / MangaCherri
  // house engine: /title/<slug>, /read/<id>, /search?q=, /manga?genre=).
  // ===========================================================================
  const SITE = {
    name: "MangaMikan",
    baseURL: "https://mangamikan.com",
    language: "en",
    // Floor between two requests from this module, in milliseconds.
    minRequestSpacing: 400,
    // Discovery feeds: path (relative to the base URL) plus a query string.
    feeds: {
      popular: { title: "Most Read", path: "/manga", query: "sort=popular" },
      latest: { title: "Latest Updates", path: "/latest", query: "" },
    },
    // Items per listing / search page (the site's default).
    pageSize: 24,
    // CONTENT GATE. Genre slugs the site's own genre filter understands that
    // mark a title as adult / sexualised. Listing and search cards carry no
    // genres, so those are filtered against the set of titles the site returns
    // for each of these genres. Unknown genres return an empty list, never the
    // whole catalogue (verified), and the module still refuses to run if the
    // filter looks unfiltered.
    blockedGenres: ["ecchi", "harem", "hentai", "smut", "mature", "adult", "erotica", "nsfw"],
    // Genres that must be present in the filter result for the gate to be
    // considered working (the site really has this tag today).
    requiredNonEmptyGenres: ["ecchi", "harem"],
  };

  // ===========================================================================
  // ENGINE LOGIC
  // ===========================================================================
  const BASE_URL = SITE.baseURL.replace(/\/+$/, "");
  const ESCAPED_BASE = BASE_URL.replace(/[.*+?^${}()|[\]\\\/]/g, "\\$&");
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
        .replace(/<svg\b[\s\S]*?<\/svg>/gi, " ")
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

  // A challenge / interstitial page must be reported, never parsed.
  function looksLikeChallenge(html) {
    const head = String(html || "").slice(0, 6000);
    return /<title>\s*(?:Just a moment|Attention Required|Access denied|Checking your browser)/i.test(head)
      || /cf-browser-verification|id=["']challenge-form["']|\/cdn-cgi\/challenge-platform\/h\/[a-z]\/orchestrate|cf-turnstile|g-recaptcha|h-captcha/i.test(head);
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
        response = await globalThis.fetchv2(url, HTML_HEADERS, "GET", null, {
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
        if (status === 404 && options.allow404) return null;
        const body = await responseText(response).catch(() => "");
        if (looksLikeChallenge(body)) {
          throw new Error(`${SITE.name} is showing a bot-check page (HTTP ${status}); it cannot be read without a browser.`);
        }
        lastError = new Error(`${SITE.name} request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) throw new Error(`${SITE.name} response was dropped: ${response.dropReason || "size policy"}.`);
      const body = await responseText(response);
      if (looksLikeChallenge(body)) throw new Error(`${SITE.name} is showing a bot-check page; it cannot be read without a browser.`);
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
    const input = decodeEntities(String(value || "")).trim();
    if (!input) return "";
    if (input.startsWith("https://")) return input;
    if (input.startsWith("//")) return `https:${input}`;
    if (input.startsWith("/")) return `${BASE_URL}${input}`;
    return "";
  }

  const SLUG = "[a-z0-9][a-z0-9._~%-]*";

  // Series id: <base>/title/<slug> (full URL, path, or bare slug accepted).
  function normalizedSeriesURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:${ESCAPED_BASE})?\\/?title\\/(${SLUG})(?:\\/|[?#]|$)`, "i"));
    if (match) return `${BASE_URL}/title/${match[1].toLowerCase()}`;
    if (new RegExp(`^${SLUG}$`, "i").test(input)) return `${BASE_URL}/title/${input.toLowerCase()}`;
    throw new Error(`Invalid ${SITE.name} series identifier.`);
  }

  function seriesSlug(id) {
    return normalizedSeriesURL(id).slice(`${BASE_URL}/title/`.length);
  }

  // Chapter id: <base>/read/<numeric id>.
  function normalizedChapterURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:${ESCAPED_BASE})?\\/?read\\/(\\d+)(?:\\/|[?#]|$)`, "i"));
    if (match) return `${BASE_URL}/read/${match[1]}`;
    if (/^\d+$/.test(input)) return `${BASE_URL}/read/${input}`;
    throw new Error(`Invalid ${SITE.name} chapter identifier.`);
  }

  function chapterNumber(title) {
    const match = String(title || "").match(/(?:chapter|chap\.?|ch\.?|episode|ep\.?)[\s#:-]*([0-9]+(?:\.[0-9]+)?)/i)
      || String(title || "").match(/^\s*([0-9]+(?:\.[0-9]+)?)\b/);
    return match ? Number(match[1]) : null;
  }

  function parseDate(value) {
    const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
    return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
  }

  // --- content gate -----------------------------------------------------------

  function normalizeGenre(value) {
    return stripHTML(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  const BLOCKED_GENRES = new Set(SITE.blockedGenres.map(normalizeGenre).filter(Boolean));

  function blockedGenre(genres) {
    return (genres || []).find((genre) => BLOCKED_GENRES.has(normalizeGenre(genre))) || null;
  }

  function assertAllowedGenres(genres) {
    const hit = blockedGenre(genres);
    if (hit) {
      throw new Error(`${SITE.name} title is tagged "${hit}" and is not available in this module (adult/mature content is excluded).`);
    }
  }

  function hasNextPage(html) {
    return /<a\b[^>]*\brel=["']next["']/i.test(String(html)) || /<link\b[^>]*\brel=["']next["']/i.test(String(html));
  }

  const BLOCKLIST_TTL = 30 * 60 * 1000;
  const BLOCKLIST_MAX_PAGES = 12;
  const BLOCKLIST_PAGE_SIZE = 48;
  let blocklist = null;
  let blocklistLoading = null;

  function blocklistURL(genre, page) {
    return `${BASE_URL}/manga?genre=${encodeURIComponent(genre)}&per_page=${BLOCKLIST_PAGE_SIZE}${page > 1 ? `&page=${page}` : ""}`;
  }

  // Fails closed: any incomplete read throws instead of listing unfiltered titles.
  async function loadBlocklist() {
    if (blocklist && Date.now() - blocklist.at < BLOCKLIST_TTL) return blocklist.slugs;
    if (!blocklistLoading) {
      blocklistLoading = (async () => {
        const slugs = new Set();
        for (const genre of SITE.blockedGenres) {
          let found = 0;
          for (let page = 1; page <= BLOCKLIST_MAX_PAGES + 1; page += 1) {
            if (page > BLOCKLIST_MAX_PAGES) {
              throw new Error(`${SITE.name} content filter did not narrow the catalogue; refusing to list unfiltered titles.`);
            }
            const html = await fetchDirect(blocklistURL(genre, page), { maxBytesHint: 2 * 1024 * 1024, noCache: true });
            if (!/class=["']grid["']|The collection/i.test(html)) {
              throw new Error(`${SITE.name} content filter page was not recognised; refusing to list unfiltered titles.`);
            }
            const items = parseCards(html);
            for (const item of items) slugs.add(seriesSlug(item.id));
            found += items.length;
            if (!hasNextPage(html)) break;
          }
          if (found === 0 && SITE.requiredNonEmptyGenres.includes(genre)) {
            throw new Error(`${SITE.name} content filter returned nothing for "${genre}"; refusing to list unfiltered titles.`);
          }
        }
        blocklist = { at: Date.now(), slugs };
        return slugs;
      })().finally(() => { blocklistLoading = null; });
    }
    return blocklistLoading;
  }

  async function assertSeriesAllowed(slug) {
    const blocked = await loadBlocklist();
    if (blocked.has(String(slug).toLowerCase())) {
      throw new Error(`${SITE.name} title is tagged as adult/mature content and is not available in this module.`);
    }
  }

  // --- listings and search ---------------------------------------------------

  // Cards: <article class="card"> ... <h3 class="card__title"><a href=".../title/slug">Name</a></h3>
  function parseCards(html) {
    const items = [];
    const seen = new Set();
    const blocks = String(html).split(/<article\b[^>]*class=(?:"[^"]*\bcard\b[^"]*"|'[^']*\bcard\b[^']*')[^>]*>/i).slice(1);
    for (const block of blocks) {
      const link = block.match(/<h3\b[^>]*class=["'][^"']*\bcard__title\b[^"']*["'][^>]*>\s*<a\b[^>]*href=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      let id;
      try { id = normalizedSeriesURL(absoluteURL(link[2])); } catch (_) { continue; }
      const title = stripHTML(link[3]);
      if (!title || seen.has(id)) continue;
      const img = block.match(/<img\b[^>]*>/i);
      seen.add(id);
      items.push({ id, href: id, title, image: img ? absoluteURL(attribute(img[0], "src") || attribute(img[0], "data-src")) : "" });
    }
    return items;
  }

  function feedName(query) {
    const match = String(query || "").match(/^__feed:(\w+)$/);
    return match && SITE.feeds[match[1]] ? match[1] : null;
  }

  function listingURL(feed, page) {
    const config = SITE.feeds[feed];
    const params = [config.query, page > 1 ? `page=${page}` : ""].filter(Boolean).join("&");
    return `${BASE_URL}${config.path}${params ? `?${params}` : ""}`;
  }

  function searchURL(query, page) {
    const text = encodeURIComponent(String(query || "").trim().slice(0, 120)).replace(/%20/g, "+");
    return `${BASE_URL}/search?q=${text}${page > 1 ? `&page=${page}` : ""}`;
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const feed = feedName(query);
    if (!feed && !String(query || "").trim()) return { items: [], hasMore: false };
    const html = await fetchDirect(feed ? listingURL(feed, currentPage) : searchURL(query, currentPage), {
      maxBytesHint: 3 * 1024 * 1024,
    });
    const raw = parseCards(html);
    if (!raw.length) {
      const total = html.match(/<p>\s*([0-9][0-9,]*)\s+found\s*<\/p>/i);
      const recognised = !feed && total && Number(total[1].replace(/,/g, "")) === 0;
      if (!recognised && (currentPage <= 1 || feed)) {
        throw new Error(`${SITE.name} ${feed ? "listing" : "search"} page was not recognised (no results markup).`);
      }
    }
    let items = raw;
    if (raw.length) {
      const blocked = await loadBlocklist();
      items = raw.filter((item) => !blocked.has(seriesSlug(item.id)));
    }
    let hasMore = hasNextPage(html);
    if (!feed && !hasMore) {
      const total = html.match(/<p>\s*([0-9][0-9,]*)\s+found\s*<\/p>/i);
      if (total) hasMore = currentPage * SITE.pageSize < Number(total[1].replace(/,/g, ""));
    }
    return { items, hasMore };
  }

  // --- details -----------------------------------------------------------------

  function genresFromTitlePage(html) {
    const nav = String(html).match(/<nav\b[^>]*aria-label=["']Genres["'][^>]*>([\s\S]*?)<\/nav>/i);
    if (!nav) return null;
    return Array.from(nav[1].matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)).map((m) => stripHTML(m[1])).filter(Boolean);
  }

  // The title page must expose its genre list; without it the title cannot be
  // checked, so it is refused (fail closed).
  function requireGenres(html) {
    const genres = genresFromTitlePage(html);
    if (genres === null) throw new Error(`${SITE.name} title page did not list genres; refusing to read an unverifiable title.`);
    assertAllowedGenres(genres);
    return genres;
  }

  function parseDetailsHTML(html, id) {
    const body = String(html).slice(Math.max(0, String(html).search(/<body\b/i)));
    const bookStart = body.search(/<section\b[^>]*class=["'][^"']*\bbook\b[^"']*["']/i);
    const book = bookStart >= 0 ? body.slice(bookStart) : "";
    const heading = book.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    const title = stripHTML((heading || [])[1] || "");
    if (!title) throw new Error(`${SITE.name} details did not contain a title.`);

    const genres = requireGenres(book);

    const cover = book.match(/<div\b[^>]*class=["'][^"']*\bbook__cover\b[^"']*["'][^>]*>[\s\S]*?(<img\b[^>]*>)/i);
    const image = cover ? absoluteURL(attribute(cover[1], "src")) : absoluteURL(attribute((html.match(/<meta\b[^>]*property=["']og:image["'][^>]*>/i) || [""])[0], "content"));

    const alt = stripHTML((book.match(/<p\b[^>]*class=["'][^"']*\bbook__alt\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/i) || [])[1] || "");
    const credit = stripHTML((book.match(/<p\b[^>]*class=["'][^"']*\bbook__credit\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/i) || [])[1] || "");
    const creditMatch = credit.match(/^([^·]*?)\s*(?:·\s*By\s+(.+))?$/i);
    const status = (creditMatch && creditMatch[1].trim()) || "Unknown";
    const authors = creditMatch && creditMatch[2]
      ? Array.from(new Set(creditMatch[2].split(/\s*(?:,|;|\/|&|\band\b)\s*/i).map((s) => s.trim()).filter(Boolean)))
      : [];

    const synopsis = body.match(/<section\b[^>]*class=["'][^"']*\bsynopsis\b[^"']*["'][^>]*>([\s\S]*?)<\/section>/i);
    const clamp = synopsis ? synopsis[1].match(/<div\b[^>]*data-clamp[^>]*>([\s\S]*?)<\/div>/i) : null;
    const description = clamp
      ? stripHTML(clamp[1])
      : decodeEntities(attribute((html.match(/<meta\b[^>]*property=["']og:description["'][^>]*>/i) || [""])[0], "content")).trim();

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
      ...(alt ? { alternativeTitles: [alt] } : {}),
    };
  }

  // --- chapters ------------------------------------------------------------------

  // Only the <ol data-chapter-list> of the title page: the page also carries
  // related / popular widgets that link to other titles.
  function parseChaptersHTML(html) {
    const list = String(html).match(/<ol\b[^>]*\bdata-chapter-list\b[^>]*>([\s\S]*?)<\/ol>/i);
    if (!list) return [];
    const chapters = [];
    const seen = new Set();
    const rows = list[1].split(/<li\b[^>]*\bdata-chapter-row\b[^>]*>/i).slice(1);
    for (const row of rows) {
      const link = row.match(/<a\b[^>]*href=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      let id;
      try { id = normalizedChapterURL(absoluteURL(link[2])); } catch (_) { continue; }
      if (seen.has(id)) continue;
      const name = row.match(/<span\b[^>]*class=["'][^"']*\bchapterlist__name\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
      const title = stripHTML(name ? name[1] : link[3]);
      if (!title) continue;
      const time = row.match(/<time\b[^>]*datetime=["']([^"']+)["']/i);
      seen.add(id);
      chapters.push({
        id,
        href: id,
        url: id,
        title,
        number: chapterNumber(title),
        releaseDate: time ? parseDate(time[1]) : null,
        language: SITE.language,
      });
    }
    return chapters;
  }

  function advertisedChapterCount(html) {
    const match = String(html).match(/<h2\b[^>]*id=["']chapters-title["'][^>]*>[\s\S]*?<\/h2>\s*<p>\s*([0-9][0-9,]*)\s+available/i);
    return match ? Number(match[1].replace(/,/g, "")) : null;
  }

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    const details = parseDetailsHTML(await fetchDirect(href, { maxBytesHint: 4 * 1024 * 1024 }), href);
    await assertSeriesAllowed(seriesSlug(href));
    return details;
  }

  async function extractChapters(id) {
    const href = normalizedSeriesURL(id);
    const page = await fetchDirect(href, { maxBytesHint: 8 * 1024 * 1024 });
    const bookStart = page.search(/<section\b[^>]*class=["'][^"']*\bbook\b[^"']*["']/i);
    requireGenres(bookStart >= 0 ? page.slice(bookStart) : page);
    await assertSeriesAllowed(seriesSlug(href));
    const chapters = parseChaptersHTML(page);
    if (!chapters.length) throw new Error(`${SITE.name} returned no chapters for this series.`);
    const advertised = advertisedChapterCount(page);
    if (advertised === null) throw new Error(`${SITE.name} chapter list could not be verified as complete (no advertised count).`);
    if (chapters.length < advertised) {
      throw new Error(`${SITE.name} chapter list was incomplete (${chapters.length}/${advertised}).`);
    }
    return chapters;
  }

  // --- images --------------------------------------------------------------------

  function parseImagesHTML(html) {
    const pages = [];
    const seen = new Set();
    const start = String(html).search(/<section\b[^>]*\bid=["']chapter-reader["']/i);
    const region = start >= 0 ? String(html).slice(start) : "";
    const end = region.search(/<\/section>/i);
    const scope = end >= 0 ? region.slice(0, end) : region;
    const pattern = /<img\b[^>]*>/gi;
    let match;
    while ((match = pattern.exec(scope)) !== null) {
      const url = absoluteURL(attribute(match[0], "src") || attribute(match[0], "data-src"));
      if (!url.startsWith("https://") || seen.has(url)) continue;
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
    const html = await fetchDirect(href, { maxBytesHint: 4 * 1024 * 1024 });
    const owner = attribute((html.match(/<div\b[^>]*\bdata-reader\b[^>]*>/i) || [""])[0], "data-manga-slug");
    if (!owner) throw new Error(`${SITE.name} chapter page did not identify its series; refusing to read an unverifiable title.`);
    await assertSeriesAllowed(owner);
    const pages = parseImagesHTML(html);
    if (!pages.length) {
      const locked = /login to read|must be logged in|premium chapter|locked/i.test(html);
      throw new Error(`${SITE.name} chapter returned no readable pages${locked ? " (chapter is locked)" : ""}.`);
    }
    const advertised = Number(attribute((html.match(/<div\b[^>]*\bdata-reader\b[^>]*>/i) || [""])[0], "data-page-count"));
    if (advertised && pages.length < advertised) {
      throw new Error(`${SITE.name} chapter pages were incomplete (${pages.length}/${advertised}).`);
    }
    return pages;
  }

  // --- discovery -----------------------------------------------------------------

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
