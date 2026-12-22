"use strict";

// ManhuaPan (www.manhuapan.com), Chinese manga reader.
//
// The site is a SvelteKit app. Every page has a "<page>/__data.json" twin in
// SvelteKit's "devalue" format: the listing, a title's chapter list and a
// chapter's page paths all come from there. The site has no search and no
// adult marker (older titles carry only the tags "日本,作品"), so safety is an
// ALLOWLIST: only titles in the reviewed snapshot below are ever served.
// Everything else (hidden or not in the snapshot) is refused in search,
// listings, details, chapters and images, by title id and by chapter id.
(() => {
  const BASE_URL = "https://www.manhuapan.com";
  const SITE_NAME = "ManhuaPan";
  const SOURCE_HOST = "www.manhuapan.com";
  const IMAGE_HOST = "img.fzacg.com";
  const IMAGE_BASE = `https://${IMAGE_HOST}/`;
  const PAGE_SIZE = 24;
  const MAX_JSON_BYTES = 6 * 1024 * 1024;
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const DEFAULT_HEADERS = {
    Accept: "application/json,text/html;q=0.8,*/*;q=0.5",
    Referer: `${BASE_URL}/`,
  };

  // SNAPSHOT-BEGIN
  // Reviewed 2026-12-22 by hand over all 190 listed titles. "clean" = well-known
  // mainstream works with no sexual content: [slug, site id, title, alias, hasCover]. Covers were checked one by one;
  // titles without a cover file use the site's own placeholder. Titles whose
  // sampled chapters are all dead on the image host are hidden.
  // Every ecchi/harem/fanservice/mature title, every title with no chapters and
  // every title that could not be positively identified is "hidden". Titles
  // that are in neither list are hidden too (no live admission: the site offers
  // no marker to admit a new title on).
  const SNAPSHOT = {"reviewed":"2026-12-22","clean":[["naruto",1,"火影忍者","NARUTO ナルト",1],["op",2,"海贼王","航海王 ONE PIECE ワンピース",1],["bleach",7,"死神","BLEACH ブリーチ",1],["HUNTER",10,"猎人","HUNTER×HUNTER ハンター×ハンター",1],["gintama",22,"银魂","Gintama ぎんたま",1],["shaman-king",3,"通灵王","Shaman King シャーマンキング",1],["wangzi",4,"网球王子","Prince of Tennis テニスの王子様",1],["21",8,"光速蒙面侠21","Eyeshield 21 アイシールド21",1],["inuyasha",9,"犬夜叉","Inuyasha いぬやしゃ",1],["death-note",11,"死亡笔记","Death Note デスノート DN",1],["fullmetal-alchemist",17,"钢之炼金术士","Fullmetal Alchemist 鋼の錬金術師 FMA",1],["blue-dragon",23,"蓝龙","Blue Dragon ブルードラゴン",1],["d-man",24,"D格雷少年","D.Gray-man ディー・グレイマン 驱魔少年",1],["reborn",35,"家庭教师","REBORN!",0],["sketdance",37,"SketDance","",0],["attack-on-titan",39,"进击的巨人","Attack on Titan 進撃の巨人 Shingeki no Kyojin AOT SNK",0],["yaren",41,"亚人","",0],["beelzebub",45,"恶魔奶爸","Beelzebub、べるぜバブ 魔王的父亲",0],["lingneng-baifenbai",49,"灵能百分百","",0],["huaguitou",52,"滑头鬼之孙","ぬらりひょんの孙",0],["heizi",53,"黑子的篮球","Kuroko's Basketball 黒子のバスケ Kuroko no Basket KnB",0],["haoxiang",54,"好想告诉你","君に届け",0],["skip_beat",55,"Skip Beat","Skip Beat 华丽的挑战",0],["alisi",60,"爱丽丝学园","学园アリス",0],["yuanqi-shaonv-yuanjie-shen",65,"元气少女缘结神","",0],["baiyin-zhi-chi",73,"白银之匙","",0],["kingdom",74,"王者天下","Kingdom キングダム",0],["biaoshu-zhainan",81,"飙速宅男","",0],["yeliang-shen",84,"野良神","",0],["all-you-need-is-kill",85,"All You Need Is Kill","",0],["qishi",86,"吸血鬼骑士","Vampire Knight",0],["huizhang",87,"会长是女仆","会长是女仆大人！学生会长是女仆！",0],["toriko",91,"美食的俘虏","美食猎人",0],["xinwangqiu",93,"新网球王子","网球王子",0],["jingjie",95,"境界的轮回","境界之轮回",0],["slam-dunk",102,"灌篮高手","Slam Dunk スラムダンク",0],["zuanshi-wangpai",103,"钻石王牌","",0],["diyi-shenquan",104,"第一神拳","",0],["longlan-chuan",108,"龙狼传","",0],["magi",115,"魔笛MAGI","MAGI",0],["xinbada-de-maoxian",119,"辛巴达的冒险","",0],["world-trigger",123,"World Trigger","",0],["lang-shaonv-yu-hei-wangzi",125,"狼少女与黑王子","",0],["my-hero-academia",131,"我的英雄学院","My Hero Academia 僕のヒーローアカデミア Boku no Hero Academia MHA BNHA",0],["one-punch-man",132,"一拳超人","One Punch Man ワンパンマン",0],["hei-zhishi",136,"黑执事","",0],["huofeng-liaoyuan",140,"火凤燎原","",0],["assassination-classroom",141,"暗杀教室","Assassination Classroom 暗殺教室 Ansatsu Kyoushitsu",0],["detective-conan",142,"名侦探柯南","Detective Conan 名探偵コナン Case Closed",0],["ganwu-mei-xiaomai",143,"干物妹小埋","",0],["longzhu-chao",146,"龙珠超","",0],["jue-yu-gongcun",149,"堀与宫村","",0],["quanyuan-axiuluo",150,"拳愿阿修罗","",0],["rurouni-kenshin",152,"浪客剑心","Rurouni Kenshin るろうに剣心 Samurai X",0],["demon-slayer",153,"鬼灭之刃","Demon Slayer 鬼滅の刃 Kimetsu no Yaiba",0],["spy-x-family",154,"间谍过家家","Spy x Family スパイファミリー",0],["jujutsu-kaisen",162,"咒术回战","Jujutsu Kaisen 呪術廻戦",0],["zhi-bumie-de-ni",184,"致不灭的你","",0],["guaishou-8-hao",190,"怪兽８号","",0],["shuangxing-zhi-yinyang-shi",195,"双星之阴阳师","",0],["rujian-tongxue-rumo-le",200,"入间同学入魔了","",0]],"hidden":["claymore","FAIRYTAIL","xuanfeng-guanjia","strawberry-100","feilunshaonian","gundam","samurai-deeper-kyo","black-cat","tenjho-tenge","midori-days","getbackers","nana","suzuka","gantz","x","future-diary","qiangzhi-zhuangjia","yueyong","zetman","yuanjun-wuyu","long-de-zhengluan","zhaohua-emo","manhuajia-yu-zhushoumen","jingbao-youxi","weilian","blood-lad","zisha-dao","eling-lieren","huoxing-yizhong","tunshi-renjian","paiqiu","jianyi","qi-yuanzui","xiaozhen","food-wars","geshen-yu","jianyu-xueyuan","e-zhi-hua","lianjie-qingxin","xueyuan-moshilu","dianbo-jiaoshi","moshilu-zhi-cheng","wo-bei-shui-chengle-mei","tianjiang-zhi-wu","luoxuan-juangou-sheng","shalu-zhenyan","overlord","jihei-de-bulun-xierte","kuangye-shaonv","jiejie-de-wangxiang-riji","medaka","lingdu-zhanji","4","teji-qiufan","woqi-tongxue-shi-wode-laopo","shihun","chong","wojianluan","zhiyoushen","taoli","wxy","kei","tiancai-majiang-shaonv","wangqiu-youdengsheng","arachnid","feifa-xiyou-zhong","dongjing-anya","darkness","biancheng-nage-ta","dongjing-wuya","af","fengxia","stjy7wmn","heitie","codebreaker","shishi","jinji-zhouwen","dongxue-toukai-sharen-shijian","grandblue","isuca","gto","manhuajia-riji","chenru-shen-zhi-suoshuo","kissxdeath","zhengzong-jun-de-fuchou","bigorder","zhan-chihong-zhi-tong","pinfa-shen-laile","akb49","kong-zhi-jingjie","chunqiu-zhanxiong","duling-fengsao","chongji","xueyuan-gudao","mofa-jinshu-mulu","wangxiang-xuesheng-hui","qiren-mofashi","shijie-zuiqiang-ansha-zhe-zhuansheng-cheng-yishijie-guizu","dianju-ren","weihe-wuren-jide-wode-shijie","ni-yu-wo-zuihou-de-zhanchang","zhiyu-shushi-de-chonglai-rensheng","zai-yishijie-migong-kai-hougong","women-wufa-yiqi-xuexi","geblin-shashou","laizi-shenyuan","shijie-zhongyan-de-shijie-lu","dun-zhi-yongzhe-chengming-lu","wuzhi-zhuansheng","chenxi-gongzhu-fuxiao-de","daerwen-youxi","yueguang-xia-de-yishijie-zhi-lv","pingxing-tiantang","pingfan-zhiye-chengjiu-shijie-zuiqiang","zhongmo-de-nv-wushen","kuangdu-zhi-yuan","zhuansheng-qi-wangzi-de-mofa-quanjie","gengyi-renou-zhui-ru","nvpengyou-jie-wo-yixia","guanyu-wo-zhuansheng-hou-chengwei-shilaimu-de-najian-shi","cike-shouze","jun-shi-zhi-xia","cong-siwang-zhi-lv-kaishi-de","shalu-tianshi","jisu-xuexiao-de-zhuliye","difu-shaonian-huazi-jun","quanyuan-aomijia","yishijie-shushu","qing-zhi-luwei"]};
  // SNAPSHOT-END

  const CLEAN = new Map();
  for (const [slug, id, title, alias, hasCover] of SNAPSHOT.clean) {
    CLEAN.set(slug, { slug, id, title, alias, hasCover, search: normalizeText(`${title} ${alias} ${slug}`) });
  }
  const HIDDEN = new Set(SNAPSHOT.hidden);

  // Defence in depth on top of the snapshot: a live title that carries any
  // adult-looking tag, or any lock/VIP/payment field, is refused.
  const ADULT_RE = /成人|18禁|r-?18|r18|色情|情色|里番|工口|肉番|本子|后宫|後宮|卖肉|賣肉|ecchi|hentai|adult|mature|smut|nsfw|百合|耽美|boys.?love|禁断|无修|h漫|裸|性爱|性愛/i;
  const LOCK_KEY_RE = /vip|lock|pay|paid|price|coin|member|premium|fee|charge|vip_?level|付费|收费|会员|解锁/i;
  const LOCK_TEXT_RE = /付费|收费|会员专享|vip章节|需要登录|需登录|解锁后|尝鲜版?已锁/i;

  function normalizeText(value) {
    return String(value || "").normalize("NFKC").toLowerCase().replace(/[\s\u3000·・._\-:：,，!！?？'"“”‘’()（）\[\]【】]+/g, "");
  }

  function sleep(ms) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, ms);
      else Promise.resolve().then(resolve);
    });
  }

  async function responseText(response) {
    if (!response) return "";
    if (typeof response.text === "function") {
      const value = await response.text();
      if (typeof value === "string") return value;
    }
    return typeof response.body === "string" ? response.body : "";
  }

  function sourceURL(value) {
    try {
      const url = new URL(String(value || "").trim(), BASE_URL);
      if (url.protocol !== "https:" || url.hostname.toLowerCase() !== SOURCE_HOST) return "";
      return url.toString().split("#")[0];
    } catch (_) {
      return "";
    }
  }

  function isChallengePage(body) {
    return /<title[^>]*>\s*(?:just a moment|attention required|access denied|verify you are human)/i.test(body)
      || /cf-chl-(?:captcha|turnstile)/i.test(body);
  }

  async function fetchJSON(path) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${SITE_NAME} requires the fetchv2 bridge.`);
    const url = sourceURL(path);
    if (!url) throw new Error(`${SITE_NAME} request is outside the source host allowlist.`);
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(700 * attempt);
      try {
        const response = await globalThis.fetchv2(url, { ...DEFAULT_HEADERS }, "GET", null, {
          followRedirects: true,
          maxBytesHint: MAX_JSON_BYTES,
          responseClass: "json",
        });
        const status = Number(response && response.status);
        if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
          lastError = new Error(`${SITE_NAME} request failed with HTTP ${status || "error"}.`);
          if (!RETRYABLE_STATUS.has(status)) break;
          continue;
        }
        if (response.bodyDropped) throw new Error(`${SITE_NAME} response exceeded the app size limit.`);
        const body = await responseText(response);
        if (!body.trim()) throw new Error(`${SITE_NAME} returned an empty response.`);
        if (isChallengePage(body)) throw new Error(`${SITE_NAME} returned an access challenge.`);
        let parsed;
        try { parsed = JSON.parse(body); } catch (_) { throw new Error(`${SITE_NAME} returned a page that is not data (missing title or chapter).`); }
        return parsed;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (/challenge|empty response|exceeded|allowlist|not data/i.test(lastError.message)) break;
      }
    }
    throw lastError || new Error(`${SITE_NAME} request failed.`);
  }

  // SvelteKit "devalue": an array whose entries reference each other by index.
  function devalue(nodes) {
    const memo = new Map();
    const resolve = (index) => {
      if (memo.has(index)) return memo.get(index);
      const value = nodes[index];
      if (Array.isArray(value)) {
        const out = [];
        memo.set(index, out);
        for (const item of value) out.push(Number.isInteger(item) && item >= 0 && item < nodes.length ? resolve(item) : item);
        return out;
      }
      if (value && typeof value === "object") {
        const out = {};
        memo.set(index, out);
        for (const [key, item] of Object.entries(value)) {
          out[key] = Number.isInteger(item) && item >= 0 && item < nodes.length ? resolve(item) : item;
        }
        return out;
      }
      return value;
    };
    return resolve(0);
  }

  // The page's own data node is the last node that carries an array.
  function pageData(json) {
    const list = json && Array.isArray(json.nodes) ? json.nodes : [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const node = list[i];
      if (node && node.type === "data" && Array.isArray(node.data) && node.data.length > 1) {
        const value = devalue(node.data);
        if (value && typeof value === "object") return value;
      }
    }
    throw new Error(`${SITE_NAME} returned no page data.`);
  }

  function assertNoLock(object, what) {
    if (!object || typeof object !== "object") return;
    for (const [key, value] of Object.entries(object)) {
      if (LOCK_KEY_RE.test(key) && value) throw new Error(`${SITE_NAME} ${what} is locked or paid; refusing it.`);
    }
  }

  // --- identifiers -----------------------------------------------------------------------

  function seriesIdFor(slug) {
    return `${BASE_URL}/${encodeURIComponent(slug)}/`;
  }

  function slugSegments(value) {
    const url = sourceURL(value);
    if (!url) return null;
    const parsed = new URL(url);
    if (parsed.search) return null;
    const parts = parsed.pathname.split("/").filter((part, index, all) => !(part === "" && (index === 0 || index === all.length - 1)));
    if (parts.some((part) => part === "")) return null;
    try { return parts.map((part) => decodeURIComponent(part)); } catch (_) { return null; }
  }

  function safeSegment(value) {
    return typeof value === "string" && value.length > 0 && value.length <= 120 && !/[\/\\?#\u0000-\u001f\s]/.test(value) && value !== "." && value !== "..";
  }

  // A title may only be reached through the allowlist.
  function titleFromId(id) {
    const parts = slugSegments(id);
    if (!parts || parts.length !== 1 || !safeSegment(parts[0])) throw new Error(`Invalid ${SITE_NAME} series identifier.`);
    return cleanEntry(parts[0]);
  }

  function cleanEntry(slug) {
    const entry = CLEAN.get(slug);
    if (!entry) {
      throw new Error(HIDDEN.has(slug)
        ? `${SITE_NAME} title is not available in this app.`
        : `${SITE_NAME} title is not in the reviewed catalogue.`);
    }
    return entry;
  }

  function chapterIdFor(slug, chapterURL) {
    return `${BASE_URL}/${encodeURIComponent(slug)}/${encodeURIComponent(chapterURL)}/`;
  }

  function chapterFromId(id) {
    const parts = slugSegments(id);
    if (!parts || parts.length !== 2 || !safeSegment(parts[0]) || !safeSegment(parts[1])) {
      throw new Error(`Invalid ${SITE_NAME} chapter identifier.`);
    }
    return { entry: cleanEntry(parts[0]), chapterURL: parts[1] };
  }

  function coverFor(entry) {
    return `${BASE_URL}/img/manhua/${entry.hasCover ? entry.id : "none"}.jpg`;
  }

  function card(entry) {
    const id = seriesIdFor(entry.slug);
    return { id, href: id, url: id, title: entry.title, image: coverFor(entry) };
  }

  // --- title data ----------------------------------------------------------------------

  async function loadTitle(entry) {
    const data = pageData(await fetchJSON(`/${encodeURIComponent(entry.slug)}/__data.json`));
    const info = data && data.mhinfo;
    const list = data && data.mhlist;
    if (!info || typeof info !== "object" || !Array.isArray(list)) throw new Error(`${SITE_NAME} returned no title data.`);
    // Bind the live page to the reviewed entry.
    if (info.url !== entry.slug || Number(info.id) !== Number(entry.id) || info.title !== entry.title) {
      throw new Error(`${SITE_NAME} title page does not match the reviewed catalogue.`);
    }
    const tags = String(info.tags || "");
    if (ADULT_RE.test(tags) || ADULT_RE.test(String(info.title || ""))) {
      throw new Error(`${SITE_NAME} title is not available in this app.`);
    }
    assertNoLock(info, "title");
    return { info, list };
  }

  function chapterLabel(title) {
    const labels = [];
    if (/尝鲜|试看|试读|预览|预告/.test(title)) labels.push("试看/尝鲜版");
    if (/汉化|网友|小梦海|小海|英文|生肉|raw/i.test(title)) labels.push("非官方/汉化/外文版");
    if (/外传|番外|特别|纪念|海报|短篇|单行本|特典|画集|彩页/.test(title)) labels.push("外传/特别");
    return labels;
  }

  function parseChapters(entry, list) {
    const chapters = [];
    const seen = new Set();
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      assertNoLock(raw, "chapter");
      const url = raw.url == null ? "" : String(raw.url);
      const rawTitle = String(raw.title || "").trim();
      if (!safeSegment(url) || !rawTitle || seen.has(url)) continue;
      if (LOCK_TEXT_RE.test(rawTitle)) continue;
      // The list must belong to this title.
      if (raw.cid != null && Number(raw.cid) !== Number(entry.id)) continue;
      seen.add(url);
      const labels = chapterLabel(rawTitle);
      const id = chapterIdFor(entry.slug, url);
      const plain = labels.length === 0 && /^\d+(?:\.\d+)?$/.test(url);
      let releaseDate = null;
      const stamp = raw.created_at || raw.createdAt;
      if (typeof stamp === "string" && /^\d{4}-\d{2}-\d{2}T/.test(stamp)) releaseDate = stamp;
      chapters.push({
        id,
        href: id,
        url: id,
        title: labels.length ? `${rawTitle} [${labels.join("; ")}]` : rawTitle,
        // Only a purely numeric site chapter id is a number; never invent one.
        number: plain ? Number(url) : null,
        releaseDate,
        language: "zh",
      });
    }
    return chapters;
  }

  const STATUS = { "连载中": "Ongoing", "已完结": "Completed", "休刊中": "Hiatus" };

  async function extractDetails(id) {
    const entry = titleFromId(id);
    const { info } = await loadTitle(entry);
    const seriesId = seriesIdFor(entry.slug);
    const author = String(info.author || "").trim();
    const authors = author && author !== "未知作者" ? [author] : [];
    const genres = String(info.tags || "").split(/[,，]/).map((tag) => tag.trim()).filter((tag) => tag && tag !== "日本" && tag !== "作品");
    let description = String(info.intro || "").replace(/\s+/g, " ").trim();
    if (/是一部精彩的漫画作品，值得一读/.test(description)) description = "";
    return {
      id: seriesId,
      href: seriesId,
      url: seriesId,
      title: entry.title,
      image: coverFor(entry),
      description,
      authors,
      author: authors.join(", "),
      genres,
      status: STATUS[info.status] || "",
    };
  }

  async function extractChapters(id) {
    const entry = titleFromId(id);
    const { list } = await loadTitle(entry);
    const chapters = parseChapters(entry, list);
    if (!chapters.length) throw new Error(`${SITE_NAME} returned no readable chapters for this title.`);
    return chapters;
  }

  // --- images --------------------------------------------------------------------------

  function imageURL(value) {
    const path = String(value || "").trim();
    if (!path || path.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(path)) return "";
    if (!/^[0-9A-Za-z_\-.\/]+\.(?:jpe?g|png|webp|gif|avif)$/i.test(path) || path.includes("..") || path.includes("//")) return "";
    return `${IMAGE_BASE}${path}`;
  }

  async function extractImages(id) {
    const { entry, chapterURL } = chapterFromId(id);
    const data = pageData(await fetchJSON(`/${encodeURIComponent(entry.slug)}/${encodeURIComponent(chapterURL)}/__data.json`));
    // The chapter must belong to the reviewed title it was requested under.
    if (!data || data.comicTitle !== entry.title) throw new Error(`${SITE_NAME} chapter does not belong to the requested title.`);
    assertNoLock(data, "chapter");
    const paths = Array.isArray(data.cont) ? data.cont : [];
    const pages = [];
    const seen = new Set();
    for (const path of paths) {
      const url = imageURL(path);
      if (!url) throw new Error(`${SITE_NAME} chapter has an unsupported page image; refusing a partial chapter.`);
      if (seen.has(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { Accept: "image/avif,image/webp,image/*,*/*", Referer: `${BASE_URL}/` } });
    }
    if (!pages.length) throw new Error(`${SITE_NAME} chapter returned no readable page images.`);
    await assertFirstPageExists(pages[0]);
    return pages;
  }

  // Some old chapters list page files that no longer exist on the image host
  // (HTTP 404). One ranged probe of the first page turns a chapter of blank
  // pages into a clear error. Any other outcome is left to the reader.
  async function assertFirstPageExists(page) {
    let response = null;
    try {
      response = await globalThis.fetchv2(page.url, { ...page.headers, Range: "bytes=0-1023" }, "GET", null, {
        followRedirects: true,
        maxBytesHint: 4096,
        responseClass: "text",
      });
    } catch (_) {
      return;
    }
    const status = Number(response && response.status);
    if (status === 404 || status === 410) {
      throw new Error(`${SITE_NAME} chapter pages are missing on the site (HTTP ${status}).`);
    }
  }

  // --- search and discovery --------------------------------------------------------------

  function queryText(query) {
    if (typeof query === "string") return query.trim();
    if (query && typeof query === "object") return String(query.text || "").trim();
    return "";
  }

  function paginate(entries, page) {
    const number = Math.max(1, Math.floor(Number(page) || 1));
    const start = (number - 1) * PAGE_SIZE;
    return { items: entries.slice(start, start + PAGE_SIZE).map(card), hasMore: start + PAGE_SIZE < entries.length };
  }

  async function searchResults(query, page = 1) {
    const text = queryText(query);
    if (text.startsWith("__feed:")) return discoveryFeed(text.slice(7), page);
    const needle = normalizeText(text);
    const all = [...CLEAN.values()];
    const matches = needle ? all.filter((entry) => entry.search.includes(needle)) : all;
    return paginate(matches, page);
  }

  // Titles with the most recent chapters first (live home data, allowlisted
  // titles only), then the rest in catalogue order.
  async function latestOrder() {
    const order = [];
    const seen = new Set();
    try {
      const data = pageData(await fetchJSON("/__data.json"));
      for (const row of [...(Array.isArray(data.latest) ? data.latest : []), ...(Array.isArray(data.manhua) ? data.manhua : [])]) {
        const entry = row && typeof row.curl === "string" ? CLEAN.get(row.curl) : null;
        if (entry && !seen.has(entry.slug)) { seen.add(entry.slug); order.push(entry); }
      }
    } catch (_) {
      // The snapshot order is a fine fallback.
    }
    for (const entry of CLEAN.values()) if (!seen.has(entry.slug)) order.push(entry);
    return order;
  }

  async function discoveryFeed(feedID, page = 1) {
    const feed = String(feedID || "popular").toLowerCase();
    if (feed === "latest") return paginate(await latestOrder(), page);
    return paginate([...CLEAN.values()], page);
  }

  async function discoveryHome() {
    const popular = paginate([...CLEAN.values()], 1);
    const latest = paginate(await latestOrder(), 1);
    return {
      sections: [
        { id: "latest", title: "最近更新", items: latest.items },
        { id: "popular", title: "热门漫画", items: popular.items },
      ],
    };
  }

  const handlers = { searchResults, extractDetails, extractChapters, extractImages, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
