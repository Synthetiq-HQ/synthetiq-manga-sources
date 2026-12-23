"use strict";

(() => {
  const SITE = "https://scp-wiki.wikidot.com";
  const CROM_ENDPOINT = "https://api.crom.avn.sh/graphql";
  const CROM_SITE = "http://scp-wiki.wikidot.com";
  const NAME = "SCP Foundation";
  const LICENSE_LINE = "SCP Foundation wiki (scp-wiki.wikidot.com). Content is available under the Creative Commons Attribution-ShareAlike 3.0 license (CC BY-SA 3.0); authors are credited on each page.";
  const MAX_TEXT_BYTES = 2 * 1024 * 1024;
  const PAGE_SIZE = 30;
  const CHAPTER_BATCH = 200;
  const MAX_CHAPTER_REQUESTS = 12;
  const MAX_CACHED_RESPONSES = 24;
  const REQUEST_INTERVAL_MS = 1100;
  const MAX_ATTEMPTS = 3;
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const SERIES_COUNT = 10;
  const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
  const READABLE_TAGS = new Set(["scp", "tale", "goi-format"]);
  // Fail closed: any page carrying one of these tags is never listed, described or read.
  const BLOCKED_TAGS = new Set([
    "_adult", "adult", "sexual", "sex", "nsfw", "explicit", "erotic", "erotica", "porn", "pornographic",
    "mature", "r-18", "r18", "18+", "rape", "sexual-content", "hentai", "smut", "lewd",
  ]);
  const DEFAULT_HEADERS = { Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8", "Accept-Language": "en-US,en;q=0.9" };
  const FEEDS = {
    popular: { title: "Top-rated SCPs", tag: "scp", sort: "RATING" },
    tales: { title: "Top-rated Tales", tag: "tale", sort: "RATING" },
    latest: { title: "Newest Articles", tag: null, sort: "CREATED_AT" },
  };
  const responseCache = new Map();
  const chapterCache = new Map();
  const chapterLoads = new Map();
  const cursorCache = new Map();
  let nextRequestAt = 0;

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', laquo: "\u00ab", raquo: "\u00bb", hellip: "\u2026", mdash: "\u2014", ndash: "\u2013", lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d" };
    const safeCodePoint = (code) => (Number.isInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "");
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeCodePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_, decimal) => safeCodePoint(parseInt(decimal, 10)))
      .replace(/&([a-z]+);/gi, (match, name) => named[name.toLowerCase()] || match);
  }

  function cleanLine(value) {
    return decodeEntities(String(value || "")).replace(/[\s\u00a0]+/g, " ").trim();
  }

  // ---- identifiers -------------------------------------------------------

  function normalizeSlug(value) {
    let input = String(value || "").trim();
    const url = input.match(/^https?:\/\/(?:scp-wiki\.wikidot\.com|scpwiki\.com)\/([^?#]+)/i);
    if (url) input = url[1];
    input = input.replace(/^\/+|\/+$/g, "").toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,120}$/.test(input) || input.startsWith("crom-series-")) throw new Error("Invalid SCP Foundation page identifier.");
    return input;
  }

  function seriesNumber(id) {
    const match = String(id || "").trim().match(/^crom-series-([0-9]{1,2})$/i);
    if (!match) return 0;
    const number = Number(match[1]);
    return number >= 1 && number <= SERIES_COUNT ? number : 0;
  }

  function pageURL(slug) {
    return `${SITE}/${slug}`;
  }

  function slugFromURL(url) {
    const match = String(url || "").match(/^https?:\/\/scp-wiki\.wikidot\.com\/([a-z0-9][a-z0-9_-]{0,120})$/i);
    return match ? match[1].toLowerCase() : "";
  }

  function isChallengePage(body) {
    const head = String(body || "").slice(0, 16 * 1024).toLowerCase();
    return /<title\b[^>]*>[\s\S]*?(?:just a moment|attention required|checking your browser|access denied)/i.test(head)
      || /cf-chl-|cf-turnstile|challenge-platform|verify you are human/i.test(head);
  }

  // ---- safety ------------------------------------------------------------

  function cleanTags(tags) {
    return (Array.isArray(tags) ? tags : []).map((tag) => String(tag || "").trim().toLowerCase()).filter(Boolean);
  }

  function isReadable(tags) {
    const list = cleanTags(tags);
    if (!list.length) return false; // unknown tags: hide
    if (list.some((tag) => BLOCKED_TAGS.has(tag))) return false;
    return list.some((tag) => READABLE_TAGS.has(tag));
  }

  function publicTags(tags) {
    return cleanTags(tags).filter((tag) => !tag.startsWith("_") && !tag.startsWith("crom:"));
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
    if (typeof globalThis.fetchv2 !== "function") throw new Error("SCP Foundation requires the fetchv2 bridge.");
    const cacheKey = options.method ? "" : url;
    if (options.cacheable !== false && cacheKey && responseCache.has(cacheKey)) return responseCache.get(cacheKey);
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1500 * attempt);
      try {
        await waitForRequestSlot();
        const response = await globalThis.fetchv2(
          url,
          { ...DEFAULT_HEADERS, ...(options.headers || {}) },
          options.method || "GET",
          options.body || null,
          { followRedirects: true, maxBytesHint: options.maxBytesHint || 2 * 1024 * 1024, responseClass: options.responseClass || "html" },
        );
        const status = Number(response && response.status);
        if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
          lastError = new Error(`SCP Foundation request failed with HTTP ${status || "error"}.`);
          if (status && !RETRYABLE_STATUS.has(status)) break;
          continue;
        }
        if (response.bodyDropped) throw new Error("SCP Foundation response exceeded the app size limit.");
        const finalHost = String(response.finalUrl || "").match(/^https:\/\/([^/]+)/i)?.[1]?.toLowerCase();
        if (finalHost && finalHost !== "scp-wiki.wikidot.com" && finalHost !== "api.crom.avn.sh") throw new Error("SCP Foundation redirected to an unexpected host.");
        const body = await responseText(response);
        if (!body) throw new Error("SCP Foundation returned an empty response.");
        if (isChallengePage(body)) throw new Error("SCP Foundation requires browser verification.");
        if (options.cacheable !== false && cacheKey) cacheResponse(cacheKey, body);
        return body;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (/size limit|unexpected host|browser verification/.test(lastError.message)) break;
      }
    }
    throw lastError || new Error("SCP Foundation request failed.");
  }

  async function crom(query, variables) {
    const body = JSON.stringify({ query, variables: variables || {} });
    const text = await request(CROM_ENDPOINT, {
      method: "POST",
      body,
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      cacheable: false,
      responseClass: "json",
    });
    let data;
    try {
      data = JSON.parse(text);
    } catch (_) {
      throw new Error("SCP Foundation index returned malformed JSON.");
    }
    if (!data || data.errors || !data.data) throw new Error("SCP Foundation index returned an error.");
    return data.data;
  }

  // ---- listings (Crom, the community index of the wiki) -------------------

  const NODE_FIELDS = "url wikidotInfo { title tags rating thumbnailUrl } alternateTitles { title }";

  function thumbnail(value) {
    const input = String(value || "").trim();
    return /^https:\/\/scp-wiki\.wdfiles\.com\/[A-Za-z0-9._~%!$&'()*+,;=:@\/-]+$/.test(input) ? input : "";
  }

  function itemFromNode(node) {
    if (!node || !node.wikidotInfo) return null;
    const slug = slugFromURL(node.url);
    if (!slug) return null;
    const info = node.wikidotInfo;
    if (!isReadable(info.tags)) return null;
    const baseTitle = cleanLine(info.title);
    const alt = cleanLine(node.alternateTitles && node.alternateTitles[0] && node.alternateTitles[0].title);
    const isSCP = cleanTags(info.tags).includes("scp");
    const title = isSCP && alt && alt.toLowerCase() !== baseTitle.toLowerCase() ? `${baseTitle} - ${alt}` : baseTitle;
    if (!title) return null;
    return { id: slug, href: pageURL(slug), title, image: thumbnail(info.thumbnailUrl) };
  }

  function itemsFromEdges(edges) {
    const seen = new Set();
    const items = [];
    for (const edge of Array.isArray(edges) ? edges : []) {
      const item = itemFromNode(edge && edge.node ? edge.node : edge);
      if (item && !seen.has(item.id)) {
        seen.add(item.id);
        items.push(item);
      }
    }
    return items;
  }

  function seriesHref(number) {
    return number === 1 ? `${SITE}/scp-series` : `${SITE}/scp-series-${number}`;
  }

  function seriesItems() {
    const items = [];
    for (let number = 1; number <= SERIES_COUNT; number += 1) {
      items.push({ id: `crom-series-${number}`, href: seriesHref(number), title: `SCP Series ${ROMAN[number]}`, image: "" });
    }
    return items;
  }

  function feedFilter(feed) {
    const notTag = (tag) => ({ wikidotInfo: { _not: { tags: { eq: tag } } } });
    const kind = feed.tag
      ? { wikidotInfo: { tags: { eq: feed.tag } } }
      : { _or: [{ wikidotInfo: { tags: { eq: "scp" } } }, { wikidotInfo: { tags: { eq: "tale" } } }] };
    return { anyBaseUrl: [CROM_SITE], _and: [kind, notTag("_adult"), notTag("sexual")] };
  }

  async function feedPage(feedID, page) {
    const feed = FEEDS[feedID];
    if (!feed) throw new Error("Unknown SCP Foundation feed.");
    const requested = Math.max(1, Number(page) || 1);
    // Crom paginates by opaque cursor: walk forward from the nearest known cursor.
    let current = 1;
    let after = null;
    for (let known = requested; known > 1; known -= 1) {
      const cursor = cursorCache.get(`${feedID}:${known}`);
      if (cursor) {
        current = known;
        after = cursor;
        break;
      }
    }
    const query = `query($first:Int!,$after:ID,$filter:QueryPagesFilter,$sort:QueryPagesSort){ pages(first:$first, after:$after, sort:$sort, filter:$filter){ edges{ node{ ${NODE_FIELDS} } } pageInfo{ hasNextPage endCursor } } }`;
    for (;;) {
      const data = await crom(query, { first: PAGE_SIZE, after, sort: { key: feed.sort, order: "DESC" }, filter: feedFilter(feed) });
      const pages = data.pages || {};
      const info = pages.pageInfo || {};
      if (info.hasNextPage && info.endCursor) cursorCache.set(`${feedID}:${current + 1}`, info.endCursor);
      if (current >= requested) return { items: itemsFromEdges(pages.edges), hasMore: Boolean(info.hasNextPage) };
      if (!info.hasNextPage || !info.endCursor) return { items: [], hasMore: false };
      after = info.endCursor;
      current += 1;
    }
  }

  async function searchResults(query, page = 1) {
    const text = String(query || "").trim();
    const requestedPage = Math.max(1, Number(page) || 1);
    if (!text || text.startsWith("__feed:")) {
      const id = text.replace("__feed:", "").toLowerCase();
      if (id === "series") return { items: requestedPage === 1 ? seriesItems() : [], hasMore: false };
      return feedPage(FEEDS[id] ? id : "popular", requestedPage);
    }
    if (requestedPage > 1) return { items: [], hasMore: false };
    const term = text.slice(0, 120);
    const data = await crom(
      `query($q:String!){ searchPages(query:$q, filter:{anyBaseUrl:["${CROM_SITE}"]}){ ${NODE_FIELDS} } }`,
      { q: term },
    );
    const found = itemsFromEdges(data.searchPages);
    const lowered = term.toLowerCase();
    const series = seriesItems().filter((item) => item.title.toLowerCase().includes(lowered));
    return { items: [...series, ...found], hasMore: false };
  }

  // ---- HTML parsing ------------------------------------------------------

  const VOID_TAGS = new Set(["br", "hr", "img", "input", "meta", "link", "area", "base", "col", "embed", "source", "track", "wbr"]);
  const SKIP_TAGS = new Set(["script", "style", "noscript", "iframe", "svg", "form", "button", "select", "textarea", "head", "template", "object", "video", "audio", "canvas"]);
  const SKIP_CLASSES = new Set([
    "licensebox", "page-rate-widget-box", "footer-wikiwalk-nav", "page-tags", "html-block-iframe", "creditrate",
    "scpnet-interwiki-wrapper", "page-options-bottom", "footnote-tooltip", "hovertip", "rate-module-button",
  ]);
  const BLOCK_TAGS = new Set(["p", "div", "section", "article", "ul", "ol", "li", "table", "tr", "blockquote", "pre", "h1", "h2", "h3", "h4", "h5", "h6", "dl", "dt", "dd", "center", "figure", "figcaption", "header", "footer", "details", "summary", "caption"]);
  const SPACED_BLOCKS = new Set(["p", "blockquote", "table", "pre", "h1", "h2", "h3", "h4", "h5", "h6"]);

  function parseAttributes(source) {
    const attributes = {};
    for (const match of String(source || "").matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
      attributes[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
    }
    return attributes;
  }

  function buildTree(html) {
    const root = { tag: "#root", attrs: {}, classes: [], children: [] };
    const stack = [root];
    const pattern = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+|<)/g;
    for (const match of String(html || "").matchAll(pattern)) {
      if (match[4] !== undefined) {
        stack[stack.length - 1].children.push({ text: match[4] });
        continue;
      }
      if (!match[2]) continue; // comment
      const tag = match[2].toLowerCase();
      if (match[1]) {
        for (let index = stack.length - 1; index > 0; index -= 1) {
          if (stack[index].tag === tag) {
            stack.length = index;
            break;
          }
        }
        continue;
      }
      const attrs = parseAttributes(match[3]);
      const node = { tag, attrs, classes: String(attrs.class || "").toLowerCase().split(/\s+/).filter(Boolean), children: [] };
      stack[stack.length - 1].children.push(node);
      if (!VOID_TAGS.has(tag) && !/\/\s*$/.test(match[3])) stack.push(node);
    }
    return root;
  }

  function findNode(node, predicate) {
    if (!node || node.text !== undefined) return null;
    if (predicate(node)) return node;
    for (const child of node.children) {
      const found = findNode(child, predicate);
      if (found) return found;
    }
    return null;
  }

  function plainText(node) {
    if (!node) return "";
    if (node.text !== undefined) return node.text;
    if (SKIP_TAGS.has(node.tag)) return "";
    return node.children.map(plainText).join("");
  }

  function hasClass(node, name) {
    return node.classes.includes(name);
  }

  function isHidden(node) {
    const style = String(node.attrs.style || "").replace(/\s+/g, "").toLowerCase();
    return /display:none|visibility:hidden/.test(style) || node.attrs.hidden !== undefined;
  }

  class Writer {
    constructor() {
      this.out = "";
      this.pre = 0;
    }

    newlines(count) {
      if (!this.out) return;
      const trailing = this.out.match(/\n*$/)[0].length;
      if (trailing < count) this.out += "\n".repeat(count - trailing);
    }

    write(value) {
      let text = decodeEntities(String(value || ""));
      if (!this.pre) {
        text = text.replace(/[\s\u00a0]+/g, " ");
        if (!text) return;
        if (text.startsWith(" ") && (!this.out || /\s$/.test(this.out))) text = text.slice(1);
      }
      this.out += text;
    }
  }

  function renderChildren(node, writer) {
    for (const child of node.children) render(child, writer);
  }

  function render(node, writer) {
    if (node.text !== undefined) {
      writer.write(node.text);
      return;
    }
    const tag = node.tag;
    if (SKIP_TAGS.has(tag)) return;
    if (node.classes.some((name) => SKIP_CLASSES.has(name))) return;
    if (tag === "br") {
      writer.out += "\n";
      return;
    }
    if (tag === "hr") {
      writer.newlines(2);
      writer.out += "* * *";
      writer.newlines(2);
      return;
    }
    if (tag === "img") return;
    if (tag === "sup" && hasClass(node, "footnoteref")) {
      const number = cleanLine(plainText(node));
      if (number) writer.out += `[${number}]`;
      return;
    }
    if (hasClass(node, "collapsible-block")) {
      const content = findNode(node, (inner) => hasClass(inner, "collapsible-block-content"));
      const label = findNode(node, (inner) => hasClass(inner, "collapsible-block-link"));
      const title = cleanLine(plainText(label)).replace(/^[\u2021+\-\s]+/, "");
      writer.newlines(2);
      if (title) {
        writer.out += `[${title}]`;
        writer.newlines(2);
      }
      if (content) renderChildren(content, writer);
      writer.newlines(2);
      return;
    }
    if (hasClass(node, "yui-navset")) {
      const nav = findNode(node, (inner) => inner.tag === "ul" && hasClass(inner, "yui-nav"));
      const titles = nav ? nav.children.filter((child) => child.tag === "li").map((child) => cleanLine(plainText(child))) : [];
      const contentBox = findNode(node, (inner) => hasClass(inner, "yui-content"));
      const panels = contentBox ? contentBox.children.filter((child) => child.text === undefined) : [];
      panels.forEach((panel, index) => {
        writer.newlines(2);
        if (titles[index]) {
          writer.out += `[${titles[index]}]`;
          writer.newlines(2);
        }
        renderChildren(panel, writer);
        writer.newlines(2);
      });
      return;
    }
    if (isHidden(node)) return;
    if (tag === "ul" || tag === "ol") {
      let index = 0;
      writer.newlines(2);
      for (const child of node.children) {
        if (child.tag !== "li") {
          render(child, writer);
          continue;
        }
        index += 1;
        writer.newlines(1);
        writer.out += tag === "ol" ? `${index}. ` : "\u2022 ";
        renderChildren(child, writer);
        writer.newlines(1);
      }
      writer.newlines(2);
      return;
    }
    if (tag === "td" || tag === "th") {
      renderChildren(node, writer);
      writer.out = writer.out.replace(/\s+$/, "") + " | ";
      return;
    }
    if (tag === "tr") {
      writer.newlines(1);
      renderChildren(node, writer);
      writer.out = writer.out.replace(/ \| $/, "");
      writer.newlines(1);
      return;
    }
    const gap = SPACED_BLOCKS.has(tag) ? 2 : 1;
    const block = BLOCK_TAGS.has(tag);
    if (tag === "pre") writer.pre += 1;
    if (block) writer.newlines(gap);
    renderChildren(node, writer);
    if (block) writer.newlines(gap);
    if (tag === "pre") writer.pre -= 1;
  }

  function tidy(value) {
    return String(value || "")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n[ \t]+/g, "\n")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function pageTagsFromHTML(html) {
    const region = String(html || "").match(/<div\b[^>]*class=(["'])[^"']*\bpage-tags\b[^"']*\1[^>]*>([\s\S]*?)<\/div>/i)?.[2];
    if (region === undefined) return [];
    return [...region.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)]
      .map((match) => decodeEntities(match[1].replace(/<[^>]+>/g, "")).trim().toLowerCase())
      .filter(Boolean);
  }

  function parsePage(html, slug) {
    const body = String(html || "");
    if (!/id=(["'])page-content\1/i.test(body)) throw new Error("SCP Foundation page content was unavailable.");
    if (/This page doesn't exist yet|class=(["'])[^"']*\bpage-does-not-exist\b/i.test(body)) throw new Error("SCP Foundation page does not exist.");
    const tags = pageTagsFromHTML(body);
    if (!isReadable(tags)) throw new Error("SCP Foundation page is unavailable under the module safety filter.");
    const tree = buildTree(body);
    const content = findNode(tree, (node) => node.attrs.id === "page-content");
    if (!content) throw new Error("SCP Foundation page content was unavailable.");
    const titleNode = findNode(tree, (node) => node.attrs.id === "page-title");
    let title = cleanLine(plainText(titleNode));
    if (!title) title = cleanLine(body.match(/<title>([^<]+)<\/title>/i)?.[1]).replace(/\s*-\s*SCP Foundation\s*$/i, "");
    if (!title) title = slug.toUpperCase();
    const writer = new Writer();
    renderChildren(content, writer);
    const text = tidy(writer.out);
    const blockquote = body.match(/<div\b[^>]*class=(["'])[^"']*\blicensebox\b[\s\S]*?<blockquote>([\s\S]*?)<\/blockquote>/i)?.[2];
    const credit = blockquote ? cleanLine(blockquote.replace(/<[^>]+>/g, " ")) : "";
    const hasImages = Boolean(findNode(content, (node) => node.tag === "img"));
    return { title, text, tags, credit, hasImages };
  }

  function creditAuthor(page) {
    return cleanLine(String(page.credit || "").match(/\bby\s+(.+?),\s+from the\b/i)?.[1]);
  }

  function attributionLine(page, slug) {
    const author = creditAuthor(page);
    return `"${page.title}"${author ? ` by ${author}` : ""}. Source: ${pageURL(slug)}. ${LICENSE_LINE}`.replace(/\s+/g, " ").trim();
  }

  // ---- details / chapters / text ------------------------------------------

  async function fetchPage(slug, options = {}) {
    const html = await request(pageURL(slug), { maxBytesHint: MAX_TEXT_BYTES, ...options });
    return parsePage(html, slug);
  }

  function descriptionFrom(text) {
    const paragraphs = String(text || "").split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
    const labelled = paragraphs.find((part) => /^Description:/i.test(part));
    const choice = labelled || paragraphs.find((part) => part.length > 80 && !/^(?:Item #|Object Class|Special Containment)/i.test(part)) || paragraphs[0] || "";
    const cleaned = choice.replace(/^Description:\s*/i, "").replace(/\s+/g, " ");
    return cleaned.length > 600 ? `${cleaned.slice(0, 597).trimEnd()}...` : cleaned;
  }

  function seriesDescription(number) {
    const start = number === 1 ? "001" : String((number - 1) * 1000);
    const end = number === 1 ? "999" : String(number * 1000 - 1);
    return `Every public SCP article in Series ${ROMAN[number]} (SCP-${start} to SCP-${end}) of the SCP Foundation wiki, one entry per chapter. Source: ${LICENSE_LINE}`;
  }

  async function extractDetails(id) {
    const number = seriesNumber(id);
    if (number) {
      return {
        id: `crom-series-${number}`,
        href: seriesHref(number),
        title: `SCP Series ${ROMAN[number]}`,
        author: "SCP Foundation wiki authors",
        status: "Ongoing",
        image: "",
        description: seriesDescription(number),
        genres: ["SCP Foundation", "Collaborative fiction", "Horror", "Science fiction"],
      };
    }
    const slug = normalizeSlug(id);
    const page = await fetchPage(slug);
    let alternate = "";
    let thumbnailURL = "";
    let author = "";
    try {
      const data = await crom(
        "query($url:URL!){ page(url:$url){ wikidotInfo{ thumbnailUrl createdBy{ name } } alternateTitles{ title } } }",
        { url: `${CROM_SITE}/${slug}` },
      );
      alternate = cleanLine(data.page && data.page.alternateTitles && data.page.alternateTitles[0] && data.page.alternateTitles[0].title);
      thumbnailURL = thumbnail(data.page && data.page.wikidotInfo && data.page.wikidotInfo.thumbnailUrl);
      author = cleanLine(data.page && data.page.wikidotInfo && data.page.wikidotInfo.createdBy && data.page.wikidotInfo.createdBy.name);
    } catch (_) {
      // The page itself is authoritative; the index only adds an alternate title and thumbnail.
    }
    const creditName = creditAuthor(page) || author || "SCP Foundation wiki authors";
    const isSCP = page.tags.includes("scp");
    const title = isSCP && alternate && alternate.toLowerCase() !== page.title.toLowerCase() ? `${page.title} - ${alternate}` : page.title;
    const description = descriptionFrom(page.text);
    return {
      id: slug,
      href: pageURL(slug),
      title,
      author: creditName,
      status: "Completed",
      image: thumbnailURL,
      description: `${description ? `${description}\n\n` : ""}${NAME} wiki, CC BY-SA 3.0, by ${creditName}.`,
      genres: publicTags(page.tags).slice(0, 12),
    };
  }

  function chapterNumber(slug) {
    const match = slug.match(/(\d+)/);
    return match ? Number(match[1]) : 0;
  }

  async function loadSeriesChapters(number) {
    const query = `query($first:Int!,$after:ID,$tag:String!){ pages(first:$first, after:$after, sort:{key:WIKIDOT_FULLNAME, order:ASC}, filter:{anyBaseUrl:["${CROM_SITE}"], wikidotInfo:{tags:{eq:$tag}}}){ edges{ node{ ${NODE_FIELDS} } } pageInfo{ hasNextPage endCursor } } }`;
    const chapters = [];
    const seen = new Set();
    let after = null;
    for (let count = 0; count < MAX_CHAPTER_REQUESTS; count += 1) {
      const data = await crom(query, { first: CHAPTER_BATCH, after, tag: `crom:series-${number}` });
      const pages = data.pages || {};
      for (const item of itemsFromEdges(pages.edges)) {
        if (seen.has(item.id) || !/^scp-/.test(item.id)) continue;
        seen.add(item.id);
        chapters.push({ id: item.id, href: item.href, number: chapterNumber(item.id), title: item.title, language: "en" });
      }
      const info = pages.pageInfo || {};
      if (!info.hasNextPage) {
        if (!chapters.length) throw new Error("SCP Foundation series list was empty.");
        return chapters.sort((left, right) => left.number - right.number || left.id.localeCompare(right.id));
      }
      if (!info.endCursor) break;
      after = info.endCursor;
    }
    throw new Error("SCP Foundation series list was incomplete.");
  }

  async function extractChapters(id) {
    const number = seriesNumber(id);
    if (number) {
      const key = `crom-series-${number}`;
      if (chapterCache.has(key)) return chapterCache.get(key);
      if (chapterLoads.has(key)) return chapterLoads.get(key);
      const load = loadSeriesChapters(number);
      chapterLoads.set(key, load);
      try {
        const chapters = await load;
        chapterCache.set(key, chapters);
        return chapters;
      } finally {
        chapterLoads.delete(key);
      }
    }
    const slug = normalizeSlug(id);
    const page = await fetchPage(slug);
    return [{ id: slug, href: pageURL(slug), number: 1, title: page.title, language: "en" }];
  }

  async function extractText(reference) {
    const slug = normalizeSlug(reference);
    const page = await fetchPage(slug, { cacheable: false });
    let text = page.text;
    if (text.length < 40) {
      // A few articles (for example SCP-2521) are told entirely in pictures.
      if (!page.hasImages) throw new Error("SCP Foundation page text was empty.");
      text = `This article is told in pictures and has no readable text. View it on the wiki: ${pageURL(slug)}`;
    }
    const content = `${text}\n\n---\n${attributionLine(page, slug)}`;
    if (new TextEncoder().encode(content).byteLength > MAX_TEXT_BYTES) throw new Error("SCP Foundation page text exceeds the app size limit.");
    return { title: page.title, content };
  }

  async function discoveryHome() {
    const popular = await feedPage("popular", 1);
    const tales = await feedPage("tales", 1);
    const latest = await feedPage("latest", 1);
    return {
      sections: [
        { id: "series", title: "SCP Series Lists", items: seriesItems() },
        { id: "popular", title: FEEDS.popular.title, items: popular.items },
        { id: "tales", title: FEEDS.tales.title, items: tales.items },
        { id: "latest", title: FEEDS.latest.title, items: latest.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const id = String(feedID || "").toLowerCase();
    if (id === "series") return { items: Number(page) > 1 ? [] : seriesItems(), hasMore: false };
    return feedPage(FEEDS[id] ? id : "popular", page);
  }

  globalThis.SynthetiqModule = { searchResults, extractDetails, extractChapters, extractText, discoveryHome, discoveryFeed };
  globalThis.searchResults = searchResults;
  globalThis.extractDetails = extractDetails;
  globalThis.extractChapters = extractChapters;
  globalThis.extractText = extractText;
  globalThis.discoveryHome = discoveryHome;
  globalThis.discoveryFeed = discoveryFeed;
})();
