"use strict";

(() => {
  // Toonary (toonary.com): Thai-language manga / manhwa / manhua reader built on
  // Next.js (App Router). Every page embeds its data as JSON in the
  // self.__next_f.push([1,"..."]) flight chunks.
  //
  //   search    GET /latest?q=<q>&page=<n>       (24 cards per site page)
  //   latest    GET /latest?page=<n>
  //   popular   GET /popular?page=<n>
  //   title     GET /content/<slug>              (details + every episode)
  //   episode   GET /content/<slug>/episode/<no> (page images)
  //
  // CONTENT GATE (fail closed). The site mixes adult titles into the
  // catalogue (roughly 40% are rated R or NC) but every card and every title
  // page carries the site's own `ageRating` (G / PG / R / NC) plus genres. A
  // title is only listed, opened or read when its rating is exactly G or PG,
  // its genres were readable and none is an adult/BL/GL/ecchi genre, and its
  // name carries no explicit word. Anything else, or anything unreadable, is
  // hidden. Details, chapters and images re-read the live title page.
  //
  // PAID / LOCKED. Episodes with `premium: true`, a future/unparseable
  // `unlockAt`, or a future `publishedAt` are never listed or served.
  const SITE = "Toonary";
  const BASE_URL = "https://toonary.com";
  const LANGUAGE = "th";
  const IMAGE_HOST = "storage.toonary.com";
  const HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    "Accept-Language": "th-TH,th;q=0.9,en;q=0.5",
    Referer: `${BASE_URL}/`,
  };
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    Referer: `${BASE_URL}/`,
  };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_SPACING = 1000;
  const GET_CACHE_TTL = 45_000;
  const CARDS_PER_SITE_PAGE = 24;
  // One handler "page" spans this many consecutive site pages (a good share of
  // every site page is hidden by the gate, popular most of all), so pages
  // never overlap and are not nearly empty.
  const FEEDS = {
    latest: { title: "อัปเดตล่าสุด", path: "latest", span: 1 },
    popular: { title: "ยอดนิยม", path: "popular", span: 3 },
  };
  const SEARCH_SPAN = 2;
  const HOME_LIMIT = 14;
  const getCache = new Map();
  let lastRequestAt = 0;

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"' };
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
        .replace(/(?:<br\s*\/?\s*>\s*){2,}/gi, "\n\n")
        .replace(/<br\s*\/?\s*>/gi, "\n")
        .replace(/<[^>]+>/g, " "),
    )
      .replace(/[ \t]+/g, " ")
      .replace(/[ \t]*\n[ \t]*/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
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

  function assertNotChallenge(body) {
    const head = String(body).slice(0, 6000);
    if (
      /<title>\s*(?:Just a moment|Attention Required|Access denied|Checking your browser)/i.test(head)
      || /cf-challenge|challenge-platform|cf-turnstile|id="challenge-form"/i.test(head)
    ) {
      throw new Error(`${SITE} returned a bot-check page instead of content.`);
    }
  }

  async function fetchText(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${SITE} requires the fetchv2 bridge.`);
    const cacheKey = `GET ${url}`;
    const cached = options.noCache ? null : getCache.get(cacheKey);
    if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.body;

    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1000 * (attempt - 1));
      const wait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
      lastRequestAt = Date.now() + Math.max(0, wait);
      if (wait > 0) await sleep(wait);
      let response = null;
      try {
        response = await globalThis.fetchv2(url, { ...HEADERS }, "GET", null, {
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
        lastError = new Error(`${SITE} request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) throw new Error(`${SITE} response was dropped: ${response.dropReason || "size policy"}.`);
      const body = await responseText(response);
      if (!body) {
        lastError = new Error(`${SITE} returned an empty response.`);
        continue;
      }
      assertNotChallenge(body);
      if (!options.noCache) {
        if (getCache.size >= 24) getCache.delete(getCache.keys().next().value);
        getCache.set(cacheKey, { at: Date.now(), body });
      }
      return body;
    }
    throw lastError || new Error(`${SITE} request failed.`);
  }

  // Strict RFC 3986 URLs: anything outside the unreserved/reserved sets is
  // percent-encoded, existing %XX escapes are kept.
  function encodeStrict(value) {
    return String(value)
      .replace(/%(?![0-9A-Fa-f]{2})/g, "%25")
      .replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/gu, (character) => encodeURIComponent(character)
        .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`));
  }

  function queryValue(value) {
    return encodeURIComponent(String(value)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  function imageURL(value) {
    const input = String(value || "").trim();
    if (!input.startsWith("https://")) return "";
    try {
      if (new URL(input).hostname.toLowerCase() !== IMAGE_HOST) return "";
    } catch (_) {
      return "";
    }
    return encodeStrict(input);
  }

  const SLUG = "[A-Za-z0-9][A-Za-z0-9._-]*";
  const NUMBER = "[0-9]+(?:\\.[0-9]+)?";

  function normalizedSeriesURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https://(?:www\\.)?toonary\\.com)?/content/(${SLUG})/?(?:[?#].*)?$`, "i"));
    if (match) return `${BASE_URL}/content/${match[1].toLowerCase()}`;
    throw new Error(`Invalid ${SITE} series identifier.`);
  }

  function normalizedChapterURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https://(?:www\\.)?toonary\\.com)?/content/(${SLUG})/episode/(${NUMBER})/?(?:[?#].*)?$`, "i"));
    if (match) return `${BASE_URL}/content/${match[1].toLowerCase()}/episode/${match[2]}`;
    throw new Error(`Invalid ${SITE} chapter identifier.`);
  }

  function slugOf(seriesURL) {
    return seriesURL.slice(`${BASE_URL}/content/`.length);
  }

  // --- Next.js flight payload ---------------------------------------------
  function flightText(html) {
    let out = "";
    const pattern = /self\.__next_f\.push\((\[1,"(?:[^"\\]|\\.)*"\])\)/g;
    let match;
    while ((match = pattern.exec(html)) !== null) {
      try {
        const parsed = JSON.parse(match[1]);
        if (typeof parsed[1] === "string") out += parsed[1];
      } catch (_) { /* skip unreadable chunk */ }
    }
    return out;
  }

  function balanced(text, start) {
    const open = text[start];
    const close = open === "{" ? "}" : "]";
    let depth = 0;
    let inString = false;
    for (let i = start; i < text.length; i += 1) {
      const c = text[i];
      if (inString) {
        if (c === "\\") i += 1;
        else if (c === '"') inString = false;
        continue;
      }
      if (c === '"') inString = true;
      else if (c === open) depth += 1;
      else if (c === close) {
        depth -= 1;
        if (depth === 0) return text.slice(start, i + 1);
      }
    }
    return null;
  }

  function parseJSONAt(text, start) {
    const raw = balanced(text, start);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (_) { return null; }
  }

  // The array that follows `"<key>":[`, or null.
  function arrayFor(flight, key) {
    const marker = `"${key}":[`;
    const at = flight.indexOf(marker);
    return at < 0 ? null : parseJSONAt(flight, at + marker.length - 1);
  }

  function pageCount(flight) {
    const match = flight.match(/"currentPage":(\d+),"totalPages":(\d+)/);
    return match ? { current: Number(match[1]), total: Number(match[2]) } : null;
  }

  // The title object on /content/<slug>: the first `"content":{...}` that
  // carries a slug and an ageRating (the page also embeds site-wide copy under
  // other `content` keys).
  function titleObject(flight, slug) {
    let from = 0;
    for (;;) {
      const at = flight.indexOf('"content":{', from);
      if (at < 0) return null;
      from = at + 10;
      const object = parseJSONAt(flight, at + '"content":'.length);
      if (object && object.slug && Object.prototype.hasOwnProperty.call(object, "ageRating")) {
        return String(object.slug).toLowerCase() === slug.toLowerCase() ? object : null;
      }
    }
  }

  // --- content gate ---------------------------------------------------------
  const ALLOWED_RATINGS = new Set(["G", "PG"]);
  const BLOCKED_GENRE_PATTERN = /adult|mature|smut|ecchi|hentai|erotic|porn|nsfw|r-?18|18\+?$|yaoi|yuri|harem|lolicon|shotacon|boys?-?love|girls?-?love|\bbl\b|\bgl\b|doujin|sexual|lemon|gore-?porn/i;
  const EXPLICIT_NAME_PATTERN = /\b(?:hentai|porn|pornographic|erotic|nsfw|smut|uncensored)\b|\br-?18\b|18\+/i;

  // Reviewed: rated PG by the site but built on a nude-model premise.
  const HIDDEN_SLUGS = new Set(["odalisque"]);
  const HAREM_TEXT_PATTERN = /ฮาเร็ม|ฮาเรม|\bharem\b|odalisque/i;

  function verdictFor(content) {
    if (!content || typeof content !== "object") return { ok: false, reason: "its data could not be read" };
    if (!ALLOWED_RATINGS.has(String(content.ageRating))) {
      return { ok: false, reason: content.ageRating ? `it is rated ${String(content.ageRating).slice(0, 8)}` : "its age rating could not be read" };
    }
    if (content.publishStatus !== "PUBLISHED") return { ok: false, reason: "it is not published" };
    const genres = Array.isArray(content.genres) ? content.genres : null;
    if (!genres || !genres.length) return { ok: false, reason: "its genres could not be read" };
    for (const genre of genres) {
      const slug = String((genre && genre.slug) || "");
      const name = String((genre && genre.name) || "");
      if (!slug) return { ok: false, reason: "a genre could not be read" };
      if (BLOCKED_GENRE_PATTERN.test(slug) || BLOCKED_GENRE_PATTERN.test(name.split(" - ")[0])) {
        return { ok: false, reason: `it is tagged "${name || slug}"` };
      }
    }
    if (HIDDEN_SLUGS.has(String(content.slug || "").toLowerCase())) return { ok: false, reason: "it is on the reviewed hidden-title list" };
    if (EXPLICIT_NAME_PATTERN.test(`${content.name || ""} ${content.shortDescription || ""}`)) {
      return { ok: false, reason: "its text contains an explicit word" };
    }
    if (HAREM_TEXT_PATTERN.test(`${content.name || ""} ${content.shortDescription || ""} ${content.description || ""}`)) {
      return { ok: false, reason: "its text describes a harem premise" };
    }
    return { ok: true, reason: "" };
  }

  // Searches for explicit terms return nothing (the site's fuzzy search would
  // otherwise return unrelated titles that merely look like a match).
  const EXPLICIT_QUERY_PATTERN = /hentai|porn|sex|erotic|nsfw|smut|xxx|ecchi|yaoi|yuri|lolicon|shota|r-?18|18\s*\+|adult|mature|uncensored|harem|bdsm|fetish|nude|(?:^|\s)nc(?:\s|$)|เอ็กซ์|โป๊|อีโรติก|ผู้ใหญ่|เซ็กส์|วาย/i;

  function refuse(verdict) {
    return new Error(`${SITE} title is not available in this module (adult/mature content is excluded: ${verdict.reason}).`);
  }

  // --- titles ---------------------------------------------------------------
  async function loadTitle(seriesURL) {
    const slug = slugOf(seriesURL);
    const html = await fetchText(seriesURL, { maxBytesHint: 12 * 1024 * 1024 });
    const content = titleObject(flightText(html), slug);
    if (!content) throw new Error(`${SITE} title page did not contain title data.`);
    return { content, verdict: verdictFor(content) };
  }

  function titleName(content) {
    return stripHTML(content && content.name);
  }

  function statusLabel(status) {
    const map = { ONGOING: "กำลังอัปเดต", COMPLETED: "จบแล้ว", HIATUS: "พักการอัปเดต", CANCELLED: "ยกเลิก" };
    return map[String(status || "").toUpperCase()] || (status ? String(status) : "Unknown");
  }

  function detailsFrom(content, seriesURL) {
    const title = titleName(content);
    if (!title) throw new Error(`${SITE} details did not contain a title.`);
    const origin = String(content.countryOrigin || "").toLowerCase();
    const type = { kr: "manhwa", cn: "manhua", jp: "manga" }[origin] || "manga";
    return {
      id: seriesURL,
      href: seriesURL,
      url: seriesURL,
      title,
      description: stripHTML(content.description || content.shortDescription || ""),
      image: imageURL(content.thumbnailImage) || imageURL(content.coverImage),
      authors: [],
      author: "",
      genres: content.genres.map((genre) => stripHTML(genre.name)).filter(Boolean),
      status: statusLabel(content.completionStatus),
      type,
    };
  }

  // --- chapters -------------------------------------------------------------
  function isoDate(value) {
    const text = String(value || "").replace(/^\$D/, "");
    const time = Date.parse(text);
    return Number.isFinite(time) ? time : null;
  }

  // Paid or not yet public: never listed, never served.
  function isReleased(episode, now = Date.now()) {
    if (!episode || episode.premium !== false) return false;
    if (episode.unlockAt !== null && episode.unlockAt !== undefined) {
      const unlock = isoDate(episode.unlockAt);
      if (unlock === null || unlock > now) return false;
    }
    const published = isoDate(episode.publishedAt);
    return published !== null && published <= now;
  }

  function episodeNumber(episode) {
    const text = String(episode && episode.no);
    return new RegExp(`^${NUMBER}$`).test(text) ? text : null;
  }

  function chaptersFrom(content, seriesURL) {
    const episodes = Array.isArray(content.episodes) ? content.episodes : null;
    if (!episodes) throw new Error(`${SITE} chapter list could not be read.`);
    const seen = new Set();
    const chapters = [];
    for (const episode of episodes) {
      const no = episodeNumber(episode);
      if (no === null || !isReleased(episode)) continue;
      const id = `${seriesURL}/episode/${no}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const label = `ตอนที่ ${no}`;
      const name = stripHTML(episode.name || "");
      const published = isoDate(episode.publishedAt);
      chapters.push({
        id,
        href: id,
        url: id,
        title: name && name !== no ? `${label} - ${name}` : label,
        number: Number(no),
        releaseDate: published === null ? null : new Date(published).toISOString(),
        language: LANGUAGE,
      });
    }
    chapters.sort((a, b) => b.number - a.number);
    return chapters;
  }

  // --- listings -------------------------------------------------------------
  function cardFrom(content) {
    if (!content || typeof content !== "object") return null;
    const slug = String(content.slug || "").toLowerCase();
    if (!new RegExp(`^${SLUG}$`).test(slug)) return null;
    if (!verdictFor(content).ok) return null;
    const title = titleName(content);
    if (!title) return null;
    const href = `${BASE_URL}/content/${slug}`;
    return { id: href, href, title, image: imageURL(content.thumbnailImage) || imageURL(content.coverImage) };
  }

  function listURL(path, query, page) {
    const params = [];
    if (query) params.push(`q=${queryValue(query)}`);
    if (page > 1) params.push(`page=${page}`);
    return `${BASE_URL}/${path}${params.length ? `?${params.join("&")}` : ""}`;
  }

  // One site page -> gated cards. Only the site's main listing array counts.
  async function sitePage(path, query, page) {
    const html = await fetchText(listURL(path, query, page), { maxBytesHint: 6 * 1024 * 1024 });
    const flight = flightText(html);
    const rows = path === "popular" ? arrayFor(flight, "contents") : arrayFor(flight, "updates");
    const pager = pageCount(flight) || (rows ? { current: page, total: page } : null); // no pager = single page
    // A search with no hits renders "... จากทั้งหมด 0 รายการ" and no list.
    if (!rows && query && /จากทั้งหมด","\s*","0"," รายการ/.test(flight)) return { cards: [], hasNext: false, listed: 0 };
    if (!rows || !pager) throw new Error(`${SITE} listing page was not recognised.`);
    const cards = [];
    for (const row of rows) {
      const card = cardFrom(path === "popular" ? row : row && row.content);
      if (card) cards.push(card);
    }
    return { cards, hasNext: pager.current < pager.total, listed: rows.length };
  }

  async function spanPages(path, query, page, span) {
    const items = [];
    const seen = new Set();
    let hasMore = false;
    for (let index = 0; index < span; index += 1) {
      const current = await sitePage(path, query, (page - 1) * span + 1 + index);
      for (const card of current.cards) {
        if (!seen.has(card.id)) { seen.add(card.id); items.push(card); }
      }
      hasMore = current.hasNext;
      if (!hasMore) break;
    }
    return { items, hasMore };
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const key = String(query || "");
    const feed = key.match(/^__feed:(\w+)$/);
    if (feed) {
      const config = FEEDS[feed[1]] || FEEDS.latest;
      return spanPages(config.path, "", currentPage, config.span);
    }
    const text = key.trim().slice(0, 200);
    if (!text || EXPLICIT_QUERY_PATTERN.test(text)) return { items: [], hasMore: false };
    return spanPages("latest", text, currentPage, SEARCH_SPAN);
  }

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    const title = await loadTitle(href);
    if (!title.verdict.ok) throw refuse(title.verdict);
    return detailsFrom(title.content, href);
  }

  async function extractChapters(id) {
    const href = normalizedSeriesURL(id);
    const title = await loadTitle(href);
    if (!title.verdict.ok) throw refuse(title.verdict);
    const chapters = chaptersFrom(title.content, href);
    if (!chapters.length) throw new Error(`${SITE} returned no free chapters for this series.`);
    return chapters;
  }

  // The reader's image list: `"images":[ ... ]` inside the episode component.
  function imagesFrom(flight) {
    const list = arrayFor(flight, "images");
    return Array.isArray(list) ? list : null;
  }

  async function extractImages(id) {
    const href = normalizedChapterURL(id);
    const [, slug, no] = href.match(new RegExp(`/content/(${SLUG})/episode/(${NUMBER})$`, "i"));
    const seriesURL = `${BASE_URL}/content/${slug}`;
    // The reader carries no rating: the owning title must pass the gate, and
    // the episode must be one of its own, released, free episodes.
    const title = await loadTitle(seriesURL);
    if (!title.verdict.ok) throw refuse(title.verdict);
    const episode = (Array.isArray(title.content.episodes) ? title.content.episodes : [])
      .find((row) => episodeNumber(row) === no && /^[A-Za-z0-9]+$/.test(String(row.id || "")));
    if (!episode) throw new Error(`${SITE} chapter does not belong to the selected title.`);
    if (!isReleased(episode)) throw new Error(`${SITE} chapter is locked (paid or not yet released); it is not served.`);
    const contentID = String(title.content.id || "");
    if (!/^[A-Za-z0-9]+$/.test(contentID)) throw new Error(`${SITE} title data could not be read.`);

    const html = await fetchText(href, { maxBytesHint: 6 * 1024 * 1024 });
    const flight = flightText(html);
    const list = imagesFrom(flight);
    if (!list) throw new Error(`${SITE} chapter is not readable without an account (locked or unavailable).`);
    // Newer episodes live under .../content/<titleId>/episodes/<episodeId>/,
    // older ones under /content/<titleId>/<episodeNo>/: both bind the image to
    // this title and this episode.
    const ownPaths = [`/content/${contentID}/episodes/${episode.id}/`, `/content/${contentID}/${no}/`];
    const seen = new Set();
    const pages = [];
    for (const entry of list) {
      const url = imageURL(entry);
      if (!url || !ownPaths.some((own) => url.includes(own))) {
        throw new Error(`${SITE} chapter has a page that does not belong to the selected chapter; refusing it.`);
      }
      if (seen.has(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { ...IMAGE_HEADERS } });
    }
    if (!pages.length) throw new Error(`${SITE} chapter returned no readable pages.`);
    return pages;
  }

  async function discoveryHome() {
    const latest = await spanPages(FEEDS.latest.path, "", 1, 1);
    const popular = await spanPages(FEEDS.popular.path, "", 1, FEEDS.popular.span);
    return {
      sections: [
        { id: "latest", title: FEEDS.latest.title, items: latest.items.slice(0, HOME_LIMIT) },
        { id: "popular", title: FEEDS.popular.title, items: popular.items.slice(0, HOME_LIMIT) },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const requested = String(feedID || "").toLowerCase();
    const feed = FEEDS[requested] ? requested : "latest";
    return searchResults(`__feed:${feed}`, Math.max(1, Number(page) || 1));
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
