"use strict";

(() => {
  const NAME = "Read Jujutsu Kaisen";
  const DOMAIN = "readjujutsukaisen.com";
  // Stored ids keep this host. The site renumbers its "ww" prefix from time to time, so any "ww<n>" form is accepted.
  const BASE_URL = "https://ww7.readjujutsukaisen.com";
  const CDN_HOST = `cdn.${DOMAIN}`;
  const HOST_PATTERN = new RegExp(`^(?:(?:www|ww\\d{1,2})\\.)?${DOMAIN.replace(".", "\\.")}$`, "i");
  // This site also lists its operator's whole mixed catalogue, adult titles included. Only these reviewed series are
  // ever listed, opened or read; everything else is refused.
  const SERIES = [
    { key: "OjfBIjJNWj0XH3d3SnmhrINJ", slug: "jujutsu-kaisen", title: "Jujutsu Kaisen", cover: "https://cdn.readjujutsukaisen.com/file/mangapill/i/2085.jpeg", genres: ["Action", "Demons", "Drama", "Fantasy", "School", "Shounen", "Supernatural"], authors: ["Gege Akutami"] },
    { key: "LcifqmvAciQm69GsN6KhgtGE", slug: "jujutsu-kaisen-modulo", title: "Jujutsu Kaisen Modulo", cover: "https://cdn.readjujutsukaisen.com/file/mangapill/i/9169.jpeg?h=01992592-b3aa-7c75-be35-a4ab761cd574", genres: ["Action", "Comedy", "Demons", "Drama", "Fantasy", "Horror", "Mystery", "School", "Sci-Fi", "Shounen", "Supernatural"], authors: ["Gege Akutami"] },
    { key: "cvZwb1TR1Bz3cscZdZopbePN", slug: "jujutsu-kaisen-0-tokyo-toritsu-jujutsu-koutou-senmon-gakkou", title: "Jujutsu Kaisen 0: Tokyo Toritsu Jujutsu Koutou Senmon Gakkou", cover: "https://cdn.readjujutsukaisen.com/file/mangapill/i/5162.jpeg", genres: ["Action", "Demons", "Shounen", "Supernatural"], authors: ["Gege Akutami"] },
    { key: "ra9iKa2Aixf08nAVEONnqYCL", slug: "jujutsu-kaisen-the-official-character-guide", title: "Jujutsu Kaisen: The Official Character Guide", cover: "https://cdn.readjujutsukaisen.com/file/mangapill/i/8008.png", genres: ["Shounen"], authors: ["Gege Akutami"] },
    { key: "zXlnMPU9H27CVwT4K9xKDg8Y", slug: "jujutsu-kaisen-yuku-natsu-to-kaeru-aki", title: "Jujutsu Kaisen: Yuku Natsu to Kaeru Aki", cover: "https://cdn.readjujutsukaisen.com/file/mangapill/i/6948.jpeg", genres: ["Action", "Supernatural"], authors: [] },
    { key: "UGCKhsDJUT8HDYaxkzlMZnxE", slug: "jujutsu-kaisen-yoake-no-ibara-michi", title: "Jujutsu Kaisen: Yoake no Ibara Michi", cover: "https://cdn.readjujutsukaisen.com/file/mangapill/i/7440.jpeg", genres: ["Action", "Supernatural"], authors: [] },
  ];
  const SERIES_BY_KEY = new Map(SERIES.map((series) => [series.key, series]));
  // Second gate: if the site itself ever tags a reviewed series this way, it is refused.
  const ADULT_GENRE = /adult|mature|ecchi|smut|hentai|sexual|erotic|nsfw|18\+|lemon|porn|harem|yaoi|yuri|\bai\b|doujin|loli|shota/i;
  const DEFAULT_HEADERS = { Accept: "text/html,application/xhtml+xml", Referer: `${BASE_URL}/` };
  const IMAGE_ACCEPT = "image/avif,image/webp,image/*,*/*;q=0.8";
  const RETRYABLE_STATUS = new Set([408, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 2;
  const MAX_HTML_BYTES = 8 * 1024 * 1024;
  // The site allows only a few pages per half minute, so pages are kept and reused for a while.
  const CACHE_TTL_MS = 10 * 60 * 1000;
  const pageCache = new Map();

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else resolve();
    });
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", hellip: "…", ldquo: "“", lt: "<", mdash: "—", nbsp: " ", ndash: "–", quot: '"', rdquo: "”", rsquo: "’" };
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_, decimal) => String.fromCodePoint(parseInt(decimal, 10)))
      .replace(/&([a-z]+);/gi, (match, name) => named[name.toLowerCase()] || match);
  }

  function stripHTML(value) {
    return decodeEntities(String(value || "").replace(/<br\s*\/?\s*>/gi, "\n").replace(/<[^>]+>/g, " "))
      .replace(/[ \t\r]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }

  function attribute(tag, name) {
    const match = String(tag || "").match(new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`, "i"));
    return match ? decodeEntities(match[1].trim()) : "";
  }

  function sourceURL(value) {
    let url;
    try {
      url = new URL(String(value || "").trim(), `${BASE_URL}/`);
    } catch {
      return null;
    }
    if (url.protocol !== "https:" || !HOST_PATTERN.test(url.hostname) || url.username || url.password || url.port) return null;
    return url;
  }

  function mediaURL(value, pathPattern) {
    let url;
    try {
      url = new URL(String(value || "").trim());
    } catch {
      return "";
    }
    if (url.protocol !== "https:" || url.hostname.toLowerCase() !== CDN_HOST || url.username || url.password || url.port) return "";
    return pathPattern.test(url.pathname) ? url.toString().split("#")[0].replace(/'/g, "%27") : "";
  }

  function isChallengePage(body) {
    return /<title[^>]*>\s*(?:just a moment|access denied|attention required)|cf-chl-|verify you are human|checking your browser/i.test(body);
  }

  async function responseText(response) {
    if (typeof response?.body === "string") return response.body;
    if (typeof response?.text === "function") {
      const value = await response.text();
      return typeof value === "string" ? value : "";
    }
    return "";
  }

  async function fetchHTML(url) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${NAME} requires the fetchv2 bridge.`);
    const cached = pageCache.get(url);
    if (cached && Date.now() - cached.storedAt < CACHE_TTL_MS) return cached.body;
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1500);
      const response = await globalThis.fetchv2(url, { ...DEFAULT_HEADERS }, "GET", null, {
        followRedirects: true,
        maxBytesHint: MAX_HTML_BYTES,
        responseClass: "html",
      });
      const status = Number(response?.status || 0);
      // Never hammer a site that asks for a pause.
      if (status === 429) throw new Error(`${NAME} is limiting requests. Please wait about 30 seconds and try again.`);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        lastError = new Error(`${NAME} request failed with HTTP ${status || "error"}.`);
        if (RETRYABLE_STATUS.has(status)) continue;
        throw lastError;
      }
      if (response.bodyDropped) throw new Error(`${NAME} response exceeded the app size limit.`);
      if (response.finalUrl && !sourceURL(response.finalUrl)) throw new Error(`${NAME} redirected to an unsupported host.`);
      const body = await responseText(response);
      if (!body.trim()) throw new Error(`${NAME} returned an empty response.`);
      if (isChallengePage(body)) throw new Error(`${NAME} returned a challenge or access-denied page.`);
      pageCache.set(url, { storedAt: Date.now(), body });
      if (pageCache.size > 12) pageCache.delete(pageCache.keys().next().value);
      return body;
    }
    throw lastError;
  }

  // ---------------------------------------------------------------- site pages (opaque /series and /chapters ids)

  function seriesHref(series) {
    return `${BASE_URL}/series/${series.key}/${series.slug}`;
  }

  function seriesFromURL(value) {
    const url = sourceURL(value);
    const match = url && url.pathname.match(/^\/series\/([A-Za-z0-9]{24})(?:\/[^/]*)?\/?$/);
    return match ? SERIES_BY_KEY.get(match[1]) || null : null;
  }

  function chapterURLParts(value) {
    const url = sourceURL(value);
    const match = url && url.pathname.match(/^\/chapters\/([A-Za-z0-9]{24})\/?$/);
    return match ? { key: match[1], href: `${BASE_URL}/chapters/${match[1]}` } : null;
  }

  function parseSeries(html, series) {
    const start = html.indexOf('class="series-overview"');
    const end = html.indexOf('id="chapter-list"', start);
    if (start < 0 || end < 0) throw new Error(`${NAME} series page did not expose series data.`);
    const block = html.slice(start - 40, end);
    if (!block.includes(`data-series-id="${series.key}"`)) throw new Error(`${NAME} series page belonged to a different series.`);
    const genres = [...block.matchAll(/\/genres\/[^"]*">([^<]*)</g)].map((match) => stripHTML(match[1]));
    if (genres.some((genre) => ADULT_GENRE.test(genre))) throw new Error(`${NAME} series is not available (adult content is excluded).`);
    const status = stripHTML((block.match(/<dt>\s*Status\s*<\/dt>\s*<dd>([^<]*)/i) || [])[1]).toLowerCase();
    return {
      description: stripHTML((block.match(/class="series-description"[^>]*>([\s\S]*?)<\/p>/i) || [])[1]).slice(0, 4000),
      status: { finished: "Completed", publishing: "Ongoing", "on hiatus": "Hiatus", discontinued: "Cancelled" }[status] || "",
      count: Number((block.match(/<dt>\s*Chapters\s*<\/dt>\s*<dd>\s*(\d+)/i) || [])[1]),
    };
  }

  function parseChapterList(html, series) {
    const { count } = parseSeries(html, series);
    const list = html.slice(html.indexOf('id="chapter-list"'));
    const chapters = [];
    const seen = new Set();
    for (const match of list.matchAll(/<li\b[^>]*\bdata-chapter-entry\b[^>]*>([\s\S]*?)<\/li>/gi)) {
      const link = match[1].match(/<a\b[^>]*\bhref="([^"]*)"/i);
      const parts = link && chapterURLParts(decodeEntities(link[1]));
      const label = stripHTML((match[1].match(/chapter-row-copy"[^>]*>([\s\S]*?)<\/span>\s*(?:<time|<\/a>)/i) || [])[1]).replace(/\s+/g, " ");
      const number = label.match(/^Chapter\s+(\d+(?:\.\d+)?)\b/i);
      if (!parts || !number || seen.has(parts.key)) throw new Error(`${NAME} chapter list was not readable.`);
      seen.add(parts.key);
      chapters.push({
        id: parts.href,
        href: parts.href,
        url: parts.href,
        title: label,
        number: Number(number[1]),
        releaseDate: (match[1].match(/<time\b[^>]*\bdatetime="([^"]+)"/i) || [])[1] || null,
        language: "en",
      });
    }
    if (!Number.isFinite(count) || chapters.length !== count) throw new Error(`${NAME} chapter list was incomplete.`);
    return chapters;
  }

  // The chapter page names its own chapter and series. Both must match, so a crafted reference to a chapter of any
  // other title in the operator's catalogue is refused.
  function parseImages(html, chapter) {
    const current = html.match(/data-current-chapter-id="([^"]*)"/);
    if (!current || current[1] !== chapter.key) throw new Error(`${NAME} chapter page belonged to a different chapter.`);
    const link = html.match(/<a\b[^>]*class="reader-series-link[^"]*"[^>]*>/i);
    const series = link && seriesFromURL(attribute(link[0], "href"));
    if (!series) throw new Error(`${NAME} chapter does not belong to a supported series.`);
    const pages = [];
    for (const [tag] of html.matchAll(/<img\b[^>]*>/gi)) {
      const page = attribute(tag, "alt").match(/\bChapter\s+\S+(?:\s.*)?\sPage\s+(\d+)$/i);
      if (!page) continue;
      const url = mediaURL(attribute(tag, "src"), /^\/file\/.+\.(?:jpe?g|png|webp|avif|gif)$/i);
      if (!url || Number(page[1]) !== pages.length + 1) throw new Error(`${NAME} page list was not readable.`);
      pages.push(url);
    }
    const total = html.match(/\b(\d+) pages\b/);
    if (total && Number(total[1]) !== pages.length) throw new Error(`${NAME} page list was incomplete.`);
    return pages;
  }

  // ---------------------------------------------------------------- listing

  function seriesItem(series) {
    const href = seriesHref(series);
    return { id: href, href, url: href, title: series.title, image: series.cover, genres: [...series.genres] };
  }

  function normalizeText(value) {
    return String(value || "").toLowerCase().replace(/[’']/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  }

  async function searchResults(query, page = 1) {
    const structured = query && typeof query === "object" && !Array.isArray(query);
    const raw = String((structured ? query.text || query.query : query) || "").trim();
    const list = (value) => (Array.isArray(value) ? value.map((entry) => String(entry || "").toLowerCase()).filter(Boolean) : []);
    const tags = structured ? list(query.tags) : [];
    const excluded = structured ? list(query.excludeTags) : [];
    if (Number(page) > 1) return { items: [], hasMore: false };
    const browsing = !raw || raw === "*" || /^__feed:/i.test(raw);
    const tokens = browsing ? [] : normalizeText(raw).split(" ").filter(Boolean);
    if (!browsing && !tokens.length) return { items: [], hasMore: false };
    const items = SERIES.filter((series) => {
      const haystack = normalizeText(`${series.title} ${series.aliases || ""}`);
      const genres = series.genres.map((genre) => genre.toLowerCase());
      return tokens.every((token) => haystack.includes(token))
        && tags.every((tag) => genres.includes(tag))
        && !excluded.some((tag) => genres.includes(tag));
    }).map(seriesItem);
    return { items, hasMore: false };
  }

  async function discoveryHome() {
    // One live request, so an unreachable or changed site is reported instead of a shelf that cannot be opened.
    await fetchHTML(seriesHref(SERIES[0])).then((html) => parseSeries(html, SERIES[0]));
    return { sections: [{ id: "popular", title: NAME, items: SERIES.map(seriesItem) }] };
  }

  async function discoveryFeed(feedID, page = 1) {
    const feed = String(feedID || "popular").toLowerCase();
    if (feed !== "latest" && feed !== "popular") return { items: [], hasMore: false };
    return searchResults(`__feed:${feed}`, page);
  }

  // ---------------------------------------------------------------- details / chapters / images

  function requireSeries(value) {
    const series = seriesFromURL(value);
    if (!series) throw new Error(`Invalid or unsupported ${NAME} series identifier.`);
    return series;
  }

  async function extractDetails(value) {
    const series = requireSeries(value);
    const parsed = parseSeries(await fetchHTML(seriesHref(series)), series);
    return {
      ...seriesItem(series),
      description: parsed.description,
      status: parsed.status || series.status || "Unknown",
      authors: [...series.authors],
      author: series.authors.join(", "),
    };
  }

  async function extractChapters(value) {
    const series = requireSeries(value);
    const html = await fetchHTML(seriesHref(series));
    parseSeries(html, series);
    const chapters = parseChapterList(html, series);
    if (!chapters.length) throw new Error(`${NAME} returned no chapters for this series.`);
    return chapters.sort((left, right) => right.number - left.number || left.id.localeCompare(right.id));
  }

  async function extractImages(value) {
    const chapter = chapterURLParts(value);
    if (!chapter) throw new Error(`Invalid or unsupported ${NAME} chapter identifier.`);
    const urls = parseImages(await fetchHTML(chapter.href), chapter);
    if (!urls.length) throw new Error(`${NAME} chapter returned no readable page images.`);
    if (new Set(urls).size !== urls.length) throw new Error(`${NAME} chapter page list contained duplicates.`);
    return urls.map((url) => ({ url, headers: { Accept: IMAGE_ACCEPT, Referer: `${BASE_URL}/` } }));
  }

  const handlers = { searchResults, extractDetails, extractChapters, extractImages, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
