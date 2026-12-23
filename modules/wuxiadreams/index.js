"use strict";

// Wuxia Dreams (wuxiadreams.com): free web novels, plain server-rendered HTML.
//
// ADULT CONTENT. The site mixes adult and mature novels in with the rest and
// its listing cards carry no genres. This module is fail-closed:
//   * a reviewed snapshot (bottom of this file) lists titles verified clean
//     (listed at once) and titles hidden (adult/mature tags, adult wording in
//     the title or summary, or unreadable);
//   * a title in neither set is checked live against its own page (at most
//     SITE.maxLiveChecks per call) and hidden if it cannot be checked;
//   * details, chapters and chapter text never trust the snapshot's "clean"
//     list: they re-read the title page and refuse hidden or flagged titles.
// A title page shows only some of a novel's tags, so the hidden list was built
// from the site's own tag listings (Mature, Harem, Ecchi, ...) plus the title
// and summary text, and any such tag or wording found live is refused as well.

(() => {
  const SITE = {
    name: "Wuxia Dreams",
    baseURL: "https://wuxiadreams.com",
    // Hosts accepted for pages and covers (must match manifest allowedHosts).
    hosts: ["wuxiadreams.com", "www.wuxiadreams.com", "cdn.wuxiadreams.com"],
    pageSize: 20,
    // Chapters per page of a title's chapter list.
    chapterPageSize: 100,
    maxExtraPages: 3,
    // Reading every list page of a very long novel at one request per second
    // would outlast the app timeout: the first maxChapterPages pages and the
    // last page are read, and at most maxExtraPages more are read to locate
    // gaps in the numbering; everything else is derived (see loadChapters).
    maxChapterPages: 8,
    minRequestSpacing: 1000,
    maxLiveChecks: 5,
    feeds: {
      latest: { title: "Latest Updates", sort: "update" },
      top: { title: "Highest Rated", sort: "score" },
    },
    blockedTags: [
      "mature", "ecchi", "loli", "harem", "harem-seeking-protagonist", "polygamy", "rape", "pregnancy",
      "first-time-intercourse", "boys-love", "sister-complex", "gender-bender", "student-teacher-relationship",
      "hypnotism", "age-gap", "adult", "smut", "erotica", "nsfw", "porn", "hentai", "yaoi", "yuri", "shotacon",
      "lolicon", "r-18", "r18", "sexual-content", "sex-slave", "incest", "sexual-abuse", "sexual-violence",
      "eroge", "lemon", "bdsm", "futanari", "netorare", "cuckold",
    ],
  };

  const DEFAULT_HEADERS = {
    Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: `${SITE.baseURL}/`,
  };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_TEXT_BYTES = 4 * 1024 * 1024;
  const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,199}$/;

  // Adult or sexual wording in a title or summary. Deliberately broad: a false
  // positive only hides a novel, a false negative would leak adult content.
  const ADULT_WORDS = /\b(?:sex|sexy|sexual|sexually|sexless|erotic|erotica|eroge|porn|porno|pornographic|hentai|ecchi|lewd|nsfw|smut|lust|lustful|orgasm|orgasms|aphrodisiac|seduce|seduces|seduced|seducing|seduction|seductive|seductress|concubines|harem|rape|raped|raping|rapist|incest|incestuous|molest|molested|molestation|fetish|bdsm|bondage|kink|kinky|slut|slutty|whore|nude|naked|nudity|virgin|virginity|deflower|deflowered|deflowering|breast|breasts|boob|boobs|nipple|nipples|genitals|genitalia|cum|18\+|r-?18|adult[-\s]content|mature[-\s]content|dual\s+cultivation|double\s+cultivation|bedroom|bed|beds|concubine|pheromone|pheromones|omegaverse|omega|intimate\s+scenes?|steamy|spicy|loli|lolicon|shota|shotacon|futanari|netorare|cuckold|yaoi|yuri|pregnan(?:t|cy)|mistresses|mistress|paramour|courtesan|brothel|prostitute|prostitution|escort|stripper|onsen|panties|lingerie|underwear|bikini|massage|aroused|arousal|horny|moan|moans|moaning|licking|groping|fondle|fondled|fondling|caress|caresses|caressed)\b/i;

  const verdicts = new Map();
  const responseCache = new Map();
  const chapterCache = new Map();
  const chapterLoads = new Map();
  const MAX_CACHED_RESPONSES = 24;
  let nextRequestAt = 0;

  // --- helpers ----------------------------------------------------------------

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', rsquo: "\u2019", lsquo: "\u2018", ldquo: "\u201c", rdquo: "\u201d", hellip: "\u2026", mdash: "\u2014", ndash: "\u2013" };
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
      .replace(/[ \t\u00a0]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }

  function attribute(tag, name) {
    const match = String(tag || "").match(new RegExp(`\\b${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, "i"));
    return match ? decodeEntities(match[2].trim()) : "";
  }

  function siteHost(hostname) {
    return SITE.hosts.includes(String(hostname || "").toLowerCase());
  }

  function decodeURIComponentSafe(value) {
    try { return decodeURIComponent(value); } catch (_) { return value; }
  }

  // Strict RFC 3986: percent-encode everything outside the unreserved set.
  function strictURL(url) {
    const path = url.pathname.split("/").map((part) => encodeURIComponent(decodeURIComponentSafe(part))).join("/");
    const query = url.search
      ? `?${url.search.slice(1).split("&").map((pair) => pair.split("=").map((part) => encodeURIComponent(decodeURIComponentSafe(part))).join("=")).join("&")}`
      : "";
    return `${url.protocol}//${url.host}${path}${query}`;
  }

  function absoluteURL(value) {
    const input = String(value || "").trim();
    if (!input) return "";
    try {
      const url = new URL(input, `${SITE.baseURL}/`);
      if (url.protocol !== "https:" || !siteHost(url.hostname)) return "";
      return strictURL(url);
    } catch (_) {
      return "";
    }
  }

  function normalizeSlug(value) {
    const input = String(value || "").trim();
    const match = input.match(/^(?:https:\/\/(?:www\.)?wuxiadreams\.com)?\/?novel\/([a-z0-9][a-z0-9-]{0,199})\/?(?:[?#].*)?$/i);
    const slug = (match ? match[1] : input.replace(/^\/+|\/+$/g, "")).toLowerCase();
    if (!SLUG_PATTERN.test(slug)) throw new Error(`Invalid ${SITE.name} novel identifier.`);
    return slug;
  }

  function chapterReference(value) {
    const input = String(value || "").trim();
    const match = input.match(/^(?:https:\/\/(?:www\.)?wuxiadreams\.com)?\/?novel\/([a-z0-9][a-z0-9-]{0,199})\/chapter-([0-9]{1,6})\/?$/i)
      || input.match(/^([a-z0-9][a-z0-9-]{0,199})-chapter-([0-9]{1,6})$/i);
    if (!match) throw new Error(`Invalid ${SITE.name} chapter identifier.`);
    const number = Number(match[2]);
    if (!Number.isInteger(number) || number < 1) throw new Error(`Invalid ${SITE.name} chapter identifier.`);
    return { slug: match[1].toLowerCase(), number };
  }

  function isChallengePage(body) {
    const page = String(body || "");
    const head = page.match(/<head\b[\s\S]*?<\/head>/i)?.[0] || page.slice(0, 16 * 1024);
    return /<title\b[^>]*>[\s\S]*?(?:just a moment|attention required|checking your browser|access denied)/i.test(head)
      || /cf-chl-|cf-turnstile|challenge-platform|verify you are human/i.test(head);
  }

  async function responseText(response) {
    if (!response) return "";
    if (typeof response.text === "function") {
      const body = await response.text();
      if (typeof body === "string") return body;
    }
    return typeof response.body === "string" ? response.body : "";
  }

  async function waitForRequestSlot() {
    const now = Date.now();
    const delay = Math.max(0, nextRequestAt - now);
    nextRequestAt = Math.max(nextRequestAt, now) + SITE.minRequestSpacing;
    if (delay > 0) await sleep(delay);
  }

  function cacheResponse(url, body) {
    if (responseCache.has(url)) responseCache.delete(url);
    responseCache.set(url, body);
    while (responseCache.size > MAX_CACHED_RESPONSES) responseCache.delete(responseCache.keys().next().value);
  }

  async function request(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${SITE.name} requires the fetchv2 bridge.`);
    const target = new URL(url);
    if (target.protocol !== "https:" || !siteHost(target.hostname)) throw new Error(`${SITE.name} request left the allowed hosts.`);
    if (options.cacheable !== false && responseCache.has(url)) return responseCache.get(url);
    let lastError = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      if (attempt > 1) await sleep(1500);
      try {
        await waitForRequestSlot();
        const response = await globalThis.fetchv2(url, { ...DEFAULT_HEADERS }, "GET", null, {
          followRedirects: true,
          maxBytesHint: options.maxBytesHint || 2 * 1024 * 1024,
          responseClass: "html",
        });
        const status = Number(response && response.status);
        if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
          lastError = new Error(`${SITE.name} request failed with HTTP ${status || "error"}.`);
          lastError.status = status;
          if (!RETRYABLE_STATUS.has(status)) break;
          continue;
        }
        if (response.bodyDropped) throw new Error(`${SITE.name} response exceeded the app size limit.`);
        const body = await responseText(response);
        if (!body || !body.trim()) throw new Error(`${SITE.name} returned an empty response.`);
        if (isChallengePage(body)) throw new Error(`${SITE.name} requires browser verification.`);
        if (options.cacheable !== false) cacheResponse(url, body);
        return body;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
      }
    }
    throw lastError || new Error(`${SITE.name} request failed.`);
  }

  // --- content gate -----------------------------------------------------------

  function hasAdultWords(text) {
    return ADULT_WORDS.test(String(text || "").replace(/[\u2018\u2019]/g, "'"));
  }

  function titleFromHeading(html) {
    return stripHTML(String(html || "").match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]);
  }

  function synopsisFrom(html) {
    const text = String(html || "");
    const start = text.search(/>\s*Synopsis\s*<\/h3>/i);
    if (start < 0) return "";
    const region = text.slice(start, start + 20000);
    const body = region.match(/<div\b[^>]*class=(["'])[^"']*\bprose\b[^"']*\1[^>]*>\s*<div>([\s\S]*?)<\/div>\s*<\/div>/i)?.[2];
    return body ? stripHTML(body) : "";
  }

  // The tag and genre links live in the sidebar's "Information" block.
  function headerRegion(html) {
    const text = String(html || "");
    const start = text.search(/>\s*Information\s*<\/h3>/i);
    if (start < 0) return "";
    const region = text.slice(start + 1, start + 12000);
    const end = region.search(/<h3\b/i);
    return end > 0 ? region.slice(0, end) : region;
  }

  // Tags and genres listed on a title page.
  function tagsFrom(html) {
    const tags = new Set();
    for (const match of headerRegion(html).matchAll(/href=(["'])\/(?:tag|genre)\/([a-z0-9-]+)(?:\?[^"']*)?\1/gi)) tags.add(match[2].toLowerCase());
    return [...tags];
  }

  function genreNamesFrom(html) {
    const names = [];
    for (const match of headerRegion(html).matchAll(/<a\b[^>]*href=(["'])\/(?:tag|genre)\/[a-z0-9-]+(?:\?[^"']*)?\1[^>]*>([\s\S]*?)<\/a>/gi)) {
      const name = stripHTML(match[2]);
      if (name && !names.includes(name)) names.push(name);
    }
    return names;
  }

  // Throws unless a title page is readable, has its own tag list and summary,
  // carries no blocked tag and no adult wording. Fail-closed: a page that
  // cannot be read as a title page is refused.
  function checkTitlePage(html, slug) {
    const title = titleFromHeading(html);
    if (!title) throw new Error(`${SITE.name} title page could not be read; the title is not available.`);
    const canonical = attribute(String(html).match(/<link\b[^>]*rel=(["'])canonical\1[^>]*>/i)?.[0], "href");
    if (canonical && !new RegExp(`/novel/${slug}/?$`, "i").test(canonical)) throw new Error(`${SITE.name} title page does not match the requested novel.`);
    const tags = tagsFrom(html);
    const blocked = tags.find((tag) => SITE.blockedTags.includes(tag));
    if (blocked) throw new Error(`${SITE.name} title is tagged "${blocked}" and is not available in this module (adult/mature content is excluded).`);
    if (!tags.length) throw new Error(`${SITE.name} title has no readable tag list and is not available in this module.`);
    const synopsis = synopsisFrom(html);
    if (!synopsis) throw new Error(`${SITE.name} title has no readable summary and is not available in this module.`);
    if (hasAdultWords(`${title}\n${slug.replace(/-/g, " ")}\n${synopsis}`)) {
      throw new Error(`${SITE.name} title contains an explicit word in its title or summary and is not available in this module.`);
    }
    return { title, tags, synopsis };
  }

  function rememberVerdict(slug, allowed) {
    verdicts.set(slug, allowed);
    while (verdicts.size > 400) verdicts.delete(verdicts.keys().next().value);
  }

  async function loadTitlePage(slug) {
    if (SNAPSHOT_HIDDEN.has(slug)) throw new Error(`${SITE.name} title is not available in this module (adult/mature content is excluded).`);
    const html = await request(`${SITE.baseURL}/novel/${slug}`);
    try {
      checkTitlePage(html, slug);
    } catch (error) {
      if (/tagged|explicit word/i.test(String(error && error.message))) rememberVerdict(slug, false);
      throw error;
    }
    rememberVerdict(slug, true);
    return html;
  }

  async function titleIsAllowed(slug) {
    if (verdicts.has(slug)) return verdicts.get(slug);
    try {
      const html = await request(`${SITE.baseURL}/novel/${slug}`);
      checkTitlePage(html, slug);
      rememberVerdict(slug, true);
      return true;
    } catch (_) {
      rememberVerdict(slug, false);
      return false;
    }
  }

  // Listing cards carry no tags. Titles in the snapshot's hidden set are
  // dropped, titles in its clean set are kept, every other title is checked
  // against its own page (budget shared by the whole call) or hidden.
  async function filterAllowed(items, budget) {
    const kept = [];
    for (const item of items) {
      const slug = item.id;
      if (hasAdultWords(`${item.title} ${slug.replace(/-/g, " ")}`)) continue;
      if (SNAPSHOT_HIDDEN.has(slug) || SNAPSHOT_UNREADABLE.has(slug)) continue;
      if (verdicts.has(slug)) {
        if (verdicts.get(slug)) kept.push(item);
        continue;
      }
      if (SNAPSHOT_CLEAN.has(slug)) { kept.push(item); continue; }
      if (budget.checks >= SITE.maxLiveChecks) continue;
      budget.checks += 1;
      if (await titleIsAllowed(slug)) kept.push(item);
    }
    return kept;
  }

  // --- listings ----------------------------------------------------------------

  function makeItem(slug, title, image) {
    if (!SLUG_PATTERN.test(slug)) return null;
    const name = stripHTML(title);
    if (!name) return null;
    return { id: slug, href: `${SITE.baseURL}/novel/${slug}`, title: name, image: absoluteURL(image) };
  }

  function parseListing(html) {
    const text = String(html || "");
    const items = [];
    const seen = new Set();
    for (const match of text.matchAll(/<a\b[^>]*href=(["'])\/novel\/([a-z0-9-]+)\1[^>]*>([\s\S]*?)<\/a>/gi)) {
      const slug = match[2].toLowerCase();
      if (seen.has(slug)) continue;
      const card = match[3];
      const heading = card.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i)?.[1];
      if (!heading) continue;
      const imageTag = card.match(/<img\b[^>]*>/i)?.[0] || "";
      const item = makeItem(slug, heading, attribute(imageTag, "src"));
      if (!item) continue;
      const chapters = card.match(/([0-9][0-9,]*)\s+Chapters?/i)?.[1];
      if (chapters) item.chapterCount = Number(chapters.replace(/,/g, ""));
      // Some titles are listed with nothing to read ("0 Chapters"): skip them.
      if (item.chapterCount === 0) continue;
      seen.add(slug);
      items.push(item);
    }
    const range = text.match(/Showing\s+([0-9,]+)\s*-\s*([0-9,]+)\s+of\s+([0-9,]+)\s+novels/i);
    const hasMore = range ? Number(range[2].replace(/,/g, "")) < Number(range[3].replace(/,/g, "")) : false;
    return { items, hasMore };
  }

  async function listingPage(query, page, budget) {
    const params = [];
    if (query.q) params.push(`q=${encodeURIComponent(query.q)}`);
    if (query.sort) params.push(`sort=${encodeURIComponent(query.sort)}`);
    if (page > 1) params.push(`page=${page}`);
    const html = await request(`${SITE.baseURL}/novels${params.length ? `?${params.join("&")}` : ""}`);
    const parsed = parseListing(html);
    // A listing page always names itself; anything else is not a listing.
    if (!parsed.items.length && !/>\s*All Novels\s*</i.test(html)) throw new Error(`${SITE.name} listing could not be read.`);
    return { items: await filterAllowed(parsed.items, budget), hasMore: parsed.hasMore, page };
  }

  async function searchResults(query, page = 1) {
    const text = String(query || "").trim();
    const requested = Math.max(1, Math.min(200, Number(page) || 1));
    const budget = { checks: 0 };
    if (text.startsWith("__feed:")) {
      const feed = SITE.feeds[text.slice(7)] || SITE.feeds.latest;
      return listingPage({ sort: feed.sort }, requested, budget);
    }
    if (!text) return listingPage({ sort: SITE.feeds.latest.sort }, requested, budget);
    if (hasAdultWords(text)) return { items: [], hasMore: false, page: requested };
    return listingPage({ q: text.slice(0, 120) }, requested, budget);
  }

  async function discoveryHome() {
    const budget = { checks: 0 };
    const sections = [];
    for (const [id, feed] of Object.entries(SITE.feeds)) {
      const result = await listingPage({ sort: feed.sort }, 1, budget);
      sections.push({ id, title: feed.title, items: result.items });
    }
    return { sections };
  }

  async function discoveryFeed(feedID, page = 1) {
    const requested = String(feedID || "").toLowerCase();
    const feed = SITE.feeds[requested] ? requested : "latest";
    return searchResults(`__feed:${feed}`, page);
  }

  // --- details, chapters, text -------------------------------------------------

  async function extractDetails(id) {
    const slug = normalizeSlug(id);
    const html = await loadTitlePage(slug);
    const image = attribute(html.match(/<meta\b[^>]*property=(["'])og:image\1[^>]*>/i)?.[0], "content");
    const count = Number((html.match(/>\s*Chapters\s*<\/span>\s*<span\b[^>]*>\s*([0-9,]+)/i)?.[1] || "").replace(/,/g, ""));
    const details = {
      id: slug,
      href: `${SITE.baseURL}/novel/${slug}`,
      title: titleFromHeading(html),
      author: stripHTML(html.match(/Author:\s*<\/span>\s*<a\b[^>]*>\s*<span>([\s\S]*?)<\/span>/i)?.[1]),
      status: stripHTML(html.match(/>\s*Status\s*<\/span>\s*<span\b[^>]*>([\s\S]*?)<\/span>/i)?.[1]).toLowerCase(),
      image: absoluteURL(image),
      description: synopsisFrom(html),
      genres: genreNamesFrom(html),
    };
    if (Number.isFinite(count) && count > 0) details.chapterCount = count;
    return details;
  }

  function parseChapters(html, slug) {
    const chapters = [];
    const text = String(html || "");
    const start = text.search(/>\s*Chapters\s*<\/h3>/i);
    const region = start >= 0 ? text.slice(start) : text;
    for (const match of region.matchAll(/<a\b[^>]*href=(["'])\/novel\/([a-z0-9-]+)\/chapter-([0-9]{1,6})\/?\1[^>]*>([\s\S]*?)<\/a>/gi)) {
      if (match[2].toLowerCase() !== slug) continue;
      const number = Number(match[3]);
      const label = stripHTML(match[4].match(/<span\b[^>]*>([\s\S]*?)<\/span>/i)?.[1]);
      const date = (match[4].match(/<span>\s*([A-Z][a-z]{2} [0-9]{1,2}, [0-9]{4})\s*<\/span>/) || [])[1];
      const chapter = { id: `${slug}-chapter-${number}`, href: `${SITE.baseURL}/novel/${slug}/chapter-${number}`, number, title: label || `Chapter ${number}`, language: "en" };
      if (date) chapter.releaseDate = date;
      chapters.push(chapter);
    }
    return chapters;
  }

  function lastPageNumber(html) {
    const region = String(html || "");
    const pages = [...region.matchAll(/[?&](?:amp;|#38;)?page=([0-9]{1,4})/gi)].map((match) => Number(match[1]));
    return Math.max(1, ...pages.filter((value) => Number.isInteger(value) && value > 0));
  }

  async function extractChapters(id) {
    const slug = normalizeSlug(id);
    if (chapterCache.has(slug)) {
      await loadTitlePageCached(slug);
      return chapterCache.get(slug);
    }
    if (chapterLoads.has(slug)) return chapterLoads.get(slug);
    const load = loadChapters(slug);
    chapterLoads.set(slug, load);
    try {
      const chapters = await load;
      chapterCache.set(slug, chapters);
      if (chapterCache.size > 8) chapterCache.delete(chapterCache.keys().next().value);
      return chapters;
    } finally {
      chapterLoads.delete(slug);
    }
  }

  // Cheap re-check used when the title page was already read for this session.
  async function loadTitlePageCached(slug) {
    if (SNAPSHOT_HIDDEN.has(slug) || verdicts.get(slug) === false) throw new Error(`${SITE.name} title is not available in this module (adult/mature content is excluded).`);
    if (verdicts.get(slug) === true) return;
    await loadTitlePage(slug);
  }

  function derivedChapter(slug, number) {
    return { id: `${slug}-chapter-${number}`, href: `${SITE.baseURL}/novel/${slug}/chapter-${number}`, number, title: `Chapter ${number}`, language: "en" };
  }

  async function loadChapters(slug) {
    const first = await loadTitlePage(slug);
    const listStart = first.search(/>\s*Chapters\s*<\/h3>/i);
    const totalPages = lastPageNumber(listStart >= 0 ? first.slice(listStart) : "");
    const pages = new Map();
    const firstPage = parseChapters(first, slug);
    if (!firstPage.length) throw new Error(`${SITE.name} returned no chapters for this novel.`);
    pages.set(1, firstPage);
    let fetches = 0;
    const loadPage = async (page) => {
      const html = await request(`${SITE.baseURL}/novel/${slug}?page=${page}&sort=asc`, { maxBytesHint: 4 * 1024 * 1024 });
      const chapters = parseChapters(html, slug);
      if (!chapters.length) throw new Error(`${SITE.name} chapter list page ${page} was empty.`);
      pages.set(page, chapters);
      fetches += 1;
    };
    // The site lists 100 chapters per page and its numbering has gaps, so the
    // pages are read in order up to the cap, then the last page; the pages in
    // between are derived exactly when the numbers on both sides leave exactly
    // room for them, otherwise the span is bisected (bounded by maxExtraPages)
    // and any span still unresolved is filled with every number in it.
    const read = Math.min(totalPages, SITE.maxChapterPages);
    for (let page = 2; page <= read; page += 1) await loadPage(page);
    if (totalPages > read) await loadPage(totalPages);
    const derived = new Map();
    const resolve = async (lo, hi) => {
      const count = (hi - lo - 1) * SITE.chapterPageSize;
      if (count <= 0) return;
      const before = pages.get(lo);
      const after = pages.get(hi);
      const from = before[before.length - 1].number;
      const to = after[0].number;
      if (to - from - 1 === count) {
        for (let index = 1; index <= count; index += 1) derived.set(from + index, derivedChapter(slug, from + index));
        return;
      }
      if (to - from - 1 < count) throw new Error(`${SITE.name} chapter list is inconsistent and cannot be derived safely.`);
      if (fetches < SITE.maxChapterPages + SITE.maxExtraPages && hi - lo > 1) {
        const middle = Math.floor((lo + hi) / 2);
        await loadPage(middle);
        await resolve(lo, middle);
        await resolve(middle, hi);
        return;
      }
      // Budget spent: the numbers between the two known chapters all enter the
      // list. The site skips a few numbers (merged chapters), so a handful of
      // these may not exist on the site; opening one reports that clearly.
      for (let number = from + 1; number < to; number += 1) derived.set(number, derivedChapter(slug, number));
    };
    if (totalPages > read) await resolve(read, totalPages);
    const seen = new Set();
    const list = [...pages.values()].flat().concat([...derived.values()])
      .filter((chapter) => !seen.has(chapter.number) && seen.add(chapter.number))
      .sort((left, right) => left.number - right.number);
    return list;
  }

  async function extractText(reference) {
    const { slug, number } = chapterReference(reference);
    // Ownership and safety: a chapter is only served for a title that passes
    // the content gate on its own page, and the chapter page must belong to it.
    await loadTitlePageCached(slug);
    const html = await request(`${SITE.baseURL}/novel/${slug}/chapter-${number}`, { cacheable: false, maxBytesHint: MAX_TEXT_BYTES }).catch((error) => {
      if (error && error.status === 404) throw new Error(`${SITE.name} chapter ${number} does not exist on the site (it skips some chapter numbers).`);
      throw error;
    });
    const canonical = attribute(html.match(/<link\b[^>]*rel=(["'])canonical\1[^>]*>/i)?.[0], "href");
    if (canonical && !new RegExp(`/novel/${slug}/chapter-${number}/?$`, "i").test(canonical)) throw new Error(`${SITE.name} chapter does not belong to the requested novel.`);
    const article = html.match(/<article\b[^>]*class=(["'])[^"']*\bchapter-content-container\b[^"']*\1[^>]*>([\s\S]*?)<\/article>/i)?.[2];
    if (!article) throw new Error(`${SITE.name} chapter text was unavailable.`);
    const paragraphs = [...article.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map((match) => stripHTML(match[1])).filter(Boolean);
    const text = paragraphs.join("\n\n").trim();
    if (!text) throw new Error(`${SITE.name} chapter text was empty.`);
    if (text.length < 600 && /\b(?:this chapter is locked|unlock this chapter|premium chapter|subscribe to read|log ?in to read|sign in to read)\b/i.test(text)) {
      throw new Error(`${SITE.name} chapter is locked.`);
    }
    if (new TextEncoder().encode(text).byteLength > MAX_TEXT_BYTES) throw new Error(`${SITE.name} chapter text exceeds the app size limit.`);
    return { title: titleFromHeading(html) || `Chapter ${number}`, content: text };
  }

  // SNAPSHOT-BEGIN
  // Reviewed 2026-12-22 against the whole catalogue (841 titles): 241 verified clean and readable (title page tags, summary and title checked, at least one chapter); 263 hidden (adult/mature tags on the title page or in the site's Mature, Harem, Ecchi, Loli, Rape, Pregnancy, Boys Love, Gender Bender, Polygamy, Age Gap and similar tag listings, adult wording in the title or summary, or no readable tag list or summary); 337 clean but unreadable (the site lists them with no chapters).
  const SNAPSHOT = {"reviewed":"2026-12-22","clean":"999x-cultivation-system a-crowd-of-evil-spirit-lines-up-to-confess-to-me a-record-of-a-mortal-s-journey-to-immortality a-record-of-a-mortal-s-journey-to-immortality-immortal-realm a-regressor-s-tale-of-cultivation a-sorcerers-journey a-world-worth-protecting abandoned-peasant-woman-farming-with-a-cute-baby adopting-disaster advent-of-the-three-calamities after-awakening-i-conquered-the-whole-world after-transmigrating-into-a-book-i-have-an-entire-family-of-cannon-fodder against-the-current archaic-supremacy archean-eon-art battle-through-the-heavens-rebirth-of-emperor-yan beloved-marriage-in-high-society beware-mr-officer-tread-carefully bewitching-prince-spoils-his-wife-genius-doctor-unscrupulous-consort beyond-the-timescape blood-river blossom born-with-luck case-file-compendium chaotic-objects coiling-dragon dark-magus-returns deep-sea-embers demon-s-diary demons-beside-you divine-martial-tyrant-emperor dont-pick-up-boyfriends-from-the-trash-bin douluo-dalu douluo-dalu-4-ultimate-fighting dragon-god-supreme embers-ad-infinitum endless-dantian eternal-cultivation-of-alchemy eternal-reverence eternal-sacred-king everlasting-dragon-emperor evil-emperors-wild-consort fifteen-days-between-two-capitals fight-for-love first-immortal-of-the-sword from-a-stronghold-npc-to-the-final-boss genetic-ascension genius-club genius-daddy-in-the-city ghostly-masked-prince-xiao-pampering-and-spoiling-the-little-adorable-consort god-level-pet-evolution-system god-rank-upgrade-system god-tier-cultivation-system godly-empress-doctor golden-age-legitimate-fei great-dao-commander great-dream-master great-emperor-myriad guide-to-raising-the-sick-villain heavenly-divine-secrets heavenly-genius heavenly-tyrant-martial-soul hidden-marriage hidden-marriage-a-heaven-sent-billionaire-husband house-dads-literary-life how-dare-you hunter-academy-revenge-of-the-weakest i-alone-level-up i-am-god i-became-a-god-in-a-horror-game i-can-copy-talents i-collect-scrap-in-the-heavenly-court i-just-inherited-the-arcane-emperor-s-legacy i-ll-quit-being-a-god i-m-an-infinite-regressor-but-i-ve-got-stories-to-tell i-m-really-not-the-demon-god-s-lackey i-m-the-king-of-technology i-really-dont-want-to-be-reborn i-really-dont-want-to-sign-a-marriage-agreement-with-the-big-boss i-rely-on-poverty-to-sweep-through-survival-games i-shall-seal-the-heavens immemorial-dragon-elephant-art immemorial-sword-venerable inextinguishable-martial-venerable infinite-mana-in-the-apocalypse invincible-sword-god journey-of-the-fate-destroying-emperor kill-the-sun legend-of-the-cultivation-god let-me-game-in-peace lord-of-mysteries lord-of-mysteries-2-circle-of-inevitability lord-of-the-oasis lord-xue-ying losing-money-to-be-a-tycoon love-in-red-dust madman-of-the-sword martial-arts-master martial-cultivator medical-master miracle-doctor-wild-empress-genius-summoner mo-li my-cellular-prison my-crown-prince-consort-is-a-firecracker my-disciples-are-all-villains my-kung-fu-all-depends-on-picking my-longevity-simulation my-senior-brother-is-too-steady my-senior-brother-is-too-strong my-son-is-a-reborn-villain my-vampire-system my-werewolf-system my-youth-began-with-him myriad-worlds-inventory-box nano-machine night-without-borders nightfall nightwatcher-guardians-of-the-dafeng nine-domain-god-emperor ninth-netherworld-celestial-emperor overlord-love-me-tender paladin-of-the-dead-god perfect-superstar perfect-world primordial-star-scripture princess-consort-is-no-pushover proud-heaven-emperor pursuit-of-jade quick-transmigration-cannon-fodder-s-record-of-counterattacks quick-transmigration-heroine-arrives-woman-rapidly-retreats quick-transmigration-system-male-god-come-here quick-transmigration-targeted-by-the-boss rebirth-bing-hu-chong-sheng rebirth-doctor-girl-young-army-please-let-it-go rebirth-of-the-devouring-emperor reincarnation-of-the-strongest-sword-god reset return-of-the-mount-hua-sect returning-after-10000-years-cultivation reverend-insanity scholar-s-advanced-technological-system scoring-the-sacred-body-of-the-ancients-from-the-get-go seeking-the-flying-sword-path seven-world-martial-god shadow-slave shen-mu shen-yin-wang-zuo shepherding-humanity shrouding-the-heavens sign-in-buddhas-palm sign-in-for-100000-years-please-hurry-up sign-in-from-douluo-dalu since-the-red-moon-appeared solo-farming-in-the-tower soul-land-5-the-rebirth-of-tang-san space-and-rebirth-the-favored-genius-doctor-and-businesswoman special-agents-rebirth-the-almighty-goddess-of-quick-transmigration speed-and-love spirit-realm-walker spirit-sword-venerable spying stargate start-evolutionary-upgrade-from-wild-monster stellar-transformation story-of-kunning-palace super-scholars-japanese-girlfriend supremacy-games supreme-god-emperor supreme-martial-dao supreme-ruler swallowed-star swallowed-star-signing-in-for-30-000-years sword-cleaving-the-nine-heavens sword-god sword-god-in-a-world-of-magic sword-of-daybreaker swordmaster-s-youngest-son the-ancestor-of-physical-cultivation the-author-s-pov the-baby-raising-a-devil the-beginning-after-the-end the-demonic-king-chases-his-wife-the-rebellious-good-for-nothing-miss the-disabled-tyrants-pet-palm-fish the-divine-hunter the-earth-is-online the-female-supporting-character-just-wants-to-live-a-good-life the-first-legendary-beast-master the-grand-secretarys-pampered-wife the-great-ruler the-heavenly-sword-emperor the-idol-group-pet-became-a-final-boss the-innkeeper the-legend-of-futian the-legend-of-the-dragon-king the-legendary-mechanic the-martial-unity the-mightiest-leveling-system the-military-female-soldier-with-unwavering-stubbornness the-path-toward-heaven the-perfect-supreme the-prisoner-of-beauty the-record-of-unusual-creatures the-reincarnated-extra the-runesmith the-sacred-ruins the-sage-who-transcended-samsara the-strongest-sect-of-all-times the-supreme-spirit the-sword-dynasty the-ultimate-sword-king the-ultimate-swordsman the-venerable-swordsman the-world-after-the-fall this-damned-thirst-for-survival this-game-is-too-realistic thriller-trainee throne-of-magical-arcana transcendent-david transmigrating-into-the-male-lead-s-villainess-older-sister transmigration-raising-the-child-of-the-male-lead-boss trash-of-the-count-s-family tribulation-of-myriad-races true-daughter-she-is-the-almighty-boss unparalleled-after-ten-consecutive-draws unrivaled-tang-sect unveil-jadewind void-evolution-system war-god-asura warriors-promise when-destiny-brings-the-demon when-the-doctor-has-a-plug-in whispers-of-fate who-let-him-cultivate-immortality why-do-all-the-male-protagonists-look-at-me-like-that why-should-i-stop-being-a-villain wish-you-all-the-best world-of-immortals world-s-best-martial-artist yu-wu ze-tian-ji zhan-zhao-adventures","hidden":"48-hours-a-day a-depressed-kendo-player-possesses-a-bastard-aristocrat a-random-system-every-day a-villain-s-will-to-survive a-will-eternal abyss-domination academy-s-second-seat advent-of-the-archmage after-the-disabled-god-of-war-became-my-concubine against-the-gods alchemy-emperor-of-the-divine-dao alchemy-master all-round-mid-laner all-the-elders-in-my-sect-are-my-avatars almighty-student almighty-sword-domain ancient-godly-monarch ancient-one apocalypse-i-built-the-infinite-train apocalypse-meltdown apotheosis-ascension-to-godhood ascending-the-heavens-as-an-evil-god asura-pill-god atticus-s-odyssey-reincarnated-into-a-playground banished-disciple-s-counterattack battle-through-the-heavens beauty-and-the-bodyguard beware-of-chicken beyond-the-divine-states blade-of-the-sword-master blood-warlock-succubus-partner-in-the-apocalypse bringing-the-farm-to-live-in-another-world brother-dao-took-the-entertainment-industry-by-storm-fans-beg-me-not-to-kill-anymore challenging-the-immortal-world-with-a-brick chaotic-sword-god childhood-friend-of-the-zenith citadel-for-all-the-only-unit-angel-at-the-start-of-the-game city-of-sin city-s-peerless-immortal-doctor crazy-leveling-system crushing-flags-and-claiming-the-villainess cultivating-immortality-starting-from-childhood-sweethearts cultivation-chat-group cultivation-online cultivation-starting-from-archery daily-life-of-a-villains-mother dan-martial-evil-sovereign days-as-an-escort-in-central-plains death-game-starting-as-a-trickster-pretending-to-be-a-god destined-martial-god devil-s-son-in-law dominating-sword-immortal don-t-hide-from-me dorothy-s-forbidden-grimoire dragon-emperor-martial-god dragon-marked-war-god dragon-prince-yuan dragon-talisman dressed-as-a-shady-villains-marriage-partner dual-cultivation dual-cultivation-god-returns eight-desolate-sword-god emperor-of-the-cosmos emperor-s-domination era-of-universal-evolution eternal-country eternal-heart evil-natured-husband-dont-tease extraordinary-genius fanatic-martial-god fantasy-farm fate-chooses-you fey-evolution-merchant flower-stealing-master full-marks-hidden-marriage-pick-up-a-son-get-a-free-husband game-of-the-world-tree genius-doctor-black-belly-miss god-emperor god-level-demon god-level-farm god-of-war godly-student gospel-of-blood grandmaster-of-demonic-cultivation grasping-evil hacker half-immortal heaven-official-s-blessing heavenly-divine-doctor-abandoned-concubine heavenly-jewel-change heavenly-monarch-of-all-times heimarian-odyssey hidden-dead-ends historys-strongest-husband hold-on-youre-something-else how-to-bring-common-sense-to-xianxia-world humanity-s-great-sage i-am-loaded-with-passive-skills i-am-the-fated-villain i-became-the-legendary-emperor-throughout-the-ages-after-i-started-giving-away-my-territory i-became-the-necromancer-of-the-academy i-became-the-rich-second-generation-villain i-devour-gods i-have-a-cultivation-world i-just-want-to-slack-off-in-cultivation i-like-your-pheromones i-shall-be-everlasting-in-the-world-of-immortals i-should-have-just-died ice-age-apocalypse-i-hoard-billions-of-supplies immortal immortal-and-martial-dual-cultivation imperial-god-emperor infinite-bloodcore insanely-pampered-wife-divine-doctor-fifth-young-miss invincible-divine-dragon-s-cultivation-system invincible-god-of-war invincible-leveling-king joy-of-life keyboard-immortal kidnapped-dragons king-of-gods kingdom-s-bloodline law-of-the-devil legend-of-the-great-sage leveling-up-and-becoming-undefeatable library-of-heaven-s-path little-tyrant-doesn-t-want-to-meet-with-a-bad-end long-live-summons lord-of-the-truth love-and-crown love-beyond-the-grave love-s-ambition mad-god mage-adam married-thrice-to-salted-fish martial-arts-starting-with-horizontal-training-virgin-boy-skill martial-emperor-reborn martial-god-asura martial-god-conqueror martial-god-space martial-inverse martial-peak martial-world mediterranean-hegemon-of-ancient-greece mesmerizing-ghost-doctor millennium-witch monarch-of-evernight murdering-heaven-edge my-elder-sister-is-a-superstar my-house-of-horrors my-iyashikei-game my-three-wives-are-beautiful-vampires my-wife-is-a-beautiful-ceo my-wife-is-a-sword-god naruto-the-wind-calamity night-s-nomenclature nine-star-hegemon-body-arts nine-sun-god-king nine-yang-sword-saint omni-genius omniscient-reader-s-viewpoint otherworldly-evil-monarch overgeared paragon-of-sin peerless-battle-spirit peerless-martial-god perfect-secret-love-the-bad-new-wife-is-a-little-sweet plundering-the-heavens pocket-hunting-dimension poisoning-the-world-the-secret-service-mysterious-doctor-is-a-young-beastly-wife power-and-wealth pursuit-of-the-truth rebirth-in-a-perfect-era rebirth-of-a-star-general rebirth-space-ace-spicy-wife-dont-get-angry reborn-into-naruto-world-with-tenseigan reincarnated-with-the-strongest-system release-that-witch renegade-immortal revenge-of-the-iron-blooded-sword-hound rise-of-humanity seeking-the-tao-in-the-mortal-world shape-of-the-wind shut-up-malevolent-dragon-i-dont-want-to-have-any-more-children-with-you side-character-transmigrations-the-final-boss-is-no-joke so-pure-so-flirtatious soaring-the-heavens somehow-i-ended-up-married-to-a-chaebol-heiress sss-class-suicide-hunter star-odyssey stealing-the-yuri-protagonist-harem stop-hypnotizing-me-villainous-princess strongest-necromancer-of-heaven-s-gate super-devouring-system super-dragon-slaughtering-system supreme-conquering-system supreme-harem-god-system supreme-pupillary-master-peerless-eldest-miss sword-spirit tales-of-demons-and-gods tales-of-herding-gods tales-of-soldier talisman-emperor teaching-the-female-lead-to-be-thick-skinned-not-shameless ten-thousand-paths-to-becoming-a-god the-anarchic-consort the-beast-s-blood-boils the-beautiful-wife-of-the-whirlwind-marriage the-brilliant-fighting-master the-devil-does-not-need-to-be-defeated the-divine-martial-stars the-divine-nine-dragon-cauldron the-early-spring the-emperor-of-the-immortal-realm the-enchantress-of-medicine-with-the-heaven-defying-child-and-the-black-belly-father the-eternal-fragrance the-gate-of-good-fortune the-grand-princess the-great-martial-saint the-husky-and-his-white-cat-shizun the-invincible-dragon-emperor the-lords-empire the-male-lead-s-substitute-wife the-martial-emperor-with-dragon-blood the-narrow-eyed-villain-of-the-demon-academy the-outcast the-primal-hunter the-rebirth-of-the-malicious-empress-of-military-lineage the-reincarnated-villain-makes-the-heroines-tearfully-beg-for-forgiveness the-road-to-splendor the-scum-villain-s-self-saving-system the-sickly-beauty-substitute-called-it-quits the-snowy-path-of-the-heroic-blade the-sovereign-s-ascension the-steward-demonic-emperor the-strongest-interstellar-commander the-strongest-legend-of-dragon-ball the-transcendent-immortal the-world-online thousand-autumns thunder-martial tome-of-troubled-times top-tier-providence-secretly-cultivate-for-a-thousand-years transcending-the-nine-heavens trial-marriage-husband-need-to-work-hard tribulation-of-mysteries two-realms-shuttle-gate-dont-call-me-a-demon ultimate-martial-divine-king unholy-player unrivaled-emperor unrivaled-medicine-god versatile-mage war-sovereign-soaring-the-heavens warlock-apprentice we-agreed-on-experiencing-life-so-why-did-you-immortals-become-real why-are-the-protagonist-gong-and-shou-fighting-because-of-me world-defying-dan-god worlds-apocalypse-online wu-dong-qian-kun xyrin-empire yang-god you-cannot-afford-to-offend-my-woman zhanxian","unreadable":"a-guide-for-background-characters-to-survive-in-a-manga a-night-of-desperation a-paragon-of-wuhun a-pawn-s-passage absolute-resonance achievement-system-i-cultivate-in-a-martial-world after-a-hundred-years-of-tanning-i-became-a-demon-sect-magnate after-eating-the-great-buddha-fruit-i-m-mistaken-for-a-buddha-s-son after-rebirth-i-am-the-white-moonlight-of-all-big-brothers after-skyfall almighty-daughter-runs-the-world asking-the-mirror atlas-of-heaven-and-earth bashan-sword-field beast-tamer-awakening-a-mythical-talent-at-the-beginning beast-taming-starting-from-zero because-i-m-afraid-of-pain-i-maxed-out-defense blind-for-five-years-my-students-all-become-great-demons book-spirit-record brick-hero-of-the-heavenly-court broken-blade-journey btth-start-with-capturing-the-goddess calamity-of-tomorrow can-t-take-my-eyes-off-you catastrophic-necromancer celestial-phenomenon chaos-celestial-venerable chaotic-sword-emperor cheat-in-another-world chief-spirit-tamer choose-a-day-to-ascend chronicles-of-primordial-wars chronicles-of-the-bizarre chronicles-of-the-kingdom-of-heaven chrysalis clan-cultivation-starting-from-beast-taming complete-martial-arts-attributes comprehension-ability-creating-and-teaching-the-dao-in-various-worlds confucianism-way-to-the-supreme cosmic-demon-lord cosmic-professional-gladiator creating-heavenly-laws cultivating-disciples-to-breakthrough cultivating-immortality-in-a-world-of-chaos cultivating-in-secret-beside-a-demoness cultivating-with-top-enlightenment cultivation-start-from-simplifying-martial-arts-techniques custom-made-demon-king dao dao-of-the-bizarre-immortal dead-and-revived-mingling-in-the-madman-s-jianghu defiance-of-the-fall deicide-learning-in-a-psychiatric-hospital deification-starting-by-mistaking-tongtian-for-my-nephew deification-starting-from-devouring-the-heaven-repairing-stone demon-king-the-parting-of-the-orchid-and-cang destroying-fate-record diary-of-a-dead-wizard dimensional-descent dimensional-hotel divine-doctor-daughter-of-the-first-wife dragon-blooded-war-god dragon-emperor dragon-tamer dusk-boundary emperor-of-the-divine-path eternal-life eternal-life-begins-with-taking-a-wife eternal-martial-emperor eternal-sword-ancestor everyone-in-the-sect-is-an-undercover-except-me evolving-my-undead-legion-in-a-game-like-world extreme-path-dragon-god factory-duke-nine-thousand-years-i-have-a-martial-arts-simulator family-management-game-in-immortal-continent fantasy-ancestor-simulator fantasy-i-grow-stronger-by-taking-disciples fantasy-quietly-drawing-the-sword-100000-times-i-emerge-as-the-sword-god fantasy-reborn-as-a-blade-of-grass-accompanied-by-the-willow-god fantasy-starting-with-three-thousand-saint-realms-i-establish-the-underworld-palace faraway-wanderers female-knight-wait-a-moment five-elements-war-god forty-millenniums-of-cultivation four-seas-whale-rider from-secret-clan-to-the-divine-dynasty from-the-guhuo-bird-dragon-city-s-turbulence gazing-at-the-long-sky general-your-wife-is-requesting-your-return-home-for-farming global-demon-king-starting-as-the-abyssal-dragon global-game-afk-in-the-zombie-apocalypse-game global-lord-100-drop-rate god-level-dragon-guard god-of-fishing god-s-embarrassing-journey godly-stay-home-dad great-sword-master greatest-legacy-of-the-magus-universe green-mountain having-children-earns-benefit-start-competing-for-dominance-in-the-world-by-marrying-a-wife heaven-s-devourer heaven-s-punishment-record heaven-s-shadow heavenly-pride-of-all-ages hell-difficulty-tutorial hidden-marriage-sweet-pampering-the-conglomerate-s-little-wife hiding-until-becoming-a-god-and-my-sect-wants-me-to-marry-in high-martial-arts-era hogwarts-i-am-such-a-model-wizard holy-roman-empire hundred-lives-seeking-immortality i-a-young-grandmaster-starting-by-checking-in-the-great-snow-dragon-ride i-am-an-evil-sword i-am-the-longevity-immortal i-am-the-swarm i-am-unaware-that-i-am-the-peerless-martial-god i-am-very-low-key-in-the-myriad-heavens i-became-a-god-by-treasure-hunting-after-arriving-500-years-early i-became-a-sage-using-idle-books i-can-t-be-the-sword-god i-earn-points-in-the-immortal-world i-fabricated-the-techniques-but-my-disciple-really-mastered-them i-grind-levels-from-the-mirror i-have-a-super-usb-drive i-have-a-sword i-ll-surpass-the-mc i-m-secretly-married-to-a-big-shot i-m-the-mc-why-do-i-suck-at-cultivation i-really-am-a-villain i-stayed-at-home-for-a-century-when-i-emerged-i-was-invincible i-the-confucian-sword-immortal-checked-in-at-tianyong-city-for-three-hundred-years i-the-creator-of-the-evil-god i-ve-become-the-king-of-villains-in-the-game i-was-mistaken-as-a-monstrous-genius-actor immortal-chivalry-world immortal-devil-transformation immortal-dynasty immortal-father immortal-martial-arts-starting-with-the-north-sea-swallowing-heaven-art immortality-begins-with-slaying-demons-and-banishing-evil immortality-isn-t-cultivated-this-way immortality-through-array-formations in-reality-transcending-the-other-shore in-the-heavenly-prison-starting-by-suppressing-the-eldest-princess-and-her-daughter infinite-awakening-my-exp-doubles-everyday infinite-save-i-cultivate-immortality-through-reincarnation investing-in-the-reborn-empress-she-actually-calls-me-husband invincible-sword-soul it-s-lonely-to-be-invincible king-of-rogue-cultivators king-of-tribulation-crossing lan-ke-qi-yuan land-of-miracles lawful-tyrant legend-of-swordsman lord-of-all-realms lord-of-pro luo-fu madam-please-behave made-up-martial-arts-have-you-really-mastered-them-disciple martial-arts-from-checking-in-at-biexiao-lou-to-invincibility martial-arts-starting-with-a-list-of-top-ten-longevity-methods martial-arts-starting-with-three-thousand-immortal-imperial-guards martial-arts-starting-with-yao-yue-coming-for-treatment martial-god martial-reflection-of-three-thousand-daos martial-saint martial-shattering-of-the-star-river master-your-disciple-has-left-seclusion mirror-in-the-dust mirror-twin-cities mortal-disciple mother-of-learning my-attribute-cultivation-life my-bizarre-life my-cultivation-techniques-are-too-opinionated my-descendant-begged-me-to-help-him-just-after-i-became-a-god my-genes-can-evolve-limitlessly my-girlfriend-from-turquoise-pond-requests-my-help-after-my-millennium-seclusion my-martial-arts-are-simply-too-amazing-they-can-cultivate-themselves my-sect-is-so-competitive-it-can-upgrade-automatically my-simulated-road-to-immortality my-sweet-physician-wife-calls-the-shots my-wife-is-a-miracle-doctor-in-the-80s myriad-heavens-online-starting-with-an-inventory-of-top-mythical-combat-power myriad-paths-supreme mysteries-of-immortal-puppet-master mysterious-and-turbid-dao-chapters mysterious-noble-beasts mythical-era-my-evolution-into-a-celestial-beast mythology-the-heavenly-emperor-is-off-duty-today nanomancer-reborn-i-ve-become-a-snow-girl naruto-i-can-level-up-in-one-click national-cultivation-starting-with-three-red-destiny-attributes-explosion nine-evolutions-of-the-true-spirit nine-heavens-mysterious-emperor-s-art nine-heavens-sword-master no-immortal no-money-to-cultivate-immortality no-way-people-find-cultivation-difficult-right novoland-eagle-flag number-one-immortal-of-the-seven-realms number-one-underling-under-the-female-emperor obtaining-10x-rewards-reincarnated-into-a-novel-as-a-side-character omnipresent-god-of-war once-upon-a-time-there-was-a-spirit-sword-mountain online-game-national-deities-starting-with-infinite-evolution only-at-the-mahayana-stage-does-the-reversal-system-appear otaku-engineer-in-great-tang-dynasty overlord-in-cultivation pacifying-heaven-strategy peaceful-inn peak-of-the-martial-god peerless-sword permanent-martial-arts pill-martial-supreme planet-pulverizer-a-mortal-s-ascent practicing-sword-with-heart-for-eighteen-years-one-sword-from-the-west-shocks-the-immortals primordial-chaos-are-you-crazy-you-call-the-wine-sword-immortal-a-drunkard primordial-chaos-hou-tu-listens-to-my-complaints-transforms-the-reincarnation-early primordial-chaos-i-am-the-primordial-thunder-emperor primordial-chaos-i-the-nine-revolutions-golden-dan-everyone-wants-to-eat-me primordial-chaos-i-turned-the-saints-into-thugs-of-the-myriad-worlds primordial-chaos-just-became-the-head-of-male-immortals-joined-a-chat-group primordial-chaos-master-dont-rush-i-ll-build-the-foundation-first primordial-chaos-master-goes-to-deify-but-i-disband-the-jie-sect primordial-chaos-my-daddy-can-t-be-this-fierce primordial-chaos-please-dont-be-reckless-the-witch-tribe-is-invincible primordial-chaos-starting-exiled-from-the-dragon-clan primordial-chaos-supreme-heavenly-emperor primordial-chaos-the-first-disciple-of-jie-sect primordial-chaos-the-great-dao-of-wine-starting-with-the-three-pure-ones-stealing-my-wine professionals-of-the-starry-skies protect-our-clan-leader pursuing-the-everlasting-dao quick-transmigration-female-lead-male-god-never-stopping rebirth-of-the-strongest-female-emperor refining-qi-for-100-000-years reincarnated-as-a-fox-with-system reincarnation-of-the-businesswoman-at-school repugnant-gateway return-from-the-world-of-xianxia sage-monarch science-and-technology-library scripture-of-the-old-days seizing-destiny-from-heavens-hands shrouded-seascape silent-witch simulating-endless-possibilities-invincible-once-i-act simulation-towards-immortality-in-a-group-chat sky-patrol-department slaying-demons sovereign-to-immortality spare-me-great-lord star-martial-era starting-as-a-son-in-law-to-establish-an-immortal-family starting-by-creating-cultivation-techniques starting-from-planting-the-bodhi-tree-to-become-a-god starting-from-the-planetary-governor starting-from-the-repair-panel-to-cultivate-qi starting-from-walking-the-yin-and-fighting-i-become-the-dao-master struggling-to-survive-with-regression-power-in-the-primordial-saint-sect super-dragon-cultivation-system super-god-gene supreme-lord supreme-magus supreme-martial-soul supreme-of-the-myriad-worlds surviving-the-apocalypse-becoming-an-immortal-alone swallowed-star-2-origin-continent sword-bone ten-directions-god-king ten-thousand-ancient-evil-emperor thanks-for-the-invitation-i-m-in-the-deification-already-a-golden-immortal the-cannon-fodder-turns-his-sister-into-a-soaring-phoenix the-charm-of-soul-pets the-corpse-collector the-dao-ancestor-is-cthulhu the-desolate-era the-epic-tale-of-chaos-vs-order the-first-cause-of-all-realms the-first-order the-glorious-evolution the-gods-and-buddhas-are-actually-me the-heaven-defying-sovereign the-heavenly-dao-is-off-duty-today the-immortal-official-has-orders the-legend-of-randidly-ghosthound the-military-industrial-scientific-research-system-of-the-academic-master the-mirror-legacy the-novel-s-extra the-peace-order the-perfect-run the-prodigies-war the-proudest-in-the-mortal-world the-quest-for-immortality the-reincarnated-assassin-is-a-genius-swordsman the-speedrun-manual-of-miss-witch the-villain-s-mother the-witch-tribe-dominates-all-primordial-chaos-begs-me-to-be-the-demon-emperor this-dungeon-grew-mushrooms this-human-immortal-is-too-serious this-is-how-cultivation-is this-is-really-not-mechanical-ascension timeless-assassin to-become-an-immortal transmigrated-as-the-fake-young-master-i-ll-beat-up-the-scumbags-and-b-tches true-martial-world turns-out-i-m-in-a-villain-clan two-realms-i-have-an-ancient-martial-world undying-god-king unsheathed urban-ancient-immortal-doctor videos-connect-the-myriad-worlds-editing-the-top-ten-show-off-characters villain-manipulating-the-heroines-into-hating-the-protagonist virtual-world-close-combat-mage wait-how-did-my-digital-girlfriend-become-a-sword-immortal walker-of-the-worlds warlock-of-the-magus-world wasted-spiritual-root-to-embark-on-demonic-cultivation way-of-the-devil we-villains-dont-want-to-be-stepping-stones where-winds-meet-a-romantic-encounter-with-uncle-sixteen where-winds-meet-the-masses-are-silient-heroes-speak-for-them who-hid-my-corpse who-in-the-jianghu-falls-in-love wild-martial-war-emperor witch-i-m-really-not-the-deep-sea-ancient-god wizarding-immortal world-s-end-my-keyword-is-one-more-than-others you-dont-want-your-secret-to-be-known-right young-masters-pov-woke-up-as-a-villain-in-a-game-one-day young-noble-be-monster-slaying yuan-s-ascension zhu-xian zi-chuan zombie-what-to-do-when-i-discover-my-girlfriend-is-a-hanba"};
  // SNAPSHOT-END
  const SNAPSHOT_CLEAN = new Set(SNAPSHOT.clean.split(" ").filter(Boolean));
  const SNAPSHOT_HIDDEN = new Set(SNAPSHOT.hidden.split(" ").filter(Boolean));
  const SNAPSHOT_UNREADABLE = new Set(SNAPSHOT.unreadable.split(" ").filter(Boolean));

  const handlers = { searchResults, extractDetails, extractChapters, extractText, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
