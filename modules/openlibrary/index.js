"use strict";

// Open Library (https://openlibrary.org/) publication module.
//
// Catalogue and metadata come from Open Library's documented JSON API
// (/search.json and /works/<id>.json). Only editions whose Open Library
// `ebook_access` is exactly "public" are ever listed - borrow-only (lending)
// and print-disabled editions are never requested, listed or returned.
//
// Every public edition is an Internet Archive item. The EPUB/PDF files are
// served by archive.org, so each listing page is verified with ONE batched
// archive.org advanced-search request (not one request per card): only items
// that really carry a freely downloadable EPUB or PDF survive. Details and
// resources re-check everything live (Open Library says "public" for this
// exact archive.org identifier, the item is not dark/restricted, the file is
// in the item's own file list) before a URL is returned.
//
// Etiquette: serial requests, >= 1 s between requests to the same host,
// identified User-Agent, retry with back-off on 429/5xx, nothing is crawled
// in bulk (every call is driven by one user action).
(() => {
  const OL_URL = "https://openlibrary.org";
  const IA_URL = "https://archive.org";
  const COVER_URL = "https://covers.openlibrary.org";
  const USER_AGENT = "SynthetiqBooks/0.1 (open book reader; Open Library source module; https://github.com/Synthetiq-HQ)";
  const MIN_GAP_MS = 1000;
  const MAX_ATTEMPTS = 3;
  const PAGE_SIZE = 20;
  const MAX_PAGE = 200;
  const MAX_JSON_BYTES = 8 * 1024 * 1024;
  const LOOKUP_TTL_MS = 10 * 60 * 1000;

  // Edition-level filter shared by every Open Library query: public access,
  // English, hosted on archive.org, and not a LibriVox audio edition.
  // Only works first published up to 1930 (US public domain; classics) are
  // offered. Modern "public" uploads cannot be vouched for.
  const LAST_YEAR = 1930;
  const BASE_QUERY = `ebook_access:public language:eng ia:* -ia_collection_s:librivox first_publish_year:[* TO ${LAST_YEAR}]`;
  const SEARCH_FIELDS = [
    "key", "title", "author_name", "cover_i", "first_publish_year", "subject",
    "editions", "editions.key", "editions.title", "editions.ia", "editions.cover_i",
    "editions.language", "editions.ebook_access",
  ].join(",");

  // Fail-closed adult/sexualised exclusion over title, subjects and (strong
  // terms only) description. Deliberately broad: the catalogue is huge, so
  // over-hiding costs nothing while a leak is unacceptable.
  const ADULT_BROAD = /\b(?:erotic\w*|porn\w*|hentai|xxx|nsfw|bdsm|fetish\w*|kink\w*|smut\w*|sex|sexes|sexy|sexual\w*|sexuality|nud(?:e|es|ity)|naked|orgasm\w*|incest\w*|prostitut\w*|brothel\w*|bordello\w*|escorts?|courtesan\w*|concubin\w*|seduc\w*|lust\w*|lewd\w*|obscen\w*|masturbat\w*|sadis\w*|masochis\w*|nymphomani\w*|kama\s*sutra|adult\s+(?:fiction|content|only|literature|material)|mature\s+(?:content|audiences?|readers?)|ecchi|doujin\w*|yaoi|yuri|harem|rape[sd]?|rapist\w*|genital\w*|aphrodisiac\w*|lingerie|striptease|stripper\w*|playboy|penthouse|bawdy|raunchy|sensual\w*|lovemaking|girlie|pin-?ups?|burlesque|swingers?|threesome\w*|gangbang\w*|bondage|dominatrix|voyeur\w*|exhibitionis\w*|paedophil\w*|pedophil\w*|artistic\s+photograph\w*|photograph\w*,\s+artistic|human\s+figure|figure\s+(?:drawing|painting|studies)|life\s+(?:drawing|class)|harlot\w*|wanton\w*|mistress(?:es)?|concubinage|chronophotograph\w*|hermaphrodit\w*|adulter\w*|extramarital|fanny\s+hill|woman\s+of\s+pleasure|chatterley|decameron|perfumed\s+garden|ananga|marquis\s+de\s+sade|de\s+sade|story\s+of\s+o)\b/i;
  const ADULT_STRONG = /\b(?:erotic\w*|porn\w*|hentai|xxx|nsfw|bdsm|smut\w*|sexually\s+explicit|incest\w*|orgasm\w*|masturbat\w*|nymphomani\w*)\b/i;

  const lookupCache = new Map();
  const metadataCache = new Map();
  const lastRequestAt = new Map();
  const queues = new Map();

  // ---- helpers --------------------------------------------------------------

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
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"' };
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

  function clean(value) {
    return decodeEntities(String(value == null ? "" : value).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
  }

  function strictEncode(value) {
    return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  function list(value) {
    if (Array.isArray(value)) return value.map((item) => clean(item)).filter(Boolean);
    const item = clean(value);
    return item ? [item] : [];
  }

  function flagIsTrue(value) {
    if (value === true || value === 1) return true;
    return ["true", "1", "yes"].includes(String(value || "").toLowerCase());
  }

  function hostOf(url) {
    return new URL(url).hostname;
  }

  // ---- network --------------------------------------------------------------

  // Requests to one host are strictly serial (and paced); different hosts
  // (Open Library / archive.org) may overlap.
  function enqueue(host, task) {
    const previous = queues.get(host) || Promise.resolve();
    const run = previous.then(task, task);
    queues.set(host, run.catch(() => {}));
    return run;
  }

  async function responseText(response) {
    if (!response) return "";
    if (typeof response.text === "function") {
      const value = await response.text();
      if (typeof value === "string") return value;
    }
    return typeof response.body === "string" ? response.body : "";
  }

  async function rawFetch(url) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error("Open Library requires the fetchv2 bridge.");
    const host = hostOf(url);
    const wait = (lastRequestAt.get(host) || 0) + MIN_GAP_MS - now();
    if (wait > 0) await sleep(wait);
    lastRequestAt.set(host, now());
    return globalThis.fetchv2(
      url,
      { Accept: "application/json", "User-Agent": USER_AGENT, Referer: `${OL_URL}/` },
      "GET",
      null,
      { followRedirects: true, maxBytesHint: MAX_JSON_BYTES, responseClass: "json" },
    );
  }

  async function fetchJSON(url) {
    return enqueue(hostOf(url), async () => {
      let lastError = null;
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
        if (attempt > 1) await sleep(1200 * (attempt - 1));
        let response = null;
        try {
          response = await rawFetch(url);
        } catch (error) {
          lastError = error instanceof Error ? error : new Error(String(error));
          continue;
        }
        const status = Number(response && response.status);
        if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
          lastError = new Error(`Open Library request failed with HTTP ${status || "error"}.`);
          if (status && ![408, 425, 429, 500, 502, 503, 504].includes(status)) break;
          continue;
        }
        if (response.bodyDropped) throw new Error("Open Library response was dropped by the size policy.");
        let payload = null;
        try {
          payload = typeof response.json === "function" ? await response.json() : JSON.parse(await responseText(response));
        } catch (_) {
          try {
            payload = JSON.parse(await responseText(response));
          } catch (__) {
            lastError = new Error("Open Library returned invalid JSON.");
            continue;
          }
        }
        if (payload && typeof payload === "object" && payload.detail && !payload.docs && !payload.response && !payload.metadata) {
          // Open Library answers {"detail": "Search is temporarily unavailable..."}.
          lastError = new Error(`Open Library is busy: ${clean(payload.detail).slice(0, 120)}`);
          continue;
        }
        return payload;
      }
      throw lastError || new Error("Open Library request failed.");
    });
  }

  // ---- classification -------------------------------------------------------

  function isAdultText(...values) {
    return values.some((value) => ADULT_BROAD.test(String(value || "")));
  }

  // True when the record is safe to show. Records without any subject or
  // without a first-publication year up to 1930 are hidden: with nothing to
  // classify them by, they cannot be vouched for.
  function recordIsClean(record) {
    if (!record.title || !record.subjects.length) return false;
    if (!record.year || record.year > LAST_YEAR) return false;
    if (isAdultText(record.title, ...record.subjects, record.editionTitle, ...record.authors)) return false;
    return true;
  }

  // ---- records --------------------------------------------------------------

  const IA_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
  const OL_EDITION = /^OL[0-9]{1,12}M$/;

  function recordFromDoc(doc, preferredIA) {
    if (!doc || typeof doc !== "object") return null;
    const editions = doc.editions && Array.isArray(doc.editions.docs) ? doc.editions.docs : [];
    for (const edition of editions) {
      if (!edition || edition.ebook_access !== "public") continue;
      const languages = Array.isArray(edition.language) ? edition.language : [];
      if (languages.length && !languages.includes("eng")) continue;
      const ids = (Array.isArray(edition.ia) ? edition.ia : []).map(String).filter((id) => IA_ID.test(id) && !/librivox/i.test(id));
      const ia = preferredIA ? ids.find((id) => id === preferredIA) : ids[0];
      if (!ia) continue;
      const workKey = String(doc.key || "");
      const editionKey = String(edition.key || "").replace(/^\/books\//, "");
      if (!/^\/works\/OL[0-9]{1,12}W$/.test(workKey) || !OL_EDITION.test(editionKey)) continue;
      const coverID = Number(edition.cover_i) > 0 ? Number(edition.cover_i) : (Number(doc.cover_i) > 0 ? Number(doc.cover_i) : 0);
      return {
        id: ia,
        workKey,
        editionKey,
        title: clean(doc.title),
        editionTitle: clean(edition.title),
        authors: list(doc.author_name),
        subjects: list(doc.subject),
        year: Number(doc.first_publish_year) || null,
        coverID,
      };
    }
    return null;
  }

  function searchURL(query, { sort, page, limit }) {
    const params = [["q", query]];
    if (sort) params.push(["sort", sort]);
    params.push(["fields", SEARCH_FIELDS], ["limit", String(limit)]);
    if (page > 1) params.push(["page", String(page)]);
    return `${OL_URL}/search.json?${params.map(([key, value]) => `${strictEncode(key)}=${strictEncode(value)}`).join("&")}`;
  }

  function userTerms(text) {
    const words = String(text || "")
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s'-]+/gu, " ")
      .replace(/(^|\s)[-']+/g, "$1")
      .split(/\s+/)
      .filter((word) => word && !/^(?:and|or|not)$/.test(word))
      .slice(0, 8);
    return words.join(" ").slice(0, 120);
  }

  function rememberLookup(record) {
    if (lookupCache.size >= 60) lookupCache.delete(lookupCache.keys().next().value);
    lookupCache.set(record.id, { at: now(), record });
  }

  // Resolves one archive.org identifier to its Open Library public edition.
  async function lookupByIA(ia) {
    const cached = lookupCache.get(ia);
    if (cached && now() - cached.at < LOOKUP_TTL_MS) return cached.record;
    const payload = await fetchJSON(searchURL(`ebook_access:public ia:"${ia}"`, { limit: 1, page: 1 }));
    const docs = payload && Array.isArray(payload.docs) ? payload.docs : [];
    const record = docs.map((doc) => recordFromDoc(doc, ia)).find(Boolean);
    if (!record) throw new Error("Open Library does not list this item as a fully public ebook.");
    if (!recordIsClean(record)) throw new Error("This item is not available in this module (adult or unclassified content is excluded).");
    rememberLookup(record);
    return record;
  }

  async function lookupByEdition(editionKey) {
    const payload = await fetchJSON(searchURL(`ebook_access:public ia:* edition_key:${editionKey}`, { limit: 1, page: 1 }));
    const docs = payload && Array.isArray(payload.docs) ? payload.docs : [];
    for (const doc of docs) {
      const editions = doc && doc.editions && Array.isArray(doc.editions.docs) ? doc.editions.docs : [];
      const edition = editions.find((item) => String(item && item.key) === `/books/${editionKey}`);
      const record = edition ? recordFromDoc(doc, (Array.isArray(edition.ia) ? edition.ia : []).map(String).find((id) => IA_ID.test(id))) : null;
      if (record) {
        if (!recordIsClean(record)) throw new Error("This item is not available in this module (adult or unclassified content is excluded).");
        rememberLookup(record);
        return record;
      }
    }
    throw new Error("Open Library does not list this item as a fully public ebook.");
  }

  async function resolveRecord(rawID) {
    const input = String(rawID == null ? "" : rawID).trim();
    const archive = input.match(/^https:\/\/(?:www\.)?archive\.org\/(?:details|download|metadata)\/([^/?#]+)/i);
    if (archive) return lookupByIA(decodeURIComponent(archive[1]));
    const book = input.match(/^https:\/\/(?:www\.)?openlibrary\.org\/books\/(OL[0-9]{1,12}M)(?:[/?#]|$)/);
    if (book) return lookupByEdition(book[1]);
    if (!IA_ID.test(input)) throw new Error("Invalid Open Library item identifier.");
    return lookupByIA(input);
  }

  // ---- archive.org verification --------------------------------------------

  // One request: which of these identifiers are real, non-restricted text
  // items carrying an EPUB or PDF file?
  async function downloadableIDs(ids) {
    if (!ids.length) return new Set();
    const clause = ids.map((id) => `"${id}"`).join(" OR ");
    const query = `identifier:(${clause}) AND mediatype:texts AND -access-restricted-item:true AND (format:EPUB OR format:"Text PDF" OR format:"Image Container PDF" OR format:"Additional Text PDF" OR format:PDF)`;
    const params = [["q", query], ["fl[]", "identifier"], ["rows", String(ids.length)], ["page", "1"], ["output", "json"]];
    const url = `${IA_URL}/advancedsearch.php?${params.map(([key, value]) => `${strictEncode(key)}=${strictEncode(value)}`).join("&")}`;
    const payload = await fetchJSON(url);
    const docs = payload && payload.response && Array.isArray(payload.response.docs) ? payload.response.docs : null;
    if (!docs) throw new Error("archive.org returned an unexpected availability response.");
    return new Set(docs.map((doc) => String(doc && doc.identifier || "")).filter(Boolean));
  }

  async function metadataFor(id) {
    const cached = metadataCache.get(id);
    if (cached && now() - cached.at < LOOKUP_TTL_MS) return cached.record;
    const record = await fetchJSON(`${IA_URL}/metadata/${strictEncode(id)}`);
    const metadata = record && record.metadata;
    if (!metadata || record.error) throw new Error(`archive.org metadata is unavailable for ${id}.`);
    if (String(metadata.identifier || "") !== id) throw new Error("archive.org metadata does not belong to the requested item.");
    if (String(metadata.mediatype || "").toLowerCase() !== "texts") throw new Error("archive.org item is not a text item.");
    if (flagIsTrue(record.is_dark) || flagIsTrue(metadata["access-restricted-item"]) || flagIsTrue(metadata.private) || flagIsTrue(metadata.noindex)) {
      throw new Error("archive.org item is restricted (borrow-only, dark or private) and is not served.");
    }
    if (metadataCache.size >= 12) metadataCache.delete(metadataCache.keys().next().value);
    metadataCache.set(id, { at: now(), record });
    return record;
  }

  function encodedFileName(value) {
    return String(value).split("/").map(strictEncode).join("/");
  }

  function usableFile(file) {
    if (!file || !file.name || flagIsTrue(file.private) || flagIsTrue(file.restricted) || flagIsTrue(file["access-restricted-item"]) || flagIsTrue(file.encrypted)) return null;
    const size = Number(file.size || 0);
    if (!Number.isFinite(size) || size <= 0) return null;
    const name = String(file.name);
    if (name.includes("..") || name.startsWith("/")) return null;
    const lower = name.toLowerCase();
    const format = String(file.format || "").toLowerCase();
    if (/lcp|encrypted|protected/.test(format) || /_lcp\./.test(lower)) return null;
    if (lower.endsWith(".epub")) return format === "epub" ? { format: "epub", rank: 0, size, name } : null;
    if (lower.endsWith(".pdf") && format.includes("pdf")) {
      const rank = format === "text pdf" ? 1 : (format === "additional text pdf" ? 2 : (format === "pdf" ? 3 : 4));
      return { format: "pdf", rank, size, name };
    }
    return null;
  }

  // ---- listings -------------------------------------------------------------

  function coverURL(record) {
    if (record.coverID) return `${COVER_URL}/b/id/${record.coverID}-M.jpg`;
    return `${IA_URL}/services/img/${strictEncode(record.id)}`;
  }

  function listItem(record) {
    const href = `${OL_URL}/books/${record.editionKey}`;
    return {
      id: record.id,
      href,
      url: href,
      title: record.title,
      image: coverURL(record),
      author: record.authors.join(", "),
      genres: record.subjects.filter((subject) => !isAdultText(subject)).slice(0, 6),
      description: record.year ? `First published ${record.year}.` : "",
      status: "Completed",
    };
  }

  async function listing(query, options) {
    const page = Math.min(MAX_PAGE, Math.max(1, Number(options.page) || 1));
    const payload = await fetchJSON(searchURL(query, { sort: options.sort, page, limit: PAGE_SIZE }));
    const docs = payload && Array.isArray(payload.docs) ? payload.docs : null;
    if (!docs) throw new Error("Open Library returned an unexpected search response.");
    const total = Number(payload.numFound || payload.num_found) || 0;
    const seen = new Set();
    const candidates = [];
    for (const doc of docs) {
      const record = recordFromDoc(doc);
      if (!record || seen.has(record.id) || !recordIsClean(record)) continue;
      seen.add(record.id);
      candidates.push(record);
    }
    const available = await downloadableIDs(candidates.map((record) => record.id));
    const items = candidates.filter((record) => available.has(record.id)).map((record) => {
      rememberLookup(record);
      return listItem(record);
    });
    const start = Number(payload.start) || (page - 1) * PAGE_SIZE;
    return { items, hasMore: page < MAX_PAGE && start + docs.length < total };
  }

  async function searchResults(query, page = 1) {
    const terms = userTerms(query);
    if (!terms) return listing(BASE_QUERY, { sort: "readinglog", page });
    // Adult-themed searches return nothing (and cost no request).
    if (isAdultText(terms)) return { items: [], hasMore: false };
    return listing(`${BASE_QUERY} (${terms})`, { page });
  }

  async function extractDetails(id) {
    const record = await resolveRecord(id);
    let description = "";
    try {
      const work = await fetchJSON(`${OL_URL}${record.workKey}.json`);
      const raw = work && work.description;
      description = clean(raw && typeof raw === "object" ? raw.value : raw);
    } catch (_) {
      description = "";
    }
    if (description && ADULT_STRONG.test(description)) throw new Error("This item is not available in this module (adult content is excluded).");
    const href = `${OL_URL}/books/${record.editionKey}`;
    return {
      id: record.id,
      href,
      url: href,
      title: record.title,
      description: description.slice(0, 4000),
      image: coverURL(record),
      author: record.authors.join(", "),
      authors: record.authors,
      genres: record.subjects.slice(0, 20),
      status: "Completed",
      language: "en",
      year: record.year,
    };
  }

  async function extractResources(id) {
    const record = await resolveRecord(id);
    const archive = await metadataFor(record.id);
    const files = (Array.isArray(archive.files) ? archive.files : []).map(usableFile).filter(Boolean)
      .sort((left, right) => left.rank - right.rank || left.name.localeCompare(right.name));
    if (!files.length) throw new Error("This item has no freely downloadable EPUB or PDF file.");
    return files.map((file) => ({
      format: file.format,
      url: `${IA_URL}/download/${strictEncode(record.id)}/${encodedFileName(file.name)}`,
      fileName: file.name,
      size: file.size,
      headers: { Referer: `${IA_URL}/details/${strictEncode(record.id)}` },
    }));
  }

  async function discoveryHome() {
    const [popular, rated] = await Promise.all([
      listing(BASE_QUERY, { sort: "readinglog", page: 1 }),
      listing(BASE_QUERY, { sort: "rating", page: 1 }),
    ]);
    return {
      sections: [
        { id: "popular", title: "Popular free books", items: popular.items },
        { id: "rated", title: "Top rated free books", items: rated.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const feed = String(feedID || "").toLowerCase();
    return listing(BASE_QUERY, { sort: feed === "rated" ? "rating" : "readinglog", page });
  }

  const handlers = { searchResults, extractDetails, extractResources, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
