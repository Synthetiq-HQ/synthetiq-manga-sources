"use strict";

(() => {
  const BASE_URL = "https://www.mangahere.cc";
  // The mobile reader ("roll" view) renders every page image of a chapter as a
  // plain <img data-original=...> list. The desktop reader instead requests
  // eval-packed script per page, which this module never executes.
  const MOBILE_URL = "https://m.mangahere.cc";
  const PAGE_HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    Referer: `${BASE_URL}/`,
  };
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    // The image CDN answers HTTP 403 to requests without a site Referer.
    Referer: `${BASE_URL}/`,
  };
  // Content gate. This module never sends any age-confirmation cookie or
  // parameter. A title is shown only when its own series page (fetched without
  // any age flag) lists at least one genre, none of them is blocked, the site
  // shows no age-restriction warning for it and its name has no adult marker.
  // Anything else (unreadable page, no genres, network error) is refused.
  // Site genre ids passed as a server-side prefilter in search: 10 Shounen Ai,
  // 22 Ecchi, 24 Shoujo Ai, 25 Yuri, 26 Mature, 28 Yaoi, 29 Doujinshi,
  // 31 Adult, 33 Smut, 35 Shotacon, 36 Lolicon.
  const EXCLUDED_GENRE_IDS = "10,22,24,25,26,28,29,31,33,35,36";
  const EXCLUDED_GENRE_NAMES = new Set([
    "adult", "mature", "smut", "ecchi", "doujinshi", "hentai", "erotica", "pornographic",
    "lolicon", "shotacon", "yaoi", "yuri", "shoujo ai", "shounen ai", "shonen ai", "shojo ai",
  ]);
  const ADULT_TEXT_PATTERN = /hentai|porn|nsfw|erotic|\bsex|smut|ecchi|lolicon|shotacon|\bloli\b|\bshota\b|r-?18|\b18\s*\+|adult|mature|netorare|\bntr\b|yaoi|\byuri\b|doujin/i;
  const VERDICT_TTL = 30 * 60 * 1000;
  const VERDICT_MAX = 400;
  const verdicts = new Map();
  const LIST_EXAMINE_LIMIT = 24;
  // Listings must answer inside the manifest timeout (25 s). Series pages that
  // cannot be checked in time stay hidden (fail closed).
  const LIST_BUDGET_MS = 17_000;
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
    return /<title>\s*(?:Just a moment|Attention Required)/i.test(html)
      || /cf-challenge|challenge-platform|cf_chl_opt|turnstile/i.test(html);
  }

  async function fetchHTML(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") {
      throw new Error("MangaHere requires the fetchv2 bridge.");
    }
    const cached = options.noCache ? null : getCache.get(url);
    if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.body;
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1000 * (attempt - 1));
      const spacingWait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
      if (spacingWait > 0) await sleep(spacingWait);
      lastRequestAt = Date.now();
      let response = null;
      try {
        const headers = { ...PAGE_HEADERS, ...(options.headers || {}) };
        response = await globalThis.fetchv2(url, headers, "GET", null, {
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
        lastError = new Error(`MangaHere request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) {
        throw new Error(`MangaHere response was dropped: ${response.dropReason || "size policy"}.`);
      }
      const body = await responseText(response);
      if (!body) {
        lastError = new Error("MangaHere returned an empty response.");
        continue;
      }
      if (looksLikeChallenge(body)) {
        throw new Error("MangaHere returned a bot-check page instead of content.");
      }
      if (!options.noCache) {
        if (getCache.size >= 16) getCache.delete(getCache.keys().next().value);
        getCache.set(url, { at: Date.now(), body });
      }
      return body;
    }
    throw lastError || new Error("MangaHere request failed.");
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

  const SLUG = "[A-Za-z0-9][A-Za-z0-9_.-]*";

  function seriesSlug(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https?://(?:www\\.|m\\.)?mangahere\\.cc)?/?manga/(${SLUG})(?:/|$|[?#])`, "i"))
      || input.match(new RegExp(`^(${SLUG})$`));
    if (!match) throw new Error("Invalid MangaHere series identifier.");
    return match[1];
  }

  function seriesURL(value) {
    return `${BASE_URL}/manga/${seriesSlug(value)}`;
  }

  // Chapter id: https://www.mangahere.cc/manga/<slug>[/<volume>]/c<number>/1.html
  function parseChapterID(value) {
    const input = String(value || "").trim();
    const match = input.match(
      new RegExp(`^(?:https?://(?:www\\.|m\\.)?mangahere\\.cc)?/?(?:roll_)?manga/(${SLUG})/(?:(v[A-Za-z0-9.]+)/)?(c[0-9][0-9A-Za-z.]*)(?:/[0-9]+\\.html)?(?:[?#].*)?$`, "i"),
    );
    if (!match) throw new Error("Invalid MangaHere chapter identifier.");
    const path = `${match[1]}/${match[2] ? `${match[2]}/` : ""}${match[3]}`;
    return { path, id: `${BASE_URL}/manga/${path}/1.html` };
  }

  function chapterNumber(title, href) {
    const fromHref = String(href || "").match(/\/c([0-9]+(?:\.[0-9]+)?)\/[0-9]+\.html/i);
    if (fromHref) return Number(fromHref[1]);
    const fromTitle = String(title || "").match(/Ch\.?\s*([0-9]+(?:\.[0-9]+)?)/i);
    return fromTitle ? Number(fromTitle[1]) : null;
  }

  function isoDate(text) {
    const match = String(text || "").match(/([A-Z][a-z]{2})[a-z]*\s+(\d{1,2}),\s*(\d{4})/);
    if (!match) return null;
    const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    const month = months.indexOf(match[1].toLowerCase()) + 1;
    if (!month) return null;
    return `${match[3]}-${String(month).padStart(2, "0")}-${match[2].padStart(2, "0")}`;
  }

  function pagerInfo(html, currentPage) {
    const pager = String(html).match(/<div class="pager-list-left">([\s\S]*?)<\/div>/i);
    let highest = currentPage;
    if (pager) {
      for (const entry of pager[1].matchAll(/<a\b[^>]*>\s*(\d+)\s*<\/a>/gi)) {
        highest = Math.max(highest, Number(entry[1]));
      }
    }
    return highest > currentPage;
  }

  // Works for both the search grid (manga-list-4) and directory grid
  // (manga-list-1): a cover link directly followed by the cover <img>.
  function parseListHTML(html, currentPage) {
    const items = [];
    const seen = new Set();
    const pattern = new RegExp(
      `<a\\b[^>]*href="/manga/(${SLUG})/"[^>]*title="([^"]*)"[^>]*>\\s*<img\\b[^>]*src="([^"]+)"`,
      "gi",
    );
    let match;
    while ((match = pattern.exec(html)) !== null) {
      const id = `${BASE_URL}/manga/${match[1]}`;
      const title = stripHTML(match[2]);
      if (!title || seen.has(id)) continue;
      seen.add(id);
      items.push({ id, href: id, title, image: httpsURL(match[3]) });
    }
    return { items, hasMore: pagerInfo(html, currentPage) };
  }

  function isAgeGated(html) {
    return /id="checkAdult"/i.test(html) || /Caution to under-aged viewers/i.test(html);
  }

  function requireNotGated(html) {
    if (isAgeGated(html)) {
      throw new Error("MangaHere shows an age-restriction page for this series; it is excluded by content policy.");
    }
  }

  function genresFromDetails(html) {
    const block = String(html).match(/<p class="detail-info-right-tag-list">([\s\S]*?)<\/p>/i);
    if (!block) return [];
    return Array.from(block[1].matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi))
      .map((entry) => stripHTML(entry[1]))
      .filter(Boolean);
  }

  function normalizeGenre(value) {
    return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  // Returns { ok, reason }. Fails closed on an empty genre list.
  function judgeSeries(html, title, genres) {
    if (isAgeGated(html)) return { ok: false, reason: "the site shows an age-restriction warning" };
    if (!genres.length) return { ok: false, reason: "its genres could not be read" };
    const blocked = genres.filter((genre) => EXCLUDED_GENRE_NAMES.has(normalizeGenre(genre)));
    if (blocked.length) return { ok: false, reason: `genre ${blocked.join(", ")}` };
    if (!title) return { ok: false, reason: "its title could not be read" };
    if (ADULT_TEXT_PATTERN.test(title)) return { ok: false, reason: "its title carries an adult marker" };
    return { ok: true, reason: "" };
  }

  function requireAllowedGenres(genres, html = "", title = "x") {
    const verdict = judgeSeries(html, title, genres);
    if (!verdict.ok) {
      throw new Error(`MangaHere series is excluded by content policy (${verdict.reason}).`);
    }
  }

  function parseDetailsHTML(html, href) {
    const title = stripHTML((html.match(/<span class="detail-info-right-title-font">([\s\S]*?)<\/span>/i) || [])[1] || "");
    if (!title && !isAgeGated(html)) throw new Error("MangaHere details did not contain a title.");
    const genres = genresFromDetails(html);
    requireAllowedGenres(genres, html, title);

    const status = stripHTML((html.match(/<span class="detail-info-right-title-tip">([\s\S]*?)<\/span>/i) || [])[1] || "") || "Unknown";
    const authorBlock = (html.match(/<p class="detail-info-right-say">([\s\S]*?)<\/p>/i) || [])[1] || "";
    const authors = Array.from(authorBlock.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi))
      .map((entry) => stripHTML(entry[1]))
      .filter(Boolean);
    const full = (html.match(/<p\b[^>]*class="fullcontent"[^>]*>([\s\S]*?)<\/p>/i) || [])[1];
    const short = (html.match(/<p class="detail-info-right-content">([\s\S]*?)<\/p>/i) || [])[1];
    const description = stripHTML(full || (short || "").replace(/<a\b[\s\S]*?<\/a>/gi, ""));
    const image = httpsURL((html.match(/<img class="detail-info-cover-img"[^>]*src="([^"]+)"/i) || [])[1] || "");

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

  // The series page holds two complete tabs: loose chapters (#list-1) and
  // chapters grouped by volume (#list-2). Both are parsed; every link must
  // sit under this series' own /manga/<slug>/ path, which also excludes the
  // "You may like" recommendations that follow the chapter lists.
  function parseChaptersHTML(html, seriesURLValue) {
    requireNotGated(html);
    const start = html.search(/<div id="chapterlist"/i);
    if (start === -1) return [];
    const markup = html.slice(start);
    const prefix = `/manga/${seriesSlug(seriesURLValue).toLowerCase()}/`;
    const chapters = [];
    const seen = new Set();
    const pattern = /<li\b[^>]*>\s*<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>\s*<\/li>/gi;
    let match;
    while ((match = pattern.exec(markup)) !== null) {
      const path = decodeEntities(match[1]).trim();
      if (!path.toLowerCase().startsWith(prefix)) continue;
      let parsed;
      try {
        parsed = parseChapterID(path);
      } catch (_) {
        continue;
      }
      if (seen.has(parsed.id)) continue;
      const label = stripHTML((match[2].match(/<p class="title3">([\s\S]*?)<\/p>/i) || [])[1] || "");
      if (!label) continue;
      const date = stripHTML((match[2].match(/<p class="title2">([\s\S]*?)<\/p>/i) || [])[1] || "");
      seen.add(parsed.id);
      chapters.push({
        id: parsed.id,
        href: parsed.id,
        url: parsed.id,
        title: label,
        number: chapterNumber(label, parsed.id),
        releaseDate: isoDate(date),
        language: "en",
      });
    }
    // Newest first; a stable sort keeps source order for equal numbers.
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

  function parseImagesHTML(html) {
    const pages = [];
    const seen = new Set();
    for (const tag of String(html).match(/<img\b[^>]*>/gi) || []) {
      if (!/\bclass="[^"]*\b(?:reader-page|lazy)\b/i.test(tag)) continue;
      const raw = (tag.match(/\bdata-original="([^"]+)"/i) || [])[1];
      const url = httpsURL(raw);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { ...IMAGE_HEADERS } });
    }
    // The reader labels each page "n/total"; a shorter list means a partial
    // response and must not be presented as a complete chapter.
    const totals = Array.from(String(html).matchAll(/class="roll-page">\s*\d+\s*\/\s*(\d+)\s*</gi))
      .map((entry) => Number(entry[1]));
    const expected = totals.length ? Math.max(...totals) : 0;
    if (expected && pages.length < expected) {
      throw new Error(`MangaHere chapter returned ${pages.length} of ${expected} pages.`);
    }
    return pages;
  }


  // Standard p,a,c,k,e,d unpacker implemented as plain string work. The packed
  // text is only ever parsed and substituted; it is never evaluated.
  function packedBase(value, radix) {
    const digits = "0123456789abcdefghijklmnopqrstuvwxyz";
    const head = value < radix ? "" : packedBase(Math.floor(value / radix), radix);
    const rest = value % radix;
    return head + (rest > 35 ? String.fromCharCode(rest + 29) : digits[rest]);
  }

  function unpackPacked(source) {
    const match = String(source).match(
      /\}\('((?:[^'\\]|\\[\s\S])*)',\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:[^'\\]|\\[\s\S])*)'\.split\('\|'\)/,
    );
    if (!match) return "";
    let payload = match[1].replace(/\\([\s\S])/g, "$1");
    const radix = Number(match[2]);
    const count = Number(match[3]);
    const words = match[4].split("|");
    if (!(radix >= 2 && radix <= 62) || count > 5000) return "";
    for (let index = Math.min(count, words.length) - 1; index >= 0; index -= 1) {
      if (!words[index]) continue;
      payload = payload.replace(new RegExp(`\\b${packedBase(index, radix)}\\b`, "g"), () => words[index]);
    }
    return payload;
  }

  function packedScripts(text) {
    return String(text).match(/eval\(function\(p,a,c,k,e,d\)[\s\S]*?\.split\('\|'\),\s*0\s*,\s*\{\}\)\)/g) || [];
  }

  // Desktop reader fallback: used only when the mobile reader has no pages.
  async function extractDesktopImages(chapter) {
    const pageURL = `${BASE_URL}/manga/${chapter.path}/1.html`;
    const html = await fetchHTML(pageURL, { maxBytesHint: 4 * 1024 * 1024 });
    requireNotGated(html);
    const chapterID = (html.match(/var\s+chapterid\s*=\s*(\d+)/) || [])[1];
    const imageCount = Number((html.match(/var\s+imagecount\s*=\s*(\d+)/) || [])[1]);
    let key = "";
    for (const script of packedScripts(html)) {
      const plain = unpackPacked(script);
      const assignment = plain.match(/guidkey\s*=\s*((?:'[^']*'\s*\+?\s*)+)/);
      if (assignment) {
        key = Array.from(assignment[1].matchAll(/'([^']*)'/g)).map((entry) => entry[1]).join("");
        break;
      }
    }
    if (!chapterID || !imageCount || !key || imageCount > 400) {
      throw new Error("MangaHere desktop reader did not expose chapter metadata.");
    }
    const pages = [];
    const seen = new Set();
    // Each response carries the requested page and the one after it.
    for (let page = 1; page <= imageCount; page += 2) {
      const body = await fetchHTML(
        `${BASE_URL}/manga/${chapter.path}/chapterfun.ashx?cid=${chapterID}&page=${page}&key=${key}`,
        { headers: { Referer: pageURL }, noCache: true, maxBytesHint: 64 * 1024 },
      );
      const plain = unpackPacked(body);
      const base = (plain.match(/var\s+pix\s*=\s*"([^"]*)"/) || [])[1];
      const list = (plain.match(/var\s+pvalue\s*=\s*\[([^\]]*)\]/) || [])[1];
      if (base === undefined || !list) throw new Error(`MangaHere page script was unreadable at page ${page}.`);
      for (const entry of list.matchAll(/"([^"]+)"/g)) {
        const url = httpsURL(`${base}${entry[1]}`);
        if (!url || seen.has(url)) continue;
        seen.add(url);
        pages.push({ url, headers: { ...IMAGE_HEADERS } });
      }
    }
    // The desktop reader counts the site's closing app-promo card as the last
    // page (the mobile reader omits it); it is not part of the chapter.
    if (pages.length === imageCount && pages.length > 1) pages.pop();
    return pages;
  }

  function queryText(query) {
    if (query && typeof query === "object") return String(query.text || query.query || "");
    return String(query || "");
  }

  // Series page verdict, cached. Network or parse failures are not cached and
  // are reported as refusals by callers.
  async function seriesVerdict(slug) {
    const key = slug.toLowerCase();
    const cached = verdicts.get(key);
    if (cached && Date.now() - cached.at < VERDICT_TTL) return cached.verdict;
    const html = await fetchHTML(`${BASE_URL}/manga/${slug}/`, { maxBytesHint: 8 * 1024 * 1024 });
    const title = stripHTML((html.match(/<span class="detail-info-right-title-font">([\s\S]*?)<\/span>/i) || [])[1] || "");
    const verdict = judgeSeries(html, title, genresFromDetails(html));
    if (verdicts.size >= VERDICT_MAX) verdicts.delete(verdicts.keys().next().value);
    verdicts.set(key, { at: Date.now(), verdict });
    return verdict;
  }

  async function requireSafeSeries(id) {
    const slug = seriesSlug(id);
    const verdict = await seriesVerdict(slug);
    if (!verdict.ok) {
      throw new Error(`MangaHere series is excluded by content policy (${verdict.reason}).`);
    }
  }

  // Keeps only items whose series page passes the gate; any failure hides the
  // item. At most LIST_EXAMINE_LIMIT items are examined per page.
  async function filterSafe(items, limit = LIST_EXAMINE_LIMIT, deadline = Date.now() + LIST_BUDGET_MS) {
    const candidates = items.slice(0, limit);
    const safe = new Array(candidates.length).fill(false);
    let next = 0;
    async function worker() {
      while (next < candidates.length) {
        const index = next;
        next += 1;
        if (Date.now() >= deadline && !verdicts.has(seriesSlug(candidates[index].id).toLowerCase())) continue;
        try {
          const verdict = await seriesVerdict(seriesSlug(candidates[index].id));
          safe[index] = verdict.ok === true;
        } catch (_) {
          safe[index] = false;
        }
      }
    }
    await Promise.all([worker(), worker()]);
    return candidates.filter((_, index) => safe[index]);
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const text = queryText(query).trim().slice(0, 200);
    const url = `${BASE_URL}/search?title=${encodeURIComponent(text).replace(/%20/g, "+")}`
      + `&nogenres=${EXCLUDED_GENRE_IDS}${currentPage > 1 ? `&page=${currentPage}` : ""}`;
    const parsed = parseListHTML(await fetchHTML(url, { maxBytesHint: 2 * 1024 * 1024 }), currentPage);
    return { items: await filterSafe(parsed.items), hasMore: parsed.hasMore };
  }

  async function directoryPage(feed, page, limit = LIST_EXAMINE_LIMIT, deadline) {
    const currentPage = Math.max(1, Number(page) || 1);
    const suffix = feed === "latest" ? "?latest" : "";
    const path = currentPage > 1 ? `/directory/${currentPage}.htm` : "/directory/";
    const parsed = parseListHTML(await fetchHTML(`${BASE_URL}${path}${suffix}`, { maxBytesHint: 2 * 1024 * 1024 }), currentPage);
    if (!parsed.items.length) throw new Error("MangaHere directory returned no titles.");
    return { items: await filterSafe(parsed.items, limit, deadline), hasMore: parsed.hasMore };
  }

  async function extractDetails(id) {
    const href = seriesURL(id);
    return parseDetailsHTML(await fetchHTML(`${href}/`, { maxBytesHint: 8 * 1024 * 1024 }), href);
  }

  async function extractChapters(id) {
    const href = seriesURL(id);
    const html = await fetchHTML(`${href}/`, { maxBytesHint: 8 * 1024 * 1024 });
    const title = stripHTML((html.match(/<span class="detail-info-right-title-font">([\s\S]*?)<\/span>/i) || [])[1] || "");
    requireAllowedGenres(genresFromDetails(html), html, title);
    const chapters = parseChaptersHTML(html, href);
    if (!chapters.length) throw new Error("MangaHere returned no chapters for this series.");
    return chapters;
  }

  async function extractImages(id) {
    const chapter = parseChapterID(id);
    await requireSafeSeries(chapter.path.split("/")[0]);
    const html = await fetchHTML(`${MOBILE_URL}/roll_manga/${chapter.path}/1.html`, {
      maxBytesHint: 4 * 1024 * 1024,
    });
    if (/licensed(?: and not available|\.\s*it.{0,8}s not available)/i.test(html)) {
      throw new Error("MangaHere marks this chapter as licensed and not available.");
    }
    let pages = parseImagesHTML(html);
    if (!pages.length) pages = await extractDesktopImages(chapter);
    if (!pages.length) throw new Error("MangaHere chapter returned no readable pages.");
    return pages;
  }

  async function discoveryHome() {
    // Serialized to stay well inside the host's request pacing.
    const started = Date.now();
    const popular = await directoryPage("popular", 1, 12, started + LIST_BUDGET_MS / 2);
    const latest = await directoryPage("latest", 1, 12, started + LIST_BUDGET_MS);
    return {
      sections: [
        { id: "popular", title: "Popular", items: popular.items },
        { id: "latest", title: "Latest Updates", items: latest.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const feed = String(feedID || "").toLowerCase() === "latest" ? "latest" : "popular";
    return directoryPage(feed, page);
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
