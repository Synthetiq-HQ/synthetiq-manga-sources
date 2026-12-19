"use strict";

// English Wikibooks (open textbooks) via the official MediaWiki Action API.
//
// A "book" is a catalogued root page (member of Category:Books by completion
// status/all books, or Category:Featured books). Its chapters are the book's
// subpages, ordered as the root page's table of contents links them. Chapter
// text is the rendered page (action=parse) converted to plain text.
//
// Etiquette: one request at a time, at least ~1 s apart, identified by an
// Api-User-Agent / User-Agent header, 429 answers are retried with back-off,
// and nothing is crawled in bulk (every call is driven by one user action).
(() => {
  const BASE_URL = "https://en.wikibooks.org";
  const API_URL = `${BASE_URL}/w/api.php`;
  const USER_AGENT = "SynthetiqBooks/0.1 (open textbook reader; Wikibooks source module; https://github.com/Synthetiq-HQ)";
  const REQUEST_HEADERS = {
    Accept: "application/json",
    "Accept-Language": "en",
    "Api-User-Agent": USER_AGENT,
    "User-Agent": USER_AGENT,
  };
  const MIN_REQUEST_GAP_MS = 1000;
  const MAX_RETRIES = 2;
  const PAGE_SIZE = 20;
  const MAX_TEXT_BYTES = 8 * 1024 * 1024;
  const MAX_API_BYTES = 4 * 1024 * 1024;
  const MAX_CONTINUATIONS = 12;
  const MAX_FEED_PAGE = 60;

  const ALL_BOOKS_CATEGORY = "Category:Books by completion status/all books";
  const FEATURED_CATEGORY = "Category:Featured books";
  const GATE_CATEGORIES = new Set([ALL_BOOKS_CATEGORY, FEATURED_CATEGORY]);
  const SEARCH_SCOPE = 'incategory:"Books by completion status/all books"';
  const WIKIJUNIOR_PREFIX = "Wikijunior:";

  const FEEDS = {
    featured: { title: "Featured books", category: FEATURED_CATEGORY },
    print: { title: "Books with a print version", category: "Category:Books with print version" },
    "nearly-complete": { title: "Books nearing completion", category: "Category:Books nearing completion" },
  };

  // Wikibooks is an educational site, but it hosts a few books on sexuality and
  // similar topics. The module is fail-closed: a book is hidden everywhere
  // (search, feeds, details, chapters, text) when its title or any of its
  // categories matches, or when its categories cannot be verified.
  const BLOCKED_BOOK_PATTERN = /\b(?:sex\w*|erotic\w*|porn\w*|nud(?:e|es|ity)|fetish\w*|bdsm|kink\w*|hentai|xxx|nsfw|prostitut\w*|masturbat\w*|orgasm\w*|genital\w*|lewd|smut|ecchi|incest|rape|rapist|p(?:a)?edophil\w*|adult content|mature content)\b/i;
  const BLOCKED_CHAPTER_PATTERN = /\b(?:porn\w*|erotic\w*|hentai|xxx|nsfw|fetish\w*|bdsm|nud(?:e|es|ity)|masturbat\w*|orgasm\w*|incest|p(?:a)?edophil\w*)\b/i;
  const PRINT_VERSION_PATTERN = /(?:^|\/)(?:print(?:able)?(?:[ _]version)?)(?:\/|$)/i;

  const responseCache = new Map();
  const MAX_CACHED = 24;
  const CACHE_TTL_MS = 120 * 1000;
  const bookCache = new Map();
  const feedCursors = new Map();
  let requestGate = Promise.resolve();
  let lastRequestAt = 0;

  // ---------------------------------------------------------------- helpers

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', ndash: "-", mdash: "-", hellip: "..." };
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (m, hex) => safeCodePoint(parseInt(hex, 16), m))
      .replace(/&#([0-9]+);/g, (m, dec) => safeCodePoint(parseInt(dec, 10), m))
      .replace(/&([a-z]+);/gi, (match, name) => (Object.prototype.hasOwnProperty.call(named, name.toLowerCase()) ? named[name.toLowerCase()] : match));
  }

  function safeCodePoint(code, fallback) {
    if (!Number.isFinite(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return fallback;
    return String.fromCodePoint(code);
  }

  function plainSnippet(html) {
    return decodeEntities(String(html || "").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
  }

  function encodeComponent(value) {
    return encodeURIComponent(String(value)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  function apiURL(params) {
    const parts = Object.keys(params)
      .filter((key) => params[key] !== undefined && params[key] !== null && params[key] !== "")
      .map((key) => `${encodeComponent(key)}=${encodeComponent(params[key])}`);
    return `${API_URL}?${parts.join("&")}`;
  }

  function pageURL(title) {
    return `${BASE_URL}/wiki/${encodeComponent(String(title).replace(/ /g, "_")).replace(/%2F/gi, "/").replace(/%3A/gi, ":")}`;
  }

  function sleep(ms) {
    return new Promise((resolve) => {
      if (typeof setTimeout === "function") setTimeout(resolve, ms);
      else resolve();
    });
  }

  function isWikijunior(title) {
    return String(title).startsWith(WIKIJUNIOR_PREFIX);
  }

  function namespaceOfTitle(title) {
    return isWikijunior(title) ? 110 : 0;
  }

  function rootOf(title) {
    return String(title).split("/")[0];
  }

  // Accepts a page title or an en.wikibooks.org /wiki/ URL and returns a clean title.
  function normalizeTitle(value, kind) {
    let input = String(value === undefined || value === null ? "" : value).trim();
    if (!input) throw new Error(`Missing Wikibooks ${kind} identifier.`);
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) {
      let url;
      try {
        url = new URL(input);
      } catch (_) {
        throw new Error(`Invalid Wikibooks ${kind} identifier.`);
      }
      if (url.protocol !== "https:" || url.hostname !== "en.wikibooks.org" || !url.pathname.startsWith("/wiki/")) {
        throw new Error(`Invalid Wikibooks ${kind} identifier.`);
      }
      try {
        input = decodeURIComponent(url.pathname.slice("/wiki/".length));
      } catch (_) {
        throw new Error(`Invalid Wikibooks ${kind} identifier.`);
      }
    }
    input = input.replace(/_/g, " ").replace(/\s+/g, " ").trim();
    if (!input || input.length > 250 || /[\u0000-\u001f<>[\]{}|#]/.test(input) || input.startsWith("/")) {
      throw new Error(`Invalid Wikibooks ${kind} identifier.`);
    }
    // Namespaces are enforced by the API verdict (only ns 0 and Wikijunior are books).
    return input;
  }

  function cacheGet(key) {
    const hit = responseCache.get(key);
    if (!hit) return undefined;
    if (Date.now() - hit.at > CACHE_TTL_MS) {
      responseCache.delete(key);
      return undefined;
    }
    responseCache.delete(key);
    responseCache.set(key, hit);
    return hit.value;
  }

  function cacheSet(key, value) {
    responseCache.delete(key);
    responseCache.set(key, { at: Date.now(), value });
    while (responseCache.size > MAX_CACHED) responseCache.delete(responseCache.keys().next().value);
  }

  async function responseText(response) {
    if (!response) return "";
    if (typeof response.text === "function") {
      const body = await response.text();
      if (typeof body === "string") return body;
    }
    return typeof response.body === "string" ? response.body : "";
  }

  // ---------------------------------------------------------------- network

  async function throttled(task) {
    const turn = requestGate.then(async () => {
      const wait = MIN_REQUEST_GAP_MS - (Date.now() - lastRequestAt);
      if (wait > 0) await sleep(wait);
      lastRequestAt = Date.now();
      return task();
    });
    requestGate = turn.catch(() => undefined);
    return turn;
  }

  async function apiRequest(params, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error("Wikibooks requires the fetchv2 bridge.");
    const url = apiURL({ format: "json", formatversion: 2, ...params });
    const cached = options.cache === false ? undefined : cacheGet(url);
    if (cached !== undefined) return cached;
    const maxBytes = options.maxBytes || MAX_API_BYTES;
    let lastError = null;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
      let response;
      try {
        response = await throttled(() => globalThis.fetchv2(url, REQUEST_HEADERS, "GET", null, { followRedirects: true, maxBytesHint: maxBytes }));
      } catch (error) {
        lastError = new Error(`Wikibooks request failed: ${error && error.message ? error.message : error}`);
        if (attempt < MAX_RETRIES) {
          await sleep(1500 * (attempt + 1));
          continue;
        }
        throw lastError;
      }
      const status = Number(response && response.status);
      const body = await responseText(response);
      const rateLimited = status === 429 || /making too many requests/i.test(body.slice(0, 400));
      if (rateLimited || status === 503 || status === 502 || status === 504 || status === 500) {
        lastError = new Error(`Wikibooks API ${rateLimited ? "rate limit" : "is unavailable"} (HTTP ${status || "?"}).`);
        if (attempt < MAX_RETRIES) {
          await sleep(3000 * (attempt + 1));
          continue;
        }
        throw lastError;
      }
      if (!response || response.ok === false || status < 200 || status >= 300) throw new Error(`Wikibooks API returned HTTP ${status || "error"}.`);
      if (response.bodyDropped) throw new Error("Wikibooks response exceeded the size limit.");
      if (!body) throw new Error("Wikibooks API returned an empty body.");
      let data;
      try {
        data = JSON.parse(body);
      } catch (_) {
        throw new Error("Wikibooks API returned a non-JSON (blocked or error) page.");
      }
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Wikibooks API returned an unexpected payload.");
      if (data.error) {
        const error = new Error(`Wikibooks API error: ${data.error.code || "unknown"}.`);
        error.apiCode = data.error.code;
        throw error;
      }
      cacheSet(url, data);
      return data;
    }
    throw lastError || new Error("Wikibooks request failed.");
  }

  // Follows `continue` until the list is complete; throws if it cannot finish.
  async function collectPages(params, take, limit = MAX_CONTINUATIONS) {
    let extra = {};
    for (let i = 0; i <= limit; i += 1) {
      const data = await apiRequest({ ...params, ...extra });
      take(data);
      if (!data.continue) return;
      extra = data.continue;
    }
    throw new Error("Wikibooks list is incomplete (too many continuation pages).");
  }

  // ------------------------------------------------------------ book gating

  function subjectNames(categories) {
    const seen = new Set();
    const out = [];
    for (const name of categories) {
      const match = String(name).match(/^Subject:(.+?)(?:\/all books)?$/);
      if (!match) continue;
      const subject = match[1].trim();
      if (!subject || /^Books by subject$/i.test(subject) || seen.has(subject.toLowerCase())) continue;
      seen.add(subject.toLowerCase());
      out.push(subject);
    }
    return out;
  }

  function evaluateBook(page) {
    const title = String(page.title || "");
    const categories = (page.categories || []).map((entry) => String(entry.title || ""));
    let reason = "";
    if (page.missing || page.invalid) reason = "the book does not exist";
    else if (page.ns !== 0 && page.ns !== 110) reason = "it is not a book";
    else if (title.includes("/")) reason = "it is a chapter, not a book";
    else if (!categories.some((name) => GATE_CATEGORIES.has(name))) reason = "it is not a catalogued Wikibooks book";
    else if (BLOCKED_BOOK_PATTERN.test(title)) reason = "adult/sexual topics are excluded";
    else if (categories.some((name) => BLOCKED_BOOK_PATTERN.test(name.replace(/^Category:/, "")))) reason = "adult/sexual topics are excluded";
    const subjects = subjectNames(categories.map((name) => name.replace(/^Category:/, "")));
    return {
      ok: !reason,
      reason,
      title,
      pageid: page.pageid,
      ns: page.ns,
      image: thumbnailURL(page.thumbnail && page.thumbnail.source),
      extract: typeof page.extract === "string" ? page.extract : "",
      subjects,
      fullurl: page.fullurl,
    };
  }

  function thumbnailURL(value) {
    if (!value) return "";
    try {
      const url = new URL(String(value), BASE_URL);
      if (url.protocol !== "https:" || !(url.hostname === "upload.wikimedia.org" || url.hostname === "thumb.wikimedia.org")) return "";
      url.search = "";
      return url.toString();
    } catch (_) {
      return "";
    }
  }

  // Resolves up to 20 titles at once. Returns Map(requested title -> verdict).
  async function loadBooks(titles, { extract = false } = {}) {
    const wanted = [...new Set(titles)];
    const result = new Map();
    const todo = [];
    for (const title of wanted) {
      const cached = bookCache.get(`${extract ? "x" : "b"}:${title}`) || (!extract ? bookCache.get(`x:${title}`) : undefined);
      if (cached && Date.now() - cached.at < 10 * 60 * 1000) result.set(title, cached.verdict);
      else todo.push(title);
    }
    for (let offset = 0; offset < todo.length; offset += PAGE_SIZE) {
      const batch = todo.slice(offset, offset + PAGE_SIZE);
      const pages = new Map();
      const normalized = new Map();
      const params = {
        action: "query",
        titles: batch.join("|"),
        redirects: 1,
        prop: extract ? "categories|pageimages|extracts|info" : "categories|pageimages|info",
        cllimit: "max",
        piprop: "thumbnail",
        pithumbsize: 300,
        pilimit: "max",
        inprop: "url",
        ...(extract ? { exintro: 1, explaintext: 1, exchars: 900, exlimit: "max" } : {}),
      };
      await collectPages(params, (data) => {
        const query = data.query;
        if (!query || !Array.isArray(query.pages)) throw new Error("Wikibooks page lookup returned an unexpected payload.");
        for (const entry of query.normalized || []) normalized.set(entry.from, entry.to);
        for (const entry of query.redirects || []) normalized.set(entry.from, entry.to);
        for (const page of query.pages) {
          const key = String(page.pageid !== undefined ? page.pageid : `t:${page.title}`);
          const existing = pages.get(key);
          if (!existing) {
            pages.set(key, { ...page, categories: [...(page.categories || [])] });
          } else {
            existing.categories.push(...(page.categories || []));
            for (const field of ["thumbnail", "extract", "fullurl"]) if (!existing[field] && page[field]) existing[field] = page[field];
          }
        }
      });
      const byTitle = new Map([...pages.values()].map((page) => [page.title, page]));
      for (const title of batch) {
        let target = title;
        for (let hop = 0; hop < 3 && normalized.has(target); hop += 1) target = normalized.get(target);
        const page = byTitle.get(target);
        if (!page) throw new Error(`Wikibooks did not return a verdict for "${title}".`);
        const verdict = evaluateBook(page);
        result.set(title, verdict);
        bookCache.set(`${extract ? "x" : "b"}:${title}`, { at: Date.now(), verdict });
        if (bookCache.size > 200) bookCache.delete(bookCache.keys().next().value);
      }
    }
    return result;
  }

  async function requireBook(id, { extract = false } = {}) {
    const title = normalizeTitle(id, "book");
    const verdict = (await loadBooks([title], { extract })).get(title);
    if (!verdict.ok) throw new Error(`Wikibooks book "${title}" is not available in this module (${verdict.reason}).`);
    return verdict;
  }

  function bookItem(verdict, snippet) {
    const item = {
      id: verdict.title,
      href: pageURL(verdict.title),
      url: pageURL(verdict.title),
      title: verdict.title.replace(/^Wikijunior:/, "Wikijunior: "),
      image: verdict.image,
      author: "Wikibooks contributors",
    };
    if (snippet) item.description = snippet;
    if (verdict.subjects.length) item.genres = verdict.subjects.slice(0, 4);
    return item;
  }

  async function itemsFromTitles(titles, snippets = new Map()) {
    const verdicts = await loadBooks(titles);
    const items = [];
    const seen = new Set();
    for (const title of titles) {
      const verdict = verdicts.get(title);
      if (!verdict || !verdict.ok || seen.has(verdict.title)) continue;
      seen.add(verdict.title);
      items.push(bookItem(verdict, snippets.get(title)));
    }
    return items;
  }

  // ----------------------------------------------------------------- search

  function sanitizeQuery(query) {
    return String(query || "")
      .replace(/[\\"<>:|~*?!^[\]{}()=&#%+]/g, " ")
      .replace(/(^|\s)[-/]+/g, "$1")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120);
  }

  async function searchResults(query, page = 1) {
    const pageNumber = Math.max(1, parseInt(page, 10) || 1);
    const cleaned = sanitizeQuery(query);
    if (!cleaned) return feedPage("featured", pageNumber);
    const data = await apiRequest({
      action: "query",
      list: "search",
      srsearch: `${cleaned} ${SEARCH_SCOPE}`,
      srnamespace: "0|110",
      srlimit: PAGE_SIZE,
      sroffset: (pageNumber - 1) * PAGE_SIZE,
      srprop: "snippet",
    });
    if (!data.query || !Array.isArray(data.query.search)) throw new Error("Wikibooks search returned an unexpected payload.");
    const hits = data.query.search;
    const snippets = new Map(hits.map((hit) => [hit.title, plainSnippet(hit.snippet)]));
    const items = await itemsFromTitles(hits.map((hit) => hit.title), snippets);
    return { items, hasMore: Boolean(data.continue) };
  }

  // ------------------------------------------------------------------ feeds

  async function feedPage(feedID, page) {
    const feed = FEEDS[String(feedID || "").toLowerCase()];
    if (!feed) return { items: [], hasMore: false };
    const pageNumber = Math.max(1, parseInt(page, 10) || 1);
    if (pageNumber > MAX_FEED_PAGE) return { items: [], hasMore: false };
    const key = feed.category;
    const cursors = feedCursors.get(key) || [null, null]; // cursors[n] = cmcontinue for page n
    feedCursors.set(key, cursors);
    let current = Math.min(pageNumber, cursors.length - 1);
    // Walk forward one page at a time until the requested page's cursor is known.
    for (;;) {
      if (current > 1 && !cursors[current]) return { items: [], hasMore: false };
      const data = await apiRequest({
        action: "query",
        list: "categorymembers",
        cmtitle: feed.category,
        cmnamespace: "0|110",
        cmtype: "page",
        cmlimit: PAGE_SIZE,
        cmcontinue: current > 1 ? cursors[current] : undefined,
      });
      if (!data.query || !Array.isArray(data.query.categorymembers)) throw new Error("Wikibooks category listing returned an unexpected payload.");
      const members = data.query.categorymembers;
      const next = data.continue && data.continue.cmcontinue;
      if (next) cursors[current + 1] = next;
      if (current === pageNumber) {
        const items = await itemsFromTitles(members.map((member) => member.title));
        return { items, hasMore: Boolean(next) };
      }
      if (!next) return { items: [], hasMore: false };
      current += 1;
    }
  }

  async function discoveryHome() {
    const sections = [];
    for (const [id, feed] of Object.entries(FEEDS)) {
      try {
        const result = await feedPage(id, 1);
        if (result.items.length) sections.push({ id, title: feed.title, items: result.items });
      } catch (error) {
        if (id === "featured") throw error;
      }
    }
    if (!sections.length) throw new Error("Wikibooks discovery returned no books.");
    return { sections };
  }

  async function discoveryFeed(feedID, page = 1) {
    return feedPage(feedID, page);
  }

  // ---------------------------------------------------------------- details

  function trimDescription(value) {
    const text = String(value || "").replace(/\s+/g, " ").trim();
    if (text.length < 880) return text;
    const cut = text.slice(0, 880);
    const sentence = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
    if (sentence > 300) return cut.slice(0, sentence + 1);
    return `${cut.slice(0, cut.lastIndexOf(" ")).trim()}...`;
  }

  async function extractDetails(id) {
    const book = await requireBook(id, { extract: true });
    const description = trimDescription(book.extract)
      || `An open textbook from English Wikibooks: ${book.title.replace(/^Wikijunior:/, "")}.`;
    return {
      id: book.title,
      href: pageURL(book.title),
      url: pageURL(book.title),
      title: book.title.replace(/^Wikijunior:/, "Wikijunior: "),
      description,
      image: book.image,
      author: "Wikibooks contributors",
      authors: ["Wikibooks contributors"],
      genres: book.subjects.slice(0, 8),
      status: "Open textbook (CC BY-SA)",
      language: "en",
    };
  }

  // --------------------------------------------------------------- chapters

  function tocLinks(html, rootTitle) {
    const out = [];
    const seen = new Set();
    const pattern = /<a\b[^>]*\bhref="\/wiki\/([^"#?]+)[^"]*"[^>]*>/gi;
    let match;
    while ((match = pattern.exec(html))) {
      let title;
      try {
        title = decodeURIComponent(decodeEntities(match[1])).replace(/_/g, " ");
      } catch (_) {
        continue;
      }
      if (!title.startsWith(`${rootTitle}/`) || seen.has(title)) continue;
      seen.add(title);
      out.push(title);
    }
    return out;
  }

  function nearestListedAncestor(title, rootTitle, listed) {
    let current = title;
    while (current.includes("/")) {
      current = current.slice(0, current.lastIndexOf("/"));
      if (current === rootTitle) return null;
      if (listed.has(current)) return current;
    }
    return null;
  }

  function orderChapters(rootTitle, toc, realPages, redirectMap) {
    const real = new Set(realPages);
    const ordered = [];
    const placed = new Set();
    for (const raw of toc) {
      const target = redirectMap.get(raw) || raw;
      if (!real.has(target) || placed.has(target)) continue;
      placed.add(target);
      ordered.push(target);
    }
    const listed = new Set(ordered);
    const children = new Map();
    const leftovers = [];
    for (const title of realPages) {
      if (placed.has(title)) continue;
      const ancestor = nearestListedAncestor(title, rootTitle, listed);
      if (ancestor) {
        if (!children.has(ancestor)) children.set(ancestor, []);
        children.get(ancestor).push(title);
      } else {
        leftovers.push(title);
      }
    }
    const result = [];
    const appendTree = (title) => {
      result.push(title);
      for (const child of children.get(title) || []) result.push(child);
    };
    for (const title of ordered) appendTree(title);
    for (const title of leftovers) result.push(title);
    return result;
  }

  async function listSubpages(rootTitle) {
    const prefix = isWikijunior(rootTitle) ? rootTitle.slice(WIKIJUNIOR_PREFIX.length) : rootTitle;
    const namespace = namespaceOfTitle(rootTitle);
    const pages = [];
    await collectPages(
      { action: "query", list: "allpages", apprefix: `${prefix}/`, apnamespace: namespace, aplimit: "max", apfilterredir: "nonredirects" },
      (data) => {
        if (!data.query || !Array.isArray(data.query.allpages)) throw new Error("Wikibooks subpage listing returned an unexpected payload.");
        for (const entry of data.query.allpages) pages.push(entry.title);
      },
    );
    return pages;
  }

  // Redirect pages under the book -> their targets (used only to order the TOC).
  async function redirectTargets(rootTitle) {
    const prefix = isWikijunior(rootTitle) ? rootTitle.slice(WIKIJUNIOR_PREFIX.length) : rootTitle;
    const map = new Map();
    try {
      await collectPages(
        { action: "query", generator: "allpages", gapprefix: `${prefix}/`, gapnamespace: namespaceOfTitle(rootTitle), gaplimit: "max", gapfilterredir: "redirects", redirects: 1 },
        (data) => {
          for (const entry of (data.query && data.query.redirects) || []) map.set(entry.from, entry.to);
        },
        3,
      );
    } catch (_) {
      // Ordering refinement only: whatever was gathered is kept, and no chapter is lost without it.
    }
    return map;
  }

  function chapterLabel(rootTitle, title) {
    return title.slice(rootTitle.length + 1).split("/").map((part) => part.trim()).join(" \u203a ");
  }

  async function extractChapters(id) {
    const book = await requireBook(id);
    const rootTitle = book.title;
    const parsed = await apiRequest({ action: "parse", page: rootTitle, prop: "text", redirects: 1, disableeditsection: 1, disabletoc: 1, disablelimitreport: 1 }, { maxBytes: MAX_TEXT_BYTES });
    if (!parsed.parse || typeof parsed.parse.text !== "string") throw new Error("Wikibooks book page could not be parsed.");
    const isPrint = (title) => PRINT_VERSION_PATTERN.test(title.slice(rootTitle.length + 1));
    const toc = tocLinks(parsed.parse.text, rootTitle).filter((title) => !isPrint(title));
    const subpages = (await listSubpages(rootTitle)).filter((title) => !isPrint(title));
    const known = new Set(subpages);
    const redirects = toc.some((title) => !known.has(title)) ? await redirectTargets(rootTitle) : new Map();
    const ordered = orderChapters(rootTitle, toc, subpages, redirects)
      .filter((title) => !BLOCKED_CHAPTER_PATTERN.test(chapterLabel(rootTitle, title)));
    const chapters = [
      { id: rootTitle, title: "Overview", number: 1, href: pageURL(rootTitle), url: pageURL(rootTitle) },
    ];
    for (const title of ordered) {
      chapters.push({
        id: title,
        title: chapterLabel(rootTitle, title),
        number: chapters.length + 1,
        href: pageURL(title),
        url: pageURL(title),
      });
    }
    return chapters;
  }

  // ------------------------------------------------------------------- text

  const VOID_TAGS = new Set(["br", "hr", "img", "input", "meta", "link", "wbr", "source", "col"]);
  const BLOCK_TAGS = new Set(["p", "div", "section", "article", "ul", "ol", "dl", "dd", "dt", "blockquote", "figure", "figcaption", "caption", "center", "details", "summary", "table", "tr", "li", "pre"]);
  const SKIP_ELEMENTS = new Set(["style", "script", "noscript", "template", "annotation", "annotation-xml", "button", "select", "form", "audio", "video", "svg", "canvas", "iframe", "object"]);
  const SKIP_CLASS_PATTERN = /(?:^|\s)(?:noprint|navbox|navbar|navigation-not-searchable|mw-editsection|mw-empty-elt|toc|toccolours|metadata|messagebox|ambox|mbox-\S+|printfooter|catlinks|mw-authority-control|mw-jump-link|sistersitebox|plainlinks-print|hidden|nomobile|mw-collapsible-toggle|collapse-toggle|sr-only|mw-cite-backlink|reference|noexcerpt|dablink|stub|mw-specialpage-summary)(?:\s|$)/i;
  const GROUP_OPEN = "\ue000";
  const GROUP_CLOSE = "\ue001";

  function attributeValue(attributes, name) {
    const match = String(attributes || "").match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
    return match ? decodeEntities(match[1] !== undefined ? match[1] : match[2]) : "";
  }

  function htmlToText(html) {
    const source = String(html || "").replace(/<!--[\s\S]*?-->/g, "");
    const out = [];
    let tail = "";
    const listStack = [];
    const mathStack = [];
    let skipTag = "";
    let skipDepth = 0;
    let preDepth = 0;
    let mathDepth = 0;
    let rowCells = 0;

    let pendingBullet = false;
    const write = (text) => {
      if (!text) return;
      pendingBullet = false;
      out.push(text);
      tail = (tail + text).slice(-3);
    };
    const dropEmptyBullet = () => {
      if (!pendingBullet) return;
      pendingBullet = false;
      out.pop();
      tail = out.join("").slice(-3);
    };
    const newline = (count) => {
      if (!out.length || pendingBullet) return;
      const trailing = (tail.match(/\n+$/) || [""])[0].length;
      for (let i = trailing; i < count; i += 1) write("\n");
    };

    const tokenPattern = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)\b([^>]*)>|([^<]+|<)/g;
    let token;
    while ((token = tokenPattern.exec(source))) {
      if (token[4] !== undefined) {
        if (skipTag) continue;
        let text = decodeEntities(token[4]);
        if (!preDepth) text = text.replace(/\s+/g, " ");
        if (!preDepth && (tail === "" || /\n$/.test(tail) || /\s$/.test(tail)) && !mathDepth) text = text.replace(/^ /, "");
        if (mathDepth) text = text.trim();
        write(text);
        continue;
      }
      const closing = token[1] === "/";
      const name = token[2].toLowerCase();
      const attributes = token[3] || "";
      const selfClosing = /\/\s*$/.test(attributes) || VOID_TAGS.has(name);

      if (skipTag) {
        if (name === skipTag && !selfClosing) {
          if (closing) {
            skipDepth -= 1;
            if (skipDepth === 0) skipTag = "";
          } else {
            skipDepth += 1;
          }
        }
        continue;
      }
      if (!closing) {
        const classes = attributeValue(attributes, "class");
        const idValue = attributeValue(attributes, "id");
        const hidden = /display\s*:\s*none/i.test(attributeValue(attributes, "style"));
        if (!selfClosing && (SKIP_ELEMENTS.has(name) || SKIP_CLASS_PATTERN.test(classes) || idValue === "toc" || hidden || (name === "sup" && /(?:^|\s)reference(?:\s|$)/.test(classes)))) {
          skipTag = name;
          skipDepth = 1;
          continue;
        }
      } else if (SKIP_ELEMENTS.has(name)) {
        continue;
      }

      if (name === "math") {
        if (closing) {
          mathDepth = Math.max(0, mathDepth - 1);
          mathStack.length = 0;
        } else {
          mathDepth += 1;
          if (/display\s*=\s*"block"/i.test(attributes)) newline(2);
        }
        continue;
      }
      if (mathDepth) {
        mathMarkup(name, closing, selfClosing, mathStack, write);
        continue;
      }

      if (name === "br") {
        write("\n");
        continue;
      }
      if (name === "hr") {
        newline(2);
        continue;
      }
      if (name === "img") continue;
      if (/^h[1-6]$/.test(name)) {
        newline(2);
        if (closing) newline(2);
        continue;
      }
      if (name === "pre") {
        if (closing) {
          preDepth = Math.max(0, preDepth - 1);
          newline(2);
        } else {
          newline(2);
          preDepth += 1;
        }
        continue;
      }
      if (name === "ul" || name === "ol" || name === "dl") {
        dropEmptyBullet();
        if (closing) {
          listStack.pop();
          newline(listStack.length === 0 ? 2 : 1);
        } else {
          newline(listStack.length === 0 ? 2 : 1);
          listStack.push({ ordered: name === "ol", count: 0 });
        }
        continue;
      }
      if (name === "li") {
        dropEmptyBullet();
        newline(1);
        if (!closing) {
          const list = listStack[listStack.length - 1];
          const depth = Math.max(0, listStack.length - 1);
          if (list) list.count += 1;
          write(`${"  ".repeat(depth)}${list && list.ordered ? `${list.count}. ` : "\u2022 "}`);
          pendingBullet = true;
        }
        continue;
      }
      if (name === "td" || name === "th") {
        if (!closing) {
          if (rowCells > 0) write(" | ");
          rowCells += 1;
        }
        continue;
      }
      if (name === "tr") {
        rowCells = 0;
        newline(1);
        continue;
      }
      if (name === "sub" || name === "sup") {
        if (!closing) write(name === "sub" ? "_" : "^");
        continue;
      }
      if (BLOCK_TAGS.has(name)) {
        newline(name === "p" || name === "table" || name === "blockquote" ? 2 : 1);
        continue;
      }
    }

    return tidyText(out.join(""));
  }

  // Minimal MathML flattening: tokens are concatenated, scripts and fractions get markers.
  function mathMarkup(name, closing, selfClosing, stack, write) {
    const scripts = { msub: "_", msup: "^", munder: "_", mover: "^" };
    if (closing) {
      const frame = stack.pop();
      if (frame && frame.grouped) write(GROUP_CLOSE);
      return;
    }
    const parent = stack[stack.length - 1];
    let grouped = false;
    if (parent) {
      parent.children += 1;
      const index = parent.children;
      if (parent.name === "mfrac") {
        if (index === 2) write("/");
        grouped = true;
      } else if (scripts[parent.name] && index === 2) {
        write(scripts[parent.name]);
        grouped = true;
      } else if (parent.name === "msubsup" && (index === 2 || index === 3)) {
        write(index === 2 ? "_" : "^");
        grouped = true;
      }
    }
    if (grouped) write(GROUP_OPEN);
    if (name === "msqrt") write("\u221a");
    if (name === "mtd") write(" ");
    if (name === "mtr") write("\n");
    if (selfClosing) {
      if (grouped) write(GROUP_CLOSE);
      return;
    }
    stack.push({ name, children: 0, grouped });
  }

  function tidyText(value) {
    return String(value)
      .replace(new RegExp(`${GROUP_OPEN}([^${GROUP_OPEN}${GROUP_CLOSE}\\s])${GROUP_CLOSE}`, "g"), "$1")
      .replace(new RegExp(GROUP_OPEN, "g"), "(")
      .replace(new RegExp(GROUP_CLOSE, "g"), ")")
      .replace(/\u00a0/g, " ")
      .split("\n")
      .filter((line) => (line.match(/\|/g) || []).length < 3 || line.replace(/[|\s]/g, "").length > 2)
      .join("\n")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/ \| (?:\| )+/g, " | ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  async function extractText(id) {
    const title = normalizeTitle(id, "chapter");
    const rootTitle = rootOf(title);
    await requireBook(rootTitle);
    if (BLOCKED_CHAPTER_PATTERN.test(title.slice(rootTitle.length + 1))) {
      throw new Error("Wikibooks chapter is not available in this module (adult/sexual topics are excluded).");
    }
    let data;
    try {
      data = await apiRequest({ action: "parse", page: title, prop: "text", redirects: 1, disableeditsection: 1, disabletoc: 1, disablelimitreport: 1 }, { maxBytes: MAX_TEXT_BYTES });
    } catch (error) {
      if (error && error.apiCode === "missingtitle") throw new Error(`Wikibooks chapter "${title}" does not exist.`);
      throw error;
    }
    const parsed = data.parse;
    if (!parsed || typeof parsed.text !== "string") throw new Error("Wikibooks chapter could not be parsed.");
    // A redirect must not lead outside the selected (already verified) book.
    if (rootOf(parsed.title) !== rootTitle) await requireBook(rootOf(parsed.title));
    if (BLOCKED_CHAPTER_PATTERN.test(parsed.title.slice(rootOf(parsed.title).length + 1))) {
      throw new Error("Wikibooks chapter is not available in this module (adult/sexual topics are excluded).");
    }
    const content = htmlToText(parsed.text);
    if (!content) throw new Error("Wikibooks chapter has no readable text.");
    return { title: parsed.title.slice(rootOf(parsed.title).length + 1).split("/").pop() || parsed.title, content };
  }

  globalThis.SynthetiqModule = { searchResults, extractDetails, extractChapters, extractText, discoveryHome, discoveryFeed };
  globalThis.searchResults = searchResults;
  globalThis.extractDetails = extractDetails;
  globalThis.extractChapters = extractChapters;
  globalThis.extractText = extractText;
  globalThis.discoveryHome = discoveryHome;
  globalThis.discoveryFeed = discoveryFeed;
})();
