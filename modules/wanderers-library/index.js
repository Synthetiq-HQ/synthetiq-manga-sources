"use strict";

(() => {
  const SITE = "https://wanderers-library.wikidot.com";
  const CROM_ENDPOINT = "https://api.crom.avn.sh/graphql";
  const CROM_SITE = "http://wanderers-library.wikidot.com";
  const NAME = "The Wanderers' Library";
  const SITE_HOSTS = new Set(["wanderers-library.wikidot.com", "api.crom.avn.sh"]);
  const LICENSE_LINE = "The Wanderers' Library (wanderers-library.wikidot.com). Content is available under the Creative Commons Attribution-ShareAlike 3.0 license (CC BY-SA 3.0); authors are credited on each page.";
  const MAX_TEXT_BYTES = 2 * 1024 * 1024;
  const PAGE_SIZE = 30;
  const MAX_CACHED_RESPONSES = 24;
  const REQUEST_INTERVAL_MS = 1100;
  const MAX_ATTEMPTS = 3;
  const MAX_LIVE_CHECKS = 5;
  const HOME_LIVE_CHECKS = 3;
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  // Only story pages are listed or read. Hubs, admin, theme, template and gallery pages are never offered.
  const READABLE_TAGS = new Set(["entry"]);
  // Fail closed: any page carrying one of these tags is never listed, described or read.
  const BLOCKED_TAGS = new Set([
    "_adult", "adult", "sexual", "sex", "nsfw", "explicit", "erotic", "erotica", "porn", "pornographic",
    "mature", "r-18", "r18", "18+", "rape", "sexual-content", "hentai", "smut", "lewd", "hub", "admin", "template", "component", "theme",
  ]);
  // The wiki has no adult tag and allows "thematically purposeful" sexual content, so tags alone are not enough:
  // every page is also scanned. EXPLICIT words hide a page at once, MILD words hide it when they add up.
  const EXPLICIT = /\b(?:fuck\w*|cocks?|pussy|pussies|cum|cumming|cums|orgasm\w*|masturbat\w*|erections?|penis(?:es)?|vagina\w*|clit|clitoris|genitals?|genitalia|nipples?|semen|blowjobs?|handjobs?|erotic\w*|porn\w*|incest\w*|rape|raped|rapes|rapist|rapists|raping|molest\w*|dildo\w*|bdsm|fetish\w*|slut\w*|whores?|whoremonger\w*|brothels?|cunt\w*|testicles?|scrotum|anus|buttocks|boobs?|tits|titties|foreplay|fornicat\w*|intercourse|lovemaking|(?:made|make|making) love|prostitut\w*|concubin\w*|nude|nudes|nudity|naked|nakedness)\b/i;
  const MILD_WORDS = "sex|sexes|sexual\\w*|sexy|sensual\\w*|breasts?|bosom|lust\\w*|seduc\\w*|aroused|arousal|moan(?:ed|ing|s)?|undress\\w*|groin|caress\\w*|lewd|thighs?|virginity|kissed|kissing";
  const MILD_ALL = new RegExp(`\\b(?:${MILD_WORDS})\\b`, "gi");
  const MILD_ANY = new RegExp(`\\b(?:${MILD_WORDS})\\b`, "i");
  const MILD_LIMIT = 4;
  // Collapsible blocks that only hold navigation (translations, more from the author) are dropped by their label.
  const NAV_LABEL = /^(?:[+\u2021\-\s]*)(?:translations?|more\s+(?:from|by)\b.*|other\s+works|(?:the\s+)?author(?:'s)?\s+(?:works|page)|works\s+by\b.*)$/i;
  const DEFAULT_HEADERS = { Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8", "Accept-Language": "en-US,en;q=0.9" };
  const FEEDS = {
    popular: { title: "Top-rated Stories", sort: "RATING" },
    latest: { title: "Newest Stories", sort: "CREATED_AT" },
    verse: { title: "Top-rated Verse", sort: "RATING", tag: "verse" },
  };
  const responseCache = new Map();
  const authorCache = new Map();
  const cursorCache = new Map();
  const verdicts = new Map();
  let nextRequestAt = 0;

  // Reviewed snapshot (page text scanned 2026-12-22): pages verified clean, and pages hidden. Unknown pages are hidden except a few live checks.
  const CLEAN_IDS = new Set(("0-1,100-000-bce,4052,81st-turn-seventh-year-eighteenth-cycle-erevday," +
    "81st-turn-seventh-year-eighteenth-cycle-skalday,81st-turn-seventh-year-eighteenth-cycle-tresday," +
    "81st-turn-seventh-year-fifteenth-cycle-byrday,81st-turn-seventh-year-fifteenth-cycle-chroday," +
    "81st-turn-seventh-year-fifteenth-cycle-erevday,81st-turn-seventh-year-fifteenth-cycle-marday," +
    "81st-turn-seventh-year-fifteenth-cycle-rokday,81st-turn-seventh-year-fifteenth-cycle-rokday2," +
    "81st-turn-seventh-year-fifteenth-cycle-skalday,81st-turn-seventh-year-fifteenth-cycle-skyday," +
    "81st-turn-seventh-year-first-cycle-marday,81st-turn-seventh-year-fourteenth-cycle-byrday," +
    "81st-turn-seventh-year-fourteenth-cycle-erevday,81st-turn-seventh-year-fourteenth-cycle-skalday," +
    "81st-turn-seventh-year-fourteenth-cycle-skyday,81st-turn-seventh-year-fourteenth-cycle-tresday," +
    "81st-turn-seventh-year-nineteenth-cycle-byrday,81st-turn-seventh-year-nineteenth-cycle-erevday," +
    "81st-turn-seventh-year-nineteenth-cycle-erevday2,81st-turn-seventh-year-nineteenth-cycle-marday," +
    "81st-turn-seventh-year-nineteenth-cycle-rokday,81st-turn-seventh-year-nineteenth-cycle-rokday2," +
    "81st-turn-seventh-year-nineteenth-cycle-skalday,81st-turn-seventh-year-nineteenth-cycle-skalday2," +
    "81st-turn-seventh-year-nineteenth-cycle-tresday,81st-turn-seventh-year-seventeenth-cycle-byrday," +
    "81st-turn-seventh-year-seventeenth-cycle-chroday,81st-turn-seventh-year-seventeenth-cycle-erevday," +
    "81st-turn-seventh-year-seventeenth-cycle-marday,81st-turn-seventh-year-seventeenth-cycle-skalday," +
    "81st-turn-seventh-year-seventeenth-cycle-skyday,81st-turn-seventh-year-seventeenth-cycle-tresday," +
    "81st-turn-seventh-year-sixteenth-cycle-byrday,81st-turn-seventh-year-sixteenth-cycle-chroday," +
    "81st-turn-seventh-year-sixteenth-cycle-erevday,81st-turn-seventh-year-sixteenth-cycle-marday," +
    "81st-turn-seventh-year-sixteenth-cycle-rokday,81st-turn-seventh-year-sixteenth-cycle-skalday," +
    "81st-turn-seventh-year-spring-equinox,81st-turn-seventh-year-summer-solstice," +
    "81st-turn-seventh-year-thirteenth-cycle-chroday,81st-turn-seventh-year-thirteenth-cycle-erevday," +
    "81st-turn-seventh-year-thirteenth-cycle-marday,81st-turn-seventh-year-thirteenth-cycle-skalday," +
    "81st-turn-seventh-year-thirteenth-cycle-tresday,81st-turn-seventh-year-twentieth-cycle-byrday," +
    "81st-turn-seventh-year-twentieth-cycle-erevday,81st-turn-seventh-year-twentieth-cycle-tresday," +
    "81st-turn-seventh-year-twenty-fifth-cycle-chroday,81st-turn-seventh-year-twenty-fifth-cycle-skyday," +
    "81st-turn-seventh-year-twenty-first-cycle-byrday,81st-turn-seventh-year-twenty-first-cycle-chroday," +
    "81st-turn-seventh-year-twenty-first-cycle-erevday,81st-turn-seventh-year-twenty-first-cycle-marday," +
    "81st-turn-seventh-year-twenty-first-cycle-skalday,81st-turn-seventh-year-twenty-first-cycle-skyday," +
    "81st-turn-seventh-year-twenty-fourth-cycle-byrday," +
    "81st-turn-seventh-year-twenty-fourth-cycle-chroday," +
    "81st-turn-seventh-year-twenty-fourth-cycle-erevday," +
    "81st-turn-seventh-year-twenty-fourth-cycle-marday," +
    "81st-turn-seventh-year-twenty-fourth-cycle-skalday," +
    "81st-turn-seventh-year-twenty-fourth-cycle-skyday,81st-turn-seventh-year-twenty-second-cycle-byrday," +
    "81st-turn-seventh-year-twenty-second-cycle-chroday," +
    "81st-turn-seventh-year-twenty-second-cycle-erevday," +
    "81st-turn-seventh-year-twenty-second-cycle-skalday," +
    "81st-turn-seventh-year-twenty-second-cycle-skyday,81st-turn-seventh-year-twenty-third-cycle-chroday," +
    "81st-turn-seventh-year-twenty-third-cycle-marday,81st-turn-seventh-year-twenty-third-cycle-rokday," +
    "81st-turn-seventh-year-twenty-third-cycle-skyday,81st-turn-seventh-year-twenty-third-cycle-tresday," +
    "903-forever-and-ever,a-ball-did-this-not-me,a-banal-chat,a-beautiful-coffee-shop," +
    "a-beginners-guide-to-metaphysical-architecture,a-blizzard-winterland,a-blizzards-wake-1," +
    "a-brief-analysis-of-the-basic-methods,a-brief-history-of-stairs,a-brief-respite," +
    "a-conspiracy-of-five,a-damselflys-nymph-first-love,a-dark-story,a-dead-river-leaves-rounded-bones," +
    "a-fish-dreaming-of-fire,a-fool-s-pinings-for-a-lost-umbrella,a-frightened-mother-s-lovesong," +
    "a-girl-in-the-rain,a-gravedigger-in-the-ten-tongue-empire," +
    "a-guide-to-england-s-railway-stations-orlington,a-hand-an-eye-a-tooth," +
    "a-horse-has-divorce-of-course-of-course,a-house-of-raindrops,a-lantern-for-all-mothkind," +
    "a-little-bit-of-rounderpede,a-loaf-story,a-love-for-reading,a-love-letter," +
    "a-love-story-beyond-planes,a-moon-s-howl,a-multavian-fable,a-new-shade-of-sky,a-note-to-my-muse," +
    "a-practical-guide-to-beginner-s-magic,a-prayer-to-futility,a-regular-hexahedron,a-revised-notice," +
    "a-series-of-irksome-rectangles,a-short-written-account-of-the-various-tea-and-refreshments," +
    "a-strange-patron,a-traveler-in-time,a-visit,a-wanderers-guide-to-first-aid-in-the-library," +
    "a-wanderers-guide-to-first-aid-in-the-library-restricted-are,a-watcher-a-painter-an-unbearable-wait," +
    "a-way-in-a-wasteland,about-the-author,abridged-archivists,abundance,aframos-introduction,after-rain," +
    "after-the-magnetic-fields,agnosthesis,alheimur,aliens-in-america,all-astronauts-go-to-heaven," +
    "all-dead-and-just-resting,all-hallows,ambrose-wanderers-library,ambrose-wanderers-library-a-review," +
    "an-account-of-my-revelation,an-architect-s-notions-of-the-city,an-evening-market," +
    "an-indroduction-to-immature-taxidermy,an-ode-to-the-bike-wheel-locked-to-the-cvs-on-the-corner-of," +
    "an-oyster-s-observation-of-the-ending-of-things,an-unusual-day-in-summer,anatomy-of-a-swingset," +
    "and-i-was-present-at-the-death-of-a-god,and-now-a-bit-of-conceptual-birdsong,and-we-slipped-away," +
    "angels,antlers,anxiety-of-influence,apate,appendix-s-day-out,april,arctic-lichen-frog-profile," +
    "are-you,are-you-here,argon-blue-determination-carbon-fiber-dreams,as-light-is-fading," +
    "ascendor-storming-the-gates-tour-2014,ask-the-universe-dad,asphalmancer," +
    "at-dusk-we-parade-amid-our-darkest-demons,at-the-edge-of-the-world-a-red-song,atlas-ascends," +
    "auntie-bea-scrapped-commercial,aurelia-angelique,battle-of-the-white-waves," +
    "battle-of-wadi-ibrahim-1536-se,beginnings-of-things,behemoths,beneath-the-thirty-three-skies," +
    "big-red,bitter-with-the-sweet,black-market-magic,blackrock-coast-circuit,bless-us-and-keep-us," +
    "blind-trust,blink,blot,blue-danube,blue-gown,body-stream,book-of-rules-sic," +
    "books-that-were-not-written,breakdown,bridge-built-of-war-films,brotherhood,burn-away," +
    "burn-like-nothing,business-letter,but-it-was-her-nature,butterflies,carne-vale,cave-story," +
    "cedar-bardot-through-the-abandoned-wing,cells,changelings-you-and-i,chapter-1-for-sorrow," +
    "chest-cavity-the-star,chladni-figure,choir,chroday,chronicle-of-ulak-the-drifter," +
    "chronicle-of-ulak-the-drifter-foreword,cinnabar,clean-slate,cleaning-out-the-rooms,cloud-forest," +
    "clusterminds,coagulate,cold-air,cold-metal-and-sacrifice,cold-mornings," +
    "collected-excerpts-on-the-sea-mother,common-chemistry,communion," +
    "compilation-of-documentsrelating-to-foedus-ore,continuum,conversation-between-the-bereaved," +
    "conversations,corps-divine,coward-spirit,daddy-is-my-superhero,damnatio-in-memoriam," +
    "dandelion-symbology,darling-jenny,day-in-the-life,deeper,demon-mouth,deus-ex-mundo,diner-communion," +
    "do-not-stop-for-hitchhikers,domowe-wenusjanskie-ciasteczka-z-lisciem-siarkowca,don-t-exist," +
    "door-to-stranger-stars,down-the-rabbit-hole,dragon-egg,dragon-fable,dream-fever,dressed-in-greens," +
    "drifting-in-the-not,dustfall-0,dyemonger,earth-fire,echoes-of-the-searing,egg," +
    "egg-that-killed-the-sun,egg-yolk-poem,eggshells,elemental,elemental-fire,elko,elrichian-almanac," +
    "elsewhere,emerson-s-eye,employ,end-start,enter-the-garden,entomology,estudiante,eulogy," +
    "even-an-oni-is-fond-of-chinese-poetry,every-friend-a-funeral,every-story-someday," +
    "everything-rots-in-the-gigakhruschevka,evolution," +
    "excerpt-from-a-journal-found-in-a-brightly-lit-city,exit-the-garden,expyrean," +
    "eyes-like-the-heads-of-nails,family-co-replacement-parent-user-guide,farewell-address," +
    "fearful-we-looked-on,field-guide-to-the-shelves-volume-one,field-guide-to-the-shelves-volume-two," +
    "field-of-sighs,fifth-elrichian-national-party-manifest,final-repose," +
    "findings-from-the-excavation-of-new-york-city,fireflies-like-battleships,first-kiss," +
    "flamebearer-s-elegy,flan-the-breadmaker,florita,flying-primate-theory,following-the-paper-trail," +
    "for-all-my-wounded-thirst,forgotten,found-pinned-to-the-door-of-waldo-crane," +
    "fr-minyor-graves-commentary-on-hell-ahs-a-dream,fragile-porcelain,frame-by-frame,freak-on-freak," +
    "friday-dreaming,from-floor-to-heart,from-our-mailbag,from-the-editor-s-desk,front-row," +
    "frying-pan-paragraph,full-time-job-doing-nothing,garden,general-store,genii-loci,gets-smaller," +
    "ghostly-guide-to-self-improvement,give-em-the-old-razzle-dazzle,glass-clock," +
    "glasshouse-with-butterfly,gluttony,gods-of-money,goodbye-great-gargagol,grandfather-scorpion," +
    "groundwater,halloween-time,hard-work-goes,harlequin,hazy-elegies-from-the-west-ward-window-1969," +
    "hearth,heavensbane,hemimetaboly,hidden-corners-of-places,hiking-the-loop,his-divine-corpse," +
    "historia-europa-i,homeland,honeyed-be-thy-name,househunting," +
    "how-grandmother-triode-stole-binary-from-the-sun,hummingbirds,hunting-the-margrawn,i-burn-alone," +
    "i-cannot-recall-my-first-thought,i-dated-a-teenage-cyclops-part-one,i-feel-i-am-happy-with-you," +
    "i-keep-peaches-where-ants-can-reach-them,i-m-learning-how-to-eat-flowers,i-often-think-of-the-city," +
    "i-purchased-a-story,i-saw-an-angel-eat-a-child,i-stood,i-will-throw-open-the-doors,iamatower," +
    "identifying-hunting-and-betraying-dragons,idolatry,if-these-trees-could-talk," +
    "if-you-should-find-yourself-ravaged-by-killer-bees,if-you-sucked-blood-i-d-be-your-bud," +
    "imagination-and-what-it-means-to-me,impotence,in-my-dream,in-the-parenthetical," +
    "in-which-a-scarecrow-fights-a-losing-battle-against-wildflow,in-your-bedroom," +
    "inscriptions-or-marginalia,interplanetary-colonization,interstellar-radio-channel-5,irish-coffee," +
    "it-comes-with-the-mist,jack-of-trades,journal-entry-seasalt-and-kerosene,jump,kalispell,karst," +
    "keeper-of-keys-to-doors-you-ll-never-open,kicker-of-elves,kiryu,kiss-thy-chains,late-night-snack," +
    "leaving-havana,leavings-of-another-world,leos-findings-the-edgy-poem," +
    "letter-found-after-a-credit-card-purchase,logic,lord-nail-and-the-evergreen-lady,loving-the-devil," +
    "luckless-lucien,mahabodhi,make-like-a-tree,mama,marday,marigold-sailors,matea,maybe-they-ve-changed," +
    "memento-mori-fanfic,memocide,memoir-of-ongwe-ias,memory-hoarder,mermaid-teeth," +
    "merry-fucking-christmas,message-in-a-patchwork-bottle-catalog-entry,middle-yanji-road," +
    "midnight-ride-radio,mile-high,mima,mirrorman,missed-connections," +
    "mister-monster-s-introductory-guide-to-the-interdimensional,mixed-metaphors," +
    "monday-is-the-new-friday,moonchild,moving-in-to-the-medical-students-apartments,mr-johann-dark," +
    "muddied-ground,my-fear-featherlight,my-island,my-mummy-brings-the-groceries,my-shining-light," +
    "my-thoughts-are-not-my-own,nebula-phoenix,nekra-myrminkia-dead-ants,never-did-exist,never-gonna," +
    "new-year,nigerian-lava-cat,night-fishing,night-walk,nightmare-eater,nocturne-music," +
    "non-existence-therapy,nonpareil,nothing,ode-to-a-marina,ode-to-diogenes," +
    "ode-to-the-day-the-professor-wore-a-dinosaur-costume-to-work,of-a-place-and-a-time," +
    "of-cabbages-and-kings,of-matters-in-the-void,of-the-archives,of-the-metabible,on-djinn-and-traitors," +
    "on-salasar,on-sea-pigeons,on-the-awyrgath,on-the-common-vampyre,on-the-squid-of-sydainay," +
    "on-the-yalthea,one-by-one,one-in-every-home,one-new-voicemail,ouroboros,overdue,palaemon," +
    "parcoon-finds-a-snack,pareidolia,paroleboy,partial-visual-record-of-the-rediscovery,past-and-future," +
    "patchwork-warrior,patron-of-the-arts,pauli-exclusion-principle,perejil,picklemonstiez-thenihilist," +
    "pictures,pine-rosin-ethyl-alcohol,places-the-mind-cannot-go,planasteen-quiz,playing-pretend," +
    "pollution,poor-excuse,pure-puerile-purring,purpleheart,qlippoth-and-sefiros," +
    "questions-to-be-answered,quiet-uneventful-affairs,rainbow-bridge,ramblings-of-a-retired-tramp," +
    "rarer-still,re-dis-orientation,recollection,red-ball-of-hate,red-bark,reflections-of-an-arsonist," +
    "relating-to-altered-surfaces,renmar,requiems-of-the-harbinger," +
    "responsibilities-and-the-ones-who-dealt-with-him,rest-mow,reverence,rhythm,riparian-fulgurzone," +
    "roadkill,rolling-lucid,rust,rust-mightier-than-blood,sadly-human,sailor,sal-s-steakhouse," +
    "salvation-rests-at-the-river-s-edge,samudra-manthana,sassy,saturn-devouring-his-daughter," +
    "season-of-chaos,section-201-the-trawler-s-game,sedna-v-arnaaluk-the-qaqulluk,self-portrait-at-22," +
    "selling-sold,serpent-s-sea,seven-of-swords,seven-offerings-to-the-campfire,shards-of-a-glass-statue," +
    "shelfstalkers-galens-guide-to-bibliozoology,simply-shall-not-be,six-day-week-part-one," +
    "six-day-week-part-three,six-day-week-part-two,six-etchings-in-the-basalt-of-olympus-mons," +
    "slipstream-line,slow-fliers,snapdragon-sunset,snow-mound-pocket-mirror," +
    "some-perception-of-the-world-as-alive,song-for-the-man-who-threatened-to-assault-me-in-a-target-pa," +
    "source,spider-city,spoons-and-knives,standard-issue-withstander-field-guide-the-nihl," +
    "staring-contest-with-the-sun,stars,stars-wait-for-no-man,statues,stella-umbra," +
    "stories-of-the-serpent,storm-of-daggers,strange-ships,streetlights,stuck,stygian-blues,synthesis," +
    "take-you-to-the-parashops,tapeworm,teacher,telegony,terry-mastiff-s-guide-to-canomancy," +
    "that-time-love-almost-went-extinct,the-13th,the-amphiptere-and-the-fruit," +
    "the-antarctic-model-a-failed-experiment-in-ecological-engine,the-bee,the-bicuspid-soul," +
    "the-blooming-trees,the-book-monster,the-bramble-hedge,the-captain-s-skull," +
    "the-death-of-boris-yegorovich,the-decade-of-chaos-prelude,the-decade-of-chaos-second-welcoming," +
    "the-deposition-of-sir-john-demot,the-doll,the-dragonslayer,the-election-of-ralph-walderson," +
    "the-fairground,the-fate-of-a-wanderer,the-fifth-syllable,the-floating-armada," +
    "the-forest-that-gives-and-takes,the-game-of-life,the-golden-goats,the-graveyard-of-ideas," +
    "the-green-pages,the-hermit,the-hero-interviews-part-one-the-ultimate,the-house-lights-are-up," +
    "the-island-chapter-1,the-joy-of-creation,the-kingdom,the-kiss-i-want-the-kiss-i-deserve," +
    "the-last-city,the-last-confession-of-wind-among-reeds,the-last-magician-of-moscow,the-last-soldier," +
    "the-last-will-and-testament,the-lovers,the-mad-land,the-magician-s-son,the-marriage-of-coyote-woman," +
    "the-memories-of-a-3-year-old,the-moon-is-burning,the-moon-is-out-the-stars-invite,the-mountress," +
    "the-multi-unitraversal,the-night-that-life-reminded-them,the-nordic-draugr," +
    "the-pariah-of-kyran-a-tale-of-two-worlds,the-people-i-have-been,the-queen-of-the-waste," +
    "the-red-dryad,the-rise-of-the-steam-soul,the-scribe-s-last-journey,the-second-ark," +
    "the-sparrow-and-the-sea-king,the-speakers-of-the-wood,the-spiral-dungeon,the-spiral-dungeon-part-2," +
    "the-spiral-dungeon-part-3,the-spiral-dungeon-part-5,the-storm-and-the-sea-beast,the-stream-s-secret," +
    "the-thing-about-birds,the-three-kings,the-throne-of-the-usurper,the-tide-comes-in,the-tomb-war," +
    "the-totem-in-air,the-tragedy-of-king-minos,the-troublesome-old-soldier,the-truth-of-lies,the-u-bend," +
    "the-wandering-boy,the-war-comes-to-markettown,the-wolf-who-wanted-to-be-a-boy," +
    "the-woman-in-the-mountain,the-world-will-have-to-wait-on-us-today,the-wulf-s-tale," +
    "the-wulf-s-tale-prologue-2,the-wulf-s-tale-prologue-3,the-wulf-s-tale-prologue-4,the-yellow-trail," +
    "there-were-six-of-us-once,this-day-in-spacetime,this-season-s-berries," +
    "those-places-where-maps-cannot-touch,three-short-accounts-of-wandering," +
    "time-travel-toast-part-1-colon-the-first-part,tissue,to-break-a-bill," +
    "to-hide-so-well-you-can-t-find-yourself,to-look-up-in-a-forest-of-giants,towards-bethlehem," +
    "trivialities,trolls-introductory-handbook,true-universe-annotations,twin-human-highway-flares," +
    "two-of-cups,two-places,tzompantli,umbral,unavoidable-split,under-earth,unfinished-poem,unseen," +
    "unseen-things,until-i-see-guts,until-you-break-until-you-yield,vendetta,vermilion-flycatcher," +
    "very-strong,vignettes-of-the-end,vladimir-stane,volition,voyage,wailing-city," +
    "walking-among-the-tree-flowers,walled-off-nine-of-cups,wallwalking,wanderers,warborne,wbi-database," +
    "we-are-forgotten,we-have-eliminated-overdue-fines,we-lords-of-ancient-worlds,we-lost-the-sky," +
    "we-re-hungry,we-ve-seen-their-kind-before,weather-spirit,weeping-matisse,welcome-to-empath," +
    "what-do-you-plan-to-do,what-does-red-mean,what-the-river-sees," +
    "where-a-king-weaves-its-golden-tapestry-1-revival," +
    "where-a-king-weaves-its-golden-tapestry-7-what-a-time,whilst-wonder-of-the-waking-world," +
    "why-the-manticore-lulls-its-kill,with-rigging-of-gold-and-a-sky-like-wine,with-the-fates-of-gods," +
    "writer-s-block,written-on-the-back-of-a-prescription-for-200ml-testosterone,wrong-kind-of-persimmon," +
    "wutuzaipei,yggdrasil,you-cannot-kill-me-in-any-way-that-matters," +
    "you-will-look-at-me-even-if-it-is-just-to-bury-what-remains,young-and-strong,").split(",").filter(Boolean));
  const HIDDEN_IDS = new Set(("2052,81st-turn-seventh-year-twentieth-cycle-skyday,a-dance-between-flesh-and-steel," +
    "a-disease-of-the-flesh,a-gig-nobody-asked-for,a-history-of-our-times,a-moth-s-final-monologue," +
    "a-nice-article-on-the-princeling,a-reptilian-epilogue,a-restless-wanderer-on-the-earth," +
    "a-series-of-cats,a-sure-bet,a-world-of-dogs,adventures-of-lady-del-rio-i,all-consuming-fire," +
    "angel-wranglers,another-walk,apollo-s-exploration-book,appetite-for-a-nightly-feast,ascension-bends," +
    "astoria,at-tannhauser-gate,azure,biopunked,blank-space,bloodfishing,calypso-rides-her-catamaran," +
    "cataphract-the-hanged-man,cece-designate-12-pulaski-maraschino,cempasuchil," +
    "charles-throws-hemlock-cones-into-lake-loftin,class-trip,concrete-steel-and-sodium,cont-on-pg-13," +
    "conversations-with-the-serpent,coober-pedy-cave-clash-100,coyote,crystalline-petrichor-strichtarn," +
    "dark-science,dead-sparks,decadent-and-depraved,der-narr-weiss-es-am-besten,digital-pompeii," +
    "dim-dreams,dogme-sonnet,dragon-maker,drywall-hercules,emperor-defined,eudaimonia,evil," +
    "feasting-flame-field-notes,feliz-cumpleanos-rounderpede,field-dressing,fischer-is-king," +
    "for-the-glory,found-across-the-sea,fragata-portuguesa,gathering-storms,getting-color," +
    "glass-apartments-for-janelle,habi-s-soup,hail-the-omnivore,hard-drugs-by-neon-light," +
    "hegemonic-disparity,hello-i-m-a-story,home-bittersweet-home-or-free-as-a-bird," +
    "how-i-got-my-first-guitar,how-the-ocean-came-to-burn,i-cannot-understand-u," +
    "in-the-house-of-the-rainbow,indefatigable,inspiration-module,introductory-notes-to-of-the-damned," +
    "items-purchases-and-other-oddities-gathered-by-agent-hopper,its-a-bridge,jiko-keno,kidney-stone," +
    "knell,lesson-one-manifeasto,library-rat,library-shenanigans,long-shed-and-shade-filled-skins," +
    "mars-over-the-ridge,master-and-slave,me-my-sword-and-i,meathook,microwave,misotheism-part-one," +
    "mssrs-marshall-and-carter,necromancer-new-romancer,nekra-meliora,no-flights-out," +
    "no-right-to-remain-silent-the-tower,of-ravens-and-wolves,on-the-gods-of-amvat," +
    "on-thieves-and-punishment,overspilled-poem,p-partnerships,pain,pantheon,pasadena-mascara," +
    "person-from-today-here-is-you-in-twenty-eighty-two,planasthaiisoverparty,pocong," +
    "poems-without-authors-1,portraits,prairie-games-or-the-infinite-sadness,quiltro,r-e-l-e-a-s-e," +
    "r-lyeh-noir,rebate-and-resentment-at-backdoor-soho,recollections-concerning,replicant," +
    "rivers-of-words,sabbath,ships-in-the-night,shylock-s-quarter,similitudes,sins-of-the-mother," +
    "slain-in-ailech-without-blemish,song-of-sugar,stitch-ditch,sunflower,surf-mull-sex-fun," +
    "survival-instincts,talk-of-the-town,temperance,that-voice,the-anniversary,the-back-pages," +
    "the-bibliovores,the-cafe,the-cost-of-living,the-last-rumblings-of-a-proud-old-man," +
    "the-legend-of-king-paradinus,the-man-who-wanted-to-be-a-bird-of-paradise," +
    "the-oyster-boys-are-swimming-now,the-plains,the-roses-of-labro,the-samsa-generator," +
    "the-spiral-dungeon-part-4,the-storm-is-passed,the-tail-of-our-pride,the-things-you-find," +
    "they-say-love-is-supposed-to-burn-but-i-am-drowning-and-i-ca,things-left-unsaid,three-of-cups," +
    "tijuana-gothic,to-salt-the-earth-with-tears-of-jesus,twelve-cylinder-rotary-heart," +
    "twin-notions-of-catastrophised-time,vampyr,venom,vicarious,vultures,wayward-prayers,witch-season," +
    "wooden-idols-and-aviator-shades,worship-death,you-the-weapon,your-father-s-son,yuiza," +
    "zovar-the-great,").split(",").filter(Boolean));

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', laquo: "\u00ab", raquo: "\u00bb", hellip: "\u2026", mdash: "\u2014", ndash: "\u2013", lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d" };
    const safeCodePoint = (code) => (Number.isInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "");
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeCodePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_, decimal) => safeCodePoint(parseInt(decimal, 10)))
      .replace(/&([a-z]+);/gi, (match, name) => named[name.toLowerCase()] || match);
  }

  function cleanLine(value) {
    return decodeEntities(String(value || "")).replace(/[\s\u00a0]+/g, " ").trim();
  }


  // ---- identifiers -------------------------------------------------------

  function normalizeSlug(value) {
    let input = String(value || "").trim();
    const url = input.match(/^https?:\/\/wanderers-library\.wikidot\.com\/([^?#]+)/i);
    if (url) input = url[1];
    input = input.replace(/^\/+|\/+$/g, "").toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,120}$/.test(input)) throw new Error("Invalid The Wanderers' Library page identifier.");
    return input;
  }

  function pageURL(slug) {
    return `${SITE}/${slug}`;
  }

  function slugFromURL(url) {
    const match = String(url || "").match(/^https?:\/\/wanderers-library\.wikidot\.com\/([a-z0-9][a-z0-9_-]{0,120})$/i);
    return match ? match[1].toLowerCase() : "";
  }

  function isChallengePage(body) {
    const head = String(body || "").slice(0, 16 * 1024).toLowerCase();
    return /<title\b[^>]*>[\s\S]*?(?:just a moment|attention required|checking your browser|access denied)/i.test(head)
      || /cf-chl-|cf-turnstile|challenge-platform|verify you are human/i.test(head);
  }

  // ---- safety ------------------------------------------------------------

  function cleanTags(tags) {
    return (Array.isArray(tags) ? tags : []).map((tag) => String(tag || "").trim().toLowerCase()).filter(Boolean);
  }

  function isReadable(tags) {
    const list = cleanTags(tags);
    if (!list.length) return false; // unknown tags: hide
    if (list.some((tag) => BLOCKED_TAGS.has(tag))) return false;
    return list.some((tag) => READABLE_TAGS.has(tag));
  }

  function publicTags(tags) {
    return cleanTags(tags).filter((tag) => !tag.startsWith("_") && !["entry", "featured", "wing-one", "wing-two", "wing-three"].includes(tag));
  }

  function titleIsSafe(title) {
    const text = String(title || "");
    return !EXPLICIT.test(text) && !MILD_ANY.test(text);
  }

  // True when the page text looks safe. Anything suspicious is unsafe (fail closed).
  function textIsSafe(title, text) {
    if (!titleIsSafe(title)) return false;
    const body = String(text || "");
    if (EXPLICIT.test(body)) return false;
    const mild = body.match(MILD_ALL);
    return !(mild && mild.length >= MILD_LIMIT);
  }

  function queryIsSafe(query) {
    return titleIsSafe(query);
  }

  // ---- network -----------------------------------------------------------

  async function responseText(response) {
    if (!response) return "";
    if (typeof response.text === "function") {
      const body = await response.text();
      if (typeof body === "string") return body;
    }
    return typeof response.body === "string" ? response.body : "";
  }

  async function waitForRequestSlot() {
    const now = Date.now();
    const delay = Math.max(0, nextRequestAt - now);
    nextRequestAt = Math.max(nextRequestAt, now) + REQUEST_INTERVAL_MS;
    if (delay > 0) await sleep(delay);
  }

  function cacheResponse(url, body) {
    if (responseCache.has(url)) responseCache.delete(url);
    responseCache.set(url, body);
    while (responseCache.size > MAX_CACHED_RESPONSES) responseCache.delete(responseCache.keys().next().value);
  }

  async function request(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error("The Wanderers' Library requires the fetchv2 bridge.");
    const cacheKey = options.method ? "" : url;
    if (options.cacheable !== false && cacheKey && responseCache.has(cacheKey)) return responseCache.get(cacheKey);
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1500 * attempt);
      try {
        await waitForRequestSlot();
        const response = await globalThis.fetchv2(
          url,
          { ...DEFAULT_HEADERS, ...(options.headers || {}) },
          options.method || "GET",
          options.body || null,
          { followRedirects: true, maxBytesHint: options.maxBytesHint || 2 * 1024 * 1024, responseClass: options.responseClass || "html" },
        );
        const status = Number(response && response.status);
        if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
          lastError = new Error(`The Wanderers' Library request failed with HTTP ${status || "error"}.`);
          if (status && !RETRYABLE_STATUS.has(status)) break;
          continue;
        }
        if (response.bodyDropped) throw new Error("The Wanderers' Library response exceeded the app size limit.");
        const finalHost = String(response.finalUrl || "").match(/^https:\/\/([^/]+)/i)?.[1]?.toLowerCase();
        if (finalHost && !SITE_HOSTS.has(finalHost)) throw new Error("The Wanderers' Library redirected to an unexpected host.");
        const body = await responseText(response);
        if (!body) throw new Error("The Wanderers' Library returned an empty response.");
        if (isChallengePage(body)) throw new Error("The Wanderers' Library requires browser verification.");
        if (options.cacheable !== false && cacheKey) cacheResponse(cacheKey, body);
        return body;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (/size limit|unexpected host|browser verification/.test(lastError.message)) break;
      }
    }
    throw lastError || new Error("The Wanderers' Library request failed.");
  }

  async function crom(query, variables) {
    const body = JSON.stringify({ query, variables: variables || {} });
    const text = await request(CROM_ENDPOINT, {
      method: "POST",
      body,
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      cacheable: false,
      responseClass: "json",
    });
    let data;
    try {
      data = JSON.parse(text);
    } catch (_) {
      throw new Error("The Wanderers' Library index returned malformed JSON.");
    }
    if (!data || data.errors || !data.data) throw new Error("The Wanderers' Library index returned an error.");
    return data.data;
  }


  // ---- listings (Crom, the community index of the wiki) -------------------

  const NODE_FIELDS = "url wikidotInfo { title tags rating thumbnailUrl }";

  function thumbnail(value) {
    const input = String(value || "").trim();
    return /^https:\/\/wanderers-library\.wdfiles\.com\/[A-Za-z0-9._~%!$&'()*+,;=:@\/-]+$/.test(input) ? input : "";
  }

  function itemFromNode(node) {
    if (!node || !node.wikidotInfo) return null;
    const slug = slugFromURL(node.url);
    if (!slug) return null;
    const info = node.wikidotInfo;
    if (!isReadable(info.tags)) return null;
    const title = cleanLine(info.title);
    if (!title || !titleIsSafe(title)) return null;
    return { id: slug, href: pageURL(slug), title, image: thumbnail(info.thumbnailUrl) };
  }

  function itemsFromEdges(edges) {
    const seen = new Set();
    const items = [];
    for (const edge of Array.isArray(edges) ? edges : []) {
      const item = itemFromNode(edge && edge.node ? edge.node : edge);
      if (item && !seen.has(item.id)) {
        seen.add(item.id);
        items.push(item);
      }
    }
    return items;
  }

  // Listing cards carry no text, so safety comes from the reviewed snapshot. Pages the snapshot has never seen get a few
  // live checks per call (full page scan); every other unknown page is hidden.
  async function admit(items, state) {
    const kept = [];
    for (const item of items) {
      if (HIDDEN_IDS.has(item.id)) continue;
      if (CLEAN_IDS.has(item.id)) {
        kept.push(item);
        continue;
      }
      if (verdicts.has(item.id)) {
        if (verdicts.get(item.id)) kept.push(item);
        continue;
      }
      if (state.budget <= 0) continue;
      state.budget -= 1;
      try {
        await fetchPage(item.id);
        verdicts.set(item.id, true);
        kept.push(item);
      } catch (error) {
        if (/safety filter|no readable text/.test(String(error && error.message))) verdicts.set(item.id, false);
      }
    }
    return kept;
  }

  function feedFilter(feed) {
    const kinds = [{ wikidotInfo: { tags: { eq: "entry" } } }];
    if (feed.tag) kinds.push({ wikidotInfo: { tags: { eq: feed.tag } } });
    return { anyBaseUrl: [CROM_SITE], _and: kinds };
  }

  const PAGES_ARGS = "first:$first, after:$after, sort:$sort, filter:$filter";

  async function feedPage(feedID, page, state = { budget: MAX_LIVE_CHECKS }) {
    const feed = FEEDS[feedID];
    if (!feed) throw new Error("Unknown The Wanderers' Library feed.");
    const requested = Math.max(1, Number(page) || 1);
    // Crom paginates by opaque cursor: walk forward from the nearest known cursor.
    let current = 1;
    let after = null;
    for (let known = requested; known > 1; known -= 1) {
      const cursor = cursorCache.get(`${feedID}:${known}`);
      if (cursor) {
        current = known;
        after = cursor;
        break;
      }
    }
    const query = `query($first:Int!,$after:ID,$filter:QueryPagesFilter,$sort:QueryPagesSort){ pages(${PAGES_ARGS}){ edges{ node{ ${NODE_FIELDS} } } pageInfo{ hasNextPage endCursor } } }`;
    for (;;) {
      const data = await crom(query, { first: PAGE_SIZE, after, sort: { key: feed.sort, order: "DESC" }, filter: feedFilter(feed) });
      const pages = data.pages || {};
      const info = pages.pageInfo || {};
      if (info.hasNextPage && info.endCursor) cursorCache.set(`${feedID}:${current + 1}`, info.endCursor);
      if (current >= requested) return { items: await admit(itemsFromEdges(pages.edges), state), hasMore: Boolean(info.hasNextPage) };
      if (!info.hasNextPage || !info.endCursor) return { items: [], hasMore: false };
      after = info.endCursor;
      current += 1;
    }
  }

  async function searchResults(query, page = 1) {
    const text = String(query || "").trim();
    const requestedPage = Math.max(1, Number(page) || 1);
    if (!text || text.startsWith("__feed:")) {
      const id = text.replace("__feed:", "").toLowerCase();
      return feedPage(FEEDS[id] ? id : "popular", requestedPage);
    }
    if (requestedPage > 1) return { items: [], hasMore: false };
    const term = text.slice(0, 120);
    if (!queryIsSafe(term)) return { items: [], hasMore: false };
    const data = await crom(
      `query($q:String!){ searchPages(query:$q, filter:{anyBaseUrl:["${CROM_SITE}"]}){ ${NODE_FIELDS} } }`,
      { q: term },
    );
    return { items: await admit(itemsFromEdges(data.searchPages), { budget: MAX_LIVE_CHECKS }), hasMore: false };
  }

  // ---- HTML parsing ------------------------------------------------------

  const VOID_TAGS = new Set(["br", "hr", "img", "input", "meta", "link", "area", "base", "col", "embed", "source", "track", "wbr"]);
  const SKIP_TAGS = new Set(["script", "style", "noscript", "iframe", "svg", "form", "button", "select", "textarea", "head", "template", "object", "video", "audio", "canvas"]);
  const SKIP_CLASSES = new Set([
    "licensebox", "page-rate-widget-box", "footer-wikiwalk-nav", "page-tags", "html-block-iframe", "creditrate",
    "scpnet-interwiki-wrapper", "page-options-bottom", "footnote-tooltip", "hovertip", "rate-module-button",
    // Wanderers' Library navigation: translations, author-works collections, list-pages output, wiki-walk and rating blocks.
    "wl-translations", "collection", "collections", "list-pages-box", "list-pages-item", "collectiondot", "authorname", "titlecolumn", "articlecolumn",
    "interwiki-stylable", "wikiwalk", "wiki-walk", "pagenav", "page-nav", "authorbox", "author-box", "rating-module", "rate-points", "more-by",
  ]);
  const BLOCK_TAGS = new Set(["p", "div", "section", "article", "ul", "ol", "li", "table", "tr", "blockquote", "pre", "h1", "h2", "h3", "h4", "h5", "h6", "dl", "dt", "dd", "center", "figure", "figcaption", "header", "footer", "details", "summary", "caption"]);
  const SPACED_BLOCKS = new Set(["p", "blockquote", "table", "pre", "h1", "h2", "h3", "h4", "h5", "h6"]);

  function parseAttributes(source) {
    const attributes = {};
    for (const match of String(source || "").matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
      attributes[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
    }
    return attributes;
  }

  function buildTree(html) {
    const root = { tag: "#root", attrs: {}, classes: [], children: [] };
    const stack = [root];
    const pattern = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+|<)/g;
    for (const match of String(html || "").matchAll(pattern)) {
      if (match[4] !== undefined) {
        stack[stack.length - 1].children.push({ text: match[4] });
        continue;
      }
      if (!match[2]) continue; // comment
      const tag = match[2].toLowerCase();
      if (match[1]) {
        for (let index = stack.length - 1; index > 0; index -= 1) {
          if (stack[index].tag === tag) {
            stack.length = index;
            break;
          }
        }
        continue;
      }
      const attrs = parseAttributes(match[3]);
      const node = { tag, attrs, classes: String(attrs.class || "").toLowerCase().split(/\s+/).filter(Boolean), children: [] };
      stack[stack.length - 1].children.push(node);
      if (!VOID_TAGS.has(tag) && !/\/\s*$/.test(match[3])) stack.push(node);
    }
    return root;
  }

  function findNode(node, predicate) {
    if (!node || node.text !== undefined) return null;
    if (predicate(node)) return node;
    for (const child of node.children) {
      const found = findNode(child, predicate);
      if (found) return found;
    }
    return null;
  }

  function plainText(node) {
    if (!node) return "";
    if (node.text !== undefined) return node.text;
    if (SKIP_TAGS.has(node.tag)) return "";
    return node.children.map(plainText).join("");
  }

  function hasClass(node, name) {
    return node.classes.includes(name);
  }

  function isHidden(node) {
    const style = String(node.attrs.style || "").replace(/\s+/g, "").toLowerCase();
    return /display:none|visibility:hidden/.test(style) || node.attrs.hidden !== undefined;
  }

  class Writer {
    constructor() {
      this.out = "";
      this.pre = 0;
    }

    newlines(count) {
      if (!this.out) return;
      const trailing = this.out.match(/\n*$/)[0].length;
      if (trailing < count) this.out += "\n".repeat(count - trailing);
    }

    write(value) {
      let text = decodeEntities(String(value || ""));
      if (!this.pre) {
        text = text.replace(/[\s\u00a0]+/g, " ");
        if (!text) return;
        if (text.startsWith(" ") && (!this.out || /\s$/.test(this.out))) text = text.slice(1);
      }
      this.out += text;
    }
  }

  function renderChildren(node, writer) {
    for (const child of node.children) render(child, writer);
  }

  function render(node, writer) {
    if (node.text !== undefined) {
      writer.write(node.text);
      return;
    }
    const tag = node.tag;
    if (SKIP_TAGS.has(tag)) return;
    if (node.classes.some((name) => SKIP_CLASSES.has(name))) return;
    if (tag === "br") {
      writer.out += "\n";
      return;
    }
    if (tag === "hr") {
      writer.newlines(2);
      writer.out += "* * *";
      writer.newlines(2);
      return;
    }
    if (tag === "img") return;
    if (tag === "sup" && hasClass(node, "footnoteref")) {
      const number = cleanLine(plainText(node));
      if (number) writer.out += `[${number}]`;
      return;
    }
    if (hasClass(node, "collapsible-block")) {
      const folded = findNode(node, (inner) => hasClass(inner, "collapsible-block-link"));
      if (NAV_LABEL.test(cleanLine(plainText(folded)))) return;
      const content = findNode(node, (inner) => hasClass(inner, "collapsible-block-content"));
      const label = findNode(node, (inner) => hasClass(inner, "collapsible-block-link"));
      const title = cleanLine(plainText(label)).replace(/^[\u2021+\-\s]+/, "");
      writer.newlines(2);
      if (title) {
        writer.out += `[${title}]`;
        writer.newlines(2);
      }
      if (content) renderChildren(content, writer);
      writer.newlines(2);
      return;
    }
    if (hasClass(node, "yui-navset")) {
      const nav = findNode(node, (inner) => inner.tag === "ul" && hasClass(inner, "yui-nav"));
      const titles = nav ? nav.children.filter((child) => child.tag === "li").map((child) => cleanLine(plainText(child))) : [];
      const contentBox = findNode(node, (inner) => hasClass(inner, "yui-content"));
      const panels = contentBox ? contentBox.children.filter((child) => child.text === undefined) : [];
      panels.forEach((panel, index) => {
        writer.newlines(2);
        if (titles[index]) {
          writer.out += `[${titles[index]}]`;
          writer.newlines(2);
        }
        renderChildren(panel, writer);
        writer.newlines(2);
      });
      return;
    }
    if (isHidden(node)) return;
    if (tag === "ul" || tag === "ol") {
      let index = 0;
      writer.newlines(2);
      for (const child of node.children) {
        if (child.tag !== "li") {
          render(child, writer);
          continue;
        }
        index += 1;
        writer.newlines(1);
        writer.out += tag === "ol" ? `${index}. ` : "\u2022 ";
        renderChildren(child, writer);
        writer.newlines(1);
      }
      writer.newlines(2);
      return;
    }
    if (tag === "td" || tag === "th") {
      renderChildren(node, writer);
      writer.out = writer.out.replace(/\s+$/, "") + " | ";
      return;
    }
    if (tag === "tr") {
      writer.newlines(1);
      renderChildren(node, writer);
      writer.out = writer.out.replace(/ \| $/, "");
      writer.newlines(1);
      return;
    }
    const gap = SPACED_BLOCKS.has(tag) ? 2 : 1;
    const block = BLOCK_TAGS.has(tag);
    if (tag === "pre") writer.pre += 1;
    if (block) writer.newlines(gap);
    renderChildren(node, writer);
    if (block) writer.newlines(gap);
    if (tag === "pre") writer.pre -= 1;
  }

  function tidy(value) {
    return String(value || "")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n[ \t]+/g, "\n")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function pageTagsFromHTML(html) {
    const region = String(html || "").match(/<div\b[^>]*class=(["'])[^"']*\bpage-tags\b[^"']*\1[^>]*>([\s\S]*?)<\/div>/i)?.[2];
    if (region === undefined) return [];
    return [...region.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)]
      .map((match) => decodeEntities(match[1].replace(/<[^>]+>/g, "")).trim().toLowerCase())
      .filter(Boolean);
  }


  function parsePage(html, slug) {
    const body = String(html || "");
    if (!/id=(["'])page-content\1/i.test(body)) throw new Error("The Wanderers' Library page content was unavailable.");
    if (/This page doesn't exist yet|class=(["'])[^"']*\bpage-does-not-exist\b/i.test(body)) throw new Error("The Wanderers' Library page does not exist.");
    const tags = pageTagsFromHTML(body);
    if (!isReadable(tags)) throw new Error("The Wanderers' Library page is unavailable under the module safety filter.");
    const tree = buildTree(body);
    const content = findNode(tree, (node) => node.attrs.id === "page-content");
    if (!content) throw new Error("The Wanderers' Library page content was unavailable.");
    const titleNode = findNode(tree, (node) => node.attrs.id === "page-title");
    let title = cleanLine(plainText(titleNode));
    if (!title) title = cleanLine(body.match(/<title>([^<]+)<\/title>/i)?.[1]).replace(/\s*-\s*The Wanderers.{1,8}Library\s*$/i, "");
    if (!title) title = slug;
    const writer = new Writer();
    renderChildren(content, writer);
    const text = tidy(writer.out);
    if (text.length < 40) throw new Error("The Wanderers' Library page has no readable text.");
    if (!textIsSafe(title, text)) throw new Error("The Wanderers' Library page is unavailable under the module safety filter.");
    return { title, text, tags };
  }

  // ---- details / chapters / text ------------------------------------------

  async function fetchPage(slug, options = {}) {
    if (HIDDEN_IDS.has(slug)) throw new Error("The Wanderers' Library page is unavailable under the module safety filter.");
    const html = await request(pageURL(slug), { maxBytesHint: MAX_TEXT_BYTES, ...options });
    return parsePage(html, slug);
  }

  async function authorFor(slug) {
    if (authorCache.has(slug)) return authorCache.get(slug);
    let author = "";
    let thumbnailURL = "";
    try {
      const data = await crom(
        "query($url:URL!){ page(url:$url){ wikidotInfo{ thumbnailUrl createdBy{ name } } } }",
        { url: `${CROM_SITE}/${slug}` },
      );
      const info = data.page && data.page.wikidotInfo;
      author = cleanLine(info && info.createdBy && info.createdBy.name);
      thumbnailURL = thumbnail(info && info.thumbnailUrl);
    } catch (_) {
      // The page itself is authoritative; the index only adds the author name and thumbnail.
    }
    const result = { author: author || "The Wanderers' Library contributors", image: thumbnailURL };
    authorCache.set(slug, result);
    return result;
  }

  function attributionLine(page, slug, author) {
    return `"${page.title}" by ${author}. Source: ${pageURL(slug)}. ${LICENSE_LINE}`.replace(/\s+/g, " ").trim();
  }

  function descriptionFrom(text) {
    const paragraphs = String(text || "").split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
    const choice = paragraphs.find((part) => part.length > 80) || paragraphs[0] || "";
    const cleaned = choice.replace(/\s+/g, " ");
    return cleaned.length > 500 ? `${cleaned.slice(0, 497).trimEnd()}...` : cleaned;
  }

  async function extractDetails(id) {
    const slug = normalizeSlug(id);
    const page = await fetchPage(slug);
    const { author, image } = await authorFor(slug);
    const description = descriptionFrom(page.text);
    return {
      id: slug,
      href: pageURL(slug),
      title: page.title,
      author,
      status: "Completed",
      image,
      description: `${description ? `${description}\n\n` : ""}${NAME}, CC BY-SA 3.0, by ${author}.`,
      genres: publicTags(page.tags).slice(0, 12),
    };
  }

  async function extractChapters(id) {
    const slug = normalizeSlug(id);
    const page = await fetchPage(slug);
    return [{ id: slug, href: pageURL(slug), number: 1, title: page.title, language: "en" }];
  }

  async function extractText(reference) {
    const slug = normalizeSlug(reference);
    const page = await fetchPage(slug, { cacheable: false });
    const { author } = await authorFor(slug);
    const content = `${page.text}\n\n---\n${attributionLine(page, slug, author)}`;
    if (new TextEncoder().encode(content).byteLength > MAX_TEXT_BYTES) throw new Error("The Wanderers' Library page text exceeds the app size limit.");
    return { title: page.title, content };
  }

  async function discoveryHome() {
    const state = { budget: HOME_LIVE_CHECKS };
    const ids = ["popular", "latest", "verse"];
    const aliases = ids.map((id) => `${id}: pages(first:$first, sort:{key:${FEEDS[id].sort}, order:DESC}, filter:$${id}){ edges{ node{ ${NODE_FIELDS} } } pageInfo{ hasNextPage endCursor } }`).join(" ");
    const variables = { first: PAGE_SIZE };
    for (const id of ids) variables[id] = feedFilter(FEEDS[id]);
    const data = await crom(`query($first:Int!,${ids.map((id) => `$${id}:QueryPagesFilter`).join(",")}){ ${aliases} }`, variables);
    const sections = [];
    for (const id of ids) {
      const pages = data[id] || {};
      const info = pages.pageInfo || {};
      if (info.hasNextPage && info.endCursor) cursorCache.set(`${id}:2`, info.endCursor);
      sections.push({ id, title: FEEDS[id].title, items: await admit(itemsFromEdges(pages.edges), state) });
    }
    return { sections };
  }

  async function discoveryFeed(feedID, page = 1) {
    const id = String(feedID || "").toLowerCase();
    return feedPage(FEEDS[id] ? id : "popular", page);
  }

  globalThis.SynthetiqModule = { searchResults, extractDetails, extractChapters, extractText, discoveryHome, discoveryFeed };
  globalThis.searchResults = searchResults;
  globalThis.extractDetails = extractDetails;
  globalThis.extractChapters = extractChapters;
  globalThis.extractText = extractText;
  globalThis.discoveryHome = discoveryHome;
  globalThis.discoveryFeed = discoveryFeed;
})();
