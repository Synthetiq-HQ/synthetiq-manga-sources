"use strict";

(() => {
  const NAME = "WEBTOON";
  const BASE_URL = "https://www.webtoons.com";
  const LANG_PATH = "/en";
  const IMAGE_HOSTS = new Set(["webtoon-phinf.pstatic.net", "swebtoon-phinf.pstatic.net"]);
  const DEFAULT_HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: `${BASE_URL}/`,
  };
  // The image CDN answers 403 unless the request carries a webtoons.com Referer.
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    Referer: `${BASE_URL}/`,
  };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_SPACING = 1000;
  const GET_CACHE_TTL = 45_000;
  const INDEX_TTL = 30 * 60 * 1000;
  const INDEX_BUDGET_MS = 20_000;
  const PAGE_SIZE = 30;
  const getCache = new Map();
  let lastRequestAt = 0;
  let catalogue = null;

  // The site's own search page is disallowed by its robots.txt, so search runs
  // over its allowed listings instead: the seven weekday pages plus the
  // completed-series page together list every Original once (8 requests).
  // Genre pages are used only for genre feeds.
  const GENRES = [
    "fantasy", "romance", "action", "drama", "comedy", "slice_of_life", "supernatural", "thriller",
    "super_hero", "sf", "mystery", "horror", "historical", "heartwarming", "sports", "graphic_novel", "tiptoon",
  ];
  const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
  const DAYS = [...WEEKDAYS, "complete"];

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', rsquo: "\u2019", lsquo: "\u2018", mdash: "\u2014", ndash: "\u2013", hellip: "\u2026" };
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
      .replace(/[ \t\r\f\v\u00a0]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }

  function oneLine(value) {
    return stripHTML(value).replace(/\s+/g, " ").trim();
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

  function assertNotChallenge(body) {
    const head = String(body).slice(0, 6000);
    if (
      /<title>\s*(?:Just a moment|Attention Required|Access denied|Checking your browser)/i.test(head)
      || /cf-challenge|challenge-platform|cf-turnstile|id="challenge-form"/i.test(head)
    ) {
      throw new Error(`${NAME} returned a bot-check page instead of content.`);
    }
    if (/member\/login\?|<title>[^<]*(?:Sign in|Log in|Login)\b/i.test(head) && !/_episodeItem|_images|webtoon_list/.test(String(body))) {
      throw new Error(`${NAME} asked for a login instead of showing content.`);
    }
  }

  async function fetchDirect(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${NAME} requires the fetchv2 bridge.`);
    const cacheKey = `GET ${url}`;
    const cached = options.noCache ? null : getCache.get(cacheKey);
    if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.body;
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1200 * (attempt - 1));
      const wait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
      if (wait > 0) await sleep(wait);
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
        lastError = new Error(`${NAME} request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) throw new Error(`${NAME} response was dropped: ${response.dropReason || "size policy"}.`);
      const finalUrl = String((response && response.finalUrl) || "");
      if (finalUrl && !/^https:\/\/www\.webtoons\.com\//i.test(finalUrl)) {
        throw new Error(`${NAME} redirected to an unexpected host.`);
      }
      const body = await responseText(response);
      if (!body) {
        lastError = new Error(`${NAME} returned an empty response.`);
        continue;
      }
      assertNotChallenge(body);
      if (!options.noCache) {
        if (getCache.size >= 12) getCache.delete(getCache.keys().next().value);
        getCache.set(cacheKey, { at: Date.now(), body });
      }
      return body;
    }
    throw lastError || new Error(`${NAME} request failed.`);
  }

  // Strict RFC 3986: spaces, brackets, non-ASCII and other characters outside
  // the unreserved/reserved sets are percent-encoded; existing %XX are kept.
  function encodeStrict(value) {
    return String(value)
      .replace(/%(?![0-9A-Fa-f]{2})/g, "%25")
      .replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/gu, (character) => encodeURIComponent(character)
        .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`));
  }

  function imageURL(value) {
    const input = String(value || "").trim();
    if (!input) return "";
    const url = input.startsWith("//") ? `https:${input}` : input;
    const match = url.match(/^https:\/\/([a-z0-9.-]+)\//i);
    if (!match || !IMAGE_HOSTS.has(match[1].toLowerCase())) return "";
    return encodeStrict(url);
  }

  // Posters/covers are loaded by the app without custom headers: the site's own
  // og:image host (swebtoon-phinf) serves them without a Referer, unlike the
  // page-image host.
  function coverURL(value) {
    const url = imageURL(value);
    return url.replace(/^https:\/\/webtoon-phinf\.pstatic\.net\//i, "https://swebtoon-phinf.pstatic.net/");
  }

  // --- identifiers ------------------------------------------------------------
  // Series:  https://www.webtoons.com/en/<genre>/<slug>/list?title_no=<n>
  // Chapter: https://www.webtoons.com/en/<genre>/<slug>/<episode>/viewer?title_no=<n>&episode_no=<m>
  // Canvas (user-uploaded, no per-title rating) is rejected everywhere.
  const SERIES_RE = /^(?:https:\/\/www\.webtoons\.com)?\/en\/([a-z0-9][a-z0-9_-]*)\/([a-z0-9][a-z0-9_-]*)\/list\?title_no=(\d{1,9})(?:&[^#]*)?(?:#.*)?$/i;
  const CHAPTER_RE = /^(?:https:\/\/www\.webtoons\.com)?\/en\/([a-z0-9][a-z0-9_-]*)\/([a-z0-9][a-z0-9_-]*)\/([A-Za-z0-9][A-Za-z0-9._~%-]*)\/viewer\?title_no=(\d{1,9})&episode_no=(\d{1,6})(?:&[^#]*)?(?:#.*)?$/i;

  function seriesURL(genre, slug, titleNo) {
    return `${BASE_URL}${LANG_PATH}/${genre.toLowerCase()}/${slug.toLowerCase()}/list?title_no=${titleNo}`;
  }

  function normalizedSeriesURL(value) {
    const match = String(value || "").trim().match(SERIES_RE);
    if (!match || match[1].toLowerCase() === "canvas" || match[1].toLowerCase() === "challenge") {
      throw new Error(`Invalid ${NAME} series identifier.`);
    }
    return { url: seriesURL(match[1], match[2], match[3]), genre: match[1].toLowerCase(), slug: match[2].toLowerCase(), titleNo: match[3] };
  }

  function normalizedChapterURL(value) {
    const match = String(value || "").trim().match(CHAPTER_RE);
    if (!match || match[1].toLowerCase() === "canvas" || match[1].toLowerCase() === "challenge") {
      throw new Error(`Invalid ${NAME} chapter identifier.`);
    }
    return {
      url: `${BASE_URL}${LANG_PATH}/${match[1].toLowerCase()}/${match[2].toLowerCase()}/${match[3]}/viewer?title_no=${match[4]}&episode_no=${match[5]}`,
      genre: match[1].toLowerCase(),
      slug: match[2].toLowerCase(),
      titleNo: match[4],
      episodeNo: match[5],
    };
  }

  // --- content gate -----------------------------------------------------------
  // Mature-rated series are excluded everywhere (listings, search, details,
  // chapters, images). Fail closed: a title is shown only when the site says,
  // in a machine-readable flag, that it is NOT mature / unsuitable for
  // children. A missing, unreadable or "true" flag hides the title. Canvas
  // titles carry no per-title rating, so Canvas is not offered at all.
  const BLOCKED_NAME = /adult|mature|smut|ecchi|doujin|hentai|erotic|porn|r-?18|nsfw|sexual|yaoi|yuri|boys.?love|girls.?love|\bbl\b|\bgl\b|lemon|loli|shota/i;

  function flagValues(html, name) {
    const values = [];
    const pattern = new RegExp(`\\b${name}\\s*:\\s*(true|false)\\b`, "gi");
    let match;
    while ((match = pattern.exec(html)) !== null) values.push(match[1].toLowerCase());
    return values;
  }

  function allFalse(values) {
    return values.length > 0 && values.every((value) => value === "false");
  }

  function refuse(reason) {
    return new Error(`${NAME} title is not available in this module (mature/unrated content is excluded: ${reason}).`);
  }

  // Details page: all three rating flags must be present and false.
  function assertSeriesPageSafe(html, genreName) {
    if (!allFalse(flagValues(html, "unsuitableForChildren"))) throw refuse("it is flagged unsuitable for children or the flag is missing");
    if (!allFalse(flagValues(html, "isMatureTitle"))) throw refuse("it is rated Mature or the rating is missing");
    if (!allFalse(flagValues(html, "isChallenge"))) throw refuse("it is not an official Original");
    if (genreName && BLOCKED_NAME.test(genreName)) throw refuse(`its genre is "${genreName}"`);
  }

  // Reader page: same flags from the viewer's own state.
  function assertViewerSafe(html, titleNo) {
    const param = html.match(/viewerParam\s*:\s*\{([\s\S]*?)\}/);
    if (!param) throw refuse("the viewer rating could not be read");
    const owner = param[1].match(/titleNo\s*:\s*"?(\d+)"?/);
    if (!owner || owner[1] !== String(titleNo)) throw new Error(`${NAME} viewer did not identify the selected title.`);
    if (!allFalse(flagValues(param[1], "isMatureTitle"))) throw refuse("it is rated Mature or the rating is missing");
    if (!allFalse(flagValues(param[1], "isChallenge"))) throw refuse("it is not an official Original");
    if (!allFalse(flagValues(html, "unsuitableForChildren"))) throw refuse("it is flagged unsuitable for children or the flag is missing");
    if (!allFalse(flagValues(html, "isMatureTitle"))) throw refuse("it is rated Mature or the rating is missing");
    const genre = (param[1].match(/representGenre\s*:\s*['"]([A-Za-z_ -]+)['"]/) || [])[1] || "";
    if (genre && BLOCKED_NAME.test(genre)) throw refuse(`its genre is "${genre}"`);
  }

  // --- listing cards ------------------------------------------------------------
  // Cards on genre, ranking and day pages: <a href=".../list?title_no=N"> with a
  // data-title-unsuitable-for-children flag. Cards whose flag is not exactly
  // "false" are dropped (counted in `hidden`).
  function parseCards(html) {
    const items = [];
    let hidden = 0;
    let unreadable = 0;
    const seen = new Set();
    const pattern = /<a\b([^>]*\bhref=(["'])(https:\/\/www\.webtoons\.com\/en\/[^"'?]+\/list\?title_no=\d+)\2[^>]*)>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = pattern.exec(html)) !== null) {
      let ref;
      try { ref = normalizedSeriesURL(decodeEntities(match[3])); } catch (_) { continue; }
      if (seen.has(ref.titleNo)) continue;
      const body = match[4];
      const flag = (match[0].match(/data-title-unsuitable-for-children=(["'])(true|false)\1/i) || [])[2];
      const title = oneLine((body.match(/<strong\b[^>]*class=(["'])[^"']*\btitle\b[^"']*\1[^>]*>([\s\S]*?)<\/strong>/i) || [])[2] || "");
      if (!title) continue;
      seen.add(ref.titleNo);
      if (flag !== "false") {
        if (flag === "true") hidden += 1; else unreadable += 1;
        continue;
      }
      const genreName = oneLine((body.match(/<div\b[^>]*class=(["'])genre\1[^>]*>([\s\S]*?)<\/div>/i) || [])[2] || "")
        || attribute(match[1], "data-genre").replace(/_/g, " ");
      if (genreName && BLOCKED_NAME.test(genreName)) { hidden += 1; continue; }
      const author = oneLine((body.match(/<div\b[^>]*class=(["'])author\1[^>]*>([\s\S]*?)<\/div>/i) || [])[2] || "");
      const image = coverURL(attribute((body.match(/<img\b[^>]*>/i) || [""])[0], "src"));
      items.push({ id: ref.url, href: ref.url, title, image, author, genre: genreName, titleNo: ref.titleNo });
    }
    return { items, hidden, unreadable };
  }

  function publicCard(item) {
    return { id: item.id, href: item.href, title: item.title, image: item.image };
  }

  // --- catalogue index (search) -------------------------------------------------
  function normalizeText(value) {
    return String(value || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  }

  function freshCatalogue() {
    return { at: Date.now(), loaded: new Set(), items: new Map(), hidden: 0, complete: false };
  }

  async function ensureCatalogue(deadlineMs) {
    if (!catalogue || (catalogue.complete && Date.now() - catalogue.at > INDEX_TTL)) catalogue = freshCatalogue();
    const state = catalogue;
    const started = Date.now();
    let loadedThisCall = 0;
    for (const day of DAYS) {
      if (state.loaded.has(day)) continue;
      if (loadedThisCall > 0 && Date.now() - started > deadlineMs) break;
      const html = await fetchDirect(`${BASE_URL}${LANG_PATH}/originals/${day}`, { maxBytesHint: 6 * 1024 * 1024, noCache: true });
      if (!/webtoon_list/.test(html) || !/data-title-unsuitable-for-children=/.test(html)) {
        throw new Error(`${NAME} listing was not recognised; refusing to list unfiltered titles.`);
      }
      const parsed = parseCards(html);
      if (parsed.unreadable && !parsed.items.length) {
        throw new Error(`${NAME} content ratings could not be read; refusing to list unfiltered titles.`);
      }
      state.hidden += parsed.hidden + parsed.unreadable;
      for (const item of parsed.items) if (!state.items.has(item.titleNo)) state.items.set(item.titleNo, item);
      state.loaded.add(day);
      loadedThisCall += 1;
    }
    state.complete = DAYS.every((day) => state.loaded.has(day));
    if (state.complete && !state.items.size) throw new Error(`${NAME} catalogue was empty.`);
    return state;
  }

  function scoreMatch(item, tokens, phrase) {
    const title = normalizeText(item.title);
    const author = normalizeText(item.author);
    const haystack = `${title} ${author}`;
    if (!tokens.every((token) => haystack.includes(token))) return 0;
    if (title === phrase) return 6;
    if (title.startsWith(phrase)) return 5;
    if (` ${title}`.includes(` ${phrase}`)) return 4;
    if (title.includes(phrase)) return 3;
    if (tokens.every((token) => title.includes(token))) return 2;
    return 1;
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const text = String(query || "").trim().slice(0, 100);
    const phrase = normalizeText(text);
    if (!phrase) return { items: [], hasMore: false };
    const tokens = phrase.split(" ").filter(Boolean);
    const state = await ensureCatalogue(INDEX_BUDGET_MS);
    const scored = [];
    let order = 0;
    for (const item of state.items.values()) {
      const score = scoreMatch(item, tokens, phrase);
      if (score) scored.push({ item, score, order, length: item.title.length });
      order += 1;
    }
    scored.sort((a, b) => b.score - a.score || a.length - b.length || a.order - b.order);
    const start = (currentPage - 1) * PAGE_SIZE;
    const slice = scored.slice(start, start + PAGE_SIZE).map((entry) => publicCard(entry.item));
    return { items: slice, hasMore: scored.length > start + PAGE_SIZE };
  }

  // --- details ------------------------------------------------------------------
  function parseDetailsHTML(html, ref) {
    const title = oneLine((html.match(/<h1\b[^>]*class=(["'])[^"']*\bsubj\b[^"']*\1[^>]*>([\s\S]*?)<\/h1>/i) || [])[2] || "");
    if (!title) throw new Error(`${NAME} details did not contain a title.`);
    const genre = oneLine((html.match(/<h2\b[^>]*class=(["'])[^"']*\bgenre\b[^"']*\1[^>]*>([\s\S]*?)<\/h2>/i) || [])[2] || "");
    const authorBlock = (html.match(/<div\b[^>]*class=(["'])author_area\1[^>]*>([\s\S]*?)<\/div>/i) || [])[2] || "";
    const authorLinks = Array.from(authorBlock.matchAll(/<a\b[^>]*class=(["'])[^"']*\bauthor\b[^"']*\1[^>]*>([\s\S]*?)<\/a>/gi)).map((entry) => oneLine(entry[2])).filter(Boolean);
    const authors = authorLinks.length
      ? authorLinks
      : stripHTML(authorBlock.replace(/<button\b[\s\S]*?<\/button>/gi, " ")).split(/\s*\/\s*|\n+/).map((entry) => entry.trim()).filter(Boolean);
    const description = stripHTML((html.match(/<p\b[^>]*class=(["'])summary\1[^>]*>([\s\S]*?)<\/p>/i) || [])[2] || "")
      || stripHTML(decodeEntities((html.match(/property="og:description"\s+content="([^"]*)"/i) || [])[1] || ""));
    const image = coverURL(decodeEntities((html.match(/property="og:image"\s+content="([^"]+)"/i) || [])[1] || ""));
    const dayInfo = stripHTML((html.match(/<p\b[^>]*class=(["'])day_info\1[^>]*>([\s\S]*?)<\/p>/i) || [])[2] || "");
    const status = /completed/i.test(dayInfo) ? "Completed" : (dayInfo ? "Ongoing" : "Unknown");
    return {
      id: ref.url,
      href: ref.url,
      url: ref.url,
      title,
      description,
      image,
      authors,
      author: authors.join(", "),
      genres: genre ? [genre] : [],
      status,
      schedule: dayInfo,
    };
  }

  async function loadSeries(id) {
    const ref = normalizedSeriesURL(id);
    const html = await fetchDirect(ref.url, { maxBytesHint: 4 * 1024 * 1024 });
    const owner = html.match(/titleNo\s*:\s*"?(\d+)"?/);
    if (!owner || owner[1] !== ref.titleNo) throw new Error(`${NAME} page did not match the requested series.`);
    const info = parseDetailsHTML(html, ref);
    assertSeriesPageSafe(html, info.genres[0]);
    return { ref, html, info };
  }

  async function extractDetails(id) {
    const { info } = await loadSeries(id);
    return info;
  }

  // --- chapters -----------------------------------------------------------------
  const LOCK_MARKER = /class=(["'])[^"']*(?:lock|paid|coin|pass|rental|ticket)[^"']*\1/i;

  function isoDate(text) {
    const match = String(text || "").match(/^([A-Za-z]{3})[a-z]*\s+(\d{1,2}),\s*(\d{4})$/);
    if (!match) return null;
    const month = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(match[1].toLowerCase());
    if (month < 0) return null;
    return `${match[3]}-${String(month + 1).padStart(2, "0")}-${String(match[2]).padStart(2, "0")}`;
  }

  function episodeRefFor(ref, href, number) {
    try {
      const chapter = normalizedChapterURL(decodeEntities(href));
      if (chapter.titleNo === ref.titleNo && chapter.episodeNo === String(number)) return chapter;
    } catch (_) { /* fall through */ }
    return null;
  }

  // Items of the episode-list page (newest first, ~9 per page).
  function parseListItems(html, ref) {
    const out = new Map();
    const pattern = /<li\b[^>]*class=(["'])[^"']*\b_episodeItem\b[^"']*\1[^>]*data-episode-no=(["'])(\d+)\2[^>]*>([\s\S]*?)<\/li>/gi;
    let match;
    while ((match = pattern.exec(html)) !== null) {
      const number = Number(match[3]);
      const body = match[4];
      if (LOCK_MARKER.test(body) || LOCK_MARKER.test(match[0].slice(0, match[0].indexOf(">") + 1))) { out.set(number, { locked: true }); continue; }
      const href = (body.match(/<a\b[^>]*href=(["'])([^"']+)\1/i) || [])[2] || "";
      const chapter = episodeRefFor(ref, href, number);
      if (!chapter) continue;
      const title = oneLine((body.match(/<span\b[^>]*class=(["'])subj\1[^>]*>([\s\S]*?)<\/span>\s*(?:<span\b[^>]*class=(["'])manage_blank|<span\b[^>]*class=(["'])date)/i) || [])[2] || "")
        || oneLine((body.match(/<span\b[^>]*class=(["'])subj\1[^>]*>([\s\S]*?)<\/span>/i) || [])[2] || "");
      const date = stripHTML((body.match(/<span\b[^>]*class=(["'])date\1[^>]*>([\s\S]*?)<\/span>/i) || [])[2] || "");
      out.set(number, { locked: false, chapter, title, releaseDate: isoDate(date) });
    }
    return out;
  }

  // The viewer carries the whole series' episode strip with titles and links.
  function parseViewerStrip(html, ref) {
    const out = new Map();
    const pattern = /<li\b[^>]*\bdata-episode-no=(["'])(\d+)\1[^>]*>\s*<a\b[^>]*href=(["'])([^"']+)\3[^>]*>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = pattern.exec(html)) !== null) {
      const number = Number(match[2]);
      const chapter = episodeRefFor(ref, match[4], number);
      if (!chapter) continue;
      if (LOCK_MARKER.test(match[5])) { out.set(number, { locked: true }); continue; }
      const title = oneLine((match[5].match(/<span\b[^>]*class=(["'])subj\1[^>]*>([\s\S]*?)<\/span>/i) || [])[2] || "");
      out.set(number, { locked: false, chapter, title });
    }
    return out;
  }

  function serviceEpisodes(html) {
    const match = html.match(/serviceEpisodeNoList\s*:\s*\[([\d,\s]*)\]/);
    if (!match) return [];
    return match[1].split(",").map((entry) => Number(entry.trim())).filter((value) => Number.isInteger(value) && value > 0);
  }

  async function extractChapters(id) {
    const { ref, html } = await loadSeries(id);
    const served = serviceEpisodes(html);
    const listed = parseListItems(html, ref);
    const numbers = served.length ? Array.from(new Set(served)) : Array.from(listed.keys());
    if (!numbers.length) throw new Error(`${NAME} returned no free episodes for this series.`);
    const declared = Number(((html.match(/<span\b[^>]*class=(["'])episode_count\1[^>]*>\s*([\d,]+)/i) || [])[2] || "0").replace(/,/g, "")) || 0;
    // One list page shows only the newest episodes; the reader's episode strip
    // lists the whole series with titles in a single request.
    let strip = new Map();
    const missing = numbers.filter((number) => !listed.has(number));
    if (missing.length) {
      const first = Math.min(...numbers);
      const seed = listed.get(first) && listed.get(first).chapter
        ? listed.get(first).chapter
        : { url: `${BASE_URL}${LANG_PATH}/${ref.genre}/${ref.slug}/episode-${first}/viewer?title_no=${ref.titleNo}&episode_no=${first}` };
      const viewer = await fetchDirect(seed.url, { maxBytesHint: 8 * 1024 * 1024 });
      assertViewerSafe(viewer, ref.titleNo);
      strip = parseViewerStrip(viewer, ref);
    }
    const chapters = [];
    for (const number of numbers) {
      const entry = listed.get(number) || strip.get(number);
      if (entry && entry.locked) continue;
      const chapter = (entry && entry.chapter) || {
        url: `${BASE_URL}${LANG_PATH}/${ref.genre}/${ref.slug}/episode-${number}/viewer?title_no=${ref.titleNo}&episode_no=${number}`,
      };
      const title = (entry && entry.title) || `Episode ${number}`;
      chapters.push({
        id: chapter.url,
        href: chapter.url,
        url: chapter.url,
        title,
        number,
        releaseDate: (entry && entry.releaseDate) || null,
        language: "en",
      });
    }
    chapters.sort((a, b) => b.number - a.number);
    if (!chapters.length) throw new Error(`${NAME} returned no free episodes for this series.`);
    if (declared && chapters.length < Math.min(declared, numbers.length) * 0.5) {
      throw new Error(`${NAME} episode list looked incomplete.`);
    }
    return chapters;
  }

  // --- images -------------------------------------------------------------------
  function parseImagesHTML(html) {
    const pages = [];
    const seen = new Set();
    const pattern = /<img\b[^>]*>/gi;
    let match;
    while ((match = pattern.exec(html)) !== null) {
      const tag = match[0];
      if (!/\b_images\b/.test(attribute(tag, "class"))) continue;
      const url = imageURL(attribute(tag, "data-url"));
      if (!url || seen.has(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { ...IMAGE_HEADERS } });
    }
    return pages;
  }

  async function extractImages(id) {
    const ref = normalizedChapterURL(id);
    const html = await fetchDirect(ref.url, { maxBytesHint: 8 * 1024 * 1024 });
    const episode = html.match(/viewerParam\s*:\s*\{[\s\S]*?episodeNo\s*:\s*"?(\d+)"?/);
    if (!episode || episode[1] !== ref.episodeNo) throw new Error(`${NAME} viewer did not match the requested episode.`);
    assertViewerSafe(html, ref.titleNo);
    const pages = parseImagesHTML(html);
    if (!pages.length) throw new Error(`${NAME} episode returned no readable pages (it may be locked or app-only).`);
    return pages;
  }

  // --- discovery ----------------------------------------------------------------
  async function listingPage(path) {
    const html = await fetchDirect(`${BASE_URL}${LANG_PATH}${path}`, { maxBytesHint: 6 * 1024 * 1024 });
    if (!/webtoon_list/.test(html) || !/data-title-unsuitable-for-children/.test(html)) {
      throw new Error(`${NAME} listing was not recognised; refusing to list unfiltered titles.`);
    }
    const parsed = parseCards(html);
    if (!parsed.items.length && parsed.unreadable) throw new Error(`${NAME} content ratings could not be read.`);
    return parsed.items.map(publicCard);
  }

  function feedPath(feedID) {
    const feed = String(feedID || "popular").toLowerCase();
    if (feed === "popular") return { path: "/ranking/popular", paged: false };
    if (feed === "trending") return { path: "/ranking/trending", paged: false };
    if (feed === "latest" || feed === "today") {
      return { path: `/originals/${WEEKDAYS[(new Date().getUTCDay() + 6) % 7]}?sortOrder=UPDATE`, paged: false };
    }
    if (DAYS.includes(feed)) return { path: `/originals/${feed}?sortOrder=UPDATE`, paged: false };
    const genre = feed.replace(/^genre-/, "");
    if (GENRES.includes(genre)) return { path: `/genres/${genre}?sortOrder=MANA`, paged: true };
    return { path: "/ranking/popular", paged: false };
  }

  async function discoveryFeed(feedID, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const target = feedPath(feedID);
    if (!target.paged && currentPage > 1) return { items: [], hasMore: false };
    const items = await listingPage(target.path);
    if (!target.paged) {
      if (!items.length) throw new Error(`${NAME} listing returned no titles.`);
      return { items, hasMore: false };
    }
    const start = (currentPage - 1) * PAGE_SIZE;
    return { items: items.slice(start, start + PAGE_SIZE), hasMore: items.length > start + PAGE_SIZE };
  }

  async function discoveryHome() {
    const popular = await discoveryFeed("popular", 1);
    const trending = await discoveryFeed("trending", 1);
    const latest = await discoveryFeed("latest", 1);
    return {
      sections: [
        { id: "popular", title: "Popular", items: popular.items },
        { id: "trending", title: "Trending", items: trending.items },
        { id: "latest", title: "Updated Today", items: latest.items },
      ],
    };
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
