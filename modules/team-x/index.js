"use strict";

(() => {
  // Team-X (fareeqx.com): Arabic manhua/manhwa/manga scanlation site, plain
  // server-rendered pages, fetchv2 only, no User-Agent required.
  //
  //   search     GET /search?keyword=<q>[&page=<n>]   (cards: a.tx-card)
  //   all        GET /series[?page=<n>]               (cards: div.bs)
  //   home       GET /                                (popular + latest sections)
  //   title      GET /series/<slug>                   (genres, details, newest 40 chapters)
  //   chapter    GET /series/<slug>/<n>               (page images + <select> of EVERY chapter)
  //
  // CONTENT GATE. The site's own genre taxonomy has no adult/mature tag (the
  // only suggestive ones are Ecchi and Harem), and listing cards carry no
  // genres. The module therefore (1) hides every title listed under the site's
  // Ecchi / Harem filters (reviewed snapshot at the end of this file),
  // (2) screens titles for explicit words, and (3) re-reads the title page for
  // details, chapters and images: a title is only opened when its genres were
  // parsed and none is blocked. Unreadable/untagged titles are refused.
  const SITE = {
    name: "Team-X",
    baseURL: "https://fareeqx.com",
    imageHosts: ["cdn.fareeqx.com", "fareeqx.com"],
    language: "ar",
    minRequestSpacing: 1000,
    feeds: {
      popular: { title: "الأكثر مشاهدة" },
      latest: { title: "آخر الفصول" },
      all: { title: "كل المانجا" },
    },
    blockedGenres: [
      "ايتشي", "حريم", "بالغين", "ناضج", "للكبار", "اباحي", "هنتاي", "سمت",
      "adult", "mature", "smut", "ecchi", "hentai", "erotica", "pornographic", "porn", "nsfw",
      "lolicon", "shotacon", "yaoi", "yuri", "harem", "doujinshi", "sexual violence", "lemon", "r 18", "r18", "18",
    ],
  };

  const BASE_URL = SITE.baseURL.replace(/\/+$/, "");
  const HOST_PATTERN = "(?:www\\.)?fareeqx\\.com";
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

  function looksLikeChallenge(html) {
    const head = String(html || "").slice(0, 6000);
    return /<title>\s*(?:Just a moment|Attention Required|Access denied|Checking your browser)/i.test(head)
      || /cf-browser-verification|id=["']challenge-form["']|\/cdn-cgi\/challenge-platform\/h\/[a-z]\/orchestrate|cf-turnstile|g-recaptcha/i.test(head);
  }

  async function fetchDirect(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${SITE.name} requires the fetchv2 bridge.`);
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
          { followRedirects: true, maxBytesHint: options.maxBytesHint || null, responseClass: "html" },
        );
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
      if (response.bodyDropped) {
        throw new Error(`${SITE.name} response was dropped: ${response.dropReason || "size policy"}.`);
      }
      const body = await responseText(response);
      if (looksLikeChallenge(body)) {
        throw new Error(`${SITE.name} is showing a bot-check page; it cannot be read without a browser.`);
      }
      if (body && body.trim()) {
        if (method === "GET" && !options.noCache) {
          if (getCache.size >= 24) getCache.delete(getCache.keys().next().value);
          getCache.set(cacheKey, { at: Date.now(), body });
        }
        return body;
      }
      lastError = new Error(`${SITE.name} returned an empty response.`);
    }
    throw lastError || new Error(`${SITE.name} request failed.`);
  }

  // Strict RFC 3986 output: the app re-encodes with Swift URL(string:), which
  // rejects literal spaces, [ ], non-ASCII and bare "%". Valid %XX escapes are kept.
  function strictURL(input) {
    const hashAt = input.indexOf("#");
    const noFragment = hashAt >= 0 ? input.slice(0, hashAt) : input;
    return noFragment.replace(/%(?![0-9A-Fa-f]{2})/g, "%25").replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/g, (ch) => encodeURIComponent(ch).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`));
  }

  function absoluteURL(value) {
    const input = decodeEntities(String(value || "")).trim();
    if (!input) return "";
    if (input.startsWith("https://")) return strictURL(input);
    if (input.startsWith("//")) return strictURL(`https:${input}`);
    if (input.startsWith("/")) return strictURL(`${BASE_URL}${input}`);
    return "";
  }

  // --- identifiers -------------------------------------------------------------

  const MAX_LOCK_PAGES = 6;
  const SLUG = "[A-Za-z0-9][A-Za-z0-9._-]*";
  const CHAPTER = "[A-Za-z0-9][A-Za-z0-9._-]*";

  function seriesSlug(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https://${HOST_PATTERN})?\\/?series\\/(${SLUG})\\/?(?:[?#]|$)`, "i"));
    return match ? match[1] : null;
  }

  function normalizedSeriesURL(value) {
    const slug = seriesSlug(value);
    if (!slug) throw new Error(`Invalid ${SITE.name} series identifier.`);
    return `${BASE_URL}/series/${slug}`;
  }

  function normalizedChapterURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https://${HOST_PATTERN})?\\/?series\\/(${SLUG})\\/(${CHAPTER})\\/?(?:[?#]|$)`, "i"));
    if (!match) throw new Error(`Invalid ${SITE.name} chapter identifier.`);
    return `${BASE_URL}/series/${match[1]}/${match[2]}`;
  }

  // --- content gate ---------------------------------------------------------------

  function normalizeGenre(value) {
    return stripHTML(value)
      .toLowerCase()
      .replace(/[أإآٱ]/g, "ا")
      .replace(/ى/g, "ي")
      .replace(/ة/g, "ه")
      .replace(/[\u064B-\u0652\u0640]/g, "")
      .replace(/[^a-z0-9\u0621-\u064A]+/g, " ")
      .trim();
  }

  const BLOCKED_GENRES = new Set(SITE.blockedGenres.map(normalizeGenre).filter(Boolean));
  const BLOCKED_GENRE_FRAGMENT = /smut|ecchi|hentai|yaoi|loli|shota|erotic|porn|adult|mature|nsfw|sexual|nudity|lemon|incest|fetish|r ?18|^18|ايتشي|حريم|بالغ|ناضج|اباح|هنتاي|جنس/;

  function blockedGenre(genres) {
    return (genres || []).find((genre) => {
      const normalized = normalizeGenre(genre);
      return BLOCKED_GENRES.has(normalized) || BLOCKED_GENRE_FRAGMENT.test(normalized);
    }) || null;
  }

  const ADULT_TITLE_WORDS = /(?:^|[^a-z])(?:lolicon|loli|shotacon|shota|hentai|ecchi|porn|porno|pornographic|erotic|erotica|nsfw|futanari|oppai|incest|rape|raped|sex|sexual|sexy|slut|bitch|whore|nude|naked|orgasm|fetish|bdsm|bondage|molest|molester|breast|breasts|boobs|panties|pantsu|harem|milf|lewd|kinky|pervert|perverted|horny|nympho)(?:[^a-z]|$)|اغتصاب|اباح|إباح|هنتاي|عار[يى]/i;

  function assertAllowedTitleText(text) {
    const value = String(text || "").toLowerCase().replace(/[_-]+/g, " ");
    if (ADULT_TITLE_WORDS.test(value)) {
      throw new Error(`${SITE.name} title "${stripHTML(text)}" contains an explicit word and is not available in this module (adult content is excluded).`);
    }
  }

  function genresFromTitlePage(html) {
    const block = String(html).match(/<div class="review-author-info">([\s\S]*?)<\/div>/i);
    if (!block) return null;
    const genres = Array.from(block[1].matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)).map((m) => stripHTML(m[1])).filter(Boolean);
    return genres.length ? genres : null;
  }

  function titleFromTitlePage(html) {
    const heading = String(html).match(/<div class="author-info-title mb-3">\s*<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    return heading ? stripHTML(heading[1]) : "";
  }

  function descriptionFromTitlePage(html) {
    const block = String(html).match(/<div class="review-content">([\s\S]*?)<\/div>/i);
    return block ? stripHTML(block[1]) : "";
  }

  function checkTitlePage(html, slug) {
    if (slug) {
      assertAllowedTitleText(slug);
      if (SNAPSHOT_HIDDEN.has(slug.toLowerCase())) {
        throw new Error(`${SITE.name} title is tagged "Ecchi/Harem" and is not available in this module (adult/mature content is excluded).`);
      }
    }
    assertAllowedTitleText(titleFromTitlePage(html));
    const genres = genresFromTitlePage(html);
    if (!genres) {
      throw new Error(`${SITE.name} title has no readable category list, so it cannot be checked and is not available (adult content is excluded).`);
    }
    assertAllowedTitleText(descriptionFromTitlePage(html));
    const hit = blockedGenre(genres);
    if (hit) {
      throw new Error(`${SITE.name} title is tagged "${hit}" and is not available in this module (adult/mature content is excluded).`);
    }
    return genres;
  }

  async function titlePage(slug) {
    return fetchDirect(`${BASE_URL}/series/${slug}`, { maxBytesHint: 6 * 1024 * 1024 });
  }

  // --- listings and search ---------------------------------------------------------

  function makeItem(href, title, image) {
    let id;
    try { id = normalizedSeriesURL(absoluteURL(href)); } catch (_) { return null; }
    const name = stripHTML(title);
    if (!name) return null;
    return { id, href: id, title: name, image: image ? absoluteURL(image) : "" };
  }

  function allowedListItem(item) {
    if (!item) return false;
    const slug = seriesSlug(item.id);
    if (!slug || SNAPSHOT_HIDDEN.has(slug.toLowerCase())) return false;
    try { assertAllowedTitleText(`${item.title} ${slug}`); } catch (_) { return false; }
    return true;
  }

  function dedupe(items) {
    const seen = new Set();
    const kept = [];
    for (const item of items) {
      if (!allowedListItem(item) || seen.has(item.id.toLowerCase())) continue;
      seen.add(item.id.toLowerCase());
      kept.push(item);
    }
    return kept;
  }

  // Search results: <a href=".../series/<slug>" class="tx-card"> ... <img src> ... <h3 class="tx-card-title">
  function parseSearchHTML(html) {
    const items = [];
    for (const match of String(html).matchAll(/<a\b([^>]*class=["'][^"']*\btx-card\b[^"']*["'][^>]*)>([\s\S]*?)<\/a>/gi)) {
      const img = match[2].match(/<img\b[^>]*>/i);
      const title = match[2].match(/<h3\b[^>]*class=["'][^"']*\btx-card-title\b[^>]*>([\s\S]*?)<\/h3>/i);
      items.push(makeItem(attribute(match[1], "href"), title ? title[1] : "", img ? attribute(img[0], "src") : ""));
    }
    return items.filter(Boolean);
  }

  // /series: <div class="bs"> <a href=".../series/<slug>" title="..."> ... <img src>
  function parseSeriesListHTML(html) {
    const items = [];
    for (const block of String(html).split(/<div class="bs">/i).slice(1)) {
      const link = block.match(/<a\b[^>]*>/i);
      if (!link) continue;
      const img = block.match(/<img\b[^>]*>/i);
      const title = attribute(link[0], "title") || (img ? attribute(img[0], "alt") : "");
      items.push(makeItem(attribute(link[0], "href"), title, img ? attribute(img[0], "src") : ""));
    }
    return items.filter(Boolean);
  }

  function homeSection(html, heading, nextHeading) {
    const text = String(html);
    const start = text.indexOf(heading);
    if (start < 0) return "";
    const end = nextHeading ? text.indexOf(nextHeading, start + heading.length) : -1;
    return text.slice(start, end > start ? end : undefined);
  }

  function parsePopularHTML(html) {
    const region = homeSection(html, "الاكثر مشاهدة", "اخر الفصول");
    const items = [];
    for (const block of region.split(/<div class="entry-box\b[^>]*>/i).slice(1)) {
      const img = block.match(/<img\b[^>]*>/i);
      const link = block.match(/<h3\b[^>]*class=["'][^"']*\bentry-title\b[^>]*>\s*<a\b([^>]*)>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      items.push(makeItem(attribute(link[1], "href"), link[2], img ? attribute(img[0], "src") : ""));
    }
    return items.filter(Boolean);
  }

  function parseLatestHTML(html) {
    const region = homeSection(html, "اخر الفصول", null);
    const items = [];
    for (const block of region.split(/<div class="uta">/i).slice(1)) {
      const img = block.match(/<div class="imgu">\s*<a\b([^>]*)>\s*(<img\b[^>]*>)/i);
      const title = block.match(/<div class="info">\s*<a\b[^>]*>\s*<h3\b[^>]*>([\s\S]*?)<\/h3>/i);
      if (!img) continue;
      items.push(makeItem(attribute(img[1], "href"), title ? title[1] : attribute(img[2], "alt"), attribute(img[2], "src")));
    }
    return items.filter(Boolean);
  }

  function hasNextPage(html, page) {
    const text = String(html);
    return /rel=["']next["']/i.test(text) || new RegExp(`[?&;]page=${page + 1}(?:["'&])`).test(text);
  }

  function feedName(query) {
    const match = String(query || "").match(/^__feed:(\w+)$/);
    return match && SITE.feeds[match[1]] ? match[1] : null;
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const feed = feedName(query);
    if (!feed && !String(query || "").trim()) return { items: [], hasMore: false };
    if (feed === "popular" || feed === "latest") {
      if (currentPage > 1) return { items: [], hasMore: false };
      const html = await fetchDirect(`${BASE_URL}/`, { maxBytesHint: 2 * 1024 * 1024 });
      const raw = feed === "popular" ? parsePopularHTML(html) : parseLatestHTML(html);
      if (!raw.length) throw new Error(`${SITE.name} home page was not recognised (no ${feed} section).`);
      return { items: dedupe(raw), hasMore: false };
    }
    if (feed === "all") {
      const html = await fetchDirect(`${BASE_URL}/series${currentPage > 1 ? `?page=${currentPage}` : ""}`, { maxBytesHint: 2 * 1024 * 1024 });
      const raw = parseSeriesListHTML(html);
      if (!raw.length) throw new Error(`${SITE.name} listing page was not recognised (no results markup).`);
      return { items: dedupe(raw), hasMore: hasNextPage(html, currentPage) };
    }
    const text = encodeURIComponent(String(query || "").trim().slice(0, 200)).replace(/%20/g, "+");
    const html = await fetchDirect(`${BASE_URL}/search?keyword=${text}${currentPage > 1 ? `&page=${currentPage}` : ""}`, { maxBytesHint: 2 * 1024 * 1024 });
    const raw = parseSearchHTML(html);
    if (!raw.length && !/tx-search/i.test(html)) throw new Error(`${SITE.name} search page was not recognised (no results markup).`);
    return { items: dedupe(raw), hasMore: hasNextPage(html, currentPage) };
  }

  // --- details -----------------------------------------------------------------------

  function sidebarFact(html, label) {
    const pattern = new RegExp(`<div class="full-list-info">\\s*<small>\\s*${label}\\s*:?\\s*<\\/small>\\s*<small>([\\s\\S]*?)<\\/small>`, "i");
    const match = String(html).match(pattern);
    return match ? stripHTML(match[1]) : "";
  }

  function parseDetailsHTML(html, id) {
    const genres = checkTitlePage(html, seriesSlug(id));
    const title = titleFromTitlePage(html);
    if (!title) throw new Error(`${SITE.name} details did not contain a title.`);
    const side = String(html).match(/<div class="col-md-3 mb-5 col-less">([\s\S]*?)<div class="col-md-9 col-less">/i);
    const sidebar = side ? side[1] : "";
    const cover = sidebar.match(/<img\b[^>]*class=["'][^"']*\bshadow-sm\b[^>]*>/i);
    const image = cover ? absoluteURL(attribute(cover[0], "src")) : "";
    const status = sidebarFact(sidebar, "الحالة") || "Unknown";
    const artist = sidebarFact(sidebar, "الرسام");
    const authors = artist && !/غير معروف/.test(artist) ? [artist] : [];
    return { id, href: id, url: id, title, description: descriptionFromTitlePage(html), image, authors, author: authors.join(", "), genres, status };
  }

  // --- chapters ----------------------------------------------------------------------

  function chapterRows(html, seriesURL, selector) {
    const seriesPrefix = `${normalizedSeriesURL(seriesURL).toLowerCase()}/`;
    const rows = [];
    const seen = new Set();
    for (const match of String(selector(html)).matchAll(/<option\b[^>]*\bvalue=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/option>/gi)) {
      let id;
      try { id = normalizedChapterURL(absoluteURL(match[2])); } catch (_) { continue; }
      if (!id.toLowerCase().startsWith(seriesPrefix) || seen.has(id.toLowerCase())) continue;
      const segment = id.slice(seriesPrefix.length);
      const label = stripHTML(match[3]).replace(/^فصل رقم\s*:?\s*/, "");
      const number = /^[0-9]+(?:\.[0-9]+)?$/.test(segment) ? Number(segment) : null;
      seen.add(id.toLowerCase());
      rows.push({
        id,
        href: id,
        url: id,
        title: `الفصل ${label || segment}`,
        number,
        releaseDate: null,
        language: SITE.language,
      });
    }
    return rows;
  }

  function selectBlock(html) {
    const match = String(html).match(/<select\b[^>]*id=["']select_chapter["'][^>]*>([\s\S]*?)<\/select>/i);
    return match ? match[1] : "";
  }

  // Chapter cards of a title page. Paid / early-access chapters carry a lock badge
  // and no readable link (href="#", buy modal); the site redirects their reader URL
  // back to the title page. They are never listed and never served.
  function chapterCards(html, slug) {
    const cards = [];
    for (const block of String(html).split(/<div class="chapter-card\b[^>]*>/i).slice(1)) {
      const card = block.split(/<\/a>/i)[0];
      const link = card.match(/<a\b[^>]*>/i);
      if (!link) continue;
      const number = Number((block.match(/<div class="chapter-number">[^0-9]*([0-9]+(?:\.[0-9]+)?)/i) || [])[1]);
      const href = attribute(link[0], "href");
      let segment = null;
      try { segment = normalizedChapterURL(absoluteURL(href)).split("/").pop(); } catch (_) { segment = null; }
      const locked = /status-badge[^"']*\blocked\b|fa-lock|buyModel|vip/i.test(card) || !segment
        || !new RegExp(`/series/${escapeRegExp(slug)}/`, "i").test(href);
      cards.push({ number: Number.isFinite(number) ? number : null, segment, locked });
    }
    return cards;
  }

  function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  // The title page lists the newest 40 chapters per page; locked ones are the
  // newest, so further pages are read only while a whole page is locked.
  async function lockedChapters(href, slug, firstPage) {
    const locked = new Set();
    let readable = null;
    let html = firstPage;
    for (let page = 1; page <= MAX_LOCK_PAGES; page += 1) {
      if (page > 1) html = await fetchDirect(`${href}?page=${page}`, { maxBytesHint: 6 * 1024 * 1024 });
      const cards = chapterCards(html, slug);
      if (!cards.length) break;
      for (const card of cards) {
        if (card.locked) { if (card.number !== null) locked.add(card.number); } else if (!readable) readable = card.segment;
      }
      if (cards.some((card) => !card.locked)) break;
      if (page === MAX_LOCK_PAGES) throw new Error(`${SITE.name} lists too many locked chapters to be sure which are free.`);
    }
    return { locked, readable };
  }

  // Every chapter page carries a <select> with ALL chapters, locked ones included:
  // it is read from a free chapter and the locked numbers are removed.
  async function extractChapters(id) {
    const href = normalizedSeriesURL(id);
    const slug = seriesSlug(href);
    const page = await titlePage(slug);
    checkTitlePage(page, slug);
    const { locked, readable } = await lockedChapters(href, slug, page);
    if (!readable) throw new Error(`${SITE.name} returned no free chapters for this series.`);
    const chapterHTML = await fetchDirect(`${href}/${readable}`, { maxBytesHint: 6 * 1024 * 1024 });
    if (!/<\/html>\s*$/i.test(chapterHTML)) throw new Error(`${SITE.name} chapter list was incomplete or not recognised.`);
    const chapters = chapterRows(chapterHTML, href, selectBlock).filter((chapter) => chapter.number === null || !locked.has(chapter.number));
    if (!chapters.length) throw new Error(`${SITE.name} returned no chapters for this series.`);
    return chapters;
  }

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    return parseDetailsHTML(await titlePage(seriesSlug(href)), href);
  }

  // --- images --------------------------------------------------------------------------

  function imageHostAllowed(url) {
    try {
      return SITE.imageHosts.includes(new URL(url).hostname.toLowerCase());
    } catch (_) {
      return false;
    }
  }

  function parseImagesHTML(html) {
    const pages = [];
    const seen = new Set();
    let rejected = 0;
    for (const match of String(html).matchAll(/<img\b[^>]*\bclass=["'][^"']*\bmanga-chapter-img\b[^"']*["'][^>]*>/gi)) {
      const url = absoluteURL(attribute(match[0], "src"));
      if (!url || !imageHostAllowed(url)) { rejected += 1; continue; }
      if (seen.has(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { Accept: "image/avif,image/webp,image/*,*/*", Referer: `${BASE_URL}/` } });
    }
    return { pages, rejected };
  }

  async function extractImages(id) {
    const href = normalizedChapterURL(id);
    const slug = seriesSlug(href.slice(0, href.lastIndexOf("/")));
    // The chapter page carries no genres; re-check the owning title first.
    checkTitlePage(await titlePage(slug), slug);
    const html = await fetchDirect(href, { maxBytesHint: 6 * 1024 * 1024 });
    const { pages, rejected } = parseImagesHTML(html);
    if (!pages.length) throw new Error(`${SITE.name} chapter returned no readable pages${rejected ? " (images are hosted outside the allowed hosts)" : ""}.`);
    if (rejected) throw new Error(`${SITE.name} chapter has ${rejected} page(s) on an unsupported host; refusing a partial chapter.`);
    return pages;
  }

  // --- discovery -----------------------------------------------------------------------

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

  // SNAPSHOT-BEGIN
  // Reviewed 2026-12-22: slugs listed under the site's own Ecchi and Harem genre filters (63 titles).
  const SNAPSHOT = {"reviewed":"2026-12-22","hidden":"above-ten-thousand-people above-the-great-dao after-the-weirdness-came-i-unlocked-the-tower-of-babel against-the-gods am-i-invincible apotheosis arctic-cold-war attribute-extractor chaotic-sword devils-commandment divine-card-creator dont-grab-the-broken-branch doomed-to-be-a-king dragon-emperor-martial-god dragon-master earthlings-are-insane emperors-domination fated-to-be-loved-by-villains fff-class-trashero forced-to-become-the-villains-son-in-law got-a-gallery-in-the-wild hard-to-kill-strange-sorry-im-immortal hdnl heaven-guards hero-i-quit-that-a-long-time-ago hm i-am-supreme i-have-countless-legendary-swords i-the-strongest-demon-have-regained-my-youth im-really-not-the-villain im-the-big-shot-in-another-world jxdeki katl-laaab-alakadymy keyboard-immortal kfeusf kidnapped-dragons king-of-violence log martial-god-asura martial-peak my-apprentices-are-all-female-devils my-path-to-killing-gods-in-another-world otherworldly-evil-monarch perhaps-invincible record-of-lodoss-war-the-necromancer-queen release-that-witch starting-from-today-ill-work-as-a-city-lord super-god-system supreme-mad-emperor-system surviving-in-a-romance-fantasy-novel tales-of-demons-and-gods target-1-billion-points-open-the-ultimate-game-of-second-life the-academys-sashimi-sword-master the-first-sword-of-earth the-great-villain-who-threatened-to-kill-himself the-last-hero-i-am-picking-up-attributes-and-items-in-last-days the-man-from-hell the-ruined-world-was-mistaken-for-a-game the-scholar-warrior the-strongest-golden-kidney-system the-ultimate-abandoned-husband unforgivable-unpardonably-vicious webtoon-character-na-kang-lim"};
  // SNAPSHOT-END
  const SNAPSHOT_HIDDEN = new Set(SNAPSHOT.hidden.split(" ").filter(Boolean));

  const handlers = { searchResults, extractDetails, extractChapters, extractImages, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
