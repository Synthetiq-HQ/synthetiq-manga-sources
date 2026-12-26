"use strict";

(() => {
  // Tritinia Scans (tritinia.org): WordPress "Madara" theme, plain HTML. A small
  // catalogue (57 titles on 26 Dec 2026). The server is sometimes slow (a page
  // can take 20 seconds), so requests are kept few.
  //
  //   listings   GET  /manga/?m_orderby=views|latest  and  /manga/page/N/?...
  //   search     GET  /?s=<query>&post_type=wp-manga
  //   title      GET  /manga/<slug>/
  //   chapters   POST /manga/<slug>/ajax/chapters/
  //   chapter    GET  /manga/<slug>/<chapter>/   (chapter_preloaded_images)
  const NAME = "Tritinia Scans";
  const BASE_URL = "https://tritinia.org";
  const SERIES_PATH = "manga";
  const HOST_PATTERN = "(?:www\\.)?tritinia\\.org";
  const DEFAULT_HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    Referer: `${BASE_URL}/`,
  };
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    Referer: `${BASE_URL}/`,
  };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_SPACING = 1000;
  const GET_CACHE_TTL = 45_000;
  const MAX_UNKNOWN_LOOKUPS = 5;
  const VERDICT_TTL = 6 * 60 * 60 * 1000;
  const getCache = new Map();
  const verdicts = new Map();
  let lastRequestAt = 0;

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', rsquo: "\u2019", lsquo: "\u2018", hellip: "\u2026" };
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_, decimal) => String.fromCodePoint(parseInt(decimal, 10)))
      .replace(/&([a-z]+);/gi, (match, name) => named[name.toLowerCase()] || match);
  }

  function stripHTML(value) {
    return decodeEntities(
      String(value || "")
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
        .replace(/<br\s*\/?\s*>/gi, "\n")
        .replace(/<\/p>/gi, "\n")
        .replace(/<[^>]+>/g, " "),
    )
      .replace(/[ \t\u00a0]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }

  function oneLine(value) {
    return stripHTML(value).replace(/\s+/g, " ").trim();
  }

  async function responseText(response) {
    if (!response) return "";
    if (typeof response.text === "function") return String(await response.text());
    return typeof response.body === "string" ? response.body : "";
  }

  function assertNotChallenge(body) {
    const head = String(body).slice(0, 6000);
    if (
      /<title>\s*(?:Just a moment|Attention Required|Access denied|Checking your browser)/i.test(head)
      || /cf-challenge|cf-turnstile|id="challenge-form"/i.test(head)
    ) {
      throw new Error(`${NAME} returned a bot-check page instead of content.`);
    }
  }

  async function fetchPage(url, method = "GET") {
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${NAME} requires the fetchv2 bridge.`);
    const cached = getCache.get(`${method} ${url}`);
    if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.body;
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1500 * (attempt - 1));
      const wait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
      // Reserve the slot before waiting so parallel calls also stay spaced out.
      lastRequestAt = Math.max(Date.now(), lastRequestAt + MIN_REQUEST_SPACING);
      if (wait > 0) await sleep(wait);
      let response = null;
      try {
        response = await globalThis.fetchv2(url, method === "POST"
          ? { ...DEFAULT_HEADERS, "Content-Type": "application/x-www-form-urlencoded", "X-Requested-With": "XMLHttpRequest" }
          : { ...DEFAULT_HEADERS }, method, method === "POST" ? "" : null, {
          followRedirects: true,
          maxBytesHint: 8 * 1024 * 1024,
          responseClass: "html",
        });
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        continue;
      }
      const status = Number(response && response.status);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        lastError = new Error(`${NAME} request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) throw new Error(`${NAME} response was dropped: ${response.dropReason || "size policy"}.`);
      const body = await responseText(response);
      if (!body) {
        lastError = new Error(`${NAME} returned an empty response.`);
        continue;
      }
      assertNotChallenge(body);
      if (getCache.size >= 16) getCache.delete(getCache.keys().next().value);
      getCache.set(`${method} ${url}`, { at: Date.now(), body });
      return body;
    }
    throw lastError || new Error(`${NAME} request failed.`);
  }

  // Strict RFC 3986: anything outside the reserved/unreserved sets is escaped;
  // existing %XX escapes are kept, a stray % becomes %25.
  function encodeStrict(value) {
    return String(value)
      .replace(/%(?![0-9A-Fa-f]{2})/g, "%25")
      .replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/gu, (character) => encodeURIComponent(character));
  }

  function queryValue(value) {
    return encodeURIComponent(String(value)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  function absoluteURL(value) {
    const input = decodeEntities(String(value || "").trim());
    if (/^https?:\/\//i.test(input)) return encodeStrict(input.replace(/^http:/i, "https:"));
    if (input.startsWith("//")) return encodeStrict(`https:${input}`);
    if (input.startsWith("/")) return encodeStrict(`${BASE_URL}${input}`);
    return "";
  }

  const SLUG = "[a-z0-9%][a-z0-9._%-]*";
  function normalizedSeriesURL(value) {
    const match = encodeStrict(String(value || "").trim())
      .match(new RegExp(`^(?:https://${HOST_PATTERN})?/${SERIES_PATH}/(${SLUG})/?(?:[?#].*)?$`, "i"));
    if (match && match[1].toLowerCase() !== "page") return `${BASE_URL}/${SERIES_PATH}/${match[1].toLowerCase()}/`;
    throw new Error(`Invalid ${NAME} series identifier.`);
  }

  function normalizedChapterURL(value) {
    const match = encodeStrict(String(value || "").trim())
      .match(new RegExp(`^(?:https://${HOST_PATTERN})?/${SERIES_PATH}/(${SLUG})/((?:${SLUG}/)?${SLUG})/?(?:[?#].*)?$`, "i"));
    if (match && match[1].toLowerCase() !== "page" && !/^ajax(?:\/|$)/i.test(match[2])) {
      return `${BASE_URL}/${SERIES_PATH}/${match[1].toLowerCase()}/${match[2].toLowerCase()}/`;
    }
    throw new Error(`Invalid ${NAME} chapter identifier.`);
  }

  function slugOf(seriesURL) {
    return (String(seriesURL).match(new RegExp(`/${SERIES_PATH}/([^/?#]+)`)) || [])[1] || "";
  }

  const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
  function parseDate(value) {
    const match = String(value || "").trim().toLowerCase().match(/^([a-z]+)\s+(\d{1,2}),\s*(\d{4})$/);
    const month = match ? MONTHS.indexOf(match[1]) + 1 : 0;
    if (!month) return null;
    return `${match[3]}-${String(month).padStart(2, "0")}-${match[2].padStart(2, "0")}`;
  }

  // --- content gate -----------------------------------------------------------
  // Adult / sexualised titles are excluded everywhere. Listing cards carry no
  // genres, so listings use a snapshot (2026-12-26) read from every
  // title page. BLOCKED (an adult genre, no genres at all, or picked out by hand
  // review) is hidden, SAFE is shown, and a title
  // in neither list is checked on its own page (at most MAX_UNKNOWN_LOOKUPS per
  // call; the rest are hidden). Details, chapters and images always re-check the
  // live title page. Unreadable genres refuse the title.
  const ADULT_GENRE_PATTERN = /adult|mature|smut|ecchi|erotic|hentai|porn|r-?18|18\+|nsfw|sexual|yaoi|yuri|sho[uj]+o.?ai|shounen.?ai|boys.?love|girls.?love|\b[bg]l\b|lemon|loli|shota|doujin|harem|gore/i;
  const ADULT_TITLE_PATTERN = /hentai|porn|\bsex(?:y|ual|ually)?\b|erotic|\bnsfw\b|\br-?18\b|\becchi\b|lolicon|shotacon|uncensored|libido|\bmilf\b/i;
  const NON_COMIC_TYPE = /novel/i;
  const SNAPSHOT_BLOCKED = new Set(`
1f6602db-faf1-4bce-b4dd-2a22d6827909
8babc997-b213-472f-953a-1d6b5eaed469
i-decided-to-kill
i-was-trash
im-in-trouble-with-she-who-has-too-much-libido
level-drain
momo-the-blood-taker
shi-ni-modori-subete-wo-sukuu-tame-ni-saikyou-he-to-itaru
the-7th-juror
we-are-living-apart-so-lets-start-my-family-again
we-may-be-an-inexperienced-couple-but
`.trim().split("\n"));
  const SNAPSHOT_SAFE = new Set(`
2cead637-a3b9-46c1-97e8-25e72d22dcfd
31c3d92e-d3f3-48c9-b151-e3e2e627acdd
33cba9e8-26bc-4c08-8496-5afae401e488
5679f153-d07e-4bd1-8960-8ce53bdcbe4b
700ea051-dc31-43a8-a386-b7709e11ca82
absolute-obedience
af6ffd91-a8e4-4c40-83c2-691a264c944f
are-you-going-to-kick-out-the-godly-artist
associate-professor-akira-takatsukis-inference
because-of-her-love-for-sake-the-otome-game-setting-was-broken-and-the-villainous-noblewoman-became-the-noblewoman-with-cheats
blue-period
bouken-ka-ni-narou-skill-board-de-dungeon-kouryaku
countach
duo-xuan-shi
ec8966ba-ec16-4351-8f88-2d3be84c884b
eden-game
evil-knight
for-certain-reasons-the-villainess-noble-lady-will-live-her-post-engagement-annulment-life-freely
i-refuse-the-duke
im-nearly-30-but-this-is-my-first-love
in-an-otome-game-world-im-a-villain-i-cant-accept-this
kekkon-shiyou-rikon-zentei-de
koi-suru-fukurahagi
live-dungeon
martial-gods-space
meng-shi-zai-shang
miracle-app-store
movies-are-real
my-girlfriend-mentally-drains-me-with-her-trivia
panfia
paperbag-kun-is-in-love
past-life-regressor
silver-plan-to-redo-from-jk
stellar-transformations
sword-legend
tanaka-ke-tensei-suru
tenshoku-no-shinden-o-hirakimashita
the-absolute-gods-game
the-condemned-villainess-goes-back-in-time-and-aims-to-become-the-ultimate-villain
the-daughter-of-the-marquis-who-was-executed-under-false-accusation-wants-to-spend-a-peaceful-life-in-the-land-protected-by-god
the-definition-of-a-top-star
the-exorcist-and-the-shikigami-of-the-twelve-heavenly-generals-in-another-world
trigger
unluckiness-to-the-strongest-man
useless-magician
yong-heng-zhi-zun
`.trim().split("\n"));

  function verdictFor(details) {
    if (!details.genres.length) return { ok: false, reason: "its genres could not be read" };
    const hit = details.genres.find((genre) => ADULT_GENRE_PATTERN.test(genre));
    if (hit) return { ok: false, reason: `it is tagged "${hit}"` };
    if (NON_COMIC_TYPE.test(details.type) || details.genres.some((genre) => NON_COMIC_TYPE.test(genre))) {
      return { ok: false, reason: "it is a novel" };
    }
    if (ADULT_TITLE_PATTERN.test(details.title)) return { ok: false, reason: "its title is adult-themed" };
    if (SNAPSHOT_BLOCKED.has(slugOf(details.href))) return { ok: false, reason: "it is on the reviewed exclusion list" };
    return { ok: true, reason: "" };
  }

  function refuse(verdict) {
    return new Error(`${NAME} title is not available in this module (adult/mature content is excluded: ${verdict.reason}).`);
  }

  // --- parsing ----------------------------------------------------------------
  // Lazy-loaded images keep the real address in data-src.
  function imageFrom(html) {
    const tag = (String(html || "").match(/<img\b[^>]*>/i) || [])[0] || "";
    return absoluteURL((tag.match(/\bdata-src=["']([^"']+)["']/i) || tag.match(/\ssrc=["']([^"']+)["']/i) || [])[1]);
  }

  function parseCards(html) {
    const items = [];
    const seen = new Set();
    for (const part of String(html || "").split(/<div class=["'](?:page-item-detail|row c-tabs-item__content)\b[^"']*["']\s*>/i).slice(1)) {
      const link = part.match(/<h3\b[^>]*>[\s\S]*?<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      let href;
      try { href = normalizedSeriesURL(decodeEntities(link[1])); } catch (_) { continue; }
      const title = oneLine(link[2]);
      if (!title || seen.has(href)) continue;
      seen.add(href);
      items.push({ id: href, href, title, image: imageFrom(part), type: "" });
    }
    return items;
  }

  function parseDetailsHTML(html, href) {
    const heading = (html.match(/<div class=["']post-title["'][^>]*>[\s\S]*?<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || "";
    const title = oneLine(heading.replace(/<span\b[\s\S]*?<\/span>/gi, " "));
    if (!title) throw new Error(`${NAME} details did not contain a title.`);
    const fields = new Map();
    for (const row of html.matchAll(/<div class=["']summary-heading["']>\s*<h5>([\s\S]*?)<\/h5>\s*<\/div>\s*<div class=["']summary-content["'][^>]*>([\s\S]*?)<\/div>/gi)) {
      fields.set(oneLine(row[1]).toLowerCase(), oneLine(row[2]));
    }
    const links = (name) => Array.from(((html.match(new RegExp(`<div class=["']${name}-content["'][^>]*>([\\s\\S]*?)</div>`, "i")) || [])[1] || "")
      .matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)).map((entry) => oneLine(entry[1])).filter(Boolean);
    const authors = links("author");
    const cover = html.match(/<div class=["']summary_image["'][^>]*>([\s\S]*?)<\/div>/i);
    return {
      id: href,
      href,
      url: href,
      title,
      description: stripHTML((html.match(/<div class=["']summary__content[^"']*["'][^>]*>([\s\S]*?)<\/div>/i) || [])[1]),
      image: imageFrom(cover && cover[1]),
      authors: Array.from(new Set([...authors, ...links("artist")])),
      author: authors[0] || "",
      genres: links("genres"),
      status: fields.get("status") || "Unknown",
      type: fields.get("type") || "",
      year: fields.get("release") || "",
    };
  }

  // A row is free only when it links to a chapter and its markup (link targets,
  // titles and visible text removed) carries no lock/coin/price marker.
  function isLockedRow(row) {
    if (/data-coin|lockedChapterModal/i.test(row)) return true;
    const tags = (row.match(/<[^>]+>/g) || []).join(" ").replace(/\b(?:href|title|data-title|alt|src)\s*=\s*(["'])[\s\S]*?\1/gi, " ");
    return /\b(?:locked|lock|fa-lock|coins?|premium|price|paid|early-access)\b/i.test(tags);
  }

  function parseChaptersHTML(html, seriesURL) {
    if (!slugOf(seriesURL)) throw new Error(`Invalid ${NAME} series identifier.`);
    const chapters = [];
    const seen = new Set();
    let locked = 0;
    for (const entry of String(html || "").matchAll(/<li\b[^>]*\bwp-manga-chapter\b[^>]*>[\s\S]*?<\/li>/gi)) {
      const row = entry[0];
      const link = row.match(/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
      if (isLockedRow(row) || !link) { locked += 1; continue; }
      let href;
      try { href = normalizedChapterURL(decodeEntities(link[1])); } catch (_) { locked += 1; continue; }
      if (!href.startsWith(seriesURL) || seen.has(href)) continue;
      seen.add(href);
      const title = oneLine(link[2]);
      if (!title) continue;
      const number = (title.match(/(?:chapter|ch\.?|episode|ep\.?)\s*([0-9]+(?:\.[0-9]+)?)/i) || title.match(/([0-9]+(?:\.[0-9]+)?)/) || [])[1];
      chapters.push({
        id: href,
        href,
        url: href,
        title,
        number: number === undefined ? null : Number(number),
        releaseDate: parseDate(oneLine((row.match(/<span class=["']chapter-release-date["'][^>]*>([\s\S]*?)<\/span>/i) || [])[1])),
        language: "en",
      });
    }
    if (!chapters.length) {
      throw new Error(locked ? `${NAME} has no free chapters for this series yet.` : `${NAME} returned no chapters for this series.`);
    }
    return chapters;
  }

  // Two reader layouts: paged chapters carry a chapter_preloaded_images array,
  // long-strip chapters carry numbered <img id=N> tags in the reading area.
  function parseImagesHTML(html) {
    const list = html.match(/chapter_preloaded_images\s*=\s*(\[[\s\S]*?\])\s*[,;]/);
    let images = [];
    if (list) {
      try { images = JSON.parse(list[1]); } catch (_) { throw new Error(`${NAME} chapter reader data was not readable.`); }
    } else {
      const start = html.search(/class=["']reading-content["']/i);
      if (start < 0) throw new Error(`${NAME} chapter page did not contain a reader.`);
      images = Array.from(html.slice(start).matchAll(/<img\b[^>]*>/gi)).map((tag) => tag[0])
        .filter((tag) => /\sid=["']?(?:image-)?\d+["'\s]/i.test(tag))
        .map((tag) => (tag.match(/\sdata-src=["']\s*([^"']+)["']/i) || tag.match(/\ssrc=["']\s*([^"']+)["']/i) || [])[1]);
    }
    const urls = Array.from(new Set(images.map(absoluteURL)));
    if (!urls.length || urls.some((url) => !url)) throw new Error(`${NAME} chapter returned no readable pages.`);
    return urls.map((url) => ({ url, headers: { ...IMAGE_HEADERS } }));
  }

  // --- handlers ---------------------------------------------------------------
  async function loadSeries(href) {
    const html = await fetchPage(href);
    const details = parseDetailsHTML(html, href);
    const verdict = verdictFor(details);
    if (verdicts.size >= 500) verdicts.delete(verdicts.keys().next().value);
    verdicts.set(slugOf(href), { at: Date.now(), verdict });
    return { html, details, verdict };
  }

  async function allowedSeries(id) {
    const series = await loadSeries(normalizedSeriesURL(id));
    if (!series.verdict.ok) throw refuse(series.verdict);
    return series;
  }

  function listURL(query, page) {
    const path = page > 1 ? `page/${page}/` : "";
    if (query.startsWith("__feed:")) {
      return `${BASE_URL}/${SERIES_PATH}/${path}?m_orderby=${query === "__feed:popular" ? "views" : "latest"}`;
    }
    return `${BASE_URL}/${path}?s=${queryValue(query.trim().slice(0, 200))}&post_type=wp-manga`;
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Math.floor(Number(page)) || 1);
    const key = String(query || "");
    if (!key.trim()) return { items: [], hasMore: false };
    const isFeed = key.startsWith("__feed:");
    const html = await fetchPage(listURL(key, currentPage));
    const cards = parseCards(html);
    if (!cards.length && (isFeed || !/class=["'][^"']*\bnot-found\b/i.test(html))) {
            throw new Error(`${NAME} listing page was not recognised.`);
    }
    const items = [];
    let lookups = 0;
    for (const card of cards) {
      const slug = slugOf(card.href);
      if (SNAPSHOT_BLOCKED.has(slug) || NON_COMIC_TYPE.test(card.type) || ADULT_TITLE_PATTERN.test(card.title)) continue;
      if (!SNAPSHOT_SAFE.has(slug)) {
        const known = verdicts.get(slug);
        let verdict = known && Date.now() - known.at < VERDICT_TTL ? known.verdict : null;
        if (!verdict) {
          if (lookups >= MAX_UNKNOWN_LOOKUPS) continue;
          lookups += 1;
          try { verdict = (await loadSeries(card.href)).verdict; } catch (_) { continue; }
        }
        if (!verdict.ok) continue;
      }
      items.push({ id: card.id, href: card.href, title: card.title, image: card.image });
    }
    return { items, hasMore: cards.length > 0 && /id=["']navigation-ajax["']|class=["'](?:nav-previous|nextpostslink)["']/i.test(html) };
  }

  async function extractDetails(id) {
    return (await allowedSeries(id)).details;
  }

  async function extractChapters(id) {
    const { details } = await allowedSeries(id);
    return parseChaptersHTML(await fetchPage(`${details.href}ajax/chapters/`, "POST"), details.href);
  }

  async function extractImages(id) {
    const href = normalizedChapterURL(id);
    // The chapter address contains its series; that series must pass the gate.
    const seriesURL = `${BASE_URL}/${SERIES_PATH}/${href.split("/")[4]}/`;
    const known = verdicts.get(slugOf(seriesURL));
    const verdict = known && Date.now() - known.at < VERDICT_TTL ? known.verdict : (await loadSeries(seriesURL)).verdict;
    if (!verdict.ok) throw refuse(verdict);
    const html = await fetchPage(href);
    const breadcrumb = (html.match(/<ol class=["']breadcrumb["'][^>]*>([\s\S]*?)<\/ol>/i) || [])[1] || "";
    if (!breadcrumb.includes(`/${SERIES_PATH}/${slugOf(seriesURL)}/`)) {
      throw new Error(`${NAME} chapter page did not match the selected title.`);
    }
    return parseImagesHTML(html);
  }

  async function discoveryHome() {
    const popular = await searchResults("__feed:popular", 1);
    const latest = await searchResults("__feed:latest", 1);
    return {
      sections: [
        { id: "popular", title: "Popular", items: popular.items },
        { id: "latest", title: "Latest updates", items: latest.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    return searchResults(String(feedID || "").toLowerCase() === "latest" ? "__feed:latest" : "__feed:popular", page);
  }

  const handlers = { searchResults, extractDetails, extractChapters, extractImages, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
