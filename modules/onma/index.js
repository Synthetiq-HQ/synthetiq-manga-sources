"use strict";

(() => {
  const BASE_URL = "https://www.onma.me";
  const PAGE_HEADERS = {
    Accept: "text/html,application/xhtml+xml",
    Referer: `${BASE_URL}/`,
  };
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    Referer: `${BASE_URL}/`,
  };

  // Content gate (fail closed). A title is shown only if its own series page
  // lists at least one category, none of them is blocked, and its name has no
  // adult marker. The reviewed snapshot below (taken 22 Dec 2026 from every
  // title's own series page) lets listings skip per-title requests: "hidden"
  // titles are never shown, "clean" titles are shown, and at most
  // LIVE_CHECK_LIMIT unknown titles are checked live per call (the rest are
  // hidden). Details, chapters and images always re-check live.
  const SNAPSHOT = {"hidden":["against-the-gods","akame-ga-kill","akatsuki-no-yona","all-you-need-is-kill","area-d-inou-ryouiki","attack-ontitan-lost-girls","berserk","chainsaw-man","chaotic-sword-god","chocolate-vampire","death-is-the-only-ending-for-thevillainess","demon-spirit-seed-manual","girls_of_the_wilds","green-worldz+","jojos-bizarre-adventure-part-8-jojolion","kagurabachi","mushoku-tensei-isekai-ittara-honki-dasu","nanatsu-no-taizai","nidome-no-yuusha","origin","overlord","pumpkin-night","sabaku-no-harem","sayounara-ryuusei-konnichiwa-jinsei","shingeki-no-kyojin","shingeki-no-kyojin-dj-leviolantern","shokugeki-no-sanji","shokugeki-no-soma+","shokugeki-no-souma-le-dessert","sugar-dark-umerareta-yami-to-shoujo","tate-no-yuusha_no-nariagari","tenkuu-shinpan","the-bassketball-girl","tokyo_ghoul_re","tomodachi-game","vinland-saga","we-never-learn","yongheng-zhi-zun"],"clean":[["2-jikanme-hoken-taiiku","2 jikanme Hoken Taiiku","الفترة الثانية الصحة والرياضة ; 2ND PERIOD HEALTH & PE ; ２時間目保健体育"],["a-dimwitted-monk-fell-from-heaven","A \"Dimwitted\" Monk fell from Heaven","راهبٌ أخرق ، أتى من السماء ; 天上掉下个“呆”和尚 ; tianshang diao xia ge dai heshang"],["a-journey-to-the-past","A Journey to The Past","رحلة إلى الماضي ; 寻找前世之旅 ; Xun Zhao Qian Shi Zhi Lu"],["actually-i-was-the-real-one","Actually, I Was the Real One","في الواقع ، كنت أنا الحقيقي ; I Am the Real One ; In fact, I was real"],["adonis-next-door","Adonis Next Door","جاري شاب وسيم ; 男神在隔壁 ; Nanshen Zai Gebi ; God-looking Neighbor"],["akagami-no-shirayukihime","Akagami no Shirayukihime","الاميره بياض الثلج ذات الشعر الأحمر ; 紅髮的白雪公主"],["angel-densetsu","Angel Densetsu","الملاك الأسطوري ; エンジェル　伝説 ; ANGEL　伝説 ; Legend of an Angel ; The Legendary Angel"],["anitomo","Anitomo","صديق أخي ; My Brother's Friend ; 兄友"],["ao-haru-ride-","Ao Haru Ride","ركوب الربيع الأزرق ; إمتطاء ربيع الشباب"],["arisa","Arisa","أريسا ; ありさ"],["aru-asa-okitara","Aru Asa Okitara","استيقظت ذات صباح ; One morning I Woke Up"],["asadora","Asadora","دراما الصباح ; Morning Drama ; あさドラ!"],["banya","Banya","Banya: The Explosive Delivery Man ; Hell's Angel Delivery Man Banya ;폭주배달부 반야"],["because-im-an-uncle-who-runs-a-weapon-shop","Because I'm An Uncle who Runs A Weapon Shop","لأنني العم الذي يدير محل بيع الاسلحة ; Weapon Shop Uncle ; Yinwei wo Shikai Wuqidian de Dashu ; 因为我是开武器店的大叔"],["black-clover","Black Clover","البرسيم الأسود ; ブラッククローバー; 黑色五叶草; Black Five Leaf Grass"],["black-haze","Black Haze","ضباب أسود ; 블랙 헤이즈"],["black-torch","Black Torch","الشعلة السوداء ; ブラックトーチ; 黑炬Black Torch"],["bleach_","Bleach","بليتش ،ブリーチ ،死神 ،Dewa Maut"],["blue_lock","Blue Lock","القِفل الأزرق ; Bluelock ; Buruu Rokku ; ブルーロック"],["blue-phobia","Blue Phobia","الرهاب الأزرق ; ブルーフォビア ; blue-phobia"],["boku-kara-kimi-ga-kienai","Boku kara Kimi ga Kienai","لا يمكنك الإبتعاد عني ; You Can't Disappear From Me"],["boku-ni-hana-no-melancholy","Boku ni Hana no Melancholy","زهوري الحزينة ; Цветок моей печали; 僕に花のメランコリー; 我与花的忧郁"],["boku_no_hero_academia","Boku no Hero Academia","أكاديمية بطلي ; 僕のヒーローアカデミア; 我的英雄学院; My Hero Academia"],["boruto-N-N-G","Boruto","Boruto - Naruto Next Gnerations; بوروتو - ناروتو الأجيال التالية"],["boruto-two-blue-vortex","Boruto: Two Blue Vortex","بوروتو دوامتان زرقاوتان , بوروتو الموسم الثاني , Boruto two blue vortex"],["burn-the-witch","Burn the Witch","حرق الساحرة"],["cant-see-cant-hear-but-love","Can't See Can't Hear But Love","لا أستطيع رؤيتك لا يمكنني سماعك لكن أحب ; 보지 못하고 듣지 못하고 사랑해 ; See, Hear, Love"],["ceos-sudden-proposal","CEO's Sudden Proposal","زواج سريع حب عميق ; Flash Marriage - Deep Love ; 贺少的闪婚暖妻"],["cheonsaeng-yeonbun","Cheonsaeng Yeonbun","توأم الروم ; 천생연분 ; Soul Mates"],["chikyuu-no-owari-wa-koi-no-hajimari","Chikyuu no Owari wa Koi no Hajimari","عندما ينتهي العالم سيبدأ الحب! ; End of the Earth is Beginning of Love ; 地球のおわりは恋のはじまり"],["conductor","Conductor","موصل ; コンダクター; 暗影指挥家; The Conductor"],["confession","CONFESSION","اعتراف ; 禁忌的悸動 ; 떨림 (원수연)"],["crazy-girl-shin-bia","Crazy Girl Shin Bia","الفتاة المجنونة شن بيا ; 크레이지걸 신비아 ; Den gærne jenta, Shin Bia!! ; Den galna tjejen Shin Bia"],["crepuscule","Crepuscule","كريبوسكولي ; 크리퍼스큘 (밀치 / 얌치); Crepuscule (Mirchi); Crepuscule (Yamchi/Mirchi)"],["death_note_oneshot","Death Note One-Shot","مذكرة الموت ون شوت ; DEATH NOTE 特別編"],["death-note-tokubetsu-yomikiri","Death Note: Tokubetsu Yomikiri","مذكرة الموت ون شوت مميز ; Death Note: Special One-Shot ; DEATH NOTE 特別読切"],["Detektive-Conan","Detective Conan","المحقق كونان ; 名探偵コナン ; 명탐정 코난 ; Detektiv Conan"],["dice-the-cube-that-changes-everything","DICE: The Cube that Changes Everything","النرد: المكعب الذي يغير كل شيء ; 다이스"],["do-you-want-to-try","Do You Want To Try?","هل تريد أن تجرب؟ ; 한 번 해봐? ; Tu veux qu'on essaye?"],["doctor-elise","Doctor Elise","دكتور إليز ; طبيبة إليز ; Doctor Elise: The Royal Lady with the Lamp ; Queen with a Scalpel ; 외과의사 엘리제"],["doulou-dalu","Doulou Dalu","أرض الروح ; Soul Land ; Combat Continent , Lands of Battle ; 斗罗大陆"],["douluo-dalu-2-jt","Douluo Dalu II - Jueshui Tangmen","أرض الروح 2 ; Soul Land II ; 绝世唐门(漫画）"],["dr-stone","Dr. Stone","د. ستون ; Doktor Taş ; ドクターストーン"],["drstone-reboot-byakuya","Dr.Stone reboot: Byakuya","دكتور ستون إعادة التشغيل: بياكويا ; Dr.Stone Spin-off ; Dr.STONE reboot:百夜"],["dragon_ball_super","Dragon Ball Super","Dragon Ball Chou (Super) ; دراغون بول سوبر"],["dragon-ball-x-one-punch-man","Dragon Ball x One Punch Man","دراغون بول x ون بنش مان ;  db x saitama"],["dragon-quest-dai-no-daibouken","Dragon Quest - Dai no Daibouken","داي الشجاع ; مغامرات داي ; DRAGON QUEST -ダイの大冒険 ; Dragon Quest: The Adventure of Dai"],["edens-zero","Edens Zero","Eden's Zero ; Edenzu Zero ; エデンズゼロ"],["fairy-tail","Fairy Tail","فيري تيل"],["fairytail-100-years-quest","Fairy Tail 100 Years Quest","فيري تيل مهمة المئة عام ; Feari Teiru: Hyaku-nen Kuesuto ; フェアリーテイル １００年クエスト"],["fairytail-zero","Fairy Tail Zero","فيري تيل زيرو"],["faster-than-a-kiss","Faster than a kiss","اسرع من قبلة ; キスよりも早く ; Kiss Yori mo Hayaku ; Kisu Yori mo Hayaku"],["feng-ni-tian-xia","Feng Ni Tian Xia","العنقاء ضد العالم ; 凤逆天下 ; 穿越之绝色兽妃 ; Feng ni Tianxia; Phoenix against the World"],["fights-break-sphere","Fights Break Sphere","معركة عبر السماوات ; 斗破蒼穹 ; Battle Through the Heavens ; Dou Po Cang Qiong"],["fisheye-placebo","Fisheye Placebo",""],["flirt-with-a-prince","Flirt with A prince","مغازلة مع أمير ; 泡个皇太子 ; Pao Ge Huang'tai'zi"],["for-the-sake-of-sita","For the Sake of Sita","من أجل سيتا ; 為了西塔; 시타를 위하여; For Sita; For the Sake of Sita"],["fujiwarakun-wa-daitai-tadashii","Fujiwara-kun wa Daitai Tadashii","فوجيوارا-كن هو الملائم ; 藤原くんはだいたい正しい; 藤原同学说的大抵都对"],["full-marks-hidden-marriage","Full Marks Hidden Marriage","العلامات الكاملة للزواج المخفي ; Pick Up a Son ; Get a Free Husband ; 许你万丈光芒好"],["god-and-girl","God and Girl","إله و الفتاة ; 山神与小枣 ; A God and a Girl"],["golem-hearts","Golem Hearts","قلوب الغولم ; ゴレームハーツ"],["greatest_out-cast","Greatest Outcast","اعظم منبوذ ; 최강왕따 ; Super Outcast"],["guomin-laogong-dai-huijia","Guomin Laogong Dai Huijia","أنا وزوج مثالي ; 国民老公带回家; A perfect husband and I, or how steal 55 kisses"],["hadashi-de-bara-wo-fume","Hadashi de Bara wo Fume","نمشي على الورود حفاة الأقدام ; 玫瑰契約 ; 裸足でバラを踏め"],["haikyuu","Haikyuu!!","سأفعل ذلك ; هايكيو : Haikyu ; ハイキュー!!"],["happiness","Happiness","السعادة ; ハピネス (押見修造); Mutluluk"],["hero-killer","Hero Killer","قاتل البطل ; ヒーロキラー"],["heroine-shikkaku","Heroine Shikkaku","لم تعد البطلة ; No Longer Heroine ; ヒロイン失格"],["hibi-chouchou","Hibi Chouchou","فراشة كل يوم ; Every Day Butterfly ; Daily Butterfly ; 无口之恋 ; Hibi Choujou"],["hirunaka_no_ryuusei","Hirunaka no Ryuusei","الشهاب الصباحي ; ひるなかの ; 한낮의 유성 ; Дневной звездопад"],["hitman","Hitman","هيتمان ; ヒットマン ; Hitman (SEO Kouji)"],["holyland","Holyland","الارض المقدسة ; ホーリーランド ; Holy Land ; Terra Santa ; Pamantul Sacru"],["honggane","Honggane","عائلة هونج ; 홍가네 ; Hồng Tiểu Thư ; The Hong Family ; The Hongs"],["hori-miya","Horimiya","هوريميا ; هوريمياهورى-سان و ميامورا-كن ; Hori-san and Miyamura-kun ; ホリミヤ ;  堀与宫村"],["hoshi-to-kuzu-dont-worry-be-happy","Hoshi to Kuzu - Don't Worry, Be Happy","لا تقلق كن سعيدا ; ほしとくず ; Don't worry, Be happy"],["houkago-sensei-wa-warui-hito","Houkago, Sensei wa Warui Hito","بعد المدرسة، معلمي شخص سيء ; 放課後、先生は悪い人"],["hunter-x-hunter","Hunter x Hunter","القناص; HxH; ハンター×ハンター"],["hunter-x-hunter-hisoka-origin-story","Hunter x Hunter - Hisoka Origin Story","هانتر x هانتر - قصة هيسوكا"],["hunter-x-hunter-kurapika-tsuiokuhen","Hunter x Hunter: Kurapika Tsuioku-hen","القناص - ذكريات كورابيكا ; Hunter x Hunter: Kurapika Recollections ; HUNTER×HUNTER クラピカ追憶編"],["i-became-the-mother-of-the-villain","I Became the Mother of the Villain","اصبحت وآلده الشرير ; I Became the Villain's Mother ; Akdangui Eommaga Doeeobeoryeotda"],["i-do-i-do","I do I do","انا افعل انا افعل ; 아이 두 아이 두 ;  I Do I Do - Two Children"],["i-sold-my-life-for-ten-thousand-yen-per-year","I sold my life for ten thousand yen per year","بعت عمري مقابل 10 آلاف ين في السنة ; Jumyou wo Kaitotte Moratta. Ichinen ni Tsuki, Ichimanen de ; Three Days of Happiness ; 寿命を買い取ってもらった。一年に"],["ichijou-kaname-to-wa-kaka-waranai","Ichijou Kaname to wa Kaka Waranai","لن أقع بحب إيتشيجو كانامي ; 一条要とは関わらない"],["jewelry-hane-to-kotori-no-subarashiki-hibi","Jewelry - Hane to Kotori no Subarashiki Hibi","جواهر - هاني و كوتوري ; Jewelry－はねと小鳥の素晴らしき日々－"],["jibaku-shounen-hanako-kun","Jibaku Shounen Hanako-kun","هانكو كون شبح الحمام ; هاناكو كن المقيد في الحمام ; Toilet Boy Hanako ; Toilet-bound Hanako-kun ; 地縛少年 花子くん"],["jujutsu-kaisen","Jujutsu Kaisen","مكافحة السحر ; Jujutsu Kaisen - Batalha de Feiticeiros ; Sorcery Fight ; 주술회전"],["jujutsu-kaisen-modulo","Jujutsu Kaisen: Modulo","جوجوتسو كايسن مودولو ; Jujutsu Kaisen Mojuro"],["kaichou-wa-maid-sama","Kaichou wa Maid-sama","رئيسة مجلس الطلاب خادمة ; 会長はメイド様 ; Maid Sama! ; My Sweet Kaichou; President is a Maid!"],["kangoku-jikken","KANGOKU JIKKEN","مختبر السجن ; Prison lab ; Kantetsu ; 監獄実験"],["kenja-no_mago","Kenja no Mago","حفيد ماجي ; 賢者の孫 ; Philosopher's Grandson, Magi's Grandson"],["kimetsu-no-yaiba","Kimetsu no Yaiba","قاتل الشياطين ; Demon Slayer ; 鬼滅の刃"],["kimi-no-na-wa","Kimi no Na wa","اسمك ; Your Name ; 君の名は。"],["kingdom","Kingdom","مملكة ; キングダム ; 王者天下"],["kirameki-no-lion-boy","Kirameki no Lion Boy","تألق الفتى الاسد ; Sparkly LION BOY ; きらめきのライオンボーイ"],["koe-no-katachi","Koe no Katachi","صوت صامت ; 聲の形; 声之形; A Silent Voice; The Shape of Voice"],["koe-no-katachi-one-shot","Koe no Katachi - One Shot","صوت صامت : ون شوت ; 聲の形 ; A Silent Voice One Shot; The Shape of Voice oneshot"],["koe-no-katachi-special-book","KOE NO KATACHI SPECIAL BOOK","صوت صامت ; 剧场限定版短篇; รักไร้เสียง; A Silent Voice"],["koi-ni-naranai-wake-ga-nai","Koi ni Naranai Wake ga Nai","ليس هناك سبب لعدم الحب ; 恋にならないワケがない"],["koi-to-yobu-ni-wa-kimochi-warui","Koi to Yobu ni wa Kimochi Warui","لا ندعو الحب! : 恋と呼ぶには気持ち悪い"],["koukou-debut","Koukou Debut","لأول مرة بالثانوية ; 俏妞出招 ; 고교대뷔 ; High School Debut"],["kuchibiru-ni-kimi-no-iro","Kuchibiru ni Kimi no Iro","ألوان شفاهك ; 唇にキミの色; Your colors on lip"],["kurenai-ouji","Kurenai Ouji","الأمير القرمزي ; Crimson Prince ; 紅心王子 ; Koushin Ouji ; Kurena Ouji ; Kurenai Kokoro Ouji"],["kurosaki-kun-no-iinari-ni-nantenaranai","Kurosaki-kun no Iinari ni Nante Naranai","لن أفعل ما يقوله كوروساكي-كُن ;  I'm Not Just Going to Do What Kurosaki-kun Says ; 黒崎くんの言いなりになんてならない"],["kyou-koi-wo-hajimemasu","Kyou, Koi wo Hajimemasu","اليوم يبدأ حبنا ; 恋をはじめます ; Aujourd'hui, notre amour commence! ; Today, We'll Start Our Love"],["lan-chi","Lan Chi","الأجنحة الزرقاء, Blue Wings"],["lion-to-hanayome","Lion to Hanayome","عروس الاسد ; ライオンと花嫁 ; Lion and Bride ; The Lion and The Bride"],["love-between-me-and-you","Love between me and you","الحب بيني و بينك ; My Sweet Wife ; 蛮妻有毒，腹黑大叔宠上天"],["love-in-the-mask","Love in the Mask","الحب في القناع ; 가면속의 사랑 ; Kärlek i masken ; Kærlighed i masken"],["love-so-life","Love So Life","لحب حياة ; ラブ・ソー・ライフ ; 러브 소 라이프 ; Älskar så Livet"],["mairunovich","Mairunovich","الفطر المسموم ; マイルノビッチ; Mairu no Vich; Poison Mushroom; Nakalalasong Kabute"],["marry-my-husband","Marry My Husband","الزواج من زوجي ; To Marry My Husband ; 私の夫と結婚して ; 내 남편과 결혼해줘"],["mikami-sensei-no-aishikata","Mikami Sensei no Aishikata","طريقة ميكامي سينسي بالحب ; 三神先生の愛し方 ; How to Love Mikami Sensei"],["moekare-wa-orenjiiro","MOEKARE WA ORENJI-IRO","حبيبي بالبرتقالي ; My Boyfriend in Orange ;  モエカレはオレンジ色"],["momoyama-kyodai","Momoyama Kyo-dai","الإخوة موموياما ; 桃山キョーダイ; Momoyama Kyoodai"],["motosaya","Motosaya","أن لا نعود ألى بعض مره أخرى ... أنها أمنيه ; モトサヤ"],["my-boyfriend-is-a-vampire","My Boyfriend Is a Vampire","حبيبي مصاص دماء ; 내 남친은 뱀파이어 ; Bạn trai tôi là ma cà rồng"],["my_boyfriend-is_gangster","My boyfriend is gangster","حبيبي رجل عصابات ; My Gangster Boyfriend ; 我的黑道男友"],["my_ex_client","My Ex, Client","عميلي السابق ; Lord and Me ; Oh My Boss ; 主様と私 주님과 나"],["my-girl","My Girl","マイガール ; 我的乖乖女 ; รักเกินร้อย เจ้าหญิงน้อยของผม ; فتاتي"],["namai-kizakari","Namaikizakari","مغرور ; なまいきざかり。;  Namaiki Zakari. ; 盛气凌人"],["nan-eomma-nun-appa","Nan Eomma Nun Appa","أنا ماما أنت بابا ; 난 엄마 넌 아빠; I Am Mama, and You Are Papa; I Mama You Papa"],["naruto_","Naruto","ناروتو ; 火影忍者 ;狐忍 ;ナルト ;Naruto ;Road to Ninja ;Наруто"],["naruto_gaiden","Naruto Gaiden","Naruto Gaiden: The Seventh Hokage, Naruto Gaiden: Nanadaime Hokage to Akairo no Hanatsuzuki, ＮＡＲＵＴＯ−ナルト−外伝"],["naruto-the-whorl-within-the-spiral","Naruto: The Whorl within the Spiral","ون شوت ميناتو , ناروتو جايدن : زوبعة في دوامة , Naruto Gaiden: Whirlwind in the Vortex"],["nature0","Nature-0","الطبيعة 0 ; Nature Zero"],["nenene","NeNeNe","نين ني نوني ; 呐呐呐; Nen ne no ne"],["nice-guy-syndrome","Nice Guy Syndrome","متلازمة الفتى اللطيف ; 예쁜남자 신드롬"],["nineteen_twenty_one","Nineteen, Twenty-One","تسعة عشر و واحد وعشرون ; 十九歲二十一歲; 열아홉스물하나; 19-21; Nineteen Twenty One; Nineteen"],["noahs-notes","Noah's Notes","ملاحظات نواه ; ノアズノーツ ; Noah's Arts"],["noblesse","Noblesse","노블레스 ; النبلاء ; Дворянство"],["noragami","Noragami","نوراجامي ; ノラガミ ; 流浪神差"],["once-again-into_the-light","Once Again, Into the Light","إلى النور مجددا ; Once Again Into the Light, Alone ; 再次遇见光明"],["one-day-i-became-a-princess","One Day I Became a Princess","يوم واحد أصبحت أميرة ; Suddenly Became A Princess One Day  ; Who Made Me a Princess ; Dites-moi, Princesse!"],["one-piece-","One Piece","ون بيس ، قطعة واحدة ، ワンピース ،海贼王 ،원피스 ،Bir Parça"],["one-piece-sbs","One Piece SBS","ون بيس SBS ; ワンピース SBS"],["one-piece-special-boichi-crossover","One Piece Special: Boichi Crossover","One Piece Special Boichi Crossover"],["one-piece-x-toriko+","One Piece x Toriko","実食! 悪魔の実!!; Jisshoku! Akuma no Mi!; Taste of the Devil Fruit"],["one-piece-aces-story","One Piece: Ace's Story","ون بيس : قصة آيس ; ون بيس : رواية آيس ; One Piece Novel Ace ; One Piece Episode A (エース)"],["one-piece-vivre-card","One Piece: Vivre Card","ون بيس: فيفر كارد ; قاموس مرئي ; One Piece Visual Dictionary ; VIVRE CARD ONE PIECE 図鑑"],["0ne_punch_man","One punch Man","رجل اللكمة الواحدة ; ワンパンマン ; One-Punch Man ; Onepunchman ; One punch Man ; Onepanman"],["oni-no-hanayome-karada-ni-kizamareta-emono-no-shirushi","Oni no Hanayome - Karada ni Kizamareta Emono no Shirushi","عروس الشيطان ; 妖怪新娘 ; Bride of the Ogre"],["orange","Orange","برتقالي : オレンジ"],["orient","Orient","المشرق ;  オリエント"],["osananajimi-ga-watashi-no-inu-ni-narimashita","Osananajimi ga, Watashi no Inu ni Narimashita","صديق طفولتي, أصبح كلبي ; 幼なじみが、私の犬になりました。"],["oshi-no-ko","oshi no ko","نجمتي الصغيرة ; نجمتي , الفتاة التي ادعمها ; My Star ; Guessing childMy Favorite's Child ; 推しの子"],["ouji-ka-prince","Ouji Ka Prince","ولي العهد أم الأمير ; 王子 か プリンス ; 皇太子？王子？; Oujika Prince"],["owari-no-seraph","Owari no Seraph","سيراف النهاية ; Seraph of the End: Vampire Reign ; 終わりのセラフ ; Owari no Serafu"],["pandora-hearts","Pandora Hearts","قلوب باندورا ; パンドラハーツ ; 潘朵拉之心 ; Corazones de Pandora"],["panlong","Panlong","التنين الرابض ; 盘龙; Coiling Dragon; Crouching Dragon; Bàn Long"],["parfait-tic","Parfait Tic","بارفيت تيك ; パフェちっく！; 爱似百汇; Pafe Chikku; Pafechikku; Pafechikku!"],["perfect-world","Perfect World","عالم مثالي ;  パーフエクトワールド"],["pharaohs-concubine","Pharaoh's Concubine","أغنية الرمل والبحر ; 法老的宠妃; 砂与海之歌 ; Sand and Song of the Seas"],["qishi-huanxiang-ye","Qishi Huanxiang Ye","ليلة الفارس الرائعة ; 骑士幻想夜 ; Knight Fantastic Night"],["quan-zhi-gao-shou","Quan Zhi Gao Shou","سيد المهارة ; 全职高手 (漫画）; Master of Skill; The King's Avatar"],["ragna_crimson","Ragna Crimson","راغنا القرمزي ; ラグナクリムゾン ; 라그나 크림슨 ; Ragnac Crimson"],["red-sprite","Red Sprite","الشبح الأحمر ; Red Sprite ; レッドスプライト"],["relife","ReLIFE","إعادة الحياة ; リライフ ; 리라이프"],["rere-hello","ReRe Hello","مرحبا ريري ; リリハロ ; ReReハロ"],["robot-x-laserbeam","ROBOT X LASERBEAM","روبوت × شعاع الليزر"],["romance-of-flash-wedding","Romance of Flash Wedding","زواج سريع ; 闪婚惊爱 ; Flash Wedding ; Flash mariage"],["saesang-bring-it-on","Saesang Bring It On","세상아 덤벼라!; Bring it On, World!; World Bring it On!; World! Bring It On!; Dạ Khúc (Vietnamese)"],["sakamoto-days","Sakamoto Days","ايام ساكاموتو ; Sakamoto (SUZUKI Yuuto)"],["samurai-8-hachimaruden","Samurai 8: Hachimaruden","ساموراي 8: حكايات هاتشيمارو ; Samurai 8: Tales of Hachimaru ; サムライ8 八丸伝"],["saotome-senshu-hitakakusu","Saotome Senshu, Hitakakusu","فتاة الساوتومي ; ساوتومي سينشو ، هيتاكاكوسو ; SAOTOME GIRL, HITAKAKUSU ; 早乙女選手、ひたかくす"],["scarce-clover","Scarce Clover","البرسيم النادر"],["seiyuu-ka","Seiyuu Ka","ممثلة الصوت ; Voice Over! - Seiyuu Academy ; Seiyu Kaa! ; 声优志愿 ; 声優かっ!"],["senpai-ga-urusai-kouhai-no-hanashi","Senpai ga Urusai Kouhai no Hanashi","السينباي المزعج ; My Senpai is Annoying ; 先輩 が う ざ い 後輩 の 話"],["shingeki-no-kyojin-before-the-fall","Shingeki no Kyojin - Before the Fall","الهجوم على العمالقة - قبل السقوط ; 進撃の巨人 ; Attack on Titan: Before the Fall ; Attack on Titan: Kuklo Unbound"],["shingeki-no-kyojin-gaiden-kuinaki-sentaku","Shingeki no Kyojin Gaiden: Kuinaki Sentaku","الهجوم على العمالقة: خيار من دون ندم ; Attack on Titan: No Regrets ; 進撃の巨人 悔いなき選択"],["silent-kiss","Silent Kiss","قبلة صامتة ; サイレント・キス"],["skip-beat+","Skip Beat","تخطي العثرات ; سكيب بيت ; スキップ・ビート ; 華麗的挑戰 ; 이길 스킵!"],["skip-yamadakun","Skip! Yamada-kun","تخطي! يامادا كن ; スキップ！山田くん"],["slam-dunk","Slam Dunk","سلام دانك ; スラムダンク،"],["solo-leveling","Solo Leveling","رفع المستوى منفردا ; I Alone Level Up;  I Level Up Alone ; Only I Level Up ; 나 혼자만 레벨업"],["sono-mono-nochi-ni","Sono Mono. Nochi ni...","ذلك الشخص. لاحقا ;  那个人，后来; 그 자. 후에; That Person. Later on"],["spy-x-family","Spy x Family","الأسرة×جاسوس ; عائلة×جاسوس ; SPY×FAMILY ; スパイ ファミリー"],["star-martial-god-technique","Star Martial God Technique","تقنية نجم الفنون القتالية ; 星武神诀 ; Xing Wu Shen Jue"],["strobe-edge","Strobe Edge","ستروبي إيدج ; Strobe Edge ~Another Light~ ; ストロボエッジ ; 闪烁的爱情"],["sugar-soldier","Sugar Soldier","جندي السكر ;  シュガー＊ソルジャー ; 白砂糖战士"],["taiyou-no-ie","Taiyou no ie","بيت الشمس ; House of the Sun ; たいようのいえ ; 太場之家; 太阳之家"],["tales-of-demons-and-gods","Tales of Demons and Gods","حكايات الشياطين والملوك ; 妖神记"],["tang-yin-zai-yi-jie","Tang Yin Zai Yi Jie","تانغ يين في نطاق مختلف ; 唐寅在异界; Don's Adventure; Don's Adventure in Another World"],["tensei-shitara-slime-datta-ken","Tensei shitara Slime Datta Ken","ذلك الوقت الذي تجسدت فيه كسلايم ; In Regards to My Reincarnation as a Slime ; That Time I Got Reincarnated as a Slime"],["the-beginning-after-the_end","The Beginning After the End","البداية بعد النهاية ; Beginning of the End"],["the_breaker","The Breaker","المحطم ; 브레이커 ; Крушитель"],["the-breaker-new-waves","The Breaker : New Waves","المحطم : موجات جديدة ; 브레이커NW ; 브레이커2 ; The Breaker: Part 2"],["the-breaker-eternal-force","The Breaker: Eternal Force","المحطم: القوة الأبدية ; The Breaker 3 ; The Breaker Season 3 ; 이터널 포스"],["the_gamer","The Gamer","اللاعب ; 게이머 ; O Jogador ; Spieler ; Oyuncu"],["the_gamer-II","The Gamer 2","اللاعب - الموسم الثاني ; 게이머 ; Jogador"],["the_gamer_3","The Gamer 3","اللاعب - الموسم الثالث ; 게이머 ; O Jogador ; Spieler ; Oyuncu"],["the_gamer_4","The Gamer 4","اللاعب - الموسم الرابع ; 게이머 ; O Jogador ; Spieler ; Oyuncu"],["the-great-conqueror","The Great Conqueror","الفاتح العظيم ; 雄霸天下"],["the-great-ruler","The Great Ruler","القائد العظيم ;  大主宰; The Great Dictator; Da Zhu Zai"],["the-new-gate","The New Gate","البوابة الجديدة ; ザ・ニュー・ゲート ; Nauji Vartai"],["the-portal-of-wonderland","The Portal of Wonderland","بوابة العجائب ; 玄界之门 ; Xuan Jie Zhi Men"],["the_promised_neverland","The Promised Neverland","نيفرلاند الموعودة ; Yakusoku no Neverland , 約束のネバーランド"],["the-siren-becoming-the-villains-family","The Siren: Becoming the Villain's Family","صفارة الإنذار: أن تصبح عائلة الشرير ; I Became the Villain's Contract Family ; Becoming the Villain's Family"],["they_say_i_was_born_kingsdaughter","They Say I Was Born a King's Daughter","يقولون بأنني وُلِدت ابنه ملك ; Wang-ui Ttallo Taeeonassdago Habnida ; 왕의 딸로 태어났다고 합니다"],["tian-xing-yi-shi","Tian Xing Yi Shi","وحي الحكايات ; 天行轶事; Oracle Anecdotes"],["tokyo-ghoul","Tokyo Ghoul","طوكيو غول ; غيلان طوكيو ; 東京喰種 ; トーキョーグール ; Toukyou Kushu ; Tokyo Kushu"],["tokyo-lastochika","Tokyo Lastochika","طوكيو لاستوشيكا ; 東京ラストチカ; Tokyo Last Chika; Tokyo Lastochika"],["tokyo-revengers","Tokyo Revengers","منتقموا طوكيو ; Tokyo Manji Revengers"],["tokyo-shinobi-squad","Tokyo Shinobi Squad","فرقة شينوبي طوكيو ; トーキョー忍スクワッド ;  东京忍者小队"],["tower-of_god","Tower of God","برج الإله ; 신의 탑 ; 神の塔 ; La Torre de Dios ; La tour de dieu"],["tower-of-god-2","Tower of God 2","برج الإله: الجزء الثاني ; 신의 탑 ; 神の塔"],["tower-of-god-s3","Tower of God S3","برج الإله: الجزء الثالث ; 신의 탑 ; 神の塔"],["transfer-student-storm-bringer","Transfer Student Storm Bringer","الطالب المستجد جالب العاصفة"],["tsubaki-chou-lonely-planet","Tsubaki chou Lonely Planet","كوكب تسوباكي تشو الوحيد ; 椿町ロンリープラネット; Tsubaki Chou Lonely Planet"],["u19","U19","تحت سن التاسعة عشرة ; Under Nineteen"],["why_are_you_doing_this_duke","Why Are You Doing This, Duke?","لماذا تفعل هذا يا دوق؟ ; 왜 이러세요, 공작님! ; Why Are You Doing This My Duke!?"],["wu-dong-qian-kun","Wu Dong Qian Kun","حركات فنون القتال الثائرة ; Martial Movement Upheaval"],["yaonie-jiaozhu-kuai-tang-xia","Yaonie jiaozhu kuai tang xia","妖孽教主快躺下; The Demon Leader Quickly Lie Down"],["young-master-and-maid","Young Master and Maid","السيد الصغير و خادمته ; 少爺與女僕; 도련님과 메이드; BOCCHAN TO MAID"],["zelda-no-densetsu-twilight-princess","Zelda no Densetsu: Twilight Princess","اسطورة زيلدا: اميرة الشفق ; ゼルダの伝説 トワイライトプリンセス ;The Legend of Zelda - Twilight Princess"],["zui-wu-dao","Zui Wu Dao","أول واحد ; 最武道; The First 1"]]};
  const EXCLUDED_CATEGORY_SLUGS = new Set([
    "ecchi", "smut", "mature", "harem", "doujinshi", "hentai", "adult", "erotica", "yaoi", "yuri",
    "shoujo-ai", "shounen-ai", "lolicon", "shotacon", "sexual-violence", "sexual-perversion",
  ]);
  const EXCLUDED_CATEGORY_LABELS = new Set(["إيتشي", "ايتشي", "ناضج", "حريم", "انحراف جنسي", "دوجينشي", "هنتاي", "للبالغين"]);
  const ADULT_TEXT_PATTERN = /hentai|porn|nsfw|erotic|\bsex|smut|ecchi|harem|lolicon|shotacon|\bloli\b|\bshota\b|r-?18|\b18\s*\+|adult|mature|netorare|\bntr\b|yaoi|\byuri\b|doujin|هنتاي|حريم|للكبار|للبالغين/i;
  const LIVE_CHECK_LIMIT = 5;
  const VERDICT_TTL = 30 * 60 * 1000;
  const VERDICT_MAX = 300;
  const verdicts = new Map();
  const HIDDEN = new Set((SNAPSHOT.hidden || []).map((slug) => slug.toLowerCase()));
  const CLEAN = new Map((SNAPSHOT.clean || []).map((entry) => [entry[0].toLowerCase(), entry]));

  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_SPACING = 400;
  const GET_CACHE_TTL = 45_000;
  const getCache = new Map();
  let lastRequestAt = 0;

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
    // The site sits behind Cloudflare and embeds its passive /cdn-cgi/challenge-platform/scripts/jsd
    // beacon on normal pages, so only real challenge markers count.
    return /<title>\s*(?:Just a moment|Attention Required)/i.test(html)
      || /cf-chl-|cf_chl_opt|cf-challenge-running|challenges\.cloudflare\.com\/turnstile|Enable JavaScript and cookies to continue/i.test(html);
  }

  async function fetchHTML(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") {
      throw new Error("Manga Online requires the fetchv2 bridge.");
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
        lastError = new Error(`Manga Online request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) {
        throw new Error(`Manga Online response was dropped: ${response.dropReason || "size policy"}.`);
      }
      const body = await responseText(response);
      if (!body) {
        lastError = new Error("Manga Online returned an empty response.");
        continue;
      }
      if (looksLikeChallenge(body)) {
        throw new Error("Manga Online returned a bot-check page instead of content.");
      }
      if (!options.noCache) {
        if (getCache.size >= 12) getCache.delete(getCache.keys().next().value);
        getCache.set(url, { at: Date.now(), body });
      }
      return body;
    }
    throw lastError || new Error("Manga Online request failed.");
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

  function httpsURL(value) {
    const input = decodeEntities(String(value || "").trim());
    if (!input) return "";
    if (input.startsWith("https://")) return strictURL(input);
    if (input.startsWith("http://")) return strictURL(`https://${input.slice(7)}`);
    if (input.startsWith("//")) return strictURL(`https:${input}`);
    if (input.startsWith("/")) return strictURL(`${BASE_URL}${input}`);
    return "";
  }

  const SLUG = "[A-Za-z0-9][A-Za-z0-9_.+-]*";
  const CHAPTER_TOKEN = "[A-Za-z0-9][A-Za-z0-9._-]*";
  const SITE = "(?:https?://(?:www\\.)?onma\\.me)?";

  function seriesSlug(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^${SITE}/?manga/(${SLUG})/?(?:[?#].*)?$`, "i"))
      || input.match(new RegExp(`^(${SLUG})$`));
    if (!match) throw new Error("Invalid Manga Online series identifier.");
    return match[1];
  }

  function seriesURL(value) {
    return `${BASE_URL}/manga/${seriesSlug(value)}`;
  }

  // Chapter id: https://www.onma.me/manga/<slug>/<chapter>[/<page>]
  function parseChapterID(value) {
    const input = String(value || "").trim();
    const match = input.match(
      new RegExp(`^${SITE}/?manga/(${SLUG})/(${CHAPTER_TOKEN})(?:/[0-9]+)?/?(?:[?#].*)?$`, "i"),
    );
    if (!match) throw new Error("Invalid Manga Online chapter identifier.");
    return { slug: match[1], token: match[2], id: `${BASE_URL}/manga/${match[1]}/${match[2]}` };
  }

  function isoDate(text) {
    const match = String(text || "").match(/(\d{1,2})\s+([A-Z][a-z]{2})[a-z]*\.?\s+(\d{4})/);
    if (!match) {
      const slash = String(text || "").match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
      return slash ? `${slash[3]}-${slash[2].padStart(2, "0")}-${slash[1].padStart(2, "0")}` : null;
    }
    const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    const month = months.indexOf(match[2].toLowerCase()) + 1;
    if (!month) return null;
    return `${match[3]}-${String(month).padStart(2, "0")}-${match[1].padStart(2, "0")}`;
  }

  function chapterNumber(token, label) {
    if (/^[0-9]+(?:\.[0-9]+)?$/.test(token)) return Number(token);
    const fromLabel = String(label || "").match(/^\s*([0-9]+(?:\.[0-9]+)?)/);
    return fromLabel ? Number(fromLabel[1]) : null;
  }

  function normalizeText(value) {
    return String(value || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  }

  // ---- listings -----------------------------------------------------------

  // Two card layouts: the A-Z directory (.chapter-container) and the home /
  // latest-release lists (.manga-item).
  function parseListHTML(html) {
    const items = [];
    const seen = new Set();
    function add(slug, title, image) {
      const key = slug.toLowerCase();
      const clean = stripHTML(title);
      if (!clean || seen.has(key)) return;
      seen.add(key);
      const id = `${BASE_URL}/manga/${slug}`;
      items.push({ id, href: id, title: clean, image: httpsURL(image) });
    }
    const directory = new RegExp(
      `<a\\b[^>]*href="${SITE}/manga/(${SLUG})"[^>]*class="thumbnail"[^>]*>\\s*<img\\b[^>]*?src=['"]([^'"]+)['"][\\s\\S]*?<h5 class="media-heading">\\s*<a\\b[^>]*>\\s*<strong>([\\s\\S]*?)</strong>`,
      "gi",
    );
    let match;
    while ((match = directory.exec(html)) !== null) {
      // Directory cards also print the title's category labels: an adult label
      // hides the card outright, whatever the snapshot says.
      const segment = html.slice(match.index, match.index + 3000).split('<div class="col-sm-4">')[0];
      if ([...EXCLUDED_CATEGORY_LABELS].some((label) => segment.includes(label))) continue;
      add(match[1], match[3], match[2]);
    }
    const cards = new RegExp(
      `<div class="manga-item">\\s*<a\\b[^>]*href="${SITE}/manga/(${SLUG})"[^>]*>[\\s\\S]*?<img\\b[^>]*?src=['"]([^'"]+)['"][\\s\\S]*?<h3 class="manga-heading[^"]*">[\\s\\S]*?<a\\b[^>]*>([\\s\\S]*?)</a>`,
      "gi",
    );
    while ((match = cards.exec(html)) !== null) add(match[1], match[3], match[2]);
    return items;
  }

  function hasNextPage(html, page) {
    return new RegExp(`[?&]page=${page + 1}(?![0-9])`).test(html);
  }

  // ---- adult gate ---------------------------------------------------------

  function categoriesFromHTML(html) {
    const out = [];
    for (const match of String(html).matchAll(/href="[^"]*\/manga-list\/category\/([^"?#]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
      const slug = decodeURIComponent(match[1]).toLowerCase();
      if (!out.some((entry) => entry.slug === slug)) out.push({ slug, label: stripHTML(match[2]) });
    }
    return out;
  }

  function judge(title, categories) {
    if (!title) return { ok: false, reason: "its title could not be read" };
    if (!categories.length) return { ok: false, reason: "its categories could not be read" };
    const blocked = categories.filter((entry) => EXCLUDED_CATEGORY_SLUGS.has(entry.slug)
      || EXCLUDED_CATEGORY_LABELS.has(entry.label));
    if (blocked.length) return { ok: false, reason: `category ${blocked.map((entry) => entry.slug).join(", ")}` };
    if (ADULT_TEXT_PATTERN.test(title)) return { ok: false, reason: "its title carries an adult marker" };
    return { ok: true, reason: "" };
  }

  function seriesTitle(html) {
    return stripHTML((String(html).match(/<div class="panel-heading"[^>]*>([\s\S]*?)<\/div>/i) || [])[1] || "");
  }

  function chapterListOf(html, slug) {
    const start = String(html).search(/<ul class="chapters">/i);
    const markup = start === -1 ? "" : String(html).slice(start);
    const wanted = slug.toLowerCase();
    const out = [];
    const seen = new Set();
    const pattern = new RegExp(`<a\\b[^>]*href="(${SITE}/manga/(${SLUG})/(${CHAPTER_TOKEN}))"[^>]*>([\\s\\S]*?)</a>`, "gi");
    let match;
    while ((match = pattern.exec(markup)) !== null) {
      if (match[2].toLowerCase() !== wanted) continue;
      const token = match[3];
      if (seen.has(token.toLowerCase())) continue;
      seen.add(token.toLowerCase());
      const label = stripHTML(match[4]);
      // The date sits in the same <li> after the title link.
      const tail = markup.slice(pattern.lastIndex, pattern.lastIndex + 1500);
      const date = (tail.match(/class="date-chapter-title-rtl"[^>]*>([\s\S]*?)<\/div>/i) || [])[1] || "";
      out.push({ token, label, date: stripHTML(date) });
    }
    return out;
  }

  // Live verdict for one series, cached. Network or parse failures are not
  // cached and are reported as refusals by callers.
  async function seriesVerdict(slug) {
    const key = slug.toLowerCase();
    const cached = verdicts.get(key);
    if (cached && Date.now() - cached.at < VERDICT_TTL) return cached;
    const html = await fetchHTML(`${BASE_URL}/manga/${slug}`, { maxBytesHint: 8 * 1024 * 1024, noCache: true });
    const title = seriesTitle(html);
    const entry = {
      at: Date.now(),
      verdict: judge(title, categoriesFromHTML(html)),
      chapters: new Set(chapterListOf(html, slug).map((chapter) => chapter.token.toLowerCase())),
    };
    if (verdicts.size >= VERDICT_MAX) verdicts.delete(verdicts.keys().next().value);
    verdicts.set(key, entry);
    return entry;
  }

  async function requireSafeSeries(slug) {
    if (HIDDEN.has(slug.toLowerCase())) {
      throw new Error("Manga Online series is excluded by content policy (reviewed snapshot).");
    }
    const entry = await seriesVerdict(slug);
    if (!entry.verdict.ok) {
      throw new Error(`Manga Online series is excluded by content policy (${entry.verdict.reason}).`);
    }
    return entry;
  }

  // Keeps snapshot-clean titles, drops snapshot-hidden ones, and live-checks at
  // most LIVE_CHECK_LIMIT unknown titles (the rest are hidden).
  async function filterSafe(items) {
    const safe = [];
    let live = 0;
    for (const item of items) {
      let slug;
      try { slug = seriesSlug(item.id); } catch (_) { continue; }
      const key = slug.toLowerCase();
      if (HIDDEN.has(key)) continue;
      if (CLEAN.has(key)) { safe.push(item); continue; }
      const cached = verdicts.get(key);
      if (cached && Date.now() - cached.at < VERDICT_TTL) {
        if (cached.verdict.ok) safe.push(item);
        continue;
      }
      if (live >= LIVE_CHECK_LIMIT) continue;
      live += 1;
      try {
        if ((await seriesVerdict(slug)).verdict.ok) safe.push(item);
      } catch (_) { /* fail closed */ }
    }
    return safe;
  }

  // ---- handlers -----------------------------------------------------------

  function queryText(query) {
    if (query && typeof query === "object") return String(query.text || query.query || "");
    return String(query || "");
  }

  async function listPage(path, page, description) {
    const html = await fetchHTML(`${BASE_URL}${path}`, { maxBytesHint: 2 * 1024 * 1024 });
    const items = parseListHTML(html);
    if (!items.length) {
      if (page > 1) return { items: [], hasMore: false };
      throw new Error(`Manga Online ${description} returned no titles.`);
    }
    return { items: await filterSafe(items), hasMore: hasNextPage(html, page) };
  }

  function latestPage(page) {
    return listPage(page > 1 ? `/latest-release?page=${page}` : "/latest-release", page, "latest list");
  }

  function directoryPage(page) {
    return listPage(page > 1 ? `/manga-list?page=${page}` : "/manga-list", page, "directory");
  }

  // The site's own search endpoint is disallowed by its robots.txt, so search
  // matches the reviewed snapshot (English and alternative names) and, for
  // titles newer than the snapshot, the first A-Z directory page of the
  // query's first letter.
  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const text = queryText(query).trim().slice(0, 100);
    const needle = normalizeText(text);
    if (!needle || currentPage > 1) return { items: [], hasMore: false };
    const tokens = needle.split(" ");
    const found = [];
    const seen = new Set();
    for (const entry of CLEAN.values()) {
      const haystack = normalizeText(`${entry[1]} ${entry[2] || ""}`);
      if (!tokens.every((token) => haystack.includes(token))) continue;
      const id = `${BASE_URL}/manga/${entry[0]}`;
      seen.add(entry[0].toLowerCase());
      found.push({ id, href: id, title: entry[1], image: `${BASE_URL}/uploads/manga/${entry[0]}/cover/cover_250x350.jpg` });
    }
    found.sort((a, b) => {
      const an = normalizeText(a.title).startsWith(needle) ? 0 : 1;
      const bn = normalizeText(b.title).startsWith(needle) ? 0 : 1;
      return an - bn;
    });
    const letter = needle[0];
    const alpha = /[a-z]/.test(letter) ? letter.toUpperCase() : (/[0-9]/.test(letter) ? "Other" : "");
    if (alpha) {
      try {
        const html = await fetchHTML(`${BASE_URL}/manga-list?alpha=${alpha}`, { maxBytesHint: 2 * 1024 * 1024 });
        const fresh = parseListHTML(html).filter((item) => {
          const slug = seriesSlug(item.id).toLowerCase();
          return !seen.has(slug) && !HIDDEN.has(slug) && !CLEAN.has(slug)
            && tokens.every((token) => normalizeText(item.title).includes(token));
        });
        found.push(...await filterSafe(fresh));
      } catch (_) { /* snapshot results still stand */ }
    }
    return { items: found.slice(0, 40), hasMore: false };
  }

  function parseDetailsHTML(html, href, slug) {
    const title = seriesTitle(html);
    const categories = categoriesFromHTML(html);
    const verdict = judge(title, categories);
    if (!verdict.ok) throw new Error(`Manga Online series is excluded by content policy (${verdict.reason}).`);
    const authors = [];
    for (const match of html.matchAll(/href="[^"]*\/manga-list\/(?:author|artist)\/[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)) {
      const name = stripHTML(match[1]);
      if (name && !authors.includes(name)) authors.push(name);
    }
    const statusMatch = html.match(/الحالة\s*:\s*<div class="text">([\s\S]*?)<\/div>/i);
    const status = stripHTML(statusMatch ? statusMatch[1] : "") || "Unknown";
    const summary = (html.match(/<div class="managa-summary">[\s\S]*?<h5>[^<]*<\/h5>\s*<p>([\s\S]*?)<\/p>/i) || [])[1] || "";
    const cover = (html.match(/<img\b[^>]*class="img-responsive"[^>]*src='([^']+\/cover\/[^']+)'/i) || [])[1]
      || `${BASE_URL}/uploads/manga/${slug}/cover/cover_250x350.jpg`;
    return {
      id: href,
      href,
      url: href,
      title,
      description: stripHTML(summary),
      image: httpsURL(cover),
      authors,
      author: authors.join(", "),
      genres: categories.map((entry) => entry.label),
      status,
    };
  }

  async function extractDetails(id) {
    const slug = seriesSlug(id);
    if (HIDDEN.has(slug.toLowerCase())) {
      throw new Error("Manga Online series is excluded by content policy (reviewed snapshot).");
    }
    const href = seriesURL(slug);
    return parseDetailsHTML(await fetchHTML(href, { maxBytesHint: 8 * 1024 * 1024 }), href, slug);
  }

  // Only links under this series' own /manga/<slug>/ path are accepted.
  function parseChaptersHTML(html, seriesURLValue) {
    const slug = seriesSlug(seriesURLValue);
    const chapters = [];
    for (const entry of chapterListOf(html, slug)) {
      const id = `${BASE_URL}/manga/${slug}/${entry.token}`;
      chapters.push({
        id,
        href: id,
        url: id,
        title: entry.label,
        number: chapterNumber(entry.token, entry.label),
        releaseDate: isoDate(entry.date),
        language: "ar",
      });
    }
    return chapters;
  }

  async function extractChapters(id) {
    const slug = seriesSlug(id);
    if (HIDDEN.has(slug.toLowerCase())) {
      throw new Error("Manga Online series is excluded by content policy (reviewed snapshot).");
    }
    const href = seriesURL(slug);
    const html = await fetchHTML(href, { maxBytesHint: 8 * 1024 * 1024 });
    const verdict = judge(seriesTitle(html), categoriesFromHTML(html));
    if (!verdict.ok) throw new Error(`Manga Online series is excluded by content policy (${verdict.reason}).`);
    const chapters = parseChaptersHTML(html, href);
    if (!chapters.length) throw new Error("Manga Online returned no chapters for this series.");
    return chapters;
  }

  function parseImagesHTML(html, slug, token) {
    const prefix = `${BASE_URL}/uploads/manga/${slug}/chapters/${token}/`.toLowerCase();
    const pages = [];
    const seen = new Set();
    for (const tag of String(html).match(/<img\b[^>]*>/gi) || []) {
      const raw = (tag.match(/\bdata-src=['"]([^'"]+)['"]/i) || [])[1];
      if (!raw) continue;
      const url = httpsURL(raw.trim());
      // Ownership: every page must live under this series and chapter folder.
      if (!url || !url.toLowerCase().startsWith(prefix) || seen.has(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { ...IMAGE_HEADERS } });
    }
    // The reader's page selector lists every page; a shorter list means a
    // partial response and must not be presented as a complete chapter.
    const select = (String(html).match(/<select id="page-list"[\s\S]*?<\/select>/i) || [""])[0];
    const expected = (select.match(/<option\b/gi) || []).length;
    if (expected && pages.length < expected) {
      throw new Error(`Manga Online chapter returned ${pages.length} of ${expected} pages.`);
    }
    return pages;
  }

  async function extractImages(id) {
    const chapter = parseChapterID(id);
    // Content is bound to the series that passed the live check: the chapter
    // must be one of that series' own listed chapters.
    const entry = await requireSafeSeries(chapter.slug);
    if (!entry.chapters.has(chapter.token.toLowerCase())) {
      throw new Error("Manga Online chapter does not belong to the selected title.");
    }
    const html = await fetchHTML(chapter.id, { maxBytesHint: 4 * 1024 * 1024 });
    const pages = parseImagesHTML(html, chapter.slug, chapter.token);
    if (!pages.length) throw new Error("Manga Online chapter returned no readable pages.");
    return pages;
  }

  async function discoveryHome() {
    const latest = await latestPage(1);
    const directory = await directoryPage(1);
    return {
      sections: [
        { id: "latest", title: "Latest Updates", items: latest.items },
        { id: "all", title: "Manga A-Z", items: directory.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    return String(feedID || "").toLowerCase() === "all" ? directoryPage(currentPage) : latestPage(currentPage);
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
