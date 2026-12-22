"use strict";

(() => {
  const NAME = "Vortex Scans";
  const BASE_URL = "https://vortexscans.org";
  const HOST = "vortexscans.org";
  const STORAGE_HOST = "storage.vortexscans.org";
  const BASE_STORAGE = `https://${STORAGE_HOST}`;
  const DEFAULT_HEADERS = {
    Accept: "text/html,application/json",
    Referer: `${BASE_URL}/`,
  };
  const PAGE_SIZE = 30;
  const MAX_LISTING_PAGES = 3;
  const SUPPORTED_TYPES = new Set(["MANHWA", "MANHUA", "MANGA", "WEBTOON", "COMIC"]);
  // The site's own genre tags that mark adult or suggestive series ("Mature", "Harem" are tagged on its catalogue).
  const ADULT_GENRE = /\b(?:adult|mature|ecchi|smut|hentai|sexual|erotic|erotica|nsfw|18\+|lemon|porn|harem|yaoi|yuri|gore)/i;
  // Reviewed snapshot of the catalogue (22 Dec 2026). Listing cards carry no content rating, so each series page was
  // read once: "hidden" slugs declare a rating other than "safe"; "clean" slugs were verified safe. Unknown slugs get
  // a few live checks per call and are hidden otherwise; details, chapters and images always re-check live.
  const REVIEWED_HIDDEN = new Set(["absolute-domination"]);
  const REVIEWED_CLEAN = new Set(["60-frames-ahead", "66666-years-advent-of-the-dark-mage", "a-barbarian-from-the-medieval-era", "a-cadet-becomes-a-prophet!", "a-dance-of-swords-in-the-night", "a-dragonslayers-peerless-regression", "a-fourth-class-human-in-a-fallen-world", "a-mountain-of-corpses-a-sea-of-blood", "a-regressor's-tale-of-cultivation", "a-rogue-guard-in-a-medieval-fantasy-pglwl7vt", "a-savage-proposal", "a-wimp's-strategy-guide-to-conquer-the-tower", "absolute-domination-at-level-0-using-my-analysis-skill", "absolute-necromancer", "absolute-regression", "absolute-sword-sense", "academys-genius-swordmaster", "afterlife-diner", "all-my-summons-have-sss-rank-talents", "an-extraordinary-lawyer's-subspace", "apocalyptic-chef-awakening4", "archmage-curriculum-1", "artifact-devouring-player", "assassin-x-dragon", "bad-born-blood", "barbarian's-adventure-in-a-fantasy-world", "became-a-medieval-fantasy-wizard", "became-the-patron-of-villains", "became-the-rebel-of-the-necromancer-family", "being-pathetic-my-disciples-keep-me-alive-wxuq8iu5", "bj-villainess", "blood-rain:-zero", "boss-assault", "boundless-ascension", "breakers", "children-of-the-rune", "chronicles-of-the-demon-faction", "chronicles-of-the-demon-slaying-cultivator", "chronicles-of-the-lazy-sovereign", "chronicles-of-the-moonlit-night", "chronicles-of-the-tang-sect", "chrono-labyrinth", "cleric-of-decay", "contract-killer-enrollment", "copycat", "crimson-reset", "cry-or-better-yet-beg-6bme3wfa", "damn-reincarnation", "dao-of-the-bizarre-immortal", "dark-and-light-martial-emperor-2s05gnoa", "deadly-enterprise", "debuff-master-xv9ezmey", "debut-or-die", "demonic-beast-hunter-survival-guide", "devil's-advocate:-judge-of-hell", "devil-and-ice", "divine-delivery", "doctor-player", "doctors-rebirth", "dog-eat-dog", "doomsday-weapon", "duchess-in-ruins", "dukedom's-legendary-prodigy", "dungeon-crawler-carl", "dungeon-odyssey", "eat-before-you-go", "emperor-of-steel", "ending-maker", "error:-the-echo", "eternally-regressing-knight", "existence", "expelled-hero-is-too-strong-o68wuqjx", "extra-of-a-crazy-world", "f-rank-fortune-hunter", "fantasy-induction-corps", "feeding-the-lives-of-failing-idols", "fighting-monsters-with-monsters", "for-the-ultimate-dungeon", "gachiakuta", "genius-healer's-regression", "genius-martial-arts-trainer", "ghost-hammer", "goblin-corporation", "god-of-improvisation", "god-tier-extra's-ultimate-guide", "golden-martial-god", "got-dropped-into-a-ghost-story-still-gotta-work", "grand-maison-paris:-zero", "gray-ash:-the-exiled-imperial-knight's-rise-in-the-dungeon-kingdom", "half-blood", "hardcore-leveling-warrior:-earth-game", "heavenly-demon-reborn!", "heavenly-grand-archives-young-master", "hellogin", "helmut-the-forsaken-child", "her-summon", "hiding-out-in-an-apocalypse", "hoarding-in-hell", "how-a-cyberpunk-fixer-survives", "how-to-be-a-dark-heros-daughter", "how-to-reject-my-obsessive-ex-husband", "how-to-survive-restructuring", "hwarim's-divine-brush", "i'm-quitting-everything-and-selling-cola", "i'm-really-not-the-devil's-lackey", "i-am-in-the-same-class-as-the-crazy-male-leads", "i-am-the-fated-villain", "i-am-the-strongest-awakener", "i-became-a-married-man-in-another-world", "i-became-a-munchkin-skill-thief", "i-became-the-berserker-of-the-world-i-created", "i-became-the-genius-bastard-of-a-noble-dark-clan", "i-became-the-king-by-scavenging-qcp113bh", "i-became-the-leader-of-a-doomed-girl-group", "i-became-the-master-of-the-weakest-demon-king", "i-became-the-rogue-first-prince", "i-became-the-scoundrel-of-the-cheon-family", "i-killed-an-academy-player", "i-was-the-final-boss-b7vztphk", "im-gonna-annihilate-this-land", "initializing-the-sect-system", "is-it-bad-that-the-main-character's-a-roleplayer", "juvenile-law-uee38imx", "killer-pietro", "kindergarten-for-divine-beasts", "king-of-the-cartel", "king-of-the-octagon-5ntuxhrv", "knights-restaurant-lxbgxbk7", "legend-of-the-reincarnated-demon-god", "level-999-goblin", "leveling-up-with-gods", "life-of-a-magic-academy-mage", "limit-breaker", "log-into-the-future", "looking-for-a-top-tier-fighting-coach", "love-tears-zombies-apart", "man-of-the-aftermath", "master-of-all-skills", "masters-of-lightning-knives", "maybe-meant-to-be", "mercenary-enrollment-148la7eq", "monopolizing-all-opportunities", "monster-eater", "monster-genius-players-really-like-me", "monsters-streaming-star", "mount-hua-sects-genius-phantom-swordsman", "mr-devourer-please-act-like-a-final-boss", "mr.-kim-strikes-it-rich-with-auto-hunting", "my-best-friend-is-an-eldritch-horror", "my-brother-and-his-gift", "my-brother-is-a-mad-dog", "my-comeback-as-the-youngest-member", "my-dad-is-the-strongest-under-heaven", "my-s-class-hunters", "my-very-own-tower-strategy-guide", "myst-might-mayhem", "mythic-item-obtained", "nation-class-dungeon-architect", "national-level-big-shots-flock-to-my-farm", "nebulas-civilization", "necromancer-academy", "omniscient-reader", "on-the-way-to-meet-mom", "one-day-i-became-a-hatchling", "online-game-god-tier-knight-is-destroying-a-planet-with-my-bare-hands-really-that-hard", "operation-true-love-cdkm2q92", "ordeal", "otherworld-general-store", "otherworld-mercenary", "ovcharka", "overgeared", "overpowered-sword", "paranoid-mage-9mqr9tno", "past-life-returner", "path-of-vengeance", "peach-blossom-paradise", "pick-me-up-infinite-gacha", "player-s7gyl3nz", "player-who-cant-level-up", "politician-who-foresees-the-future", "project-mars", "rakshasa-of-evil", "rankers-return-c6f3k3os", "reality-quest-2", "rebirth-monarch-of-the-dead", "rebirth-of-the-divine-demon", "rebirth-of-the-ultimate-war-god", "reborn-as-the-heavenly-demon", "reborn-on-the-demonic-cult-battlefield", "record-of-lodoss-war:-the-necromancer-queen", "red-shirt", "reformation-of-the-deadbeat-noble", "regenerate-top-players-0cn52tcd", "regressed-blood-demon", "regressing-as-the-reincarnated-bastard", "regressing-with-the-kings-power", "regression-of-the-close-combat-mage", "regression-of-the-yong-clan-heir", "regressor-of-the-fallen-family", "reincarnated-as-a-genius-prodigy", "reincarnated-as-the-grand-duke's-third-son", "reincarnated-into-a-cursed-game", "reincarnation-of-the-suicidal-battle-god", "reincarnator", "reincarnator's-stream", "resurrection-boy", "return-of-a-crazy-genius-composer", "return-of-the-8th-class-magician", "return-of-the-apocalypse-class-death-knight", "return-of-the-disaster-class-hero", "return-of-the-genius-player-hmmk4ymb", "return-of-the-hound", "return-of-the-mount-hua-sect", "return-of-the-sword-god-rank-civil-servant", "return-to-player", "revenge-of-the-bloom-flower", "rise-of-the-fallen-kingdom's-third-prince", "rise-of-the-limitless-necromancer", "rise-of-the-soul-devouring-god", "rural-ace", "savior-of-divine-blood:-draw-out-0.00000001percent-to-become-the-strongest", "self-glorification", "shovel", "sichuan's-supreme-king", "skeleton-warrior-ym0ychxr", "sleeping-ranker", "so-did-someone-force-you-to-become-the-heavenly-demon", "solo-ex-rank-summoner", "solo-farming-in-the-tower", "solo-leveling", "solo-leveling-arise", "solo-leveling-ragnarok", "solo-max-level-newbie", "solo-resurrection-ul0unjsy", "solo-strike-a-hundred-million-damage-npz3uudd", "solo-swordmaster", "sovereign-of-a-hundred-blades:-heir-to-the-strongest-style", "space-cheon-ma-3077", "special-civil-servant", "spend-more-earn-more", "spooky-yokai", "spy-survival-in-the-demonic-cult", "sss-class-regressor-has-no-conscience", "sss-class-suicide-hunter", "standard-of-reincarnation", "star-embracing-swordmaster", "star-instructor-master-baek", "starting-with-13-hidden-traits", "steel-eating-player", "superhuman's-gaming-stream", "superstar-from-age-0-rlinhwnh", "supreme-demon-of-hyungsan", "supremely-talented-player", "survival-story-of-a-sword-king-in-a-fantasy-world", "survival-supremacy", "surviving-as-a-genius-on-borrowed-time", "surviving-in-an-rpg-maker-horror-game", "surviving-the-game-as-a-barbarian", "sword-devouring-swordmaster", "sword-god-dragon", "swordmasters-youngest-son", "synaptic-error", "talent-swallowing-magician", "the-100th-regression-of-the-max-level-player", "the-18-year-old-demon-king", "the-academy's-weapon-copycat", "the-academys-new-student-is-the-hidden-disciple-of-a-legendary-sect", "the-academys-sashimi-sword-master", "the-academys-undercover-professor", "the-advanced-player-of-the-tutorial-tower-gp0a6ozh", "the-almighty-trap-master", "the-ancient-sovereign-of-eternity", "the-apocalypse-needs-a-pro", "the-assassin-heros-astra-path", "the-back-alley-mage's-return", "the-bat-knight:-dan", "the-beginning-after-the-end", "the-black-haired-knight-king", "the-black-haired-u.s.-army-general", "the-blood-demon-chronicles", "the-chairman-of-pharmaceutical-company-is-a-poison-king", "the-childe-orjdr5pa", "the-cold-blooded-worrior", "the-corrupt-magistrate-who-hid-his-status-window\"", "the-corruption-immune-swordsman's-calamity-sword", "the-crazy-villain-regains-his-sanity-2", "the-dang-clans-swordmaster-heir-just-wants-a-normal-life", "the-dark-mage-~-i-am-the-only-transcendant-mage-who-regressed-with-cheat-skills", "the-day-the-real-one-appeared", "the-demon-king's-friend", "the-demon-king's-monster-summoning-adventurer", "the-demon-king-overrun-by-heroes", "the-demonic-cult-instructor-returns", "the-descent-of-the-demonic-master-zruh6k8m", "the-devil's-classroom", "the-dragon-of-kunlun", "the-dungeon-painter", "the-entry-level-agent", "the-evil-ring", "the-executioner-kna3b2ep", "the-exiled-ultimate-barrier-mage-wants-a-relaxing-journey-with-his-bride", "the-forgotten-field", "the-former-supreme", "the-frontier-count's-10th-class-outcast", "the-frozen-player-returns", "the-game-architect-of-the-abyss", "the-genius-blacksmith's-game", "the-genius-girl-who-hid-her-martial-arts-achievements", "the-genius-prismatic-mage", "the-genius-spirited-streamer", "the-genius-wants-to-be-ordinary!", "the-god-of-high-school", "the-great-heavenly-demon-sovereign", "the-great-mage-returns-after-4000-years", "the-great-war-76h2dz2i", "the-greatest-estate-developer", "the-haunted-house", "the-heavenly-demon's-otherworld-livestream", "the-heavenly-demon-cant-live-a-normal-life", "the-heavenly-demon-cult's-strongest-maid", "the-heavenly-demon-wants-a-quiet-life", "the-heavenly-path's-annihilation", "the-hero-defeats-the-bullies-j3z7xlid", "the-hero-directed-by-the-demon-king", "the-howling-plague", "the-hunter-lives-in-a-rented-apartment", "the-immortal-genius-spearman", "the-indomitable-martial-king", "the-infinite-mage", "the-killer-lawyer", "the-king-of-snow-6201p9fx", "the-last-adventurer", "the-laws-of-cultivation", "the-lawyer-who-sees-souls", "the-legendary-hunter-becomes-young-again-3rra2eul", "the-lord-of-coins", "the-lucky-plan-of-an-idol-in-his-second-life", "the-mad-dog", "the-mad-dog-of-the-duke's-estate", "the-marquis'-ducal-son-is-a-martial-artist", "the-martial-god-who-regressed-back-to-level-2", "the-misfit-of-the-martial-world", "the-monster-knight-wants-parental-leave", "the-necromancer-familys-young-heir", "the-new-beggars-sect-9yovh5hb", "the-northern-grand-dukes-mad-son-in-law", "the-novels-extra", "the-perfect-contract", "the-player-hides-his-past", "the-player-of-the-fallen-family", "the-poisonous-healer", "the-possessed-genius'-gaming-stream", "the-princess-in-the-dragon's-belly", "the-prosecutor:-kim-seo-jin", "the-pure-love-that-winter", "the-rebellious-apostle-of-the-harvest-goddess", "the-regressed-mercenarys-machinations", "the-regressed-son-of-a-duke-is-an-assassin", "the-regressed-sword-saint's-magic-theory", "the-regressor-makes-everything", "the-regressor-only-protect-me", "the-reincarnated-assassin-is-a-swordmaster", "the-return-of-the-crazy-demon", "the-return-of-the-unrivaled-genius-ranker", "the-returnee's-hidden-strategy-stream", "the-ruined-world-was-mistaken-for-a-game", "the-ruler-of-darkness", "the-saint-levels-up-through-necromancy", "the-scorched-desert's-sand-mage", "the-script-eating-actor", "the-seventh-prince-wants-to-bail", "the-shaman's-blade", "the-shepherd-wizard1", "the-social-outcast-necromancer", "the-sovereign's-modern-life", "the-sss-ranker-returns", "the-steel-emperor", "the-story-of-a-low-rank-soldier-becoming-a-monarch", "the-strange-tales-of-the-crescent-moon-hall-xckiu7zb", "the-supreme-demonic-sword", "the-supreme-martial-academy", "the-survivor-of-the-saviors-6y29qop2", "the-sword-emperor-reincarnated-into-a-swordmaster-clan", "the-sword-god-from-a-fallen-world", "the-sword-saint-reincarnated-into-a-noble-mage-family", "the-swordmaster-who-leapt-through-time", "the-tale-of-the-skeleton-messenger", "the-turn-bound-mage", "the-tutorial-is-too-tough", "the-ultimate-farmer-with-slime-fusion", "the-ultimate-tank", "the-ultimate-weapon-returns-after-100-million-years", "the-unforgettable-genius-martial-artist", "the-unrivaled-mythic-class-player", "the-veteran-swordmaster's-stream", "the-wandering-knight's-survival-manual", "the-white-towers-rogue-mage", "the-wind-mage", "the-world's-strongest-prodigy-returns-to-defy-extinction", "the-world-after-the-end", "the-zerg-overlord-w351mf0b", "there-are-no-bad-young-ladies-in-this-world", "there-is-no-great-king-in-my-kingdom", "third-rate-martial-family-becomes-the-best-under-heaven", "this-killer-is-a-son-in-law", "thrown-into-murim-with-an-instant-kill-skill", "time-limited-genius-dark-knight", "to-hell-with-the-status-window", "to-live-as-an-immortal", "tog-urek-mazino", "top-delinquent-of-the-demonic-cult", "top-tier-providence", "transcendence-due-to-a-system-error", "ultimate-shut-in", "ultimate-tutorial-warrior", "veteran-of-the-apocalypse", "villain-to-kill", "war-of-the-stray-dogs", "warrior-high-school-dungeon-raid-department", "weapon-maker", "what-a-bountiful-harvest-demon-lord", "why-i-quit-being-the-demon-king-q77htq6b", "wild-ranker", "wonderland", "world's-strongest-straight-punch", "world-extinction-war", "world-saving-is-a-skill", "worrior-of-the-mind-sword", "writers-legacy", "youngest-scion-of-the-mages", "your-sweet-breath", "zig-the-blacksmith"]);
  const MAX_LIVE_CHECKS = 5;
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const RESPONSE_CACHE_TTL_MS = 30_000;
  const responseCache = new Map();

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else resolve();
    });
  }

  function uniqueStrings(values) {
    const output = [];
    const seen = new Set();
    for (const value of values) {
      const normalized = String(value ?? "").trim();
      if (!normalized || seen.has(normalized.toLowerCase())) continue;
      seen.add(normalized.toLowerCase());
      output.push(normalized);
    }
    return output;
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"' };
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
      .replace(/&#([0-9]+);/g, (_, code) => String.fromCodePoint(parseInt(code, 10)))
      .replace(/&([a-z]+);/gi, (match, name) => named[name.toLowerCase()] || match);
  }

  function stripHTML(value) {
    return decodeEntities(
      String(value || "")
        .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
        .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
        .replace(/<br\s*\/?\s*>/gi, "\n")
        .replace(/<[^>]+>/g, " "),
    )
      .replace(/[ \t]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }

  function isChallenge(body) {
    return /just a moment|cf-chl-|captcha|access denied|verify you are human|checking your browser/i.test(body);
  }

  async function responseText(response) {
    if (!response) return "";
    if (typeof response.body === "string") return response.body;
    if (typeof response.text === "function") {
      const value = await response.text();
      if (typeof value === "string") return value;
    }
    if (typeof response.json === "function") return JSON.stringify(await response.json());
    return "";
  }

  async function fetchDirect(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${NAME} requires the fetchv2 bridge.`);
    const requestURL = String(url);
    const responseClass = options.responseClass || "html";
    const cacheKey = `${responseClass}:${requestURL}`;
    const cached = responseCache.get(cacheKey);
    if (cached && Date.now() - cached.storedAt < RESPONSE_CACHE_TTL_MS) return cached.body;

    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(750 * (attempt - 1));
      try {
        const response = await globalThis.fetchv2(
          requestURL,
          { ...DEFAULT_HEADERS, ...(options.headers || {}) },
          "GET",
          null,
          {
            followRedirects: true,
            maxBytesHint: options.maxBytesHint || 8 * 1024 * 1024,
            responseClass,
          },
        );
        const status = Number(response?.status || 0);
        if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
          lastError = new Error(`${NAME} request failed with HTTP ${status || "error"}.`);
          if (RETRYABLE_STATUS.has(status) && attempt < MAX_ATTEMPTS) continue;
          throw lastError;
        }
        if (response.bodyDropped) throw new Error(`${NAME} response was dropped: ${response.dropReason || "size policy"}.`);
        const body = await responseText(response);
        if (!body) throw new Error(`${NAME} returned an empty response.`);
        if (isChallenge(body)) throw new Error(`${NAME} returned a browser challenge instead of source data.`);
        responseCache.set(cacheKey, { storedAt: Date.now(), body });
        if (responseCache.size > 40) responseCache.delete(responseCache.keys().next().value);
        return body;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt >= MAX_ATTEMPTS || !/network|timed?\s*out|connection|HTTP (?:408|425|429|5\d\d)/i.test(lastError.message)) {
          throw lastError;
        }
      }
    }
    throw lastError || new Error(`${NAME} request failed.`);
  }

  async function fetchJSON(url, options = {}) {
    const body = await fetchDirect(url, { ...options, responseClass: "json", headers: { Accept: "application/json", ...(options.headers || {}) } });
    try {
      return JSON.parse(body);
    } catch {
      throw new Error(`${NAME} returned invalid JSON.`);
    }
  }

  // ---------------------------------------------------------------- identifiers

  function sourceURL(value) {
    const raw = decodeEntities(String(value || "").trim());
    if (!raw) throw new Error(`${NAME} identifier is empty.`);
    const candidate = /^https?:\/\//i.test(raw) ? raw : `${BASE_URL}/${raw.replace(/^\/+/, "")}`;
    let parsed;
    try {
      parsed = new URL(candidate);
    } catch {
      throw new Error(`Invalid ${NAME} URL.`);
    }
    if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== HOST || parsed.username || parsed.password || parsed.port) {
      throw new Error(`${NAME} URL is outside the source host.`);
    }
    return parsed;
  }

  function decodeSegment(value) {
    let decoded;
    try {
      decoded = decodeURIComponent(String(value || ""));
    } catch {
      throw new Error(`Invalid ${NAME} path segment.`);
    }
    if (!decoded || /[\\/?#\s]/.test(decoded) || decoded === "." || decoded === "..") throw new Error(`Invalid ${NAME} path segment.`);
    return decoded;
  }

  function encodeSegment(value) {
    return encodeURIComponent(value).replace(/['()*!]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  function seriesHref(slug) {
    return `${BASE_URL}/series/${encodeSegment(slug)}`;
  }

  function seriesSlugFrom(value) {
    const match = sourceURL(value).pathname.match(/^\/series\/([^/?#]+)\/?$/i);
    if (!match) throw new Error(`Invalid ${NAME} series identifier.`);
    return decodeSegment(match[1]);
  }

  function chapterPartsFrom(value) {
    const match = sourceURL(value).pathname.match(/^\/series\/([^/?#]+)\/(chapter-[^/?#]+)\/?$/i);
    if (!match) throw new Error(`Invalid ${NAME} chapter identifier.`);
    const series = decodeSegment(match[1]);
    const chapter = decodeSegment(match[2]);
    if (!/^chapter-[a-z0-9._-]+$/i.test(chapter)) throw new Error(`Invalid ${NAME} chapter identifier.`);
    return { series, chapter, href: `${seriesHref(series)}/${encodeSegment(chapter)}` };
  }

  function safeCoverURL(value) {
    try {
      const parsed = new URL(decodeEntities(String(value || "").trim()).replace(/(https:\/\/[^/]+)\/\/+/, "$1/"));
      return parsed.protocol === "https:"
        && parsed.hostname.toLowerCase() === STORAGE_HOST
        && !parsed.username && !parsed.password && !parsed.port
        && /^\/upload\/[^?#]+\.(?:png|jpe?g|webp|avif|gif)$/i.test(parsed.pathname)
        ? parsed.toString()
        : "";
    } catch {
      return "";
    }
  }

  // ---------------------------------------------------------------- safety gate

  function statusLabel(value) {
    const status = String(value || "").trim().toLowerCase();
    if (status === "ongoing") return "Ongoing";
    if (status === "completed" || status === "mass_released") return "Completed";
    if (status === "hiatus") return "Hiatus";
    if (status === "dropped") return "Dropped";
    if (status === "cancelled" || status === "canceled") return "Cancelled";
    return "Unknown";
  }

  // Fail closed: a series is only usable if it is a comic type, carries at least one site genre tag, and none of
  // its tags (or a declared content rating) is adult/suggestive. Untagged series cannot be verified and are hidden.
  function isSafeSeries(type, isNovel, genres, rating) {
    if (isNovel === true || !SUPPORTED_TYPES.has(String(type || "").toUpperCase())) return false;
    if (!genres.length || genres.some((genre) => ADULT_GENRE.test(genre))) return false;
    if (rating && String(rating).toLowerCase() !== "safe") return false;
    return true;
  }

  function cardGenres(card) {
    return uniqueStrings((Array.isArray(card?.genres) ? card.genres : []).map((genre) => (
      typeof genre === "string" ? stripHTML(genre) : stripHTML(genre?.name || "")
    )));
  }

  function normalizeCard(card) {
    if (!card || typeof card.slug !== "string" || !card.slug) return null;
    const genres = cardGenres(card);
    if (!isSafeSeries(card.seriesType, card.isNovel, genres, card.contentRating)) return null;
    const title = stripHTML(card.postTitle || "");
    if (!title) return null;
    let href;
    try {
      href = seriesHref(decodeSegment(card.slug));
    } catch {
      return null;
    }
    const image = safeCoverURL(card.featuredImage);
    return {
      id: href,
      href,
      title,
      ...(image ? { image } : {}),
      genres,
      type: String(card.seriesType).toLowerCase(),
      status: statusLabel(card.seriesStatus),
    };
  }

  // ---------------------------------------------------------------- listing / search

  function normalizeQuery(query) {
    if (query && typeof query === "object" && !Array.isArray(query)) {
      const list = (value) => (Array.isArray(value) ? value.map((entry) => String(entry || "").trim()).filter(Boolean) : []);
      return {
        feed: null,
        text: String(query.text || query.query || "").trim(),
        tags: list(query.tags),
        excludeTags: list(query.excludeTags),
        status: String(query.status || "").trim(),
        type: String(query.type || "").trim(),
      };
    }
    const raw = String(query || "").trim();
    const empty = { text: "", tags: [], excludeTags: [], status: "", type: "" };
    if (/^__feed:popular$/i.test(raw)) return { feed: "popular", ...empty };
    if (/^__feed:latest$/i.test(raw)) return { feed: "latest", ...empty };
    return { feed: null, ...empty, text: raw };
  }

  function itemMatchesQuery(item, query) {
    const genres = item.genres.map((value) => value.toLowerCase());
    if (query.tags.length && !query.tags.every((tag) => genres.includes(tag.toLowerCase()))) return false;
    if (query.excludeTags.length && query.excludeTags.some((tag) => genres.includes(tag.toLowerCase()))) return false;
    if (query.status && item.status.toLowerCase() !== query.status.toLowerCase()) return false;
    if (query.type && item.type.toLowerCase() !== query.type.toLowerCase()) return false;
    return true;
  }

  async function reviewItems(items) {
    const output = [];
    let liveChecks = 0;
    for (const item of items) {
      const slug = decodeSegment(new URL(item.href).pathname.split("/")[2]);
      if (REVIEWED_HIDDEN.has(slug)) continue;
      if (REVIEWED_CLEAN.has(slug)) {
        output.push(item);
        continue;
      }
      if (liveChecks >= MAX_LIVE_CHECKS) continue;
      liveChecks += 1;
      try {
        await loadSeries(slug);
        output.push(item);
      } catch {
        // Unsafe, unreadable or unverifiable: hidden.
      }
    }
    return output;
  }

  async function listing({ order, text, page, query }) {
    let current = Math.max(1, Number(page) || 1);
    let items = [];
    let hasMore = false;
    for (let attempt = 0; attempt < MAX_LISTING_PAGES; attempt += 1) {
      const params = new URLSearchParams({ page: String(current), perPage: String(PAGE_SIZE) });
      if (order) params.set("orderBy", order);
      if (text) params.set("searchTerm", text.slice(0, 200));
      const payload = await fetchJSON(`${BASE_URL}/api/query?${params.toString()}`, { maxBytesHint: 4 * 1024 * 1024 });
      if (!Array.isArray(payload?.posts)) throw new Error(`${NAME} listing did not contain posts.`);
      const total = Number(payload.totalCount);
      hasMore = Number.isFinite(total) ? current * PAGE_SIZE < total : payload.posts.length === PAGE_SIZE;
      items = payload.posts.map(normalizeCard).filter(Boolean).filter((item) => itemMatchesQuery(item, query));
      if (items.length || !hasMore) break;
      current += 1;
    }
    items = await reviewItems(items);
    const seen = new Set();
    return { items: items.filter((item) => !seen.has(item.id) && seen.add(item.id)), hasMore };
  }

  async function searchResults(query, page = 1) {
    const normalized = normalizeQuery(query);
    if (normalized.feed) return listing({ order: normalized.feed === "latest" ? "latest" : "rating", text: "", page, query: normalized });
    if (!normalized.text || normalized.text === "*") return listing({ order: "rating", text: "", page, query: normalized });
    return listing({ order: "", text: normalized.text, page, query: normalized });
  }

  // ---------------------------------------------------------------- series page parsing (seroval payload)

  function unescapeJSString(raw) {
    const text = String(raw).replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => `\\u00${hex}`);
    try {
      return JSON.parse(`"${text}"`);
    } catch {
      return text.replace(/\\(.)/g, "$1");
    }
  }

  const STRING = '"(?:[^"\\\\]|\\\\.)*"';

  function seriesBlock(html) {
    const start = html.search(/\bpost:\$R\[\d+\]=\{id:\d+,slug:"/);
    const end = html.indexOf("initialChapters:", start);
    if (start < 0 || end < 0) throw new Error(`${NAME} did not expose series data.`);
    return { block: html.slice(start, end), rest: html.slice(end) };
  }

  function field(block, key) {
    const match = block.match(new RegExp(`[,{]${key}:(${STRING})`));
    return match ? unescapeJSString(match[1].slice(1, -1)) : "";
  }

  function parseSeries(html, slug) {
    const { block, rest } = seriesBlock(html);
    const pageSlug = field(block, "slug");
    if (pageSlug !== slug) throw new Error(`${NAME} series page belonged to a different series.`);
    const genresMatch = block.match(/\bgenres:\$R\[\d+\]=\[((?:[^\[\]]|\[[^\]]*\])*?)\],team:/);
    const genres = genresMatch ? uniqueStrings([...genresMatch[1].matchAll(new RegExp(`name:(${STRING})`, "g"))].map((m) => stripHTML(unescapeJSString(m[1].slice(1, -1))))) : [];
    const type = (block.match(/\bseriesType:"([A-Z_]+)"/) || [])[1] || "";
    const isNovel = /\bisNovel:!0/.test(block);
    const rating = (block.match(/\bcontentRating:"([^"]*)"/) || [])[1] || "";
    if (!isSafeSeries(type, isNovel, genres, rating)) {
      throw new Error(`${NAME} series is not available (adult, untagged or unsupported content is excluded).`);
    }
    const count = Number((block.match(/\b_count:\$R\[\d+\]=\{[^}]*?\bchapters:(\d+)/) || [])[1]);
    return {
      slug,
      title: stripHTML(field(block, "postTitle")),
      description: stripHTML(field(block, "postContent")),
      author: stripHTML(field(block, "author")) || "",
      artist: stripHTML(field(block, "artist")) || "",
      image: safeCoverURL(field(block, "featuredImage")),
      genres,
      status: statusLabel((block.match(/\bseriesStatus:"([A-Z_]+)"/) || [])[1]),
      chapterCount: Number.isFinite(count) ? count : null,
      rest,
    };
  }

  function parseChapterObjects(rest) {
    const opening = rest.match(/^initialChapters:\$R\[\d+\]=\[/);
    if (!opening) throw new Error(`${NAME} did not expose a chapter list.`);
    const entry = new RegExp(`,?\\$R\\[\\d+\\]=\\{((?:[^{}"]|${STRING})*)\\}`, "y");
    const prop = new RegExp(`([A-Za-z]\\w*):(${STRING}|[^,]*)(?:,|$)`, "g");
    const chapters = [];
    entry.lastIndex = opening[0].length;
    for (let match = entry.exec(rest); match; match = entry.exec(rest)) {
      const fields = {};
      for (const kv of match[1].matchAll(prop)) fields[kv[1]] = kv[2];
      chapters.push(fields);
      entry.lastIndex = match.index + match[0].length;
    }
    return chapters;
  }

  function chapterIsPublic(fields) {
    if (fields.isLocked !== "!1") return false;
    if (fields.isPermanentlyLocked === "!0" || fields.isLockedByCoins === "!0" || fields.isShortLinkLocked === "!0") return false;
    if ("isAccessible" in fields && fields.isAccessible !== "!0") return false;
    if ("price" in fields && Number(fields.price) > 0) return false;
    if ("finalPrice" in fields && Number(fields.finalPrice) > 0) return false;
    if ("chapterStatus" in fields && fields.chapterStatus !== '"PUBLIC"') return false;
    if ("unlockAt" in fields && fields.unlockAt !== "null") {
      const unlock = Date.parse(unescapeJSString(fields.unlockAt.replace(/^"|"$/g, "")));
      if (!Number.isFinite(unlock) || unlock > Date.now()) return false;
    }
    return true;
  }

  function quotedValue(raw) {
    const value = String(raw ?? "");
    return value.startsWith('"') && value.endsWith('"') && value.length >= 2 ? unescapeJSString(value.slice(1, -1)) : "";
  }

  // The site sometimes holds several records (different ids) for one chapter number and slug: re-uploads. Its reader
  // resolves a slug to a single record, so there is no separate reference for the others and they are the same
  // chapter. Collapse them to one entry, but if any record behind a slug is locked, treat the slug as locked.
  function publicChapters(series) {
    const raw = parseChapterObjects(series.rest);
    if (series.chapterCount === null || raw.length !== series.chapterCount) {
      throw new Error(`${NAME} chapter list was incomplete.`);
    }
    const output = new Map();
    const blocked = new Set();
    for (const fields of raw) {
      const slug = quotedValue(fields.slug);
      if (!chapterIsPublic(fields)) {
        if (slug) blocked.add(slug);
        continue;
      }
      const number = Number(fields.number);
      if (!/^chapter-[a-z0-9._-]+$/i.test(slug) || !Number.isFinite(number) || output.has(slug)) continue;
      const title = stripHTML(quotedValue(fields.title));
      output.set(slug, {
        slug,
        number,
        title: `Chapter ${number}${title ? ` - ${title}` : ""}`,
        releaseDate: quotedValue(fields.createdAt) || null,
      });
    }
    for (const slug of blocked) output.delete(slug);
    return output;
  }

  async function loadSeries(slug) {
    return parseSeries(await fetchDirect(seriesHref(slug), { maxBytesHint: 8 * 1024 * 1024 }), slug);
  }

  async function extractDetails(value) {
    const slug = seriesSlugFrom(value);
    const series = await loadSeries(slug);
    const href = seriesHref(slug);
    const authors = uniqueStrings([series.author, series.artist]);
    return {
      id: href,
      href,
      url: href,
      title: series.title,
      description: series.description,
      ...(series.image ? { image: series.image } : {}),
      authors,
      author: authors.join(", "),
      genres: series.genres,
      status: series.status,
    };
  }

  async function extractChapters(value) {
    const slug = seriesSlugFrom(value);
    const series = await loadSeries(slug);
    const href = seriesHref(slug);
    const chapters = [...publicChapters(series).values()]
      .sort((left, right) => left.number - right.number || left.slug.localeCompare(right.slug))
      .map((chapter) => {
        const url = `${href}/${encodeSegment(chapter.slug)}`;
        return { id: url, href: url, url, title: chapter.title, number: chapter.number, releaseDate: chapter.releaseDate, language: "en" };
      });
    if (!chapters.length) throw new Error(`${NAME} returned no public chapters for this series.`);
    return chapters;
  }

  // ---------------------------------------------------------------- images

  function pageImages(html, parts) {
    const chapterMatch = html.match(new RegExp(`mangaslug:(${STRING}),chapterslug:(${STRING}),status:(\\d+),chapter:\\$R\\[\\d+\\]=\\{`));
    if (!chapterMatch) throw new Error(`${NAME} chapter page did not expose chapter data.`);
    if (unescapeJSString(chapterMatch[1].slice(1, -1)) !== parts.series || unescapeJSString(chapterMatch[2].slice(1, -1)) !== parts.chapter) {
      throw new Error(`${NAME} chapter page belonged to a different chapter.`);
    }
    // The access flags sit before the first nested object of the chapter record.
    const window = html.slice(chapterMatch.index + chapterMatch[0].length, chapterMatch.index + chapterMatch[0].length + 6000);
    const flagEnd = window.search(/\bseriesSlug:/);
    if (flagEnd < 0) throw new Error(`${NAME} chapter page did not expose chapter access flags.`);
    const fields = {};
    for (const kv of window.slice(0, flagEnd).matchAll(new RegExp(`(?:^|,)([A-Za-z]\\w*):(${STRING}|[^,]*)`, "g"))) fields[kv[1]] = kv[2];
    if (unescapeJSString((window.slice(flagEnd).match(new RegExp(`^seriesSlug:(${STRING})`)) || [])[1]?.slice(1, -1) ?? "") !== parts.series) {
      throw new Error(`${NAME} chapter page belonged to a different series.`);
    }
    if (fields.isNovel === "!0" || !chapterIsPublic(fields)) throw new Error(`${NAME} chapter is locked or not publicly available.`);

    const opening = html.match(/\bpublicImages:\$R\[\d+\]=\[/);
    if (!opening) throw new Error(`${NAME} chapter page did not expose page images.`);
    const entry = new RegExp(`,?\\$R\\[\\d+\\]=\\{id:\\d+,url:(${STRING}),order:(\\d+)[^{}]*\\}`, "y");
    entry.lastIndex = opening.index + opening[0].length;
    const pages = [];
    for (let match = entry.exec(html); match; match = entry.exec(html)) {
      pages.push({ url: unescapeJSString(match[1].slice(1, -1)), order: Number(match[2]) });
      entry.lastIndex = match.index + match[0].length;
    }
    if (!pages.length) throw new Error(`${NAME} chapter returned no readable page images.`);

    const output = [];
    const seen = new Set();
    pages.sort((a, b) => a.order - b.order);
    // Chapters number their pages from 0 or 1; either way the order values must be consecutive.
    const base = pages[0].order;
    pages.forEach((page, index) => {
      if ((base !== 0 && base !== 1) || page.order !== base + index) throw new Error(`${NAME} page manifest was incomplete.`);
      let parsed;
      try {
        parsed = new URL(page.url);
      } catch {
        throw new Error(`${NAME} returned an invalid page URL.`);
      }
      // Page files live under /upload/series/<folder>/..., where the folder is not always the series slug, so the
      // chapter ownership comes from the chapter record (series + chapter slug) checked above. Paths may carry
      // characters such as apostrophes, so each segment is decoded and re-encoded to strict RFC 3986.
      let segments;
      try {
        segments = parsed.pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
      } catch {
        throw new Error(`${NAME} returned an invalid or duplicate page manifest.`);
      }
      if (
        parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== STORAGE_HOST
        || parsed.username || parsed.password || parsed.port
        || segments.length < 4 || segments[0] !== "upload" || segments[1] !== "series"
        || !segments.every((part) => part && part !== "." && part !== ".." && !/[\\/?#\u0000-\u001f\u007f]/.test(part))
        || !/\.(?:webp|png|jpe?g|avif|gif)$/i.test(segments[segments.length - 1])
      ) {
        throw new Error(`${NAME} returned an invalid or duplicate page manifest.`);
      }
      parsed = new URL(`${BASE_STORAGE}/${segments.map(encodeSegment).join("/")}`);
      if (seen.has(parsed.toString())) throw new Error(`${NAME} returned an invalid or duplicate page manifest.`);
      seen.add(parsed.toString());
      output.push({
        url: parsed.toString(),
        headers: { Accept: "image/avif,image/webp,image/png,image/jpeg,image/*,*/*;q=0.8", Referer: `${BASE_URL}/` },
      });
    });
    return output;
  }

  async function extractImages(value) {
    const parts = chapterPartsFrom(value);
    // The series page re-runs the safety gate and proves the chapter belongs to this series and is not locked.
    const series = await loadSeries(parts.series);
    if (!publicChapters(series).has(parts.chapter)) {
      throw new Error(`${NAME} chapter is not a public chapter of this series.`);
    }
    return pageImages(await fetchDirect(parts.href, { maxBytesHint: 8 * 1024 * 1024 }), parts);
  }

  // ---------------------------------------------------------------- discovery

  async function discoveryHome() {
    const [popular, latest] = await Promise.all([
      listing({ order: "rating", text: "", page: 1, query: normalizeQuery("") }),
      listing({ order: "latest", text: "", page: 1, query: normalizeQuery("") }),
    ]);
    if (!popular.items.length || !latest.items.length) throw new Error(`${NAME} returned no discovery items.`);
    return {
      sections: [
        { id: "popular", title: "Top Rated", items: popular.items },
        { id: "latest", title: "Latest Updates", items: latest.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const latest = String(feedID || "").toLowerCase() === "latest";
    return listing({ order: latest ? "latest" : "rating", text: "", page, query: normalizeQuery("") });
  }

  const handlers = { searchResults, extractDetails, extractChapters, extractImages, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
