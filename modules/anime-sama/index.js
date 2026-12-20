"use strict";

// Anime-Sama (French) - manga / webtoon "Scans" section only. The site's video
// side is not touched. Page images come from the site's own reader endpoint
// (/s2/scans/...); the app owner approved requesting those paths because the
// module only loads the chapters and pages a user opens, one at a time.
(() => {
  const BASE_URL = "https://anime-sama.tv";
  const DEFAULT_HEADERS = {
    Accept: "text/html,application/xhtml+xml,application/json",
    "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.5",
    Referer: `${BASE_URL}/`,
  };
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    Referer: `${BASE_URL}/`,
  };
  const ALLOWED_IMAGE_HOSTS = new Set([
    "anime-sama.tv",
    "cdn.jsdelivr.net",
    "raw.githubusercontent.com",
    "s4.anilist.co",
    "image.tmdb.org",
  ]);
  const PAGE_SIZE = 48;
  // Titles in neither snapshot set are checked live, at most this many per call;
  // the rest stay hidden until a later call has checked them.
  const MAX_LIVE_CHECKS = 6;
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  // One request per second at most, in line with the site's etiquette.
  const MIN_REQUEST_SPACING = 1000;
  const GET_CACHE_TTL = 60_000;
  const VERDICT_TTL = 6 * 60 * 60 * 1000;
  const getCache = new Map();
  const verdicts = new Map();
  let lastRequestAt = 0;
  let filterVerifiedAt = 0;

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

  // Strict RFC 3986: everything outside the unreserved/reserved sets is
  // percent-encoded (the app re-encodes with Swift URL(string:) otherwise).
  function encodeStrict(value) {
    return String(value)
      .replace(/%(?![0-9A-Fa-f]{2})/g, "%25")
      .replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/gu, (character) => encodeURIComponent(character)
        .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`));
  }

  function queryValue(value) {
    return encodeURIComponent(String(value)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  function allowedImage(value) {
    const url = String(value || "").trim();
    const match = url.match(/^https:\/\/([^/?#:]+)(?:[/?#]|$)/i);
    if (!match || !ALLOWED_IMAGE_HOSTS.has(match[1].toLowerCase())) return "";
    return encodeStrict(url);
  }

  async function responseText(response) {
    if (!response) return "";
    if (typeof response.text === "function") {
      const value = await response.text();
      if (typeof value === "string") return value;
    }
    if (typeof response.body === "string") return response.body;
    return "";
  }

  function assertNotChallenge(body) {
    const head = String(body).slice(0, 6000);
    if (
      /<title>\s*(?:Just a moment|Attention Required|Access denied|Checking your browser)/i.test(head)
      || /cf-challenge|challenge-platform|cf-turnstile|id="challenge-form"/i.test(head)
    ) {
      throw new Error("Anime-Sama returned a bot-check page instead of content.");
    }
  }

  async function fetchDirect(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error("Anime-Sama requires the fetchv2 bridge.");
    const cacheKey = `GET ${url}`;
    const cached = options.noCache ? null : getCache.get(cacheKey);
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
          maxBytesHint: options.maxBytesHint || null,
          responseClass: options.json ? "json" : "html",
        });
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        continue;
      }
      const status = Number(response && response.status);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        lastError = new Error(`Anime-Sama request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) {
        throw new Error(`Anime-Sama response was dropped: ${response.dropReason || "size policy"}.`);
      }
      const body = await responseText(response);
      if (!body) {
        lastError = new Error("Anime-Sama returned an empty response.");
        continue;
      }
      assertNotChallenge(body);
      if (!options.noCache) {
        if (getCache.size >= 24) getCache.delete(getCache.keys().next().value);
        getCache.set(cacheKey, { at: Date.now(), body });
      }
      return body;
    }
    throw lastError || new Error("Anime-Sama request failed.");
  }

  function parseJSON(body, what) {
    try {
      return JSON.parse(body);
    } catch (_) {
      throw new Error(`Anime-Sama ${what} was not valid JSON.`);
    }
  }

  // --- identifiers -------------------------------------------------------------
  const SLUG = "[a-z0-9][a-z0-9-]*";
  const READER = "[A-Za-z0-9_-]+\\/[A-Za-z0-9_-]+";

  function normalizedSeriesURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https:\\/\\/(?:www\\.)?anime-sama\\.tv)?\\/catalogue\\/(${SLUG})\\/?(?:[?#].*)?$`, "i"));
    if (match) return `${BASE_URL}/catalogue/${match[1].toLowerCase()}`;
    throw new Error("Invalid Anime-Sama series identifier.");
  }

  function slugOf(href) {
    return href.slice(`${BASE_URL}/catalogue/`.length);
  }

  // Chapter id: <series>/<reader>/?c=<folder number>&o=<reader folder name>
  function chapterID(slug, reader, folder, oeuvre) {
    return `${BASE_URL}/catalogue/${slug}/${reader}/?c=${folder}&o=${queryValue(oeuvre)}`;
  }

  function parseChapterID(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^https:\\/\\/anime-sama\\.tv\\/catalogue\\/(${SLUG})\\/(${READER})\\/\\?c=([0-9]{1,5})&o=([A-Za-z0-9\\-._~%]{1,400})$`));
    if (!match) throw new Error("Invalid Anime-Sama chapter identifier.");
    let oeuvre = "";
    try { oeuvre = decodeURIComponent(match[4]); } catch (_) { throw new Error("Invalid Anime-Sama chapter identifier."); }
    if (!oeuvre.trim() || /[\u0000-\u001f]/.test(oeuvre)) throw new Error("Invalid Anime-Sama chapter identifier.");
    return { slug: match[1], reader: match[2], folder: Number(match[3]), oeuvre, series: `${BASE_URL}/catalogue/${match[1]}` };
  }

  // --- content gate -----------------------------------------------------------
  // Adult / sexualised titles are excluded everywhere:
  //  * listings and search ask the site itself to exclude the blocked genres
  //    (genre_ex[]), and refuse to list anything unless the site's own
  //    pagination echoes those exclusions back (so a server that silently
  //    ignored the filter would not leak);
  //  * details, chapters and images read the genre pills on the title page and
  //    refuse blocked genres, titles with no readable genre, and titles that
  //    carry no manga/webtoon badge.
  // Every step fails closed.
  // The site's catalogue filter accepts any genre pill as a value (not only the
  // names in its filter form), so tags such as Lolicon can be excluded server-side too.
  const EXCLUDED_GENRES = [
    "Ecchi", "Harem", "Harem inversé", "Mature", "Yaoi", "Yuri", "Shôjo-Ai", "Shônen-Ai",
    "Homosexualité", "LGBT+", "Lolicon", "Shotacon", "Hentai", "Erotica", "Smut", "Nudity",
    "Sexual Violence", "Adult Cast",
  ];
  const BLOCKED_PATTERN = /\becchi\b|\bharem\b|\bmature\b|\badult\b|\badulte\b|\byaoi\b|\byuri\b|\bhentai\b|\berotic|\berotique\b|\bsmut\b|\bnsfw\b|\br ?18\b|\bporn|\bsexe?\b|\bsexuel|\blemon\b|\bloli|\bshota|\bshojo ai\b|\bshonen ai\b|\bshoujo ai\b|\bshounen ai\b|\bboys love\b|\bgirls love\b|\bbl\b|\bgl\b|\bhomosexualite\b|\blgbt|\bgay\b|\blesbien|\bjosei ai\b|\bseinen ai\b|\bsexual/;

  function normalizeGenre(value) {
    return stripHTML(value)
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  function isBlockedGenre(value) {
    const name = normalizeGenre(value);
    return !name || BLOCKED_PATTERN.test(name);
  }

  function verdictFor(genres, hasScanBadge, ageMarkers = []) {
    const list = (genres || []).filter(Boolean);
    if (!hasScanBadge) return { ok: false, reason: "it has no manga section" };
    if (ageMarkers.length) return { ok: false, reason: `the site marks it ${ageMarkers[0]}` };
    if (!list.length) return { ok: false, reason: "its genres could not be read" };
    const hit = list.find(isBlockedGenre);
    if (hit) return { ok: false, reason: `it is tagged "${hit}"` };
    return { ok: true, reason: "" };
  }

  // The title page carries the site's own age warning: a red "18+" type badge
  // (class av-badge) and an "Attention" box (class av-encadre) with a notice
  // and a list of flagged content. Any of these, or an age badge of 16+ or
  // more in the badge row, hides the title. Style and script blocks are
  // removed first so only real page markup counts.
  function ageMarkersOf(html) {
    const body = String(html || "")
      .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
      .replace(/<script\b[\s\S]*?<\/script>/gi, " ");
    const markers = [];
    for (const entry of body.matchAll(/<span\b[^>]*class="type-badge([^"]*)"[^>]*>([\s\S]*?)<\/span>/gi)) {
      const label = stripHTML(entry[2]);
      if (/\bav-/.test(entry[1]) || /(?:^|\D)(?:1[5-9]|2[01])\s*\+/.test(label)) markers.push(`"${label || "18+"}"`);
    }
    if (/class="[^"]*\bav-(?:encadre|pastille|texte|raisons|averti)\b/i.test(body)) markers.push("with an age warning");
    return markers;
  }

  function refuse(verdict) {
    return new Error(`Anime-Sama title is not available in this module (adult/mature content is excluded: ${verdict.reason}).`);
  }

  function rememberVerdict(slug, verdict) {
    if (verdicts.size >= 1000) verdicts.delete(verdicts.keys().next().value);
    verdicts.set(slug, { at: Date.now(), verdict });
  }

  function cachedVerdict(slug) {
    const entry = verdicts.get(slug);
    return entry && Date.now() - entry.at < VERDICT_TTL ? entry.verdict : null;
  }

  // Adult-themed searches return nothing (the site's own search would answer
  // them with unrelated titles).
  const ADULT_QUERY = /\b(?:hentai|sex\w*|porn\w*|xxx|nsfw|erotic\w*|erotique\w*|ecchi|yaoi|yuri|smut|lemon|r ?18|18 ?\+?|adult\w*|nude\w*|nu|nudite\w*|loli\w*|shota\w*|bdsm|fetish\w*|fetiche|milf|incest\w*|boobs?|nipples?|orgy|orgie|gore|bl|gl|boys ?love|girls ?love|harem|mature|lesbian\w*|gay|futanari|ahegao|cum|dick|pussy|bondage|rape|viol)\b/;
  function isAdultQuery(query) {
    const text = String(query || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9+]+/g, " ");
    return ADULT_QUERY.test(text);
  }

  // --- parsing ----------------------------------------------------------------
  function parseCards(liste) {
    const html = String(liste || "").replace(/<script\b[\s\S]*?<\/script>/gi, "");
    const items = [];
    const seen = new Set();
    const chunks = html.split(/(?=<div\b[^>]*\bclass="as-carte[ "])/i).filter((part) => /^<div\b[^>]*\bclass="as-carte[ "]/i.test(part));
    for (const chunk of chunks) {
      const open = (chunk.match(/^<div\b[^>]*>/i) || [""])[0];
      const attr = (name) => decodeEntities((open.match(new RegExp(`\\b${name}="([^"]*)"`, "i")) || [])[1] || "");
      const slug = (attr("data-url").match(/^\/catalogue\/([a-z0-9][a-z0-9-]*)\/?$/) || [])[1];
      if (!slug || attr("data-cat") !== "oeuvre" || seen.has(slug)) continue;
      const title = attr("data-nom").trim();
      if (!title) continue;
      const thumb = (chunk.match(/<img\b[^>]*\bsrc="([^"]+)"/i) || [])[1] || "";
      const image = allowedImage(decodeEntities(thumb)) || allowedImage(attr("data-img"));
      seen.add(slug);
      const href = `${BASE_URL}/catalogue/${slug}`;
      items.push({ id: href, href, title, image });
    }
    return items;
  }

  function paginationEchoesFilter(pagination) {
    const nav = String(pagination || "");
    const base = decodeEntities((nav.match(/data-base="([^"]*)"/i) || [])[1] || "");
    if (!base) return null;
    let decoded = base;
    try { decoded = decodeURIComponent(base.replace(/\+/g, " ")); } catch (_) { /* keep raw */ }
    const compact = decoded.replace(/genre_ex\[\d+\]/g, "genre_ex[]");
    return EXCLUDED_GENRES.every((name) => compact.includes(`genre_ex[]=${name}`))
      && /type\[\d*\]=Scans/.test(decoded);
  }

  function listURL(options) {
    const parts = ["type%5B%5D=Scans"];
    for (const genre of EXCLUDED_GENRES) parts.push(`genre_ex%5B%5D=${queryValue(genre)}`);
    if (options.search) parts.push(`search=${queryValue(options.search)}`);
    if (options.sort) parts.push(`tri=${options.sort}`);
    if (options.page > 1) parts.push(`page=${options.page}`);
    return `${BASE_URL}/catalogue/fragment.php?${parts.join("&")}`;
  }

  // Loads a list page. The site's pagination echoes the active filters; when a
  // page has no pagination (a single page of results) a one-time canary list
  // proves the site honours the genre exclusions.
  async function loadList(options) {
    const data = parseJSON(await fetchDirect(listURL(options), { maxBytesHint: 2 * 1024 * 1024, json: true }), "listing");
    if (typeof data.liste !== "string") throw new Error("Anime-Sama listing did not contain a result list.");
    const echoed = paginationEchoesFilter(data.pagination);
    if (echoed === false) throw new Error("Anime-Sama listing did not apply the adult-content exclusion; refusing to list it.");
    if (echoed === null) {
      if (Date.now() - filterVerifiedAt > 30 * 60 * 1000) {
        const canary = parseJSON(await fetchDirect(listURL({ page: 1, sort: "ajout" }), { maxBytesHint: 2 * 1024 * 1024, json: true }), "listing");
        if (paginationEchoesFilter(canary.pagination) !== true) {
          throw new Error("Anime-Sama exclusion filter could not be verified; refusing to list unfiltered titles.");
        }
        filterVerifiedAt = Date.now();
      }
    } else {
      filterVerifiedAt = Date.now();
    }
    const total = Number(data.total);
    const items = parseCards(data.liste);
    if (!Number.isFinite(total)) throw new Error("Anime-Sama listing did not report a result total.");
    if (total > 0 && !items.length) throw new Error("Anime-Sama listing returned no readable titles.");
    return { items, hasMore: options.page * PAGE_SIZE < total };
  }

  function metaParts(html) {
    const meta = (html.match(/<p\b[^>]*class="oe-meta"[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || "";
    return meta.split(/<span\b[^>]*class="oe-point"[^>]*>[\s\S]*?<\/span>/i).map(stripHTML).filter(Boolean);
  }

  function parseDetailsHTML(html, href) {
    const title = stripHTML((html.match(/<h1\b[^>]*id="titreOeuvre"[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || "");
    if (!title) throw new Error("Anime-Sama details did not contain a title.");
    const slug = slugOf(href);

    const poster = (html.match(/<div\b[^>]*class="oe-affiche"[^>]*>\s*<img\b[^>]*\bsrc="([^"]+)"/i) || [])[1] || "";
    const og = (html.match(/property="og:image"\s+content="([^"]+)"/i) || [])[1] || "";
    const image = allowedImage(decodeEntities(poster)) || allowedImage(decodeEntities(og))
      || `https://cdn.jsdelivr.net/gh/Anime-Sama/IMG@img/contenu/thumb/${slug}.webp`;

    const description = stripHTML((html.match(/<p\b[^>]*id="synopsisText"[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || "");
    const genresBlock = (html.match(/<div\b[^>]*class="oe-genres"[^>]*>([\s\S]*?)<\/div>/i) || [])[1] || "";
    const genres = Array.from(genresBlock.matchAll(/<a\b[^>]*class="genre-pill"[^>]*>([\s\S]*?)<\/a>/gi))
      .map((entry) => stripHTML(entry[1]))
      .filter(Boolean);

    const badges = Array.from(html.matchAll(/<span\b[^>]*class="type-badge([^"]*)"[^>]*>([\s\S]*?)<\/span>/gi))
      .map((entry) => normalizeGenre(entry[2]));
    const hasScanBadge = badges.includes("scans") || badges.includes("webtoon");
    const ageMarkers = ageMarkersOf(html);

    const authorsMatch = html.match(/<dt>\s*Auteurs?\s*<\/dt>\s*<dd>([\s\S]*?)<\/dd>/i);
    const authors = authorsMatch
      ? stripHTML(authorsMatch[1]).split(/\s*,\s*/).map((name) => name.trim()).filter(Boolean)
      : [];
    const parts = metaParts(html);
    const status = (parts.find((part) => /^(?:en cours|termin[eé]e?|en pause|abandonn[eé]e?|annul[eé]e?)$/i.test(part))
      || (html.match(/<dt>\s*Statut\s*<\/dt>\s*<dd>([\s\S]*?)<\/dd>/i) || [])[1] || "Inconnu");
    const alternate = stripHTML((html.match(/<p\b[^>]*id="titreAlter"[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || "");

    return {
      id: href,
      href,
      url: href,
      title,
      alternateTitles: alternate ? alternate.split(/\s*,\s*/).filter(Boolean) : [],
      description,
      image,
      authors,
      author: authors.join(", "),
      genres,
      status: stripHTML(status),
      type: parts.find((part) => /^(?:manga|manhwa|manhua|webtoon|webcomic|comics?|one-?shot)/i.test(part)) || "",
      year: (parts.find((part) => /^\d{4}$/.test(part))) || "",
      hasScanBadge,
      ageMarkers,
    };
  }

  // Reader links: panneauScan("<name>", "<reader>") calls outside comments.
  function parseReaders(html) {
    const source = String(html || "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^[ \t]*\/\/.*$/gm, "");
    const readers = [];
    const seen = new Set();
    for (const entry of source.matchAll(/\bpanneauScan\(\s*"([^"\\]*)"\s*,\s*"([^"\\]*)"\s*\)/g)) {
      const path = entry[2].replace(/^\/+|\/+$/g, "");
      if (!new RegExp(`^${READER}$`).test(path) || seen.has(path)) continue;
      seen.add(path);
      readers.push({ name: decodeEntities(entry[1]), path });
    }
    return readers;
  }

  // Prefers the French (vf) reader, then the first one the site lists.
  function pickReader(readers) {
    return readers.find((reader) => /\/vf$/i.test(reader.path)) || readers[0] || null;
  }

  // The reader page names the image folder (its title) and may carry a custom
  // chapter-name list (resetListe/creerListe/newSP/newSPF/finirListe calls).
  function parseReaderPage(html) {
    const raw = (html.match(/<h1\b[^>]*id="titreOeuvre"[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || "";
    // The site reads the title with innerHTML: quotes are plain, &amp; stays.
    const oeuvre = raw
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_, decimal) => String.fromCodePoint(parseInt(decimal, 10)))
      .replace(/&(?:quot|apos);/gi, (m) => (/quot/i.test(m) ? '"' : "'"))
      .replace(/<[^>]+>/g, "");
    // Not trimmed: the folder name keeps a trailing space on some titles.
    if (!oeuvre.trim()) throw new Error("Anime-Sama reader page did not name its image folder.");
    const source = html.replace(/<!--[\s\S]*?-->/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "");
    const steps = [];
    for (const call of source.matchAll(/\b(resetListe|creerListe|newSPF|newSP|finirListe)\(\s*([^)]*?)\s*\)/g)) {
      const args = call[2];
      if (call[1] === "resetListe" && args === "") steps.push({ op: "reset" });
      else if (call[1] === "creerListe" && /^\d+\s*,\s*\d+$/.test(args)) {
        const [from, to] = args.split(",").map(Number);
        steps.push({ op: "range", from, to });
      } else if (call[1] === "finirListe" && /^\d+$/.test(args)) steps.push({ op: "finish", from: Number(args) });
      else if ((call[1] === "newSP" || call[1] === "newSPF") && /^(?:"[^"\\]*"|'[^'\\]*'|\d+(?:\.\d+)?)$/.test(args)) {
        steps.push({ op: call[1] === "newSP" ? "special" : "label", value: args.replace(/^["']|["']$/g, "") });
      }
    }
    return { oeuvre, steps };
  }

  // Mirrors the site's list builder. Option i (0-based) shows the images in
  // folder i + 1, so the list is [{ folder, title }] for folders that exist.
  function buildChapterList(steps, counts) {
    const numbers = Object.keys(counts).map((key) => parseInt(key, 10) || 0);
    const size = numbers.reduce((max, n) => Math.max(max, n), 0);
    let names = [];
    if (!steps.length) {
      for (let i = 1; i <= size; i += 1) names.push(`Chapitre ${i}`);
    } else {
      let delayed = 0;
      for (const step of steps) {
        if (step.op === "reset") names = [];
        else if (step.op === "range") for (let i = step.from; i <= step.to; i += 1) names.push(`Chapitre ${i}`);
        else if (step.op === "special") { names.push(`Chapitre ${step.value}`); delayed += 1; }
        else if (step.op === "label") { names.push(step.value); delayed += 1; }
        else if (step.op === "finish") for (let i = step.from; i <= size - delayed; i += 1) names.push(`Chapitre ${i}`);
      }
    }
    const chapters = [];
    names.forEach((title, index) => {
      const folder = index + 1;
      if (counts[folder] > 0) chapters.push({ folder, title, pages: Number(counts[folder]) });
    });
    return chapters;
  }

  function chapterNumber(title) {
    const match = String(title || "").match(/([0-9]+(?:\.[0-9]+)?)/);
    return match ? Number(match[1]) : null;
  }

  async function loadCounts(oeuvre) {
    const url = `${BASE_URL}/s2/scans/get_nb_chap_et_img.php?oeuvre=${queryValue(oeuvre)}`;
    const data = parseJSON(await fetchDirect(url, { maxBytesHint: 1024 * 1024, json: true }), "chapter list");
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Anime-Sama chapter list had an unexpected shape.");
    if (typeof data.error === "string") throw new Error(`Anime-Sama has no chapters for this title (${data.error.slice(0, 80)}).`);
    const counts = {};
    for (const [key, value] of Object.entries(data)) {
      if (/^\d+$/.test(key) && Number.isInteger(Number(value)) && Number(value) > 0 && Number(value) <= 2000) counts[Number(key)] = Number(value);
    }
    return counts;
  }

  // Reads a reader page of the checked title and returns the image folder
  // names it vouches for. The page must link back to the title, so a folder
  // name can only come from the reader that belongs to the checked title.
  async function readReaderPage(slug, readerPath) {
    const html = await fetchDirect(`${BASE_URL}/catalogue/${slug}/${readerPath}/`, { maxBytesHint: 3 * 1024 * 1024 });
    if (!new RegExp(`href="(?:https://anime-sama\\.tv)?/catalogue/${slug}/?"`).test(html)) {
      throw new Error("Anime-Sama reader page does not belong to the requested title.");
    }
    const parsed = parseReaderPage(html);
    const oeuvres = [...new Set([parsed.oeuvre, decodeEntities(parsed.oeuvre), parsed.oeuvre.trim(), decodeEntities(parsed.oeuvre).trim()])];
    return { ...parsed, oeuvres };
  }

  // Reads the title page, caches the verdict, and returns the parsed page.
  async function loadTitle(href) {
    const html = await fetchDirect(href, { maxBytesHint: 3 * 1024 * 1024 });
    const details = parseDetailsHTML(html, href);
    const verdict = verdictFor(details.genres, details.hasScanBadge, details.ageMarkers);
    rememberVerdict(slugOf(href), verdict);
    return { html, details, verdict };
  }

  // SNAPSHOT-BEGIN
  // Reviewed 2026-12-20 against the live title pages (1038 clean, 24 hidden of 1062 Scans titles).
  const SNAPSHOT = { reviewed: "2026-12-20", clean: "07-ghost 100-jours-avant-ta-mort 20th-century-boys 66666-years-advent-of-the-dark-mage 99-reinforced-wood-stick a-barbarian-from-the-medieval-era a-barbarian-was-admitted-to-the-academy a-barbarians-adventure-in-a-fantasy-world a-blade-at-a-time a-dragon-lives-in-kunlun a-dragonslayers-peerless-regression a-druids-healing-days a-handbook-for-villainesses a-mercenarys-rebirth-among-nobles a-modern-man-who-transmigrated-into-the-murim-world a-mountain-of-corpses-a-sea-of-blood a-regressors-tale-of-cultivation a-returners-magic-should-be-special a-second-life-to-reverse-the-kings a-sense-of-amusement a-sign-of-affection a-silent-voice a-star-reborn-the-queens-return a-transmigrators-privilege a-wimps-strategy-guide-to-conquer-the-tower absolute-dominion absolute-necromancer absolute-regression absolute-sword-sense academys-genius-swordmaster ace-of-diamond after-rebirth-i-used-mirror-reversal-for-vengeance after-severing-our-ties-all-my-summons-became-dark-creatures after-the-moonlight-falls after-the-school-belle-dumped-me-i-became-a-martial-arts-god ahiru-no-sora akame-ga-kill akane-banashi akatsuki-no-yona alice-in-borderland alice-in-borderland-retry all-my-alter-egos-are-tycoons all-out all-you-need-is-kill amour-sucre analog-drop angel-beats angel-voice anti-gods-dragon-system ao-ashi ao-haru-ride apocalypse-sword-god-return-of-the-strongest-awakened apocalyptic-thief apotheosis apres-la-pluie arcane-sniper archmage-streamer archmage-transcending-through-regression area-d aristocrats-revenge artifact-devouring-player asadora ascension ash-the-gray ashita-no-joe assassination-classroom astral-pet-store astro-royale awakening-the-purple-thunder-at-the-beginning ayashimon bad-born-blood bad-ending-maker bakuman ballroom-e-youkoso barbarian-quest basic-attacks-infinitely-stack-health batard batman battle-through-the-heavens be-blues beast-evolution became-the-rebel-of-the-necromancer-family beck becoming-the-cheon-clans-mad-dog becoming-the-monarch becoming-the-swordmaster-of-the-sichuan-tang-clan beelzebub berserk-of-gluttony billy-bat black-butler black-clover black-lagoon black-summoner black-torch blade-of-retribution blade-of-the-discarded blade-of-wrath bleach blinded-by-the-setting-sun blood-system bloodhounds-regression-instinct bloom-into-you blue-box blue-exorcist blue-flag blue-giant blue-lock blue-period blue-wolves bocchi-the-rock boku-no-kokoro-no-yabai-yatsu bones boruto boss-in-school bouncer boundless-necromancer bucket-list-of-the-dead bungou-stray-dogs burn-the-witch captain-tsubasa catastrophic-necromancer catastrophic-priest cats-eye centuria change-moi cheeky-love chi-no-yume child-of-the-sheath childhood-friend-of-the-zenith children-of-the-rune choujin-x chronicle-of-runes chronicles-of-heavenly-demon chronicles-of-the-demon-faction chronicles-of-the-demon-slaying-cultivator chronicles-of-the-lazy-sovereign chrono-labyrinth cigarette-and-cherry city-hall civil-servant-hunters-s-class-resignation-log class-s-hunter-doesnt-want-to-be-a-villain-princess classroom-of-the-elite clevatess clover code-adam code-breaker colorist conquering-the-world-with-a-single-punch contract-killer-enrollment copycat copying-skills-with-affinity corpse-knight-gunther criminelles-fiancailles crimson-heart-wanderer crimson-wolf crimson-yaksha ctrl-alt-resign d-gray-man dai-dark damn-necromancer dandadan dao-of-the-bizarre-immortal dark-mortal darwins-game darwins-incident datenshi-koumori-kun-no-junai daywalker dead-dead-demons-dededededestruction death-note death-penalty defense-breaker defiance-of-the-fall definition-of-a-villain demon-evolution demon-slayer demonic-beast-hunter-survival-guide denjin-n detective-conan devil-returns-to-school-days devil-summoner-i-am-the-abyss-lord devils-advocate-judge-of-hell devils-line disobey-the-duke-if-you-dare doctors-rebirth dolly-kill-kill dont-pick-up-the-trash-you-threw-away dont-tell-me-you-think-cultivating-immortality-is-difficult doom-breaker dorohedoro dororo dr-stone dragon-ball dragon-ball-super dragon-ball-z drcl-midnight-children drug-eating-genius-mage duke-pendragon dukedoms-legendary-prodigy dungeon-architect dungeon-defense dungeon-house dungeon-meshi dungeon-odyssey dungeon-reset dungeons-artifacts echoes-of-the-reverse-planet eleceed embers emperor-of-solo-play ending-maker enigmatica entomologist-in-sichuan-tang-clan erased escape-room estio eternally-regressing-knight evangelines-sword evangelion even-the-demon-king-one-step-at-a-time everlasting-god-of-sword everyone-loves-her evil-heroes evolution-begins-with-a-big-tree ex-love-review existence eyeshield-21 f-class-destiny-hunter feasting-lord-in-another-world fff-class-trashero fight-class-3 fight-delivery fighting-monsters-with-monsters fire-force fog-land fool-night forging-an-industrial-empire-in-a-magical-world four-knights-of-the-apocalypse frieren frozen-warrior full-time-awakening full-time-hunter-i-hunt-the-world fullmetal-alchemist fullmetal-alchemist-brotherhood futari-bus gachi-koi-maou-sama gachiakuta gagacha gamaran gamaran-le-tournoi-ultime genius-archers-streaming genius-blacksmiths-game genius-healers-regression genius-martial-arts-trainer genius-of-the-unique-lineage genius-prismatic-mage ghost-fixers gintama global-awakening-the-synthesis-master-starts-with-an-undead-army global-beast-tamer global-class-awakening-im-invincible-as-the-shadow-monarch goblin-corporation god-game god-level-assassin-im-the-shadow god-of-blackfield god-of-killers gokurakugai golden-kamui goodbye-eri goodnight-world gosu got-a-gallery-in-the-wild got-dropped-into-a-ghost-story-still-gotta-work gunnm haikyuu haimiya-senpai-wa-kowakute-kawaii hajime-no-ippo half-blood hand-jumper happiness hardcore-leveling-warrior hashtag-my-first-love healing-agency heavenly-demon-cultivation-simulation heavenly-demon-instructor heavenly-grand-archive-s-young-master heavenly-inquisition-sword hectopascal hells-paradise hellsing helmut-the-forsaken-child her-summon hero-killer hero-organization hero-skill-achats-en-ligne hero-ticket hero-x-demon-queen heros-fragile hiding-a-logistics-center-in-the-apocalypse hiding-out-in-an-apocalypse higanjima high-martial-world high-school-conquest-war-against-the-bullies hikaru-no-go hinomaru-zumou hoarding-in-hell honey-lemon-soda horimiya houseki-no-kuni how-to-hide-the-emperors-child how-to-live-as-a-bootleg-healer how-to-live-as-a-villain how-to-live-as-the-vampire-lord how-to-survive-as-the-devils-daughter hunter-x-hunter hwarims-divine-brush i-am-the-strongest-awakeners i-became-a-god-by-devouring-souls-at-the-crematorium i-became-a-married-man-in-another-world i-became-a-munchkin-skill-thief i-became-a-part-time-employee-for-gods i-became-a-renowned-familys-sword-prodigy i-became-an-evolving-space-monster i-became-the-berserker-of-the-world-i-created i-became-the-first-prince i-became-the-genius-bastard-of-a-noble-dark-clan i-became-the-king-by-scavenging i-became-the-male-leads-adopted-daugther i-became-the-male-leads-female-friend i-became-the-successor-of-the-martial-god i-became-the-tyrant-of-a-defense-game i-contracted-myself i-got-the-weakest-class-but-i-rule-the-calamity i-grow-stronger-by-eating i-just-want-to-play-games-quietly i-kidnapped-the-tang-clans-lady i-level-up-by-absorbing-everything i-love-you-so-i-kill-you i-made-friends-with-the-second-prettiest-girl-in-my-class i-married-the-dragon-i-killed i-obtained-a-mythic-item i-only-see-you i-owe-billions-in-debt-so-i-was-forced-to-work-for-an-evil-god i-picked-up-a-grimoire-and-became-a-wizard i-really-dont-want-to-learn-forbidden-spells i-reincarnated-as-an-sssranked-goblin i-returned-as-an-fff-class-witch-doctor i-shall-seal-the-heavens i-started-with-the-mythical-talent-killing-gods-with-one-sword i-was-mistaken-as-a-monstrous-genius i-was-more-overpowered-than-the-hero-so-i-hid-my-power i-will-raise-this-family-to-greatness i-will-rewrite-the-dead-end-novel ice-lord ichi-the-witch ikigami ikoku-nikki ill-be-the-matriarch-in-this-life ill-retire-after-saving-the-world im-an-evil-god im-an-ex-class-hunter im-going-to-destroy-this-country im-not-that-kind-of-talent im-not-the-overlord im-only-a-stepmother-but-my-daughter-is-just-so-cute im-quitting-everything-and-selling-cola im-standing-on-a-million-lives im-the-dying-emperors-doctor im-the-grim-reaper im-the-max-level-newbie im-the-only-one-with-genius-dna immortal-vagabond immortals-way-of-life impure-blood-regression in-the-night-consumed-by-blades-i-walk infinite-affixes-magician infinite-decryption-the-strongest-level-0 infinite-evolution-starting-from-zero infinite-mage infinite-titles initial-d initializing-the-sect-system insanely-talented-player inuyashiki invicible invincible-mumu is-it-bad-that-the-main-characters-a-roleplayer isshou-senkin je-suis-un-assassin-et-je-surpasse-le-heros jirai-te-voir-dans-ma-prochaine-vie jojos-bizarre-adventure joseon-yaksha jour-apres-jour jujutsu-kaisen jungle-juice junji-ito-collection juvenile-law kage-no-reikon kagura-bachi kaguya-sama-love-is-war kaichou-wa-maid-sama kaiju-n8 kalli-the-champion kamen-byoutou kami-no-kaishou kamisama-no-inai-nichiyoubi kanojo-ga-koushaku-tei-ni-itta-riyuu kaoru-hana-wa-rin-to-saku kara-no-kioku karakai-jouzu-no-takagi-san kariel-the-warrior karyuudo-no-kakusei katekyo-hitman-reborn kawaii-dake-janai-shikimori-san kemono-jihen ken-le-survivant kengan-ashura kengan-omega kenshin-le-vagabond ki-et-hi kill-the-dragon kill-the-hero killer-peter killing-guard killing-killer killing-lawyer killstagram kim-oh-jin-and-the-strange-beasts kimi-ni-todoke kindergarten-wars king-of-the-octagon king-of-violence kingdom kings-game kobayashis-dragon-maid koi-to-yobu-ni-wa-sasayaka-desu-ga komi-cant-communicate kono-oto-tomare koroshi-ai kowloon-generic-romance kubo-wont-let-me-be-invisible kuchi-ga-saketemo-kimi-ni-wa kumo-desu-ga-nani-ka kuroko-no-basket l-atelier-des-sorciers l-ere-des-surhommes l-expert-de-la-tour-tutoriel l-imperatrice-remariee la-duchesse-dechue la-jacinthe-violette la-nuit-des-demons lady-oscar lag last-game latna-saga-survival-of-a-sword-king le-bateau-de-thesee le-garcon-da-cote le-prix-du-reste-de-ma-vie lecteur-omniscient legend-of-the-low-level-martial-artist legend-of-the-northern-blade legend-of-the-reincarnated-demon-god legendary-youngest-son-of-the-marquis-house les-carnets-de-lapothicaire les-fleurs-du-mal les-intrigues-dune-borgia les-liens-du-sang les-memoires-de-vanitas les-peches-capitaux-de-la-famille-ichinose lets-play level-1-player level-999-goblin level-up-with-skills leveling-up-by-only-eating leveling-up-reshaping-the-world leveling-up-with-a-sword leveling-with-the-gods leviathan liar-game lightning-degree lili-men limit-breaker limit-breaking-genius-mage little-hands logging-10000-years-into-the-future logging-out-is-too-hard look-back lookism lord-of-mysteries lovely-complex loving-yamada-at-lv999 lumine lunolita lv-99-princess-of-black-flame lycee-post-mortem mad made-in-abyss maghreb magi-the-labyrinth-of-magic magic-academy-survival-guide magic-academys-genius-blinker magic-emperor magical-realm-shopkeeper majo-to-yajuu man-of-the-aftermath manager-kim march-comes-in-like-a-lion marchen-crown marry-my-husband martial-streamer mashle masked-noise master-keaton maxed-out-leveling maybe-meant-to-be medalist mercenary-enrollment mermaid-melody-pichi-pichi-pitch mightiest-melee-magician mission-yozakura-family mo-dao-zu-shi mob-psycho-100 mon-anti-fan mon-plus-grand-secret monogatari-no-kuromaku-ni-tensei-shite monster monster-eater monster-streaming-star mookhyang-dark-lady moriarty mort-imminente mount-hua-sects-genius-phantom-swordsman murim-login murim-psychopath murims-debt-king my-best-friend-is-an-eldritch-horror my-bias-gets-on-the-last-train my-body-has-been-possessed-by-someone my-dad-is-too-strong my-daughter-is-the-final-boss my-disciples-are-all-big-villains my-exclusive-tower-guide my-girlfriend-returned-as-a-dragon my-hero-academia my-hero-academia-vigilantes my-lovely-bodyguard my-possession-became-a-ghost-story my-school-life-pretending-to-be-a-worthless-person my-simulated-path-to-immortality my-wife-is-from-a-thousand-years-ago my-wife-waited-in-the-wheat-fields myst-might-mayhem nan-yak nanba-mg5 nano-machine naruto naruto-gaiden-la-spirale-au-coeur-du-tourbillon nation-class-dungeon-architect necromancer-becoming-a-god-starting-with-skeleton-clone necromancers-evolutionary-traits night-of-the-soulless-heathens nightmare-realm-summoner nine-peaks ninja-royale-the-strongest-ninja-across-time nisekoi noble-lady-reformation-guide noblesse noragami obsessive-series ombres-et-lumieres on-my-way-to-see-my-mom one-day-i-became-a-hatchling one-piece one-punch-man online-game-god-tier-knight operation-true-love orb-on-the-movements-of-the-earth ordeal orient oshi-no-ko others-level-up-i-cultivate otona-taisen our-guild-s-idol ouran-high-school-host-club out overgeared oversummoned-overpowered-and-over-it owari-no-seraph pandora-hearts parasite part-time-grim-reaper past-life-returner path-of-the-shaman peerless-dad pere-et-fille permanently-one-hp-yet-im-still-invincible pick-me-up pigpen player player-who-returned-10-000-years-later playing-the-perfect-fox-eyed-villain please-cooperate-in-the-execution-of-s-class-official-duties please-give-me-the-pacifier pluto poison-city poison-dragon-the-legend-of-an-asura prisonnier-riku psyren punk-gun quest-supremacy radiant ragna-crimson rainbow raising-villains-the-right-way rankers-return real reality-quest reaper-of-the-drifting-moon rebirth-in-the-end-times-i-reached-the-top-by-opening-boxes rebirth-of-the-divine-demon rebirth-of-the-thief-who-roamed-the-world reborn-as-the-enemy-prince reborn-on-the-demonic-cult-battlefield reborn-ranker-gravity-user reborn-rich record-of-lodoss-war red-raven red-shirt reformation-of-the-deadbeat-noble regressed-genius-creates-mythic-items regressing-as-the-reincarnated-bastard-of-the-sword-clan regressing-with-the-kings-power regression-of-the-yong-clan-heir reincarnated-as-a-cyberpunk-swordsman reincarnated-as-a-genius-prodigy-of-a-prestigious-family reincarnated-as-a-legendary-grimoire reincarnated-as-a-sword reincarnated-as-the-youngest-son-of-a-demon-swordsman-family reincarnated-escort-warrior reincarnated-into-a-cursed-game reincarnated-with-divine-titles reincarnation-of-a-martial-prodigy reincarnation-of-the-fist-king reincarnation-of-the-murim-clans-former-ranker reincarnation-of-the-strongest-sword-god reincarnation-of-the-veteran-soldier reincarnator reincarnators-stream relife-player remplacement-de-fortune renai-daikou rendez-vous-au-crepuscule return-from-the-abyss return-of-the-8th-class-magician return-of-the-apocalypse-class-death-knight return-of-the-broken-constellation return-of-the-devourer return-of-the-female-knight return-of-the-first-patriarch return-of-the-frozen-player return-of-the-genius-player return-of-the-legendary-ranker return-of-the-legendary-spear-knight return-of-the-mad-demon return-of-the-sss-class-demon-lord return-of-the-sss-class-ranker return-of-the-sword-godrank-civil-servant return-to-player returned-from-hell reverend-insanity rise-of-the-devourer rise-of-the-dragon-overlord rise-of-the-limitless-necromancer rise-of-the-mushroom-king road-to-mastery romio-vs-juliet ron-kamonohashi-deranged-detective roshidere royal-marriage ruri-dragon s-class-hunter-heals-with-monsters sailor-moon saint-seiya sakamoto-days sand-land sand-mage-of-the-burnt-desert sanda sangs-et-papillons sasuke-retsuden savior-of-divine-blood seasons-of-blossom second-life-ranker sentai-daishikkaku seoul-station-necromancer sergeants-dragon shadow-slave shangri-la-frontier shards-of-a-broken-glass-slipper she-wasnt-a-guy shepherd-wizard shes-likely-aiming-for-my-older-brother shingeki-no-kyojin shirayuki-aux-cheveux-rouges shy sichuans-supreme-king silent-witch sk8rs skeleton-soldier skip-to-loafer slam-dunk slave-b sleeping-ranker solo-ex-rank-summoner solo-farming-in-the-tower solo-leveling solo-login solo-necromancy solo-resurrection solo-spell-caster solo-swordmaster soul-eater special-civil-servant spy-x-family sss-class-gacha-hunter sss-class-revival-hunter sss-grade-saint-knight standard-of-reincarnation star-embracing-swordmaster star-instructor-master-baek star-martial-god-technique start-by-signing-in-and-obtaining-the-ancient-divine-body starting-with-13-hidden-traits steel-eating-player study-group subscribing-to-the-transcendents-channel subzero summoner-of-calamity super-evolution survival-supremacy surviving-an-rpg-maker-horror-game surviving-as-a-fourth-class-extra-in-a-ruined-world surviving-as-a-genius-on-borrowed-time surviving-the-game-as-a-barbarian surviving-the-northern-front sweet-home2 sword-devouring-swordmaster sword-gods-livestream swordmasters-youngest-son takopis-original-sin talent-swallowing-magician tamons-b-side tenbou-daikaku tengoku-daimakyou tensei-shitara-slime-datta-ken terra-formars terror-man teto-x-egen the-100-000x-exp-transcendent-hunter the-18-year-old-demon-king the-31st-piece-turns-the-tables the-3rd-prince-of-the-fallen-kingdom-returns the-absolutes-modern-life the-academy-freshman-is-the-hidden-disciple-of-a-legendary-school the-academy-visionary the-academys-undercover-professor the-apocalypse-needs-a-pro the-archmages-restaurant the-avenging-assassin-doll the-bat-knight-dan the-beginning-after-the-end the-blind-avenger-with-a-divine-eye the-blooming-violet-in-the-back-garden the-bone-uncle the-breaker the-bugle-call the-bully-in-charge the-butcher-blade-that-pierces-all-realms the-chaotic-guard-captain-in-a-fantasy-world the-cold-blooded-warrior the-condemned-villainess-goes-back-in-time-and-aims-to-become-the-ultimate-villain the-constellation-that-returned-from-hell the-constellations-are-my-disciples the-counts-secret-maid the-counts-youngest-son-is-a-player the-crazy-villain-regains-his-sanity the-dark-mages-return-to-enlistment the-dark-swordsman-returns the-dawn-that-twists-your-neck the-delinquent-and-the-gangster-heiress the-demon-god the-demon-king-overrun-by-heroes the-demon-kings-friend the-demonic-cult-instructor-returns the-descent-of-the-demonic-master the-despised-dark-mage-lives-again the-detective-agency-for-regretful-male-leads-is-open-for-business the-divine-demons-grand-ascension the-druid-of-seoul-station the-dungeon-painter the-elusive-samurai the-evil-ring the-executioner the-fantasie-of-a-stepmother the-flower-with-a-sword the-forgotten-field the-former-supreme the-game-architect-of-the-abyss the-gamer the-genius-assassin-who-takes-it-all the-genius-hero-enrolls-again the-genius-knight-of-a-fallen-race the-genius-mage-who-uses-his-fists the-girl-from-random-chatting the-girl-i-like-forgot-her-glasses the-god-of-high-school the-golden-experience-point the-gourmet-gamer the-grand-duke-of-the-norths-crazy-son-in-law the-grand-dukes-is-a-martial-artist the-great-mage-returns-after-4000-years the-greatest-estate-developer the-healer-is-way-too-strong the-heavenly-demon-apocalypse the-heavenly-demon-cant-live-a-normal-life the-heavenly-demon-wants-a-quiet-life the-heavenly-demon-wrecks-the-tower the-heavenly-demons-otherworld-livestream the-heir-of-mythological-heroes the-hero-became-the-dukes-eldest-son the-hero-cannot-rest the-hero-returns the-hero-returns-as-a-support-mage the-heroic-legend-of-arslan the-heros-ballad the-heros-millionth-regression the-house-without-time the-howling-plague the-hunter-lives-in-a-rented-apartment the-illegitimate-who-devours-weapons the-immortal-genius-spearman the-indomitable-martial-king the-king-of-beasts the-kingdoms-of-ruin the-kings-of-insects the-knight-king-who-returned-with-a-god the-knight-of-embers the-last-adventurer the-laws-of-cultivation the-lazy-swordsman-becomes-the-champion the-legendary-hero-is-an-academy-honors-student the-legendary-mechanic the-lord-of-the-wheel-of-destiny the-lord-who-levels-up-by-absorbing-powers the-lords-coins-arent-decreasing the-mad-dog the-mad-dog-of-the-dukes-estate the-mafia-nanny the-magic-tower-problematic-child the-male-leads-nephew-likes-me-so-much the-margraves-worthless-mage the-marshal-king the-martial-genius-who-remembers-everything the-martial-god-who-regressed-to-level-2 the-max-level-hero-has-returned the-max-level-players-100th-regression the-max-level-returner the-mighty-teacher-is-a-roleplayer the-nebulas-civilization the-necromancer-familys-young-heir the-necromancer-of-a-renowned-sword-family the-new-gate the-newbie-civil-servant-hunts-villains-before-going-home the-newbie-is-too-strong the-novels-extra the-perks-of-being-a-villainess the-player-hides-his-past the-player-of-the-fallen-family the-player-purge-when-the-world-becomes-a-game the-player-that-cant-level-up the-possessed-prodigy-actor the-postman-of-the-apocalypse the-priest-of-corruption the-promised-neverland the-protection-of-lariensa-gelinus the-ramparts-of-ice the-rankers-guide-to-live-an-ordinary-life the-rebel-of-the-tyrant-noble-family the-rebellious-apostle-of-the-harvest-goddess the-reborn-sales-champions-guide-to-cheating-at-work the-regressed-extra-becomes-a-genius the-regressed-mage-uses-cheat-skills the-regressed-mercenarys-machinations the-regressed-son-of-a-duke-is-an-assassin the-regressed-sword-saints-magic-theory the-regressor-and-the-blind-saintess the-regressor-makes-everything the-regressor-of-the-fallen-family the-reincarnated-assassin-is-a-genius-swordsman the-reincarnated-avenger the-resurrection-boy the-return-of-namgungs-granddaughter the-return-of-the-back-alley-sorcerer the-return-of-the-disaster-class-hero the-return-of-the-genius-sword-saint the-return-of-the-mythical-archmage the-return-of-the-unrivaled-genius-ranker the-returned-c-rank-tank-wont-die the-returnees-hidden-strategy-stream the-returns-of-the-mount-hua-sect the-rising-of-the-shield-hero the-ruined-world-was-mistaken-for-a-game the-ruler-of-darkness the-runway the-s-class-butler the-s-classes-that-i-raised the-saint-levels-up-through-necromancy the-seventh-prince-wants-to-bail the-strong-man-from-the-mental-hospital the-strongest-assassin-gets-transferred-to-another-world-with-his-whole-class the-strongest-god-king the-summer-hikaru-died the-support-ate-it-all the-supreme-demon-swordmaster the-supreme-poison-demon-becomes-a-pharma-chairman the-sword-emperor-reincarnated-into-a-swordmaster-clan the-sword-emperors-rise-of-namgung the-sword-god-from-a-fallen-world the-sword-master-who-travels-through-time the-sword-saint-reincarnated-into-a-noble-mage-family the-tale-of-the-skeleton-messenger the-terminally-ill-young-master-of-the-baek-clan the-three-genius-siblings-of-wudang the-tutorial-is-too-hard the-tyrants-thirteen-returns the-ultimate-of-all-ages the-ultimate-shut-in the-unbeatable-dungeons-lazy-boss-monster the-underworld-transcendent-is-unrivaled-at-the-school the-unlimited-bacteriomancer the-unparalleled-hidden-rank-equipment the-villainess-is-a-marionette the-wandering-knights-survival-manual the-warrior-returns the-wind-mage the-world-after-the-fall the-yakuzas-guide-to-babysitting the-youngest-son-of-the-eunhae-merchant-group there-are-no-bad-warriors-in-the-world third-rate-martial-family-becomes-the-best-under-heaven this-manhwa-ends-when-i-confess time-shadows to-hell-with-being-heir-im-going-to-heal to-hell-with-the-status-window toilet-bound-hanako-kun tokyo-ghoul tokyo-revengers tomb-raider-king tomodachi-game tonikaku-kawaii top-tier-providence toriko tougen-anki tower-of-god trait-hoarder transcendence-due-to-a-system-error transcending-the-future-with-space-time-magic transcension-academy transmigrating-to-the-otherworld-once-more trash-of-the-counts-family true-beauty true-education truth-mask tsubasa-chronicle tsue-to-tsurugi-no-wistoria twin-star-exorcists tyrant-of-the-otherworld-prison uchikomi-lesprit-du-judo ultimate-exorcist-kiyoshi un-jour-a-seoul undead-san-no-bukiyou-na-seishun undead-unluck under-doctor under-the-oak-tree unlimited-level-up-with-my-immortality-skill unnamed-memory unordinary uruwashi-no-yoi-no-tsuki usogui uzumaki valhalla-saga valkyrie-apocalypse vampire-knight vanta-black veteran-of-the-apocalypse villain-to-kill villain-unrivaled vinland-saga viral-hit virus-king wandance war-god-system-im-counting-on-you war-of-corpses war-of-extinction weapon-creator welcome-to-demon-school-iruma-kun what-a-bountiful-harvest-demon-lord white-blood why-i-quit-being-the-demon-king wild-ranker wild-strawberry wind-breaker wind-breaker-manga winner-takes-all witch-watch witchcraft-works witchriv world-saving-is-a-skill world-trigger worlds-strongest-survivor worlds-strongest-troll worn-and-torn-newbie worthless-regression wotaku-ni-koi-wa-muzukashii wrecker-driver x-and-ash yakuza-reincarnation yofukashi-no-uta yomi-no-tsugai yomotsu-hegui-shisha-no-kuni-no-kajitsu yoru-ni-naru-to-boku-wa young-lady-is-a-royal-chef youngest-son-of-the-renowned-magic-clan your-name your-talent-is-mine yuyu-hakusho zero-game zombie-papa zombie-revelation-82-08 zomgan", hidden: "banana-fish battle-royale berserk bonne-nuit-punpun chainsaw-man claymore firefly-wedding gangsta goblin-slayer high-society homunculus i-am-a-hero juujika-no-rokunin lhabitant-de-linfini marriage-of-convenience mother-parasite nana tears-on-a-withered-flower the-fable the-killer-inside the-story-of-a-manga-artist-confined-by-a-strange-high-school-girl tomie vagabond wingman" };
  // SNAPSHOT-END
  const SNAPSHOT_CLEAN = new Set(SNAPSHOT.clean.split(" ").filter(Boolean));
  const SNAPSHOT_HIDDEN = new Set(SNAPSHOT.hidden.split(" ").filter(Boolean));

  // --- handlers ---------------------------------------------------------------
  const FEED_SORT = { popular: "note", latest: "ajout" };

  // Listing cards carry no age information. The module ships a reviewed
  // snapshot of title slugs (see SNAPSHOT at the end of this file): titles
  // known to carry the site's 18+ / "Public averti" / Attention markers (or a
  // blocked genre) are hidden, titles verified clean are listed at once, and
  // any other title is checked against its title page (at most MAX_LIVE_CHECKS
  // per call) or hidden. Details, chapters and images never trust the snapshot:
  // they re-read the title page every time.
  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const key = String(query || "").trim();
    const feed = /^__feed:(popular|latest)$/.exec(key);
    if (!feed && (!key || isAdultQuery(key))) return { items: [], hasMore: false };
    const list = await loadList({
      page: currentPage,
      search: feed ? "" : key.slice(0, 120),
      sort: feed ? FEED_SORT[feed[1]] : "",
    });
    const items = [];
    let checks = 0;
    for (const card of list.items) {
      const slug = slugOf(card.href);
      if (SNAPSHOT_HIDDEN.has(slug)) continue;
      let verdict = cachedVerdict(slug);
      if (!verdict && SNAPSHOT_CLEAN.has(slug)) verdict = { ok: true, reason: "" };
      if (!verdict) {
        if (checks >= MAX_LIVE_CHECKS) continue;
        checks += 1;
        try { verdict = (await loadTitle(card.href)).verdict; } catch (_) { continue; }
      }
      if (verdict.ok) items.push(card);
    }
    return { items, hasMore: list.hasMore };
  }

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    const { details, verdict } = await loadTitle(href);
    if (!verdict.ok) throw refuse(verdict);
    const { hasScanBadge, ageMarkers, ...rest } = details;
    return rest;
  }

  async function extractChapters(id) {
    const href = normalizedSeriesURL(id);
    const slug = slugOf(href);
    const { html, verdict } = await loadTitle(href);
    if (!verdict.ok) throw refuse(verdict);
    const reader = pickReader(parseReaders(html));
    if (!reader) throw new Error("Anime-Sama has no manga reader for this title.");
    const parsed = await readReaderPage(slug, reader.path);
    let oeuvre = "";
    let counts = null;
    let failure = null;
    for (const candidate of parsed.oeuvres) {
      try {
        counts = await loadCounts(candidate);
        oeuvre = candidate;
        break;
      } catch (error) {
        failure = failure || error;
      }
    }
    if (!counts) throw failure;
    const list = buildChapterList(parsed.steps, counts);
    if (!list.length) throw new Error("Anime-Sama returned no chapters for this title.");
    return list
      .map((chapter) => {
        const chapterHref = chapterID(slug, reader.path, chapter.folder, oeuvre);
        return {
          id: chapterHref,
          href: chapterHref,
          url: chapterHref,
          title: chapter.title,
          number: chapterNumber(chapter.title),
          releaseDate: null,
          language: "fr",
        };
      })
      .reverse();
  }

  async function extractImages(id) {
    const chapter = parseChapterID(id);
    // The title's safety check runs again for every chapter, and the image
    // folder must be the one named by the checked title's own reader page.
    const { html, verdict } = await loadTitle(chapter.series);
    if (!verdict.ok) throw refuse(verdict);
    if (!parseReaders(html).some((reader) => reader.path === chapter.reader)) {
      throw new Error("Anime-Sama chapter does not belong to a reader of this title.");
    }
    const owned = await readReaderPage(chapter.slug, chapter.reader);
    if (!owned.oeuvres.includes(chapter.oeuvre)) {
      throw new Error("Anime-Sama chapter does not belong to the requested title; refusing to open it.");
    }
    const counts = await loadCounts(chapter.oeuvre);
    const total = counts[chapter.folder];
    if (!total) throw new Error("Anime-Sama chapter is not available yet.");
    const folder = queryValue(chapter.oeuvre);
    const pages = [];
    for (let index = 1; index <= total; index += 1) {
      pages.push({ url: `${BASE_URL}/s2/scans/${folder}/${chapter.folder}/${index}.jpg`, headers: { ...IMAGE_HEADERS } });
    }
    if (!pages.length) throw new Error("Anime-Sama chapter returned no readable pages.");
    return pages;
  }

  async function discoveryHome() {
    const popular = await searchResults("__feed:popular", 1);
    const latest = await searchResults("__feed:latest", 1);
    return {
      sections: [
        { id: "popular", title: "Les mieux notés", items: popular.items },
        { id: "latest", title: "Derniers ajouts", items: latest.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const feed = String(feedID || "").toLowerCase() === "latest" ? "latest" : "popular";
    return searchResults(`__feed:${feed}`, page);
  }

  const handlers = {
    searchResults,
    extractDetails,
    extractChapters,
    extractImages,
    discoveryHome,
    discoveryFeed,
  };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
