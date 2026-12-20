"use strict";

(() => {
  const BASE_URL = "https://aniverse.fr";
  const SITE = "Aniverse";
  const HEADERS = {
    Accept: "text/html,application/xhtml+xml,application/json",
    "Accept-Language": "fr-FR,fr;q=0.9",
  };
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    Referer: `${BASE_URL}/`,
  };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_SPACING = 1000;
  const GET_CACHE_TTL = 45_000;
  const VERDICT_TTL = 6 * 60 * 60 * 1000;
  // Live title-page lookups allowed per handler call (titles the snapshot does
  // not know); the rest are hidden. Keeps every call well under the timeout at
  // ~1 request/second.
  const LOOKUP_BUDGET = 6;
  const getCache = new Map();
  const verdicts = new Map();
  let lastRequestAt = 0;

  // SNAPSHOT-BEGIN
  // Reviewed 2026-12-20. blocked: titles the site's genre filters tag adult (Adult, Mature, Smut, Ecchi,
  // Hentai, Yaoi, Yuri, ...) plus titles whose page failed this module's own gate. known: the 1500 most
  // recently updated other titles, each checked against this module's own title-page gate.
  const SNAPSHOT = {
    blocked: "1-year-no-more|14-juicy|2-5-dimensional-seduction|29-sai-dokushin-wa-isekai-de-jiyuu-ni-ikita-katta|5toubun-no-hanayome-itsuki-doujins|a-divine-masquerade|a-girl-meets-sex-toys|a-kind-world|a-notre-rythme|a-rank-boukensha-no-slow-life|a-sense-of-amusement|a-succubus-yuri-story|a-wild-dog-dreams-of-devouring|absolute-duo|after-god|after-transformation-mine-and-her-wild-fantasy|against-the-gods|aiki|aiki-s|aimane-akuma-na-kanojo-wo-produce|aime-ton-prochain|akaaka-to-shita-chi-no-monogatari|akarui-sekai-keikaku|aki-sora|albino-and-witch|alcafus|alice-in-murderland|all-because-of-you|all-i-did-was-draw-a-big-handsome-man|alya-sometimes-hides-her-feelings-in-russian-momocos-art-book|amagami-love-goes-on|amano-megumi-wa-suki-darake|amentia|amour-doux-coloc-chaud|an-active-hunter-in-hokkaido-has-been-thrown-into-a-different-world|an-easy-target|ana-satsujin|anata-no-danna-uwaki-shitemasu-yo|ane-doki|ane-naru-mono|arigatights|asa-made-jugyou-chu|ashigei-shoujo-komura-san|ashitaba-san-chi-no-muko-gurashi|asoko-de-hataraku-musubu-san|au-coeur-du-vice|au-revoir-mon-prince|ayakashi-triangle|b-reaction|back-alley-blues|baka-to-boing|baroque-k-night|bastards-dead-man|be-my-villain|become-villain-in-the-game-cultivation|becoming-a-god-by-teaching-six-sisters|best-served-cold|biao-ren|bijin-onna-joushi-takizawa-san|bing-jiao-nu-xuesheng-chengle-wo-de-shangsi|bittersweet-sweetheart|black-gakkou-ni-tsutomete-shimatta-sensei|blattodea|bloodline-in-the-dark|bocchi-the-rock-side-story-kikuri-hirois-heavy-drinking-diary|boku-dake-shitteru-ichimiya-san|boku-no-futatsu-no-tsubasa|boku-no-heya-ga-dungeon-no-kyuukeijo-ni-natteshimatta-ken|boku-no-kanojo-ga-majime-sugiru-shoujo-bitch-na-ken|boku-no-kanojo-sensei|bowsette-saga|boy-skirt|btooom|bucket-list-of-the-dead|busted-darklord|cafe-yokai|cage-of-eden|ce-croco-mourra-dans-100-jours|chainsaw-man-digital-colored|change-your-story|cherry-x-cherry|chief-seduction-officer|choujin-koukousei-tachi-wa-isekai-demo-yoyuu-de-ikinuku-you-desu|choujin-x|chunqing-yatou-huolala|city-hunter|classmate-kamimura-yuuka-wa-kou-itta|cosplay-cops|craftsman|creep-in|crying-freeman|cuffing-cupid|danshi-koukousei-wo-yashinaitai-onee-san-no-hanashi|darashinai-desu-hotta-sensei|darling-in-the-franxx|dead-tube|deadpool-samurai|dears|deaths-choice|deathtopia|demon-kings-confession|demon-slave|demon-spirit-seed-manual|demons-sword-master-of-excalibur-school|devilman|diabolik-lovers-more-blood-anthology-mukami-arc|divine-leveling-system|do-chokkyuu-kareshi-x-kanojo|dofus|dog-ningen|domestic-na-kanojo|douyara-boku-no-hanayome-wa-onnakishidan-na-you-de|dragon-who|dragons-rioting|dreamland|dungeon-kurashi-no-moto-yuusha|dungeon-ni-hisomu-yandere-na-kanojo-ni-ore-wa-nandomo-korosareru|dungeon-seeker|eden-its-an-endless-world|edens-zero|eiyuu-kyoushitsu|endless-eden|entre-ses-mains|eroko-san-on-the-attack|escape-ray|fairy-tail|fairy-tail-100-years-quest|fairy-tail-s|fallen-dog-god-slashdog|fechippuru-our-innocent-love|female-cultivators-are-after-me|final-girl|fire-fire-fire|first-rate-master|floor-ni-maou-ga-imasu|flowers-of-evil|fragments-de-la-nuit|frogman|from-beast-tamer-to-beast-girl-conqueror|from-goblin-to-goblin-god|fugue-across-worlds|futari-ecchi-for-ladies|fuufu-ijou-koibito-miman|gakuen-dragon-slayer|gal-gohan|gamble-fish|game-obu-familia-family-senki|ge-good-ending|gentleman-devil|getsuyoubi-no-tawawa|gigant|girigiri-saegiru-katagiri-san|girlfriend-manual|girls-who-report-the-color-of-their-underwear-to-me-everyday-for-some-reason|gleipnir|goblin-slayer-gaiden-2-tsubanari-no-daikatana|god-gave-me-this-awkward-superpower-what-is-it-for|goddess-cafe-terrace|godeath-megami-no-ketsumyaku|gods-id-card|great-teacher-onizuka|green-skin|grisaia-no-kajitsu|gto-paradise-lost|gun-ota-ga-mahou-sekai-ni-tensei-shitara-gendai-heiki-de-guntai-harem-wo|gun-x-clover|gyaru-sen|gyaru-to-gyaru-no-yuri|hagure-yuusha-no-kichiku-bigaku|hajimete-no-gal|half-and-half|hana-fuda|hanako-in-the-24th-ward|hanazono-merry-go-round|happy-negative-marriage|hare-kon|harem-in-the-labyrinth-of-another-world|haru-no-yuki-o-tokasu-you-ni|haru-to-natsu|hazeshift|hazure-waku-no-joutai-ijou-skill-de-saikyou-ni-natta-ore-ga-subete-wo-juurin|hen|henjo-the-strange-female-high-schooler-amaguri-senko|henkoi|hidan-no-aria|high-school-dxd|hiota-no-kanojo-ga-ore-no-motteru-eroge-ni-kyoumi-shinshin-nanda-ga|hisshou-dungeon-unei-houhou|hochiya-san-wa-amariaru|holy-knight|honey-trap-share-house|how-i-got-your-mother-pregnant-with-logical-deduction|how-to-be-a-dark-heros-daughter|how-to-get-my-husband-on-my-side|how-to-win-over-an-alpha-male|hozuki-san-chi-no-aneki|hundred|i-am-your-revenge|i-became-an-evolving-space-monster|i-didnt-mean-to-seduce-the-male-lead|i-killed-my-husband-and-inherited-the-estate|i-picked-up-a-demon-lord-as-a-maid|i-plan-to-end-this-possession|i-the-female-robot|i-tried-asking-in-dogeza|i-was-reborn-as-the-villainess-father-and-i-need-xxx-to-survive|ichiban-ushiro-no-daimaou|ichigo-100|id-rather-marry-a-spirit-tablet-than-be-a-concubine|ienai-himitsu-no-aishikata|ijiranaide-nagatoro-san|ikebukuro-hatsu-zensekai-yuki|im-a-loser|im-a-neet-and-my-elder-sister-is-perverted|im-getting-married-to-a-girl-i-hate-in-my-class|im-sandwiched-between-sweet-and-spicy-step-sisters|im-stuck-on-the-same-day-for-a-thousand-years|im-the-evil-lord-of-an-intergalactic-empire|immortal-swordsman-in-the-reverse-world|imouto-ga-1-nichi-1-kai-shika-me-wo-awasete-kurenai|infection|ingoshima|intensement-radieux|io|iron-ladies|isekai-de-slow-life-wo-ganbou|isekai-de-tochi-wo-katte-noujou-wo-tsukurou|isekai-desu-ga-mamono-saibai-shiteimasu|isekai-maou-to-shoukan-shoujo-no-dorei-majutsu|isekai-shihai-no-skill-taker-zero-kara-hajimeru-dorei-harem|isekai-shoukan-oji-san-no-juumusou-life|isekai-shoukan-wa-nidome-desu|isekai-yurutto-survival-seikatsu-gakkou-no-minna-to-isekai-no-mujintou-ni|isuca|its-not-that-i-want-to-wear-womens-clothing|ive-got-bigger-boobs-than-your-girlfriend|jaryuu-tensei|jeux-interdits-avec-ma-cherie|jichou-shinai-motoyuusha-no-tsuyokute-tanoshii-new-game|jigokuraku-oohashi|jikan-teishi-yuusha|jingai-no-yome-to-ichaicha-suru-anthology-comic|jishou-f-rank-no-oniisama-ga-game-de-hyouka-sareru-gakuen-no-chouten-ni-kunrin|jitsu-wa-ore-saikyou-deshita|jojos-bizarre-adventure-part-2-battle-tendency|jojos-bizarre-adventure-part-3-stardust-crusaders|jojos-bizarre-adventure-part-4-diamond-is-unbreakable|jojos-bizarre-adventure-part-5-golden-wind|jojos-bizarre-adventure-part-6-stone-ocean|jojos-bizarre-adventure-part-7-steel-ball-run|jojos-bizarre-adventure-part-8-jojolion|jojos-bizarre-adventure-part-9-the-jojolands|just-friends|juujika-no-rokunin|kaette-kudasai-akutsu-san|kaiko-sareta-ankoku-heishi-30-dai-no-slow-na-second-life|kakkou-no-iinazuke|kakunaru-ue-wa|kamiyama-san-no-kamibukuro-no-naka-ni-wa|kanojo-no-kagi-wo-akeru-houhou|kanojo-okarishimasu|kanojo-shoukan-shimashita|kawaikereba-hentai-demo-suki-ni-natte-kuremasu-ka|kekkon-yubiwa-monogatari|kenja-no-mago|kenshirou-ni-yoroshiku|kichiku-eiyuu|kikan-shita-yuusha-no-gojitsudan|killing-bites|kimi-to-boku-no-saigo-no-senjo-arui-wa-sekai-ga-hajimaru-seisen|kimi-wa-008|kimi-wa-midara-na-boku-no-joou|kimiiro-focus|kimikiss-various-heroines|kingdom-of-z|kiruru-kill-me|kiryuuin-kaya-ni-chi-wo-suwareru-dake-no-kantan-na-oshigoto|kishuku-gakko-no-juliet|kiss-me-in-the-dark-of-night|kodomo-no-jikan|koe-de-oshigoto|koi-wa-sekai-seifuku-no-ato-de|koitsura-no-shoutai-ga-onna-da-to-ore-dake-ga-shitteiru|koko-wa-ore-ni-makasete-saki-ni-ike-to-itte-kara-10-nen-ga-tattara-densetsu-ni|kono-shima-ni-wa-midara-de-jaaku-na-mono-ga-sumu|kou-1-desu-ga-isekai-de-joushu-hajimemashita|kou-2-ni-time-leap-shita-ore-ga-touji-suki-datta-sensei-ni-kokutta-kekka|kouritsuchuu-madoushi-daini-no-jinsei-de-madou-wo-kiwameru|kujibiki-tokushou-musou-harem-ken|kuro-gal-san-ga-kuru|kuro-no-maou|kuzu-no-honkai|kyuuketsuki-marguerite-to-kuenai-gokinjo|la-maitre-epeiste-avec-qui-je-vis-est-tellement-mignonne-que-je-suis-heureux|la-poupee-de-coton-et-le-maniaque-obsessionnel|la-tombe-du-cygne|lamour-trop-tard|lattaque-des-titans|le-cours-prive-du-desir|le-heros-ma-tout-pris-alors-jai-cree-un-groupe-avec-sa-mere|le-quotidien-dun-aimable-orc|le-voeu-du-diable|les-sept-princesses-endormies|life-howling|lilies-voice-wear-wind|lilim-kiss|lily|long-yin-monster|lord-of-the-universe|lost-in-the-cloud|lost-in-translation|love-and-sex|love-kyo-my-private-tutor-is-too-xxx-for-me-to-study|love-replica|lovephobia|lucky-mia|lust-geass|mad-chimera-world|madan-no-ou-to-vanadis|maga-tsuki|mage-and-demon-queen|magical-task-force-asuka|magika-no-kenshi-to-shoukan-maou|main-character-hides-his-strength-light-novel|maken-ki|makikomarete-isekai-teni-suru-yatsu-wa-taitei-cheat|maou-na-ore-to-ghoul-no-yubiwa|maou-no-hajimekata|maou-sama-no-machizukuri-saikyou-no-dungeon-wa-kindai-toshi|marshal-wolfs-double-favorite|martial-evolution-the-beast-king-awakens|martial-peak|matchmaking-of-the-amagami-household|me-and-my-professor|medaka-box|medaka-kuroiwa-is-impervious-to-my-charms|meiyaku-no-leviathan|metropolitan-system|midnight-secretary|midori-days|minamoto-kun-monogatari|minecraft-waifu|miseru-mitsumeru-futari-dake|mission-in-harem|mojito|mon-amour-epouse-moi-a-nouveau|mon-plus-grand-secret|monster-breeder-in-another-world|monster-musume-no-iru-nichijou|moriguchi-orito-no-teiougaku|mousou-shoujo-seo-yukino|mujintou-de-elf-to-kyoudou-seikatsu|mushoku-tensei-jobless-reincarnation|muv-luv-unlimited|mx0|my-apocalyptic-miss|my-boyfriend-from-another-world|my-dress-up-darling|my-girlfriend-is-8-meters-tall|my-girlfriend-returned-as-a-dragon|my-harem-grew-so-large-i-was-forced-to-ascend|my-house-burned-down-and-my-life-didnt-matter-so-i-bought-a-dark-elf-slave-with|my-in-laws-are-obsessed-with-me|my-neighbor-the-lustful-elf|my-sister-is-a-superstar|nadeshiko-hiyori|nana-to-kaoru-black-label|nazo-no-kanojo-x|necromance|neet-dakedo-hello-work-ni-ittara-isekai-ni-tsuretekareta|nei-and-soutas-petite-manga|netsuzou-trap-ntr|niku-kyu|nine-yang-emperor|nise-seiken-monogatari-osananajimi-no-seijo-wo-uttara-michizure-ni-sareta|no-game-no-life|no-game-no-life-dai-2-shou-toubu-rengou-hen|no-guard-wife|nobukuni-san-does-she-like-me|non-tua|nozo-x-kimi|nu-cuoi-phan-xet|nuns-with-guns|okaeri-alice|olympic-goddess-nadeshiko-dormitory-medal-rice|omiai-aite-wa-oshiego-tsuyoki-na-mondaiji|on-a-leash|one-more-time-sir|one-piece-dj-kimi-to-asobu|onecha|onna-yuusha-to-shota-orc|ookii-kouhai-wa-suki-desu-ka|ore-no-genjitsu-wa-renai-game-ka-to-omottara-inochigake-no-game-datta|ore-no-ie-ga-maryoku-spot-datta-ken-sundeiru-dake-de-sekai-saikyou|origin|oshi-no-ko|oshioki-execute|otaku-no-tonari-wa-elf-desu-ka|pale-blue-eyes|parasite-girl-sana-parasistence-sana|partenaire-nocturne|pastel|peerless-doctor-in-the-city|permission-of-bite|please-bully-me-miss-villainess|please-put-them-on-takamine-san|plunderer|pokemon-dj-dating-a-team-magma-grunt|pour-daphne|predatory-bride|predatory-marriage|princess-lover-pure-my-heart|princess-please-stay-away-from-me|prison-school|pungwoon-inn|puppy-lovers|r402|rakujitsu-no-pathos|raw-hero|real-account|red-line|redo-of-healer|reincarnated-murim-lord|reincarnation-coliseum-the-weakest-skill-conquers-the-strongest-women-and|rendezvous-hun|rising-with-the-monsters|rising-x-rydeen|road-to-kingdom|rohan-au-louvre|roxana|s-flower|s-rank-monster-no-behemoth-dakedo-neko-to-machigawarete-elf-musume-no-pet-to|saijaku-muhai-no-bahamut|saikin-kono-sekai-wa-watashi-dake-no-mono-ni-narimashita|saikyou-no-shuzoku-ga-ningen-datta-ken|samayoeru-tenseishatachi-no-revival-game|saotome-girl-hitakakusu|satans-purity|school-flower-master|seashell-boy|seen-across-the-bridge|seirei-tsukai-no-blade-dance|sekai-de-ichiban-oppai-ga-suki|sekirei|semelparous|senran-kagura-spark|sensitive-boy|senteur-dete|sentouin-hakenshimasu|seress-resolve-the-battle-for-humanity|shachiku-succubus-no-hanashi|she-wasnt-a-guy|shed-that-skin-ryugasaki-san|shes-a-keeper|shijou-saikyou-no-daimaou-murabito-a-ni-tensei-suru|shimoneta-to-iu-gainen-ga-sonzai-shinai-taikutsu-na-sekai-manmaru-hen|shindou-yuusha-to-maid-onee-san|shingan-no-yuusha|shinju-no-nectar|shinsekai-yori|shiro-madoushi-syrup-san|shokugeki-no-souma-le-dessert|shuraba-lovers|shut-up-evil-dragon-i-dont-want-to-raise-a-child-with-you-anymore|siren|sky-high-survival|skylie|sois-un-bad-boy|sokuochi-mayuri-chan|sono-bijin-otoko-fushidara-ni-tsuki|sono-mono-nochi-ni|sora-no-otoshimono|sore-ga-kanojo-no-seigi-nara|sore-wa-rei-no-shiwaza-desu|soukyuu-no-shihai-sha-isekai-oppai-musouden|special-agent-dragon-soul|sperman|starving-anonymous|stravaganza-isai-no-hime|succubus-and-hitman|sun-ken-rock|sundome|suuji-de-sukuu-jakushou-kokka|sweets-in-suit|tadashii-kodomo-no-tsukurikata|tadokoro-san-tatsubon|talented-genius|tama-kick|tawawa-na-oppai-wa-suki-desu-ka-kyonyuu-shoujo-anthology-comic|tears-on-a-withered-flower|tejina-senpai|temple|tensei-inja-wa-hokuso-emu|tensei-nihakobinin-no-isekai-kouryakuhou|tensei-pandemic|tensei-shitara-dai-nana-ouji-datta-node-kimamani-majutsu-wo-kiwamemasu|the-apocalypse-is-here|the-archduchesss-loyal-shapeshifter|the-brave-wish-revenging|the-bridal-night|the-bugle-call|the-eminence-in-shadow|the-former-hero-wants-to-live-peacefully|the-girl-next-door-sun|the-god-of-game-of-god|the-hardworking-vice-president|the-hero-who-returned-remains-the-strongest-in-the-modern-world|the-house-you-live-in|the-iceblade-magician-rules-over-the-world|the-irregular-of-the-royal-academy-of-magic|the-legendary-hero-is-dead|the-moon-of-the-cliff|the-peenky-promise|the-reaper-and-the-waiting|the-reincarnation-magician-of-the-inferior-eyes|the-road-to-you|the-seventh-client|the-shiunji-family-children|the-straight-girls-perfect-match|the-strongest-dull-princes-secret-battle-for-the-throne|the-sultans-love|the-warriors-ballad|the-worlds-fastest-level-up|the-young-lord-wants-to-kiss-the-maid|this-might-be-crazy|this-star|thus-spoke-kishibe-rohan|tip-to-taming-the-flirting-girl|to-love-ru|to-love-ru-darkness|to-you-we-were-demons|tokyo-ghoul|tonari-no-seki-no-yatsu-ga-souiu-me-de-mitekuru|tora-kiss-a-school-odyssey|toy-complex|transmigrating-into-a-cultivation-novel-to-form-a-harem|tromper-nest-pas-un-crime|tsugumomo|tsukiatte-agete-mo-ii-ka-na|tsuujou-kougeki-ga-zentai-kougeki-de-ni-kai-kougeki-no-okaasan-wa-suki-desu-ka|umi-no-misaki|unbalance-x-2|unbalance-x-3|under-the-oak-tree|unlimited-level-up-with-my-immortality-skill|until-death-do-us-part|uwa-koi|vengeful-girl-with-her-ceo|virus-girlfriend|wakamono-no-kuro-mahoubanare-ga-shinkoku-desuga-shuushoku-shite-mitara-taiguu|what-bounds|when-the-counts-illegitimate-daughter-gets-married|whos-your-daddy|wicked-trapper-hunter-of-heroes|winter-wolf|without-a-daoist-partner-i-will-die|worlds-end-harem|worlds-end-harem-fantasia|yancha-gal-no-anjou-san|yankee-jk-kuzuhana-chan|yankee-jk-kuzuhana-chan-another-side-of-heroine|yojouhan-isekai-kouryuuki|yomotsu-hegui-shisha-no-kuni-no-kajitsu|yume-dakedo|zen-martial-arts-academy|zero-no-tsukaima|zettai-ni-hatarakitakunai-dungeon-master-ga-damin-wo-musaboru-made|zutto-otokonoko-da-to-omotte-ita-gakitaishou-ga-onnanoko-deshita",
    known: "1-2-love|100-demons-of-love|100-jours-avant-ta-mort|100-no-kimi-e|100-year-old-top-chef|21h19min19s|3-year-contract-with-the-grim-reaper|30-years-since-the-prologue|4-amours-et-1-romance|44th-period-survival-class|60-frames-ahead|99-reinforced-wooden-stick|990k-ex-life-hunter|a-barbarian-from-the-medieval-era|a-cat-adopted-by-a-wolf-family|a-certain-dark-sides-item|a-certain-magical-index|a-certain-scientific-accelerator|a-certain-scientific-dark-matter|a-certain-scientific-mental-out|a-certain-scientific-railgun|a-certain-scientific-railgun-astral-buddy|a-delinquent-devoted-to-love|a-dragon-lives-in-kunlun|a-dragonslayers-peerless-regression|a-druids-healing-days|a-future-like-that-is-a-lie|a-genoux-votre-majeste|a-girl-clumsy-with-her-words|a-girl-like-alien|a-happy-ending-after-divorce|a-journey-beyond-heaven|a-la-recherche-de-la-nouvelle-reine|a-lassaut-du-roi|a-lifelong-yearning-for-you|a-maid-was-more-of-a-calling-than-a-princess|a-marriage-alliance-for-revenge|a-mercenarys-rebirth-among-nobles|a-modern-man-who-transmigrated-into-the-murim-world|a-mountain-of-corpses-a-sea-of-blood|a-perfect-ending-plan-of-the-villain-in-a-fairy-tale|a-regressors-tale-of-cultivation-2|a-returners-magic-should-be-special|a-saint-who-was-adopted-by-the-grand-duke|a-silent-voice|a-sunny-night-walk|a-tous-ceux-qui-veulent-ma-decheance|a-tout-ce-que-la-reine-dechue-aimait|a-wild-last-boss-appeared|a-wimps-strategy-guide-to-conquer-the-tower|about-things-that-havent-occurred-yet|absolute-dominion|absolute-regression|absolute-sword-sense|academys-genius-swordmaster|accepte-cette-pourriture|accepte-moi|accidental-assassin|actually-i-was-the-real-one|ad-astra-in-africa|ad-astra-scipio-to-hannibal|adventures-of-an-undead-who-became-paladin|after-10-000-years-i-will-do-whatever-i-want|after-a-meal|after-achieving-financial-freedom-they-offered-their-loyalty|after-i-died-my-boy-groom|after-rebirth-i-used-mirror-reversal-for-vengeance|after-returning-to-farming-national-level-tycoons-flock-in|after-transmigrating-into-a-novel-im-spoiled-by-five-little-villains|agatha|aisanai-to-iwaremashitemo-moto-maou-no-hakushaku-reijou-wa-kimajime-gunjin-ni|ajin|akb49-the-rules-against-love|akira-edition-originale|akira-failing-in-love|alerte-bestiale|all-hail-the-sect-leader|all-my-alter-egos-are-tycoons|all-of-us-are-dead|alpha|altair-a-record-of-battles|alya-sometimes-hides-her-feelings-in-russian|am-i-the-daughter|amelias-curious-romance|amer-beton|an-imperfect-kiss|an-s-rank-hunters-healing-journey-with-monsters|an-unseemly-lady|anansi-maitresse-dechue|angels-of-death|another|ao-no-hako|aoashi-brother-foot|apocalypse-bringer-mynoghra|apocalypse-online|apocalypse-villainess-survival-of-a-corporate-slave|apocalyptic-thief|apotheosis-bai-lian-cheng-shen|apprends-moi-lamour|apprivoiser-mon-frere-insupportable|archmage-transcending-through-regression|area-d-inoyouiki|arsene-lupin|as-leticia-wishes|ascension|ascension-of-the-great-dao|ash-the-gray-fired-from-the-imperial-knights|asha-of-the-borderlands|assassination-classroom|astra-lost-in-space|astral-pet-store|attaque|au-choeur-de-la-nuit|au-dela-des-rumeurs|avant-la-moisson|awesome-shut-in-necromancer|baby-lynx-of-the-tiger-family|baby-tyrant|babysitting-dabord-amour-apres|back-to-spring|back-to-you|bad-born-blood|bakuman|bakuon-rettou|battle-royale|batuque|be-by-my-side|beast-complex|beast-tamer|beastly-things|beatrice|became-a-medieval-fantasy-wizard|became-the-rebel-of-the-necromancer-family|becoming-a-family-with-the-duke-and-his-dear-son|becoming-a-wicked-witch-taking-the-paladins-first-night|becoming-the-villains-family|berserk|besoin-de-la-redemption|bestiarius|billy-bat|black-butler|black-killer-whale-baby|blood-and-butterflies|blood-reverie|blood-system|blue-lock|bocchi-the-rock|bonne-nuit-punpun|book-girl-and-the-suicidal-mime|boruto-two-blue-vortex|boukansha-no-koi|boyfriends|breakers|brothers-sick-love-2|brule-en-enfer-maitresse|buddy-go|build-up|bungou-stray-dogs|burlesque-downstairs-story|caged-by-his-obsession|canvas-wo-kimi-de-umeru-made|cartel|castle-swimmer|catastrophic-necromancer|catastrophic-priest|ce-mariage-est-rate|ce-que-cest-detre-un-mechant|ce-qui-se-cache-derriere-son-sourire|cendrillon-et-lamour-a-duree-limitee|centuria|ceos-sudden-proposal|cette-servante-rend-fou-lempereur|ceux-qui-vivent-dans-son-jardin|change-moi|chateau-dambre|cheonma-est-une-streameuse-mignonne|childcare-diary-with-the-villain|childhood-friend-of-the-zenith|children-of-the-rune|chizuru-no-yoake-watashi-ni-ichizuna-danna-sama|chosen-as-the-villainesss-favorite|chronicles-of-the-demon-faction|chronicles-of-the-demon-slaying-cultivator|chronicles-of-the-lazy-sovereign|chute-libre|classi9|claymore|clever-cleaning-life-of-the-returned-genius-hunter|coincee-dans-le-corps-de-mon-frere|colorist|comment-satisfaire-le-diable|complots-et-trahisons-la-princesse-assassinee|confession|conquering-the-world-with-a-single-punch|copying-skills-with-affinity|coq-de-combat|couple-a-temps-partiel|crazy-level-up-system|crime-and-punishment-a-falsified-romance|criminelles-fiancailles|crimson-karma|crimson-yaksha|crowning-game|cruel-salut|ctrl-alt-resign|cursed-princess-club|d-gray-man|damn-necromancer|damn-reincarnation|danchigai|dandadan|dangereux-sourire|dao-of-the-bizarre-immortal|darling-why-do-you-regret-it|daytime-in-the-bunker|de-grace|dead-but-not-gone|dead-dead-demons-dededede-destruction|dead-rock|deadlife|dealing-with-demons|dear-anonymous-benefactor|dear-sam|death-note-tokubetsu-yomikiri|death-penalty|defiance-of-the-fall|delinquent-and-the-gangster-princess|demain|demon-slayer|demonic-beast-hunter-survival-guide|demonic-emperor|destiny-unchain-online|devenu-membre-dun-groupe-de-k-pop|dice|dimension-w|disease|divorce-tant-desire|do-you-want-me-to-lend-you-a-lighter|doctors-rebirth|dokuzu|dont-be-too-nice|dont-look-for-the-resurrected-villainess|dont-mind-me-daddy|doomsday-sword-god|dorei-tensei-sono-dorei-saikyou-no-moto-ouji-ni-tsuki|dorohedoro|doubt|dragon-head|dragon-head-edition-double|dragondaily|drawing-romance|drcl-midnight-children|dreamland-remaster|drifters|duchess-in-ruins|duchesse-par-nature|duke-richards-haven|dukedoms-legendary-prodigy|dungeon-crawler-carl|dungeon-odyssey|dungeon-reset|eat-and-go|echoes-of-the-reverse-planet|elden-ring-become-lord|eleceed|electrifying-confession|embers|emperor-of-solo-play|empresss-will-love|en-fait-je-suis-le-petit-fils-dun-milliardaire|en-travesti-i-became-a-fake-prince|engaged-to-the-blind-duke|entomologist-in-sichuan-tang-clan|epouse-en-mission|erica-when-my-friend-obsesses-over-me|error-the-echo|espionnage-delites|eternal-club|eux-quatre|evangelines-sword|even-when-im-dead|even-without-your-love|everyone-loves-her|evil-hunter|evolution-begins-with-a-big-tree|ex-gem|ex-love-review|f-class-destiny-hunter|fading-vows|failed-to-abandon-the-villain|fairy-tail-blue-mistral|fairy-tail-city-hero|fairy-tail-la-grande-aventure-de-happy|fairy-tail-re-fantasia|fairy-tail-zer|fantasy-enlistment-squad|fatal-favoritism|fell-into-the-murim-with-an-insta-kill-skill|fight-delivery|fighting-is-too-easy|fighting-ward|figurante-en-fuite|finding-humanity|flawed|for-the-third-time|for-your-perfect-ending|forced-to-date-with-boss-everyday|forever-out-of-reach|fortune-telling-lady|fou-damour|freaks-cafe|freesia|from-today-on-its-my-turn|fuguu-no-reijou-wa-kitai-no-hikari-mahoutsukai-ni-misomerare-hanahiraku|full-time-awakening|full-time-hunter-i-hunt-the-world|futari-bus|gachiakuta|gachikoi-maou-sama|gagner-mon-destin-tragique|gal-yome-no-himitsu|galaxias|gamaran|gamaran-le-tournoi-ultime|garbage-time|genius-archers-streaming|genius-healers-regression|genius-martial-arts-trainer|genius-of-the-unique-lineage|genkai-dokushin-joshi-26-gohan|ghost-fixers|gintama|girl-meets-rock|girls-of-the-wilds|giselle-the-unbreakable|glenn-ichinose-la-catastrophe-de-ses-16-ans|global-awakening-the-synthesis-master-starts-with-an-undead-army|global-class-change-i-am-the-invincible-shadow-monarch|global-martial-arts|gloutons-and-dragons|go-deok-chun-ui-food-truck|goblin-corporation|god-level-assassin-im-the-shadow|god-of-blackfield|god-of-killers|goddess-of-fortune|godstears-legacy|gokurakugai|got-a-gallery-in-the-wild|got-dropped-into-a-ghost-story-still-gotta-work|grand-duc-cetait-une-erreur|green-blood|gunnm|gunnm-last-order|gunnm-mars-chronicle|gunnm-other-stories|haikyuu|haimiya-est-effroyablement-mignonne|hair-growth-maniac|hajime-no-ippo|hal-ayase-umi|han-dae-sung-returned-from-hell|hanamaru-kindergarten|hand-jumper|hanlim-gym|hate-girl|healing-at-the-academy-convenience-store|heavenly-demon-apocalypse|heavenly-demon-cultivation-simulation|heavenly-exorcism|heavenly-grand-archives-young-master|hectopascal|hello-baby|hellogin|hells-paradise-jigokuraku|hellsing|helmut-the-forsaken-child|her-game-of-go|hermes-beloved|hero-killer-2|hero-x-demon-queen|hideout|hiding-a-logistics-center-in-the-apocalypse|hiding-my-identity-from-my-husband|hiding-out-in-an-apocalypse|hiding-the-archdukes-humiliating-history|higanjima-lile-des-vampires|high-class-society|high-martial-world-one-hand-to-overwhelm-three-thousand-emperors|high-school-conquest-war-against-bullies|high-school-mercenary|higurashi-no-naku-koro-ni-himatsubushi-hen|higurashi-no-naku-koro-ni-kai-meakashi-hen|higurashi-no-naku-koro-ni-onikakushi-hen|higurashi-no-naku-koro-ni-tatarigoroshi-hen|higurashi-no-naku-koro-ni-watanagashi-hen|himaris-surroundings|himaten|himizu|hinomaru-zumou|hitogatana|hitoner|honbul-flame-of-the-soul|honey-im-going-on-strike|horimiya|how-dare-you|how-is-this-hot-duke-just-a-background-character|how-to-get-on-the-heroines-flower-path|how-to-hide-the-emperors-child|how-to-survive-as-a-maid-in-a-horror-game|hunter-x-hunter|husband-thief|hwarims-divine-brush|i-accidentally-resurrected-my-dead-husband|i-accidentally-seduced-the-male-leads-younger-brother|i-adopted-the-male-lead|i-am-the-precious-daughter-of-the-greatest-villain-in-the-fantasy-world|i-am-the-sorcerer-king|i-am-the-strongest-transcendent|i-am-the-villain|i-became-a-leader-in-a-wretched-prison|i-became-a-married-man-in-another-world|i-became-a-munchkin-skill-thief|i-became-a-part-time-employee-for-gods|i-became-the-berserker-of-the-world-i-created|i-became-the-first-prince-legend-of-swords-song|i-became-the-genius-bastard-of-a-noble-dark-clan|i-became-the-male-leads-adopted-daughter|i-became-the-owner-of-a-poor-estate|i-became-the-scoundrel-of-the-cheon-family|i-became-the-tyrant-of-a-defense-game|i-became-the-villain-the-hero-is-obsessed-with|i-bought-the-villains-with-money|i-cant-help-but-be-concerned-about-nekota|i-dominate-a-magical-continent-with-an-industrial-revolution|i-fell-in-love-so-i-tried-livestreaming|i-got-the-weakest-class-but-i-rule-the-calamity|i-have-a-crush-at-work|i-killed-the-player-of-the-academy|i-like-your-pheromones|i-listened-to-my-husband-and-brought-in-a-lover|i-ll-be-the-matriarch-in-this-life|i-love-yoo|i-made-friends-with-the-second-prettiest-girl-in-my-class|i-married-the-dragon-i-killed|i-met-the-male-lead-in-prison-2023|i-obtained-a-mythic-item|i-only-came-to-find-my-dad|i-only-need-the-dukes-child|i-picked-up-a-grimoire-and-became-a-wizard|i-played-the-role-of-the-adopted-daughter-too-well|i-possessed-a-villainess-but-i-wanna-raise-cats|i-raised-a-black-dragon|i-raised-cinderella-preciously|i-raised-my-younger-sister-beautifully|i-ran-away-and-got-married|i-really-dont-want-to-learn-forbidden-spells|i-reincarnated-as-the-crazed-heir|i-returned-thinking-it-was-the-ending-but-the-genre-changed|i-simply-cared-for-my-frail-dad|i-started-with-the-mythical-talent-killing-gods-with-one-sword|i-ushered-in-the-age-of-mythical-pet-beasts|i-want-to-end-this-love-game|i-was-reincarnated-as-the-villainesss-sister|i-was-the-final-boss|i-will-become-the-ex-wife-of-the-beast|i-will-buy-divine-power-with-money|i-will-escape-from-the-flower-of-ordeals|ib-instant-bullet|ichi-the-witch|ichiro-heian|id-rather-be-the-king|ill-quit-as-the-empress|illusion-hunter-from-another-world|im-a-hero-but-the-heroines-are-trying-to-kill-me|im-a-villain-but-im-favored|im-a-villainess-but-i-wont-live-like-one|im-an-evil-god|im-being-raised-by-villains|im-dating-a-psychopath|im-fine-thank-you-and-you|im-her-dad|im-imprisoned-by-the-mad-dog-i-raised|im-not-a-football-genius|im-not-that-kind-of-talent|im-only-a-stepmother-but-my-daughter-is-just-so-cute|im-really-not-the-evil-gods-lackey-2|im-secretly-dating-the-emperor-but-i-dont-know-that|im-the-grim-reaper|im-the-max-level-newbie|im-the-only-one-who-doesnt-know-the-villainess-is-a-man|im-trapped-in-this-day-for-three-thousand-years|impure-blood-regression|in-the-garden-of-may|in-the-name-of-special-contract-marriage|in-the-night-consumed-by-blades-i-walk|infinite-affixes-magician|infinite-evolution-starting-from-zero|infinite-mage|infinite-titles|initializing-the-sect-system|innocent|innocent-rouge|insomniaques|internet-explorer|interracial-protection-administration|introverted-us|invincible-mumu|invitation-de-la-concubine|iris-la-lady-au-smartphone|iryuu-team-medical-dragon|is-it-bad-that-the-main-characters-a-roleplayer|isekai-dans-lautre-monde-une-fois-de-plus|iseops-romance|it-was-love-at-first-sight-mr-villain|its-annoying-because-my-childhood-friend-is-an-archmage|its-just-business|its-time-to-stop-looking-for-a-new-family|jacksons-diary|jagaaaaaan|je-plaque-tout-pour-vendre-du-cola|je-suis-devenue-la-fille-du-duc-fantome|je-vais-changer-cette-tragedie|je-vais-divorcer-le-grand-frere-de-la-protagoniste|jeamjincheongyeong|jio-le-marchand-de-parchemins-magiques|jojos-bizarre-adventure-crazy-diamonds-demonic-heartbreak|jojos-bizarre-adventure-part-1-phantom-blood|joseon-yaksha|jour-apres-jour|judge|jungle-juice|just-2-weeks|just-perfect|just-the-way-you-are|just-twilight|k-on|kagurabachi|kaguya-sama-love-is-war|karakuri-circus|kariel-the-warrior|kenka-revenge|ki-itchi-vs|kidnapped-dragons|kiichi|kikenai-yoru-wa-nai|killer-peter|killer-reborn|killing-guard|killing-killer|killing-time|kim-oh-jin-and-the-strange-beasts|kindaichi-shounen-no-jikenbo|kindergarten-wars|king-of-beasts|king-of-the-octagon|kingdom|kings-game|knights-of-sidonia|koi-neko|kowloon-generic-romance|kumo-desu-ga-nani-ka-daily-life-of-the-four-spider-sisters|kurokami-black-god|kusakabe-kachou-no-koi-wa-yawaraka|kyokutou-chimeratica|la-belle-fille-du-grand-duc-est-feroce|la-benjamine-est-une-archimage|la-bete-aveugle-est-a-moi|la-duchesse-dechue|la-fille-ainee-du-clan-dang-protege-sa-famille|la-gouvernante-secrete-de-lord-preston|la-ligne-qui-nous-separe|la-maitresse-du-demon|la-maitresse-du-soleil|la-malediction-de-cassandre|la-malediction-de-lalin|la-mariee-du-barbare|la-mechante-recherche-juste-une-vie-paisible|la-petite-frappe-du-duc-de-pacotille|la-princesse-monstre-du-mont-enneige|la-servante-secrete|la-servante-veut-quitter-le-jeu-de-harem-inverse|la-tante-de-mon-ex|la-tentation-de-lepouse|la-tour-fantome|la-vie-nest-quun-jeu|laiguille-de-limperatrice|lamour-au-dela-des-lignes|lamour-de-yeonwoo|larme-ultime|lart-de-la-vengeance|lart-discret-de-la-reincarnation-2|latelier-des-sorciers|latna-saga-survival-story-of-a-sword-king-in-another-world|laventurier-mangeur-de-monstres|le-3e-gedeon|le-brave-petit-chien-venu-sauver-la-mechante|le-chant-du-fantome|le-charme-singulier-de-ma-voisine|le-coeur-du-dragon|le-comte-de-monte-cristo-les-classiques-en-manga|le-delinquant-au-coeur-pur|le-diable-ne-pleure-jamais|le-dragon-la-fleur-et-le-mage|le-duc-est-une-femme|le-garcon-au-fusil|le-monstre-de-la-serre|le-pavillon-des-hommes|le-pere-de-ma-fille-est-de-retour|le-pouvoir-de-regeneration-a-trop-bien-marche|le-premier-amour-de-nezumi|le-premier-amour-sans-souvenirs|le-prix-du-reste-de-ma-vie|le-retour-de-lete|le-roi-de-la-brume-rouge|le-samourai-bambou|le-secret-du-petit-chaton-du-sultan|le-soleil-na-pas-dombre|le-tyran-lit-dans-mes-pensees|legendary-youngest-son-of-the-marquis-house|lepouse-de-la-mort|lere-des-surhommes|les-amants-des-rouages|les-carnets-de-lapothicaire|les-conditions-du-titre|les-enfants-de-la-baleine|les-fleurs-du-mal|les-gens-ne-changent-pas|les-heros-de-la-galaxie|les-jours-dhana|les-lettres-sur-le-mur|les-liens-du-sang|les-lois-de-la-web-romance|les-miserables|les-neuf-voies-de-lascension|les-ordures-a-la-poubelle|les-regles-dor-de-serim|let-me-kidnap-the-male-lead|level-0-player-infinite-breakthrough|level-999-goblin|leveling-up-by-only-eating|leveling-up-with-a-sword|lhabitant-de-linfini|lheroine-me-veut-en-tant-que-belle-soeur|lheroine-veut-faire-de-moi-sa-belle-mere|liar-x-liar|life-as-an-immortal|light-of-arad-forerunner|lightning-degree|like-family|like-father-like-daughter|limperatrice-remariee|limperatrice-remariee-spin-off|lip-service|little-lady-lilina|live-with-me|lobsession-du-tyran-corrompu|logging-10-000-years-into-the-future|logging-out-is-too-hard|loiseau-du-duc|loncle-de-mon-ex|lone-wolf-and-cub|look-at-me-when-you-want-to-cry|looking-for-the-villainesss-contract-husband|lookism|lookism-big-deal|lookism-prison-wars|lord-baby-runs-a-romance-fantasy-with-cash|lord-blackwood-promised-me-death|love-4-a-walk|love-agency|lumine|ma-parfaite-petite-amie|ma-petite-amie-parfaite|ma-soeur-jumelle-ma-pris-mon-mari|mad|mad-dog|magi-the-adventures-of-sinbad|magi-the-labyrinth-of-magic|magic-academys-genius-blinker|magic-level-99990000-all-attribute-great-sage|magical-girl-holy-shit|magical-girl-incident|mahjong-legend-akagi|mahou-shoujo-jihen|maigo-ni-natteita-youjo-wo-tasuketara-otonari-ni-sumu-bishoujo-ryuugakusei-ga-ie|man-in-the-window|man-of-the-aftermath|marchen-crown|maries-sous-conditions-2-la-melodie-inoubliable|marquis-marron|martina-will-tame-the-heroes|mashle|match-made-in-heaven-by-chance|may-i-kill-you-your-majesty|mechanic-slayer|medical-rebirth|medusa-dorei-o-katta|melty-blood-x|memoir-of-the-god-of-war|men-of-the-harem|mes-aspirations|mime|mirai-nikki-mosaic|mirai-nikki-paradox|mirror-girl|miss-pendleton|mission-jumelle-en-jumeau|mob-psycho-100|moi-quand-je-me-reincarne-en-slime|moi-quand-je-me-reincarne-en-slime-comment-vivre-chez-les-monstres|moi-quand-je-me-reincarne-en-slime-scarlet-bond|moi-quand-je-me-reincarne-en-slime-trinite|mokushiroku-no-yonkishi|momo-the-blood-taker|momonchi|mon-cher-loup|mon-doux-second-mariage|mon-esclave-bien-aime|mon-fiance-me-prend-pour-un-bebe|mon-mari-a-change|mon-pire-coup-de-foudre|mon-premier-role|mon-remariage-avec-lex-mari-que-jai-tue|monogatari-no-kuromaku-ni-tensei-shite|monster-dukes-daughter-2|mosquito-wars|mount-hua-sects-genius-phantom-swordsman|mu-mu-mu|mujina-into-the-deep|murim-login|murim-psychopath|murims-debt-king|musket-girls-tensei-sanbou-to-senretsu-otome-tachi|my-2d-boyfriend|my-bias-gets-on-the-last-train|my-bias-is-obsessed-with-me|my-blood-curdling-campus-life|my-daddy-hides-his-power|my-daughter-is-a-dragon|my-daughter-is-the-final-boss|my-dear-watson|my-demon|my-divorced-crybaby-neighbour|my-exclusive-tower-guide|my-fake-pregnancy-brought-my-husband-back|my-farm-by-the-palace|my-favorite-character-wants-a-divorce|my-girlfriend|my-girlfriend-is-a-villain|my-hero-academia|my-husband-was-stolen-twice|my-lovely-bodyguard|my-mad-fake-marriage-to-maddie|my-meddler-in-love|my-observational-diary-of-elena-evoy|my-possession-became-a-ghost-story|my-roommate-is-a-goddess|my-second-and-final-first-love|my-shadow-that-moron|my-status-as-an-assassin-obviously-exceeds-the-heros|my-teen-romantic-comedy-is-wrong-as-i-expected|my-three-annoying-brothers|my-three-tyrant-brothers|my-turn-in-this-life-a-poisoned-cup-of-doom-for-you-all|my-wife-is-from-a-thousand-years-ago|my-wife-waited-in-the-wheat-fields|myfirstlove|myst-might-mayhem|mysterious-alice|mysterious-revival-starting-with-a-trillion-ghost-coins|naimez-pas-la-mechante|namae-no-nai-kaibutsu-kumo-to-shoujo-to-ryouki-satsujin|nana|nano-machine|naruto|nation-class-dungeon-architect|nebulas-civilization-2|necromancer-academys-genius-summoner|necromancer-becoming-a-god-starting-with-skeleton-clone|necromancers-evolutionary-traits|nega-kun-and-posi-chan|new-normal|nightmare-realm-summoner|nine-star-hegemon-body-art|ninja-royale-the-mightiest-ninja-across-time|ninja-royale-the-strongest-ninja-across-time|noahs-notes|noble-lady-reformation-guide|noragami|nos-c-h-oeurs-evanescents|not-even-bones|notre-princesse-a-tous|notre-relation|now-its-your-turn-to-regret|now-that-im-back-ill-get-my-revenge|nuna-club|obeissance-aveugle|objectif-pension|obsessed-with-hazel-the-sweet-witch|obsessed-with-shuelina|obsession-series|odalisque|oh-be-patient-my-lady|omniscient-readers-viewpoint|omori|on-la-fait|on-the-balcony-again-today|once-an-assassin-now-a-royal-nanny|one-day-i-became-a-hatchling|one-day-the-male-lead-fell-into-our-house|one-piece|onimusha-way-of-the-sword|online-game-god-tier-knight-is-destroying-stars-with-your-bare-hands-really-that|operation-name-pure-love|ordeal|original-hinatazaka|osananananajimi|oshi-ga-kounin-stalker-ni-narimashita|osora|osoraku-kanojo-wa-ore-no-aniki-wo-neratteru|otona-taisen|otonari-complex|otonari-no-tenshi-sama-ni-itsunomanika-dame-ningen-ni-sareteita-ken-after-the|our-guilds-idol|our-paradise|our-secret-alliance|ovcharka|overgeared|overlord|overprotective-butler|overtime-elite|panda-and-red-panda|panda-and-red-panda-2|pandora-hearts|pas-une-sainte-une-chamane|past-life-returner|pathfinder|pen-to-wappa-to-jijitsukon|perfect-enemy|permanently-one-hp-yet-im-still-invincible|personnage-improvise-dans-mon-propre-univers|peter-pan-yu-cinderella|phase|philia-rose-la-prophetie-de-la-couronne-depines|pick-me-up|ping-pong|player-who-returned-10000-years-later|please-cooperate-in-the-execution-of-s-class-official-dutie|please-dont-come-to-the-villainess-stationery-shop|please-give-me-the-pacifier|please-take-out-the-trash|pleure-ou-mieux-implore|potion-witch|pour-le-pire|pour-ne-pas-mourir|powerless|prisoner-riku|professional-bridesmaid|promise-of-an-orchid|prophecies-are-my-textbooks|protect-the-fake-saintess|pumpkin-night|quand-la-vilaine-rencontre-le-vilain|quelquun-de-mieux|radiant|rainbow|raising-a-child-with-a-ceo|raising-hell-seha|raising-villains-the-right-way|ranker-just-by-sleeping|rankers-return|rather-than-the-son-ill-take-the-father|re-monster|real|reality-quest|reaper-of-the-drifting-moon|rearing-rebecca|rebirth-in-the-end-times-i-reached-the-top-by-opening-boxes|rebirth-of-a-star-general-2026|rebirth-of-the-divine-demon|reborn-as-the-wicked-stepsister-of-a-corrupted-villain|reborn-ranker-gravity-user|reborn-rich|reborn-to-choose-a-playboy-father-to-become-emperor|reborn-with-might-spearhead-to-the-zenith|record-of-lodoss-war|red-as-a-tomato|red-shirt|reformation-of-the-deadbeat-noble|regina-rena-aux-impardonnes|regressing-as-the-reincarnated-bastard-of-the-sword-clan|regressing-with-the-kings-power|regression-of-the-close-combat-mage|regression-of-the-yong-clan-heir|regressor-instruction-manual|regrets-a-vos-souhaits|reign-of-the-seven-spellblades|reincarnated-as-a-cyberpunk-swordsman|reincarnated-as-a-genius-prodigy-of-a-prestigious-family|reincarnated-as-a-legendary-grimoire|reincarnated-as-the-youngest-son-of-a-demon-swordsman-family|reincarnated-escort-warrior|reincarnation-no-kaben|reincarnation-of-the-fist-king|reincarnation-of-the-suicidal-battle-god|reincarnation-of-the-veteran-soldier|reincarnator|reincarnators-stream-2|reincarne-avec-des-titres-divins|release-that-witch|resurrection-boy|return-of-the-adopted-child-in-a-world-of-bloodline-supremacy|return-of-the-calamity-class-death-knight|return-of-the-devourer|return-of-the-first-patriarch-the-strongest-reincarnates-into-his-descendant|return-of-the-frozen-player|return-of-the-legendary-spear-knight|return-of-the-mad-demon|return-of-the-mount-hua-sect|return-of-the-namgung-clans-granddaughter|return-of-the-sword-god-rank-civil-servant|return-to-player|return-your-soul|reveillee-en-mechante-condamnee|revelation-of-youth|revenge-of-the-iron-blooded-sword-hound|revenge-with-my-new-husband|reverend-insanity-remake|rise-of-the-devourer|rise-of-the-limitless-necromancer|rise-of-the-living-forge|rise-of-the-mushroom-king|rivale-malgre-elle|road-to-mastery|rot-and-ruin|royal-shop-of-young-lady|royal-stepmom-and-clingy-tot|rules-for-dating-trash|ruri-dragon|sa-reponse-a-sa-declaration|saint-seiya|saint-seiya-another-story-of-hades-dark-wing|saint-seiya-episode-g|saint-seiya-episode-g-assassin|saint-seiya-next-dimension-le-mythe-dhades|saint-seiya-saintia-sho|saint-seiya-the-lost-canvas-chronicles|saint-seiya-the-lost-canvas-la-legende-dhades|saint-seiya-time-odyssey|sakamoto-days|sakasama-cranberry|salvos-a-monster-evolution-litrpg|sami-plays-the-game|samurai-deeper-kyo|sand-mage-of-the-burnt-desert|santa-industries|satan-666|save-me-2|save-the-ocean-sunfish-princess|saved-by-your-haze|savior-of-divine-blood|say-ah-the-golden-spoon-is-entering|school-bus-graveyard|second-life-ranker-2|seconde-chance-pour-lassassin-de-genie|secret-lady|sentai-daishikkaku|seraph-of-the-end|serena|sergeants-dragon|seule-la-mort-attend-la-vilaine|seven-years-later|shadow-slave|shadows-house|shaman-king|shaman-king-0|shaman-king-flowers|shaman-king-red-crimson|shaman-king-the-super-star|shangri-la-frontier|shards-of-a-broken-glass-slipper|she-hates-me|shes-a-villain-but-her-husband-is-handsome|shes-hopeless|shinobi-life|shinobi-undercover|show-window-scandal|shuudan|shuumatsu-no-valkyrie-kinden-kamigami-no-apocalypse|shuumatsu-no-valkyrie-kitan-jack-the-ripper-no-jikenbo|si-cest-ce-que-vous-voulez|sichuans-supreme-king|sidooh|sindorim|sister-in-law-of-the-heroine-in-a-childcare-novel|sky-high-survival-next-level|slave-b|slime-seijo|smoking-behind-the-supermarket-with-you|so-im-a-spider-so-what|soeurs-ennemies|solanin|solitary-moon|solo-bug-player|solo-ex-rank-summoner|solo-farming-in-the-tower|solo-leveling-ragnarok|solo-necromancy|solo-resurrection|solo-swordmaster|someone-hertz|son-ami|sonnet-of-the-dawn|sous-les-yeux-du-genie|space-brothers|spare-me-great-lord|spirit-circle|spooky-in-love|sss-class-suicide-hunter|stahl-knight|star-catcher|star-embracing-swordmaster|star-instructor-master-baek|star-martial-god-technique|starting-over-with-the-dead-you|starting-the-villainess-life-with-0-gold|starting-with-13-hidden-traits|steel-eating-player|storm-of-summer|straight-to-fate|stuck-in-class-with-the-crazy-male-leads|study-group|subzero|such-a-cute-spy|summoner-of-calamity|sunny|superhuman-battlefield|supreme-academy-genius|survival-supremacy|surviving-as-a-barbarian-in-a-fantasy-world|surviving-as-a-fourth-class-extra-in-a-ruined-world|surviving-as-a-genius-on-borrowed-time|surviving-as-a-maid|surviving-as-the-dang-clans-handmaiden|surviving-as-the-illegitimate-princess|surviving-disaster-extreme-cold|surviving-my-sister|surviving-the-game-as-a-barbarian|surviving-the-northern-front-with-gukbap|sweet-cinderella|sweet-dreams|sweet-home|swolemates|sword-devouring-swordmaster|swordmaster-youngest-son|system-universe|talented-baby-squirrel|tales-of-demons-and-gods|taming-my-master-mage|tenbou-daikaku|tendre-effraction|terminally-ill-genius-dark-knight|terra-formars|terror-vs-revival|teto-x-egen|that-girl-is-cute-but-dangerous|the-100-000x-exp-transcendent-hunter|the-100-curses-of-illeston-manor|the-18-year-old-demon-king|the-abandoned-princes-ghost-bride|the-absolute-beastmasters-modern-life|the-absolute-beastmasters-modern-life-2|the-absolute-queen-regnant|the-academys-sashimi-sword-master|the-academys-weapon-replicator|the-accidental-legend|the-apocalypse-needs-a-pro|the-archvillains-dying-nanny|the-avenging-assassin-doll|the-baby-concubine-wants-to-live-quietly|the-baby-dragon-only-wants-to-live-alone-with-the-princess|the-baby-fairy-is-a-villainess|the-baby-raising-a-devil|the-back-alley-mages-return|the-bad-ending-of-the-otome-game|the-baddest-villainess-is-back|the-bat-knight-dan|the-beast-wont-let-me-sleep|the-beginning-after-the-end|the-beloved-fake-saint|the-beloved-gardener-of-the-world-tree|the-black-serpent|the-blind-avenger-with-a-divine-eye|the-bored-duke-and-the-iron-divorcee|the-boundless-necromancer|the-boy-of-death|the-bridenapping-deal|the-brightest-galaxy|the-broken-ring-this-marriage-will-fail-anyway|the-bully-in-charge|the-butler-of-the-swordmaster-family-was-the-hero-emperor|the-butterfly-that-swallowed-the-fog|the-cannon-fodder-concubines-daughter-just-wants-to-survive-by-being-adorable|the-chronicles-of-the-heavenly-demon|the-circumstances-of-the-lying-empress|the-cold-blooded-warrior|the-crazy-villain-regains-his-sanity|the-croaking|the-crown-ill-claim|the-daily-lives-of-high-school-boys|the-dark-magician-reincarnates-after-66k-years|the-dark-swordsman-returns|the-daughter-of-duke-doesnt-want-to-be-spoiled|the-dawn-that-twists-your-neck|the-demon-god|the-demon-king-overrun-by-heroes|the-demon-kings-channel|the-demon-kings-friend|the-demon-prince-goes-to-the-academy|the-demonic-cult-instructor-returns|the-despised-dark-mage-lives-again|the-detective-agency-for-regretful-male-leads-is-open-for-business|the-divine-demons-grand-ascension|the-doomsday-ruthless-man-hoarding-trillions-of-supplies-at-the-beginning|the-dukes-99th-bride|the-dukes-cursed-charm|the-dungeon-painter|the-dutiful-kid-who-saved-the-villainous-family|the-dying-wall-street-genius|the-ember-knight|the-empty-memories|the-evil-ladys-hero|the-evil-ring|the-executioner|the-extra-guardian-missed-the-timing-to-leave|the-extras-academy-survival-guide|the-fairytale-like-you-goes-on-the-assault|the-fallen-knight-returns-with-the-power-of-the-phoenix|the-final-boss-prince-is-somehow-obsessed-with-the-chubby-villainess|the-final-boss-wants-to-die|the-forgotten-field|the-former-pastors-otherworldly-life|the-former-supreme|the-fragrant-flower-blooms-with-dignity|the-games-strongest-troller|the-gem-girl-decided-not-to-cry|the-genius-assassin-who-takes-it-all|the-genius-blacksmiths-game|the-genius-knight-of-a-fallen-race|the-genius-prismatic-mage|the-ghostly-doctor|the-girl-downstairs|the-glory-of-the-noble-household|the-goddess-consort-reigns-supreme|the-golden-experience-point|the-gourmet-gamer|the-grand-duke-has-awakened-in-a-strange-place|the-grand-duke-of-the-norths-crazy-son-in-law|the-great-mage-returns-after-4000-years|the-great-sage-of-100-magic-stones|the-greatest-mercenarys-dungeon-tactics|the-healer-is-way-too-strong|the-healer-will-not-see-you-now|the-heavenly-demon-cant-live-a-normal-life|the-heavenly-demon-wants-a-quiet-life|the-heavenly-demon-wrecks-the-tower|the-heavenly-demons-otherworld-livestream|the-heir|the-hero-cannot-rest|the-hero-returns-as-a-support-mage|the-heroine-is-cheating-with-my-fiance|the-heros-millionth-regression|the-howling-plague|the-ichinose-familys-deadly-sins|the-illegitimate-son-became-a-monster-summoner|the-immoral-duke-needs-to-be-homeschooled|the-immortal-genius-spearman|the-impossible-delivery|the-indomitable-martial-king|the-infamous-villainess-becomes-a-cat-and-finds-love|the-keepers-inn|the-killer-attorney|the-king-of-insects-2|the-knight-king-who-returned-with-a-god|the-ladys-dark-secret-2|the-last-human|the-last-immortals-theorem|the-laws-of-cultivation|the-lazy-swordsman-becomes-the-champion|the-legend-of-the-northern-blade|the-legendary-hero-is-an-academy-honors-student|the-little-lady-who-makes-flowers-bloom|the-little-spy-who-kidnapped-the-villain|the-lord-of-the-wheel-of-destiny|the-lord-who-levels-up-by-absorbing-powers|the-mad-dog-of-the-dukes-estate-2|the-magic-towers-problem-child|the-male-lead-monster-lives-under-my-bed|the-male-leads-were-stolen-by-the-extra|the-mansion-awaits-spring|the-margraves-worthless-mage|the-martial-genius-who-remembers-everything|the-martial-god-who-regressed-back-to-level-2|the-max-level-hero-has-returned|the-mighty-teacher-is-a-roleplayer|the-murderer-targets-brunettes|the-necromancer-familys-young-heir|the-necromancer-of-a-renowned-sword-family|the-nerd-next-door-turned-out-to-be-the-magic-tower-master|the-new-kindaichi-detective-files|the-newbie-civil-servant-hunts-villains-before-going-home|the-newbie-is-too-strong|the-novels-extra|the-oracle-of-the-villainous-baby|the-ordinary-jackpot|the-painless-player|the-peaceful-life-of-a-maid-who-hides-her-power-and-enjoys-it|the-player-hides-his-past|the-player-of-the-fallen-family|the-player-purge-when-the-world-becomes-a-game|the-player-who-cant-level-up|the-postman-of-the-apocalypse|the-princess-is-going-on-strike|the-promised-neverland|the-raven-duchess|the-real-daughter-is-back|the-reason-i-have-to-be-a-villain|the-reason-why-the-villainess-picked-up-a-sword|the-rebellious-apostle-of-the-harvest-goddess|the-reborn-witch-raises-a-templar|the-regressed-c-rank-tank-wont-die|the-regressed-mage-uses-cheat-skills|the-regressed-mercenarys-machinations|the-regressed-son-of-a-duke-is-an-assassin|the-regressed-villainess-takes-a-vow-of-chastity|the-regressor-and-the-blind-saintess|the-regressor-makes-everything|the-reincarnated-assassin-is-a-genius-swordsman|the-reincarnated-avenger|the-return-of-the-disaster-class-hero|the-return-of-the-king-of-death|the-return-of-the-scorned-genius|the-return-of-the-unrivaled-genius-ranker|the-returnees-hidden-strategy-stream|the-returner-lady-opens-a-dessert-shop|the-roguish-guard-in-a-medieval-fantasy-2|the-ruined-world-was-mistaken-for-a-game|the-s-class-butler|the-s-class-lady|the-s-classes-that-i-raised|the-sacred-life-of-a-webcomic-artist|the-saga-of-tanya-the-evil|the-saint-levels-up-through-necromancy|the-search-for-the-duchesss-husband|the-secretly-capable-child-is-looking-for-her-dad|the-seventh-prince-wants-to-bail|the-shepherd-wizard|the-shinsengumi|the-simp-villainess-is-getting-a-divorce|the-skeleton-soldier-failed-to-defend-the-dungeon|the-space-marine-got-a-status-window|the-stand-in-daughter-wants-to-be-free|the-strong-man-from-the-mental-hospital|the-strongest-assassin-gets-transferred-to-another-world-with-his-whole-class|the-strongest-florist|the-summer-hikaru-died|the-summoner-apocalypse-rewinds|the-supreme-prodigy|the-sword-emperor-reincarnated-into-a-swordmaster-clan|the-sword-emperors-rise-of-namgung|the-sword-master-who-travels-through-time|the-sword-of-princess-gluttony|the-sword-saint-reincarnated-into-a-noble-mage-family|the-symbiotic-relationship-between-a-panther-and-a-rabbit|the-tale-of-the-skeleton-messenger|the-taming-of-the-hellcat|the-three-genius-siblings-of-wudang|the-time-limited-extra-is-disguised-as-a-tutor-in-a-villains-house|the-timing-of-falling-in-love|the-toy-doll-princess-weds-in-the-wilds|the-transfer-assassin|the-tutorial-is-too-hard|the-twin-siblings-new-life|the-two-just-dont-fit-into-the-world|the-tyrant-wants-to-live-honestly|the-ultimate-of-all-ages|the-unbeatable-dungeons-lazy-boss-monster|the-undefeatable-swordsman|the-unlimited-bacteriomancer|the-villain-familys-strongest-butler|the-villain-profiler|the-villain-wants-to-live|the-villainess-flips-the-script-2|the-villainess-i-possessed-is-raising-hell|the-villainess-is-a-millionaire-fixer|the-villainess-is-shy-receiving-affection|the-villainess-refuses-to-flirt-with-the-male-lead|the-villainess-wants-to-turn-over-a-new-leaf|the-villainesss-match-is-too-perfect|the-villains-daughter-plans-to-run-away|the-villains-little-heiress|the-villains-pure-love|the-wall|the-wandering-knights-survival-manual|the-warrior-returns-2|the-way-back-to-your-embrace|the-white-tiger-clans-little-fluff|the-white-tiger-princess-isnt-dangerous|the-wind-mage|the-witch-and-the-beast|the-wolf-and-red-riding-hood|the-world-after-the-fall|the-worlds-strongest-prodigy-returns-to-defy-extinction|the-young-emperor-is-obsessed-with-me|the-youngest-is-trying-to-prevent-the-world-from-ending|there-are-no-bad-warriors-in-this-world|there-is-no-place-for-fakes|this-love-is-like-a-song|this-time-its-my-turn-to-serve-you-the-poisoned-chalice-of-ruin|this-toddler-is-a-fortune-teller|this-wasnt-in-my-adoption-plan|though-i-may-be-a-villainess-ill-show-you-i-can-obtain-happiness|though-im-a-homebody-i-found-myself-in-a-dark-captive-genre|time-healer-ceres|to-hell-with-being-heir-im-going-to-heal|to-hell-with-the-status-window|to-the-abandoned-sacred-beasts|to-you-who-never-loved-me|to-your-wingman|toaru-tenin-to-kyaku-no-hanashi|tokyo-ghoul-re|tomb-raider-king|tomb-raider-king-end-line|tombee-du-ciel|ton-enfant-qui-me-ressemble|top-tier-providence|top-toxique-malgre-moi|toriko|totsugami|tout-va-bien-jiyoo|traces-of-the-moon|traces-of-the-sun|trading-snacks-for-gold-in-the-apocalypse|traditions-dolympus|tranchante|transcendence-via-system-error|transcension-academy|trapped-in-a-cursed-game-as-an-npc|trapped-on-a-remote-island-with-the-male-leads|trapped-together|trash-of-the-counts-family|trash-will-always-be-trash-2|trauma-center-golden-hour|treat-your-friends-with-respect|troll-trap|trop-tard-pour-les-regrets|truck-driver-tag-back|trump|trust-me-little-duke|tsubasa-reservoir-chronicle|tu-maimais-toi|twin-star-exorcists|two-first-class-stars|ubermensch|ultimate-exorcist-kiyoshi|ultimate-shut-in|uma-musume-cinderella-gray|uma-musume-pretty-derby-star-blossom|uma-musume-pretty-derby-star-blossom-2|umineko-when-they-cry-episode-3-banquet-of-the-golden-witch|umineko-when-they-cry-episode-7-requiem-of-the-golden-witch|un-amour-a-un-million-de-likes|un-espace-tres-prive|un-heros-faible|un-jour-a-seoul|un-mariage-hors-scenario|un-monde-formidable|un-scandale-immoral|undead-san-no-bukiyou-na-seishun|undead-unluck|une-demande-en-mariage-inattendue|une-romance-surnaturelle|une-seconde-vie-pour-renverser-les-rois|unis-par-le-destin|unmasked|unofficial-campus-couple|unordinary|unrivaled-spear-demon|until-the-soul-of-the-fallen-queen-knows-love|usogui|valkyrie-apocalypse-la-legende-de-lu-bu|vampire-family|vas-y-ose|vegetative-boss-cant-keep-pretending|venomous-empress-reborn|versatile-mage|versus|veteran-of-the-apocalypse|veuillez-aider-ma-vengeance|villain-to-kill|vinland-saga|viola-tames-the-duke|violet-blooming-in-patronage|viral-hit|virginite-volee|war-of-extinction|wasnt-i-the-female-lead-of-a-regret-novel|we-dont-know-each-other-anymore|we-hate-the-male-lead|weak-hero|webtoon-character-na-kang-lim|wee|welcome-to-demon-school-iruma-kun|welcome-to-rose-manor|what-a-bountiful-harvest-demon-lord|what-can-i-do-alone|what-it-means-to-be-you|what-was-i-meant-to-call-this-mess-that-wouldnt-go-away|when-the-bitter-wind-blows|when-the-witchs-daughter-lifts-the-male-leads-curse|whispers-of-a-scheming-demon|why-are-you-obsessed-with-your-fake-wife|why-i-quit-being-the-demon-king|why-yuria-hid-her-wealth|wind-breaker-2|winter-moon|wistoria-wand-and-sword|witch-watch|witchriv|with-my-netherworld-trillions-game-on|with-you-and-the-rain|world-saving-is-a-skill|writing-my-male-leads-happily-ever-after|x-and-ash|xxxholic|yakuza-reincarnation|yamada-kun-to-lv999-no-koi-wo-suru|ying-and-yang-master|yokai-frenzy|yona-princesse-de-laube|yongbi-the-invincible|yoshioka-san-is-in-a-bad-mood|you-and-i|you-and-i-are-polar-opposites|you-are-at-the-end-of-the-downfall|your-closet-monster|your-letter|your-majesty-please-spare-me-this-time|your-ryan|youre-the-only-one-i-can-see|zero-game|zomcom",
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
          responseClass: options.json ? "json" : "html",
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

  async function fetchJSON(url) {
    const body = await fetchText(url, { json: true, maxBytesHint: 2 * 1024 * 1024 });
    try {
      return JSON.parse(body);
    } catch (_) {
      throw new Error(`${SITE} returned invalid JSON.`);
    }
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

  function imageURL(value) {
    const input = String(value || "").trim();
    if (input.startsWith("https://")) return encodeStrict(input);
    if (input.startsWith("//")) return encodeStrict(`https:${input}`);
    return "";
  }

  const SLUG = "[A-Za-z0-9][A-Za-z0-9._-]*";
  const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

  function normalizedSeriesURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https://(?:www\\.)?aniverse\\.fr)?/manga/(${SLUG})/?(?:[?#].*)?$`, "i"));
    if (match) return `${BASE_URL}/manga/${match[1]}`;
    throw new Error(`Invalid ${SITE} series identifier.`);
  }

  function normalizedChapterURL(value) {
    const input = String(value || "").trim();
    const match = input.match(new RegExp(`^(?:https://(?:www\\.)?aniverse\\.fr)?/read/(${SLUG})/(${UUID})/?(?:[?#].*)?$`, "i"));
    if (match) return `${BASE_URL}/read/${match[1]}/${match[2].toLowerCase()}`;
    throw new Error(`Invalid ${SITE} chapter identifier.`);
  }

  function slugOf(seriesURL) {
    return seriesURL.slice(`${BASE_URL}/manga/`.length);
  }

  // --- Next.js flight payload ---------------------------------------------
  // The site is a server-rendered Next.js app; title and reader data ride in
  // the self.__next_f.push([1,"..."]) script chunks as JSON.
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

  function findKey(node, key, depth = 0) {
    if (!node || typeof node !== "object" || depth > 8) return undefined;
    if (Object.prototype.hasOwnProperty.call(node, key)) return node[key];
    for (const value of Object.values(node)) {
      const found = findKey(value, key, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  // Title page: manga object plus the chapter row it references ("$@4a").
  function parseTitlePage(html) {
    const flight = flightText(html);
    const marker = flight.indexOf('"databaseId"');
    if (marker < 0) throw new Error(`${SITE} title page did not contain title data.`);
    const start = flight.lastIndexOf('{"id"', marker);
    const manga = start >= 0 ? parseJSONAt(flight, start) : null;
    if (!manga || !manga.slug) throw new Error(`${SITE} title data could not be read.`);
    let chapters = null;
    const ref = flight.match(/"chapters":"\$@([0-9a-f]+)"/i);
    if (ref) {
      const row = flight.match(new RegExp(`(?:^|\\n)${ref[1]}:(\\[)`));
      if (row) chapters = parseJSONAt(flight, row.index + row[0].length - 1);
    }
    return { manga, chapters };
  }

  // --- content gate ---------------------------------------------------------
  // Adult / sexualised titles are excluded everywhere (search, feeds, details,
  // chapters, images). Listing and search results carry no genres, so every
  // result is looked up on its title page and shown only when the genres are
  // readable, none is blocked, and the site's own adult flag is false. Anything
  // unreadable is refused (fail closed).
  const BLOCKED_GENRES = [
    "adult", "mature", "smut", "ecchi", "doujinshi", "hentai", "erotica", "pornographic",
    "r-18", "r18", "nsfw", "sexual violence", "shounen ai", "shoujo ai", "yaoi", "yuri",
    "boys love", "girls love", "lemon", "lolicon", "shotacon",
  ];
  const ADULT_NAME_PATTERN = /adult|adulte|erotique|pornograph|mature|smut|ecchi|doujin|hentai|erotic|porn|r-?18|nsfw|sexual|yaoi|yuri|boys.?love|girls.?love|lemon|loli|shota/i;
  // Tags are stricter than "contains adult": "Primarily Adult Cast" is an age-group tag, not adult content,
  // and a lone "Nudity" tag is common on mainstream seinen/shounen series (Vagabond, Punpun), so it is not
  // blocked by itself; sexual-content genres and the explicit tags below are.
  const ADULT_TAG_PATTERN = /explicit|erotic|hentai|ecchi|porn|sexual (?:content|abuse|violence|assault)|\bsex\b|rape|incest|lolicon|shotacon|bondage|bdsm|prostitut|fetish|\bnsfw\b|\bsmut\b|yaoi|yuri|boys.?love|girls.?love/i;

  function normalizeName(value) {
    return stripHTML(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }
  const BLOCKED_SET = new Set(BLOCKED_GENRES.map(normalizeName));

  function isBlockedGenre(value) {
    const name = normalizeName(value);
    return BLOCKED_SET.has(name) || ADULT_NAME_PATTERN.test(name);
  }

  function verdictFor(manga) {
    const genres = Array.isArray(manga && manga.genres) ? manga.genres.filter(Boolean) : [];
    if (!genres.length) return { ok: false, reason: "its genres could not be read" };
    if (!manga || typeof manga.isAdult !== "boolean") return { ok: false, reason: "its adult flag could not be read" };
    if (manga.isAdult) return { ok: false, reason: "it is flagged adult" };
    const hit = genres.find(isBlockedGenre);
    if (hit) return { ok: false, reason: `it is tagged "${hit}"` };
    const tags = findKey(manga.savedMetadata, "tags");
    if (Array.isArray(tags)) {
      const tagHit = tags.find((tag) => ADULT_TAG_PATTERN.test(String(tag)));
      if (tagHit) return { ok: false, reason: `it carries the tag "${tagHit}"` };
    }
    if (manga.format && /doujin|novel/i.test(String(manga.format))) return { ok: false, reason: `its format is "${manga.format}"` };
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

  async function loadTitle(seriesURL) {
    const html = await fetchText(seriesURL, { maxBytesHint: 6 * 1024 * 1024 });
    const parsed = parseTitlePage(html);
    let verdict = verdictFor(parsed.manga);
    if (verdict.ok && SNAPSHOT_BLOCKED.has(slugOf(seriesURL))) verdict = { ok: false, reason: "it is on the reviewed adult-title list" };
    rememberVerdict(slugOf(seriesURL), verdict);
    return { ...parsed, verdict };
  }

  async function titleVerdict(seriesURL) {
    const known = cachedVerdict(slugOf(seriesURL));
    if (known) return known;
    return (await loadTitle(seriesURL)).verdict;
  }

  function titleName(manga) {
    const t = manga && manga.title;
    if (t && typeof t === "object") return stripHTML(t.userPreferred || t.english || t.romaji || t.native || "");
    return stripHTML(t || "");
  }

  function statusLabel(status) {
    const map = { FINISHED: "Terminé", RELEASING: "En cours", HIATUS: "En pause", CANCELLED: "Annulé", NOT_YET_RELEASED: "À venir" };
    return map[String(status || "").toUpperCase()] || (status ? String(status) : "Inconnu");
  }

  function detailsFrom(manga, seriesURL) {
    const title = titleName(manga);
    if (!title) throw new Error(`${SITE} details did not contain a title.`);
    const people = (list) => (Array.isArray(list) ? list.map((n) => stripHTML(n)).filter(Boolean) : []);
    const authors = Array.from(new Set([...people(manga.authors), ...people(manga.artists)]));
    return {
      id: seriesURL,
      href: seriesURL,
      url: seriesURL,
      title,
      description: stripHTML(manga.description || ""),
      image: imageURL(manga.coverImage && (manga.coverImage.large || manga.coverImage.extraLarge)),
      authors,
      author: authors.join(", "),
      genres: manga.genres.map((g) => stripHTML(g)).filter(Boolean),
      status: statusLabel(manga.status),
      type: String(manga.format || "MANGA").toLowerCase(),
      year: manga.startDate && manga.startDate.year ? String(manga.startDate.year) : "",
    };
  }

  function isPremiumNow(chapter) {
    if (!chapter || !chapter.premiumUntil) return false;
    const until = Date.parse(chapter.premiumUntil);
    return !Number.isFinite(until) || until > Date.now();
  }

  function chaptersFrom(rows, seriesURL) {
    const slug = slugOf(seriesURL);
    const seen = new Set();
    const chapters = [];
    for (const row of rows || []) {
      if (!row || !new RegExp(`^${UUID}$`, "i").test(String(row.id || ""))) continue;
      if (isPremiumNow(row)) continue; // paid early access: never listed
      const id = `${BASE_URL}/read/${slug}/${String(row.id).toLowerCase()}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const number = Number.parseFloat(String(row.number));
      const label = Number.isFinite(number) ? `Chapitre ${String(row.number)}` : "Chapitre";
      const rawTitle = stripHTML(row.title || "");
      chapters.push({
        id,
        href: id,
        url: id,
        title: rawTitle || label,
        number: Number.isFinite(number) ? number : null,
        releaseDate: row.updatedAt && Number.isFinite(Date.parse(row.updatedAt)) ? new Date(Date.parse(row.updatedAt)).toISOString() : null,
        language: "fr",
      });
    }
    chapters.sort((a, b) => (b.number ?? -1) - (a.number ?? -1));
    return chapters;
  }

  function cardFrom(item) {
    const slug = String(item.slug || item.id || "");
    if (!new RegExp(`^${SLUG}$`).test(slug)) return null;
    const title = stripHTML(item.title || item.titleEnglish || item.titleRomaji || "");
    if (!title) return null;
    const href = `${BASE_URL}/manga/${slug}`;
    return { id: href, href, title, image: imageURL(item.image) };
  }

  // --- listing gate ----------------------------------------------------------
  // Listings and search results carry no genres. The module ships a reviewed
  // snapshot (see SNAPSHOT above): the titles already checked against this very
  // gate on 2026-12-20 (known), and those the site's genre filters or the gate
  // itself marked adult (blocked).
  //  * snapshot-blocked  -> hidden
  //  * snapshot-known    -> shown (details, chapters and images still re-check
  //                         the live title page)
  //  * not in snapshot   -> a live title-page lookup decides (at most
  //                         LOOKUP_BUDGET per call); beyond that it is hidden.
  const SNAPSHOT_BLOCKED = new Set(SNAPSHOT.blocked.split("|"));
  const SNAPSHOT_KNOWN = new Set(SNAPSHOT.known.split("|"));

  async function gateCards(cards, budget = { left: LOOKUP_BUDGET }) {
    const kept = [];
    for (const card of cards) {
      const slug = slugOf(card.href);
      if (SNAPSHOT_BLOCKED.has(slug)) continue;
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

  function uniqueCards(cards) {
    const seen = new Set();
    return cards.filter((card) => card && !seen.has(card.href) && seen.add(card.href));
  }

  async function latestPage(page, limit = 0, budget) {
    const data = await fetchJSON(`${BASE_URL}/api/manga?page=${page}`);
    if (!data || !Array.isArray(data.items)) throw new Error(`${SITE} listing did not contain items.`);
    if (!data.items.length && page <= 1) throw new Error(`${SITE} listing returned no titles.`);
    const cards = uniqueCards(data.items.map(cardFrom)).slice(0, limit || undefined);
    return { items: await gateCards(cards, budget), hasMore: Boolean(data.hasNextPage) && data.items.length > 0 };
  }

  async function popularPage(limit = 20, budget) {
    const html = await fetchText(`${BASE_URL}/manga`, { maxBytesHint: 6 * 1024 * 1024 });
    const start = html.indexOf("Tendances");
    const end = html.indexOf("recently-released");
    const region = start >= 0 ? html.slice(start, end > start ? end : undefined) : "";
    const cards = [];
    const seen = new Set();
    const pattern = new RegExp(`<a\\b[^>]*href="/manga/(${SLUG})"[^>]*>([\\s\\S]*?)</a>`, "g");
    let match;
    while ((match = pattern.exec(region)) !== null) {
      const slug = match[1];
      if (slug === "genres" || seen.has(slug)) continue;
      const img = match[2].match(/<img\b[^>]*\balt="([^"]*)"[^>]*\bsrc="(https:\/\/cdn\.onefy\.me\/[^"]+)"/i);
      const title = img ? stripHTML(img[1]) : "";
      if (!title) continue;
      seen.add(slug);
      const href = `${BASE_URL}/manga/${slug}`;
      cards.push({ id: href, href, title, image: imageURL(decodeEntities(img[2])) });
    }
    if (!cards.length) throw new Error(`${SITE} trending list returned no titles.`);
    return { items: await gateCards(cards.slice(0, limit), budget), hasMore: false };
  }

  async function searchResults(query, page = 1) {
    const currentPage = Math.max(1, Number(page) || 1);
    const key = String(query || "");
    if (key === "__feed:popular") return currentPage > 1 ? { items: [], hasMore: false } : popularPage();
    if (key === "__feed:latest") return latestPage(currentPage);
    const text = key.trim().slice(0, 200);
    if (!text || currentPage > 1) return { items: [], hasMore: false };
    const data = await fetchJSON(`${BASE_URL}/api/anime/quicksearch?q=${queryValue(text)}&media=manga`);
    if (!Array.isArray(data)) throw new Error(`${SITE} search did not return a list.`);
    const cards = uniqueCards(data.filter((item) => !item.type || /manga/i.test(item.type)).map(cardFrom));
    return { items: await gateCards(cards), hasMore: false };
  }

  async function extractDetails(id) {
    const href = normalizedSeriesURL(id);
    const title = await loadTitle(href);
    if (!title.verdict.ok) throw refuse(title.verdict);
    return detailsFrom(title.manga, href);
  }

  async function extractChapters(id) {
    const href = normalizedSeriesURL(id);
    const title = await loadTitle(href);
    if (!title.verdict.ok) throw refuse(title.verdict);
    if (!Array.isArray(title.chapters)) throw new Error(`${SITE} chapter list could not be read.`);
    const chapters = chaptersFrom(title.chapters, href);
    if (!chapters.length) throw new Error(`${SITE} returned no free chapters for this series.`);
    return chapters;
  }

  async function extractImages(id) {
    const href = normalizedChapterURL(id);
    const [, slug, chapterID] = href.match(new RegExp(`/read/(${SLUG})/(${UUID})$`, "i"));
    const html = await fetchText(href, { maxBytesHint: 6 * 1024 * 1024 });
    const flight = flightText(html);
    const marker = flight.indexOf('{"mangaId"');
    const data = marker >= 0 ? parseJSONAt(flight, marker) : null;
    if (!data || !Array.isArray(data.pages)) {
      throw new Error(`${SITE} chapter is not readable without an account (locked or unavailable).`);
    }
    // The reader must belong to the selected series and the chapter to its list.
    if (String(data.publicId || "").toLowerCase() !== slug.toLowerCase() && String(data.mangaId || "").toLowerCase() !== slug.toLowerCase()) {
      throw new Error(`${SITE} chapter does not belong to the selected title.`);
    }
    const row = (data.chapters || []).find((chapter) => String(chapter.id).toLowerCase() === chapterID.toLowerCase());
    if (!row) throw new Error(`${SITE} chapter does not belong to the selected title.`);
    if (data.locked !== false || isPremiumNow(row)) {
      throw new Error(`${SITE} chapter is locked (paid early access); it is not served.`);
    }
    await titleVerdict(`${BASE_URL}/manga/${slug}`).then((verdict) => {
      if (!verdict.ok) throw refuse(verdict);
    });
    const seen = new Set();
    const pages = [];
    for (const page of data.pages) {
      const url = imageURL(page && page.src);
      if (!url || seen.has(url) || !/^https:\/\/cdn\.onefy\.me\//.test(url)) continue;
      seen.add(url);
      pages.push({ url, headers: { ...IMAGE_HEADERS } });
    }
    if (!pages.length) throw new Error(`${SITE} chapter returned no readable pages.`);
    return pages;
  }

  async function discoveryHome() {
    // The home sections are short previews (fewer title-page lookups); the
    // full lists are served by discoveryFeed.
    const budget = { left: LOOKUP_BUDGET };
    const popular = await popularPage(12, budget);
    const latest = await latestPage(1, 14, budget);
    return {
      sections: [
        { id: "popular", title: "Tendances", items: popular.items },
        { id: "latest", title: "Dernières sorties", items: latest.items },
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
