import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import worker from "./relay.js";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

function setup() {
  const values = new Map();
  const devices = [
    { imei: "123456789012345", name: "Team A" },
    { imei: "123456789012346", name: "Team B" }
  ];
  values.set("cfg:ipc", JSON.stringify({ mode: "normal", imeis: devices.map((d) => d.imei), devices }));
  const kv = {
    async get(key, type) {
      const value = values.get(key);
      return value && type === "json" ? JSON.parse(value) : value;
    },
    async put(key, value) { values.set(key, value); }
  };
  const env = { RATE_LIMIT: kv, IPC_OUTBOUND_TOKEN: "test-token" };
  const send = async (events) => worker.fetch(new Request("https://example.test/ipc/outbound", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Outbound-Auth-Token": "test-token" },
    body: JSON.stringify({ Events: events })
  }), env, {});
  const locations = async () => (await (await worker.fetch(new Request("https://example.test/ipc/locations"), env, {})).json()).locations;
  return { devices, env, send, locations };
}

test("qualifying IPC messages survive history truncation and SOS state is chronological", async () => {
  const { devices, send, locations } = setup();
  const now = Date.now() - 10000;
  const event = (code, time, extra = {}) => ({ imei: devices[0].imei, messageCode: code, timeStamp: time, ...extra });
  assert.equal((await send([
    event(15, now),
    event(14, now + 1000), event(14, now + 2000), event(14, now + 3000), event(14, now + 4000)
  ])).status, 200);
  let [location] = await locations();
  assert.equal(location.coordinate, null);
  assert.equal(location.history.length, 3);
  assert.equal(location.lastAttentionTime, now);
  assert.equal(location.messageType, "ok");
  await send([event(4, now + 5000), event(7, now + 6000), event(4, now + 4500)]);
  [location] = await locations();
  assert.equal(location.inEmergency, false);
  assert.equal(location.emergencyTime, now + 6000);
  assert.equal(location.lastAttentionTime, now + 5000, "cancellation does not start a new alert");
  await send([event(6, now + 7000), event(7, now + 6000)]);
  [location] = await locations();
  assert.equal(location.inEmergency, true);
  assert.equal(location.emergencyTime, now + 7000);
  await send([event(3, now + 8000, { freeText: "All ok" })]);
  [location] = await locations();
  assert.equal(location.messageType, "text");
  assert.equal(location.lastAttentionTime, now + 8000);
});

test("MapShare records qualifying message timestamps but not position times", async () => {
  const { devices, env, send, locations } = setup();
  const now = Date.now() - 5000;
  const kml = (text, messageTime) => `<kml><Placemark><name>Team A</name><ExtendedData>
    <Data name="Text"><value>${text}</value></Data>
    <Data name="Time UTC"><value>${new Date(now).toISOString()}</value></Data>
    ${messageTime ? `<Data name="Message Time"><value>${new Date(messageTime).toISOString()}</value></Data>` : ""}
    </ExtendedData><Point><coordinates>-4,50</coordinates></Point></Placemark></kml>`;
  const originalFetch = globalThis.fetch;
  let body = kml("All ok", now - 1000);
  globalThis.fetch = async () => new Response(body);
  try {
    await worker.fetch(new Request("https://example.test/"), env, {});
    let [location] = await locations();
    assert.equal(location.imei, devices[0].imei);
    assert.equal(location.lastAttentionTime, 0);
    await send([{ imei: devices[0].imei, messageCode: 14, timeStamp: now - 3000 }]);
    body = kml("Custom all-clear", now - 3000);
    await worker.fetch(new Request("https://example.test/"), env, {});
    [location] = await locations();
    assert.equal(location.lastAttentionTime, 0, "matching explicit IPC type takes precedence");
    body = kml("Help", null);
    await worker.fetch(new Request("https://example.test/"), env, {});
    [location] = await locations();
    assert.equal(location.lastAttentionTime, 0);
    body = kml("Help", now - 2000);
    await worker.fetch(new Request("https://example.test/"), env, {});
    [location] = await locations();
    assert.equal(location.lastAttentionTime, now - 2000);
    body = kml("All ok", now);
    await worker.fetch(new Request("https://example.test/"), env, {});
    [location] = await locations();
    assert.equal(location.lastAttentionTime, now - 2000);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
