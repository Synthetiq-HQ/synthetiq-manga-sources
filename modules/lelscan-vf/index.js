"use strict";

(() => {
  // Lelscan-VF (lelscanfr.com, French): plain server-rendered HTML, no paid or
  // locked chapters seen (27 Dec 2026).
  //
  //   latest     GET /  (first page)  and  /?page=N
  //   popular    GET /  ("Le plus populaire")
  //   new titles GET /manga?page=N
  //   search     GET /manga?title=<query>&page=N
  //   title      GET /manga/<slug>            (genres + the whole chapter list)
  //   chapter    GET /manga/<slug>/<number>   (every page image, original size)
  const NAME = "Lelscan-VF";
  const BASE_URL = "https://www.lelscanfr.com";
  const HOST_PATTERN = "(?:www\\.)?lelscanfr\\.com";
  const DEFAULT_HEADERS = { Accept: "text/html,application/xhtml+xml", Referer: `${BASE_URL}/` };
  const IMAGE_HEADERS = { Accept: "image/avif,image/webp,image/*,*/*", Referer: `${BASE_URL}/` };
  const RETRYABLE_STATUS = new Set([408, 425, 500, 502, 503, 504]);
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
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', rsquo: "\u2019", lsquo: "\u2018", hellip: "\u2026", laquo: "\u00ab", raquo: "\u00bb", ndash: "\u2013", mdash: "\u2014", ldquo: "\u201c", rdquo: "\u201d", oelig: "\u0153", OElig: "\u0152", aelig: "\u00e6" };
    const marks = { acute: "\u0301", grave: "\u0300", circ: "\u0302", uml: "\u0308", cedil: "\u0327", tilde: "\u0303" };
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_, decimal) => String.fromCodePoint(parseInt(decimal, 10)))
      .replace(/&([a-z])(acute|grave|circ|uml|cedil|tilde);/gi, (_, letter, mark) => `${letter}${marks[mark.toLowerCase()]}`.normalize("NFC"))
      .replace(/&([a-z]+);/gi, (match, name) => named[name] || named[name.toLowerCase()] || match);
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

  const SLUG = "[a-z0-9][a-z0-9_-]*";
  function normalizedSeriesURL(value) {
    const match = String(value || "").trim()
      .match(new RegExp(`^(?:https://${HOST_PATTERN})?/manga/(${SLUG})/?(?:[?#].*)?$`, "i"));
    if (match && match[1].toLowerCase() !== "random") return `${BASE_URL}/manga/${match[1].toLowerCase()}`;
    throw new Error(`Invalid ${NAME} series identifier.`);
  }

  function parseChapterURL(value) {
    const match = String(value || "").trim()
      .match(new RegExp(`^(?:https://${HOST_PATTERN})?/manga/(${SLUG})/([0-9][0-9a-z._-]*)/?(?:[?#].*)?$`, "i"));
    if (!match) throw new Error(`Invalid ${NAME} chapter identifier.`);
    const series = `${BASE_URL}/manga/${match[1].toLowerCase()}`;
    return { series, number: match[2], href: `${series}/${match[2]}` };
  }

  function slugOf(seriesURL) {
    return (String(seriesURL).match(/\/manga\/([^/?#]+)/) || [])[1] || "";
  }

  // --- content gate -----------------------------------------------------------
  // Adult / sexualised titles are excluded everywhere. Cards show only the first
  // five genres, so listings use a snapshot (2026-12-27) of the whole catalogue
  // read through the site's own genre filters. BLOCKED (an adult genre, no genre
  // at all, or left out by hand review) is hidden, SAFE is shown, and a title in
  // neither list is checked on its own page (at most MAX_UNKNOWN_LOOKUPS per
  // call; the rest are hidden). Details, chapters and images always re-check the
  // live title page, which carries every genre. No genres = refused.
  // Text is matched without accents, so "Érotique" and "erotique" are the same.
  const ADULT_GENRE_PATTERN = /adult|mature|smut|ecchi|eroti|hentai|porn|r-?18|18\+|\+ ?18|nsfw|sex|nudite|yaoi|yuri|sho[uj]+o.?ai|sh[ou]+nen.?ai|boys.?love|girls.?love|\b[bg]l\b|lemon|loli|shota|doujin|harem|gore|monster.?girl|public averti|omegaverse/i;
  const ADULT_TITLE_PATTERN = /hentai|porn|\bsex(?:y|e|es|ual|ually|uel|uels|uelle|uelles)?\b|eroti|\bnsfw\b|\br-?18\b|\becchi\b|lolicon|shotacon|uncensored|non censure|sans censure|\bmilf\b|\badultes?\b|\bnue?s?\b/i;
  const ADULT_TEXT_PATTERN = /hentai|pornograph|eroti(?:que|c|sme)|\bsexuel(?:s|le|les)?\b|pour adultes?|public (?:averti|adulte|mature)|reserve aux adultes|(?:\+ ?18|18 ?\+|\b18 ans et plus|moins de 18 ans|\br-?18\b)|yaoi|\bsmut\b|\becchi\b/i;
  const NON_COMIC_TYPE = /novel|roman/i;
  const SNAPSHOT_BLOCKED = new Set(`
5-minutes-forward
amagami-san-chi-no-enmusubi
amour-egoiste
ane-naru-mono
baek-xx
batuque
berserk
bijin-onna-joushi-takizawa-san
black-butler
bones
boruto
call-me-the-devil
chainsaw-man
damn-reincarnation
dandadan
detroit-metal-city
devil-wants-to-hug
doupo-cangqiong
dr-stone
dreaming-freedom
endless-summer
entangled-with-his-cold-excellency-the-scourge
failed-to-abandon-the-villain
fairy-tail-100-years-quest
fire-brigade-of-flames
for-the-queendom
forced-to-become-the-villainous-son-in-law
free-in-dreams
from-goblin-to-goblin-god
fuufu-ijou-koibito-miman
game-of-thrones
god-of-martial-arts
grand-blue
hero-killer
how-far-can-we-go
how-to-satisfy-the-devil
hunter-x-hunter
i-am-the-fated-villain
i-am-the-strongest-awakeners
i-have-a-mansion-in-the-post-apocalyptic-world
ie-ga-moete-jinsei-dou-demo-yoku-natta-kara-nokotta-nakenashi-no-kin-de-dark-elf-no-dorei-o-katta
into-the-net
invincible-at-the-start
isekai-mahou-wa-okureteru
isekai-nonbiri-nouka
jishou-f-rank-no-oniisama-ga-game-de-hyouka-sareru-gakuen-no-chouten-ni-kunrin-suru-sou-desu-yo
juujika-no-rokunin
kekkaishi-e-no-tensei
kumo-desu-ga-nani-ka
la-fleur-de-la-bete
la-mariee-du-roi-dragon
la-visite-nocturne
manager-kim
maou-gun-saikyou-no-majutsushi-wa-ningen-datta
maria-no-danzai
martial-peak
mato-seihei-no-slave
max-talent-player
may-the-holy-one-come
merry-psycho
mes-charmes-sont-inutiles-sur-kuroiwa-medaka
momo-the-blood-taker
moonstruck
mushoku-tensei-isekai-ittara-honki-dasu
my-gift-lvl-9999-unlimited-gacha
my-wife-is-a-demon-queen
necromancer-academys-genius-summoner
nezumi-no-hatsukoi
out
pokemon-festival-of-champions
regressor-instruction-manual
remonster
ryuu-to-ayumu-nariagari-boukensha
s-rank-monster-no-behemoth
shingeki-no-kyojin
shinju-no-nectar
shuumatsu-no-valkyrie
shuumatsu-no-valkyrie-kinden-kamigami-no-apocalypse
shuumatsu-no-valkyrie-kitan-jack-the-ripper-no-jikenbo
skeleton-soldier
solo-max-level-newbie
sono-bisque-doll-wa-koi-wo-suru
star-martial-god-technique
strongest-leveling
tales-of-demons-and-gods
tensei-shitara-slime-datta-ken
the-body-says
the-boys
the-cafe-terrace-and-its-goddesses
the-evil-girl-is-the-emperor
the-extras-academy-survival-guide
the-fable-the-second-contact
the-girl-from-random-chatting
the-heroine-wants-me-as-her-sister-in-law
the-irregular-of-the-royal-academy-of-magic
the-runway
the-walking-dead
tokyo-ghoulre
traces-of-the-moon
tsuki-ga-michibiku-isekai-douchuu
uchi-no-musume
undead-unluck
uq-holder
usogui
valhalla-saga
vinland-saga
who-stole-the-empress
world-customize-creator
yomotsuhegui-le-fruit-du-royaume-des-morts
yondome-wa-iyana-shi-zokusei-majutsushi
`.trim().split("\n"));
  const SNAPSHOT_SAFE = new Set(`
1hp-club
3cm-hunter
6-worlds-of-cultivation
80-tian-zhengjiu-shijie
99-wooden-stick
990k-ex-life-hunter
a-gauche-apres-le-soleil
a-modern-man-who-transmigrated-into-the-murim-world
a-returners-magic-should-be-special
absolute-necromancer
absolute-regression
absolute-sword-sense
academys-genius-swordmaster
adventure-of-god
all-football-talent-are-mine
an-one-on-one-your-highness
ao-ashi
ao-no-hako
apex-gamer-returns
apocalyptic-thief
archmage-transcending-through-regression
arena
assassin-de-aru-ore-no-sutetasu-ga-yuusha-yori-mo-akiraka-ni-tsuyoi-nodaga
assassins-creed-forgotten-temple
asterix
astro-baby
auto-hunting-with-my-clones
bad-boy
bai-lian-cheng-shen
beacon-of-dawn
belle-mere-en-mode-survie
bizarre-restaurant
black-clover
black-haze-2025
bleach
bloodhounds-regression-instinct
blue-lock
boruto-two-blue-vortex
boundless-necromancer
build-up
burnout-shock
buyuden
cangqiong-bang-zhi-shengling-ji
cangqiong-bang-zhi-wan-shou-gui-yuan
captain-where-is-this-battlefield
catastrophic-necromancer
catastrophic-priest
change-moi
childhood-friend-of-the-zenith
chronicles-of-heavenly-demon
chronicles-of-the-demon-faction
chronicles-of-the-martial-gods-return
crazy-leveling-system
da-zhu-zai
damn-demonic-swords
dao-of-the-bizarre-immortal
darling-why-do-you-regret-it
de-grace
dead-rock
death-is-the-only-ending-for-the-villainess
demon-evolution
deor
digimon-liberator
disciple-of-the-three-kings
doctors-player
dogsred
dorei-tensei-sono-dorei-saikyou-no-moto-ouji-ni-tsuki
dororo-reverse
double-click
douluo-dalu-4-zhongji-douluo
dragon-ball-super
dragon-chef
dragon-devouring-mage
dragon-et-cameleon
drug-eating-genius-mage
dukedoms-legendary-prodigy
dungeon-odyssey
dungeon-reset
dungeons-artifacts
edens-zero
eleceed
emperors-sword
empress-hunt
estea-inheritor-of-the-magic-of-the-beginning
estio
even-the-demon-king-one-step-at-a-time
everyone-else-is-a-returnee
evolution-begins-with-a-big-tree
existence
fais-moi-humain
falling-for-a-dying-princess
fanatidole
fated-to-be-loved-by-villains
find-the-crown
foam-of-the-sea
foreigner-on-the-periphery
four-knights-of-the-apocalypse
gachi-akuta
gachiakuta
gamaran-le-tournoi-ultime
garbage-time
genius-martial-arts-trainer
genius-of-the-unique-lineage
genius-prismatic-mage
ghost-fixers
giant-killing
global-martial-arts
goblins-night
hajime-no-ippo
hand-over-the-money
hard-carry-support
heavenly-inquisition-sword
helmut-the-forsaken-child
hiding-a-logistics-center-in-the-apocalypse
hiding-out-in-an-apocalypse
highest-level-returnee
hima-ten
hoping-for-my-death
how-to-fight
how-to-live-as-a-villain
how-to-raise-your-skeletons
i-am-invincible-in-this-world
i-awoke-as-a-god-after-auto-battling-for-a-million-years
i-became-a-doting-father
i-became-a-part-time-employee-for-gods
i-became-the-despised-granddaughter-of-the-powerful-martial-arts-family
i-became-the-king-by-scavenging
i-became-the-mad-emperor
i-became-the-male-leads-female-friend
i-became-the-tyrants-servant
i-became-the-wife-of-the-male-lead
i-became-the-youngest-prince-in-the-novel
i-got-a-fake-job-at-the-academy
i-got-lucky-and-pulled-a-10th-rank-summon
i-grow-stronger-by-eating
i-have-to-be-a-monster
i-killed-an-academy-player
i-obtained-a-mythic-item
i-reincarnated-as-an-sss-ranked-goblin
i-reincarnated-as-the-crazed-heir
i-returned-as-an-fff-class-witch-doctor
i-robbed-the-storehouse-of-the-god
i-will-escape-from-the-flower-of-ordeals
i-will-rewrite-the-dead-end-novel
ichi-the-witch
im-dating-a-psychopath
im-going-to-destroy-this-country
im-not-that-kind-of-talent
im-really-not-the-evil-gods-lackey
imprisoned-with-the-horror-games-male-lead
individualistic-love
infinite-mage
insanely-talented-player
invincible
ive-been-mistaken-for-a-soccer-genius
janice
jujutsu-kaisen
jungle-juice
just-hold-my-hand
juvenile-detention-center
kage-no-jitsuryokusha-ni-naritakute
kagura-bachi
kaiju-no-8
kali-the-boxer
kalli-the-champion
kanzen-kaihi-healer-no-kiseki
kaoru-hana-wa-rin-to-saku
kenka-revenge
kill-the-dragon
killer-peter
kimetsu-no-yaiba
king-of-ghosts
king-of-violence
kingdom
la-maison-demilie
la-reincarnation-du-demon-celeste
le-donjon-de-naheulbeuk
legend-of-the-northern-blade
legend-of-the-reincarnated-demon-god
legend-of-the-tyrant-empress
legendary-blacksmiths-vengeance
legendary-rankers-comeback
les-legendaires
les-nombrils
level-1-player
level-up-with-skills
leveling-up-with-a-sword
leveling-with-the-gods
light-of-arad-forerunner
limit-breaker
limited-extra-time
limperatrice-remariee
logging-10000-years-into-the-future
login-as-monster
love-letter-from-the-future
magic-emperor
magic-level-99990000-all-attribute-great
mairimashita-iruma-kun
marriage-toxin
martial-arts-reigns
mashle
materialistic-princess
mercenary-enrollment
mission-yozakura-family
mon-boss-le-fou
monogatari-no-kuromaku-ni-tensei-shite
moon-shadow-sword-emperor
mount-hua-sects-genius-phantom-swordsman
mr-zombie
my-aggravating-sovereign
my-bias-gets-on-the-last-train
my-child-will-have-a-different-father
my-dad-is-too-strong
my-exclusive-tower-guide
my-giant-nerd-boyfriend
my-hero-academia
my-husband-hides-his-beauty
my-school-life-pretending-to-be-a-worthless-person
my-way-of-killing-gods-in-another-world
my-wife-is-actually-the-empress
myst-might-mayhem
nano-machine
naruto
negai-no-astro
noblesse
omniscient-readers-viewpoint
one-piece
one-punch-man
otherworldly-sword-kings-survival-records
overgeared
overtime-elite
owari-no-seraph
pas-toi-mais-ton-frere
pick-me-up
player-who-returned-10000-years-later
quest-supremacy
rankers-return-remake
re-cervin
reality-quest
reaper-of-the-drifting-moon
reborn-80000-years
reformation-of-the-deadbeat-noble
regressing-with-the-kings-power
regression-de-lheritier-du-clan-yong
reincarnated-as-a-genius-prodigy-of-a-prestigious-family
reincarnated-as-a-legendary-grimoire
reincarnation-of-a-martial-prodigy
reincarnation-of-the-battle-god
reincarnation-of-the-strongest-sword-god
reincarnation-of-the-warrior-party-archmage
release-that-witch
return-of-the-frozen-player
return-of-the-iron-blooded-hound
return-of-the-legendary-spear-knight
return-of-the-mount-hua-sect
return-of-the-sss-class-demon-lord
return-of-the-sss-class-ranker
return-to-player
sa-reponse-a-sa-declaration
sakamoto-days
savior-of-divine-blood
seoul-station-druid
servile
seuls
shadow-hack
shadows-house
skill-lenders-retrieving-tale-i-told-you-its-10-per-10-days-at-first-didnt-i
solo-leveling
solo-leveling-arise
solo-leveling-ragnarok
solo-resurrection
special-civil-servant
sss-class-suicide-hunter
sss-rank-paladin-who-transcends-common-sense
standard-of-reincarnation
star-embracing-swordmaster
stuck-in-the-tower
study-group
super-cube
super-evolution
supreme-demon
surviving-as-a-genius-on-borrowed-time
surviving-the-game-as-a-barbarian
sword-sheaths-child
swordmasters-youngest-son
talent-swallowing-magician
terminally-ill-genius-dark-knight
the-beginning-after-the-end
the-betrayal-of-shadow
the-bully-in-charge
the-challenger
the-counts-youngest-son-is-a-warlock
the-dark-magician-transmigrates-after-66666-years
the-demon-prince-goes-to-the-academy
the-descent-of-the-demonic-master
the-executioner
the-extra-is-too-strong
the-final-boss-became-a-player
the-genius-assassin-who-takes-it-all
the-god-of-high-school
the-god-of-war-who-regressed-to-level-2
the-grand-dukes-fox-princess
the-great-mage-returns-after-4000-years
the-great-war
the-greatest-estate-developer
the-heavenly-demon-cant-live-a-normal-life
the-hero-became-the-dukes-eldest-son
the-indomitable-martial-king
the-king-of-bug
the-kings-of-insects
the-last-adventurer
the-last-human
the-last-immortals-theorem
the-legendary-hero-is-an-academy-honors-student
the-legendary-moonlight-sculptor
the-lord-of-the-wheel-of-destiny
the-lords-coins-arent-decreasing
the-magic-sword-saint-the-legend-reborn
the-marshal-king
the-max-level-hero-has-returned
the-max-level-players-100th-regression
the-new-gate
the-newbie-is-too-strong
the-novels-extra
the-player-that-cant-level-up
the-priest-of-corruption
the-raider
the-ravages-of-time
the-real-daughter-is-back
the-reason-i-have-to-be-a-villain
the-rebirth-of-an-8th-circled-wizard
the-regressed-mercenarys-machinations
the-regressed-son-of-a-duke-is-an-assassin
the-reincarnated-inferior-magic-swordsman
the-return-of-the-mythical-archmage
the-returns-of-the-mount-hua-sect
the-scholars-reincarnation
the-strong-man-from-the-mental-hospital
the-strongest-god-king
the-terminally-ill-young-master-of-the-baek-clan
the-tutorial-is-too-hard
the-ultimate-shut-in
the-unbeatable-dungeons-lazy-boss-monster
the-unparalleled-hidden-rank-equipment
tokyo-revengers
tokyo-revengers-baji-keisuke-kara-no-tegami
tokyo-underworld
tomoshibi-no-oteru
top-rankers-life-guide-for-aspiring-writers
toriko
tougen-anki
tower-of-god
transcension-academy
treat-your-friends-with-respect
ultimate-scheming-system
une-belle-famille-formidable
unnamed-memory
unrivaled-necromancer
versatile-mage
villain-to-kill
vs-versus-earth
wakfu
weapon-maker
white-blood
white-dragon-duke-pendragon
why-i-quit-being-the-demon-king
wind-breaker
wind-breaker-nii-satoru
worlds-greatest-senior-disciple
worthless-profession-dragon-tamer
worthless-regression
wu-dong-qian-kun
you-can-date-a-ranker
youchien-wars
yukikaze-white-wind-the-legend-of-meiji-era-martial-arts
yumenashi-sensei-no-shinroshidou
zero-game
zomgan
`.trim().split("\n"));

  function plainText(value) {
    return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  }

  function verdictFor(details) {
    if (!details.genres.length) return { ok: false, reason: "it has no readable genres" };
    const hit = details.genres.find((genre) => ADULT_GENRE_PATTERN.test(plainText(genre)));
    if (hit) return { ok: false, reason: `it is tagged "${hit}"` };
    if (NON_COMIC_TYPE.test(details.type)) return { ok: false, reason: "it is a novel" };
    if (ADULT_TITLE_PATTERN.test(plainText(details.title))) return { ok: false, reason: "its title is adult-themed" };
    if (ADULT_TEXT_PATTERN.test(plainText(details.description))) return { ok: false, reason: "its description is adult-themed" };
    if (SNAPSHOT_BLOCKED.has(slugOf(details.href))) return { ok: false, reason: "it is on the reviewed exclusion list" };
    return { ok: true, reason: "" };
  }

  function refuse(verdict) {
    return new Error(`${NAME} title is not available in this module (adult/mature content is excluded: ${verdict.reason}).`);
  }

  // --- parsing ----------------------------------------------------------------
  // Two card shapes: "card-real" (catalogue, search, popular, older releases) and
  // "ls-card ls-rel" (the newest releases on the home page).
  function parseCards(html) {
    const items = [];
    const seen = new Set();
    for (const part of String(html || "").split(/<div\b[^>]*(?:id="card-real"|class="ls-card ls-rel")[^>]*>/i).slice(1)) {
      const link = part.match(/<a\b[^>]*href="([^"]+)"/i);
      const picture = (part.match(/<img\b[^>]*>/i) || [])[0] || "";
      if (!link) continue;
      let href;
      try { href = normalizedSeriesURL(decodeEntities(link[1])); } catch (_) { continue; }
      const title = oneLine((picture.match(/\balt="([^"]*)"/i) || [])[1]);
      if (!title || seen.has(href)) continue;
      seen.add(href);
      const image = absoluteURL((picture.match(/\bdata-src="([^"]+)"/i) || picture.match(/\bsrc="([^"]+)"/i) || [])[1]);
      const genres = Array.from(part.matchAll(/<a\b[^>]*href="[^"]*\?genre=[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)).map((entry) => oneLine(entry[1]));
      items.push({ id: href, href, title, image, genres });
    }
    return items;
  }

  function between(html, startPattern, endPattern) {
    const start = html.search(startPattern);
    if (start < 0) return "";
    const rest = html.slice(start);
    const end = rest.search(endPattern);
    return end < 0 ? rest : rest.slice(0, end);
  }

  function parseDetailsHTML(html, href) {
    const main = html.slice(Math.max(0, html.search(/<main\b/i)));
    const heading = main.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    const title = oneLine(heading ? heading[1].replace(/<span\b[\s\S]*?<\/span>/gi, " ") : "");
    if (!title) throw new Error(`${NAME} details did not contain a title.`);
    const owner = (html.match(/window\.LS_PAGE\s*=\s*\{"type":"series","slug":"([^"]+)"/) || [])[1];
    if (owner !== slugOf(href)) throw new Error(`${NAME} returned a page for another title.`);
    // The title's own genres sit between the info box and the heading.
    const top = main.slice(0, heading.index);
    const genres = Array.from(top.matchAll(/<a\b[^>]*href="[^"]*\?genre=[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)).map((entry) => oneLine(entry[1])).filter(Boolean);
    const field = (label) => oneLine((top.match(new RegExp(`<span[^>]*>\\s*${label}\\s*</span>([\\s\\S]*?)</p>`, "i")) || [])[1]);
    const author = field("Auteur");
    const cover = (top.match(/<img\b[^>]*\bsrc="([^"]*\/storage\/covers\/[^"]+)"/i) || [])[1];
    const status = field("Statut");
    return {
      id: href,
      href,
      url: href,
      title,
      description: stripHTML(between(main, /<div\b[^>]*id="description"/i, /<\/div>/i)),
      image: absoluteURL(cover),
      authors: [author, field("Artiste")].filter(Boolean).filter((value, index, list) => list.indexOf(value) === index),
      author,
      genres,
      status: status || "Unknown",
      type: field("Type"),
      year: field("Ann(?:é|&eacute;)e"),
    };
  }

  // None were seen on this site; a row that ever carries a lock or price marker
  // must not be offered as readable.
  function isLockedRow(row) {
    const tags = (row.match(/<[^>]+>/g) || []).join(" ").replace(/\b(?:href|title|alt|src)="[^"]*"/gi, " ");
    return /(?:^|[\s"-])(?:locked|lock|fa-lock|coins?|premium|price|paid|payant)(?=[\s"-]|$)/i.test(tags)
      || /\b(?:premium|payant|pi[eè]ces|coins|abonn[eé]s)\b/i.test(oneLine(row));
  }

  function parseChaptersHTML(html, seriesURL) {
    const slug = slugOf(seriesURL);
    if (!slug) throw new Error(`Invalid ${NAME} series identifier.`);
    const list = between(html, /<div\b[^>]*id="chapters-list"/i, /<\/section>|<footer\b/i);
    if (!list) throw new Error(`${NAME} title page did not contain a chapter list.`);
    // The page draws the newest 100 rows only; its own reader index
    // (LS_PAGE.numbers) names every chapter, so read both.
    const labels = new Map();
    const lockedNumbers = new Set();
    for (const entry of list.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
      let chapter;
      try { chapter = parseChapterURL(decodeEntities(entry[1])); } catch (_) { continue; }
      if (slugOf(chapter.series) !== slug) continue;
      if (isLockedRow(entry[0])) lockedNumbers.add(chapter.number);
      labels.set(chapter.number, oneLine((entry[2].match(/<span\b[^>]*>([\s\S]*?)<\/span>/i) || [])[1]));
    }
    let numbers = [];
    try { numbers = JSON.parse((html.match(/window\.LS_PAGE\s*=\s*\{[^\n]*?"numbers":(\[[^\]]*\])/) || [])[1] || "[]").map(String).reverse(); } catch (_) { numbers = []; }
    const chapters = [];
    const seen = new Set();
    let locked = 0;
    for (const value of [...numbers, ...labels.keys()]) {
      let chapter;
      try { chapter = parseChapterURL(`/manga/${slug}/${value}`); } catch (_) { continue; }
      if (seen.has(chapter.number)) continue;
      seen.add(chapter.number);
      if (lockedNumbers.has(chapter.number)) { locked += 1; continue; }
      const number = Number(chapter.number.replace(/^(\d+)[-_](\d+)$/, "$1.$2"));
      chapters.push({
        id: chapter.href,
        href: chapter.href,
        url: chapter.href,
        title: labels.get(chapter.number) || `Chapitre ${chapter.number}`,
        number: Number.isFinite(number) ? number : null,
        releaseDate: null,
        language: "fr",
      });
    }
    // The page states its own total: a shorter list means it was cut off. The
    // total counts a chapter twice when the site lists it twice, as `numbers` does.
    const total = Number((html.match(/Chapitres\s*\((\d+)\)/i) || [])[1]);
    const listed = Math.max(seen.size, numbers.length);
    if (Number.isFinite(total) && listed < total) throw new Error(`${NAME} chapter list was incomplete (${listed} of ${total}).`);
    if (!chapters.length) {
      throw new Error(locked ? `${NAME} has no free chapters for this series yet.` : `${NAME} returned no chapters for this series.`);
    }
    return chapters;
  }

  // Each page offers its original file and sometimes a 900 px copy: take the
  // widest one listed.
  function bestImage(tag) {
    const attribute = (name) => (tag.match(new RegExp(`\\s${name}="([^"]*)"`, "i")) || [])[1] || "";
    let best = { url: attribute("data-src") || attribute("src"), width: Number(attribute("width")) || 0 };
    for (const entry of (attribute("data-srcset") || attribute("srcset")).split(/,\s+/)) {
      const match = entry.trim().match(/^(\S+)\s+(\d+)w$/);
      if (match && Number(match[2]) > best.width) best = { url: match[1], width: Number(match[2]) };
    }
    return absoluteURL(best.url);
  }

  function parseImagesHTML(html, slug) {
    const urls = [];
    for (const entry of html.matchAll(/<img\b[^>]*class="[^"]*\bchapter-image\b[^"]*"[^>]*>/gi)) {
      const url = bestImage(entry[0]);
      if (!new RegExp(`^https://${HOST_PATTERN}/storage/content/${slug}/`, "i").test(url)) {
        throw new Error(`${NAME} chapter page contained an unexpected image address.`);
      }
      if (!urls.includes(url)) urls.push(url);
    }
    if (!urls.length) throw new Error(`${NAME} chapter returned no readable pages.`);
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

  async function visibleItems(cards, budget) {
    const items = [];
    for (const card of cards) {
      const slug = slugOf(card.href);
      if (SNAPSHOT_BLOCKED.has(slug) || ADULT_TITLE_PATTERN.test(plainText(card.title))) continue;
      if (card.genres.some((genre) => ADULT_GENRE_PATTERN.test(plainText(genre)))) continue;
      const known = verdicts.get(slug);
      let verdict = known && Date.now() - known.at < VERDICT_TTL ? known.verdict : null;
      if (!verdict && SNAPSHOT_SAFE.has(slug)) verdict = { ok: true };
      if (!verdict) {
        if (budget.left <= 0) continue;
        budget.left -= 1;
        try { verdict = (await loadSeries(card.href)).verdict; } catch (_) { continue; }
      }
      if (verdict.ok) items.push({ id: card.id, href: card.href, title: card.title, image: card.image });
    }
    return items;
  }

  const hasNext = (html) => /<a\b[^>]*\brel="next"/i.test(html);
  const pageNumber = (page) => Math.max(1, Math.floor(Number(page)) || 1);
  const latestCards = (html) => parseCards(between(html, /id="ls-latest-title"/i, /<\/section>/i));
  const popularCards = (html) => parseCards(between(html, /id="popular-cards"/i, /<\/swiper-container>/i));

  async function feed(name, page) {
    const budget = { left: MAX_UNKNOWN_LOOKUPS };
    let html;
    let cards;
    let hasMore;
    if (name === "popular") {
      if (page > 1) return { items: [], hasMore: false };
      html = await fetchPage(`${BASE_URL}/`);
      cards = popularCards(html);
      hasMore = false;
    } else if (name === "new") {
      html = await fetchPage(`${BASE_URL}/manga${page > 1 ? `?page=${page}` : ""}`);
      cards = parseCards(html);
      hasMore = hasNext(html);
    } else {
      html = await fetchPage(`${BASE_URL}/${page > 1 ? `?page=${page}` : ""}`);
      cards = page > 1 ? parseCards(between(html, /id="ls-older"/i, /<\/section>/i)) : latestCards(html);
      hasMore = page > 1 ? hasNext(html) : /\?page=2\b/.test(html);
    }
    if (!cards.length) {
      if (page > 1) return { items: [], hasMore: false };
      throw new Error(`${NAME} listing page was not recognised.`);
    }
    return { items: await visibleItems(cards, budget), hasMore };
  }

  function feedName(value) {
    const name = String(value || "").toLowerCase().replace(/^__feed:/, "");
    return name === "latest" || name === "new" ? name : "popular";
  }

  async function searchResults(query, page = 1) {
    const text = String(query || "").trim();
    if (!text) return { items: [], hasMore: false };
    if (text.startsWith("__feed:")) return feed(feedName(text), pageNumber(page));
    const current = pageNumber(page);
    const html = await fetchPage(`${BASE_URL}/manga?title=${queryValue(text.slice(0, 200))}${current > 1 ? `&page=${current}` : ""}`);
    const cards = parseCards(html);
    if (!cards.length && !/Aucune donn[ée&]|Liste des mangas/i.test(html)) throw new Error(`${NAME} search page was not recognised.`);
    return { items: await visibleItems(cards, { left: MAX_UNKNOWN_LOOKUPS }), hasMore: cards.length > 0 && hasNext(html) };
  }

  async function extractDetails(id) {
    return (await allowedSeries(id)).details;
  }

  async function extractChapters(id) {
    const { html, details } = await allowedSeries(id);
    return parseChaptersHTML(html, details.href);
  }

  async function extractImages(id) {
    const chapter = parseChapterURL(id);
    // The title in the chapter address must pass the content gate and must list
    // this chapter as free right now; the page must then say it is that chapter.
    const series = await allowedSeries(chapter.series);
    if (!parseChaptersHTML(series.html, series.details.href).some((entry) => entry.id === chapter.href)) {
      throw new Error(`${NAME} chapter is locked or does not belong to the selected title.`);
    }
    const html = await fetchPage(chapter.href);
    const slug = slugOf(chapter.series);
    if ((html.match(/window\.LS_PAGE\s*=\s*\{"type":"chapter","slug":"([^"]+)"/) || [])[1] !== slug) {
      throw new Error(`${NAME} chapter page did not identify the selected title.`);
    }
    return parseImagesHTML(html, slug);
  }

  async function discoveryHome() {
    const html = await fetchPage(`${BASE_URL}/`);
    const popular = popularCards(html);
    const latest = latestCards(html);
    if (!popular.length || !latest.length) throw new Error(`${NAME} home page was not recognised.`);
    const budget = { left: MAX_UNKNOWN_LOOKUPS };
    return {
      sections: [
        { id: "popular", title: "Popular", items: await visibleItems(popular, budget) },
        { id: "latest", title: "Latest updates", items: await visibleItems(latest, budget) },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    return feed(feedName(feedID), pageNumber(page));
  }

  const handlers = { searchResults, extractDetails, extractChapters, extractImages, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
