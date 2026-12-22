"use strict";

(() => {
  const BASE_URL = "https://www.mangaworld.me";
  const CDN_BASE = "https://cdn.mangaworld.me";
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    Referer: `${BASE_URL}/`,
  };
  const DEFAULT_HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    Referer: `${BASE_URL}/`,
  };
  const RETRYABLE_STATUS = new Set([403, 408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;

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

  function stripHTML(value) {
    return decodeEntities(
      String(value || "")
        .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
        .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
        .replace(/<br\s*\/?\s*>/gi, "\n")
        .replace(/<[^>]+>/g, " "),
    )
      .replace(/[ \t]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }

  function attribute(tag, name) {
    const match = String(tag || "").match(
      new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))`, "i"),
    );
    return match ? decodeEntities((match[1] ?? match[2] ?? match[3] ?? "").trim()) : "";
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
      throw new Error("MangaWorld requires the fetchv2 bridge.");
    }
    const method = options.method || "GET";
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1200 * (attempt - 1));
      let response = null;
      try {
        response = await globalThis.fetchv2(
          url,
          { ...DEFAULT_HEADERS, ...(options.headers || {}) },
          method,
          options.body || null,
          {
            followRedirects: true,
            maxBytesHint: options.maxBytesHint || null,
            responseClass: options.responseClass || "html",
          },
        );
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        continue;
      }
      const status = Number(response && response.status);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        lastError = new Error(`MangaWorld request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      const body = await responseText(response);
      if (body) return body;
      lastError = new Error("MangaWorld returned an empty response.");
    }
    throw lastError || new Error("MangaWorld request failed.");
  }

  function absoluteURL(value) {
    const input = String(value || "").trim();
    if (!input) return "";
    if (/^https?:\/\//i.test(input)) return input;
    if (input.startsWith("//")) return `https:${input}`;
    if (input.startsWith("/")) return `${BASE_URL}${input}`;
    return `${BASE_URL}/${input}`;
  }


  // Adult genres (site slugs). Anything carrying one of these, or carrying no
  // genre information at all, is hidden (fail-closed).
  const ADULT_GENRES = new Set(["adulti", "hentai", "smut", "lolicon", "shotacon", "doujinshi", "maturo", "ecchi", "yaoi", "yuri"]);
  const SERIES_URL_RE = /^https:\/\/www\.mangaworld\.me\/manga\/(\d+)\/([A-Za-z0-9._~%-]+)$/;
  const READER_URL_RE = /^https:\/\/www\.mangaworld\.me\/manga\/(\d+)\/([A-Za-z0-9._~%-]+)\/read\/([0-9a-f]+)$/;

  function normalizeGenre(value) {
    return String(value || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "");
  }

  function hasAdultGenre(genres) {
    return genres.some((genre) => ADULT_GENRES.has(normalizeGenre(genre.slug)) || ADULT_GENRES.has(normalizeGenre(genre.name)));
  }

  // Genre anchors look like <a href=".../archive?genre=slug">Name</a>. Both the
  // slug and the label are checked.
  function parseGenreLinks(fragment) {
    const genres = [];
    const re = /<a\b[^>]*href="[^"]*[?&]genre=([^"&]*)[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(fragment)) !== null) {
      let slug = m[1];
      try { slug = decodeURIComponent(slug); } catch (_) {}
      const name = stripHTML(m[2]);
      if ((slug || name) && !genres.some((g) => g.slug === slug && g.name === name)) genres.push({ slug, name });
    }
    return genres;
  }

  function cleanSeriesURL(href) {
    const url = decodeEntities(href).trim().split(/[?#]/)[0].replace(/\/$/, "");
    return SERIES_URL_RE.test(url) ? url : "";
  }

  // Series pages live at /manga/<numeric-id>/<slug>.
  function parseSeriesID(value) {
    const match = String(value || "").match(/mangaworld\.me\/manga\/(\d+)/i)
      || String(value || "").match(/^\/?manga\/(\d+)/i)
      || String(value || "").match(/^(\d+)$/);
    if (!match) throw new Error("Invalid MangaWorld series identifier.");
    return match[1];
  }

  // Archive cards: <article class="card archive-card"> with a cover link, a
  // title and a "Generi:" list. Cards without genres or with an adult genre
  // are dropped.
  function parseSearchResults(html) {
    const items = [];
    const seen = new Set();
    const parts = String(html).split(/<article\b[^>]*class="[^"]*\barchive-card\b[^"]*"[^>]*>/i).slice(1);
    for (const part of parts) {
      const card = part.split(/<\/article>/i)[0];
      const cover = card.match(/<a\b[^>]*class="[^"]*\bcard-cover\b[^"]*"[^>]*>/i);
      if (!cover) continue;
      const href = cleanSeriesURL(attribute(cover[0], "href"));
      if (!href || seen.has(href)) continue;
      const titleTag = card.match(/<h3\b[^>]*class="[^"]*\bcard-title\b[^"]*"[^>]*>([\s\S]*?)<\/h3>/i);
      const title = stripHTML(titleTag ? titleTag[1] : "") || attribute(cover[0], "title");
      if (!title) continue;
      const genreRow = card.match(/<dt>\s*Generi:\s*<\/dt>\s*<dd>([\s\S]*?)<\/dd>/i);
      const genres = genreRow ? parseGenreLinks(genreRow[1]) : [];
      if (!genres.length || hasAdultGenre(genres)) continue;
      seen.add(href);
      const img = card.match(/<img\b[^>]*>/i);
      const image = img ? attribute(img[0], "src").split("?")[0] : "";
      items.push({ id: href, href, title, image, genres: genres.map((g) => g.name).filter(Boolean) });
    }
    return items;
  }

  function hasNextPage(html) {
    return /<a\b[^>]*\brel="next"/i.test(String(html));
  }

  function parseSeriesGenres(html) {
    const chips = String(html).match(/<ul\b[^>]*class="[^"]*\bhero-chips\b[^"]*"[^>]*>([\s\S]*?)<\/ul>/i);
    return chips ? parseGenreLinks(chips[1]) : [];
  }

  function factValues(html, label) {
    const row = String(html).match(new RegExp(`<dt>\\s*${label}:\\s*</dt>\\s*<dd>([\\s\\S]*?)</dd>`, "i"));
    if (!row) return [];
    const values = [];
    const re = /<a\b[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(row[1])) !== null) {
      const value = stripHTML(m[1]);
      if (value) values.push(value);
    }
    if (!values.length) {
      const plain = stripHTML(row[1]);
      if (plain) values.push(plain);
    }
    return values;
  }

  function seriesMangaID(html) {
    const m = String(html).match(/\/api\/users\/(?:rate|bookmark)\/([0-9a-f]{12,})/i);
    return m ? m[1] : "";
  }

  // Parses a series page and enforces the adult-genre policy. Throws when the
  // series is adult or its genres cannot be read.
  function parseSeriesDetails(html, seriesURL) {
    const h1 = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    let title = h1 ? stripHTML(h1[1]) : "";
    if (!title) {
      const og = html.match(/<meta\s+property="og:title"\s+content="([^"]*)"/i);
      title = og ? decodeEntities(og[1]) : "";
    }
    title = title.replace(/\s*Scan ITA.*$/i, "").replace(/\s*-\s*MangaWorld\s*$/i, "").trim();
    if (!title) throw new Error("MangaWorld details did not contain a title.");

    const genres = parseSeriesGenres(html);
    if (!genres.length || hasAdultGenre(genres)) {
      throw new Error("This MangaWorld series is not available.");
    }
    const genreNames = genres.map((g) => g.name).filter(Boolean);

    const cover = html.match(/<meta\s+property="og:image"\s+content="([^"]+)"/i);
    const image = cover ? decodeEntities(cover[1]).split("?")[0] : "";

    const authors = factValues(html, "Autore");
    const artists = factValues(html, "Artista");
    const rawStatus = (factValues(html, "Stato")[0] || "").toLowerCase();
    const statusMap = { finito: "Completed", "in corso": "Ongoing", droppato: "Dropped", cancellato: "Dropped", "in pausa": "Paused" };
    const status = statusMap[rawStatus] || (rawStatus ? rawStatus.replace(/^\w/, (c) => c.toUpperCase()) : "Ongoing");

    const trama = html.match(/<p\b[^>]*class="[^"]*\bmanga-plot\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
    const parts = [];
    if (artists.length && artists.join(", ") !== authors.join(", ")) parts.push(`Artists: ${artists.join(", ")}`);
    if (genreNames.length) parts.push(`Genres: ${genreNames.join(", ")}`);
    if (trama) parts.push(stripHTML(trama[1]).replace(/\s+/g, " ").trim());

    return {
      id: seriesURL,
      href: seriesURL,
      url: seriesURL,
      title,
      description: parts.join("\n\n"),
      image,
      authors,
      author: authors.join(", "),
      genres: genreNames,
      status,
    };
  }

  function chapterNumber(name) {
    const match = String(name || "").match(/(\d+(?:[.,]\d+)?)/);
    return match ? Number(match[1].replace(",", ".")) : undefined;
  }

  const MONTHS = { gennaio: 1, febbraio: 2, marzo: 3, aprile: 4, maggio: 5, giugno: 6, luglio: 7, agosto: 8, settembre: 9, ottobre: 10, novembre: 11, dicembre: 12 };
  function parseItalianDate(value) {
    const m = String(value || "").trim().toLowerCase().match(/^(\d{1,2})\s+([a-zà-ù]+)\s+(\d{4})$/);
    if (!m || !MONTHS[m[2]]) return undefined;
    return `${m[3]}-${String(MONTHS[m[2]]).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  }

  // Chapters are <li class="ch-row"> entries whose links end in /read/<hash>.
  // Only links that belong to this exact series are kept.
  function parseChapters(html, seriesURL) {
    const chapters = [];
    const seen = new Set();
    const rowRe = /<li\b[^>]*class="[^"]*\bch-row\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
    let row;
    while ((row = rowRe.exec(html)) !== null) {
      const anchor = row[1].match(/<a\b[^>]*class="[^"]*\bch\b[^"]*"[^>]*>/i);
      if (!anchor) continue;
      const url = decodeEntities(attribute(anchor[0], "href")).split(/[?#]/)[0].replace(/\/$/, "");
      if (!READER_URL_RE.test(url) || !url.startsWith(`${seriesURL}/read/`) || seen.has(url)) continue;
      seen.add(url);
      const nameMatch = row[1].match(/<span\b[^>]*class="[^"]*\bch-name\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
      const name = nameMatch ? stripHTML(nameMatch[1]) : "";
      const dateMatch = row[1].match(/<span\b[^>]*class="[^"]*\bch-date\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
      const number = chapterNumber(name);
      chapters.push({
        id: url,
        href: url,
        url,
        title: name || `Chapter ${number ?? ""}`.trim(),
        number,
        releaseDate: dateMatch ? parseItalianDate(stripHTML(dateMatch[1])) : undefined,
        language: "it",
      });
    }
    return chapters;
  }

  function parseReaderPages(html, readerURL, mangaID) {
    const urls = [];
    const re = /<img\b[^>]*class="[^"]*\breader-page\b[^"]*"[^>]*>/gi;
    let m;
    while ((m = re.exec(html)) !== null) {
      const src = attribute(m[0], "src");
      if (!/^https:\/\/cdn\.mangaworld\.me\/chapters\/[^\s"'<>]+$/.test(src)) continue;
      // The CDN directory embeds the manga id and the chapter hash.
      const hash = readerURL.match(/\/read\/([0-9a-f]+)$/)[1];
      if (!src.includes(`-${mangaID}/`) || !src.includes(`-${hash}/`)) {
        throw new Error("MangaWorld reader returned a different chapter than requested.");
      }
      if (!urls.includes(src)) urls.push(src);
    }
    return urls.map((url) => ({ url, headers: IMAGE_HEADERS }));
  }

  function seriesURLFromInput(id) {
    const value = String(id || "").trim();
    if (/^https?:\/\//i.test(value)) {
      const url = cleanSeriesURL(value);
      if (!url) throw new Error("Invalid MangaWorld series identifier.");
      return url;
    }
    return `${BASE_URL}/manga/${parseSeriesID(value)}`;
  }

  async function searchResults(query, page = 1) {
    const text = String((query && (query.text || query.query)) || query || "").trim().replace(/^id:\s*(?=\d+$)/i, "");
    const currentPage = Math.max(1, Number(page) || 1);
    const suffix = currentPage > 1 ? `&page=${currentPage}` : "";
    if (text.startsWith("__feed:")) {
      const sort = text === "__feed:latest" ? "newest" : "most_read";
      const html = await fetchDirect(`${BASE_URL}/archive?sort=${sort}${suffix}`, { maxBytesHint: 3 * 1024 * 1024 });
      return { items: parseSearchResults(html), hasMore: hasNextPage(html) };
    }
    // All-digit (or "id:<digits>") queries are ordinary keyword searches: series
    // URLs need a slug, so an id alone cannot be resolved directly.
    if (!text) return { items: [], hasMore: false };
    const html = await fetchDirect(
      `${BASE_URL}/archive?keyword=${encodeURIComponent(text)}${suffix}`,
      { maxBytesHint: 3 * 1024 * 1024 },
    );
    return { items: parseSearchResults(html), hasMore: hasNextPage(html) };
  }

  async function extractDetails(id) {
    const seriesURL = seriesURLFromInput(id);
    const html = await fetchDirect(seriesURL, { maxBytesHint: 4 * 1024 * 1024 });
    return parseSeriesDetails(html, seriesURL);
  }

  async function extractChapters(id) {
    const seriesURL = seriesURLFromInput(id);
    const html = await fetchDirect(seriesURL, { maxBytesHint: 4 * 1024 * 1024 });
    parseSeriesDetails(html, seriesURL); // re-check the adult-genre policy
    return parseChapters(html, seriesURL);
  }

  async function extractImages(chapterId) {
    const url = String(chapterId || "").split(/[?#]/)[0].replace(/\/$/, "");
    const match = url.match(READER_URL_RE);
    if (!match) throw new Error("MangaWorld chapter identifier must be a reader URL.");
    const seriesURL = `${BASE_URL}/manga/${match[1]}/${match[2]}`;
    // Re-check the owning series, then require the chapter to be listed by it.
    const seriesHTML = await fetchDirect(seriesURL, { maxBytesHint: 4 * 1024 * 1024 });
    parseSeriesDetails(seriesHTML, seriesURL);
    const mangaID = seriesMangaID(seriesHTML);
    if (!mangaID || !parseChapters(seriesHTML, seriesURL).some((chapter) => chapter.id === url)) {
      throw new Error("MangaWorld chapter does not belong to this series.");
    }
    const html = await fetchDirect(url, { maxBytesHint: 3 * 1024 * 1024 });
    const pages = parseReaderPages(html, url, mangaID);
    if (!pages.length) throw new Error("MangaWorld reader returned no readable pages.");
    return pages;
  }

  // Home rails come from archive listings (cards there carry genres, the home
  // page cards do not), so the adult filter applies to every rail item.
  async function discoveryHome() {
    const rails = [
      { id: "popular", title: "Più letti", sort: "most_read" },
      { id: "latest", title: "Più recenti", sort: "newest" },
    ];
    const sections = [];
    for (let i = 0; i < rails.length; i += 1) {
      if (i > 0) await sleep(1000);
      const html = await fetchDirect(`${BASE_URL}/archive?sort=${rails[i].sort}`, { maxBytesHint: 3 * 1024 * 1024 });
      const items = parseSearchResults(html).slice(0, 12);
      if (items.length) sections.push({ id: rails[i].id, title: rails[i].title, items });
    }
    return { sections };
  }

  async function discoveryFeed(feedID, page = 1) {
    return searchResults(String(feedID) === "latest" ? "__feed:latest" : "__feed:popular", page);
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
