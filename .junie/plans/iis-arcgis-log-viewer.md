---
sessionId: session-261215-145124-1814
---

# Requirements

### Overview & Goals
Extend the **ArcGIS Enterprise IIS Log Traffic Viewer** with an interactive **IIS URL Rewrite Rule Builder Mode** that generates ready-to-use IIS `<rewrite><rules>` XML (`403 Forbidden` or allow policies) directly from the traffic data. Users can toggle **Rule Builder Mode**, mark any **URI / ArcGIS Service**, **User-Agent (category or raw string)**, **Referer**, or **Referer Tag** as **`Allow`** or **`Block`**, organize multiple named Rule Groups, choose whether allowed/blocked referers match `HTTP_REFERER`, `HTTP_ORIGIN`, or both, preview live traffic impact (`Blocked 403` vs `Allowed` requests and bandwidth) against the in-memory data cube, and export IIS `web.config` XML, human-readable policy summaries, or JSON backups.

### Scope
#### In Scope
- **Rule Builder Mode Toggle & Clean UI Decluttering**:
  - Add a **🛡️ Rule Builder Mode** toggle button in the top header/toolbar.
  - When Rule Builder Mode is active:
    - Render one-click **`[✓ Allow]`** and **`[✕ Block]`** action pills on rows in the **URIs & ArcGIS Services**, **User-Agents** (both category rows and raw UA rows), and **Referers** facet tables, as well as a quick selector to add saved **Referer Tags** as `Allow` or `Block` targets.
    - **Declutter Referer Tagging Controls**: Hide the inline quick-tagging row (`🏷 Apply Tag` / `+ New Tag`) beneath selected Referer rows and the `🏷 Tags & Export` creation button while in Rule Builder Mode so row interactions stay focused on rule building, while **keeping the Referer Tag Filter strip (`Filter by Tag: ...`) and row tag badges visible** so users can still filter by tag.
  - Display a docked **Rule Builder Tray** at the bottom of the screen summarizing the active Rule Group's `Allow` and `Block` items, live simulated traffic impact (`Would Block: X reqs / Y MB`), quick `Referer / Origin` match mode selector, and a **`Generate Rules / Manage Groups`** button that opens the full Rule Builder Modal.
- **Multi-Rule List (Named Rule Groups) & Intuitive "Allow X if Y unless Z" Synthesis**:
  - Support creating, editing, reordering, enabling/disabling, and deleting multiple named **Rule Groups** (persisted in `localStorage` under `iis_log_viewer_rewrite_rules_v1`).
  - Within each Rule Group, users categorize items into simple **`Allow`** or **`Block`** buckets across three dimensions:
    1. **URIs / ArcGIS Services** (`Target Scope` / `Allow` vs `Explicit Block`).
    2. **Referers & Referer Tags** (`Allow` vs `Block`), with per-group or per-item header matching mode: **`Referer Only` (`{HTTP_REFERER}`)**, **`Origin Only` (`{HTTP_ORIGIN}`)**, or **`Referer or Origin` (both `{HTTP_REFERER}` and `{HTTP_ORIGIN}`)**.
    3. **User-Agents** (`Allow` vs `Block` for categories or specific raw User-Agent strings).
  - Automatically synthesize clean, deterministic IIS URL Rewrite `<rule>` blocks (returning `403 Forbidden` via `<action type="CustomResponse" statusCode="403" subStatusCode="0" statusReason="Forbidden: Blocked by traffic policy" ... />` or `<action type="None" stopProcessing="true" />` for explicit allow rules) that handle combinations like *"Allow traffic to Service X if Referer/Origin is Y, unless User-Agent is Z"* without requiring manual boolean tree construction.
- **Referer Tag Base-URL Expansion**:
  - When a **Referer Tag** (e.g., `Internal Agency` containing `conservation.ca.gov` and `caloes.ca.gov`) is added to a Rule Group's `Allow` or `Block` list, expand the tag into its constituent base domain/URL patterns in the generated IIS XML policy (matching `https?://([a-z0-9-]+\.)*conservation\.ca\.gov(/.*|$)` for `HTTP_REFERER` and `https?://([a-z0-9-]+\.)*conservation\.ca\.gov(:[0-9]+)?$` for `HTTP_ORIGIN`).
- **Safety Toggles & Live Traffic Impact Simulation**:
  - Provide per-rule-group or global safety toggles:
    - **Exempt CORS `OPTIONS` Preflight Requests** (`{REQUEST_METHOD} != OPTIONS`).
    - **Exempt Health-Check Probes** (`ELB-HealthChecker`, `UptimeRobot`, `/arcgis/rest/info/healthCheck`).
    - **Allow Empty / Direct Referer (`-`)** toggle when enforcing a Referer allowlist.
  - Evaluate the active Rule Group (or all enabled Rule Groups) against the active filter window in the Web Worker / client cube engine to show exact simulated counts and bandwidth (`Blocked 403 Requests`, `Blocked %`, `Blocked Bytes`, `Allowed Requests`).
- **IIS `web.config` XML, Policy Summary & JSON Export Modal**:
  - Generate formatted, copy-ready IIS `<system.webServer><rewrite><rules>...</rules></rewrite></system.webServer>` XML with comments explaining each generated rule.
  - Provide one-click **Copy XML**, **Download `web.config` / `.xml`**, **Download Markdown Policy Summary**, and **Export / Import Rule Groups JSON**.

#### Out of Scope
- Directly modifying a live IIS server's `C:\inetpub\wwwroot\web.config` over the network (output is generated in the browser for review, copy, or file download).

### User Stories
- **As a GIS Administrator**, I want to toggle on Rule Builder Mode, click `Allow` on an ArcGIS Service (e.g., `Environment/Fire_Severity_Zones (MapServer)`), click `Allow` on a partner Referer or Referer Tag (`conservation.ca.gov`), and click `Block` on abusive scraper User-Agents (`Trove/1.0`, `python-requests`) so the tool automatically writes the IIS URL Rewrite rules that allow traffic to that service from that referer/origin unless the user agent is blocked.
- **As a Security / Platform Engineer**, I want to specify whether an allowed referer domain should be checked against `HTTP_REFERER`, `HTTP_ORIGIN`, or **both** (`Referer or Origin`), so modern CORS `fetch`/XHR requests from web mapping apps that send `Origin` (or `Referer`) are properly allowed.
- **As a Traffic Analyst**, I want Referer inline tagging buttons hidden while I am in Rule Builder Mode so the Referers table isn't cluttered, while still keeping the Referer Tag filter bar available to slice traffic.
- **As an Operations Engineer**, I want to see a live simulation of how many requests and gigabytes in the current time window would have returned `403 Forbidden` under my rules before deploying them to IIS.

### Functional Requirements
1. **Rule Builder Mode & Clutter-Free Table Actions**:
   - Clicking **🛡️ Rule Builder** in the header toggles `ruleBuilderMode: boolean`.
   - When `ruleBuilderMode === true`:
     - Every row in **URIs & ArcGIS Services**, **User-Agents**, and **Referers** displays compact `[Allow]` and `[Block]` toggle buttons. Clicking `[Allow]` or `[Block]` adds/removes that item in the currently active Rule Group without triggering row cross-filter selection (`ev.stopPropagation()`).
     - In the **Referers** table, the inline quick-tagging sub-row (`<tr class="referer-quick-tag-row">`) and the `🏷 Tags & Export` creation button are hidden to prevent UI clutter, while the `#referer-tag-filter-bar` (tag filter pills) and row tag badges remain visible.
     - A Referer Tag selector in the Rule Builder Tray/Modal (and optional `[Allow]`/`[Block]` actions on tag pills in Rule Builder Mode) lets users add an entire Referer Tag to the active Rule Group.
2. **Multi-Rule Groups & Rule Synthesis Semantics**:
   - Users can maintain multiple named `RewriteRuleGroup` entries (e.g., *"Rule 1: Protect Fire Severity Service"*, *"Rule 2: Block Scraper Bots Globally"*).
   - Each `RewriteRuleGroup` supports two clear policy templates or auto-synthesized behaviors based on the items placed in `Allow` and `Block`:
     - **Explicit Block Rule (`Unless / Deny`)**: If a group has **Blocked URIs/Services**, **Blocked Referers/Tags**, or **Blocked User-Agents**, generate a `<rule>` that returns `403 Forbidden` when the request targets the group's scoped URIs (or `.*` if no URI scope is restricted) AND matches any Blocked UA or Blocked Referer/Origin (unless it matches an explicit Allowed exemption).
     - **Allowlist Enforcement Rule (`Allow X only if Y`)**: If a group has **Allowed Referers/Tags** and/or **Allowed User-Agents** (scoped to the group's **Allowed/Scoped URIs/Services**, or `.*` if global), generate a `<rule>` that returns `403 Forbidden` when a request hits those URIs and does **NOT** match the Allowed Referers/Origins (`negate="true"`) or does **NOT** match the Allowed User-Agents (`negate="true"`).
     - When both are present (e.g., *Allow Service X if Referer is Y, unless User-Agent is Z*), the generator emits the **Unless/Block Rule first** (`stopProcessing="true"`) followed immediately by the **Allowlist Enforcement Rule** (`stopProcessing="true"`), or combines them using `logicalGrouping="MatchAll"` conditions (`{HTTP_USER_AGENT}` matches Z OR `{HTTP_REFERER}` does not match Y -> `403`).
3. **Referer vs. Origin Header Matching (`referer` | `origin` | `both`)**:
   - For Referer/Tag rules, users can choose:
     - **`Referer Only`**: checks `{HTTP_REFERER}`.
     - **`Origin Only`**: checks `{HTTP_ORIGIN}`.
     - **`Both Referer & Origin` (Default Recommended)**:
       - When **Blocking** a domain `D`: block if `{HTTP_REFERER}` matches `D` **OR** `{HTTP_ORIGIN}` matches `D`.
       - When **Allowing** a domain `D` (Allowlist Enforcement): allow if `{HTTP_REFERER}` matches `D` **OR** `{HTTP_ORIGIN}` matches `D` (i.e. in a negated `403` block rule with `logicalGrouping="MatchAll"`, block only when **neither** `{HTTP_REFERER}` nor `{HTTP_ORIGIN}` matches `D`!).
4. **Referer Tag Base-URL Policy Expansion**:
   - When a `RefererTag` is referenced in a rule group, resolve all `tag.items` (e.g. `conservation.ca.gov`, `https://maps.dfg.ca.gov/viewer`) into canonical base domain/URL regex patterns in the generated IIS XML conditions, and annotate the XML comment with the source Tag name and its expanded base URLs.
5. **ArcGIS Service URI Pattern Expansion**:
   - When an ArcGIS Service entry `<Folder>/<Service> (<ServiceType>)` is added in combined service mode, generate a regex matching both the REST endpoint `/arcgis/rest/services/<Folder>/<Service>/<ServiceType>(/.*|$)` and the dynamic output directory `/arcgis/rest/directories/arcgisoutput/<Folder>/<Service>_<ServiceType>(/.*|$)`.
   - When a normalized raw URI stem containing `*` (e.g. `.../_ags_map*.png`) is added, convert `*` to `[^/]*` in the IIS URL regex.

# Technical Design

### Current Implementation
- `src/client/tables.ts` (`FacetTablesRenderer`) renders `renderUriTable`, `renderUaTable`, and `renderRefererTable`. Currently, `renderRefererTable` renders `<tr class="referer-quick-tag-row">` whenever `row.isSelected === true`.
- `src/client/tags.ts` (`RefererTagStore`) stores user-defined Referer Tags in `localStorage` and provides `doesRefererMatchTarget` for exact + subdomain hierarchy matching.
- `src/client/worker.ts` (`CubeQueryEngine`) holds all dictionaries (`services`, `uris`, `userAgents`, `referers`) and typed-array cube columns in memory.
- `src/client/app.ts` (`LogViewerApp`) coordinates UI state, modals, and static bundle modules, which `src/server.ts` (`buildClientBundle`) bundles into `public/js/bundle.js`.

### Key Decisions
1. **Dedicated IIS Rule Builder & Simulator Module (`src/client/ruleBuilder.ts`)**:
   - *Decision*: Create `src/client/ruleBuilder.ts` containing `RewriteRuleStore` (`localStorage` persistence for multi-rule groups), regex pattern compilers for ArcGIS Services, URI stems, User-Agents, Referer/Origin base URLs, and Referer Tags, XML generator (`generateIisRewriteXml`), human-readable policy summary generator (`generatePolicySummaryMarkdown`), and in-memory traffic impact evaluator (`evaluateRuleGroupsImpact`).
   - *Rationale*: Keeps all IIS XML generation, regex escaping, Referer/Origin boolean condition synthesis, and tag base-URL expansion pure, deterministic, and directly unit-testable in `src/tests/runTests.ts`.
2. **Translating "Allow URI X if Referer/Origin Y, unless UA Z" into Clean IIS `<rule>` Elements**:
   - *Decision*: For each enabled `RewriteRuleGroup`, synthesize up to two crisp IIS `<rule>` blocks (or a single rule when only one condition type exists):
     - **Step A — Explicit Deny / "Unless" Rule (`<Group Name> - Block Deny List`)**:
       - `<match url="<Scoped URI Regex or .*>" ignoreCase="true" />`
       - Safeguard conditions (`{REQUEST_METHOD}` != `OPTIONS`, health-check exclusions, and any explicit `Allow` overrides).
       - `<conditions logicalGrouping="MatchAny">`: matches Blocked User-Agents (`{HTTP_USER_AGENT}`) or Blocked Referers/Origins (`{HTTP_REFERER}` / `{HTTP_ORIGIN}`).
       - `<action type="CustomResponse" statusCode="403" subStatusCode="0" statusReason="Forbidden" statusDescription="Blocked by IIS traffic policy" />`
     - **Step B — Allowlist Enforcement Rule (`<Group Name> - Enforce Allowlist`)** (emitted when `allowedReferers`/`allowedTags` or `allowedUas` are non-empty):
       - `<match url="<Scoped URI Regex or .*>" ignoreCase="true" />`
       - For Referer/Origin Allowlist:
         - If `headerMode === 'referer'`: `<add input="{HTTP_REFERER}" pattern="^https?://([a-z0-9-]+\.)*(domain1\.gov|domain2\.gov)(/.*|$)" negate="true" />`
         - If `headerMode === 'origin'`: `<add input="{HTTP_ORIGIN}" pattern="^https?://([a-z0-9-]+\.)*(domain1\.gov|domain2\.gov)(:[0-9]+)?$" negate="true" />`
         - If `headerMode === 'both'`: With `logicalGrouping="MatchAll"`, add **both** negated conditions (`{HTTP_REFERER}` does NOT match allowed pattern **AND** `{HTTP_ORIGIN}` does NOT match allowed pattern). Because of De Morgan's law (`!(RefMatches || OriginMatches) === (!RefMatches && !OriginMatches)`), IIS blocks with `403` **only when neither `Referer` nor `Origin` matches the allowed domain list** — meaning a valid match in **either** `Referer` or `Origin` is allowed through!
       - `<action type="CustomResponse" statusCode="403" subStatusCode="0" statusReason="Forbidden" statusDescription="Origin or Referer not in allowlist" />`
   - *Rationale*: IIS URL Rewrite 2.0 does not support nested AND/OR sub-groups inside a single `<conditions>` block. Using De Morgan's law for `both` (`!Referer && !Origin`) inside `logicalGrouping="MatchAll"` and emitting ordered rules (`Explicit Block` followed by `Enforce Allowlist`) achieves 100% exact boolean semantics in standard IIS URL Rewrite 2.0 without custom modules!
3. **Expanding Referer Tags into Canonical Base URLs**:
   - *Decision*: Provide `expandRefererKeyToBasePattern(key: string)` in `src/client/ruleBuilder.ts` that normalizes any tagged referer entry (whether tagged at Depth 2 `ca.gov`, Depth 3 `conservation.ca.gov`, Full Host `maps.conservation.ca.gov`, or Full URL `https://maps.conservation.ca.gov/app/index.html?id=1`) into its clean base hostname or base URL prefix (`https?://([a-z0-9-]+\.)*conservation\.ca\.gov`), deduplicating overlapping subdomain patterns when a parent domain is already present in the same tag.
   - *Rationale*: Directly satisfies the requirement that Referer Tags used in a policy are written cleanly as base URLs in the generated IIS XML.

### Architecture Diagram
```mermaid
graph LR
  subgraph Facet Tables UI
    T[Toggle Rule Builder Mode]
    R[Row Allow and Block Buttons]
    TF[Tag Filter Bar Kept Visible]
  end

  subgraph Rule Builder Engine
    RS[src/client/ruleBuilder.ts RewriteRuleStore]
    SIM[Traffic Impact Simulator]
    XML[IIS web.config XML Synthesizer]
  end

  subgraph Output and Inspection
    TRAY[Docked Rule Tray and Live Impact]
    MOD[Multi-Rule Manager and XML Modal]
  end

  T --> R
  R --> RS
  RS --> SIM
  SIM --> TRAY
  RS --> XML
  XML --> MOD
```

### Data Models / Contracts
```typescript
// Added to src/types.ts
export type RuleDecision = 'allow' | 'block';
export type RefererHeaderMode = 'both' | 'referer' | 'origin';

export interface RuleTargetService {
  serviceId: number;
  label: string;
  folder: string | null;
  serviceName: string;
  serviceType: string;
  decision: RuleDecision;
}

export interface RuleTargetUri {
  uriId: number;
  stem: string;
  decision: RuleDecision;
}

export interface RuleTargetUserAgent {
  key: string;             // "cat:bot_script" or "ua:123"
  kind: 'category' | 'raw';
  category?: UACategory;
  uaId?: number;
  label: string;
  family?: string;
  decision: RuleDecision;
}

export interface RuleTargetReferer {
  key: string;             // e.g. "conservation.ca.gov" or "(Direct / None)"
  decision: RuleDecision;
  headerMode?: RefererHeaderMode; // Optional override; defaults to group.refererHeaderMode
}

export interface RuleTargetRefererTag {
  tagId: string;
  tagName: string;
  decision: RuleDecision;
  headerMode?: RefererHeaderMode;
}

export interface RewriteRuleGroup {
  id: string;
  name: string;
  enabled: boolean;
  description?: string;
  refererHeaderMode: RefererHeaderMode; // 'both' | 'referer' | 'origin'
  allowEmptyReferer: boolean;           // If true, empty "-" referer is exempted from allowlist blocks
  exemptOptionsRequests: boolean;       // If true, HTTP OPTIONS preflights are not blocked
  exemptHealthChecks: boolean;          // If true, ELB/UptimeRobot health probes are not blocked
  services: RuleTargetService[];
  uris: RuleTargetUri[];
  userAgents: RuleTargetUserAgent[];
  referers: RuleTargetReferer[];
  refererTags: RuleTargetRefererTag[];
  createdAt: string;
  updatedAt: string;
}

export interface RuleImpactSummary {
  totalEvaluatedRequests: number;
  blockedRequests: number;
  blockedBytes: number;
  blockedPercent: number;
  allowedRequests: number;
  allowedBytes: number;
  byGroupId: Record<string, {
    blockedRequests: number;
    blockedBytes: number;
    matchedScopeRequests: number;
  }>;
}
```

### File Structure
- `src/types.ts` — Add `RuleDecision`, `RefererHeaderMode`, `RewriteRuleGroup`, `RuleTarget*` interfaces, and `RuleImpactSummary`.
- `src/client/ruleBuilder.ts` *(new)* — Implement `RewriteRuleStore` (`localStorage` persistence for multi-rule groups), base-URL/regex builders for ArcGIS Services (`rest/services` + `arcgisoutput`), normalized URIs, User-Agent categories/strings, Referers (`HTTP_REFERER`, `HTTP_ORIGIN`, or `both`), and Referer Tags, plus `generateIisRewriteXml`, `generatePolicySummaryMarkdown`, and impact simulation helpers.
- `src/client/worker.ts` — Add rule impact simulation support (`simulateRules` / `ruleGroups` evaluation in `CubeQueryEngine`) so the dashboard can compute exact `Blocked (403)` vs `Allowed` request and byte counts across the active filter window in milliseconds.
- `src/client/tables.ts` — Update `FacetTablesRenderer` (`renderUriTable`, `renderUaTable`, `renderRefererTable`) to accept `ruleBuilderMode: boolean` and current rule group state:
  - When `ruleBuilderMode === true`: render `[✓ Allow]` and `[✕ Block]` buttons on URI/Service rows, UA category & raw rows, and Referer rows; hide the `<tr class="referer-quick-tag-row">` inline tagging bar to prevent UI clutter.
- `src/client/app.ts` — Wire the **🛡️ Rule Builder Mode** toggle, hide `#btn-open-tags-modal` when in Rule Builder Mode (while keeping `#referer-tag-filter-bar` visible), render the docked **Rule Builder Tray** with live impact counts, and manage the **IIS URL Rewrite Rule Generator Modal** (multi-rule group tabs, item chips, Referer/Origin header mode selector, XML preview, Copy/Download actions).
- `src/server.ts` — Add `'ruleBuilder'` to `buildClientBundle` and regenerate `public/js/bundle.js`.
- `public/index.html` & `public/styles.css` — Add the **🛡️ Rule Builder** toggle button in the header, the docked Rule Builder Tray, the IIS Rule Builder Modal markup, and styles for `[Allow]` / `[Block]` pills, rule group tabs, and XML code preview.
- `src/tests/runTests.ts`, `FEATURES.md`, `README.md`, `documentation/USER_GUIDE.md`, `documentation/DEVELOPER_GUIDE.md` — Add unit and integration tests for IIS XML generation, De Morgan `Referer + Origin` condition generation, Referer Tag base-URL expansion, ArcGIS Service + `arcgisoutput` pattern generation, and cube traffic impact simulation; update documentation.

### Risks & Mitigations
- **IIS URL Rewrite Condition Grouping Limitations (No Nested AND/OR)**:
  - *Mitigation*: When allowing a Referer domain across **both** `HTTP_REFERER` and `HTTP_ORIGIN`, a `403` block rule with `logicalGrouping="MatchAll"` uses two negated conditions (`negate="true"` on `{HTTP_REFERER}` AND `negate="true"` on `{HTTP_ORIGIN}`). This guarantees a request is blocked only if *neither* header matches the allowed base URLs. When blocking a Referer across both headers, `logicalGrouping="MatchAny"` blocks if *either* header matches.
- **UI Clutter on Referer Rows**:
  - *Mitigation*: When `ruleBuilderMode` is enabled, `renderRefererTable` suppresses the inline tag assignment row (`referer-quick-tag-row`) and hides the `🏷 Tags & Export` management button, while keeping the Referer Tag filter strip (`#referer-tag-filter-bar`) and row tag badges visible so users can still see and filter by their tags.

# Testing

### Validation Approach
1. **Unit Tests for IIS URL Rewrite XML & Regex Generation (`src/tests/runTests.ts`)**:
   - Verify *"Allow Service X if Referer Y, unless User-Agent Z"* generates ordered IIS `<rule>` blocks with valid XML, proper regex escaping, and `<action type="CustomResponse" statusCode="403" ... />`.
   - Verify `RefererHeaderMode` (`referer`, `origin`, `both`):
     - `referer` emits `{HTTP_REFERER}` condition.
     - `origin` emits `{HTTP_ORIGIN}` condition.
     - `both` emits both `{HTTP_REFERER}` and `{HTTP_ORIGIN}` (using `MatchAll` + `negate="true"` for allowlists, and `MatchAny` for blocklists).
   - Verify Referer Tag expansion converts tagged domains and full URLs (e.g. `conservation.ca.gov`, `https://maps.caloes.ca.gov/app/view`) into clean base-URL regex patterns in the policy XML.
   - Verify ArcGIS Service rule target includes both `/arcgis/rest/services/<Folder>/<Service>/<Type>` and `/arcgis/rest/directories/arcgisoutput/<Folder>/<Service>_<Type>`.
2. **Cube Impact Simulation & UI Rendering Tests (`src/tests/runTests.ts`)**:
   - Verify evaluating a `RewriteRuleGroup` against the test `CubeQueryEngine` accurately computes `blockedRequests`, `blockedBytes`, and `allowedRequests`.
   - Verify `renderRefererTable` hides `.referer-quick-tag-row` when `ruleBuilderMode` is `true` and shows `[Allow]` / `[Block]` buttons on rows.

### Key Scenarios
- **Scenario 1: Allow Service X if Referer/Origin is Y, Unless User-Agent is Z**: User toggles Rule Builder Mode, clicks `Allow` on `Environment/Fire_Severity_Zones (MapServer)`, clicks `Allow` on `conservation.ca.gov` (with `Referer or Origin` selected), and clicks `Block` on `Trove/1.0`. The generated IIS XML blocks `Trove/1.0` with `403` and blocks any request to `Fire_Severity_Zones` where neither `HTTP_REFERER` nor `HTTP_ORIGIN` matches `*.conservation.ca.gov`.
- **Scenario 2: Using a Referer Tag in a Policy**: User assigns the `Internal Agency` tag as `Allow` in a Rule Group; the generated XML expands the tag's items into clean base-URL regex patterns (`https?://([a-z0-9-]+\.)*(conservation\.ca\.gov|caloes\.ca\.gov)...`).
- **Scenario 3: Clutter-Free Rule Builder Mode**: Entering Rule Builder Mode hides the inline `Apply Tag` bar and `Tags & Export` button on Referers while keeping the `Filter by Tag` strip active, and displays the docked Rule Builder Tray with live `Would Block: X requests` metrics.

# Delivery Steps

### ✓ Step 1: Implement IIS URL Rewrite Rule Store, Regex/XML Synthesizer, and Cube Impact Simulator
A dedicated `src/client/ruleBuilder.ts` module and Web Worker simulator manage multi-rule groups, expand Referer Tags and ArcGIS Services into base URL/URI regex patterns, support `HTTP_REFERER` / `HTTP_ORIGIN` / `both` matching, and compute exact blocked vs. allowed traffic metrics.

- Extend `src/types.ts` with `RuleDecision`, `RefererHeaderMode`, `RewriteRuleGroup`, `RuleTargetService`, `RuleTargetUri`, `RuleTargetUserAgent`, `RuleTargetReferer`, `RuleTargetRefererTag`, and `RuleImpactSummary`.
- Create `src/client/ruleBuilder.ts` implementing `RewriteRuleStore` (`localStorage` persistence for named rule groups), `expandRefererKeyToBasePattern` (normalizing tagged domains and full URLs into clean base-URL regexes), ArcGIS Service (`rest/services` + `arcgisoutput`) and URI stem regex builders, `generateIisRewriteXml` (handling explicit `403` blocks, allowlist enforcement with De Morgan `Referer + Origin` conditions, CORS `OPTIONS` and health-check exemptions), and `generatePolicySummaryMarkdown`.
- Update `src/client/worker.ts` (`CubeQueryEngine`) to evaluate active `RewriteRuleGroup[]` against the filtered hourly cube and return `RuleImpactSummary` (`blockedRequests`, `blockedBytes`, `allowedRequests`, and per-group breakdown).
- Update `src/server.ts` (`buildClientBundle`) to bundle `ruleBuilder` into `public/js/bundle.js`.

### ✓ Step 2: Add Rule Builder Mode Toggle, Row Allow/Block Controls, Decluttered Referer View, and Docked Rule Tray
Toggling Rule Builder Mode displays one-click `[Allow]` and `[Block]` buttons on URI/Service, User-Agent, and Referer rows, hides Referer inline tagging clutter while preserving Tag Filter pills, and shows a docked Rule Builder Tray with live traffic impact.

- Update `src/client/tables.ts` (`renderUriTable`, `renderUaTable`, `renderRefererTable`) to render `[✓ Allow]` and `[✕ Block]` action pills when `ruleBuilderMode` is active, and suppress `.referer-quick-tag-row` in `renderRefererTable` during Rule Builder Mode while keeping row tag badges intact.
- Update `public/index.html`, `public/styles.css`, and `src/client/app.ts` to add the **🛡️ Rule Builder** toggle button in the top bar, hide `#btn-open-tags-modal` while in Rule Builder Mode (keeping `#referer-tag-filter-bar` active), and render the docked **Rule Builder Tray** showing active Rule Group selector, Allow/Block item counts, Referer Tag quick-add selector, `Referer / Origin / Both` toggle, and live simulated `Blocked (403)` request/bandwidth counters.

### ✓ Step 3: Build Multi-Rule Manager & IIS XML Export Modal, Automated Tests, and Documentation
A full Rule Builder Modal lets users manage multiple named Rule Groups, customize Referer/Origin header modes and safety toggles, preview and copy/download IIS `web.config` XML or Markdown/JSON summaries, verified by unit and integration tests.

- Add the **IIS URL Rewrite Rule Builder Modal** in `public/index.html`, `public/styles.css`, and `src/client/app.ts` with multi-rule group tabs, categorized `Allow` and `Block` item chips (with per-referer `Referer` / `Origin` / `Both` selector), safety checkboxes (`Exempt OPTIONS`, `Exempt Health Checks`, `Allow Empty Referer`), live XML preview, and **Copy XML**, **Download `web.config`**, **Download Policy Summary (`.md`)**, and **Export/Import JSON** buttons.
- Add unit and integration tests in `src/tests/runTests.ts` covering `RewriteRuleStore`, `expandRefererKeyToBasePattern` for Referer Tags, `generateIisRewriteXml` across `referer` / `origin` / `both` modes and *"Allow X if Y unless Z"* combinations, UI clutter suppression in `renderRefererTable`, and `CubeQueryEngine` rule impact simulation.
- Update `FEATURES.md`, `README.md`, `documentation/USER_GUIDE.md`, and `documentation/DEVELOPER_GUIDE.md`.