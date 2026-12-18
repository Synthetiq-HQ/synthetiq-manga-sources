"use strict";

(() => {
  // ManhuaBuddy (manhuabuddy.com): plain server-rendered HTML site. Titles live
  // under /manhwa/<slug>, chapters under /manhwa/<slug>/<chapter-segment> and
  // every page image is present in the chapter HTML. Page images are
  // hotlink-protected: they need the site's own Referer.
  //
  // CONTENT GATE (fail closed). The site mixes adult/mature titles into every
  // listing and search result, and listing/search cards carry no genre tags.
  // Therefore every title shown in search or discovery is verified against its
  // own title page genre tags first; a title that is tagged with a blocked
  // genre, has no genre line, or cannot be fetched is dropped. Details,
  // chapters and images are refused for blocked or unverifiable titles too.
  const SITE = {
    name: "ManhuaBuddy",
    baseURL: "https://manhuabuddy.com",
    language: "en",
    feeds: {
      popular: { title: "Popular", path: "top-manhua" },
      latest: { title: "New Releases", path: "new-manga" },
      manhwa: { title: "Top Manhwa", path: "top-manhwa" },
      manga: { title: "Top Manga", path: "top-manga" },
    },
    homeFeeds: ["popular", "latest"],
    homeItemLimit: 10,
    minRequestSpacing: 500,
    verifyConcurrency: 2,
    blockedGenres: [
      "adult", "mature", "mature-18", "ecchi", "hentai", "smut", "fetish", "incest",
      "loli", "lolicon", "shotacon", "netorare-ntr", "ntr", "omegaverse", "sm-bdsm",
      "sm-bdsm-sub-dom", "bdsm", "yaoi", "yaoibl", "bl", "boys-love", "doujinshi",
      "sexual-violence", "sexual-content", "erotica", "nsfw", "r18", "r-18", "18",
      "porn", "pornographic", "lemon", "suggestive", "uncensored", "harem", "gender-bender",
      "girls-love", "yuri", "shounen-ai", "shoujo-ai", "slice-of-life-adult", "seinen-adult",
    ],
  };

  const BASE_URL = SITE.baseURL.replace(/\/+$/, "");
  const ESCAPED_BASE = BASE_URL.replace(/[.*+?^${}()|[\]\\\/]/g, "\\$&");
  const HTML_HEADERS = { Accept: "text/html,application/xhtml+xml", Referer: `${BASE_URL}/` };
  const IMAGE_HEADERS = { Accept: "image/avif,image/webp,image/*,*/*", Referer: `${BASE_URL}/` };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 522, 524]);
  const MAX_ATTEMPTS = 3;
  const GET_CACHE_TTL = 45_000;
  const VERDICT_TTL = 30 * 60 * 1000;
  const getCache = new Map();
  const verdicts = new Map();
  let nextSlot = 0;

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
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${SITE.name} requires the fetchv2 bridge.`);
    const cacheKey = `GET ${url}`;
    if (!options.noCache) {
      const cached = getCache.get(cacheKey);
      if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.body;
    }
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1000 * (attempt - 1));
      const slot = Math.max(Date.now(), nextSlot);
      nextSlot = slot + SITE.minRequestSpacing;
      if (slot > Date.now()) await sleep(slot - Date.now());
      let response = null;
      try {
        response = await globalThis.fetchv2(url, { ...HTML_HEADERS }, "GET", null, {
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
        if (status === 404 && options.allow404) return null;
        const body = await responseText(response).catch(() => "");
        if (looksLikeChallenge(body)) {
          throw new Error(`${SITE.name} is showing a bot-check page (HTTP ${status}); it cannot be read without a browser.`);
        }
        lastError = new Error(`${SITE.name} request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) throw new Error(`${SITE.name} response was dropped: ${response.dropReason || "size policy"}.`);
      const body = await responseText(response);
      if (looksLikeChallenge(body)) throw new Error(`${SITE.name} is showing a bot-check page; it cannot be read without a browser.`);
      if (body && body.trim()) {
        if (getCache.size >= 24) getCache.delete(getCache.keys().next().value);
        getCache.set(cacheKey, { at: Date.now(), body });
        return body;
      }
      lastError = new Error(`${SITE.name} returned an empty response.`);
    }
    throw lastError || new Error(`${SITE.name} request failed.`);
  }

  // Strict RFC 3986: anything outside the unreserved/reserved sets (spaces,
  // [ ], quotes, non-ASCII, ...) is percent-encoded and a bare % becomes %25.
  // Existing %XX escapes are kept so the result is stable when applied twice.
  function encodeStrict(value) {
    return String(value)
      .replace(/%(?![0-9A-Fa-f]{2})/g, "%25")
      .replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/gu, (character) => encodeURIComponent(character));
  }

  function absoluteURL(value) {
    const input = String(value || "").trim();
    if (!input) return "";
    if (input.startsWith("https://")) return encodeStrict(input);
    if (input.startsWith("//")) return encodeStrict(`https:${input}`);
    if (input.startsWith("/")) return encodeStrict(`${BASE_URL}${input}`);
    return "";
  }

  // --- identifiers -------------------------------------------------------------

  const SLUG = "[a-z0-9][a-z0-9._~%-]*";
  // Search result cards link to /read-hentai/<slug> on this site, the same
  // title is served under /manhwa/<slug>; the canonical id is always /manhwa/.
  const SERIES_PATHS = "(?:manhwa|read-hentai)";

  function seriesSlugOf(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:${ESCAPED_BASE})?\\/?${SERIES_PATHS}\\/(${SLUG})(?:\\/|[?#]|$)`, "i"));
    if (match) return match[1].toLowerCase();
    if (new RegExp(`^${SLUG}$`, "i").test(input)) return input.toLowerCase();
    throw new Error(`Invalid ${SITE.name} series identifier.`);
  }

  function seriesURL(slug) {
    return encodeStrict(`${BASE_URL}/manhwa/${slug}`);
  }

  function normalizedSeriesURL(value) {
    return seriesURL(seriesSlugOf(value));
  }

  function normalizedChapterURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:${ESCAPED_BASE})?\\/?manhwa\\/(${SLUG})\\/(${SLUG})(?:\\/|[?#]|$)`, "i"));
    if (!match) throw new Error(`Invalid ${SITE.name} chapter identifier.`);
    return encodeStrict(`${BASE_URL}/manhwa/${match[1].toLowerCase()}/${match[2].toLowerCase()}`);
  }

  function chapterNumber(title, href) {
    const fromTitle = String(title || "").match(/(?:chapter|chap\.?|ch\.?|episode|ep\.?)[\s#:-]*([0-9]+(?:\.[0-9]+)?)/i);
    if (fromTitle) return Number(fromTitle[1]);
    const fromHref = String(href || "").match(/\/chapter-([0-9]+)(?:-([0-9]+))?-ch[0-9]+\/?$/i);
    if (fromHref) return Number(fromHref[2] ? `${fromHref[1]}.${fromHref[2]}` : fromHref[1]);
    return null;
  }

  const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

  function parseDate(text) {
    const value = stripHTML(text);
    const pad = (n) => String(n).padStart(2, "0");
    let match = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) return `${match[1]}-${match[2]}-${match[3]}`;
    match = value.match(/^([A-Za-z]{3,9})\.? (\d{1,2}),? (\d{4})$/);
    if (match) {
      const month = MONTHS.indexOf(match[1].slice(0, 3).toLowerCase());
      if (month >= 0) return `${match[3]}-${pad(month + 1)}-${pad(match[2])}`;
    }
    return null;
  }

  function imageFromTag(tag) {
    for (const name of ["data-original", "data-src", "data-lazy-src", "src"]) {
      const value = attribute(tag, name).replace(/[\r\n\t]+/g, "").trim();
      if (value && !value.startsWith("data:") && !/loading\.svg$/i.test(value)) return absoluteURL(value);
    }
    return "";
  }

  // --- content gate --------------------------------------------------------------

  function normalizeGenre(value) {
    return stripHTML(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  const BLOCKED_GENRES = new Set(SITE.blockedGenres.map(normalizeGenre).filter(Boolean));

  // Text markers. The site tags many sexual titles only as "Romance" or
  // "Drama", so title, slug and description are scanned as well. Deliberately
  // broad: over-blocking is acceptable, a leak is not. "Reverse harem" is a
  // romance label and stays allowed; a plain "harem" is blocked.
  const ADULT_TEXT = new RegExp([
    "hentai", "ecchi", "smut", "erotic", "porn", "nsfw", "r-?18", "\\bx-?rated\\b", "\\bsex", "sexy", "sexual",
    "seduc", "naked", "\\bnude", "\\blust", "orgasm", "bdsm", "fetish", "incest", "\\bloli", "shota", "yaoi", "yuri",
    "\\bmilf", "aphrodisiac", "tanetsuke", "kotobazeme", "nikushoku", "\\brape", "\\braping", "molest", "breeding",
    "\\bslave", "\\bconcubine", "sleep(?:ing)? (?:with|together)", "\\bbed\\b", "\\bbedroom", "one[- ]night",
    "(?<!reverse[ -])\\bharem", "mature", "adult", "uncensored", "erotica", "\\bntr\\b", "netorare", "boys.?love", "girls.?love",
    "virgin", "\\bpenis", "\\bbreasts?\\b", "genitals?", "\\bcum(?:shot|ming)?\\b", "kinky", "pervert", "lewd", "dirty talk",
  ].join("|"), "i");

  function blockedText(...values) {
    const text = values.map((value) => stripHTML(value)).join(" \n ");
    const match = text.match(ADULT_TEXT);
    return match ? match[0] : null;
  }

  function blockedGenre(genres) {
    return (genres || []).find((genre) => BLOCKED_GENRES.has(normalizeGenre(genre))) || null;
  }

  // Genre tags of a title page: the "Genres" row of the info block. Both the
  // label and the slug of every tag are checked by the gate.
  function genreTagsFromTitlePage(html) {
    const row = String(html).match(
      /<span\b[^>]*class=["'][^"']*\bline-text\b[^"']*["'][^>]*>\s*Genres?\s*:?\s*<\/span>\s*<span\b[^>]*class=["'][^"']*\bline-content\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i,
    );
    if (!row) return [];
    const tags = [];
    for (const anchor of row[1].matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
      const label = stripHTML(anchor[2]);
      const slug = (attribute(anchor[1], "href").match(/\/genre\/([^/?#]+)/i) || [])[1] || "";
      if (label) tags.push(label);
      if (slug) tags.push(decodeURIComponent(slug));
    }
    return tags;
  }

  function genreLabels(html) {
    const row = String(html).match(
      /<span\b[^>]*class=["'][^"']*\bline-text\b[^"']*["'][^>]*>\s*Genres?\s*:?\s*<\/span>\s*<span\b[^>]*class=["'][^"']*\bline-content\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i,
    );
    if (!row) return [];
    return Array.from(row[1].matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)).map((m) => stripHTML(m[1])).filter(Boolean);
  }

  function assertAllowedTitlePage(html) {
    const tags = genreTagsFromTitlePage(html);
    if (!tags.length) {
      throw new Error(`${SITE.name} title has no genre tags, so it cannot be checked against the adult-content filter and is not available.`);
    }
    const hit = blockedGenre(tags);
    if (hit) {
      throw new Error(`${SITE.name} title is tagged "${hit}" and is not available in this module (adult/mature content is excluded).`);
    }
    const heading = (String(html).match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || "";
    const descriptions = Array.from(String(html).matchAll(/<div\b[^>]*class=["']desc["'][^>]*>([\s\S]*?)<\/div>/gi)).map((m) => m[1]);
    const ogDescription = (String(html).match(/og:description"\s+content="([^"]*)"/i) || [])[1] || "";
    const marker = blockedText(heading, ...descriptions, ogDescription);
    if (marker) {
      throw new Error(`${SITE.name} title text contains the adult marker "${marker}" and is not available in this module (adult/mature content is excluded).`);
    }
    if (!heading.trim()) {
      throw new Error(`${SITE.name} title has no heading, so it cannot be checked against the adult-content filter and is not available.`);
    }
  }

  // Fetches and verifies one title page. Returns { html } for an allowed title,
  // throws for a blocked or unverifiable one. The verdict is cached.
  async function checkedTitlePage(slug, needHTML = true) {
    const cached = verdicts.get(slug);
    if (cached && Date.now() - cached.at < VERDICT_TTL) {
      if (cached.error) throw new Error(cached.error);
      if (!needHTML) return null;
    }
    const html = await fetchDirect(seriesURL(slug), { maxBytesHint: 3 * 1024 * 1024 });
    try {
      assertAllowedTitlePage(html);
    } catch (error) {
      if (verdicts.size >= 600) verdicts.delete(verdicts.keys().next().value);
      verdicts.set(slug, { at: Date.now(), error: error.message });
      throw error;
    }
    if (verdicts.size >= 600) verdicts.delete(verdicts.keys().next().value);
    verdicts.set(slug, { at: Date.now(), error: null });
    return html;
  }

  async function mapLimited(values, limit, work) {
    const results = new Array(values.length);
    let index = 0;
    const runners = Array.from({ length: Math.min(limit, values.length) }, async () => {
      while (index < values.length) {
        const current = index;
        index += 1;
        results[current] = await work(values[current]);
      }
    });
    await Promise.all(runners);
    return results;
  }

  // Keeps only titles whose own page proves they are allowed. A title whose
  // page cannot be read is dropped; if nothing at all could be read the first
  // error is thrown so an outage or bot-check is not shown as an empty list.
  async function filterAllowed(items) {
    let firstFailure = null;
    let readable = 0;
    const kept = await mapLimited(items, SITE.verifyConcurrency, async (item) => {
      try {
        const early = blockedText(item.title, seriesSlugOf(item.id).replace(/[-_.]+/g, " "));
        if (early) { readable += 1; return null; }
        await checkedTitlePage(seriesSlugOf(item.id), false);
        readable += 1;
        return item;
      } catch (error) {
        if (!/is tagged|has no genre tags|adult marker|no heading/.test(String(error && error.message))) firstFailure = firstFailure || error;
        else readable += 1;
        return null;
      }
    });
    if (items.length && !readable && firstFailure) throw firstFailure;
    return kept.filter(Boolean);
  }

  // --- listings and search --------------------------------------------------------

  function hasNextPage(html, page) {
    const region = (String(html).match(/<ul\b[^>]*class=["'][^"']*\bpagination\b[\s\S]*?<\/ul>/i) || [""])[0];
    return new RegExp(`[?&]page=${page + 1}\\b`).test(region);
  }

  // Cards of the main list ("list_wrap"); the sidebar uses a different markup
  // (h3.tit) and is ignored.
  function parseCardsHTML(html) {
    const items = [];
    const seen = new Set();
    const start = String(html).search(/<div\b[^>]*class=["'][^"']*\blist_wrap\b[^"']*["'][^>]*>/i);
    const region = start >= 0 ? String(html).slice(start) : "";
    const blocks = region.split(/<div\b[^>]*class=["']visual["'][^>]*>/i).slice(1);
    for (const block of blocks) {
      const link = block.match(/<h3\b[^>]*class=["'][^"']*\btitle\b[^"']*["'][^>]*>\s*<a\b[^>]*href=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      let slug;
      try { slug = seriesSlugOf(absoluteURL(decodeEntities(link[2]))); } catch (_) { continue; }
      const id = seriesURL(slug);
      const title = stripHTML(link[3]);
      if (!title || seen.has(id)) continue;
      const img = block.match(/<img\b[^>]*>/i);
      seen.add(id);
      items.push({ id, href: id, title, image: img ? imageFromTag(img[0]) : "" });
    }
    return items;
  }

  function feedName(query) {
    const match = String(query || "").match(/^__feed:(\w+)$/);
    return match && SITE.feeds[match[1]] ? match[1] : null;
  }

  async function searchResults(query, page = 1, options = {}) {
    const currentPage = Math.max(1, Number(page) || 1);
    const feed = feedName(query);
    const text = String(query || "").trim().slice(0, 200);
    if (!feed && !text) return { items: [], hasMore: false };
    // Adult search terms never reach the site.
    if (!feed && blockedText(text)) return { items: [], hasMore: false };
    // The site's search is a single unpaginated result list.
    if (!feed && currentPage > 1) return { items: [], hasMore: false };
    const url = feed
      ? `${BASE_URL}/${SITE.feeds[feed].path}${currentPage > 1 ? `?page=${currentPage}` : ""}`
      : `${BASE_URL}/search?s=${encodeURIComponent(text).replace(/%20/g, "+")}`;
    const html = await fetchDirect(url, { maxBytesHint: 2 * 1024 * 1024 });
    let raw = parseCardsHTML(html);
    if (!raw.length) {
      const recognised = !feed && /No matches found/i.test(html);
      if (!recognised && !(feed && currentPage > 1)) {
        throw new Error(`${SITE.name} ${feed ? "listing" : "search"} page was not recognised (no results markup).`);
      }
    }
    const hasMore = feed ? hasNextPage(html, currentPage) : false;
    // Cheap text screen first, then verify cards one by one until the limit of
    // allowed titles is reached (so a limited list is not thinned out by the gate).
    raw = raw.filter((item) => !blockedText(item.title, seriesSlugOf(item.id).replace(/[-_.]+/g, " ")));
    if (options.limit && raw.length > options.limit) {
      const kept = [];
      for (let start = 0; start < raw.length && kept.length < options.limit; start += SITE.verifyConcurrency * 2) {
        kept.push(...await filterAllowed(raw.slice(start, start + SITE.verifyConcurrency * 2)));
      }
      return { items: kept.slice(0, options.limit), hasMore };
    }
    return { items: await filterAllowed(raw), hasMore };
  }

  // --- details ----------------------------------------------------------------------

  function parseDetailsHTML(html, id) {
    const heading = String(html).match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    const title = stripHTML(heading ? heading[1] : "")
      || stripHTML(((html.match(/og:title"\s+content="([^"]+)"/i) || [])[1] || "").replace(/\s*[-|–]\s*[^-|–]*$/, ""));
    if (!title) throw new Error(`${SITE.name} details did not contain a title.`);
    const genres = genreLabels(html);

    const cover = String(html).match(/<div\b[^>]*class=["'][^"']*\bmanga-cover\b[^"']*["'][^>]*>[\s\S]*?(<img\b[^>]*>)/i);
    const image = (cover ? imageFromTag(cover[1]) : "")
      || absoluteURL(decodeEntities((html.match(/og:image"\s+content="([^"]+)"/i) || [])[1] || ""));

    const info = (String(html).match(/<div\b[^>]*class=["'][^"']*\bmanga-info\b[\s\S]*?(?=<div\b[^>]*class=["'][^"']*\bshared-box)/i) || [""])[0];
    const authors = Array.from(new Set(
      Array.from(info.matchAll(/<a\b[^>]*href=["'][^"']*\/author\/[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi))
        .map((m) => stripHTML(m[1])).filter(Boolean),
    ));
    const rawStatus = stripHTML((info.match(/Status:\s*<\/span>\s*<span\b[^>]*>([\s\S]*?)<\/span>/i) || [])[1] || "");
    const status = rawStatus || "Unknown";

    const desc = String(html).match(/<div\b[^>]*class=["']desc["'][^>]*>([\s\S]*?)<\/div>/i);
    const description = desc
      ? stripHTML(desc[1].replace(/<h2\b[\s\S]*?<\/h2>/gi, ""))
      : decodeEntities((html.match(/og:description"\s+content="([^"]*)"/i) || [])[1] || "").trim();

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

  // --- chapters ----------------------------------------------------------------------

  // Only anchors of the title's own #chapter-list that point inside the
  // series path are accepted.
  function parseChaptersHTML(html, seriesID) {
    const chapters = [];
    const seen = new Set();
    const prefix = `${normalizedSeriesURL(seriesID).toLowerCase()}/`;
    const list = String(html).match(/<ul\b[^>]*\bid=["']chapter-list["'][^>]*>([\s\S]*?)<\/ul>/i);
    if (!list) return chapters;
    for (const row of list[1].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
      const link = row[1].match(/<a\b[^>]*href=(["'])([\s\S]*?)\1[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      let id;
      try { id = normalizedChapterURL(absoluteURL(decodeEntities(link[2]).trim())); } catch (_) { continue; }
      if (!id.toLowerCase().startsWith(prefix) || seen.has(id)) continue;
      const title = stripHTML(link[3]);
      if (!title) continue;
      const date = row[1].match(/<span\b[^>]*class=["'][^"']*\btime\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
      seen.add(id);
      chapters.push({
        id,
        href: id,
        url: id,
        title,
        number: chapterNumber(title, id),
        releaseDate: date ? parseDate(date[1]) : null,
        language: SITE.language,
      });
    }
    return chapters;
  }

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    const html = await checkedTitlePage(seriesSlugOf(href));
    return parseDetailsHTML(html, href);
  }

  async function extractChapters(id) {
    const href = normalizedSeriesURL(id);
    const html = await checkedTitlePage(seriesSlugOf(href));
    const chapters = parseChaptersHTML(html, href);
    if (!chapters.length) throw new Error(`${SITE.name} returned no chapters for this series.`);
    return chapters;
  }

  // --- images ------------------------------------------------------------------------

  function encodeImagePath(url) {
    // Folder names can contain spaces, brackets and bare percent signs.
    return encodeStrict(url);
  }

  const IMAGE_FILE = /\.(?:jpe?g|png|webp|gif|avif)(?:[?#]|$)/i;

  // The site cuts a page path at every comma of the series folder name. For a
  // series called "A, B, C" every page is emitted as separate <img> tags:
  // "<cdn>/images/manga/A", "<cdn>/ B", "<cdn>/ C/chapter-1/0.jpg" (the folder
  // name continues at the host root). The pieces of one page are re-joined
  // with commas; any other malformed path fails the chapter instead of
  // returning a partial one.
  function parseImagesHTML(html) {
    const pages = [];
    const seen = new Set();
    const start = String(html).search(/<div\b[^>]*class=["'][^"']*\bchapter-content\b/i);
    const region = start >= 0 ? String(html).slice(start) : "";
    const end = region.search(/<div\b[^>]*class=["'][^"']*\bchapter-nav-bottom\b/i);
    const body = end >= 0 ? region.slice(0, end) : region;
    const malformed = () => new Error(`${SITE.name} chapter contained a malformed page address.`);
    let pieces = [];
    for (const block of body.matchAll(/<div\b[^>]*class=["'][^"']*\bitem-photo\b[^"']*["'][^>]*>\s*(<img\b[^>]*>)/gi)) {
      let url = imageFromTag(block[1]);
      if (!url.startsWith("https://")) continue;
      const parsed = url.match(/^(https:\/\/[^/]+)\/(.*)$/);
      if (!parsed) throw malformed();
      const rootPiece = !/^images\//i.test(parsed[2]);
      if (!IMAGE_FILE.test(url)) {
        // First piece lives under /images/manga/, later ones at the host root.
        if (pieces.length === 0 ? !/^images\/manga\/[^/]+$/i.test(parsed[2]) : !rootPiece || parsed[2].includes("/")) throw malformed();
        pieces.push(pieces.length === 0 ? url : parsed[2]);
        continue;
      }
      if (pieces.length) {
        if (!rootPiece) throw malformed();
        url = `${pieces.join(",")},${parsed[2]}`;
        pieces = [];
      } else if (rootPiece) {
        throw malformed();
      }
      url = encodeImagePath(url);
      if (seen.has(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { ...IMAGE_HEADERS } });
    }
    if (pieces.length) throw malformed();
    return pages;
  }

  async function extractImages(id) {
    const href = normalizedChapterURL(id);
    const slug = href.slice(`${BASE_URL}/manhwa/`.length).split("/")[0];
    // The chapter page carries no genres: the series page decides.
    await checkedTitlePage(slug, false);
    const html = await fetchDirect(href, { maxBytesHint: 4 * 1024 * 1024 });
    const pages = parseImagesHTML(html);
    if (!pages.length) throw new Error(`${SITE.name} chapter returned no readable pages.`);
    return pages;
  }

  // --- discovery ---------------------------------------------------------------------

  async function discoveryHome() {
    const sections = [];
    for (const feed of SITE.homeFeeds) {
      const result = await searchResults(`__feed:${feed}`, 1, { limit: SITE.homeItemLimit });
      sections.push({ id: feed, title: SITE.feeds[feed].title, items: result.items });
    }
    return { sections };
  }

  async function discoveryFeed(feedID, page = 1) {
    const requested = String(feedID || "").toLowerCase();
    const feed = SITE.feeds[requested] ? requested : Object.keys(SITE.feeds)[0];
    return searchResults(`__feed:${feed}`, page);
  }

  const handlers = { searchResults, extractDetails, extractChapters, extractImages, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
