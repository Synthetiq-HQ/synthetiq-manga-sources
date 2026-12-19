"use strict";

(() => {
  const BASE_URL = "https://mangafire.to";
  const API_LIMIT = 200;
  const MAX_CHAPTER_PAGES = 64;
  const EXCLUDED_GENRE_IDS = [7, 268929, 268930, 268932];
  const API_HEADERS = {
    Accept: "application/json,text/plain,*/*",
    Referer: `${BASE_URL}/`,
    "X-Requested-With": "XMLHttpRequest",
  };
  const MAX_ATTEMPTS = 3;
  // The API rate-limits sustained bursts with 429s; keep a floor between
  // API calls so a full reader walk stays under the burst budget.
  const MIN_REQUEST_SPACING = 500;
  let lastRequestAt = 0;
  let protectionRequired = false;
  let headlessUnsupported = false;
  let apiV2Required = false;
  let signerPromise = null;

  function sleep(milliseconds) {
    return new Promise((resolve) => {
      if (typeof globalThis.setTimeout === "function") globalThis.setTimeout(resolve, milliseconds);
      else Promise.resolve().then(resolve);
    });
  }

  function decodeEntities(value) {
    const named = {
      amp: "&",
      apos: "'",
      gt: ">",
      lt: "<",
      nbsp: " ",
      quot: '"',
    };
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
      .replace(/\s*\n\s*/g, "\n")
      .trim();
  }

  function parseJSON(value) {
    if (value && typeof value === "object") return value;
    const text = String(value || "").trim();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch (_) {
      return null;
    }
  }

  function JSONFromHTML(html) {
    const pre = String(html || "").match(/<pre\b[^>]*>([\s\S]*?)<\/pre>/i);
    return parseJSON(decodeEntities(pre ? pre[1] : stripHTML(html)));
  }

  function assertAPIURL(value) {
    const target = new URL(String(value || ""));
    if (target.protocol !== "https:" || target.hostname !== "mangafire.to" || !target.pathname.startsWith("/api/")) {
      throw new Error("MangaFire requests are restricted to its HTTPS API.");
    }
    return target.toString();
  }

  function protectionValue(value) {
    const text = String(value || "");
    if (/^-?[0-9]+(?:\.[0-9]+)?$/.test(text)) return Number(text);
    if (text === "true") return true;
    if (text === "false") return false;
    return text;
  }

  function protectionRequest(value) {
    const target = new URL(assertAPIURL(value));
    target.searchParams.delete("vrf");
    const params = {};
    for (const [rawKey, rawValue] of target.searchParams.entries()) {
      const isArray = rawKey.endsWith("[]");
      const key = isArray ? rawKey.slice(0, -2) : rawKey;
      const value = key === "keyword" || key === "q" ? rawValue : protectionValue(rawValue);
      if (!Object.prototype.hasOwnProperty.call(params, key)) {
        params[key] = isArray ? [value] : value;
      } else {
        if (!Array.isArray(params[key])) params[key] = [params[key]];
        params[key].push(value);
      }
    }
    return {
      target,
      path: target.pathname,
      params,
      cacheKey: `${target.pathname}?${target.searchParams.toString()}`,
    };
  }

  function protectedFetchActionScript(requests) {
    const specs = requests.map((entry) => {
      const isObj = entry && typeof entry === "object";
      const request = protectionRequest(isObj ? entry.url : entry);
      return {
        path: request.path.replace(/^\/api(?:\/v2)?/, ""),
        params: request.params,
        paginate: Boolean(isObj && entry.paginate),
        maxPages: isObj && Number.isInteger(entry.maxPages) ? entry.maxPages : 1,
      };
    });
    return "(() => {\n  const resultKey = '__synthetiqMangaFireProtectedResult';\n  const markerID = 'synthetiq-mangafire-protected-complete';\n  globalThis[resultKey] = null;\n  const finish = () => {\n    let marker = document.getElementById(markerID);\n    if (!marker) {\n      marker = document.createElement('div');\n      marker.id = markerID;\n      marker.hidden = true;\n      const rootEl = document.body || document.documentElement;\n      if (rootEl) rootEl.appendChild(marker);\n    }\n  };\n  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));\n  const hasMoreFromMeta = (meta, page) => {\n    if (!meta || typeof meta !== 'object') return false;\n    if (typeof meta.has_more === 'boolean') return meta.has_more;\n    if (typeof meta.hasNext === 'boolean') return meta.hasNext;\n    const last = Number(meta.lastPage !== undefined ? meta.lastPage : meta.last_page);\n    return Number.isFinite(last) ? page < last : false;\n  };\n  const cloneParams = (params, extraPage) => {\n    const out = {};\n    for (const [k, v] of Object.entries(params || {})) {\n      if (k === 'vrf') continue;\n      out[k] = Array.isArray(v) ? v.slice() : v;\n    }\n    if (extraPage !== undefined) out.page = extraPage;\n    return out;\n  };\n  const runSpec = async (spec, fetchOne) => {\n    const first = await fetchOne(spec.path, cloneParams(spec.params));\n    if (!spec.paginate) return first;\n    const pages = [first];\n    let page = Number((first && first.meta && first.meta.page) || (spec.params && spec.params.page) || 1);\n    while (page < spec.maxPages && hasMoreFromMeta(pages[pages.length - 1] && pages[pages.length - 1].meta, page)) {\n      page += 1;\n      await wait(120);\n      pages.push(await fetchOne(spec.path, cloneParams(spec.params, page)));\n    }\n    if (hasMoreFromMeta(pages[pages.length - 1] && pages[pages.length - 1].meta, page)) {\n      throw new Error('MangaFire chapter list exceeds the ' + spec.maxPages + '-page safety limit.');\n    }\n    return { __paged: true, pages };\n  };\n  void (async () => {\n    try {\n      const moduleURL = Array.from(document.querySelectorAll('link[rel=\"modulepreload\"], link[rel=\"preload\"], script[src]'))\n        .map((el) => el.href || el.src || '')\n        .find((href) => href.includes('/polyfill-') && href.split('?')[0].endsWith('.js'));\n      if (!moduleURL) throw new Error('MangaFire protection module was not found.');\n      const protection = await import(moduleURL);\n      if (typeof protection.a !== 'function') throw new Error('MangaFire protection module changed.');\n      const specs = __SPECS__;\n      let fetchOne;\n      if (typeof protection.c === 'function' && typeof protection.c.create === 'function') {\n        const client = protection.c.create({\n          baseURL: '/api/v2',\n          withCredentials: true,\n          headers: { Accept: 'application/json', 'Content-Type': 'application/json' }\n        });\n        client.interceptors.request.use((cfg) => protection.a(cfg, (c) => client.getUri(c)));\n        client.interceptors.response.use(\n          (res) => (typeof protection.r === 'function' ? protection.r(res) : res),\n          (err) => {\n            try { if (typeof protection.i === 'function') protection.i(err); } catch (_) {}\n            try { if (typeof protection.o === 'function') protection.o(err); } catch (_) {}\n            return Promise.reject(err);\n          }\n        );\n        const decodeBody = (data) => {\n          if (data instanceof ArrayBuffer) return JSON.parse(new TextDecoder().decode(new Uint8Array(data)));\n          if (ArrayBuffer.isView(data)) return JSON.parse(new TextDecoder().decode(data));\n          if (typeof data === 'string') return JSON.parse(data);\n          return data;\n        };\n        fetchOne = async (reqPath, params, retried) => {\n          try {\n            const res = await client.request({ method: 'GET', url: reqPath, params });\n            const payload = decodeBody(res && res.data);\n            if (!payload || typeof payload !== 'object') throw new Error('MangaFire API v2 returned no JSON.');\n            return payload;\n          } catch (err) {\n            const status = err && err.response && err.response.status;\n            let errData = err && err.response && err.response.data;\n            try { errData = decodeBody(errData); } catch (_) {}\n            const msg = (errData && (errData.message || errData.error)) || (err && err.message) || ('MangaFire HTTP ' + (status || 'error'));\n            if (!retried && (String(msg).toLowerCase().includes('token') || status === 401 || status === 403)) {\n              await wait(150);\n              return fetchOne(reqPath, cloneParams(params), true);\n            }\n            throw new Error(String(msg));\n          }\n        };\n      } else {\n        const interceptors = [];\n        protection.a({ interceptors: { request: { use(handler) { interceptors.push(handler); } } } });\n        if (!interceptors.length) throw new Error('MangaFire request interceptor was not registered.');\n        fetchOne = async (reqPath, params) => {\n          const config = await interceptors[0]({ url: reqPath, params, headers: {} });\n          const queryParams = new URLSearchParams();\n          for (const [key, value] of Object.entries(config.params || {})) {\n            if (Array.isArray(value)) value.forEach((entry) => queryParams.append(key + '[]', String(entry)));\n            else queryParams.append(key, String(value));\n          }\n          const query = queryParams.toString();\n          const response = await fetch('/api' + reqPath + (query ? '?' + query : ''), {\n            headers: { Accept: 'application/json,text/plain,*/*', 'X-Requested-With': 'XMLHttpRequest' }\n          });\n          const payload = await response.json();\n          if (!response.ok) throw new Error(payload.message || ('MangaFire HTTP ' + response.status));\n          return payload;\n        };\n      }\n      const output = [];\n      for (let idx = 0; idx < specs.length; idx += 1) {\n        if (idx > 0) await wait(100);\n        output.push(await runSpec(specs[idx], fetchOne));\n      }\n      globalThis[resultKey] = JSON.stringify({ ok: true, payloads: output });\n    } catch (error) {\n      globalThis[resultKey] = JSON.stringify({\n        ok: false,\n        error: String(error && error.message ? error.message : error)\n      });\n    } finally {\n      finish();\n    }\n  })();\n})()".replace("__SPECS__", () => JSON.stringify(specs));
  }

  async function protectedPageJSON(requests) {
    const snapshot = await globalThis.pagev2({
      url: `${BASE_URL}/`,
      headers: { Accept: "text/html,application/xhtml+xml", Referer: `${BASE_URL}/` },
      userAgent: null,
      timeoutMilliseconds: 30_000,
      settleMilliseconds: 100,
      includeHTML: false,
      captureResponseBodies: false,
      maxEntries: 16,
      maxResponseCharacters: 1_000_000,
      // WKWebView.evaluateJavaScript cannot bridge a JavaScript Promise or an
      // array of page-realm objects. Start the async work without returning
      // its Promise, wait for a DOM marker, then bridge one JSON string.
      actionScript: protectedFetchActionScript(requests),
      returnScript: "globalThis.__synthetiqMangaFireProtectedResult || JSON.stringify({ ok: false, error: 'MangaFire protected request did not finish.' })",
      waitForSelector: "#synthetiq-mangafire-protected-complete",
      waitForURLIncludes: null,
      waitForRequestURLIncludes: null,
      waitForResponseURLIncludes: null,
      waitForResponseBodyIncludes: null,
    });
    const result = parseJSON(snapshot && snapshot.evaluatedData);
    if (!result || result.ok !== true) {
      throw new Error(
        result && result.error
          ? String(result.error)
          : "MangaFire protected request returned no result."
      );
    }
    const payloads = result.payloads;
    if (!Array.isArray(payloads) || payloads.length !== requests.length) {
      throw new Error("MangaFire protected request returned incomplete data.");
    }
    return payloads;
  }

  // The site protects every API call with a per-request `vrf` signature that
  // its obfuscated polyfill computes from the request path, its parameters,
  // the `__config`/`__build` values on the home page, and navigator
  // properties. The signature is pure computation: no browser state is
  // needed, so we can run the site's own polyfill inside the module runtime
  // and sign plain fetchv2 requests. This is the documented exception to the
  // "no dynamic code" rule (see docs/SECURITY.md and
  // scripts/verify-repository.mjs); every other module stays eval-free.

  function sandboxDocumentStub() {
    const makeElement = (tag) => {
      const element = {
        tagName: String(tag || "div").toUpperCase(),
        nodeName: String(tag || "div").toUpperCase(),
        nodeType: 1,
        children: [],
        style: {},
        dataset: {},
        classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
        appendChild(child) { this.children.push(child); return child; },
        removeChild(child) { return child; },
        insertBefore(child) { this.children.push(child); return child; },
        addEventListener() {},
        removeEventListener() {},
        setAttribute() {},
        getAttribute() { return null; },
        getBoundingClientRect() { return { top: 0, left: 0, width: 0, height: 0, right: 0, bottom: 0 }; },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        cloneNode() { return makeElement(tag); },
        getContext() { return new Proxy({}, { get: (target, key) => (key in target ? target[key] : () => null) }); },
      };
      return element;
    };
    return {
      readyState: "complete",
      cookie: "",
      title: "",
      head: makeElement("head"),
      body: makeElement("body"),
      documentElement: { style: {}, dataset: {} },
      createElement: (tag) => makeElement(tag || "div"),
      createElementNS: () => makeElement("svg"),
      createEvent: () => ({ initEvent() {}, addEventListener() {}, dispatchEvent() { return true; } }),
      addEventListener() {},
      removeEventListener() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
      getElementById() { return null; },
      getElementsByTagName() { return []; },
      getElementsByClassName() { return []; },
      getElementsByName() { return []; },
    };
  }

  function defineGlobal(name, value) {
    try {
      Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    } catch (_) {
      try { globalThis[name] = value; } catch (_) { /* keep going */ }
    }
  }

  // A real browser page already has every global the polyfill reads. In
  // runtimes without a DOM (test harnesses, headless scripts) install inert
  // stubs so the signature computation still works.
  function ensureSandboxGlobals() {
    if (typeof document !== "undefined" && typeof location !== "undefined") return;
    if (typeof window === "undefined") {
      defineGlobal("window", globalThis);
    }
    if (typeof navigator === "undefined" || typeof navigator.appCodeName !== "string" || !navigator.appCodeName) {
      defineGlobal("navigator", {
        appCodeName: "Mozilla",
        userAgent: "Mozilla/5.0 (compatible; SynthetiqModule)",
        appVersion: "5.0 (compatible)",
        platform: "",
        vendor: "",
        language: "en-US",
        languages: ["en-US"],
        hardwareConcurrency: 2,
        maxTouchPoints: 0,
        cookieEnabled: false,
        onLine: true,
        javaEnabled() { return false; },
      });
    }
    if (typeof location === "undefined") {
      defineGlobal("location", {
        href: `${BASE_URL}/`,
        origin: BASE_URL,
        protocol: "https:",
        host: "mangafire.to",
        pathname: "/",
        search: "",
      });
    }
    if (typeof document === "undefined") {
      defineGlobal("document", sandboxDocumentStub());
      defineGlobal("localStorage", {
        getItem() { return null; }, setItem() {}, removeItem() {}, clear() {}, key() { return null; },
        get length() { return 0; },
      });
      defineGlobal("sessionStorage", {
        getItem() { return null; }, setItem() {}, removeItem() {}, clear() {}, key() { return null; },
        get length() { return 0; },
      });
      defineGlobal("screen", {
        width: 1440, height: 900, availWidth: 1440, availHeight: 877,
        colorDepth: 24, pixelDepth: 24, orientation: { type: "landscape-primary" },
      });
      defineGlobal("history", { pushState() {}, replaceState() {}, back() {}, forward() {}, go() {} });
      defineGlobal("matchMedia", () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
      defineGlobal("getComputedStyle", () => ({ getPropertyValue() { return ""; }, length: 0 }));
      defineGlobal("requestAnimationFrame", (callback) => setTimeout(callback, 16));
      defineGlobal("cancelAnimationFrame", (identifier) => clearTimeout(identifier));
      defineGlobal("requestIdleCallback", (callback) => setTimeout(() => callback({ didTimeout: false }), 1));
      defineGlobal("cancelIdleCallback", (identifier) => clearTimeout(identifier));
      defineGlobal("MutationObserver", class MutationObserver { observe() {} disconnect() {} takeRecords() { return []; } });
      defineGlobal("Event", class Event { constructor(type) { this.type = type; } });
      defineGlobal("CustomEvent", class CustomEvent extends Event {});
      defineGlobal("MessageEvent", class MessageEvent extends Event {});
      defineGlobal("KeyboardEvent", class KeyboardEvent extends Event { get key() { return ""; } });
      defineGlobal("PointerEvent", class PointerEvent extends Event {});
      defineGlobal("MouseEvent", class MouseEvent extends Event {});
      defineGlobal("TouchEvent", class TouchEvent extends Event {});
      defineGlobal("XMLHttpRequest", class XMLHttpRequest { open() {} send() {} setRequestHeader() {} abort() {} getResponseHeader() { return null; } });
      defineGlobal("Audio", class Audio { play() { return Promise.resolve(); } });
      defineGlobal("Image", class Image { set src(value) { this._src = value; } get src() { return this._src; } });
      defineGlobal("WebSocket", function WebSocket() {});
      defineGlobal("Worker", function Worker() {});
      defineGlobal("open", () => null);
      defineGlobal("alert", () => {});
      defineGlobal("confirm", () => true);
      defineGlobal("prompt", () => null);
      defineGlobal("print", () => {});
      defineGlobal("DeviceOrientationEvent", class DeviceOrientationEvent {
        static requestPermission() { return Promise.resolve("granted"); }
      });
    }
  }

  function assertSignerAssetURL(rawURL, baseURL = BASE_URL + "/") {
    const resolved = new URL(String(rawURL || ""), baseURL);
    const host = resolved.hostname.toLowerCase();
    const allowed = host === "mangafire.to"
      || host.endsWith(".mangafire.to")
      || host === "mfcdn.nl"
      || host.endsWith(".mfcdn.nl");
    if (resolved.protocol !== "https:" || !allowed || resolved.port || resolved.username || resolved.password) {
      throw new Error("MangaFire protection module host is not allowed.");
    }
    return resolved.toString();
  }

  async function ensureProtectionMode() {
    if (protectionRequired || headlessUnsupported || signerPromise) return;
    if (typeof globalThis.fetchv2 !== "function" || typeof globalThis.pagev2 !== "function") return;
    try {
      await loadSigner();
    } catch (_) {
      // Actual request handles fallback via pageJSON.
    }
  }

  async function loadSigner(forceRefresh = false) {
    if (signerPromise && !forceRefresh) return signerPromise;
    signerPromise = (async () => {
      const homeResponse = await globalThis.fetchv2(`${BASE_URL}/`, {
        Accept: "text/html,application/xhtml+xml",
        Referer: `${BASE_URL}/`,
      });
      if (!homeResponse || homeResponse.error) {
        throw new Error(homeResponse && homeResponse.error ? String(homeResponse.error) : "MangaFire home page request failed.");
      }
      if (!homeResponse.ok) throw new Error(`MangaFire home page returned HTTP ${homeResponse.status || "error"}.`);
      const html = String(homeResponse.body || "");
      const polyfillMatch = html.match(/href="([^"]*\/polyfill-[^"]+\.js)"/);
      if (!polyfillMatch) {
        throw new Error("MangaFire protection configuration was not found on the home page.");
      }
      const polyfillURL = assertSignerAssetURL(polyfillMatch[1], `${BASE_URL}/`);
      const polyfillResponse = await globalThis.fetchv2(polyfillURL, { Accept: "*/*" });
      if (!polyfillResponse || polyfillResponse.error || !polyfillResponse.ok) {
        throw new Error("MangaFire protection module could not be downloaded.");
      }
      const polyfillSource = String(polyfillResponse.body || "");
      const exportsMatch = polyfillSource.match(/export\s*\{([^}]*)\}/);
      const isESMImport = /^\s*import\s*[\s{*'"]/m.test(polyfillSource);
      const hasAxiosClientExport = Boolean(exportsMatch && exportsMatch[1].split(",").some((pair) => {
        const parts = pair.trim().split(/\s+as\s+/);
        return (parts.length === 2 ? parts[1] : parts[0]).trim() === "c";
      }));
      if (isESMImport || hasAxiosClientExport) {
        // API v2 delivers encrypted binary payloads (x-enc: 1) which require
        // WKWebView's native ArrayBuffer transport through pagev2.
        apiV2Required = true;
        protectionRequired = true;
        headlessUnsupported = true;
        throw new Error("MangaFire API v2 requires the interactive pagev2 browser bridge.");
      }
      const configMatch = html.match(/window\.__config\s*=\s*"([^"]+)"/);
      const buildMatch = html.match(/window\.__build\s*=\s*"([^"]+)"/);
      if (!configMatch || !buildMatch) {
        throw new Error("MangaFire protection configuration was not found on the home page.");
      }
      if (!exportsMatch) throw new Error("MangaFire protection module changed.");
      ensureSandboxGlobals();
      const bindings = exportsMatch[1].split(",").map((pair) => {
        const parts = pair.trim().split(/\s+as\s+/);
        return parts.length === 2 ? `${parts[1].trim()}: ${parts[0].trim()}` : parts[0].trim();
      });
      const wrappedSource = polyfillSource.replace(/export\s*\{[^}]*\};?/, "")
        + `\nglobalThis.__synthetiqMangaFireSigner={${bindings.join(",")}};`;
      defineGlobal("__config", configMatch[1]);
      defineGlobal("__build", buildMatch[1]);
      const factory = Function(wrappedSource);
      factory();
      const signer = globalThis.__synthetiqMangaFireSigner;
      if (!signer || typeof signer.a !== "function") {
        throw new Error("MangaFire protection module changed.");
      }
      return signer;
    })();
    try {
      await signerPromise;
    } catch (error) {
      signerPromise = null;
      throw error;
    }
    return signerPromise;
  }

  async function signRequestURL(url, signer) {
    const request = protectionRequest(url);
    const interceptors = [];
    signer.a({ interceptors: { request: { use(handler) { interceptors.push(handler); } } } });
    if (!interceptors.length) throw new Error("MangaFire request interceptor was not registered.");
    const config = await interceptors[0]({
      url: request.path.replace(/^\/api/, ""),
      params: request.params,
      headers: {},
    });
    const signed = new URL(request.target.toString());
    signed.search = "";
    if (config && config.params && typeof config.params === "object") {
      for (const [key, value] of Object.entries(config.params)) {
        if (Array.isArray(value)) value.forEach((entry) => signed.searchParams.append(`${key}[]`, String(entry)));
        else signed.searchParams.append(key, String(value));
      }
    }
    return signed.toString();
  }

  async function headlessPageJSON(url, options = {}) {
    if (typeof globalThis.fetchv2 !== "function") {
      throw new Error("MangaFire requires the fetchv2 bridge.");
    }
    let signer = await loadSigner();
    let signedURL = await signRequestURL(url, signer);
    let response = await globalThis.fetchv2(signedURL, { ...API_HEADERS, ...(options.headers || {}) });
    if (response && !response.error && !response.ok) {
      const rejected = parseJSON(response.body);
      if (rejected && /token/i.test(String(rejected.message || rejected.error || ""))) {
        // The site rotates its protection configuration; refresh once.
        signer = await loadSigner(true);
        signedURL = await signRequestURL(url, signer);
        response = await globalThis.fetchv2(signedURL, { ...API_HEADERS, ...(options.headers || {}) });
      }
    }
    if (!response) throw new Error("MangaFire API returned no response.");
    if (response.error) throw new Error(String(response.error));
    if (!response.ok) {
      const rejected = parseJSON(response.body);
      const message = rejected && (rejected.message || rejected.error)
        ? String(rejected.message || rejected.error)
        : `MangaFire API returned HTTP ${response.status || "error"}`;
      throw new Error(message);
    }
    const payload = parseJSON(response.body);
    if (!payload) throw new Error("MangaFire API returned no JSON payload.");
    return payload;
  }

  async function pagev2JSON(url, options = {}) {
    let target = assertAPIURL(url);
    if (protectionRequired) return (await protectedPageJSON([target]))[0];
    let lastError = null;
    // Outer pageJSON() owns retry attempts so pagev2 stays within the 30s limit.
    for (let attempt = 1; attempt <= 1; attempt += 1) {
      if (attempt > 1) await sleep(1200 * (attempt - 1));
      const spacingWait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
      if (spacingWait > 0) await sleep(spacingWait);
      lastRequestAt = Date.now();
      try {
        const snapshot = await globalThis.pagev2({
          url: target,
          headers: { ...API_HEADERS, ...(options.headers || {}) },
          userAgent: null,
          timeoutMilliseconds: options.timeoutMilliseconds || 15_000,
          settleMilliseconds: 75,
          includeHTML: true,
          captureResponseBodies: false,
          maxEntries: 16,
          maxResponseCharacters: 1_000_000,
          actionScript: null,
          returnScript: "document.body ? document.body.innerText : ''",
          waitForSelector: "body",
          waitForURLIncludes: "/api/",
          waitForRequestURLIncludes: null,
          waitForResponseURLIncludes: null,
          waitForResponseBodyIncludes: null,
        });

        let payload = parseJSON(snapshot && snapshot.evaluatedData);
        if (!payload && snapshot && Array.isArray(snapshot.events)) {
          for (let index = snapshot.events.length - 1; index >= 0 && !payload; index -= 1) {
            payload = parseJSON(snapshot.events[index] && snapshot.events[index].body);
          }
        }
        if (!payload && snapshot) payload = JSONFromHTML(snapshot.html);
        if (!payload) {
          throw new Error("MangaFire pagev2 returned no JSON. The source may be challenged or unavailable.");
        }
        const APIMessage = String((payload && (payload.error || payload.message)) || "");
        if (/token/i.test(APIMessage)) {
          protectionRequired = true;
          return (await protectedPageJSON([url]))[0];
        }
        if (payload.error) throw new Error(`MangaFire API error: ${String(payload.error)}`);
        return payload;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
      }
    }
    throw lastError || new Error("MangaFire request failed.");
  }

  async function pageJSON(url, options = {}) {
    const target = assertAPIURL(url);
    const transports = [];
    if (typeof globalThis.fetchv2 === "function" && !headlessUnsupported) transports.push(headlessPageJSON);
    if (typeof globalThis.pagev2 === "function") transports.push(pagev2JSON);
    if (!transports.length) throw new Error("MangaFire requires the fetchv2 or pagev2 bridge.");
    let lastError = null;
    const maxTries = transports.length === 1 && transports[0] === pagev2JSON ? 2 : MAX_ATTEMPTS;
    for (let attempt = 1; attempt <= maxTries; attempt += 1) {
      if (attempt > 1) await sleep(1200 * (attempt - 1));
      const spacingWait = lastRequestAt + MIN_REQUEST_SPACING - Date.now();
      if (spacingWait > 0) await sleep(spacingWait);
      lastRequestAt = Date.now();
      for (const transport of transports) {
        if (transport === headlessPageJSON && headlessUnsupported) continue;
        try {
          const payload = await transport(target, options);
          const APIMessage = String((payload && (payload.error || payload.message)) || "");
          if (/token/i.test(APIMessage)) {
            throw new Error(`MangaFire API requires protection refresh: ${APIMessage}`);
          }
          if (payload.error) throw new Error(`MangaFire API error: ${String(payload.error)}`);
          return payload;
        } catch (error) {
          lastError = error instanceof Error ? error : new Error(String(error));
          if (
            transport === headlessPageJSON
            && /interactive pagev2 browser bridge|content security policy|unsafe-eval|code generation from strings|cannot use import|\bis not defined\b/i.test(lastError.message)
          ) {
            headlessUnsupported = true;
          }
        }
      }
    }
    throw lastError || new Error("MangaFire request failed.");
  }

  function readerChapterURL(value) {
    const input = String(value || "").trim();
    const match = input.match(/(?:https:\/\/mangafire\.to)?\/?title\/([^/?#]+)\/chapter\/([a-z0-9][a-z0-9_-]*)/i);
    return match ? `${BASE_URL}/title/${match[1]}/chapter/${match[2]}` : "";
  }

  function readerPageActionScript() {
    return `(() => {
      const resultKey = '__synthetiqMangaFireReaderResult';
      const markerID = 'synthetiq-mangafire-reader-complete';
      const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
      const finish = () => {
        let marker = document.getElementById(markerID);
        if (!marker) {
          marker = document.createElement('div');
          marker.id = markerID;
          marker.hidden = true;
          document.body.appendChild(marker);
        }
      };
      const readImages = (pages) => {
        for (const image of document.querySelectorAll('img.reader-img, img.reader-page__image, img')) {
          const pageMatch = String(image.alt || '').match(/page\\s+([0-9]+)/i);
          const source = image.currentSrc || image.src || '';
          if (!pageMatch || !/^https:\/\//i.test(source)) continue;
          const number = Number(pageMatch[1]);
          if (!Number.isInteger(number) || number < 1) continue;
          if (image.complete && image.naturalWidth > 0) pages.set(number, source);
        }
      };
      void (async () => {
        try {
          let controls = [];
          for (let attempt = 0; attempt < 80 && !controls.length; attempt += 1) {
            controls = Array.from(document.querySelectorAll('button[aria-label^="Page "], button[aria-label^="Pages "]'));
            if (!controls.length) await wait(125);
          }
          if (!controls.length) throw new Error('MangaFire reader page controls were not found.');
          const pages = new Map();
          const positions = new Set([0, controls.length - 1]);
          for (let index = 0; index < controls.length; index += 4) positions.add(index);
          for (const index of [...positions].sort((left, right) => left - right)) {
            const control = controls[index];
            if (!control) continue;
            control.click();
            await wait(300);
            readImages(pages);
          }
          for (let attempt = 0; attempt < 4; attempt += 1) {
            await wait(250);
            readImages(pages);
          }
          globalThis[resultKey] = JSON.stringify({
            ok: true,
            expected: controls.length,
            pages: [...pages.entries()].sort((left, right) => left[0] - right[0]).map(([number, url]) => ({ number, url }))
          });
        } catch (error) {
          globalThis[resultKey] = JSON.stringify({
            ok: false,
            error: String(error && error.message ? error.message : error)
          });
        } finally {
          finish();
        }
      })();
    })()`;
  }

  async function readerPageImages(url) {
    if (typeof globalThis.pagev2 !== "function") throw new Error("MangaFire reader requires the pagev2 bridge.");
    const snapshot = await globalThis.pagev2({
      url,
      headers: { Accept: "text/html,application/xhtml+xml", Referer: `${BASE_URL}/` },
      userAgent: null,
      timeoutMilliseconds: 30_000,
      settleMilliseconds: 300,
      includeHTML: false,
      captureResponseBodies: false,
      maxEntries: 32,
      maxResponseCharacters: 1_000_000,
      actionScript: readerPageActionScript(),
      returnScript: "globalThis.__synthetiqMangaFireReaderResult || JSON.stringify({ ok: false, error: 'MangaFire reader did not finish.' })",
      waitForSelector: "#synthetiq-mangafire-reader-complete",
      waitForURLIncludes: "/title/",
      waitForRequestURLIncludes: null,
      waitForResponseURLIncludes: null,
      waitForResponseBodyIncludes: null,
    });
    const result = parseJSON(snapshot && snapshot.evaluatedData);
    if (!result || result.ok !== true) {
      throw new Error(result && result.error ? String(result.error) : "MangaFire reader returned no image data.");
    }
    const expected = Number(result.expected);
    const pages = Array.isArray(result.pages) ? result.pages.map(pageDescriptor).filter(Boolean) : [];
    if (!pages.length) throw new Error("MangaFire reader returned no readable image URLs.");
    if (Number.isInteger(expected) && expected > 0 && pages.length < expected) {
      throw new Error(`MangaFire reader returned ${pages.length} of ${expected} pages.`);
    }
    return pages;
  }

  function titlePath(value) {
    const input = String(value || "").trim();
    const match = input.match(/(?:https:\/\/mangafire\.to)?\/?title\/([^/?#]+)/i);
    if (match) return `/title/${match[1]}`;
    if (/^[a-z0-9]+(?:-[a-z0-9-]+)?$/i.test(input)) return `/title/${input}`;
    throw new Error("Invalid MangaFire title identifier.");
  }

  function titleHID(value) {
    return titlePath(value).replace("/title/", "").split("-")[0];
  }

  function chapterID(value) {
    const input = String(value || "").trim();
    const match = input.match(/(?:https:\/\/mangafire\.to)?\/?title\/[^/?#]+\/chapter\/([a-z0-9][a-z0-9_-]*)/i)
      || input.match(/(?:https:\/\/mangafire\.to)?\/?chapter\/([a-z0-9][a-z0-9_-]*)/i);
    if (match) return match[1];
    if (/^[a-z0-9][a-z0-9_-]*$/i.test(input)) return input;
    throw new Error("Invalid MangaFire chapter identifier.");
  }

  function addExcludedGenres(params) {
    EXCLUDED_GENRE_IDS.forEach((id) => params.push(["genres_ex[]", String(id)]));
  }

  function queryString(pairs) {
    return pairs.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join("&");
  }

  const FALLBACK_TAGS = [
    "Action", "Adventure", "Comedy", "Drama", "Fantasy", "Horror", "Isekai",
    "Martial Arts", "Mystery", "Psychological", "Romance", "School Life",
    "Sci-Fi", "Seinen", "Shoujo", "Shounen", "Slice of Life", "Sports",
    "Supernatural", "Tragedy",
  ];

  function normalizeSearchQuery(query) {
    if (typeof query === "string" && query.startsWith("__niche__:")) {
      try {
        return normalizeSearchQuery(JSON.parse(query.slice("__niche__:".length)));
      } catch {
        // fall through
      }
    }
    if (query && typeof query === "object" && !Array.isArray(query)) {
      const tags = Array.isArray(query.tags)
        ? query.tags.map((t) => String(typeof t === "object" ? (t.name || t.id || "") : t).trim()).filter(Boolean)
        : [];
      const excludeTags = Array.isArray(query.excludeTags)
        ? query.excludeTags.map((t) => String(typeof t === "object" ? (t.name || t.id || "") : t).trim()).filter(Boolean)
        : [];
      return {
        text: String(query.text || query.query || "").trim(),
        tags,
        excludeTags,
        status: String(query.status || "").trim(),
      };
    }
    return { text: String(query || "").trim(), tags: [], excludeTags: [], status: "" };
  }

  function searchURL(query, page) {
    const currentPage = Math.max(1, Number(page) || 1);
    const normalized = normalizeSearchQuery(query);
    const text = normalized.text;
    const params = [];
    if (text === "__feed:popular" && !normalized.tags.length && !normalized.status) {
      params.push(["order[views_7d]", "desc"]);
    } else if (text === "__feed:latest" && !normalized.tags.length && !normalized.status) {
      params.push(["order[chapter_updated_at]", "desc"]);
    } else if (text === "__feed:niche" && !normalized.tags.length && !normalized.status) {
      params.push(["order[chapter_updated_at]", "asc"]);
    } else {
      // Genre names as keyword is the most reliable public search surface.
      const keyword = [text && !text.startsWith("__feed:") ? text : "", ...normalized.tags]
        .filter(Boolean)
        .join(" ")
        .slice(0, 200);
      if (keyword) params.push(["keyword", keyword]);
      if (normalized.status) {
        const status = normalized.status.toLowerCase();
        if (status === "ongoing" || status === "publishing") params.push(["status[]", "releasing"]);
        else if (status === "completed" || status === "complete") params.push(["status[]", "finished"]);
      }
    }
    addExcludedGenres(params);
    params.push(["page", String(currentPage)], ["limit", "30"]);
    return `${BASE_URL}/api/titles?${queryString(params)}`;
  }

  function mapStatus(value) {
    switch (String(value || "").toLowerCase()) {
      case "releasing": return "Ongoing";
      case "finished":
      case "completed": return "Completed";
      case "on_hiatus": return "Hiatus";
      case "discontinued": return "Cancelled";
      default: return "Unknown";
    }
  }

  function isExplicitlyExcluded(item) {
    const rating = String((item && (item.content_rating || item.contentRating)) || "").trim().toLowerCase();
    if (rating === "erotica" || rating === "pornographic" || rating === "nsfw" || rating === "adult") return true;
    const groups = [item && item.genres, item && item.themes, item && item.demographics];
    return groups.some((group) => Array.isArray(group) && group.some((entry) => EXCLUDED_GENRE_IDS.includes(Number(entry && entry.id))));
  }

  function isUnavailableAccess(item) {
    if (!item || typeof item !== "object") return false;
    const booleanFlags = [
      "locked", "isLocked", "is_locked", "paid", "isPaid", "is_paid",
      "premium", "isPremium", "is_premium", "requiresPurchase", "requires_purchase",
      "requiresSubscription", "requires_subscription", "requiresLogin", "requires_login",
      "loginRequired", "login_required",
    ];
    if (booleanFlags.some((key) => item[key] === true)) return true;
    if (item.canRead === false || item.can_read === false || item.readable === false || item.isFree === false || item.is_free === false) return true;
    const blockedStates = new Set(["locked", "paid", "premium", "members", "members-only", "login", "login-required", "unavailable"]);
    return [item.access, item.availability, item.state, item.status]
      .some((value) => blockedStates.has(String(value || "").trim().toLowerCase()));
  }

  function payloadItems(payload) {
    if (Array.isArray(payload && payload.items)) return payload.items;
    if (Array.isArray(payload && payload.data)) return payload.data;
    if (payload && payload.data && Array.isArray(payload.data.items)) return payload.data.items;
    return [];
  }

  function payloadHasMore(payload, count, limit) {
    const meta = payload && payload.meta;
    if (meta && typeof meta.hasNext === "boolean") return meta.hasNext;
    if (meta && typeof meta.has_more === "boolean") return meta.has_more;
    if (meta && Number.isFinite(Number(meta.page)) && Number.isFinite(Number(meta.lastPage ?? meta.last_page))) {
      return Number(meta.page) < Number(meta.lastPage ?? meta.last_page);
    }
    return count >= limit;
  }

  function mapSearchItem(item) {
    if (!item || !item.title || !item.url || isExplicitlyExcluded(item)) return null;
    const path = titlePath(item.url);
    const href = `${BASE_URL}${path}`;
    const poster = item.poster || {};
    return {
      id: href,
      href,
      url: href,
      title: String(item.title),
      image: String(poster.medium || poster.large || poster.small || ""),
      status: mapStatus(item.status),
    };
  }

  async function searchResults(query, page = 1) {
    const normalized = normalizeSearchQuery(query);
    const payload = await pageJSON(searchURL(query, page));
    let items = payloadItems(payload)
      .map(mapSearchItem)
      .filter(Boolean);
    // Client-side exclude pass when the API only accepts keyword search.
    if (normalized.excludeTags.length) {
      const blocked = new Set(normalized.excludeTags.map((t) => t.toLowerCase()));
      items = items.filter((item) => {
        const hay = `${item.title} ${item.status || ""}`.toLowerCase();
        return ![...blocked].some((tag) => hay.includes(tag));
      });
    }
    return {
      items,
      hasMore: payloadHasMore(payload, items.length, 30),
    };
  }

  async function extractTags() {
    return FALLBACK_TAGS.slice();
  }

  function detailsObject(payload, fallback) {
    const item = payload && payload.data ? payload.data : payload;
    if (!item || !item.title || isExplicitlyExcluded(item)) {
      throw new Error("MangaFire details are missing or excluded by the module content policy.");
    }
    const path = titlePath(item.url || fallback);
    const href = `${BASE_URL}${path}`;
    const poster = item.poster || {};
    const groupTitles = (group) => Array.isArray(group)
      ? group.map((entry) => (typeof entry === "string" ? entry : String((entry && (entry.title || entry.name)) || ""))).filter(Boolean)
      : [];
    const genres = [...groupTitles(item.genres), ...groupTitles(item.themes), ...groupTitles(item.demographics)];
    const authors = Array.isArray(item.authors)
      ? item.authors.map((author) => (typeof author === "string" ? author : String((author && (author.title || author.name)) || ""))).filter(Boolean)
      : [];
    return {
      id: href,
      href,
      url: href,
      title: String(item.title),
      description: stripHTML(item.synopsisHtml || item.synopsis_html || item.description || ""),
      image: String(poster.large || poster.medium || poster.small || ""),
      author: authors.join(", "),
      authors,
      genres,
      status: mapStatus(item.status),
    };
  }

  async function extractDetails(id) {
    const hid = titleHID(id);
    return detailsObject(await pageJSON(`${BASE_URL}/api/titles/${encodeURIComponent(hid)}`), id);
  }

  function ISODate(value) {
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds <= 0) return null;
    return new Date(seconds * 1_000).toISOString();
  }

  async function canonicalTitlePath(id, hid) {
    const path = titlePath(id);
    if (path.replace("/title/", "").includes("-")) return path;
    const details = detailsObject(await pageJSON(`${BASE_URL}/api/titles/${encodeURIComponent(hid)}`), id);
    return titlePath(details.url);
  }

  function chapterURL(hid, page) {
    const params = [
      ["language", "en"],
      ["sort", "number"],
      ["order", "desc"],
      ["page", String(page)],
      ["limit", String(API_LIMIT)],
    ];
    return `${BASE_URL}/api/titles/${encodeURIComponent(hid)}/chapters?${queryString(params)}`;
  }

  async function extractChapters(id) {
    const hid = titleHID(id);
    const path = await canonicalTitlePath(id, hid);
    await ensureProtectionMode();
    let responses;
    if (protectionRequired && typeof globalThis.pagev2 === "function") {
      const [batched] = await protectedPageJSON([{ url: chapterURL(hid, 1), paginate: true, maxPages: MAX_CHAPTER_PAGES }]);
      responses = batched && batched.__paged && Array.isArray(batched.pages) ? batched.pages : [batched];
      if (typeof globalThis.reportProgress === "function") {
        await globalThis.reportProgress({ stage: "chapters", completed: responses.length, total: responses.length });
      }
    } else {
      const first = await pageJSON(chapterURL(hid, 1));
      responses = [first];
      const declaredLast = Number(first.meta && (first.meta.lastPage ?? first.meta.last_page));
      if (Number.isFinite(declaredLast) && declaredLast > 1) {
        if (declaredLast > MAX_CHAPTER_PAGES) {
          throw new Error(`MangaFire chapter list exceeds the ${MAX_CHAPTER_PAGES}-page safety limit.`);
        }
        const remainingURLs = [];
        for (let page = 2; page <= declaredLast; page += 1) remainingURLs.push(chapterURL(hid, page));
        if (protectionRequired && remainingURLs.length) {
          responses.push(...await protectedPageJSON(remainingURLs));
          if (typeof globalThis.reportProgress === "function") {
            await globalThis.reportProgress({ stage: "chapters", completed: declaredLast, total: declaredLast });
          }
        } else {
          for (let page = 2; page <= declaredLast; page += 1) {
            responses.push(await pageJSON(chapterURL(hid, page)));
            if (typeof globalThis.reportProgress === "function") {
              await globalThis.reportProgress({ stage: "chapters", completed: page, total: declaredLast });
            }
          }
        }
      } else {
        let page = Number((first.meta && first.meta.page) || 1);
        let current = first;
        while (current && current.meta && (current.meta.has_more === true || current.meta.hasNext === true)) {
          if (page >= MAX_CHAPTER_PAGES) {
            throw new Error(`MangaFire chapter list exceeds the ${MAX_CHAPTER_PAGES}-page safety limit.`);
          }
          page += 1;
          current = await pageJSON(chapterURL(hid, page));
          responses.push(current);
          if (typeof globalThis.reportProgress === "function") {
            await globalThis.reportProgress({ stage: "chapters", completed: page, total: page });
          }
        }
      }
    }

    const seen = new Set();
    const chapters = [];
    for (const response of responses) {
      for (const item of payloadItems(response)) {
        if (isUnavailableAccess(item)) continue;
        const remoteID = String((item && item.id) || "");
        if (!/^[a-z0-9][a-z0-9_-]*$/i.test(remoteID) || seen.has(remoteID)) continue;
        const number = Number(item.number);
        const chapterName = String(item.name || "").trim();
        const label = Number.isFinite(number) ? `Chapter ${number}` : "Chapter";
        const title = chapterName ? `${label}: ${chapterName}` : label;
        const href = `${BASE_URL}${path}/chapter/${remoteID}`;
        chapters.push({
          id: href,
          href,
          url: href,
          title,
          number: Number.isFinite(number) ? number : null,
          releaseDate: ISODate(item.createdAt ?? item.created_at),
          language: String(item.language || "en"),
          type: String(item.type || ""),
        });
        seen.add(remoteID);
      }
    }
    return chapters;
  }

  function pageDescriptor(value) {
    const object = Array.isArray(value) ? null : value;
    const rawURL = Array.isArray(value) ? value[0] : object && (object.url || object.src || object.image);
    let offset = Number(Array.isArray(value) ? value[2] : object && (object.offset || object.scrambleOffset));
    if (!Number.isFinite(offset) || offset <= 0) offset = 0;
    let url = String(rawURL || "");
    if (!url.startsWith("https://")) return null;
    const host = new URL(url).hostname.toLowerCase();
    if (!(host === "mfcdn.nl" || host.endsWith(".mfcdn.nl") || host.endsWith(".mfcdn1.xyz") || host.endsWith(".mfcdn2.xyz") || host.endsWith(".mfcdn3.xyz"))) return null;
    if (offset > 0 && !/#scrambled_[0-9]+$/i.test(url)) {
      url = `${url.split("#")[0]}#scrambled_${offset}`;
    }
    const marker = url.match(/#scrambled_([0-9]+)$/i);
    if (marker) offset = Number(marker[1]);
    const descriptor = {
      url,
      headers: {
        Accept: "image/avif,image/webp,image/*,*/*",
        Referer: `${BASE_URL}/`,
      },
      scrambled: offset > 0,
      scrambleOffset: offset || null,
    };
    if (object) {
      const markerKeys = [
        "algorithm", "isScrambled", "key", "order", "scramble", "scrambled",
        "scrambleKey", "seed", "tileMap", "tiles",
      ];
      markerKeys.forEach((key) => {
        if (Object.prototype.hasOwnProperty.call(object, key)) descriptor[key] = object[key];
      });
    }
    return descriptor;
  }

  async function extractImages(id) {
    const readerURL = readerChapterURL(id);
    const remoteID = chapterID(id);
    if (!/^[0-9]+$/.test(remoteID) && typeof globalThis.pagev2 === "function") {
      apiV2Required = true;
      protectionRequired = true;
      headlessUnsupported = true;
    } else {
      await ensureProtectionMode();
    }
    const preferAPI = apiV2Required || protectionRequired || Boolean(signerPromise) || !readerURL || typeof globalThis.pagev2 !== "function";
    if (!preferAPI) {
      try {
        return await readerPageImages(readerURL);
      } catch (_) {
        // Retain the API reader fallback when page scraping is unavailable.
      }
    }
    try {
      const payload = await pageJSON(`${BASE_URL}/api/chapters/${encodeURIComponent(remoteID)}`);
      const chapter = payload && payload.data ? payload.data : payload;
      if (isUnavailableAccess(chapter)) throw new Error("MangaFire chapter is locked or requires paid access.");
      const rawPages = Array.isArray(chapter && chapter.pages)
        ? chapter.pages
        : (chapter && chapter.pages && Array.isArray(chapter.pages.items) ? chapter.pages.items : []);
      const pages = rawPages.map(pageDescriptor).filter(Boolean);
      if (!pages.length) throw new Error("MangaFire chapter returned no readable image entries.");
      return pages;
    } catch (apiError) {
      if (preferAPI && readerURL && typeof globalThis.pagev2 === "function" && !/locked or requires paid access/i.test(String(apiError && apiError.message))) {
        try {
          return await readerPageImages(readerURL);
        } catch (_) {
          // Surface the primary API error below.
        }
      }
      throw apiError;
    }
  }

  async function discoveryHome() {
    await ensureProtectionMode();
    const mapList = (payload) => payloadItems(payload).map(mapSearchItem).filter(Boolean);
    if (protectionRequired && typeof globalThis.pagev2 === "function") {
      const [pop, lat, nic] = await protectedPageJSON([
        searchURL("__feed:popular", 1),
        searchURL("__feed:latest", 1),
        searchURL("__feed:niche", 1),
      ]);
      return {
        sections: [
          { id: "popular", title: "Popular", items: mapList(pop) },
          { id: "latest", title: "Latest", items: mapList(lat) },
          { id: "niche", title: "Niche Gems", items: mapList(nic) },
        ],
      };
    }
    const popular = await searchResults("__feed:popular", 1);
    if (protectionRequired && typeof globalThis.pagev2 === "function") {
      const [lat, nic] = await protectedPageJSON([
        searchURL("__feed:latest", 1),
        searchURL("__feed:niche", 1),
      ]);
      return {
        sections: [
          { id: "popular", title: "Popular", items: popular.items },
          { id: "latest", title: "Latest", items: mapList(lat) },
          { id: "niche", title: "Niche Gems", items: mapList(nic) },
        ],
      };
    }
    const latest = await searchResults("__feed:latest", 1);
    const niche = await searchResults("__feed:niche", 1);
    return {
      sections: [
        { id: "popular", title: "Popular", items: popular.items },
        { id: "latest", title: "Latest", items: latest.items },
        { id: "niche", title: "Niche Gems", items: niche.items },
      ],
    };
  }

  async function discoveryFeed(feedID, page = 1) {
    const feed = String(feedID || "").toLowerCase();
    const mapped = feed === "latest" ? "latest" : (feed === "niche" ? "niche" : "popular");
    return searchResults(`__feed:${mapped}`, page);
  }

  const handlers = {
    searchResults,
    extractDetails,
    extractChapters,
    extractImages,
    extractTags,
    discoveryHome,
    discoveryFeed,
  };
  globalThis.SynthetiqModule = handlers;
  Object.assign(globalThis, handlers);
})();
