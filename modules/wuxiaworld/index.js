"use strict";

/*
 * Wuxiaworld (official site) - FREE, publicly readable chapters only.
 *
 * - Listings and search: the site's own lightweight pages on lite.wuxiaworld.com
 *   (the same company; the browse/search pages are plain HTML tables).
 * - Title and chapter pages: www.wuxiaworld.com server-rendered pages. Each page
 *   embeds window.__REACT_QUERY_STATE__ (JSON) with the novel (id, genres, pricing)
 *   and the chapter (isTeaser, pricingInfo, karmaInfo, content).
 * - A chapter is FREE only when every signal agrees: not a teaser, pricingInfo.isFree,
 *   no karma requirement, not an advance chapter, JSON-LD isAccessibleForFree. Locked
 *   chapters are served by the site as truncated teasers; they are never listed or returned.
 * - No account, cookie, token or challenge handling of any kind.
 * - Adult exclusion is fail-closed: a reviewed snapshot (hidden / verified-clean titles),
 *   a live genre check for unknown titles (at most a few per call), and a live re-check in
 *   details, chapters and text.
 */

(() => {
  const BASE_URL = "https://www.wuxiaworld.com";
  const LITE_URL = "https://lite.wuxiaworld.com";
  const COVER_HOSTS = new Set(["cdn.wuxiaworld.com", "www.wuxiaworld.com", "wuxiaworld.com"]);
  const MAX_TEXT_BYTES = 4 * 1024 * 1024;
  const DEFAULT_HEADERS = {
    Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: `${BASE_URL}/`,
  };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 2;
  const REQUEST_INTERVAL_MS = 450;
  const MAX_TOC_PAGES = 12;
  const TOC_PAGE_SIZE = 100;
  const MAX_LIVE_CHECKS = 4;
  const MAX_FEED_PAGES = 14;
  const SAFETY_TTL_MS = 5 * 60 * 1000;
  const UNSAFE_GENRES = new Set([
    "adult", "ecchi", "erotica", "explicit", "harem", "hentai", "mature", "nsfw", "porn", "pornographic",
    "r-18", "r18", "sexual content", "smut",
  ]);
  const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,119}$/;

  /*SNAPSHOT*/
  // Reviewed 22 Dec 2026 against all 255 public titles (genres, tags, pricing model).
  const SNAPSHOT_CLEAN = new Set([
    "13-mink-street", "a-blind-swordsmans-sword-coffin", "a-pawns-passage", "a-villains-will-to-survive",
    "a-will-eternal", "above-your-head", "absolute-resonance", "after-ten-millennia-in-hell",
    "alchemists-path-to-eternity", "almighty-sword-domain", "art-of-chaotic-divinity",
    "barbarians-adventure-in-a-fantasy-world", "battle-through-the-heavens", "beastmaster-king",
    "beastmaster-of-the-ages", "become-a-star", "beyond-the-timescape", "beyond-the-zenith", "big-life",
    "blade-unbound", "book-eater", "child-of-light", "chosen-beyond-fate", "coiling-dragon",
    "conquering-the-tower-even-regressors-couldnt", "daddy-is-too-strong", "damn-reincarnation",
    "dawnless-sovereign", "day-of-ascension", "debuff-master", "demon-king-of-the-royal-class",
    "demoness-art-of-vengeance", "descent-of-the-demon-master", "desolate-era", "destiny-in-cinders",
    "destroyer-of-ice-and-fire", "dio", "divine-medallion-of-seven-lifetimes", "divine-throne-of-primordial-blood",
    "dragon-poor", "dragon-prince-yuan", "dragon-war-god", "duke-pendragon", "dungeon-predator",
    "emperors-domination", "etranger", "everlasting", "everyone-is-young-except-for-me", "fields-of-gold",
    "first-immortal-of-the-sword", "forbidden-zone-of-the-human-race", "from-today-im-a-player",
    "game-of-the-monarch", "gate-of-revelation", "gateway-of-immortality", "genius-archers-streaming",
    "genius-detective", "global-awakening", "gourmet-gaming", "hard-carried-by-my-sword", "heavenly-jewel-change",
    "heavens-devourer", "how-to-live-as-the-vampire-lord", "hunter-of-immortals", "i-am-overlord",
    "i-became-a-ruined-character-in-a-dark-fantasy", "i-became-the-1st-floor-boss-of-the-tower",
    "i-became-the-martial-god-youngest-disciple", "i-gave-up-being-stronger", "i-have-a-sword",
    "i-returned-as-a-high-school-girl", "i-shall-seal-the-heavens", "i-swear-im-not-a-demon-masquerading-as-a-human",
    "i-woke-up-as-the-villian", "im-the-crazy-one-in-the-family", "immortal-devil-transformation",
    "immortal-of-the-ages", "immortal-of-the-nine-realms", "immortal-soaring-blade",
    "immortality-begins-with-internal-breathing", "immortality-simulator", "imperial-god-emperor",
    "infinite-competitive-dungeon-society", "interstellar-survival-invasion",
    "just-a-daoist-who-occasionally-kicks-ass", "karnak-monarch-of-death", "killer-nights", "law-of-space-and-time",
    "legend-of-the-dragon-king", "leveling-up-alone", "lich-for-hire", "life-once-again",
    "life-rebooted-with-copy-and-paste", "lord-of-all-realms", "love-code-at-the-end-of-the-world", "martial-world",
    "miss-fairy-please-hear-me-out", "monarch-of-evernight", "moons-labyrinth", "my-civil-servant-life",
    "my-core-is-the-boss", "my-journey-to-immortality-begins-with-hunting", "mythical-era", "necropolis-immortal",
    "netherworld-investigator", "new-ability-every-ten-days", "nine-star-hegemon", "not-a-regressor",
    "on-hiatus-god-personal-reasons", "otherworldly-merchant", "overgeared", "overlord-of-blood-and-iron",
    "past-life-returner", "perfect-world", "phoenix-ascending", "physician-not-a-consort", "physicians-odyssey",
    "planet-pulverizer-a-mortals-ascent", "poison-physician-consort", "praise-the-orc", "rankers-return",
    "rebirth-8th-circle-mage", "rebirth-of-a-fashionista-this-life-is-so-last-season", "rebirth-of-a-star",
    "rebirth-of-tang-san", "rebirth-of-the-thief-who-roamed-the-world", "record-of-a-thousand-lives",
    "records-of-dungeon-travel", "regressor-instruction-manual", "renegade-immortal",
    "return-of-the-disaster-class-hero", "returning-to-the-mysterious-era", "rmji", "rmjiir",
    "roadmap-to-the-boundless-sky", "rookie-talent-agent-knows-it-all", "scripture-of-days-past",
    "second-life-ranker", "second-try-idol", "seoul-stations-necromancer", "show-me-the-money", "skyfire-avenue",
    "solo-leveling-ragnarok", "sovereign-of-the-three-realms", "split-zone-13", "splitting-the-heavens",
    "sss-class-revival-hunter", "star-gate", "star-odyssey", "starcatcher", "starforce-warriors",
    "still-wait-for-me", "stop-friendly-fire", "stranger-danger", "sundering-nature", "super-genius-dna",
    "surviving-restructuring", "tales-of-demons-and-gods", "talisman-emperor", "terror-infinity",
    "the-9th-class-swordmaster", "the-attack-of-the-wastrel", "the-charm-of-soul-pets",
    "the-constellation-returned-from-hell", "the-creature-we-are", "the-cult-leader-in-the-clergy-academy",
    "the-divine-twilights-return", "the-dukes-son-re", "the-emperor-has-returned", "the-frozen-player-returns",
    "the-great-ruler", "the-healing-solaris-cleric", "the-last-place-heros-return", "the-legendary-spearman-returns",
    "the-maknae-has-to-be-an-idol", "the-max-level-hero-strikes-back", "the-modern-martial-immortal",
    "the-nebulas-civilization", "the-novels-extra", "the-overlord-of-puluo",
    "the-peoples-god-sacrificing-trillions-to-ascend", "the-prodigies-war", "the-regressed-demon-lord-is-kind",
    "the-regressor-can-make-them-all", "the-regressor-of-mount-hua", "the-reticent-blade",
    "the-skeleton-soldier-failed-to-defend-the-dungeon", "the-sorcerers-handbook", "the-sovereigns-ascension",
    "the-sword-emperor-transmigrates", "the-undefeatable-swordsman", "the-unrivaled-tang-sect",
    "this-game-is-too-realistic", "thumbs-up-level-up", "thunder-gods-reincarnation", "to-hell-with-being-a-hero",
    "top-tier-perception", "transmigrator-meets-reincarnator", "tranxending-vision", "trials-of-the-abyss",
    "tribulation-of-myriad-races", "ultragene-warlord", "unintended-immortality", "unrivaled-martial-emperor",
    "unsheathed", "upgrade-specialist-in-another-world", "vrmmo-passing-of-the-sword", "vrmmo-the-unrivaled",
    "walking-daddy", "wandering-knight", "wayfarer", "where-immortals-once-walked", "who-let-him-cultivate",
    "worlds-number1-swordsman", "wu-dong-qian-kun", "yama-rising", "young-noble-be-monster-slaying",
    "yuans-ascension",
  ]);
  const SNAPSHOT_HIDDEN = new Set([
    "abyssal-night", "against-the-gods", "ancient-strengthening-technique", "archfiend", "barbarian-quest",
    "city-of-sin", "dao-of-the-bizarre-immortal", "demon-hunter", "desolate-devouring-art", "dragon-canon",
    "former-rankers-newbie-life", "fortunately-i-met-you", "game-of-divine-thrones", "god-of-blackfield",
    "heres-an-opportunity", "invincible", "keyboard-immortal", "martial-god-asura", "mirror-world-destined-return",
    "myths-reawakened", "player-who-cant-level-up", "ready-set-apocalypse", "realm-walker",
    "refining-the-mountains-and-rivers", "sage-monarch", "shrouded-seascape", "sovereign-of-the-ashes",
    "spirit-realm", "supreme-sword-exalt", "the-mad-dog-of-the-dukes-estate", "the-mirror-legacy",
    "the-second-coming-of-gluttony", "the-stars-beyond", "then-let-them-pledge-their-loyalty", "tomb-raider-king",
    "tome-of-troubled-times", "warlock-of-the-magus-world",
  ]);
  /*END-SNAPSHOT*/

  const responseCache = new Map();
  const novelCache = new Map();
  const cursorCache = new Map();
  const chapterListCache = new Map();
  const chapterListLoads = new Map();
  let nextRequestAt = 0;

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', hellip: "...", rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', ndash: "-", mdash: "-" };
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeCodePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_, decimal) => safeCodePoint(parseInt(decimal, 10)))
      .replace(/&([a-z]+);/gi, (match, name) => (Object.prototype.hasOwnProperty.call(named, name.toLowerCase()) ? named[name.toLowerCase()] : match));
  }

  function safeCodePoint(code) {
    return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  }

  function stripHTML(value) {
    return decodeEntities(
      String(value || "")
        .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
        .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
        .replace(/<br\s*\/?\s*>|<\/(?:p|div|li|h[1-6]|blockquote)>/gi, "\n")
        .replace(/<[^>]+>/g, ""),
    )
      .replace(/[ \t\u00a0]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }

  function normalizeSlug(value) {
    const input = String(value || "").trim().toLowerCase();
    const fromURL = input.match(/^(?:https:\/\/(?:www\.|lite\.)?wuxiaworld\.com)?\/?novel\/([a-z0-9-]+)\/?$/);
    const slug = fromURL ? fromURL[1] : input;
    if (!SLUG_PATTERN.test(slug)) throw new Error("Invalid Wuxiaworld novel identifier.");
    return slug;
  }

  function chapterReference(value) {
    const input = String(value || "").trim().toLowerCase();
    const match = input.match(/^(?:https:\/\/(?:www\.|lite\.)?wuxiaworld\.com)?\/?(?:novel\/)?([a-z0-9][a-z0-9-]{0,119})\/([a-z0-9][a-z0-9-]{0,159})\/?$/);
    if (!match) throw new Error("Invalid Wuxiaworld chapter identifier.");
    return { slug: match[1], chapter: match[2] };
  }

  function coverURL(value) {
    const input = String(value || "").trim();
    if (!input) return "";
    try {
      const url = new URL(input, BASE_URL);
      if (url.protocol !== "https:" || !COVER_HOSTS.has(url.hostname)) return "";
      return url.toString();
    } catch (_) {
      return "";
    }
  }

  function isChallengePage(body) {
    const head = String(body || "").slice(0, 16 * 1024).toLowerCase();
    return /<title\b[^>]*>[\s\S]*?(?:just a moment|attention required|checking your browser|access denied)/i.test(head)
      || /cf-chl-|cf-turnstile|verify you are human/i.test(head);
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

  async function request(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error("Wuxiaworld requires the fetchv2 bridge.");
    const host = new URL(url).hostname;
    if (host !== "www.wuxiaworld.com" && host !== "lite.wuxiaworld.com") throw new Error("Wuxiaworld request host is not allowed.");
    if (options.cacheable) {
      const cached = responseCache.get(url);
      if (cached && cached.expires > Date.now()) return cached.body;
    }
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1200);
      try {
        await waitForRequestSlot();
        const response = await globalThis.fetchv2(
          url,
          DEFAULT_HEADERS,
          "GET",
          null,
          { followRedirects: true, maxBytesHint: options.maxBytesHint || 2 * 1024 * 1024, responseClass: "html" },
        );
        const status = Number(response && response.status);
        if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
          lastError = new Error(`Wuxiaworld request failed with HTTP ${status || "error"}.`);
          lastError.status = status;
          if (!RETRYABLE_STATUS.has(status)) break;
          continue;
        }
        if (response.bodyDropped) throw new Error("Wuxiaworld response exceeded the app size limit.");
        const body = await responseText(response);
        if (!body) throw new Error("Wuxiaworld returned an empty response.");
        if (isChallengePage(body)) throw new Error("Wuxiaworld requires browser verification.");
        if (options.cacheable) {
          responseCache.set(url, { body, expires: Date.now() + 60 * 1000 });
          while (responseCache.size > 12) responseCache.delete(responseCache.keys().next().value);
        }
        return body;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (lastError.status && !RETRYABLE_STATUS.has(lastError.status)) break;
      }
    }
    throw lastError || new Error("Wuxiaworld request failed.");
  }

  // ---- embedded page state -------------------------------------------------

  function pageState(html) {
    const key = "window.__REACT_QUERY_STATE__ = ";
    const start = String(html || "").indexOf(key);
    if (start < 0) throw new Error("Wuxiaworld page state was not found.");
    const from = start + key.length;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let index = from; index < html.length; index += 1) {
      const char = html[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') inString = true;
      else if (char === "{") depth += 1;
      else if (char === "}") {
        depth -= 1;
        if (depth === 0) { end = index + 1; break; }
      }
    }
    if (end < 0) throw new Error("Wuxiaworld page state was incomplete.");
    return JSON.parse(html.slice(from, end));
  }

  function queryItem(state, kind, slug, chapter) {
    const queries = Array.isArray(state && state.queries) ? state.queries : [];
    const found = queries.find((query) => {
      const key = query && query.queryKey;
      return Array.isArray(key) && key[0] === kind && key[1] === slug && (chapter === undefined || key[2] === chapter);
    });
    const item = found && found.state && found.state.data && found.state.data.item;
    return item && typeof item === "object" ? item : null;
  }

  function value(wrapper) {
    return wrapper && typeof wrapper === "object" && "value" in wrapper ? wrapper.value : wrapper;
  }

  function hasUnsafeGenre(item) {
    const labels = [...(Array.isArray(item.genres) ? item.genres : []), ...(Array.isArray(item.tags) ? item.tags : [])];
    return labels.some((label) => UNSAFE_GENRES.has(String(label || "").trim().toLowerCase()));
  }

  /**
   * Returns {ok, listable, reason, info} for a parsed novel item. Fail-closed.
   * ok = visible, rated and not adult/delisted; listable = ok and it has free chapters.
   */
  function judgeNovel(item, slug) {
    if (!item || item.slug !== slug || !Number.isInteger(item.id)) return { ok: false, reason: "not-found" };
    if (item.visible === false || item.isHidden === true) return { ok: false, reason: "hidden" };
    if (!Array.isArray(item.genres) || !item.genres.length || !Array.isArray(item.tags)) return { ok: false, reason: "unrated" };
    if (hasUnsafeGenre(item)) return { ok: false, reason: "adult" };
    const series = item.series || {};
    if (series.isDelisted === true) return { ok: false, reason: "delisted" };
    const pricing = series.pricingModel && series.pricingModel.pricing;
    let freeLimit = 0;
    let fullyFree = false;
    if (pricing && pricing.oneofKind === "free") fullyFree = true;
    else if (pricing && pricing.oneofKind === "waitToUnlock" && pricing.waitToUnlock) {
      freeLimit = Math.floor(Number(value(pricing.waitToUnlock.freeChapters && pricing.waitToUnlock.freeChapters.units !== undefined ? pricing.waitToUnlock.freeChapters.units : 0)) || 0);
    }
    const chapterCount = Number(item.chapterInfo && value(item.chapterInfo.chapterCount)) || 0;
    const info = { id: item.id, slug, freeLimit, fullyFree, chapterCount };
    if (!fullyFree && freeLimit <= 0) return { ok: true, listable: false, reason: "no-free-chapters", info };
    if (fullyFree && chapterCount > MAX_TOC_PAGES * TOC_PAGE_SIZE) return { ok: true, listable: false, reason: "too-long", info };
    return { ok: true, listable: true, info };
  }

  async function loadNovel(slug) {
    const cached = novelCache.get(slug);
    if (cached && cached.expires > Date.now()) return cached.result;
    const html = await request(`${BASE_URL}/novel/${slug}`, { maxBytesHint: 4 * 1024 * 1024 });
    const item = queryItem(pageState(html), "novel", slug);
    const result = { item, judgement: judgeNovel(item, slug) };
    novelCache.set(slug, { result, expires: Date.now() + SAFETY_TTL_MS });
    while (novelCache.size > 24) novelCache.delete(novelCache.keys().next().value);
    return result;
  }

  async function safeNovel(slug) {
    const result = await loadNovel(slug);
    if (!result.judgement.ok || !result.judgement.listable) throw new Error(`Wuxiaworld title is unavailable (${result.judgement.reason}).`);
    return result;
  }

  // ---- listings ------------------------------------------------------------

  function parseGrid(html) {
    const items = [];
    const seen = new Set();
    for (const cell of String(html || "").matchAll(/<td\b[^>]*class="novel-cell"[^>]*>([\s\S]*?)<\/td>/gi)) {
      const link = cell[1].match(/<p\b[^>]*class="title"[^>]*>\s*<a\b[^>]*href="\/novel\/([a-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/i);
      if (!link || seen.has(link[1]) || !SLUG_PATTERN.test(link[1])) continue;
      const image = cell[1].match(/<img\b[^>]*\bsrc="([^"]+)"/i);
      seen.add(link[1]);
      items.push({
        id: link[1],
        href: `${BASE_URL}/novel/${link[1]}`,
        title: stripHTML(link[2]),
        image: coverURL(image ? decodeEntities(image[1]) : ""),
      });
    }
    const next = String(html || "").match(/<a\b[^>]*class="btn next"[^>]*href="([^"]+)"/i);
    let cursor = "";
    if (next) {
      const after = decodeEntities(next[1]).match(/[?&]after=([0-9]{1,9})/);
      cursor = after ? after[1] : "";
    }
    return { items, cursor };
  }

  async function litePage(parameters, pageNumber) {
    const key = `${parameters.sort || ""}|${parameters.q || ""}`;
    let page = 1;
    let after = "";
    if (pageNumber > 1) {
      // Cursor pagination: walk forward from the furthest page already known.
      for (let candidate = pageNumber; candidate >= 2; candidate -= 1) {
        if (cursorCache.has(`${key}|${candidate}`)) { page = candidate; after = cursorCache.get(`${key}|${candidate}`); break; }
      }
    }
    let result = null;
    while (page <= pageNumber) {
      const query = [];
      if (parameters.q) query.push(`q=${encodeURIComponent(parameters.q)}`);
      if (parameters.sort) query.push(`sort=${parameters.sort}`);
      if (after) query.push(`after=${after}`);
      const html = await request(`${LITE_URL}/novels${query.length ? `?${query.join("&")}` : ""}`);
      result = parseGrid(html);
      if (result.cursor) cursorCache.set(`${key}|${page + 1}`, result.cursor);
      if (page === pageNumber) break;
      if (!result.cursor) return { items: [], hasMore: false };
      after = result.cursor;
      page += 1;
    }
    while (cursorCache.size > 200) cursorCache.delete(cursorCache.keys().next().value);
    return { items: result ? result.items : [], hasMore: Boolean(result && result.cursor) };
  }

  /** Snapshot gate. Unknown titles get at most MAX_LIVE_CHECKS live checks, the rest are hidden. */
  async function applySafety(items) {
    const kept = [];
    let checks = 0;
    for (const item of items) {
      if (SNAPSHOT_HIDDEN.has(item.id)) continue;
      if (SNAPSHOT_CLEAN.has(item.id)) { kept.push(item); continue; }
      if (checks >= MAX_LIVE_CHECKS) continue;
      checks += 1;
      try {
        const result = await loadNovel(item.id);
        if (result.judgement.ok && result.judgement.listable) kept.push(item);
      } catch (_) {
        // Unknown and unverifiable: hidden.
      }
    }
    return kept;
  }

  async function searchResults(query, page = 1) {
    const text = String(query || "").trim();
    const requestedPage = Math.min(MAX_FEED_PAGES, Math.max(1, Number(page) || 1));
    let parameters;
    if (!text || text.startsWith("__feed:")) {
      parameters = { sort: text === "__feed:latest" ? "new" : "popular" };
    } else {
      parameters = { q: text.slice(0, 120), sort: "popular" };
    }
    const listing = await litePage(parameters, requestedPage);
    const items = await applySafety(listing.items);
    return { items, hasMore: listing.hasMore && requestedPage < MAX_FEED_PAGES };
  }

  async function discoveryHome() {
    const popular = await searchResults("__feed:popular", 1);
    const latest = await searchResults("__feed:latest", 1);
    return {
      sections: [
        { id: "popular", title: "Popular", items: popular.items },
        { id: "latest", title: "Latest", items: latest.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const feed = String(feedID || "").toLowerCase() === "latest" ? "latest" : "popular";
    return searchResults(`__feed:${feed}`, page);
  }

  // ---- details -------------------------------------------------------------

  async function extractDetails(id) {
    const slug = normalizeSlug(id);
    const { item } = await safeNovel(slug);
    const title = decodeEntities(item.name || "").trim();
    if (!title) throw new Error("Wuxiaworld title is missing a name.");
    const language = String(value(item.language) || "");
    const tags = (item.tags || []).filter((tag) => /^(?:ongoing|completed|hiatus)$/i.test(tag));
    return {
      id: slug,
      href: `${BASE_URL}/novel/${slug}`,
      title,
      author: String(value(item.authorName) || "").trim(),
      status: tags[0] || "",
      image: coverURL(value(item.coverUrl)),
      description: stripHTML(value(item.synopsis) || value(item.description) || ""),
      genres: item.genres.slice(),
      language: language || undefined,
    };
  }

  // ---- chapters ------------------------------------------------------------

  function parseToc(html, slug) {
    const entries = [];
    const list = String(html || "").match(/<ul\b[^>]*class="toc"[^>]*>([\s\S]*?)<\/ul>/i);
    if (!list) return { entries, totalPages: 1 };
    for (const match of list[1].matchAll(/<li>\s*<a\b[^>]*href="\/novel\/([a-z0-9-]+)\/([a-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
      if (match[1] !== slug) continue;
      entries.push({ chapter: match[2], title: stripHTML(match[3]) });
    }
    const pages = String(html || "").match(/Page\s+[0-9]+\s+of\s+([0-9]+)/i);
    return { entries, totalPages: pages ? Math.max(1, Number(pages[1])) : 1 };
  }

  /** Reads one www chapter page and decides, fail-closed, whether it is free. */
  async function readChapterPage(slug, chapter) {
    const html = await request(`${BASE_URL}/novel/${slug}/${chapter}`, { maxBytesHint: MAX_TEXT_BYTES });
    const state = pageState(html);
    const novel = queryItem(state, "novel", slug);
    const item = queryItem(state, "chapter", slug, chapter);
    const judgement = judgeNovel(novel, slug);
    const ld = (html.match(/"isAccessibleForFree":(true|false)/) || [])[1];
    const free = Boolean(
      judgement.ok
      && item
      && item.slug === chapter
      && item.novelId === novel.id
      && item.isTeaser === false
      && item.visible !== false
      && item.pricingInfo && item.pricingInfo.isFree === true
      && !(item.karmaInfo && item.karmaInfo.isKarmaRequired)
      && !(item.sponsorInfo && item.sponsorInfo.advanceChapter)
      && ld === "true",
    );
    return { free, judgement, item };
  }

  /** Main-line chapters: "Chapter N ..." titles or slugs ending in chapter-N (N >= 1). Glossaries and side stories are extras. */
  function isMainChapter(entry) {
    return /^\s*(?:chapter|ch\.?)\s*#?\s*[0-9]/i.test(entry.title) || /chapter-[1-9][0-9]*$/.test(entry.chapter);
  }

  function chapterNumber(title) {
    const match = String(title || "").match(/^\s*(?:chapter|ch\.?)\s*#?\s*([0-9]+)/i);
    return match ? Number(match[1]) : null;
  }

  async function loadChapters(slug) {
    const { judgement } = await safeNovel(slug);
    const info = judgement.info;
    const entries = [];
    let totalPages = 1;
    let loadedPages = 0;
    const probes = new Map();

    async function loadTocPage(pageNumber) {
      if (pageNumber > MAX_TOC_PAGES) throw new Error("Wuxiaworld chapter list exceeds the source safety limit.");
      const html = await request(`${LITE_URL}/novel/${slug}${pageNumber > 1 ? `?toc=${pageNumber}` : ""}`, { maxBytesHint: 2 * 1024 * 1024 });
      const parsed = parseToc(html, slug);
      if (!parsed.entries.length) throw new Error("Wuxiaworld chapter list was empty.");
      if (pageNumber === 1) totalPages = parsed.totalPages;
      entries.push(...parsed.entries);
      loadedPages = pageNumber;
      if (parsed.entries.length < TOC_PAGE_SIZE) totalPages = pageNumber;
    }

    async function isFree(index) {
      const entry = entries[index];
      if (!probes.has(entry.chapter)) {
        const page = await readChapterPage(slug, entry.chapter);
        if (page.judgement.ok && page.judgement.info.id !== info.id) throw new Error("Wuxiaworld chapter does not belong to the selected title.");
        probes.set(entry.chapter, page.free);
      }
      return probes.get(entry.chapter);
    }

    async function ensureEntries(count) {
      while (entries.length < count && loadedPages < totalPages) await loadTocPage(loadedPages + 1);
    }

    await loadTocPage(1);
    if (info.fullyFree && totalPages > MAX_TOC_PAGES) throw new Error("Wuxiaworld chapter list exceeds the source safety limit.");

    // Candidate boundaries: the published free-chapter count first, then the site's usual windows.
    // A candidate is accepted only when its last chapter is free and the next one is locked on the real pages.
    let boundary = -1;
    if (info.fullyFree) {
      while (loadedPages < totalPages) await loadTocPage(loadedPages + 1);
      if (await isFree(entries.length - 1)) boundary = entries.length;
    } else {
      let extras = 0;
      while (extras < entries.length && !isMainChapter(entries[extras])) extras += 1;
      const windows = [...new Set([info.freeLimit, 50, 20].filter((count) => count > 0))];
      for (const count of windows) {
        const candidate = Math.min(extras + count, MAX_TOC_PAGES * TOC_PAGE_SIZE);
        await ensureEntries(candidate + 1);
        const end = Math.min(candidate, entries.length);
        if (end > 0 && !(await isFree(end - 1))) continue;
        if (end < entries.length && (await isFree(end))) continue;
        boundary = end;
        break;
      }
    }

    if (boundary < 0) {
      // Fallback: the hint was wrong. Find the first locked chapter by binary search over the prefix.
      let low = 0;
      let high = -1;
      for (;;) {
        await ensureEntries(low + TOC_PAGE_SIZE);
        const top = Math.min(entries.length, low + TOC_PAGE_SIZE);
        if (top <= low) { high = entries.length; break; }
        if (await isFree(top - 1)) {
          low = top;
          if (loadedPages >= totalPages && low >= entries.length) { high = entries.length; break; }
          continue;
        }
        high = top - 1;
        break;
      }
      // Invariant: entries[0..low) are free, entries[high] is locked (or high === length).
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (await isFree(middle)) low = middle + 1;
        else high = middle;
      }
      boundary = low;
    }

    const chapters = entries.slice(0, boundary).map((entry, index) => {
      const chapter = {
        id: `${slug}/${entry.chapter}`,
        href: `${BASE_URL}/novel/${slug}/${entry.chapter}`,
        title: entry.title || `Chapter ${index + 1}`,
        language: "en",
      };
      const number = chapterNumber(entry.title);
      if (number !== null) chapter.number = number;
      return chapter;
    });
    if (!chapters.length) throw new Error("Wuxiaworld title has no free chapters.");
    return chapters;
  }

  async function extractChapters(id) {
    const slug = normalizeSlug(id);
    const cached = chapterListCache.get(slug);
    if (cached && cached.expires > Date.now()) return cached.chapters;
    if (chapterListLoads.has(slug)) return chapterListLoads.get(slug);
    const load = loadChapters(slug);
    chapterListLoads.set(slug, load);
    try {
      const chapters = await load;
      chapterListCache.set(slug, { chapters, expires: Date.now() + SAFETY_TTL_MS });
      while (chapterListCache.size > 8) chapterListCache.delete(chapterListCache.keys().next().value);
      return chapters;
    } finally {
      chapterListLoads.delete(slug);
    }
  }

  // ---- chapter text --------------------------------------------------------

  async function extractText(reference) {
    const { slug, chapter } = chapterReference(reference);
    const page = await readChapterPage(slug, chapter);
    if (!page.judgement.ok) throw new Error(`Wuxiaworld title is unavailable (${page.judgement.reason}).`);
    if (!page.free) throw new Error("Wuxiaworld chapter is locked and is not available without an account.");
    const html = String(value(page.item.content) || "");
    const paragraphs = [...html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map((match) => stripHTML(match[1])).filter(Boolean);
    const text = (paragraphs.length ? paragraphs : [stripHTML(html)]).join("\n\n").trim();
    if (!text) throw new Error("Wuxiaworld chapter text was empty.");
    if (new TextEncoder().encode(text).byteLength > MAX_TEXT_BYTES) throw new Error("Wuxiaworld chapter text exceeds the app size limit.");
    return { title: decodeEntities(page.item.name || "").trim() || chapter, content: text };
  }

  globalThis.SynthetiqModule = { searchResults, extractDetails, extractChapters, extractText, discoveryHome, discoveryFeed };
  globalThis.searchResults = searchResults;
  globalThis.extractDetails = extractDetails;
  globalThis.extractChapters = extractChapters;
  globalThis.extractText = extractText;
  globalThis.discoveryHome = discoveryHome;
  globalThis.discoveryFeed = discoveryFeed;
})();
