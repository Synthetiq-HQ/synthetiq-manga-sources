"use strict";

(() => {
  const BASE_URL = "https://www.scan-vf.net";
  const HOST_PATTERN = "(?:www\\.)?scan-vf\\.net";
  const PAGE_HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    Referer: `${BASE_URL}/`,
  };
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    Referer: `${BASE_URL}/`,
  };

  // Content gate. The site is a small catalogue (about 26 titles) whose manga
  // list cards and series pages both carry the site's own category list. A
  // title is shown only when that list is present and holds no adult marker,
  // the title has at least one published chapter, and it is not in the
  // reviewed snapshot below. Anything unreadable is hidden.
  const EXCLUDED_GENRE_NAMES = new Set([
    "adult", "mature", "smut", "ecchi", "harem", "hentai", "erotica", "pornographic", "sexual violence",
    "lolicon", "shotacon", "yaoi", "yuri", "shoujo ai", "shounen ai", "shonen ai", "shojo ai", "doujinshi",
  ]);
  const ADULT_TEXT_PATTERN = /hentai|porn|nsfw|erotic|\bsex|smut|ecchi|lolicon|shotacon|\bloli\b|\bshota\b|r-?18|\b18\s*\+|adult|mature|netorare|\bntr\b|yaoi|\byuri\b|doujin/i;
  // Reviewed 22 Dec 2026: titles the site itself files under an adult marker
  // (Ecchi / Mature). They stay hidden even if the live category list changes.
  const HIDDEN_SLUGS = new Set(["platinum-end", "fairy-tail", "fairy-tail-100-years-quest"]);

  const SLUG = "[A-Za-z0-9][A-Za-z0-9_.-]*";
  const CHAPTER_SLUG = "[A-Za-z0-9][A-Za-z0-9_.~%()'-]*";
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_SPACING = 1000;
  const GET_CACHE_TTL = 60_000;
  const CATALOGUE_TTL = 5 * 60_000;
  const MAX_LIST_PAGES = 6;
  const FEED_PAGE_SIZE = 20;
  const LATEST_SITE_PAGES = 2;
  const getCache = new Map();
  let catalogueCache = null;
  let lastRequestAt = 0;

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function decodeEntities(value) {
    const named = {
      amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', agrave: "à", acirc: "â", eacute: "é", egrave: "è",
      ecirc: "ê", euml: "ë", icirc: "î", iuml: "ï", ocirc: "ô", ugrave: "ù", ucirc: "û", ccedil: "ç", Eacute: "É",
      Agrave: "À", hellip: "…", laquo: "«", raquo: "»", rsquo: "’", lsquo: "‘", ndash: "–", mdash: "—", oelig: "œ",
    };
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_, decimal) => String.fromCodePoint(parseInt(decimal, 10)))
      .replace(/&([a-z]+);/gi, (match, name) => named[name] || named[name.toLowerCase()] || match);
  }

  function stripHTML(value) {
    return decodeEntities(
      String(value || "")
        .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
        .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
        .replace(/<br\s*\/?\s*>/gi, "\n")
        .replace(/<[^>]+>/g, " "),
    )
      .replace(/[ \t ]+/g, " ")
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

  // The site's pages embed Cloudflare's passive "challenge-platform/.../jsd"
  // script on every response, so that path alone is not a challenge signal.
  function looksLikeChallenge(html) {
    return /<title>\s*(?:Just a moment|Attention Required)/i.test(html)
      || /cf-challenge-running|cf_chl_opt|cf-turnstile|challenges\.cloudflare\.com\/turnstile/i.test(html);
  }

  async function fetchHTML(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") {
      throw new Error("Scan-VF requires the fetchv2 bridge.");
    }
    const cached = getCache.get(url);
    if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.body;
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
        lastError = new Error(`Scan-VF request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) {
        throw new Error(`Scan-VF response was dropped: ${response.dropReason || "size policy"}.`);
      }
      const body = await responseText(response);
      if (!body) {
        lastError = new Error("Scan-VF returned an empty response.");
        continue;
      }
      if (looksLikeChallenge(body)) {
        throw new Error("Scan-VF returned a bot-check page instead of content.");
      }
      if (getCache.size >= 16) getCache.delete(getCache.keys().next().value);
      getCache.set(url, { at: Date.now(), body });
      return body;
    }
    throw lastError || new Error("Scan-VF request failed.");
  }

  // Strict RFC 3986 output: spaces, brackets, quotes, non-ASCII and any bare
  // "%" are percent-encoded; existing valid %XX escapes are kept.
  function strictURL(value) {
    return String(value)
      .replace(/%(?![0-9A-Fa-f]{2})/g, "%25")
      .replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/gu, (character) => {
        try { return encodeURIComponent(character); } catch (_) { return "%EF%BF%BD"; }
      });
  }

  function httpsURL(value) {
    const input = decodeEntities(String(value || "").trim());
    if (!input) return "";
    if (input.startsWith("https://")) return strictURL(input);
    if (input.startsWith("http://")) return strictURL(`https://${input.slice(7)}`);
    if (input.startsWith("//")) return strictURL(`https:${input}`);
    if (input.startsWith("/")) return strictURL(`${BASE_URL}${input}`);
    return "";
  }

  function seriesSlug(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https?://${HOST_PATTERN})?/?(${SLUG})/?(?:[?#].*)?$`, "i"));
    if (!match || /^(?:manga-list|latest-release|search|uploads|contact-us|feed|css|js)$/i.test(match[1])) {
      throw new Error("Invalid Scan-VF series identifier.");
    }
    return match[1];
  }

  function seriesURL(value) {
    return `${BASE_URL}/${seriesSlug(value)}`;
  }

  // Chapter id: https://www.scan-vf.net/<series>/<chapitre-N | episode-N | ...>
  function parseChapterID(value) {
    const input = String(value || "").trim();
    const match = input.match(
      new RegExp(`^(?:https?://${HOST_PATTERN})?/?(${SLUG})/(${CHAPTER_SLUG})/?(?:[?#].*)?$`, "i"),
    );
    if (!match) throw new Error("Invalid Scan-VF chapter identifier.");
    return { slug: match[1], chapter: match[2], id: strictURL(`${BASE_URL}/${match[1]}/${match[2]}`) };
  }

  function chapterNumber(slugOrLabel) {
    const fromSlug = String(slugOrLabel || "").match(/(?:chapitre|episode|chapter)[-\s]+([0-9]+(?:\.[0-9]+)?)/i);
    if (fromSlug) return Number(fromSlug[1]);
    const tail = String(slugOrLabel || "").match(/([0-9]+(?:\.[0-9]+)?)\s*$/);
    return tail ? Number(tail[1]) : null;
  }

  const MONTHS = {
    jan: 1, janv: 1, feb: 2, fev: 2, fevr: 2, mar: 3, mars: 3, apr: 4, avr: 4, may: 5, mai: 5, jun: 6, juin: 6,
    jul: 7, juil: 7, aug: 8, aout: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  };

  function isoDate(text) {
    const match = String(text || "").match(/(\d{1,2})\s+([A-Za-zéûÉ]+)\.?\s+(\d{4})/);
    if (!match) return null;
    const key = match[2].toLowerCase().normalize("NFD").replace(/[^a-z]/g, "");
    const month = MONTHS[key];
    if (!month) return null;
    return `${match[3]}-${String(month).padStart(2, "0")}-${match[1].padStart(2, "0")}`;
  }

  function normalizeGenre(value) {
    return String(value || "").toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, " ").trim();
  }

  // Returns { ok, reason }. Fails closed on an empty category list.
  function judgeSeries(slug, title, genres) {
    if (HIDDEN_SLUGS.has(String(slug).toLowerCase())) return { ok: false, reason: "it is in the reviewed adult snapshot" };
    if (!genres.length) return { ok: false, reason: "its categories could not be read" };
    const blocked = genres.filter((genre) => EXCLUDED_GENRE_NAMES.has(normalizeGenre(genre)));
    if (blocked.length) return { ok: false, reason: `category ${blocked.join(", ")}` };
    if (!title) return { ok: false, reason: "its title could not be read" };
    if (ADULT_TEXT_PATTERN.test(title) || ADULT_TEXT_PATTERN.test(slug)) return { ok: false, reason: "its title carries an adult marker" };
    return { ok: true, reason: "" };
  }

  function requireAllowed(slug, title, genres) {
    const verdict = judgeSeries(slug, title, genres);
    if (!verdict.ok) throw new Error(`Scan-VF series is excluded by content policy (${verdict.reason}).`);
  }

  // ---- manga-list (catalogue with categories on every card) ----------------

  function parseCatalogueHTML(html) {
    const items = [];
    const seen = new Set();
    const chunks = String(html).split(/<div class="media-left">/i).slice(1);
    for (const chunk of chunks) {
      const link = chunk.match(new RegExp(`<h5 class="media-heading">\\s*<a href="https?://${HOST_PATTERN}/(${SLUG})"[^>]*>([\\s\\S]*?)</a>`, "i"));
      if (!link) continue;
      const slug = link[1];
      if (seen.has(slug.toLowerCase())) continue;
      seen.add(slug.toLowerCase());
      const title = stripHTML(link[2]);
      const image = httpsURL((chunk.match(/<img\b[^>]*\bsrc=['"]([^'"]+)['"]/i) || [])[1] || "");
      const views = Number((chunk.match(/fa-eye"><\/i>\s*(\d+)/i) || [])[1] || 0);
      const genreText = (chunk.match(/white-space:\s*nowrap;\s*width:\s*95%;">\s*([^<]*?)\s*<\/div>/i) || [])[1] || "";
      const genres = decodeEntities(genreText).split(",").map((entry) => entry.trim()).filter(Boolean);
      const latest = chunk.match(new RegExp(`<a href="https?://${HOST_PATTERN}/${slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/(${CHAPTER_SLUG})"`, "i"));
      items.push({ slug, title, image, views, genres, hasChapters: Boolean(latest) });
    }
    return items;
  }

  function hasNextPage(html, pathname, page) {
    return new RegExp(`href="https?://${HOST_PATTERN}/${pathname}\\?page=${page + 1}"`, "i").test(html);
  }

  async function loadCatalogue() {
    if (catalogueCache && Date.now() - catalogueCache.at < CATALOGUE_TTL) return catalogueCache.items;
    const items = [];
    const seen = new Set();
    for (let page = 1; page <= MAX_LIST_PAGES; page += 1) {
      const html = await fetchHTML(`${BASE_URL}/manga-list${page > 1 ? `?page=${page}` : ""}`, { maxBytesHint: 2 * 1024 * 1024 });
      const parsed = parseCatalogueHTML(html);
      if (!parsed.length && page === 1) throw new Error("Scan-VF manga list returned no titles.");
      for (const item of parsed) {
        if (seen.has(item.slug.toLowerCase())) continue;
        seen.add(item.slug.toLowerCase());
        items.push(item);
      }
      if (!parsed.length || !hasNextPage(html, "manga-list", page)) break;
    }
    catalogueCache = { at: Date.now(), items };
    return items;
  }

  function isListable(item) {
    return item.hasChapters && judgeSeries(item.slug, item.title, item.genres).ok;
  }

  function toCard(item) {
    const id = `${BASE_URL}/${item.slug}`;
    return { id, href: id, title: item.title, image: item.image };
  }

  function normalizeText(value) {
    return String(value || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  }

  function queryText(query) {
    if (query && typeof query === "object") return String(query.text || query.query || "");
    return String(query || "");
  }

  // ---- series page -----------------------------------------------------------

  function parseSeriesHTML(html) {
    const title = stripHTML((html.match(/<h2 class="widget-title"[^>]*>([\s\S]*?)<\/h2>/i) || [])[1] || "");
    const dl = (html.match(/<dl class="dl-horizontal">([\s\S]*?)<\/dl>/i) || [])[1] || "";
    const field = (label) => {
      const match = dl.match(new RegExp(`<dt>\\s*${label}\\s*</dt>\\s*<dd>([\\s\\S]*?)</dd>`, "i"));
      return match ? match[1] : "";
    };
    const anchors = (block) => Array.from(String(block).matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi))
      .map((entry) => stripHTML(entry[1]))
      .filter(Boolean);
    const genres = anchors(field("Cat(?:é|&eacute;|e)gories"));
    const authors = anchors(field("Auteur\\(s\\)"));
    const status = stripHTML(field("Statut")) || "Inconnu";
    const description = stripHTML((html.match(/<h5><strong>R(?:é|&eacute;)sum(?:é|&eacute;)<\/strong><\/h5>\s*<p>([\s\S]*?)<\/p>/i) || [])[1] || "");
    const image = httpsURL((html.match(/<div class="boxed"[^>]*>\s*<img\b[^>]*\bsrc=['"]([^'"]+)['"]/i) || [])[1] || "");
    return { title, genres, authors, status, description, image };
  }

  function parseChaptersHTML(html, slug) {
    const block = (html.match(/<ul class="chapters">([\s\S]*?)<\/ul>/i) || [])[1] || "";
    const prefix = `${BASE_URL}/${slug}/`.toLowerCase();
    const chapters = [];
    const seen = new Set();
    for (const row of block.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
      const link = row[1].match(/<a href=['"]([^'"]+)['"][^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      let parsed;
      try {
        parsed = parseChapterID(decodeEntities(link[1]));
      } catch (_) {
        continue;
      }
      if (!parsed.id.toLowerCase().startsWith(prefix) || seen.has(parsed.id)) continue;
      seen.add(parsed.id);
      const label = stripHTML(link[2]);
      const subtitle = stripHTML((row[1].match(/<em>([\s\S]*?)<\/em>/i) || [])[1] || "");
      const date = stripHTML((row[1].match(/date-chapter-title-rtl">([\s\S]*?)<\/div>/i) || [])[1] || "");
      let number = chapterNumber(parsed.chapter);
      if (number === null) number = chapterNumber(label);
      chapters.push({
        id: parsed.id,
        href: parsed.id,
        url: parsed.id,
        title: subtitle ? `${label} : ${subtitle}` : label || parsed.chapter,
        number,
        releaseDate: isoDate(date),
        language: "fr",
      });
    }
    return chapters;
  }

  async function loadSeries(slug) {
    const html = await fetchHTML(`${BASE_URL}/${slug}`, { maxBytesHint: 4 * 1024 * 1024 });
    const series = parseSeriesHTML(html);
    if (!series.title) throw new Error("Scan-VF series page did not contain a title.");
    requireAllowed(slug, series.title, series.genres);
    return { html, series };
  }

  // ---- chapter page ------------------------------------------------------------

  function parseImagesHTML(html, slug) {
    const pages = [];
    const seen = new Set();
    const imagePrefix = `${BASE_URL}/uploads/manga/`;
    for (const tag of String(html).match(/<img\b[^>]*>/gi) || []) {
      const raw = (tag.match(/\bdata-src=['"]([^'"]+)['"]/i) || [])[1];
      if (!raw) continue;
      const url = httpsURL(raw.trim());
      if (!url.startsWith(imagePrefix) || seen.has(url)) continue;
      if (!url.toLowerCase().startsWith(`${imagePrefix}${slug}/chapters/`.toLowerCase())) continue;
      seen.add(url);
      pages.push({ url, headers: { ...IMAGE_HEADERS } });
    }
    const list = String(html).match(/var\s+pages\s*=\s*(\[[\s\S]*?\])\s*;/);
    if (list) {
      let declared = [];
      try { declared = JSON.parse(list[1]); } catch (_) { declared = []; }
      if (declared.some((entry) => entry && Number(entry.external) !== 0)) {
        throw new Error("Scan-VF chapter uses externally hosted pages, which this module does not load.");
      }
      if (declared.length && pages.length < declared.length) {
        throw new Error(`Scan-VF chapter returned ${pages.length} of ${declared.length} pages.`);
      }
    }
    return pages;
  }

  // ---- handlers ------------------------------------------------------------------

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const text = normalizeText(queryText(query).slice(0, 200));
    if (!text || currentPage > 1) return { items: [], hasMore: false };
    const words = text.split(" ");
    const catalogue = await loadCatalogue();
    const items = catalogue
      .filter(isListable)
      .filter((item) => {
        const haystack = normalizeText(`${item.title} ${item.slug}`);
        return words.every((word) => haystack.includes(word));
      })
      .map(toCard);
    return { items, hasMore: false };
  }

  async function popularPage(page) {
    const currentPage = Math.max(1, Number(page) || 1);
    const sorted = (await loadCatalogue()).filter(isListable).sort((a, b) => b.views - a.views);
    const start = (currentPage - 1) * FEED_PAGE_SIZE;
    return { items: sorted.slice(start, start + FEED_PAGE_SIZE).map(toCard), hasMore: sorted.length > start + FEED_PAGE_SIZE };
  }

  // The site lists one row per released chapter, so a busy series fills a whole
  // page. Each feed page therefore merges LATEST_SITE_PAGES site pages and
  // lists every series once, in release order.
  async function latestPage(page) {
    const currentPage = Math.max(1, Number(page) || 1);
    const slugs = [];
    const seen = new Set();
    let more = false;
    for (let offset = 0; offset < LATEST_SITE_PAGES; offset += 1) {
      const sitePage = (currentPage - 1) * LATEST_SITE_PAGES + offset + 1;
      const html = await fetchHTML(`${BASE_URL}/latest-release${sitePage > 1 ? `?page=${sitePage}` : ""}`, { maxBytesHint: 2 * 1024 * 1024 });
      for (const match of html.matchAll(new RegExp(`<h3 class="manga-heading[^"]*">[\\s\\S]*?<a href="https?://${HOST_PATTERN}/(${SLUG})"`, "gi"))) {
        if (seen.has(match[1].toLowerCase())) continue;
        seen.add(match[1].toLowerCase());
        slugs.push(match[1]);
      }
      more = hasNextPage(html, "latest-release", sitePage);
      if (!more) break;
    }
    if (!slugs.length) throw new Error("Scan-VF latest releases returned no titles.");
    const catalogue = await loadCatalogue();
    const bySlug = new Map(catalogue.map((item) => [item.slug.toLowerCase(), item]));
    const items = slugs
      .map((slug) => bySlug.get(slug.toLowerCase()))
      .filter((item) => item && isListable(item))
      .map(toCard);
    return { items, hasMore: more };
  }

  async function extractDetails(id) {
    const slug = seriesSlug(id);
    const href = seriesURL(slug);
    const { series } = await loadSeries(slug);
    return {
      id: href,
      href,
      url: href,
      title: series.title,
      description: series.description,
      image: series.image,
      authors: series.authors,
      author: series.authors.join(", "),
      genres: series.genres,
      status: series.status,
    };
  }

  async function extractChapters(id) {
    const slug = seriesSlug(id);
    const { html } = await loadSeries(slug);
    const chapters = parseChaptersHTML(html, slug);
    if (!chapters.length) throw new Error("Scan-VF returned no chapters for this series.");
    return chapters;
  }

  async function extractImages(id) {
    const chapter = parseChapterID(id);
    // Ownership: the series must pass the content gate and its own chapter
    // list must contain this exact chapter before the reader page is loaded.
    const { html: seriesHTML } = await loadSeries(chapter.slug);
    const owned = parseChaptersHTML(seriesHTML, chapter.slug);
    const canonical = (value) => {
      try { return decodeURIComponent(value).toLowerCase(); } catch (_) { return String(value).toLowerCase(); }
    };
    if (!owned.some((entry) => canonical(entry.id) === canonical(chapter.id))) {
      throw new Error("Scan-VF chapter does not belong to the selected title.");
    }
    const html = await fetchHTML(chapter.id, { maxBytesHint: 4 * 1024 * 1024 });
    const pages = parseImagesHTML(html, chapter.slug);
    if (!pages.length) throw new Error("Scan-VF chapter returned no readable pages.");
    return pages;
  }

  async function discoveryHome() {
    const popular = await popularPage(1);
    const latest = await latestPage(1);
    return {
      sections: [
        { id: "popular", title: "Populaires", items: popular.items.slice(0, 12) },
        { id: "latest", title: "Dernières mises à jour", items: latest.items.slice(0, 12) },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    return String(feedID || "").toLowerCase() === "latest" ? latestPage(page) : popularPage(page);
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
