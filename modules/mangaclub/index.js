"use strict";

(() => {
  // MangaClub (www.mangaclub.net, German catalogue under /de/): the same WordPress
  // "mangaverse" theme, plain server-rendered HTML plus the theme's own
  // admin-ajax "load more" endpoint. fetchv2 only; the site answers requests that carry no browser identity header.
  //
  //   home / featured   GET  /de/                       (featured slider + first 20 series cards)
  //   all series        POST /wp-admin/admin-ajax.php   action=mangaverse_load_more type=series_grid page=N (20 per page)
  //   search            GET  /de/?s=<query>             (every matching series card in one page)
  //   title             GET  /de/manga/<slug>.html      (description, cover, first 10 chapters, nonce, category id)
  //   more chapters     POST /wp-admin/admin-ajax.php   type=series category_id=<id> order=desc page=N (10 per page)
  //   chapter           GET  /de/<series>/<series>-kapitel-<n>.html   (page images in figure.wp-block-image img[data-src])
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
    name: "MangaClub",
    baseURL: "https://www.mangaclub.net",
    langPath: "/de",
    // Series page path segment: /de/manga/<slug>.html
    seriesSegment: "manga",
    chapterWord: "Kapitel",
    language: "de",
    imageHosts: ["cdn.mangaclub.net"],
    // Most German cover images are served by the sibling MangaSwan host (as the site's own markup does).
    coverHosts: ["www.mangaclub.net", "www.mangaswan.com"],
    // Every German title carries a trailing " DE" language tag in its name.
    titleSuffix: / DE$/,
    minRequestSpacing: 1000,
    maxLiveChecks: 5,
    // The title page carries 10 chapters and the theme's AJAX paging adds 10 per request, so a
    // list costs about (chapters / 10) requests at 1 request/second (110 chapters = about 11 s).
    // Longer series cannot be listed in a reasonable time, so they are neither offered nor opened.
    maxChapters: 110,
    deadlineMilliseconds: 27500,
    maxSearchResults: 120,
    // The German home page has no featured slider, only the series grid.
    feeds: {
      all: { title: "Alle Serien" },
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
  const ADULT_WORDS = /(?:^|[^a-zäöüß0-9])(?:ecchi|hentai|smut\w*|porn\w*|erotic\w*|eroge|nsfw|lolicon|loli\w*|shota\w*|futanari|oppai|incest\w*|rap(?:e|ed|es|ing|ist|ists)|sex\w*|slut\w*|whore\w*|nude\w*|nudity|naked|orgasm\w*|aphrodisiac\w*|fetish\w*|bdsm|bondage|molest\w*|breasts?|boobs?|panties|pantsu|harem|milf|lewd|kinky|perver\w*|pervy|horny|virgin\w*|nympho\w*|prostitut\w*|brothel\w*|courtesan\w*|escort\w*|cuckold\w*|ntr|netorare|tentacle\w*|lingerie|cleavage|undress\w*|seduc\w*|lust\w*|sensual\w*|steamy|arous\w*|grop\w*|fondl\w*|affair|adulter\w*|mistress\w*|concubine\w*|pregnan\w*|impregnat\w*|intimate|intimacy|bed ?room\w*|passionate night|first night|wedding night|forbidden night|one night|silk sheets|submissive|succubus|incubus|yaoi|yuri|boys? ?love|girls? ?love|gender ?bender|bl (?:manhwa|manga|manhua|novel|webtoon|romance)|gl (?:manhwa|manga)|r ?1[89]|1[89] ?\+|mature (?:content|ecchi|themes?|audiences?)|adult (?:content|themes?|only)|for adults|erotik\w*|erotisch\w*|nackt(?:e|en|er|es|em)?(?! (?:überleben|ueberleben|zerstörungskraft|chaos|talent|ekel))|verführ\w*|verfuehr\w*|lüstern\w*|lust|lüste|strip ?clubs?|brüste?|bruste|busen|vergewaltig\w*|affäre\w*|affaere\w*|geliebte[nrs]?|konkubine\w*|schwanger\w*|intim\w*|schlafgemach\w*|schlafzimmer\w*|betten?|sinnlich\w*|bordell\w*|fetisch\w*|unterwerf\w*|verbotene[sn]? verlangen|liebesnacht|hochzeitsnacht|erste nacht|heiße nacht|leidenschaftliche nacht|gemeinsame nacht|fsk ?1[68]|ab 1[68]|reife inhalte|erwachseneninhalte|erwachsenenmanga|shounen ai|shonen ai|bl|mature|adult)(?=[^a-zäöüß0-9]|$)/i;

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
    const title = cleanTitle((head.match(/<h1\b[^>]*class=["'][^"']*\bseries-title\b[^>]*>([\s\S]*?)<\/h1>/i) || [, ""])[1]);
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
    const name = cleanTitle(title);
    if (!name) return null;
    return { id, href: id, title: name, image: image || "", chapterCount: Number(chapterCount) || 0 };
  }

  function cleanTitle(value) {
    return stripHTML(value).replace(SITE.titleSuffix, "").trim();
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
    if (feed === "featured" && SITE.feeds.featured) {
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
    const match = String(file).match(/-(?:chapter|kapitel)-([0-9]+(?:-[0-9]+)?)(?:-|$)/i);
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
    if (SITE.feeds.featured) sections.push({ id: "featured", title: SITE.feeds.featured.title, items: await filterAllowed(featuredRaw, budget) });
    sections.push({ id: "all", title: SITE.feeds.all.title, items: await filterAllowed(gridRaw, budget) });
    return { sections };
  }

  async function discoveryFeed(feedID, page = 1) {
    const requested = String(feedID || "").toLowerCase();
    const feed = SITE.feeds[requested] ? requested : "all";
    return feedPage(feed, Math.max(1, Number(page) || 1), { checks: 0 });
  }

  // SNAPSHOT-BEGIN
  // Reviewed 2026-12-22: all 88 German titles of the catalogue were read (description screened with ADULT_WORDS, flagged ones reviewed by hand,
  // plus a few mature/BL titles added by name). Clean titles are listed at once; hidden titles never show; anything else is checked live.
  const SNAPSHOT = {"reviewed": "2026-12-22", "clean": "99-reinforced-wooden-stick-de adoptiert-von-einer-assassinenfamilie-de all-class-awakening-god-slayer-de als-die-schurkin-das-schwert-ergriff-de antwortet-mir-mein-prinz-de aosora-de aufopferung-de black-clover-de boruto-two-blue-vortex-de catastrophic-necromancer-de combat-ward-de das-geheime-dienstmadchen-de das-zweite-leben-des-magiers-aus-der-hintergasse-de dein-thron-de der-allwissende-leser-de der-erzfeind-den-ich-liebe-de der-faule-lord-meistert-die-schwertkunst-de der-geniale-schwertkampfer-der-akademie-de destined-to-die-as-the-villains-nanny-de die-romane-der-rozen-maiden-de die-ruckkehr-der-huashan-sekte-de die-violette-hyazinthe-de disobey-the-duke-if-you-dare-de fairy-tail-100-years-quest-de for-my-own-good-de from-a-knight-to-a-lady-de fur-daphne-de high-society-de im-really-not-the-devils-lackey-de im-the-max-level-newbie-de iseops-romance-de jojos-bizarre-adventure-de kage-no-jitsuryokusha-ni-naritakute-de kakumeiki-valvrave-uragiri-no-rakuin-de killer-peter-de limit-breaker-de love-4-a-walk-de love-bites-de miss-pendleton-de morgana-and-oz-de mythic-item-obtained-de nano-machine-de one-piece-de operation-true-love-de otonari-complex-de over-summoned-overpowered-and-over-it-de overwatch_-vereint-de perfect-marriage-revenge-de phase-de release-that-witch-de returned-by-the-king-de revenge-of-the-baskerville-bloodhound-de superhuman-era-de tales-of-demons-and-gods-de teenage-mercenary-de the-bastard-of-swordborne-de the-beginning-after-the-end-de the-dawn-to-come-de the-gamer-de the-knight-only-lives-today-de the-reborn-young-lord-is-an-assassin-de the-world-after-the-fall-de to-my-first-love-de tomorrow-de touhou-project-dj-de unsere-ehe-war-nur-ein-vertrag-de verstrickt-in-lugen-de versus-de villain-to-kill-de wiedergeboren-als-prinz-im-feindesland-de witchriv-de x-ash-de", "hidden": "boku-girl-de chainsaw-man-de die-nebenfigur-will-fliehen-de dragon-ball-multiverse-de honbul-flame-of-the-soul-de jungle-juice-de lookism-de lore-olympus-de love-me-knot-de my-little-sister-cant-be-this-cute-de nicht-genug-von-dir-de nicht-mein-versprechen-de pulse-de the-stellar-swordmaster-de werwolfe-sind-verruckt-nach-mir-de wie-man-seinen-ehemann-in-die-holle-schickt-de"};
  // SNAPSHOT-END
  const SNAPSHOT_CLEAN = new Set(SNAPSHOT.clean.split(" ").filter(Boolean));
  const SNAPSHOT_HIDDEN = new Set(SNAPSHOT.hidden.split(" ").filter(Boolean));

  const handlers = { searchResults, extractDetails, extractChapters, extractImages, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
