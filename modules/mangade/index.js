"use strict";

(() => {
  const SITE_URL = "https://mangade.io";
  const API_URL = "https://api.mangade.io";
  const NAME = "MangaDE";
  const JSON_HEADERS = {
    Accept: "application/json",
    Referer: `${SITE_URL}/`,
  };
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    Referer: `${SITE_URL}/`,
  };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_SPACING = 250;
  const GET_CACHE_TTL = 45_000;
  const DETAIL_CACHE_TTL = 15 * 60_000;
  const DETAIL_CACHE_MAX = 400;
  const PAGE_SIZE = 20;
  const WORKERS = 2;
  const ALLOWED_IMAGE_HOSTS = ["s3-load.ttr.group", "mangade.io", "api.mangade.io"];

  // CONTENT GATE. The site tags every title with genres. Titles carrying any of
  // these tags are removed from search and discovery and refused by details,
  // chapters and images. The listing API carries no genres and has no
  // "exclude genre" parameter, so every listed title is verified against its
  // own detail record. A title whose genres cannot be read, or that has no
  // genres at all, is treated as unverifiable and refused (fail closed).
  const BLOCKED_GENRES = new Set([
    "adult", "mature", "smut", "ecchi", "ecchi 2", "hentai", "erotica", "pornographic",
    "loli", "lolicon", "shota", "shotacon", "sexual violence", "doujinshi",
    "yaoi", "yaoi bl", "boys love", "bl", "suggestive", "sexy", "nsfw", "18", "r18", "r 18",
    "porn", "lemon", "sexual content",
    "shounen ai", "shoujo ai", "shonen ai", "shojo ai", "yuri", "harem", "reverse harem",
    "gender bender", "yaoi bl", "bara", "josei mature", "mature romance", "tl", "netorare", "ntr",
    "incest", "bdsm", "gore sexual", "sexual", "adults only",
  ]);

  // Second layer: some sexualised titles carry no adult genre tag, so titles
  // whose name contains an explicit word are refused as well.
  const BLOCKED_TITLE_PATTERN = /(?:\b(?:midara|hentai|erotic\w*|ero|sex|sexy|sexual\w*|lewd|nsfw|porn\w*|slut\w*|nude|naked|orgy|seduc\w*|lust\w*|mistress|affair|bedroom|secret class|adult|rape\w*|bestial\w*|incest\w*|bdsm|shibari\w*|breasts?|virgin|harem|haaremu|netor\w*|ntr|kinbaku|onaho|bitch\w*|prostitut\w*|escort|concubine|h kenkyuu|ecchi|yaoi|yuri|loli\w*|shota\w*|mature|smut)\b|netorare|haaremu)/i;

  // Third layer: the synopsis and tags are scanned for explicit vocabulary.
  // Many untagged titles are only identifiable this way.
  const BLOCKED_TEXT_PATTERN = /\b(?:sex|sexual\w*|sexy|sexless|erotic\w*|porn\w*|naked|nude|nudity|rape\w*|raping|incest\w*|prostitut\w*|brothel|breasts?|boobs?|seduc\w*|seductive|lust\w*|lewd|bdsm|orgasm\w*|aphrodisiac\w*|slut\w*|bestial\w*|shibari|bondage|fetish\w*|hentai|ecchi|smut\w*|netorare|cuck\w*|nsfw|one[- ]night stand|sleeping with|tl novel|virgin|molest\w*|groping|pervert\w*|perverted|horny|masturbat\w*|genital\w*|sexually|adult manga|18\+|r-?18|mature)\b/i;

  const getCache = new Map();
  const detailCache = new Map();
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
    return decodeEntities(String(value || "").replace(/<br\s*\/?\s*>/gi, "\n").replace(/<[^>]+>/g, ""))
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

  async function apiGet(path) {
    if (typeof globalThis.fetchv2 !== "function") {
      throw new Error(`${NAME} requires the fetchv2 bridge.`);
    }
    const url = `${API_URL}${path}`;
    const cached = getCache.get(url);
    if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.data;
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1200 * (attempt - 1));
      const wait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
      if (wait > 0) await sleep(wait);
      lastRequestAt = Date.now();
      let response = null;
      try {
        response = await globalThis.fetchv2(url, JSON_HEADERS, "GET", null, {
          followRedirects: true,
          maxBytesHint: 4 * 1024 * 1024,
          responseClass: "json",
        });
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        continue;
      }
      const status = Number(response && response.status);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        lastError = new Error(`${NAME} request failed with HTTP ${status || "error"}.`);
        if (status === 404) {
          const notFound = new Error(`${NAME} could not find the requested item.`);
          notFound.notFound = true;
          throw notFound;
        }
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) {
        throw new Error(`${NAME} response was dropped: ${response.dropReason || "size policy"}.`);
      }
      const body = await responseText(response);
      if (!body) {
        lastError = new Error(`${NAME} returned an empty response.`);
        continue;
      }
      if (/^\s*</.test(body)) {
        throw new Error(`${NAME} returned a challenge or unexpected page instead of API data.`);
      }
      let parsed;
      try {
        parsed = JSON.parse(body);
      } catch (_) {
        throw new Error(`${NAME} returned an unreadable API response.`);
      }
      if (!parsed || typeof parsed !== "object") throw new Error(`${NAME} returned an unexpected API response.`);
      if (parsed.success !== true) {
        const message = String(parsed.message || "").toLowerCase();
        if (message === "not found") {
          const notFound = new Error(`${NAME} could not find the requested item.`);
          notFound.notFound = true;
          throw notFound;
        }
        throw new Error(`${NAME} API reported an error: ${String(parsed.message || "unknown")}.`);
      }
      if (!parsed.data || typeof parsed.data !== "object") {
        throw new Error(`${NAME} API response had no data.`);
      }
      if (getCache.size >= 12) getCache.delete(getCache.keys().next().value);
      getCache.set(url, { at: Date.now(), data: parsed.data });
      return parsed.data;
    }
    throw lastError || new Error(`${NAME} request failed.`);
  }

  function normalizeGenre(value) {
    return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  function blockedGenre(genres) {
    // Whole-word match, so variants such as "Yuri (GL)" or "Mature Content" are caught too.
    return (genres || []).find((genre) => {
      const padded = ` ${normalizeGenre(genre)} `;
      for (const blocked of BLOCKED_GENRES) if (padded.includes(` ${blocked} `)) return true;
      return false;
    }) || null;
  }

  function genreNames(record) {
    const names = [];
    const add = (value) => {
      const text = String(value || "").trim();
      if (text && !names.includes(text)) names.push(text);
    };
    if (Array.isArray(record.genres)) {
      record.genres.forEach((genre) => add(genre && typeof genre === "object" ? genre.name : genre));
    }
    if (typeof record.genre_names === "string") record.genre_names.split(",").forEach(add);
    return names;
  }

  function assertAllowed(record) {
    if (!record || !Array.isArray(record.genres)) {
      throw new Error(`${NAME} title genres could not be read; refusing an unverifiable title.`);
    }
    const names = genreNames(record);
    if (!names.length) {
      throw new Error(`${NAME} title has no genre tags; refusing an unverifiable title.`);
    }
    const hit = blockedGenre(names);
    if (hit) {
      throw new Error(`${NAME} title is tagged "${hit}" and is not available in this module (adult/mature content is excluded).`);
    }
    if (BLOCKED_TITLE_PATTERN.test(decodeEntities(String(record.name || "")))) {
      throw new Error(`${NAME} title name is flagged as adult and is not available in this module (adult/mature content is excluded).`);
    }
    const extra = [record.description, record.tags, record.type, record.slug]
      .map((value) => (Array.isArray(value) ? value.join(" ") : String(value || "")))
      .join(" ");
    if (BLOCKED_TEXT_PATTERN.test(decodeEntities(extra).replace(/[-_]+/g, " "))) {
      throw new Error(`${NAME} title text is flagged as adult and is not available in this module (adult/mature content is excluded).`);
    }
    return names;
  }

  function comicIDFrom(value) {
    const input = String(value || "").trim();
    const match = input.match(/^(?:https:\/\/mangade\.io\/comic\/(?:[a-z0-9-]*-pid)?)?([0-9]{1,9})\/?(?:[?#].*)?$/i);
    if (!match) throw new Error("Invalid MangaDE title identifier.");
    return match[1];
  }

  function slugPart(value) {
    return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 120);
  }

  function comicHref(id, slug) {
    const clean = slugPart(slug);
    return `${SITE_URL}/comic/${clean ? `${clean}-` : ""}pid${id}`;
  }

  function chapterHref(comicID, comicSlug, chapter) {
    const clean = slugPart(comicSlug);
    const chapterSlug = slugPart(chapter.slug) || `chapter-${slugPart(chapter.chapter_number) || "x"}`;
    return `${SITE_URL}/comic/${clean ? `${clean}-` : ""}${comicID}/${chapterSlug}?chapterId=${chapter.id}`;
  }

  function parseChapterID(value) {
    const input = String(value || "").trim();
    const match = input.match(/^https:\/\/mangade\.io\/comic\/(?:[a-z0-9-]*?-)?([0-9]{1,9})\/[a-z0-9-]+\?chapterId=([0-9]{1,12})$/i);
    if (!match) throw new Error("Invalid MangaDE chapter identifier.");
    return { comicID: match[1], chapterID: match[2] };
  }

  // Strict RFC 3986 output: encode everything outside the unreserved/reserved
  // sets (spaces, brackets, non-ASCII, bare percent signs) and drop fragments.
  function strictURL(value) {
    let text = String(value || "").trim().replace(/#.*$/, "");
    text = text.replace(/%(?![0-9a-fA-F]{2})/g, "%25");
    text = text.replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/g, (char) => encodeURIComponent(char).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`));
    return text;
  }

  function absoluteHTTPS(value) {
    const input = decodeEntities(String(value || "")).trim();
    if (input.startsWith("https://")) return strictURL(input);
    if (input.startsWith("//")) return strictURL(`https:${input}`);
    return "";
  }

  function isoDate(value) {
    const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/);
    if (!match) return null;
    // The site publishes timestamps in UTC+7.
    const time = Date.UTC(+match[1], +match[2] - 1, +match[3], +match[4], +match[5], +match[6]) - 7 * 3600 * 1000;
    return Number.isFinite(time) ? new Date(time).toISOString() : null;
  }

  function normalizeStatus(value) {
    const text = String(value || "").trim();
    if (!text) return "Unknown";
    return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
  }

  async function loadComic(id) {
    const comicID = comicIDFrom(id);
    const cached = detailCache.get(comicID);
    if (cached && Date.now() - cached.at < DETAIL_CACHE_TTL) return cached.record;
    const record = await apiGet(`/api/comics/${comicID}/view`);
    if (String(record.id) !== comicID) throw new Error(`${NAME} returned a different title than requested.`);
    if (detailCache.size >= DETAIL_CACHE_MAX) detailCache.delete(detailCache.keys().next().value);
    detailCache.set(comicID, { at: Date.now(), record });
    return record;
  }

  function listItem(row) {
    const id = String(row.id || "");
    const title = cleanText(row.name);
    if (!/^[0-9]{1,9}$/.test(id) || !title) return null;
    const href = comicHref(id, row.slug);
    return { id: href, href, title, image: absoluteHTTPS(row.image) };
  }

  // Runs the content gate on every row. A row whose detail record cannot be
  // fetched or verified is dropped rather than shown.
  async function gateRows(rows) {
    const results = new Array(rows.length).fill(null);
    let next = 0;
    let verifiedFetches = 0;
    let lastError = null;
    async function worker() {
      while (next < rows.length) {
        const index = next;
        next += 1;
        const item = listItem(rows[index]);
        if (!item) continue;
        try {
          const record = await loadComic(rows[index].id);
          verifiedFetches += 1;
          assertAllowed(record);
          results[index] = item;
        } catch (error) {
          if (!(error instanceof Error) || !/refus|not available/.test(error.message)) lastError = error;
          else verifiedFetches += 1;
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(WORKERS, rows.length) }, worker));
    if (rows.length && !verifiedFetches && lastError) throw lastError;
    return results.filter(Boolean);
  }

  async function listComics(params, page) {
    const currentPage = Math.max(1, Number(page) || 1);
    const query = `page=${currentPage}&size=${PAGE_SIZE}${params ? `&${params}` : ""}`;
    const data = await apiGet(`/api/comics?${query}`);
    if (!Array.isArray(data.list)) throw new Error(`${NAME} listing was not recognised.`);
    const items = await gateRows(data.list);
    const totalPage = Number(data.totalPage);
    if (!Number.isFinite(totalPage)) throw new Error(`${NAME} listing did not report its page count.`);
    return { items, hasMore: currentPage < totalPage };
  }

  async function searchResults(query, page = 1) {
    const text = String(query || "").trim().slice(0, 200);
    if (text === "__feed:popular") return listComics("sort=most-viewed", page);
    if (text === "__feed:latest") return listComics("sort=newest", page);
    if (!text) return listComics("sort=most-viewed", page);
    return listComics(`name=${encodeURIComponent(text)}`, page);
  }

  async function extractDetails(id) {
    const record = await loadComic(id);
    const genres = assertAllowed(record);
    const href = comicHref(record.id, record.slug);
    const title = cleanText(record.name);
    if (!title) throw new Error(`${NAME} details did not contain a title.`);
    return {
      id: href,
      href,
      url: href,
      title,
      description: cleanText(record.description).replace(/\s+[0-9]+\.[0-9]+$/, ""),
      image: absoluteHTTPS(record.image),
      authors: [],
      author: "",
      genres,
      status: normalizeStatus(record.status),
    };
  }

  async function extractChapters(id) {
    const record = await loadComic(id);
    assertAllowed(record);
    const rows = Array.isArray(record.news_chapters) ? record.news_chapters : null;
    if (!rows) throw new Error(`${NAME} details did not include a chapter list.`);
    const chapters = [];
    const seen = new Set();
    for (const row of rows) {
      const chapterID = String(row && row.id || "");
      if (!/^[0-9]{1,12}$/.test(chapterID) || seen.has(chapterID)) continue;
      seen.add(chapterID);
      const number = Number(row.chapter_number);
      const href = chapterHref(record.id, record.slug, row);
      chapters.push({
        id: href,
        href,
        url: href,
        title: cleanText(row.name) || `Chapter ${row.chapter_number}`,
        number: Number.isFinite(number) ? number : null,
        releaseDate: isoDate(row.published_date),
        language: "en",
      });
    }
    if (!chapters.length) throw new Error(`${NAME} returned no chapters for this title.`);
    const declared = Number(record.total_chapters);
    if (Number.isFinite(declared) && chapters.length < declared) {
      throw new Error(`${NAME} chapter list was incomplete (${chapters.length} of ${declared}).`);
    }
    return chapters;
  }

  async function extractImages(id) {
    const { comicID, chapterID } = parseChapterID(id);
    // The chapter record carries no genres, so the owning title is verified and
    // must really list this chapter.
    const record = await loadComic(comicID);
    assertAllowed(record);
    const listed = (record.news_chapters || []).some((row) => String(row && row.id) === chapterID);
    if (!listed) throw new Error(`${NAME} chapter does not belong to the selected title.`);
    const data = await apiGet(`/api/chapters/${chapterID}/view`);
    if (String(data.id) !== chapterID) throw new Error(`${NAME} returned a different chapter than requested.`);
    if (!data.comic || String(data.comic.id) !== comicID) {
      throw new Error(`${NAME} chapter does not belong to the selected title.`);
    }
    const images = Array.isArray(data.chapter_images) ? data.chapter_images : [];
    const pages = [];
    for (const image of images) {
      const url = absoluteHTTPS(image && image.image);
      if (!url) continue;
      let host = "";
      try {
        host = new URL(url).hostname.toLowerCase();
      } catch (_) {
        continue;
      }
      if (!ALLOWED_IMAGE_HOSTS.includes(host)) {
        throw new Error(`${NAME} chapter image is hosted on an unexpected host (${host}).`);
      }
      pages.push({ url, headers: { ...IMAGE_HEADERS } });
    }
    if (!pages.length) throw new Error(`${NAME} chapter returned no readable pages.`);
    if (pages.length < images.length) {
      throw new Error(`${NAME} chapter page list was incomplete (${pages.length} of ${images.length}).`);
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
