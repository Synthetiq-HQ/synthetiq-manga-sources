"use strict";

// Classic Short Stories (classicshorts.com): a small, hand-curated site of
// public-domain short stories. Every story is one static HTML page, so each
// title has exactly one chapter that holds the whole story text.
//
// The site has no search endpoint. The catalogue is five static index pages
// (A-D, E-H, I-M, N-S, T-Z); search is a local filter over them.
(() => {
  const BASE_URL = "https://www.classicshorts.com";
  const HOSTS = new Set(["www.classicshorts.com", "classicshorts.com"]);
  const GROUPS = [
    { id: "a-d", title: "Titles A-D" },
    { id: "e-h", title: "Titles E-H" },
    { id: "i-m", title: "Titles I-M" },
    { id: "n-s", title: "Titles N-S" },
    { id: "t-z", title: "Titles T-Z" },
  ];
  const PAGE_SIZE = 40;
  const HOME_ITEMS = 12;
  const MAX_PAGE_BYTES = 2 * 1024 * 1024;
  const MAX_TEXT_BYTES = 2 * 1024 * 1024;
  const REQUEST_INTERVAL_MS = 1000;
  const MAX_CACHED_RESPONSES = 12;
  const DEFAULT_HEADERS = {
    Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: `${BASE_URL}/`,
  };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

  // Reviewed on 21 Dec 2026: all 163 stories listed on the site were read in full
  // and screened for sexual content. Any story whose path is listed here is hidden
  // everywhere (listings, search, details, chapters, text).
  const HIDDEN_STORIES = new Set([
    "/stories/mademoisellefifi.html",
    "/stories/moonlight.html",
    "/stories/indiscretion.html",
    "/stories/unknown.html",
    "/stories/pigmorin.html",
    "/stories/thekiss.html",
    "/stories/wood.html",
    // Removed from the site by its owner (page now shows an apology stub).
    "/stories/lotry.html",
  ]);

  // Fail-closed content gate applied to every story page that is opened, including
  // stories added to the site after the review above.
  const EXPLICIT_PATTERN = /\b(?:porn\w*|hentai|erotic\w*|orgasm\w*|orgy|orgies|fellatio|cunnilingus|masturbat\w*|nymphomani\w*|semen|genitals?|clitoris|vagina\w*|penis|testicles?|rape[ds]?|raping|rapist|sexual\w*|sexy|prostitut\w*|whore\w*|brothel\w*|incest\w*|concubine\w*|lewd|obscene\w*|lecher\w*|strumpet\w*|harlot\w*|libertine\w*|adulter\w*)\b/gi;
  const EXPLICIT_LIMIT = 3;
  const EXPLICIT_DENSITY = 0.4; // matches per 1000 words

  const responseCache = new Map();
  const responseLoads = new Map();
  let catalogueCache = null;
  let catalogueLoad = null;
  let nextRequestAt = 0;

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function decodeEntities(value) {
    const named = {
      amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', hellip: "...", mdash: "\u2014", ndash: "\u2013",
      lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d", eacute: "\u00e9", egrave: "\u00e8",
      agrave: "\u00e0", acirc: "\u00e2", ecirc: "\u00ea", ccedil: "\u00e7", ouml: "\u00f6", uuml: "\u00fc",
      auml: "\u00e4", iuml: "\u00ef", ntilde: "\u00f1", oacute: "\u00f3", aacute: "\u00e1", iacute: "\u00ed",
    };
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (match, hex) => {
        const code = parseInt(hex, 16);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
      })
      .replace(/&#([0-9]+);/g, (match, decimal) => {
        const code = parseInt(decimal, 10);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
      })
      .replace(/&([a-z]+);/gi, (match, name) => (named[name.toLowerCase()] !== undefined ? named[name.toLowerCase()] : match));
  }

  function stripHTML(value) {
    return decodeEntities(
      String(value || "")
        .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
        .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(/<br\s*\/?\s*>/gi, "\n")
        .replace(/<[^>]+>/g, ""),
    )
      .replace(/[ \t\u00a0]+/g, " ")
      .replace(/ *\n */g, "\n")
      .trim();
  }

  function oneLine(value) {
    return stripHTML(value).replace(/\s+/g, " ").trim();
  }

  function isChallengePage(body) {
    const page = String(body || "").toLowerCase();
    const head = page.match(/<head\b[\s\S]*?<\/head>/i)?.[0] || page.slice(0, 16 * 1024);
    return /<title\b[^>]*>[\s\S]*?(?:just a moment|attention required|checking your browser|access denied)/i.test(head)
      || /cf-chl-|cf-turnstile|challenge-platform|verify you are human|captcha/i.test(head);
  }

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

  function cacheGet(url) {
    if (!responseCache.has(url)) return "";
    const body = responseCache.get(url);
    responseCache.delete(url);
    responseCache.set(url, body);
    return body;
  }

  function cacheSet(url, body) {
    responseCache.delete(url);
    responseCache.set(url, body);
    while (responseCache.size > MAX_CACHED_RESPONSES) responseCache.delete(responseCache.keys().next().value);
  }

  function inScopeURL(value) {
    try {
      const url = new URL(String(value || ""), BASE_URL);
      if (url.protocol !== "https:" || !HOSTS.has(url.hostname) || url.username || url.password) return "";
      return `${BASE_URL}${url.pathname}`;
    } catch (_) {
      return "";
    }
  }

  async function request(url) {
    const normalized = inScopeURL(url);
    if (!normalized) throw new Error("Classic Short Stories rejected an out-of-scope URL.");
    const cached = cacheGet(normalized);
    if (cached) return cached;
    if (responseLoads.has(normalized)) return responseLoads.get(normalized);
    const load = (async () => {
      if (typeof globalThis.fetchv2 !== "function") throw new Error("Classic Short Stories requires the fetchv2 bridge.");
      let lastError = null;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        await waitForRequestSlot();
        try {
          const response = await globalThis.fetchv2(normalized, DEFAULT_HEADERS, "GET", null, {
            followRedirects: true,
            maxBytesHint: MAX_PAGE_BYTES,
            responseClass: "html",
          });
          const status = Number(response && response.status);
          if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
            lastError = new Error(`Classic Short Stories request failed with HTTP ${status || "error"}.`);
            if (!RETRYABLE_STATUS.has(status) || attempt === 3) break;
            continue;
          }
          if (response.bodyDropped) throw new Error("Classic Short Stories response exceeded the app size limit.");
          const body = await responseText(response);
          if (!body) throw new Error("Classic Short Stories returned an empty response.");
          if (isChallengePage(body)) throw new Error("Classic Short Stories returned a browser-verification page.");
          cacheSet(normalized, body);
          return body;
        } catch (error) {
          lastError = error instanceof Error ? error : new Error(String(error));
          if (attempt < 3 && /HTTP (408|425|429|500|502|503|504)/.test(lastError.message)) continue;
          break;
        }
      }
      throw lastError || new Error("Classic Short Stories request failed.");
    })();
    responseLoads.set(normalized, load);
    try {
      return await load;
    } finally {
      responseLoads.delete(normalized);
    }
  }

  // ----- identifiers ------------------------------------------------------

  function storyPath(value) {
    const input = String(value || "").trim().split("#")[0].split("?")[0];
    let path = input;
    if (/^https?:/i.test(input)) {
      const scoped = inScopeURL(input);
      if (!scoped) throw new Error("Invalid Classic Short Stories identifier.");
      path = scoped.slice(BASE_URL.length);
    }
    if (!path.startsWith("/")) path = `/stories/${path}`;
    if (!/^\/stories\/[A-Za-z0-9_-]{1,80}\.html$/.test(path)) throw new Error("Invalid Classic Short Stories identifier.");
    return path;
  }

  function storyURL(path) {
    return `${BASE_URL}${path}`;
  }

  function isHidden(path) {
    return HIDDEN_STORIES.has(path.toLowerCase());
  }

  // ----- catalogue --------------------------------------------------------

  function parseGroupPage(html) {
    const items = [];
    const seen = new Set();
    const pattern = /<div\b[^>]*onclick="openStory\('([^']+)'\)"[^>]*class="storylisting"[^>]*>([\s\S]*?)<\/div>/gi;
    for (const match of String(html || "").matchAll(pattern)) {
      let path;
      try {
        path = storyPath(match[1]);
      } catch (_) {
        continue;
      }
      if (seen.has(path)) continue;
      const inner = match[2];
      const title = oneLine(inner.match(/<span\b[^>]*>([\s\S]*?)<\/span>/i)?.[1]);
      const rest = oneLine(inner.replace(/<span\b[^>]*>[\s\S]*?<\/span>/i, ""));
      const credit = rest.replace(/^[-\u2013\u2014\s]+/, "");
      if (!title || !credit) continue;
      const years = credit.match(/\s*\((?:[cb]\.\s*)?\d{3,4}(?:\s*[-\u2013]\s*\d{0,4})?\)\s*$/);
      const author = (years ? credit.slice(0, years.index) : credit).trim();
      seen.add(path);
      items.push({
        id: storyURL(path),
        href: storyURL(path),
        title,
        author,
        image: "",
        genres: ["Short story"],
        _path: path,
        _lifespan: years ? years[0].replace(/[()]/g, "").trim() : "",
      });
    }
    return items;
  }

  function publicItem(item) {
    return { id: item.id, href: item.href, title: item.title, author: item.author, image: item.image, genres: item.genres.slice() };
  }

  async function loadCatalogue() {
    if (catalogueCache) return catalogueCache;
    if (catalogueLoad) return catalogueLoad;
    catalogueLoad = (async () => {
      const groups = [];
      for (const group of GROUPS) {
        const items = parseGroupPage(await request(`${BASE_URL}/abc/${group.id}.html`)).filter((item) => !isHidden(item._path));
        if (!items.length) throw new Error(`Classic Short Stories index ${group.id} listed no stories.`);
        groups.push({ ...group, items });
      }
      const seen = new Set();
      const all = [];
      for (const group of groups) {
        for (const item of group.items) {
          if (seen.has(item._path)) continue;
          seen.add(item._path);
          all.push(item);
        }
      }
      catalogueCache = { groups, all, paths: seen };
      return catalogueCache;
    })();
    try {
      return await catalogueLoad;
    } finally {
      catalogueLoad = null;
    }
  }

  function normalizeSearchText(value) {
    return decodeEntities(value)
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  }

  function matchesSearch(item, query) {
    const haystack = ` ${normalizeSearchText(`${item.title} ${item.author}`)} `;
    const tokens = normalizeSearchText(query).split(" ").filter(Boolean);
    return tokens.length > 0 && tokens.every((token) => haystack.includes(token));
  }

  function slicePage(items, page) {
    const requested = Math.max(1, Number(page) || 1);
    const start = (requested - 1) * PAGE_SIZE;
    return { items: items.slice(start, start + PAGE_SIZE).map(publicItem), hasMore: start + PAGE_SIZE < items.length };
  }

  // ----- story pages ------------------------------------------------------

  function parseStory(html, path) {
    const page = String(html || "");
    const title = oneLine(page.match(/onclick="gotoSpecificBib\(\)"[^>]*>\s*([\s\S]*?)<\/div>/i)?.[1]);
    const byline = oneLine(page.match(/onclick="gotoSpecificBio\(\)"[^>]*>\s*([\s\S]*?)<\/div>/i)?.[1]).replace(/^by\s+/i, "");
    const words = Number(page.match(/Approximate Word Count:\s*([0-9,]+)/i)?.[1]?.replace(/,/g, "")) || 0;
    const body = page.split(/<!--\s*START of story text[^>]*-->/i)[1] || "";
    const paragraphs = [];
    for (const match of body.matchAll(/<div\b[^>]*class=["']StoryPara["'][^>]*>([\s\S]*?)<\/div>/gi)) {
      // Source files hard-wrap lines inside a paragraph; only <br> is a real line break.
      const text = stripHTML(match[1].replace(/<br\s*\/?\s*>/gi, "\u0001"))
        .replace(/\s*\n\s*/g, " ")
        .replace(/ ?\u0001 ?/g, "\n")
        .trim();
      if (text) paragraphs.push(text);
    }
    if (!title) throw new Error("Classic Short Stories page had no title.");
    const text = paragraphs.join("\n\n");
    if (text.length < 400 || /someone objected to this story being on this site/i.test(text)) {
      throw new Error("Classic Short Stories page had no readable story text.");
    }
    const lifespan = byline.match(/\s*\((?:[cb]\.\s*)?\d{3,4}(?:\s*[-\u2013]\s*\d{0,4})?\)\s*$/);
    const author = (lifespan ? byline.slice(0, lifespan.index) : byline).trim();
    return { path, title, author, lifespan: lifespan ? lifespan[0].replace(/[()]/g, "").trim() : "", words, text };
  }

  function explicitHits(text) {
    return (String(text || "").match(EXPLICIT_PATTERN) || []).length;
  }

  function assertSafe(story) {
    if (isHidden(story.path)) throw new Error("This title is unavailable under the module safety filter.");
    const hits = explicitHits(`${story.title}\n${story.text}`);
    if (hits >= EXPLICIT_LIMIT && (hits * 1000) / Math.max(1, story.text.split(/\s+/).length) >= EXPLICIT_DENSITY) {
      throw new Error("This title is unavailable under the module safety filter.");
    }
  }

  async function loadStory(path) {
    if (isHidden(path)) throw new Error("This title is unavailable under the module safety filter.");
    // Ownership: only a story listed on the site's own index pages can be opened.
    const catalogue = await loadCatalogue();
    if (!catalogue.paths.has(path)) throw new Error("Story is not part of the Classic Short Stories catalogue.");
    const story = parseStory(await request(storyURL(path)), path);
    assertSafe(story);
    return story;
  }

  // ----- handlers ---------------------------------------------------------

  async function searchResults(query, page = 1) {
    const text = String(query || "").trim();
    const catalogue = await loadCatalogue();
    const feed = text.match(/^__feed:(.+)$/i);
    if (feed) return feedPage(catalogue, feed[1].trim().toLowerCase(), page);
    const items = text ? catalogue.all.filter((item) => matchesSearch(item, text)) : catalogue.all;
    return slicePage(items, page);
  }

  function feedPage(catalogue, feedID, page) {
    if (feedID === "all" || feedID === "latest" || feedID === "popular" || feedID === "featured") return slicePage(catalogue.all, page);
    if (feedID === "authors") {
      const sorted = catalogue.all.slice().sort((left, right) => left.author.localeCompare(right.author) || left.title.localeCompare(right.title));
      return slicePage(sorted, page);
    }
    const group = catalogue.groups.find((entry) => entry.id === feedID);
    if (!group) return { items: [], hasMore: false };
    return slicePage(group.items, page);
  }

  async function extractDetails(id) {
    const path = storyPath(id);
    const story = await loadStory(path);
    const length = story.words ? ` Approximately ${story.words.toLocaleString("en-US")} words.` : "";
    const years = story.lifespan ? ` (${story.lifespan})` : "";
    return {
      id: storyURL(path),
      href: storyURL(path),
      title: story.title,
      author: story.author,
      status: "Completed",
      image: "",
      description: `A public-domain short story by ${story.author}${years}.${length} Read on Classic Short Stories (classicshorts.com).`,
      genres: ["Short story"],
    };
  }

  async function extractChapters(id) {
    const path = storyPath(id);
    const story = await loadStory(path);
    return [{ id: storyURL(path), href: storyURL(path), number: 1, title: story.title, language: "en" }];
  }

  async function extractText(id) {
    const path = storyPath(id);
    const story = await loadStory(path);
    const content = `${story.title}\n${story.author}\n\n${story.text}`;
    if (new TextEncoder().encode(content).byteLength > MAX_TEXT_BYTES) throw new Error("Story text exceeds the app size limit.");
    return { title: story.title, content };
  }

  async function discoveryHome() {
    const catalogue = await loadCatalogue();
    return {
      sections: catalogue.groups.map((group) => ({
        id: group.id,
        title: group.title,
        items: group.items.slice(0, HOME_ITEMS).map(publicItem),
      })),
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    return feedPage(await loadCatalogue(), String(feedID || "all").trim().toLowerCase(), page);
  }

  globalThis.SynthetiqModule = { searchResults, extractDetails, extractChapters, extractText, discoveryHome, discoveryFeed };
  globalThis.searchResults = searchResults;
  globalThis.extractDetails = extractDetails;
  globalThis.extractChapters = extractChapters;
  globalThis.extractText = extractText;
  globalThis.discoveryHome = discoveryHome;
  globalThis.discoveryFeed = discoveryFeed;
})();
