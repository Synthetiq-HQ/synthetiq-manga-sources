"use strict";

(() => {
  const BASE_URL = "https://thesololevelingmanga.info";
  const SERIES_TITLE = "Solo Leveling";
  const SERIES_SLUG = "solo-leveling";
  const DEFAULT_HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    Referer: `${BASE_URL}/`,
  };
  const RETRYABLE_STATUS = new Set([403, 408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const MAX_CHAPTER_PAGES = 10;
  const HOME_CACHE_TTL = 60_000;
  let homeCache = { at: 0, value: null };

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
      .replace(/[ \t]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }

  function attribute(tag, name) {
    const match = String(tag || "").match(
      new RegExp(`\\b${name}\\s*=\\s*(["']?)([^"'\\s>]+)\\1`, "i"),
    );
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

  async function fetchDirect(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") {
      throw new Error(`${SERIES_TITLE} requires the fetchv2 bridge.`);
    }
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1200 * (attempt - 1));
      let response = null;
      try {
        response = await globalThis.fetchv2(
          url,
          { ...DEFAULT_HEADERS, ...(options.headers || {}) },
          options.method || "GET",
          options.body || null,
          {
            followRedirects: true,
            maxBytesHint: options.maxBytesHint || null,
            responseClass: options.responseClass || "html",
          },
        );
      } catch (error) {
        // Bridge/network failures (timeouts, aborted sockets) are transient.
        lastError = error instanceof Error ? error : new Error(String(error));
        continue;
      }
      const status = Number(response && response.status);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        lastError = new Error(`${SERIES_TITLE} request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) {
        throw new Error(`${SERIES_TITLE} response was dropped: ${response.dropReason || "size policy"}.`);
      }
      const body = await responseText(response);
      if (body) return { body, finalUrl: response.finalUrl || url };
      lastError = new Error(`${SERIES_TITLE} returned an empty response.`);
    }
    throw lastError || new Error(`${SERIES_TITLE} request failed.`);
  }

  function absoluteURL(value, base = BASE_URL) {
    const input = String(value || "").trim().replace(/&amp;/g, "&");
    if (!input) return "";
    if (input.startsWith("https://")) return input.split("#")[0];
    if (input.startsWith("//")) return `https:${input}`.split("#")[0];
    if (input.startsWith("/")) {
      // Root-relative links resolve against the origin: the homepage now
      // redirects to "/manga/", which must not prefix chapter paths.
      const origin = (String(base).match(/^https:\/\/[^/?#]+/i) || [BASE_URL])[0];
      return `${origin}${input}`.split("#")[0];
    }
    return `${base.replace(/\/+$/, "")}/${input}`.split("#")[0];
  }

  function chapterNumber(href, title) {
    const fromHref = String(href || "").match(/chapter[- ]([0-9]+(?:\.[0-9]+)?)/i)
      || String(href || "").match(/ch[-_]?([0-9]+(?:\.[0-9]+)?)/i);
    if (fromHref) return Number(fromHref[1]);
    const fromTitle = String(title || "").match(/(?:chapter|ch\.?)[\s#:-]*([0-9]+(?:\.[0-9]+)?)/i);
    return fromTitle ? Number(fromTitle[1]) : null;
  }

  function isChapterURL(url) {
    const value = String(url || "").toLowerCase().split("#")[0];
    if (!/(?:chapter|ch)[-_ ]?\d/i.test(value)) return false;
    if (/\/(?:tag|genre|author|page|wp-content|login|register|feed|comment)\//i.test(value)) return false;
    // The successor site dropped the "/manga/" prefix and serves bare
    // "<slug>-chapter-<n>" slugs; the old prefixed shape still passes too.
    return new RegExp(`/${SERIES_SLUG}-chapter-\\d`, "i").test(value);
  }

  function parseChaptersHTML(html, base) {
    const chapters = [];
    const seen = new Set();
    const pattern = /href=(["']?)(https?:\/\/[^"'>\s]+|\/[^"'>\s]*)\1/gi;
    let match;
    while ((match = pattern.exec(html)) !== null) {
      const href = absoluteURL(decodeEntities(match[2]), base);
      if (!isChapterURL(href) || seen.has(href)) continue;
      const number = chapterNumber(href, "");
      const title = number == null ? "Chapter" : `Chapter ${number}`;
      chapters.push({
        id: href,
        href,
        url: href,
        title,
        number,
        releaseDate: null,
        language: "en",
      });
      seen.add(href);
    }
    chapters.sort((left, right) => {
      const a = left.number == null ? -1 : left.number;
      const b = right.number == null ? -1 : right.number;
      return b - a;
    });
    return chapters;
  }

  function chapterPageURL(html, base, state) {
    // The successor site pages its chapter grid through WordPress query-loop
    // links ("?query-N-page=M"). Follow the next page number one hop at a
    // time, keeping the query-block parameter stable across hops.
    const pattern = /href=["']([^"']*query-(\d+)-page=(\d+)[^"']*)["']/gi;
    let best = null;
    for (const match of String(html || "").matchAll(pattern)) {
      const page = Number(match[3]);
      if (state.param && match[2] !== state.param) continue;
      if (!(page > state.page)) continue;
      if (!best || page < best.page) {
        best = { url: absoluteURL(decodeEntities(match[1]), base), page, param: match[2] };
      }
    }
    return best;
  }

  function parseCover(html, base) {
    // Prefer explicit social/card art, never page scans or multi-thousand-pixel chapter thumbs.
    const og = decodeEntities((html.match(/og:image" content="([^"]+)"/i) || [])[1] || "");
    if (og.startsWith("https://") && !/logo|icon|sprite|banner|advert|sponsor|promo|survey/i.test(og)) return og;
    const twitter = decodeEntities((html.match(/twitter:image[^>]*content="([^"]+)"/i) || [])[1] || "");
    if (twitter.startsWith("https://") && !/logo|icon|sprite|banner|advert|sponsor|promo|survey/i.test(twitter)) return twitter;

    const candidates = Array.from(
      html.matchAll(/(?:data-src|src)=["']?(https?:\/\/[^"'\s>]+\.(?:jpg|jpeg|png|webp|avif))/gi),
    ).map((entry) => absoluteURL(entry[1], base));

    const scored = candidates
      .filter((url) => url.startsWith("https://"))
      .filter((url) => !/logo|icon|emoji|avatar|sprite|gravatar|adservice|doubleclick|favicon|banner|advert|sponsor|promo|survey/i.test(url))
      // Skip chapter-page style assets and extreme WordPress derivatives.
      .filter((url) => !/chapter-\d|\/\d{2,4}-[a-z0-9-]+-chapter/i.test(url))
      .filter((url) => !/[_-]\d{2,4}x\d{2,5}(?:[_-][0-9a-z-]+)*\.(?:jpg|jpeg|png|webp|avif)(?:\?|$)/i.test(url) || /cover/i.test(url))
      .map((url) => {
        let score = 0;
        if (/cover/i.test(url)) score += 50;
        if (/thumbnail|poster|featured/i.test(url)) score += 20;
        if (/uploads\/\d{4}\//i.test(url)) score += 5;
        // Prefer moderate dimensions when encoded in the filename.
        const dim = url.match(/(\d{3,4})x(\d{3,4})/i);
        if (dim) {
          const w = Number(dim[1]);
          const h = Number(dim[2]);
          if (w <= 800 && h <= 1200) score += 10;
          if (h > 2000 || w > 2000) score -= 40;
        }
        return { url, score };
      })
      .sort((a, b) => b.score - a.score);

    if (scored.length) return scored[0].url;
    return og.startsWith("https://") ? og : "";
  }

  function parseDescription(html) {
    const meta = decodeEntities((html.match(/name=["']description["'] content=["']([^"']*)["']/i) || [])[1] || "");
    if (meta) return meta;
    const paragraph = html.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i);
    return paragraph ? stripHTML(paragraph[1]).slice(0, 1200) : "";
  }

  function parseImagesHTML(html, pageURL) {
    const pages = [];
    const seen = new Set();
    const pattern = /<img\b[^>]*>/gi;
    let match;
    while ((match = pattern.exec(html)) !== null) {
      const tag = match[0];
      const url = absoluteURL(
        attribute(tag, "data-src")
          || attribute(tag, "data-lazy-src")
          || attribute(tag, "src"),
        pageURL,
      );
      if (!url.startsWith("https://") || seen.has(url)) continue;
      if (/logo|icon|emoji|avatar|sprite|gravatar|adservice|doubleclick|banner|advert|sponsor|promo|survey/i.test(url)) continue;
      if (/data:image\//i.test(url)) continue;
      if (!/\.(?:jpg|jpeg|png|webp|avif|gif)(?:\?|$)/i.test(url) && !/\/uploads\//i.test(url)) continue;
      // Skip tiny WordPress thumbnails when a full-size sibling exists later.
      if (/[_-]\d{2,4}x\d{2,5}(?:[_-][0-9a-z-]+)*\.(?:jpg|jpeg|png|webp|avif)(?:\?|$)/i.test(url)) continue;
      pages.push({
        url,
        headers: {
          Accept: "image/avif,image/webp,image/*,*/*",
          Referer: `${BASE_URL}/`,
        },
      });
      seen.add(url);
    }
    return pages;
  }

  function seriesIdentity(cover = "") {
    const href = `${BASE_URL.replace(/\/+$/, "")}/`;
    return {
      id: href,
      href,
      url: href,
      title: SERIES_TITLE,
      image: cover,
      description: "",
      authors: [],
      author: "",
      genres: [],
      status: "Unknown",
    };
  }

  async function loadHome(forceRefresh = false) {
    if (!forceRefresh && homeCache.value && Date.now() - homeCache.at < HOME_CACHE_TTL) {
      return homeCache.value;
    }
    const value = await fetchDirect(`${BASE_URL.replace(/\/+$/, "")}/`, { maxBytesHint: 4 * 1024 * 1024 });
    homeCache = { at: Date.now(), value };
    return value;
  }

  async function searchResults(query, page = 1) {
    if (Number(page) > 1) return { items: [], hasMore: false };
    const home = await loadHome();
    const cover = parseCover(home.body, home.finalUrl || BASE_URL);
    const identity = seriesIdentity(cover);
    const item = {
      id: identity.id,
      href: identity.href,
      title: identity.title,
      image: identity.image,
    };
    const q = String(query || "").trim().toLowerCase();
    if (q && q !== "__feed:popular" && q !== "__feed:latest") {
      const hay = `${SERIES_TITLE} ${SERIES_SLUG}`.toLowerCase();
      if (!q.split(/\s+/).every((token) => hay.includes(token) || token.length < 2)) {
        return { items: [], hasMore: false };
      }
    }
    return { items: [item], hasMore: false };
  }

  async function extractDetails(id) {
    const home = await loadHome();
    const base = home.finalUrl || BASE_URL;
    const cover = parseCover(home.body, base);
    const title =
      stripHTML((home.body.match(/og:title" content="([^"]+)"/i) || [])[1] || "")
      || stripHTML((home.body.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || "")
      || SERIES_TITLE;
    return {
      ...seriesIdentity(cover),
      id: `${BASE_URL.replace(/\/+$/, "")}/`,
      href: `${BASE_URL.replace(/\/+$/, "")}/`,
      url: `${BASE_URL.replace(/\/+$/, "")}/`,
      title: title.toLowerCase().includes(SERIES_TITLE.toLowerCase()) ? SERIES_TITLE : (title || SERIES_TITLE),
      description: parseDescription(home.body),
      status: /complete/i.test(home.body) ? "Completed" : "Ongoing",
    };
  }

  async function extractChapters(id) {
    let home = null;
    let chapters = [];
    // A burst-rate-limited or interstitial homepage can parse to zero links;
    // re-fetch fresh copies before declaring the series empty.
    for (let attempt = 1; attempt <= MAX_ATTEMPTS && !chapters.length; attempt += 1) {
      if (attempt > 1) await sleep(1200 * (attempt - 1));
      home = await loadHome(attempt > 1);
      chapters = parseChaptersHTML(home.body, home.finalUrl || BASE_URL);
    }
    if (!chapters.length) {
      throw new Error(`${SERIES_TITLE} homepage returned no chapter links.`);
    }

    // The homepage only lists the newest slice of chapters; older entries
    // live on the site's query-loop pages ("?query-N-page=M"). Walk that
    // chain so the list stays complete, bounded and deduplicated.
    const seen = new Set(chapters.map((chapter) => chapter.id));
    const state = { page: 1, param: null };
    const visited = new Set();
    let next = chapterPageURL(home.body, home.finalUrl || BASE_URL, state);
    for (let step = 0; next && step < MAX_CHAPTER_PAGES && !visited.has(next.url); step += 1) {
      visited.add(next.url);
      state.page = next.page;
      state.param = next.param;
      let payload = null;
      try {
        payload = await fetchDirect(next.url, { maxBytesHint: 4 * 1024 * 1024 });
      } catch (error) {
        break;
      }
      let added = 0;
      for (const chapter of parseChaptersHTML(payload.body, payload.finalUrl || next.url)) {
        if (seen.has(chapter.id)) continue;
        seen.add(chapter.id);
        chapters.push(chapter);
        added += 1;
      }
      if (!added) break;
      next = chapterPageURL(payload.body, payload.finalUrl || next.url, state);
    }

    chapters.sort((left, right) => {
      const a = left.number == null ? -1 : left.number;
      const b = right.number == null ? -1 : right.number;
      return b - a;
    });
    return chapters;
  }

  async function extractImages(id) {
    const input = String(id || "").trim();
    if (!isChapterURL(input) && !/https?:\/\//i.test(input)) {
      throw new Error(`Invalid ${SERIES_TITLE} chapter identifier.`);
    }
    const url = absoluteURL(input);
    let pages = [];
    // Interstitial or rate-limited chapter pages can parse to zero images;
    // retry before turning a transient empty page into a hard failure.
    for (let attempt = 1; attempt <= MAX_ATTEMPTS && !pages.length; attempt += 1) {
      if (attempt > 1) await sleep(1200 * (attempt - 1));
      const page = await fetchDirect(url, { maxBytesHint: 4 * 1024 * 1024 });
      pages = parseImagesHTML(page.body, page.finalUrl || url);
    }
    if (!pages.length) {
      throw new Error(`${SERIES_TITLE} chapter returned no readable page images.`);
    }
    return pages;
  }

  async function discoveryHome() {
    const search = await searchResults("__feed:popular", 1);
    return {
      sections: [
        { id: "popular", title: SERIES_TITLE, items: search.items },
        { id: "latest", title: "Latest", items: search.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    return searchResults(`__feed:${String(feedID || "popular").toLowerCase()}`, page);
  }

  const handlers = {
    searchResults,
    extractDetails,
    extractChapters,
    extractImages,
    discoveryHome,
    discoveryFeed,
  };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();

