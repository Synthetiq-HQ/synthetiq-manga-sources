"use strict";

(() => {
  const BASE_URL = "https://dreamscan.cc";
  const SITE = "DreamScan";
  const API_HEADERS = {
    Accept: "application/json",
    Referer: `${BASE_URL}/`,
  };
  const IMAGE_HEADERS = {
    Accept: "image/avif,image/webp,image/*,*/*",
    Referer: `${BASE_URL}/`,
  };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524]);
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_SPACING = 1000;
  const GET_CACHE_TTL = 45_000;
  const getCache = new Map();
  const VERDICT_TTL = 6 * 60 * 60 * 1000;
  // Live title lookups allowed per handler call (titles the snapshot does not
  // know); the rest are hidden. Keeps every call well under the timeout at
  // ~1 request/second.
  const LOOKUP_BUDGET = 5;
  const verdicts = new Map();
  let lastRequestAt = 0;

  // SNAPSHOT-BEGIN
  // Reviewed 2026-12-22 against this module's own title gate (details endpoint, genres + isNsfw):
  //  blocked: titles flagged isNsfw, tagged Mature/Ecchi/Adult/..., missing genres, comic albums, plus
  //           every title the catalogue/search rows flag adult.
  //  known:   manga and webtoons that passed the gate and have at least one free chapter.
  //  empty:   titles that passed the gate but have no chapter (or whose page is gone).
  const SNAPSHOT = {
    blocked: "008-apprenti-espion|1-innermost|1-radiant|1-real|1-sexy-cosplay-doll|1-the-ghost-in-the-shell-tribute|15-ans-damour-a-devorer|17-ans-une-chronique-du-mal|2-5-dimensional-seduction|2001-nights-stories|4life|7th-garden|a-couple-of-cuckoos|a-fantasy-lazy-life|a-la-merci-de-son-ennemi|adabana|adachi-shimamura|adam-et-eve|aime-ton-prochain|air-gear|ajin|akira-edition-originale|alea-drumman|all-you-need-is-kill|alter-ego|amants-sous-condition|amer-beton|amour-eternel|anemone-flamboyante|ao-chan-cant-study|aot-no-requiem|aposimz-la-planete-des-marionnettes|apres-avoir-regarde-le-ciel-etoile|araragi-express|arrete-de-me-chauffer-nagatoro|ars-magna-lart-de-yukito-kishiro|asumi|attache-moi|au-coeur-du-vice|autour-delles|ax-anthologie|ayakashi-triangle|back-street-girls|back-to-you|backhome|bakemonogatari|basilisk|basilisk-the-oka-ninja-scrolls|bastard|battle-royale-perfect-edition|be-my-slave|beach-stars|beast-complex|beastars|beauty-and-the-devil|belladonna-costa|berserk-official-guide-book|bestiarius|beyond-evil|biorg-trinity|bittersweet-sweetheart|black-blood|blanche-neige-rouge-sang-chronique-vampirique|bless-you|blood-crawling-princess|blood-lad|bloody-mary|bloody-monday-saison-2-la-boite-de-pandore|bloom-into-you|blue-yamamoto|boruto-two-blue-vortex|boys-abyss|boys-of-the-dead|brynhildr-in-the-darkness|cage-of-eden|ce-yakuza-na-rien-dun-gentleman|ces-jours-qui-disparaissent|chainsaw-man|chere-maman-les-meres-aussi-peuvent-etre-toxiques|cherry-magic|citrus|city-hunter-ultime|city-hunter-xyz|clarity-le-souffle-de-la-vie|coffee-vanilla|colonisation|color-collection|come-to-me|conan-le-cimmerien|confessions-dun-canard-sex-toy|coq-de-combat|cosplay-animal|cosplay-cops|country-diary|croquemitaines|crueler-than-dead|cutie-honey|dans-labime-du-temps|dans-lintimite-de-marie|dark-goddess|dark-souls-redemption|dark-sweet-nightmare|darling-in-the-franxx|de-nous-il-ne-restera-que-des-cendres|dead-end-loop|dead-tube|death-note-black-edition|deathtopia|deep-scar|demon-slave|dessinez-vos-mangas-une-methode-pour-apprendre-les-bases|devils-line|die-wergelder|dirty-pair-la-grande-aventure|distress|djinn|dogs|dolls|dragon-ball-le-super-livre|dragons-crown|dreaming-freedom|drifters|drug-drop|druuna|du-suicide|eclats-dame|ecoute-ton-coeur-atami|elle-minami|elric|en-proie-au-silence|ender-geister|entre-nos-mains|epervier|erased|errances-demanon|etudiantes-coquines|evol|ex-arm|excuse-me-dentist-its-touching-me|failure-frame|fairy-tail-city-hero|fairytail|family-compo-edition-deluxe|fate-stay-night|fire-punch|fleurs-bleues|folles-passions|food-wars|food-wars-specialite-du-chef|frankenstein|frankenstein-ou-le-promethee-moderne|from-end|game-entre-nos-corps|gangsta|gangsta-cursed|gannibal|gantz-osaka|gantz-perfect-edition|gantze|gantzg|genesis|gleipnir|goblin-slayer|goblin-slayer-year-one|goddesses-cafe-terrace|golgo-13|grand-blue|green-worldz|gto-paradise-lost|gun-frontier|half-half|hana-et-la-bete|hana-no-breath|happy-books|happy-sex|hare-kon|harem-in-the-fantasy-world-dungeon|hatsukoi-limited|hellsing|hentai-kamen-the-abnormal-super-hero|high-school-samurai|highschool-of-the-dead|himizu|hirano-et-kagiura|hitler-est-mort|hokuto-no-ken-la-legende-de-rei|honey-x-honey|hot-game|how-i-married-an-amagami-sister|hunt-beast-side|hunt-le-jeu-du-loup-garou|i-cannot-reach-you|i-cant-believe-i-slept-with-you|i-love-you-so-i-kill-you|i-want-to-see-u-shy|idolxidol-story|il-faut-flinguer-ramirez|il-faut-redresser-lempereur-eric|ilegenes|ils-ont-fait-lhistoire|im-in-love-with-the-villainess|infection|inio-asano-anthology|innocent|innocent-rouge|ino-head-gargoyle|interspecies-reviewers|io-sakisaka-illustrations|is|islander|jagaaan|justfriends|juujika-no-rokunin|kamen-teacher-black|kasane-la-voleuse-de-visage|kill-la-kill|kill-logger|killer-instinct|king-of-eden|kiruru-kill-me|knights-of-sidonia|la-bataille-de-shanghai-1937|la-fille-de-la-plage|la-jeunesse-de-picsou|la-mariee-du-roi-dragon|la-pomme-prisonniere|la-tour-fantome|ladies-with-guns|lamie-de-ma-fille|lamour-entre-les-lignes-hirota|lamour-est-au-menu|lanfeust-quest|lattaque-des-titans|lattaque-des-titans-anime-illustrations|lattaque-des-titans-answers|lattaque-des-titans-before-the-fall|lattaque-des-titans-birth-of-livai|lattaque-des-titans-inside|lattaque-des-titans-lost-girls|lattaque-des-titans-outside|le-caravage|le-cedre-et-la-neige|le-charme-de-luniforme|le-coeur-de-thomas|le-complexe-dinferiorite|le-convoyeur|le-guide-du-geek-trotteur-au-japon|le-jeu-du-chat-et-de-la-souris|le-labo-de-musubu|le-molosse|le-monde-de-ran|le-prince-de-la-nuit|le-scrameustache|le-secret-de-la-souris|le-troisieme-testament|le-vagabond-des-limbes|lecole-decomposee|lenfer-en-bouteille|les-7-vies-de-l-epervier|les-brigades-immunitaires-black|les-chevaliers-dheliopolis|les-damnes-de-lor-brun|les-grandes-batailles-de-chars|les-passagers-du-vent|les-pionniers-du-nouveau-monde|les-rives-rouges-de-ladultere|les-sorcieres-de-la-fin-du-monde|les-tours-de-bois-maury|levius|levius-est|lile-panorama|limperatrice-sanguinaire|litchi-hikari-club|liza|lou|lou-sonata|love-fragrance|love-hina|love-in-progress|love-instruction|love-mission|love-mix-up|love-on-the-job|love-x-dilemma|lovey-dovey|lucia|lunatic-lovers|ma-premiere-fois-avec-le-prince-lion|madame-dokkaebi|made-in-heaven|magical-girl-holy-shit|magical-girl-of-the-end|magical-task-force-asuka|maiwai|mako-lange-de-la-mort|manchuria-opium-squad|mara|mashima-heros|master-keaton-remaster|master-piece|master-slave|medaka-box|mes-cent-contes-mortels|midnight-devil|midnight-secretary|midnight-wolf|minimum|miss-fantasmes|miss-kobayashis-dragon-maid|mitochon-armageddon-a-la-recherche-des-boules-du-dragon|miyo|mob-shinigami|mon-destin-entre-les-mains-des-femmes|mon-homme-a-tout-faire|monstrophobie|mother-sarah|ms-azorafly-a-perfect-ending-plan-of-the-villain-in-a-fairy-tale|ms-azorafly-an-unseemly-lady|ms-azorafly-hold-her-tighter-so-she-wouldnt-run-away|ms-azorafly-i-am-trying-to-divorce-my-villain-husband-but-we-have-a-|ms-azorafly-i-tamed-my-ex-husbands-mad-dog|ms-azorafly-im-a-fake-bride-who-will-run-away-someday|ms-azorafly-im-in-trouble-because-my-husband-is-so-cute|ms-azorafly-lucid-lucy|ms-azorafly-our-tyrant-became-young|ms-azorafly-royal-marriage|ms-azorafly-the-male-lead-monster-lives-under-my-bed|ms-azorafly-while-youre-in-love|ms-divascans-can-even-a-demon-be-saved|ms-divascans-lala-and-chubby-i-could-die-happy|ms-divascans-the-fox-who-stole-my-heart|ms-divascans-the-ice-saint-still-doesn-t-know-the-passion-of-the-devo|ms-divascans-the-land-of-abstinence|ms-divascans-the-princes-educational-xx-mannequin|ms-divascans-the-professor-s-fetish|ms-divascans-the-wild-dog-marquis-xx-the-princess-completed-edition|ms-divascans-three-of-us-on-a-late-night-bus|ms-flamecomics-109|ms-flamecomics-111|ms-flamecomics-116|ms-flamecomics-122|ms-flamecomics-147|ms-flamecomics-15|ms-flamecomics-28|ms-flamecomics-30|ms-flamecomics-31|ms-flamecomics-52|ms-flamecomics-55|ms-flamecomics-56|ms-flamecomics-62|ms-flamecomics-7|ms-flamecomics-76|ms-flamecomics-81|ms-flamecomics-85|ms-kaynscans-heavenly-demon-instructor|ms-komikcast-ambiguous-loft|ms-komikcast-girl-of-the-wilds|ms-komikcast-haeons-owner|ms-komikcast-holy-ancestor|ms-komikcast-mookhyang-the-origin|ms-komikcast-my-dearest-nemesis|ms-magustoon-childcare-diary-with-the-villain|ms-magustoon-darling-why-do-you-regret-it|ms-magustoon-deal-breaker|ms-magustoon-dear-villainous-husband-the-one-to-be-obsessed-with-is-o|ms-magustoon-elegant-aubrey|ms-magustoon-even-if-i-m-not-the-original-villainess|ms-magustoon-grace-in-wonderland|ms-magustoon-how-to-make-my-tyrant-husband-love-me|ms-magustoon-how-to-send-my-husband-to-hell|ms-magustoon-how-to-survive-as-a-maid-in-a-horror-game|ms-magustoon-i-became-a-level-999-mastermind-demon-king|ms-magustoon-i-became-a-miserable-extra-in-a-healing-genre-novel|ms-magustoon-i-became-a-squirrel-saving-the-villain|ms-magustoon-i-became-the-tyrant-s-dying-wife|ms-magustoon-i-became-the-tyrant-s-servant|ms-magustoon-i-ended-up-raising-the-children-of-the-female-lead-and-m|ms-magustoon-i-ll-do-everything-for-you-except-marriage-mr-villain|ms-magustoon-i-ll-take-on-this-marriage-in-this-life|ms-magustoon-i-m-being-raised-by-villains|ms-magustoon-i-m-imprisoned-by-the-mad-dog-i-raised|ms-magustoon-i-m-leaving-without-saving-the-terminally-ill-villain|ms-magustoon-i-m-the-villainous-male-lead-s-terminally-ill-nanny|ms-magustoon-i-possessed-as-an-extra-in-a-childcare-story|ms-magustoon-i-thought-i-didn-t-have-long-to-live|ms-magustoon-i-thought-it-s-a-common-possession|ms-magustoon-i-will-raise-my-child-as-another-man-s|ms-magustoon-it-s-my-first-time-being-a-mother-again|ms-magustoon-it-was-love-at-first-sight-mr-villain|ms-magustoon-just-twilight|ms-magustoon-kidnapped-bride|ms-magustoon-lee-seob-s-love|ms-magustoon-let-s-hide-my-younger-brother-first|ms-magustoon-like-father-like-daughter|ms-magustoon-love-review|ms-magustoon-loved-by-the-dead|ms-magustoon-marriage-is-with-your-brother|ms-magustoon-mistaken-as-the-monster-duke-s-wife|ms-magustoon-my-beloved-oppressor|ms-magustoon-my-first-love-from-the-future|ms-magustoon-my-male-lead-is-the-northern-black-haired-grand-duke|ms-magustoon-my-sister-who-regressed-wants-my-fiance|ms-magustoon-the-delusional-hunter-in-another-world|ms-magustoon-the-earth-lord-s-school-life|ms-magustoon-the-extra-chose-to-live-as-a-fake|ms-magustoon-the-heroine-had-an-affair-with-my-fiance|ms-magustoon-the-heroine-is-a-man|ms-magustoon-the-law-of-a-jerk|ms-magustoon-the-male-lead-s-father-refuses-to-break-off-the-engageme|ms-magustoon-the-monster-lady-and-the-holy-knight|ms-magustoon-the-most-poweful-characters-in-the-world-are-crazy-about|ms-magustoon-the-new-empress|ms-magustoon-the-problematic-prince|ms-magustoon-the-spring-breeze-of-the-wasteland|ms-magustoon-the-student-guardians-are-obsessed-with-me|ms-magustoon-the-supporting-character-has-no-counterattack|ms-magustoon-the-sword-god-from-a-doomed-world|ms-magustoon-the-ugly-wife-of-the-scheming-duke|ms-magustoon-the-villainess-captured-the-grand-duke|ms-magustoon-the-villainess-is-a-marionette|ms-magustoon-the-villainous-husband-i-killed-has-returned|ms-magustoon-things-i-learned-after-death|ms-magustoon-traces-of-the-moon|ms-magustoon-tyrant-wants-a-better-life|ms-magustoon-you-were-my-slave|ms-valirscans-a-prince-for-you|ms-valirscans-addiction|ms-valirscans-daughter-in-law-to-the-mad-dog-of-honor|ms-valirscans-i-hate-this-kind-of-reverse-harem|ms-valirscans-i-stole-the-heroines-first-love|ms-valirscans-in-the-empresss-bedroom-lives-a-snake|ms-valirscans-moralless-scandal|ms-valirscans-sub-male-leads-come-to-my-bed-right-now|ms-valirscans-the-reason-for-the-twin-ladys-disguise|ms-valirscans-trapped-at-home-with-the-male-leads|ms-valirscans-trapped-with-the-male-lead-in-a-horror-game|ms-valirscans-youngest-sister-in-law-in-a-tragic-reverse-harem|ms-vortexscans-evolution-road-to-space-monster-m3jhpw3j|ms-vortexscans-i-became-a-childhood-friend-of-a-mid-level-boss|ms-vortexscans-i-was-thrown-into-an-unknown-manga|ms-vortexscans-ice-lord|ms-weebcentral-the-genius-murim-fitness-trainer|mushoku-tensei|mw|my-capricorn-friend|my-elder-sister|my-home-hero|nana|nana-to-kaoru-black-label|nana-to-kaoru-last-year|naru-taru|negima-le-maitre-magicien-edition-double|new-york-new-york|night-cafe-my-sweet-knights|ninja-slayer|nisekoi|nisekoi-kosaki-magical-patissiere|noir-horizon|nomi-shiba|nos-differences-enlacees|nos-rendez-vous-gourmands|nosferatu|not-my-fiance|notre-hikari-club|nous-irons-manger-du-crabe|nozokiana|nuisible|octave|old-fashion-cupcake|omega-complex|one-piece-doors|oniria|open-24-hours-a-day|orange-lips|origin|partners-2-0|passionate-lullaby|peches-mignons|pepita-takehiko-inoue-sur-les-traces-antoni-gaudi|perfect-crime|pervers-pepere|petite-grande|pieges-charnels|platinum-end|pleure-pour-cette-fleur|poison-quotidien|police-in-a-pod|pour-le-pire|pray-for-love|premiere-neige|prison-school|prison-school-les-dessous-de-meiko|professional-desire|pulsions-soudaines|pumpkin-night|punch-up|qin-opera|ranpo-gekiga-lanthologie|ratman|raw-hero|real-account|reborn|remonster|rent-a-girlfriend|rent-a-really-shy-girlfriend|requiem-chevalier-vampire|reveries-demanon|rhapsody-in-heaven|riku-do|robot|romi-la-sorciere-aux-cornes-de-belier|romio-vs-juliet|room-paradise|rosario-vampire|rouge-eclipse|s-a-s|sacrificial-vote|saltiness|sanctum|sanjis-food-wars|sankarea-adorable-zombie|sasaki-et-miyano|sasaki-et-miyano-anthologie-officielle|sasmira|scramblues|scums-wish|search-and-destroy|secret-sweetheart|secretr|secretr-en-rtt|secretr-heures-supp|sensual-love-affair|sex-criminals|she-wasnt-a-guy|shigahime|shikigami|shoujo-sect|si-nous-etions-adultes|silent-love|sirius-twin-stars|sister-and-giant|sister-and-vampire|snegurochka|solo-camping-for-two|souvenirs-demanon|spriggan|starving-anonymous|starving-revelation|steam-reverie-in-amber|stigmata-les-empreintes-de-la-passion|stravaganza-la-reine-au-casque-de-fer|succubes|succubus-hitman|sun-ken-rock|sunstone|sunstone-mercy|super-hxeros|sweet-lovin-baby|sweet-paprika|switch-me-on|tales-of-wedding-rings|tanya-the-evil|tao-heros-des-forces-occultes|teach-me-love|teach-me-more|team-medical-dragon|techniques-du-manga-le-character-design-concevoir-des-personnages|teenage-renaissance|tenpuru|terra-formars-rain-hard|the-brave-wish-revenging|the-idaten-deities-know-only-peace|the-killer-inside|the-quintessential-quintuplets|the-qwaser-of-stigmata|the-sound-of-magic|the-summer-hikaru-died|the-testament-of-sister-new-devil|the-testament-of-sister-new-devil-storm|the-tyrants-comfort-doll|titeuf|to-your-eternity|today-she-is-not-here|tokko|tokyo-confidential|tokyo-ghoul|tokyo-ghoul-zakki|tokyo-ghoulre|tokyo-ghoulre-zakki|tokyo-killers|traits-de-famille-le-bestiaire-fantastique-dun-pere-et-de-ses-fils|triage-x|trillion-game|trop-jeune-pour-moi|true-hiiro|tsubaki-love|tu-mappartiens|umi-no-misaki|un-monde-formidable|un-parfum-de-scandale|un-visage-a-ne-pas-montrer|under-ninja|une-femme-de-showa|unlucky-young-men|uq-holder|uragiri-la-trahison-connait-mon-nom|utsubora|uzaki-chan-wants-to-hang-out|vampeerz|vampire-dormitory|vampires|vassalord|velvet-kiss|video-girl-ai|viewfinder|wallman|we-never-learn|welcome-to-the-chemistry-lab|whos-next|why-nobody-remembers-my-world|wika|wild-love|wild-strawberry|words-from-the-past|worlds-end-harem|worlds-end-harem-fantasy|x-force-sexe-violence|yamada-kun-the-7-witches|yamato-nadeshiko|yo-kai-watch|yoku-oni|yona-princesse-de-l-aube|your-evil-past|yuko-extraits-de-litterature-japonaise|yuna-de-la-pension-yuragi|yuri-is-my-job|zetman|zingnize|zoe-carrington",
    known: "07-ghost|1-a-quoi-tu-joues-ayumu|1-a-sign-of-affection|1-alice-in-borderland|1-assassins-creed-blade-of-shao-jun|1-assassins-creed-dynasty|1-astra-lost-in-space|1-blissful-land|1-blizzard-axel|1-blue-lock|1-blue-lock-episode-nagi|1-burn-the-witch|1-chihayafuru|1-colocataires-a-leur-maniere|1-criminelles-fiancailles|1-crystal-girls|1-dead-dead-demons-dededededestruction|1-edens-zero|1-fairy-tail-la-grande-aventure-de-happy|1-gachiakuta|1-ghost-in-the-shell-perfect-edition|1-ghost-in-the-shell-stand-alone-complex|1-jojos-bizarre-adventure-crazy-diamonds-demonic-heartbreak|1-la-petite-princesse-sara|1-latelier-des-sorciers|1-le-mystere-des-pingouins|1-le-roi-demon-et-moi-et-nos-10-enfants|1-les-chaventures-de-tai-mamie-sue|1-leviathan-kuroi-shiro|1-loin-de-moi-pres-de-toi|1-magi-the-labyrinth-of-magic|1-meurtres-dans-le-decagone|1-moi-quand-je-me-reincarne-en-slime|1-shine|1-soichi|1-takane-hana|1-tokyo-mew-mew|1-train-de-nuit-dans-la-voie-lactee|1-wakfu|1-wolf-girl-black-prince|1-yu-gi-oh-gx|1-yuzu-la-petite-veterinaire|100-bucket-list-of-the-dead|100-demons-of-love|100-doubt|100-jours-avant-ta-mort|10th-a-couper-le-souffle|12-ans|12-nuits|1661-koxinga-z|17-21|1984-la-luciole|2-card-captor-sakura-clear-card-arc|2-expressos|2-iruma-a-lecole-des-demons|2-le-garcon-da-cote|20th-century-boys-perfect-edition|21st-century-boys-perfect-edition|22-26|25-histoires-dun-monde-en-4-dimensions|2nd-love-once-upon-a-lie|3-rue-des-mysteres-et-autres-histoires|360-material|404-love-not-found|5-minutes-forward|5cm-per-second|6-game|7fates-chakho|7th-period-rhapsody|7th-time-loop-the-villainess-enjoys-a-carefree-life|80c|a-certain-scientific-railgun|a-contre-courant|a-doll-a|a-fleur-de-peau|a-journey-beyond-heaven|a-lassaut-du-roi|a-nos-amours|a-nos-fleurs-eternelles|a-returners-magic-should-be-special|a-romantic-love-story|a-silent-voice|a-tes-cotes|a-tire-daile|a-toute-epreuve|a-town-where-you-live|abara|abenobashi-magical-shopping-street|abura|academys-genius-swordmaster|ace-of-diamond|acheve-moi|act-age|ad-astra|adam-lultime-robot|adelia-le-joug-de-la-fleur|adieu-eri|adieu-midori|adjugee-mariee|after-god|agenda-attraction|agent-of-my-heart|ai-city|ainsi-parlait-zarathoustra|akane-banashi|akari|akatsuki|akatsuki-jihen|akira|akira-toriyama-histoires-courtes|aku-le-chasseur-maudit|akuma-to-love-song|alchimia|aldnoah-zero-gaiden-twin-gemini|alice-19th|alice-au-pays-des-merveilles-tamura-junko|alice-in-borderland-retry|alice-in-kyoto-forest|alice-in-murderland|alice-on-border-road|alien-crash|all-free|all-in-thats-poker|all-out|altair|amanchu|amour-luxe-et-capitalisme|amour-placebo|amour-scripte-les-lecons-romantiques-de-lacteur-vedette|amoureuse-de-mon-petit-ami-de-location|amours-blessantes|an-hour-of-romance|analog-drop|and|and-yet-you-are-so-sweet|ange-ou-demon|angel-densetsu|angel-heart-1st-season-edition-double|angel-voice|angelic-lady|anguilles-demoniaques|animus|anne-la-maison-aux-pignons-verts|another|anthologie-moto-hagio|anyway-im-falling-in-love-with-you|ao-ashi|aphorismes-sur-la-sagesse-dans-la-vie|aphrodisiac|appare-jipangu|appelez-moi-hotesse|appleseed|apprenti-criminel|apres-la-pluie|arbos-anima|arcanum|are-you-alice|arena|ariadne-lempire-celeste|arifureta-de-zero-a-heros|aromantic-love-story|arreter-le-temps-et-devenir-coquins|arsene-lupin|artiste-un-chef-dexception|asadora|asana-nest-pas-hetero|ascension|ashen-memories|ashidaka-the-iron-hero|ashita-no-joe|ashman|asobi-asobase|assassination-classroom|assassins|assassins-creed-valhalla|assistante-mangaka-le-blog|astral-pet-store|astro-boy|atlantid|atom-the-beginning|atomic-strip|attrapez-moi-ce-milliardaire|au-coeur-de-fukushima-journal-dun-travailleur-de-la-centrale-nucleaire|au-coeur-du-donjon|au-dela-de-lapparence|au-diable-le-prince-charmant|au-fil-de-leau|au-grand-air|au-revoir-mina|audition-pour-une-dauphine|avec-toi|avoue-que-tu-maimes|awa-koi|aweto|ayakashi-legendes-des-cinq-royaumes|ayako|ayako-lenfant-de-la-nuit|ayanashi|ayashi-no-ceres|ayashimon|aza-koi|babel-shigematsu-narumi|baby-sitters|bad-boyfriend|bad-luck-witch|badass-cop-dolphin|badducks|bakuman|bakuon-retto|ballad-opera|banale-a-tout-prix|banana-fish|baptism|barbara|barbara-lentre-deux-mondes|bathtub-brothers|battle-through-the-heavens|bb-hell|be-blues|be-loved|be-twin-you-and-me|beast-master|beauty-in-a-click|beck|becoming-you|beelzebub|beelzebub-et-autres-histoires-malefiques|beet-the-vandel-buster|berry-dynamite|berserk|berserk-le-chevalier-du-dragon-des-flammes|berserk-of-gluttony|beyblade-metal-fusion|beyblade-x|beyond-the-clouds-la-fillette-tombee-du-ciel|bienvenue-a-aweon-mall|bienvenue-au-club|bienvenue-dans-la-nhk|big-order|billion-dogs|billy-bat|billy-the-kid-21|biomega|birdcage-castle|birdmen|black-box|black-butler|black-cat|black-clover|black-clover-quartet-knights|black-fist-la-naissance-dune-legende|black-guy-white-girl|black-jack|black-jack-le-medecin-en-noir|black-lagoon|black-marriage|black-paradox|black-prince-white-prince|black-rose-alice|black-rose-alice-d-c-al-fine|black-shadow|black-torch|blackfury|blackjack-neo|blame-edition-deluxe|blazer-drive|bleach|bless|blessures-nocturnes|blood-blockade-battlefront|blood-steel|bloodline-symphony|bloody-delinquent-girl-chainsaw|bloody-monday|bloody-monday-saison-3|bloody-prince|bloody-secret|bloom|blooming-girls|blossom|blue|blue-blood-gears|blue-box|blue-corner|blue-exorcist|blue-eyes-sword|blue-flag|blue-giant|blue-giant-explorer|blue-giant-supreme|blue-heaven|blue-hole|blue-lock-egoist-bible-guide-officiel|blue-period|blue-phobia|blue-spring-ride|blue-wolves|blue-world|blush|boire-pour-fuir-ma-solitude|bokko-stratege|bokurano-notre-enjeu|bonne-nuit-punpun|bootsleg|born-to-be-on-air|boruto-naruto-next-generations|boss-renoma|bosse-ou-creve|bounder|boxers-blast|boys-run-the-riot|brainstorm-seduction|bravest-journey|brigade-doutre-tombe|brulant-souvenir|btooom|bunza-linsouciant|burn-the-house-down|bus-for-spring|buso-renkin|buster-keel|butterfly-beast|butterfly-beast-ii|by-the-grace-of-the-gods|bye-bye-liberty|ca-reste-entre-nous|cagaster|call-of-the-night|called-game|candy-flurry|capeta|capitaine-albator-dimension-voyage|capitaine-albator-edition-integrale|captain-tsubasa|captain-tsubasa-kids-dream|carciphona|card-captor-sakura-edition-nakayoshi-60th-anniversary|carnets-de-massacre|carole-tuesday|cat-street|catastrophic-necromancer|cats-eye-edition-deluxe|ce-printemps-remanent|ce-vide-au-fond-de-moi|celle-que-je-suis|celui-qui-hantait-les-tenebres|cendrillon-malgre-elle|centaures|centuria|ces-nuances-entre-nous|cest-de-lamour-crois-moi|cest-mon-premier-amour-mais|cetait-nous|chandrahas-la-legende-de-limmortel|chasse-au-cadavre|cheat-skill-level-up|check-me-up|cheeky-love|cherish|chi-une-vie-de-chat|chi-une-vie-de-chat-en-france|chiisako-garden|chiisakobe|childeath|chillin-life-in-a-different-world|chiruran|chobits|chocolate-girl|chocolate-vampire|chocotan|chopperman|chopperman-le-super-docteur-des-petits-et-des-grands|choujin-x|chroniques-de-la-mariee-de-bretagne|chroniques-de-lapicyan|chroniques-des-7-cites|chronos-ruler|cicatrices|cigarette-cherry|city-hall|city-hunter-rebirth|claymore|cleopatre-destinee-dune-reine-degypte|clevatess|close-to-heaven|clown-doctor|codebreaker|coelacanth|coeur-de-herisson|coffee-time|collision|colorless|come-to-me-wedding|comet-girl|comic-cue|commando-samourai-1549|comme-les-autres|comme-sur-un-nuage|comme-un-adieu|comment-en-finir-avec-son-ex|comment-jai-survecu-au-manoir-wynknight|comment-je-lui-dis-adieu|comment-ne-pas-taimer|confession|contamination|contes-du-japon-dautrefois|contes-merveilleux-du-printemps|cooking-karine|coppelion|coq-de-baston|corps-solitaires|corvax-stigmata|countrouble|couple-breaker|courage-nako|cowboy-bebop|crayon-shin-chan|crazy-zoo|creepy-cat|crime-et-chatiment|crimson-hero|crimson-wolf|crown|crows|crows-zero-2|crush-on-you|crying-freeman|cuisine-chinoise|cura-lesprit-de-dracula|cyber-weapon-z|cyborg-009|cyfandir-chronicles|d-gray-man|dai-dark|daisy-how-to-become-the-dukes-fiancee|daisy-lyceennes-a-fukushima|damn-reincarnation|dandadan|dandara|dangerous-love|dans-la-peau-de-miwa|dans-le-premier-train-du-matin|dans-le-sens-du-vent-nord-nord-ouest|dans-lombre-de-creamy|dans-lombre-de-la-lune|dans-lombre-de-ton-regard|dans-un-recoin-de-ce-monde|dark-grimoire|darwin|darwins-game|darwins-incident|david|daytime-shooting-star|daytime-star|de-lautre-cote-de-lhorizon|de-tueuse-a-princesse|dead-account|dead-rock|deadman-wonderland|dear|dear-brother|dear-call|death-note|death-note-tokubetsu-yomikiri|deaths-choice|dedale|deep-sea-aquarium-magmell|defiguree|demain-les-oiseaux-edition-prestige|demokratia|demon-slayer|demon-slayer-rengoku-kyoujurou-gaiden|demon-slayer-school-days|demon-slayer-spin-off|demon-slayer-tomioka-giyuu-gaiden|demon-tune|demonic-evolution|demons-star|dengeki-daisy|denjin-n|derniere-heure|derriere-le-ciel-gris|des-assassins|desert-9|designs|desperate-housecat-co|detective-conan|detonations|devil-devised-departure|devils-lost-soul|diablomachia|diamond-in-the-rough|dingue-de-toi|dinosaurs-sanctuary|discours-de-la-methode|dites-moi-princesse|diver|divines|do-you-know-my-detective|docteur-yokai|dofus|dog-end|dolly-kill-kill|dont-call-it-mystery|dont-fake-your-smile|dont-worry-be-happy|doppelganger|dorohedoro|dororo|double-je|double-tromperie|doubt-me|dr-dmat|dr-koto|dr-slump-ultimate-edition|dr-stone|dr-stone-reboot-byakuya|dracula|dragon-axiom|dragon-ball|dragon-ball-extra-comment-je-me-suis-reincarne-en-yamcha|dragon-ball-perfect-edition|dragon-ball-sd|dragon-ball-super|dragon-ball-z-les-films|dragon-head-edition-double|dragon-quest-emblem-of-roto|dragon-quest-les-heritiers-de-lembleme|dragon-quest-the-adventure-of-dai-the-hero-avan-and-the-dark-lord-of-hellfire|drcl-midnight-children|dream-team|dreamin-sun|dreamland|dreamland-remaster|dress-of-illusional-monster|drifting-dragons|droles-de-racailles|droners-tales-of-nui|du-haut-de-mon-monde|du-mouvement-de-la-terre|duc-frileux-cherche-chaleur|duellistes-knight-of-flower|dungeon-odyssey|duranki|eater|echoes-sanbe-kei|eclipse-humaine|eden-its-an-endless-world|eitaro-le-negociateur|elden-ring-le-chemin-vers-larbre-monde|eleceed|elegant-yokai-apartment-life|elegie-de-tokyo|elfen-lied|elin-la-charmeuse-de-betes|elio-le-fugitif|elisabeth-ire-lambition-dune-reine|elle-et-son-chat|elle-nest-rien-qua-moi|ellie|embers|emblaming-une-autre-histoire-de-frankenstein|emile-ou-de-leducation|emma-po-tse|empreintes|en-attendant-lundi|en-garde|en-quete-de-redemption|en-scene|end-star-communication|enfant-des-abysses|enfin-ensemble|entre-deux|entre-deux-watanabe-peko|entre-les-lignes|entre-toi-moi|epouse-moi-atsumori|errance|erreur-de-destinataire|es-eternal-sabbath|et-plus-si-affinites|euterpe|everdark|evil-heart|ex-humans|ex-nihilo|existence|eyeshield-21|fairy-tail-blue-mistral|fairy-tail-s|fairy-tail-zero|fairytail-100-years-quest|family-complex|faster-than-a-kiss|fausse-petite-amie|fille-dargent-fille-corbeau|fire-force|five|flare-zero|flashpoint-prelude|flat-out|flcl-fuli-culi|fleur-de-lombre|fleur-de-pierre|fleur-du-desert|fleurs-en-suspens|flow-urushibara-yuki|flowers-for-seri|flowers-for-vincent|flying-witch|food-wars-letoile|fool-night|fools-paradise|forever-my-love|formosa-x-1624|fortress-of-apocalypse|fossiles-de-reves|four-knights-of-the-apocalypse|foutue-romance|fragments-delles|fragments-dhorreur|frankenstein-linus-liu|frau-faust|freaks-cafe|freaky-girls|freesia|friends-games|frieren|frieren-anthologie|from-bureaucrat-to-villainess|fruits-basket|fruits-basket-another|fuka|fukuneko-les-chats-du-bonheur|full-drum|full-moon-a-la-recherche-de-la-pleine-lune|fullmetal-alchemist|fullmetal-alchemist-perfect-edition|funeral-concerto|fuse-box|gakuen-ouji-playboy-academy|gals|gamaran|gamaran-le-tournoi-ultime|gate-7|gdgd-dogs|gekiga-fanatics|gene-bride|genocidal-organ|genshiken|georgie|gereksiz-la-dimension-invisible|get-backers|ghost-in-the-shell-la-saga-cyberpunk-decryptee|ghost-lady-the-black-museum|ghostface|giacomo-foscari|gigantis|gintama|girl-crush|girlfriend-girlfriend|girls-last-tour|give-my-regards-to-black-jack|glaucos|glenn-ichinose-la-catastrophe-de-ses-16-ans|gloutons-dragons|gloutons-dragons-guide-officiel-the-adventurers-bible|goal|goblin-slayer-brand-new-day|goblin-slayer-dai-katana|god-of-high-school|goggles|gogo-monster|gokinjo-une-vie-de-quartier|gokurakugai|gokusen|golden-sheep|goldfish|good-morning-little-briar-rose|goodnight-i-love-you|goodnight-world|gourmet-detective|goyo|granblue-fantasy|grappler-baki|great-kaiju-gaea-tima|great-teacher-onizuka|great-trailers|green-blood|grendizer-giga|grimms-manga|gt-r-great-transporter-ryuji|gto-bad-company|gto-shonan-14-days|gunnm|gunnm-last-order|gunnm-mars-chronicle|gunnm-other-stories|gyo|h3-school|hades-ou-lenfer-des-noces|hagakure-le-code-du-samourai|haikyu|hajime-teddy-riner-lascension-dune-legende|hajimenoippo|hakoniwa-angel|halcyon-lunch|hamlet|hana-boro|hana-linaccessible|hana-nochi-hare|hana-yori-dango|hand-of-fate|hanebad|happiness|happy-marriage|hard-melody|harmonie-secrete|harmony|harry-makito-magicien-et-sauveur-de-sorcieres|hayate-the-combat-butler|he-came-for-learning-love|he-is-a-beast|head-trick|heart-program|heartbeats|heartful-company|heavens-design-team|heidi|hellfire-messenger|hello-hello-and-hello|hello-kitty|hells-kitchen|hells-paradise|her-royal-highness-seems-to-be-angry|hero-skill-achats-en-ligne|heroine-malgre-moi|heros-fragile|heterogenia-linguistico-etude-linguistique-des-especes-fantastiques|hey-gyamon-new-cyborg-blues|hibi-chouchou-edelweiss-et-papillons|hideout|higanjima-lile-des-vampires|higehiro|hikaru-no-go|hinomaru-sumo|hiraeth-la-fin-du-voyage|histoire-couleur-terre|histoires-de-femmes|historie|hitler|hitman-les-coulisses-du-manga|hitomoji-stress-mortel|hiyokoi|hokusai|hokuto-no-ken-la-legende-de-garuda|hokuto-no-ken-raoh-gaiden|hokuto-no-ken-toki-gaiden|hokuto-no-ken-ultimate|homunculus|honey-come-honey|honey-lemon-soda|horimiya|horion|horizon-jeong-ji-hun|hors-de-question-de-tepouser|host-club-le-lycee-de-la-seduction|hot-gimmick|hotaru|hotel|hotel-voynich|hozuki-le-stoique|hug-me-please|humanitas|hungry-marie|hunter-x-hunter|i-am-a-hero|i-became-a-sitter-for-the-obsessive-villains|i-fell-in-love-after-school|i-love-hana-kun|i-love-you-baby|ichi-the-witch|ichigo-stories|ici-on-a-toujours-une-raison-de-sourire|idinvaded-brake-broken|igai|ikigami|ikki-mandara|illegal-rare|im-standing-on-a-million-lives|im-the-max-level-newbie|im-the-only-wolf|imadoki|imaginary|immortalite-chatiment|in-love-with-my-teacher|in-love-with-you|in-ones-last-moment|inazuma-eleven|inazuma-eleven-go|inazuma-eleven-x-tra|initial-d|inseparables|insomniaques|instants-dapres|inu-yasha|iris-la-lady-au-smartphone|irresistible|is-it-love-blue-swan-hospital-a-coeur-ouvert|is-this-feeling-love|isaline|isekai-munchkin|iseops-romance|itadakimasu-un-homme-a-deguster|its-your-world|ivre-de-toi|jabberwocky|jaco-the-galactic-patrolman|jagwars|jalouses|jane-eyre|japan|japanese-interceptors-1945|japanese-zero-fighter|japon-1-an-apres-8-regards-sur-le-drame|jardin-secret|je-ne-suis-pas-mort|je-suis-shingo|je-taime-suzuki|je-vais-changer-cette-tragedie|je-veux-manger-ton-pancreas|jen-croque-pour-toi|jeune-dragon-recherche-appartement-ou-donjon|jeux-denfant|jeux-denfants|jirai-te-tuer-dans-tes-reves|jizo|jojos-bizarre-adventure-battle-tendency|jojos-bizarre-adventure-diamond-is-unbreakable|jojos-bizarre-adventure-golden-wind|jojos-bizarre-adventure-jojolion|jojos-bizarre-adventure-phantom-blood|jojos-bizarre-adventure-rohan-kishibe|jojos-bizarre-adventure-stardust-crusaders|jojos-bizarre-adventure-steel-ball-run|jojos-bizarre-adventure-stone-ocean|jojos-bizarre-adventure-the-jojolands|josee-le-tigre-et-les-poissons|josephine-imperatrice|journal-dune-vie-tranquille|juice|jujutsu-kaisen|jujutsu-kaisen-modulo|jumping|jun-mayuzuki-anthologie-2007-2017|jungle-juice|junji-ito-collection-english-edition-deluxe|junji-ito-histoires-courtes|jusqua-ce-que-nos-os-pourrissent|just-twilight|k-livresse-des-sommets|k-on|kageki-shojo|kagurabachi|kaguya-sama-love-is-war|kaijin-fugeki-kindled-spirits|kaijin-reijoh|kaiju-n8-side-b|kaiju-no-8|kaina-of-the-great-snow-sea|kajika|kakushigoto|kamakura-diary|kamen-teacher|kamikaze-kaito-jeanne|kamisama|kamisama-dolls|kamisama-school|kamui-den|kamuya-ride|kanon-au-bout-du-monde|karakuri-circus|karakuridoji-ultimo|karate-heat|kasane|katagi-modoshi-the-soul-cleaner|katsuhiro-otomo-anthology|katsura-akira|kedamame-lhomme-venu-du-chaos|keiji|kemono-incidents|kengan-ashura|kengan-omega|kenichi-le-disciple-ultime|kenichi-saison-2-les-disciples-de-lombre|kenshin-le-vagabond-perfect-edition|kids-on-the-slope|kilari|kilari-star|kill-blue|kimi-wa-pet|kindergarten-wars|kingdom|kingdom-of-knowledge|kings-game|kirihito|kiss-him-not-me|kiss-me-at-midnight|kiss-of-rose-princess|koi-furu-colorful|kokkoku|kokoro-button|komi-san-wa-commu-shou-desu|kore-kaite-shine|koro-quest|kotaro-en-solo|kowloon-generic-romance|koyoharu-gotouge-histoires-courtes|kujo-limplacable|kure-nai|kurogane-no-linebarrels|kuroko-no-basket|kuroko-no-basket-extra-game|kuroko-no-basket-replace-plus|kurosagi-livraison-de-cadavres|kusakabe-moi|kushi|la-bataille-de-yashan-1279|la-boutique-dartefacts|la-cite-saturne|la-clinique-de-letrange|la-couleur-tombee-du-ciel|la-critique-de-la-raison-pure|la-cuisine-des-sorciers|la-danseuse-de-mao|la-decheance-dun-homme|la-deesse-de-3000-ans|la-desastreuse-histoire-des-jumeaux-stevenson|la-destinee-de-yuki|la-douce-vengeance-dune-vilaine|la-dresseuse-sans-etoiles-parcourt-le-monde|la-duchesse-disparue|la-faucheuse-de-la-lune-errante|la-femme-achetee-du-cheikh|la-fiancee-tombee-du-ciel|la-fille-du-temple-aux-chats|la-fillette-au-drapeau-blanc|la-fin-du-monde-avant-le-lever-du-jour|la-fin-du-monde-avec-mon-shiba-inu|la-fin-du-systeme|la-fleur-defendue-du-roi|la-fleur-millenaire|la-fleur-sans-nom|la-foret-millenaire|la-garde-du-sultan|la-gardienne-des-concubines|la-grande-invasion-mongole|la-guerre-des-mondes|la-lady-solitaire|la-lame-de-la-rebellion|la-lanterne-de-nyx|la-mafia-aux-pieds-de-blanche|la-magie-du-rangement-illustree|la-maison-aux-insectes|la-maison-des-horreurs|la-maison-des-maiko|la-maison-du-soleil|la-maitresse-du-soleil|la-malediction-de-loki|la-marchande-desprits|la-mariee-du-demon-jai-ete-marquee-comme-sa-proie|la-masseuse-privee-du-prince|la-melancolie-de-haruhi-brigade-s-o-s|la-metamorphose|la-nouvelle-cheffe-de-clan|la-nouvelle-vie-de-niina|la-nuit-aux-deux-noms|la-ou-la-mer-murmure|la-paternite-de-m-hiyama|la-perle-du-dragon|la-peste|la-petite-loutre-menteuse|la-petite-princesse-et-son-prince-monstrueux|la-plaine-du-kanto|la-plus-belle-couleur-du-monde|la-princesse-et-la-bete|la-princesse-reveuse-et-le-fossoyeur-ecarlate|la-princesse-vagabonde|la-promesse|la-regle-de-trois|la-reine-des-gyozas|la-revanche-de-la-fiancee|la-sainte-et-le-dragon|la-saison-des-pluies|la-seconde-vie-du-tyran|la-sorciere-aux-champignons|la-sorciere-du-chateau-aux-chardons|la-valeur-de-ma-vie|la-vie-de-bouddha|la-vie-devant-toi|la-vie-en-doll|la-virginite-passe-30-ans-souffrances-et-desirs-au-quotidien|la-voie-du-tablier|la-voie-ferree-au-dessus-des-nuages|labomination-de-dunwich|lacademie-alice|lacademie-musicale-alice|lady-and-butler|lady-evil|lady-snowblood|lady-to-queen|ladyboy-vs-yakuzas-lile-du-desespoir|laisse-moi-tembrasser|laissee-pour-comte|lamour-a-lexces|lamour-est-dans-le-the|lamour-et-la-mort|lamour-sous-la-pluie|land|lange-gardien-du-duc-maudit|lappel-de-cthulhu|lapprenti-mangaka|lapprentie-epouse-du-dragon-noir|larcane-de-laube|larme-ultime|larrache-chair|las-de-laviation|last-game|last-mission-pk-killer|last-pretender|lattaque-des-titans-junior-high-school|lavenir-nous-appartient|lbx-little-battlers-experience|le-9-aout-tu-me-devoreras|le-baiser-du-renard|le-bateau-de-thesee|le-bebe-tyran|le-bleu-du-ciel-dans-ses-yeux|le-bourge-et-la-cagole|le-cadavre-vivant|le-capital|le-cauchemar-dinnsmouth|le-champ-de-larc-en-ciel|le-chant-dapollon|le-chant-des-souliers-rouges|le-chat-aux-sept-vies|le-chat-noir|le-chateau-dans-le-ciel|le-chateau-solitaire-dans-le-miroir|le-chemin-des-fleurs|le-chien-gardien-detoiles|le-chien-qui-voulait-voir-le-sud|le-clan-des-poe|le-club-des-divorces|le-college-fou-fou-fou-flash-kimengumi|le-college-fou-fou-fou-les-premieres-annees|le-comte-de-monte-cristo|le-comte-de-monte-cristo-les-classiques-en-manga|le-couvent-des-damnees|le-crepuscule-des-samourais|le-dernier-envol-du-papillon|le-desert-de-la-bonne-etoile|le-deserteur|le-diable-shabille-en-soutane|le-dilemme-de-toki|le-fantastique-voyage-de-nicola-au-pays-des-demons|le-fantome-de-lopera-mon-tres-cher-f|le-fantome-de-lopera-sanazaki-harumo|le-fil-du-destin-miyasaka-kaho|le-fil-rouge|le-fils-de-taiwan|le-fleuve-shinano|le-gout-des-fraises|le-gout-des-retrouvailles|le-grimoire-ecarlate|le-huitieme-fils|le-jardin-des-illusions|le-jeu-de-la-mort|le-jour-du-typhon|le-jour-ou-jai-decide-denvahir-la-terre|le-journal-de-mon-pere|le-livre-de-la-jungle|le-livre-des-cinq-roues|le-livre-des-sorcieres|le-mandala-de-feu|le-mari-de-mon-frere|le-marquis-damnesie|le-monde-de-zhou-zhou|le-mystere-de-la-chair|le-pacte-de-la-mer|le-pacte-des-yokai|le-palais-des-assassins|le-paradis-des-chiens|le-pavillon-des-hommes|le-pays-des-cerisiers|le-peche-originel-de-takopi|le-petit-monde-de-machida|le-pragmatisme|le-prince-des-tenebres|le-prix-du-reste-de-ma-vie|le-quartier-de-la-lumiere|le-retour-du-clan-hwasan|le-retour-du-roi-demon|le-reve-de-mon-pere|le-roi-cerf|le-roi-soleil|le-samourai-bambou|le-secret-de-lamitie|le-secret-de-scarecrow|le-secret-des-ecailles-bleues|le-siege-des-exilees|le-signe-des-reves|le-sixieme-dalai-lama|le-sommet-des-dieux|le-spectre-de-ton-desir|le-vieil-homme-et-son-chat|le-visiteur-du-futur-la-brigade-temporelle|le-voyage-de-chihiro|lecole-emportee|lecteur-omniscient|legendary-love|lenfant-aux-trois-yeux|lenfant-en-moi|lenfant-insecte|lenfer-des-vierges|lepouse-damnee-et-le-chasseur-de-demons|lere-des-cristaux|les-47-ronins|les-7-chevaliers-du-royaume-des-marronniers|les-affames|les-ames-enflammees|les-architectes-de-babel|les-aventures-de-huckleberry-finn|les-aventures-de-tom-sawyer-kuma-chan|les-aventures-de-tom-sawyer-shirosaki-aya|les-bons-petits-plats-dun-mangaka|les-brigades-immunitaires|les-brumes-ecarlates|les-caprices-de-la-lune|les-carnets-de-lapothicaire|les-cerisiers-fleurissent-malgre-tout|les-chats-du-louvre-edition-integrale|les-chefs-doeuvre-de-junji-ito|les-chroniques-dazfareo|les-contes-graveleux-de-mon-papy|les-contes-noirs-de-noroi-michiru|les-defis-de-la-reincarnation|les-enfants-de-la-baleine|les-enfants-de-la-mer|les-enfants-de-lempire|les-enfants-du-temps|les-enfants-loups-ame-yuki|les-enquetes-de-sherlock-holmes|les-etoiles-au-bout-des-doigts|les-fees-le-roi-dragon-et-moi-en-chat|les-fleuristes-du-coin-de-la-rue|les-fleurs-du-mal-oshimi-shuzo|les-fleurs-rouges|les-foudres-de-lamour|les-freres-karamazov|les-gardiens-du-louvre|les-gouttes-de-dieu|les-gouttes-de-dieu-mariage|les-heritiers-dagione|les-heros-de-la-galaxie|les-legendaires-saga|les-liens-du-sang|les-memoires-de-vanitas|les-miserables|les-miserables-arai-takahiro|les-montagnes-hallucinees|les-noces-des-lucioles|les-nuits-daksehir|les-petites-fraises|les-petits-en-cas-de-monsieur-matcha|les-pounipounis|les-quatre-filles-du-docteur-march|les-quatre-filles-du-dr-march|les-recits-dobana-artisan-de-letrange|les-royaumes-carnivores|les-saisons-dohgishima|les-secrets-du-ninja-enseignements-shinobi-de-maitre-hattori-hanzo|les-temps-retrouves|les-trois-mousquetaires|les-trois-mousquetaires-rusuki|les-vacances-de-jesus-et-bouddha|les-vents-de-la-colere|les-yeux-de-lamour|lesprit-des-mots|lesson-of-the-evil|lets-get-married|lets-kiss-in-secret-tomorrow|leudaimonia|level-e|level-up-disaster-divine-power|lextraordinaire-apothicaire|lheritage-cache-dhajar|lheure-des-secrets|lhistoire-de-lempereur-akihito|lhistoire-des-3-adolf|liar-game|liar-game-roots-of-a|liar-prince-fake-girlfriend|libra-zero|libraire-jusqua-los|library-wars-love-war|lidole-de-la-malefique|life|lightning-degree|like-a-little-star|lilberry|lile-entre-deux-mondes|lile-errante|lili-men|lilli-la-fillette-qui-murmure-a-loreille-des-animaux|limit|limit-breaker|limited-extra-time|limperatrice-remariee|limprimerie-des-sorcieres|linfirmerie-apres-les-cours|link-and-ring|little-hands|little-witch-academia-sato-keisuke|little-yu|living-in-a-happy-world|loa|lobscurite-en-moi|lockdown|lodyssee-de-la-princesse-emprisonnee|log-horizon-la-brigade-du-vent-de-louest|loiseau-dor-de-kainis|lollipop|lombre-de-moon|look-back|lord|lorsque-nous-vivions-ensemble|lost-brain|love-agency|love-baka|love-be-loved-leave-be-left|love-coach-koigakubo-kun|love-collage|love-hotel-princess|love-is-the-devil|love-lies|love-master-a|love-retry|love-under-arrest|lovely-complex|lovely-friendzone|lovely-loveless-romance|lovers-doll|loxalis-et-lor|luca-veterinaire-draconique|lucja-a-story-of-steam-and-steel|ludwig-b|ludwig-van-beethoven-le-parcours-dun-genie|lui-ou-rien|ma-gamine-la-fac-et-moi|ma-generation-celle-dune-vie-chinoise|ma-petite-femme|ma-petite-maitresse|ma-vie-dans-les-bois|ma-vie-de-domestique|macbeth|mad|mad-world-holiday|mad-world-inner-voice|mad-world-wounds|magi-sinbad-no-bouken|magic-emperor|magic-kaito|magic-knight-rayearth|magical-buffs|magical-girl-boy|magical-girl-site|magical-girl-site-sept|magnum-opus|magu-god-of-destruction|magus-of-the-library|maid-sama|mairunovich|mais-moi-je-laime|maison-ikkoku|make-a-wish|make-the-exorcist-fall-in-love|make-up-with-mud|man-in-the-window|man-ken|manabu|mangaka-editor-in-love|mao|mar|marblegen-origines|march-comes-in-like-a-lion|mardock-scramble|maria|maria-mantegazza-femme-pilote|mariage-mode-demploi|marie-antoinette-destin-dune-reine-de-france|marie-la-sorciere|maries-mais-pas-trop|marine-blue|marmalade-boy|marriage-toxin|marry-grave|mashima-en|mashle|masked-noise|master-keaton|mauvaise-herbe|maux-meles|may-the-holy-one-come|mazarian|me-and-the-devil-blues|me-myself-him|mecha-no-ude|medalist|mei-lanfang-une-vie-a-lopera-de-pekin|meis-butler|memesis|menage-a-trois|mens-life|mercenary-enrollment|mercenary-enrolment|mermaid-melody-pichi-pichi-pitch-la-melodie-des-sirenes|mermaid-saga|mf-ghost|miao-la-legende-du-chat-demon|midnight|midnight-eye-goku|mieruko-chan|mighty-mothers|mikado-boy|mimizuku-et-le-roi-de-la-nuit|mine-est-asexuel|mint-na-bokura|miraculous|mirages-demanon|mirages-dete|mirai-nikki|mirai-nikki-mosaic|mirai-nikki-paradox|miroirs|mishima-boys-coup-detat|miss-hoshino-mene-lenquete|mission-in-the-apocalypse|mission-yozakura-family|mix|mma-mixed-martial-artists|mob-psycho-100|mobuko-no-koi|moi-aussi|moi-quand-je-me-reincarne-en-slime-comment-vivre-chez-les-monstres|moi-quand-je-me-reincarne-en-slime-ln|moi-quand-je-me-reincarne-en-slime-trinite|mokke|momos-medical-history|mon-amie-des-tenebres|mon-annee|mon-cancer-couillon|mon-ciel-apres-les-cours|mon-coloc-denfer|mon-ex|mon-histoire|mon-instant-deternite|mon-mari-dort-dans-le-congelateur|mon-petit-musee-didees-noires|mon-voisin-totoro|monkey-peak|monochrome-animals|monster-edition-deluxe|monster-girls-collection|monster-hunter-epic|monster-hunter-episodes|monster-hunter-flash|monster-kinematograph|monster-maid-lexcellent-travail-dune-domestique-monstrueuse|monster-society|monster-soul|moody-rouge|moon-of-the-moon|moonlight-act|morduedetoi|moriarty|mother-parasite|moving-forward|moyasimon|mpd-psycho|mr-mallow-blue|ms-azorafly-a-flower-blooms-on-the-wall|ms-azorafly-a-love-that-crosses-the-line|ms-azorafly-a-villain-is-the-perfect-match-for-a-tyrant|ms-azorafly-academys-undercover-professor|ms-azorafly-actually-i-was-the-real-one-1|ms-azorafly-am-i-your-daughter|ms-azorafly-baby-prisoner-of-the-winter-castle|ms-azorafly-baby-squirrel-is-good-at-everything|ms-azorafly-bastian|ms-azorafly-become-the-adopted-daughter-of-an-assassins-family|ms-azorafly-becoming-a-family-with-the-duke-and-his-dear-son|ms-azorafly-becoming-the-villains-family|ms-azorafly-best-wedding|ms-azorafly-beware-of-the-strongest-man-who-is-crazy-about-me|ms-azorafly-boundless-necromancer|ms-azorafly-calamari-kebab|ms-azorafly-can-i-borrow-the-fire|ms-azorafly-can-we-become-a-family|ms-azorafly-childcare-diaries|ms-azorafly-dark-mortal|ms-azorafly-dead-or-deadline|ms-azorafly-do-you-need-salvation|ms-azorafly-doctor-resignation|ms-azorafly-dont-worry-we-both-agreed-to-this-fraudulent-marriage|ms-azorafly-emo-faze|ms-azorafly-everyone-loves-her|ms-azorafly-evil-cinderella-needs-a-villain|ms-azorafly-father-i-dont-want-to-get-married|ms-azorafly-first-lets-hide-my-younger-brother|ms-azorafly-for-your-murder|ms-azorafly-genius-of-the-unique-lineage|ms-azorafly-grand-duke-of-the-north|ms-azorafly-gungwi-swordsman|ms-azorafly-hail-the-king|ms-azorafly-happy-ending-for-the-time-limited-villainess|ms-azorafly-he-is-a-high-school-girl|ms-azorafly-how-to-hide-the-emperors-child|ms-azorafly-how-to-keep-your-sweetheart|ms-azorafly-how-to-make-a-friendly-savior-an-emperor|ms-azorafly-how-to-perfectly-end-a-contract-marriage|ms-azorafly-how-to-send-my-husband-to-the-abyss|ms-azorafly-how-to-survive-as-a-villainess-on-the-verge-of-death|ms-azorafly-how-to-survive-as-a-villainous-stepmother|ms-azorafly-how-to-turn-you-around|ms-azorafly-i-am-the-nanny-of-the-villain|ms-azorafly-i-became-a-squirrel-seeking-for-the-villain|ms-azorafly-i-became-a-tyrants-maid|ms-azorafly-i-became-the-male-leads-female-friend|ms-azorafly-i-became-the-mother-of-a-bloody-male-lead|ms-azorafly-i-became-the-stepmother-of-an-irrevocable-dark-family|ms-azorafly-i-became-the-wife-of-the-male-lead|ms-azorafly-i-cant-get-enough-of-you|ms-azorafly-i-failed-to-divorce-my-husband|ms-azorafly-i-fell-in-love-at-first-sight-mr-black|ms-azorafly-i-got-married-to-a-villain|ms-azorafly-i-have-become-a-crow|ms-azorafly-i-have-become-the-heros-rival|ms-azorafly-i-raised-a-black-dragon-2|ms-azorafly-i-reincarnated-as-the-crazed-heir-55|ms-azorafly-i-soon-became-the-contract-daughter-of-a-ruined-family|ms-azorafly-i-tamed-a-tyrant-and-ran-away|ms-azorafly-i-tamed-the-crazy-marquis-187|ms-azorafly-i-think-i-have-transmigrated-somewhere|ms-azorafly-i-was-reincarnated-as-a-baby-fox-god|ms-azorafly-i-was-the-real-owner-of-elheim|ms-azorafly-i-will-make-an-effort-to-change-the-genre|ms-azorafly-i-will-politely-decline-the-male-lead|ms-azorafly-i-will-seduce-the-northern-duke|ms-azorafly-i-will-surrender-the-position-as-empress|ms-azorafly-i-will-take-responsibility-for-the-welfare-of-the-male-l|ms-azorafly-iii-live-the-life-of-the-villainess|ms-azorafly-im-the-tyrant-familys-beloved-baby|ms-azorafly-into-the-light-once-again|ms-azorafly-its-jiyujiyo|ms-azorafly-its-so-easy-to-avoid-death-by-being-a-stepmother|ms-azorafly-kill-the-hero|ms-azorafly-king-the-land|ms-azorafly-law-of-being-friends-with-a-male|ms-azorafly-lee-seops-love|ms-azorafly-materialistic-princess|ms-azorafly-muse-on-yumyeong|ms-azorafly-my-dark-fiance-is-interfering-with-my-flowery-path|ms-azorafly-my-daughter-is-the-final-boss|ms-azorafly-my-dear-vampire-lord|ms-azorafly-my-family-is-obsessed-with-me|ms-azorafly-my-husband-hides-his-beauty-10|ms-azorafly-my-husband-who-hated-me-lost-his-memory|ms-azorafly-my-salty-love|ms-azorafly-my-sister-is-the-main-chracter|ms-azorafly-no-doubt-in-us|ms-azorafly-on-the-way-to-meet-my-mom|ms-azorafly-one-day-i-became-a-princess|ms-azorafly-please-dont-come-to-the-villainess-stationery-store|ms-azorafly-please-turn-my-body-back|ms-azorafly-pounding|ms-azorafly-read-ashtarte|ms-azorafly-read-i-became-the-secretary-of-the-tyrant|ms-azorafly-read-my-sister-picked-up-the-male-lead|ms-azorafly-read-the-beast-tamed-by-the-evil-woman|ms-azorafly-read-the-villainess-lives-twice|ms-azorafly-reborn-as-a-character-that-never-existed|ms-azorafly-return-of-the-8th-class-magician|ms-azorafly-return-of-the-unrivaled-spear-knight|ms-azorafly-run-mail|ms-azorafly-s-class-spirit-master-s-taming-diary|ms-azorafly-shahad-diary|ms-azorafly-shes-a-nerds-sister|ms-azorafly-snowman-frozen-heart|ms-azorafly-tha-baby-princess-looking-at-the-status-window|ms-azorafly-the-best-horn-sound|ms-azorafly-the-counts-secret-maid|ms-azorafly-the-crazy-killer-whales-favourite-penguin|ms-azorafly-the-devil-raises-a-lady|ms-azorafly-the-extra-decided-to-be-fake|ms-azorafly-the-father-and-the-daughter|ms-azorafly-the-female-lead-is-trying-to-make-me-her-stepmom-6|ms-azorafly-the-little-demon-king-is-too-bothered-by-her-brave-dads|ms-azorafly-the-mighty-extra-one-girl-changes-the-world|ms-azorafly-the-nerd-turned-out-to-be-the-tyrant|ms-azorafly-the-obsessive-male-lead-made-me-the-female-lead|ms-azorafly-the-promise-isnt-mine|ms-azorafly-the-tyrant-wants-to-live-a-good-life|ms-azorafly-the-villainess-is-shy-to-be-loved|ms-azorafly-the-villainess-needs-a-tyrant|ms-azorafly-the-villainess-turns-the-hourglass-2|ms-azorafly-the-villains-daughter-in-law-has-limited-time|ms-azorafly-the-villains-match-is-too-perfect|ms-azorafly-the-wedding-trade|ms-azorafly-tower-of-god-s1|ms-azorafly-tower-of-god-s2|ms-azorafly-tower-of-god-urek-mazino|ms-azorafly-truck-driver-chan|ms-azorafly-twin-brothers-new-life|ms-azorafly-we-broke-up|ms-azorafly-what-it-means-to-be-you|ms-azorafly-when-the-evil-love|ms-azorafly-why-are-you-obsessed-with-your-fake-wife|ms-azorafly-young-lady-is-a-royal-chef|ms-azorafly-youngest-chef-from-the-3rd-rate-hotel|ms-azorafly-your-majesty-please-dont-kill-me-again|ms-azorafly-youth-diary|ms-divascans-before-the-flowers-wither|ms-divascans-bloom-of-vengeance|ms-divascans-broken-and-abandoned|ms-divascans-deleting-my-ex-husband|ms-divascans-hard-to-break-romance|ms-divascans-hot-guy|ms-divascans-i-want-to-make-you-kneel-in-this-life|ms-divascans-i-will-become-the-villain-s-poison-taster|ms-divascans-noise-between-the-walls|ms-divascans-nothing-but-hope|ms-divascans-part-time-couple|ms-divascans-spell-of-love|ms-divascans-the-goblins-bride|ms-divascans-the-hidden-muse|ms-divascans-the-idol-is-obsessed-with-me|ms-divascans-the-infamous-couple-s-body-swap|ms-divascans-the-monster-inside-the-betrayed-wife|ms-divascans-the-saintess-who-tamed-the-duke-s-desire|ms-divascans-the-thoughtful-lady-completed-edition|ms-divascans-the-villain-i-killed-has-come-back-to-life|ms-divascans-the-villainess-tames-the-crazed-devil|ms-divascans-the-youngest-saves-this-family|ms-divascans-your-broken-engagement-planner|ms-flamecomics-a-dance-of-swords-in-the-night|ms-flamecomics-a-stepmother-s-marchen|ms-flamecomics-absolute-master-of-the-senate|ms-flamecomics-absolute-sword-sense|ms-flamecomics-disciple-of-the-holy-sword|ms-flamecomics-ending-maker|ms-flamecomics-haksageomjeon|ms-flamecomics-helmut|ms-flamecomics-i-was-the-final-boss|ms-flamecomics-level-1-player|ms-flamecomics-leveling-beyond-the-max|ms-flamecomics-murim-rpg-simulation|ms-flamecomics-myst-might-mayhem|ms-flamecomics-one-step-closer-to-the-demon-king|ms-flamecomics-relife-player|ms-flamecomics-the-bastard-of-swordborne|ms-flamecomics-the-divine-twilight-s-return|ms-flamecomics-the-dungeon-cleaning-life-of-a-once-genius-hunter|ms-flamecomics-the-frozen-player-returns|ms-flamecomics-the-last-adventurer|ms-flamecomics-the-lone-necromancer|ms-flamecomics-the-novel-s-extra|ms-flamecomics-the-reincarnated-king-of-fists|ms-flamecomics-the-warrior-s-ballad|ms-flamecomics-tyrant-of-the-tower-defense-game|ms-flamecomics-world-s-strongest-troll|ms-hivetoons-be-the-actor|ms-hivetoons-festival-of-warriors|ms-hivetoons-hectopascals|ms-hivetoons-high-school-conquest-war-against-bullies|ms-hivetoons-how-to-fight|ms-hivetoons-the-great-war|ms-hivetoons-ulzzang-generation|ms-kaynscans-a-million-sub-gym-influencer-becomes-a-webtoon-loser|ms-kaynscans-barbarian-s-adventure-in-a-fantasy-world|ms-kaynscans-chongsheng-1998-tan-lianai-buru-zuo-da-zuo-qiang|ms-kaynscans-dangerous-dungeon-escape|ms-kaynscans-f-class-destiny-hunter|ms-kaynscans-heavenly-inquisition-sword|ms-kaynscans-humanitys-strongest-male-friend|ms-kaynscans-i-married-the-dragon-i-killed|ms-kaynscans-ill-be-taking-a-break-for-personal-reasons|ms-kaynscans-jackpot-after-divorce|ms-kaynscans-killer-gyeongchal|ms-kaynscans-king-of-the-mound|ms-kaynscans-level-999-goblin|ms-kaynscans-madness-in-the-martial-world|ms-kaynscans-my-comeback-as-the-youngest-member|ms-kaynscans-my-insanely-competent-underlings|ms-kaynscans-my-school-life-pretending-to-be-a-worthless-person|ms-kaynscans-playing-revenge-against-god|ms-kaynscans-reborn-as-the-enemy-prince|ms-kaynscans-red-shirt|ms-kaynscans-reincarnated-as-a-new-employee|ms-kaynscans-reincarnated-escort-warrior|ms-kaynscans-revenge-of-the-baskerville-bloodhound|ms-kaynscans-rookie-employee-kim-cheolsu|ms-kaynscans-seabird-and-the-wolf|ms-kaynscans-starting-today-im-a-player|ms-kaynscans-the-demon-factions-return|ms-kaynscans-the-evil-game|ms-kaynscans-the-god-of-pro-wrestling|ms-kaynscans-the-great-mage-returns-after-4000-years|ms-kaynscans-the-heavenly-demon-wants-to-be-a-chef|ms-kaynscans-the-knight-king-who-returned-with-a-god|ms-kaynscans-the-knight-only-lives-today|ms-kaynscans-the-live|ms-kaynscans-the-prosecutors-rise-to-success|ms-kaynscans-the-reincarnation-of-god-level-crafting|ms-kaynscans-the-returnees-hidden-strategy-stream|ms-kaynscans-the-terminally-ill-young-master-of-the-baek-clan|ms-kaynscans-worn-and-torn-newbie|ms-kaynscans-yongsa-high-dungeon-raiders|ms-komikcast-a-chain-of-lan-flower|ms-komikcast-a-common-story-of-a-ladys-new-life|ms-komikcast-a-couple-of-obligations|ms-komikcast-a-manhwa-that-ends-when-you-confess|ms-komikcast-a-repeat-sign|ms-komikcast-a-summer-nights-dream|ms-komikcast-ability|ms-komikcast-abnormal-hunting|ms-komikcast-again-my-life|ms-komikcast-annarasumanara|ms-komikcast-anon-i-know-you|ms-komikcast-asura-gate|ms-komikcast-asura-handol|ms-komikcast-at-the-end-of-4-minutes|ms-komikcast-attack-of-the-sea-king|ms-komikcast-bai-zes-bizarre-records|ms-komikcast-bastard-hwang-youngchan|ms-komikcast-battle-mexia|ms-komikcast-beautiful-boss-cold-hearted|ms-komikcast-beware-of-the-great-beauty|ms-komikcast-chaos-jinwu|ms-komikcast-dragon-king-of-the-world|ms-komikcast-dungeon-house|ms-komikcast-efforts-never-betray|ms-komikcast-fairy-wait-a-moment-please-listen-to-my-argument|ms-komikcast-feng-shen-ji-iifeng-shen-ji-ii|ms-komikcast-for-the-musical-genius|ms-komikcast-futsuu-ni-kiite-kure|ms-komikcast-gosu|ms-komikcast-her-hero|ms-komikcast-i-stack-experience-through-writing-books|ms-komikcast-my-love-doggabi|ms-komikcast-spirit-farmer|ms-komikcast-the-secretarys-secret-jungmi|ms-magustoon-for-my-derelict-favorite|ms-magustoon-the-lady-of-the-devil|ms-roliascan-book-eater|ms-roliascan-cheongeomgihyeop|ms-roliascan-leveling-up-alone|ms-roliascan-mother-s-contract-marriage|ms-roliascan-nampyeoneun-dwaetgo-donina-beollyeomnida|ms-roliascan-philomel-the-fake|ms-roliascan-the-carefree-life-of-an-sss-class-knight|ms-roliascan-the-poisonous-healer|ms-roliascan-the-sss-rank-hunter-s-lucky-draw|ms-roliascan-touch-my-little-brother-and-you-re-dead|ms-valirscans-a-mouse-biting-a-dragons-tail|ms-valirscans-a-way-to-protect-the-lovable-you|ms-valirscans-anyone-can-see-its-a-beast|ms-valirscans-aria-of-the-withered-branch|ms-valirscans-as-the-heart-leads|ms-valirscans-author-of-my-own-destiny|ms-valirscans-baby-pharmacist-princess|ms-valirscans-baby-princess-through-the-status-window|ms-valirscans-beatrice|ms-valirscans-bluebird-lady-and-the-white-lion-family|ms-valirscans-caught-by-the-villain|ms-valirscans-cavier-falcon-princess|ms-valirscans-choose-your-husband-carefully|ms-valirscans-cinderella-disappeared|ms-valirscans-cinderella-wasnt-me|ms-valirscans-dead-end-villainess-who-makes-medicine|ms-valirscans-demonas|ms-valirscans-duke-please-fail|ms-valirscans-fakes-dont-want-to-be-real|ms-valirscans-father-i-dont-want-this-marriage|ms-valirscans-father-i-wont-do-anything|ms-valirscans-for-the-young-villains-happy-ending|ms-valirscans-fortune-telling-lady|ms-valirscans-from-six-to-sovereignty-the-girl-who-ruled|ms-valirscans-gyemoinde-ttari-neomu-gwiyeowo|ms-valirscans-harmless-obsession-for-the-captivating-male-lead|ms-valirscans-how-to-protect-my-sub-male-lead-dad|ms-valirscans-i-became-an-extra-in-a-parenting-story|ms-valirscans-i-became-the-cure-for-the-tyrant-in-the-waste-novel|ms-valirscans-i-became-the-mother-of-a-sub-male-son|ms-valirscans-i-became-the-sea-guardians-adopted-daughter|ms-valirscans-i-became-the-tutor-of-the-royal-twins|ms-valirscans-i-cant-keep-up-with-my-stallion-duke|ms-valirscans-i-changed-the-villain|ms-valirscans-i-dont-want-the-male-leads-child|ms-valirscans-i-dont-want-to-be-the-magpie-bridge|ms-valirscans-i-failed-to-oust-the-villain|ms-valirscans-i-got-a-job-at-the-haunted-mansion|ms-valirscans-i-just-want-to-mooch-off-your-luck|ms-valirscans-i-married-the-male-leads-dad|ms-valirscans-i-opened-an-illegal-veterinary-clinic-in-another-world|ms-valirscans-i-simply-cared-for-my-frail-dad|ms-valirscans-i-stole-the-child-of-my-war-mad-husband|ms-valirscans-i-went-on-strike-because-it-was-a-time-limit|ms-valirscans-i-went-undercover-as-the-villains-nanny|ms-valirscans-i-will-be-your-dog-president|ms-valirscans-i-will-return-my-new-brother|ms-valirscans-i-will-try-to-seduce-the-male-lead-for-my-brother|ms-valirscans-if-you-corrupt-the-heroines-first-love|ms-valirscans-ill-die-if-i-dont-get-married|ms-valirscans-im-a-doll-but-the-tyrant-is-obsessed-with-me|ms-valirscans-im-here-to-destroy|ms-valirscans-im-the-corrupted-side-characters-wife|ms-valirscans-in-this-life-youre-the-dog|ms-valirscans-its-annoying-because-my-childhood-friend-is-an-archmage|ms-valirscans-kill-the-villainess|ms-valirscans-lady-isabellas-path-to-happiness|ms-valirscans-lets-roll-the-tyrants-alimony|ms-valirscans-lets-start-part-2-of-this-ruined-work|ms-valirscans-lips-on-the-tip-of-a-knife|ms-valirscans-little-red-baby-bird|ms-valirscans-lord-baby-runs-a-romance-fantasy-with-cash|ms-valirscans-male-lead-ill-respect-your-taste|ms-valirscans-married-to-my-boss|ms-valirscans-melins-salvation-plan|ms-valirscans-miss-not-so-sidekick|ms-valirscans-my-affectionate-beast|ms-valirscans-my-evil-husband-is-obsessed-with-the-wrong-person|ms-valirscans-my-father-the-possessive-demi-god|ms-valirscans-my-pirate-prince|ms-valirscans-my-villain-fiance-is-interfering-with-my-flowery-path|ms-valirscans-noir-of-june|ms-valirscans-not-sew-wicked-stepmom|ms-valirscans-not-your-typical-reincarnation-story|ms-valirscans-one-husband-is-enough|ms-valirscans-please-marry-me-again-husband|ms-valirscans-please-treat-your-friends-preciously|ms-valirscans-post-possession-damage-control|ms-valirscans-praesepe-outside-the-cage|ms-valirscans-protecting-the-witchs-son|ms-valirscans-say-ah-the-golden-spoon-is-entering|ms-valirscans-screw-the-noble-life-im-going-home|ms-valirscans-seian|ms-valirscans-seven-marriages-are-planned|ms-valirscans-shh-im-not-a-villainess-im-a-detective|ms-valirscans-show-window-scandal|ms-valirscans-sorry-i-got-distracted-by-your-looks|ms-valirscans-spoiler|ms-valirscans-surviving-as-a-maid|ms-valirscans-teach-me-how-to-desire|ms-valirscans-teaching-courtesy-to-a-tyrant|ms-valirscans-that-villains-life-ill-live-it-once|ms-valirscans-thats-just-how-first-love-is-your-highness|ms-valirscans-the-archdukes-gorgeous-wedding-was-a-fraud|ms-valirscans-the-archvillains-dying-nanny|ms-valirscans-the-baby-concubine-wants-to-live-quietly|ms-valirscans-the-baengri-clan-s-unwanted-granddaughter|ms-valirscans-the-beginning-of-revenge-starts-with-marriage|ms-valirscans-the-chubby-female-lead-is-popular|ms-valirscans-the-cutest-little-villainess|ms-valirscans-the-dawn-to-come|ms-valirscans-the-dukes-daughter-is-hiding-a-zombie|ms-valirscans-the-dungeon-smells-like-chicken|ms-valirscans-the-dying-villainess-denies-adoption|ms-valirscans-the-empress-wants-to-avoid-the-emperor|ms-valirscans-the-goal-is-to-be-self-made|ms-valirscans-the-grand-duke-is-mine|ms-valirscans-the-house-of-dianas-choice|ms-valirscans-the-incognito-princess|ms-valirscans-the-little-princess-waits-for-the-breakup|ms-valirscans-the-male-lead-knelt-before-me|ms-valirscans-the-male-leads-nephew-likes-me-so-much|ms-valirscans-the-object-of-your-obsession-is-wrong-lord-of-the-tower|ms-valirscans-the-obsessive-emperors-capable-pharmacist|ms-valirscans-the-obsessive-gong-becomes-a-butler|ms-valirscans-the-pearl-of-albrecht|ms-valirscans-the-perfect-plan-for-a-fairy-tale-ending|ms-valirscans-the-possessed-evil-women|ms-valirscans-the-prince-doesnt-cry-over-onions|ms-valirscans-the-princess-in-the-henhouse|ms-valirscans-the-princesss-double-life|ms-valirscans-the-real-daughter-is-back|ms-valirscans-the-reason-why-raeliana-ended-up-at-the-dukes-mansion|ms-valirscans-the-redemption-of-earl-nottingham|ms-valirscans-the-regretful-villainess-is-happy-because-she-got-divorc|ms-valirscans-the-return-of-elena-the-knight|ms-valirscans-the-spark-in-your-eyes|ms-valirscans-the-taming-of-the-hellcat|ms-valirscans-the-tragedy-of-a-villainess|ms-valirscans-the-unsold-saintesss-white-marriag|ms-valirscans-the-villainess-flips-the-script|ms-valirscans-the-wifes-seduction|ms-valirscans-time-to-dedicate-your-death|ms-valirscans-to-abandon-or-be-abandoned|ms-valirscans-today-the-villainess-has-fun-again|ms-valirscans-villain-at-work-is-crushing-the-boss-my-kpi|ms-valirscans-when-the-counts-illegitimate-daughter-gets-married|ms-valirscans-why-ophelia-couldnt-leave|ms-valirscans-yohan-loves-tite|ms-valirscans-your-majesty-please-spare-me-this-time|ms-valirscans-youve-got-the-wrong-girl|ms-vortexscans-devil-and-ice|ms-vortexscans-fated-to-be-loved-by-villains|ms-vortexscans-genius-healer-s-regression|ms-vortexscans-heavenly-demon-reborn|ms-vortexscans-her-summon|ms-vortexscans-hoarding-in-hell|ms-vortexscans-maybe-meant-to-be|ms-vortexscans-on-the-way-to-meet-mom|ms-vortexscans-player-s7gyl3nz|ms-vortexscans-regression-of-the-close-combat-mage|ms-vortexscans-reincarnated-into-a-cursed-game|ms-vortexscans-the-advanced-player-of-the-tutorial-tower-gp0a6ozh|ms-vortexscans-the-dang-clans-swordmaster-heir-just-wants-a-normal-life|ms-vortexscans-the-game-architect-of-the-abyss|ms-vortexscans-the-necromancer-familys-young-heir|ms-vortexscans-the-returnee-s-hidden-strategy-stream|ms-vortexscans-the-story-of-a-low-rank-soldier-becoming-a-monarch|ms-vortexscans-the-sword-god-from-a-fallen-world|ms-vortexscans-the-turn-bound-mage|ms-vortexscans-the-ultimate-weapon-returns-after-100-million-years|ms-vortexscans-wild-ranker|ms-weebcentral-66-666-years-advent-of-the-dark-mage|ms-weebcentral-99-reinforced-wooden-stick|ms-weebcentral-a-flame-reborn|ms-weebcentral-a-man-s-man|ms-weebcentral-a-talented-maid|ms-weebcentral-absolute-regression|ms-weebcentral-absolute-reign|ms-weebcentral-act-like-a-boss-monster-mr-swallow|ms-weebcentral-after-ten-millennia-in-hell|ms-weebcentral-akdangi-saraganeun-beop|ms-weebcentral-all-master-necromancer|ms-weebcentral-appaga-nomu-kangham|ms-weebcentral-auto-hunting-with-my-clones|ms-weebcentral-bad-born-blood|ms-weebcentral-baroness-goes-on-strike|ms-weebcentral-behind-her-highness-s-smile|ms-weebcentral-blink-master-of-the-magic-academy|ms-weebcentral-cassmire-the-loyal-sword|ms-weebcentral-cheonhwa-archive-s-young-master|ms-weebcentral-child-of-the-sheath|ms-weebcentral-chronicles-of-a-doomed-prodigy|ms-weebcentral-chronicles-of-the-demon-faction|ms-weebcentral-chronicles-of-the-lazy-sovereign|ms-weebcentral-coiling-dragon|ms-weebcentral-demon-devourer|ms-weebcentral-descended-from-divinity|ms-weebcentral-descent-of-the-demon-master|ms-weebcentral-designated-bully|ms-weebcentral-doctor-live-again|ms-weebcentral-dungeons-and-crayons|ms-weebcentral-dungeons-artifacts|ms-weebcentral-enrolling-in-the-transcendent-academy|ms-weebcentral-from-a-knight-to-a-lady|ms-weebcentral-genius-archer-s-livestreaming|ms-weebcentral-girls-of-the-wild-s|ms-weebcentral-god-of-blackfield|ms-weebcentral-gourmet-gaming|ms-weebcentral-gwihwanhaenneunde-ipdae-jeonnarida|ms-weebcentral-hiding-a-warehouse-in-the-apocalypse|ms-weebcentral-hogamdoro-skill-boksa|ms-weebcentral-how-to-use-a-returner|ms-weebcentral-i-killed-the-main-player|ms-weebcentral-i-log-in-alone|ms-weebcentral-i-m-not-that-kind-of-talent|ms-weebcentral-ichawon-yongbyeong|ms-weebcentral-igeosi-beobida|ms-weebcentral-jack-be-invincible|ms-weebcentral-jeonsaengja|ms-weebcentral-just-leave-me-be|ms-weebcentral-just-read-me-already|ms-weebcentral-karina-s-last-days|ms-weebcentral-kill-the-dragon|ms-weebcentral-killer-peter|ms-weebcentral-lady-baby|ms-weebcentral-latna-saga-survival-of-a-sword-king|ms-weebcentral-legend-of-an-asura-the-poison-dragon|ms-weebcentral-lv-99-princess-of-black-flame|ms-weebcentral-mookhyang-dark-lady|ms-weebcentral-mortals-of-the-doom|ms-weebcentral-my-bias-gets-on-the-last-train|ms-weebcentral-my-in-laws-are-obsessed-with-me|ms-weebcentral-my-life-as-an-internet-novel|ms-weebcentral-my-very-own-tower-strategy-guide|ms-weebcentral-mystic-musketeer|ms-weebcentral-mythic-item-obtained|ms-weebcentral-nakyangmunsajeon|ms-weebcentral-nebula-s-civilization|ms-weebcentral-operation-true-love|ms-weebcentral-peaceful-camping-life-in-another-world|ms-weebcentral-press-play-sami|ms-weebcentral-ranker-s-return|ms-weebcentral-reborn-rich|ms-weebcentral-reincarnated-murim-lord|ms-weebcentral-reincarnation-of-the-fist-king|ms-weebcentral-reincarnation-of-the-hero-party-s-grand-mage|ms-weebcentral-return-of-the-mad-demon|ms-weebcentral-return-of-the-war-god|ms-weebcentral-returning-with-absolutely-nothing|ms-weebcentral-revolutionary-princess-eve|ms-weebcentral-seoul-station-s-necromancer|ms-weebcentral-solo-glitch-player|ms-weebcentral-soul-land-2-the-unrivaled-tang-sect|ms-weebcentral-surviving-romance|ms-weebcentral-surviving-the-game-as-a-barbarian|ms-weebcentral-taming-master|ms-weebcentral-the-100th-regression-of-the-max-level-player|ms-weebcentral-the-abandoned-empress|ms-weebcentral-the-academy-s-sashimi-sword-master|ms-weebcentral-the-archduke-s-adopted-saint|ms-weebcentral-the-archmage-s-restaurant|ms-weebcentral-the-beloved-fake-saint|ms-weebcentral-the-build-up|ms-weebcentral-the-celestial-returned-from-hell|ms-weebcentral-the-crimson-lady|ms-weebcentral-the-dark-lord-s-confession|ms-weebcentral-the-divine-surgeon|ms-weebcentral-the-dragon-slayer-s-regression-on-another-level|ms-weebcentral-the-ember-knight|ms-weebcentral-the-end-has-come|ms-weebcentral-the-extra-s-academy-survival-guide|ms-weebcentral-the-genius-medicinal-mage|ms-weebcentral-the-genius-swordsman-of-mount-hua|ms-weebcentral-the-grand-mudang-saga|ms-weebcentral-the-great-wizard-transcendent|ms-weebcentral-the-infinite-mage|ms-weebcentral-the-lazy-lord-masters-the-sword|ms-weebcentral-the-lone-spellcaster|ms-weebcentral-the-mage-swallowed-the-dragon|ms-weebcentral-the-male-lead-s-little-lion-daughter|ms-weebcentral-the-martial-god-who-regressed-back-to-level-2|ms-weebcentral-the-max-level-hero-strikes-back|ms-weebcentral-the-otherworldly-genius-method-actor|ms-weebcentral-the-perks-of-being-a-villainess|ms-weebcentral-the-perks-of-being-an-s-class-heroine|ms-weebcentral-the-player-hides-his-past|ms-weebcentral-the-player-who-can-t-level-up|ms-weebcentral-the-regressed-mercenary-has-a-plan|ms-weebcentral-the-reincarnated-assassin-is-a-swordmaster|ms-weebcentral-the-return-of-the-disaster-class-hero|ms-weebcentral-the-returned-c-rank-tank-won-t-die|ms-weebcentral-the-rewards-of-marriage|ms-weebcentral-the-shepherd-wizard|ms-weebcentral-the-slumbering-ranker|ms-weebcentral-the-superhuman-era|ms-weebcentral-the-tutorial-is-too-tough|ms-weebcentral-the-undefeatable-swordsman|ms-weebcentral-the-villain-s-survival-route|ms-weebcentral-the-villainess-s-blind-date-is-too-perfect|ms-weebcentral-the-world-after-the-fall|ms-weebcentral-there-s-no-such-thing-as-a-bad-lady|ms-weebcentral-time-limited-genius-dark-knight|ms-weebcentral-ultimate-shut-in|ms-weebcentral-yeongjunimui-koini-julji-aneum|ms-weebcentral-your-throne|muhyo-et-roji|musashi|museum-killing-in-the-rain|mushishi|my-adonis-daddy-from-heaven|my-badass-black-bunny|my-broken-mariko|my-brother|my-dear-cold-blooded-king|my-dear-neighbor|my-fair-honey-boy|my-first-love|my-happy-marriage|my-hero-academia|my-hero-academia-smash|my-hero-academia-team-up-mission|my-love-story-with-yamada-kun-at-lvl-999|my-second-love-hayami-kun|my-sweet-boy|my-teacher-my-love|my-tiny-senpai|my-wife-is-a-demon-queen|mynoghra-annonciateur-de-lapocalypse|myrtis|mysterious-honey|na-honjaman-level-up|naguribito-k|nakano-boogie-woogie|nako|nami-vs-kalifa|nanairo-inko|nanja-monja|naruto|naruto-gaiden-uzu-no-naka-no-tsumuji-kaze|naruto-konoha-shinden|naruto-sasuke-retsuden|natsuko-no-sake|nausicaa-de-la-vallee-du-vent|nebelheim|necromancer|nekogahara|nekojiru-manju|nekomajin|neo-parasite|neon-genesis-evangelion|neun|neuro-le-mange-mysteres|neverdie-extra|new-authentic-magical-girl|new-normal|next-to-you|nichijo|nierautomata-operation-pearl-harbor|nights|nights-with-a-cat|niji-iro-tohgarashi|nijinski-lange-brule|nina-du-royaume-aux-etoiles|nine-peaks|ningyo|no-guns-life|no-longer-allowed-in-another-world|no-longer-heroine|no-longer-rangers|nobles-paysans|nodame-cantabile|noise-nihei-tsutomu|nonamour|nonnonba|noragami|noragami-histoires-errantes|nos-choeurs-evanescents|nos-coeurs-figes|nos-mots-comme-des-bulles|nos-precieuses-confidences|nos-premiers-pas|nos-temps-contraires-je-ne-te-laisserai-pas-mourir|nos-yeux-fermes|notre-ete-ephemere|nouvelles-extraordinaires-dedgar-allan-poe|nova|nues-exorcist|number|number-5|nura-le-seigneur-des-yokai|nyaight-of-the-living-cat|nyanpire-the-gothic-world-of-nyanpire|obara-chroniques-des-abysses|ocean-rush|of-machines-and-beasts|ogrest|oh-roh|oken-combats-et-reveries-dun-poete-taiwanais|old-boy|old-fashion-cupcake-with-cappuccino|old-knight-bard-loen|olympia-kyklos|omega-alien-megalo-sous-controle|omniscient-readers-viewpoint|on-la-fait|on-the-frontier|one-half-of-a-married-couple|one-piece|one-piece-ace|one-piece-episode-a|one-piece-party|one-punch-man|one-punch-man-le-guide-officiel|oneira|onimbo|opus|orage|orange|orient-samurai-quest|osamu-tezuka-biographie|oshi-no-ko|otaku-otaku|otome-game-tous-les-chemins-menent-a-la-damnation|our-colorful-days|our-green-birdcage|our-little-secrets|our-summer-holiday|out|overgeared|pact|palepoli|panda-detective-agency|pandemonium|pandora-hearts|panorama-de-lenfer|panpan-panda-une-vie-en-douceur|papa-est-une-licorne|papillon|paradise-kiss|paradise-lost|paradise-residence|paraiso-maruo-suehiro|parasite|parasite-edition-originale|parasite-reversi|parasites-amoureux|pari-amoureux|peach-boy-riverside|peleliu|pen-dragon|pere-et-fille|pere-fouettard-corporation|perfect-world|petit-eva-evangelionschool|petite-foret|petites-mesaventures-amoureuses|phantom-busters|phantom-seer|phenix-loiseau-de-feu|piece|pil|pilote-sacrifie|ping-pong|pink-diary|piravit-le-dernier-fantome|pitch-black-ten|planetes-edition-deluxe|please-love-me|pline|plus-jeune-que-moi|plus-question-de-fuir|pluuto|pochi-kuro|poison-city|poissons-en-eaux-troubles|pokemon-la-grande-aventure-or-et-argent|pokemon-la-grande-aventure-rouge-bleu-et-jaune|pokemon-la-grande-aventure-rouge-feu-vert-feuille-et-emeraude|pokemon-la-grande-aventure-rubis-et-saphir|poor-little-mina|pourquoi-attendre|pppppp|priest-edition-double|primal-gods-in-ancient-times|princess-jellyfish|princesse-mononoke|princesse-resurrection|princesse-sakura|printemps-tempete|prisonnier-riku|private-secretary|professeur-layton-et-letrange-enquete|promenons-nous-dans-lespace|promesses-en-rose|promise-cinderella|prophecy|psycho-bank|psycho-pass-inspecteur-akane-tsunemori|psycho-pass-inspecteur-shinya-kogami|psycho-pass-saison-2|psychologie-des-foules|psyren|ptsd-radio|publishing-love|pumpkin-scissors|pure-blood-boyfriend|pxp|q-mysteries|quand-la-nuit-tombe|quand-sonne-la-tempete|quartier-lointain|quatre-freres-pour-moi|que-sa-volonte-soit-faite|queen-emeraldas|queens-quality|qui-suis-je-pour-taimer|racaille-blues|racaille-de-bibliotheque|ragna-crimson|rainbow|rainbow-days|raison-et-sentiments|random-walk|rascal-does-not-dream-of-bunny-girl-senpai|rascal-does-not-dream-of-little-devil-kohai|rasetsu-primal-hunt|rash|rave|real-girl|reaper-of-the-drifting-moon|reborn-mon-prof-le-tueur|rebuild-the-world|record-of-grancrest-war|red-dragon|red-eyes-sword-akame-ga-kill|red-eyes-sword-akame-ga-kill-zero|redflower|reflection|reign-of-the-seven-spellblades|reimp|reine-degypte|reki-yomi|release-that-witch|remede-imperial-letrange-medecin-de-la-cour|remember-me-la-magie-de-lamour|remina-la-planete-de-lenfer|rendez-vous-au-crepuscule|renjoh-desperado|rere-hello|return-of-the-sss-class-ranker|return-to-player|returned-by-the-king|rewriting-my-dark-past|rg-veda|rick-and-morty-presentent|ring-eyes|rinne|ripper|river-end-cafe|road-to-laugh-tale|rock-lee-les-peripeties-dun-ninja-en-herbe|rokka-melt-mes-adorables-hommes-des-neiges|rokudo-tosoki-le-tournoi-des-six-royaumes|romance-pheromonale|romantic-killer|romantic-memories|romantic-obsession|rose-hip-zero|rose-wolf|rosen-blood|roxana|rozen-maiden|rude-boy|run-to-heaven|running-girl-ma-course-vers-les-paralympiques|ruridragon|sa-majeste-la-sorciere|sad-girl|sailor-moon-eternal-edition|saint-seiya-dark-wing|saint-seiya-edition-deluxe|saint-seiya-next-dimension-le-mythe-dhades|saint-seiya-saintia-sho|saint-seiya-the-lost-canvas-chronicles|saint-seiya-the-lost-canvas-la-legende-dhades|saiyuki-lepopee-du-singe-de-pierre|sakamoto-days|sakura-saku|samidare-lucifer-and-the-biscuit-hammer|samourai-usagi|samurai-8-la-legende-de-hachimaru|samurai-comeback|samurai-deeper-kyo|samurai-deeper-kyo-star-edition|sanctuary|sand-land|sanda|sans-aller-a-lecole-je-me-suis-fait-des-amis|sans-aller-a-lecole-je-suis-devenu-mangaka|sans-experience|sans-meme-nous-dire-au-revoir|sans-preambule|sarutobi|satan-666|saturn-return|sawako|say-i-love-you|say-thank-you|sayonara-miniskirt|sayonara-monsieur-desespoir|scar-and-romance|scarlet-fan-a-horror-love-romance|scarlet-soul|school-judgment|school-live|schwarz-ragnarok|secret-bodyguard|secret-desire-stories|secret-feelings|secret-girl|secret-innocent-world|secret-reverse|secret-service-maison-de-ayakashi|secrets-of-magical-stones|seed-of-love|seiho-mens-school|seki-mon-voisin-de-classe|sengoku-chronique-dune-ere-guerriere|sensor|seraph-of-the-end|seraphim|serena|serpent-rouge|servamp|seton|seule-la-mort-attend-la-vilaine|seven-deadly-sins|seven-deadly-sins-original-sin|seven-deadly-sins-seven-days|seven-deadly-sins-seven-wishes|seven-shakespeares|seven-short-stories|seventeen-again|shadows-house|shaman-king-0|shaman-king-flowers|shaman-king-red-crimson|shaman-king-star-edition|shaman-king-the-super-star|shangri-la-frontier|share|she-is-beautiful|shelter-of-love|sherlock|shibatarian|shiita-et-la-foret-des-minuscules|shikabana-fleur-de-cadavre|shikimori-nest-pas-juste-mignonne|shinkirari-derriere-le-rideau-la-liberte|shinobi-gataki|shinobi-life|shinobi-quartet|shinotori-les-ailes-de-la-mort|shiokaze-to-ryuu-no-sumika|shirayuki-aux-cheveux-rouges|shirley-la-femme-de-lelu|shoki-no-sata-day-night|shooting-star-lens|short-love-stories|short-program|shugo-chara|shuriken-pleats|shut-hell|shy|si-je-suis-la-vilaine-autant-mater-le-boss-final|sidooh|sign-of-love|signal-100|silence|silent-witch-les-secrets-de-la-sorciere-silencieuse|silver-spoon-la-cuillere-dargent|silver-wolf-blood-bone|sing-yesterday-for-me|sinners|six-half|sixteen-life|sk8rs|skeleton-double|sket-dance-le-club-des-anges-gardiens|skilledfast|skip-loafer|slam-dunk-star-edition|sleeping-dead|smokin-parade|snow-white-alice|snowball-earth|so-im-a-spider-so-what|sois-ma-muse|solanin|soldats-de-sable|solitude-dune-guerriere-errante|solo-leveling|solo-leveling-ragnarok|solo-max-level-newbie|soloist-in-a-cage|somnia|songe-dune-nuit-ambree|sora-log|sorciere-dun-autre-monde|sorcieres|sos-love|soul-eater|soul-eater-not|soul-gadget-radiant|soul-guardians|soul-keeper|soul-land|sounds-of-life|sous-le-ciel-de-tokyo|sous-un-rayon-de-soleil|souvenirs-de-demain|space-brothers|space-punch|space-travelers|spe-ope|spicy-pink|spirale|spirits-seekers|spiritual-princess|spyxfamily|spyxfamily-eyes-only|stand-by-me-love-letter|stand-up|standard-of-reincarnation|star-embracing-swordmaster|stay-away|stellar-witch-lips|stop-hibari-kun|stranger-case|stray-cat-and-wolf|stray-cat-sky-lemon|stray-dog|stray-love-hearts|strobe-edge|stronger-than-me|studio-cabana|subaru-danse-vers-les-etoiles|sugar-soldier|suicide-girl|suicide-island|sukedachi-09|summer-ghost|summer-of-lave|sunny|super-cub|super-darling|survivant-saito-takao|survivre-a-ses-parents-toxiques|sweet-konkrete|sweetness-lightning|swimming-ace|switch-girl|switch-love|sword-of-the-demon-hunter|swordmasters-youngest-son|taitei-no-ken-lepee-de-lempereur|talento-seven|tales-of-berseria|talli-fille-de-la-lune|tank-chair|tant-que-nous-serons-ensemble|tatari|te-dire-merci|team-phoenix|telle-que-tu-es|tengu-hunter-brothers|tenjin|tenkai-knights-les-chevaliers-tenkai|tensai-family-company|terra-formars|terrarium|tesla-note|the-alexis-empire-chronicle|the-arms-peddler|the-beginning-after-the-end|the-bugle-call|the-chilling-dead|the-commonbread|the-dangers-in-my-heart|the-day-of-revolution|the-demon-prince-momochi|the-devil-of-the-gods|the-dragons-of-wares|the-earl-and-the-fairy|the-elusive-samurai|the-empire-of-corpses|the-executioner|the-fable|the-fable-the-second-contact|the-far-east-incident|the-gentlemens-alliance-cross|the-girl-and-the-geek|the-god-of-high-school|the-greatest-estate-developer|the-heroic-legend-of-arslan|the-isolated-zone|the-king-of-fighters-a-new-beginning|the-kingdoms-of-ruin|the-lapins-cretins-luminarys-quest|the-legend-of-the-northern-blade|the-legend-of-zelda-majoras-mask-a-link-to-the-past|the-legend-of-zelda-oracles-of-seasons-oracles-of-ages|the-legend-of-zelda-the-minish-cap-phantom-of-hourglass|the-legend-of-zelda-twilight-princess|the-new-gate|the-outsider|the-promised-neverland|the-promised-neverland-gag-manga|the-regressed-son-of-a-duke-is-an-assassin|the-remarried-empress|the-ride-on-king|the-rising-of-the-shield-hero|the-saint-whose-engagement-was-broken|the-song-about-green|the-sound-of-my-soul|the-swordsman|the-ultimate-of-all-ages|the-undertakers-fossoyeurs-de-revenants|the-vampire-and-the-rose|the-witch-and-the-beast|the-world-of-summoning|the-worlds-best-boyfriend|the-worlds-fastest-level-up|the-worlds-finest-assassin|the-yakuzas-guide-to-babysitting|theogonia|thermae-romae|this-is-not-love-thank-you|this-teacher-is-mine|though-i-am-an-inept-villainess|threat-zone|thunder-3|tie-break|time-killers|time-paradox-ghost-writer|time-shadows|timebomb-teacher|timeless-romance|tinta-run|to-a-new-you|to-end-this-love-game|to-the-abandoned-sacred-beasts|toahs-ark-le-livre-des-anima|todag|todays-burger|togen-anki-la-legende-du-sang-maudit|toi-et-moi-jamais|toi-ma-belle-etoile|toilet-bound-hanako-kun|tokage|tokko-zero|tokyo-alien-bros|tokyo-aliens|tokyo-amour-et-libertes|tokyo-blues|tokyo-cannabis|tokyo-ces-jours-ci|tokyo-ghoul-jack|tokyo-ghoul-roman|tokyo-ghoulre-roman|tokyo-revengers|tokyo-revengers-baji-keisuke-kara-no-tegami|tokyo-revengers-booklet|tokyo-revengers-letter-from-keisuke-baji|tokyo-shinobi-squad|tomb-raider-king|tombes|tomino-la-maudite|ton-visage-au-clair-de-lune|tonikaku-kawaii|too-bad-im-in-love|too-close-to-me|tora-ookami|toriko|toriko-autres-histoires-savoureuses|tout-a-fait-mon-genre|toutes-folles-de-pantsu|toutes-les-raisons-de-saimer|toutes-nos-condoleances|tower-dungeon|tower-of-god|toys-of-war|trait-pour-trait-dessine-et-tais-toi|transparente|trash-of-the-counts-family|trefle|treize-nuits-de-vengeance|trill-on-eden|trinity-blood|trois-yakuzas-pour-une-otaku|trouble-is-my-business|tsubaken|tsubasa-reservoir-chronicle|tsubasa-world-chronicle|tsukasa-hojo-histoires-courtes|tsuru-princesse-des-mers|tu-seras-un-saumon-mon-fils|tuer-la-bete|twelve-demon-kings|twin-star-exorcists|two-f-aced-tamon|uchikomi-lesprit-du-judo|uchujin-mumu|ufo-robot-goldorak-edition-black-box|ufo-robot-goldorak-one-shot|ugly-princess|ultra-maniac|ultraman|ultramarine-magmell|un-amour-accidentel|un-amour-de-bento|un-amour-de-genie|un-amour-horrifique|un-amour-rouge-tomate|un-baiser-a-la-vanille|un-delicieux-scandale|un-dragon-dans-ma-cuisine|un-ete-vers-linconnu-avec-toi|un-je-taime-par-jour|un-pere-a-aimer|un-petit-ami-trop-parfait|un-petit-coin-de-bonheur|un-pigeon-a-paris|un-pont-entre-les-etoiles|un-shiba-en-plus|un-simple-monde|un-zoo-en-hiver|undead-girl-murder-farce|undead-unluck|undead-unluck-digital-colored|undercurrent|underwater-le-village-immerge|une-autre-moi|une-breve-histoire-du-robo-sapiens|une-collision-accidentelle-sur-le-chemin-de-lecole-peut-elle-donner-lieu-a-un-baiser|une-fille-atypique|une-lueur-despoir|une-nuit-avec-lempereur|une-rose-seule|une-sacree-mamie|une-si-belle-couleur|une-terrible-meprise|une-touche-de-bleu|une-vie-au-zoo|une-vie-chinoise|une-vie-dans-les-marges|unis-en-secret|urashiman-le-flic-du-futur|urbance|urusei-yatsura-lamu|ushijima-lusurier-de-lombre|v-les-visiteurs|vagabond|vairocana|valkyrie-apocalypse|valkyrie-apocalypse-la-legende-de-lu-bu|valkyrie-apocalypse-laffaire-jack-leventreur|vampire-knight|vampire-knight-memoires|vampire-la-mascarade|vanupied|vavam-vampire|veil|vers-louest|versailles-of-the-dead|versus|versus-memory|vertical|vie-de-mizuki|vies-densemble-au-dela-des-mots|vigilante-my-hero-academia-illegals|villa-cosmos|villain-to-kill|villainess-level-99|villains-are-destined-to-die|vinland-saga|violence-peace|virgin-dog-revolution|vision-damour|vitamine|voyage-au-bout-de-lete|voyage-au-centre-de-la-terre|vs-earth|waiting-for-spring|wakfu-la-grande-vague|wakusei-closet|walkin-butterfly|walking-cat|waltz-osuga-megumi|wandance|wandering-souls|we-must-never-fall-in-love|weak-hero|welcome-back-alice|welcome-to-the-ballroom|wendy-la-fleuriste|were-not-dating|whats-wrong-with-your-online-life|whispering-les-voix-du-silence|who-made-me-a-princess|wild-police-story|wind-breaker|wind-fighters|winged-mermaids|wistoria-wand-and-sword|witch-watch|witchcraft-works|witches-war|wombs|wombs-cradle|wonderland|woodstock|world-trigger|world-war-demons|xblade|xblade-cross|xiao-ou|xxxholic|xxxholic-rei|yakuza-reincarnation|yan|yasha|yawara|yellow|yellow-r|yokai-manga-histoires-de-fantomes-japonais|yokai-war-guardians|yomi-no-tsugai|yomotsu-hegui-shisha-no-kuni-no-kajitsu|yon|yona-princesse-de-laube|you-are-so-cute|you-my-baby|young-black-jack|young-gto|your-name|your-name-another-side-earthbound|youre-my-soulmate|youve-gotta-love-song|yozakura-quartet|yu-gi-oh|yu-gi-oh-5ds|yu-yu-hakusho|yu-yu-hakusho-star-edition|yuan-zun|yukito|zelphy|zero-pour-leternite|zig-la-terreur-est-inacceptable|zombie-cherry|zombie-powder|zone-fantome|zozo-zombie",
    empty: "ms-azorafly-i-am-the-precious-daughter-of-the-greatest-villain-in-th|ms-azorafly-i-reincarnated-as-a-villainess-but-why-did-i-become-a-ca|ms-azorafly-my-childhood-friend-is-a-great-mage-and-its-driving-me-c|ms-azorafly-the-most-powerful-characters-in-the-world-are-obsessed-w|ms-azorafly-the-reincarnated-snow-white-doesnt-want-to-eat-the-poiso|ms-azorafly-the-symbiotic-relationship-between-the-rabbit-and-the-bl|ms-azorafly-what-kind-of-divorce-is-this-when-were-not-even-married-|ms-azorafly-when-i-quit-being-a-wicked-mother-in-law-everyone-became|ms-divascans-i-il-quit-being-my-husband-s-ghostwriter-and-take-my-lif|ms-enhijala-primitive-man-kim-dong-woo|ms-kaynscans-the-strongest-exiled-barrier-master-wants-to-travel-leis|ms-magustoon-aladdin-twisted-story|ms-magustoon-another-typical-fantasy-romance|ms-magustoon-don-t-pay-attention-to-the-villainess|ms-magustoon-how-to-survive-as-a-villain-on-the-verge-of-death|ms-magustoon-marked-by-the-male-lead-even-as-the-villainess|ms-magustoon-the-collector-s-cage|ms-magustoon-the-monster-princess-s-courtship|ms-magustoon-the-prince-meant-for-you|ms-magustoon-the-seventh-marriage-awaits|ms-magustoon-what-kind-of-rice-cake-is-this|ms-magustoon-what-was-meant-to-be-a-contract-marriage-turned-into-the|ms-nyxscans-endless-summer|ms-nyxscans-to-you-who-killed-me-let-s-dance-the-final-waltz-with-th|ms-valirscans-i-tried-to-twist-the-original-story-but-ended-up-seducin|ms-valirscans-the-revenge-of-the-abandoned-daughter-of-a-prestigious-m|ms-valirscans-the-unfortunate-aristocratic-lady-turns-back-time-and-ri",
  };
  // SNAPSHOT-END
  const SNAPSHOT_BLOCKED = new Set(SNAPSHOT.blocked.split("|").filter(Boolean));
  const SNAPSHOT_KNOWN = new Set(SNAPSHOT.known.split("|").filter(Boolean));
  const SNAPSHOT_EMPTY = new Set(SNAPSHOT.empty.split("|").filter(Boolean));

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

  function pace() {
    const wait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
    lastRequestAt = Date.now() + Math.max(0, wait);
    return wait > 0 ? sleep(wait) : Promise.resolve();
  }

  async function fetchJSON(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${SITE} requires the fetchv2 bridge.`);
    const cached = getCache.get(url);
    if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.value;

    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1000 * (attempt - 1));
      await pace();
      let response = null;
      try {
        response = await globalThis.fetchv2(url, { ...API_HEADERS }, "GET", null, {
          followRedirects: true,
          maxBytesHint: options.maxBytesHint || 4 * 1024 * 1024,
          responseClass: "json",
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
      if (/^\s*</.test(body) || /cf-challenge|challenge-platform|cf-turnstile|Just a moment/i.test(body.slice(0, 4000))) {
        throw new Error(`${SITE} returned a bot-check or HTML page instead of data.`);
      }
      let value;
      try {
        value = JSON.parse(body);
      } catch (_) {
        lastError = new Error(`${SITE} returned invalid JSON.`);
        continue;
      }
      if (value && typeof value === "object" && !Array.isArray(value) && value.error === true) {
        throw new Error(`${SITE} reported an error: ${stripHTML(value.message || "unavailable")}.`);
      }
      if (getCache.size >= 24) getCache.delete(getCache.keys().next().value);
      getCache.set(url, { at: Date.now(), value });
      return value;
    }
    throw lastError || new Error(`${SITE} request failed.`);
  }

  // Strict RFC 3986 percent-encoding for one path segment or query value.
  function enc(value) {
    return encodeURIComponent(String(value)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  const SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/;
  const CHAPTER_SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,191}$/;

  function slugOfURL(href) {
    return decodeURIComponent(String(href).slice(`${BASE_URL}/manga/`.length));
  }

  function seriesURL(slug) {
    return `${BASE_URL}/manga/${enc(slug)}`;
  }

  function parseSeriesID(value) {
    const input = String(value || "").trim();
    const match = input.match(/^(?:https:\/\/(?:www\.)?dreamscan\.cc)?\/manga\/([^/?#]+)\/?(?:[?#].*)?$/i);
    if (match) {
      let slug = "";
      try { slug = decodeURIComponent(match[1]); } catch (_) { slug = ""; }
      if (SLUG_PATTERN.test(slug)) return slug;
    }
    throw new Error(`Invalid ${SITE} series identifier.`);
  }

  function chapterURL(chapterSlug, slug) {
    return `${BASE_URL}/read/${enc(chapterSlug)}?manga=${enc(slug)}`;
  }

  function parseChapterID(value) {
    const input = String(value || "").trim();
    const match = input.match(/^(?:https:\/\/(?:www\.)?dreamscan\.cc)?\/read\/([^/?#]+)\?manga=([^&#]+)$/i);
    if (match) {
      let chapterSlug = "";
      let slug = "";
      try {
        chapterSlug = decodeURIComponent(match[1]);
        slug = decodeURIComponent(match[2]);
      } catch (_) { /* rejected below */ }
      if (CHAPTER_SLUG_PATTERN.test(chapterSlug) && SLUG_PATTERN.test(slug)) return { chapterSlug, slug };
    }
    throw new Error(`Invalid ${SITE} chapter identifier.`);
  }

  function coverURL(value) {
    const input = String(value || "").trim();
    if (/^\/covers\/[A-Za-z0-9._~%-]+$/.test(input)) return `${BASE_URL}${input}`;
    if (/^https:\/\/dreamscan\.cc\/covers\/[A-Za-z0-9._~%-]+$/.test(input)) return input;
    return "";
  }

  // --- content gate ---------------------------------------------------------
  // Adult / sexualised titles are excluded everywhere (search, feeds, details,
  // chapters, images). The site flags them with a boolean isNsfw. The flag on
  // listing and search rows is derived from genres that those rows mostly lack
  // (a "Mature" title can show isNsfw:false there), so the flag on the title
  // record is what counts. A title is shown only when its record has readable
  // genres, isNsfw === false, no adult/mature/ecchi/harem genre and a clean
  // title, and it is not a comic album. Anything unreadable is refused.
  // Listings use the reviewed snapshot (SNAPSHOT above), at most LOOKUP_BUDGET
  // live record lookups per call for unknown titles (the rest stay hidden), and
  // details, chapters and images always re-check the live record.
  const BLOCKED_GENRE_PATTERN = /adult|adulte|mature|smut|ecchi|hentai|erotic|erotique|porn|r-?18|18\+|nsfw|yaoi|yuri|boys.?love|girls.?love|lemon|loli|shota|harem|sexual|sexuel|doujin|gore|sh[oō]u?jo[\s-]*ai|sh[oō]u?nen[\s-]*ai|\bgl\b|\bbl\b/i;
  const BLOCKED_TITLE_PATTERN = /\b(?:hentai|sex|sexy|sexe|porn|porno|erotic|erotique|nude|nudes|lewd|futanari|incest|nsfw|xxx|orgy|fetish|bdsm)\b|pervers|ecchi|harem|harlequin|bedroom|\bbed\b|chambre a coucher|\b(?:18|19)\s*(?:\+|plus)/i;
  // Synopsis words that mark ecchi / harem / 18+ series even when no genre says so.
  const BLOCKED_SYNOPSIS_PATTERN = /\bharlequin\b|\bharem\b|\becchi\b|\b(?:18|19)\s*\+|\badults? only\b|\bhentai\b/i;

  function normalized(value) {
    return stripHTML(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  }

  function titleBlocked(title, slug) {
    return BLOCKED_TITLE_PATTERN.test(normalized(title)) || BLOCKED_TITLE_PATTERN.test(normalized(String(slug).replace(/-/g, " ")));
  }

  function genresBlocked(genres) {
    return Array.isArray(genres) ? genres.find((genre) => BLOCKED_GENRE_PATTERN.test(normalized(genre))) : undefined;
  }

  function typeAllowed(item) {
    if (item.isComic === true || item.isFrancoBelge === true) return false;
    const type = String(item.type || item.format || "").toLowerCase();
    return type === "manga" || type === "webtoon" || type === "manhwa" || type === "manhua";
  }

  // Publisher album editions (bdplus.cc tomes) are served through a proxy
  // route the site cannot read (HTTP 403), and they are comics, not manga.
  function isAlbumSource(item) {
    if (Array.isArray(item.chapters) && item.chapters.some((row) => row && (row.remoteTome || row.remoteFolder))) return true;
    return /bdplus/i.test(String(item.remoteCover || "")) || Boolean(item.editor);
  }

  // Verdict for a full series record (details endpoint or search row).
  function verdictFor(item, slug) {
    if (!item || typeof item !== "object") return { ok: false, reason: "its record could not be read" };
    if (typeof item.isNsfw !== "boolean") return { ok: false, reason: "its adult flag could not be read" };
    if (item.isNsfw || item.nsfw || item.isAdult || item.adult) return { ok: false, reason: "it is flagged adult" };
    if (!Array.isArray(item.genres) || !item.genres.some((genre) => stripHTML(genre))) {
      return { ok: false, reason: "its genres could not be read" };
    }
    if (SNAPSHOT_BLOCKED.has(slug)) return { ok: false, reason: "it is on the reviewed adult-title list" };
    if (!typeAllowed(item) || isAlbumSource(item)) return { ok: false, reason: "it is a comic album outside this module's scope" };
    const hit = genresBlocked(item.genres);
    if (hit) return { ok: false, reason: `it is tagged "${hit}"` };
    if (titleBlocked(item.title, slug)) return { ok: false, reason: "its title is sexual" };
    if (/harlequin/i.test([item.editor, item.publisher, item.partnerName, item.author, item.translationTeam && item.translationTeam.name].filter(Boolean).join(" "))) {
      return { ok: false, reason: "it is a Harlequin romance adaptation" };
    }
    if (BLOCKED_SYNOPSIS_PATTERN.test(normalized(item.synopsis || ""))) return { ok: false, reason: "its synopsis marks it as ecchi/harem/18+" };
    return { ok: true, reason: "" };
  }

  function refuse(verdict) {
    return new Error(`${SITE} title is not available in this module (adult/mature content is excluded: ${verdict.reason}).`);
  }

  function rememberVerdict(slug, verdict) {
    if (verdicts.size >= 3000) verdicts.delete(verdicts.keys().next().value);
    verdicts.set(slug, { at: Date.now(), verdict });
  }

  function cachedVerdict(slug) {
    const entry = verdicts.get(slug);
    return entry && Date.now() - entry.at < VERDICT_TTL ? entry.verdict : null;
  }

  async function loadSeries(slug) {
    const data = await fetchJSON(`${BASE_URL}/api/manga/${enc(slug)}`, { maxBytesHint: 8 * 1024 * 1024 });
    if (!data || typeof data !== "object" || Array.isArray(data) || !Array.isArray(data.chapters) && typeof data.title !== "string") {
      throw new Error(`${SITE} title data could not be read.`);
    }
    if (String(data.slug || "").toLowerCase() !== slug.toLowerCase()) {
      throw new Error(`${SITE} title data does not match the requested title.`);
    }
    const verdict = verdictFor(data, slug);
    if (verdict.ok && !chaptersFrom(data.chapters, slug).length) {
      // Cached for listings only: no readable chapter means nothing to show.
      rememberVerdict(slug, { ok: false, reason: "it has no free chapters" });
    } else {
      rememberVerdict(slug, verdict);
    }
    return { data, verdict };
  }

  // Listing gate: snapshot first, then at most `budget` live lookups.
  async function gateCards(cards, budget = { left: LOOKUP_BUDGET }) {
    const kept = [];
    for (const card of cards) {
      const slug = slugOfURL(card.href);
      if (SNAPSHOT_BLOCKED.has(slug) || SNAPSHOT_EMPTY.has(slug)) continue;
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
        const { verdict } = await loadSeries(slug);
        const final = cachedVerdict(slug);
        if (verdict.ok && final && final.ok) kept.push(card);
      } catch (_) { /* unreadable: hidden */ }
    }
    return kept;
  }

  // --- cards -------------------------------------------------------------------
  function cardFrom(item, requireFlag) {
    if (!item || typeof item !== "object") return null;
    const slug = String(item.slug || "");
    if (!SLUG_PATTERN.test(slug)) return null;
    const title = stripHTML(item.title || "");
    if (!title) return null;
    if (item.isNsfw === true || item.nsfw || item.isAdult || item.adult) return null;
    if (requireFlag && item.isNsfw !== false) return null;
    if (SNAPSHOT_BLOCKED.has(slug) || titleBlocked(title, slug)) return null;
    if (!typeAllowed(item)) return null;
    if (genresBlocked(item.genres)) return null;
    const href = seriesURL(slug);
    return { id: href, href, title, image: coverURL(item.cover) };
  }

  function uniqueCards(cards) {
    const seen = new Set();
    return cards.filter((card) => card && !seen.has(card.href) && seen.add(card.href));
  }

  const FEEDS = {
    popular: { category: "manga", sort: "popular", title: "Populaires" },
    latest: { category: "manga", sort: "latest", title: "Derniers ajouts" },
    webtoons: { category: "webtoon", sort: "popular", title: "Webtoons" },
  };

  async function feedPage(feedID, page, limit = 0, budget) {
    const feed = FEEDS[feedID] || FEEDS.popular;
    const current = Math.max(1, Number(page) || 1);
    // nsfw=1 makes the site include its flagged titles and mark them isNsfw:true,
    // so every flagged card is positively identified and dropped.
    const data = await fetchJSON(`${BASE_URL}/api/catalog?page=${current}&category=${feed.category}&sort=${feed.sort}&nsfw=1`);
    if (!data || !Array.isArray(data.items)) throw new Error(`${SITE} listing did not contain items.`);
    if (!data.items.length && current <= 1) throw new Error(`${SITE} listing returned no titles.`);
    const cards = uniqueCards(data.items.map((item) => cardFrom(item, false))).slice(0, limit || undefined);
    return { items: await gateCards(cards, budget), hasMore: Boolean(data.hasNext) && data.items.length > 0 };
  }

  async function searchResults(query, page = 1) {
    const current = Math.max(1, Number(page) || 1);
    const key = String(query || "");
    if (key.startsWith("__feed:")) return feedPage(key.slice(7).toLowerCase(), current);
    const text = key.trim().slice(0, 200);
    if (!text || current > 1) return { items: [], hasMore: false };
    const data = await fetchJSON(`${BASE_URL}/api/search?q=${enc(text)}`);
    if (!Array.isArray(data)) throw new Error(`${SITE} search did not return a list.`);
    return { items: await gateCards(uniqueCards(data.map((item) => cardFrom(item, true)))), hasMore: false };
  }

  function statusLabel(value) {
    const text = stripHTML(value || "");
    return text || "Inconnu";
  }

  async function extractDetails(id) {
    const slug = parseSeriesID(id);
    const { data, verdict } = await loadSeries(slug);
    if (!verdict.ok) throw refuse(verdict);
    const title = stripHTML(data.title || "");
    if (!title) throw new Error(`${SITE} details did not contain a title.`);
    const author = stripHTML(data.author || "");
    return {
      id: seriesURL(slug),
      href: seriesURL(slug),
      url: seriesURL(slug),
      title,
      description: stripHTML(data.synopsis || ""),
      image: coverURL(data.cover),
      authors: author ? [author] : [],
      author,
      genres: (Array.isArray(data.genres) ? data.genres : []).map((genre) => stripHTML(genre)).filter(Boolean),
      status: statusLabel(data.status),
      type: String(data.type || "Manga").toLowerCase(),
      year: data.year ? String(data.year) : "",
    };
  }

  function chapterNumber(row) {
    const match = `${row.num || ""} ${row.title || ""}`.match(/(?:chapitre|chapter|ch\.?|cap[ií]tulo|#)\s*([0-9]+(?:[.,][0-9]+)?)/i)
      || String(row.num || "").match(/([0-9]+(?:[.,][0-9]+)?)/);
    return match ? Number.parseFloat(match[1].replace(",", ".")) : null;
  }

  function isLocked(row) {
    return Boolean(row && (row.locked || row.isLocked || row.premium || row.isPremium || row.paid || row.isPaid || row.earlyAccess));
  }

  function chaptersFrom(rows, slug) {
    const seen = new Set();
    const items = [];
    const languages = new Set((rows || []).map((row) => String((row && row.lang) || "fr").toLowerCase()));
    for (const row of rows || []) {
      if (!row || typeof row !== "object") continue;
      const chapterSlug = String(row.slug || "");
      if (!CHAPTER_SLUG_PATTERN.test(chapterSlug) || seen.has(chapterSlug)) continue;
      if (isLocked(row)) continue; // paid / early-access chapters are never listed
      seen.add(chapterSlug);
      const id = chapterURL(chapterSlug, slug);
      const number = chapterNumber(row);
      const language = String(row.lang || "fr").toLowerCase();
      const label = stripHTML(row.title || row.num || "") || (number == null ? "Chapitre" : `Chapitre ${number}`);
      items.push({
        id,
        href: id,
        url: id,
        title: languages.size > 1 ? `${label} [${language.toUpperCase()}]` : label,
        number,
        releaseDate: null,
        language,
      });
    }
    items.sort((a, b) => (b.number ?? -1) - (a.number ?? -1));
    return items;
  }

  async function extractChapters(id) {
    const slug = parseSeriesID(id);
    const { data, verdict } = await loadSeries(slug);
    if (!verdict.ok) throw refuse(verdict);
    const chapters = chaptersFrom(data.chapters, slug);
    if (!chapters.length) throw new Error(`${SITE} returned no free chapters for this series.`);
    return chapters;
  }

  // Page images come through the site's own /proxy/scan endpoint; the two
  // MangaDex-partner titles return MangaDex@Home node URLs directly.
  function pageImageURL(value) {
    const input = String(value || "").trim();
    if (/^\/proxy\/scan\?id=[A-Za-z0-9_-]+={0,2}(?:&[a-z]{1,12}=[A-Za-z0-9._-]{0,64}){0,6}$/.test(input)) return `${BASE_URL}${input}`;
    if (/^https:\/\/[a-z0-9-]+\.mangadex\.network\/data(?:-saver)?\/[A-Za-z0-9]+\/[A-Za-z0-9._-]+$/.test(input)) return input;
    return "";
  }

  function headerValue(response, name) {
    const headers = response && response.headers;
    if (!headers) return "";
    if (typeof headers.get === "function") return String(headers.get(name) || "");
    for (const key of Object.keys(headers)) if (key.toLowerCase() === name) return String(headers[key] || "");
    return "";
  }

  // Opens the first page with a tiny ranged request: a 404/text body or a lone
  // scan-group logo (single image under 40 KB) is not a readable chapter.
  async function probeFirstPage(page, pageCount) {
    let response = null;
    for (let attempt = 1; attempt <= 2 && !response; attempt += 1) {
      await pace();
      try {
        const candidate = await globalThis.fetchv2(page.url, { ...page.headers, Range: "bytes=0-2047" }, "GET", null, {
          followRedirects: true,
          maxBytesHint: 64 * 1024,
          responseClass: "text",
        });
        const status = Number(candidate && candidate.status);
        if (RETRYABLE_STATUS.has(status) && attempt < 2) { await sleep(1000); continue; }
        response = candidate;
      } catch (error) {
        if (attempt >= 2) throw new Error(`${SITE} chapter has no readable pages (first page request failed).`);
      }
    }
    const status = Number(response && response.status);
    if (!response || (status !== 200 && status !== 206)) {
      throw new Error(`${SITE} chapter has no readable pages (first page returned HTTP ${status || "error"}).`);
    }
    const type = String(response.contentType || headerValue(response, "content-type")).toLowerCase();
    if (type && !type.startsWith("image/")) throw new Error(`${SITE} chapter has no readable pages (first page is not an image).`);
    if (!type && typeof response.body === "string" && response.body.length < 400 && /^[\x20-\x7e\s]+$/.test(response.body)) {
      throw new Error(`${SITE} chapter has no readable pages (first page is not an image).`);
    }
    if (pageCount === 1) {
      const range = headerValue(response, "content-range").match(/\/(\d+)\s*$/);
      const total = range ? Number(range[1]) : (status === 200 ? Number(headerValue(response, "content-length")) || 0 : 0);
      if (total > 0 && total < 40 * 1024) throw new Error(`${SITE} chapter has no readable pages (only a small logo image).`);
    }
  }

  async function extractImages(id) {
    const { chapterSlug, slug } = parseChapterID(id);
    // The chapter must belong to a title that passed the content gate.
    const { data: series, verdict } = await loadSeries(slug);
    if (!verdict.ok) throw refuse(verdict);
    const row = (series.chapters || []).find((chapter) => chapter && chapter.slug === chapterSlug);
    if (!row) throw new Error(`${SITE} chapter does not belong to the selected title.`);
    if (isLocked(row)) throw new Error(`${SITE} chapter is locked; it is not served.`);
    const data = await fetchJSON(`${BASE_URL}/api/read/${enc(chapterSlug)}`);
    if (!data || typeof data !== "object" || !Array.isArray(data.images)) {
      throw new Error(`${SITE} chapter is not readable (locked or unavailable).`);
    }
    if (String(data.mangaSlug || "").toLowerCase() !== slug.toLowerCase() || data.chapterSlug !== chapterSlug) {
      throw new Error(`${SITE} chapter does not belong to the selected title.`);
    }
    if (isLocked(data) || data.locked === true) throw new Error(`${SITE} chapter is locked; it is not served.`);
    const seen = new Set();
    const pages = [];
    for (const image of data.images) {
      const url = pageImageURL(image);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      const headers = { ...IMAGE_HEADERS };
      // MangaDex@Home answers a third-party Referer with a placeholder image and
      // the app's default browser User-Agent with HTTP 404: send neither.
      if (!url.startsWith(`${BASE_URL}/`)) {
        delete headers.Referer;
        headers["User-Agent"] = "SynthetiqBooks/2.5 (iOS)";
      }
      pages.push({ url, headers });
    }
    if (!pages.length) throw new Error(`${SITE} chapter returned no readable pages.`);
    await probeFirstPage(pages[0], pages.length);
    return pages;
  }

  async function discoveryHome() {
    const budget = { left: LOOKUP_BUDGET };
    const popular = await feedPage("popular", 1, 16, budget);
    const latest = await feedPage("latest", 1, 16, budget);
    const webtoons = await feedPage("webtoons", 1, 16, budget);
    return {
      sections: [
        { id: "popular", title: FEEDS.popular.title, items: popular.items },
        { id: "latest", title: FEEDS.latest.title, items: latest.items },
        { id: "webtoons", title: FEEDS.webtoons.title, items: webtoons.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const key = String(feedID || "").toLowerCase();
    return feedPage(FEEDS[key] ? key : "popular", page);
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
