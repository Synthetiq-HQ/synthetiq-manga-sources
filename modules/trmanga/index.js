"use strict";

(() => {
  // TRManga (trmanga.com): server-rendered Turkish webtoon/manga site, fetchv2 only.
  //
  //   listing/search  GET /webtoon-listesi?[q=<q>&][sort=views&]yetiskin=0&page=<n>
  //   title           GET /webtoon/<slug>        (details + the full chapter list)
  //   chapter         GET /webtoon/<slug>/<n>    (<img class="reader-img" data-src=...>)
  //
  // CONTENT GATE (fail-closed). The site marks mature series with a "16+" badge
  // on listing cards, a "16+" badge / "+16 icerik" notice on the title page and
  // the /tur/yetiskin genre, and requires a login to read them. Such titles are
  // never listed, opened or read here:
  //   * every listing/search request also asks the site for yetiskin=0 and to
  //     exclude the mature genres (haric=...),
  //   * cards carrying the 16+ badge are dropped regardless,
  //   * details, chapters and images re-read the title page and refuse it when
  //     any 16+ marker or the yetiskin genre is present, or when the page is not
  //     recognisably a title page (unverifiable = refused),
  //   * cards without a real cover (licensed/removed "telifli" titles, which
  //     answer HTTP 410) are dropped,
  //   * a chapter is only served when its number is in that title's own chapter
  //     list (ownership) and is not marked locked/premium.
  const BASE_URL = "https://trmanga.com";
  const IMAGE_HOST = "cdn.trmanga.com";
  const SITE = "TRManga";
  const HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    "Accept-Language": "tr-TR,tr;q=0.9",
    Referer: `${BASE_URL}/`,
  };
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    Referer: `${BASE_URL}/`,
  };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_SPACING = 1000;
  const GET_CACHE_TTL = 45_000;
  const getCache = new Map();
  let queue = Promise.resolve();
  let lastRequestAt = 0;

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
        .replace(/<svg\b[\s\S]*?<\/svg>/gi, " ")
        .replace(/<br\s*\/?\s*>/gi, "\n")
        .replace(/<[^>]+>/g, " "),
    )
      .replace(/[ \t]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }

  function attribute(tag, name) {
    const match = String(tag || "").match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
    return match ? decodeEntities((match[1] !== undefined ? match[1] : match[2]).trim()) : "";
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

  function paced() {
    const turn = queue.then(async () => {
      const wait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
      if (wait > 0) await sleep(wait);
      lastRequestAt = Date.now();
    });
    queue = turn.catch(() => {});
    return turn;
  }

  async function fetchHTML(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${SITE} requires the fetchv2 bridge.`);
    if (new URL(url).hostname !== "trmanga.com") throw new Error(`${SITE} refused a foreign host.`);
    const cached = getCache.get(url);
    if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.body;
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1200 * (attempt - 1));
      await paced();
      let response = null;
      try {
        response = await globalThis.fetchv2(url, { ...HEADERS }, "GET", null, {
          followRedirects: true,
          maxBytesHint: options.maxBytesHint || 3 * 1024 * 1024,
          responseClass: "html",
        });
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        continue;
      }
      const status = Number(response && response.status);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        lastError = new Error(`${SITE} request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) throw new Error(`${SITE} response was dropped: ${response.dropReason || "size policy"}.`);
      const body = await responseText(response);
      if (/<title>\s*(?:just a moment|attention required|access denied)|cf-browser-verification|cf-turnstile|g-recaptcha/i.test(body)) {
        throw new Error(`${SITE} returned a bot-check page.`);
      }
      if (body.trim()) {
        if (getCache.size >= 24) getCache.delete(getCache.keys().next().value);
        getCache.set(url, { at: Date.now(), body });
        return body;
      }
      lastError = new Error(`${SITE} returned an empty response.`);
    }
    throw lastError || new Error(`${SITE} request failed.`);
  }

  // ---- identifiers ---------------------------------------------------------

  const SLUG = "[a-z0-9][a-z0-9_-]{0,120}";
  const CHAPTER = "[0-9]{1,5}(?:[.-][0-9]{1,3})?";

  function seriesSlug(value) {
    const input = String(value || "").trim();
    const url = input.match(new RegExp(`^https://trmanga\\.com/webtoon/(${SLUG})/?$`, "i"));
    if (url) return url[1].toLowerCase();
    if (new RegExp(`^${SLUG}$`, "i").test(input)) return input.toLowerCase();
    throw new Error(`Invalid ${SITE} series identifier.`);
  }

  function seriesURL(value) {
    return `${BASE_URL}/webtoon/${seriesSlug(value)}`;
  }

  function parseChapterID(value) {
    const match = String(value || "").trim().match(
      new RegExp(`^https://trmanga\\.com/webtoon/(${SLUG})/(${CHAPTER})/?$`, "i"),
    );
    if (!match) throw new Error(`Invalid ${SITE} chapter identifier.`);
    return { slug: match[1].toLowerCase(), number: match[2] };
  }

  function mediaURL(value) {
    const input = String(value || "").trim().replace(/&amp;/g, "&");
    if (!input) return "";
    const absolute = input.startsWith("//") ? `https:${input}` : input;
    if (!/^https:\/\/cdn\.trmanga\.com\/[A-Za-z0-9._~\-\/%]+$/.test(absolute)) return "";
    return absolute;
  }

  // ---- reviewed snapshot ---------------------------------------------------

  // SNAPSHOT-BEGIN
  // Swept 2026-12-22 from the filtered listing (yetiskin=0, mature genres excluded).
  // Titles that cannot be read: no chapters on the site, member-only
  // ("Üyelere Özel Seri", login required) or gone (HTTP 410). Never listed and
  // refused by details/chapters/images. The live checks below still apply.
  const HIDDEN = new Set([
    "28-youth-unrequited-love-defense",
    "335km",
    "a-bona-fide-killer",
    "a-fairy-tale-for-villains-pre-serialization",
    "an-equation-with-no-wrong-answers",
    "artik-pisman-olma-sirasi-sende",
    "beatrice",
    "benimle-aya-uc",
    "damn-necromancer",
    "dead-life-turkce-tr",
    "ders-calisacagina-ne-yapiyorsun",
    "dreams",
    "duk-ve-dusesin-bosanma-kosullari",
    "follow-your-heart",
    "friendly-rivalry",
    "garip-hayat",
    "genius-lout-composer-returns",
    "hana-himeru-kimi-no-meteor",
    "how-to-get-my-husband-on-my-side",
    "how-to-ride-the-heros-coattails",
    "i-am-an-invincible-genius",
    "i-bought-the-villains-with-money",
    "i-dont-want-to-be-loved",
    "i-married-the-impotent-duke-and-now-i-want-to-protect-his-child",
    "i-need-someone-to-stop-my-older-brothers",
    "i-opened-an-illegal-veterinary-clinic-in-another-world",
    "i-saved-my-favorite-from-exile-but-now-i-cant-escape-his-love",
    "i-was-supposed-to-be-a-stalker-lady-but-somehow-im-being-adored-instead",
    "im-in-a-secret-relationship-with-the-emperor-but-i-dont-know-it",
    "im-the-tyrant-familys-beloved-baby",
    "july-found-by-chance",
    "kotu-adamla-ciktigim-kotu-bir-yanlis-anlasilmadan-ibaret",
    "lady-chef-royale",
    "looking-for-the-villainesss-contract-husband",
    "lost-in-translation-turkce-tr",
    "marquis-of-marron",
    "most-wanted-wife",
    "my-numbered-days-of-happiness",
    "nasil-isterseniz-prensim",
    "not-sew-wicked-stepmom",
    "posthumous-romance",
    "she-will-tame-the-heroes",
    "sister-in-law-of-the-heroine-in-a-childcare-novel",
    "stuck-with-the-protagonist",
    "taming-the-munchkin",
    "tanrilarin-iradesi",
    "tatli-isirik-izleri",
    "the-baby-demon-king-has-too-many-dads",
    "the-devil-butler",
    "the-girl-of-the-black-lotus",
    "the-hated-stepmother-begins-her-second-life",
    "the-little-princess-is-helping-her-mother-fight-for-favor-again",
    "the-mad-dog",
    "the-princess-maid",
    "the-time-limited-baby-doctor-doesnt-hide-her-smarts",
    "the-unfilial-heir-who-tries-to-kill-me-tempts-me",
    "the-villainess-captured-the-grand-duke",
    "the-villainess-is-a-millionaire-problem-solver",
    "the-youngest-has-many-secrets",
    "there-is-no-need-to-be-obsessed",
    "ust-sinif-ustanin-donusu",
  ]);
  // SNAPSHOT-END

  const MEMBER_ONLY = /Üyelere Özel Seri/;

  // ---- content gate --------------------------------------------------------

  const ADULT_BADGE = /<span\b[^>]*\bbadge-fill-error\b[^>]*>\s*(?:\+\s*16|16\s*\+)\s*<\/span>/i;
  const ADULT_NOTICE = /\+\s*16\s+i[cç]erik\s+bar[ıi]nd[ıi]r|16\s*\+\s+olarak\s+i[sş]aretli|Bu seri 16 ya[sş] ve [uü]zeri/i;
  // The site's 16+ badge is not on every mature title (a yetiskin-genre title was
  // seen without it), so mature genres are excluded by the site's own genre
  // filter on every listing and re-checked on every title page.
  const BLOCKED_GENRES = ["yetiskin", "bl", "gl", "yaoi", "yuri", "shoujo-ai", "shounen-ai", "harem"];
  const ADULT_GENRE = new RegExp(
    `href="/tur/(?:${BLOCKED_GENRES.concat(["hentai", "ecchi", "smut", "erotik", "adult"]).join("|")})"[^>]*class="[^"]*\\bbadge\\b`,
    "i",
  );

  function titleBlocked(html) {
    return ADULT_BADGE.test(html) || ADULT_NOTICE.test(html) || ADULT_GENRE.test(html);
  }

  function assertTitlePage(html) {
    if (!/<h1\b[^>]*id="wt-title"/i.test(html)) throw new Error(`${SITE} title page was not recognised.`);
    if (titleBlocked(html)) throw new Error(`${SITE} title is marked 16+ and is not available in this source.`);
  }

  // ---- parsing -------------------------------------------------------------

  function parseCards(html) {
    const items = [];
    const seen = new Set();
    const parts = String(html).split(/(?=<a\b[^>]*href="\/webtoon\/[a-z0-9_-]+"[^>]*\bclass="group )/i).slice(1);
    for (const part of parts) {
      const end = part.indexOf("</a>");
      const card = end < 0 ? part : part.slice(0, end);
      const slugMatch = card.match(new RegExp(`^<a\\b[^>]*href="/webtoon/(${SLUG})"`, "i"));
      if (!slugMatch) continue;
      const slug = slugMatch[1].toLowerCase();
      if (seen.has(slug)) continue;
      // Any card showing a maturity badge is hidden (fail-closed).
      if (ADULT_BADGE.test(card) || /(?:^|>)\s*(?:\+\s*16|16\s*\+)\s*</.test(card)) continue;
      const title = stripHTML(attribute(card.match(/^<a\b[^>]*>/i)[0], "title"))
        || stripHTML((card.match(/line-clamp-2[^>]*>([\s\S]*?)<\/span>/i) || [])[1] || "");
      if (!title) continue;
      const img = (card.match(/<img\b[^>]*>/i) || [""])[0];
      const image = mediaURL(attribute(img, "data-src") || attribute(img, "src"));
      // Licensed ("telifli") and removed titles are listed with the /book.jpg
      // placeholder cover and answer HTTP 410 when opened: never list them.
      if (!image) continue;
      if (HIDDEN.has(slug)) continue;
      // Series with no chapters have a view count of exactly 0 on the card
      // (every one of 12 empty series in the sweep; no readable series had it).
      const views = (card.match(/#eye"><\/use><\/svg>\s*([^<]*?)\s*</i) || [])[1];
      if (views === "0") continue;
      seen.add(slug);
      const id = `${BASE_URL}/webtoon/${slug}`;
      items.push({ id, href: id, title, image });
    }
    return items;
  }

  function hasMore(html) {
    return /rel="next"/i.test(html);
  }

  function statusFrom(html) {
    const hero = html.slice(0, Math.max(0, html.indexOf('id="wt-title"')));
    const badge = Array.from(hero.matchAll(/<span\b[^>]*badge-fill-[a-z]+[^>]*>([\s\S]*?)<\/span>/gi))
      .map((entry) => stripHTML(entry[1]).toLowerCase());
    const text = badge.join(" ");
    if (/tamamland/.test(text)) return "Completed";
    if (/devam/.test(text)) return "Ongoing";
    if (/g[uü]ncel/.test(text)) return "Ongoing";
    if (/ara verildi|b[ıi]rak[ıi]ld[ıi]|iptal/.test(text)) return "Cancelled";
    return "Unknown";
  }

  function parseDetailsHTML(html, slug) {
    assertTitlePage(html);
    const title = stripHTML((html.match(/<h1\b[^>]*id="wt-title"[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || "");
    if (!title) throw new Error(`${SITE} details did not contain a title.`);
    const og = (name) => {
      const tag = (html.match(new RegExp(`<meta\\b[^>]*property="og:${name}"[^>]*>`, "i")) || [""])[0];
      return attribute(tag, "content");
    };
    const description = og("description")
      || attribute((html.match(/<meta\b[^>]*name="description"[^>]*>/i) || [""])[0], "content");
    const image = mediaURL(og("image"))
      || mediaURL(attribute((html.match(/<img\b[^>]*class="[^"]*\bwt-cover\b[^"]*"[^>]*>/i) || [""])[0], "src"));
    const genres = Array.from(
      html.matchAll(/<a\b[^>]*href="\/tur\/[a-z0-9-]+"[^>]*class="[^"]*\bbadge-primary\b[^"]*"[^>]*>([\s\S]*?)<\/a>/gi),
    ).map((entry) => stripHTML(entry[1])).filter(Boolean);
    const authors = Array.from(html.matchAll(/<a\b[^>]*href="\/yazar\/[^"]+"[^>]*>([\s\S]*?)<\/a>/gi))
      .map((entry) => stripHTML(entry[1])).filter(Boolean);
    const id = `${BASE_URL}/webtoon/${slug}`;
    return {
      id,
      href: id,
      url: id,
      title,
      description,
      image,
      authors,
      author: authors.join(", "),
      genres: Array.from(new Set(genres)),
      status: statusFrom(html),
    };
  }

  function chapterNumberValue(raw) {
    const number = Number(String(raw).replace("-", "."));
    return Number.isFinite(number) ? number : null;
  }

  function parseChaptersHTML(html, seriesRef) {
    const slug = seriesSlug(seriesRef);
    const seriesPrefix = `/webtoon/${slug}/`;
    const chapters = [];
    const seen = new Set();
    for (const entry of String(html).matchAll(/<li\b[^>]*class="wt-ch[^"]*"[^>]*>([\s\S]*?)<\/li>/gi)) {
      const block = entry[1];
      const link = block.match(new RegExp(`<a\\b[^>]*href="(${seriesPrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(${CHAPTER}))"`, "i"));
      if (!link || seen.has(link[1])) continue;
      // Locked / premium / early-access chapters are never listed.
      if (/#lock|kilit|premium|erken\s*eri[sş]im|early\s*access/i.test(block)) continue;
      const number = chapterNumberValue(link[2]);
      const id = `${BASE_URL}${link[1]}`;
      seen.add(link[1]);
      chapters.push({
        id,
        href: id,
        url: id,
        title: `Bölüm ${link[2].replace("-", ".")}`,
        number,
        releaseDate: null,
        language: "tr",
      });
    }
    chapters.sort((left, right) => (right.number == null ? -1 : right.number) - (left.number == null ? -1 : left.number));
    return chapters;
  }

  function parseImagesHTML(html) {
    const pages = [];
    const seen = new Set();
    for (const match of String(html).matchAll(/<img\b[^>]*\breader-img\b[^>]*>/gi)) {
      const url = mediaURL(attribute(match[0], "data-src") || attribute(match[0], "src"));
      if (!url || seen.has(url) || !/^https:\/\/cdn\.trmanga\.com\/images\//.test(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { ...IMAGE_HEADERS } });
    }
    return pages;
  }

  // ---- handlers ------------------------------------------------------------

  function listURL(params, page) {
    const parts = [];
    if (params.q) parts.push(`q=${encodeURIComponent(params.q)}`);
    if (params.sort) parts.push(`sort=${params.sort}`);
    parts.push("yetiskin=0");
    parts.push(`haric=${BLOCKED_GENRES.join(",")}`);
    const current = Math.max(1, Math.floor(Number(page) || 1));
    if (current > 1) parts.push(`page=${current}`);
    return `${BASE_URL}/webtoon-listesi?${parts.join("&")}`;
  }

  async function listing(params, page) {
    const html = await fetchHTML(listURL(params, page), { maxBytesHint: 2 * 1024 * 1024 });
    if (!/data-more-list|wlResults|webtoon-listesi/i.test(html)) throw new Error(`${SITE} listing was not recognised.`);
    return { items: parseCards(html), hasMore: hasMore(html) };
  }

  async function searchResults(query, page = 1) {
    const text = String(query || "").trim().replace(/\s+/g, " ").slice(0, 100);
    if (text === "__feed:popular") return listing({ sort: "views" }, page);
    if (text === "__feed:latest") return listing({}, page);
    if (Array.from(text).length < 2) return { items: [], hasMore: false };
    return listing({ q: text }, page);
  }

  async function titleHTML(id) {
    const slug = seriesSlug(id);
    if (HIDDEN.has(slug)) throw new Error(`${SITE} title is not readable (no chapters, members-only or removed).`);
    const html = await fetchHTML(`${BASE_URL}/webtoon/${slug}`, { maxBytesHint: 4 * 1024 * 1024 });
    assertTitlePage(html);
    return { slug, html };
  }

  async function extractDetails(id) {
    const { slug, html } = await titleHTML(id);
    return parseDetailsHTML(html, slug);
  }

  async function extractChapters(id) {
    const { slug, html } = await titleHTML(id);
    const chapters = parseChaptersHTML(html, slug);
    if (!chapters.length) throw new Error(`${SITE} returned no readable chapters for this series.`);
    // Member-only series list chapters but need a login to read: refuse them.
    const probe = await fetchHTML(chapters[chapters.length - 1].id, { maxBytesHint: 4 * 1024 * 1024 });
    if (MEMBER_ONLY.test(probe)) throw new Error(`${SITE} series is members-only (login required) and is not available.`);
    return chapters;
  }

  async function extractImages(id) {
    const ref = parseChapterID(id);
    const { html: series } = await titleHTML(ref.slug);
    // Ownership: the chapter must be in the chapter list of the title that passed the gate.
    const owned = parseChaptersHTML(series, ref.slug).some((chapter) => chapter.id === `${BASE_URL}/webtoon/${ref.slug}/${ref.number}`);
    if (!owned) throw new Error(`${SITE} chapter does not belong to this readable series.`);
    const html = await fetchHTML(`${BASE_URL}/webtoon/${ref.slug}/${ref.number}`, { maxBytesHint: 4 * 1024 * 1024 });
    if (titleBlocked(html)) throw new Error(`${SITE} chapter is marked 16+ and is not available in this source.`);
    if (MEMBER_ONLY.test(html)) throw new Error(`${SITE} series is members-only (login required) and is not available.`);
    const canonical = attribute((html.match(/<link\b[^>]*rel="canonical"[^>]*>/i) || [""])[0], "href");
    if (canonical && canonical.replace(/\/+$/, "").toLowerCase() !== `${BASE_URL}/webtoon/${ref.slug}/${ref.number}`.toLowerCase()) {
      throw new Error(`${SITE} chapter page did not match the requested chapter.`);
    }
    const pages = parseImagesHTML(html);
    if (!pages.length) throw new Error(`${SITE} chapter returned no readable page images.`);
    return pages;
  }

  async function discoveryHome() {
    const popular = await searchResults("__feed:popular", 1);
    const latest = await searchResults("__feed:latest", 1);
    return {
      sections: [
        { id: "popular", title: "Popüler", items: popular.items },
        { id: "latest", title: "Son Güncellenenler", items: latest.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const feed = String(feedID || "").toLowerCase() === "latest" ? "latest" : "popular";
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
