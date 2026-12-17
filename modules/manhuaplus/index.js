"use strict";

(() => {
  const SITE = "ManhuaPlus";
  const BASE_URL = "https://manhuaplus.top";
  const DEFAULT_HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    Referer: `${BASE_URL}/`,
  };
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    Referer: `${BASE_URL}/`,
  };
  // CONTENT GATE. Genre tags that mark a title as adult / sexualised. Titles
  // carrying any of them are removed from search and discovery and refused by
  // details / chapters / images. Matching is done on the genre slug and the
  // displayed name, after normalising case and punctuation.
  const BLOCKED_GENRES = new Set([
    "adult", "mature", "ecchi", "loli", "shota", "shotacon", "shounen ai", "smut", "hentai",
    "erotica", "erotic", "pornographic", "porn", "r 18", "r18", "18", "nsfw", "yaoi", "yuri",
    "boys love", "girls love", "doujinshi", "sexual violence", "sexual content", "lemon", "suggestive",
  ].map((value) => value.replace(/[^a-z0-9]+/g, " ").trim()));
  // Any genre the site adds later whose slug looks adult is crawled too.
  const ADULT_SLUG_PATTERN = /adult|mature|ecchi|smut|hentai|erotic|porn|r-?18|nsfw|yaoi|yuri|doujin|sexual|loli|shota|lemon|explicit|suggestive|bdsm|fetish/i;
  // Genre pages that must be readable for the blocklist to count as complete.
  const REQUIRED_BLOCK_SLUGS = ["adult", "mature", "ecchi", "loli", "shounen-ai"];
  const LISTING_PAGE_SIZE = 24;
  const BLOCKLIST_TTL = 30 * 60 * 1000;
  const BLOCKLIST_MAX_PAGES = 40;
  let blocklist = null;
  let blocklistLoading = null;

  const SLUG = "[a-z0-9][a-z0-9._-]*";
  const CHAPTER_SLUG = "chapter-[a-z0-9][a-z0-9._-]*";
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
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', rsquo: "’", lsquo: "‘" };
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
      new RegExp(`(?:^|[\\s<])${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, "i"),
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

  function assertNotChallenge(html) {
    const head = String(html).slice(0, 6000);
    if (
      /<title>\s*(?:just a moment|attention required|access denied|checking your browser)/i.test(head)
      || /cf-turnstile|challenge-platform|cf-challenge|__cf_chl_|g-recaptcha|h-captcha/i.test(head)
    ) {
      throw new Error(`${SITE} served a bot-check page; no bypass is attempted.`);
    }
  }

  async function fetchDirect(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") {
      throw new Error(`${SITE} requires the fetchv2 bridge.`);
    }
    const method = options.method || "GET";
    const cached = method === "GET" && !options.noCache ? getCache.get(url) : null;
    if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.body;
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1200 * (attempt - 1));
      const spacingWait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
      if (spacingWait > 0) await sleep(spacingWait);
      lastRequestAt = Date.now();
      let response = null;
      try {
        response = await globalThis.fetchv2(
          url,
          { ...DEFAULT_HEADERS, ...(options.headers || {}) },
          method,
          options.body === undefined ? null : options.body,
          {
            followRedirects: true,
            maxBytesHint: options.maxBytesHint || null,
            responseClass: options.responseClass || "html",
          },
        );
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        continue;
      }
      const status = Number(response && response.status);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        lastError = new Error(`${SITE} request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) {
        throw new Error(`${SITE} response was dropped: ${response.dropReason || "size policy"}.`);
      }
      const body = await responseText(response);
      if (!body) {
        lastError = new Error(`${SITE} returned an empty response.`);
        continue;
      }
      assertNotChallenge(body);
      if (method === "GET" && !options.noCache) {
        if (getCache.size >= 8) getCache.delete(getCache.keys().next().value);
        getCache.set(url, { at: Date.now(), body });
      }
      return body;
    }
    throw lastError || new Error(`${SITE} request failed.`);
  }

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
    const match = input.match(new RegExp(`^(?:https://manhuaplus\\.top)?/?manga/(${SLUG})(?:[/?#]|$)`, "i"));
    if (match) return `${BASE_URL}/manga/${match[1]}`;
    if (new RegExp(`^${SLUG}$`, "i").test(input)) return `${BASE_URL}/manga/${input}`;
    throw new Error(`Invalid ${SITE} series identifier.`);
  }

  function normalizedChapterURL(value) {
    const input = String(value || "").trim();
    const match = input.match(
      new RegExp(`^(?:https://manhuaplus\\.top)?/?manga/(${SLUG})/(${CHAPTER_SLUG})(?:[?#]|$)`, "i"),
    );
    if (match) return `${BASE_URL}/manga/${match[1]}/${match[2].toLowerCase()}`;
    throw new Error(`Invalid ${SITE} chapter identifier.`);
  }

  function chapterNumber(title, href) {
    const fromTitle = String(title || "").match(/chapter\s*([0-9]+(?:\.[0-9]+)?)/i);
    if (fromTitle) return Number(fromTitle[1]);
    const fromHref = String(href || "").match(/\/chapter-([0-9]+)(?:-([0-9]+))?(?:[?#]|$)/i);
    if (fromHref) return Number(fromHref[2] ? `${fromHref[1]}.${fromHref[2]}` : fromHref[1]);
    return null;
  }

  function parseListHTML(html) {
    if (!/class=["']items["']/i.test(html) || !/class=["']pagination["']/i.test(html)) {
      throw new Error(`${SITE} listing page was not recognised.`);
    }
    const items = [];
    const seen = new Set();
    const blocks = String(html).split(/<div class="item item-follow\b/i).slice(1);
    for (const block of blocks) {
      const link = block.match(
        new RegExp(`<h3>\\s*<a\\b[^>]*href=(["'])((?:https://manhuaplus\\.top)?/manga/${SLUG})\\1[^>]*>([\\s\\S]*?)</a>`, "i"),
      );
      if (!link) continue;
      const href = absoluteURL(decodeEntities(link[2]));
      const title = stripHTML(link[3]);
      if (!href || !title || seen.has(href)) continue;
      const imgTag = (block.match(/<img\b[^>]*>/i) || [""])[0];
      const image = absoluteURL(attribute(imgTag, "data-original") || attribute(imgTag, "src"));
      seen.add(href);
      items.push({ id: href, href, title, image });
    }
    const pager = String(html).match(/Page\s+([0-9]+)\s*\/\s*([0-9]+)/i);
    const hasMore = pager ? Number(pager[1]) < Number(pager[2]) : false;
    return { items, hasMore };
  }

  function parseDetailsHTML(html, href, blocked) {
    const title = stripHTML((html.match(/<h1\b[^>]*class=["'][^"']*title-detail[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || "");
    if (!title) throw new Error(`${SITE} details did not contain a title.`);

    const infoStart = html.indexOf('class="detail-info"');
    const info = infoStart >= 0 ? html.slice(infoStart, infoStart + 12000) : "";
    const imageTag = (info.match(/<div class="col-xs-4 col-image">\s*<img\b[^>]*>/i) || [""])[0].replace(/^[\s\S]*?(?=<img)/i, "");
    const image = absoluteURL(attribute(imageTag, "src") || attribute(imageTag, "data-original"));

    const rowHTML = (name) => {
      const match = info.match(new RegExp(`<li class="${name}\\b[^"]*">([\\s\\S]*?)</li>`, "i"));
      return match ? match[1] : "";
    };
    const anchors = (segment) =>
      Array.from(segment.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi))
        .map((entry) => stripHTML(entry[1]))
        .filter(Boolean);

    const authors = anchors(rowHTML("author")).filter((name) => !/^updating$/i.test(name));
    assertAllowedTitle(html, seriesSlug(href), blocked);
    const genres = genresFromTitlePage(html).genres.map((genre) => genre.name).filter(Boolean);
    const statusRow = rowHTML("status");
    const status = stripHTML((statusRow.match(/<p class="col-xs-8">([\s\S]*?)<\/p>/i) || [])[1] || "") || "Unknown";

    const descriptionMatch = html.match(/<div class="detail-content">[\s\S]*?<p>([\s\S]*?)<\/p>/i);
    const description = descriptionMatch ? stripHTML(descriptionMatch[1]) : "";

    return {
      id: href,
      href,
      url: href,
      title,
      description,
      image,
      authors,
      author: authors.join(", "),
      genres,
      status,
    };
  }

  function parseChaptersHTML(html, seriesURL) {
    const chapters = [];
    const seen = new Set();
    // The selected title's full chapter list is the only #nt_listchapter
    // block; it is unpaginated. Anything outside it (comments, ads, related
    // titles) is ignored.
    const start = String(html).indexOf('id="nt_listchapter"');
    if (start < 0) return chapters;
    const rest = html.slice(start);
    const end = rest.search(/<\/nav>/i);
    const chapterMarkup = end >= 0 ? rest.slice(0, end) : rest;

    const slug = normalizedSeriesURL(seriesURL).slice(`${BASE_URL}/manga/`.length).toLowerCase();
    const pattern = new RegExp(
      `<a\\b[^>]*href=(["'])((?:https://manhuaplus\\.top)?/manga/${SLUG}/${CHAPTER_SLUG})\\1[^>]*>([\\s\\S]*?)</a>`,
      "gi",
    );
    let match;
    while ((match = pattern.exec(chapterMarkup)) !== null) {
      const href = absoluteURL(decodeEntities(match[2]));
      if (!href.toLowerCase().startsWith(`${BASE_URL}/manga/${slug}/`) || seen.has(href)) continue;
      const title = stripHTML(match[3]);
      if (!title) continue;
      chapters.push({
        id: href,
        href,
        url: href,
        title,
        number: chapterNumber(title, href),
        releaseDate: null,
        language: "en",
      });
      seen.add(href);
    }
    return chapters;
  }

  function parseImagesHTML(html) {
    const pages = [];
    const seen = new Set();
    const pattern = /<div\b[^>]*class=["'][^"']*\bpage-chapter\b[^"']*["'][^>]*>\s*(<img\b[^>]*>)/gi;
    let match;
    while ((match = pattern.exec(html)) !== null) {
      const tag = match[1];
      const url = attribute(tag, "data-original") || attribute(tag, "data-src") || attribute(tag, "src");
      if (!url.startsWith("https://") || seen.has(url)) continue;
      // Scraped chapters can embed UI vector art (e.g. a comments spinner)
      // between real pages; the reader cannot display SVG as a page.
      if (/\.svg(?:[?#]|$)/i.test(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { ...IMAGE_HEADERS } });
    }
    return pages;
  }

  // --- content gate -----------------------------------------------------------

  function normalizeGenre(value) {
    return stripHTML(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  function isBlockedGenre(value) {
    const normalized = normalizeGenre(value);
    return normalized !== "" && BLOCKED_GENRES.has(normalized);
  }

  function seriesSlug(id) {
    return normalizedSeriesURL(id).slice(`${BASE_URL}/manga/`.length).toLowerCase();
  }

  // Genre tags of a title page. `present` is false when the genre row could not
  // be found at all (the page layout changed or the page is not a title page);
  // callers must treat that as unverifiable and refuse the title.
  function genresFromTitlePage(html) {
    const infoStart = String(html).indexOf('class="detail-info"');
    const info = infoStart >= 0 ? String(html).slice(infoStart, infoStart + 12000) : "";
    const row = info.match(/<li class="kind\b[^"]*">([\s\S]*?)<\/li>/i);
    if (!row) return { present: false, genres: [] };
    const genres = Array.from(row[1].matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)).map((entry) => {
      const href = attribute(` ${entry[1]}`, "href");
      const slug = (href.match(/\/genres\/([^/?#]+)/i) || [])[1] || "";
      return { slug: slug.toLowerCase(), name: stripHTML(entry[2]) };
    }).filter((genre) => genre.name || genre.slug);
    return { present: true, genres };
  }

  function assertAllowedTitle(html, slug, blocked) {
    const { present, genres } = genresFromTitlePage(html);
    if (!present) {
      throw new Error(`${SITE} title genres could not be read; the title is refused because adult content cannot be ruled out.`);
    }
    const hit = genres.find((genre) => isBlockedGenre(genre.slug) || isBlockedGenre(genre.name));
    if (hit || blocked.has(slug)) {
      throw new Error(`${SITE} title is tagged "${hit ? hit.name || hit.slug : "adult"}" and is not available in this module (adult/mature content is excluded).`);
    }
  }

  function parseGenreMenu(html) {
    const slugs = new Set();
    for (const match of String(html).matchAll(/href=["'](?:https:\/\/manhuaplus\.top)?\/genres\/([a-z0-9][a-z0-9._-]*)["']/gi)) {
      slugs.add(match[1].toLowerCase());
    }
    return slugs;
  }

  function genrePageCount(html) {
    const pager = String(html).match(/Page\s+[0-9]+\s*\/\s*([0-9]+)/i);
    return pager ? Number(pager[1]) : null;
  }

  function genrePageSlugs(html) {
    const slugs = [];
    for (const block of String(html).split(/<div class="item item-follow\b/i).slice(1)) {
      const link = block.match(new RegExp(`<h3>\\s*<a\\b[^>]*href=(["'])(?:https://manhuaplus\\.top)?/manga/(${SLUG})\\1`, "i"));
      if (link) slugs.push(link[2].toLowerCase());
    }
    return slugs;
  }

  // Listing cards carry no genres, so listings and search results are filtered
  // against the titles the site's own genre pages list under each blocked tag.
  // Fails closed: any unreadable or incomplete genre page throws instead of
  // letting titles through.
  async function loadBlocklist() {
    if (blocklist && Date.now() - blocklist.at < BLOCKLIST_TTL) return blocklist.slugs;
    if (!blocklistLoading) {
      blocklistLoading = (async () => {
        const first = await fetchDirect(`${BASE_URL}/genres/${REQUIRED_BLOCK_SLUGS[0]}`, { maxBytesHint: 2 * 1024 * 1024, noCache: true });
        const menu = parseGenreMenu(first);
        if (menu.size < 20 || !REQUIRED_BLOCK_SLUGS.every((slug) => menu.has(slug))) {
          throw new Error(`${SITE} genre menu was not recognised; refusing to list unfiltered titles.`);
        }
        const targets = new Set(REQUIRED_BLOCK_SLUGS);
        for (const slug of menu) {
          if (isBlockedGenre(slug) || ADULT_SLUG_PATTERN.test(slug)) targets.add(slug);
        }
        const slugs = new Set();
        for (const genre of targets) {
          let pages = null;
          let perPage = null;
          for (let page = 1; page <= BLOCKLIST_MAX_PAGES; page += 1) {
            const url = page > 1 ? `${BASE_URL}/genres/${genre}/${page}/` : `${BASE_URL}/genres/${genre}`;
            const html = page === 1 && genre === REQUIRED_BLOCK_SLUGS[0] ? first : await fetchDirect(url, { maxBytesHint: 2 * 1024 * 1024, noCache: true });
            const found = genrePageSlugs(html);
            if (page === 1) {
              pages = genrePageCount(html);
              if (pages === null) throw new Error(`${SITE} genre page "${genre}" was not recognised; refusing to list unfiltered titles.`);
              if (pages > BLOCKLIST_MAX_PAGES) throw new Error(`${SITE} genre page "${genre}" is too large to verify; refusing to list unfiltered titles.`);
              if (pages === 0 && found.length) throw new Error(`${SITE} genre page "${genre}" is inconsistent; refusing to list unfiltered titles.`);
              perPage = found.length;
            }
            if (pages === 0) break;
            const last = page >= pages;
            if (!found.length || (!last && (found.length < LISTING_PAGE_SIZE || found.length < perPage))) {
              throw new Error(`${SITE} genre page "${genre}" (${page}/${pages}) was incomplete; refusing to list unfiltered titles.`);
            }
            for (const slug of found) slugs.add(slug);
            if (last) break;
          }
        }
        blocklist = { at: Date.now(), slugs };
        return slugs;
      })().finally(() => { blocklistLoading = null; });
    }
    return blocklistLoading;
  }

  function feedURL(feed, page) {
    const currentPage = Math.max(1, Number(page) || 1);
    const sort = feed === "latest" ? "latest-updated" : "views";
    return `${BASE_URL}/all-manga/${currentPage}/?sort=${sort}`;
  }

  function searchURL(query, page) {
    const currentPage = Math.max(1, Number(page) || 1);
    const text = encodeURIComponent(String(query || "").trim().slice(0, 200)).replace(/%20/g, "+");
    return currentPage <= 1
      ? `${BASE_URL}/search?keyword=${text}`
      : `${BASE_URL}/search/${currentPage}/?keyword=${text}`;
  }

  async function searchResults(query, page = 1) {
    const text = String(query || "");
    const feed = text === "__feed:popular" ? "popular" : text === "__feed:latest" ? "latest" : "";
    const url = feed ? feedURL(feed, page) : searchURL(text, page);
    // The blocklist is loaded first: if it cannot be built nothing is listed.
    const blocked = await loadBlocklist();
    const result = parseListHTML(await fetchDirect(url, { maxBytesHint: 2 * 1024 * 1024 }));
    return {
      items: result.items.filter((item) => !blocked.has(seriesSlug(item.id))),
      hasMore: result.hasMore,
    };
  }

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    const blocked = await loadBlocklist();
    return parseDetailsHTML(await fetchDirect(href, { maxBytesHint: 8 * 1024 * 1024 }), href, blocked);
  }

  async function extractChapters(id) {
    const href = normalizedSeriesURL(id);
    const blocked = await loadBlocklist();
    const page = await fetchDirect(href, { maxBytesHint: 8 * 1024 * 1024 });
    assertAllowedTitle(page, seriesSlug(href), blocked);
    const chapters = parseChaptersHTML(page, href);
    if (!chapters.length) throw new Error(`${SITE} returned no chapters for this series.`);
    return chapters;
  }

  function chapterPlaceholderCount(html) {
    return (String(html).match(/<div\b[^>]*class=["'][^"']*\bpage-chapter\b/gi) || []).length;
  }

  // Some chapters ship only loading placeholders in the HTML; the site's own
  // reader then POSTs /ajax/image/list/chap/<id> (plain JSON, no token) to fill
  // them in. Do the same request here.
  async function fetchAjaxPages(html, href) {
    const chapterID = (String(html).match(/\bCHAPTER_ID\s*=\s*([0-9]+)\s*;/) || [])[1];
    if (!chapterID) return [];
    const raw = await fetchDirect(`${BASE_URL}/ajax/image/list/chap/${chapterID}`, {
      method: "POST",
      body: "",
      headers: {
        Accept: "application/json, text/javascript, */*; q=0.01",
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "X-Requested-With": "XMLHttpRequest",
        Referer: href,
      },
      responseClass: "json",
      maxBytesHint: 2 * 1024 * 1024,
    });
    let payload = null;
    try {
      payload = JSON.parse(raw);
    } catch (_) {
      throw new Error(`${SITE} chapter image list was not valid JSON.`);
    }
    if (!payload || payload.status !== true || typeof payload.html !== "string") return [];
    return parseImagesHTML(payload.html);
  }

  async function extractImages(id) {
    const href = normalizedChapterURL(id);
    // Chapter pages carry no genres, so the owning title page is checked first.
    const seriesURL = href.slice(0, href.lastIndexOf("/"));
    const blocked = await loadBlocklist();
    assertAllowedTitle(await fetchDirect(seriesURL, { maxBytesHint: 8 * 1024 * 1024 }), seriesSlug(seriesURL), blocked);
    const html = await fetchDirect(href, { maxBytesHint: 4 * 1024 * 1024 });
    let pages = parseImagesHTML(html);
    if (!pages.length || pages.length < chapterPlaceholderCount(html)) {
      const ajaxPages = await fetchAjaxPages(html, href);
      if (ajaxPages.length > pages.length) pages = ajaxPages;
    }
    if (!pages.length) throw new Error(`${SITE} chapter returned no readable pages.`);
    return pages;
  }

  async function discoveryHome() {
    // Serialized to stay polite to the host.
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
