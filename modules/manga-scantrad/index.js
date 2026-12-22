"use strict";

(() => {
  // Manga Scantrad (manga-scantrad.com): French WordPress "Madara" site.
  //
  //   search / feeds  GET /?s=<q>&post_type=wp-manga[&m_orderby=latest|views]   (+ /page/N/)
  //   title           GET /manga/<slug>/            (genres, details)
  //   chapter list    POST /manga/<slug>/ajax/chapters/   (full list)
  //   chapter         GET /manga/<slug>/<chapter>/  (<img data-mst-reader-src=...>)
  //
  // CONTENT GATE. Every search / listing card carries the title's genre list;
  // a card without a parsed genre list, or with any blocked genre, is hidden.
  // Details, chapters and images re-read the title page and refuse blocked or
  // genre-less titles (fail closed). The module never serves paid/locked rows.
  const SITE = {
    name: "Manga Scantrad",
    baseURL: "https://manga-scantrad.com",
    imageHosts: ["manga-scantrad.com", "stockage.manga-scantrad.com"],
    language: "fr",
    seriesPath: "manga",
    feeds: {
      popular: { title: "Populaires", query: "m_orderby=views" },
      latest: { title: "Dernières sorties", query: "m_orderby=latest" },
    },
    // Cards per site page (search and listing share one template).
    pageSize: 10,
    minRequestSpacing: 1000,
    blockedGenres: [
      "adult", "adulte", "mature", "erotica", "erotique", "erotisme", "pornographic", "pornographique", "porn",
      "hentai", "smut", "ecchi", "suggestive", "nsfw", "18", "r18", "r 18", "lemon", "lime",
      "yaoi", "yuri", "shonen ai", "shounen ai", "shojo ai", "shoujo ai", "boys love", "girls love", "bl", "gl",
      "harem", "reverse harem", "gender bender", "doujinshi", "doujin", "lolicon", "shotacon",
      "sexual violence", "violence sexuelle", "sexe", "sexy", "tentacules",
    ],
    extraBlockedGenres: [],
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
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', hellip: "…", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", eacute: "é", egrave: "è", ecirc: "ê", agrave: "à", acirc: "â", ccedil: "ç", ocirc: "ô", ucirc: "û", icirc: "î", euml: "ë", iuml: "ï", ugrave: "ù", Eacute: "É", Agrave: "À", Ccedil: "Ç", oelig: "œ", deg: "°" };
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
      // Canonical form is /manga/<slug>/<chapter>/ (a volume segment, if the
      // site ever adds one, is dropped so ids from every source are identical).
      const parts = match[2].split("/");
      return `${BASE_URL}/${SERIES_PATH}/${match[1]}/${parts[parts.length - 1]}/`;
    }
    throw new Error(`Invalid ${SITE.name} chapter identifier.`);
  }

  function chapterNumber(title, href) {
    const fromTitle = String(title || "").match(/(?:chapitre|chapter|chap\.?|ch\.?|episode|ep\.?)[\s#:-]*([0-9]+(?:\.[0-9]+)?)/i);
    if (fromTitle) return Number(fromTitle[1]);
    // Madara slugs write 4.5 as "chapter-4-5".
    const fromHref = String(href || "").match(/\/(?:chapitre|chapter|ch|episode)-([0-9]+)(?:-([0-9]+))?(?:-[a-z][a-z0-9-]*)?\/?(?:[?#]|$)/i);
    if (fromHref) return Number(fromHref[2] ? `${fromHref[1]}.${fromHref[2]}` : fromHref[1]);
    return null;
  }

  const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const MOIS = { janvier: 0, fevrier: 1, février: 1, mars: 2, avril: 3, mai: 4, juin: 5, juillet: 6, aout: 7, août: 7, septembre: 8, octobre: 9, novembre: 10, decembre: 11, décembre: 11 };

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
    match = value.match(/^(\d{1,2}) ([A-Za-zéèûôî]+) (\d{4})$/);
    if (match && MOIS[match[2].toLowerCase()] !== undefined) {
      return `${match[3]}-${pad(MOIS[match[2].toLowerCase()] + 1)}-${pad(match[1])}`;
    }
    return null;
  }

  function imageFromTag(tag) {
    for (const name of ["data-mst-reader-src", "data-src", "data-lazy-src", "data-cfsrc", "src"]) {
      const value = attribute(tag, name).replace(/\s+/g, "");
      if (value && !value.startsWith("data:")) return absoluteURL(value);
    }
    return "";
  }

  // --- content gate -----------------------------------------------------------

  function normalizeGenre(value) {
    return stripHTML(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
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

  // Reviewed snapshot: titles hidden although their genre tags look clean.
  const HIDDEN_SLUGS = new Set(["the-girls-of-the-wild-s"]);

  function seriesSlug(id) {
    return normalizedSeriesURL(id).slice(`${BASE_URL}/${SERIES_PATH}/`.length).replace(/\/$/, "").toLowerCase();
  }

  function pagedPath(base, page) {
    return page > 1 ? `${base}page/${page}/` : base;
  }


  // --- listings and search ---------------------------------------------------

  // The site's pager shows an "Older Posts" link while more pages exist.
  function hasNextPage(html) {
    return /class=["'][^"']*\bnav-previous\b[^"']*["'][^>]*>\s*<a\b/i.test(String(html));
  }

  function genreLinks(fragment) {
    return Array.from(String(fragment).matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)).map((m) => stripHTML(m[1])).filter(Boolean);
  }

  // Search and listing rows (Madara "c-tabs-item__content") include each
  // title's genres. genres === null means the row had no genre list.
  function parseSearchHTML(html) {
    const items = [];
    const seen = new Set();
    const blocks = String(html).split(/<div\b[^>]*class=(?:"[^"]*\bc-tabs-item__content\b[^"]*"|'[^']*\bc-tabs-item__content\b[^']*')[^>]*>/i).slice(1);
    for (const block of blocks) {
      const link = block.match(/<div\b[^>]*class=["'][^"']*\bpost-title\b[^"']*["'][^>]*>[\s\S]*?<a\b[^>]*href=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      const href = absoluteURL(decodeEntities(link[2]));
      if (!href) continue;
      let id;
      try { id = normalizedSeriesURL(href); } catch (_) { continue; }
      const title = stripHTML(link[3]);
      if (!title || seen.has(id)) continue;
      const img = block.match(/<img\b[^>]*>/i);
      const genreItem = block.match(/<div\b[^>]*class=["'][^"']*\bmg_genres\b[^"']*["'][^>]*>[\s\S]*?<div\b[^>]*class=["'][^"']*\bsummary-content\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
      const genres = genreItem ? genreLinks(genreItem[1]) : [];
      seen.add(id);
      items.push({ id, href: id, title, image: img ? imageFromTag(img[0]) : "", genres: genres.length ? genres : null });
    }
    return items;
  }

  const ADULT_QUERY = /(?:^|[^a-z0-9])(?:sex(?:e|y|ual|uel|uelle)?|porn(?:o|ographi(?:c|que))?|hentai|ecchi|smut|erotic(?:a|ism)?|erotique|erotisme|adult(?:e)?s?|mature|nsfw|r[- ]?18|18\+|lemon|yaoi|yuri|harem|doujin(?:shi)?|lolicon|shotacon|nude?|nue?s?|xxx|bl|gl)(?:[^a-z0-9]|$)/i;

  function feedName(query) {
    const match = String(query || "").match(/^__feed:(\w+)$/);
    return match && SITE.feeds[match[1]] ? match[1] : null;
  }

  function listingURL(feed, page) {
    const path = page > 1 ? `${BASE_URL}/page/${page}/` : `${BASE_URL}/`;
    return `${path}?s=&post_type=wp-manga&${SITE.feeds[feed].query}`;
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
    // Adult-themed search words return nothing (and send no request).
    if (!feed && ADULT_QUERY.test(String(query).normalize("NFD").replace(/[\u0300-\u036f]/g, ""))) return { items: [], hasMore: false };
    const html = await fetchDirect(feed ? listingURL(feed, currentPage) : searchURL(query, currentPage), {
      maxBytesHint: 2 * 1024 * 1024,
      allow404: currentPage > 1, // WordPress answers 404 past the last page.
    });
    if (html === null) return { items: [], hasMore: false };
    const raw = parseSearchHTML(html);
    if (!raw.length) {
      const recognised = /No matches found|Nothing found|Aucun résultat/i.test(html);
      if (!recognised && currentPage <= 1) {
        throw new Error(`${SITE.name} ${feed ? "listing" : "search"} page was not recognised (no results markup).`);
      }
    }
    // A row without a genre list cannot be verified and is hidden.
    const items = raw
      .filter((item) => item.genres && !blockedGenre(item.genres) && !HIDDEN_SLUGS.has(seriesSlug(item.id)))
      .map(({ genres, ...item }) => item);
    return { items, hasMore: hasNextPage(html) };
  }

  // --- details -----------------------------------------------------------------

  function contentItems(body) {
    const out = [];
    const pattern = /<div\b[^>]*class=["'][^"']*\bpost-content_item\b[^"']*["'][^>]*>\s*<div\b[^>]*class=["'][^"']*\bsummary-heading\b[^"']*["'][^>]*>([\s\S]*?)<\/div>\s*<div\b[^>]*class=["'][^"']*\bsummary-content\b[^"']*["'][^>]*>([\s\S]*?)<\/div>(?:\s*<\/div>)*/gi;
    let match;
    while ((match = pattern.exec(body)) !== null) {
      out.push({ heading: stripHTML(match[1]).toLowerCase(), html: match[2] });
    }
    return out;
  }

  function genresFromTitlePage(body) {
    const match = String(body).match(/<div\b[^>]*class=["'][^"']*\bgenres-content\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    return match ? genreLinks(match[1]) : [];
  }

  // The title page must carry a parseable genre list that contains nothing
  // blocked; otherwise the title is refused.
  function assertAllowedTitlePage(html, id) {
    if (HIDDEN_SLUGS.has(seriesSlug(id))) {
      throw new Error(`${SITE.name} title is excluded by the content filter and is not available.`);
    }
    const canonical = String(html).match(/<link\b[^>]*rel=["']canonical["'][^>]*href=["']([^"']+)["']/i);
    if (canonical) {
      let canonicalID = "";
      try { canonicalID = normalizedSeriesURL(decodeEntities(canonical[1])); } catch (_) { /* below */ }
      if (canonicalID.toLowerCase() !== id.toLowerCase()) {
        throw new Error(`${SITE.name} title page does not match the requested series.`);
      }
    }
    const genres = genresFromTitlePage(html);
    if (!genres.length) {
      throw new Error(`${SITE.name} title has no readable genre list and is not available (content filter fails closed).`);
    }
    assertAllowedGenres(genres);
    return genres;
  }

  function parseDetailsHTML(html, id) {
    const genres = assertAllowedTitlePage(html, id);
    const body = String(html).slice(Math.max(0, String(html).search(/<body\b/i)));
    const heading = body.match(/<div\b[^>]*class=["'][^"']*\bpost-title\b[^"']*["'][^>]*>\s*<h1\b[^>]*>([\s\S]*?)<\/h1>/i)
      || body.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    const title = stripHTML(String((heading || [])[1] || "").replace(/<span\b[^>]*>[\s\S]*?<\/span>/gi, " "))
      || stripHTML(((html.match(/og:title"\s+content="([^"]+)"/i) || [])[1] || "").replace(/\s*[-|–]\s*[^-|–]*$/, ""));
    if (!title) throw new Error(`${SITE.name} details did not contain a title.`);

    const cover = body.match(/<div\b[^>]*class=["'][^"']*\bsummary_image\b[^"']*["'][^>]*>[\s\S]*?(<img\b[^>]*>)/i);
    const image =
      (cover ? imageFromTag(cover[1]) : "")
      || absoluteURL(decodeEntities((html.match(/og:image"\s+content="([^"]+)"/i) || [])[1] || ""));

    const items = contentItems(body);
    const find = (pattern) => items.find((item) => pattern.test(item.heading));
    const authorItem = find(/auteur|author/);
    const artistItem = find(/artiste|artist/);
    const authors = Array.from(new Set([...(authorItem ? genreLinks(authorItem.html) : []), ...(artistItem ? genreLinks(artistItem.html) : [])]));
    const statusItem = find(/^(status|statut)/);
    const status = (statusItem ? stripHTML(statusItem.html) : "") || "Unknown";

    const summary = body.match(/<div\b[^>]*class=["'][^"']*\bsummary__content\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)
      || body.match(/<div\b[^>]*class=["'][^"']*\bdescription-summary\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    const description = summary
      ? stripHTML(summary[1])
      : decodeEntities((html.match(/og:description"\s+content="([^"]*)"/i) || [])[1] || "").trim();

    return { id, href: id, url: id, title, description, image, authors, author: authors.join(", "), genres, status };
  }

  // --- chapters ------------------------------------------------------------------

  // Only the title's own chapter list: ownership is enforced by the series URL
  // prefix. Rows flagged premium / locked / coin are never listed.
  function parseChaptersHTML(html, seriesURL) {
    const chapters = [];
    const seen = new Set();
    const seriesPrefix = `${normalizedSeriesURL(seriesURL).toLowerCase()}`;
    const rowPattern = /<li\b([^>]*class=["'][^"']*\bwp-manga-chapter\b[^"']*["'][^>]*)>([\s\S]*?)<\/li>/gi;
    let row;
    while ((row = rowPattern.exec(String(html))) !== null) {
      if (/\b(?:premium|locked|coin|vip|required-login|free-chap-sign)\b/i.test(row[1]) || /\b(?:premium|locked|coin|vip)\b/i.test(row[2].replace(/href=["'][^"']*["']/gi, ""))) continue;
      const link = row[2].match(/<a\b[^>]*href=(["'])([\s\S]*?)\1[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      let id;
      try { id = normalizedChapterURL(absoluteURL(decodeEntities(link[2]).trim())); } catch (_) { continue; }
      if (!id.toLowerCase().startsWith(seriesPrefix) || seen.has(id)) continue;
      const title = stripHTML(link[3]);
      if (!title) continue;
      const date = row[2].match(/<span\b[^>]*class=["'][^"']*\bchapter-release-date\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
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

  async function titlePage(href) {
    const page = await fetchDirect(href, { maxBytesHint: 4 * 1024 * 1024 });
    assertAllowedTitlePage(page, href);
    return page;
  }

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    return parseDetailsHTML(await fetchDirect(href, { maxBytesHint: 4 * 1024 * 1024 }), href);
  }

  async function extractChapters(id) {
    const href = normalizedSeriesURL(id);
    await titlePage(href);
    // The title page only embeds the latest chapters; Madara's own endpoint
    // returns the complete list.
    const html = await fetchDirect(`${href}ajax/chapters/`, {
      method: "POST",
      headers: { "X-Requested-With": "XMLHttpRequest", Accept: "*/*", Referer: href },
      maxBytesHint: 8 * 1024 * 1024,
    });
    const chapters = parseChaptersHTML(html, href);
    if (!chapters.length) throw new Error(`${SITE.name} returned no chapters for this series.`);
    return chapters;
  }

  // --- images --------------------------------------------------------------------

  function allowedImageHost(url) {
    const match = String(url).match(/^https:\/\/([^/:?#]+)(?::\d+)?[/?#]/i);
    return !!match && SITE.imageHosts.includes(match[1].toLowerCase());
  }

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
      if (!url.startsWith("https://") || !allowedImageHost(url) || seen.has(url)) continue;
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
    const seriesURL = href.replace(/[^/]+\/$/, "");
    // Content gate bound to the chapter's own title: its page must pass first.
    await titlePage(seriesURL);
    const html = await fetchDirect(href, { maxBytesHint: 4 * 1024 * 1024 });
    const canonical = html.match(/<link\b[^>]*rel=["']canonical["'][^>]*href=["']([^"']+)["']/i);
    if (canonical && !decodeEntities(canonical[1]).toLowerCase().startsWith(seriesURL.toLowerCase())) {
      throw new Error(`${SITE.name} chapter does not belong to the requested series.`);
    }
    const pages = parseImagesHTML(html);
    if (!pages.length) {
      const locked = /login to read|must be logged in|wp-manga-chapter-protected|premium chapter|password protected|chapitre (?:premium|verrouill)/i.test(html);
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
