export type UACategory = 'browser' | 'gis' | 'monitoring' | 'bot_script';

export const UA_CATEGORY_LABELS: Record<UACategory, string> = {
  browser: 'Typical Browser',
  gis: 'GIS Client',
  monitoring: 'Monitoring / Health Check',
  bot_script: 'Bots / Scripts',
};

export interface ServiceEntry {
  id: number;
  label: string;        // e.g. "Environment/Fire_Severity_Zones (MapServer)" or "[System] /arcgis/rest/info"
  folder: string | null;
  serviceName: string;
  serviceType: string;  // e.g. "MapServer", "FeatureServer", "ImageServer", "GPServer", "System"
}

export interface UriEntry {
  id: number;
  stem: string;         // Normalized cs-uri-stem, e.g. "/arcgis/rest/directories/arcgisoutput/.../_ags_map*.png"
  serviceId: number;    // Foreign key into ServiceEntry[]
  operation: string;    // e.g. "query", "export", "info", "layer", "output_image", "root", "tile"
  isHealthProbe: boolean;
}

export interface UserAgentEntry {
  id: number;
  raw: string;          // Raw W3C cs(User-Agent) token
  display: string;      // Decoded readable User-Agent string
  category: UACategory;
  family: string;       // e.g. "Chrome", "Edge", "ArcGIS Pro", "Trove", "python-requests", "ELB-HealthChecker"
  isHealthProbe: boolean;
}

export interface RefererEntry {
  id: number;
  raw: string;          // Full cs(Referer) string
  host: string;         // Normalized hostname or "(Direct / None)"
  revLabels: string[];  // Reversed domain labels, e.g. ["gov", "ca", "conservation", "maps"]
  isIpOrSpecial: boolean;
}

export interface DatasetStats {
  totalRequests: number;
  totalBytes: number;
  totalTimeMs: number;
  totalFiles: number;
  totalTuples: number;
  startDate: string;
  endDate: string;
}

export interface DictionariesPayload {
  hours: string[];      // ISO hour strings "2026-09-01T00:00:00Z" .. "2026-12-14T23:00:00Z"
  services: ServiceEntry[];
  uris: UriEntry[];
  userAgents: UserAgentEntry[];
  referers: RefererEntry[];
  statuses: number[];   // e.g. [200, 206, 304, 400, 403, 404, 500]
  stats: DatasetStats;
}

/**
 * Persistent server/build-side ID registry stored in `data/cache/id-registry.json`.
 * Never sent to the browser client. Guarantees that once any Service, normalized URI stem,
 * User-Agent, or Referer string is assigned an integer ID `0..N-1`, that ID remains
 * permanently locked across all future preprocessing runs (even when older historical
 * log files are prepended, files are removed, or classifier metadata is refreshed).
 */
export interface PersistentIdRegistry {
  version: number;
  updatedAt: string;
  services: string[];   // index === serviceId, value === canonical serviceLabel
  uris: string[];       // index === uriId, value === canonical normalizedStem
  userAgents: string[]; // index === uaId, value === raw User-Agent string
  referers: string[];   // index === refererId, value === raw Referer string
}

// Binary Cube Header Constants
export const CUBE_MAGIC = 0x49495343; // "IISC"
export const CUBE_VERSION = 1;
export const CUBE_HEADER_BYTES = 16; // [magic: u32, version: u32, rowCount: u32, reserved: u32]

export type TimezoneMode = 'utc' | 'local' | 'custom';

export interface FilterState {
  startHourIdx: number;
  endHourIdx: number;
  excludeHealthChecks: boolean;
  uriMode: 'service' | 'raw';
  uaMode: 'category' | 'raw';
  refererDepth: number; // 1 = TLD, 2 = ca.gov, 3 = sub.ca.gov, 4 = a.sub.ca.gov, 5 = b.a.sub.ca.gov, 0 = Full Host, -1 = Full URL
  selectedServiceIds: number[];
  selectedUriIds: number[];
  selectedUaCategories: UACategory[];
  selectedUaIds: number[];
  selectedRefererKeys: string[]; // Rolled-up domain key at active depth or raw string
  selectedStatuses: number[];    // Specific status codes (e.g. 200, 404) or status class codes (2, 3, 4, 5 representing 2xx..5xx)
  selectedTagIds?: string[];     // Active Referer Tag IDs filtering the dashboard
  tagFilterKeys?: string[];      // Resolved referer keys for selectedTagIds (used by Worker & RawLogReader)
  taggedRefererKeys?: string[];  // All referer keys present in any tag (used by Worker to compute exact metrics)
  displayTimeZone?: string;      // Resolved IANA timezone for display and Hour-of-Day/Day-of-Week bucketing (defaults to "UTC")
  ruleGroups?: RewriteRuleGroup[]; // Optional IIS URL Rewrite rule groups for live traffic impact simulation
  refererTags?: RefererTag[];      // Optional RefererTag definitions used to expand tag targets during simulation
}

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
  raw?: string;            // Canonical raw User-Agent string for ID-independent reconciliation
  family?: string;
  decision: RuleDecision;
}

export interface RuleTargetReferer {
  key: string;             // e.g. "conservation.ca.gov" or "(Direct / None)"
  decision: RuleDecision;
  headerMode?: RefererHeaderMode; // Optional per-item override; defaults to group.refererHeaderMode
}

export interface RuleTargetRefererTag {
  tagId: string;
  tagName: string;
  decision: RuleDecision;
  headerMode?: RefererHeaderMode; // Optional per-tag override; defaults to group.refererHeaderMode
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

export interface RuleGroupImpactMetrics {
  blockedRequests: number;
  blockedBytes: number;
  matchedScopeRequests: number;
}

export interface RuleImpactSummary {
  totalEvaluatedRequests: number;
  totalEvaluatedBytes: number;
  blockedRequests: number;
  blockedBytes: number;
  blockedPercent: number;
  allowedRequests: number;
  allowedBytes: number;
  byGroupId: Record<string, RuleGroupImpactMetrics>;
}

export interface TaggedRefererItem {
  key: string;             // e.g. "conservation.ca.gov" or "https://maps.conservation.ca.gov/..."
  depthAtTagging: number;  // Depth mode active when tagged (2, 3, 4, 0, -1)
  addedAt: string;         // ISO timestamp
}

export interface RefererTag {
  id: string;              // e.g. "tag_1734300000_1"
  name: string;            // e.g. "Internal Agency", "Public Portal", "Partner"
  color: string;           // Hex color from preset palette
  items: TaggedRefererItem[];
}

export interface RefererTagMatch {
  tagId: string;
  tagName: string;
  color: string;
  isDirect: boolean;       // true if exact key is in tag.items; false if inherited from a parent domain key
  matchedViaKey: string;   // e.g. "conservation.ca.gov"
}

export interface RefererMetricsSummary {
  key: string;
  count: number;
  bytes: number;
  totalTimeMs: number;
  avgTimeMs: number;
  percent: number;
}

export interface FacetRow {
  key: string | number;
  label: string;
  sublabel?: string;
  category?: string;
  count: number;
  bytes: number;
  totalTimeMs: number;
  avgTimeMs: number;
  percent: number;
  isSelected: boolean;
  children?: FacetRow[];
}

export interface TimeSeriesPoint {
  hourIdx: number;
  label: string;
  count: number;
  bytes: number;
  avgTimeMs: number;
}

export interface StatusBreakdownItem {
  status: number;
  count: number;
  bytes: number;
  percent: number;
}

export interface QueryResultPayload {
  totalRequests: number;
  totalBytes: number;
  totalTimeMs: number;
  avgTimeMs: number;
  matchedTuples: number;
  queryElapsedMs: number;
  timeGranularity: 'hour' | 'day';
  timeSeries: TimeSeriesPoint[];
  hourOfDayHistogram: number[];     // 24 buckets (0..23 UTC)
  dayOfWeekHistogram: number[];     // 7 buckets (0=Sun..6=Sat)
  statusBreakdown: StatusBreakdownItem[];
  uriRows: FacetRow[];
  uaRows: FacetRow[];
  refererRows: FacetRow[];
  refererMetricsByKey?: Record<string, RefererMetricsSummary>;
  ruleImpact?: RuleImpactSummary;
  totalDistinctUris: number;
  totalDistinctUas: number;
  totalDistinctReferers: number;
}

export interface RawLogRecord {
  date: string;
  time: string;
  sIp: string;
  method: string;
  uriStem: string;
  uriQuery: string;
  sPort: string;
  username: string;
  cIp: string;
  userAgent: string;
  referer: string;
  status: number;
  substatus: number;
  win32Status: number;
  scBytes: number;
  csBytes: number;
  timeTaken: number;
  serviceLabel: string;
  uaCategory: UACategory;
}

export interface RawLogsApiResponse {
  records: RawLogRecord[];
  scannedLines: number;
  scannedFiles: number;
  hasMore: boolean;
  elapsedMs: number;
}
