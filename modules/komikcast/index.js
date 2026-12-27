"use strict";

(() => {
  const NAME = "Komikcast";
  const BASE_URL = "https://v2.komikcast.ac";
  const HOST_PATTERN = "(?:v2\\.|www\\.)?komikcast\\.ac";
  const DEFAULT_HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    Referer: `${BASE_URL}/`,
  };
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    Referer: `${BASE_URL}/`,
  };
  const MEDIA_HOST = "komikcast-media.sgp1.vultrobjects.com";
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_SPACING = 1000;
  const GET_CACHE_TTL = 45_000;
  const getCache = new Map();
  const VERDICT_TTL = 6 * 60 * 60 * 1000;
  const MAX_UNKNOWN_LOOKUPS = 5;
  const PAGE_SIZE = 24;
  const verdicts = new Map();
  const searchSeenByQuery = new Map();
  let lastRequestAt = 0;

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', rsquo: "\u2019", lsquo: "\u2018", hellip: "\u2026", mdash: "\u2014", ndash: "\u2013" };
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
        .replace(/<\/p>/gi, "\n")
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

  function assertNotChallenge(body) {
    const head = String(body).slice(0, 6000);
    if (
      /<title>\s*(?:Just a moment|Attention Required|Access denied|Checking your browser)/i.test(head)
      || /cf-challenge|challenge-platform|cf-turnstile|id="challenge-form"/i.test(head)
    ) {
      throw new Error(`${NAME} returned a bot-check page instead of content.`);
    }
  }

  async function fetchDirect(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") {
      throw new Error(`${NAME} requires the fetchv2 bridge.`);
    }
    const cacheKey = `GET ${url}`;
    const cached = options.noCache ? null : getCache.get(cacheKey);
    if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.body;

    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1500 * (attempt - 1));
      const spacingWait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
      if (spacingWait > 0) await sleep(spacingWait);
      lastRequestAt = Date.now();
      let response = null;
      try {
        response = await globalThis.fetchv2(url, { ...DEFAULT_HEADERS }, "GET", null, {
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
        lastError = new Error(`${NAME} request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) {
        throw new Error(`${NAME} response was dropped: ${response.dropReason || "size policy"}.`);
      }
      const body = await responseText(response);
      if (!body) {
        lastError = new Error(`${NAME} returned an empty response.`);
        continue;
      }
      assertNotChallenge(body);
      if (!options.noCache) {
        if (getCache.size >= 16) getCache.delete(getCache.keys().next().value);
        getCache.set(cacheKey, { at: Date.now(), body });
      }
      return body;
    }
    throw lastError || new Error(`${NAME} request failed.`);
  }

  // Strict RFC 3986: characters outside the unreserved/reserved sets are
  // percent-encoded; existing %XX escapes are kept, a stray % becomes %25.
  function encodeStrict(value) {
    return String(value)
      .replace(/%(?![0-9A-Fa-f]{2})/g, "%25")
      .replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/gu, (character) => encodeURIComponent(character)
        .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`));
  }

  function queryValue(value) {
    return encodeURIComponent(String(value)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  function absoluteURL(value) {
    const input = decodeEntities(String(value || "").trim());
    if (!input) return "";
    if (input.startsWith("https://")) return encodeStrict(input);
    if (input.startsWith("//")) return encodeStrict(`https:${input}`);
    if (input.startsWith("/")) return encodeStrict(`${BASE_URL}${input}`);
    return "";
  }

  function normalizedSeriesURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https://${HOST_PATTERN})?/index\\.php\\?comic=([a-z0-9][a-z0-9._-]*)$`, "i"));
    if (match) return `${BASE_URL}/index.php?comic=${match[1].toLowerCase()}`;
    throw new Error(`Invalid ${NAME} series identifier.`);
  }

  function normalizedChapterURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https://${HOST_PATTERN})?/index\\.php\\?chapter=([0-9]{1,12})$`, "i"));
    if (match) return `${BASE_URL}/index.php?chapter=${match[1]}`;
    throw new Error(`Invalid ${NAME} chapter identifier.`);
  }

  function slugOf(seriesURL) {
    return (String(seriesURL).match(/[?&]comic=([^&#]+)/) || [])[1] || "";
  }

  function chapterNumber(title) {
    const match = String(title || "").match(/(?:chapter|ch\.?|vol(?:ume)?\.?)\s*([0-9]+(?:[.,][0-9]+)?)/i);
    return match ? Number(match[1].replace(",", ".")) : null;
  }

  // --- content gate -----------------------------------------------------------
  // Adult / sexualised titles are excluded everywhere (search, feeds, details,
  // chapters, images). The site keeps its explicit 18+ catalogue behind a
  // separate age-gated section that this module never opens, but the public
  // catalogue still carries Ecchi / Mature / Adult / BL / lolicon-tagged
  // titles. Catalogue cards carry no genres and the catalogue filter can only
  // include genres, so:
  //  * the module ships a reviewed snapshot (taken from the site's own genre
  //    filters, by numeric title id) of titles in any blocked genre and of
  //    titles in the public catalogue that are in none of them. Listings hide
  //    blocked titles and show only snapshot-safe titles;
  //  * a listed title the snapshot does not know (added since) is looked up on
  //    its own title page and listed only if its genres are readable and none
  //    is blocked; at most MAX_UNKNOWN_LOOKUPS per call, the rest are hidden;
  //  * only the readable book formats (manga, manhwa, manhua, comics) are
  //    listed; novels and image sets are not;
  //  * details and chapters check the genre tags and format on the title page,
  //    and images resolve the chapter's series and check that verdict, always
  //    live (never from the snapshot).
  // Every step fails closed: unreadable genres or format, or an unrecognised
  // page refuses the title.
  const BLOCKED_GENRES = ["Adult", "Adult Cast", "Age Gap", "Age Progression", "Age Regression", "Aheago", "Ahegao", "Ahego", "Amputee", "Anal", "Anal intercourse", "Armpit", "BDSM", "Bbm", "Bbw", "Bestiality", "Big Areolae", "Big Ass", "Big Breast", "Big Breasts", "Big Dick", "Big nipples", "Big Penis", "Blowjob", "Blowjob Face", "Bocil", "Bondage", "Booty", "Borderline H", "Breast feeding", "Bukake", "Bukkake", "Busty", "Cheating", "Cheating/Infidelity", "Condom", "Cowgirl", "Creampie", "Cunnilingus", "Deepthroat", "Defloration", "Dick Growth", "Dilf", "Double Penetration", "Doujinshi", "Ecchi", "Emotionless sex", "Erotica", "Exhibitionism", "Facesitting", "Facial", "Femdom", "Fetish", "Fffm foursome", "Ffm threesome", "Fingering", "Foot", "Footjob", "Forced", "Futanari", "Gangbang", "Garter belt", "Gater belt", "Group", "Guro", "H4rem", "Hairy", "hairy", "Handjob", "Harem", "Hentai", "Hidden sex", "Hipnotis", "Huge boobs", "Huge Bre", "Huge Breast", "Huge Breasts", "Huge breasts", "Huge penis", "Humiliation", "Impregnant", "Impregnate", "Impregnation", "Incest", "Inverted nipple", "Inverted Nipples", "Lactation", "Leotard", "Lingerie", "Loli", "Lolicon", "Lolipai", "Lotion", "Love Hotel", "Magical Sex Shift", "Masturbation", "Mating Press", "Mature", "MILF", "Milf Lover", "Milking", "Mind Break", "Mind break", "Mind control", "Mosaic censorship", "Nakadashi", "Nakadashi Stocking", "Nakdashi", "Necrophilia", "Netorare", "Netorare/NTR", "Netorase", "Netori", "Nipple Fuck", "Nipple piercing", "NSFW", "NTR", "Ntr", "Oppa loli", "Orgy", "Oyakodon", "Paizuri", "Pantyhose", "Pet play", "Piercing", "Pregnant", "Prostitution", "Pubic hair", "R18", "Rape", "Rimjob", "Scat", "Sex Toys", "Sex toys", "Sexual Violence", "Shemale", "Shota", "Shotacon", "Shoujo Ai", "Shounen Ai", "Sixty-nine", "Slave", "Slavery", "Small Breast", "Small breasts", "Smut", "Snuff", "Squirting", "Stocking", "Stockings", "Sumata", "Swinging", "Tanlines", "Tentacles", "Threesome", "Torture", "Ugly Bastard", "Uncencored", "Uncensored", "Uncesored", "Urination", "Virgin", "Virginity", "Voyeurism", "X-Ray", "X-ray", "Yaoi", "Yuri", "Yuri(GL)", "BL", "Boys' Love", "Girls' Love", "一夜情", "先睡后爱", "伪骨科兄妹", "伪骨科姐弟", "Sexual", "Sex"];
  const ADULT_NAME_PATTERN = /\b(?:adult|mature|smut|ecchi|erotic|erotica|hentai|porn\w*|r ?18|nsfw|yaoi|yuri|bl|shounen ai|shoujo ai|boys love|girls love|lemon|loli\w*|shota\w*|doujinshi|incest|rape|ntr|netor\w*|sex|sexual|sexy|bdsm|bondage|fetish|nakadashi|harem|uncensored|18)\b/;
  // Title / slug word screen (English, romaji, Indonesian). Applied to listing
  // cards, the snapshot build and live title pages.
  const ADULT_TITLE_PATTERN = /sekkusu|sekusu|seks|sexy|sexual|\bsex|oppai|pantsu|panties|panty|netorare|netori|netorase|\bntr\b|virgin|first night|wedding night|that night|in the night|sold my body|spicy|custom maid|night with|one night|one-night|slept with|sleep with|sleeping with|succubus|incubus|ecchi|hentai|\bero\b|erotic|porn|\bnsfw\b|\br ?18\b|lolicon|shotacon|\bloli\b|\bshota\b|lolita|brothel|\bmilf\b|\bdilf\b|nympho|lewd|slut|whore|naked|\bnude|boob|breast|nipple|orgasm|aphrodisiac|futanari|chikan|charamake|impregnat|pregnan|\bcum\b|\btits?\b|\bbdsm\b|bondage|fetish|seduc|mating|harem|yaoi|\bbl\b|mesu|\banal\b|\bgangbang|threesome|foursome|\borgy\b|kinbaku|yariman|bitch|cuckold|swinger/;
  const ALLOWED_FORMATS = new Set(["manga", "manhwa", "manhua"]);

  function normalizeName(value) {
    return stripHTML(value)
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9\u3400-\u9fff]+/g, " ")
      .trim();
  }
  const BLOCKED_GENRE_SET = new Set(BLOCKED_GENRES.map(normalizeName));

  function isBlockedName(value) {
    const name = normalizeName(value);
    return BLOCKED_GENRE_SET.has(name) || ADULT_NAME_PATTERN.test(name);
  }

  // Returns {ok, reason}. Titles with no readable genre or format are refused.
  function verdictFor(genres, format, title, slug) {
    const list = (genres || []).filter(Boolean);
    if (!list.length) return { ok: false, reason: "its genres could not be read" };
    const hit = list.find(isBlockedName);
    if (hit) return { ok: false, reason: `it is tagged "${hit}"` };
    if (!format || !ALLOWED_FORMATS.has(normalizeName(format))) return { ok: false, reason: `its format "${format || "unknown"}" is not a readable comic format` };
    if ((title && ADULT_TITLE_PATTERN.test(normalizeName(title))) || (slug && ADULT_TITLE_PATTERN.test(normalizeName(slug)))) return { ok: false, reason: "its title is adult-themed" };
    return { ok: true, reason: "" };
  }

  function refuse(verdict) {
    return new Error(`${NAME} title is not available in this module (adult/mature content is excluded: ${verdict.reason}).`);
  }

  function rememberVerdict(slug, verdict) {
    if (verdicts.size >= 2000) verdicts.delete(verdicts.keys().next().value);
    verdicts.set(String(slug), { at: Date.now(), verdict });
  }

  function cachedVerdict(slug) {
    const entry = verdicts.get(String(slug));
    return entry && Date.now() - entry.at < VERDICT_TTL ? entry.verdict : null;
  }

  // Reviewed snapshot (2026-12-22): numeric title ids, sorted, base-36
  // delta encoded. BLOCKED = titles in any blocked genre; SAFE = the other
  // titles of the public catalogue.
  function decodeIDs(text) {
    const ids = new Set();
    let current = 0;
    for (const part of String(text).split(",")) {
      if (!part) continue;
      current += parseInt(part, 36);
      ids.add(current);
    }
    return ids;
  }
  const SNAPSHOT_BLOCKED = decodeIDs("e,1,6,3,5,3,1,4,1,1,2,1,1,6,1,6,2,9,6,1,9,d,2,6,3,4,2,1,5,8,8,1,7,6,2,1,1,1,2,1,b,2,5,d,5,1,3,2,1,5,6,1,5,2,3,d,2,1,1,4,1,4,2,4,6,5,3,2,1,3,1,1,2,1,3,3,6,2,1,4,1,7,9,2,1,6,6,b,2,2,4,4,2,8,5,3,7,6,a,8,a,3,1,8,6,4,1,1,5,1,h,3,1,2,1,7,2,6,1,1,1,2,6,3,l,4,3,3,h,3,1,2,1,2,d,1,4,5,2,3,2,2,4,2,3,1,3,1,2,2,1,4,1,1,6,2,8,5,3,3,5,9,1,1,h,9,1,5,1,1,1,1,3,3,4,8,6,6,3,1,1,g,7,2,a,2,1,1,3,7,1,6,2,b,5,8,1,7,3,2,2,3,3,1,1,1,8,4,2,2,9,1,5,2,1,1,2,5,2,1,1,1,5,3,3,1,1,9,3,7,1,2,7,3,9,3,1,3,3,3,6,2,1,3,1,6,7,4,2,4,1,2,4,1,3,1,2,5,5,1,5,3,2,c,1,2,3,4,2,2,6,3,7,5,1,i,2,1,1,5,2,7,1,1,1,3,8,6,9,c,4,2,2,5,1,4,3,1,5,8,1,2,3,s,l,1,1,1,1,1,1,9,3,7,d,3,a,6,4,9,2,2,8,2,3,1,2,3,2,8,4,b,9,2,9,2,8,c,1,6,1,5,2,3,1,9,1,4,9,e,3,1,9,5,p,3,2,6,7,6,7,3,6,7,9,9,4,1,8,7,t,18,5,4,4,2a,2,g,i,b,1,1,5,5,1,j,1,3,2,3,7,2,4,8,8,7,1,4,5,2,2,7,k,b,5,8,w,6,u,b,2,4,c,10,2,9,2,1,9,8,3,1,a,5,1,2,8,2,4,1,4,1,1,1,3,1,1,4,6,4,1,1,4,1,1,5,8,1,1,2,1,2,3,3,9,4,6,5,1,1,9,1,g,2,9,1,1,5,3,8,1,2,3,2,1,1,3,4,1,4,2,3,2,c,2,8,2,1,9,5,1,4,1,3,b,2,6,9,1,5,7,1,3,8,2,2,6,1,1,f,1,3,3,5,3,1,3,4,1,6,1,2,1,1,3,1,2,1,4,4,1,2,1,1,1,3,4,4,7,4,5,2,3,2,6,1,1,3,a,3,3,2,5,1,2,8,1,4,2,e,8,1,3,1,8,2,1,4,1,2,2,1,4,4,1,5,2,2,1,2,3,3,1,5,1,2,2,7,1,4,5,2,3,4,3,1,4,e,4,2,2,4,4,5,1,3,6,1,b,2,b,6,4,n,1,2,7,7,1,4,3,1,1,1,1,2,2,5,4,2,5,1,7,6,1,1,5,5,3,4,2,4,4,2,6,3,5,3,1,2,3,2,1,1,1,1,1,1,1,1,1,2,7,4,2,3,3,2,2,3,a,3,2,1,3,4,1,1,4,j,b,1,2,4,1,2,7,4,1,1,5,3,1,6,1,2,1,1,3,3,3,5,1,2,2,5,5,4,b,3,5,1,3,6,1,1,1,4,2,1,1,5,1,9,9,1,1,1,2,5,1,4,2,5,3,4,2,1,2,4,8,1,2,2,1,3,1,3,6,4,1,1,2,1,5,2,3,1,2,3,3,5,1,1,5,3,6,d,2,1,1,2,3,2,1,1,1,2,9,1,2,1,4,4,1,3,1,3,5,1,5,2,1,2,2,1,4,1,1,1,3,4,7,1,2,4,8,9,3,a,3,2,7,5,1,6,1,1,2,1,2,3,3,3,4,3,1,1,4,1,1,1,a,2,1,5,5,e,1,1,1,4,1,1,2,1,2,3,1,3,b,3,2,4,7,2,2,1,1,7,1,3,3,4,o,a,1,3,3,1,1,5,2,1,3,3,1,2,4,5,3,1,2,1,e,5,5,4,1,1,b,2,3,5,2,1,3,4,3,2,2,1,4,5,1,4,2,3,h,3,1,l,2,3,1,2,1,3,5,1,3,1,a,4,2,1,1,2,2,4,3,5,1,3,1,1,2,6,4,1,1,4,2,2,6,1,1,2,1,1,4,1,b,4,4,1,1,2,8,5,3,c,1,2,3,1,3,4,1,2,1,d,2,1,5,4,8,3,3,1,1,2,2,2,1,1,2,3,4,1,2,1,1,4,5,4,5,4,1,9,3,1,2,4,1,1,1,3,1,1,1,4,3,4,1,2,1,3,2,2,1,2,1,3,1,2,1,2,1,6,2,a,1,2,2,1,3,2,1,2,2,1,4,1,5,1,2,1,1,3,c,1,3,1,2,2,9,1,3,1,6,1,2,1,1,9,2,2,1,5,6,1,1,3,8,3,2,5,5,2,1,2,3,1,5,6,2,6,1,7,1,2,7,2,1,4,1,2,3,5,1,1,3,9,1,h,3,3,1,3,7,1,4,2,4,2,5,1,3,2,3,2,7,3,3,2,3,2,2,1,4,2,3,1,1,3,2,1,1,4,2,1,2,2,1,7,4,1,4,1,1,2,1,2,2,2,1,4,1,1,6,1,1,2,5,3,2,1,8,5,3,2,1,1,4,1,2,5,1,5,2,6,2,2,1,4,2,3,1,2,6,3,2,1,1,3,1,b,2,2,1,1,2,1,2,1,1,4,2,4,1,2,2,1,1,1,2,2,1,2,7,6,2,2,3,1,1,5,3,1,3,1,1,1,1,1,4,6,4,3,3,1,1,1,6,2,a,1,3,3,1,3,5,1,3,3,1,5,1,5,5,3,5,5,4,1,1,2,4,1,4,2,2,2,g,1,6,4,1,2,3,2,2,4,2,4,2,5,1,1,2,3,2,1,2,3,4,2,1,5,1,1,1,1,5,1,d,3,4,6,5,2,2,6,1,9,1,1,4,1,1,b,4,1,2,1,9,8,2,1,3,1,6,1,2,2,2,1,a,c,3,5,9,5,b,4,2,1,f,i,1,1,1,x,1,1,1,3,c,3,b,6,9,p,3,c,1,2,q,i,l,1,1,g,1t,8,2,l,k,1,7,6,5,6,6,1,1c,v,5,8,5,i,6,d,4,3,2,i,j,8,5,n,1,1,d,2,5,t,4,a,3,3,7,1,1,o,1,1,1,n,2,y,i,1,7,f,7,f,8,11,s,27,1,a,1e,11,e,a,6,n,w,r,1y,b,b,k,d,5,w,16,l,y,2,1,2g,9,m,l,d,3,6,e,3,u,h,f,10,2,2,3,1,h,3,d,d,z,e,g,c,5,1,1,9,k,h,3,3,19,q,e,2,c,1,2,2,b,2,3,2,18,v,1q,8,2,d,5,5,9,1,d,6,k,7,2,13,15,5,4,1q,5,6,2,5,2,5,1,r,9,1i,j,m,1,c,5,w,1r,s,w,27,3,1s,s,v,2,2,1,2,6,3,2,f,2,4,4,c,2,1,1,1,2,5,3,3,2,3,7,5,a,1,3,4,3,f,6,1,3,1,3,8,2,3,1,2,2,1,1,5,2,2,5,1,2,1,2,4,1,2,1,2,3,1,1,1,1,2,2,7,1,1,4,1,2,1,9,1,4,3,3,3,6,a,5,1,1,5,3,e,1,8,7,2,1,1,5,1,3,2,1,1,2,4,7,7,1,5,4,8,3,1,2,1,2,b,3,4,d,9,1,3,1,1,4,6,1,4,1,7,4,3,1,f,2,5,2,2,2,1,5,a,1,1,1,2,5,9,4,6,3,4,1,3,3,2,1,1,3,6,6,2,3,1,2,4,3,2,5,3,1,1,1,1,5,2,1,2,7,1,9,1,1,1,7,2,1,1,1,6,5,2,3,2,6,5,1,b,1,1,1,5,2,2,2,3,4,3,1,1,3,5,1,2,3,1,7,1,1,1,3,1,4,1,4,1,1,c,1,1,7,3,3,2,4,1,4,6,3,4,1,3,1,3,2,3,b,6,2,2,1,4,3,3,3,3,3,3,2,7,3,1,2,1,2,2,1,1,5,1,1,1,2,1,8,3,7,6,2,1,1,9,9,1,3,4,2,1,2,1,2,4,1,5,1,3,3,2,4,3,2,7,5,2,4,2,4,5,5,7,3,5,2,9,2,4,1,3,1,1,1,1,2,2,1,1,2,1,2,1,6,1,4,6,3,5,1,e,4,2,2,3,8,4,2,1,1,1,3,3,1,3,2,1,1,1,8,3,4,8,5,1,3,5,2,1,6,1,1,2,1,6,1,9,3,3,2,4,2,1,2,9,1,1,3,2,2,7,2,1,6,7,5,2,3,1,3,4,2,2,1,8,2,3,1,3,1,b,7,1,2,1,2,1,2,4,4,2,1,1,1,1,1,3,7,7,5,1,1,2,1,3,1,2,2,3,3,1,1,7,2,2,2,5,1,1,1,2,1,7,2,2,5,2,5,2,1,4,1,3,1,2,3,1,4,1,1,7,5,1,2,4,2,1,1,1,3,1,1,1,4,1,3,1,2,3,2,1,5,6,2,3,7,9,2,1,1,1,1,1,6,a,6,1,3,4,1,2,2,1,9,3,3,4,3,b,1,1,1,7,1,1,1,2,1,1,1,4,1,1,3,2,3,3,5,1,a,2,3,1,1,1,1,1,5,1,3,5,1,2,1,3,3,3,1,4,2,1,4,1,7,7,1,1,2,2,1,1,3,6,2,5,5,6,4,1,1,1,3,3,1,1,5,2,4,4,1,1,1,4,5,1,1,1,2,1,1,6,1,1,1,1,3,7,3,2,1,1,3,6,b,1,2,1,1,1,3,5,4,3,3,5,2,1,1,1,2,1,1,b,5,1,1,1,1,2,9,4,1,4,a,3,2,2,1,2,f,2,6,1,2,c,1,2,2,1,4,1,1,1,4,2,7,1,1,3,1,2,5,2,1,1,2,1,1,1,1,4,1,1,4,3,6,3,1,2,2,3,4,4,6,2,1,1,2,2,2,2,2,4,1,2,1,3,1,2,2,1,4,2,3,1,3,5,1,1,1,6,4,1,5,5,1,1,1,2,7,5,2,1,2,3,1,1,6,1,9,2,1,2,1,1,3,3,1,2,3,3,3,4,1,1,9,e,2,1,1,2,1,9,1,2,5,4,1,2,7,3,1,3,6,b,2,3,2,2,5,1,2,7,8,1,1,6,1,4,4,5,7,8,1,7,m,7,6,2,1,5,1,2,2,1,1,6,3,1,3,c,1,1,2,2,2,7,9,2,2,b,3,1,4,5,7,1,d,1,4,1,6,5,5,7,1,1,4,1,1,b,5,2,4,1,6,1,1,5,6,1,2,3,3,5,2,3,2,1,1,1,3,8,4,3,1,5,1,6,1,3,2,5,7,1,4,2,1,1,1,2,2,1,2,1,3,2,1,k,c,1,2,3,8,3,1,1,9,3,1,1,b,1,2,6,1,2,5,1,1,1,1,1,2,3,1,1,6,3,1,2,1,3,2,6,5,1,5,1,1,1,2,1,9,2,4,3,7,8,2,3,4,1,d,3,1,2,a,1,1,1,6,1,4,3,1,3,1,6,5,2,3,1,3,1,2,7,f,2,2,7,3,8,5,1,1,1,2,6,1,1,1,2,2,3,3,6,a,7,2,6,3,2,2,3,8,5,2,1,1,1,1,2,6,1,1,2,4,1,3,4,4,2,b,4,5,3,1,7,1,5,1,5,7,4,3,2,6,6,1,1,1,1,7,4,1,6,2,2,2,1,1,1,7,6,1,1,1,2,7,1,6,3,1,2,5,1,1,3,2,1,5,1,1,2,1,4,1,7,2,1,1,1,2,4,1,1,1,1,2,2,2,1,3,4,1,3,7,2,1,3,4,3,1,1,2,1,2,6,8,e,2,1,a,3,a,2,6,1,1,3,4,1,3,4,7,3,7,4,e,3,3,5,1,1,2,4,1,4,5,2,6,5,3,1,1,4,4,1,3,2,9,8,3,2,c,4,3,2,a,b,4,4,2,3bq,7");
  const SNAPSHOT_SAFE = decodeIDs("1,1,1,1,1,1,1,1,1,2,1,1,4,2,1,2,1,3,1,1,2,1,4,1,4,4,1,3,3,2,4,2,1,2,1,2,1,3,2,1,3,2,1,1,2,1,5,1,2,1,1,2,5,1,5,1,2,2,2,4,1,1,2,2,2,2,3,1,1,1,1,4,1,1,1,1,6,1,2,8,4,2,2,1,2,4,1,2,2,2,1,1,1,2,1,1,2,1,2,3,1,2,3,1,4,2,1,1,3,5,2,1,2,4,3,1,5,4,1,5,5,4,1,5,3,2,1,2,4,4,3,1,2,3,1,1,1,1,6,5,3,3,1,1,3,2,5,1,1,1,1,3,1,1,3,3,1,1,1,1,1,3,4,1,1,3,1,4,1,3,1,3,1,1,3,3,1,4,4,1,1,2,1,1,2,1,5,1,2,2,4,2,2,1,1,1,7,1,1,2,1,2,1,1,1,3,2,4,3,4,2,2,1,2,2,2,3,2,4,6,1,5,1,1,1,9,2,1,3,3,1,1,1,2,3,1,1,3,1,2,1,1,3,3,3,1,2,2,1,1,1,5,1,1,2,4,3,5,4,1,1,1,2,1,1,7,1,6,3,2,2,1,3,2,4,1,3,2,3,8,7,2,1,7,5,1,3,1,1,2,1,1,2,1,1,6,1,1,1,1,1,5,3,1,2,2,2,2,1,3,1,1,1,6,1,2,3,1,1,2,1,2,1,1,1,4,1,1,2,2,2,2,5,1,1,1,3,1,1,1,2,1,2,2,1,1,3,2,5,2,2,1,2,5,2,1,1,1,1,5,2,1,2,3,1,1,1,3,1,4,1,1,2,1,3,1,1,3,2,3,2,5,2,1,2,6,1,1,2,2,2,1,1,2,2,5,2,5,1,2,2,4,4,8,1,1,4,a,1,2,3,1,e,2,1,6,4,1,1,2,4,1,2,6,1,1,1,1,2,7,2,5,1,1,1,1,2,1,1,2,3,4,3,4,1,3,3,4,2,4,1,5,2,2,1,1,1,2,2,2,1,9,1,6,3,1,2,1,2,1,1,1,1,3,1,1,4,1,2,2,1,1,2,1,2,1,1,8,2,3,2,1,1,1,1,1,a,1,5,3,1,2,1,1,1,1,1,1,1,2,1,1,2,1,1,a,a,2,2,4,1,1,1,3,1,1,1,2,3,2,1,2,3,2,2,1,3,1,3,1,2,1,1,2,4,2,1,1,1,2,3,1,1,1,1,1,2,2,1,1,a,1,2,1,1,5,1,1,1,2,3,1,1,1,1,1,1,1,1,1,1,2,1,5,2,1,1,1,2,2,1,4,3,2,3,1,1,2,5,2,1,4,2,6,3,2,2,2,2,2,7,2,1,2,3,1,2,1,1,1,7,2,1,1,3,3,1,2,1,1,2,2,2,1,4,4,1,1,1,7,f,7,a,2,8,c,2,7,1,2,2,4,7,2,1b,1r,q,a,10,1p,l,1p,6,1,y,3,4,c,h,3,5,2,3,2,1,1,6,3,1,e,m,t,c,2,1,4,1,8,3,9,1,5,3,1,2,3,1,6,5,7,4,4,2,6,2,1,4,2,4,4,1,1,4,3,1,3,3,1,1,1,1,1,1,1,1,2,1,1,1,3,2,1,1,1,1,1,1,2,2,1,1,3,1,1,5,1,4,1,1,2,1,1,1,1,2,1,1,4,1,1,4,1,2,2,1,1,1,1,1,1,4,3,2,1,2,1,2,1,1,1,1,1,1,1,2,1,1,2,1,1,1,1,2,1,1,1,4,1,1,1,1,1,1,1,3,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,2,1,1,1,1,1,1,1,5,1,1,2,1,2,1,2,1,1,1,3,2,1,2,4,1,2,1,1,3,1,1,2,2,3,2,1,1,1,1,1,1,1,1,1,1,2,2,1,1,1,1,1,1,2,3,1,1,1,1,1,1,1,2,1,1,1,3,1,1,6,1,1,1,1,1,1,1,1,1,2,2,1,1,1,1,2,1,1,1,1,1,1,1,3,1,1,1,2,1,1,1,1,1,3,1,2,2,1,1,1,1,2,2,2,1,1,1,1,4,1,1,1,1,1,1,1,1,1,1,1,1,1,3,1,2,1,2,1,1,1,2,1,3,1,2,1,1,3,1,1,1,1,3,4,1,3,3,1,1,2,1,1,3,5,1,2,1,1,2,1,1,2,1,1,2,1,2,1,3,1,1,1,2,2,1,2,2,1,1,1,1,4,1,2,1,1,1,1,1,1,1,1,2,1,2,1,2,2,1,1,1,3,2,1,1,1,1,1,1,3,1,1,2,2,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,3,1,3,1,1,1,1,1,1,2,3,1,1,3,2,3,1,1,2,1,1,3,1,1,1,2,2,3,2,1,2,1,3,1,1,1,3,2,2,1,1,1,1,1,3,1,1,2,1,2,2,2,1,2,1,1,3,3,1,1,2,1,1,1,2,1,1,1,1,1,1,1,2,1,1,2,2,2,1,1,2,1,1,2,1,1,1,3,1,2,1,1,1,1,3,1,1,1,1,1,1,1,1,1,2,4,4,1,1,7,6,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,3,2,1,1,1,1,1,2,1,1,1,1,1,3,1,1,2,1,6,2,2,1,1,1,2,1,3,2,7,4,4,2,4,3,3,1,4,3,1,2,3,3,1,1,2,2,1,1,1,1,2,1,2,1,1,1,2,1,3,2,1,2,b,2,1,1,1,1,1,2,1,1,2,2,4,2,2,2,1,2,2,1,1,1,1,1,1,3,2,3,1,3,1,4,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,2,1,3,2,1,1,3,2,1,1,1,1,1,2,1,1,4,1,1,3,1,3,1,1,1,1,3,4,1,2,1,2,1,2,1,1,1,3,2,2,1,1,1,3,1,1,2,1,1,2,1,1,1,1,1,1,1,1,1,2,1,2,1,1,1,3,1,2,1,1,2,5,1,1,2,4,1,1,1,3,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,5,3,1,1,3,1,1,2,4,3,1,2,2,2,3,2,1,1,2,1,1,2,1,1,3,2,3,1,3,1,2,1,1,1,1,2,1,1,4,3,2,1,2,2,1,3,2,1,2,1,2,1,1,5,1,1,1,2,3,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,2,4,2,1,2,5,2,1,1,1,1,1,1,1,3,4,1,2,1,1,3,1,3,1,2,1,1,1,3,1,1,1,2,3,2,3,1,1,5,1,2,1,1,2,1,1,1,1,1,3,4,2,1,1,1,1,1,1,3,2,2,1,1,2,1,3,1,1,1,1,1,1,1,2,1,2,2,1,1,1,1,1,2,1,1,1,3,1,1,1,1,4,3,2,1,2,1,2,1,2,1,1,2,1,4,2,6,1,1,1,1,1,1,1,2,3,1,1,3,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,5,1,1,4,3,2,1,3,1,2,1,1,1,1,1,1,1,1,1,2,1,2,2,1,1,2,1,1,1,1,1,2,2,4,1,2,1,1,3,1,2,1,2,1,1,2,1,1,1,1,3,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,2,1,3,1,3,5,1,1,2,3,1,2,1,3,2,1,1,2,1,1,1,2,1,3,3,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,3,1,1,2,1,1,4,1,1,1,1,1,1,1,1,3,2,1,2,1,1,1,5,1,2,2,2,1,2,2,3,2,2,1,1,1,3,1,1,2,2,1,2,1,1,1,1,1,1,1,1,1,1,2,3,2,1,3,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,3,3,3,3,1,2,1,1,1,3,1,3,1,1,1,1,1,1,1,1,2,1,1,2,4,2,2,2,2,3,2,1,3,1,4,2,1,1,1,1,2,1,5,1,1,2,2,2,1,1,1,1,4,4,1,1,3,1,1,1,1,1,1,1,1,1,2,1,1,2,1,1,4,2,1,1,1,1,1,3,1,1,3,1,2,1,1,1,1,1,1,1,1,1,1,3,2,1,3,1,2,1,1,3,3,1,1,1,2,1,1,1,1,1,1,2,3,1,1,3,1,1,2,1,1,1,1,1,1,2,1,2,1,4,2,2,4,2,1,2,1,1,3,4,1,1,2,3,2,1,3,1,1,1,2,1,4,1,1,1,1,1,1,1,2,1,3,2,1,1,5,1,5,1,1,2,1,2,1,1,3,3,1,4,3,3,1,3,3,3,1,1,1,1,2,2,1,1,1,2,1,1,1,3,2,3,1,2,3,2,3,1,1,3,1,1,1,3,4,1,2,1,1,1,1,1,1,1,1,1,1,3,1,3,2,2,1,1,1,1,1,1,1,3,1,3,1,1,1,1,3,4,1,1,1,1,1,1,1,2,2,3,1,1,1,2,1,1,1,1,4,1,3,1,1,1,1,1,2,1,2,2,1,1,1,2,1,1,1,2,3,2,1,3,1,1,1,2,1,1,1,1,2,2,1,1,1,1,3,1,1,1,1,1,3,2,1,1,1,1,1,2,3,1,1,3,5,1,2,4,1,2,1,1,1,1,2,1,3,1,1,1,1,3,1,1,1,1,1,1,1,1,2,1,2,1,3,1,2,1,1,1,1,1,3,1,1,2,2,2,2,4,1,3,1,2,2,1,2,2,1,1,1,1,1,2,1,2,1,2,2,1,2,5,1,1,2,2,1,5,2,4,1,1,2,3,2,3,1,1,1,1,1,2,2,3,1,1,4,3,2,2,3,1,1,4,1,1,1,1,4,2,1,1,1,2,1,2,3,1,1,1,1,1,1,2,1,1,1,2,1,2,4,1,1,3,2,1,2,3,1,1,5,1,1,1,1,2,2,3,1,1,2,2,1,3,2,1,1,1,1,2,1,2,4,1,3,1,1,1,1,1,1,1,1,1,4,4,3,4,1,3,2,1,1,3,2,5,2,3,2,1,1,1,1,1,2,2,1,1,2,2,2,1,4,1,1,3,1,3,1,7,1,1,2,1,1,1,3,1,1,2,1,2,1,5,2,1,1,2,2,1,1,1,1,1,1,1,1,3,7,1,2,1,1,1,3,1,2,1,3,1,2,3,1,1,1,2,1,1,1,3,2,1,1,1,2,1,1,4,1,4,2,2,3,1,1,2,2,2,4,1,1,1,1,1,1,1,1,1,1,1,4,1,1,1,1,2,1,1,3,2,1,2,2,2,1,1,2,2,1,1,2,2,1,1,1,6,1,2,3,2,1,2,1,1,2,3,1,1,1,6,1,1,1,3,1,1,1,1,1,1,1,1,1,1,1,2,1,2,1,1,2,1,1,1,1,2,1,1,1,2,2,2,1,1,1,1,3,1,1,1,1,1,1,1,4,1,1,4,1,1,1,1,1,1,1,1,1,2,1,1,3,3,1,1,1,1,1,1,1,2,2,1,1,1,1,2,3,4,1,1,1,1,3,2,2,4,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,2,1,2,1,1,1,2,1,1,1,1,1,1,1,2,1,2,2,1,1,1,1,1,1,1,1,1,2,2,2,e,7,3,j,1,5,7,4,1,1,1,4,1,1,9,c,3,1,7,1,2,1,1,9,10,1,2,1,5,2,j,2,r,7,5,a,2,d,l,1,9,2,1,r,2,1,2,5,4,7,p,3,g,2,1,5,3,d,9,1,1f,3,7,4,1,4,2,4,8,5,1,5,4,f,a,k,b,3,1,3,1,1,6,m,8,m,4,3,e,i,1,5,3,7,1,4,1,s,c,4,16,3,w,2,t,s,r,4,p,b,1,1,1,22,g,1,3,3,7,3,1,12,3,a,5,1,1,1,3,t,2,2,1,1,3,34,1,i,3,1,a,l,1,n,1f,4,6,8,3,3,1,2,2,2,1,2,4,3,1,3,2,2,3,3,1,1,b,2,3,4,7,l,8,1,4,8,1,7,f,l,2,g,2,4,4,d,b,5,3,3,6,3,a,2,b,1,e,a,3,2,o,9,6,1,1,1,2,1,1,1,1,1,6,5,8,5,1,1,3,3,7,2,3,3,1,3,5,11,s,g,2,6,5,3,l,9,3,8,5,z,h,g,e,4,d,9,1,6,v,5,1,1,10,a,g,1,2,a,2,1,8,k,h,1,2,1,4,8,2,1,7,b,c,b,7,j,3,9,8,15,1,4,6,2,1d,6,g,2,2,5,2,1,1,6,4,7,1,5,2,1,u,9,1,w,l,8,2,2,2,5,5,3,m,8,2,5,r,2,g,4,7,1,6,2,1,7,1,3,6,2,3,1,6,4,7,1,a,3,14,1b,1,v,9,j,1,3,u,7,b,9,2,2,3,2,1,1,1,1,2,1,2,2,1,1,1,1,1,2,1,1,1,1,1,1,2,2,1,1,2,1,1,2,1,1,1,1,1,1,1,1,1,1,9,2,3,1,2,1,2,2,1,2,1,1,2,1,3,1,4,2,1,4,a,1,2,1,1,1,1,1,1,2,2,2,1,2,1,1,5,1,3,1,2,1,1,2,1,3,2,1,3,2,4,1,1,1,2,2,2,1,1,1,3,3,2,1,1,3,3,2,1,6,2,2,1,1,2,1,4,1,1,3,5,1,1,1,1,4,2,2,1,2,1,2,1,2,2,1,1,2,1,1,1,1,1,1,1,3,2,1,4,1,1,1,2,1,2,1,1,1,1,1,1,1,1,1,1,1,1,3,1,1,2,1,1,2,1,1,1,1,1,2,4,1,1,1,3,1,2,6,1,1,2,1,1,1,1,1,2,1,1,1,1,1,3,1,1,1,2,1,1,2,1,1,1,1,1,1,2,1,3,3,2,1,1,2,1,2,1,1,2,1,3,1,2,2,1,1,1,1,1,1,1,1,3,1,1,1,1,1,1,1,3,1,4,1,1,2,1,1,2,4,1,3,1,1,1,1,1,2,1,1,2,1,3,1,1,1,1,1,1,2,1,1,1,1,1,2,2,2,1,2,2,2,3,1,1,1,2,1,1,1,1,1,1,1,6,2,1,1,1,2,1,1,1,1,1,1,1,2,1,3,1,1,1,1,2,1,2,1,5,3,2,7,1,1,1,1,2,1,1,1,1,2,2,4,2,2,2,1,2,2,1,1,1,2,1,6,1,1,1,2,3,2,1,1,1,1,1,3,2,1,1,1,1,1,5,1,1,1,1,3,5,1,1,1,1,2,1,1,1,2,2,1,2,2,1,2,3,1,1,1,3,2,1,1,1,1,2,1,5,1,2,4,4,1,2,1,1,2,1,4,1,2,1,1,1,3,2,1,3,1,1,1,1,1,5,1,3,1,1,3,1,1,4,1,1,1,1,1,1,1,1,2,4,2,1,1,1,2,1,2,1,2,2,1,1,3,1,1,2,1,1,1,1,2,1,2,1,1,3,1,3,1,2,2,3,2,1,1,3,2,2,1,1,2,4,3,1,1,2,1,2,1,2,1,2,1,2,1,2,1,2,2,1,1,1,1,1,2,1,3,3,2,4,1,1,1,5,4,1,1,1,1,1,2,1,2,1,1,1,1,1,2,3,1,2,4,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,3,1,2,1,1,2,3,3,3,1,3,1,1,1,3,3,1,2,2,1,1,2,1,2,2,1,1,1,2,2,1,1,1,2,2,1,1,2,2,1,1,2,1,1,1,2,1,1,1,2,1,1,1,1,3,1,2,1,1,1,2,2,1,1,1,1,1,1,3,2,1,1,4,6,2,4,3,3,1,1,1,1,3,1,1,2,1,1,1,1,2,1,2,1,1,1,3,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,2,2,2,1,3,1,1,1,1,1,2,1,1,2,5,1,2,1,3,1,2,5,1,1,1,1,2,3,2,1,1,2,1,1,1,1,2,2,1,1,5,2,1,1,1,2,3,1,2,1,7,1,1,1,1,3,1,1,1,1,1,1,1,2,1,2,1,2,2,1,3,3,2,1,2,1,1,2,4,1,2,2,2,1,1,1,1,1,2,4,1,1,1,2,1,1,1,4,1,1,3,2,1,3,1,2,1,1,2,2,3,1,1,1,1,1,3,2,1,3,1,3,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,3,3,3,2,1,1,3,1,2,7,1,2,2,2,4,2,1,3,1,1,1,4,3,1,3,4,1,2,1,4,1,1,1,1,1,2,2,2,2,1,1,1,5,3,1,1,1,1,1,2,2,2,1,1,1,2,2,1,1,1,2,3,1,4,1,3,2,1,5,4,1,1,1,1,1,2,1,2,3,2,1,1,2,5,1,5,1,1,4,3,2,1,2,3,1,1,1,2,1,1,2,2,2,1,2,1,1,1,1,1,2,1,2,1,2,3,9,2,3,2,1,1,1,1,1,3,7,2,1,1,5,3,1,1,1,2,1,6,1,2,1,1,2,1,2,1,1,1,1,1,1,1,1,1,5,1,1,1,1,1,5,5,2,4,1,4,1,2,3,1,1,1,3,1,1,1,1,1,1,1,1,2,2,1,7,1,2,3,1,2,1,1,1,3,3,1,3,2,1,4,6,1,1,3,1,1,1,1,1,2,1,1,1,1,1,4,2,4,1,2,1,1,1,1,2,2,1,1,4,1,3,1,3,4,5,1,2,1,4,1,1,1,2,2,1,1,2,1,1,5,1,1,2,2,1,5,4,1,1,1,1,6,1,2,1,1,1,1,1,2,1,6,1,2,1,1,1,1,2,1,1,1,1,1,1,1,1,1,3,8,1,1,1,2,1,1,2,1,2,3,1,1,1,7,4,1,1,1,1,1,1,1,1,1,2,1,1,1,6,2,1,1,1,1,1,1,1,2,1,1,3,1,1,3,1,2,1,1,1,1,5,2,3,2,1,2,2,1,1,1,1,1,2,5,1,1,1,1,5,1,1,1,1,1,1,1,1,1,1,5,3,1,1,5,1,1,2,2,1,1,1,1,5,1,3,2,1,1,1,2,4,6,1,1,4,1,1,2,1,2,1,1,1,1,2,1,3,2,3,2,1,3,1,1,2,1,1,1,1,2,4,2,2,2,2,2,1,1,6,1,3,2,3,1,1,4,1,3,1,2,1,1,1,5,1,1,1,1,2,1,1,3,1,1,1,2,1,1,1,5,3,1,1,1,1,2,1,1,1,2,5,1,4,1,1,1,1,3,1,1,1,1,1,1,1,2,3,4,1,3,3,2,1,2,1,2,1,2,1,1,4,1,1,1,1,1,1,3,1,1,1,1,1,1,1,1,1,2,1,2,4,3,1,1,1,1,1,1,1,3,2,1,1,1,2,1,1,3,2,1,1,1,1,1,2,1,3,1,2,1,1,1,1,2,1,1,1,1,1,1,1,1,1,2,2,1,4,2,1,1,1,3,2,1,1,1,2,2,1,1,1,1,1,1,4,1,2,1,3,1,1,2,1,1,2,1,1,1,2,1,1,1,1,1,2,1,1,1,1,1,1,3,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,2,1,1,1,1,2,3,1,1,1,3,2,4,1,1,1,1,2,1,3,1,2,1,1,1,1,1,1,1,1,1,1,4,2,2,2,1,1,1,1,1,2,1,1,1,1,1,1,1,2,2,2,1,1,1,1,1,1,1,1,1,2,1,3,1,1,2,1,1,1,2,1,1,1,2,3,1,1,1,1,1,1,1,1,1,1,1,3,1,1,3,1,1,1,1,2,1,1,1,2,1,1,1,2,1,1,1,1,1,4,1,1,4,1,1,1,1,2,1,1,3,1,1,1,2,2,1,1,3,1,1,1,1,4,1,1,1,2,1,1,1,1,3,2,1,2,1,2,1,1,1,2,2,1,2,5,1,2,1,1,2,1,1,2,1,1,2,1,3,1,1,1,3,1,1,1,1,3,1,2,2,1,1,1,2,1,1,1,1,4,1,3,5,2,3,3,3,3,1,1,1,1,3,1,2,2,1,1,1,1,1,1,2,1,2,1,1,1,1,1,1,1,3,2,1,2,1,1,1,1,1,1,2,1,5,1,1,1,1,1,1,2,1,4,1,1,1,1,1,1,1,1,1,3,2,1,1,1,1,3,2,1,1,1,7,2,1,6,1,1,2,1,3,4,2,2,1,1,1,1,2,1,1,1,3,1,1,1,5,3,1,1,1,1,1,1,1,2,2,1,1,2,1,2,1,1,1,1,1,2,1,1,1,1,1,1,2,2,1,2,1,1,3,1,1,1,1,1,1,1,1,1,1,1,2,1,3,2,1,1,1,1,1,1,1,1,5,1,2,1,3,1,1,2,1,3,1,3,1,1,1,1,3,1,1,2,2,1,3,1,3,2,1,1,1,1,1,2,1,1,1,1,1,1,1,2,1,1,1,1,2,2,2,1,1,1,1,1,2,1,2,1,1,1,1,1,1,2,1,1,1,5,2,1,1,1,1,5,2,2,1,2,1,2,1,1,4,1,1,1,1,1,1,1,1,2,1,1,1,1,1,2,2,1,1,1,1,3,2,2,2,1,2,1,1,1,1,1,1,2,1,1,1,2,6,2,1,1,1,1,4,2,1,1,3,3,1,1,2,1,1,2,2,1,1,1,1,1,1,1,2,2,1,1,2,1,1,1,2,4,1,1,1,1,1,3,1,1,1,3,1,1,1,2,1,2,1,1,3,1,2,1,2,3,1,1,1,3,1,1,1,6,1,1,1,1,1,2,1,1,3,1,1,1,1,2,2,2,5,1,1,1,1,1,2,1,1,1,1,5,2,1,1,1,1,1,3,1,1,2,2,1,3,2,1,1,1,4,1,2,3,1,1,1,4,3,1,1,3,1,1,1,1,1,2,5,2,1,1,6,2,2,6,1,1,3,1,2,1,1,1,1,1,2,3,3,1,3,1,4,3,2,1,1,1,1,2,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,2,2,4,1,1,1,1,1,1,1,2,1,2,2,1,1,1,1,1,1,2,2,1,1,1,1,4,1,2,1,1,3,1,2,1,1,2,1,1,1,1,1,2,1,2,1,2,1,1,2,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,2,1,2,1,2,1,1,1,4,2,1,1,3,1,1,2,1,2,2,2,1,1,1,1,2,1,1,1,3,4,1,1,2,1,1,3,1,2,2,1,1,1,1,1,1,1,2,2,1,1,1,1,2,1,2,2,1,1,1,1,1,1,1,1,1,1,2,1,1,2,1,2,2,1,1,1,1,1,1,1,1,2,1,1,1,1,2,1,1,1,2,1,1,2,1,1,2,2,1,3bu");

  function catalogURL(params, page) {
    const parts = ["page=catalog"];
    for (const [key, value] of params) parts.push(`${key}=${queryValue(value)}`);
    if (page > 1) parts.push(`p=${page}`);
    return `${BASE_URL}/index.php?${parts.join("&")}`;
  }

  // --- parsing ----------------------------------------------------------------
  function parseCards(html) {
    const items = [];
    const seen = new Set();
    for (const match of String(html || "").matchAll(/<article class="explore-card"[^>]*?data-comic-id="(\d+)"[^>]*>([\s\S]*?)<\/article>/gi)) {
      const part = match[2];
      const link = part.match(/<a\b[^>]*href="(?:https:\/\/(?:v2\.|www\.)?komikcast\.ac)?\/index\.php\?comic=([a-z0-9][a-z0-9._-]*)"/i);
      if (!link) continue;
      const href = normalizedSeriesURL(`/index.php?comic=${link[1]}`);
      const titleMatch = part.match(/<h2>\s*<a\b[^>]*>([\s\S]*?)<\/a>\s*<\/h2>/i);
      const title = stripHTML(titleMatch ? titleMatch[1] : "");
      if (!title || seen.has(href)) continue;
      seen.add(href);
      const formatMatch = part.match(/<span class="explore-format"[^>]*>([\s\S]*?)<\/span>/i);
      const imageMatch = part.match(/<img\b[^>]*\bsrc="([^"]+)"/i);
      items.push({
        numericID: Number(match[1]),
        id: href,
        href,
        title,
        image: imageMatch ? absoluteURL(imageMatch[1]) : "",
        format: formatMatch ? stripHTML(formatMatch[1]) : "",
        latest: stripHTML((part.match(/<p class="explore-meta"[^>]*>\s*<span>([\s\S]*?)<\/span>/i) || [])[1] || ""),
      });
    }
    return items;
  }

  function parseDetailsHTML(html, href) {
    const heading = html.match(/<h1\b[^>]*id="series-title"[^>]*>([\s\S]*?)<\/h1>/i);
    const title = stripHTML(heading ? heading[1] : "");
    if (!title) throw new Error(`${NAME} details did not contain a title.`);
    const cover = html.match(/<img\b[^>]*class="detail-cover"[^>]*\bsrc="([^"]+)"/i)
      || html.match(/<img\b[^>]*\bsrc="([^"]+)"[^>]*class="detail-cover"/i);
    const image = cover ? absoluteURL(cover[1]) : "";
    const description = stripHTML((html.match(/<p class="synopsis"[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || "").replace(/^"|"$/g, "");
    const genreBlock = (html.match(/<div class="genres">([\s\S]*?)<\/div>/i) || [])[1] || "";
    const genres = Array.from(genreBlock.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)).map((entry) => stripHTML(entry[1])).filter(Boolean);
    const facts = {};
    for (const row of html.matchAll(/<dt>([\s\S]*?)<\/dt>\s*<dd>([\s\S]*?)<\/dd>/gi)) facts[normalizeName(row[1])] = stripHTML(row[2]);
    const author = stripHTML((html.match(/<p class="series-author"[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || "") || facts.penulis || "";
    return {
      id: href,
      href,
      url: href,
      title,
      description,
      image,
      authors: author ? [author] : [],
      author,
      genres,
      status: facts.status || "Unknown",
      format: facts.format || "",
      type: facts.format || "",
    };
  }

  function chapterBlockedMarker(text) {
    return /\b(?:locked|terkunci|premium|vip|koin|coin|early access|akses awal)\b/i.test(text);
  }

  function parseChaptersHTML(html, seriesURL) {
    const chapters = [];
    const seen = new Set();
    if (!slugOf(seriesURL)) throw new Error(`Invalid ${NAME} series identifier.`);
    const section = (String(html || "").match(/<div class="chapter-grid">([\s\S]*?)(?:<p id="chapter-empty"|<\/section>)/i) || [])[1] || "";
    for (const entry of section.matchAll(/<a\b([^>]*class="chapter-row"[^>]*)>([\s\S]*?)<\/a>/gi)) {
      const hrefMatch = entry[1].match(/href="([^"]+)"/i);
      if (!hrefMatch) continue;
      let href;
      try { href = normalizedChapterURL(decodeEntities(hrefMatch[1])); } catch (_) { continue; }
      if (seen.has(href)) continue;
      if (chapterBlockedMarker(entry[1]) || chapterBlockedMarker(stripHTML(entry[2]))) continue;
      const strong = entry[2].match(/<strong>([\s\S]*?)<\/strong>/i);
      const title = stripHTML((strong ? strong[1].replace(/<small\b[\s\S]*?<\/small>/gi, " ") : "")).trim();
      if (!title) continue;
      const dateMatch = entry[2].match(/<time\b[^>]*datetime="(\d{4}-\d{2}-\d{2})/i);
      const numberMatch = entry[1].match(/data-number="([0-9.]+)"/i);
      seen.add(href);
      chapters.push({
        id: href,
        href,
        url: href,
        title,
        number: numberMatch ? Number(numberMatch[1]) : chapterNumber(title),
        releaseDate: dateMatch ? dateMatch[1] : null,
        language: "id",
      });
    }
    const declared = Number((String(html).match(/<h2 id="chapters-title">\s*(\d+)\s+Chapter/i) || [])[1] || 0);
    if (declared && chapters.length < declared) {
      const skipped = (section.match(/class="chapter-row"/g) || []).length;
      if (skipped < declared) throw new Error(`${NAME} chapter list is incomplete (${chapters.length} of ${declared}).`);
    }
    return chapters;
  }

  function parseImagesHTML(html) {
    const block = (String(html || "").match(/<div class="reading-pages"[^>]*>([\s\S]*?)<\/div>/i) || [])[1];
    if (block === undefined) throw new Error(`${NAME} chapter page did not contain reader data.`);
    if (chapterBlockedMarker(String(html).slice(0, 20000).replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<[^>]+>/g, " ").slice(0, 4000)) && !/data-source-src=/i.test(block)) {
      throw new Error(`${NAME} chapter is locked.`);
    }
    const pages = [];
    const seen = new Set();
    for (const tag of block.matchAll(/<img\b[^>]*\bdata-reader-src="[^"]*"[^>]*>/gi)) {
      const source = (tag[0].match(/\bdata-source-src="([^"]+)"/i) || [])[1]
        || (tag[0].match(/\bdata-proxy-src="([^"]+)"/i) || [])[1]
        || "";
      const url = absoluteURL(source);
      if (!url.startsWith("https://")) continue;
      const host = (url.match(/^https:\/\/([^/?#]+)/) || [])[1] || "";
      if (host !== MEDIA_HOST && host !== "v2.komikcast.ac") continue;
      if (seen.has(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { ...IMAGE_HEADERS } });
    }
    const counter = (String(html).match(/id="reader-page-counter">\s*\d+\s*\/\s*(\d+)/i) || [])[1];
    if (counter && pages.length < Number(counter)) throw new Error(`${NAME} chapter page list is incomplete (${pages.length} of ${counter}).`);
    return pages;
  }

  function hasNext(html) {
    return /aria-label="Halaman berikutnya"/i.test(String(html));
  }

  function listURL(query, page) {
    const currentPage = Math.max(1, Number(page) || 1);
    if (query === "__feed:popular") return catalogURL([["sort", "popular"]], currentPage);
    if (query === "__feed:latest") return catalogURL([["sort", "updated"]], currentPage);
    const text = String(query || "").trim().slice(0, 200);
    return catalogURL([["q", text]], currentPage);
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const key = String(query || "");
    const isFeed = key === "__feed:latest" || key === "__feed:popular";
    if (!isFeed && !key.trim()) return { items: [], hasMore: false };
    let html = await fetchDirect(listURL(key, currentPage), { maxBytesHint: 3 * 1024 * 1024 });
    let cards = parseCards(html);
    let usedWordLookup = false;
    const words = isFeed ? [] : normalizeName(key).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    if (!cards.length && words.length > 1 && currentPage === 1) {
      // The site only finds an exact run of characters ("full time" misses
      // "Full-Time"), so look up the longest word and match the rest here.
      usedWordLookup = true;
      const longest = words.reduce((best, word) => (word.length > best.length ? word : best));
      html = await fetchDirect(listURL(longest, 1), { maxBytesHint: 3 * 1024 * 1024 });
      cards = parseCards(html).filter((card) => {
        const title = normalizeName(card.title);
        return words.every((word) => title.includes(word));
      });
    }
    if (!cards.length && !/class="explore-grid"|Tidak ada|tidak ditemukan|belum ada/i.test(html)) {
      throw new Error(`${NAME} listing page was not recognised.`);
    }
    if (isFeed && !cards.length && currentPage === 1) throw new Error(`${NAME} listing returned no titles.`);
    const hasMore = cards.length > 0 && !usedWordLookup && hasNext(html);
    let items = [];
    let lookups = 0;
    for (const card of cards) {
      if (SNAPSHOT_BLOCKED.has(card.numericID)) continue;
      // Titles with no chapters yet ("Chapter belum tersedia" / "Ch. 0") cannot be opened.
      if (!(Number((card.latest.match(/^Ch\.\s*([0-9]+(?:\.[0-9]+)?)/i) || [])[1]) > 0)) continue;
      if (!card.format || !ALLOWED_FORMATS.has(normalizeName(card.format))) continue;
      if (ADULT_TITLE_PATTERN.test(normalizeName(card.title)) || ADULT_TITLE_PATTERN.test(normalizeName(slugOf(card.href)))) continue;
      if (!SNAPSHOT_SAFE.has(card.numericID)) {
        const slug = slugOf(card.href);
        let verdict = cachedVerdict(slug);
        if (!verdict) {
          if (lookups >= MAX_UNKNOWN_LOOKUPS) continue;
          lookups += 1;
          try {
            verdict = (await titleVerdictFromHTML(await fetchDirect(card.href, { maxBytesHint: 3 * 1024 * 1024 }), card.href)).verdict;
          } catch (_) { continue; }
        }
        if (!verdict.ok) continue;
      }
      items.push(card);
    }
    items = items.map(({ id, href, title, image }) => ({ id, href, title, image }));
    if (currentPage <= 1 || !searchSeenByQuery.has(key)) searchSeenByQuery.set(key, new Set());
    const seen = searchSeenByQuery.get(key);
    items = items.filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
    return { items, hasMore };
  }

  async function titleVerdictFromHTML(html, href) {
    const details = parseDetailsHTML(html, href);
    const verdict = verdictFor(details.genres, details.format, details.title, slugOf(href));
    rememberVerdict(slugOf(href), verdict);
    return { details, verdict };
  }

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    const { details, verdict } = await titleVerdictFromHTML(await fetchDirect(href, { maxBytesHint: 3 * 1024 * 1024 }), href);
    if (!verdict.ok) throw refuse(verdict);
    return details;
  }

  async function extractChapters(id) {
    const href = normalizedSeriesURL(id);
    const html = await fetchDirect(href, { maxBytesHint: 8 * 1024 * 1024 });
    const { verdict } = await titleVerdictFromHTML(html, href);
    if (!verdict.ok) throw refuse(verdict);
    const chapters = parseChaptersHTML(html, href);
    if (!chapters.length) throw new Error(`${NAME} returned no chapters for this series.`);
    return chapters;
  }

  async function extractImages(id) {
    const href = normalizedChapterURL(id);
    const html = await fetchDirect(href, { maxBytesHint: 4 * 1024 * 1024 });
    // The chapter page links back to its series; without that link the title
    // cannot be checked, so the chapter is refused.
    const owner = html.match(/<a\b[^>]*href="((?:https:\/\/(?:v2\.|www\.)?komikcast\.ac)?\/index\.php\?comic=[a-z0-9][a-z0-9._-]*)"[^>]*class="reader-title"/i)
      || html.match(/<a\b[^>]*class="reader-title"[^>]*href="((?:https:\/\/(?:v2\.|www\.)?komikcast\.ac)?\/index\.php\?comic=[a-z0-9][a-z0-9._-]*)"/i);
    if (!owner) throw new Error(`${NAME} chapter page did not identify its series; refusing to open it unchecked.`);
    const seriesURL = normalizedSeriesURL(decodeEntities(owner[1]));
    // Always check live: the verdict cache is only filled by live page reads.
    const seriesHTML = await fetchDirect(seriesURL, { maxBytesHint: 8 * 1024 * 1024 });
    const { verdict } = await titleVerdictFromHTML(seriesHTML, seriesURL);
    if (!verdict.ok) throw refuse(verdict);
    // The chapter must be one of the checked series' own chapters.
    const own = new RegExp(`href="${href.replace(BASE_URL, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`);
    if (!own.test(seriesHTML)) throw new Error(`${NAME} chapter does not belong to the checked title.`);
    const pages = parseImagesHTML(html);
    if (!pages.length) throw new Error(`${NAME} chapter returned no readable pages.`);
    return pages;
  }

  async function discoveryHome() {
    const popular = await searchResults("__feed:popular", 1);
    const latest = await searchResults("__feed:latest", 1);
    return {
      sections: [
        { id: "popular", title: "Populer", items: popular.items },
        { id: "latest", title: "Update Terbaru", items: latest.items },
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
