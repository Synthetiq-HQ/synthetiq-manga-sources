"use strict";

// LelManga (French scanlation reader) - MangaStream WordPress theme.
// The theme-specific parsing (cards, details, chapter list, ts_reader pages) is
// kept in the "MangaStream theme parsing" section so other sites on the same
// theme can reuse it; everything site-specific is in the constants below.
(() => {
  const NAME = "LelManga";
  const BASE_URL = "https://www.lelmanga.com";
  const HOST_PATTERN = "(?:www\\.)?lelmanga\\.com";
  const HOST_RE = /^(?:[a-z0-9-]+\.)*lelmanga\.com$/i;
  // Series live under /<type>/<slug>; chapters are a single path segment.
  const SERIES_PREFIXES = ["manga", "manhwa", "manhua", "comic"];
  const NON_CHAPTER_SEGMENTS = new Set([
    ...SERIES_PREFIXES, "genres", "page", "wp-content", "wp-json", "feed", "tag", "author", "category", "bookmark", "contact",
  ]);
  const DEFAULT_HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    Referer: `${BASE_URL}/`,
  };
  // The app's default image User-Agent claims to be desktop Chrome, which the
  // site answers with HTTP 403. Identify the reader honestly instead.
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    Referer: `${BASE_URL}/`,
    "User-Agent": "SynthetiqBooks-LelManga/0.1.1 (+https://github.com/Synthetiq-HQ/synthetiq-manga-sources; open-source reader module)",
  };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_SPACING = 1000;
  const GET_CACHE_TTL = 45_000;
  const getCache = new Map();
  const VERDICT_TTL = 6 * 60 * 60 * 1000;
  const MAX_UNKNOWN_LOOKUPS = 6;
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
    const named = {
      amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', rsquo: "\u2019", lsquo: "\u2018", hellip: "\u2026",
      eacute: "\u00e9", egrave: "\u00e8", ecirc: "\u00ea", euml: "\u00eb", agrave: "\u00e0", acirc: "\u00e2", auml: "\u00e4",
      icirc: "\u00ee", iuml: "\u00ef", ocirc: "\u00f4", ouml: "\u00f6", ugrave: "\u00f9", ucirc: "\u00fb", uuml: "\u00fc",
      ccedil: "\u00e7", oelig: "\u0153", Eacute: "\u00c9", Egrave: "\u00c8", Ecirc: "\u00ca", Agrave: "\u00c0", Ccedil: "\u00c7",
      ndash: "\u2013", mdash: "\u2014", laquo: "\u00ab", raquo: "\u00bb", ldquo: "\u201c", rdquo: "\u201d", plus: "+",
    };
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_, decimal) => String.fromCodePoint(parseInt(decimal, 10)))
      .replace(/&([a-z]+);/gi, (match, name) => named[name] || named[name.toLowerCase()] || match);
  }

  function stripHTML(value) {
    return decodeEntities(
      String(value || "")
        .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
        .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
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

  // Jetpack (Photon) serves some covers and older chapter pages through
  // https://i0.wp.com/<original host>/<path>?<photon options>; the original on
  // the site's own host is used instead (photon-only options are dropped).
  const PHOTON_OPTIONS = new Set(["resize", "fit", "w", "h", "crop", "quality", "strip", "ssl", "zoom", "filter", "lb", "webp"]);
  function ownHostImage(value) {
    const url = absoluteURL(value);
    const photon = url.match(/^https:\/\/i[0-3]\.wp\.com\/((?:www\.)?lelmanga\.com)(\/[^?#]*)(?:\?([^#]*))?/i);
    if (!photon) return url;
    const query = (photon[3] || "").split("&").filter((part) => part && !PHOTON_OPTIONS.has(part.split("=")[0].toLowerCase()));
    return `https://${photon[1]}${photon[2]}${query.length ? `?${query.join("&")}` : ""}`;
  }

  function isOwnHost(url) {
    const match = String(url).match(/^https:\/\/([^/?#:]+)/i);
    return Boolean(match && HOST_RE.test(match[1]));
  }

  function normalizedSeriesURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https://${HOST_PATTERN})?/(${SERIES_PREFIXES.join("|")})/([a-z0-9][a-z0-9._%-]*)/?(?:[?#].*)?$`, "i"));
    if (match) return `${BASE_URL}/${match[1].toLowerCase()}/${match[2].toLowerCase()}`;
    throw new Error(`Invalid ${NAME} series identifier.`);
  }

  function normalizedChapterURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https://${HOST_PATTERN})?/([a-z0-9][a-z0-9._%-]*)/?(?:[?#].*)?$`, "i"));
    const slug = match ? match[1].toLowerCase() : "";
    // Chapter slugs are "<series-slug>-<number>".
    if (slug && /[0-9]$/.test(slug) && !NON_CHAPTER_SEGMENTS.has(slug)) return `${BASE_URL}/${slug}`;
    throw new Error(`Invalid ${NAME} chapter identifier.`);
  }

  function slugOf(seriesURL) {
    return (String(seriesURL).match(new RegExp(`/(?:${SERIES_PREFIXES.join("|")})/([^/?#]+)`)) || [])[1] || "";
  }

  function chapterNumber(title) {
    const match = String(title || "").match(/(?:chapitre|chapter|volume|tome|vol\.?|ch\.?)\s*([0-9]+(?:[.,][0-9]+)?)/i);
    return match ? Number(match[1].replace(",", ".")) : null;
  }

  const FRENCH_MONTHS = {
    janvier: 1, "f\u00e9vrier": 2, fevrier: 2, mars: 3, avril: 4, mai: 5, juin: 6, juillet: 7,
    "ao\u00fbt": 8, aout: 8, septembre: 9, octobre: 10, novembre: 11, "d\u00e9cembre": 12, decembre: 12,
  };

  // "d\u00e9cembre 20, 2026" (the theme's format) or "20 d\u00e9cembre 2026".
  function parseFrenchDate(value) {
    const text = String(value || "").trim().toLowerCase();
    const monthFirst = text.match(/^([^\s\d,]+)\s+(\d{1,2}),?\s+(\d{4})$/);
    const dayFirst = text.match(/^(\d{1,2})\s+([^\s\d,]+),?\s+(\d{4})$/);
    const [day, month, year] = monthFirst ? [monthFirst[2], monthFirst[1], monthFirst[3]] : dayFirst ? [dayFirst[1], dayFirst[2], dayFirst[3]] : [];
    if (!month || !FRENCH_MONTHS[month]) return null;
    const pad = (n) => String(n).padStart(2, "0");
    return `${year}-${pad(FRENCH_MONTHS[month])}-${pad(day)}`;
  }

  // --- content gate -----------------------------------------------------------
  // Adult / sexualised titles are excluded everywhere (search, feeds, details,
  // chapters, images). The site mixes in Adulte, Erotica/Erotique, Smut, Loli,
  // Shota, Incest, Mature, Ecchi, Suggestive, Sexual violence, boys/girls love
  // genres, its catalogue filter can only include genres and cards carry no
  // genres, so:
  //  * the module ships a reviewed snapshot (taken from the site's own genre
  //    filters) of titles in a blocked genre and of titles that have at least
  //    one readable, non-blocked genre. Listings hide blocked titles and show
  //    only snapshot-safe titles;
  //  * a listed title the snapshot does not know (added since) is looked up on
  //    its own title page and listed only if its genres are readable and none
  //    is blocked; at most MAX_UNKNOWN_LOOKUPS per call, the rest are hidden;
  //  * only the readable book types (manga, manhwa, manhua, comic) are listed;
  //  * details and chapters check the genre tags and type on the title page,
  //    and images resolve the chapter's series and check that verdict, always
  //    live (never from the snapshot).
  // Every step fails closed: unreadable genres or type, or an unrecognised
  // page refuses the title.
  const BLOCKED_GENRES = [
    "adult", "adulte", "mature", "smut", "ecchi", "erotique", "erotic", "erotica", "hentai", "pornographique", "pornographic",
    "r-18", "r18", "nsfw", "yaoi", "yuri", "shojo ai", "shonen ai", "boys love", "girls love",
    "lemon", "lolicon", "loli", "shotacon", "shota", "doujinshi", "sexuel", "sexual", "sexual violence", "incest",
    "harem", "reverse harem", "gore", "suggestive", "homosexualite",
    "sexe", "sexy", "erotisme", "nudite", "nudity", "pedophilie", "pedophilia", "18+", "+18", "bl", "gl",
  ];
  const ADULT_NAME_PATTERN = /adult|mature|smut|ecchi|erotic|hentai|porn|r-?18|nsfw|sexuel|sexual|yaoi|yuri|shojo.?ai|shonen.?ai|boys.?love|girls.?love|lemon|loli|shota|incest|doujin|harem|suggestive|homosexual|sexe|sexy|erotism|nudit|pedophil|\b18\s*\+|\+\s*18/i;
  const ADULT_TITLE_PATTERN = /hentai|porn|\bsex(?:e|y|ual)?\b|erotic|\bnsfw\b|\br-?18\b|\becchi\b|lolicon|shotacon|\bloli\b|\bshota\b/i;
  const ALLOWED_TYPES = new Set(["manga", "manhwa", "manhua", "comic", "comics"]);

  // Folds case, accents, full-width forms and zero-width characters, and drops
  // apostrophes so "Girl's Love" and "Girls Love" compare equal.
  function normalizeName(value) {
    return stripHTML(value)
      .normalize("NFKC")
      .replace(/[\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufeff]/g, "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/['\u2018\u2019\u02bc`\u00b4]/g, "")
      .replace(/[^a-z0-9+]+/g, " ")
      .trim();
  }
  const BLOCKED_GENRE_SET = new Set(BLOCKED_GENRES.map(normalizeName));

  // Descriptions that flag adult content ("Contenu mature", "+18", ...).
  const ADULT_DESCRIPTION_PATTERN = /contenu\s+(?:mature|adulte|pour\s+adultes?|explicite|sexuel|r\s*18)|(?:mature|adult)\s+content|for\s+adults?\s+only|r-?18|\b18\s*\+|\+\s*18\b|\b18\s+ans\s+et\s+plus|r(?:e|\u00e9)serv(?:e|\u00e9)\s+aux\s+adultes/i;

  function isBlockedName(value) {
    const name = normalizeName(value);
    return BLOCKED_GENRE_SET.has(name) || ADULT_NAME_PATTERN.test(name);
  }

  // Returns {ok, reason}. Titles with no readable genre or type are refused.
  function verdictFor(genres, type, title, description) {
    const list = (genres || []).filter(Boolean);
    if (!list.length) return { ok: false, reason: "its genres could not be read" };
    const hit = list.find(isBlockedName);
    if (hit) return { ok: false, reason: `it is tagged "${hit}"` };
    if (!type || !ALLOWED_TYPES.has(normalizeName(type))) return { ok: false, reason: `its type "${type || "unknown"}" is not a readable comic type` };
    if (title && ADULT_TITLE_PATTERN.test(normalizeName(title))) return { ok: false, reason: "its title is adult-themed" };
    if (description && ADULT_DESCRIPTION_PATTERN.test(String(description).normalize("NFKC").replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, ""))) return { ok: false, reason: "its description flags adult content" };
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

  function listingURL(params, page) {
    const parts = [];
    for (const [key, value] of params) parts.push(`${key}=${queryValue(value)}`);
    if (page > 1) parts.push(`page=${page}`);
    return `${BASE_URL}/manga${parts.length ? `?${parts.join("&")}` : ""}`;
  }

  function hasNextListing(html, page) {
    return new RegExp(`href=["'][^"']*[?&;]page=${page + 1}(?:[&"'#]|&#0?38;|&amp;)`, "i").test(html);
  }

  // Reviewed snapshot (2026-12-22) read from the site's own genre filters:
  // BLOCKED = titles in Adulte, Erotica, Erotique, Smut, Loli, Shota, Incest,
  // Mature, Ecchi, Suggestive, Sexual violence, Harem, Gore, Yaoi, Yuri, boys/girls
  // love, Shojo-ai, Shonen-ai, Doujinshi or Homosexualité;
  // SAFE = readable-type titles with at least one common readable genre and none
  // of those. Titles in neither list are checked live (bounded) or hidden.
  const SNAPSHOT_BLOCKED = new Set(`
7-nin-no-nemuri-hime
a-jamais-cheres-premieres-fois-voici-comment-apres-chaque-pari-mon-amie-denfance-me-les-a-toutes-volees
a-propos-de-ma-vie-de-couple-avec-mon-amie-denfance-que-je-croyais-etre-un-garcon
a-sunny-night-walk
a-wolf-has-appeared
amano-megumi-wa-sukidarake
ansatsu-skill-de-isekai-saikyou-renkinjutsu-to-ansatsujutsu-wo-kiwameta-ore-wa-sekai-wo-kage-kara-shihai-suru
apres-avoir-sauve-ma-camarade-de-classe-aux-cheveux-noirs-et-au-coeur-de-pierre-je-decouvris-une-facette-delle-que-je-ne-connaissais-pas
baek-xx
bailian-chengshen
beast-tamer
became-a-medieval-fantasy-wizard
berserk
bijin-onna-joushi-takizawa-san
bijo-to-kenja-to-majin-no-ken
bingjiao-nu-xuesheng-chengle-wo-de-shangsi
bizui-elong-wo-buxiang-zai-gen-ni-dai-haizi-le
body
boku-no-kanojo-sensei
bound-by-sin
boyish-kanojo-ga-kawaisugiru
boys-on-the-run
breakers
calamity-and-i-the-dual-ascension
call-me-master
celle-qui-se-met-entre-moi-et-mon-amour
centuria
chainsaw-man
chao-xia
childhood-friend-of-the-zenith
class-no-daikirai-na-joshi-to-kekkon-suru-koto-ni-natta
clevatess
comment-aurais-je-du-appeler-cette-tache-indelebile
copycat
craftsman
dalko-dareun-yeonae
dark-star-emperor
demon-slave
deretai-kanojo-no-uraomote
desharow-merman
devils-wish
dofus
drawing-saikyou-mangaka-wa-oekaki-skill-de-isekai-musou-suru
dungeon-ni-hisomu-yandere-na-kanojo-ni-ore-wa-nando-mo-korosareru
dungeon-odyssey
entomologist-in-sichuan-tang-clan
est-ce-vraiment-bien-de-se-faire-chouchoutter-par-sa-cousine
exile-malgre-moi-et-alors-que-je-devais-prendre-ma-retraite-je-suis-devenu-le-mentor-dune-magnifique-jeune-fille
fairy-tail
fever-ten
from-beast-tamer-to-beast-girl-conqueror
from-goblin-to-goblin-god
fuufu-ijou-koibito-miman
gakuen-sensuikan-tai-mermaid-girls
genkai-dokushin-joshi-26-gohan
gotoubun-no-hanayome-%ce%b2
green-skin
guilty-library
gyakusatsu-happy-end-ao-no-shou
gyaru-to-gyaru-no-yuri
haha-no-ai-wa-mama-naranai
haitatsusaki-no-oneesan-ga-kowasugiru-hanashi
hajimete-no-gal
harcele-moi-madame-vilaine
hazeshift
hiiragi-san-chi-no-kyuuketsu-jijou
hochiya-san-wa-amariaru
honey-im-going-on-strike
howling-blaze-souen-no-kenshi-to-fushi-no-majo
hunter-x-hunter
i-have-a-dragon-in-my-body
i-killed-an-academy-player
i-like-your-pheromones
i-met-the-male-lead-in-prison
i-offered-cup-noodle-to-the-gods
i-want-a-girlfriend
ienai-himitsu-no-aishikata
ijousha-no-ai
infinite-apostles-and-twelve-war-girls
isekai-yurutto-survival-seikatsu-gakkou-no-minna-to-isekai-no-mujintou-ni-tenishitakedo-ore-dake-rakushou-desu
jai-achete-une-meduse-comme-esclave
je-suis-le-pretre-banni-de-la-sainte-eglise-car-le-sang-dun-dieu-malefique-coule-dans-mes-veines-chasse-pour-une-raison-injuste-la-deesse-que-je-venere-a-decide-de-maccompagner
jimi-na-ojisan-jitsu-wa-eiyuu-datta-jikaku-ga-nai-mama-musou-shitetara-mei-no-dungeon-haishin-de-sarasareteta-you-desu
jimoto-no-ijimekko-tachi-ni-shikaeshi-shiyou-to-shitara-betsu-no-tatakai-ga-hajimatta
jinsei-gyakuten-uwaki-sare-enzai-wo-kiserareta-ore-ga-gakuen-ichi-no-bishoujo-ni-natsukareru
jojos-bizarre-adventure-part-3-stardust-crusaders
jojos-bizarre-adventure-part-6-stone-ocean
jusqua-ce-que-tu-remplisses-ma-toile
kaette-kudasai-akutsu-san
kamiyama-san-no-kamibukuro-no-naka-ni-wa
kannami-kyoudai-no-kunan
kanojo-okarishimasu
keikenchi-chochiku-de-nonbiri-shoushin-ryokou-yuusha-to-koibito-ni-tsuihou-sareta-senshi-no-mujikaku-zamaa
kidnapped-dragons
kimi-ga-inaku-natta-fuyu-no-umi
kiss-me-in-the-dark-of-night
komadori-wa-yoru-no-tobari
kono-kaisha-ni-suki-na-hito-ga-imasu
kozure-orc
kusozako-choroin-nishiga-hachi
kuzuhana-chan-la-lyceenne-yankee
la-maitre-epeiste-avec-qui-je-vis-est-tellement-mignonne-que-je-suis-heureux-tous-les-jours
la-presidente-lalcool-et-les-etoiles
lala
le-devoreur-de-mensonges
les-dangers-de-mon-coeur
leur-histoire
lily
lord-of-the-mysteries
mada-kimi-o-miageteru
magic-emperor
marchen-crown
marriage-toxin
martial-peak
medaka-kuroiwa-is-impervious-to-my-charms
mimi
moby-dick
momo-the-blood-taker
mon-amie-denfance-est-une-gyaru-de-restaurant-traditionnel
monster-eater
mushoku-tensei-nouvelle-vie-nouvelle-chance
musume-janakute-mama-ga-suki-nano
my-food-seems-to-be-very-cute
my-girlfriend-is-a-villain
my-wife-is-a-demon-queen
nakama-ni-uragirare-shokei-sareta-necromancer-undead-ka-shiteita-eiyuu-10000-nin-o-sosei-shi-saikyou-no-oukoku-o-tsukuri-fukushuu-o-kaishi-suru-anei-no-gyokuza-ni-eirei-o-tsudou
nanatsu-no-taizai
necromancer-academy-and-the-genius-summoner
necromancer-academys-genius-summoner
nezumi-no-hatsukoi
ninja-tensei-shinobi-kill
now-that-we-draw
occhoko-doji-onee-san
ojousama-no-shimobe
pale-blue-eyes
pen-to-wappa-to-jijitsu-kon
permission-of-bite
player-who-returned-10000-years-later
please-bully-me-miss-villainess
please-go-home-akutsu-san
pleure-pour-cette-fleur
pokemon-ouja-no-saiten
presque-maries-loin-detre-amoureux
pumpkin-night
reborn-with-might-spearhead-to-the-zenith
regressor-instruction-manual
rejoice-in-your-enemies
release-that-witch
remonster
renovations-avec-une-gyaru
resurrection-boy
rettou-hito-no-maken-tsukai-sukiruboudo-o-kushi-shite-saikyou-ni-itaru
return-of-the-legendary-spear-knight
revelation-of-youth
rohan-au-louvre
ryuu-to-ayumu-nariagari-boukensha-dou-youzumi-toshite-s-rank-party-kara-tsuihou-sareta-kaifuku-majutsushi-suterareta-saki-de-saikyou-no-shinryuu-wo-fukkatsu-sasete-shimau
s-rank-boukensha-de-aru-ore-no-musume-tachi-wa-juudo-no-father-con-deshita
saved-by-your-haze
secrets-of-the-gal-wife
sekai-no-owari-no-encore
senpai-wa-dekapai
seress-resolve-the-battle-for-humanity
shingeki-no-kyojin
shota-oni
shouwaru-tensai-osananajimi-to-no-shoubu-ni-makete-hatsutaiken-o-zenbu-ubawareru-hanashi
shut-up-malevolent-dragon-i-dont-want-to-have-any-more-children-with-you
shuu-ni-ichido-classmate-wo-kau-hanashi-futari-no-jikan-iiwake-no-5000-en
skill-world-tame-ni-mezameta-ossan-wa-dungeon-de-seikei-wo-tateru-koto-ni-shimashita-mushoku-kara-hajimeru-shihai-musou
sono-bijin-otoko-fushidara-ni-tsuki
sprite
such-a-senior
supreme-zerg-lord
surveillance-du-fils-de-lamie-de-maman
survival-supremacy
teisou-gyakuten-sekai-nara-moteru-to-omotte-itara
tell-me-you-can-hear-it
tenkaichi-nihon-saikyou-bugeisha-ketteisen
tensei-coliseum-saijaku-skill-de-saikyou-no-onna-tachi-o-koryaku-shite-dorei-harem-tsukurimasu
tensei-nihakobinin-no-isekai-kouryakuhou
the-best-childhood-friend-in-the-world
the-cannon-fodder-concubines-daughter-just-wants-to-survive-by-being-adorable
the-cold-blooded-warrior
the-extras-academy-survival-guide
the-max-level-hero-strikes-back
the-moon-on-a-rainy-night-meian
the-mortifying-ordeal-of-being-seen
the-precious-girl-does-not-shed-tears
the-seventh-client
the-shiunji-family-children
the-strong-man-from-the-mental-hospital
the-villain-wants-to-live
their-phantom
thus-spoke-rohan-kishibe
toaru-anbu-no-item
toaru-majutsu-no-index-gaiden-toaru-kagaku-no-mental-out
toaru-majutsu-no-index-gaiden-toaru-kagaku-no-railgun
tokyo-underworld
top-tier-providence
transmigrating-into-a-cultivation-novel-to-form-a-harem
tromper-nest-pas-un-crime
tsuihou-sareta-tensei-ouji-auto-craft-skill-de-ryouchi-o-bakusoku-de-kaitakushi-saikyou-no-mura-o-tsukutte-shimau
tsukiatte-agetemo-ii-kana
tune-in-to-the-midnight-heart
two-realms-i-have-an-ancient-martial-arts-world
undead-san-no-bukiyou-na-seishun
under-the-oak-tree
until-death-do-us-part
vinland-saga
waegokdoen-sarang
warning-beware-of-the-dog
wasnt-i-the-female-lead-of-a-regret-novel
webtoon-character-na-kang-lim
yankee-jk-kuzuhana-chan
yankee-jk-kuzuhana-chan-another-side-of-heroine
you-were-a-girl
yuusha-ni-zenbu-ubawareta-ore-wa-yuusha-no-hahaoya-to-party-wo-kumimashita
zom-100-bucket-list-of-the-dead
`.trim().split("\n"));

  const SNAPSHOT_SAFE = new Set(`
100-year-old-top-chef
19-25
30-years-since-the-prologue
4-amours-et-1-romance
44th-period-survival-class
60-frames-ahead
99-wooden-stick
a-barbarian-from-the-medieval-era
a-barbarians-adventure-in-a-fantasy-world
a-cat-amongst-wolves
a-dance-of-swords-in-the-night
a-dragon-lives-in-kunlun
a-dragonslayers-peerless-regression
a-druids-healing-days
a-flame-reborn
a-girl-clumsy-with-her-words
a-happy-ending-after-divorce
a-la-recherche-de-la-nouvelle-reine
a-lassaut-du-roi
a-mercenarys-rebirth-among-nobles
a-million-sub-gym-influencer-becomes-a-webtoon-loser
a-modern-man-who-transmigrated-into-the-murim-world
a-mountain-of-corpses-a-sea-of-blood
a-returners-magic-should-be-special
a-second-life-to-reverse-the-kings
a-secretly-capable-child-is-seeking-for-her-dad
a-siblings-pov
a-story-about-smoking-at-the-back-of-the-supermarket
a-very-private-space
a-villain-consumed-by-desire
a-villains-will-to-survive
a-wholesome-love-story-turns-dark
a-wimps-tower-strategy-guide
abellas-dessert-cafe
absolute-dominion
absolute-regression
absolute-sword-sense
academys-genius-swordmaster
accidental-assassin
act-like-a-boss-monster-mr-swallow
ad-astra
ad-astra-in-africa
admission-sous-contrat
adonis
after-rebirth-i-used-mirror-reversal-for-vengeance
after-school-lessons-for-unripe-apples
after-the-moonlight-falls
akane-banashi
akira
aldnoah-zero-gaiden-twin-gemini
alice-in-murderland
all-class-awakening-god-slayer
all-hail-the-sect-leader
all-my-alter-egos-are-tycoons
am-i-the-daughter
amoureuse-de-lennemi
an-s-rank-hunters-healing-journey-with-monsters
ao-no-exorcist
ao-no-miburo
apocalypse-online
apocalyptic-thief
arata-natsume-getting-married
archmage-transcending-through-regression
artifact-devouring-player
as-leticia-wishes
ascension-of-the-great-dao
ash-the-gray-fired-from-the-imperial-knights
astra-lost-in-space
astral-pet-store
aucune-lady-nest-mauvaise
avant-la-moisson
awesome-shut-in-necromancer
babel
baby-lynx-of-the-tiger-family
back-on-the-road-with-my-apprentice
back-to-sss-rank
bai-lian-cheng-shen
battle-angel-alita-holy-night-other-stories
became-the-rebel-of-the-necromancer-family
become-the-lord-of-cthulhu
becoming-a-family-with-the-duke-and-his-dear-son
becoming-the-cheon-clans-mad-dog
becoming-the-lady-of-the-cursed-ducal-house
becoming-the-queen-at-the-age-of-six
becoming-the-villains-family
bei-xiaohua-fenshou-hou-wo-zhijie-wudao-tong-shen
best-teacher-baek
black-clover
black-clover-gaiden-quartet-knights
black-killer-whale-baby
blade-of-the-discarded
blade-of-the-immortal
bleach
blood-and-butterflies
blood-system
bloodhounds-regression-instinct
blue-box
blue-lock
bocchi-the-rock-gaiden-hiroi-kikuri-no-fukazake-nikki
boku-no-kanojo-wa-dekkawaii
boku-no-kokoro-no-yabai-yatsu
boruto
boruto-two-blue-vortex
boukansha-no-koi
bout-na-kanojo
boy-friends-rule
bungo-stray-dogs-wan
burning-kabaddi
cartel
castle
catastrophe-mon-amour
catastrophic-necromancer
ce-monde-en-ruines-nest-pas-un-jeu
cette-servante-rend-fou-lempereur
change-moi
changing-the-genre-from-angst-to-heartwarming
chicchai-kanojo-senpai-to-douseishimasu
children-of-the-whales
chizuru-no-yoake-watashi-ni-ichizuna-danna-sama
chouchoute-par-lange-da-cote-apres-la-pluie
choujin-x
christelle-est-un-homme
chronicle-of-runes
chronicles-of-heavenly-demon
chronicles-of-the-demon-faction
chronicles-of-the-demon-slaying-cultivator
chronicles-of-the-lazy-sovereign
clever-cleaning-life-of-the-returned-genius-hunter
colorist
conquering-the-world-with-a-single-punch
contract-killer-enrollment
contract-marriage-with-the-second-lead
copying-skills-with-affinity
corpse-knight-gunther
cosplay-cops
crime-and-punishment-a-falsified-romance
crimson-yaksha
ctrlaltresign
d-gray-man
dajeonghan-naui-goemureul-wihayeo
damn-necromancer
damn-reincarnation
dandadan
dao-of-the-bizarre-immortal
darashinai-desu-hotta-sensei
dead-dead-demons-dededede-destruction
dead-life
dear-anonymous-sponsor
dear-my-beloved-wolf
dear-sam
death-penalty
deaths-daughter-and-the-ebony-blade
defense-breaker
defiance-of-the-fall
demon-kings-confession
demonic-beast-hunter-survival-guide
demonic-emperor
denfant-acteur-a-star-mondiale
depuis-que-jai-secouru-une-fillette-egaree-la-ravissante-etudiante-etrangere-da-cote-vient-souvent-trainer-a-la-maison
des-risques-mortels-narretent-pas-de-marriver
devils-advocate-judge-of-hell
devils-crest
diamond-no-kouzai
dice-the-cube-that-changes-everything
digimon-dreamers
digimon-eggs
dinners-with-my-darling-how-the-former-monster-king-ate-her-way-to-happiness
divine-eyed-licht-the-strongest-blind-avenger
do-you-need-salvation
dog-eat-dog
dont-be-too-nice
dont-look-for-the-resurrected-villainess
doomsday-for-all-me-virus-monarch
doridosim
doron-dororon
dr-stone
dragon-ball-super
dragon-head
dragon-no-i-de-oyasumi
dragon-raising-manual
dragondaily
dramatic-irony
drifters
duchess-in-ruins
duchesse-par-nature
duffle-coat-army
dungeon-architect
dungeon-reset
eat-before-you-go
eat-go
echoes-of-the-reverse-planet
edens-zero
eiyuu-to-kenja-no-tensei-kon
eiyuu-to-kenja-no-tensei-kon-katsute-no-koutekishu-to-konyakushite-saikyou-fuufu-ni-narimashita
eleceed
elixir-of-the-sun
emperor-of-solo-play
empresss-will-love
en-travesti-i-became-a-fake-prince
enigmatica
error-d-echo
eternal-loop-a-thousand-year-grind
etre-parfait-cest-tout
even-if-despair-consumes-you
even-if-i-hide-my-power-the-noble-lady-is-the-strongest
even-without-your-love
everyone-loves-her
everyones-princess
evil-heroes
evolution-begins-with-a-big-tree
ex
ex-love-review
exhuma-blind-faith
extreme-arrogant-heavenly-pride
f-class-destiny-hunter
fading-vows
failed-to-abandon-the-villain
fairy-tail-100-years-quest
fantasy-induction-corps
fatal-favoritism
fell-into-the-murim-with-an-insta-kill-skill
feng-shen-ji
fight-class-3
fight-delivery
fighting-is-too-easy
finding-humanity
fog-land
for-the-third-time
for-your-perfect-ending
fortune-telling-lady
four-knights-of-the-apocalypse
freesia
from-shamanism-to-sainthood
full-time-awakening
full-time-hunter-i-hunt-the-world
futari-bus
futari-haishin
future-diary-mosaic
future-diary-paradox
gachi-akuta
gachi-koi-maou-sama
gal-yome-no-himitsu
garbage-hero-a-revenge-story-of-a-hero-who-got-summoned-to-another-world
garbage-time
genius-archers-streaming
genius-martial-arts-trainer
genius-of-the-unique-lineage
genius-prismatic-mage
ghost-fixers
girl-meets-rock
giselle-the-unbreakable
global-awakening-the-synthesis-master-starts-with-an-undead-army
global-martial-arts
goblin-corporation
god-level-assassin-im-the-shadow
god-of-killers
god-tier-assassin-i-am-the-shadow
goddess-of-fortune
godeokchuns-food-truck
goodnight-punpun
gosu
got-a-gallery-in-the-wild
got-dropped-into-a-ghost-story-still-gotta-work
green-blood
haikyuu
haimiya-est-effroyablement-mignonne
haimiya-senpai-wa-kowakute-kawaii
hand-jumper
hanlim-gym
hate-girl
he-might-bite
heavenly-delusion
heavenly-demon-cultivation-simulation
heavenly-exorcism
heavenly-grand-archives-young-master
hello-baby
hellogin
helmut-the-forsaken-child
help-i-had-transmigrated-and-my-snake-husband-pampered-me-too-much
hermes-beloved
hero-killer
hero-organization
hero-ticket
hero-x-demon-queen
hiding-a-warehouse-in-the-apocalypse
hiding-my-identity-from-my-husband
hiding-out-in-an-apocalypse
higanjima-isle-of-vampires
high-and-mighty
high-martial-world-one-hand-to-overwhelm-three-thousand-emperors
high-school-conquest-war-against-the-bullies
high-society
himizu
hirahirahira
his-grace-craves-her-lips
hitoner
hokkaidou-no-geneki-hunter-ga-isekai-ni-hourikoma-rete-mita-elf-yome-to-meguru-isekai-shuryou-life
hokubu-senshi-no-itoshii-hanayome
honbul-flame-of-the-soul
honey-trap
how-dare-you
how-is-this-hot-duke-just-a-background-character
how-to-live-as-the-vampire-lord
how-to-love-a-cursed-girl
how-to-reject-my-obsessive-ex-husband
how-to-send-your-husband-to-hell
how-to-survive-as-a-wandering-knight
how-to-survive-as-the-daughter-of-the-emperor-who-killed-me
how-to-use-a-returner
how-to-win-my-husband-over
husband-thief
hwarims-divine-brush
i-accidentally-resurrected-my-dead-husband
i-adopted-the-male-lead
i-am-afraid-i-have-failed-to-divorce
i-am-looking-for-a-contract-husband-for-the-villainess
i-am-the-real-one
i-am-the-sorcerer-king
i-am-the-strongest-awakeners
i-am-the-strongest-transcendent
i-am-the-villain
i-became-a-doting-father
i-became-a-genius-at-the-academy-in-a-world-where-magic-reigns-supreme
i-became-a-married-man-in-another-world
i-became-a-munchkin-skill-thief
i-became-a-part-time-employee-for-gods
i-became-a-renowned-familys-sword-prodigy
i-became-the-berserker-of-the-world-i-created
i-became-the-first-prince-legend-of-swords-song
i-became-the-genius-bastard-of-a-noble-dark-clan
i-became-the-king-by-scavenging
i-became-the-tyrant-of-a-defense-game
i-built-a-lifespan-club
i-came-from-the-abyss
i-didnt-mean-to-seduce-the-male-lead
i-dominate-a-magical-continent-with-an-industrial-revolution
i-got-reincarnated-as-a-tree
i-grabbed-the-leash-of-the-blind-beast
i-kidnapped-the-tang-clans-lady
i-listened-to-my-husband-and-brought-in-a-lover
i-made-friends-with-the-second-prettiest-girl-in-my-class
i-married-the-dragon-i-killed
i-obtained-a-mythic-item
i-only-came-to-find-my-dad
i-only-need-the-dukes-child
i-owe-billions-in-debt-so-i-was-forced-to-work-for-an-evil-god
i-picked-up-a-grimoire-and-became-a-wizard
i-played-the-role-of-the-adopted-daughter-too-well
i-possessed-a-villainess-but-i-wanna-raise-cats
i-reincarnated-as-the-crazed-heir
i-started-with-the-mythical-talent-killing-gods-with-one-sword
i-thought-my-husband-was-supposed-to-die
i-took-over-the-academy-with-a-single-sashimi-knife
i-was-mistaken-as-a-monstrous-genius
i-was-mistaken-as-a-monstrous-genius-actor
i-will-become-the-ex-wife-of-the-beast
i-will-buy-divine-power-with-money
i-will-live-as-a-supporting-role-in-this-life
ichi-the-witch
id-rather-be-the-king
id-rather-take-the-father
if-im-an-unfaithful-woman-ill-go-to-hell
ill-be-the-matriarch-in-this-life
ill-marry-your-brother
ilvizora-no-touhikou
im-a-homebody-but-i-transmigrated-into-a-dark-captivity-novel
im-a-villain-but-im-favored
im-a-villainess-bound-to-the-male-lead
im-a-villainess-but-i-wont-live-like-one
im-a-villainess-with-a-handsome-husband
im-an-evil-god
im-engaged-to-an-obsessive-male-lead
im-fine-thank-you-and-you
im-going-to-destroy-this-country
im-gonna-annihilate-this-land
im-imprisoned-by-the-mad-dog-i-raised
im-not-a-football-genius
im-not-a-soccer-genius
im-not-that-kind-of-talent
im-only-a-stepmother-but-my-daughter-is-just-so-cute
im-quitting-everything-and-selling-cola
im-the-master-of-this-life
im-the-max-level-newbie
in-the-pursuit-of-paradise
indulgence
infinite-affixes-magician
infinite-awakening
infinite-decryption-the-strongest-level-0
infinite-evolution-starting-from-zero
infinite-titles
initial-d
initializing-the-sect-system
innocent
innocent-rouge
introverted-us
iris-the-lady-and-her-smartphone
is-it-bad-that-the-main-characters-a-roleplayer
isekai-dans-lautre-monde-une-fois-de-plus
issho-ni-ken-no-shugyou-o-shita-osananajimi-ga-dorei-ni-natteita-no-de-s-rank-boukensha-no-boku-wa-kanojo-o-katte-mamoru-koto-ni-shita
itsudemo-jitaku-ni-kaerareru-ore-wa-isekai-de-gyoushounin-o-hajimemashita
itsudemo-jitaku-ni-kaereru-ore-wa-isekai-de-gyoushounin-wo-hajimemashita
ive-become-the-devils-master
ive-fallen-for-the-empires-greatest-villainess
je-nai-besoin-que-de-lenfant-du-duc
je-ne-suis-pas-celui-que-vous-croyez
je-suis-devenue-le-servant-du-duc
je-vais-industrialiser-ce-monde-magique
jimi-na-ojisan-jitsu-wa-eiyu-deshita-jikaku-ga-nai-mama-muso-shitetara-mei-no-dungeon-haishin-de-sarasareteta-you-desu
joahamyeon-meongcheonghaejinda
jojos-bizarre-adventure-steel-ball-run
judge
jujutsu-kaisen
jujutsu-kaisen-modulo
jungle-juice
juvenile-detention-center
kagura-bachi
kaiju-no-8
kainushi-wa-akuma
kaji-daikou-no-arubaito-wo-hajimetara-gakuen-ichi-no-bishoujo-no-kazoku-ni-kiniirarechaimashita
kanzen-kaihi-healer-no-kiseki
kaoru-hana-wa-rin-to-saku
karakuri-circus
kariel-the-warrior
kemono-jihen
kesa-mo-yuraretemasu
kikenai-yoru-wa-nai
killer-pietro
killer-reborn
killing-guard
kim-oh-jin-and-the-strange-beasts
kimetsu-no-yaiba
kimi-wa-houkago-insomnia
king-of-the-octagon
kingdom
kings-game
kizoku-tensei-gaiden-14-sai-noa-no-musou-ryokou
koi-suru-lip-tint
koi-to-yobu-ni-wa-sasayaka-desu-ga
koko-jidai-ni-gomandatta-jou-sama-to-no-dousei-seikatsu-wa-igaito-igokochi-ga-warukunai
kominka-gyaru-to-renovation-gurashi
kowloon-generic-romance
kumo-desu-ga-nani-ka
kurogane-no-valhallian
kyokutou-chimeratica
kyou-kara-ore-wa
la-benjamine-est-une-archimage
la-demoiselle-dhonneur-professionnelle
la-favorite-de-la-mechante
la-fille-qui-decouvre-le-rock
la-mer-qui-ne-dort-jamais
la-revanche-du-limier-des-baskerville
la-sainte-slime
la-transcendance-du-grand-mage
lamour-au-bureau
lamour-de-yeonwoo
lamour-entre-les-lignes
lart-de-la-vengeance
latna-saga-survival-of-a-sword-king
le-chasseur-incorruptible
le-coeur-pur-du-monstre
le-comte-de-monte-cristo-les-classiques-en-manga
le-delinquant-au-coeur-pur
le-diable-ne-pleure-jamais
le-dragon-la-fleur-et-le-mage
le-duc-est-une-femme
le-jardin-de-mai
le-jardin-des-secrets
le-lac-de-mon-triton
le-mercenaire-ultime-dans-un-isekai
le-monstre-de-ton-armoire
le-plus-fort-des-enfers-ma-geum-gang
le-premier-amour-sans-souvenirs
le-prince-apothicaire
le-retour-de-lete
le-retour-du-clan-hwasan
le-roi-de-la-brume-rouge
le-secret-du-petit-chaton-du-sultan
le-secret-du-prince-du-campus
le-tyran-et-son-petit-chat
lecteur-omniscient
legend-of-the-low-level-martial-artist
legend-of-the-northern-blade
legend-of-the-reincarnated-demon-god
legendary-youngest-son-of-the-marquis-house
lere-des-surhommes
les-amants-des-rouages
les-miserables
les-neuf-voies-de-lascension
les-racines-du-coeur
level-0-player-infinite-breakthrough
level-999-goblin
level-up-in-the-future
leveling-up%ef%bc%9areshaping-the-world
leveling-up-alone
lidole-de-notre-guilde
light-of-arad-forerunner
lightning-degree
like-father-like-daughter
limitless-predation
lip-service
little-did-we-know
lobsession-du-tyran-corrompu
locked-in-man-and-woman
logging-10-000-years-into-the-future
logging-10000-years-into-the-future
logging-out-is-too-hard
loiseau-du-duc
loisillon-du-clan-du-tigre-blanc
loncle-de-mon-ex
lone-wolf-and-cub
lookism
lord-blackwood-promised-me-death
lord-hero-of-house-remes
lord-of-fate-when-mutation-strikes
lost-man-the-death-defying-player
lucky-mia
luna-knight
lv-99-princess-of-black-flame
ma-soeur-jumelle-ma-pris-mon-mari
mad
mad-for-love
magic-academys-genius-blinker
magic-level-99990000-all-attribute-great-sage
magical-girl-spec-ops-asuka
mahjong-legend-akagi
mahou-shoujo-jihen
mahoutsukai-no-yoru
maid-to-love-or-die
maigo-ni-natteita-youjo-wo-tasuketara-otonari-ni-sumu-bishoujo-ryuugakusei-ga-ie-ni-asobi-ni-kuru-you-ni-natta-ken-nitsuite
mairimashita-iruma-kun
mamayuyu
man-in-the-window
man-of-the-aftermath
manager-kim
mane-mane-nichi-nichi
marquis-marron
marriage-of-convenience-2-the-unforgettable-song
marriage-toxine
martial-evolution
martial-evolution-start-by-awakening-the-king-of-monsters
martial-god-regressed-to-level-2
martial-streamer
mashle-magic-and-muscles
max-level-returner
max-talent-player
mayuri-san-no-iru-sentou
mechanic-slayer
mega-lover
mes-amis-denfance-veulent-me-tuer
mes-aspirations
mes-fiancailles-avec-mon-ennemi
mime
mirror-world-god-tier-revenge
miss-pendleton
mitsuami-no-kamisama
mokushiroku-no-yonkishi
momose-akira-no-hatsukoi-hatan-chuu
mon-mari-mon-fav-mon-futur-ex
monster-in-the-greenhouse
monster-pet-evolution
monster-princess-of-the-snowy-mountain
moralis-scandal
mount-hua-sects-genius-phantom-swordsman
mu-mu-mu
murim-login
murim-psychopath
murims-debt-king
my-beloved-baby-sister
my-bias-gets-on-the-last-train
my-bias-is-obsessed-with-me
my-boyfriend-from-another-world
my-comeback-as-the-youngest-member
my-dad-is-too-strong
my-daddy-hides-his-power
my-daughter-is-a-dragon
my-dear-watson
my-demon
my-divorced-crybaby-neighbour
my-f-rank-high-school-life
my-fake-crush
my-fake-pregnancy-brought-my-husband-back
my-farm-by-the-palace
my-hero-academia
my-husband-was-stolen-twice
my-husbands-a-possessed-hero
my-lady-is-a-young-master
my-little-groom-even-after-im-gone
my-lovely-girl
my-mad-fake-marriage-to-maddie
my-meddler-in-love
my-obsessive-fathers-heroic-homecoming
my-possession-became-a-ghost-story
my-relaxing-academy-convenience-store
my-second-and-final-first-love
my-three-annoying-brothers
my-very-own-tower-strategy-guide
my-wife-is-from-a-thousand-years-ago
my-wife-waited-in-the-wheat-fields
myfirstlove
myst-might-mayhem
mysterious-revival-starting-with-a-trillion-ghost-coins
namaiki-na-gal-ane-wo-wakaraseru-hanashi
nan-hao-shang-feng
nan-hao-shang-feng-le-duo-singulier
nano-machine
nation-class-dungeon-architect
necromancer-becoming-a-god-starting-with-skeleton-clone
necromancers-evolutionary-traits
nekota-no-koto-ga-ki-ni-natte-shikatanai
nine-star-hegemon-body-art
noble-lady-reformation-guide
noblesse
non-tua
notre-relation
nuna-club
o-filho-llegitimo-e-um-invocador
o-plebeu-e-a-supremacia-do-sangue
objectif-pension
obsession-series
ochinai-yogore-wo-boku-wa-nanto-yobeba-yokatta-noka
odalisque
omniscient-first-persons-viewpoint
omniscient-readers-viewpoint
omori
one-day-i-became-a-hatchling
one-piece
one-piece-aces-story
one-punch-man
oneul-ui-hanyoil-eun-yeojada
onnamaou-sama-wa-yuusha-kun-o-taosenai
ooku-the-inner-chambers
operation-true-love
osananajimi-wa-ryoutei-gal
osananananajimi
oshi-ga-kounin-stalker-ni-narimashita
osoraku-kanojo-wa-ore-no-aniki-o-neratteru
otona-taisen
otonari-no-tenshi-sama-ni-itsunomanika-dame-ningen-ni-sareteita-ken-after-the-rain
ougon-no-keikenchi
overgeared
overprotective-butler
papa-wolf-and-the-puppy
path-of-the-shaman
patience-my-lady
pawprints-on-her-heart
peaceful-camping-life-in-another-world
peerless-dad
perfect-life-system-double-cash-for-her-favor
permanently-one-hp-yet-im-still-invincible
philomelle-fausse-princesse
pick-me-up
ping-pong
player-reborn
please-marry-me-again-husband
please-take-out-the-trash
please-treat-your-friends-preciously
pretty-collection
prisoner-riku
protect-the-fake-saintess
quand-la-vilaine-rencontre-le-vilain
radiation-house
rainbow
raise-wa-tanin-ga-ii
raising-villains-the-right-way
random-chat
rankers-return
ranran-engi
reality-quest
rebirth-in-the-end-times-i-reached-the-top-by-opening-boxes
rebirth-of-the-divine-demon
rebirth-of-the-ultimate-master
rebirth-of-the-urban-immortal-cultivator
reborn-as-a-character-that-never-existed
reborn-ranker-gravity-user
reborn-rich
record-of-lodoss-war
record-of-lodoss-war-queen-of-death
record-of-ragnarok-the-apocalypse-of-the-gods
red-shirt
reformation-of-the-deadbeat-noble
regressed-genius-creates-mythic-items
regressing-as-the-reincarnated-bastard-of-the-sword-clan
regressing-with-the-kings-power
reign-of-the-seven-spellblades
reincarnated-as-a-genius-prodigy-of-a-prestigious-family
reincarnated-as-a-legendary-grimoire
reincarnated-as-the-grand-dukes-third-son
reincarnated-as-the-mastermind-of-the-story
reincarnated-as-the-youngest-son-of-a-demon-swordsman-family
reincarnated-escort-warrior
reincarnated-with-divine-titles
reincarnation-no-kaben
reincarnation-of-the-fist-king
reincarnation-of-the-suicidal-battle-god
reincarnation-of-the-veteran-soldier
reincarnator
reincarnators-stream
reincarne-en-tant-que-le-cerveau-dhistoire
relife-player
reloaded-into-the-other-world
retrouvons-nous-au-milieu
return-of-the-apocalypse-class-death-knight
return-of-the-bloodthirsty-police
return-of-the-devourer
return-of-the-frozen-player
return-of-the-legendary-ranker
return-of-the-mad-demon
return-of-the-mount-hua-sect
return-of-the-sword-god-rank-civil-servant
return-to-player
return-your-soul
revenge-of-the-iron-blooded-sword-hound
revenge-with-my-new-husband
reverend-insanity
rise-from-the-rubble
rise-of-the-devourer
rise-of-the-dragon-overlord
rise-of-the-limitless-necromancer
rise-of-the-living-forge
rise-of-the-mushroom-king
rooftop-swordmaster
royal-marriage
ruri-dragon
s-class-hunter-heals-with-monsters
sacrifices
saikano
saint-seiya-episode-g
sakamoto-days
sami-plays-the-game
samurai-8-hachimaruden
sand-mage-of-the-burnt-desert
save-the-glass-hearted-princess
savior-of-divine-blood
sawako
second-life-ranker
seconde-chance-pour-lassassin-de-genie
secretly-more-powerful-than-the-hero
sensitive-boy
sensou-kyoushitsu
seraph-of-the-end-vampire-reign
serims-golden-rule
servante-x
seven-years-later
shadow-hack
shangri-la-frontier
shards-of-a-broken-glass-slipper
shepherd-wizard
shes-likely-aiming-for-my-older-brother
shes-the-duke
shikimoris-not-just-a-cutie
shimotsuki-san-wa-mobu-ga-suki-hitomishiri-na-kanojo-wa-ore-ni-dake-dere-amai
shinobi-life
shiokaze-to-ryuu-no-sumika
shonen-note-boy-soprano
show-window-scandal
shuumatsu-no-valkyrie
shuumatsu-no-valkyrie-kitan-jack-the-ripper-no-jikenbo
si-cest-ce-que-vous-voulez
sidonia-no-kishi
silver-mountain
sincerely-vanessa
sindorim
sister-in-law-of-the-heroine-in-a-childcare-novel
sisters-at-war
sleeping-ranker
solanin
solo-auto-hunting
solo-ex-rank-summoner
solo-farming-in-the-tower
solo-leveling
solo-leveling-ragnarok
solo-max-level-newbie
solo-resurrection
solo-swordmaster
someone-hertz
son-ami
sonic-comic
sonic-to-yuuki-no-tsurugi
sonnet-of-the-dawn
sousou-no-frieren-betsutan
space-marines-now-have-a-status-window
spooky-in-love
spy-x-family
sss-class-revival-hunter
sss-class-suicide-hunter
sss-grade-saint-knight
star-embracing-swordmaster
star-instructor-master-baek
star-martial-god-technique
starting-over-with-the-dead-you
status-ongoing-type-manhwa-obsessive-series
steel-eating-player
straight-to-fate
street-restaurant-of-a-returned-hero
stuck-in-class-with-the-crazy-male-leads
study-group
such-a-cute-spy
summoner-of-calamity
sumo-of-the-rising-sun
sunny
supreme-zerg-lord-the-catastrophe
survive-to-revive
surviving-as-a-barbarian-in-a-fantasy-world
surviving-as-a-fourth-class-extra-in-a-ruined-world
surviving-as-a-genius-on-borrowed-time
surviving-the-game-as-a-barbarian
surviving-the-northern-front
sweet-dreams
sword-art-online-reaincrad
sword-devouring-swordmaster
system-universe
takemitsu-zamurai
talent-swallowing-magician
tales-of-demons-and-gods
taming-my-master-mage
team-medical-dragon
tekkonkinkreet-black-white
tenbou-daikaku
tendre-effraction
tensei-shita-dai-maou-chikyuu-ni-shutsugen-shita-dungeon-wo-tsukuridasu
tensei-shitara-akujo-no-imouto-de-shita
tensei-shitara-slime-datta-ken
terminally-ill-dark-knight
terminally-ill-genius-dark-knight
teto-x-egen
the-100000x-exp-transcendent-hunter
the-100th-regression-of-the-max-level-player
the-18-year-old-demon-king
the-abandoned-princes-ghost-bride
the-absolute-beastmasters-modern-life
the-absolutes-modern-life
the-abyssal-seed
the-academy-freshman-is-the-hidden-disciple-of-a-legendary-school
the-academys-genius-tamer
the-academys-sashimi-sword-master
the-academys-weapon-replicator
the-accidental-legend
the-angel-next-door-spoils-me-rotten
the-apocalypse-needs-a-pro
the-archduchys-fierce-little-captain
the-archduke-is-blindly-in-love-with-me
the-archvillains-dying-nanny
the-assassin-herosastra-path
the-avenging-assassin-doll
the-awakening-contract
the-baby-dragon-only-wants-to-live-alone-with-the-princess
the-baby-fairy-is-a-villainess
the-baby-raising-a-devil
the-baby-villain-who-foretells-the-future
the-back-alley-mages-return
the-bat-knight-dan
the-battle-gods-return
the-beast-wont-let-me-sleep
the-beloved-gardener-of-the-world-tree
the-black-serpent
the-bondservant
the-brightest-galaxy
the-butler-of-the-swordmaster-family-was-the-hero-emperor
the-chaotic-guard-captain-in-a-fantasy-world
the-chick-hunter-is-being-filial
the-circumstances-of-the-lying-empress
the-classmate
the-constellations-are-my-disciples
the-counts-secret-maid
the-counts-youngest-son-is-a-player
the-crazy-villain-regains-his-sanity
the-cruelty-of-salvation
the-dang-clans-swordmaster-heir-just-wants-a-normal-life
the-dark-magician-transmigrates-after-66666-years
the-dark-swordsman-returns
the-dawn-that-twists-your-neck
the-delusional-hunter-in-another-world
the-demon-god
the-demon-king-overrun-by-heroes
the-demon-kings-channel
the-demonic-cult-instructor-returns
the-despised-dark-mage-lives-again
the-detective-agency-for-regretful-male-leads-is-open-for-business
the-divine-demons-grand-ascension
the-divine-ring-descends-the-strongest-otherworld
the-doomsday-ruthless-man-hoarding-trillions-of-supplies-at-the-beginning
the-dukes-cursed-charm
the-dukes-daughter-is-going-on-strike
the-dungeon-painter
the-ember-knight
the-evil-ring
the-executioner
the-fairytale-like-you-goes-on-the-assault
the-fallen-knight-returns-with-the-power-of-the-phoenix
the-forgotten-field
the-former-pastors-otherworldly-life
the-former-supreme
the-game-that-i-came-from
the-gamer
the-genius-hero-enrolls-again
the-genius-knight-of-a-fallen-race
the-genius-swordsman-of-mount-hua
the-genius-who-sees-through-the-world
the-ghost-tower
the-ghost-writing-hero
the-ghostly-doctor
the-girl-downstairs
the-glutton-devourer-of-kings
the-god-of-high-school
the-gourmet-gamer
the-grand-dukes-bride-is-a-hellborn-warrior
the-great-heavenly-demon-sovereign
the-great-mage-returns-after-4000-years
the-greatest-estate-developer
the-greatest-mercenarys-dungeon-tactics
the-hair-stealing-demon
the-healer-is-way-too-strong
the-heavenly-demon-cant-live-a-normal-life
the-heavenly-demon-wants-a-quiet-life
the-heavenly-demon-wrecks-the-tower
the-heavenly-demons-otherworld-livestream
the-heir
the-heir-of-mythological-heroes
the-hero-cannot-rest
the-hero-returns-as-a-support-mage
the-heros-millionth-regression
the-howling-plague
the-illegitimate-who-devours-weapons
the-immoral-duke-needs-to-be-homeschooled
the-immortal-genius-spearman
the-impossible-delivery
the-indomitable-martial-king
the-infinite-bacteria-necromancer
the-infinite-mage
the-iron-overlord-of-sichuan
the-isekai-doctor%e3%80%80any-sufficiently-advanced-medical-science-is-indistinguishable-from-magic
the-journey-of-a-dark-elf-with-fading-powers
the-keepers-inn
the-king-of-beasts
the-knight-king-who-returned-with-a-god
the-laws-of-cultivation
the-lazy-lord-masters-the-sword
the-lazy-swordsman-becomes-the-champion
the-legendary-hero-is-an-academy-honors-student
the-legendary-mechanic
the-legendary-moonlight-sculptor
the-little-junior-sister-doesnt-want-to-ascend
the-live
the-lord-who-levels-up-by-absorbing-powers
the-lord-who-levels-up-by-devouring
the-lords-coins-arent-decreasing
the-mad-dog
the-mad-dog-of-the-dukes-estate
the-magic-theory-of-the-regressed-sword-saint
the-magic-tower-problematic-child
the-male-lead-is-in-charge-of-the-successor
the-male-leads-little-lion-daughter
the-mansion-awaits-spring
the-margraves-worthless-mage
the-martial-genius-who-remembers-everything
the-mighty-teacher-is-a-roleplayer
the-money-spending-necromancer
the-monster-male-lead-living-under-my-bed
the-murdered-princess-and-the-innocent-traitor
the-murderer-targets-brunettes
the-nebulas-civilization
the-necromancer-familys-young-heir
the-necromancer-of-a-renowned-sword-family
the-necromancer-of-the-renowned-swordmaster-family
the-necromancer-saint
the-nerd-next-door-turned-out-to-be-the-magic-tower-master
the-newbie-civil-servant-hunts-villains-before-going-home
the-newbie-is-too-strong
the-nito-exorcists
the-novels-extra
the-ordinary-jackpot
the-painless-player
the-paladins-witchbound-heart
the-peenky-promise
the-perfect-curse
the-player-hides-his-past
the-player-of-the-fallen-family
the-player-purge-when-the-world-becomes-a-game
the-pool
the-postman-of-the-apocalypse
the-promised-neverland
the-reason-why-that-villainess-picked-up-a-sword
the-reason-why-the-twin-lady-crossdresses
the-rebel-of-the-tyrant-noble-family
the-rebellious-apostle-of-the-harvest-goddess
the-reborn-young-lord-is-an-assassin
the-regressed-mage-uses-cheat-skills
the-regressed-mercenarys-machinations
the-regressed-son-of-a-duke-is-an-assassin
the-regressed-sword-saints-magic-theory
the-regressor-and-the-blind-saintess
the-regressor-can-make-them-all
the-reincarnated-assassin-is-a-genius-swordsman
the-reincarnated-avenger
the-ressurrection-boy
the-return-of-the-disaster-class-hero
the-return-of-the-king-of-death
the-return-of-the-unrivaled-genius-ranker
the-returned-c-rank-tank-wont-die
the-returned-villainess-vows-to-stay-single
the-roguish-guard-in-a-medieval-fantasy
the-ruined-world-was-mistaken-for-a-game
the-ruler-of-darkness
the-s-class-butler
the-s-class-hunter-who-heals-monsters
the-s-classes-that-i-raised
the-sacred-life-of-a-webcomic-artist
the-saint-levels-up-through-necromancy
the-scandal-maker-has-returned
the-search-for-the-duchesss-husband
the-second-coming-of-gluttony
the-seventh-prince-wants-to-bail
the-shepherd-wizard
the-shinsengumi
the-siren-becoming-the-villains-family
the-skeleton-soldier-failed-to-defend-the-dungeon
the-song-that-transcends-this-world
the-stand-in-daughter-wants-to-be-free
the-stone-thrown-in-the-lake
the-strongest-assassin-gets-transferred-to-another-world-with-his-whole-class
the-summoner-apocalypse-rewinds
the-sword-emperor-reincarnated-into-a-swordmaster-clan
the-sword-emperors-rise-of-namgung
the-sword-god-from-the-destroyed-world
the-sword-saint-reincarnated-into-a-noble-mage-family
the-swordmaster-who-leapt-through-time
the-taming-of-the-hellcat
the-three-genius-siblings-of-wudang
the-timing-of-falling-in-love
the-tutorial-is-too-hard
the-twin-siblings-new-life
the-tycoons-tender-temptation
the-tyrants-tutor
the-ultimate-shut-in
the-unbeatable-dungeons-lazy-boss-monster
the-underworld-transcendent-is-unrivaled-at-the-school
the-underworld-transcendent-returns
the-unlimited-bacteriomancer
the-veteran-healer-is-overpowered
the-villain-profiler
the-villainess-makes-amends
the-villainess-refuses-to-flirt-with-the-male-lead
the-villains-pure-love
the-wall
the-wandering-knights-survival-manual
the-warrior-returns
the-warriors-ballad
the-wind-mage
the-wolf-that-picked-something-up
the-world-after-the-fall
the-worlds-strongest-prodigy-returns-to-defy-extinction
the-young-emperor-is-obsessed-with-me
the-youngest-is-preventing-the-end-of-the-world
there-are-no-bad-heroes-in-this-world
there-is-no-place-for-fakes
they-all-live-in-the-little-ladys-garden
this-toddler-is-a-fortune-teller
this-wasnt-in-my-adoption-plan
though-i-may-be-a-villainess-ill-show-you-i-can-obtain-happiness
time-healer-ceres
to-drown-in-you
to-end-this-love-game
to-hell-with-being-heir-im-going-to-heal
to-my-husbands-mistress
to-the-witch-who-forgot-her-bird
to-those-who-long-for-my-destruction
to-your-wingman
tobi-to-ryuuko
tokyo-revengers
tomb-raider-king
tomb-raider-king-end-line
tomo-chan-est-une-fille
ton-enfant-qui-me-ressemble
tout-va-bien-jiyoo
tower-of-god
tower-of-god-urek-mazino
traces-of-the-sun
trading-snacks-for-gold-in-the-apocalypse
trait-hoarder
transcendence-due-to-a-system-error
transcension-academy
trapped-in-a-game-that-flopped
trapped-in-the-tower
trapped-on-a-remote-island-with-the-male-leads
trapped-together
trash-of-the-counts-family
trop-parfait-pour-une-vilaine
trop-tard-pour-les-regrets
trump
trumping-my-tragic-destiny
tsubasa-reservoir-chronicle
tsukimino-karma-wa-akumade-boku-no-pet-nanoni
two-weeks-and-counting
uma-musume-cinderella-gray
uma-musume-pretty-derby-star-blossom
umineko-when-they-cry-episode-7-requiem-of-the-golden-witch
un-contrat-de-trois-ans-avec-le-faucheur
un-mariage-pour-une-carte-bancaire
unbeknownst-to-me-i-am-secretly-dating-the-emperor
undead-unluck
under-doctor
une-seconde
unis-par-le-destin
unofficial-campus-couple
unrivaled-spear-demon
valkyrie-apocalypse-la-legende-de-lu-bu
vas-y-ose
vegetative-boss-cant-keep-pretending
venomous-empress-reborn
versatile-mage
veteran-of-the-apocalypse
vilaine-maitresse-de-lepee
villain-fiance-is-in-my-way-of-happiness
villain-to-kill
villainesses-have-more-fun
villains-are-destined-to-die
viola-tames-the-duke
violet-blooming-in-patronage
vivre-dans-ta-peau
volcanic-age
vows-and-vendettas
war-of-extinction
warrior-of-the-mind-sword
we-did-it
we-hate-the-male-lead
wee
welcome-to-rose-manor
welcome-to-the-abhuman-protection-bureau
what-a-bountiful-harvest-demon-lord
what-a-wonderful-world
what-if-i-married-my-enemy-version-tout-public
when-cinderellas-magic-fades-away
when-spring-comes
when-the-bitter-wind-blows
while-others-became-female-leads-in-romantic-fantasy-novels-i-became-a-closet-monster
whispers-of-a-scheming-demon
whispers-of-telepathy
white-blood
who-made-me-a-princess
why-quit-being-the-demon-king
why-yuria-hid-her-wealth
wind-breaker
wind-breaker-manga
wistoria-wand-and-sword
witch-watch
witchriv
with-my-netherworld-trillions-game-on
wonder-land
world-saving-is-a-skill
worlds-strongest-troll
xiao-shimei-buxiang-feisheng
yi-ba-shazhudao-kanfan-wanjie-hen-heli-ba
yomotsuhegui-le-fruit-du-royaume-des-morts
yongbi-the-invincible
you-are-at-the-end-of-the-downfall
you-turned-off-the-pain-setting
you-will-pay-the-price-for-deceiving-me-with-your-life
young-lady-is-a-royal-chef
your-break-up-planner
your-letter
your-majesty-please-spare-me-this-time
your-ryan
your-smile-is-a-trap
youre-the-only-one-i-can-see
yuan-zun
zero-game
`.trim().split("\n"));

  // --- MangaStream theme parsing -------------------------------------------------
  // Listing / search cards: <div class="bsx"><a href=".."> ... <span class="type Manhwa">
  function parseCards(html) {
    const items = [];
    const seen = new Set();
    const parts = String(html || "").split(/<div class=(["'])bsx\1\s*>/i).filter((_, index) => index % 2 === 0).slice(1);
    for (const part of parts) {
      const link = part.match(/<a\b[^>]*href=(["'])(https:\/\/(?:www\.)?lelmanga\.com\/(?:manga|manhwa|manhua|comic)\/[a-z0-9][a-z0-9._%-]*\/?)\1[^>]*>/i);
      if (!link) continue;
      let href;
      try { href = normalizedSeriesURL(decodeEntities(link[2])); } catch (_) { continue; }
      const titleMatch = part.match(/<div class=(["'])tt\1[^>]*>([\s\S]*?)<\/div>/i);
      const title = stripHTML(titleMatch ? titleMatch[2] : (link[0].match(/\btitle=(["'])([\s\S]*?)\1/i) || [])[2] || "");
      if (!title || seen.has(href)) continue;
      seen.add(href);
      const typeMatch = part.match(/<span class=(["'])type\s+([A-Za-z]+)[^"']*\1/i);
      const imageMatch = part.match(/<img\b[^>]*\bsrc=(["'])(https?:\/\/[^"']+)\1/i);
      items.push({
        id: href,
        href,
        title,
        image: imageMatch ? ownHostImage(imageMatch[2]) : "",
        type: typeMatch ? typeMatch[2] : "",
      });
    }
    return items;
  }

  // Title page. Info rows are <div class="imptdt">Label <i>value</i></div> (or <a>).
  function parseDetailsHTML(html, href) {
    const rawTitle = (html.match(/<h1\b[^>]*itemprop=["']name["'][^>]*>([\s\S]*?)<\/h1>/i) || html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || "";
    const title = stripHTML(rawTitle.replace(/<span class=["']lm-h1-tag["'][^>]*>[\s\S]*?<\/span>/i, ""));
    if (!title) throw new Error(`${NAME} details did not contain a title.`);
    const image = ownHostImage((html.match(/property=["']og:image["']\s+content=["']([^"']+)["']/i) || [])[1] || "")
      || ownHostImage((html.match(/<div class=["']thumb["'][^>]*>[\s\S]*?<img\b[^>]*\bsrc=["']([^"']+)["']/i) || [])[1] || "");
    const description = stripHTML((html.match(/<div class=["']entry-content entry-content-single["'][^>]*>([\s\S]*?)<\/div>/i) || [])[1] || "");
    const rows = new Map();
    for (const row of html.matchAll(/<div class=["']imptdt["'][^>]*>\s*([^<]+?)\s*<(?:i|a)\b[^>]*>([\s\S]*?)<\/(?:i|a)>/gi)) {
      const key = normalizeName(row[1]);
      if (!rows.has(key)) rows.set(key, stripHTML(row[2]));
    }
    const genreBlock = (html.match(/<span class=["']mgen["'][^>]*>([\s\S]*?)<\/span>/i) || [])[1] || "";
    const genres = Array.from(genreBlock.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)).map((entry) => stripHTML(entry[1])).filter(Boolean);
    const author = rows.get("auteur") || "";
    const artist = rows.get("artiste") || "";
    return {
      id: href,
      href,
      url: href,
      title,
      description,
      image,
      authors: [author, artist].filter(Boolean).filter((value, index, list) => list.indexOf(value) === index),
      author,
      genres,
      status: rows.get("statut") || "Inconnu",
      type: rows.get("type") || "",
    };
  }

  // Chapter list: <div id="chapterlist"> ... <li data-num=".."><a href="https://host/<series>-<n>">
  function parseChaptersHTML(html, seriesURL) {
    const chapters = [];
    const seen = new Set();
    if (!slugOf(seriesURL)) throw new Error(`Invalid ${NAME} series identifier.`);
    const container = String(html || "").match(/<div[^>]*\bid=(["'])chapterlist\1[^>]*>([\s\S]*?)<\/ul>\s*<\/div>/i)
      || String(html || "").match(/id=(["'])chapterlist\1[^>]*>([\s\S]*)/i);
    if (!container) return chapters;
    const body = container[container.length - 1];
    for (const entry of body.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
      // Locked / premium rows are never listed.
      if (/\b(?:locked|premium|coin|paywall)\b/i.test(entry[0].slice(0, 300))) continue;
      const link = entry[1].match(/<a\b[^>]*href=(["'])(https:\/\/(?:www\.)?lelmanga\.com\/[^"']+)\1[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      let href;
      try { href = normalizedChapterURL(decodeEntities(link[2])); } catch (_) { continue; }
      if (seen.has(href)) continue;
      const titleMatch = link[3].match(/<span class=(["'])chapternum\1[^>]*>([\s\S]*?)<\/span>/i);
      const title = stripHTML(titleMatch ? titleMatch[2] : link[3]);
      if (!title) continue;
      const dateMatch = link[3].match(/<span class=(["'])chapterdate\1[^>]*>([\s\S]*?)<\/span>/i);
      const dataNum = (entry[0].match(/\bdata-num=["']([0-9]+(?:\.[0-9]+)?)["']/i) || [])[1];
      seen.add(href);
      chapters.push({
        id: href,
        href,
        url: href,
        title,
        number: chapterNumber(title) ?? (dataNum ? Number(dataNum) : null),
        releaseDate: dateMatch ? parseFrenchDate(stripHTML(dateMatch[2])) : null,
        language: "fr",
      });
    }
    return chapters;
  }

  // Reader data: ts_reader.run({... "sources":[{"source":"..","images":[..]}] ..})
  function readerData(html) {
    const marker = html.search(/ts_reader\.run\s*\(/);
    if (marker < 0) return null;
    const start = html.indexOf("{", marker);
    if (start < 0) return null;
    // Walk the JSON object by brace depth, respecting strings.
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let index = start; index < html.length; index += 1) {
      const ch = html[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
      } else if (ch === '"') inString = true;
      else if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) { end = index; break; }
      }
    }
    if (end < 0) return null;
    try { return JSON.parse(html.slice(start, end + 1)); } catch (_) { return null; }
  }

  function parseImagesHTML(html) {
    const data = readerData(html);
    if (data === null) throw new Error(`${NAME} chapter page did not contain reader data.`);
    // Protected / token-locked readers are not served.
    if (data.protected === true || data.is_novel === true || (data.unlock_token !== null && data.unlock_token !== undefined && data.unlock_token !== "")) {
      throw new Error(`${NAME} chapter is locked or not an image chapter.`);
    }
    const sources = Array.isArray(data.sources) ? data.sources : [];
    const first = sources.find((source) => Array.isArray(source.images) && source.images.length);
    const pages = [];
    const seen = new Set();
    for (const raw of first ? first.images : []) {
      const url = ownHostImage(raw);
      if (!url.startsWith("https://") || !isOwnHost(url) || seen.has(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { ...IMAGE_HEADERS } });
    }
    return pages;
  }

  // The chapter page breadcrumb links back to its series.
  function chapterOwnerURL(html) {
    const crumb = html.match(/<div class=["']ts-breadcrumb[^"']*["'][^>]*>([\s\S]{0,3000}?)<\/div>\s*<\/div>/i);
    if (!crumb) return "";
    const link = crumb[1].match(/<a\b[^>]*href=["'](https:\/\/(?:www\.)?lelmanga\.com\/(?:manga|manhwa|manhua|comic)\/[a-z0-9][a-z0-9._%-]*\/?)["']/i);
    return link ? normalizedSeriesURL(decodeEntities(link[1])) : "";
  }

  function hasNextSearch(html, page) {
    return new RegExp(`href=["'][^"']*/page/${page + 1}/?\\?s=`, "i").test(html);
  }

  function listURL(query, page) {
    const currentPage = Math.max(1, Number(page) || 1);
    if (query === "__feed:popular") return listingURL([["order", "popular"]], currentPage);
    if (query === "__feed:latest") return listingURL([["order", "update"]], currentPage);
    const text = String(query || "").trim().slice(0, 200);
    return `${BASE_URL}/${currentPage > 1 ? `page/${currentPage}/` : ""}?s=${queryValue(text)}`;
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const key = String(query || "");
    const isFeed = key === "__feed:latest" || key === "__feed:popular";
    if (!isFeed && !key.trim()) return { items: [], hasMore: false };
    const html = await fetchDirect(listURL(key, currentPage), { maxBytesHint: 3 * 1024 * 1024 });
    const cards = parseCards(html);
    if (!cards.length && !/class=["']listupd["']/i.test(html)) {
      throw new Error(`${NAME} listing page was not recognised.`);
    }
    if (isFeed && !cards.length && currentPage === 1) throw new Error(`${NAME} listing returned no titles.`);
    const hasMore = cards.length > 0 && (isFeed ? hasNextListing(html, currentPage) : hasNextSearch(html, currentPage));
    let items = [];
    let lookups = 0;
    for (const card of cards) {
      const slug = slugOf(card.href);
      if (SNAPSHOT_BLOCKED.has(slug)) continue;
      if (!card.type || !ALLOWED_TYPES.has(normalizeName(card.type))) continue;
      if (ADULT_TITLE_PATTERN.test(normalizeName(card.title))) continue;
      if (!SNAPSHOT_SAFE.has(slug)) {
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
    const verdict = SNAPSHOT_BLOCKED.has(slugOf(href))
      ? { ok: false, reason: "it is on the reviewed adult/mature list" }
      : verdictFor(details.genres, details.type, details.title, details.description);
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
    const seriesURL = chapterOwnerURL(html);
    if (!seriesURL) throw new Error(`${NAME} chapter page did not identify its series; refusing to open it unchecked.`);
    let verdict = cachedVerdict(slugOf(seriesURL));
    if (!verdict) {
      const seriesHTML = await fetchDirect(seriesURL, { maxBytesHint: 8 * 1024 * 1024 });
      verdict = (await titleVerdictFromHTML(seriesHTML, seriesURL)).verdict;
    }
    if (!verdict.ok) throw refuse(verdict);
    const pages = parseImagesHTML(html);
    if (!pages.length) throw new Error(`${NAME} chapter returned no readable pages.`);
    return pages;
  }

  async function discoveryHome() {
    const popular = await searchResults("__feed:popular", 1);
    const latest = await searchResults("__feed:latest", 1);
    return {
      sections: [
        { id: "popular", title: "Populaires", items: popular.items },
        { id: "latest", title: "Derni\u00e8res mises \u00e0 jour", items: latest.items },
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
