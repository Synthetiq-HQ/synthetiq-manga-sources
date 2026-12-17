"use strict";

(() => {
  const BASE_URL = "https://xcomic.me";
  const NAME = "XComic";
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
  const MIN_REQUEST_SPACING = 400;
  const GET_CACHE_TTL = 45_000;
  const PAGE_SIZE = 48;
  const MAX_SOURCE_PAGES = 60;
  // The site hosts the same title in many languages and editions ("sources").
  // The module lists one English source per title, never a blend of sources.
  const ENGLISH_FLAG = "\u{1F1EC}\u{1F1E7}";
  // The site mixes adult material into its listings. This module publishes
  // only the Safe and Suggestive ratings and rejects everything else.
  const ALLOWED_RATINGS = new Set(["safe", "suggestive"]);
  const RATING_PATTERN = "Safe|Suggestive|Erotica|Pornographic";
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

  // Tags are removed without inserting spaces: the site wraps highlighted
  // search matches in inline spans that can split a single word.
  function stripHTML(value) {
    return decodeEntities(
      String(value || "")
        .replace(/<script\b[\s\S]*?<\/script>/gi, "")
        .replace(/<style\b[\s\S]*?<\/style>/gi, "")
        .replace(/<br\s*\/?\s*>/gi, "\n")
        .replace(/<[^>]+>/g, ""),
    )
      .replace(/[ \t]+/g, " ")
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

  function assertSitePage(body) {
    // Every real page of this Qwik site carries the container marker. A
    // challenge, maintenance or error page never does.
    if (!/q:container=/.test(body) || /challenge-platform|cf-turnstile|Just a moment\.\.\./i.test(body)) {
      throw new Error(`${NAME} returned a challenge or unexpected page instead of site content.`);
    }
  }

  async function fetchPage(url, maxBytesHint) {
    if (typeof globalThis.fetchv2 !== "function") {
      throw new Error(`${NAME} requires the fetchv2 bridge.`);
    }
    const cached = getCache.get(url);
    if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.body;
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1200 * (attempt - 1));
      const wait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
      if (wait > 0) await sleep(wait);
      lastRequestAt = Date.now();
      let response = null;
      try {
        response = await globalThis.fetchv2(url, DEFAULT_HEADERS, "GET", null, {
          followRedirects: true,
          maxBytesHint: maxBytesHint || 4 * 1024 * 1024,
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
      if (response.bodyDropped) {
        throw new Error(`${NAME} response was dropped: ${response.dropReason || "size policy"}.`);
      }
      const body = await responseText(response);
      if (!body) {
        lastError = new Error(`${NAME} returned an empty response.`);
        continue;
      }
      assertSitePage(body);
      if (getCache.size >= 12) getCache.delete(getCache.keys().next().value);
      getCache.set(url, { at: Date.now(), body });
      return body;
    }
    throw lastError || new Error(`${NAME} request failed.`);
  }

  function absoluteURL(value) {
    const input = String(value || "").trim();
    if (!input) return "";
    if (input.startsWith("https://")) return input;
    if (input.startsWith("//")) return `https:${input}`;
    if (input.startsWith("/")) return `${BASE_URL}${input}`;
    return "";
  }

  function titleIDFrom(value) {
    const input = String(value || "").trim();
    const match = input.match(/^(?:https:\/\/xcomic\.me)?\/?(?:title\/)?([a-z0-9]{3,12})\/?(?:[?#].*)?$/i);
    if (!match) throw new Error("Invalid XComic title identifier.");
    return match[1];
  }

  function titleURL(id) {
    return `${BASE_URL}/title/${titleIDFrom(id)}`;
  }

  function chapterURL(value) {
    const input = String(value || "").trim();
    const match = input.match(/^(?:https:\/\/xcomic\.me)?\/chapter\/([a-z0-9]{3,16})\/?(?:[?#].*)?$/i);
    if (!match) throw new Error("Invalid XComic chapter identifier.");
    return `${BASE_URL}/chapter/${match[1]}`;
  }

  function ratingAllowed(rating) {
    return ALLOWED_RATINGS.has(String(rating || "").toLowerCase());
  }

  function chapterNumber(title) {
    const match = String(title || "").match(/(?:chapter|ch\.?)\s*#?\s*([0-9]+(?:\.[0-9]+)?)/i);
    return match ? Number(match[1]) : null;
  }

  function isoDate(milliseconds) {
    const value = Number(milliseconds);
    if (!Number.isFinite(value) || value <= 0) return null;
    return new Date(value).toISOString();
  }

  // Search and listing pages: one card per title. A card starts at the cover
  // link and ends where the next cover link begins.
  function parseSearchHTML(html) {
    if (!/q:route="\/search"/.test(html)) {
      throw new Error(`${NAME} listing page was not recognised.`);
    }
    const starts = [];
    const coverPattern = /<a href="\/title\/([a-z0-9]+)"[^>]*class="block relative"[^>]*>\s*<img\b[^>]*?src="([^"]+)"/gi;
    let match;
    while ((match = coverPattern.exec(html)) !== null) {
      starts.push({ id: match[1], image: absoluteURL(decodeEntities(match[2])), index: match.index });
    }
    const items = [];
    const seen = new Set();
    let rated = 0;
    starts.forEach((start, position) => {
      const end = position + 1 < starts.length ? starts[position + 1].index : html.length;
      const card = html.slice(start.index, end);
      const titleMatch = card.match(
        /<a href="\/title\/[a-z0-9]+"[^>]*class="link link-hover link-pri[^"]*"[^>]*>([\s\S]*?)<\/a>/i,
      );
      const title = titleMatch ? stripHTML(titleMatch[1]) : "";
      const ratingMatch = card.match(new RegExp(`>\\s*(${RATING_PATTERN})\\s*<`));
      if (ratingMatch) rated += 1;
      if (!title || !ratingMatch || !ratingAllowed(ratingMatch[1])) return;
      if (seen.has(start.id)) return;
      seen.add(start.id);
      const href = titleURL(start.id);
      items.push({ id: href, href, title, image: start.image });
    });
    if (starts.length && !rated) {
      throw new Error(`${NAME} listing cards had no content rating; the page layout changed.`);
    }
    return { items, hasMore: starts.length >= PAGE_SIZE };
  }

  function parseDetailsHTML(html, id) {
    const href = titleURL(id);
    const heading = html.match(/<h1\b[^>]*>\s*<a href="\/title\/([a-z0-9]+)"[^>]*>([\s\S]*?)<\/a>\s*<\/h1>/i);
    if (!heading) throw new Error(`${NAME} details did not contain a title.`);
    if (heading[1] !== titleIDFrom(id)) throw new Error(`${NAME} returned a different title than requested.`);
    const title = stripHTML(heading[2]);
    if (!title) throw new Error(`${NAME} details did not contain a title.`);

    const infoStart = html.search(new RegExp(`font-variant-small-caps">(?:${RATING_PATTERN})<`));
    if (infoStart < 0) throw new Error(`${NAME} details did not state a content rating.`);
    const rating = html.slice(infoStart).match(new RegExp(`>(${RATING_PATTERN})<`))[1];
    if (!ratingAllowed(rating)) {
      throw new Error(`${NAME} title is rated ${rating}; this module only serves Safe and Suggestive titles.`);
    }

    const descriptionMatch = html.match(/<meta name="description" content="([\s\S]*?)"\s*(?::|>)/i);
    const description = descriptionMatch
      ? decodeEntities(descriptionMatch[1]).replace(/\s*\*Source:[^*]*\*\s*$/i, "").trim()
      : "";

    let image = "";
    const imagePattern = /<img alt="([^"]*)" src="(\/_f\/[^"]+)"/gi;
    let imageMatch;
    while ((imageMatch = imagePattern.exec(html)) !== null) {
      if (decodeEntities(imageMatch[1]) === title) {
        image = absoluteURL(imageMatch[2]);
        break;
      }
    }

    const statusMatch = html.slice(infoStart).match(
      /font-variant-small-caps">(releasing|ongoing|completed|hiatus|cancelled|canceled|upcoming|discontinued)</i,
    );
    const statusRaw = statusMatch ? statusMatch[1].toLowerCase() : "";
    const status = statusRaw === "releasing" ? "Ongoing"
      : statusRaw ? statusRaw.charAt(0).toUpperCase() + statusRaw.slice(1)
        : "Unknown";

    const genres = [];
    const afterInfo = html.slice(infoStart, infoStart + 8000);
    const separated = /<div[^>]*>\xB7<\/div>\s*<span class="whitespace-nowrap"[^>]*>([^<]*)<\/span>/g;
    let genreMatch;
    while ((genreMatch = separated.exec(afterInfo)) !== null) {
      const value = decodeEntities(genreMatch[1]).trim();
      if (value && !genres.includes(value)) genres.push(value);
    }

    return {
      id: href,
      href,
      url: href,
      title,
      description,
      image,
      authors: [],
      author: "",
      genres,
      status,
      rating,
    };
  }

  // The title page lists every source (scanlation or publisher edition).
  // Each entry: language flag, source link, then "<n> chapters".
  function parseSources(html) {
    const sources = [];
    const pattern = /<span class="font-family-NotoColorEmoji mr-1"[^>]*>([^<]*)<\/span><a href="\/source\/([a-z0-9]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    const matches = Array.from(html.matchAll(pattern));
    matches.forEach((match, position) => {
      const end = position + 1 < matches.length ? matches[position + 1].index : match.index + 4000;
      const block = html.slice(match.index, end);
      const countMatch = block.match(/([0-9][0-9,]*)\s+chapters?\b/i);
      sources.push({
        id: match[2],
        flag: match[1].trim(),
        name: stripHTML(match[3]),
        chapters: countMatch ? Number(countMatch[1].replace(/,/g, "")) : 0,
      });
    });
    return sources;
  }

  function chooseSource(sources) {
    const english = sources.filter((source) => source.flag === ENGLISH_FLAG && source.chapters > 0);
    if (!english.length) return null;
    const plain = english.filter((source) => !/colou?r/i.test(source.name));
    const pool = plain.length ? plain : english;
    return pool.reduce((best, source) => (source.chapters > best.chapters ? source : best), pool[0]);
  }

  function parseSourceChapters(html, titleID, sourceID) {
    // The source page links back to its parent title; reject anything else so
    // chapters can never come from a different series.
    const parent = html.match(/<a href="\/title\/([a-z0-9]+)"/i);
    if (!parent || parent[1] !== titleID) {
      throw new Error(`${NAME} source page does not belong to the selected title.`);
    }
    const pattern = /<a href="\/chapter\/([a-z0-9]+)"[^>]*>([^<]*)<\/a>/gi;
    const matches = Array.from(html.matchAll(pattern));
    const chapters = [];
    matches.forEach((match, position) => {
      const end = position + 1 < matches.length ? matches[position + 1].index : match.index + 1500;
      const date = html.slice(match.index, end).match(/data-time="(\d+)"/);
      const title = stripHTML(match[2]);
      if (!title) return;
      const href = `${BASE_URL}/chapter/${match[1]}`;
      chapters.push({
        id: href,
        href,
        url: href,
        title,
        number: chapterNumber(title),
        releaseDate: date ? isoDate(date[1]) : null,
        language: "en",
        sourceID,
      });
    });
    return chapters;
  }

  function lastPageNumber(html, sourceID) {
    let last = 1;
    const pattern = new RegExp(`href="/source/${sourceID}\\?page=(\\d+)"`, "g");
    let match;
    while ((match = pattern.exec(html)) !== null) last = Math.max(last, Number(match[1]));
    return Math.min(last, MAX_SOURCE_PAGES);
  }

  function parseImagesHTML(html) {
    const marker = html.match(/"imageUrls",4,\[([\s\S]*?)\],0,"[A-Za-z]+"/);
    if (!marker) return { pages: [], declared: null };
    const urls = [];
    const stringPattern = /0,("(?:[^"\\]|\\.)*")/g;
    let match;
    while ((match = stringPattern.exec(marker[1])) !== null) {
      let value = "";
      try {
        value = JSON.parse(match[1]);
      } catch (_) {
        continue;
      }
      if (/^https:\/\/[^\s"]+$/.test(value)) urls.push(value);
    }
    const declaredMatch = html.match(/"pages",0,(\d+)/);
    const pages = urls.map((url) => ({ url, headers: { ...IMAGE_HEADERS } }));
    return { pages, declared: declaredMatch ? Number(declaredMatch[1]) : null };
  }

  function listURL(query, page) {
    const currentPage = Math.max(1, Number(page) || 1);
    const params = [];
    if (query === "__feed:popular") params.push("sortby=field_follow");
    else if (query === "__feed:latest") params.push("sortby=field_update");
    else {
      const text = String(query || "").trim().slice(0, 200);
      if (text) params.push(`word=${encodeURIComponent(text)}`);
    }
    if (currentPage > 1) params.push(`page=${currentPage}`);
    return `${BASE_URL}/search${params.length ? `?${params.join("&")}` : ""}`;
  }

  async function searchResults(query, page = 1) {
    const html = await fetchPage(listURL(query, page), 4 * 1024 * 1024);
    return parseSearchHTML(html);
  }

  async function extractDetails(id) {
    const html = await fetchPage(titleURL(id), 6 * 1024 * 1024);
    return parseDetailsHTML(html, id);
  }

  async function extractChapters(id) {
    const titleID = titleIDFrom(id);
    const html = await fetchPage(titleURL(titleID), 6 * 1024 * 1024);
    // Re-run the rating gate so an unsuitable title never lists chapters.
    parseDetailsHTML(html, titleID);
    const source = chooseSource(parseSources(html));
    if (!source) throw new Error(`${NAME} has no English chapters for this title.`);

    const sourceURL = `${BASE_URL}/source/${source.id}`;
    const firstHTML = await fetchPage(sourceURL, 4 * 1024 * 1024);
    const pageCount = lastPageNumber(firstHTML, source.id);
    const chapters = [];
    const seen = new Set();
    for (let current = 1; current <= pageCount; current += 1) {
      const pageHTML = current === 1
        ? firstHTML
        : await fetchPage(`${sourceURL}?page=${current}`, 4 * 1024 * 1024);
      for (const chapter of parseSourceChapters(pageHTML, titleID, source.id)) {
        if (seen.has(chapter.id)) continue;
        seen.add(chapter.id);
        chapters.push(chapter);
      }
    }
    if (!chapters.length) throw new Error(`${NAME} returned no chapters for this title.`);
    if (chapters.length < source.chapters) {
      throw new Error(`${NAME} chapter list was incomplete (${chapters.length} of ${source.chapters}).`);
    }
    return chapters.map(({ sourceID, ...chapter }) => chapter);
  }

  async function extractImages(id) {
    const html = await fetchPage(chapterURL(id), 4 * 1024 * 1024);
    const { pages, declared } = parseImagesHTML(html);
    if (!pages.length) throw new Error(`${NAME} chapter returned no readable pages.`);
    if (declared !== null && declared !== pages.length) {
      throw new Error(`${NAME} chapter page list was incomplete (${pages.length} of ${declared}).`);
    }
    return pages;
  }

  async function discoveryHome() {
    const popular = await searchResults("__feed:popular", 1);
    const latest = await searchResults("__feed:latest", 1);
    return {
      sections: [
        { id: "popular", title: "Popular", items: popular.items },
        { id: "latest", title: "Latest Updates", items: latest.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const feed = String(feedID || "").toLowerCase() === "latest" ? "latest" : "popular";
    return searchResults(`__feed:${feed}`, page);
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
