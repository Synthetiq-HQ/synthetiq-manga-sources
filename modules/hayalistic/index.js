"use strict";

(() => {
  // ===========================================================================
  // SITE CONFIG - the only block that should change when this file is reused as
  // a template for another WordPress "Madara" manga site. Everything below the
  // "GENERIC MADARA LOGIC" banner is site-neutral.
  // ===========================================================================
  const SITE = {
    name: "Hayalistic",
    baseURL: "https://hayalistic.site",
    // Page images are served from cdn.hayalistic.site (plain, unscrambled
    // WebP); covers come from the base host. manifest allowedHosts covers both.
    imageHosts: ["cdn.hayalistic.site"],
    language: "tr",
    seriesPath: "manga",
    // Discovery feeds are an EMPTY Madara search ordered by "m_orderby": the
    // /manga/ archive shows only part of the catalogue and its cards carry no
    // genres, while search cards list every title with its genres.
    feeds: {
      // The site's "views" order is unstable between page requests (pages
      // repeat titles), so the main feed uses the stable alphabetical order.
      popular: { title: "Tüm Seriler (A-Z)", query: "m_orderby=alphabet" },
      latest: { title: "Son Güncellenenler", query: "m_orderby=latest" },
    },
    // CONTENT GATE. A title is only exposed when its genre list is present and
    // holds none of these genre keys and no adult age marker. The site has a
    // "Yetişkin" genre (empty when audited) and "Yaoi"/"Yuri" genres. Missing
    // genre list = refused.
    blockedGenres: [
      "yetiskin", "yeti-kin", "adult", "mature", "olgun", "erotik", "erotica", "smut", "ecchi", "hentai",
      "pornographic", "sexual-violence", "lolicon", "shotacon", "doujinshi", "yaoi", "yuri", "16", "18",
    ],
    // Reviewed snapshot (22 Dec 2026): titles whose description or alternative
    // names carry an adult marker (R-19, +18, "R dereceli", ...). Listing cards
    // cannot show descriptions, so these slugs are hidden from every listing and
    // refused by direct id; details/chapters/images also re-screen live.
    hiddenSlugs: [
      "canavar-veliahtin-karisi-oldum",
      "erkek-basrolle-hapishanede-tanistim",
      "kan-lekesi",
      "kardes-koruma-operasyonu",
      "kontun-gayrimesru-cocugu-evlenirse",
      "kontun-gayrimesru-oglu-bir-zamanlar-imparatordu",
      "mese-agacinin-altinda",
      "roxana-ana-karakterin-agabeyini-korumanin-yolu",
    ],
    pageSize: 16,
    chapterListMode: "inline",
    minRequestSpacing: 400,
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
    if (method === "GET") {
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
        if (method === "GET") {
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
    const fromTitle = String(title || "").match(/(?:bölüm|bolum|chapter|chap\.?|ch\.?|episode|ep\.?)[\s#:-]*([0-9]+(?:[.,][0-9]+)?)/i);
    if (fromTitle) return Number(fromTitle[1].replace(",", "."));
    // Madara slugs write 4.5 as "chapter-4-5".
    const fromHref = String(href || "").match(/\/(?:bolum|chapter|ch|episode)-([0-9]+)(?:-([0-9]+))?(?:-[a-z][a-z0-9-]*)?\/?(?:[?#]|$)/i);
    if (fromHref) return Number(fromHref[2] ? `${fromHref[1]}.${fromHref[2]}` : fromHref[1]);
    return null;
  }

  const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const TR_MONTHS = ["ocak", "şubat", "mart", "nisan", "mayıs", "haziran", "temmuz", "ağustos", "eylül", "ekim", "kasım", "aralık"];

  // Returns YYYY-MM-DD, or null for relative ("3 days ago") or unknown formats.
  function parseDate(text) {
    const value = stripHTML(text);
    const pad = (n) => String(n).padStart(2, "0");
    let match = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) return `${match[1]}-${match[2]}-${match[3]}`;
    match = value.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/);
    if (match) return `${match[3]}-${pad(match[2])}-${pad(match[1])}`;
    match = value.match(/^(\d{1,2}) ([A-Za-zÇĞİÖŞÜçğıöşü]{3,9}) (\d{4})$/);
    if (match) {
      const month = TR_MONTHS.indexOf(match[2].toLocaleLowerCase("tr"));
      if (month >= 0) return `${match[3]}-${pad(month + 1)}-${pad(match[1])}`;
    }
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

  // --- listings and search ---------------------------------------------------

  const BLOCKED_GENRES = new Set(SITE.blockedGenres);

  function genreKey(value) {
    return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  }

  // Slugs (from /manga-genre/<slug>/ links, else the link text) of every genre anchor.
  function genreKeys(block) {
    return Array.from(String(block || "").matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)).map((m) => {
      const slug = attribute(m[0], "href").match(/\/manga-genre\/([^/?#]+)/i);
      return genreKey(slug ? decodeURIComponent(slug[1]) : stripHTML(m[2]));
    }).filter(Boolean);
  }

  // Age markers ("+16", "18+") in a title or alternative names mean adult.
  const AGE_MARKER = /(?:^|[^0-9])(?:\+\s?1[68]|1[68]\s?\+)/;

  function hasAgeMarker(...values) {
    return values.some((value) => AGE_MARKER.test(String(value || "")));
  }

  // Description / alternative-name screen (Turkish and English adult markers).
  const ADULT_TEXT = /\bR[-\s]?(?:1[5-9]|20)\b|(?:^|[^0-9])(?:\+\s?(?:1[6-9]|20)|(?:1[6-9]|20)\s?\+)|r\s+dereceli|yeti[sş]kin|cinsel|erotik|erotic|olgun\s+i[cç]erik|\bsmut\b|\bnsfw\b|\bhentai\b|\becchi\b|\bmature\b|\badult\b/i;
  const HIDDEN_SLUGS = new Set(SITE.hiddenSlugs);

  function slugOf(id) {
    const match = String(id || "").match(new RegExp(`\\/${SERIES_PATH}\\/(${SLUG})(?:\\/|$)`, "i"));
    return match ? decodeURIComponent(match[1]).toLowerCase() : "";
  }

  function hasAdultText(...values) {
    return values.some((value) => ADULT_TEXT.test(stripHTML(value)));
  }

  // Fail closed: no genre list at all is refused as well as a blocked genre.
  function genreVerdict(keys) {
    if (!keys.length) return "has no genre information";
    const hit = keys.find((key) => BLOCKED_GENRES.has(key));
    return hit ? `is tagged "${hit}"` : "";
  }

  // Search cards (and therefore the empty-search discovery feeds) carry the
  // title's genres in a "mg_genres" row. Returns every card (with its content
  // verdict) so callers can tell "no results" from "all filtered".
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
      const genreRow = block.match(/<div\b[^>]*class=["'][^"']*\bmg_genres\b[^"']*["'][^>]*>[\s\S]*?<div\b[^>]*class=["'][^"']*\bsummary-content\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
      seen.add(id);
      seen.add(href);
      items.push({ id, href: id, title, image: img ? imageFromTag(img[0]) : "", blocked: (HIDDEN_SLUGS.has(slugOf(id)) ? "is hidden" : "") || genreVerdict(genreKeys(genreRow ? genreRow[1] : "")) || (hasAgeMarker(title, block.match(/\bmg_alternative\b[\s\S]*?<div\b[^>]*summary-content[^>]*>([\s\S]*?)<\/div>/i)?.[1]) ? "carries an age marker" : "") });
    }
    return items;
  }

  function publicItems(cards) {
    return cards.filter((card) => !card.blocked).map(({ id, href, title, image }) => ({ id, href, title, image }));
  }

  function feedName(query) {
    const match = String(query || "").match(/^__feed:(\w+)$/);
    return match && SITE.feeds[match[1]] ? match[1] : null;
  }

  function searchURL(query, page, feed) {
    const text = encodeURIComponent(String(query || "").trim().slice(0, 200)).replace(/%20/g, "+");
    const path = page > 1 ? `${BASE_URL}/page/${page}/` : `${BASE_URL}/`;
    return `${path}?s=${text}&post_type=wp-manga${feed ? `&${SITE.feeds[feed].query}` : ""}`;
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const feed = feedName(query);
    if (!feed && !String(query || "").trim()) return { items: [], hasMore: false };
    const html = await fetchDirect(feed ? searchURL("", currentPage, feed) : searchURL(query, currentPage), {
      maxBytesHint: 2 * 1024 * 1024,
      allow404: currentPage > 1, // WordPress answers 404 past the last page.
    });
    if (html === null) return { items: [], hasMore: false };
    const cards = parseSearchHTML(html);
    if (!cards.length) {
      const recognised = !feed && /bulunamad[ıi]|No matches found|Nothing found/i.test(html);
      if (!recognised && currentPage <= 1) {
        throw new Error(`${SITE.name} ${feed ? "listing" : "search"} page was not recognised (no results markup).`);
      }
    }
    const items = publicItems(cards);
    // hasMore is judged on the unfiltered page size.
    let hasMore = cards.length >= SITE.pageSize;
    if (hasMore && !feed) {
      // Search results have no page count (only an ajax "load more" button),
      // and a result set can be exactly one page long. Peek at the next page;
      // the fetch cache makes the follow-up request free.
      const next = await fetchDirect(searchURL(query, currentPage + 1), { maxBytesHint: 2 * 1024 * 1024, allow404: true });
      hasMore = next !== null && parseSearchHTML(next).some((item) => !cards.some((own) => own.id === item.id));
    }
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

    const cover = body.match(/<div\b[^>]*class=["'][^"']*\bsummary_image\b[^"']*["'][^>]*>[\s\S]*?(<img\b[^>]*>)/i);
    const image =
      (cover ? imageFromTag(cover[1]) : "")
      || absoluteURL(decodeEntities((html.match(/og:image"\s+content="([^"]+)"/i) || [])[1] || ""));

    const authorBlock = (body.match(/<div\b[^>]*class=["']author-content["'][^>]*>([\s\S]*?)<\/div>/i) || [])[1] || "";
    const authors = Array.from(authorBlock.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)).map((m) => stripHTML(m[1])).filter(Boolean);
    const genreBlock = (body.match(/<div\b[^>]*class=["']genres-content["'][^>]*>([\s\S]*?)<\/div>/i) || [])[1] || "";
    const genres = Array.from(genreBlock.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)).map((m) => stripHTML(m[1])).filter(Boolean);

    const status = stripHTML(summaryValue(body, "Durum|Status")) || "Unknown";

    const summary = body.match(/<div\b[^>]*class=["'][^"']*\bsummary__content\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    const description = summary
      ? stripHTML(summary[1])
      : decodeEntities((html.match(/og:description"\s+content="([^"]*)"/i) || [])[1] || "").trim();

    const altBlock = summaryValue(body, "Alternatif İsimler|Alternative");
    const ogDescription = decodeEntities((html.match(/og:description"\s+content="([^"]*)"/i) || [])[1] || "");
    const refusal = (HIDDEN_SLUGS.has(slugOf(id)) ? "is hidden" : "")
      || genreVerdict(genreKeys(genreBlock))
      || (hasAgeMarker(title, altBlock) ? "carries an age marker" : "")
      || (hasAdultText(description, ogDescription, altBlock) ? "has an adult description" : "");
    if (refusal) throw new Error(`${SITE.name} title ${refusal}; it is not available in this source.`);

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
  // Only class names / data attributes are inspected (never link text or URLs).
  const LOCKED_CLASS = /(?:^|[\s_-])(?:premium|locked|lock|coin|coins|vip|paid|erken)(?:$|[\s_-])|ion-ios-lock|fa-lock|icon-lock|data-coin/i;

  function isLockedRow(rowHTML) {
    return Array.from(String(rowHTML).matchAll(/\b(?:class|data-[a-z-]+)=(["'])([\s\S]*?)\1/gi)).some((m) => LOCKED_CLASS.test(m[2]));
  }

  function parseChaptersHTML(html, seriesURL) {
    const chapters = [];
    const seen = new Set();
    const seriesPrefix = `${normalizedSeriesURL(seriesURL).toLowerCase()}`;
    const rowPattern = /<li\b[^>]*class=["'][^"']*\bwp-manga-chapter\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi;
    let row;
    while ((row = rowPattern.exec(String(html))) !== null) {
      // Paid / locked / early-access rows are never listed as readable.
      if (isLockedRow(row[0])) continue;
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

  function refuseHidden(href) {
    if (HIDDEN_SLUGS.has(slugOf(href))) throw new Error(`${SITE.name} title is hidden; it is not available in this source.`);
  }

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    refuseHidden(href);
    return parseDetailsHTML(await fetchDirect(href, { maxBytesHint: 3 * 1024 * 1024 }), href);
  }

  // Content gate + chapter list for one title. The title page is checked first
  // (cached, normally just fetched by extractDetails); the list is the
  // title's own inline list, with Madara's ajax endpoint only as a fallback.
  async function loadChapters(href) {
    refuseHidden(href);
    const page = await fetchDirect(href, { maxBytesHint: 8 * 1024 * 1024 });
    parseDetailsHTML(page, href);
    let chapters = SITE.chapterListMode === "inline" ? parseChaptersHTML(page, href) : [];
    if (!chapters.length) {
      const html = await fetchDirect(`${href}ajax/chapters/`, {
        method: "POST",
        headers: { "X-Requested-With": "XMLHttpRequest", Accept: "*/*", Referer: href },
        maxBytesHint: 8 * 1024 * 1024,
      });
      chapters = parseChaptersHTML(html, href);
    }
    return chapters;
  }

  async function extractChapters(id) {
    const chapters = await loadChapters(normalizedSeriesURL(id));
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
      let host = "";
      try { host = new URL(url).hostname.toLowerCase(); } catch (_) { continue; }
      if (host !== new URL(BASE_URL).hostname && !SITE.imageHosts.includes(host)) continue;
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
    // Ownership: the chapter must be listed (and readable) in a title that
    // passed the content gate, else a crafted reference is refused.
    const seriesHref = href.replace(new RegExp(`^(${ESCAPED_BASE}\\/${SERIES_PATH}\\/${SLUG}\\/).*$`, "i"), "$1");
    const owned = await loadChapters(normalizedSeriesURL(seriesHref));
    if (!owned.some((chapter) => chapter.id.toLowerCase() === href.toLowerCase())) {
      throw new Error(`${SITE.name} chapter is not part of an available title.`);
    }
    const html = await fetchDirect(href, { maxBytesHint: 4 * 1024 * 1024 });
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
