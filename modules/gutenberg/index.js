"use strict";

(() => {
  const BASE_URL = "https://www.gutenberg.org";
  const PAGE_SIZE = 25;
  const HEADERS = { Accept: "application/atom+xml,application/xml;q=0.9,*/*;q=0.5" };
  // Project Gutenberg asks automated clients to stay gentle: one request per
  // second at most, and only the OPDS feeds / cache files, never item pages.
  const MIN_REQUEST_SPACING = 1000;
  const RETRYABLE_STATUS = new Set([408, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 2;
  const DETAIL_TTL = 5 * 60 * 1000;
  const BLOCKLIST_TTL = 6 * 60 * 60 * 1000;
  const BLOCKLIST_BUDGET = 10_000;
  const BLOCKLIST_MAX_PAGES = 24;

  // The search feed marks each entry's media type with a small inline icon.
  // Only the book icon is accepted; audio, music, images and anything new are
  // dropped (fail closed). Hashes are FNV-1a over the base64 payload.
  const BOOK_ICON_HASH = "62a24897";
  const NON_BOOK_ICON_HASHES = new Set(["ad8d4e3b"]);

  // Adult / sexualised material is excluded everywhere (search, listings,
  // details, resources). Gutenberg's own "Category: Sexuality & Erotica"
  // shelf and the erotica subject headings feed a list-level blocklist; the
  // authoritative gate is the per-book catalogue record (details/resources).
  const ADULT_SOURCES = [
    { path: "/ebooks/bookshelf/703.opds", primary: true }, // Category: Sexuality & Erotica
    { path: "/ebooks/bookshelf/33.opds", primary: true }, // Erotic Fiction
    { path: "/ebooks/subject/3535.opds" }, // Erotic fiction
    { path: "/ebooks/subject/10417.opds" }, // Pornography
    { path: "/ebooks/subject/6427.opds" }, // Erotic literature
  ];
  // Catalogue subjects and titles are refused when they name explicit
  // material. Broad topics (gender studies, "sex role", prostitution as a
  // social subject) are deliberately not matched, or the classics would go.
  const ADULT_PATTERN = /\b(?:erotic\w*|pornograph\w*|obscen\w*|bawdy|brothel\w*|bordello|incest\w*|rape[sd]?|fetish\w*|sadis[tm]\w*|masochis\w*|masturbat\w*|nymphomani\w*|bdsm|kama\s*sutra|lewd\w*|smut\w*|sexual\s+(?:dominance|abuse|intercourse|perversion\w*|behaviou?r|practices|relations|life)|sex\s+(?:instruction|crimes?|offen[cs]es|customs|manuals?))\b/i;
  const ADULT_SUBJECT_EXACT = /^(?:sex(?:\s*\(psychology\))?|sex-attraction|sexual\s+ethics|sexual\s+health|sex\s+in\s+literature)$/i;
  const ADULT_SHELF_PATTERN = /\b(?:erotic\w*|pornograph\w*|sexuality\s*&\s*erotica)\b/i;

  const detailCache = new Map();
  const blocked = { ids: new Set(), done: new Set(), loadedAt: 0, primaryDone: false };
  let lastRequestAt = 0;
  let queue = Promise.resolve();

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"' };
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_, decimal) => String.fromCodePoint(parseInt(decimal, 10)))
      .replace(/&([a-z]+);/gi, (match, name) => named[name.toLowerCase()] || match);
  }

  function clean(value) {
    return decodeEntities(String(value || "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
  }

  function strictEncode(value) {
    return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  function fnv1a(value) {
    let hash = 0x811c9dc5;
    const text = String(value);
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, "0");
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

  // Serialise every request and keep them at least one second apart.
  function throttled(task) {
    const run = queue.then(async () => {
      const wait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
      if (wait > 0) await sleep(wait);
      lastRequestAt = Date.now();
      return task();
    });
    queue = run.catch(() => {});
    return run;
  }

  async function fetchFeed(path) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error("Project Gutenberg requires the fetchv2 bridge.");
    const url = `${BASE_URL}${path}`;
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      let response = null;
      try {
        response = await throttled(() => globalThis.fetchv2(
          url,
          HEADERS,
          "GET",
          null,
          { followRedirects: true, maxBytesHint: 2 * 1024 * 1024, responseClass: "text" },
        ));
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        continue;
      }
      const status = Number(response && response.status);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        if (status === 403 || status === 429) {
          throw new Error(`Project Gutenberg refused the request (HTTP ${status}); it limits automated access, so try again later.`);
        }
        lastError = new Error(`Project Gutenberg request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) throw new Error("Project Gutenberg response was dropped by the size policy.");
      const finalUrl = String((response && response.finalUrl) || url);
      if (!/^https:\/\/(?:www\.)?gutenberg\.org\//i.test(finalUrl)) throw new Error("Project Gutenberg redirected to an unexpected host.");
      const body = await responseText(response);
      if (!/<feed[\s>]/.test(body)) throw new Error("Project Gutenberg returned a page that is not an OPDS feed.");
      return body;
    }
    throw lastError || new Error("Project Gutenberg request failed.");
  }

  function feedEntries(xml) {
    return Array.from(String(xml).matchAll(/<entry>([\s\S]*?)<\/entry>/g), (match) => match[1]);
  }

  function tagText(xml, name) {
    const match = String(xml).match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`));
    return match ? clean(match[1]) : "";
  }

  function linkAttrs(xml) {
    return Array.from(String(xml).matchAll(/<link\s+([^>]*?)\/?>/g), (match) => {
      const attrs = {};
      for (const pair of match[1].matchAll(/([\w:-]+)="([^"]*)"/g)) attrs[pair[1]] = decodeEntities(pair[2]);
      return attrs;
    });
  }

  function hasNextPage(xml) {
    return linkAttrs(String(xml).split("<entry>")[0]).some((link) => link.rel === "next");
  }

  function normalizeBookID(value) {
    const input = String(value == null ? "" : value).trim();
    const match = input.match(/^(?:gutenberg:|https:\/\/(?:www\.)?gutenberg\.org\/(?:ebooks|cache\/epub)\/)?(\d{1,7})(?:\.opds|\.epub\S*|\/.*)?$/i);
    if (!match) throw new Error("Invalid Project Gutenberg ebook identifier.");
    return String(parseInt(match[1], 10));
  }

  function coverURL(id, size) {
    return `${BASE_URL}/cache/epub/${id}/pg${id}.cover.${size}.jpg`;
  }

  function isAdultText(...values) {
    return values.some((value) => ADULT_PATTERN.test(String(value || "")));
  }

  // ---- list-level adult blocklist -----------------------------------------

  async function loadBlocklist(deadline) {
    if (blocked.loadedAt && Date.now() - blocked.loadedAt > BLOCKLIST_TTL) {
      blocked.ids.clear();
      blocked.done.clear();
      blocked.primaryDone = false;
      blocked.loadedAt = 0;
    }
    let pages = 0;
    sources: for (const source of ADULT_SOURCES) {
      let start = 1;
      while (!blocked.done.has(source.path)) {
        const primaryPending = Boolean(source.primary);
        if (!primaryPending && Date.now() > deadline) break sources;
        if (pages >= BLOCKLIST_MAX_PAGES && !primaryPending) break sources;
        const xml = await fetchFeed(`${source.path}?start_index=${start}`);
        pages += 1;
        const found = feedEntries(xml)
          .map((entry) => (tagText(entry, "id").match(/\/ebooks\/(\d+)\.opds$/) || [])[1])
          .filter(Boolean);
        found.forEach((id) => blocked.ids.add(id));
        if (hasNextPage(xml) && found.length) {
          start += PAGE_SIZE;
          if (pages > 40) throw new Error("Project Gutenberg adult filter list is unexpectedly long.");
        } else {
          blocked.done.add(source.path);
          break;
        }
      }
    }
    blocked.primaryDone = ADULT_SOURCES.filter((source) => source.primary).every((source) => blocked.done.has(source.path));
    if (!blocked.loadedAt && blocked.primaryDone) blocked.loadedAt = Date.now();
  }

  async function ensureBlocklist() {
    await loadBlocklist(Date.now() + BLOCKLIST_BUDGET);
    if (!blocked.primaryDone || blocked.ids.size === 0) {
      throw new Error("Project Gutenberg adult-content filter could not be loaded; refusing to list books.");
    }
  }

  // ---- list parsing ---------------------------------------------------------

  function parseListEntry(entry) {
    const id = (tagText(entry, "id").match(/\/ebooks\/(\d+)\.opds$/) || [])[1];
    if (!id) return { skip: "nav" };
    const thumbnail = linkAttrs(entry).find((link) => link.rel === "http://opds-spec.org/image/thumbnail");
    const payload = thumbnail && /^data:image\/png;base64,/.test(thumbnail.href || "")
      ? thumbnail.href.slice(thumbnail.href.indexOf(",") + 1)
      : "";
    const hash = payload ? fnv1a(payload) : "";
    if (hash !== BOOK_ICON_HASH) return { skip: !hash || NON_BOOK_ICON_HASHES.has(hash) ? "known-nonbook" : "unrecognised" };
    const title = clean(tagText(entry, "title"));
    if (!title) return { skip: "nav" };
    const author = clean(tagText(entry, "content"));
    return {
      item: {
        id,
        href: `${BASE_URL}/ebooks/${id}`,
        url: `${BASE_URL}/ebooks/${id}`,
        title,
        image: coverURL(id, "small"),
        author,
        genres: [],
        status: "Completed",
      },
    };
  }

  async function listFeed(path, query) {
    await ensureBlocklist();
    const xml = await fetchFeed(path);
    const items = [];
    let unrecognised = 0;
    const seen = new Set();
    for (const entry of feedEntries(xml)) {
      const parsed = parseListEntry(entry);
      if (parsed.skip === "unrecognised") unrecognised += 1;
      const item = parsed.item;
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      if (blocked.ids.has(item.id) || isAdultText(item.title)) continue;
      items.push(item);
    }
    if (!items.length && unrecognised > 0) {
      throw new Error("Project Gutenberg list format changed (unrecognised media icons); refusing to guess.");
    }
    void query;
    return { items, hasMore: hasNextPage(xml) };
  }

  function queryText(query) {
    const raw = query && typeof query === "object" ? query.text : query;
    return String(raw == null ? "" : raw).replace(/\s+/g, " ").trim().slice(0, 200);
  }

  function feedPath(text, sortOrder, page) {
    const start = (Math.max(1, Number(page) || 1) - 1) * PAGE_SIZE + 1;
    const parts = [];
    if (text) parts.push(`query=${strictEncode(text)}`);
    else parts.push(`sort_order=${sortOrder}`);
    parts.push(`start_index=${start}`);
    return `/ebooks/search.opds/?${parts.join("&")}`;
  }

  async function searchResults(query, page = 1) {
    const text = queryText(query);
    return listFeed(feedPath(text, "downloads", page), text);
  }

  // ---- details / resources --------------------------------------------------

  const EPUB_VARIANTS = [
    { key: "epub3.images", file: (id) => `pg${id}-images-3.epub`, label: "EPUB3 with images" },
    { key: "epub.images", file: (id) => `pg${id}-images.epub`, label: "EPUB with images" },
    { key: "epub.noimages", file: (id) => `pg${id}.epub`, label: "EPUB without images" },
  ];

  function parseBook(id, xml) {
    const entries = feedEntries(xml);
    const entry = entries.find((candidate) => /<content type="xhtml">/.test(candidate));
    if (!entry) throw new Error(`Project Gutenberg has no catalogue record for ebook ${id}.`);
    const content = (entry.match(/<content type="xhtml">([\s\S]*?)<\/content>/) || [])[1] || "";
    const recordID = (content.match(/<p>EBook No\.:\s*(\d+)<\/p>/) || [])[1];
    if (recordID && recordID !== id) throw new Error(`Project Gutenberg record mismatch for ebook ${id}.`);
    const category = clean((content.match(/<p>Category:\s*([^<]*)<\/p>/) || [])[1]);
    const title = tagText(entry, "title");
    if (!title) throw new Error(`Project Gutenberg record for ebook ${id} has no title.`);
    const authors = Array.from(entry.matchAll(/<author>\s*<name>([\s\S]*?)<\/name>/g), (match) => clean(match[1])).filter(Boolean);
    const subjects = Array.from(entry.matchAll(/<category\s+scheme="http:\/\/purl\.org\/dc\/terms\/LCSH"\s+term="([^"]*)"/g), (match) => decodeEntities(match[1]).trim()).filter(Boolean);
    const links = entries.flatMap((candidate) => linkAttrs(candidate));
    const shelves = links
      .filter((link) => /^\/ebooks\/bookshelf\/\d+\.opds$/.test(link.href || ""))
      .map((link) => ({ id: (link.href.match(/(\d+)\.opds$/) || [])[1], title: clean(String(link.title || "").replace(/^In\s+/, "").replace(/…$/, "")) }));
    const summary = clean((content.match(/<p>\s*Summary:\s*([\s\S]*?)<\/p>/) || [])[1]).replace(/\s*\(This is an automatically generated summary\.\)\s*$/, "");
    const language = tagText(entry, "dcterms:language");
    const rights = tagText(entry, "rights");

    const reasons = [];
    if (blocked.ids.has(id)) reasons.push("listed on an adult shelf");
    if (shelves.some((shelf) => shelf.id === "703" || shelf.id === "33" || ADULT_SHELF_PATTERN.test(shelf.title))) reasons.push("adult category");
    if (subjects.some((subject) => isAdultText(subject) || ADULT_SUBJECT_EXACT.test(subject))) reasons.push("adult subject");
    if (isAdultText(title)) reasons.push("adult title");
    if (reasons.length) {
      throw new Error(`Project Gutenberg ebook ${id} is not available in this module (adult content is excluded: ${reasons[0]}).`);
    }
    if (!/^text$/i.test(category)) throw new Error(`Project Gutenberg ebook ${id} is not a text book (${category || "unknown category"}).`);

    const found = new Map();
    for (const link of links) {
      if (link.rel !== "http://opds-spec.org/acquisition" || link.type !== "application/epub+zip") continue;
      const match = String(link.href || "").match(/^https:\/\/www\.gutenberg\.org\/ebooks\/(\d+)\.(epub3\.images|epub\.images|epub\.noimages)$/);
      if (!match || match[1] !== id) continue;
      found.set(match[2], Number(link.length) || null);
    }
    const resources = [];
    const withImages = EPUB_VARIANTS.find((variant) => variant.key !== "epub.noimages" && found.has(variant.key));
    const noImages = EPUB_VARIANTS.find((variant) => variant.key === "epub.noimages" && found.has(variant.key));
    for (const variant of [withImages, noImages]) {
      if (!variant) continue;
      resources.push({
        format: "epub",
        url: `${BASE_URL}/cache/epub/${id}/${variant.file(id)}`,
        fileName: variant.file(id),
        size: found.get(variant.key),
        label: variant.label,
      });
    }
    if (!resources.length) throw new Error(`Project Gutenberg ebook ${id} offers no EPUB file.`);

    const details = {
      id,
      href: `${BASE_URL}/ebooks/${id}`,
      url: `${BASE_URL}/ebooks/${id}`,
      title,
      description: summary,
      image: coverURL(id, "medium"),
      author: authors.join(", "),
      authors,
      genres: subjects.slice(0, 20),
      status: "Completed",
      language: language || "",
      rights,
    };
    return { details, resources };
  }

  async function bookRecord(rawID) {
    const id = normalizeBookID(rawID);
    const cached = detailCache.get(id);
    if (cached && Date.now() - cached.at < DETAIL_TTL) return cached.book;
    if (blocked.ids.has(id)) throw new Error(`Project Gutenberg ebook ${id} is not available in this module (adult content is excluded: listed on an adult shelf).`);
    const book = parseBook(id, await fetchFeed(`/ebooks/${id}.opds`));
    if (detailCache.size >= 24) detailCache.delete(detailCache.keys().next().value);
    detailCache.set(id, { at: Date.now(), book });
    return book;
  }

  async function extractDetails(id) {
    return (await bookRecord(id)).details;
  }

  async function extractResources(id) {
    return (await bookRecord(id)).resources.map((resource) => ({ ...resource }));
  }

  // ---- discovery ------------------------------------------------------------

  async function discoveryHome() {
    const popular = await listFeed(feedPath("", "downloads", 1), "");
    const latest = await listFeed(feedPath("", "release_date", 1), "");
    return {
      sections: [
        { id: "popular", title: "Popular on Project Gutenberg", items: popular.items },
        { id: "latest", title: "Newly released", items: latest.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const latest = String(feedID || "").toLowerCase() === "latest";
    return listFeed(feedPath("", latest ? "release_date" : "downloads", page), "");
  }

  const handlers = { searchResults, extractDetails, extractResources, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
