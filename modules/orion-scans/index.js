"use strict";

(() => {
  const NAME = "Orion Scans";
  const BASE_URL = "https://orion-scans.com";
  const HOST = "orion-scans.com";
  const STORAGE_HOST = "storage.orion-scans.com";
  const BASE_STORAGE = `https://${STORAGE_HOST}`;
  const DEFAULT_HEADERS = {
    Accept: "text/html,application/json",
    Referer: `${BASE_URL}/`,
  };
  const PAGE_SIZE = 20;
  const MAX_LISTING_PAGES = 3;
  const REQUEST_SPACING_MS = 1000;
  const SUPPORTED_TYPES = new Set(["MANHWA", "MANHUA", "MANGA", "WEBTOON", "COMIC"]);
  // The site's own genre tags that mark adult or suggestive series. Every listing card carries its tags.
  const ADULT_GENRE = /\b(?:adult|mature|ecchi|smut|hentai|sexual|erotic|erotica|nsfw|18\+|r-?18|lemon|porn|harem|yaoi|yuri|boys'? love|girls'? love|shota|loli|gore|incest|netorare|ntr\b)/i;
  // Wording that hides a series whatever its tags say (titles, summaries and search text).
  const ADULT_WORDS = /\b(?:sex|sexy|sexual\w*|erotic\w*|porn\w*|hentai|ecchi|smut\w*|nsfw|18\+|r-?18|nudes?|nudity|naked|breasts?|boobs?|tits|busty|bikinis?|lingerie|panties|fetish\w*|bdsm|orgy|orgies|orgasm\w*|masturbat\w*|arous\w+|aphrodisiacs?|lewd\w*|pervert\w*|horny|seduc\w+|lust\w*|slut\w*|whores?|brothels?|prostitut\w*|rape[ds]?|rapist|molest\w*|incest\w*|sex slaves?|baby-making|one[- ]night stand|harem|succub\w+|incubus|shotacon|lolicon|shota|loli)\b/i;
  // Hidden after reviewing the catalogue on 27 Dec 2026: suggestive or mature premises the tags do not mark.
  const REVIEWED_HIDDEN = new Set([
    "hero-what-do-you-think-of-a-young-wife-with-a-mysterious-past", "sword-tiara-and-high-heels", "the-neighborhood-high-school-girl-miss-isezaki-is-the-great-saintess-returned-from-another-world", "i-was-ordered-to-be-the-baby-making-partner-of-the-person-who-dumped-me", "orc-with-child", "the-witch-of-predator", "a-pen-handcuffs-and-a-common-law-marriage", "the-inconvenient-life-of-an-arousing-priestess", "that-night-i-was-with-that-girl...", "glico-with-landmine", "the-ugly-orc's-revenge", "the-carpenter-girl-and-the-little-shota-raccoon's-slow-life-on-a-small-island-in-another-world", "the-paladin-with-huge-tits-marches-forth",
    "my-hp's-5-but-i-have-auto-heal-so-i-won't-die!", "abandoned-knight's-reversal", "it-seems-ive-been-reincarnated-as-the-youngest-child-of-a-poor-barons-family", "the-hated-prince-starts-his-life-over-again", "hakiri-san-wants-to-be-your-very-own-grim-reaper",
    // Listed by the site but never open: a summary the check above refuses, or a site error.
    "an-incompetent-woman-wants-to-be-a-villainess-~the-daughter-who-married-as-a-substitute-for-her-stepsister-didn't-notice-the-duke's-doting", "assisting-the-online-idol's-livestream-me-the-manager-somehow-goes-viral", "don't-call-me-elf-sensei!", "the-banished-villainess-enjoys-her-judgment", "salaryman-eats-in-another-world", "zero-magician:-i-was-supporting-the-s-rank-hero-party-with-all-my-might.-the-strongest-magician-who-was-exiled-developed-a-fear-of-parties.-i-decided-to-put-all-my-effort-into-making-each-person-unique.", "the-one-eyed-one-armed-one-legged-sorcerer-two-thousand-years-passed-while-i-was-holed-up-in-a-forest-cabin.-before-i-knew-it-i-was-being-called-a-demon-god-even-though-i-only-wanted-to-explore-sorcery~",
  ]);
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const RESPONSE_CACHE_TTL_MS = 30_000;
  const responseCache = new Map();
  let nextRequestAt = 0;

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
      const normalized = String(value ?? "").trim();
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
        .replace(/<br\s*\/?\s*>/gi, "\n")
        .replace(/<[^>]+>/g, " "),
    )
      .replace(/[ \t]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }

  // A few titles are written with "strikethrough" combining marks; those are removed for display and search.
  function cleanTitle(value) {
    return stripHTML(value).normalize("NFC").replace(/[\u0335-\u0338]/g, "").replace(/\s+/g, " ").trim();
  }

  function isChallenge(body) {
    return /<title>\s*(?:just a moment|attention required|access denied|checking your browser)|cf-chl-|cf-turnstile|verify you are human/i.test(body);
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
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${NAME} requires the fetchv2 bridge.`);
    const requestURL = String(url);
    const responseClass = options.responseClass || "html";
    const cacheKey = `${responseClass}:${requestURL}`;
    const cached = responseCache.get(cacheKey);
    if (cached && Date.now() - cached.storedAt < RESPONSE_CACHE_TTL_MS) return cached.body;

    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      // Requests start at least a second apart, also when handlers run in parallel.
      const startAt = Math.max(Date.now() + 1500 * (attempt - 1), nextRequestAt);
      nextRequestAt = startAt + REQUEST_SPACING_MS;
      if (startAt > Date.now()) await sleep(startAt - Date.now());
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
          lastError = new Error(`${NAME} request failed with HTTP ${status || "error"}.`);
          if (RETRYABLE_STATUS.has(status) && attempt < MAX_ATTEMPTS) continue;
          throw lastError;
        }
        if (response.bodyDropped) throw new Error(`${NAME} response was dropped: ${response.dropReason || "size policy"}.`);
        const body = await responseText(response);
        if (!body) throw new Error(`${NAME} returned an empty response.`);
        if (isChallenge(body)) throw new Error(`${NAME} returned a browser challenge instead of source data.`);
        responseCache.set(cacheKey, { storedAt: Date.now(), body });
        if (responseCache.size > 40) responseCache.delete(responseCache.keys().next().value);
        return body;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt >= MAX_ATTEMPTS || !/network|timed?\s*out|connection|HTTP (?:408|425|429|5\d\d)/i.test(lastError.message)) {
          throw lastError;
        }
      }
    }
    throw lastError || new Error(`${NAME} request failed.`);
  }

  // ---------------------------------------------------------------- identifiers

  function sourceURL(value) {
    const raw = decodeEntities(String(value || "").trim());
    if (!raw) throw new Error(`${NAME} identifier is empty.`);
    const candidate = /^https?:\/\//i.test(raw) ? raw : `${BASE_URL}/${raw.replace(/^\/+/, "")}`;
    let parsed;
    try {
      parsed = new URL(candidate);
    } catch {
      throw new Error(`Invalid ${NAME} URL.`);
    }
    if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== HOST || parsed.username || parsed.password || parsed.port) {
      throw new Error(`${NAME} URL is outside the source host.`);
    }
    return parsed;
  }

  function decodeSegment(value) {
    let decoded;
    try {
      decoded = decodeURIComponent(String(value || ""));
    } catch {
      throw new Error(`Invalid ${NAME} path segment.`);
    }
    if (!decoded || /[\\/?#\s]/.test(decoded) || decoded === "." || decoded === "..") throw new Error(`Invalid ${NAME} path segment.`);
    return decoded;
  }

  function encodeSegment(value) {
    return encodeURIComponent(value).replace(/['()*!]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  function seriesHref(slug) {
    return `${BASE_URL}/series/${encodeSegment(slug)}`;
  }

  function seriesSlugFrom(value) {
    const match = sourceURL(value).pathname.match(/^\/series\/([^/?#]+)\/?$/i);
    if (!match) throw new Error(`Invalid ${NAME} series identifier.`);
    return decodeSegment(match[1]);
  }

  function chapterPartsFrom(value) {
    const match = sourceURL(value).pathname.match(/^\/series\/([^/?#]+)\/(chapter-[^/?#]+)\/?$/i);
    if (!match) throw new Error(`Invalid ${NAME} chapter identifier.`);
    const series = decodeSegment(match[1]);
    const chapter = decodeSegment(match[2]);
    if (!/^chapter-[a-z0-9._-]+$/i.test(chapter)) throw new Error(`Invalid ${NAME} chapter identifier.`);
    return { series, chapter, href: `${seriesHref(series)}/${encodeSegment(chapter)}` };
  }

  function safeCoverURL(value) {
    try {
      const parsed = new URL(decodeEntities(String(value || "").trim()).replace(/(https:\/\/[^/]+)\/\/+/, "$1/"));
      return parsed.protocol === "https:"
        && parsed.hostname.toLowerCase() === STORAGE_HOST
        && !parsed.username && !parsed.password && !parsed.port
        && /^\/public\/upload\/[^?#]+\.(?:png|jpe?g|webp|avif|gif)$/i.test(parsed.pathname)
        ? parsed.toString()
        : "";
    } catch {
      return "";
    }
  }

  // ---------------------------------------------------------------- safety gate

  function statusLabel(value) {
    const status = String(value || "").trim().toLowerCase();
    if (status === "ongoing") return "Ongoing";
    if (status === "completed" || status === "mass_released") return "Completed";
    if (status === "hiatus") return "Hiatus";
    if (status === "dropped") return "Dropped";
    if (status === "cancelled" || status === "canceled") return "Cancelled";
    return "Unknown";
  }

  // Fail closed: a series is only usable if it is a comic type, carries at least one site genre tag, none of its tags
  // (or a declared content rating) is adult/suggestive, and its title and summary read clean. Untagged series cannot
  // be verified and are hidden.
  function isSafeSeries({ slug, title, summary, type, isNovel, genres, rating }) {
    if (isNovel === true || !SUPPORTED_TYPES.has(String(type || "").toUpperCase())) return false;
    if (REVIEWED_HIDDEN.has(slug)) return false;
    if (!genres.length || genres.some((genre) => ADULT_GENRE.test(genre))) return false;
    if (rating && String(rating).toLowerCase() !== "safe") return false;
    return Boolean(title) && !ADULT_WORDS.test(title) && !ADULT_WORDS.test(String(slug).replace(/-/g, " ")) && !ADULT_WORDS.test(summary || "");
  }

  function genreNames(block) {
    return uniqueStrings([...block.matchAll(new RegExp(`name:(${STRING})`, "g"))].map((m) => stripHTML(quotedValue(m[1]))));
  }

  // One listing card in the page's own data. Tags are required: a card without them is hidden.
  function normalizeCard(block) {
    const genres = genreNames((block.match(/\bgenres:\$R\[\d+\]=\[((?:[^\[\]]|\[[^\]]*\])*?)\],chapters:/) || [])[1] || "");
    const title = cleanTitle(field(block, "postTitle"));
    const slug = field(block.replace(/^\{/, ","), "slug");
    const type = (block.match(/\bseriesType:"([A-Z_]+)"/) || [])[1] || "";
    if (!slug || !isSafeSeries({ slug, title, type, genres })) return null;
    // Cards show the newest locked and free chapters; a series with nothing free to read is left out.
    if (!/\bisLocked:!1\b/.test(block)) return null;
    let href;
    try {
      href = seriesHref(decodeSegment(slug));
    } catch {
      return null;
    }
    const image = safeCoverURL(field(block, "featuredImage"));
    return {
      id: href,
      href,
      title,
      ...(image ? { image } : {}),
      genres,
      type: type.toLowerCase(),
      status: statusLabel((block.match(/\bseriesStatus:"([A-Z_]+)"/) || [])[1]),
    };
  }

  // ---------------------------------------------------------------- listing / search

  function normalizeQuery(query) {
    if (query && typeof query === "object" && !Array.isArray(query)) {
      const list = (value) => (Array.isArray(value) ? value.map((entry) => String(entry || "").trim()).filter(Boolean) : []);
      return {
        feed: null,
        text: String(query.text || query.query || "").trim(),
        tags: list(query.tags),
        excludeTags: list(query.excludeTags),
        status: String(query.status || "").trim(),
        type: String(query.type || "").trim(),
      };
    }
    const raw = String(query || "").trim();
    const empty = { text: "", tags: [], excludeTags: [], status: "", type: "" };
    if (/^__feed:popular$/i.test(raw)) return { feed: "popular", ...empty };
    if (/^__feed:latest$/i.test(raw)) return { feed: "latest", ...empty };
    return { feed: null, ...empty, text: raw };
  }

  function itemMatchesQuery(item, query) {
    const genres = item.genres.map((value) => value.toLowerCase());
    if (query.tags.length && !query.tags.every((tag) => genres.includes(tag.toLowerCase()))) return false;
    if (query.excludeTags.length && query.excludeTags.some((tag) => genres.includes(tag.toLowerCase()))) return false;
    if (query.status && item.status.toLowerCase() !== query.status.toLowerCase()) return false;
    if (query.type && item.type.toLowerCase() !== query.type.toLowerCase()) return false;
    return true;
  }

  async function listing({ order, text, page, query }) {
    let current = Math.max(1, Math.floor(Number(page)) || 1);
    let items = [];
    let hasMore = false;
    for (let attempt = 0; attempt < MAX_LISTING_PAGES; attempt += 1) {
      const params = [`page=${current}`];
      if (order) params.push(`sortBy=${order}`);
      if (text) params.push(`searchTerm=${encodeSegment(text.slice(0, 200))}`);
      const html = await fetchDirect(`${BASE_URL}/series/?${params.join("&")}`, { maxBytesHint: 4 * 1024 * 1024 });
      const data = html.match(/\binitialPosts:\$R\[\d+\]=\[([\s\S]*?)\],initialTotalCount:(\d+),/);
      if (!data) throw new Error(`${NAME} listing did not contain posts.`);
      const blocks = data[1].split(/(?=\{id:\d+,slug:"(?:[^"\\]|\\.)*",postTitle:)/).slice(1);
      const total = Number(data[2]);
      if (!blocks.length && total > (current - 1) * PAGE_SIZE) throw new Error(`${NAME} listing was not recognised.`);
      hasMore = current * PAGE_SIZE < total;
      items = blocks.map(normalizeCard).filter(Boolean).filter((item) => itemMatchesQuery(item, query));
      if (items.length || !hasMore) break;
      current += 1;
    }
    const seen = new Set();
    return { items: items.filter((item) => !seen.has(item.id) && seen.add(item.id)), hasMore };
  }

  async function searchResults(query, page = 1) {
    const normalized = normalizeQuery(query);
    if (normalized.feed) return listing({ order: normalized.feed === "latest" ? "latest_chapters" : "popular", text: "", page, query: normalized });
    if (!normalized.text || normalized.text === "*") return listing({ order: "popular", text: "", page, query: normalized });
    if (ADULT_WORDS.test(normalized.text) || ADULT_GENRE.test(normalized.text)) return { items: [], hasMore: false };
    return listing({ order: "", text: normalized.text, page, query: normalized });
  }

  // ---------------------------------------------------------------- series page parsing (seroval payload)

  function unescapeJSString(raw) {
    const text = String(raw).replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => `\\u00${hex}`);
    try {
      return JSON.parse(`"${text}"`);
    } catch {
      return text.replace(/\\(.)/g, "$1");
    }
  }

  const STRING = '"(?:[^"\\\\]|\\\\.)*"';

  function seriesBlock(html) {
    const start = html.search(/\bpost:\$R\[\d+\]=\{id:\d+,slug:"/);
    const end = html.indexOf("initialChapters:", start);
    if (start < 0 || end < 0) throw new Error(`${NAME} did not expose series data.`);
    return { block: html.slice(start, end), rest: html.slice(end) };
  }

  function field(block, key) {
    const match = block.match(new RegExp(`[,{]${key}:(${STRING})`));
    return match ? unescapeJSString(match[1].slice(1, -1)) : "";
  }

  function parseSeries(html, slug) {
    const { block, rest } = seriesBlock(html);
    const pageSlug = field(block, "slug");
    if (pageSlug !== slug) throw new Error(`${NAME} series page belonged to a different series.`);
    const genresMatch = block.match(/\bgenres:\$R\[\d+\]=\[((?:[^\[\]]|\[[^\]]*\])*?)\],team:/);
    const genres = genresMatch ? genreNames(genresMatch[1]) : [];
    const title = cleanTitle(field(block, "postTitle"));
    const description = stripHTML(field(block, "postContent"));
    const type = (block.match(/\bseriesType:"([A-Z_]+)"/) || [])[1] || "";
    const isNovel = /\bisNovel:!0/.test(block);
    const rating = (block.match(/\bcontentRating:"([^"]*)"/) || [])[1] || "";
    if (!isSafeSeries({ slug, title, summary: description, type, isNovel, genres, rating })) {
      throw new Error(`${NAME} series is not available (adult, untagged or unsupported content is excluded).`);
    }
    const count = Number((block.match(/\b_count:\$R\[\d+\]=\{[^}]*?\bchapters:(\d+)/) || [])[1]);
    return {
      slug,
      title,
      description,
      author: stripHTML(field(block, "author")) || "",
      artist: stripHTML(field(block, "artist")) || "",
      image: safeCoverURL(field(block, "featuredImage")),
      genres,
      status: statusLabel((block.match(/\bseriesStatus:"([A-Z_]+)"/) || [])[1]),
      chapterCount: Number.isFinite(count) ? count : null,
      rest,
    };
  }

  function parseChapterObjects(rest) {
    const opening = rest.match(/^initialChapters:\$R\[\d+\]=\[/);
    if (!opening) throw new Error(`${NAME} did not expose a chapter list.`);
    // Each record may hold one nested object (the parent series); its fields are dropped before reading the flags.
    const nested = `\\{(?:[^{}"]|${STRING})*\\}`;
    const entry = new RegExp(`,?\\$R\\[\\d+\\]=\\{((?:[^{}"]|${STRING}|${nested})*)\\}`, "y");
    const inner = new RegExp(`${STRING}|${nested}`, "g");
    const prop = new RegExp(`([A-Za-z]\\w*):(${STRING}|[^,]*)(?:,|$)`, "g");
    const chapters = [];
    entry.lastIndex = opening[0].length;
    for (let match = entry.exec(rest); match; match = entry.exec(rest)) {
      const fields = {};
      for (const kv of match[1].replace(inner, (part) => (part.startsWith('"') ? part : "")).matchAll(prop)) fields[kv[1]] = kv[2];
      chapters.push(fields);
      entry.lastIndex = match.index + match[0].length;
    }
    return chapters;
  }

  function chapterIsPublic(fields) {
    if (fields.isLocked !== "!1") return false;
    if (fields.isPermanentlyLocked === "!0" || fields.isLockedByCoins === "!0" || fields.isShortLinkLocked === "!0") return false;
    if ("isAccessible" in fields && fields.isAccessible !== "!0") return false;
    if ("price" in fields && Number(fields.price) > 0) return false;
    if ("finalPrice" in fields && Number(fields.finalPrice) > 0) return false;
    if ("chapterStatus" in fields && fields.chapterStatus !== '"PUBLIC"') return false;
    if ("unlockAt" in fields && fields.unlockAt !== "null") {
      const unlock = Date.parse(unescapeJSString(fields.unlockAt.replace(/^"|"$/g, "")));
      if (!Number.isFinite(unlock) || unlock > Date.now()) return false;
    }
    return true;
  }

  function quotedValue(raw) {
    const value = String(raw ?? "");
    return value.startsWith('"') && value.endsWith('"') && value.length >= 2 ? unescapeJSString(value.slice(1, -1)) : "";
  }

  // The site sometimes holds several records (different ids) for one chapter number and slug: re-uploads. Its reader
  // resolves a slug to a single record, so there is no separate reference for the others and they are the same
  // chapter. Collapse them to one entry, but if any record behind a slug is locked, treat the slug as locked.
  function publicChapters(series) {
    const raw = parseChapterObjects(series.rest);
    if (series.chapterCount === null || raw.length !== series.chapterCount) {
      throw new Error(`${NAME} chapter list was incomplete.`);
    }
    const output = new Map();
    const blocked = new Set();
    for (const fields of raw) {
      const slug = quotedValue(fields.slug);
      if (!chapterIsPublic(fields)) {
        if (slug) blocked.add(slug);
        continue;
      }
      const number = Number(fields.number);
      if (!/^chapter-[a-z0-9._-]+$/i.test(slug) || !Number.isFinite(number) || output.has(slug)) continue;
      const title = stripHTML(quotedValue(fields.title));
      output.set(slug, {
        slug,
        number,
        title: `Chapter ${number}${title ? ` - ${title}` : ""}`,
        releaseDate: quotedValue(fields.createdAt) || null,
      });
    }
    for (const slug of blocked) output.delete(slug);
    return output;
  }

  async function loadSeries(slug) {
    return parseSeries(await fetchDirect(seriesHref(slug), { maxBytesHint: 8 * 1024 * 1024 }), slug);
  }

  async function extractDetails(value) {
    const slug = seriesSlugFrom(value);
    const series = await loadSeries(slug);
    const href = seriesHref(slug);
    const authors = uniqueStrings([series.author, series.artist]);
    return {
      id: href,
      href,
      url: href,
      title: series.title,
      description: series.description,
      ...(series.image ? { image: series.image } : {}),
      authors,
      author: authors.join(", "),
      genres: series.genres,
      status: series.status,
    };
  }

  async function extractChapters(value) {
    const slug = seriesSlugFrom(value);
    const series = await loadSeries(slug);
    const href = seriesHref(slug);
    const chapters = [...publicChapters(series).values()]
      .sort((left, right) => left.number - right.number || left.slug.localeCompare(right.slug))
      .map((chapter) => {
        const url = `${href}/${encodeSegment(chapter.slug)}`;
        return { id: url, href: url, url, title: chapter.title, number: chapter.number, releaseDate: chapter.releaseDate, language: "en" };
      });
    if (!chapters.length) throw new Error(`${NAME} returned no public chapters for this series.`);
    return chapters;
  }

  // ---------------------------------------------------------------- images

  function pageImages(html, parts) {
    const chapterMatch = html.match(new RegExp(`mangaslug:(${STRING}),chapterslug:(${STRING}),status:(\\d+),chapter:\\$R\\[\\d+\\]=\\{`));
    if (!chapterMatch) throw new Error(`${NAME} chapter page did not expose chapter data.`);
    if (unescapeJSString(chapterMatch[1].slice(1, -1)) !== parts.series || unescapeJSString(chapterMatch[2].slice(1, -1)) !== parts.chapter) {
      throw new Error(`${NAME} chapter page belonged to a different chapter.`);
    }
    // The access flags sit before the first nested object of the chapter record.
    const window = html.slice(chapterMatch.index + chapterMatch[0].length, chapterMatch.index + chapterMatch[0].length + 6000);
    const flagEnd = window.search(/\bseriesSlug:/);
    if (flagEnd < 0) throw new Error(`${NAME} chapter page did not expose chapter access flags.`);
    const fields = {};
    for (const kv of window.slice(0, flagEnd).matchAll(new RegExp(`(?:^|,)([A-Za-z]\\w*):(${STRING}|[^,]*)`, "g"))) fields[kv[1]] = kv[2];
    if (unescapeJSString((window.slice(flagEnd).match(new RegExp(`^seriesSlug:(${STRING})`)) || [])[1]?.slice(1, -1) ?? "") !== parts.series) {
      throw new Error(`${NAME} chapter page belonged to a different series.`);
    }
    if (fields.isNovel === "!0" || !chapterIsPublic(fields)) throw new Error(`${NAME} chapter is locked or not publicly available.`);

    const opening = html.match(/\bpublicImages:\$R\[\d+\]=\[/);
    if (!opening) throw new Error(`${NAME} chapter page did not expose page images.`);
    const entry = new RegExp(`,?\\$R\\[\\d+\\]=\\{id:\\d+,url:(${STRING}),order:(\\d+)[^{}]*\\}`, "y");
    entry.lastIndex = opening.index + opening[0].length;
    const pages = [];
    for (let match = entry.exec(html); match; match = entry.exec(html)) {
      pages.push({ url: unescapeJSString(match[1].slice(1, -1)), order: Number(match[2]) });
      entry.lastIndex = match.index + match[0].length;
    }
    if (!pages.length) throw new Error(`${NAME} chapter returned no readable page images.`);

    const output = [];
    const seen = new Set();
    pages.sort((a, b) => a.order - b.order);
    // Chapters number their pages from 0 or 1; either way the order values must be consecutive.
    const base = pages[0].order;
    pages.forEach((page, index) => {
      if ((base !== 0 && base !== 1) || page.order !== base + index) throw new Error(`${NAME} page manifest was incomplete.`);
      let parsed;
      try {
        parsed = new URL(page.url);
      } catch {
        throw new Error(`${NAME} returned an invalid page URL.`);
      }
      // Page files live under /public/upload/series/<folder>/..., where the folder is not always the series slug, so the
      // chapter ownership comes from the chapter record (series + chapter slug) checked above. Paths may carry
      // characters such as apostrophes, so each segment is decoded and re-encoded to strict RFC 3986.
      let segments;
      try {
        segments = parsed.pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
      } catch {
        throw new Error(`${NAME} returned an invalid or duplicate page manifest.`);
      }
      if (
        parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== STORAGE_HOST
        || parsed.username || parsed.password || parsed.port
        || segments.length < 5 || segments[0] !== "public" || segments[1] !== "upload" || segments[2] !== "series"
        || !segments.every((part) => part && part !== "." && part !== ".." && !/[\\/?#\u0000-\u001f\u007f]/.test(part))
        || !/\.(?:webp|png|jpe?g|avif|gif)$/i.test(segments[segments.length - 1])
      ) {
        throw new Error(`${NAME} returned an invalid or duplicate page manifest.`);
      }
      parsed = new URL(`${BASE_STORAGE}/${segments.map(encodeSegment).join("/")}`);
      if (seen.has(parsed.toString())) throw new Error(`${NAME} returned an invalid or duplicate page manifest.`);
      seen.add(parsed.toString());
      output.push({
        url: parsed.toString(),
        headers: { Accept: "image/avif,image/webp,image/png,image/jpeg,image/*,*/*;q=0.8", Referer: `${BASE_URL}/` },
      });
    });
    return output;
  }

  async function extractImages(value) {
    const parts = chapterPartsFrom(value);
    // The series page re-runs the safety gate and proves the chapter belongs to this series and is not locked.
    const series = await loadSeries(parts.series);
    if (!publicChapters(series).has(parts.chapter)) {
      throw new Error(`${NAME} chapter is not a public chapter of this series.`);
    }
    return pageImages(await fetchDirect(parts.href, { maxBytesHint: 8 * 1024 * 1024 }), parts);
  }

  // ---------------------------------------------------------------- discovery

  async function discoveryHome() {
    const [popular, latest] = await Promise.all([
      listing({ order: "popular", text: "", page: 1, query: normalizeQuery("") }),
      listing({ order: "latest_chapters", text: "", page: 1, query: normalizeQuery("") }),
    ]);
    if (!popular.items.length || !latest.items.length) throw new Error(`${NAME} returned no discovery items.`);
    return {
      sections: [
        { id: "popular", title: "Most Popular", items: popular.items },
        { id: "latest", title: "Latest Updates", items: latest.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const latest = String(feedID || "").toLowerCase() === "latest";
    return listing({ order: latest ? "latest_chapters" : "popular", text: "", page, query: normalizeQuery("") });
  }

  const handlers = { searchResults, extractDetails, extractChapters, extractImages, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
