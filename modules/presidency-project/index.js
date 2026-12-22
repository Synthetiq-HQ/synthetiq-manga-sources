"use strict";

(() => {
  const SITE = "https://www.presidency.ucsb.edu";
  const HOSTS = new Set(["www.presidency.ucsb.edu", "presidency.ucsb.edu"]);
  const NAME = "The American Presidency Project";
  const PAGE_SIZE = 25;
  const HOME_SIZE = 10;
  const MAX_TEXT_BYTES = 2 * 1024 * 1024;
  const MAX_CACHED_RESPONSES = 16;
  // The site asks crawlers for a long delay; a person using the app makes one request per action, and
  // the module never sends two requests closer together than this.
  const REQUEST_INTERVAL_MS = 1100;
  const MAX_ATTEMPTS = 3;
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const DEFAULT_HEADERS = { Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8", "Accept-Language": "en-US,en;q=0.9" };
  const CITATION_LINE = "Gerhard Peters and John T. Woolley, The American Presidency Project, University of California, Santa Barbara (presidency.ucsb.edu).";

  // category id on the site's advanced search -> feed
  const FEEDS = {
    recent: { title: "Recent Documents", category: "" },
    "state-of-the-union": { title: "State of the Union Addresses", category: "45" },
    inaugural: { title: "Inaugural Addresses", category: "46" },
    "executive-orders": { title: "Executive Orders", category: "58" },
    farewell: { title: "Farewell Addresses", category: "52" },
    fireside: { title: "Fireside Chats", category: "53" },
    federalist: { title: "The Federalist Papers", category: "511" },
    "party-platforms": { title: "Party Platforms", category: "66" },
  };
  const HOME_FEEDS = ["recent", "state-of-the-union", "inaugural"];

  // Fail closed: an archive of government papers should not carry adult material, but any title, category
  // or text that looks explicit is never listed, described or read.
  const BLOCKED_TITLE = /\b(?:porn\w*|erotic\w*|nsfw|hentai|xxx|nude|nudity|naked|obscen\w*|lewd|smut|fetish\w*|orgy|sex\s*tapes?|sexually\s+explicit|adult\s+(?:entertainment|content|videos?|films?|movies?|sites?)|strip\s*clubs?|escort\s+services?)\b/i;
  const BLOCKED_QUERY = /\b(?:porn\w*|erotic\w*|nsfw|hentai|xxx|nude|nudes|nudity|naked|lewd|smut|fetish\w*|orgy|sex\s*tapes?|sexy|milf|onlyfans|camgirls?|adult\s+(?:videos?|films?|movies?|sites?|content))\b/i;
  const BLOCKED_BODY = /\b(?:fellatio|cunnilingus|masturbat\w*|ejaculat\w*|orgasm\w*|genitalia|pornographic\s+(?:film|video|movie|image)s?)\b/gi;

  const responseCache = new Map();
  let nextRequestAt = 0;

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function decodeEntities(value) {
    const named = {
      amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', laquo: "\u00ab", raquo: "\u00bb", hellip: "\u2026",
      mdash: "\u2014", ndash: "\u2013", lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d",
      eacute: "\u00e9", egrave: "\u00e8", agrave: "\u00e0", aacute: "\u00e1", iacute: "\u00ed", oacute: "\u00f3", uacute: "\u00fa",
      ntilde: "\u00f1", ccedil: "\u00e7", uuml: "\u00fc", ouml: "\u00f6", auml: "\u00e4", sect: "\u00a7", para: "\u00b6",
      deg: "\u00b0", frac12: "\u00bd", frac14: "\u00bc", frac34: "\u00be", middot: "\u00b7", bull: "\u2022", copy: "\u00a9",
      cent: "\u00a2", pound: "\u00a3", times: "\u00d7", ensp: " ", emsp: " ", thinsp: " ",
    };
    const safeCodePoint = (code) => (Number.isInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "");
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeCodePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_, decimal) => safeCodePoint(parseInt(decimal, 10)))
      .replace(/&([a-z0-9]+);/gi, (match, name) => (Object.prototype.hasOwnProperty.call(named, name.toLowerCase()) ? named[name.toLowerCase()] : match));
  }

  function cleanLine(value) {
    return decodeEntities(String(value || "").replace(/<[^>]+>/g, " ")).replace(/[\s\u00a0]+/g, " ").trim();
  }

  // ---- identifiers -------------------------------------------------------

  function normalizeSlug(value) {
    let input = String(value || "").trim();
    const url = input.match(/^https:\/\/(?:www\.)?presidency\.ucsb\.edu\/documents\/([^?#]+)(?:[?#].*)?$/i);
    if (url) input = url[1];
    else if (/^[a-z]+:\/\//i.test(input)) throw new Error("Invalid American Presidency Project document identifier.");
    input = input.replace(/^\/?documents\//i, "").replace(/^\/+|\/+$/g, "").toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{0,250}$/.test(input)) throw new Error("Invalid American Presidency Project document identifier.");
    return input;
  }

  function documentURL(slug) {
    return `${SITE}/documents/${slug}`;
  }

  function isChallengePage(body) {
    const head = String(body || "").slice(0, 16 * 1024).toLowerCase();
    return /<title\b[^>]*>[\s\S]*?(?:just a moment|attention required|checking your browser|access denied)/i.test(head)
      || /cf-chl-|cf-turnstile|challenge-platform|verify you are human/i.test(head);
  }

  function titleBlocked(value) {
    return BLOCKED_TITLE.test(String(value || ""));
  }

  // ---- network -----------------------------------------------------------

  async function responseText(response) {
    if (!response) return "";
    if (typeof response.text === "function") {
      const body = await response.text();
      if (typeof body === "string") return body;
    }
    return typeof response.body === "string" ? response.body : "";
  }

  async function waitForRequestSlot() {
    const now = Date.now();
    const delay = Math.max(0, nextRequestAt - now);
    nextRequestAt = Math.max(nextRequestAt, now) + REQUEST_INTERVAL_MS;
    if (delay > 0) await sleep(delay);
  }

  function cacheResponse(url, body) {
    if (responseCache.has(url)) responseCache.delete(url);
    responseCache.set(url, body);
    while (responseCache.size > MAX_CACHED_RESPONSES) responseCache.delete(responseCache.keys().next().value);
  }

  async function request(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error("The American Presidency Project requires the fetchv2 bridge.");
    if (options.cacheable !== false && responseCache.has(url)) return responseCache.get(url);
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1500 * attempt);
      try {
        await waitForRequestSlot();
        const response = await globalThis.fetchv2(
          url,
          { ...DEFAULT_HEADERS },
          "GET",
          null,
          { followRedirects: true, maxBytesHint: options.maxBytesHint || 2 * 1024 * 1024, responseClass: "html" },
        );
        const status = Number(response && response.status);
        if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
          lastError = new Error(`The American Presidency Project request failed with HTTP ${status || "error"}.`);
          if (status && !RETRYABLE_STATUS.has(status)) break;
          continue;
        }
        if (response.bodyDropped) throw new Error("The American Presidency Project response exceeded the app size limit.");
        const finalHost = String(response.finalUrl || "").match(/^https:\/\/([^/:?#]+)/i)?.[1]?.toLowerCase();
        if (finalHost && !HOSTS.has(finalHost)) throw new Error("The American Presidency Project redirected to an unexpected host.");
        const body = await responseText(response);
        if (!body) throw new Error("The American Presidency Project returned an empty response.");
        if (isChallengePage(body)) throw new Error("The American Presidency Project requires browser verification.");
        if (options.cacheable !== false) cacheResponse(url, body);
        return body;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (/size limit|unexpected host|browser verification/.test(lastError.message)) break;
      }
    }
    throw lastError || new Error("The American Presidency Project request failed.");
  }

  // ---- listings ------------------------------------------------------------

  function searchURL(keywords, category, pageIndex, perPage) {
    const params = [
      ["field-keywords", keywords],
      ["field-keywords2", ""],
      ["field-keywords3", ""],
      ["from[date]", ""],
      ["to[date]", ""],
      ["person2", ""],
    ];
    if (category) params.push(["category2[]", category]);
    params.push(["items_per_page", String(perPage)]);
    // Feeds list newest first; keyword searches keep the site's own order (oldest first), which puts
    // the historical documents that match on the first page.
    if (!keywords) params.push(["order", "field_docs_start_date_time_value"], ["sort", "desc"]);
    if (pageIndex > 0) params.push(["page", String(pageIndex)]);
    return `${SITE}/advanced-search?${params.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join("&")}`;
  }

  function parseListing(html, perPage, pageIndex) {
    const body = String(html || "");
    if (!/view-prez-documents-archive-search2|views-table|records found/i.test(body)) throw new Error("The American Presidency Project listing was unavailable.");
    const total = Number((body.match(/of\s+([\d,]+)\s+records found/i) || [])[1]?.replace(/,/g, ""));
    const items = [];
    const seen = new Set();
    let rows = 0;
    for (const row of body.matchAll(/<tr\b[^>]*class="[^"]*\b(?:odd|even)\b[^"]*"[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((cell) => cell[1]);
      if (cells.length < 3) continue;
      const link = cells[2].match(/<a\b[^>]*href="(?:https:\/\/www\.presidency\.ucsb\.edu)?\/documents\/([a-z0-9][a-z0-9-]*)"[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      rows += 1;
      const slug = link[1].toLowerCase();
      const baseTitle = cleanLine(link[2]);
      if (!baseTitle || seen.has(slug) || titleBlocked(baseTitle)) continue;
      const date = cleanLine(cells[0]);
      const year = (date.match(/\b(1[5-9]\d\d|20\d\d)\b/) || [])[1] || "";
      const person = cleanLine(cells[1]);
      const detail = [person, year].filter(Boolean).join(", ");
      seen.add(slug);
      items.push({ id: slug, href: documentURL(slug), title: detail ? `${baseTitle} | ${detail}` : baseTitle, image: "" });
    }
    if (!rows && Number.isFinite(total) && total > pageIndex * perPage) throw new Error("The American Presidency Project listing could not be read.");
    const shown = (pageIndex + 1) * perPage;
    const hasMore = Number.isFinite(total) ? shown < total : items.length >= perPage;
    return { items, hasMore, total: Number.isFinite(total) ? total : null };
  }

  async function listing(keywords, category, page, perPage) {
    const pageIndex = Math.max(0, (Math.floor(Number(page)) || 1) - 1);
    const html = await request(searchURL(keywords, category, pageIndex, perPage), { maxBytesHint: 1024 * 1024 });
    const result = parseListing(html, perPage, pageIndex);
    return { items: result.items, hasMore: result.hasMore };
  }

  async function searchResults(query, page = 1) {
    const text = String(query || "").trim();
    if (!text || text.startsWith("__feed:")) {
      const id = text.replace("__feed:", "").toLowerCase();
      const feed = FEEDS[id] || FEEDS.recent;
      return listing("", feed.category, page, PAGE_SIZE);
    }
    const term = text.replace(/[\u0000-\u001f]+/g, " ").slice(0, 120).trim();
    if (!term || BLOCKED_QUERY.test(term)) return { items: [], hasMore: false };
    return listing(term, "", page, PAGE_SIZE);
  }

  async function discoveryHome() {
    const sections = [];
    for (const id of HOME_FEEDS) {
      const feed = FEEDS[id];
      const result = await listing("", feed.category, 1, HOME_SIZE);
      sections.push({ id, title: feed.title, items: result.items });
    }
    return { sections };
  }

  async function discoveryFeed(feedID, page = 1) {
    const id = String(feedID || "").toLowerCase();
    const feed = FEEDS[id] || FEEDS.recent;
    return listing("", feed.category, page, PAGE_SIZE);
  }

  // ---- document pages ------------------------------------------------------

  function blockToText(html) {
    let out = String(html || "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<(script|style|noscript|iframe|svg|form|button|select|textarea|object|video|audio|canvas|template)\b[\s\S]*?<\/\1>/gi, "")
      .replace(/<br\b[^>]*>/gi, "\n")
      .replace(/<hr\b[^>]*>/gi, "\n\n")
      .replace(/<li\b[^>]*>/gi, "\n\u2022 ")
      .replace(/<\/tr>/gi, "\n")
      .replace(/<\/(?:td|th)>/gi, " | ")
      .replace(/<\/(?:p|div|h[1-6]|blockquote|ul|ol|table|pre|center|section|article|dl|dd|dt|caption|figure|figcaption)>/gi, "\n\n")
      .replace(/<(?:p|div|h[1-6]|blockquote|ul|ol|table|pre|center|section|article|dl|dd|dt|caption)\b[^>]*>/gi, "\n\n")
      .replace(/<[^>]+>/g, "");
    out = decodeEntities(out)
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]*\|[ \t]*(?=\n)/g, "")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n[ \t]+/g, "\n")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    return out;
  }

  function contentRegion(body) {
    const start = body.search(/<div\b[^>]*class="[^"]*\bfield-docs-content\b[^"]*"[^>]*>/i);
    if (start < 0) return null;
    const open = body.slice(start).match(/^<div\b[^>]*>/i)[0];
    const rest = body.slice(start + open.length);
    const ends = [
      /<div\b[^>]*class="[^"]*\bfield-node-attached-pdfs\b/i,
      /<div\b[^>]*class="[^"]*\bfield-prez-document-citation\b/i,
      /<div\b[^>]*class="[^"]*\bcol-sm-4\b/i,
    ].map((pattern) => rest.search(pattern)).filter((index) => index >= 0);
    if (!ends.length) return null;
    return rest.slice(0, Math.min(...ends));
  }

  function strictImage(value) {
    const input = String(value || "").trim().replace(/&amp;/g, "&");
    return /^https:\/\/www\.presidency\.ucsb\.edu\/sites\/default\/files\/[A-Za-z0-9._~%!$&'()*+,;=:@\/?-]+$/.test(input) ? input : "";
  }

  function parseDocument(html, slug) {
    const body = String(html || "");
    if (!/class="[^"]*\bnode-documents\b/i.test(body)) throw new Error("The American Presidency Project document was unavailable.");
    const region = contentRegion(body);
    if (region === null) throw new Error("The American Presidency Project document text was unavailable.");
    const heading = body.match(/<div\b[^>]*class="[^"]*\bfield-ds-doc-title\b[^"]*"[^>]*>\s*<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]
      || body.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
    const title = cleanLine(heading) || cleanLine(body.match(/<title>([^<]+)<\/title>/i)?.[1]).replace(/\s*\|\s*The American Presidency Project\s*$/i, "");
    if (!title) throw new Error("The American Presidency Project document has no title.");
    const person = cleanLine(body.match(/<h3\b[^>]*class="[^"]*\bdiet-title\b[^"]*"[^>]*>([\s\S]*?)<\/h3>/i)?.[1]);
    const rawDate = body.match(/<div\b[^>]*class="[^"]*\bfield-docs-start-date-time\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1] || "";
    const date = cleanLine(rawDate);
    // only the document's own "Filed Under" block, not the site-wide category filter in the sidebar
    const meta = body.indexOf("group-meta");
    const metaHTML = meta >= 0 ? body.slice(meta, meta + 6000) : "";
    const categories = [...metaHTML.matchAll(/<a\b[^>]*href="\/documents\/app-categories\/[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)]
      .map((match) => cleanLine(match[1]))
      .filter(Boolean)
      .filter((name, index, list) => list.indexOf(name) === index);
    if (titleBlocked(title) || categories.some(titleBlocked)) throw new Error("The American Presidency Project document is unavailable under the module safety filter.");
    const text = blockToText(region);
    const hits = text.match(BLOCKED_BODY);
    if (hits && hits.length >= 2) throw new Error("The American Presidency Project document is unavailable under the module safety filter.");
    const citation = cleanLine(body.match(/<p\b[^>]*class="[^"]*\bucsbapp_citation\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i)?.[1]);
    const image = strictImage(body.match(/<div\b[^>]*class="[^"]*\bfield-diet-pictures\b[^"]*"[^>]*>\s*<img\b[^>]*\bsrc="([^"]+)"/i)?.[1]);
    return { slug, title, person, date, categories, text, citation, image };
  }

  async function fetchDocument(reference, options = {}) {
    const slug = normalizeSlug(reference);
    const html = await request(documentURL(slug), { maxBytesHint: 4 * 1024 * 1024, ...options });
    const doc = parseDocument(html, slug);
    return doc;
  }

  function descriptionFrom(doc) {
    const paragraphs = doc.text.split(/\n{2,}/).map((part) => part.trim()).filter((part) => part.length > 60);
    const first = (paragraphs[0] || doc.text.slice(0, 400)).replace(/\s+/g, " ");
    const clipped = first.length > 500 ? `${first.slice(0, 497).trimEnd()}...` : first;
    const who = [doc.person, doc.date].filter(Boolean).join(", ");
    return `${who ? `${who}. ` : ""}${clipped}`.trim();
  }

  async function extractDetails(id) {
    const doc = await fetchDocument(id);
    return {
      id: doc.slug,
      href: documentURL(doc.slug),
      title: doc.title,
      author: doc.person || "The American Presidency Project",
      status: "Completed",
      image: doc.image,
      description: descriptionFrom(doc),
      genres: doc.categories.slice(0, 8),
    };
  }

  async function extractChapters(id) {
    const doc = await fetchDocument(id);
    if (doc.text.length < 20) throw new Error("The American Presidency Project document text was empty.");
    return [{ id: doc.slug, href: documentURL(doc.slug), number: 1, title: doc.title, language: "en" }];
  }

  async function extractText(reference) {
    // The chapter reference is the document identifier itself: the page is re-fetched and passes the same
    // safety checks as the title, so a crafted reference cannot reach anything else.
    const doc = await fetchDocument(reference, { cacheable: false });
    if (doc.text.length < 20) throw new Error("The American Presidency Project document text was empty.");
    const byline = [doc.person, doc.date].filter(Boolean).join(" - ");
    const footer = `---\n"${doc.title}"${byline ? `, ${byline}` : ""}. Source: ${documentURL(doc.slug)}\n${doc.citation || CITATION_LINE}`;
    const content = `${doc.text}\n\n${footer}`;
    if (new TextEncoder().encode(content).byteLength > MAX_TEXT_BYTES) throw new Error("The American Presidency Project document exceeds the app size limit.");
    return { title: doc.title, content };
  }

  globalThis.SynthetiqModule = { searchResults, extractDetails, extractChapters, extractText, discoveryHome, discoveryFeed };
  globalThis.searchResults = searchResults;
  globalThis.extractDetails = extractDetails;
  globalThis.extractChapters = extractChapters;
  globalThis.extractText = extractText;
  globalThis.discoveryHome = discoveryHome;
  globalThis.discoveryFeed = discoveryFeed;
})();
