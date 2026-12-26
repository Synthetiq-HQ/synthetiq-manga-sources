"use strict";

// Magus Manga (English scanlation reader) - public JSON API behind the site.
//   GET /series?page&perPage&sort&genres&genreMatch   listings (no genres on items)
//   GET /series/search?q&page&perPage                 search   (no genres on items)
//   GET /series/<slug>                                title page data
//   GET /series/<slug>/chapters?page&perPage          chapter list with prices
//   GET /series/<slug>/chapters/<chapter>             page images (empty when unpaid)
(() => {
  const NAME = "Magus Manga";
  const BASE_URL = "https://magustoon.org";
  const API_URL = "https://api.magustoon.org/api/v1";
  const MEDIA_PATTERN = /^https:\/\/media\.magustoon\.org\//i;
  const HEADERS = { Accept: "application/json", Referer: `${BASE_URL}/` };
  const IMAGE_HEADERS = { Accept: "image/avif,image/webp,image/*,*/*", Referer: `${BASE_URL}/` };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 3;
  const MIN_REQUEST_SPACING = 1000;
  const GET_CACHE_TTL = 45_000;
  const PAGE_SIZE = 40;
  const CHAPTER_PAGE_SIZE = 100;
  const MAX_CHAPTER_PAGES = 20;
  const getCache = new Map();
  const seenByQuery = new Map();
  let lastRequestAt = 0;

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"', rsquo: "\u2019", lsquo: "\u2018", hellip: "\u2026", ndash: "\u2013", mdash: "\u2014", ldquo: "\u201c", rdquo: "\u201d" };
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_, decimal) => String.fromCodePoint(parseInt(decimal, 10)))
      .replace(/&([a-z]+);/gi, (match, name) => named[name.toLowerCase()] || match);
  }

  function stripHTML(value) {
    return decodeEntities(String(value || "").replace(/<br\s*\/?\s*>|<\/p>/gi, "\n").replace(/<[^>]+>/g, " "))
      .replace(/[ \t\u00a0]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }

  async function responseText(response) {
    if (typeof response.text === "function") {
      const value = await response.text();
      if (typeof value === "string") return value;
    }
    return typeof response.body === "string" ? response.body : "";
  }

  async function getJSON(path) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error(`${NAME} requires the fetchv2 bridge.`);
    const url = `${API_URL}${path}`;
    const cached = getCache.get(url);
    if (cached && Date.now() - cached.at < GET_CACHE_TTL) return cached.data;
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1500 * (attempt - 1));
      const spacingWait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
      if (spacingWait > 0) await sleep(spacingWait);
      lastRequestAt = Date.now();
      let response = null;
      try {
        response = await globalThis.fetchv2(url, { ...HEADERS }, "GET", null, {
          followRedirects: true, maxBytesHint: 4 * 1024 * 1024, responseClass: "json",
        });
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        continue;
      }
      const status = Number(response && response.status);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        lastError = new Error(`${NAME} request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) throw new Error(`${NAME} response was dropped: ${response.dropReason || "size policy"}.`);
      const body = await responseText(response);
      if (!body) {
        lastError = new Error(`${NAME} returned an empty response.`);
        continue;
      }
      let data = null;
      try { data = JSON.parse(body); } catch (_) {
        throw new Error(`${NAME} returned a page instead of data (a bot check or an outage).`);
      }
      if (getCache.size >= 16) getCache.delete(getCache.keys().next().value);
      getCache.set(url, { at: Date.now(), data });
      return data;
    }
    throw lastError || new Error(`${NAME} request failed.`);
  }

  function encodeSegment(value) {
    return encodeURIComponent(String(value)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  // Slugs may contain ' ! and : ; identifiers always carry them encoded.
  function decodeSegment(value) {
    let slug = "";
    try { slug = decodeURIComponent(value); } catch (_) { return ""; }
    return slug && !/[\s/?#\\<>"%]|^\.+$/.test(slug) ? slug : "";
  }

  function seriesURL(slug) {
    return `${BASE_URL}/series/${encodeSegment(slug)}`;
  }

  function parseSeriesID(value) {
    const match = String(value || "").trim().match(/^(?:https:\/\/magustoon\.org)?\/series\/([^/?#]+)\/?(?:[?#].*)?$/i);
    const slug = match ? decodeSegment(match[1]) : "";
    if (!slug) throw new Error(`Invalid ${NAME} series identifier.`);
    return slug;
  }

  function parseChapterID(value) {
    const match = String(value || "").trim().match(/^(?:https:\/\/magustoon\.org)?\/series\/([^/?#]+)\/([^/?#]+)\/?(?:[?#].*)?$/i);
    const slug = match ? decodeSegment(match[1]) : "";
    const chapter = match ? decodeSegment(match[2]) : "";
    if (!slug || !chapter) throw new Error(`Invalid ${NAME} chapter identifier.`);
    return { slug, chapter };
  }

  function mediaURL(value) {
    const url = String(value || "").trim();
    if (!MEDIA_PATTERN.test(url)) return "";
    return url
      .replace(/%(?![0-9A-Fa-f]{2})/g, "%25")
      .replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/gu, (character) => encodeURIComponent(character));
  }

  // --- content gate -----------------------------------------------------------
  // The site has no adult or mature label, and 4 in 10 titles have no genres at
  // all, so a live check alone cannot tell whether a new title is suitable.
  // Only titles in the reviewed snapshot below are ever listed or opened; titles
  // added to the site later stay hidden until the snapshot is refreshed. On top
  // of that, details, chapters and images re-check the live genres, type, title,
  // description and takedown state. Every step fails closed.
  const ADULT_NAME_PATTERN = /adult|mature|smut|ecchi|erotic|hentai|porn|r-?1[89]|nsfw|sexual|yaoi|yuri|shou?jo.?ai|shou?nen.?ai|(?:boy|girl)'?s.?love|^bl$|^gl$|lemon|loli|shota|incest|doujin|harem|gore|suggestive|sexy|nudit|1[89]\s*\+|\+\s*1[89]/i;
  const ADULT_TEXT_PATTERN = /hentai|\bporn|\berotic|\bnsfw\b|\br-?1[89]\b|\bsmut\b|(?:mature|adult|explicit|sexual)\s+content|\b1[89]\s*\+|\+\s*1[89]\b/i;
  const ALLOWED_TYPES = new Set(["MANGA", "MANHWA", "MANHUA", "COMIC", "WEBTOON"]);
  // "Manhwa" is offered by the site as a genre but says nothing about content.
  const FEED_GENRES = [
    "action", "adventure", "childcare", "comedy", "contract-marriage", "drama", "fairy-tale", "fantasy", "historical", "horror",
    "josei", "modern", "mystery", "possession", "psychological", "regression", "reincarnation", "revenge", "romance", "royalty",
    "shoujo", "shounen", "slice-of-life", "supernatural", "thriller", "transmigration", "villainess",
  ];

  // Reviewed snapshot (2026-12-26).
  const SNAPSHOT_SAFE = new Set(`
101st-confession
3-year-contract-with-the-grim-reaper
50-ways-to-break-off-an-engagement-with-a-psychopathic-mastermind
a-capable-maid
a-despicable-marriage
a-fighting-dog's-way-of-courtship
a-former-mercenary's-life-as-a-prosecutor
a-guest-beneath-the-monsoon-skies
a-handbook-for-villainesses
a-maid's-peaceful-life-behind-hidden-power
a-misunderstood-blind-date
a-revenge-guide-for-the-terminally-ill-maid
a-romance-beyond-boundaries
a-second-chance-at-happiness-after-my-husband-killed-me
a-secret-contract-with-the-mysterious-duke
a-secretly-strong-kid-is-looking-for-her-dad
a-sham-marriage-with-unexpected-benefits
a-substitute-bride-to-the-reaper-duke-living-happily-in-the-shadow-of-death
a-villainesss-second-life-as-a-cat
a-widowed-queen's-devotion-for-love
abandoned-yet-loved-beyond-measure
abducting-the-empress
adjusting-the-gangster-male-lead's-intensity
adonis
adopting-the-protagonist-changed-the-genre
after-i-lost-my-memory
after-my-death-my-little-groom
after-my-death-my-little-groom...
after-resignation-i-refuse-the-obsession-from-the-male-leads
after-the-transmigrator-left
aladdin:-twisted-story
all-i-want-is-your-child
all-kinds-of-bullshit
an-sss-class-regressor-has-no-shame
another-grueling-day-for-the-aristocratic-kindergarten-teacher
apocalypse-villainess:-surviving-with-corporate-slave-skills
appointed-butler-to-five-masters
arrogant-regret
as-the-heart-leads
asha-of-the-borderlands
banished-mother-desired-by-the-crown-prince
becoming-the-mentor-of-the-weakest-demon-king
beginning-part-2-of-the-failure
behind-his-kind-mask
behold-the-perfect-villainess
beloved-contract-lady-of-the-county
between-your-words-and-mine
beware-of-the-strongest-man-who-is-crazy-about-me
born-on-the-kings-road
breaking-the-prison
breakup-sale
can-i-finally-cry-now
caught-by-my-husband
celeb-lady
ceo
chosen-to-be-the-tyrant's-daughter-in-law
circumstances-of-being-chosen-as-the-villainess's-favorite
conquer-my-heart
dad-is-the-strongest-man-in-the-world
dare-i-hope
dare-to-lie
dark-moon:-two-moons
dead-evil-queen-elise
deadlines-are-raining-in-the-status-window
dear-my-sweet-bastard
dearest-fiance-i-know-you-despise-me
death-is-the-only-ending-for-the-villainess
delivery-impossible
demon-of-the-tang-dynasty
depaysement
destined-to-be-an-outcast
didn-t-we-agree-to-have-pure-love
do-you-need-healing-magic
dog's-dream-of-swimming
don't-go-looking-for-the-resurrected-villainess
don't-pay-attention-to-the-villainess
ended-up-as-the-lord-of-a-poor-estate
ended-up-raising-my-younger-self
enemy-i-met-at-my-engagement
engaged-to-the-blind-duke
equation-without-error
erica:-when-my-friend-becomes-obsessed-with-me
even-the-almighty-is-new-to-fatherhood
ever-after
everyones-princess
final-boss's-daughter-refuses-fate-of-death
first-lady-of-the-savior
first-love
for-daphne
for-my-derelict-favorite
for-my-gentle-monster
for-your-perfect-ending
from-disgraced-lady-to-beloved-stepmother
frozen-wolf-fire-dragon
gimme-that-pacifier!
gold-queen
golden-chevalier
goodbye-ex-husband
his-majesty-is-my-ideal-boss!
honey-why-can-t-we-get-a-divorce
how-to-survive-as-a-villain-on-the-verge-of-death
how-to-survive-as-the-villain's-sibling
how-to-survive-as-the-villainous-stepmother
how-to-walk-the-protagonist's-path-to-glory
husband-thief
i'll-bring-you-to-your-knees-in-this-life!
i'll-change-my-husband-through-a-plundered-marriage
i'll-raise-my-villainous-son-despite-my-frailty!
i'll-save-my-dad
i'll-save-the-cursed-duke-in-seven-days
i'll-save-this-damned-family!
i'm-a-5-year-old-spy-who-kidnapped-the-villain
i'm-a-phantom-thief-but-i-faked-a-marriage-with-an-investigator
i'm-a-terminally-ill-princess-with-no-tomorrow
i'm-not-a-saintess-i'm-a-fairy
i'm-the-baby-kitty-who-rules-the-beast-clan
i'm-the-only-granddaughter-of-the-strongest-duke
i'm-the-only-one-who-didn't-know-the-villainess-was-a-male
i've-become-the-devil's-master
i-accidentally-resurrected-my-dead-husband
i-am-the-saintess-who-saved-the-world-but-i-refuse-to-be-attached-to-you
i-assert-the-villain's-innocence
i-became-part-of-the-duke's-four-brothers'-family
i-became-the-daughter-of-the-runaway-second-female-lead
i-became-the-empress-doomed-to-die-at-the-hands-of-the-tyrant
i-became-the-female-lead's-sister-in-law-in-a-childcare-novel
i-became-the-nanny-of-my-future-villainous-stepdaughter!
i-became-the-stepmother-of-a-terminally-ill-child
i-became-the-villains-stepmother
i-bought-the-villains-with-money
i-brought-the-male-lead-to-his-knees-before-me
i-can-see-the-title
i-choose-a-different-life-after-turning-back-time
i-didnt-particularly-want-to-farm
i-died-the-moment-i-possessed
i-don't-want-to-break-up!
i-don't-want-to-play-matchmaker!
i-ended-up-becoming-the-villain's-personal-chef
i-ended-up-receiving-what-i-should-never-have-received
i-healed-the-male-lead's-trauma
i-hired-a-villain-as-my-housekeeper
i-just-want-my-happy-ending!
i-left-my-cheating-husband-and-married-a-beast
i-married-my-husbands-younger-brother
i-married-the-useless-duke-to-protect-his-child
i-may-be-the-villain-but-i-won't-die-early
i-need-a-sponsor
i-nurtured-the-seed-of-evil
i-only-need-the-duke's-child
i-opened-an-illegal-veterinary-clinic-in-another-world
i-possessed-the-most-terrifying-stepmother-in-history!
i-refuse-to-be-tamed!
i-returned-thinking-it-was-the-ending-but-the-e-genre-had-changed
i-stole-the-female-lead's-first-love
i-thought-i-was-the-female-lead-in-a-regret-story
i-thought-i-was-the-main-character
i-thought-my-husband-was-supposed-to-die
i-want-a-divorce-your-majesty-you-pig
i-was-ordered-to-kill-my-favorite
i-was-supposed-to-be-a-stalker-noble-lady-but-somehow-i'm-being-adored-instead
i-will-become-the-beasts-ex-wife
i-will-become-the-villain's-poison-taster
i-will-buy-divine-power-with-money!
i-will-not-be-overshadowed-by-my-twin-sister-in-this-life
i-will-step-down-as-empress
i-wish-my-husband-were-dead
ill-end-this-possession
ill-raise-the-tiger-as-my-own-squirrel
im-going-to-become-my-favorites-daughter-in-law
immortal-boyfriend
imperial-maid
in-honor-of-your-survival
in-the-birdcage-of-the-ice-emperor
in-the-grasp-of-a-loving-yet-possessive-male-lead
invincible-romance
it-s-my-first-time-being-loved
k-eldest-daughter-possessed-a-childcare-novel
lady-baby-is-a-revenge-maker
let's-divorce-not-obsess!
limited-extra-time
living-to-survive-as-the-monster-duke's-wife
looking-for-my-fiances-lover
looking-for-the-villainess's-contract-husband
lord-blackwood-and-the-maids-death
lovers-on-a-clockwork
loving-my-husband-while-bracing-for-divorce
maid-with-a-child
make-saving-a-way-of-life
marchioness-maron
marked-by-the-male-lead-even-as-the-villainess
marriage-of-convenience-2:-an-unforgettable-song
marriage-statute-of-limitations
marry-or-die
milady:-memoirs-of-a-villainess
missed-my-happy-ending-met-the-demon-grand-duke
mistaken-for-a-wicked-woman!
misunderstood-love
my-boyfriend-is-a-cat
my-dead-wife-came-back
my-devil-won't-let-his-saintess-escape
my-family-is-too-precious-to-let-go
my-farm-by-the-palace
my-fiance-is-a-former-assassin-prince
my-fifth-political-marriage-is-with-the-man-who-hates-me
my-former-disciples-are-obsessed-with-me
my-husband-hid-the-child
my-numbered-days-of-happiness
my-pirate-prince
my-precious-little-villains
my-prince-fiance-in-name-only-actually-loved-me
my-sweet-heart
my-turn-in-this-life-a-poisoned-cup-of-doom-for-you-all
my-twin-stole-my-place-as-his-wife
never-let-go-of-a-black-haired-dad
no-more-being-your-convenient-empress
not-becoming-the-obsessive-villain's-guide
not-sew-wicked-stepmom
nothing-fake-survives-the-lady
now-it's-your-turn-to-regret
obsessive-love-kills-the-saintess-twice
one-day-the-male-lead-fell-into-my-life
our-guild's-idol
paradisus-valentinae
patronage-stigma
peach-heart
perfect-enemy
perfection-is-everything
perfectly-terrible-example-of-a-curse
pieces-of-a-broken-glass-slipper
please-dont-be-too-kind-to-me
please-obsess-over-me
possession-turned-me-into-a-living-horror
protect-the-fake-saintess!
protecting-my-dangerous-handsome-brother
raised-with-love
raising-the-villain-the-right-way
rather-than-the-son-i-ll-take-the-father
ready-shoot-for-love
reborn-as-a-producer-i'm-aiming-for-10-million-followers
reborn-as-the-doomed-prince's-nanny
reborn-as-the-forsaken-baby-princess
reborn-as-the-villain-mom-but-i'm-going-to-be-a-good-parent
reborn-to-choose-a-wastrel-father-as-emperor
reborn-to-fake-an-engagement-with-my-favorite-grand-duke
reforming-the-villain-family
reincarnated-and-spoiled-by-my-arch-enemy
remember-the-terminally-ill-grand-duchess
repay-me-with-a-marriage
return-of-the-namgung-heiress
returning-my-new-brother
revenge-with-my-new-husband
rita-and-the-oracle
roxana:-the-way-to-protect-the-female-lead's-older-brother
save-the-sunfish-princess
saving-the-male-leads-brother-before-his-time-runs-out
searching-for-the-duchess's-husband
see-you-in-court
serena
sistervention
sonnet-of-dawn
spooky-in-love
stay-out-of-my-rofan!
surviving-as-a-maid-of-the-sacheondang-clan
surviving-as-the-connate-castle-butler
surviving-as-the-emperor's-daughter-who-tried-to-kill-me
surviving-as-the-illegitimate-princess
surviving-the-haunted-school
surviving-the-heirs
surviving-the-horror-novel-i-wrote
tamed-the-monster-prince
that's-how-i-became-a-villainess
that's-not-what-my-will-said
that-trash-was-me
the-100-curses-of-the-illeston-mansion
the-abandoned-lady-wants-to-love-your-secret
the-abandoned-prince's-ghost-bride
the-adorable-youngest-star-of-a-parenting-reality-show
the-amnesiac-guard-dog-won't-stop-obsessing-over-me
the-archduke's-adopted-saintess
the-archduke's-magical-business-partner
the-art-of-perfect-revenge
the-baby-dragon-saves-the-duchy
the-baby-dragon-wants-to-live-alone-with-the-princess
the-baby-raises-the-villain
the-baby-villain-who-foretells-the-future
the-baddest-villainess-is-back
the-barbarians-bride
the-beloved-fake-saintess
the-bride-of-baek-a
the-collector's-cage
the-contract-bride-who-melted-the-marquis's-heart
the-corrupted-tyrant's-obsession-knows-no-end
the-courageous-puppy-on-a-mission-to-rescue-the-villainous-sister
the-crown-i-will-seize-from-you
the-crown-princes-fiancee
the-cruelty-of-salvation
the-dawn-that-twists-your-neck
the-divorcee-ladys-marriage-strategy-ill-make-the-ultimate-political-marriage-to-get-back-at-my-ex-husband
the-eldest-daughter-walks-a-path-of-flowers
the-emperor's-marriage-scam
the-emperor-finds-his-maid-annoying
the-emperors-lover-was-mrdered
the-end-of-a-fake-marriage
the-end-of-an-imperfect-divorce
the-end-of-our-marriage
the-end-of-unrequited-love
the-falsely-accused-villainess-can't-escape-the-knight!
the-female-lead-does-it-all
the-forgotten-field
the-forsaken-saintess's-white-marriage
the-good-daughter-in-law-is-no-more
the-grand-duke's-bride-is-a-hellborn-warrior
the-grand-duke's-new-daughter-in-law-is-a-little-feisty
the-grand-duke's-strange-new-interest
the-hated-stepmother-starts-over
the-ice-saintess-has-yet-to-learn-her-knight's-devotion
the-imperial-uncle-bows-for-me
the-infamous-couple's-body-swap
the-k-upright-child-who-saved-the-house-of-villains
the-knight-commander-of-the-second-male-lead
the-lady-needs-a-break
the-lady-of-the-devil
the-lady-who-hides-the-zombies
the-lady-with-dual-personalities
the-lie-that-brought-my-husband-back
the-little-brat-runs-wild
the-little-daughter-in-law-saves-the-household
the-little-genius-baby-fixes-everything
the-little-lady-behind-the-villain
the-little-sprout-who-bloomed-in-the-villainous-duke's-family
the-mad-princess-reclaims-the-throne
the-maid-and-the-usurper
the-maid-kills-her-master-again-today
the-male-lead's-daughter-chooses-the-second-male-lead!
the-male-lead-i-raised-is-obsessed-with-me
the-male-lead-tames-me-with-money
the-mansion-awaits-spring
the-marriage-life-in-the-grand-duke-family-is-surprisingly-easy
the-moon-descended-by-seohwa
the-murim-mastermind's-youngest-disciple
the-naval-cadet-obsessed-by-the-scheming-admiral
the-neglected-wife-refuses-the-convent
the-nerd-next-door-turned-out-to-be-the-magic-tower-master
the-night-at-a-crossroads
the-one-who-doesn't-exist
the-one-who-promised-to-protect-you-saving-the-cursed-prince-i-found-myself-drowned-in-his-love
the-pearl-of-albrecht
the-poisonous-princess-tames-the-deadliest-slave
the-possessive-madman-is-trying-to-imprison-me
the-price-i-paid-changed-the-future
the-prince-meant-for-you
the-prince-of-calamity-wants-the-fake-lady
the-protagonist-possessed-my-husband
the-queen-who-chose-her-stepson-as-her-shield
the-real-heiress-brings-the-high-society-to-its-knees
the-reason-the-villainess-took-up-the-sword
the-rebels'-fake-doctor
the-recluse-who-awoke-in-a-story-of-captivity
the-regressed-c-rank-tanker-doesn-t-die
the-regressed-villainess-makes-a-vow-of-chastity
the-retired-saintess-will-boost-your-property-value
the-retired-villainess-wants-to-live-quietly
the-runaway-bride-in-disguise
the-runaway-countess-has-returned
the-sacrificial-bride-knows-her-husband's-secret
the-saint-who-wishes-for-death-makes-a-pact-with-the-cursed-prince
the-saintess-everyone-despised-until-my-death-made-them-love-me
the-saintess-with-one-year-to-live-abandoned-the-church-and-was-taken-in-by-a-handsome-prince
the-scandal-maker-has-returned
the-secret-tutor-of-lord-preston
the-serpent-of-paradise
the-seventh-marriage-awaits
the-simp-villainess-is-getting-a-divorce!
the-siren-becoming-the-villain's-family
the-stone-throwing-heiress:-the-king's-younger-brother-can't-stop-loving-her!
the-strong-lady-wishes-to-become-delicate
the-strongest-family-is-here
the-substitute-bride-is-showered-with-devotion-by-the-cold-hearted-emperor
the-summer-swallowed-by-darkness
the-terminally-ill-baby-healer-doesn't-hide-being-a-genius
the-tiger-clans-little-wildcat
the-timid-lady-of-the-frontier-won't-give-up-on-revenge
the-top-1-student-hides-her-regression
the-troublemaker-daughter-of-the-grand-duke-wants-to-live-alone
the-tyrant's-overprotective-contract-mother
the-tyrant-brother-is-a-bonus
the-unfilial-son-who-will-kill-me-is-seducing-me
the-unintentionally-ideal-adopted-daughter
the-unlucky-poison-witch's-happy-marriage
the-unrequited-love-obsession-club
the-villain's-pure-love
the-villain-family's-strongest-butler
the-villainess's-blind-date-is-too-perfect
the-villainess-directs-a-fantasy-romance
the-villainess-hides-her-true-identity
the-villainess-i-possessed-is-raising-hell
the-villainess-is-a-millionaire-fixer
the-villainess-protects-the-young-lady
the-villainess-tames-a-capricious-demon
the-villainess-was-caught-playing-patron
the-villainesss-daughter-in-a-trashy-novel
the-villainesss-life-starts-at-0-gold
the-villainous-family-is-a-dream-workplace
the-white-chrysanthemum-princess-of-the-yaksha-king
the-white-tiger-clan's-little-fluffball
the-white-tiger-princess-is-not-dangerous
the-wicked-ladies-in-waiting
the-witch's-tears-are-poisonous
the-witch-sings-fairy-tales
the-world-class-extra's-walkthrough-(2025)
the-young-lady's-strength-surpasses-all
the-young-lady-hates-the-hustle-life
the-young-werthers-fraudulent-marriage
the-youngest-hides-a-lot-of-things
the-youngest-is-trying-to-prevent-the-world-from-ending
thetis-linyas-and-the-mad-fang-margrave
this-obsessive-love-runs-deeper-than-blood
this-reincarnation-requires-a-subscription-fee
this-time-i-will-seduce-my-cold-hearted-duke-husband
three-strikes-of-madness
thriving-agency-for-regretful-male-leads-in-full-operation!
time-healer-ceres
tired-of-living-in-fiction
to-become-the-corrupted-duke's-secret-family
to-me-who-does-not-love-you
to-my-beloved-wolf
to-my-husband's-new-wife
to-the-one-who-killed-me:-let-us-dance-the-villainess's-final-waltz
to-the-perfect-duke
took-on-the-villain-boss's-request
trash-will-always-be-trash
travesty:-becoming-the-fake-prince
tsunami-warning
unbeknownst-to-me-i-am-secretly-dating-the-emperor
unshakable-female-lead-in-regret-genre
villain-at-work!-is-crushing-the-boss-my-kpi
villainess-rebirth-happily-ever-after
violet's-poisoned-words
violet-love-triangle
watch-your-words-saintess!
we're-not-a-couple!
we-don't-know-each-other-anymore
welcome-to-the-cafe-run-by-the-heir-to-the-dark-guild
welcome-to-the-rose-mansion
what-kind-of-rice-cake-is-this
what-never-came-to-pass
what-was-meant-to-be-a-contract-marriage-turned-into-the-duke's-obsession
when-my-companion-became-a-villain
when-the-cold-winds-blow
when-the-male-lead-and-female-lead-broke-apart
while-everyone-else-became-the-heroine-i-became-the-closet-monster
who-made-me-a-princess
wicked-husband
will-you-still-love-me-even-if-im-a-lying-villainess
you-at-the-end-of-ruin
you-have-got-the-wrong-girl
young-love
youngest-on-top
your-throne
zero's-temperature
`.trim().split("\n"));

  function genreNames(series) {
    return (Array.isArray(series.genres) ? series.genres : []).map((genre) => stripHTML(genre && genre.name)).filter(Boolean);
  }

  function assertAllowed(series) {
    const refuse = (reason) => { throw new Error(`${NAME} title is not available in this module (excluded: ${reason}).`); };
    if (!SNAPSHOT_SAFE.has(series.slug)) refuse("it is not on the reviewed list");
    const genres = genreNames(series);
    if (!genres.some((genre) => !/^manhwa$/i.test(genre))) refuse("its genres could not be read");
    const hit = genres.find((genre) => ADULT_NAME_PATTERN.test(genre.normalize("NFKC")));
    if (hit) refuse(`it is tagged "${hit}"`);
    if (!ALLOWED_TYPES.has(series.type)) refuse(`its type "${series.type || "unknown"}" is not a readable comic type`);
    if (ADULT_TEXT_PATTERN.test(`${series.title || ""}\n${stripHTML(series.description)}`.normalize("NFKC"))) refuse("its description flags adult content");
    if (series.dmcaAt || (series.publishStatus && series.publishStatus !== "PUBLIC")) refuse("it is no longer public on the site");
  }

  async function loadSeries(slug) {
    if (!SNAPSHOT_SAFE.has(slug)) throw new Error(`${NAME} title is not available in this module (excluded: it is not on the reviewed list).`);
    const series = await getJSON(`/series/${encodeSegment(slug)}`);
    if (!series || series.slug !== slug || !series.title) throw new Error(`${NAME} details did not match the selected title.`);
    assertAllowed(series);
    return series;
  }

  // --- chapters -----------------------------------------------------------------
  // Paid / early-access chapters: every flag must say "free".
  function isFreeChapter(chapter) {
    return chapter.isFree === true && chapter.requiresPurchase === false && chapter.price === 0
      && chapter.publishStatus === "PUBLIC" && !chapter.dmcaAt;
  }

  // --- handlers -------------------------------------------------------------------
  async function listing(key, path, currentPage) {
    const data = await getJSON(path);
    if (!data || !Array.isArray(data.data)) throw new Error(`${NAME} listing was not recognised.`);
    if (currentPage === 1 || !seenByQuery.has(key)) {
      if (seenByQuery.size >= 50) seenByQuery.delete(seenByQuery.keys().next().value);
      seenByQuery.set(key, new Set());
    }
    const seen = seenByQuery.get(key);
    const items = [];
    for (const series of data.data) {
      if (!SNAPSHOT_SAFE.has(series.slug) || !ALLOWED_TYPES.has(series.type) || seen.has(series.slug)) continue;
      const title = stripHTML(series.title);
      if (!title || ADULT_TEXT_PATTERN.test(title)) continue;
      seen.add(series.slug);
      const href = seriesURL(series.slug);
      items.push({ id: href, href, title, image: mediaURL(series.cover) });
    }
    return { items, hasMore: Boolean(data.next) && data.data.length > 0 };
  }

  function pageNumber(page) {
    return Math.max(1, Math.floor(Number(page)) || 1);
  }

  async function searchResults(query, page = 1) {
    const text = String(query || "").trim().slice(0, 100);
    const currentPage = pageNumber(page);
    // The site's search is fuzzy: adult words match unrelated titles.
    if (!text || ADULT_TEXT_PATTERN.test(text)) return { items: [], hasMore: false };
    return listing(`q:${text}`, `/series/search?q=${encodeSegment(text)}&page=${currentPage}&perPage=${PAGE_SIZE}`, currentPage);
  }

  async function discoveryFeed(feedID, page = 1) {
    const latest = String(feedID || "").toLowerCase() === "latest";
    const currentPage = pageNumber(page);
    const path = `/series?page=${currentPage}&perPage=${PAGE_SIZE}${latest ? "" : "&sort=popular"}&genres=${FEED_GENRES.join(",")}&genreMatch=any`;
    const result = await listing(latest ? "f:latest" : "f:popular", path, currentPage);
    if (currentPage === 1 && !result.items.length) throw new Error(`${NAME} listing returned no titles.`);
    return result;
  }

  async function discoveryHome() {
    const popular = await discoveryFeed("popular", 1);
    const latest = await discoveryFeed("latest", 1);
    return {
      sections: [
        { id: "popular", title: "Popular", items: popular.items },
        { id: "latest", title: "Latest updates", items: latest.items },
      ],
    };
  }

  async function extractDetails(id) {
    const series = await loadSeries(parseSeriesID(id));
    const href = seriesURL(series.slug);
    const people = [series.author, series.artist].map(stripHTML).filter((value) => value && !/^(?:-|n\/?a|unknown)$/i.test(value));
    const status = String(series.status || "").toLowerCase();
    return {
      id: href,
      href,
      url: href,
      title: stripHTML(series.title),
      description: stripHTML(series.description),
      image: mediaURL(series.cover),
      authors: people.filter((value, index, list) => list.indexOf(value) === index),
      author: people[0] || "",
      genres: genreNames(series),
      status: status ? status[0].toUpperCase() + status.slice(1) : "Unknown",
      type: series.type,
    };
  }

  async function extractChapters(id) {
    const { slug } = await loadSeries(parseSeriesID(id));
    const rows = [];
    let total = 0;
    for (let page = 1; ; page += 1) {
      if (page > MAX_CHAPTER_PAGES) throw new Error(`${NAME} chapter list is longer than expected.`);
      const data = await getJSON(`/series/${encodeSegment(slug)}/chapters?page=${page}&perPage=${CHAPTER_PAGE_SIZE}`);
      if (!data || !Array.isArray(data.data)) throw new Error(`${NAME} chapter list was not recognised.`);
      total = Number(data.totalItems) || 0;
      rows.push(...data.data);
      if (!data.next) break;
    }
    if (rows.length < total) throw new Error(`${NAME} chapter list is incomplete.`);
    const seen = new Set();
    const chapters = [];
    for (const row of rows) {
      if (!isFreeChapter(row) || !decodeSegment(encodeSegment(row.slug || "")) || seen.has(row.slug)) continue;
      seen.add(row.slug);
      const href = `${seriesURL(slug)}/${encodeSegment(row.slug)}`;
      const number = Number.isFinite(row.number) ? row.number : null;
      const label = number === null ? "Chapter" : `Chapter ${number}`;
      const name = stripHTML(row.title);
      chapters.push({
        id: href,
        href,
        url: href,
        title: name ? `${label}: ${name}` : label,
        number,
        releaseDate: /^\d{4}-\d{2}-\d{2}/.test(row.createdAt || "") ? row.createdAt.slice(0, 10) : null,
        language: "en",
      });
    }
    if (!chapters.length) {
      throw new Error(rows.length
        ? `${NAME} has no free chapters for this title yet (the listed ones are locked on the site).`
        : `${NAME} returned no chapters for this title.`);
    }
    return chapters;
  }

  async function extractImages(id) {
    const { slug, chapter } = parseChapterID(id);
    await loadSeries(slug);
    const data = await getJSON(`/series/${encodeSegment(slug)}/chapters/${encodeSegment(chapter)}`);
    if (!data || data.slug !== chapter || !data.series || data.series.slug !== slug) {
      throw new Error(`${NAME} chapter does not belong to the selected title.`);
    }
    if (!isFreeChapter(data)) throw new Error(`${NAME} chapter is locked on the site and cannot be read here.`);
    const images = (Array.isArray(data.images) ? data.images : []).slice().sort((a, b) => (a.order || 0) - (b.order || 0));
    if (!images.length) throw new Error(`${NAME} chapter returned no readable pages.`);
    if (Number(data.totalImages) > images.length) throw new Error(`${NAME} chapter page list is incomplete.`);
    return images.map((image) => {
      const url = mediaURL(image && image.url);
      if (!url) throw new Error(`${NAME} chapter lists a page on an unexpected host.`);
      return { url, headers: { ...IMAGE_HEADERS } };
    });
  }

  const handlers = { searchResults, extractDetails, extractChapters, extractImages, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
