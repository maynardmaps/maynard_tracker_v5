// Records ETA failures without delaying map updates.
(function (global) {
  "use strict";

  const STORAGE_PREFIX = "maynard-eta-failure:";
  const RETRY_MS = 60000;
  const REPEAT_MS = 10 * 60000;
  const MAX_QUEUE = 200;
  let queue = [];
  let sending = false;
  let started = false;
  const storageFailures = new Set();
  let terrainError = "";
  const lastFailures = new Map();

  function updateStorage(entry, remove) {
    try {
      const key = STORAGE_PREFIX + entry.id;
      if (remove) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(entry));
      storageFailures.delete(entry.id);
      return true;
    } catch (error) {
      storageFailures.add(entry.id);
      console.error("Could not persist pending ETA failure logs", error);
      MaynardUtils.setStatus("eta-log", "ETA failure log could not be saved on this device");
      return false;
    }
  }

  async function flush() {
    if (sending || !queue.length) return;
    sending = true;
    try {
      const base = (global.MAYNARD_CONFIG.garminRelayUrl || "").replace(/\/$/, "");
      if (!base) throw new Error("No relay URL configured");
      const current = queue.filter((entry) => Date.now() - entry.time < 30 * 86400000 - 60000);
      if (current.length !== queue.length) {
        console.warn("Expired pending ETA failure logs were discarded");
        queue.filter((entry) => !current.includes(entry)).forEach((entry) => updateStorage(entry, true));
        queue = current;
      }
      let saved = true;
      while (queue.length) {
        const response = await fetch(base + "/eta/failures", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(queue[0])
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const sent = queue.shift();
        saved = updateStorage(sent, true) && saved;
      }
      if (saved && !storageFailures.size) MaynardUtils.setStatus("eta-log", null);
    } catch (error) {
      console.error("Could not upload ETA failure log; will retry", error);
      MaynardUtils.setStatus("eta-log", storageFailures.size
        ? "ETA failure log pending upload and could not be saved on this device"
        : "ETA failure log pending upload");
    } finally {
      sending = false;
    }
  }

  function start() {
    if (started) return;
    started = true;
    try {
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith(STORAGE_PREFIX)) keys.push(key);
      }
      for (const key of keys) {
        try {
          const entry = JSON.parse(localStorage.getItem(key));
          if (!entry || key !== STORAGE_PREFIX + entry.id || !Number.isFinite(entry.time)) {
            throw new Error("Invalid pending ETA failure log");
          }
          if (Date.now() - entry.time < 30 * 86400000 - 60000) queue.push(entry);
          else {
            console.warn("Expired pending ETA failure log was discarded", entry.id);
            updateStorage(entry, true);
          }
        } catch (error) {
          storageFailures.add(key);
          console.error("Could not read pending ETA failure log", error);
          MaynardUtils.setStatus("eta-log", "ETA failure log could not be read on this device");
        }
      }
      queue.sort((a, b) => a.time - b.time);
    } catch (error) {
      console.error("Could not read pending ETA failure logs", error);
      MaynardUtils.setStatus("eta-log", "ETA failure log could not be read on this device");
    }
    global.addEventListener("online", flush);
    global.setInterval(flush, RETRY_MS);
    flush();
  }

  function enqueue(entry) {
    if (queue.length >= MAX_QUEUE) {
      console.error("ETA failure log queue is full; failure was not recorded", entry);
      MaynardUtils.setStatus("eta-log", "ETA failure log queue is full");
      return;
    }
    let id;
    try {
      id = global.crypto.randomUUID();
    } catch (error) {
      console.error("Could not create ETA failure log ID", error);
      MaynardUtils.setStatus("eta-log", "ETA failure could not be recorded");
      return;
    }
    const report = { id, time: Date.now(), ...entry };
    queue.push(report);
    updateStorage(report, false);
    flush();
  }

  function terrainLoadFailed(error) {
    terrainError = String(error.message || error).slice(0, 300);
    enqueue({ reason: "terrain-load", detail: terrainError });
  }

  function record(team, info) {
    if (!started) return;
    if (info.status !== "unavailable") {
      if (info.status === "available") lastFailures.delete(team);
      return;
    }
    const route = info.route;
    const routeId = info.routeId || (route && route.id) || "";
    const missing = route && route.terrainMissing;
    const detail = info.reason === "elevation"
      ? missing ? "Missing terrain sample" : `Terrain data not loaded${terrainError ? ": " + terrainError : ""}`
      : "";
    const signature = JSON.stringify([info.reason, routeId, detail, missing]);
    const previous = lastFailures.get(team);
    if (previous && previous.signature === signature && Date.now() - previous.time < REPEAT_MS) return;
    lastFailures.set(team, { signature, time: Date.now() });
    const entry = { team: String(team).slice(0, 100), routeId: String(routeId).slice(0, 500),
      reason: info.reason, detail: detail.slice(0, 300) };
    if (missing) {
      entry.longitude = missing[0];
      entry.latitude = missing[1];
    }
    enqueue(entry);
  }

  function calculationFailed(team, error) {
    if (!started) return;
    const detail = String(error.message || error).slice(0, 300);
    const signature = JSON.stringify(["exception", detail]);
    const previous = lastFailures.get(team);
    if (previous && previous.signature === signature && Date.now() - previous.time < REPEAT_MS) return;
    lastFailures.set(team, { signature, time: Date.now() });
    enqueue({ team: String(team).slice(0, 100), reason: "exception", detail });
  }

  global.MaynardEtaFailureLog = { start, record, terrainLoadFailed, calculationFailed };
})(window);
