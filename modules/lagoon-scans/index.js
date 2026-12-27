"use strict";

(() => {
  // Lagoon Scans (lagoonscans.com, moved from lagoonscans.net in December 2026): WordPress "mangareader" theme, plain
  // server-rendered HTML.
  //
  // PAID CHAPTERS. None were seen on this site, but the same guard as the
  // sibling theme modules is kept: a chapter row with a lock/coin marker or
  // without a real link is not listed, and extractImages re-reads the live title
  // page and refuses any chapter that is not in that free list.
  //
  //   listings   GET /manga/?order=popular|update&page=N
  //   search     GET /?s=<query>  and  /page/N/?s=<query>
  //   title      GET /manga/<slug>/
  //   chapter    GET /<chapter-slug>/   (page images in ts_reader.run({...}))
  const NAME = "Lagoon Scans";
  const BASE_URL = "https://lagoonscans.com";
  const SERIES_PATH = "manga";
  const HOST_PATTERN = "(?:www\\.)?lagoonscans\\.(?:com|net)";
  const DEFAULT_HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    Referer: `${BASE_URL}/`,
    // The site answers 403 to unnamed HTTP libraries, so say plainly who is asking.
    "User-Agent": "SynthetiqBooks-LagoonScans/0.1.1 (+https://github.com/Synthetiq-HQ/synthetiq-manga-sources; open-source reader module)",
  };
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    Referer: `${BASE_URL}/`,
    // The site answers 403 to unnamed HTTP libraries, so say plainly who is asking.
    "User-Agent": "SynthetiqBooks-LagoonScans/0.1.1 (+https://github.com/Synthetiq-HQ/synthetiq-manga-sources; open-source reader module)",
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
my-slain-dragon-bride
30-years-since-the-prologue
absolute-sword-sense
childhood-friend-of-the-zenith
damn-reincarnation
damn-reincarnation-2
disastrous-necromancer
fell-into-the-murim-with-an-insta-kill-skill
fog-land
genius-martial-arts-trainer
healing-at-the-academy-convenience-store
hellogin
i-am-the-fated-villain
i-became-an-evolving-space-monster
lookism-big-deal
magic-academys-genius-blinker
murim-login
murim-psychopath
my-girlfriend-returned-as-a-dragon
nano-machine
overgeared
player-who-returned-10000-years-later
revenge-of-the-iron-blooded-sword-hound
shadow-slave
solo-max-level-newbie
solo-swordmaster
starting-life-as-a-baby-demon
the-academys-sashimi-sword-master
the-berserkers-second-playthrough
the-divine-brush
the-efficiency-freaks-isekai-speedrun
the-extras-academy-survival-guide
the-indomitable-martial-king
the-lord-who-levels-up-by-absorbing-powers
the-max-level-hero-has-returned
the-ruler-of-darkness
the-strongest-evolutionary-necromancer
the-three-genius-siblings-of-wudang-2
the-villain-wants-to-live
top-tier-providence-secretly-cultivate-for-a-thousand-years
unrivaled-spear-demon
`.trim().split("\n"));
  const SNAPSHOT_SAFE = new Set(`
60-frames-my-own-time
a-cadet-becomes-a-prophet
a-dragonslayers-peerless-regression
a-fourth-class-human-in-a-fallen-world
a-painter-who-draws-dungeons
a-regressors-tale-of-cultivation
a-wimps-strategy-guide-to-conquer-the-tower
abducting-the-sichuan-tangs-lady
absolute-domination
absolute-domination-at-level-0-using-my-analysis-skill
absolute-regression
academys-genius-swordmaster
afterlife-diner
agent-reborn
all-hail-the-sect-leader
archmage-curriculum
auto-hunting-with-my-clones
bad-born-blood
barbarians-adventure-in-a-fantasy-world
becoming-necromancer-god-through-a-skeleton-clone
becoming-the-cheon-clans-mad-dog
blade-of-the-discarded
chronicles-of-the-blood-demon
chronicles-of-the-demon-faction
chronicles-of-the-lazy-sovereign
chronicles-of-the-taoist-masters
contract-killer-enrollment
copying-skills-with-affinity
crimson-reset
ctrlaltresign
cyberpunk-chivalry
dark-and-light-martial-emperor
debtbound-by-blood
demonic-beast-hunter-survival-guide
doom-breaker
dukedoms-legendary-prodigy
dungeon-odyssey
dying-a-hundred-million-times-i-copied-talents-and-slaughtered-the-myriad-races
echoes-of-the-reverse-planet
eleceed
erica-when-a-friend-is-obsessed-with-me
error-d-echo
eternally-regressing-knight
fate-reroll-toppler-of-kings
fortis-sancta-three-shall-come
full-time-awakening
goblin-inc
god-tier-extras-ultimate-guide-remake
got-a-gallery-in-the-wild
got-dropped-into-a-ghost-story-still-gotta-work
heavenly-demon-apocalypse
heavenly-grand-archives-young-master
helmut-the-forsaken-child
how-a-cyberpunk-fixer-survives
i-am-the-3rd-generation-heir-of-a-conglomerate
i-became-a-munchkin-skill-thief
i-became-the-first-prince-legend-of-swords-song
i-became-the-genius-bastard-of-a-noble-dark-clan
i-became-the-youngest-martial-god
i-was-mistaken-as-an-s-class-employee
i-was-more-overpowered-than-the-hero-so-i-hid-my-power
i-will-raise-this-family-up
illusion-hunter-from-another-world
im-the-king-of-trade-in-this-life
immortals-way-of-life
impossible-delivery
infinite-mage
infinite-titles
invincible-mumu
is-it-bad-that-the-main-characters-a-roleplayer
killer-pietro
latna-saga-survival-of-a-sword-king
level-up-with-the-gods
living-my-best-life-with-the-heavenly-emperors-power
logging-10000-years-into-the-future
logging-out-is-too-hard
lookism
lookism-prison-wars
love-tears-apart-zombies
lumberjack
magic-emperor
mechanic-slayer
monsters-streamer-star
mount-hua-sects-genius-phantom-swordsman
mr-devourer-please-act-like-a-final-boss
mr-kim-is-living-the-good-life-with-auto-hunting
murims-debt-king
my-avatars-path-to-greatness
my-exclusive-tower-guide
my-modern-dungeon-life-begins-with-gacha
myst-might-mayhem
necromancer-of-the-renowned-sword-family
noble-lady-reformation-guide
ode-of-the-brave
omniscient-first-persons-viewpoint
omniscient-readers-viewpoint
only-i-have-an-ex-grade-summon
path-of-the-heretic-the-legend-of-randidly-ghosthound
pick-me-up-infinite-gacha
pick-up-a-grimoire-become-a-mage
player-of-a-fallen-noble-family
player-who-cant-level-up
raising-villains-the-right-way
reaper-of-the-drifting-moon
rebel-of-the-doomsday-academy
rebirth-monarch-of-the-dead
rebirth-of-the-divine-demon
reborn-as-a-hatchling
reborn-as-the-overpowered-genius-lord
record-of-lodoss-war-queen-of-death
reformation-of-the-deadbeat-noble
regressing-as-the-reincarnated-bastard-of-the-sword-clan
regressing-with-the-kings-power
regression-of-the-yong-clan-heir
regressor-of-the-fallen-family
reincarnated-as-a-villager-with-a-system
reincarnated-as-the-grand-dukes-third-son
reincarnated-murim-lord
reincarnated-with-divine-titles
restart-the-regressed-players-ultimate-legend
resurrection-boy
return-of-the-disaster-class-hero
return-of-the-mount-hua-sect
rise-of-the-fallen-kingdoms-third-prince
rise-of-the-limitless-necromancer
rise-of-the-living-forge
s-class-hunter-heals-with-monsters
sandmancer-of-the-scorched-desert
scale-hunters
second-life-ranker
solo-farming-in-the-tower
solo-leveling-ragnarok
space-cheon-ma-3077
space-marines-now-have-a-status-window
spirits-are-visiting-my-countryside-cafe
sss-class-suicide-hunter
stage-zero-education-the-boy-who-took-the-fall
standard-of-reincarnation
star-embracing-swordmaster
star-instructor-master-baek
start-with-13-hidden-traits
starting-the-clan-system
supercritical-hell
superhuman-era
survivalism
surviving-as-a-genius-on-borrowed-time
surviving-the-game-as-a-barbarian
surviving-the-northern-front-with-gukbap
swordmasters-youngest-son
talent-swallowing-magician
talker
the-academy-veteran-breaks-the-game
the-academys-hidden-disciple
the-academys-weapon-replicator
the-ancient-sovereign-of-eternity
the-assassin-heros-astra-path
the-back-alley-mages-return
the-bully-in-charge
the-chosen-hunter-returns-to-the-top
the-civil-servant-of-the-sword-returns
the-club-released-me-not-knowing-i-had-regressed
the-corporate-slave-reincarnates-as-the-strongest-demon-dragon-and-becomes-the-heros-master
the-crazy-villain-regains-his-sanity
the-crimson-dragon-martial-emperor
the-dark-magician-transmigrates-after-66666-years
the-demon-king-overrun-by-heroes
the-demon-kings-friend
the-divine-demons-grand-ascension
the-emperor-reborn
the-end-of-the-world-war
the-fallen-knight-returns-with-the-power-of-the-phoenix
the-former-pastors-otherworldly-life
the-former-supreme
the-genius-knight-of-a-fallen-race
the-genius-professor-wants-an-easy-life
the-genius-wants-an-ordinary-life
the-ghost-market
the-glutton-devourer-of-kings
the-great-mage-returns-after-4000-years
the-greatest-estate-developer
the-heavenly-demon-cant-live-a-normal-life
the-heavenly-demon-wants-a-quiet-life
the-heavenly-demon-wrecks-the-tower
the-hero-cannot-rest
the-hero-returns-for-the-millionth-time
the-hidden-side-of-alchemist-vincent
the-howling-plague
the-last-place-heros-return
the-lawyer-who-sees-through-faces
the-legendary-hero-is-an-academy-honors-student
the-mad-dog-of-the-dukes-estate
the-man-of-the-aftermath
the-martial-genius-who-remembers-everything
the-necromancer-who-spares-no-expense
the-newbie-civil-servant-hunts-villains-before-going-home
the-northern-grand-dukes-crazy-son-in-law
the-novels-extra
the-otherworldly-family-man
the-rebel-of-the-tyrant-noble-family
the-regressed-mercenarys-machinations
the-regressed-son-of-a-duke-is-an-assassin
the-regressor-and-the-blind-saintess
the-reincarnated-assassin-is-a-genius-swordsman
the-retired-killer-wants-a-quiet-life
the-return-of-the-crazy-demon
the-return-of-the-scorned-genius
the-returned-extra-becomes-a-genius
the-rise-of-a-medical-saint
the-seventh-prince-wants-to-bail
the-shepherd-wizard
the-sichuan-tang-clans-entomologist
the-sword-eating-swordmaster
the-sword-emperors-path-to-namgung
the-sword-saint-reincarnated-into-a-noble-mage-family
the-swordsmanship-familys-butler-was-the-heroic-emperor
the-tale-of-cultivation-and-demon-extermination
the-tang-clan-chronicles
the-terror-incident-at-samguk-peace-high-school
the-ultimate-shut-in
the-unlimited-bacteriomancer
the-wall-street-geniuss-final-investment-playbook
the-wandering-knights-survival-manual
the-weakest-awakened-rises-through-slime-synthesis
the-wind-mage
the-wizards-notes
the-world-after-the-end
the-worlds-best-zhuge-academy
the-worlds-strongest-prodigy-returns-to-defy-extinction
third-rate-martial-family-becomes-the-best-under-heaven
to-hell-with-being-heir-im-going-to-heal
to-hell-with-the-status-window
tomb-raider-king-end-line
until-death-do-us-part
waiting-in-the-wheat-field
your-talent-is-mine
zeros-rite-contractor-of-vengeance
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
