# Developer & API Reference (`DEVELOPER_GUIDE.md`)

## Architecture Overview
The system uses a **Hybrid Client Binary Cube + On-Demand Raw Log API** architecture designed to handle ~6.5 GB (105 daily files, ~15.9M rows) of W3C IIS logs with zero external database dependencies:

1. **Preprocessor (`src/preprocess.ts`)**:
   - Streams `logs/u_ex*.log` using `fs.createReadStream` and `readline`.
   - Strips query parameters (`cs-uri-query`) during cube aggregation and normalizes dynamic `arcgisoutput` UUID filenames and tile pyramid coordinates.
   - Caches daily intermediate aggregations in `data/cache/u_exYYMMDD.log.json` keyed by file size and `mtimeMs`.
   - Maintains a persistent build-cache ID registry (`data/cache/id-registry.json`, seeded from `data/dictionaries.json` on first run and never sent to the client) via `loadOrSeedIdRegistry` and `saveIdRegistry` so `serviceId`, `uriId`, `uaId`, and `refererId` remain permanently invariant even when older historical log files (`u_ex260801.log`) are prepended.
   - Merges daily caches into `data/dictionaries.json` and a columnar binary hourly tuple cube `data/cube.bin`.

2. **Web Worker Query Engine (`src/client/worker.ts`)**:
   - Loads `data/cube.bin` into zero-copy TypedArray views (`Float64Array`, `Uint32Array`, `Uint16Array`, `Uint8Array`).
   - Uses binary search on the sorted `colHourIdx` column to bound the scan range, then evaluates `Uint8Array` lookup bitmasks for active filters, completing full 105-day scans in ~40–70ms.

3. **Local HTTP Server & Raw Log Reader (`src/server.ts`, `src/rawLogReader.ts`)**:
   - Serves static assets, `/data/dictionaries.json`, `/data/cube.bin`, and dynamically bundles compiled CommonJS client modules at `/js/bundle.js` and `/js/worker.js`.
   - Provides `GET /api/raw-logs` to stream matching raw W3C lines on demand from only the daily `.log` files overlapping the selected date range.

---

## Binary Cube Format (`data/cube.bin`)

- **Header (16 bytes, little-endian)**:
  - `offset 0` (`uint32`): Magic number `0x49495343` (`"IISC"`).
  - `offset 4` (`uint32`): Format version (`1`).
  - `offset 8` (`uint32`): `rowCount` (`N` aggregated hourly tuples).
  - `offset 12` (`uint32`): Reserved (`0`).

- **Columnar Body (`36 * N` bytes, ordered from 8-byte to 1-byte types so every TypedArray is naturally aligned)**:
  1. `totalBytes`: `Float64Array[N]` (`8 * N` bytes) — Sum of `sc-bytes`
  2. `totalTime`: `Float64Array[N]` (`8 * N` bytes) — Sum of `time-taken` in ms
  3. `uriId`: `Uint32Array[N]` (`4 * N` bytes) — Foreign key into `dictionaries.uris`
  4. `uaId`: `Uint32Array[N]` (`4 * N` bytes) — Foreign key into `dictionaries.userAgents`
  5. `refererId`: `Uint32Array[N]` (`4 * N` bytes) — Foreign key into `dictionaries.referers`
  6. `count`: `Uint32Array[N]` (`4 * N` bytes) — Request count in this hour bucket
  7. `hourIdx`: `Uint16Array[N]` (`2 * N` bytes) — Index into `dictionaries.hours` (sorted ascending)
  8. `statusIdx`: `Uint8Array[N]` (`1 * N` bytes) — Index into `dictionaries.statuses`
  9. `flags`: `Uint8Array[N]` (`1 * N` bytes) — Bit 0 (`1`) indicates a health-check probe

---

## Classifier & Parser Modules

### `classifyUri(rawStem: string): ClassifiedUri` (`src/classifiers/uriClassifier.ts`)
- Normalizes trailing slashes, `_ags_map<uuid>.png` output filenames, and `/tile/<z>/<y>/<x>` coordinates.
- Extracts `folder`, `serviceName`, `serviceType`, canonical `serviceLabel` (`<Folder>/<Service> (<ServiceType>)`), `operation`, and `isHealthProbe`.

### `classifyUserAgent(rawUa: string): ClassifiedUA` (`src/classifiers/uaClassifier.ts`)
- Decodes W3C `+`-encoded spaces and percent-encoding via `decodeW3CToken(rawUa)`.
- Categorizes into `'browser' | 'gis' | 'monitoring' | 'bot_script'` and extracts a human-readable `family` label (`Chrome`, `Edge`, `ArcGIS Pro`, `QGIS`, `Trove`, `python-requests`, `DeedloreReports`, `ELB-HealthChecker`, etc.).

### `parseReferer(rawReferer: string): ParsedReferer` & `getRefererKeyAtDepth(entry, depth)` (`src/classifiers/refererParser.ts`)
- Extracts lowercase hostname and reversed domain labels (`revLabels`, e.g., `['gov', 'ca', 'conservation', 'maps']`).
- Flags `-` (`(Direct / None)`) and IPv4/IPv6 addresses with `isIpOrSpecial: true` so `getRefererKeyAtDepth` never splits IP octets as domain TLD levels.

### `RefererTagStore`, `doesRefererMatchTarget`, & `buildTagsCsv` (`src/client/tags.ts`)
- **Storage**: Persists `RefererTag[]` in `window.localStorage` under `TAG_STORAGE_KEY = 'iis_log_viewer_referer_tags_v1'` (or an injected `TagStorageAdapter` for Node tests).
- **Domain Hierarchy Matcher (`doesRefererMatchTarget(candidate, target)`)**:
  - Evaluates case-insensitive exact match (`isDirect: true`) and strict dot-boundary suffix matching (`candHost === targHost || candHost.endsWith('.' + targHost)`, `isDirect: false`) for non-IP domains and full URLs.
  - Prevents partial-label false positives (e.g. `fakeconservation.ca.gov` does not match `conservation.ca.gov`).
- **Worker Tag Metrics (`CubeQueryEngine.executeQuery`)**:
  - Accepts `filter.selectedTagIds`, `filter.tagFilterKeys`, and `filter.taggedRefererKeys`.
  - Precomputes and caches `Uint8Array` bitmasks over `dictionaries.referers` (`refererTargetMaskCache`) and returns `QueryResultPayload.refererMetricsByKey` containing exact active-filter metrics (`count`, `bytes`, `totalTimeMs`, `avgTimeMs`, `percent`) for all tagged referer keys and matching active-depth subdomain rows, even if outside the top-150 table slice.
- **CSV Export (`buildTagExportRows` & `buildTagsCsv`)**:
  - Generates RFC-4180 compliant CSV output with columns `Tag Name,Referer,Match Type,Rollup Depth,Requests,Share %,Total Bytes,Avg Latency (ms)`.

### Display Timezone & Shareable URL Hash Anchor (`src/client/urlState.ts`)
- **Timezone Resolution (`resolveEffectiveTimeZone(mode, customTimeZone, browserTimeZone)`)**:
  - Supports `'utc'`, `'local'` (`getBrowserTimeZone()`), and `'custom'` (any IANA timezone validated by `isValidTimeZone`).
- **Date/Time Input & Raw Log Timestamp Conversion**:
  - `utcIsoToDateTimeLocalInput(utcIso, timeZone)` and `dateTimeLocalInputToUtcIsoHour(localInputValue, timeZone)` convert between canonical UTC ISO hours (`YYYY-MM-DDTHH:00:00Z`) and `<input type="datetime-local">` values in the target IANA timezone, handling standard and Daylight Saving Time transitions accurately.
  - `formatUtcTimestampForDisplay(dateStr, timeStr, timeZone)` converts raw W3C log UTC timestamps into the active display timezone.
- **Worker Timezone Calendar Cache (`CubeQueryEngine.getTimeZoneLookup` in `src/client/worker.ts`)**:
  - Caches per-timezone lookup arrays (`hourOfDay: Uint8Array`, `dayOfWeek: Uint8Array`, `hourLabels: string[]`, `dayKeys: string[]`) over `dictionaries.hours` so switching display timezones re-buckets the Hour-of-Day (`00:00`–`23:00`), Day-of-Week (`Sun`–`Sat`), and Time-Series charts in milliseconds.
- **Shareable URL Hash Anchor (`serializeViewStateToHash` & `parseViewStateFromHash`)**:
  - Encodes the active view state into `window.location.hash` (`#start=...&end=...&tzMode=...&tz=...&health=1&uriMode=...&uaMode=...&refDepth=...&services=...&uris=...&uaCats=...&uas=...&statuses=...&refs=...&tags=...&tagKeys=...&uriQ=...&uaQ=...&refQ=...&rawQ=...&metric=...&tab=...`).
  - Including `tagKeys` alongside `tags` ensures that a shared link filtered by a Referer Tag opens to the exact same filtered view even if the recipient does not have the sender's `localStorage` tag definitions.

### IIS URL Rewrite Rule Builder & Traffic Impact Simulator (`src/client/ruleBuilder.ts`, `src/client/worker.ts`)
- **Rule Group Persistence (`RewriteRuleStore`)**:
  - Persists named `RewriteRuleGroup[]` policies and `activeGroupId` in `window.localStorage` under `RULE_STORAGE_KEY = 'iis_log_viewer_rewrite_rules_v1'` (or an injected `TagStorageAdapter` for Node tests).
- **Referer & Referer Tag Base-URL Expansion (`expandRefererKeyToBasePattern` & `expandRefererTagToBasePatterns`)**:
  - Normalizes any referer domain, host, IP literal, or full URL into a canonical `baseUrl` (`https://conservation.ca.gov`) and IIS regexes for `{HTTP_REFERER}` (`^https?://([a-z0-9-]+\.)*conservation\.ca\.gov(:[0-9]+)?(/.*|$)`) and `{HTTP_ORIGIN}` (`^https?://([a-z0-9-]+\.)*conservation\.ca\.gov(:[0-9]+)?$`).
  - Deduplicates child subdomains when a parent domain is already present in the same Referer Tag.
- **ArcGIS Service & URI Stem Regex Builders (`buildServiceUriRegex` & `buildUriStemRegex`)**:
  - Generates IIS `<match url="...">` patterns covering both `/arcgis/(rest/)?services/<Folder>/<Service>/<Type>` and `/arcgis/rest/directories/arcgisoutput/<Folder>/<Service>_<Type>`, and converts `*` wildcards in normalized URI stems to `[^/]*`.
- **IIS URL Rewrite XML Synthesizer (`generateIisRewriteXml`)**:
  - Synthesizes ordered `<rule>` elements returning `403 Forbidden` (`<action type="CustomResponse" statusCode="403" ... />`) or explicit `<action type="None" />` allow rules.
  - Supports `RefererHeaderMode`: `'referer'`, `'origin'`, or `'both'`. When enforcing an allowlist with `'both'`, uses De Morgan's Law (`logicalGrouping="MatchAll"` with `negate="true"` on both `{HTTP_REFERER}` and `{HTTP_ORIGIN}`) so requests matching *either* header are allowed through without requiring nested condition groups.
- **Worker Traffic Impact Simulation (`CubeQueryEngine.evaluateRuleGroupsImpact` & `compileRuleGroups`)**:
  - Precomputes `Uint8Array` bitmasks for each enabled `RewriteRuleGroup` over `dictionaries.uris`, `dictionaries.userAgents`, and `dictionaries.referers` and evaluates them during the hourly tuple scan to return `RuleImpactSummary` (`blockedRequests`, `blockedBytes`, `blockedPercent`, `allowedRequests`, `allowedBytes`, and `byGroupId`).
- **Canonical Key Self-Healing & Backup-Safe `localStorage` (`reconcileWithDictionaries`, `RULE_STORAGE_BACKUP_KEY`, `TAG_STORAGE_BACKUP_KEY`)**:
  - `RewriteRuleStore.reconcileWithDictionaries(lookup)` reconciles stored `serviceId`, `uriId`, `uaId` (`key: "ua:<id>"`), and `tagId` values against the loaded `dictionaries.json` and `RefererTagStore` by canonical strings (`service.label`, `uri.stem`, `ua.raw` / `ua.display`, `tag.name`).
  - `RefererTagStore` and `RewriteRuleStore` wrap payloads in a `version: 2` envelope (backward-compatible with `v1` and unversioned arrays) and copy any unparseable payload to `iis_log_viewer_referer_tags_v1_backup` / `iis_log_viewer_rewrite_rules_v1_backup` before recovery.

---

## HTTP API Endpoints (`src/server.ts`)

### `GET /api/health`
Returns server status and global dataset statistics from `dictionaries.json`:
```json
{
  "status": "ok",
  "stats": {
    "totalRequests": 15896162,
    "totalBytes": 421598123450,
    "totalTimeMs": 1892341120,
    "totalFiles": 105,
    "totalTuples": 1241671,
    "startDate": "2026-09-01T00:00:00Z",
    "endDate": "2026-12-14T23:00:00Z"
  }
}
```

### `GET /api/raw-logs`
Streams matching raw W3C log lines from `logs/u_ex*.log`.
- **Query Parameters**:
  - `filter`: JSON-encoded `FilterState` object.
  - `limit`: Maximum records to return (default `100`, max `500`).
  - `offset`: Pagination offset (default `0`).
  - `search`: Optional case-insensitive substring filter applied to the raw log line.
- **Response (`RawLogsApiResponse`)**:
  - `records`: Array of `RawLogRecord` objects containing all 15 W3C fields plus `serviceLabel` and `uaCategory`.
  - `scannedLines`: Number of raw lines scanned.
  - `scannedFiles`: Number of daily `.log` files opened.
  - `hasMore`: Boolean indicating whether additional matching lines exist beyond `offset + limit`.
  - `elapsedMs`: Query execution duration in milliseconds.

---

## Running Tests
Execute the full unit, integration, and end-to-end test suite via:
```powershell
npm test
```
This compiles TypeScript via `tsc` and runs `dist/tests/runTests.js`, validating `uriClassifier`, `uaClassifier`, `refererParser`, `CubeQueryEngine` against `data/cube.bin`, `RawLogReader`, and all HTTP server endpoints.
