# Maynard Tracker v5

A lightweight, static tracker map designed to run on GitHub Pages with a
Cloudflare Worker for server-side services.

## Handover

### Addresses, hosting and key documents

| Item | Location or responsibility |
|---|---|
| Live map | [GitHub Pages map](https://maynardmaps.github.io/maynard_tracker_v5/); [configuration](https://maynardmaps.github.io/maynard_tracker_v5/config.html) and [test tool](https://maynardmaps.github.io/maynard_tracker_v5/test.html). |
| Website and source | [GitHub repository](https://github.com/maynardmaps/maynard_tracker_v5), published by GitHub Pages from the `main` branch, repository root. |
| Server-side relay | Cloudflare Workers: `maynard-garmin-relay`, at [the configured Worker URL](https://maynard-garmin-relay.maynardmaps.workers.dev). Its `RATE_LIMIT` KV binding holds application state, including tracker events and ETA failure reports. |
| Requirements and operation | [Requirements](requirements.txt); [configuration](#configuration-page), [Garmin messaging](#garmin-direct-api-operating-modes-and-messaging), [ETA](#optional-tracker-eta), and [Gmail import](#importing-route-cards-from-gmail) sections below. |
| Deployment and settings | [Worker deployment](#cloudflare-worker-relay-garmin-feed--met-office-weather), [Worker configuration](worker/wrangler.toml), [Worker code](worker/relay.js), [site relay URL](js/app-config.js), and [shared settings](settings.json). Routes and overlays are in [routes](routes/) and [data](data/). |

### Accounts and credentials

Obtain account access and credential values through the organisation's approved secure
handover process, not this repository. No passwords, keys or tokens are listed here.
The map is public; configuration and the test tool require the configuration passphrase.
The service-account login credentials below are not necessarily the same as the
API credentials stored in the Worker.

| Account or credential | Purpose and Worker binding |
|---|---|
| GitHub account | Access to the repository, GitHub Pages settings and deployments. A fine-grained repository token with **Contents: read and write** is stored as the Worker secret `GITHUB_TOKEN` for settings, route management and Gmail imports. |
| Cloudflare account | Access to the Worker, its deployments, secrets and KV namespace. Wrangler must be authenticated to this account; the account login itself is not a Worker binding. |
| Configuration passphrase | Unlocks protected configuration, test and diagnostic operations. Worker secret: `CONFIG_PASSPHRASE`. |
| Garmin Portal Connect account | Configure the MapShare feed and IPC Outbound delivery. The outbound authorisation token must match Worker secret `IPC_OUTBOUND_TOKEN` in both Normal and Test modes. |
| Garmin IPC Inbound credentials | Username and password for sending messages and tracking commands: Worker secrets `IPC_INBOUND_USER` and `IPC_INBOUND_PASSWORD`. The sender email is the separate `IPC_SENDER` binding, required for text messages. |
| OS Data Hub account and Maps API key | OS map tiles; Worker secret `OS_API_KEY`. |
| Met Office Weather DataHub account and API key | Precipitation overlay; Worker secret `METOFFICE_API_KEY`. The associated non-secret order ID is `MET_ORDER_ID` in `worker/wrangler.toml`. |
| Google Cloud project and Gmail account | Optional route-card import: Gmail read-only OAuth client ID, client secret and refresh token are Worker secrets `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET` and `GMAIL_REFRESH_TOKEN`. `GMAIL_ALLOWED_SENDERS` is the separately configured sender allowlist, stored as a Worker secret. |

Environment Agency river levels and the other public map layers do not require a Worker
API credential. Optional integrations need their credentials only when used.

### Changing credentials or service configuration

1. Sign in to the relevant service and create or update the credential there. Use a
   private password manager or secure handover channel for the value; never commit it,
   place it in a command argument, or put it in `wrangler.toml`. Changes to a GitHub
   or Cloudflare account login do not themselves require changing a Worker secret;
   replace the corresponding API token separately if it has also changed.
2. To replace a **Worker secret**, open PowerShell in this repository, sign in to the
   owning Cloudflare account if necessary, and run the command for the binding being
   changed. For example, to change the configuration passphrase:

   ```powershell
   cd worker
   wrangler.cmd login
   wrangler.cmd secret put CONFIG_PASSPHRASE
   ```

   Enter the new value at the interactive prompt. Use the same command with each
   applicable secret name from the table. `wrangler.cmd secret put` creates and
   deploys a new Worker version immediately, so coordinate rotations that involve
   multiple services or secrets. Alternatively, in the Cloudflare dashboard select
   **Workers & Pages**, the Worker, **Settings**, then **Variables and Secrets**;
   update the secret and deploy the change. See [Cloudflare's secret instructions](https://developers.cloudflare.com/workers/configuration/secrets/).
3. If Garmin's outbound token changes, update it in both Portal Connect and
   `IPC_OUTBOUND_TOKEN` together. If the inbound username or password changes, update
   the corresponding `IPC_INBOUND_*` secret; update `IPC_SENDER` too if the sender
   address changes. Check whether `IPC_SENDER` is currently a secret or variable in
   Cloudflare and update its existing binding type; do not put a private address in
   the repository. Follow Cloudflare's guidance before changing binding types.
4. For a replacement GitHub token, grant access to this repository with Contents read
   and write, then update `GITHUB_TOKEN`. For Gmail OAuth changes, use the
   [Gmail setup procedure](#importing-route-cards-from-gmail) to obtain the new
   client credentials or refresh token and update the corresponding Worker secrets.
   Update `GMAIL_ALLOWED_SENDERS` when authorised senders change.
5. If the Met Office **order ID** changes, update the non-secret `MET_ORDER_ID` in
   `worker/wrangler.toml` and run `wrangler.cmd deploy` from `worker`. If the Garmin
   MapShare feed changes, update `GARMIN_FEED` in `worker/relay.js` and redeploy.
   If the site or Worker URL changes, review `garminRelayUrl` in `js/app-config.js`,
   `ALLOWED_ORIGIN` in `worker/relay.js`, and the Garmin outbound URL. Deploy the
   relevant site and Worker changes.
6. Verify the affected feature: unlock configuration for a passphrase change, load
   the map layers for API-key changes, check Garmin delivery/diagnostics for outbound
   changes, and check Worker logs for Gmail imports. Avoid sending real Garmin messages
   or tracking commands merely to test without approval. Revoke superseded credentials
   after the replacement is working.

Pushing the repository updates GitHub Pages but **does not deploy the Worker**.
See [Worker deployment](#cloudflare-worker-relay-garmin-feed--met-office-weather)
for the separate deploy command and dependencies.

## Features

- An interactive Leaflet map (pan/zoom/geolocation/scale bar) with a choice
  of base layers: OpenStreetMap, Esri World Imagery (satellite), and Ordnance
  Survey Leisure (via the OS Maps API), plus the North Moor TT27 map.
  The map page requests that mobile browsers keep page zoom fixed so pinch
  gestures zoom the map instead; browsers or accessibility settings may override
  this. Configuration and test pages retain normal browser zoom.
- GPX/KML routes, loaded from subfolders under `routes/`, auto-coloured and
  individually toggleable; route-point labels can be toggled per route, and
  route points are not interactive.
- Live team positions and messages from two sources used together: Garmin IPC Outbound pushes (received by the Worker) and the MapShare KML feed. Position reports are compared by position timestamp; messages by message timestamp (not the timestamp of a later KML position update). Garmin popup headers and tracker information show a rounded relative age, with reports under one minute labeled "less than a minute ago". Position and message are separate markers; a message marker stays where the message was received (envelope, or a red pulsing SOS badge).
- Preset 3 message markers have a thick red band; preset 2 and free-text messages have an amber band. A bottom-of-map warning identifies teams with a preset 2, preset 3, free-text or SOS message in the last hour, or an active SOS. Explicitly typed free text triggers the warning even if it reads "All ok". SOS cancellation does not itself start an alert; an earlier SOS still counts for its first hour. An active SOS remains visible until a newer inactive state is received, including during feed failures.
- Garmin position and message popups keep the team name, relative age, location, emergency state, and a clearly labeled “Nav to” link with a navigation-arrow icon visible. Message popups also show the message text without expanding; a dropdown shows the remaining details, including coordinates to five decimal places.
- Garmin and river-level map icons older than the configurable 12-hour default are hidden, while configuration-page history remains available. In Test mode, the test tool can temporarily override the age filter to inspect older feed data.
- Optional tracker ETA is isolated in `js/eta.js`, disabled by default, and configured per tracker (route, direction and fallback speed). It matches positions to route geometry, estimates progress and speed from timestamped fixes, and marks a single invalid fix as low confidence before withholding ETA after repeated unusable matches. Lunch time/duration are configurable; offline local-arrival formatting is currently supported for UK routes.
- A Met Office precipitation radar/forecast overlay.
- A static "birds and rivers" KML overlay (points and polygons) loaded once
  from every KML file in the version-controlled `data/` folder.
- Environment Agency river level markers (arrows showing rising, falling or
  steady) for a configurable area of England, with the Dartmoor area as the default.
  Their popups adapt to narrow mobile screens to keep labels and values legible.
- A right-click / long-press menu giving the clicked coordinates, an OS grid
  reference (inside Great Britain), terrain elevation where available, and a link
  to open the spot in a maps app. Elevation works independently of ETA.
- Latitude/longitude readouts use five decimal places (about 1.1 m latitude
  spacing); navigation, stored positions and raw diagnostic events retain their original precision.
- A nearby-item chooser for crowded taps: when multiple team, message, shared-position, river,
  or birds-and-rivers markers are close together, choose the intended feature
  from a list; team, message, shared-position, and river icons have larger invisible tap
  targets for mobile.
- When **Show my location** is enabled, the button below the zoom controls centres the map on
  the latest GPS fix without changing zoom; it is disabled until a location is available.
- The location dot has a direction arrow when an absolute device compass is available, adjusted
  for screen rotation. If no compass reading is available, a GPS course is used when provided;
  otherwise the arrow is hidden. Compass access may require permission and can be approximate.
- On mobile, the map menu and map controls occupy separate spaces; map controls
  are hidden while the menu is open.
- Optional scheduled Gmail route-card import: authorized sender emails with
  Word attachments are validated, converted to KML, and added to a dated route
  folder for ETA use.
- A password-gated `config.html` page for editing defaults (start point,
  route colours, map sources, GitHub link) which are saved to
  `settings.json` and committed straight back to the repo via the GitHub
  Contents API, so every visitor picks up new defaults on next load.

The site is static files with no build step. A small Cloudflare Worker
(`worker/relay.js`) holds all secrets and does the server-side work: relaying
the Garmin KML and Met Office data, receiving Garmin IPC Outbound pushes,
sending Garmin IPC Inbound commands (messages, tracking start/stop), and
committing config changes to GitHub.

## Quick start (local)

No build tools are required. Just serve the folder over HTTP (file:// won't
work because of `fetch`/CORS restrictions):

```powershell
python -m http.server 8080
```

Then open `http://localhost:8080/index.html`.

## Secrets and keys

See the [handover credential inventory and rotation steps](#accounts-and-credentials).

## Deploying to GitHub Pages

1. Push this repository to GitHub (`maynardmaps/maynard_tracker_v5`).
2. In the repo settings, enable **GitHub Pages** for `main`, root folder.
3. Deploy the Worker (see below) and set `ALLOWED_ORIGIN` in `worker/relay.js`
   to the Pages origin (`https://maynardmaps.github.io`). Local testing from
   `http://localhost:8080` is then blocked by CORS; temporarily set it to
   `"*"` (or your localhost origin) and redeploy if you need to test.
## Adding/updating routes

Routes live under `routes/<folder>/<file>.gpx|.kml`. On every page load the
site asks the Worker (`GET /routes`, cached 60s) for a live listing of that
folder from GitHub, so new folders/files appear in the dropdown automatically.
`routes/manifest.json` is only an offline fallback used if the Worker is
unreachable; update it by hand if you want the fallback to stay current:

```json
{
  "folders": [
    { "name": "TT1", "files": ["sample-route-a.gpx", "sample-route-b.gpx"] },
    { "name": "TT2", "files": ["sample-route.kml"] }
  ]
}
```

Colours come from two generic 8-colour palettes set on the config page (one for routes, one for Garmin markers). The Nth route/marker in alphanumerical order takes colour N;
the palette repeats when there are more than 8.

## Importing route cards from Gmail

The Worker polls the inbox every five minutes for DOCX attachments from the
configured sender allowlist. It uses Gmail's read-only API scope and does not
mark messages read, change labels, or send email. Matching messages are limited
to the inbox and the most recent 30 days.

Each route card must include a `Route Card: <name>` title, a
`Summary @ <speed>kph` subtitle, and a waypoint table with `Leg`,
`Name / Position / Elevation`, `Bearing`, and `Distance` columns. Numbered
waypoints are converted from OS grid references to WGS84 and exported with
their names and elevations. Cards are rejected and logged to the Worker if
waypoint numbers are missing or duplicated, the bearing differs by more than 10
degrees, or the straight-line leg distance exceeds the listed distance by more
than 25 metres. Rejected attachments are not imported.

Successful cards are saved as `routes/YYYY-MM-DD/<route name>.kml`, with the
date determined in the `Europe/London` time zone. The date folder becomes the
default route folder. The card's speed is included as route metadata: it is
used to update fallback speeds for trackers already assigned to that route and
pre-fills the fallback-speed field when assigning a tracker to it later.
Duplicate route filenames in a daily folder are not overwritten. The importer
checks at most 10 messages and imports at most two valid cards per poll to stay
within Worker request limits; remaining work continues on later polls.

Setup (one time):

1. In Google Cloud Console, create a project, enable the Gmail API, configure
   the OAuth consent screen, and add the Gmail read-only scope
   `https://www.googleapis.com/auth/gmail.readonly`. Create an OAuth client ID
   of type **Desktop app** and download its JSON configuration.
2. Save that file locally as `tools/gmail-oauth-client.json` (it is ignored by
   git), then from the repository root run:

   ```powershell
   node tools/gmail-oauth-setup.mjs tools/gmail-oauth-client.json
   ```

   Open the printed Google authorization URL, sign in to the Gmail account to
   poll, and approve read-only access. The helper uses a temporary localhost
   callback and prints the resulting client ID, client secret, and refresh
   token. Keep those values private.
3. From `worker/`, enter each value at Wrangler's interactive prompt:

   ```powershell
   wrangler.cmd secret put GMAIL_CLIENT_ID
   wrangler.cmd secret put GMAIL_CLIENT_SECRET
   wrangler.cmd secret put GMAIL_REFRESH_TOKEN
   wrangler.cmd secret put GMAIL_ALLOWED_SENDERS
   wrangler.cmd deploy
   ```

   `GMAIL_ALLOWED_SENDERS` is a comma- or whitespace-separated list of exact
   sender email addresses. Never put OAuth values in a command argument or
   commit the downloaded client JSON. The Worker logs import/rejection results;
   use `wrangler.cmd tail` from `worker/` to inspect them. Google OAuth apps
   left in Testing mode can issue refresh tokens that expire after seven days;
   follow Google's publishing and verification requirements for ongoing use.

## Birds and rivers overlay

Every `.kml` file in the `data/` folder is loaded (the Worker lists the folder, like routes) and
shown together as one togglable "Birds and rivers" overlay, off by default. Files can contain
`Point` (e.g. bird sightings) and `Polygon` (e.g. rivers, wetlands) placemarks. They are loaded once
per page load (not polled) by `js/birds-rivers.js`. Points and polygons get a fixed style, and clicking
a feature shows its name and description. The shipped `birdsrivers.kml` is placeholder sample data.

## River levels overlay

`js/river-levels.js` shows Environment Agency river level stations (free open data, no key) as small
arrows: up for rising, down for falling, right for steady, coloured by how the level compares to the
station's typical range. It is separate from the birds and rivers overlay, off by default, and refreshes
every 15 minutes. The area is a box set on the config page (default: around Dartmoor; "Whole of England"
is available).

## Optional tracker ETA

Tracker ETA is disabled by default and isolated in `js/eta.js`. When enabled, assign a route, direction, and fallback speed to each tracker in **Expedition setup**. Imported route-card speeds appear as route defaults and prefill the fallback-speed field; existing assignments are updated when a card is imported. The **ETA management** section contains the feature toggle, stale-position threshold, and planned lunch time and duration. The compact team-position popup shows the destination-local time of day and time remaining, without a date; expanded details include the full arrival date and time. ETA uses cumulative route distance and time-stamped positions, averaging valid interval speeds over the latest two hours, weighted by interval duration. The configured fallback speed fills the part of that window without valid intervals, including at the start of the day or after a page reload. Stops count as zero speed, so short breaks have a gradual effect; if the full window shows no movement, ETA is unavailable unless the destination has been reached. A single off-route/ambiguous fix preserves the last estimate with a low-confidence warning, while repeated unusable matches or stale data make ETA unavailable. History is kept in the current page session. The test tool offers 10-minute sparse-ping simulation with an accelerated clock, as well as a faster 10-second demonstration. Simulated observation timestamps are separate from current receipt timestamps so test reports remain fresh while ETA speed calculations use the simulated travel interval. Destination-local arrival formatting is available for UK routes; a duration can only be calculated where route terrain data is available.

ETA samples terrain along the actual route at intervals no greater than 30 m. It subtracts one
minute per 10 m of ascent from each observed interval before estimating level-ground speed,
then adds one minute per 10 m of remaining ascent to the predicted travel time. Descents do not
add time. A non-positive or implausible adjusted interval is discarded with a low-confidence
warning; other usable intervals or the configured fallback speed are used. The expanded popup
shows remaining ascent. Missing terrain anywhere on the assigned route makes ETA unavailable
rather than silently omitting the climb allowance.

ETA failures (not successful calculations) are sent to the Worker and retained for 30 days.
The passphrase-protected **ETA failure log** in configuration shows entries newest first,
including the team, route and reason when available. For a missing terrain sample it records
the route sample coordinates, not the tracker position; terrain image loading errors include
the browser's error message. Repeated identical failures for a team are reported at most once
per 10 minutes per page, and a new failure after recovery is reported immediately. If upload
fails, up to 200 pending reports are kept in that browser and retried while the map is open
and on its next visit. The map shows a warning if the log cannot be uploaded or saved. Pending
reports cannot be shared until the device reconnects, and may be lost if browser storage is
cleared; pending reports older than 30 days are discarded. The Worker must be deployed with
these changes before shared logging is available. The map submits reports without a passphrase,
so shared entries are untrusted; only viewing the log requires the configuration passphrase.
The Worker applies a best-effort per-IP submission limit, and KV entries can take time to appear.

The bundled `data/dartmoor-terrain-30m.png` is derived from the [Environment Agency 2022
LiDAR Composite Digital Terrain Model](https://www.data.gov.uk/dataset/01b3ee39-da3f-47b6-83da-dc98e73a461f/lidar-composite-digital-terrain-model-dtm-1m)
(© Environment Agency copyright and/or database right 2022, [Open Government Licence](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/)). Its 1 m
terrain heights were resampled to a 30 m British National Grid, covering eastings 225000–295200 m
and northings 35000–105200 m. The PNG stores height to 0.1 m in its red/green bytes (unsigned
big-endian value, minus 10000 and divided by 10); 65535 denotes missing data. Terrain heights,
route sampling and GPS matching are estimates, not a guarantee of actual ascent or arrival time.
The source was accessed on 17 November 2026 via its [WCS](https://environment.data.gov.uk/spatialdata/lidar-composite-digital-terrain-model-dtm-1m/wcs?service=WCS&request=GetCapabilities&version=2.0.1);
the grid was retrieved as 36 adjacent 11.7 km squares at 390 × 390 pixels with linear interpolation.

To remove ETA if it proves unsuitable, remove the `js/eta.js` script includes from `index.html` and `config.html`, remove its map hooks from `js/map-page.js` and `js/kml-markers.js`, remove ETA controls/fields from `config.html` and `js/config-page.js`, and remove the `eta` and per-device ETA fields from `settings.json` and the Worker settings allowlist/validation in `worker/relay.js`. Also remove `js/eta-failure-log.js`, its script include and map hooks, the configuration log viewer and `js/github-save.js` helper, the Worker failure-log endpoints and `worker/eta-failures.test.js`. Remove `tools/test_eta.js` and the ETA-specific test controls from `test.html` and `js/test-page.js`. Keep `js/eta-terrain.js`, the terrain image and `tools/test_eta_terrain.js` for dropped-pin elevation. Garmin data ingestion, route rendering and messaging do not depend on the ETA module.

## Position Share

Website visitors can share their GPS location in real time using the map's **Position Share** menu option.
Position sharing is GPS-only (off if GPS is unavailable) and is individually configurable per visit.

**Using the feature:** Enter a short identifier (up to 4 characters, e.g. "A1", "Sue", "123") in **Share my position**
and press **Start sharing**. The control shows the sharing name, GPS/upload status and time since the last successful
share; press **Stop sharing** to stop. GPS and upload errors are shown in the control. Your display name persists in browser
storage and is prefilled when you return, but sharing does not start until you press the button. When enabled, your position is sent to the Worker immediately and then at a configurable
interval (default 5 minutes; range 1–60 minutes). Between updates, if "Show my location" is disabled, GPS is not actively
polled to preserve battery. Position sharing automatically stops after a configurable session duration (default 8 hours; range 1–24 hours).
You can manually disable sharing at any time; no further positions are sent, and your last shared position remains visible until it expires.
The browser stores a random sharing ID and reuses it across reports, reloads and restarts, so new reports replace the
previous position. Names are labels, not identifiers: matching names from different browsers are not merged. Browser
storage and secure random numbers are required; clearing site storage creates a new ID, and older pins remain until
they expire. Reports are serialized within a page; avoid sharing simultaneously from multiple tabs in the same browser.

**Map display:** Shared positions appear for every map visitor, whether or not they share their own position, as compact
circular markers centred on the reported coordinates, with the 4-letter name label and a popup above the marker. Garmin
team positions use more prominent diamonds. If markers are close together, tapping a shared position or another nearby
marker opens the nearby-item chooser; selecting an item opens its popup. The map fetches positions every 10 seconds
(same as Garmin positions) and updates their markers. Up to 24 concurrent sharers are supported.
The popup shows an OS grid reference where available, or latitude and longitude otherwise, and the device-reported
horizontal accuracy in metres (rounded up). Older positions without accuracy show it as unavailable. A **Nav to** button
opens the reported location in a maps app, as for Garmin markers.

**Configuration:** The **Position Share** section (config page, collapsed by default) has three settings:
- **Persistence**: How long shared positions remain on the server after upload (default 20 minutes; range 10–120 minutes).
  Positions automatically expire and disappear from the map when they age out.
- **Update rate**: How often positions are sent to the Worker (default 5 minutes; range 1–60 minutes).
- **Auto-stop**: How long a sharing session lasts before automatic stop (default 8 hours; range 1–24 hours).

**Backend:** Position sharing uses two Worker endpoints (no authentication required for public sharing):
- `POST /positions/share`: Accept a position update (latitude, longitude, timestamp, display name, optional session ID, horizontal accuracy in metres and elevation). Reports with the same session ID replace the stored position.
- `GET /positions`: Retrieve all active positions from KV.

Positions are stored in the Worker's KV with a TTL matching the persistence timeout, so they automatically expire.
Successful position snapshots, including empty results, are cached for 90 seconds in the Cloudflare data centre
handling the request. Viewers there reuse the snapshot instead of each triggering a KV list. Uploads do not
invalidate it, so changes can take up to 90 seconds longer to appear, plus browser polling and KV propagation
delays. On a retrieval failure, the Worker returns an error rather than an empty snapshot; the map logs the
failure and keeps its last displayed markers until a successful refresh. The cache reduces list usage but does
not guarantee the daily quota: other data centres, concurrent misses, evictions and other KV operations also
consume it. Cloudflare's free-tier daily limits reset at midnight UTC.

## Configuration page

**Route management:** the config page lists the folders in `routes/` (scrollable) and lets you add/rename/delete folders and add/rename/delete GPX/KML files. Changes are committed to GitHub by the Worker (`POST /routes/manage`, passphrase-protected, needs the `GITHUB_TOKEN` secret). Empty folders are kept with a `.gitkeep`.

Visit `config.html` and enter the config passphrase. It is checked by the
Cloudflare Worker (stored there as the `CONFIG_PASSPHRASE` secret, never in
this repo), so it is real authorisation, not a client-side gate.

The configuration sections are ordered by workflow:

1. **Expedition setup:** default route folder (manual or **Auto**), each tracker's route assignment, direction and fallback speed, plus the map start point and zoom.
2. **Messaging & tracking:** recent messages and tracking status, send text messages, and force start/stop/query tracking (see below).
3. **Map defaults:** available/default base maps, overlay defaults, river-level area, and the map icon age limit. The age limit (1–720 hours, default 12) hides old Garmin and river-level map icons only; older records remain in Location history.
4. **Map appearance:** generic 8-colour palettes for routes and Garmin markers.
5. **Diagnostics & test mode:** diagnostics panel toggle and Normal/Test operating mode.
6. **ETA failure log:** view recent shared ETA failures and load older entries.
7. **Location history:** recent position reports and messages, including raw event details; this is retained independently of the map icon age limit.
8. **Route management:** add, rename, and delete route folders/files, and assign an optional expected date to each folder.
9. **Email route-card import:** enable or disable scheduled Gmail imports.
10. **Position share:** configure the position sharing limits and update interval.
11. **GitHub integration:** read-only owner, repository, and branch details.
12. **ETA management:** enable/disable ETA, stale-position threshold, and planned lunch time/duration. Per-tracker route assignments and fallback speeds are in Expedition setup.
13. **Device management:** add/edit/delete device names and 15-digit inReach IMEIs. These are kept separate from route assignments.

All sections are collapsible and initially closed. Use **Save settings** for folder dates and all other settings; folder
and file add/rename/delete operations are committed immediately. A folder's saved date follows a rename and is removed
when the folder is deleted.

With **Auto** enabled, the default-folder selector is disabled and previews the dated folder nearest today in UK time
(today or a future date). If all dated folders are in the past, the most recent date is used; ties use alphanumeric
folder order. If no existing folders have dates, the saved manual default is used. The map recalculates at UK midnight
and when the page becomes visible again. Visitors can still select a folder manually on the map; the automatic default
is reapplied on the next UK date change. Turning **Auto** off restores the saved manual choice.

Clicking **Save settings** saves to `localStorage` immediately and asks the
Worker to commit `settings.json` to GitHub. The GitHub token is a Worker
secret (`GITHUB_TOKEN`), so it never reaches the browser, and the Worker can
only write a validated `settings.json` in this repo. One-time setup:

```
cd worker
wrangler.cmd secret put GITHUB_TOKEN        # fine-grained PAT, this repo only, Contents: read/write
wrangler.cmd secret put CONFIG_PASSPHRASE   # the config page passphrase
wrangler.cmd deploy
```

## Garmin direct API, operating modes and messaging

**Outbound (receiving).** In Garmin Portal Connect set the Outbound URL to
`https://<your-worker>.workers.dev/ipc/outbound` (HTTP POST JSON, event schema V2+) with a static
authorisation token equal to the Worker secret `IPC_OUTBOUND_TOKEN` (Garmin sends this in the
`X-Outbound-Auth-Token` header). The Worker also accepts `Authorization` for compatible clients. The Worker stores the latest
position, last 3 messages (free text, puck 1-3, SOS, SOS cancel) with their location, emergency state and
tracking state per registered IMEI in KV. The map reads `/ipc/locations` every 10 seconds
(`garminPushPollIntervalMs`) and the MapShare KML every minute (`garminPollIntervalMs`); for each team the newest
timestamp wins, per position and per message. Full Garmin settings are in the Note in `requirements.txt`.
The Worker also retains the time of the latest qualifying message independently of the three-message
history, so subsequent "All ok" messages do not hide the warning. MapShare messages count only when
they have a message timestamp; a later position time is not treated as the message time. MapShare
does not always identify the message type: its exact "All ok" text is treated as preset 1, so an
untyped free-text message with identical text cannot be distinguished. Explicit Garmin push types
take precedence when available: a push explicitly marked as free text still alerts even when its
message is exactly "All ok".

**Modes** (config page, "Operating mode"). *Normal*: only authenticated Garmin traffic for registered
IMEIs is accepted. *Test*: unregistered IMEIs are also accepted, the test tool can inject false data, Inbound
commands are simulated (nothing is sent to Garmin or billed), and the map shows a red "TEST MODE" banner.
The token is required in both modes. Garmin Portal Connect's Outbound SOS Test is accepted in Test mode
for an unregistered fake IMEI; its test SOS at latitude 43, longitude -72 is exposed as an unregistered test
marker/message.

**Messaging tab** (config page, after unlocking). Shows each team's last 3 messages and tracking status, plus
an "Unregistered trackers" entry while Test mode data is present. Clear history, send text message, and force start / force stop / query tracking. Commands go through the
passphrase-protected `POST /ipc/command`, which calls Garmin IPC Inbound **V1**
(`https://eur-origin.explore.garmin.com:443/ipcinbound/V1`: `Messaging.svc/Message`, `Tracking.svc/Tracking`). Real
messages and tracking changes travel over Iridium and are billed to the device plan.

To check IPC Inbound authentication directly from a computer without involving the
Worker, run `python tools/test_garmin_inbound.py`. The script prompts for a 15-digit
IMEI, username, and hidden password, then issues only a read-only tracking-status
GET request to `https://eur-origin.explore.garmin.com:443/ipcinbound/V1/Tracking.svc/Tracking?IMEI=<IMEI>`
and prints Garmin's HTTP status and response. Credentials are not saved.

The Worker sends text messages to `POST /Messaging.svc/Message`. `IPC_SENDER` is
the sender email address. The request uses Garmin's `/Date(<Unix milliseconds>)/`
timestamp format, a string recipient IMEI, and the required `ReferencePoint`
fields used by the known-working Portal Connect example (`LocationType: "0"`,
altitude/speed/course `"1"`, coordinate `0,0`, and empty label). Tracking start
and stop use `POST /Tracking.svc/Tracking` with a numeric IMEI, boolean `Tracking`,
and interval in seconds; status uses `GET /Tracking.svc/Tracking?IMEI=<IMEI>`.

The unlocked config page's Messaging section also includes a passphrase-protected **command results log** (last 30
message/tracking commands), including the Garmin IPC Inbound endpoint, HTTP status, and bounded response body on failure.
This is the Worker-to-Garmin Inbound command log. It is separate from the test
tool's Garmin delivery log, which records Garmin-to-Worker **Outbound** deliveries.

The bottom of the unlocked config page also has **Location history**: up to five recent position reports or messages
per registered or unregistered tracker from Garmin IPC Outbound and MapShare KML, including source, event time,
reported coordinates, and raw event payload. KML reports are captured by the Worker when it relays the feed. It loads
when opened and can be refreshed on demand. The Garmin delivery log in the passphrase-protected test tool includes each request's
payload alongside its HTTP response; payloads are size-capped and marked when truncated, and auth header values are never logged.

**Test tool** (`test.html`, passphrase-protected, Test mode only for injection): inject any event type
with an age offset, a 20-step walk, route simulation (60 mph, configurable 10-minute ETA or 10-second demonstration reports, messages at turns, SOS at the
end), clear stored positions to test KML fallback, a messaging and tracking panel with failure simulation and
command log, and the Garmin delivery log (last 30 requests to `/ipc/outbound`).

## Cloudflare Worker relay (Garmin feed + Met Office weather)

Garmin's feed and the Met Office API send no CORS headers, and the Met Office
API needs an `apikey` header that free public proxies don't forward, so
browsers can't call either directly.
[worker/relay.js](worker/relay.js) is a tiny Cloudflare Worker with two
fixed-purpose routes (it is not an open proxy; the Garmin IPC and settings routes are described above):

- `/` - the one hard-coded Garmin feed, with CORS headers added.
- `/weather/latest[/<fileId>/data]` - the Met Office Map Images API for the one order pinned in `MET_ORDER_ID`,
  with the API key added server-side from a Worker secret, so the key never
  needs to be shipped to the browser.


Deploy (free tier, no card needed; on Windows PowerShell use `wrangler.cmd`
if scripts are blocked):

1. `npm install -g wrangler` then `wrangler login`
2. `cd worker`, then store the Met Office key: `wrangler secret put METOFFICE_API_KEY`
3. `wrangler deploy`
4. Copy the printed `https://maynard-garmin-relay.<you>.workers.dev` URL into
   `garminRelayUrl` in `js/app-config.js` (used for both routes), commit and push.

For an existing deployment, pushing to GitHub updates the static site but does **not** deploy
the Worker. From the repository root, run `cd worker` then `wrangler.cmd deploy`, logged in to
the Cloudflare account that owns the Worker. If this checkout lacks the Worker dependencies, run
`npm ci` in `worker` first. Existing Worker secrets and the relay URL do not need to be recreated
for an ordinary redeployment. The latest ETA failure logging and message-alert changes require
both the updated site and Worker.

Also set the Met Office order id in `MET_ORDER_ID` in `worker/wrangler.toml`.
Weather responses are cached in the Worker for 5 minutes.

The site depends on the relay for the Garmin feed; there are no third-party proxy fallbacks. If the Garmin share ID changes, update `GARMIN_FEED` in the worker.

Security notes: the Worker only allows CORS from the GitHub Pages origin, requires that Referer for OS tiles, validates every field of a saved `settings.json`, and requires the outbound token for all Garmin pushes, rate-limits wrong passphrases durably using the `RATE_LIMIT` KV namespace (5 failures per IP or 30 overall in 15 minutes locks out for 15 minutes). CDN scripts carry Subresource Integrity hashes; regenerate them if you change a library version.

## Known limitations / operational notes

- **Single point of dependency.** The Garmin feed, Met Office weather and OS tiles all go through the Cloudflare Worker. If it is down or over its free quota, those layers stop updating.
- **OS Leisure zoom range.** The OS Maps API `Leisure_27700` layer only
  serves zoom levels 0-9 (confirmed empirically - zoom 10+ returns HTTP
  400). The map correctly disables further zoom-in at that point; this is
  expected, not a bug.
- **OS Leisure CRS switching.** `Leisure_27700` is published in British
  National Grid (EPSG:27700), incompatible with the Web Mercator
  (EPSG:3857) used by OSM/Esri. Selecting it destroys and recreates the
  Leaflet map with the matching CRS (preserving view/center), and all
  overlays re-attach automatically. This is intentional and was tested
  working end-to-end, including with routes correctly reprojected.
- **Met Office overlay bounding box.** The Map Images API doesn't expose
  per-image geographic bounds, so `metOfficeUkBounds` in
  `js/app-config.js` is a best-effort UK bounding box calibrated against the
  image's aspect ratio. If the radar/forecast overlay looks offset from the
  base map, adjust those four values.
- **"Save to GitHub" needs the Worker's `GITHUB_TOKEN` secret.** Without it,
  Save succeeds locally (`localStorage`) but reports that GitHub was not
  updated, so other visitors won't see the change.

## Project structure

```
index.html              Map page
config.html             Passphrase-gated configuration page (incl. Messaging)
test.html               Passphrase-gated test tool
css/styles.css          Shared responsive styles
js/
  app-config.js          Non-secret config (relay URL, poll intervals, GitHub defaults)
  utils.js               Shared helpers (fetch w/ timeout, colours)
  eta.js                 Optional route matching and tracker ETA calculations
  eta-failure-log.js     Persistent ETA failure reporting and offline retry
  eta-terrain.js         Dartmoor terrain lookup for ETA and dropped pins
  message-types.js       Shared Garmin/MapShare message classification
  settings-store.js       Loads/merges/saves settings.json + localStorage override
  github-save.js          Commits settings.json via GitHub Contents API
  map-core.js             Leaflet map lifecycle + CRS switching
  routes.js               GPX/KML route loading, colouring, toggling
  kml-markers.js           Team position/message markers: push + KML merge, polling
  messaging-panel.js       Messaging and tracking panel (config page and test tool)
  test-page.js             test.html bootstrap (injection, route simulation, logs)
  birds-rivers.js          Static birds-and-rivers KML (points + polygons) loading/rendering
  river-levels.js          Environment Agency river level arrows
  weather.js               Met Office precipitation overlay
  geolocation.js           "Show my location" toggle
  map-page.js              index.html bootstrap
  config-page.js           config.html bootstrap
routes/
  manifest.json           Hand-maintained list of route folders/files
  TT1/, TT2/              Sample route files
maps/
  north-moor-tt27/        North Moor TT27 WebP XYZ tiles (z/x/y.webp)
  north-moor-tt27-epsg4326.tif
  north-moor-tt27-web-xyz.zip
  20261014-north-moor-map-tt27-o.pdf
data/
  birdsrivers.kml    Static points+polygons overlay (sample placeholder - replace with real data)
  dartmoor-terrain-30m.png  Elevation data for ETA
worker/
  relay.js                Cloudflare Worker (Garmin, Gmail route imports, Met Office, OS tiles, settings/routes writer)
  gmail-route-card.js     DOCX route-card parser, validation, OS grid conversion and KML generator
  wrangler.toml           Worker deploy config
  gmail-route-card.test.js  Route-card parser tests
  gmail-import.test.js      Scheduled Gmail import integration test
  eta-failures.test.js      ETA failure logging tests
  message-alerts.test.js    Worker message-alert tests
tools/
  gmail-oauth-setup.mjs   Local read-only Gmail OAuth setup helper
  test_eta.js             ETA regression tests
  test_eta_terrain.js     Terrain decoding and interpolation tests
  test_map_location.js    Dropped-pin elevation tests
  test_message_popup.js   Message popup, icon and alert tests
  test_coordinates.js     Coordinate display and precision tests
settings.json            Committed shared defaults (editable via config.html)
```

The North Moor TT27 tiles are selectable as the **North Moor TT27** base map.
The map uses the local `maps/north-moor-tt27/{z}/{x}/{y}.webp` tile set, with
native detail through zoom 16; the GeoTIFF, tile archive, and source GeoPDF
are kept alongside it in `maps/`.
