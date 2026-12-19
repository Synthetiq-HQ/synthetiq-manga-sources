"use strict";

(() => {
  const BASE_URL = "https://www.freeclassicaudiobooks.com";
  const ID_PREFIX = "freeclassicaudiobooks:";
  const TRACK_PREFIX = "freeclassicaudiobooks:track:";
  const PAGE_SIZE = 20;
  const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
  const SITE_HOSTS = ["freeclassicaudiobooks.com", "www.freeclassicaudiobooks.com"];
  const CATALOGUE_PAGES = ["/", "/page2.htm", "/page3.htm"];
  // Fail-closed content gate: the site is a curated public-domain library, but any
  // title/description that looks adult is hidden from lists, details and tracks.
  const EXCLUDED_CONTENT = /18\+|\b(?:adult(?:s)?|mature|explicit|erotic\w*|porn\w*|smut|nsfw|xxx|sex|sexual\w*|harem|yaoi|yuri|ecchi|hentai|fetish\w*)\b/i;
  // Entries that never expose playable files on this host (folder indexes, off-site Bibles and files hosted on the sister freechristianaudiobooks.com domain).
  const UNSUPPORTED_PATH = /(?:^|\/)(?:Collections|KJV|WEB|Orthodoxy)(?:\/|$)/i;

  let cataloguePromise = null;

  function text(value) { return String(value == null ? "" : value).trim(); }
  function decodeHTML(value) {
    return text(value).replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&quot;/gi, '"')
      .replace(/&#39;|&#x27;|&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
      .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
      .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)));
  }
  function stripHTML(value) { return decodeHTML(String(value || "").replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim(); }
  function safeDecode(segment) { try { return decodeURIComponent(segment); } catch (_) { return segment; } }
  function strictSegment(segment) {
    return encodeURIComponent(safeDecode(segment)).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  }
  function isSiteHost(host) { return SITE_HOSTS.includes(String(host || "").toLowerCase()); }
  // Returns a strictly encoded path (no leading slash, no trailing slash) or null.
  function sitePath(value, baseURL = BASE_URL) {
    const raw = decodeHTML(value).trim();
    if (!raw || /^(?:mailto|javascript|tel):/i.test(raw)) return null;
    let url;
    try { url = new URL(raw.replace(/ /g, "%20"), baseURL); } catch (_) { return null; }
    if (url.protocol !== "https:" || !isSiteHost(url.hostname)) return null;
    const segments = url.pathname.split("/").filter((segment) => segment.length > 0).map(safeDecode);
    if (!segments.length || segments.some((segment) => segment === ".." || segment === "." || /[\\\u0000-\u001f]/.test(segment))) return null;
    return segments.map(strictSegment).join("/");
  }
  function urlForPath(path) { return `${BASE_URL}/${path}`; }
  function titleID(path) { return `${ID_PREFIX}${path}`; }
  function titlePath(value) {
    const raw = text(value);
    if (/^https?:\/\//i.test(raw)) {
      const path = sitePath(raw);
      if (path && /^audiobooks\//i.test(path)) return path;
    } else if (raw.toLowerCase().startsWith(ID_PREFIX) && !raw.toLowerCase().startsWith(TRACK_PREFIX)) {
      const rest = raw.slice(ID_PREFIX.length);
      const path = sitePath(`/${rest}`);
      if (path && /^audiobooks\//i.test(path) && path === rest.split("/").filter(Boolean).map(strictSegment).join("/")) return path;
    }
    throw new Error("Invalid Free Classic AudioBooks title ID.");
  }
  function trackPath(value) {
    const raw = text(value);
    let rest = "";
    if (raw.toLowerCase().startsWith(TRACK_PREFIX)) rest = raw.slice(TRACK_PREFIX.length);
    else if (/^https:\/\//i.test(raw)) rest = sitePath(raw) || "";
    const path = rest ? sitePath(`/${rest}`) : null;
    if (!path || !/^audiobooks\//i.test(path) || !/\.mp3$/i.test(path)) throw new Error("Invalid Free Classic AudioBooks chapter ID.");
    return path;
  }
  function responseBody(response) {
    if (response?.bodyDropped) throw new Error("Free Classic AudioBooks response exceeded the module limit.");
    return typeof response?.body === "string" ? response.body : "";
  }
  async function requestHTML(url) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error("Free Classic AudioBooks requires fetchv2.");
    const response = await globalThis.fetchv2(url, { Accept: "text/html,application/xhtml+xml", "Accept-Language": "en-US,en;q=0.9" }, "GET", null, { followRedirects: true, maxBytesHint: MAX_RESPONSE_BYTES, responseClass: "html" });
    const status = Number(response?.status || 0);
    if (!response || response.ok === false || (status && (status < 200 || status >= 300))) throw new Error(`Free Classic AudioBooks request failed with HTTP ${status || "error"}.`);
    const body = responseBody(response);
    if (!body.trim()) throw new Error("Free Classic AudioBooks returned an empty page.");
    if (/cf-browser-verification|challenge-platform|Just a moment\.\.\.|g-recaptcha|cf-turnstile/i.test(body)) throw new Error("Free Classic AudioBooks returned a bot-check page.");
    return { body, finalURL: text(response.finalUrl || response.finalURL || url) };
  }

  function splitTitle(raw) {
    let title = stripHTML(raw).replace(/\s+new$/i, "").trim();
    let author = "";
    const match = title.match(/^(.*\S)\s+by\s+(\S.*)$/i);
    if (match) { title = match[1].trim(); author = match[2].trim(); }
    return { title, author };
  }
  function isAllowedLabel(...labels) { return !EXCLUDED_CONTENT.test(labels.filter(Boolean).join(" ")); }

  function parseCatalogue(html) {
    const items = [];
    for (const block of String(html || "").matchAll(/<li\b[^>]*class="[^"]*\bbook\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi)) {
      const inner = block[1];
      const label = /class="book-title"[^>]*>([\s\S]*?)<\/span>/i.exec(inner)?.[1];
      if (!label) continue;
      const hrefs = [...inner.matchAll(/<a\b[^>]*\bclass="action(?:\s[^"]*)?"[^>]*\bhref="([^"]*)"|<a\b[^>]*\bhref="([^"]*)"[^>]*\bclass="action(?:\s[^"]*)?"/gi)].map((match) => match[1] || match[2]);
      if (!hrefs.length) continue;
      const path = sitePath(hrefs[0]);
      if (!path || !/^audiobooks\//i.test(path) || UNSUPPORTED_PATH.test(path)) continue;
      const parts = splitTitle(label);
      if (!parts.title || !isAllowedLabel(parts.title, parts.author)) continue;
      items.push({ id: titleID(path), href: urlForPath(path), url: urlForPath(path), title: parts.title, image: null, description: "", author: parts.author, genres: [], contentType: "audio" });
    }
    return items;
  }
  async function loadCatalogue() {
    if (!cataloguePromise) {
      cataloguePromise = (async () => {
        const pages = [];
        for (const page of CATALOGUE_PAGES) {
          const { body } = await requestHTML(`${BASE_URL}${page}`);
          const items = parseCatalogue(body);
          if (!items.length) throw new Error("Free Classic AudioBooks catalogue page contained no audiobooks.");
          pages.push(items);
        }
        const seenID = new Set(); const seenTitle = new Set(); const all = [];
        pages.forEach((items, pageIndex) => {
          for (const item of items) {
            const key = item.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
            if (seenID.has(item.id) || seenTitle.has(key)) continue;
            seenID.add(item.id); seenTitle.add(key);
            all.push({ ...item, page: pageIndex + 1 });
          }
        });
        return all;
      })().catch((error) => { cataloguePromise = null; throw error; });
    }
    return cataloguePromise;
  }
  function publicItem(item) { const { page, ...rest } = item; return rest; }
  function normalize(value) { return String(value || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); }
  function pageSlice(items, page) {
    const requestedPage = Math.max(1, Math.floor(Number(page) || 1));
    const start = (requestedPage - 1) * PAGE_SIZE;
    return { items: items.slice(start, start + PAGE_SIZE).map(publicItem), hasMore: start + PAGE_SIZE < items.length };
  }
  async function searchResults(query, page = 1) {
    const catalogue = await loadCatalogue();
    const value = typeof query === "string" ? query.trim() : "";
    const tokens = value.startsWith("__feed:") ? [] : normalize(value).split(" ").filter(Boolean);
    const matches = tokens.length ? catalogue.filter((item) => { const hay = normalize(`${item.title} ${item.author}`); return tokens.every((token) => hay.includes(token)); }) : catalogue;
    return pageSlice(matches, page);
  }

  function pageDescription(html) {
    const meta = /<meta\b[^>]*\bname=["']description["'][^>]*>/i.exec(html)?.[0] || /<meta\b[^>]*\bcontent=["'][^"']*["'][^>]*\bname=["']?description["']?/i.exec(html)?.[0] || "";
    return stripHTML(/content\s*=\s*["']([^"']*)["']/i.exec(meta)?.[1] || "");
  }
  function pageTitle(html) { return stripHTML(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] || ""); }
  function narrator(html) { return stripHTML(/\bRead by\s+([^<\n]{2,80})/i.exec(String(html || "").replace(/<[^>]+>/g, " "))?.[1] || "").replace(/\s{2,}.*/, ""); }
  function cleanTrackName(file) { return safeDecode(file).replace(/\.mp3$/i, "").replace(/[_]+/g, " ").replace(/\s+/g, " ").trim(); }
  function commonAffixes(names) {
    if (names.length < 2) return { prefix: 0, suffix: 0 };
    let prefix = names[0]; let suffix = names[0];
    for (const name of names) {
      while (prefix && !name.startsWith(prefix)) prefix = prefix.slice(0, -1);
      while (suffix && !name.endsWith(suffix)) suffix = suffix.slice(1);
    }
    return { prefix: prefix.replace(/[A-Za-z0-9]+$/, "").length, suffix: suffix.replace(/^[A-Za-z0-9]+/, "").length };
  }
  function buildTracks(html, finalURL, path) {
    let base = finalURL;
    try { const parsed = new URL(base); if (!isSiteHost(parsed.hostname)) base = urlForPath(path); } catch (_) { base = urlForPath(path); }
    const parsedBase = new URL(base);
    if (!/\.[A-Za-z0-9]{2,5}$/.test(parsedBase.pathname) && !parsedBase.pathname.endsWith("/")) parsedBase.pathname += "/";
    const seen = new Set(); const files = [];
    for (const match of String(html || "").matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+\.mp3)["']/gi)) {
      const trackPathValue = sitePath(match[1], parsedBase.toString());
      if (!trackPathValue || !/^audiobooks\//i.test(trackPathValue) || seen.has(trackPathValue)) continue;
      // Tracks must live inside the title's own folder tree (rejects sidebar/recommended links).
      const folder = path.replace(/\/(?:mp3|m4b|index\.html?|[^/]+\.html?)$/i, "");
      const parent = folder.split("/").slice(0, /^audiobooks\/authors\//i.test(folder) ? 4 : 2).join("/");
      if (!trackPathValue.toLowerCase().startsWith(`${parent.toLowerCase()}/`)) continue;
      seen.add(trackPathValue); files.push(trackPathValue);
    }
    const names = files.map((file) => cleanTrackName(file.split("/").pop()));
    const affixes = commonAffixes(names);
    return files.map((file, index) => {
      const number = index + 1;
      const name = names[index];
      let label = name.slice(affixes.prefix, Math.max(affixes.prefix, name.length - affixes.suffix)).replace(/^[\s\-–:.]+|[\s\-–:.]+$/g, "");
      if (!label) label = name;
      if (/^\d+$/.test(label)) label = `Part ${Number(label)}`;
      else label = label.replace(/^\d+[\s\-–:.]+(?=.*[A-Za-z])/, "") || label;
      return { id: `${TRACK_PREFIX}${file}`, number, title: label, url: urlForPath(file), path: file };
    });
  }
  async function fetchTitle(id) {
    const path = titlePath(id);
    const { body, finalURL } = await requestHTML(urlForPath(path));
    const title = pageTitle(body); const description = pageDescription(body);
    if (!isAllowedLabel(title, description)) throw new Error("Free Classic AudioBooks title is excluded by the content-safety filter.");
    const tracks = buildTracks(body, finalURL, path);
    return { path, body, title, description, tracks };
  }
  async function catalogueItem(path) { const catalogue = await loadCatalogue().catch(() => []); return catalogue.find((item) => item.id === titleID(path)) || null; }
  async function extractDetails(id) {
    const page = await fetchTitle(id);
    const known = await catalogueItem(page.path);
    const fallback = splitTitle(page.title.replace(/\s+(?:in|-)\s+mp3.*$/i, ""));
    const title = known?.title || fallback.title || "Free Classic AudioBooks title";
    const author = known?.author || fallback.author || "";
    const reader = narrator(page.body);
    const description = [page.description, reader ? `Read by ${reader}.` : ""].filter(Boolean).join(" ");
    return { id: titleID(page.path), href: urlForPath(page.path), url: urlForPath(page.path), title, image: null, description, author, authors: author ? [author] : [], status: "Completed", chapterCount: page.tracks.length, genres: [], contentType: "audio" };
  }
  async function extractChapters(id) {
    const page = await fetchTitle(id);
    if (!page.tracks.length) throw new Error("Free Classic AudioBooks returned no playable public MP3 tracks.");
    return page.tracks.map((track) => ({ id: track.id, href: urlForPath(page.path), url: track.id, title: track.title, number: track.number }));
  }
  async function extractAudio(id) {
    const path = trackPath(id);
    const file = path.split("/").pop();
    return { tracks: [{ id: `${TRACK_PREFIX}${path}`, title: cleanTrackName(file), url: urlForPath(path), format: "mp3", fileName: safeDecode(file), language: "en" }] };
  }
  async function discoveryHome() {
    const catalogue = await loadCatalogue();
    const popular = catalogue.filter((item) => item.page === 1).slice(0, PAGE_SIZE).map(publicItem);
    const more = catalogue.filter((item) => item.page > 1).slice(0, PAGE_SIZE).map(publicItem);
    const sections = [{ id: "popular", title: "Most popular downloads", items: popular }];
    if (more.length) sections.push({ id: "catalogue", title: "More free audiobooks", items: more });
    return { sections };
  }
  async function discoveryFeed(feedID, page = 1) {
    const feed = String(feedID || "popular").toLowerCase();
    if (!["popular", "latest", "catalogue"].includes(feed)) throw new Error("Free Classic AudioBooks feed is not supported.");
    const catalogue = await loadCatalogue();
    return pageSlice(feed === "popular" ? catalogue.filter((item) => item.page === 1) : catalogue, page);
  }

  const handlers = { searchResults, extractDetails, extractChapters, extractAudio, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers; Object.assign(globalThis, handlers);
})();
