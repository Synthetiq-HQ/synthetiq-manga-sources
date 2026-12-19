"use strict";

// Internet Archive Magazines: a collection-scoped sibling of
// internet-archive-publications. Only items that belong to the Magazine Rack
// (magazine_rack) or Computer Magazines (computermagazines) collections are
// listed, and every listing/details/resources path passes the same fail-closed
// content gate (adult sub-collections, adult terms, lending/login items and
// anything that cannot be classified are hidden).

(() => {
  const BASE_URL = "https://archive.org";
  const SEARCH_ROWS = 50;
  const SCOPES = {
    "magazine-rack": { collection: "magazine_rack", title: "Magazine Rack" },
    "computer-magazines": { collection: "computermagazines", title: "Computer Magazines" },
  };
  const ALL_COLLECTIONS = ["magazine_rack", "computermagazines"];
  const DEFAULT_HEADERS = {
    Accept: "application/json,text/plain;q=0.9,*/*;q=0.5",
    Referer: `${BASE_URL}/`,
  };
  const RETRYABLE_STATUS = new Set([403, 408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const MAX_RESOURCES = 40;
  const metadataCache = new Map();

  // Collections that mark adult / mature / login-gated material. Used both in
  // the search query (-collection:...) and again on every record.
  const DENIED_COLLECTIONS = [
    "deemphasize", "no-preview",
    "adultmagazines", "adultcomics", "adultgamemagazines", "adultgamemagazinesmisc", "adultimages", "adultmanga",
    "mensmagazines", "mensmagazines_post70s", "adammagazine", "seijin-eiga", "bugbugmagazine", "gameurara",
    "techgianmag", "maximmagazine", "nutsukmagazine", "pub_playgirl", "futuresexmagazine", "hentaiarchive",
    "ukrainian-erotic-pornographic-periodicals", "trashpulp", "virtamate-archive",
  ];
  // Lending / print-disabled collections need an archive.org login to read.
  const LOGIN_COLLECTIONS = ["inlibrary", "printdisabled", "lendinglibrary", "browserlending", "internetarchivebooks", "americana_lending"];
  // Any collection id containing one of these is treated as adult.
  // Bundles of hundreds of issues inside sub-folders: not one readable file.
  const BUNDLE_COLLECTIONS = ["magazine_packs"];
  const ADULT_COLLECTION_PATTERN = /adult|erotic|porn|sexy|sexual|nude|nudist|nsfw|hentai|playboy|playgirl|penthouse|hustler|mensmag|girlie|pinup|fetish|bdsm|xxx|fkk|naturist/i;
  // Terms matched anywhere in title/subject/creator/description/collections.
  const ADULT_SUBSTRINGS = [
    "porn", "erotic", "erotik", "erotis", "erotica", "hentai", "nsfw", "xxx", "x-rated", "playboy", "playgirl", "penthouse", "hustler",
    "nudist", "nudity", "naked", "nackt", "topless", "fetish", "bdsm", "bondage", "sexy", "sexo", "sexe", "sexual", "sexuel", "sexuell",
    "sensual", "lingerie", "bikini", "pin-up", "pinup", "centerfold", "centrefold", "swinger", "striptease", "stripper", "escort girl",
    "voyeur", "upskirt", "lolita", "ecchi", "kinky", "nympho", "orgasm", "obscen", "smut", "raunch", "busty", "cheesecake", "burlesque",
    "glamour model", "glamor model", "naughty", "seductive", "boudoir", "gravure", "freikörper", "freikorper", "naturist", "genital",
    "prostitut", "hooker", "dominatrix", "sadomaso", "stag film", "girlie", "mens magazine", "men's magazine", "men's interest", "adult magazine",
    "adult comic", "adult game", "adult-oriented", "adults only", "for adults", "mature audience", "mature content",
    "ヌード", "エロ", "成人", "官能", "アダルト", "色情", "情色", "порно", "эрот", "обнаж",
  ];
  const ADULT_WORDS = new Set([
    "sex", "sexes", "nude", "nudes", "adult", "adults", "mature", "fkk", "xxx", "tits", "boobs", "nipples", "milf", "slut", "whore",
    "playmate", "playmates", "hardcore", "softcore", "erotica", "lust", "lusty", "vixen", "temptress",
  ]);
  // Men's-magazine brand names: only checked against the title (they are
  // ordinary words elsewhere, e.g. French "lui" / "oui").
  const ADULT_TITLE_WORDS = new Set([
    "swank", "cavalier", "knave", "mayfair", "razzle", "escapade", "oui", "cheri", "lui", "gent", "stag", "dude", "nugget",
    "cavalcade", "caper", "frolic", "monsieur", "fiesta", "rogue", "adam", "spicy",
  ]);
  const ADULT_PHRASES = [/\bhigh society\b/i, /\bmen only\b/i, /\bclub international\b/i, /\bgallery magazine\b/i, /\bsir!?\b magazine/i];

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function firstValue(value) {
    if (Array.isArray(value)) return value.length ? value[0] : "";
    return value == null ? "" : value;
  }

  function stringList(value) {
    if (Array.isArray(value)) return value.map((item) => String(item || "").trim()).filter(Boolean);
    const item = String(value || "").trim();
    return item ? [item] : [];
  }

  function normalizedList(value) {
    return stringList(value).map((item) => item.toLowerCase());
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"' };
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeCodePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_, decimal) => safeCodePoint(parseInt(decimal, 10)))
      .replace(/&([a-z]+);/gi, (match, name) => named[name.toLowerCase()] || match);
  }

  function safeCodePoint(code) {
    try {
      return String.fromCodePoint(code);
    } catch (_) {
      return " ";
    }
  }

  function stripHTML(value) {
    return decodeEntities(
      stringList(value).join("\n\n")
        .replace(/<br\s*\/?\s*>/gi, "\n")
        .replace(/<[^>]+>/g, " "),
    )
      .replace(/[ \t]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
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

  async function fetchDirect(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error("Internet Archive requires the fetchv2 bridge.");
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1200 * (attempt - 1));
      let response = null;
      try {
        response = await globalThis.fetchv2(
          url,
          { ...DEFAULT_HEADERS, ...(options.headers || {}) },
          options.method || "GET",
          options.body || null,
          { followRedirects: true, maxBytesHint: options.maxBytesHint || null, responseClass: options.responseClass || "json" },
        );
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        continue;
      }
      const status = Number(response && response.status);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        lastError = new Error(`Internet Archive request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) throw new Error(`Internet Archive response was dropped: ${response.dropReason || "size policy"}.`);
      return response;
    }
    throw lastError || new Error("Internet Archive request failed.");
  }

  async function fetchJSON(url, maxBytesHint = 4 * 1024 * 1024) {
    const response = await fetchDirect(url, { maxBytesHint, responseClass: "json" });
    if (typeof response.json === "function") {
      try {
        return await response.json();
      } catch (_) {
        // Fall through to the defensive body parser.
      }
    }
    try {
      return JSON.parse(await responseText(response));
    } catch (_) {
      throw new Error("Internet Archive returned invalid JSON.");
    }
  }

  function flagIsTrue(value) {
    if (value === true || value === 1) return true;
    return ["true", "1", "yes"].includes(String(value || "").toLowerCase());
  }

  // ---- content gate -------------------------------------------------------

  function hasAdultTitle(title) {
    return String(title || "").toLowerCase().split(/[^\p{L}\p{N}]+/u).some((word) => ADULT_TITLE_WORDS.has(word));
  }

  function hasAdultText(text) {
    const lower = String(text || "").toLowerCase();
    if (!lower) return false;
    if (ADULT_SUBSTRINGS.some((term) => lower.includes(term))) return true;
    if (ADULT_PHRASES.some((pattern) => pattern.test(lower))) return true;
    const words = lower.split(/[^\p{L}\p{N}]+/u);
    return words.some((word) => ADULT_WORDS.has(word));
  }

  function isSystemCollection(id) {
    return id === "texts" || id === "magazine_packs" || id === "magazine_clippings" || id.startsWith("fav-")
      || ALL_COLLECTIONS.includes(id);
  }

  // Returns "ok" or a short reason the record is hidden. Fail-closed: a record
  // is only "ok" when it is plainly in scope, open, and carries enough
  // metadata to be checked.
  function classify(record) {
    const metadata = record && record.metadata ? record.metadata : record;
    if (!metadata || typeof metadata !== "object") return "unclassifiable";
    if (String(metadata.mediatype || "").toLowerCase() !== "texts") return "not-text";
    if (flagIsTrue(record && record.is_dark)) return "dark";
    if (flagIsTrue(metadata["access-restricted-item"]) || flagIsTrue(metadata.accessRestrictedItem)) return "access-restricted";
    if (flagIsTrue(metadata.private) || flagIsTrue(metadata.noindex)) return "private";
    const collections = normalizedList(metadata.collection);
    if (!collections.length) return "unclassifiable";
    if (!collections.some((id) => ALL_COLLECTIONS.includes(id))) return "out-of-scope";
    if (collections.some((id) => DENIED_COLLECTIONS.includes(id))) return "adult-collection";
    if (collections.some((id) => LOGIN_COLLECTIONS.includes(id))) return "login-required";
    if (collections.some((id) => !id.startsWith("fav-") && ADULT_COLLECTION_PATTERN.test(id))) return "adult-collection";
    const title = String(firstValue(metadata.title) || "").trim();
    if (!title) return "unclassifiable";
    const subjects = stringList(metadata.subject).concat(stringList(metadata.keywords));
    const description = stripHTML(metadata.description);
    const classifiers = collections.filter((id) => !isSystemCollection(id));
    if (!subjects.length && !description && !classifiers.length) return "unclassifiable";
    const haystack = [title, stringList(metadata.creator).join(" "), subjects.join(" "), description, collections.filter((id) => !id.startsWith("fav-")).join(" ")].join(" \n ");
    if (hasAdultText(haystack) || hasAdultTitle(title)) return "adult-text";
    if (hasAdultText(String(metadata.identifier || ""))) return "adult-text";
    return "ok";
  }

  function normalizeIdentifier(value) {
    const input = String(value || "").trim();
    const URLMatch = input.match(/^https:\/\/(?:www\.)?archive\.org\/(?:details|metadata|download)\/([^/?#]+)/i);
    const identifier = URLMatch ? decodeURIComponent(URLMatch[1]) : input;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(identifier)) throw new Error("Invalid Internet Archive identifier.");
    return identifier;
  }

  function encodedFileName(value) {
    return String(value).split("/").map((part) => encodeURIComponent(part)).join("/");
  }

  function downloadURL(identifier, fileName) {
    return `${BASE_URL}/download/${encodeURIComponent(identifier)}/${encodedFileName(fileName)}`;
  }

  function publicFile(file) {
    return Boolean(file && file.name && !flagIsTrue(file.private)
      && !flagIsTrue(file["access-restricted-item"])
      && !flagIsTrue(file.restricted)
      && !flagIsTrue(file.encrypted)
      && !flagIsTrue(file.old_version));
  }

  function usablePublicationFile(file) {
    if (!publicFile(file)) return false;
    const size = Number(file.size || 0);
    if (!Number.isFinite(size) || size < 1024) return false;
    const name = String(file.name || "").toLowerCase();
    const formats = normalizedList(file.format);
    if (formats.some((format) => /lcp|encrypted|protected/.test(format))) return false;
    if (name.endsWith(".epub")) return formats.some((format) => format.includes("epub"));
    if (name.endsWith(".pdf")) return !formats.length || formats.some((format) => format.includes("pdf"));
    return false;
  }

  function recordFormats(record) {
    return normalizedList(record && record.format);
  }

  function supportsMode(item) {
    return recordFormats(item).some((format) => (
      format === "epub" || format.includes("pdf")
    ) && !/lcp|encrypted|protected/.test(format));
  }

  async function metadataFor(identifier) {
    const id = normalizeIdentifier(identifier);
    if (metadataCache.has(id)) return metadataCache.get(id);
    const record = await fetchJSON(`${BASE_URL}/metadata/${encodeURIComponent(id)}?extended_err=1`, 12 * 1024 * 1024);
    if (!record || record.error || !record.metadata) throw new Error(`Internet Archive metadata is unavailable for ${id}.`);
    const verdict = classify(record);
    if (verdict !== "ok") throw new Error(`Internet Archive item is hidden by the magazine content filter (${verdict}).`);
    if (metadataCache.size >= 12) metadataCache.delete(metadataCache.keys().next().value);
    metadataCache.set(id, record);
    return record;
  }

  // ---- search -------------------------------------------------------------

  function luceneList(values) {
    return `(${values.map((value) => (/^[A-Za-z0-9_]+$/.test(value) ? value : `"${value}"`)).join(" OR ")})`;
  }

  function queryTokens(query) {
    return String(query || "").normalize("NFKC").split(/[^\p{L}\p{N}]+/u)
      .filter((token) => token && !/^(?:and|or|not|to)$/i.test(token)).slice(0, 8);
  }

  function searchClause(scope, query) {
    const collections = scope ? [scope.collection] : ALL_COLLECTIONS;
    const formats = '(format:EPUB OR format:PDF OR format:"Text PDF" OR format:"Image Container PDF")';
    const exclusions = [
      "-access-restricted-item:true",
      `-collection:${luceneList(DENIED_COLLECTIONS.concat(LOGIN_COLLECTIONS, BUNDLE_COLLECTIONS))}`,
      "-title:(porn OR erotic OR nude OR sex OR sexy OR adult OR playboy OR penthouse OR hustler OR hentai OR xxx OR nsfw)",
      "-subject:(porn OR erotic OR nude OR sex OR sexy OR adult OR playboy OR penthouse OR hustler OR hentai OR xxx OR nsfw)",
    ].join(" AND ");
    let clause = `collection:${luceneList(collections)} AND mediatype:texts AND ${exclusions} AND ${formats}`;
    const tokens = queryTokens(query);
    if (tokens.length) {
      const all = tokens.join(" AND ");
      const phrase = tokens.join(" ");
      clause += ` AND (title:(${all}) OR creator:"${phrase}" OR subject:"${phrase}")`;
    }
    return clause;
  }

  function advancedSearchURL(scope, query, page, sort) {
    const currentPage = Math.max(1, Number(page) || 1);
    const params = [["q", searchClause(scope, query)]];
    ["identifier", "title", "description", "creator", "subject", "collection", "mediatype", "format", "language", "date", "downloads", "access-restricted-item"].forEach((field) => params.push(["fl[]", field]));
    params.push(["rows", String(SEARCH_ROWS)], ["page", String(currentPage)], ["output", "json"], ["sort[]", sort]);
    return `${BASE_URL}/advancedsearch.php?${params.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join("&")}`;
  }

  function searchItem(item) {
    if (!item || classify(item) !== "ok" || !supportsMode(item)) return null;
    const identifier = String(item.identifier || "");
    const title = String(firstValue(item.title) || "").trim();
    if (!identifier || !title) return null;
    const href = `${BASE_URL}/details/${encodeURIComponent(identifier)}`;
    return { id: identifier, href, url: href, title, image: `${BASE_URL}/services/img/${encodeURIComponent(identifier)}`, description: stripHTML(item.description).slice(0, 600), author: stringList(item.creator).join(", "), genres: stringList(item.subject).slice(0, 20), status: "Completed" };
  }

  async function runSearch(scope, query, page, sort) {
    const payload = await fetchJSON(advancedSearchURL(scope, query, page, sort));
    const response = payload && payload.response ? payload.response : null;
    if (!response || !Array.isArray(response.docs)) throw new Error("Internet Archive search returned an unexpected response.");
    const documents = response.docs;
    const items = documents.map(searchItem).filter(Boolean);
    const start = Number(response.start) || 0;
    const total = Number(response.numFound) || 0;
    return { items, hasMore: items.length > 0 && start + documents.length < total };
  }

  async function searchResults(query, page = 1) {
    return runSearch(null, query, page, "downloads desc");
  }

  // ---- details / resources ------------------------------------------------

  async function extractDetails(id) {
    const identifier = normalizeIdentifier(id);
    const record = await metadataFor(identifier);
    const metadata = record.metadata;
    const href = `${BASE_URL}/details/${encodeURIComponent(identifier)}`;
    return { id: identifier, href, url: href, title: String(firstValue(metadata.title) || identifier), description: stripHTML(metadata.description), image: `${BASE_URL}/services/img/${encodeURIComponent(identifier)}`, author: stringList(metadata.creator).join(", "), authors: stringList(metadata.creator), genres: stringList(metadata.subject).slice(0, 50), status: "Completed", date: String(firstValue(metadata.date) || "") };
  }

  function publicationFiles(record) {
    return (Array.isArray(record.files) ? record.files : [])
      .filter(usablePublicationFile)
      .map((file) => {
        const formatName = String(firstValue(file.format) || "").toLowerCase();
        const name = String(file.name || "");
        const format = name.toLowerCase().endsWith(".epub") ? "epub" : "pdf";
        // EPUB first (reflowable), then searchable PDFs, then image-only PDFs.
        const rank = format === "epub" ? 0
          : (formatName.includes("text") ? 1 : (formatName === "pdf" ? 2 : 3));
        const depth = name.split("/").length - 1;
        return { file, format, rank, depth };
      })
      .sort((left, right) => left.depth - right.depth || left.rank - right.rank || String(left.file.name).length - String(right.file.name).length || String(left.file.name).localeCompare(String(right.file.name)));
  }

  async function extractResources(id) {
    const identifier = normalizeIdentifier(id);
    const record = await metadataFor(identifier);
    // Multi-issue items keep their files in sub-folders; cap what we return.
    return publicationFiles(record).slice(0, MAX_RESOURCES).map(({ file, format }) => ({
      format,
      url: downloadURL(identifier, file.name),
      fileName: String(file.name),
      size: Number(file.size || 0) || null,
      headers: { Referer: `${BASE_URL}/details/${encodeURIComponent(identifier)}` },
    }));
  }

  // ---- discovery ----------------------------------------------------------

  const FEEDS = [
    { id: "magazine-rack-popular", scope: "magazine-rack", sort: "downloads desc", title: "Magazine Rack: most downloaded" },
    { id: "magazine-rack-latest", scope: "magazine-rack", sort: "publicdate desc", title: "Magazine Rack: recently added" },
    { id: "computer-magazines-popular", scope: "computer-magazines", sort: "downloads desc", title: "Computer Magazines: most downloaded" },
    { id: "computer-magazines-latest", scope: "computer-magazines", sort: "publicdate desc", title: "Computer Magazines: recently added" },
  ];

  async function discoveryHome() {
    const results = await Promise.all(FEEDS.map((feed) => runSearch(SCOPES[feed.scope], "", 1, feed.sort)));
    const sections = FEEDS.map((feed, index) => ({ id: feed.id, title: feed.title, items: results[index].items }));
    if (!sections.some((section) => section.items.length)) throw new Error("Internet Archive returned no magazines.");
    return { sections };
  }

  async function discoveryFeed(feedID, page = 1) {
    const wanted = String(feedID || "").toLowerCase();
    const feed = FEEDS.find((entry) => entry.id === wanted)
      || FEEDS.find((entry) => entry.id === `magazine-rack-${wanted}`)
      || FEEDS[0];
    return runSearch(SCOPES[feed.scope], "", page, feed.sort);
  }

  const handlers = { searchResults, extractDetails, extractResources, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
