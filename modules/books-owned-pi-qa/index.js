"use strict";
(() => {
  // Native transport supplies authorization. No credentials live in this file.
  const ORIGIN = "https://books-content-staging.synthetiq.uk";
  const BASE = "/books/v1/content";
  function budget() { return { deadline: Date.now() + 28000, attempts: 0, retries: 0 }; }
  function retryDelay(header, retry) {
    const value = String(header ?? "").trim();
    if (/^\d+$/.test(value)) return Number(value) * 1000;
    const date = value ? Date.parse(value) : NaN;
    return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 500 * (retry + 1);
  }
  async function get(path, operation = budget()) {
    for (let retry = 0; ; retry++) {
      if (Date.now() >= operation.deadline || ++operation.attempts > 20) throw Error("request_budget_exhausted");
      const response = await globalThis.fetchv2(ORIGIN + path, { Accept: "application/json" }, "GET", null,
        { followRedirects: false, maxBytesHint: 2097152, responseClass: "json" });
      if (Date.now() >= operation.deadline) throw Error("request_budget_exhausted");
      if (!response || response.bodyDropped) throw Error("response_unavailable");
      const raw = typeof response.body === "string" ? response.body : await response.text();
      const successful = response.status >= 200 && response.status < 300 && response.ok !== false;
      let data;
      try { data = JSON.parse(raw); } catch {
        if (successful) throw Error("invalid_response");
      }
      if (successful) return data;
      const code = typeof data?.error?.code === "string" ? data.error.code : "http_" + response.status;
      const error = Error(code);
      error.code = code;
      const header = Object.entries(response.headers || {}).find(([k]) => k.toLowerCase() === "retry-after")?.[1];
      const delay = retryDelay(header, retry);
      if (operation.retries >= 2 || ![429, 500, 502, 503, 504].includes(response.status) || data?.error?.retryable === false ||
          typeof globalThis.setTimeout !== "function" || Date.now() + delay >= operation.deadline) throw error;
      operation.retries++;
      await new Promise(resolve => globalThis.setTimeout(resolve, delay));
    }
  }
  const encoded = value => encodeURIComponent(String(value));
  async function searchResults(query, page = 1) {
    // Native search contract uses page numbers. Traverse signed cursors without
    // sharing mutable cursor state between concurrent searches.
    if (!Number.isInteger(page) || page < 1 || page > 20) throw Error("invalid_page");
    const operation = budget();
    let cursor = null, data, revision = null;
    const seen = new Set();
    for (let index = 1; index <= page; index++) {
      data = await get(BASE + "/search?q=" + encoded(query || "") + "&limit=100" + (cursor ? "&cursor=" + encoded(cursor) : ""), operation);
      if (!Array.isArray(data.items) || typeof data.revision !== "string" || (revision && revision !== data.revision)) throw Error("invalid_search_snapshot");
      revision = data.revision;
      if (data.complete === true && data.nextCursor === null) return { items: index === page ? data.items : [], page, hasMore: false };
      if (data.complete !== false || typeof data.nextCursor !== "string" || !data.nextCursor || seen.has(data.nextCursor)) throw Error("invalid_search_pagination");
      seen.add(data.nextCursor); cursor = data.nextCursor;
    }
    return { items: data.items, page, hasMore: true };
  }
  async function extractDetails(workID) { return get(BASE + "/works/" + encoded(workID)); }
  const englishAPI = "https://one.synthetiq.uk/manga/v1/";
  const englishID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
  const normalize = s => String(s || "").normalize("NFKC").toLowerCase()
    .replace(/[’‘]/g, "'").replace(/×/g, " x ").replace(/[‐‑–—]/g, "-").trim().replace(/\s+/g, " ");
  async function englishGet(path) {
    const r = await globalThis.fetchv2(englishAPI + path, { Accept: "application/json" }, "GET", null,
      { followRedirects: false, maxBytesHint: 2097152, responseClass: "json" });
    if (!r || !r.ok || r.bodyDropped) throw Error("english_source_unavailable");
    return JSON.parse(typeof r.body === "string" ? r.body : await r.text());
  }
  // Exact archive display labels, including the credit. Unknown subtitles stay intact.
  const archiveLabels = new Map([
    ["one piece - eiichiro oda", "one piece"],
    ["blue box - kouji miura", "blue box"],
    ["claymore - norihiro yagi", "claymore"],
    ["kagurabachi - takeru hokazono", "kagurabachi"],
    ["undead unluck - yoshifumi tozuka", "undead unluck"],
    ["spy x family - tatsuya endo", "spy x family"],
    ["demon slayer: kimetsu no yaiba - koyoharu gotouge", "demon slayer"],
    ["seraph of the end - yamato yamamoto, daisuke furuya, takaya kagami", "seraph of the end"],
    ["the elusive samurai - yusei matsui", "the elusive samurai"],
    ["burn the witch - tite kubo", "burn the witch"],
  ]);
  async function englishChapters(details, edition) {
    const full = String(details.title || "").trim();
    const authors = [details.author, details.authors].flat().map(a => typeof a === "string" ? a : a?.name)
      .filter(a => typeof a === "string" && a.trim());
    const credits = [...authors, authors.join(", ")].map(normalize);
    const split = full.lastIndexOf(" - ");
    const title = archiveLabels.get(normalize(full)) ?? normalize(split > 0 && credits.includes(normalize(full.slice(split + 3)))
      ? full.slice(0, split) : full);
    if (!title) throw Error("edition_unavailable");
    const result = await englishGet("search?q=" + encoded(title));
    // Only accept exact titles or a reviewed, exact alternate name. Never take the first search hit.
    const aliases = new Map([
      ["one piece", ["one piece", "01J76XY7E9FNDZ1DBBM6PBJPFK"]],
      ["blue box", ["blue box", "01J76XYEMXXHG63FKC2DMTNC7B"]],
      ["seraph of the end", ["seraph of the end - vampire reign", "01J76XY95RCHHYXW083ZCR7JAD"]],
      ["demon slayer", ["demon slayer - kimetsu no yaiba", "01J76XYBPP2A7D38XGF4PSQVPD"]],
      ["kimetsu no yaiba", ["demon slayer - kimetsu no yaiba", "01J76XYBPP2A7D38XGF4PSQVPD"]],
    ]);
    const alias = aliases.get(title);
    if (!Array.isArray(result.items)) throw Error("invalid_search_response");
    const matches = result.items.filter(row => normalize(row.title) === title ||
      (alias && normalize(row.title) === alias[0]));
    if (matches.length !== 1) return null;
    if (alias && matches[0].seriesId !== alias[1]) return null;
    if (!englishID.test(matches[0].seriesId) ||
        typeof matches[0].id !== "string" || !matches[0].id.startsWith(matches[0].seriesId + "/") ||
        !/^[^/?#]+$/.test(matches[0].id.slice(27))) throw Error("edition_unavailable");
    const data = await englishGet("chapters?id=" + encoded(matches[0].id));
    if (data.seriesId !== matches[0].seriesId) throw Error("invalid_chapter_ownership");
    const seen = new Set();
    if (!Array.isArray(data.items) || data.items.length > 10000) throw Error("invalid_chapter_response");
    return data.items.map(row => {
      if (!englishID.test(row.id) || seen.has(row.id) || !Number.isFinite(row.number)) throw Error("invalid_chapter_response");
      seen.add(row.id);
      return { id: "wc-en-" + row.id, editionID: edition.editionID, language: edition.language,
        title: row.title, number: row.number, pageCount: row.pageCount };
    }).sort((a,b) => a.number - b.number);
  }
  async function extractChapters(workID, options) {
    const operation = budget();
    const details = await get(BASE + "/works/" + encoded(workID), operation);
    const edition = (details.availableEditions || []).find(e => e.editionID === (options ? options.editionID : details.defaultEditionID));
    if (!edition || (options && options.language !== edition.language)) throw Error("edition_unavailable");
    if (/^en(?:-|$)/i.test(edition.language)) {
      const preferred = await englishChapters(details, edition);
      if (preferred !== null) return preferred;
      // No unique provider series. Only the requested work's actual English archive edition is eligible.
      if (details.workID !== workID) throw Error("invalid_chapter_ownership");
    }
    for (let restart = 0; restart <= 1; restart++) {
    const rows = [], ids = new Set(), cursors = new Set();
    let cursor = null, revision = null;
    try { while (true) {
      const data = await get(BASE + "/works/" + encoded(details.workID) + "/editions/" + encoded(edition.editionID) + "/chapters?limit=1000&language=" + encoded(edition.language) + (cursor ? "&cursor=" + encoded(cursor) : ""), operation);
      if (!Array.isArray(data.items) || typeof data.revision !== "string") throw Error("invalid_chapter_response");
      if (revision && revision !== data.revision) { const error = Error("revision_changed"); error.code = "revision_changed"; throw error; }
      revision = data.revision;
      for (const row of data.items) {
        if (typeof row.id !== "string" || !row.id || row.id.startsWith("wc-en-") || ids.has(row.id) || row.editionID !== edition.editionID || row.language !== edition.language) throw Error("invalid_chapter_ownership");
        ids.add(row.id); rows.push(row);
      }
      if (rows.length > 10000) throw Error("chapter_list_too_large");
      if (data.complete === true && data.nextCursor === null) return rows;
      if (data.complete !== false || typeof data.nextCursor !== "string" || !data.nextCursor || cursors.has(data.nextCursor)) throw Error("invalid_chapter_pagination");
      cursor = data.nextCursor; cursors.add(cursor);
    } } catch (error) { if (error.code !== "revision_changed" || restart === 1) throw error; }
    }
  }
  async function extractImages(chapterID) {
    if (String(chapterID).startsWith("wc-en-")) {
      const id = chapterID.slice(6);
      if (!englishID.test(id)) throw Error("invalid_chapter_ownership");
      const data = await englishGet("pages?id=" + encoded(id));
      if (data.chapterId !== id || !Array.isArray(data.pages) || !data.pages.length) throw Error("chapter_media_unavailable");
      return data.pages.map(url => {
        if (typeof url !== "string" || !/^https:\/\/(?:[a-z0-9-]+\.)+(?:planeptune\.us|lastation\.us|lowee\.us|lowee\.space|compsci88\.com|weebcentral\.com)\//i.test(url)) throw Error("invalid_asset_descriptor");
        return { url, headers: { Referer: "https://weebcentral.com/", Accept: "image/*" } };
      });
    }
    const data = await get(BASE + "/chapters/" + encoded(chapterID) + "/assets");
    if (!Array.isArray(data.pages) || !data.pages.length) throw Error("chapter_media_unavailable");
    return data.pages.map((p, index) => {
      if (typeof p.url !== "string" || p.url !== ORIGIN + "/books/v1/assets/" + encoded(p.assetID) + "/" + encoded(p.assetRevision) || p.pageIndex !== index ||
          !/^[a-f0-9]{64}$/.test(p.sha256) || !Number.isSafeInteger(p.byteCount) || p.byteCount < 1) throw Error("invalid_asset_descriptor");
      return { ...p, headers: {} };
    });
  }
  async function discoveryHome() {
    const data = await searchResults("", 1);
    return { sections: [{ id: "archive", title: "Archive", style: "poster", items: data.items }] };
  }
  async function discoveryFeed(feedID, page = 1) {
    if (!["archive", "popular", "latest"].includes(feedID)) throw Error("feed_unavailable");
    return searchResults("", page);
  }
  const handlers = { searchResults, extractDetails, extractChapters, extractImages, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
