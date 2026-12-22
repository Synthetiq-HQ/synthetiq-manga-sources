"use strict";

(() => {
  const BASE_URL = "https://www.mangaverse.site";
  const SITE = "Mangaverse";
  const HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    "Accept-Language": "tr-TR,tr;q=0.9",
  };
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    Referer: `${BASE_URL}/`,
  };
  const MEDIA_PATTERN = /^https:\/\/media\.mangaverse\.site\//;
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_SPACING = 1000;
  const GET_CACHE_TTL = 45_000;
  const VERDICT_TTL = 6 * 60 * 60 * 1000;
  // Live title-page lookups allowed per handler call for titles the reviewed
  // snapshot does not know; the rest are hidden (keeps calls fast at ~1 req/s).
  const LOOKUP_BUDGET = 5;
  const getCache = new Map();
  const verdicts = new Map();
  let lastRequestAt = 0;

  // SNAPSHOT-BEGIN
  // Reviewed 2026-12-22 (whole catalogue, 204 titles): every title was checked against this module's
  // own title-page gate and its newest open chapter against the reader's is_adult flag. The site has
  // no adult section and no title was flagged, so `blocked` is empty; `known` lists the clean titles.
  const SNAPSHOT = {
    blocked: "",
    known:
      "100-000-kat-deneyimle-askin-sinif-avci-oldum|100-mil|13-gizli-ozellikle-basliyorum|agzina-dikkat-et-azize-hanim|akademi-marketinde-kafa-dinleyecegim|akademi-oyuncusunu-oldurdum|akademinin-silah-kopyalayicisi|akademinin-yeni-ogrencisi-efsanevi-bir-ekolun-gizli-ciragi|alt-seviye-dovuscunun-efsanesi|amerika-da-geri-donup-tarim-imparatoru-oldum|ana-karakter-rolden-cikmiyorsa-sorun-olur-mu|aninda-oldurme-yetenegiyle-murim-e-dustum|babam-cihanin-en-guclusu|baglarimi-kopardim-cagirdigim-her-yaratik-karanliktan-cikti|baska-bir-dunyada-dislanmis|baska-bir-dunyada-evli-adam-oldum|baska-dunyanin-istilasi-canavar-toplamakla-mesgulum|baska-dunyanin-lordu-herkesi-doyuruyor|baska-dunyaya-gectikten-hemen-sonra-oldum|baskasinin-bedeninde-yasamaya-son-vermek-istiyorum|baslangicta-10-sistem-acigini-sonuna-kadar-somurdun|bebeklikten-baslayan-iblis-hayati|ben-bir-oyuncak-bebegim-ama-tiran-bana-takintili|beni-kotuler-buyutuyor|berbat-bir-oyunda-npc-olarak-mahsur-kaldim|berbat-bir-romandaki-kotu-kadinin-kiziyim|berserker-in-ikinci-turu|beyzbol-takiminin-caylagi-fazla-iyi|bir-regresorun-yetisim-hikayesi|black-haze-kara-pus|bu-berbat-romanin-ikinci-bolumu-basliyor|bu-hayatta-10-cember-basbuyucuyum|bu-oyun-fazla-gercekci|butun-yildiz-oyuncular-bana-hayran|buyu-kitabi-buldum-buyucu-oldum|buyucunun-notlari|buyuk-duk-un-yeni-gelini-biraz-yirtici|cagirdigim-her-varligin-sss-seviye-yetenegi-var|canavarlari-canavarlarla-durduruyorum|canavarlarla-seviye-atlamak-golge-hukumdar|cariye-oglu-canavar-cagiricisi-oldu|caylak-memur-kotuleri-yakalayip-mesaiden-cikiyor|cheolsu-dunyayi-kurtariyor|cheon-klaninin-serserisi-oldum|cilgin-kotu-adam-aklini-basina-topladi|cokuse-baskaldiri|cyberpunk-kilic-ustasi|daha-once-hic-var-olmamis-bir-karakter-olarak-yeniden-dogdum|dahi-kilic-ustasinin-donusu|dahi-profesor-rahat-bir-hayat-istiyor|deli-iblisin-donusu|ders-kitabi-yerine-kehanet-kitabi-okuyorum|dirilis-cocugu|dogaclama-tanrisi|dokuz-yildizli-hukumdar-beden-teknigi|dovus-tanrisi-seviyesindeki-en-kucuk-cirak|dunyada-kotu-leydi-yoktur|dunyanin-en-guclu-ates-buyucusu|dusmus-bir-irkin-dahi-sovalyesi|efsane-tank-geri-dondu-on-bin-kat-saldiri-hiziyla-rakipsiz|efsanevi-esyalarimin-ozellikleri-sinirsizca-birikiyor|efsanevi-goz-ustasi-gozlerimle-gokleri-ve-yeri-yaratiyorum|ejderha-sevgilim-geri-dondu|ejderhalari-kacirmak|erkek-basrol-sagligima-takintili|erkek-basrol-zevkine-saygi-duyacagim|erkek-basroller-evime-hapsoldu|esim-bugday-tarlasinda-bekliyordu|eski-papazin-baska-dunyadaki-hayati|genclesen-goksel-iblisin-canli-yayini|gercek-dunyada-tanrisal-unvanlarin-kilidini-aciyorum|geri-donen-artik-guclenmek-istemiyor|geri-donen-ve-kor-azize|gizli-sinif-olumsuz-hukumdar|goblin-a-s|goklerin-en-guclu-jegal-akademisi|goksel-iblis-kiyameti|goksel-iblis-kuleyi-yerle-bir-ediyor|goksel-iblisi-yuttum|goksel-imparator-un-gucuyle-keyfime-bakiyorum|golge-hukumdar-yenilmezim-gerisi-size-kalmis|golge-kole|gozden-cikarilanlarin-kilici|gu-ermisi|harcadikca-para-birikiyor|hor-gorulen-dahinin-donusu|hucrelerim-sinirsizca-evrim-geciriyor|iblis-kralin-arkadasi|iki-dunya-kadim-dovus-sanatlari-dunyam-var|ilahi-gozlu-licht-en-guclu-kor-intikamci|ilkel-insan-kim-dong-woo|istifa-ettikten-sonra-erkek-basrollerin-takintisini-reddediyorum|istihbarat-teskilatinin-caylagi|isyancilarin-sarlatan-doktoru|kaderin-yeni-zari-krallari-deviren-adam|kahraman-destek-buyucusu-olarak-geri-dondu|kahramana-dinlenmek-yok|kahramanin-sarkisi|kavrulmus-colun-kum-buyucusu|kilic-tutan-cicek|kim-bey-otomatik-avla-koseyi-dondu|kiralik-ogrenci|kis-kalesinin-minik-tutsagi|kiyamet-akademisinin-asisi|kiyamet-dunyasinda-guclendim-gercek-dunyada-rakipsizim|kiyamette-gizli-bir-depom-var|kocam-kesinlikle-bir-kutsal-sovalyeydi|korku-hikayesine-dussem-de-ise-gitmem-lazim|korlarin-sovalyesi|kotulerin-sponsoru-oldum|koye-dondum-ulkenin-devleri-ciftligime-akin-ediyor|krematoryumda-ruh-yutarak-tanri-oldum|kuresel-canavar-terbiyesi-baslangicta-sss-seviye-yetenek-uyandirdim|kuresel-oyun-her-seyi-yuz-kat-guclendirebiliyorum|kuresel-uyanis-sentez-ustasi-oluler-ordusuyla-basliyor|kuzey-cephesinde-gukbapla-hayatta-kalmak|kuzey-dukunun-cilgin-damadi|lordun-coinleri-azalmiyor|mahvolmus-dunyayi-oyun-sandirdim|maksimum-seviyedeki-oyuncunun-100-gerileyisi|marifetli-minik-hanim-her-seyi-duzeltiyor|marron-markizi|meger-ucuncu-kusak-holding-varisiymisim|mekanik-avci|murim-de-bir-psikopat|murim-in-aykirisi|nekromant-felaket-benim|oduncu|oldurdugum-ejderhayla-evlendim|olumsuz-felakete-donustum|olumsuzum-nekromansi-yeteneklerim-omur-tuketse-ne-olur|on-bin-kat-guclendirme-butun-yeteneklerim-yasak-buyu|online-oyun-her-seyi-evrimlestirebiliyorum-2026|online-oyun-tanrisal-sovalye-yildizlari-ciplak-elle-patlatmak-bu-kadar-zor-mu|oteki-dunya-marketi|oyun-istilasi-baslangicta-cift-yetenek-uyandirdim|oyun-kapanmadan-tum-servetimi-harcayip-en-guclu-olacagim|oyundan-cikmak-cok-zor|para-sacan-nekromant|prologda-30-yil-gecti|romantik-fantastik-sandim-meger-korku-hikayesiymis|ruhum-dunya-ya-dondugunde-gokler-aleminde-yeniden-yenilmez-oldum|ruya-kadro|s-sinifi-usak|sac-calan-iblis|sadece-ana-karakterin-yaninda-kalacagim|sadece-bugunu-yasayan-sovalye|savas-tanrisinin-yeniden-dogusu|secilmis-sss-seviyesi|serseri-birinci-prens-oldum|sevildikce-yetenek-kopyaliyorum|seytani-canavar-avcisinin-hayatta-kalma-kilavuzu|seytani-tarikatin-en-guclu-hizmetcisi|shuten-momoko-alt-edilemez|sichuan-in-hukumdari|sichuan-tang-klaninin-en-kucuk-kizini-kacirdim|sinirsiz-bakteri-buyucusu|sinirsiz-nekromantin-yukselisi|sistem-evreni|slime-senteziyle-cok-yonlu-ciftci|son-kilic-ustasi|sonsuz-unvanli-1-seviye-avci|space-marine-e-durum-penceresi-geldi|sss-sinifi-intihar-avcisi|super-insanin-oyun-yayini|tam-zamanli-avci-dunyayi-avliyorum|tam-zamanli-kilic-ustasi|tanrilarin-grup-sohbetine-kimchi-ramen-sundum|taseronun-projesi|tek-kelimeyle-yetenekleri-hileye-ceviriyorum|tek-yumrukla-dunyanin-en-guclusu|tembel-dovus-hukumdarinin-gunlukleri|temel-saldirilarim-canimi-sonsuza-dek-artiriyor-tek-okla-tanrilari-yok-edebilirim|tersine-donen-dunyada-her-seye-kadir-yetenekle-hayatta-kalmak|tutorial-npc-si|uc-dahi-kardes-oyun-oynarken-wudang-tarikatini-kurdu|ucuncu-kusak-holding-varisi-her-seyi-ele-geciriyor|ucuncu-sinif-klandan-cihanin-en-guclusu|ustaliga-giden-yol|vahsi-dogada-bir-forum-buldum|wall-street-dahisinin-olumle-yarisan-yatirim-yontemi|yanlis-anlasilan-baska-dunyali-avci|yara-izli-genc-efendinin-hizmetcisi|yasayan-demirhanenin-yukselisi|yayinci-canavar|yedinci-prensin-kacis-plani|yeniden-baslangic-geri-donen-oyuncunun-en-guclu-efsanesi|yeniden-dogus-olulerin-hukumdari|yenilmez-mumu|yeralti-hukumdari-ucurum-benim|yesil-deri|yetenek-cikararak-nekromant-tanrisi-oldum|yetenek-cubugum-canavarlarla-dolu|yetenek-yiyerek-seviye-atlayan-lord|yikilmis-dunyada-dorduncu-sinif-bir-insan-olarak-hayatta-kalmak|yildizdan-dovulmus-titan|yok-olus-savasi|yutucunun-yukselisi|yuz-milyon-kez-oldum-yetenek-kopyalayip-tum-irklari-yok-ettim|yuzleri-okuyan-avukat-han-tae-joo|zaman-sifacisi-ceres|zindanlari-cizen-ressam|zirvedeki-oyuncunun-efsanesi|zombileri-saklayan-genc-leydi",
  };
  // SNAPSHOT-END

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
        .replace(/(?:<br\s*\/?\s*>\s*){2,}/gi, "\n\n")
        .replace(/<br\s*\/?\s*>/gi, "\n")
        .replace(/<[^>]+>/g, " "),
    )
      .replace(/[ \t]+/g, " ")
      .replace(/[ \t]*\n[ \t]*/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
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

  function assertNotChallenge(body) {
    const head = String(body).slice(0, 6000);
    if (
      /<title>\s*(?:Just a moment|Attention Required|Access denied|Checking your browser)/i.test(head)
      || /cf-challenge|challenge-platform|cf-turnstile|id="challenge-form"/i.test(head)
    ) {
      throw new Error(`${SITE} returned a bot-check page instead of content.`);
    }
  }

  async function fetchText(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${SITE} requires the fetchv2 bridge.`);
    const cacheKey = `GET ${url}`;
    const cached = options.noCache ? null : getCache.get(cacheKey);
    if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.body;

    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1000 * (attempt - 1));
      const wait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
      lastRequestAt = Date.now() + Math.max(0, wait);
      if (wait > 0) await sleep(wait);
      let response = null;
      try {
        response = await globalThis.fetchv2(url, { ...HEADERS }, "GET", null, {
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
      if (response.bodyDropped) throw new Error(`${SITE} response was dropped: ${response.dropReason || "size policy"}.`);
      const body = await responseText(response);
      if (!body) {
        lastError = new Error(`${SITE} returned an empty response.`);
        continue;
      }
      assertNotChallenge(body);
      if (!options.noCache) {
        if (getCache.size >= 24) getCache.delete(getCache.keys().next().value);
        getCache.set(cacheKey, { at: Date.now(), body });
      }
      return body;
    }
    throw lastError || new Error(`${SITE} request failed.`);
  }

  // Strict RFC 3986 URLs: anything outside the unreserved/reserved sets is
  // percent-encoded, existing %XX escapes are kept.
  function encodeStrict(value) {
    return String(value)
      .replace(/%(?![0-9A-Fa-f]{2})/g, "%25")
      .replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/gu, (character) => encodeURIComponent(character)
        .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`));
  }

  function queryValue(value) {
    return encodeURIComponent(String(value)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  function coverURL(value) {
    const input = decodeEntities(String(value || "").trim());
    if (MEDIA_PATTERN.test(input)) return encodeStrict(input);
    return "";
  }

  const SLUG = "[a-z0-9][a-z0-9-]*";
  const NUMBER = "[0-9]+(?:\\.[0-9]+)?";
  const HOST = "(?:https://(?:www\\.)?mangaverse\\.site)?";

  function normalizedSeriesURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^${HOST}/seri/(${SLUG})/?(?:[?#].*)?$`, "i"));
    if (match) return `${BASE_URL}/seri/${match[1].toLowerCase()}`;
    throw new Error(`Invalid ${SITE} series identifier.`);
  }

  function normalizedChapterURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^${HOST}/seri/(${SLUG})/(${NUMBER})/?(?:[?#].*)?$`, "i"));
    if (match) return `${BASE_URL}/seri/${match[1].toLowerCase()}/${match[2]}`;
    throw new Error(`Invalid ${SITE} chapter identifier.`);
  }

  function slugOf(seriesURL) {
    return seriesURL.slice(`${BASE_URL}/seri/`.length);
  }

  // --- Next.js flight payload ---------------------------------------------
  // Title and reader data ride in self.__next_f.push([1,"..."]) script chunks.
  function flightText(html) {
    let out = "";
    const pattern = /self\.__next_f\.push\((\[1,"(?:[^"\\]|\\.)*"\])\)/g;
    let match;
    while ((match = pattern.exec(html)) !== null) {
      try {
        const parsed = JSON.parse(match[1]);
        if (typeof parsed[1] === "string") out += parsed[1];
      } catch (_) { /* skip unreadable chunk */ }
    }
    return out;
  }

  function balanced(text, start) {
    const open = text[start];
    const close = open === "{" ? "}" : "]";
    let depth = 0;
    let inString = false;
    for (let i = start; i < text.length; i += 1) {
      const c = text[i];
      if (inString) {
        if (c === "\\") i += 1;
        else if (c === '"') inString = false;
        continue;
      }
      if (c === '"') inString = true;
      else if (c === open) depth += 1;
      else if (c === close) {
        depth -= 1;
        if (depth === 0) return text.slice(start, i + 1);
      }
    }
    return null;
  }

  function parseJSONAt(text, start) {
    const raw = balanced(text, start);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (_) { return null; }
  }

  // JSON value following `"key":` — first occurrence that satisfies accept().
  function valueAfterKey(text, key, accept) {
    const needle = `"${key}":`;
    let from = 0;
    for (;;) {
      const at = text.indexOf(needle, from);
      if (at < 0) return null;
      const start = at + needle.length;
      if (text[start] === "{" || text[start] === "[") {
        const value = parseJSONAt(text, start);
        if (value && (!accept || accept(value))) return value;
      }
      from = start;
    }
  }

  function ldSeries(html) {
    const pattern = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g;
    let match;
    while ((match = pattern.exec(html)) !== null) {
      let data;
      try { data = JSON.parse(match[1]); } catch (_) { continue; }
      const graph = Array.isArray(data && data["@graph"]) ? data["@graph"] : [data];
      for (const node of graph) {
        const type = node && node["@type"];
        const types = Array.isArray(type) ? type : [type];
        if (types.includes("ComicSeries")) return node;
      }
    }
    return null;
  }

  // Series page: JSON-LD ComicSeries (title, genres, cover, authors) plus the
  // chapter rows (with the site's own lock flags) from the flight payload.
  function parseSeriesPage(html, slug) {
    const series = ldSeries(html);
    if (!series || !series.name) throw new Error(`${SITE} title page did not contain title data.`);
    const ldURL = String(series.url || "");
    if (ldURL && ldURL.replace(/\/+$/, "").split("/").pop().toLowerCase() !== slug) {
      throw new Error(`${SITE} title page does not belong to the requested title.`);
    }
    const flight = flightText(html);
    const chapters = valueAfterKey(flight, "chapters", (value) => Array.isArray(value)
      && value.length > 0 && value.every((row) => row && typeof row === "object" && "number" in row && "kilitli" in row));
    const head = flight.match(/"children":\["([^"]{1,40})"," · ","([^"]{1,40})"," · (\d{4})"/);
    return { series, chapters, status: head ? head[2] : "", year: head ? head[3] : "" };
  }

  // --- content gate ---------------------------------------------------------
  // Adult / sexualised titles are excluded everywhere (search, feeds, details,
  // chapters, images). The site has no adult section, but its own markers are
  // honoured and anything unreadable is refused (fail closed):
  //  * title page: ComicSeries genres must be readable and none may be adult;
  //  * reader page: the series object's is_adult flag must be exactly false.
  function normalizeName(value) {
    return stripHTML(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ı/g, "i").toLowerCase().replace(/[^a-z0-9+]+/g, " ").trim();
  }
  const ADULT_GENRE_PATTERN = /yetiskin|erotik|erotic|porno|cinsel|seks|hentai|ecchi|smut|adult|mature|olgun|nsfw|yaoi|yuri|boys love|girls love|lemon|loli|shota|doujin|dojinshi|\+ ?18|18 ?\+|\br ?18\b|\b18\b/;
  const ADULT_TITLE_PATTERN = /hentai|ecchi|porno|erotik|erotic|\bnsfw\b|\bsmut\b|\+ ?18|18 ?\+|yetiskin|cinsel/;
  const FORMATS = new Set(["manga", "manhwa", "manhua", "webtoon", "comic", "novel", "roman"]);

  function isBlockedGenre(value) {
    return ADULT_GENRE_PATTERN.test(normalizeName(value));
  }

  function verdictFor(series) {
    const genres = Array.isArray(series && series.genre) ? series.genre.map((g) => stripHTML(g)).filter(Boolean) : [];
    if (!genres.length) return { ok: false, reason: "its genres could not be read" };
    const hit = genres.find(isBlockedGenre);
    if (hit) return { ok: false, reason: `it is tagged "${hit}"` };
    const format = genres.find((g) => FORMATS.has(normalizeName(g)));
    if (format && /novel|roman/.test(normalizeName(format))) return { ok: false, reason: `its format is "${format}"` };
    const names = [series.name, ...(Array.isArray(series.alternateName) ? series.alternateName : [])];
    if (names.some((n) => ADULT_TITLE_PATTERN.test(normalizeName(n)))) return { ok: false, reason: "its title is flagged adult" };
    if (series.isAccessibleForFree === false) return { ok: false, reason: "it is not free to read" };
    return { ok: true, reason: "" };
  }

  function refuse(verdict) {
    return new Error(`${SITE} title is not available in this module (adult/mature content is excluded: ${verdict.reason}).`);
  }

  function rememberVerdict(slug, verdict) {
    if (verdicts.size >= 3000) verdicts.delete(verdicts.keys().next().value);
    verdicts.set(String(slug).toLowerCase(), { at: Date.now(), verdict });
  }

  function cachedVerdict(slug) {
    const entry = verdicts.get(String(slug).toLowerCase());
    return entry && Date.now() - entry.at < VERDICT_TTL ? entry.verdict : null;
  }

  // --- listing gate ----------------------------------------------------------
  // Listing cards carry no genres. The module ships a reviewed snapshot: the
  // titles already checked against this very gate (known) and those it marked
  // adult (blocked). Unknown titles get a live title-page check (at most
  // LOOKUP_BUDGET per call); beyond that they are hidden.
  const SNAPSHOT_BLOCKED = new Set(SNAPSHOT.blocked.split("|").filter(Boolean));
  const SNAPSHOT_KNOWN = new Set(SNAPSHOT.known.split("|").filter(Boolean));

  async function loadTitle(seriesURL) {
    const slug = slugOf(seriesURL);
    const html = await fetchText(seriesURL, { maxBytesHint: 6 * 1024 * 1024 });
    const parsed = parseSeriesPage(html, slug);
    let verdict = verdictFor(parsed.series);
    if (verdict.ok && SNAPSHOT_BLOCKED.has(slug)) verdict = { ok: false, reason: "it is on the reviewed adult-title list" };
    rememberVerdict(slug, verdict);
    return { ...parsed, verdict };
  }

  async function titleVerdict(seriesURL) {
    const known = cachedVerdict(slugOf(seriesURL));
    if (known) return known;
    return (await loadTitle(seriesURL)).verdict;
  }

  async function gateCards(cards, budget = { left: LOOKUP_BUDGET }) {
    const kept = [];
    for (const card of cards) {
      const slug = slugOf(card.href);
      if (SNAPSHOT_BLOCKED.has(slug) || ADULT_TITLE_PATTERN.test(normalizeName(card.title))) continue;
      const live = cachedVerdict(slug);
      if (live) {
        if (live.ok) kept.push(card);
        continue;
      }
      if (SNAPSHOT_KNOWN.has(slug)) {
        kept.push(card);
        continue;
      }
      if (budget.left <= 0) continue;
      budget.left -= 1;
      try {
        if ((await titleVerdict(card.href)).ok) kept.push(card);
      } catch (_) { /* unreadable: hidden */ }
    }
    return kept;
  }

  // --- details / chapters ---------------------------------------------------
  function detailsFrom(parsed, seriesURL) {
    const { series } = parsed;
    const title = stripHTML(series.name);
    if (!title) throw new Error(`${SITE} details did not contain a title.`);
    const people = (list) => (Array.isArray(list) ? list : list ? [list] : []).map((p) => stripHTML(p && p.name)).filter(Boolean);
    const authors = Array.from(new Set([...people(series.author), ...people(series.illustrator)]));
    const genres = series.genre.map((g) => stripHTML(g)).filter(Boolean);
    const format = genres.find((g) => FORMATS.has(normalizeName(g)));
    return {
      id: seriesURL,
      href: seriesURL,
      url: seriesURL,
      title,
      description: stripHTML(series.description || ""),
      image: coverURL(series.image),
      authors,
      author: authors.join(", "),
      genres: genres.filter((g) => g !== format),
      status: parsed.status || "",
      type: format ? normalizeName(format) : "manhwa",
      year: parsed.year || (series.datePublished ? String(series.datePublished).slice(0, 4) : ""),
    };
  }

  // A chapter is readable only when the site's own flags say it is open to an
  // anonymous reader: not locked (kilitli), accessible (erisim) and no kilit
  // (jeton = coins, uye = members only) of any kind.
  function isOpenChapter(row) {
    return Boolean(row) && row.kilitli === false && row.erisim === true && (row.kilit === null || row.kilit === undefined);
  }

  function chaptersFrom(rows, seriesURL) {
    const seen = new Set();
    const chapters = [];
    for (const row of rows || []) {
      if (!row || !isOpenChapter(row)) continue;
      const numberText = String(row.number);
      if (!new RegExp(`^${NUMBER}$`).test(numberText)) continue;
      const id = `${seriesURL}/${numberText}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const number = Number.parseFloat(numberText);
      const label = `Bölüm ${numberText}`;
      const rawTitle = stripHTML(row.title || "");
      chapters.push({
        id,
        href: id,
        url: id,
        title: rawTitle ? `${label} - ${rawTitle}` : label,
        number,
        releaseDate: row.published_at && Number.isFinite(Date.parse(row.published_at)) ? new Date(Date.parse(row.published_at)).toISOString() : null,
        language: "tr",
      });
    }
    chapters.sort((a, b) => b.number - a.number);
    return chapters;
  }

  // --- listings -------------------------------------------------------------
  function cardsFromHTML(html) {
    const cards = [];
    const seen = new Set();
    const pattern = new RegExp(`<a\\b[^>]*class="group block"[^>]*href="/seri/(${SLUG})"[^>]*>([\\s\\S]*?)</a>`, "g");
    let match;
    while ((match = pattern.exec(html)) !== null) {
      const slug = match[1];
      if (seen.has(slug)) continue;
      const img = match[2].match(/<img\b[^>]*\bsrc="([^"]+)"[^>]*\balt="([^"]*)"/i);
      const label = match[2].match(/<p\b[^>]*line-clamp-2[^>]*>([\s\S]*?)<\/p>/i);
      let title = label ? stripHTML(label[1]) : "";
      if (!title && img) title = stripHTML(img[2]).replace(/\s*kapağı$/i, "");
      if (!title) continue;
      seen.add(slug);
      const href = `${BASE_URL}/seri/${slug}`;
      cards.push({ id: href, href, title, image: img ? coverURL(img[1]) : "" });
    }
    return cards;
  }

  function hasMoreFrom(html) {
    const m = html.match(/sayfa (\d+)\/(\d+)/);
    if (m) return Number(m[1]) < Number(m[2]);
    return /rel="next"/.test(html);
  }

  async function listPage(sort, page, query, limit, budget) {
    let url = `${BASE_URL}/kesfet?sirala=${sort}`;
    if (query) url = `${BASE_URL}/kesfet?q=${queryValue(query)}&sirala=${sort}`;
    if (page > 1) url += `&sayfa=${page}`;
    const html = await fetchText(url, { maxBytesHint: 6 * 1024 * 1024 });
    const all = cardsFromHTML(html);
    if (!all.length && !query && page <= 1) throw new Error(`${SITE} listing returned no titles.`);
    const cards = limit ? all.slice(0, limit) : all;
    return { items: await gateCards(cards, budget), hasMore: all.length > 0 && hasMoreFrom(html) };
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const key = String(query || "");
    if (key === "__feed:popular") return listPage("populer", currentPage);
    if (key === "__feed:latest") return listPage("guncel", currentPage);
    const text = key.trim().slice(0, 200);
    if (!text) return { items: [], hasMore: false };
    return listPage("populer", currentPage, text);
  }

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    const title = await loadTitle(href);
    if (!title.verdict.ok) throw refuse(title.verdict);
    return detailsFrom(title, href);
  }

  async function extractChapters(id) {
    const href = normalizedSeriesURL(id);
    const title = await loadTitle(href);
    if (!title.verdict.ok) throw refuse(title.verdict);
    if (!Array.isArray(title.chapters)) throw new Error(`${SITE} chapter list could not be read.`);
    const chapters = chaptersFrom(title.chapters, href);
    // The title page only carries the newest 100 chapter rows (with lock flags).
    // Older chapters come from the site's public sitemap, which lists open
    // chapters only; every chapter is re-checked against the site's own lock
    // flags when it is opened, and a row marked locked is never added.
    const declared = Number(title.series.numberOfEpisodes);
    if (title.chapters.length >= 100 && Number.isFinite(declared) && declared > title.chapters.length) {
      const known = new Set(title.chapters.map((row) => String(row.number)));
      const lowest = Math.min(...title.chapters.map((row) => Number(row.number)));
      const sitemap = await fetchText(`${BASE_URL}/sitemap.xml`, { maxBytesHint: 12 * 1024 * 1024 });
      const slug = slugOf(href);
      const pattern = new RegExp(`<loc>https://www\\.mangaverse\\.site/seri/${slug}/(${NUMBER})</loc>`, "g");
      let match;
      let added = 0;
      while ((match = pattern.exec(sitemap)) !== null) {
        const number = Number.parseFloat(match[1]);
        if (known.has(match[1]) || !(number < lowest)) continue;
        const id = `${href}/${match[1]}`;
        chapters.push({ id, href: id, url: id, title: `Bölüm ${match[1]}`, number, releaseDate: null, language: "tr" });
        added += 1;
      }
      if (added) chapters.sort((a, b) => b.number - a.number);
    }
    if (!chapters.length) throw new Error(`${SITE} returned no free chapters for this series.`);
    return chapters;
  }

  async function extractImages(id) {
    const href = normalizedChapterURL(id);
    const [, slug, numberText] = href.match(new RegExp(`/seri/(${SLUG})/(${NUMBER})$`));
    const html = await fetchText(href, { maxBytesHint: 6 * 1024 * 1024 });
    const flight = flightText(html);
    const series = valueAfterKey(flight, "series", (value) => value && typeof value === "object" && "slug" in value && "is_adult" in value);
    const chapter = valueAfterKey(flight, "chapter", (value) => value && typeof value === "object" && "kilitli" in value && "pages" in value);
    if (!series || !chapter) throw new Error(`${SITE} chapter data could not be read.`);
    // The reader must belong to the selected series and to the chapter asked for.
    if (String(series.slug).toLowerCase() !== slug || String(chapter.number) !== String(Number.parseFloat(numberText))) {
      throw new Error(`${SITE} chapter does not belong to the selected title.`);
    }
    if (series.is_adult !== false) throw refuse({ reason: "the site flags it adult or the flag is missing" });
    if (!isOpenChapter(chapter)) throw new Error(`${SITE} chapter is locked (coins or members only); it is not served.`);
    const verdict = await titleVerdict(`${BASE_URL}/seri/${slug}`);
    if (!verdict.ok) throw refuse(verdict);
    if (!Array.isArray(chapter.pages)) throw new Error(`${SITE} chapter returned no readable pages.`);
    const seen = new Set();
    const pages = [];
    for (const page of chapter.pages) {
      const url = typeof page === "string" ? encodeStrict(page.trim()) : "";
      if (!url || seen.has(url) || !MEDIA_PATTERN.test(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { ...IMAGE_HEADERS } });
    }
    if (!pages.length) throw new Error(`${SITE} chapter returned no readable pages.`);
    return pages;
  }

  async function discoveryHome() {
    // Short previews of the two feeds; discoveryFeed serves the full lists.
    const budget = { left: LOOKUP_BUDGET };
    const popular = await listPage("populer", 1, "", 14, budget);
    const latest = await listPage("guncel", 1, "", 14, budget);
    return {
      sections: [
        { id: "popular", title: "Popüler", items: popular.items },
        { id: "latest", title: "Son güncellenenler", items: latest.items },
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
