"use strict";

(() => {
  // In-Manga (in-manga.com): Thai-language manga / manhwa / manhua reader.
  // Custom WordPress theme, server-rendered, fetchv2 only.
  //
  //   index      GET /search-index.json          (whole catalogue: slug, title, cover, rating, latest label)
  //   latest     GET /latest/[page/<n>/]          (tiles: link, cover, name)
  //   title      GET /<slug>/                     (genres, details, full chapter list `ol.ep-list`)
  //   chapter    GET /<slug>-<chapter>/           (page images, `div#viewer-pages`, data-series-slug)
  //   page image GET /images/<slug>/<chapter>/<page>.webp?v=<hash>   (plain WebP, not scrambled)
  //
  // Search is client-side on the site, so it is done here over the same index.
  //
  // CONTENT GATE. The site mixes a few mature / ecchi / harem titles into the
  // catalogue (about 4%) and its listing cards carry no genres. The module
  // ships a reviewed snapshot (see SNAPSHOT at the end of the file): titles
  // verified clean are listed at once, flagged titles are hidden, and any other
  // title is checked on its own title page (at most SITE.maxLiveChecks per call)
  // or hidden. Details, chapters and images never trust the snapshot: they
  // re-read the title page and require genres to be parsed and none blocked.
  const SITE = {
    name: "In-Manga",
    baseURL: "https://in-manga.com",
    language: "th",
    minRequestSpacing: 1000,
    maxLiveChecks: 5,
    pageSize: 24,
    feeds: {
      latest: { title: "Latest Updates" },
      popular: { title: "Popular" },
    },
  };

  const BASE_URL = SITE.baseURL.replace(/\/+$/, "");
  const HOST_PATTERN = "(?:www\\.)?in-manga\\.com";
  const HTML_HEADERS = { Accept: "text/html,application/xhtml+xml", Referer: `${BASE_URL}/` };
  const JSON_HEADERS = { Accept: "application/json", Referer: `${BASE_URL}/` };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 522, 524]);
  const MAX_ATTEMPTS = 3;
  const GET_CACHE_TTL = 45_000;
  const INDEX_TTL = 10 * 60 * 1000;
  const getCache = new Map();
  let lastRequestAt = 0;
  let indexCache = null;

  const RESERVED = new Set([
    "about", "bookmark", "contact", "dmca", "genre", "latest", "manga", "manhua", "manhwa", "privacy",
    "search", "img", "images", "wp-content", "wp-json", "wp-admin", "feed", "page",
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
    const json = options.responseClass === "json";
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
          { ...(json ? JSON_HEADERS : HTML_HEADERS), ...(options.headers || {}) },
          method,
          options.body || null,
          { followRedirects: true, maxBytesHint: options.maxBytesHint || null, responseClass: json ? "json" : "html" },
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

  function safeDecode(value) {
    try { return decodeURIComponent(String(value)); } catch (_) { return String(value); }
  }

  // --- identifiers -------------------------------------------------------------

  const SLUG = "[A-Za-z0-9][A-Za-z0-9._~-]*";

  function seriesSlug(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https://${HOST_PATTERN})?\\/?(${SLUG})\\/?(?:[?#]|$)`, "i"));
    if (!match || RESERVED.has(match[1].toLowerCase())) return null;
    return match[1];
  }

  function normalizedSeriesURL(value) {
    const slug = seriesSlug(value);
    if (!slug) throw new Error(`Invalid ${SITE.name} series identifier.`);
    return `${BASE_URL}/${slug}/`;
  }

  // A chapter path segment is `<series-slug>-<Thai chapter label>`; series slugs
  // are ASCII only, so the series is everything before the first non-ASCII
  // character.
  function parseChapterRef(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https://${HOST_PATTERN})?\\/?([^/?#]+)\\/?(?:[?#]|$)`, "i"));
    if (!match) throw new Error(`Invalid ${SITE.name} chapter identifier.`);
    const segment = safeDecode(match[1]);
    const cut = segment.search(/[^\x00-\x7f]/);
    if (cut <= 1 || segment[cut - 1] !== "-") throw new Error(`Invalid ${SITE.name} chapter identifier.`);
    const slug = segment.slice(0, cut - 1);
    const label = segment.slice(cut);
    if (!new RegExp(`^${SLUG}$`).test(slug) || RESERVED.has(slug.toLowerCase())) throw new Error(`Invalid ${SITE.name} chapter identifier.`);
    if (!/^[^\x00-\x1f/\\?#<>"]{1,80}$/.test(label)) throw new Error(`Invalid ${SITE.name} chapter identifier.`);
    return { slug, segment, url: strictURL(`${BASE_URL}/${segment}/`) };
  }

  // --- content gate ---------------------------------------------------------------

  const BLOCKED_GENRE_SLUGS = new Set([
    "adult", "mature", "ecchi", "harem", "smut", "hentai", "erotica", "nsfw", "lolicon", "shotacon",
    "yaoi", "yuri", "shounen-ai", "shoujo-ai", "boys-love", "girls-love", "gender-bender", "doujinshi",
    "sexual-violence", "lemon", "r18", "r-18", "18",
  ]);
  const BLOCKED_GENRE_FRAGMENT = /smut|ecchi|hentai|yaoi|yuri|loli|shota|erotic|porn|adult|mature|nsfw|sexual|nudity|lemon|incest|fetish|harem|(?:^|-)r-?18|(?:^|-)18(?:$|-)|-ai$/i;
  const BLOCKED_GENRE_THAI = /ผู้ใหญ่|18|ทะลึ่ง|ฮาเร็ม|โป๊|อีโรติก|เซ็กส์|ยาโออิ|ยูริ/;

  function blockedGenre(genres) {
    return (genres || []).find((genre) => {
      const slug = String(genre.slug || "").toLowerCase();
      return BLOCKED_GENRE_SLUGS.has(slug) || BLOCKED_GENRE_FRAGMENT.test(slug) || BLOCKED_GENRE_THAI.test(String(genre.label || ""));
    }) || null;
  }

  // Some adult titles carry harmless-looking tags, so the title itself is also
  // screened for explicit words. Deliberately broad: refusing an innocent title
  // is acceptable, showing an adult one is not.
  const ADULT_TITLE_WORDS = /(?:^|[^a-z])(?:lolicon|loli|shotacon|shota|hentai|ecchi|porn|porno|pornographic|erotic|erotica|nsfw|futanari|oppai|incest|rape|raped|sex|sexual|sexy|slut|bitch|whore|nude|naked|orgasm|fetish|bdsm|bondage|molest|molester|breast|breasts|boobs|panties|pantsu|harem|milf|lewd|kinky|pervert|perverted|horny|virgin|nympho)(?:[^a-z]|$)/i;
  const ADULT_TITLE_THAI = /18\s*\+|โป๊|เซ็กส์|เซ็ก|ทะลึ่ง|ฮาเร็ม|อีโรติก|ผู้ใหญ่|เสียวสยิว|ราคะ|หลับนอน|ร่วมรัก|ร่วมเตียง|ลามก|กามารมณ์|ทางเพศ|ข่มขืน|ลวนลาม|หื่น|เปลือย|ขึ้นเตียง|เสพสม/;

  function assertAllowedTitleText(text) {
    const value = String(text || "").toLowerCase().replace(/[_-]+/g, " ");
    if (ADULT_TITLE_WORDS.test(value) || ADULT_TITLE_THAI.test(value)) {
      throw new Error(`${SITE.name} title "${stripHTML(text)}" contains an explicit word and is not available in this module (adult content is excluded).`);
    }
  }

  function genresFromTitlePage(html) {
    const block = String(html).match(/<span class="fact-key">[^<]*<\/span>\s*<div class="fact-tags">([\s\S]*?)<\/div>/i);
    if (!block) return null;
    const genres = Array.from(block[1].matchAll(/<a\b[^>]*href=["'](?:https:\/\/[^/"']+)?\/genre\/([^/"'?#]+)\/?["'][^>]*>([\s\S]*?)<\/a>/gi))
      .map((m) => ({ slug: safeDecode(m[1]), label: stripHTML(m[2]) }));
    return genres.length ? genres : null;
  }

  function titleFromPage(html) {
    const heading = String(html).match(/<h1\b[^>]*class=["'][^"']*\btitle-name\b[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i);
    return heading ? stripHTML(heading[1]) : "";
  }

  function checkTitlePage(html, slug) {
    if (slug) assertAllowedTitleText(slug);
    const title = titleFromPage(html);
    if (title) assertAllowedTitleText(title);
    const genres = genresFromTitlePage(html);
    if (!genres) {
      throw new Error(`${SITE.name} title has no readable category list, so it cannot be checked and is not available (adult content is excluded).`);
    }
    const hit = blockedGenre(genres);
    if (hit) {
      throw new Error(`${SITE.name} title is tagged "${hit.slug}" and is not available in this module (adult/mature content is excluded).`);
    }
    const blurb = String(html).match(/<p class="blurb">([\s\S]*?)<\/p>/i);
    if (blurb) assertAllowedTitleText(stripHTML(blurb[1]));
    // Titles hidden by the reviewed snapshot (manual review) are refused here too.
    if (slug && SNAPSHOT_HIDDEN.has(slug.toLowerCase())) {
      throw new Error(`${SITE.name} title is tagged "reviewed-hidden" and is not available in this module (adult/mature content is excluded).`);
    }
    return genres;
  }

  function assertAllowedTitlePage(html, slug) {
    try {
      return checkTitlePage(html, slug);
    } catch (error) {
      // A refusal found live overrides the shipped snapshot for this session.
      if (slug && /tagged|category list|explicit word/i.test(String(error && error.message))) rememberVerdict(slug, false);
      throw error;
    }
  }

  const VERDICT_TTL = 30 * 60 * 1000;
  const verdicts = new Map();

  async function titlePage(slug) {
    return fetchDirect(`${BASE_URL}/${slug}/`, { maxBytesHint: 4 * 1024 * 1024 });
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

  function looksLikeTitlePage(html) {
    return /<h1\b[^>]*class=["'][^"']*\btitle-name\b/i.test(String(html));
  }

  // true = verified clean, false = adult / unverifiable. Never throws for a
  // title-level problem, so one bad title cannot hide the rest of a page; a
  // challenge page still throws.
  async function titleIsAllowed(slug) {
    const known = cachedVerdict(slug);
    if (known) return known.allowed;
    let allowed = false;
    try {
      const page = await titlePage(slug);
      if (!looksLikeTitlePage(page)) return false;
      checkTitlePage(page, slug);
      allowed = true;
    } catch (error) {
      if (/bot-check/i.test(String(error && error.message))) throw error;
      if (/tagged|category list|explicit word/i.test(String(error && error.message))) {
        allowed = false;
      } else {
        // Transient failure: refuse this time but do not cache the refusal.
        return false;
      }
    }
    rememberVerdict(slug, allowed);
    return allowed;
  }

  // Snapshot-hidden titles are dropped; snapshot-clean titles are kept without
  // a request; any other title is checked live (shared per-call budget) or hidden.
  async function filterAllowed(items, budget) {
    const kept = [];
    for (const item of items) {
      const slug = seriesSlug(item.id);
      if (!slug) continue;
      try { assertAllowedTitleText(`${item.title} ${slug}`); } catch (_) { continue; }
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
    return kept;
  }

  // --- catalogue index and listings -------------------------------------------------

  function makeItem(slug, title, cover) {
    let id;
    try { id = normalizedSeriesURL(slug); } catch (_) { return null; }
    const name = stripHTML(title);
    if (!name) return null;
    const image = cover ? absoluteURL(cover) : "";
    return { id, href: id, title: name, image };
  }

  async function loadIndex() {
    if (indexCache && Date.now() - indexCache.at < INDEX_TTL) return indexCache.entries;
    const raw = await fetchDirect(`${BASE_URL}/search-index.json`, { responseClass: "json", maxBytesHint: 2 * 1024 * 1024 });
    let list;
    try { list = typeof raw === "string" ? JSON.parse(raw) : raw; } catch (_) { list = null; }
    if (!Array.isArray(list) || !list.length) throw new Error(`${SITE.name} search index was not recognised.`);
    const entries = [];
    const seen = new Set();
    for (const entry of list) {
      if (!entry || typeof entry.slug !== "string" || typeof entry.title !== "string") continue;
      const item = makeItem(entry.slug, entry.title, typeof entry.cover === "string" ? entry.cover : "");
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      entries.push({ item, rating: Number(entry.rating) || 0, haystack: `${entry.title} ${entry.slug.replace(/-/g, " ")}`.toLowerCase() });
    }
    if (!entries.length) throw new Error(`${SITE.name} search index was empty.`);
    indexCache = { at: Date.now(), entries };
    return entries;
  }

  function parseLatestHTML(html) {
    const items = [];
    const seen = new Set();
    const text = String(html);
    for (const block of text.split(/<div class="tile">/i).slice(1)) {
      const link = block.match(/<a\b[^>]*class=["'][^"']*\btile-link\b[^>]*>/i);
      if (!link) continue;
      const name = block.match(/<p class="tile-name">([\s\S]*?)<\/p>/i);
      const img = block.match(/<img\b[^>]*>/i);
      const slug = seriesSlug(attribute(link[0], "href"));
      if (!slug || !name) continue;
      const item = makeItem(slug, name[1], img ? attribute(img[0], "src") : "");
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
    return items;
  }

  function hasNextLatest(html, page) {
    return new RegExp(`href=["']/latest/page/${page + 1}/["']`).test(String(html));
  }

  function feedName(query) {
    const match = String(query || "").match(/^__feed:(\w+)$/);
    return match && SITE.feeds[match[1]] ? match[1] : null;
  }

  async function latestPage(page, budget) {
    const url = `${BASE_URL}/latest/${page > 1 ? `page/${page}/` : ""}`;
    const html = await fetchDirect(url, { maxBytesHint: 2 * 1024 * 1024 });
    const raw = parseLatestHTML(html);
    if (!raw.length) throw new Error(`${SITE.name} latest listing was not recognised (no titles).`);
    return { items: await filterAllowed(raw, budget), hasMore: hasNextLatest(html, page) };
  }

  // Gated slice of a list of index entries (search / popular). Page N is the
  // N-th window of pageSize entries of the not-hidden list, so pages never overlap.
  async function indexPage(entries, page, budget) {
    const start = (page - 1) * SITE.pageSize;
    const visible = entries.filter((entry) => {
      const slug = seriesSlug(entry.item.id);
      return slug && !SNAPSHOT_HIDDEN.has(slug.toLowerCase());
    });
    const window = visible.slice(start, start + SITE.pageSize);
    const items = await filterAllowed(window.map((entry) => entry.item), budget);
    return { items, hasMore: visible.length > start + SITE.pageSize };
  }

  async function searchResults(query, page = 1, options = {}) {
    const currentPage = Math.max(1, Number(page) || 1);
    const budget = options.budget || { checks: 0 };
    const feed = feedName(query);
    if (feed === "latest") return latestPage(currentPage, budget);
    const entries = await loadIndex();
    if (feed === "popular") {
      const ranked = entries.map((entry, order) => ({ entry, order })).sort((a, b) => (b.entry.rating - a.entry.rating) || (a.order - b.order)).map((r) => r.entry);
      return indexPage(ranked, currentPage, budget);
    }
    const terms = String(query || "").toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    if (!terms.length) return { items: [], hasMore: false };
    const matches = entries.filter((entry) => terms.every((term) => entry.haystack.includes(term)));
    return indexPage(matches, currentPage, budget);
  }

  // --- details -----------------------------------------------------------------------

  function factBadge(html, label) {
    const match = String(html).match(new RegExp(`<span class="fact-key">${label}</span>\\s*(?:<[^>]+>)?\\s*<(?:span|a)\\b[^>]*class="badge[^"]*"[^>]*>([\\s\\S]*?)<\\/(?:span|a)>`, "i"));
    return match ? stripHTML(match[1]) : "";
  }

  function parseDetailsHTML(html, id) {
    if (!looksLikeTitlePage(html)) throw new Error(`${SITE.name} details page was not recognised.`);
    const genres = assertAllowedTitlePage(html, seriesSlug(id));
    const title = titleFromPage(html);
    if (!title) throw new Error(`${SITE.name} details did not contain a title.`);
    const art = String(html).match(/<div class="title-art">\s*(<img\b[^>]*>)/i);
    const image = art ? absoluteURL(attribute(art[1], "src")) : "";
    const blurb = String(html).match(/<p class="blurb">([\s\S]*?)<\/p>/i);
    const authorRow = String(html).match(/<span class="fact-key">ผู้เขียน<\/span>\s*<span class="badge">([\s\S]*?)<\/span>/i);
    const authors = authorRow ? stripHTML(authorRow[1]).split(/\s*,\s*/).filter(Boolean) : [];
    const status = factBadge(html, "สถานะ") || "Unknown";
    return {
      id,
      href: id,
      url: id,
      title,
      description: blurb ? stripHTML(blurb[1]) : "",
      image,
      authors,
      author: authors.join(", "),
      genres: genres.map((genre) => genre.label || genre.slug),
      status,
    };
  }

  // --- chapters ----------------------------------------------------------------------

  const THAI_MONTHS = { "ม.ค.": 1, "ก.พ.": 2, "มี.ค.": 3, "เม.ย.": 4, "พ.ค.": 5, "มิ.ย.": 6, "ก.ค.": 7, "ส.ค.": 8, "ก.ย.": 9, "ต.ค.": 10, "พ.ย.": 11, "ธ.ค.": 12 };

  function parseThaiDate(text) {
    const match = String(text || "").match(/(\d{1,2})\s+(\S+)\s+(\d{4})/);
    if (!match || !THAI_MONTHS[match[2]]) return null;
    const year = Number(match[3]) - 543;
    if (year < 1990 || year > 2100) return null;
    return `${year}-${String(THAI_MONTHS[match[2]]).padStart(2, "0")}-${match[1].padStart(2, "0")}`;
  }

  // Only the title's own `ol.ep-list`; every link must sit under the series
  // slug prefix so sidebar/related links can never leak in.
  function parseChaptersHTML(html, seriesURL) {
    const slug = seriesSlug(seriesURL);
    if (!slug) throw new Error(`Invalid ${SITE.name} series identifier.`);
    const prefix = `${slug.toLowerCase()}-`;
    const list = String(html).match(/<ol\b[^>]*class=["'][^"']*\bep-list\b[^"']*["'][^>]*>([\s\S]*?)<\/ol>/i);
    if (!list) return [];
    const chapters = [];
    const seen = new Set();
    for (const row of list[1].split(/<li\b[^>]*>/i).slice(1)) {
      const link = row.match(/<a\b[^>]*class=["'][^"']*\bep-row\b[^"']*["'][^>]*>/i);
      if (!link) continue;
      let ref;
      try { ref = parseChapterRef(attribute(link[0], "href")); } catch (_) { continue; }
      if (ref.slug.toLowerCase() !== slug.toLowerCase() || !ref.segment.toLowerCase().startsWith(prefix) || seen.has(ref.url)) continue;
      const name = row.match(/<span class="ep-row-name">([\s\S]*?)<\/span>/i);
      const date = row.match(/<span class="ep-row-date[^"]*">([\s\S]*?)<\/span>\s*<\/a>/i);
      const label = stripHTML(name ? name[1] : "") || ref.segment.slice(slug.length + 1).replace(/-/g, " ");
      const numeric = label.match(/(\d+(?:\.\d+)?)\s*$/);
      seen.add(ref.url);
      chapters.push({
        id: ref.url,
        href: ref.url,
        url: ref.url,
        title: label,
        number: numeric ? Number(numeric[1]) : null,
        releaseDate: date ? parseThaiDate(stripHTML(date[1])) : null,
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
    const slug = seriesSlug(href);
    const page = await titlePage(slug);
    if (!looksLikeTitlePage(page)) throw new Error(`${SITE.name} title page was not recognised.`);
    assertAllowedTitlePage(page, slug);
    // A cut-off body would silently drop the oldest chapters: require the list
    // to close and the document to end.
    if (!/<ol\b[^>]*class=["'][^"']*\bep-list\b[\s\S]*?<\/ol>/i.test(page) || !/<\/html>\s*$/i.test(page)) {
      throw new Error(`${SITE.name} chapter list was incomplete or not recognised.`);
    }
    const chapters = parseChaptersHTML(page, href);
    if (!chapters.length) throw new Error(`${SITE.name} returned no chapters for this series.`);
    return chapters;
  }

  // --- images --------------------------------------------------------------------------

  function parseImagesHTML(html, slug) {
    const text = String(html);
    const viewer = text.match(/<div\b[^>]*id=["']viewer-pages["'][^>]*>/i);
    if (!viewer) return { pages: [], rejected: 0, declared: 0 };
    if (attribute(viewer[0], "data-series-slug").toLowerCase() !== slug.toLowerCase()) {
      throw new Error(`${SITE.name} chapter belongs to a different series; refusing it.`);
    }
    const region = text.slice(text.indexOf(viewer[0]));
    const prefix = `/images/${slug.toLowerCase()}/`;
    const pages = [];
    const seen = new Set();
    let rejected = 0;
    for (const tag of region.match(/<img\b[^>]*\bdata-page-index=[^>]*>/gi) || []) {
      const src = decodeEntities(attribute(tag, "src"));
      const pathOnly = safeDecode(src.split(/[?#]/)[0]).toLowerCase();
      const url = absoluteURL(src);
      if (!url || !src.startsWith("/") || !pathOnly.startsWith(prefix) || !/\.(?:webp|jpe?g|png|avif)$/.test(pathOnly)) { rejected += 1; continue; }
      if (seen.has(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { Accept: "image/avif,image/webp,image/*,*/*", Referer: `${BASE_URL}/` } });
    }
    const select = text.match(/<select\b[^>]*id=["']page-dropdown["'][^>]*>([\s\S]*?)<\/select>/i);
    const declared = select ? (select[1].match(/<option\b/gi) || []).length : 0;
    return { pages, rejected, declared };
  }

  // Locks are read from the reader's own markup (class tokens / data-locked
  // attributes of the viewer block), never from words: a title may contain "coin".
  const LOCKED_CLASS = /(?:^|\s)(?:locked|is-locked|paywall|premium-lock|coin-lock|vip-only)(?:\s|$)/i;
  function viewerIsLocked(region) {
    for (const tag of String(region).match(/<[a-z][^>]*>/gi) || []) {
      if (LOCKED_CLASS.test(attribute(tag, "class")) || /\bdata-locked\s*=\s*["']?(?:1|true)/i.test(tag)) return true;
    }
    return false;
  }

  async function extractImages(id) {
    const ref = parseChapterRef(id);
    // The chapter page carries no genres; re-check the owning title first and
    // require the chapter to be one of that title's own listed chapters.
    const title = await titlePage(ref.slug);
    if (!looksLikeTitlePage(title)) throw new Error(`${SITE.name} title page was not recognised.`);
    assertAllowedTitlePage(title, ref.slug);
    const owned = parseChaptersHTML(title, `${BASE_URL}/${ref.slug}/`);
    if (!owned.some((chapter) => chapter.id === ref.url)) throw new Error(`${SITE.name} chapter is not part of this series; refusing it.`);
    const html = await fetchDirect(ref.url, { maxBytesHint: 4 * 1024 * 1024 });
    const viewerAt = html.search(/id=["']viewer-pages["']/i);
    if (viewerAt >= 0 && viewerIsLocked(html.slice(Math.max(0, viewerAt - 1500), viewerAt + 600))) {
      throw new Error(`${SITE.name} chapter is locked and is not served.`);
    }
    const { pages, rejected, declared } = parseImagesHTML(html, ref.slug);
    if (!pages.length) throw new Error(`${SITE.name} chapter returned no readable pages.`);
    if (rejected) throw new Error(`${SITE.name} chapter has ${rejected} page(s) outside the title's image folder; refusing a partial chapter.`);
    if (declared && pages.length < declared) throw new Error(`${SITE.name} chapter lists ${pages.length} of ${declared} pages; refusing a partial chapter.`);
    return pages;
  }

  // --- discovery -----------------------------------------------------------------------

  async function discoveryHome() {
    const sections = [];
    const budget = { checks: 0 };
    for (const [feed, config] of Object.entries(SITE.feeds)) {
      const result = await searchResults(`__feed:${feed}`, 1, { budget });
      sections.push({ id: feed, title: config.title, items: result.items });
    }
    return { sections };
  }

  async function discoveryFeed(feedID, page = 1) {
    const requested = String(feedID || "").toLowerCase();
    const feed = SITE.feeds[requested] ? requested : Object.keys(SITE.feeds)[0];
    return searchResults(`__feed:${feed}`, page);
  }

  // SNAPSHOT-BEGIN
  // Reviewed 2026-12-22 (re-screened on blurbs): 427 titles verified clean on their own title pages (genres parsed, none blocked, no explicit title or blurb word); 69 hidden (tagged Adult, Mature, Ecchi, Harem or Gender Bender, or an explicit title or blurb word).
  const SNAPSHOT = {"reviewed": "2026-12-22", "clean": "a-dragonslayers-peerless-regression a-genius-girl-hides-her-martial-arts-achievements a-modern-man-who-got-transmigrated-into-the-murim-world a-regressors-tale-of-cultivation a-wimps-strategy-guide-to-conquer-the-tower a-wizards-restaurant about-things-that-havent-occurred-yet absolute-domination-at-level-0-using-my-analysis-skill absolute-dominion absolute-necromancer absolute-person-in-every-corner absolute-regression absolute-sword-sense academy-reincarnation-hero academys-genius-swordmaster academys-undercover-professor acting-genius-top-idol after-a-million-years-of-idle-time-i-woke-up-and-became-a-god afterlife-diner ah-its-wonderful-to-be-alive akari-the-last-boss-girl all-my-abilities-are-forbidden-spells apocalypse-veteran archmage-streamer archmage-transcending-through-regression artifact-devouring-player assassin-de-aru-ore-no-sutetasu-ga-yuusha-yori-mo-akiraka-ni-tsuyoi assassination-classroom assassins-creed-the-forgotten-temple aura-of-a-genius-actor auto-hunting-with-my-clones avenger-of-mystical-eyes-blood-parasite awakening-the-purple-thunder-at-the-beginning bad-born-blood barbarians-adventure-in-a-fantasy-world battle-slime be-the-actor become-a-god-from-water-monkey become-the-strongest-hero-through-the-cheat-system becoming-the-swordmaster-rank-young-lord-of-the-sichuan-tang-family behind-the-laughter-of-the-surviving-princess behold-the-perfect-villainess beneath-the-ladys-mask bizarre-restaurant black-haze-2025 black-killer-whale-baby blade-of-retribution bleach blue-archive-blue-life bones boss-in-school bow-down chairman-who-wants-to-live-a-life-of-leisure children-of-the-rune chongsheng-hui-dao-1983-dang-fuweng chronicles-of-heavenly-demon chronicles-of-the-demon-faction chronicles-of-the-lazy-sovereign chronicles-of-the-martial-gods-return chu-chen-the-trash-son-in-law city-god-level-grandmaster citys-strongest-god-of-war civil-servant-hunters-s-class-resignation-log clever-cleaning-life-of-the-returned-genius-hunter climbing-the-tower-that-even-the-regressor-couldnt concept-grasping-magic-genius crazy-leveling-system crimson-reset damn-demonic-swords damn-reincarnation dao-of-the-bizarre-immortal death-king-karnak debuff-master demonic-evolution descent-of-the-phoenix descent-of-the-predecessor destiny-divine-path devil-returns-to-school-days disastrous-necromancer doctors-rebirth doomsday-sword-god dragon-king-order dragon-lady drug-eating-genius-mage duke-pendragon-master-of-the-white-dragon dukedoms-legendary-prodigy dungeon-gourmet echoes-of-the-reverse-planet emperor-of-solo-play emperor-of-steel eternal-saint even-the-almighty-is-a-first-time-dad expelled-hero-is-too-strong f-class-destiny-hunter fist-of-the-north-star for-the-musical-genius foreigner-on-the-periphery forging-an-industrial-empire-in-a-magical-world formless-form from-goblin-to-goblin-god full-time-awakening full-time-swordsman genesis-of-the-battle-god genius-archers-streaming genius-corpse-collecting-warrior genius-of-the-unique-lineage ghostly-soul giselle-the-unbreakable god-level-assassin-i-am-the-shadow goddess-of-abundance-and-the-genius-rogue-apostle gods-gambit han-dae-sung-that-returned-from-hell hand-over-the-money hard-carry-support heavenly-demon-goes-to-high-school heavenly-demon-wants-to-be-a-chef heavenly-inquisition-sword heir-of-mythical-heroes helmut-the-forsaken-child hidden-class-gravity-user high-class high-martial-arts-sweeping-through-three-thousand holy-emperors-grandson-is-a-necromancer how-the-pro-in-his-past-life-sucks-the-sweet-honey how-to-retire-as-a-disaster-necromancer how-to-survive-as-a-terminally-ill-dragon how-to-survive-restructuring hundreds-of-invincible-strikes hunter-worlds-gardener i-am-drako-majstor i-am-the-shadow-reverend i-am-the-strongest-awakeners-recognized-by-all-of-the-worlds-cheat i-am-the-strongest-boss i-am-unbeatable i-became-a-cheat-level-skill-thief i-became-a-renowned-familys-sword-prodigy i-became-a-wizard-in-a-medieval-fantasy-world i-became-the-childhood-friend-of-the-middle-boss i-became-the-genius-bastard-of-a-noble-dark-clan i-became-the-king-by-scavenging i-became-the-rogue-first-prince i-became-the-stepmother-of-an-irrevocable-dark-family i-became-the-successor-of-the-martial-god i-became-the-youngest-prince-in-the-novel i-become-a-legendary-arch-mage-by-reading-a-book i-can-change-the-timeline-of-everything i-can-evolve-everything i-cleared-999-floors-in-advance-all-people-scramble-for-the-tower i-created-a-salvation-organization i-created-an-urban-legend i-grabbed-the-tyrants-heart i-have-a-sword-that-can-cut-heaven-and-earth i-have-become-a-time-limited-knight i-have-hundreds-of-millions-of-years-of-cultivation i-have-million-skill-points i-kill-to-be-god i-learn-to-kill-gods-in-an-asylum i-levelled-up-by-becoming-an-influencer i-obtained-a-mythic-item i-owe-a-billion-dollars-and-i-am-forced-to-become-a-worker-for-an i-picked-a-hammer-to-save-the-world i-play-the-horror-world-as-a-simulation-game i-regressed-as-the-duke i-reincarnated-as-a-legendary-surgeon i-reincarnated-as-the-crazed-heir i-rely-on-ocd-to-become-the-king i-returned-as-an-fff-class-witch-doctor i-robbed-the-storehouse-of-the-god i-stole-the-number-one-rankers-soul i-swallowed-the-heavenly-demon i-took-over-the-god-of-death-and-counterattacked-to-become-the-king i-transform-into-a-demon-and-become-a-world-destroying-beast i-used-to-be-a-boss i-was-immediately-mistaken-for-a-monster-genius-actor i-was-reincarnated-as-the-third-son-of-a-duke ill-be-taking-a-break-for-personal-reasons im-an-ex-class-hunter im-living-with-my-mother-in-law im-not-a-regressor in-a-world-where-levels-rule infinite-evolution-from-zero infinite-mage insanely-talented-player internal-devils investors-who-see-the-future irasshaimase-shuumatsu-sekai jiang-xiao-yu jujutsu-kaisen-modulo jungle-master juvenile-prison kaiju-no-8 kill-the-dragon killer-peter kimetsu-no-yaiba king-of-violence koroshi-to-uso-no-marriage legendary-blacksmiths-vengeance legendary-youngest-son-of-the-marquis-house level-1-player level-up-doctor level-up-with-skills leveling-up-by-killing-gods leveling-with-the-gods light-of-arad-forerunner limit-breaker logging-out-is-too-hard lookism lord-of-the-martial-arts-library losing-money-to-be-a-tycoon magic-academy-survival-guide magic-emperor magic-level-99990000-all-attribute-great-sage magic-lord mashle-magic-and-muscles maxed-strength-necromancer mechanic-slayer mercenary-enrollment monopolizing-all-opportunities moon-slayer-im-the-boss-in-magic-moon mount-hua-sects-genius-phantom-swordsman mr-devourer-please-act-like-a-final-boss murim-login murim-psychopath my-exclusive-tower-guide my-passive-skills-are-invincible my-simulated-path-to-immortality myst-might-mayhem nano-machine nation-class-dungeon-architect national-tax-service-thug necromancer-academys-genius-summoner necromancer-king-of-the-scourge necromancers-evolutionary-traits noble-lady-reformation-guide omniscient-reader one-piece only-i-have-an-ex-grade-summon overgeared-remake pay-to-win-martial-god pick-me-up-infinite-gacha player-of-a-fallen-noble-family player-who-returned-10-000-years-later raising-the-princess-to-overcome-death raising-villains-the-right-way reaper-of-the-drifting-moon rebirth-of-the-divine-demon reborn-on-the-demonic-cult-battlefield regressed-genius-creates-mythic-items regressing-as-the-reincarnated-bastard-of-the-sword-clan regressing-with-the-kings-power regression-of-the-yong-clan-heir regressor-of-the-fallen-family reincarnated-as-a-genius-prodigy-of-a-prestigious-family reincarnated-escort-warrior reincarnation-of-the-hero-partys-grand-mage reincarnation-of-the-martial-god reincarnation-of-the-strongest-sword-god reincarnation-of-the-suicidal-battle-god reincarnation-of-the-sword-master reincarnation-path-of-the-underworld-king reincarnator reincarnators-stream restart-the-regressed-players-ultimate-legend return-of-the-adopted-child-in-a-world-of-bloodline-supremacy return-of-the-apocalypse-class-death-knight return-of-the-flowery-mountain-sect return-of-the-frozen-player return-of-the-sss-class-ranker rise-of-the-limitless-necromancer s-class-hunter-heals-with-monsters saikyou-yuusha-party-ha-ai-ga-shiritai sandmancer-of-the-scorched-desert saving-the-doomed-idols-with-my-touch secretly-more-powerful-than-the-hero seoul-stations-necromancer shadows-resurgence shiryoku-kensa solo-farming-in-the-tower solo-leveling solo-leveling-ragnarok solo-resurrection sovereign-of-the-infinite-clones special-civil-servant sss-class-suicide-hunter sss-level-saint-knight-who-transcends-common-sense standard-of-reincarnation start-with-trillions-of-coins starting-the-villainess-life-with-0-gold starting-with-13-hidden-traits steel-eating-player subscribed-to-the-transcendental-channels surviving-the-game-as-a-barbarian swordmanship-veterans-game-stream swordmasters-youngest-son talent-reaper tales-of-a-shinning-sword the-academys-weapon-replicator the-apocalypse-needs-a-pro the-beginner-formerly-ranked-number-one-in-the-world the-beginning-after-the-end the-boundless-necromancer the-chairman-of-pharmaceutical-company-is-a-poison-king the-constellations-are-my-disciples the-cooking-wizard the-counts-youngest-son-is-a-player the-crazy-genius-composer-returns the-crazy-villain-regains-his-sanity the-dark-mages-return-to-enlistment the-dark-magician-transmigrates-after-66666-years the-dark-swordsman-returns the-delusional-hunter-in-a-another-world the-demon-slayers-restaurant the-demonic-cult-instructor-returns the-divine-demons-grand-ascension the-eldest-son-of-the-marquis-house-is-a-martial-artist the-emperors-sword the-end-of-the-world-war the-evil-ring the-executioner the-fallen-house-of-ardan the-final-boss-became-a-player the-flower-with-a-sword the-former-mercenarys-life-as-a-prosecutor the-former-supreme the-genius-assassin-who-takes-it-all the-genius-blacksmiths-game the-god-slaying-copycat the-heavenly-demon-cant-live-a-normal-life the-heavenly-demon-wants-a-quiet-life the-heavenly-demon-wrecks-the-tower the-heavenly-demons-descendant the-hero-became-the-dukes-eldest-son the-hero-cannot-rest the-hero-returns the-hunter-lives-in-a-rented-apartment the-illegitimate-who-devours-weapons the-indomitable-martial-king the-joseon-prince-went-to-america-and-didnt-return the-knight-king-who-returned-with-a-god the-last-adventurer the-last-cultivator the-last-human the-lazy-prince-becomes-a-genius the-legendary-hero-is-an-academy-honors-student the-lord-who-levels-up-by-devouring the-mad-dog-of-the-dukes-estate the-magic-towers-problem-child the-martial-genius-who-remembers-everything the-martial-god-who-regressed-back-to-level-2 the-max-level-player-100th-regression the-mighty-teacher-is-a-roleplayer the-money-keeps-piling-up-even-if-i-spend-it the-most-amazing-doctor the-mysterious-worlds-greatest-martial-artist-little-prince the-nebulas-civilization the-newbie-is-too-strong the-novels-extra-remake the-painter-who-draws-dungeons the-player-hides-his-past the-poison-master-of-sacheon-tang-clan the-priest-of-corruption the-ranker-who-just-wants-to-retire the-reason-why-i-quit-demon-king the-reborn-ranker-chronicles the-regressed-extra-becomes-a-genius the-regressed-mercenarys-machinations the-regressed-son-of-a-duke-is-an-assassin the-regressor-makes-everything the-reincarnated-assassin-is-a-genius-swordsman the-return-of-apocalypses-tyrant the-return-of-namgungs-granddaughter the-return-of-the-disaster-class-hero the-return-of-the-mythical-archmage the-return-of-the-scorned-genius the-return-of-the-unrivaled-genius-ranker the-returnees-hidden-strategy-stream the-scholar-warrior the-shepherd-wizard the-story-of-a-low-rank-soldier-becoming-a-monarch the-strongest-assassin-gets-transferred-to-another-world-with-his the-strongest-chef-in-another-world the-strongest-sword-saint-reincarnated-into-a-prestigious-magic-family the-supreme-demonic-sword the-sword-eating-swordmaster the-sword-emperor-who-surpasses-his-previous-life the-sword-god-from-a-ruined-world the-swordmaster-who-travels-through-time the-swordsmanship-instructor-at-the-academy the-ten-thousand-clans-invasion-guardian-of-the-rear the-third-generation-chaebol-who-takes-it-all the-third-prince-of-the-fallen-kingdom-has-regressed the-top-rankers-aspiring-writer-life-manual the-tutorial-is-too-hard the-tutorial-tower-of-the-advanced-player the-twin-swords-of-the-sima-clan the-villain-wants-to-live-one-more-day the-villains-match-is-too-perfect the-wandering-knights-survival-manual the-world-after-the-end the-world-class-extras-walkthrough the-worlds-best-engineer the-young-lady-is-a-royal-chef third-rate-martial-family-becomes-the-best-under-heaven this-game-is-too-realistic to-hell-with-being-a-saint-im-a-doctor to-hell-with-being-heir-im-going-to-heal tomb-raider-king trait-hoarder transcendence-due-to-a-system-error transcension-academy trash-of-a-dark-fantasy trash-of-the-counts-family uma-musume-cinderella-gray unparalleled-in-the-online-gaming-world vampires-alchemy voidman warrior-of-the-heart-sword watashi-no-arika what-a-bountiful-harvest-demon-lord whats-our-hero-doing worlds-greatest-senior-disciple worlds-strongest-straight-punch worn-and-torn-newbie worthless-regression your-talent-is-mine yuusha-party-o-oida-sareta-kiyou-binbou zero-0-transcending-the-future-with-space-time-magic", "hidden": "30-years-since-the-prologue a-rank-party-wo-ridatsu-shita-ore-wa-moto-oshiego-tachi-to-meikyuu a-thought-of-freedom a-villains-will-to-survive after-signing-for-90-000-years-the-former-taoist-monk-wants-to-cut against-the-gods as-an-immortal-i-only-practice-forbidden-arts aura-recovery-i-get-a-new-skill-everyday baek-xx banished-disciples-counterattack berserk berserk-of-gluttony chainsaw-man childhood-friend-complex childhood-friend-of-the-zenith demon-emperor devious-son-of-heaven doomsday-for-all-me-virus-monarch drawing-saikyou-mangaka-wa-oekaki-skill-de-isekai-musou-suru dungeon-defense emperor-of-kings emperor-qin-returns-in-the-modern-city fated-to-be-loved-by-villains gacha-girl-next-door henkyou-no-yakushi-miyako-de-s-rank-boukensha-to-naru i-am-the-fated-villain i-became-the-buddha-emperor-in-the-demon-sect i-killed-an-academy-player i-pick-up-trash-in-the-apocalypse i-quit-the-heros-party i-took-over-the-demonic-sect-master ill-be-a-villain-in-this-life im-a-hero-but-the-heroines-are-trying-to-kill-me im-stuck-on-the-same-day-for-a-thousand-years jujutsu-kaisen juvenile-offender kage-no-jitsuryokusha-ni-naritakute kagurabachi kichiku-eiyuu-savage-hero kidnapped-dragons magic-academys-genius-blinker manager-kim maou-reijou-no-kyouiku-gakari mato-seihei-no-slave max-level-player my-disciples-cultivate-while-i-slack-off my-gift-lvl-9999-unlimited-gacha my-healing-skill-can-copy-anything-so-i-conquered-the-abyss ode-of-the-brave overlord-of-insects pig-slayer revenge-of-the-iron-blooded-sword-hound sakamoto-days solo-max-level-newbie star-embracing-swordmaster terminally-ill-genius-dark-knight the-extras-academy-survival-guide the-fox-eyed-villain-of-the-demon-academy the-genius-professor-wants-an-easy-life the-max-level-hero-has-returned the-prodigal-taoist-son the-tyrant-girl-neros-rebellion the-unexpectedly-strong-knight-in-the-elfs-arena the-villain-master-and-invincible-disciple the-villainess-tames-the-beast the-youngest-son-of-the-eunhae-sangdan toriko tozaki-san-wa-boku-ni-dake-tsumetai valhalla-saga"};
  // SNAPSHOT-END
  const SNAPSHOT_CLEAN = new Set(SNAPSHOT.clean.split(" ").filter(Boolean));
  const SNAPSHOT_HIDDEN = new Set(SNAPSHOT.hidden.split(" ").filter(Boolean));

  const handlers = { searchResults, extractDetails, extractChapters, extractImages, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
