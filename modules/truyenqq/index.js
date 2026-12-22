"use strict";

(() => {
  // TruyenQQ (truyenqq.com -> truyenqqko.com): Vietnamese manga/manhua/manhwa,
  // custom PHP site, fetchv2 only, no browser User-Agent needed.
  //
  //   search     POST /frontend/search/search   (form: search=<q>&type=0) -> <li> hits, no paging
  //   feeds      GET  /tim-kiem-nang-cao[/trang-N]?status=-1&country=0&sort=<n>&category=
  //                   &notcategory=<adult genre ids>&minchapter=0  (the site's own genre exclusion)
  //   title      GET  /truyen-tranh/<slug>-<id>             (genres, details, full chapter list)
  //   chapter    GET  /truyen-tranh/<slug>-<id>-chap-<n>    (div#page_N > img.lazy[data-original])
  //
  // CONTENT GATE. The site mixes adult material in (Ecchi, Mature, Adult, Smut,
  // Harem, Yaoi, Yuri, Doujinshi ...); several of those genres are hidden from
  // the public genre menu but exist and are used on title pages. Fail-closed:
  //   - feeds ask the site to exclude every adult genre id, AND require the
  //     card's own genre tags to be present and clean;
  //   - search hits carry no genres, so a reviewed snapshot (hidden ids = every
  //     title under an adult genre; clean ids = titles whose tags were read
  //     and clean) decides, and unknown ids are read on their own title page
  //     (at most SITE.maxLiveChecks per call, the rest stay hidden);
  //   - details, chapters and images never trust the snapshot: they re-read
  //     the title page (genres, age warning, age rating, title words).
  const SITE = {
    name: "TruyenQQ",
    baseURL: "https://truyenqqko.com",
    // The site's own image CDNs (page images and covers; Referer required).
    imageHostPattern: /^(?:[a-z0-9-]+\.)*(?:(?:hinhhinh|truyenvua|hinhtruyen)\.com|tintruyen\.net)$/i,
    language: "vi",
    minRequestSpacing: 1000,
    maxLiveChecks: 4,
    // Site genre ids excluded server-side from feeds (adult / sexual / BL / GL / harem ...).
    excludedGenreIDs: "48,50,68,97,47,70,75,45,86,98,96,66,73,94,93",
    feeds: {
      latest: { title: "Mới cập nhật", sort: 2 },
      popular: { title: "Xem nhiều", sort: 4 },
    },
    blockedGenres: [
      "adult", "mature", "smut", "ecchi", "hentai", "erotica", "pornographic", "porn", "nsfw",
      "lolicon", "shotacon", "yaoi", "yuri", "shoujo ai", "shounen ai", "boys love", "girls love",
      "harem", "gender bender", "doujinshi", "sexual violence", "lemon", "r 18", "r18", "18",
      "dam my", "sac hiep", "18+", "truyen 18",
    ],
  };

  const BASE_URL = SITE.baseURL.replace(/\/+$/, "");
  const HOST_PATTERN = "(?:www\\.)?truyenqq(?:ko)?\\.com";
  const HTML_HEADERS = { Accept: "text/html,application/xhtml+xml", Referer: `${BASE_URL}/` };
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
        .replace(/<\/p\s*>/gi, "\n")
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
      || /cf-browser-verification|id=["']challenge-form["']|\/cdn-cgi\/challenge-platform\/h\/[a-z]\/orchestrate|cf-turnstile|g-recaptcha/i.test(head);
  }

  async function fetchDirect(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${SITE.name} requires the fetchv2 bridge.`);
    const method = options.method || "GET";
    const cacheKey = `${method} ${url} ${options.body || ""}`;
    if (!options.noCache) {
      const cached = getCache.get(cacheKey);
      if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.body;
    }
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1000 * (attempt - 1));
      const spacingWait = lastRequestAt + SITE.minRequestSpacing - Date.now();
      if (spacingWait > 0) await sleep(spacingWait);
      lastRequestAt = Date.now();
      let response = null;
      try {
        response = await globalThis.fetchv2(
          url,
          { ...HTML_HEADERS, ...(options.headers || {}) },
          method,
          options.body || null,
          { followRedirects: true, maxBytesHint: options.maxBytesHint || null, responseClass: "html" },
        );
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        continue;
      }
      const status = Number(response && response.status);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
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

  // Strict RFC 3986 output: the app re-encodes with Swift URL(string:), which
  // rejects literal spaces, [ ], non-ASCII and bare "%". Valid %XX escapes are kept.
  function strictURL(input) {
    const hashAt = input.indexOf("#");
    const noFragment = hashAt >= 0 ? input.slice(0, hashAt) : input;
    return noFragment.replace(/%(?![0-9A-Fa-f]{2})/g, "%25").replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/g, (ch) => encodeURIComponent(ch).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`));
  }

  function absoluteURL(value) {
    const input = decodeEntities(String(value || "")).trim();
    if (!input) return "";
    if (input.startsWith("https://")) return strictURL(input);
    if (input.startsWith("//")) return strictURL(`https:${input}`);
    if (input.startsWith("/")) return strictURL(`${BASE_URL}${input}`);
    return "";
  }

  function imageHostAllowed(url) {
    try {
      return SITE.imageHostPattern.test(new URL(url).hostname);
    } catch (_) {
      return false;
    }
  }

  // --- identifiers -------------------------------------------------------------
  // series  https://truyenqqko.com/truyen-tranh/<slug>-<numeric id>
  // chapter https://truyenqqko.com/truyen-tranh/<slug>-<numeric id>-chap-<n>[-<part>]

  const SLUG = "[A-Za-z0-9][A-Za-z0-9._~%-]*?";

  function parseSeries(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https://${HOST_PATTERN})?\\/?truyen-tranh\\/(${SLUG})-([0-9]{1,9})\\/?(?:[?#]|$)`, "i"));
    return match ? { slug: match[1], num: Number(match[2]), key: `${match[1]}-${match[2]}` } : null;
  }

  function normalizedSeriesURL(value) {
    const series = parseSeries(value);
    if (!series) throw new Error(`Invalid ${SITE.name} series identifier.`);
    return `${BASE_URL}/truyen-tranh/${series.key}`;
  }

  function parseChapter(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https://${HOST_PATTERN})?\\/?truyen-tranh\\/(${SLUG})-([0-9]{1,9})-chap-([0-9]+(?:-[0-9]+)*)\\/?(?:[?#]|$)`, "i"));
    return match ? { slug: match[1], num: Number(match[2]), part: match[3], key: `${match[1]}-${match[2]}` } : null;
  }

  function normalizedChapterURL(value) {
    const chapter = parseChapter(value);
    if (!chapter) throw new Error(`Invalid ${SITE.name} chapter identifier.`);
    return `${BASE_URL}/truyen-tranh/${chapter.key}-chap-${chapter.part}`;
  }

  // --- content gate --------------------------------------------------------------

  function foldText(value) {
    return stripHTML(value).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d");
  }

  function normalizeGenre(value) {
    return foldText(value).replace(/[^a-z0-9]+/g, " ").trim();
  }

  const BLOCKED_GENRES = new Set(SITE.blockedGenres.map(normalizeGenre).filter(Boolean));

  // Substring screen on top of the exact list: any tag that merely contains an
  // adult marker (e.g. "Adult Comics", "Mature Themes") is refused.
  const BLOCKED_GENRE_FRAGMENT = /smut|ecchi|hentai|yaoi|yuri|loli|shota|erotic|porn|adult|mature|nsfw|sexual|nudity|lemon|incest|fetish|harem|doujin|dam my|sac hiep|r ?18|18 ?\+?$|^18/i;

  function blockedGenre(genres) {
    return (genres || []).find((genre) => {
      const normalized = normalizeGenre(genre);
      return BLOCKED_GENRES.has(normalized) || BLOCKED_GENRE_FRAGMENT.test(normalized);
    }) || null;
  }

  // Titles that carry harmless-looking tags can still be explicit, so the
  // title is also screened for explicit words (Vietnamese and romanised
  // Japanese). Deliberately broad: refusing an innocent title is acceptable.
  const ADULT_TITLE_WORDS = /(?:^|[^a-z])(?:lolicon|loli|shotacon|shota|hentai|ecchi|adult|adults|mature|porn|porno|pornographic|erotic|erotica|nsfw|sex|sexy|sexual|nude|nudes|naked|milf|incest|bdsm|fetish|r ?18|rule ?34|smut|lemon|harem|ero|eroge|oppai|futanari|netorare|ntr|sukebe|18 ?\+|khieu dam|dam dang|dam loan|dam duc|dam o|tinh duc|lam tinh|nguoi lon|goi cam|nong boi|khoa than|ham muon|loan luan|cuong hiep|hiep dam|nhuc duc|dam ma|hau cung|nu no le|no le tinh|xxx|choi thuoc|dem dau tien)(?:[^a-z]|$)/;

  // "<n> tuổi" + wife/night in a title ("Cuộc sống về đêm của người vợ 18 tuổi").
  const SUGGESTIVE_TITLE = /(?:\b(?:vo|dem|ban dem)\b[^|]*\b18 tuoi\b|\b18 tuoi\b[^|]*\b(?:vo|dem)\b)/;

  function assertAllowedTitleText(text) {
    const value = foldText(text).replace(/[_-]+/g, " ");
    if (ADULT_TITLE_WORDS.test(value) || SUGGESTIVE_TITLE.test(value)) {
      throw new Error(`${SITE.name} title "${stripHTML(text)}" contains an explicit word and is not available in this module (adult content is excluded).`);
    }
  }

  // Vietnamese wording screen for descriptions, alternative titles and the fact
  // sheet. Runs on NFC lower-case text with Unicode word edges so that "đam mê"
  // or "đặc sắc" are not confused with "dâm" / "sắc". Deliberately broad: a
  // refused innocent title is acceptable, a shown coercive/sexual one is not.
  const EDGE_BEFORE = "(?<![\\p{L}\\p{N}])";
  const EDGE_AFTER = "(?![\\p{L}\\p{N}])";
  const ADULT_DESC_VI = new RegExp(`${EDGE_BEFORE}(?:18\\s*\\+|r\\s*-?\\s*18|(?:làm|chuyện|truyện|nội dung|phim|cảnh|dành cho|trò) người lớn|người lớn (?:18|hóa)|ấy ấy|hiến thân|món đồ chơi|đồ chơi tình|làm tình|quan hệ (?:tình dục|xác thịt|thể xác|thân xác|ngoài luồng|bất chính|nam nữ|giường chiếu|qua đêm|một đêm|tình một đêm)|(?:họ|hai người|bọn họ|cả hai|ấy|anh ta|cô ta|hắn) (?:đã )?quan hệ với|dâm|sắc dục|sắc tình|háo sắc|dâm sắc|xxx|đêm đầu tiên|chơi thuốc|h nặng|cưỡng ép|cưỡng bức|cưỡng hiếp|bán thân|nô lệ tình|chiếm hữu cơ thể|khiêu dâm|gợi cảm|ân ái|giường chiếu|động phòng|tình một đêm)${EDGE_AFTER}`, "u");

  // Folded word list for prose: the bare "người lớn" (adult / grown-up) is too
  // common in innocent text, the Vietnamese pattern above covers its adult senses.
  const ADULT_PROSE_WORDS = new RegExp(ADULT_TITLE_WORDS.source.replace("|nguoi lon", "").replace("|ham muon", "").replace("|shota|", "|"));

  function assertAllowedWording(text, what) {
    const raw = stripHTML(text).normalize("NFC").toLowerCase();
    if (ADULT_DESC_VI.test(raw) || ADULT_PROSE_WORDS.test(foldText(raw).replace(/[_-]+/g, " "))) {
      throw new Error(`${SITE.name} ${what} contains an explicit word or coercive/sexual wording and is not available in this module (adult content is excluded).`);
    }
  }

  function infoBlockOf(html) {
    const block = String(html).match(/<div\b[^>]*class=["'][^"']*\bstory-detail-info\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    return block ? block[1] : "";
  }

  // Prose of the intro block. The page may or may not have <h3> headings; the
  // fact sheet ("Tên gốc: ...") and the site's generic SEO paragraphs are dropped.
  function descriptionFromTitlePage(html) {
    const paragraphs = Array.from(infoBlockOf(html).matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)).map((m) => stripHTML(m[1])).filter(Boolean);
    const prose = paragraphs.filter((text) => !/(?:^|\n)\s*(?:Tên gốc|Tên tiếng Anh|Tên gọi khác|Tác giả nguyên tác|Họa sĩ)\s*:/i.test(text)
      && !/là một trong những tác phẩm nổi bật/i.test(text)
      && !/^Kể từ khi ra mắt/i.test(text)
      && !/^Không chỉ hấp dẫn ở cốt truyện/i.test(text)
      && !/^Theo dõi .{1,120} trên /i.test(text));
    return prose.join("\n\n").slice(0, 1500);
  }

  // Genres of a card: <p class="blue">Tag</p> inside the hidden hover block.
  function cardGenres(block) {
    const list = String(block).match(/<div\b[^>]*class=["']list-tags["'][^>]*>([\s\S]*?)<\/div>/i);
    if (!list) return [];
    return Array.from(list[1].matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)).map((m) => stripHTML(m[1])).filter(Boolean);
  }

  function genresFromTitlePage(html) {
    const genres = [];
    const menu = String(html).match(/<ul\b[^>]*class=["'][^"']*\blist01\b[^"']*["'][^>]*>([\s\S]*?)<\/ul>/i);
    if (menu) for (const m of menu[1].matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)) genres.push(stripHTML(m[1]));
    const ld = String(html).match(/"genre"\s*:\s*(\[[^\]]*\])/);
    if (ld) {
      try { for (const g of JSON.parse(ld[1])) genres.push(stripHTML(String(g))); } catch (_) { /* ignore */ }
    }
    const unique = [];
    for (const genre of genres) if (genre && !unique.some((g) => g.toLowerCase() === genre.toLowerCase())) unique.push(genre);
    return unique;
  }

  function checkTitlePage(html, key) {
    if (!/class=["'][^"']*\bbook_detail\b/i.test(html)) {
      throw new Error(`${SITE.name} title page was not recognised.`);
    }
    if (key) assertAllowedTitleText(key);
    const heading = String(html).match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    if (heading) assertAllowedTitleText(stripHTML(heading[1]));
    // Description, alternative titles and fact sheet (whole intro block).
    assertAllowedWording(infoBlockOf(html), "description");
    assertAllowedWording(heading ? heading[1] : "", "title");
    const genres = genresFromTitlePage(html);
    if (!genres.length) {
      throw new Error(`${SITE.name} title has no readable genre list, so it cannot be checked and is not available (adult content is excluded).`);
    }
    // The site's own age warning banner and age rating.
    if (/class=["'][^"']*\bwarning-info\b/i.test(html)) {
      throw new Error(`${SITE.name} title carries the site's age warning and is not available in this module (adult/mature content is excluded).`);
    }
    const age = String(html).match(/fa-child[\s\S]{0,200}?<p\b[^>]*class=["'][^"']*col-xs-9[^"']*["'][^>]*>\s*([0-9]{1,2})\s*\+/i);
    if (age && Number(age[1]) >= 16) {
      throw new Error(`${SITE.name} title is rated ${age[1]}+ and is not available in this module (adult/mature content is excluded).`);
    }
    const hit = blockedGenre(genres);
    if (hit) {
      throw new Error(`${SITE.name} title is tagged "${hit}" and is not available in this module (adult/mature content is excluded).`);
    }
    return genres;
  }

  const REFUSAL = /tagged|genre list|explicit word|age warning|rated \d+\+|not recognised/i;

  function assertAllowedTitlePage(html, key) {
    try {
      return checkTitlePage(html, key);
    } catch (error) {
      // A refusal found live overrides the shipped snapshot for this session.
      if (key && REFUSAL.test(String(error && error.message))) rememberVerdict(key, false);
      throw error;
    }
  }

  const VERDICT_TTL = 30 * 60 * 1000;
  const verdicts = new Map();

  async function titlePage(key) {
    return fetchDirect(`${BASE_URL}/truyen-tranh/${key}`, { maxBytesHint: 6 * 1024 * 1024 });
  }

  function rememberVerdict(key, allowed) {
    const id = key.toLowerCase();
    if (verdicts.size >= 600) verdicts.delete(verdicts.keys().next().value);
    verdicts.set(id, { at: Date.now(), allowed });
  }

  function cachedVerdict(key) {
    const known = verdicts.get(key.toLowerCase());
    return known && Date.now() - known.at < VERDICT_TTL ? known : null;
  }

  // true = verified clean, false = adult/unverifiable. Never throws for a
  // title-level problem, so one bad title cannot hide the rest of a page; a
  // challenge page still throws.
  async function titleIsAllowed(key) {
    const known = cachedVerdict(key);
    if (known) return known.allowed;
    let allowed = false;
    try {
      assertAllowedTitlePage(await titlePage(key), key);
      allowed = true;
    } catch (error) {
      if (/bot-check/i.test(String(error && error.message))) throw error;
      if (!REFUSAL.test(String(error && error.message))) return false; // transient: refuse, do not cache
    }
    rememberVerdict(key, allowed);
    return allowed;
  }

  // Search hits carry no genres: snapshot hidden -> drop, snapshot clean ->
  // keep, otherwise read the title page (at most SITE.maxLiveChecks per call,
  // `budget` is shared by everything one call does) or hide.
  async function filterAllowed(items, budget) {
    const kept = [];
    for (const item of items) {
      const series = parseSeries(item.id);
      if (!series) continue;
      try { assertAllowedTitleText(`${item.title} ${series.slug}`); } catch (_) { continue; }
      if (SNAPSHOT_HIDDEN.has(series.num)) continue;
      const known = cachedVerdict(series.key);
      if (known) {
        if (known.allowed) kept.push(item);
        continue;
      }
      if (SNAPSHOT_CLEAN.has(series.num)) { kept.push(item); continue; }
      if (SNAPSHOT_UNTAGGED.has(series.num)) continue;
      if (budget.checks >= SITE.maxLiveChecks) continue;
      budget.checks += 1;
      if (await titleIsAllowed(series.key)) kept.push(item);
    }
    return kept;
  }

  // --- listings and search ---------------------------------------------------------

  function makeItem(href, title, imageTag, chapter) {
    let id;
    try { id = normalizedSeriesURL(absoluteURL(href)); } catch (_) { return null; }
    const name = stripHTML(title);
    if (!name) return null;
    const rawImage = imageTag ? absoluteURL(attribute(imageTag, "src")) : "";
    const image = rawImage && imageHostAllowed(rawImage) ? rawImage : "";
    return { id, href: id, title: name, image, latestChapter: chapter || "" };
  }

  // Feed cards: <li><div class="book_avatar">..<div class="book_name"><h3><a title href>..
  function parseCards(html) {
    const start = String(html).search(/<ul\b[^>]*class=["'][^"']*\blist_grid\b/i);
    if (start < 0) return [];
    const region = String(html).slice(start);
    const items = [];
    const seen = new Set();
    for (const block of region.split(/<li>\s*<div class="book_avatar">/i).slice(1)) {
      const link = block.match(/<div\b[^>]*class=["'][^"']*\bbook_name\b[^"']*["'][^>]*>\s*<h3>\s*<a\b[^>]*href=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      const img = block.match(/<img\b[^>]*>/i);
      const last = block.match(/<div\b[^>]*class=["']last_chapter["'][^>]*>\s*<a\b[^>]*>([\s\S]*?)<\/a>/i);
      if (!last) continue; // a title without any chapter is not readable
      const item = makeItem(link[2], link[3], img ? img[0] : "", stripHTML(last[1]));
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      item.genres = cardGenres(block);
      items.push(item);
    }
    return items;
  }

  function hasNextPage(html, page) {
    return new RegExp(`/trang-${page + 1}\\b`).test(String(html));
  }

  // Quick-search hits: <li><a href=".../truyen-tranh/slug-id"><div class="search_avatar"><img ..>
  // <div class="search_info"><p class="name">Title</p>..<p>Chương N</p>
  function parseSearchHTML(html) {
    const items = [];
    const seen = new Set();
    for (const block of String(html).split(/<li\b[^>]*>/i).slice(1)) {
      const link = block.match(/<a\b[^>]*href=(["'])([^"']+)\1/i);
      const name = block.match(/<p\b[^>]*class=["']name["'][^>]*>([\s\S]*?)<\/p>/i);
      if (!link || !name) continue;
      const img = block.match(/<img\b[^>]*>/i);
      const paragraphs = Array.from(block.matchAll(/<p\b(?![^>]*class=["']name)[^>]*>([\s\S]*?)<\/p>/gi)).map((m) => stripHTML(m[1])).filter(Boolean);
      const item = makeItem(link[2], name[1], img ? img[0] : "", paragraphs[paragraphs.length - 1] || "");
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
    return items;
  }

  function feedName(query) {
    const match = String(query || "").match(/^__feed:(\w+)$/);
    return match && SITE.feeds[match[1]] ? match[1] : null;
  }

  function feedURL(feed, page) {
    const pager = page > 1 ? `/trang-${page}` : "";
    return `${BASE_URL}/tim-kiem-nang-cao${pager}?status=-1&country=0&sort=${SITE.feeds[feed].sort}&category=&notcategory=${SITE.excludedGenreIDs}&minchapter=0`;
  }

  function publicItem(item) {
    return { id: item.id, href: item.href, title: item.title, image: item.image };
  }

  async function feedPage(feed, page, budget) {
    const html = await fetchDirect(feedURL(feed, page), { maxBytesHint: 2 * 1024 * 1024 });
    if (!/class=["']list_grid_out["']/i.test(html)) throw new Error(`${SITE.name} listing page was not recognised.`);
    const raw = parseCards(html);
    if (!raw.length && !/class=["']list_grid grid["']/i.test(html)) throw new Error(`${SITE.name} listing page was not recognised (no results markup).`);
    const kept = [];
    let leaked = 0;
    for (const item of raw) {
      const series = parseSeries(item.id);
      try { assertAllowedTitleText(`${item.title} ${series.slug}`); } catch (_) { continue; }
      if (SNAPSHOT_HIDDEN.has(series.num)) { leaked += 1; continue; }
      if (item.genres.length) {
        // The card's own tags must be clean (they are the site's marker).
        if (blockedGenre(item.genres)) { leaked += 1; continue; }
        kept.push(item);
        continue;
      }
      // No tags on the card: unknown, so snapshot or a live check, else hidden.
      const known = cachedVerdict(series.key);
      if (known) { if (known.allowed) kept.push(item); continue; }
      if (SNAPSHOT_CLEAN.has(series.num)) { kept.push(item); continue; }
      if (SNAPSHOT_UNTAGGED.has(series.num)) continue;
      if (budget.checks >= SITE.maxLiveChecks) continue;
      budget.checks += 1;
      if (await titleIsAllowed(series.key)) kept.push(item);
    }
    // If the site stopped honouring the exclusion, hidden titles show up here:
    // refuse the whole page rather than serve a mixed listing.
    if (leaked > 2) throw new Error(`${SITE.name} listing is no longer filtering adult genres; refusing it (adult content is excluded).`);
    return { items: kept.map(publicItem), hasNext: hasNextPage(html, page) };
  }

  async function searchResults(query, page = 1, options = {}) {
    const currentPage = Math.max(1, Number(page) || 1);
    const feed = feedName(query);
    const budget = options.budget || { checks: 0 };
    if (feed) {
      const result = await feedPage(feed, currentPage, budget);
      return { items: result.items, hasMore: result.hasNext };
    }
    const text = String(query || "").trim().slice(0, 200);
    if (!text) return { items: [], hasMore: false };
    // The quick search answers one page (about 20 hits) and has no paging.
    if (currentPage > 1) return { items: [], hasMore: false };
    const html = await fetchDirect(`${BASE_URL}/frontend/search/search`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "X-Requested-With": "XMLHttpRequest",
        Accept: "*/*",
      },
      body: `search=${encodeURIComponent(text)}&type=0`,
      maxBytesHint: 1024 * 1024,
    });
    const raw = parseSearchHTML(html);
    if (!raw.length && !/class=["']no_result["']/i.test(html)) {
      throw new Error(`${SITE.name} search answer was not recognised (no results markup).`);
    }
    return { items: (await filterAllowed(raw, budget)).map(publicItem), hasMore: false };
  }

  // --- details -----------------------------------------------------------------------

  function parseDetailsHTML(html, id) {
    const genres = assertAllowedTitlePage(html, parseSeries(id).key);
    const heading = String(html).match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    const title = stripHTML((heading || [])[1] || "");
    if (!title) throw new Error(`${SITE.name} details did not contain a title.`);
    const cover = String(html).match(/<div\b[^>]*class=["']book_avatar["'][^>]*>\s*<img\b[^>]*>/i);
    const rawImage = cover ? absoluteURL(attribute(cover[0].slice(cover[0].indexOf("<img")), "src")) : "";
    const image = rawImage && imageHostAllowed(rawImage) ? rawImage : "";
    const authorRow = String(html).match(/<li\b[^>]*class=["'][^"']*\bauthor\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/i);
    const authors = authorRow
      ? Array.from(new Set(Array.from(authorRow[1].matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)).map((m) => stripHTML(m[1])).filter((v) => v && v !== "-")))
      : [];
    const statusRow = String(html).match(/<li\b[^>]*class=["'][^"']*\bstatus\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/i);
    const statusCells = statusRow ? Array.from(statusRow[1].matchAll(/<p\b[^>]*class=["'][^"']*col-xs-9[^"']*["'][^>]*>([\s\S]*?)<\/p>/gi)) : [];
    const rawStatus = statusCells.length ? stripHTML(statusCells[0][1]) : "";
    const status = rawStatus || "Unknown";
    const description = descriptionFromTitlePage(html);
    return { id, href: id, url: id, title, description, image, authors, author: authors.join(", "), genres, status };
  }

  // --- chapters ----------------------------------------------------------------------

  function parseChaptersHTML(html, seriesURL) {
    const series = parseSeries(seriesURL);
    const seriesPrefix = `${BASE_URL}/truyen-tranh/${series.key}-chap-`.toLowerCase();
    const list = String(html).match(/<div\b[^>]*class=["'][^"']*\bworks-chapter-list\b[^"']*["'][^>]*>([\s\S]*?)<div\b[^>]*class=["'][^"']*\bclear\b/i)
      || String(html).match(/<div\b[^>]*class=["'][^"']*\bworks-chapter-list\b[^"']*["'][^>]*>([\s\S]*)/i);
    if (!list) return [];
    const chapters = [];
    const seen = new Set();
    for (const row of list[1].split(/<div\b[^>]*class=["'][^"']*\bworks-chapter-item\b[^"']*["'][^>]*>/i).slice(1)) {
      // Paid / locked / early-access rows (none seen so far) are never listed.
      if (/\b(?:vip|locked|fa-lock|icon-lock|premium|paid|coin)\b/i.test(row.replace(/<a\b[^>]*href=[^>]*>/gi, "<a>"))) continue;
      const link = row.match(/<a\b[^>]*href=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      let id;
      try { id = normalizedChapterURL(absoluteURL(link[2])); } catch (_) { continue; }
      if (!id.toLowerCase().startsWith(seriesPrefix) || seen.has(id.toLowerCase())) continue;
      const part = id.slice(seriesPrefix.length);
      const date = row.match(/time-chap[^>]*>\s*([0-9]{1,2})\/([0-9]{1,2})\/([0-9]{4})/i);
      const number = /^[0-9]+(?:-[0-9]+)?$/.test(part) ? Number(part.replace("-", ".")) : null;
      const title = stripHTML(link[3]);
      seen.add(id.toLowerCase());
      chapters.push({
        id,
        href: id,
        url: id,
        title: title || `Chương ${part.replace("-", ".")}`,
        number,
        releaseDate: date ? `${date[3]}-${date[2].padStart(2, "0")}-${date[1].padStart(2, "0")}` : null,
        language: SITE.language,
      });
    }
    return chapters;
  }

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    assertAllowedTitleText(parseSeries(href).slug);
    return parseDetailsHTML(await titlePage(parseSeries(href).key), href);
  }

  async function extractChapters(id) {
    const href = normalizedSeriesURL(id);
    const key = parseSeries(href).key;
    assertAllowedTitleText(key);
    const page = await titlePage(key);
    assertAllowedTitlePage(page, key);
    // A cut-off body would silently drop the oldest chapters: require the
    // chapter list to be present and the document to end.
    if (!/works-chapter-list/i.test(page) || !/<\/html>\s*$/i.test(page)) {
      throw new Error(`${SITE.name} chapter list was incomplete or not recognised.`);
    }
    const chapters = parseChaptersHTML(page, href);
    if (!chapters.length) throw new Error(`${SITE.name} returned no chapters for this series.`);
    return chapters;
  }

  // --- images --------------------------------------------------------------------------

  function parseImagesHTML(html, seriesNum) {
    const pages = [];
    const seen = new Set();
    let rejected = 0;
    const pattern = /<div\b[^>]*\bid=["']page_[0-9]+["'][^>]*class=["'][^"']*\bpage-chapter\b[^"']*["'][^>]*>\s*<img\b[^>]*>/gi;
    let match;
    while ((match = pattern.exec(String(html))) !== null) {
      const tag = match[0].slice(match[0].indexOf("<img"));
      const url = absoluteURL(attribute(tag, "data-original") || attribute(tag, "src"));
      if (!url || !imageHostAllowed(url)) { rejected += 1; continue; }
      // Page files live under /<series id>/<chapter>/ on the image host.
      const first = new URL(url).pathname.split("/").filter(Boolean)[0];
      if (first !== String(seriesNum)) { rejected += 1; continue; }
      if (seen.has(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { Accept: "image/avif,image/webp,image/*,*/*", Referer: `${BASE_URL}/` } });
    }
    return { pages, rejected };
  }

  async function extractImages(id) {
    const href = normalizedChapterURL(id);
    const chapter = parseChapter(href);
    assertAllowedTitleText(chapter.key);
    // The chapter page carries no genres; re-check the owning title first.
    assertAllowedTitlePage(await titlePage(chapter.key), chapter.key);
    const html = await fetchDirect(href, { maxBytesHint: 4 * 1024 * 1024 });
    // Ownership: the page must name the very series that passed the check.
    const owner = String(html).match(/<h1\b[^>]*class=["'][^"']*detail-title[^"']*["'][^>]*>\s*<a\b[^>]*href=(["'])([^"']+)\1/i);
    const ownerSeries = owner ? parseSeries(absoluteURL(owner[2])) : null;
    if (!ownerSeries || ownerSeries.num !== chapter.num) {
      throw new Error(`${SITE.name} chapter does not belong to the selected title.`);
    }
    if (!/page-chapter/i.test(html)) throw new Error(`${SITE.name} chapter page was not recognised.`);
    const { pages, rejected } = parseImagesHTML(html, chapter.num);
    if (!pages.length) throw new Error(`${SITE.name} chapter returned no readable pages${rejected ? " (images are hosted outside the allowed hosts)" : ""}.`);
    if (rejected) throw new Error(`${SITE.name} chapter has ${rejected} page(s) on an unsupported host or path; refusing a partial chapter.`);
    return pages;
  }

  // --- discovery -----------------------------------------------------------------------

  async function discoveryHome() {
    const sections = [];
    const budget = { checks: 0 };
    for (const [feed, config] of Object.entries(SITE.feeds)) {
      const result = await searchResults(`__feed:${feed}`, 1, { budget });
      sections.push({ id: feed, title: config.title, items: result.items });
    }
    return { sections };
  }

  async function discoveryFeed(feedID, page = 1) {
    const requested = String(feedID || "").toLowerCase();
    const feed = SITE.feeds[requested] ? requested : Object.keys(SITE.feeds)[0];
    return searchResults(`__feed:${feed}`, page);
  }

  // SNAPSHOT-BEGIN
  // Reviewed 2026-12-22 from the site's own listings: 1631 titles (plus 2 hidden after a description review: ids 4073, 8077, 3625, 12754) under an adult genre (Ecchi, Mature, Adult, Harem, Yaoi, Yuri, Gender Bender, Doujinshi, Shounen/Shoujo Ai, Dam My) are hidden;
  // 2874 titles with no genre tags at all are hidden (unverifiable); 14888 titles whose tags were read and clean are listed. Ids are delta-coded base36.
  const SNAPSHOT = {"reviewed": "2026-12-22", "hidden": "6h,1m,4,v,o,e,5,k,1,7,2,2,c,r,5,c,o,m,1,2,j,4,1m,9,4,m,g,4,3u,7,3,e,b,y,2,1l,5,x,6,m,7,5,5,1,3,22,6,1k,n,2,v,7,e,u,o,3,4,6,1,2,j,q,g,2,m,3,2,u,g,9,26,6,q,7,2,g,h,13,e,1c,5,b,j,v,1e,h,6,5,1e,s,4,i,1,12,1,q,p,c,25,1z,a,j,2,7,s,a,8,2,v,h,9,12,8,b,16,1,6,v,14,1,1l,1b,3,e,a,7,i,2a,4d,23,2,t,p,y,9,2,3,9,m,c,7,e,k,b,1f,5,5,3,1,2,4,6,a,1u,4,g,g,2u,1f,3e,1,1,1h,v,h,1,g,8,10,f,1f,4,2o,c,d,s,l,8,b,o,1,15,x,a,4,j,2,5,7,1,4,5,k,1b,3,3,h,4,1,p,2,9,1,1l,8,i,h,a,8,2,9,y,6,b,7,4,a,2,3,2,7,d,4,2,8,2,3,c,2,a,10,4,4,1,b,a,d,d,3,9,2,1,1,1,7,9,3,1,7,9,o,5,5,8,6,4,e,9,d,c,6,k,3,7,2,6,7,2,d,5,6,f,2,s,e,3,a,m,1,d,e,1,g,3,5,7,b,6,2,5,b,2,1,9,8,1,7,5,6,1,6,1,4,a,7,4,1,a,n,b,7,4,4,1,4,4,9,3,6,k,1,3,2,1,3,6,c,5,c,4,6,8,4,a,4,5,4,h,3,3,4,b,c,4,7,7,8,g,3,8,d,2,p,9,4,9,2,3,2,1,1,1,1,5,9,b,g,e,2,f,2,1,k,4,4,4,9,9,2,1,9,7,c,1,6,1,3,8,5,t,7,o,e,4,a,3,1,s,5,4,9,5,5,1,1,k,a,8,2,g,3,2,a,19,5,g,6,c,a,e,4,5,3,2,2,8,1,3,1,3,g,2,1i,1,d,6,4,2,1,8,4,k,a,n,5,9,u,4,2,2,6,1,p,f,h,1,a,1,i,6,9,6,2,9,1,4,6,7,2,a,f,3,m,c,1,7,2,6,3,x,5,6,7,6,s,5,4,2,8,k,5,3,1,4,5,1,1,6,2,j,a,1,3,6,8,1,4,2,d,a,2,1,b,e,d,9,b,6,j,1,e,1,1,1,1,8,d,1,1,j,2,m,4,j,1,4,2,q,8,3,e,2,4,e,b,l,p,11,1,c,1,3,4,5,1,8,7,g,9,1,5,i,8,f,2,5,3,1,16,2,3,2,k,v,o,4,n,2,k,1,1,7,l,3,6,3,1,f,7,9,g,2,7,5,e,4,1,d,d,9,b,2,i,a,c,3,5,b,d,1,d,3,5,3,1,2,a,1c,b,1,3,1,7,c,18,3,4,1,3,9,9,b,5,7,9,1,7,a,9,d,j,6,4,8,7,2,4,4,1,4,6,q,5,7,f,a,b,4,4,2,1,p,n,8,4,1,3,x,4,2,2,4,3,f,5,4,4,4,4,3,6,a,3,2,1,7,2,5,n,2,e,2,t,4,9,x,4,5,1,7,3,2,3,1,a,4,c,4,9,15,k,d,c,1,2,6,1,d,6,2,6,f,c,4,d,j,9,9,q,i,4,6,i,4,1,m,i,1,a,5,4,c,3,3,1c,8,2,2,3,2,v,2,4,3,1,4,f,1,1,1,6,2,b,q,2,l,4,3,c,4,9,9,3,a,f,g,1,b,2,l,3,3,b,5,6,4,3,b,3,6,3,6,h,a,3,6,2,a,e,8,2,1,7,6,1,3,b,2,f,5,1,h,2,c,4,5,l,f,g,1,6,5,28,u,f,14,7,o,5,1,3,1,1,9,h,15,6,l,7,3,c,7,6,3,j,9,r,r,6,1,1,4,5,d,7,7,3,1,c,k,3,15,w,4,12,7,8,g,7,2,e,3,c,h,2,4,6,1,4,1l,1,i,3,1,2,2,a,i,2,f,3,a,6,8,5,4,b,5,6,6,a,2,p,8,6,6,5,3,5,4,4,4,1,a,r,1,1,5,d,i,e,2,b,17,j,a,10,i,r,e,h,e,d,j,1,3,b,e,6,1,6,6,f,7,d,1,2,k,r,2,7,5,1,2,5,l,c,h,1g,9,2,b,g,f,1,4,7,9,j,8,f,2,h,r,1b,8,12,1,e,6,2,d,6,6,f,6,1,a,i,8,d,1,k,b,5,m,2,d,2,1,2,4,4,2,1,7,3,4,5,3,1,3,x,7,4,h,o,c,k,5,h,2,3,b,e,4,l,6,3,6,6,t,5,w,b,k,b,g,4,10,h,5,x,4,6,2,6,9,l,j,6,1,r,b,9,j,7,c,n,8,1,3,9,h,1,1,8,1q,f,v,4,5,1j,k,j,3,9,1,l,6,n,w,5,f,n,l,h,z,c,3,6,y,s,h,3,a,h,r,2,5,5,3,1n,g,a,8,f,c,z,4,3,y,k,5,9,e,4,3,1,o,b,n,f,14,2,o,4,8,12,i,i,5,x,m,15,11,i,h,6,21,2,1z,13,1,4,i,2,a,2,3,d,r,j,s,6,p,3,k,d,9,1,d,k,3,2,1q,d,2,5,4,4,6,d,1d,k,10,9,o,c,1,1g,6,u,h,j,5,c,2,a,1s,h,1,l,t,20,j,1c,1h,2,7,r,4,z,9,v,d,9,9,j,p,t,b,2,2,7,8,13,b,j,14,2,4,i,1,1,o,j,1c,1,e,l,g,1,9,10,6,b,2,3,h,1p,1x,u,9,t,9,4,e,1o,r,27,d,18,1,2,g,s,g,r,b,u,y,16,10,2,16,14,8,4,2e,o,7,18,1,1,40,13,a,2,c,8,u,y,1,1,9,2,16,8,2,2,5,1,2,1,d,3,q,5,1,a,2,1,1,b,3,n,e,a,1,e,p,5,2,4,1,d,6,j,7,3,1,c,6,1,q,1c,b,2j,a,m,5,5,1f,2,2p,b,2d,33,42,1f,1t,4g,1r,b,u,c,3e,j,1t,5e,3f,1,2p,17,51,3,3t,pe,6,e,4,r,10,2,1,2y,8,3,h,4,5,1,5,l,g,1,3,1d,4,6,7,5,2,2,1,2,c,14,1,2,1,1v,1p,2c,a,f,q,d,1l,l,1f,3,i,1,1,2,5,1,1,2a,2,k,a,3,1,2,2,2,4,5,2,d,1,2,2,5,2,3,1,e,3,1,5,1,r,d,6,1,1,3,11,g,7,1,w,1,9,1,2,4,2,1,3,1,3,3,9,2,2,8,1,1r,h,u,5,1,2,3,3,1,2,2,1,1,t,1,17,1o,1,d,1,1,1,1,1,3,6,1,1,3,2,4,1,1,1,2,1,3,2,8,1,2,1,6,1,2,1,4,2,3,b,2,4,3,4,3,b,2,8,5,2,6,2,3,2,4,3,1,2,1,6,1,b,c,b,j,m,6,32,16,7,4,2l,21,4,10,1n,1,1e,7,o,2,6,l,i,1j,e,2o,1,2d,5,q,1l,d,1,g,2,m,31,f,19,f,e,1r,1,o,m,f,q,1,1,1,17,5,j,1,1,w,8,50,u,s,e,y,l,2x,39,bn,2w,e6,n,b,59,1,r,1t,3x,ac,m,b,2,4,1,1,4,1,2,a,1,7,7,1,4,1,b,2,4,1,1,g,6,1,j,2", "untagged": "cjq,2,9,3,l,1,2,f,a,3,h,2,2,2,1,2,1,4,2,3,7,9,1i,1,1,1,1,1,1,2,3,1,4,1,1,1,2,3,1,6,3,1,1,1,6,1,2,7,5,9,7,2,1,1,2,1,1,1,1,7,2,1,2,1,2,5,4,2,8,3,2,1,28,u,2,1u,j,1i,k,8,j,l,2r,r,7,g,i,4,d,7,4,4,2,9,1,9,m,2,l,4,1,y,2,3,5,l,1d,9,g,d,9,d,j,y,ah,2i,1,2,1d,1,9,3,g,7,t,11,eh,r,1c,46,4,1i,1i,1c,6,9,g,b,36,2p,1c,f,w,13,c,5v,4i,f,4,h,a,k,6,1g,b,c,1q,1m,1r,k,9,e,p,1t,o,7,z,l,3,9,4,15,z,e,1,c,12,p,3,6,1,d,f,1,g,1i,41,7,4,u,6,1a,5,a,g,17,r,4,h,1k,7,5,6,b,y,2x,10,4,9,4,20,g,15,q,v,14,5,q,19,c,1l,5,26,p,2k,c,g,2a,3s,w,6,1c,m,12,l,3k,1c,b,27,10,6,j,f,i,k,6,9,1d,10,n,k,g,w,1s,1,o,q,3,2,2,9,6,3,4,9,a,2,18,6,2,1,3,3,1,2,3,1,2,9,1,1,1,1,1,5,1,2,1,1,1,3,2,1,1,1,1,1,3,1,1,2,2,2,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,3,1,2,1,3,3,1,3,1,3,1,1,1,1,1,2,1,2,1,a,2,3,1,1,1,1,3,3,4,1,3,4,1,1,1,1,2,1,1,5,1,1,1,1,1,1,6,1,1,1,1,1,1,1,4,1,4,1,1,1,2,1,1,1,1,1,3,1,2,1,1,2,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,3,1,1,1,1,1,1,1,4,5,5,3,5,1,1,1,1,1,1,1,2,9,4,1,1,2,1,1,3,1,2,1,1,3,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,4,1,3,1,1,1,1,2,8,2,1,1,1,4,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,2,1,2,1,2,1,1,2,1,1,1,1,1,b,1,2,1,1,1,1,1,1,1,2,2,1,1,2,1,1,1,1,1,1,1,2,1,1,1,2,1,1,2,1,1,1,1,1,1,2,1,1,1,2,1,1,1,1,1,2,1,2,1,1,1,1,2,1,1,2,1,1,1,1,g,3,2,1,1,1,4,1,1,1,1,2,1,1,1,1,1,1,1,1,1,2,1,2,2,1,1,1,2,1,1,1,2,2,1,1,1,1,1,4,5,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,2,1,1,1,2,1,1,1,1,2,1,1,1,1,1,1,2,7,5,3,1,1,1,1,1,1,1,1,1,1,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,3,1,3,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,5,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,2,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,2,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,2,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,6,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,2,1,1,1,1,1,3,1,1,1,1,1,1,1,1,1,1,3,1,1,1,2,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,2,2,1,1,2,1,1,1,1,1,1,3,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,6,1,1,1,1,1,1,1,1,3,5,1,3,1,1,1,1,1,1,1,1,1,1,4,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,3,1,1,1,1,1,2,2,1,1,1,1,1,2,1,1,1,1,1,1,1,1,8,1,1,5,1,1,3,1,3,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,2,1,2,1,1,1,2,1,1,2,1,1,1,1,3,1,3,1,1,1,1,3,2,1,2,1,1,1,2,1,1,5,1,1,1,1,1,1,2,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,3,1,1,2,1,1,1,1,1,1,1,1,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,3,3,1,1,1,3,1,1,1,2,1,1,2,2,1,2,1,1,1,1,1,3,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,2,1,1,1,1,1,1,1,1,2,3,1,4,1,1,1,1,1,1,2,1,9,3,1,1,1,2,2,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,6,1,1,1,1,1,1,1,1,2,1,1,8,1,1,1,1,1,1,1,1,1,1,2,1,2,1,1,1,1,2,1,1,1,3,2,1,1,3,1,1,2,1,1,1,1,4,1,1,1,1,1,1,d,3,1,2,1,1,1,2,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,4,1,1,1,1,1,1,2,1,3,1,1,3,1,1,1,2,1,1,1,1,1,1,1,5,1,1,2,1,1,2,1,1,1,1,2,2,1,1,2,1,2,4,2,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,2,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,4,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,2,1,2,1,2,1,2,1,1,1,4,1,1,1,1,1,1,1,3,1,1,1,1,1,2,1,1,1,1,1,6,1,1,1,1,1,2,1,1,1,2,1,1,2,2,1,1,1,2,2,1,2,1,3,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,6,1,4,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,5,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,2,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,2,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,3m,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,9,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,3,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,3,1,1,1,1,1,1,1,1,2,1,1,1,2,2,1,1,1,1,1,1,3,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,3,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,3,1,1,1,1,1,4,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,4,1,1,1,1,1", "clean": "3k,d,1d,4,3,2,h,2,2,1,1,2,1,2,2,3,2,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,c,1,1,1,1,2,1,1,1,1,1,1,1,1,4,1,1,1,1,1,2,1,2,1,1,2,2,1,2,1,1,2,1,3,1,2,1,1,1,1,1,1,1,3,2,1,2,2,1,2,2,1,2,1,2,1,1,2,1,2,1,1,2,2,1,1,1,1,1,3,1,1,4,3,1,4,1,1,3,1,3,1,1,2,3,1,4,2,2,3,1,1,2,1,1,1,1,3,1,2,3,1,1,1,1,1,1,1,1,1,1,1,5,1,1,1,2,1,1,1,2,1,1,5,1,1,1,4,1,1,1,1,1,3,5,1,1,3,5,2,1,1,1,2,1,2,1,1,1,1,1,1,2,4,2,2,1,1,2,1,1,2,1,1,1,1,3,2,1,1,2,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,2,1,1,3,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,4,2,3,1,1,1,2,4,3,1,1,2,1,1,5,9,2,2,3,1,1,1,6,w,1i,1,2,2,1,1,2,1,1,2,1,1,2,1,1,1,1,1,1,1,1,1,2,2,1,1,1,1,1,2,1,2,1,1,1,1,2,2,2,1,1,1,2,1,3,1,1,1,1,2,4,2,1,2,2,2,1,1,2,1,1,1,2,2,4,1,1,1,1,2,1,3,1,1,2,1,1,1,1,1,1,1,1,2,5,1,1,1,2,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,2,1,1,2,1,1,1,1,1,1,1,1,2,1,1,2,1,1,1,1,1,1,1,1,3,1,1,1,1,2,3,2,1,2,1,1,1,1,2,1,1,2,1,1,1,1,1,1,1,1,4,1,1,3,1,1,1,4,1,1,1,2,1,1,1,1,2,3,1,2,1,1,1,1,1,1,4,1,1,1,1,3,1,2,2,1,1,1,3,3,2,2,4,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,6,2,1,2,3,1,1,1,1,1,1,1,1,1,1,1,1,1,7,1,1,1,1,1,1,1,1,2,3,1,2,1,1,9,1,1,1,1,1,1,1,1,1,1,2,1,2,1,1,4,1,1,1,1,1,6,1,1,1,2,5,3,1,1,1,1,1,1,1,1,2,1,1,1,5,1,2,2,2,1,1,1,1,1,1,2,1,2,1,2,2,1,1,1,1,1,3,1,2,1,1,3,3,4,1,2,2,1,1,1,1,1,1,2,5,2,1,2,2,1,2,1,1,1,1,1,3,1,1,1,1,1,3,1,1,9,3,5,1,1,2,1,2,1,1,3,1,2,5,2,1,3,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,6,1,1,1,3,1,1,2,1,4,1,1,1,1,1,2,1,1,1,1,1,2,2,2,6,5,1,1,1,1,3,2,1,2,2,1,1,2,2,1,1,1,1,1,1,1,1,1,2,2,1,1,1,1,1,1,1,1,1,2,1,2,1,1,1,1,1,1,1,3,1,2,1,3,1,1,1,3,1,1,1,5,1,2,1,3,1,1,1,1,2,1,2,1,1,1,2,1,6,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,8,1,1,1,1,1,1,1,1,1,1,5,1,1,4,1,1,1,4,1,1,1,1,2,1,7,1,4,2,1,2,3,1,1,1,1,1,2,1,1,1,2,1,2,1,2,1,1,1,1,1,1,1,1,1,1,1,1,2,2,1,1,2,1,1,1,1,4,1,1,1,1,3,1,1,1,3,3,1,1,2,1,1,1,2,2,1,2,1,1,1,7,1,1,1,1,1,1,1,1,1,1,1,1,3,1,1,2,1,1,3,1,1,1,2,1,1,1,1,2,1,1,1,1,1,2,1,1,1,2,1,1,3,2,1,1,2,1,5,1,1,1,1,1,1,1,1,1,1,1,3,4,1,1,1,1,1,1,d,2,1,1,1,1,3,3,1,1,1,1,1,2,1,1,1,2,1,1,1,1,1,1,1,1,2,1,1,1,2,1,1,1,1,3,1,2,1,1,2,1,2,3,1,2,1,1,4,1,1,1,2,1,1,2,2,1,2,1,2,1,1,1,2,1,1,1,2,1,2,2,1,1,1,3,1,1,5,1,1,1,1,1,3,1,1,1,1,1,2,1,2,2,1,1,1,1,4,3,1,1,4,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,3,1,1,1,1,1,3,1,1,1,1,2,1,4,1,1,1,1,4,1,2,1,1,3,1,3,1,1,1,2,1,1,1,1,1,2,1,1,1,1,3,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,3,3,1,3,1,1,1,1,1,1,2,1,1,1,1,2,1,2,1,1,1,2,2,1,1,1,1,1,1,1,2,1,2,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,2,1,1,1,6,6,3,1,1,2,5,1,1,1,7,2,1,7,2,2,8,1,2,6,1,1,1,1,6,1,1,2,6,1,1,1,1,6,1,1,2,6,1,1,1,1,6,1,1,2,6,4,f,1,1,2,2,1,2,2,2,1,6,1,2,1,5,1,1,1,1,6,3,1,5,3,a,7,2,1,1,6,1,2,1,6,1,1,2,6,1,1,1,1,1,1,3,2,1,1,1,2,1,1,7,3,1,1,1,1,3,1,1,1,1,6,1,1,2,7,2,8,3,8,1,1,8,1,1,7,1,1,1,6,2,1,1,6,1,1,9,1,1,1,6,1,1,1,1,6,1,1,1,1,6,2,1,1,6,1,1,1,7,2,1,6,1,1,1,1,6,1,3,6,2,1,1,6,1,1,1,1,7,1,2,1,1,2,1,1,6,1,1,1,7,1,1,4,1,1,1,1,2,1,1,6,2,1,1,7,1,1,7,1,1,1,1,6,2,1,9,5,2,1,1,8,1,1,1,1,1,2,6,1,2,1,1,5,3,1,9,1,3,1,1,1,1,2,1,1,1,7,1,1,1,1,6,1,1,1,1,1,1,1,2,6,1,3,1,1,1,1,7,1,1,1,2,1,1,1,1,2,3,c,1,1,1,1,d,1,2,i,1,a,1,1,1,t,1,1,2,g,1,1,1,1,1,1,2,u,1,2,8,s,2,1,1,1,g,1,3,2,2,1,5,1,1,2,2,1,1,1,1,1,1,1,1,1,4,2,3,6,1,1,1,2,1,1,1,2,1,1,1,1,1,1,1,1,1,9,2,1,1,1,3,1,2,1,1,1,1,1,1,1,1,1,9,1,1,1,1,1,2,1,1,4,5,3,2,3,1,1,2,1,1,1,1,e,1,1,4,1,1,1,1,1,2,1,3,3,1,2,1,1,1,1,1,2,1,1,1,1,1,2,1,1,9,1,1,1,1,1,1,1,2,8,4,1,1,3,1,1,f,1,1,1,8,1,1,1,b,1,3,1,1,3,1,1,2,4,2,2,6,3,1,1,2,1,1,1a,1,1,h,1,1,2,1,1,e,1,1,2,1,f,1,1,1,4,2i,1,1,1,2,1,1,1,d,1,1,1,1,1,1,1,2,i,1,1,1,1,2,2,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,2,1,1,1,8,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,b,1,1,1,1,e,1,1,1,8,1,1,1,1,b,2,1,1,1,1,1,1,1,1,1,l,2,1,1,1,1,1,1,1,1,2,1,1,1,7,1,1,2,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,2,2,1,2,1,1,2,1,1,2,1,2,1,1,1,1,1,1,1,1,1,9,1,1,1,1,1,1,1,6,1,2,2,1,2,1,2,1,1,1,1,1,1,1,1,7,1,1,1,1,e,1,3,9,1,1,1,b,1,1,1,f,1,c,1,2,1,7,1,1,c,1,1,1,1,1,6,1,1,1,1,a,3,1,a,2,1,1,9,1,1,1,1,1,e,1,1,1,1,8,1,2,1,9,2,1,8,1,1,2,b,1,1,a,1,1,1,7,1,1,1,1,a,2,1,1,2,2,2,6,2,b,1,1,1,1,6,1,1,1,1,3,2,1,1,1,1,7,3,1,6,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,2,1,7,1,2,1,1,1,1,1,1,1,1,1,2,2,1,1,1,1,1,1,1,2,1,1,1,2,1,4,1,1,2,2,1,3,1,1,1,4,1,1,1,1,4,1,1,1,2,1,1,1,1,4,1,1,2,1,1,1,3,2,1,1,1,2,1,1,1,1,1,1,1,1,1,5,1,1,1,1,4,1,2,1,1,1,1,2,1,1,1,1,f,2,1,1,1,1,1,3,3,b,1,1,1,1,4,2,p,1,4,1,1,1,4,3,6,5,h,1,1,1,1,1,1,1,1,1,1,2,2,1,1,1,1,1,1,2,3,2,2,1,1,2,1,1,2,1,1,1,1,1,1,5,2,1,1,1,2,1,2,1,1,1,2,2,2,1,1,1,2,1,2,2,1,5,2,2,1,2,2,1,1,1,1,1,1,1,3,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,2,1,1,2,2,1,2,1,1,3,1,5,1,1,1,1,1,1,1,1,2,1,1,1,2,2,1,3,2,1,1,1,2,3,2,1,2,2,1,1,1,1,1,2,1,1,1,3,1,1,1,1,1,6,2,1,1,1,1,1,1,2,3,4,1,1,1,1,2,1,1,2,2,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,2,2,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,3,1,4,1,2,1,4,1,2,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,4,1,4,1,1,1,1,2,2,1,2,1,3,1,1,3,5,2,1,1,1,2,2,1,1,1,1,1,7,1,2,1,2,1,1,1,2,2,2,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,4,1,2,2,3,1,1,1,3,2,2,2,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,3,2,3,1,2,1,2,1,1,2,2,2,2,2,1,1,6,2,1,2,1,2,1,4,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,2,2,1,1,1,5,1,1,1,4,5,2,1,1,1,1,1,1,1,1,1,1,3,1,4,1,1,1,1,2,1,2,1,1,1,2,1,1,1,2,2,3,1,1,1,1,2,2,2,1,2,1,1,1,1,2,1,1,2,1,1,3,2,1,1,2,1,1,1,1,3,3,1,3,1,1,1,1,2,1,1,1,2,1,1,1,1,1,1,1,1,1,3,1,1,1,4,1,2,1,1,1,1,1,1,3,2,1,1,3,1,3,1,3,1,1,3,1,1,1,1,3,1,1,2,1,2,1,1,1,2,1,1,1,1,1,2,1,1,2,1,1,1,1,1,3,1,1,1,2,2,1,1,1,2,1,1,1,2,2,1,1,2,3,3,1,1,1,1,3,2,1,1,1,3,1,1,2,1,2,1,1,1,2,2,1,1,3,1,2,1,3,1,3,1,1,2,1,2,1,2,2,2,1,2,1,1,4,1,1,1,1,1,1,3,1,1,1,1,1,1,1,1,1,1,1,2,1,2,1,1,1,1,1,2,2,1,2,1,2,1,3,1,1,1,4,1,3,1,3,2,2,1,1,3,1,1,1,1,1,1,2,3,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,3,1,3,1,3,1,2,3,1,3,1,1,1,2,1,1,1,2,1,1,1,1,1,2,1,2,2,1,1,1,2,1,1,3,3,3,1,1,1,3,1,1,1,1,5,1,2,1,2,1,2,1,1,3,3,1,2,3,1,4,1,2,1,1,3,1,1,1,4,1,2,1,2,1,1,2,1,1,1,1,2,1,1,1,2,1,1,2,1,1,1,1,1,3,4,1,2,1,1,2,1,1,1,1,1,2,1,1,1,1,1,1,2,4,1,3,1,1,2,1,1,5,1,1,1,1,1,1,2,1,1,1,1,2,2,1,1,1,2,4,3,1,1,1,2,1,1,1,1,1,1,3,1,1,1,1,2,1,3,1,1,1,2,1,1,4,1,1,1,1,1,2,2,1,2,6,2,1,2,1,1,1,1,5,1,2,1,2,1,1,1,2,2,1,1,1,1,1,2,3,1,3,1,1,1,2,1,1,3,1,3,2,1,1,3,1,1,1,1,1,2,1,2,4,1,1,1,4,1,1,1,2,1,3,1,2,1,1,2,1,1,2,1,1,2,1,1,1,2,2,2,2,2,1,1,1,2,3,1,1,1,1,1,1,1,2,1,1,1,2,2,1,1,1,1,1,1,2,1,1,3,1,1,1,1,6,1,1,1,1,1,1,2,2,4,1,1,1,1,1,1,3,1,1,1,1,2,1,3,1,1,2,2,1,3,3,4,1,1,1,1,1,1,1,1,2,1,1,1,2,1,1,1,1,1,1,2,1,1,1,2,1,2,4,2,1,1,2,1,1,1,1,1,1,1,3,1,3,1,1,1,2,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,3,1,1,2,1,1,2,1,1,3,2,2,1,1,1,2,1,1,1,4,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,3,1,1,1,2,1,1,3,1,1,1,1,1,2,2,1,1,1,2,1,1,1,1,1,1,1,1,1,2,1,2,2,1,1,1,1,1,1,1,3,2,1,1,1,1,1,1,1,2,2,1,1,2,1,1,1,1,1,1,1,1,2,1,1,2,1,1,1,1,2,1,1,1,1,1,1,2,1,1,1,2,1,1,1,1,1,1,1,1,1,2,1,1,1,2,1,1,2,2,2,1,1,1,1,1,1,1,1,3,1,1,1,2,1,3,3,2,3,1,2,1,3,1,3,1,1,2,1,2,2,2,1,1,1,1,2,3,4,1,2,1,1,1,1,1,1,1,2,1,1,2,1,2,2,1,1,1,1,1,1,2,1,1,1,2,2,2,2,1,1,1,2,1,1,1,2,1,2,1,2,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,3,1,1,1,1,1,1,1,1,2,1,2,1,1,1,1,2,1,1,2,3,1,1,3,1,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,2,1,1,1,1,1,1,1,1,2,1,1,1,1,3,3,1,2,1,2,2,2,1,3,5,1,1,1,1,1,1,2,1,1,2,1,1,2,1,1,1,4,1,1,1,1,1,1,1,3,2,1,2,1,1,2,2,2,1,1,1,5,1,1,1,1,1,1,1,1,1,2,1,2,1,1,1,1,2,1,1,3,2,1,1,1,1,1,1,1,1,4,1,1,1,1,1,1,1,1,1,1,1,1,1,1,4,1,1,1,3,1,1,3,1,1,2,1,3,2,2,2,1,1,2,1,1,2,2,2,1,1,1,1,1,2,1,1,1,1,6,1,1,1,1,1,3,1,1,3,1,1,1,2,1,1,1,1,1,2,2,1,1,2,1,1,1,1,2,2,1,1,1,1,1,1,1,1,1,2,5,1,1,1,1,1,1,1,2,1,1,1,1,1,3,1,1,1,2,2,1,1,2,1,1,1,1,3,1,1,1,1,3,2,2,2,2,1,2,1,2,1,1,1,1,4,1,1,1,1,1,3,1,1,1,3,1,1,1,2,1,3,2,2,1,2,1,2,1,1,1,1,3,2,1,1,2,1,1,3,1,1,1,1,2,1,1,3,1,1,1,1,1,1,1,1,1,1,2,1,2,2,1,1,2,2,1,1,1,1,1,1,2,2,1,1,3,1,1,1,1,1,1,2,1,5,1,1,2,1,3,1,1,3,1,1,6,1,5,4,1,1,2,1,1,1,1,2,1,1,1,2,1,1,1,1,2,2,3,1,2,1,1,1,1,3,1,1,1,1,1,3,1,3,2,1,1,1,1,1,1,2,1,1,1,2,1,1,1,1,1,1,1,1,5,1,2,1,1,1,1,1,1,2,2,2,2,1,1,1,1,1,1,2,2,2,1,1,1,1,1,1,1,2,2,1,2,2,2,1,1,1,1,1,1,1,1,1,2,1,1,1,3,1,1,1,1,3,1,1,1,1,1,1,4,4,1,1,1,1,2,1,1,1,1,1,6,1,2,1,1,1,4,1,1,1,2,2,1,1,4,1,2,1,1,2,2,1,1,1,1,1,2,1,2,2,1,1,2,1,1,1,1,2,1,1,2,1,1,1,1,4,2,2,1,1,1,1,1,1,1,1,1,1,2,1,1,2,1,3,1,1,2,2,2,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,2,1,1,1,2,1,2,1,2,1,1,1,2,1,1,1,1,2,3,2,2,2,2,1,4,1,1,2,1,4,1,2,1,1,1,1,2,2,1,1,2,1,1,1,1,1,1,2,1,1,1,1,1,2,1,1,1,1,1,3,1,2,2,1,1,2,2,1,3,2,1,1,1,1,1,2,2,2,2,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,3,1,2,4,1,1,4,1,2,1,1,2,1,1,1,3,1,1,1,1,1,1,2,2,1,2,2,1,1,1,2,1,1,1,2,1,1,1,1,2,1,2,1,1,1,1,3,1,1,1,2,1,1,2,1,2,2,1,1,1,3,1,2,2,1,1,1,3,1,1,1,2,1,1,1,2,1,2,5,1,3,1,3,1,1,2,1,2,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,2,2,1,2,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,2,2,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,3,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,3,1,2,1,1,2,3,1,1,1,1,1,1,1,2,1,3,1,2,2,2,2,1,2,1,1,1,1,1,1,1,1,1,1,1,4,1,1,2,1,3,1,1,1,1,1,1,1,1,1,1,2,1,2,1,1,1,2,1,2,2,1,3,1,3,1,2,4,1,1,3,3,1,1,1,1,1,2,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,2,2,2,2,1,1,1,1,1,2,1,1,1,2,1,1,1,1,1,1,1,1,1,1,2,4,3,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,2,1,1,3,1,2,1,1,1,1,1,1,5,1,1,1,1,1,4,2,1,1,2,1,2,1,2,1,1,1,1,1,1,2,2,1,1,1,2,7,1,1,1,1,2,5,1,2,2,1,1,1,1,1,1,1,1,1,2,1,1,1,2,1,1,1,1,1,1,3,1,1,1,1,3,1,1,1,1,2,1,2,1,1,1,2,1,3,2,1,1,1,1,1,1,1,3,1,2,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,2,4,1,1,1,1,1,2,1,1,3,2,1,1,2,1,1,1,1,1,3,1,3,1,2,1,1,2,1,1,1,2,2,1,1,1,2,2,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,3,1,2,1,1,3,1,3,1,1,1,1,1,1,2,1,1,2,1,2,2,1,1,1,1,2,1,1,1,2,1,1,1,2,1,1,1,1,1,2,1,1,2,1,1,4,1,1,1,1,1,2,1,1,2,1,2,1,3,1,2,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,2,1,4,1,2,1,2,1,3,1,1,1,1,1,1,2,1,1,1,1,1,2,2,2,2,1,4,2,4,1,1,2,1,1,1,1,1,2,1,1,1,2,1,1,1,1,2,1,1,1,1,2,2,1,1,5,1,4,1,1,1,1,2,2,1,1,1,1,1,2,1,1,1,1,2,1,1,2,1,1,3,1,1,1,1,3,1,2,1,1,2,3,2,1,1,1,3,1,2,1,3,1,1,1,1,1,1,1,1,3,2,1,1,1,1,1,1,2,1,1,1,1,2,2,1,1,3,1,1,1,1,1,2,1,1,3,1,2,1,1,1,1,1,1,1,1,2,1,1,1,2,1,1,1,1,2,2,1,1,1,1,1,1,2,2,1,1,2,2,2,1,1,2,1,2,1,1,1,1,1,1,1,1,1,1,1,2,2,1,1,1,2,1,1,2,2,2,1,1,2,1,1,2,1,2,1,1,1,1,2,1,1,1,1,1,1,2,2,1,2,4,1,2,1,2,5,2,1,1,1,1,1,1,1,1,2,4,2,1,1,1,1,1,2,2,1,1,1,1,1,2,1,1,1,1,3,2,1,1,2,1,1,1,3,1,1,1,1,1,1,2,1,1,1,1,2,1,1,1,2,1,1,2,1,1,1,1,1,1,3,2,2,1,1,1,1,1,1,1,1,1,2,1,1,2,1,1,1,2,1,1,2,2,1,2,1,1,2,1,1,1,3,3,1,1,2,3,2,1,3,1,1,1,1,1,1,1,1,3,1,3,1,1,2,1,1,3,3,3,1,1,1,1,1,1,1,2,1,1,2,1,1,1,1,2,1,1,1,1,1,4,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,4,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,2,1,2,1,1,2,1,1,1,1,1,1,1,1,2,5,1,1,2,3,2,1,2,1,1,1,1,1,1,2,1,2,3,2,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,3,1,2,1,1,2,1,1,1,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,2,2,1,1,1,1,1,1,1,1,1,3,1,2,1,1,1,1,2,1,2,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,3,1,1,1,1,1,2,1,1,1,3,1,2,1,1,1,1,4,1,1,1,1,1,2,1,1,1,1,1,1,1,2,1,1,3,1,2,1,1,1,1,1,2,1,1,1,2,1,1,1,1,1,2,5,1,1,1,1,1,1,1,1,1,1,1,3,1,1,3,1,1,1,2,1,1,1,2,1,1,2,4,1,1,2,1,1,2,1,2,4,1,1,2,3,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,2,2,1,2,2,1,4,2,1,1,2,2,2,1,5,1,1,3,1,1,1,3,1,1,1,1,1,1,2,1,1,1,2,1,1,1,1,2,2,1,1,2,1,3,1,3,3,1,1,1,1,1,1,1,1,1,1,5,1,2,3,3,1,1,1,1,1,1,1,1,2,1,1,3,1,1,1,1,1,3,1,1,1,1,1,1,1,1,1,2,2,3,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,2,1,4,2,1,2,3,1,1,1,1,2,1,1,2,2,2,1,1,3,1,1,1,1,1,1,1,2,3,1,1,2,1,2,4,1,1,2,1,2,1,1,1,1,1,2,1,1,2,1,1,1,1,1,2,2,1,3,1,1,1,2,4,2,2,1,1,1,1,1,1,1,1,1,1,2,2,1,1,1,1,3,1,2,1,2,2,1,1,1,1,1,2,2,1,1,1,2,2,1,1,2,1,1,3,2,1,1,1,1,1,1,1,1,1,2,3,1,1,1,1,2,1,2,2,1,1,2,1,2,2,1,1,1,1,1,1,1,1,1,3,1,2,1,1,1,1,1,2,1,2,1,1,1,1,2,2,1,1,2,1,1,1,1,2,1,1,2,1,2,1,1,1,1,1,2,1,1,1,1,1,1,5,1,1,1,1,1,2,1,1,1,5,2,1,1,1,1,2,1,1,1,2,2,1,1,1,1,2,1,1,1,3,1,2,1,1,1,3,1,1,3,1,1,1,1,2,1,1,1,1,4,1,2,1,1,1,1,1,1,1,2,4,2,1,2,1,1,1,1,1,1,3,1,1,1,1,1,2,2,1,2,1,1,2,1,1,1,1,3,1,1,2,1,1,1,1,1,1,1,1,1,1,1,2,1,3,1,1,1,1,2,1,1,3,2,1,1,2,1,1,1,1,1,4,1,1,1,1,1,1,1,1,1,2,1,1,1,1,3,1,3,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,2,2,1,2,1,1,1,1,1,1,1,1,1,1,1,1,4,1,1,1,2,2,1,1,1,1,3,1,1,2,3,1,2,1,1,4,1,2,2,1,1,1,1,1,1,1,2,2,1,1,1,1,1,4,1,2,1,1,1,1,1,1,2,2,1,1,1,1,1,1,1,1,1,2,1,1,3,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,2,1,1,1,2,2,2,1,2,1,1,1,3,1,4,1,1,2,3,2,2,1,3,1,1,1,2,1,1,2,2,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,3,1,1,1,1,2,1,1,1,1,1,1,2,1,1,2,1,2,1,1,1,1,2,1,1,1,1,1,2,3,2,1,1,1,2,1,1,1,2,1,1,1,2,3,1,1,3,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,2,2,2,1,1,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,2,1,1,1,1,1,2,1,2,1,1,1,1,1,1,1,1,1,4,3,1,4,1,1,2,1,1,1,2,2,2,1,1,2,1,1,1,2,1,2,1,1,2,1,1,1,1,1,2,1,3,1,4,1,1,1,1,4,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,2,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,3,1,5,1,2,1,1,3,1,1,1,1,1,1,1,1,1,2,1,2,2,1,2,2,1,1,1,1,1,1,2,1,1,2,1,1,1,1,1,3,1,1,1,1,1,2,1,1,1,1,1,1,2,1,1,1,1,1,1,3,1,1,1,1,2,3,1,2,1,1,1,2,1,1,1,3,2,1,1,1,1,1,1,1,2,1,2,1,2,1,1,1,1,1,2,1,1,2,1,2,3,1,2,1,1,2,4,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,3,5,1,1,2,1,1,1,1,1,1,1,2,2,1,1,1,1,1,1,1,1,5,1,1,1,1,1,1,1,1,3,1,1,1,1,2,1,3,2,2,1,1,1,1,1,1,1,1,2,1,1,1,1,1,2,1,1,1,2,1,1,2,2,2,1,2,1,1,1,1,1,1,1,1,1,1,2,1,2,1,1,2,1,1,1,1,2,2,1,1,4,1,2,1,2,2,1,2,1,1,2,1,1,1,1,1,1,1,1,3,1,1,1,2,2,1,1,2,2,1,1,2,1,1,1,1,1,1,1,3,2,1,1,2,2,1,1,1,1,1,1,2,1,1,1,1,1,1,1,2,3,1,1,1,1,1,2,1,1,1,1,4,1,1,2,1,1,3,1,4,1,2,1,1,2,1,3,2,3,1,1,1,1,1,1,1,3,2,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,4,1,1,1,2,1,1,1,1,1,2,1,2,1,2,1,1,1,1,1,1,1,3,1,1,1,1,1,1,2,1,1,1,1,1,1,2,1,1,1,1,2,2,1,1,2,1,1,1,1,1,3,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,2,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,2,1,2,1,1,2,2,2,1,2,1,1,1,2,1,1,1,1,1,2,1,2,2,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,2,1,2,1,1,2,1,1,1,2,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,2,1,1,1,1,3,1,1,2,1,1,1,1,1,1,1,1,1,1,3,1,1,1,1,2,1,3,1,2,1,2,1,1,1,1,1,1,1,1,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,2,3,1,2,1,1,2,1,2,2,2,1,2,1,1,1,1,1,1,1,1,3,1,1,2,3,1,1,1,1,2,1,2,1,2,1,1,1,1,1,1,3,1,1,1,1,2,1,1,2,1,2,1,1,2,1,1,3,1,4,2,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,2,1,1,3,1,1,1,1,1,1,1,1,1,1,1,1,2,1,2,2,1,2,1,1,2,2,1,5,1,2,3,1,2,1,1,1,1,1,1,1,1,1,1,1,2,1,1,2,1,1,1,1,1,1,1,2,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,3,1,1,1,2,1,1,1,1,1,2,2,1,1,2,2,1,1,1,1,1,2,1,2,1,1,1,1,1,1,1,1,1,1,2,1,2,1,1,1,1,1,2,1,1,1,1,1,1,1,2,2,1,1,1,1,1,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,3,1,1,1,1,1,1,1,3,2,3,1,2,1,2,1,1,1,1,1,1,3,1,1,1,1,1,1,1,1,1,1,1,1,2,2,1,3,1,1,1,1,1,2,1,1,1,1,1,1,1,2,2,1,1,2,2,2,1,1,1,1,1,1,1,1,3,1,1,2,1,1,1,1,1,1,2,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,2,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,2,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,3,4,2,1,1,1,2,1,2,1,1,1,1,2,2,1,1,1,1,2,1,1,1,1,3,1,1,1,4,1,1,1,2,1,1,2,1,1,1,1,1,1,1,1,3,1,1,1,1,3,1,1,2,1,3,2,1,3,2,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,2,1,1,1,1,3,1,1,1,1,3,1,1,1,1,1,2,1,2,2,2,1,1,2,2,2,1,1,1,3,1,2,2,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,2,2,1,1,1,1,1,1,1,1,1,4,3,2,1,1,2,1,1,2,3,1,1,1,1,1,2,1,2,1,1,2,1,1,1,2,1,3,1,2,1,2,1,1,1,1,1,1,1,1,2,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,2,3,1,1,2,2,1,1,1,1,4,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,2,2,1,3,1,2,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,2,1,2,1,2,1,1,1,1,1,1,2,1,1,1,1,1,2,2,1,1,1,2,1,1,2,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,2,1,1,1,1,2,1,2,1,1,1,1,2,1,1,1,1,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,2,2,1,1,1,2,2,1,1,1,1,1,1,2,1,1,2,1,1,1,1,1,3,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,2,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,2,1,1,1,2,1,1,2,1,1,2,1,1,1,1,1,3,1,3,1,1,1,1,1,1,1,1,2,2,1,1,1,1,1,2,1,1,1,1,2,1,1,1,1,1,1,1,1,1,2,1,1,3,1,1,1,1,1,1,1,1,1,1,2,1,1,1,2,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,2,1,1,1,1,2,4,1,1,2,1,1,1,1,1,1,1,2,1,1,1,2,1,1,1,1,1,1,1,2,1,1,1,1,1,2,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,4,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,3,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,2,2,1,1,1,1,2,1,1,2,2,1,2,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,2,1,1,1,1,1,1,3,1,2,1,1,1,1,1,1,1,2,1,2,1,1,1,1,1,1,1,1,1,1,1,1,4,1,1,1,1,1,1,2,2,1,1,1,1,1,2,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,2,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,2,1,1,2,2,1,3,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,2,1,1,1,1,1,1,1,1,1,1,1,2,2,1,3,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,2,1,1,1,1,1,1,4,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,3,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,4,1,1,1,2,1,1,1,2,1,2,1,1,1,2,1,1,1,1,1,1,1,2,1,1,2,1,2,2,1,1,1,1,2,1,1,1,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,3,1,1,1,2,2,1,2,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,2,1,1,2,1,2,1,1,1,1,2,1,2,1,1,1,1,1,1,1,1,1,1,1,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,2,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,2,2,1,2,1,1,1,1,1,1,1,1,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,2,1,1,3,1,1,1,2,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,2,1,1,1,1,1,2,1,1,1,1,1,1,2,1,1,1,1,1,1,2,1,1,2,1,2,1,1,1,1,1,1,1,1,1,1,3,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,2,2,1,3,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,2,1,1,1,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,2,1,3,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,2,1,1,1,1,1,1,1,1,3,3,1,2,1,1,1,1,1,1,1,1,2,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,2,3,1,1,1,1,1,1,1,1,2,2,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,4,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,2,1,1,2,1,2,1,2,2,1,1,1,1,1,1,1,1,1,3,1,1,1,3,1,1,1,1,1,1,1,1,1,3,2,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,2,2,1,2,1,1,1,1,2,1,1,1,1,1,1,4,2,1,1,1,2,1,3,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,3,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,2,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,2,1,1,1,2,1,1,1,1,1,1,1,2,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,2,1,2,1,1,1,1,2,1,1,1,1,1,1,1,1,3,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,3,1,1,1,2,4,1,1,1,1,1,1,1,1,2,1,1,4,2,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,3,1,2,1,1,1,1,1,1,4,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,3,1,1,1,1,2,j,1,2,3,1,1,7,1,1,1,4,4,1,2,2,1,1,1,1,1,1,1,8,1,1,2,1,1,1,2,2,1,2,1,1,2,1,1,1,4,2,1,1,1,1,1,3,1,2,1,1,1,1,1,1,1,1,2,1,1,1,1,2,1,1,2,1,1,2,1,3,1,1,1,1,1,2,2,1,1,1,1,1,1,1,1,1,1,2,1,1,6,1,1,1,1,3,1,2,2,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,2,1,1,2,5,5,1,1,1,1,3,1,1,1,1,1,1,1,1,2,2,4,1,1,1,3,1,2,1,1,1,1,1,2,1,2,1,1,1,1,1,2,1,3,1,1,1,1,1,1,1,2,1,4,2,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,3,1,1,1,1,4,1,1,1,3,1,1,1,5,2,1,1,2,1,1,1,1,1,1,1,2,1,2,2,1,1,1,1,1,1,1,2,2,2,1,1,1,4,2,1,3,1,1,1,1,3,1,1,1,1,2,1,2,1,2,1,2,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,3,1,1,1,2,2,1,1,2,3,1,1,1,1,1,2,2,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,2,1,2,1,1,1,1,1,1,1,2,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,3,1,1,1,1,1,1,3,1,1,1,2,1,1,2,1,2,1,1,1,1,1,1,1,1,8,1,1,1,1,1,3,1,1,1,1,1,1,1,1,4,2,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,5,1,1,1,1,1,1,3,1,1,1,1,1,2,1,1,2,4,3,1,1,1,1,1,1,1,1,3,1,1,1,1,1,9,1,1,1,2,2,1,1,2,1,1,1,1,2,1,1,3,1,a,1,2,1,1,1,2,1,1,1,1,1,1,1,1,1,1,2,2,1,1,1,1,1,1,1,1,2,1,1,1,a,2,1,1,1,1,1,1,1,4,2,2,1,1,1,5,1,1,6,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,2,1,2,1,1,1,1,1,2,3,1,1,3,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,4,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,4,1,1,2,1,1,1,3,1,1,2,1,1,2,1,1,1,1,1,1,1,1,3,1,1,1,1,1,1,1,2,1,2,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,2,1,1,a,1,2,2,1,1,1,1,1,1,2,1,3,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,2,1,2,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,2,2,2,1,1,1,2,1,1,1,1,1,1,1,1,1,9,1,1,1,3,3,1,1,2,3,1,1,1,2,1,1,1,1,1,2,1,1,2,1,1,2,2,8,2,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,2,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,2,2,1,1,1,1,1,2,1,1,1,1,1,1,1,1,6,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,2,2,2,2,1,1,1,3,2,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,2,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,2,1,2,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,3,4,1,1,1,1,1,1,1,1,1,2,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,5,1,2,1,1,1,1,1,2,1,1,1,2,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,3,2,5,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,2,6,1,1,3,1,1,1,1,1,2,1,1,1,1,3,1,1,1,1,1,1,1,1,2,1,1,3,2,1,1,3,1,1,1,1,1,2,1,1,1,1,1,1,3,1,2,1,1,1,1,3,1,1,1,1,1,1,1,1,1,2,3,2,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,7,2,1,1,1,1,1,1,1,1,1,2,2,1,2,1,1,1,2,1,1,1,1,1,1,1,1,2,2,1,1,1,1,2,1,4,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,4,2,1,2,1,1,1,1,1,1,1,1,1,3,1,2,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,2,2,1,1,3,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,3,1,1,1,4,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,2,1,1,2,1,1,1,1,1,1,1,1,2,1,1,2,1,1,1,1,1,1,2,1,2,1,1,1,1,1,1,1,1,3,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,3,1,1,5,2,2,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,2,1,2,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,3,1,1,1,1,1,1,1,1,1,1,3,1,2,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,2,1,2,1,1,1,1,2,1,4,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,3,3,1,1,1,2,1,1,1,1,1,1,1,3,1,1,1,1,1,1,1,3,1,2,1,1,1,1,1,2,1,1,1,1,1,1,2,1,1,1,1,3,2,2,1,2,2,1,2,1,1,1,1,1,1,1,2,1,1,1,1,2,1,2,1,2,1,3,1,3,1,1,1,1,2,1,1,2,1,2,1,4,1,2,1,1,1,3,1,1,2,1,2,2,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,5,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,3,1,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,3,1,1,1,1,1,1,1,1,1,2,1,3,1,1,1,3,2,7,1,2,2,1,2,1,1,1,1,2,2,2,1,1,1,2,1,1,1,1,1,6,1,1,2,3,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,3,1,4,1,1,1,1,2,1,3,2,1,1,2,1,3,1,1,1,3,3,2,1,1,2,1,2,1,4,1,1,3,1,5,2,4,1,1,9,1,1,2,2,1,1,4,1,1,1,1,2,2,1,1,1,3,1,1,1,2,1,7,1,1,1,3,1,3,1,3,1,5,8,1,1,1,4,1,1,1,1,2,1,3,1,1,2,1,1,1,1,2,1,9,1,1,1,1,1,2,2,1,1,3,1,1,1,1,1,1,1,4,2,1,1,2,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,2,1,3,1,1,1,4,1,1,2,p,i,3,3,1,1,4,3,1,2,2,1,1,1,6,c,4,2,1,2,3,1,1,1,1,1,2,1,2,1,2,6,7,6,9,3,3,5,1,4,1,2,2,1,2,1,1,2,2,1,2,2,1,1,1,2,1,2,3,1,5,2,1,7,2,3,1,2,1,g,3,1,1,7,1,3,2,1,1,2,1,5,1,1,5,2,1,1,3,2,1,1,4,2,2,1,1,7,2,4,7,1,2,1,8,3,4,6,1,1,2,1,1,5,4,1,2,2,4,1,1,1,1,3,1,1,3,2,2,3,2,5,1,1,1,1,1,1,1,4,1,1,1,4,2,1,1,1,2,2,2,2,5,2,4,2,2,1,1,2,1,3,1,1,4,2,e,1,1,5,1,3,3,1,1,1,1,2,1,3,3,1,2,1,1,3,1,1,1,1,2,1,1,1,5,1,4,2,1,4,1,1,1,2,4,2,1,1,1,1,3,1,1,1,1,2,1,1,1,2,1,1,1,1,1,1,1,1,4,1,2,1,2,1,1,2,1,1,1,2,1,1,1,2,3,1,1,2,1,1,1,1,1,1,2,3,3,1,1,2,2,6,1,3,1,1,1,2,1,4,2,2,1,1,2,1,2,1,1,1,1,3,1,1,1,1,1,3,1,1,1,1,2,4,2,1,2,1,1,1,1,2,3,1,1,2,2,2,1,1,1,1,2,1,1,1,2,1,1,1,3,1,4,1,1,1,3,1,2,2,1,1,4,6,2,1,2,2,1,1,1,1,1,1,2,1,1,1,3,1,3,2,1,1,1,1,1,2,1,1,1,1,1,1,1,1,3,1,1,1,2,2,3,1,1,1,3,1,1,1,2,3,1,2,1,1,2,2,2,5,1,3,1,1,1,1,1,4,1,5,2,1,1,1,1,2,2,2,4,1,6,1,2,2,4,2,5,3,1,1,1,1,1,4,3,1,1,2,4,1,4,1,1,4,3,1,1,1,8,2,1,1,3,2,1,1,3,1,1,2,1,1,1,3,2,2,2,2,1,2,1,2,2,2,2,1,3,3,2,6,1,1,1,4,1,1,1,2,2,1,1,2,3,1,4,2,1,2,1,2,2,2,1,4,2,1,1,1,1,2,1,2,5,1,2,2,2,3,1,5,1,2,2,3,1,1,1,1,2,1,1,1,2,2,1,2,1,1,1,1,1,1,2,1,1,1,1,1,1,1,2,1,4,1,2,1,2,2,1,6,1,4,3,1,1,4,3,3,1,1,1,1,1,1,1,1,1,2,1,1,1,1,3,2,2,1,1,2,2,2,3,1,1,1,1,1,1,1,4,4,1,2,1,5,1,1,1,2,e,2,1,1,1,1,1,3,8,3,3,1,2,2,1,3,1,1,1,1,1,1,1,1,1,1,3,1,1,1,1,1,1,1,1,1,1,3,1,1,1,1,1,2,1,2,3,2,1,1,1,1,1,1,1,4,1,1,2,1,1,2,2,3,3,1,2,7,3,4,1,3,3,4,1,2,1,2,2,2,1,4,7,4,2,2,5,1,3,2,1,1,1,1,1,1,1,1,2,1,2,2,1,2,1,2,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,2,2,1,1,1,1,3,1,1,1,5,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,4,2,3,2,2,1,1,1,1,1,1,1,1,1,2,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,3,5,1,1,1,2,1,2,2,1,1,1,1,1,3,1,1,1,2,1,2,1,2,4,1,1,1,1,4,1,1,1,1,1,1,2,1,1,1,2,3,1,3,1,3,3,1,1,2,1,1,2,1,2,2,2,1,1,2,1,2,3,1,1,2,1,5,4,3,1,2,4,2,2,1,2,2,1,2,1,2,4,1,1,1,2,2,1,1,1,1,9,1,1,8,1,2,2,1,2,3,2,4,7,5,3,1,1,2,1,1,1,2,1,1,1,2,5,4,2,7,1,1,3,2,4,2,2,3,1,2,1,2,1,1,2,1,1,4,3,1,1,1,1,3,1,2,1,1,1,1,1,1,1,1,1,2,1,1,1,3,1,1,1,2,1,3,5,1,2,3,1,1,1,2,1,1,2,1,7,3,1,1,2,2,1,1,2,2,1,2,1,1,1,2,2,1,1,2,2,1,1,1,1,2,1,1,1,1,2,1,1,1,1,1,1,1,1,2,1,2,1,2,2,2,2,2,2,2,4,2,2,1,1,5,2,1,1,3,1,2,1,4,2,2,2,1,1,2,2,2,4,2,4,2,3,2,2,2,2,1,2,5,1,1,1,1,2,1,1,2,1,1,1,1,1,1,3,1,1,1,1,2,1,2,2,1,1,1,2,1,1,1,3,1,2,1,1,1,1,4,2,1,1,1,1,1,1,a,1,1,3,2,1,4,1,2,2,1,1,1,2,1,2,5,2,2,1,1,1,1,1,1,1,2,1,4,1,1,1,1,1,3,2,1,2,1,2,1,1,1,1,2,2,1,1,1,2,2,1,1,2,1,1,1,1,2,2,2,1,1,3,1,1,1,1,4,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,g,4,6,1,1,1,1,2,3,1,4,5,1,4,1,1,1,1,1,2,1,2,1,3,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,3,1,2,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,3,1,2,1,1,1,2,2,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,2,1,1,1,1,2,1,1,2,1,1,2,1,2,2,1,2,1,1,2,1,1,1,1,1,1,2,4,1,1,2,1,1,1,4,1,1,1,1,1,2,1,3,1,1,1,1,1,2,1,1,1,1,1,1,2,2,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,2,1,2,1,1,1,1,2,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,2,2,1,1,1,1,1,3,2,1,1,1,1,1,1,2,2,1,2,4,1,1,3,1,1,1,1,1,1,1,2,1,1,2,1,1,1,1,1,1,1,1,1,1,4,1,1,1,1,1,1,1,1,1,2,1,2,1,1,1,2,1,1,1,1,3,1,1,1,1,1,6,3,1,3,1,1,1,2,1,1,1,1,1,1,1,1,4,1,2,1,5,1,1,1,1,1,1,1,1,2,1,1,1,2,1,3,1,1,5,1,3,1,1,2,1,1,1,1,1,1,1,1,1,1,1,5,a,8,1,6,3,1,4,4,1,1,2,2,1,1,5,3,1,1,1,1,1,3,8,1,b,b,8,m,b,a,7,d,d,1u,2v,1,10,7,g,4,5p,7,w,1,c,m,2t,1,1,1,2,1,3,1,2,2,3,4,6,1,1,1,2,2,1,2,1,1,3,1,3,2,1,3,7,1,1,1,1,1,1,1,1,1,3,4,2,1,2,1,2,1,1,1,7,1,1,1,1,2,2,1,1,1,3,1,3,3,3,1,4,1,1,1,4,2,1,3,1,1,1,2,1,1,2,1,1,1,1,2,2,1,1,1,1,1,1,2,2,2,1,1,1,1,1,1,2,1,1,1,1,1,3,3,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,2,2,1,1,2,1,1,1,2,1,1,1,1,1,1,3,1,1,1,1,2,2,1,1,1,2,1,1,2,2,1,2,1,1,1,1,1,1,1,2,1,3,1,1,2,1,2,1,3,2,2,1,1,1,1,2,6,1,1,2,1,2,2,1,1,1,2,1,1,2,1,1,1,4,2,3,2,1,1,1,1,1,1,2,1,3,1,1,1,1,4,2,1,2,1,1,3,1,1,3,3,1,7,4,1,3,1,2,4,1,1,2,3,1,2,2,2,2,2,1,2,3,4,5,6,1,3,2,3,7,1,1,1,1,1,1,1,2,1,3,1,5,1,3,1,1,2,5,1,1,2,2,3,1,1,1,1,3,1,1,3,3,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,2,2,1,1,1,6,3,2,8,2,1,1,3,6,1,5,1,3,2,1,1,1,1,1,1,1,3,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,2,1,2,2,1,1,2,1,1,1,1,3,1,1,1,1,1,4,2,2,1,1,1,1,2,7,2,6,8,2,2,2,1,1,1,2,1,1,3,2,1,1,1,1,1,1,1,1,1,2,3,2,2,2,1,1,4,1,1,1,2,1,1,1,1,1,1,1,1,2,1,1,1,2,1,2,4,6,1,1,1,1,1,1,1,4,2,3,1,1,2,1,2,1,5,2,3,2,1,1,1,2,1,1,5,1,1,1,1,1,1,1,3,1,2,1,1,1,2,2,1,1,2,2,3,1,4,1,1,1,4,2,2,1,2,1,4,1,3,5,2,g,2,1,1,1,1,3,5,2,1,1,1,1,1,1,1,2,2,2,1,1,1,2,1,2,c,2,2,2,1,6,1,1,1,8,1,2,5,1,4,3,3,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,4,1,1,3,4,1,2,1,4,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,3,3,5,1,1,2,1,1,1,1,1,1,1,1,4,1,1,1,1,1,3,1,3,2,2,2,1,1,3,2,4,1,1,1,2,2,3,1,5,4,3,2,1,3,1,1,1,1,1,2,1,2,1,1,2,1,5,1,3,1,2,1,2,1,1,1,1,1,1,1,3,1,1,1,1,1,1,1,1,3,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,4,1,2,3,1,2,1,2,1,1,1,4,1,1,9,3,1,1,5,1,2,2,3,2,2,1,1,2,1,1,1,1,1,3,1,1,2,1,1,1,2,1,1,2,1,1,a,8,1,3,1,1,6,2,5,1,3,1,2,1,2,2,1,1,1,1,3,2,2,1,1,1,1,2,3,1,1,1,1,1,1,1,1,2,2,1,9,h,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,3,1,1,1,1,1,1,1,1,3,1,6,1,2,1,3,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,2,1,2,1,1,1,3,2,1,6,8,3,4,2,2,1,1,1,1,1,4,2,1,1,1,4,3,6,1,1,3,4,2,3,2,1,6,3,1,2,2,3,2,3,2,7,1,2,1,1,1,2,1,2,6,3,1,6,b,1,1,1,1,1,3,2,1,1,2,2,1,2,8,2,1,1,1,1,4,1,2,3,1,5,4,2,2,1,1,1,3,3,a,4,6,5,6,5,3,3,2,2,1,4,1,1,1,1,3,5,2,1,1,1,2,2,1,2,2,1,3,5,8,4,3,1,1,1,1,3,1,1,1,1,1,2,1,1,2,3,2,1,1,1,1,1,2,1,2,1,1,1,1,1,1,2,2,2,1,1,1,1,1,1,1,1,1,1,1,1,1,2,2,1,1,2,1,2,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,4,e,a,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,2,1,2,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,2,3,3,2,2,3,3,1,3,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,2,1,1,1,1,1,2,1,1,2,2,1,1,1,1,1,1,1,1,1,1,1,3,3,3,3,b,2,a,1,3,1,1,1,1,1,1,3,2,5,3,6,5,1,1,3,1,2,3,2,2,4,6,1,1,1,1,1,5,1,1,2,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,3,4,1,1,1,a,5,1,3,1,1,2,1,8,a,2,1,2,q,9,9,1,3,1,2,1,1,1,2,1,1,2,1,1,1,1,1,1,1,2,5,1,3,3,2,2,1,1,1,1,1,1,1,1,1,1,2,1,1,4,5,4,1,1,1,1,1,3,2,1,1,1,1,1,2,1,1,1,1,8,1,2,1,1,1,1,1,2,5,1,1,1,2,1,3,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,2,2,1,1,1,1,1,1,2,1,2,1,2,5,1,a,3,5,3,2,1,1,4,3,1,1,2,2,2,1,2,1,2,2,2,1,2,1,1,1,2,3,2,1,1,3,1,1,1,1,1,1,1,1,1,1,6,1,a,4,1,3,1,1,2,1,1,1,1,1,2,1,1,1,1,1,1,1,1,2,1,3,1,2,1,1,2,2,1,1,1,1,1,2,1,1,4,1,1,1,1,3,1,1,1,1,2,2,1,1,2,2,1,1,2,2,1,1,1,1,1,1,1,1,1,1,2,1,1,2,1,1,1,1,1,1,2,3,2,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,2,1,1,1,2,1,2,e,6,1,1,1,1,1,1,3,1,2,1,1,2,1,1,2,2,1,1,1,1,3,2,1,1,2,1,1,1,1,1,2,1,2,1,1,1,1,1,1,1,1,1,2,1,2,3,1,2,1,1,1,1,1,1,1,1,1,1,1,3,1,2,1,1,1,1,1,1,3,2,2,5,2,2,1,1,1,1,1,1,1,2,1,1,2,2,2,2,2,2,1,1,1,1,1,1,1,1,3,2,2,2,1,1,2,1,1,2,1,4,1,1,2,4,1,1,1,1,1,2,1,1,2,1,1,4,1,2,2,1,1,2,1,1,1,1,1,1,2,2,3,2,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,6,2,1,2,1,1,1,1,2,1,2,1,2,1,1,1,2,1,1,1,3,1,1,1,2,6,2,2,1,4,1,1,2,1,2,1,1,3,1,1,1,1,1,1,1,1,2,1,1,3,1,1,1,1,1,1,1,1,1,1,1,5,1,2,2,2,1,2,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,2,1,3,1,1,1,3,1,1,7,7,1,2,3,2,9,1,1,5,1,2,1,4,3,1,2,2,1,1,2,1,1,1,1,1,3,1,4,5,5,1,3,2,1,1,1,1,6,3,1,1,1,1,1,5,1,1,1,1,1,1,1,1,1,3,2,5,4,1,3,2,1,4,2,1,3,1,2,2,1,3,1,3,1,1,1,1,2,2,3,1,4,1,1,1,1,1,1,2,2,1,1,1,1,1,1,1,1,1,1,1,1,3,1,1,2,1,2,1,1,4,2,2,4,j,1,8,1,1,1,3,6,2,7,1,6,2,7,i,1,7,2,1,3,1,4,a,3,1,1,1,2,1,1,1,2,o,b,3,8,1,2,1,9,2,3,1,e,3,p,9,1,1,4,d,1,b,1,1,1,1,1,1,3,1,1,4,4,1,3,4,13,1,1,3,1,l,1,1,s,7,6,4,7,1,1,1,1,1,1,1,1,1,3,9,6,9,5,4,d,7,3,6,4,i,1,1,2,1,8,7,e,2,5,5,2,7,1,1,m,b,5,e,v,2e,1,1,1,q,i,3j,27,1g,1,1,1,3,1p,2,7,1,c,1,13,1,5,15,8,d,1,1,1e,8,9,a,1,1,1,1,1,1,5,1,1,4,1,3,1,j,3,5,a,1,3,1,6,1,2,3,b,1,8,p,a,4,z,3,9,1,5,6,3,7,1,c,6,d,3,1,1,8,3,1,1,1,2,1,1,2,1,7,a,u,11,j,1,1,1,1,a,4,1,1,1,1,1,1,c,3,6,5,1,2,4,1,4,6,1,1,8,1,1,1,1,1,1,1,1,1,1,1,6,5,5,g,8,4,4,1,e,1,1,1,8,6,9,2,1,1,a,f,10,1,1,s,h,3,5,b,1,e,2,1,1,7,5,4,2,5,2,3,3,1,d,d,a,1,1,1,1,3,1,1,l,5,1,1,1,h,27,53,1,1,1,1,1,2,1,1,1,1,2,1,1,1,2,2,1,1,4,1,1,3,2,1,1,1,1,1,1,1,1,3,1,1,1,1,1,2,1,1,1,1,1,3,1,1,3,1,1,1,1,1,1,1,1,1,2,2,1,5,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,3,1,2,1,1,1,1,1,1,1,1,1,1,2,1,1,2,2,16,4f,x,4a,12,20,y"};
  // SNAPSHOT-END
  function decodeIDs(text) {
    const ids = new Set();
    let current = 0;
    for (const token of String(text).split(",").filter(Boolean)) {
      current += parseInt(token, 36);
      ids.add(current);
    }
    return ids;
  }
  // Hidden = every title listed under an adult genre. Untagged = no genres at
  // all (cannot be checked). Clean = tags read and clean.
  const SNAPSHOT_HIDDEN = decodeIDs(SNAPSHOT.hidden);
  const SNAPSHOT_UNTAGGED = decodeIDs(SNAPSHOT.untagged);
  const SNAPSHOT_CLEAN = decodeIDs(SNAPSHOT.clean);

  const handlers = { searchResults, extractDetails, extractChapters, extractImages, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
