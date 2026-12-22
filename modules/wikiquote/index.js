"use strict";

// English Wikiquote reader module (contentType "text").
//
// A page (a person, a work, a film, a theme) is a title; its top-level
// sections are the chapters. Very long sections are split into their
// sub-sections so that one chapter stays readable.
//
// Network access goes ONLY through the official MediaWiki Action API
// (https://en.wikiquote.org/w/api.php): plain GET requests, a descriptive
// User-Agent / Api-User-Agent, strictly serial requests and a >=1 s gap.
//
// Licence: Wikiquote text is CC BY-SA 4.0. Every details description and every
// chapter ends with an attribution line that links the page history.
//
// Safety: sexual / adult material is excluded fail-closed on four levels:
// page title and categories (search, discovery, details, chapters, text),
// section headings, and individual quotations (list items / paragraphs that
// contain explicit sexual vocabulary are dropped before the text is returned).
// A category lookup that cannot be completed refuses the page.
(() => {
  const BASE_URL = "https://en.wikiquote.org";
  const API_URL = `${BASE_URL}/w/api.php`;
  const HOST = "en.wikiquote.org";
  const LICENSE_URL = "https://creativecommons.org/licenses/by-sa/4.0/";
  const USER_AGENT = "SynthetiqBooks-Wikiquote/0.1.0 (+https://github.com/Synthetiq-HQ/synthetiq-manga-sources; open-source reader module)";
  const DEFAULT_HEADERS = {
    Accept: "application/json",
    "Accept-Language": "en",
    "User-Agent": USER_AGENT,
    "Api-User-Agent": USER_AGENT,
  };
  const MIN_REQUEST_GAP_MS = 1050;
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const RETRYABLE_API_CODES = new Set(["ratelimited", "maxlag", "readonly", "cirrussearch-too-busy-error", "cirrussearch-backend-error"]);
  const TITLE_SEARCH_SIZE = 10;
  const TEXT_SEARCH_SIZE = 20;
  const FEED_PAGE_SIZE = 20;
  const LOOKUP_BATCH = 20;
  const MAX_ROUNDS = 8;
  const MAX_CHAPTERS = 400;
  const SPLIT_CODEPOINTS = 30000;
  const INTRO_MIN_CODEPOINTS = 400;
  // Sections this small hold nothing but a "Main article" pointer to another page.
  const MIN_SECTION_CODEPOINTS = 80;
  const MAX_JSON_BYTES = 14 * 1024 * 1024;
  const MAX_TEXT_BYTES = 6 * 1024 * 1024;
  const META_TTL_MS = 15 * 60 * 1000;
  const MAX_META_CACHE = 400;

  // ---- adult / sexualised material: excluded everywhere, fail-closed -------
  const ADULT_CATEGORY = /\b(?:erotic\w*|porn\w*|sex|sexes|\w*sexual\w*|sexuality|intersex\w*|sexolog\w*|pederast\w*|pa?edophil\w*|obscen\w*|prostitut\w*|brothel\w*|hentai|nsfw|smut\w*|fetish\w*|bdsm|lewd|bawdy|aphrodisiac\w*|nudity|kama[\s-]?sutra|incest\w*|adult[\s-]content|mature[\s-]content|r-?18|adult films?|sex workers?|strippers?|playboy|rape\w*)\b/i;
  const ADULT_TITLE = /\b(?:erotic\w*|porn\w*|hentai|nsfw|kama[\s-]?sutra|fanny hill|\w*sexual\w*|sexuality|intersex\w*|sexes|sex|sexy|sexolog\w*|pederast\w*|pa?edophil\w*|obscen\w*|brothel\w*|prostitut\w*|lewd|smut\w*|aphrodisiac\w*|incest\w*|orgasm\w*|masturbat\w*|fellatio|nudity|nude|strippers?|playboy|rape\w*|fuck\w*|lust)\b/i;
  // The introduction of a page names what it is about; pages about adult-industry people, works or
  // services are excluded even though their categories do not say so.
  const ADULT_INTRO = /\b(?:porn\w*|erotic\w*|adult (?:films?|videos?|entertain\w*|models?|actors?|actress\w*|magazines?|industry|content|websites?)|hentai|sex (?:workers?|symbols?|tapes?|scenes?|shops?|toys?)|escorts?|strip(?:per|pers|tease)s?|prostitut\w*|sexually explicit|playboy|penthouse magazine|bdsm|fetish\w*|cam ?girls?|onlyfans|xxx|nsfw|sexual (?:abuse|assault|violence|content|acts?)|rapists?|paedophil\w*|pedophil\w*|child (?:sexual )?abuse)\b/i;
  // Explicit vocabulary: a quotation (list item or paragraph) containing one of these is dropped.
  const EXPLICIT_TEXT = /\b(?:porn\w*|erotic\w*|orgasm\w*|masturbat\w*|blow ?jobs?|hand ?jobs?|fellatio|cunnilingus|cunts?|pussy|pussies|vagina\w*|penis\w*|clitor\w*|semen|ejaculat\w*|whores?|sluts?|hentai|incest\w*|intercourse|rape[sd]?|raping|rapists?|molest\w*|pa?edophil\w*|prostitut\w*|brothels?|sex|sexes|sexy|sexual|sexually|sexuality|nudes?|nudity|fuck\w*|motherfuck\w*|boners?|erection|orgy|orgies|bdsm|fetish\w*|nsfw)\b/i;
  // Pages that are navigation, not readable quotations.
  const NAVIGATION_CATEGORY = /^(?:disambiguation pages|redirects?\b|soft redirects|wikiquote soft redirects|lists?\b)/i;
  const NON_WORK_TITLE = /^(?:list of|lists of|index of|quotes of the day)\b/i;
  const EXCLUDED_HEADING = /^(?:see also|external links|references?|notes?|footnotes?|further reading|bibliography|sources?|citations|gallery|contents|navigation)$/i;
  const GENRE_NOISE = /stubs?$|cleanup|pages|articles|isbn|wikidata|redirects|noindexed|copyright|unsourced|wikiquote|^living people|births?$|deaths?$|^user|needing|templates?|warnings|placeholders|workaround|^themes$|^all |^public domain works$/i;
  const RESERVED_NAMESPACES = new Set([
    "wikiquote", "wikiquote talk", "portal", "category", "file", "image", "template", "help", "special", "talk", "user",
    "user talk", "mediawiki", "module", "draft", "topic", "gadget", "project", "media", "wq", "wp", "w", "commons", "c",
  ]);

  const FEEDS = {
    "literary-works": { title: "Literary works", category: "Literary works" },
    philosophers: { title: "Philosophers", category: "Philosophers" },
    "novelists-us": { title: "American novelists", category: "Novelists from the United States" },
    "novelists-uk": { title: "English novelists", category: "Novelists from England" },
    poets: { title: "English poets", category: "Poets from England" },
    plays: { title: "Plays", category: "Plays" },
    themes: { title: "Themes", category: "Themes" },
    proverbs: { title: "Proverbs", category: "Proverbs" },
    anime: { title: "Anime", category: "Anime" },
  };
  const HOME_FEEDS = ["literary-works", "philosophers", "novelists-us"];

  const metaCache = new Map();
  const sectionCache = new Map();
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

  function plainText(value) {
    return decodeEntities(String(value || "").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
  }

  function normalizeTitle(value) {
    const title = String(value || "").replace(/_/g, " ").replace(/\s+/g, " ").trim();
    return title ? title.charAt(0).toUpperCase() + title.slice(1) : "";
  }

  function encodePathPart(value) {
    return encodeURIComponent(value).replace(/[!'()*~]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  function pageURL(title) {
    const path = normalizeTitle(title).replace(/ /g, "_").split("/").map(encodePathPart).join("/");
    return `${BASE_URL}/wiki/${path}`;
  }

  // Chapter ids are the page URL plus a fragment naming the section anchor.
  // "~intro~<anchor>" names the text of a split section that precedes its first sub-section.
  function chapterURL(title, anchor, intro) {
    return `${pageURL(title)}#${encodePathPart(`${intro ? "~intro~" : ""}${anchor}`)}`;
  }

  function parseID(value, kind = "title") {
    const input = String(value || "").trim();
    let url;
    try {
      url = new URL(input);
    } catch (_) {
      throw new Error(`Invalid Wikiquote ${kind} identifier.`);
    }
    if (url.protocol !== "https:" || url.hostname !== HOST || url.username || url.password || url.port) {
      throw new Error(`Invalid Wikiquote ${kind} host.`);
    }
    if (!url.pathname.startsWith("/wiki/") || url.pathname.length <= 6) throw new Error(`Invalid Wikiquote ${kind} identifier.`);
    let title;
    let fragment = "";
    try {
      title = normalizeTitle(decodeURIComponent(url.pathname.slice(6)));
      fragment = url.hash ? decodeURIComponent(url.hash.slice(1)) : "";
    } catch (_) {
      throw new Error(`Invalid Wikiquote ${kind} identifier.`);
    }
    if (!title || title.length > 250 || /[\u0000-\u001f\u007f|[\]{}<>#]/.test(title) || title.startsWith("/") || title.includes("//")) {
      throw new Error(`Invalid Wikiquote ${kind} identifier.`);
    }
    if (fragment.length > 300 || /[\u0000-\u001f\u007f]/.test(fragment)) throw new Error(`Invalid Wikiquote ${kind} identifier.`);
    const colon = title.indexOf(":");
    if (colon > 0 && RESERVED_NAMESPACES.has(title.slice(0, colon).toLowerCase())) {
      throw new Error(`Wikiquote ${kind} identifier is not a main-namespace page.`);
    }
    return { title, fragment };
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
    if (typeof globalThis.fetchv2 !== "function") throw new Error("Wikiquote requires the fetchv2 bridge.");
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
        lastError = new Error(`Wikiquote request failed with HTTP ${status || "error"}.`);
        if (RETRYABLE_STATUS.has(status) && attempt < 3) {
          await pause(status === 429 ? 4000 * attempt : 1500 * attempt);
          continue;
        }
        break;
      }
      if (response.bodyDropped) throw new Error("Wikiquote response exceeded the app size limit.");
      const body = await responseText(response);
      if (!body) throw new Error("Wikiquote returned an empty response.");
      if (body.length > MAX_JSON_BYTES) throw new Error("Wikiquote response exceeded the module safety limit.");
      let data;
      try {
        data = JSON.parse(body);
      } catch (_) {
        throw new Error("Wikiquote returned a non-JSON response (rate limit or block page).");
      }
      if (!data || typeof data !== "object") throw new Error("Wikiquote returned an unexpected response.");
      if (data.error) {
        const code = String(data.error.code || "error");
        if (RETRYABLE_API_CODES.has(code) && attempt < 3) {
          await pause(3000 * attempt);
          continue;
        }
        const error = new Error(`Wikiquote API error: ${code}.`);
        error.apiCode = code;
        throw error;
      }
      return data;
    }
    throw lastError || new Error("Wikiquote request failed.");
  }

  // ---- page metadata (categories, thumbnail, intro) -----------------------------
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

  function absorbPages(target, data) {
    for (const page of (data.query && data.query.pages) || []) {
      const key = normalizeTitle(page.title);
      const existing = target.get(key) || {
        title: key, ns: Number(page.ns), missing: false, redirect: false, length: 0, index: Number.MAX_SAFE_INTEGER, categories: [], image: "", extract: "",
      };
      if (page.missing || page.invalid) existing.missing = true;
      if (page.redirect) existing.redirect = true;
      if (Number.isFinite(Number(page.length))) existing.length = Number(page.length);
      if (Number.isFinite(Number(page.index))) existing.index = Math.min(existing.index, Number(page.index));
      for (const category of page.categories || []) existing.categories.push(String(category.title || "").replace(/^[^:]*:/, ""));
      if (page.thumbnail && page.thumbnail.source) existing.image = String(page.thumbnail.source);
      if (typeof page.extract === "string" && page.extract) existing.extract = page.extract;
      target.set(key, existing);
    }
  }

  // Runs a (possibly generator) query to completion of its property lists.
  // Returns the merged pages and the generator continuation (the next page of the list), if any.
  // If the property lists cannot be completed the call throws (fail-closed).
  async function queryPages(params, options = {}) {
    const pages = new Map();
    const aliases = new Map();
    let continuation = {};
    let next = null;
    let finished = false;
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const data = await api({ action: "query", ...params, ...continuation }, { maxBytesHint: options.maxBytesHint || 6 * 1024 * 1024 });
      const query = data.query || {};
      for (const row of [...(query.normalized || []), ...(query.redirects || [])]) aliases.set(normalizeTitle(row.from), normalizeTitle(row.to));
      absorbPages(pages, data);
      if (!data.continue) {
        finished = true;
        break;
      }
      const keys = Object.keys(data.continue);
      const generatorKeys = keys.filter((key) => /^g[a-z]{2,4}(?:continue|offset)$/.test(key) || key === "gsroffset");
      if (generatorKeys.length) {
        next = Object.fromEntries(generatorKeys.map((key) => [key, data.continue[key]]));
        finished = true;
        break;
      }
      continuation = Object.fromEntries(Object.entries(data.continue));
    }
    if (!finished) throw new Error("Wikiquote category list could not be completed; refusing the page (safety filter).");
    return { pages, aliases, next };
  }

  const LIST_PROPS = {
    prop: "categories|pageimages|info|extracts",
    cllimit: "max",
    clshow: "!hidden",
    piprop: "thumbnail",
    pithumbsize: "320",
    pilimit: "max",
    exintro: "1",
    explaintext: "1",
    exlimit: "max",
    exchars: "1200",
    exsectionformat: "plain",
  };

  function finishPage(page) {
    return { ...page, categories: [...new Set(page.categories)] };
  }

  // Looks titles up (<=25 per request) and returns page records.
  // Redirects are resolved. Every record carries the introduction text used by the safety filter.
  async function lookupPages(titles) {
    const wanted = [...new Set(titles.map(normalizeTitle).filter(Boolean))];
    const resolved = new Map();
    const missing = [];
    for (const title of wanted) {
      const hit = cacheGet(`p:${title}`);
      if (hit) resolved.set(title, hit);
      else missing.push(title);
    }
    for (let offset = 0; offset < missing.length; offset += LOOKUP_BATCH) {
      const batch = missing.slice(offset, offset + LOOKUP_BATCH);
      const { pages, aliases } = await queryPages({ ...LIST_PROPS, titles: batch.join("|"), redirects: "1" });
      for (const requested of batch) {
        let target = requested;
        for (let hop = 0; hop < 3 && aliases.has(target); hop += 1) target = aliases.get(target);
        const page = pages.get(target);
        if (!page) throw new Error("Wikiquote did not return the requested page.");
        const record = { ...finishPage(page), requested, redirected: target !== requested };
        resolved.set(requested, record);
        cachePut(`p:${requested}`, record);
      }
    }
    return wanted.map((title) => resolved.get(title)).filter(Boolean);
  }

  function verdict(page) {
    if (!page || page.missing || page.ns !== 0) return { ok: false, reason: "unavailable" };
    if (isAdultTitle(page.title) || page.categories.some(categoryBlocked)) return { ok: false, reason: "adult" };
    if (ADULT_INTRO.test(page.extract || "")) return { ok: false, reason: "adult" };
    if (page.redirect) return { ok: false, reason: "navigation" };
    if (NON_WORK_TITLE.test(page.title) || page.categories.some((name) => NAVIGATION_CATEGORY.test(name))) return { ok: false, reason: "navigation" };
    return { ok: true, reason: "" };
  }

  function genresFrom(categories) {
    return categories.filter((name) => name && !GENRE_NOISE.test(name) && !categoryBlocked(name)).slice(0, 8);
  }

  function absoluteImage(value) {
    if (!value) return "";
    try {
      const url = new URL(value, BASE_URL);
      if (url.protocol !== "https:") return "";
      if (!["upload.wikimedia.org", "thumb.wikimedia.org", HOST].includes(url.hostname)) return "";
      return url.toString();
    } catch (_) {
      return "";
    }
  }

  function itemFromPage(page) {
    const href = pageURL(page.title);
    return {
      id: href,
      href,
      url: href,
      title: page.title,
      image: absoluteImage(page.image),
      author: "",
      genres: genresFrom(page.categories),
      status: "Quotations (CC BY-SA 4.0)",
      language: "en",
    };
  }

  function itemsFromPages(pages) {
    const seen = new Set();
    const items = [];
    for (const page of [...pages].sort((left, right) => left.index - right.index)) {
      if (seen.has(page.title) || !verdict(page).ok) continue;
      seen.add(page.title);
      items.push(itemFromPage(page));
    }
    return items;
  }

  // ---- page resolution -----------------------------------------------------
  async function resolvePage(id) {
    const { title } = parseID(id, "page");
    const [page] = await lookupPages([title]);
    const decision = verdict(page);
    if (!decision.ok) {
      if (decision.reason === "adult") throw new Error("Wikiquote page is not available in this module (adult/sexual material is excluded).");
      if (decision.reason === "navigation") throw new Error("Wikiquote page is a list or disambiguation page, not a readable collection of quotations.");
      throw new Error("Wikiquote page was not found.");
    }
    return page;
  }

  // ---- sections -----------------------------------------------------------------
  async function loadSections(title) {
    const key = normalizeTitle(title);
    const hit = sectionCache.get(key);
    if (hit && Date.now() - hit.at < META_TTL_MS) return hit.sections;
    const data = await api({ action: "parse", page: key, prop: "tocdata", redirects: "1" });
    const parsed = data.parse;
    if (!parsed || !parsed.tocdata || !Array.isArray(parsed.tocdata.sections)) throw new Error("Wikiquote section list was unavailable.");
    if (normalizeTitle(parsed.title) !== key) throw new Error("Wikiquote section list does not belong to the requested page.");
    const sections = [];
    for (const row of parsed.tocdata.sections) {
      if (!/^\d+$/.test(String(row.index))) continue;
      const anchor = String(row.anchor || "");
      if (!anchor) continue;
      sections.push({
        index: Number(row.index),
        level: Number(row.hLevel),
        line: plainText(row.line),
        anchor,
        offset: Number(row.codepointOffset) || 0,
      });
    }
    sectionCache.set(key, { at: Date.now(), sections });
    if (sectionCache.size > 30) sectionCache.delete(sectionCache.keys().next().value);
    return sections;
  }

  function sectionBlocked(section) {
    return EXCLUDED_HEADING.test(section.line) || isAdultTitle(section.line) || !section.line;
  }

  // Builds the chapter list: top-level sections, with oversized sections replaced by
  // their sub-sections (and an introduction chapter when the section has text of its own).
  function planChapters(sections, pageLength) {
    const count = sections.length;
    if (!count) return [];
    const total = Math.max(Number(pageLength) || 0, sections[count - 1].offset + 1);
    const nodes = sections.map((section, index) => {
      let last = index + 1;
      while (last < count && sections[last].level > section.level) last += 1;
      return { section, last, end: last < count ? sections[last].offset : total };
    });
    const chapters = [];
    const visit = (from, to, prefix) => {
      let index = from;
      while (index < to) {
        const node = nodes[index];
        const own = index;
        index = node.last;
        if (sectionBlocked(node.section)) continue;
        const title = prefix ? `${prefix} \u2014 ${node.section.line}` : node.section.line;
        const kids = sections.slice(own + 1, node.last);
        const childLevel = kids.length ? Math.min(...kids.map((kid) => kid.level)) : 0;
        const direct = kids.filter((kid) => kid.level === childLevel);
        if (node.end - node.section.offset > SPLIT_CODEPOINTS && direct.length >= 2) {
          if (direct[0].offset - node.section.offset > INTRO_MIN_CODEPOINTS) chapters.push({ section: node.section, title: `${title} \u2014 Introduction`, intro: true });
          visit(own + 1, node.last, title);
        } else if (node.end - node.section.offset >= MIN_SECTION_CODEPOINTS || node.last >= count) {
          chapters.push({ section: node.section, title, intro: false });
        }
      }
    };
    visit(0, count, "");
    return chapters;
  }

  // ---- HTML -> readable text -----------------------------------------------
  const DROP_CLASSES = new Set([
    "noprint", "mw-editsection", "reference", "navbox", "toc", "mw-empty-elt", "mw-cite-backlink", "thumb", "gallery",
    "infobox", "sistersitebox", "metadata", "ambox", "hatnote", "references", "reflist", "mw-references-wrap",
  ]);
  const DROP_TAGS = new Set(["figure", "table", "sup", "style", "script"]);
  const VOID_TAGS = new Set(["br", "hr", "img", "meta", "link", "input", "wbr", "col"]);

  function dropElements(html, keepCaptions = false) {
    const opener = /<([a-z][a-z0-9]*)\b[^>]*>/gi;
    let output = "";
    let position = 0;
    let match;
    while ((match = opener.exec(html))) {
      const tag = match[1].toLowerCase();
      if (VOID_TAGS.has(tag)) continue;
      let drop = DROP_TAGS.has(tag) && !(keepCaptions && tag === "figure");
      if (!drop && !DROP_TAGS.has(tag)) {
        const classAttribute = match[0].match(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
        if (!classAttribute) continue;
        drop = (classAttribute[1] || classAttribute[2] || "").split(/\s+/).some((name) => DROP_CLASSES.has(name));
      }
      if (!drop) continue;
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

  // Removes top-level quotations (list items directly inside the outermost list, or
  // free paragraphs) whose text contains explicit sexual vocabulary. Returns { html, dropped }.
  function dropExplicitItems(html) {
    const tag = /<(\/?)(ul|ol|dl|li|dd|dt|p)\b[^>]*>/gi;
    let output = "";
    let position = 0;
    let listDepth = 0;
    let itemStart = -1;
    let paragraphStart = -1;
    let dropped = 0;
    let match;
    const consider = (start, end) => {
      if (EXPLICIT_TEXT.test(plainText(html.slice(start, end)))) {
        output += html.slice(position, start);
        position = end;
        dropped += 1;
      }
    };
    while ((match = tag.exec(html))) {
      const closing = Boolean(match[1]);
      const name = match[2].toLowerCase();
      if (name === "ul" || name === "ol" || name === "dl") {
        listDepth += closing ? -1 : 1;
        if (listDepth < 0) listDepth = 0;
      } else if (name === "p") {
        if (listDepth !== 0) continue;
        if (!closing) paragraphStart = match.index;
        else if (paragraphStart >= 0) {
          consider(paragraphStart, match.index + match[0].length);
          paragraphStart = -1;
        }
      } else if (listDepth === 1) {
        if (!closing && itemStart < 0) itemStart = match.index;
        else if (closing && itemStart >= 0) {
          consider(itemStart, match.index + match[0].length);
          itemStart = -1;
        }
      }
    }
    return { html: output + html.slice(position), dropped };
  }

  function htmlToText(html, keepCaptions = false) {
    const stripped = dropElements(
      String(html || "")
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(/<(?:link|meta)\b[^>]*>/gi, " ")
        .replace(/[\r\n\t]+/g, " "),
      keepCaptions,
    );
    // Captions become paragraphs so that they pass through the same explicit-content filter.
    const { html: kept } = dropExplicitItems(keepCaptions ? stripped.replace(/<(\/?)figcaption\b[^>]*>/gi, "<$1p>") : stripped);
    let depth = 0;
    const text = decodeEntities(
      kept
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<hr\b[^>]*>/gi, "\n\n")
        .replace(/<(\/?)(ul|ol|dl|li|dd|dt|p|h[1-6]|div|blockquote|pre)\b[^>]*>/gi, (all, close, name) => {
          const tag = name.toLowerCase();
          if (tag === "ul" || tag === "ol" || tag === "dl") {
            depth = Math.max(0, depth + (close ? -1 : 1));
            return close && depth === 0 ? "\n\n" : "";
          }
          if (tag === "li") {
            if (close) return "";
            return depth <= 1 ? "\n\n\u2022 " : `\n${"    ".repeat(Math.max(0, depth - 2))}    \u2013 `;
          }
          if (tag === "dd" || tag === "dt") return close ? "" : `\n${"    ".repeat(Math.max(0, depth - 1))}`;
          if (/^h[1-6]$/.test(tag)) return "\n\n";
          return close ? "\n\n" : "\n";
        })
        .replace(/<[^>]+>/g, ""),
    );
    return text
      .replace(/\u00a0/g, " ")
      .split("\n")
      .map((line) => {
        const lead = line.match(/^ */)[0].length;
        const rest = line.slice(lead).replace(/[ \t]+/g, " ").trim();
        return rest ? `${" ".repeat(Math.floor(lead / 4) * 4)}${rest}` : "";
      })
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function attributionLine(title) {
    return `Text from English Wikiquote, \u201c${title}\u201d (${pageURL(title)}), available under CC BY-SA 4.0 (${LICENSE_URL}). Authors are listed in the page history.`;
  }

  // ---- handlers ------------------------------------------------------------
  // The same page can recur on a later page of a list. Remember what this session has shown and drop repeats.
  function withoutRepeats(listKey, page, items) {
    if (page <= 1 || !shownByList.has(listKey)) shownByList.set(listKey, new Set());
    const shown = shownByList.get(listKey);
    const fresh = items.filter((item) => !shown.has(item.id));
    fresh.forEach((item) => shown.add(item.id));
    while (shownByList.size > 20) shownByList.delete(shownByList.keys().next().value);
    return fresh;
  }

  // One request: search hits with their categories and thumbnails.
  async function searchPages(text, inTitle, offset, limit) {
    const phrase = text.replace(/["\\]/g, " ").replace(/\s+/g, " ").trim();
    if (!phrase) return { pages: [], more: false };
    const { pages, next } = await queryPages({
      ...LIST_PROPS,
      generator: "search",
      gsrsearch: inTitle ? `intitle:"${phrase}"` : phrase,
      gsrnamespace: "0",
      gsrlimit: String(limit),
      gsroffset: String(offset),
    });
    return { pages: [...pages.values()], more: Boolean(next) };
  }

  async function searchResults(query, page = 1) {
    const text = String(query || "").trim().slice(0, 200);
    if (!text) return feedPage(HOME_FEEDS[0], page);
    // Adult-themed queries are refused outright (fail-closed).
    if (isAdultTitle(text) || EXPLICIT_TEXT.test(text) || ADULT_INTRO.test(text)) return { items: [], hasMore: false };
    const current = Math.max(1, Number(page) || 1);
    // Page 1 leads with title matches (so "Pride and Prejudice" finds the work), then full-text matches.
    const titleHits = current === 1 ? await searchPages(text, true, 0, TITLE_SEARCH_SIZE) : { pages: [], more: false };
    const textHits = await searchPages(text, false, (current - 1) * TEXT_SEARCH_SIZE, TEXT_SEARCH_SIZE);
    const ordered = [...titleHits.pages.map((entry) => ({ ...entry, index: entry.index })), ...textHits.pages.map((entry) => ({ ...entry, index: entry.index + 1000 }))];
    const items = withoutRepeats(`search:${text.toLowerCase()}`, current, itemsFromPages(ordered));
    return { items, hasMore: textHits.more && textHits.pages.length > 0 };
  }

  async function extractDetails(id) {
    const page = await resolvePage(id);
    const href = pageURL(page.title);
    const intro = String(page.extract || "").replace(/\s+/g, " ").trim();
    const summary = intro.length > 700 ? `${intro.slice(0, 697).trimEnd()}...` : intro;
    const description = [summary, `Quotations from English Wikiquote, available under CC BY-SA 4.0 (${LICENSE_URL}).`].filter(Boolean).join(" \u2014 ");
    return {
      id: href,
      href,
      url: href,
      title: page.title,
      description,
      image: absoluteImage(page.image),
      author: "Wikiquote contributors",
      authors: ["Wikiquote contributors"],
      genres: genresFrom(page.categories),
      status: "Quotations (CC BY-SA 4.0)",
      language: "en",
    };
  }

  async function extractChapters(id) {
    const page = await resolvePage(id);
    const sections = await loadSections(page.title);
    if (!sections.length) {
      const href = pageURL(page.title);
      return [{ id: href, href, number: 1, title: page.title, language: "en" }];
    }
    const plan = planChapters(sections, page.length);
    if (!plan.length) throw new Error("Wikiquote page has no readable sections.");
    if (plan.length > MAX_CHAPTERS) throw new Error("Wikiquote page has too many sections to list in this module.");
    return plan.map((entry, index) => {
      const href = chapterURL(page.title, entry.section.anchor, entry.intro);
      return { id: href, href, number: index + 1, title: entry.title, language: "en" };
    });
  }

  async function extractText(id) {
    const { title, fragment } = parseID(id, "chapter");
    const page = await resolvePage(pageURL(title));
    const sections = await loadSections(page.title);
    const footer = `\n\n\u2014\n${attributionLine(page.title)}`;
    let params;
    let anchor = "";
    let intro = false;
    let chapterTitle = page.title;
    if (!fragment) {
      if (sections.length) throw new Error("Wikiquote chapter needs a section reference.");
      params = { action: "parse", page: page.title, prop: "text", redirects: "0" };
    } else {
      intro = fragment.startsWith("~intro~");
      anchor = intro ? fragment.slice(7) : fragment;
      const section = sections.find((entry) => entry.anchor === anchor);
      if (!section) throw new Error("Wikiquote chapter does not belong to the requested page.");
      if (sectionBlocked(section)) throw new Error("Wikiquote section is not available in this module.");
      const planned = planChapters(sections, page.length).find((entry) => entry.section === section && entry.intro === intro);
      if (!planned) throw new Error("Wikiquote chapter does not belong to the requested page.");
      chapterTitle = planned.title;
      params = { action: "parse", page: page.title, prop: "text", section: String(section.index), redirects: "0" };
    }
    const data = await api({ ...params, disableeditsection: "1", disablelimitreport: "1", disabletoc: "1" }, { maxBytesHint: 12 * 1024 * 1024 });
    const parsed = data.parse;
    if (!parsed || typeof parsed.text !== "string") throw new Error("Wikiquote chapter text was unavailable.");
    if (normalizeTitle(parsed.title) !== page.title) throw new Error("Wikiquote chapter does not belong to the requested page.");
    if (parsed.text.length > MAX_TEXT_BYTES * 2) throw new Error("Wikiquote chapter exceeds the app size limit.");
    let html = parsed.text;
    if (anchor) {
      // The page may have been edited since the section list was read: the first heading must be the expected one.
      const heading = html.match(/<h[1-6]\b[^>]*\bid="([^"]*)"/i);
      if (!heading || decodeEntities(heading[1]) !== anchor) {
        throw new Error("Wikiquote section changed while reading; please reload the chapter list.");
      }
      const headings = [...html.matchAll(/<div\b[^>]*class="[^"]*\bmw-heading\b/gi)];
      if (intro && headings.length > 1) html = html.slice(0, headings[1].index);
      // Drop the section's own heading: the chapter title already names it.
      html = html.replace(/<div\b[^>]*class="[^"]*\bmw-heading\b[^"]*"[^>]*>[\s\S]*?<\/h[1-6]>\s*<\/div>/i, "");
    }
    // Image captions on Wikiquote are often quotations of their own; they are only used when nothing else is left.
    const content = htmlToText(html) || htmlToText(html, true);
    if (!content) throw new Error("Wikiquote chapter text was empty.");
    const result = `${content}${footer}`;
    if (new TextEncoder().encode(result).byteLength > MAX_TEXT_BYTES) throw new Error("Wikiquote chapter exceeds the app size limit.");
    return { title: chapterTitle, content: result };
  }

  async function categoryPage(category, token) {
    const { pages, next } = await queryPages({
      ...LIST_PROPS,
      generator: "categorymembers",
      gcmtitle: `Category:${category}`,
      gcmnamespace: "0",
      gcmtype: "page",
      gcmlimit: String(FEED_PAGE_SIZE),
      ...(token || {}),
    });
    return { pages: [...pages.values()], next };
  }

  async function feedPage(feedID, page = 1) {
    const feedKey = String(feedID || "").toLowerCase();
    const feed = FEEDS[feedKey];
    if (!feed) return { items: [], hasMore: false };
    const current = Math.max(1, Number(page) || 1);
    let token = null;
    if (current > 1) {
      token = feedTokens.get(`${feedKey}:${current}`);
      if (token === undefined) {
        // Not seen yet in this session: walk the category from the start.
        let walkToken = null;
        for (let step = 1; step < current; step += 1) {
          const walked = await categoryPage(feed.category, walkToken);
          walkToken = walked.next;
          feedTokens.set(`${feedKey}:${step + 1}`, walkToken);
          if (!walkToken) return { items: [], hasMore: false };
        }
        token = walkToken;
      }
      if (!token) return { items: [], hasMore: false };
    }
    const members = await categoryPage(feed.category, token);
    feedTokens.set(`${feedKey}:${current + 1}`, members.next);
    const items = withoutRepeats(`feed:${feedKey}`, current, itemsFromPages(members.pages));
    return { items, hasMore: Boolean(members.next) };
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
