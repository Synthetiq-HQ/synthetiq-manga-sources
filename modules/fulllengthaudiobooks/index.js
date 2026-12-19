"use strict";

(() => {
  const NAME = "FullLengthAudiobooks";
  const BASE_URL = "https://fulllengthaudiobooks.com";
  const API_URL = `${BASE_URL}/wp-json/wp/v2`;
  const PAGE_SIZE = 20;
  const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
  const SOURCE_HOSTS = ["fulllengthaudiobooks.com"];
  const IMAGE_HOSTS = ["fulllengthaudiobooks.com", "images-na.ssl-images-amazon.com", "images-eu.ssl-images-amazon.com"];
  const MEDIA_HOSTS = ["ipaudio.club", "ipaudio4.com", "ipaudio5.com", "ipaudio6.com"];

  // The site mixes adult/romance titles into generic "Audio Books"/"Audiobooks"
  // categories, so the filter is fail-closed: a title is only listed when it
  // carries at least one known non-romance genre category, carries no blocked
  // category, and no sexual/adult keyword appears in its title, terms or blurb.
  // Titles that only have the generic categories are hidden (rating unknown).
  const GENRES = {
    2330: "Action", 2331: "Adventure", 2310: "Business", 2348: "Children", 2302: "Classic", 2364: "Crime",
    2297: "Fantasy", 2306: "Historical Fiction", 2324: "History", 2341: "Horror", 2492: "Humor",
    2329: "Philosophy", 2298: "Sci-Fi", 2299: "Science", 2315: "Self-help", 2371: "Short Story",
    2365: "Spiritual & Religious", 2333: "Sports", 3284: "Star Wars", 540: "Warhammer", 2323: "Westerns",
    2312: "Autobiography & Biographies", 2321: "Mystery", 2309: "Thriller", 2296: "Literary",
  };
  const SAFE_CATEGORY_IDS = Object.keys(GENRES).map(Number);
  const BLOCKED_CATEGORY_IDS = [2305, 2308, 2338]; // Adults, Romance, Paranormal
  const EXCLUDED_CONTENT = new RegExp(
    "18\\s*\\+|\\b(?:adults?|mature|explicit|nsfw|xxx|hentai|ecchi|harem|yaoi|yuri|smut\\w*|porn\\w*|erotic\\w*|erotica|"
    + "sex\\w*|bdsm|kink\\w*|fetish\\w*|orgasm\\w*|nude|naked|virgin\\w*|lust\\w*|seduc\\w*|seduction|steamy|spicy|naughty|"
    + "dirty|filthy|taboo|temptation|tempt\\w*|mistress|bad\\s*boy|billionaire|daddy|dominat\\w*|submissi\\w*|"
    + "step-?(?:brother|sister|dad|mom|father|mother)|fifty\\s+shades|dark\\s+romance|romance|romantic|lover\\w*|"
    + "affair|hookup|one[- ]night|breed\\w*|desire|intimacy|adulter\\w*|superior\\s+man|bodice|spank\\w*|escort|stripper|playboy|tease)\\b",
    "i",
  );
  // Authors whose catalogues are predominantly erotic or sexually explicit; matched against the title and tag names.
  const EXCLUDED_AUTHORS = new RegExp(
    "\\b(?:laurell\\s+k\\.?\\s+hamilton|karina\\s+halle|karen\\s+marie\\s+moning|j\\.?\\s*r\\.?\\s+ward|sylvia\\s+day|e\\.?\\s*l\\.?\\s+james|"
    + "tijan|penelope\\s+ward|vi\\s+keeland|kristen\\s+ashley|meghan\\s+march|colleen\\s+hoover|jennifer\\s+l\\.?\\s+armentrout|"
    + "sarah\\s+j\\.?\\s+maas|christina\\s+lauren|lauren\\s+blakely|jodi\\s+ellen\\s+malpas|sherrilyn\\s+kenyon|charlaine\\s+harris|"
    + "lisa\\s+kleypas|nora\\s+roberts|julia\\s+quinn|anne\\s+rice|a\\.?\\s*n\\.?\\s+roquelaure|jeaniene\\s+frost|kresley\\s+cole|lara\\s+adrian|"
    + "gena\\s+showalter|christine\\s+feehan|nalini\\s+singh|elle\\s+kennedy|abbi\\s+glines|kendall\\s+ryan|mariana\\s+zapata|rebecca\\s+yarros|"
    + "lorelei\\s+james|maya\\s+banks|pepper\\s+winters|cora\\s+reilly|emma\\s+scott|sarah\\s+brianne|vi\\s+keeland|ruthie\\s+knox|"
    + "helen\\s+hoang|emily\\s+henry|ali\\s+hazelwood|talia\\s+hibbert|tessa\\s+bailey|katee\\s+robert|k\\.?\\s*f\\.?\\s+breene)\\b",
    "i",
  );
  const FEEDS = {
    latest: { title: "Latest audiobooks", categories: null },
    fantasy: { title: "Fantasy", categories: [2297] },
    "sci-fi": { title: "Sci-Fi", categories: [2298] },
    mystery: { title: "Mystery", categories: [2321] },
    thriller: { title: "Thriller", categories: [2309] },
    horror: { title: "Horror", categories: [2341] },
    classic: { title: "Classics", categories: [2302] },
    history: { title: "History", categories: [2324] },
    "self-help": { title: "Self-help", categories: [2315] },
    children: { title: "Children", categories: [2348] },
    warhammer: { title: "Warhammer", categories: [540] },
    "star-wars": { title: "Star Wars", categories: [3284] },
  };
  const HOME_FEEDS = ["latest", "fantasy", "sci-fi", "mystery", "classic", "history"];

  function text(value) {
    return String(value == null ? "" : value).trim();
  }

  function decodeHTML(value) {
    return text(value)
      .replace(/&nbsp;/gi, " ")
      .replace(/&#8211;|&ndash;/gi, "-")
      .replace(/&#8212;|&mdash;/gi, "-")
      .replace(/&#8217;|&#8216;|&rsquo;|&lsquo;/gi, "'")
      .replace(/&#8220;|&#8221;|&ldquo;|&rdquo;/gi, '"')
      .replace(/&amp;/gi, "&")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
      .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)));
  }

  function stripHTML(value) {
    return decodeHTML(String(value == null ? "" : value).replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " "))
      .replace(/[ \t]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }

  function hostAllowed(host, hosts) {
    return hosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
  }

  function safeURL(value, hosts) {
    if (!text(value)) return null;
    try {
      const url = new URL(decodeHTML(value), BASE_URL);
      if (url.protocol !== "https:") return null;
      if (!hostAllowed(url.hostname.toLowerCase(), hosts)) return null;
      url.hash = "";
      return url.toString();
    } catch (_) {
      return null;
    }
  }

  function mediaURL(value) {
    const url = safeURL(value, MEDIA_HOSTS);
    if (!url) return null;
    const normalized = new URL(url);
    if (!/\.mp3$/i.test(normalized.pathname)) return null;
    normalized.search = "";
    return normalized.toString();
  }

  function attribute(tag, name) {
    const match = new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag);
    return match ? match[1] : "";
  }

  function header(response, name) {
    if (typeof response?.headers?.get === "function") return response.headers.get(name);
    const key = Object.keys(response?.headers || {}).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
    return key ? response.headers[key] : "";
  }

  function responseBody(response) {
    if (response?.bodyDropped) throw new Error(`${NAME} response exceeded the module limit.`);
    const body = typeof response?.body === "string" ? response.body : "";
    if (!body.trim()) throw new Error(`${NAME} returned an empty response.`);
    return body;
  }

  async function request(url) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${NAME} requires fetchv2.`);
    const response = await globalThis.fetchv2(
      url,
      { Accept: "application/json", "Accept-Language": "en-US,en;q=0.9" },
      "GET",
      null,
      { followRedirects: true, maxBytesHint: MAX_RESPONSE_BYTES, responseClass: "json" },
    );
    const status = Number(response?.status || 0);
    if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
      throw new Error(`${NAME} request failed with HTTP ${status || "error"}.`);
    }
    const body = responseBody(response);
    if (/^\s*</.test(body)) throw new Error(`${NAME} returned a web page instead of API data (possible bot check).`);
    try {
      return { payload: JSON.parse(body), response };
    } catch (_) {
      throw new Error(`${NAME} returned invalid JSON.`);
    }
  }

  function postNumber(value) {
    const raw = text(value);
    if (/^\d+$/.test(raw)) {
      const numeric = Number(raw);
      if (Number.isSafeInteger(numeric) && numeric > 0 && numeric <= 999999999) return numeric;
    }
    const match = raw.match(/^fulllengthaudiobooks:post:(\d+)$/i) || raw.match(/\/wp-json\/wp\/v2\/posts\/(\d+)/i);
    if (!match || Number(match[1]) < 1) throw new Error(`Invalid ${NAME} title ID.`);
    return Number(match[1]);
  }

  function idForPost(id) {
    return `fulllengthaudiobooks:post:${postNumber(id)}`;
  }

  function trackID(postID, number) {
    return `fulllengthaudiobooks:track:${postNumber(postID)}:${number}`;
  }

  function trackReference(value) {
    const match = text(value).match(/^fulllengthaudiobooks:track:(\d+):(\d+)$/i);
    if (!match || Number(match[1]) < 1 || Number(match[2]) < 1) throw new Error(`Invalid ${NAME} chapter ID.`);
    return { postID: Number(match[1]), number: Number(match[2]) };
  }

  function termsFor(post) {
    const terms = post?._embedded?.["wp:term"] || [];
    return [...new Set(terms.flat().map((term) => stripHTML(term?.name)).filter(Boolean))];
  }

  function categoryIDs(post) {
    return (Array.isArray(post?.categories) ? post.categories : []).map(Number).filter(Number.isInteger);
  }

  function genresFor(post) {
    return categoryIDs(post).map((id) => GENRES[id]).filter(Boolean);
  }

  function tagsFor(post) {
    const terms = (post?._embedded?.["wp:term"] || []).flat();
    return [...new Set(terms.filter((term) => term?.taxonomy === "post_tag").map((term) => stripHTML(term?.name)).filter(Boolean))];
  }

  function isAllowedPost(post) {
    const ids = categoryIDs(post);
    if (!ids.length) return false;
    if (ids.some((id) => BLOCKED_CATEGORY_IDS.includes(id))) return false;
    if (!ids.some((id) => SAFE_CATEGORY_IDS.includes(id))) return false;
    const labels = [stripHTML(post?.title?.rendered), ...termsFor(post), stripHTML(post?.excerpt?.rendered)].join(" ");
    return !EXCLUDED_CONTENT.test(labels) && !EXCLUDED_AUTHORS.test(labels);
  }

  function cleanTitle(raw) {
    let title = stripHTML(raw);
    title = title.replace(/\s*[-|(]?\s*(?:full\s+)?audio\s?books?\b.*$/i, "").trim();
    title = title.replace(/\s+free\s*$/i, "").trim();
    return title || stripHTML(raw);
  }

  function splitTitle(raw) {
    const cleaned = cleanTitle(raw);
    const match = cleaned.match(/^(.{2,60}?)\s+-\s+(.+)$/);
    if (match) return { author: match[1].trim(), title: match[2].trim() };
    return { author: "", title: cleaned };
  }

  function coverFor(post) {
    const html = String(post?.content?.rendered || "");
    const match = /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i.exec(html);
    const fromContent = match ? safeURL(match[1], IMAGE_HOSTS) : null;
    return fromContent || safeURL(post?._embedded?.["wp:featuredmedia"]?.[0]?.source_url, IMAGE_HOSTS);
  }

  function itemFor(post) {
    const number = Number(post?.id);
    if (!Number.isInteger(number) || number < 1) return null;
    if (!isAllowedPost(post)) return null;
    const url = safeURL(post?.link, SOURCE_HOSTS);
    if (!url) return null;
    const parts = splitTitle(post?.title?.rendered);
    return {
      id: idForPost(number),
      href: url,
      url,
      title: parts.title || `${NAME} ${number}`,
      image: coverFor(post),
      description: stripHTML(post?.excerpt?.rendered).slice(0, 600),
      author: parts.author,
      genres: genresFor(post),
    };
  }

  function listURL(query, page, categories) {
    const url = new URL(`${API_URL}/posts`);
    url.searchParams.set("per_page", String(PAGE_SIZE));
    url.searchParams.set("page", String(page));
    url.searchParams.set("_embed", "wp:term");
    url.searchParams.set("orderby", "date");
    url.searchParams.set("order", "desc");
    url.searchParams.set("categories", (categories && categories.length ? categories : SAFE_CATEGORY_IDS).join(","));
    url.searchParams.set("categories_exclude", BLOCKED_CATEGORY_IDS.join(","));
    if (query) url.searchParams.set("search", query.slice(0, 120));
    return url.toString();
  }

  async function listPosts(query, page, categories) {
    const requestedPage = Math.max(1, Math.floor(Number(page) || 1));
    let result;
    try {
      result = await request(listURL(query, requestedPage, categories));
    } catch (error) {
      // WordPress answers 400 rest_post_invalid_page_number past the last page.
      if (requestedPage > 1 && /HTTP 400/.test(String(error?.message))) return { items: [], hasMore: false };
      throw error;
    }
    if (!Array.isArray(result.payload)) throw new Error(`${NAME} returned an unexpected listing.`);
    const items = result.payload.map(itemFor).filter(Boolean);
    const totalPages = Number(header(result.response, "x-wp-totalpages"));
    return { items, hasMore: Number.isFinite(totalPages) && totalPages > 0 ? requestedPage < totalPages : result.payload.length === PAGE_SIZE };
  }

  async function searchResults(query, page = 1) {
    const raw = typeof query === "string" ? query : text(query?.text);
    const value = text(raw);
    if (value.startsWith("__feed:")) return discoveryFeed(value.slice(7) || "latest", page);
    if (value && EXCLUDED_CONTENT.test(value)) return { items: [], hasMore: false };
    return listPosts(value, page, null);
  }

  async function fetchPost(id) {
    const number = postNumber(id);
    const url = `${API_URL}/posts/${number}?_embed=wp:term`;
    const { payload } = await request(url);
    if (!payload || Number(payload.id) !== number) throw new Error(`${NAME} title was not found.`);
    if (!isAllowedPost(payload)) throw new Error(`${NAME} title is excluded by the content-safety filter.`);
    return payload;
  }

  function tracksFromHTML(html, postID) {
    const output = [];
    const seen = new Set();
    const blocks = [...String(html || "").matchAll(/<audio\b[^>]*>([\s\S]*?)<\/audio>/gi)];
    for (const block of blocks) {
      const tags = [...block[1].matchAll(/<(?:source|a)\b([^>]*)>/gi)].map((match) => match[1] || "");
      const source = tags.map((tag) => mediaURL(attribute(tag, "src") || attribute(tag, "href"))).find(Boolean);
      if (!source || seen.has(source)) continue;
      seen.add(source);
      const number = output.length + 1;
      output.push({ number, url: source, title: `Part ${number}`, id: trackID(postID, number) });
    }
    return output;
  }

  async function extractDetails(id) {
    const post = await fetchPost(id);
    const item = itemFor(post);
    if (!item) throw new Error(`${NAME} title is excluded by the content-safety filter.`);
    const tracks = tracksFromHTML(post.content?.rendered, post.id);
    return {
      ...item,
      authors: item.author ? [item.author] : tagsFor(post).slice(0, 1),
      status: "Completed",
      chapterCount: tracks.length,
    };
  }

  async function extractChapters(id) {
    const post = await fetchPost(id);
    const tracks = tracksFromHTML(post.content?.rendered, post.id);
    if (!tracks.length) throw new Error(`${NAME} returned no playable public audio tracks.`);
    const href = safeURL(post.link, SOURCE_HOSTS);
    return tracks.map((track) => ({ id: track.id, href, url: track.id, title: track.title, number: track.number }));
  }

  async function extractAudio(id) {
    const reference = trackReference(id);
    const post = await fetchPost(reference.postID);
    const track = tracksFromHTML(post.content?.rendered, post.id).find((candidate) => candidate.number === reference.number);
    if (!track) throw new Error(`${NAME} chapter was not found.`);
    return {
      tracks: [{
        id: track.id,
        title: track.title,
        url: track.url,
        format: "mp3",
        fileName: `fulllengthaudiobooks-${reference.postID}-${reference.number}.mp3`,
        part: reference.number,
        track: reference.number,
        language: "en",
      }],
    };
  }

  async function discoveryHome() {
    const sections = [];
    for (const feedID of HOME_FEEDS) {
      const feed = await listPosts("", 1, FEEDS[feedID].categories);
      if (feed.items.length) sections.push({ id: feedID, title: FEEDS[feedID].title, items: feed.items });
    }
    if (!sections.length) throw new Error(`${NAME} discovery returned no titles.`);
    return { sections };
  }

  async function discoveryFeed(feedID, page = 1) {
    const key = text(feedID || "latest").toLowerCase();
    const feed = key === "popular" || key === "catalogue" ? FEEDS.latest : FEEDS[key];
    if (!feed) throw new Error(`${NAME} feed is not supported.`);
    return listPosts("", page, feed.categories);
  }

  const handlers = { searchResults, extractDetails, extractChapters, extractAudio, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
