"use strict";

(() => {
  const BASE_URL = "https://bookaudiobooks.com";
  const API_URL = `${BASE_URL}/wp-json/wp/v2`;
  const PAGE_SIZE = 20;
  const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
  const SOURCE_HOSTS = new Set(["bookaudiobooks.com"]);
  const MEDIA_HOSTS = new Set(["ipaudio6.com"]);
  const FEEDS = { latest: ["date", "desc"], catalogue: ["title", "asc"] };

  // Content safety. The site has one category ("Audiobook") and no rating data, and it
  // carries a few sexually explicit titles. The filter is fail-closed: only posts whose
  // IDs were reviewed by hand (the full 365-title catalogue at build time) are shown, any
  // post that appears later stays hidden until reviewed, and reviewed posts with sexual or
  // erotic content are in the blocked set. A keyword check on title/tags is a second net.
  const REVIEWED_POST_IDS = new Set([
    35,38,41,44,47,50,53,56,59,62,65,71,75,79,96,99,102,105,108,111,114,117,120,123,126,129,132,135,141,147,156,159,162,165,168,171,178,181,187,193,196,199,202,205,209,212,215,218,221,224,227,230,234,237,240,246,250,253,256,259,262,265,268,272,275,281,284,287,293,297,300,303,306,309,312,315,318,324,327,330,333,342,345,348,351,354,357,361,364,367,370,376,379,382,385,388,391,397,402,411,417,420,426,432,438,441,444,451,453,456,459,468,471,476,483,486,492,495,500,503,509,512,515,521,525,528,531,538,541,548,551,562,568,574,580,583,589,592,595,598,601,604,607,610,619,622,628,631,637,640,645,648,651,654,657,686,695,698,705,717,720,732,736,739,742,745,748,751,754,757,764,770,773,776,779,785,788,791,794,797,800,803,1031,1034,1037,1040,1043,1049,1052,1055,1058,1061,1064,1067,1070,1073,1076,1085,1088,1094,1097,1104,1110,1113,1116,1123,1126,1132,1135,1138,1144,1147,1150,1153,1161,1170,1173,1176,1179,1182,1188,1194,1197,1206,1214,1217,1220,1223,1230,1233,1241,1245,1248,1251,1254,1258,1261,1267,1271,1274,1277,1286,1289,1295,1301,1304,1311,1314,1320,1323,1326,1329,1332,1335,1339,1342,1349,1352,1355,1358,1361,1364,1371,1374,1386,1389,1392,1398,1401,1407,1410,1414,1417,1420,1423,1426,1429,1432,1435,1456,1459,1462,1465,1468,1471,1475,1481,1499,1502,1506,1512,1518,1524,1531,1534,1694,1697,1700,1706,1709,1712,1721,1724,1727,1733,1736,1739,1742,1748,1754,1760,1767,1770,1779,1782,1785,1788,1794,1800,1806,1813,1816,1819,1822,1825,1828,1831,1834,1837,1840,1846,1849,1852,1855,1858,1862,1868,1871,1874,1883,1886,1889,1892,1895,1899,1902,1909,1915,1921,1924,1927,1930,1933,1936,1939,1942,1948,1956,1968,1974,1977,1980,1986,1989,1992
  ]);
  const BLOCKED_POST_IDS = new Set([
    38,56,59,199,202,215,515,538,580,598,645,698,1058,1110,1173,1251,1407,1948
  ]);
  const EXCLUDED_CONTENT = /18\+|\b(?:adult(?:s)?|mature|explicit|erotic(?:a)?|smut|nsfw|harem|yaoi|yuri|ecchi|hentai|porn\w*|bdsm|fifty shades)\b|\bsex\b/i;

  function text(value) {
    return String(value == null ? "" : value).trim();
  }

  function decodeHTML(value) {
    return text(value)
      .replace(/&nbsp;/gi, " ")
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

  function safeURL(value, hosts) {
    if (!text(value)) return null;
    try {
      const url = new URL(decodeHTML(value), BASE_URL);
      if (url.protocol !== "https:") return null;
      const host = url.hostname.toLowerCase();
      if (![...hosts].some((allowed) => host === allowed || host.endsWith(`.${allowed}`))) return null;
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
    normalized.searchParams.delete("_");
    return normalized.toString();
  }

  function attribute(tag, name) {
    const pattern = new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`, "i");
    return pattern.exec(tag)?.[1] || "";
  }

  function header(response, name) {
    if (typeof response?.headers?.get === "function") return response.headers.get(name);
    const key = Object.keys(response?.headers || {}).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
    return key ? response.headers[key] : "";
  }

  async function request(url) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error("BookAudiobooks requires fetchv2.");
    const response = await globalThis.fetchv2(
      url,
      { Accept: "application/json", "Accept-Language": "en-US,en;q=0.9" },
      "GET",
      null,
      { followRedirects: true, maxBytesHint: MAX_RESPONSE_BYTES, responseClass: "json" },
    );
    const status = Number(response?.status || 0);
    if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
      throw new Error(`BookAudiobooks request failed with HTTP ${status || "error"}.`);
    }
    if (response.bodyDropped) throw new Error("BookAudiobooks response exceeded the module limit.");
    const body = typeof response.body === "string" ? response.body : "";
    if (!body.trim()) throw new Error("BookAudiobooks returned an empty response.");
    let payload;
    try { payload = JSON.parse(body); } catch (_) { throw new Error("BookAudiobooks returned invalid JSON (possible challenge page)."); }
    return { payload, response };
  }

  function idForPost(id) {
    return `bookaudiobooks:post:${postNumber(id)}`;
  }

  function postNumber(value) {
    const raw = text(value);
    const match = raw.match(/^(?:bookaudiobooks:post:)?(\d{1,9})$/i) || raw.match(/\/wp-json\/wp\/v2\/posts\/(\d{1,9})/i);
    if (!match || Number(match[1]) < 1) throw new Error("Invalid BookAudiobooks title ID.");
    return Number(match[1]);
  }

  function trackID(postID, number) {
    return `bookaudiobooks:track:${postNumber(postID)}:${number}`;
  }

  function trackReference(value) {
    const match = text(value).match(/^bookaudiobooks:track:(\d{1,9}):(\d{1,5})$/i);
    if (!match || Number(match[1]) < 1 || Number(match[2]) < 1) throw new Error("Invalid BookAudiobooks chapter ID.");
    return { postID: Number(match[1]), number: Number(match[2]) };
  }

  function termsFor(post) {
    const terms = post?._embedded?.["wp:term"] || [];
    return [...new Set(terms.flat().map((term) => stripHTML(term?.name)).filter(Boolean))];
  }

  function splitTitle(raw) {
    const cleaned = stripHTML(raw)
      .replace(/\s*PASITIKRINT AUDIO\s*$/i, "")
      .replace(/\s+Audiobook\s*$/i, "")
      .trim();
    const parts = cleaned.split(/\s+[\u2013\u2014-]\s+/);
    if (parts.length >= 2 && parts[0].length <= 60) {
      return { author: parts[0].trim(), title: parts.slice(1).join(" - ").trim() || cleaned };
    }
    return { author: "", title: cleaned };
  }

  function isAllowedPost(post) {
    const id = Number(post?.id);
    if (!Number.isInteger(id) || !REVIEWED_POST_IDS.has(id) || BLOCKED_POST_IDS.has(id)) return false;
    const labels = [stripHTML(post?.title?.rendered), ...termsFor(post)].join(" ");
    return !EXCLUDED_CONTENT.test(labels);
  }

  function imageFor(post) {
    const media = post?._embedded?.["wp:featuredmedia"]?.[0];
    return safeURL(media?.source_url, SOURCE_HOSTS);
  }

  function itemFor(post) {
    if (!isAllowedPost(post)) return null;
    const url = safeURL(post?.link, SOURCE_HOSTS);
    if (!url) return null;
    const { author, title } = splitTitle(post?.title?.rendered);
    return {
      id: idForPost(post.id),
      href: url,
      url,
      title: title || `BookAudiobooks ${post.id}`,
      image: imageFor(post),
      description: "",
      author,
      genres: [],
    };
  }

  function listURL(params) {
    const url = new URL(`${API_URL}/posts`);
    url.searchParams.set("per_page", String(PAGE_SIZE));
    url.searchParams.set("_embed", "wp:featuredmedia,wp:term");
    url.searchParams.set("_fields", "id,link,title,_embedded,_links");
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return url.toString();
  }

  async function listPosts(params, page) {
    const requestedPage = Math.max(1, Math.floor(Number(page) || 1));
    const { payload, response } = await request(listURL({ ...params, page: String(requestedPage) }));
    if (!Array.isArray(payload)) throw new Error("BookAudiobooks returned an unexpected listing.");
    const items = payload.map(itemFor).filter(Boolean);
    const totalPages = Number(header(response, "x-wp-totalpages"));
    return { items, hasMore: Number.isFinite(totalPages) && totalPages > 0 ? requestedPage < totalPages : payload.length === PAGE_SIZE };
  }

  async function searchResults(query, page = 1) {
    const value = typeof query === "string" ? query.trim() : "";
    if (value.startsWith("__feed:")) {
      const [orderby, order] = FEEDS[value.slice(7)] || FEEDS.latest;
      return listPosts({ orderby, order }, page);
    }
    if (!value) return listPosts({ orderby: "date", order: "desc" }, page);
    return listPosts({ search: value.slice(0, 120), orderby: "relevance" }, page);
  }

  async function fetchPost(id) {
    const postID = postNumber(id);
    const { payload } = await request(`${API_URL}/posts/${postID}?_embed=wp:featuredmedia,wp:term`);
    if (!payload || Number(payload.id) !== postID) throw new Error("BookAudiobooks title was not found.");
    if (!isAllowedPost(payload)) throw new Error("BookAudiobooks title is excluded by the content-safety filter.");
    return payload;
  }

  function tracksFromHTML(html, postID) {
    const output = [];
    const seen = new Set();
    for (const block of String(html || "").matchAll(/<audio\b[^>]*>([\s\S]*?)<\/audio>/gi)) {
      const tags = [...block[1].matchAll(/<(?:source|a)\b([^>]*)>/gi)].map((match) => match[1] || "");
      const source = tags.map((tag) => mediaURL(attribute(tag, "src") || attribute(tag, "href"))).find(Boolean);
      if (!source || seen.has(source)) continue;
      seen.add(source);
      const number = output.length + 1;
      output.push({ number, url: source, title: `Track ${number}`, id: trackID(postID, number) });
    }
    return output;
  }

  function descriptionFromHTML(html) {
    const collapsed = /collapseomatic_content[^>]*>([\s\S]*)$/i.exec(String(html || ""))?.[1] || "";
    const paragraph = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(collapsed)?.[1] || "";
    const value = stripHTML(paragraph).replace(/\s+/g, " ");
    return value.length > 700 ? `${value.slice(0, 697).trimEnd()}...` : value;
  }

  async function extractDetails(id) {
    const post = await fetchPost(id);
    const tracks = tracksFromHTML(post.content?.rendered, post.id);
    const item = itemFor(post);
    return {
      ...item,
      description: descriptionFromHTML(post.content?.rendered),
      authors: item.author ? [item.author] : [],
      status: "Unknown",
      chapterCount: tracks.length,
      genres: ["Audiobook"],
    };
  }

  async function extractChapters(id) {
    const post = await fetchPost(id);
    const tracks = tracksFromHTML(post.content?.rendered, post.id);
    if (!tracks.length) throw new Error("BookAudiobooks returned no playable public audio tracks.");
    const href = safeURL(post.link, SOURCE_HOSTS);
    return tracks.map((track) => ({ id: track.id, href, url: track.id, title: track.title, number: track.number }));
  }

  async function extractAudio(id) {
    const reference = trackReference(id);
    const post = await fetchPost(reference.postID);
    const track = tracksFromHTML(post.content?.rendered, post.id).find((candidate) => candidate.number === reference.number);
    if (!track) throw new Error("BookAudiobooks chapter was not found.");
    return {
      tracks: [{
        id: track.id,
        title: track.title,
        url: track.url,
        format: "mp3",
        fileName: `bookaudiobooks-${reference.postID}-${reference.number}.mp3`,
        part: reference.number,
        track: reference.number,
        language: "en",
      }],
    };
  }

  async function discoveryHome() {
    const latest = await searchResults("__feed:latest", 1);
    const catalogue = await searchResults("__feed:catalogue", 1);
    return {
      sections: [
        { id: "latest", title: "Latest audiobooks", items: latest.items },
        { id: "catalogue", title: "Audiobooks A-Z", items: catalogue.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const id = String(feedID || "latest").toLowerCase();
    if (id === "popular") return searchResults("__feed:latest", page);
    if (!FEEDS[id]) throw new Error("BookAudiobooks feed is not supported.");
    return searchResults(`__feed:${id}`, page);
  }

  const handlers = { searchResults, extractDetails, extractChapters, extractAudio, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
