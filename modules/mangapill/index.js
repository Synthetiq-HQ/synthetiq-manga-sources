"use strict";

(() => {
  const BASE_URL = "https://mangapill.com";
  const IMAGE_HOST = "cdn.readdetectiveconan.com";
  const DEFAULT_HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    Referer: `${BASE_URL}/`,
  };
  // The image CDN answers 403 unless the request carries the site Referer.
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    Referer: `${BASE_URL}/`,
  };
  const RETRYABLE_STATUS = new Set([403, 408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_SPACING = 500;
  const GET_CACHE_TTL = 45_000;
  const getCache = new Map();
  const VERDICT_TTL = 6 * 60 * 60 * 1000;
  const BLOCKLIST_MAX_PAGES = 40;
  const MAX_CARD_LOOKUPS = 6;
  const verdicts = new Map();
  let blocklist = null;
  let blocklistLoading = null;
  const searchSeenByQuery = new Map();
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
        .replace(/<br\s*\/?\s*>/gi, "\n")
        .replace(/<[^>]+>/g, " "),
    )
      .replace(/[ \t]+/g, " ")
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

  function assertNotChallenge(body) {
    const head = String(body).slice(0, 6000);
    if (
      /<title>\s*(?:Just a moment|Attention Required|Access denied|Checking your browser)/i.test(head)
      || /cf-challenge|challenge-platform|cf-turnstile|id="challenge-form"/i.test(head)
    ) {
      throw new Error("Mangapill returned a bot-check page instead of content.");
    }
  }

  async function fetchDirect(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") {
      throw new Error("Mangapill requires the fetchv2 bridge.");
    }
    const cacheKey = `GET ${url}`;
    const cached = options.noCache ? null : getCache.get(cacheKey);
    if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.body;

    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1200 * (attempt - 1));
      const spacingWait = lastRequestAt + (options.spacing || MIN_REQUEST_SPACING) - Date.now();
      if (spacingWait > 0) await sleep(spacingWait);
      lastRequestAt = Date.now();
      let response = null;
      try {
        response = await globalThis.fetchv2(url, { ...DEFAULT_HEADERS }, "GET", null, {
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
        lastError = new Error(`Mangapill request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) {
        throw new Error(`Mangapill response was dropped: ${response.dropReason || "size policy"}.`);
      }
      const body = await responseText(response);
      if (!body) {
        lastError = new Error("Mangapill returned an empty response.");
        continue;
      }
      assertNotChallenge(body);
      if (!options.noCache) {
        if (getCache.size >= 16) getCache.delete(getCache.keys().next().value);
        getCache.set(cacheKey, { at: Date.now(), body });
      }
      return body;
    }
    throw lastError || new Error("Mangapill request failed.");
  }

  // Strict RFC 3986: spaces, square brackets, non-ASCII and other characters
  // outside the unreserved/reserved sets are percent-encoded (the app would
  // otherwise re-encode the URL and the request would fail). Existing %XX
  // escapes are kept; a stray % becomes %25.
  function encodeStrict(value) {
    return String(value)
      .replace(/%(?![0-9A-Fa-f]{2})/g, "%25")
      .replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/gu, (character) => encodeURIComponent(character)
        .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`));
  }

  function queryValue(value) {
    return encodeURIComponent(String(value)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  function absoluteURL(value) {
    const input = String(value || "").trim();
    if (!input) return "";
    if (input.startsWith("https://")) return encodeStrict(input);
    if (input.startsWith("//")) return encodeStrict(`https:${input}`);
    if (input.startsWith("/")) return encodeStrict(`${BASE_URL}${input}`);
    return "";
  }

  function normalizedSeriesURL(value) {
    const input = String(value || "").trim();
    const match = input.match(/^(?:https:\/\/(?:www\.)?mangapill\.com)?\/manga\/(\d+)\/([a-z0-9][a-z0-9._-]*)\/?(?:[?#].*)?$/i);
    if (match) return `${BASE_URL}/manga/${match[1]}/${match[2]}`;
    throw new Error("Invalid Mangapill series identifier.");
  }

  function normalizedChapterURL(value) {
    const input = String(value || "").trim();
    const match = input.match(/^(?:https:\/\/(?:www\.)?mangapill\.com)?\/chapters\/(\d+-\d+)\/([a-z0-9][a-z0-9._-]*)\/?(?:[?#].*)?$/i);
    if (match) return `${BASE_URL}/chapters/${match[1]}/${match[2]}`;
    throw new Error("Invalid Mangapill chapter identifier.");
  }

  function mangaIDFromURL(url) {
    const match = String(url).match(/\/manga\/(\d+)\//);
    return match ? match[1] : "";
  }

  function chapterNumber(title, href) {
    const fromTitle = String(title || "").match(/chapter\s*([0-9]+(?:\.[0-9]+)?)/i);
    if (fromTitle) return Number(fromTitle[1]);
    const fromSlug = String(href || "").match(/-chapter-([0-9]+(?:\.[0-9]+)?)(?:[?#]|$)/i);
    return fromSlug ? Number(fromSlug[1]) : null;
  }

  // --- content gate -----------------------------------------------------------
  // Adult / sexualised titles are excluded everywhere (search, feeds, details,
  // chapters, images). The site has no exclude-genre option, so:
  //  * search cards list the title's genres; a card is shown only if its genres
  //    are readable and none is blocked (cards without genres are looked up on
  //    the title page, and hidden if that fails too);
  //  * feed cards carry no genres, so feeds drop every title on a blocklist
  //    built from the site's own genre-filter results for each blocked genre
  //    (and the doujinshi type), read to the last page, cached for 30 minutes;
  //  * details and chapters check the genre tags and type on the title page;
  //  * images resolve the chapter's series from the chapter page and check the
  //    title page verdict (cached).
  // Every step fails closed: unreadable genres, an unrecognised page or a
  // missing blocked genre in the site's filter form refuse the title.
  const BLOCKED_GENRES = [
    "adult", "mature", "smut", "ecchi", "doujinshi", "hentai", "erotica", "pornographic",
    "r-18", "r18", "nsfw", "sexual violence", "shounen ai", "shoujo ai", "yaoi", "yuri",
    "boys love", "girls love", "lemon", "lolicon", "shotacon",
  ];
  const REQUIRED_BLOCKED_GENRES = ["ecchi", "doujinshi", "yaoi", "yuri", "shounen ai", "shoujo ai"];
  const ADULT_NAME_PATTERN = /adult|mature|smut|ecchi|doujin|hentai|erotic|porn|r-?18|nsfw|sexual|yaoi|yuri|\bai\b|boys.?love|girls.?love|lemon|loli|shota/i;
  const BLOCKLIST_TTL = 30 * 60 * 1000;

  function normalizeGenre(value) {
    return stripHTML(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }
  const BLOCKED_GENRE_SET = new Set(BLOCKED_GENRES.map(normalizeGenre));

  function isBlockedName(value) {
    const name = normalizeGenre(value);
    return BLOCKED_GENRE_SET.has(name) || ADULT_NAME_PATTERN.test(name);
  }

  // Returns {ok, reason}. Titles with no readable genre are refused.
  function verdictFor(genres, type) {
    const list = (genres || []).filter(Boolean);
    if (!list.length) return { ok: false, reason: "its genres could not be read" };
    const hit = list.find(isBlockedName);
    if (hit) return { ok: false, reason: `it is tagged "${hit}"` };
    if (type && isBlockedName(type)) return { ok: false, reason: `its type is "${type}"` };
    return { ok: true, reason: "" };
  }

  function refuse(verdict) {
    return new Error(`Mangapill title is not available in this module (adult/mature content is excluded: ${verdict.reason}).`);
  }

  function rememberVerdict(id, verdict) {
    if (verdicts.size >= 2000) verdicts.delete(verdicts.keys().next().value);
    verdicts.set(String(id), { at: Date.now(), verdict });
  }

  function cachedVerdict(id) {
    const entry = verdicts.get(String(id));
    return entry && Date.now() - entry.at < VERDICT_TTL ? entry.verdict : null;
  }

  function filterURL(kind, value, page) {
    return `${BASE_URL}/search?q=&type=${kind === "type" ? queryValue(value) : ""}&status=&${kind === "genre" ? `genre=${queryValue(value)}&` : ""}page=${page}`;
  }

  function filterGenres(html) {
    const names = [];
    for (const entry of html.matchAll(/name=(["'])genre\1\s+value=(["'])([^"']+)\2/gi)) names.push(decodeEntities(entry[3]));
    return names;
  }

  async function loadBlocklist() {
    if (blocklist && Date.now() - blocklist.at < BLOCKLIST_TTL) return blocklist.ids;
    if (!blocklistLoading) {
      blocklistLoading = (async () => {
        const form = await fetchDirect(`${BASE_URL}/search?q=&type=&status=`, { maxBytesHint: 3 * 1024 * 1024, noCache: true, spacing: 300 });
        const available = filterGenres(form);
        const availableSet = new Set(available.map(normalizeGenre));
        for (const name of REQUIRED_BLOCKED_GENRES) {
          if (!availableSet.has(name)) {
            throw new Error(`Mangapill genre filter is missing "${name}"; refusing to list unfiltered titles.`);
          }
        }
        const jobs = available.filter(isBlockedName).map((name) => ["genre", name]);
        jobs.push(["type", "doujinshi"]);
        const ids = new Set();
        for (const [kind, value] of jobs) {
          let finished = false;
          for (let page = 1; page <= BLOCKLIST_MAX_PAGES; page += 1) {
            const html = await fetchDirect(filterURL(kind, value, page), { maxBytesHint: 3 * 1024 * 1024, noCache: true, spacing: 300 });
            if (!/name=(["'])genre\1/i.test(html)) {
              throw new Error("Mangapill content filter page was not recognised; refusing to list unfiltered titles.");
            }
            const cards = parseSeriesCards(html);
            for (const card of cards) ids.add(mangaIDFromURL(`${card.href}/`));
            const more = new RegExp(`href=["'][^"']*[?&;]page=${page + 1}(?:[&"'#])`, "i").test(html);
            if (!cards.length || !more) { finished = true; break; }
          }
          if (!finished) throw new Error("Mangapill content filter list was incomplete; refusing to list unfiltered titles.");
        }
        if (!ids.size) throw new Error("Mangapill content filter returned no titles; refusing to list unfiltered titles.");
        blocklist = { at: Date.now(), ids };
        return ids;
      })().finally(() => { blocklistLoading = null; });
    }
    return blocklistLoading;
  }

  // Reads the title page and caches the verdict. Used by details, chapters,
  // images and by search cards whose genres are not shown.
  async function titleVerdict(href) {
    const id = mangaIDFromURL(`${href}/`);
    const known = cachedVerdict(id);
    if (known) return known;
    const html = await fetchDirect(href, { maxBytesHint: 3 * 1024 * 1024 });
    const details = parseDetailsHTML(html, href);
    const verdict = verdictFor(details.genres, details.type);
    rememberVerdict(id, verdict);
    return verdict;
  }

  async function assertTitleAllowed(href) {
    const verdict = await titleVerdict(href);
    if (!verdict.ok) throw refuse(verdict);
  }

  // Parses every series card on a listing/search page. A card is a link to
  // /manga/<id>/<slug> that carries a title <div>; cover-only links are skipped.
  function parseSeriesCards(html) {
    const items = [];
    const seen = new Set();
    const pattern = /<a\b[^>]*href=(["'])(\/manga\/(\d+)\/[^"']+)\1[^>]*>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = pattern.exec(html)) !== null) {
      const id = match[3];
      const titleMatch = match[4].match(/<div\b[^>]*>([\s\S]*?)<\/div>/i);
      const title = titleMatch ? stripHTML(titleMatch[1]) : "";
      const href = absoluteURL(decodeEntities(match[2]));
      if (!title || seen.has(href)) continue;
      const imageMatch = html.match(
        new RegExp(`data-src=(["'])(https://${IMAGE_HOST.replace(/\./g, "\\.")}/file/mangapill/i/${id}\\.[^"']+)\\1`, "i"),
      );
      seen.add(href);
      // Genre tags sit after the title link, before the next card.
      const after = html.slice(pattern.lastIndex, pattern.lastIndex + 6000);
      const nextCard = after.search(/<a\b[^>]*href=(["'])\/manga\/\d+\//i);
      const tail = nextCard >= 0 ? after.slice(0, nextCard) : after.split(/justify-center my-3|<\/main>|<footer/i)[0];
      const genres = Array.from(tail.matchAll(/<div\b[^>]*class=(["'])[^"']*\bbg-card\b[^"']*\1[^>]*>([\s\S]*?)<\/div>/gi))
        .map((entry) => stripHTML(entry[2]))
        .filter(Boolean);
      const typeMatch = tail.match(/<div\b[^>]*class=(["'])[^"']*\bbg-purple-500\b[^"']*\1[^>]*>([\s\S]*?)<\/div>/i);
      items.push({
        id: href,
        href,
        title,
        image: imageMatch ? encodeStrict(decodeEntities(imageMatch[2])) : "",
        genres,
        type: typeMatch ? stripHTML(typeMatch[2]) : "",
      });
    }
    return items;
  }

  function parseSearchHTML(html, query, page) {
    const items = parseSeriesCards(html);
    if (!items.length && !/No results found/i.test(html)) {
      throw new Error("Mangapill search page did not contain results or a no-results marker.");
    }
    const next = Number(page) + 1;
    const hasMore = items.length > 0
      && new RegExp(`href=["'][^"']*[?&;]page=${next}(?:[&"'#])`, "i").test(html);
    return { items, hasMore };
  }

  function parseDetailsHTML(html, href) {
    const title = stripHTML((html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || "");
    if (!title) throw new Error("Mangapill details did not contain a title.");

    const image = encodeStrict(decodeEntities((html.match(/property="og:image"\s+content="([^"]+)"/i) || [])[1] || "")
      || decodeEntities((html.match(/<img\b[^>]*data-src="(https:\/\/[^"]+)"/i) || [])[1] || ""));

    const description = stripHTML(
      (html.match(/<h1\b[\s\S]*?<p\b[^>]*class="[^"]*text-sm[^"]*"[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || "",
    );

    const field = (label) => {
      const m = html.match(
        new RegExp(`<label\\b[^>]*>\\s*${label}\\s*</label>\\s*<div\\b[^>]*>([\\s\\S]*?)</div>`, "i"),
      );
      return m ? stripHTML(m[1]) : "";
    };
    const genresBlock = (html.match(/<label\b[^>]*>\s*Genres\s*<\/label>([\s\S]*?)<\/div>/i) || [])[1] || "";
    const genres = Array.from(genresBlock.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi))
      .map((entry) => stripHTML(entry[1]))
      .filter(Boolean);
    const status = field("Status") || "Unknown";

    return {
      id: href,
      href,
      url: href,
      title,
      description,
      image,
      authors: [],
      author: "",
      genres,
      status,
      type: field("Type"),
      year: field("Year"),
    };
  }

  function parseChaptersHTML(html, seriesURL) {
    const chapters = [];
    const seen = new Set();
    const container = String(html || "").match(/<div\b[^>]*\bid=(["'])chapters\1[^>]*>([\s\S]*?)(?:<\/main>|<footer\b|$)/i);
    if (!container) return chapters;
    const mangaID = mangaIDFromURL(`${normalizedSeriesURL(seriesURL)}/`);
    const pattern = /<a\b[^>]*href=(["'])(\/chapters\/(\d+)-\d+\/[^"']+)\1[^>]*>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = pattern.exec(container[2])) !== null) {
      if (match[3] !== mangaID) continue;
      const href = absoluteURL(decodeEntities(match[2]));
      if (seen.has(href)) continue;
      const title = stripHTML(match[4]);
      if (!title) continue;
      seen.add(href);
      chapters.push({
        id: href,
        href,
        url: href,
        title,
        number: chapterNumber(title, href),
        releaseDate: null,
        language: "en",
      });
    }
    return chapters;
  }

  function parseImagesHTML(html) {
    const pages = [];
    const seen = new Set();
    const pattern = /<img\b[^>]*>/gi;
    let match;
    while ((match = pattern.exec(html)) !== null) {
      const tag = match[0];
      if (!/\bjs-page\b/.test(attribute(tag, "class"))) continue;
      const url = encodeStrict(attribute(tag, "data-src") || attribute(tag, "src"));
      if (!url.startsWith("https://") || seen.has(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { ...IMAGE_HEADERS } });
    }
    return pages;
  }

  function listURL(query, page) {
    const currentPage = Math.max(1, Number(page) || 1);
    // Popular is the site's own ranked manga listing (search by type), paged;
    // its cards show genres, so it is gated like a search.
    if (query === "__feed:popular") return `${BASE_URL}/search?q=&type=manga&status=&page=${currentPage}`;
    if (query === "__feed:latest") return `${BASE_URL}/chapters`;
    const text = String(query || "").trim().slice(0, 200);
    return `${BASE_URL}/search?q=${queryValue(text)}&type=&status=&page=${currentPage}`;
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const key = String(query || "");
    const isFeed = key === "__feed:latest";
    const isPopular = key === "__feed:popular";
    if (isFeed && currentPage > 1) return { items: [], hasMore: false };
    if (!isFeed && !isPopular && !key.trim()) return { items: [], hasMore: false };
    const html = await fetchDirect(listURL(key, currentPage), { maxBytesHint: 3 * 1024 * 1024 });
    const parsed = isFeed
      ? { items: parseSeriesCards(html), hasMore: false }
      : parseSearchHTML(html, isPopular ? "" : key, currentPage);
    if (isFeed && !parsed.items.length) throw new Error("Mangapill listing returned no titles.");
    if (isFeed) {
      const blocked = await loadBlocklist();
      parsed.items = parsed.items.filter((item) => !blocked.has(mangaIDFromURL(`${item.href}/`)));
    } else {
      const kept = [];
      let lookups = 0;
      for (const item of parsed.items) {
        const id = mangaIDFromURL(`${item.href}/`);
        let verdict = item.genres.length ? verdictFor(item.genres, item.type) : cachedVerdict(id);
        if (!verdict) {
          if (lookups >= MAX_CARD_LOOKUPS) continue;
          lookups += 1;
          try { verdict = await titleVerdict(item.href); } catch (_) { continue; }
        }
        if (item.genres.length) rememberVerdict(id, verdict);
        if (verdict.ok) kept.push(item);
      }
      parsed.items = kept;
    }
    parsed.items = parsed.items.map(({ id, href, title, image }) => ({ id, href, title, image }));
    if (currentPage <= 1 || !searchSeenByQuery.has(key)) searchSeenByQuery.set(key, new Set());
    const seen = searchSeenByQuery.get(key);
    parsed.items = parsed.items.filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
    return parsed;
  }

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    const details = parseDetailsHTML(await fetchDirect(href, { maxBytesHint: 3 * 1024 * 1024 }), href);
    const verdict = verdictFor(details.genres, details.type);
    rememberVerdict(mangaIDFromURL(`${href}/`), verdict);
    if (!verdict.ok) throw refuse(verdict);
    return details;
  }

  async function extractChapters(id) {
    const href = normalizedSeriesURL(id);
    const html = await fetchDirect(href, { maxBytesHint: 8 * 1024 * 1024 });
    const info = parseDetailsHTML(html, href);
    const verdict = verdictFor(info.genres, info.type);
    rememberVerdict(mangaIDFromURL(`${href}/`), verdict);
    if (!verdict.ok) throw refuse(verdict);
    const chapters = parseChaptersHTML(html, href);
    if (!chapters.length) throw new Error("Mangapill returned no chapters for this series.");
    return chapters;
  }

  async function extractImages(id) {
    const href = normalizedChapterURL(id);
    const html = await fetchDirect(href, { maxBytesHint: 4 * 1024 * 1024 });
    // The chapter page links back to its series; without that link the title
    // cannot be checked, so the chapter is refused.
    const chapterManga = (href.match(/\/chapters\/(\d+)-/) || [])[1];
    const owner = html.match(/<a\b[^>]*href=(["'])\/manga\/(\d+)(?:\/([a-z0-9][a-z0-9._-]*))?\/?\1/i);
    if (!owner || owner[2] !== chapterManga) {
      throw new Error("Mangapill chapter page did not identify its series; refusing to open it unchecked.");
    }
    await assertTitleAllowed(`${BASE_URL}/manga/${owner[2]}${owner[3] ? `/${owner[3]}` : ""}`);
    const pages = parseImagesHTML(html);
    if (!pages.length) throw new Error("Mangapill chapter returned no readable pages.");
    return pages;
  }

  async function discoveryHome() {
    const popular = await searchResults("__feed:popular", 1);
    const latest = await searchResults("__feed:latest", 1);
    return {
      sections: [
        { id: "popular", title: "Popular", items: popular.items },
        { id: "latest", title: "Latest Updates", items: latest.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const feed = String(feedID || "").toLowerCase() === "latest" ? "latest" : "popular";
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
