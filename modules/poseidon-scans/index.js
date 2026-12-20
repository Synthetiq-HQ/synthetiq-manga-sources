"use strict";

(() => {
  const BASE_URL = "https://poseidon-scans.net";
  const LANGUAGE = "fr";
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 2;
  const OPTIMIZED_IMAGE_WIDTH = 1200;
  const OPTIMIZED_IMAGE_QUALITY = 75;
  const PAGE_BYTES = 16 * 1024 * 1024;
  const FEED_RESOLVE_LIMIT = 12;

  // Adult / sexualised titles are excluded everywhere (search, feeds, details,
  // chapters, images). Listings (search/popular/latest) carry only category
  // ids, so ids are mapped to names through this snapshot (refreshed from the
  // public /series page when an unknown id appears). A title with an unknown
  // or blocked category is hidden; details additionally require the site's
  // own isExplicit === false flag and no "mature content" marker.
  const CATEGORY_NAMES = {
    "5d80cb29-f930-4ec2-88d3-17fb804bc71e": "Action",
    "c2172ec3-d102-449c-84ec-d02467c331ff": "Combat",
    "3b25da3b-5e21-4ec1-86d1-89c2a108908d": "Fantaisie",
    "ae9bed07-cfeb-42eb-a57f-e939c6d79b79": "Magie",
    "a9cc1d0b-8a77-4da1-8cdc-67adc185a428": "Réincarnation",
    "4e345c80-c407-4388-a707-3d59c2a07369": "Tragique",
    "53abbd9a-a800-4d08-86ff-6004ef6f52c7": "Systeme",
    "5d99a1ae-24d1-4192-80a2-3322866f76b2": "Système",
    "d9a8dd7a-cda1-4f82-b0e4-2ef5aea6b08d": "Surnaturel",
    "b31cbf9c-0229-4057-af7a-e1e411579334": "Super pouvoirs",
    "0ff8ac29-06f1-4e06-bcef-259f122382b1": "Science-Fiction",
    "90e6bdbe-f3e5-4bdc-b94f-f7cedb26f5c8": "Fantastique",
    "488d772c-3067-4dbf-ad2b-a6d991e64ec0": "Comédie",
    "ba149351-6c75-46c6-8f0f-703eac053356": "Aventure",
    "d4c43642-7d18-449d-94d1-95dcb8b4934b": "Murim",
    "04bd65f7-e6a1-4137-b74b-eae6052b7c4a": "Psychologique",
    "3ccbe0e7-1c52-462c-93b8-738297858630": "Horreur",
    "a26b9f9e-3175-4167-a24e-1a76391dde01": "Drama",
    "c1dd6879-f419-40ba-bd4e-64915272d9da": "Amour",
    "2fada4d8-e1ee-4e5b-872e-0c206a6eab9c": "Vie scolaire",
    "16b0d398-0edc-4163-b2b2-87fb3652d511": "Romance",
    "660ec215-e216-4576-b583-43f8693e676e": "Harem",
    "fd963b1e-1c17-4c20-9da0-c4a8279448a8": "Arts Martiaux",
    "90c81e46-a7b5-4b76-964f-653d3e808d2f": "Cultivation",
    "79342741-5224-440d-89c1-47c01c0b9c5d": "Vengeance",
    "30dd66e5-1185-4b3e-b738-d5bea025e96c": "Isekai",
    "6d29c2ce-5ba2-4e75-a4b5-0677f460336f": "Portail/Donjon",
    "9db5f51e-acd7-423b-8333-989485c66506": "Survie",
    "b768c8d7-72b9-45ac-a7b2-67590e8c9406": "Académie",
    "d45b5b07-9df3-4680-8830-de27b4e0c915": "Shojo",
    "2740ed55-f206-44f0-b202-567e44c78bfe": "Régression",
    "400d4a43-ac8c-4af2-80ff-78113f4d6f30": "Tour",
    "edf6da6a-026c-4d88-afa5-2256a42c0533": "Necromancer",
    "758358d8-6d51-49e4-bcc8-030359eea930": "Tranche de vie",
    "3e814835-ce8a-4930-9ee6-450809813cec": "Ecchi",
    "04951f5f-27c2-4059-bfc5-88f5936b8db7": "Noblesse",
    "6ec005c1-73b4-49dd-8589-48fc3788755e": "Regression",
    "d0219f37-4b3a-4398-a372-1ae2bc4f684e": "Jeux vidéos",
    "3d7ee670-a373-4409-985a-bb0800c0c2a0": "Détective",
  };
  const BLOCKED_CATEGORY = /(^|[^a-z0-9])(ecchi|harem|hentai|adult|adulte|adultes|mature|smut|erotic|erotique|sex|sexe|sexuel|sexual|nsfw|porn|porno|lemon|18)([^a-z0-9]|$)/;
  const BLOCKED_TEXT = /contenu\s+(mature|adulte|explicite|sexuel)|mature\s+content|adult\s+content|\b18\s*\+|\bnsfw\b|\bhentai\b|\bpornograph/i;
  // Titles whose adult marker is only visible on the series page (listings
  // carry no description), confirmed during review. Details still re-check.
  const HIDDEN_SLUGS = new Set(["surveillance-du-fils-de-lamie-de-maman"]);
  const categoryNames = new Map(Object.entries(CATEGORY_NAMES));
  const listingVerdicts = new Map();
  const seriesCache = new Map();
  let categoryRefreshAt = 0;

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

  function normalizeName(value) {
    return String(value || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .trim();
  }

  function isBlockedCategoryName(name) {
    return BLOCKED_CATEGORY.test(normalizeName(name));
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
    if (typeof globalThis.fetchv2 !== "function") {
      throw new Error("Poseidon Scans requires the fetchv2 bridge.");
    }
    const requestedAttempts = Number(options.maxAttempts);
    const attempts = Number.isFinite(requestedAttempts)
      ? Math.min(MAX_ATTEMPTS, Math.max(1, Math.floor(requestedAttempts)))
      : MAX_ATTEMPTS;
    let lastError = null;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (attempt > 1) await sleep(800);
      let response = null;
      try {
        response = await globalThis.fetchv2(
          url,
          {
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
            Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
            ...(options.headers || {}),
          },
          "GET",
          null,
          {
            followRedirects: true,
            maxBytesHint: options.maxBytesHint || 8 * 1024 * 1024,
            responseClass: options.responseClass || "html",
          },
        );
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        continue;
      }
      const status = Number(response && response.status);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        lastError = new Error("Poseidon Scans request failed with HTTP " + (status || "error") + ".");
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) {
        throw new Error("Poseidon Scans response was dropped: " + (response.dropReason || "size policy") + ".");
      }
      const body = await responseText(response);
      if (body) {
        if (/<title>\s*Just a moment/i.test(body) || /cf-chl-|challenge-platform|cf-turnstile/i.test(body.slice(0, 20000))) {
          throw new Error("Poseidon Scans served a bot-check page; this source cannot be read without a browser.");
        }
        return { body, finalUrl: response.finalUrl || url };
      }
      lastError = new Error("Poseidon Scans returned an empty response.");
    }
    throw lastError || new Error("Poseidon Scans request failed.");
  }

  // Strict RFC 3986 percent-encoding (encodeURIComponent leaves !'()* alone).
  function encodeStrict(value) {
    return encodeURIComponent(String(value)).replace(/[!'()*]/g, (char) => "%" + char.charCodeAt(0).toString(16).toUpperCase());
  }

  function absoluteURL(raw) {
    const input = String(raw || "").trim().replace(/&amp;/g, "&");
    if (!input) return "";
    if (input.startsWith("https://")) return input.split("#")[0];
    if (input.startsWith("//")) return ("https:" + input).split("#")[0];
    if (input.startsWith("/")) return (BASE_URL + input).split("#")[0];
    return (BASE_URL + "/" + input).split("#")[0];
  }

  function readerImageURL(raw) {
    const original = absoluteURL(raw);
    if (!original) return "";
    if (!/^https:\/\/poseidon-scans\.net\//i.test(original)) {
      throw new Error("Poseidon Scans returned an image on an unexpected host.");
    }
    // Some source scans exceed the downloader's per-image ceiling; the site's
    // public Next image route returns a bounded, cacheable rendition.
    if (original.startsWith(BASE_URL + "/_next/image?")) return original;
    return BASE_URL + "/_next/image?url=" + encodeStrict(original) + "&w=" + OPTIMIZED_IMAGE_WIDTH + "&q=" + OPTIMIZED_IMAGE_QUALITY;
  }

  function flightObject(text, key, open, close) {
    const needle = '"' + key + '":';
    let index = String(text || "").indexOf(needle);
    if (index < 0) return null;
    index += needle.length;
    while (index < text.length && /\s/.test(text[index])) index += 1;
    if (text[index] !== open) return null;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let cursor = index; cursor < text.length; cursor += 1) {
      const char = text[cursor];
      if (inString) {
        if (escaped) { escaped = false; continue; }
        if (char === "\\") { escaped = true; continue; }
        if (char === '"') inString = false;
        continue;
      }
      if (char === '"') { inString = true; continue; }
      if (char === open) depth += 1;
      else if (char === close) {
        depth -= 1;
        if (depth === 0) return text.slice(index, cursor + 1);
      }
    }
    return null;
  }

  // The site is a Next.js app: page data lives in self.__next_f.push([1,"..."])
  // flight chunks of the HTML (or directly in an RSC response body).
  function flightText(body) {
    const text = String(body || "");
    if (!/^\s*</.test(text)) return text;
    const pattern = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
    let output = "";
    let match;
    while ((match = pattern.exec(text)) !== null) {
      try { output += JSON.parse(match[1]); } catch (error) { /* skip malformed chunk */ }
    }
    return output;
  }

  function parseJSON(text) {
    try {
      return JSON.parse(text);
    } catch (error) {
      throw new Error("Poseidon Scans returned malformed data: " + (error && error.message ? error.message : "parse error"));
    }
  }

  function seriesSlug(url) {
    const match = String(url || "").trim().match(/\/serie\/([^/?#]+)/i);
    if (!match) throw new Error("Invalid Poseidon Scans series identifier.");
    let slug;
    try { slug = decodeURIComponent(match[1]); } catch (error) { slug = match[1]; }
    if (!slug || /[\s/\\?#]/.test(slug)) throw new Error("Invalid Poseidon Scans series identifier.");
    return slug;
  }

  function seriesURL(slug) {
    return BASE_URL + "/serie/" + encodeStrict(slug);
  }

  function formatChapterNumber(number) {
    return String(number).replace(/\.0+$/, "");
  }

  function chapterTitle(raw) {
    const base = raw.isVolume
      ? "Volume " + formatChapterNumber(raw.number)
      : "Chapitre " + formatChapterNumber(raw.number);
    const title = String(raw.title || "").trim();
    return title && !raw.isVolume ? base + " - " + title : base;
  }

  function normalizeDate(value) {
    if (typeof value === "number" && Number.isFinite(value)) {
      const date = new Date(value < 1e11 ? value * 1000 : value);
      return Number.isNaN(date.getTime()) ? null : date.toISOString();
    }
    const raw = String(value || "").replace(/^\$D/, "");
    if (!raw) return null;
    const date = new Date(raw);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }

  function coverURL(slug, coverImage) {
    const raw = String(coverImage || "").trim();
    if (/^https:\/\/poseidon-scans\.net\//i.test(raw)) return raw;
    // Covers resolve by series slug (file names differ for some series).
    return BASE_URL + "/api/covers/" + encodeStrict(slug) + ".webp";
  }

  function searchItem(manga) {
    const slug = String(manga.slug || "").trim();
    if (!slug) return null;
    const url = seriesURL(slug);
    return {
      id: url,
      href: url,
      url,
      title: decodeEntities(String(manga.title || "").trim()),
      image: coverURL(slug, manga.coverImage),
    };
  }

  async function refreshCategories() {
    if (Date.now() - categoryRefreshAt < 10 * 60 * 1000) return;
    categoryRefreshAt = Date.now();
    try {
      const result = await fetchDirect(BASE_URL + "/series", { maxAttempts: 1 });
      const pattern = /\\"span\\",\\"([0-9a-f-]{36})\\",\{[^}]*?\\"children\\":\\"([^"\\]+)\\"/g;
      let match;
      while ((match = pattern.exec(result.body)) !== null) categoryNames.set(match[1], match[2]);
    } catch (error) { /* unknown ids stay hidden (fail closed) */ }
  }

  // true = safe, false = hide. Unknown category ids fail closed.
  async function listingVerdict(manga) {
    if (HIDDEN_SLUGS.has(String(manga.slug || ""))) return false;
    const ids = (Array.isArray(manga.categories) ? manga.categories : [])
      .map((entry) => String(entry && (entry.categoryId || entry.id) || ""))
      .filter(Boolean);
    if (!ids.length) return false;
    if (ids.some((id) => !categoryNames.has(id))) await refreshCategories();
    for (const id of ids) {
      if (!categoryNames.has(id)) return false;
      if (isBlockedCategoryName(categoryNames.get(id))) return false;
    }
    const title = String(manga.title || "");
    return !BLOCKED_TEXT.test(title);
  }

  async function safeItems(mangas) {
    const items = [];
    for (const manga of mangas) {
      const slug = String(manga && manga.slug || "");
      if (!slug) continue;
      let verdict = listingVerdicts.get(slug);
      if (verdict === undefined) {
        verdict = await listingVerdict(manga);
        listingVerdicts.set(slug, verdict);
      }
      if (!verdict) continue;
      const item = searchItem(manga);
      if (item) items.push(item);
    }
    return items;
  }

  async function searchRequest(query, page) {
    const currentPage = Math.max(1, Number(page) || 1);
    const result = await fetchDirect(BASE_URL + "/api/search?q=" + encodeStrict(String(query || "").trim()) + "&page=" + currentPage, {
      headers: { Accept: "application/json" },
      responseClass: "json",
    });
    const data = parseJSON(result.body);
    if (!data || !Array.isArray(data.mangas)) throw new Error("Poseidon Scans search returned an unexpected response.");
    const pages = Math.max(1, Number(data.pages) || 1);
    return { items: await safeItems(data.mangas), page: currentPage, hasMore: currentPage < pages };
  }

  // The latest-chapters feed carries no categories; resolve each title through
  // the search API (cached) so the same fail-closed gate applies.
  async function latest(page) {
    const currentPage = Math.max(1, Number(page) || 1);
    const result = await fetchDirect(BASE_URL + "/api/manga/lastchapters?limit=" + FEED_RESOLVE_LIMIT + "&page=" + currentPage, {
      headers: { Accept: "application/json" },
      responseClass: "json",
    });
    const data = parseJSON(result.body);
    if (!data || !Array.isArray(data.data)) throw new Error("Poseidon Scans latest feed returned an unexpected response.");
    const resolved = [];
    for (const entry of data.data) {
      const slug = String(entry && entry.slug || "");
      if (!slug) continue;
      if (listingVerdicts.has(slug)) { resolved.push(listingVerdicts.get(slug) ? entry : null); continue; }
      let matched = null;
      try {
        const lookup = await fetchDirect(BASE_URL + "/api/search?q=" + encodeStrict(String(entry.title || "").trim()) + "&page=1", {
          headers: { Accept: "application/json" },
          responseClass: "json",
          maxAttempts: 1,
        });
        const found = parseJSON(lookup.body);
        matched = (Array.isArray(found.mangas) ? found.mangas : []).find((manga) => manga && manga.slug === slug) || null;
      } catch (error) { matched = null; }
      const verdict = matched ? await listingVerdict(matched) : false;
      listingVerdicts.set(slug, verdict);
      resolved.push(verdict ? entry : null);
    }
    const items = resolved.filter(Boolean).map(searchItem).filter(Boolean);
    return { items, page: currentPage, hasMore: data.data.length >= FEED_RESOLVE_LIMIT };
  }

  async function popular(page) {
    return searchRequest("", page);
  }

  async function loadSeries(slug) {
    const cached = seriesCache.get(slug);
    if (cached && Date.now() - cached.at < 120000) return cached.value;
    const result = await fetchDirect(seriesURL(slug), { maxBytesHint: PAGE_BYTES });
    const flight = flightText(result.body);
    const text = flightObject(flight, "manga", "{", "}");
    if (!text) throw new Error("Poseidon Scans series page did not include manga data.");
    const manga = parseJSON(text);
    if (!manga || String(manga.slug || "") !== slug) throw new Error("Poseidon Scans series page did not match the requested series.");
    seriesCache.set(slug, { at: Date.now(), value: manga });
    return manga;
  }

  function adultReason(manga) {
    if (manga.isExplicit !== false) return "site explicit flag";
    const categories = Array.isArray(manga.categories) ? manga.categories : [];
    if (!categories.length) return "no categories";
    for (const category of categories) {
      const name = String(category && category.name || "");
      if (!name || isBlockedCategoryName(name)) return "category " + (name || "unknown");
    }
    if (BLOCKED_TEXT.test(String(manga.description || "")) || BLOCKED_TEXT.test(String(manga.title || ""))) return "mature content marker";
    return "";
  }

  async function loadSafeSeries(slug) {
    const manga = await loadSeries(slug);
    const reason = adultReason(manga);
    if (reason) {
      throw new Error("Poseidon Scans title is not available in this module (adult/mature content is excluded: " + reason + ").");
    }
    return manga;
  }

  function parseDetails(manga) {
    const slug = String(manga.slug || "").trim();
    const url = seriesURL(slug);
    const statusFr = normalizeName(manga.status);
    const status =
      statusFr.includes("en cours") ? "Ongoing"
      : statusFr === "termine" || statusFr === "complet" ? "Completed"
      : statusFr.includes("pause") || statusFr.includes("hiatus") ? "Hiatus"
      : statusFr.includes("annul") || statusFr.includes("abandon") ? "Cancelled"
      : "Unknown";
    const authors = [];
    for (const field of [String(manga.author || ""), String(manga.artist || "")]) {
      const name = decodeEntities(field.trim());
      if (name && !authors.includes(name)) authors.push(name);
    }
    const genres = (Array.isArray(manga.categories) ? manga.categories : [])
      .map((category) => decodeEntities(String(category && category.name || "").trim()))
      .filter(Boolean);
    return {
      id: url,
      href: url,
      url,
      title: decodeEntities(String(manga.title || "").trim()),
      description: decodeEntities(String(manga.description || "").trim()),
      image: coverURL(slug, manga.coverImage),
      authors,
      author: authors.join(", "),
      genres,
      status,
    };
  }

  // Paid / early-access chapters are never served: premium chapters stay
  // hidden until the site's own premiumUntil date has passed.
  function chapterIsFree(raw) {
    if (!raw || raw.isPremium !== true) return true;
    const until = normalizeDate(raw.premiumUntil);
    if (!until) return false;
    return new Date(until).getTime() <= Date.now();
  }

  function parseChapters(manga) {
    const slug = String(manga.slug || "");
    const chapters = Array.isArray(manga.chapters) ? manga.chapters : [];
    const output = [];
    const seen = new Set();
    for (const raw of chapters) {
      const number = Number(raw && raw.number);
      if (!Number.isFinite(number) || number < 0) continue;
      if (raw.isVolume === true) continue;
      if (!chapterIsFree(raw)) continue;
      const url = seriesURL(slug) + "/chapter/" + formatChapterNumber(number);
      if (seen.has(url)) continue;
      seen.add(url);
      output.push({
        id: url,
        href: url,
        url,
        title: chapterTitle(raw),
        number,
        releaseDate: normalizeDate(raw.createdAt),
        language: LANGUAGE,
      });
    }
    output.sort((left, right) => right.number - left.number);
    return output;
  }

  function parseImages(body) {
    const flight = flightText(body);
    const currentText = flightObject(flight, "currentChapter", "{", "}");
    const current = currentText ? parseJSON(currentText) : {};
    const initialText = flightObject(flight, "initialData", "{", "}");
    let raw = [];
    if (initialText) {
      const initial = parseJSON(initialText);
      if (Array.isArray(initial.images)) raw = initial.images;
    }
    const images = raw
      .map((page, index) => ({
        url: readerImageURL(String(page && page.originalUrl || "")),
        order: Number.isFinite(Number(page && page.order)) ? Number(page.order) : index,
      }))
      .filter((page) => page.url)
      .sort((left, right) => left.order - right.order);
    return { current, images };
  }

  async function searchResults(query, page = 1) {
    const text = String(query || "").trim();
    if (text === "__feed:popular") return popular(page);
    if (text === "__feed:latest") return latest(page);
    return searchRequest(text, page);
  }

  async function extractDetails(id) {
    return parseDetails(await loadSafeSeries(seriesSlug(id)));
  }

  async function extractChapters(id) {
    const slug = seriesSlug(id);
    const manga = await loadSafeSeries(slug);
    const chapters = parseChapters(manga);
    if (!chapters.length) {
      throw new Error("Poseidon Scans series has no free chapters available.");
    }
    return chapters;
  }

  async function extractImages(id) {
    const input = String(id || "").trim();
    const match = input.match(/^https:\/\/poseidon-scans\.net\/serie\/([^/?#]+)\/chapter\/([0-9]+(?:\.[0-9]+)?)$/i);
    if (!match) throw new Error("Invalid Poseidon Scans chapter identifier.");
    const slug = seriesSlug(input);
    // Adult gate and premium gate come from the series record.
    const manga = await loadSafeSeries(slug);
    const number = Number(match[2]);
    const listed = (Array.isArray(manga.chapters) ? manga.chapters : []).find((raw) => Number(raw && raw.number) === number && raw.isVolume !== true);
    if (!listed) throw new Error("This chapter is not listed for the series.");
    if (!chapterIsFree(listed)) throw new Error("This chapter is Premium (early access) and is not served by this module.");
    const chapterURL = seriesURL(slug) + "/chapter/" + formatChapterNumber(number);
    const result = await fetchDirect(chapterURL, { maxAttempts: 1, maxBytesHint: PAGE_BYTES });
    const parsed = parseImages(result.body);
    if (parsed.current && parsed.current.isPremium === true && !chapterIsFree(parsed.current)) {
      throw new Error("This chapter is Premium (early access) and is not served by this module.");
    }
    if (!parsed.images.length) {
      throw new Error("This chapter returned no readable page images.");
    }
    return parsed.images.map((page) => ({
      url: page.url,
      headers: {
        Accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
        Referer: chapterURL,
      },
    }));
  }

  async function discoveryHome() {
    const [popularResult, latestResult] = await Promise.all([popular(1), latest(1)]);
    return {
      sections: [
        { id: "popular", title: "Séries", items: popularResult.items },
        { id: "latest", title: "Derniers chapitres", items: latestResult.items },
      ].filter((section) => section.items.length),
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const feed = String(feedID || "").toLowerCase();
    if (feed === "popular") return popular(page);
    if (feed === "latest") return latest(page);
    return { items: [], page: Math.max(1, Number(page) || 1), hasMore: false };
  }

  const handlers = {
    searchResults,
    extractDetails,
    extractChapters,
    extractImages,
    discoveryHome,
    discoveryFeed,
  };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
