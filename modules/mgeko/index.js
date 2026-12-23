"use strict";

(() => {
  const NAME = "Mgeko";
  const BASE_URL = "https://www.mgeko.cc";
  const LANGUAGE = "en";
  const MIN_REQUEST_SPACING = 400;
  const PAGE_SIZE = 24;

  const FEEDS = {
    popular: { title: "Popular", sort: "popular_all_time" },
    latest: { title: "Latest Updates", sort: "latest" },
    new: { title: "Recently Added", sort: "recently_added" },
  };

  // ---------------------------------------------------------------------------
  // CONTENT GATE. The site has no adult section, but it tags a small part of its
  // catalogue "Mature", "Suggestive", "Erotica", "Harem" and similar. The site's
  // own browse API accepts an exclude list, so listings and search are filtered
  // on the server with these tags; title pages are re-checked against the same
  // set (details, chapters, images) and refused when tagged. Anything that
  // cannot be verified is refused (fail closed).
  // ---------------------------------------------------------------------------
  const BLOCKED_GENRES = [
    "Mature", "Harem", "Suggestive", "Erotica", "Sexual violence", "Doujinshi",
    "Ecchi", "Smut", "Adult", "Hentai", "Yaoi", "Nsfw", "Lolicon", "Shotacon",
    "Pornographic", "18+", "R18", "R-18", "Sexual content", "Lemon",
  ];
  // Title words that are refused even when the tags say nothing.
  const BLOCKED_TITLE = /\b(?:ecchi|hentai|erotic\w*|porn\w*|sex|sexy|sexual\w*|nsfw|smut|lewd|nude|naked|r-?18|18\+|make love|ichaicha)\b/i;

  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 522, 524]);
  const MAX_ATTEMPTS = 3;
  const GET_CACHE_TTL = 45_000;
  const GATE_TTL = 30 * 60 * 1000;
  const getCache = new Map();
  const seriesGate = new Map();
  let gateProbeAt = 0;
  let lastRequestAt = 0;

  const HTML_HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    Referer: `${BASE_URL}/`,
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

  async function fetchDirect(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${NAME} requires the fetchv2 bridge.`);
    const cacheKey = `GET ${url}`;
    if (!options.noCache) {
      const cached = getCache.get(cacheKey);
      if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.body;
    }
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1000 * (attempt - 1));
      const wait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
      if (wait > 0) await sleep(wait);
      lastRequestAt = Date.now();
      let response = null;
      try {
        response = await globalThis.fetchv2(
          url,
          { ...HTML_HEADERS, ...(options.headers || {}) },
          "GET",
          null,
          { followRedirects: true, maxBytesHint: options.maxBytesHint || null, responseClass: options.responseClass || "html" },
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
          throw new Error(`${NAME} is showing a bot-check page (HTTP ${status}); it cannot be read without a browser.`);
        }
        lastError = new Error(`${NAME} request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) throw new Error(`${NAME} response was dropped: ${response.dropReason || "size policy"}.`);
      const body = await responseText(response);
      if (looksLikeChallenge(body)) throw new Error(`${NAME} is showing a bot-check page; it cannot be read without a browser.`);
      if (body && body.trim()) {
        if (!options.noCache) {
          if (getCache.size >= 16) getCache.delete(getCache.keys().next().value);
          getCache.set(cacheKey, { at: Date.now(), body });
        }
        return body;
      }
      lastError = new Error(`${NAME} returned an empty response.`);
    }
    throw lastError || new Error(`${NAME} request failed.`);
  }

  function absoluteURL(value) {
    const input = String(value || "").trim();
    if (!input) return "";
    if (input.startsWith("https://")) return input;
    if (input.startsWith("//")) return `https:${input}`;
    if (input.startsWith("/")) return `${BASE_URL}${input}`;
    return "";
  }

  const SLUG = "[a-z0-9][a-z0-9._~%-]*";
  const ESCAPED_BASE = BASE_URL.replace(/[.*+?^${}()|[\]\\\/]/g, "\\$&");
  const BARE_HOST = BASE_URL.replace("://www.", "://");
  const ESCAPED_BARE = BARE_HOST.replace(/[.*+?^${}()|[\]\\\/]/g, "\\$&");

  function pathMatch(value, segment) {
    const input = String(value || "").trim();
    return input.match(new RegExp(`^(?:${ESCAPED_BASE}|${ESCAPED_BARE})?\\/?${segment}\\/(${SLUG})(?:\\/|[?#]|$)`, "i"));
  }

  function normalizedSeriesURL(value) {
    const match = pathMatch(value, "manga");
    if (match) return `${BASE_URL}/manga/${match[1].toLowerCase()}/`;
    const input = String(value || "").trim();
    if (new RegExp(`^${SLUG}$`, "i").test(input)) return `${BASE_URL}/manga/${input.toLowerCase()}/`;
    throw new Error(`Invalid ${NAME} series identifier.`);
  }

  function normalizedChapterURL(value) {
    const match = pathMatch(value, "reader\\/[a-z]{2}");
    if (match) return `${BASE_URL}/reader/${LANGUAGE}/${match[1].toLowerCase()}/`;
    throw new Error(`Invalid ${NAME} chapter identifier.`);
  }

  function seriesSlug(id) {
    return normalizedSeriesURL(id).slice(`${BASE_URL}/manga/`.length).replace(/\/$/, "");
  }

  // --- content gate -----------------------------------------------------------

  function normalizeGenre(value) {
    return String(value || "").toLowerCase().replace(/[^a-z0-9+]+/g, " ").trim();
  }

  const BLOCKED_SET = new Set(BLOCKED_GENRES.map(normalizeGenre));

  function blockedGenre(genres) {
    return (genres || []).find((genre) => BLOCKED_SET.has(normalizeGenre(genre))) || null;
  }

  function assertAllowed(title, genres) {
    const hit = blockedGenre(genres);
    if (hit) throw new Error(`${NAME} title is tagged "${hit}" and is not available in this module (adult/mature content is excluded).`);
    if (BLOCKED_TITLE.test(String(title || ""))) {
      throw new Error(`${NAME} title looks adult-oriented and is not available in this module.`);
    }
  }

  function excludeParam() {
    return `exclude_genres=${encodeURIComponent(BLOCKED_GENRES.join(","))}`;
  }

  // --- browse API ----------------------------------------------------------------

  function browseURL(params) {
    return `${BASE_URL}/browse-comics/data/?${params}&${excludeParam()}`;
  }

  async function browseJSON(url, options = {}) {
    const text = await fetchDirect(url, {
      headers: { Accept: "application/json, text/plain, */*", "X-Requested-With": "XMLHttpRequest", ...(options.headers || {}) },
      maxBytesHint: 2 * 1024 * 1024,
      responseClass: "json",
      noCache: options.noCache,
    });
    let data;
    try { data = JSON.parse(text); } catch (_) { data = null; }
    if (!data || typeof data.results_html !== "string" || !Number.isFinite(Number(data.total_results))) {
      throw new Error(`${NAME} browse response was not recognised.`);
    }
    return data;
  }

  // The content gate depends on the site honouring exclude_genres. Prove it:
  // asking for a blocked tag while excluding it must return nothing. Any other
  // answer means the filter is not working and listings are refused.
  async function verifyGate() {
    if (Date.now() - gateProbeAt < GATE_TTL) return;
    const probe = await browseJSON(browseURL("include_genres=Mature"), { noCache: true });
    if (Number(probe.total_results) !== 0 || /comic-card__title/.test(probe.results_html)) {
      throw new Error(`${NAME} content filter did not apply; refusing to list unfiltered titles.`);
    }
    gateProbeAt = Date.now();
  }

  function parseCards(html, keepAll = false) {
    const items = [];
    const seen = new Set();
    const blocks = String(html).split(/<article\b[^>]*class=(?:"[^"]*\bcomic-card\b[^"]*"|'[^']*\bcomic-card\b[^']*')[^>]*>/i).slice(1);
    for (const block of blocks) {
      const link = block.match(/<h3\b[^>]*class=["'][^"']*\bcomic-card__title\b[^"']*["'][^>]*>\s*<a\b[^>]*href=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      let id;
      try { id = normalizedSeriesURL(absoluteURL(decodeEntities(link[2]))); } catch (_) { continue; }
      const title = stripHTML(link[3]);
      if (!title || seen.has(id) || (!keepAll && BLOCKED_TITLE.test(title))) continue;
      const img = block.match(/<img\b[^>]*>/i);
      seen.add(id);
      items.push({ id, href: id, title, image: img ? absoluteURL(attribute(img[0], "src")) : "" });
    }
    return items;
  }

  function feedName(query) {
    const match = String(query || "").match(/^__feed:(\w+)$/);
    return match && FEEDS[match[1]] ? match[1] : null;
  }

  // Text search uses the site's /search/ page, which lists 30 titles per page
  // without genres. Genres come from the browse JSON the site's own library
  // page reads (one request per 24 matches). Its "q" misses some titles (e.g.
  // "Blue Lock"), so rows it does not cover are checked on their title page.
  // A row that cannot be checked either way is dropped (fail closed).
  const INK_MAX_PAGES = 2;
  const MAX_TITLE_CHECKS = 8;

  async function inkVerdicts(text) {
    const verdicts = new Map();
    for (let page = 1; page <= INK_MAX_PAGES; page += 1) {
      const body = await fetchDirect(
        `${BASE_URL}/browse-comics/ink/?page=${page}&sort=popular_all_time&safe_mode=1&q=${encodeURIComponent(text)}`,
        { headers: { Accept: "application/json" }, maxBytesHint: 2 * 1024 * 1024, responseClass: "json" },
      );
      let data;
      try { data = JSON.parse(body); } catch (_) { data = null; }
      if (!data || !Array.isArray(data.results)) throw new Error(`${NAME} library response was not recognised.`);
      for (const row of data.results) {
        let slug;
        try { slug = seriesSlug(absoluteURL(row.url)); } catch (_) { continue; }
        const genres = Array.isArray(row.genres) ? row.genres.filter((g) => typeof g === "string" && g.trim()) : [];
        verdicts.set(slug, genres.length > 0 && !blockedGenre(genres) && !BLOCKED_TITLE.test(String(row.title || "")));
      }
      if (page >= Number(data.pages || 1)) break;
    }
    return verdicts;
  }

  async function allowedSearchRows(rows, text) {
    const candidates = rows.filter((item) => !BLOCKED_TITLE.test(item.title));
    if (!candidates.length) return [];
    const verdicts = await inkVerdicts(text);
    const unknown = candidates.filter((item) => !verdicts.has(seriesSlug(item.id))).slice(0, MAX_TITLE_CHECKS);
    let next = 0;
    const worker = async () => {
      while (next < unknown.length) {
        const item = unknown[next++];
        try {
          await assertSeriesAllowed(item.id);
          verdicts.set(seriesSlug(item.id), true);
        } catch (_) {
          verdicts.set(seriesSlug(item.id), false);
        }
      }
    };
    await Promise.all([worker(), worker()]);
    return candidates.filter((item) => verdicts.get(seriesSlug(item.id)) === true);
  }

  function parseSearchRows(html) {
    const items = [];
    const seen = new Set();
    const blocks = String(html).split(/<li\b[^>]*class=["']novel-item["'][^>]*>/i).slice(1);
    for (const block of blocks) {
      const link = block.match(/<a\b[^>]*href=(["'])([^"']+)\1/i);
      if (!link) continue;
      let id;
      try { id = normalizedSeriesURL(absoluteURL(decodeEntities(link[2]))); } catch (_) { continue; }
      const heading = block.match(/<h4\b[^>]*class=["'][^"']*\bnovel-title\b[^"']*["'][^>]*>([\s\S]*?)<\/h4>/i);
      const title = stripHTML(heading ? heading[1] : "").replace(/\s+/g, " ");
      if (!title || seen.has(id)) continue;
      const img = block.match(/<img\b[^>]*>/i);
      const image = img ? (absoluteURL(attribute(img[0], "data-src")) || absoluteURL(attribute(img[0], "src"))) : "";
      seen.add(id);
      items.push({ id, href: id, title, image: /loading\.gif/.test(image) ? "" : image });
    }
    return items;
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const feed = feedName(query);
    const text = String(query || "").trim().slice(0, 200);
    if (!feed && !text) return { items: [], hasMore: false };
    await verifyGate();
    if (feed) {
      const data = await browseJSON(browseURL(`sort=${FEEDS[feed].sort}&page=${currentPage}`));
      const totalPages = Math.max(1, Number(data.num_pages) || 1);
      // The site clamps an out-of-range page to the last one; that is "no more".
      if (currentPage > totalPages) return { items: [], hasMore: false };
      const items = parseCards(data.results_html);
      if (!items.length && Number(data.total_results) > 0) {
        throw new Error(`${NAME} listing page was not recognised (no results markup).`);
      }
      return { items, hasMore: currentPage < totalPages };
    }
    const html = await fetchDirect(
      `${BASE_URL}/search/?search=${encodeURIComponent(text).replace(/%20/g, "+")}${currentPage > 1 ? `&results=${currentPage}` : ""}`,
      { maxBytesHint: 2 * 1024 * 1024 },
    );
    if (!/<h1\b[^>]*>\s*Search Manga/i.test(html)) throw new Error(`${NAME} search page was not recognised.`);
    // The site answers an out-of-range page with the last page; its "previous"
    // link then does not point at the page that was asked for.
    const pager = (n) => new RegExp(`[?&]search=[^"']*&(?:amp;)?results=${n}(?![0-9])`).test(html);
    if (currentPage > 1 && !pager(currentPage - 1)) return { items: [], hasMore: false };
    const rows = parseSearchRows(html);
    const items = await allowedSearchRows(rows, text);
    const hasMore = pager(currentPage + 1);
    return { items, hasMore };
  }

  // --- details -----------------------------------------------------------------

  function genresFromPage(html) {
    const block = (String(html).match(/<div\b[^>]*class=["'][^"']*\bcategories\b[^"']*["'][^>]*>([\s\S]*?)<\/ul>/i) || [, ""])[1];
    return Array.from(block.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi))
      .map((m) => stripHTML(m[1]).replace(/\s+/g, " ").trim())
      .filter(Boolean);
  }

  function titleFromPage(html) {
    const heading = String(html).match(/<h1\b[^>]*class=["'][^"']*\bnovel-title\b[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i);
    return stripHTML(heading ? heading[1] : "").replace(/\s+/g, " ");
  }

  function parseDetailsHTML(html, id) {
    const title = titleFromPage(html);
    if (!title) throw new Error(`${NAME} details did not contain a title.`);
    const genres = genresFromPage(html);
    if (!genres.length) throw new Error(`${NAME} details did not list genres; the content gate cannot be applied.`);
    assertAllowed(title, genres);

    const cover = String(html).match(/<div\b[^>]*class=["'][^"']*\bfixed-img\b[^"']*["'][^>]*>[\s\S]*?(<img\b[^>]*>)/i);
    let image = "";
    if (cover) image = absoluteURL(attribute(cover[1], "data-src")) || absoluteURL(attribute(cover[1], "src"));
    if (!image || /default-placeholder/.test(image)) {
      image = absoluteURL(decodeEntities((String(html).match(/property=["']og:image["']\s+content=["']([^"']+)/i) || [])[1] || "")) || image;
    }

    const authorBlock = (String(html).match(/<div\b[^>]*class=["']author["'][^>]*>([\s\S]*?)<\/div>/i) || [, ""])[1];
    const authors = Array.from(new Set(
      Array.from(authorBlock.matchAll(/<span\b[^>]*itemprop=["']author["'][^>]*>([\s\S]*?)<\/span>/gi))
        .map((m) => stripHTML(m[1]))
        .filter((name) => name && !/^updating$/i.test(name)),
    ));

    const statusMatch = String(html).match(/<strong\b[^>]*class=["'](ongoing|completed|hiatus|cancelled|dropped)["'][^>]*>([\s\S]*?)<\/strong>/i);
    const status = statusMatch ? stripHTML(statusMatch[2]) : "Unknown";

    const descBlock = (String(html).match(/<p\b[^>]*class=["']description["'][^>]*>([\s\S]*?)<\/p>/i) || [, ""])[1];
    // The site prefixes a boilerplate sentence ending in "The Summary is".
    const marker = descBlock.search(/\bThe Summary is\b/i);
    const description = stripHTML(marker >= 0 ? descBlock.slice(marker).replace(/^The Summary is/i, "") : descBlock);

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

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    return parseDetailsHTML(await fetchDirect(href, { maxBytesHint: 3 * 1024 * 1024 }), href);
  }

  // A title page's genres, checked once per title for chapters and images.
  async function assertSeriesAllowed(href) {
    const cached = seriesGate.get(href);
    if (cached && Date.now() - cached.at < GATE_TTL) return cached.page;
    const page = await fetchDirect(href, { maxBytesHint: 3 * 1024 * 1024 });
    const genres = genresFromPage(page);
    if (!genres.length) throw new Error(`${NAME} title page did not list genres; the content gate cannot be applied.`);
    assertAllowed(titleFromPage(page), genres);
    if (seriesGate.size >= 32) seriesGate.delete(seriesGate.keys().next().value);
    seriesGate.set(href, { at: Date.now(), page });
    return page;
  }

  // --- chapters ------------------------------------------------------------------

  const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

  // Django style "Dec. 6, 2022, 5:25 a.m." -> YYYY-MM-DD, otherwise null.
  function parseDate(text) {
    const match = String(text || "").trim().match(/^([A-Za-z]{3,9})\.? (\d{1,2}), (\d{4})/);
    if (!match) return null;
    const month = MONTHS.indexOf(match[1].slice(0, 3).toLowerCase());
    if (month < 0) return null;
    return `${match[3]}-${String(month + 1).padStart(2, "0")}-${String(match[2]).padStart(2, "0")}`;
  }

  // Labels look like "314-5-eng-li" (chapter 314.5) or "40-low-quality-eng-li".
  function chapterLabel(raw) {
    const label = stripHTML(raw).replace(/[\s_]*-?eng-li\s*$/i, "").trim();
    const parts = label.match(/^(\d+)(?:-(\d{1,2}))?(?:[-\s]+(.*))?$/);
    if (!parts) return { title: label ? `Chapter ${label}` : "", number: null };
    const number = Number(parts[2] ? `${parts[1]}.${parts[2]}` : parts[1]);
    const extra = parts[3] ? ` (${parts[3].replace(/-/g, " ")})` : "";
    return { title: `Chapter ${parts[2] ? `${parts[1]}.${parts[2]}` : parts[1]}${extra}`, number };
  }

  // The all-chapters page lists only the selected title's chapters inside
  // <ul class="chapter-list">; chapter slugs may carry an older series name,
  // so ownership is the list itself, not the slug prefix.
  function parseChaptersHTML(html) {
    const list = String(html).match(/<ul\b[^>]*class=["'][^"']*\bchapter-list\b[^"']*["'][^>]*>([\s\S]*?)<\/ul>/i);
    if (!list) return { chapters: [], closed: false };
    const chapters = [];
    const seen = new Set();
    const pattern = /<li\b[^>]*class=["'][^"']*\bchapter-list-item\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi;
    const rows = list[1].includes("chapter-list-item")
      ? Array.from(list[1].matchAll(pattern)).map((m) => m[1])
      : Array.from(list[1].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)).map((m) => m[1]);
    for (const row of rows) {
      const link = row.match(/<a\b[^>]*href=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      let id;
      try { id = normalizedChapterURL(absoluteURL(decodeEntities(link[2]))); } catch (_) { continue; }
      if (seen.has(id)) continue;
      const labelHTML = (row.match(/<(?:strong|div)\b[^>]*class=["'][^"']*\bchapter-(?:title|number)\b[^"']*["'][^>]*>([\s\S]*?)<(?:span|\/strong|\/div)/i) || [, ""])[1];
      const label = chapterLabel(labelHTML);
      if (!label.title) continue;
      const time = row.match(/<time\b[^>]*datetime=["']([^"']+)["']/i);
      seen.add(id);
      chapters.push({
        id,
        href: id,
        url: id,
        title: label.title,
        number: label.number,
        releaseDate: time ? parseDate(decodeEntities(time[1])) : null,
        language: LANGUAGE,
      });
    }
    return { chapters, closed: true };
  }

  // "376-eng-li" in the title page's stats is the newest chapter's label.
  function advertisedLatest(html) {
    const match = String(html).match(/material-icons">book<\/i>\s*([0-9]+(?:-[0-9]{1,2})?)(?:-[a-z-]+)?\s*<\/strong>/i);
    if (!match) return null;
    return Number(match[1].replace("-", "."));
  }

  async function extractChapters(id) {
    const href = normalizedSeriesURL(id);
    const page = await assertSeriesAllowed(href);
    const html = await fetchDirect(`${href}all-chapters/`, { maxBytesHint: 8 * 1024 * 1024 });
    const { chapters, closed } = parseChaptersHTML(html);
    if (!closed || !chapters.length) throw new Error(`${NAME} returned no chapters for this series.`);
    // Completeness: the page's own preview list must be a subset, and the
    // newest advertised chapter must be present.
    const have = new Set(chapters.map((chapter) => chapter.id));
    const preview = parseChaptersHTML(page).chapters;
    if (preview.some((chapter) => !have.has(chapter.id))) {
      throw new Error(`${NAME} chapter list was incomplete; refusing to return a partial list.`);
    }
    const latest = advertisedLatest(page);
    const top = Math.max(...chapters.map((chapter) => (chapter.number === null ? -Infinity : chapter.number)));
    if (latest !== null && Number.isFinite(top) && top < latest) {
      throw new Error(`${NAME} chapter list was incomplete (newest ${top} of ${latest}).`);
    }
    return chapters;
  }

  // --- images --------------------------------------------------------------------

  function parseImagesHTML(html) {
    const pages = [];
    const seen = new Set();
    const pattern = /<img\b[^>]*>/gi;
    let match;
    while ((match = pattern.exec(String(html))) !== null) {
      const tag = match[0];
      // Page images carry id="image-N"; the site's trailing credits banner and
      // reaction icons do not.
      if (!/\bid=["']image-\d+["']/i.test(tag)) continue;
      const url = absoluteURL(attribute(tag, "data-src")) || absoluteURL(attribute(tag, "src"));
      if (!url.startsWith("https://") || seen.has(url)) continue;
      seen.add(url);
      pages.push({
        url,
        headers: { Accept: "image/avif,image/webp,image/*,*/*", Referer: `${BASE_URL}/` },
      });
    }
    return pages;
  }

  function seriesFromReader(html) {
    const nav = String(html).match(/<a\b[^>]*href=["']([^"']*\/manga\/[^"']+)["'][^>]*class=["'][^"']*\bnavChapter\b/i)
      || String(html).match(/<h1\b[^>]*>\s*<a\b[^>]*href=["']([^"']*\/manga\/[^"']+)["']/i);
    if (!nav) return null;
    try { return normalizedSeriesURL(absoluteURL(decodeEntities(nav[1]))); } catch (_) { return null; }
  }

  async function extractImages(id) {
    const href = normalizedChapterURL(id);
    const html = await fetchDirect(href, { maxBytesHint: 4 * 1024 * 1024 });
    const series = seriesFromReader(html);
    if (!series) throw new Error(`${NAME} chapter did not name its series; the content gate cannot be applied.`);
    await assertSeriesAllowed(series);
    const pages = parseImagesHTML(html);
    if (!pages.length) {
      const locked = /login to read|must be logged in|premium chapter/i.test(html);
      throw new Error(`${NAME} chapter returned no readable pages${locked ? " (chapter is locked)" : ""}.`);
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
    const feed = FEEDS[requested] ? requested : Object.keys(FEEDS)[0];
    return searchResults(`__feed:${feed}`, page);
  }

  const handlers = { searchResults, extractDetails, extractChapters, extractImages, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
