"use strict";

// Christian Classics Ethereal Library (CCEL) publication source.
//
// CCEL publishes public-domain (mostly) Christian classics. Each work page lists
// the formats the library itself generates for free (no login/donation):
// ePub, PDF, plain text, Word and ThML. The Books reader consumes EPUB/PDF, so a
// work is only shown when CCEL's own "Browse by format" indexes list it under
// ePub or PDF. Works that only offer text/Word/HTML are hidden.
//
// Etiquette: robots.txt asks generic clients for a 10 second crawl delay. The
// module therefore never crawls; it loads the two format indexes once per session
// (one request each), searches them locally, and makes at most one request per
// user action afterwards (a work page or a single search page), spaced >= 1s.
(() => {
  const BASE_URL = "https://www.ccel.org";
  const ALT_HOST = "https://ccel.org";
  const PAGE_SIZE = 20;
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_GAP_MS = 1000;
  const MIN_INDEX_ENTRIES = 25;
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const DEFAULT_HEADERS = {
    Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
    Referer: `${BASE_URL}/`,
  };
  const detailCache = new Map();
  let catalogue = null;
  let catalogueLoading = null;
  let lastRequestAt = 0;

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', rsquo: "\u2019", lsquo: "\u2018", ldquo: "\u201c", rdquo: "\u201d", mdash: "\u2014", ndash: "\u2013", hellip: "\u2026" };
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_, decimal) => String.fromCodePoint(parseInt(decimal, 10)))
      .replace(/&([a-z]+);/gi, (match, name) => named[name.toLowerCase()] || match);
  }

  function stripHTML(value) {
    return decodeEntities(
      String(value || "")
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<br\s*\/?\s*>/gi, "\n")
        .replace(/<\/p>/gi, "\n\n")
        .replace(/<[^>]+>/g, ""),
    )
      .replace(/[ \t\r\f\v]+/g, " ")
      .replace(/ *\n */g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function oneLine(value) {
    return stripHTML(value).replace(/\s+/g, " ").trim();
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

  function assertSiteHost(response) {
    const finalURL = String(response && (response.finalUrl || response.finalURL) || "");
    if (finalURL && !/^https:\/\/(?:www\.)?ccel\.org\//i.test(finalURL)) {
      throw new Error("CCEL request was redirected away from ccel.org.");
    }
  }

  function assertNotChallenge(html) {
    if (/cf-browser-verification|challenge-platform|Just a moment\.\.\.|g-recaptcha|cf-turnstile/i.test(html)) {
      throw new Error("CCEL returned a bot-check page.");
    }
  }

  async function fetchHTML(url, maxBytesHint = 2 * 1024 * 1024) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error("CCEL requires the fetchv2 bridge.");
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const wait = lastRequestAt + (attempt > 1 ? 1500 * (attempt - 1) : MIN_REQUEST_GAP_MS) - Date.now();
      if (wait > 0) await sleep(wait);
      let response = null;
      try {
        lastRequestAt = Date.now();
        response = await globalThis.fetchv2(url, { ...DEFAULT_HEADERS }, "GET", null, {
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
        lastError = new Error(`CCEL request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) throw new Error(`CCEL response was dropped: ${response.dropReason || "size policy"}.`);
      assertSiteHost(response);
      const html = await responseText(response);
      if (!html || html.length < 200) throw new Error("CCEL returned an empty page.");
      assertNotChallenge(html);
      return html;
    }
    throw lastError || new Error("CCEL request failed.");
  }

  function normalizeID(value) {
    let input = String(value || "").trim();
    const urlMatch = input.match(/^https?:\/\/(?:www\.)?ccel\.org\/ccel\/([^/?#]+)\/([^/?#]+)/i);
    if (urlMatch) input = `${urlMatch[1]}/${urlMatch[2]}`;
    input = input.replace(/\.html$/i, "");
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,80}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,120}$/.test(input)) {
      throw new Error("Invalid CCEL work identifier.");
    }
    return input;
  }

  function workURL(id) {
    const [author, work] = id.split("/");
    return `${BASE_URL}/ccel/${encodeURIComponent(author)}/${encodeURIComponent(work)}/`;
  }

  function coverURL(id) {
    const [author, work] = id.split("/");
    return `${BASE_URL}/ccel/${encodeURIComponent(author)}/${encodeURIComponent(work)}/files/${encodeURIComponent(work)}.jpg`;
  }

  function absoluteURL(value) {
    const raw = decodeEntities(String(value || "").trim());
    if (!raw) return "";
    if (/^https:\/\//i.test(raw)) return raw;
    if (raw.startsWith("//")) return `https:${raw}`;
    if (raw.startsWith("/")) return `${BASE_URL}${raw}`;
    return "";
  }

  function itemFor(entry, extra = {}) {
    const href = workURL(entry.id);
    return {
      id: entry.id,
      href,
      url: href,
      title: entry.title,
      image: extra.image || coverURL(entry.id),
      description: extra.description || "",
      author: entry.author || "",
      genres: [],
      status: "Completed",
    };
  }

  // ---- Format indexes (the catalogue of works with a free EPUB/PDF) ----

  function parseFormatIndex(html, format) {
    const entries = [];
    const blocks = html.split(/<p class="List2">/i).slice(1);
    for (const block of blocks) {
      const end = block.search(/<\/p>/i);
      const chunk = end >= 0 ? block.slice(0, end) : block;
      const link = chunk.match(/<a href="\/ccel\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_.-]+?)\.html"[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      const title = oneLine(link[3]);
      if (!title) continue;
      const authorMatch = chunk.match(/<span class="authorName">\s*\(\s*<a [^>]*>([\s\S]*?)<\/a>/i);
      const afterAuthor = chunk.replace(/<span class="authorName">[\s\S]*?<\/span>/i, "").replace(/^[\s\S]*?<\/a>/i, "");
      const languageMatch = oneLine(afterAuthor.replace(/<b>[\s\S]*?<\/b>/gi, "")).match(/^\(([^)]+)\)$/);
      entries.push({
        id: `${link[1]}/${link[2]}`,
        title,
        author: authorMatch ? oneLine(authorMatch[1]) : "",
        language: languageMatch ? languageMatch[1] : "English",
        classic: /<b>\s*\(classic\)\s*<\/b>/i.test(chunk),
        format,
      });
    }
    return entries;
  }

  async function loadCatalogue() {
    if (catalogue) return catalogue;
    if (catalogueLoading) return catalogueLoading;
    catalogueLoading = (async () => {
      const epubEntries = parseFormatIndex(await fetchHTML(`${BASE_URL}/index/format/epub`, 4 * 1024 * 1024), "epub");
      const pdfEntries = parseFormatIndex(await fetchHTML(`${BASE_URL}/index/format/pdf`, 4 * 1024 * 1024), "pdf");
      if (epubEntries.length < MIN_INDEX_ENTRIES || pdfEntries.length < MIN_INDEX_ENTRIES) {
        throw new Error("CCEL format index looks incomplete; refusing to show a partial catalogue.");
      }
      const byID = new Map();
      for (const entry of [...epubEntries, ...pdfEntries]) {
        const existing = byID.get(entry.id);
        if (existing) {
          existing.formats.add(entry.format);
          if (entry.classic) existing.classic = true;
        } else {
          byID.set(entry.id, { ...entry, formats: new Set([entry.format]) });
        }
      }
      const list = Array.from(byID.values()).map((entry) => ({
        ...entry,
        haystack: fold(`${entry.title} ${entry.author}`),
        titleFolded: fold(entry.title),
      }));
      list.sort((a, b) => a.titleFolded.localeCompare(b.titleFolded) || a.id.localeCompare(b.id));
      catalogue = { list, byID: new Map(list.map((entry) => [entry.id, entry])) };
      return catalogue;
    })();
    try {
      return await catalogueLoading;
    } finally {
      catalogueLoading = null;
    }
  }

  function fold(value) {
    return String(value || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  }

  function pageOf(list, page) {
    const current = Math.max(1, Number(page) || 1);
    const start = (current - 1) * PAGE_SIZE;
    const slice = list.slice(start, start + PAGE_SIZE);
    return { items: slice.map((entry) => itemFor(entry)), hasMore: start + slice.length < list.length };
  }

  function localMatches(cat, query) {
    const folded = fold(query);
    const tokens = folded.split(" ").filter(Boolean);
    if (!tokens.length) return cat.list.filter((entry) => entry.classic);
    const matched = cat.list.filter((entry) => tokens.every((token) => entry.haystack.includes(token)));
    const rank = (entry) => (entry.titleFolded.startsWith(folded) ? 0 : (entry.titleFolded.includes(folded) ? 1 : 2));
    return matched
      .map((entry, index) => ({ entry, index, rank: rank(entry) }))
      .sort((a, b) => a.rank - b.rank || Number(b.entry.classic) - Number(a.entry.classic) || a.index - b.index)
      .map((row) => row.entry);
  }

  // ---- CCEL site search (used for popularity feed and as a full-text fallback) ----

  function parseSearchCards(html, cat) {
    const items = [];
    const seen = new Set();
    const chunks = html.split(/<div class="card mx-auto/i).slice(1);
    for (const chunk of chunks) {
      if (!/class="card-title"/i.test(chunk)) continue;
      const link = chunk.match(/href="https:\/\/(?:www\.)?ccel\.org\/ccel\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-][A-Za-z0-9_.-]*?)(?:[/?#.][^"]*)?"/i);
      if (!link) continue;
      const id = `${link[1]}/${link[2]}`;
      const entry = cat.byID.get(id);
      if (!entry || seen.has(id)) continue; // hides works without a free EPUB/PDF
      seen.add(id);
      const imageMatch = chunk.match(/<img class="card-img" src="([^"]+)"/i);
      const image = imageMatch && !/\/img\//.test(imageMatch[1]) ? absoluteURL(imageMatch[1]) : "";
      const description = oneLine((chunk.match(/<\/h5>\s*<p>([\s\S]*?)<\/p>/i) || [])[1] || "");
      items.push(itemFor(entry, { image, description }));
    }
    return items;
  }

  async function serverSearchPage(text, page, orderBy, cat) {
    const params = [["text", text], ["booksOnly", "on"]];
    if (orderBy) params.push(["orderBy", orderBy]);
    if (page > 1) params.push(["page", String(page)]);
    const query = params.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join("&");
    const html = await fetchHTML(`${BASE_URL}/search?${query}`);
    if (!/CCEL_Search_results|class="card-title"|id="genreID"/i.test(html)) {
      throw new Error("CCEL search returned an unexpected page.");
    }
    return { items: parseSearchCards(html, cat), hasMore: /rel="next"/i.test(html) };
  }

  async function serverSearch(text, page, orderBy, cat) {
    // A page can be fully filtered out (works without EPUB/PDF); look ahead a little.
    let current = Math.max(1, Number(page) || 1);
    let result = await serverSearchPage(text, current, orderBy, cat);
    for (let extra = 0; extra < 2 && !result.items.length && result.hasMore; extra += 1) {
      current += 1;
      result = await serverSearchPage(text, current, orderBy, cat);
    }
    return { items: result.items, hasMore: result.hasMore, nextPage: current + 1 };
  }

  // ---- Handlers ----

  async function searchResults(query, page = 1) {
    const cat = await loadCatalogue();
    const text = String(query || "").trim().slice(0, 200);
    const matches = localMatches(cat, text);
    if (matches.length || !text) return pageOf(matches, page);
    const result = await serverSearch(text, page, "Popularity", cat);
    return { items: result.items, hasMore: result.hasMore };
  }

  async function extractDetails(id) {
    const workID = normalizeID(id);
    const record = await workRecord(workID);
    const cat = catalogue;
    const entry = cat && cat.byID.get(workID);
    return {
      id: workID,
      href: workURL(workID),
      url: workURL(workID),
      title: record.title,
      description: record.description,
      image: record.image || coverURL(workID),
      author: record.author,
      authors: record.author ? [record.author] : [],
      genres: [],
      status: "Completed",
      language: entry ? entry.language : "English",
      formats: record.resources.map((resource) => resource.format),
    };
  }

  function parseWorkPage(html, workID) {
    const [author, work] = workID.split("/");
    const title = oneLine((html.match(/<div id="titlewrapper">[\s\S]*?<h1>([\s\S]*?)<\/h1>/i) || [])[1] || "");
    if (!title) throw new Error("CCEL work page has no title.");
    const byline = oneLine((html.match(/<div id="titlewrapper">[\s\S]*?<h3>([\s\S]*?)<\/h3>/i) || [])[1] || "").replace(/^by\s+/i, "");
    const descMatch = html.match(/<div class="bookinfo_description[^"]*">([\s\S]*?)(?:<div class="pt-3">|<\/div>\s*<\/div>)/i);
    const description = descMatch ? stripHTML(descMatch[1].replace(/\s+/g, " ")) : "";
    const coverMatch = html.match(/<img[^>]*src="([^"]+)"[^>]*class="book-info-cover"/i) || html.match(/<img[^>]*class="book-info-cover"[^>]*src="([^"]+)"/i);
    const image = coverMatch ? absoluteURL(coverMatch[1]) : "";
    const escapedWork = work.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const escapedAuthor = author.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const resources = [];
    for (const format of ["epub", "pdf"]) {
      const pattern = new RegExp(`href="(/ccel/[A-Za-z0-9_-]/${escapedAuthor}/${escapedWork}/cache/${escapedWork}\\.${format})"`, "i");
      const match = html.match(pattern);
      if (!match) continue;
      resources.push({
        format,
        url: `${BASE_URL}${match[1].split("/").map((part) => encodeURIComponent(decodeURIComponent(part))).join("/")}`,
        fileName: `${work}.${format}`,
        size: null,
        headers: { Referer: workURL(workID) },
      });
    }
    return { title, author: byline, description, image, resources };
  }

  async function workRecord(workID) {
    if (detailCache.has(workID)) return detailCache.get(workID);
    const cat = await loadCatalogue();
    if (!cat.byID.has(workID)) throw new Error("This CCEL work does not offer a free EPUB or PDF.");
    const html = await fetchHTML(workURL(workID));
    const record = parseWorkPage(html, workID);
    if (!record.resources.length) throw new Error("This CCEL work does not offer a free EPUB or PDF.");
    if (detailCache.size >= 12) detailCache.delete(detailCache.keys().next().value);
    detailCache.set(workID, record);
    return record;
  }

  async function extractResources(id) {
    const workID = normalizeID(id);
    const record = await workRecord(workID);
    return record.resources.map((resource) => ({ ...resource, headers: { ...resource.headers } }));
  }

  async function discoveryHome() {
    const cat = await loadCatalogue();
    const popular = await serverSearch("", 1, "Popularity", cat);
    const classics = pageOf(cat.list.filter((entry) => entry.classic), 1);
    return {
      sections: [
        { id: "popular", title: "Popular at CCEL", items: popular.items },
        { id: "classics", title: "Classics", items: classics.items },
      ].filter((section) => section.items.length),
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const cat = await loadCatalogue();
    const feed = String(feedID || "").toLowerCase();
    if (feed === "classics") return pageOf(cat.list.filter((entry) => entry.classic), page);
    if (feed === "all" || feed === "az") return pageOf(cat.list, page);
    const result = await serverSearch("", page, "Popularity", cat);
    return { items: result.items, hasMore: result.hasMore };
  }

  const handlers = { searchResults, extractDetails, extractResources, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
