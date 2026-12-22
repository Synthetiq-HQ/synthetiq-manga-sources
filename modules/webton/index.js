"use strict";

(() => {
  const BASE_URL = "https://web-ton.net";
  const HOST = "web-ton.net";
  const NAME = "WebTon";
  const PAGE_SIZE = 24;
  const DEFAULT_HEADERS = {
    Accept: "application/json",
    Referer: `${BASE_URL}/`,
  };
  const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;
  const CHAPTER_ID = /^[0-9]{1,10}$/;
  const MEDIA_PATH = /^\/api\/v1\/media\/assets\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:webp|jpe?g|png|avif|gif)$/i;
  // The site's own markers: age_rating is "all" or "13" (anything but "all" is hidden) and the Ecchi / Harem genres.
  // Anything unknown or unrecognised is hidden (fail closed).
  const ADULT_TEXT = /\b(?:adult|mature|ecchi|harem|smut|hentai|sexual|erotic|erotica|nsfw|18\+|yeti[sş]kin|lemon|porn)/i;
  // Word screen for titles, slugs and alternative titles (genres alone are not enough).
  const ADULT_TITLE = /(?:^|[^a-z0-9])(?:harem|loli|shota|ecchi|hentai|yeti[sş]kin|erotik|erotic|seks|sex|porn|nsfw|smut)|(?:\+\s?18|18\s?\+)/i;
  const SUPPORTED_FORMATS = new Set(["manga", "manhwa", "manhua", "webtoon", "comic"]);
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const MAX_CHAPTER_PAGES = 200;
  const CHAPTER_CONCURRENCY = 4;
  const CHAPTER_BUDGET_MS = 24_000;
  const RESPONSE_CACHE_TTL_MS = 30_000;
  const responseCache = new Map();
  // Reviewed snapshot (22 Dec 2026) of titles the site itself marks age_rating != "all" or Ecchi/Harem; always hidden.
  const HIDDEN_SLUGS = new Set([
    "my-harem-depends-on-drawing-cards",
    "parfait-onee-loli-yuri-anthology",
    "100-cleared-harem-route",
    "sonuna-kadar-harem",
    "hizmetci-harem-oyunundan-kacmak-istiyor",
    "giji-harem",
    "bu-ters-haremden-nefret-ediyorum",
    "gorunen-o-ki-bir-ters-harem-oyununun-icine-girdim",
    "100th-day-after-disappearance",
    "6-worlds-of-cultivation",
    "99-tahta-cubuk",
    "a-prettys-super-zombie",
    "after-transformation-mine-and-her-wild-fantasy",
    "against-the-gods",
    "aho-girl",
    "ai-kiss-idol-kiss",
    "akademide-hayatta-kalma-yollari",
    "akademinin-dehasi",
    "akademinin-sicrayan-dahisi",
    "akademinin-sifali-bakkali",
    "anta-to-osananajimitte-dake-demo-iyananoni-zekkou-kara-hajimaru-s-kyuu-bishoujo-to-no-gakuen-nariagari-seikatsu",
    "aristokrat-bir-serseri-olarak-yeniden-dogdum",
    "as-a-virtuous-middle-aged-man-my-new-life-was-confirmed-to-be-sss-rank",
    "assassins-pride",
    "barbarians-adventure-in-a-fantasy-world",
    "battle-through-the-heavens",
    "became-a-fake-prince",
    "ben-sadece-olmek-istiyorum",
    "bj-villainess",
    "bokura-no-himitsu-wo-kyouyuu-shinyou-ka",
    "boyutlar-arasi-parali-asker",
    "bu-dang-tiangou-hou-wo-cheng-le-yiwan-shen-hao",
    "bu-ters-haremden-nefret-ediyorum",
    "cennetin-yilani",
    "ceset-sovalye-gunther",
    "chiyahoya-shite-yo",
    "die-dai",
    "dragon-devouring-mage",
    "ejderhanin-kalbi",
    "felaket-sinifi-kahraman-dondu",
    "galiba-yenilmez",
    "girl-and-science",
    "go-deok-chunun-yemek-kamyonu",
    "goblinden-goblin-tanrisina",
    "god-of-martial-arts",
    "hakuouki-junrenka",
    "hayaletlerle-flort-simulasyonu",
    "hizmetci-harem-oyunundan-kacmak-istiyor",
    "i-was-thrown-into-an-unknown-manga",
    "im-an-evil-god",
    "im-not-the-overlord",
    "invincible-from-the-start",
    "isekai-nonbiri-nouka",
    "it-seems-i-came-to-another-world-now-what-should-i-do",
    "kage-no-jitsuryokusha-ni-naritakute",
    "kiss-him-not-me",
    "kotu-adamin-babasini-bastan-cikarttim",
    "kuro-no-souzou-shoukanshi",
    "life-of-a-war-emperor-after-retirement",
    "lost-you-forever",
    "makinewebtoon-karakteri-na-kang-limmakine",
    "marriage-vows",
    "martial-peak",
    "metropolitan-system",
    "mezarliga-giden-hat",
    "midnight-children",
    "my-disciple-became-the-great-demon-empress",
    "my-three-thousand-years-to-the-sky",
    "nisekoi-false-love",
    "nowhere-boy",
    "olum-sovalyesinin-yukselisi",
    "on-bin-kat-iade-kidemli-abla-lutfen-kendine-gel",
    "sashimi-bicagi-ile-akademinin-anasini-aglatiyorum",
    "sinir-diyarlarinin-ashasi",
    "ssg-meimon-danshikou-keppuroku",
    "super-zenginim-capkin-biri-olmam-gayet-dogal",
    "suterareta-tensei-kenja-mamono-no-mori-de-saikyou-no-dai-ma-teikoku-o-tsukuriageru",
    "the-breaker-new-waves",
    "the-devil-raises-a-lady",
    "the-moment-when-a-fox-becomes-a-wolf",
    "the-princesss-jewels",
    "the-reincarnated-evil-dragon",
    "top-tier-providence-secretly-cultivate-for-a-thousand-years",
    "vote-for-your-knight",
    "zenbu-chodai"
  ]);

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else resolve();
    });
  }

  function textOf(value) {
    return String(value ?? "").replace(/\s+/g, " ").trim();
  }

  function uniqueStrings(values) {
    const output = [];
    const seen = new Set();
    for (const value of values) {
      const normalized = textOf(value);
      if (!normalized || seen.has(normalized.toLowerCase())) continue;
      seen.add(normalized.toLowerCase());
      output.push(normalized);
    }
    return output;
  }

  function nameList(values) {
    return uniqueStrings((Array.isArray(values) ? values : []).map((entry) => (
      typeof entry === "string" ? entry : entry?.name || entry?.title || ""
    )));
  }

  async function responseText(response) {
    if (!response) return "";
    if (typeof response.body === "string") return response.body;
    if (typeof response.text === "function") {
      const value = await response.text();
      if (typeof value === "string") return value;
    }
    if (typeof response.json === "function") return JSON.stringify(await response.json());
    return "";
  }

  async function fetchJSON(path, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${NAME} requires the fetchv2 bridge.`);
    // Only paths on the source host are ever requested; the API's "next" links are never followed.
    if (!/^\/api\/v1\/[a-z0-9\-/_.?=&%+]*$/i.test(path)) throw new Error(`${NAME} refused an unexpected API path.`);
    const requestURL = `${BASE_URL}${path}`;
    const cached = responseCache.get(requestURL);
    if (cached && Date.now() - cached.storedAt < RESPONSE_CACHE_TTL_MS) return cached.value;

    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(500 * (attempt - 1));
      try {
        const response = await globalThis.fetchv2(requestURL, { ...DEFAULT_HEADERS }, "GET", null, {
          followRedirects: true,
          maxBytesHint: options.maxBytesHint || 4 * 1024 * 1024,
          responseClass: "json",
        });
        const status = Number(response?.status || 0);
        if (status === 404 && options.allow404) return null;
        if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
          lastError = new Error(`${NAME} request failed with HTTP ${status || "error"}.`);
          if (RETRYABLE_STATUS.has(status) && attempt < MAX_ATTEMPTS) continue;
          throw lastError;
        }
        if (response.bodyDropped) throw new Error(`${NAME} response was dropped: ${response.dropReason || "size policy"}.`);
        const body = await responseText(response);
        if (!body) throw new Error(`${NAME} returned an empty response.`);
        if (/just a moment|cf-chl-|captcha|verify you are human|checking your browser/i.test(body.slice(0, 2000))) {
          throw new Error(`${NAME} returned a browser challenge instead of source data.`);
        }
        let value;
        try {
          value = JSON.parse(body);
        } catch {
          throw new Error(`${NAME} returned invalid JSON.`);
        }
        responseCache.set(requestURL, { storedAt: Date.now(), value });
        if (responseCache.size > 80) responseCache.delete(responseCache.keys().next().value);
        return value;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt >= MAX_ATTEMPTS || !/network|timed?\s*out|connection|HTTP (?:408|425|429|5\d\d)/i.test(lastError.message)) {
          throw lastError;
        }
      }
    }
    throw lastError || new Error(`${NAME} request failed.`);
  }

  function seriesURL(slug) {
    return `${BASE_URL}/seri/${slug}`;
  }

  function parseURL(value) {
    const raw = textOf(value);
    if (!raw) throw new Error(`${NAME} identifier is empty.`);
    let parsed;
    try {
      parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `${BASE_URL}/${raw.replace(/^\/+/, "")}`);
    } catch {
      throw new Error(`Invalid ${NAME} URL.`);
    }
    if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== HOST || parsed.username || parsed.password || parsed.port) {
      throw new Error(`${NAME} URL is outside the source host.`);
    }
    return parsed;
  }

  function seriesSlugFrom(value) {
    const parts = parseURL(value).pathname.split("/").filter(Boolean);
    if (parts.length !== 2 || parts[0] !== "seri") throw new Error(`Invalid ${NAME} series identifier.`);
    const slug = decodeURIComponent(parts[1]);
    if (!SLUG.test(slug)) throw new Error(`Invalid ${NAME} series identifier.`);
    return slug.toLowerCase();
  }

  function chapterPartsFrom(value) {
    const parts = parseURL(value).pathname.split("/").filter(Boolean);
    if (parts.length !== 3 || parts[0] !== "seri") throw new Error(`Invalid ${NAME} chapter identifier.`);
    const slug = decodeURIComponent(parts[1]);
    const chapterID = decodeURIComponent(parts[2]);
    if (!SLUG.test(slug) || !CHAPTER_ID.test(chapterID)) throw new Error(`Invalid ${NAME} chapter identifier.`);
    return { slug: slug.toLowerCase(), chapterID, href: `${BASE_URL}/seri/${slug.toLowerCase()}/${chapterID}` };
  }

  function mediaURL(value) {
    const raw = textOf(value);
    if (!raw) return "";
    try {
      const parsed = new URL(raw, `${BASE_URL}/`);
      return parsed.protocol === "https:" && parsed.hostname.toLowerCase() === HOST && !parsed.search && MEDIA_PATH.test(parsed.pathname)
        ? `${BASE_URL}${parsed.pathname}`
        : "";
    } catch {
      return "";
    }
  }

  function seriesGenres(series) {
    return nameList(series?.genres);
  }

  // Fail-closed: only an explicit age_rating of "all" with no adult-ish genre/tag and not in the snapshot is allowed.
  function isSafeSeries(series) {
    if (!series || typeof series !== "object") return false;
    const slug = textOf(series.slug).toLowerCase();
    if (!SLUG.test(slug) || HIDDEN_SLUGS.has(slug)) return false;
    if (textOf(series.age_rating).toLowerCase() !== "all") return false;
    if (series.is_adult === true || series.adult === true || series.nsfw === true) return false;
    if (series.is_sample === true) return false;
    const labels = [...seriesGenres(series), ...nameList(series.tags)];
    if (labels.some((label) => ADULT_TEXT.test(label))) return false;
    const names = [series.title, series.original_title, slug.replace(/-/g, " "), ...(Array.isArray(series.alternative_titles) ? series.alternative_titles : [])];
    if (names.some((name) => ADULT_TITLE.test(textOf(typeof name === "string" ? name : name?.title || name?.name)))) return false;
    const format = textOf(series.format).toLowerCase();
    return !format || SUPPORTED_FORMATS.has(format);
  }

  function statusLabel(value) {
    const status = textOf(value).toLowerCase();
    if (status === "ongoing") return "Ongoing";
    if (status === "completed" || status === "complete" || status === "finished") return "Completed";
    if (status === "hiatus") return "Hiatus";
    if (status === "cancelled" || status === "canceled" || status === "dropped") return "Cancelled";
    return textOf(value) || "Unknown";
  }

  function normalizeCard(series) {
    if (!isSafeSeries(series)) return null;
    const title = textOf(series.title);
    if (!title) return null;
    const slug = textOf(series.slug).toLowerCase();
    const href = seriesURL(slug);
    const image = mediaURL(series.cover);
    const genres = seriesGenres(series);
    const format = textOf(series.format).toLowerCase();
    return {
      id: href,
      href,
      title,
      ...(image ? { image } : {}),
      ...(genres.length ? { genres } : {}),
      ...(format ? { type: format } : {}),
      ...(series.status ? { status: statusLabel(series.status) } : {}),
    };
  }

  function normalizeQuery(query) {
    if (query && typeof query === "object" && !Array.isArray(query)) {
      const list = (value) => (Array.isArray(value) ? value.map((entry) => textOf(entry)).filter(Boolean) : []);
      return {
        feed: null,
        text: textOf(query.text || query.query),
        tags: list(query.tags),
        excludeTags: list(query.excludeTags),
        status: textOf(query.status),
        type: textOf(query.type),
      };
    }
    const raw = textOf(query);
    const empty = { feed: null, text: "", tags: [], excludeTags: [], status: "", type: "" };
    if (/^__feed:popular$/i.test(raw)) return { ...empty, feed: "popular" };
    if (/^__feed:latest$/i.test(raw)) return { ...empty, feed: "latest" };
    return { ...empty, text: raw };
  }

  function itemMatches(item, query) {
    const genres = (item.genres || []).map((genre) => genre.toLowerCase());
    if (query.tags.length && !query.tags.every((tag) => genres.includes(tag.toLowerCase()))) return false;
    if (query.excludeTags.some((tag) => genres.includes(tag.toLowerCase()))) return false;
    if (query.status && String(item.status || "").toLowerCase() !== query.status.toLowerCase()) return false;
    if (query.type && String(item.type || "").toLowerCase() !== query.type.toLowerCase()) return false;
    return true;
  }

  async function listing(params, page, query) {
    const currentPage = Math.max(1, Math.floor(Number(page) || 1));
    const search = new URLSearchParams(params);
    search.set("page", String(currentPage));
    const payload = await fetchJSON(`/api/v1/series/?${search.toString()}`, { allow404: currentPage > 1, maxBytesHint: 4 * 1024 * 1024 });
    // The API answers 404 for a page past the end.
    if (payload === null) return { items: [], hasMore: false };
    if (!Array.isArray(payload?.results)) throw new Error(`${NAME} listing did not contain results.`);
    const items = payload.results.map(normalizeCard).filter(Boolean).filter((item) => itemMatches(item, query));
    const total = Number(payload.count);
    const hasMore = Number.isFinite(total) ? currentPage * PAGE_SIZE < total : Boolean(payload.next);
    return { items, hasMore };
  }

  function feedParams(feed, query) {
    const params = {};
    if (feed === "popular") params.ordering = "popular";
    if (query.tags[0] && /^[a-z0-9-]+$/i.test(query.tags[0])) params.genre = query.tags[0].toLowerCase();
    return params;
  }

  async function searchResults(query, page = 1) {
    const normalized = normalizeQuery(query);
    if (normalized.feed) return listing(feedParams(normalized.feed, normalized), page, normalized);
    if (!normalized.text || normalized.text === "*") return listing(feedParams("popular", normalized), page, normalized);
    return listing({ search: normalized.text.slice(0, 120) }, page, normalized);
  }

  function normalizeDetails(series, slug) {
    if (!series || typeof series !== "object" || textOf(series.slug).toLowerCase() !== slug) {
      throw new Error(`${NAME} details belonged to a different series.`);
    }
    if (!isSafeSeries(series)) throw new Error(`${NAME} series is not available (adult or unrated content is excluded).`);
    const title = textOf(series.title);
    if (!title) throw new Error(`${NAME} details had no title.`);
    const href = seriesURL(slug);
    const image = mediaURL(series.cover);
    const authors = uniqueStrings([...nameList(series.authors), ...nameList(series.artists)]);
    return {
      id: href,
      href,
      url: href,
      title,
      description: String(series.description || "").replace(/\r/g, "").trim(),
      ...(image ? { image } : {}),
      authors,
      author: authors.join(", "),
      genres: seriesGenres(series),
      status: statusLabel(series.status),
    };
  }

  async function extractDetails(value) {
    const slug = seriesSlugFrom(value);
    const series = await fetchJSON(`/api/v1/series/${encodeURIComponent(slug)}/`, { maxBytesHint: 2 * 1024 * 1024 });
    return normalizeDetails(series, slug);
  }

  function chapterNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function chapterFrom(entry, slug) {
    const id = String(entry?.id ?? "");
    const number = chapterNumber(entry?.number);
    if (!CHAPTER_ID.test(id) || number === null) return null;
    // A chapter entry that names another series is never listed.
    if (entry.series && textOf(entry.series.slug).toLowerCase() !== slug) return null;
    const href = `${BASE_URL}/seri/${slug}/${id}`;
    const label = String(number);
    const extra = textOf(entry.title);
    return {
      id: href,
      href,
      url: href,
      title: `Bölüm ${label}${extra && !/^b[öo]l[üu]m\s*\d/i.test(extra) ? ` - ${extra}` : ""}`,
      number,
      releaseDate: entry.published_at ? String(entry.published_at) : null,
      language: "tr",
    };
  }

  async function extractChapters(value) {
    const slug = seriesSlugFrom(value);
    // Ownership + safety: the title must pass the adult check before any chapter is listed.
    const series = await fetchJSON(`/api/v1/series/${encodeURIComponent(slug)}/`, { maxBytesHint: 2 * 1024 * 1024 });
    normalizeDetails(series, slug);

    const path = (page) => `/api/v1/series/${encodeURIComponent(slug)}/chapters/?page=${page}`;
    const first = await fetchJSON(path(1), { maxBytesHint: 2 * 1024 * 1024 });
    const total = Number(first?.count);
    if (!Array.isArray(first?.results) || !Number.isFinite(total) || total < 1) {
      throw new Error(`${NAME} returned no chapters for this series.`);
    }
    const pageCount = Math.ceil(total / PAGE_SIZE);
    if (pageCount > MAX_CHAPTER_PAGES) throw new Error(`${NAME} chapter list is too long to load completely.`);
    const startedAt = Date.now();
    const pages = new Map([[1, first]]);
    const remaining = [];
    for (let page = 2; page <= pageCount; page += 1) remaining.push(page);
    for (let index = 0; index < remaining.length; index += CHAPTER_CONCURRENCY) {
      if (Date.now() - startedAt > CHAPTER_BUDGET_MS) throw new Error(`${NAME} chapter list did not load in time.`);
      const batch = remaining.slice(index, index + CHAPTER_CONCURRENCY);
      const results = await Promise.all(batch.map((page) => fetchJSON(path(page), { maxBytesHint: 2 * 1024 * 1024 })));
      batch.forEach((page, offset) => pages.set(page, results[offset]));
    }

    const chapters = new Map();
    let received = 0;
    for (const payload of pages.values()) {
      if (!Array.isArray(payload?.results)) throw new Error(`${NAME} chapter page was invalid.`);
      received += payload.results.length;
      for (const entry of payload.results) {
        const chapter = chapterFrom(entry, slug);
        if (chapter && !chapters.has(chapter.id)) chapters.set(chapter.id, chapter);
      }
    }
    if (received < total) throw new Error(`${NAME} chapter list was incomplete.`);
    const output = [...chapters.values()];
    if (!output.length) throw new Error(`${NAME} returned no readable chapters for this series.`);
    output.sort((left, right) => left.number - right.number || left.id.localeCompare(right.id));
    return output;
  }

  async function extractImages(value) {
    const info = chapterPartsFrom(value);
    const chapter = await fetchJSON(`/api/v1/chapters/${info.chapterID}/`, { maxBytesHint: 4 * 1024 * 1024 });
    if (!chapter || String(chapter.id) !== info.chapterID) throw new Error(`${NAME} returned a different chapter than requested.`);
    const series = chapter.series;
    if (!series || textOf(series.slug).toLowerCase() !== info.slug) {
      throw new Error(`${NAME} chapter does not belong to the selected title.`);
    }
    if (!isSafeSeries(series)) throw new Error(`${NAME} series is not available (adult or unrated content is excluded).`);
    const entries = (Array.isArray(chapter.images) ? chapter.images : [])
      .filter((entry) => entry && textOf(entry.kind || "image").toLowerCase() === "image" && !entry.video)
      .sort((left, right) => (Number(left.position) || 0) - (Number(right.position) || 0));
    if (!entries.length) throw new Error(`${NAME} chapter returned no readable page images.`);
    const seen = new Set();
    return entries.map((entry) => {
      const url = mediaURL(entry.image);
      if (!url || seen.has(url)) throw new Error(`${NAME} returned an invalid or duplicate page manifest.`);
      seen.add(url);
      return {
        url,
        headers: {
          Accept: "image/webp,image/avif,image/png,image/jpeg,image/*,*/*;q=0.8",
          Referer: `${BASE_URL}/`,
        },
      };
    });
  }

  async function discoveryHome() {
    const empty = normalizeQuery("");
    const [popular, latest] = await Promise.all([
      listing(feedParams("popular", empty), 1, empty),
      listing(feedParams("latest", empty), 1, empty),
    ]);
    if (!popular.items.length || !latest.items.length) throw new Error(`${NAME} returned no discovery items.`);
    return {
      sections: [
        { id: "popular", title: "Popüler", items: popular.items },
        { id: "latest", title: "Son güncellenenler", items: latest.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const feed = String(feedID || "").toLowerCase() === "latest" ? "latest" : "popular";
    const empty = normalizeQuery("");
    return listing(feedParams(feed, empty), page, empty);
  }

  const handlers = { searchResults, extractDetails, extractChapters, extractImages, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
