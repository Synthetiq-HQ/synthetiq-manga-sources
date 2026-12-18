"use strict";

(() => {
  const SITE_URL = "https://mangak.io";
  const API_URL = "https://api.mangak.io";
  const NAME = "MangaK";
  const API_HEADERS = {
    Accept: "application/json",
    Referer: `${SITE_URL}/`,
  };
  const PAGE_HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    Referer: `${SITE_URL}/`,
  };
  // The image CDN refuses requests that carry no site Referer (HTTP 403).
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    Referer: `${SITE_URL}/`,
  };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 522, 524]);
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_SPACING = 400;
  const GET_CACHE_TTL = 45_000;
  const PAGE_SIZE = 60;

  // CONTENT GATE. The site mixes a very large amount of adult material into
  // every listing and has no server-side "exclude" parameter, so the module
  // fails closed on the client:
  //   * search / discovery drop a title when ANY signal below fires, and when
  //     the site gave no genre list at all (nothing to judge it by);
  //   * details / chapters / images refuse the title using the authoritative
  //     title record (content_rating, genres, adult flags) fetched fresh.
  const BLOCKED_GENRES = new Set([
    "adult", "mature", "erotica", "pornographic", "r-18", "r18", "18", "nsfw",
    "sexual-violence", "smut", "hentai", "ecchi", "suggestive", "yaoi",
    "soft-yaoi", "boys-love", "doujinshi", "lemon", "uncensored", "porn",
    "lolicon", "shotacon",
  ]);
  // The API exposes content_rating on the title record and accepts it as a
  // server-side search filter. Listings request "safe" only; the detail gate
  // re-checks it and refuses anything not explicitly "safe" (null = unknown).
  const ALLOWED_RATINGS = new Set(["safe"]);
  // Last line of defence for titles whose tags are missing or wrong.
  const BLOCKED_TITLE_WORDS = /\b(sex|sexy|sexual|sexless|orgasm\w*|porn\w*|erotic\w*|nude|naked|horny|slut\w*|lewd|rape[ds]?|raping|incest\w*|bdsm|fetish\w*|nsfw|r-?18|aphrodisiac|molest\w*|cum|creampie|brothel|courtesan|concubine)\b/i;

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

  function cleanText(value) {
    return decodeEntities(String(value || "").replace(/<[^>]+>/g, " "))
      .replace(/[ \t]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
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
    if (/challenge-platform|cf-turnstile|cf-browser-verification|Just a moment\.\.\./i.test(body)) {
      throw new Error(`${NAME} returned a bot-check page instead of site content.`);
    }
  }

  async function fetchText(url, headers, responseClass, maxBytesHint) {
    if (typeof globalThis.fetchv2 !== "function") {
      throw new Error(`${NAME} requires the fetchv2 bridge.`);
    }
    const cached = getCache.get(url);
    if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.body;
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1200 * (attempt - 1));
      const wait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
      if (wait > 0) await sleep(wait);
      lastRequestAt = Date.now();
      let response = null;
      try {
        response = await globalThis.fetchv2(url, headers, "GET", null, {
          followRedirects: true,
          maxBytesHint: maxBytesHint || 4 * 1024 * 1024,
          responseClass,
        });
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        continue;
      }
      const status = Number(response && response.status);
      const body = await responseText(response);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        if (status === 403 || status === 503) assertNotChallenge(body);
        lastError = new Error(`${NAME} request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) {
        throw new Error(`${NAME} response was dropped: ${response.dropReason || "size policy"}.`);
      }
      if (!body || !body.trim()) {
        lastError = new Error(`${NAME} returned an empty response.`);
        continue;
      }
      assertNotChallenge(body);
      if (getCache.size >= 16) getCache.delete(getCache.keys().next().value);
      getCache.set(url, { at: Date.now(), body });
      return body;
    }
    throw lastError || new Error(`${NAME} request failed.`);
  }

  async function fetchAPI(path, maxBytesHint) {
    const text = await fetchText(`${API_URL}/${path}`, API_HEADERS, "json", maxBytesHint || 4 * 1024 * 1024);
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch (_) {
      throw new Error(`${NAME} API returned a body that is not JSON.`);
    }
    if (!parsed || parsed.success !== true || !parsed.data || typeof parsed.data !== "object") {
      throw new Error(`${NAME} API reported a failure: ${cleanText(parsed && parsed.message) || "unexpected response"}.`);
    }
    return parsed.data;
  }

  const TITLE_ID = /^[A-Za-z0-9]{5,16}$/;

  function titleIDFrom(value) {
    const input = String(value || "").trim();
    const match = input.match(/^(?:https:\/\/mangak\.io)?\/?(?:titles\/)?([A-Za-z0-9]{5,16})(?:-[A-Za-z0-9-]*)?\/?(?:[?#].*)?$/);
    if (!match || !TITLE_ID.test(match[1])) throw new Error(`Invalid ${NAME} title identifier.`);
    return match[1];
  }

  function titleURL(id, slug) {
    const base = `${SITE_URL}/titles/${titleIDFrom(id)}`;
    const cleanSlug = String(slug || "").trim();
    return /^[a-z0-9-]+$/i.test(cleanSlug) ? `${base}-${cleanSlug}` : base;
  }

  function parseChapterRef(value) {
    const input = String(value || "").trim();
    const match = input.match(
      /^(?:https:\/\/mangak\.io)?\/?titles\/([A-Za-z0-9]{5,16})(?:-[^/?#\s]*)?\/([A-Za-z0-9]{5,16})(?:-[^/?#\s]*)?\/?(?:[?#].*)?$/,
    );
    if (!match) throw new Error(`Invalid ${NAME} chapter identifier.`);
    return { titleID: match[1], chapterID: match[2], path: encodeStrict(input.replace(/^https:\/\/mangak\.io/, "").replace(/^\/?/, "/").replace(/[?#].*$/, "")) };
  }

  // Strict RFC 3986: spaces, brackets, non-ASCII etc. are percent-encoded;
  // existing %XX escapes are kept and a stray % becomes %25.
  function encodeStrict(value) {
    return String(value)
      .replace(/%(?![0-9A-Fa-f]{2})/g, "%25")
      .replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/gu, (character) => encodeURIComponent(character))
      .replace(/[\[\]]/g, (c) => (c === "[" ? "%5B" : "%5D"));
  }

  function queryValue(value) {
    return encodeURIComponent(String(value)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  function absoluteURL(value) {
    const input = String(value || "").trim();
    if (!input) return "";
    if (input.startsWith("https://")) return encodeStrict(input);
    if (input.startsWith("//")) return encodeStrict(`https:${input}`);
    if (input.startsWith("/")) return encodeStrict(`${SITE_URL}${input}`);
    return "";
  }

  function genreSlugs(list) {
    const slugs = [];
    (Array.isArray(list) ? list : []).forEach((entry) => {
      const raw = typeof entry === "string" ? entry : entry && (entry.slug || entry.id || entry.name);
      const slug = String(raw || "").trim().toLowerCase().replace(/[\s_]+/g, "-");
      if (slug) slugs.push(slug);
    });
    return slugs;
  }

  function blockedGenre(slugs) {
    return slugs.find((slug) => BLOCKED_GENRES.has(slug)) || "";
  }

  function titleWordsBlocked(record) {
    const names = [record.name, record.alt_name];
    (Array.isArray(record.alt_names) ? record.alt_names : []).forEach((alt) => names.push(alt && alt.name));
    return names.some((name) => BLOCKED_TITLE_WORDS.test(String(name || "")));
  }

  // Listing-level gate (search / discovery): returns a reason string when the
  // title must be hidden, or "" when it may be shown.
  function listingBlockReason(record) {
    if (!record || typeof record !== "object") return "invalid";
    if (record.is_adult !== false) return "adult-flag";
    if (record.cover_censored === true || record.is_uncensored === true || record.is_deleted === true) return "flag";
    if (record.is_published === false) return "unpublished";
    const slugs = genreSlugs(record.genres || record.genre_slugs);
    if (!slugs.length) return "no-genres";
    const genre = blockedGenre(slugs);
    if (genre) return `genre:${genre}`;
    if (titleWordsBlocked(record)) return "title-word";
    return "";
  }

  // Authoritative gate (details / chapters / images).
  function assertTitleAllowed(record) {
    const reason = listingBlockReason(record);
    if (reason) {
      throw new Error(`${NAME} title is not served by this module (${reason}); adult-tagged titles are refused.`);
    }
    const rating = record.content_rating === null || record.content_rating === undefined
      ? ""
      : String(record.content_rating).toLowerCase();
    if (!ALLOWED_RATINGS.has(rating)) {
      throw new Error(`${NAME} title rating is ${rating || "unknown"}; this module only serves titles explicitly rated safe.`);
    }
  }

  async function fetchTitle(id) {
    const titleID = titleIDFrom(id);
    const data = await fetchAPI(`titles/${titleID}`, 6 * 1024 * 1024);
    const title = data.title;
    if (!title || String(title.id) !== titleID) {
      throw new Error(`${NAME} returned a different title than requested.`);
    }
    assertTitleAllowed(title);
    return title;
  }

  function mapListItem(record) {
    const href = titleURL(record.id, record.slug);
    return {
      id: href,
      href,
      title: cleanText(record.name),
      image: absoluteURL(record.cover),
    };
  }

  function mapListResult(data) {
    const rows = Array.isArray(data.items) ? data.items : null;
    if (!rows) throw new Error(`${NAME} listing did not contain items.`);
    const items = [];
    const seen = new Set();
    let malformed = 0;
    rows.forEach((record) => {
      if (!record || !record.id || !record.name || !TITLE_ID.test(String(record.id))) {
        malformed += 1;
        return;
      }
      if (listingBlockReason(record)) return;
      const item = mapListItem(record);
      if (!item.title || seen.has(item.id)) return;
      seen.add(item.id);
      items.push(item);
    });
    if (rows.length && malformed === rows.length) {
      throw new Error(`${NAME} listing rows were not recognised; the API shape changed.`);
    }
    const pagination = data.pagination || {};
    return { items, hasMore: pagination.has_next === true && rows.length > 0 };
  }

  function listPath(query, page) {
    const currentPage = Math.max(1, Number(page) || 1);
    const params = [`limit=${PAGE_SIZE}`, `page=${currentPage}`, "content_rating=safe"];
    // The site's all-time "popular" order is wall-to-wall adult titles, so the
    // Popular feed ranks by the last seven days of views instead.
    if (query === "__feed:popular") params.push("sort=views_7days");
    else if (query === "__feed:latest") params.push("sort=latest");
    else {
      const text = String(query || "").trim().slice(0, 200);
      if (!text) params.push("sort=views_7days");
      else params.unshift(`q=${queryValue(text)}`);
    }
    return `titles/search?${params.join("&")}`;
  }

  function chapterNumber(name) {
    const match = String(name || "").match(/(?:chapter|ch\.?|episode|ep\.?)\s*#?\s*([0-9]+(?:\.[0-9]+)?)/i);
    if (match) return Number(match[1]);
    const bare = String(name || "").match(/^\s*([0-9]+(?:\.[0-9]+)?)\b/);
    return bare ? Number(bare[1]) : null;
  }

  function isoDate(value) {
    const time = Date.parse(String(value || ""));
    return Number.isFinite(time) ? new Date(time).toISOString() : null;
  }

  function namesOf(list) {
    const names = [];
    (Array.isArray(list) ? list : []).forEach((entry) => {
      const name = cleanText(entry && entry.name);
      if (name && !names.includes(name)) names.push(name);
    });
    return names;
  }

  function mapStatus(value) {
    const raw = String(value || "").trim().toLowerCase();
    if (!raw) return "Unknown";
    return raw.charAt(0).toUpperCase() + raw.slice(1);
  }

  async function searchResults(query, page = 1) {
    const data = await fetchAPI(listPath(query, page), 4 * 1024 * 1024);
    return mapListResult(data);
  }

  async function extractDetails(id) {
    const title = await fetchTitle(id);
    const href = titleURL(title.id, title.slug);
    const name = cleanText(title.name);
    if (!name) throw new Error(`${NAME} details did not contain a title.`);
    const authors = namesOf(title.authors);
    const artists = namesOf(title.artists);
    return {
      id: href,
      href,
      url: href,
      title: name,
      description: cleanText(title.summary),
      image: absoluteURL(title.cover),
      authors,
      author: authors.join(", "),
      artists,
      genres: namesOf(title.genres),
      status: mapStatus(title.status),
      contentRating: title.content_rating || null,
    };
  }

  async function extractChapters(id) {
    const title = await fetchTitle(id);
    const data = await fetchAPI(`titles/${title.id}/chapters`, 8 * 1024 * 1024);
    const rows = Array.isArray(data.chapters) ? data.chapters : null;
    if (!rows) throw new Error(`${NAME} chapter list was not recognised.`);
    const chapters = [];
    const seen = new Set();
    rows.forEach((row) => {
      if (!row || !row.id || !row.url) return;
      let ref = null;
      try {
        ref = parseChapterRef(row.url);
      } catch (_) {
        return;
      }
      // Chapters must belong to the selected title.
      if (ref.titleID !== String(title.id) || ref.chapterID !== String(row.id) || seen.has(ref.chapterID)) return;
      seen.add(ref.chapterID);
      const href = `${SITE_URL}${ref.path}`;
      const label = cleanText(row.name) || `Chapter ${row.number || chapters.length + 1}`;
      chapters.push({
        id: href,
        href,
        url: href,
        title: label,
        number: chapterNumber(label),
        releaseDate: isoDate(row.updated_at || row.created_at),
        language: "en",
      });
    });
    if (!chapters.length) throw new Error(`${NAME} returned no chapters for this title.`);
    const declared = Number(title.stats && (title.stats.chapters_count ?? title.stats.chaptersCount));
    // The API returns the whole list in one answer. The title's cached chapter
    // counter occasionally runs a few ahead (deleted chapters), so only a clear
    // shortfall is treated as an incomplete list.
    if (Number.isFinite(declared) && declared > 0) {
      const allowedGap = Math.max(5, Math.ceil(declared * 0.02));
      if (declared - chapters.length > allowedGap) {
        throw new Error(`${NAME} chapter list was incomplete (${chapters.length} of ${declared}).`);
      }
    }
    return chapters;
  }

  function nextData(html) {
    const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!match) throw new Error(`${NAME} chapter page did not contain reader data.`);
    try {
      return JSON.parse(match[1]);
    } catch (_) {
      throw new Error(`${NAME} chapter page reader data was malformed.`);
    }
  }

  async function extractImages(id) {
    const ref = parseChapterRef(id);
    // Authoritative title gate first (content rating is only on the record).
    await fetchTitle(ref.titleID);
    const html = await fetchText(`${SITE_URL}${ref.path}`, PAGE_HEADERS, "html", 6 * 1024 * 1024);
    const props = (nextData(html).props || {}).pageProps || {};
    if (props.chapterError || props.initialError) {
      throw new Error(`${NAME} could not open this chapter.`);
    }
    const chapter = props.initialChapter;
    const manga = props.initialManga;
    if (!chapter || String(chapter.id) !== ref.chapterID) {
      throw new Error(`${NAME} returned a different chapter than requested.`);
    }
    if (!manga || String(manga.id) !== ref.titleID) {
      throw new Error(`${NAME} chapter does not belong to the requested title.`);
    }
    // Re-run the listing gate on the reader's own copy of the title record.
    const reason = listingBlockReason({
      id: manga.id,
      name: manga.name,
      alt_name: manga.altName,
      genres: manga.genres,
      is_adult: manga.isAdult,
      cover_censored: manga.coverCensored,
      is_uncensored: manga.isUncensored,
      is_deleted: manga.isDeleted,
    });
    if (reason) {
      throw new Error(`${NAME} title is not served by this module (${reason}); adult-tagged titles are refused.`);
    }
    const rows = Array.isArray(chapter.pages) ? chapter.pages : [];
    const pages = [];
    rows.forEach((row) => {
      const url = String(typeof row === "string" ? row : row && row.url || "").trim();
      if (/^https:\/\/[^\s"'<>]+$/.test(url)) pages.push({ url: encodeStrict(url), headers: { ...IMAGE_HEADERS } });
    });
    if (!pages.length) throw new Error(`${NAME} chapter returned no readable pages.`);
    if (pages.length !== rows.length) {
      throw new Error(`${NAME} chapter page list was incomplete (${pages.length} of ${rows.length}).`);
    }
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
