"use strict";

(() => {
  // ===========================================================================
  // MangaTown (www.mangatown.com) - plain HTML pageImages module.
  //
  // Site facts this module is built around:
  //  - Every title lives at /manga/<slug>/ and every chapter at
  //    /manga/<slug>/[vNN/]cNNN[.N]/. A chapter page shows ONE page image and
  //    "total_pages"; page N is /manga/<slug>/cNNN/N.html.
  //  - Many big titles are "licensed, not available". Their title page has no
  //    chapter list. They are hidden from search / listings and refused by
  //    details / chapters / images with a clear message.
  //  - Listing and search cards show at most two genres, so they cannot be
  //    trusted for the adult gate. Every listing/search item is therefore
  //    verified against its own title page (full genre list + demographic),
  //    and anything unverifiable is dropped (fail closed).
  //  - Page images and covers are hot-link protected: they need a Referer.
  // ===========================================================================
  const SITE = {
    name: "MangaTown",
    baseURL: "https://www.mangatown.com",
    language: "en",
    imageReferer: "https://www.mangatown.com/",
    feeds: {
      popular: { title: "Popular", path: "hot" },
      latest: { title: "Latest Updates", path: "latest" },
    },
    // Genres/demographics that mark a title as adult or sexualised.
    blockedGenres: [
      "mature", "smut", "ecchi", "doujinshi", "shotacon", "yaoi",
      "adult", "hentai", "erotica", "nsfw", "18", "r18", "r 18", "porn", "pornographic",
      "lolicon", "sexual violence", "suggestive",
    ],
    // Server-side exclusion (site advanced-search "exclude" genres). Used to
    // thin search results; verification below is what enforces the gate.
    serverExcludedGenres: ["Mature", "Smut", "Ecchi", "Doujinshi", "Shotacon"],
    minRequestSpacing: 300,
    verifyConcurrency: 2,
    maxChapterPages: 400,
  };

  const BASE_URL = SITE.baseURL;
  const HTML_HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    Referer: `${BASE_URL}/`,
  };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 522, 524]);
  const MAX_ATTEMPTS = 3;
  const GET_CACHE_TTL = 45_000;
  const getCache = new Map();
  let lastRequestAt = 0;

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', hellip: "…", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”" };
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
      .replace(/[ \t ]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }

  function attribute(tag, name) {
    const match = String(tag || "").match(new RegExp(`\\b${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, "i"));
    return match ? decodeEntities(match[2].trim()) : "";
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

  function looksLikeChallenge(html) {
    const head = String(html || "").slice(0, 6000);
    return /<title>\s*(?:Just a moment|Attention Required|Access denied|Checking your browser)/i.test(head)
      || /cf-browser-verification|id=["']challenge-form["']|\/cdn-cgi\/challenge-platform\/h\/[a-z]\/orchestrate|cf-turnstile/i.test(head);
  }

  async function fetchDirect(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") {
      throw new Error(`${SITE.name} requires the fetchv2 bridge.`);
    }
    const cacheKey = `GET ${url}`;
    if (!options.noCache) {
      const cached = getCache.get(cacheKey);
      if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.body;
    }
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1000 * (attempt - 1));
      // Reserve the next request slot synchronously so concurrent callers are
      // spaced out instead of all waking at once.
      const slot = Math.max(Date.now(), lastRequestAt + SITE.minRequestSpacing);
      lastRequestAt = slot;
      const wait = slot - Date.now();
      if (wait > 0) await sleep(wait);
      let response = null;
      try {
        response = await globalThis.fetchv2(url, { ...HTML_HEADERS, ...(options.headers || {}) }, "GET", null, {
          followRedirects: true,
          maxBytesHint: options.maxBytesHint || null,
          responseClass: "html",
        });
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        continue;
      }
      const status = Number(response && response.status);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        if (status === 404 && options.allow404) return null;
        const body = await responseText(response).catch(() => "");
        if (looksLikeChallenge(body)) {
          throw new Error(`${SITE.name} is showing a bot-check page (HTTP ${status}); it cannot be read without a browser.`);
        }
        lastError = new Error(`${SITE.name} request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) {
        throw new Error(`${SITE.name} response was dropped: ${response.dropReason || "size policy"}.`);
      }
      const body = await responseText(response);
      if (looksLikeChallenge(body)) {
        throw new Error(`${SITE.name} is showing a bot-check page; it cannot be read without a browser.`);
      }
      if (body && body.trim()) {
        if (!options.noCache) {
          if (getCache.size >= 24) getCache.delete(getCache.keys().next().value);
          getCache.set(cacheKey, { at: Date.now(), body });
        }
        return body;
      }
      lastError = new Error(`${SITE.name} returned an empty response.`);
    }
    throw lastError || new Error(`${SITE.name} request failed.`);
  }

  function absoluteURL(value) {
    const input = decodeEntities(String(value || "")).trim();
    if (!input) return "";
    if (input.startsWith("https://")) return input;
    if (input.startsWith("http://")) return `https://${input.slice(7)}`;
    if (input.startsWith("//")) return `https:${input}`;
    if (input.startsWith("/")) return `${BASE_URL}${input}`;
    return "";
  }

  // --- identifiers ---------------------------------------------------------------

  const SLUG = "[a-z0-9][a-z0-9_.-]*";
  const CHAPTER_SEGMENT = "(?:v[0-9a-z.]+\\/)?c[0-9]+(?:\\.[0-9]+)?";
  const SITE_PREFIX = "(?:https?:\\/\\/(?:www\\.)?mangatown\\.com)?";

  function normalizedSeriesURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^${SITE_PREFIX}\\/?manga\\/(${SLUG})(?:\\/?$|\\/?[?#])`, "i"));
    if (match) return `${BASE_URL}/manga/${match[1].toLowerCase()}/`;
    if (new RegExp(`^${SLUG}$`, "i").test(input)) return `${BASE_URL}/manga/${input.toLowerCase()}/`;
    throw new Error(`Invalid ${SITE.name} series identifier.`);
  }

  function normalizedChapterURL(value) {
    const input = String(value || "").trim();
    const match = input.match(
      new RegExp(`^${SITE_PREFIX}\\/?manga\\/(${SLUG})\\/(${CHAPTER_SEGMENT})(?:\\/(?:[0-9]+\\.html)?)?(?:[?#]|$)`, "i"),
    );
    if (match) return `${BASE_URL}/manga/${match[1].toLowerCase()}/${match[2].toLowerCase()}/`;
    throw new Error(`Invalid ${SITE.name} chapter identifier.`);
  }

  function seriesSlug(id) {
    return normalizedSeriesURL(id).slice(`${BASE_URL}/manga/`.length).replace(/\/$/, "");
  }

  function chapterNumber(href, title) {
    const fromHref = String(href || "").match(/\/c([0-9]+(?:\.[0-9]+)?)\/?$/i);
    if (fromHref) return Number(fromHref[1]);
    const fromTitle = String(title || "").match(/([0-9]+(?:\.[0-9]+)?)\s*$/);
    return fromTitle ? Number(fromTitle[1]) : null;
  }

  const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

  // "May 01,2026" -> 2026-05-01; relative dates ("1 hour ago") -> null.
  function parseDate(text) {
    const value = stripHTML(text);
    const match = value.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s*(\d{4})$/);
    if (!match) return null;
    const month = MONTHS.indexOf(match[1].slice(0, 3).toLowerCase());
    if (month < 0) return null;
    return `${match[3]}-${String(month + 1).padStart(2, "0")}-${String(match[2]).padStart(2, "0")}`;
  }

  // --- content gate ----------------------------------------------------------------

  function normalizeGenre(value) {
    return stripHTML(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  const BLOCKED_GENRES = new Set(SITE.blockedGenres.map(normalizeGenre).filter(Boolean));

  function blockedGenre(genres) {
    return (genres || []).find((genre) => BLOCKED_GENRES.has(normalizeGenre(genre))) || null;
  }

  // --- title pages ---------------------------------------------------------------

  function isLicensed(html) {
    return /has been licensed,?\s+it is not available/i.test(String(html));
  }

  // Returns everything the gate, details and chapter parsers need. Throws when
  // the page is not a recognisable title page.
  function parseTitlePage(html) {
    const text = String(html);
    const info = text.search(/class=["']detail_info\b/i);
    const heading = text.match(/<h1\b[^>]*class=["'][^"']*\btitle-top\b[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i);
    if (info < 0 || !heading) {
      throw new Error(`${SITE.name} title page was not recognised.`);
    }
    const title = stripHTML(heading[1]);
    if (!title) throw new Error(`${SITE.name} details did not contain a title.`);
    const region = text.slice(info);
    const infoEnd = region.search(/class=["']chapter_content\b/i);
    const facts = infoEnd >= 0 ? region.slice(0, infoEnd) : region.slice(0, 20000);
    const liOf = (label) => {
      const m = facts.match(new RegExp(`<li>\\s*<b>\\s*${label}[^<]*<\\/b>([\\s\\S]*?)<\\/li>`, "i"));
      return m ? m[1] : null;
    };
    const links = (fragment) => (fragment === null ? [] : Array.from(String(fragment).matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)).map((m) => stripHTML(m[1])).filter(Boolean));
    const genres = links(liOf("Genre\\(s\\):"));
    const demographics = links(liOf("Demographic:"));
    const authors = Array.from(new Set(links(liOf("Author\\(s\\):"))));
    const artists = Array.from(new Set(links(facts.match(/<li>\s*<b>\s*Artist\(s\):\s*<\/b>([\s\S]*?)(?:<\/li>|<li>)/i)?.[1] ?? null)));
    const statusText = stripHTML(liOf("Status\\(s\\):") || "");
    const status = (statusText.match(/^(Ongoing|Completed)\b/i) || [statusText.split(/\s{2,}|\n/)[0]])[0] || "Unknown";
    const alternative = stripHTML(liOf("Alternative Name:") || "");
    const summary = facts.match(/<span\b[^>]*id=["']show["'][^>]*>([\s\S]*?)<\/span>/i)
      || facts.match(/<span\b[^>]*id=["']hide["'][^>]*>([\s\S]*?)<\/span>/i);
    const description = stripHTML(String(summary ? summary[1] : "").replace(/<a\b[^>]*class=["']more["'][\s\S]*?<\/a>/gi, "")).replace(/\.\.\.\.\.\.$/, "").trim();
    const coverTag = facts.match(/<img\b[^>]*>/i);
    const image = coverTag ? absoluteURL(attribute(coverTag[0], "src")) : "";
    return {
      title,
      genres,
      demographics,
      authors,
      artists,
      status,
      alternative,
      description,
      image,
      licensed: isLicensed(text),
    };
  }

  // The gate verdict for a parsed title page.
  //   { ok: true } | { ok: false, reason: "licensed" | "unverifiable" | "blocked", genre? }
  function verdictFor(parsed) {
    if (parsed.licensed) return { ok: false, reason: "licensed" };
    const all = [...parsed.genres, ...parsed.demographics];
    const hit = blockedGenre(all);
    if (hit) return { ok: false, reason: "blocked", genre: hit };
    // No genre list at all cannot be verified: fail closed.
    if (!parsed.genres.length) return { ok: false, reason: "unverifiable" };
    return { ok: true };
  }

  function verdictError(verdict) {
    if (verdict.reason === "licensed") {
      return new Error(`${SITE.name} title is licensed and not available on the site.`);
    }
    if (verdict.reason === "blocked") {
      return new Error(`${SITE.name} title is tagged "${verdict.genre}" and is not available in this module (adult/mature content is excluded).`);
    }
    return new Error(`${SITE.name} title has no genre information, so it cannot be verified as safe; refusing it.`);
  }

  async function fetchTitle(seriesURL) {
    const html = await fetchDirect(seriesURL, { maxBytesHint: 3 * 1024 * 1024 });
    const parsed = parseTitlePage(html);
    return { html, parsed, verdict: verdictFor(parsed) };
  }

  const verdicts = new Map();
  const VERDICT_MAX = 600;

  function rememberVerdict(slug, verdict) {
    if (verdicts.size >= VERDICT_MAX) verdicts.delete(verdicts.keys().next().value);
    verdicts.set(slug, verdict);
  }

  async function verdictForSlug(slug) {
    if (verdicts.has(slug)) return verdicts.get(slug);
    const { verdict } = await fetchTitle(`${BASE_URL}/manga/${slug}/`);
    rememberVerdict(slug, verdict);
    return verdict;
  }

  // Runs `worker` over `items` with a small fixed concurrency, keeping order.
  async function mapLimit(items, limit, worker) {
    const results = new Array(items.length);
    let next = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next;
        next += 1;
        results[index] = await worker(items[index], index);
      }
    });
    await Promise.all(runners);
    return results;
  }

  // Keeps only items whose own title page is verified safe and readable.
  // Items that cannot be verified are dropped; if EVERY item failed to verify
  // because of errors the failure is surfaced instead of an empty list.
  async function verifyItems(items) {
    let errors = 0;
    let firstError = null;
    const checked = await mapLimit(items, SITE.verifyConcurrency, async (item) => {
      try {
        const verdict = await verdictForSlug(seriesSlug(item.id));
        return verdict.ok ? item : null;
      } catch (error) {
        errors += 1;
        firstError = firstError || error;
        return null;
      }
    });
    if (items.length && errors === items.length) throw firstError;
    return checked.filter(Boolean);
  }

  // --- listings and search ---------------------------------------------------------

  function parseCards(html) {
    const items = [];
    const seen = new Set();
    const blocks = String(html).split(/<li>\s*(?=<a\b[^>]*class=["']manga_cover["'])/i).slice(1);
    for (const block of blocks) {
      const cover = block.match(/<a\b[^>]*class=["']manga_cover["'][^>]*>/i);
      if (!cover) continue;
      let id;
      try { id = normalizedSeriesURL(absoluteURL(attribute(cover[0], "href"))); } catch (_) { continue; }
      if (seen.has(id)) continue;
      const titleAnchor = block.match(/<p\b[^>]*class=["']title["'][^>]*>\s*<a\b[^>]*title=(["'])([\s\S]*?)\1/i);
      const title = stripHTML(titleAnchor ? titleAnchor[2] : attribute(cover[0], "title"));
      if (!title) continue;
      const img = block.match(/<img\b[^>]*>/i);
      const keyWord = block.match(/<p\b[^>]*class=["']keyWord["'][^>]*>([\s\S]*?)<\/p>/i);
      const genres = keyWord
        ? Array.from(keyWord[1].matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)).map((m) => stripHTML(m[1])).filter(Boolean)
        : [];
      seen.add(id);
      items.push({ id, href: id, title, image: img ? absoluteURL(attribute(img[0], "src")) : "", genres });
    }
    return items;
  }

  // Total page count from the pager's <select> ("3/10"), or from the highest
  // numbered pager link.
  function pagerTotal(html) {
    const select = Array.from(String(html).matchAll(/<option\b[^>]*>\s*(\d+)\s*\/\s*(\d+)\s*<\/option>/gi));
    if (select.length) return Number(select[select.length - 1][2]);
    const numbers = Array.from(String(html).matchAll(/class=["']page-number["'][^>]*>\s*(\d+)\s*</gi)).map((m) => Number(m[1]));
    return numbers.length ? Math.max(...numbers) : 1;
  }

  function feedName(query) {
    const match = String(query || "").match(/^__feed:(\w+)$/);
    return match && SITE.feeds[match[1]] ? match[1] : null;
  }

  function feedURL(feed, page) {
    const base = `${BASE_URL}/${SITE.feeds[feed].path}/`;
    return page > 1 ? `${base}${page}.htm` : base;
  }

  function searchURL(query, page) {
    const text = encodeURIComponent(String(query || "").trim().slice(0, 150)).replace(/%20/g, "+");
    const excludes = SITE.serverExcludedGenres.map((genre) => `&genres%5B${encodeURIComponent(genre)}%5D=2`).join("");
    return `${BASE_URL}/search?${page > 1 ? `page=${page}&` : ""}name=${text}${excludes}&advopts=1`;
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const feed = feedName(query);
    if (!feed && !String(query || "").trim()) return { items: [], hasMore: false };
    const html = await fetchDirect(feed ? feedURL(feed, currentPage) : searchURL(query, currentPage), {
      maxBytesHint: 2 * 1024 * 1024,
      allow404: currentPage > 1,
    });
    if (html === null) return { items: [], hasMore: false };
    const raw = parseCards(html);
    if (!raw.length) {
      const recognised = !feed && /No Manga Series/i.test(html);
      if (!recognised && !(feed && currentPage > 1)) {
        throw new Error(`${SITE.name} ${feed ? "listing" : "search"} page was not recognised (no results markup).`);
      }
    }
    // Cheap pre-filter from the (truncated) card genres, then the real gate.
    const candidates = raw.filter((item) => !blockedGenre(item.genres));
    const verified = await verifyItems(candidates);
    const items = verified.map(({ genres, ...item }) => item);
    const total = pagerTotal(html);
    return { items, hasMore: currentPage < total && raw.length > 0 };
  }

  // --- details ------------------------------------------------------------------

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    const { parsed, verdict } = await fetchTitle(href);
    rememberVerdict(seriesSlug(href), verdict);
    if (!verdict.ok) throw verdictError(verdict);
    const genres = parsed.genres;
    return {
      id: href,
      href,
      url: href,
      title: parsed.title,
      description: parsed.description,
      image: parsed.image,
      authors: parsed.authors,
      author: parsed.authors.join(", "),
      artists: parsed.artists,
      genres,
      status: parsed.status,
      alternativeTitles: parsed.alternative ? parsed.alternative.split(/\s*;\s*/).filter(Boolean) : [],
    };
  }

  // --- chapters -----------------------------------------------------------------

  function parseChaptersHTML(html, seriesURL) {
    const text = String(html);
    const start = text.search(/<ul\b[^>]*class=["']chapter_list["']/i);
    if (start < 0) return [];
    const end = text.indexOf("</ul>", start);
    const region = text.slice(start, end < 0 ? undefined : end);
    const seriesPrefix = normalizedSeriesURL(seriesURL).toLowerCase();
    const chapters = [];
    const seen = new Set();
    for (const row of region.split(/<li>/i).slice(1)) {
      const link = row.match(/<a\b[^>]*href=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      let id;
      try { id = normalizedChapterURL(absoluteURL(link[2])); } catch (_) { continue; }
      if (!id.toLowerCase().startsWith(seriesPrefix) || seen.has(id)) continue;
      const name = stripHTML(link[3]);
      const afterLink = row.slice(row.indexOf(link[0]) + link[0].length);
      const subtitle = afterLink.match(/<span>([\s\S]*?)<\/span>/i);
      const date = afterLink.match(/<span\b[^>]*class=["']time["'][^>]*>([\s\S]*?)<\/span>/i);
      const extra = subtitle ? stripHTML(subtitle[1]) : "";
      const title = extra && !name.includes(extra) ? `${name} - ${extra}` : name;
      if (!title) continue;
      seen.add(id);
      chapters.push({
        id,
        href: id,
        url: id,
        title,
        number: chapterNumber(id, name),
        releaseDate: date ? parseDate(date[1]) : null,
        language: SITE.language,
      });
    }
    return chapters;
  }

  async function extractChapters(id) {
    const href = normalizedSeriesURL(id);
    const { html, verdict } = await fetchTitle(href);
    rememberVerdict(seriesSlug(href), verdict);
    if (!verdict.ok) throw verdictError(verdict);
    const chapters = parseChaptersHTML(html, href);
    if (!chapters.length) throw new Error(`${SITE.name} returned no chapters for this series.`);
    return chapters;
  }

  // --- images -------------------------------------------------------------------

  function pageImageURL(html) {
    const tag = String(html).match(/<img\b[^>]*\bid=["']image["'][^>]*>/i);
    if (!tag) return "";
    const url = absoluteURL(attribute(tag[0], "src"));
    return url.startsWith("https://") ? url : "";
  }

  function totalPages(html) {
    const match = String(html).match(/\bvar\s+total_pages\s*=\s*(\d+)/i);
    return match ? Number(match[1]) : null;
  }

  function imageEntry(url) {
    return { url, headers: { Accept: "image/avif,image/webp,image/*,*/*", Referer: SITE.imageReferer } };
  }

  // Long-strip chapters: <div id="viewer" class="read_img"> holds one
  // <img class="image"> per page and has no paged "total_pages" script.
  function webtoonImages(html) {
    const text = String(html);
    const start = text.search(/<div\b[^>]*\bid=["']viewer["']/i);
    if (start < 0 || /<img\b[^>]*\bid=["']image["']/i.test(text)) return [];
    const urls = [];
    const seen = new Set();
    for (const tag of text.slice(start).matchAll(/<img\b[^>]*\bclass=["']image["'][^>]*>/gi)) {
      const url = absoluteURL(attribute(tag[0], "src"));
      if (!url.startsWith("https://") || seen.has(url)) continue;
      seen.add(url);
      urls.push(url);
    }
    return urls;
  }

  async function extractImages(id) {
    const href = normalizedChapterURL(id);
    const seriesURL = href.replace(/\/(?:v[0-9a-z.]+\/)?c[0-9]+(?:\.[0-9]+)?\/$/i, "/");
    // Gate on the owning title (cached per session after the first check).
    const verdict = await verdictForSlug(seriesSlug(seriesURL));
    if (!verdict.ok) throw verdictError(verdict);

    const first = await fetchDirect(href, { maxBytesHint: 2 * 1024 * 1024 });
    // Webtoon-style chapters list every image on the one chapter page.
    const longStrip = webtoonImages(first);
    if (longStrip.length) {
      const advertised = totalPages(first);
      if (advertised && advertised !== longStrip.length) {
        throw new Error(`${SITE.name} chapter lists ${longStrip.length} images for ${advertised} pages; refusing a partial chapter.`);
      }
      return longStrip.map(imageEntry);
    }
    const total = totalPages(first);
    const firstURL = pageImageURL(first);
    if (!total || !firstURL) {
      throw new Error(`${SITE.name} chapter returned no readable pages.`);
    }
    if (total > SITE.maxChapterPages) {
      throw new Error(`${SITE.name} chapter advertises an implausible page count (${total}).`);
    }
    const urls = new Array(total).fill("");
    urls[0] = firstURL;
    const numbers = Array.from({ length: total - 1 }, (_, i) => i + 2);
    await mapLimit(numbers, 2, async (number) => {
      const html = await fetchDirect(`${href}${number}.html`, { maxBytesHint: 2 * 1024 * 1024 });
      const url = pageImageURL(html);
      if (!url) throw new Error(`${SITE.name} chapter page ${number} had no image; refusing a partial chapter.`);
      urls[number - 1] = url;
    });
    const seen = new Set();
    const pages = [];
    for (const url of urls) {
      if (!url || seen.has(url)) continue;
      seen.add(url);
      pages.push(imageEntry(url));
    }
    if (pages.length !== total) {
      throw new Error(`${SITE.name} chapter returned ${pages.length} distinct images for ${total} pages; refusing a partial chapter.`);
    }
    return pages;
  }

  // --- discovery ----------------------------------------------------------------

  async function discoveryHome() {
    const sections = [];
    for (const [feed, config] of Object.entries(SITE.feeds)) {
      const result = await searchResults(`__feed:${feed}`, 1);
      sections.push({ id: feed, title: config.title, items: result.items });
    }
    return { sections };
  }

  async function discoveryFeed(feedID, page = 1) {
    const requested = String(feedID || "").toLowerCase();
    const feed = SITE.feeds[requested] ? requested : Object.keys(SITE.feeds)[0];
    return searchResults(`__feed:${feed}`, page);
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
