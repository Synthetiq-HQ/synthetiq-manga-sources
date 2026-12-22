"use strict";

// The Pulp Magazines Project (pulpmags.org): scans of public-domain pulp
// magazine issues, each offered as a PDF on the site's own host.
//
// Catalogue: a reviewed snapshot of the series pages (series -> issues) ships
// with the module, so home, feeds and search need no network at all. Details
// and resources re-fetch the live series page (one request) and only accept an
// issue that is listed on it, so a crafted id for another series/file is
// refused. Series whose content could not be confirmed as non-adult (the
// risque "Saucy/Breezy/Snappy" style pulps, weird-menace and unreviewed
// titles) are excluded from the snapshot and refused by the live handlers too.

(() => {
  const BASE_URL = "https://www.pulpmags.org";
  const PAGE_SIZE = 20;
  const DEFAULT_HEADERS = { Accept: "text/html,application/xhtml+xml,*/*;q=0.8", Referer: `${BASE_URL}/` };
  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 2;

  // Series hidden fail-closed. Everything else must be in SERIES (reviewed).
  const HIDDEN_SERIES = new Set([
    "breezy-stories", "saucy-stories", "snappy-stories", "snappy-magazine", "live-stories", "ginger-stories",
    "merry-magazine", "thrills-incorporated", "dime-mystery-magazine", "cavalier", "world-fiction", "wide-awake-magazine",
  ]);
  const ADULT_WORDS = new Set([
    "sex", "sexy", "sexual", "nude", "nudes", "naked", "porn", "porno", "erotic", "erotica", "adult", "adults", "xxx", "nsfw",
    "hentai", "fetish", "bdsm", "bondage", "lust", "lusty", "spicy", "saucy", "breezy", "snappy", "ginger", "risque", "racy",
    "bawdy", "smut", "playboy", "naughty", "seductive", "lingerie", "topless", "nympho", "orgasm", "prostitute", "stripper",
  ]);
  const GROUPS = {
    scifi: "Science fiction and fantasy",
    weird: "Weird tales and ghost stories",
    mystery: "Detective and mystery",
    adventure: "Adventure and general fiction",
    western: "Westerns",
    romance: "Romance",
    sports: "Sports stories",
  };

  // [slug, name, group, [[pdfBase, label, coverPath], ...]]
  const SERIES = [
  ["10-story-western","10 Story Western","western",[["10w19491200","December 1949","assets/cov/10SW_1949_12.jpg"]]],
  ["15-western-tales","Fifteen Western Tales","western",[["15w19530100","January 1953","assets/cov/FWT_1953_01.jpg"]]],
  ["2-gun-western","Two-Gun Western","western",[["2gw19420400","April 1942","assets/cov/2gw19420400.jpg"],["2gw19551100","November 1955","assets/cov/2gw19551100.jpg"]]],
  ["adventure","Adventure","adventure",[["adv19110200","February 1911","assets/cov/ADV1911_02.jpg"],["adv19110600","June 1911","assets/cov/ADV1911_06.jpg"],["adv19151000","October 1915","assets/cov/ADV_1915_10.jpg"],["adv19160800","August 1916","assets/cov/ADV1916_08.jpg"],["adv19180403","April 3 1918","assets/cov/ADV1918_04_03.jpg"],["adv19180718","July 18 1918","assets/cov/ADV1918_07_18.jpg"],["adv19180803","August 3 1918","assets/cov/ADV1918_08_03.jpg"],["adv19180818","August 18 1918","assets/cov/ADV1918_08_18.jpg"],["adv19180903","September 3 1918","assets/cov/ADV1918_09_03.jpg"],["adv19180918","September 18 1918","assets/cov/ADV1918_09_18.jpg"],["adv19190803","August 3 1919","assets/cov/ADV_1919_08_03.jpg"],["adv19191203","December 3 1919","assets/cov/ADV1919_12_03.jpg"],["adv19250610","June 10 1925","assets/cov/ADV1925_06_10.jpg"],["adv19250620","June 20 1925","assets/cov/ADV1925_06_20.jpg"],["adv19250630","June 30 1925","assets/cov/ADV1925_06_30.jpg"],["adv19250710","July 10 1925","assets/cov/ADV1925_07_10.jpg"],["adv19250720","July 20 1925","assets/cov/ADV1925_07_20.jpg"],["adv19250730","July 30 1925","assets/cov/ADV1925_07_30.jpg"],["adv19250810","August 10 1925","assets/cov/ADV1925_08_10.jpg"],["adv19280701","July 1 1928","assets/cov/ADV_1928_07_01.jpg"],["adv19350615","June 15 1935","assets/cov/ADV_1935_06_15.jpg"],["adv19490500","May 1949","assets/cov/ADV_1949_05.jpg"]]],
  ["air-stories","Air Stories","adventure",[["air19270800","August 1927","assets/cov/Air Stories August 1927.jpg"]]],
  ["air-wonder-stories","Air Wonder Stories","scifi",[["aws19290700","July 1929","assets/cov/AWS_1929_07.jpg"],["aws19290800","August 1929","assets/cov/AWS_1929_08.jpg"],["aws19291200","December 1929","assets/cov/AWS_1929_12.jpg"],["aws19300500","May 1930","assets/cov/AWS_May_1930.jpg"]]],
  ["all-story-magazine","All-Story","adventure",[["asm19070500","May 1907","assets/cov/ASM_1907_05.jpg"],["asm19090800","August 1909","assets/cov/ASM_1909_08.jpg"],["asm19131200","December 1913","assets/cov/ASM_1913_12.jpg"],["asw19140502","May 2 1914","assets/cov/asw19140502.jpg"],["asw19140711","July 11 1914","assets/cov/asw19140711.jpg"],["asw19150605","June 5 1915","assets/cov/All Story June 5 1915.jpg"],["asw19160902","September 2 1916","assets/cov/asw19160902.jpg"],["asw19170203","February 3 1917","assets/cov/ASW_1917_02_03.jpg"],["asw19170303","March 3 1917","assets/cov/asw19170303.jpg"],["asw19190125","January 25 1919","assets/cov/ASW_1919_01_25.jpg"],["asw19190614","June 14 1919","assets/cov/ASW_1919_06_14.jpg"],["asw19190621","June 21 1919","assets/cov/ASW_1919_06_21.jpg"],["asw19191004","October 4 1919","assets/cov/asw19191004.jpg"],["asw19200619","June 19 1920","assets/cov/ASW_1920_06_19.jpg"]]],
  ["all-western-magazine","All Western","western",[["awm19500406","April-June 1950","assets/cov/AW_1950_04_06.jpg"]]],
  ["amazing-stories-quarterly","Amazing Stories Quarterly","scifi",[["asq19280400","Spring 1928","assets/cov/ASQ_1928_SPR.jpg"],["asq19280700","Summer 1928","assets/cov/ASQ_1928_SUM.jpg"],["asq19281000","Fall 1928","assets/cov/ASQ_1928_FAL.jpg"]]],
  ["amazing-stories","Amazing Stories","scifi",[["ams19260500","May 1926","assets/cov/Amazing Stories May 1926.jpg"],["ams19260600","June 1926","assets/cov/Amazing Stories June 1926.jpg"],["ams19260700","July 1926","assets/cov/Amazing Stories July 1926.jpg"],["ams19260800","August 1926","assets/cov/Amazing Stories August 1926.jpg"],["ams19260900","September 1926","assets/cov/Amazing Stories September 1926.jpg"],["ams19261000","October 1926","assets/cov/Amazing Stories October 1926.jpg"],["ams19261100","November 1926","assets/cov/Amazing Stories November 1926.jpg"],["ams19261200","December 1926","assets/cov/Amazing Stories December 1926.jpg"],["ams19270800","August 1927","assets/cov/AMS_1927_08.jpg"],["ams19280400","April 1928","assets/cov/Amazing Stories April 1928.jpg"],["ams19340500","May 1934","assets/cov/AMS_1934_05.jpg"]]],
  ["argosy","Argosy","adventure",[["arg19050800","August 1905","assets/cov/Argosy August 1905.jpg"],["arg19081100","November 1908","assets/cov/Argosy November 1908.jpg"],["arg19090500","May 1909","assets/cov/arg19090500.jpg"],["arm19190405","April 5 1919","assets/cov/ARG_RMM_1919_04_05.jpg"],["arg19200327","March 27 1920","assets/cov/ARG_1920_03_27.jpg"],["aas19221021","October 21 1922","assets/cov/AASW_1922_10_21.jpg"],["aas19231201","December 1 1923","assets/cov/AASW_1923_12_01.jpg"],["aas19231208","December 8 1923","assets/cov/AASW_1923_12_08.jpg"],["aas19231215","December 15 1923","assets/cov/AASW_1923_12_15.jpg"],["aas19280915","September 15 1928","assets/cov/AASW_1928_09_15.jpg"],["arg19300315","March 15 1930","assets/cov/ARG1930_03_15.jpg"],["arg19370724","July 24 1937","assets/cov/ARG1937_07_24.jpg"],["arg19410315","March 15 1941","assets/cov/ARG1941_03_15.jpg"]]],
  ["astounding-stories","Astounding Stories","scifi",[["ast19320200","February 1932","assets/cov/Astounding Stories February 1932.jpg"],["ast19321100","November 1932","assets/cov/AS_1932_11.jpg"],["ast19331100","November 1933","assets/cov/AS_1933_11.jpg"],["ast19360100","January 1936","assets/cov/AS_1936_01.jpg"],["asf19380800","August 1938","assets/cov/AS_1938_08.jpg"]]],
  ["basketball-stories","Basketball Stories","sports",[["bas19370100","Winter 1937","assets/cov/Basketball Stories Winter 1937.jpg"]]],
  ["black-mask","Black Mask","mystery",[["blm19200800","August 1920","assets/cov/BM_1920_08.jpg"],["blm19200900","September 1920","assets/cov/BM_1920_09.jpg"],["blm19201100","November 1920","assets/cov/BM_1920_11.jpg"],["blm19211200","December 1921","assets/cov/BM_1921_12.jpg"],["blm19220400","April 1922","assets/cov/BM_1922_04.jpg"],["blm19220800","August 1922","assets/cov/BM_1922_08.jpg"]]],
  ["blue-book-magazine","Blue Book Magazine","adventure",[["blu19160800","August 1916","assets/cov/BB_1916_08.jpg"],["blu19201000","October 1920","assets/cov/blu19201000.jpg"],["blu19240100","January 1924","assets/cov/BB1924_01.jpg"],["blu19261100","November 1926","assets/cov/BB1926_11.jpg"],["blu19360500","May 1936","assets/cov/BB_1936_05.jpg"],["blu19370300","March 1937","assets/cov/BB_1937_03.jpg"],["blu19380700","July 1938","assets/cov/BB_1938_07.jpg"],["blu19400600","June 1940","assets/cov/BB_1940_06.jpg"],["blu19400700","July 1940","assets/cov/BB_1940_07.jpg"],["blu19410200","February 1941","assets/cov/BB_1941_02.jpg"]]],
  ["detective-story-magazine","Detective Story Magazine","mystery",[["dsm19160305","March 5 1916","assets/cov/DSM_1916_03_05.jpg"],["dsm19161005","October 5 1916","assets/cov/DSM_1916_10_05.jpg"],["dsm19170105","January 5 1917","assets/cov/DSM_1917_01_05.jpg"],["dsm19210827","August 27 1921","assets/cov/DSM_1921_08_27.jpg"],["dsm19300614","June 14 1930","assets/cov/dsm19300614.jpg"],["dsm19380500","May 1938","assets/cov/DSM_1938_05.jpg"]]],
  ["dynamic-science-stories","Dynamic Science Stories","scifi",[["dyn19390200","February 1939","assets/cov/Dynamic Science Stories February 1939.jpg"],["dyn19390405","April/ May 1939","assets/cov/Dynamic Science Stories April-May 1939.jpg"]]],
  ["exciting-western","Exciting Western","western",[["exw19460800","August 1946","assets/cov/EW_1946_08.jpg"],["exw19470100","January 1947","assets/cov/EW_1947_01.jpg"],["exw19470900","September 1947","assets/cov/EW_1947_09.jpg"]]],
  ["famous-fantastic-mysteries","Famous Fantastic Mysteries","scifi",[["ffm19391200","December 1939","assets/cov/Famous Fantastic Mysteries December 1939.jpg"],["ffm19400100","January 1940","assets/cov/FFM_1940_01.jpg"],["ffm19400200","February 1940","assets/cov/FFM_1940_02.jpg"]]],
  ["fight-stories","Fight Stories","sports",[["fig19280600","June 1928","assets/cov/Fight Stories June 1928.jpg"],["fig19300900","September 1930","assets/cov/Fight Stories September 1930.jpg"],["fig19490810","Aug/ Oct 1949","assets/cov/Fight Stories August-October 1949.jpg"]]],
  ["flying-stories","Flying Stories","adventure",[["fly19290500","May 1929","assets/cov/Flying Stories May 1929.jpg"]]],
  ["frontier-stories","Frontier Stories","adventure",[["fro19260500","May 1926","assets/cov/F_1926_05.jpg"],["fro19270500","May 1927","assets/cov/Frontier Stories May 1927.jpg"],["fro19441000","October 1944","assets/cov/fro19441000.jpg"]]],
  ["ghost-stories","Ghost Stories","weird",[["gho19270100","January 1927","assets/cov/GhSmid_1927_01.jpg"]]],
  ["green-book-magazine","Green Book","adventure",[["gre19120300","March 1912","assets/cov/Green Book March 1912.jpg"]]],
  ["hutchinsons-story-magazine","Hutchinson's Story","adventure",[["hut19190700","July 1919","assets/cov/Hutchinson's Story July 1919.jpg"],["hut19190900","September 1919","assets/cov/HS_1919_09.jpg"]]],
  ["i-confess","\"I Confess\"","romance",[["ico19230112","January 12 1923","assets/cov/IC_1923_12_01.jpg"]]],
  ["indian-stories","Indian Stories","western",[["ind19500100","Winter 1950","assets/cov/IS_1950_Win.jpg"]]],
  ["jungle-stories","Jungle Stories","adventure",[["jun19460400","Spring 1946","assets/cov/JS_1946_SPR.jpg"],["jun19480400","Spring 1948","assets/cov/JS_1948_SPR.jpg"],["jun19481000","Fall 1948","assets/cov/JS_1948_FAL.jpg"],["jun19490100","Winter 1949","assets/cov/JS_1948_WIN.jpg"],["jun19500700","Summer 1950","assets/cov/JSmid_1950_Sum.jpg"]]],
  ["love-story-magazine","Love Story","romance",[["lsm19340310","March 10 1934","assets/cov/LSM_1934_03_10.jpg"],["lsm19341020","October 20 1934","assets/cov/LSM_1934_10_20.jpg"],["lsm19350330","March 30 1935","assets/cov/LSM_1935_03_30.jpg"]]],
  ["mammoth-adventure","Mammoth Adventure","adventure",[["mad19461100","November 1946","assets/cov/MA_1946_11.jpg"]]],
  ["mammoth-mystery","Mammoth Mystery","mystery",[["mam19460100","January 1946","assets/cov/MM_1946_01.jpg"]]],
  ["masked-rider-western","Masked Rider Western","western",[["mas19450100","Winter 1945","assets/cov/MRW_1945_WIN.jpg"],["mas19501100","November 1950","assets/cov/MRW_1950_11.jpg"]]],
  ["new-love-magazine","New Love","romance",[["nlm19430300","March 1943","assets/cov/NL_1943_03.jpg"]]],
  ["new-story-magazine","New Story Magazine","adventure",[["nsm19140700","July 1914","assets/cov/New Story July 1914.jpg"]]],
  ["northwest-romances","North West Romances","romance",[["nwr19500100","Winter 1950","assets/cov/NWR_1950_Win.jpg"]]],
  ["out-of-this-world-adventures","Out of this World Adventures","scifi",[["out19500700","July 1950","assets/cov/Out of this World Adventures July 1950.jpg"],["out19501200","December 1950","assets/cov/Out of this World Adventures December 1950.jpg"]]],
  ["peoples-magazine","People's Magazine","adventure",[["peo19151100","November 1915","assets/cov/peo19151100.jpg"],["peo19221125","November 25 1922","assets/cov/peo19221125.jpg"]]],
  ["planet-stories","Planet Stories","scifi",[["pla19391100","November 1939","assets/cov/PS_1939_11.jpg"],["pla19441000","Fall 1944","assets/cov/PSmid_1944_Fal.jpg"],["pla19460400","Spring 1946","assets/cov/PS_1946_Spr.jpg"],["pla19501100","November 1950","assets/cov/PS_1950_11.jpg"],["pla19510100","January 1951","assets/cov/PS_1951_01.jpg"],["pla19510500","May 1951","assets/cov/PS_1951_05.jpg"],["pla19510700","July 1951","assets/cov/PS_1951_07.jpg"],["pla19540100","January 1954","assets/cov/PS_1954_01.jpg"]]],
  ["popular-magazine","Popular Magazine","adventure",[["pop19081200","December 1908","assets/cov/pop19081200.jpg"],["pop19121123","November 23 1912","assets/cov/pop19121123.jpg"],["pop19130607","June 7 1913","assets/cov/pop19130607.jpg"],["pop19141107","November 7 1914","assets/cov/pop19141107.jpg"],["pop19150223","February 23 1915","assets/cov/pop19150223.jpg"],["pop19150723","July 23 1915","assets/cov/pop19150723.jpg"],["pop19151020","October 20 1915","assets/cov/pop19151020.jpg"],["pop19160107","January 7 1916","assets/cov/pop19160107.jpg"],["pop19161107","November 7 1916","assets/cov/pop19161107.jpg"],["pop19161220","December 20 1916","assets/cov/pop19161220.jpg"],["pop19170420","April 20 1917","assets/cov/pop19170420.jpg"],["pop19180420","April 20 1918","assets/cov/pop19180420.jpg"],["pop19301120","November 20 1930","assets/cov/pop19301120.jpg"]]],
  ["railroad-mans-magazine","Railroad Man's Magazine","adventure",[["rmm19091000","October 1909","assets/cov/RRM_1909_10.jpg"],["rmm19091100","November 1909","assets/cov/RMM_1909_11.jpg"],["rmm19091200","December 1909","assets/cov/RMM_1909_12.jpg"],["rmm19100100","January 1910","assets/cov/RMM_1910_01.jpg"],["rmm19100200","February 1910","assets/cov/RMM_1910_02.jpg"],["rmm19100300","March 1910","assets/cov/RMM_1910_03.jpg"],["rmm19100400","April 1910","assets/cov/RMM_1910_04.jpg"],["rmm19100500","May 1910","assets/cov/RMM_1910_05.jpg"],["rmm19100600","June 1910","assets/cov/RMM_1910_06.jpg"],["rmm19100700","July 1910","assets/cov/RMM_1910_07.jpg"],["rmm19100800","August 1910","assets/cov/RMM_1910_08.jpg"],["rmm19100900","September 1910","assets/cov/RMM_1910_09.jpg"],["rmm19101000","October 1910","assets/cov/RMM_1910_10.jpg"],["rmm19101100","November 1910","assets/cov/RMM_1910_11.jpg"],["rmm19101200","December 1910","assets/cov/RMM_1910_12.jpg"],["rmm19110100","January 1911","assets/cov/RMM_1911_01.jpg"],["rmm19110200","February 1911","assets/cov/RMM_1911_02.jpg"],["rmm19110300","March 1911","assets/cov/RMM_1911_03.jpg"],["rmm19110400","April 1911","assets/cov/RMM_1911_04.jpg"],["rmm19110500","May 1911","assets/cov/RMM_1911_05.jpg"],["rmm19121000","October 1912","assets/cov/RRM_1912_10.jpg"],["arm19190405","April 5 1919","assets/cov/ARG_RMM_1919_04_05.jpg"],["rst19340500","May 1934","assets/cov/RRS_1934_05.jpg"],["rst19350200","February 1935","assets/cov/RRS_1935_02.jpg"],["rst19350400","April 1935","assets/cov/RRS_1935_04.jpg"],["rst19360400","April 1936","assets/cov/RRS_1936_04.jpg"]]],
  ["ranch-romances","Ranch Romances","romance",[["ran19330901","September 1 1933","assets/cov/RR_1933_09_01.jpg"],["ran19430301","March 1 1943","assets/cov/RR_1943_03_01.jpg"],["ran19440211","February 11 1944","assets/cov/Ranch Romances February 11 1944.jpg"]]],
  ["romance","Romance","romance",[["rom19200100","January 1920","assets/cov/R_1920_01.jpg"],["rom19201000","October 1920","assets/cov/R_1920_10.jpg"]]],
  ["sea-stories-magazine","Sea Stories","adventure",[["sea19290800","August 1929","assets/cov/Sea Stories August 1929.jpg"]]],
  ["short-stories","Short Stories","adventure",[["sho19160400","April 1916","assets/cov/ShS_1916_04.jpg"],["sho19240710","July 10 1924","assets/cov/SS1924_07_10.jpg"],["sho19250610","June 10 1925","assets/cov/sho19250610.jpg"],["sho19260810","August 10 1926","assets/cov/Short Stories August 10 1926.jpg"]]],
  ["startling-stories","Startling Stories","scifi",[["sta19390100","January 1939","assets/cov/STR1939_01.jpg"],["sta19390300","March 1939","assets/cov/STR1939_03.jpg"],["sta19390500","May 1939","assets/cov/STR1939_05.jpg"],["sta19391100","November 1939","assets/cov/STR1939_11.jpg"],["sta19400100","January 1940","assets/cov/STR1940_01.jpg"],["sta19400500","May 1940","assets/cov/STR1940_05.jpg"],["sta19411100","November 1941","assets/cov/STR1941_11.jpg"],["sta19460700","July 1946","assets/cov/STR1946_06.jpg"],["sta19470100","January 1947","assets/cov/STR1947_01.jpg"],["sta19470500","May 1947","assets/cov/STR1947_05.jpg"],["sta19510300","March 1951","assets/cov/STR1951_03.jpg"],["sta19511100","November 1951","assets/cov/STR1951_11.jpg"],["sta19521200","December 1952","assets/cov/STR1952_12.jpg"],["sta19550100","Winter 1955","assets/cov/STR1955_WIN.jpg"],["sta19550700","Summer 1955","assets/cov/STR1955_SUM.jpg"]]],
  ["sweetheart-stories","Sweetheart Stories","romance",[["swe19420800","August 1942","assets/cov/SwS_1942_08.jpg"]]],
  ["thrilling-adventures","Thrilling Adventures","adventure",[["tad19320700","July 1932","assets/cov/tad19320700.jpg"],["tad19390600","June 1939","assets/cov/tad19390600.jpg"],["tad19390800","August 1939","assets/cov/tad19390800.jpg"]]],
  ["top-notch-magazine","Top-Notch","adventure",[["top19120201","February 1912","assets/cov/TN_1912_02.jpg"],["top19130301","March 1913","assets/cov/TN_1913_03.jpg"],["top19150501","May 1 1915","assets/cov/TN_1915_05_01.jpg"],["top19171015","October 15 1917","assets/cov/top19171015.jpg"],["top19260601","June 1 1926","assets/cov/top19260601.jpg"]]],
  ["weird-tales","Weird Tales","weird",[["wei19350100","January 1935","assets/cov/wei19350100.jpg"],["wei19360809","Aug/ Sept 1936","assets/cov/Weird Tales August-September 1936.jpg"],["wei19361000","October 1936","assets/cov/WT_1936_10.jpg"],["wei19370700","July 1937","assets/cov/Weird Tales July 1937.jpg"],["wei19371000","October 1937","assets/cov/WT_1937_10.jpg"],["wei19371200","December 1937","assets/cov/WT_1937_12.jpg"],["wei19380200","February 1938","assets/cov/Weird Tales February 1938.jpg"],["wei19380300","March 1938","assets/cov/WT_1938_03.jpg"],["wei19380700","July 1938","assets/cov/WT_1938_07.jpg"],["wei19381100","November 1938","assets/cov/WT_1938_11.jpg"],["wei19390400","April 1939","assets/cov/WT_1939_04.jpg"]]],
  ["western-story-magazine","Western Story","western",[["wsm19221125","November 25 1922","assets/cov/WSM_1922_11_25.jpg"],["wsm19260605","June 5 1926","assets/cov/WSM_1926_06_05.jpg"],["wsm19340512","May 12 1934","assets/cov/wsm19340512.jpg"],["wsm19400727","July 27 1940","assets/cov/WSM_1940_07_27.jpg"]]],
  ["wonder-stories-quarterly","Wonder Stories Quarterly","scifi",[["wsq19300700","Summer 1930","assets/cov/WSQ_1930_SUM.jpg"],["wsq19301000","Fall 1930","assets/cov/WSQ_1930_FAL.jpg"],["wsq19310400","Spring 1931","assets/cov/WSQ_1931_SPR.jpg"],["wsq19311000","Fall 1931","assets/cov/WSQ_1931_FAL.jpg"],["wsq19310100","Winter 1931","assets/cov/WSQ_1931_WIN.jpg"],["wsq19320400","Spring 1932","assets/cov/WSQ_1932_SPR.jpg"]]],
  ["wonder-stories","Wonder Stories","scifi",[["won19301200","December 1930","assets/cov/Wonder Stories December 1930.jpg"],["won19310100","January 1931","assets/cov/Wonder Stories January 1931.jpg"],["won19310200","February 1931","assets/cov/Wonder Stories February 1931.jpg"],["won19310300","March 1931","assets/cov/Wonder Stories March 1931.jpg"],["won19310400","April 1931","assets/cov/Wonder Stories April 1931.jpg"],["won19310500","May 1931","assets/cov/Wonder Stories May 1931.jpg"],["won19310600","June 1931","assets/cov/Wonder Stories June 1931.jpg"],["won19310700","July 1931","assets/cov/Wonder Stories July 1931.jpg"],["won19310800","August 1931","assets/cov/Wonder Stories August 1931.jpg"],["won19311000","October 1931","assets/cov/Wonder Stories October 1931.jpg"],["won19320800","August 1932","assets/cov/Wonder Stories August 1932.jpg"],["won19340800","August 1934","assets/cov/Wonder Stories August 1934.jpg"]]],
  ];

  const seriesBySlug = new Map(SERIES.map((entry) => [entry[0], entry]));
  const seriesCache = new Map();

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function decodeEntities(value) {
    const named = { amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"' };
    return String(value || "")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeCodePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_, decimal) => safeCodePoint(parseInt(decimal, 10)))
      .replace(/&([a-z]+);/gi, (match, name) => named[name.toLowerCase()] || match);
  }

  function safeCodePoint(code) {
    try {
      return String.fromCodePoint(code);
    } catch (_) {
      return " ";
    }
  }

  function plainText(html) {
    return decodeEntities(String(html || "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
  }

  async function responseText(response) {
    if (!response) return "";
    if (typeof response.text === "function") {
      const value = await response.text();
      if (typeof value === "string") return value;
    }
    return typeof response.body === "string" ? response.body : "";
  }

  async function fetchHTML(url) {
    if (typeof globalThis.fetchv2 !== "function") throw new Error("Pulp Magazines Project requires the fetchv2 bridge.");
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await sleep(1200);
      let response = null;
      try {
        response = await globalThis.fetchv2(url, DEFAULT_HEADERS, "GET", null, { followRedirects: true, maxBytesHint: 1024 * 1024, responseClass: "text" });
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        continue;
      }
      const status = Number(response && response.status);
      if (!response || response.ok === false || (status && (status < 200 || status >= 300))) {
        lastError = new Error(`Pulp Magazines Project request failed with HTTP ${status || "error"}.`);
        if (status && !RETRYABLE_STATUS.has(status)) break;
        continue;
      }
      if (response.bodyDropped) throw new Error("Pulp Magazines Project response was dropped.");
      return responseText(response);
    }
    throw lastError || new Error("Pulp Magazines Project request failed.");
  }

  // ---- ids, urls ----------------------------------------------------------

  function seriesURL(slug) {
    return `${BASE_URL}/content/view/issues/${slug}.html`;
  }

  function coverURL(coverPath) {
    if (!coverPath) return "";
    return `${BASE_URL}/content/view/issues/${String(coverPath).split("/").map((part) => encodeURIComponent(part)).join("/")}`;
  }

  function pdfURL(base) {
    return `${BASE_URL}/collections/pdf/${base}.pdf`;
  }

  // "slug/base", or the issue href "<series page>#base".
  function parseId(value) {
    const input = String(value || "").trim();
    const hrefMatch = input.match(/^https:\/\/(?:www\.)?pulpmags\.org\/content\/view\/issues\/([a-z0-9-]+)\.html#([A-Za-z0-9_-]+)$/);
    const parts = hrefMatch ? [hrefMatch[1], hrefMatch[2]] : input.split("/");
    if (parts.length !== 2 || !/^[a-z0-9][a-z0-9-]{0,80}$/.test(parts[0]) || !/^[A-Za-z0-9_-]{3,40}$/.test(parts[1])) {
      throw new Error("Invalid Pulp Magazines Project issue id.");
    }
    return { slug: parts[0], base: parts[1], id: `${parts[0]}/${parts[1]}` };
  }

  function allowedSeries(slug) {
    if (HIDDEN_SERIES.has(slug)) throw new Error("This magazine is hidden by the content filter.");
    const entry = seriesBySlug.get(slug);
    if (!entry) throw new Error("This magazine is not part of the reviewed catalogue.");
    return entry;
  }

  function issueDate(base) {
    const match = String(base).match(/(\d{4})(\d{2})(\d{2})$/);
    if (!match) return "";
    const month = Math.min(12, Math.max(1, Number(match[2]) || 1));
    const day = Math.min(31, Math.max(1, Number(match[3]) || 1));
    return `${match[1]}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  function sortKey(base) {
    const match = String(base).match(/(\d{8})$/);
    return match ? match[1] : "00000000";
  }

  function issueItem(entry, issue) {
    const [slug, name, group] = entry;
    const [base, label, cover] = issue;
    const href = `${seriesURL(slug)}#${base}`;
    const title = label ? `${name} (${label})` : name;
    const item = {
      id: `${slug}/${base}`,
      href,
      url: href,
      title,
      description: `${name}${label ? `, ${label}` : ""}. Public-domain pulp magazine scan (PDF) from the Pulp Magazines Project.`,
      author: "",
      genres: [GROUPS[group] || "Pulp magazine"],
      status: "Completed",
      date: issueDate(base),
    };
    const image = coverURL(cover);
    if (image) item.image = image;
    return item;
  }

  // ---- catalogue (snapshot) ----------------------------------------------

  function allIssues(filter) {
    const out = [];
    SERIES.forEach((entry) => {
      if (HIDDEN_SERIES.has(entry[0])) return;
      if (filter && !filter(entry)) return;
      entry[3].forEach((issue) => out.push({ entry, issue }));
    });
    return out;
  }

  function sortedIssues(filter, descending) {
    const list = allIssues(filter);
    list.sort((left, right) => {
      const a = sortKey(left.issue[0]);
      const b = sortKey(right.issue[0]);
      if (a !== b) return descending ? (a < b ? 1 : -1) : (a < b ? -1 : 1);
      return left.issue[0] < right.issue[0] ? -1 : 1;
    });
    return list;
  }

  function pageOf(list, page) {
    const current = Math.max(1, Number(page) || 1);
    const start = (current - 1) * PAGE_SIZE;
    const slice = list.slice(start, start + PAGE_SIZE);
    return { items: slice.map(({ entry, issue }) => issueItem(entry, issue)), hasMore: start + slice.length < list.length };
  }

  function tokens(query) {
    return String(query || "").normalize("NFKC").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 8);
  }

  async function searchResults(query, page = 1) {
    const words = tokens(query);
    if (words.some((word) => ADULT_WORDS.has(word))) return { items: [], hasMore: false };
    const list = sortedIssues((entry) => {
      const haystack = `${entry[1]} ${GROUPS[entry[2]] || ""}`.toLowerCase();
      return words.every((word) => haystack.includes(word)) || words.length === 0;
    }, false);
    // Series-name matches first; then any issue whose label/id matches every word.
    const byName = words.length ? list : sortedIssues(null, true);
    const seen = new Set(byName.map((hit) => hit.issue[0]));
    const extra = words.length
      ? sortedIssues(null, false).filter(({ entry, issue }) => !seen.has(issue[0])
        && words.every((word) => `${entry[1]} ${issue[1]} ${issue[0]}`.toLowerCase().includes(word)))
      : [];
    return pageOf(byName.concat(extra), page);
  }

  // ---- live verification --------------------------------------------------

  function parseSeriesPage(html) {
    const rows = String(html || "").split(/<tr[\s>]/i).slice(1);
    const issues = [];
    rows.forEach((row) => {
      const pdf = row.match(/collections\/pdf\/([A-Za-z0-9_-]+)\.pdf/);
      if (!pdf) return;
      const cover = (row.match(/<img[^>]+src="(assets\/cov\/[^"]+)"/i) || [])[1] || "";
      const label = plainText((row.match(/class="style18"[^>]*>([\s\S]*?)<\/div>/i) || [])[1] || "");
      issues.push({ base: pdf[1], label, cover });
    });
    return issues;
  }

  async function liveIssue(idValue) {
    const parsed = parseId(idValue);
    const entry = allowedSeries(parsed.slug);
    let issues = seriesCache.get(parsed.slug);
    if (!issues) {
      const html = await fetchHTML(seriesURL(parsed.slug));
      if (!/Pulp Magazines|collections\/pdf\//i.test(html)) throw new Error("Pulp Magazines Project returned an unexpected page.");
      issues = parseSeriesPage(html);
      if (!issues.length) throw new Error("Pulp Magazines Project series page lists no issues.");
      if (seriesCache.size >= 8) seriesCache.delete(seriesCache.keys().next().value);
      seriesCache.set(parsed.slug, issues);
    }
    const issue = issues.find((candidate) => candidate.base === parsed.base);
    if (!issue) throw new Error("This issue is not listed on its magazine page.");
    return { parsed, entry, issue };
  }

  async function extractDetails(id) {
    const { entry, issue } = await liveIssue(id);
    return issueItem(entry, [issue.base, issue.label, issue.cover]);
  }

  async function extractResources(id) {
    const { parsed, issue } = await liveIssue(id);
    return [{
      format: "pdf",
      url: pdfURL(issue.base),
      fileName: `${parsed.slug}-${issue.base}.pdf`,
      headers: { Referer: `${BASE_URL}/` },
    }];
  }

  // ---- discovery ----------------------------------------------------------

  const FEEDS = [
    { id: "newest", title: "Latest cover dates", filter: null, descending: true },
    { id: "oldest", title: "Earliest issues", filter: null, descending: false },
    ...Object.keys(GROUPS).map((group) => ({ id: group, title: GROUPS[group], filter: (entry) => entry[2] === group, descending: true })),
  ];

  async function discoveryHome() {
    const sections = FEEDS
      .map((feed) => ({ id: feed.id, title: feed.title, items: pageOf(sortedIssues(feed.filter, feed.descending), 1).items }))
      .filter((section) => section.items.length);
    if (!sections.length) throw new Error("The Pulp Magazines catalogue is empty.");
    return { sections };
  }

  async function discoveryFeed(feedID, page = 1) {
    const wanted = String(feedID || "").toLowerCase();
    const feed = FEEDS.find((entry) => entry.id === wanted) || FEEDS[0];
    return pageOf(sortedIssues(feed.filter, feed.descending), page);
  }

  const handlers = { searchResults, extractDetails, extractResources, discoveryHome, discoveryFeed };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
