"use strict";

(() => {
  // ===========================================================================
  // SITE CONFIG
  // MangaBerri runs a Laravel app: /browse (search, genre filter, sort and
  // pagination in one page), /title/<slug>, /read/<slug>/<chapter id>.
  // It has no /search route (404) and rejects search text shorter than 3
  // characters by redirecting to the home page.
  // ===========================================================================
  const SITE = {
    name: "MangaBerri",
    baseURL: "https://mangaberri.com",
    language: "en",
    // Floor between two requests from this module, in milliseconds.
    minRequestSpacing: 400,
    minQueryLength: 3,
    // Discovery feeds: path (relative to the base URL) plus a query string.
    feeds: {
      popular: { title: "Most Read", path: "/browse", query: "sort=popular" },
      latest: { title: "Latest Updates", path: "/browse", query: "sort=latest" },
    },
    // CONTENT GATE. Genre names the site's own genre filter understands that
    // mark a title as adult / sexualised. Listing and search cards carry only
    // one genre, so they are filtered against the set of titles the site
    // returns for each of these genres. An unknown genre returns an empty list
    // (verified), and the module refuses to run if the filter looks unfiltered
    // or ignored.
    blockedGenres: ["Ecchi", "Harem", "Hentai", "Smut", "Mature", "Adult", "Erotica", "NSFW", "Sexual Violence", "Lolicon", "Shotacon"],
    // Genres that must return titles for the gate to be considered working
    // (the site really carries these tags today).
    requiredNonEmptyGenres: ["Ecchi", "Harem"],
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

  // Strict RFC 3986: spaces, square brackets, non-ASCII and other characters
  // outside the unreserved/reserved sets are percent-encoded so the app does
  // not re-encode the URL. Existing %XX escapes are kept; a stray % becomes %25.
  function encodeStrict(value) {
    return String(value)
      .replace(/%(?![0-9A-Fa-f]{2})/g, "%25")
      .replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/gu, (character) => encodeURIComponent(character)
        .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`));
  }

  // Only the site's own host is ever returned to the app.
  function sameSiteURL(value) {
    const url = encodeStrict(absoluteURL(value));
    return url === BASE_URL || url.startsWith(`${BASE_URL}/`) ? url : "";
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

  // Chapter id: <base>/read/<series slug>/<numeric id>.
  function normalizedChapterURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:${ESCAPED_BASE})?\\/?read\\/(${SLUG})\\/(\\d+)(?:\\/|[?#]|$)`, "i"));
    if (match) return `${BASE_URL}/read/${match[1].toLowerCase()}/${match[2]}`;
    throw new Error(`Invalid ${SITE.name} chapter identifier.`);
  }

  function chapterSlug(id) {
    return normalizedChapterURL(id).slice(`${BASE_URL}/read/`.length).split("/")[0];
  }

  function chapterNumber(title) {
    const match = String(title || "").match(/(?:chapter|chap\.?|ch\.?|episode|ep\.?)[\s#:-]*([0-9]+(?:\.[0-9]+)?)/i)
      || String(title || "").match(/^\s*([0-9]+(?:\.[0-9]+)?)\b/);
    return match ? Number(match[1]) : null;
  }

  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

  // "Dec 07, 2026" -> "2026-12-07"
  function parseDate(value) {
    const match = String(value || "").match(/\b([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),\s*(\d{4})\b/);
    const month = match ? MONTHS[match[1].toLowerCase()] : null;
    if (!match || !month) return null;
    return `${match[3]}-${String(month).padStart(2, "0")}-${String(Number(match[2])).padStart(2, "0")}`;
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
    return /<a\b[^>]*\bhref=["'][^"']*[?&;]page=\d+[^"']*["'][^>]*>\s*Next\b/i.test(String(html));
  }

  function resultCount(html) {
    const match = String(html).match(/<span\b[^>]*data-result-count[^>]*>\s*([0-9][0-9,]*)\s+stor(?:y|ies) found/i);
    return match ? Number(match[1].replace(/,/g, "")) : null;
  }

  function isBrowsePage(html) {
    return /data-browse-results/i.test(String(html)) && resultCount(html) !== null;
  }

  const BLOCKLIST_TTL = 30 * 60 * 1000;
  // The site pages 24 titles at a time; a blocked genre larger than this many
  // pages means the filter is being ignored, so the module refuses to run.
  const BLOCKLIST_MAX_PAGES = 6;
  let blocklist = null;
  let blocklistLoading = null;

  function blocklistURL(genre, page) {
    return `${BASE_URL}/browse?genre=${encodeURIComponent(genre)}${page > 1 ? `&page=${page}` : ""}`;
  }

  // Fails closed: any incomplete read throws instead of listing unfiltered titles.
  async function loadBlocklist() {
    if (blocklist && Date.now() - blocklist.at < BLOCKLIST_TTL) return blocklist.slugs;
    if (!blocklistLoading) {
      blocklistLoading = (async () => {
        const slugs = new Set();
        for (const genre of SITE.blockedGenres) {
          let found = 0;
          let advertised = null;
          for (let page = 1; page <= BLOCKLIST_MAX_PAGES + 1; page += 1) {
            if (page > BLOCKLIST_MAX_PAGES) {
              throw new Error(`${SITE.name} content filter did not narrow the catalogue; refusing to list unfiltered titles.`);
            }
            const html = await fetchDirect(blocklistURL(genre, page), { maxBytesHint: 2 * 1024 * 1024, noCache: true });
            if (!isBrowsePage(html)) {
              throw new Error(`${SITE.name} content filter page was not recognised; refusing to list unfiltered titles.`);
            }
            advertised = resultCount(html);
            const items = parseCards(html);
            for (const item of items) slugs.add(seriesSlug(item.id));
            found += items.length;
            if (!hasNextPage(html)) break;
          }
          if (advertised !== null && found < advertised) {
            throw new Error(`${SITE.name} content filter for "${genre}" was incomplete (${found}/${advertised}); refusing to list unfiltered titles.`);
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

  // Cards: <article class="manga-card"><a href=".../title/slug"> ... <img src> ... <h3>Name</h3></a>
  function parseCards(html) {
    const items = [];
    const seen = new Set();
    const blocks = String(html).split(/<article\b[^>]*class=(?:"[^"]*\bmanga-card\b[^"]*"|'[^']*\bmanga-card\b[^']*')[^>]*>/i).slice(1);
    for (const block of blocks) {
      const end = block.search(/<\/article>/i);
      const card = end >= 0 ? block.slice(0, end) : block;
      const link = card.match(/<a\b[^>]*href=(["'])([^"']+)\1/i);
      const heading = card.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i);
      if (!link || !heading) continue;
      let id;
      try { id = normalizedSeriesURL(absoluteURL(link[2])); } catch (_) { continue; }
      const title = stripHTML(heading[1]);
      if (!title || seen.has(id)) continue;
      const img = card.match(/<img\b[^>]*>/i);
      seen.add(id);
      items.push({ id, href: id, title, image: img ? sameSiteURL(attribute(img[0], "src") || attribute(img[0], "data-src")) : "" });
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
    const text = encodeURIComponent(String(query || "").trim().slice(0, 100)).replace(/%20/g, "+");
    return `${BASE_URL}/browse?q=${text}${page > 1 ? `&page=${page}` : ""}`;
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const feed = feedName(query);
    const text = String(query || "").trim();
    // The site redirects searches under 3 characters to its home page.
    if (!feed && Array.from(text).length < SITE.minQueryLength) return { items: [], hasMore: false };
    const html = await fetchDirect(feed ? listingURL(feed, currentPage) : searchURL(text, currentPage), {
      maxBytesHint: 3 * 1024 * 1024,
    });
    if (!isBrowsePage(html)) {
      throw new Error(`${SITE.name} ${feed ? "listing" : "search"} page was not recognised (no results markup).`);
    }
    const raw = parseCards(html);
    const total = resultCount(html);
    if (!raw.length && !(total === 0 || (currentPage > 1 && !feed))) {
      throw new Error(`${SITE.name} ${feed ? "listing" : "search"} page was not recognised (no cards).`);
    }
    let items = raw;
    if (raw.length) {
      const blocked = await loadBlocklist();
      items = raw.filter((item) => !blocked.has(seriesSlug(item.id)));
    }
    return { items, hasMore: hasNextPage(html) };
  }

  // --- details -----------------------------------------------------------------

  // The genre links are the tags block on the title page.
  function genresFromTitlePage(html) {
    const tags = String(html).match(/<div\b[^>]*class=["'][^"']*\btags\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    if (!tags) return null;
    return Array.from(tags[1].matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)).map((m) => stripHTML(m[1])).filter(Boolean);
  }

  function detailSection(html) {
    const text = String(html);
    const start = text.search(/<section\b[^>]*class=["'][^"']*\bdetail\b[^"']*["']/i);
    if (start < 0) return "";
    const rest = text.slice(start);
    const end = rest.search(/<\/section>/i);
    return end >= 0 ? rest.slice(0, end) : rest;
  }

  // The title page must expose its genre list; without it the title cannot be
  // checked, so it is refused (fail closed).
  function requireGenres(section) {
    const genres = genresFromTitlePage(section);
    if (genres === null || !genres.length) {
      throw new Error(`${SITE.name} title page did not list genres; refusing to read an unverifiable title.`);
    }
    assertAllowedGenres(genres);
    return genres;
  }

  function parseDetailsHTML(html, id) {
    const section = detailSection(html);
    if (!section) throw new Error(`${SITE.name} details page was not recognised.`);
    const heading = section.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    const title = stripHTML((heading || [])[1] || "");
    if (!title) throw new Error(`${SITE.name} details did not contain a title.`);

    const genres = requireGenres(section);

    const cover = section.match(/<img\b[^>]*\bdetail-cover\b[^>]*>/i);
    const image = cover
      ? sameSiteURL(attribute(cover[0], "src"))
      : sameSiteURL(attribute((String(html).match(/<meta\b[^>]*property=["']og:image["'][^>]*>/i) || [""])[0], "content"));

    const eyebrow = stripHTML((section.match(/<div\b[^>]*class=["'][^"']*\beyebrow\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i) || [])[1] || "");
    const statusWord = (eyebrow.split("·")[0] || "").trim().toLowerCase();
    const status = statusWord ? statusWord.charAt(0).toUpperCase() + statusWord.slice(1) : "Unknown";

    const credit = stripHTML((section.match(/<p\b[^>]*class=["'][^"']*\bmuted\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/i) || [])[1] || "");
    const authors = Array.from(new Set(credit.split(/\s*(?:,|;|\/|&|\band\b)\s*/i).map((s) => s.trim()).filter(Boolean)));

    const synopsis = section.match(/<p\b[^>]*class=["'][^"']*\bsynopsis\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/i);
    const description = synopsis
      ? stripHTML(synopsis[1])
      : decodeEntities(attribute((String(html).match(/<meta\b[^>]*property=["']og:description["'][^>]*>/i) || [""])[0], "content")).trim();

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

  // --- chapters ------------------------------------------------------------------

  // Only the "chapters" and "volumes" panels of the title page. The RAW panel
  // (untranslated scans) is skipped on purpose, and the page also carries a
  // related-titles widget that links to other series.
  function panelRegion(html, name) {
    const text = String(html);
    const open = text.match(new RegExp(`<div\\b[^>]*\\bid=["']${name}-panel["'][^>]*>`, "i"));
    if (!open) return "";
    const rest = text.slice(open.index + open[0].length);
    const end = rest.search(/\bid=["'](?:chapters|volumes|raw)-panel["']|<\/section>/i);
    return end >= 0 ? rest.slice(0, end) : rest;
  }

  function parseChaptersHTML(html, slug) {
    const chapters = [];
    const seen = new Set();
    for (const group of ["chapters", "volumes"]) {
      const panel = panelRegion(html, group);
      for (const match of panel.matchAll(new RegExp(`<a\\b[^>]*\\bdata-chapter-group=["']${group}["'][^>]*>[\\s\\S]*?<\\/a>`, "gi"))) {
        const link = match[0];
        let id;
        try { id = normalizedChapterURL(absoluteURL(attribute(link, "href"))); } catch (_) { continue; }
        // Chapters that belong to another series are never returned.
        if (chapterSlug(id) !== slug || seen.has(id)) continue;
        const strong = link.match(/<strong\b[^>]*>([\s\S]*?)<\/strong>/i);
        const title = stripHTML(strong ? strong[1] : link);
        if (!title) continue;
        seen.add(id);
        chapters.push({
          id,
          href: id,
          url: id,
          title,
          number: chapterNumber(title),
          releaseDate: parseDate(stripHTML(link)),
          language: SITE.language,
        });
      }
    }
    return chapters;
  }

  // Sum of the "Chapters" and "Volumes" tab counts (the RAW tab is ignored).
  function advertisedChapterCount(html) {
    let total = null;
    for (const group of ["chapters", "volumes"]) {
      const match = String(html).match(new RegExp(`<button\\b[^>]*data-chapter-tab=["']${group}["'][^>]*>[^<]*<span>\\s*([0-9][0-9,]*)\\s*<\\/span>`, "i"));
      if (match) total = (total || 0) + Number(match[1].replace(/,/g, ""));
    }
    return total;
  }

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    const details = parseDetailsHTML(await fetchDirect(href, { maxBytesHint: 4 * 1024 * 1024 }), href);
    await assertSeriesAllowed(seriesSlug(href));
    return details;
  }

  async function extractChapters(id) {
    const href = normalizedSeriesURL(id);
    const slug = seriesSlug(href);
    const page = await fetchDirect(href, { maxBytesHint: 8 * 1024 * 1024 });
    requireGenres(detailSection(page));
    await assertSeriesAllowed(slug);
    const chapters = parseChaptersHTML(page, slug);
    if (!chapters.length) throw new Error(`${SITE.name} returned no chapters for this series.`);
    const advertised = advertisedChapterCount(page);
    if (advertised === null) throw new Error(`${SITE.name} chapter list could not be verified as complete (no advertised count).`);
    if (chapters.length < advertised) {
      throw new Error(`${SITE.name} chapter list was incomplete (${chapters.length}/${advertised}).`);
    }
    return chapters;
  }

  // --- images --------------------------------------------------------------------

  function readerRegion(html) {
    const text = String(html);
    const start = text.search(/<div\b[^>]*\bdata-reader\b(?![-\w])[^>]*>/i);
    if (start < 0) return "";
    const rest = text.slice(start);
    const end = rest.search(/<div\b[^>]*class=["'][^"']*\breader-end\b/i);
    return end >= 0 ? rest.slice(0, end) : rest;
  }

  function parseImagesHTML(region) {
    const pages = [];
    const seen = new Set();
    const pattern = /<img\b[^>]*\bdata-page-image\b[^>]*>/gi;
    let match;
    while ((match = pattern.exec(region)) !== null) {
      const url = sameSiteURL(attribute(match[0], "src") || attribute(match[0], "data-src"));
      if (!url || seen.has(url)) continue;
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
    const slug = chapterSlug(href);
    const html = await fetchDirect(href, { maxBytesHint: 4 * 1024 * 1024 });
    const region = readerRegion(html);
    if (!region) throw new Error(`${SITE.name} chapter page was not recognised (no reader).`);
    // The reader links back to its own series: it must agree with the URL.
    const back = region.match(/<div\b[^>]*class=["'][^"']*\breader-heading\b[^"']*["'][^>]*>\s*<a\b[^>]*href=(["'])([^"']+)\1/i);
    let owner = "";
    try { owner = back ? seriesSlug(absoluteURL(back[2])) : ""; } catch (_) { owner = ""; }
    if (!owner) throw new Error(`${SITE.name} chapter page did not identify its series; refusing to read an unverifiable title.`);
    if (owner !== slug) throw new Error(`${SITE.name} chapter page belongs to a different series than its address.`);
    await assertSeriesAllowed(owner);
    const pages = parseImagesHTML(region);
    if (!pages.length) {
      const locked = /login to read|must be logged in|premium chapter|locked/i.test(html);
      throw new Error(`${SITE.name} chapter returned no readable pages${locked ? " (chapter is locked)" : ""}.`);
    }
    const advertised = (stripHTML((region.match(/<div\b[^>]*class=["'][^"']*\breader-heading\b[^"']*["'][^>]*>[\s\S]*?<\/div>/i) || [""])[0]).match(/\b([0-9][0-9,]*)\s+pages?\b/i) || [])[1];
    if (!advertised) throw new Error(`${SITE.name} chapter page count could not be verified.`);
    if (pages.length < Number(advertised.replace(/,/g, ""))) {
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
