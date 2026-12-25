"use strict";

(() => {
  const BASE_URL = "https://mangafire.to";
  // Every pagev2 call is capped at the manifest's 30 second limit by the app.
  const PAGE_TIMEOUT = 30_000;
  // Stop walking a long chapter list with time left to hand back the result.
  const WALK_DEADLINE = 24_000;
  // Pause between chapter-list pages; only one page is ever requested at a time.
  const WALK_PAUSE = 60;
  const CONTENT_RATINGS = "safe,suggestive";
  const RESULT_KEY = "__synthetiqMangaFireResult";
  const MARKER_ID = "synthetiq-mangafire-complete";

  // The site's own filter ids. `kind` is the browse parameter that includes it;
  // every kind is excluded through `genres_ex`.
  const FILTERS = {
    genres_in: {
      "Action": 1, "Adventure": 78, "Boys Love": 4, "Comedy": 5, "Crime": 268921,
      "Drama": 6, "Fantasy": 79, "Girls Love": 9, "Historical": 268922, "Horror": 530,
      "Isekai": 13, "Magical Girls": 268923, "Mecha": 19, "Medical": 268924,
      "Mystery": 22, "Philosophical": 268925, "Psychological": 536, "Romance": 26,
      "Sci-Fi": 28, "Slice of Life": 538, "Sports": 34, "Superhero": 268926,
      "Thriller": 38, "Tragedy": 268927, "Wuxia": 268928,
    },
    theme_ids: {
      "Cooking": 268935, "Martial Arts": 268947, "Military": 268948, "Music": 268951,
      "Post-Apocalyptic": 268955, "Reincarnation": 268956, "Samurai": 268958,
      "School Life": 268959, "Supernatural": 268961, "Survival": 268962,
      "Time Travel": 268963, "Vampires": 268965, "Video Games": 268966,
      "Virtual Reality": 268968, "Zombies": 268969,
    },
    demographics: { "Josei": 268919, "Seinen": 268920, "Shoujo": 268917, "Shounen": 268918 },
  };
  // Ecchi, Adult, Hentai and Smut stay out of every list and title page.
  const EXCLUDED_GENRE_IDS = [7, 268929, 268930, 268932];
  const STATUS_VALUES = {
    ongoing: "releasing", publishing: "releasing", releasing: "releasing",
    completed: "finished", complete: "finished", finished: "finished",
    hiatus: "on_hiatus", cancelled: "discontinued", canceled: "discontinued",
  };

  const filterByName = new Map();
  for (const [kind, entries] of Object.entries(FILTERS)) {
    for (const [name, id] of Object.entries(entries)) filterByName.set(name.toLowerCase(), { kind, id });
  }

  // ---------------------------------------------------------------------------
  // Functions in this section run inside the MangaFire page, not in the module.
  // They only read what the site renders and press the site's own controls.
  // ---------------------------------------------------------------------------

  function pageTools() {
    const text = (node) => String((node && node.textContent) || "").replace(/\s+/g, " ").trim();
    const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

    // Hidden pages throttle repeating timers, so wait on DOM changes instead.
    const until = (check, milliseconds) => new Promise((resolve) => {
      const first = check();
      if (first) {
        resolve(first);
        return;
      }
      let timer = null;
      const observer = new MutationObserver(() => {
        const value = check();
        if (!value) return;
        observer.disconnect();
        clearTimeout(timer);
        resolve(value);
      });
      observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
      timer = setTimeout(() => {
        observer.disconnect();
        resolve(check() || null);
      }, milliseconds);
    });

    // A verification page is reported to the reader, never worked around.
    const blocked = () => /just a moment|attention required|verify you are human/i.test(document.title)
      || Boolean(document.querySelector("#challenge-form, #challenge-running, #challenge-stage, #cf-error-details"));

    const failure = () => {
      if (blocked()) return "MangaFire is asking for a browser check, so this source cannot load right now.";
      const state = document.querySelector(".error-state");
      if (!state) return "";
      const code = text(state.querySelector(".error-state__code"));
      return `MangaFire page error ${code}: ${text(state.querySelector(".error-state__title"))}`;
    };

    const ready = async (check, message) => {
      const outcome = await until(() => {
        const error = failure();
        return error ? { error } : (check() ? { ok: true } : null);
      }, Math.max(1_000, 27_000 - performance.now()));
      if (!outcome) throw new Error(message);
      if (outcome.error) throw new Error(outcome.error);
    };

    const press = (node) => {
      for (const type of ["mousedown", "mouseup", "click"]) {
        node.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }));
      }
    };

    const button = (label) => document.querySelector(`button[aria-label="${label}"]`);

    // Read the numbered buttons. The arrow buttons disappear a few pages early,
    // as soon as the last page number is in view.
    const pager = (scope) => {
      const nav = document.querySelector(`${scope} nav.pagination`);
      const current = nav && nav.querySelector('[aria-current="page"]');
      const page = current ? Number(text(current)) : 1;
      const next = nav && Array.from(nav.querySelectorAll("button")).find((node) => text(node) === String(page + 1));
      return { page, next: next || null };
    };

    return { text, pause, until, ready, press, button, pager };
  }

  async function readBrowsePage(tools) {
    const { text, ready, pager } = tools;
    const links = () => Array.from(document.querySelectorAll('.results a[href^="/title/"]'));
    const settled = () => Boolean(document.querySelector('.results [aria-busy="false"]'));
    const count = () => text(document.querySelector(".results__count"));
    await ready(
      () => (links().length && settled()) || /^0 titles?$/i.test(count()),
      "MangaFire did not show any results in time.",
    );
    return {
      items: links().map((link) => ({
        path: link.getAttribute("href"),
        title: text(link.querySelector(".manga-row__title, .card__title")),
        image: String((link.querySelector("img") || {}).src || ""),
      })),
      hasMore: Boolean(pager(".results").next),
    };
  }

  async function readTitlePage(tools) {
    const { text, ready } = tools;
    await ready(() => document.querySelector("h1.hero__title"), "MangaFire did not show this title in time.");
    const chips = Array.from(document.querySelectorAll(".detail__aside a.chip"));
    const groupLabel = (chip) => text(chip.closest(".chip-group") && chip.closest(".chip-group").querySelector(".chip-group__label"));
    const cover = document.querySelector(".hero__img");
    const synopsis = document.querySelector(".synopsis__text");
    const sample = document.querySelector("a.chapter__num");
    return {
      path: location.pathname,
      chapterPath: sample ? sample.getAttribute("href") : "",
      title: text(document.querySelector("h1.hero__title")),
      image: String((cover && cover.src) || ""),
      synopsis: synopsis ? synopsis.innerHTML : "",
      badges: Array.from(document.querySelectorAll(".hero__badges .badge")).map(text),
      authors: Array.from(document.querySelectorAll('.hero__credits a[href*="authors="]')).map(text),
      genres: chips.map((chip) => ({
        name: text(chip),
        group: groupLabel(chip),
        id: Number((chip.getAttribute("href").match(/=([0-9]+)$/) || [])[1]),
      })),
    };
  }

  async function readChapterPages(tools, options) {
    const { text, pause, until, ready, press, button, pager } = tools;
    const known = new Set(options.known);
    const list = () => document.querySelector(".chapters__list");
    const rows = () => Array.from(document.querySelectorAll(".chapters__list .chapter a.chapter__num"));
    const isEmpty = () => Boolean(document.querySelector(".chapters__list .chapters__empty"));
    const isFailed = () => Boolean(document.querySelector('.chapters__list [role="alert"]'));
    const isEnglish = (node) => /\/gb\.png$/i.test(String((node.querySelector("img.flag") || {}).src || ""));
    const settled = () => {
      const node = list();
      return Boolean(node) && node.getAttribute("aria-busy") !== "true"
        && !node.classList.contains("chapters__list--loading")
        && (rows().length > 0 || isEmpty());
    };
    const position = () => pager(".chapters");
    const load = async (check) => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const outcome = await until(() => (isFailed() ? "failed" : (settled() && check() ? "ready" : null)), 9_000);
        if (outcome === "ready") return;
        const retry = document.querySelector('.chapters__list [role="alert"] button');
        if (outcome !== "failed" || !retry || attempt > 0) break;
        await pause(1_500);
        press(retry);
      }
      throw new Error("MangaFire stopped answering while the chapter list was loading.");
    };

    await ready(
      () => (settled() || isFailed()) && document.querySelector('button[aria-label^="Language:"]'),
      "MangaFire did not show the chapter list in time.",
    );
    await load(() => true);
    if (isEmpty()) return { chapters: [], complete: true };

    const language = () => document.querySelector('button[aria-label^="Language:"]');
    const languages = () => Array.from(language().closest(".dropdown").querySelectorAll('[role="option"]'));
    press(language());
    if (!await until(() => languages().length, 3_000)) throw new Error("MangaFire's language list did not open.");
    const english = languages().find(isEnglish);
    if (!english) return { chapters: [], complete: true };
    press(english);
    await load(() => !/all languages/i.test(language().getAttribute("aria-label")) && rows().every(isEnglish));

    if (options.oldestFirst) {
      press(button("Newest first"));
      await load(() => button("Oldest first") && position().page === 1);
    }

    const chapters = [];
    for (let page = 1; ; page += 1) {
      const visible = rows().map((link) => ({
        path: link.getAttribute("href"),
        label: text(link.querySelector(".chapter__label")),
        name: text(link.querySelector(".chapter__name")),
        official: Boolean(link.querySelector(".chapter__official")),
        age: text(link.closest(".chapter").querySelector(".chapter__time")),
      }));
      chapters.push(...visible);
      const { next } = position();
      if (!next) return { chapters, complete: true };
      // The second pass runs from the oldest chapter until it meets the first.
      if (known.size && visible.every((chapter) => known.has(chapter.path))) return { chapters, complete: true };
      if (performance.now() > options.deadline) return { chapters, complete: false };
      await pause(options.pause);
      press(next);
      await load(() => position().page === page + 1);
    }
  }

  async function readReaderPages(tools) {
    const { text, until, ready, press, button } = tools;
    const segments = () => Array.from(document.querySelectorAll(".reader-progress__segment")).map((node) => {
      const match = String(node.getAttribute("aria-label") || "").match(/([0-9]+)(?:\s*[–-]\s*([0-9]+))?\s+of\s+([0-9]+)/i);
      return match ? { node, first: Number(match[1]), last: Number(match[2] || match[1]), total: Number(match[3]) } : null;
    }).filter(Boolean);
    const isEmpty = () => /has no pages yet/i.test(text(document.querySelector(".reader-end__title")));
    await ready(() => segments().length || isEmpty(), "MangaFire did not open this chapter in time.");
    if (isEmpty()) throw new Error("MangaFire has not added pages to this chapter yet.");

    // Webtoons open as a long strip that only loads while it is scrolled. Use
    // the reader's own "Single" setting so its page bar works for them too.
    const isPaged = () => Boolean(document.querySelector(".reader-surface--paged"));
    if (!isPaged()) {
      const single = () => Array.from(document.querySelectorAll('[role="group"][aria-label="Reading mode"] button'))
        .find((node) => text(node) === "Single");
      if (button("Reader settings")) press(button("Reader settings"));
      if (await until(single, 3_000)) press(single());
      if (!await until(isPaged, 3_000)) throw new Error("MangaFire's reader did not switch to single pages.");
    }

    const total = segments()[0].total;
    const pages = new Map();
    const collect = () => {
      for (const image of document.querySelectorAll("img.reader-page__image")) {
        const match = String(image.alt || "").match(/^Page ([0-9]+)$/i);
        const source = String(image.getAttribute("src") || "");
        if (match && /^https:\/\//i.test(source) && !pages.has(Number(match[1]))) pages.set(Number(match[1]), source);
      }
    };
    const has = (number) => () => {
      collect();
      return pages.has(number);
    };
    // The reader keeps pages near the current one mounted. Jump forward with
    // the site's own page bar until every page address has been seen.
    for (let number = 1; number <= total; number += 1) {
      if (has(number)()) continue;
      let found = false;
      for (const target of [Math.min(total, number + 2), number]) {
        const segment = segments().find((entry) => entry.first <= target && target <= entry.last);
        if (!segment) continue;
        press(segment.node);
        found = Boolean(await until(has(number), 3_000));
        if (found) break;
      }
      if (!found) throw new Error(`MangaFire only showed ${pages.size} of ${total} pages.`);
    }
    const series = document.querySelector('.reader-rail a[href^="/title/"], .reader-end__links a[href^="/title/"]');
    return {
      total,
      series: series ? series.getAttribute("href") : location.pathname,
      pages: Array.from(pages.entries()).sort((left, right) => left[0] - right[0]),
    };
  }

  // ---------------------------------------------------------------------------
  // Module side
  // ---------------------------------------------------------------------------

  // WebKit cannot hand a Promise back from the page. Start the work, leave the
  // answer as text, then add a marker element the app waits for.
  function pageScript(reader, options) {
    return `(() => {
      const finish = (value) => {
        globalThis[${JSON.stringify(RESULT_KEY)}] = JSON.stringify(value);
        const marker = document.createElement("div");
        marker.id = ${JSON.stringify(MARKER_ID)};
        marker.hidden = true;
        (document.body || document.documentElement).appendChild(marker);
      };
      (${reader.toString()})((${pageTools.toString()})(), ${JSON.stringify(options)})
        .then((value) => finish({ ok: true, value }))
        .catch((error) => finish({ ok: false, error: String((error && error.message) || error) }));
      return true;
    })()`;
  }

  async function openPage(url, reader, options = {}) {
    if (typeof globalThis.pagev2 !== "function") {
      throw new Error("MangaFire needs a newer version of the app.");
    }
    const snapshot = await globalThis.pagev2({
      url,
      headers: { Accept: "text/html,application/xhtml+xml" },
      userAgent: null,
      timeoutMilliseconds: PAGE_TIMEOUT,
      settleMilliseconds: 0,
      includeHTML: false,
      captureResponseBodies: false,
      maxEntries: 1,
      maxResponseCharacters: 1_024,
      actionScript: pageScript(reader, options),
      returnScript: `globalThis[${JSON.stringify(RESULT_KEY)}] || ""`,
      waitForSelector: `#${MARKER_ID}`,
      waitForURLIncludes: null,
      waitForRequestURLIncludes: null,
      waitForResponseURLIncludes: null,
      waitForResponseBodyIncludes: null,
    });
    let result = null;
    try {
      result = JSON.parse(String((snapshot && snapshot.evaluatedData) || ""));
    } catch (_) {
      // Reported below.
    }
    if (!result || (result.ok && !result.value)) throw new Error("MangaFire returned an unreadable page.");
    if (!result.ok) throw new Error(String(result.error || "MangaFire could not be read."));
    return result.value;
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
        .replace(/<br\s*\/?\s*>/gi, "\n")
        .replace(/<[^>]+>/g, " "),
    )
      .replace(/[ \t]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }

  function titlePath(value) {
    const input = String(value || "").trim();
    const match = input.match(/^(?:https:\/\/mangafire\.to)?\/?title\/([a-z0-9-]+)/i);
    if (match) return `/title/${match[1]}`;
    if (/^[a-z0-9]+(?:-[a-z0-9-]+)?$/i.test(input)) return `/title/${input}`;
    throw new Error("Invalid MangaFire title identifier.");
  }

  function titleHID(value) {
    return titlePath(value).replace("/title/", "").split("-")[0].toLowerCase();
  }

  function chapterParts(value) {
    const match = String(value || "").trim()
      .match(/^(?:https:\/\/mangafire\.to)?\/?title\/([a-z0-9-]+)\/chapter\/([a-z0-9]+)\/?$/i);
    if (!match) throw new Error("Invalid MangaFire chapter identifier.");
    return { title: match[1], chapter: match[2] };
  }

  function normalizeSearchQuery(query) {
    if (typeof query === "string" && query.startsWith("__niche__:")) {
      try {
        return normalizeSearchQuery(JSON.parse(query.slice("__niche__:".length)));
      } catch {
        // fall through
      }
    }
    if (query && typeof query === "object" && !Array.isArray(query)) {
      const names = (list) => (Array.isArray(list) ? list : [])
        .map((entry) => String(entry && typeof entry === "object" ? (entry.name || entry.id || "") : entry).trim())
        .filter(Boolean);
      return {
        text: String(query.text || query.query || "").trim(),
        tags: names(query.tags),
        excludeTags: names(query.excludeTags),
        status: String(query.status || "").trim(),
      };
    }
    return { text: String(query || "").trim(), tags: [], excludeTags: [], status: "" };
  }

  function browseURL(normalized, page) {
    const { text, tags, excludeTags, status } = normalized;
    const include = { genres_in: [], theme_ids: [], demographics: [] };
    const words = text && !text.startsWith("__feed:") ? [text] : [];
    for (const tag of tags) {
      const filter = filterByName.get(tag.toLowerCase());
      if (filter) include[filter.kind].push(filter.id);
      else words.push(tag);
    }
    const excluded = excludeTags
      .map((tag) => filterByName.get(tag.toLowerCase()))
      .filter(Boolean)
      .map((filter) => filter.id);
    const keyword = words.join(" ").slice(0, 200);

    const params = [];
    if (keyword) params.push(["keyword", keyword], ["sort", "relevance:desc"]);
    else if (text === "__feed:latest") params.push(["sort", "chapter_updated_at:desc"]);
    else if (text === "__feed:niche") params.push(["sort", "chapter_updated_at:asc"]);
    else params.push(["sort", "views_7d:desc"]);
    params.push(["content_rating", CONTENT_RATINGS]);
    const statusValue = STATUS_VALUES[status.toLowerCase()];
    if (statusValue) params.push(["statuses", statusValue]);
    for (const [name, ids] of Object.entries(include)) if (ids.length) params.push([name, ids.join(",")]);
    params.push(["genres_ex", [...EXCLUDED_GENRE_IDS, ...excluded].join(",")]);
    const pageNumber = Math.max(1, Math.floor(Number(page)) || 1);
    if (pageNumber > 1) params.push(["page", String(pageNumber)]);
    return `${BASE_URL}/browse?${params.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("&")}`;
  }

  function mapSearchItem(item) {
    if (!item || !item.title || !item.path) return null;
    const href = `${BASE_URL}${titlePath(item.path)}`;
    return {
      id: href,
      href,
      url: href,
      title: String(item.title),
      // The list shows the 100px cover; the site also serves the same file at 300px.
      image: String(item.image || "").replace(/@100(\.[a-z]+)$/i, "@300$1"),
    };
  }

  async function searchResults(query, page = 1) {
    const normalized = normalizeSearchQuery(query);
    const result = await openPage(browseURL(normalized, page), readBrowsePage);
    const blocked = normalized.excludeTags
      .map((tag) => tag.toLowerCase())
      .filter((tag) => !filterByName.has(tag));
    const seen = new Set();
    const items = result.items.map(mapSearchItem).filter((item) => {
      if (!item || seen.has(item.id)) return false;
      seen.add(item.id);
      return !blocked.some((tag) => item.title.toLowerCase().includes(tag));
    });
    if (result.items.length && !items.length && !blocked.length) {
      throw new Error("MangaFire's result list has changed and could not be read.");
    }
    return { items, hasMore: Boolean(result.hasMore) };
  }

  async function extractTags() {
    return Object.values(FILTERS).flatMap((entries) => Object.keys(entries)).sort();
  }

  function mapStatus(badges) {
    const statuses = {
      "releasing": "Ongoing",
      "finished": "Completed",
      "on hiatus": "Hiatus",
      "discontinued": "Cancelled",
    };
    for (const badge of badges) {
      const status = statuses[String(badge).toLowerCase()];
      if (status) return status;
    }
    return "Unknown";
  }

  async function extractDetails(id) {
    const requested = titlePath(id);
    const item = await openPage(`${BASE_URL}${requested}`, readTitlePage);
    const isExcluded = item.badges.some((badge) => /^(erotica|pornographic)$/i.test(badge))
      || item.genres.some((genre) => EXCLUDED_GENRE_IDS.includes(genre.id));
    if (!item.title || isExcluded) {
      throw new Error("MangaFire details are missing or excluded by the source's content policy.");
    }
    // Keep the identifier the library already uses. Only a bare id is expanded.
    let path = requested;
    if (!requested.replace("/title/", "").includes("-")) {
      path = [item.path, item.chapterPath]
        .filter((candidate) => /^\/title\/[a-z0-9]+-/i.test(String(candidate || "")))
        .map(titlePath)
        .find((candidate) => titleHID(candidate) === titleHID(requested)) || requested;
    }
    const href = `${BASE_URL}${path}`;
    const authors = Array.from(new Set(item.authors.filter(Boolean)));
    const genres = item.genres
      .filter((genre) => genre.name && /^(genres|themes)$/i.test(genre.group))
      .map((genre) => genre.name);
    return {
      id: href,
      href,
      url: href,
      title: item.title,
      description: stripHTML(item.synopsis),
      image: item.image,
      author: authors.join(", "),
      authors,
      genres: Array.from(new Set(genres)),
      status: mapStatus(item.badges),
    };
  }

  // The site shows ages, not dates. Up to six days back that names a day; past
  // that ("3 weeks ago") any date would be a guess, so none is given.
  function dateFromAge(age, now = Date.now()) {
    const value = String(age || "").trim();
    const match = value.match(/^([0-9]+) (min|hr|days?) ago$/i);
    if (!match && !/^yesterday$/i.test(value)) return null;
    const amount = match ? Number(match[1]) : 1;
    const unit = match ? match[2].toLowerCase() : "day";
    const minutes = amount * (unit === "min" ? 1 : (unit === "hr" ? 60 : 1_440));
    const date = new Date(now - minutes * 60_000);
    if (minutes >= 1_440) date.setUTCHours(0, 0, 0, 0);
    else date.setUTCSeconds(0, 0);
    return date.toISOString();
  }

  async function extractChapters(id) {
    const path = titlePath(id);
    const hid = titleHID(id);
    const walk = (oldestFirst, known) => openPage(`${BASE_URL}${path}`, readChapterPages, {
      oldestFirst,
      known,
      deadline: WALK_DEADLINE,
      pause: WALK_PAUSE,
    });
    const newest = await walk(false, []);
    let entries = newest.chapters;
    if (!newest.complete) {
      // Too long for one visit: read the rest from the other end and join them.
      const oldest = await walk(true, newest.chapters.map((chapter) => chapter.path));
      if (!oldest.complete) throw new Error("This MangaFire chapter list is too long to load completely. Try again on a faster connection.");
      entries = [...newest.chapters, ...oldest.chapters.reverse()];
    }

    const seen = new Set();
    const chapters = [];
    for (const entry of entries) {
      const parts = chapterParts(entry.path);
      if (titleHID(parts.title) !== hid) throw new Error("MangaFire returned chapters for a different title.");
      if (seen.has(parts.chapter)) continue;
      seen.add(parts.chapter);
      const numberText = (String(entry.label || "").match(/([0-9]+(?:\.[0-9]+)?)/) || [])[1];
      const number = numberText === undefined ? null : Number(numberText);
      const label = number === null ? "Chapter" : `Chapter ${number}`;
      const href = `${BASE_URL}${path}/chapter/${parts.chapter}`;
      chapters.push({
        id: href,
        href,
        url: href,
        title: entry.name ? `${label}: ${entry.name}` : label,
        number,
        releaseDate: dateFromAge(entry.age),
        language: "en",
        type: entry.official ? "official" : "unofficial",
      });
    }
    return chapters;
  }

  function isImageHost(hostname) {
    const host = hostname.toLowerCase();
    return host === "mfcdn.nl" || [".mfcdn.nl", ".mfcdn1.xyz", ".mfcdn2.xyz", ".mfcdn3.xyz"].some((suffix) => host.endsWith(suffix));
  }

  async function extractImages(id) {
    // Chapters saved before the site changed have numeric ids. MangaFire still
    // redirects those links to the matching new chapter, so they stay readable.
    const { title, chapter } = chapterParts(id);
    let result;
    try {
      result = await openPage(`${BASE_URL}/title/${title}/chapter/${chapter}`, readReaderPages);
    } catch (error) {
      if (/^[0-9]+$/.test(chapter) && /page error 404/i.test(String(error && error.message))) {
        throw new Error("This old MangaFire chapter link no longer works. Refresh this title, then open the chapter again.");
      }
      throw error;
    }
    if (titleHID(result.series) !== titleHID(title)) {
      throw new Error("MangaFire opened a chapter from a different title.");
    }
    const pages = result.pages.map(([number, source]) => {
      const url = new URL(source);
      if (url.protocol !== "https:" || !isImageHost(url.hostname)) {
        throw new Error(`MangaFire page ${number} is on an unexpected image host.`);
      }
      // The site adds `r` when it retries a slow image.
      url.searchParams.delete("r");
      return {
        url: url.toString(),
        headers: { Accept: "image/avif,image/webp,image/*,*/*", Referer: `${BASE_URL}/` },
      };
    });
    if (!pages.length || pages.length !== result.total || new Set(pages.map((page) => page.url)).size !== pages.length) {
      throw new Error(`MangaFire returned ${pages.length} of ${result.total} pages.`);
    }
    return pages;
  }

  async function discoveryHome() {
    const sections = [];
    for (const [id, title] of [["popular", "Popular"], ["latest", "Latest"], ["niche", "Niche Gems"]]) {
      sections.push({ id, title, items: (await searchResults(`__feed:${id}`, 1)).items });
    }
    return { sections };
  }

  async function discoveryFeed(feedID, page = 1) {
    const feed = String(feedID || "").toLowerCase();
    return searchResults(`__feed:${["latest", "niche"].includes(feed) ? feed : "popular"}`, page);
  }

  const handlers = {
    searchResults,
    extractDetails,
    extractChapters,
    extractImages,
    extractTags,
    discoveryHome,
    discoveryFeed,
  };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
