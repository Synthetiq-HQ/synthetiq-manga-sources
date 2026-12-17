"use strict";

(() => {
  // ===========================================================================
  // SITE CONFIG - the only block that should change when this file is reused as
  // a template for another WordPress "Madara" manga site. Everything below the
  // "GENERIC MADARA LOGIC" banner is site-neutral.
  // ===========================================================================
  const SITE = {
    // Display name used in error messages.
    name: "Aqua Manga",
    // Canonical origin (no trailing slash). Every id the module emits starts
    // with this, and manifest.json baseURL / allowedHosts must match it.
    baseURL: "https://aquamanga.io",
    // Hosts (besides baseURL's) that serve page images. Informational only:
    // the manifest's allowedHosts is what the app enforces. Images for this
    // site are served from the base host itself (/wp-content/uploads/WP-manga).
    imageHosts: ["aquamanga.io"],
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
    // Items per page of the site's archive listing (/manga/page/N/).
    listingPageSize: 24,
    // Items per page of the search results; hasMore comes from the site's
    // "N results for" total, this is only the divisor.
    searchPageSize: 20,
    // "inline": chapter list is embedded in the title page (ajax fallback used
    // when the inline list is empty or smaller than the advertised total).
    // "ajax": always POST <title>/ajax/chapters/.
    chapterListMode: "inline",
    // Floor between two requests from this module, in milliseconds.
    minRequestSpacing: 400,
    // CONTENT GATE. Genre tags (slug form; compared after normalising case and
    // punctuation) that mark a title as adult / sexualised. Titles carrying any
    // of them are removed from search and discovery and refused by
    // details / chapters / images. The site has no server-side "exclude genre"
    // parameter, so listings are filtered against the set of titles returned by
    // the site's own OR-combined genre filter for these tags.
    blockedGenres: [
      "adult", "mature", "erotica", "pornographic", "r-18", "sexual-violence",
      "ecchi", "suggestive", "yaoi", "boys-love", "doujinshi",
    ],
    // Extra tag words refused if the site ever introduces them (never listed
    // by the site's genre filter today).
    extraBlockedGenres: ["smut", "hentai", "nsfw", "18", "r18", "porn", "lemon", "sexual content"],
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
    if (match) {
      // Aqua Manga's ajax list and homepage link chapters as
      // /manga/<slug>/<slug-or-alias>/chapter-N/, the title page as
      // /manga/<slug>/chapter-N/. Both resolve; the short form is canonical so
      // ids from either source are identical.
      const parts = match[2].split("/");
      return `${BASE_URL}/${SERIES_PATH}/${match[1]}/${parts[parts.length - 1]}/`;
    }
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

  function assertAllowedGenres(genres) {
    const hit = blockedGenre(genres);
    if (hit) {
      throw new Error(`${SITE.name} title is tagged "${hit}" and is not available in this module (adult/mature content is excluded).`);
    }
  }

  function seriesSlug(id) {
    return normalizedSeriesURL(id).slice(`${BASE_URL}/${SERIES_PATH}/`.length).replace(/\/$/, "").toLowerCase();
  }

  function pagedPath(base, page) {
    return page > 1 ? `${base}page/${page}/` : base;
  }

  const BLOCKLIST_TTL = 30 * 60 * 1000;
  const BLOCKLIST_MAX_PAGES = 40;
  let blocklist = null;
  let blocklistLoading = null;

  function blocklistURL(page) {
    const genres = SITE.blockedGenres.map((genre) => `genre%5B%5D=${encodeURIComponent(genre)}`).join("&");
    return `${pagedPath(`${BASE_URL}/${SERIES_PATH}/`, page)}?${genres}&op=`;
  }

  // Listing cards carry no genres, so discovery is filtered against the set of
  // slugs the site's own OR-combined genre filter returns for the blocked tags.
  // Fails closed: any incomplete read throws instead of letting titles through.
  async function loadBlocklist() {
    if (blocklist && Date.now() - blocklist.at < BLOCKLIST_TTL) return blocklist.slugs;
    if (!blocklistLoading) {
      blocklistLoading = (async () => {
        const slugs = new Set();
        let expected = null;
        for (let page = 1; page <= BLOCKLIST_MAX_PAGES; page += 1) {
          const html = await fetchDirect(blocklistURL(page), { maxBytesHint: 2 * 1024 * 1024, noCache: true, allow404: page > 1 });
          if (html === null) break;
          if (page === 1) {
            const total = html.match(/([0-9][0-9,]*)\s+series found/i);
            if (!total) throw new Error(`${SITE.name} content filter page was not recognised; refusing to list unfiltered titles.`);
            expected = Number(total[1].replace(/,/g, ""));
            if (expected > BLOCKLIST_MAX_PAGES * SITE.listingPageSize) {
              throw new Error(`${SITE.name} content filter did not narrow the catalogue; refusing to list unfiltered titles.`);
            }
          }
          for (const item of parseListingHTML(html)) slugs.add(seriesSlug(item.id));
          if (!hasNextPage(html)) break;
        }
        if (expected === null || slugs.size < expected) {
          throw new Error(`${SITE.name} content filter list was incomplete (${slugs.size}/${expected}); refusing to list unfiltered titles.`);
        }
        blocklist = { at: Date.now(), slugs };
        return slugs;
      })().finally(() => { blocklistLoading = null; });
    }
    return blocklistLoading;
  }

  // --- listings and search ---------------------------------------------------

  function hasNextPage(html) {
    return /class=["'][^"']*\bnext\b[^"']*\bpage-numbers\b/i.test(String(html));
  }

  // Search results (Madara "c-tabs-item" rows) include each title's genres.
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

  // Archive listing cards (Aqua Manga theme: <article class="aqua-manga-card">).
  function parseListingHTML(html) {
    const items = [];
    const seen = new Set();
    const blocks = String(html).split(/<article\b[^>]*class=(?:"[^"]*\baqua-manga-card\b[^"]*"|'[^']*\baqua-manga-card\b[^']*')[^>]*>/i).slice(1);
    for (const block of blocks) {
      const link = block.match(/<h3\b[^>]*class=["'][^"']*\baqua-manga-card__title\b[^"']*["'][^>]*>\s*<a\b[^>]*href=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      let id;
      try { id = normalizedSeriesURL(absoluteURL(decodeEntities(link[2]))); } catch (_) { continue; }
      const title = stripHTML(link[3]);
      if (!title || seen.has(id)) continue;
      const img = block.match(/<img\b[^>]*class=["'][^"']*\baqua-manga-card__cover\b[^>]*>/i) || block.match(/<img\b[^>]*>/i);
      seen.add(id);
      items.push({ id, href: id, title, image: img ? imageFromTag(img[0]) : "" });
    }
    return items;
  }

  function feedName(query) {
    const match = String(query || "").match(/^__feed:(\w+)$/);
    return match && SITE.feeds[match[1]] ? match[1] : null;
  }

  function listingURL(feed, page) {
    const base = `${BASE_URL}/${SERIES_PATH}/`;
    const path = page > 1 ? `${base}page/${page}/` : base;
    return `${path}?${SITE.feeds[feed].query}`;
  }

  function searchURL(query, page) {
    const text = encodeURIComponent(String(query || "").trim().slice(0, 200)).replace(/%20/g, "+");
    const path = page > 1 ? `${BASE_URL}/page/${page}/` : `${BASE_URL}/`;
    return `${path}?s=${text}&post_type=wp-manga`;
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const feed = feedName(query);
    if (!feed && !String(query || "").trim()) return { items: [], hasMore: false };
    const html = await fetchDirect(feed ? listingURL(feed, currentPage) : searchURL(query, currentPage), {
      maxBytesHint: 2 * 1024 * 1024,
      allow404: currentPage > 1, // WordPress answers 404 past the last page.
    });
    if (html === null) return { items: [], hasMore: false };
    const raw = feed ? parseListingHTML(html) : parseSearchHTML(html);
    if (!raw.length) {
      const recognised = !feed && /No matches found|Nothing found/i.test(html);
      if (!recognised && currentPage <= 1) {
        throw new Error(`${SITE.name} ${feed ? "listing" : "search"} page was not recognised (no results markup).`);
      }
    }
    let items;
    if (feed) {
      const blocked = await loadBlocklist();
      items = raw.filter((item) => !blocked.has(seriesSlug(item.id)));
    } else {
      // Search rows carry their own genres; a row without any genre list is
      // refused because it cannot be verified.
      items = raw.filter((item) => item.genres && !blockedGenre(item.genres));
    }
    items = items.map(({ genres, ...item }) => item);
    let hasMore;
    if (feed) {
      hasMore = hasNextPage(html);
    } else {
      const total = html.match(/([0-9][0-9,]*)\s+results?\s+for/i);
      hasMore = total
        ? currentPage * SITE.searchPageSize < Number(total[1].replace(/,/g, ""))
        : raw.length >= SITE.searchPageSize;
    }
    return { items, hasMore };
  }

  // --- details -----------------------------------------------------------------

  function genresFromTitlePage(body) {
    return Array.from(
      (body.match(/<div\b[^>]*class=["'][^"']*\baqua-series-genres\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i) || [, ""])[1]
        .matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi),
    ).map((m) => stripHTML(m[1])).filter(Boolean);
  }

  function parseDetailsHTML(html, id) {
    const body = String(html).slice(Math.max(0, String(html).search(/<body\b/i)));
    const heading = body.match(/<h1\b[^>]*class=["'][^"']*\baqua-sp-title\b[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i)
      || body.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    const title =
      stripHTML(String((heading || [])[1] || "").replace(/<span\b[^>]*>[\s\S]*?<\/span>/gi, " "))
      || stripHTML(((html.match(/og:title"\s+content="([^"]+)"/i) || [])[1] || "").replace(/\s*[-|–]\s*[^-|–]*$/, ""));
    if (!title) throw new Error(`${SITE.name} details did not contain a title.`);

    const genres = genresFromTitlePage(body);
    assertAllowedGenres(genres);

    const cover = body.match(/<div\b[^>]*class=["'][^"']*\baqua-sp-cover\b[^"']*["'][^>]*>[\s\S]*?(<img\b[^>]*>)/i);
    const image =
      (cover ? imageFromTag(cover[1]) : "")
      || absoluteURL(decodeEntities((html.match(/og:image"\s+content="([^"]+)"/i) || [])[1] || ""));

    // Facts list: authors are the rel="tag" links to /manga-author/.
    const facts = (body.match(/<dl\b[^>]*class=["'][^"']*\baqua-sp-facts\b[^"']*["'][^>]*>([\s\S]*?)<\/dl>/i) || [, ""])[1];
    const authors = Array.from(facts.matchAll(/<a\b[^>]*href=["'][^"']*\/manga-author\/[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi))
      .map((m) => stripHTML(m[1])).filter(Boolean);
    const uniqueAuthors = Array.from(new Set(authors));

    const status = stripHTML((facts.match(/<span\b[^>]*class=["'][^"']*\baqua-sp-status\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i) || [])[1] || "") || "Unknown";

    const synopsis = body.match(/<div\b[^>]*\bid=["']aqua-synopsis["'][^>]*>([\s\S]*?)<\/div>/i);
    const description = synopsis
      ? stripHTML(synopsis[1].replace(/<h2\b[\s\S]*?<\/h2>/gi, ""))
      : decodeEntities((html.match(/og:description"\s+content="([^"]*)"/i) || [])[1] || "").trim();

    return {
      id,
      href: id,
      url: id,
      title,
      description,
      image,
      authors: uniqueAuthors,
      author: uniqueAuthors.join(", "),
      genres,
      status,
    };
  }

  // --- chapters ------------------------------------------------------------------

  // Only the title's own chapter list: the page also carries "related" and
  // "popular" widgets whose links point at other titles, so ownership is
  // enforced by the series URL prefix, not by position alone.
  // Two markups are understood: the title page's own list
  // (<a class="aqua-ch-item" data-num=..>, relative dates only) and Madara's
  // ajax list (<li class="wp-manga-chapter">).
  function parseChaptersHTML(html, seriesURL) {
    const chapters = [];
    const seen = new Set();
    const seriesPrefix = `${normalizedSeriesURL(seriesURL).toLowerCase()}`;
    const add = (hrefValue, titleHTML, dateHTML) => {
      let id;
      try { id = normalizedChapterURL(absoluteURL(decodeEntities(hrefValue).trim())); } catch (_) { return; }
      if (!id.toLowerCase().startsWith(seriesPrefix) || seen.has(id)) return;
      const title = stripHTML(titleHTML);
      if (!title) return;
      seen.add(id);
      chapters.push({
        id,
        href: id,
        url: id,
        title,
        number: chapterNumber(title, id),
        releaseDate: dateHTML ? parseDate(dateHTML) : null,
        language: SITE.language,
      });
    };
    const inline = /(<a\b[^>]*class=["'][^"']*\baqua-ch-item["' ][^>]*>)([\s\S]*?)<\/a>/gi;
    let anchor;
    while ((anchor = inline.exec(String(html))) !== null) {
      const name = anchor[2].match(/<span\b[^>]*class=["'][^"']*\baqua-ch-item__name\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
      add(attribute(anchor[1], "href"), name ? name[1] : anchor[2], "");
    }
    if (chapters.length) return chapters;
    const rowPattern = /<li\b[^>]*class=["'][^"']*\bwp-manga-chapter\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi;
    let row;
    while ((row = rowPattern.exec(String(html))) !== null) {
      const link = row[1].match(/<a\b[^>]*href=(["'])([\s\S]*?)\1[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      const date = row[1].match(/<span\b[^>]*class=["'][^"']*\bchapter-release-date\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
      add(link[2], link[3], date ? date[1] : "");
    }
    return chapters;
  }

  // The chapter count the title page advertises (used to prove completeness).
  function advertisedChapterCount(html) {
    const match = String(html).match(/\bdata-total=["'](\d+)["']/i) || String(html).match(/class=["']aqua-ch-count["'][^>]*>\s*(\d+)/i);
    return match ? Number(match[1]) : null;
  }

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    return parseDetailsHTML(await fetchDirect(href, { maxBytesHint: 3 * 1024 * 1024 }), href);
  }

  async function extractChapters(id) {
    const href = normalizedSeriesURL(id);
    // The title page is always read: it carries the genre tags the content
    // gate needs, and (mode "inline") the chapter list itself.
    const page = await fetchDirect(href, { maxBytesHint: 8 * 1024 * 1024 });
    assertAllowedGenres(genresFromTitlePage(page));
    let chapters = SITE.chapterListMode === "ajax" ? [] : parseChaptersHTML(page, href);
    const advertised = advertisedChapterCount(page);
    if (!chapters.length || (advertised !== null && chapters.length < advertised)) {
      // Madara's own endpoint for the same list.
      const html = await fetchDirect(`${href}ajax/chapters/`, {
        method: "POST",
        headers: { "X-Requested-With": "XMLHttpRequest", Accept: "*/*", Referer: href },
        maxBytesHint: 8 * 1024 * 1024,
      });
      const viaAjax = parseChaptersHTML(html, href);
      if (viaAjax.length > chapters.length) chapters = viaAjax;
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
    const html = await fetchDirect(href, { maxBytesHint: 4 * 1024 * 1024 });
    // The chapter page's JSON-LD names the series genres; refuse blocked ones.
    const ld = html.match(/"genre"\s*:\s*\[([^\]]*)\]/);
    if (ld) assertAllowedGenres(Array.from(ld[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)).map((m) => m[1]));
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
