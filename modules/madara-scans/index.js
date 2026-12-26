"use strict";

(() => {
  // Madara Scans (madarascans.net): WordPress "mangareader" theme, plain
  // server-rendered HTML.
  //
  // PAID CHAPTERS. The newest chapters of most series cost coins. On the title
  // page a locked row has no link: its <a> carries data-coin and opens
  // #lockedChapterModal. Only rows with a real chapter link and no lock marker
  // are listed, and extractImages re-reads the live title page and refuses any
  // chapter that is not in that free list, so a guessed chapter URL is refused.
  //
  //   listings   GET /series/?order=popular|update&page=N
  //   search     GET /?s=<query>  and  /page/N/?s=<query>
  //   title      GET /series/<slug>/
  //   chapter    GET /<chapter-slug>/   (page images in ts_reader.run({...}))
  const NAME = "Madara Scans";
  const BASE_URL = "https://madarascans.net";
  const SERIES_PATH = "series";
  const HOST_PATTERN = "(?:www\\.)?madarascans\\.net";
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
  const MAX_UNKNOWN_LOOKUPS = 5;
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
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_, decimal) => String.fromCodePoint(parseInt(decimal, 10)))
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

  function absoluteURL(value) {
    const input = decodeEntities(String(value || "").trim());
    if (/^https?:\/\//i.test(input)) return encodeStrict(input.replace(/^http:/i, "https:"));
    if (input.startsWith("//")) return encodeStrict(`https:${input}`);
    if (input.startsWith("/")) return encodeStrict(`${BASE_URL}${input}`);
    return "";
  }

  const SLUG = "[a-z0-9%][a-z0-9._%-]*";
  function normalizedSeriesURL(value) {
    const match = encodeStrict(String(value || "").trim())
      .match(new RegExp(`^(?:https://${HOST_PATTERN})?/${SERIES_PATH}/(${SLUG})/?(?:[?#].*)?$`, "i"));
    if (match && match[1].toLowerCase() !== "list-mode") return `${BASE_URL}/${SERIES_PATH}/${match[1].toLowerCase()}/`;
    throw new Error(`Invalid ${NAME} series identifier.`);
  }

  function normalizedChapterURL(value) {
    const match = encodeStrict(String(value || "").trim())
      .match(new RegExp(`^(?:https://${HOST_PATTERN})?/(${SLUG})/?(?:[?#].*)?$`, "i"));
    if (match && !/^(?:manga|series|genres|page|login|register|bookmarks?|packages-store|wp-.*)$/i.test(match[1])) {
      return `${BASE_URL}/${match[1].toLowerCase()}/`;
    }
    throw new Error(`Invalid ${NAME} chapter identifier.`);
  }

  function slugOf(seriesURL) {
    return (String(seriesURL).match(new RegExp(`/${SERIES_PATH}/([^/?#]+)`)) || [])[1] || "";
  }

  const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
  function parseDate(value) {
    const match = String(value || "").trim().toLowerCase().match(/^([a-z]+)\s+(\d{1,2}),\s*(\d{4})$/);
    const month = match ? MONTHS.indexOf(match[1]) + 1 : 0;
    if (!month) return null;
    return `${match[3]}-${String(month).padStart(2, "0")}-${match[2].padStart(2, "0")}`;
  }

  // --- content gate -----------------------------------------------------------
  // Adult / sexualised titles are excluded everywhere. Listing cards carry no
  // genres, so listings use a snapshot (2026-12-26) read from the site's own
  // genre filters. BLOCKED (an adult genre, no genres at all, or picked out by hand
  // review) is hidden, SAFE is shown, and a title
  // in neither list is checked on its own page (at most MAX_UNKNOWN_LOOKUPS per
  // call; the rest are hidden). Details, chapters and images always re-check the
  // live title page. Unreadable genres refuse the title.
  const ADULT_GENRE_PATTERN = /adult|mature|smut|ecchi|erotic|hentai|porn|r-?18|18\+|nsfw|sexual|yaoi|yuri|sho[uj]+o.?ai|shounen.?ai|boys.?love|girls.?love|\b[bg]l\b|lemon|loli|shota|doujin|harem|gore/i;
  const ADULT_TITLE_PATTERN = /hentai|porn|\bsex(?:y|ual|ually)?\b|erotic|\bnsfw\b|\br-?18\b|\becchi\b|lolicon|shotacon|uncensored|\bmilf\b/i;
  const NON_COMIC_TYPE = /novel/i;
  const SNAPSHOT_BLOCKED = new Set(`
how-a-catastrophic-necromancer-retires
my-empress-apprentice-is-becoming-evil
a-former-pastors-guide-to-surviving-another-world
a-heroic-tale-about-starting-with-a-personal-relations-cheat-ability-and-letting-others-do-the-job
a-town-thats-too-convenient-for-me-unrivaled-harem-in-another-world-with-ruler-skills
after-improperly-licking-like-a-dog-i-became-a-billionaire
as-a-god-tier-tycoon-its-only-reasonable-for-me-to-be-a-scumbag-right
avenger-of-mystical-eyes-blood-parasite
back-from-the-abyss-i-am-the-disaster
betrayed-by-all-eight-empresses-reborn-into-gut-wrenching-regret
breakers
cash-back-unlimited-financial-freedom
class-saiyasune-de-urareta-ore-wa-jitsu-wa-saikyou-parameter
copy-skills-with-affinity
cultivation-begins-by-raising-the-demon-clans-empress
damn-necromancer
day-walker
dog-eat-dog
dorei-shounin-shika-sentakushi-ga-nai-desu-yo-harem-nani-sore-oishii-no
dream-beast-hunter
from-rural-instructor-to-sword-saint
goddess-evolution
he-exiled-reincarnated-prince-creates-the-strongest-village-with-his-auto-crafting-skill
healing-at-the-academy-convenience-store
hime-kishi-sama-no-himo
how-to-live-as-a-civil-servant-in-murim
humble-system-kneel-and-beg-me-to-be-invincible
hundred-wives-all-saintesses-call-me-husband
i-got-reincarnated-as-a-mid-boss-who-dies-at-the-start-of-a-game
i-married-the-dragon-i-killed
i-reincarnated-as-a-minor-villain-mob-and-somehow-became-famous
i-said-id-do-science-popularization-but-all-my-fans-are-witches
i-send-express-delivery-with-godly-grand-rewards
i-shall-create-the-heros-legend-behind-the-heros-legend-the-heroics-of-a-royal-road-killer
i-the-outcast-hero-built-the-worlds-most-powerful-dungeon
i-the-weakest-level-1-adventurer-used-wall-hacks-to-level-up
i-was-thrown-into-an-unfamiliar-manga
im-stuck-on-the-same-day-for-a-thousand-years
im-the-only-one-with-a-failure-of-a-skill-in-another-worlds-summoning-rebellion-until-the-weakest-skill-absorption-swallows-everything
invincible-mumu
isekai-yakkyoku
kaban-no-yuusha-no-isekai-nonbiri-tabi-jitsuwa-kaban-wa-nani-demo-kyuushuu-dekirushi-nihon-kara-nandemo-toriyose-ga-dekiru-cheat-bukideshita
kanchigai-no-atelier-meister
kuni-wo-owareta-ryuushi-san-hirowareta-ringoku-de-ukkari-musou-shite-shimau-jakushou-kokka-ga-tairiku-saikyou-no-ryuu-no-rakuen-ni-naru-made
kuro-no-shoukanshi
legendary-car-hailing-system
maou-sama-retry-r
mr-kim-strikes-it-rich-with-auto-hunting
mr-zombie
musou-no-kaitaishi
my-disciples-cultivate-while-i-slack-off
my-enemies-became-my-companions
nuclear-slash-technique-one-hit-one-kill
ore-dake-chou-tensai-renkinjutsushi-yuruui-atelier-seikatsu-hajimemashita
overpowered-in-another-world-with-a-brainwashing-skill-ill-be-executed-if-im-found-out-so-i-tried-to-live-an-honest-life-but-now-im-surrounded-by-beautiful-girl
perfect-revenger
physics-of-the-wasteland
prepaid-dragon-king-tanks-everything
primordial-ten-fiends-others-tame-beasts-i-tame-beast-girls
raven-of-the-shadow-war
reborn-as-a-doomed-demon-lord-but-im-a-full-strategy-streamer
reborn-in-journey-to-the-west-the-strongest-white-bone-great-sage
reincarnated-as-the-lazy-and-villainous-noble-i-broke-the-scenario-and-became-the-most-formidable-with-extraordinary-magic
saijaku-kizoku-ni-tensei-shita-node-akuyaku-tachi-o-atsumetemita
saitei-rank-no-boukensha-yuusha-shoujo-wo-sodateru-orette
shut-up-evil-dragon-i-dont-want-to-raise-a-child-with-you-anymore
since-my-previous-life-was-a-wise-man-i-can-afford-to-live
summoner-of-calamity
surviving-in-an-rpg-maker-horror-game
sword-master-who-leapt-through-time
the-3rd-prince-of-the-fallen-kingdom-returns
the-fallen-knight-returns-with-the-power-of-the-phoenix
the-golden-world-to-you
the-hero-returns-for-the-millionth-time
the-holy-sword-that-was-helped-by-a-hero-the-other-day
the-lawyer-who-sees-through-faces
the-man-dying-to-live
the-ossan-newbie-adventurer-trained-to-death-by-the-most-powerful-party-became-invincible
the-prodigys-return-the-worlds-strongest-regresses-to-rewrite-humanitys-extinction-ending
the-reincarnated-scum-hunter
the-reincarnation-of-the-strongest-onmyoji-these-monsters-are-too-weak-compared-to-my-youkai
the-samurai-of-the-divine-shadow-dominates-at-the-academy-the-samurai-of-the-divine-shadow-dominates-at-the-academy
the-strongest-female-masters-who-are-trying-to-raise-me-up-are-in-shambles-over-their-training-policy
the-sword-god-from-the-ruined-world
the-terror-incident-at-samguk-peace-high-school
the-thousand-faced-actor
the-three-genius-siblings-founded-the-wudang-sect-for-fun
the-weakest-awakened-rises-through-slime-synthesis
the-world-class-extras-walkthrough
the-yellow-haired-villain-in-the-female-main-characters-novel-wants-happiness
thrown-into-murim-with-an-instant-kill-skill
virgin-knight-i-became-the-frontier-lord-in-a-world-ruled-by-women
zero-damage-sword-saint-i-enrolled-in-a-magic-school-and-wound-up-in-a-contract-with-the-demon-queen
`.trim().split("\n"));
  const SNAPSHOT_SAFE = new Set(`
0th-correctional-officer
100-million-years-later-the-ultimate-weapons-return
accident-handling-department-new-recruit
after-being-laid-off-i-got-hundreds-of-millions-of-systems-and-i-upgraded-them-alone
after-being-reincarnated-i-will-reach-the-top-with-my-divergent-cheats
alius-the-supernatural-avenger
all-hail-the-sect-leader
all-people-fled-the-famine-and-my-items-can-be-upgraded
ancient-animal-tales
another-god-of-war-manhua
anti-hero-at-the-bottom-of-the-job-caste-system
apocalypse-heatwave-i-became-a-god-through-my-safehouse
arcane-sniper
arm-of-the-abomination
artemis
as-a-member-of-the-demi-god-race-i-want-to-live-a-normal-life-in-another-world
ash-the-gray-fired-from-the-imperial-knights-im-turning-my-dull-life-around-in-the-dungeon-city
axe-god-the-invincible-road
bad-business
battle-aristocracy
beast-saga
become-an-adventurer-defeating-dungeons-with-a-skillboard
berserk-of-gluttony
beyond-the-abyss-of-the-spirit-labyrinth
beyond-the-timescape
black-corporation-joseon
black-fox-sword-master-of-mount-kunlun
cast-as-the-murderer
cat-came
cerberus
chronicles-of-the-blood-demon
city-of-sin
concept-grasping-magic-genius
criminal-transfer-student
cyberpunk-chivalry
da-capo-for-the-musical-genius
dead-end-demonics-the-first-returnee
death-penalty
decide-to-be-a-villain
defend-your-territory-with-trained-monsters
demon-king-awakening
demonic-cult-bully
detectives-demon-record
devil-ice
devilish-son-in-law
divine-artifact-master-my-infinite-goddess-contracts
divine-eyed-licht-the-strongest-blind-avenger
doctor-brothers
dominating-the-wasteland-i-control-an-immortal-sect-in-the-apocalypse
doomsday-arrival-evolution-into-the-crimson-king
doomsday-game-rise-of-the-villain
dukedoms-legendary-prodigy
dungeon-haishin-wo-kiriwasurerta-yuumei-haishinsha-wo-tasuketara-densetsu-no-tansakusha-toshite-bazuri-hajimeta-inkya-no-ore-nazo-skill-da-to-omotteita-rule-mushi-de-ukkari-musou
eldest-senior-lee-huis-second-chance-in-life
erica-when-a-friend-is-obsessed-with-me
escape-from-another-world
even-though-i-am-an-absolute-father-this-is-my-first-time
fantasy-ginga-nande-uchuu-ni-goblin-ya-orc-ga-iru-nda
fate-reroll-toppler-of-kings
fighting-uncle
for-the-strongest-dungeon
friend-counter
from-a-million-view-fitness-youtuber-to-a-powerless-nobody-in-a-webtoon
game-invasion-awakening-a-god-tier-talent-at-the-start
genius-blacksmiths-game
global-awakening-im-a-necromancer-and-i-alone-am-a-disaster
global-awakening-the-synthesis-master-starts-with-an-undead-army
global-game-i-can-amplify-everything-by-a-hundred-times
global-horror-i-activated-a-cheat-custom-mall
global-job-change-starting-with-the-hidden-class-necromancer-lord
global-superpowers-awakened-with-the-divine-zixiao-thunder
god-of-killers
gods-cuisine
goguryeo-taewang-micheon
good-guy
got-a-gallery-in-the-wild
great-sage-of-100-magic-stones
hakkou-shounen-no-shiawase-na-majutsu-kakumei
half-blood
hell-login
hero-killer
high-martial-a-lone-warrior-who-crushes-three-thousand-sovereigns
high-martial-genius-is-just-the-threshold
high-wave-warning
hitoribocchi-no-isekai-kouryaku
honestly-this-dog-thinks-of-nothing-but-his-grandchild-the-dog-life-demon-kings-unfinished-business
how-i-became-king-by-eating-monsters
how-to-build-a-time-machine
how-to-live-as-a-vampire-lord
how-to-survive-in-a-ruined-world-as-a-grade-4-human
how-to-survive-the-horror-novel-i-wrote
howling
i-became-a-cheat-tier-skill-thief
i-became-a-civil-servant-in-a-magical-world
i-became-a-genius-at-the-academy-in-a-world-where-magic-reigns-supreme
i-became-a-white-impermanence
i-became-a-wizard-in-a-medieval-fantasy-world
i-became-the-berserker-of-the-world-i-created
i-became-the-scoundrel-first-prince
i-became-the-ultimate-necromancer-through-the-cursed-skill-undeadification
i-became-the-villain-the-hero-is-obsessed-with
i-became-the-youngest-martial-god
i-gained-power-in-a-post-apocalyptic-world-and-became-unrivaled-in-the-real-world
i-live-stream-goods-in-the-three-realms
i-offered-cup-noodles-to-the-gods
i-owe-billions-in-debt-so-i-was-forced-to-work-for-an-evil-god
i-picked-up-a-grimoire-and-became-a-wizard
i-sacrificed-10000-trash-skills-to-obtain-a-god-tier-skill-and-became-unrivale
i-started-with-the-mythical-talent-killing-gods-with-one-sword
i-was-mistaken-as-an-s-class-employee
illusion-hunter-from-another-world
im-an-undercover-agent-in-the-demon-nation
im-the-evil-lord-of-an-intergalactic-empire
im-the-king-of-trade-in-this-life
im-the-only-one-who-knows-that-jobless-is-the-strongest
im-the-only-ranker-who-can-clear-the-hidden-dungeon
impossible-delivery
infinite-awakening
infinite-breakthrough
infinite-extraction-the-beginning-of-the-nuclear-flattening-of-the-world-of-immortal-cultivation
insector
inu-to-yuusha-wa-kazaranai
investing-all-my-savings-to-become-the-strongest-before-the-service-ends
invincible-with-only-a-single-point-of-hp
is-it-bad-that-the-main-characters-a-roleplayer
isekai-de-cheat-skill-wo-te-ni-shita-ore-wa-genjitsu-sekai-wo-mo-musou-suru-level-up-wa-jinsei-wo-kaeta
it-turns-out-that-i-am-the-second-generation-of-demons
judgment-of-the-strong
kamitachi-ni-hirowareta-otoko
ken-to-mahou-to-gakureki-shakai
kidnapping-a-dragon
killing-darling-baby-ying
kim-oh-jin-and-the-strange-beasts
legend-of-the-tang-clan
leveling-up-with-monsters-shadow-sovereign
light-of-arad-forerunner
living-in-another-world-by-taking-commissions-a-relaxing-and-comfy-life-of-the-restoration-magicians-staffing-agency
living-in-this-world-with-cut-paste
living-my-best-life-with-the-heavenly-emperors-power
logging-out-is-too-hard
lookism-big-deal
lookism-prison-wars
lord-hero-of-house-remes
love-tears-apart-zombies
master-of-all-skills
maxed-talent-player
mechanic-slayer
mirror-prepayment
monopolizing-fortunes
my-disciples-are-all-big-villains
my-exclusive-evil-king-skill-is-too-overpowered
my-healing-skill-can-copy-anything-so-i-conquered-the-abyss
my-modern-dungeon-life-begins-with-gacha
my-modern-dungeon-life-continues-as-an-open-world-in-another-world
my-simulated-path-to-immortality
my-swordsmanship-record-after-gaining-the-power-of-the-gods
my-unstoppable-revenge-with-the-skills-i-absorbed
mythical-beast-influencer-project
nature-mage-ashtos-slow-life-in-an-abandoned-forest
new-employee-kim-zombie
nightmare-realm-summoner
ninja-royale-the-strongest-ninja-across-time
omniscient-first-persons-viewpoint
one-step-divine-fist
onimusha-way-of-the-sword
ougon-no-keikenchi
people-actually-think-cultivation-is-hard
peregrination-of-the-beasts
plainwalker-of-the-stigma
player-hellish-situation
player-of-the-fallen-family
primal-evolution
prosecutor-kim-seo-jin
qi-refining-level-3000-accept-the-empress-as-your-disciple
real-world-another-world-war
rebirth-monarch-of-the-dead
rebirth-of-the-thief-who-roamed-the-world
records-of-the-swordsman-scholar
red-shirt
regressed-genius-creates-mythic-items
reincarnated-as-a-new-employee
reincarnated-as-a-villager-the-miracle-of-sickle-village
reincarnated-as-the-strongest-monster-eater-revenge-on-the-tyrant-dragon
reincarnated-streamer
reincarnated-with-divine-titles
reincarnation-of-the-divine-demon
reincarnation-of-the-martial-god
restart-the-strongest-legend-of-the-regressed-player
resurrecting-10000-heroic-spirits-for-my-ultimate-revenge
return-from-the-depth
return-of-the-absolute-champion
return-of-the-banished-mage
return-of-the-dragon-girlfriend
revenge-of-the-flame-streamer
revenge-of-the-villain-slayer
revenge-of-the-wrongly-accused
revenger-apocalypse-of-vengeance
revengers
reverse-cross-the-prompt-magician
rise-of-the-living-forge
saiteihen-no-osssan-boukensha
sand-mage-of-the-scorched-desert
secret-family
shadow-master-the-peerless-legend-beneath-the-moon
shadow-slave
shinka-no-mi
silvertown-of-hell
sins-of-the-gods
slime-slayer-from-zero-to-black-steel-king
smiling-boxer
snake-immortal-the-tale-of-a-snakes-cultivation-to-immortality
solo-swordmaster
someone-threatened-to-do-it-with-a-knife
sono-bouken-sha-toriatsukai-chuui-shoutai-wa-muteki-no-geboku-tachi-wo-suberu-isekai-saikyou-no-madou-ou
speedrunning-immortal-cultivation
sss-class-regressor-has-no-conscience
star-armor-ill-slaughter-through-the-chaos-with-star-soul-generals
starting-as-the-reaper-raising-my-hand-to-summon-the-netherworld
steel-lower-class-citizens
stellar-mom
surviving-the-cataclysm
surviving-the-inverted-world-with-omnipotent-skills
surviving-the-northern-front-with-gukbap
suspect-as-confession
suterare-ouji-no-saikyou-ikada-kokka
sweet-sweeper
taixu-apartment
tales-of-the-moonlit-night
talker
tensei-shite-inaka-de-slowlife-wo-okuritai
the-academys-new-swordmaster
the-academys-weapon-replicator
the-apocalypse-needs-a-pro
the-artist-who-paints-dungeons
the-beginning-after-the-end
the-billion-luck-player
the-black-haired-us-army-general
the-bottom-feeder-scavengers-revenge
the-calamity-prince-tames-the-craziest-real-world-hero
the-chosen-hunter-returns-to-the-top
the-clans-failure-is-the-former-strongest-in-the-continent
the-crazy-villain-regains-his-sanity
the-crimson-dragon-martial-emperor
the-cursed-wardrobe-and-the-ghost-i-inherited
the-delinquent-and-the-gangster-heiress
the-demon-in-human-form
the-demon-king-is-18
the-demon-kings-friend
the-devils-advocate-hells-ruthless-prosecutor
the-discarded-son-in-laws-rise
the-divine-surgeon
the-dragon-slayer-academys-hotshot
the-eunuchs-second-life
the-exiled-reincarnated-heavy-knight-is-unrivaled-in-game-knowledge
the-exiled-strongest-barrier-mage-wants-a-peaceful-journey-with-his-wife
the-fake-master-who-accidentally-became-the-strongest
the-first-player
the-flawed-swordsman-becomes-a-conqueror
the-former-supreme-master
the-fortune-making-crafter-unrivaled-in-business-with-an-unfavored-class
the-frontier-lord-begins-with-zero-subjects-tales-of-blue-dias-and-the-onikin-alna
the-frozen-player-returns
the-game-architect-of-the-abyss
the-gardener-in-a-hunter-world
the-genius-healers-restart
the-genius-midfielders-passes-are-special
the-genius-professor-wants-an-easy-life
the-grand-cudgel-order
the-guilds-strongest-receptionist
the-heavenly-demon-destroys-the-tower
the-hero-cannot-rest
the-heros-ballad
the-hidden-side-of-alchemist-vincent
the-illegitimate-son-became-a-monster-summoner
the-immortal-genius-spearman
the-king-of-cave-will-live-a-paradise-life
the-king-of-solo-play
the-last-rebel-the-savior-android-levels-up-and-changes-the-future
the-law-of-hunting-for-the-immortal-king
the-level-1-hunter-with-infinite-titles
the-level-9999-underachiever-dominates-in-a-woman-ruled-world
the-lord-who-levels-up-by-devouring
the-low-level-knight-unrivaled-by-forbidden-flames
the-lucky-plan-of-an-idol-in-his-second-life
the-mad-dog-of-the-dukes-estate
the-magic-theory-of-the-regressed-sword-saint
the-man-of-the-aftermath
the-omniscient-trapmaster
the-overtime-salaryman-reincarnates-as-a-hero
the-pharmaceutical-chairman-is-the-absolute-poison-demon
the-profound-mirror-immortal-clan
the-rebel-of-the-apocalypse-academy
the-rebel-of-the-tyrant-noble-house
the-regressed-extra-becomes-a-genius
the-regressed-s-class-adventurers-quest-life
the-regressor-and-the-blind-saintess
the-regressor-makes-everything
the-reincarnated-demon-king-is-unrivaled-in-the-modern-world
the-reincarnated-master-craftsman
the-reincarnated-person-is-naive-a-slow-life-with-a-bonus-skill
the-reset-life-of-a-game-addict
the-retired-killer-wants-a-quiet-life
the-return-of-the-crazy-monkey-king
the-return-of-the-genius-magic-swordsman
the-return-of-the-namgung-clans-granddaughter
the-return-of-the-scorned-genius
the-return-of-the-unrivaled-genius
the-returnees-hidden-strategy-stream
the-revenge-of-the-regressed-s-class-hero
the-rise-of-the-bottom-ranked-spirit-user
the-ruler-of-darkness
the-s-class-butler
the-saint-levels-up-through-necromancy
the-savior-zero-saving-the-world-with-a-unique-skill-from-zero-magic
the-sewer
the-son-of-the-first-emperor-kills-enemies-and-becomes-a-god
the-strongest-assassin-levels-up-in-another-world
the-strongest-conquer-of-the-catacombs
the-strongest-level-0-unrivaled-with-the-analysis-skill
the-strongest-priest-theres-nothing-wrong-with-wielding-a-hammer-right
the-strongest-sword-saint-reincarnated-into-a-prestigious-magic-family
the-surviving-player-unrivaled-in-the-second-death-game
the-sword-emperor-who-surpasses-his-previous-life
the-sword-forging-great-hero-the-scrap-favored-by-the-gods
the-swordsmanship-familys-butler-was-the-heroic-emperor
the-third-generation-chaebol-takes-everything
the-top-rankers-aspiring-writer-life-manual
the-transcendent-holy-swordsman-regresses-as-the-youngest-son-of-a-magic-swordsman-family
the-transcendent-martial-emperor
the-ultimate-enchanter-rising-from-the-weakest-after-making-a-contract-with-a-goddess
the-ultimate-prodigy
the-universes-worst-rescue-guide
the-unlimited-bacteriomancer
the-vengeance-contractor
the-veteran-healer-is-overpowered
the-veteran-swordmasters-stream
the-wall-street-geniuss-final-investment-playbook
the-weakest-slime-i-once-saved-became-the-strongest-and-now-wont-leave-my-side
the-widower-old-man-returns-as-a-tengu
the-wind-mage
the-worlds-best-jegal-academy
the-worlds-strongest-is-from-a-third-rate-martial-clan
the-youngest-son-of-the-assassin-family-regresses-with-the-power-of-the-five-great-demon-lords
the-youngest-son-of-the-eunhae-merchant-group
there-is-hell-behind-the-door
theres-no-king-sejong-in-my-joseon
titan-forge
tomb-raider-king-end-line
trait-master-the-strongest-rise-with-unlimited-potential
trapped-in-a-crazy-world-as-an-extra
trillions-of-resources-in-apocalypse
tsukaenai-to-oidasareta-seikatsu-mahoutsukai-mugen-no-maryoku-de-seikatsu-musou
underworld-monarch-i-am-the-abyss
unordinary
unrivaled-dungeon-summoner-the-strongest-adventurers-demon-army-contract
urban-dragon-revealed
useless-wizard
warrior-cariel
with-a-no-cooldown-cheat-i-can-transform-into-an-undead-calamity
world-destruction-battle
worlds-strongest-survivor
yakuza-reincarnation
yokai-come-to-the-countryside-cafe
zero-stage-education-the-boy-framed-for-a-crime
`.trim().split("\n"));

  function verdictFor(details) {
    if (!details.genres.length) return { ok: false, reason: "its genres could not be read" };
    const hit = details.genres.find((genre) => ADULT_GENRE_PATTERN.test(genre));
    if (hit) return { ok: false, reason: `it is tagged "${hit}"` };
    if (NON_COMIC_TYPE.test(details.type) || details.genres.some((genre) => NON_COMIC_TYPE.test(genre))) {
      return { ok: false, reason: "it is a novel" };
    }
    if (ADULT_TITLE_PATTERN.test(details.title)) return { ok: false, reason: "its title is adult-themed" };
    if (SNAPSHOT_BLOCKED.has(slugOf(details.href))) return { ok: false, reason: "it is on the reviewed exclusion list" };
    return { ok: true, reason: "" };
  }

  function refuse(verdict) {
    return new Error(`${NAME} title is not available in this module (adult/mature content is excluded: ${verdict.reason}).`);
  }

  // --- parsing ----------------------------------------------------------------
  function parseCards(html) {
    const items = [];
    const seen = new Set();
    const clean = String(html || "").replace(/<!--[\s\S]*?-->/g, "");
    for (const part of clean.split(/<div class=["']bsx["']\s*>/i).slice(1)) {
      const link = part.match(/<a\b[^>]*href=["']([^"']+)["'][^>]*>/i);
      if (!link) continue;
      let href;
      try { href = normalizedSeriesURL(decodeEntities(link[1])); } catch (_) { continue; }
      const titleMatch = part.match(/<div class=["']tt["'][^>]*>([\s\S]*?)<\/div>/i);
      const title = oneLine(titleMatch ? titleMatch[1] : "");
      if (!title || seen.has(href)) continue;
      seen.add(href);
      const type = (part.match(/violet-format--([a-z]+)/i) || part.match(/class=["']type ([a-z]+)["']/i) || [])[1] || "";
      const image = absoluteURL((part.match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i) || [])[1]);
      items.push({ id: href, href, title, image, type });
    }
    return items;
  }

  function parseDetailsHTML(html, href) {
    const title = oneLine((html.match(/<h1\b[^>]*itemprop=["']name["'][^>]*>([\s\S]*?)<\/h1>/i) || [])[1]);
    if (!title) throw new Error(`${NAME} details did not contain a title.`);
    const fields = new Map();
    for (const row of html.matchAll(/<tr>\s*<td>([\s\S]*?)<\/td>\s*<td>([\s\S]*?)<\/td>\s*<\/tr>/gi)) {
      fields.set(oneLine(row[1]).toLowerCase(), oneLine(row[2]));
    }
    for (const row of html.matchAll(/<div class=["']imptdt["']>\s*<h1>([\s\S]*?)<\/h1>\s*<i>([\s\S]*?)<\/i>/gi)) {
      fields.set(oneLine(row[1]).toLowerCase(), oneLine(row[2]));
    }
    const field = (label) => {
      const value = fields.get(label) || "";
      return /^[-\s]*$/.test(value) ? "" : value;
    };
    const genreBlock = (html.match(/<div class=["']seriestugenre["'][^>]*>([\s\S]*?)<\/div>/i)
      || html.match(/<span class=["']mgen["'][^>]*>([\s\S]*?)<\/span>/i) || [])[1] || "";
    const genres = Array.from(genreBlock.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)).map((entry) => oneLine(entry[1])).filter(Boolean);
    const author = field("author");
    return {
      id: href,
      href,
      url: href,
      title,
      description: stripHTML((html.match(/<div class=["']entry-content entry-content-single["'][^>]*>([\s\S]*?)<\/div>/i) || [])[1]),
      image: absoluteURL((html.match(/<div class=["']thumb["'][^>]*>\s*<img\b[^>]*\bsrc=["']([^"']+)["']/i) || [])[1]),
      authors: [author, field("artist")].filter(Boolean).filter((value, index, list) => list.indexOf(value) === index),
      author,
      genres,
      status: field("status") || "Unknown",
      type: field("type"),
      year: field("released"),
    };
  }

  // A row is free only when it links to a chapter and its markup (link targets,
  // titles and visible text removed) carries no lock/coin/price marker.
  function isLockedRow(row) {
    if (/data-coin|lockedChapterModal/i.test(row)) return true;
    const tags = (row.match(/<[^>]+>/g) || []).join(" ").replace(/\b(?:href|title|data-title|alt|src)\s*=\s*(["'])[\s\S]*?\1/gi, " ");
    return /\b(?:locked|lock|fa-lock|coins?|premium|price|paid|early-access)\b/i.test(tags);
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
      if (isLockedRow(row) || !link) { locked += 1; continue; }
      let href;
      try { href = normalizedChapterURL(decodeEntities(link[1])); } catch (_) { locked += 1; continue; }
      if (seen.has(href)) continue;
      seen.add(href);
      const title = oneLine((row.match(/<span class=["']chapternum["'][^>]*>([\s\S]*?)<\/span>/i) || [])[1]);
      if (!title) continue;
      const number = (title.match(/(?:chapter|ch\.?|episode|ep\.?)\s*([0-9]+(?:\.[0-9]+)?)/i) || title.match(/([0-9]+(?:\.[0-9]+)?)/) || [])[1];
      chapters.push({
        id: href,
        href,
        url: href,
        title,
        number: number === undefined ? null : Number(number),
        releaseDate: parseDate(oneLine((row.match(/<span class=["']chapterdate["'][^>]*>([\s\S]*?)<\/span>/i) || [])[1])),
        language: "en",
      });
    }
    if (!chapters.length) {
      throw new Error(locked ? `${NAME} has no free chapters for this series yet.` : `${NAME} returned no chapters for this series.`);
    }
    return chapters;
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
    const source = (Array.isArray(data.sources) ? data.sources : []).find((entry) => entry && Array.isArray(entry.images) && entry.images.length);
    const urls = source ? Array.from(new Set(source.images.map(absoluteURL))) : [];
    if (!urls.length || urls.some((url) => !url)) throw new Error(`${NAME} chapter returned no readable pages.`);
    return urls.map((url) => ({ url, headers: { ...IMAGE_HEADERS } }));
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

  function listURL(query, page) {
    if (query === "__feed:popular" || query === "__feed:latest") {
      const order = query === "__feed:popular" ? "popular" : "update";
      return `${BASE_URL}/${SERIES_PATH}/?${page > 1 ? `page=${page}&` : ""}order=${order}`;
    }
    return `${BASE_URL}/${page > 1 ? `page/${page}/` : ""}?s=${queryValue(query.trim().slice(0, 200))}`;
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Math.floor(Number(page)) || 1);
    const key = String(query || "");
    if (!key.trim()) return { items: [], hasMore: false };
    const isFeed = key.startsWith("__feed:");
    const html = await fetchPage(listURL(key, currentPage));
    const cards = parseCards(html);
    if (!cards.length && (isFeed || !/class=["']listupd["']|not found|no results/i.test(html))) {
      if (isFeed && currentPage > 1) return { items: [], hasMore: false };
      throw new Error(`${NAME} listing page was not recognised.`);
    }
    const items = [];
    let lookups = 0;
    for (const card of cards) {
      const slug = slugOf(card.href);
      if (SNAPSHOT_BLOCKED.has(slug) || NON_COMIC_TYPE.test(card.type) || ADULT_TITLE_PATTERN.test(card.title)) continue;
      if (!SNAPSHOT_SAFE.has(slug)) {
        const known = verdicts.get(slug);
        let verdict = known && Date.now() - known.at < VERDICT_TTL ? known.verdict : null;
        if (!verdict) {
          if (lookups >= MAX_UNKNOWN_LOOKUPS) continue;
          lookups += 1;
          try { verdict = (await loadSeries(card.href)).verdict; } catch (_) { continue; }
        }
        if (!verdict.ok) continue;
      }
      items.push({ id: card.id, href: card.href, title: card.title, image: card.image });
    }
    return { items, hasMore: cards.length > 0 && /class=["']next page-numbers["']/i.test(html) };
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
    // The chapter page names its series; that series must pass the content gate
    // and must list this chapter as free right now.
    const owner = html.match(/class=["']allc["'][^>]*>[\s\S]{0,300}?<a\b[^>]*href=["']([^"']+)["']/i);
    if (!owner) throw new Error(`${NAME} chapter page did not identify its series; refusing to open it unchecked.`);
    const series = await allowedSeries(decodeEntities(owner[1]));
    if (!parseChaptersHTML(series.html, series.details.href).some((chapter) => chapter.id === href)) {
      throw new Error(`${NAME} chapter is locked or does not belong to the selected title.`);
    }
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
