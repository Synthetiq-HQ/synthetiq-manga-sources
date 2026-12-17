"use strict";

(() => {
  const BASE_URL = "https://demonicscans.org";
  const DEFAULT_HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    Referer: `${BASE_URL}/`,
  };
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    Referer: `${BASE_URL}/`,
  };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_SPACING = 400;
  const GET_CACHE_TTL = 45_000;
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

  function stripHTML(value) {
    return decodeEntities(
      String(value || "")
        .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
        .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
        .replace(/<br\s*\/?\s*>/gi, "\n")
        .replace(/<[^>]+>/g, " "),
    )
      .replace(/[ \t ]+/g, " ")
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

  function looksLikeChallenge(body) {
    const head = String(body).slice(0, 6000);
    return /<title>\s*(?:Just a moment|Attention Required|Access denied|Checking your browser)/i.test(head)
      || /cf-browser-verification|cf_chl_opt|id=["']challenge-form|cf-turnstile|g-recaptcha|hcaptcha/i.test(head);
  }

  // allowEmpty: a search with no matches is answered with an empty HTTP 200
  // body by this site, so searches may treat it as "no results" after one retry.
  async function fetchDirect(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") {
      throw new Error("Demonic Scans requires the fetchv2 bridge.");
    }
    const cached = options.noCache ? null : getCache.get(url);
    if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.body;
    const attempts = options.allowEmpty ? 2 : MAX_ATTEMPTS;
    let lastError = null;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (attempt > 1) await sleep(1000 * (attempt - 1));
      const spacingWait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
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
        lastError = new Error(`Demonic Scans request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) {
        throw new Error(`Demonic Scans response was dropped: ${response.dropReason || "size policy"}.`);
      }
      const body = await responseText(response);
      if (!body.trim()) {
        if (options.allowEmpty && attempt === attempts) return "";
        lastError = new Error("Demonic Scans returned an empty response.");
        continue;
      }
      if (looksLikeChallenge(body)) {
        throw new Error("Demonic Scans served a bot-check page; it cannot be read without a browser.");
      }
      if (!options.noCache) {
        if (getCache.size >= 16) getCache.delete(getCache.keys().next().value);
        getCache.set(url, { at: Date.now(), body });
      }
      return body;
    }
    throw lastError || new Error("Demonic Scans request failed.");
  }

  function encodeUnsafe(value) {
    // Page image paths contain raw spaces, brackets and non-ASCII characters.
    // Percent-encode everything outside the RFC 3986 unreserved/reserved set
    // (square brackets included) so the app's URL(string:) leaves the URL
    // untouched. Existing %XX escapes are kept; a stray % becomes %25.
    return String(value)
      .replace(/%(?![0-9A-Fa-f]{2})/g, "%25")
      .replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/gu, (character) => encodeURIComponent(character)
        .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`));
  }

  function absoluteURL(value) {
    const input = decodeEntities(String(value || "")).trim();
    if (!input) return "";
    let url;
    if (input.startsWith("https://")) url = input;
    else if (input.startsWith("//")) url = `https:${input}`;
    else if (input.startsWith("/")) url = `${BASE_URL}${input}`;
    else if (/^http:\/\//i.test(input)) url = `https://${input.slice(7)}`;
    else url = `${BASE_URL}/${input}`;
    return encodeUnsafe(url);
  }

  const SLUG = "[A-Za-z0-9%._~!*'()-]+";

  function normalizedSeriesURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https://demonicscans\\.org)?/?manga/(${SLUG})/?(?:[?#].*)?$`, "i"))
      || input.match(new RegExp(`^(${SLUG})$`));
    if (match) return `${BASE_URL}/manga/${match[1]}`;
    throw new Error("Invalid Demonic Scans series identifier.");
  }

  function normalizedChapterURL(value) {
    const input = String(value || "").trim();
    const match = input.match(
      /^(?:https:\/\/demonicscans\.org)?\/?chaptered\.php\?manga=([0-9]+)&chapter=([A-Za-z0-9._-]+)$/i,
    );
    if (match) return `${BASE_URL}/chaptered.php?manga=${match[1]}&chapter=${match[2]}`;
    throw new Error("Invalid Demonic Scans chapter identifier.");
  }

  // Result cards come in three shapes (search, "latest updates", advanced
  // listing). All wrap the title page link /manga/<slug>; the full title is in
  // a title attribute, an <img title>, or the first <div> of the anchor.
  function parseListHTML(html) {
    const byHref = new Map();
    const pattern = /<a\b([^>]*?)href=(["'])(\/manga\/[^"']+)\2([^>]*)>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = pattern.exec(html)) !== null) {
      const href = absoluteURL(match[3]);
      const attrs = `${match[1]} ${match[4]}`;
      const inner = match[5];
      const imgTag = (inner.match(/<img\b[^>]*>/i) || [""])[0];
      const divText = stripHTML((inner.match(/<div>\s*([^<]+?)\s*<\/div>/i) || [])[1] || "");
      const title = attribute(attrs, "title") || attribute(imgTag, "title") || divText;
      const image = imgTag ? absoluteURL(attribute(imgTag, "src")) : "";
      const existing = byHref.get(href) || { id: href, href, title: "", image: "" };
      if (!existing.title && title) existing.title = title;
      if (!existing.image && image) existing.image = image;
      byHref.set(href, existing);
    }
    const items = Array.from(byHref.values()).filter((item) => item.title);
    const hasMore = /<a\b[^>]*href=["'][^"']*list=\d+[^"']*["'][^>]*>\s*<li[^>]*>\s*Next\s*<\/li>/i.test(html);
    return { items, hasMore };
  }

  // --- content gate -----------------------------------------------------------
  // Adult / sexualised titles are excluded everywhere. The site has no
  // server-side "exclude genre" option and listing cards carry no genres, so:
  //  * the blocklist is the union of the site's own genre-filter results
  //    (advanced.php?genre[]=<id>) for every blocked genre, read to the empty
  //    page that ends each list, cached, and rebuilt when stale;
  //  * search and the popular / latest feeds drop every title on the blocklist;
  //  * details and chapters also check the genre tags on the title page;
  //  * images resolve the chapter's series from the chapter page and check it
  //    against the blocklist.
  // Every step fails closed: anything unrecognised or incomplete throws.
  const BLOCKED_GENRES = [
    "adult", "mature", "smut", "ecchi", "doujinshi", "hentai", "erotica", "pornographic",
    "r-18", "r18", "nsfw", "sexual violence", "shounen ai", "shoujo ai", "yaoi", "yuri",
    "boys love", "girls love", "lemon",
  ];
  // The site's genre filter must expose these tags; if one disappears the
  // module refuses to list anything rather than guess.
  const REQUIRED_BLOCKED_GENRES = ["mature", "smut", "ecchi", "doujinshi", "shounen ai", "shoujo ai"];
  // Any other genre the site adds whose name looks adult is blocked as well.
  const ADULT_NAME_PATTERN = /adult|mature|smut|ecchi|doujin|hentai|erotic|porn|r-?18|nsfw|sexual|yaoi|yuri|\bai\b|boys.?love|girls.?love|lemon/i;
  const BLOCKLIST_TTL = 30 * 60 * 1000;
  const BLOCKLIST_MAX_PAGES = 40;
  let blocklist = null;
  let blocklistLoading = null;

  function normalizeGenre(value) {
    return stripHTML(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  const BLOCKED_GENRE_SET = new Set(BLOCKED_GENRES.map(normalizeGenre));

  function blockedGenre(genres) {
    return (genres || []).find((genre) => BLOCKED_GENRE_SET.has(normalizeGenre(genre))) || null;
  }

  function assertAllowedGenres(genres) {
    const hit = blockedGenre(genres);
    if (hit) {
      throw new Error(`Demonic Scans title is tagged "${hit}" and is not available in this module (adult/mature content is excluded).`);
    }
  }

  // Slugs reach the module percent-encoded one to three times; compare them
  // fully decoded and case-folded.
  function slugKey(value) {
    let text = String(value || "").trim().replace(/^https:\/\/demonicscans\.org/i, "").replace(/^\/?manga\//i, "").replace(/[/?#].*$/, "");
    for (let index = 0; index < 5; index += 1) {
      let decoded;
      try { decoded = decodeURIComponent(text); } catch (_) { break; }
      if (decoded === text) break;
      text = decoded;
    }
    return text.toLowerCase();
  }

  function filterURL(genreID, page) {
    return `${BASE_URL}/advanced.php?list=${page}&genre%5B%5D=${encodeURIComponent(genreID)}&status=all&orderby=ID%20DESC`;
  }

  async function loadBlocklist() {
    if (blocklist && Date.now() - blocklist.at < BLOCKLIST_TTL) return blocklist.keys;
    if (!blocklistLoading) {
      blocklistLoading = (async () => {
        const form = await fetchDirect(`${BASE_URL}/advanced.php`, { maxBytesHint: 2 * 1024 * 1024, noCache: true });
        const available = new Map();
        for (const entry of form.matchAll(/name=["']genres\[\]["']\s+value=["'](\d+)["'][^>]*>\s*(?:&nbsp;)?\s*([^<]+?)\s*<\/li>/gi)) {
          available.set(normalizeGenre(entry[2]), entry[1]);
        }
        for (const name of REQUIRED_BLOCKED_GENRES) {
          if (!available.has(name)) {
            throw new Error(`Demonic Scans genre filter is missing "${name}"; refusing to list unfiltered titles.`);
          }
        }
        const ids = [];
        for (const [name, id] of available) {
          if (BLOCKED_GENRE_SET.has(name) || ADULT_NAME_PATTERN.test(name)) ids.push(id);
        }
        const keys = new Set();
        for (const id of ids) {
          let finished = false;
          for (let page = 1; page <= BLOCKLIST_MAX_PAGES; page += 1) {
            const html = await fetchDirect(filterURL(id, page), { maxBytesHint: 2 * 1024 * 1024, noCache: true });
            if (!/id=["']genres-container["']/i.test(html)) {
              throw new Error("Demonic Scans content filter page was not recognised; refusing to list unfiltered titles.");
            }
            const items = parseListHTML(html).items;
            if (!items.length) { finished = true; break; }
            for (const item of items) keys.add(slugKey(item.id));
          }
          if (!finished) {
            throw new Error("Demonic Scans content filter list was incomplete; refusing to list unfiltered titles.");
          }
        }
        if (!keys.size) throw new Error("Demonic Scans content filter returned no titles; refusing to list unfiltered titles.");
        blocklist = { at: Date.now(), keys };
        return keys;
      })().finally(() => { blocklistLoading = null; });
    }
    return blocklistLoading;
  }

  async function assertNotBlocked(seriesID) {
    const keys = await loadBlocklist();
    if (keys.has(slugKey(seriesID))) {
      throw new Error("Demonic Scans title is tagged as adult/mature content and is not available in this module.");
    }
  }

  function listURL(query, page) {
    const currentPage = Math.max(1, Number(page) || 1);
    if (query === "__feed:popular") {
      return `${BASE_URL}/advanced.php?list=${currentPage}&status=all&orderby=VIEWS%20DESC`;
    }
    if (query === "__feed:latest") {
      return currentPage <= 1 ? `${BASE_URL}/lastupdates.php` : `${BASE_URL}/lastupdates.php?list=${currentPage}`;
    }
    return "";
  }

  function parseDetailsHTML(html, href) {
    const h1 = (html.match(/<h1\b[^>]*class=["'][^"']*big-fat-titles[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i) || [])[1];
    const title = stripHTML(h1 || "");
    if (!title) throw new Error("Demonic Scans details did not contain a title.");

    const coverBlock = (html.match(/id=["']manga-page["'][\s\S]*?<img\b[^>]*>/i) || [""])[0];
    const coverTag = (coverBlock.match(/<img\b[^>]*>$/i) || [""])[0];
    const image = absoluteURL(attribute(coverTag, "src"))
      || absoluteURL((html.match(/og:image["']\s+content=["']([^"']+)["']/i) || [])[1] || "");

    const genresBlock = (html.match(/<div class=["']genres-list["']>([\s\S]*?)<\/div>/i) || [])[1] || "";
    const genres = Array.from(genresBlock.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi))
      .map((entry) => stripHTML(entry[1]))
      .filter(Boolean);

    const stats = {};
    const statsBlock = (html.match(/id=["']manga-info-stats["']([\s\S]*?)<h2>|id=["']manga-info-stats["']([\s\S]*)/i) || [])[0] || "";
    for (const row of statsBlock.matchAll(/<li\b[^>]*>\s*([A-Za-z ]+?)\s*<\/li>\s*<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
      stats[row[1].trim().toLowerCase()] = stripHTML(row[2]);
    }
    const authors = (stats.author || "")
      .split(/\s*[,;]\s*/)
      .map((value) => value.trim())
      .filter((value) => value && value !== "-");

    return {
      id: href,
      href,
      url: href,
      title,
      description: "",
      image,
      authors,
      author: authors.join(", "),
      genres,
      status: stats.status || "Unknown",
    };
  }

  function chapterNumber(value) {
    return /^[0-9]+(?:\.[0-9]+)?$/.test(String(value)) ? Number(value) : null;
  }

  // Returns the unique chapters in site order plus how many chapter links the
  // page held (the site occasionally lists the same chapter link twice).
  function parseChaptersHTML(html) {
    const containerStart = String(html).search(/id=["']chapters-list["']/i);
    if (containerStart === -1) return { chapters: [], linkCount: 0 };
    const markup = String(html).slice(containerStart);
    const chapters = [];
    const seen = new Set();
    let ownerID = "";
    let linkCount = 0;
    const pattern = /<a\b[^>]*href=(["'])\/?chaptered\.php\?manga=([0-9]+)&(?:amp;)?chapter=([A-Za-z0-9._-]+)\1[^>]*>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = pattern.exec(markup)) !== null) {
      // The list belongs to one title: the first link fixes its numeric id and
      // anything else (recommendations, sidebar links) is ignored.
      if (!ownerID) ownerID = match[2];
      if (match[2] !== ownerID) continue;
      linkCount += 1;
      const href = `${BASE_URL}/chaptered.php?manga=${match[2]}&chapter=${match[3]}`;
      if (seen.has(href)) continue;
      const dateMatch = match[4].match(/<span[^>]*>\s*([0-9]{4}-[0-9]{2}-[0-9]{2})\s*<\/span>/i);
      const title = stripHTML(match[4].replace(/<span[\s\S]*?<\/span>/gi, " ")) || `Chapter ${match[3]}`;
      chapters.push({
        id: href,
        href,
        url: href,
        title,
        number: chapterNumber(match[3]),
        releaseDate: dateMatch ? dateMatch[1] : null,
        language: "en",
      });
      seen.add(href);
    }
    return { chapters, linkCount };
  }

  function parseImagesHTML(html) {
    const pages = [];
    const seen = new Set();
    for (const tag of String(html).match(/<img\b[^>]*>/gi) || []) {
      if (!/\bclass=["'][^"']*\bimgholder\b/i.test(tag)) continue;
      const url = absoluteURL(attribute(tag, "data-src") || attribute(tag, "src"));
      if (!url.startsWith("https://") || seen.has(url)) continue;
      pages.push({ url, headers: { ...IMAGE_HEADERS } });
      seen.add(url);
    }
    return pages;
  }

  async function searchResults(query, page = 1) {
    const feedURL = listURL(query, page);
    if (feedURL) {
      const parsed = parseListHTML(await fetchDirect(feedURL, { maxBytesHint: 2 * 1024 * 1024 }));
      if (!parsed.items.length) throw new Error("Demonic Scans listing contained no titles.");
      const blocked = await loadBlocklist();
      parsed.items = parsed.items.filter((item) => !blocked.has(slugKey(item.id)));
      return parsed;
    }
    const text = String(query || "").trim().slice(0, 200);
    if (!text) return { items: [], hasMore: false };
    // The site returns one unpaginated result set; later pages are empty.
    if (Number(page) > 1) return { items: [], hasMore: false };
    const html = await fetchDirect(
      `${BASE_URL}/search.php?manga=${encodeURIComponent(text)}`,
      { maxBytesHint: 2 * 1024 * 1024, allowEmpty: true },
    );
    const parsed = parseListHTML(html);
    parsed.hasMore = false;
    if (parsed.items.length) {
      const blocked = await loadBlocklist();
      parsed.items = parsed.items.filter((item) => !blocked.has(slugKey(item.id)));
    }
    return parsed;
  }

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    await assertNotBlocked(href);
    const details = parseDetailsHTML(await fetchDirect(href, { maxBytesHint: 3 * 1024 * 1024 }), href);
    assertAllowedGenres(details.genres);
    return details;
  }

  async function extractChapters(id) {
    const href = normalizedSeriesURL(id);
    await assertNotBlocked(href);
    const html = await fetchDirect(href, { maxBytesHint: 8 * 1024 * 1024 });
    if (!/<h1\b[^>]*big-fat-titles/i.test(html)) {
      throw new Error("Demonic Scans series page was not recognised.");
    }
    assertAllowedGenres(parseDetailsHTML(html, href).genres);
    const { chapters, linkCount } = parseChaptersHTML(html);
    if (!chapters.length) throw new Error("Demonic Scans returned no chapters for this series.");
    // The page announces its own total; a shortfall means a truncated page.
    const announced = Number((html.match(/<h2>\s*([0-9,]+)\s+Chapters? Available/i) || [])[1]?.replace(/,/g, ""));
    if (Number.isFinite(announced) && announced > linkCount) {
      throw new Error(`Demonic Scans chapter list is incomplete (${linkCount} of ${announced}).`);
    }
    return chapters;
  }

  async function extractImages(id) {
    const href = normalizedChapterURL(id);
    const html = await fetchDirect(href, { maxBytesHint: 4 * 1024 * 1024 });
    // The chapter page links back to its series; without that link the title
    // cannot be checked against the content gate, so the chapter is refused.
    const owner = html.match(/<h1\b[^>]*>\s*<a\b[^>]*href=["'](\/manga\/[^"']+)["']/i);
    if (!owner) throw new Error("Demonic Scans chapter page did not identify its series; refusing to open it unchecked.");
    await assertNotBlocked(owner[1]);
    const pages = parseImagesHTML(html);
    if (!pages.length) throw new Error("Demonic Scans chapter returned no readable pages.");
    return pages;
  }

  async function discoveryHome() {
    // Serialized on purpose to keep the request rate modest.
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
