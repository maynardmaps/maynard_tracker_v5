// config-page.js - configuration page logic: password gate, form <-> settings
// binding, start-point picker map, map-source list editor, and saving.
(function () {
  "use strict";

  let passphrase = "";
  // The passphrase is verified and enforced by the Cloudflare Worker.

  let settings, manifest, etaRoutes = [];
  let pickerMap, pickerMarker;
  let deviceCounter = 0;
  let routeFolderDates = {};
  let manualDefaultFolder = "";
  let autoRouteFolder = false;
  let etaFailureCursor = null;

  async function main() {
    settings = await MaynardSettings.load();
    manifest = await MaynardUtils.loadRoutesManifest();
    etaRoutes = await MaynardEta.discoverRoutes(manifest);
    routeFolderDates = { ...settings.routeFolderDates };
    manualDefaultFolder = settings.defaultRouteFolder;
    autoRouteFolder = settings.autoRouteFolder === true;

    document.getElementById("github-link").href =
      `https://github.com/${(settings.github || window.MAYNARD_CONFIG.github).owner}/` +
      `${(settings.github || window.MAYNARD_CONFIG.github).repo}`;

    document.getElementById("unlock-btn").addEventListener("click", unlock);
    document.getElementById("config-password").addEventListener("keydown", (e) => {
      if (e.key === "Enter") unlock();
    });
    document.getElementById("save-btn").addEventListener("click", onSave);
    document.getElementById("eta-failures-refresh").addEventListener("click", () => refreshEtaFailures(false));
    document.getElementById("eta-failures-older").addEventListener("click", () => refreshEtaFailures(true));
    document.getElementById("eta-failures-section").addEventListener("toggle", (event) => {
      if (event.currentTarget.open) refreshEtaFailures(false);
    });
    document.getElementById("location-history-refresh").addEventListener("click", refreshLocationHistory);
    document.getElementById("location-history-section").addEventListener("toggle", (event) => {
      if (event.currentTarget.open) refreshLocationHistory();
    });
    document.getElementById("add-map-source-btn").addEventListener("click", addMapSourceRow);
    document.getElementById("add-device-btn").addEventListener("click", () => {
      appendTracker({ imei: "", name: "" });
    });
    document.getElementById("auto-route-folder").addEventListener("click", () => {
      autoRouteFolder = !autoRouteFolder;
      updateDefaultFolderDisplay();
    });
    document.getElementById("default-route-folder").addEventListener("change", (event) => {
      manualDefaultFolder = event.target.value;
    });

    populateForm();
    initRouteManagement();
    MaynardUtils.watchLondonDate(updateDefaultFolderDisplay);
  }

  async function unlock() {
    const entered = document.getElementById("config-password").value;
    const status = document.getElementById("password-status");
    status.textContent = "Checking...";
    status.className = "status-msg";
    try {
      await MaynardGithubSave.verifyPassphrase(entered);
      passphrase = entered;
      MaynardMessaging.mount(document.getElementById("messaging-root"), {
        devices: settings.devices || [], passphrase: () => passphrase, testTools: false
      });
      document.getElementById("locked-overlay").style.display = "none";
      document.getElementById("config-form").style.display = "block";
    } catch (e) {
      status.textContent = e.status === 401 ? "Incorrect passphrase." : `Could not verify (${e.message}).`;
      status.className = "status-msg error";
    }
  }

  async function refreshEtaFailures(older) {
    const status = document.getElementById("eta-failures-status");
    const container = document.getElementById("eta-failures-list");
    const olderButton = document.getElementById("eta-failures-older");
    status.textContent = "Loading ETA failures...";
    status.className = "status-msg";
    olderButton.disabled = true;
    try {
      const data = await MaynardGithubSave.etaFailures(passphrase, older ? etaFailureCursor : null);
      if (!older) container.replaceChildren();
      data.entries.forEach((entry) => {
        const row = document.createElement("p");
        const location = Number.isFinite(entry.latitude) && Number.isFinite(entry.longitude)
          ? ` — terrain sample: ${entry.latitude.toFixed(5)}, ${entry.longitude.toFixed(5)}` : "";
        row.textContent = `${new Date(entry.time).toLocaleString()} — ${entry.reason}` +
          (entry.team ? ` — ${entry.team}` : "") + (entry.routeId ? ` — ${entry.routeId}` : "") +
          (entry.detail ? ` — ${entry.detail}` : "") + location;
        container.appendChild(row);
      });
      etaFailureCursor = data.cursor || null;
      olderButton.hidden = !etaFailureCursor;
      status.textContent = container.children.length
        ? `Updated ${new Date().toLocaleTimeString()}.`
        : "No ETA failures recorded.";
      status.className = "status-msg ok";
    } catch (error) {
      status.textContent = `Could not load ETA failures: ${error.message}`;
      status.className = "status-msg error";
    } finally {
      olderButton.disabled = false;
    }
  }

  async function refreshLocationHistory() {
    const status = document.getElementById("location-history-status");
    const container = document.getElementById("location-history-list");
    status.textContent = "Loading location history...";
    status.className = "status-msg";
    try {
      const data = await MaynardGithubSave.ipcCommand({ action: "locationHistory" }, passphrase);
      container.replaceChildren();
      const byImei = new Map((data.registered || []).map((r) => [String(r.imei), r]));
      const trackers = (settings.devices || []).map((device) => ({
        imei: String(device.imei),
        name: device.name,
        entries: (byImei.get(String(device.imei)) || {}).entries || []
      }));
      trackers.forEach((tracker) => renderLocationHistory(container, tracker));
      (data.unregistered || []).forEach((tracker) => renderLocationHistory(container, {
        ...tracker,
        name: "Unregistered tracker"
      }));
      status.textContent = `Updated ${new Date().toLocaleTimeString()}.`;
      status.className = "status-msg ok";
    } catch (e) {
      status.textContent = `Could not load location history: ${e.message}`;
      status.className = "status-msg error";
    }
  }

  function renderLocationHistory(container, tracker) {
    const card = document.createElement("div");
    card.className = "msg-team-card";
    const heading = document.createElement("h3");
    heading.textContent = `${tracker.name} (${tracker.imei})`;
    card.appendChild(heading);
    if (!tracker.entries.length) {
      const empty = document.createElement("p");
      empty.className = "msg-none";
      empty.textContent = "No position reports or messages received.";
      card.appendChild(empty);
    } else {
      tracker.entries.forEach((entry) => {
        const row = document.createElement("div");
        row.className = "location-history-entry";
        const summary = document.createElement("p");
        const location = Number.isFinite(entry.latitude) && Number.isFinite(entry.longitude)
          ? `${MaynardUtils.formatCoordinate(entry.latitude)}, ${MaynardUtils.formatCoordinate(entry.longitude)}`
          : "No coordinates in event";
        const timeSince = MaynardUtils.timeSince(entry.time);
        summary.textContent = `${new Date(entry.time).toLocaleString()}${timeSince ? ` (${timeSince})` : ""} — ${entry.kind} — ${entry.source || "Garmin push"} — ${location}`;
        row.appendChild(summary);
        const raw = document.createElement("pre");
        raw.className = "location-history-raw";
        raw.textContent = entry.raw || "(raw event unavailable)";
        row.appendChild(raw);
        if (entry.truncated) {
          const note = document.createElement("p");
          note.className = "status-msg";
          note.textContent = "Raw event truncated to fit diagnostic storage.";
          row.appendChild(note);
        }
        card.appendChild(row);
      });
    }
    container.appendChild(card);
  }

  // ---- Route management (folders and files under routes/) ----
  let rmFolder = null;
  let rmFile = null;

  const rmEl = (id) => document.getElementById(id);
  const sortNat = (arr) => arr.slice().sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  function rmStatus(msg, isError) {
    const el = rmEl("rm-status");
    el.textContent = msg;
    el.className = "status-msg" + (isError ? " error" : "");
  }

  function renderRmList(containerId, items, selected, onSelect) {
    const box = rmEl(containerId);
    box.innerHTML = "";
    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "rm-empty";
      empty.textContent = "(none)";
      box.appendChild(empty);
      return;
    }
    items.forEach((name) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "rm-item" + (name === selected ? " selected" : "");
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", String(name === selected));
      btn.textContent = name;
      btn.addEventListener("click", () => onSelect(name));
      box.appendChild(btn);
    });
  }

  function renderRouteManagement() {
    const folders = sortNat(Object.keys(manifest.folders));
    if (rmFolder && !manifest.folders[rmFolder]) rmFolder = null;
    const files = rmFolder ? sortNat(manifest.folders[rmFolder]) : [];
    if (rmFile && !files.includes(rmFile)) rmFile = null;

    renderRmList("rm-folders", folders, rmFolder, (f) => { rmFolder = f; rmFile = null; renderRouteManagement(); });
    renderFolderDates(folders);
    renderRmList("rm-files", files, rmFile, (f) => { rmFile = f; renderRouteManagement(); });
    rmEl("rm-folder-name").textContent = rmFolder || "(no folder selected)";
    rmEl("rm-add-folder").disabled = false;
    rmEl("rm-rename-folder").disabled = !rmFolder;
    rmEl("rm-delete-folder").disabled = !rmFolder;
    rmEl("rm-add-file").disabled = !rmFolder;
    rmEl("rm-import-card").disabled = !rmFolder;
    rmEl("rm-rename-file").disabled = !rmFile;
    rmEl("rm-delete-file").disabled = !rmFile;
  }

  async function rmRun(op, successMsg) {
    rmStatus("Working...");
    document.querySelectorAll(".rm-actions button").forEach((b) => { b.disabled = true; });
    try {
      await MaynardGithubSave.manageRoutes(op, passphrase);
      if (op.op === "renameFolder" || op.op === "deleteFolder") {
        if (Object.prototype.hasOwnProperty.call(routeFolderDates, op.folder)) {
          if (op.op === "renameFolder") routeFolderDates[op.to] = routeFolderDates[op.folder];
          delete routeFolderDates[op.folder];
        }
      }
      manifest = await MaynardUtils.loadRoutesManifest();
      fillDefaultFolderSelect();
      rmStatus(successMsg + " Committed to GitHub; the site updates after the next Pages deploy (about a minute).");
    } catch (e) {
      rmStatus(`Failed: ${e.message}`, true);
    }
    renderRouteManagement();
  }

  function renderFolderDates(folders) {
    const container = document.getElementById("route-folder-dates");
    container.replaceChildren();
    folders.forEach((folder, index) => {
      const row = document.createElement("div");
      row.className = "route-folder-date";
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "date";
      input.id = `route-folder-date-${index}`;
      label.htmlFor = input.id;
      label.textContent = folder;
      input.value = Object.prototype.hasOwnProperty.call(routeFolderDates, folder) ? routeFolderDates[folder] : "";
      input.addEventListener("input", () => {
        if (input.value) routeFolderDates[folder] = input.value;
        else delete routeFolderDates[folder];
        updateDefaultFolderDisplay();
      });
      row.append(label, input);
      container.appendChild(row);
    });
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
      reader.onerror = () => reject(new Error("Could not read file"));
      reader.readAsDataURL(file);
    });
  }

  function initRouteManagement() {
    rmEl("rm-add-folder").addEventListener("click", () => {
      const name = (prompt("New folder name:") || "").trim();
      if (name) rmRun({ op: "addFolder", folder: name }, `Folder "${name}" added.`).then(() => { rmFolder = manifest.folders[name] ? name : rmFolder; renderRouteManagement(); });
    });
    rmEl("rm-rename-folder").addEventListener("click", () => {
      const to = (prompt(`Rename folder "${rmFolder}" to:`, rmFolder) || "").trim();
      if (!to || to === rmFolder) return;
      const from = rmFolder;
      rmRun({ op: "renameFolder", folder: from, to }, `Folder renamed to "${to}".`).then(() => {
        if (manifest.folders[to]) rmFolder = to;
        renderRouteManagement();
        if (settings.defaultRouteFolder === from) rmStatus(`Note: "${from}" was the default folder - choose a new default and Save settings.`, true);
      });
    });
    rmEl("rm-delete-folder").addEventListener("click", () => {
      const n = manifest.folders[rmFolder].length;
      if (!confirm(`Delete folder "${rmFolder}" and its ${n} file(s)? This cannot be undone from this page.`)) return;
      const from = rmFolder;
      rmFolder = null;
      rmRun({ op: "deleteFolder", folder: from }, `Folder "${from}" deleted.`).then(() => {
        if (settings.defaultRouteFolder === from) rmStatus(`Note: "${from}" was the default folder - choose a new default and Save settings.`, true);
      });
    });
    rmEl("rm-add-file").addEventListener("click", () => rmEl("rm-file-input").click());
    rmEl("rm-file-input").addEventListener("change", async (e) => {
      const folder = rmFolder;
      for (const file of Array.from(e.target.files)) {
        try {
          const contentBase64 = await fileToBase64(file);
          await rmRun({ op: "addFile", folder, name: file.name, contentBase64 }, `"${file.name}" added to ${folder}.`);
        } catch (err) {
          rmStatus(`Failed: ${err.message}`, true);
        }
      }
      e.target.value = "";
    });
    rmEl("rm-rename-file").addEventListener("click", () => {
      const to = (prompt(`Rename "${rmFile}" to (keep .gpx or .kml):`, rmFile) || "").trim();
      if (!to || to === rmFile) return;
      const name = rmFile;
      rmRun({ op: "renameFile", folder: rmFolder, name, to }, `File renamed to "${to}".`).then(() => {
        if (manifest.folders[rmFolder] && manifest.folders[rmFolder].includes(to)) rmFile = to;
        renderRouteManagement();
      });
    });
    rmEl("rm-delete-file").addEventListener("click", () => {
      if (!confirm(`Delete "${rmFile}" from "${rmFolder}"?`)) return;
      const name = rmFile;
      rmFile = null;
      rmRun({ op: "deleteFile", folder: rmFolder, name }, `"${name}" deleted.`);
    });
    rmEl("rm-import-card").addEventListener("click", () => rmEl("rm-card-input").click());
    rmEl("rm-card-input").addEventListener("change", async (e) => {
      const folder = rmFolder;
      for (const file of Array.from(e.target.files)) {
        if (!file.name.toLowerCase().endsWith(".docx")) {
          rmStatus(`Only .docx files are supported`, true);
          continue;
        }
        try {
          rmStatus("Parsing route card...");
          const cardBase64 = await fileToBase64(file);
          const parseRes = await fetch((MAYNARD_CONFIG.garminRelayUrl || "").replace(/\/$/, "") + "/routes/import-card", {
            method: "POST",
            headers: { "X-Config-Passphrase": passphrase, "Content-Type": "application/json" },
            body: JSON.stringify({ cardBase64 })
          });
          if (!parseRes.ok) {
            let msg = `HTTP ${parseRes.status}`;
            try { msg = (await parseRes.json()).error || msg; } catch (e) { /* keep default */ }
            throw new Error(msg);
          }
          const result = await parseRes.json();
          const kmlName = `${result.name}.kml`;
          await rmRun({ op: "addFile", folder, name: kmlName, contentBase64: result.contentBase64 }, `Route "${result.name}" imported to ${folder}.`);
        } catch (err) {
          rmStatus(`Failed to parse route card: ${err.message}`, true);
        }
      }
      e.target.value = "";
    });
    renderRouteManagement();
  }
  function fillDefaultFolderSelect() {
    const folderSelect = document.getElementById("default-route-folder");
    folderSelect.innerHTML = "";
    Object.keys(manifest.folders)
      .sort(MaynardUtils.compareRouteFolders)
      .forEach((folder) => {
        const opt = document.createElement("option");
        opt.value = folder;
        opt.textContent = folder;
        folderSelect.appendChild(opt);
      });
    if (!Object.prototype.hasOwnProperty.call(manifest.folders, manualDefaultFolder)) {
      manualDefaultFolder = folderSelect.value;
    }
    updateDefaultFolderDisplay();
  }

  function updateDefaultFolderDisplay() {
    const folderSelect = document.getElementById("default-route-folder");
    const button = document.getElementById("auto-route-folder");
    const status = document.getElementById("auto-route-status");
    const chosen = MaynardUtils.autoRouteFolder(Object.keys(manifest.folders), routeFolderDates);
    button.setAttribute("aria-pressed", String(autoRouteFolder));
    folderSelect.disabled = autoRouteFolder;
    folderSelect.value = autoRouteFolder && chosen ? chosen : manualDefaultFolder;
    status.textContent = !autoRouteFolder ? "Choose a default folder manually." :
      chosen ? `Auto: ${chosen} (${routeFolderDates[chosen]}). Dates use UK time.` :
        "No dated folders; using the manual default. Set dates in Route management.";
  }

  function populateForm() {
    fillDefaultFolderSelect();
    document.getElementById("map-data-max-age-hours").value = settings.mapDataMaxAgeHours || 12;
    const eta = settings.eta || {};
    document.getElementById("eta-enabled").checked = eta.enabled === true;
    document.getElementById("eta-stale-minutes").value = eta.staleMinutes || 30;
    document.getElementById("eta-lunch-time").value = eta.lunchTime || "12:00";
    document.getElementById("eta-lunch-duration").value = eta.lunchDurationMinutes == null ? 30 : eta.lunchDurationMinutes;
    document.getElementById("eta-route-status").textContent = etaRoutes.length
      ? `${etaRoutes.length} route geometries available for assignment.`
      : "No route geometries loaded; check route files and reload this page.";

    // Start point
    document.getElementById("start-lat").value = MaynardUtils.formatCoordinate(settings.startPoint.lat);
    document.getElementById("start-lng").value = MaynardUtils.formatCoordinate(settings.startPoint.lng);
    document.getElementById("start-zoom").value = settings.startZoom;
    initPickerMap();

    // GitHub integration
    const gh = settings.github || window.MAYNARD_CONFIG.github;
    document.getElementById("gh-owner").value = gh.owner;
    document.getElementById("gh-repo").value = gh.repo;
    document.getElementById("gh-branch").value = gh.branch;

    // Route colours
    buildPaletteInputs("route-colour-list", "route-colour", settings.routeColours);

    // KML marker colour
    buildPaletteInputs("marker-colour-list", "marker-colour", settings.markerColours);

    // Weather default
    document.getElementById("weather-default").checked = settings.weatherEnabledByDefault === true;

    // Birds and rivers default
    document.getElementById("birds-rivers-default").checked = settings.birdsRiversEnabledByDefault === true;
    document.getElementById("diagnostics-enabled").checked = settings.diagnosticsEnabled === true;
    document.getElementById("test-mode").checked = settings.mode === "test";
    document.getElementById("gmail-route-import-enabled").checked = settings.gmailRouteImportEnabled !== false;

    // Position share settings
    const ps = settings.positionShare || {};
    document.getElementById("position-share-persistence").value = ps.persistenceMinutes || 20;
    document.getElementById("position-share-update").value = ps.updateMinutes || 5;
    document.getElementById("position-share-autostop").value = ps.autoStopHours || 8;

    initRiverBox();

    // Map sources
    buildMapSourceList();

    // Devices
    document.getElementById("device-list").replaceChildren();
    document.getElementById("tracker-route-list").replaceChildren();
    (settings.devices || []).forEach(appendTracker);
  }

  function appendTracker(device) {
    const key = `tracker-${++deviceCounter}`;
    const deviceList = document.getElementById("device-list");
    const assignmentList = document.getElementById("tracker-route-list");
    const row = deviceRow(device, key);
    const assignment = trackerRouteRow(device, key);
    const nameInput = row.querySelector(".dev-name");
    const nameLabel = assignment.querySelector(".tracker-route-name");
    nameInput.addEventListener("input", () => {
      nameLabel.textContent = nameInput.value.trim() || "Unconfigured tracker";
    });
    row.querySelector(".dev-remove").addEventListener("click", () => {
      if (confirm("Delete this device?")) {
        row.remove();
        assignment.remove();
      }
    });
    deviceList.appendChild(row);
    assignmentList.appendChild(assignment);
  }

  function deviceRow(device, key) {
    const row = document.createElement("div");
    row.className = "map-source-row device-row";
    row.dataset.deviceKey = key;
    row.innerHTML =
      `<input type="text" class="dev-imei" inputmode="numeric" maxlength="15" value="${escapeAttr(device.imei)}" placeholder="IMEI (15 digits)" />` +
      `<input type="text" class="dev-name" value="${escapeAttr(device.name)}" placeholder="Device name, e.g. TT1" />` +
      `<button type="button" class="secondary dev-remove">Delete</button>`;
    return row;
  }

  function trackerRouteRow(device, key) {
    const routeOptions = ['<option value="">No route assigned</option>'].concat(etaRoutes.map((route) =>
      `<option value="${escapeAttr(route.id)}"${route.id === device.etaRouteId ? " selected" : ""}>${escapeAttr(route.label)}${route.defaultSpeedKmh ? ` (${route.defaultSpeedKmh} km/h default)` : ""}</option>`
    )).join("");
    const row = document.createElement("div");
    row.className = "tracker-route-row";
    row.dataset.deviceKey = key;
    row.innerHTML =
      `<strong class="tracker-route-name">${escapeAttr(device.name || "Unconfigured tracker")}</strong>` +
      `<label>ETA route <select class="dev-eta-route">${routeOptions}</select></label>` +
      `<label>Direction <select class="dev-eta-direction"><option value="forward">Front to back</option><option value="reverse">Back to front</option></select></label>` +
      `<label>Fallback speed (km/h) <input type="number" class="dev-eta-speed" min="0.1" max="160" step="0.1" value="${Number(device.etaFallbackSpeedKmh) > 0 ? Number(device.etaFallbackSpeedKmh) : 5}" /></label>` +
      `<span class="eta-route-bearing"></span>`;
    row.querySelector(".dev-eta-direction").value = device.etaDirection === "reverse" ? "reverse" : "forward";
    const routeSelect = row.querySelector(".dev-eta-route");
    const speedInput = row.querySelector(".dev-eta-speed");
    const updateBearing = () => {
      const selectedRoute = etaRoutes.find((route) => route.id === routeSelect.value);
      const coords = selectedRoute && selectedRoute.coordinates;
      row.querySelector(".eta-route-bearing").textContent = coords && coords.length > 1
        ? `First leg: ${directionName(coords[0], coords[1], row.querySelector(".dev-eta-direction").value)}`
        : "";
    };
    routeSelect.addEventListener("change", () => {
      const selectedRoute = etaRoutes.find((route) => route.id === routeSelect.value);
      if (selectedRoute && selectedRoute.defaultSpeedKmh) {
        speedInput.value = String(selectedRoute.defaultSpeedKmh);
      }
      updateBearing();
    });
    row.querySelector(".dev-eta-direction").addEventListener("change", updateBearing);
    updateBearing();
    return row;
  }

  function directionName(start, end, direction) {
    const from = direction === "reverse" ? end : start;
    const to = direction === "reverse" ? start : end;
    const lat1 = from[1] * Math.PI / 180, lat2 = to[1] * Math.PI / 180;
    const dLng = (to[0] - from[0]) * Math.PI / 180;
    const y = Math.sin(dLng) * Math.cos(lat2);
    const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
    const bearing = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
    return ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(bearing / 45) % 8];
  }

  // Returns the device list, or null (after flagging the error) if invalid.
  function collectDevices() {
    const devices = [];
    const seen = new Set();
    const assignments = new Map([...document.querySelectorAll("#tracker-route-list .tracker-route-row")]
      .map((row) => [row.dataset.deviceKey, row]));
    for (const row of document.querySelectorAll("#device-list .device-row")) {
      const imei = row.querySelector(".dev-imei").value.trim();
      const name = row.querySelector(".dev-name").value.trim();
      if (!imei && !name) continue;
      const assignment = assignments.get(row.dataset.deviceKey);
      if (!assignment) return null;
      const etaRouteId = assignment.querySelector(".dev-eta-route").value;
      const etaDirection = assignment.querySelector(".dev-eta-direction").value;
      const etaFallbackSpeedKmh = Number(assignment.querySelector(".dev-eta-speed").value);
      if (!/^\d{15}$/.test(imei) || !name || seen.has(imei) ||
          !Number.isFinite(etaFallbackSpeedKmh) || etaFallbackSpeedKmh < 0.1 || etaFallbackSpeedKmh > 160 ||
          (etaRouteId && !etaRoutes.some((route) => route.id === etaRouteId)) ||
          !["forward", "reverse"].includes(etaDirection)) {
        row.querySelector(".dev-imei").focus();
        return null;
      }
      seen.add(imei);
      devices.push({ imei, name, etaRouteId, etaDirection, etaFallbackSpeedKmh });
    }
    return devices;
  }

  const DARTMOOR_BOX = { south: 50.345, west: -4.27, north: 50.795, east: -3.57 };
  const ENGLAND_BOX = { south: 49.9, west: -6.5, north: 55.85, east: 1.8 };
  let riverMap = null;
  let riverRect = null;
  let riverCorner = null;

  function readRiverInputs() {
    const v = (id) => parseFloat(document.getElementById(id).value);
    const b = { south: v("river-south"), west: v("river-west"), north: v("river-north"), east: v("river-east") };
    return Object.values(b).every(Number.isFinite) && b.south < b.north && b.west < b.east ? b : null;
  }

  function setRiverBox(b, fit) {
    document.getElementById("river-south").value = b.south;
    document.getElementById("river-west").value = b.west;
    document.getElementById("river-north").value = b.north;
    document.getElementById("river-east").value = b.east;
    const bounds = [[b.south, b.west], [b.north, b.east]];
    if (riverRect) riverRect.setBounds(bounds);
    else riverRect = L.rectangle(bounds, { color: "#0b6bcb", weight: 2 }).addTo(riverMap);
    if (fit) riverMap.fitBounds(bounds, { padding: [10, 10] });
  }

  function collectRiverSettings() {
    return {
      enabledByDefault: document.getElementById("river-default").checked,
      bounds: readRiverInputs() || (settings.riverLevels && settings.riverLevels.bounds) || DARTMOOR_BOX
    };
  }

  function initRiverBox() {
    const cfg = settings.riverLevels || {};
    document.getElementById("river-default").checked = cfg.enabledByDefault === true;
    if (riverMap) riverMap.remove();
    riverRect = null;
    riverCorner = null;
    riverMap = L.map("pick-river-map");
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "\u00a9 OpenStreetMap contributors"
    }).addTo(riverMap);
    setRiverBox(cfg.bounds || DARTMOOR_BOX, true);
    riverMap.on("click", (e) => {
      if (!riverCorner) {
        riverCorner = e.latlng;
        return;
      }
      const a = riverCorner, c = e.latlng;
      riverCorner = null;
      setRiverBox({
        south: +Math.min(a.lat, c.lat).toFixed(3), north: +Math.max(a.lat, c.lat).toFixed(3),
        west: +Math.min(a.lng, c.lng).toFixed(3), east: +Math.max(a.lng, c.lng).toFixed(3)
      }, false);
    });
    ["river-north", "river-south", "river-west", "river-east"].forEach((id) =>
      document.getElementById(id).addEventListener("change", () => {
        const b = readRiverInputs();
        if (b) setRiverBox(b, false);
      })
    );
    document.getElementById("river-reset").onclick = () => setRiverBox(DARTMOOR_BOX, true);
    document.getElementById("river-england").onclick = () => setRiverBox(ENGLAND_BOX, true);
    const box = document.getElementById("pick-river-map").closest("details");
    if (box) box.addEventListener("toggle", () => riverMap.invalidateSize());
  }

  function initPickerMap() {
    if (pickerMap) pickerMap.remove();
    pickerMap = L.map("pick-start-map").setView(
      [settings.startPoint.lat, settings.startPoint.lng],
      Math.min(settings.startZoom, 15)
    );
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "\u00a9 OpenStreetMap contributors"
    }).addTo(pickerMap);
    pickerMarker = L.marker([settings.startPoint.lat, settings.startPoint.lng], { draggable: true }).addTo(pickerMap);
    pickerMarker.on("dragend", syncLatLngInputsFromMarker);
    pickerMap.on("click", (e) => {
      pickerMarker.setLatLng(e.latlng);
      syncLatLngInputsFromMarker();
    });
    const pickerBox = document.getElementById("pick-start-map").closest("details");
    if (pickerBox) pickerBox.addEventListener("toggle", () => pickerMap.invalidateSize());
    ["start-lat", "start-lng"].forEach((id) =>
      document.getElementById(id).addEventListener("change", syncMarkerFromInputs)
    );
  }

  function syncLatLngInputsFromMarker() {
    const ll = pickerMarker.getLatLng();
    document.getElementById("start-lat").value = MaynardUtils.formatCoordinate(ll.lat);
    document.getElementById("start-lng").value = MaynardUtils.formatCoordinate(ll.lng);
  }

  function readStartPoint() {
    const marker = pickerMarker.getLatLng();
    const read = (id, value) => {
      const input = document.getElementById(id).value;
      // Keep the marker's original precision when its rounded display is unchanged.
      return input === MaynardUtils.formatCoordinate(value) ? value : parseFloat(input);
    };
    return { lat: read("start-lat", marker.lat), lng: read("start-lng", marker.lng) };
  }

  function syncMarkerFromInputs() {
    const { lat, lng } = readStartPoint();
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      pickerMarker.setLatLng([lat, lng]);
      pickerMap.panTo([lat, lng]);
      syncLatLngInputsFromMarker();
    }
  }

  function buildPaletteInputs(containerId, prefix, palette) {
    const container = document.getElementById(containerId);
    container.innerHTML = "";
    MaynardUtils.sanitizePalette(palette).forEach((colour, i) => {
      const row = document.createElement("div");
      row.className = "field-row";
      row.innerHTML =
        `<label class="field-label" for="${prefix}-${i + 1}">Colour ${i + 1}</label>` +
        `<input type="color" id="${prefix}-${i + 1}" value="${colour}" />`;
      container.appendChild(row);
    });
  }

  function buildMapSourceList() {
    const container = document.getElementById("map-source-list");
    container.innerHTML = "";
    const first = settings.mapSources.find((s) => s.enabled);
    settings.mapSources.forEach((source) => container.appendChild(mapSourceRow(source, first && first.id === source.id)));
  }

  function mapSourceRow(source, isDefault) {
    const row = document.createElement("div");
    row.className = "map-source-row";
    row.dataset.id = source.id;
    row.innerHTML =
      `<input type="checkbox" class="ms-enabled" ${source.enabled ? "checked" : ""} title="Available to map users" />` +
      `<label class="ms-default-label" title="Map shown when the page opens"><input type="checkbox" class="ms-default" ${isDefault ? "checked" : ""} /> Default</label>` +
      `<input type="text" class="ms-name" value="${escapeAttr(source.name)}" placeholder="Display name" />` +
      `<input type="text" class="ms-url" value="${escapeAttr(source.url)}" placeholder="XYZ tile URL template, e.g. https://.../{z}/{x}/{y}.png" />` +
      `<button type="button" class="secondary ms-remove">Remove</button>`;
    row.querySelector(".ms-remove").addEventListener("click", () => row.remove());
    const def = row.querySelector(".ms-default");
    const en = row.querySelector(".ms-enabled");
    def.addEventListener("change", () => {
      if (!def.checked) { def.checked = true; return; }
      en.checked = true;
      document.querySelectorAll("#map-source-list .ms-default").forEach((o) => { if (o !== def) o.checked = false; });
    });
    en.addEventListener("change", () => { if (!en.checked && def.checked) { en.checked = true; } });
    return row;
  }

  function addMapSourceRow() {
    const container = document.getElementById("map-source-list");
    container.appendChild(
      mapSourceRow({
        id: `custom-${Date.now()}`,
        name: "",
        url: "",
        attribution: "",
        enabled: true,
        requiresKey: false,
        type: "xyz"
      })
    );
  }

  function escapeAttr(str) {
    return String(str || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function collectPalette(prefix) {
    return MaynardUtils.DEFAULT_PALETTE.map((d, i) => {
      const el = document.getElementById(`${prefix}-${i + 1}`);
      return el ? el.value : d;
    });
  }

  function collectMapSources() {
    const rows = [...document.querySelectorAll("#map-source-list .map-source-row")];
    // The default map is stored as the first enabled entry in the list.
    const di = rows.findIndex((r) => r.querySelector(".ms-default").checked);
    if (di > 0) rows.unshift(rows.splice(di, 1)[0]);
    return rows.map((row) => {
      const existing = settings.mapSources.find((s) => s.id === row.dataset.id) || {};
      return {
        id: row.dataset.id,
        name: row.querySelector(".ms-name").value.trim(),
        url: row.querySelector(".ms-url").value.trim(),
        attribution: existing.attribution || "",
        type: existing.type || "xyz",
        bounds: existing.bounds,
        maxNativeZoom: existing.maxNativeZoom,
        requiresKey: existing.requiresKey || false,
        enabled: row.querySelector(".ms-enabled").checked
      };
    });
  }

  function canon(v) {
    if (Array.isArray(v)) return v.map(canon);
    if (v && typeof v === "object") {
      const o = {};
      Object.keys(v).sort().forEach((k) => { o[k] = canon(v[k]); });
      return o;
    }
    return v;
  }

  // Live settings match when every key GitHub has published equals what was saved
  // (the Worker may drop keys it does not whitelist).
  function isLive(live, wanted) {
    if (!Object.prototype.hasOwnProperty.call(live, "autoRouteFolder") ||
        !Object.prototype.hasOwnProperty.call(live, "routeFolderDates")) return false;
    const subset = {};
    Object.keys(live).forEach((k) => { subset[k] = wanted[k]; });
    return JSON.stringify(canon(live)) === JSON.stringify(canon(subset));
  }

  let liveTimer = null;
  function waitForLive(wanted, statusEl) {
    clearInterval(liveTimer);
    const started = Date.now();
    const check = async () => {
      try {
        const res = await fetch("settings.json?t=" + Date.now(), { cache: "no-store" });
        if (res.ok && isLive(await res.json(), wanted)) {
          clearInterval(liveTimer);
          statusEl.textContent = "Changes are live - reloading...";
          statusEl.className = "status-msg ok";
          setTimeout(() => location.reload(), 800);
          return;
        }
      } catch (e) { /* keep waiting */ }
      const secs = Math.round((Date.now() - started) / 1000);
      if (Date.now() - started > 15 * 60 * 1000) {
        clearInterval(liveTimer);
        statusEl.textContent = "Committed, but not live after 15 minutes - check the GitHub Pages deployment, then reload.";
        statusEl.className = "status-msg error";
      } else {
        statusEl.textContent = `Committed to GitHub - changes pending, waiting for the site to go live (${secs}s). Page will reload automatically.`;
      }
    };
    liveTimer = setInterval(check, 10000);
    check();
  }

  async function onSave() {
    const statusEl = document.getElementById("save-status");
    statusEl.textContent = "Saving...";
    statusEl.className = "status-msg";

    if ([...document.querySelectorAll("#route-folder-dates input")].some((input) => input.validity.badInput) ||
        Object.values(routeFolderDates).some((date) => !MaynardUtils.isRouteDate(date))) {
      statusEl.textContent = "Route folder dates must be valid calendar dates.";
      statusEl.className = "status-msg error";
      return;
    }

    const devices = collectDevices();
    if (!devices) {
      statusEl.textContent = "Device list invalid: each device needs a unique 15-digit IMEI and a name.";
      statusEl.className = "status-msg error";
      return;
    }
    const mapDataMaxAgeHours = Number(document.getElementById("map-data-max-age-hours").value);
    if (!Number.isInteger(mapDataMaxAgeHours) || mapDataMaxAgeHours < 1 || mapDataMaxAgeHours > 720) {
      statusEl.textContent = "Map icon age limit must be a whole number from 1 to 720 hours.";
      statusEl.className = "status-msg error";
      return;
    }
    const eta = {
      enabled: document.getElementById("eta-enabled").checked,
      staleMinutes: Number(document.getElementById("eta-stale-minutes").value),
      lunchTime: document.getElementById("eta-lunch-time").value,
      lunchDurationMinutes: Number(document.getElementById("eta-lunch-duration").value)
    };
    if (!Number.isInteger(eta.staleMinutes) || eta.staleMinutes < 10 || eta.staleMinutes > 720 ||
        !/^\d{2}:\d{2}$/.test(eta.lunchTime) ||
        !Number.isInteger(eta.lunchDurationMinutes) || eta.lunchDurationMinutes < 0 || eta.lunchDurationMinutes > 240) {
      statusEl.textContent = "ETA settings are invalid: stale time must be 10–720 minutes, lunch time must be valid, and lunch duration must be 0–240 minutes.";
      statusEl.className = "status-msg error";
      return;
    }

    const positionShare = {
      persistenceMinutes: Number(document.getElementById("position-share-persistence").value),
      updateMinutes: Number(document.getElementById("position-share-update").value),
      autoStopHours: Number(document.getElementById("position-share-autostop").value)
    };
    if (!Number.isInteger(positionShare.persistenceMinutes) || positionShare.persistenceMinutes < 10 || positionShare.persistenceMinutes > 120 ||
        !Number.isInteger(positionShare.updateMinutes) || positionShare.updateMinutes < 1 || positionShare.updateMinutes > 60 ||
        !Number.isInteger(positionShare.autoStopHours) || positionShare.autoStopHours < 1 || positionShare.autoStopHours > 24) {
      statusEl.textContent = "Position share settings are invalid: persistence 10–120 min, update 1–60 min, auto-stop 1–24 hours.";
      statusEl.className = "status-msg error";
      return;
    }

    const newSettings = {
      ...settings,
      eta,
      positionShare,
      mapDataMaxAgeHours,
      devices,
      defaultRouteFolder: manualDefaultFolder,
      autoRouteFolder,
      routeFolderDates: { ...routeFolderDates },
      startPoint: readStartPoint(),
      startZoom: parseInt(document.getElementById("start-zoom").value, 10) || settings.startZoom,
      github: {
        owner: document.getElementById("gh-owner").value.trim(),
        repo: document.getElementById("gh-repo").value.trim(),
        branch: document.getElementById("gh-branch").value.trim() || "main"
      },
      routeColours: collectPalette("route-colour"),
      markerColours: collectPalette("marker-colour"),
      weatherEnabledByDefault: document.getElementById("weather-default").checked,
      birdsRiversEnabledByDefault: document.getElementById("birds-rivers-default").checked,
      diagnosticsEnabled: document.getElementById("diagnostics-enabled").checked,
      gmailRouteImportEnabled: document.getElementById("gmail-route-import-enabled").checked,
      mode: document.getElementById("test-mode").checked ? "test" : "normal",
      riverLevels: collectRiverSettings(),
      mapSources: collectMapSources()
    };

    const result = await MaynardSettings.save(newSettings, passphrase);
    settings = newSettings;
    if (result.githubSaved) {
      statusEl.textContent = "Committed to GitHub - changes pending until the site goes live (page will reload automatically)...";
      statusEl.className = "status-msg";
      waitForLive(newSettings, statusEl);
    } else if (result.localSaved) {
      statusEl.textContent = `Saved locally only (${result.reason}).`;
      statusEl.className = "status-msg";
    } else {
      statusEl.textContent = "Save failed.";
      statusEl.className = "status-msg error";
    }
  }

  document.addEventListener("DOMContentLoaded", main);
})();
