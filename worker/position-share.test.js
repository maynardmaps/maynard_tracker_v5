import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import worker from "./relay.js";

function withoutPositionCache(t) {
  const original = globalThis.caches;
  globalThis.caches = { default: { async match() {}, async put() {} } };
  t.after(() => { globalThis.caches = original; });
  return { waitUntil() {} };
}

test("shared-position API persists optional GPS accuracy and rejects invalid values", async (t) => {
  const ctx = withoutPositionCache(t);
  const stored = new Map();
  const env = {
    RATE_LIMIT: {
      async get(key, type) {
        if (key === "cfg:ipc") return { imeis: [], devices: [] };
        const value = stored.get(key);
        return value && type === "json" ? JSON.parse(value) : value;
      },
      async put(key, value) { stored.set(key, value); },
      async list({ prefix }) { return { keys: [...stored.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name })) }; }
    }
  };
  const base = { latitude: 50, longitude: -4, name: "TEST", timestamp: Date.now() };
  const post = (body) => worker.fetch(new Request("https://example.test/positions/share", {
    method: "POST",
    body: JSON.stringify(body)
  }), env, {});
  const read = async () => (await (await worker.fetch(new Request("https://example.test/positions"), env, ctx)).json()).positions;

  assert.equal((await post({ ...base, accuracy: 12.3 })).status, 200);
  assert.equal((await read())[0].accuracy, 12.3);
  assert.equal((await post({ ...base, accuracy: 0 })).status, 200);
  assert.equal((await read())[0].accuracy, 0);
  assert.equal((await post(base)).status, 200);
  assert.equal((await read())[0].accuracy, undefined);
  for (const accuracy of [-1, "12", null]) {
    const response = await post({ ...base, accuracy });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "Invalid accuracy");
  }
  for (const sessionId of ["", "../other", "x".repeat(129), 12, null]) {
    const response = await post({ ...base, sessionId });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "Invalid session ID");
  }
});

test("browser reports reuse a persistent identity and update one Worker-backed marker", async (t) => {
  const ctx = withoutPositionCache(t);
  const stored = new Map();
  const browserStorage = new Map();
  const env = {
    RATE_LIMIT: {
      async get(key, type) {
        if (key === "cfg:ipc") return { imeis: [], devices: [] };
        const value = stored.get(key);
        return value && type === "json" ? JSON.parse(value) : value;
      },
      async put(key, value) { stored.set(key, value); },
      async list({ prefix }) { return { keys: [...stored.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name })) }; }
    }
  };
  let releaseFirstUpload;
  const firstUploadGate = new Promise((resolve) => { releaseFirstUpload = resolve; });
  const posts = [];
  const fetchWorker = async (url, options) => {
    if (options?.method === "POST") {
      posts.push(JSON.parse(options.body));
      if (posts.length === 1) await firstUploadGate;
    }
    return worker.fetch(new Request(url, options), env, ctx);
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const source = readFileSync(new URL("../js/position-share.js", import.meta.url), "utf8");

  function createBrowser() {
    const callbacks = new Map();
    const markers = new Set();
    const gps = [];
    let nextId = 0;
    const group = {
      addTo(map) { map.layers.add(this); return this; },
      removeLayer(marker) { markers.delete(marker); }
    };
    const map = { layers: new Set(), hasLayer(layer) { return this.layers.has(layer); } };
    const context = {
      window: { MAYNARD_CONFIG: { garminRelayUrl: "https://example.test" }, crypto: webcrypto },
      localStorage: {
        getItem(key) { return browserStorage.get(key) || null; },
        setItem(key, value) { browserStorage.set(key, value); }
      },
      document: {
        hidden: false,
        addEventListener() {},
        createElement() { return { set textContent(value) { this.innerHTML = value; }, innerHTML: "" }; }
      },
      navigator: { geolocation: { getCurrentPosition(success) { gps.push(success); } } },
      MaynardPollingCoordinator: {
        subscribe(callback) { const id = nextId++; callbacks.set(id, callback); callback(); return id; },
        unsubscribe(id) { callbacks.delete(id); },
        updateInterval() {}
      },
      MaynardUtils: {
        createGpsBackoffTracker: () => ({ getNextRetryDelayMs: () => 300000, recordSuccess() {} }),
        formatCoordinate: (value) => value.toFixed(5)
      },
      MaynardConnectionMonitor: { recordAttempt() {} },
      MaynardNearbyPicker: { register() {} },
      MaynardKmlMarkers: { gridRef() { return null; }, navigationHtml() { return ""; } },
      L: {
        featureGroup: () => group,
        divIcon: (options) => options,
        marker(coords) {
          return {
            coords,
            bindPopup(content) { this.popup = content; return this; },
            setPopupContent(content) { this.popup = content; return this; },
            addTo() { markers.add(this); return this; },
            setLatLng(next) { this.coords = next; }
          };
        }
      },
      fetch: fetchWorker,
      setTimeout: () => 1,
      clearTimeout() {},
      console
    };
    vm.runInNewContext(source, context);
    const share = context.window.MaynardPositionShare;
    share.init(map, { positionShare: { persistenceMinutes: 20 } });
    return { share, callbacks, markers, gps };
  }

  const browser = createBrowser();
  await settle();
  assert.equal(browser.share.enable("TEST"), true);
  assert.equal(browser.gps.length, 1);
  browser.gps[0]({ coords: { latitude: 50, longitude: -4, accuracy: 10 } });
  browser.callbacks.get(1)();
  assert.equal(browser.gps.length, 1, "a second GPS request waits for the first upload");
  assert.equal(posts.length, 1);
  releaseFirstUpload();
  await settle();
  assert.equal(browser.gps.length, 2);
  browser.callbacks.get(0)();
  await settle();
  const marker = [...browser.markers][0];
  assert.ok(marker);
  browser.gps[1]({ coords: { latitude: 51, longitude: -3, accuracy: 5 } });
  await settle();
  assert.equal(posts[1].sessionId, posts[0].sessionId);
  browser.callbacks.get(0)();
  await settle();
  assert.equal(browser.markers.size, 1);
  assert.equal([...browser.markers][0], marker);
  assert.deepEqual(Array.from(marker.coords), [51, -3]);
  assert.match(marker.popup, /Accuracy: 5 m/);

  browser.share.disable();
  const reloaded = createBrowser();
  await settle();
  assert.equal(reloaded.share.enable("TEST"), true);
  reloaded.gps[0]({ coords: { latitude: 52, longitude: -2, accuracy: 4 } });
  await settle();
  assert.equal(posts[2].sessionId, posts[0].sessionId, "identity survives a browser reload");
  const response = await worker.fetch(new Request("https://example.test/positions"), env, ctx);
  const positions = (await response.json()).positions;
  assert.equal(positions.length, 1);
  assert.equal(positions[0].latitude, 52);

  reloaded.callbacks.get(1)();
  assert.equal(reloaded.gps.length, 2);
  reloaded.share.disable();
  assert.equal(reloaded.share.enable("NEW"), true);
  assert.equal(reloaded.gps.length, 2, "restart waits for the previous GPS callback");
  reloaded.gps[1]({ coords: { latitude: 10, longitude: 10, accuracy: 10 } });
  assert.equal(posts.length, 3, "a GPS result from before stopping is discarded");
  assert.equal(reloaded.gps.length, 3);
  reloaded.gps[2]({ coords: { latitude: 54, longitude: -1, accuracy: 3 } });
  await settle();
  reloaded.callbacks.get(0)();
  await settle();
  assert.equal(reloaded.markers.size, 1);
  assert.match([...reloaded.markers][0].popup, /<strong>NEW<\/strong>/);

  const sameName = { ...posts[3], sessionId: "different-browser", latitude: 53 };
  assert.equal((await worker.fetch(new Request("https://example.test/positions/share", {
    method: "POST", body: JSON.stringify(sameName)
  }), env, {})).status, 200);
  const twoPositions = await worker.fetch(new Request("https://example.test/positions"), env, ctx);
  assert.equal((await twoPositions.json()).positions.length, 2, "matching names do not merge separate identities");
});

test("shared-position snapshots are cached for 90 seconds and failures are not cached", async (t) => {
  const original = globalThis.caches;
  t.after(() => { globalThis.caches = original; });
  let now = 0;
  const cached = new Map();
  let cacheControl;
  globalThis.caches = { default: {
    async match(key) {
      const entry = cached.get(key.url);
      return entry && now < entry.expires ? entry.response.clone() : undefined;
    },
    async put(key, response) {
      cacheControl = response.headers.get("Cache-Control");
      const seconds = Number(/max-age=(\d+)/.exec(cacheControl)[1]);
      cached.set(key.url, { expires: now + seconds * 1000, response: response.clone() });
    }
  } };
  const pending = [];
  const ctx = { waitUntil(promise) { pending.push(promise); } };
  let lists = 0;
  let failList = false;
  let failGet = false;
  let paginated = false;
  let positions = [{ name: "Z", latitude: 50 }, { name: "A", latitude: 51 }];
  const env = { RATE_LIMIT: {
    async list({ cursor }) {
      lists++;
      if (failList) throw new Error("list failed");
      if (paginated) {
        return cursor
          ? { keys: [{ name: "1" }], list_complete: true }
          : { keys: [{ name: "0" }], list_complete: false, cursor: "next" };
      }
      return { keys: positions.map((_, index) => ({ name: String(index) })), list_complete: true };
    },
    async get(key) {
      if (failGet) throw new Error("get failed");
      return positions[Number(key)];
    }
  } };
  const read = async (url = "https://example.test/positions") => {
    const response = await worker.fetch(new Request(url), env, ctx);
    await Promise.all(pending.splice(0));
    return response;
  };
  const first = await read();
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("Cache-Control"), "no-store");
  assert.equal(first.headers.get("Access-Control-Allow-Origin"), "https://maynardmaps.github.io");
  assert.deepEqual((await first.json()).positions.map((position) => position.name), ["A", "Z"]);
  assert.equal(cacheControl, "public, max-age=90");
  positions = [{ name: "NEW", latitude: 52 }];
  now = 89999;
  const hit = await read("https://example.test/positions?viewer=another");
  assert.equal(hit.headers.get("Cache-Control"), "no-store");
  assert.deepEqual((await hit.json()).positions.map((position) => position.name), ["A", "Z"]);
  assert.equal(lists, 1, "another viewer reuses the cached result");
  now = 90000;
  assert.deepEqual((await (await read()).json()).positions, positions);
  assert.equal(lists, 2, "an expired snapshot is refreshed");
  now += 90000;
  positions = [];
  assert.deepEqual((await (await read()).json()).positions, []);
  await read();
  assert.equal(lists, 3, "a genuinely empty result is cached");
  now += 90000;
  failList = true;
  assert.equal((await read()).status, 500);
  failList = false;
  positions = [{ name: "OK", latitude: 50 }];
  failGet = true;
  assert.equal((await read()).status, 500);
  failGet = false;
  assert.deepEqual((await (await read()).json()).positions, positions);
  assert.equal(lists, 6, "errors are retried instead of cached");
  now += 90000;
  paginated = true;
  positions = [{ name: "B" }, { name: "A" }];
  assert.deepEqual((await (await read()).json()).positions.map((position) => position.name), ["A", "B"]);
  await read();
  assert.equal(lists, 8, "all pages are included before caching the snapshot");
  const missing = await worker.fetch(new Request("https://example.test/positions"), {}, ctx);
  assert.equal(missing.status, 500);
});
