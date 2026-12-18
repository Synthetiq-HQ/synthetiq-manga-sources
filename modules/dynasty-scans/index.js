"use strict";

(() => {
  const BASE_URL = "https://dynasty-scans.com";
  const HOST = "dynasty-scans.com";
  const JSON_HEADERS = {
    Accept: "application/json",
    Referer: `${BASE_URL}/`,
  };
  const HTML_HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    Referer: `${BASE_URL}/`,
  };
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    Referer: `${BASE_URL}/`,
  };
  // Dynasty Scans is a yuri-focused catalogue that also hosts explicit work.
  // The site tags every explicit chapter/series "NSFW" (its own definition:
  // "the actual use of the tag indicates that there is nudity"). This module
  // never lists, details, or opens anything carrying that tag.
  const BLOCKED_TAG = "nsfw";
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_SPACING = 400;
  let lastRequestAt = 0;
  const feedSeen = new Map();
  // Title kinds that can be opened as a title with chapters. Doujin tags are
  // fandom groupings of unrelated works, so they are deliberately not titles.
  const COLLECTIONS = ["series", "anthologies", "issues"];
  const SLUG = "[A-Za-z0-9][A-Za-z0-9_.-]*";

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', hellip: "…", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };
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
        .replace(/<\/p>\s*/gi, "\n\n")
        .replace(/<br\s*\/?\s*>/gi, "\n")
        .replace(/<[^>]+>/g, " "),
    )
      .replace(/[ \t]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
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

  async function fetchText(url, { json = false, maxBytesHint = 4 * 1024 * 1024 } = {}) {
    if (typeof globalThis.fetchv2 !== "function") {
      throw new Error("Dynasty Scans requires the fetchv2 bridge.");
    }
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1000 * (attempt - 1));
      const spacingWait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
      if (spacingWait > 0) await sleep(spacingWait);
      lastRequestAt = Date.now();
      let response = null;
      try {
        response = await globalThis.fetchv2(
          url,
          json ? JSON_HEADERS : HTML_HEADERS,
          "GET",
          null,
          { followRedirects: true, maxBytesHint, responseClass: json ? "json" : "html" },
        );
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        continue;
      }
      const status = Number(response && response.status);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        lastError = new Error(`Dynasty Scans request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) {
        throw new Error(`Dynasty Scans response was dropped: ${response.dropReason || "size policy"}.`);
      }
      const finalUrl = String(response.finalUrl || "");
      if (finalUrl && !finalUrl.startsWith(`${BASE_URL}/`) && finalUrl !== BASE_URL) {
        throw new Error("Dynasty Scans request was redirected away from dynasty-scans.com.");
      }
      const body = await responseText(response);
      if (!body.trim()) {
        lastError = new Error("Dynasty Scans returned an empty response.");
        continue;
      }
      return body;
    }
    throw lastError || new Error("Dynasty Scans request failed.");
  }

  async function fetchJSON(url, options = {}) {
    const body = await fetchText(url, { ...options, json: true });
    let data;
    try {
      data = JSON.parse(body);
    } catch (_) {
      throw new Error("Dynasty Scans returned a non-JSON response (error or challenge page).");
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("Dynasty Scans returned an unexpected JSON shape.");
    }
    return data;
  }

  function absoluteURL(value) {
    const input = String(value || "").trim();
    if (!input) return "";
    if (input.startsWith("https://")) return input;
    if (input.startsWith("//")) return `https:${input}`;
    if (input.startsWith("/")) return `${BASE_URL}${input}`;
    return "";
  }

  function onSite(url) {
    return url === BASE_URL || url.startsWith(`${BASE_URL}/`);
  }

  // "https://dynasty-scans.com/series/slug", "/series/slug" or "series/slug".
  function parseTitleID(value) {
    const input = String(value || "").trim().replace(/[?#].*$/, "").replace(/\.json$/i, "");
    const match = input.match(
      new RegExp(`^(?:https://${HOST.replace(/\./g, "\\.")})?/?(series|anthologies|issues|chapters)/(${SLUG})/?$`, "i"),
    );
    if (!match) throw new Error("Invalid Dynasty Scans title identifier.");
    return { kind: match[1].toLowerCase(), slug: match[2] };
  }

  function parseChapterID(value) {
    const parsed = parseTitleID(value);
    if (parsed.kind !== "chapters") throw new Error("Invalid Dynasty Scans chapter identifier.");
    return parsed;
  }

  function pageURL(kind, slug) {
    return `${BASE_URL}/${kind}/${slug}`;
  }

  function tagsOf(object) {
    return Array.isArray(object && object.tags) ? object.tags.filter((tag) => tag && typeof tag === "object") : [];
  }

  function isBlocked(tags) {
    return tags.some((tag) => String(tag.name || tag.permalink || "").trim().toLowerCase() === BLOCKED_TAG
      || String(tag.permalink || "").toLowerCase() === BLOCKED_TAG);
  }

  function chapterNumber(title, permalink) {
    const fromTitle = String(title || "").match(/^\s*(?:chapter|ch\.?)\s*#?\s*([0-9]+(?:\.[0-9]+)?)/i);
    if (fromTitle) return Number(fromTitle[1]);
    const fromSlug = String(permalink || "").match(/_ch([0-9]+)(?:_([0-9]+))?$/i);
    if (fromSlug) return Number(fromSlug[2] ? `${fromSlug[1]}.${fromSlug[2]}` : fromSlug[1]);
    return null;
  }

  // ---- search / feeds ---------------------------------------------------

  function parseSearchHTML(html) {
    const items = [];
    const seen = new Set();
    const blocks = String(html || "").split(/<dd\b[^>]*>/i).slice(1);
    for (const block of blocks) {
      const end = block.indexOf("</dd>");
      const entry = end === -1 ? block : block.slice(0, end);
      const link = entry.match(
        new RegExp(`<a\\b[^>]*href="(/(?:series|anthologies|issues|chapters)/${SLUG})"[^>]*class="name"[^>]*>([\\s\\S]*?)</a>`, "i"),
      );
      if (!link) continue;
      const path = decodeEntities(link[1]);
      const parsed = parseTitleID(path);
      // Chapters of a series are reached through the series, not as titles.
      if (parsed.kind === "chapters" && /_(?:ch|vol|volume)_?[0-9]/i.test(parsed.slug)) continue;
      if (/href="\/tags\/nsfw"/i.test(entry)) continue;
      const title = stripHTML(link[2]);
      const id = pageURL(parsed.kind, parsed.slug);
      if (!title || seen.has(id)) continue;
      seen.add(id);
      items.push({ id, href: id, title, image: "" });
    }
    return { items, hasMore: /rel="next"/i.test(String(html || "")) };
  }

  async function searchPage(query, classes, page) {
    const params = classes.map((name) => `classes%5B%5D=${name}`).join("&");
    const pageParam = page > 1 ? `&page=${page}` : "";
    const html = await fetchText(`${BASE_URL}/search?q=${encodeURIComponent(query)}&${params}${pageParam}`, {
      maxBytesHint: 2 * 1024 * 1024,
    });
    if (!/<dl class=['"]chapter-list['"]/i.test(html)) {
      throw new Error("Dynasty Scans search returned an unexpected page.");
    }
    return parseSearchHTML(html);
  }

  async function searchResults(query, page = 1) {
    // The site's search treats "?" as a query operator and returns nothing for
    // titles that end in one (e.g. "Out, Or?"), so drop it before searching.
    const text = String(query || "").replace(/\?/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
    const currentPage = Math.max(1, Number(page) || 1);
    if (!text) return { items: [], hasMore: false };
    const titles = await searchPage(text, ["Series", "Anthology", "Issue"], currentPage);
    const oneShots = await searchPage(text, ["Chapter"], currentPage);
    const seen = new Set();
    const items = [];
    for (const item of titles.items.concat(oneShots.items)) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
    return { items, hasMore: titles.hasMore || oneShots.hasMore };
  }

  async function latestFeed(page) {
    const currentPage = Math.max(1, Number(page) || 1);
    const data = await fetchJSON(`${BASE_URL}/chapters/added.json?page=${currentPage}`, {
      maxBytesHint: 2 * 1024 * 1024,
    });
    if (!Array.isArray(data.chapters)) throw new Error("Dynasty Scans latest feed had no chapters.");
    if (currentPage <= 1 || !feedSeen.has("latest")) feedSeen.set("latest", new Set());
    const seen = feedSeen.get("latest");
    const items = [];
    for (const chapter of data.chapters) {
      const tags = tagsOf(chapter);
      if (isBlocked(tags)) continue;
      const seriesTag = tags.find((tag) => String(tag.type) === "Series" && tag.permalink);
      let id;
      let title;
      if (seriesTag && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(seriesTag.permalink)) {
        id = pageURL("series", seriesTag.permalink);
        title = String(seriesTag.name || chapter.series || "").trim();
      } else if (chapter.permalink && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(chapter.permalink)) {
        id = pageURL("chapters", chapter.permalink);
        title = String(chapter.title || "").trim();
      }
      if (!id || !title || seen.has(id)) continue;
      seen.add(id);
      items.push({ id, href: id, title, image: "" });
    }
    const totalPages = Number(data.total_pages) || 0;
    return { items, hasMore: totalPages > currentPage };
  }

  async function discoveryHome() {
    const latest = await latestFeed(1);
    if (!latest.items.length) throw new Error("Dynasty Scans latest feed returned no titles.");
    return { sections: [{ id: "latest", title: "Latest Updates", items: latest.items }] };
  }

  async function discoveryFeed(feedID, page = 1) {
    // The site has no popularity listing; every feed id maps to latest updates.
    void feedID;
    return latestFeed(page);
  }

  // ---- details / chapters / images -------------------------------------

  async function fetchCollection(parsed) {
    const data = await fetchJSON(`${pageURL(parsed.kind, parsed.slug)}.json`, { maxBytesHint: 8 * 1024 * 1024 });
    if (!data.name || !Array.isArray(data.taggings)) {
      throw new Error("Dynasty Scans title response was malformed.");
    }
    if (isBlocked(tagsOf(data))) {
      throw new Error("Dynasty Scans title is tagged NSFW and is excluded by this module.");
    }
    // Directory-style tags may paginate; series/anthology/issue pages do not,
    // but follow total_pages defensively so a list is never silently partial.
    const totalPages = Number(data.total_pages) || 1;
    const taggings = data.taggings.slice();
    for (let nextPage = 2; nextPage <= Math.min(totalPages, 100); nextPage += 1) {
      const more = await fetchJSON(`${pageURL(parsed.kind, parsed.slug)}.json?page=${nextPage}`, {
        maxBytesHint: 8 * 1024 * 1024,
      });
      if (!Array.isArray(more.taggings)) throw new Error("Dynasty Scans title page was malformed.");
      for (const entry of more.taggings) taggings.push(entry);
    }
    return { data, taggings };
  }

  async function fetchChapterJSON(parsed) {
    const data = await fetchJSON(`${pageURL("chapters", parsed.slug)}.json`, { maxBytesHint: 2 * 1024 * 1024 });
    if (!data.permalink || !Array.isArray(data.pages)) {
      throw new Error("Dynasty Scans chapter response was malformed.");
    }
    if (isBlocked(tagsOf(data))) {
      throw new Error("Dynasty Scans chapter is tagged NSFW and is excluded by this module.");
    }
    return data;
  }

  function namesOfType(tags, type) {
    return tags.filter((tag) => String(tag.type) === type && tag.name).map((tag) => String(tag.name).trim());
  }

  function detailsFromTags(id, title, tags, description, image) {
    const authors = namesOfType(tags, "Author");
    const genres = namesOfType(tags, "General").filter((name) => name.toLowerCase() !== BLOCKED_TAG);
    const status = namesOfType(tags, "Status")[0] || "Unknown";
    return {
      id,
      href: id,
      url: id,
      title,
      description,
      image,
      authors,
      author: authors.join(", "),
      genres,
      status,
    };
  }

  async function extractDetails(id) {
    const parsed = parseTitleID(id);
    const href = pageURL(parsed.kind, parsed.slug);
    if (parsed.kind === "chapters") {
      const chapter = await fetchChapterJSON(parsed);
      const title = String(chapter.long_title || chapter.title || "").trim();
      if (!title) throw new Error("Dynasty Scans details did not contain a title.");
      const tags = tagsOf(chapter);
      const first = chapter.pages[0] && absoluteURL(chapter.pages[0].url);
      return detailsFromTags(href, title, tags, "", first && onSite(first) ? first : "");
    }
    const { data } = await fetchCollection(parsed);
    const title = String(data.name).trim();
    if (!title) throw new Error("Dynasty Scans details did not contain a title.");
    const cover = absoluteURL(data.cover);
    return detailsFromTags(
      href,
      title,
      tagsOf(data),
      stripHTML(data.description),
      cover && onSite(cover) ? cover : "",
    );
  }

  async function extractChapters(id) {
    const parsed = parseTitleID(id);
    const href = pageURL(parsed.kind, parsed.slug);
    if (parsed.kind === "chapters") {
      const chapter = await fetchChapterJSON(parsed);
      const title = String(chapter.long_title || chapter.title || "").trim() || parsed.slug;
      return [{
        id: href,
        href,
        url: href,
        title,
        number: 1,
        releaseDate: chapter.released_on || null,
        language: "en",
      }];
    }
    const { taggings } = await fetchCollection(parsed);
    const chapters = [];
    const seen = new Set();
    for (const entry of taggings) {
      // Volume headings ({ header }) and anything without a permalink are not chapters.
      if (!entry || typeof entry !== "object" || !entry.permalink) continue;
      if (!new RegExp(`^${SLUG}$`).test(entry.permalink)) continue;
      if (isBlocked(tagsOf(entry))) continue;
      const chapterHref = pageURL("chapters", entry.permalink);
      const title = String(entry.title || "").trim();
      if (!title || seen.has(chapterHref)) continue;
      seen.add(chapterHref);
      chapters.push({
        id: chapterHref,
        href: chapterHref,
        url: chapterHref,
        title,
        number: chapterNumber(title, entry.permalink),
        releaseDate: entry.released_on || null,
        language: "en",
      });
    }
    if (!chapters.length) throw new Error("Dynasty Scans returned no readable chapters for this title.");
    // The site lists oldest first; return newest first like the other modules.
    return chapters.reverse();
  }

  async function extractImages(id) {
    const parsed = parseChapterID(id);
    const chapter = await fetchChapterJSON(parsed);
    const pages = [];
    const seen = new Set();
    for (const page of chapter.pages) {
      const url = absoluteURL(page && page.url).replace(/[^\x21-\x7e]|["<>\\^`{|}]/g, (char) => encodeURIComponent(char));
      if (!url) continue;
      if (!onSite(url)) throw new Error("Dynasty Scans chapter pointed at an unexpected image host.");
      if (seen.has(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { ...IMAGE_HEADERS } });
    }
    if (!pages.length) throw new Error("Dynasty Scans chapter returned no readable pages.");
    return pages;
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
