// A small stand-in for the Baka-Tsuki MediaWiki Action API (formatversion=2), built from invented
// fixture pages (pages.json, subpages.json, parse-*.json). Shared by test.mjs and scripts/module-tester.mjs.
import { readFile } from "node:fs/promises";

const dir = new URL("./", import.meta.url);
const load = async (name) => JSON.parse(await readFile(new URL(name, dir), "utf8"));

export async function fakeApi(url, overrides = {}) {
  const p = Object.fromEntries(new URL(url).searchParams);
  const pages = await load("pages.json");
  const catNames = (page) => (page.categories || []).map((row) => row.title.replace(/^Category:/, ""));
  const strip = (page, props) => {
    const out = { pageid: page.pageid, ns: page.ns, title: page.title };
    if (/categories/.test(props || "")) out.categories = page.categories;
    if (/pageimages/.test(props || "") && page.thumbnail) out.thumbnail = page.thumbnail;
    if (/revisions/.test(props || "")) out.revisions = [{ slots: { main: { content: page.wikitext } } }];
    if (/info/.test(props || "")) out.length = page.length;
    return out;
  };
  if (p.generator === "categorymembers") {
    const wanted = p.gcmtitle.replace(/^Category:/, "");
    const all = pages.filter((page) => catNames(page).includes(wanted)).sort((a, b) => a.title.localeCompare(b.title));
    const start = p.gcmcontinue ? Number(p.gcmcontinue) : 0;
    const limit = overrides.feedLimit || Number(p.gcmlimit);
    const slice = all.slice(start, start + limit);
    const body = { batchcomplete: true, query: { pages: slice.map((page) => strip(page, p.prop)).reverse() } };
    if (start + limit < all.length) body.continue = { gcmcontinue: String(start + limit), continue: "gcmcontinue||" };
    return body;
  }
  if (p.list === "categorymembers") {
    const wanted = p.cmtitle.replace(/^Category:/, "");
    return { batchcomplete: true, query: { categorymembers: pages.filter((page) => catNames(page).includes(wanted)).map((page) => ({ pageid: page.pageid, ns: 0, title: page.title })) } };
  }
  if (p.generator === "allpages") {
    const sub = await load("subpages.json");
    if (p.gapprefix !== "Fixture Saga:") return { batchcomplete: true, query: { pages: [] } };
    return sub;
  }
  if (p.action === "parse") {
    const names = {
      "Fixture Saga:Volume 1 Chapter 1": "parse-chapter.json",
      "Fixture Saga:Volume 1 Chapter 2": "parse-empty.json",
      "Fixture Saga:Volume 1 Chapter 10": "parse-spanish.json",
      "Fixture Saga:Volume 1 Epilogue": "parse-strong.json",
      "Fixture Saga:Volume 3": "parse-adult-category.json",
      "Fixture Saga:Volume 2 Chapter 2": "parse-redirect.json",
    };
    if (p.page === "Fixture Saga:Volume 1 Prologue") {
      const chapter = await load("parse-chapter.json");
      return { parse: { ...chapter.parse, title: p.page } };
    }
    if (names[p.page]) return load(names[p.page]);
    return { error: { code: "missingtitle", info: "missing" } };
  }
  if (p.action === "query" && p.titles) {
    const wanted = p.titles.split("|");
    const found = wanted.map((title) => pages.find((page) => page.title === title) || { ns: 0, title, missing: true });
    const rows = found.map((page) => (page.missing ? { ns: 0, title: page.title, missing: true } : strip(page, p.prop)));
    if (overrides.lookupContinues && /categories/.test(p.prop || "")) {
      return { query: { pages: rows }, continue: { clcontinue: "x|y", continue: "||" } };
    }
    return { batchcomplete: true, query: { pages: rows } };
  }
  throw new Error(`Unexpected Baka-Tsuki request: ${url}`);
}
