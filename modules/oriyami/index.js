"use strict";

(() => {
  const BASE_URL = "https://oriyami.com";
  const API_URL = "https://api.oriyami.com/api/mangas";
  const NAME = "OriYami";
  const CDN_HOST = "cdn.oriyami.com";
  const JSON_HEADERS = { Accept: "application/json", Referer: `${BASE_URL}/` };
  const IMAGE_HEADERS = { Accept: "image/avif,image/webp,image/*,*/*", Referer: `${BASE_URL}/` };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_SPACING = 250;
  const GET_CACHE_TTL = 45_000;
  const DETAIL_CACHE_TTL = 10 * 60_000;
  const PAGE_SIZE = 18;
  const VERIFY_BATCH = 3;
  const SLUG_PATTERN = "[a-z0-9][a-z0-9-]{0,200}";

  // CONTENT GATE. The site mixes adult and ecchi titles into every listing and
  // has no working server-side exclusion for search. Every title is checked
  // against its genre list; a title with a blocked genre, or with no genre
  // list at all, is removed from search and discovery and refused by details,
  // chapters and images (fail closed).
  const BLOCKED_GENRES = new Set([
    "adult", "ecchi", "erotica", "hentai", "smut", "mature", "mature romance", "pornographic",
    "nsfw", "sex", "sexual content", "sexual violence", "magical sex shift", "loli", "lolicon",
    "shotacon", "harem", "reverse harem", "incest", "infidelity", "yaoi", "r18", "r 18",
    "lemon", "student teacher relationship", "doujinshi", "based on a doujinshi",
  ]);
  const BLOCKED_TITLE = /\b(hentai|porn|porno|erotic|erotica|nsfw|lewd|smut|xxx|harem|bitch|slut|futa)\b/i;

  const getCache = new Map();
  const detailCache = new Map();
  let lastRequestAt = 0;

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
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

  async function fetchJSON(url, maxBytesHint) {
    if (typeof globalThis.fetchv2 !== "function") {
      throw new Error(`${NAME} requires the fetchv2 bridge.`);
    }
    const cached = getCache.get(url);
    if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.value;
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
          maxBytesHint: maxBytesHint || 4 * 1024 * 1024,
          responseClass: "json",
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
      if (response.bodyDropped) {
        throw new Error(`${NAME} response was dropped: ${response.dropReason || "size policy"}.`);
      }
      const body = await responseText(response);
      if (!body) {
        lastError = new Error(`${NAME} returned an empty response.`);
        continue;
      }
      if (/^\s*</.test(body) || /challenge-platform|cf-turnstile|Just a moment\.\.\./i.test(body.slice(0, 4000))) {
        throw new Error(`${NAME} returned a challenge or unexpected page instead of API data.`);
      }
      let value;
      try {
        value = JSON.parse(body);
      } catch (_) {
        lastError = new Error(`${NAME} returned malformed JSON.`);
        continue;
      }
      if (!value || typeof value !== "object") {
        lastError = new Error(`${NAME} returned an unexpected JSON shape.`);
        continue;
      }
      if (getCache.size >= 16) getCache.delete(getCache.keys().next().value);
      getCache.set(url, { at: Date.now(), value });
      return value;
    }
    throw lastError || new Error(`${NAME} request failed.`);
  }

  function normalizeGenre(value) {
    return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  // Returns the reason a title must be hidden, or "" when it may be served.
  function blockReason(genres, title) {
    if (!Array.isArray(genres) || !genres.length) return "it has no genre list to check";
    const hit = genres.find((genre) => BLOCKED_GENRES.has(normalizeGenre(genre)));
    if (hit) return `it is tagged ${hit}`;
    if (BLOCKED_TITLE.test(String(title || ""))) return "its title is flagged as adult";
    return "";
  }

  function typePath(type) {
    const value = String(type || "manga").toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    return value || "manga";
  }

  function slugFrom(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https://oriyami\\.com/[a-z0-9-]+/)?(${SLUG_PATTERN})(?:/chapter-[^/?#]+)?/?(?:[?#].*)?$`, "i"));
    if (!match) throw new Error(`Invalid ${NAME} title identifier.`);
    return match[1].toLowerCase();
  }

  function titleHref(slug, type) {
    return `${BASE_URL}/${typePath(type)}/${slug}`;
  }

  function chapterRef(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https://oriyami\\.com/[a-z0-9-]+/)(${SLUG_PATTERN})/chapter-([0-9A-Za-z][0-9A-Za-z._-]{0,30})/?$`, "i"));
    if (!match) throw new Error(`Invalid ${NAME} chapter identifier.`);
    return { slug: match[1].toLowerCase(), number: match[2], href: input.replace(/\/$/, "") };
  }

  function coverURL(value) {
    const input = String(value || "").trim();
    if (!input) return "";
    try {
      const url = new URL(input);
      return url.protocol === "https:" && url.hostname === CDN_HOST ? url.href : "";
    } catch (_) {
      return "";
    }
  }

  function normalizeStatus(value) {
    const text = String(value || "").trim();
    return text ? text.charAt(0).toUpperCase() + text.slice(1).toLowerCase() : "Unknown";
  }

  function chapterNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function isoDate(value) {
    if (!value) return null;
    const time = Date.parse(value);
    return Number.isFinite(time) ? new Date(time).toISOString() : null;
  }

  function cardFrom(row) {
    const slug = row && typeof row.slug === "string" ? row.slug.toLowerCase() : "";
    const title = row && typeof row.title === "string" ? row.title.trim() : "";
    if (!title || !new RegExp(`^${SLUG_PATTERN}$`).test(slug)) return null;
    const href = titleHref(slug, row.type);
    return { id: href, href, title, image: coverURL(row.cover_url), slug };
  }

  function publicCard(card) {
    const { slug, ...rest } = card;
    return rest;
  }

  // Detail record for a slug (cached). Always re-checked against the gate.
  async function loadDetail(slug) {
    const cached = detailCache.get(slug);
    if (cached && Date.now() - cached.at < DETAIL_CACHE_TTL) return cached.value;
    const data = await fetchJSON(`${API_URL}/${encodeURIComponent(slug)}/`, 8 * 1024 * 1024);
    if (typeof data.slug !== "string" || data.slug.toLowerCase() !== slug) {
      throw new Error(`${NAME} returned a different title than requested.`);
    }
    if (!data.title) throw new Error(`${NAME} details did not contain a title.`);
    if (detailCache.size >= 200) detailCache.delete(detailCache.keys().next().value);
    detailCache.set(slug, { at: Date.now(), value: data });
    return data;
  }

  async function allowedDetail(slug) {
    const data = await loadDetail(slug);
    const reason = blockReason(data.genres, data.title);
    if (reason) throw new Error(`${NAME} title is not available in this module because ${reason}.`);
    return data;
  }

  // Search and recently-updated rows carry no genres: confirm each one through
  // its detail record. A row that cannot be confirmed is dropped, never shown.
  async function verifyCards(cards) {
    const kept = [];
    let failures = 0;
    let firstError = null;
    for (let index = 0; index < cards.length; index += VERIFY_BATCH) {
      const batch = cards.slice(index, index + VERIFY_BATCH);
      const results = await Promise.all(batch.map(async (card) => {
        try {
          const data = await loadDetail(card.slug);
          return blockReason(data.genres, data.title) ? null : card;
        } catch (error) {
          failures += 1;
          firstError = firstError || error;
          return null;
        }
      }));
      for (const card of results) if (card) kept.push(card);
    }
    if (cards.length && failures === cards.length) throw firstError || new Error(`${NAME} could not verify results.`);
    return kept;
  }

  function dedupe(cards) {
    const seen = new Set();
    return cards.filter((card) => {
      if (!card || seen.has(card.slug)) return false;
      seen.add(card.slug);
      return true;
    });
  }

  function requireResults(data, label) {
    if (!Array.isArray(data.results)) throw new Error(`${NAME} ${label} response had no results list.`);
    return data.results;
  }

  async function searchResults(query, page = 1) {
    const text = String(query || "").trim().slice(0, 200);
    const current = Math.max(1, Number(page) || 1);
    if (text === "__feed:popular") return popularFeed(current);
    if (text === "__feed:latest") return latestFeed(current);
    if (!text) return popularFeed(current);
    // The search endpoint returns one page of best matches and has no paging.
    if (current > 1) return { items: [], hasMore: false };
    const data = await fetchJSON(`${API_URL}/search/?q=${encodeURIComponent(text)}`);
    const cards = dedupe(requireResults(data, "search").map(cardFrom));
    const kept = await verifyCards(cards);
    return { items: kept.map(publicCard), hasMore: false };
  }

  async function popularFeed(page) {
    const data = await fetchJSON(`${API_URL}/popular-list/?page=${page}&page_size=${PAGE_SIZE}`);
    const rows = requireResults(data, "popular");
    const cards = dedupe(rows.filter((row) => !blockReason(row.genres, row.title)).map(cardFrom));
    return { items: cards.map(publicCard), hasMore: Boolean(data.has_next) || (Number(data.count) > page * PAGE_SIZE) };
  }

  async function latestFeed(page) {
    const data = await fetchJSON(`${API_URL}/recently-updated/?page=${page}&page_size=${PAGE_SIZE}`);
    const rows = requireResults(data, "latest");
    const cards = dedupe(rows.map(cardFrom));
    const kept = await verifyCards(cards);
    const total = Number(data.count);
    const hasMore = Boolean(data.has_next) || (Number.isFinite(total) && total > page * PAGE_SIZE);
    return { items: kept.map(publicCard), hasMore };
  }

  async function extractDetails(id) {
    const slug = slugFrom(id);
    const data = await allowedDetail(slug);
    const href = titleHref(slug, data.type);
    const authors = Array.isArray(data.mangakas) ? data.mangakas.filter(Boolean).map(String) : [];
    return {
      id: href,
      href,
      url: href,
      title: String(data.title).trim(),
      description: String(data.synopsis || data.meta_description || "").trim(),
      image: coverURL(data.cover_url),
      authors,
      author: authors.join(", "),
      genres: data.genres.map(String),
      status: normalizeStatus(data.status),
    };
  }

  async function extractChapters(id) {
    const slug = slugFrom(id);
    const data = await allowedDetail(slug);
    const scans = Array.isArray(data.scans) ? data.scans : [];
    const base = titleHref(slug, data.type);
    const chapters = [];
    const seen = new Set();
    for (const scan of scans) {
      if (!scan || scan.kind !== "Chapter") continue;
      const number = String(scan.number === undefined || scan.number === null ? "" : scan.number).trim();
      if (!/^[0-9A-Za-z][0-9A-Za-z._-]{0,30}$/.test(number) || seen.has(number)) continue;
      seen.add(number);
      const href = `${base}/chapter-${number}`;
      chapters.push({
        id: href,
        href,
        url: href,
        title: `Chapter ${scan.label || number}`,
        number: chapterNumber(number),
        releaseDate: isoDate(scan.published_at || scan.created_at),
        language: scan.lang || "en",
      });
    }
    if (!chapters.length) throw new Error(`${NAME} returned no chapters for this title.`);
    const expected = Number(data.chapters_count);
    if (Number.isFinite(expected) && chapters.length < expected) {
      throw new Error(`${NAME} chapter list was incomplete (${chapters.length} of ${expected}).`);
    }
    return chapters;
  }

  async function extractImages(id) {
    const ref = chapterRef(id);
    await allowedDetail(ref.slug);
    const data = await fetchJSON(
      `${API_URL}/${encodeURIComponent(ref.slug)}/chapters/${encodeURIComponent(ref.number)}/`,
      6 * 1024 * 1024,
    );
    if (!data.manga || String(data.manga.slug || "").toLowerCase() !== ref.slug) {
      throw new Error(`${NAME} returned a chapter for a different title.`);
    }
    const rows = Array.isArray(data.pages) ? data.pages.slice() : [];
    rows.sort((a, b) => Number(a.index) - Number(b.index));
    const pages = [];
    for (const row of rows) {
      let url = null;
      try {
        url = new URL(String(row && row.image_url));
      } catch (_) {
        url = null;
      }
      if (!url || url.protocol !== "https:" || url.hostname !== CDN_HOST) {
        throw new Error(`${NAME} chapter contained an unexpected image URL.`);
      }
      pages.push({ url: url.href, headers: { ...IMAGE_HEADERS } });
    }
    if (!pages.length) throw new Error(`${NAME} chapter returned no readable pages.`);
    const declared = Number(data.total_pages);
    if (Number.isFinite(declared) && declared !== pages.length) {
      throw new Error(`${NAME} chapter page list was incomplete (${pages.length} of ${declared}).`);
    }
    return pages;
  }

  async function discoveryHome() {
    const popular = await popularFeed(1);
    const latest = await latestFeed(1);
    return {
      sections: [
        { id: "popular", title: "Popular", items: popular.items },
        { id: "latest", title: "Latest Updates", items: latest.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const current = Math.max(1, Number(page) || 1);
    return String(feedID || "").toLowerCase() === "latest" ? latestFeed(current) : popularFeed(current);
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
