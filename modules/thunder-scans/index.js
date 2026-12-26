"use strict";

// Thunder Scans (English scanlation reader) - MangaThemesia / MangaStream WordPress theme.
// Site-specific values are the constants directly below; the parsing further
// down is shared, unchanged, between the modules built on this theme variant.
(() => {
  const NAME = "Thunder Scans";
  const BASE_URL = "https://en-thunderscans.com";
  const HOST_PATTERN = "(?:www\\.)?en-thunderscans\\.com";
  const SERIES_PREFIX = "comics";
  const LISTING_URL = `${BASE_URL}/${SERIES_PREFIX}/`;
  // Single path segments that are site pages, never chapters.
  const NON_CHAPTER_SEGMENTS = new Set([
    SERIES_PREFIX, "manga", "comics", "genres", "page", "wp-content", "wp-json", "wp-admin", "feed", "tag", "author", "category",
    "bookmark", "contact", "login", "register", "about", "dmca", "coins", "shop",
  ]);
  const DEFAULT_HEADERS = {
    Accept: "text/html,application/xhtml+xml",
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
  const VERDICT_TTL = 6 * 60 * 60 * 1000;
  const MAX_UNKNOWN_LOOKUPS = 5;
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
      ndash: "\u2013", mdash: "\u2014", ldquo: "\u201c", rdquo: "\u201d", eacute: "\u00e9", plus: "+",
    };
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_, decimal) => String.fromCodePoint(parseInt(decimal, 10)))
      .replace(/&([a-z]+);/gi, (match, name) => named[name.toLowerCase()] || match);
  }

  function stripHTML(value) {
    return decodeEntities(
      String(value || "")
        .replace(/<!--[\s\S]*?-->/g, " ")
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
    return typeof response.body === "string" ? response.body : "";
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

  async function fetchDirect(url) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${NAME} requires the fetchv2 bridge.`);
    const cached = getCache.get(url);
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
          maxBytesHint: 8 * 1024 * 1024,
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
      if (response.bodyDropped) throw new Error(`${NAME} response was dropped: ${response.dropReason || "size policy"}.`);
      const body = await responseText(response);
      if (!body) {
        lastError = new Error(`${NAME} returned an empty response.`);
        continue;
      }
      assertNotChallenge(body);
      if (getCache.size >= 16) getCache.delete(getCache.keys().next().value);
      getCache.set(url, { at: Date.now(), body });
      return body;
    }
    throw lastError || new Error(`${NAME} request failed.`);
  }

  // Strict RFC 3986: characters outside the unreserved/reserved sets are
  // percent-encoded; existing %XX escapes are kept, a stray % becomes %25.
  function encodeStrict(value) {
    return String(value)
      .replace(/%(?![0-9A-Fa-f]{2})/g, "%25")
      .replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/gu, (character) => encodeURIComponent(character));
  }

  function queryValue(value) {
    return encodeURIComponent(String(value)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  // Only images on the site's own host are used.
  function ownHostImage(value) {
    const url = decodeEntities(String(value || "").trim()).replace(/^(?:http:)?\/\//i, "https://");
    return new RegExp(`^https://${HOST_PATTERN}/`, "i").test(url) ? encodeStrict(url) : "";
  }

  function normalizedSeriesURL(value) {
    const match = String(value || "").trim()
      .match(new RegExp(`^(?:https://${HOST_PATTERN})?/${SERIES_PREFIX}/([a-z0-9][a-z0-9._%-]*)/?(?:[?#].*)?$`, "i"));
    if (match) return `${BASE_URL}/${SERIES_PREFIX}/${match[1].toLowerCase()}/`;
    throw new Error(`Invalid ${NAME} series identifier.`);
  }

  function normalizedChapterURL(value) {
    const match = String(value || "").trim()
      .match(new RegExp(`^(?:https://${HOST_PATTERN})?/([a-z0-9][a-z0-9._%-]*)/?(?:[?#].*)?$`, "i"));
    const slug = match ? match[1].toLowerCase() : "";
    if (slug && !NON_CHAPTER_SEGMENTS.has(slug) && !/\.(?:php|xml|txt|json)$/.test(slug)) return `${BASE_URL}/${slug}/`;
    throw new Error(`Invalid ${NAME} chapter identifier.`);
  }

  function slugOf(seriesURL) {
    return (String(seriesURL).match(new RegExp(`/${SERIES_PREFIX}/([^/?#]+)`)) || [])[1] || "";
  }

  function chapterNumber(title) {
    const match = String(title || "").match(/(?:chapter|episode|ch\.?|ep\.?)\s*([0-9]+(?:\.[0-9]+)?)/i);
    return match ? Number(match[1]) : null;
  }

  const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
  function parseDate(value) {
    const match = String(value || "").trim().toLowerCase().match(/^([a-z]+)\s+(\d{1,2}),?\s+(\d{4})$/);
    const month = match ? MONTHS.indexOf(match[1]) + 1 : 0;
    return month ? `${match[3]}-${String(month).padStart(2, "0")}-${match[2].padStart(2, "0")}` : null;
  }

  // --- content gate -----------------------------------------------------------
  // Adult / sexualised titles are excluded everywhere (search, feeds, details,
  // chapters, images). Listing cards carry no genres, so:
  //  * the module ships a reviewed snapshot built from the site's own genre and
  //    type filters. Listings hide BLOCKED titles (adult genres, or genres/type
  //    that could not be read) and show SAFE ones;
  //  * a title in neither list (added since) is checked on its own page and
  //    listed only if its genres and type are readable and allowed; at most
  //    MAX_UNKNOWN_LOOKUPS per call, the rest are hidden;
  //  * details, chapters and images always check the live title page.
  // Every step fails closed.
  const BLOCKED_GENRES = [
    "adult", "mature", "smut", "ecchi", "erotic", "erotica", "hentai", "pornographic", "r-18", "r18", "nsfw", "yaoi", "yuri",
    "shojo ai", "shonen ai", "shoujo ai", "shounen ai", "boys love", "girls love", "lemon", "lolicon", "loli", "shotacon", "shota",
    "doujinshi", "sexual", "sexual violence", "incest", "harem", "reverse harem", "gore", "suggestive", "sexy", "nudity", "18+", "+18", "bl", "gl",
  ];
  const ADULT_NAME_PATTERN = /adult|mature|smut|ecchi|erotic|hentai|porn|r-?1[89]|nsfw|sexual|yaoi|yuri|shou?jo.?ai|shou?nen.?ai|boys.?love|girls.?love|lemon|loli|shota|incest|doujin|harem|suggestive|sexy|nudit|\bhot\b|\bgore\b|\b1[89]\s*\+|\+\s*1[89]/i;
  const ADULT_TITLE_PATTERN = /hentai|porn|\bsex(?:y|ual)?\b|erotic|\bnsfw\b|\br-?1[89]\b|\becchi\b|lolicon|shotacon|\bloli\b|\bshota\b|\b1[89]\s*\+/i;
  const ADULT_DESCRIPTION_PATTERN = /(?:mature|adult|explicit|sexual)\s+content|for\s+(?:adults?|mature\s+(?:readers|audiences))\s+only|\br-?1[89]\b|\b1[89]\s*\+|\+\s*1[89]\b|\bsmut\b|\bhentai\b|\bnsfw\b/i;
  const ALLOWED_TYPES = new Set(["manga", "manhwa", "manhua", "comic", "comics", "webtoon"]);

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

  function verdictFor(details) {
    const genres = details.genres.filter(Boolean);
    if (!genres.length) return { ok: false, reason: "its genres could not be read" };
    const hit = genres.find((genre) => BLOCKED_GENRE_SET.has(normalizeName(genre)) || ADULT_NAME_PATTERN.test(normalizeName(genre)));
    if (hit) return { ok: false, reason: `it is tagged "${hit}"` };
    if (!ALLOWED_TYPES.has(normalizeName(details.type))) return { ok: false, reason: `its type "${details.type || "unknown"}" is not a readable comic type` };
    if (/\bnovel\]?$/i.test(details.title)) return { ok: false, reason: "it is a novel" };
    if (ADULT_TITLE_PATTERN.test(normalizeName(details.title))) return { ok: false, reason: "its title is adult-themed" };
    if (ADULT_DESCRIPTION_PATTERN.test(details.description.normalize("NFKC"))) return { ok: false, reason: "its description flags adult content" };
    return { ok: true, reason: "" };
  }

  function refuse(verdict) {
    return new Error(`${NAME} title is not available in this module (excluded: ${verdict.reason}).`);
  }

  function cachedVerdict(slug) {
    const entry = verdicts.get(slug);
    return entry && Date.now() - entry.at < VERDICT_TTL ? entry.verdict : null;
  }

  // Reviewed snapshot (2026-12-26).
  const SNAPSHOT_BLOCKED = new Set(`
30-years-have-passed-since-the-prologue-novel
a-29-year-old-bachelor-transported-to-a-new-world-to-live-freely-at-least-he-wanted-to
a-barbarians-adventure-in-a-fantasy-world-novel
a-former-pastors-guide-to-surviving-another-world
a-former-pastors-guide-to-surviving-another-world-novel
a-single-aristocrat-enjoys-a-different-world-the-graceful-life-of-a-man-who-never-gets-married
a-true-doctor
administrator-kang-jin-lee
adventurer-life-after-defeating-the-final-boss-beautiful-girls-with-complicated-circumstances-become-extremely-attached-to-me-in-the-starting-town
an-insincere-idols-blank-slate
around-forty
blood-breaker
boundary-labyrinth-and-the-foreign-magician
chronicles-of-an-aristocrat-reborn-in-another-world
copy-skills-with-affinity-novel
defiance-of-the-fall
devouring-the-nine-heavens
dragon-rearing-scales-against-the-sky
dungeon-delicacies-for-my-favorite-idol
en-travesti-i-became-a-fake-prince
f-class-destiny-hunter
farmer-of-spirits
fun-territory-defense-by-the-optimistic-lord
gambling-1945
got-a-gallery-in-the-wild
green-skin
happy-harem-making-with-the-mightiest-orc
hellmode-gamer-who-likes-to-speedrun-becomes-peerless-in-a-parallel-world-with-obsolete-setting
hells-judgment
hold-on
how-much-are-you-worth
how-to-survive-in-the-horror-novel-i-wrote
hunter-academys-strongest-battle-god
i-an-ordinary-guy-with-no-redeeming-qualities-risked-my-life-to-save-beautiful-twin-sisters-only-to-make-the-secretly-yandere-duo-fall-madly-in-love-with-me
i-became-the-youngest-member-of-top-idol
i-became-unrivaled-by-converting-10000-skills-into-a-top-tier-skill
i-died-protecting-my-comrades-and-was-reborn-twenty-years-later-in-the-same-world
i-get-stronger-just-by-lying-down-while-my-apprentice-cultivates
i-got-married-to-the-girl-i-hate-most-in-class
i-have-an-sss-rank-trait-but-i-want-a-normal-life
i-married-the-dragon-i-killed
i-may-be-cursed-but-the-legendary-saint-is-on-my-side
i-may-just-be-a-mob-character-but-ill-aim-to-be-the-strongest-reincarnated-into-a-game-world-i-strive-for-power-on-my-terms
i-reincarnated-as-a-farmer-with-the-weakest-class
i-reincarnated-as-a-minor-villain-mob-and-somehow-became-famous
i-the-invincible-villain-master-with-my-apprentices-colored
i-was-thrown-into-an-unfamiliar-manga
i-was-trapped-in-a-dungeon-for-25-years-and-became-a-legendary-suspicious-person-when-rescued
if-i-dont-die-soon-i-will-rule-the-demon-realm
im-quitting-everything-and-selling-cola
isekai-nidome-no-ossan-dou-kangaete-mo-koukousei-yuusha-yori-tsuyoi
it-seems-the-production-skill-acquired-in-another-world-is-the-strongest
jack-of-all-trades-party-of-none
kaya-chan-isnt-scary
legend-of-star-general
love-magic-academy-who-cares-about-the-heroine-and-villainess-i-want-to-be-the-strongest-in-this-otome-game-world
lumberjack
lv999-villager
magical-%e2%98%85-explorer-reborn-as-a-side-character-in-a-fantasy-dating-sim
master-of-ancient-divine-weapons
movies-are-real
murim-psychopath-novel
my-basic-attacks-can-steal-everything
my-brother-and-his-gift
my-cards-can-be-infinitely-enhanced
my-furry-harem-is-after-me
my-gift-lvl-9999-unlimited-gacha
my-noble-family-is-headed-for-ruin-so-i-may-as-well-study-magic-in-my-free-time
my-yandere-girlfriend-lurks-in-the-dungeon-and-kills-me-over-and-over-again
noble-reincarnation-blessed-with-the-strongest-power-from-birth
one-skeleton-per-second-i-unleashed-an-undead-calamity-during-the-college-entrance-exam
ore-yuusha-janai-desu-kara
prosecutor-who-doesnt-know-the-law
reborn-after-the-eight-empresses-betrayed-me-now-ill-make-them-regret-it
regressing-and-becoming-a-farming-tycoon-in-america
reincarnated-as-a-green-slime-ill-turn-the-whole-world-green
reincarnated-as-an-aristocrat-with
return-of-the-mount-hua-sect-novel
roll-over-and-die-i-will-fight-for-an-ordinary-life-with-my-love-and-cursed-sword
saving-the-doomed-idols-with-my-touch
shangri-la-frontier
skill-lender
solo-swordmaster
someday-will-i-be-the-greatest-alchemist
star-of-the-falling-blossoms
strange-invasion-i-took-over-the-god-of-death-and-counterattacked-to-become-the-king
superstar-from-age-0
surviving-in-an-rpg-maker-horror-game
tale-of-the-floating-sages
the-beloved-daughter-of-a-crime-family-was-reincarnated-as-the-daughter-of-a-gangster-in-an-otome-game
the-breakers
the-captive-hero-the-discarded-gladiator-slave-rises-in-the-enemy-nation
the-cold-blooded-warrior
the-creation-alchemist-enjoys-freedom-if-i-am-exiled-from-my-hometown-i-can-make-magic-items-with-transcendent-effects-at-the-knees-of-the-demon-lord
the-demon-king-levels-up
the-demon-queen-forced-me-to-make-a-wish
the-demonic-warrior
the-efficiency-freaks-guide-to-another-world-im-aiming-for-the-fastest-clear-but-i-have-to-raise-the-heroines-affection-to-progress
the-eldest-son-of-a-poor-familys-rise-as-the-wizard-king
the-end-of-the-world-the-emperor-banner-invites-all-female-disciples-to-take-their-seats
the-eternal-supreme
the-fairly-peaceful-daily-life-of-a-supporting-sword-saint-occasional-adventures-and-heroic-tales
the-former-hero-wants-to-live-peacefully
the-glitched-utopia
the-great-mage-of-the-heros-party-reincarnates
the-great-villain-senior-brother-and-all-of-his-yandere-junior-sisters
the-half-blood-orc-in-the-blended-world
the-life-of-a-returning-officer
the-lowest-ranked-hero-has-returned
the-maxed-out-player
the-mechanic
the-most-handsome-man-becomes-a-skeleton
the-narrow-eyed-villain-of-the-demon-academy
the-old-man-vows-revenge-against-his-demon-wife
the-pop-who-used-to-be-the-hero-started-a-slow-life-as-a-blacksmith
the-regressed-extra-becomes-a-genius
the-ruler-of-darkness
the-save-of-the-black-knights-is-recruited-by-the-white-adventures-guild-as-an-s-ranked-adventurer
the-strongest-assassin-gets-transferred-to-another-world-with-his-whole-class
the-strongest-dungeon-streamer-suddenly-transported-back-to-the-world-of-10-years-ago-im-starting-over-from-scratch
the-support-ate-it-all
the-supreme-demon-swordmaster
the-ten-thousandth-rebirth
the-trainer-lives-surrounded-by-monsters-abandoned-by-the-hero-party-he-became-the-strongest-after-meeting-with-a-legendary-monster
the-unrivaled-strongest-tamer
the-unwanted-immortal-adventurer
the-useless-skill-auto-mode-has-been-awakened-huh-guilds-scout-didnt-you-say-i-wasnt-needed-anymore
the-white-mage-who-was-banished-from-the-heros-party-is-picked-up-by-an-s-rank-adventurer-this-white-mage-is-too-out-of-the-ordinary
the-worlds-fastest-level-up
the-wrong-way-to-use-healing-magic
this-killer-is-a-son-in-law
this-lifes-universal-superstar
thriller-game
top-tier-providence-secretly-cultivate-for-a-thousand-years
tsuihou-no-kenja-sekai-wo-shiru-osanajimi-yuusha-no-atsuryoku-kara-nigete-jiyuu-ni-natta-ore
two-realms-i-have-an-ancient-martial-arts-world
wise-man-is-summoned-to-another-world-the-strongest-items-were-those-less-desired-in-inventory
yuusha-dairi-nandakedo-mou-nakama-nante-iranai
zombie-papa
`.trim().split("\n"));

  const SNAPSHOT_SAFE = new Set(`
%e2%98%85the-ultimate-tank-returns%e2%98%85-dominating-with-10000x-attack-speed
0086250808-catastrophic-priest
0086250808-doomsday-for-all-me-virus-monarch
0086250808-i-got-the-weakest-class-dragon-tamer
0086250808-i-have-hundreds-of-millions-of-years-of-cultivation
0086250808-i-really-dont-want-to-learn-forbidden-spells
0086250808-i-use-my-muscles-to-dominate-the-world-of-cultivating-immortals
0086250808-my-damage-is-a-little-bit-higher-by-a-billion-points
0086250808-return-of-the-martial-arts-genius
0086250808-sorry-my-skills-are-automatically-maxed-out
0086250808-start-by-signing-in-and-obtaining-the-ancient-divine-body
0086250808-starting-as-the-black-dragon-boss-i-am-invincible
0086250808-the-betrayal-of-shadow
100-million-years-later-the-ultimate-weapons-return
10000-fold-amplification-all-my-skills-are-forbidden-spells
10000-ways-to-eliminate-players
13th-generation-flying-dragon-of-the-demonic-sect
187506
20000-years-of-physical-cultivation
30-years-have-passed-since-the-prologue
4403-i-reincarnated-as-a-monster-in-a-game-world-and-picked-up-the-heroine-who-was-my-oshi-in-my-previous-life
44th-period-survival-class
45-year-old-middle-aged-man-caught-up-in-a-summoning-to-another-world
60-frames-my-own-time
a-barbarians-adventure-in-a-fantasy-world
a-dragon-lives-in-kunlun
a-former-salaryman-becomes-the-strongest-in-another-world-with-a-physical-only-build
a-hero-who-is-good-at-everything
a-horde-of-zombies
a-journey-through-another-world-raising-kids-while-adventuring
a-leisurely-journey-through-another-world-in-a-camper-van
a-mountain-of-corpses-a-sea-of-blood
a-night-at-the-crossroads
a-paladin-in-a-dark-fantasy-world
a-politician-who-sees-the-future
a-private-debt
a-regressors-tale-of-cultivation
a-tiny-reincarnators-cozy-life-in-the-fluffy-forest
a-wimps-strategy-guide-to-conquer-the-tower
a-witch-of-dawn
absolute-domination-at-level-0-with-my-analysis-skill
absolute-necromancer-ascension-through-skeleton-clone
academic-supremacy-academy-the-f-rank-supply-officer-reincarnates-as-the-strongest-legendary-mage
accidentally-summoned-to-another-world-ill-live-a-peaceful-slow-life-with-the-goddesss-blessing
admission-is-a-waste-of-time
after-being-expelled-i-awakened-a-barrier-skill-and-became-unmatched
after-millions-of-years-i-woke-up-to-be-a-god
after-my-soul-returned-to-earth-i-was-once-again-invincible-among-all-the-heavens
after-severing-our-ties-all-my-summons-became-dark-creatures
aiming-for-maximal-volume-in-the-apocalypse
akuyaku-kizoku-ga-hirakinaotte-hametsu-furagu-o-jitsuryoku-de-hataki-otteitara-itsunomanika-hirointachi-kara-eiyuushi-sareru-you-ni-natta-ken
aldos-reincarnation-in-another-world
alice
all-hail-the-sect-leader
all-my-summons-have-sss-level-talents
all-rounder
all-the-aces-are-obsessed-with-me
an-art-student-who-lives-twice
an-equation-without-wrong-answers
animagami
annihilation-of-the-heavenly-way
another-world-territory-reform-starting-public-works-with-earth-magic
apocalypse-bringer-mynoghra-world-conquest-begins-with-the-civilization-of-ruin
apocalypse-of-the-heavenly-demon
apocalypse-sword-god
apollo-savings-bank
arcadia-starting-my-virtual-world-conquest-three-years-after-the-servers-were-launched
arcane-guardian-of-ryugen
aristocrats-revenge
arm-of-the-abomination
artisans-street
assassin-x-dragon
assistant-manager-kim-hates-idols
asura
awakening-drill-punch-man
bad-business
bari-the-thunder-that-awoke-the-stars
battle-through-the-heavens
beast-saga
becoming-a-cheat-level-skill-thief
becoming-a-god-in-the-binary-world
becoming-the-swordmaster-rank-young-lord-of-the-sichuan-tang-family
behind-the-battle-of-the-hero-and-the-demon-king
bill
bite-tear-and-deceive
black-fox-sword-master-of-mount-kunlun
black-friday
black-haze
black-yet-pure-white
blade-of-purification-the-strongest-swordsman-who-pierces-the-darkness
blade-of-sin
blind-obedience
blood-hand-light-and-darkness
blood-rain-zero
blue-lock
boss-beating
bullet-blade
bushinden-from-sacrifice-to-martial-god
calamity-leveling
campfire-friends
can-even-a-mob-highschooler-like-me-be-a-normie-if-i-become-an-adventurer
cartel
cast-as-the-murderer
cataclysm-hunter-i-have-an-xp-system
cerberus
chairman-who-wants-to-live-a-life-of-leisure
chronicles-of-demon-slaying-cultivation
chronicles-of-exorcism-world-arc
chronicles-of-the-blood-demon
chronicles-of-the-lazy-sovereign
chrono-labyrinth
city-of-sin
class-advancement-era-i-brought-the-underworld-to-earth
cleaning-up-the-great-labyrinth-the-dungeon-cleaner-uncle-is-so-strong-he-goes-viral-without-even-realizing-it
colorist
concept-grasping-magic-genius
conquering-dungeons-with-copy-paste
control-zone-management-department
copy-skills-with-affinity
criminal-transfer-student
crowd
curse-of-the-vengeful-tongue
cyberpunk-chivalry
cycle
d-minus-one-day-earlier
dad-is-the-strongest-monster-slayer-in-history
damn-necromancer
dancer
dangerous-duo-the-gyaru-summoner-stoic-swordsman
dao-of-the-bizarre-immortal
dark-and-light-martial-emperor
death-god
defense-breaker
defying-expectations-with-gravity-magic-to-be-unparalleled
demon-lord-city-the-empty-throne-and-the-seven-false-kings
demon-under-temporary-protection
demonic-emperor
demonification-origin-of-the-returner
detectives-demon-record
dictionary-of-the-evil-eating-demon
did-someone-force-you-to-become-the-heavenly-demon
directed-by-the-demon-king-starring-the-hero
disciple-of-the-three-kings
district-12
divine-beasts-city
divine-eyed-licht-the-strongest-blind-avenger
divine-ring-descends-the-strongest-otherworld
doctor-go-to-joseon
dog-eat-dog
dominating-with-1-hp
dominating-with-the-price-collapse-system
dont-call-me-a-devil
dont-mess-with-senior-brother
doomsday-arrival-evolution-into-the-crimson-king
doomsday-weapon
dr-shin-seonhan-the-doctor-who-sees-the-future
dragons-awakening
dream-beast-hunter
dukedoms-legendary-prodigy
dungeon-games-the-ex-corporate-slave-dominates-with-the-ultimate-job-trickster
eldest-senior-lee-huis-second-chance-in-life
eldmia-ega-the-reincarnated-avenger
emperor-of-sichuan
endless-joy-in-a-small-world
enough-to-make-a-ghost-weep
erica-when-a-friend-is-obsessed-with-me
error-d-echo
even-a-space-marine-gets-a-status-window
even-if-my-only-strength-is-water-magic-having-modern-knowledge-should-be-sufficient-right
everything-is-easy-for-the-regressed-anesthesiologist
ex-assassin-who-killed-the-hero-jobless-middle-aged-man-starting-a-new-life
exciting-island
expelled-hero-is-too-strong
explorer-ilias-is-shy-the-strongest-loner-boy-wants-to-keep-going-solo-behind-his-most-fearsome-mask
face-genius-0-year-old-top-star
famous-buckwheat-soba-in-another-world
fantasy-induction-center
fantasy-star-producer
fastest-evolution-of-the-unrivaled-slime
fate-reroll-toppler-of-kings
father-of-three-overpowered-children
feasting-lord-in-another-world
fight-delivery
fight-me-one-round
fighting-app
fighting-is-just-too-easy
fighting-ward
firefighter
fluffy-and-otherworldly-adventure-meals
fluffy-chubby-and-drifting-life-in-another-world
fog-land
for-the-musical-genius
for-the-strongest-dungeon
forget-about-the-succession-im-here-to-heal
forget-the-textbooks-ive-got-a-prophecy
fraudulent-admission
free-lancer
free-life-of-a-leisurely-otherworldly-person-im-not-a-hero-so-ill-do-whatever-i-want
from-a-million-view-fitness-youtuber-to-a-powerless-nobody-in-a-webtoon
from-child-actor-to-global-superstar
from-rural-instructor-to-sword-saint
full-time-awakening
full-time-hunter-i-hunt-the-world
gaek
game-invasion-i-awakened-two-talents-at-the-start
game-master-ceo-trapped-in-a-vr-world
gang-of-school
genius-hitter-hits-fastball
genius-mage-who-uses-fists
get-some-honey-by-copying-skills
girl-x-salvation-agency
global-awakening-im-a-necromancer-and-i-alone-am-a-disaster
global-awakening-the-synthesis-master-starts-with-an-undead-army
global-beast-taming-awakening-an-sss-level-talent-at-the-start
global-class-awakening-im-invincible-as-the-shadow-monarch
global-class-awakening-the-mage-kings-skills-gain-infinite-upgrades
global-game-i-can-amplify-everything-by-a-hundred-times
global-job-change-starting-with-the-hidden-class-necromancer-lord
global-martial-arts
goblin-corporation
god-of-blackfield
god-of-killers
god-of-the-infected
goddess-of-abundance-and-the-genius-rogue-apostle
godly-skills-that-were-once-useless-and-become-outmatched
gods-cuisine
gokufuri-kyohi-shite-tesaguri-start-tokka-shinai-healer-nakama-to-wakarete-tabi-ni-deru
got-dropped-into-a-ghost-story-still-gotta-work
gray-ash-the-dismissed-knight-begins-anew-in-the-dungeon-city
graykeiths-records-of-netherworld-translation
greet-the-sect-leader
growth-type-superhero
guilty-axe
ha-buk-paengs-youngest-son
half-blood
handsomely-monstrous
healing-agency
healing-at-the-academy-convenience-store
healing-life-with-deubly
heart-pounding-cute-poem
heavenly-demon-tavern
heavenly-moon
hell-craft
hell-login
hello-griffin-the-fluffy-tit
help-princess-deokhye
hero-killer
hero-of-darkness
hidden-house-in-the-apocalypse
hiding-a-logistics-center-in-the-apocalypse
high-martial-world-one-hand-to-overwhelm-three-thousand-emperors
high-school-baseball-tycoon
high-school-conquest-war-with-the-bullies
high-school-musical-genius-is-paganini-reincarnated
holy-money
honestly-this-13th-regression-is-getting-tough
housekeeping
how-a-cyberpunk-fixer-survives
how-to-live-as-a-civil-servant-in-murim
how-to-live-as-a-demon-beast-hunter
how-to-live-as-a-tyrants-spoiled-brat
how-to-live-as-a-villain
how-to-live-as-a-wandering-knight
how-to-live-as-an-illegal-healer
how-to-live-as-the-vampire-lord
how-to-retire-as-a-disaster-necromancer
how-to-survive-in-a-ruined-world-as-a-grade-4-human
how-to-survive-restructuring
howling
hua-tuo-the-surgeon
human-table
humanity-these-days-is-underestimating-the-demon-king
i-aim-for-a-relaxed-life-in-another-world-with-the-fluffies
i-alone-am-an-ex-class-summoner
i-alone-am-the-true-chaebol
i-alone-break-the-equipment-level-cap-rise-of-the-weakest
i-am-the-5-year-old-spy-who-kidnapped-the-villain
i-am-the-demon-king-pig-goblin-the-boy-despised-as-a-pig-goblin-becomes-a-demon-king-in-the-vrmmo-iancams-and-aims-to-become-the-strongest-player
i-am-the-fifth-son-of-a-count-but-i-married-into-a-ducal-family-and-became-a-duke
i-am-unbeatable
i-am-with-the-music-immortals
i-became-a-doting-father
i-became-a-genius-at-the-academy-in-a-world-where-magic-reigns-supreme
i-became-a-hatchling-one-day
i-became-a-married-man-in-another-world
i-became-a-transcendent-class-hunter-with-100000x-experience
i-became-a-wizard-in-a-medieval-fantasy-world
i-became-an-evolving-space-monster
i-became-an-s-rank-hunter-with-the-demon-lord-app
i-became-strongest-in-the-world-by-summoning-heroes-with-my-exclusive-gatcha
i-became-the-berserker-of-the-world-i-created
i-became-the-genius-bastard-of-a-noble-dark-clan
i-became-the-master-of-the-weakest-demon-king
i-became-the-owner-of-a-poor-estate
i-became-the-rogue-first-prince
i-became-the-scoundrel-of-the-cheon-clan
i-became-the-supreme-martial-god-through-dream-reincarnation
i-became-the-undead-god-of-necromancy
i-became-the-villain-the-hero-is-obsessed-with
i-became-the-war-gods-successor
i-became-the-youngest-martial-god-level-warrior
i-become-the-youngest-disciple-of-the-martial-arts-leader
i-can-level-up-fast-with-my-divine-skill
i-can-raise-skeletons
i-can-steal-boss-skills-and-talents
i-can-stop-anything-with-my-broken-skill
i-cant-pay-off-my-holy-sword-loan
i-desperately-avoided-the-partys-annihilation-ending-but-they-became-yandere
i-died-999999-times-infinite-level-up-with-invulnerability-skills
i-dont-know-fantasy-but-im-apparently-overpowered
i-gained-power-in-a-post-apocalyptic-world-and-became-unrivaled-in-the-real-world
i-gave-up-being-stronger
i-got-a-new-skill-every-time-i-was-exiled-and-after-100-different-worlds-i-was-unmatched
i-got-reincarnated-but-my-only-ally-is-a-little-girl-with-cheat-powers
i-got-the-weakest-class-but-i-rule-the-scourge
i-kidnapped-the-youngest-daughter-of-the-sichuan-tang-clan
i-m-an-evil-god-xxa
i-offered-cup-noodles-to-the-gods
i-owe-billions-in-debt-so-i-was-forced-to-work-for-an-evil-god
i-picked-a-hammer-to-save-the-world
i-picked-up-a-grimoire-and-became-a-wizard
i-possess-unique-insight-in-the-divine-and-uncanny-world
i-quit-my-job-because-i-was-too-busy-being-a-genius-court-wizard
i-quit-the-heros-party
i-regressed-but-the-worid-didnt-faii-apart
i-reincarnated-as-a-villainous-noble-who-died-in-the-mid-game-so-i-used-the-useless-skill-tame-to-become-the-strongest
i-reincarnated-as-an-sss-ranked-goblin
i-retired-to-the-countryside-but-big-shots-wont-leave-me-alone
i-robbed-the-storehouse-of-the-god
i-shall-seal-the-heavens
i-start-with-13-hidden-traits
i-started-taking-care-of-little-divine-beasts-a-fluffy-slow-life-in-the-world-tree-forest
i-survive-through-the-game-by-controlling-all-monster-intelligence
i-the-creator-of-evil-gods
i-took-over-the-system-players
i-turn-skills-into-broken-ones-with-a-single-word
i-use-a-top-tier-system-to-reshape-the-world
i-want-to-have-a-slow-life-in-the-countryside-with-fluffy-animals-and-monsters
i-was-exiled-from-the-heroes-party-so-i-tried-raising-the-demon-lord-to-be-unbelievably-strong
i-was-mistaken-as-an-s-class-employee
i-was-mistaken-for-the-villain
i-was-more-overpowered-than-the-hero-so-i-held-my-power
i-was-reincarnated-as-a-poor-farmer-in-a-different-world-so-i-decided-to-make-bricks-to-build-a-castle
i-was-taken-in-by-a-fallen-noble-house-so-ill-repay-their-kindness-by-helping-them-rise-again
i-will-raise-this-family-up
i-won-4-billion-in-a-lottery-but-i-went-to-another-world
i-wont-be-the-villain
ill-be-the-strongest-dad-in-my-second-life-by-mastering-every-skill
ill-retire-after-saving-the-world
ill-spend-my-fortune-to-become-the-strongest-before-the-game-ends
im-a-10th-circle-archmage-in-this-life
im-a-farmer-who-raises-the-undead
im-a-hero-but-the-heroines-are-trying-to-kill-me
im-a-max-level-regressor
im-an-overworked-corporate-slave-but-after-being-embraced-by-a-dragon-i-started-streaming-my-pet-life-with-a-tiny-dragon-and-monsters-on-a-farm
im-back-as-the-strongest-gamer
im-really-not-the-devils-lackey
im-so-overpowered-that-i-completely-broke-the-game-balance
im-the-demon-king-but-there-are-too-many-heroes
im-the-king-of-trade-in-this-life
im-the-only-magic-user-in-another-world
im-the-stablemaster-of-the-heavenly-court
im-the-third-son-of-a-noble-but-i-became-the-strongest-mage-by-tweaking-my-stats-and-modifying-every-spell
im-the-youngest-disciple-of-the-murims-mastermind
immortal-maestro
immortal-vagabond
imperfect-sisters
in-my-previous-life-i-wasnt-blessed-with-a-family-but-in-this-one-im-surrounded-by-a-kind-one
infinite-breakthrough
infinite-evolution-my-cells-keep-evolving
infinite-level-up-in-murim
informer
invasion-of-the-myriad-races-starting-by-taming-a-legendary-beast
invincibility-begins-with-a-broken-hand
invincible-mumu
invincible-territory
invincible-with-only-a-single-point-of-hp
is-it-bad-that-the-main-characters-a-roleplayer
is-the-destination-a-hero-or-a-demon-king
isekai-domination-with-the-overpowered-beautiful-secretary-thanks-to-my-unlucky-skill-patent-rights
isekai-tensei-de-kenja-ni-natte-boukensha-seikatsu
it-seems-being-a-minor-noble-suits-me
it-turns-out-im-a-third-generation-chaebol
judgment-of-the-strong
jungle-juice
kaiten-no-albus
kariel-the-warrior
kidnapped-dragons
killing-guard
killing-romance
kim-oh-jin-and-the-strange-beasts
king-of-gacha
knight-of-balance
knuckle-girl
knuckle-girl-reload
kukuku-he-is-the-weakest-of-the-four-heavenly-kings-i-was-dismissed-from-my-job-but-somehow-i-became-the-master-of-a-hero-and-a-holy-maiden
kunon-the-sorcerer-can-see-through
leader-of-the-evil-ninja-clan
legend-of-online-gaming
legend-of-the-low-level-martial-artist
legend-of-the-tang-clan
legendary-youngest-son-of-the-marquis-house
let-me-buy-your-unneeded-skills
leu-leu-leu
level-drain
leveling-up-by-killing-gods
levelling-up-in-an-exclusive-dungeon
lightning-degree-mg1-2
like-father-like-son
living-my-best-life-with-the-heavenly-emperors-power
logging-out-is-too-hard
looking-for-a-top-tier-combat-coach
lookism-big-deal
lookism-prison-wars
love-tears-apart-zombies
luoyang-branch-of-the-heavenly-demon-cult
mad-mad
magic-level-99990000-all-attribute-great-sage
magic-lord
magical-realm-shopkeeper
marriage-with-a-suspiciously-demure-husband
master-of-all-skills
may-tomorrow-be-another-good-day-a-new-family-was-born-in-another-worldthree-brothers-heartwarmi
mechanic-slayer
medical-top-surgeon
memoir-of-the-god-of-war
memory-diver
meteor-maiden-the-galaxys-strongest-beauty-chose-me
meteor-the-savior-of-blinding-speed
metro-labyrinth-when-i-woke-up-i-had-the-strongest-job-so-i-teamed-up-with-a-chipmunk-and-wandered-the-new-world
mmo-playing-the-game-freely-led-to-superhuman-abilities
money-keeps-piling-up-no-matter-how-much-i-spend
monopolizing-fortunes
monster-eater
monster-summoner-dungeon-domination-with-the-demon-kings-army
monsters-are-stopped-by-monsters
mood-disorder
mr-kim-is-living-the-good-life-with-auto-hunting
mr-war-the-ultimate-ex-soldier
ms-lilina-the-guild-receptionist-is-cold-only-to-me
mu-mu-mu
mukiryoku-neet-na-moto-shindou-boukensha-ni-naru
murim-psycopath
murims-dept-king
my-artifact-stats-stack-infinitely
my-avatar-is-becoming-the-final-boss
my-basic-attacks-stack-health-infinitely-i-can-blow-apart-gods-with-a-single-arrow
my-basic-attacks-summon-the-undead-i-the-dark-ranger-am-the-true-calamity
my-brother-is-a-mad-dog
my-childhood-friends-became-popular-idols-these-sweet-girls-keep-spoiling-me
my-clone-is-the-space-bug-king
my-dad-is-too-strong
my-disciples-are-all-invincible-monsters
my-dragon-girlfriend-has-returned
my-dragon-system
my-exclusive-evil-king-skill-is-too-overpowered
my-father-is-the-number-one-under-heaven
my-golden-traits-can-evolve-infinitely
my-healing-skill-can-copy-anything-so-i-conquered-the-abyss
my-life-in-another-world-after-being-dragged-there-as-my-tiny-self
my-lucky-encounter-from-the-game-turned-into-reality
my-modern-dungeon-life-begins-with-gacha
my-modern-dungeon-life-continues-as-an-open-world-in-another-world
my-necromancer-skills-cost-lifespan-too-bad-im-immortal
my-perfect-wife-is-the-head-of-my-rival-house
my-revenge-begins-with-skill-theft
my-second-senior-brother-is-a-mortal-but-strong
my-simulated-path-to-immortality
my-skill-bar-is-full-of-monsters
my-skills-will-shock-the-cultivation-world
my-status-window-is-on-strike
my-unpredictable-ex-is-my-senpai
my-useless-skill-awakened-so-ill-reverse-my-oppressed-past-into-a-life-of-freedom
my-wife-waited-in-the-wheat-fields
my-younger-sister-was-a-genius
narakuso
national-level-dungeon-architect
nightmare-realm-summoner
nine-star-hegemon-body-technique
ninja-battle-royale-destroying-great-evil-and-dying-for-the-salvation-of-the-nation
ninja-royale-the-strongest-ninja-across-time
no-salvation
noahs-tube
noblesse-gambit-the-vengeful-lady-dances-in-a-game-of-condemnation-with-the-criminal-lord
nuclear-slash-technique-one-hit-one-kill
office-worker-in-the-ice-age-apocalypse
omniscient-first-persons-viewpoint
on-the-way-to-meet-mom
one-glance-at-the-martial-world
one-step-divine-fist
online-game-divine-knight-is-destroying-stars-with-your-bare-hands-really-that-hard
online-game-i-can-evolve-everything
online-game-i-can-evolve-everything-remake
opening-a-cafe-in-another-world
ore-akuyaku-kishidan-cho-ni-tensei-suru
other-world-warrior
overpower-your-enemies-by-the-law
overpowered-through-job-changes-i-changed-classes-so-many-times-that-s-rank-guilds-rejected-me-at-the-application-screening-stage-so-ill-rise-to-the-top-in-a-dark-guild
overtime-salaryman-reincarnates-as-a-hero
past-life-demon
path-of-the-heretic-the-legend-of-randidly-ghosthound
peach-blossom-paradise
people-actually-think-cultivation-is-hard
perfect-number
perfect-suit
physics-of-the-wasteland
player
player-elimination-plan-when-anomalies-descend-upon-the-human-world
player-of-the-fallen-noble-family
point-survivor-redeem-your-points-as-combat-power
popular-psychopath
primal-evolution
primal-hunter
prisoners-of-twilight-town
project-mars
prosecutor-kim-seo-jin
punishment
raising-villains-the-right-way
ranker-dreams-of-retirement-today-too
raven-of-the-shadow-war
rebirth-monarch-of-the-dead
rebirth-my-vengeance-through-the-mirror
rebirth-of-the-demon-lord-the-slave-who-conquered-fate
rebirth-of-the-immortal-supreme-in-the-city
rebirth-of-the-thief-who-roamed-the-world
rebirth-of-the-ultimate-war-god
rebirth-of-the-warrior-king
reborn-as-a-demonic-cultivator-picking-up-a-zombie-planet-at-the-start
reborn-as-the-strategist-of-my-enemys-brother
reborn-as-the-strongest-white-bone-great-sage-a-journey-to-the-west
reborn-in-the-city-the-supreme-immortal
reborn-ranker-gravity-user
record-of-lodoss-war-queen-of-the-spirits
records-of-the-swordsman-scholar
reenlisting-for-the-7th-time
regressed-genius-creates-mythic-items
rehabilitation-classroom
reign
reincarnated-as-a-dragon-s-egg
reincarnated-as-a-prince-with-summon-magic
reincarnated-as-a-villager-the-miracle-of-sickle-village
reincarnated-as-the-grand-dukes-third-son
reincarnated-as-the-strongest-monster-eater-revenge-on-the-tyrant-dragon
reincarnated-as-the-villainous-orphanage-director-destined-to-be-defeated-i-ended-up-being-loved-by-the-main-heroines-daughters
reincarnated-devils-plan-for-raising-the-strongest-hero
reincarnated-escort-warrior
reincarnated-in-a-cursed-game
reincarnated-streamer
reincarnated-with-divine-titles
reincarnation-of-the-divine-demon
reincarnation-of-the-heavenly-demon
reincarnation-of-the-martial-god
requiem-chronicle
reroll-%e2%88%9e-death-gamer-the-death-game-before-my-reincarnation-in-another-world-was-a-god-tier-game-to-me
restart-the-strongest-legend-of-the-regressed-player
resurrection-boy
return-from-the-depths
return-of-the-absolute-champion
return-of-the-adopted-child-in-a-world-of-bloodline-supremacy
return-of-the-back-alley-wizard
return-of-the-calamity-class-death-knight
return-of-the-devourer
return-of-the-emperor-private-tutoring-by-the-school-belle
return-of-the-first-generation-the-strongest-in-history-reincarnates-as-his-descendant-1000-years-later
return-of-the-genius-swordmaster
return-of-the-grim-reaper-assassin
return-of-the-king-of-hell
return-of-the-star-player
revenge-law-firm
revenge-of-the-falsely-accused
revenge-of-the-flame-streamer
revenge-of-the-villain-slayer
revenger-apocalypse-of-vengeance
reverend-insanity-master-of-gu-remake
reverse-cross-the-prompt-magician
reverse-tower-dungeon
rise-of-the-limitless-necromancer
rise-of-the-living-forge
rise-of-the-mushroom-king
rise-of-the-soul-devouring-god
rookie-but-one-in-a-million-actor
rookie-talent-agent-knows-it-all
rural-ace
s-class-hunter-heals-with-monsters
sand-mage-of-the-scorched-desert
savior-of-divine-blood-draw-out-0-00000001-to-become-the-strongest
school-knight-level-up
school-organization
science-high-school-incident
seabird-and-the-wolf
seian
self-admiration
selfish-alliance
seoul-exorcism-department
serena
serims-golden-rule
shadow-hunter
shadow-master-the-peerless-legend-beneath-the-moon
shadow-slave
shadow-sovereign-leveling-up-with-monsters
should-i-make-you-a-nuclear-weapon
shut-up-evil-dragon-i-dont-want-to-raise-a-child-with-you-anymore
shuten-momoko-cant-be-defeated
sicario
since-i-was-reincarnated-as-a-farmer-i-wont-aim-to-become-a-hero
since-im-immune-to-corruption-i-start-with-a-disaster-class-demon-sword
smiling-killer
snake-immortal-the-tale-of-a-snakes-cultivation-to-immortality
solo-bug-player
solo-conqueror-of-the-chaotic-world
solo-dungeon-im-going-to-enjoy-my-weekends-to-the-fullest
solo-farming-in-the-tower
solo-life-of-the-strongest-point-gifter-in-a-different-world
sorcerous-stabber-orphen-the-witchs-salvation
sovereign-of-the-infinite-clones
speedrun-to-immortality
sprinter-underworld
sss-class-regressor-has-no-conscience
sss-level-assassin-returns
sss-rank-dungeon-de-knife-ippon-tewatasare-tsuihou-sareta-shiro-madoushi-yggdrasil-no-noroi-ni-yori-jakuten-de-aru-maryoku-fusoku-wo-kokufuku-shi-sekai-saikyou-e-to-itaru
star-forging-titan
starting-from-level-1-ill-defeat-all-reincarnated-monsters-in-my-secret-dungeon
starting-life-as-a-baby-demon
starting-the-sect-system
starting-with-a-mythic-talent-i-cut-down-gods
starting-with-x10-you-really-exploited-the-bug
stone-age
stone-breaker
stray-bullet
subscribing-to-the-transcendents-channel
substitute-hero
summoned-to-a-parallel-fantasy-world-many-times
summoner-of-calamity
summoning-the-three-kingdoms-famous-generals-i-rise-as-dongyings-prime-minister
super-gene
supercritical-hell
survivalism
surviving-the-heat-apocalypse-with-my-god-tier-safehouse
surviving-the-inverted-world-with-omnipotent-skills
surviving-the-northern-front-with-gukbap
sword-chronicles-of-gaining-divine-powers
sword-devouring-swordmaster
sword-god-high-school-the-talentless-underachiever-becomes-the-strongest
tales-of-demons-and-gods
tales-of-the-moonlit-night
tales-of-the-nonhuman
talker
taming-master
territory-defense-with-tamed-monsters
that-legendary-superweapon-from-history-thats-me
that-time-i-got-reincarnated-as-a-slime
the-126th-generation-the-weakest-oracle-in-history-the-oath-maiden-of-the-wedge
the-3rd-prince-of-the-fallen-kingdom-returns
the-abandoned-saints-happy-feeding-life-in-my-second-life-i-was-taken-in-by-a-beginner-parent-in-the-gourmet-nation
the-absolute-being-is-a-first-time-dad
the-absolute-scholar
the-academic-rise-of-the-regressed-bottom-tier-wizard
the-academy-veteran-breaks-the-game
the-academys-new-student-is-the-hidden-disciple-of-a-legendary-school
the-academys-weapon-replicator
the-akashic-record-which-only-i-can-read
the-alchemist-who-left-the-village-of-demarcation-has-been-discovered-to-be-the-strongest-in-the-city-ive-run-out-of-affection-for-the-elderly
the-amber-sword
the-apocalypse-cat-merchant-comic
the-apocalypse-has-come
the-apocalypse-needs-a-veteran
the-apocalypses-ultimate-veteran
the-artist-who-paints-dungeons
the-assassin-heros-astra-path
the-assassins-sales-techniques
the-authors-pov
the-awakening-of-light-magic
the-awakening-of-the-demon-king
the-banished-thief-dominates-with-his-game-knowledge
the-barbarian-from-the-middle-ages
the-beast-tamer-was-fired-from-his-childhood-friends-s-rank-party
the-beginner-formerly-ranked-number-one-in-the-world
the-beginning-after-the-end
the-berserkers-second-playthrough
the-best-martial-arts-instructor-in-the-world
the-betrayed-strongest-knights-revenge
the-black-haired-knight-king
the-black-haired-us-army-general
the-bone-uncle
the-boss-is-too-strong
the-bottom-feeder-scavengers-revenge
the-bottom-rank-knight-dominates-with-the-forbidden-flame
the-braves-ending-note
the-butcher-blade-that-pierces-all-realms
the-calamity-prince-tames-the-craziest-real-world-hero
the-chaebol-familys-genius-monster
the-chosen-hunter-returns-to-the-top
the-chosen-sss-rank
the-clans-failure-is-a-former-continental-champion
the-club-released-me-not-knowing-i-had-regressed
the-comeback-of-the-demon-king-who-formed-a-demons-guild-after-being-vanquished-by-the-hero
the-conqueror-from-a-dying-kingdom
the-cool-classmate-10-years-later
the-corporate-sword-master-becomes-a-broadcaster
the-corrupt-official-hides-the-status-window
the-counts-youngest-son-is-a-player
the-crazy-villain-regains-his-sanity
the-crimson-dragon-martial-emperor
the-crown-prince-that-sells-medicine
the-cuckoos-cry
the-cursed-fighter
the-cursed-strongest-player-rules-the-world
the-death-returning-demon-king-player
the-defective-noble-with-zero-mana-adored-by-the-four-great-elemental-kings
the-demon-in-human-form
the-demon-king-is-18
the-demon-kings-channel
the-demon-kings-friend
the-devil-and-the-ice-witch
the-devils-advocate-hells-ruthless-prosecutor
the-divine-brush
the-divine-eyed-grimoire-mage-jewel-saga
the-dukes-chef-a-little-chef-who-lived-for-300-years
the-eccentric-escort-warrior
the-eldest-daughter-of-a-sichuan-tang-family-protects-the-family-name
the-eldest-son-of-the-marquis-house-is-a-martial-artist
the-ember-knight
the-end-of-the-world-war
the-estate-cleaner-who-unravels-memories
the-evil-noblewoman-turned-out-to-be-the-perfect-wife
the-evil-ring
the-exiled-duke-wanted-to-take-it-easy-on-the-frontier-and-work-the-fields
the-exiled-strongest-barrier-mage-wants-a-peaceful-journey-with-his-wife
the-expelled-middle-aged-blacksmith-becomes-a-legendary-famous-craftsman-for-some-reason-the-kids-who-he-once-made-some-toy-weapons-for-have-all-become-heroes
the-expelled-support-mage-became-the-strongest-sage
the-f-rank-tamer-rules-the-world-from-the-shadows-with-sheer-numbers
the-fallen-knight-returns-with-the-power-of-the-phoenix
the-fallen-sage-rises-to-power-with-the-ur-inheritor-skill
the-faraway-paladin
the-fearsome-witch-teaches-in-another-world-ms-aois-lesson-plans
the-flame
the-flawed-swordsman-becomes-a-conqueror
the-fledgling-demon-lords-starter-shop
the-forgotten-field
the-former-mercenarys-life-as-a-prosecutor
the-former-supreme-master
the-forsaken-saintess-and-her-foodie-roadtrip-in-another-world
the-fortune-making-crafter-unrivaled-in-business-with-an-unfavored-class
the-four-noble-siblings-wont-give-up-even-though-were-little-well-protect-our-precious-family-together-with-our-big-fluffy-friends
the-frontier-alchemist-i-cant-go-back-to-that-job-after-you-made-my-budget-zero
the-frontier-lord-climbs-the-ranks-to-great-nobility
the-game-architect-of-the-abyss
the-gender-swap-elfs-drinking-stream-i-drink-a-lot-but-that-doesnt-make-me-a-dwarf
the-general-fighting-legend
the-genius-actor-of-improvisation
the-genius-alchemist-who-loves-hard-work
the-genius-assassins-second-life-at-the-academy
the-genius-blacksmiths-game
the-genius-healer-starts-over
the-genius-knight-of-a-fallen-race
the-genius-professor-wants-an-easy-life
the-genius-tamer-of-the-academy
the-genius-who-reads-the-world
the-god-of-misfortunes-path-to-supremacy
the-god-of-war-is-leveling-up
the-grand-cudgel-order
the-great-heavenly-demon-sovereign
the-great-mage-enjoys-a-laid-back-life-in-the-countryside
the-great-sage-of-the-namgung-clan
the-great-villain-of-the-demons-i-set-up-the-chosen-one
the-great-vincent
the-great-wizard-transcendent
the-guided-adventurer-fast-route-to-becoming-the-strongest
the-hated-black-mage-returns
the-heavenly-demon-cults-strongest-maid
the-heavenly-demon-destroys-the-tower
the-heavenly-demons-otherworld-livestream
the-heir-of-the-ancient-artifact
the-hero-cant-rest
the-hero-returns-as-a-support-mage
the-hero-returns-for-the-millionth-time
the-heros-ballad
the-hidden-side-of-alchemist-vincent
the-hidden-strongest-knight-executed-in-the-kingdom-as-a-traitor
the-home-improvement-store-employee-building-an-agricultural-village-in-another-world
the-host-who-reincarnated-as-the-holy-prince-of-another-world-aiming-for-no-1-with-modern-knowledge-and-cheat-level-holy-arts
the-hunter-lives-in-a-rented-apartment
the-illegitimate-son-became-a-monster-summoner
the-immortal-genius-spearman
the-immortal-king-wants-to-live-a-slow-life
the-immutable-law
the-impossible-delivery
the-initial-skill-is-too-convenient-and-life-in-the-otherworld-is-too-fun
the-investor-who-sees-the-future
the-invincible-bodyguard
the-invisible-student
the-iron-emperor
the-island-of-rising-stars-and-chains
the-joseon-prince-went-to-america-and-didnt-return
the-king
the-king-of-beasts
the-king-of-soloplay
the-last-rebel-the-savior-android-levels-up-to-change-the-future
the-late-game-healer-is-way-too-strong
the-lawyer-who-sees-souls
the-lawyer-who-sees-through-faces
the-lazy-elfs-easygoing-adventures-in-another-world
the-legend-of-rebuilding-world-by-realist-demon-king
the-legend-of-the-taoist
the-legendary-swordmaster-only-i-have-the-power-to-forge-swords-from-monsters
the-leisurely-frontier-life-of-a-katana-blacksmith-who-left-an-s-rank-guild
the-level-1-hunter-with-infinite-titles
the-level-9999-underachiever-dominates-in-a-woman-ruled-world
the-limit-breaking-partner
the-little-alchemists-repayment-of-gratitude
the-loner-loser-necromancer
the-lord-who-levels-up-by-devouring
the-lost-city-of-alien-beasts
the-low-key-path-of-a-cultivator-to-grand-ascension
the-lucky-plan-of-an-idol-in-his-second-life
the-mad-dog
the-mad-dog-of-the-dukes-estate
the-magic-genius-of-the-marquis
the-magic-sword-saint-the-legend-reborn
the-magic-theory-of-the-regressed-sword-saint
the-maid-with-a-child
the-man-of-the-aftermath
the-marquiss-second-son-runs-away-from-home-ill-abandon-everything-and-become-an-adventurer-since
the-martial-genius-who-remembers-everything
the-merciless-fairy-shall-become-a-cultivation-vessel
the-mirror-legacy
the-mob-soldier-who-became-the-strongest-with-his-game-knowledge-wants-to-hide-his-true-strength
the-mochi-i-drew-is-tasty-today-too
the-modern-life-of-the-absolute-being
the-monstrous-gui
the-necromancer-of-a-noble-sword-family
the-newbie-civil-servant-hunts-villains-before-going-home
the-nis-rookie
the-northern-grand-dukes-crazy-son-in-law
the-not-so-cool-adult-miss-ji-hye
the-omniscient-trapmaster
the-ordinary-f-rank-explorer-accidentally-blows-away-an-s-rank-monster-living-in-an-unprecedented-dungeon-he-was-unknowingly-the-strongest
the-other-world-doesnt-stand-a-chance-against-the-power-of-instant-death
the-otherworld-support-centers-suzuki-will-handle-your-request
the-otherworldly-everything-store
the-otherworldly-invasion-im-busy-collecting-monsters
the-otherworldly-maids-three-star-gourmet
the-outlaws-zero
the-overly-competent-junior-employee
the-overpowered-cursed-magic-sword-i-got-from-my-junk-collection-skill-is-too-strong-i-was-thrown-away-as-useless-but-ill-rise-up-with-the-worlds-discarded-items
the-peerless-mature-hitman-wants-to-live-quietly-with-his-daughters
the-pharmaceutical-chairman-is-a-poison-master
the-pledges-evil-spirit
the-poison-master-of-sacheon-tang-clan
the-police-are-too-strong
the-possessed-grappler
the-postman-walking-through-the-apocalypse
the-primordial-era-adopting-the-river-of-the-underworld-as-my-goddaughter
the-princess-goes-to-school
the-princess-is-inside-the-dragons-belly
the-prodigal-taoist-son
the-prodigys-return-the-worlds-strongest-regresses-to-rewrite-humanitys-extinction-ending
the-protagonists-childhood-friend-is-coming-on-strong-to-me-a-mob
the-quest-of-sealing-demons
the-rebel-of-the-apocalypse-academy
the-rebel-of-the-tyrant-noble-house
the-regressed-doctor-wants-to-live-quietly
the-regressed-former-sword-saint-becomes-a-rebel-of-the-necromancer-house
the-regressor-and-the-blind-saintess
the-regressor-makes-everything
the-reincarnated-demon-king-is-unrivaled-domination-in-the-modern-world
the-reincarnated-elf-left-on-a-journey-to-master-his-magic-and-with-his-extra-lifespan-became-a-living-legend
the-reincarnated-exorcist-of-unparalleled-effort
the-reincarnated-marriage-of-a-hero-and-sage-after-becoming-engaged-to-a-former-rival-we-became-the-strongest-couple
the-reincarnated-master-craftsman
the-reincarnated-scum-hunter
the-reincarnation-of-the-forbidden-archmage
the-reset-life-of-a-game-addict
the-resurrected-saintess
the-retired-killer-wants-a-quiet-life
the-return-of-the-demon-king-sealed-for-3000-years-the-strongest-reincarnated-person-aims-to-conquer-the-world
the-return-of-the-genius-magic-swordsman
the-return-of-the-musical-genius
the-return-of-the-mythical-archmage
the-return-of-the-namgung-clans-granddaughter
the-return-of-the-s-rank-holy-weapon-user-from-the-dukes-family
the-return-of-the-scorned-genius
the-return-of-the-top-player
the-return-of-the-unrivaled-genius-ranker
the-return-of-the-world-savior
the-returned-c-rank-tank-wont-die
the-returnees-hidden-strategy-stream
the-revenge-of-the-regressed-s-class-hero
the-reversal-of-my-life-as-a-side-character
the-rise-of-a-legendary-doctor
the-rise-of-a-noble-familys-third-son-a-boy-deemed-a-non-human-at-birth-embraces-life-in-another-world
the-rise-of-the-unemployed-wise-man
the-rogue-10th-class-of-the-frontier-count
the-royal-court-magician-is-exiled
the-ruined-world-was-mistaken-for-a-game
the-ruler-of-the-underworld
the-s-class-butler
the-sacred-beast-tamer-who-summoned-a-lizard-actually-a-divine-dragon
the-saint-levels-up-through-necromancy
the-samurai-of-the-divine-shadow-dominates-at-the-academy
the-savage-demon-of-joseon
the-script-eating-actor
the-secluded-one
the-second-eunuch-regains-his-manhood
the-seventh-prince-escapes-his-uncertain-fate
the-shepherd-wizard
the-simple-looking-sword-saint-is-nevertheless-the-strongest
the-skill-devouring-nobodys-rampage-of-revenge
the-skillless-old-man-becomes-the-strongest-after-fusing-with-an-sss-rank-dragon
the-slimes-livestream-star
the-soot-covered-hero-saving-the-world-with-dark-heretical-skills
the-spirit-suppressing-museum
the-spys-life-in-the-demonic-cult
the-ss-class-freshman-of-the-magic-academy
the-strongest-assassin-levels-up-in-another-world
the-strongest-hero-with-negative-destructive-power
the-strongest-honor-student-how-a-regular-examinee-became-the-boss-of-the-delinquents
the-strongest-in-another-world-with-assassination-skills
the-strongest-job-is-apparently-not-a-hero-or-a-sage-but-an-appraiser-provisional
the-strongest-magic-swordsman-in-history-reincarnates-as-an-f-rank-adventurer
the-strongest-middle-aged-adventurer-who-returned-doesnt-want-to-risk-his-life-anymore
the-strongest-old-prisoner-survives-again-today
the-strongest-player-with-one-year-left-to-live
the-strongest-priest-theres-nothing-wrong-with-wielding-a-hammer-right
the-strongest-reincarnated-as-a-mediocre-heir-of-a-prestigious-family
the-strongest-romantic
the-strongest-sword-saint-reincarnated-into-a-prestigious-magic-family
the-strongest-with-just-0-06-magic-power
the-superhumans-gaming-broadcast
the-supreme-demon-of-mount-hyungsan
the-supreme-king-of-spending
the-supreme-path
the-supreme-prodigy
the-surviving-player-becomes-unstoppable-in-his-second-death-game
the-suspicious-housekeeper
the-sword-emperor-who-surpasses-his-previous-life
the-sword-emperors-path-to-namgung
the-sword-forging-great-hero-the-scrap-favored-by-the-gods
the-sword-god-from-a-ruined-world
the-sword-master-who-travels-through-time
the-swordmaster-in-a-magic-supremacy-world
the-swordsmanship-familys-butler-was-the-heroic-emperor
the-tale-of-the-forgotten-hero
the-tale-of-the-skeleton-messenger
the-terror-incident-at-samguk-peace-high-school
the-theory-of-useless-magic
the-third-generation-chaebol-takes-everything
the-thousand-faced-actor
the-three-genius-siblings-founded-the-wudang-sect-for-fun
the-top-healer-of-the-offensive-magic-academy
the-transcendent-holy-swordsman-regresses-as-the-youngest-son-of-a-magic-swordsman-family
the-transcendent-martial-emperor
the-trashy-pd-has-to-survive-as-an-idol
the-twin-tailed-president-of-the-girlification-research-lab
the-tyrant-duke-reincarnated-as-a-host
the-tyrant-girl-neros-rebellion
the-ultimate-conqueror-of-the-catacombs
the-ultimate-enchanter-rising-from-the-weakest-after-making-a-contract-with-a-goddess
the-unlimited-bacteriomancer
the-vengeance-contractor
the-vengeful-assassin-doll
the-veteran-swordmasters-stream
the-villains-profiler
the-villains-senior-brother
the-wall-street-geniuss-final-investment-playbook
the-way-to-protect-the-female-lead-s-old
the-weakest-awakened-rises-through-slime-synthesis
the-weakest-job-becomes-the-strongest-in-the-world-with-past-life-knowledge
the-weakest-slime-i-once-saved-became-the-strongest-and-now-wont-leave-my-side
the-weakest-tamer-began-a-journey-to-pick-up-trash
the-white-tiger-clans-little-fluff
the-widower-old-man-returns-as-a-tengu
the-wind-mage
the-wizards-memoir
the-world-class-extras-walkthrough-remake
the-worlds-best-jegal-academy
the-worlds-best-kunlun-tavern
the-worlds-strongest-butler-i-was-banished-from-the-black-workplace-and-i-was-picked-up-by-an-ice-lady
the-worlds-strongest-fist-fighter
the-worlds-strongest-is-from-a-third-rate-martial-clan
the-worlds-strongest-s-class-adventurer-known-as-the-thunder-emperor-shows-his-power-without-restraint-and-becomes-a-warrior-in-the-magic-academy
the-youngest-son-of-the-assassin-clan-regresses-with-the-power-of-the-five-demon-kings
the-youngest-son-of-the-eunhae-merchant-group
the-zero-magic-savior-using-my-unique-skill-to-save-the-world
the-zero-stats-warrior
there-are-no-bad-girls-in-the-world
there-is-no-if
theres-no-king-sejong-in-my-joseon
theres-no-such-thing-as-a-bad-hero-in-the-world
this-assassin-is-honest-and-upright
this-country-is-finished-escaping-japan-to-start-over-in-another-world
this-is-the-law
this-life-is-out-of-control
thrown-into-murim-with-an-instant-kill-skill
to-live-as-an-immortal
tomb-raider-king-end-line
top-rankers-life-guide-for-aspiring-writers
top-star-sent-by-god
trait-master-the-strongest-rise-with-unlimited-potential
transcendence-due-to-a-system-error
transcension-academy
transmigrating-into-the-cyber-game-after-being-on-top-for-killing-boss
transmigrating-to-the-otherworld-once-more
trapped-in-a-crazy-world-as-an-extra
trillions-of-resources-in-apocalypse
triver-r
turn-based-wizard
tyrant-of-the-otherworld-my-shadow-can-evolve-infinitely
underworld-monarch-i-am-the-abyss
underworld-restaurant
unforgivable-sin
universal-class-change-summoning-the-death-queen-at-the-start
unparalleled-in-the-online-gaming-world-remake
unparalleled-rank-hidden-equipment
until-death-do-us-part
until-the-chore-granting-sorcerer-realized-that-he-is-at-his-strongest
urban-dragon-war
vampires-alchemy
vexillum-stained-in-the-blood-of-rebellion
voidman
war-of-runes
war-of-the-stray-dogs
warrior-grandpa-and-grandmaster-daughter
we-beat-the-demon-lord-so-lets-go-home
weird-game-i-rely-on-billions-of-merit-points-to-clear-game
what-can-i-do-alone
when-i-moved-to-another-world-my-dog-became-the-strongest-when-silver-fenrir-and-i-started-living-in-another-world
when-love-ends-so-do-you
when-the-genius-employee-crosses-the-line
while-being-loved-by-the-duke-s-daughter-in-a-neighboring-country
who-killed-the-murim-lord
winter-bell
witch-hat-atelier
with-a-no-cooldown-cheat-i-can-transform-into-an-undead-calamity
wonderland
working-abroad-in-another-world-a-simple-job-to-bring-home-an-annual-salary-of-one-trillion-yen
world-reign
yaksha
yokai-come-to-the-countryside-cafe
yokai-ruckus
you-have-been-defended
youngest-son-of-the-namgung-clan
youre-the-only-one-i-see
zero-0-transcending-the-future-with-space-time-magic
zero-stage-education-the-boy-framed-for-a-crime
zombies-dont-bite-me
`.trim().split("\n"));

  // --- MangaThemesia parsing ----------------------------------------------------
  function parseCards(html) {
    const items = [];
    const seen = new Set();
    for (const part of String(html || "").split(/<div class=["']bsx["']\s*>/i).slice(1)) {
      const link = part.match(/<a\b[^>]*\bhref=(["'])([^"']+)\1[^>]*>/i);
      if (!link) continue;
      let href;
      try { href = normalizedSeriesURL(decodeEntities(link[2])); } catch (_) { continue; }
      const titleMatch = part.match(/<div class=["']tt["'][^>]*>([\s\S]*?)<\/div>/i);
      const title = stripHTML(titleMatch ? titleMatch[1] : (link[0].match(/\btitle=(["'])([\s\S]*?)\1/i) || [])[2]);
      if (!title || seen.has(href)) continue;
      seen.add(href);
      const isNovel = /class=["'][^"']*novelabel/i.test(part) || /\bnovel\]?$/i.test(title);
      const imageMatch = part.match(/<img\b[^>]*\bsrc=(["'])([^"']+)\1/i);
      items.push({ id: href, href, title, image: imageMatch ? ownHostImage(imageMatch[2]) : "", isNovel });
    }
    return items;
  }

  // Info rows are <div class="imptdt"><h1>Label</h1> <i>value</i></div> on one
  // variant of the theme and <tr><td>Label</td> <td>value</td></tr> on the other.
  function parseDetailsHTML(html, href) {
    const title = stripHTML((html.match(/<h1\b[^>]*class=["']entry-title["'][^>]*>([\s\S]*?)<\/h1>/i) || [])[1]);
    if (!title) throw new Error(`${NAME} details did not contain a title.`);
    const rows = new Map();
    for (const row of html.matchAll(/<div class=["']imptdt["'][^>]*>\s*<h1>([^<]+)<\/h1>\s*<(i|a)\b[^>]*>([\s\S]*?)<\/\2>/gi)) {
      if (!rows.has(normalizeName(row[1]))) rows.set(normalizeName(row[1]), stripHTML(row[3]));
    }
    const table = (html.match(/<table class=["']infotable["'][^>]*>([\s\S]*?)<\/table>/i) || [])[1] || "";
    for (const row of table.matchAll(/<tr>\s*<td>([^<]+)<\/td>\s*(?:<\/td>\s*)?<td>([\s\S]*?)<\/td>/gi)) {
      if (!rows.has(normalizeName(row[1]))) rows.set(normalizeName(row[1]), stripHTML(row[2]));
    }
    const genreBlock = (html.match(/<(span|div) class=["'](?:mgen|seriestugenre)["'][^>]*>([\s\S]*?)<\/\1>/i) || [])[2] || "";
    const genres = Array.from(genreBlock.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)).map((entry) => stripHTML(entry[1])).filter(Boolean);
    const people = ["author", "artist"].map((key) => rows.get(key) || "").filter((value) => value && !/^(?:-|n\/?a|unknown)$/i.test(value));
    return {
      id: href,
      href,
      url: href,
      title,
      description: stripHTML((html.match(/<div class=["']entry-content entry-content-single["'][^>]*>([\s\S]*?)<\/div>/i) || [])[1]),
      image: ownHostImage((html.match(/<div class=["']thumb["'][^>]*>\s*<img\b[^>]*\bsrc=["']([^"']+)["']/i) || [])[1]),
      authors: people.filter((value, index, list) => list.indexOf(value) === index),
      author: people[0] || "",
      genres,
      status: rows.get("status") || "Unknown",
      type: rows.get("type") || "",
    };
  }

  // Chapter rows: <li data-num="8"> .. link, chapternum, chapterdate .. </li>.
  // Coin-locked rows carry a price next to the date (and, on one variant, a
  // data-coin attribute instead of a link). A row is listed only when it has a
  // link and nothing at all besides its number and date, so a new kind of lock
  // badge hides the chapter instead of showing it.
  function parseChaptersHTML(html, seriesURL) {
    if (!slugOf(seriesURL)) throw new Error(`Invalid ${NAME} series identifier.`);
    const container = String(html || "").match(/\bid=["']chapterlist["'][^>]*>([\s\S]*?)<\/ul>/i);
    if (!container) throw new Error(`${NAME} chapter list was not found on the title page.`);
    const chapters = [];
    const seen = new Set();
    let locked = 0;
    for (const entry of container[1].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
      const row = entry[0];
      const name = row.match(/<span class=["']chapternum["'][^>]*>([\s\S]*?)<\/span>/i);
      const date = row.match(/<span class=["']chapterdate["'][^>]*>([\s\S]*?)<\/span>/i);
      const link = row.match(/<a\b[^>]*\bhref=(["'])([^"']+)\1/i);
      const rest = row.replace(name ? name[0] : "", "").replace(date ? date[0] : "", "");
      if (!link || /data-coin|data-bs-target|<svg|<i\b|text-gold|\block(?:ed)?\b|premium|coin/i.test(rest) || stripHTML(rest)) {
        locked += 1;
        continue;
      }
      let href;
      try { href = normalizedChapterURL(decodeEntities(link[2])); } catch (_) { continue; }
      const title = stripHTML(name ? name[1] : "");
      if (!title || seen.has(href)) continue;
      seen.add(href);
      const dataNum = (row.match(/\bdata-num=["']([0-9]+(?:\.[0-9]+)?)["']/i) || [])[1];
      chapters.push({
        id: href,
        href,
        url: href,
        title,
        number: chapterNumber(title) ?? (dataNum ? Number(dataNum) : null),
        releaseDate: date ? parseDate(stripHTML(date[1])) : null,
        language: "en",
      });
    }
    if (!chapters.length) {
      throw new Error(locked
        ? `${NAME} has no free chapters for this title yet (the listed ones are locked on the site).`
        : `${NAME} returned no chapters for this title.`);
    }
    return chapters;
  }

  // Reader data: ts_reader.run({... "sources":[{"source":"..","images":[..]}] ..})
  function readerData(html) {
    const marker = html.search(/ts_reader\.run\s*\(\s*\{/);
    if (marker < 0) return null;
    const start = html.indexOf("{", marker);
    let depth = 0;
    let inString = false;
    for (let index = start; index < html.length; index += 1) {
      const ch = html[index];
      if (inString) {
        if (ch === "\\") index += 1;
        else if (ch === '"') inString = false;
      } else if (ch === '"') inString = true;
      else if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          try { return JSON.parse(html.slice(start, index + 1)); } catch (_) { return null; }
        }
      }
    }
    return null;
  }

  // The site replaces the reader with a purchase panel on locked chapters.
  function isLockedPage(html) {
    return /<[a-z0-9]+\b[^>]*class=["'][^"']*\block-(?:title|status|container)\b/i.test(html)
      || /This chapter is locked|purchase it to read/i.test(html);
  }

  function parseImagesHTML(html) {
    if (isLockedPage(html)) throw new Error(`${NAME} chapter is locked on the site and cannot be read here.`);
    const data = readerData(html);
    if (!data) throw new Error(`${NAME} chapter page did not contain reader data.`);
    if (data.protected === true || data.is_novel === true || data.unlock_token) {
      throw new Error(`${NAME} chapter is locked or not an image chapter.`);
    }
    const source = (Array.isArray(data.sources) ? data.sources : []).find((entry) => entry && Array.isArray(entry.images) && entry.images.length);
    const seen = new Set();
    const pages = [];
    for (const raw of source ? source.images : []) {
      const url = ownHostImage(raw);
      if (!url) throw new Error(`${NAME} chapter lists a page on an unexpected host.`);
      if (seen.has(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { ...IMAGE_HEADERS } });
    }
    if (!pages.length) throw new Error(`${NAME} chapter returned no readable pages.`);
    return pages;
  }

  // "All chapters are in <a href="series">" on the chapter page.
  function chapterOwnerURL(html) {
    const link = html.match(/<div class=["']allc["'][^>]*>[^<]*<a\b[^>]*\bhref=["']([^"']+)["']/i);
    try { return link ? normalizedSeriesURL(decodeEntities(link[1])) : ""; } catch (_) { return ""; }
  }

  // --- handlers -------------------------------------------------------------------
  async function checkedTitle(href) {
    const html = await fetchDirect(href);
    const details = parseDetailsHTML(html, href);
    const slug = slugOf(href);
    const verdict = SNAPSHOT_BLOCKED.has(slug) ? { ok: false, reason: "it is on the reviewed exclusion list" } : verdictFor(details);
    if (verdicts.size >= 2000) verdicts.delete(verdicts.keys().next().value);
    verdicts.set(slug, { at: Date.now(), verdict });
    return { html, details, verdict };
  }

  function listURL(query, page) {
    if (query === "__feed:popular") return `${LISTING_URL}?order=popular${page > 1 ? `&page=${page}` : ""}`;
    if (query === "__feed:latest") return `${LISTING_URL}?order=update${page > 1 ? `&page=${page}` : ""}`;
    return `${BASE_URL}/${page > 1 ? `page/${page}/` : ""}?s=${queryValue(query.trim().slice(0, 200))}`;
  }

  function hasNextPage(html, page) {
    const next = page + 1;
    return new RegExp(`href=["'][^"']*(?:/page/${next}/|[?&;]page=${next}(?![0-9]))`, "i").test(html);
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Math.floor(Number(page)) || 1);
    const key = String(query || "");
    if (!key.trim()) return { items: [], hasMore: false };
    const html = await fetchDirect(listURL(key, currentPage));
    const cards = parseCards(html);
    if (!cards.length) {
      if (!/class=["']listupd["']/i.test(html)) throw new Error(`${NAME} listing page was not recognised.`);
      if (key.startsWith("__feed:") && currentPage === 1) throw new Error(`${NAME} listing returned no titles.`);
    }
    if (currentPage === 1 || !searchSeenByQuery.has(key)) {
      if (searchSeenByQuery.size >= 50) searchSeenByQuery.delete(searchSeenByQuery.keys().next().value);
      searchSeenByQuery.set(key, new Set());
    }
    const seen = searchSeenByQuery.get(key);
    const items = [];
    let lookups = 0;
    for (const card of cards) {
      const slug = slugOf(card.href);
      if (card.isNovel || SNAPSHOT_BLOCKED.has(slug) || seen.has(card.id) || ADULT_TITLE_PATTERN.test(normalizeName(card.title))) continue;
      let verdict = cachedVerdict(slug) || (SNAPSHOT_SAFE.has(slug) ? { ok: true } : null);
      if (!verdict) {
        if (lookups >= MAX_UNKNOWN_LOOKUPS) continue;
        lookups += 1;
        try { ({ verdict } = await checkedTitle(card.href)); } catch (_) { continue; }
      }
      if (!verdict.ok) continue;
      seen.add(card.id);
      items.push({ id: card.id, href: card.href, title: card.title, image: card.image });
    }
    return { items, hasMore: cards.length > 0 && hasNextPage(html, currentPage) };
  }

  async function extractDetails(id) {
    const { details, verdict } = await checkedTitle(normalizedSeriesURL(id));
    if (!verdict.ok) throw refuse(verdict);
    return details;
  }

  async function extractChapters(id) {
    const href = normalizedSeriesURL(id);
    const { html, verdict } = await checkedTitle(href);
    if (!verdict.ok) throw refuse(verdict);
    return parseChaptersHTML(html, href);
  }

  async function extractImages(id) {
    const html = await fetchDirect(normalizedChapterURL(id));
    if (isLockedPage(html)) throw new Error(`${NAME} chapter is locked on the site and cannot be read here.`);
    const seriesURL = chapterOwnerURL(html);
    if (!seriesURL) throw new Error(`${NAME} chapter page did not identify its series; refusing to open it unchecked.`);
    const verdict = cachedVerdict(slugOf(seriesURL)) || (await checkedTitle(seriesURL)).verdict;
    if (!verdict.ok) throw refuse(verdict);
    return parseImagesHTML(html);
  }

  async function discoveryHome() {
    const popular = await searchResults("__feed:popular", 1);
    const latest = await searchResults("__feed:latest", 1);
    return {
      sections: [
        { id: "popular", title: "Popular", items: popular.items },
        { id: "latest", title: "Latest updates", items: latest.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    return searchResults(String(feedID || "").toLowerCase() === "latest" ? "__feed:latest" : "__feed:popular", page);
  }

  const handlers = { searchResults, extractDetails, extractChapters, extractImages, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
