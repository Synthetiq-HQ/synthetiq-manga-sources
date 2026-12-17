"use strict";

(() => {
  // MangaFreak (mangafreak.me, served from a "wwN" host). Plain server-rendered
  // HTML over fetchv2. Titles live at /Manga/<Slug>, chapters at
  // /Read1_<Slug>_<chapter>, page images on images.mangafreak.me.
  const SITE_NAME = "MangaFreak";
  const BASE_URL = "https://ww3.mangafreak.me";
  const IMAGE_ORIGIN = "https://images.mangafreak.me";
  const LANGUAGE = "en";
  const HTML_HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    Referer: `${BASE_URL}/`,
  };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 522, 524]);
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_SPACING = 300;
  const GET_CACHE_TTL = 45_000;
  const getCache = new Map();
  let nextSlot = 0;

  // CONTENT GATE. A title carrying any of these genre tags (compared after
  // lower-casing and stripping punctuation) is removed from search and discovery
  // and refused by details / chapters / images. Titles whose genres cannot be
  // read are refused too (fail closed).
  const BLOCKED_GENRES = new Set([
    "adult", "mature", "ecchi", "smut", "harem", "yaoi", "lolicon", "shotacon",
    "hentai", "erotica", "nsfw", "pornographic", "sexual violence", "doujinshi",
    "r18", "18", "gore",
  ]);
  const GENRE_CACHE_TTL = 30 * 60 * 1000;
  const GENRE_CACHE_MAX = 600;
  const genreCache = new Map();
  let exclusionCode = null;

  const FEEDS = {
    popular: { title: "Popular", path: "/Genre/All" },
    latest: { title: "Latest Updates", path: "/Latest_Releases" },
  };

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
      .replace(/�/g, " ")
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
      || /cf-browser-verification|id=["']challenge-form["']|\/cdn-cgi\/challenge-platform\/h\/[a-z]\/orchestrate|cf-turnstile/i.test(head);
  }

  async function reserveSlot() {
    const now = Date.now();
    const start = Math.max(now, nextSlot);
    nextSlot = start + MIN_REQUEST_SPACING;
    if (start > now) await sleep(start - now);
  }

  async function fetchDirect(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") {
      throw new Error(`${SITE_NAME} requires the fetchv2 bridge.`);
    }
    const cacheKey = `GET ${url}`;
    if (!options.noCache) {
      const cached = getCache.get(cacheKey);
      if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.body;
    }
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1000 * (attempt - 1));
      await reserveSlot();
      let response = null;
      try {
        response = await globalThis.fetchv2(
          url,
          { ...HTML_HEADERS, ...(options.headers || {}) },
          "GET",
          null,
          { followRedirects: true, maxBytesHint: options.maxBytesHint || null, responseClass: "html" },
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
          throw new Error(`${SITE_NAME} is showing a bot-check page (HTTP ${status}); it cannot be read without a browser.`);
        }
        lastError = new Error(`${SITE_NAME} request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) {
        throw new Error(`${SITE_NAME} response was dropped: ${response.dropReason || "size policy"}.`);
      }
      const body = await responseText(response);
      if (looksLikeChallenge(body)) {
        throw new Error(`${SITE_NAME} is showing a bot-check page; it cannot be read without a browser.`);
      }
      if (body && body.trim()) {
        if (!options.noCache) {
          if (getCache.size >= 16) getCache.delete(getCache.keys().next().value);
          getCache.set(cacheKey, { at: Date.now(), body });
        }
        return body;
      }
      lastError = new Error(`${SITE_NAME} returned an empty response.`);
    }
    throw lastError || new Error(`${SITE_NAME} request failed.`);
  }

  // --- identifiers -------------------------------------------------------------

  const HOST_PATTERN = "(?:https?:\\/\\/(?:[a-z0-9-]+\\.)?mangafreak\\.me)?";
  const SLUG = "[A-Za-z0-9_][A-Za-z0-9_.~%-]*";
  // Chapter suffix: 12, 12.5, 12_5, 22a (extras / parts are a trailing letter).
  const CHAPTER_SUFFIX = "[0-9]+(?:[._][0-9]+)?[a-z]?";

  function absoluteURL(value) {
    const input = String(value || "").trim();
    if (!input) return "";
    if (input.startsWith("https://")) return input;
    if (input.startsWith("//")) return `https:${input}`;
    if (input.startsWith("/")) return `${BASE_URL}${input}`;
    return "";
  }

  function normalizedSeriesURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^${HOST_PATTERN}\\/?Manga\\/(${SLUG})\\/?(?:[?#]|$)`, "i"));
    if (match) return `${BASE_URL}/Manga/${match[1]}`;
    if (new RegExp(`^${SLUG}$`).test(input)) return `${BASE_URL}/Manga/${input}`;
    throw new Error(`Invalid ${SITE_NAME} series identifier.`);
  }

  function seriesSlug(id) {
    return normalizedSeriesURL(id).slice(`${BASE_URL}/Manga/`.length);
  }

  function parseChapterURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^${HOST_PATTERN}\\/?Read1_(${SLUG}?)_(${CHAPTER_SUFFIX})\\/?(?:[?#]|$)`, "i"));
    if (!match) throw new Error(`Invalid ${SITE_NAME} chapter identifier.`);
    return { slug: match[1], suffix: match[2], id: `${BASE_URL}/Read1_${match[1]}_${match[2]}` };
  }

  // "Read1_Foo_12_5" is ambiguous (slug Foo_12 + chapter 5, or slug Foo +
  // chapter 12_5), so every plausible owner title is gate-checked.
  function chapterSlugCandidates(value) {
    const first = parseChapterURL(value);
    const candidates = [first.slug];
    const whole = `${first.slug}_${first.suffix}`;
    for (const match of whole.matchAll(/_(?=[0-9])/g)) {
      const slug = whole.slice(0, match.index);
      const rest = whole.slice(match.index + 1);
      if (slug && new RegExp(`^${CHAPTER_SUFFIX}$`, "i").test(rest) && !candidates.includes(slug)) candidates.push(slug);
    }
    return candidates;
  }

  function chapterNumberFromSuffix(suffix) {
    const match = String(suffix || "").match(/^([0-9]+)(?:[._]([0-9]+))?([a-z])?$/i);
    if (!match) return null;
    let number = Number(match[2] ? `${match[1]}.${match[2]}` : match[1]);
    // Parts / extras ("22a", "167e") sort right after their base chapter.
    if (match[3]) number += (match[3].toLowerCase().charCodeAt(0) - 96) / 100;
    return number;
  }

  function parseDate(text) {
    const match = stripHTML(text).match(/^(\d{4})[/-](\d{2})[/-](\d{2})/);
    return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
  }

  // --- content gate -----------------------------------------------------------

  function normalizeGenre(value) {
    return stripHTML(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  function blockedGenre(genres) {
    return (genres || []).find((genre) => BLOCKED_GENRES.has(normalizeGenre(genre))) || null;
  }

  // A title is only allowed when at least one genre is readable and none is blocked.
  function assertAllowedGenres(genres) {
    if (!genres || !genres.length) {
      throw new Error(`${SITE_NAME} title has no readable genre tags, so it cannot be verified and is not available in this module.`);
    }
    const hit = blockedGenre(genres);
    if (hit) {
      throw new Error(`${SITE_NAME} title is tagged "${hit}" and is not available in this module (adult/mature content is excluded).`);
    }
  }

  function genresFromAnchors(html) {
    return Array.from(String(html || "").matchAll(/<a\b[^>]*href=["']\/Genre\/[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi))
      .map((match) => stripHTML(match[1]))
      .filter(Boolean);
  }

  function genresFromTitlePage(html) {
    const block = String(html).match(/<div\b[^>]*class=["'][^"']*\bseries_sub_genre_list\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    return block ? genresFromAnchors(block[1]) : [];
  }

  async function genresForSlug(slug) {
    const key = slug.toLowerCase();
    const cached = genreCache.get(key);
    if (cached && Date.now() - cached.at < GENRE_CACHE_TTL) return cached.genres;
    const html = await fetchDirect(`${BASE_URL}/Manga/${slug}`, { maxBytesHint: 3 * 1024 * 1024 });
    const genres = genresFromTitlePage(html);
    if (genreCache.size >= GENRE_CACHE_MAX) genreCache.delete(genreCache.keys().next().value);
    genreCache.set(key, { at: Date.now(), genres });
    return genres;
  }

  // Listing cards (popular / latest) carry no genres, so every card is checked
  // against its title page. Cards that cannot be verified are dropped; if
  // nothing at all could be verified the error is surfaced instead.
  async function filterByTitlePage(items) {
    const kept = new Array(items.length).fill(false);
    let firstError = null;
    let verified = 0;
    let cursor = 0;
    const worker = async () => {
      while (cursor < items.length) {
        const index = cursor;
        cursor += 1;
        try {
          const genres = await genresForSlug(seriesSlug(items[index].id));
          verified += 1;
          kept[index] = genres.length > 0 && !blockedGenre(genres);
        } catch (error) {
          firstError = firstError || error;
        }
      }
    };
    await Promise.all([worker(), worker()]);
    if (items.length && !verified && firstError) throw firstError;
    return items.filter((_, index) => kept[index]);
  }

  // --- listings and search ---------------------------------------------------

  function coverFor(slug) {
    return `${IMAGE_ORIGIN}/manga_images/${slug.toLowerCase()}.jpg`;
  }

  function parseSearchHTML(html) {
    const items = [];
    const seen = new Set();
    const region = String(html).split(/<div\b[^>]*class=["']manga_result["'][^>]*>/i)[1] || "";
    const end = region.search(/<div\b[^>]*class=["']mangaka_result["']/i);
    const blocks = (end >= 0 ? region.slice(0, end) : region)
      .split(/<div\b[^>]*class=["']manga_search_item["'][^>]*>/i)
      .slice(1);
    for (const block of blocks) {
      const link = block.match(/<h3>\s*<a\b[^>]*href=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      let id;
      try { id = normalizedSeriesURL(decodeEntities(link[2])); } catch (_) { continue; }
      const title = stripHTML(link[3]);
      if (!title || seen.has(id)) continue;
      const img = block.match(/<img\b[^>]*>/i);
      const genreBlock = block.match(/<div>\s*((?:<a\b[^>]*href=["']\/Genre\/[^"']*["'][^>]*>[\s\S]*?<\/a>\s*,?\s*)+)<\/div>/i);
      seen.add(id);
      items.push({
        id,
        href: id,
        title,
        image: (img && absoluteURL(attribute(img[0], "src"))) || coverFor(seriesSlug(id)),
        genres: genreBlock ? genresFromAnchors(genreBlock[1]) : [],
      });
    }
    return items;
  }

  // /Genre/All/<n> ranking rows.
  function parseRankingHTML(html) {
    const items = [];
    const seen = new Set();
    const blocks = String(html).split(/<div\b[^>]*class=["']ranking_item["'][^>]*>/i).slice(1);
    for (const block of blocks) {
      const link = block.match(/<a\b[^>]*href=(["'])(\/Manga\/[^"']+)\1[^>]*>\s*<h3\b[^>]*>([\s\S]*?)<\/h3>/i);
      if (!link) continue;
      let id;
      try { id = normalizedSeriesURL(decodeEntities(link[2])); } catch (_) { continue; }
      const title = stripHTML(link[3]);
      if (!title || seen.has(id)) continue;
      const img = block.match(/<img\b[^>]*>/i);
      seen.add(id);
      items.push({ id, href: id, title, image: (img && absoluteURL(attribute(img[0], "src"))) || coverFor(seriesSlug(id)) });
    }
    return items;
  }

  // /Latest_Releases/<n> rows.
  function parseLatestHTML(html) {
    const items = [];
    const seen = new Set();
    const blocks = String(html).split(/<div\b[^>]*class=["']latest_releases_item["'][^>]*>/i).slice(1);
    for (const block of blocks) {
      const link = block.match(/<a\b[^>]*href=(["'])(\/Manga\/[^"']+)\1[^>]*>\s*<strong>([\s\S]*?)<\/strong>/i);
      if (!link) continue;
      let id;
      try { id = normalizedSeriesURL(decodeEntities(link[2])); } catch (_) { continue; }
      const title = stripHTML(link[3]);
      if (!title || seen.has(id)) continue;
      seen.add(id);
      items.push({ id, href: id, title, image: coverFor(seriesSlug(id)) });
    }
    return items;
  }

  function hasNextPage(html) {
    return /class=["']next_p["']/i.test(String(html));
  }

  function feedName(query) {
    const match = String(query || "").match(/^__feed:(\w+)$/);
    return match && FEEDS[match[1]] ? match[1] : null;
  }

  // The site's own advanced search can exclude genres (code per genre in page
  // order: 0 ignore, 1 include, 2 exclude). It is used only to keep blocked
  // titles from crowding out the single page of results; the per-row genre
  // check below is what enforces the gate. Falls back to the plain search.
  async function loadExclusionCode() {
    if (exclusionCode && Date.now() - exclusionCode.at < GENRE_CACHE_TTL) return exclusionCode.code;
    let code = "";
    try {
      const html = (await fetchDirect(`${BASE_URL}/Find`, { maxBytesHint: 1024 * 1024 })).replace(/<!--[\s\S]*?-->/g, "");
      const names = Array.from(html.matchAll(/<div\b[^>]*class=["']genreoption check0["'][^>]*>([\s\S]*?)<\/div>/gi))
        .map((match) => stripHTML(match[1]));
      const found = new Set(names.map(normalizeGenre).filter((name) => BLOCKED_GENRES.has(name)));
      if (names.length >= 20 && found.has("adult") && found.has("ecchi")) {
        code = names.map((name) => (BLOCKED_GENRES.has(normalizeGenre(name)) ? "2" : "0")).join("");
      }
    } catch (_) {
      code = "";
    }
    exclusionCode = { at: Date.now(), code };
    return code;
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const feed = feedName(query);
    const text = String(query || "").trim().slice(0, 200);
    if (!feed && !text) return { items: [], hasMore: false };

    if (feed) {
      const path = `${FEEDS[feed].path}/${currentPage}`;
      const html = await fetchDirect(`${BASE_URL}${path}`, { maxBytesHint: 2 * 1024 * 1024, allow404: currentPage > 1 });
      if (html === null) return { items: [], hasMore: false };
      const raw = feed === "latest" ? parseLatestHTML(html) : parseRankingHTML(html);
      if (!raw.length) {
        if (currentPage <= 1) throw new Error(`${SITE_NAME} ${feed} listing was not recognised (no results markup).`);
        return { items: [], hasMore: false };
      }
      const items = await filterByTitlePage(raw);
      return { items, hasMore: hasNextPage(html) };
    }

    // The site ignores any page parameter on search, so only the first page of
    // results is reachable.
    if (currentPage > 1) return { items: [], hasMore: false };
    const code = await loadExclusionCode();
    const encoded = encodeURIComponent(text);
    const url = code
      ? `${BASE_URL}/Find/${encoded}/Genre/${code}/Status/0/Type/0`
      : `${BASE_URL}/Find/${encoded}`;
    const html = await fetchDirect(url, { maxBytesHint: 2 * 1024 * 1024 });
    const raw = parseSearchHTML(html);
    if (!raw.length) {
      if (!/<div\b[^>]*class=["']manga_result["']/i.test(html) && !/class=["']search_result["']/i.test(html)) {
        throw new Error(`${SITE_NAME} search page was not recognised (no results markup).`);
      }
      return { items: [], hasMore: false };
    }
    // A row without readable genres cannot be verified and is refused.
    const items = raw
      .filter((item) => item.genres.length > 0 && !blockedGenre(item.genres))
      .map(({ genres, ...item }) => item);
    return { items, hasMore: false };
  }

  // --- details -----------------------------------------------------------------

  function labelledValue(html, label) {
    const match = String(html).match(new RegExp(`<div>\\s*${label}\\s*:\\s*([\\s\\S]*?)<\\/div>`, "i"));
    return match ? stripHTML(match[1]) : "";
  }

  function parseDetailsHTML(html, id) {
    const info = String(html).match(/<div\b[^>]*class=["']manga_series_data["'][^>]*>([\s\S]*?)<div\b[^>]*class=["']series_sub_chapter_list["']/i);
    const heading = (info ? info[1] : String(html)).match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    const title = stripHTML(heading ? heading[1] : "");
    if (!title) throw new Error(`${SITE_NAME} details did not contain a title.`);

    const genres = genresFromTitlePage(html);
    assertAllowedGenres(genres);

    const cover = String(html).match(/<div\b[^>]*class=["']manga_series_image["'][^>]*>[\s\S]*?(<img\b[^>]*>)/i);
    const image = (cover && absoluteURL(attribute(cover[1], "src")))
      || absoluteURL(decodeEntities((String(html).match(/og:image"\s+content="([^"]+)"/i) || [])[1] || ""))
      || coverFor(seriesSlug(id));

    const infoHTML = info ? info[1] : "";
    const authors = [];
    for (const label of ["Written By", "Illustrated By"]) {
      for (const name of labelledValue(infoHTML, label).split(/\s*(?:&|\/|;)\s*|\s+and\s+/i)) {
        if (name && !authors.includes(name)) authors.push(name);
      }
    }
    const statusText = stripHTML((infoHTML.match(/<div>\s*This is\s*([\s\S]*?)\s*series\s*<\/div>/i) || [])[1] || "");
    const status = /on-?going/i.test(statusText) ? "Ongoing" : /complet/i.test(statusText) ? "Completed" : statusText ? statusText : "Unknown";

    const synopsis = String(html).match(/<div\b[^>]*class=["']manga_series_description["'][^>]*>([\s\S]*?)<\/div>\s*<\/div>/i);
    const description = synopsis
      ? decodeEntities(stripHTML((synopsis[1].match(/<p>([\s\S]*?)<\/p>/i) || [])[1] || "")) // the site double-encodes quotes
      : decodeEntities((String(html).match(/og:description"\s+content="([^"]*)"/i) || [])[1] || "").trim();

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

  function ownChapterPattern(slug) {
    const escaped = slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`^${HOST_PATTERN}\\/?Read1_${escaped}_(${CHAPTER_SUFFIX})\\/?(?:[?#]|$)`, "i");
  }

  // Only this title's chapters: the id must be Read1_<this slug>_<chapter>, so
  // sibling titles whose slug extends this one ("One_Piece_Colored") are never
  // mixed in. The result is newest first.
  function parseChaptersHTML(html, seriesURL) {
    const slug = seriesSlug(seriesURL);
    const seriesPrefix = `${BASE_URL}/Read1_${slug}_`.toLowerCase();
    const ownPattern = ownChapterPattern(slug);
    const chapters = [];
    const seen = new Set();
    const rows = String(html).match(/<tr>[\s\S]*?<\/tr>/gi) || [];
    for (const row of rows) {
      const link = row.match(/<a\b[^>]*class=["']chapter-link["'][^>]*href=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/i)
        || row.match(/<a\b[^>]*href=(["'])([^"']+)\1[^>]*class=["']chapter-link["'][^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      const own = decodeEntities(link[2]).trim().match(ownPattern);
      if (!own) continue;
      const id = `${BASE_URL}/Read1_${slug}_${own[1]}`;
      if (!id.toLowerCase().startsWith(seriesPrefix) || seen.has(id.toLowerCase())) continue;
      const title = stripHTML(link[3]) || `Chapter ${own[1]}`;
      const date = row.match(/<td>\s*(\d{4}[/-]\d{2}[/-]\d{2})\s*<\/td>/i);
      seen.add(id.toLowerCase());
      chapters.push({
        id,
        href: id,
        url: id,
        title,
        number: chapterNumberFromSuffix(own[1]),
        releaseDate: date ? parseDate(date[1]) : null,
        language: LANGUAGE,
      });
    }
    // Newest first. The sort is stable, so equal numbers keep reversed site order.
    return chapters.reverse().sort((a, b) => (b.number ?? -1) - (a.number ?? -1));
  }

  // The latest-chapter strip at the top of the page names the newest chapters;
  // they must all be present in the full table, which proves it was not cut off.
  function latestStripIDs(html, seriesURL) {
    const slug = seriesSlug(seriesURL);
    const ownPattern = ownChapterPattern(slug);
    const block = String(html).match(/<div\b[^>]*class=["']series_sub_chapter_list["'][^>]*>([\s\S]*?)<\/div>\s*<\/div>/i);
    const ids = [];
    for (const match of (block ? block[1] : "").matchAll(/href=["']([^"']+)["']/gi)) {
      const own = decodeEntities(match[1]).trim().match(ownPattern);
      if (own) ids.push(`${BASE_URL}/Read1_${slug}_${own[1]}`.toLowerCase());
    }
    return ids;
  }

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    return parseDetailsHTML(await fetchDirect(href, { maxBytesHint: 3 * 1024 * 1024 }), href);
  }

  async function extractChapters(id) {
    const href = normalizedSeriesURL(id);
    const page = await fetchDirect(href, { maxBytesHint: 6 * 1024 * 1024 });
    assertAllowedGenres(genresFromTitlePage(page));
    if (!/<table\b/i.test(page)) throw new Error(`${SITE_NAME} returned no chapters for this series.`);
    if (!/<\/table>/i.test(page)) throw new Error(`${SITE_NAME} chapter list looks truncated.`);
    const chapters = parseChaptersHTML(page, href);
    if (!chapters.length) throw new Error(`${SITE_NAME} returned no chapters for this series.`);
    const have = new Set(chapters.map((chapter) => chapter.id.toLowerCase()));
    const missing = latestStripIDs(page, href).filter((chapterID) => !have.has(chapterID));
    if (missing.length) throw new Error(`${SITE_NAME} chapter list is incomplete (missing ${missing.length} recent chapters).`);
    return chapters;
  }

  // --- images --------------------------------------------------------------------

  function parseImagesHTML(html) {
    const pages = [];
    const seen = new Set();
    const pattern = /<img\b[^>]*\bid=["']gohere["'][^>]*>/gi;
    let match;
    while ((match = pattern.exec(String(html))) !== null) {
      const url = absoluteURL(attribute(match[0], "src"));
      if (!url.startsWith("https://") || seen.has(url)) continue;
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
    const chapter = parseChapterURL(id);
    // Chapter pages carry no genre tags; the owning title page is the gate.
    // Every candidate owner that exists must pass, and at least one must exist.
    let checked = 0;
    let lastError = null;
    for (const slug of chapterSlugCandidates(id)) {
      let genres;
      try { genres = await genresForSlug(slug); } catch (error) { lastError = error; continue; }
      // A candidate without genre tags is a stub / different title, not an owner.
      try { assertAllowedGenres(genres); } catch (error) {
        if (genres && genres.length) throw error;
        lastError = error;
        continue;
      }
      checked += 1;
    }
    if (!checked) throw lastError || new Error(`${SITE_NAME} chapter owner could not be verified.`);
    const html = await fetchDirect(chapter.id, { maxBytesHint: 4 * 1024 * 1024 });
    const pages = parseImagesHTML(html);
    if (!pages.length) throw new Error(`${SITE_NAME} chapter returned no readable pages.`);
    const advertised = html.match(/\bof\s+(\d+)\s*<\/div>/i);
    if (advertised && pages.length < Number(advertised[1])) {
      throw new Error(`${SITE_NAME} chapter returned ${pages.length} of ${advertised[1]} pages.`);
    }
    return pages;
  }

  // --- discovery -----------------------------------------------------------------

  async function discoveryHome() {
    const sections = [];
    for (const [feed, config] of Object.entries(FEEDS)) {
      const result = await searchResults(`__feed:${feed}`, 1);
      sections.push({ id: feed, title: config.title, items: result.items });
    }
    return { sections };
  }

  async function discoveryFeed(feedID, page = 1) {
    const requested = String(feedID || "").toLowerCase();
    const feed = FEEDS[requested] ? requested : "popular";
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
