"use strict";

(() => {
  // ===========================================================================
  // SITE CONFIG - the only block that should change when this file is reused as
  // a template for another WordPress "Madara" manga site. Everything below the
  // "GENERIC MADARA LOGIC" banner is site-neutral.
  // ===========================================================================
  const SITE = {
    // Display name used in error messages.
    name: "MangaRead",
    // Canonical origin (no trailing slash). Every id the module emits starts
    // with this, and manifest.json baseURL / allowedHosts must match it.
    baseURL: "https://www.mangaread.org",
    // Hosts (besides baseURL's) that serve page images. Informational only:
    // the manifest's allowedHosts is what the app enforces. Images for this
    // site are served from the base host itself (/wp-content/uploads/WP-manga).
    imageHosts: ["www.mangaread.org"],
    // Language code reported on chapters.
    language: "en",
    // URL segment under which titles live: <base>/<seriesPath>/<slug>/
    seriesPath: "manga",
    // Query string appended to the listing URL <base>/<seriesPath>/ for each
    // discovery feed ("m_orderby" is Madara's standard ordering parameter).
    feeds: {
      popular: { title: "Popular", query: "m_orderby=views" },
      latest: { title: "Latest Updates", query: "m_orderby=latest" },
    },
    // Madara search page size (divisor for hasMore, together with the
    // "N results for" total the search page prints). Page N>1 beyond the last
    // page answers HTTP 404.
    pageSize: 12,
    // "inline": chapter list is embedded in the title page (ajax fallback used
    // only if the inline list is empty). "ajax": always POST <title>/ajax/chapters/.
    chapterListMode: "inline",
    // Floor between two requests from this module, in milliseconds.
    minRequestSpacing: 400,
    // CONTENT GATE. Genre tags (compared after normalising case and
    // punctuation) that mark a title as adult / sexualised. Titles carrying any
    // of them are removed from search and discovery and refused by details,
    // chapters and images. The site additionally has its own adult flag
    // (search filter adult=0/1 and an "adult-content" class on the <body> of
    // title and chapter pages); 41 flagged titles carry no adult genre, so the
    // flag is enforced separately from the genres.
    blockedGenres: [
      "adult", "mature", "erotica", "pornographic", "r-18", "sexual-violence",
      "ecchi", "smut", "hentai", "doujinshi", "suggestive", "yaoi", "yuri",
      "boys-love", "girls-love", "shounen-ai", "shoujo-ai",
    ],
    // Extra tag words refused if the site ever introduces them.
    extraBlockedGenres: ["nsfw", "18", "r18", "porn", "lemon", "sexual content", "adult content"],
  };

  // ===========================================================================
  // GENERIC MADARA LOGIC
  // ===========================================================================
  const BASE_URL = SITE.baseURL.replace(/\/+$/, "");
  const ESCAPED_BASE = BASE_URL.replace(/[.*+?^${}()|[\]\\\/]/g, "\\$&");
  const SERIES_PATH = SITE.seriesPath;
  const HTML_HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    Referer: `${BASE_URL}/`,
  };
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
      .replace(/[ \t ]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }

  function attribute(tag, name) {
    const match = String(tag || "").match(
      new RegExp(`\\b${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, "i"),
    );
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
    if (typeof globalThis.fetchv2 !== "function") {
      throw new Error(`${SITE.name} requires the fetchv2 bridge.`);
    }
    const method = options.method || "GET";
    const cacheKey = `${method} ${url}`;
    if (method === "GET" && !options.noCache) {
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
        response = await globalThis.fetchv2(
          url,
          { ...HTML_HEADERS, ...(options.headers || {}) },
          method,
          options.body || null,
          {
            followRedirects: true,
            maxBytesHint: options.maxBytesHint || null,
            responseClass: "html",
          },
        );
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
      if (response.bodyDropped) {
        throw new Error(`${SITE.name} response was dropped: ${response.dropReason || "size policy"}.`);
      }
      const body = await responseText(response);
      if (looksLikeChallenge(body)) {
        throw new Error(`${SITE.name} is showing a bot-check page; it cannot be read without a browser.`);
      }
      if (body && body.trim()) {
        if (method === "GET" && !options.noCache) {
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

  const SLUG = "[a-z0-9][a-z0-9._~%-]*";

  // Series ids are canonical URLs with a trailing slash. Accepts a full URL,
  // a /manga/<slug>/ path, or a bare slug.
  function normalizedSeriesURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:${ESCAPED_BASE})?\\/?${SERIES_PATH}\\/(${SLUG})(?:\\/|[?#]|$)`, "i"));
    if (match) return `${BASE_URL}/${SERIES_PATH}/${match[1]}/`;
    if (new RegExp(`^${SLUG}$`, "i").test(input)) return `${BASE_URL}/${SERIES_PATH}/${input}/`;
    throw new Error(`Invalid ${SITE.name} series identifier.`);
  }

  // Chapter ids: <base>/<seriesPath>/<slug>/<chapter>/ (an optional volume
  // segment is tolerated). Query strings (e.g. ?style=list) are dropped.
  function normalizedChapterURL(value) {
    const input = String(value || "").trim();
    const match = input.match(
      new RegExp(`^(?:${ESCAPED_BASE})?\\/?${SERIES_PATH}\\/(${SLUG})\\/(${SLUG}(?:\\/${SLUG})?)(?:\\/|[?#]|$)`, "i"),
    );
    if (match) return `${BASE_URL}/${SERIES_PATH}/${match[1]}/${match[2]}/`;
    throw new Error(`Invalid ${SITE.name} chapter identifier.`);
  }

  function chapterNumber(title, href) {
    const fromTitle = String(title || "").match(/(?:chapter|chap\.?|ch\.?|episode|ep\.?)[\s#:-]*([0-9]+(?:\.[0-9]+)?)/i);
    if (fromTitle) return Number(fromTitle[1]);
    // Madara slugs write 4.5 as "chapter-4-5".
    const fromHref = String(href || "").match(/\/(?:chapter|ch|episode)-([0-9]+)(?:-([0-9]+))?(?:-[a-z][a-z0-9-]*)?\/?(?:[?#]|$)/i);
    if (fromHref) return Number(fromHref[2] ? `${fromHref[1]}.${fromHref[2]}` : fromHref[1]);
    return null;
  }

  const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

  // Returns YYYY-MM-DD, or null for relative ("3 days ago") or unknown formats.
  function parseDate(text) {
    const value = stripHTML(text);
    const pad = (n) => String(n).padStart(2, "0");
    let match = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) return `${match[1]}-${match[2]}-${match[3]}`;
    match = value.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/);
    if (match) return `${match[3]}-${pad(match[2])}-${pad(match[1])}`;
    match = value.match(/^([A-Za-z]{3,9})\.? (\d{1,2}),? (\d{4})$/);
    if (match) {
      const month = MONTHS.indexOf(match[1].slice(0, 3).toLowerCase());
      if (month >= 0) return `${match[3]}-${pad(month + 1)}-${pad(match[2])}`;
    }
    return null;
  }

  function imageFromTag(tag) {
    for (const name of ["data-src", "data-lazy-src", "data-cfsrc", "src"]) {
      const value = attribute(tag, name).replace(/\s+/g, "");
      if (value && !value.startsWith("data:")) return absoluteURL(value);
    }
    return "";
  }

  // --- content gate -----------------------------------------------------------

  function normalizeGenre(value) {
    return stripHTML(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  const BLOCKED_GENRES = new Set(
    [...SITE.blockedGenres, ...SITE.extraBlockedGenres].map(normalizeGenre).filter(Boolean),
  );

  function blockedGenre(genres) {
    return (genres || []).find((genre) => BLOCKED_GENRES.has(normalizeGenre(genre))) || null;
  }

  // Titles whose genre data is missing cannot be verified, so they are refused.
  function assertAllowedGenres(genres) {
    if (!genres || !genres.length) {
      throw new Error(`${SITE.name} title has no genre data to verify and is not available in this module (adult content is excluded).`);
    }
    const hit = blockedGenre(genres);
    if (hit) {
      throw new Error(`${SITE.name} title is tagged "${hit}" and is not available in this module (adult/mature content is excluded).`);
    }
  }

  // The site's own adult flag: Madara adds "adult-content" to the <body> class.
  function hasAdultFlag(html) {
    const body = String(html).match(/<body\b[^>]*>/i);
    if (!body) throw new Error(`${SITE.name} page has no <body> to verify; refusing to continue.`);
    return /\badult-content\b/i.test(attribute(body[0], "class"));
  }

  function assertNotFlaggedAdult(html) {
    if (hasAdultFlag(html)) {
      throw new Error(`${SITE.name} title is flagged adult by the site and is not available in this module (adult content is excluded).`);
    }
  }

  function seriesSlug(id) {
    return normalizedSeriesURL(id).slice(`${BASE_URL}/${SERIES_PATH}/`.length).replace(/\/$/, "").toLowerCase();
  }

  function genresFromTitlePage(html) {
    const block = (String(html).match(/<div\b[^>]*class=["']genres-content["'][^>]*>([\s\S]*?)<\/div>/i) || [])[1] || "";
    return Array.from(block.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)).map((m) => stripHTML(m[1])).filter(Boolean);
  }

  // A title page (or the parent title page of a chapter) must be neither
  // flagged adult nor carry a blocked genre, and must list genres at all.
  function assertAllowedTitlePage(html) {
    assertNotFlaggedAdult(html);
    assertAllowedGenres(genresFromTitlePage(String(html).slice(Math.max(0, String(html).search(/<body\b/i)))));
  }

  const BLOCKLIST_TTL = 30 * 60 * 1000;
  const BLOCKLIST_MAX_PAGES = 40;
  let blocklist = null;
  let blocklistLoading = null;

  function resultsTotal(html) {
    const total = String(html).match(/([0-9][0-9,]*)\s+results?\s+for/i);
    return total ? Number(total[1].replace(/,/g, "")) : null;
  }

  // Cards carry no adult flag, so beyond the adult=0 request parameter every
  // listing is checked against the slugs the site's own adult=1 search returns.
  // Fails closed: an incomplete read throws instead of letting titles through.
  async function loadBlocklist() {
    if (blocklist && Date.now() - blocklist.at < BLOCKLIST_TTL) return blocklist.slugs;
    if (!blocklistLoading) {
      blocklistLoading = (async () => {
        const slugs = new Set();
        let expected = null;
        for (let page = 1; page <= BLOCKLIST_MAX_PAGES; page += 1) {
          const html = await fetchDirect(searchPageURL("", page, "adult=1"), { maxBytesHint: 2 * 1024 * 1024, noCache: true, allow404: page > 1 });
          if (html === null) break;
          if (page === 1) {
            expected = resultsTotal(html);
            if (expected === null) throw new Error(`${SITE.name} adult flag list was not recognised; refusing to list unfiltered titles.`);
            if (expected > BLOCKLIST_MAX_PAGES * SITE.pageSize) {
              throw new Error(`${SITE.name} adult flag list is too long to read completely; refusing to list unfiltered titles.`);
            }
          }
          const rows = parseSearchHTML(html);
          for (const item of rows) slugs.add(seriesSlug(item.id));
          if (!rows.length || slugs.size >= expected) break;
        }
        if (expected === null || slugs.size < expected) {
          throw new Error(`${SITE.name} adult flag list was incomplete (${slugs.size}/${expected}); refusing to list unfiltered titles.`);
        }
        blocklist = { at: Date.now(), slugs };
        return slugs;
      })().finally(() => { blocklistLoading = null; });
    }
    return blocklistLoading;
  }

  // --- listings and search ---------------------------------------------------

  function parseSearchHTML(html) {
    const items = [];
    const seen = new Set();
    const blocks = String(html).split(/<div\b[^>]*class=(?:"[^"]*\bc-tabs-item__content\b[^"]*"|'[^']*\bc-tabs-item__content\b[^']*')[^>]*>/i).slice(1);
    for (const block of blocks) {
      const link = block.match(/<div\b[^>]*class=["'][^"']*\bpost-title\b[^"']*["'][^>]*>[\s\S]*?<a\b[^>]*href=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      const href = absoluteURL(decodeEntities(link[2]));
      if (!href || seen.has(href)) continue;
      let id;
      try { id = normalizedSeriesURL(href); } catch (_) { continue; }
      const title = stripHTML(link[3]);
      if (!title || seen.has(id)) continue;
      const img = block.match(/<img\b[^>]*>/i);
      const genreItem = block.match(/<div\b[^>]*class=["'][^"']*\bmg_genres\b[^"']*["'][^>]*>[\s\S]*?<div\b[^>]*class=["'][^"']*\bsummary-content\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
      const genres = genreItem
        ? Array.from(genreItem[1].matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)).map((m) => stripHTML(m[1])).filter(Boolean)
        : null;
      seen.add(id);
      seen.add(href);
      items.push({ id, href: id, title, image: img ? imageFromTag(img[0]) : "", genres });
    }
    return items;
  }

  function feedName(query) {
    const match = String(query || "").match(/^__feed:(\w+)$/);
    return match && SITE.feeds[match[1]] ? match[1] : null;
  }

  // Feeds use the site's search endpoint with an empty query (and Madara's own
  // m_orderby) instead of the /manga/ archive, because only search rows carry
  // the genres the content gate needs.
  function searchPageURL(query, page, extra) {
    const text = encodeURIComponent(String(query || "").trim().slice(0, 200)).replace(/%20/g, "+");
    const path = page > 1 ? `${BASE_URL}/page/${page}/` : `${BASE_URL}/`;
    return `${path}?s=${text}&post_type=wp-manga&${extra}`;
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const feed = feedName(query);
    if (!feed && !String(query || "").trim()) return { items: [], hasMore: false };
    const html = await fetchDirect(
      searchPageURL(feed ? "" : query, currentPage, `adult=0${feed ? `&${SITE.feeds[feed].query}` : ""}`),
      {
        maxBytesHint: 2 * 1024 * 1024,
        allow404: currentPage > 1, // WordPress answers 404 past the last page.
      },
    );
    if (html === null) return { items: [], hasMore: false };
    const raw = parseSearchHTML(html);
    if (!raw.length) {
      const recognised = !feed && /No matches found|Nothing found/i.test(html);
      if (!recognised && currentPage <= 1) {
        throw new Error(`${SITE.name} ${feed ? "listing" : "search"} page was not recognised (no results markup).`);
      }
    }
    // Rows carry their own genres. A row without any genre list cannot be
    // verified and is refused, as is anything on the site's adult flag list.
    const blocked = raw.length ? await loadBlocklist() : new Set();
    const items = raw
      .filter((item) => item.genres && item.genres.length && !blockedGenre(item.genres) && !blocked.has(seriesSlug(item.id)))
      .map(({ genres, ...item }) => item);
    const total = resultsTotal(html);
    const hasMore = total !== null
      ? currentPage * SITE.pageSize < total
      : raw.length >= SITE.pageSize;
    return { items, hasMore };
  }

  // --- details -----------------------------------------------------------------

  function summaryValue(html, headingPattern) {
    const match = String(html).match(
      new RegExp(`<h5>\\s*(?:${headingPattern})\\s*<\\/h5>\\s*<\\/div>\\s*<div\\b[^>]*class=["'][^"']*\\bsummary-content\\b[^"']*["'][^>]*>([\\s\\S]*?)<\\/div>\\s*(?:<\\/div>|<div\\b[^>]*class=["']post-content_item)`, "i"),
    );
    return match ? match[1] : "";
  }

  function parseDetailsHTML(html, id) {
    const body = String(html).slice(Math.max(0, String(html).search(/<body\b/i)));
    const heading = body.match(/<div\b[^>]*class=["'][^"']*\bpost-title\b[^"']*["'][^>]*>\s*<h1\b[^>]*>([\s\S]*?)<\/h1>/i)
      || body.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    // Madara puts "HOT"/"NEW" badge spans inside the h1.
    const title =
      stripHTML(String((heading || [])[1] || "").replace(/<span\b[^>]*>[\s\S]*?<\/span>/gi, " "))
      || stripHTML(((html.match(/og:title"\s+content="([^"]+)"/i) || [])[1] || "").replace(/\s*[-|–]\s*[^-|–]*$/, ""));
    if (!title) throw new Error(`${SITE.name} details did not contain a title.`);
    assertAllowedTitlePage(html);

    const cover = body.match(/<div\b[^>]*class=["'][^"']*\bsummary_image\b[^"']*["'][^>]*>[\s\S]*?(<img\b[^>]*>)/i);
    const image =
      (cover ? imageFromTag(cover[1]) : "")
      || absoluteURL(decodeEntities((html.match(/og:image"\s+content="([^"]+)"/i) || [])[1] || ""));

    const authorBlock = (body.match(/<div\b[^>]*class=["']author-content["'][^>]*>([\s\S]*?)<\/div>/i) || [])[1] || "";
    const authors = Array.from(authorBlock.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)).map((m) => stripHTML(m[1])).filter(Boolean);
    const genres = genresFromTitlePage(body);

    const status = stripHTML(summaryValue(body, "Status")) || "Unknown";

    const summary = body.match(/<div\b[^>]*class=["'][^"']*\bsummary__content\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    const description = summary
      ? stripHTML(summary[1])
      : decodeEntities((html.match(/og:description"\s+content="([^"]*)"/i) || [])[1] || "").trim();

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

  // Only the title's own chapter list: the page also carries "related" and
  // "popular" widgets whose links point at other titles, so ownership is
  // enforced by the series URL prefix, not by position alone.
  function parseChaptersHTML(html, seriesURL) {
    const chapters = [];
    const seen = new Set();
    const seriesPrefix = `${normalizedSeriesURL(seriesURL).toLowerCase()}`;
    const rowPattern = /<li\b[^>]*class=["'][^"']*\bwp-manga-chapter\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi;
    let row;
    while ((row = rowPattern.exec(String(html))) !== null) {
      const link = row[1].match(/<a\b[^>]*href=(["'])([\s\S]*?)\1[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      let id;
      try { id = normalizedChapterURL(absoluteURL(decodeEntities(link[2]).trim())); } catch (_) { continue; }
      if (!id.toLowerCase().startsWith(seriesPrefix) || seen.has(id)) continue;
      const title = stripHTML(link[3]);
      if (!title) continue;
      const date = row[1].match(/<span\b[^>]*class=["'][^"']*\bchapter-release-date\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
      seen.add(id);
      chapters.push({
        id,
        href: id,
        url: id,
        title,
        number: chapterNumber(title, id),
        releaseDate: date ? parseDate(date[1]) : null,
        language: SITE.language,
      });
    }
    return chapters;
  }

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    return parseDetailsHTML(await fetchDirect(href, { maxBytesHint: 3 * 1024 * 1024 }), href);
  }

  async function extractChapters(id) {
    const href = normalizedSeriesURL(id);
    let chapters = [];
    // The title page is always read: it carries the adult flag and genre tags
    // the content gate needs, and (mode "inline") the chapter list itself.
    const page = await fetchDirect(href, { maxBytesHint: 8 * 1024 * 1024 });
    assertAllowedTitlePage(page);
    if (SITE.chapterListMode !== "ajax") chapters = parseChaptersHTML(page, href);
    if (!chapters.length) {
      // Madara's own endpoint for the same list.
      const html = await fetchDirect(`${href}ajax/chapters/`, {
        method: "POST",
        headers: { "X-Requested-With": "XMLHttpRequest", Accept: "*/*", Referer: href },
        maxBytesHint: 8 * 1024 * 1024,
      });
      chapters = parseChaptersHTML(html, href);
    }
    if (!chapters.length) throw new Error(`${SITE.name} returned no chapters for this series.`);
    return chapters;
  }

  // --- images --------------------------------------------------------------------

  function parseImagesHTML(html) {
    const pages = [];
    const seen = new Set();
    const start = String(html).search(/<div\b[^>]*class=["'][^"']*\breading-content\b/i);
    const region = start >= 0 ? String(html).slice(start) : "";
    const pattern = /<img\b[^>]*>/gi;
    let match;
    while ((match = pattern.exec(region)) !== null) {
      const tag = match[0];
      if (!/\bwp-manga-chapter-img\b|\bpage-break\b/i.test(tag) && !/^<img\b[^>]*\bid=["']image-\d+/i.test(tag)) continue;
      const url = imageFromTag(tag);
      if (!url.startsWith("https://") || seen.has(url)) continue;
      seen.add(url);
      pages.push({
        url,
        headers: {
          Accept: "image/avif,image/webp,image/*,*/*",
          Referer: `${BASE_URL}/`,
        },
      });
    }
    return pages;
  }

  async function extractImages(id) {
    const href = normalizedChapterURL(id);
    // Chapter pages carry no genres: the parent title page is checked first
    // (cached, so it is normally one extra request per series), then the
    // chapter page's own adult flag.
    const seriesHref = href.replace(new RegExp(`^(${ESCAPED_BASE}/${SERIES_PATH}/${SLUG}/).*$`, "i"), "$1");
    assertAllowedTitlePage(await fetchDirect(seriesHref, { maxBytesHint: 8 * 1024 * 1024 }));
    const html = await fetchDirect(href, { maxBytesHint: 4 * 1024 * 1024 });
    assertNotFlaggedAdult(html);
    const pages = parseImagesHTML(html);
    if (!pages.length) {
      const locked = /login to read|must be logged in|wp-manga-chapter-protected|premium chapter|password protected/i.test(html);
      throw new Error(`${SITE.name} chapter returned no readable pages${locked ? " (chapter is locked)" : ""}.`);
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

  const handlers = {
    searchResults,
    extractDetails,
    extractChapters,
    extractImages,
    discoveryHome,
    discoveryFeed,
  };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
