"use strict";

(() => {
  // SingManga (sing-manga.com, Thai): WordPress MangaThemesia theme, plain
  // server-rendered HTML.
  //
  //   listings   GET /manga/?order=popular|update&page=N
  //   search     GET /?s=<query>  and  /page/N/?s=<query>
  //   title      GET /manga/<slug>/
  //   chapter    GET /<chapter-slug>/   (page images in ts_reader.run({...}))
  //
  // No paid or locked chapters were seen, but the lock guard is kept, and a
  // reader page marked "protected" or "is_novel" is refused.
  const NAME = "SingManga";
  const BASE_URL = "https://www.sing-manga.com";
  const HOST_PATTERN = "(?:www\\.)?sing-manga\\.com";
  const SERIES_PATH = "manga";
  const NON_CHAPTER = /^(?:manga|manga-list|page|genres|bookmark|author|artist|feed|wp-.*|.*\.(?:php|xml|txt|json))$/i;
  const IMAGE_HOSTS = new Set(["img3.sing-manga.com", "img.sing-manga.com", "img3.slowmanga.net", "img.slowmanga.net", "image.slowmanga.net"]);
  const COVER_HOSTS = new Set(["www.sing-manga.com", "sing-manga.com"]);

  const DEFAULT_HEADERS = { Accept: "text/html,application/xhtml+xml", Referer: `${BASE_URL}/` };
  const IMAGE_HEADERS = { Accept: "image/avif,image/webp,image/*,*/*", Referer: `${BASE_URL}/` };
  // 403 and 429 are refusals: never retried.
  const RETRYABLE_STATUS = new Set([408, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 2;
  const MIN_REQUEST_SPACING = 1000;
  const GET_CACHE_TTL = 45_000;
  const MAX_UNKNOWN_LOOKUPS = 5;
  const MAX_HOME_LOOKUPS = 2;
  const VERDICT_TTL = 6 * 60 * 60 * 1000;
  const getCache = new Map();
  const verdicts = new Map();
  let lastRequestAt = 0;

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', rsquo: "\u2019", lsquo: "\u2018", hellip: "\u2026" };
    const codePoint = (code) => (code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "");
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => codePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_, decimal) => codePoint(parseInt(decimal, 10)))
      .replace(/&([a-z]+);/gi, (match, name) => named[name.toLowerCase()] || match);
  }

  function stripHTML(value) {
    return decodeEntities(
      String(value || "")
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
        .replace(/<br\s*\/?\s*>/gi, "\n")
        .replace(/<\/p>/gi, "\n")
        .replace(/<[^>]+>/g, " ")
        .replace(/&(?:amp;){2,}/gi, "&amp;"),
    )
      .replace(/[ \t\u00a0]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }

  function oneLine(value) {
    return stripHTML(value).replace(/\s+/g, " ").trim();
  }

  async function responseText(response) {
    if (!response) return "";
    if (typeof response.text === "function") return String(await response.text());
    return typeof response.body === "string" ? response.body : "";
  }

  function assertNotChallenge(body) {
    const head = String(body).slice(0, 6000);
    if (
      /<title>\s*(?:Just a moment|Attention Required|Access denied|Checking your browser)/i.test(head)
      || /cf-challenge|cf-turnstile|id="challenge-form"/i.test(head)
    ) {
      throw new Error(`${NAME} returned a bot-check page instead of content.`);
    }
  }

  async function fetchPage(url) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${NAME} requires the fetchv2 bridge.`);
    const cached = getCache.get(url);
    if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.body;
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1500);
      const wait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
      // Reserve the slot before waiting so parallel calls also stay spaced out.
      lastRequestAt = Math.max(Date.now(), lastRequestAt + MIN_REQUEST_SPACING);
      if (wait > 0) await sleep(wait);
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

  // Strict RFC 3986: anything outside the reserved/unreserved sets is escaped;
  // existing %XX escapes are kept, a stray % becomes %25.
  function encodeStrict(value) {
    return String(value)
      .replace(/%(?![0-9A-Fa-f]{2})/g, "%25")
      .replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/gu, (character) => encodeURIComponent(character));
  }

  function queryValue(value) {
    return encodeURIComponent(String(value)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  // Absolute https URL on one of the reviewed hosts, or "" for anything else.
  function hostedURL(value, hosts) {
    const input = decodeEntities(String(value || "").trim()).replace(/^(?:http:)?\/\//i, "https://");
    const url = encodeStrict(input);
    const host = (url.match(/^https:\/\/([^/?#:@]+)\//i) || [])[1];
    return host && hosts.has(host.toLowerCase()) ? url : "";
  }

  const SLUG = "[a-z0-9%][a-z0-9._~%-]*";
  function normalizedSeriesURL(value) {
    const match = encodeStrict(String(value || "").trim())
      .match(new RegExp(`^(?:https://${HOST_PATTERN})?/${SERIES_PATH}/(${SLUG})/?(?:[?#].*)?$`, "i"));
    if (match) return `${BASE_URL}/${SERIES_PATH}/${match[1].toLowerCase()}/`;
    throw new Error(`Invalid ${NAME} series identifier.`);
  }

  function normalizedChapterURL(value) {
    const match = encodeStrict(String(value || "").trim())
      .match(new RegExp(`^(?:https://${HOST_PATTERN})?/(${SLUG})/?(?:[?#].*)?$`, "i"));
    if (match && !NON_CHAPTER.test(match[1])) return `${BASE_URL}/${match[1].toLowerCase()}/`;
    throw new Error(`Invalid ${NAME} chapter identifier.`);
  }

  function slugOf(seriesURL) {
    return (String(seriesURL).match(new RegExp(`/${SERIES_PATH}/([^/?#]+)`)) || [])[1] || "";
  }

  // A row is free only when it links to a chapter and its markup (link targets,
  // titles and visible text removed) carries no lock/coin/price marker.
  function isLockedRow(row) {
    if (/data-coin|lockedChapterModal/i.test(row)) return true;
    const tags = (row.match(/<[^>]+>/g) || []).join(" ").replace(/\b(?:href|title|data-title|alt|src)\s*=\s*(["'])[\s\S]*?\1/gi, " ");
    return /\b(?:locked|lock|fa-lock|coins?|premium|price|paid|vip|early-access)\b/i.test(tags);
  }

  // --- content gate -----------------------------------------------------------
  // The site has a few adult titles, marked only by genre, and about half of its
  // titles carry no real genre at all (just "Manhwa"). A title without a real
  // genre cannot be judged, so it is hidden. Listing cards carry no genres, so
  // listings use a snapshot read from the site's own genre filters on
  // 27 Dec 2026: BLOCKED (adult genre, or picked out by hand review) and UNTAGGED
  // are hidden, SAFE is shown, and a newer title is checked on its own page (a few
  // per call, the rest stay hidden). Details, chapters and images always re-check
  // the live title page. Fails closed.
  const ADULT_GENRE_PATTERN = /adult|mature|smut|ecchi|erot|hentai|porn|nsfw|sexual|yaoi|yuri|sho[uj]+o.?ai|shou?nen.?ai|boys.?love|girls.?love|\b[bg]l\b|\blemon\b|loli|shota|doujin|harem|\bgore\b|ผู้ใหญ่|อีโร|ฮาเร็ม|ฮาเรม|ลามก|โป๊|เซ็ก[ซส]|หื่น|เฮ็?นไต|ติดเรท|เรท|เอ็?[จต]?จิ|ยาโอ[ยอ]|ยูริ|ชายรักชาย|หญิงรักหญิง|โลลิ|โชตะ|โดจิน|^(?:นิยาย|การ์ตูน|มังงะ)?\s?วาย$/i;
  const ADULT_TITLE_PATTERN = /hentai|porn|\bsex(?:y|ual|ually)?\b|erotic|\bnsfw\b|\becchi\b|lolicon|shotacon|uncensored|\bmilf\b|\bharem\b|อีโรติก|ฮาเร็ม|ฮาเรม|ลามก|โป๊|เซ็ก[ซส]|หื่น|เฮ็?นไต|ติดเรท|โลลิ|โดจิน/i;
  const ADULT_DESCRIPTION_PATTERN = /(?:สำหรับ|เฉพาะ|เนื้อหา|การ์ตูน|มังงะ|ฉาก)\s?ผู้ใหญ่|เนื้อหา(?:ทางเพศ|ล่อแหลม)|ติดเรท|อีโรติก|ลามก|โป๊|เซ็ก[ซส]|เฮ็?นไต|hentai|\bporn\b|\bsmut\b|\becchi\b|\bnsfw\b|(?:mature|adult|explicit|sexual) content/i;
  const AGE_MARK_PATTERN = /(?:^|[^0-9])(?:18|19|20|21)\s*\+|\+\s*(?:18|19|21)(?![0-9])|\br-?1[89]\b|อายุต่ำกว่า\s*(?:18|20)/i;
  const NOT_A_GENRE = /^(?:manga|manhwa|manhua|manha|comic|one shot|มังงะ|มังฮวา|มังฮัว|หมวดหมู่:?|[-\s]*)$/i;
  const ALLOWED_TYPES = new Set(["manga", "manhwa", "manhua", "comic"]);
  const SNAPSHOT_BLOCKED = new Set(`
%e0%b8%a1%e0%b8%ab%e0%b8%b2%e0%b9%80%e0%b8%97%e0%b8%9e%e0%b9%81%e0%b8%ab%e0%b9%88%e0%b8%87%e0%b8%a7%e0%b8%b4%e0%b8%ab%e0%b8%b2%e0%b8%a3%e0%b9%80%e0%b8%97%e0%b8%b5%e0%b8%a2%e0%b8%99%e0%b8%ab%e0%b8%a5
a-rank-party-wo-ridatsu-shita-ore-wa-moto-oshiego-tachi-to-meikyuu-shinbu-wo-mezasu
akai-kiri-no-naka-kara
buta-no-fukushuu
carnivore-high-school
changing-the-genre-from-angst-to-heartwarming
childhood-friend-complex
dame-ningen-no-itoshikata
devil-summoner-i-am-the-abyss-lord
doomsday-ruthless-man-hoarding-trillions-of-supplies-at-the-beginning-1
dungeon-defense
fated-to-be-loved-by-villains
friends-shouldnt-act-this-way
helltaker
high-society
how-to-tame-a-beast
i-accidentally-seduced-the-male-leads-younger-brother
i-am-the-fated-villain
i-am-trying-to-end-this-possession
i-listened-to-my-husband-and-brought-in-a-lover
i-really-dont-want-to-be-reborn
im-the-ex-girlfriend-of-a-soldier
invincible-mumu
king-from-hell
king-star-emperor
level-drain-zettai-musou-no-boukensha
love-baby-girl-devil
love-letter-from-the-future
malevolent-dragon-i-dont-want-to-have-any-more-children-with-you
martial-evolution-start-by-awakening-the-king-of-monsters
moralless-scandal
mr-zombie
my-disciples-cultivate-while-i-slack-off
my-husband-was-clearly-a-paladin
my-master-only-breaks-through-every-time-the-limit-is-reached
my-once-enemy-sister-now-cherishes-me
namaiki-na-gal-ane-wo-wakaraseru-hanashi
obsidian-bride
reborn-after-the-eight-empresses-betrayed-me-now-ill-make-them-regret-it
secret-lady
shut-up-evil-dragon-i-dont-want-to-raise-a-child-with-you-anymore
the-beginning-after-the-end
the-emperors-sleepless-nights
the-fox-eyed-villain-of-the-demon-academy
the-maid-no-longer-desires-her-master
the-primordial-world-starting-by-taking-the-minghe-as-my-adopted-stepdaughter
the-second-eunuch-regains-his-manhood
the-tyrants-tranquilizer
this-life-as-a-villain
to-my-husbands-mistress
viewers-choice-the-dating-show
wasnt-i-the-female-lead-of-a-regret-novel
`.trim().split("\n"));
  const SNAPSHOT_UNTAGGED = new Set(`
a-painter-who-draws-dungeons
a-princess-who-reads-fortune
a-slave-of-rubelfast
a-strong-man-who-came-out-of-a-mental-hospital
absolute-domination-at-level-0-with-my-analysis-skill
absolute-martial-arts
after-a-million-years-of-idle-time-i-woke-up-and-became-a-god
after-becoming-financially-free-they-offered-their-loyalty
after-breaking-off-the-relationship-all-my-summoned-beasts-were-dark-creatures
after-breaking-up-with-the-school-beauty-i-became-a-martial-arts-master
after-signing-in-for-30-days-i-can-annihilate-stars
ah-hyeong-sanpa
ah-its-wonderful-to-be-alive
akari-the-last-boss-girl
all-demons-are-my-servants
an-animal-hospital-in-the-border-area
an-apocalypse-needs-a-veteran
ankle-breaker
apocalyptic-farmig
arcane-sniper
arctic-cold-war
aristocrats-revenge
as-an-immortal-i-only-practice-forbidden-arts
aura-recovery-i-get-a-new-skill-everyday
avenger-of-mystical-eyes-blood-parasite
aza
b-rank-adventurer-with-an-evil-look-becomes-a-daddy-to-the-protagonist-and-his-childhood-friends
baby-pharmacist-princess
baby-prisoner-of-the-winter-castle
battle-slime
be-the-actor
beast-taming-evolution
become-the-strongest-hero-through-the-cheat-system
becoming-a-god-starting-as-water-monkey
becoming-immortal-by-paying-cash
becoming-necromancer-god-through-a-skeleton-clone
being-a-maid-is-better-than-being-a-princess
biography-of-a-novice-warrior
black-corporation-joseon
black-haired-tactical-genius-1
blade-of-retribution
book-of-the-dead
boss-in-school
boxer-kali
break-through-all-the-worlds-with-one-force
brother-am-i-cute
call-of-the-spear
cashmonger-of-mangem
castle-2-pinnacle
cataclysm-hunter-i-have-an-experience-point-system
catastrophic-priest
centuria
cheolsu-saves-the-world
childhood-friend-zenith
chronicle-of-runes
chronicles-of-the-reincarnated-demon-god
chu-chen-the-trash-son-in-law
city-god-level-grandmaster
civil-servant-hunters-s-class-resignation-log
codename-anastasia
colosseum
da-ming-i-killed-the-enemy-to-level-up
damn-demonic-swords
daxiangwuxing-taoist
day-of-confinement
deadly-strong
death-speed
debuff-master
defend-your-territory-with-trained-monsters
demon-villian-found-zombies
desire-village
divine-perspective
doctors-rebirth
dog-money-millions-millions-millions
dominate-the-three-realms
dr-money-millions-millions-millions
dragon-devouring-mage
drawing-saikyou-mangaka-wa-oekaki-skill-de-isekai-musou-suru
dungeon-games-the-ex-corporate-slave-dominates-with-the-ultimate-job-trickster
dungeon-gourmet
dungeon-reset
eldest-senior-lee-huis-second-chance-in-life
eldomia-era-the-reincarnated-vengeful
eternal-god-king
everlasting-god-of-sword
f-class-destiny-hunter
father-i-wont-do-anything
fist-demon-of-mount-hua
flash-sword
forging-an-industrial-empire-in-a-magical-world
formless-form
from-goblin-to-goblin-god
frozen-apocalypse-i-stockpiled-100-billion-supplies
frozen-apocalypse-no-chance-of-survival
furubo-a-must-not-miss-life-of-a-god-in-another-world-even-once
genesis-of-the-battle-god
genius-archers-streaming
genius-hitter-hits-fastball
genius-teacher-system
get-some-honey-by-copying-skills
ghost-story-club-remake
global-awakening-im-a-necromancer-and-i-alone-am-a-disaster
global-beast-tamer-i-can-see-the-path-of-evolution
global-horror-i-activated-a-cheat-custom-mall
god-game
god-money-millions-millions-millions
god-tier-extras-ultimate-guide
gods-contempt
gods-of-all-people-i-sacrificed-hundreds-of-millions-of-living-beings-to-become-a-god
golden-print
grand-general
grand-warlock-streamer
guardian-of-the-witchs-prison
half-blood
han-dae-sung-that-returned-from-hell
hello-veterinarian
hidden-dragon-in-the-city
high-martial-arts-sweeping-through-three-thousand
high-school-musical-genius-is-paganini-reincarnated
honestly-this-13th-regression-is-getting-tough
how-to-live-as-a-tyrants-spoiled-brat
how-to-survive-as-a-maid-in-a-horror-game
how-to-survive-as-a-martial-world-civil-servant
how-to-survive-as-the-devils-daughter
hunter-academy-is-battle-god
i-am-drako-majstor
i-am-the-agent-of-haunted-houses
i-am-the-pinnacle-of-medicine-and-martial-arts
i-became-a-cheat-level-skill-thief
i-became-a-genius-at-the-academy-in-a-world-where-magic-reigns-supreme
i-became-a-humans-daughter
i-became-a-wizard-in-a-medieval-fantasy-world
i-became-the-academy-villains-daughter
i-became-the-male-leads-female-friend
i-became-the-supreme-martial-god-through-dream-reincarnation
i-became-the-ultimate-necromancer-through-the-cursed-skill-undeadification
i-became-the-villain-the-hero-is-obsessed-with
i-became-the-youngest-disciple-of-the-mount-hua-sect
i-became-the-youngest-prince-in-the-novel
i-became-unrivaled-by-converting-10000-skills-into-a-top-tier-skill
i-can-evolve-everything
i-can-infinite-epiphany
i-can-see-the-restricted-area-rules
i-cant-be-the-sword-god
i-contracted-myself
i-created-a-salvation-organization
i-cultivated-to-become-a-god-in-the-city
i-dominate-the-apocalypse-by-cultivating-immortality
i-got-the-weakest-class-but-i-rule-the-scourge
i-have-a-god-of-dragons
i-have-an-sss-rank-trait-but-i-want-a-normal-life
i-kill-to-be-god
i-m-having-fun-in-the-world-of-mysteries
i-made-a-contract-with-the-evil-king
i-need-sponsorship
i-need-to-raise-my-sister-right
i-owe-billions-in-debt-so-i-was-forced-to-work-for-an-evil-god
i-play-the-horror-world-as-a-simulation-game
i-played-the-role-of-the-adopted-daughter-too-well
i-quit-the-heros-party
i-really-dont-want-to-learn-forbidden-spells
i-regressed-as-the-duke
i-rely-on-ocd-to-become-the-king
i-returned-as-an-fff-class-witch-doctor
i-simply-cared-for-my-frail-dad
i-swallowed-the-heavenly-demon
i-upset-millions-of-cultivators
i-use-my-muscles-to-dominate-the-world-of-cultivating-immortals
i-was-reborn-as-the-villainess-father-and-i-need-xxx-to-survive
i-went-full-harem-to-save-seven-villainesses
i-wont-pick-up-the-trash-i-threw-away-again
ijin-tensei-gokoku-warfare
ill-retire-after-saving-the-world
im-a-rich-tycoon-so-being-a-scumbag-makes-perfect-sense
im-a-tycoon-in-the-other-world
im-an-evil-god
im-doomed-if-they-become-obsessed
im-going-to-steal-from-today
im-not-a-regressor
im-really-not-the-demon-gods-lackey
im-really-not-the-villain
im-the-boss-in-magic-moon
immortal-cultivation-is-just-like-this
immortal-cultivation-with-pills-paid-by-cash-will-only-lead-to-immortality
immortal-fairy-please-listen-to-my-explanation
immortal-maniac
immortal-swordsman-in-the-reverse-world
infinite-awakening
infinite-deduction
infinite-job-transfer-i-can-summon-max-level-goddess
internal-devils
introduction-to-survival
invincible-with-only-a-single-point-of-hp
is-it-bad-that-the-main-characters-a-roleplayer
isekai-ajito-henkyou-ni-himitsu-kichi-tsukutte-mita
island-of-swords-and-devils
isnt-this-inside-the-game
kaiju-qiandao-huanggu-sheng-ti
l-a-g
legend-of-asura-the-venom-dragon
legend-of-cyber-heroes
legend-of-mir-the-golden-armored-dragon
legendary-youngest-son-of-the-marquis-house
level-1-player
level-up-doctor
level-up-with-skills
leveling-up-alone
lily-bushs-substitute-marriage
lord-baby-runs-a-romance-fantasy-with-cash
lostend
mad-dog
magic-academys-genius-blinker
magic-lord
maou-toshi
martial-god-asura
martial-god-regressed-to-level-2
master-of-the-martial-arts-library
master-swordsmans-stream
mato-seihei-no-slave
max-level-doctor-returns
max-level-player
maxed-strength-necromancer
medical-top-surgeon
mightiest-melee-magician
monarch-of-the-death
monogatari-no-kuromaku-ni-tensei-shite
monopolizing-all-opportunities
monster-apocalypse
monster-stein
moon-shadow-sword-emperor
mountains-of-corpses-and-seas-of-blood
mr-war-the-ultimate-ex-soldier
mujung-legend-of-the-fight
murazukuri-game-no-npc-ga-namami-no-ningen-to-shika-omoe-nai
my-avatar-is-becoming-the-final-boss
my-basic-attacks-stack-health-infinitely-i-can-blow-apart-gods-with-a-single-arrow
my-battleship-can-be-upgraded
my-beloved-oppressor
my-childhood-friends-are-trying-to-kill-me
my-daddy-hides-his-power
my-damage-is-a-little-bit-higher-than-100-million
my-empresss-disciple-will-become-a-villain
my-father-is-the-number-one-under-heaven
my-female-disciples-are-all-future-masters-of-the-heavens
my-gift-lvl-9999-unlimited-gacha
my-god-tier-leveling-system
my-harem-is-all-female-students
my-journey-to-the-west
my-lucky-encounter-from-the-game-turned-into-reality
my-possession-became-a-ghost-story
my-simulated-path-to-immortality
my-system-is-serious
mysterious-revival-starting-with-a-trillion-ghost-coins
necromancers-evolutionary-traits
night-of-the-ogre5
nuclear-explosion-swordsmanship-one-slash-one-kill
nues-exorcist
ore-wa-akutou-de-wa-arimasen
overlord-of-insects
overpowered-at-1-hp
overpowered-healer
overpowered-sword
paradox
pig-slayer
player-of-a-fallen-noble-family
player-who-returned-10000-years-later
primordial-ten-fiends-others-tame-beasts-i-tame-beast-girls
prince-0-percent
prosecutor-kim-seo-jin
putting-my-life-on-the-line-i-go-all-in-on-luck-enhancement
rebirth-1998-its-better-to-be-big-and-strong-than-to-be-in-love
rebirth-earth-immortal-venerable
rebirth-of-the-campus-special-forces-soldier
rebirth-of-the-divine-demon
rebirth-of-the-thief-who-roamed-the-world
rebirth-with-emotion-teasing-system
reborn-as-sword-god
reborn-as-the-heavenly-martial-demon
regenerate-top-players
regressing-as-the-reincarnated-bastard-of-the-sword-clan
regression-of-the-shattering-sword
reincarnated-as-an-unlucky-npc-my-wifes-got-my-back
reincarnation-of-the-demon-ancestor
reincarnators-stream
release-that-witch
remonster
resurrection-of-spiritual-energy-evolve-from-carp-to-dragon
return-of-the-first-patriarch-the-strongest-reincarnates-into-his-descendant-1000-years-later
return-of-the-martial-arts-genius
return-of-the-reaper-assassin
return-of-the-sss-class-ranker
revenge-of-the-falsely-accused
revenger-apocalypse-of-vengeance
rise-of-the-mushroom-king
rookie-but-one-in-a-million-actor
s-class-butler
saving-the-doomed-idols-with-my-touch
scoring-the-sacred-body-of-the-ancients-from-the-get-go
secret-family
seian
shadows-resurgence
shishang-zui-qiang-zhui-xu
sigrid
sinister-immortal-path
so-youre-the-unlucky-demon-lord-sorry-im-a-full-fledged-strategy-streamer
solo-leveling-arise-hunter-origin
solo-leveling-ragnarok
solo-resurrection
sorry-im-a-boss-too
soul-of-chi-you
spare-me-great-lord
spirit-farmer
spirit-realm-wanderer
spy-house
sss-class-assassins-return
sss-grade-saint-knight
standard-of-reincarnation
start-of-the-red-moon
start-with-trillions-of-coins
starting-as-the-black-dragon-boss
starting-the-sect-system
starting-today-im-the-butler-of-five-men
steel-covenant
strange-invasion-i-took-over-the-god-of-death-and-counterattacked-to-become-the-king
strongest-magic-swordsman
strongest-player-returns-after-a-thousand-years
subscribed-to-the-transcendental-channels
summoners-war-cross
super-god-card-maker
super-god-gene
superstar-from-age-0
sword-demon-island
sword-god-dragon
tales-of-a-shinning-sword
taming-the-demon-king
ten-thousandfold-return-senior-sister-please-behave
thats-how-cultivation-is
the-age-of-ghost-spirits
the-anxious-demon-cult-leader
the-beginner-formerly-ranked-number-one-in-the-world
the-big-boss-comes-down-the-mountain-starting-as-a-male-secretary
the-book-of-abyss
the-boss-has-two-faces-the-silent-don
the-bottom-feeder-scavengers-revenge
the-broken-ring-this-marriage-will-fail-anyway
the-celestial-master-subdues-spirits
the-chairman-of-pharmaceutical-company-is-a-poison-king
the-clans-failure-is-a-former-continental-champion
the-cooking-wizard
the-corpse-collector-i-start-by-dissecting-my-ex-girlfriend
the-counts-youngest-son-is-a-player
the-dark-swordsman-returns
the-delivery-man-from-murim
the-demon-lord-who-returned-after-3000-years-the-strongest-reincarnator-aims-for-world-domination-1
the-demon-slaying-madman-reborn-as-a-demon
the-detectives-demon-record
the-devil-zombie
the-divine-eyed-grimoire-mage-jewel-saga
the-doomsday-cruel-man-the-ending-of-hoarding-trillions-of-supplies-at-the-beginning
the-eldest-son-of-the-marquis-house-is-a-martial-artist
the-empress-is-actually-my-disciple
the-end-of-the-world-the-emperor-banner-invites-all-female
the-eunuchs-second-life
the-evolution
the-expelled-support-mage-became-the-strongest-sage
the-fake-saintess-awaits-her-exit
the-fiery-emperor-of-steel
the-final-boss-became-a-player
the-first-mage-who-became-emperor
the-first-order
the-first-sword-of-earth
the-game-architect-of-the-abyss
the-game-that-i-came-from
the-gangster-baby-of-the-dukes-family
the-genius-artists-random-studio
the-genius-blacksmiths-game
the-god-devourer
the-gods-chosen-god-of-the-infected
the-great-heavenly-demon-sovereign
the-great-mage-returns-after-4000-years
the-heavenly-demon-becomes-an-idol
the-heavenly-demon-cults-strongest-maid
the-heavenly-path-is-not-stupid
the-hero-became-the-dukes-eldest-son
the-hero-returns
the-immortal-genius-spearman
the-indomitable-martial-king
the-invincible-man
the-iron-emperor
the-king-of-beasts
the-legendary-assassin-reincarnated-as-the-beloved-youngest-daughter-of-a-royal-family
the-legendary-swordmaster-only-i-have-the-power-to-forge-swords-from-monsters
the-legendary-tripod
the-life-of-a-piano-genius
the-light-of-youth-training
the-lord-of-wheel-of-destiny
the-lords-coins-arent-decreasing
the-low-level-knight-unrivaled-by-forbidden-flames
the-magic-genius-of-the-marquis
the-magic-theory-of-the-regressed-sword-saint
the-maknae-has-to-be-an-idol
the-martial-god-who-levels-up
the-masked-revolution-is-just-for-your-sake
the-monster-kingdom
the-obsessive-maniac-is-trying-to-confine-me
the-old-prisoner-lives-in-solitude
the-perks-of-being-an-s-class-heroine
the-pig-slaughtering-blade-that-pierces-all-realms
the-problematic-prince
the-prodigal-taoist-son
the-ranker-who-just-wants-to-retire
the-rankers-guide-to-live-an-ordinary-life
the-raven-duchess
the-rebel-of-the-tyrant-noble-house
the-reborn-ranker-chronicles
the-regressed-extra-becomes-a-genius
the-regressed-s-class-heros-revenge
the-regressor-makes-everything
the-regressor-only-protects-me
the-reincarnated-assassin-is-a-genius-swordsman
the-reincarnated-cop-who-strikes-with-wealth
the-return-of-namgungs-granddaughter
the-returnees-hidden-strategy-stream
the-ruler-of-the-underworld
the-shamans-blade
the-sister-who-once-hated-me-now-loves-me
the-strongest-death-system
the-strongest-sword-saint-reincarnated-into-a-prestigious-magic-family
the-sword-wielding-person
the-swordsmanship-instructor-at-the-academy
the-taoist-master-is-going-to-ascend
the-teacher-of-the-nobles-kindergarten-is-having-a-hard-day-again
the-ten-thousand-clans-invasion-guardian-of-the-rear
the-third-prince-of-the-fallen-kingdom-has-regressed
the-tragedy-of-a-villainess
the-transmigrated-mage-life-in-another-world-becoming-the-strongest-in-the-world-with-the-knowledge-of-the-original-story
the-ultimate-tank-returns-dominating-with-10000x-attack-speed
the-ultimate-wantless-godly-rich-system
the-villain-master-and-invincible-disciple
the-villain-wants-to-live-one-more-day
the-villainess-directs-romance-fantasy
the-villainess-is-shy-in-receiving-love
the-weakest-slime-i-once-saved-became-the-strongest-and-now-wont-leave-my-side
the-white-tiger-princess-is-not-dangerous
the-world-without-my-sister-who-everyone-loved
the-yellow-haired-villain-in-female-main-characters-novel-wants-happiness
the-youngest-child-of-the-family-is-preventing-the-world-from-ending
this-hero-is-a-money-supremacist
this-killer-is-a-son-in-law
this-life-starts-as-a-child-actor
this-villain-has-a-little-conscience-but-not-much
to-save-seven-villainesses-i-went-full-harem
tomb-raider-king-end-line
tomin-in-the-alien-world
top-tier-providence
tower-dungeon
tsuihou-sareta-tenshou-juu-kishi-wa-game-chishiki-de-musou-suru
tsuyokute-new-game-na-love-comedy
two-worlds-i-have-an-ancient-martial-arts-world
ubau-mono-ubawareru-mono
unrivaled-spear-demon
virtual-world-close-combat-mage
war-of-the-stray-dogs
when-the-villainess-is-in-love
white-rabbit-in-wonderland
with-a-no-cooldown-cheat-i-can-transform-into-an-undead-calamity
wizards-martial-world
writers-legacy
xuanjian-xianzu
zennin-ossan-umare-kawattara-sss-rank-jinsei-ga-kakutei-shita
`.trim().split("\n"));
  const SNAPSHOT_SAFE = new Set(`
%e0%b8%81%e0%b8%a5%e0%b8%b2%e0%b8%a2%e0%b9%80%e0%b8%9b%e0%b9%87%e0%b8%99%e0%b8%ae%e0%b8%b5%e0%b9%82%e0%b8%a3%e0%b9%88%e0%b8%97%e0%b8%b5%e0%b9%88%e0%b9%81%e0%b8%82%e0%b9%87%e0%b8%87%e0%b9%81%e0%b8%81
%e0%b8%a3%e0%b8%b2%e0%b8%8a%e0%b8%b1%e0%b8%99%e0%b8%a2%e0%b9%8c%e0%b8%9b%e0%b8%a5%e0%b9%89%e0%b8%99%e0%b8%82%e0%b8%b8%e0%b8%a1%e0%b8%97%e0%b8%a3%e0%b8%b1%e0%b8%9e%e0%b8%a2%e0%b9%8c%e0%b8%aa%e0%b8%a7
%e0%b8%aa%e0%b8%b8%e0%b8%94%e0%b8%a2%e0%b8%ad%e0%b8%94%e0%b8%aa%e0%b8%ab%e0%b8%b2%e0%b8%a2%e0%b8%a7%e0%b8%b1%e0%b8%a2%e0%b9%80%e0%b8%94%e0%b9%87%e0%b8%81%e0%b8%97%e0%b8%b5%e0%b9%88%e0%b9%81%e0%b8%82
99-boss
9th-class-sword-master-the-guardian-of-the-sword
a-dragonslayers-peerless-regression
a-million-sub-gym-influencer-becomes-a-webtoon-loser
a-modern-man-who-got-transmigrated-into-the-murim-world
a-not-so-fairy-tale
a-righteous-person-like-me-was-forced-by-the-system-to-be-a-villain
a-thought-of-freedom
a-thousand-faces
a-tidal-wave-of-glory
a-transmigrators-privilege
a-villains-will-to-survive
about-things-that-havent-occurred-yet
above-all-gods
absolute-necromancer
academy-organization
academys-reincarnated-hero
accidentaiiy-became-famous-throughout-history
admission-is-a-waste-of-time
after-being-reincarnated-i-will-reach-the-top-with-my-divergent-cheats
age-of-terror
all-i-want-is-my-dream-home
all-skill-master
an-extra-stole-the-male-leads
an-hai-ji-yuan
anyone-can-beat-the-original
apocalypse-mechanic
apocalyptic-super-monster
archmage-transcending-through-regression
awakening-the-purple-thunder-at-the-beginning
axe-god-path-of-invincibility
barbarian-quest
barbarians-adventure-in-a-fantasy-world
became-a-black-flower
became-the-dukes-male-servant
because-im-super-lucky-i-got-a-second-chance-at-life
become-a-god-from-water-monkey
behind-the-laughter-of-the-surviving-princess
behold-the-perfect-villainess
bizarre-restaurant
black-haze
black-killer-whale-baby
calamity-leveling
can-we-become-a-family
childcare-diary-with-the-villain
chronicles-of-the-martial-gods-return
concept-grasping-magic-genius
dao-of-the-bizarre-immortal
dating-the-emperor-in-secret-but-i-dont-know-about-it
death-is-the-only-ending-for-the-villainess
death-king-karnak
demon-kings-doll-butler
demon-lords-martial-arts-ascension
devious-son-of-heaven
disciple-of-the-three-kings
doctor-resignation
dont-call-me-a-devil
doomsday-sword-god-%e0%b9%80%e0%b8%97%e0%b8%9e%e0%b8%94%e0%b8%b2%e0%b8%9a%e0%b8%a7%e0%b8%b1%e0%b8%99%e0%b8%aa%e0%b8%b4%e0%b9%89%e0%b8%99%e0%b9%82%e0%b8%a5%e0%b8%81
duchess-in-ruins
dumped-by-my-girlfriend-i-turned-to-martial-arts
dungeon-odyssey
emperor-of-steel
everyone-regressed-except-me
extraordinary-world-me-a-vampire
fighting-ward
for-the-strongest-dungeon
forget-my-husband-ill-go-make-money
fortune-telling-lady
from-the-grave-and-back
furitsumore-kodoku-na-shiyo
gatekeeper-of-the-boundless-world
god-level-assassin-i-am-the-shadow
god-of-blackfield
gul
heavenly-demon-goes-to-high-school
heavenly-inquisition-sword
his-recovery-magic-worked-too-well
honey-im-going-on-a-strike
honey-why-cant-we-get-a-divorce
how-a-catastrophe-level-necromancer-retires
how-the-pro-in-his-past-life-sucks-the-sweet-honey
how-to-retire-as-a-disaster-necromancer
how-to-survive-as-a-terminally-ill-dragon
how-to-survive-as-a-villainess-on-the-verge-of-death
how-to-survive-as-the-daughter-of-the-emperor-who-killed-me
how-to-survive-restructuring
hundreds-of-invincible-strikes
i-adopted-a-villainous-dad
i-am-god-%e0%b8%82%e0%b9%89%e0%b8%b2%e0%b8%84%e0%b8%b7%e0%b8%ad%e0%b9%80%e0%b8%97%e0%b8%9e%e0%b9%80%e0%b8%88%e0%b9%89%e0%b8%b2
i-am-the-final-boss
i-am-the-princess-of-all
i-am-the-strongest-boss
i-am-very-weak-but-i-rely-on-my-disciples-to-survive
i-became-a-part-time-employee-for-gods
i-became-a-top-actor-just-by-reading-books
i-became-the-buddha-emperor-in-the-demon-sect
i-became-the-childhood-friend-of-the-middle-boss
i-became-the-genius-bastard-of-a-noble-dark-clan
i-became-the-male-leads-adopted-daughter
i-became-the-successor-of-the-martial-god
i-became-the-youngest-martial-god
i-become-a-legendary-arch-mage-by-reading-a-book
i-become-the-youngest-disciple-of-the-martial-arts-leader-%e0%b8%a8%e0%b8%b4%e0%b8%a9%e0%b8%a2%e0%b9%8c%e0%b8%84%e0%b8%99%e0%b8%aa%e0%b8%b8%e0%b8%94%e0%b8%97%e0%b9%89%e0%b8%b2%e0%b8%a2
i-can-change-the-timeline-of-everything
i-can-devour-everything
i-created-an-urban-legend
i-didnt-save-you-to-get-proposed-to
i-dont-want-to-work
i-plan-to-become-the-master-of-a-stolen-family
i-possessed-the-most-terrifying-stepmother-in-history
i-raised-my-younger-sister-beautifully
i-reincarnated-as-a-legendary-surgeon
i-reincarnated-as-an-sss-ranked-goblin
i-rely-on-cheat-to-hunt-gods
i-robbed-the-storehouse-of-the-god
i-thought-it-was-a-return-to-youth
i-thought-you-were-a-time-limited-husband
i-tried-to-debut-my-kid-but-ended-up-debuting-myself
i-use-a-top-tier-system-to-reshape-the-world
i-was-reborn-before-the-zombie-apocalypse
i-was-reincarnated-as-a-baby-fox-god
i-will-buy-divine-power-with-money
i-will-change-the-genre
i-wont-be-the-villain
i-work-nine-to-five-in-the-immortal-cultivation-world
ichi-the-witch
id-rather-abandon-you-than-be-abandoned
if-you-get-caught-youll-die
if-you-remove-the-kind-protagonists-mask
ill-change-my-fate-to-be-executed
im-a-contract-stepmother-but-the-tyrant-is-way-too-overprotective
im-a-hero-but-the-heroines-are-trying-to-kill-me
im-an-ex-class-hunter
im-dead-but-the-hero-went-crazy
im-going-to-be-my-favorites-daughter-in-law
im-going-to-destroy-this-country
im-the-only-one-who-knows-that-jobless-is-the-strongest
im-the-villainous-male-leads-terminally-ill-aunt
immortal-maestro
in-this-life-the-greatest-star-in-the-universe
infinite-evolution-from-zero
infinite-mage
irasshaimase-shuumatsu-sekai
is-it-reasonable-for-me-to-beat-a-dragon-with-a-slime
isekai-kaeri-no-ossan-wa-shuumatsu-de-sekai-de-musou-suru
ive-become-the-devils-master
kagurabachi
kaiten-no-albus
kono-inutokitara-mago-no-koto-shika-kangaeteinai-%ef%bd%9e-inusei-mao-no-yari-nokoshi-%ef%bd%9e
koroshi-to-uso-no-marriage
level-up-system-%e0%b8%94%e0%b8%a7%e0%b8%87%e0%b8%95%e0%b8%b2%e0%b8%9b%e0%b8%b2%e0%b8%8f%e0%b8%b4%e0%b8%ab%e0%b8%b2%e0%b8%a3%e0%b8%b4%e0%b8%a2%e0%b9%8c
leveling-with-the-gods
life-of-a-magic-academy-mage
lightning-degree
limited-extra-time
little-princess-mint
logging-out-is-too-hard
lord-of-summons-sudden-mutation
losing-money-to-be-a-tycoon
low-level-civil-servant-wants-to-climb-the-social-ladder
luoyang-branch-of-the-heavenly-demon-cult
magic-fairy-%e0%b8%9b%e0%b8%a3%e0%b8%b1%e0%b8%a1%e0%b8%9b%e0%b8%a3%e0%b8%b2%e0%b9%81%e0%b8%ab%e0%b9%88%e0%b8%87%e0%b9%80%e0%b8%a7%e0%b8%97%e0%b8%a1%e0%b8%99%e0%b8%95%e0%b8%a3%e0%b9%8c
margraves-bastard-son-was-the-emperor
materialistic-princess
max-talent-player
maxed-out-leveling
michelin-star
might-through-death
monster-princess
monsters
mr-devourer-please-act-like-a-final-boss
murim-login
murims-youngest-miracle-demon-doctor
musician-genius-who-lives-twice
my-child-will-have-a-different-father
my-cultivation-has-no-limit
my-dad-is-too-strong
my-destiny-its-time-to-get-it-back
my-dragon-system
my-healing-skill-can-copy-anything-so-i-conquered-the-abyss
my-inventory-is-abnormal
my-little-brother-is-the-academys-hotshot
my-passive-skills-are-invincible
my-school-life-pretending-to-be-a-worthless-person
mythical-invasion-i-slay-gods-on-earth
night-of-insect-birth-giant-insect-disaster
night-of-shadows
night-of-the-soulless-heathens
ninja-reincarnation-fuuma-kotarous-quest-to-reclaim-his-humanity
obsessed-with-shuelina
only-i-have-an-ex-grade-summon
overgeared-remake
part-time-grim-reaper
past-life-returner
path-of-the-shaman
philia-rose-the-prophecy-of-the-crown-of-thorns
pick-me-up-infinite-gacha
playing-the-perfect-fox-eyed-villain
poison-eating-healer
pre-rewarded-by-the-mirror
prince-why-are-you-nice-to-me
princess-of-the-demon-king
radiance-of-tribulation-the-old-man-leads-the-way
raising-hell-seha
ranker-who-lives-a-second-time
rankers-return-remake
reaper-of-the-drifting-moon
rebirth-in-the-end-times-i-reached-the-top-by-opening-boxes
reborn-as-a-demonic-cultivator-picking-up-a-zombie-planet-at-the-start
reborn-as-the-enemy-prince
regressed-genius-creates-mythic-items
regressor-instruction-manual
reign-over-the-top
reincarnated-as-a-genius-prodigy-of-a-prestigious-family
reincarnated-boss
reincarnated-escort-warrior
reincarnation-of-the-hero-partys-grand-mage
reincarnation-of-the-martial-god
reincarnation-of-the-strongest-sword-god
relife-player
reset-life-of-a-hardcore-gamer
return-from-the-abyss
return-of-supreme-necromancer
return-of-the-apocalypse-class-death-knight
return-of-the-frozen-player
return-of-the-legend
return-of-the-runebound-professor
return-of-the-sword-god-rank-civil-servant
revenge-of-the-iron-blooded-sword-hound
revenge-of-the-unrivaled-streamer
rise-of-the-beast-god
rise-of-the-devourer
run-maelle
s-rank-party-kara-kaiko-sareta-noroi-gurushi
sakamoto-days
saved-by-crazy-stepfather
seal-evil-and-the-pursuit-of-truth
second-life-ranker
shinobi-undercover
snake-ancestor
solo-leveling
somebody-stop-the-pope
song-of-the-sky-walkers
sorry-my-skills-are-automatically-max-level
sss-class-gacha-hunter
sss-rank-lone-summoner
starting-as-the-god-of-wealth-taming-billions-of-divine-pets
stuck-in-the-tower
subscribing-to-the-transcendents-channel
surviving-as-a-fourth-class-extra-in-a-ruined-world
surviving-as-a-genius-on-borrowed-time
surviving-as-a-pd-idol
swordmasters-youngest-son
take-my-money
taming-master
the-100-curses-of-the-illeston-mansion
the-adopted-daughter-in-law-wants-to-leave
the-advent-of-the-poisonous-king
the-all-knowing-cultivator
the-archdukes-gorgeous-wedding-was-a-fraud
the-baby-sprout-blooming-in-the-villainous-dukes-family
the-baddest-villainess-is-back
the-beastmasters-journey
the-best-martial-arts-instructor-in-the-world
the-book-eating-actor
the-catastrophe-of-the-doomsday-the-rebirth-of-me-turned-the-whole-family-into-a-boss
the-chosen-sss-rank
the-congressman-sends-my-condolences
the-contract-husband-resembles-the-male-protagonist
the-cop-is-too-strong
the-crazy-genius-composer-returns
the-crazy-villain-regains-his-sanity
the-crown-i-will-seize
the-demon-king-levels-up
the-devil-raises-a-lady
the-divine-demons-grand-ascension
the-end-of-this-fairytale-is-a-drama
the-ending-i-want-to-change-it
the-extra-is-too-powerful
the-fake-master-who-accidentally-became-the-strongest
the-father-and-the-daughter
the-genius-prismatic-mage
the-genius-sales-person-mind-reader
the-genius-tamer-of-the-academy
the-god-of-war-is-leveling-up
the-god-slaying-copycat
the-great-system
the-healing-priest-of-the-sun
the-heavenly-demon-destroys-the-lich-kings-murim
the-heavenly-demon-lord-who-doesnt-want-to-level-up
the-heavenly-demon-will-turn-the-world-upside-down
the-heavenly-demon-wrecks-the-tower
the-hero-starts-over-at-the-academy
the-house-without-time
the-housekeeper-of-the-dungeon
the-hunter-wants-to-live-quietly
the-illegitimate-who-devours-weapons
the-joseon-prince-went-to-america-and-didnt-return
the-killers-interview
the-ladys-butler
the-legendary-hero-is-an-academy-honors-student
the-lord-who-levels-up-by-devouring
the-low-key-path-of-a-cultivator-to-grand-ascension
the-mad-dog-of-the-dukes-estate
the-male-leads-daughter-chooses-the-second-male-lead
the-maniacs-are-obsessed-with-the-fake
the-masters-are-subscribing-to-me
the-max-level-hero-has-returned
the-max-level-player-100th-regression
the-max-leveled-princess-is-bored-today-as-well
the-monster-male-lead-lives-under-my-bed
the-murim-masterminds-youngest-disciple
the-new-employee-is-incredible
the-new-gate
the-night-without-shadows
the-novels-extra-remake
the-oracle-of-the-villainous-baby
the-primal-hunter
the-princesss-guide-to-a-perfect-life
the-queen-of-the-underworld-is-a-matchmaker
the-reason-why-the-twin-lady-crossdresses
the-reason-why-the-villainess-picked-up-a-sword
the-return-of-apocalypses-tyrant
the-return-of-the-mythical-archmage
the-reversal-of-my-life-as-a-side-character
the-runaway-lead-lives-next-door
the-s-class-hunter-doesnt-want-to-be-a-villainous-princess
the-screen-writer-with-a-spoiler-cheat
the-sin-of-the-deity
the-squirrel-will-raise-the-baby-tiger
the-sss-class-cafe-in-front-of-the-dungeon
the-strongest-characters-in-the-world-are-obsessed-with-me
the-strongest-hero-with-negative-destructive-power
the-supreme-god-of-heaven
the-sweet-life-of-a-reincarnation-pro
the-sword-god-from-a-ruined-world
the-terminal-teacher-in-the-doomed-dukes-house
the-turn-based-mage
the-tutorial-is-too-hard
the-twin-swords-of-the-sima-clan
the-ultimate-tank
the-villain-familys-strongest-butler
the-villain-of-the-octagon
the-villainess-captured-the-grand-duke
the-villainess-starts-from-scratch
the-villainesss-daughter
the-villainous-family-is-against-independence
the-villains-daughter-plans-to-run-away
the-villains-match-is-too-perfect
the-white-tiger-clan-little-fluff
the-wicked-little-princess
the-world-class-extras-walkthrough
the-worlds-best-kunlun-tavern
the-young-emperor-is-obsessed-with-me
the-youngest-daughter-of-the-villainous-duke
the-youngest-son-of-the-eunhae-merchant-group
this-game-is-too-realistic
this-is-what-revenge-looks-like
this-wasnt-in-my-adoption-plan
time-healer-ceres
to-your-wingman
today-the-villainess-has-fun-again
top-rankers-life-guide-for-aspiring-writers
trapped-in-a-crazy-world-as-an-extra
trash-of-the-counts-family
two-moon
unparalleled-in-the-online-gaming-world
unparalleled-rank-hidden-equipment
upgrade-from-wild-monsters
versus
way-to-heaven
welcome-to-dungeon-hotel
whats-wrong-with-being-the-villainess-%e0%b9%80%e0%b8%9b%e0%b9%87%e0%b8%99%e0%b8%99%e0%b8%b2%e0%b8%87%e0%b8%a3%e0%b9%89%e0%b8%b2%e0%b8%a2%e0%b8%81%e0%b9%87%e0%b8%aa%e0%b8%9a%e0%b8%b2%e0%b8%a2
who-do-you-like-more-mom-or-dad
why-are-you-obsessed-with-your-fake-wife
why-you-shouldnt-enter-a-haunted-house
wild-west-murim
winterbell
worthless-regression
you-awakened-while-i-was-dead
youngest-son-of-the-namgung-clan
your-regrets-mean-nothing-to-me
your-throne
zero-0-transcending-the-future-with-space-time-magic
`.trim().split("\n"));

  function siteRefusal() {
    return "";
  }


  // Folds full-width forms, zero-width characters and accents, and unifies the
  // Arabic alef/yeh variants, before any adult-content pattern is applied.
  function foldText(value) {
    return stripHTML(value)
      .normalize("NFKC")
      // NFKC splits Thai sara am; join it again so Thai words still match.
      .replace(/\u0e4d\u0e32/g, "\u0e33")
      .replace(/[\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufeff]/g, "")
      .toLowerCase()
      .replace(/[\u0660-\u0669\u0e50-\u0e59]/g, (digit) => String(digit.charCodeAt(0) & 0xf))
      .replace(/[\u064b-\u0652\u0640]/g, "")
      .replace(/[\u0622\u0623\u0625]/g, "\u0627")
      .replace(/\u0649/g, "\u064a")
      .replace(/['\u2018\u2019`\u00b4]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function verdictFor(details) {
    const slug = slugOf(details.href);
    if (SNAPSHOT_BLOCKED.has(slug)) return { ok: false, reason: "it is on the reviewed exclusion list" };
    const genres = details.genres.map(foldText).filter(Boolean);
    const hit = genres.find((genre) => ADULT_GENRE_PATTERN.test(genre) || AGE_MARK_PATTERN.test(genre));
    if (hit) return { ok: false, reason: `it is tagged "${hit}"` };
    if (!genres.some((genre) => !NOT_A_GENRE.test(genre))) return { ok: false, reason: "it has no readable genres" };
    if (!ALLOWED_TYPES.has(foldText(details.type))) return { ok: false, reason: `its type "${details.type || "unknown"}" is not a comic type` };
    const refusal = siteRefusal(slug, foldText(details.type));
    if (refusal) return { ok: false, reason: refusal };
    const title = foldText(details.title);
    if (ADULT_TITLE_PATTERN.test(title) || AGE_MARK_PATTERN.test(title)) return { ok: false, reason: "its title is adult-themed" };
    const description = foldText(details.description);
    if (ADULT_DESCRIPTION_PATTERN.test(description) || AGE_MARK_PATTERN.test(description)) return { ok: false, reason: "its description is adult-themed" };
    return { ok: true, reason: "" };
  }

  function refuse(verdict) {
    return new Error(`${NAME} title is not available in this module (excluded: ${verdict.reason}).`);
  }

  // --- parsing ----------------------------------------------------------------
  const MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
  function parseDate(value) {
    const match = String(value || "").trim().match(/^(\S+)\s+(\d{1,2}),\s*(\d{4})$/);
    const month = match ? MONTHS.indexOf(match[1]) + 1 : 0;
    return month ? `${match[3]}-${String(month).padStart(2, "0")}-${match[2].padStart(2, "0")}` : null;
  }

  function listURL(query, page) {
    if (query.startsWith("__feed:")) {
      return `${BASE_URL}/manga/?${page > 1 ? `page=${page}&` : ""}order=${query === "__feed:latest" ? "update" : "popular"}`;
    }
    return `${BASE_URL}/${page > 1 ? `page/${page}/` : ""}?s=${queryValue(query.slice(0, 200))}`;
  }

  function parseListing(html, query, page) {
    const cards = [];
    const seen = new Set();
    for (const part of html.replace(/<!--[\s\S]*?-->/g, "").split(/<div class=["']bsx["']\s*>/i).slice(1)) {
      const link = part.match(/<a\b[^>]*href=["']([^"']+)["']/i);
      let href;
      try { href = normalizedSeriesURL(decodeEntities(link && link[1])); } catch (_) { continue; }
      const title = oneLine((part.match(/<div class=["']tt["'][^>]*>([\s\S]*?)<\/div>/i) || [])[1]);
      if (!title || seen.has(href)) continue;
      seen.add(href);
      const type = foldText((part.match(/class=["']type ([a-z]+)["']/i) || [])[1]);
      const image = hostedURL((part.match(/<img\b[^>]*\ssrc=["']([^"']+)["']/i) || [])[1], COVER_HOSTS);
      cards.push({ href, title, image, blocked: Boolean(type) && !ALLOWED_TYPES.has(type) });
    }
    if (!cards.length && !/<div class=["']listupd["']>\s*<center>\s*<h3>\s*Not Found/i.test(html)) {
      if (page > 1) return { cards, hasMore: false };
      throw new Error(`${NAME} listing page was not recognised.`);
    }
    return { cards, hasMore: cards.length > 0 && /class=["']next page-numbers["']|<a\b[^>]*class=["']r["']/i.test(html) };
  }

  function parseDetailsHTML(html, href) {
    const title = oneLine((html.match(/<h1\b[^>]*itemprop=["']name["'][^>]*>([\s\S]*?)<\/h1>/i) || [])[1]);
    if (!title) throw new Error(`${NAME} details did not contain a title.`);
    const fields = new Map();
    const keep = (label, value) => {
      const text = oneLine(value);
      fields.set(oneLine(label).toLowerCase(), /^[-\s]*$/.test(text) ? "" : text);
    };
    for (const row of html.matchAll(/<div class=["']imptdt["']>\s*([^<]+?)\s*<(i|a)\b[^>]*>([\s\S]*?)<\/\2>/gi)) keep(row[1], row[3]);
    for (const row of html.matchAll(/<div class=["']fmed["']>\s*<b>([\s\S]*?)<\/b>\s*<span\b[^>]*>([\s\S]*?)<\/span>/gi)) keep(row[1], row[2]);
    const genreBlock = (html.match(/<span class=["']mgen["'][^>]*>([\s\S]*?)<\/span>/i) || [])[1] || "";
    const author = fields.get("author") || "";
    return {
      id: href,
      href,
      url: href,
      title,
      description: stripHTML((html.match(/<div class=["']entry-content entry-content-single["'][^>]*>([\s\S]*?)<\/div>/i) || [])[1]),
      image: hostedURL((html.match(/<div class=["']thumb["'][^>]*>\s*<img\b[^>]*\ssrc=["']([^"']+)["']/i) || [])[1], COVER_HOSTS),
      authors: [author, fields.get("artist") || ""].filter((name, index, list) => name && list.indexOf(name) === index),
      author,
      genres: Array.from(genreBlock.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)).map((entry) => oneLine(entry[1])).filter(Boolean),
      status: fields.get("status") || "Unknown",
      type: fields.get("type") || "",
      year: (String(fields.get("released") || "").match(/\d{4}/) || [""])[0],
    };
  }

  function parseChaptersHTML(html, seriesURL) {
    if (!slugOf(seriesURL)) throw new Error(`Invalid ${NAME} series identifier.`);
    const start = String(html || "").search(/id=["']chapterlist["']/i);
    if (start < 0) throw new Error(`${NAME} title page did not contain a chapter list.`);
    const end = html.indexOf("</ul>", start);
    if (end < 0) throw new Error(`${NAME} chapter list was incomplete.`);
    const chapters = [];
    const seen = new Set();
    let locked = 0;
    for (const entry of html.slice(start, end).matchAll(/<li\b[^>]*>[\s\S]*?<\/li>/gi)) {
      const row = entry[0];
      const link = row.match(/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>/i);
      if (!link || isLockedRow(row)) { locked += 1; continue; }
      let href;
      try { href = normalizedChapterURL(decodeEntities(link[1])); } catch (_) { locked += 1; continue; }
      const title = oneLine((row.match(/<span class=["']chapternum["'][^>]*>([\s\S]*?)<\/span>/i) || [])[1]);
      if (!title || seen.has(href)) continue;
      seen.add(href);
      const number = (title.match(/(?:chapter|ch\.?|ตอนที่|ตอน)\s*([0-9]+(?:\.[0-9]+)?)/i) || title.match(/([0-9]+(?:\.[0-9]+)?)/) || [])[1];
      chapters.push({
        id: href,
        href,
        url: href,
        title,
        number: number === undefined ? null : Number(number),
        releaseDate: parseDate(oneLine((row.match(/<span class=["']chapterdate["'][^>]*>([\s\S]*?)<\/span>/i) || [])[1])),
        language: "th",
      });
    }
    if (!chapters.length) throw new Error(`${NAME} has no free chapters for this title${locked ? " (all are locked)" : ""}.`);
    // The site lists oldest first; readers expect newest first. It files a few late
    // uploads out of place, so clear numbers decide; repeated ones keep its order.
    chapters.reverse();
    const numbers = chapters.map((chapter) => chapter.number);
    if (!numbers.includes(null) && new Set(numbers).size === numbers.length) chapters.sort((a, b) => b.number - a.number);
    return chapters;
  }

  function chapterOwner(html) {
    const owner = html.match(/<div class=["']allc["'][^>]*>[\s\S]{0,300}?<a\b[^>]*href=["']([^"']+)["']/i);
    if (!owner) throw new Error(`${NAME} chapter page did not identify its title; refusing to open it unchecked.`);
    return decodeEntities(owner[1]);
  }

  function parseImagesHTML(html) {
    const marker = html.search(/ts_reader\.run\s*\(\s*\{/);
    const end = marker < 0 ? -1 : html.indexOf("</script>", marker);
    let data = null;
    if (end > 0) {
      const script = html.slice(html.indexOf("{", marker), end);
      try { data = JSON.parse(script.slice(0, script.lastIndexOf("}") + 1)); } catch (_) { data = null; }
    }
    if (!data) throw new Error(`${NAME} chapter page did not contain reader data.`);
    if (data.protected || data.is_novel) throw new Error(`${NAME} chapter is protected or is not a comic.`);
    const source = (Array.isArray(data.sources) ? data.sources : []).find((entry) => entry && Array.isArray(entry.images) && entry.images.length);
    if (!source) throw new Error(`${NAME} chapter returned no readable pages.`);
    // Older chapters point at sister sites. slow-manga.com permanently redirects to
    // slowmanga.net, so that address is used directly. The other hosts are gone (no
    // DNS, or a parked domain anyone could buy) and are deliberately not allowed.
    const images = source.images.map((image) => String(image).replace(/^https?:\/\/(img3|img|image)\.slow-manga\.com\//i, "https://$1.slowmanga.net/"));
    if (images.some((image) => /^https?:\/\/(?:[^/]*\.)?(?:flash-manga|kazetori-manga|slow-manga)\.com\//i.test(image))) {
      throw new Error(`${NAME} chapter images are no longer online (the site's old image host has closed).`);
    }
    const urls = images.map((image) => hostedURL(image, IMAGE_HOSTS));
    if (urls.some((url) => !url)) throw new Error(`${NAME} chapter uses an unexpected image host.`);
    return Array.from(new Set(urls));
  }


  // --- handlers ---------------------------------------------------------------
  async function loadSeries(href) {
    const html = await fetchPage(href);
    const details = parseDetailsHTML(html, href);
    const verdict = verdictFor(details);
    if (verdicts.size >= 500) verdicts.delete(verdicts.keys().next().value);
    verdicts.set(slugOf(href), { at: Date.now(), verdict });
    return { html, details, verdict };
  }

  async function allowedSeries(id) {
    const series = await loadSeries(normalizedSeriesURL(id));
    if (!series.verdict.ok) throw refuse(series.verdict);
    return series;
  }

  async function filteredCards(cards, maxLookups) {
    const items = [];
    let lookups = 0;
    for (const card of cards) {
      const slug = slugOf(card.href);
      const title = foldText(card.title);
      if (card.blocked || SNAPSHOT_BLOCKED.has(slug) || SNAPSHOT_UNTAGGED.has(slug)) continue;
      if (ADULT_TITLE_PATTERN.test(title) || AGE_MARK_PATTERN.test(title)) continue;
      if (!SNAPSHOT_SAFE.has(slug)) {
        const known = verdicts.get(slug);
        let verdict = known && Date.now() - known.at < VERDICT_TTL ? known.verdict : null;
        if (!verdict) {
          if (lookups >= maxLookups) continue;
          lookups += 1;
          try { verdict = (await loadSeries(card.href)).verdict; } catch (_) { continue; }
        }
        if (!verdict.ok) continue;
      }
      items.push({ id: card.href, href: card.href, title: card.title, image: card.image });
    }
    return items;
  }

  async function listing(query, page, maxLookups = MAX_UNKNOWN_LOOKUPS) {
    const { cards, hasMore } = parseListing(await fetchPage(listURL(query, page)), query, page);
    return { items: await filteredCards(cards, maxLookups), hasMore };
  }

  function pageNumber(page) {
    return Math.max(1, Math.floor(Number(page)) || 1);
  }

  async function searchResults(query, page = 1) {
    const key = String(query || "").trim();
    if (!key) return { items: [], hasMore: false };
    return listing(key, pageNumber(page));
  }

  async function extractDetails(id) {
    return (await allowedSeries(id)).details;
  }

  async function extractChapters(id) {
    const { html, details } = await allowedSeries(id);
    return parseChaptersHTML(html, details.href);
  }

  async function extractImages(id) {
    const href = normalizedChapterURL(id);
    const html = await fetchPage(href);
    // The chapter page names its title; that title must pass the content gate
    // and must list this very chapter as free right now.
    const series = await allowedSeries(chapterOwner(html, href));
    if (!parseChaptersHTML(series.html, series.details.href).some((chapter) => chapter.id === href)) {
      throw new Error(`${NAME} chapter is locked or does not belong to the selected title.`);
    }
    return parseImagesHTML(html, href).map((url) => ({ url, headers: { ...IMAGE_HEADERS } }));
  }

  async function discoveryHome() {
    const popular = await listing("__feed:popular", 1, MAX_HOME_LOOKUPS);
    const latest = await listing("__feed:latest", 1, MAX_HOME_LOOKUPS);
    return {
      sections: [
        { id: "popular", title: "Popular", items: popular.items },
        { id: "latest", title: "Latest updates", items: latest.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    return listing(String(feedID || "").toLowerCase() === "latest" ? "__feed:latest" : "__feed:popular", pageNumber(page));
  }

  const handlers = { searchResults, extractDetails, extractChapters, extractImages, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
