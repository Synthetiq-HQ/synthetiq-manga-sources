"use strict";

(() => {
  const BASE_URL = "https://theanarchistlibrary.org";
  const LIBRARY_PREFIX = `${BASE_URL}/library/`;
  const MIN_INTERVAL_MS = 1000;
  const MAX_ATTEMPTS = 3;
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,250}$/i;
  const PAGE_SIZE = 10;

  // Sexual / adult material is excluded everywhere (repo rule, fail-closed):
  //  1. Every search and listing asks the site itself to drop texts whose topic
  //     or title contains a blocked term (server-side `AND NOT (...)`).
  //  2. Listings drop any entry whose title/summary matches the same terms.
  //  3. Details and file URLs are only returned after the text's own JSON
  //     header (/library/<slug>/json) has been read and its title, subtitle and
  //     topics are clean. A text whose header cannot be read or parsed is refused.
  const BLOCKED_TERMS = [
    "sex", "sexual*", "porn*", "erotic*", "erotica", "bdsm", "kink*", "fetish*", "prostitut*",
    "nud*", "obscen*", "incest", "pedophil*", "paedophil*", "orgasm*", "masturbat*", "hentai",
  ];
  const BLOCKED_PATTERN = /\b(?:sex|sexual\w*|porn\w*|erotic\w*|bdsm|kink\w*|fetish\w*|prostitut\w*|nud(?:e|es|ity)|obscen\w*|incest|pedophil\w*|paedophil\w*|orgasm\w*|masturbat\w*|hentai|nsfw|xxx)\b/i;
  const EXCLUSION = `NOT (${BLOCKED_TERMS.map((term) => `topic:${term}`).concat(BLOCKED_TERMS.map((term) => `title:${term}`)).join(" OR ")})`;
  const BROWSE_QUERY = "(the OR and OR of OR a)";

  const FEEDS = [
    { id: "latest", title: "Recently added", query: BROWSE_QUERY, latest: true },
    { id: "anarchism", title: "Anarchism", query: "topic:anarchism" },
    { id: "history", title: "History", query: "topic:history" },
    { id: "philosophy", title: "Philosophy", query: "topic:philosophy" },
    { id: "economics", title: "Economics", query: "topic:economics" },
  ];
  const HOME_FEEDS = ["latest", "anarchism", "history"];

  let lastRequestAt = 0;
  const detailsCache = new Map();

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function minInterval() {
    const override = Number(globalThis.ANARCHIST_LIBRARY_MIN_INTERVAL_MS);
    return Number.isFinite(override) && override >= 0 ? override : MIN_INTERVAL_MS;
  }

  async function throttle() {
    const wait = lastRequestAt + minInterval() - Date.now();
    lastRequestAt = Date.now() + Math.max(0, wait);
    if (wait > 0) await sleep(wait);
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', rsquo: "\u2019", lsquo: "\u2018" };
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_, decimal) => String.fromCodePoint(parseInt(decimal, 10)))
      .replace(/&([a-z]+);/gi, (match, name) => (Object.prototype.hasOwnProperty.call(named, name.toLowerCase()) ? named[name.toLowerCase()] : match));
  }

  function stripHTML(value) {
    return decodeEntities(String(value || "").replace(/<br\s*\/?\s*>/gi, "\n").replace(/<[^>]+>/g, " "))
      .replace(/[ \t\r]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }

  // The site stores notes in Muse markup: [[url][label]] links and inline <br>.
  function cleanNotes(value) {
    return stripHTML(String(value || "").replace(/\[\[([^\]]*)\]\[([^\]]*)\]\]/g, "$2").replace(/\[\[([^\]]*)\]\]/g, "$1"));
  }

  async function responseText(response) {
    if (!response) return "";
    if (typeof response.text === "function") {
      const value = await response.text();
      if (typeof value === "string") return value;
    }
    return typeof response.body === "string" ? response.body : "";
  }

  async function fetchText(url, accept, maxBytesHint) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error("The Anarchist Library requires the fetchv2 bridge.");
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1500 * (attempt - 1));
      await throttle();
      let response = null;
      try {
        response = await globalThis.fetchv2(
          url,
          { Accept: accept, Referer: `${BASE_URL}/` },
          "GET",
          null,
          { followRedirects: true, maxBytesHint, responseClass: "text" },
        );
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        continue;
      }
      const status = Number(response && response.status);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        lastError = new Error(`The Anarchist Library request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) throw new Error(`The Anarchist Library response was dropped: ${response.dropReason || "size policy"}.`);
      const body = await responseText(response);
      if (!body) {
        lastError = new Error("The Anarchist Library returned an empty body.");
        continue;
      }
      return body;
    }
    throw lastError || new Error("The Anarchist Library request failed.");
  }

  function normalizeSlug(value) {
    let text = String(value || "").trim();
    if (text.startsWith(LIBRARY_PREFIX)) text = text.slice(LIBRARY_PREFIX.length);
    text = text.replace(/[?#].*$/, "").replace(/\/json$/i, "").replace(/\.(?:epub|pdf|html|muse|txt|tex|zip|a4\.pdf|lt\.pdf)$/i, "").replace(/\/+$/, "");
    if (!SLUG_PATTERN.test(text)) throw new Error("Invalid Anarchist Library text identifier.");
    return text;
  }

  function slugFromURL(url) {
    const text = String(url || "");
    if (!text.startsWith(LIBRARY_PREFIX)) return "";
    const slug = text.slice(LIBRARY_PREFIX.length).replace(/[?#].*$/, "");
    return SLUG_PATTERN.test(slug) ? slug : "";
  }

  function pageURL(slug) {
    return `${LIBRARY_PREFIX}${encodeURIComponent(slug)}`;
  }

  function sanitizeQuery(text) {
    // Parentheses, quotes and colons are removed so a user query can never close
    // the grouping that keeps the exclusion clause attached.
    return String(text || "").replace(/[()"':\\]/g, " ").replace(/\s+/g, " ").trim();
  }

  function composeQuery(userQuery) {
    const clean = sanitizeQuery(userQuery);
    const base = !clean || clean === "*" ? BROWSE_QUERY : `(${clean})`;
    return `${base} AND ${EXCLUSION}`;
  }

  function isBlockedText(...values) {
    return values.some((value) => BLOCKED_PATTERN.test(String(value || "")));
  }

  function searchItem(fields) {
    const slug = slugFromURL(fields.id);
    const title = String(fields.title || "").trim();
    if (!slug || !title) return null;
    if (isBlockedText(title, fields.summary, fields.author)) return null;
    const href = pageURL(slug);
    return {
      id: slug,
      href,
      url: href,
      title,
      description: String(fields.summary || "").trim(),
      author: String(fields.author || "").trim(),
      language: String(fields.language || "").trim(),
      status: "Completed",
    };
  }

  function parseOPDS(xml, page) {
    const text = String(xml || "");
    if (!/<feed[\s>]/.test(text)) throw new Error("The Anarchist Library did not return an OPDS feed.");
    const total = Number((/<opensearch:totalResults[^>]*>(\d+)</.exec(text) || [])[1]);
    const items = [];
    const seen = new Set();
    const entryPattern = /<entry>([\s\S]*?)<\/entry>/g;
    let match;
    while ((match = entryPattern.exec(text))) {
      const entry = match[1];
      const pick = (tag) => {
        const found = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(entry);
        return found ? stripHTML(found[1]) : "";
      };
      const authors = [];
      const authorPattern = /<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/g;
      let authorMatch;
      while ((authorMatch = authorPattern.exec(entry))) authors.push(stripHTML(authorMatch[1]));
      const item = searchItem({
        id: pick("id"),
        title: pick("title"),
        summary: pick("summary"),
        author: authors.filter(Boolean).join(", "),
        language: pick("dc:language"),
      });
      if (item && !seen.has(item.id)) {
        seen.add(item.id);
        items.push(item);
      }
    }
    const hasNext = /<link[^>]+rel="next"/.test(text);
    return { items, hasMore: hasNext || (Number.isFinite(total) && total > page * PAGE_SIZE) };
  }

  function parseListHTML(html, page) {
    const text = String(html || "");
    if (!/class="list-group"|amw-listing-item|Search results/.test(text)) throw new Error("The Anarchist Library did not return a listing.");
    const items = [];
    const seen = new Set();
    const anchorPattern = /<a href="(https:\/\/theanarchistlibrary\.org\/library\/[^"]+)" class="list-group-item[^"]*">([\s\S]*?)<\/a>/g;
    let match;
    while ((match = anchorPattern.exec(text))) {
      const strong = /<strong>([\s\S]*?)<\/strong>\s*(?:\u2014|&mdash;|&#8212;)?\s*([^<]*)/.exec(match[2]);
      if (!strong) continue;
      const item = searchItem({ id: decodeEntities(match[1]), title: stripHTML(strong[1]), author: stripHTML(strong[2]) });
      if (item && !seen.has(item.id)) {
        seen.add(item.id);
        items.push(item);
      }
    }
    const pages = [...text.matchAll(/[?&](?:amp;)?page=(\d+)/g)].map((m) => Number(m[1]));
    return { items, hasMore: pages.some((value) => value > page) };
  }

  function searchURL(path, query, page, extra = "") {
    const current = Math.max(1, Math.floor(Number(page) || 1));
    return `${BASE_URL}${path}?query=${encodeURIComponent(composeQuery(query))}${extra}&page=${current}`;
  }

  async function searchResults(query, page = 1) {
    const current = Math.max(1, Math.floor(Number(page) || 1));
    const xml = await fetchText(searchURL("/opds/search", query, current), "application/atom+xml,application/xml;q=0.9,*/*;q=0.5", 2 * 1024 * 1024);
    return parseOPDS(xml, current);
  }

  async function feedResults(feed, page) {
    const current = Math.max(1, Math.floor(Number(page) || 1));
    if (feed.latest) {
      const html = await fetchText(searchURL("/search", feed.query, current, "&sort=pubdate_desc"), "text/html,*/*;q=0.5", 2 * 1024 * 1024);
      return parseListHTML(html, current);
    }
    return searchResults(feed.query, current);
  }

  function metaText(value) {
    return typeof value === "string" ? value.trim() : (typeof value === "number" ? String(value) : "");
  }

  async function loadMetadata(slug) {
    if (detailsCache.has(slug)) return detailsCache.get(slug);
    const body = await fetchText(`${pageURL(slug)}/json`, "application/json,*/*;q=0.5", 512 * 1024);
    let data;
    try {
      data = JSON.parse(body);
    } catch (_) {
      throw new Error("The Anarchist Library returned an unreadable text header; refusing the text.");
    }
    if (!data || typeof data !== "object" || Array.isArray(data) || !metaText(data.title)) {
      throw new Error("The Anarchist Library text header is incomplete; refusing the text.");
    }
    const topicSource = [data.topics, data.sorttopics].map(metaText).filter(Boolean).join(", ");
    if (isBlockedText(data.title, data.subtitle, data.listtitle, topicSource)) {
      throw new Error("This Anarchist Library text is not available in this module (sexual content is excluded).");
    }
    const topics = [];
    for (const topic of topicSource.split(/\s*[,;]\s*/)) {
      const name = topic.trim();
      if (name && !topics.some((known) => known.toLowerCase() === name.toLowerCase())) topics.push(name);
    }
    const record = { slug, data, topics };
    if (detailsCache.size >= 50) detailsCache.delete(detailsCache.keys().next().value);
    detailsCache.set(slug, record);
    return record;
  }

  async function extractDetails(id) {
    const slug = normalizeSlug(id);
    const { data, topics } = await loadMetadata(slug);
    const subtitle = metaText(data.subtitle);
    const source = metaText(data.source);
    const notes = cleanNotes(metaText(data.notes));
    const description = [subtitle, source && !/^https?:\/\//i.test(source) ? source.replace(/\*/g, "") : "", notes].filter(Boolean).join("\n\n");
    const authors = (metaText(data.authors) || metaText(data.author)).split(/\s*,\s*/).filter(Boolean);
    const href = pageURL(slug);
    return {
      id: slug,
      href,
      url: href,
      title: metaText(data.title),
      description,
      author: metaText(data.author) || authors.join(", "),
      authors,
      genres: topics.slice(0, 50),
      language: metaText(data.lang),
      releaseDate: metaText(data.date),
      status: "Completed",
    };
  }

  async function extractResources(id) {
    const slug = normalizeSlug(id);
    await loadMetadata(slug);
    const base = pageURL(slug);
    const headers = { Referer: base };
    return [
      { format: "epub", url: `${base}.epub`, fileName: `${slug}.epub`, headers: { ...headers } },
      { format: "pdf", url: `${base}.pdf`, fileName: `${slug}.pdf`, headers: { ...headers } },
    ];
  }

  function feedByID(feedID) {
    const wanted = String(feedID || "").toLowerCase();
    return FEEDS.find((feed) => feed.id === wanted) || FEEDS[0];
  }

  async function discoveryHome() {
    const sections = [];
    for (const feedID of HOME_FEEDS) {
      const feed = feedByID(feedID);
      const result = await feedResults(feed, 1);
      sections.push({ id: feed.id, title: feed.title, items: result.items });
    }
    return { sections };
  }

  async function discoveryFeed(feedID, page = 1) {
    return feedResults(feedByID(feedID), page);
  }

  const handlers = { searchResults, extractDetails, extractResources, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
