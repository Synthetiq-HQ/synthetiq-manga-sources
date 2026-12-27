"use strict";

(() => {
  // ToonGrab (toongrab.com): Next.js site, read from its server-rendered pages
  // only (its robots.txt closes /api/, so that is never used).
  //
  //   listings   GET /browse?page=N  and  /browse?sort=trending&period=day&page=N
  //   search     GET /browse?search=<query>&page=N
  //   title      GET /manga/<slug>                (details + newest 20 chapters)
  //   chapter    GET /manga/<slug>/chapter-<n>    (pages + every chapter number)
  //
  // PAGE IMAGE ADDRESSES carry a guest signature and an expiry that the site
  // itself prints in the chapter page for logged-out visitors. They are passed on
  // exactly as printed. This module never builds, changes or renews a signature.
  const NAME = "ToonGrab";
  const BASE_URL = "https://toongrab.com";
  const IMAGE_HOST = "cdn.toongrab.com";
  const HOST_PATTERN = "(?:www\\.)?toongrab\\.com";
  const USER_AGENT = "SynthetiqBooks-ToonGrab/0.1.0 (+https://github.com/Synthetiq-HQ/synthetiq-manga-sources; open-source reader module)";
  const DEFAULT_HEADERS = { Accept: "text/html,application/xhtml+xml", Referer: `${BASE_URL}/`, "User-Agent": USER_AGENT };
  const IMAGE_HEADERS = { Accept: "image/avif,image/webp,image/*,*/*", Referer: `${BASE_URL}/`, "User-Agent": USER_AGENT };
  const RETRYABLE_STATUS = new Set([408, 425, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_SPACING = 1000;
  const GET_CACHE_TTL = 45_000;
  // An address that dies while the chapter is being read is worse than an error.
  const MIN_IMAGE_LIFETIME = 30 * 60 * 1000;
  const getCache = new Map();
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

  function cleanText(value) {
    return typeof value === "string" ? value.replace(/\r/g, "").replace(/[ \t\u00a0]+/g, " ").replace(/\s*\n\s*/g, "\n").trim() : "";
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
      if (attempt > 1) await sleep(1500 * (attempt - 1));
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
      if (getCache.size >= 12) getCache.delete(getCache.keys().next().value);
      getCache.set(url, { at: Date.now(), body });
      return body;
    }
    throw lastError || new Error(`${NAME} request failed.`);
  }

  // Strict RFC 3986: anything outside the reserved/unreserved sets is escaped;
  // existing %XX escapes are kept as they are.
  function encodeStrict(value) {
    return String(value)
      .replace(/%(?![0-9A-Fa-f]{2})/g, "%25")
      .replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/gu, (character) => encodeURIComponent(character));
  }

  function queryValue(value) {
    return encodeURIComponent(String(value)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  function mediaURL(value) {
    const url = encodeStrict(String(value || "").trim());
    return url.startsWith(`https://${IMAGE_HOST}/`) ? url : "";
  }

  // --- identifiers ------------------------------------------------------------
  const SLUG = "[A-Za-z0-9][A-Za-z0-9_-]*";
  function seriesSlug(value) {
    const match = String(value || "").trim().match(new RegExp(`^(?:https://${HOST_PATTERN})?/manga/(${SLUG})/?(?:[?#].*)?$`));
    if (match) return match[1];
    throw new Error(`Invalid ${NAME} series identifier.`);
  }

  function chapterParts(value) {
    const match = String(value || "").trim().match(new RegExp(`^(?:https://${HOST_PATTERN})?/manga/(${SLUG})/chapter-([0-9]+(?:\\.[0-9]+)?)/?(?:[?#].*)?$`));
    if (match) return { slug: match[1], number: Number(match[2]) };
    throw new Error(`Invalid ${NAME} chapter identifier.`);
  }

  const seriesURL = (slug) => `${BASE_URL}/manga/${slug}`;
  const chapterURL = (slug, number) => `${BASE_URL}/manga/${slug}/chapter-${number}`;

  // --- content gate -----------------------------------------------------------
  // The site has no adult marker: sexual titles sit in the catalogue under plain
  // tags such as Action or Fantasy. Tags alone are therefore not trusted. Only
  // titles on the reviewed list below (2026-12-27) are ever shown or opened;
  // every other title, including any the site adds later, stays hidden until it is
  // reviewed. Opening a title also re-checks its live tags, name and synopsis.
  const BLOCKED_GENRE_PATTERN = /adult|mature|smut|ecchi|erotic|hentai|porn|r-?18|18\+|nsfw|sexual|yaoi|yuri|sho[uj]+o.?ai|shounen.?ai|boys.?love|girls.?love|\b[bg]l\b|lemon|loli|shota|doujin|harem/i;
  const BLOCKED_TEXT_PATTERN = /hentai|porn|\bsex(?:y|ual|ually)?\b|erotic|\bnsfw\b|\br-?18\b|\becchi\b|lolicon|shotacon|uncensored|\bmilfs?\b|dual[- ]cultivation|\bseduc\w*|\blust(?:y|ful)?\b|\baphrodisiac|\bbrothel|\bnaked\b|\bnude\b/i;
  const REVIEWED_SAFE = new Set(`
1st-year-max-level-manager
The-Genius-Prismatic-Mage
a-demons-life-from-birth
a-dragonslayers-peerless-regression
a-modern-man-who-got-transmigrated-into-the-murim-world
a-painter-who-draws-dungeons
a-record-of-a-mortal-s-journey-to-immortality
a-regressors-tale-of-cultivation
a-rogue-guard-in-a-medieval-fantasy
a-sense-of-amusement
a-sibling-s-pov
a-space-marine-got-a-status-window
a-superstar-from-birth
a-wimps-strategy-guide-to-conquer-the-tower
absolute-domination
absolute-regression
absolute-sword-sense
academys-undercover-professor
after-the-school-belle-dumped-me-i-became-a-martial-arts-god
after-transmigrating-into-the-cyberpunk-game-i-defeated-the-boss-and-successfully-rose-to-the-top
aire
all-hail-the-sect-leader
almighty-pig-slaughtering-knife
an-equation-without-wrong-answers
apocalypse-sword-god
archmage-curriculum
arelyn-is-sick-and-tired
asha-of-the-border
assistant-manager-kim-hates-idols
assistant-manager-lees-survival-story
astral-pet-store
awakening-the-purple-thunder-at-the-beginning
awesome-shut-in-necromancer
bad-born-blood
banished-disciples-counterattack
barbarian-s-adventure-in-a-fantasy-world
battle-aristocracy
became-a-medieval-fantasy-wizard
becoming-a-legendary-ace-employee
becoming-necromancer-god-through-a-skeleton-clone
being-raised-by-villains
bill-the-blacksmith
bizarre-restaurant
black-haze
breakers
call-of-the-spear
cataclysm-hunter-i-have-an-experience-point-system
childhood-friend-of-the-zenith
chronicle-of-runes
chronicles-of-the-demon-faction
chronicles-of-the-demon-slaying-ascetic
chronicles-of-the-lazy-sovereign
contract-killer-enrollment
copying-skills-with-affinity
dao-of-the-bizarre-immortal
dark-and-light-martial-emperor
darling-why-can-t-we-divorce
dawn-of-vengeance
debut-or-die
demonic-beast-hunter-survival-guide
demonic-evolution
descended-from-divinitythe-heavenly-demon-can-t-live-a-normal-life
designated-bully
develys-healing-time
diana-s-dearest-is-the-family-s-favorite
disastrous-necromancer
doctors-rebirth
doomsday-for-all-me-virus-monarch
double-click
dukedoms-legendary-prodigy
dungeon-odyssey
eat-before-you-go
eleceed
emperor-of-solo-play
ending-maker
eternally-regressing-knight
even-today-the-ranker-dreams-of-retirement
everyone-start-with-synthesizing-the-undead-army
evil-dragon-is-reincarnated-revenge-begins-at-the-age-of-five
evolution-begins-with-a-big-tree
executioner
fantasy-enlistment-squad
fight-monsters-with-monsters
fighting-is-too-easy
fog-land
for-the-beautiful-juliet
fortune-telling-lady
from-child-actor-to-world-star
full-time-awakening
full-time-hunter-i-hunt-the-world
genius-archers-streaming
genius-grandson-of-the-loan-shark-king
genius-martial-arts-trainer
global-beast-taming-awakening-an-sss-level-talent-at-the-start
global-class-change-i-am-the-invincible-shadow-monarch
global-games-i-can-increase-everything-a-hundredfold
goblin-inc
god-level-assassin-im-the-shadow
god-of-blackfield
goddess-of-abundance-and-the-genius-rogue-apostle
golden-martial-god
got-dropped-into-a-ghost-story-still-gotta-work
grand-duchess-s-constitution
gray-ash-the-exiled-imperial-knight-s-rise-in-the-dungeon-kingdom
haimiya-senpai-wa-kowakute-kawaii
hardcore-leveling-warrior-earth-game
healing-life-through-camping-in-another-world
heart-pounding-cute-poem
heavenly-demon-apocalypse
heavenly-grand-archives-young-master
hell-login
helmut-the-forsaken-child
hero-returns
high-level-martial-arts-my-cells-can-evolve-infinitely
high-martial-arts-sweeping-through-three-thousand-emperors-with-one-hand
high-school-musical-genius-is-paganini-reincarnated
holly-hellas-ultimate-end
house-of-royals
how-to-live-as-a-bootleg-healer
how-to-live-as-a-civil-servant-in-murim
i-am-the-5-year-old-spy-who-kidnapped-the-villain
i-became-a-genius-at-the-academy-in-a-world-where-magic-reigns-supreme
i-became-a-hatchling
i-became-a-munchkin-skill-thief
i-became-a-transcendent-hunter-with-100000x-exp
i-became-the-first-prince-legend-of-sword-s-song
i-became-the-genius-bastard-of-a-noble-dark-clan
i-became-the-mentor-of-the-weakest-demon-king
i-became-the-youngest-martial-god
i-got-the-weakest-class-dragon-tamer
i-just-wanted-you-to-farm-how-did-you-become-emperor-of-an-empire
i-kidnapped-the-youngest-daughter-of-the-sichuan-tang-clan
i-killed-an-academy-player
i-married-the-dragon-i-killed
i-obtained-a-mythic-item
i-quit-the-heros-party
i-really-dont-want-to-learn-forbidden-spells
i-rely-on-my-invincibility-to-deal-tons-of-damage-passively
i-shall-master-this-family
i-stole-the-first-ranker-s-soul
i-survive-through-the-game-by-dominating-the-wild-monster-information-network
i-ushered-in-the-age-of-mythical-pet-beasts
i-was-more-overpowered-than-the-hero-so-i-held-my-power
i-will-protect-my-tyrant-dad
i-will-raise-this-family-to-greatness
ian-the-illegitimate-son-was-an-emperor
idle-player-returns-as-a-god
if-the-villainess-and-the-villain-were-to-meet-and-fall-in-love
ill-heal-with-an-academy-convenience-store
ill-retire-after-saving-the-world
im-being-misunderstood-as-a-soccer-genius
im-not-that-kind-of-talent
im-really-not-the-demon-gods-lackey
im-sick-and-tired-of-my-childhood-friends-now-girlfriends-constant-abuse-so-i-broke-up-with-her
immortal-s-way-of-life
in-the-age-of-class-awakening-i-bring-the-underworld-to-the-mortal-realm
infinite-evolution-starting-from-zero
infinite-level-up-in-murim
infinite-mage
is-it-bad-that-the-main-character-s-a-roleplayer
isekai-minecraft
juvenile-prison
killer-peter
kindergarten-for-divine-beasts
latna-saga-survival-of-a-sword-king
legend-of-star-general
legendary-youngest-son-of-the-marquis-house
light-of-arad-forerunner
lightning-degree
limit-breaking-genius-mage
limitless-predation
log-into-the-future
logging-out-is-too-hard
looking-for-a-top-tier-fighting-coach
lookism
lord-of-money
lord-of-summons-sudden-mutation
love-letter-from-the-future
lv-99-princess-of-black-flame
magic-academy-s-genius-blinker
magical-realm-shopkeeper
maid-with-a-child
marchioness-maron
martial-evolution-start-by-awakening-the-king-of-monsters
martial-god-regressed-to-level-2
master-this-rebellious-disciple-is-definitely-not-the-holy-son
max-level-player
maxed-strength-necromancer
memory-in-the-maze
millenniums-of-warring-states
miss-ji-hye-the-uncool-adult
miss-pendleton
monopolizing-fortunes
monster-streaming-star
mothers-contract-marriage
mount-hua-sects-genius-phantom-swordsman
mr-devourer-please-act-like-a-final-boss
mr-zombie
murim-login
murim-psychopath
murims-debt-king
my-avatars-path-to-greatness
my-dad-is-the-strongest-under-heaven
my-disciples-are-all-big-villains
my-exclusive-tower-guide
my-father-is-the-enemy-of-my-past-life
my-favorite-character-wants-a-divorce
my-girlfriend-returned-as-a-dragon
my-lucky-encounter-from-the-game-turned-into-reality
my-mom-is-my-constellation
my-ruined-academy
my-skill-bar-is-full-of-monsters
my-status-window-is-on-strike
myriad-realms-gatekeeper
myst-might-mayhem
mysterious-revival-starting-with-a-trillion-ghost-coins
nano-machine
nation-class-dungeon-architect
national-level-big-shots-flock-to-my-farm
night-of-the-soulless-heathens
nine-star-hegemon-body-art
not-your-monster-in-law
offering-kimchi-cup-noodles-to-the-gods-group-chat
omniscient-readers-viewpoint
on-my-way-to-see-my-mom
once-an-assassin-now-a-royal-nanny
only-i-have-an-ex-grade-summon
otherworld-invasion-im-busy-collecting-monsters
overgeared
overlord-of-insects
part-time-grim-reaper
past-life-returner
paying-respects-to-the-sect-leader
peerless
perhaps-invincible
pick-me-uppick-me-up-infinite-gacha
please-dont-die
please-take-out-the-trash
raising-villains-the-right-way
ranker-who-lives-a-second-time
rankers-return
reality-quest
rebirth-monarch-of-the-dead
rebirth-my-vengeance-through-the-mirror
rebirth-of-king-zhou-not-being-the-ultimate-villain
reborn-as-the-enemy-prince
reborn-as-the-heavenly-demon
reborn-ranker-gravity-user
reformation-of-the-deadbeat-noble
regressed-genius-creates-mythic-items
regressing-as-the-reincarnated-bastard-of-the-sword-clan
regressing-with-the-kings-power
regression-of-the-close-combat-mage
regression-of-the-yong-clan-heir
regressor-of-the-fallen-family
reincarnated-as-the-grand-dukes-third-son
reincarnated-streamer
reincarnation-of-the-suicidal-battle-god
reincarnation-of-the-veteran-soldier
reincarnator
resurrection-boy
return-of-the-apocalypse-class-death-knight
return-of-the-first-patriarch-the-strongest-reincarnates-into-his-descendant-1000-years-later-1000
return-of-the-frozen-player
return-of-the-legendary-spear-knight
return-of-the-mount-hua-sect
revenge-of-the-iron-blooded-sword-hound
rise-of-the-limitless-necromancer
rise-of-the-soul-devouring-god
s-class-hunter-heals-with-monsters
serpent-ancestor
sha-money-ism
shadow-slave
shark
sichuans-supreme-king
skills-without-cooldown-i-avatar-into-an-undead-calamity
so-did-someone-force-you-to-become-the-heavenly-demon
solo-farming-in-the-tower
solo-leveling-ragnarok
solo-swordmaster
space-cheon-ma-3077
sss-class-suicide-hunter
sss-grade-saint-knight
standard-of-reincarnation
star-embracing-swordmaster
star-instructor-master-baek
starforged-titan
start-by-signing-in-and-obtaining-the-ancient-divine-body
starting-as-the-god-of-wealth-taming-billions-of-divine-pets
starting-with-13-hidden-traits
steel-eating-player
study-group
summoner-of-calamity
supreme-academy-genius
supreme-curse-master
surviving-antarctic-electronics
surviving-as-a-genius-on-borrowed-time
surviving-as-a-tyrants-daughter
surviving-in-an-rpg-maker-horror-game
surviving-the-apocalypse
surviving-the-game-as-a-barbarian
sword-devouring-swordmaster
taebaek-the-tutorial-man
talent-swallowing-magician
terminally-ill-genius-dark-knight
the-31st-piece-turns-the-tables
the-academy-s-sashimi-sword-master
the-academys-genius-swordsman
the-academys-weapon-replicator
the-archmage-transcending-through-regression
the-archmages-restaurant
the-baby-fairy-is-a-villain
the-baby-prisoner-in-the-winter-castle
the-barbarian-from-the-middle-ages
the-black-haired-us-army-general
the-build-up
the-butler-of-the-swordmaster-family-was-the-hero-emperor
the-chaebeols-youngest-son
the-chairman-of-pharmaceutical-company-is-a-poison-king
the-cold-blooded-warrior
the-concept-grasping-magical-genius
the-constellations-are-my-disciples
the-counts-youngest-son-is-a-player
the-crimson-dragon-martial-emperor
the-crown-prince-that-sells-medicine
the-dark-mages-return-to-enlistment
the-dark-magician-transmigrates-after-66666-years
the-dark-swordsman-returns
the-demon-king-overrun-by-heroes
the-demon-kings-channel
the-demonic-cult-instructor-returns
the-doomsday-ruthless-man-hoarding-trillions-of-supplies-at-the-beginning
the-dragon-of-kunlun
the-eldest-daughter-of-the-tang-clan-of-sacheon-protects-the-family
the-emperors-sword
the-evil-alchemist-cant-handle-his-own-experiment
the-exiled-heavy-knight-knows-how-to-game-the-system
the-former-supreme
the-gardener-in-a-hunter-world
the-genius-blacksmiths-game
the-genius-knight-of-a-fallen-race
the-genius-professor-wants-an-easy-life
the-genius-tamer-of-the-academy
the-genius-wants-to-be-ordinary
the-genius-who-reads-the-world
the-ghostly-doctor
the-glutton-devourer-of-kings
the-great-mage-of-the-heros-party-reincarnates
the-great-mage-returns-after-4000-years
the-greatest-estate-developer
the-gwichon-village-mystery
the-heavenly-demon-cults-strongest-maid
the-heavenly-demon-wants-a-quiet-life
the-heavenly-demons-otherworld-livestream
the-holy-emperors-grandson-is-a-necromancer
the-incognito-princess
the-indomitable-martial-king
the-investor-who-sees-the-future
the-jack-of-all-trades-kicked-out-of-the-hero-s-party-the-swordsman-who-became-a-support-mage-due-to-party-circumstances-becomes-all-powerful
the-knight-king-who-returned-with-a-god
the-legendary-tripod
the-limitless-germ-necromancer
the-lord-of-coins
the-lord-of-the-wheel-of-destiny
the-lord-who-levels-up-by-absorbing-powers
the-mad-dog-of-the-dukes-estate
the-mafia-nanny
the-magic-tower-s-problem-child
the-man-who-vowed-revenge-on-his-demon-wife
the-margraves-worthless-mage
the-mechanic
the-misfit-of-the-martial-world
the-necromancer-familys-young-heir
the-necromancer-of-the-renowned-sword-family
the-newbie-civil-servant-hunts-villains-before-going-home
the-northern-grand-duke-s-mad-son-in-law
the-novel-s-extra-remake
the-perks-of-being-a-villainess
the-player-hides-his-past
the-player-of-the-fallen-family
the-player-that-cant-level-up
the-poison-master-of-sacheondang-clan
the-politician-who-can-see-the-future
the-princess-imprints-a-traitor
the-rankers-guide-to-live-an-ordinary-life
the-rebel-of-the-tyrant-noble-house-aster
the-regressed-c-rank-tanker-cant-be-killed
the-regressed-mercenary-has-a-plan
the-regressed-son-of-a-duke-is-an-assassin
the-regressed-sword-saints-magic-theory
the-regressor-and-the-blind-saint
the-reincarnated-assassin-is-a-genius-swordsman
the-reincarnation-of-the-forbidden-archmage
the-reproducer-of-creation-magic
the-retired-killer-wants-a-quiet-life
the-return-of-the-crazy-demon
the-return-of-the-disaster-class-hero
the-return-of-the-namgung-clan-s-granddaughter
the-return-of-the-scorned-genius
the-returnees-hidden-strategy-stream
the-reversal-of-my-life-as-a-side-character
the-ruler-of-darkness
the-s-classes-that-i-raised
the-scorched-desert-s-sand-mage
the-secret-martial-artist-of-demonic-blood
the-seventh-prince-escapes-his-uncertain-fate
the-shadow-hero-an-old-man-in-a-world-where-superpowers-are-everything-a-powerless-old-man-is-doted-on-by-his-beloved-disciple-and-becomes-a-hero-from-the-shadows
the-shamans-blade
the-shepherd-wizard
the-skeleton-soldier-failed-to-defend-the-dungeon
the-spirit-suppressing-museum
the-ss-rank-freshman-at-dawn-academy
the-strongest-level-0-absolute-supremacy-through-analysis-skills
the-strongest-priest-theres-nothing-wrong-with-wielding-a-hammer-right
the-superhuman-era
the-sword-bearing-flower
the-sword-emperor-who-surpasses-his-previous-life
the-sword-emperors-path-to-namgung
the-sword-saint-reincarnated-into-a-noble-mage-family
the-swordmaster-s-sonswordmaster-s-youngest-son
the-top-healer-of-the-offensive-magic-academy
the-tutorial-is-too-hard
the-ultimate-prodigy
the-veteran-swordmasters-stream
the-villain-wants-to-live
the-villainess-flips-the-script
the-villainess-s-blind-date-is-too-perfect
the-wandering-knight-s-survival-manual
the-warriors-ballad
the-wind-mage
the-world-after-the-fall
the-youngest-has-much-to-hide
the-youngest-son-of-the-assassin-clan-regresses-with-the-power-of-the-five-demon-kings
the-youngest-son-of-the-eunhae-merchant-group
there-are-no-bad-heroes-in-this-world
there-are-no-bad-young-ladies-in-this-world
third-rate-martial-family-becomes-the-best-under-heaven
thrown-into-murim-with-an-instant-kill-skill
to-hell-with-being-heir-im-going-to-heal
top-tier-providence-secretly-cultivate-for-a-thousand-years
transcendence-due-to-a-system-error
trash-of-the-count-s-family
tyrant-of-the-otherworld-my-shadow-can-evolve-infinitely
ultimate-shut-in
undead-catastrophe-a-sea-of-bones-at-my-command
unrivaled-spear-demon
versatile-sword-cultivator
veteran-of-the-apocalypse
villain-regained-his-sanity
villain-to-kill
villains-are-destined-to-die
warrior-high-school-dungeon-raid-department
weak-hero
welcome-to-dungeon-hotel
what-a-bountiful-harvest-demon-lord
why-i-quit-being-the-demon-king
winning-shot
world-destruction-war
worlds-strongest-straight-punch
xu-n-ji-n-xi-n-z-the-mirror-legacy
you-think-it-s-easy-rewriting-a-story
youngest-sister-in-law-in-a-tragic-reverse-harem
youngest-son-of-the-renowned-magic-clan
`.trim().split("\n"));

  function refuse(reason) {
    return new Error(`${NAME} title is not available in this module (adult/mature content is excluded: ${reason}).`);
  }

  function assertReviewed(slug) {
    if (!REVIEWED_SAFE.has(slug)) throw refuse("it is not on the reviewed list");
  }

  function assertClean(details) {
    if (!details.genres.length) throw refuse("its genres could not be read");
    const hit = details.genres.find((genre) => BLOCKED_GENRE_PATTERN.test(genre));
    if (hit) throw refuse(`it is tagged "${hit}"`);
    if ([details.title, ...details.alternativeTitles, details.description].some((text) => BLOCKED_TEXT_PATTERN.test(text))) {
      throw refuse("its name or synopsis is adult-themed");
    }
  }

  // --- parsing ----------------------------------------------------------------
  // The page data is a stream of string pieces handed to self.__next_f.
  function pageData(html) {
    let text = "";
    for (const piece of String(html || "").matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) text += JSON.parse(piece[1]);
    if (!text) throw new Error(`${NAME} page did not contain readable data.`);
    return text;
  }

  // Reads the JSON object or array that starts at the end of `marker`.
  function valueAfter(text, marker) {
    const at = text.indexOf(marker);
    if (at < 0) return null;
    // The marker ends with the bracket that opens the value.
    const start = at + marker.length - 1;
    let depth = 0;
    let quoted = false;
    for (let index = start; index < text.length; index += 1) {
      const character = text[index];
      if (quoted) {
        if (character === "\\") index += 1;
        else if (character === '"') quoted = false;
      } else if (character === '"') quoted = true;
      else if (character === "{" || character === "[") depth += 1;
      else if (character === "}" || character === "]") {
        depth -= 1;
        if (depth === 0) {
          try { return JSON.parse(text.slice(start, index + 1)); } catch (_) { return null; }
        }
      }
    }
    return null;
  }

  function parseCards(html) {
    const cards = [];
    const seen = new Set();
    for (const match of String(html || "").matchAll(new RegExp(`<a\\b[^>]*\\bhref="/manga/(${SLUG})"[^>]*>\\s*(<img\\b[^>]*>)`, "g"))) {
      const title = cleanText(decodeEntities((match[2].match(/\balt="([^"]*)"/) || [])[1])).replace(/\s+Manga Cover$/i, "");
      if (!title || seen.has(match[1])) continue;
      seen.add(match[1]);
      cards.push({ slug: match[1], title, image: mediaURL(decodeEntities((match[2].match(/\bsrc="([^"]*)"/) || [])[1])) });
    }
    return cards;
  }

  function parseSeries(html, slug) {
    const text = pageData(html);
    const manga = valueAfter(text, '{"manga":{');
    const newest = valueAfter(text, '"chapters":[');
    if (!manga || !manga.id || !cleanText(manga.title) || !Array.isArray(newest) || !text.includes(`"slug":${JSON.stringify(slug)}`)) {
      throw new Error(`${NAME} title page was not recognised.`);
    }
    let schema = null;
    for (const block of html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
      let data = null;
      try { data = JSON.parse(block[1]); } catch (_) { continue; }
      if (data && data["@type"] === "ComicSeries") schema = data;
    }
    if (!schema || schema.url !== seriesURL(slug)) throw new Error(`${NAME} title page did not identify its series.`);
    const href = seriesURL(slug);
    const list = (value) => (Array.isArray(value) ? value : []).map(cleanText).filter(Boolean);
    const author = cleanText(manga.author);
    const details = {
      id: href,
      href,
      url: href,
      title: cleanText(manga.title),
      alternativeTitles: list(schema.alternateName),
      description: cleanText(schema.description),
      image: mediaURL(manga.cover),
      author,
      authors: [author, cleanText(manga.artist)].filter((value, index, all) => value && all.indexOf(value) === index),
      genres: Array.from(new Set([...list(manga.genres), ...list(schema.genre)])),
      status: cleanText(manga.status) || "Unknown",
      type: cleanText(manga.type),
      year: cleanText(manga.release),
    };
    return { details, mangaID: manga.id, chapterCount: Number(manga._count && manga._count.chapters) || 0, newest };
  }

  // The reader page holds the pages of one chapter and every chapter number.
  function parseReader(html, series, slug, number) {
    const text = pageData(html);
    const chapter = valueAfter(text, '"chapterData":{');
    const all = valueAfter(text, '"allChapters":[');
    if (!chapter || !Array.isArray(all)) throw new Error(`${NAME} chapter page did not contain reader data.`);
    if (chapter.mangaId !== series.mangaID || chapter.chapterNumber !== number || !text.includes(`"slug":${JSON.stringify(slug)},"chapterNum":`)) {
      throw new Error(`${NAME} chapter does not belong to the selected title.`);
    }
    const numbers = Array.from(new Set(all.map((entry) => entry && entry.chapterNumber).filter((value) => typeof value === "number" && value >= 0)));
    return { chapter, numbers };
  }

  function parseImages(chapter) {
    const source = Array.isArray(chapter.images) ? chapter.images : [];
    const urls = source.map(mediaURL);
    if (!urls.length || urls.some((url) => !url)) throw new Error(`${NAME} chapter returned no readable pages.`);
    for (const url of urls) {
      const expiry = (url.match(/[?&]exp=(\d+)/) || [])[1];
      if (expiry && Number(expiry) * 1000 < Date.now() + MIN_IMAGE_LIFETIME) throw new Error(`${NAME} page addresses have expired. Try again later.`);
    }
    return Array.from(new Set(urls)).map((url) => ({ url, headers: { ...IMAGE_HEADERS } }));
  }

  // --- handlers ---------------------------------------------------------------
  async function allowedSeries(slug) {
    assertReviewed(slug);
    const series = parseSeries(await fetchPage(seriesURL(slug)), slug);
    assertClean(series.details);
    return series;
  }

  const FEEDS = { popular: "sort=trending&period=day", latest: "" };

  async function listing(filter, page) {
    const currentPage = Math.max(1, Math.floor(Number(page)) || 1);
    const query = [filter, currentPage > 1 ? `page=${currentPage}` : ""].filter(Boolean).join("&");
    const html = await fetchPage(`${BASE_URL}/browse${query ? `?${query}` : ""}`);
    const cards = parseCards(html);
    if (!cards.length && !/No manga found/i.test(html)) {
      if (currentPage > 1) return { items: [], hasMore: false };
      throw new Error(`${NAME} listing page was not recognised.`);
    }
    const items = cards
      .filter((card) => REVIEWED_SAFE.has(card.slug) && !BLOCKED_TEXT_PATTERN.test(card.title))
      .map((card) => ({ id: seriesURL(card.slug), href: seriesURL(card.slug), title: card.title, image: card.image }));
    return { items, hasMore: cards.length > 0 && new RegExp(`href="/browse\\?[^"]*page=${currentPage + 1}(?:"|&)`).test(html) };
  }

  async function searchResults(query, page = 1) {
    const text = String(query || "").trim();
    if (!text) return { items: [], hasMore: false };
    if (text.startsWith("__feed:")) return discoveryFeed(text.slice(7), page);
    return listing(`search=${queryValue(text.slice(0, 200))}`, page);
  }

  async function extractDetails(id) {
    return (await allowedSeries(seriesSlug(id))).details;
  }

  async function extractChapters(id) {
    const slug = seriesSlug(id);
    const series = await allowedSeries(slug);
    const dates = new Map();
    for (const entry of series.newest) {
      if (entry && typeof entry.chapterNumber === "number") dates.set(entry.chapterNumber, entry);
    }
    if (!dates.size) throw new Error(`${NAME} returned no chapters for this series.`);
    let numbers = Array.from(dates.keys());
    if (series.chapterCount > numbers.length) {
      // The title page only carries the newest chapters; a reader page has them all.
      const newest = numbers[0];
      numbers = parseReader(await fetchPage(chapterURL(slug, newest)), series, slug, newest).numbers;
      if (numbers.length < series.chapterCount) throw new Error(`${NAME} chapter list was incomplete.`);
    }
    return numbers.sort((a, b) => b - a).map((number) => {
      const href = chapterURL(slug, number);
      const entry = dates.get(number) || {};
      const name = cleanText(entry.title);
      return {
        id: href,
        href,
        url: href,
        title: name && !/^chapter\b/i.test(name) ? `Chapter ${number}: ${name}` : `Chapter ${number}`,
        number,
        releaseDate: (String(entry.createdAt || "").match(/^\d{4}-\d{2}-\d{2}/) || [null])[0],
        language: "en",
      };
    });
  }

  async function extractImages(id) {
    const { slug, number } = chapterParts(id);
    // The title must pass the content gate, and the page must be that title's.
    const series = await allowedSeries(slug);
    const { chapter, numbers } = parseReader(await fetchPage(chapterURL(slug, number)), series, slug, number);
    if (!numbers.includes(number)) throw new Error(`${NAME} chapter does not belong to the selected title.`);
    return parseImages(chapter);
  }

  async function discoveryHome() {
    const popular = await listing(FEEDS.popular, 1);
    const latest = await listing(FEEDS.latest, 1);
    return {
      sections: [
        { id: "popular", title: "Trending", items: popular.items },
        { id: "latest", title: "Latest updates", items: latest.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    return listing(String(feedID || "").toLowerCase() === "latest" ? FEEDS.latest : FEEDS.popular, page);
  }

  const handlers = { searchResults, extractDetails, extractChapters, extractImages, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
