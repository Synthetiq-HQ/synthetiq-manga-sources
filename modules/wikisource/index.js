"use strict";

// English Wikisource reader module (contentType "text").
//
// Network access goes ONLY through the official MediaWiki Action API
// (https://en.wikisource.org/w/api.php) with plain GET requests, a descriptive
// User-Agent / Api-User-Agent, strictly serial requests and a >=1.1 s gap.
// The ws-export EPUB service is deliberately NOT used: its robots.txt is
// "Disallow: /" for automated clients, and it is a volunteer-run, human-facing
// tool. Chapters are subpages of a work; their text comes from action=parse.
//
// Safety: sexual / erotic works are excluded fail-closed everywhere (search,
// discovery, details, chapters and text). Any category lookup failure refuses
// the title instead of letting it through.
(() => {
  const BASE_URL = "https://en.wikisource.org";
  const API_URL = `${BASE_URL}/w/api.php`;
  const USER_AGENT = "SynthetiqBooks-Wikisource/0.1.0 (+https://github.com/Synthetiq-HQ/synthetiq-manga-sources; open-source reader module)";
  const DEFAULT_HEADERS = {
    Accept: "application/json",
    "Accept-Language": "en",
    "User-Agent": USER_AGENT,
    "Api-User-Agent": USER_AGENT,
  };
  const MIN_REQUEST_GAP_MS = 1100;
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const RETRYABLE_API_CODES = new Set(["ratelimited", "maxlag", "readonly", "cirrussearch-too-busy-error", "cirrussearch-backend-error"]);
  const SEARCH_PAGE_SIZE = 40;
  const TITLE_SEARCH_SIZE = 30;
  const FEED_PAGE_SIZE = 30;
  const MAX_SUBPAGES = 1500;
  const MAX_EXPANDED_PAGES = 3;
  const MAX_LINKS_PER_NAVIGATION_PAGE = 8;
  const SUBPAGE_PAGE_SIZE = 500;
  const MAX_JSON_BYTES = 14 * 1024 * 1024;
  const MAX_TEXT_BYTES = 6 * 1024 * 1024;
  const MAX_WIKITEXT_BYTES = 4 * 1024 * 1024;
  const META_TTL_MS = 15 * 60 * 1000;
  const MAX_META_CACHE = 400;

  // ---- adult / sexualised material: excluded everywhere, fail-closed -------
  const ADULT_CATEGORY = /\b(?:erotic\w*|porn\w*|sex|sexes|\w*sexual\w*|intersex\w*|sexolog\w*|pederast\w*|pa?edophil\w*|obscen\w*|prostitut\w*|brothel\w*|hentai|nsfw|smut\w*|fetish\w*|bdsm|lewd|bawdy|aphrodisiac\w*|nudity|kama[\s-]?sutra|incest\w*|adult[\s-]content|mature[\s-]content|r-?18)\b/i;
  const ADULT_TITLE = /\b(?:erotic\w*|porn\w*|hentai|nsfw|kama[\s-]?sutra|fanny hill|woman of pleasure|\w*sexual\w*|intersex\w*|sexes|sex|sexolog\w*|pederast\w*|pa?edophil\w*|obscen\w*|brothel\w*|prostitut\w*|lewd|smut\w*|aphrodisiac\w*)\b/i;
  // Pages that are navigation, not readable works (and compendia far too big to browse).
  const NON_WORK_CATEGORY = /^(?:translations? pages|redirects?\b|periodicals?\b|newspapers?\b|encyclop|(?:\w+ )?dictionaries$)/i;
  const NAVIGATION_CATEGORY = /^(?:versions pages|(?:mainspace )?disambiguation pages)/i;
  // Name heuristic for compendia (encyclopaedias, dictionaries, newspapers, magazines) that have
  // thousands of sub-pages and are not browsable as one book.
  const NON_WORK_TITLE = /\b(?:encyclop\w*|cyclop\w*|dictionary of national biography|new york tribune|gazette|newspaper|magazine)\b/i;
  const GENRE_NOISE = /works$|^pd[- ]|^pd$|^pages |^page breaks|^proofread|^validated|^problematic|^index|authority|defaultsort|^headers|^featured|^spoken|^main pages|^wikisource|texts$|^public domain|^cc[- ]|^gfdl|^all /i;
  const RESERVED_NAMESPACES = new Set([
    "author", "page", "index", "translation", "wikisource", "portal", "category", "file", "image", "template", "help",
    "special", "talk", "user", "mediawiki", "module", "draft", "timedtext", "topic", "gadget", "project", "media", "user talk",
  ]);

  const FEEDS = {
    featured: { title: "Featured texts", category: "Featured texts" },
    novels: { title: "Novels", category: "Novels" },
    children: { title: "Children's books", category: "Children's books" },
    "fairy-tales": { title: "Fairy tales", category: "Fairy tales" },
    adventure: { title: "Adventure novels", category: "Adventure novels" },
    mystery: { title: "Detective novels", category: "Detective novels" },
    "science-fiction": { title: "Science fiction novels", category: "Science fiction novels" },
    poetry: { title: "Poetry", category: "Poetry" },
  };
  const HOME_FEEDS = ["featured", "novels", "children"];

  const metaCache = new Map();
  const subpageCache = new Map();
  const feedTokens = new Map();
  const shownByList = new Map();
  let requestGate = Promise.resolve();
  let lastRequestAt = 0;

  // ---- small helpers --------------------------------------------------------
  const NAMED_ENTITIES = {
    amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', mdash: "\u2014", ndash: "\u2013", hellip: "\u2026",
    lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d", copy: "\u00a9", middot: "\u00b7", times: "\u00d7",
    laquo: "\u00ab", raquo: "\u00bb", deg: "\u00b0", frac12: "\u00bd", shy: "",
  };

  function decodeEntities(value) {
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (match, hex) => safeCodePoint(parseInt(hex, 16), match))
      .replace(/&#([0-9]+);/g, (match, dec) => safeCodePoint(parseInt(dec, 10), match))
      .replace(/&([a-z][a-z0-9]*);/gi, (match, name) => (Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, name.toLowerCase()) ? NAMED_ENTITIES[name.toLowerCase()] : match));
  }

  function safeCodePoint(code, fallback) {
    if (!Number.isFinite(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return fallback;
    return String.fromCodePoint(code);
  }

  function normalizeTitle(value) {
    const title = String(value || "").replace(/_/g, " ").replace(/\s+/g, " ").trim();
    return title ? title.charAt(0).toUpperCase() + title.slice(1) : "";
  }

  function rootOf(title) {
    const index = String(title).indexOf("/");
    return index > 0 ? normalizeTitle(String(title).slice(0, index)) : normalizeTitle(title);
  }

  function encodePathPart(value) {
    return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  function pageURL(title) {
    const path = normalizeTitle(title).replace(/ /g, "_").split("/").map(encodePathPart).join("/");
    return `${BASE_URL}/wiki/${path}`;
  }

  function titleFromID(value, kind = "work") {
    const input = String(value || "").trim();
    let url;
    try {
      url = new URL(input);
    } catch (_) {
      throw new Error(`Invalid Wikisource ${kind} identifier.`);
    }
    if (url.protocol !== "https:" || url.hostname !== "en.wikisource.org" || url.username || url.password || url.port) {
      throw new Error(`Invalid Wikisource ${kind} host.`);
    }
    if (!url.pathname.startsWith("/wiki/") || url.pathname.length <= 6) throw new Error(`Invalid Wikisource ${kind} identifier.`);
    let title;
    try {
      title = normalizeTitle(decodeURIComponent(url.pathname.slice(6)));
    } catch (_) {
      throw new Error(`Invalid Wikisource ${kind} identifier.`);
    }
    if (!title || title.length > 250 || /[\u0000-\u001f\u007f|[\]{}<>#]/.test(title) || title.startsWith("/") || title.includes("//")) {
      throw new Error(`Invalid Wikisource ${kind} identifier.`);
    }
    const colon = title.indexOf(":");
    if (colon > 0 && RESERVED_NAMESPACES.has(title.slice(0, colon).toLowerCase())) {
      throw new Error(`Wikisource ${kind} identifier is not a main-namespace text.`);
    }
    return title;
  }

  function isAdultTitle(title) {
    return ADULT_TITLE.test(String(title || ""));
  }

  function categoryBlocked(name) {
    return ADULT_CATEGORY.test(String(name || ""));
  }

  function pause(ms) {
    if (typeof setTimeout !== "function") return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function throttle() {
    const run = requestGate.then(async () => {
      const wait = lastRequestAt + MIN_REQUEST_GAP_MS - Date.now();
      if (wait > 0) await pause(wait);
      lastRequestAt = Date.now();
    });
    requestGate = run.catch(() => {});
    return run;
  }

  function apiURL(params) {
    const query = Object.entries({ format: "json", formatversion: "2", ...params })
      .filter(([, value]) => value !== undefined && value !== null && value !== "")
      .map(([key, value]) => `${encodePathPart(key)}=${encodePathPart(String(value))}`)
      .join("&");
    return `${API_URL}?${query}`;
  }

  async function responseText(response) {
    if (!response) return "";
    if (typeof response.text === "function") {
      const body = await response.text();
      if (typeof body === "string") return body;
    }
    return typeof response.body === "string" ? response.body : "";
  }

  async function api(params, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error("Wikisource requires the fetchv2 bridge.");
    const url = apiURL(params);
    let lastError = null;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await throttle();
      let response;
      try {
        response = await globalThis.fetchv2(url, DEFAULT_HEADERS, "GET", null, {
          followRedirects: true,
          maxBytesHint: options.maxBytesHint || 4 * 1024 * 1024,
          responseClass: "json",
        });
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt < 3) {
          await pause(1500 * attempt);
          continue;
        }
        break;
      }
      const status = Number(response && response.status);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        lastError = new Error(`Wikisource request failed with HTTP ${status || "error"}.`);
        if (RETRYABLE_STATUS.has(status) && attempt < 3) {
          await pause(status === 429 ? 4000 * attempt : 1500 * attempt);
          continue;
        }
        break;
      }
      if (response.bodyDropped) throw new Error("Wikisource response exceeded the app size limit.");
      const body = await responseText(response);
      if (!body) throw new Error("Wikisource returned an empty response.");
      if (body.length > MAX_JSON_BYTES) throw new Error("Wikisource response exceeded the module safety limit.");
      let data;
      try {
        data = JSON.parse(body);
      } catch (_) {
        throw new Error("Wikisource returned a non-JSON response (rate limit or block page).");
      }
      if (!data || typeof data !== "object") throw new Error("Wikisource returned an unexpected response.");
      if (data.error) {
        const code = String(data.error.code || "error");
        if (RETRYABLE_API_CODES.has(code) && attempt < 3) {
          await pause(3000 * attempt);
          continue;
        }
        const error = new Error(`Wikisource API error: ${code}.`);
        error.apiCode = code;
        throw error;
      }
      return data;
    }
    throw lastError || new Error("Wikisource request failed.");
  }

  // ---- wikitext helpers -----------------------------------------------------
  function templateBody(wikitext, nameSource) {
    const text = String(wikitext || "");
    const start = text.search(new RegExp(`\\{\\{\\s*(?:${nameSource})\\s*(?=[|\\n}])`, "i"));
    if (start < 0) return "";
    let depth = 0;
    for (let index = start; index < text.length - 1; index += 1) {
      const pair = text.slice(index, index + 2);
      if (pair === "{{") {
        depth += 1;
        index += 1;
      } else if (pair === "}}") {
        depth -= 1;
        index += 1;
        if (depth === 0) return text.slice(start + 2, index - 1);
      }
    }
    return text.slice(start + 2, Math.min(text.length, start + 6000));
  }

  function templateParams(body) {
    const params = {};
    let depth = 0;
    let linkDepth = 0;
    let current = "";
    const parts = [];
    for (let index = 0; index < body.length; index += 1) {
      const pair = body.slice(index, index + 2);
      if (pair === "{{") { depth += 1; current += pair; index += 1; continue; }
      if (pair === "}}") { depth -= 1; current += pair; index += 1; continue; }
      if (pair === "[[") { linkDepth += 1; current += pair; index += 1; continue; }
      if (pair === "]]") { linkDepth -= 1; current += pair; index += 1; continue; }
      if (body[index] === "|" && depth <= 0 && linkDepth <= 0) { parts.push(current); current = ""; continue; }
      current += body[index];
    }
    parts.push(current);
    for (const part of parts.slice(1)) {
      const eq = part.indexOf("=");
      if (eq < 0) continue;
      const key = part.slice(0, eq).trim().toLowerCase();
      if (key && !params[key]) params[key] = part.slice(eq + 1).trim();
    }
    return params;
  }

  function cleanWikitext(value) {
    let text = String(value || "");
    for (let pass = 0; pass < 4; pass += 1) text = text.replace(/\{\{[^{}]*\}\}/g, " ");
    return decodeEntities(
      text
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(/<ref\b[\s\S]*?(?:<\/ref>|\/>)/gi, " ")
        .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1")
        .replace(/\[(?:https?:)?\/\/\S+\s+([^\]]+)\]/g, "$1")
        .replace(/'{2,}/g, "")
        .replace(/<[^>]+>/g, " "),
    ).replace(/\s+/g, " ").trim();
  }

  function parseHeader(wikitext) {
    const body = templateBody(wikitext, "header|header2|headerx|textquality header");
    if (!body) return {};
    const params = templateParams(body);
    const field = (name) => cleanWikitext(params[name]);
    return {
      title: field("title"),
      author: field("author") || field("editor"),
      translator: field("translator"),
      illustrator: field("illustrator"),
      year: field("year"),
      notes: field("notes"),
    };
  }

  // ---- metadata (categories, thumbnail, header) --------------------------------
  function cacheGet(key) {
    const entry = metaCache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.at > META_TTL_MS) {
      metaCache.delete(key);
      return null;
    }
    return entry.page;
  }

  function cachePut(key, page) {
    metaCache.delete(key);
    metaCache.set(key, { at: Date.now(), page });
    while (metaCache.size > MAX_META_CACHE) metaCache.delete(metaCache.keys().next().value);
  }

  // Looks titles up (<=50) and returns [{title, requested, ns, missing, categories[], image, header}].
  // Category lists are followed to completion; if they cannot be completed the
  // lookup throws (fail-closed) rather than returning a partial category list.
  async function lookupPages(titles, { withHeader = false } = {}) {
    const wanted = [...new Set(titles.map(normalizeTitle).filter(Boolean))];
    if (!wanted.length) return [];
    const resolved = new Map();
    const missingFromCache = [];
    for (const title of wanted) {
      const hit = cacheGet(`h:${title}`) || (withHeader ? null : cacheGet(`m:${title}`));
      if (hit) resolved.set(title, hit);
      else missingFromCache.push(title);
    }
    for (let offset = 0; offset < missingFromCache.length; offset += 50) {
      const batch = missingFromCache.slice(offset, offset + 50);
      const pages = new Map();
      const aliases = new Map(batch.map((title) => [title, title]));
      let continuation = {};
      for (let round = 0; round < 6; round += 1) {
        const params = {
          action: "query",
          titles: batch.join("|"),
          redirects: "1",
          prop: withHeader ? "categories|pageimages|info|revisions" : "categories|pageimages|info",
          cllimit: "max",
          clshow: "!hidden",
          piprop: "thumbnail",
          pithumbsize: "320",
          pilimit: "max",
          ...(withHeader ? { rvprop: "content", rvslots: "main", rvsection: "0" } : {}),
          ...continuation,
        };
        const data = await api(params, { maxBytesHint: 6 * 1024 * 1024 });
        const query = data.query || {};
        for (const row of [...(query.normalized || []), ...(query.redirects || [])]) {
          for (const [requested, current] of aliases) {
            if (normalizeTitle(current) === normalizeTitle(row.from)) aliases.set(requested, normalizeTitle(row.to));
          }
        }
        for (const page of query.pages || []) {
          const key = normalizeTitle(page.title);
          const existing = pages.get(key) || { title: key, ns: Number(page.ns), missing: Boolean(page.missing || page.invalid), categories: [], image: "", wikitext: "" };
          for (const category of page.categories || []) {
            existing.categories.push(String(category.title || "").replace(/^[^:]*:/, ""));
          }
          if (page.thumbnail && page.thumbnail.source) existing.image = String(page.thumbnail.source);
          const revision = page.revisions && page.revisions[0];
          const content = revision && revision.slots && revision.slots.main && revision.slots.main.content;
          if (typeof content === "string" && content.length <= MAX_WIKITEXT_BYTES) existing.wikitext = content;
          pages.set(key, existing);
        }
        if (!data.continue) { continuation = null; break; }
        continuation = Object.fromEntries(Object.entries(data.continue));
      }
      if (continuation) throw new Error("Wikisource category list could not be completed; refusing the title (safety filter).");
      for (const [requested, target] of aliases) {
        const page = pages.get(target);
        if (!page) throw new Error("Wikisource did not return the requested page.");
        const record = { ...page, categories: [...new Set(page.categories)], requested, redirected: target !== requested };
        record.header = withHeader ? parseHeader(page.wikitext) : null;
        resolved.set(requested, record);
        cachePut(`${withHeader ? "h" : "m"}:${requested}`, record);
      }
    }
    return wanted.map((title) => resolved.get(title)).filter(Boolean);
  }

  function verdict(page) {
    if (!page || page.missing || page.ns !== 0) return { ok: false, reason: "unavailable" };
    if (isAdultTitle(page.title) || page.categories.some(categoryBlocked)) return { ok: false, reason: "adult" };
    if (page.categories.some((name) => NAVIGATION_CATEGORY.test(name))) return { ok: false, reason: "navigation" };
    if (page.categories.some((name) => NON_WORK_CATEGORY.test(name))) return { ok: false, reason: "not-a-work" };
    return { ok: true, reason: "" };
  }

  function genresFrom(categories) {
    return categories.filter((name) => name && !GENRE_NOISE.test(name) && !categoryBlocked(name)).slice(0, 8);
  }

  function itemFromPage(page) {
    const header = page.header || {};
    const href = pageURL(page.title);
    const item = {
      id: href,
      href,
      url: href,
      title: page.title,
      image: absoluteImage(page.image),
      author: header.author || "",
      genres: genresFrom(page.categories),
      status: "Completed",
      language: "en",
    };
    return item;
  }

  function absoluteImage(value) {
    if (!value) return "";
    try {
      const url = new URL(value, BASE_URL);
      if (url.protocol !== "https:") return "";
      if (!["upload.wikimedia.org", "thumb.wikimedia.org", "en.wikisource.org", "commons.wikimedia.org"].includes(url.hostname)) return "";
      return url.toString();
    } catch (_) {
      return "";
    }
  }

  async function lookupMany(titles) {
    const pages = [];
    for (let offset = 0; offset < titles.length; offset += 50) {
      pages.push(...await lookupPages(titles.slice(offset, offset + 50), { withHeader: true }));
    }
    return pages;
  }

  // Turns search/category hits into book items. Search hits are collapsed to their
  // owning work; version-list and disambiguation pages are expanded into the
  // works they list (bounded); adult, missing and compendium pages are dropped.
  async function itemsForRoots(roots, { expand = true } = {}) {
    const unique = [...new Set(roots.map(rootOf).filter(Boolean))].filter((title) => !isAdultTitle(title) && !NON_WORK_TITLE.test(title));
    const items = [];
    const seen = new Set();
    const navigation = [];
    const push = (page) => {
      // Redirects into a sub-page (e.g. a poem inside a collection) are not works of their own.
      if (seen.has(page.title) || NON_WORK_TITLE.test(page.title) || rootOf(page.title) !== page.title) return;
      seen.add(page.title);
      items.push(itemFromPage(page));
    };
    for (const page of await lookupMany(unique)) {
      const decision = verdict(page);
      if (decision.ok) push(page);
      else if (decision.reason === "navigation") navigation.push(page.title);
    }
    if (expand && navigation.length) {
      const targets = await linkedWorks(navigation.slice(0, MAX_EXPANDED_PAGES));
      const fresh = targets.filter((title) => !seen.has(title) && !unique.includes(title));
      for (const page of await lookupMany(fresh)) {
        if (verdict(page).ok) push(page);
      }
    }
    return items;
  }

  async function linkedWorks(titles) {
    const data = await api({
      action: "query",
      titles: titles.join("|"),
      prop: "links",
      plnamespace: "0",
      pllimit: "max",
    });
    const found = [];
    for (const page of (data.query && data.query.pages) || []) {
      const own = [];
      for (const link of page.links || []) {
        const title = rootOf(link.title);
        if (title && title !== normalizeTitle(page.title) && !isAdultTitle(title) && !own.includes(title)) own.push(title);
        if (own.length >= MAX_LINKS_PER_NAVIGATION_PAGE) break;
      }
      found.push(...own);
    }
    return [...new Set(found)];
  }

  // ---- work resolution -----------------------------------------------------
  async function resolveWork(id) {
    const requested = rootOf(titleFromID(id, "work"));
    let [page] = await lookupPages([requested], { withHeader: true });
    if (page && !page.missing && rootOf(page.title) !== page.title) {
      // Redirected into a subpage: operate on the owning work instead.
      [page] = await lookupPages([rootOf(page.title)], { withHeader: true });
    }
    const decision = verdict(page);
    if (!decision.ok) {
      if (decision.reason === "adult") throw new Error("Wikisource text is not available in this module (adult/sexual material is excluded).");
      if (decision.reason === "not-a-work" || decision.reason === "navigation") throw new Error("Wikisource page is an index or compilation, not a readable text.");
      throw new Error("Wikisource text was not found.");
    }
    return page;
  }

  // Lists the non-redirect sub-pages of a work together with their categories in
  // one generator query, so sub-pages carrying adult categories can be dropped
  // (a clean work can still contain individual excluded pages).
  async function listSubpages(root) {
    const key = normalizeTitle(root);
    const hit = subpageCache.get(key);
    if (hit && Date.now() - hit.at < META_TTL_MS) return hit.titles;
    const pages = new Map();
    let continuation = {};
    let finished = false;
    for (let round = 0; round < 14; round += 1) {
      const data = await api({
        action: "query",
        generator: "allpages",
        gapprefix: `${key}/`,
        gapnamespace: "0",
        gapfilterredir: "nonredirects",
        gaplimit: String(SUBPAGE_PAGE_SIZE),
        prop: "categories",
        cllimit: "max",
        clshow: "!hidden",
        ...continuation,
      }, { maxBytesHint: 6 * 1024 * 1024 });
      for (const page of (data.query && data.query.pages) || []) {
        const title = normalizeTitle(page.title);
        const entry = pages.get(title) || { title, categories: [] };
        for (const category of page.categories || []) entry.categories.push(String(category.title || "").replace(/^[^:]*:/, ""));
        pages.set(title, entry);
      }
      if (pages.size > MAX_SUBPAGES) throw new Error("Wikisource work has too many sub-pages to list in this module.");
      if (!data.continue) {
        finished = true;
        break;
      }
      continuation = Object.fromEntries(Object.entries(data.continue));
    }
    if (!finished) throw new Error("Wikisource work has too many sub-pages to list in this module.");
    const titles = [...pages.values()]
      .filter((entry) => !isAdultTitle(entry.title) && !entry.categories.some(categoryBlocked))
      .map((entry) => entry.title);
    subpageCache.set(key, { at: Date.now(), titles });
    if (subpageCache.size > 30) subpageCache.delete(subpageCache.keys().next().value);
    return titles;
  }

  function naturalCompare(left, right) {
    return String(left).localeCompare(String(right), "en", { numeric: true, sensitivity: "base" });
  }

  async function fetchWikitext(title) {
    const data = await api({
      action: "query",
      titles: title,
      prop: "revisions",
      rvprop: "content",
      rvslots: "main",
      redirects: "1",
    }, { maxBytesHint: 6 * 1024 * 1024 });
    const page = ((data.query && data.query.pages) || [])[0];
    const content = page && page.revisions && page.revisions[0] && page.revisions[0].slots && page.revisions[0].slots.main && page.revisions[0].slots.main.content;
    return typeof content === "string" ? content.slice(0, MAX_WIKITEXT_BYTES) : "";
  }

  function orderedSubpages(root, subpages, wikitext) {
    const existing = new Set(subpages);
    const ordered = [];
    const seen = new Set();
    const add = (title) => {
      if (existing.has(title) && !seen.has(title)) {
        seen.add(title);
        ordered.push(title);
      }
    };
    for (const match of String(wikitext || "").matchAll(/\[\[\s*:?\s*([^\[\]|#{}<>]+?)\s*(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g)) {
      let target = match[1].replace(/_/g, " ");
      if (target.startsWith("/")) target = `${root}${target}`;
      add(normalizeTitle(target));
    }
    [...subpages].sort(naturalCompare).forEach(add);
    // A parent that has sub-sections of its own is only a table of contents.
    return ordered.filter((title) => !subpages.some((other) => other.startsWith(`${title}/`)));
  }

  // ---- HTML -> readable text -----------------------------------------------
  const DROP_CLASSES = new Set([
    "ws-noexport", "noprint", "mw-editsection", "pagenum", "ws-pagenum", "reference", "navbox", "toc", "mw-empty-elt",
    "wst-header", "ws-header", "headertemplate", "mw-cite-backlink",
  ]);
  const VOID_TAGS = new Set(["br", "hr", "img", "meta", "link", "input", "wbr", "col"]);

  function dropElements(html) {
    const opener = /<([a-z][a-z0-9]*)\b[^>]*>/gi;
    let output = "";
    let position = 0;
    let match;
    while ((match = opener.exec(html))) {
      const tag = match[1].toLowerCase();
      if (VOID_TAGS.has(tag)) continue;
      const classAttribute = match[0].match(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      if (!classAttribute) continue;
      const classes = (classAttribute[1] || classAttribute[2] || "").split(/\s+/);
      if (!classes.some((name) => DROP_CLASSES.has(name))) continue;
      output += html.slice(position, match.index);
      let end = opener.lastIndex;
      if (!/\/\s*>$/.test(match[0])) {
        const scan = new RegExp(`<(/?)${tag}\\b[^>]*>`, "gi");
        scan.lastIndex = opener.lastIndex;
        let depth = 1;
        let inner;
        end = html.length;
        while ((inner = scan.exec(html))) {
          if (/\/\s*>$/.test(inner[0])) continue;
          depth += inner[1] ? -1 : 1;
          if (depth === 0) {
            end = scan.lastIndex;
            break;
          }
        }
      }
      position = end;
      opener.lastIndex = end;
    }
    return output + html.slice(position);
  }

  function htmlToText(html) {
    const stripped = dropElements(
      String(html || "")
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
        .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
        .replace(/<(?:link|meta)\b[^>]*>/gi, " ")
        .replace(/[\r\n\t]+/g, " "),
    );
    const text = decodeEntities(
      stripped
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<hr\b[^>]*>/gi, "\n\n")
        .replace(/<\/(?:p|h[1-6]|ul|ol|table|blockquote|dl|pre|figure|section|center)>/gi, "\n\n")
        .replace(/<\/(?:div|li|tr|dd|dt|caption|figcaption)>/gi, "\n")
        .replace(/<\/t[dh]>/gi, "  ")
        .replace(/<li\b[^>]*>/gi, "- ")
        .replace(/<[^>]+>/g, ""),
    );
    return text
      .replace(/\u00a0/g, " ")
      .split("\n")
      .map((line) => line.replace(/[ \t]+/g, " ").trim())
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  // ---- handlers ------------------------------------------------------------
  // Several hits (or category members) collapse into the same work, so a work can recur on a
  // later page. Remember what this session has shown for a list and drop repeats.
  function withoutRepeats(listKey, page, items) {
    if (page <= 1 || !shownByList.has(listKey)) shownByList.set(listKey, new Set());
    const shown = shownByList.get(listKey);
    const fresh = items.filter((item) => !shown.has(item.id));
    fresh.forEach((item) => shown.add(item.id));
    while (shownByList.size > 20) shownByList.delete(shownByList.keys().next().value);
    return fresh;
  }

  async function searchHits(text, inTitle, offset, limit) {
    const phrase = text.replace(/["\\]/g, " ").replace(/\s+/g, " ").trim();
    const data = await api({
      action: "query",
      list: "search",
      srsearch: inTitle ? `intitle:"${phrase}"` : text,
      srnamespace: "0",
      srlimit: String(limit),
      sroffset: String(offset),
      srprop: "size",
    });
    return { titles: ((data.query && data.query.search) || []).map((hit) => hit.title), more: Boolean(data.continue) };
  }

  async function searchResults(query, page = 1) {
    const text = String(query || "").trim().slice(0, 200);
    if (!text) return feedPage("featured", page);
    const current = Math.max(1, Number(page) || 1);
    // Page 1 leads with title matches (so "The Raven" finds the poem), then full-text
    // matches (authors, subjects). Later pages continue the full-text list.
    const titleHits = current === 1 ? await searchHits(text, true, 0, TITLE_SEARCH_SIZE) : { titles: [], more: false };
    const textHits = await searchHits(text, false, (current - 1) * SEARCH_PAGE_SIZE, SEARCH_PAGE_SIZE);
    const items = withoutRepeats(`search:${text.toLowerCase()}`, current, await itemsForRoots([...titleHits.titles, ...textHits.titles]));
    return { items, hasMore: textHits.more && textHits.titles.length > 0 };
  }

  async function extractDetails(id) {
    const page = await resolveWork(id);
    const header = page.header || {};
    const href = pageURL(page.title);
    const byline = [header.author ? `by ${header.author}` : "", header.translator ? `translated by ${header.translator}` : "", header.illustrator ? `illustrated by ${header.illustrator}` : ""].filter(Boolean).join(", ");
    const description = [
      [byline, header.year ? `(${header.year})` : ""].filter(Boolean).join(" "),
      header.notes.length > 500 ? `${header.notes.slice(0, 497).trimEnd()}...` : header.notes,
      "Free text from English Wikisource.",
    ].filter(Boolean).join(" \u2014 ");
    return {
      id: href,
      href,
      url: href,
      title: page.title,
      description,
      image: absoluteImage(page.image),
      author: header.author || "",
      authors: header.author ? [header.author] : [],
      genres: genresFrom(page.categories),
      status: "Completed",
      language: "en",
    };
  }

  async function extractChapters(id) {
    const page = await resolveWork(id);
    const root = page.title;
    const subpages = await listSubpages(root);
    if (!subpages.length) {
      const href = pageURL(root);
      return [{ id: href, href, number: 1, title: root, language: "en" }];
    }
    const wikitext = await fetchWikitext(root);
    const ordered = orderedSubpages(root, subpages, wikitext);
    if (!ordered.length) throw new Error("Wikisource work has no readable chapters.");
    return ordered.map((title, index) => {
      const href = pageURL(title);
      return {
        id: href,
        href,
        number: index + 1,
        title: title.slice(root.length + 1).split("/").join(" \u2014 "),
        language: "en",
      };
    });
  }

  async function extractText(id) {
    const title = titleFromID(id, "chapter");
    const root = rootOf(title);
    const owner = await resolveWork(pageURL(root));
    if (owner.title !== root) throw new Error("Wikisource chapter does not belong to the requested work.");
    const data = await api({
      action: "parse",
      page: title,
      prop: "text|categories",
      redirects: "1",
      disableeditsection: "1",
      disablelimitreport: "1",
      disabletoc: "1",
    }, { maxBytesHint: 12 * 1024 * 1024 });
    const parsed = data.parse;
    if (!parsed || typeof parsed.text !== "string") throw new Error("Wikisource chapter text was unavailable.");
    const parsedTitle = normalizeTitle(parsed.title);
    if (parsedTitle !== root && !parsedTitle.startsWith(`${root}/`)) throw new Error("Wikisource chapter does not belong to the requested work.");
    const categories = (parsed.categories || []).map((row) => String(row.category || "").replace(/_/g, " "));
    if (isAdultTitle(parsedTitle) || categories.some(categoryBlocked)) {
      throw new Error("Wikisource text is not available in this module (adult/sexual material is excluded).");
    }
    if (parsed.text.length > MAX_TEXT_BYTES * 2) throw new Error("Wikisource chapter exceeds the app size limit.");
    const content = htmlToText(parsed.text);
    if (!content) throw new Error("Wikisource chapter text was empty.");
    if (new TextEncoder().encode(content).byteLength > MAX_TEXT_BYTES) throw new Error("Wikisource chapter exceeds the app size limit.");
    const chapterTitle = parsedTitle === root ? root : parsedTitle.slice(root.length + 1).split("/").join(" \u2014 ");
    return { title: chapterTitle, content };
  }

  async function feedPage(feedID, page = 1) {
    const feed = FEEDS[String(feedID || "").toLowerCase()];
    if (!feed) return { items: [], hasMore: false };
    const current = Math.max(1, Number(page) || 1);
    const feedKey = String(feedID).toLowerCase();
    let token = "";
    if (current > 1) {
      token = feedTokens.get(`${feedKey}:${current}`);
      if (token === undefined) {
        // Not seen yet in this session: walk the category from the start.
        let walkToken = "";
        for (let step = 1; step < current; step += 1) {
          const walked = await categoryMembers(feed.category, walkToken);
          walkToken = walked.next;
          feedTokens.set(`${feedKey}:${step + 1}`, walkToken);
          if (!walkToken) return { items: [], hasMore: false };
        }
        token = walkToken;
      }
      if (!token) return { items: [], hasMore: false };
    }
    const members = await categoryMembers(feed.category, token);
    feedTokens.set(`${feedKey}:${current + 1}`, members.next);
    const items = withoutRepeats(`feed:${feedKey}`, current, await itemsForRoots(members.titles));
    return { items, hasMore: Boolean(members.next) };
  }

  async function categoryMembers(category, token) {
    const data = await api({
      action: "query",
      list: "categorymembers",
      cmtitle: `Category:${category}`,
      cmnamespace: "0",
      cmtype: "page",
      cmlimit: String(FEED_PAGE_SIZE),
      cmcontinue: token || undefined,
    });
    return {
      titles: ((data.query && data.query.categorymembers) || []).map((row) => row.title),
      next: (data.continue && data.continue.cmcontinue) || "",
    };
  }

  async function discoveryHome() {
    const sections = [];
    for (const feedID of HOME_FEEDS) {
      const result = await feedPage(feedID, 1);
      sections.push({ id: feedID, title: FEEDS[feedID].title, items: result.items });
    }
    return { sections };
  }

  async function discoveryFeed(feedID, page = 1) {
    return feedPage(feedID, page);
  }

  const handlers = { searchResults, extractDetails, extractChapters, extractText, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
