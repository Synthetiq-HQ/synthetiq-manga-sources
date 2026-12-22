"use strict";

(() => {
  const BASE_URL = "https://azorafly.com";
  const HOST = "azorafly.com";
  const CDN_HOST = "storage.azorafly.com";
  const PAGE_SIZE = 20;
  const MAX_EMPTY_PAGE_SKIPS = 3;
  const DEFAULT_HEADERS = {
    Accept: "text/html,application/json",
    Referer: `${BASE_URL}/`,
  };
  // Azora serves manhwa, manga, manhua and novels from one catalogue. Only the image types are requested/accepted.
  const IMAGE_SERIES_TYPES = new Set(["MANHWA", "MANGA", "MANHUA", "COMIC", "WEBTOON"]);
  const IMAGE_FILE = /\.(?:png|jpe?g|jfif|webp|avif|gif)$/i;
  // Fail-closed content gate. The site tags adult series with genres (Adult / Ecchi / Harem ...); anything carrying such a
  // tag, any series with no genres at all (unknown), and titles containing an explicit word are hidden everywhere.
  const ADULT_GENRE = /(?:راشد|بالغ|ناضج|اتشي|إتشي|ايشي|إيشي|حريم(?!\s*عكسي)|هنتاي|اباحي|إباحي|جنس|شوتا|لولي|ecchi|hentai|smut|mature|adult|erotic|nsfw|18\s*\+|lemon|porn|loli|shota)/i;
  const ADULT_TITLE = /\b(?:sex|sexy|sexual|sexless|hentai|erotic\w*|porn\w*|nude|naked|lust\w*|smut|bdsm|fetish|incest|rape[ds]?|virgin|bed|bedroom|bedrooms|tonight|first\s+night|one[-\s]night|night\s+with|seduc\w*|seduce[sd]?|mistress|desire[sd]?|affair|milf|lewd|breeding)\b/i;
  const SAFE_CONTENT_RATINGS = new Set(["", "safe", "suggestive", "everyone", "general"]);
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const RESPONSE_CACHE_TTL_MS = 30_000;
  const responseCache = new Map();

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else resolve();
    });
  }

  function uniqueStrings(values) {
    const output = [];
    const seen = new Set();
    for (const value of values) {
      const normalized = String(value ?? "").replace(/\s+/g, " ").trim();
      if (!normalized || seen.has(normalized.toLowerCase())) continue;
      seen.add(normalized.toLowerCase());
      output.push(normalized);
    }
    return output;
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"' };
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
      .replace(/&#([0-9]+);/g, (_, code) => String.fromCodePoint(parseInt(code, 10)))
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
      .replace(/[ \t\u00a0]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }

  function isChallenge(body) {
    return /just a moment|cf-chl-|captcha|access denied|verify you are human|checking your browser/i.test(String(body).slice(0, 4000));
  }

  async function responseText(response) {
    if (!response) return "";
    if (typeof response.body === "string") return response.body;
    if (typeof response.text === "function") {
      const value = await response.text();
      if (typeof value === "string") return value;
    }
    if (typeof response.json === "function") return JSON.stringify(await response.json());
    return "";
  }

  async function fetchDirect(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") {
      throw new Error("Azora Manga requires the fetchv2 bridge.");
    }
    const requestURL = String(url);
    const responseClass = options.responseClass || "html";
    const cacheKey = `${responseClass}:${requestURL}`;
    const cached = responseCache.get(cacheKey);
    if (cached && Date.now() - cached.storedAt < RESPONSE_CACHE_TTL_MS) return cached.body;

    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(750 * (attempt - 1));
      try {
        const response = await globalThis.fetchv2(
          requestURL,
          { ...DEFAULT_HEADERS, ...(options.headers || {}) },
          "GET",
          null,
          {
            followRedirects: true,
            maxBytesHint: options.maxBytesHint || 8 * 1024 * 1024,
            responseClass,
          },
        );
        const status = Number(response?.status || 0);
        if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
          lastError = new Error(`Azora Manga request failed with HTTP ${status || "error"}.`);
          if (RETRYABLE_STATUS.has(status) && attempt < MAX_ATTEMPTS) continue;
          throw lastError;
        }
        if (response.bodyDropped) {
          throw new Error(`Azora Manga response was dropped: ${response.dropReason || "size policy"}.`);
        }
        const body = await responseText(response);
        if (!body) throw new Error("Azora Manga returned an empty response.");
        if (isChallenge(body)) throw new Error("Azora Manga returned a browser challenge instead of source data.");
        responseCache.set(cacheKey, { storedAt: Date.now(), body });
        if (responseCache.size > 12) responseCache.delete(responseCache.keys().next().value);
        return body;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (
          attempt >= MAX_ATTEMPTS
          || !/network|timed?\s*out|connection|HTTP (?:408|425|429|5\d\d)/i.test(lastError.message)
        ) {
          throw lastError;
        }
      }
    }
    throw lastError || new Error("Azora Manga request failed.");
  }

  async function fetchJSON(url, options = {}) {
    const body = await fetchDirect(url, {
      ...options,
      responseClass: "json",
      headers: { Accept: "application/json", Referer: `${BASE_URL}/`, ...(options.headers || {}) },
    });
    try {
      return JSON.parse(body);
    } catch {
      throw new Error("Azora Manga returned invalid JSON.");
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Identifiers. A series is https://azorafly.com/series/<slug>; a chapter is .../series/<slug>/<chapter-slug>.
  // ---------------------------------------------------------------------------------------------------------------

  function encodeSegment(value) {
    return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  function decodeSegment(value) {
    let decoded;
    try {
      decoded = decodeURIComponent(String(value || ""));
    } catch {
      throw new Error("Invalid Azora Manga path segment.");
    }
    if (!decoded || /[\/\\?#\u0000-\u001f]/.test(decoded) || decoded === "." || decoded === "..") {
      throw new Error("Invalid Azora Manga path segment.");
    }
    return decoded;
  }

  function sourceURL(value) {
    const raw = decodeEntities(String(value || "").trim());
    if (!raw) throw new Error("Azora Manga identifier is empty.");
    const candidate = /^https?:\/\//i.test(raw) ? raw : `${BASE_URL}/${raw.replace(/^\/+/, "")}`;
    let parsed;
    try {
      parsed = new URL(candidate);
    } catch {
      throw new Error("Invalid Azora Manga URL.");
    }
    if (
      parsed.protocol !== "https:"
      || parsed.hostname.toLowerCase() !== HOST
      || parsed.username || parsed.password || parsed.port
    ) {
      throw new Error("Azora Manga URL is outside the source host.");
    }
    return parsed;
  }

  function seriesURLFor(slug) {
    return `${BASE_URL}/series/${encodeSegment(slug)}`;
  }

  function seriesParts(value) {
    const parsed = sourceURL(value);
    const match = parsed.pathname.match(/^\/series\/([^/]+)\/?$/);
    if (!match) throw new Error("Invalid Azora Manga series identifier.");
    const slug = decodeSegment(match[1]);
    return { slug, href: seriesURLFor(slug) };
  }

  function chapterParts(value) {
    const parsed = sourceURL(value);
    const match = parsed.pathname.match(/^\/series\/([^/]+)\/([^/]+)\/?$/);
    if (!match) throw new Error("Invalid Azora Manga chapter identifier.");
    const series = decodeSegment(match[1]);
    const chapter = decodeSegment(match[2]);
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(chapter)) throw new Error("Invalid Azora Manga chapter identifier.");
    return {
      series,
      chapter,
      seriesHref: seriesURLFor(series),
      href: `${seriesURLFor(series)}/${encodeSegment(chapter)}`,
    };
  }

  function safeMediaURL(value, kind) {
    try {
      const parsed = new URL(decodeEntities(String(value || "").trim()));
      if (
        parsed.protocol !== "https:"
        || parsed.hostname.toLowerCase() !== CDN_HOST
        || parsed.username || parsed.password || parsed.port
        || !parsed.pathname.startsWith("/")
      ) return "";
      if (kind === "page" && !IMAGE_FILE.test(parsed.pathname)) return "";
      if (kind === "page") parsed.search = "";
      parsed.hash = "";
      return parsed.href;
    } catch {
      return "";
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Content gate
  // ---------------------------------------------------------------------------------------------------------------

  function genreNames(list) {
    return uniqueStrings((Array.isArray(list) ? list : []).map((genre) => (
      typeof genre === "string" ? stripHTML(genre) : stripHTML(genre?.name || "")
    )));
  }

  function isAllowedSeries(record, genres) {
    if (!record) return false;
    if (record.isNovel === true) return false;
    const type = String(record.seriesType || "").toUpperCase();
    if (!IMAGE_SERIES_TYPES.has(type)) return false;
    if (!genres.length) return false; // unknown rating on a mixed catalogue: hide
    if (genres.some((genre) => ADULT_GENRE.test(genre))) return false;
    if (ADULT_TITLE.test(String(record.postTitle || record.title || ""))) return false;
    const rating = String(record.contentRating ?? "").trim().toLowerCase();
    if (!SAFE_CONTENT_RATINGS.has(rating)) return false;
    return true;
  }

  function statusLabel(value) {
    const status = String(value || "").trim().toUpperCase();
    if (status === "ONGOING") return "Ongoing";
    if (status === "COMPLETED" || status === "COMPLETE" || status === "FINISHED") return "Completed";
    if (status === "HIATUS" || status === "ON_HIATUS") return "Hiatus";
    if (status === "DROPPED") return "Dropped";
    if (status === "CANCELLED" || status === "CANCELED") return "Cancelled";
    return status ? status.charAt(0) + status.slice(1).toLowerCase() : "Unknown";
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Listing API (https://azorafly.com/api/query)
  // ---------------------------------------------------------------------------------------------------------------

  function normalizeQuery(query) {
    if (query && typeof query === "object" && !Array.isArray(query)) {
      return {
        feed: null,
        text: String(query.text || query.query || "").trim(),
        status: String(query.status || "").trim(),
        type: String(query.type || "").trim(),
      };
    }
    const raw = String(query || "").trim();
    if (/^__feed:popular$/i.test(raw)) return { feed: "popular", text: "", status: "", type: "" };
    if (/^__feed:latest$/i.test(raw)) return { feed: "latest", text: "", status: "", type: "" };
    return { feed: null, text: raw, status: "", type: "" };
  }

  function normalizeCard(card) {
    if (!card || typeof card !== "object") return null;
    const slug = String(card.slug || "").trim();
    const title = stripHTML(card.postTitle || "");
    if (!slug || !title || /[\/\\?#\u0000-\u001f]/.test(slug)) return null;
    const genres = genreNames(card.genres);
    if (!isAllowedSeries(card, genres)) return null;
    // Series without a single chapter cannot be read.
    if (Array.isArray(card.chapters) && !card.chapters.length) return null;
    const href = seriesURLFor(slug);
    const image = safeMediaURL(card.featuredImage, "cover");
    return {
      id: href,
      href,
      title,
      ...(image ? { image } : {}),
      genres,
      type: String(card.seriesType).toLowerCase(),
      ...(card.seriesStatus ? { status: statusLabel(card.seriesStatus) } : {}),
    };
  }

  async function seriesFeed(sort, page, query) {
    let currentPage = Math.max(1, Number(page) || 1);
    const items = [];
    const seen = new Set();
    let hasMore = false;
    for (let skip = 0; skip < MAX_EMPTY_PAGE_SKIPS; skip += 1) {
      const params = new URLSearchParams({
        page: String(currentPage),
        perPage: String(PAGE_SIZE),
        view: "archive",
        seriesType: query.type && IMAGE_SERIES_TYPES.has(query.type.toUpperCase())
          ? query.type.toUpperCase()
          : "MANHWA,MANGA,MANHUA",
      });
      if (query.text) params.set("searchTerm", query.text.slice(0, 120));
      if (query.status) params.set("seriesStatus", query.status.slice(0, 20).toUpperCase());
      if (sort === "popular") {
        params.set("orderBy", "totalViews");
        params.set("orderDirection", "desc");
      } else if (sort === "latest") {
        params.set("orderBy", "lastChapterAddedAt");
        params.set("orderDirection", "desc");
      }
      const payload = await fetchJSON(`${BASE_URL}/api/query?${params.toString()}`, { maxBytesHint: 4 * 1024 * 1024 });
      if (!payload || !Array.isArray(payload.posts)) throw new Error("Azora Manga listing did not contain posts.");
      for (const record of payload.posts) {
        const item = normalizeCard(record);
        if (!item || seen.has(item.id)) continue;
        seen.add(item.id);
        items.push(item);
      }
      const total = Number(payload.totalCount);
      hasMore = Number.isFinite(total)
        ? currentPage * PAGE_SIZE < total && payload.posts.length > 0
        : payload.posts.length >= PAGE_SIZE;
      if (items.length || !hasMore) break;
      currentPage += 1;
    }
    return { items, hasMore };
  }

  async function searchResults(query, page = 1) {
    const normalized = normalizeQuery(query);
    if (normalized.feed) return seriesFeed(normalized.feed, page, normalized);
    if (!normalized.text || normalized.text === "*") return seriesFeed("popular", page, { ...normalized, text: "" });
    return seriesFeed("search", page, normalized);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Page state. azorafly.com is server-rendered; each page embeds its data as a serialized object graph
  // (`data:$R[n]={slug:"...",post:$R[m]={...},initialChapters:[...]}`). It is parsed with a small tolerant literal parser.
  // ---------------------------------------------------------------------------------------------------------------

  function parseLiteral(text, start) {
    let pos = start;
    const length = text.length;
    const skipSpace = () => { while (pos < length && /\s/.test(text[pos])) pos += 1; };

    function parseString() {
      const quote = text[pos];
      pos += 1;
      let out = "";
      while (pos < length) {
        const char = text[pos];
        if (char === quote) { pos += 1; return out; }
        if (char === "\\") {
          const next = text[pos + 1];
          if (next === "x") { out += String.fromCharCode(parseInt(text.slice(pos + 2, pos + 4), 16)); pos += 4; continue; }
          if (next === "u") { out += String.fromCharCode(parseInt(text.slice(pos + 2, pos + 6), 16)); pos += 6; continue; }
          const map = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", 0: "\0" };
          out += Object.prototype.hasOwnProperty.call(map, next) ? map[next] : next;
          pos += 2;
          continue;
        }
        out += char;
        pos += 1;
      }
      throw new Error("Azora Manga page data had an unterminated string.");
    }

    function parseValue(depth) {
      if (depth > 40) throw new Error("Azora Manga page data was nested too deeply.");
      skipSpace();
      // reference assignment: $R[12]=
      const ref = /^\$R\[\d+\]=/.exec(text.slice(pos, pos + 24));
      if (ref) pos += ref[0].length;
      skipSpace();
      const char = text[pos];
      if (char === '"' || char === "'" || char === "`") return parseString();
      if (char === "{") {
        pos += 1;
        const out = {};
        for (;;) {
          skipSpace();
          if (text[pos] === "}") { pos += 1; return out; }
          let key;
          if (text[pos] === '"' || text[pos] === "'") key = parseString();
          else {
            const match = /^[A-Za-z_$][\w$]*/.exec(text.slice(pos, pos + 80));
            if (!match) throw new Error("Azora Manga page data had an unexpected key.");
            key = match[0];
            pos += key.length;
          }
          skipSpace();
          if (text[pos] !== ":") throw new Error("Azora Manga page data was malformed.");
          pos += 1;
          out[key] = parseValue(depth + 1);
          skipSpace();
          if (text[pos] === ",") pos += 1;
        }
      }
      if (char === "[") {
        pos += 1;
        const out = [];
        for (;;) {
          skipSpace();
          if (text[pos] === "]") { pos += 1; return out; }
          out.push(parseValue(depth + 1));
          skipSpace();
          if (text[pos] === ",") pos += 1;
        }
      }
      const rest = text.slice(pos, pos + 40);
      let match;
      if ((match = /^!0(?![\w$])/.exec(rest))) { pos += 2; return true; }
      if ((match = /^!1(?![\w$])/.exec(rest))) { pos += 2; return false; }
      if ((match = /^true(?![\w$])/.exec(rest))) { pos += 4; return true; }
      if ((match = /^false(?![\w$])/.exec(rest))) { pos += 5; return false; }
      if ((match = /^null(?![\w$])/.exec(rest))) { pos += 4; return null; }
      if ((match = /^(?:void 0|undefined)(?![\w$])/.exec(rest))) { pos += match[0].length; return undefined; }
      if ((match = /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/i.exec(rest))) { pos += match[0].length; return Number(match[0]); }
      // Anything else (new Date(...), identifiers): consume it as an opaque token.
      const tokenStart = pos;
      let nesting = 0;
      while (pos < length) {
        const c = text[pos];
        if (c === "(" || c === "[") nesting += 1;
        else if (c === ")" || c === "]") { if (nesting === 0) break; nesting -= 1; }
        else if (nesting === 0 && (c === "," || c === "}")) break;
        else if (c === '"' || c === "'") { parseString(); continue; }
        pos += 1;
      }
      if (pos === tokenStart) throw new Error("Azora Manga page data was malformed.");
      return text.slice(tokenStart, pos).trim();
    }

    return parseValue(0);
  }

  function seriesState(html, slug) {
    const pattern = /data:\$R\[\d+\]=\{slug:"/g;
    let match;
    while ((match = pattern.exec(html))) {
      const objectStart = match.index + match[0].indexOf("{");
      const header = /^\{slug:"((?:[^"\\]|\\.)*)",post:/.exec(html.slice(objectStart, objectStart + 600));
      if (!header) continue;
      let data;
      try {
        data = parseLiteral(html, objectStart);
      } catch {
        continue;
      }
      if (data && data.slug === slug && data.post && typeof data.post === "object") return data;
    }
    throw new Error("Azora Manga did not expose series data.");
  }

  function chapterState(html, seriesSlug, chapterSlug) {
    const pattern = /data:\$R\[\d+\]=\{mangaslug:"/g;
    let match;
    while ((match = pattern.exec(html))) {
      const objectStart = match.index + match[0].indexOf("{");
      let data;
      try {
        data = parseLiteral(html, objectStart);
      } catch {
        continue;
      }
      if (data && data.mangaslug === seriesSlug && data.chapterslug === chapterSlug && data.chapter) return data;
    }
    throw new Error("Azora Manga did not expose chapter data.");
  }

  // A chapter is readable only when every lock flag is explicitly off. Missing flags mean locked.
  function chapterIsFree(chapter) {
    if (!chapter || typeof chapter !== "object") return false;
    if (chapter.isLocked !== false) return false;
    if (chapter.isLockedByCoins === true || chapter.isShortLinkLocked === true || chapter.isPermanentlyLocked === true) return false;
    if (chapter.isAccessible === false) return false;
    if (chapter.chapterStatus !== undefined && String(chapter.chapterStatus).toUpperCase() !== "PUBLIC") return false;
    const price = Number(chapter.finalPrice ?? chapter.price ?? 0);
    if (!Number.isFinite(price) || price > 0) return false;
    if (chapter.unlockAt) {
      const unlock = Date.parse(String(chapter.unlockAt));
      if (!Number.isFinite(unlock) || unlock > Date.now()) return false;
    }
    return true;
  }

  async function loadSeries(seriesHref, slug) {
    const html = await fetchDirect(seriesHref, { maxBytesHint: 8 * 1024 * 1024 });
    const data = seriesState(html, slug);
    const post = data.post;
    if (String(post.slug || "") !== slug) throw new Error("Azora Manga series data belonged to a different series.");
    if (post.postStatus !== undefined && String(post.postStatus).toUpperCase() !== "PUBLIC") {
      throw new Error("Azora Manga series is not public.");
    }
    const genres = genreNames(post.genres);
    if (!isAllowedSeries(post, genres)) {
      throw new Error("Azora Manga series is not available (adult, unrated or non-image content is excluded).");
    }
    return { data, post, genres };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Handlers
  // ---------------------------------------------------------------------------------------------------------------

  async function extractDetails(value) {
    const { slug, href } = seriesParts(value);
    const { post, genres } = await loadSeries(href, slug);
    const title = stripHTML(post.postTitle || "");
    if (!title) throw new Error("Azora Manga details had no title.");
    const authors = uniqueStrings([post.author, post.artist]);
    const image = safeMediaURL(post.featuredImage, "cover");
    return {
      id: href,
      href,
      url: href,
      title,
      description: stripHTML(post.postContent || ""),
      ...(image ? { image } : {}),
      authors,
      author: authors.join(", "),
      genres,
      status: statusLabel(post.seriesStatus),
    };
  }

  function readableChapters(data, slug, href) {
    const raw = Array.isArray(data.initialChapters) ? data.initialChapters : null;
    if (!raw) throw new Error("Azora Manga did not expose a chapter list.");
    const chapters = new Map();
    for (const source of raw) {
      if (!source || typeof source !== "object" || !chapterIsFree(source)) continue;
      const chapterSlug = String(source.slug || "");
      if (!/^[a-z0-9][a-z0-9._-]*$/i.test(chapterSlug)) continue;
      const number = Number(source.number);
      if (!Number.isFinite(number)) continue;
      const url = `${href}/${encodeSegment(chapterSlug)}`;
      if (chapters.has(url)) {
        // The site occasionally publishes two entries under one slug; the page served for that URL is one of them.
        chapters.get(url)._sourceIDs.push(source.id);
        continue;
      }
      const token = String(number);
      const sourceTitle = stripHTML(source.title || "");
      chapters.set(url, {
        id: url,
        href: url,
        url,
        title: `الفصل ${token}${sourceTitle ? ` - ${sourceTitle}` : ""}`,
        number,
        releaseDate: source.createdAt ? String(source.createdAt) : null,
        language: "ar",
        _slug: chapterSlug,
        _sourceIDs: [source.id],
      });
    }
    return [...chapters.values()].sort((left, right) => left.number - right.number || left.url.localeCompare(right.url));
  }

  async function extractChapters(value) {
    const { slug, href } = seriesParts(value);
    const { data } = await loadSeries(href, slug);
    const chapters = readableChapters(data, slug, href).map(({ _slug, _sourceIDs, ...chapter }) => chapter);
    if (!chapters.length) throw new Error("Azora Manga has no free chapters for this series (paid chapters are never served).");
    return chapters;
  }

  async function extractImages(value) {
    const info = chapterParts(value);
    // The owning series must pass the content gate and must itself list this chapter as free.
    const { data } = await loadSeries(info.seriesHref, info.series);
    const listed = readableChapters(data, info.series, info.seriesHref).find((chapter) => chapter._slug === info.chapter);
    if (!listed) throw new Error("Azora Manga chapter is locked, paid, or does not belong to this series.");

    const html = await fetchDirect(info.href, { maxBytesHint: 8 * 1024 * 1024 });
    const state = chapterState(html, info.series, info.chapter);
    const chapter = state.chapter;
    if (Number(state.status) !== 200) throw new Error("Azora Manga chapter was not available.");
    if (String(chapter.seriesSlug || "") !== info.series || String(chapter.slug || "") !== info.chapter) {
      throw new Error("Azora Manga chapter belonged to a different series.");
    }
    if (!listed._sourceIDs.includes(chapter.id) || Number(chapter.number) !== listed.number) {
      throw new Error("Azora Manga returned a different chapter than requested.");
    }
    if (chapter.isNovel === true) throw new Error("Azora Manga chapter is not an image chapter.");
    if (!chapterIsFree(chapter)) throw new Error("Azora Manga chapter is locked or paid.");

    if (chapter.requiresProtectedFetch === true) throw new Error("Azora Manga chapter needs an authenticated fetch and is not served.");
    const pages = Array.isArray(chapter.publicImages) ? chapter.publicImages : [];
    if (!pages.length) throw new Error("Azora Manga chapter returned no readable page images.");
    const ordered = pages
      .map((page, index) => ({ page, index, order: Number.isFinite(Number(page?.order)) ? Number(page.order) : index }))
      .sort((left, right) => left.order - right.order || left.index - right.index);
    const seen = new Set();
    const output = [];
    for (const { page } of ordered) {
      const url = safeMediaURL(typeof page === "string" ? page : page?.url, "page");
      if (!url || seen.has(url)) throw new Error("Azora Manga returned an invalid or duplicate page manifest.");
      seen.add(url);
      output.push({
        url,
        headers: {
          Accept: "image/avif,image/webp,image/png,image/jpeg,image/*,*/*;q=0.8",
          Referer: `${BASE_URL}/`,
        },
      });
    }
    return output;
  }

  async function discoveryHome() {
    const popular = await seriesFeed("popular", 1, normalizeQuery(""));
    const latest = await seriesFeed("latest", 1, normalizeQuery(""));
    if (!popular.items.length || !latest.items.length) throw new Error("Azora Manga returned no discovery items.");
    return {
      sections: [
        { id: "popular", title: "Popular", items: popular.items },
        { id: "latest", title: "Latest", items: latest.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const feed = String(feedID || "").toLowerCase() === "latest" ? "latest" : "popular";
    return seriesFeed(feed, page, normalizeQuery(""));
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
