# Features Inventory (`FEATURES.md`)

This file tracks all implemented features in the ArcGIS Enterprise IIS Log Traffic Viewer. Before modifying the codebase, consult this list to ensure existing features are preserved.

## Backend Preprocessing & Classifiers
- **W3C Extended Log Streaming Preprocessor (`src/preprocess.ts`)**: Streams all daily `logs/u_ex*.log` files using Node streams, strips query parameters during cube aggregation, and builds integer-keyed dictionaries (`data/dictionaries.json`) and a 36-byte-per-row columnar binary hourly aggregation cube (`data/cube.bin`).
- **Incremental Daily Caching (`data/cache/u_ex*.log.json`)**: Caches daily intermediate aggregations keyed by file size and modification timestamp (`mtimeMs`) so subsequent runs only parse new or modified log files.
- **ArcGIS URI Classifier & Output Normalizer (`src/classifiers/uriClassifier.ts`)**:
  - Maps `/arcgis/rest/services/<Folder>/<Service>/<ServiceType>[/...]` and `/arcgis/services/...` to canonical service labels `<Folder>/<Service> (<ServiceType>)`.
  - Normalizes dynamic ArcGIS output filenames (`/arcgis/rest/directories/arcgisoutput/<Folder>/<Service>_<ServiceType>/_ags_map<uuid>.png`) to `_ags_map*.png` and maps them to their parent `<Folder>/<Service> (<ServiceType>)`.
  - Normalizes map tile pyramid coordinates (`.../MapServer/tile/<level>/<row>/<col>`) to `.../MapServer/tile/*/*/*`.
  - Groups non-service system endpoints and web scanner probes into clean system categories.
- **User-Agent Classifier (`src/classifiers/uaClassifier.ts`)**:
  - Classifies User-Agent strings into `Typical Browser` (`browser`), `GIS Client` (`gis`, e.g., ArcGIS Pro, ArcMap, QGIS, GDAL, FME), `Monitoring / Health Check` (`monitoring`, e.g., `ELB-HealthChecker`, `UptimeRobot`), and `Bots / Scripts` (`bot_script`, e.g., `Trove`, `python-requests`, `DeedloreReports`, `curl`, missing `-`).
  - Decodes W3C `+`-delimited and URL-encoded User-Agent strings.
- **Referer Subdomain Parser & Dynamic Depth Slicer (`src/classifiers/refererParser.ts`)**:
  - Extracts normalized hostnames and reversed domain label arrays (`revLabels`, e.g. `['gov', 'ca', 'conservation', 'maps']`).
  - Preserves direct/missing referers (`-` -> `(Direct / None)`) and raw IPv4/IPv6 addresses without splitting IP octets as domain TLD labels.
  - Supports dynamic depth slicing (`Depth 2` = `ca.gov`, `Depth 3` = `conservation.ca.gov`, `Depth 4` = `maps.conservation.ca.gov`, `Full Host`, `Full URL`).

## Local HTTP Server & On-Demand Raw Log API
- **Static & Binary Asset Server (`src/server.ts`)**: Serves the dashboard UI (`public/`), bundled client scripts (`/js/bundle.js`, `/js/worker.js`), and preprocessed cube files (`/data/dictionaries.json`, `/data/cube.bin`) with ETag and gzip support. Automatically triggers preprocessing if `data/cube.bin` is missing.
- **On-Demand Raw W3C Log Streaming Endpoint (`GET /api/raw-logs`, `src/rawLogReader.ts`)**: Filters daily `logs/u_exYYMMDD.log` files on demand matching the active time window, ArcGIS Service / URI selection, User-Agent category / string selection, Referer subdomain rollup key at the active depth, HTTP status code/class, health-check exclusion, and free-text substring search.

## Interactive Browser Dashboard & Web Worker Engine
- **In-Browser Web Worker Cube Engine (`src/client/worker.ts`)**: Loads `data/cube.bin` directly into `Float64Array`, `Uint32Array`, `Uint16Array`, and `Uint8Array` views and executes multi-dimensional cross-filtering across all 105 days (15.9M requests) in <70ms.
- **Global Time & Filter Controls (`public/index.html`, `src/client/app.ts`, `src/client/urlState.ts`)**:
  - Start/End datetime inputs (converted seamlessly in the active display timezone) and quick range presets (`All 105d`, `Last 30d`, `Last 7d`, `Sep`, `Oct`, `Nov`, `Dec`).
  - **Display Timezone Toggle (`UTC` / `Browser` / `Custom`)**: Toggle between `UTC`, the browser's detected local timezone, or any custom IANA timezone (`America/Los_Angeles`, `America/New_York`, `Europe/London`, `Asia/Tokyo`, etc.), dynamically updating the Time Window inputs, Time-Series bucket labels, Hour-of-Day (`00:00`–`23:00`) and Day-of-Week (`Sun`–`Sat`) distributions, and Raw W3C Log timestamps.
  - **Shareable URL Hash Anchor & `🔗 Share Link` Button**: Automatically updates the browser URL hash (`#start=...&end=...&tzMode=...`) as filters, time windows, timezones, modes, and search terms change, and provides a one-click `🔗 Share Link` button to copy a deep link that opens directly to the same filtered state.
  - HTTP status class filter buttons (`All`, `2xx`, `3xx`, `4xx`, `5xx`) and individual status code click filtering.
  - **Exclude Health Checks** toggle (`ELB-HealthChecker`, `UptimeRobot`, `/arcgis/rest/info/healthCheck`).
  - Active filter chips with one-click removal and `Reset All Filters`.
- **Interactive Charts (`src/client/charts.ts`)**:
  - Time-series line/area chart with metric selector (`Requests`, `Bandwidth`, `Avg Latency`), hover tooltip, and click-and-drag horizontal brush to zoom into any time window.
  - Hour-of-Day (`00:00`–`23:00` UTC) vertical bar histogram.
  - Day-of-Week (`Sun`–`Sat`) and HTTP Status horizontal bar distributions.
- **Three Cross-Filtering Facet Tables (`src/client/tables.ts`)**:
  - **URIs & ArcGIS Services Table**: Toggle between `Combine by Service` and `Raw URI Stems`, with instant search and click-to-filter.
  - **User-Agents Table**: Toggle between `Combined Groups` (with expandable per-category child rows) and `Uncombined Raw UAs`, with instant search and click-to-filter.
  - **Referers Table**: Dynamic subdomain depth selector (`Depth 2`, `Depth 3`, `Depth 4`, `Full Host`, `Full URL`), with instant search, click-to-filter, color-coded tag badges, and an inline quick-tag bar beneath selected referer rows for one-click tag assignment.
- **Browser-Persisted Referer Tagging, Tag Filtering & CSV Export (`src/client/tags.ts`, `src/client/tables.ts`, `src/client/app.ts`, `src/client/worker.ts`)**: Allows users to create color-coded tags stored in browser `localStorage` (`iis_log_viewer_referer_tags_v1`), apply/remove tags with a single click beneath any selected referer row, match tagged domains hierarchically across deeper subdomain/URL rollup levels, filter the entire dashboard by tag, and open the **Tags & Export Modal** to view tagged referers with active-filter traffic metrics and export RFC-4180 CSV reports.
- **IIS URL Rewrite Rule Builder Mode, Multi-Rule Policy Manager & Live Traffic Impact Simulator (`src/client/ruleBuilder.ts`, `src/client/tables.ts`, `src/client/worker.ts`, `src/client/app.ts`)**:
  - **🛡️ Rule Builder Mode & Clutter-Free Table Actions**: Toggling **🛡️ Rule Builder** in the filter bar adds one-click **`✓ Allow`** and **`✕ Block`** action buttons to rows in the **URIs & ArcGIS Services**, **User-Agents** (categories and raw strings), and **Referers** tables, hides the inline Referer quick-tagging bar (`.referer-quick-tag-row`) and `🏷 Tags & Export` button to avoid UI clutter while keeping the **Filter by Tag** bar and row tag badges visible, and docks the **Rule Builder Tray** at the bottom of the screen.
  - **Multi-Rule Groups & Intuitive `"Allow X if Y unless Z"` Synthesis**: Supports creating and persisting multiple named `RewriteRuleGroup` policies (`localStorage` key `iis_log_viewer_rewrite_rules_v1`) that automatically synthesize ordered IIS `<rule>` blocks returning `403 Forbidden` (or explicit allow rules) across Services (`rest/services` + `arcgisoutput`), normalized URIs, Referers/Origins, Referer Tags, and User-Agents.
  - **Referer vs. Origin Header Matching (`both` | `referer` | `origin`)**: Allows matching allowed or blocked referer domains against `{HTTP_REFERER}`, `{HTTP_ORIGIN}`, or **both** (using De Morgan's Law `MatchAll` + `negate="true"` on both headers for allowlists so requests matching *either* `Referer` or `Origin` are allowed through).
  - **Referer Tag Base-URL Expansion**: Expands any Referer Tag added to a policy into deduplicated canonical base-URL patterns (`https?://([a-z0-9-]+\.)*domain\.gov...`) in the generated IIS XML conditions and comments.
  - **Safeguards, Live Impact Simulation & Export**: Includes toggles to exempt CORS `OPTIONS` preflights, exempt health-check probes, and allow empty (`-`) referers; computes live `Would Block (403)` vs `Would Allow` requests and bandwidth in the Web Worker; and supports one-click **Copy XML**, **Download `web.config`**, **Download Policy Summary (`.md`)**, and **Export/Import JSON**.
- **Paginated Raw W3C Logs Inspector Tab (`src/client/app.ts`)**: Displays matching raw W3C log lines including full query strings (`cs-uri-query`), client IPs (`c-ip`), bytes (`sc-bytes`), and latency (`time-taken`), with substring search and pagination.
- **Serverless / Standalone Browser Mode (`src/server.ts`, `src/client/app.ts`, `src/client/worker.ts`, `README.md`)**: Emits pre-bundled static scripts (`public/js/bundle.js` and `public/js/worker.js`) during `npm run preprocess` and supports opening `public/index.html` either via any static HTTP server (`../data/*` / `./data/*`) or directly via `file://` using an inline Blob Web Worker and local file picker for `dictionaries.json` and `cube.bin`.
