"use strict";

(() => {
  // MangaDoom (manga-doom.com): plain server-rendered PHP site, fetchv2 only.
  //
  //   search     GET /advanced-search?term=<q>&page=<n>
  //   popular    GET /popular-manga[/<n>]
  //   latest     GET /latest-chapters[/<n>]
  //   title      GET /<slug>              (categories, details, full chapter list)
  //   chapter    GET /<slug>/<chapter>/1  (all page URLs are in `var images = [...]`)
  //
  // CONTENT GATE. The site mixes adult material (Smut, Ecchi, Yaoi, Lolicon,
  // Shotacon, Doujinshi, "Mature" ...) into its catalogue and its listing
  // cards carry no genres, so every candidate title page is read and its
  // "Categories" are checked. A title is only ever shown, opened or read when
  // its categories were parsed AND none is blocked. Anything unverifiable
  // (request failure, no category block, no categories at all) is refused.
  const SITE = {
    name: "MangaDoom",
    baseURL: "https://manga-doom.com",
    // Hosts accepted for page images (must match manifest allowedHosts).
    imageHosts: ["manga-doom.com", "9giiu0g54k8c.redirectto.cc"],
    language: "en",
    minRequestSpacing: 350,
    searchPageSize: 12,
    feeds: {
      popular: { title: "Popular", path: "popular-manga" },
      latest: { title: "Latest Updates", path: "latest-chapters" },
    },
    blockedGenres: [
      "adult", "mature", "smut", "ecchi", "hentai", "erotica", "pornographic", "porn", "nsfw",
      "lolicon", "shotacon", "yaoi", "yuri", "shoujo ai", "shounen ai", "boys love", "girls love",
      "harem", "gender bender", "doujinshi", "sexual violence", "lemon", "r 18", "r18", "18",
    ],
  };

  const BASE_URL = SITE.baseURL.replace(/\/+$/, "");
  const HOST_PATTERN = "(?:www\\.)?manga-doom\\.com";
  const HTML_HEADERS = { Accept: "text/html,application/xhtml+xml", Referer: `${BASE_URL}/` };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 522, 524]);
  const MAX_ATTEMPTS = 3;
  const GET_CACHE_TTL = 45_000;
  const getCache = new Map();
  let lastRequestAt = 0;

  // First path segments that are site pages, never titles.
  const RESERVED = new Set([
    "advanced-search", "all-genres", "category", "cast", "artist", "contact", "frontend", "img",
    "latest-chapters", "manga-directory", "popular-manga", "pictures", "privacy-policy", "service",
    "terms-of-usage", "favicon2.ico", "search",
  ]);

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
    const cacheKey = `${method} ${url}`;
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
          { followRedirects: true, maxBytesHint: options.maxBytesHint || null, responseClass: "html" },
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
  const CHAPTER = "[A-Za-z0-9][A-Za-z0-9._-]*";

  function seriesSlug(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https://${HOST_PATTERN})?\\/?(${SLUG})\\/?(?:[?#]|$)`, "i"));
    if (!match || RESERVED.has(match[1].toLowerCase())) return null;
    return match[1];
  }

  function normalizedSeriesURL(value) {
    const slug = seriesSlug(value);
    if (!slug) throw new Error(`Invalid ${SITE.name} series identifier.`);
    return `${BASE_URL}/${slug}`;
  }

  function normalizedChapterURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https://${HOST_PATTERN})?\\/?(${SLUG})\\/(${CHAPTER})(?:\\/(?:1|all-pages))?\\/?(?:[?#]|$)`, "i"));
    if (!match || RESERVED.has(match[1].toLowerCase())) throw new Error(`Invalid ${SITE.name} chapter identifier.`);
    return `${BASE_URL}/${match[1]}/${match[2]}`;
  }

  // --- content gate ---------------------------------------------------------------

  function normalizeGenre(value) {
    return stripHTML(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  const BLOCKED_GENRES = new Set(SITE.blockedGenres.map(normalizeGenre).filter(Boolean));

  // Substring screen on top of the exact list: any tag that merely contains an
  // adult marker (e.g. "Adult Comics", "Mature Themes", "Yaoi Smut") is refused.
  const BLOCKED_GENRE_FRAGMENT = /smut|ecchi|hentai|yaoi|loli|shota|erotic|porn|adult|mature|nsfw|sexual|nudity|lemon|incest|fetish|r ?18|18 ?\+?$|^18/i;

  function blockedGenre(genres) {
    return (genres || []).find((genre) => {
      const normalized = normalizeGenre(genre);
      return BLOCKED_GENRES.has(normalized) || BLOCKED_GENRE_FRAGMENT.test(normalized);
    }) || null;
  }

  // Some adult titles carry harmless-looking tags (e.g. "Comedy, Seinen"), so
  // the title itself is also screened for explicit words. Deliberately broad:
  // refusing an innocent title is acceptable, showing an adult one is not.
  const ADULT_TITLE_WORDS = /(?:^|[^a-z])(?:lolicon|loli|shotacon|shota|hentai|ecchi|porn|porno|pornographic|erotic|erotica|nsfw|futanari|oppai|incest|rape|raped|sex|sexual|sexy|slut|bitch|whore|nude|naked|orgasm|fetish|bdsm|bondage|molest|molester|breast|breasts|boobs|panties|pantsu|harem|milf|lewd|kinky|pervert|perverted|horny|virgin|nympho)(?:[^a-z]|$)/i;

  function assertAllowedTitleText(text) {
    const value = String(text || "").toLowerCase().replace(/[_-]+/g, " ");
    const hit = value.match(ADULT_TITLE_WORDS);
    if (hit) {
      throw new Error(`${SITE.name} title "${stripHTML(text)}" contains an explicit word and is not available in this module (adult content is excluded).`);
    }
  }

  function categoriesFromTitlePage(html) {
    const block = String(html).match(/<dt>\s*Categories\s*:?\s*<\/dt>\s*<dd>([\s\S]*?)<\/dd>/i);
    if (!block) return null;
    const genres = Array.from(block[1].matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)).map((m) => stripHTML(m[1])).filter(Boolean);
    return genres.length ? genres : null;
  }

  function assertAllowedTitlePage(html, slug) {
    if (slug) assertAllowedTitleText(slug);
    const heading = String(html).match(/<div class="container manga-info">[\s\S]*?<h5\b[^>]*>([\s\S]*?)<\/h5>/i);
    if (heading) assertAllowedTitleText(stripHTML(heading[1]));
    const genres = categoriesFromTitlePage(html);
    if (!genres) {
      throw new Error(`${SITE.name} title has no readable category list, so it cannot be checked and is not available (adult content is excluded).`);
    }
    const note = String(html).match(/<div\b[^>]*class=["'][^"']*\bnote\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    if (note) assertAllowedTitleText(stripHTML(note[1]));
    const hit = blockedGenre(genres);
    if (hit) {
      throw new Error(`${SITE.name} title is tagged "${hit}" and is not available in this module (adult/mature content is excluded).`);
    }
    return genres;
  }

  // READABILITY. Roughly a third of the catalogue (older imports, whose title
  // page cover is still served from manga-doom.com/pictures/) points its page
  // images at dead third-party hosts, and some titles list no chapters at all.
  // Those titles are left out of search and discovery instead of being shown
  // and then failing; details/chapters/images still answer honestly.
  function listableTitlePage(html) {
    const body = String(html).slice(Math.max(0, String(html).search(/<div class="container manga-info">/i)));
    const cover = body.match(/<img\b[^>]*class=["'][^"']*\bimg-responsive\b[^>]*>/i);
    const image = cover ? absoluteURL(attribute(cover[0], "src")) : "";
    let host = "";
    try { host = new URL(image).hostname.toLowerCase(); } catch (_) { return false; }
    if (host === "manga-doom.com" || !SITE.imageHosts.includes(host)) return false;
    return /<ul\b[^>]*class=["'][^"']*\bchapter-list\b[^>]*>\s*<li\b/i.test(body);
  }

  const VERDICT_TTL = 30 * 60 * 1000;
  const verdicts = new Map();

  async function titlePage(slug) {
    return fetchDirect(`${BASE_URL}/${slug}`, { maxBytesHint: 6 * 1024 * 1024 });
  }

  // true = verified clean and listable, false = adult, unverifiable or unreadable. Never throws for a
  // title-level problem, so one bad title cannot hide the rest of a page; a
  // challenge page still throws.
  async function titleIsAllowed(slug) {
    const key = slug.toLowerCase();
    const known = verdicts.get(key);
    if (known && Date.now() - known.at < VERDICT_TTL) return known.allowed;
    let allowed = false;
    try {
      const page = await titlePage(slug);
      assertAllowedTitlePage(page, slug);
      allowed = listableTitlePage(page);
    } catch (error) {
      if (/bot-check/i.test(String(error && error.message))) throw error;
      if (/tagged|category list|explicit word/i.test(String(error && error.message))) {
        allowed = false;
      } else {
        // Transient failure: refuse this time but do not cache the refusal.
        return false;
      }
    }
    if (verdicts.size >= 400) verdicts.delete(verdicts.keys().next().value);
    verdicts.set(key, { at: Date.now(), allowed });
    return allowed;
  }

  async function filterAllowed(items) {
    const kept = [];
    for (const item of items) {
      try { assertAllowedTitleText(`${item.title} ${seriesSlug(item.id)}`); } catch (_) { continue; }
      if (await titleIsAllowed(seriesSlug(item.id))) kept.push(item);
    }
    return kept;
  }

  // --- listings and search ---------------------------------------------------------

  function mainRegion(html) {
    const text = String(html);
    const start = text.search(/<div class="container">/i);
    const end = text.search(/<div class="sidebar">/i);
    return text.slice(start >= 0 ? start : 0, end > 0 ? end : undefined);
  }

  function makeItem(href, title, imageTag) {
    let id;
    try { id = normalizedSeriesURL(absoluteURL(href)); } catch (_) { return null; }
    const name = stripHTML(title);
    if (!name) return null;
    const image = imageTag ? absoluteURL(attribute(imageTag, "src")) : "";
    return { id, href: id, title: name, image };
  }

  // Search and /popular-manga: <img> inside a link, then <dt class="manga-title"><a>.
  function parseSearchHTML(html) {
    const items = [];
    const seen = new Set();
    const region = mainRegion(html);
    const pattern = /<dt\b[^>]*class=["'][^"']*\bmanga-title\b[^"']*["'][^>]*>\s*<a\b[^>]*href=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/gi;
    let previousEnd = 0;
    let match;
    while ((match = pattern.exec(region)) !== null) {
      const before = region.slice(previousEnd, match.index);
      previousEnd = pattern.lastIndex;
      const images = before.match(/<img\b[^>]*>/gi);
      const item = makeItem(match[2], match[3], images ? images[images.length - 1] : "");
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
    return items;
  }

  // /latest-chapters: <dl> blocks with a cover link and a title link.
  function parseLatestHTML(html) {
    const items = [];
    const seen = new Set();
    const region = mainRegion(html);
    for (const block of region.split(/<dl\b[^>]*>/i).slice(1)) {
      const dt = block.match(/<dt\b[^>]*>\s*<a\b[^>]*href=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/i);
      if (!dt) continue;
      const img = block.match(/<img\b[^>]*>/i);
      const item = makeItem(dt[2], dt[3], img ? img[0] : "");
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
    return items;
  }

  function hasNextPage(html) {
    return /<li\b[^>]*class=["'][^"']*\bnext\b/i.test(String(html));
  }

  function feedName(query) {
    const match = String(query || "").match(/^__feed:(\w+)$/);
    return match && SITE.feeds[match[1]] ? match[1] : null;
  }

  function searchURL(query, page) {
    const text = encodeURIComponent(String(query || "").trim().slice(0, 200)).replace(/%20/g, "+");
    return `${BASE_URL}/advanced-search?term=${text}${page > 1 ? `&page=${page}` : ""}`;
  }

  function feedURL(feed, page) {
    const path = SITE.feeds[feed].path;
    return `${BASE_URL}/${path}${page > 1 ? `/${page}` : ""}`;
  }

  // One site page, gated. `html` is returned so callers can read the pager.
  async function gatedPage(query, feed, page) {
    const html = await fetchDirect(feed ? feedURL(feed, page) : searchURL(query, page), { maxBytesHint: 2 * 1024 * 1024 });
    const raw = feed === "latest" ? parseLatestHTML(html) : parseSearchHTML(html);
    if (!raw.length) {
      // A real empty search still renders the "Results" panel and pager nav.
      const recognised = !feed && /id=["']search-results["']/i.test(html);
      if (!recognised) throw new Error(`${SITE.name} ${feed ? "listing" : "search"} page was not recognised (no results markup).`);
    }
    return { items: await filterAllowed(raw), hasNext: hasNextPage(html) };
  }

  async function searchResults(query, page = 1, options = {}) {
    const currentPage = Math.max(1, Number(page) || 1);
    const feed = feedName(query);
    if (!feed && !String(query || "").trim()) return { items: [], hasMore: false };
    const current = await gatedPage(query, feed, currentPage);
    let hasMore = false;
    // Gating hides most of the catalogue, so a following site page may be
    // entirely hidden. Only promise more when the next page really has titles
    // (its verdicts are cached, so opening it afterwards is cheap).
    if (current.hasNext && options.probeNext !== false) {
      hasMore = (await gatedPage(query, feed, currentPage + 1)).items.length > 0;
    }
    return { items: current.items, hasMore };
  }

  // --- details -----------------------------------------------------------------------

  function factValue(info, label) {
    const match = String(info).match(new RegExp(`<dt>\\s*${label}\\s*:?\\s*<\\/dt>\\s*<dd>([\\s\\S]*?)<\\/dd>`, "i"));
    return match ? match[1] : "";
  }

  function parseDetailsHTML(html, id) {
    const start = String(html).search(/<div class="container manga-info">/i);
    if (start < 0) throw new Error(`${SITE.name} details page was not recognised.`);
    const body = String(html).slice(start);
    const genres = assertAllowedTitlePage(body, seriesSlug(id));
    const heading = body.match(/<h5\b[^>]*class=["'][^"']*\bwidget-heading\b[^"']*["'][^>]*>([\s\S]*?)<\/h5>/i);
    const title = stripHTML((heading || [])[1] || "");
    if (!title) throw new Error(`${SITE.name} details did not contain a title.`);
    const cover = body.match(/<img\b[^>]*class=["'][^"']*\bimg-responsive\b[^>]*>/i);
    const image = cover ? absoluteURL(attribute(cover[0], "src")) : "";
    const info = (body.match(/<dl\b[^>]*class=["'][^"']*\bdl-horizontal\b[^"']*["'][^>]*>([\s\S]*?)<\/dl>/i) || [, ""])[1];
    const authors = Array.from(new Set(
      Array.from(factValue(info, "Author").matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)).map((m) => stripHTML(m[1])).filter((v) => v && v !== "-"),
    ));
    const rawStatus = stripHTML(factValue(info, "Status"));
    const status = rawStatus && rawStatus !== "-" ? rawStatus : "Unknown";
    const note = body.match(/<div\b[^>]*class=["'][^"']*\bnote\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    const description = note ? stripHTML(note[1]) : "";
    return { id, href: id, url: id, title, description, image, authors, author: authors.join(", "), genres, status };
  }

  // --- chapters ----------------------------------------------------------------------

  // Only the title's own <ul class="chapter-list">; every link must sit under
  // the series URL (seriesPrefix) so sidebar/related links can never leak in.
  function parseChaptersHTML(html, seriesURL) {
    const seriesPrefix = `${normalizedSeriesURL(seriesURL).toLowerCase()}/`;
    const list = String(html).match(/<ul\b[^>]*class=["'][^"']*\bchapter-list\b[^"']*["'][^>]*>([\s\S]*?)<\/ul>/i);
    if (!list) return [];
    const chapters = [];
    const seen = new Set();
    for (const row of list[1].split(/<li\b[^>]*>/i).slice(1)) {
      const link = row.match(/<a\b[^>]*href=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      let id;
      try { id = normalizedChapterURL(absoluteURL(link[2])); } catch (_) { continue; }
      if (!id.toLowerCase().startsWith(seriesPrefix) || seen.has(id.toLowerCase())) continue;
      const label = row.match(/<span\b[^>]*class=["'][^"']*\bval\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
      const title = stripHTML(label ? label[1] : link[3]);
      const segment = id.slice(seriesPrefix.length);
      const number = /^[0-9]+(?:\.[0-9]+)?$/.test(segment) ? Number(segment) : null;
      seen.add(id.toLowerCase());
      chapters.push({
        id,
        href: id,
        url: id,
        title: title || `Chapter ${segment}`,
        number,
        // The site only shows relative, unreliable ages ("3 Days", "6 Years").
        releaseDate: null,
        language: SITE.language,
      });
    }
    return chapters;
  }

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    return parseDetailsHTML(await titlePage(seriesSlug(href)), href);
  }

  async function extractChapters(id) {
    const href = normalizedSeriesURL(id);
    const page = await titlePage(seriesSlug(href));
    assertAllowedTitlePage(page, seriesSlug(href));
    // A cut-off body would silently drop the oldest chapters: require the
    // list to close and the document to end.
    if (!/<ul\b[^>]*class=["'][^"']*\bchapter-list\b[\s\S]*?<\/ul>/i.test(page) || !/<\/html>\s*$/i.test(page)) {
      throw new Error(`${SITE.name} chapter list was incomplete or not recognised.`);
    }
    const chapters = parseChaptersHTML(page, href);
    if (!chapters.length) throw new Error(`${SITE.name} returned no chapters for this series.`);
    return chapters;
  }

  // --- images --------------------------------------------------------------------------

  function imageHostAllowed(url) {
    try {
      const host = new URL(url).hostname.toLowerCase();
      return SITE.imageHosts.includes(host);
    } catch (_) {
      return false;
    }
  }

  function parseImagesHTML(html) {
    const match = String(html).match(/\bvar\s+images\s*=\s*(\[[\s\S]*?\])\s*;/);
    if (!match) return { pages: [], rejected: 0 };
    let list;
    try { list = JSON.parse(match[1]); } catch (_) { return { pages: [], rejected: 0 }; }
    if (!Array.isArray(list)) return { pages: [], rejected: 0 };
    const pages = [];
    const seen = new Set();
    let rejected = 0;
    for (const entry of list) {
      const url = absoluteURL(entry && typeof entry === "object" ? entry.url : entry);
      if (!url || !imageHostAllowed(url)) { rejected += 1; continue; }
      if (seen.has(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { Accept: "image/avif,image/webp,image/*,*/*", Referer: `${BASE_URL}/` } });
    }
    return { pages, rejected };
  }

  async function extractImages(id) {
    const href = normalizedChapterURL(id);
    const slug = seriesSlug(href.slice(0, href.lastIndexOf("/")));
    // The chapter page carries no genres; re-check the owning title first.
    assertAllowedTitlePage(await titlePage(slug), slug);
    const html = await fetchDirect(`${href}/1`, { maxBytesHint: 4 * 1024 * 1024 });
    const { pages, rejected } = parseImagesHTML(html);
    if (!pages.length) throw new Error(`${SITE.name} chapter returned no readable pages${rejected ? " (images are hosted outside the allowed hosts)" : ""}.`);
    if (rejected) throw new Error(`${SITE.name} chapter has ${rejected} page(s) on an unsupported host; refusing a partial chapter.`);
    return pages;
  }

  // --- discovery -----------------------------------------------------------------------

  async function discoveryHome() {
    const sections = [];
    for (const [feed, config] of Object.entries(SITE.feeds)) {
      const result = await searchResults(`__feed:${feed}`, 1, { probeNext: false });
      sections.push({ id: feed, title: config.title, items: result.items });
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
