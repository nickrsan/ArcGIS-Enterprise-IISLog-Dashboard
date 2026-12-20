# User Guide: ArcGIS Enterprise IIS Log Traffic Explorer

## Overview
The **ArcGIS Enterprise IIS Log Traffic Explorer** allows you to interactively trace, roll up, and inspect ~6.5 GB (105 days, ~15.9M requests) of IIS W3C Extended Format daily logs across **ArcGIS Services / URIs**, **User-Agents**, **Referers** (with dynamic subdomain depth), **HTTP Statuses**, and **Time**.

---

## Starting the Application

1. **Preprocess Logs (first run or when older or newer daily logs are added to `logs/`)**:
   ```powershell
   npm run preprocess
   ```
   *Note: Daily intermediate summaries are cached in `data/cache/`, and a persistent build-cache ID registry (`data/cache/id-registry.json`) locks in all assigned Service, URI, User-Agent, and Referer IDs so adding older historical log files (e.g., `u_ex260801.log`) or newer log files never shifts existing IDs, saved browser rules/tags, or `#...` share links.*

2. **Start the Web Viewer Server**:
   ```powershell
   npm start
   ```
   Then open **http://localhost:3000** in your browser.

---

## Interactive Controls & Workflow

### 1. Global Time, Timezone & Filter Bar (Top Strip)
- **Time Window**: Pick exact start and end dates/hours (interpreted in the active **Display Timezone**), or click one of the **Quick Presets** (`All 105d`, `Last 30d`, `Last 7d`, `Sep`, `Oct`, `Nov`, `Dec`).
- **Display Timezone (`UTC` / `Browser` / `Custom`)**:
  - **UTC**: Displays all date inputs, Time-Series labels, Hour-of-Day (`00:00`–`23:00`) and Day-of-Week (`Sun`–`Sat`) histograms, and Raw Log timestamps in UTC.
  - **Browser**: Automatically uses your browser's local timezone (e.g., `America/Los_Angeles (PDT)`).
  - **Custom**: Reveals a dropdown of IANA timezones (`America/Los_Angeles`, `America/Denver`, `America/Chicago`, `America/New_York`, `Europe/London`, `Asia/Tokyo`, plus all browser-supported IANA zones) so you can inspect traffic in any target timezone.
- **HTTP Status Filter**: Click `2xx`, `3xx`, `4xx`, or `5xx` to isolate successes, redirects, client errors, or server errors. You can also click any specific status code bar (e.g., `200`, `404`, `500`) in the **HTTP Status** chart.
- **Exclude Health Checks**: Check **Exclude Health Checks** to immediately filter out load-balancer and uptime probes (`ELB-HealthChecker`, `UptimeRobot`, `/arcgis/rest/info/healthCheck`) across all charts and tables.
- **Shareable URL Anchor (`🔗 Share Link`)**:
  - As you adjust filters, time windows, display timezone, rollup modes, or search terms, the browser URL `#...` anchor automatically updates.
  - Click **🔗 Share Link** in the filter bar to copy the full URL to your clipboard (`✓ Link Copied!`). Opening that link in any browser restores the exact same filtered view, time window, and timezone.
- **Active Filter Chips & Reset**: Every active filter (including narrowed time windows) appears as a removable pill chip in the filter bar. Click `×` on any chip to remove that filter, or click **Reset All Filters** to return to the full dataset.

### 2. Interactive Visualizations
- **Traffic Over Time Chart**:
  - Switch the plotted metric between **Requests**, **Bandwidth**, and **Avg Latency**.
  - Hover over the chart to inspect exact hourly or daily counts, bandwidth, and response times in the active display timezone.
  - **Click and drag horizontally** across any spike or period on the time chart to zoom all tables and histograms into that exact window.
- **Hour-of-Day Distribution**: Shows the 24-hour (`00:00`–`23:00`) traffic profile in the active display timezone for the current filter.
- **Day-of-Week & HTTP Status Breakdown**: Shows request distribution across days of the week (`Sun`–`Sat`, bucketed in the active display timezone) and HTTP status codes.

### 3. Facet Tables & Rollup Toggles

#### URIs & ArcGIS Services Table
- **Combine by Service (Default)**: Rolls up all requests to a given ArcGIS service—including service root info, layer metadata, `/query`, `/export`, `/tile`, and dynamic `/arcgis/rest/directories/arcgisoutput/<Folder>/<Service>_<Type>/_ags_map*.png` image files—into a single canonical service row `<Folder>/<Service> (<ServiceType>)`.
- **Raw URI Stems**: Uncombines services so you can inspect individual normalized URI stems (with dynamic `_ags_map<uuid>.png` filenames normalized to `_ags_map*.png` and tile coordinates normalized to `/*/*/*`).
- **Click to Filter**: Click any Service or URI row to cross-filter the entire dashboard (charts, User-Agents, Referers, and Raw Logs) to that selection.

#### User-Agents Table
- **Combined Groups (Default)**: Rolls up User-Agents into four high-level categories:
  1. `Typical Browser` (Chrome, Edge, Safari, Firefox, etc.)
  2. `GIS Client` (ArcGIS Pro, ArcMap, QGIS, GDAL/OGR, FME, Esri SDKs)
  3. `Bots / Scripts` (`Trove/1.0`, `python-requests`, `DeedloreReports/1.0`, `curl`, missing `-`, etc.)
  4. `Monitoring / Health Check` (`ELB-HealthChecker/2.0`, `UptimeRobot/2.0`, etc.)
- **Expand Individual Strings (`▶` / `▼`)**: Click the arrow button next to any category row to expand its top constituent raw User-Agent strings inline without leaving Combined mode.
- **Uncombined Raw UAs**: Switches to a flat table ranking all individual User-Agent strings by request volume.
- **Click to Filter**: Click a category row to filter by the entire category, or click an expanded/raw User-Agent row to filter by that exact User-Agent string.

#### Referers (Subdomain Rollup) Table
- **Dynamic Subdomain Depth Selector**:
  - **Depth 2**: Base domain level (e.g., `ca.gov`, `arcgis.com`, `google.com`).
  - **Depth 3 (Default)**: First subdomain level (e.g., `conservation.ca.gov`, `waterboards.ca.gov`, `caloes.ca.gov`, `parks.ca.gov`).
  - **Depth 4**: Second subdomain level (e.g., `maps.conservation.ca.gov`, `geotracker.waterboards.ca.gov`, `myhazards.caloes.ca.gov`).
  - **Full Host**: Complete hostname regardless of depth.
  - **Full URL**: Complete raw Referer URL including path and query string.
  - *Note*: Direct traffic (`-`) is always shown as `(Direct / None)` and IP-based referers (e.g., `32.185.201.223`) are preserved intact at every depth.
- **Quick Inline Referer Tagging**:
  - When you click any referer row in the Referers table to filter by it, an **🏷 Apply Tag** bar appears directly beneath that referer row.
  - Click any tag pill in that bar to assign (`✓`) or remove (`+`) that tag with a single click without deselecting the referer.
  - Click **+ New Tag** inside the inline bar to create and apply a new tag on the fly, or click **Manage / CSV…** to open the full Tags modal.
- **Cross-Depth Domain Hierarchy & Color Badges**:
  - Tagged referers display color-coded badges in the Referers table.
  - If you tag a parent domain (e.g., `conservation.ca.gov` at Depth 3) and switch to `Depth 4` or `Full URL`, child subdomains (e.g., `maps.conservation.ca.gov`) automatically display an inherited badge (`↳Tag Name`) and match when filtering by that tag.
- **Filtering by Tag & Exporting CSV Reports**:
  - Click any tag pill in the **Filter by Tag** bar at the top of the Referers card to filter the entire dashboard (charts, Services, User-Agents, Referers, and Raw Logs) to all referers in that tag.
  - Click **🏷 Tags & Export** in the Referers card header to open the **Referer Tags Manager & CSV Export** modal, where you can create/rename/recolor/delete tags, inspect active-filter traffic metrics (`Requests`, `Share %`, `Total Bytes`, `Avg Latency`), and click **⬇ Export View CSV** or **⬇ Export All Tags CSV** to download an RFC-4180 `.csv` report.

### 4. IIS URL Rewrite Rule Builder Mode (`🛡️ Rule Builder`)
- **Entering Rule Builder Mode**:
  - Click **🛡️ Rule Builder** in the top filter bar.
  - Every row in **URIs & ArcGIS Services**, **User-Agents** (both category rows and raw strings), and **Referers** displays one-click **`✓ Allow`** and **`✕ Block`** action buttons.
  - While Rule Builder Mode is active, the inline Referer quick-tagging bar (`🏷 Apply Tag`) and `🏷 Tags & Export` button are automatically hidden so the Referers table stays uncluttered, while the **Filter by Tag** strip and row tag badges remain visible so you can still slice traffic by tag.
- **Docked Rule Builder Tray**:
  - Appears at the bottom of the screen while in Rule Builder Mode.
  - Switch between or create named **Rule Groups** (`Active Rule` dropdown + **+ New Rule**).
  - Choose the default **Referer Match** mode (`Referer or Origin (Both)`, `Referer Only ({HTTP_REFERER})`, or `Origin Only ({HTTP_ORIGIN})`).
  - Quickly add any saved **Referer Tag** to the active Rule Group via **`✓ Allow Tag`** or **`✕ Block Tag`**.
  - View the live simulated traffic impact (`Would Block (403): X reqs (Y% • Z MB)`) evaluated across the active filter time window.
- **Multi-Rule Policy Manager & IIS `web.config` XML Export Modal (`⚙ Generate IIS Rules / XML`)**:
  - Click **⚙ Generate IIS Rules / XML** in the tray to open the full Rule Builder Modal.
  - **Intuitive `"Allow X if Y unless Z"` Synthesis**:
    - Mark one or more ArcGIS Services or URIs as **`Allow`** (target scope), mark allowed Referers or Referer Tags as **`Allow`**, and mark abusive User-Agents (e.g., `Trove/1.0` or `Bots / Scripts`) as **`Block`**.
    - The generator automatically synthesizes ordered IIS `<rule>` blocks returning `403 Forbidden`: first blocking any request matching the `Block` ("unless") User-Agents or Referers, and then blocking requests to the target Service/URI where the Referer/Origin is not in the `Allow` list.
    - Selecting an ArcGIS Service automatically covers both `/arcgis/rest/services/<Folder>/<Service>/<Type>` and `/arcgis/rest/directories/arcgisoutput/<Folder>/<Service>_<Type>`.
  - **Referer vs. Origin Matching**:
    - Choose whether allowed/blocked domains match **`Referer Only` (`{HTTP_REFERER}`)**, **`Origin Only` (`{HTTP_ORIGIN}`)**, or **`Referer or Origin (Both)`** (recommended for modern CORS web map requests).
  - **Referer Tag Base-URL Expansion**:
    - When a Referer Tag is added to a rule group, all tagged domains and URLs in that tag are automatically normalized and deduplicated into clean canonical base URLs (`https://conservation.ca.gov`, `https://myhazards.caloes.ca.gov`) in the generated IIS XML conditions and comments.
  - **Safety Exemptions & Export**:
    - Toggle **Exempt CORS OPTIONS**, **Exempt Health Checks**, and **Allow Empty Referer (-)** per rule group.
    - Click **📋 Copy XML**, **⬇ Download web.config**, **⬇ Policy Summary (.md)**, or **⬇ Export JSON** / **⬆ Import JSON**.

### 5. Raw W3C Logs Inspector Tab
- Click **Raw W3C Logs Inspector** in the top-right header to inspect the underlying raw log lines from `logs/u_ex*.log` that match your active filters.
- Displays full W3C fields including `date`, `time`, `sc-status`, `cs-method`, raw `cs-uri-stem`, full `cs-uri-query` parameters (e.g., `geometry=...`, `bbox=...`), `cs(Referer)`, `cs(User-Agent)`, `c-ip`, `sc-bytes`, and `time-taken` (ms).
- Use the **Substring search** box to filter raw lines by query parameter, IP address, or layer name, and use **Prev 100 / Next 100** to paginate.
