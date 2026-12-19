"use strict";

(() => {
  const BASE_URL = "https://www.novelcool.com";
  const MAX_TEXT_BYTES = 4 * 1024 * 1024;
  const DEFAULT_HEADERS = {
    Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: `${BASE_URL}/`,
  };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const REQUEST_INTERVAL_MS = 1000;
  const MAX_CACHED_RESPONSES = 6;
  const MAX_EMPTY_SEARCH_PAGES = 3;
  const FEEDS = {
    popular: { title: "Popular", path: () => "/category/popular.html", paged: false },
    "web-novel": { title: "Web Novels", path: (page) => categoryPath("Web Novel", page), paged: true },
    fantasy: { title: "Fantasy", path: (page) => categoryPath("Fantasy", page), paged: true },
    romance: { title: "Romance", path: (page) => categoryPath("Romance", page), paged: true },
    action: { title: "Action", path: (page) => categoryPath("Action", page), paged: true },
  };
  // Genre tags that mark sexual / adult material, or that the site uses for it.
  const UNSAFE_GENRES = new Set([
    "adult", "adult content", "bdsm", "doujinshi", "ecchi", "erotic", "erotica", "explicit", "fetish", "harem", "hentai",
    "incest", "lolicon", "mature", "milf", "nsfw", "porn", "pornographic", "pornography", "r-18", "r18", "reverse harem",
    "sexual content", "sexual violence", "shotacon", "smut", "soft yaoi", "yaoi", "yaoi(bl)",
  ]);
  // Fail-closed text screen over title + summary (listings, details). Errs on the side of hiding.
  const UNSAFE_TEXT = new RegExp(
    "\\b(?:sex|sexual|sexually|sexy|porn\\w*|erotic\\w*|nsfw|hentai|r-?18|18\\+|smut\\w*|lust\\w*|seduc\\w*|nude|naked|"
    + "orgasm\\w*|incest\\w*|bdsm|fetish\\w*|milf|carnal|concubines?|succubus|succubi|virgin\\w*|breasts?|bitch|"
    + "dual cultivation|bed partner|aphrodisiac|rape\\w*|raping|molest\\w*|harem|slut\\w*|whore\\w*|prostitut\\w*|lewd|"
    + "ero|xxx)\\b",
    "i",
  );
  // Snapshot (19 Dec 2026) of novels the site files under its Erotica, Pornographic, Fetish, MILF, Harem, Reverse Harem,
  // Soft Yaoi, Yaoi, Doujinshi, Mature, Adult, Ecchi, Smut and Hentai genres. Listing cards only show a truncated tag list
  // (2 to 6 tags), so this snapshot hides known adult titles from listings; details/chapters/text still re-check the full tags.
  const BLOCKED_SNAPSHOT = [
    "A-Guide-to-a-Perfect-Death", "A-Lady-s-Tranquility", "Absolute-Advantage", "Admiral-in-the-Marvel-Universe",
    "Adorable-Baby-from-the-Sky-Mysterious-Husband", "After-Favorability-Is-Maxed", "Age-of-Empires-From-Scratch",
    "Amon-The-Legendary-Overlord",
    "An-Incompetent-Explorer-Who-Failed-to-Make-His-High-School-Debut-but-Mastered-Being-a-Human-Being",
    "Ancient-Eden", "Apocalypse-God-level-Zombie-Synthesis-System", "Arbor-Siluo-Depend-on-Each-Other",
    "Aromatic-Flesh", "As-An-Undead-Wizard-I-Summon-SSS-level-Undead-Disaster",
    "Ascending-the-Heavens-as-an-Evil-God", "Asked-you-to-write-a-book-not-to-confess-your-criminal-record",
    "At-The-End-Of-The-Hidden-Greenery", "Aunt-Qin-Save-Me", "Avalon-s-Dungeon",
    "Bannou-Murazukuri-Cheat-de-Otegaru-Slow-Life-Mura-desu-ga-Nani-ka", "Beast-of-the-Frozen-Night",
    "Because-I-ve-Been-Reincarnated-As-A-Girl-I-Just-Want-To-Do-Yuri-Things-But-Things-Aren-t-Going-Well",
    "Become-a-God-and-Join-the-Chat-Group", "Becoming-Invincible-Starts-With-Marrying-A-Wife",
    "Before-I-Died-I-Forcibly-Kissed-The-Heroine", "Being-a-Koi-in-a-Survival-Game",
    "Bestial-Wolf-Father-Snatches-Mommy", "Big-Data-Cultivation", "Can-t-Come-Back",
    "Citadel-for-All-The-Only-Unit-Angel-at-the-Start-of-the-Game", "Collecting-the-Male-Leads-First-Nights",
    "Confinement-King", "Crap-the-Villain-Is-Forced-to-Play-the-Role-of-the-Heroine",
    "Danjohi-ga-Bukkowareta-Sekai-no-Hito-to-Jinsei-wo-Koukanshimashita", "Death-Spiral-Infinite-Flow",
    "Demon-Lord-Priest-II", "Despite-Being-Pursued-As-a-Villain-All-The-Heroines-On-My-Side",
    "Do-Flowers-Bloom-in-the-Fallen-Land", "Doggone-Academy",
    "Doing-Something-with-my-Angel-Little-Sister-in-Another-World", "Domineering-Mr-CEO-and-His-Impudent-Love",
    "Douluo-Start-Invincible-From-Capturing-the-Goddess", "Duke-Is-This-Your-First-Time",
    "Eaten-By-The-Tyrant-I-Raised", "Entertaining-Into-Bitterness-Drama", "Esper-Harem-in-the-Apocalypse",
    "Even-If-It-s-Not-Love", "Fair-Trade", "Fantasy-Family-Simulator",
    "Farming-Happiness-Husband-Come-and-Plough-the-Fields", "Feng-Xing", "Flower-Master-in-the-City",
    "Flower-Stealing-Master", "Flowers-Are-Bait", "Flying-Dust", "For-You-In-The-Cage",
    "Former-Cannon-Fodder-s-Self-help-Manual", "Given-A-Second-Chance-Time-for-Revenge", "God-level-Perspective",
    "Godly-Base", "Have-You-Ever-Met-Such-a-Cold-Author", "He-Lived-Like-You", "Healer", "Heaven-Defying-Supreme",
    "Heavenly-Court-s-Strongest-Loose-Immortal",
    "Hellmode-A-Hardcore-Gamer-Becomes-Peerless-in-Another-World-with-Retro-Game-Settings",
    "Hidden-identities-of-the-AI-Heiress", "Hide-Your-Identities-Or-Inherit-Millions", "High-School-Hack-and-Slash",
    "Hongmeng-System-Shuttles-Through-the-World", "How-the-Sidekick-Prince-Lives-Again",
    "How-to-Avoid-Becoming-a-Vicious-Step-Mother", "How-to-Tame-My-Beastly-Husband", "I-Became-An-Academy-Spearman",
    "I-Became-The-Stepmother-Of-An-Irrevocable-Dark-Family", "I-Built-a-Territory-in-Ancient-Times",
    "I-Didn-t-Tame-The-Beastly-Duke", "I-Don-t-Need-A-Husband", "I-Fell-for-the-Temptation-of-the-Evil-Crown-Prince",
    "I-Get-A-Random-New-Occupation-Every-Week", "I-Just-Won-x27-t-Play-By-The-Book",
    "I-Own-a-Funeral-Home-Live-Stream-Following-Other-Streamers-and-Shock-the-Entire-Internet",
    "I-Quit-Being-The-Devoted-Supporting-Male-Character", "I-Ran-Away-After-I-Online-dated-the-Slag-Marshal",
    "I-Really-Want-to-Sleep-Until-I-Wake-Up-Naturally",
    "I-Rely-on-Wilderness-Survival-Live-Broadcast-to-Become-Popular-Across-the-Stars", "I-Should-Have-Just-Died",
    "I-Started-As-A-Novel-Villain", "I-Started-To-Gain-Sentience-In-An-Eroge",
    "I-Stole-the-Child-of-My-War-Mad-Husband", "I-Transmigrated-As-A-Prison-Guard-And-Suppressed-The-Princess",
    "I-Transmigrated-Into-a-Novel-and-Became-the-Vicious-Stepmother-of-Five-Cute-Babies", "I-Want-to-Hear-Your-Voice",
    "I-Was-Possessed-By-An-Unknown-Manga", "I-Was-Trapped-on-the-Same-Day-For-100-000-Years", "I-m-Against-the-World",
    "I-m-Crashing-and-Shooting-Crash-Three",
    "I-m-Having-Trouble-With-a-High-School-Girl-I-Meet-on-the-Commuter-Train-Who-for-Some-Reason-Has-Taken-a-Liking-to-Me",
    "I-m-In-Trouble-Because-My-Husband-Is-So-Cute", "I-m-Leveling-Up-Too-Quickly",
    "I-m-Not-Interested-In-The-Main-Characters", "I-m-Trapped-in-a-Bloody-Reverse-Harem-Game",
    "I-m-a-Straight-Man-in-BL-Love", "I-m-the-Only-Stabilizer-for-the-Yandere-Male-Lead-in-the-BL-Novel",
    "I-ve-Been-Reincarnated-as-a-Villainous-Aristocrat-Who-Tries-To-Steal-Women-From-the-Protagonist-in-an-Erotic-Fantasy-Novel-and-I-m-Trying-To-Live-an-Honest-Life-but-I-Steals-Every-Single-Woman-From-the-Protagonist-Why",
    "Ice-God-and-The-Lady", "If-I-Can-t-Save-You-I-d-Rather-Die", "If-I-Disobey-the-Duke",
    "If-They-Get-Obsessed-I-m-Doomed", "In-the-Middle-of-The-Night-in-the-Duke-s-Residence",
    "Inside-An-Ad-t-Game-As-A-Former-Hero", "Inside-An-Adult-Game-As-A-Former-Hero",
    "It-s-Hard-To-Fall-In-Love-with-a-Senior",
    "Just-Been-Repented-By-the-Super-Diva-and-Blocked-the-Door-with-Her-Baby",
    "Just-to-Sweep-the-Entertainment-Industry", "Kidnapped-Dragons", "Kill-This-Marriage",
    "Kiraware-Y-sha-ni-Tensei-Shitanode-Aisare-Y-sha-o-Mezashimasu", "Konoha-Hypocrite", "Legend-of-the-Great-Sage",
    "Limited-Possession", "Lingering-Doting-Marriage-Big-Boss-Little-Sweet-Heart",
    "Logging-10-000-Years-into-the-Future", "Lord-of-Mysteries-2-nbsp-Circle-of-Inevitability",
    "Love-After-a-Steamy-Affair", "Love-Letter-From-The-Future", "MMORPG-The-Almighty-Ring",
    "Madam-Li-s-Identity-Is-Exposed-Again", "Magic-System-in-a-Parallel-World", "Make-It-Impossible-To-Run-Away",
    "Marrying-The-Villain", "Marvel-Plane-Trader", "Master-May-I-Suck-It-Up",
    "Masters-Are-You-Going-To-Imprison-My-Sister", "My-Beautiful-Group-of-Girls",
    "My-Billionaire-Exhusband-Grovels-Me-After-Divorce", "My-CEO-Husband-Has-Some-Issues",
    "My-Dear-Grand-Duke-on-a-Leash", "My-Ex-Husband-Became-The-Male-Lead", "My-Ex-Husband-Is-Proposing-Again",
    "My-Gorgeous-Wife", "My-Iyashikei-Game", "My-Loyal-Husband-After-Our-Divorce", "My-Omega-Superior-Has-a-Tail",
    "My-Second-Life-As-A-Secretary", "My-Sweet-and-Charming-Wife",
    "My-System-is-Always-Trying-To-Force-Me-To-Confess", "My-Wife-Is-A-Miracle-Doctor-In-The-80s",
    "My-legendary-class-is-Husband-Of-Deathwill-Sisters", "Mystery-Hunter", "Natural-Disaster-Apocalypse",
    "Necromancer-Survival", "Not-Knowing-The-Betrayal-Of-That-Day", "Odalisque",
    "Omniscient-First-Person-s-Viewpoint", "One-Birth-Two-Treasures-The-Billionaire-x27-s-Sweet-Love",
    "One-Hundred-Years-As-An-Extra", "Overlord-Light-Novel", "Paper-Plane", "Perfect-Encounter",
    "Please-Be-Patient-Grand-Duke", "Please-Be-Quiet-And-Take-Off-Your-Something",
    "Please-I-Really-Didn-t-Want-To-Fall-in-Love-With-My-Master", "Princess-Sherry-s-Tale",
    "Pseudo-Resident-s-Illegal-Stay-in-Another-World", "Public-Enemy",
    "Quick-Transmigration-After-Villain-Reaches-Full-Level",
    "Quick-Transmigration-All-the-Supporting-Male-Leads-Are-Mine",
    "Quick-Transmigration-the-Male-Lead-is-Not-Easy-to-Top", "Raiders-Counterattack-Quick-Transmigration",
    "Rebirth-I-Made-a-Comeback-in-Showbiz", "Rebirth-The-Return-of-the-Great", "Rebirth-of-the-Nameless-Immortal-God",
    "Reboot-Immortality-Cultivation-Era", "Reborn-Mistress-Scumbag-Manual", "Reborn-as-Mr-CEO-s-Fat-Wife",
    "Reincarnated-as-the-Demon-King-x27-s-Son",
    "Reincarnated-in-the-Mastermind-of-the-Story-evolving-Magic-Swords-and-Game-Knowledge-to-Defeat-Everything",
    "Rivals-of-Rebirth", "S-Class-Dungeon-s-Mistress", "S-ave-Harem-in-the-Labyrinth-of-the-Other-World-LN",
    "Saenai-Boku-ga-Kimi-no-Heya-de-Shiteiru-Koto-wo-Kurasumeito-ha-Dare-mo-Shiranai", "Sage-of-Humanity", "Saintess",
    "Savage-Forest", "Scheme-of-the-Official-Descendant", "Secret-Private-Life-of-the-Villainous-Grand-Duke",
    "Secretly-Meeting-With-My-Boss", "Seeker-of-First-Light", "Selling-the-Main-Character-s-Shares",
    "Senior-Brother-One-is-Too-Unscrupulous", "She-s-The-Protagonist-s-Sister", "Shuraba-Player", "Si-Tian-Guan",
    "Single-Dog-Ending-System", "So-Fragrant-Quick-Transmigration", "Solo-Swordmaster",
    "Someday-Will-I-Be-The-Greatest-Alchemist", "Soul-Land-V-Douluo-Dalu-Rebirth-of-Tang-San",
    "Star-Slaying-Swordsman", "Starting-as-a-Son-in-law-to-Establish-an-immortal-Family",
    "Stepping-on-the-Demoness-to-become-the-strongest", "Stigma-Effect", "Story-of-The-Ancient-Demon-King",
    "Stranger", "Strongest-Necromancer-Of-Heaven-x27-s-Gate", "Su-Yiwen-Lingzhao",
    "Substitute-Bride-s-Husband-Is-An-Invisible-Rich-Man", "Success-Oriented-Guide", "Supreme-Harem-God-System",
    "Surgery-Godfather", "Swallowed", "Swear-Fealty-To-Me-My-Subjects", "Sword-King-In-A-Women-s-World",
    "Sword-Slaying-The-Heavens", "Taming-The-Villainesses", "Tangling-with-the-Western-Commander",
    "Thank-You-For-Being-Trash", "That-s-a-Misunderstanding-I-Really-Don-t-Show-Any-Affection-Towards-the-Master",
    "The-Bored-Immortal",
    "The-Case-When-I-Created-A-Secret-Society-of-Darkness-Because-I-Reincarnated-As-A-Villain-But-For-Some-Reason-It-Became-My-Harem",
    "The-Days-When-I-Can-t-Sleep-at-Night-Because-I-m-Loved-by-a-Yandere-Woman",
    "The-Demons-In-the-Reverse-Harem-Game-Are-Obsessed-With-Me", "The-Duchess-and-the-Devil",
    "The-Duchess-s-Dangerous-Love-Life", "The-Eldest-Martial-Sister-Gave-Up-Treatment",
    "The-Evil-Witch-Tames-the-Mad-Devil", "The-Fake-Saint-of-a-Reverse-Harem-Game",
    "The-Great-Mage-Returns-After-4000-Years-Web-Novel-KR", "The-Hero-is-Crazy-About-Me",
    "The-Hunter-Who-Does-Not-Age-Is-So-Strong", "The-Imbecile-Lord-Is-Married-to-Five-Beautiful-Goddess",
    "The-Last-Gentleman", "The-Leisurely-Life-of-Infinite-Gods", "The-Luckiest-Dumb-Doctor",
    "The-Maid-In-The-Reverse-Harem-Game-Wants-To-Quit", "The-Main-Heroines-are-Trying-to-Kill-Me",
    "The-Marquis-Is-Innocent", "The-Master-s-Mask-Unveiled-Again", "The-Most-Generous-Master-Ever",
    "The-Necromancer-is-amassing-troops-like-crazy-in-the-apocalypse",
    "The-Obsessive-Male-Leads-Want-to-Eat-Me-Alive", "The-Pet-s-Temptation", "The-Predator-s-Contract-Partner",
    "The-Princess-Bedroom-Doll", "The-Reason-for-Marriage",
    "The-Reincarnated-Villain-Makes-The-Heroines-Tearfully-Beg-for-Forgiveness", "The-Saintess-Wants-To-Runaway",
    "The-Self-Proclaimed-Normal-Guy-of-The-S-Class-Academy", "The-Situation-in-Her-Bed",
    "The-Squishy-Swordsman-with-Zero-Attack-Power", "The-Story-Is-Not-Over-Yet", "The-Strongest-Qi-Refiner",
    "The-Substitute-Bride-Is-Adored-by-the-Clumsy-Margrave", "The-Substitute-Bride-and-the-Cripple",
    "The-Tale-of-Hero-Alice-s-Social-Death", "The-Tamed-Heiress", "The-Trash-Wants-to-Live",
    "The-Tsunami-That-Broke-My-Wall", "The-Tyrant-Covets-The-S-ave", "The-Tyrant-s-Last-Doll",
    "The-Wealthy-and-Influential-Fianc-Has-the-Ability-to-Read-Minds",
    "The-Whole-Country-Follows-Me-Into-the-World-of-Gods-and-Demons", "The-Witch-Hunter-System",
    "The-Witch-of-the-Cyberpunk-Era", "The-World-Is-Ending-And-I-Am-Surrounded-By-Female-Zombies",
    "There-s-Something-Wrong-With-This-Account", "They-Are-Not-Human", "They-are-Chasing-Me",
    "Things-to-Do-During-the-Day", "This-Book-is-Not-Available-for-Subscription-Under-the-Age-of-18",
    "Thundercloud-Rainstorm", "To-My-Sweet-Villain", "To-You-Who-Will-Kill-Me",
    "To-achieve-immortality-I-cultivate-using-Qi-Luck", "To-the-Love-of-My-Life", "Try-Begging",
    "Try-Crying-Prettier", "Tyrannical-Wang-s-Beloved-Wife", "Tyranny-of-Steel", "Undercover-Infiltration-Duchess",
    "Unlimited-Bloodstone", "Vampire-x27-s-Slice-Of-Life", "Van-Gogh-Reborn", "Virtual-Alpha-and-I",
    "Vivian-s-Circumstances", "Void-Evolution-System", "We-re-in-a-Contract-Marriage-But-I-ve-Imprinted",
    "Weed-The-One-s-Gardener", "When-I-Loved-You",
    "When-My-Wife-Cheated-On-Me-I-Went-Back-To-My-College-Days-I-m-A-Sparkling-Adolescent-Irresistible-With-My-Married-Life-Experience-And-Yet-Somehow-My-Young-Wife-Missed-Me",
    "When-the-Mad-Emperor-Suddenly-Becomes-Sweet", "Who-Stole-The-Empress",
    "Why-Are-You-Crying-Because-I-Married-Your-Mom-After-You-Broke-up-with-Me", "Why-Can-t-You-Eat",
    "Why-Did-I-Have-to-Enroll", "Why-must-the-devil-be-Defeated", "You-Are-My-Starlight",
    "Young-Master-Feng-Your-Lady-Has-Stunned-the-World", "Your-Majesty-Please-Don-t-Kill-Me-Again",
    "Your-Majesty-is-Annoying", "Zhan-Yue", "original/id-206055", "original/id-208100", "original/id-220143",
    "original/id-229466", "original/id-230214", "original/id-231119", "original/id-231214", "original/id-231796",
    "original/id-233215", "original/id-233721", "original/id-233827", "original/id-234052", "original/id-234105",
    "original/id-235505", "original/id-235576", "original/id-235644", "original/id-236580", "original/id-236622",
    "original/id-237069", "original/id-237625", "original/id-237707", "original/id-239352", "original/id-239881",
    "original/id-240043", "original/id-240147", "original/id-240288", "original/id-240875", "original/id-241009",
    "original/id-241414", "original/id-241417", "original/id-241918", "original/id-242452", "original/id-242683",
    "original/id-243321", "original/id-243433", "original/id-243822", "original/id-244559", "original/id-245030",
    "original/id-245155", "original/id-245474", "original/id-245991", "original/id-246274", "original/id-247551",
    "original/id-247809", "original/id-249500", "original/id-249507", "original/id-249619", "original/id-249771",
    "original/id-250347", "original/id-250373", "original/id-250374", "original/id-251089", "original/id-251203",
    "original/id-251547", "original/id-251684", "original/id-251776", "original/id-251782", "original/id-251878",
    "original/id-251898", "original/id-252101", "original/id-252298", "original/id-252300", "original/id-252565",
    "original/id-252848", "original/id-253173", "original/id-253556", "original/id-253778", "original/id-253811",
    "original/id-254826", "original/id-255509", "original/id-255622", "original/id-255649", "original/id-256562",
    "original/id-256566", "original/id-256842", "original/id-258279", "original/id-258613", "original/id-258918",
    "original/id-259539", "original/id-259594", "original/id-260092", "original/id-260559", "original/id-261954",
    "original/id-262272", "original/id-262273", "original/id-265100", "original/id-266036", "original/id-266092",
    "original/id-266211", "original/id-266934", "original/id-267264", "original/id-267740", "original/id-267963",
    "original/id-268339", "original/id-268736", "original/id-268757", "original/id-268884", "original/id-269565",
    "original/id-270121", "original/id-270953", "original/id-272123", "original/id-272441", "original/id-273990",
    "original/id-274165", "original/id-274171", "original/id-274172", "original/id-274353", "original/id-274421",
    "original/id-274971", "original/id-275295", "original/id-275814", "original/id-275851", "original/id-275908",
    "original/id-276299", "original/id-276927", "original/id-277612", "original/id-277873", "original/id-278659",
    "original/id-278764", "original/id-279004", "original/id-280015", "original/id-281206", "original/id-281273",
    "original/id-281961", "original/id-282023", "original/id-282915", "original/id-282988", "original/id-283267",
    "original/id-283386", "original/id-283395", "original/id-283488", "original/id-284178", "original/id-285247",
    "original/id-285526", "original/id-285665", "original/id-286154", "original/id-286374", "original/id-286469",
    "original/id-286599", "original/id-286617", "original/id-286847",
  ];
  const responseCache = new Map();
  const verifiedBooks = new Set();
  const chapterBooks = new Map();
  let nextRequestAt = 0;

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', hellip: "...", ndash: "-", mdash: "-", rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"' };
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

  function attribute(tag, name) {
    const match = String(tag || "").match(new RegExp(`\\b${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, "i"));
    return match ? decodeEntities(match[2].trim()) : "";
  }

  function strictEncode(segment) {
    return encodeURIComponent(segment).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  function categoryPath(name, page) {
    const base = name.split(" ").map(strictEncode).join("+");
    return page > 1 ? `/category/${base}_${page}.html` : `/category/${base}.html`;
  }

  function imageURL(value) {
    const input = String(value || "").trim();
    if (!input || /default_pic/.test(input)) return "";
    try {
      const url = new URL(input, BASE_URL);
      if (url.protocol !== "https:" || (url.hostname !== "novelcool.com" && !url.hostname.endsWith(".novelcool.com"))) return "";
      return url.toString();
    } catch (_) {
      return "";
    }
  }

  // Book ids are the path below /novel/ without ".html": "Name-Of-Book" or "original/id-123".
  function normalizeBookID(value) {
    let input = String(value || "").trim();
    const fromURL = input.match(/^(?:https:\/\/www\.novelcool\.com)?\/?novel\/(.+?)(?:\.html)?(?:[?#].*)?$/i);
    if (fromURL) input = fromURL[1];
    input = input.replace(/\.html$/i, "").replace(/^\/+|\/+$/g, "");
    const segments = input.split("/");
    if (segments.length < 1 || segments.length > 2) throw new Error("Invalid NovelCool book identifier.");
    const decoded = segments.map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch (_) {
        throw new Error("Invalid NovelCool book identifier.");
      }
    });
    if (decoded.some((segment) => !segment || segment.length > 240 || /[\u0000-\u001f\s/\\?#]/.test(segment) || segment === "." || segment === "..")) {
      throw new Error("Invalid NovelCool book identifier.");
    }
    if (decoded.length === 2 && decoded[0] !== "original") throw new Error("Invalid NovelCool book identifier.");
    return decoded.map(strictEncode).join("/");
  }

  let blockedSet = null;
  function isBlockedBook(id) {
    if (!blockedSet) {
      blockedSet = new Set();
      for (const entry of BLOCKED_SNAPSHOT) {
        try {
          blockedSet.add(normalizeBookID(entry).toLowerCase());
        } catch (_) {
          // Ignore malformed snapshot entries.
        }
      }
    }
    return blockedSet.has(String(id).toLowerCase());
  }

  function bookURL(id) {
    return `${BASE_URL}/novel/${id}.html`;
  }

  // Chapter ids are "<slug>/<numeric id>"; the numeric id alone selects the chapter on the site.
  function normalizeChapterID(value) {
    const input = String(value || "").trim();
    const match = input.match(/(?:https:\/\/www\.novelcool\.com)?\/?(?:chapter\/)?([^/?#\s]{1,240})\/([0-9]{1,12})\/?(?:\.html)?(?:[?#].*)?$/i);
    if (!match) throw new Error("Invalid NovelCool chapter identifier.");
    let slug;
    try {
      slug = strictEncode(decodeURIComponent(match[1]));
    } catch (_) {
      throw new Error("Invalid NovelCool chapter identifier.");
    }
    return { slug, number: match[2], id: `${slug}/${match[2]}` };
  }

  function isChallengePage(body) {
    const page = String(body || "").toLowerCase();
    const head = page.match(/<head\b[\s\S]*?<\/head>/i)?.[0] || page.slice(0, 16 * 1024);
    return /<title\b[^>]*>[\s\S]*?(?:just a moment|attention required|checking your browser|access denied)/i.test(head)
      || /cf-chl-|cf-turnstile|challenge-platform|verify you are human/i.test(head);
  }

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

  function cachedResponse(url) {
    if (!responseCache.has(url)) return "";
    const value = responseCache.get(url);
    responseCache.delete(url);
    responseCache.set(url, value);
    return value;
  }

  function cacheResponse(url, body) {
    if (responseCache.has(url)) responseCache.delete(url);
    responseCache.set(url, body);
    while (responseCache.size > MAX_CACHED_RESPONSES) responseCache.delete(responseCache.keys().next().value);
  }

  async function request(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error("NovelCool requires the fetchv2 bridge.");
    if (!/^https:\/\/www\.novelcool\.com\//.test(url)) throw new Error("NovelCool request host is not allowed.");
    if (options.cacheable !== false) {
      const cached = cachedResponse(url);
      if (cached) return cached;
    }
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1000 * attempt);
      try {
        await waitForRequestSlot();
        const response = await globalThis.fetchv2(
          url,
          { ...DEFAULT_HEADERS, ...(options.headers || {}) },
          "GET",
          null,
          { followRedirects: true, maxBytesHint: options.maxBytesHint || 4 * 1024 * 1024, responseClass: "html" },
        );
        const status = Number(response && response.status);
        if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
          lastError = new Error(`NovelCool request failed with HTTP ${status || "error"}.`);
          if (!RETRYABLE_STATUS.has(status)) break;
          continue;
        }
        if (response.bodyDropped) throw new Error("NovelCool response exceeded the app size limit.");
        const body = await responseText(response);
        if (!body) throw new Error("NovelCool returned an empty response.");
        if (isChallengePage(body)) throw new Error("NovelCool requires browser verification.");
        if (options.cacheable !== false) cacheResponse(url, body);
        return body;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (/size limit|browser verification/.test(lastError.message)) throw lastError;
      }
    }
    throw lastError || new Error("NovelCool request failed.");
  }

  function genreIsUnsafe(genre) {
    const value = String(genre || "").trim().toLowerCase();
    return UNSAFE_GENRES.has(value) || /\b(?:erotic|porn|hentai|smut|nsfw|sexual|yaoi|harem)/.test(value);
  }

  // Fail-closed: unknown (no genre tags) or any unsafe signal hides the title.
  function isAllowed(title, genres, description) {
    if (!genres || !genres.length) return false;
    if (genres.some(genreIsUnsafe)) return false;
    if (UNSAFE_TEXT.test(String(title || ""))) return false;
    if (UNSAFE_TEXT.test(String(description || ""))) return false;
    return true;
  }

  function parseListing(html) {
    const items = [];
    const seen = new Set();
    const parts = String(html || "").split(/<div\b[^>]*class="book-item"[^>]*>/i).slice(1);
    for (const card of parts) {
      if (!/book-type-novel/.test(card)) continue;
      const href = card.match(/<a\b[^>]*href="(https:\/\/www\.novelcool\.com\/novel\/[^"]+?\.html)"/i)?.[1];
      if (!href) continue;
      let id;
      try {
        id = normalizeBookID(href);
      } catch (_) {
        continue;
      }
      if (seen.has(id) || isBlockedBook(id)) continue;
      const title = decodeEntities(card.match(/class="book-pic"[^>]*\btitle="([^"]*)"/i)?.[1] || "").trim()
        || stripHTML(card.match(/<div\b[^>]*itemprop="name"[^>]*>([\s\S]*?)<\/div>/i)?.[1]);
      const genres = [...card.matchAll(/class="book-tag">([^<]*)</gi)].map((match) => decodeEntities(match[1]).trim()).filter(Boolean);
      const description = stripHTML(card.match(/class="book-summary-content"[^>]*>([\s\S]*?)<\/div>/i)?.[1]);
      if (!title || !isAllowed(title, genres, description)) continue;
      const imageTag = card.match(/<img\b[^>]*>/i)?.[0] || "";
      const image = imageURL(attribute(imageTag, "cover_url") || attribute(imageTag, "src"));
      seen.add(id);
      items.push({ id, href: bookURL(id), title, image });
    }
    return items;
  }

  function pageCount(html) {
    const match = String(html || "").match(/page-nav-center-num[^>]*>\s*([0-9]+)\s*\/\s*([0-9]+)/i);
    return match ? { current: Number(match[1]), total: Number(match[2]) } : null;
  }

  function hasNextPage(html) {
    const pages = pageCount(html);
    return Boolean(pages && pages.current < pages.total);
  }

  function assertListing(html, what) {
    if (!/book-list|book-item|no result for your search/i.test(html)) throw new Error(`NovelCool ${what} did not look like a listing.`);
  }

  async function searchResults(query, page = 1) {
    const text = String(query || "").trim();
    const requestedPage = Math.max(1, Math.floor(Number(page) || 1));
    if (!text || text.startsWith("__feed:")) {
      const feedID = text.startsWith("__feed:") ? text.slice(7) : "popular";
      return feedPage(feedID, requestedPage);
    }
    const encoded = encodeURIComponent(text.slice(0, 120)).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    let current = requestedPage;
    for (let attempt = 0; attempt < MAX_EMPTY_SEARCH_PAGES; attempt += 1) {
      const html = await request(`${BASE_URL}/search?name=${encoded}${current > 1 ? `&page=${current}` : ""}`);
      assertListing(html, "search");
      const items = parseListing(html);
      const more = hasNextPage(html);
      // Search mixes manga and novels; skip pages that held only manga or hidden titles.
      if (items.length || !more) return { items, hasMore: more, page: current };
      current += 1;
    }
    return { items: [], hasMore: true, page: current };
  }

  async function feedPage(feedID, page) {
    const feed = FEEDS[String(feedID || "").toLowerCase()] || FEEDS.popular;
    const html = await request(`${BASE_URL}${feed.path(page)}`);
    assertListing(html, "feed");
    if (!feed.paged && page > 1) return { items: [], hasMore: false };
    return { items: parseListing(html), hasMore: feed.paged && hasNextPage(html) };
  }

  function firstMatch(html, pattern) {
    return String(html || "").match(pattern)?.[1] || "";
  }

  function parseDetails(html, id) {
    if (!/class="bookinfo-module"|bookinfo-title/.test(html)) throw new Error("NovelCool title page is unavailable (removed or redirected).");
    if (!/book-type-novel/.test(html)) throw new Error("NovelCool title is not a novel.");
    const title = stripHTML(firstMatch(html, /<h1\b[^>]*class="bookinfo-title"[^>]*>([\s\S]*?)<\/h1>/i));
    const author = stripHTML(firstMatch(html, /<span\b[^>]*itemprop="creator"[^>]*>([\s\S]*?)<\/span>/i));
    const cates = firstMatch(html, /<div\b[^>]*class="bk-cates"[^>]*>([\s\S]*?)<div class="for-pc">/i) || html;
    const genres = [...cates.matchAll(/<span\b[^>]*itemprop="keywords"[^>]*>([\s\S]*?)<\/span>/gi)]
      .map((match) => stripHTML(match[1]))
      .filter((genre, index, all) => genre && all.indexOf(genre) === index);
    const status = stripHTML(firstMatch(cates, /<div class="bk-cate-item bk-cate-type1[^"]*">\s*<a\b[^>]*>([\s\S]*?)<\/a>/i));
    const description = stripHTML(firstMatch(html, /<div class="bookinfo-summary">\s*<span\b[^>]*itemprop="description"[^>]*>([\s\S]*?)<\/span>\s*<\/div>/i));
    const image = imageURL(attribute(html.match(/<img\b[^>]*class="bookinfo-pic-img"[^>]*>/i)?.[0], "src"));
    if (!title) throw new Error("NovelCool details had no title.");
    if (isBlockedBook(id)) throw new Error("NovelCool title is unavailable under the module safety filter.");
    if (!isAllowed(title, genres, description)) throw new Error("NovelCool title is unavailable under the module safety filter.");
    verifiedBooks.add(id);
    return {
      id,
      href: bookURL(id),
      title,
      author,
      status,
      image,
      description: description === "N/A" ? "" : description,
      genres,
    };
  }

  async function loadBook(value) {
    const id = normalizeBookID(value);
    const html = await request(bookURL(id), { maxBytesHint: 16 * 1024 * 1024 });
    return { id, html, details: parseDetails(html, id) };
  }

  async function extractDetails(id) {
    return (await loadBook(id)).details;
  }

  function parseChapters(html, id) {
    if (/class="chapter-item-list-nohint"/i.test(html) && !/<div\b[^>]*class="chapter-item-list"/i.test(html)) return [];
    const start = html.search(/<div\b[^>]*class="chapter-item-list"/i);
    if (start < 0) throw new Error("NovelCool chapter list was not found.");
    const end = html.indexOf('class="bookinfo-recommend', start);
    const region = html.slice(start, end > start ? end : undefined);
    const chapters = [];
    const seen = new Set();
    const pattern = /<div\b[^>]*class="chp-item"[^>]*>\s*<a\b([^>]*)>([\s\S]*?)<\/a>\s*<\/div>/gi;
    for (const match of region.matchAll(pattern)) {
      const href = attribute(`<a ${match[1]}>`, "href");
      let reference;
      try {
        reference = normalizeChapterID(href.replace(/^https:\/\/www\.novelcool\.com/, ""));
      } catch (_) {
        continue;
      }
      if (seen.has(reference.id)) continue;
      seen.add(reference.id);
      const title = stripHTML(match[2].match(/class="chapter-item-headtitle"[^>]*>([\s\S]*?)<\/span>/i)?.[1]) || attribute(`<a ${match[1]}>`, "title");
      const date = stripHTML(match[2].match(/class="chapter-item-time"[^>]*>([\s\S]*?)<\/span>/i)?.[1]);
      chapters.push({ id: reference.id, href: `${BASE_URL}/chapter/${reference.slug}/${reference.number}/`, title, date });
    }
    if (!chapters.length) throw new Error("NovelCool chapter list was empty.");
    // The site lists newest first; the reader wants reading order.
    chapters.reverse();
    return chapters.map((chapter, index) => {
      chapterBooks.set(chapter.id, id);
      const parsed = Date.parse(`${chapter.date} UTC`);
      const entry = { id: chapter.id, href: chapter.href, number: index + 1, title: chapter.title || `Chapter ${index + 1}`, language: "en" };
      if (Number.isFinite(parsed) && parsed > 0 && parsed < Date.now() + 86400000) entry.releaseDate = new Date(parsed).toISOString();
      return entry;
    });
  }

  async function extractChapters(value) {
    const { id, html } = await loadBook(value);
    const declared = Number(html.match(/Chapters\s+([0-9]+)<\/div>/i)?.[1] || 0);
    const chapters = parseChapters(html, id);
    if (declared && chapters.length < declared) throw new Error("NovelCool chapter list was incomplete.");
    return chapters;
  }

  function paragraphsFrom(html) {
    const start = html.search(/<p\b[^>]*class="chapter-start-mark"[^>]*>\s*<\/p>/i);
    if (start < 0) throw new Error("NovelCool chapter text was unavailable.");
    const rest = html.slice(start);
    const endIndex = rest.search(/<p\b[^>]*class="chapter-end-mark/i);
    const region = (endIndex > 0 ? rest.slice(0, endIndex) : rest)
      .replace(/<script\b[\s\S]*?<\/script>/gi, "")
      .replace(/<div\b[^>]*class="bookinfo-share"[\s\S]*?<\/div>\s*<\/div>/gi, "");
    const paragraphs = [...region.matchAll(/<p\b(?![^>]*chapter-start-mark)[^>]*>([\s\S]*?)<\/p>/gi)]
      .map((match) => stripHTML(match[1]))
      .filter(Boolean);
    if (paragraphs.length) return paragraphs;
    return stripHTML(region.replace(/<p\b[^>]*class="chapter-start-mark"[^>]*>\s*<\/p>/i, "")).split("\n").map((line) => line.trim()).filter(Boolean);
  }

  async function extractText(reference) {
    const chapter = normalizeChapterID(reference);
    const html = await request(`${BASE_URL}/chapter/${chapter.slug}/${chapter.number}/`, { cacheable: false, maxBytesHint: MAX_TEXT_BYTES });
    const novelHref = html.match(/href="((?:https:\/\/www\.novelcool\.com)?\/novel\/[^"]+?\.html)"/i)?.[1];
    if (!novelHref) throw new Error("NovelCool chapter did not name its novel.");
    const bookID = normalizeBookID(novelHref);
    if (!verifiedBooks.has(bookID)) {
      // Not vetted this session (e.g. chapter opened directly): run the same safety filter first.
      await loadBook(bookID);
    }
    const paragraphs = paragraphsFrom(html);
    const text = paragraphs.join("\n\n").trim();
    if (!text) throw new Error("NovelCool chapter text was empty.");
    if (new TextEncoder().encode(text).byteLength > MAX_TEXT_BYTES) throw new Error("NovelCool chapter text exceeds the app size limit.");
    const title = stripHTML(html.match(/<h2\b[^>]*class="chapter-title[^"]*"[^>]*>([\s\S]*?)<\/h2>/i)?.[1]).replace(/\s+/g, " ");
    return { title: title || `Chapter ${chapter.number}`, content: text };
  }

  async function discoveryHome() {
    // "popular" stays a feed, but the site's popular page lists many removed titles, so the home screen uses live categories.
    const ids = ["web-novel", "fantasy"];
    const sections = [];
    for (const id of ids) {
      const page = await feedPage(id, 1);
      sections.push({ id, title: FEEDS[id].title, items: page.items });
    }
    return { sections };
  }

  async function discoveryFeed(feedID, page = 1) {
    const id = String(feedID || "").toLowerCase();
    return feedPage(FEEDS[id] ? id : "popular", Math.max(1, Math.floor(Number(page) || 1)));
  }

  globalThis.SynthetiqModule = { searchResults, extractDetails, extractChapters, extractText, discoveryHome, discoveryFeed };
  globalThis.searchResults = searchResults;
  globalThis.extractDetails = extractDetails;
  globalThis.extractChapters = extractChapters;
  globalThis.extractText = extractText;
  globalThis.discoveryHome = discoveryHome;
  globalThis.discoveryFeed = discoveryFeed;
})();
