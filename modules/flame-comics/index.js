"use strict";

(() => {
  const BASE_URL = "https://flamecomics.xyz";
  const CDN_URL = "https://cdn.flamecomics.xyz";
  const PAGE_HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    Referer: `${BASE_URL}/`,
  };
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    Referer: `${BASE_URL}/`,
  };
  const PAGE_SIZE = 20;
  const SEARCH_LIMIT = 200;
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_SPACING = 400;
  const CATALOGUE_TTL = 10 * 60 * 1000;

  // Content gate (fail closed). Only readable image series are listed: type
  // Manga / Manhwa / Manhua / Comic, English. A series is shown only when the
  // site lists at least one category for it and none of them is on the
  // blocked list, and its title has no adult marker. Anything unreadable is
  // refused. The same gate runs again on the series page (details/chapters)
  // and on the chapter page (images), using the categories found there.
  const READABLE_TYPES = new Set(["manga", "manhwa", "manhua", "comic"]);
  const EXCLUDED_CATEGORIES = new Set([
    "adult", "mature", "smut", "ecchi", "ecchi comedy", "hentai", "erotica", "pornographic",
    "lolicon", "shotacon", "yaoi", "yuri", "shoujo ai", "shounen ai", "shonen ai", "shojo ai",
    "girls love", "boys love", "doujinshi", "nsfw", "sexual violence",
  ]);
  const ADULT_TEXT_PATTERN = /hentai|porn|nsfw|erotic|\bsex|smut|ecchi|lolicon|shotacon|\bloli\b|\bshota\b|r-?18|\b18\s*\+|adult|mature|netorare|\bntr\b|yaoi|\byuri\b|doujin/i;

  let catalogueCache = null;
  let homeCache = null;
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
      .replace(/[ \t\u00a0]+/g, " ")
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

  function looksLikeChallenge(html) {
    if (/<title>\s*(?:Just a moment|Attention Required)/i.test(html)) return true;
    // Real pages always carry their data block; marker words alone (they can
    // appear inside page data) do not make a page a challenge.
    return !html.includes('id="__NEXT_DATA__"') && /cf-challenge|challenge-platform|cf_chl_opt|turnstile/i.test(html);
  }

  async function fetchHTML(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") {
      throw new Error("Flame Comics requires the fetchv2 bridge.");
    }
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1000 * (attempt - 1));
      const spacingWait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
      if (spacingWait > 0) await sleep(spacingWait);
      lastRequestAt = Date.now();
      let response = null;
      try {
        response = await globalThis.fetchv2(url, { ...PAGE_HEADERS }, "GET", null, {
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
        lastError = new Error(`Flame Comics request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) {
        throw new Error(`Flame Comics response was dropped: ${response.dropReason || "size policy"}.`);
      }
      const body = await responseText(response);
      if (!body) {
        lastError = new Error("Flame Comics returned an empty response.");
        continue;
      }
      if (looksLikeChallenge(body)) {
        throw new Error("Flame Comics returned a bot-check page instead of content.");
      }
      return body;
    }
    throw lastError || new Error("Flame Comics request failed.");
  }

  // The site is a Next.js pages-router app; every page carries its data as JSON
  // in <script id="__NEXT_DATA__">. Nothing is evaluated: the JSON is parsed.
  function nextData(html) {
    const marker = html.indexOf('id="__NEXT_DATA__"');
    if (marker === -1) throw new Error("Flame Comics page did not contain its data block.");
    const start = html.indexOf(">", marker);
    const end = html.indexOf("</script>", start);
    if (start === -1 || end === -1) throw new Error("Flame Comics data block was incomplete.");
    let parsed;
    try {
      parsed = JSON.parse(html.slice(start + 1, end));
    } catch (_) {
      throw new Error("Flame Comics data block was not valid JSON.");
    }
    const props = parsed && parsed.props && parsed.props.pageProps;
    if (!props || typeof props !== "object") throw new Error("Flame Comics data block had no page data.");
    return props;
  }

  // Strict RFC 3986 output: unsafe characters and bare "%" are percent-encoded.
  function strictURL(value) {
    return String(value)
      .replace(/%(?![0-9A-Fa-f]{2})/g, "%25")
      .replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/gu, (character) => {
        try { return encodeURIComponent(character); } catch (_) { return "%EF%BF%BD"; }
      });
  }

  function seriesNumber(value) {
    const input = String(value === undefined || value === null ? "" : value).trim();
    const match = input.match(/^(?:https?:\/\/flamecomics\.xyz)?\/?(?:series\/)?([1-9][0-9]{0,8})(?:\/|$|[?#])/i);
    if (!match) throw new Error("Invalid Flame Comics series identifier.");
    return match[1];
  }

  function seriesURL(value) {
    return `${BASE_URL}/series/${seriesNumber(value)}`;
  }

  // Chapter id: https://flamecomics.xyz/series/<series id>/<chapter token>
  function parseChapterID(value) {
    const input = String(value || "").trim();
    const match = input.match(/^(?:https?:\/\/flamecomics\.xyz)?\/?series\/([1-9][0-9]{0,8})\/([A-Za-z0-9]{8,40})\/?(?:[?#].*)?$/i);
    if (!match) throw new Error("Invalid Flame Comics chapter identifier.");
    return { series: match[1], token: match[2], id: `${BASE_URL}/series/${match[1]}/${match[2]}` };
  }

  function coverURL(id, cover) {
    const name = String(cover || "").trim();
    if (!name || /[\/\\]/.test(name) || name.startsWith(".")) return "";
    return strictURL(`${CDN_URL}/uploads/images/series/${id}/${name}`);
  }

  function normalizeCategory(value) {
    return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  // Returns { ok, reason }. Fails closed on an empty category list.
  function judge(title, categories) {
    const list = Array.isArray(categories) ? categories.filter((entry) => typeof entry === "string" && entry.trim()) : [];
    if (!list.length) return { ok: false, reason: "its categories could not be read" };
    const blocked = list.filter((entry) => EXCLUDED_CATEGORIES.has(normalizeCategory(entry)));
    if (blocked.length) return { ok: false, reason: `category ${blocked.join(", ")}` };
    if (!title || typeof title !== "string") return { ok: false, reason: "its title could not be read" };
    if (ADULT_TEXT_PATTERN.test(title)) return { ok: false, reason: "its title carries an adult marker" };
    return { ok: true, reason: "" };
  }

  function requireSafe(title, categories) {
    const verdict = judge(title, categories);
    if (!verdict.ok) throw new Error(`Flame Comics series is excluded by content policy (${verdict.reason}).`);
  }

  function readableEntry(entry) {
    if (!entry || typeof entry !== "object") return false;
    if (!Number.isInteger(entry.series_id) || entry.series_id <= 0) return false;
    if (!READABLE_TYPES.has(String(entry.type || "").toLowerCase())) return false;
    if (String(entry.language || "").toLowerCase() !== "english") return false;
    // Announced-only series have no chapters yet; the listing carries no chapter count.
    if (/^coming soon$/i.test(String(entry.status || "").trim())) return false;
    return judge(entry.title, entry.categories).ok;
  }

  function toItem(entry) {
    const id = `${BASE_URL}/series/${entry.series_id}`;
    return { id, href: id, title: cleanText(entry.title), image: coverURL(entry.series_id, entry.cover) };
  }

  // The whole catalogue (about 170 series) is one /browse page. It is cached
  // briefly so discovery, search and feeds share a single request.
  async function loadCatalogue() {
    if (catalogueCache && Date.now() - catalogueCache.at < CATALOGUE_TTL) return catalogueCache.entries;
    const props = nextData(await fetchHTML(`${BASE_URL}/browse`, { maxBytesHint: 8 * 1024 * 1024 }));
    if (!Array.isArray(props.series) || !props.series.length) {
      throw new Error("Flame Comics catalogue was empty.");
    }
    const entries = props.series.filter(readableEntry);
    if (!entries.length) throw new Error("Flame Comics catalogue had no readable series.");
    catalogueCache = { at: Date.now(), entries };
    return entries;
  }

  function byPopularity(a, b) {
    const ar = Number.isFinite(a.popularityRank) ? a.popularityRank : 1e9;
    const br = Number.isFinite(b.popularityRank) ? b.popularityRank : 1e9;
    return ar - br || (b.likes || 0) - (a.likes || 0);
  }

  async function latestOrder() {
    if (homeCache && Date.now() - homeCache.at < CATALOGUE_TTL) return homeCache.ids;
    const props = nextData(await fetchHTML(`${BASE_URL}/`, { maxBytesHint: 4 * 1024 * 1024 }));
    const blocks = (props.latestEntries && props.latestEntries.blocks) || [];
    const ids = [];
    for (const block of blocks) {
      for (const series of (block && block.series) || []) {
        if (Number.isInteger(series.series_id) && !ids.includes(series.series_id)) ids.push(series.series_id);
      }
    }
    if (!ids.length) throw new Error("Flame Comics home page listed no latest series.");
    homeCache = { at: Date.now(), ids };
    return ids;
  }

  function pageOf(entries, page) {
    const current = Math.max(1, Number(page) || 1);
    const start = (current - 1) * PAGE_SIZE;
    return {
      items: entries.slice(start, start + PAGE_SIZE).map(toItem),
      hasMore: start + PAGE_SIZE < entries.length,
    };
  }

  function queryText(query) {
    if (query && typeof query === "object") return String(query.text || query.query || "");
    return String(query || "");
  }

  async function popularEntries() {
    return (await loadCatalogue()).slice().sort(byPopularity);
  }

  async function latestEntries() {
    const catalogue = await loadCatalogue();
    const byID = new Map(catalogue.map((entry) => [entry.series_id, entry]));
    const ordered = [];
    for (const id of await latestOrder()) {
      if (byID.has(id)) {
        ordered.push(byID.get(id));
        byID.delete(id);
      }
    }
    // Series missing from the home page follow, most recently edited first.
    return ordered.concat(Array.from(byID.values()).sort((a, b) => (b.last_edit || 0) - (a.last_edit || 0)));
  }

  async function searchResults(query, page = 1) {
    const text = queryText(query).toLowerCase().replace(/\s+/g, " ").trim().slice(0, SEARCH_LIMIT);
    const words = text.split(" ").filter(Boolean);
    const entries = await popularEntries();
    const matches = words.length
      ? entries.filter((entry) => {
        const title = String(entry.title).toLowerCase();
        return words.every((word) => title.includes(word));
      })
      : entries;
    return pageOf(matches, page);
  }

  async function discoveryHome() {
    const popular = pageOf(await popularEntries(), 1).items.slice(0, 12);
    let latest = [];
    try {
      latest = pageOf(await latestEntries(), 1).items.slice(0, 12);
    } catch (_) {
      latest = [];
    }
    const sections = [{ id: "popular", title: "Popular", items: popular }];
    if (latest.length) sections.push({ id: "latest", title: "Latest Updates", items: latest });
    return { sections };
  }

  async function discoveryFeed(feedID, page = 1) {
    const feed = String(feedID || "").toLowerCase() === "latest" ? "latest" : "popular";
    return pageOf(feed === "latest" ? await latestEntries() : await popularEntries(), page);
  }

  // Series page: data for details and chapters. The page itself must agree
  // with the requested id and pass the content gate.
  async function loadSeries(id) {
    const number = seriesNumber(id);
    const props = nextData(await fetchHTML(`${BASE_URL}/series/${number}`, { maxBytesHint: 8 * 1024 * 1024 }));
    const series = props.series;
    if (!series || String(series.series_id) !== number) throw new Error("Flame Comics series page did not match the request.");
    if (series.draft) throw new Error("Flame Comics series is not published.");
    if (!READABLE_TYPES.has(String(series.type || "").toLowerCase()) || String(series.language || "").toLowerCase() !== "english") {
      throw new Error("Flame Comics series is not a readable English comic.");
    }
    requireSafe(series.title, series.tags);
    return { number, series, chapters: Array.isArray(props.chapters) ? props.chapters : [] };
  }

  async function extractDetails(id) {
    const { number, series } = await loadSeries(id);
    const href = `${BASE_URL}/series/${number}`;
    const authors = [].concat(series.author || []).map(cleanText).filter(Boolean);
    return {
      id: href,
      href,
      url: href,
      title: cleanText(series.title),
      description: cleanText(series.description),
      image: coverURL(number, series.cover),
      authors,
      author: authors.join(", "),
      genres: series.tags.map(cleanText).filter(Boolean),
      status: cleanText(series.status) || "Unknown",
    };
  }

  function chapterNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function isoDate(seconds) {
    const value = Number(seconds);
    if (!Number.isFinite(value) || value <= 0) return null;
    return new Date(value * 1000).toISOString().slice(0, 10);
  }

  async function extractChapters(id) {
    const { number, chapters: raw } = await loadSeries(id);
    const now = Date.now() / 1000;
    const chapters = [];
    const seen = new Set();
    for (const entry of raw) {
      if (!entry || String(entry.series_id) !== number) continue;
      const token = String(entry.token || "");
      if (!/^[A-Za-z0-9]{8,40}$/.test(token) || seen.has(token)) continue;
      // Scheduled (future) releases and notice posts are not readable chapters.
      if (entry.notice) continue;
      if (!(Number(entry.release_date) > 0) || Number(entry.release_date) > now) continue;
      seen.add(token);
      const numeric = chapterNumber(entry.chapter);
      const label = numeric === null ? String(entry.chapter || "") : String(numeric);
      const subtitle = cleanText(entry.title);
      const chapterID = `${BASE_URL}/series/${number}/${token}`;
      chapters.push({
        id: chapterID,
        href: chapterID,
        url: chapterID,
        title: subtitle ? `Chapter ${label} - ${subtitle}` : `Chapter ${label}`,
        number: numeric,
        releaseDate: isoDate(entry.release_date),
        language: "en",
      });
    }
    if (!chapters.length) throw new Error("Flame Comics returned no readable chapters for this series.");
    return chapters
      .map((chapter, index) => ({ chapter, index }))
      .sort((a, b) => {
        const an = a.chapter.number;
        const bn = b.chapter.number;
        if (an === null || bn === null || an === bn) return a.index - b.index;
        return bn - an;
      })
      .map((entry) => entry.chapter);
  }

  async function extractImages(id) {
    const chapterRef = parseChapterID(id);
    const props = nextData(await fetchHTML(`${BASE_URL}/series/${chapterRef.series}/${chapterRef.token}`, {
      maxBytesHint: 4 * 1024 * 1024,
    }));
    const chapter = props.chapter;
    // Ownership: the page must be this exact chapter of this exact series, and
    // its own series categories must pass the content gate.
    if (!chapter || String(chapter.series_id) !== chapterRef.series || String(chapter.token) !== chapterRef.token) {
      throw new Error("Flame Comics chapter page did not match the requested chapter.");
    }
    requireSafe(chapter.title, chapter.tags);
    if (chapter.draft || chapter.hidden || chapter.notice) {
      throw new Error("Flame Comics chapter is not published.");
    }
    if (String(chapter.language || "").toLowerCase() !== "english") {
      throw new Error("Flame Comics chapter is not in English.");
    }
    if (!(Number(chapter.release_date) > 0) || Number(chapter.release_date) > Date.now() / 1000) {
      throw new Error("Flame Comics chapter is not released yet.");
    }
    const images = chapter.images;
    if (!images || typeof images !== "object") throw new Error("Flame Comics chapter listed no pages.");
    const keys = Object.keys(images).filter((key) => /^[0-9]+$/.test(key)).sort((a, b) => Number(a) - Number(b));
    const pages = [];
    for (const key of keys) {
      const name = String((images[key] && images[key].name) || "");
      if (!name || /[\/\\]/.test(name) || name.startsWith(".")) {
        throw new Error("Flame Comics chapter had an unreadable page entry.");
      }
      pages.push({
        url: strictURL(`${CDN_URL}/uploads/images/series/${chapterRef.series}/${chapterRef.token}/${name}`),
        headers: { ...IMAGE_HEADERS },
      });
    }
    if (!pages.length) throw new Error("Flame Comics chapter returned no readable pages.");
    return pages;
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
