import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { webcrypto, randomUUID } from "node:crypto";
import worker from "./relay.js";

function fakeKv() {
  const entries = new Map();
  const options = new Map();
  return {
    entries, options,
    async get(key, type) {
      const value = entries.get(key);
      return value && type === "json" ? JSON.parse(value) : value;
    },
    async put(key, value, opts) { entries.set(key, value); options.set(key, opts); },
    async list({ prefix, limit, cursor }) {
      const keys = [...entries.keys()].filter((key) => key.startsWith(prefix)).sort();
      const offset = cursor ? Number(cursor) : 0;
      const complete = keys.length <= offset + limit;
      return { keys: keys.slice(offset, offset + limit).map((name) => ({ name })),
        list_complete: complete, cursor: complete ? undefined : String(offset + limit) };
    }
  };
}

test("ETA failure API retains individual reports and protects reads", async () => {
  const kv = fakeKv();
  const env = { RATE_LIMIT: kv, CONFIG_PASSPHRASE: "test-passphrase" };
  const request = (path, body, passphrase) => worker.fetch(new Request(`https://example.test${path}`, {
    method: "POST",
    headers: passphrase ? { "X-Config-Passphrase": passphrase } : {},
    body: JSON.stringify(body)
  }), env, {});
  const entry = {
    id: randomUUID(), time: Date.now(), team: "Team A", routeId: "test/route#0",
    reason: "elevation", detail: "Missing terrain sample", latitude: 50.7, longitude: -4
  };
  assert.equal((await request("/eta/failures", entry)).status, 200);
  assert.equal((await request("/eta/failures", entry)).status, 200);
  const key = [...kv.entries.keys()].find((name) => name.startsWith("eta-failure:"));
  assert.equal([...kv.entries.keys()].filter((name) => name.startsWith("eta-failure:")).length, 1);
  assert.ok(kv.options.get(key).expirationTtl <= 30 * 86400);
  assert.ok(kv.options.get(key).expirationTtl >= 30 * 86400 - 5);
  assert.equal((await request("/eta/failures", { ...entry, id: randomUUID(), reason: "available" })).status, 400);
  assert.equal((await request("/eta/failures", { ...entry, id: randomUUID(), latitude: 200 })).status, 400);
  assert.equal((await request("/eta/failures", { ...entry, id: randomUUID(), time: Date.now() - 31 * 86400000 })).status, 400);
  assert.equal((await request("/eta/failures", { ...entry, id: randomUUID(), time: Date.now() - 30 * 86400000 })).status, 400);
  assert.equal((await request("/eta/failures/read", {})).status, 401);
  const response = await request("/eta/failures/read", {}, "test-passphrase");
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).entries, [entry]);
  for (let i = 1; i <= 100; i++) {
    const time = entry.time - i * 1000;
    const older = { ...entry, id: randomUUID(), time };
    const olderKey = `eta-failure:${String(9999999999999 - time).padStart(13, "0")}:${older.id}`;
    await kv.put(olderKey, JSON.stringify(older));
  }
  const firstPage = await (await request("/eta/failures/read", {}, "test-passphrase")).json();
  assert.equal(firstPage.entries.length, 100);
  assert.equal(firstPage.entries[0].id, entry.id);
  assert.ok(firstPage.cursor);
  const secondPage = await (await request("/eta/failures/read", { cursor: firstPage.cursor }, "test-passphrase")).json();
  assert.equal(secondPage.entries.length, 1);
  assert.equal(secondPage.cursor, null);
  assert.equal((await request("/eta/failures", { ...entry, id: randomUUID(), reason: "stationary" })).status, 200);
  assert.equal((await worker.fetch(new Request("https://example.test/eta/failures", {
    method: "POST", body: JSON.stringify(entry)
  }), {}, {})).status, 500);
});

test("browser queues failures, retries after reload, and suppresses repeated failures", async () => {
  const source = readFileSync(new URL("../js/eta-failure-log.js", import.meta.url), "utf8");
  const storage = new Map();
  const uploads = [];
  const errors = [];
  let online = false;
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  function browser() {
    const callbacks = {};
    const statuses = [];
    const window = {
      MAYNARD_CONFIG: { garminRelayUrl: "https://example.test" },
      crypto: webcrypto,
      addEventListener(name, callback) { callbacks[name] = callback; },
      setInterval() {}
    };
    const context = {
      window, console: { error: (...args) => errors.push(args), warn() {} }, Date,
      localStorage: {
        get length() { return storage.size; },
        key(index) { return [...storage.keys()][index] || null; },
        getItem(key) { return storage.get(key) || null; },
        setItem(key, value) { storage.set(key, value); },
        removeItem(key) { storage.delete(key); }
      },
      MaynardUtils: { setStatus(_key, message) { statuses.push(message); } },
      async fetch(_url, options) {
        if (!online) throw new Error("offline");
        uploads.push(JSON.parse(options.body));
        return { ok: true };
      }
    };
    vm.runInNewContext(source, context);
    window.MaynardEtaFailureLog.start();
    return { logger: window.MaynardEtaFailureLog, callbacks, statuses };
  }
  const first = browser();
  const missing = { status: "unavailable", reason: "elevation",
    route: { id: "route", terrainMissing: [-4, 50.7] } };
  first.logger.record("Team A", missing);
  first.logger.record("Team A", missing);
  first.logger.record("Team B", { status: "available" });
  await settle();
  assert.equal(storage.size, 1);
  assert.ok(first.statuses.includes("ETA failure log pending upload"));
  assert.ok(errors.some((args) => String(args[0]).includes("Could not upload")));
  const otherTab = browser();
  await settle();
  otherTab.logger.record("Team B", { status: "unavailable", reason: "stale", routeId: "route" });
  first.logger.record("Team C", { status: "unavailable", reason: "route", routeId: "other" });
  await settle();
  assert.equal(storage.size, 3, "different tabs do not overwrite each other's pending reports");
  online = true;
  const next = browser();
  await settle();
  assert.equal(uploads.length, 3);
  assert.equal(uploads[0].reason, "elevation");
  assert.equal(uploads[0].latitude, 50.7);
  assert.equal(uploads[0].longitude, -4);
  assert.equal(storage.size, 0);
  next.logger.record("Team A", missing);
  next.logger.record("Team A", missing);
  next.logger.record("Team A", { status: "available" });
  next.logger.record("Team A", missing);
  await settle();
  assert.equal(uploads.length, 5, "a repeat is suppressed but recurrence after recovery is recorded");
  next.logger.terrainLoadFailed(new Error("Timed out loading Dartmoor terrain data"));
  next.logger.record("Team D", { status: "unavailable", reason: "elevation",
    route: { id: "route", terrainReady: false } });
  next.logger.calculationFailed("Team E", new Error("projection failed"));
  await settle();
  assert.equal(uploads[5].reason, "terrain-load");
  assert.match(uploads[6].detail, /Terrain data not loaded.*Timed out/);
  assert.equal(uploads[7].reason, "exception");
});
