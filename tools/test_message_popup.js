"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

let now = 1700000000000;
class TestDate extends Date {
  constructor(...args) { super(...(args.length ? args : [now])); }
  static now() { return now; }
}
let timer;
const status = { classList: { toggle() {} } };
const statuses = new Map();
const context = {
  window: { addEventListener() {} },
  document: { createElement: () => ({ innerHTML: "" }), getElementById: () => status },
  Date: TestDate,
  setTimeout(callback, delay) { timer = { callback, delay }; return 1; },
  clearTimeout() { timer = null; },
  navigator: { userAgent: "Android" },
  MaynardNearbyPicker: { register() {} },
  L: {
    geoJson: () => ({}),
    featureGroup: () => ({}),
    divIcon: (options) => options,
    marker: (_coords, options) => ({
      options,
      bindPopup(content) { this.popup = content; return this; },
      addTo() { return this; }
    })
  },
  console
};
vm.runInNewContext(fs.readFileSync("js\\utils.js", "utf8"), context);
context.MaynardUtils = context.window.MaynardUtils;
context.MaynardUtils.setStatus = (key, message) => { if (message) statuses.set(key, message); else statuses.delete(key); };
vm.runInNewContext(fs.readFileSync("js\\message-types.js", "utf8"), context);
const source = fs.readFileSync("js\\kml-markers.js", "utf8").replace(
  "global.MaynardKmlMarkers = { start, stop, setVisible, getBounds, reattach, mapAppUrl, navigationHtml, gridRef };",
  "global.MaynardKmlMarkers = { buildLayer, fetchIpc, mergeTeams, observeAlerts };"
);
vm.runInNewContext(source, context);

function marker(type, text) {
  const layer = context.window.MaynardKmlMarkers.buildLayer({
    type: "FeatureCollection",
    features: [{
      type: "Feature", geometry: { type: "Point", coordinates: [-4, 50] },
      properties: { _isMessage: true, "Map Display Name": "Team A", type, text, timeMs: now, source: "Garmin push" }
    }]
  });
  return layer._keyed["msg:Team A"];
}

const popup = (type, text) => marker(type, text).popup.innerHTML;
const html = popup("text", "Help <now> & wait\nNext line");
const [compact, details] = html.split('<details class="kml-popup-details">');
assert.match(compact, /Message: <strong>Help &lt;now&gt; &amp; wait\nNext line<\/strong>/);
assert.match(compact, /No emergency/);
assert.match(compact, /Nav to/);
assert.match(details, /<th>Type<\/th><td>Text message<\/td>/);
assert.match(details, /<th>Source<\/th><td>Garmin push<\/td>/);
assert.doesNotMatch(details, /Help &lt;now&gt;/);

const sos = popup("sos", "");
assert.match(sos.split("<details")[0], /EMERGENCY: SOS/);
assert.match(sos.split("<details")[0], /Message: <strong>SOS<\/strong>/);
assert.doesNotMatch(popup("urgent", "").split("<details")[0], /kml-popup-message/);
assert.match(marker("urgent", "").options.icon.className, /team-message-urgent/);
assert.match(marker("assist", "").options.icon.className, /team-message-attention/);
assert.match(marker("text", "").options.icon.className, /team-message-attention/);
assert.doesNotMatch(marker("ok", "").options.icon.className, /team-message-(urgent|attention)/);
assert.doesNotMatch(marker("sos-cancelled", "").options.icon.className, /team-message-(urgent|attention)/);

const types = context.MaynardMessageTypes;
assert.equal(types.classify("Puck - All ok", "ignored"), "ok");
assert.equal(types.classify("", "All ok"), "ok");
assert.equal(types.classify("text", "All ok"), "text");
assert.equal(types.classify("Puck - other", ""), "assist");
assert.equal(types.classify("", "Urgent Assistance required"), "urgent");

const api = context.window.MaynardKmlMarkers;
const devices = [{ imei: "123456789012345", name: "Team A" }, { imei: "123456789012346", name: "Team B" }];
const location = (imei, extra) => ({ imei, ...extra });
const getAlert = () => statuses.get("team-messages") || "";
api.observeAlerts([location(devices[0].imei, { messageType: "ok", text: "All ok", textTime: now })], [], devices);
assert.equal(getAlert(), "");
api.observeAlerts([location(devices[1].imei, {
  inEmergency: false, emergencyKnown: true, emergencyTime: now - 8000000,
  history: [{ type: "sos-cancelled", time: now - 8000000 }]
})], [], devices);
assert.equal(getAlert(), "", "cancellation alone does not start a warning");
api.observeAlerts([location(devices[0].imei, { lastAttentionTime: now - 1000, messageType: "ok", text: "All ok", textTime: now })], [], devices);
assert.match(getAlert(), /Recent team message: Team A/);
assert.equal(timer.delay, 3600000 - 1000);
api.observeAlerts([], [], devices);
assert.match(getAlert(), /Team A/, "feed failures do not erase the warning");
api.observeAlerts([location(devices[1].imei, { inEmergency: true, emergencyKnown: true, emergencyTime: now - 7200000 })], [], devices);
assert.match(getAlert(), /Active SOS: Team B/);
assert.match(getAlert(), /Recent team message: Team A/);
api.observeAlerts([location(devices[1].imei, { inEmergency: false, emergencyKnown: true, emergencyTime: now - 7200001 })], [], devices);
assert.match(getAlert(), /Active SOS: Team B/, "older cancellation cannot clear an active SOS");
now += 3600000 - 1000;
timer.callback();
assert.doesNotMatch(getAlert(), /Team A/, "warning expires exactly one hour after the message");
assert.match(getAlert(), /Active SOS: Team B/);
api.observeAlerts([location(devices[1].imei, { inEmergency: false, emergencyKnown: true, emergencyTime: now })], [], devices);
assert.equal(getAlert(), "", "a newer cancellation clears an older SOS");
api.observeAlerts([location(devices[1].imei, {
  inEmergency: true, emergencyKnown: true, emergencyTime: now + 100,
  timestamp: new Date(now + 300).toISOString()
})], [], devices);
now += 300;
api.observeAlerts([location(devices[1].imei, {
  inEmergency: true, emergencyKnown: true, emergencyTime: now - 200,
  timestamp: new Date(now).toISOString()
})], [], devices);
assert.match(getAlert(), /Active SOS: Team B/);
api.observeAlerts([location(devices[1].imei, {
  inEmergency: false, emergencyKnown: true, emergencyTime: now - 100,
  timestamp: new Date(now).toISOString()
})], [], devices);
assert.equal(getAlert(), "", "cancellation is accepted even when a later position was already observed");
api.observeAlerts([], [{ properties: { name: "Team A", Text: "Help", Time: new Date(now).toISOString() } }], devices);
assert.equal(getAlert(), "", "a position time is not a message time");
api.observeAlerts([], [{ properties: { name: "Team A", Text: "Help", "Message Time": new Date(now - 100).toISOString() } }], devices);
assert.match(getAlert(), /Team A/);
api.observeAlerts([location(devices[1].imei, {
  inEmergency: false, emergencyKnown: true, emergencyTime: now,
  history: [{ type: "sos", time: now - 500 }, { type: "sos-cancelled", time: now }]
})], [], devices);
assert.match(getAlert(), /Team B/, "a recent SOS still counts after cancellation");

(async () => {
  context.MaynardUtils.fetchText = async () => JSON.stringify({ locations: [
    location(devices[0].imei, { coordinate: null, inEmergency: true, emergencyKnown: true, emergencyTime: now })
  ] });
  const result = await api.fetchIpc("https://example.test", devices);
  assert.equal(result.registered.length, 0);
  assert.equal(result.locations.length, 1);
  api.observeAlerts(result.locations, [], devices);
  assert.match(getAlert(), /Active SOS: Team A/, "SOS without coordinates still warns");
  now += 3600001;
  api.observeAlerts([location(devices[0].imei, { inEmergency: false, emergencyKnown: true, emergencyTime: now })], [], devices);
  const kmlFeature = { geometry: { type: "Point", coordinates: [-4, 50] }, properties: {
    name: "Team A", Text: "Custom all-clear", "Message Time": new Date(now - 1000).toISOString()
  } };
  const ipc = location(devices[0].imei, {
    messageType: "ok", text: "All ok", textTime: now - 1000,
    history: [{ type: "ok", text: "All ok", time: now - 1000 }]
  });
  api.observeAlerts([ipc], [kmlFeature], devices);
  assert.equal(getAlert(), "", "an explicit IPC classification takes priority for the same KML message");
  const merged = api.mergeTeams([], [kmlFeature], devices);
  assert.equal(merged.features.find((f) => f.properties._isMessage).properties.type, "text");
  kmlFeature.properties.Text = "All ok";
  assert.equal(api.mergeTeams([], [kmlFeature], devices).features.find((f) => f.properties._isMessage).properties.type, "ok");
  console.log("Message popup and alert tests passed.");
})().catch((error) => { console.error(error); process.exitCode = 1; });
