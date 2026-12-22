"use strict";

(() => {
  // LightNovelHeaven (lightnovelheaven.com): WordPress + Madara theme, plain HTTP via fetchv2.
  //
  //   listing/search  GET /?s=<q>&post_type=wp-manga&m_orderby=<views|trending|latest>   (page n: /page/<n>/?...)
  //                   12 cards per page, every card carries its genres.
  //   title           GET /series/<slug>/                 (genres, summary, cover)
  //   chapter list    POST /series/<slug>/ajax/chapters/  (complete list in one response)
  //   chapter text    GET /series/<slug>/<chapter>/       (paragraphs in <div class="text-left">)
  //
  // CONTENT GATE (fail-closed). The site mixes explicit romance into its catalogue and files some of
  // it under innocuous genres, so a title is only listed, opened or read when ALL hold:
  //   1. none of its genres/tags is blocked (Adult, Mature, Smut, Ecchi, Harem, Yaoi, Yuri, ...);
  //   2. its title and summary carry no sexual/explicit marker;
  //   3. it is not in the reviewed HIDDEN snapshot.
  // Listings may show a title without a live check only when it is in the reviewed CLEAN snapshot
  // (checked against genres, tags, title and summary). Unknown titles get at most MAX_LIVE_CHECKS live
  // title-page checks per call and are hidden otherwise. Details, chapters and chapter text re-check the
  // live title page, and chapter text is bound to the title that passed (see chapterReference).
  const BASE_URL = "https://lightnovelheaven.com";
  const HOST = "lightnovelheaven.com";
  const MAX_TEXT_BYTES = 4 * 1024 * 1024;
  const REQUEST_INTERVAL_MS = 1000;
  const MAX_LIVE_CHECKS = 5;
  const PAGE_SPAN = 2;
  const MAX_PROBES = 3;
  const MAX_ATTEMPTS = 2;
  const MAX_CACHED_RESPONSES = 32;
  const DEFAULT_HEADERS = {
    "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
    Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: `${BASE_URL}/`,
  };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const FEEDS = {
    popular: { title: "Popular", order: "views" },
    latest: { title: "Latest Updates", order: "latest" },
  };
  const BLOCKED_GENRES = new Set([
    "adult", "mature", "smut", "ecchi", "harem", "yaoi", "yuri", "shounen ai", "shoujo ai", "boys love",
    "girls love", "gender bender", "hentai", "erotica", "lolicon", "shotacon", "doujinshi", "sexual violence",
    "nsfw", "r 18", "r18", "18", "r 19", "r19", "19", "bdsm", "sexual content", "explicit",
  ]);
  // Words that mark sexual/explicit material in a title, tag or summary. Deliberately broad: a false hit
  // only hides a title, a miss would show adult material.
  const EXPLICIT_PATTERN = new RegExp(
    "\\b(?:sex|sexs|sexual\\w*|sexy|smut\\w*|erotic\\w*|porn\\w*|hentai|nsfw|lewd\\w*|orgasm\\w*|aphrodisiac\\w*|lust\\w*|"
    + "seduc\\w*|naked|nude\\w*|virgin\\w*|rape[sd]?|raping|rapist\\w*|incest\\w*|bdsm|fetish\\w*|kink\\w*|"
    + "one[ -]night[ -]stand|bed ?partner\\w*|bedroom|bed ?scene\\w*|breast\\w*|bosom|nipple\\w*|"
    + "thigh\\w*|moan\\w*|molest\\w*|prostitut\\w*|courtesan\\w*|brothel\\w*|stripper\\w*|obscene|aroused|arousal|"
    + "intimate|intimacy|sensual\\w*|steamy|explicit|r[ -]?1[89]|(?:18|19)\\+|(?:18|19) ?plus|adults?|mature|ecchi|harem|yaoi|yuri|"
    + "pregnan\\w*|mistress\\w*|affair|spicy|naughty|undress\\w*|strip(?:ped|ping)?|mating|"
    + "sleep(?:ing)? (?:with|together))\\b",
    "i",
  );
  // Used on chapter text only: several of these in one chapter means the chapter is sexual.
  const CHAPTER_EXPLICIT_PATTERN = new RegExp(
    "\\b(?:penis|vagina|pussy|clit\\w*|nipples?|orgasm\\w*|erection|panties|lingerie|naked|nude|semen|genitals?|"
    + "sexual\\w*|sex|horny|aphrodisiac|undress\\w*|breasts|cum|fondl\\w*|caress\\w*|rape[sd]?|raping|molest\\w*|"
    + "ejaculat\\w*|masturbat\\w*)\\b",
    "gi",
  );
  const CHAPTER_EXPLICIT_LIMIT = 3;
  // Reviewed snapshot: every public title was read (genres, tags, title, summary) and one mid-story chapter per
  // kept title was scanned and reviewed by hand. Titles with a blocked genre, an explicit marker or sexual
  // chapter content are HIDDEN; the rest are CLEAN. Titles in neither set (new uploads) are checked live.
  /* SNAPSHOT:BEGIN */
  // Audit of 21-22 Dec 2026: 384 public titles (full catalogue); 210 hidden, 174 verified clean.
  const HIDDEN_SLUGS = new Set([
    "100-million-yuan-wife",
    "a-fairy-tale-for-villains",
    "a-mistaken-marriage-match-mysteries-in-the-imperial-harem",
    "a-valiant-life",
    "a-villainess-revenge-is-sweeter-than-honey",
    "a-vip-as-soon-as-you-log-in",
    "adorable-food-goddess",
    "advent-of-the-archmage",
    "against-heavens-will",
    "agaphe-philia",
    "ankoku-kishi-monogatari",
    "apollos-heart",
    "ariel-the-lstful-saint",
    "auto-hunting-as-a-clone",
    "back-then-i-adored-you",
    "beatrice",
    "beauty-and-the-bodyguard",
    "beauty-of-thebes",
    "become-husband-and-wife-according-to-pleasure",
    "becoming-the-villains-family",
    "beloved-empress",
    "branches-on-both-hands",
    "bringing-the-nations-husband-home",
    "castle-of-black-iron",
    "chief-kim-and-assistant-manager-choi",
    "chongfei-manual",
    "citadel-of-desire",
    "crossing-the-crowd-to-chase-love",
    "crossing-to-the-future-its-not-easy-to-be-a-man",
    "cry-even-better-if-you-beg",
    "daily-life-of-a-villains-mother",
    "dear-my-friend",
    "death-is-the-only-ending-for-the-villain",
    "demon-wangs-golden-favorite-fei",
    "demons-beside-you",
    "discovering-my-disciple-wants-to-eat-me-after-raising-him",
    "dominions-end",
    "dont-shame-the-villainess",
    "doppio-senso",
    "dragon-marked-war-god",
    "dungeon-hunter",
    "eaten-by-the-tyrant-i-raised",
    "endless-pampering-only-for-you",
    "ever-ever-after",
    "fall-in-love-with-mr-nian-slowly",
    "former-general-is-undead-knight",
    "fortunate-wife",
    "gate-of-god",
    "genius-doctor-black-belly-miss-2",
    "ghost-emperor-wild-wife-dandy-eldest-miss",
    "god-and-devil-world",
    "god-of-slaughter",
    "good-morning-mister-dragon",
    "guide-to-raising-a-supporting-male-lead",
    "hail-the-king",
    "half-prince",
    "handsome-ceos-darling-wife",
    "harem-tales-of-a-reincarnated-elf-prince",
    "heartwarming-aristocratic-marriage-influential-masters-wife-chasing-strategy",
    "heavenly-divine-doctor",
    "hedonist-sovereign",
    "hello-heir",
    "hello-wife",
    "heroine-saves-a-gentleman",
    "hidden-marriage",
    "historys-strongest-husband",
    "holy-mother",
    "how-to-get-my-husband-on-my-side",
    "how-to-tame-my-beastly-husband",
    "husband-be-a-gentleman",
    "i-am-a-child-of-this-house",
    "i-became-the-wife-of-the-monstrous-crown-prince",
    "i-dont-want-the-obsession-of-a-twisted-archduke",
    "i-dont-want-to-be-loved-novel",
    "i-met-the-male-lead-in-prison",
    "i-quit-being-a-noble-and-became-a-commoner",
    "i-raised-a-black-dragon",
    "i-refuse-to-be-a-supporting-character",
    "i-should-have-read-the-ending",
    "im-an-s-rank-behemoth-monster",
    "im-in-trouble-because-my-husband-is-so-cute",
    "im-not-going-to-be-bullied-by-a-girl",
    "im-not-your-female-lead",
    "im-only-a-stepmother-but-my-daughter-is-just-so-cute",
    "im-ready-for-divorce",
    "intense-love",
    "jujutsushi-wa-yuusha-ni-narenai",
    "kill-the-lights",
    "king-of-gods",
    "lady-to-queen",
    "lazy-dungeon-master",
    "legend-of-ling-tian",
    "let-me-be-reborn",
    "library-of-heavens-path",
    "little-prodigal-alliance-head",
    "living-as-the-villainess-queen-novel",
    "living-with-a-temperamental-adonis-99-proclamations-of-love",
    "love-in-the-midst-of-mistaken-identities",
    "lovers-beyond-the-mirror",
    "lucia",
    "m-e-m-o-r-i-z-e",
    "marietta-hime-no-konrei",
    "medical-princess",
    "mistress-i-was-wrong",
    "mmorpg-rebirth-of-the-legendary-guardian",
    "mr-fu-i-really-love-you",
    "my-beautiful-teacher",
    "my-cold-and-elegant-ceo-wife",
    "my-sassy-crown-princess",
    "my-wife-is-a-beautiful-ceo",
    "mystical-journey",
    "nano-mashin",
    "national-school-prince-is-a-girl",
    "nine-yang-sword-saint",
    "one-birth-two-treasures-the-billionaires-sweet-love",
    "otherworldly-evil-monarch",
    "our-glamorous-time",
    "pampered-fei-brimming-with-cuteness",
    "peerless-dad",
    "peerless-martial-god",
    "perfect-secret-love-the-bad-new-wife-is-a-little-sweet",
    "pet-addiction-the-princes-desire-to-spoil-his-pet",
    "pharaohs-concubine",
    "predatory-marriage-novel",
    "pure-love-%e2%9c%95-insult-complex",
    "pursuit-of-the-truth",
    "quick-transmigrating-second-female-leads-counterattack",
    "raising-my-fiance-with-money",
    "reborn-as-a-dragon-girl-with-a-system",
    "reborn-the-godfather-has-fallen-for-me",
    "reincarnation-of-the-businesswoman-at-school",
    "release-that-witch",
    "remarried-empress-novel",
    "return-of-the-female-knight",
    "returning-from-the-immortal-world",
    "rich-young-mistress",
    "rolling-love",
    "saving-you-villain",
    "seirei-gensouki-spirit-chronicles",
    "she-becomes-glamorous-after-the-engagement-annulment",
    "shuras-wrath",
    "side-character-transmigrations-the-final-boss-is-no-joke",
    "so-pure-so-flirtatious",
    "star-crossed-lovers-the-ex-convict-and-the-white-rabbit",
    "stone-age-husband-raising-journal",
    "story-of-a-big-player-from-gangnam",
    "strongest-abandoned-son",
    "stubborn-love-of-a-roguish-scion",
    "stunning-edge",
    "sweet-love-1v1-spoiled-by-the-executive",
    "sweet-rustic-love-four-brothers-wife",
    "sweetest-top-actress-in-my-home",
    "sword-of-gluttony-queen",
    "tales-of-the-reincarnated-lord",
    "tempest-of-the-stellar-war",
    "tensei-shitara-slime-datta-ken-wn",
    "the-99th-divorce",
    "the-anarchic-consort",
    "the-baby-isnt-yours",
    "the-beautiful-wife-of-the-whirlwind-marriage",
    "the-death-mage-who-doesnt-want-a-fourth-time",
    "the-demonic-king-chases-his-wife-the-rebellious-good-for-nothing-miss",
    "the-devil-who-breaks-my-neck",
    "the-distinguished-cute-master",
    "the-divine-physicians-overbearing-wife",
    "the-doctress-with-healing-hands",
    "the-dreamer-in-the-spring-boudoir",
    "the-duchess-and-the-devil",
    "the-dukes-imposter-sister",
    "the-editor-is-the-novels-extra",
    "the-empress-livestream",
    "the-evil-prince-and-his-precious-wife-the-sly-lady",
    "the-former-wife-of-invisible-wealthy-man",
    "the-founder-of-diabolism",
    "the-great-wish",
    "the-landlady-and-the-amnesiac",
    "the-law-of-webnovels",
    "the-legend-of-chu-qiao-division-11s-princess-agent",
    "the-legendary-masters-wife",
    "the-magus-era",
    "the-male-lead-knelt-before-me",
    "the-male-leads-substitute-wife",
    "the-men-at-her-feet",
    "the-novels-villain",
    "the-reader-and-protagonist-definitely-have-to-be-in-true-love",
    "the-rebirth-of-the-malicious-empress-of-military-lineage",
    "the-rest-of-my-life-is-for-you",
    "the-silly-alchemist",
    "the-strongest-system",
    "the-villainess-lives-twice",
    "the-villainess-turns-the-hourglass",
    "the-villainous-celebrity-wife-of-the-ceo",
    "the-villains-love",
    "the-wizard-world",
    "the-world-online",
    "to-be-a-virtuous-wife",
    "to-my-dear-mr-huo",
    "trial-marriage-husband-need-to-work-hard",
    "true-martial-world",
    "two-faced-husband-have-some-decency",
    "versatile-mage",
    "war-sovereign-soaring-the-heavens",
    "when-the-counts-illegitimate-daughter-gets-married",
    "where-is-justice-for-the-villainess",
    "womanizing-mage",
    "world-war-iii",
    "young-master-gu-please-be-gentle",
    "your-majesty-i-want-you",
    "youve-got-the-wrong-house-villain",
    "zombie-sister-strategy",
  ]);
  const CLEAN_SLUGS = new Set([
    "1st-kiss-was-intentional",
    "2000-years-of-magic-history-in-my-head",
    "a-billion-stars-cant-amount-to-you",
    "a-monster-who-levels-up",
    "a-returners-magic-should-be-special",
    "a-star-reborn-the-queens-return",
    "a-world-worth-protecting",
    "abe-the-wizard",
    "after-returning-my-abilities-are-infinite",
    "akuyaku-reijou-wa-danna-sama-wo-yasesasetai",
    "auto-hunting",
    "avoid-the-protagonist",
    "baby-tyrant",
    "beloved-little-treasure",
    "bewitching-prince-spoils-his-wife-genius-doctor-unscrupulous-consort",
    "big-shot-little-jiaojiao-breaks-her-persona-again",
    "black-bellied-belle-demon-lord-bite-the-bait-please",
    "black-tech-internet-cafe-system",
    "coming-of-the-villain-boss",
    "common-sense-of-a-dukes-daughter",
    "daughter-of-the-emperor",
    "disciple-of-immortal",
    "divine-doctor",
    "douluo-dalu",
    "driver-of-the-beautiful-ceo",
    "eight-treasures-trousseau",
    "elite-doting-marriage-crafty-husband-aloof-cute-wife",
    "elixir-supplier",
    "emperor-of-solo-play",
    "emperor-of-steel",
    "empress-of-otherverse",
    "enchantress-amongst-alchemists-ghost-kings-wife",
    "every-vicious-woman-needs-a-loyal-man",
    "evil-emperors-poisonous-consort",
    "evil-emperors-wild-consort",
    "exclusive-property-mr-mus-favorite",
    "father-mother-escaped-again",
    "fierce-ex-wife-president-please-be-careful",
    "forced-to-date-a-big-shot",
    "forget-my-husband-ill-go-make-money",
    "genius-summoner",
    "ghostly-masked-prince-xiao-pampering-and-spoiling-the-little-adorable-consort",
    "god-of-cooking",
    "god-of-fishing",
    "goddess-medical-doctor",
    "godly-empress-doctor",
    "godly-farmer-doctor-arrogant-husband-cant-afford-to-offend",
    "gourmet-food-supplier",
    "guide-the-villain-father-to-be-virtuous",
    "his-transmigrated-cannon-fodder-fiance",
    "how-to-divorce-the-male-lead",
    "how-to-live-as-the-enemy-prince",
    "how-we-love",
    "i-adopted-a-villainous-dad",
    "i-am-in-marvel",
    "i-am-the-monarch",
    "i-became-the-first-prince",
    "i-became-the-male-leads-sister",
    "i-became-the-wife-of-the-male-lead",
    "i-become-a-burdensome-child-after-transmigrating",
    "i-picked-up-the-second-male-lead-after-the-ending",
    "i-raised-an-obsessive-servant",
    "i-raised-the-beast-well",
    "i-said-make-my-abilities-average",
    "i-want-to-die-one-day-before-you",
    "i-was-a-porter",
    "if-the-deep-sea-forgets-you",
    "ill-become-the-tyrants-tutor",
    "im-a-villainess-but-so-popular",
    "im-done-being-your-best-friend",
    "immortal-mortal",
    "in-this-life-i-will-be-the-lord",
    "juliettas-dressup",
    "korean-idol",
    "kuma-kuma-kuma-bear",
    "lady-sus-revenge",
    "lifetime-of-bliss-and-contentment-with-you",
    "lord-chus-wife-is-wild",
    "lord-xue-ying",
    "master-meow",
    "mr-ceo-spoil-me-100-percent",
    "mr-tycoons-daring-wife",
    "mr-yuans-dilemma-cant-help-falling-in-love-with-you",
    "mrs-huo-is-a-crybaby",
    "my-crown-prince-consort-is-a-firecracker",
    "my-dad-is-the-galaxys-prince-charming",
    "my-dangerous-billionaire-husband",
    "my-disciple-died-yet-again",
    "my-master-disconnected-yet-again",
    "my-sweet-physician-wife-calls-the-shots",
    "my-wife-is-a-transmigrated-master-cultivator",
    "my-youth-began-with-him",
    "night-ranger",
    "north-x-northwest",
    "our-binding-love-my-gentle-tyrant",
    "paradise-of-demonic-gods",
    "petite-mother-of-four-big-shots",
    "princess-is-glamorous-in-modern-day",
    "queen-of-the-scalpel",
    "quick-transmigration-system-male-god-come-here",
    "raising-the-child-of-the-male-lead-boss",
    "rebirth-entertainment-my-cold-gentle-husband",
    "rebirth-of-an-idle-noblewoman",
    "rebirth-of-the-heavenly-empress",
    "rebirth-of-the-tyrants-pet",
    "rebirth-of-the-urban-immortal-cultivator",
    "rebirth-to-a-military-marriage-good-morning-chief",
    "reborn-femme-fatale-first-daughter",
    "reborn-little-girl-wont-give-up",
    "reincarnation-multi-skilled-goddess-is-so-beautiful",
    "reincarnation-of-the-strongest-sword-god",
    "reversing-life-with-legendary-skills",
    "secret-wardrobe-of-the-duchess",
    "seeking-happiness",
    "seven-unfortunate-lifetimes-all-thanks-to-a-single-moment-of-impulse",
    "shadow-queen",
    "she-became-a-heartbreaker-after-entering-the-novel",
    "shinrei-tantei-yakumo",
    "sinister-ex-girlfriend",
    "slow-prison-life",
    "so-youre-such-a-doctor-song",
    "solo-leveling",
    "sss-class-summoner",
    "strike-back-proud-goddess",
    "supernatural-girlfriend",
    "supreme-crazy-wife",
    "swallowed-star",
    "sweet-husband-pampers-his-wife",
    "the-bumpy-road-of-marriage-divorce-now-daddy",
    "the-bumpy-road-of-marriage-the-ex-wife-is-expecting",
    "the-ceos-villainess-childhood-friend",
    "the-devils-cage",
    "the-generals-genius-daughter",
    "the-generals-little-peasant-wife",
    "the-good-for-nothing-seventh-miss",
    "the-guidebook-for-villainesses",
    "the-heavily-armoured-noble-girl-monette-how-to-break-a-curse-you-dont-remember-casting",
    "the-heir-is-here",
    "the-kind-older-sister-is-no-more",
    "the-king-of-hells-genius-pampered-wife",
    "the-kings-avatar",
    "the-ladys-facade-was-ruined",
    "the-lazy-swordsman",
    "the-legendary-moonlight-sculptor",
    "the-long-awaited-mr-han",
    "the-male-leads-villainess-fiancee",
    "the-physicist-wife-who-overturned-the-world",
    "the-president-is-being-shameless-again",
    "the-protagonists-are-murdered-by-me",
    "the-queen-of-everything",
    "the-real-young-misss-secret-identities-revealed",
    "the-royals-cute-little-wife",
    "the-side-characters-hidden-boss",
    "the-skill-maker",
    "the-strongest-gene",
    "the-tutorial-is-too-hard",
    "the-tyrants-beloved-doll",
    "the-villainess-wants-to-be-a-sidekick",
    "the-villainess-will-leave-without-any-regrets",
    "the-villains-redemption",
    "the-villains-sister-suffers-today",
    "this-earth-is-a-bit-fearsome",
    "this-mc-is-kickass",
    "transmigration-i-became-the-daughter-of-a-family-of-villains",
    "trapped-in-a-typical-idol-drama",
    "treasure-hunt-tycoon",
    "undefeated-god-of-war",
    "venerated-venomous-consort",
    "villainess-and-the-stalker",
    "violet-evergarden",
    "when-a-snail-falls-in-love",
    "wife-is-fierce-dont-mess-with-her",
    "world-of-cultivation",
    "ze-tian-ji",
  ]);
  /* SNAPSHOT:END */

  const responseCache = new Map();
  const safetyCache = new Map();
  const chapterListCache = new Map();
  let nextRequestAt = 0;

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', hellip: "...", ldquo: "\u201c", rdquo: "\u201d", lsquo: "\u2018", rsquo: "\u2019", ndash: "\u2013", mdash: "\u2014" };
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeCodePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_, decimal) => safeCodePoint(parseInt(decimal, 10)))
      .replace(/&([a-z]+);/gi, (match, name) => (Object.prototype.hasOwnProperty.call(named, name.toLowerCase()) ? named[name.toLowerCase()] : match));
  }

  function safeCodePoint(code) {
    try {
      return String.fromCodePoint(code);
    } catch (_) {
      return "";
    }
  }

  function stripHTML(value) {
    return decodeEntities(
      String(value || "")
        .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
        .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
        .replace(/<br\s*\/?\s*>/gi, "\n")
        .replace(/<[^>]+>/g, " "),
    )
      .replace(/[ \t\u00a0]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }

  function attribute(tag, name) {
    const match = String(tag || "").match(new RegExp(`\\b${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, "i"));
    return match ? decodeEntities(match[2].trim()) : "";
  }

  function absoluteURL(value) {
    const input = String(value || "").trim();
    if (!input) return "";
    try {
      const url = new URL(input, BASE_URL);
      if (url.protocol !== "https:" || (url.hostname !== HOST && !url.hostname.endsWith(`.${HOST}`))) return "";
      return url.toString();
    } catch (_) {
      return "";
    }
  }

  function normalizeSlug(value) {
    const input = String(value || "").trim();
    const match = input.match(/^(?:https:\/\/(?:www\.)?lightnovelheaven\.com)?\/?series\/([a-z0-9][a-z0-9%-]{0,199})(?:\/.*)?$/i);
    const slug = (match ? match[1] : input.replace(/^\/+|\/+$/g, "")).toLowerCase();
    if (!/^[a-z0-9][a-z0-9%-]{0,199}$/.test(slug)) throw new Error("Invalid LightNovelHeaven series identifier.");
    return slug;
  }

  // A chapter id is "<series-slug>/<chapter-path>". The series slug is always the one that is
  // safety-checked before any text is returned, so a crafted id cannot borrow another title's check.
  function chapterReference(value) {
    const input = String(value || "").trim();
    const match = input.match(/^(?:https:\/\/(?:www\.)?lightnovelheaven\.com\/series\/)?([a-z0-9][a-z0-9%-]{0,199})\/([a-z0-9][a-z0-9%-]{0,119}(?:\/[a-z0-9][a-z0-9%-]{0,119}){0,2})\/?$/i);
    if (!match) throw new Error("Invalid LightNovelHeaven chapter identifier.");
    return { slug: match[1].toLowerCase(), path: match[2].toLowerCase() };
  }

  function isChallengePage(body) {
    const page = String(body || "").toLowerCase();
    const head = page.match(/<head\b[\s\S]*?<\/head>/i)?.[0] || page.slice(0, 16 * 1024);
    return /<title\b[^>]*>[\s\S]*?(?:just a moment|attention required|checking your browser|access denied)/i.test(head)
      || /cf-chl-|cf-turnstile|challenge-platform|verify you are human/i.test(head);
  }

  async function responseText(response) {
    if (!response) return "";
    if (typeof response.text === "function") {
      const body = await response.text();
      if (typeof body === "string") return body;
    }
    return typeof response.body === "string" ? response.body : "";
  }

  async function waitForRequestSlot() {
    const now = Date.now();
    const delay = Math.max(0, nextRequestAt - now);
    nextRequestAt = Math.max(nextRequestAt, now) + REQUEST_INTERVAL_MS;
    if (delay > 0) await sleep(delay);
  }

  function cacheGet(url) {
    if (!responseCache.has(url)) return "";
    const value = responseCache.get(url);
    responseCache.delete(url);
    responseCache.set(url, value);
    return value;
  }

  function cacheSet(url, body) {
    responseCache.delete(url);
    responseCache.set(url, body);
    while (responseCache.size > MAX_CACHED_RESPONSES) responseCache.delete(responseCache.keys().next().value);
  }

  // Returns the body, or null for an HTTP 404 when options.allow404 is set.
  async function request(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error("LightNovelHeaven requires the fetchv2 bridge.");
    const method = options.method || "GET";
    const cacheable = method === "GET" && options.cacheable !== false;
    if (cacheable) {
      const cached = cacheGet(url);
      if (cached) return cached;
    }
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1500);
      try {
        await waitForRequestSlot();
        const response = await globalThis.fetchv2(
          url,
          { ...DEFAULT_HEADERS, ...(options.headers || {}) },
          method,
          options.body || null,
          { followRedirects: true, maxBytesHint: options.maxBytesHint || 2 * 1024 * 1024, responseClass: options.responseClass || "html" },
        );
        const status = Number(response && response.status);
        if (status === 404 && options.allow404) return null;
        if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
          lastError = new Error(`LightNovelHeaven request failed with HTTP ${status || "error"}.`);
          if (!RETRYABLE_STATUS.has(status)) break;
          continue;
        }
        if (response.bodyDropped) throw new Error("LightNovelHeaven response exceeded the app size limit.");
        const body = await responseText(response);
        if (!body) throw new Error("LightNovelHeaven returned an empty response.");
        if (isChallengePage(body)) throw new Error("LightNovelHeaven requires browser verification.");
        if (cacheable) cacheSet(url, body);
        return body;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
      }
    }
    throw lastError || new Error("LightNovelHeaven request failed.");
  }

  // ---- content gate -------------------------------------------------------------------------

  function genreKey(value) {
    return stripHTML(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  function hasBlockedGenre(labels) {
    return (labels || []).some((label) => BLOCKED_GENRES.has(genreKey(label)));
  }

  function hasExplicitMarker(...texts) {
    return texts.some((text) => EXPLICIT_PATTERN.test(String(text || "").replace(/[_\-]+/g, " ")));
  }

  // Cards: unknown genre info means unsafe.
  function cardAllowed(card) {
    if (!card.genres.length) return false;
    if (hasBlockedGenre(card.genres)) return false;
    if (HIDDEN_SLUGS.has(card.slug)) return false;
    return !hasExplicitMarker(card.title);
  }

  // Full verdict from a parsed title page.
  function detailsAllowed(details) {
    if (!details.genres.length) return false;
    if (hasBlockedGenre(details.genres) || hasBlockedGenre(details.tags)) return false;
    if (HIDDEN_SLUGS.has(details.id)) return false;
    return !hasExplicitMarker(details.title, details.description, details.tags.join(" "));
  }

  // ---- parsing ------------------------------------------------------------------------------

  function parseCards(html) {
    const cards = [];
    const seen = new Set();
    const parts = String(html || "").split(/<div class="row c-tabs-item__content/i).slice(1);
    for (const part of parts) {
      const link = part.match(/<h3\b[^>]*>\s*<a\b([^>]*)>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      const href = attribute(`<a ${link[1]}>`, "href");
      let slug;
      try {
        slug = normalizeSlug(href);
      } catch (_) {
        continue;
      }
      if (seen.has(slug)) continue;
      const title = stripHTML(link[2]);
      if (!title) continue;
      const genreBlock = part.match(/mg_genres[\s\S]*?<div class="summary-content">([\s\S]*?)<\/div>/i)?.[1] || "";
      const genres = [...genreBlock.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)].map((match) => stripHTML(match[1])).filter(Boolean);
      const imageTag = part.match(/<img\b[^>]*>/i)?.[0] || "";
      const image = absoluteURL(attribute(imageTag, "data-src") || attribute(imageTag, "src"));
      seen.add(slug);
      cards.push({ slug, title, genres, image });
    }
    return cards;
  }

  function itemFor(card) {
    return { id: card.slug, href: `${BASE_URL}/series/${card.slug}/`, title: card.title, image: card.image };
  }

  function parseDetails(html, slug) {
    const body = String(html || "");
    const title = stripHTML(body.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1])
      || decodeEntities(body.match(/<meta\b[^>]*property=(["'])og:title\1[^>]*>/i)?.[0] ? attribute(body.match(/<meta\b[^>]*property=(["'])og:title\1[^>]*>/i)[0], "content") : "");
    if (!title) throw new Error("LightNovelHeaven title page was unavailable.");
    const canonical = attribute(body.match(/<link\b[^>]*rel=(["'])canonical\1[^>]*>/i)?.[0], "href");
    if (canonical) {
      let canonicalSlug = "";
      try {
        canonicalSlug = normalizeSlug(canonical);
      } catch (_) {
        canonicalSlug = "";
      }
      if (canonicalSlug && canonicalSlug !== slug) throw new Error("LightNovelHeaven title page does not match the requested series.");
    }
    const region = (name) => body.match(new RegExp(`class=(["'])${name}\\1[^>]*>([\\s\\S]*?)</div>`, "i"))?.[2] || "";
    const links = (block) => [...String(block).matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)].map((match) => stripHTML(match[1])).filter(Boolean);
    const genres = links(region("genres-content"));
    const tags = links(region("tags-content"));
    const author = links(region("author-content")).join(", ");
    const statusBlock = body.match(/<h5>\s*Status\s*<\/h5>[\s\S]*?<div class="summary-content">([\s\S]*?)<\/div>/i)?.[1] || "";
    const summaryHTML = body.match(/<div\b[^>]*class=(["'])[^"']*\bsummary__content\b[^"']*\1[^>]*>([\s\S]*?)(?:<!-- CONTENT END|<\/div>\s*<\/div>)/i)?.[2] || "";
    const paragraphs = [...summaryHTML.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map((match) => stripHTML(match[1])).filter(Boolean);
    const description = (paragraphs.length ? paragraphs.join("\n\n") : stripHTML(summaryHTML))
      .replace(/^Read\s+.+?\s+on\s+LightNovelHeaven\s*\.?\s*/i, "")
      .trim();
    const imageTag = body.match(/<div\b[^>]*class=(["'])summary_image\1[\s\S]*?<img\b[^>]*>/i)?.[0]?.match(/<img\b[^>]*>/i)?.[0] || "";
    const image = absoluteURL(attribute(imageTag, "data-src") || attribute(imageTag, "src") || attribute(body.match(/<meta\b[^>]*property=(["'])og:image\1[^>]*>/i)?.[0], "content"));
    return {
      id: slug,
      href: `${BASE_URL}/series/${slug}/`,
      title,
      author,
      status: stripHTML(statusBlock),
      image,
      description,
      genres,
      tags,
    };
  }

  // Live title check, cached for the session. Throws when the title is blocked or unverifiable.
  async function verifiedDetails(slug) {
    if (HIDDEN_SLUGS.has(slug)) throw new Error("LightNovelHeaven title is unavailable under the module safety filter.");
    if (safetyCache.has(slug)) {
      const cached = safetyCache.get(slug);
      if (cached.error) throw new Error(cached.error);
      return cached.details;
    }
    const html = await request(`${BASE_URL}/series/${slug}/`, { maxBytesHint: 2 * 1024 * 1024 });
    const details = parseDetails(html, slug);
    if (!detailsAllowed(details)) {
      safetyCache.set(slug, { error: "LightNovelHeaven title is unavailable under the module safety filter." });
      throw new Error("LightNovelHeaven title is unavailable under the module safety filter.");
    }
    safetyCache.set(slug, { details });
    return details;
  }

  // Filters a page of cards: blocked/hidden never show; snapshot-clean show; unknown get a bounded live check.
  async function visibleItems(cards, budget) {
    const items = [];
    for (const card of cards) {
      if (!cardAllowed(card)) continue;
      if (CLEAN_SLUGS.has(card.slug) || safetyCache.get(card.slug)?.details) {
        items.push(itemFor(card));
        continue;
      }
      if (budget.remaining <= 0) continue;
      budget.remaining -= 1;
      try {
        await verifiedDetails(card.slug);
        items.push(itemFor(card));
      } catch (_) {
        // blocked or unreachable: hidden
      }
    }
    return items;
  }

  function listingURL(query, order, page) {
    const params = [];
    params.push(`s=${encodeURIComponent(query)}`);
    params.push("post_type=wp-manga");
    if (order) params.push(`m_orderby=${order}`);
    const prefix = page > 1 ? `/page/${page}/` : "/";
    return `${BASE_URL}${prefix}?${params.join("&")}`;
  }

  // One app page spans `span` site pages (12 cards each) so that hidden titles do not leave pages nearly empty.
  // With `probe`, up to MAX_PROBES later site pages are read (without live checks) so hasMore is only true
  // when a later page really has a visible title.
  async function listing(query, order, page, span = PAGE_SPAN, probe = true) {
    const budget = { remaining: MAX_LIVE_CHECKS };
    const items = [];
    const seen = new Set();
    let hasMore = false;
    let lastSitePage = (page - 1) * span;
    let exhausted = false;
    for (let offset = 0; offset < span; offset += 1) {
      const sitePage = (page - 1) * span + offset + 1;
      const html = await request(listingURL(query, order, sitePage), { allow404: true });
      if (html === null) {
        exhausted = true;
        break;
      }
      lastSitePage = sitePage;
      const cards = parseCards(html);
      if (cards.length < 12 || !/navigation-ajax|load-ajax/i.test(html)) {
        exhausted = true;
      }
      for (const item of await visibleItems(cards, budget)) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          items.push(item);
        }
      }
      if (exhausted) break;
    }
    if (exhausted) return { items, hasMore: false };
    if (!probe) return { items, hasMore: true };
    for (let offset = 1; offset <= MAX_PROBES; offset += 1) {
      const html = await request(listingURL(query, order, lastSitePage + offset), { allow404: true });
      if (html === null) break;
      const cards = parseCards(html);
      if (cards.some((card) => cardAllowed(card) && CLEAN_SLUGS.has(card.slug))) {
        hasMore = true;
        break;
      }
      if (cards.length < 12) break;
    }
    return { items, hasMore };
  }

  async function searchResults(query, page = 1) {
    const text = String(query || "").trim();
    const requestedPage = Math.max(1, Math.min(20, Number(page) || 1));
    if (!text || text.startsWith("__feed:")) {
      const key = text.replace(/^__feed:/, "").toLowerCase();
      const feed = FEEDS[key] || FEEDS.popular;
      return listing("", feed.order, requestedPage);
    }
    if (hasExplicitMarker(text)) return { items: [], hasMore: false };
    return listing(text.slice(0, 120), "", requestedPage);
  }

  async function extractDetails(id) {
    const slug = normalizeSlug(id);
    const details = await verifiedDetails(slug);
    return {
      id: details.id,
      href: details.href,
      title: details.title,
      author: details.author,
      status: details.status,
      image: details.image,
      description: details.description,
      genres: details.genres,
    };
  }

  function numberFromChapter(title, path, fallback) {
    const fromTitle = String(title || "").match(/\bchapter\s+([0-9]+(?:\.[0-9]+)?)/i);
    if (fromTitle) return Number(fromTitle[1]);
    const fromPath = String(path || "").match(/chapter-([0-9]+)(?:-([0-9]+))?/i);
    if (fromPath) return Number(fromPath[2] ? `${fromPath[1]}.${fromPath[2]}` : fromPath[1]);
    return fallback;
  }

  function chaptersFromHTML(html, slug) {
    const chapters = [];
    const seen = new Set();
    const prefix = `/series/${slug}/`;
    for (const item of String(html || "").matchAll(/<li\b[^>]*class=(["'])[^"']*\bwp-manga-chapter\b[^"']*\1[^>]*>([\s\S]*?)<\/li>/gi)) {
      const link = item[2].match(/<a\b([^>]*)>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      let url;
      try {
        url = new URL(attribute(`<a ${link[1]}>`, "href"), BASE_URL);
      } catch (_) {
        continue;
      }
      if (url.protocol !== "https:" || url.hostname !== HOST) continue;
      const pathname = url.pathname.toLowerCase();
      if (!pathname.startsWith(prefix)) continue;
      const chapterPath = pathname.slice(prefix.length).replace(/\/+$/, "");
      if (!/^[a-z0-9][a-z0-9%-]*(?:\/[a-z0-9][a-z0-9%-]*){0,2}$/.test(chapterPath)) continue;
      const id = `${slug}/${chapterPath}`;
      if (seen.has(id)) continue;
      if (/\blocked\b|premium|\bcoins?\b/i.test(item[0])) continue;
      seen.add(id);
      const title = stripHTML(link[2]) || chapterPath;
      const date = stripHTML(item[2].match(/<span\b[^>]*class=(["'])chapter-release-date\1[^>]*>([\s\S]*?)<\/span>/i)?.[2] || "");
      chapters.push({ id, href: `${BASE_URL}${prefix}${chapterPath}/`, title, releaseDate: date || undefined, language: "en" });
    }
    chapters.reverse();
    return chapters.map((chapter, index) => ({ ...chapter, number: numberFromChapter(chapter.title, chapter.id, index + 1) }));
  }

  async function extractChapters(id) {
    const slug = normalizeSlug(id);
    await verifiedDetails(slug);
    if (chapterListCache.has(slug)) return chapterListCache.get(slug);
    const html = await request(`${BASE_URL}/series/${slug}/ajax/chapters/`, {
      method: "POST",
      headers: { "X-Requested-With": "XMLHttpRequest", Referer: `${BASE_URL}/series/${slug}/` },
      maxBytesHint: 4 * 1024 * 1024,
    });
    const chapters = chaptersFromHTML(html, slug);
    if (!chapters.length) throw new Error("LightNovelHeaven returned no chapters for this title.");
    chapterListCache.set(slug, chapters);
    if (chapterListCache.size > 8) chapterListCache.delete(chapterListCache.keys().next().value);
    return chapters;
  }

  async function extractText(reference) {
    const { slug, path } = chapterReference(reference);
    await verifiedDetails(slug);
    const html = await request(`${BASE_URL}/series/${slug}/${path}/`, { cacheable: false, maxBytesHint: MAX_TEXT_BYTES, headers: { Referer: `${BASE_URL}/series/${slug}/` } });
    // Ownership: the chapter page must belong to the title that was just checked.
    const crumbs = [...html.matchAll(/<a\b[^>]*href=(["'])([^"']*\/series\/[^"']+)\1/gi)].map((match) => match[2]);
    const owned = (() => {
      const canonical = attribute(html.match(/<link\b[^>]*rel=(["'])canonical\1[^>]*>/i)?.[0], "href");
      if (canonical) {
        try {
          return normalizeSlug(canonical) === slug;
        } catch (_) {
          return false;
        }
      }
      return crumbs.some((href) => {
        try {
          return normalizeSlug(href) === slug;
        } catch (_) {
          return false;
        }
      });
    })();
    if (!owned) throw new Error("LightNovelHeaven chapter does not belong to the requested series.");
    const container = html.match(/<div\b[^>]*class=(["'])[^"']*\btext-left\b[^"']*\1[^>]*>([\s\S]*?)<\/div>\s*(?:<!--[\s\S]*?-->\s*)*(?:<div\b[^>]*class=(["'])[^"']*(?:code-block|nav-links|select-pagination|c-select-bottom)|<\/div>|<nav|<input)/i)?.[2]
      || html.match(/<div\b[^>]*class=(["'])[^"']*\btext-left\b[^"']*\1[^>]*>([\s\S]*?)<\/div>/i)?.[2];
    if (!container) throw new Error("LightNovelHeaven chapter text was unavailable.");
    const cleaned = container.replace(/<div\b[^>]*class=(["'])[^"']*code-block[^"']*\1[^>]*>[\s\S]*?<\/div>/gi, " ");
    const paragraphs = [...cleaned.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map((match) => stripHTML(match[1])).filter(Boolean);
    const text = (paragraphs.length ? paragraphs : [stripHTML(cleaned)]).join("\n\n").trim();
    if (text.length < 20) throw new Error("LightNovelHeaven chapter text was empty.");
    if (/^\s*(?:this chapter is (?:locked|premium)|please (?:log ?in|sign in)|unlock)/i.test(text) && text.length < 400) throw new Error("LightNovelHeaven chapter is locked.");
    if ((text.match(CHAPTER_EXPLICIT_PATTERN) || []).length >= CHAPTER_EXPLICIT_LIMIT) throw new Error("LightNovelHeaven chapter is unavailable under the module safety filter.");
    if (new TextEncoder().encode(text).byteLength > MAX_TEXT_BYTES) throw new Error("LightNovelHeaven chapter text exceeds the app size limit.");
    const heading = stripHTML(html.match(/<h1\b[^>]*id=(["'])chapter-heading\1[^>]*>([\s\S]*?)<\/h1>/i)?.[2]);
    const title = heading.includes(" - ") ? heading.slice(heading.lastIndexOf(" - ") + 3).trim() : path.replace(/\//g, " ");
    return { title: title || "Chapter", content: text };
  }

  async function discoveryHome() {
    const popular = await listing("", FEEDS.popular.order, 1, 3, false);
    const latest = await listing("", FEEDS.latest.order, 1, 1, false);
    return {
      sections: [
        { id: "popular", title: FEEDS.popular.title, items: popular.items },
        { id: "latest", title: FEEDS.latest.title, items: latest.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const key = String(feedID || "").toLowerCase();
    const feed = FEEDS[key] ? key : "popular";
    return searchResults(`__feed:${feed}`, page);
  }

  globalThis.SynthetiqModule = { searchResults, extractDetails, extractChapters, extractText, discoveryHome, discoveryFeed };
  globalThis.searchResults = searchResults;
  globalThis.extractDetails = extractDetails;
  globalThis.extractChapters = extractChapters;
  globalThis.extractText = extractText;
  globalThis.discoveryHome = discoveryHome;
  globalThis.discoveryFeed = discoveryFeed;
})();
