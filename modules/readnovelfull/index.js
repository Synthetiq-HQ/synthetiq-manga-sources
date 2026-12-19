"use strict";

(() => {
  const BASE_URL = "https://readnovelfull.com";
  const NAME = "ReadNovelFull";
  const MAX_TEXT_BYTES = 4 * 1024 * 1024;
  const DEFAULT_HEADERS = {
    Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: `${BASE_URL}/`,
  };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const REQUEST_INTERVAL_MS = 350;
  const MAX_CACHED_RESPONSES = 40;
  const VERIFY_CONCURRENCY = 4;
  const MIN_CHAPTER_CHARS = 200;
  const FEEDS = {
    popular: "/novel-list/most-popular-novel",
    latest: "/novel-list/latest-release-novel",
    hot: "/novel-list/hot-novel",
    completed: "/novel-list/completed-novel",
  };
  // Fail-closed adult exclusion. The site mixes adult fiction into every
  // listing and cards carry no genres, so a title is shown only after its
  // detail page has been read and every genre is known to be acceptable.
  const UNSAFE_GENRES = new Set([
    "adult", "ecchi", "erotica", "harem", "hentai", "lemon", "mature", "nsfw", "porn",
    "r-18", "r18", "sexual content", "smut", "yaoi", "yuri", "shounen ai", "shoujo ai", "18+",
  ]);
  const UNSAFE_WORDS = /\b(?:milfs?|lust(?:ful)?|erotic\w*|sex\w*|porn\w*|hentai|nsfw|r-?18|18\+|harems?|seduc\w*|naughty|orgasm\w*|bdsm|fetish\w*|aphrodisiac\w*|incest\w*|cuck\w*)\b/i;
  const responseCache = new Map();
  const safetyCache = new Map();
  const chapterCache = new Map();
  const directoryOwners = new Map();
  let nextRequestAt = 0;

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', rsquo: "\u2019", lsquo: "\u2018", ldquo: "\u201c", rdquo: "\u201d", hellip: "\u2026", mdash: "\u2014", ndash: "\u2013" };
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeCodePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_, decimal) => safeCodePoint(parseInt(decimal, 10)))
      .replace(/&([a-z]+);/gi, (match, name) => named[name.toLowerCase()] || match);
  }

  function safeCodePoint(code) {
    return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  }

  function stripHTML(value) {
    return decodeEntities(
      String(value || "")
        .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
        .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
        .replace(/<br\s*\/?\s*>/gi, "\n")
        .replace(/<[^>]+>/g, " "),
    )
      .replace(/[ \t\u00a0]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }

  function attribute(tag, name) {
    const match = String(tag || "").match(new RegExp(`\\b${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, "i"));
    return match ? decodeEntities(match[2].trim()) : "";
  }

  function absoluteURL(value) {
    const input = String(value || "").trim();
    if (!input) return "";
    try {
      const url = new URL(input, BASE_URL);
      if (url.protocol !== "https:" || (url.hostname !== "readnovelfull.com" && !url.hostname.endsWith(".readnovelfull.com"))) return "";
      return url.toString();
    } catch (_) {
      return "";
    }
  }

  function normalizeSlug(value) {
    const input = String(value || "").trim();
    const match = input.match(/^(?:https:\/\/readnovelfull\.com)?\/?([a-z0-9][a-z0-9-]{0,199})\.html\/?$/i);
    const slug = match ? match[1] : input.replace(/^\/+|\/+$/g, "");
    if (!/^[a-z0-9][a-z0-9-]{0,199}$/i.test(slug)) throw new Error(`Invalid ${NAME} book identifier.`);
    return slug.toLowerCase();
  }

  // Titles whose site slug ends in a version suffix ("-v1") serve their chapters
  // from the unversioned directory, so a chapter id may carry that directory.
  function chapterDirectories(slug) {
    return new Set([slug, slug.replace(/-v[0-9]{1,3}$/, "")]);
  }

  function chapterReference(value) {
    const input = String(value || "").trim();
    const match = input.match(/^(?:https:\/\/readnovelfull\.com\/)?\/?([a-z0-9][a-z0-9-]{0,199})\/(?:([a-z0-9][a-z0-9-]{0,199})\/)?(chapter-[a-z0-9][a-z0-9-]{0,299})(?:\.html)?\/?$/i);
    if (!match) throw new Error(`Invalid ${NAME} chapter identifier.`);
    const chapter = match[3].toLowerCase();
    if (match[2] === undefined) {
      const directory = match[1].toLowerCase();
      return { slug: directoryOwners.get(directory) || directory, directory, chapter };
    }
    const slug = match[1].toLowerCase();
    const directory = match[2].toLowerCase();
    if (!chapterDirectories(slug).has(directory)) throw new Error(`Invalid ${NAME} chapter identifier.`);
    return { slug, directory, chapter };
  }

  function isChallengePage(body) {
    const page = String(body || "").toLowerCase();
    const head = page.match(/<head\b[\s\S]*?<\/head>/i)?.[0] || page.slice(0, 16 * 1024);
    return /<title\b[^>]*>[\s\S]*?(?:just a moment|attention required|checking your browser|access denied)/i.test(head)
      || /cf-chl-|cf-turnstile|challenge-platform|verify you are human/i.test(head);
  }

  async function responseText(response) {
    if (!response) return "";
    if (typeof response.text === "function") {
      const body = await response.text();
      if (typeof body === "string") return body;
    }
    return typeof response.body === "string" ? response.body : "";
  }

  async function waitForRequestSlot() {
    const now = Date.now();
    const delay = Math.max(0, nextRequestAt - now);
    nextRequestAt = Math.max(nextRequestAt, now) + REQUEST_INTERVAL_MS;
    if (delay > 0) await sleep(delay);
  }

  function cachedResponse(url) {
    if (!responseCache.has(url)) return "";
    const value = responseCache.get(url);
    responseCache.delete(url);
    responseCache.set(url, value);
    return value;
  }

  function cacheResponse(url, body) {
    if (responseCache.has(url)) responseCache.delete(url);
    responseCache.set(url, body);
    while (responseCache.size > MAX_CACHED_RESPONSES) responseCache.delete(responseCache.keys().next().value);
  }

  async function request(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${NAME} requires the fetchv2 bridge.`);
    if (options.cacheable) {
      const cached = cachedResponse(url);
      if (cached) return cached;
    }
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1200 * attempt);
      try {
        await waitForRequestSlot();
        const response = await globalThis.fetchv2(
          url,
          { ...DEFAULT_HEADERS, ...(options.headers || {}) },
          "GET",
          null,
          { followRedirects: true, maxBytesHint: options.maxBytesHint || 2 * 1024 * 1024, responseClass: "html" },
        );
        const status = Number(response && response.status);
        if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
          lastError = new Error(`${NAME} request failed with HTTP ${status || "error"}.`);
          if (!RETRYABLE_STATUS.has(status)) break;
          continue;
        }
        if (response.bodyDropped) throw new Error(`${NAME} response exceeded the app size limit.`);
        const body = await responseText(response);
        if (!body) throw new Error(`${NAME} returned an empty response.`);
        if (isChallengePage(body)) throw new Error(`${NAME} requires browser verification.`);
        if (options.cacheable) cacheResponse(url, body);
        return body;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
      }
    }
    throw lastError || new Error(`${NAME} request failed.`);
  }

  function coverURL(value) {
    return absoluteURL(String(value || "").replace(/\/thumb\/t-\d+x\d+\//, "/thumb/t-300x439/"));
  }

  function hasUnsafeGenre(genres) {
    if (!genres.length) return true;
    return genres.some((genre) => UNSAFE_GENRES.has(String(genre || "").trim().toLowerCase()));
  }

  function hasUnsafeTitle(title) {
    return UNSAFE_WORDS.test(String(title || ""));
  }

  function parseCatalogue(html) {
    const items = [];
    const seen = new Set();
    for (const card of String(html || "").split(/<div class="row">/i).slice(1)) {
      const link = card.match(/<h3\b[^>]*class=(['"])[^'"]*\bnovel-title\b[^'"]*\1[^>]*>\s*<a\b[^>]*href=(['"])\/([a-z0-9][a-z0-9-]*)\.html\2[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      const slug = link[3].toLowerCase();
      if (seen.has(slug)) continue;
      const title = decodeEntities(attribute(link[0], "title") || stripHTML(link[4])).trim();
      if (!title) continue;
      const image = attribute(card.match(/<img\b[^>]*>/i)?.[0], "data-src") || attribute(card.match(/<img\b[^>]*>/i)?.[0], "src");
      const author = stripHTML(card.match(/<span class="author">([\s\S]*?)<\/span>\s*(?:<\/div>|<span)/i)?.[1]);
      const item = { id: slug, href: `${BASE_URL}/${slug}.html`, title, image: coverURL(image) };
      if (author) item.author = author;
      seen.add(slug);
      items.push(item);
    }
    return items;
  }

  function hasNextPage(html) {
    return /<link\b[^>]*\brel=(['"])next\1/i.test(String(html || "")) || /<li class="next"><a\b/i.test(String(html || ""));
  }

  function parseDetails(html, slug) {
    const body = String(html || "");
    const title = decodeEntities(attribute(body.match(/<meta\b[^>]*name=(['"])og:title\1[^>]*>/i)?.[0], "content"))
      || stripHTML(body.match(/<h3 class="title" itemprop="name">([\s\S]*?)<\/h3>/i)?.[1]);
    const metaGenres = [...body.matchAll(/itemprop="genre"\s+content="[^"]*\/genres\/([^"]+)"/gi)].map((m) => decodeURIComponentSafe(m[1]).replace(/\+/g, " "));
    const infoRegion = body.match(/<ul class="info info-meta">[\s\S]*?<\/ul>/i)?.[0] || "";
    const genreRegion = infoRegion.match(/<h3>Genre:<\/h3>([\s\S]*?)<\/li>/i)?.[1] || "";
    const listedGenres = [...genreRegion.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => stripHTML(m[1]));
    const genres = [...new Set([...listedGenres, ...metaGenres.map((g) => g.replace(/\b\w/g, (c) => c.toUpperCase()))])].filter(Boolean);
    const authorRegion = infoRegion.match(/<h3>Author:<\/h3>([\s\S]*?)<\/li>/i)?.[1] || "";
    const author = [...authorRegion.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => stripHTML(m[1])).filter(Boolean).join(", ");
    const status = stripHTML(infoRegion.match(/<h3>Status:<\/h3>([\s\S]*?)<\/li>/i)?.[1]);
    const description = stripHTML((body.match(/<div class="desc-text" itemprop="description">([\s\S]*?)<\/div>/i)?.[1] || "").replace(/<\/p>/gi, "\n"));
    const image = attribute(body.match(/<meta\b[^>]*name=(['"])og:image\1[^>]*>/i)?.[0], "content");
    const novelId = body.match(/\bdata-novel-id="([0-9]{1,12})"/i)?.[1] || "";
    const badge = Number((body.match(/Chapter List\s*<span class="badge[^"]*">\s*([0-9,]+)\s*<\/span>/i)?.[1] || "").replace(/,/g, ""));
    const details = { id: slug, href: `${BASE_URL}/${slug}.html`, title, author, status, image: coverURL(image), description, genres };
    if (Number.isFinite(badge) && badge > 0) details.chapterCount = badge;
    return { details, novelId, genres };
  }

  function decodeURIComponentSafe(value) {
    try { return decodeURIComponent(value); } catch (_) { return String(value || ""); }
  }

  // Reads the detail page once per title and caches the verdict. Any failure to
  // read genres counts as unsafe (fail closed).
  async function loadTitle(slug) {
    if (safetyCache.has(slug)) return safetyCache.get(slug);
    const load = (async () => {
      const html = await request(`${BASE_URL}/${slug}.html`, { cacheable: false, maxBytesHint: 3 * 1024 * 1024 });
      const parsed = parseDetails(html, slug);
      if (!parsed.details.title) throw new Error(`${NAME} title page could not be read.`);
      const unsafe = hasUnsafeGenre(parsed.genres) || hasUnsafeTitle(parsed.details.title);
      return { unsafe, ...parsed };
    })();
    safetyCache.set(slug, load);
    load.catch(() => safetyCache.delete(slug));
    while (safetyCache.size > 200) safetyCache.delete(safetyCache.keys().next().value);
    return load;
  }

  async function assertSafe(slug) {
    const title = await loadTitle(slug);
    if (title.unsafe) throw new Error(`${NAME} title is unavailable under the module safety filter.`);
    return title;
  }

  async function filterSafe(items) {
    const candidates = items.filter((item) => !hasUnsafeTitle(item.title));
    const verdicts = new Array(candidates.length).fill(false);
    let cursor = 0;
    async function worker() {
      while (cursor < candidates.length) {
        const index = cursor;
        cursor += 1;
        try {
          verdicts[index] = !(await loadTitle(candidates[index].id)).unsafe;
        } catch (_) {
          verdicts[index] = false;
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(VERIFY_CONCURRENCY, candidates.length) }, worker));
    return candidates.filter((_, index) => verdicts[index]);
  }

  async function cataloguePage(path, page) {
    const separator = path.includes("?") ? "&" : "?";
    const html = await request(`${BASE_URL}${path}${page > 1 ? `${separator}page=${page}` : ""}`, { cacheable: true });
    const raw = parseCatalogue(html);
    if (!raw.length && !/class="header-list"/i.test(html)) throw new Error(`${NAME} listing could not be read.`);
    return { items: await filterSafe(raw), hasMore: hasNextPage(html) };
  }

  async function searchResults(query, page = 1) {
    const text = String(query || "").trim();
    const requestedPage = Math.max(1, Number(page) || 1);
    if (!text || text.startsWith("__feed:")) {
      const feed = text.slice("__feed:".length);
      return cataloguePage(FEEDS[feed] || FEEDS.popular, requestedPage);
    }
    if (hasUnsafeTitle(text)) return { items: [], hasMore: false };
    return cataloguePage(`/novel-list/search?keyword=${encodeURIComponent(text.slice(0, 160))}`, requestedPage);
  }

  async function extractDetails(id) {
    const slug = normalizeSlug(id);
    return (await assertSafe(slug)).details;
  }

  function chaptersFromHTML(html, slug) {
    const chapters = [];
    const seen = new Set();
    const directories = chapterDirectories(slug);
    for (const match of String(html || "").matchAll(/<a\b[^>]*href=(['"])(\/([a-z0-9-]+)\/(chapter-[a-z0-9-]+)\.html)\1[^>]*>([\s\S]*?)<\/a>/gi)) {
      const directory = match[3].toLowerCase();
      if (!directories.has(directory)) continue;
      const chapter = match[4].toLowerCase();
      if (seen.has(chapter)) continue;
      seen.add(chapter);
      const number = Number(chapter.match(/^chapter-([0-9]+)/)?.[1]);
      const title = decodeEntities(attribute(match[0], "title") || stripHTML(match[5])).trim();
      const id = directory === slug ? `${slug}/${chapter}` : `${slug}/${directory}/${chapter}`;
      chapters.push({ id, href: `${BASE_URL}${match[2]}`, number: Number.isFinite(number) ? number : chapters.length + 1, title: title || `Chapter ${chapters.length + 1}`, language: "en" });
    }
    if (chapters.length) for (const directory of directories) directoryOwners.set(directory, slug);
    return chapters;
  }

  async function extractChapters(id) {
    const slug = normalizeSlug(id);
    if (chapterCache.has(slug)) return chapterCache.get(slug);
    const title = await assertSafe(slug);
    if (!title.novelId) throw new Error(`${NAME} novel identifier was not found.`);
    const html = await request(`${BASE_URL}/ajax/chapter-archive?novelId=${title.novelId}`, { cacheable: false, maxBytesHint: 4 * 1024 * 1024 });
    const chapters = chaptersFromHTML(html, slug);
    if (!chapters.length) throw new Error(`${NAME} returned no chapters.`);
    const expected = title.details.chapterCount || 0;
    if (expected && chapters.length < expected * 0.95) throw new Error(`${NAME} chapter list looks incomplete (${chapters.length} of ${expected}).`);
    chapterCache.set(slug, chapters);
    while (chapterCache.size > 20) chapterCache.delete(chapterCache.keys().next().value);
    return chapters;
  }

  async function extractText(reference) {
    const { slug, directory, chapter } = chapterReference(reference);
    await assertSafe(slug);
    const html = await request(`${BASE_URL}/${directory}/${chapter}.html`, { cacheable: false, maxBytesHint: MAX_TEXT_BYTES });
    const marker = html.match(/<div\b[^>]*id=(['"])chr-content\1[^>]*>/i);
    if (!marker) throw new Error(`${NAME} chapter text was unavailable.`);
    const start = marker.index + marker[0].length;
    const rest = html.slice(start);
    const end = rest.search(/<div\b[^>]*id=(['"])chr-nav-bottom\1|<hr class="chr-end"|<div\b[^>]*id=(['"])chr-error\2/i);
    const content = (end >= 0 ? rest.slice(0, end) : rest.slice(0, 2 * 1024 * 1024))
      .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
      .replace(/<div\b[^>]*class=(['"])[^'"]*\b(?:ads?|adsbygoogle|code-block)\b[^'"]*\1[\s\S]*?<\/div>/gi, " ")
      .replace(/<ins\b[\s\S]*?<\/ins>/gi, " ");
    const heading = stripHTML(content.match(/<h[1-4]\b[^>]*>([\s\S]*?)<\/h[1-4]>/i)?.[1]);
    const paragraphs = [...content.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => stripHTML(m[1])).filter(Boolean);
    const text = (paragraphs.length ? paragraphs : stripHTML(content).split(/\n+/)).join("\n\n").trim();
    if (text.length < MIN_CHAPTER_CHARS) throw new Error(`${NAME} chapter text was empty or incomplete.`);
    if (/please (?:log ?in|sign in|subscribe)|this chapter is locked|unlock this chapter/i.test(text.slice(0, 400)) && text.length < 1500) throw new Error(`${NAME} chapter is locked.`);
    if (new TextEncoder().encode(text).byteLength > MAX_TEXT_BYTES) throw new Error(`${NAME} chapter text exceeds the app size limit.`);
    return { title: heading || chapter.replace(/-/g, " "), content: text };
  }

  async function discoveryHome() {
    const popular = await searchResults("__feed:popular", 1);
    const latest = await searchResults("__feed:latest", 1);
    return { sections: [{ id: "popular", title: "Popular", items: popular.items }, { id: "latest", title: "Latest", items: latest.items }] };
  }

  async function discoveryFeed(feedID, page = 1) {
    const key = String(feedID || "").toLowerCase();
    return searchResults(`__feed:${FEEDS[key] ? key : "popular"}`, page);
  }

  globalThis.SynthetiqModule = { searchResults, extractDetails, extractChapters, extractText, discoveryHome, discoveryFeed };
  globalThis.searchResults = searchResults;
  globalThis.extractDetails = extractDetails;
  globalThis.extractChapters = extractChapters;
  globalThis.extractText = extractText;
  globalThis.discoveryHome = discoveryHome;
  globalThis.discoveryFeed = discoveryFeed;
})();
