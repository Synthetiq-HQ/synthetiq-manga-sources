"use strict";

(() => {
  const SITE_URL = "https://openmanga.net";
  const API_URL = "https://api.openmanga.net/api";
  const IMAGE_HOST = "api.openmanga.net";
  const NAME = "OpenManga";
  // The app sends no browser User-Agent; the API answers plain GETs without one.
  const API_HEADERS = {
    Accept: "application/json",
    "Accept-Language": "ru-RU,ru;q=0.9",
    Referer: `${SITE_URL}/`,
  };
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    Referer: `${SITE_URL}/`,
  };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 522, 524]);
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_SPACING = 1000;
  const GET_CACHE_TTL = 45_000;
  const PAGE_SIZE = 24;
  const CHAPTER_PAGE_SIZE = 200;
  const MAX_CHAPTER_REQUESTS = 40;

  // CONTENT GATE (fail closed). The site rates every title (age_rating) and
  // lets listings filter on it and exclude tags on the server. This module
  //   * lists only 6plus / 12plus / 16plus titles; 18plus and unrated titles
  //     are never requested and are dropped again client-side,
  //   * asks the server to exclude the adult-leaning tags below,
  //   * re-checks the rating, status, tags and title words on the title record
  //     before details, chapters and images are served.
  const ALLOWED_RATINGS = ["6plus", "12plus", "16plus"];
  const BLOCKED_TAG_SLUGS = [
    "erotika", "etti", "loli", "guro", "garem", "obratnyy-garem", "omegavers",
    "dodzinsi", "monstrodevushki", "raby",
  ];
  // The listing must be able to resolve at least these ids or it refuses to run.
  const REQUIRED_TAG_SLUGS = ["erotika", "etti", "loli"];
  const BLOCKED_TITLE_LATIN = /\b(ero|ecchi|etchi|sex\w*|hentai|porn\w*|nsfw|erotic\w*|lewd|nude|naked|harem|horny|slut\w*|rape[ds]?|raping|incest\w*|bdsm|fetish\w*|molest\w*|oppai|paizuri|futanari|netorare|ntr|loli\w*|shota\w*|milf|succubus|incubus|boobs?|breasts?|aphrodisiac|r-?18)\b/i;
  const BLOCKED_TITLE_CYRILLIC = /(секс|суккуб|инкуб|эротик|хентай|этти|гарем|лоли|порно|обнажен|изнасил|инцест|шлюх|развращ|сиськ)/i;
  // Fan doujinshi: the API has no type/format marker for them, so they are
  // recognised by wording in the slug, titles, tags and description.
  const DOUJINSHI = /(^|[^a-z0-9])dj([^a-z0-9]|$)|doujin|dojin|додзин|доджин|доуджин|fan ?comic|фанфик|фанкомик/i;
  const LOLI_SHOTA = /loli|shota|лоли|шота/i;
  // Explicit or adult-themed wording (Russian and English) in any text field.
  const ADULT_WORDING = /сексуал|секс(?![а-я]*тет)|эрот|хентай|порно|изнасил|насилов|оргазм|мастурб|интимн|обнажен|обнажён|для взрослых|взрослый контент|взрослые сцен|18\+|\br-?18\b|\badult\b|\bsex|erotic|hentai|porn|\bnude|\brape|nsfw|lewd|ecchi|разврат|совращ|соблазн|похот|непристойн|пошл|фетиш|bdsm|нижнее бельё|нижнее белье|раздева|голы[еийх]|голая|голой|сиськ|груд[ьи]|бельё/i;
  // Reviewed snapshot (full 6plus/12plus/16plus listing sweep, 22 Dec 2026):
  // every title the rules above flagged, plus the one named in review. The
  // rules still run live, so new titles are judged without the snapshot.
  const HIDDEN_SLUGS = new Set([
    "shukatsu-shippai-shita-succubus-san-o-hiroimashita",
    "tights-de-iyashite-kureru-yome",
    "koi-toka-kiss-toka-karada-toka",
    "daisuki-datta-yo-sensei",
    "watashi-no-shounen",
    "seirou-opera",
    "adult-nightmares",
    "after-a-battle-genshin-impact",
    "akanebanashi",
    "ayeshahs-secret",
    "bad-company",
    "baedeuending-hu-tae-eonan-yeojuui-ttal-ibnida",
    "bnha-true-hero",
    "body-exchange",
    "boku-no-hero-academia-fan-colored",
    "bungou-stray-dogs-fan-comics",
    "chainsaw-man-the-story-of-himeno-aki-and-tobacco",
    "chikyu-no-kaiju",
    "chilumi-week-2021-genshin-impact",
    "chin-gongjagnim-eul-yuhoghaebeolyeossda",
    "coffee-thief",
    "death-note-fake-ending",
    "demon-slayer-dj-the-kochou-tomioka-family",
    "doujima-kun-ha-doujinai",
    "du-jib-sallim-eul-hameun-jung-ibnidaman",
    "endo-and-kobayashi-is-live-commentary-on-the-villainess",
    "fairy-tail-dj-eine-kleine",
    "falling-in-love-with-my-ex-fiances-grandfather",
    "fisheye-placebo",
    "fukushuu-kansuisha-no-jinsei-nishuume-isekaitan",
    "gambangeso-namjajuingongeul-mannatsseumnida",
    "genshin-books",
    "genshin-impact-comic",
    "genshin-impact-dont-let-the-food-go-cold-paimon",
    "gilegiwa-hamkkehaneun-yeon-yegye-saenghwal",
    "gintama-dj-katsute",
    "gintama-dj-loli-samurai",
    "gintama-dj-maosen",
    "gongjaggaui-heugmag-yeong-aenim",
    "gravity-falls-dj-fight-falls",
    "gumiholeul-jalmos-kiwossda",
    "gyeolhonhago-habsida",
    "gyeyag-gyeolhon-eul-wanbyeoghage-keutnaeneun-bangbeob",
    "heroine-fuzai-no-akuyaku-reijou-wa-konyakuhaki-shite-wankokei-juusha-to-toubou-suru",
    "heugmag-daegongnim-ui-jibchag-eun-silh-eoyo",
    "hibernation-tsumujikaze-yu",
    "howls-moving-castle-dj-sweet-dreams",
    "hunting-the-hunter-dj-hazbin-hotel",
    "hwang-geumbich-yeomyeongi-neoleul-bichuli",
    "ikenai-koto-shiyo",
    "im-only-a-stepmother-but-my-daughter-is-just-so-cute",
    "ishigami-kun-and-iino-san-are-dating",
    "jeonampyeon-i-namjuga-doen-geos-e-gwanhayeo",
    "kaguya-sama-wa-kokurasetai-kaguya-wants-to-destroy-doujinshi",
    "kimetsu-no-yaiba-dj-hidamari-no-kimi",
    "kimetsu-no-yaiba-shinobu-x-tanjirou-doujinshi",
    "kimetsu-no-yaiba-tell-me-shinobu",
    "kimi-ga-shine-tasuketsu-death-game",
    "kimi-wa-tsukiyo-ni-hikari-kagayaku",
    "konya-coin-laundry-de-aimashou",
    "korekara-o-kimi-to",
    "kuitsume-youhei-no-gensou-kitan",
    "l-file-no-15-dj-one-day-from-l-life",
    "lip-smoke",
    "love-is-literally-war-doujinshi",
    "mahoutsukai-no-konyakusha",
    "malgwallyang-i-gildeul-igi",
    "manga-154399",
    "maryoku-chitona-majo-ni-narimashita-sozo-maho-de-kimamana-i-sekai-seikatsu",
    "mata-kataomou",
    "miansha-xia-de-nuwang",
    "mii-chan-wa-kawaretai",
    "moglin",
    "moshi-nezuko-ga-nezuko-san-dattara",
    "mushi-to-uta",
    "mushuu",
    "naneun-bugbang-gongjag-eul-yuhoghabnida",
    "naruto-dj-doramatikku",
    "naruto-dj-gamante-mimashou",
    "naruto-dj-namae",
    "naruto-dj-sarada-chan-and-uncle-itachi",
    "naruto-dj-tsukiatteru-futari",
    "naruto-dj-uchiwa-san-ie",
    "naruto-dj-unmei-no-hito",
    "naruto-dj-uzumaki-san-ie",
    "naruto-dj-wasureenu-kekkonshiki",
    "nemurenu-ou-ni-sasagu-yogatari",
    "new-danganronpa-v3-dj-supernova",
    "obanai-and-mitsu-kimetsu-no-yaiba-doujinshi",
    "odnazdy-ya-popala-v-21-vek",
    "omniscient-reader-doujinshi-by-at-nep0115",
    "one-piece-dj-sani-de-kakurenbo",
    "onepunchman-saitama-vs-god",
    "operation-something-or-other",
    "reversi-nogiri-youko",
    "rinjin-wa-chou",
    "rokkarumu",
    "royal-cinderella-mama-tenseishitara-binbou-reijou-datta-kedo-reitetsu-koutei-ni-dekiai-sarechaimashita",
    "sakurai-san-wa-kizuite-hoshii",
    "saleun-doeeo",
    "sasuke-amp-sakura",
    "save-me-big-hit-ent",
    "school-bus-graveyard",
    "school-infirmary-nurse-that-wants-to-teach-adult-stuff",
    "seishun-buta-yarou-wa-bunny-girl-senpai-no-yume-o-minai",
    "sen-to-chihiro-no-kamikakuchi",
    "senaka-no-twinkle",
    "sensei-kunshu",
    "shirogane-x-kaguya-telework",
    "sougo-x-kagura",
    "spy-family-dj",
    "spy-x-family-anya-and-damian",
    "stop-genshin-impact",
    "sunrich-orange",
    "syukeulimgwa-lomaenseu",
    "taynaya-fotografiya",
    "the-old-story-of-jung-li-sensei",
    "the-story-of-the-twins-genshin-impact",
    "the-villainesss-butler",
    "todoroki-shouto-amp-yaoyorozu-momo",
    "tokyo-revengers-dj-bonten",
    "tokyo-revengers-doujinshi-single",
    "tonari-no-yamada",
    "tosaku-no-honey",
    "trick-or-treat",
    "uiningupasu",
    "villain-dekumy-hero-academy",
    "when-night-falls",
    "yamada-kiki-ippatsu",
    "yankee-shota-to-otaku-oneesan",
    "yumi-o-utsu-hoho-o-oshiemashou",
    "zenitsu-and-nezuko-after-story",
    "zhouye-lianmian-kua",
  ]);

  const getCache = new Map();
  let lastRequestAt = 0;
  let blockedTagIDs = null;

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function cleanText(value) {
    return String(value === null || value === undefined ? "" : value)
      .replace(/<[^>]+>/g, " ")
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

  async function fetchJSON(path, maxBytesHint) {
    if (typeof globalThis.fetchv2 !== "function") {
      throw new Error(`${NAME} requires the fetchv2 bridge.`);
    }
    const url = `${API_URL}/${path}`;
    const cached = getCache.get(url);
    if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.value;
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1200 * (attempt - 1));
      const wait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
      if (wait > 0) await sleep(wait);
      lastRequestAt = Date.now();
      let response = null;
      try {
        response = await globalThis.fetchv2(url, API_HEADERS, "GET", null, {
          followRedirects: true,
          maxBytesHint: maxBytesHint || 4 * 1024 * 1024,
          responseClass: "json",
        });
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        continue;
      }
      const status = Number(response && response.status);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        lastError = new Error(`${NAME} request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) {
        throw new Error(`${NAME} response was dropped: ${response.dropReason || "size policy"}.`);
      }
      const body = await responseText(response);
      if (!body || !body.trim()) {
        lastError = new Error(`${NAME} returned an empty response.`);
        continue;
      }
      if (/challenge-platform|cf-turnstile|cf-browser-verification|Just a moment\.\.\./i.test(body)) {
        throw new Error(`${NAME} returned a bot-check page instead of API data.`);
      }
      let value = null;
      try {
        value = JSON.parse(body);
      } catch (_) {
        throw new Error(`${NAME} API returned a body that is not JSON.`);
      }
      if (!value || typeof value !== "object") throw new Error(`${NAME} API returned an unexpected answer.`);
      if (getCache.size >= 16) getCache.delete(getCache.keys().next().value);
      getCache.set(url, { at: Date.now(), value });
      return value;
    }
    throw lastError || new Error(`${NAME} request failed.`);
  }

  const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,198}[a-z0-9])?$/;
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

  function slugFrom(value) {
    const input = String(value || "").trim();
    const match = input.match(/^(?:https:\/\/openmanga\.net)?\/?(?:manga\/)?([a-z0-9][a-z0-9-]*)\/?(?:[?#].*)?$/);
    if (!match || !SLUG.test(match[1])) throw new Error(`Invalid ${NAME} title identifier.`);
    return match[1];
  }

  function titleURL(slug) {
    return `${SITE_URL}/manga/${slugFrom(slug)}`;
  }

  function parseChapterRef(value) {
    const input = String(value || "").trim();
    const match = input.match(
      /^(?:https:\/\/openmanga\.net)?\/?manga\/([a-z0-9][a-z0-9-]*)\/chapter\/([0-9a-f-]{36})\/?(?:[?#].*)?$/,
    );
    if (!match || !SLUG.test(match[1]) || !UUID.test(match[2])) throw new Error(`Invalid ${NAME} chapter identifier.`);
    return { slug: match[1], chapterID: match[2] };
  }

  function chapterURL(slug, chapterID) {
    return `${SITE_URL}/manga/${slug}/chapter/${chapterID}`;
  }

  function queryValue(value) {
    return encodeURIComponent(String(value)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  // Strict RFC 3986 URL: everything outside the unreserved/reserved set is
  // percent-encoded; existing %XX escapes are kept.
  function encodeStrict(value) {
    return String(value)
      .replace(/%(?![0-9A-Fa-f]{2})/g, "%25")
      .replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/gu, (character) => encodeURIComponent(character))
      .replace(/[\[\]]/g, (c) => (c === "[" ? "%5B" : "%5D"));
  }

  function mediaURL(value) {
    const input = String(value || "").trim();
    if (!/^https:\/\/[^\s"'<>]+$/.test(input)) return "";
    let host = "";
    try {
      host = new URL(input).hostname;
    } catch (_) {
      return "";
    }
    return host === IMAGE_HOST ? encodeStrict(input) : "";
  }

  function altTitles(record) {
    const list = Array.isArray(record.alt_titles) ? record.alt_titles : [];
    return list.map((entry) => (typeof entry === "string" ? entry : entry && (entry.title || entry.name)));
  }

  function textBlocked(record) {
    const tags = (Array.isArray(record.tags) ? record.tags : []).map((tag) => `${tag && tag.slug} ${tag && tag.name}`);
    const names = [record.title, record.title_original].concat(altTitles(record));
    const slugWords = String(record.slug || "").replace(/-/g, " ");
    const identity = [slugWords].concat(names, tags).map((value) => String(value || "")).join("\n");
    const everything = `${identity}\n${String(record.description || "")}`;
    if (names.some((name) => BLOCKED_TITLE_LATIN.test(String(name || "")) || BLOCKED_TITLE_CYRILLIC.test(String(name || "")))) return "title-word";
    if (BLOCKED_TITLE_LATIN.test(slugWords)) return "slug-word";
    if (DOUJINSHI.test(everything)) return "doujinshi";
    if (LOLI_SHOTA.test(everything)) return "loli-shota";
    if (ADULT_WORDING.test(everything)) return "adult-wording";
    return "";
  }

  // Listing-level gate: a reason string when the title must be hidden.
  function listingBlockReason(record) {
    if (!record || typeof record !== "object") return "invalid";
    if (!ALLOWED_RATINGS.includes(String(record.age_rating || ""))) return `age-rating:${record.age_rating || "unknown"}`;
    if (record.content_status !== "approved") return "not-approved";
    if (record.is_hidden !== false) return "hidden";
    if (HIDDEN_SLUGS.has(String(record.slug || ""))) return "hidden-snapshot";
    return textBlocked(record);
  }

  // Authoritative gate (details / chapters / images) on the full title record.
  function assertTitleAllowed(record) {
    const reason = listingBlockReason(record);
    if (reason) {
      throw new Error(`${NAME} title is not served by this module (${reason}); adult-rated titles are refused.`);
    }
    if (!Array.isArray(record.tags)) {
      throw new Error(`${NAME} title record had no tag list; refusing it.`);
    }
    const blocked = record.tags.find((tag) => tag && BLOCKED_TAG_SLUGS.includes(String(tag.slug || "")));
    if (blocked) {
      throw new Error(`${NAME} title is not served by this module (tag:${blocked.slug}); adult-leaning titles are refused.`);
    }
  }

  async function fetchTitle(slugInput) {
    const slug = slugFrom(slugInput);
    const record = await fetchJSON(`manga/${slug}`, 2 * 1024 * 1024);
    if (!record.id || !UUID.test(String(record.id)) || String(record.slug) !== slug) {
      throw new Error(`${NAME} returned a different title than requested.`);
    }
    assertTitleAllowed(record);
    return record;
  }

  async function resolveBlockedTagIDs() {
    if (blockedTagIDs) return blockedTagIDs;
    const data = await fetchJSON("tags", 2 * 1024 * 1024);
    const rows = Array.isArray(data.tags) ? data.tags : null;
    if (!rows) throw new Error(`${NAME} tag list was not recognised.`);
    const ids = new Map();
    rows.forEach((tag) => {
      if (tag && BLOCKED_TAG_SLUGS.includes(String(tag.slug)) && Number.isInteger(tag.id)) ids.set(tag.slug, tag.id);
    });
    REQUIRED_TAG_SLUGS.forEach((slug) => {
      if (!ids.has(slug)) throw new Error(`${NAME} tag list no longer contains "${slug}"; refusing to list titles.`);
    });
    blockedTagIDs = Array.from(ids.values());
    return blockedTagIDs;
  }

  function mapListItem(record) {
    const href = titleURL(record.slug);
    return {
      id: href,
      href,
      title: cleanText(record.title) || cleanText(record.title_original),
      image: mediaURL(record.cover_medium_url || record.cover_url || record.cover_thumbnail_url),
    };
  }

  function mapListResult(data) {
    const rows = Array.isArray(data.items) ? data.items : null;
    if (!rows) throw new Error(`${NAME} listing did not contain items.`);
    const items = [];
    const seen = new Set();
    let malformed = 0;
    rows.forEach((record) => {
      if (!record || !record.slug || !SLUG.test(String(record.slug)) || !(record.title || record.title_original)) {
        malformed += 1;
        return;
      }
      if (listingBlockReason(record)) return;
      const item = mapListItem(record);
      if (!item.title || seen.has(item.id)) return;
      seen.add(item.id);
      items.push(item);
    });
    if (rows.length && malformed === rows.length) {
      throw new Error(`${NAME} listing rows were not recognised; the API shape changed.`);
    }
    return { items, hasMore: data.has_more === true && rows.length > 0 };
  }

  async function listPath(query, page) {
    const currentPage = Math.max(1, Number(page) || 1);
    const tagIDs = await resolveBlockedTagIDs();
    const params = [`limit=${PAGE_SIZE}`, `offset=${(currentPage - 1) * PAGE_SIZE}`, "chapters_from=1"];
    ALLOWED_RATINGS.forEach((rating) => params.push(`age_rating=${rating}`));
    tagIDs.forEach((id) => params.push(`tags_ex=${id}`));
    if (query === "__feed:popular") params.push("sort=popularity", "order=desc");
    else if (query === "__feed:latest") params.push("sort=updated_at", "order=desc");
    else {
      const text = String(query || "").trim().slice(0, 200);
      if (!text) params.push("sort=popularity", "order=desc");
      else params.unshift(`q=${queryValue(text)}`);
    }
    return `manga/search?${params.join("&")}`;
  }

  function isoDate(value) {
    const time = Date.parse(String(value || ""));
    return Number.isFinite(time) ? new Date(time).toISOString() : null;
  }

  function namesOf(list, key) {
    const names = [];
    (Array.isArray(list) ? list : []).forEach((entry) => {
      const name = cleanText(entry && (entry[key] || entry.name));
      if (name && !names.includes(name)) names.push(name);
    });
    return names;
  }

  function mapStatus(value) {
    const raw = String(value || "").trim().toLowerCase();
    if (!raw) return "Unknown";
    return raw.charAt(0).toUpperCase() + raw.slice(1);
  }

  async function searchResults(query, page = 1) {
    const data = await fetchJSON(await listPath(query, page), 4 * 1024 * 1024);
    return mapListResult(data);
  }

  async function extractDetails(id) {
    const record = await fetchTitle(id);
    const href = titleURL(record.slug);
    const name = cleanText(record.title) || cleanText(record.title_original);
    if (!name) throw new Error(`${NAME} details did not contain a title.`);
    const authors = namesOf(record.authors, "name");
    const artists = namesOf(record.artists, "name");
    return {
      id: href,
      href,
      url: href,
      title: name,
      description: cleanText(record.description),
      image: mediaURL(record.cover_url || record.cover_medium_url || record.cover_thumbnail_url),
      authors,
      author: authors.join(", "),
      artists,
      genres: namesOf(record.tags, "name"),
      status: mapStatus(record.status),
      contentRating: record.age_rating || null,
    };
  }

  function chapterLabel(row) {
    const parts = [];
    if (row.volume !== null && row.volume !== undefined) parts.push(`Том ${row.volume}`);
    parts.push(`Глава ${row.chapter_number}`);
    const title = cleanText(row.title);
    return title ? `${parts.join(" ")} — ${title}` : parts.join(" ");
  }

  async function extractChapters(id) {
    const slug = slugFrom(id);
    const title = await fetchTitle(slug);
    const rows = [];
    let cursor = "";
    let requests = 0;
    do {
      const path = `manga/${title.id}/chapters?limit=${CHAPTER_PAGE_SIZE}${cursor ? `&cursor=${queryValue(cursor)}` : ""}`;
      const data = await fetchJSON(path, 4 * 1024 * 1024);
      if (!Array.isArray(data.items)) throw new Error(`${NAME} chapter list was not recognised.`);
      rows.push(...data.items);
      cursor = typeof data.next_cursor === "string" ? data.next_cursor : "";
      requests += 1;
      if (cursor && requests >= MAX_CHAPTER_REQUESTS) {
        throw new Error(`${NAME} chapter list was incomplete (more than ${rows.length} chapters).`);
      }
    } while (cursor);

    // One entry per chapter number: the original translation wins over alternates.
    const now = Date.now();
    const byNumber = new Map();
    rows.forEach((row) => {
      if (!row || !UUID.test(String(row.id || "")) || !Number.isFinite(Number(row.chapter_number))) return;
      // Never list a chapter that is not published yet.
      const published = Date.parse(String(row.published_at || ""));
      if (!Number.isFinite(published) || published > now) return;
      const number = Number(row.chapter_number);
      const current = byNumber.get(number);
      if (!current || (current.is_alternate_translation === true && row.is_alternate_translation !== true)) {
        byNumber.set(number, row);
      }
    });
    const chapters = Array.from(byNumber.values())
      .sort((a, b) => Number(b.chapter_number) - Number(a.chapter_number))
      .map((row) => {
        const href = chapterURL(slug, row.id);
        return {
          id: href,
          href,
          url: href,
          title: chapterLabel(row),
          number: Number(row.chapter_number),
          releaseDate: isoDate(row.published_at),
          language: "ru",
        };
      });
    if (!chapters.length) throw new Error(`${NAME} returned no chapters for this title.`);
    return chapters;
  }

  async function extractImages(id) {
    const ref = parseChapterRef(id);
    // Authoritative title gate first; the chapter must belong to this title.
    const title = await fetchTitle(ref.slug);
    const chapter = await fetchJSON(`chapters/${ref.chapterID}`, 2 * 1024 * 1024);
    if (String(chapter.id) !== ref.chapterID) {
      throw new Error(`${NAME} returned a different chapter than requested.`);
    }
    if (String(chapter.manga_id) !== String(title.id) || String(chapter.manga_slug) !== ref.slug) {
      throw new Error(`${NAME} chapter does not belong to the requested title.`);
    }
    if (chapter.content_status !== "approved") {
      throw new Error(`${NAME} chapter is not approved for reading.`);
    }
    const published = Date.parse(String(chapter.published_at || ""));
    if (!Number.isFinite(published) || published > Date.now()) {
      throw new Error(`${NAME} chapter is not published yet.`);
    }
    const data = await fetchJSON(`chapters/${ref.chapterID}/pages`, 4 * 1024 * 1024);
    const rows = Array.isArray(data.pages) ? data.pages.slice() : null;
    if (!rows || !rows.length) throw new Error(`${NAME} chapter returned no readable pages.`);
    rows.sort((a, b) => Number(a && a.page_number) - Number(b && b.page_number));
    const prefixes = [`/manga-images/chapters/${ref.chapterID}/pages/`, `/manga-images/cold/chapters/${ref.chapterID}/pages/`];
    const pages = [];
    rows.forEach((row) => {
      const url = row && row.processing_status === "done" ? mediaURL(row.image_url) : "";
      // Images must be this chapter's own files.
      if (url && prefixes.some((prefix) => new URL(url).pathname.startsWith(prefix))) pages.push({ url, headers: { ...IMAGE_HEADERS } });
    });
    if (pages.length !== rows.length) {
      throw new Error(`${NAME} chapter page list was incomplete (${pages.length} of ${rows.length}).`);
    }
    const declared = Number(chapter.pages_count);
    if (Number.isFinite(declared) && declared > 0 && declared !== pages.length) {
      throw new Error(`${NAME} chapter page list was incomplete (${pages.length} of ${declared}).`);
    }
    return pages;
  }

  async function discoveryHome() {
    const popular = await searchResults("__feed:popular", 1);
    const latest = await searchResults("__feed:latest", 1);
    return {
      sections: [
        { id: "popular", title: "Popular", items: popular.items },
        { id: "latest", title: "Latest Updates", items: latest.items },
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
