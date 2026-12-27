import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];
const expectedHandlers = {
  "internet-archive": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "internet-archive-publications": ["searchResults", "extractDetails", "extractResources"],
  "internet-archive-magazines": ["searchResults", "extractDetails", "extractResources"],
  pulpmags: ["searchResults", "extractDetails", "extractResources"],
  "anarchist-library": ["searchResults", "extractDetails", "extractResources"],
  unglueit: ["searchResults", "extractDetails", "extractResources"],
  gutenberg: ["searchResults", "extractDetails", "extractResources"],
  openlibrary: ["searchResults", "extractDetails", "extractResources"],
  "internet-archive-text": ["searchResults", "extractDetails", "extractChapters", "extractText"],
  novelcool: ["searchResults", "extractDetails", "extractChapters", "extractText"],
  "presidency-project": ["searchResults", "extractDetails", "extractChapters", "extractText"],
  wuxiaworld: ["searchResults", "extractDetails", "extractChapters", "extractText"],
  lnori: ["searchResults", "extractDetails", "extractChapters", "extractText"],
  readnovelfull: ["searchResults", "extractDetails", "extractChapters", "extractText"],
  lightnovelheaven: ["searchResults", "extractDetails", "extractChapters", "extractText"],
  wikibooks: ["searchResults", "extractDetails", "extractChapters", "extractText"],
  wikiquote: ["searchResults", "extractDetails", "extractChapters", "extractText"],
  wikisource: ["searchResults", "extractDetails", "extractChapters", "extractText"],
  "baka-tsuki": ["searchResults", "extractDetails", "extractChapters", "extractText"],
  witchculttranslation: ["searchResults", "extractDetails", "extractChapters", "extractText"],
  mangafire: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  weebcentral: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "dynasty-scans": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  mangakatana: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  readmanga: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  mangatown: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  mangapill: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "anime-sama": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "scan-vf": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "tortuga-ceviri": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "orion-scans": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "vortex-scans": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  toonary: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "thunder-scans": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "magus-manga": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  dreamscan: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  aniverse: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  mangaverse: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  webton: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  leercapitulo: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "madara-scans": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "lelscan-vf": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "sing-manga": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "lagoon-scans": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "tritinia-scans": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  toongrab: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  sushiscan: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  lelmanga: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  komikcast: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  mangade: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  fanfox: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "flame-comics": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  mangahere: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  mgread: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  xcomic: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  mangaread: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  aquamanga: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  mangasushi: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  hayalistic: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  oriyami: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  mangafreak: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  mangak: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "haikyuu": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "gachiakuta": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "solo-leveling": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "beginning-after-the-end": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "kagurabachi": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "black-clover": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "ichi-the-witch": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "sakamoto-days": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "blue-lock": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "one-punch-man": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "kingdom": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "bleach": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "jujutsu-kaisen": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "tcb-scans": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  onma: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "manga-scantrad": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "team-x": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "in-manga": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  truyenqq: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  mangaswan: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  mangaclub: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  manhuapan: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  mangadoom: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  "azora-manga": ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  openmanga: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  trmanga: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
  webtoons: ["searchResults", "extractDetails", "extractChapters", "extractImages"],
};

function fail(message) {
  failures.push(message);
}

async function sha256(relativePath) {
  const data = await readFile(path.join(root, relativePath));
  return createHash("sha256").update(data).digest("hex");
}

async function readJSON(relativePath) {
  try {
    return JSON.parse(await readFile(path.join(root, relativePath), "utf8"));
  } catch (error) {
    fail(`${relativePath}: invalid JSON (${error.message})`);
    return null;
  }
}

function validRelativePath(value) {
  return typeof value === "string"
    && value.length > 0
    && !path.isAbsolute(value)
    && !value.split(/[\\/]/).includes("..")
    && !value.includes("://");
}

async function verifyDescriptor(label, descriptor) {
  if (!descriptor || !validRelativePath(descriptor.path)) {
    fail(`${label}: invalid asset path`);
    return;
  }
  if (!/^[a-f0-9]{64}$/.test(descriptor.sha256 || "")) {
    fail(`${label}: invalid SHA-256`);
    return;
  }
  try {
    const actual = await sha256(descriptor.path);
    if (actual !== descriptor.sha256) fail(`${label}: hash mismatch for ${descriptor.path}`);
  } catch (error) {
    fail(`${label}: missing asset ${descriptor.path} (${error.message})`);
  }
}

async function walk(directory, prefix = "") {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relative = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...await walk(path.join(directory, entry.name), relative));
    else files.push(relative);
  }
  return files.sort();
}

const allFiles = await walk(root);
for (const file of allFiles) {
  if (/\.zip$/i.test(file)) fail(`${file}: ZIP files are not allowed`);
  if (file.endsWith(".json")) await readJSON(file);
}

const index = await readJSON("index.json");
if (index) {
  if (index.schemaVersion !== 1) fail("index.json: schemaVersion must be 1");
  if (!Array.isArray(index.modules) || index.modules.length < 1) fail("index.json: expected at least one module");
  const identities = new Set();

  for (const entry of index.modules || []) {
    const entryIdentities = new Set([entry.id, entry.familyID].map((identity) => String(identity || "").toLowerCase()));
    for (const identity of entryIdentities) {
      if (!/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(identity || "")) fail(`index.json: invalid identity ${identity}`);
      if (identities.has(identity)) fail(`index.json: duplicate identity ${identity}`);
      identities.add(identity);
    }
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(entry.version || "")) fail(`${entry.id}: invalid version`);
    await verifyDescriptor(`${entry.id} manifest`, entry.manifest);
    await verifyDescriptor(`${entry.id} icon`, entry.icon);

    const manifest = entry.manifest?.path ? await readJSON(entry.manifest.path) : null;
    if (!manifest) continue;
    for (const key of ["id", "familyID", "name", "version", "language", "contentType", "contentRating", "releaseTrack", "status"]) {
      if (manifest[key] !== entry[key]) fail(`${entry.id}: index/manifest mismatch for ${key}`);
    }
    if (JSON.stringify(manifest.icon) !== JSON.stringify(entry.icon)) fail(`${entry.id}: index/manifest icon mismatch`);
    if (manifest.contractVersion !== 1) fail(`${entry.id}: contractVersion must be 1`);
    if (!Array.isArray(manifest.allowedHosts) || manifest.allowedHosts.length === 0) fail(`${entry.id}: allowedHosts is empty`);
    if (!manifest.allowedHosts.some((host) => new URL(manifest.baseURL).hostname === host)) fail(`${entry.id}: base host is not explicitly allowed`);
    if ((manifest.limits?.maxScriptBytes || 0) > 512 * 1024) fail(`${entry.id}: maxScriptBytes exceeds app contract`);
    await verifyDescriptor(`${entry.id} entry`, manifest.entry);
    await verifyDescriptor(`${entry.id} manifest icon`, manifest.icon);
    for (const [fixtureIndex, fixture] of (manifest.fixtures || []).entries()) {
      await verifyDescriptor(`${entry.id} fixture ${fixtureIndex}`, fixture);
    }

    const moduleFolder = path.basename(path.dirname(entry.manifest.path));
    const source = await readFile(path.join(root, manifest.entry.path), "utf8");
    for (const handler of expectedHandlers[moduleFolder] || []) {
      if (!new RegExp(`\\b${handler}\\b`).test(source)) fail(`${entry.id}: missing ${handler} export`);
    }
    if (/\beval\s*\(|\bnew\s+Function\s*\(/.test(source)) fail(`${entry.id}: dynamic code evaluation is forbidden`);
    if (/\b(?:localStorage|sessionStorage)\s*\./.test(source)) fail(`${entry.id}: browser storage is forbidden`);
    const scriptSize = (await stat(path.join(root, manifest.entry.path))).size;
    if (scriptSize > manifest.limits.maxScriptBytes) fail(`${entry.id}: script exceeds declared maxScriptBytes`);

    const icon = await readFile(path.join(root, manifest.icon.path));
    if (!icon.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) fail(`${entry.id}: icon is not a PNG`);
  }
}

if (failures.length > 0) {
  console.error(`Repository verification failed (${failures.length}):`);
  for (const message of failures) console.error(`- ${message}`);
  process.exitCode = 1;
} else {
  console.log(`Repository verification passed: ${allFiles.length} files, ${index.modules.length} modules, all hashes exact.`);
}
