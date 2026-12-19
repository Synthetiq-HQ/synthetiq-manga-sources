"use strict";

// Unglue.it (https://unglue.it/) publication module.
//
// Uses the site's documented OPDS catalogue (https://unglue.it/api/opds/), which
// its robots.txt leaves open (only /search/, /free/, ... are disallowed - this
// module never touches those HTML pages). Entries are Creative Commons / public
// domain ebooks. Unglue.it hands out files through /download_ebook/<id>/ which
// 302-redirects to many third-party hosts; only hosts in ALLOWED_FILE_HOSTS
// (kept identical to manifest.allowedHosts) are served, everything else is
// hidden rather than listed as a broken download.
(() => {
  const BASE_URL = "https://unglue.it";
  const OPDS_URL = `${BASE_URL}/api/opds`;
  const MIN_GAP_MS = 1000; // <= 1 request per second to unglue.it
  const MAX_ATTEMPTS = 2;
  const PROBE_BUDGET_MS = 17000; // total handler budget is 30 s (manifest limit)
  const HOME_PROBE_BUDGET_MS = 8000;
  const PROBE_TTL_MS = 6 * 60 * 60 * 1000;
  const MAX_PROBES_PER_LISTING = 10;
  const HOME_SECTION_LIMIT = 10;

  // File hosts the redirect probe may accept (exact host or subdomain of the
  // *.-entries). Must match manifest.allowedHosts exactly.
  const EXACT_FILE_HOSTS = new Set([
    "unglue.it",
    "files.unglue.it",
    "archive.org",
    "github.com",
    "release-assets.githubusercontent.com",
    "objects.githubusercontent.com",
  ]);
  const WILDCARD_FILE_HOSTS = ["archive.org"];
  // Cover art is only accepted from Unglue.it's own file host.
  const IMAGE_HOSTS = new Set(["files.unglue.it"]);

  // Fail-closed adult/sexualised exclusion. Applied to title, keywords and
  // publisher (broad) and to the description (strong terms only).
  const ADULT_BROAD = /\b(?:erotic\w*|porn\w*|hentai|xxx|nsfw|bdsm|fetish\w*|smut\w*|sex|sexy|sexual\w*|kink\w*|orgasm\w*|nude|nudes|nudity|mature|ecchi|doujin\w*|yaoi|yuri|incest\w*|prostitut\w*|escorts?|adult (?:fiction|content|only))\b/i;
  const ADULT_STRONG = /\b(?:erotic\w*|porn\w*|hentai|xxx|nsfw|bdsm|smut\w*|sexually explicit)\b/i;

  const entryCache = new Map();
  const probeCache = new Map();
  let lastRequestAt = 0;

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function now() {
    return Date.now();
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', rsquo: "\u2019", lsquo: "\u2018", rdquo: "\u201d", ldquo: "\u201c", ndash: "\u2013", mdash: "\u2014", hellip: "\u2026" };
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeCodePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_, decimal) => safeCodePoint(parseInt(decimal, 10)))
      .replace(/&([a-z]+);/gi, (match, name) => (Object.prototype.hasOwnProperty.call(named, name.toLowerCase()) ? named[name.toLowerCase()] : match));
  }

  function safeCodePoint(code) {
    try {
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    } catch (_) {
      return "";
    }
  }

  function stripHTML(value) {
    // The feed double-encodes HTML descriptions, so decode, strip, decode again.
    return decodeEntities(
      decodeEntities(value)
        .replace(/<br\s*\/?\s*>/gi, "\n")
        .replace(/<\/p\s*>/gi, "\n\n")
        .replace(/<[^>]+>/g, " "),
    )
      .replace(/[ \t\u00a0]+/g, " ")
      .replace(/ *\n */g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function cleanText(value) {
    return decodeEntities(String(value || "")).replace(/\s+/g, " ").trim();
  }

  function rfc3986(value) {
    return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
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

  function headerValue(response, name) {
    const headers = response && response.headers;
    if (!headers) return "";
    if (typeof headers.get === "function") return String(headers.get(name) || "");
    const lower = name.toLowerCase();
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === lower) return String(Array.isArray(headers[key]) ? headers[key][0] : headers[key] || "");
    }
    return "";
  }

  async function throttle() {
    const slot = Math.max(now(), lastRequestAt + MIN_GAP_MS);
    const wait = slot - now();
    lastRequestAt = slot;
    if (wait > 0) await sleep(wait);
  }

  // Raw request through the bridge. Returns the response object (any status).
  async function rawFetch(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error("Unglue.it requires the fetchv2 bridge.");
    await throttle();
    return globalThis.fetchv2(
      url,
      { Accept: options.accept || "application/atom+xml,application/xml;q=0.9,*/*;q=0.5", ...(options.headers || {}) },
      "GET",
      null,
      { followRedirects: options.followRedirects !== false, maxBytesHint: options.maxBytesHint || 2 * 1024 * 1024, responseClass: options.responseClass || "text" },
    );
  }

  class SearchBusyError extends Error {}

  async function fetchFeed(path) {
    const url = `${OPDS_URL}/${path}`;
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      let response;
      try {
        response = await rawFetch(url);
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt < MAX_ATTEMPTS) await sleep(1500);
        continue;
      }
      const status = Number(response && response.status);
      const body = await responseText(response);
      if (status === 503 && /taking too long/i.test(body)) {
        // The server's title search gives up after ~5 s, which also happens for
        // queries with no matches. Do not retry (Retry-After is large).
        throw new SearchBusyError("Unglue.it search is busy.");
      }
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        lastError = new Error(`Unglue.it request failed with HTTP ${status || "error"}.`);
        if (status && status < 500 && status !== 429) break;
        if (attempt < MAX_ATTEMPTS) await sleep(1500);
        continue;
      }
      if (response.bodyDropped) throw new Error("Unglue.it response was too large.");
      if (/just a moment|challenge-platform|cf-chl|cf-turnstile/i.test(body.slice(0, 4000)) && !/<feed[\s>]/.test(body)) {
        throw new Error("Unglue.it returned a bot-check page instead of a catalogue feed.");
      }
      if (!/<feed[\s>]/.test(body)) throw new Error("Unglue.it returned a malformed OPDS feed.");
      return body;
    }
    throw lastError || new Error("Unglue.it request failed.");
  }

  function attr(tag, name) {
    const match = tag.match(new RegExp(`(?:^|\\s)${name.replace(":", "\\:")}\\s*=\\s*"([^"]*)"`, "i"));
    return match ? decodeEntities(match[1]) : "";
  }

  function parseEntry(chunk) {
    const idMatch = chunk.match(/<id>\s*https?:\/\/unglue\.it\/api\/id\/work\/(\d{1,10})\/?\s*<\/id>/i);
    if (!idMatch) return null;
    const titleMatch = chunk.match(/<title>([\s\S]*?)<\/title>/i);
    const title = cleanText(titleMatch ? titleMatch[1] : "");
    if (!title) return null;
    const authors = [];
    for (const m of chunk.matchAll(/<author>\s*<name>([\s\S]*?)<\/name>/gi)) {
      const name = cleanText(m[1]);
      if (name && !authors.includes(name)) authors.push(name);
    }
    const acquisitions = [];
    let cover = "";
    let thumbnail = "";
    for (const m of chunk.matchAll(/<link\s[^>]*>/gi)) {
      const tag = m[0];
      const rel = attr(tag, "rel");
      const type = attr(tag, "type").toLowerCase();
      const href = attr(tag, "href");
      if (/opds-spec\.org\/acquisition/i.test(rel)) {
        const format = type.includes("epub") ? "epub" : (type.includes("pdf") ? "pdf" : "");
        if (!format || !/^https:\/\/unglue\.it\/download_ebook\/\d{1,12}\/(?:\?[A-Za-z0-9=&_-]*)?$/.test(href)) continue;
        acquisitions.push({ format, href, rights: attr(tag, "dcterms:rights") });
      } else if (/opds-spec\.org\/image\/thumbnail/i.test(rel)) {
        thumbnail = href;
      } else if (/opds-spec\.org\/image$/i.test(rel)) {
        cover = href;
      }
    }
    acquisitions.sort((a, b) => (a.format === b.format ? 0 : (a.format === "epub" ? -1 : 1)));
    const categories = [];
    for (const m of chunk.matchAll(/<category\s[^>]*term="([^"]*)"/gi)) {
      const term = cleanText(m[1]);
      if (term && !categories.includes(term)) categories.push(term);
    }
    const publisher = cleanText((chunk.match(/<dcterms:publisher>([\s\S]*?)<\/dcterms:publisher>/i) || [])[1]);
    const language = cleanText((chunk.match(/<dcterms:language>([\s\S]*?)<\/dcterms:language>/i) || [])[1]);
    const issued = cleanText((chunk.match(/<dcterms:issued>([\s\S]*?)<\/dcterms:issued>/i) || [])[1]);
    const description = stripHTML((chunk.match(/<content[^>]*>([\s\S]*?)<\/content>/i) || [])[1]);
    const imageURL = [cover, thumbnail].find((candidate) => {
      try {
        const url = new URL(candidate);
        return url.protocol === "https:" && IMAGE_HOSTS.has(url.hostname.toLowerCase());
      } catch (_) {
        return false;
      }
    }) || "";
    return { id: idMatch[1], title, authors, acquisitions, categories, publisher, language, issued, description, image: imageURL };
  }

  function parseFeed(xml) {
    const chunks = xml.split(/<entry[\s>]/i).slice(1);
    const head = xml.slice(0, xml.search(/<entry[\s>]/i) === -1 ? xml.length : xml.search(/<entry[\s>]/i));
    const entries = [];
    for (const chunk of chunks) {
      const entry = parseEntry(chunk);
      if (entry) entries.push(entry);
    }
    let hasNext = false;
    for (const m of head.matchAll(/<link\s[^>]*>/gi)) {
      if (attr(m[0], "rel") === "next") hasNext = true;
    }
    return { entries, hasNext, rawCount: chunks.length };
  }

  function isAdult(entry) {
    const broad = [entry.title, entry.publisher, ...entry.categories].join(" \n ");
    if (ADULT_BROAD.test(broad)) return true;
    return ADULT_STRONG.test(entry.description);
  }

  function remember(entry) {
    if (entryCache.size >= 200) entryCache.delete(entryCache.keys().next().value);
    entryCache.set(entry.id, { entry, at: now() });
  }

  function hostAllowed(host) {
    const name = String(host || "").toLowerCase();
    if (EXACT_FILE_HOSTS.has(name)) return true;
    return WILDCARD_FILE_HOSTS.some((base) => name.endsWith(`.${base}`));
  }

  async function redirectorServesFile(location, base) {
    const next = await rawFetch(new URL(location, base).href, { followRedirects: false, accept: "application/epub+zip,application/pdf,*/*;q=0.5", maxBytesHint: 4096, responseClass: "text" });
    const status = Number(next && next.status);
    if (status >= 300 && status < 400) {
      try {
        const url = new URL(headerValue(next, "location"), location);
        return url.protocol === "https:" && hostAllowed(url.hostname);
      } catch (_) {
        return false;
      }
    }
    if (status >= 200 && status < 300) return true;
    if (status === 401 || status === 403 || status === 404 || status === 410 || status === 451) return false;
    throw new Error(`Unglue.it file host probe failed with HTTP ${status || "error"}.`);
  }

  // Resolve where /download_ebook/<id>/ sends the reader (first redirect hop;
  // the app executor re-validates every later hop against allowedHosts).
  async function probeHost(href, deep = false) {
    let verdict = probeCache.get(href);
    if (!verdict || now() - verdict.at >= PROBE_TTL_MS) {
      const response = await rawFetch(href, { followRedirects: false, accept: "application/epub+zip,application/pdf,*/*;q=0.5", maxBytesHint: 4096, responseClass: "text" });
      const status = Number(response && response.status);
      if (status >= 300 && status < 400) {
        const location = headerValue(response, "location");
        let host = "";
        try {
          const url = new URL(location, href);
          host = url.protocol === "https:" ? url.hostname.toLowerCase() : "";
        } catch (_) {
          host = "";
        }
        verdict = { ok: Boolean(host) && hostAllowed(host), host: host || "invalid", location, deep: undefined, at: now() };
      } else if (status === 200) {
        verdict = { ok: true, host: "unglue.it", location: "", deep: true, at: now() };
      } else if (status === 404 || status === 410) {
        verdict = { ok: false, host: `http-${status}`, location: "", deep: false, at: now() };
      } else {
        throw new Error(`Unglue.it download probe failed with HTTP ${status || "error"}.`);
      }
      if (probeCache.size >= 500) probeCache.delete(probeCache.keys().next().value);
      probeCache.set(href, verdict);
    }
    // archive.org and github.com are redirectors: a removed/dark Internet
    // Archive item answers 403 and a deleted GitHub release 404 one hop
    // further. That hop is slow (archive.org can take 5-7 s), so it is only
    // checked for a title the reader opened (details/resources), not for
    // every row of a listing.
    if (deep && verdict.ok && verdict.deep === undefined) {
      verdict.deep = (verdict.host === "archive.org" || verdict.host === "github.com")
        ? await redirectorServesFile(verdict.location, href)
        : true;
    }
    return { ok: verdict.ok && verdict.deep !== false, host: verdict.host };
  }

  async function usableAcquisitions(entry) {
    const usable = [];
    for (const acquisition of entry.acquisitions) {
      const verdict = await probeHost(acquisition.href, true);
      if (verdict.ok) usable.push(acquisition);
    }
    return usable;
  }

  function listingItem(entry) {
    const href = `${BASE_URL}/work/${entry.id}/`;
    const item = {
      id: entry.id,
      href,
      url: href,
      title: entry.title,
      author: entry.authors.join(", "),
      description: entry.description,
      genres: entry.categories.slice(0, 20),
      status: "Completed",
    };
    if (entry.image) item.image = entry.image;
    if (entry.language) item.language = entry.language;
    return item;
  }

  // Keep only entries that are safe and whose preferred file lives on an
  // allowed host. Unprobed entries (budget exhausted) are dropped, not guessed.
  async function filterListing(entries, startedAt, budgetMs = PROBE_BUDGET_MS) {
    const items = [];
    let probes = 0;
    for (const entry of entries) {
      if (isAdult(entry) || !entry.acquisitions.length) continue;
      let ok = false;
      for (const acquisition of entry.acquisitions) {
        const cached = probeCache.get(acquisition.href);
        const fresh = cached && now() - cached.at < PROBE_TTL_MS;
        if (!fresh && (probes >= MAX_PROBES_PER_LISTING || now() - startedAt > budgetMs)) continue;
        if (!fresh) probes += 1;
        try {
          if ((await probeHost(acquisition.href)).ok) {
            ok = true;
            break;
          }
        } catch (_) {
          // Fail closed: a file we could not classify is not listed.
        }
      }
      if (ok) {
        remember(entry);
        items.push(listingItem(entry));
      }
    }
    return items;
  }

  function pageIndex(page) {
    return Math.max(0, (Number(page) || 1) - 1);
  }

  function sanitizeQuery(query) {
    return String(query || "").replace(/[\/\\?#%]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
  }

  async function listFeed(path, page, startedAt, limit, budgetMs) {
    const xml = await fetchFeed(`${path}${path.includes("?") ? "&" : "?"}page=${pageIndex(page)}`);
    const parsed = parseFeed(xml);
    if (parsed.rawCount > 0 && parsed.entries.length === 0) throw new Error("Unglue.it feed entries could not be parsed.");
    const entries = limit ? parsed.entries.slice(0, limit) : parsed.entries;
    return { items: await filterListing(entries, startedAt, budgetMs), hasMore: parsed.hasNext };
  }

  async function searchResults(query, page = 1) {
    const startedAt = now();
    const text = sanitizeQuery(query);
    if (!text) return listFeed("all/?order_by=popular", page, startedAt);
    // Title search first; the server gives up on slow/empty searches with a 503
    // ("taking too long"), so fall back to the keyword facet and finally to an
    // empty result (the same 503 is what a query with no matches produces).
    try {
      return await listFeed(`s.${rfc3986(text)}/?order_by=popular`, page, startedAt);
    } catch (error) {
      if (!(error instanceof SearchBusyError)) throw error;
    }
    try {
      return await listFeed(`kw.${rfc3986(text)}/?order_by=popular`, page, startedAt);
    } catch (error) {
      if (!(error instanceof SearchBusyError)) throw error;
    }
    return { items: [], hasMore: false };
  }

  function normalizeID(value) {
    const input = String(value == null ? "" : value).trim();
    const match = input.match(/^(?:https:\/\/unglue\.it\/(?:work|api\/id\/work)\/)?(\d{1,10})\/?$/);
    if (!match) throw new Error("Invalid Unglue.it work id.");
    return match[1];
  }

  async function loadEntry(id) {
    const cached = entryCache.get(id);
    if (cached && now() - cached.at < 10 * 60 * 1000) return cached.entry;
    const xml = await fetchFeed(`all/?work=${id}`);
    const parsed = parseFeed(xml);
    const entry = parsed.entries.find((candidate) => candidate.id === id);
    if (!entry) throw new Error(`Unglue.it work ${id} is not available as a free ebook.`);
    if (isAdult(entry)) throw new Error("Unglue.it title is not available in this module (adult/sexual content is excluded).");
    remember(entry);
    return entry;
  }

  async function extractDetails(id) {
    const workID = normalizeID(id);
    const entry = await loadEntry(workID);
    const usable = await usableAcquisitions(entry);
    if (!usable.length) throw new Error("This Unglue.it title has no EPUB/PDF file on a supported host.");
    const item = listingItem(entry);
    const rights = usable.map((a) => a.rights).find(Boolean) || "";
    return {
      ...item,
      authors: entry.authors,
      genres: entry.categories.slice(0, 50),
      publisher: entry.publisher || undefined,
      published: entry.issued || undefined,
      license: rights || undefined,
      formats: usable.map((a) => a.format),
    };
  }

  function fileName(entry, format) {
    const base = entry.title.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 80) || `unglueit-${entry.id}`;
    return `${base}.${format}`;
  }

  async function extractResources(id) {
    const workID = normalizeID(id);
    const entry = await loadEntry(workID);
    const usable = await usableAcquisitions(entry);
    return usable.map((acquisition) => ({
      format: acquisition.format,
      url: acquisition.href,
      fileName: fileName(entry, acquisition.format),
      size: null,
      headers: { Referer: `${BASE_URL}/work/${entry.id}/` },
    }));
  }

  const FEEDS = {
    popular: { title: "Popular on Unglue.it", path: "all/?order_by=popular" },
    latest: { title: "Newly added on Unglue.it", path: "all/?order_by=newest" },
  };

  async function discoveryHome() {
    const sections = [];
    for (const [feedID, feed] of Object.entries(FEEDS)) {
      // Each section gets its own probe budget so the second one is never starved.
      const result = await listFeed(feed.path, 1, now(), HOME_SECTION_LIMIT, HOME_PROBE_BUDGET_MS);
      sections.push({ id: feedID, title: feed.title, items: result.items });
    }
    return { sections };
  }

  async function discoveryFeed(feedID, page = 1) {
    const key = String(feedID || "").toLowerCase() === "latest" ? "latest" : "popular";
    return listFeed(FEEDS[key].path, page, now());
  }

  const handlers = { searchResults, extractDetails, extractResources, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
