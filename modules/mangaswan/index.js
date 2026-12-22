"use strict";

(() => {
  // MangaSwan (www.mangaswan.com, English catalogue under /en/): a WordPress
  // "mangaverse" theme, plain server-rendered HTML plus the theme's own
  // admin-ajax "load more" endpoint. fetchv2 only; the site answers requests that carry no browser identity header.
  //
  //   home / featured   GET  /en/                       (featured slider + first 20 series cards)
  //   all series        POST /wp-admin/admin-ajax.php   action=mangaverse_load_more type=series_grid page=N (20 per page)
  //   search            GET  /en/?s=<query>             (every matching series card in one page)
  //   title             GET  /en/manga/<slug>.html      (description, cover, first 10 chapters, nonce, category id)
  //   more chapters     POST /wp-admin/admin-ajax.php   type=series category_id=<id> order=desc page=N (10 per page)
  //   chapter           GET  /en/<series>/<series>-chapter-<n>.html   (page images in figure.wp-block-image img[data-src])
  //
  // CONTENT GATE. The catalogue is mostly mainstream manhwa/manga but the site
  // publishes no genre or rating at all, so nothing can be read off a card or a
  // title page. A title is shown only if (1) it is in the reviewed clean
  // snapshot below, or (2) a live read of its title page passes the explicit
  // word screen on its slug, title and description (at most SITE.maxLiveChecks
  // unknown titles per call; the rest stay hidden). Titles in the hidden
  // snapshot are never shown, opened or read. Details, chapters and images
  // always re-read the title page and re-run the screen (fail-closed).
  const SITE = {
    name: "MangaSwan",
    baseURL: "https://www.mangaswan.com",
    langPath: "/en",
    // Series page path segment: /en/manga/<slug>.html
    seriesSegment: "manga",
    chapterWord: "Chapter",
    language: "en",
    imageHosts: ["cdn.mangaswan.com"],
    coverHosts: ["www.mangaswan.com"],
    minRequestSpacing: 1000,
    maxLiveChecks: 5,
    // The title page carries 10 chapters and the theme's AJAX paging adds 10 per request, so a
    // list costs about (chapters / 10) requests at 1 request/second (110 chapters = about 11 s).
    // Longer series cannot be listed in a reasonable time, so they are neither offered nor opened.
    maxChapters: 110,
    deadlineMilliseconds: 27500,
    maxSearchResults: 120,
    feeds: {
      featured: { title: "Featured" },
      all: { title: "All Series" },
    },
  };

  const BASE_URL = SITE.baseURL.replace(/\/+$/, "");
  const HOST = new URL(BASE_URL).hostname.toLowerCase();
  const HOST_PATTERN = HOST.replace(/^www\./, "(?:www\\.)?").replace(/\./g, "\\.").replace("(?:www\\\\.)?", "(?:www\\.)?");
  const LANG_URL = `${BASE_URL}${SITE.langPath}`;
  const AJAX_URL = `${BASE_URL}/wp-admin/admin-ajax.php`;
  const HTML_HEADERS = { Accept: "text/html,application/xhtml+xml", Referer: `${BASE_URL}/` };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 522, 524]);
  const MAX_ATTEMPTS = 3;
  const GET_CACHE_TTL = 45_000;
  const getCache = new Map();
  let lastRequestAt = 0;
  let nonceCache = null;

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
      || /cf-browser-verification|id=["']challenge-form["']|\/cdn-cgi\/challenge-platform\/h\/[a-z]\/orchestrate|cf-turnstile|g-recaptcha/i.test(head);
  }

  async function fetchDirect(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${SITE.name} requires the fetchv2 bridge.`);
    const method = options.method || "GET";
    const cacheKey = `${method} ${url} ${options.body || ""}`;
    if (method === "GET" && !options.noCache) {
      const cached = getCache.get(cacheKey);
      if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.body;
    }
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1000 * (attempt - 1));
      const spacingWait = lastRequestAt + SITE.minRequestSpacing - Date.now();
      if (spacingWait > 0) await sleep(spacingWait);
      lastRequestAt = Date.now();
      let response = null;
      try {
        response = await globalThis.fetchv2(
          url,
          { ...HTML_HEADERS, ...(options.headers || {}) },
          method,
          options.body || null,
          { followRedirects: true, maxBytesHint: options.maxBytesHint || null, responseClass: options.responseClass || "html" },
        );
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        continue;
      }
      const status = Number(response && response.status);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        const body = await responseText(response).catch(() => "");
        if (looksLikeChallenge(body)) {
          throw new Error(`${SITE.name} is showing a bot-check page (HTTP ${status}); it cannot be read without a browser.`);
        }
        lastError = new Error(`${SITE.name} request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) {
        throw new Error(`${SITE.name} response was dropped: ${response.dropReason || "size policy"}.`);
      }
      const body = await responseText(response);
      if (looksLikeChallenge(body)) {
        throw new Error(`${SITE.name} is showing a bot-check page; it cannot be read without a browser.`);
      }
      if (body && body.trim()) {
        if (method === "GET" && !options.noCache) {
          if (getCache.size >= 24) getCache.delete(getCache.keys().next().value);
          getCache.set(cacheKey, { at: Date.now(), body });
        }
        return body;
      }
      lastError = new Error(`${SITE.name} returned an empty response.`);
    }
    throw lastError || new Error(`${SITE.name} request failed.`);
  }

  // Strict RFC 3986 output: the app re-encodes with Swift URL(string:), which
  // rejects literal spaces, [ ], non-ASCII and bare "%". Valid %XX escapes are kept.
  function strictURL(input) {
    const hashAt = input.indexOf("#");
    const noFragment = hashAt >= 0 ? input.slice(0, hashAt) : input;
    return noFragment.replace(/%(?![0-9A-Fa-f]{2})/g, "%25").replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/g, (ch) => encodeURIComponent(ch).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`));
  }

  function absoluteURL(value) {
    const input = decodeEntities(String(value || "")).trim();
    if (!input) return "";
    if (input.startsWith("https://")) return strictURL(input);
    if (input.startsWith("//")) return strictURL(`https:${input}`);
    if (input.startsWith("/")) return strictURL(`${BASE_URL}${input}`);
    return "";
  }

  // --- identifiers -------------------------------------------------------------

  const SLUG = "[A-Za-z0-9][A-Za-z0-9._~%-]*";
  const SERIES_RE = new RegExp(`^(?:https://${HOST_PATTERN})?${SITE.langPath}/${SITE.seriesSegment}/(${SLUG})\\.html/?(?:[?#]|$)`, "i");
  const CHAPTER_RE = new RegExp(`^(?:https://${HOST_PATTERN})?${SITE.langPath}/(${SLUG})/(${SLUG})\\.html/?(?:[?#]|$)`, "i");

  function seriesSlug(value) {
    const match = String(value || "").trim().match(SERIES_RE);
    return match ? match[1] : null;
  }

  function normalizedSeriesURL(value) {
    const slug = seriesSlug(value);
    if (!slug) throw new Error(`Invalid ${SITE.name} series identifier.`);
    return `${LANG_URL}/${SITE.seriesSegment}/${slug}.html`;
  }

  function chapterParts(value) {
    const match = String(value || "").trim().match(CHAPTER_RE);
    if (!match || match[1].toLowerCase() === SITE.seriesSegment) return null;
    return { category: match[1], file: match[2] };
  }

  function normalizedChapterURL(value) {
    const parts = chapterParts(value);
    if (!parts) throw new Error(`Invalid ${SITE.name} chapter identifier.`);
    return `${LANG_URL}/${parts.category}/${parts.file}.html`;
  }

  // --- content gate ---------------------------------------------------------------

  // Deliberately broad: refusing an innocent title is acceptable, showing an adult one is not.
  // The site marks some of its titles in the description ("Mature content.", "Ecchi content.",
  // "R-18", "BL manhwa"); those phrases and explicit sexual vocabulary are refused. Text is lower-cased,
  // apostrophes removed, hyphens/underscores turned into spaces before matching.
  const ADULT_WORDS = /(?:^|[^a-z0-9])(?:ecchi|hentai|smut\w*|porn\w*|erotic\w*|eroge|nsfw|lolicon|loli\w*|shota\w*|futanari|oppai|incest\w*|rap(?:e|ed|es|ing|ist|ists)|sex\w*|slut\w*|whore\w*|nude\w*|nudity|naked|orgasm\w*|aphrodisiac\w*|fetish\w*|bdsm|bondage|molest\w*|breasts?|boobs?|panties|pantsu|harem|milf|lewd|kinky|perver\w*|pervy|horny|virgin\w*|nympho\w*|prostitut\w*|brothel\w*|courtesan\w*|escort\w*|cuckold\w*|ntr|netorare|tentacle\w*|lingerie|cleavage|undress\w*|seduc\w*|lust\w*|sensual\w*|steamy|arous\w*|grop\w*|fondl\w*|affair|adulter\w*|mistress\w*|concubine\w*|pregnan\w*|impregnat\w*|intimate|intimacy|bed ?room\w*|passionate night|first night|wedding night|forbidden night|one night|silk sheets|submissive|succubus|incubus|yaoi|yuri|boys? ?love|girls? ?love|gender ?bender|bl (?:manhwa|manga|manhua|novel|webtoon|romance)|gl (?:manhwa|manga)|r ?1[89]|1[89] ?\+|mature (?:content|ecchi|themes?|audiences?)|adult (?:content|themes?|only)|for adults|homosexual\w*|stallion novels?|compensated dating|child abuse|graphic violence|gore|suicid\w*|bl)(?=[^a-z0-9]|$)/i;

  function assertAllowedText(text) {
    const value = decodeEntities(String(text || "")).toLowerCase().replace(/['’‘`]/g, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ");
    const hit = value.match(ADULT_WORDS);
    if (hit) {
      throw new Error(`${SITE.name} title text contains "${hit[0].replace(/[^a-z0-9 ]/gi, "").trim()}" and is not available in this module (adult content is excluded).`);
    }
  }

  function seriesFacts(html) {
    const text = String(html);
    const start = text.search(/<header class="series-header/i);
    if (start < 0) throw new Error(`${SITE.name} details page was not recognised.`);
    const head = text.slice(start);
    const title = stripHTML((head.match(/<h1\b[^>]*class=["'][^"']*\bseries-title\b[^>]*>([\s\S]*?)<\/h1>/i) || [, ""])[1]);
    const descBlock = head.match(/<div\b[^>]*class=["'][^"']*\bseries-description\b[^>]*>([\s\S]*?)<\/div>\s*<div\b[^>]*class=["'][^"']*\bseries-meta\b/i)
      || head.match(/<div\b[^>]*class=["'][^"']*\bseries-description\b[^>]*>([\s\S]*?)<\/div>/i);
    const description = stripHTML((descBlock || [, ""])[1]);
    if (!title) throw new Error(`${SITE.name} details did not contain a title.`);
    const count = Number((head.match(/series-chapter-count[^>]*>[\s\S]*?<\/i>\s*([0-9]+)/i) || [, ""])[1]) || 0;
    return { title, description, head, count };
  }

  function checkTitlePage(html, slug) {
    if (slug && SNAPSHOT_HIDDEN.has(slug.toLowerCase())) {
      throw new Error(`${SITE.name} title is not available in this module (adult content is excluded).`);
    }
    if (slug) assertAllowedText(slug);
    const facts = seriesFacts(html);
    assertAllowedText(facts.title);
    if (!facts.description) {
      throw new Error(`${SITE.name} title has no description, so it cannot be checked and is not available (adult content is excluded).`);
    }
    assertAllowedText(facts.description);
    if (facts.count > SITE.maxChapters) {
      throw new Error(`${SITE.name} series has ${facts.count} chapters: too long to list completely within the time limit, so it is not available in this module.`);
    }
    return facts;
  }

  function assertAllowedTitlePage(html, slug) {
    try {
      return checkTitlePage(html, slug);
    } catch (error) {
      // A refusal found live overrides the shipped snapshot for this session.
      if (slug && /adult content is excluded|too long to list/i.test(String(error && error.message))) rememberVerdict(slug, false);
      throw error;
    }
  }

  const VERDICT_TTL = 30 * 60 * 1000;
  const verdicts = new Map();

  async function titlePage(slug) {
    return fetchDirect(`${LANG_URL}/${SITE.seriesSegment}/${slug}.html`, { maxBytesHint: 3 * 1024 * 1024 });
  }

  function rememberVerdict(slug, allowed) {
    const key = slug.toLowerCase();
    if (verdicts.size >= 600) verdicts.delete(verdicts.keys().next().value);
    verdicts.set(key, { at: Date.now(), allowed });
  }

  function cachedVerdict(slug) {
    const known = verdicts.get(slug.toLowerCase());
    return known && Date.now() - known.at < VERDICT_TTL ? known : null;
  }

  // true = verified clean, false = adult/unverifiable. Never throws for a title-level problem.
  async function titleIsAllowed(slug) {
    const known = cachedVerdict(slug);
    if (known) return known.allowed;
    let allowed = false;
    try {
      assertAllowedTitlePage(await titlePage(slug), slug);
      allowed = true;
    } catch (error) {
      if (/bot-check/i.test(String(error && error.message))) throw error;
      if (/adult content is excluded|too long to list|not recognised|did not contain/i.test(String(error && error.message))) {
        allowed = false;
      } else {
        // Transient failure: refuse this time but do not cache the refusal.
        return false;
      }
    }
    rememberVerdict(slug, allowed);
    return allowed;
  }

  // Listing cards carry no genres. See SNAPSHOT at the end of this file:
  // hidden titles never show; clean titles show at once; any other title is
  // checked against its title page (at most SITE.maxLiveChecks per call,
  // `budget` is shared by everything one call does) or stays hidden. Titles
  // too long to list completely within the timeout are not offered either.
  async function filterAllowed(items, budget) {
    const kept = [];
    for (const item of items) {
      const slug = seriesSlug(item.id);
      if (!slug) continue;
      try { assertAllowedText(`${item.title} ${slug}`); } catch (_) { continue; }
      if (item.chapterCount && item.chapterCount > SITE.maxChapters) continue;
      const key = slug.toLowerCase();
      if (SNAPSHOT_HIDDEN.has(key)) continue;
      const known = cachedVerdict(slug);
      if (known) {
        if (known.allowed) kept.push(item);
        continue;
      }
      if (SNAPSHOT_CLEAN.has(key)) { kept.push(item); continue; }
      if (budget.checks >= SITE.maxLiveChecks) continue;
      budget.checks += 1;
      if (await titleIsAllowed(slug)) kept.push(item);
    }
    return kept.map(({ chapterCount, ...rest }) => rest);
  }

  // --- listings and search ---------------------------------------------------------

  function makeItem(href, title, image, chapterCount) {
    let id;
    try { id = normalizedSeriesURL(absoluteURL(href)); } catch (_) { return null; }
    const name = stripHTML(title);
    if (!name) return null;
    return { id, href: id, title: name, image: image || "", chapterCount: Number(chapterCount) || 0 };
  }

  function coverURL(value) {
    const url = absoluteURL(value);
    try {
      return SITE.coverHosts.includes(new URL(url).hostname.toLowerCase()) ? url : "";
    } catch (_) {
      return "";
    }
  }

  // <div class="series-card"><a href=".../manga/x.html" class="series-card-link"> ... url('cover') ... </i> 12 ... series-card-title">Name</h3>
  function parseCards(html) {
    const items = [];
    const seen = new Set();
    const pattern = /<a\b[^>]*href=(["'])([^"']+)\1[^>]*class=["'][^"']*\bseries-card-link\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = pattern.exec(String(html))) !== null) {
      const body = match[3];
      const title = (body.match(/series-card-title["'][^>]*>([\s\S]*?)<\/h3>/i) || [, ""])[1];
      const image = (body.match(/url\(\s*['"]?([^'")]+)['"]?\s*\)/i) || [, ""])[1];
      const count = (body.match(/series-card-chapters[^>]*>[\s\S]*?<\/i>\s*([0-9]+)/i) || [, ""])[1];
      const item = makeItem(match[2], title, coverURL(image), count);
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
    return items;
  }

  function parseFeatured(html) {
    const items = [];
    const seen = new Set();
    const slides = String(html).split(/<div class="featured-slide">/i).slice(1);
    for (const slide of slides) {
      const href = (slide.match(/<a\b[^>]*href=(["'])([^"']+)\1[^>]*class=["'][^"']*featured-slide-link/i) || [, "", ""])[2];
      const title = (slide.match(/featured-slide-title["'][^>]*>([\s\S]*?)<\/h3>/i) || [, ""])[1];
      const image = (slide.match(/url\(\s*['"]?([^'")]+)['"]?\s*\)/i) || [, ""])[1];
      const count = (slide.match(/featured-slide-chapters[^>]*>[\s\S]*?<\/i>\s*([0-9]+)/i) || [, ""])[1];
      const item = makeItem(href, title, coverURL(image), count);
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
    return items;
  }

  function nonceFrom(html) {
    const match = String(html).match(/"nonce"\s*:\s*"([A-Za-z0-9]+)"/);
    return match ? match[1] : "";
  }

  async function homeHTML() {
    const html = await fetchDirect(`${LANG_URL}/`, { maxBytesHint: 2 * 1024 * 1024 });
    const nonce = nonceFrom(html);
    if (nonce) nonceCache = { nonce, at: Date.now() };
    return html;
  }

  async function currentNonce(html) {
    const direct = html ? nonceFrom(html) : "";
    if (direct) { nonceCache = { nonce: direct, at: Date.now() }; return direct; }
    if (nonceCache && Date.now() - nonceCache.at < 20 * 60 * 1000) return nonceCache.nonce;
    const fresh = nonceFrom(await homeHTML());
    if (!fresh) throw new Error(`${SITE.name} did not provide an AJAX token.`);
    return fresh;
  }

  function formBody(fields) {
    return Object.entries(fields).map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`).join("&");
  }

  // The theme's own "load more" endpoint. A stale nonce is refreshed once.
  async function ajaxLoadMore(fields, knownHTML) {
    let nonce = await currentNonce(knownHTML);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let raw;
      try {
        raw = await fetchDirect(AJAX_URL, {
          method: "POST",
          body: formBody({ action: "mangaverse_load_more", nonce, lang: SITE.language, ...fields }),
          headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8", "X-Requested-With": "XMLHttpRequest", Accept: "application/json, */*", Origin: BASE_URL },
          maxBytesHint: 2 * 1024 * 1024,
          responseClass: "json",
        });
      } catch (error) {
        if (attempt === 0 && /HTTP 40[03]/.test(String(error && error.message))) {
          nonceCache = null;
          nonce = nonceFrom(await homeHTML());
          if (nonce) continue;
        }
        throw error;
      }
      let data;
      try { data = JSON.parse(raw); } catch (_) { data = null; }
      if (data && data.success && data.data && typeof data.data.html === "string") {
        return { html: data.data.html, hasMore: Boolean(data.data.has_more) };
      }
      if (attempt === 0) {
        nonceCache = null;
        nonce = nonceFrom(await homeHTML());
        if (nonce) continue;
      }
      throw new Error(`${SITE.name} AJAX listing was not recognised.`);
    }
    throw new Error(`${SITE.name} AJAX listing failed.`);
  }

  function feedName(query) {
    const match = String(query || "").match(/^__feed:(\w+)$/);
    return match && SITE.feeds[match[1]] ? match[1] : null;
  }

  async function feedPage(feed, page, budget) {
    let raw;
    let hasMore = false;
    if (feed === "featured") {
      raw = parseFeatured(await homeHTML());
      if (!raw.length) throw new Error(`${SITE.name} featured list was not recognised.`);
    } else if (page <= 1) {
      const html = await homeHTML();
      raw = parseCards(html);
      if (!raw.length) throw new Error(`${SITE.name} listing page was not recognised (no series cards).`);
      hasMore = /id=["']load-more-series-grid["']/i.test(html);
    } else {
      const result = await ajaxLoadMore({ type: "series_grid", page });
      raw = parseCards(result.html);
      hasMore = result.hasMore;
      if (!raw.length && result.hasMore) throw new Error(`${SITE.name} listing page was not recognised (no series cards).`);
    }
    return { items: await filterAllowed(raw, budget), hasMore };
  }

  async function searchResults(query, page = 1, options = {}) {
    const currentPage = Math.max(1, Number(page) || 1);
    const budget = options.budget || { checks: 0 };
    const feed = feedName(query);
    if (feed) return feedPage(feed, currentPage, budget);
    const text = String(query || "").trim().slice(0, 200);
    if (!text) return { items: [], hasMore: false };
    // The site returns every matching series on one page.
    if (currentPage > 1) return { items: [], hasMore: false };
    const html = await fetchDirect(`${LANG_URL}/?s=${encodeURIComponent(text).replace(/%20/g, "+")}&lang=${SITE.language}`, { maxBytesHint: 3 * 1024 * 1024 });
    const cards = parseCards(html.split(/<section[^>]*search-chapter-results/i)[0]);
    if (!cards.length && !/Nothing Found|no-results|search-results/i.test(html) && !/class=["'][^"']*\bsearch-form\b/i.test(html)) {
      throw new Error(`${SITE.name} search page was not recognised.`);
    }
    const items = (await filterAllowed(cards, budget)).slice(0, SITE.maxSearchResults);
    return { items, hasMore: false };
  }

  // --- details -----------------------------------------------------------------------

  function parseDetailsHTML(html, id) {
    const slug = seriesSlug(id);
    const facts = assertAllowedTitlePage(html, slug);
    const cover = facts.head.match(/<div\b[^>]*series-header-thumbnail[^>]*>\s*<img\b[^>]*>/i);
    const image = cover ? coverURL(attribute(cover[0].slice(cover[0].search(/<img/i)), "src")) : "";
    const count = (facts.head.match(/series-chapter-count[^>]*>[\s\S]*?<\/i>\s*([0-9]+)/i) || [, ""])[1];
    return {
      id, href: id, url: id, title: facts.title, description: facts.description, image,
      authors: [], author: "", genres: [], status: "Unknown",
      ...(count ? { chapterCount: Number(count) } : {}),
    };
  }

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    return parseDetailsHTML(await titlePage(seriesSlug(href)), href);
  }

  // --- chapters ----------------------------------------------------------------------

  function chapterNumber(file) {
    const match = String(file).match(/-chapter-([0-9]+(?:-[0-9]+)?)(?:-|$)/i);
    if (!match) return null;
    const value = Number(match[1].replace("-", "."));
    return Number.isFinite(value) ? value : null;
  }

  // Rows are <article class="chapter-item"> with a chapter-link. The caller
  // passes the category directory found on the title page; only links inside
  // that directory are accepted, so unrelated links can never leak in.
  function parseChapterRows(html, category) {
    const chapters = [];
    const prefix = `${LANG_URL}/${category}/`.toLowerCase();
    for (const row of String(html).split(/<article\b/i).slice(1)) {
      const link = row.match(/<a\b[^>]*href=(["'])([^"']+)\1[^>]*class=["'][^"']*\bchapter-link\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      let id;
      try { id = normalizedChapterURL(absoluteURL(link[2])); } catch (_) { continue; }
      if (!id.toLowerCase().startsWith(prefix)) continue;
      const raw = stripHTML((link[3].match(/chapter-title[^>]*>([\s\S]*?)<\/h3>/i) || [, link[3]])[1]);
      const file = id.slice(prefix.length).replace(/\.html$/i, "");
      const number = chapterNumber(file);
      const tail = raw.match(/(?:^|,\s*)((?:chapter|ch\.?|kapitel)\s*[0-9][^,]*)$/i);
      chapters.push({
        id, href: id, url: id,
        title: (tail ? tail[1] : raw) || (number !== null ? `${SITE.chapterWord} ${number}` : file),
        number,
        releaseDate: null,
        language: SITE.language,
      });
    }
    return chapters;
  }

  function categoryOf(html) {
    // The first chapter row of the title page names the directory its chapters live in.
    const first = String(html).match(/<a\b[^>]*href=(["'])([^"']+)\1[^>]*class=["'][^"']*\bchapter-link\b/i);
    const parts = first ? chapterParts(absoluteURL(first[2])) : null;
    return parts ? parts.category : null;
  }

  async function extractChapters(id) {
    const startedAt = Date.now();
    const href = normalizedSeriesURL(id);
    const page = await titlePage(seriesSlug(href));
    const facts = assertAllowedTitlePage(page, seriesSlug(href));
    const category = categoryOf(page);
    if (!category) throw new Error(`${SITE.name} returned no chapters for this series.`);
    const advertised = Number((facts.head.match(/series-chapter-count[^>]*>[\s\S]*?<\/i>\s*([0-9]+)/i) || [, ""])[1]) || 0;
    if (advertised > SITE.maxChapters) {
      throw new Error(`${SITE.name} series has ${advertised} chapters: too long to list completely within the time limit.`);
    }
    const listStart = page.search(/<div\b[^>]*class=["'][^"']*\bchapters-list\b/i);
    if (listStart < 0 || !/<\/html>\s*$/i.test(page)) throw new Error(`${SITE.name} chapter list was incomplete or not recognised.`);
    const categoryID = (page.slice(listStart).match(/data-category=["'](\d+)["']/i) || [, ""])[1];
    const chapters = parseChapterRows(page.slice(listStart), category);
    const seen = new Set(chapters.map((chapter) => chapter.id.toLowerCase()));
    const hasMore = /id=["']load-more-series["']/i.test(page);
    if (hasMore) {
      if (!categoryID) throw new Error(`${SITE.name} chapter list was incomplete or not recognised.`);
      for (let more = 2; ; more += 1) {
        if (Date.now() - startedAt > SITE.deadlineMilliseconds || more > 60) {
          throw new Error(`${SITE.name} chapter list could not be completed within the time limit.`);
        }
        const result = await ajaxLoadMore({ type: "series", category_id: categoryID, order: "desc", page: more }, page);
        const rows = parseChapterRows(result.html, category);
        if (!rows.length && result.hasMore) throw new Error(`${SITE.name} chapter list page was not recognised.`);
        for (const row of rows) {
          if (!seen.has(row.id.toLowerCase())) { seen.add(row.id.toLowerCase()); chapters.push(row); }
        }
        if (!result.hasMore) break;
      }
    }
    if (!chapters.length) throw new Error(`${SITE.name} returned no chapters for this series.`);
    if (advertised && chapters.length < Math.floor(advertised * 0.9)) {
      throw new Error(`${SITE.name} chapter list was incomplete (${chapters.length} of ${advertised}).`);
    }
    return chapters;
  }

  // --- images --------------------------------------------------------------------------

  function imageHostAllowed(url) {
    try {
      return SITE.imageHosts.includes(new URL(url).hostname.toLowerCase());
    } catch (_) {
      return false;
    }
  }

  function parseImagesHTML(html) {
    const text = String(html);
    const start = text.search(/<div\b[^>]*class=["'][^"']*\bentry-content\b/i);
    const region = start >= 0 ? text.slice(start) : "";
    const pages = [];
    const seen = new Set();
    let rejected = 0;
    for (const figure of region.matchAll(/<figure\b[^>]*class=["'][^"']*\bwp-block-image\b[^>]*>([\s\S]*?)<\/figure>/gi)) {
      const tag = (figure[1].match(/<img\b[^>]*\bdata-src\s*=[^>]*>/i) || figure[1].match(/<img\b[^>]*>/i) || [""])[0];
      const raw = attribute(tag, "data-src") || attribute(tag, "src");
      const url = absoluteURL(raw);
      if (!url) continue;
      if (!imageHostAllowed(url)) { rejected += 1; continue; }
      if (seen.has(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { Accept: "image/avif,image/webp,image/*,*/*", Referer: `${BASE_URL}/` } });
    }
    return { pages, rejected };
  }

  async function extractImages(id) {
    const href = normalizedChapterURL(id);
    const parts = chapterParts(href);
    const html = await fetchDirect(href, { maxBytesHint: 4 * 1024 * 1024 });
    // Ownership: the chapter page names the series it belongs to. That series
    // is read and screened live, and its own chapter directory must be the one
    // this chapter sits in, so a chapter reference can never be read under a
    // different (or unscreened) title.
    const ownerLink = html.match(/<a\b[^>]*href=(["'])([^"']+)\1[^>]*class=["'][^"']*\bmanga-series\b/i);
    const owner = ownerLink ? seriesSlug(absoluteURL(ownerLink[2])) : null;
    if (!owner) throw new Error(`${SITE.name} chapter does not name its series, so it cannot be checked and is not available.`);
    const ownerPage = await titlePage(owner);
    assertAllowedTitlePage(ownerPage, owner);
    if (SNAPSHOT_HIDDEN.has(owner.toLowerCase())) throw new Error(`${SITE.name} title is not available in this module (adult content is excluded).`);
    const ownerCategory = categoryOf(ownerPage);
    if (!ownerCategory || ownerCategory.toLowerCase() !== parts.category.toLowerCase()) {
      throw new Error(`${SITE.name} chapter does not belong to the title that was checked.`);
    }
    if (/\b(?:premium|locked|early access|coins? to unlock|login to read)\b/i.test(stripHTML((html.match(/<div\b[^>]*class=["'][^"']*\bentry-content\b[\s\S]{0,1500}/i) || [""])[0]).slice(0, 400))) {
      throw new Error(`${SITE.name} chapter appears to be locked.`);
    }
    const { pages, rejected } = parseImagesHTML(html);
    if (!pages.length) throw new Error(`${SITE.name} chapter returned no readable pages${rejected ? " (images are hosted outside the allowed hosts)" : ""}.`);
    if (rejected) throw new Error(`${SITE.name} chapter has ${rejected} page(s) on an unsupported host; refusing a partial chapter.`);
    return pages;
  }

  // --- discovery -----------------------------------------------------------------------

  async function discoveryHome() {
    const budget = { checks: 0 };
    const html = await homeHTML();
    const featuredRaw = parseFeatured(html);
    const gridRaw = parseCards(html);
    if (!gridRaw.length) throw new Error(`${SITE.name} listing page was not recognised (no series cards).`);
    const sections = [];
    sections.push({ id: "featured", title: SITE.feeds.featured.title, items: await filterAllowed(featuredRaw, budget) });
    sections.push({ id: "all", title: SITE.feeds.all.title, items: await filterAllowed(gridRaw, budget) });
    return { sections };
  }

  async function discoveryFeed(feedID, page = 1) {
    const requested = String(feedID || "").toLowerCase();
    const feed = SITE.feeds[requested] ? requested : "all";
    return feedPage(feed, Math.max(1, Number(page) || 1), { checks: 0 });
  }

  // SNAPSHOT-BEGIN
  // Reviewed 2026-12-22: all 1153 English titles of the catalogue were read (description screened with ADULT_WORDS, flagged ones reviewed by hand,
  // plus a few known ecchi/graphic titles added by name). Clean titles are listed at once; hidden titles never show; anything else is checked live.
  const SNAPSHOT = {"reviewed": "2026-12-22", "clean": "365-days-to-the-wedding 66666-years-advent-of-the-dark-mage 99-reinforced-wooden-stick a-bad-case-of-junioritis a-cadet-becomes-a-prophet a-capable-maid a-condition-called-love a-couple-of-cuckoos a-deadbeats-meal a-delinquents-first-love a-fortune-telling-princess a-life-for-a-lie a-man-and-his-cat a-mercenarys-rebirth-among-nobles a-million-sub-gym-influencer-becomes-a-webtoon-loser a-rankers-guide-to-the-good-life a-revenge-guide-for-the-terminally-ill-maid a-savage-proposal a-sharp-eyed-classmate a-sign-of-affection a-single-round-at-romance-is-enough a-stepmothers-marchen a-taste-of-happiness-for-the-tragic-extra a-twisted-reunion a-villains-will-to-survive a-way-to-protect-the-lovable-you a-week-before-i-die a-wicked-husband abandoned-engagement-tragic-heroine abandoned-the-op-hero-and-elf-smith absolute-regression absolute-reign absolute-submission absolute-sword-sense academys-genius-swordmaster academys-undercover-professor accidental-assassin aching acting-gangster actually-i-was-the-real-one adopted-by-a-murderous-duke-family after-becoming-financially-free-they-offered-their-loyalty after-receiving-the-sacred-item-cup after-school-at-a-family-restaurant after-school-hanako-kun after-school-lessons-for-unripe-apples after-the-moonlight-falls aideen akanabe-sensei akane-banashi akira-failing-in-love all-hail-lady-blanche alya-sometimes-hides-her-feelings-in-russian an-entangled-summon-and-im-a-god-now ane-no-tomodachi another-typical-fantasy-romance anyway-im-falling-in-love-with-you apocalypse-bringer-mynoghra apocalypse-veteran archmage-curriculum archmage-transcending-through-regression are-you-a-landmine-chihara-san arifureta arpeggio-of-blue-steel artifact-devouring-player as-the-heart-leads ashtarte astral-pet-store author-of-my-own-destiny avatar-the-last-airbender baby-squirrel-is-good-at-everything baby-tyrant back-to-chanbi backstabbed-in-a-backwater-dungeon bad-bastard-that-cant-be-cheated bad-born-blood banished-for-my-useless-earth-magic barbarian-quest barbarians-adventure-in-a-fantasy-world bastard-ankoku-no-hakaishin bastard-hwang-youngchan battle-studies beauty-and-the-beasts became-a-medieval-fantasy-wizard beck-mongolian-chop-squad becoming-the-cheon-clans-mad-dog becoming-the-swordmaster-rank-young-lord-of-the-sichuan-tang-family becoming-the-villains-family being-raised-by-villains beloved-by-the-male-leads-nephew beloved-golden-light-gratia betrayal-of-dignity beware-of-the-villainess billionaires-masked-bride bizarre-love-triangle black-chains black-clover black-sun bleach-color blood-system bloodhounds-regression-instinct blue-box blue-exorcist blue-lock blue-lock-episode-nagi boku-no-suki-na-hito-ga-suki-na-hito boundless-necromancer bouryoku-banzai boyish-girlfriend break-new-world breaker breakers briefing broken-engagement-commoner bug-ego bunker-days cage-of-eden call-of-the-night camellia-mastering-the-three-kingdoms-as-alice can-we-become-a-family cant-get-enough-of-you cassmire-the-loyal-sword castle castle-2-pinnacle cat-in-the-chrysalis celebrity-familys-ex-backstage-son centuria champions-path-to-murim changing-the-genre-from-angst-to-heartwarming chie-aru-koibito chihiro-san childhood-friend-complex childhood-friend-of-the-zenith children-of-the-rune choking-on-love choujin-x chronicles-of-the-demon-faction chronicles-of-the-lazy-sovereign chronicles-of-the-martial-gods-return chrono-labyrinth code-breaker contract-husband-resembles-male-lead countach couple-breaker crimson-reset ctrlaltresign daemons-of-the-shadow-realm dame-ningen-no-aishikata damn-reincarnation dandadan dara-san-of-reiwa dare-i-hope dark-moon dating-sim-on death-is-the-only-ending-for-the-villainess demon-king demonic-beast-hunter-survival-guide descended-from-divinity devil-and-ice devil-returns-to-school-days devil-summoner-i-am-the-abyss-lord did-someone-force-you-to-become-the-heavenly-demon disastrous-necromancer dismissed-from-the-hero-s-party divorcing-my-tyrant-husband divorcing-the-emperor do-your-best-and-regret doberman doctor-elise doctors-rebirth dont-look-for-me dont-mind-me-daddy dont-want-to-learn-forbidden-spells dorohedoro dr-player dragon-devouring-mage dragonslayers-peerless-regression drawing-the-strongest-mangaka dreaming-freedom drug-eating-genius-mage duchess-in-ruins duchess-mecklens-graceful-rebellion dukedoms-legendary-prodigy dumped-by-my-girlfriend-i-turned-to-martial-arts dungeon-odyssey easygoing-territory-defense echoes-of-the-reverse-planet electrifying-confession elissas-whirlwind-marriage embarrassment-game emperor-of-solo-play ending-maker enigmatica enrolling-in-the-transcendent-academy eternally-regressing-knight everyone-else-is-a-returnee everyones-darling-has-a-secret ex-love-review fairy-tail fairy-tail-100-years-quest fall-in-love-you-false-angels falling-for-it farming-life-in-another-world fated-to-be-loved-by-villains father-i-dont-want-this-marriage father-i-wont-do-anything fight-monsters-with-monsters fire-force firefly-wedding flower-and-bunny fly-me-to-the-moon fog-land for-my-abandoned-love for-my-lost-love for-your-perfect-ending forget-my-husband-ill-go-make-money forty-something-old-guy-cheat-abilities four-knights-of-the-apocalypse frieren-beyond-journeys-end from-simp-to-billionaire frozen-warrior futari-bus futari-nar-doko-e-demo gachiakuta gal-cant-be-kind-to-otaku garden-of-may ge-good-ending genikasuri genius-archers-streaming genius-blacksmiths-game genius-hitter-hits-fastball genius-of-the-unique-lineage genius-prismatic-mage genshin-impact-comic-anthology getting-soaked-in-the-sweet-rain ghost-fixers gimme-that-pacifier girl-friend-lee-sang-dol go-deok-chun-ui-food-truck god-tier-extras-ultimate-guide god-tier-extras-ultimate-guide-remake goddess-of-abundance-genius-apostle gonron-egg good-morning-billionaire-wife grand-blue-dreaming green-light guild-receptionist-solo-any-boss haimiya-senpai-is-scary-and-cute haimiya-senpai-is-scary-but-cute hajime-no-ippo hand-jumper hardcore-leveling-warrior hardcore-leveling-warrior-earth-game hardcore-leveling-warrior-world-of-tanks hatsukoi-maze haunted-peak heart-pounding-cute-poem heavenly-demon-reborn heavenly-grand-archives-young-master heavenly-swords-grand-saga hell-mode helmut-the-forsaken-child hero-killer heros-granddaughter-and-demon-lords-daughter high-class high-school-debut hima-ten honey-lemon-soda horimiya how-to-get-my-husband-on-my-side hunter-x-hunter i-adopted-a-villainous-dad i-am-the-fated-villain i-became-a-humans-daughter i-became-a-legend-after-my-10-year-long-last-stand i-became-a-level-999-demon-queen i-became-a-munchkin-skill-thief i-became-a-patron-of-villains i-became-the-dukes-male-servant i-became-the-first-prince i-became-the-genius-bastard-of-a-noble-dark-clan i-became-the-mentor-of-the-weakest-demon-king i-became-the-rogue-first-prince i-became-the-stepmother-of-a-terminally-ill-child i-became-the-strongest-and-annihilated-everything i-became-the-successor-of-the-martial-god i-became-the-villain-the-hero-is-obsessed-with i-became-the-wife-of-the-male-lead i-became-the-wife-of-the-monstrous-crown-prince i-failed-to-oust-the-villain i-got-the-weakest-class-dragon-tamer i-grabbed-the-leash-of-the-blind-beast i-guess-i-became-the-mother-of-the-great-demon-kings-10-children-in-another-world i-have-a-crush-at-work i-have-become-the-heros-rival i-have-never-abandoned-the-tyrant i-killed-an-academy-player i-love-yoo i-made-a-deal-with-the-devil i-married-the-male-leads-dad i-need-someone-to-stop-my-older-brothers i-obtained-a-mythic-item i-only-need-the-dukes-child i-returned-as-an-fff-class-witch-doctor i-shall-master-this-family i-started-as-the-enemy-nations-hero i-swear-were-just-friends i-tamed-my-ex-husbands-mad-dog i-thought-its-a-common-possession i-thought-my-time-was-up i-took-the-villain-as-a-housekeeper i-want-to-be-fooled i-was-called-inept-at-home i-was-reincarnated-as-king-danjongs-nanny i-was-summoned-to-be-a-saint i-went-undercover-as-the-villains-nanny i-will-fall-with-the-emperor ice-lord ichi-the-witch ill-be-the-matriarch-in-this-life ill-retire-after-saving-the-world im-fine-thank-you-and-you im-gonna-annihilate-this-land im-gonna-live-with-you im-not-a-regressor im-not-a-soccer-genius im-only-a-stepmother-but-my-daughter-is-just-so-cute im-ready-for-divorce im-the-max-level-newbie imperial-marriage in-the-clear-moonlit-dusk infinite-leveling-murim infinite-mage initializing-the-sect-system insanely-talented-player into-the-light-once-again iron-wok-jan-r isekai-cheat-survival-meshi isekai-yurutto-survival iseops-romance island-of-stars-and-chains it-was-just-a-contractual-marriage its-a-misunderstanding-that-im-dating-the-villain its-just-business ive-fallen-for-the-empires-greatest-villainess jack-of-all-trades-party-of-none jibaku-shounen-hanako-kun jojo-no-kimyou-na-bouken-jojolion jojos-bizarre-adventure-part-1-phantom-blood jojos-bizarre-adventure-part-2-battle-tendency jojos-bizarre-adventure-part-3-stardust-crusaders jojos-bizarre-adventure-part-4-diamond-is-unbreakable jojos-bizarre-adventure-part-6-stone-ocean jojos-bizarre-adventure-part-7-steel-ball-run jojos-bizarre-adventure-shining-diamonds-demonic-heartbreak jujutsu-kaisen jujutsu-kaisen-modulo justice-deserved juujika-no-rokunin juvenile-detention-center juvenile-law kagurabachi kaguya-sama-love-is-war karinas-last-days kaya-chan-isnt-scary kengan-ashura kengan-omega kicked-out-of-an-s-rank-guild kidnapped-dragons kill-the-dragon kill-the-villainess killer-peter kimi-ni-todoke-soulmate kimi-wa-shuumatsu kingdom kirio-fan-club kobato kojiin-tamer komi-cant-communicate kubera kusunoki-san-failed-to-debut-in-high-school last-boss-shoujo-akari last-on-earth latna-saga-survival-of-a-sword-king lee-seobs-love legend-of-asura-the-venom-dragon legend-of-the-reincarnated-demon-god let-raise-the-villain-properly level-2-super-cheat-powers level-999-goblin level-up-haneun-musinnim level-up-with-the-gods leviathan-lee-gyuntak life-of-a-magic-academy-mage like-mother-like-daughter limit-breaking-genius-mage little-rabbit-and-the-big-bad-leopard living-with-romeo logging-10000-years-into-the-future loner-life-in-another-world lookism lord-baby-runs-a-romance-fantasy-with-cash love-thats-an-understatement love-through-a-prism lovely-complex-plus lucky-me-i-secretly-cultivated-for-1000-years mad magic-academys-genius-blinker magic-prodigy-7th-prince magical-girl-and-narco-wars mairimashita-iruma-kun majutsu-gakuin-shuseki margraves-bastard-son-was-the-emperor marriage-of-convenience-2 marriagetoxin martial-god-regressed-to-level-2 match-made-in-heaven-by-chance maybe-undefeatable me-and-roboco medaka-kuroiwa-impervious-charms medalist meet-in-the-middle memoir-of-the-god-of-war mercenary-enrollment mia-has-returned miss-not-so-sidekick miss-pendleton miyu-chan-will-always-be-your-friend mob-psycho-100 money-forest mookhyang-dark-lady moon-shadow-sword-emperor moralless-scandal mount-hua-sects-genius-phantom-swordsman mr-delivery-knight mr-devourer-please-act-like-a-final-boss murim-login murim-psychopath my-angelic-husband-is-actually-a-devil my-beloved-oppressor my-bias-gets-on-the-last-train my-clueless-love-diary my-comeback-as-the-youngest-member my-daddy-hid-his-power my-daughter-is-a-dragon my-daughter-is-the-final-boss my-disciples-are-all-big-villains my-dress-up-darling-xoxo my-dud-to-stud-boyfriend my-engagement-was-broken-off-but-im-living-happily my-exclusive-tower-guide my-exes-fell-for-me my-f-rank-high-school-life my-failing-divorce my-fake-crush my-hero-academia my-husband-was-stolen-twice my-in-laws-are-obsessed-with-me my-life-as-an-internet-novel my-love-story-with-yamada-kun-at-lv999 my-mad-fake-marriage-to-maddie my-meddler-in-love my-neighbor-ms-kurokawa my-older-sister-is-the-main-character my-possession-became-a-ghost-story my-quiet-blacksmith-life-in-another-world my-stepdaughter-is-a-bunny my-unexpected-marriage my-villainous-family-wont-let-me-be my-virtual-god-is-a-teenage-girl my-warmonger-husband my-web-game-wife-is-a-popular-idol-irl myst-might-mayhem nano-machine necromancer-academy-and-the-genius-summoner necromancers-evolutionary-traits neet-kunoichi nice-guy night-of-the-soulless-heathens ninja-royale no-benefits-for-the-reincarnated noble-in-name-vulgar-at-heart noble-lady-reformation-guide noblesse not-just-the-two-of-us not-sew-wicked-stepmom nues-exorcist oblivion-battery obsessed-with-shuelina ochinai-yogore-wo-boku-wa-nanto-yobeba-yokatta-noka of-all-things-i-became-a-crow office-worker-who-sees-fate ogami-tsumiki-to-ki-nichijou omniscient-reader omniscient-readers-point-of-view on-your-knees-your-highness once-an-assassin-now-a-royal-nanny one-piece one-punch-man onepunch-man-one only-hope operation-true-love ordeal oshi-no-ko osoraku-kanojo-wa-ore-no-aniki-wo-neratteru our-guilds-idol ouran-high-school-host-club overgeared overpowered-sword peerless-dad perfect-secret-love perfectly-fine-on-my-own persephonia philomel-the-fake pick-me-up-infinite-gacha pink-habanero plant-magic-cheat player player-who-cant-level-up player-who-returned-10000-years-later playing-revenge-against-god playing-the-perfect-fox-eyed-villain please-go-home-akutsu-san poison-eating-healer pokemon-adventures praesepe-outside-the-cage press-play-sami prices-crash-i-rise project-mars punk-gun puppet-archmage purely-delinquent queen-of-poison-the-legend-of-a-super-agent-doctor-and-princess rabbit-and-panther-symbiosis raising-the-second-male-leads-son raising-villains-the-right-way random-chat ranger-reject rankers-return-remake rather-than-the-son-ill-take-the-father reality-quest reaper-of-the-drifting-moon rebirth-of-the-divine-demon reborn-as-a-polar-bear reborn-as-a-scholar reborn-as-the-character-that-never-existed reborn-as-the-enemy-prince reborn-on-the-demonic-cult-battlefield record-of-ragnarok red-blue red-cat-ramen red-storm reformation-of-the-deadbeat-noble regressing-as-the-bastard-of-the-sword-clan regressing-with-the-kings-power regression-of-the-yong-clan-heir regressor-instruction-manual regressor-of-the-fallen-family reign-of-the-seven-spellblades reincarnated-as-a-mid-boss reincarnated-as-a-sword reincarnated-as-an-unruly-heir reincarnated-into-a-cursed-game reincarnated-murim-lord reincarnated-villain-noble-useless-skill-tame reincarnation-of-the-fist-king reincarnator reincarnators-stream rekkyou-sensen relationship-review release-that-witch relife-player return-from-the-abyss return-of-the-8th-class-magician return-of-the-apocalypse-class-death-knight return-of-the-back-alley-wizard return-of-the-bloodthirsty-police return-of-the-calamity-class-death-knight return-of-the-devourer return-of-the-disaster-class-hero return-of-the-mount-hua-sect return-of-the-shattered-constellation return-of-the-sss-class-ranker return-of-the-unrivaled-spear-knight return-to-player revelation-of-youth revenge-of-the-baskerville-bloodhound reverend-insanity rise-of-the-fallen-kingdoms-third-prince risou-no-kanojo rokudenashi-blues room-999 royal-shop-of-young-lady ruler-of-the-land rules-for-dating-trash s-class-butler saint-second-life sakamoto-days sandmancer-of-the-scorched-desert saotome-senshu-hide-your-feelings school-rumble scooped-up-by-an-s-rank-adventurer seasons-of-lovesome second-prettiest-girl-in-my-class secret-lady selena serena seventh-times-the-charm shachou-to-sake-to-hoshi shangri-la-frontier she-has-a-crush-on-my-brother shinobi-undercover sichuans-supreme-king sister-i-am-the-queen-in-this-life sistervention skip-and-loafer skool-of-street slave-emperor sleeping-ranker smoking-at-the-back-of-the-supermarket soft-hearted-dukes-maid solo-farming-in-the-tower solo-leveling solo-leveling-arise solo-leveling-ragnarok solo-max-level-newbie solo-resurrection soul-eater special-civil-servant spring-storm-and-monster spy-x-family sss-grade-saint-knight sss-rank-paladin standard-of-reincarnation star-embracing-swordmaster star-instructor-master-baek star-strike-it-rich starting-with-13-hidden-traits strongest-magic-refining-sage summer-moon-the-quprids summoned-by-mistake super-gene superhuman-battlefield superhuman-era superhuman-streamer survival-story-of-a-sword-king-in-a-fantasy-world surviving-as-a-genius-on-borrowed-time surviving-as-the-devils-child surviving-the-apocalypse surviving-the-game-as-a-barbarian suyo-webtoon-ui-na-kang-rim sword-devouring-swordmaster sword-fanatic-wanders-through-the-night sword-of-the-undying swordmasters-youngest-son tale-of-the-floating-sages talent-swallowing-magician tales-of-a-shining-sword tales-of-demons-and-gods tamaki-amane taming-master tamons-b-side teenage-mercenary tensei-shitara-ken-deshita tensei-shitara-slime-datta-ken terminally-ill-genius-dark-knight that-girl-is-cute-but-dangerous that-time-i-got-reincarnated-as-a-slime that-time-i-got-reincarnated-as-a-slime-clayman-revenge that-time-i-got-reincarnated-as-a-slime-the-ways-of-the-monster-nation the-100-curses-of-house-illeston the-100th-regression-of-the-max-level-player the-18-year-old-demon-king the-abandoned-empress-volume the-academys-sashimi-sword-master the-age-of-arrogance the-apothecary-diaries the-appraiser-taken-in-by-a-meritocratic-empire the-archdukes-adopted-saint the-archdukes-magical-business-partner the-archmages-restaurant the-archvillains-dying-nanny the-baby-fairy-is-a-villainess the-bastard-of-swordborne the-beginning-after-the-end the-beloved-incompetent-stepmom the-berserkers-second-playthrough the-black-leopard-familys-snow-leopard-baby the-bondservant the-boxer the-broken-ring-this-marriage-will-fail-anyway the-bully-in-charge the-case-of-selecting-a-joseon-queen the-circumstances-of-the-lying-empress the-cleaner the-climber the-closet-fan-princess the-cold-blooded-warrior the-constellation-that-returned-from-hell the-crown-i-will-seize the-cup-of-vengeance-is-in-your-hands the-dangers-in-my-heart the-dark-magician-66666-years the-dark-swordsman-returns the-dawn-to-come the-demon-god the-demon-king-overrun-by-heroes the-demon-kings-channel the-demonic-cult-instructor-returns the-devilish-son-in-law the-divine-demons-grand-ascension the-divorcees-dessert-cafe the-dragon-kings-bride the-dukes-maid the-dukes-obsession-with-his-wife the-dukes-villainous-daughter-is-depressed the-earth-lords-school-life the-ember-knight the-empresss-two-wolves the-end-has-come the-executioner the-exiled-heavy-knight-knows-how-to-game-the-system the-extra-is-too-strong the-extras-academy-survival-guide the-fantasie-of-a-stepmother the-faraway-paladin the-fistfighting-genius-mage the-flower-that-swallowed-the-beast the-flower-weaving-god-of-protection the-flower-with-a-sword the-forbidden-marriage the-fox-eyed-villain-of-the-demon-academy the-fragrant-flower-blooms-with-dignity the-gardener-in-a-hunter-world the-genius-assassin-who-takes-it-all the-genius-murim-fitness-trainer the-good-student the-grand-dukes-bride-is-a-hellborn-warrior the-graymark the-great-mage-returns-after-4000-years the-greatest-estate-developer the-grim-reaper-is-my-guardian the-guy-she-was-interested-in the-hand-that-once-fed the-heavenly-demon-wants-a-quiet-life the-hero-returns the-hero-starts-over-at-the-academy the-heros-bereaved-family-yuusha-izoku the-housekeeper-of-the-dungeon the-idol-girl-in-my-class-is-acting-suspiciously the-illegitimate-who-devours-weapons the-indomitable-martial-king the-invicible-princess-is-bored-again-today the-invisible-man-and-his-soon-to-be-wife the-kidnapping-and-marriage-of-the-empress-who-returned-time the-kind-intruder the-knight-becomes-a-black-flower the-knight-king-who-returned-with-a-god the-knight-of-the-sightless-sky the-lady-is-a-stalker the-lady-of-the-devil the-last-adventurer the-legendary-hero-is-an-academy-honors-student the-little-brat-runs-wild the-loser-is-the-first-lady the-mafia-nanny the-mage-next-door the-magic-towers-problem-child the-maid-i-admire-looks-good-with-a-cigarette the-main-characters-that-only-i-know the-male-lead-is-obsessed-with-my-health the-male-leads-are-trapped-in-my-house the-male-leads-girl-friend the-male-leads-little-lion-daughter the-margraves-10th-class-ruffian the-martial-genius-who-remembers-everything the-martial-god-who-regressed-back-to-level-2 the-max-level-hero-has-returned the-max-level-players-100th-regression the-merman-trapped-in-my-lake the-nebulas-civilization the-necromancer-familys-young-heir the-necromancer-of-the-renowned-sword-family the-newbie-is-too-strong the-novels-extra-remake the-novices-frontline the-one-within-the-villainess the-other-worlds-wizard-does-not-chant the-outcast-is-a-fighter the-pale-horse the-peaceful-life-of-a-maid-who-hides-her-power the-perks-of-being-a-villainess the-perks-of-being-an-s-class-heroine the-perks-of-being-an-s-rank-heroine the-player-hides-his-past the-player-of-the-fallen-family the-player-purge-when-the-world-becomes-a-game the-pool the-price-is-your-everything the-priest-of-corruption the-prince-doesnt-cry-from-mere-onions the-princess-goes-to-school the-princess-imprints-a-traitor the-problematic-prince the-ramparts-of-ice the-rebel-of-the-tyrant-noble-house-aster the-regressed-mercenary-has-a-plan the-regressed-mercenarys-machinations the-regressed-son-of-a-duke-is-an-assassin the-regressor-can-make-them-all the-reincarnated-assassin-is-a-genius-swordsman the-reincarnated-king-of-fists the-return-of-the-crazy-demon the-return-of-the-disaster-class-hero the-returned-c-rank-tank-wont-die the-revenge-of-the-abandoned-daughter-of-a-prestigious-magic-family the-rewards-of-marriage the-rising-of-the-shield-hero the-roguish-guard-in-a-medieval-fantasy the-s-class-lady the-s-classes-that-i-raised the-saga-of-tanya-the-evil the-selfish-romance the-servant-is-the-demon-king the-shepherd-wizard the-siren-becoming-the-villains-family the-spark-in-your-eyes the-stone-thrown-in-the-lake the-summoner-apocalypse-rewinds the-superhuman-era the-sword-god-from-a-ruined-world the-taming-of-the-tyrant the-tang-clan-chronicles the-terminally-ill-villain-supports-my-broken-engagement the-terminally-ill-woman-goes-undercover-at-the-villainous-family the-time-of-the-terminally-ill-extra the-top-rankers-guide-to-an-aspiring-writer-life the-turn-bound-mage the-tutorial-is-too-hard the-tyrant-wants-to-be-good the-tyrants-sister the-ugly-ducklings-secret-pouch the-ugly-wife-of-the-shady-duke the-ultimate-shut-in the-ultimate-weapon-returns-after-100-million-years the-unintentionally-ideal-adopted-daughter the-villainess-aiming-for-revenge-on-her-toxic-parents-gets-pampered-by-the-coldhearted-duke-shes-engaged-to the-villainess-flips-the-script the-villainess-hides-her-wealth the-villainess-is-a-marionette the-villainess-is-bothered-by-male-leads the-villainess-just-wants-to-live-in-peace the-villainess-lives-again the-villainess-makes-amends the-villainess-turns-the-hourglass the-villainesss-blind-date-is-too-perfect the-villainesss-stationery-shop the-wandering-knights-survival-manual the-wandering-knights-survival-manual-2 the-way-to-protect-the-female-leads-older-brother the-world-after-the-end the-world-after-the-fall the-world-without-my-sister-who-everyone-loved the-youngest-son-of-the-eunhae-merchant-group this-is-a-campus-romance-series this-reincarnation-requires-a-subscription-fee this-unbound-worlds-normal-is-difficult tic-neesan to-die-or-to-fall-in-love to-hell-with-the-status-window to-not-die to-the-perfect-duke today-the-villainess-has-fun-again together-with-the-gods-of-music tokyo-ghoul tokyo-ghoulre tomb-raider-king too-late-for-regrets toradora tougen-anki tower-dungeon tower-of-god tower-of-god-urek-mazino transference trapped-by-his-love trapped-in-a-crazy-world-as-an-extra trapped-in-a-dating-sim-the-world-of-otome-games-is-tough-for-mobs trapped-in-a-soap-opera trash-of-the-counts-family tsuyokute-new-game tsuyoshi tune-in-to-the-midnight-heart turning-point turning-the-mad-dog-into-a-genteel-lord tyrant-of-the-tower-defense-game ugly-complex ui-x-kon ultimate-exorcist-kiyoshi under-ninja underboxer undercover-at-chaebol-high unemployed-gye-baek-soon unholy-blood unrivaled-spear-demon vagabond versus villain-dukes-precious-one villain-to-kill villainess-7th-time-loop villainess-priestess-dark-fantasy villains-are-destined-to-die vinland-saga viral-hit vtuber-heartbreak-nee-san wakaba-san-chi-no-aoi-koi wandering-warrior-of-wudang war-of-corpses warrior-high-school watashi-no-koto-suki-ja-nakatta-no-ka-yo we-dont-know-each-other-anymore we-want-to-talk-about-kaguya welcome-to-demon-school-iruma-kun what-a-bountiful-harvest-demon-lord what-death-taught-me when-love-calls-me when-love-calls-my-name when-two-villains-meet who-is-the-liar who-made-me-a-princess wholesome-cat-girl-romance whos-that-girl whos-that-long-haired-senior why-are-you-obsessed-with-your-fake-wife why-does-everyone-love-me why-the-villainess-wields-the-sword wimps-strategy-guide wind-breaker wistoria-wand-and-sword witch-hat-atelier witch-hat-atelier-kitchen witch-hunter witch-watch witchriv with-you-our-love-will-make-it-through woke-up-as-the-ceos-dog world-saving-is-a-skill world-teacher-isekaishiki-kyouiku-agent worlds-strongest-survivor worlds-strongest-troll worn-and-torn-newbie worthless-regression yakuza-reincarnation yane-no-shita-no-artemis yanki-kun-to-megane-chan yano-kuns-ordinary-days yotaka-futatabi you-and-i-are-polar-opposites youngest-scion-of-the-mages your-ryan your-smile-is-a-trap your-talent-is-mine your-throne youre-the-only-one-i-can-see yuko-the-ghost-in-my-room zero-game zom-100-bucket-list-of-the-dead", "hidden": "7-sleeping-princesses a-child-who-looks-like-me a-decade-of-us-2 a-kiss-before-i-sleep a-martial-master-wakes-up-as-a-concubine a-perfect-ending-plan-of-the-villain-in-a-fairy-tale a-villainess-for-the-tyrant a-winter-cabin-of-serenity-and-insanity alice-from-hell amateur-vigilante anything-but-marriage-mr-villain armored-core-tower-city-blade bastards-dead-man batsu-hare behind-her-highnesss-smile berserk between-two-floors beware-of-double-trouble billionaires-exclusive-adoration bj-villainess bleach bones boss-wife broken-ring-marriage-failure castaway-marriage ceo-above-me-below chained-soldier chainsaw-man childhood-friend-complex-eunhi clevatess collectors-cage country-life-with-the-sexy-emperor cry-or-better-yet-beg dao-of-the-bizarre-immortal dark-summoner-to-dekiteiru darling-why-cant-we-divorce dazzling-breath dealing-with-mikadono-sisters-is-a-breeze debtbound-by-blood demons-wish didnt-anticipate-the-betrayal-that-day dont-touch-me-kotesashi-kun dungeon-architect dungeon-defense eleceed elegant-aubrey elf-dorei-to-kizuku-dungeon-harem empress-maria ex-wife-of-a-billionaire fairy-tail-zero finding-camellia flirting-with-the-villains-dad for-those-of-you-for-whom-regret-is-a-luxury freezing gal-yome-no-himitsu gangwoo-weather-advisory gantz gantze gantzg goodnight-punpun happy-harem-making-with-the-mightiest-orc hare-kon-ok harem-marriage hazure-skill-soine hells-paradise-jigokuraku hiding-out-in-an-apocalypse high-school-dxd highschool-of-the-dead hokkaido-gals-are-super-adorable hope-youre-happy-lemon houkago-kitaku-biyori how-to-hide-the-emperors-child hunting-in-another-world-with-my-elf-wife i-abdicate-my-title-of-empress i-became-a-maid-in-a-tl-novel i-became-a-married-man-in-another-world i-became-the-demonic-cult-leaders-husband i-became-the-target-of-the-male-leads i-couldnt-become-an-adventurer i-didnt-mean-to-seduce-the-male-lead i-eat-soft-rice-in-another-world i-left-my-a-rank-party i-shall-live-as-a-prince i-tamed-the-monster-prince ijime-tantei its-my-first-time-being-a-mother-again jojo-no-kimyou-na-bouken-the-jojolands jojos-bizarre-adventure-part-5-golden-wind kanojo-okarishimasu kimi-ni-todoke-from-me-to-you lady-beast light-and-shadow like-father-like-daughter lily-bushs-substitute-marriage locked-up-by-my-mad-dog looking-for-my-one-night-villainess love-by-mistake magic-emperor mahou-shoujo-x-haiboku-saiban man-eating-dungeon-management marriage-of-convenience marry-in-bed-at-19 mashiro-chan-wants-to-do-it melins-salvation-plan melt-bless-you musa-mallihaeng mushoku-tensei must-the-reincarnated-mother-always-die must-the-reincarnated-mother-always-die-2 my-avatar-is-becoming-the-final-boss my-bias-is-obsessed-with-me my-dress-up-darling my-wife-is-the-demonic-cult-leader now-that-we-draw only-for-love operation-heartbeat painter-of-the-night parallel-paradise pet-princess-trained-imprisoned-and-enslaved predatory-marriage prison-love prison-school quiet-in-the-office reborn-as-a-space-mercenary redo-of-healer reincarnated-escort-warrior reincarnation-coliseum reincarnation-of-the-suicidal-battle-god rent-a-girlfriend rinkoku-kara-kita-yome-ga-kawaisugite-doushiyou rooming-with-a-gamer-gal ruri-dragon sawaranaide-kotesashi-kun seducing-the-monster-duke shadows-house shes-a-villain-but-imprinted shut-up-evil-dragon sss-class-suicide-hunter stalker-x-stalker star-fostered-swordmaster steel-eating-player takane-no-hana-wa-midaresaki tears-on-a-withered-flower the-100-girlfriends the-absolute-threshold the-baby-isnt-yours the-baby-raises-a-villain the-beast-tamed-by-the-evil-woman the-best-noble-in-another-world the-blossoming-of-zhang-mei-li the-counts-secret-maid the-dark-dukes-pet-bird the-first-night-with-the-duke the-forgotten-field the-heir the-novels-extra the-princesss-bedroom-doll the-remarried-empress the-serpent-in-the-empresss-chamber the-steel-emperor the-survival-of-an-incompetent-villainous-prince the-suspicious-housekeeper the-tyrant-of-the-apocalypse-returns the-villainess-and-the-demon-knight the-villainous-violet the-worlds-strongest-are-obsessed-with-me this-villain-emperors-gotta-charm-the-male-lead-to-survive tokimori-san-is-completely-defenseless tonari-no-seki-no-yatsu-ga-souiu-me-de-mitekuru tongari-booshi-no-atorie trapped trash-will-always-be-trash twelve-zodiac-girls ueno-kun-has-been-developed umine-the-island-inn under-the-oak-tree undercover-princess uzaki-chan-wants-to-hang-out vengeance-named-love virgin-knight-frontier-lord wavering-husband wife-of-the-monstrous-crown-prince yachiru-san-grows-when-praised yankee-jk-kuzuhana-chan yeonwoos-innocence you-cant-be-in-a-rom-com-with-your-childhood-friends youngest-sister-in-law-in-a-tragic-reverse-harem"};
  // SNAPSHOT-END
  const SNAPSHOT_CLEAN = new Set(SNAPSHOT.clean.split(" ").filter(Boolean));
  const SNAPSHOT_HIDDEN = new Set(SNAPSHOT.hidden.split(" ").filter(Boolean));

  const handlers = { searchResults, extractDetails, extractChapters, extractImages, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
