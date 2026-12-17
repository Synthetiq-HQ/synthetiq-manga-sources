"use strict";

(() => {
  // ===========================================================================
  // SITE CONFIG - MangaCherri runs the same house engine as MangaMikan
  // (/title/<slug>, /read/<id>, /search?q=, /manga?genre=) with a different
  // theme: CSS classes are `cherri-*`, listing and search cards carry genre
  // chips, the title page has no <nav aria-label="Genres">.
  // ===========================================================================
  const SITE = {
    name: "MangaCherri",
    baseURL: "https://mangacherri.com",
    language: "en",
    // Floor between two requests from this module, in milliseconds.
    minRequestSpacing: 400,
    // Discovery feeds: path (relative to the base URL) plus a query string.
    feeds: {
      popular: { title: "Most Viewed", path: "/manga", query: "sort=popular" },
      latest: { title: "Latest Updates", path: "/latest", query: "sort=updated" },
    },
    // Items per listing / search page (the site's default).
    pageSize: 24,
    // CONTENT GATE (fail closed). Genre slugs / names that mark a title as
    // adult or sexualised. The site only offers "harem" today (no ecchi,
    // hentai, smut, mature or adult genre exists), the other names are kept so
    // the gate keeps working if the site adds them.
    blockedGenres: ["ecchi", "harem", "hentai", "smut", "mature", "adult", "erotica", "nsfw", "lolicon", "shotacon"],
    // Second layer: a title whose description uses explicit sexual wording is
    // refused even when its genre chips look harmless (the site's tagging is
    // incomplete). Deliberately broad; false positives only hide a title.
    blockedTextPattern: /\b(ecchi|erotic\w*|hentai|nsfw|smut\w*|lewd\w*|sex|sexual\w*|sexy|fetish\w*|nude|nudity|naked|orgasm\w*|breast\w*|aphrodisiac\w*|r-?18|18\+|harem)\b/i,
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

  // Returns a human readable reason when the genres or the description mark a
  // title as adult / sexualised, otherwise null.
  function blockReason(genres, description) {
    const genre = blockedGenre(genres);
    if (genre) return `tagged "${genre}"`;
    const word = String(description || "").match(SITE.blockedTextPattern);
    if (word) return `described with "${word[1].toLowerCase()}"`;
    return null;
  }

  function assertAllowed(genres, description) {
    const reason = blockReason(genres, description);
    if (reason) {
      throw new Error(`${SITE.name} title is ${reason} and is not available in this module (adult/mature content is excluded).`);
    }
  }

  function hasNextPage(html) {
    return /<a\b[^>]*\bhref=["'][^"']+["'][^>]*>\s*Next\b/i.test(String(html)) || /<(?:a|link)\b[^>]*\brel=["']next["']/i.test(String(html));
  }

  function chipGenres(html) {
    return Array.from(String(html).matchAll(/<a\b[^>]*href=["'][^"']*\/genre\/[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi)).map((m) => stripHTML(m[1])).filter(Boolean);
  }

  // --- listings and search ---------------------------------------------------

  // Cards: <article class="cherri-list-card"> with a title link, genre chips
  // (<div class="cherri-detail__chips">) and a description <p>. A card without
  // a chip block cannot be verified, so the whole page is refused. Blocked
  // cards are dropped and counted.
  function parseCards(html) {
    const items = [];
    const seen = new Set();
    let hidden = 0;
    const blocks = String(html).split(/<article\b[^>]*class=(?:"[^"]*\bcherri-list-card\b[^"]*"|'[^']*\bcherri-list-card\b[^']*')[^>]*>/i).slice(1);
    for (const raw of blocks) {
      const block = raw.split(/<\/article>/i)[0];
      const link = block.match(/<h2\b[^>]*>\s*<a\b[^>]*href=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      let id;
      try { id = normalizedSeriesURL(absoluteURL(link[2])); } catch (_) { continue; }
      const title = stripHTML(link[3]);
      if (!title || seen.has(id)) continue;
      const chips = block.match(/<div\b[^>]*class=["'][^"']*\bcherri-detail__chips\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
      if (!chips) throw new Error(`${SITE.name} listing card did not list genres; refusing to show an unverifiable title.`);
      const description = stripHTML((block.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || "");
      seen.add(id);
      if (blockReason(chipGenres(chips[1]), `${title}\n${description}`)) { hidden += 1; continue; }
      const img = block.match(/<img\b[^>]*>/i);
      items.push({ id, href: id, title, image: img ? absoluteURL(attribute(img[0], "src") || attribute(img[0], "data-src")) : "" });
    }
    return { items, hidden };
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

  function resultTotal(html) {
    const match = String(html).match(/<div\b[^>]*class=["'][^"']*\bcherri-result\b[^"']*["'][^>]*>[\s\S]*?<strong>\s*([0-9][0-9,]*)(?:\s+stories)?\s*<\/strong>/i);
    return match ? Number(match[1].replace(/,/g, "")) : null;
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const feed = feedName(query);
    if (!feed && !String(query || "").trim()) return { items: [], hasMore: false };
    const html = await fetchDirect(feed ? listingURL(feed, currentPage) : searchURL(query, currentPage), {
      maxBytesHint: 3 * 1024 * 1024,
    });
    const parsed = parseCards(html);
    const total = resultTotal(html);
    if (!parsed.items.length && !parsed.hidden) {
      const recognised = !feed && total === 0;
      if (!recognised && (currentPage <= 1 || feed)) {
        throw new Error(`${SITE.name} ${feed ? "listing" : "search"} page was not recognised (no results markup).`);
      }
    }
    let hasMore = hasNextPage(html);
    if (!hasMore && total !== null) hasMore = currentPage * SITE.pageSize < total;
    return { items: parsed.items, hasMore };
  }

  // --- details -----------------------------------------------------------------

  // The detail block of a title page: genres, status, description. A page
  // that does not expose its genre chips cannot be checked, so it is refused.
  function detailBlock(html) {
    const start = String(html).search(/<section\b[^>]*class=["'][^"']*\bcherri-detail\b[^"']*["']/i);
    if (start < 0) throw new Error(`${SITE.name} title page was not recognised (no detail block).`);
    const rest = String(html).slice(start);
    const end = rest.search(/<section\b[^>]*class=["'][^"']*\bsocial-share\b/i);
    return end > 0 ? rest.slice(0, end) : rest.slice(0, 60000);
  }

  function detailGenres(block) {
    const chips = block.match(/<nav\b[^>]*class=["'][^"']*\bcherri-detail__chips\b[^"']*["'][^>]*>([\s\S]*?)<\/nav>/i);
    if (!chips) throw new Error(`${SITE.name} title page did not list genres; refusing to read an unverifiable title.`);
    return chipGenres(chips[1]);
  }

  function detailDescription(block) {
    const match = block.match(/<div\b[^>]*class=["'][^"']*\bcherri-detail__description\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    return match ? stripHTML(match[1]) : "";
  }

  function checkedDetail(html) {
    const block = detailBlock(html);
    const genres = detailGenres(block);
    const title = stripHTML((block.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || "");
    const description = detailDescription(block);
    assertAllowed(genres, `${title}\n${description}`);
    return { block, genres, title, description };
  }

  function parseDetailsHTML(html, id) {
    const { block, genres, title, description } = checkedDetail(html);
    if (!title) throw new Error(`${SITE.name} details did not contain a title.`);

    const cover = block.match(/<div\b[^>]*class=["'][^"']*\bcherri-detail__cover\b[^"']*["'][^>]*>[\s\S]*?(<img\b[^>]*>)/i);
    const image = cover
      ? absoluteURL(attribute(cover[1], "src"))
      : absoluteURL(attribute((html.match(/<meta\b[^>]*property=["']og:image["'][^>]*>/i) || [""])[0], "content"));

    const alt = stripHTML((block.match(/<p\b[^>]*class=["'][^"']*\bcherri-detail__alt\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/i) || [])[1] || "");
    const eyebrow = stripHTML((block.match(/<p\b[^>]*class=["'][^"']*\beyebrow\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/i) || [])[1] || "");
    const statusMatch = eyebrow.match(/·\s*([A-Za-z ]+)$/);
    const status = statusMatch ? statusMatch[1].trim().toLowerCase().replace(/^./, (c) => c.toUpperCase()) : "Unknown";

    // Author: the bare <p><strong>Name</strong></p> that follows the description.
    const afterDescription = block.slice(Math.max(0, block.search(/\bcherri-detail__description\b/i)));
    const authorMatch = afterDescription.match(/<\/div>\s*<p>\s*<strong>([^<]+)<\/strong>\s*<\/p>/i);
    const authors = authorMatch
      ? Array.from(new Set(stripHTML(authorMatch[1]).split(/\s*(?:,|;|\/|&|\band\b)\s*/i).map((s) => s.trim()).filter(Boolean)))
      : [];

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

  // Only the rows of the title page's own chapter lists (data-chapter-list);
  // the page also carries other widgets that link to other titles.
  function parseChaptersHTML(html) {
    const start = String(html).search(/<div\b[^>]*\bdata-chapter-list\b/i);
    if (start < 0) return [];
    const chapters = [];
    const seen = new Set();
    const rows = String(html).slice(start).split(/<a\b(?=[^>]*\bdata-chapter-row\b)/i).slice(1);
    for (const raw of rows) {
      const row = raw.split(/<\/a>/i)[0];
      const href = row.match(/\bhref=(["'])([^"']+)\1/i);
      if (!href) continue;
      let id;
      try { id = normalizedChapterURL(absoluteURL(href[2])); } catch (_) { continue; }
      if (seen.has(id)) continue;
      const strong = row.match(/<strong\b[^>]*>([\s\S]*?)<\/strong>/i);
      const title = stripHTML(strong ? strong[1].replace(/<em\b[\s\S]*?<\/em>/gi, "") : "");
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
    const match = String(html).match(/<small>\s*CHAPTERS\s*<\/small>\s*<strong>\s*([0-9][0-9,]*)\s*<\/strong>/i);
    return match ? Number(match[1].replace(/,/g, "")) : null;
  }

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    return parseDetailsHTML(await fetchDirect(href, { maxBytesHint: 4 * 1024 * 1024 }), href);
  }

  async function extractChapters(id) {
    const href = normalizedSeriesURL(id);
    const page = await fetchDirect(href, { maxBytesHint: 8 * 1024 * 1024 });
    checkedDetail(page);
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
      if (!url.startsWith(`${BASE_URL}/`) || seen.has(url)) continue;
      seen.add(url);
      pages.push({
        url,
        headers: { Accept: "image/avif,image/webp,image/*,*/*", Referer: `${BASE_URL}/` },
      });
    }
    return pages;
  }

  // A chapter page carries no genres, so the owning title page is read (and
  // gated) first. Any failure to verify the owner refuses the chapter.
  async function extractImages(id) {
    const href = normalizedChapterURL(id);
    const html = await fetchDirect(href, { maxBytesHint: 4 * 1024 * 1024 });
    const owner = attribute((html.match(/<div\b[^>]*\bdata-cherri-reader\b[^>]*>/i) || [""])[0], "data-manga-slug");
    if (!owner || !new RegExp(`^${SLUG}$`, "i").test(owner)) {
      throw new Error(`${SITE.name} chapter page did not identify its series; refusing to read an unverifiable title.`);
    }
    checkedDetail(await fetchDirect(normalizedSeriesURL(owner), { maxBytesHint: 4 * 1024 * 1024 }));
    const pages = parseImagesHTML(html);
    if (!pages.length) {
      const locked = /login to read|must be logged in|premium chapter|locked/i.test(html);
      throw new Error(`${SITE.name} chapter returned no readable pages${locked ? " (chapter is locked)" : ""}.`);
    }
    const tracker = (html.match(/<span\b[^>]*\bdata-page-count=["'](\d+)["'][^>]*>/i) || [])[1]
      || (html.match(/data-reader-current>[^<]*<\/span>\s*\/\s*(\d+)/i) || [])[1];
    const advertised = Number(tracker);
    if (!advertised) throw new Error(`${SITE.name} chapter page count could not be verified.`);
    if (pages.length < advertised) {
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
