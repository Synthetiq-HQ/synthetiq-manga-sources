"use strict";

(() => {
  // Tortuga Çeviri (tortugaceviri.com): Turkish manga scanlation site on the
  // Madara WordPress theme, server-rendered HTML, fetchv2 only.
  //
  //   search     GET /?s=<q>&post_type=wp-manga&adult=0[&paged via /page/<n>/]
  //   popular    GET /manga/[page/<n>/]?m_orderby=views
  //   latest     GET /manga/[page/<n>/]?m_orderby=latest
  //   title      GET /manga/<slug>/       (details + the full chapter list)
  //   chapter    GET /manga/<slug>/<chapter>/  (<img class="wp-manga-chapter-img">)
  //
  // CONTENT GATE. The site marks adult titles with a "+18" badge
  // (`manga-title-badges ... adult`) on listing cards and on the title page,
  // but exposes no genres and its search cards carry no badge. So:
  //   * a title is hidden when its card or title page carries the badge;
  //   * a reviewed snapshot (end of file) lists the catalogue as verified clean
  //     or hidden (sexual/ecchi/harem, unfamiliar, or unreviewed titles);
  //   * a title in neither list is checked live against its title page (at most
  //     SITE.maxLiveChecks per call, the rest stay hidden);
  //   * details, chapters and images always re-read the title page and refuse
  //     badge/explicit-word titles regardless of the snapshot.
  const SITE = {
    name: "Tortuga Çeviri",
    baseURL: "https://tortugaceviri.com",
    // Hosts accepted for page images (must match manifest allowedHosts).
    imageHosts: ["tortugaceviri.com", "c.mng1.lol"],
    language: "tr",
    minRequestSpacing: 1000,
    maxLiveChecks: 5,
    feeds: {
      popular: { title: "Popular", order: "views" },
      latest: { title: "Latest Updates", order: "latest" },
    },
  };

  const BASE_URL = SITE.baseURL.replace(/\/+$/, "");
  const HTML_HEADERS = { Accept: "text/html,application/xhtml+xml", Referer: `${BASE_URL}/` };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 522, 524]);
  const MAX_ATTEMPTS = 3;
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
    const cacheKey = `GET ${url}`;
    if (!options.noCache) {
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
          "GET",
          null,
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
        if (!options.noCache) {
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

  const HOST_PATTERN = "(?:www\\.)?tortugaceviri\\.com";
  const SLUG = "[A-Za-z0-9][A-Za-z0-9._~%-]*";

  function seriesSlug(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https://${HOST_PATTERN})?\\/?manga\\/(${SLUG})\\/?(?:[?#]|$)`, "i"));
    return match ? match[1] : null;
  }

  function normalizedSeriesURL(value) {
    const slug = seriesSlug(value);
    if (!slug) throw new Error(`Invalid ${SITE.name} series identifier.`);
    return `${BASE_URL}/manga/${slug}/`;
  }

  // A chapter lives below its series: /manga/<slug>/<chapter>/ (a few
  // chapters have one further path segment, e.g. /manga/kiku/kiku/kiku-07/).
  function normalizedChapterURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https://${HOST_PATTERN})?\\/?manga\\/(${SLUG})\\/(${SLUG}(?:\\/${SLUG})?)\\/?(?:[?#]|$)`, "i"));
    if (!match) throw new Error(`Invalid ${SITE.name} chapter identifier.`);
    return `${BASE_URL}/manga/${match[1]}/${match[2]}/`;
  }

  function chapterSeriesSlug(chapterURL) {
    const match = String(chapterURL).match(/\/manga\/([^/]+)\//);
    return match ? match[1] : null;
  }

  // --- content gate ---------------------------------------------------------------

  // Deliberately broad: refusing an innocent title is acceptable, showing an
  // adult one is not.
  const ADULT_TITLE_WORDS = /(?:^|[^a-z])(?:lolicon|loli|shotacon|shota|hentai|ecchi|porn|porno|pornographic|erotic|erotica|nsfw|futanari|oppai|incest|rape|raped|sex|sexual|sexy|slut|bitch|whore|nude|naked|orgasm|fetish|bdsm|bondage|molest|molester|breast|breasts|boobs|panties|pantsu|harem|milf|lewd|kinky|pervert|perverted|horny|virgin|nympho|yaoi|yuri|erotik|cinsel|seks|yetiskin|yetişkin|ciplak|çıplak)(?:[^a-z]|$)/i;

  function assertAllowedTitleText(text) {
    const value = String(text || "").toLowerCase().replace(/[_-]+/g, " ");
    if (ADULT_TITLE_WORDS.test(value)) {
      throw new Error(`${SITE.name} title "${stripHTML(text)}" contains an explicit word and is not available in this module (adult content is excluded).`);
    }
  }

  function cleanPage(html) {
    return String(html).replace(/<script\b[\s\S]*?<\/script>/gi, " ").replace(/<style\b[\s\S]*?<\/style>/gi, " ");
  }

  const ADULT_BADGE = /class=["'][^"']*\bmanga-title-badges\b[^"']*\badult\b[^"']*["']/i;

  // The title header block of a title page: from the profile to the synopsis.
  function profileRegion(html) {
    const text = cleanPage(html);
    const start = text.search(/<div class="profile-manga\b/i);
    if (start < 0) return null;
    const rest = text.slice(start);
    const end = rest.search(/<div class="description-summary"|<div class="c-blog__heading/i);
    return end > 0 ? rest.slice(0, end) : rest.slice(0, 20000);
  }

  function checkTitlePage(html, slug) {
    if (slug) assertAllowedTitleText(slug);
    const profile = profileRegion(html);
    if (!profile || !/<h1\b/i.test(profile)) {
      throw new Error(`${SITE.name} title page was not recognised, so it cannot be checked and is not available (adult content is excluded).`);
    }
    if (ADULT_BADGE.test(profile) || /\+\s*18\b/.test(stripHTML(profile.slice(0, profile.search(/<\/h1>/i) + 5)))) {
      throw new Error(`${SITE.name} title is marked +18 and is not available in this module (adult content is excluded).`);
    }
    if (slug && SNAPSHOT_HIDDEN.has(slug.toLowerCase())) {
      throw new Error(`${SITE.name} title is hidden by the reviewed content snapshot and is not available in this module (adult/mature content is excluded).`);
    }
    const heading = profile.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    assertAllowedTitleText(stripHTML(heading ? heading[1] : ""));
    return profile;
  }

  function assertAllowedTitlePage(html, slug) {
    try {
      return checkTitlePage(html, slug);
    } catch (error) {
      // A refusal found live overrides the shipped snapshot for this session.
      if (slug && /marked \+18|explicit word|cannot be checked|hidden by the reviewed/i.test(String(error && error.message))) rememberVerdict(slug, false);
      throw error;
    }
  }

  const VERDICT_TTL = 30 * 60 * 1000;
  const verdicts = new Map();

  async function titlePage(slug) {
    return fetchDirect(`${BASE_URL}/manga/${slug}/`, { maxBytesHint: 6 * 1024 * 1024 });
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

  // true = verified clean, false = adult or unverifiable. Never throws for a
  // title-level problem so one bad title cannot hide the rest of a page.
  async function titleIsAllowed(slug) {
    const known = cachedVerdict(slug);
    if (known) return known.allowed;
    let allowed = false;
    try {
      assertAllowedTitlePage(await titlePage(slug), slug);
      allowed = true;
    } catch (error) {
      if (/bot-check/i.test(String(error && error.message))) throw error;
      if (!/marked \+18|explicit word|cannot be checked|hidden by the reviewed/i.test(String(error && error.message))) return false; // transient: refuse, do not cache
    }
    rememberVerdict(slug, allowed);
    return allowed;
  }

  // Cards carry the +18 badge on listings only. Titles in the reviewed
  // snapshot are decided at once; any other title is checked against its
  // title page (at most SITE.maxLiveChecks per call, `budget` is shared by
  // everything one call does) or hidden.
  async function filterAllowed(items, budget) {
    const kept = [];
    for (const item of items) {
      const slug = seriesSlug(item.id);
      if (!slug) continue;
      try { assertAllowedTitleText(`${item.title} ${slug}`); } catch (_) { continue; }
      const key = slug.toLowerCase();
      if (item.adult) { rememberVerdict(slug, false); continue; }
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
    return kept.map(({ adult, ...rest }) => rest);
  }

  // --- listings and search ---------------------------------------------------------

  function makeItem(href, title, imageTag, adult) {
    let id;
    try { id = normalizedSeriesURL(absoluteURL(href)); } catch (_) { return null; }
    const name = stripHTML(title);
    if (!name) return null;
    const image = imageTag ? absoluteURL(attribute(imageTag, "src")) : "";
    return { id, href: id, title: name, image, adult: Boolean(adult) };
  }

  // Listing (/manga/): <div class="page-item-detail"> cards.
  function parseListingHTML(html) {
    const items = [];
    const seen = new Set();
    for (const block of cleanPage(html).split(/<div class="page-item-detail\b[^>]*>/i).slice(1)) {
      const head = block.split(/<div class="item-summary"/i)[0];
      const link = block.match(/<h3\b[^>]*>\s*<a\b[^>]*href=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      const img = head.match(/<img\b[^>]*>/i);
      const item = makeItem(link[2], link[3], img ? img[0] : "", ADULT_BADGE.test(head));
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
    return items;
  }

  // Search (/?s=...&post_type=wp-manga): <div class="row c-tabs-item__content"> cards (no badge).
  function parseSearchHTML(html) {
    const items = [];
    const seen = new Set();
    for (const block of cleanPage(html).split(/<div class="row c-tabs-item__content"[^>]*>/i).slice(1)) {
      const link = block.match(/<h3\b[^>]*>\s*<a\b[^>]*href=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      const thumb = block.split(/<div class="tab-summary"/i)[0];
      const img = thumb.match(/<img\b[^>]*>/i);
      const item = makeItem(link[2], link[3], img ? img[0] : "", ADULT_BADGE.test(thumb));
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
    return items;
  }

  function hasNextPage(html) {
    return /<a\b[^>]*class=["'][^"']*\bnextpostslink\b/i.test(String(html));
  }

  function feedName(query) {
    const match = String(query || "").match(/^__feed:(\w+)$/);
    return match && SITE.feeds[match[1]] ? match[1] : null;
  }

  function searchURL(query, page) {
    const text = encodeURIComponent(String(query || "").trim().slice(0, 200)).replace(/%20/g, "+");
    return `${BASE_URL}/${page > 1 ? `page/${page}/` : ""}?s=${text}&post_type=wp-manga&adult=0`;
  }

  function feedURL(feed, page) {
    return `${BASE_URL}/manga/${page > 1 ? `page/${page}/` : ""}?m_orderby=${SITE.feeds[feed].order}`;
  }

  async function gatedPage(query, feed, page, budget) {
    const html = await fetchDirect(feed ? feedURL(feed, page) : searchURL(query, page), { maxBytesHint: 2 * 1024 * 1024 });
    const raw = feed ? parseListingHTML(html) : parseSearchHTML(html);
    if (!raw.length) {
      // A real empty search is a WordPress "search-no-results" page (or a "search-results" page whose only hits were removed by adult=0); a feed
      // page past the last one is a 404 (thrown by fetchDirect).
      const recognised = !feed && /<body\b[^>]*\bsearch-(?:no-results|results)\b/i.test(html);
      if (!recognised) throw new Error(`${SITE.name} ${feed ? "listing" : "search"} page was not recognised (no results markup).`);
    }
    return { items: await filterAllowed(raw, budget), hasNext: hasNextPage(html) };
  }

  async function searchResults(query, page = 1, options = {}) {
    const currentPage = Math.max(1, Number(page) || 1);
    const feed = feedName(query);
    if (!feed && !String(query || "").trim()) return { items: [], hasMore: false };
    const budget = options.budget || { checks: 0 };
    const current = await gatedPage(query, feed, currentPage, budget);
    return { items: current.items, hasMore: current.hasNext };
  }

  // --- details -----------------------------------------------------------------------

  function summaryValue(html, label) {
    const match = String(html).match(new RegExp(`<h5>\\s*${label}\\s*<\\/h5>\\s*<\\/div>\\s*<div class="summary-content"[^>]*>([\\s\\S]*?)<\\/div>\\s*<\\/div>`, "i"));
    return match ? match[1] : "";
  }

  function parseDetailsHTML(html, id) {
    const profile = assertAllowedTitlePage(html, seriesSlug(id));
    const heading = profile.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    const title = stripHTML((heading || [])[1] || "");
    if (!title) throw new Error(`${SITE.name} details did not contain a title.`);
    const cover = profile.match(/<div class="summary_image">[\s\S]*?(<img\b[^>]*>)/i);
    const image = cover ? absoluteURL(attribute(cover[1], "src")) : "";
    const authors = Array.from(new Set(
      Array.from((profile.match(/<div class="author-content">([\s\S]*?)<\/div>/i) || [, ""])[1].matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi))
        .map((m) => stripHTML(m[1])).filter((v) => v && v !== "-"),
    ));
    const rawStatus = stripHTML(summaryValue(profile, "Durumu"));
    const status = /devam/i.test(rawStatus) ? "Ongoing" : /tamam/i.test(rawStatus) ? "Completed" : (rawStatus || "Unknown");
    const synopsis = cleanPage(html).match(/<div class="description-summary">\s*<div class="summary__content[^"]*">([\s\S]*?)<\/div>\s*<div class="c-content-readmore"/i);
    const description = synopsis ? stripHTML(synopsis[1]) : "";
    if (description) assertAllowedTitleText(description.slice(0, 600));
    return { id, href: id, url: id, title, description, image, authors, author: authors.join(", "), genres: [], status };
  }

  // --- chapters ----------------------------------------------------------------------

  const TR_MONTHS = { ocak: 1, subat: 2, şubat: 2, mart: 3, nisan: 4, mayis: 5, mayıs: 5, haziran: 6, temmuz: 7, agustos: 8, ağustos: 8, eylul: 9, eylül: 9, ekim: 10, kasim: 11, kasım: 11, aralik: 12, aralık: 12 };

  function releaseDate(text) {
    const match = String(text || "").trim().toLowerCase().match(/^(\d{1,2})\s+(\S+)\s+(\d{4})$/);
    const month = match && TR_MONTHS[match[2]];
    if (!month) return null;
    return `${match[3]}-${String(month).padStart(2, "0")}-${String(Number(match[1])).padStart(2, "0")}`;
  }

  // Only the title's own <ul class="main version-chap">; every link must sit
  // under the series URL (seriesPrefix) so sidebar/related links can never leak
  // in. Premium/locked rows are never listed.
  function parseChaptersHTML(html, seriesURL) {
    const seriesPrefix = normalizedSeriesURL(seriesURL).toLowerCase();
    const list = cleanPage(html).match(/<ul\b[^>]*class=["'][^"']*\bversion-chap\b[^"']*["'][^>]*>([\s\S]*?)<\/ul>/i);
    if (!list) return [];
    const chapters = [];
    const seen = new Set();
    for (const row of list[1].split(/<li\b/i).slice(1)) {
      const rowClass = (row.match(/^[^>]*\bclass=(["'])([\s\S]*?)\1/i) || [, "", ""])[2];
      if (/premium|locked|\bcoin|\bvip\b|\bpaid|erken/i.test(rowClass) || /ion-md-lock|fa-lock|icon-lock|premium|coin-price|erken\s*eri/i.test(row)) continue;
      const link = row.match(/<a\b[^>]*href=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      let id;
      try { id = normalizedChapterURL(absoluteURL(link[2])); } catch (_) { continue; }
      if (!id.toLowerCase().startsWith(seriesPrefix) || id.length <= seriesPrefix.length || seen.has(id.toLowerCase())) continue;
      const title = stripHTML(link[3]);
      const date = row.match(/<span\b[^>]*class=["'][^"']*\bchapter-release-date\b[^>]*>([\s\S]*?)<\/span>/i);
      const numberMatch = title.match(/(\d+(?:\.\d+)?)\s*$/);
      seen.add(id.toLowerCase());
      chapters.push({
        id,
        href: id,
        url: id,
        title: title || id.slice(seriesPrefix.length).replace(/\/$/, ""),
        number: numberMatch ? Number(numberMatch[1]) : null,
        releaseDate: date ? releaseDate(stripHTML(date[1])) : null,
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
    if (!/<ul\b[^>]*class=["'][^"']*\bversion-chap\b[\s\S]*?<\/ul>/i.test(page) || !/<\/html>\s*$/i.test(page)) {
      throw new Error(`${SITE.name} chapter list was incomplete or not recognised.`);
    }
    const chapters = parseChaptersHTML(page, href);
    if (!chapters.length) throw new Error(`${SITE.name} returned no readable chapters for this series.`);
    return chapters;
  }

  // --- images --------------------------------------------------------------------------

  function imageHostAllowed(url) {
    try {
      const parsed = new URL(url);
      return parsed.protocol === "https:" && SITE.imageHosts.includes(parsed.hostname.toLowerCase());
    } catch (_) {
      return false;
    }
  }

  function parseImagesHTML(html) {
    const text = cleanPage(html);
    const start = text.search(/<div class="reading-content">/i);
    const body = start >= 0 ? text.slice(start) : "";
    const pages = [];
    const seen = new Set();
    let rejected = 0;
    for (const tag of body.match(/<img\b[^>]*>/gi) || []) {
      if (!/\bwp-manga-chapter-img\b/i.test(tag)) continue;
      const url = absoluteURL(attribute(tag, "data-src") || attribute(tag, "src"));
      if (!url || !imageHostAllowed(url)) { rejected += 1; continue; }
      if (seen.has(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { Accept: "image/avif,image/webp,image/*,*/*", Referer: `${BASE_URL}/` } });
    }
    return { pages, rejected };
  }

  async function extractImages(id) {
    const href = normalizedChapterURL(id);
    const slug = chapterSeriesSlug(href);
    const seriesURL = `${BASE_URL}/manga/${slug}/`;
    // The chapter page carries no badge: re-check the owning title, and make
    // sure the chapter really belongs to it (a crafted reference is refused).
    const series = await titlePage(slug);
    assertAllowedTitlePage(series, slug);
    if (!parseChaptersHTML(series, seriesURL).some((chapter) => chapter.id.toLowerCase() === href.toLowerCase())) {
      throw new Error(`${SITE.name} chapter does not belong to the selected title or is not readable.`);
    }
    const html = await fetchDirect(href, { maxBytesHint: 4 * 1024 * 1024 });
    if (!/<div class="reading-content">/i.test(html)) throw new Error(`${SITE.name} chapter page was not recognised.`);
    const { pages, rejected } = parseImagesHTML(html);
    if (!pages.length) throw new Error(`${SITE.name} chapter returned no readable pages${rejected ? " (images are hosted outside the allowed hosts)" : ""}.`);
    if (rejected) throw new Error(`${SITE.name} chapter has ${rejected} page(s) on an unsupported host; refusing a partial chapter.`);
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
  // Reviewed 2026-12-22 (all 121 catalogue titles): the site exposes no genres, only a +18 badge (3 titles: berserk, tenshi-no-kyuu, 17-sai).
  // "clean" = 44 titles with no +18 badge, recognised non-sexual works, readable images.
  // "hidden" = badge titles plus every title that is ecchi/harem/sexual-leaning, unfamiliar or unreviewed (fail-closed).
  const SNAPSHOT = {"reviewed":"2026-12-22","clean":"20th-century-boys 21st-century-boys asadora assassination-classroom assassins-creed-iv-black-flag billy-bat blade-of-the-immortal blade-of-the-immortal-bakumatsu-arki bokko burning-hell crows dark-souls-ii-into-the-light dr-slump fallout-new-vegas-all-roads feng-shen-ji-i feng-shen-ji-ii feng-shen-ji-iii god-of-war god-of-war-2018 green-blood hajime-no-ippo harukana-machi-e kagurabachi karasakal-korsan-kralin-efsanesi kingdom kingdom-one-shot kurapikanin-hatiralari liar-game liar-game-the-last-game modern-warfare-2-ghost one-piece priest prototype-i prototype-ii record-of-ragnarok romance-dawn rookies sherlock shin-angyo-onshi the-breaker-eternal-force the-breakernew-waves toriko usogui worst","hidden":"17-sai a-d-police a-love-story-in-moist-rainy-days aile-kavgasi akame-ga-kill amerikan-kartali arago arcadia-of-the-moonlight bad-company battle-royale benligimdeki-katil berserk blood-and-steel bozebeats brutal-satsujin-keisatsukan-no-kokuhaku cicek-actigimiz-zaman dangan-tenshi-fan-club dear-anemone dogma doom-satsujin-keisatsukan-no-danzairoku duranki futatabi gigantomakhia girls-of-the-wilds golden-kamuy gt-r harem-mangasinin-ana-karakteriyim-ama-gey-oldugumdan-dolayi-her-gunum-cehennem hito-hitori-futari houkago-x-ponytail iron-knight ispy issak jagaaaaaan japan jigokuren-love-in-hell kakegurui kane-lynch kiba-no-tabishounin kiku like-a-wolf lost-man makai-no-ossan maken-x mario mujirushi neun nisekoi nisekyuu noa oda-san-ile-olan-anilarima-dair-bir-manga old-boy olum-bizi-ayirana-dek ore-koi paladin present qp rainbow-nisha-rokubou-no-shichinin red-erewhon s-p-y sanctuary see-you-again shamo sir-ojii-chan son-manga-sinifi sons-of-anarchy-redwood-original tenshi-no-kyuu the-boys the-god-tell-lies the-witcher twelve-nights ubel-blatt vagabond variante wanted wolf-mary zennou-no-noa zetman"};
  // SNAPSHOT-END
  const SNAPSHOT_CLEAN = new Set(SNAPSHOT.clean.split(" ").filter(Boolean));
  const SNAPSHOT_HIDDEN = new Set(SNAPSHOT.hidden.split(" ").filter(Boolean));

  const handlers = { searchResults, extractDetails, extractChapters, extractImages, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
