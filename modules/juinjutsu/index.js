"use strict";

(() => {
  const SITE_NAME = "Juin Jutsu Team Reader";
  const BASE_URL = "https://juinjutsureader.ovh";
  const HOST = "juinjutsureader.ovh";
  const HOST_RE = HOST.replace(/\./g, "\\.");
  // Plain-HTML FoOlSlide reader. The site answers the app's default network
  // stack (no browser User-Agent) with HTTP 200, so no User-Agent is sent.
  const PAGE_HEADERS = { Accept: "text/html,application/xhtml+xml", Referer: `${BASE_URL}/` };
  const IMAGE_HEADERS = { Accept: "image/avif,image/webp,image/*,*/*", Referer: `${BASE_URL}/` };

  // CONTENT GATE. FoOlSlide has no genre field; the site marks adult series by
  // answering their series and reader pages with an "adult" interstitial
  // (<div id="container_adult">, a form posting adult=true). This module never
  // posts that confirmation. A title is shown only when its own series page,
  // fetched without any age flag, is a real series page (not the interstitial)
  // and its name has no adult marker. A reviewed snapshot (end of file) avoids
  // one request per listed card; details, chapters and images always re-check
  // the live series page and never trust the snapshot.
  const ADULT_TEXT_PATTERN = /hentai|porn|nsfw|erotic|\bsex|smut|ecchi|lolicon|shotacon|\bloli\b|\bshota\b|r-?18|\b18\s*\+|adult|mature|netorare|\bntr\b|yaoi|\byuri\b|doujin|harem|succubus|boing|oppai|lewd/i;
  const MAX_LIVE_CHECKS = 5;
  const MIN_REQUEST_SPACING = 700;
  const VERDICT_TTL = 30 * 60 * 1000;
  const VERDICT_MAX = 400;
  const GET_CACHE_TTL = 45_000;
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const verdicts = new Map();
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
      .replace(/[ \t\u00a0]+/g, " ")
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
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${SITE_NAME} requires the fetchv2 bridge.`);
    const method = options.method || "GET";
    const cacheKey = method === "GET" ? url : "";
    const cached = cacheKey && !options.noCache ? getCache.get(cacheKey) : null;
    if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.body;
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1000 * (attempt - 1));
      const spacingWait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
      if (spacingWait > 0) await sleep(spacingWait);
      lastRequestAt = Date.now();
      let response = null;
      try {
        response = await globalThis.fetchv2(url, { ...PAGE_HEADERS, ...(options.headers || {}) }, method, options.body || null, {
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
        lastError = new Error(`${SITE_NAME} request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) throw new Error(`${SITE_NAME} response was dropped: ${response.dropReason || "size policy"}.`);
      const body = await responseText(response);
      if (!body) {
        lastError = new Error(`${SITE_NAME} returned an empty response.`);
        continue;
      }
      if (looksLikeChallenge(body)) throw new Error(`${SITE_NAME} returned a bot-check page instead of content.`);
      if (cacheKey && !options.noCache) {
        if (getCache.size >= 16) getCache.delete(getCache.keys().next().value);
        getCache.set(cacheKey, { at: Date.now(), body });
      }
      return body;
    }
    throw lastError || new Error(`${SITE_NAME} request failed.`);
  }

  // Strict RFC 3986 output.
  function strictURL(value) {
    return String(value)
      .replace(/%(?![0-9A-Fa-f]{2})/g, "%25")
      .replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/gu, (character) => {
        try { return encodeURIComponent(character); } catch (_) { return "%EF%BF%BD"; }
      });
  }

  function siteURL(value) {
    const input = decodeEntities(String(value || "").trim());
    if (!input) return "";
    let absolute = "";
    if (input.startsWith("https://")) absolute = input;
    else if (input.startsWith("http://")) absolute = `https://${input.slice(7)}`;
    else if (input.startsWith("//")) absolute = `https:${input}`;
    else if (input.startsWith("/")) absolute = `${BASE_URL}${input}`;
    else return "";
    let host = "";
    try { host = new URL(absolute).hostname.toLowerCase(); } catch (_) { return ""; }
    return host === HOST ? strictURL(absolute) : "";
  }

  const SLUG = "[A-Za-z0-9][A-Za-z0-9_.-]*";

  function seriesSlug(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https?://${HOST_RE})?/?series/(${SLUG})(?:/|$|[?#])`, "i"))
      || input.match(new RegExp(`^(${SLUG})$`));
    if (!match) throw new Error(`Invalid ${SITE_NAME} series identifier.`);
    return match[1].toLowerCase();
  }

  function seriesURL(value) {
    return `${BASE_URL}/series/${seriesSlug(value)}/`;
  }

  // Chapter id: https://juinjutsureader.ovh/read/<slug>/<lang>/<volume>/<chapter>[/<sub>[/<group>]]/
  function parseChapterID(value) {
    const input = String(value || "").trim();
    const match = input.match(
      new RegExp(`^(?:https?://${HOST_RE})?/?read/(${SLUG})/([a-z]{2})/(\\d+)/(\\d+)(?:/(\\d+)(?:/([A-Za-z0-9_-]+))?)?/?(?:[?#].*)?$`, "i"),
    );
    if (!match) throw new Error(`Invalid ${SITE_NAME} chapter identifier.`);
    const slug = match[1].toLowerCase();
    const path = `${slug}/${match[2].toLowerCase()}/${match[3]}/${match[4]}${match[5] ? `/${match[5]}` : ""}${match[6] ? `/${match[6]}` : ""}`;
    const number = Number(match[5] ? `${match[4]}.${match[5]}` : match[4]);
    return { slug, path, id: `${BASE_URL}/read/${path}/`, number, volume: Number(match[3]), language: match[2].toLowerCase() };
  }

  function isoDate(text) {
    const match = String(text || "").match(/(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})/);
    if (!match) return null;
    return `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
  }

  function isAdultPage(html) {
    return /id="container_adult"/i.test(html) || /class="adult_comic"/i.test(html) || /name="adult"/i.test(html);
  }

  function requireNotAdultPage(html) {
    if (isAdultPage(html)) {
      throw new Error(`${SITE_NAME} shows an adult-content gate for this series; it is excluded by content policy.`);
    }
  }

  function seriesTitle(html) {
    return stripHTML((String(html).match(/<div class="title_high">\s*([\s\S]*?)<\/div>/i) || [])[1] || "");
  }

  // ---- listings ---------------------------------------------------------------------

  // Directory / search cards: <div class="series_element"> with cover + title link.
  function parseCards(html) {
    const items = [];
    const seen = new Set();
    for (const block of String(html).split(/<div class="series_element">/i).slice(1)) {
      const link = block.match(/<div class="title"><a\b[^>]*href="([^"]+)"[^>]*title="([^"]*)"/i)
        || block.match(/<div class="title"><a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      let slug;
      try { slug = seriesSlug(siteURL(link[1])); } catch (_) { continue; }
      const title = stripHTML(link[2]);
      if (!title || seen.has(slug)) continue;
      seen.add(slug);
      const cover = (block.match(/<img\b[^>]*class="thumb"[^>]*src="([^"]+)"/i) || [])[1];
      items.push(makeItem(slug, title, siteURL(cover)));
    }
    return items;
  }

  // "Ultime Uscite": one <div class="group"> per series with its newest chapters.
  function parseLatest(html) {
    const items = [];
    const seen = new Set();
    for (const block of String(html).split(/<div class="group">/i).slice(1)) {
      const link = block.match(/<div class="title_manga"><a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      let slug;
      try { slug = seriesSlug(siteURL(link[1])); } catch (_) { continue; }
      const title = stripHTML(link[2]);
      if (!title || seen.has(slug)) continue;
      seen.add(slug);
      const cover = SNAPSHOT_COVERS[slug];
      items.push(makeItem(slug, title, cover ? `${BASE_URL}/${cover}` : ""));
    }
    return items;
  }

  function makeItem(slug, title, image) {
    const id = `${BASE_URL}/series/${slug}`;
    return { id, href: id, title, image: image || "" };
  }

  function hasNext(html) {
    return /class="gbuttonrightleft[^"]*"[^>]*>\s*Successivo/i.test(html)
      || /class="gbuttonright[^"]*"[^>]*>\s*Successivo/i.test(html);
  }

  // ---- content gate ---------------------------------------------------------------------

  function rememberVerdict(slug, allowed) {
    if (verdicts.size >= VERDICT_MAX) verdicts.delete(verdicts.keys().next().value);
    verdicts.set(slug, { at: Date.now(), allowed });
  }

  function cachedVerdict(slug) {
    const known = verdicts.get(slug);
    return known && Date.now() - known.at < VERDICT_TTL ? known : null;
  }

  function judgeSeriesPage(html, slug) {
    if (isAdultPage(html)) return "the site shows an adult-content gate";
    const title = seriesTitle(html);
    if (!title) return "its title could not be read";
    if (!/class="list_chapter"/i.test(html)) return "it is not a readable series page";
    if (ADULT_TEXT_PATTERN.test(title) || ADULT_TEXT_PATTERN.test(slug)) return "its name carries an adult marker";
    return "";
  }

  async function seriesPage(slug) {
    return fetchHTML(`${BASE_URL}/series/${slug}/`, { maxBytesHint: 6 * 1024 * 1024 });
  }

  async function seriesAllowed(slug) {
    const known = cachedVerdict(slug);
    if (known) return known.allowed;
    let allowed = false;
    try {
      allowed = judgeSeriesPage(await seriesPage(slug), slug) === "";
    } catch (error) {
      if (/bot-check/i.test(String(error && error.message))) throw error;
      return false; // transient: refuse now, do not cache
    }
    rememberVerdict(slug, allowed);
    return allowed;
  }

  async function requireSafeSeries(slug) {
    const html = await seriesPage(slug);
    const reason = judgeSeriesPage(html, slug);
    rememberVerdict(slug, reason === "");
    if (reason) throw new Error(`${SITE_NAME} series is excluded by content policy (${reason}).`);
    return html;
  }

  // Keeps only items that are verified clean: snapshot-hidden and adult-named
  // items are dropped, snapshot-clean items are listed at once, unknown items
  // are checked live (at most MAX_LIVE_CHECKS per call) or hidden.
  async function filterSafe(items, budget = { checks: 0 }) {
    const kept = [];
    for (const item of items) {
      const slug = seriesSlug(item.id);
      if (ADULT_TEXT_PATTERN.test(`${item.title} ${slug}`)) continue;
      if (SNAPSHOT_HIDDEN.has(slug)) continue;
      const known = cachedVerdict(slug);
      if (known) {
        if (known.allowed) kept.push(item);
        continue;
      }
      if (SNAPSHOT_CLEAN.has(slug)) { kept.push(item); continue; }
      if (budget.checks >= MAX_LIVE_CHECKS) continue;
      budget.checks += 1;
      if (await seriesAllowed(slug)) kept.push(item);
    }
    return kept;
  }

  // ---- handlers ---------------------------------------------------------------------

  function queryText(query) {
    if (query && typeof query === "object") return String(query.text || query.query || "");
    return String(query || "");
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const text = queryText(query).trim().slice(0, 100);
    if (!text) return { items: [], hasMore: false };
    // FoOlSlide search is a form POST and returns every match on one page.
    if (currentPage > 1) return { items: [], hasMore: false };
    const html = await fetchHTML(`${BASE_URL}/search/`, {
      method: "POST",
      body: `search=${encodeURIComponent(text).replace(/%20/g, "+")}`,
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: BASE_URL },
      maxBytesHint: 2 * 1024 * 1024,
      noCache: true,
    });
    return { items: await filterSafe(parseCards(html).slice(0, 30)), hasMore: false };
  }

  async function seriesFeed(page, budget) {
    const currentPage = Math.max(1, Number(page) || 1);
    const path = currentPage > 1 ? `/directory/${currentPage}/` : "/directory/";
    const html = await fetchHTML(`${BASE_URL}${path}`, { maxBytesHint: 2 * 1024 * 1024 });
    const cards = parseCards(html);
    if (!cards.length && currentPage === 1) throw new Error(`${SITE_NAME} directory returned no titles.`);
    return { items: await filterSafe(cards, budget), hasMore: hasNext(html) && cards.length > 0 };
  }

  async function latestFeed(page, budget) {
    const currentPage = Math.max(1, Number(page) || 1);
    const path = currentPage > 1 ? `/latest/${currentPage}/` : "/latest/";
    const html = await fetchHTML(`${BASE_URL}${path}`, { maxBytesHint: 2 * 1024 * 1024 });
    const items = parseLatest(html);
    if (!items.length && currentPage === 1) throw new Error(`${SITE_NAME} latest page returned no titles.`);
    return { items: await filterSafe(items, budget), hasMore: hasNext(html) && items.length > 0 };
  }

  function parseDetailsHTML(html, id) {
    requireNotAdultPage(html);
    const title = seriesTitle(html);
    if (!title) throw new Error(`${SITE_NAME} details did not contain a title.`);
    const block = (html.match(/<div class="info_comic">([\s\S]*?)<\/div>\s*<\/div>\s*<div class="title_high">/i) || [])[1]
      || (html.match(/<div class="info_comic">([\s\S]*?)<div class="title_high">/i) || [])[1] || "";
    const field = (name) => stripHTML((block.match(new RegExp(`<div class="${name}"><b>[^<]*</b>:?([\\s\\S]*?)</div>`, "i")) || [])[1] || "").replace(/^:\s*/, "");
    const authors = [];
    for (const name of [field("autore"), field("artista")]) {
      for (const part of name.split(/\s*[,;]\s*/)) if (part && !authors.includes(part)) authors.push(part);
    }
    // The site appends an SEO keyword paragraph ("Capitoli X ITA, X capitoli sub ita ...").
    const description = field("trama").split(/\n\s*\n?\s*Capitoli [^\n]*ITA,/i)[0].trim();
    const image = siteURL((html.match(/<div class="thumbnail_comic"><img\b[^>]*src="([^"]+)"/i) || [])[1] || "");
    return {
      id,
      href: id,
      url: id,
      title,
      description,
      image,
      authors,
      author: authors.join(", "),
      genres: [],
      status: "Unknown",
    };
  }

  function parseChaptersHTML(html, slug) {
    requireNotAdultPage(html);
    const start = html.search(/<div class="list_chapter"/i);
    if (start === -1) return [];
    const chapters = [];
    const seen = new Set();
    const pattern = /<div class="title_chapter"><a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a><\/div>\s*<div class="meta_r">([\s\S]*?)<\/div>/gi;
    let match;
    const markup = html.slice(start);
    while ((match = pattern.exec(markup)) !== null) {
      let parsed;
      try { parsed = parseChapterID(siteURL(match[1])); } catch (_) { continue; }
      if (parsed.slug !== slug || seen.has(parsed.id)) continue;
      const title = stripHTML(match[2]);
      if (!title) continue;
      seen.add(parsed.id);
      chapters.push({
        id: parsed.id,
        href: parsed.id,
        url: parsed.id,
        title,
        number: parsed.number,
        releaseDate: isoDate(stripHTML(match[3])),
        language: parsed.language,
      });
    }
    return chapters
      .map((chapter, index) => ({ chapter, index }))
      .sort((a, b) => (a.chapter.number === b.chapter.number ? a.index - b.index : b.chapter.number - a.chapter.number))
      .map((entry) => entry.chapter);
  }

  function parseImagesHTML(html, slug) {
    requireNotAdultPage(html);
    const match = String(html).match(/var\s+pages\s*=\s*(\[[\s\S]*?\]);\s*(?:\r?\n|var |<\/script>)/);
    if (!match) throw new Error(`${SITE_NAME} chapter did not expose its page list.`);
    let list;
    try { list = JSON.parse(match[1]); } catch (_) { throw new Error(`${SITE_NAME} page list was unreadable.`); }
    if (!Array.isArray(list)) throw new Error(`${SITE_NAME} page list was unreadable.`);
    const pages = [];
    const seen = new Set();
    for (const entry of list) {
      if (!entry || String(entry.hidden || "0") !== "0") continue;
      const url = siteURL(entry.url);
      // Ownership: page files live under /content/comics/<series-slug>_<hash>/.
      if (!url || !new RegExp(`^${BASE_URL.replace(/\./g, "\\.")}/content/comics/${slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}_[^/]+/`, "i").test(url)) {
        throw new Error(`${SITE_NAME} chapter returned a page that does not belong to this series.`);
      }
      if (seen.has(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { ...IMAGE_HEADERS } });
    }
    return pages;
  }

  async function extractDetails(id) {
    const slug = seriesSlug(id);
    const html = await seriesPage(slug);
    requireNotAdultPage(html);
    const reason = judgeSeriesPage(html, slug);
    if (reason) throw new Error(`${SITE_NAME} series is excluded by content policy (${reason}).`);
    return parseDetailsHTML(html, `${BASE_URL}/series/${slug}`);
  }

  async function extractChapters(id) {
    const slug = seriesSlug(id);
    const html = await seriesPage(slug);
    const reason = judgeSeriesPage(html, slug);
    if (reason) throw new Error(`${SITE_NAME} series is excluded by content policy (${reason}).`);
    const chapters = parseChaptersHTML(html, slug);
    if (!chapters.length) throw new Error(`${SITE_NAME} returned no chapters for this series.`);
    return chapters;
  }

  async function extractImages(id) {
    const chapter = parseChapterID(id);
    await requireSafeSeries(chapter.slug);
    const html = await fetchHTML(chapter.id, { maxBytesHint: 4 * 1024 * 1024 });
    const pages = parseImagesHTML(html, chapter.slug);
    if (!pages.length) throw new Error(`${SITE_NAME} chapter returned no readable pages.`);
    return pages;
  }

  async function discoveryHome() {
    const budget = { checks: 0 };
    const latest = await latestFeed(1, budget);
    const series = await seriesFeed(1, budget);
    return {
      sections: [
        { id: "latest", title: "Ultime uscite", items: latest.items.slice(0, 12) },
        { id: "series", title: "Serie", items: series.items.slice(0, 12) },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const feed = String(feedID || "").toLowerCase();
    if (feed === "latest" || feed === "recent") return latestFeed(page, { checks: 0 });
    return seriesFeed(page, { checks: 0 });
  }

  // SNAPSHOT-BEGIN
  // Reviewed 2026-12-22 against every directory entry (114): 108 series pages verified clean (real series page, no adult gate), 6 hidden (adult gate shown by the site, or adult word in the name).
  const SNAPSHOT = {"reviewed":"2026-12-22","clean":"a-fairytale-for-the-demon-lord addio-eri ao-no-hako astra-lost-in-space-kanata-no-astra astro-boy azumanga-daioh bakuman-special bebe-vio-la-fenice-radiosa billion-dogs black-clover blaster-knuckle bleach bleach-hell-arc bokke-san build-king burn-the-witch butterfly-storage chingiri choujin-x cool-shock-old-b-t coppelion cradle-of-the-sea creepy-cat dai-dark dc3 death-note doraemon f-ken filament flying-witch four-knights-of-apocalypse-mokushiroku-no-yonkishi from-the-hero-in-his-past fushigi-neko-no-kyuu-chan futsuu-ni-kiite-kure gamble-fish grand-blue haikyuu hanged-doll hoshi-ni-negai-wo hunter-x-hunter ibitsu ichi-the-witch il-figlio-del-mare-sea-son imouto-e insomniacs-after-school inu-no-seikatsu jaguar jjt-christmas joreishi-rentarou-no-yakusoku jujutsu-kaisen jujutsu-kaisen-0-tokyo-toritsu-jujutsu-koutou-senmon-gakkou jujutsu-kaisen-modulo k-k-in-the-city-of-the-fog kaguya-sama-wa-kokurasetai kamisama-no-iutoori-zero kansen-rettou kikimimi-zukan-pictorial-book-of-sound kimetsu-no-yaiba-demon-slayer kingdom-of-stars kinnikuman kochikame kodomo-no-kamisama kongoh-bancho kotonoba-drive la-pioggia-si-e-fermata la-scimmia-della-montagna looking-for-group mad maou-no-musume-wa-yasashisugiru mist-story miura-memorial mutazione my-first-planet naruto-gaiden-il-vortice-nella-spirale neko-no-otera-no-chion-san ningyou-no-kuni one-piece one-piece-episode-a pi-pa-shu platinum-end poppy-s-wish questo-coccodrillo-morira-in-100-giorni ritorno-nell-ignoto sailor-moon samurai-8-hachimaruden samurai-papa saviour scientia shibatarian shingeki-no-kyojin-l-attacco-dei-giganti shuna-no-tabi shy sousou-no-frieren spirit-photographer-saburo-kono st-rs takopi-no-genzai temple the-breaker-eternal-force the-girl-i-like-forgot-her-glasses the-girl-i-like-forgot-her-glasses-side-stories the-girl-i-like-forgot-her-glasses-twitter-stories the-promised-neverland tokeijikake-no-ringo-a-clockwork-apple tsunbaka vinland-saga yokohama-kaidashi-kikou yomi-no-tsugai yugen-s-all-ghouls-homeroom","hidden":"baka-to-boing lily rabuka route-end shachiku-succubus-no-hanashi sono-il-protagonista-di-un-harem-manga-ma-sono-gay-e-ogni-giorno-e-un-inferno","covers":{"a-fairytale-for-the-demon-lord":"content/comics/a-fairytale-for-the-demon-lord_5c8e3016e21eb/thumb_thumb_aftdl.png","addio-eri":"content/comics/addio-eri_627127a500130/thumb_eri.jpg","ao-no-hako":"content/comics/ao-no-hako_5f8ab2c283b61/thumb_aonohako.jpg","astra-lost-in-space-kanata-no-astra":"content/comics/astra-lost-in-space-kanata-no-astra_5c597a9410355/thumb_astra.png","astro-boy":"content/comics/astro-boy_5c38b67caadad/thumb_astro_boy.png","azumanga-daioh":"content/comics/azumanga-daioh_5c8d03c7e76e8/thumb_azu.png","bakuman-special":"content/comics/bakuman-special_5cb79167146e1/thumb_200.png","bebe-vio-la-fenice-radiosa":"content/comics/bebe-vio-la-fenice-radiosa_60f48be89b2af/thumb_bebevio.png","billion-dogs":"content/comics/billion-dogs_5f3ef0cf4d360/thumb_billion.jpg","black-clover":"content/comics/black-clover_5c20fc5f5d696/thumb_Qq9GQBx.png","blaster-knuckle":"content/comics/blaster-knuckle_5f07478b1ce9d/thumb_bk.png","bleach":"content/comics/bleach_612b996ac3e85/thumb_bleach200x200.jpg","bleach-hell-arc":"content/comics/bleach-hell-arc_612b9c68c6afc/thumb_bleach_hell_arc.jpg","bokke-san":"content/comics/bokke-san_5bfd29abf3db4/thumb_bokke.png","build-king":"content/comics/build-king_5c38b57244a43/thumb_build.png","burn-the-witch":"content/comics/burn-the-witch_5c38b43be6d9d/thumb_burn.png","butterfly-storage":"content/comics/butterfly-storage_5f3ef58f3674a/thumb_Butterfly.png","chingiri":"content/comics/chingiri_5c38b5a6545f9/thumb_chingiri.png","choujin-x":"content/comics/choujin-x_60089471a11b7/thumb_choujinx.jpg","cool-shock-old-b-t":"content/comics/cool-shock-old-b-t_61ab4c5c152d0/thumb_coolshock.jpg","coppelion":"content/comics/coppelion_5bfd1de7bc7b2/thumb_coppelion.png","cradle-of-the-sea":"content/comics/cradle-of-the-sea_60b686cd519aa/thumb_200x200.jpg","creepy-cat":"content/comics/creepy-cat_5d4eea4a14bc5/thumb_Creepy.png","dai-dark":"content/comics/dai-dark_5c8b5d9c1bc46/thumb_daidark.jpg","dc3":"content/comics/dc3_61968653ea519/thumb_dc3.jpg","death-note":"content/comics/death-note_5e3d98c4d4ca7/thumb_death_note.jpg","doraemon":"content/comics/doraemon_5c38b63620b41/thumb_doraemon.png","f-ken":"content/comics/f-ken_5dcbb4d92d3ef/thumb_200.png","filament":"content/comics/filament_5e46aba85900f/thumb_filament200x200.png","flying-witch":"content/comics/flying-witch_5bfd1e0b0ffe3/thumb_fw.png","four-knights-of-apocalypse-mokushiroku-no-yonkishi":"content/comics/four-knights-of-apocalypse-mokushiroku-no-yonkishi_600894cfae53d/thumb_200x200.png","from-the-hero-in-his-past":"content/comics/from-the-hero-in-his-past_670e4d84b01a7/thumb_icon_reunion.jpg","fushigi-neko-no-kyuu-chan":"content/comics/fushigi-neko-no-kyuu-chan_5bfd1e54dec62/thumb_JtuJ90K.png","futsuu-ni-kiite-kure":"content/comics/futsuu-ni-kiite-kure_62d27330dbdef/thumb_furtsuu.jpg","gamble-fish":"content/comics/gamble-fish_5bfd2a4f05e21/thumb_gamble.png","grand-blue":"content/comics/grand-blue_5bfd1e79e1b38/thumb_GB.png","haikyuu":"content/comics/haikyuu_5bfd1f9cb7024/thumb_hq.png","hanged-doll":"content/comics/hanged-doll_5bfd2a822f77b/thumb_0LARxeE.png","hoshi-ni-negai-wo":"content/comics/hoshi-ni-negai-wo_5c38b764b7cc8/thumb_hoshini.png","hunter-x-hunter":"content/comics/hunter-x-hunter_5bfd1fc4e6ae0/thumb_hxh.png","ibitsu":"content/comics/ibitsu_5bfd2b23e35c3/thumb_ibitsu.png","ichi-the-witch":"content/comics/ichi-the-witch_673a045dcb3e5/thumb_Ichi200x200.jpg","il-figlio-del-mare-sea-son":"content/comics/il-figlio-del-mare-sea-son_5c38b5e655c47/thumb_ilfiglio.png","imouto-e":"content/comics/imouto-e_5c7d133aa99a5/thumb_imouto.png","insomniacs-after-school":"content/comics/insomniacs-after-school_603fa19a86aee/thumb_200x200.png","inu-no-seikatsu":"content/comics/inu-no-seikatsu_5c31f5c7e73b6/thumb_inu.png","jaguar":"content/comics/jaguar_5c38b7b252220/thumb_jaguar.png","jjt-christmas":"content/comics/jjt-christmas_5c179a82e8ed8/thumb_nataleicon.png","joreishi-rentarou-no-yakusoku":"content/comics/joreishi-rentarou-no-yakusoku_5c38b9c0d469a/thumb_joreishi.png","jujutsu-kaisen":"content/comics/jujutsu-kaisen_60ba396bdee2c/thumb_Senza_titolo-2.png","jujutsu-kaisen-0-tokyo-toritsu-jujutsu-koutou-senmon-gakkou":"content/comics/jujutsu-kaisen-0-tokyo-toritsu-jujutsu-koutou-senmon-gakkou_60ba3a470fe99/thumb_jkj0.jpg","jujutsu-kaisen-modulo":"content/comics/jujutsu-kaisen-modulo_68c5161177c51/thumb_Modulo_300x300.jpg","k-k-in-the-city-of-the-fog":"content/comics/k-k-in-the-city-of-the-fog_5bfd2b4f014f4/thumb_kk.png","kaguya-sama-wa-kokurasetai":"content/comics/kaguya-sama-wa-kokurasetai_5bfd1fe29a97e/thumb_ka.png","kamisama-no-iutoori-zero":"content/comics/kamisama-no-iutoori-zero_5bfd2b6d0a7bf/thumb_zero.png","kansen-rettou":"content/comics/kansen-rettou_5c7d151151c3d/thumb_kansen.png","kikimimi-zukan-pictorial-book-of-sound":"content/comics/kikimimi-zukan-pictorial-book-of-sound_5bfd1ffd7100a/thumb_kiki.png","kimetsu-no-yaiba-demon-slayer":"content/comics/kimetsu-no-yaiba-demon-slayer_5bfd201b4f9f4/thumb_uivO6VJ.png","kingdom-of-stars":"content/comics/kingdom-of-stars_5ccdae77a356b/thumb_200x200.png","kinnikuman":"content/comics/kinnikuman_5bfd203f9adf0/thumb_Kinni.png","kochikame":"content/comics/kochikame_5c37bb6fc3b10/thumb_Senza_titolo-1.png","kodomo-no-kamisama":"content/comics/kodomo-no-kamisama_5cd08219c5e2d/thumb_Senza_titolo-1.png","kongoh-bancho":"content/comics/kongoh-bancho_5bfd212690b8d/thumb_kongoh.png","kotonoba-drive":"content/comics/kotonoba-drive_5d5a940a80d22/thumb_Kotonoba.png","la-pioggia-si-e-fermata":"content/comics/la-pioggia-si-e-fermata_5c38ba0608b0f/thumb_lapioggia.png","la-scimmia-della-montagna":"content/comics/la-scimmia-della-montagna_5c30fec69e9fe/thumb_la_scimmiadellamontagna.png","looking-for-group":"content/comics/looking-for-group_5bfd214d22194/thumb_9kdQx60.png","mad":"content/comics/mad_669fda9a55707/thumb_Mad_200x200.jpg","maou-no-musume-wa-yasashisugiru":"content/comics/maou-no-musume-wa-yasashisugiru_63d6bc0590d4c/thumb_maou200.jpg","mist-story":"content/comics/mist-story_5bfd21694fff2/thumb_mist.png","miura-memorial":"content/comics/miura-memorial_663802ca9ef57/thumb_miura_icon.png","mutazione":"content/comics/mutazione_5c30ff455c2b8/thumb_mutazione.png","my-first-planet":"content/comics/my-first-planet_5c38ba59e1a01/thumb_myfirstplanet.png","naruto-gaiden-il-vortice-nella-spirale":"content/comics/naruto-gaiden-il-vortice-nella-spirale_64b7a887ad49c/thumb_Minato_.jpg","neko-no-otera-no-chion-san":"content/comics/neko-no-otera-no-chion-san_63d6bc22e2d96/thumb_neko200x200.png","ningyou-no-kuni":"content/comics/ningyou-no-kuni_5c38ba918264f/thumb_ningyounokuni.png","one-piece":"content/comics/one-piece_5c20fe1b74f39/thumb_CBtaBfv.png","one-piece-episode-a":"content/comics/one-piece-episode-a_5f71eb1824d03/thumb_one_piece_episode_a.jpg","pi-pa-shu":"content/comics/pi-pa-shu_5c30ff6d90de5/thumb_pipashu.png","platinum-end":"content/comics/platinum-end_5bfd218b87c4d/thumb_plati.png","poppy-s-wish":"content/comics/poppy-s-wish_5c38bac97ddba/thumb_poppy.png","questo-coccodrillo-morira-in-100-giorni":"content/comics/questo-coccodrillo-morira-in-100-giorni_5f0748ab80d3f/thumb_croc.jpg","ritorno-nell-ignoto":"content/comics/ritorno-nell-ignoto_5c30ff987d8bf/thumb_ritornonellignoto.png","sailor-moon":"content/comics/sailor-moon_5c38bafd80294/thumb_sailormoon.png","samurai-8-hachimaruden":"content/comics/samurai-8-hachimaruden_5cb76781a6076/thumb_c98426d3062d20aebeb6b9ba6d7c78cb1545573217_large.jpg","samurai-papa":"content/comics/samurai-papa_5f3ef36d12f6f/thumb_papa.jpg","saviour":"content/comics/saviour_5c38bb3ced722/thumb_saviour.png","scientia":"content/comics/scientia_5bfd2c304351d/thumb_scientia.png","shibatarian":"content/comics/shibatarian_6445792218727/thumb_shiba200x200.jpg","shingeki-no-kyojin-l-attacco-dei-giganti":"content/comics/shingeki-no-kyojin-l-attacco-dei-giganti_5c20fe343c919/thumb_nNzbthu.png","shuna-no-tabi":"content/comics/shuna-no-tabi_5bfd2c86b2223/thumb_shuna_no_tabi.png","shy":"content/comics/shy_5f344f0f0b687/thumb_01.jpg","sousou-no-frieren":"content/comics/sousou-no-frieren_5f074a424ab6a/thumb_frieren.jpg","spirit-photographer-saburo-kono":"content/comics/spirit-photographer-saburo-kono_5f8c5bfd0139f/thumb_saburokono300x300.jpg","st-rs":"content/comics/st-rs_5c8d6b017f973/thumb_stars.png","takopi-no-genzai":"content/comics/takopi-no-genzai_6217e1257a169/thumb_takopi.jpg","temple":"content/comics/temple_60b7bb86cedb7/thumb_Temple.jpg","the-breaker-eternal-force":"content/comics/the-breaker-eternal-force_600895c93ddf4/thumb_ef.png","the-girl-i-like-forgot-her-glasses":"content/comics/the-girl-i-like-forgot-her-glasses_64bcde8c7f3bd/thumb_Suki_na_Ko_ga_Megane_wo_Wasureta-5f1891e8169ba.jpg","the-girl-i-like-forgot-her-glasses-side-stories":"content/comics/the-girl-i-like-forgot-her-glasses-side-stories_650ee35d27bb0/thumb_suki_200x200.jpg","the-girl-i-like-forgot-her-glasses-twitter-stories":"content/themes/default/images/noimg.png","the-promised-neverland":"content/comics/the-promised-neverland_5bfd21b520f0c/thumb_neverland.png","tokeijikake-no-ringo-a-clockwork-apple":"content/comics/tokeijikake-no-ringo-a-clockwork-apple_5bfd21db3bd0b/thumb_tokei.png","tsunbaka":"content/comics/tsunbaka_609ccc3d7d40a/thumb_200x200.png","vinland-saga":"content/comics/vinland-saga_5bfd21fba33b5/thumb_vinland.png","yokohama-kaidashi-kikou":"content/comics/yokohama-kaidashi-kikou_5bfd2cb099d8e/thumb_WZlgNc8.png","yomi-no-tsugai":"content/comics/yomi-no-tsugai_618a9c2b4d24a/thumb_yomi200x200.jpg","yugen-s-all-ghouls-homeroom":"content/comics/yugen-s-all-ghouls-homeroom_5ed7fddbb5ad8/thumb_yugen.jpg"}};
  // SNAPSHOT-END
  const SNAPSHOT_COVERS = SNAPSHOT.covers;
  const SNAPSHOT_CLEAN = new Set(SNAPSHOT.clean.split(" ").filter(Boolean));
  const SNAPSHOT_HIDDEN = new Set(SNAPSHOT.hidden.split(" ").filter(Boolean));

  const handlers = { searchResults, extractDetails, extractChapters, extractImages, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
