// eta.js - optional route matching and ETA calculations. Kept independent of
// Garmin ingestion and the standard route display so it can be removed cleanly.
(function (global) {
  "use strict";

  const EARTH_RADIUS_M = 6371008.8;
  const DEFAULT_SPEED_KMH = 5;
  const MAX_MATCH_DISTANCE_M = 500;
  const MAX_SPEED_KMH = 160;
  const TERRAIN_SAMPLE_M = 30;
  const SPEED_WINDOW_MS = 2 * 60 * 60 * 1000;
  const routes = new Map();
  const preparedRoutes = new Map();
  const histories = new Map();
  let settings = null;
  let map = null;
  let activeTeam = null;
  let highlight = null;
  let waypointHighlight = null;

  const routeId = (folder, file, index) => `${folder}/${file}#${index}`;
  const routeLabel = (folder, file, name, index) =>
    `${folder} / ${file}${name ? ` — ${name}` : ` — Route ${index + 1}`}`;

  function validDefaultSpeed(value) {
    const speed = Number(value);
    return Number.isFinite(speed) && speed >= 0.1 && speed <= MAX_SPEED_KMH ? speed : null;
  }

  function defaultSpeedFromKml(xml) {
    const data = xml.getElementsByTagNameNS("*", "Data");
    for (let i = 0; i < data.length; i++) {
      if (data[i].getAttribute("name") !== "defaultSpeedKmh") continue;
      const values = data[i].getElementsByTagNameNS("*", "value");
      if (values.length) return validDefaultSpeed(values[0].textContent);
    }
    return null;
  }

  function linesFromGeometry(geometry) {
    if (!geometry) return [];
    if (geometry.type === "LineString") return [geometry.coordinates];
    if (geometry.type === "MultiLineString") return geometry.coordinates;
    return [];
  }

  async function discoverRoutes(manifest) {
    const found = [];
    const folders = Object.keys(manifest.folders || {});
    for (const folder of folders) {
      for (const file of manifest.folders[folder] || []) {
        const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
        if (ext !== "kml" && ext !== "gpx") continue;
        try {
          const path = `routes/${encodeURIComponent(folder)}/${encodeURIComponent(file)}`;
          const text = await MaynardUtils.fetchText(path, { timeoutMs: 15000 });
          const xml = new DOMParser().parseFromString(text, "text/xml");
          const fileDefaultSpeed = ext === "kml" ? defaultSpeedFromKml(xml) : null;
          const collection = ext === "gpx" ? toGeoJSON.gpx(xml) : toGeoJSON.kml(xml);
          let index = 0;
          (collection.features || []).forEach((feature) => {
            const featureIndex = index;
            if (feature.geometry && /LineString/.test(feature.geometry.type)) index += 1;
            let coordinates = linesFromGeometry(feature.geometry);
            if (coordinates.length > 1) {
              const joined = coordinates[0].slice();
              for (let i = 1; i < coordinates.length; i++) {
                if (distance(joined[joined.length - 1], coordinates[i][0]) > 5) {
                  joined.length = 0;
                  break;
                }
                joined.push(...coordinates[i].slice(1));
              }
              coordinates = joined.length ? [joined] : [];
            }
            if (!coordinates.length || coordinates[0].length < 2) return;
            const name = String((feature.properties && feature.properties.name) || "").trim();
            const routeSpeed = validDefaultSpeed(feature.properties && feature.properties.defaultSpeedKmh);
            found.push({
              id: routeId(folder, file, featureIndex),
              label: routeLabel(folder, file, name, featureIndex),
              coordinates: coordinates[0],
              defaultSpeedKmh: routeSpeed === null ? fileDefaultSpeed : routeSpeed,
              index: featureIndex
            });
          });
        } catch (error) {
          console.warn(`ETA route unavailable: ${folder}/${file}`, error);
        }
      }
    }
    return found;
  }

  function distance(a, b) {
    const toRad = (v) => v * Math.PI / 180;
    const dLat = toRad(b[1] - a[1]), dLon = toRad(b[0] - a[0]);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLon / 2) ** 2;
    return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
  }

  function prepareRoute(definition, direction) {
    const coordinates = direction === "reverse" ? definition.coordinates.slice().reverse() : definition.coordinates;
    const cumulative = [0];
    for (let i = 1; i < coordinates.length; i++) {
      cumulative.push(cumulative[i - 1] + distance(coordinates[i - 1], coordinates[i]));
    }
    const route = { ...definition, coordinates, cumulative, total: cumulative[cumulative.length - 1] };
    const terrain = global.MaynardEtaTerrain;
    route.terrainReady = Boolean(terrain && terrain.isReady());
    if (!route.terrainReady) return route;
    const firstHeight = terrain.sample(coordinates[0][0], coordinates[0][1]);
    if (!Number.isFinite(firstHeight)) {
      route.terrainMissing = coordinates[0].slice(0, 2);
      return route;
    }
    const profile = [{ progress: 0, ascent: 0, descent: 0 }];
    let previousHeight = firstHeight, ascent = 0, descent = 0;
    for (let i = 1; i < coordinates.length; i++) {
      const start = coordinates[i - 1], end = coordinates[i];
      const length = cumulative[i] - cumulative[i - 1];
      if (!length) continue;
      const steps = Math.ceil(length / TERRAIN_SAMPLE_M);
      for (let step = 1; step <= steps; step++) {
        const fraction = step / steps;
        const lng = start[0] + (end[0] - start[0]) * fraction;
        const lat = start[1] + (end[1] - start[1]) * fraction;
        const height = terrain.sample(lng, lat);
        if (!Number.isFinite(height)) {
          route.terrainMissing = [lng, lat];
          return route;
        }
        const difference = height - previousHeight;
        ascent += Math.max(0, difference);
        descent += Math.max(0, -difference);
        profile.push({ progress: cumulative[i - 1] + length * fraction, ascent, descent });
        previousHeight = height;
      }
    }
    route.terrainProfile = profile;
    return route;
  }

  function profileAt(profile, progress, key) {
    let low = 0, high = profile.length - 1;
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (profile[middle].progress < progress) low = middle;
      else high = middle;
    }
    if (progress <= profile[low].progress) return profile[low][key];
    if (progress >= profile[high].progress) return profile[high][key];
    const fraction = (progress - profile[low].progress) / (profile[high].progress - profile[low].progress);
    return profile[low][key] + fraction * (profile[high][key] - profile[low][key]);
  }

  function ascentBetween(route, start, end) {
    const profile = route.terrainProfile;
    if (end >= start) return profileAt(profile, end, "ascent") - profileAt(profile, start, "ascent");
    return profileAt(profile, start, "descent") - profileAt(profile, end, "descent");
  }

  function project(point, start, end) {
    const latitude = (start[1] + end[1] + point[1]) / 3 * Math.PI / 180;
    const scaleX = EARTH_RADIUS_M * Math.cos(latitude) * Math.PI / 180;
    const scaleY = EARTH_RADIUS_M * Math.PI / 180;
    const ax = start[0] * scaleX, ay = start[1] * scaleY;
    const bx = end[0] * scaleX, by = end[1] * scaleY;
    const px = point[0] * scaleX, py = point[1] * scaleY;
    const dx = bx - ax, dy = by - ay;
    const lengthSq = dx * dx + dy * dy;
    const fraction = lengthSq ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq)) : 0;
    const x = ax + fraction * dx, y = ay + fraction * dy;
    return { fraction, offset: Math.hypot(px - x, py - y) };
  }

  function candidatesFor(route, point) {
    const out = [];
    for (let i = 0; i < route.coordinates.length - 1; i++) {
      const start = route.coordinates[i], end = route.coordinates[i + 1];
      const projected = project(point, start, end);
      const segmentLength = route.cumulative[i + 1] - route.cumulative[i];
      out.push({
        index: i,
        offset: projected.offset,
        progress: route.cumulative[i] + projected.fraction * segmentLength
      });
    }
    return out;
  }

  function matchPosition(route, point, timestamp, previous, accuracy) {
    const limit = Math.min(MAX_MATCH_DISTANCE_M, Math.max(100, (accuracy || 0) * 2));
    const plausible = candidatesFor(route, point).filter((c) => c.offset <= limit);
    if (!plausible.length) return { status: "off-route" };

    const elapsed = previous ? Math.max(0, timestamp - previous.time) / 1000 : 0;
    const scores = plausible.map((candidate) => {
      let score = candidate.offset;
      if (previous && elapsed > 0) {
        const travelled = Math.abs(candidate.progress - previous.progress);
        const expected = (previous.speedKmh || DEFAULT_SPEED_KMH) / 3.6 * elapsed;
        const allowance = Math.max(500, expected * 3);
        if (travelled > allowance) score += Math.min(5000, travelled - allowance);
        score += Math.min(500, Math.abs(travelled - expected) * 0.02);
      }
      return { ...candidate, score };
    }).sort((a, b) => a.score - b.score);

    if (scores.length > 1 && scores[1].score - scores[0].score < 20 &&
        Math.abs(scores[1].progress - scores[0].progress) > 500) {
      return { status: "ambiguous" };
    }
    const chosen = scores[0];
    let speedKmh = 0;
    if (previous && timestamp > previous.time) {
      speedKmh = Math.abs(chosen.progress - previous.progress) / 1000 / ((timestamp - previous.time) / 3600000);
      if (!Number.isFinite(speedKmh) || speedKmh > MAX_SPEED_KMH) return { status: "implausible" };
    }
    return { status: "matched", ...chosen, speedKmh };
  }

  function formatDuration(minutes) {
    const rounded = Math.max(0, Math.round(minutes));
    const hours = Math.floor(rounded / 60);
    const mins = rounded % 60;
    return hours ? `${hours}h ${String(mins).padStart(2, "0")}m` : `${mins}m`;
  }

  function destinationTimeZone(lat, lng) {
    if (lat >= 49 && lat <= 61 && lng >= -8 && lng <= 2) return "Europe/London";
    return null;
  }

  function localDateTimeToInstant(year, month, day, hour, minute, timeZone) {
    const target = Date.UTC(year, month - 1, day, hour, minute);
    let instant = target;
    for (let i = 0; i < 3; i++) {
      const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone, year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hourCycle: "h23"
      }).formatToParts(new Date(instant));
      const values = Object.fromEntries(parts.map((part) => [part.type, Number(part.value)]));
      const represented = Date.UTC(values.year, values.month - 1, values.day, values.hour, values.minute);
      instant += target - represented;
    }
    return instant;
  }

  function lunchAdjustment(now, arrival, timeZone, etaSettings) {
    if (!timeZone || !etaSettings.lunchTime || !etaSettings.lunchDurationMinutes) return 0;
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(now);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const lunch = etaSettings.lunchTime.split(":").map(Number);
    const hour = lunch[0], minute = lunch[1];
    if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) return 0;
    let planned = localDateTimeToInstant(Number(values.year), Number(values.month), Number(values.day), hour, minute, timeZone);
    if (planned <= now.getTime()) {
      const tomorrow = new Date(Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day) + 1));
      planned = localDateTimeToInstant(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth() + 1, tomorrow.getUTCDate(), hour, minute, timeZone);
    }
    return planned <= arrival ? etaSettings.lunchDurationMinutes : 0;
  }

  function clearHighlights() {
    if (highlight && map && map.hasLayer(highlight)) map.removeLayer(highlight);
    if (waypointHighlight && map && map.hasLayer(waypointHighlight)) map.removeLayer(waypointHighlight);
    highlight = null;
    waypointHighlight = null;
    activeTeam = null;
  }

  function highlightInfo(team, info, waypointIndex) {
    if (!map || !info || info.status !== "available") return;
    clearHighlights();
    activeTeam = team;
    const route = info.route;
    const leg = Math.max(0, Math.min(route.coordinates.length - 2, info.legIndex));
    highlight = L.polyline([route.coordinates[leg], route.coordinates[leg + 1]], {
      color: "#111", weight: 8, opacity: 0.8, interactive: false
    }).addTo(map);
    const index = Math.max(0, Math.min(route.coordinates.length - 1,
      Number.isInteger(waypointIndex) ? waypointIndex : info.nextWaypointIndex));
    waypointHighlight = L.circleMarker([route.coordinates[index][1], route.coordinates[index][0]], {
      radius: 8, color: "#111", weight: 3, fillColor: "#ffeb3b", fillOpacity: 1, interactive: false
    }).addTo(map);
  }

  function init(routeDefinitions, mapInstance, appSettings) {
    routes.clear();
    preparedRoutes.clear();
    (routeDefinitions || []).forEach((definition) => routes.set(definition.id, definition));
    settings = appSettings;
    map = mapInstance;
    histories.clear();
  }

  function configuration() {
    return settings && settings.eta ? settings.eta : {};
  }

  function getInfo(team, lat, lng, timestamp, accuracy, receivedTimestamp) {
    const etaSettings = configuration();
    if (!etaSettings.enabled) return { status: "disabled" };
    const device = (settings.devices || []).find((d) => d.name === team);
    if (!device || !device.etaRouteId) return { status: "unassigned" };
    const definition = routes.get(device.etaRouteId);
    if (!definition) return { status: "unavailable", reason: "route", routeId: device.etaRouteId };
    const time = Number(timestamp);
    const receivedTime = Number(receivedTimestamp);
    const freshnessTime = Number.isFinite(receivedTime) && receivedTime > 0 ? receivedTime : time;
    if (!Number.isFinite(time) || time <= 0 ||
        !Number.isFinite(freshnessTime) || Date.now() - freshnessTime > (etaSettings.staleMinutes || 30) * 60000) {
      return { status: "unavailable", reason: "stale", routeId: definition.id };
    }
    const direction = device.etaDirection === "reverse" ? "reverse" : "forward";
    const routeKey = `${definition.id}:${direction}`;
    const terrain = global.MaynardEtaTerrain;
    const cachedRoute = preparedRoutes.get(routeKey);
    if (!cachedRoute || (!cachedRoute.terrainReady && terrain && terrain.isReady())) {
      preparedRoutes.set(routeKey, prepareRoute(definition, direction));
    }
    const route = preparedRoutes.get(routeKey);
    if (!Number.isFinite(route.total) || route.total <= 0) {
      return { status: "unavailable", reason: "route" };
    }
    if (!route.terrainProfile) return { status: "unavailable", reason: "elevation", route, direction };
    const historyKey = `${team}:${definition.id}:${device.etaDirection || "forward"}`;
    const history = histories.get(historyKey) || { samples: [], waypointIndex: null };
    const latest = history.samples[history.samples.length - 1];
    let lowConfidence = false;
    if (!latest || time > latest.time) {
      const match = matchPosition(route, [lng, lat], time, latest, accuracy);
      if (match.status !== "matched") {
        history.matchStatus = match.status;
        history.invalidMatches = (history.invalidMatches || 0) + 1;
        histories.set(historyKey, history);
        if (!latest || history.invalidMatches > 1) {
          return { status: "unavailable", reason: match.status, route, direction: device.etaDirection || "forward" };
        }
        lowConfidence = true;
      } else {
        history.invalidMatches = 0;
        const sample = { time, progress: match.progress, legIndex: match.index, offset: match.offset, speedKmh: match.speedKmh };
        history.samples.push(sample);
        const cutoff = time - SPEED_WINDOW_MS;
        while (history.samples.length > 2 && history.samples[1].time <= cutoff) history.samples.shift();
        history.matchStatus = "matched";
        histories.set(historyKey, history);
      }
    }
    const current = history.samples[history.samples.length - 1];
    const ageMinutes = Math.max(0, (Date.now() - freshnessTime) / 60000);
    const remainingM = Math.max(0, route.total - current.progress);
    const remainingAscentM = ascentBetween(route, current.progress, route.total);
    const cutoff = current.time - SPEED_WINDOW_MS;
    let weightedSpeed = 0;
    let observedMs = 0;
    let invalidClimbInterval = false;
    for (let i = 1; i < history.samples.length; i++) {
      const before = history.samples[i - 1], after = history.samples[i];
      const climbM = ascentBetween(route, before.progress, after.progress);
      const elapsedHours = (after.time - before.time - climbM / 10 * 60000) / 3600000;
      if (elapsedHours <= 0) {
        if (climbM > 0) invalidClimbInterval = true;
        continue;
      }
      const speed = Math.abs(after.progress - before.progress) / 1000 / elapsedHours;
      if (speed <= MAX_SPEED_KMH) {
        const duration = Math.max(0, after.time - Math.max(before.time, cutoff));
        weightedSpeed += speed * duration;
        observedMs += duration;
      } else if (climbM > 0) invalidClimbInterval = true;
    }
    const fallbackSpeed = Number(device.etaFallbackSpeedKmh) || DEFAULT_SPEED_KMH;
    const speedKmh = (weightedSpeed + fallbackSpeed * (SPEED_WINDOW_MS - observedMs)) / SPEED_WINDOW_MS;
    if (ageMinutes > (etaSettings.staleMinutes || 30)) {
      return { status: "unavailable", reason: "stale", route, direction: device.etaDirection || "forward" };
    }
    if (speedKmh <= 0 && remainingM > 0) return { status: "unavailable", reason: "stationary", route, direction };
    const now = new Date();
    const etaMinutes = (remainingM > 0 ? remainingM / 1000 / speedKmh * 60 : 0) + remainingAscentM / 10;
    const timezone = destinationTimeZone(route.coordinates[route.coordinates.length - 1][1], route.coordinates[route.coordinates.length - 1][0]);
    const baseArrival = Date.now() + etaMinutes * 60000;
    const lunchMinutes = lunchAdjustment(now, new Date(baseArrival), timezone, etaSettings);
    const arrival = new Date(baseArrival + lunchMinutes * 60000);
    const nextWaypointIndex = Math.min(route.coordinates.length - 1, current.legIndex + 1);
    const info = {
      status: "available", route, direction: device.etaDirection || "forward",
      legIndex: current.legIndex, nextWaypointIndex, remainingKm: remainingM / 1000,
      speedKmh, speedSource: observedMs === 0 ? "fallback" : observedMs < SPEED_WINDOW_MS ? "blended" : "measured", remainingAscentM,
      ageMinutes, lowConfidence: lowConfidence || invalidClimbInterval,
      confidenceReason: [
        lowConfidence ? "Recent position did not match the route" : "",
        invalidClimbInterval ? "A climb-adjusted speed interval was unusable" : ""
      ].filter(Boolean).join("; "),
      duration: formatDuration(etaMinutes + lunchMinutes),
      arrival: timezone ? new Intl.DateTimeFormat("en-GB", {
        timeZone: timezone, dateStyle: "medium", timeStyle: "short"
      }).format(arrival) : "Local arrival time unavailable",
      arrivalTime: timezone ? new Intl.DateTimeFormat("en-GB", {
        timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23"
      }).format(arrival) : "Local time unavailable",
      lunchIncluded: lunchMinutes > 0, timezone
    };
    history.lastInfo = info;
    return info;
  }

  function headlineHtml(info) {
    if (!info || info.status !== "available") return "";
    return `<div class="eta-headline"><strong>ETA</strong> ${MaynardUtils.escapeHtml(info.arrivalTime)} · ${MaynardUtils.escapeHtml(info.duration)}</div>`;
  }

  function popupHtml(info) {
    if (!info || info.status === "disabled") return "";
    if (info.status === "unassigned") return '<section class="eta-popup"><strong>ETA</strong><div>No route assigned</div></section>';
    if (info.status !== "available") return `<section class="eta-popup"><strong>ETA</strong><div>ETA unavailable${info.reason === "elevation" ? ": route elevation data unavailable" : info.reason === "stationary" ? ": no movement in the last two hours" : ""}</div></section>`;
    return `<section class="eta-popup"><strong>ETA</strong>` +
      `<div>${info.duration} · ${info.arrival}</div>` +
      `<div>Route: ${MaynardUtils.escapeHtml(info.route.label)} (${info.direction === "reverse" ? "back to front" : "front to back"})</div>` +
      `<div>Leg ${info.legIndex + 1} of ${info.route.coordinates.length - 1}</div>` +
      `<div>Distance remaining: ${info.remainingKm.toFixed(1)} km</div>` +
      `<div>Remaining ascent: ${Math.round(info.remainingAscentM)} m</div>` +
      `<div>Estimated speed: ${info.speedKmh.toFixed(1)} km/h (${info.speedSource})</div>` +
      `<div>Position age: ${Math.round(info.ageMinutes)} min${info.lunchIncluded ? " · planned lunch included" : " · planned lunch not included"}</div>` +
      (info.lowConfidence ? `<div class="eta-low-confidence">${MaynardUtils.escapeHtml(info.confidenceReason)}</div>` : "") +
      `<div class="eta-waypoint-controls"><button type="button" data-eta-waypoint="${Math.max(0, info.nextWaypointIndex - 1)}" aria-label="Previous waypoint">Previous</button>` +
      `<span data-eta-waypoint-label>Waypoint ${info.nextWaypointIndex + 1} of ${info.route.coordinates.length}</span>` +
      `<button type="button" data-eta-waypoint="${Math.min(info.route.coordinates.length - 1, info.nextWaypointIndex + 1)}" aria-label="Next waypoint">Next</button></div></section>`;
  }

  function popupOpened(team, info, popup) {
    if (!info || info.status !== "available") return;
    highlightInfo(team, info);
    const element = popup && popup.getElement();
    if (!element) return;
    element.querySelectorAll("[data-eta-waypoint]").forEach((button) => {
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const index = Number(button.dataset.etaWaypoint);
        info.selectedWaypointIndex = index;
        const previous = element.querySelector(".eta-waypoint-controls button:first-child");
        const next = element.querySelector(".eta-waypoint-controls button:last-child");
        previous.dataset.etaWaypoint = String(Math.max(0, index - 1));
        next.dataset.etaWaypoint = String(Math.min(info.route.coordinates.length - 1, index + 1));
        element.querySelector("[data-eta-waypoint-label]").textContent =
          `Waypoint ${index + 1} of ${info.route.coordinates.length}`;
        highlightInfo(team, info, index);
      });
    });
  }

  function popupClosed(team) {
    if (activeTeam === team) clearHighlights();
  }

  function getRouteDefinitions() {
    return [...routes.values()];
  }

  function reattach(mapInstance) {
    clearHighlights();
    map = mapInstance;
  }

  global.MaynardEta = { discoverRoutes, init, reattach, getInfo, headlineHtml, popupHtml, popupOpened, popupClosed, getRouteDefinitions };
})(window);
