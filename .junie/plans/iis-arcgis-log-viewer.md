---
sessionId: session-261215-145124-1814
---

# Requirements

### Overview & Goals
Ensure that all data stored in the browser (`localStorage` for **Referer Tags** and **IIS URL Rewrite Rule Groups**, as well as shareable **URL Hash `#...` links**) remains 100% stable, accurate, and never lost across any form of application update or dataset change — including **adding older historical log files** (e.g., `u_ex260801.log` prior to `u_ex260901.log`), adding newer log files, removing log files, or updating classifier logic.

This will be achieved through a two-layer defense-in-depth architecture:
1. **Build-Cache Persistent ID Registry (`data/cache/id-registry.json`)**: A server/build-side lookup file stored in `data/cache/` (never sent to the client) that permanently binds every discovered Service, normalized URI stem, User-Agent, and Referer string to a stable integer ID across all future preprocessing runs.
2. **Client-Side Canonical Key Reconciliation & Non-Destructive `localStorage` Migration**: Self-healing logic in `RewriteRuleStore`, `RefererTagStore`, `FacetTablesRenderer`, `CubeQueryEngine`, and `LogViewerApp` that matches and reconciles stored browser items by their canonical string keys (`service.label`, `uri.stem`, `ua.raw` / `ua.label`, `referer.key`, `tag.id` / `tag.name`) even if the browser connects to a different server build, alongside versioned, backup-safe `localStorage` persistence.

### Scope
#### In Scope
- **Persistent Build-Cache Dictionary ID Registry (`data/cache/id-registry.json`)**:
  - Persist a canonical string-to-integer-ID lookup registry in `data/cache/id-registry.json` during `npm run preprocess` (kept on the backend build cache only, not transmitted to the browser).
  - Automatically bootstrap/seed `data/cache/id-registry.json` from the existing `data/dictionaries.json` if `id-registry.json` does not exist yet, ensuring every ID currently used by the browser today (`0..N-1`) is permanently locked in.
  - Guarantee that adding older log files (e.g., `u_ex260801.log`), adding newer log files, removing log files, or re-running preprocessing after code updates preserves all previously assigned `serviceId`, `uriId`, `uaId`, and `refererId` values, assigning new sequential IDs (`N, N+1, ...`) only to newly discovered items.
  - Maintain dense `0..N-1` arrays in `data/dictionaries.json` so `O(1)` typed-array indexing in `CubeQueryEngine` remains unchanged while refreshing classifier metadata (e.g. updated `operation`, `family`, or `category`) in place at each item's permanent ID.
- **Client-Side Canonical Key Self-Healing (`RewriteRuleStore`, `FacetTablesRenderer`, `CubeQueryEngine`)**:
  - Persist canonical string identifiers on all rule target entries (`service.label`, `uri.stem`, `ua.raw` and `ua.label`, `referer.key`, `tag.id` and `tag.name`).
  - Add `reconcileWithDictionaries(dicts)` in `RewriteRuleStore` (and invoke it upon receiving dictionary metadata from the Web Worker) so that if any stored `serviceId`, `uriId`, or `uaId` (`key: "ua:<id>"`) ever differs from the loaded `dictionaries.json` (for example, when importing a rule JSON backup from another machine), its numeric ID is automatically updated in place using its canonical string key.
  - Update `FacetTablesRenderer` (`src/client/tables.ts`) and `CubeQueryEngine.compileRuleGroups` (`src/client/worker.ts`) to resolve rule decisions and impact bitmasks by **both** numeric ID and canonical string key (`service.label`, `uri.stem`, `ua.raw` / `ua.display`).
  - Reconcile `RuleTargetRefererTag` references in `RewriteRuleStore` by `tagId` with case-insensitive fallback to `tagName` so recreated tags re-link seamlessly.
- **Non-Destructive `localStorage` Versioning & Backup Protection (`RefererTagStore` & `RewriteRuleStore`)**:
  - Add explicit schema versioning (`version: 2`, backward-compatible with `v1` and unversioned arrays) to `iis_log_viewer_referer_tags_v1` and `iis_log_viewer_rewrite_rules_v1`.
  - Ensure that if `localStorage` contains corrupted JSON or an unexpected schema during an app update, the raw payload is preserved in a backup key (`<storageKey>_backup`) before initializing defaults so user data is never silently destroyed.
  - Preserve unknown/extra properties during sanitization for forward compatibility, and ensure `RefererTagStore` also supports JSON export/import alongside `RewriteRuleStore`.
- **Shareable URL Hash (`#...`) Stability & Bounds Safety**:
  - Because `data/cache/id-registry.json` keeps `serviceId`, `uriId`, and `uaId` invariant when adding older or newer log files, existing `#services=...&uris=...&uas=...` links remain valid.
  - Add bounds-checking and canonical key fallback when applying URL hash state so out-of-range IDs or shifted timelines never break query execution.

#### Out of Scope
- External database dependencies (all build-cache persistence remains self-contained in `data/cache/`).
- Sending `data/cache/id-registry.json` over the network to the browser client.

### User Stories
- **As a GIS Administrator**, I want to drop older historical IIS log files (e.g., August logs `u_ex2608*.log`) or newer daily logs into `logs/` and run `npm run preprocess` without any of my saved IIS URL Rewrite Rule Groups, Referer Tags, or bookmarked `#...` share links breaking or pointing to the wrong services/URIs.
- **As a Platform Engineer**, I want the application to self-heal stored rule targets using their canonical URI stems, Service labels, User-Agent strings, and Referer Tag names even if `data/cache/` is rebuilt on a different server or if I import rules across environments.
- **As a Traffic Analyst**, I want confidence that browser `localStorage` updates are non-destructive and backward-compatible across code updates so my curated Referer Tags and Traffic Policies are never lost.

### Functional Requirements
1. **Persistent Build-Cache ID Assignment (`src/preprocess.ts`)**:
   - Before merging daily caches in `mergeDailyCaches()`, load `data/cache/id-registry.json`.
   - If `data/cache/id-registry.json` does not exist, check if `data/dictionaries.json` already exists; if so, seed the initial ID mappings (`services`, `uris`, `userAgents`, `referers`) from `data/dictionaries.json` so existing IDs `0..N-1` are preserved identically.
   - When iterating through `dailySummaries` (regardless of chronological filename order):
     - Look up each `serviceLabel`, `normalizedStem`, `rawUa`, and `rawReferer` in the registry first.
     - Only assign a new ID (`nextId++`) when a key has never been seen before in the registry.
     - Emit `globalServices`, `globalUris`, `globalUserAgents`, and `globalReferers` ordered by their permanent `0..N-1` IDs, and save the updated `data/cache/id-registry.json`.
2. **Client-Side Canonical Key Reconciliation (`src/client/ruleBuilder.ts`, `src/client/tables.ts`, `src/client/worker.ts`, `src/client/app.ts`)**:
   - Extend `RuleTargetUserAgent` with optional `raw?: string` so raw User-Agent targets record both display and raw strings.
   - Implement `RewriteRuleStore.reconcileWithDictionaries(dicts, tags?)` to remap any stale `serviceId` (via `label` or `folder/serviceName/serviceType`), `uriId` (via `stem`), `uaId` / `key: "ua:<id>"` (via `raw` or `label`), and `tagId` (via `tagName`) to the current dictionary/tag IDs and persist the healed state.
   - Update `FacetTablesRenderer` (`renderUriTable`, `renderUaTable`) so `[✓ Allow]` / `[✕ Block]` active states match rows by ID **or** canonical string (`label` / `stem`).
   - Update `CubeQueryEngine.compileRuleGroups` (`buildUriMask`, `buildUaMask`) to match Services and URIs by `serviceId` / `uriId` **and** by canonical `label` / `stem` fallback.
3. **Backup-Safe `localStorage` Persistence (`src/client/tags.ts`, `src/client/ruleBuilder.ts`)**:
   - Before resetting on parse error in `loadFromStorage()`, copy the raw unparseable string to `${STORAGE_KEY}_backup` so user data can always be recovered.
   - Normalize and deduplicate items non-destructively while preserving all existing fields (`id`, `name`, `color`, `items`, `createdAt`, `updatedAt`, decisions, and header modes).

# Technical Design

### Current Implementation
- `src/preprocess.ts` (`mergeDailyCaches`, lines 255–344) currently initializes empty maps (`serviceLabelToId`, `uriStemToId`, `uaRawToId`, `refererRawToId`) on every run and assigns IDs `0, 1, 2, ...` as it iterates over `logFiles` in sorted filename order. Adding an older file (e.g. `u_ex260801.log`) causes its URIs, Services, UAs, and Referers to be assigned IDs `0..K`, shifting all previously assigned IDs from `u_ex260901.log` onward.
- `src/client/tables.ts` (`renderUriTable`, lines 99–108; `renderUaTable`, lines 209–214) and `src/client/worker.ts` (`compileRuleGroups`, lines 1103–1116) currently look up Service and URI rule decisions strictly by numeric `serviceId` and `uriId`, and raw User-Agent decisions in `tables.ts` by `ua:${child.key}`.
- `src/client/app.ts` (`setupWorkerListeners`, lines 337–355) currently receives `hours`, `services`, and `stats` in the `INIT_READY` message from the Web Worker, without reconciling stored `RewriteRuleStore` IDs against the loaded dictionaries.

### Key Decisions
1. **Server-Only Build-Cache Registry (`data/cache/id-registry.json`) Seeded from Existing `data/dictionaries.json`**:
   - *Decision*: Store a persistent ID registry at `data/cache/id-registry.json` containing ordered arrays of canonical keys (`services: string[]`, `uris: string[]`, `userAgents: string[]`, `referers: string[]`) where each element's array index is its permanent integer ID. If `data/cache/id-registry.json` does not exist yet when `preprocess` runs, initialize it from the existing `data/dictionaries.json` before scanning `dailySummaries`.
   - *Rationale*: Storing an ordered `string[]` per dimension in `data/cache/id-registry.json` is compact, fast to load/save in Node, never needs to be sent to the browser, and guarantees that every ID `0..N-1` already in the user's browser today remains identical forever — even when older log files are added to `logs/`.
2. **Dual-Layer Stability (Persistent Build IDs + Client String-Key Self-Healing)**:
   - *Decision*: Combine build-time ID stability (`data/cache/id-registry.json`) with runtime string-key reconciliation (`RewriteRuleStore.reconcileWithDictionaries` + string fallback matching in `CubeQueryEngine` and `FacetTablesRenderer`).
   - *Rationale*: Build-cache persistence ensures zero ID drift during normal log additions and rebuilds; client-side string reconciliation ensures that even if `data/` is regenerated from scratch without a cache or rules are imported across machines, zero browser data is ever lost or mis-targeted.
3. **Non-Destructive Versioned `localStorage` with Automatic Backup Slot**:
   - *Decision*: Wrap `RefererTagStore` and `RewriteRuleStore` storage reads/writes with versioned envelopes (`version: 2`, backward-compatible with `v1`) and write any unparseable payload to `iis_log_viewer_referer_tags_v1_backup` / `iis_log_viewer_rewrite_rules_v1_backup` rather than overwriting without backup.
   - *Rationale*: Protects against data loss from manual `localStorage` edits, partial writes, or schema upgrades across application versions.

### Architecture Diagram
```mermaid
graph LR
  subgraph Build Preprocessor
    OLD[Existing dictionaries.json] -. Seed once .-> REG[data/cache/id-registry.json]
    LOGS[logs/u_ex*.log Old and New] --> CACHE[data/cache/u_ex*.json]
    CACHE --> MERGE[mergeDailyCaches]
    REG <--> MERGE
    MERGE --> DICT[data/dictionaries.json]
    MERGE --> CUBE[data/cube.bin]
  end

  subgraph Browser Client Storage and Engine
    LS_TAGS[localStorage RefererTagStore]
    LS_RULES[localStorage RewriteRuleStore]
    HASH[URL Hash State]
    W[Web Worker CubeQueryEngine]
    RECON[Self-Healing Key Reconciler]
  end

  DICT --> W
  CUBE --> W
  W --> RECON
  LS_RULES <--> RECON
  LS_TAGS <--> RECON
  HASH --> RECON
```

### Data Models / Contracts
```typescript
// Build-cache persistent ID registry stored in data/cache/id-registry.json (not sent to client)
export interface PersistentIdRegistry {
  version: number;
  updatedAt: string;
  services: string[];   // index === serviceId, value === canonical serviceLabel
  uris: string[];       // index === uriId, value === canonical normalizedStem
  userAgents: string[]; // index === uaId, value === raw User-Agent string
  referers: string[];   // index === refererId, value === raw Referer string
}

// Updated in src/types.ts
export interface RuleTargetUserAgent {
  key: string;             // "cat:bot_script" or "ua:123"
  kind: 'category' | 'raw';
  category?: UACategory;
  uaId?: number;
  label: string;
  raw?: string;            // Canonical raw User-Agent string for ID-independent reconciliation
  family?: string;
  decision: RuleDecision;
}

// Added to src/client/ruleBuilder.ts
export interface DictionaryLookupMaps {
  services?: ReadonlyArray<{
    id: number;
    label: string;
    folder: string | null;
    serviceName: string;
    serviceType: string;
  }>;
  uris?: ReadonlyArray<{ id: number; stem: string }>;
  userAgents?: ReadonlyArray<{ id: number; raw: string; display: string; family?: string }>;
  refererTags?: ReadonlyArray<{ id: string; name: string }>;
}

export interface ReconcileResult {
  updatedServices: number;
  updatedUris: number;
  updatedUserAgents: number;
  updatedRefererTags: number;
}
```

### File Structure
- `src/types.ts` — Add `PersistentIdRegistry` interface and optional `raw?: string` on `RuleTargetUserAgent`.
- `src/preprocess.ts` — Implement `loadOrSeedIdRegistry(cacheDir, dataDir)` and `saveIdRegistry(cacheDir, registry)`, and update `mergeDailyCaches()` so all `services`, `uris`, `userAgents`, and `referers` retain their permanent IDs from `data/cache/id-registry.json` regardless of whether older or newer log files are added.
- `src/client/ruleBuilder.ts` — Add `reconcileWithDictionaries(lookup: DictionaryLookupMaps): ReconcileResult` to `RewriteRuleStore`, update `toggleServiceDecision`, `toggleUriDecision`, `toggleUserAgentDecision`, and `toggleRefererTagDecision` to match by both ID and canonical string (`label`, `stem`, `raw`/`label`, `tagName`), and add non-destructive backup preservation (`RULE_STORAGE_BACKUP_KEY`) on storage load.
- `src/client/tags.ts` — Add non-destructive backup preservation (`TAG_STORAGE_BACKUP_KEY`), schema version envelope (`version: 2`, fully backward-compatible with `v1`), and `exportJson()` / `importJson()` helper methods on `RefererTagStore`.
- `src/client/tables.ts` — Update `renderUriTable` and `renderUaTable` so row `[✓ Allow]` / `[✕ Block]` highlights check both numeric ID (`serviceId`, `uriId`, `uaId`) and canonical string (`row.label`), passing `raw` / `label` cleanly to callbacks.
- `src/client/worker.ts` — Update `CubeQueryEngine.compileRuleGroups` (`buildUriMask`, `buildUaMask`) to resolve rule targets by both numeric ID and canonical `service.label` / `uri.stem` / `ua.raw` / `ua.display`, and add a worker message (`RECONCILE_RULES` or include dictionary lookup resolution in `INIT_READY` / worker query) so `RewriteRuleStore` heals any stale IDs on load.
- `src/client/urlState.ts` & `src/client/app.ts` — Add bounds validation for `selectedServiceIds`, `selectedUriIds`, and `selectedUaIds` when restoring URL hashes, and trigger rule reconciliation when the worker initializes.
- `src/tests/runTests.ts`, `FEATURES.md`, `README.md`, `documentation/USER_GUIDE.md`, `documentation/DEVELOPER_GUIDE.md` — Add unit and integration tests for `id-registry.json` stability when prepending older log files, client-side ID reconciliation, and non-destructive `localStorage` upgrades; update documentation.

### Risks & Mitigations
- **First Upgrade After Existing Preprocessing Run**:
  - *Risk*: The user already has `data/dictionaries.json` and browser `localStorage` populated from the current 105 log files, but `data/cache/id-registry.json` does not exist yet.
  - *Mitigation*: `loadOrSeedIdRegistry()` checks for `data/dictionaries.json` when `data/cache/id-registry.json` is absent and seeds all existing `services`, `uris`, `userAgents`, and `referers` in their exact `0..N-1` order before processing any newly added older or newer log files.
- **Deleted Log Files Leaving Unused Dictionary Entries**:
  - *Risk*: If an entry exists in `id-registry.json` from a log file that was later removed from `logs/`, its ID slot `k` must still exist in `dictionaries.json` so subsequent IDs `k+1..N-1` do not shift.
  - *Mitigation*: `mergeDailyCaches()` populates `globalServices`, `globalUris`, `globalUserAgents`, and `globalReferers` for all keys in `id-registry.json` at their permanent index `k`. Entries with 0 matching tuples in `cube.bin` have `count = 0` and are automatically excluded from facet tables while keeping `O(1)` array indexing intact.

# Testing

### Validation Approach
1. **Persistent Build-Cache ID Registry Tests (`src/tests/runTests.ts`)**:
   - **Seeding from Existing `dictionaries.json`**: Verify that when `data/dictionaries.json` exists and `data/cache/id-registry.json` does not, running `loadOrSeedIdRegistry` / `mergeDailyCaches` preserves 100% of existing IDs (`0..N-1`) and writes `data/cache/id-registry.json`.
   - **Adding Older Historical Log Files**: Simulate preprocessing `u_ex260901.log` first, recording all assigned `serviceId`, `uriId`, `uaId`, and `refererId` values, and then adding an **older** log file `u_ex260801.log` containing both brand-new URIs/Services/UAs/Referers and overlapping ones. Verify that every item from `u_ex260901.log` keeps its **exact original integer ID**, while brand-new items from `u_ex260801.log` receive new IDs appended at the end.
2. **Client-Side Self-Healing & Canonical Key Reconciliation Tests (`src/tests/runTests.ts`)**:
   - Create a `RewriteRuleGroup` with Service, URI, raw User-Agent, Referer, and Referer Tag targets whose numeric IDs (`serviceId: 999`, `uriId: 888`, `uaId: 777`, `tagId: 'old_id'`) are intentionally out of sync with a test dictionary, while their canonical strings (`label`, `stem`, `raw`/`label`, `tagName`) match.
   - Verify `RewriteRuleStore.reconcileWithDictionaries()` heals all numeric IDs to match the loaded dictionary, `CubeQueryEngine.evaluateRuleGroupsImpact()` blocks the exact expected requests even before/without manual ID editing, and `FacetTablesRenderer` highlights `[✓ Allow]` / `[✕ Block]` rows accurately.
3. **Non-Destructive `localStorage` Migration & Backup Tests (`src/tests/runTests.ts`)**:
   - Verify `RefererTagStore` and `RewriteRuleStore` load `v1` payloads cleanly without data loss, preserve unknown fields, and save corrupted JSON payloads to `<key>_backup` instead of silently destroying them.

### Key Scenarios
- **Scenario 1: Prepending Older Log Files (`u_ex2608*.log`)**: User adds August 2026 log files before the existing September–December 2026 logs and runs `npm run preprocess`. All existing Service, URI, User-Agent, and Referer IDs remain unchanged; saved Rule Groups, Referer Tags, and `#...` share links continue to match the exact same items.
- **Scenario 2: Cross-Environment Rule & Tag Resilience**: User opens the dashboard against a freshly built dataset where dictionary IDs differ or after classifier metadata updates. `RewriteRuleStore` and `CubeQueryEngine` reconcile Services, URIs, User-Agents, and Referer Tags by canonical string keys so all rules and simulations remain 100% intact.
- **Scenario 3: Application Update & `localStorage` Safety**: User updates the application code; existing `localStorage` tags and rule groups load seamlessly and any malformed storage payload is backed up automatically before recovery.

# Delivery Steps

### ✓ Step 1: Implement Persistent Build-Cache ID Registry in Preprocessor
`src/preprocess.ts` maintains `data/cache/id-registry.json` (seeded from existing `data/dictionaries.json` if present) so that `serviceId`, `uriId`, `uaId`, and `refererId` never shift when older or newer log files are added or when classifier rules are updated.

- Add `PersistentIdRegistry` to `src/types.ts`.
- Implement `loadOrSeedIdRegistry(cacheDir, dataDir)` and `saveIdRegistry(cacheDir, registry)` in `src/preprocess.ts` so existing IDs in `data/dictionaries.json` are seeded on first run and persisted in `data/cache/id-registry.json` (server-side build cache only).
- Update `mergeDailyCaches()` in `src/preprocess.ts` to pre-populate `globalServices`, `globalUris`, `globalUserAgents`, and `globalReferers` in their permanent `id-registry.json` index order and append newly discovered keys at the end regardless of log file chronological order.

### ✓ Step 2: Add Client-Side Canonical Key Reconciliation and Non-Destructive Storage Durability
`RewriteRuleStore`, `RefererTagStore`, `FacetTablesRenderer`, `CubeQueryEngine`, and `LogViewerApp` self-heal and match targets by canonical string keys (`label`, `stem`, `raw`, `tagName`) and protect `localStorage` data with versioned, backup-safe persistence.

- Update `src/client/ruleBuilder.ts` (`RewriteRuleStore`) to store optional `raw` on `RuleTargetUserAgent`, match/toggle targets by both numeric ID and canonical string (`label`, `stem`, `raw`/`label`, `tagName`), implement `reconcileWithDictionaries()`, and back up unparseable `localStorage` payloads to `iis_log_viewer_rewrite_rules_v1_backup`.
- Update `src/client/tags.ts` (`RefererTagStore`) with versioned storage envelopes, automatic backup on corrupted JSON (`iis_log_viewer_referer_tags_v1_backup`), and JSON export/import helpers.
- Update `src/client/tables.ts` (`renderUriTable`, `renderUaTable`), `src/client/worker.ts` (`CubeQueryEngine.compileRuleGroups`), `src/client/urlState.ts`, and `src/client/app.ts` so UI row highlights, worker impact bitmasks, startup rule reconciliation, and URL hash restoration work reliably by both ID and canonical string fallback.
- Rebuild static client bundles (`public/js/bundle.js` and `public/js/worker.js`) via `src/server.ts`.

### ✓ Step 3: Add Automated Stability Tests and Update Documentation
Unit and integration tests verify ID stability when adding older log files, client-side canonical key self-healing, and non-destructive `localStorage` handling, with updated project documentation.

- Add unit and integration tests in `src/tests/runTests.ts` covering `loadOrSeedIdRegistry`, prepending older daily log caches before existing days without shifting IDs, `RewriteRuleStore.reconcileWithDictionaries`, string-fallback matching in `CubeQueryEngine` and `FacetTablesRenderer`, and `localStorage` backup safety.
- Run `npm run preprocess` to generate `data/cache/id-registry.json` seeded from the current `data/dictionaries.json` and verify `npm test` passes completely.
- Update `FEATURES.md`, `README.md`, `documentation/USER_GUIDE.md`, and `documentation/DEVELOPER_GUIDE.md`.