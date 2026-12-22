"use strict";

(() => {
  const BASE_URL = "https://mangarw.com";
  const SITE = "Manga Raw";
  const PAGE_HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    Referer: `${BASE_URL}/`,
  };
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    Referer: `${BASE_URL}/`,
  };
  const IMAGE_HOSTS = new Set(["storage.mangabuzz.org", "cdn.mangaraw123.com"]);
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_SPACING = 1000;
  const GET_CACHE_TTL = 45_000;
  const VERDICT_TTL = 6 * 60 * 60 * 1000;
  const VERDICT_MAX = 300;
  // Live series-page checks allowed per list/search call for titles the
  // snapshot does not know; any further unknown title is hidden.
  const LOOKUP_BUDGET = 5;
  const getCache = new Map();
  const verdicts = new Map();
  let lastRequestAt = 0;

  // Content gate. The site tags every series with genres on its own page.
  // A series is shown only when that page lists at least one genre, none of
  // them is in the blocked list, nothing in its title/description is an adult
  // marker, and the page shows no age warning. Genre ids (site filter ids):
  // 6 Harem, 10 Ecchi, 27 Yuri, 29 Yaoi, 32 Mature.
  const BLOCKED_GENRE_IDS = new Set(["6", "10", "27", "29", "32"]);
  const BLOCKED_GENRE_NAMES = new Set([
    "harem", "ecchi", "yuri", "yaoi", "mature", "adult", "hentai", "smut", "erotica", "lolicon", "shotacon",
  ]);
  const ADULT_TEXT_PATTERN = new RegExp([
    "hentai|porn|nsfw|erotic|\\bsex|smut|ecchi|lolicon|shotacon|\\bloli\\b|\\bshota\\b|r-?18|\\b18\\s*\\+|\\badult|netorare|\\bntr\\b|yaoi|\\byuri\\b|doujin|\\bBL\\b|\\bAV\\b",
    "ヘンタイ|変態|エロ|えろ|エッチ|えっち|成人向|18禁|Ｒ１８|官能|淫|凌辱|陵辱|調教|寝取|ＮＴＲ|ハーレム|人妻|ロリ|ショタ|幼女",
    "おっぱい|乳首|巨乳|爆乳|セックス|性奴隷|性欲|ラブホ|オチンチン|ちんちん|ちんこ|まんこ|中出し|犯され|痴漢|ＢＬ|ボーイズラブ",
    "ふたなり|触手|媚薬|絶頂|子宮|風俗|セフレ|アダルト|ソープ|夜這い|生ハメ|オナニー|オナホ|ビッチ|寝取り|不倫|愛人|パパ活",
    "スケベ|すけべ|性的|性行為|性交|性処理|性癖|性感|性教育|貧乳|乳房|カラダ|身体目当て|体目当て|貞操|×××|✕✕✕|痴|濡れ|抱かれ|夜伽|性奴|寝取|発情|媚|絶倫|欲求不満|童貞|処女|肉体関係|体の関係|身体の関係|エッチ|淫乱|情事|愛撫|喘|孕ま|種付け|セクハラ|ヌード|ＮＴＲ|ＮＴＲ|\\bNTR\\b|ムラムラ|チ○|ち○|○ンコ|マ○コ",
  ].join("|"), "i");

  // SNAPSHOT-BEGIN
  // Reviewed 2026-12-22 against the site's own genre filters. Bitmaps are hex
  // strings indexed by the numeric series id (bit 0 of the first digit is id 0).
  // blocked: every series carried by a Harem, Ecchi, Yuri, Yaoi or Mature genre
  // listing plus any whose title matched this module's adult pattern.
  // known: every other series seen in the full catalogue listing.
  const SNAPSHOT = {
    blocked: "300050800400020200048620e05000288091344c002020609280001280080857402010304008400162a18004028440040200904141402d012202002080031000540110411210020100008148a217028242154008140100012410000c00100600b4aa0224118408392800001494060051044480e300480002880408800a058004410404c040881420039801100000000480040002040036010a421100808000b13f4012416009150800202001300912000080020000001200600002080829022408808820089a0041903b58524170000000045228180c4040830510200400801100200c10040020000000244a00c28a8100000806e1205d4b200080e22108e8221c0109180580095800102710057803412058080000040402009280544010640a0111c460100000490408061282004900d29603414028000c5000004405450506050180c0144985231081012060000d420028808100202ec7224380a140340a002010204100000084042090091d0200101000010001000a5a5719002200c19001302410b400401004080482164381058842c000030a90204f020021002084a18380200624cdd19ad79a0100203faa5006ba085eee50e0abbfafe7439fb7d82a3ca80f4e1f483e43a9690a7a8d5e071139fbda4bc5ccc3f918bdda7c38bb7ddf39fb71778c2fabad6d6befe54564d4745f86c07cb373f5be93b00f77c104b68361548ae36702001d0058c482cc4150441ad180071f36a399cb0040113a90c800b55e509bc7758be04e362efb7b8c577967890c1ca031028c30819128029180df018dc043011440882280028020442208000000002804008000401004000804000004000a0000809102020001800400011108000680020240460110000120011040001005001000000300016a403150000219000008046000001420020900000080414080087000848a41663080a20004020040908040080200904208800c000220488041000901032000904a000800800110108401000002c0010204000440500020080200400000008008020000058080000100220820008808024c90021000a04000a00010c45a0044911200800300008021013424074002a01880006a000200020280000201002a03839d420a0ac346081884090020014008120b1e000500149a010320c9aa341419c4107e00150708448898810005204d1890849f2862050811828e405023404164389409b0a14b011420c0831c420203920223542808111014008d2680000220281e78b061c088169138002d100140a140621004c200c0803417a02812300421000000408200210044080a0a642e38001007482804001c6202111041102203c71640000600288230088794020000960484008440a408206102c0003808008001000e8a1000801410220000050a000ac38208c15c024412cf4022821022026000005508080e10500083210a2501208018084800001c1902082301000a80081049000202090030801008d40000100021044000000800a0212080740010c214040401008090a1006204210400a0014000288000023224050010c7a210153704846090ac0c0240000020900408a1192300400088000400c4096d840400a20898c1008000020000404600c5029b0080050008031e401008580020000020006600000080002033838002986259c1c8270e85de8920009810048000200000ca0441002049ab00000400a008c0532c1100001000410120026088000a001a4a24405e800221ac0009820a00048090004d18240300000110020100010210011084411420815000482410aa224a00029000968090c000000202001a1000004000044028c00000002080010024249080003850a81110005e00880020408c108608003000040340200079200c08447234848500e4198000051000c0092830042221400080e24407b440682080001804000100000514841c40481204824800480200404511404004040100004040000001022090011101400181020092028024282004040c0000001000c00209c110000600000010013018220005004448840404110000082209000202608022481018000004004422a32210b00044102200a2423041402400010840b241000402001020000c8040680109d108c0020000400000000010008403017002040400840084044c000004040c5288000002108a06122044020740412004002000a14884a00020000a0400800c200304000288b104804a400000000000000400a10820808004804210004043002040008502046e00ca390202154048",
    known: "8250a810800098401203600110018304044c80004208400800011a004da0e400139964442001085805082001201ab222080402a40014002400c1050255b002050284800488204042111300000400001421601090000c150010248050050410000144105882302304847a100840482d06221b10040031546032411102009a108082b049000030408208000002004094110002c0040010c00020212a0265587000002205001004427156044840408000801015a1011048c90188cc2196e4004481135a00101001bb040c4021800e008460405085004480200000002490490201006000120a8000101818805080091421000c00004006020030860041000040108841000045085000000225c0e860003008400004900100b01986400000830800b010000200e82031168300a04008f230542028482004c100800100040000200000000000000a000000000000000000002000010400000000000000000000000000000000000000000000000000000000004000000102000000800000000000400000000000000000000000000000008000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000008000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000800000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000800000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000040000000200000000000000000000000000000000000000000000000000000000000000000021000000000000000000000000000080000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000008002380084a90090048504a02802400681281081202100012c24000b001000110580c044810a0100810040010fa90504000180cb200ab80c4281352980c05d8601508000008040001a000000020000020022f004808100918c80410020000040040b100980c400034000100020000182800007082008001ca019000002004084a408404010004401901000240032c8200644149d041c020a4000220080300008080040300100800000400000000000010000400000040000000000020000000000000001000020000000000000000000000000020000000000000000000000000000000002200000000000000000000004081d4000000003814c891282205080000001000005925110036082460891a00341081a81ca31d0490d49332602e93cb43d27e9b071e7cca421c1d00802800328c360c184408769bc2826ab8a113ca0b043d04a02006e6255134c9e284c805428103000428127388802620e1174c2661ad6087089d0680268260932518514484044a20b9c7d45f153cc7080a924718a2850c229de089032a08004041a4004cf02a9409a147c0a0585a95c3ed2001384605c062000e40600278014d09f880e30120600514e4018161803b15900c34c4c90c90e010311a587800b5007bd61180c1cce107a447080b1824a423752a1454c24111047312737c4805916401000000000000000000917f35c6fdfdeabf37",
  };
  // SNAPSHOT-END

  function bitmap(hex) {
    const bytes = new Uint8Array(Math.ceil(hex.length / 2));
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = parseInt(hex.substr(index * 2, 2), 16) || 0;
    }
    return bytes;
  }
  const BLOCKED_BITS = bitmap(SNAPSHOT.blocked);
  const KNOWN_BITS = bitmap(SNAPSHOT.known);
  function bitSet(bits, id) {
    const byte = bits[id >> 3];
    return byte !== undefined && ((byte >> (id & 7)) & 1) === 1;
  }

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
        .replace(/<svg\b[\s\S]*?<\/svg>/gi, " ")
        .replace(/<br\s*\/?\s*>/gi, "\n")
        .replace(/<[^>]+>/g, " "),
    )
      .replace(/[ \t\u00a0]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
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

  function looksLikeChallenge(html) {
    return /<title>\s*(?:Just a moment|Attention Required)/i.test(html)
      || /cf-challenge|challenge-platform|cf_chl_opt|turnstile/i.test(html);
  }

  async function fetchHTML(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") {
      throw new Error(`${SITE} requires the fetchv2 bridge.`);
    }
    const cached = options.noCache ? null : getCache.get(url);
    if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.body;
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1000 * (attempt - 1));
      const spacingWait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
      if (spacingWait > 0) await sleep(spacingWait);
      lastRequestAt = Date.now();
      let response = null;
      try {
        response = await globalThis.fetchv2(url, { ...PAGE_HEADERS }, "GET", null, {
          followRedirects: true,
          maxBytesHint: options.maxBytesHint || null,
          responseClass: "html",
        });
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        continue;
      }
      const status = Number(response && response.status);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        lastError = new Error(`${SITE} request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) {
        throw new Error(`${SITE} response was dropped: ${response.dropReason || "size policy"}.`);
      }
      const body = await responseText(response);
      if (!body) {
        lastError = new Error(`${SITE} returned an empty response.`);
        continue;
      }
      if (looksLikeChallenge(body)) {
        throw new Error(`${SITE} returned a bot-check page instead of content.`);
      }
      if (!options.noCache) {
        if (getCache.size >= 12) getCache.delete(getCache.keys().next().value);
        getCache.set(url, { at: Date.now(), body });
      }
      return body;
    }
    throw lastError || new Error(`${SITE} request failed.`);
  }

  // Strict RFC 3986 output: spaces, brackets, quotes, non-ASCII and any bare
  // "%" are percent-encoded; existing valid %XX escapes are kept.
  function strictURL(value) {
    return String(value)
      .replace(/%(?![0-9A-Fa-f]{2})/g, "%25")
      .replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/gu, (character) => {
        try { return encodeURIComponent(character); } catch (_) { return "%EF%BF%BD"; }
      });
  }

  function mediaURL(value) {
    const input = decodeEntities(String(value || "").trim());
    let absolute = "";
    if (input.startsWith("https://")) absolute = input;
    else if (input.startsWith("http://")) absolute = `https://${input.slice(7)}`;
    else if (input.startsWith("//")) absolute = `https:${input}`;
    else if (input.startsWith("/")) absolute = `${BASE_URL}${input}`;
    if (!absolute) return "";
    const url = strictURL(absolute);
    const host = (url.match(/^https:\/\/([^/?#:]+)/i) || [])[1];
    return host && (IMAGE_HOSTS.has(host.toLowerCase()) || host.toLowerCase() === "mangarw.com") ? url : "";
  }

  // Series reference: /manga/<slug>/<numeric id>. Only the numeric id carries
  // identity; the slug is cosmetic and is normalised to percent-encoding.
  function parseSeriesRef(value) {
    const input = String(value || "").trim();
    const match = input.match(/^(?:https:\/\/(?:www\.)?mangarw\.com)?\/?manga\/([^/?#]+)\/(\d{1,9})\/?(?:[?#].*)?$/i);
    if (!match) throw new Error(`Invalid ${SITE} series identifier.`);
    let slug = match[1];
    try { slug = decodeURIComponent(slug); } catch (_) { /* keep raw */ }
    if (/[\u0000-\u001f<>"\\]/.test(slug)) throw new Error(`Invalid ${SITE} series identifier.`);
    const id = Number(match[2]);
    return { id, slug, url: strictURL(`${BASE_URL}/manga/${slug}/${id}`) };
  }

  // Chapter reference: /read?id=<chapter id>&series=<series id>. The series
  // number binds the chapter to the title that passed the content gate.
  function parseChapterRef(value) {
    const input = String(value || "").trim();
    const match = input.match(/^(?:https:\/\/(?:www\.)?mangarw\.com)?\/?read\?id=(\d{1,10})&series=(\d{1,9})$/i);
    if (!match) throw new Error(`Invalid ${SITE} chapter identifier.`);
    const id = Number(match[1]);
    const series = Number(match[2]);
    return { id, series, url: `${BASE_URL}/read?id=${id}&series=${series}` };
  }

  function queryText(query) {
    if (query && typeof query === "object") return String(query.text || query.query || "");
    return String(query || "");
  }

  function maxPage(html) {
    let highest = 1;
    for (const entry of String(html).matchAll(/[?&]page=(\d+)/g)) highest = Math.max(highest, Number(entry[1]));
    return highest;
  }

  // Listing cards: <a href="/manga/slug/id" title="..."> ... <img data-src=cover>
  function parseCards(html) {
    const cards = [];
    const seen = new Set();
    const pattern = /<a href="(\/manga\/[^"]+\/\d+)" title="([^"]*)"[^>]*>\s*<div\b[^>]*>\s*<img\b[^>]*?\bdata-src="([^"]+)"/g;
    let match;
    while ((match = pattern.exec(html)) !== null) {
      let ref;
      try { ref = parseSeriesRef(decodeEntities(match[1])); } catch (_) { continue; }
      const title = stripHTML(match[2]);
      if (!title || seen.has(ref.id)) continue;
      seen.add(ref.id);
      cards.push({ id: ref.url, href: ref.url, title, image: mediaURL(match[3]), seriesID: ref.id });
    }
    return cards;
  }

  function publicCard(card) {
    return { id: card.id, href: card.href, title: card.title, image: card.image };
  }

  function chipGenres(html) {
    const start = html.search(/<h1\b/i);
    const end = html.search(/id="chapter-list"|<h3[^>]*>\s*チャプター/);
    const region = start >= 0 ? html.slice(start, end > start ? end : start + 20000) : "";
    return Array.from(region.matchAll(/<a\b[^>]*href="\/browse\?genres=(\d+)"[^>]*>([\s\S]*?)<\/a>/gi))
      .map((entry) => ({ id: entry[1], name: stripHTML(entry[2]) }))
      .filter((genre) => genre.name);
  }

  function parseTitle(html) {
    const raw = stripHTML((html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || "");
    return raw.replace(/\s+Raw\s+Free\s*$/i, "").trim();
  }

  function parseDescription(html) {
    const after = html.slice(Math.max(0, html.search(/<h1\b/i)));
    const match = after.match(/<p class="text-gray-400 text-sm[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
    return stripHTML(match ? match[1] : "");
  }

  // { ok, reason } from a series page. Fails closed on any missing evidence.
  function judgeSeries(html, ref) {
    const title = parseTitle(html);
    if (!title) return { ok: false, reason: "its title could not be read" };
    const genres = chipGenres(html);
    if (!genres.length) return { ok: false, reason: "its genres could not be read" };
    const blocked = genres.filter((genre) => BLOCKED_GENRE_IDS.has(genre.id)
      || BLOCKED_GENRE_NAMES.has(genre.name.toLowerCase()));
    if (blocked.length) return { ok: false, reason: `genre ${blocked.map((genre) => genre.name).join(", ")}` };
    const alt = stripHTML((html.slice(html.search(/<h1\b/i)).match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i) || [])[1] || "");
    if (ADULT_TEXT_PATTERN.test(title) || ADULT_TEXT_PATTERN.test(alt)) return { ok: false, reason: "its title carries an adult marker" };
    if (ADULT_TEXT_PATTERN.test(parseDescription(html))) return { ok: false, reason: "its description carries an adult marker" };
    if (/18歳未満|年齢確認|age[- ]?verif|adult[- ]?only/i.test(html.replace(/<script\b[\s\S]*?<\/script>/gi, ""))) {
      return { ok: false, reason: "the site shows an age warning" };
    }
    if (ref && !new RegExp(`/manga/[^"/]+/${ref.id}"`).test(html)) {
      return { ok: false, reason: "the page does not belong to this series" };
    }
    return { ok: true, reason: "" };
  }

  function cachedVerdict(id) {
    const cached = verdicts.get(id);
    return cached && Date.now() - cached.at < VERDICT_TTL ? cached.verdict : null;
  }

  function remember(id, verdict) {
    if (verdicts.size >= VERDICT_MAX) verdicts.delete(verdicts.keys().next().value);
    verdicts.set(id, { at: Date.now(), verdict });
  }

  async function seriesPage(ref) {
    const html = await fetchHTML(ref.url, { maxBytesHint: 6 * 1024 * 1024 });
    const verdict = judgeSeries(html, ref);
    remember(ref.id, verdict);
    return { html, verdict };
  }

  async function requireSafeSeries(ref) {
    if (bitSet(BLOCKED_BITS, ref.id)) {
      throw new Error(`${SITE} series is excluded by content policy (reviewed adult-title list).`);
    }
    const cached = cachedVerdict(ref.id);
    const verdict = cached || (await seriesPage(ref)).verdict;
    if (!verdict.ok) throw new Error(`${SITE} series is excluded by content policy (${verdict.reason}).`);
  }

  // Listings and search results carry no genres. A card is shown when it is
  // not snapshot-blocked and either the snapshot knows it as clean or a live
  // series-page check (at most LOOKUP_BUDGET per call) passes.
  async function gateCards(cards, budget = { left: LOOKUP_BUDGET }) {
    const kept = [];
    for (const card of cards) {
      if (bitSet(BLOCKED_BITS, card.seriesID)) continue;
      if (ADULT_TEXT_PATTERN.test(card.title)) continue;
      const live = cachedVerdict(card.seriesID);
      if (live) {
        if (live.ok) kept.push(card);
        continue;
      }
      if (bitSet(KNOWN_BITS, card.seriesID)) {
        kept.push(card);
        continue;
      }
      if (budget.left <= 0) continue;
      budget.left -= 1;
      try {
        const { verdict } = await seriesPage(parseSeriesRef(card.href));
        if (verdict.ok) kept.push(card);
      } catch (_) { /* unreadable: hidden */ }
    }
    return kept.map(publicCard);
  }

  async function listPage(path, page, limit, budget) {
    const html = await fetchHTML(`${BASE_URL}${path}`, { maxBytesHint: 3 * 1024 * 1024 });
    const cards = parseCards(html);
    if (!cards.length && page <= 1) throw new Error(`${SITE} listing returned no titles.`);
    return {
      items: await gateCards(limit ? cards.slice(0, limit) : cards, budget),
      hasMore: page < maxPage(html) && cards.length > 0,
    };
  }

  function feedPath(feed, page) {
    const sort = feed === "latest" ? "latest" : "views_month";
    return `/browse?sort=${sort}${page > 1 ? `&page=${page}` : ""}`;
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const text = queryText(query).trim().slice(0, 120);
    if (!text) return discoveryFeed("popular", currentPage);
    // Adult-themed queries return nothing (fail closed).
    if (ADULT_TEXT_PATTERN.test(text)) return { items: [], hasMore: false };
    const path = `/browse?q=${encodeURIComponent(text)}${currentPage > 1 ? `&page=${currentPage}` : ""}`;
    const html = await fetchHTML(`${BASE_URL}${path}`, { maxBytesHint: 3 * 1024 * 1024 });
    const cards = parseCards(html);
    return { items: await gateCards(cards), hasMore: currentPage < maxPage(html) && cards.length > 0 };
  }

  async function discoveryFeed(feedID, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const feed = String(feedID || "").toLowerCase() === "latest" ? "latest" : "popular";
    return listPage(feedPath(feed, currentPage), currentPage, 0);
  }

  async function discoveryHome() {
    const html = await fetchHTML(`${BASE_URL}/`, { maxBytesHint: 3 * 1024 * 1024 });
    const split = html.search(/最新更新/);
    const trending = parseCards(split > 0 ? html.slice(0, split) : html);
    const latest = split > 0 ? parseCards(html.slice(split)) : [];
    const budget = { left: LOOKUP_BUDGET };
    const sections = [];
    const popularItems = (await gateCards(trending.slice(0, 30), budget)).slice(0, 20);
    if (popularItems.length) sections.push({ id: "popular", title: "Popular", items: popularItems });
    const latestItems = (await gateCards(latest.slice(0, 30), budget)).slice(0, 20);
    if (latestItems.length) sections.push({ id: "latest", title: "Latest Updates", items: latestItems });
    if (!sections.length) throw new Error(`${SITE} home returned no readable titles.`);
    return { sections };
  }

  function isoDate(text) {
    const match = String(text || "").match(/(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日/);
    return match ? `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}` : null;
  }

  function parseStatus(html) {
    const hero = html.slice(0, Math.max(0, html.search(/id="chapter-list"/)) || 40000);
    if (/>\s*完結\s*</.test(hero)) return "Completed";
    if (/>\s*進行中\s*</.test(hero)) return "Ongoing";
    return "Unknown";
  }

  function parseDetailsHTML(html, ref) {
    const verdict = judgeSeries(html, ref);
    if (!verdict.ok) throw new Error(`${SITE} series is excluded by content policy (${verdict.reason}).`);
    const title = parseTitle(html);
    const alt = stripHTML((html.slice(html.search(/<h1\b/i)).match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i) || [])[1] || "");
    const cover = (html.slice(0, html.search(/<h1\b/i)).match(/<img src="([^"]+)" alt="[^"]*" class="w-full h-full object-cover"/) || [])[1];
    return {
      id: ref.url,
      href: ref.url,
      url: ref.url,
      title,
      description: parseDescription(html),
      image: mediaURL(cover || ""),
      authors: [],
      author: "",
      alternativeTitles: alt && alt !== title ? [alt] : [],
      genres: chipGenres(html).map((genre) => genre.name),
      status: parseStatus(html),
    };
  }

  // Only rows inside the series' own #chapter-list are read.
  function parseChaptersHTML(html, ref) {
    const start = html.search(/<ul id="chapter-list"/i);
    if (start === -1) return [];
    const end = html.indexOf("</ul>", start);
    const markup = html.slice(start, end > start ? end : undefined);
    const chapters = [];
    const seen = new Set();
    const pattern = /<li\b[^>]*>\s*<a href="\/read\?id=(\d{1,10})"([\s\S]*?)<\/a>\s*<\/li>/g;
    let match;
    while ((match = pattern.exec(markup)) !== null) {
      const chapterID = Number(match[1]);
      if (seen.has(chapterID)) continue;
      const label = stripHTML((match[2].match(/<h4\b[^>]*>([\s\S]*?)<\/h4>/i) || [])[1] || "");
      if (!label) continue;
      const numberText = stripHTML((match[2].match(/<span[^>]*flex-shrink-0">([^<]*)<\/span><h4/i) || [])[1] || "");
      const number = /^\d+(?:\.\d+)?$/.test(numberText) ? Number(numberText)
        : (label.match(/(\d+(?:\.\d+)?)/) || [])[1] ? Number(label.match(/(\d+(?:\.\d+)?)/)[1]) : null;
      const url = `${BASE_URL}/read?id=${chapterID}&series=${ref.id}`;
      seen.add(chapterID);
      chapters.push({
        id: url,
        href: url,
        url,
        title: label,
        number,
        releaseDate: isoDate(stripHTML(match[2])),
        language: "ja",
      });
    }
    return chapters;
  }

  async function extractDetails(id) {
    const ref = parseSeriesRef(id);
    if (bitSet(BLOCKED_BITS, ref.id)) throw new Error(`${SITE} series is excluded by content policy (reviewed adult-title list).`);
    const { html } = await seriesPage(ref);
    return parseDetailsHTML(html, ref);
  }

  async function extractChapters(id) {
    const ref = parseSeriesRef(id);
    if (bitSet(BLOCKED_BITS, ref.id)) throw new Error(`${SITE} series is excluded by content policy (reviewed adult-title list).`);
    const { html, verdict } = await seriesPage(ref);
    if (!verdict.ok) throw new Error(`${SITE} series is excluded by content policy (${verdict.reason}).`);
    const chapters = parseChaptersHTML(html, ref);
    if (!chapters.length) throw new Error(`${SITE} returned no chapters for this series.`);
    const declared = Number((stripHTML((html.match(/<span[^>]*>\s*([\d,]+)\s*章\s*<\/span>/) || [])[1] || "")).replace(/,/g, ""));
    if (declared && chapters.length < declared) {
      throw new Error(`${SITE} chapter list is incomplete (${chapters.length} of ${declared}).`);
    }
    return chapters;
  }

  function parseImagesHTML(html) {
    const pages = [];
    const seen = new Set();
    for (const tag of String(html).match(/<img\b[^>]*>/gi) || []) {
      if (!/\bclass="[^"]*\bpage-img\b/i.test(tag)) continue;
      const url = mediaURL((tag.match(/\bsrc="([^"]+)"/i) || [])[1] || "");
      if (!url || seen.has(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { ...IMAGE_HEADERS } });
    }
    return pages;
  }

  async function extractImages(id) {
    const chapter = parseChapterRef(id);
    const html = await fetchHTML(`${BASE_URL}/read?id=${chapter.id}`, { maxBytesHint: 2 * 1024 * 1024 });
    // The reader page names the series it belongs to; it must be the one the
    // reference was issued for, and that series must pass the gate.
    const owner = html.match(/href="\/manga\/([^"/]+)\/(\d{1,9})"/);
    if (!owner || Number(owner[2]) !== chapter.series) {
      throw new Error(`${SITE} chapter does not belong to the selected title.`);
    }
    await requireSafeSeries(parseSeriesRef(`/manga/${owner[1]}/${chapter.series}`));
    const pages = parseImagesHTML(html);
    if (!pages.length) throw new Error(`${SITE} chapter returned no readable pages.`);
    return pages;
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
