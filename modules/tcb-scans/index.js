"use strict";

(() => {
  const BASE_URL = "https://tcbonepiecechapters.com";
  const IMAGE_HOST = "cdn.onepiecechapters.com";
  const NAME = "TCB Scans";
  const DEFAULT_HEADERS = { Accept: "text/html,application/xhtml+xml", Referer: `${BASE_URL}/` };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const CACHE_TTL = 60_000;

  // Reviewed snapshot (22 Dec 2026): every series on the site's /projects list was
  // checked by hand and is a mainstream, all-ages-to-teen shonen/seinen title with no
  // adult marker. The site has no genre or rating data, so this list IS the safety
  // check: a series that is not listed here is hidden everywhere (fail-closed).
  const REVIEWED_SERIES = {
    1: "ace-novel-manga-adaptation",
    2: "bleach",
    3: "black-clover",
    4: "jujutsu-kaisen",
    5: "one-piece",
    6: "my-hero-academia",
    8: "attack-on-titan",
    9: "build-king",
    10: "one-punch-man",
    11: "haikyu-special",
    12: "one-piece-nami-vs-kalifa-by-boichi",
    13: "chainsaw-man",
    15: "hunter-x-hunter",
    19: "demon-slayer-kimetsu-no-yaiba",
    23: "spy-x-family",
    24: "black-clover-gaiden-quartet-knights",
    25: "my-hero-academia-one-shot-you-re-next",
    26: "fan-letter-spin-off",
    27: "jujutsu-kaisen-modulo",
  };
  // Defence in depth: even a reviewed series is refused if its live page names one of these.
  const ADULT_PATTERN = /\b(hentai|ecchi|smut|erotic|erotica|porn|pornographic|nsfw|xxx|adult|mature|18\s*\+|sexual|explicit|doujinshi|lolicon|shotacon|incest)\b/i;

  const cache = new Map();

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
    return decodeEntities(String(value || "").replace(/<script\b[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " "))
      .replace(/\s+/g, " ")
      .trim();
  }

  function attribute(tag, name) {
    const match = String(tag || "").match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
    return match ? decodeEntities((match[1] !== undefined ? match[1] : match[2]).trim()) : "";
  }

  // Strict RFC 3986 output: keep existing percent escapes, escape everything else unsafe.
  function strictURL(value) {
    return String(value)
      .replace(/%(?![0-9A-Fa-f]{2})/g, "%25")
      .replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/g, (character) => encodeURIComponent(character));
  }

  function absoluteURL(value) {
    const input = decodeEntities(value).trim();
    if (!input) return "";
    let url = "";
    if (input.startsWith("https://")) url = input;
    else if (input.startsWith("//")) url = `https:${input}`;
    else if (input.startsWith("/")) url = `${BASE_URL}${input}`;
    else return "";
    return strictURL(url.split("#")[0]);
  }

  async function fetchHTML(url, maxBytesHint = 8 * 1024 * 1024) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${NAME} requires the fetchv2 bridge.`);
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1000 * (attempt - 1));
      let response;
      try {
        response = await globalThis.fetchv2(url, DEFAULT_HEADERS, "GET", null, {
          followRedirects: true,
          maxBytesHint,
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
      let body = "";
      if (typeof response.text === "function") body = await response.text();
      if (typeof body !== "string" || !body) body = typeof response.body === "string" ? response.body : "";
      if (!body) {
        lastError = new Error(`${NAME} returned an empty response.`);
        continue;
      }
      if (/cf-browser-verification|challenge-platform|cf-turnstile|Just a moment\.\.\./i.test(body)) {
        throw new Error(`${NAME} is showing a bot-check page.`);
      }
      return { body, finalUrl: response.finalUrl || url };
    }
    throw lastError || new Error(`${NAME} request failed.`);
  }

  async function cached(url) {
    const hit = cache.get(url);
    if (hit && Date.now() - hit.at < CACHE_TTL) return hit.value;
    const value = await fetchHTML(url);
    cache.set(url, { at: Date.now(), value });
    if (cache.size > 6) cache.delete(cache.keys().next().value);
    return value;
  }

  function seriesRef(value) {
    const match = String(value || "").trim().match(/^(?:https:\/\/tcbonepiecechapters\.com)?\/mangas\/(\d+)\/([a-z0-9-]+)\/?(?:[?#].*)?$/i);
    if (!match) return null;
    const number = Number(match[1]);
    const slug = match[2].toLowerCase();
    if (REVIEWED_SERIES[number] !== slug) return null;
    return { number, slug, url: `${BASE_URL}/mangas/${number}/${slug}` };
  }

  function chapterRef(value) {
    const match = String(value || "").trim().match(/^(?:https:\/\/tcbonepiecechapters\.com)?\/chapters\/(\d+)\/([a-z0-9][a-z0-9.-]*)\/?(?:[?#].*)?$/i);
    if (!match) return null;
    return { number: match[1], slug: match[2], url: `${BASE_URL}/chapters/${match[1]}/${match[2]}` };
  }

  function requireSeries(id) {
    const ref = seriesRef(id);
    if (!ref) throw new Error(`Invalid or unreviewed ${NAME} series identifier.`);
    return ref;
  }

  function chapterNumber(title, slug) {
    const fromTitle = String(title || "").match(/chapter\s*#?\s*([0-9]+(?:\.[0-9]+)?)/i);
    if (fromTitle) return Number(fromTitle[1]);
    const fromSlug = String(slug || "").match(/chapter-([0-9]+(?:\.[0-9]+)?)/i);
    return fromSlug ? Number(fromSlug[1]) : null;
  }

  function parseProjects(html) {
    const items = [];
    const seen = new Set();
    const pattern = /<a\s+href="(\/mangas\/\d+\/[a-z0-9-]+)"\s*><img\b([^>]*)>\s*<\/a>[\s\S]*?<a\b[^>]*href="\1"[^>]*>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = pattern.exec(html)) !== null) {
      const ref = seriesRef(match[1]);
      if (!ref || seen.has(ref.url)) continue;
      const title = stripHTML(match[3]);
      if (!title || ADULT_PATTERN.test(title)) continue;
      seen.add(ref.url);
      const image = absoluteURL(attribute(match[2], "src"));
      items.push({ id: ref.url, href: ref.url, title, image: image.startsWith(`https://${IMAGE_HOST}/`) ? image : "" });
    }
    return items;
  }

  function matchesQuery(item, query) {
    const q = String(query || "").trim().toLowerCase();
    if (!q || q.startsWith("__feed:")) return true;
    const hay = `${item.title} ${item.id.split("/").pop().replace(/-/g, " ")}`.toLowerCase();
    return q.split(/\s+/).filter(Boolean).every((token) => hay.includes(token));
  }

  function latestSeriesOrder(homeHTML) {
    const slugs = Object.entries(REVIEWED_SERIES).sort((a, b) => b[1].length - a[1].length);
    const order = [];
    const pattern = /href="\/chapters\/\d+\/([a-z0-9][a-z0-9.-]*)"/gi;
    let match;
    while ((match = pattern.exec(homeHTML)) !== null) {
      const owner = slugs.find(([, slug]) => match[1].startsWith(`${slug}-chapter`) || match[1].startsWith(`${slug}-`));
      if (owner && !order.includes(Number(owner[0]))) order.push(Number(owner[0]));
    }
    return order;
  }

  async function listProjects() {
    const page = await cached(`${BASE_URL}/projects`);
    const items = parseProjects(page.body);
    if (!items.length) throw new Error(`${NAME} project list returned no reviewed series.`);
    return items;
  }

  async function searchResults(query, page = 1) {
    if (Number(page) > 1) return { items: [], hasMore: false };
    let items = (await listProjects()).filter((item) => matchesQuery(item, query));
    if (String(query || "").trim().toLowerCase() === "__feed:latest") {
      const order = latestSeriesOrder((await cached(`${BASE_URL}/`)).body);
      const rank = (item) => {
        const index = order.indexOf(Number(item.id.match(/\/mangas\/(\d+)\//)[1]));
        return index < 0 ? order.length : index;
      };
      items = items.map((item, index) => ({ item, index })).sort((a, b) => rank(a.item) - rank(b.item) || a.index - b.index).map((entry) => entry.item);
    }
    return { items, hasMore: false };
  }

  async function extractDetails(id) {
    const ref = requireSeries(id);
    const page = await fetchHTML(ref.url);
    const title = stripHTML((page.body.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || "");
    if (!title) throw new Error(`${NAME} series page has no title.`);
    const description = stripHTML((page.body.match(/<h1\b[\s\S]*?<\/h1>\s*<p\b[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || "");
    if (ADULT_PATTERN.test(`${title} ${description}`)) throw new Error(`${NAME} series was excluded by the adult/mature content policy.`);
    let image = "";
    const cover = page.body.match(/<img\b[^>]*src="https:\/\/cdn\.onepiecechapters\.com\/[^"]*"[^>]*height="325"[^>]*>/i);
    if (cover) image = absoluteURL(attribute(cover[0], "src"));
    return {
      id: ref.url,
      href: ref.url,
      url: ref.url,
      title,
      image,
      description,
      authors: [],
      author: "",
      genres: [],
      status: "Unknown",
    };
  }

  async function extractChapters(id) {
    const ref = requireSeries(id);
    const page = await fetchHTML(ref.url);
    if (ADULT_PATTERN.test(stripHTML((page.body.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || ""))) {
      throw new Error(`${NAME} series was excluded by the adult/mature content policy.`);
    }
    const start = page.body.indexOf("List of Chapters");
    const section = start >= 0 ? page.body.slice(start) : "";
    const chapters = [];
    const seen = new Set();
    const pattern = /<a\s+href="(\/chapters\/\d+\/[a-z0-9][a-z0-9.-]*)"[^>]*>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = pattern.exec(section)) !== null) {
      const chapter = chapterRef(match[1]);
      // Ownership: a chapter belongs to this series only when its slug starts with the series slug.
      if (!chapter || seen.has(chapter.url) || !chapter.slug.startsWith(`${ref.slug}-`)) continue;
      const lines = Array.from(match[2].matchAll(/<div\b[^>]*>([\s\S]*?)<\/div>/gi)).map((entry) => stripHTML(entry[1])).filter(Boolean);
      const number = chapterNumber(lines[0], chapter.slug);
      const label = number == null ? (lines[0] || "Chapter") : `Chapter ${number}`;
      seen.add(chapter.url);
      chapters.push({
        id: chapter.url,
        href: chapter.url,
        url: chapter.url,
        title: lines[1] ? `${label} - ${lines[1]}` : label,
        number,
        releaseDate: null,
        language: "en",
      });
    }
    if (!chapters.length) throw new Error(`${NAME} series page returned no chapters.`);
    return chapters;
  }

  async function extractImages(id) {
    const chapter = chapterRef(id);
    if (!chapter) throw new Error(`Invalid ${NAME} chapter identifier.`);
    const page = await fetchHTML(chapter.url);
    const owner = seriesRef((page.body.match(/<a\s+href="(\/mangas\/\d+\/[a-z0-9-]+)"[^>]*>\s*View All Chapters/i) || [])[1]);
    if (!owner) throw new Error(`${NAME} chapter does not belong to a reviewed series.`);
    if (!chapter.slug.startsWith(`${owner.slug}-`)) throw new Error(`${NAME} chapter does not belong to its series.`);
    const title = stripHTML((page.body.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || "");
    if (ADULT_PATTERN.test(title)) throw new Error(`${NAME} chapter was excluded by the adult/mature content policy.`);
    const pages = [];
    const seen = new Set();
    for (const tag of page.body.match(/<img\b[^>]*>/gi) || []) {
      if (!/\bfixed-ratio-content\b/.test(attribute(tag, "class"))) continue;
      const url = absoluteURL(attribute(tag, "src"));
      if (!url.startsWith(`https://${IMAGE_HOST}/`) || seen.has(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { Accept: "image/avif,image/webp,image/*,*/*", Referer: `${BASE_URL}/` } });
    }
    if (!pages.length) throw new Error(`${NAME} chapter returned no readable page images.`);
    return pages;
  }

  async function discoveryHome() {
    const popular = await searchResults("__feed:popular", 1);
    const latest = await searchResults("__feed:latest", 1);
    return {
      sections: [
        { id: "popular", title: "Popular", items: popular.items },
        { id: "latest", title: "Latest", items: latest.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const feed = String(feedID || "popular").toLowerCase() === "latest" ? "latest" : "popular";
    return searchResults(`__feed:${feed}`, page);
  }

  const handlers = { searchResults, extractDetails, extractChapters, extractImages, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
