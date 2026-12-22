"use strict";

// Baka-Tsuki reader module (contentType "text").
//
// Baka-Tsuki hosts fan translations of Japanese light novels on a MediaWiki
// site. Network access goes ONLY through the site's MediaWiki Action API
// (https://www.baka-tsuki.org/project/api.php) with plain GET requests, a
// descriptive User-Agent, strictly serial requests and a >=1.1 s gap.
//
// Catalogue: pages in the English project categories ("Light novel (English)",
// "Web novel (English)", "Original novel", "Oneshot"). A project page is a title;
// its "<Project>:<Volume/Chapter>" sub-pages are the chapters. Projects marked
// abandoned / licensed-and-removed, projects whose text is hosted elsewhere, and
// non-English projects are not offered.
//
// Safety (fail-closed, in every handler):
//   * ecchi / harem / mature / adult / R-18 projects are hidden (categories,
//     reviewed snapshot, project-page text scan, chapter-level tripwire);
//   * a project with no recognisable genre information is hidden unless it is in
//     the reviewed clean snapshot (at most a few live checks per call for new titles);
//   * chapter text is only served for a chapter that belongs to a project that
//     passed the checks above (longest "<Project>:" prefix that is a catalogue project).
(() => {
  const BASE_URL = "https://www.baka-tsuki.org";
  const API_URL = `${BASE_URL}/project/api.php`;
  const INDEX_URL = `${BASE_URL}/project/index.php`;
  const HOST = "www.baka-tsuki.org";
  const USER_AGENT = "SynthetiqBooks-BakaTsuki/0.1.0 (+https://github.com/Synthetiq-HQ/synthetiq-manga-sources; open-source reader module)";
  const DEFAULT_HEADERS = {
    Accept: "application/json",
    "Accept-Language": "en",
    "User-Agent": USER_AGENT,
    "Api-User-Agent": USER_AGENT,
  };
  const MIN_REQUEST_GAP_MS = 1100;
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const RETRYABLE_API_CODES = new Set(["ratelimited", "maxlag", "readonly"]);
  const FEED_PAGE_SIZE = 50;
  const SEARCH_PAGE_SIZE = 30;
  const MAX_LIVE_CHECKS = 5;
  const MAX_SUBPAGES = 1500;
  const SUBPAGE_PAGE_SIZE = 500;
  const MAX_JSON_BYTES = 14 * 1024 * 1024;
  const MAX_TEXT_BYTES = 6 * 1024 * 1024;
  const MAX_WIKITEXT_BYTES = 2 * 1024 * 1024;
  const MIN_CHAPTER_WIKITEXT_BYTES = 600;
  const META_TTL_MS = 15 * 60 * 1000;
  const MAX_META_CACHE = 300;

  // ---- reviewed snapshot (21 Dec 2026) --------------------------------------
  // Projects whose chapters/volumes could be listed on the site and that were
  // reviewed by hand + by a text scan. Anything not listed here is still shown
  // when its categories carry clean "Genre - ..." tags, or after a live check
  // (a handful per call); everything else is hidden.
  const HIDDEN_TITLES = new Set([
    "7 Nights",
    "A Simple Survey",
    "Absolute Duo",
    "Ao no Exorcist",
    "BlazBlue",
    "Boku to Kanojo no Game Sensou",
    "City Series",
    "CubexCursedxCurious",
    "Cute Kunoichis",
    "Dark Elf",
    "Denpa Onna to Seishun Otoko",
    "Failing Witch",
    "Gekkou",
    "Hagure Yuusha no Aesthetica",
    "Hidan no Aria",
    "Incredible Loli Change",
    "Kamisama no Memochou",
    "Kanon",
    "Kenshin no Keishousha",
    "Killer Queen y el Terminal",
    "Konjiki no Wordmaster",
    "Kore wa Zombie desu ka?",
    "Madan no Ou to Vanadis",
    "Magika No Kenshi To Shoukan Maou",
    "Maou na Ore to Fushihime no Yubiwa",
    "Masou Gakuen HxH",
    "Mayo Chiki!",
    "Mimizuku to Yoru no Ou",
    "Nogizaka Haruka no Himitsu",
    "Ochitekita Ryuuou to Horobiyuku Majo no Kuni",
    "On a Godless Planet",
    "Ore no Kanojo to Osananajimi ga Shuraba Sugiru",
    "Ore, Twintail ni Narimasu",
    "Owari no Chronicle",
    "Queen's Gate",
    "Rakuin no Monshou",
    "Satsuriku no Tenshi",
    "Seiken Tsukai No World Break",
    "Seikoku no Ryuu Kishi",
    "Seirei Tsukai no Blade Dance",
    "Seitokai no Ichizon",
    "Shiinamachi-senpai's Safe Day",
    "Shinmai Maou no Keiyakusha",
    "Silver Cross and Draculea",
    "Skill Tree Goddess",
    "Strike Witches",
    "Sugar Dark",
    "Tada, Sore Dake de Yokattan Desu",
    "The Circumstances Leading to Waltraute's Marriage",
    "The Longing Of Shiina Ryo",
    "The Reunion With Twelve Fascinating Goddesses",
    "The World God Only Knows",
    "Tosho Meikyuu",
    "Tsurugi no Joou to Rakuin no Ko",
    "Tytania",
    "Unlimited Fafnir",
  ]);
  const NO_TEXT_TITLES = new Set([
    ".Hack//Epitaph of Twilight",
    "Allison",
    "Ancient Magic Arc",
    "Anohana: The Flower We Saw That Day",
    "Ark",
    "Biblia Koshodou no Jiken Techou",
    "Clotaku Club!",
    "CtG—Zero Kara Sodateru Dennou Shoujo",
    "Dawnbringer: The Story of the Machine God",
    "Daybreak on Hyperion",
    "Dragon Life",
    "Etsusa Bridge",
    "Evil God Average",
    "Famima!",
    "Fuyuu Gakuen no Alice and Shirley",
    "Gekka no Utahime to Magi no Ou",
    "Gundam Unicorn",
    "Hanbun no Tsuki ga Noboru Sora",
    "Hikaru ga Chikyuu ni Itakoro......",
    "Hitotsu no Tairiki no Monogatari",
    "Hundred",
    "I'm a High School Boy and a Bestselling Light Novel author, strangled by my female classmate who is my junior and a voice actress",
    "Kamisu Reina Series",
    "Kill No More",
    "Kyoukai Senjou no Horizon",
    "Leviathan of the Covenant",
    "Lillia to Treize",
    "Maru-MA",
    "Meg to Seron",
    "Moonlight Sculptor",
    "Mushi to Medama",
    "Ojamajo Doremi 16",
    "Onii-chan Dakedo Ai Sae Areba Kankei Nai yo ne—",
    "Ore ga Ojou-Sama Gakkou ni ‘Shomin Sample’ Toshite Usarareta Ken",
    "Ore no Nounai Sentakushi ga, Gakuen Love Come o Zenryoku de Jama Shiteiru",
    "Ore to Kanojo ga Geboku de Dorei de Shuujuu Keiyaku",
    "Puppetmaster",
    "Remembrances for a certain pilot",
    "Rental Magica",
    "Samayou Shinki no Duelist",
    "Sasami-san@Ganbaranai",
    "Sayonara Piano Sonata",
    "Sekai Ichi no Imouto-sama",
    "Sword of the Emperor",
    "Tabi ni Deyou, Horobiyuku Sekai no Hate Made",
    "The Devil's Spice",
    "Toaru Majutsu no Index: Genesis Testament",
    "Tsuki Tsuki!",
    "Tsukumodo Antique Shop",
    "Vamp!",
    "Wagaya no Oinari-Sama",
    "We Don't Open Anywhere -There are no facts, only interpretations.-",
    "White Album 2 Omake",
    "Yuusha de Aru Series",
    "Yuusha no Segare",
    "Zectas",
  ]);
  const VERIFIED_CLEAN_TITLES = new Set([
    ".Hack//ZERO",
    "Amaryllis in the Ice Country",
    "Apocalypse Witch",
    "Baka to Test to Shoukanjuu",
    "Chrome Shelled Regios",
    "Chronicle Legion",
    "Clash of Hexennacht",
    "Dai Densetsu no Yūsha no Densetsu",
    "Dantalian no Shoka",
    "Dantega",
    "Fangaku",
    "Fate/Apocrypha",
    "Fate/Zero",
    "Gakuen Kino",
    "Gate - Thus the JSDF Fought There",
    "GJ-Bu",
    "Godhorn Tech",
    "Golden Time",
    "HEAVY OBJECT",
    "Hello, Hello and Hello",
    "Hyouka",
    "Hyouketsu Kyoukai no Eden",
    "Internet Shrine Maiden Tsugumi-chan",
    "Iris on Rainy Days",
    "Kami-sama no Inai Nichiyoubi",
    "Kantai Collection - KanColle - Auspicious Seas, Phoenix Skies",
    "Kantai Collection - KanColle - Kakuyoku no Kizuna",
    "Kara no Kyoukai",
    "Kaze no Stigma",
    "Killer Queen and Deep End",
    "Kimi ni Todoke",
    "Kimi to Boku no Uta World's End",
    "Kino no Tabi",
    "Lie:verse Liars",
    "Magdala de Nemure",
    "Maoyuu Maou Yuusha",
    "Mondaiji-tachi ga isekai kara kuru soudesu yo",
    "Monster Hunter",
    "Mother of Learning",
    "Mushi Uta",
    "My Vampire Older Sister and Zombie Little Sister",
    "Omae o Otaku ni Shiteyaru kara, Ore o Riajuu ni Shitekure!",
    "Persona x Detective Naoto",
    "Phenomeno",
    "PuiPui",
    "Rapid Fire King",
    "Rune Soldier Louie",
    "Sekai no Owari no Encore",
    "Shinrei Tantei Yakumo",
    "SOLARIS the Abyssal",
    "Sorcery Hacker",
    "Tales of Leo Attiel",
    "Tasogare-iro no Uta Tsukai",
    "Tenkyou no Alderamin",
    "The New Gate",
    "The Unexplored Summon Blood Sign",
    "The Weakness of Beatrice the Level Cap Holy Swordswoman",
    "The Zashiki Warashi of Intellectual Village",
    "Toaru Hikuushi e no Seiyaku",
    "Ultimate Antihero",
  ]);

  const CATALOG_CATEGORIES = ["Light novel (English)", "Web novel (English)", "Original novel", "Oneshot"];
  const FEEDS = {
    "light-novels": { title: "Light novels", category: "Light novel (English)" },
    "web-novels": { title: "Web novels", category: "Web novel (English)" },
    "original-novels": { title: "Original novels", category: "Original novel" },
    oneshots: { title: "One-shots", category: "Oneshot" },
  };
  const HOME_FEEDS = ["light-novels", "web-novels", "original-novels"];

  // ---- adult / sexualised material: excluded everywhere, fail-closed -------------
  const ADULT_WORD = /(?:ecchi|harem|hentai|erotic|erotica|\bporn\w*|\br-?18\b|18\+|\bnsfw\b|\bmature\b|\badults?\b|adulto|\bsmut\w*|\blewd\b|\bloli\w*|\bshota\b|\byaoi\b|\byuri\b|\blemon\b|\bsexual\w*|\bsex\b|incest|fetish|\bbdsm\b|\bgore\b|explicit|\bwarnings?\b|mature|maduro|ecchi)/i;
  const STRICT_TEXT = /\b(?:r-?18|18\+|hentai|erotic\w*|nsfw|ecchi|harem|lewd|smut\w*|lolicon|incest|rape[ds]?|sexual\w*|mature|adults?[- _]only|adult[- _]content|explicit|panties|nipples?|bdsm|fetish\w*|aphrodisiac\w*)\b/i;
  const STRONG_TERMS = /\b(?:nipples?|orgasms?|erections?|pussy|masturbat\w*|semen|genitals?|penis|vagina\w*|clitoris|fellatio|breast\s+(?:groping|fondl\w*))\b/gi;
  const STATUS_BLOCKED = /^(?:abandoned|cessation|speedy deletion|pending authori[sz]ation|to be moved|draft|teasers?\b)/i;
  const FOREIGN_TITLE = /(?:[(~]\s*\(?\s*(?:arabic|brazilian|portuguese|portugu[eê]s|spanish|espa[nñ]ol|french|fran[cç]ais|german|deutsch|italian|italiano|indonesia\w*|russian|polish|turkish|vietnamese|filipino|czech|romanian|hungarian|greek|korean|swedish|thai|ukrainian|bulgarian|croatian|lithuanian|norwegian|dutch|macedonian|myanmar|esperanto)|\b(?:arabic|indonesian|russian|italian|brazilian)\s+version\b|en espa[nñ]ol)/i;
  const NON_TEXT_NAME = /(?:registration|updates?\b|illustrat|gallery|terminolog|guideline|frontispiece|glossary|\bcharacters?\b|\bcovers?\b|\bstaff\b|\bcredits\b|\bindex\b|translators?'?s?\s+notes?|sandbox|template|\btalk\b|archive|\bpoll\b|discussion|feedback|\btoc\b|contents|timeline|download|4-?koma|\bimages?\b|\bpictures?\b|^\s*volume\s*$)/i;
  const FOREIGN_NAME = /(?:volumen|cap[i\u00ed]tulo|pr[o\u00f3]logo|ep[i\u00ed]logo|p[a\u00e1]gina|registro|registra\u010dn|chapitre|\btomes?\b|\bbab\b|jilid|\bprolog\b|\bepilog\b|kapitel|kapitola|kniha|capitolo|rozdzia|\bglava\b|b[o\u00f6]l[u\u00fc]m|ch[u\u01b0][o\u01a1]ng|\bobsah\b|ilustra|illustras|illustrazi|noticia|\bnotas?\b|finales|content(?:pl|fr|es|de|id|it|ru|pt|br|vi|tr|cz|hu|ro)\b|\bacto\b|\bpartes?\b|convenzion|traduzion|\bespera\b|penutup|linha|halaman|registrasi|\bteaser\b|\b(?:spanish|french|italian|german|russian|indonesian|portuguese|polish|turkish|vietnamese|arabic|czech|ita|esp|fra)\b|imagenes|im[a\u00e1]genes|\btexto\b|palabras|rinascita|giorno|indonesia|\bversi\b|\bcompleto\b|\bpartie\b|\bteil\b)/i;
  const RESERVED_NAMESPACES = new Set([
    "media", "special", "talk", "user", "user talk", "baka-tsuki", "baka-tsuki talk", "project", "project talk", "file", "file talk",
    "image", "mediawiki", "mediawiki talk", "template", "template talk", "help", "help talk", "category", "category talk", "forum",
    "module", "module talk", "draft", "topic",
  ]);

  const metaCache = new Map();
  const subpageCache = new Map();
  const feedTokens = new Map();
  const shownByList = new Map();
  let catalogueCache = null;
  let requestGate = Promise.resolve();
  let lastRequestAt = 0;

  // ---- small helpers --------------------------------------------------------
  const NAMED_ENTITIES = {
    amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', mdash: "\u2014", ndash: "\u2013", hellip: "\u2026",
    lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d", copy: "\u00a9", middot: "\u00b7", times: "\u00d7",
    laquo: "\u00ab", raquo: "\u00bb", deg: "\u00b0", frac12: "\u00bd", shy: "",
  };

  function decodeEntities(value) {
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (match, hex) => safeCodePoint(parseInt(hex, 16), match))
      .replace(/&#([0-9]+);/g, (match, dec) => safeCodePoint(parseInt(dec, 10), match))
      .replace(/&([a-z][a-z0-9]*);/gi, (match, name) => (Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, name.toLowerCase()) ? NAMED_ENTITIES[name.toLowerCase()] : match));
  }

  function safeCodePoint(code, fallback) {
    if (!Number.isFinite(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return fallback;
    return String.fromCodePoint(code);
  }

  function normalizeTitle(value) {
    const title = String(value || "").replace(/_/g, " ").replace(/\s+/g, " ").trim();
    return title ? title.charAt(0).toUpperCase() + title.slice(1) : "";
  }

  function encodeQueryValue(value) {
    return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  function pageURL(title) {
    return `${INDEX_URL}?title=${encodeQueryValue(normalizeTitle(title).replace(/ /g, "_"))}`;
  }

  function titleFromID(value, kind = "project") {
    const input = String(value || "").trim();
    let url;
    try {
      url = new URL(input);
    } catch (_) {
      throw new Error(`Invalid Baka-Tsuki ${kind} identifier.`);
    }
    if (url.protocol !== "https:" || url.hostname !== HOST || url.username || url.password || url.port) {
      throw new Error(`Invalid Baka-Tsuki ${kind} host.`);
    }
    if (url.pathname !== "/project/index.php") throw new Error(`Invalid Baka-Tsuki ${kind} identifier.`);
    const keys = [...url.searchParams.keys()];
    if (keys.length !== 1 || keys[0] !== "title") throw new Error(`Invalid Baka-Tsuki ${kind} identifier.`);
    const title = normalizeTitle(url.searchParams.get("title"));
    if (!title || title.length > 250 || /[\u0000-\u001f\u007f|[\]{}<>#]/.test(title) || title.startsWith(":") || title.includes("::")) {
      throw new Error(`Invalid Baka-Tsuki ${kind} identifier.`);
    }
    const colon = title.indexOf(":");
    if (colon > 0 && RESERVED_NAMESPACES.has(title.slice(0, colon).trim().toLowerCase())) {
      throw new Error(`Baka-Tsuki ${kind} identifier is not a main-namespace page.`);
    }
    return title;
  }

  function pause(ms) {
    if (typeof setTimeout !== "function") return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function throttle() {
    const run = requestGate.then(async () => {
      const wait = lastRequestAt + MIN_REQUEST_GAP_MS - Date.now();
      if (wait > 0) await pause(wait);
      lastRequestAt = Date.now();
    });
    requestGate = run.catch(() => {});
    return run;
  }

  function apiURL(params) {
    const query = Object.entries({ format: "json", formatversion: "2", ...params })
      .filter(([, value]) => value !== undefined && value !== null && value !== "")
      .map(([key, value]) => `${encodeQueryValue(key)}=${encodeQueryValue(String(value))}`)
      .join("&");
    return `${API_URL}?${query}`;
  }

  async function responseText(response) {
    if (!response) return "";
    if (typeof response.text === "function") {
      const body = await response.text();
      if (typeof body === "string") return body;
    }
    return typeof response.body === "string" ? response.body : "";
  }

  async function api(params, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error("Baka-Tsuki requires the fetchv2 bridge.");
    const url = apiURL(params);
    let lastError = null;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await throttle();
      let response;
      try {
        response = await globalThis.fetchv2(url, DEFAULT_HEADERS, "GET", null, {
          followRedirects: true,
          maxBytesHint: options.maxBytesHint || 4 * 1024 * 1024,
          responseClass: "json",
        });
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt < 3) {
          await pause(1500 * attempt);
          continue;
        }
        break;
      }
      const status = Number(response && response.status);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        lastError = new Error(`Baka-Tsuki request failed with HTTP ${status || "error"}.`);
        if (RETRYABLE_STATUS.has(status) && attempt < 3) {
          await pause(status === 429 ? 4000 * attempt : 1500 * attempt);
          continue;
        }
        break;
      }
      if (response.bodyDropped) throw new Error("Baka-Tsuki response exceeded the app size limit.");
      const body = await responseText(response);
      if (!body) throw new Error("Baka-Tsuki returned an empty response.");
      if (body.length > MAX_JSON_BYTES) throw new Error("Baka-Tsuki response exceeded the module safety limit.");
      let data;
      try {
        data = JSON.parse(body);
      } catch (_) {
        throw new Error("Baka-Tsuki returned a non-JSON response (rate limit or block page).");
      }
      if (!data || typeof data !== "object") throw new Error("Baka-Tsuki returned an unexpected response.");
      if (data.error) {
        const code = String(data.error.code || "error");
        if (RETRYABLE_API_CODES.has(code) && attempt < 3) {
          await pause(3000 * attempt);
          continue;
        }
        const error = new Error(`Baka-Tsuki API error: ${code}.`);
        error.apiCode = code;
        throw error;
      }
      return data;
    }
    throw lastError || new Error("Baka-Tsuki request failed.");
  }

  // ---- classification ---------------------------------------------------------
  function categoryName(row) {
    return String((row && (row.title || row.category)) || "").replace(/^Category:/i, "").replace(/_/g, " ").trim();
  }

  function genreCategories(categories) {
    return categories
      .map((name) => /^Genre\s*-\s*(.+)$/i.exec(name))
      .filter(Boolean)
      .map((match) => match[1].trim());
  }

  function adultCategory(name) {
    return ADULT_WORD.test(String(name || ""));
  }

  function foreignTitle(title) {
    return FOREIGN_TITLE.test(String(title || ""));
  }

  function projectStatus(categories) {
    if (categories.includes("Completed Project")) return "Completed";
    if (categories.includes("Active Projects")) return "Ongoing";
    if (categories.some((name) => /^(?:Inactive Projects|Stalled Projects|Idle Projects)$/.test(name))) return "Hiatus";
    return "Unknown";
  }

  // Verdict from catalogue metadata only (no page text). reason "unknown-genre" means: not
  // provably clean yet -> needs a live text check (or stays hidden).
  function verdict(page) {
    if (!page || page.missing || page.ns !== 0) return { ok: false, reason: "unavailable" };
    const title = page.title;
    if (!page.categories.some((name) => CATALOG_CATEGORIES.includes(name))) return { ok: false, reason: "not-catalogue" };
    if (foreignTitle(title) || page.categories.some((name) => /^(?:Light novel|Web novel|Original novel|Oneshot)\s*\((?!English\))/i.test(name))) {
      return { ok: false, reason: "language" };
    }
    if (page.categories.some((name) => STATUS_BLOCKED.test(name))) return { ok: false, reason: "removed" };
    if (HIDDEN_TITLES.has(title) || ADULT_WORD.test(title) || page.categories.some(adultCategory)) return { ok: false, reason: "adult" };
    if (NO_TEXT_TITLES.has(title)) return { ok: false, reason: "no-text" };
    if (VERIFIED_CLEAN_TITLES.has(title) || genreCategories(page.categories).length) return { ok: true, reason: "" };
    return { ok: false, reason: "unknown-genre" };
  }

  // Looks for adult markers and for a recognisable genre line in a project page's wikitext.
  function screenWikitext(wikitext) {
    const text = String(wikitext || "").replace(/https?:\/\/\S+/g, " ");
    if (STRICT_TEXT.test(text)) return { ok: false, reason: "adult" };
    const genreLine = /genres?\s*\W{0,8}\s*[:\-]\s*([^\n]{3,240})/i.exec(text);
    const known = /\b(?:action|adventure|comedy|drama|fantasy|horror|mystery|psychological|romance|sci-?fi|slice of life|supernatural|school(?: life)?|thriller|historical|military|sports?|music|seinen|shounen|shoujo|tragedy|detective|magic|mecha|war)\b/i;
    const genres = genreLine ? genreLine[1] : "";
    if (genreLine && ADULT_WORD.test(genres)) return { ok: false, reason: "adult" };
    return { ok: Boolean(genreLine && known.test(genres)), reason: genreLine && known.test(genres) ? "" : "unknown-genre" };
  }

  function genresFrom(categories) {
    return genreCategories(categories).filter((name) => !ADULT_WORD.test(name)).slice(0, 8);
  }

  function absoluteImage(value) {
    if (!value) return "";
    try {
      const url = new URL(value, BASE_URL);
      if (url.protocol !== "https:" || url.hostname !== HOST) return "";
      return url.toString();
    } catch (_) {
      return "";
    }
  }

  function itemFromPage(page) {
    const href = pageURL(page.title);
    return {
      id: href,
      href,
      url: href,
      title: page.title,
      image: absoluteImage(page.image),
      author: "",
      genres: genresFrom(page.categories),
      status: projectStatus(page.categories),
      language: "en",
    };
  }

  // ---- page lookups -----------------------------------------------------------
  function cacheGet(key) {
    const entry = metaCache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.at > META_TTL_MS) {
      metaCache.delete(key);
      return null;
    }
    return entry.page;
  }

  function cachePut(key, page) {
    metaCache.delete(key);
    metaCache.set(key, { at: Date.now(), page });
    while (metaCache.size > MAX_META_CACHE) metaCache.delete(metaCache.keys().next().value);
  }

  function pageRecord(page, existing) {
    const key = normalizeTitle(page.title);
    const record = existing || { title: key, ns: Number(page.ns), missing: Boolean(page.missing || page.invalid), categories: [], image: "", wikitext: "", index: Number(page.index) || 0 };
    for (const category of page.categories || []) record.categories.push(categoryName(category));
    if (page.thumbnail && page.thumbnail.source) record.image = String(page.thumbnail.source);
    const revision = page.revisions && page.revisions[0];
    const content = revision && revision.slots && revision.slots.main && revision.slots.main.content;
    if (typeof content === "string") record.wikitext = content.slice(0, MAX_WIKITEXT_BYTES);
    return record;
  }

  // Looks titles up (<=50): categories + cover (+ page wikitext when asked). Category lists are
  // followed to completion; if they cannot be completed the lookup throws (fail-closed).
  async function lookupPages(titles, { withText = false } = {}) {
    const wanted = [...new Set(titles.map(normalizeTitle).filter(Boolean))].slice(0, 50);
    if (!wanted.length) return [];
    const resolved = new Map();
    const missing = [];
    for (const title of wanted) {
      const hit = cacheGet(`h:${title}`) || (withText ? null : cacheGet(`m:${title}`));
      if (hit) resolved.set(title, hit);
      else missing.push(title);
    }
    if (missing.length) {
      const pages = new Map();
      const aliases = new Map(missing.map((title) => [title, title]));
      let continuation = {};
      let finished = false;
      for (let round = 0; round < 6; round += 1) {
        const params = {
          action: "query",
          titles: missing.join("|"),
          redirects: "1",
          prop: withText ? "categories|pageimages|info|revisions" : "categories|pageimages|info",
          cllimit: "max",
          clshow: "!hidden",
          piprop: "thumbnail",
          pithumbsize: "320",
          pilimit: "max",
          ...(withText ? { rvprop: "content", rvslots: "main" } : {}),
          ...continuation,
        };
        const data = await api(params, { maxBytesHint: 6 * 1024 * 1024 });
        const query = data.query || {};
        for (const row of [...(query.normalized || []), ...(query.redirects || [])]) {
          for (const [requested, current] of aliases) {
            if (normalizeTitle(current) === normalizeTitle(row.from)) aliases.set(requested, normalizeTitle(row.to));
          }
        }
        for (const page of query.pages || []) {
          const key = normalizeTitle(page.title);
          pages.set(key, pageRecord(page, pages.get(key)));
        }
        if (!data.continue) {
          finished = true;
          break;
        }
        continuation = Object.fromEntries(Object.entries(data.continue));
      }
      if (!finished) throw new Error("Baka-Tsuki category list could not be completed; refusing the title (safety filter).");
      for (const [requested, target] of aliases) {
        const page = pages.get(target);
        if (!page) throw new Error("Baka-Tsuki did not return the requested page.");
        const record = { ...page, categories: [...new Set(page.categories)], requested, redirected: target !== requested };
        resolved.set(requested, record);
        cachePut(`${withText ? "h" : "m"}:${requested}`, record);
      }
    }
    return wanted.map((title) => resolved.get(title)).filter(Boolean);
  }

  async function wikitextFor(titles) {
    const unique = [...new Set(titles.map(normalizeTitle).filter(Boolean))].slice(0, MAX_LIVE_CHECKS);
    const texts = new Map();
    if (!unique.length) return texts;
    const data = await api({
      action: "query",
      titles: unique.join("|"),
      redirects: "1",
      prop: "revisions",
      rvprop: "content",
      rvslots: "main",
    }, { maxBytesHint: 8 * 1024 * 1024 });
    for (const page of (data.query && data.query.pages) || []) {
      const revision = page.revisions && page.revisions[0];
      const content = revision && revision.slots && revision.slots.main && revision.slots.main.content;
      if (typeof content === "string") texts.set(normalizeTitle(page.title), content.slice(0, MAX_WIKITEXT_BYTES));
    }
    return texts;
  }

  // Turns catalogue records into listing items. Unknown-genre titles get at most
  // MAX_LIVE_CHECKS live text checks per call; the rest stay hidden.
  async function itemsFromRecords(records) {
    const items = [];
    const unknown = [];
    for (const page of records) {
      const decision = verdict(page);
      if (decision.ok) items.push({ page, item: itemFromPage(page) });
      else if (decision.reason === "unknown-genre") unknown.push(page);
    }
    if (unknown.length) {
      let texts = new Map();
      try {
        texts = await wikitextFor(unknown.map((page) => page.title));
      } catch (_) {
        texts = new Map();
      }
      for (const page of unknown.slice(0, MAX_LIVE_CHECKS)) {
        const text = texts.get(page.title);
        if (text && screenWikitext(text).ok) items.push({ page, item: itemFromPage(page) });
      }
    }
    return items.sort((a, b) => (a.page.index || 0) - (b.page.index || 0)).map((entry) => entry.item);
  }

  // ---- project resolution (details / chapters / text) ---------------------------------
  async function resolveProject(title) {
    const [page] = await lookupPages([title], { withText: true });
    if (page && !page.missing && page.requested !== page.title && page.redirected) {
      throw new Error("Baka-Tsuki project is a redirect; use the project page itself.");
    }
    const decision = verdict(page);
    const refuse = (reason) => {
      if (reason === "adult") throw new Error("Baka-Tsuki project is not available in this module (adult/sexual material is excluded).");
      if (reason === "unknown-genre") throw new Error("Baka-Tsuki project has no recognisable genre information and is hidden (safety filter).");
      if (reason === "no-text" || reason === "removed") throw new Error("Baka-Tsuki project has no readable text on the site (removed, abandoned or hosted elsewhere).");
      if (reason === "language") throw new Error("Baka-Tsuki project is not an English translation.");
      throw new Error("Baka-Tsuki project was not found in the English catalogue.");
    };
    if (!decision.ok && decision.reason !== "unknown-genre") refuse(decision.reason);
    const screen = screenWikitext(page.wikitext);
    if (!screen.ok) {
      if (screen.reason === "adult") refuse("adult");
      // Genre not stated in the text: only acceptable when the reviewed snapshot or category tags cover it.
      if (!decision.ok) refuse("unknown-genre");
    }
    return page;
  }

  // ---- wikitext helpers -----------------------------------------------------
  function cleanWikitext(value) {
    let text = String(value || "");
    for (let pass = 0; pass < 4; pass += 1) text = text.replace(/\{\{[^{}]*\}\}/g, " ");
    return decodeEntities(
      text
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(/<ref\b[\s\S]*?(?:<\/ref>|\/>)/gi, " ")
        .replace(/\[\[(?:File|Image|Category):[^\]]*\]\]/gi, " ")
        .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1")
        .replace(/\[(?:https?:)?\/\/\S+\s+([^\]]+)\]/g, "$1")
        .replace(/'{2,}/g, "")
        .replace(/<br\s*\/?>/gi, " ")
        .replace(/<[^>]+>/g, " "),
    ).replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
  }

  function sectionText(wikitext, names) {
    const text = String(wikitext || "");
    const pattern = new RegExp(`^={2,4}\\s*(?:${names})\\s*={2,4}\\s*$`, "im");
    const match = pattern.exec(text);
    if (!match) return "";
    const rest = text.slice(match.index + match[0].length);
    const next = /^={2,4}[^=\n].*$/m.exec(rest);
    return rest.slice(0, next ? next.index : rest.length);
  }

  function parseDescription(wikitext) {
    const synopsis = cleanWikitext(sectionText(wikitext, "Story Synopsis|Synopsis|Summary|Plot|Story|Overview"));
    const lead = cleanWikitext(String(wikitext || "").split(/^==/m)[0]).split("\n").map((line) => line.trim()).filter((line) => line.length > 60)[0] || "";
    const text = (synopsis || lead).replace(/\s+/g, " ").trim();
    return text.length > 900 ? `${text.slice(0, 897).trimEnd()}...` : text;
  }

  function parseAuthor(wikitext) {
    const line = /^\W*\*?\W*author\W*[:\-]\s*(.+)$/im.exec(String(wikitext || ""));
    let author = line ? cleanWikitext(line[1]) : "";
    if (!author) {
      const lead = /\b(?:written|authored) by\s+(.{2,80}?)(?:\s+and\s+illustrated|,|\.|\(|\n| with )/i.exec(cleanWikitext(String(wikitext || "").split(/^==/m)[0]));
      author = lead ? lead[1].replace(/[*']+/g, "").trim() : "";
    }
    author = author.replace(/^authors?\s+/i, "").trim();
    if (/^(?:the\s+)?original\s+author\b|^unknown$|^n\/a$/i.test(author)) return "";
    return author.slice(0, 120);
  }

  // ---- HTML -> readable text -----------------------------------------------
  const DROP_CLASSES = new Set([
    "noprint", "mw-editsection", "reference", "navbox", "toc", "mw-empty-elt", "mw-cite-backlink", "thumb", "gallery", "mw-references-wrap",
  ]);
  const VOID_TAGS = new Set(["br", "hr", "img", "meta", "link", "input", "wbr", "col"]);

  function dropElements(html) {
    const opener = /<([a-z][a-z0-9]*)\b[^>]*>/gi;
    let output = "";
    let position = 0;
    let match;
    while ((match = opener.exec(html))) {
      const tag = match[1].toLowerCase();
      if (VOID_TAGS.has(tag)) continue;
      const classAttribute = match[0].match(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      if (!classAttribute) continue;
      const classes = (classAttribute[1] || classAttribute[2] || "").split(/\s+/);
      if (!classes.some((name) => DROP_CLASSES.has(name))) continue;
      output += html.slice(position, match.index);
      let end = opener.lastIndex;
      if (!/\/\s*>$/.test(match[0])) {
        const scan = new RegExp(`<(/?)${tag}\\b[^>]*>`, "gi");
        scan.lastIndex = opener.lastIndex;
        let depth = 1;
        let inner;
        end = html.length;
        while ((inner = scan.exec(html))) {
          if (/\/\s*>$/.test(inner[0])) continue;
          depth += inner[1] ? -1 : 1;
          if (depth === 0) {
            end = scan.lastIndex;
            break;
          }
        }
      }
      position = end;
      opener.lastIndex = end;
    }
    return output + html.slice(position);
  }

  function htmlToText(html) {
    const stripped = dropElements(
      String(html || "")
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
        .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
        .replace(/<(?:link|meta)\b[^>]*>/gi, " ")
        // Hover annotations (an absolutely positioned label above the real word) duplicate the word.
        .replace(/<span\b[^>]*position:\s*absolute[^>]*>\s*<span\b[^>]*>[\s\S]*?<\/span>\s*<\/span>/gi, "")
        // Previous / next / main-page navigation tables.
        .replace(/<table\b(?:(?!<table\b)[\s\S])*?<\/table>/gi, (table) => (/(?:Back to|Return to|Forward to|Go to)\b/i.test(table) ? " " : table))
        .replace(/<figure\b[\s\S]*?<\/figure>/gi, " ")
        .replace(/[\r\n\t]+/g, " "),
    );
    const text = decodeEntities(
      stripped
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<hr\b[^>]*>/gi, "\n\n")
        .replace(/<\/(?:p|h[1-6]|ul|ol|table|blockquote|dl|pre|section|center)>/gi, "\n\n")
        .replace(/<\/(?:div|li|tr|dd|dt|caption)>/gi, "\n")
        .replace(/<\/t[dh]>/gi, "  ")
        .replace(/<li\b[^>]*>/gi, "- ")
        .replace(/<[^>]+>/g, ""),
    );
    return text
      .replace(/\u00a0/g, " ")
      .split("\n")
      .map((line) => line.replace(/[ \t]+/g, " ").trim())
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function looksEnglish(text) {
    const words = text.toLowerCase().match(/[a-z']+/g) || [];
    if (words.length < 40) return true;
    const sample = words.slice(0, 3000);
    const stop = new Set(["the", "and", "to", "of", "a", "in", "that", "it", "was", "he", "she", "i", "you", "is", "for", "with", "his", "her", "as", "on"]);
    const hits = sample.filter((word) => stop.has(word)).length;
    return hits / sample.length >= 0.12;
  }

  // ---- chapter listing ----------------------------------------------------------
  function remainderOf(root, title) {
    return normalizeTitle(title.slice(root.length + 1));
  }

  // Accented Latin letters or a trailing language code (" FR") mark translations into other languages.
  const FOREIGN_MARK = /[\u00c0-\u024f\u1e00-\u1eff\u0370-\u058f\u0590-\u06ff\u0e00-\u0e7f]|\d(?:fr|es|de|it|pl|ru|id|pt|br|vi|tr)$|[\s_-](?:FR|ES|DE|IT|PL|RU|ID|PT|BR|VI|TR|CZ|HU|RO|AR|TH|KR)\s*$/;

  function isTextChapterName(name) {
    return Boolean(name) && !NON_TEXT_NAME.test(name) && !FOREIGN_NAME.test(name) && !FOREIGN_MARK.test(name);
  }

  async function listSubpages(root) {
    const key = normalizeTitle(root);
    const hit = subpageCache.get(key);
    if (hit && Date.now() - hit.at < META_TTL_MS) return hit.pages;
    const pages = new Map();
    let continuation = {};
    let finished = false;
    for (let round = 0; round < 6; round += 1) {
      const data = await api({
        action: "query",
        generator: "allpages",
        gapprefix: `${key}:`,
        gapnamespace: "0",
        gapfilterredir: "nonredirects",
        gaplimit: String(SUBPAGE_PAGE_SIZE),
        prop: "categories|info",
        cllimit: "max",
        clshow: "!hidden",
        ...continuation,
      }, { maxBytesHint: 6 * 1024 * 1024 });
      for (const page of (data.query && data.query.pages) || []) {
        const title = normalizeTitle(page.title);
        const entry = pages.get(title) || { title, length: 0, categories: [] };
        entry.length = Number(page.length) || entry.length;
        for (const category of page.categories || []) entry.categories.push(categoryName(category));
        pages.set(title, entry);
      }
      if (pages.size > MAX_SUBPAGES) throw new Error("Baka-Tsuki project has too many pages to list in this module.");
      if (!data.continue) {
        finished = true;
        break;
      }
      continuation = Object.fromEntries(Object.entries(data.continue));
    }
    if (!finished) throw new Error("Baka-Tsuki project has too many pages to list in this module.");
    const list = [...pages.values()];
    subpageCache.set(key, { at: Date.now(), pages: list });
    if (subpageCache.size > 30) subpageCache.delete(subpageCache.keys().next().value);
    return list;
  }

  function sortKey(name) {
    const lower = name.toLowerCase();
    const volume = /vol(?:ume|umen)?\.?\s*0*(\d+)/i.exec(lower);
    const chapter = /(?:chapter|chap\.?|ch\.?|part|web chapter|episode)\s*0*(\d+)/i.exec(lower);
    let rank = 5000;
    if (/prologue|prolog|opening|introduction|foreword|preface|prelude/.test(lower)) rank = -1;
    else if (/epilogue|afterword|postscript|ending|closing|extra|side story|short stor|bonus|omake/.test(lower)) rank = 100000;
    else if (chapter) rank = Number(chapter[1]);
    return [volume ? Number(volume[1]) : 0, rank];
  }

  function naturalCompare(left, right) {
    return String(left).localeCompare(String(right), "en", { numeric: true, sensitivity: "base" });
  }

  function linkOrder(root, wikitext) {
    const order = new Map();
    const prefix = `${root}:`.toLowerCase();
    for (const match of String(wikitext || "").matchAll(/\[\[\s*:?\s*([^\[\]|#{}<>]+?)\s*(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g)) {
      const target = normalizeTitle(match[1]);
      if (target.toLowerCase().startsWith(prefix) && !order.has(target)) order.set(target, order.size);
    }
    return order;
  }

  function orderedChapters(root, entries, wikitext) {
    const adultPage = (entry) => ADULT_WORD.test(remainderOf(root, entry.title)) || entry.categories.some(adultCategory);
    const candidates = entries.filter((entry) => {
      const name = remainderOf(root, entry.title);
      return entry.title.startsWith(`${root}:`) && isTextChapterName(name) && entry.length >= MIN_CHAPTER_WIKITEXT_BYTES && !adultPage(entry);
    });
    const names = entries.map((entry) => remainderOf(root, entry.title).toLowerCase());
    // A bare "Volume N" page that has chapter pages of its own only transcludes them.
    const kept = candidates.filter((entry) => {
      const name = remainderOf(root, entry.title).toLowerCase();
      if (!/^vol(?:ume|umen)?\.?\s*0*\d+$/.test(name)) return true;
      return !names.some((other) => other !== name && (other.startsWith(`${name} `) || other.startsWith(`${name}:`)));
    });
    // "Full Text" pages repeat the chapters that are listed separately; keep them only when nothing else exists.
    const split = kept.filter((entry) => !/\bfull[\s-]*text\b/i.test(remainderOf(root, entry.title)));
    const listed = linkOrder(root, wikitext);
    return (split.length ? split : kept)
      .map((entry) => ({ entry, name: remainderOf(root, entry.title), listed: listed.has(entry.title) ? listed.get(entry.title) : -1 }))
      .sort((left, right) => {
        if (left.listed >= 0 && right.listed >= 0) return left.listed - right.listed;
        if (left.listed >= 0) return -1;
        if (right.listed >= 0) return 1;
        const a = sortKey(left.name);
        const b = sortKey(right.name);
        return a[0] - b[0] || a[1] - b[1] || naturalCompare(left.name, right.name);
      })
      .map((row) => row.entry);
  }

  // ---- handlers ------------------------------------------------------------
  function withoutRepeats(listKey, page, items) {
    if (page <= 1 || !shownByList.has(listKey)) shownByList.set(listKey, new Set());
    const shown = shownByList.get(listKey);
    const fresh = items.filter((item) => !shown.has(item.id));
    fresh.forEach((item) => shown.add(item.id));
    while (shownByList.size > 20) shownByList.delete(shownByList.keys().next().value);
    return fresh;
  }

  async function feedRecords(category, token) {
    const pages = new Map();
    let continuation = token ? { gcmcontinue: token } : {};
    for (let round = 0; round < 6; round += 1) {
      const data = await api({
        action: "query",
        generator: "categorymembers",
        gcmtitle: `Category:${category}`,
        gcmnamespace: "0",
        gcmtype: "page",
        gcmlimit: String(FEED_PAGE_SIZE),
        prop: "categories|pageimages",
        cllimit: "max",
        clshow: "!hidden",
        piprop: "thumbnail",
        pithumbsize: "320",
        pilimit: "max",
        ...continuation,
      }, { maxBytesHint: 6 * 1024 * 1024 });
      for (const page of (data.query && data.query.pages) || []) {
        const key = normalizeTitle(page.title);
        pages.set(key, pageRecord(page, pages.get(key)));
      }
      if (!data.continue) return { records: sortedRecords(pages), next: "" };
      const keys = Object.keys(data.continue).filter((name) => name !== "continue");
      if (keys.every((name) => name === "gcmcontinue")) {
        return { records: sortedRecords(pages), next: String(data.continue.gcmcontinue || "") };
      }
      continuation = Object.fromEntries(Object.entries(data.continue));
    }
    throw new Error("Baka-Tsuki category list could not be completed; refusing the page (safety filter).");
  }

  function sortedRecords(pages) {
    // The generator returns pages by page id; the category order is alphabetical, so re-sort by title.
    return [...pages.values()]
      .map((record) => ({ ...record, categories: [...new Set(record.categories)] }))
      .sort((a, b) => naturalCompare(a.title, b.title))
      .map((record, index) => ({ ...record, index }));
  }

  async function feedPage(feedID, page = 1) {
    const feed = FEEDS[String(feedID || "").toLowerCase()];
    if (!feed) return { items: [], hasMore: false };
    const current = Math.max(1, Number(page) || 1);
    const feedKey = String(feedID).toLowerCase();
    let token = "";
    if (current > 1) {
      token = feedTokens.get(`${feedKey}:${current}`);
      if (token === undefined) {
        let walkToken = "";
        for (let step = 1; step < current; step += 1) {
          const walked = await feedRecords(feed.category, walkToken);
          walkToken = walked.next;
          feedTokens.set(`${feedKey}:${step + 1}`, walkToken);
          if (!walkToken) return { items: [], hasMore: false };
        }
        token = walkToken;
      }
      if (!token) return { items: [], hasMore: false };
    }
    const result = await feedRecords(feed.category, token);
    feedTokens.set(`${feedKey}:${current + 1}`, result.next);
    const items = withoutRepeats(`feed:${feedKey}`, current, await itemsFromRecords(result.records));
    return { items, hasMore: Boolean(result.next) };
  }

  async function catalogueTitles() {
    if (catalogueCache && Date.now() - catalogueCache.at < META_TTL_MS) return catalogueCache.titles;
    const titles = [];
    for (const category of CATALOG_CATEGORIES) {
      let continuation = {};
      for (let round = 0; round < 4; round += 1) {
        const data = await api({
          action: "query",
          list: "categorymembers",
          cmtitle: `Category:${category}`,
          cmnamespace: "0",
          cmtype: "page",
          cmlimit: "500",
          ...continuation,
        });
        for (const row of (data.query && data.query.categorymembers) || []) titles.push(normalizeTitle(row.title));
        if (!data.continue) break;
        continuation = Object.fromEntries(Object.entries(data.continue));
      }
    }
    const unique = [...new Set(titles)].filter((title) => title && !HIDDEN_TITLES.has(title) && !NO_TEXT_TITLES.has(title) && !foreignTitle(title) && !ADULT_WORD.test(title));
    catalogueCache = { at: Date.now(), titles: unique };
    return unique;
  }

  function searchKey(value) {
    return String(value || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  }

  async function searchResults(query, page = 1) {
    const text = String(query || "").trim().slice(0, 200);
    if (!text) return feedPage("light-novels", page);
    const current = Math.max(1, Number(page) || 1);
    const tokens = searchKey(text).split(" ").filter(Boolean);
    if (!tokens.length) return { items: [], hasMore: false };
    const phrase = tokens.join(" ");
    const matches = (await catalogueTitles())
      .map((title) => ({ title, key: searchKey(title) }))
      .filter((row) => tokens.every((token) => row.key.includes(token)))
      .sort((a, b) => (a.key.startsWith(phrase) ? 0 : 1) - (b.key.startsWith(phrase) ? 0 : 1) || naturalCompare(a.title, b.title));
    const slice = matches.slice((current - 1) * SEARCH_PAGE_SIZE, current * SEARCH_PAGE_SIZE);
    const records = slice.length ? await lookupPages(slice.map((row) => row.title)) : [];
    const order = new Map(slice.map((row, index) => [row.title, index]));
    const items = await itemsFromRecords(records.map((record) => ({ ...record, index: order.get(record.title) ?? 0 })));
    return { items, hasMore: matches.length > current * SEARCH_PAGE_SIZE };
  }

  async function extractDetails(id) {
    const page = await resolveProject(titleFromID(id, "project"));
    const href = pageURL(page.title);
    const author = parseAuthor(page.wikitext);
    const description = [parseDescription(page.wikitext), "Fan translation hosted on Baka-Tsuki."].filter(Boolean).join(" \u2014 ");
    return {
      id: href,
      href,
      url: href,
      title: page.title,
      description,
      image: absoluteImage(page.image),
      author,
      authors: author ? [author] : [],
      genres: genresFrom(page.categories),
      status: projectStatus(page.categories),
      language: "en",
    };
  }

  async function extractChapters(id) {
    const page = await resolveProject(titleFromID(id, "project"));
    const root = page.title;
    const entries = orderedChapters(root, await listSubpages(root), page.wikitext);
    if (!entries.length) throw new Error("Baka-Tsuki project has no readable chapters on the site.");
    return entries.map((entry, index) => {
      const href = pageURL(entry.title);
      return { id: href, href, url: href, number: index + 1, title: remainderOf(root, entry.title), language: "en" };
    });
  }

  // The project a chapter belongs to: the longest "<Project>:" prefix that is a catalogue project.
  async function owningProject(title) {
    const candidates = [];
    for (let index = title.indexOf(":"); index > 0 && candidates.length < 4; index = title.indexOf(":", index + 1)) {
      candidates.push(normalizeTitle(title.slice(0, index)));
    }
    if (!candidates.length) throw new Error("Baka-Tsuki chapter identifier has no project.");
    const pages = await lookupPages(candidates);
    const owner = pages.filter((page) => !page.missing && page.ns === 0 && page.title === page.requested && page.categories.some((name) => CATALOG_CATEGORIES.includes(name))).pop();
    if (!owner) throw new Error("Baka-Tsuki chapter does not belong to a catalogue project.");
    return resolveProject(owner.title);
  }

  async function extractText(id) {
    const title = titleFromID(id, "chapter");
    const owner = await owningProject(title);
    const root = owner.title;
    if (!title.startsWith(`${root}:`)) throw new Error("Baka-Tsuki chapter does not belong to the requested project.");
    const name = remainderOf(root, title);
    if (!isTextChapterName(name) || ADULT_WORD.test(name)) throw new Error("Baka-Tsuki page is not a readable chapter.");
    const data = await api({
      action: "parse",
      page: title,
      prop: "text|categories",
      redirects: "1",
      disableeditsection: "1",
      disablelimitreport: "1",
      disabletoc: "1",
    }, { maxBytesHint: 12 * 1024 * 1024 });
    const parsed = data.parse;
    if (!parsed || typeof parsed.text !== "string") throw new Error("Baka-Tsuki chapter text was unavailable.");
    const parsedTitle = normalizeTitle(parsed.title);
    if (!parsedTitle.startsWith(`${root}:`)) throw new Error("Baka-Tsuki chapter does not belong to the requested project.");
    const categories = (parsed.categories || []).map(categoryName);
    if (categories.some(adultCategory) || categories.some((category) => STATUS_BLOCKED.test(category))) {
      throw new Error("Baka-Tsuki chapter is not available in this module (adult/sexual material is excluded).");
    }
    if (parsed.text.length > MAX_TEXT_BYTES * 2) throw new Error("Baka-Tsuki chapter exceeds the app size limit.");
    const content = htmlToText(parsed.text);
    if (content.length < 200) throw new Error("Baka-Tsuki chapter text was empty.");
    if (!looksEnglish(content)) throw new Error("Baka-Tsuki chapter is not in English.");
    if ((content.match(STRONG_TERMS) || []).length >= 3) {
      throw new Error("Baka-Tsuki chapter is not available in this module (adult/sexual material is excluded).");
    }
    if (new TextEncoder().encode(content).byteLength > MAX_TEXT_BYTES) throw new Error("Baka-Tsuki chapter exceeds the app size limit.");
    return { title: remainderOf(root, parsedTitle), content };
  }

  async function discoveryHome() {
    const sections = [];
    for (const feedID of HOME_FEEDS) {
      const result = await feedPage(feedID, 1);
      if (result.items.length) sections.push({ id: feedID, title: FEEDS[feedID].title, items: result.items });
    }
    return { sections };
  }

  async function discoveryFeed(feedID, page = 1) {
    return feedPage(feedID, page);
  }

  const handlers = { searchResults, extractDetails, extractChapters, extractText, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
