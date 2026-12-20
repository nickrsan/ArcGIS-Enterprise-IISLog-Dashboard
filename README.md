# ArcGIS Enterprise IIS Log Traffic Viewer

An interactive traffic analysis and exploration dashboard for **IIS W3C Extended Format** daily logs (`logs/u_ex*.log`) from **ArcGIS Enterprise**.

Designed to analyze ~6.5 GB (105 days, ~15.9M+ requests) of log data in real time (<70 ms per filter change), the viewer compresses daily logs into integer-keyed dictionaries (`data/dictionaries.json`) and a compact columnar binary hourly aggregation cube (`data/cube.bin`) that runs inside an in-browser **Web Worker**, paired with an optional local Node.js API for on-demand raw W3C log inspection.

---

## Key Capabilities

- **ArcGIS Service & URI Rollup**:
  - Toggle between **Combine by Service** (`<Folder>/<Service> (<ServiceType>)`, rolling up service root info, sublayers, `/query`, `/export`, `/tile`, and dynamic `/arcgis/rest/directories/arcgisoutput/.../_ags_map*.png` image files) and **Raw URI Stems** (normalized URI stems).
- **User-Agent Classification & Grouping**:
  - Automatically classifies User-Agents into **Typical Browser**, **GIS Client** (`ArcGIS Pro`, `ArcMap`, `QGIS`, `GDAL`, `FME`), **Bots / Scripts** (`Trove/1.0`, `python-requests`, `DeedloreReports`, `curl`, missing `-`), and **Monitoring / Health Check** (`ELB-HealthChecker`, `UptimeRobot`).
  - Toggle between **Combined Groups** (with inline `▶` expansion per category) and **Uncombined Raw UAs**.
- **Dynamic Referer Subdomain Rollup**:
  - Instantly re-aggregate referer traffic at any domain depth:
    - **Depth 2** (base domain, e.g., `ca.gov`, `arcgis.com`)
    - **Depth 3** (1st subdomain, e.g., `conservation.ca.gov`, `waterboards.ca.gov`, `caloes.ca.gov`)
    - **Depth 4** (2nd subdomain, e.g., `maps.conservation.ca.gov`, `geotracker.waterboards.ca.gov`, `myhazards.caloes.ca.gov`)
    - **Full Host** or **Full URL**
  - Preserves `(Direct / None)` (`-`) and IP referers (e.g., `32.185.201.223`) without splitting IP octets as domain TLD labels.
- **Referer Tagging & CSV Export**:
  - Create color-coded tags persisted in browser `localStorage` (`iis_log_viewer_referer_tags_v1`).
  - **One-Click Inline Tagging**: Clicking any referer row in the Referers table to filter by it immediately reveals an inline **Apply Tag** bar directly beneath that row so you can assign or remove tags with a single click.
  - **Hierarchical Domain Matching**: Tagging a domain at Depth 3 (e.g., `conservation.ca.gov`) automatically highlights and matches child subdomains (`maps.conservation.ca.gov`) and full URLs when viewing deeper rollup levels.
  - **Filter by Tag & Export CSVs**: Click any tag pill in the Referers header to filter the entire dashboard to that tag's referers, or open the **🏷 Tags & Export** modal to inspect traffic metrics (`Requests`, `Share %`, `Total Bytes`, `Avg Latency`) and download single-tag or all-tags `.csv` files.
- **Time-Series & Histogram Charts**:
  - Interactive **Traffic Over Time** line/area chart (`Requests`, `Bandwidth`, `Avg Latency`) with click-and-drag horizontal brush zooming.
  - **Hour-of-Day (`00:00`–`23:00`)** histogram, **Day-of-Week (`Sun`–`Sat`)** distribution, and **HTTP Status Code** breakdown, all dynamically bucketed in your selected **Display Timezone**.
- **Display Timezone (`UTC` / `Browser` / `Custom`)**:
  - Switch seamlessly between **UTC**, your **Browser's local timezone**, or any **Custom IANA timezone** (`America/Los_Angeles`, `America/New_York`, `Europe/London`, `Asia/Tokyo`, etc.).
  - Automatically converts the Time Window inputs, Time-Series labels, Hour-of-Day and Day-of-Week histograms, and Raw W3C Log timestamps.
- **Shareable URL Hash Anchors (`🔗 Share Link`)**:
  - Every filter change, time window selection, timezone mode, rollup toggle, and search term is synchronized to the URL `#...` anchor.
  - Click **🔗 Share Link** in the filter bar to copy a deep link that opens directly to the same filtered data view.
- **IIS URL Rewrite Rule Builder Mode (`🛡️ Rule Builder`)**:
  - Toggle **🛡️ Rule Builder** in the top filter bar to reveal one-click **`✓ Allow`** and **`✕ Block`** action buttons on every row in the **URIs & ArcGIS Services**, **User-Agents**, and **Referers** tables (plus saved **Referer Tags**), while hiding Referer inline tagging controls so the UI stays clean and keeping the **Filter by Tag** bar active.
  - Organize multiple named **Rule Groups** (e.g., *"Allow Service X if Referer/Origin is Y, unless User-Agent is Z"*), choose whether allowed/blocked referers match **`Referer or Origin` (`{HTTP_REFERER}` + `{HTTP_ORIGIN}`)**, **`Referer Only`**, or **`Origin Only`**, automatically expand **Referer Tags** into canonical base URLs in the policy, preview live simulated traffic impact (`Would Block (403): X requests / Y MB`), and copy or download IIS `web.config` XML, Markdown policy summaries, or JSON backups.
- **Global Filters & Cross-Faceting**:
  - Filter by date/hour window, quick range presets (`All 105d`, `Last 30d`, `Last 7d`, `Sep`, `Oct`, `Nov`, `Dec`), HTTP status classes (`2xx`, `3xx`, `4xx`, `5xx`), **Exclude Health Checks**, or click any row in any table/chart to cross-filter the entire dashboard.
- **On-Demand Raw W3C Logs Inspector**:
  - Streams matching raw log lines (including full `cs-uri-query` parameters, `c-ip`, `sc-bytes`, and `time-taken`) from `logs/u_ex*.log` when running with the local Node server.

---

## Prerequisites

- **Node.js** (v18+ recommended) and **npm**
- Install dependencies (if not already installed):
  ```powershell
  npm install
  ```

---

## Step 1: Run the Preprocessing Pipeline

Before opening the viewer for the first time (or after adding new daily `u_exYYMMDD.log` files to `logs/`), run the preprocessing command:

```powershell
npm run preprocess
```

### What `npm run preprocess` does:
1. Compiles the TypeScript sources (`tsc`) into `dist/`.
2. Streams every `logs/u_ex*.log` file line-by-line using low-memory Node streams.
3. Normalizes dynamic ArcGIS output filenames (`_ags_map<uuid>.png` → `_ags_map*.png`) and tile paths (`/tile/<z>/<y>/<x>` → `/tile/*/*/*`), classifies User-Agents, and parses Referer host labels.
4. Writes per-day intermediate cache files to `data/cache/u_exYYMMDD.log.json` (keyed by file size and modification timestamp `mtimeMs`). Subsequent runs skip unchanged daily log files and complete in a few seconds.
5. Loads (or seeds on first run from `data/dictionaries.json`) the persistent build-cache ID registry (`data/cache/id-registry.json`, kept on the server build cache only and never sent to the browser) so that every `serviceId`, `uriId`, `uaId`, and `refererId` is permanently locked across all future updates — even when adding **older historical log files** (e.g., `u_ex260801.log` prior to `u_ex260901.log`).
6. Emits the global lookup tables and binary cube:
   - `data/dictionaries.json` — Hours, Services, Normalized URIs, User-Agents, Referers, Statuses, and dataset totals.
   - `data/cube.bin` — 36-byte-per-row columnar binary hourly tuple cube for zero-copy `TypedArray` loading in the browser.
7. Emits static browser scripts (`public/js/bundle.js` and `public/js/worker.js`) so the frontend can be opened with or without the Node server.

---

## Step 2: Open the Viewer in the Browser

You can run and open the application in **two ways**: **with the included Node server** (recommended, enables the Raw W3C Logs Inspector tab) or **without the Node server** (static web server or direct `file://` standalone mode).

### Option A: With the Local Node Server (Recommended)

Start the built-in zero-dependency Node HTTP server:

```powershell
npm start
```

*(Or run `npm run serve` to start immediately without recompiling TypeScript).*

Then open your browser to:
- **http://localhost:3000**

*(You can customize the port via the `PORT` environment variable, e.g. `$env:PORT=8080; npm start` in PowerShell).*

**Benefits of Option A**:
- Automatically runs `npm run preprocess` on startup if `data/cube.bin` does not exist yet.
- Serves `data/dictionaries.json` with HTTP gzip compression and `ETag` caching.
- Enables the **Raw W3C Logs Inspector** tab (`GET /api/raw-logs`), which scans the relevant daily `logs/u_ex*.log` files on demand to display full query strings (`cs-uri-query`), client IPs (`c-ip`), and per-request latency (`time-taken`).

---

### Option B: Without the Node Dev Server (Static / Standalone Mode)

Because all interactive cross-filtering, rollups, referer depth slicing, and chart aggregations run 100% client-side inside the browser's Web Worker, you do **not** need the Node server running to explore the cube after running `npm run preprocess`.

#### Method 1: Any Static Web Server (IIS, Nginx, Apache, Python, `npx serve`)
Host the project root directory (or copy `public/` and `data/` together) on any static HTTP server:

```powershell
# Example using Python's built-in static HTTP server from the project root:
python -m http.server 8080
```
Then open **http://localhost:8080/public/index.html** in your browser.
- The Web Worker automatically resolves `../data/dictionaries.json` and `../data/cube.bin` (or `./data/*` if `data/` is placed inside `public/data/`).

#### Method 2: Direct `file://` Opening in the Browser (Zero Web Server)
You can also open `public/index.html` directly from Windows Explorer or your terminal without running **any** HTTP server:

1. Ensure you have run `npm run preprocess` at least once so `data/dictionaries.json`, `data/cube.bin`, and `public/js/bundle.js` exist.
2. Open `public\index.html` directly in Chrome, Edge, or Firefox (e.g., `Start-Process .\public\index.html` in PowerShell or double-click `public\index.html` in File Explorer).
3. Because browsers block automatic `fetch()` requests over `file://` URLs for security, the top header bar will display a yellow button:
   > **Standalone Browser Mode (`file://`): [Select `dictionaries.json` & `cube.bin` from `data/`]**
4. Click that button, navigate to the `data/` folder, select **both** `dictionaries.json` and `cube.bin` together, and click **Open**.
5. The files are transferred directly into an inline Blob Web Worker in memory, unlocking all interactive charts, time brushing, ArcGIS service rollups, User-Agent grouping, and dynamic Referer subdomain depth slicing offline.
   *(Note: The **Raw W3C Logs Inspector** tab requires `npm start` since it streams unindexed query parameters from the 6.5 GB `logs/` folder on demand).*

---

## Running Tests

To run the automated unit, integration, and end-to-end test suite:

```powershell
npm test
```

---

## Further Documentation

- **[User Guide (`documentation/USER_GUIDE.md`)](documentation/USER_GUIDE.md)** — Detailed walkthrough of all interactive controls, charts, facet rollups, and raw log inspection.
- **[Developer Guide (`documentation/DEVELOPER_GUIDE.md`)](documentation/DEVELOPER_GUIDE.md)** — Architecture overview, binary cube memory layout (`data/cube.bin`), dictionary schemas, and REST API specification.
- **[Features Inventory (`FEATURES.md`)](FEATURES.md)** — Complete list of implemented features across backend and frontend modules.
