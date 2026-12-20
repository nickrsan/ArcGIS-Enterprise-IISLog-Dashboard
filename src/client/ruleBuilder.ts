import type {
  RefererHeaderMode,
  RefererTag,
  RewriteRuleGroup,
  RuleDecision,
  RuleImpactSummary,
  RuleTargetReferer,
  RuleTargetRefererTag,
  RuleTargetService,
  RuleTargetUri,
  RuleTargetUserAgent,
  UACategory,
} from '../types';
import {
  doesRefererMatchTarget,
  extractCandidateHost,
  normalizeRefererKey,
  TagStorageAdapter,
} from './tags';

const UA_CATEGORY_LABELS: Record<UACategory, string> = {
  browser: 'Typical Browser',
  gis: 'GIS Client',
  monitoring: 'Monitoring / Health Check',
  bot_script: 'Bots / Scripts',
};

/**
 * Browser localStorage key used to persist user-created IIS URL Rewrite Rule Groups.
 */
export const RULE_STORAGE_KEY = 'iis_log_viewer_rewrite_rules_v1';

/**
 * Backup localStorage key where raw payload is preserved if `RULE_STORAGE_KEY`
 * ever fails JSON parsing or contains an unrecognized schema during an upgrade.
 */
export const RULE_STORAGE_BACKUP_KEY = 'iis_log_viewer_rewrite_rules_v1_backup';

export const RULE_STORAGE_SCHEMA_VERSION = 2;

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

/**
 * Escapes characters that have special meaning in regular expressions.
 */
export function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Escapes special characters for safe inclusion in XML attribute values and comments.
 */
export function escapeXmlAttr(value: string): string {
  return (value || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Sanitizes text for inclusion inside an XML `<!-- ... -->` comment (prevents `--`).
 */
export function sanitizeXmlComment(text: string): string {
  return (text || '').replace(/--+/g, '-').trim();
}

/**
 * Represents a normalized base-URL pattern derived from a Referer domain, host, or full URL.
 */
export interface ExpandedRefererBasePattern {
  sourceKey: string;
  isDirectEmpty: boolean;
  baseHost: string;
  baseUrl: string;
  isIpLiteral: boolean;
  hostRegexFragment: string;
  refererRegex: string;
  originRegex: string;
}

/**
 * Checks whether a hostname is an IPv4 or IPv6 literal.
 */
function isIpHost(host: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    return true;
  }
  return host.startsWith('[') || host.includes(':');
}

/**
 * Expands any referer rollup key, hostname, or full URL (e.g. `conservation.ca.gov`,
 * `https://maps.conservation.ca.gov/viewer/index.html?id=1`, `http://32.185.201.223/app`)
 * into its canonical base URL (`https://conservation.ca.gov`) and IIS regular expressions
 * for `{HTTP_REFERER}` and `{HTTP_ORIGIN}`.
 */
export function expandRefererKeyToBasePattern(refererKeyOrUrl: string): ExpandedRefererBasePattern {
  const norm = normalizeRefererKey(refererKeyOrUrl);
  if (norm === '(direct / none)' || norm === '-') {
    return {
      sourceKey: refererKeyOrUrl,
      isDirectEmpty: true,
      baseHost: '',
      baseUrl: '(Direct / Empty Referer)',
      isIpLiteral: false,
      hostRegexFragment: '^(-|)$',
      refererRegex: '^(-|)$',
      originRegex: '^(-|)$',
    };
  }

  const baseHost = extractCandidateHost(norm);
  if (!baseHost || baseHost === '(direct / none)') {
    return {
      sourceKey: refererKeyOrUrl,
      isDirectEmpty: true,
      baseHost: '',
      baseUrl: '(Direct / Empty Referer)',
      isIpLiteral: false,
      hostRegexFragment: '^(-|)$',
      refererRegex: '^(-|)$',
      originRegex: '^(-|)$',
    };
  }

  const ipLiteral = isIpHost(baseHost);
  const escapedHost = escapeRegexLiteral(baseHost);

  // Non-IP domains match both the base domain and any subdomain prefix (e.g. *.conservation.ca.gov)
  const hostRegexFragment = ipLiteral
    ? escapedHost
    : `([a-z0-9-]+\\.)*${escapedHost}`;

  // Preserve http:// display for explicit http:// IP literals; otherwise canonicalize to https://<baseHost>
  const explicitHttpIp = ipLiteral && norm.startsWith('http://');
  const baseUrl = `${explicitHttpIp ? 'http' : 'https'}://${baseHost}`;

  return {
    sourceKey: refererKeyOrUrl,
    isDirectEmpty: false,
    baseHost,
    baseUrl,
    isIpLiteral: ipLiteral,
    hostRegexFragment,
    refererRegex: `^https?://${hostRegexFragment}(:[0-9]+)?(/.*|$)`,
    originRegex: `^https?://${hostRegexFragment}(:[0-9]+)?$`,
  };
}

/**
 * Expands a list of referer keys (or a `RefererTag`'s items) into deduplicated
 * canonical base-URL patterns. If both a parent domain (e.g. `conservation.ca.gov`)
 * and one of its subdomains (e.g. `https://maps.conservation.ca.gov/app`) are present,
 * the parent domain's base pattern already covers the subdomain and is deduplicated.
 */
export function expandRefererKeysToBasePatterns(
  keys: readonly string[]
): ExpandedRefererBasePattern[] {
  const rawExpanded = keys.map((k) => expandRefererKeyToBasePattern(k));
  const uniqueByHost: ExpandedRefererBasePattern[] = [];
  const seenHosts = new Set<string>();
  let hasDirect = false;

  for (const item of rawExpanded) {
    if (item.isDirectEmpty) {
      if (!hasDirect) {
        hasDirect = true;
        uniqueByHost.push(item);
      }
      continue;
    }
    if (!seenHosts.has(item.baseHost)) {
      seenHosts.add(item.baseHost);
      uniqueByHost.push(item);
    }
  }

  // Deduplicate child subdomains when a parent domain is already present in the same set
  const deduplicated: ExpandedRefererBasePattern[] = [];
  for (const candidate of uniqueByHost) {
    if (candidate.isDirectEmpty || candidate.isIpLiteral) {
      deduplicated.push(candidate);
      continue;
    }
    const coveredByParent = uniqueByHost.some(
      (other) =>
        !other.isDirectEmpty &&
        !other.isIpLiteral &&
        other.baseHost !== candidate.baseHost &&
        doesRefererMatchTarget(candidate.baseHost, other.baseHost).matched
    );
    if (!coveredByParent) {
      deduplicated.push(candidate);
    }
  }

  return deduplicated;
}

/**
 * Expands all items inside a `RefererTag` into clean canonical base-URL patterns
 * for use in IIS URL Rewrite policies.
 */
export function expandRefererTagToBasePatterns(
  tag: Pick<RefererTag, 'id' | 'name' | 'items'>
): ExpandedRefererBasePattern[] {
  return expandRefererKeysToBasePatterns(tag.items.map((it) => it.key));
}

/**
 * Combines multiple `ExpandedRefererBasePattern` items into a single compact IIS regex
 * for `{HTTP_REFERER}` and `{HTTP_ORIGIN}`.
 */
export function buildCombinedRefererAndOriginRegex(
  patterns: readonly ExpandedRefererBasePattern[],
  includeEmptyDirect: boolean = false
): {
  refererPattern: string;
  originPattern: string;
  baseUrls: string[];
} {
  const domainPatterns = patterns.filter((p) => !p.isDirectEmpty);
  const hasDirect = includeEmptyDirect || patterns.some((p) => p.isDirectEmpty);

  const subCapableHosts: string[] = [];
  const exactIpHosts: string[] = [];
  const baseUrls: string[] = [];

  for (const p of domainPatterns) {
    baseUrls.push(p.baseUrl);
    if (p.isIpLiteral) {
      exactIpHosts.push(escapeRegexLiteral(p.baseHost));
    } else {
      subCapableHosts.push(escapeRegexLiteral(p.baseHost));
    }
  }

  const hostBranches: string[] = [];
  if (subCapableHosts.length === 1) {
    hostBranches.push(`([a-z0-9-]+\\.)*${subCapableHosts[0]}`);
  } else if (subCapableHosts.length > 1) {
    hostBranches.push(`([a-z0-9-]+\\.)*(${subCapableHosts.join('|')})`);
  }
  if (exactIpHosts.length === 1) {
    hostBranches.push(exactIpHosts[0]);
  } else if (exactIpHosts.length > 1) {
    hostBranches.push(`(${exactIpHosts.join('|')})`);
  }

  if (hostBranches.length === 0) {
    return {
      refererPattern: '^(-|)$',
      originPattern: '^(-|)$',
      baseUrls: hasDirect ? ['(Direct / Empty Referer)'] : [],
    };
  }

  const combinedHostGroup =
    hostBranches.length === 1 ? hostBranches[0] : `(${hostBranches.join('|')})`;

  const refUrlPart = `https?://${combinedHostGroup}(:[0-9]+)?(/.*|$)`;
  const origUrlPart = `https?://${combinedHostGroup}(:[0-9]+)?`;

  const refererPattern = hasDirect ? `^(${refUrlPart}|-|)$` : `^${refUrlPart}`;
  const originPattern = hasDirect ? `^(${origUrlPart}|-|)$` : `^${origUrlPart}$`;

  if (hasDirect && !baseUrls.includes('(Direct / Empty Referer)')) {
    baseUrls.push('(Direct / Empty Referer)');
  }

  return {
    refererPattern,
    originPattern,
    baseUrls,
  };
}

/**
 * Builds an IIS URL Rewrite regex matching an ArcGIS Enterprise Service across both
 * its REST/SOAP service endpoints (`/arcgis/rest/services/...`) and its dynamic output
 * directory (`/arcgis/rest/directories/arcgisoutput/...`).
 */
export function buildServiceUriRegex(
  service: Pick<RuleTargetService, 'folder' | 'serviceName' | 'serviceType' | 'label'>
): string {
  if (service.serviceType === 'System') {
    const cleanPath = service.serviceName.replace(/^\/+/, '');
    if (!cleanPath || cleanPath === '/') {
      return '^/?$';
    }
    return `^/?${escapeRegexLiteral(cleanPath)}(/.*|$)`;
  }

  const folderPrefix = service.folder ? `${escapeRegexLiteral(service.folder)}/` : '';
  const escapedName = escapeRegexLiteral(service.serviceName);
  const escapedType = escapeRegexLiteral(service.serviceType);

  const restBranch = `(rest/)?services/${folderPrefix}${escapedName}/${escapedType}`;
  const outputBranch = `rest/directories/arcgisoutput/${folderPrefix}${escapedName}_${escapedType}`;

  return `^/?arcgis/(${restBranch}|${outputBranch})(/.*|$)`;
}

/**
 * Builds an IIS URL Rewrite `<match url="...">` regex from a normalized URI stem
 * (converting `*` wildcards such as `_ags_map*.png` or `/tile/{z}/{y}/{x}` to `[^/]*`).
 */
export function buildUriStemRegex(stem: string): string {
  const trimmed = (stem || '').trim();
  if (!trimmed || trimmed === '/') {
    return '^/?$';
  }
  const withoutLeadingSlash = trimmed.replace(/^\/+/, '');
  const segments = withoutLeadingSlash.split('*').map((part) => escapeRegexLiteral(part));
  const wildcardConverted = segments.join('[^/]*');

  // If the stem ends with a file extension (e.g. .png, .json, .pbf), match to end of path; otherwise allow subpaths
  if (/\.[a-z0-9]{2,5}$/i.test(withoutLeadingSlash)) {
    return `^/?${wildcardConverted}$`;
  }
  return `^/?${wildcardConverted}(/.*|$)`;
}

/**
 * Builds a single combined IIS `<match url="...">` regex from a list of target
 * ArcGIS Services and normalized URI stems. Returns `.*` if both lists are empty.
 */
export function buildCombinedScopeUriRegex(
  services: readonly RuleTargetService[],
  uris: readonly RuleTargetUri[]
): string {
  const branches: string[] = [];

  for (const srv of services) {
    branches.push(buildServiceUriRegex(srv));
  }
  for (const u of uris) {
    branches.push(buildUriStemRegex(u.stem));
  }

  if (branches.length === 0) {
    return '.*';
  }
  if (branches.length === 1) {
    return branches[0];
  }

  // Strip outer ^/? from branches when possible to keep combined regex concise and readable
  const stripped = branches.map((b) => b.replace(/^\^\/\?/, ''));
  return `^/?(${stripped.join('|')})`;
}

/**
 * Default IIS regex patterns for the four high-level User-Agent categories.
 */
export const UA_CATEGORY_IIS_REGEX: Record<UACategory, string> = {
  bot_script:
    '(Trove|python-requests|python-urllib|DeedloreReports|curl|wget|aiohttp|httpx|axios|Go-http-client|Java/|Scrapy|bot|crawler|spider|headless|^-$|^$)',
  gis: '(ArcGIS|ArcMap|ArcCatalog|QGIS|GDAL|OGR|FME|GeoServer|MapInfo)',
  monitoring:
    '(ELB-HealthChecker|UptimeRobot|Pingdom|Datadog|NewRelic|Nagios|Zabbix|StatusCake|Site24x7)',
  browser: 'Mozilla/5\\.0.*(Chrome|CriOS|Edg|Firefox|FxiOS|Safari)',
};

/**
 * Converts a single `RuleTargetUserAgent` (category or raw UA string) into an IIS
 * `{HTTP_USER_AGENT}` regex fragment.
 */
export function buildUserAgentTargetRegex(target: RuleTargetUserAgent): string {
  if (target.kind === 'category' && target.category) {
    return UA_CATEGORY_IIS_REGEX[target.category] || escapeRegexLiteral(target.label);
  }
  const rawLabel = (target.raw || target.label || '').trim();
  if (!rawLabel || rawLabel === '-' || rawLabel.toLowerCase() === '(empty / none)') {
    return '^(-|)$';
  }
  // Escape regex metacharacters and allow '+' or ' ' interchangeably for W3C vs HTTP header spaces
  return escapeRegexLiteral(rawLabel).replace(/(\\\+|\s)+/g, '[ +]');
}

/**
 * Combines multiple `RuleTargetUserAgent` items into a single IIS `{HTTP_USER_AGENT}` regex.
 */
export function buildCombinedUserAgentRegex(targets: readonly RuleTargetUserAgent[]): string {
  if (targets.length === 0) return '';
  const parts = targets.map((t) => buildUserAgentTargetRegex(t)).filter(Boolean);
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];
  return `(${parts.join('|')})`;
}

/**
 * Internal helper that resolves all Referer and RefererTag targets with a given `decision`
 * (`'allow'` or `'block'`), grouped by effective `RefererHeaderMode` (`'both'`, `'referer'`, `'origin'`).
 */
export function resolveGroupRefererPatternsByMode(
  group: RewriteRuleGroup,
  decision: RuleDecision,
  allTags: readonly RefererTag[]
): {
  byMode: Record<RefererHeaderMode, ExpandedRefererBasePattern[]>;
  tagComments: string[];
} {
  const byMode: Record<RefererHeaderMode, ExpandedRefererBasePattern[]> = {
    both: [],
    referer: [],
    origin: [],
  };
  const rawKeysByMode: Record<RefererHeaderMode, string[]> = {
    both: [],
    referer: [],
    origin: [],
  };
  const tagComments: string[] = [];

  for (const ref of group.referers) {
    if (ref.decision !== decision) continue;
    const mode: RefererHeaderMode = ref.headerMode || group.refererHeaderMode || 'both';
    rawKeysByMode[mode].push(ref.key);
  }

  const tagMap = new Map<string, RefererTag>();
  for (const t of allTags) {
    tagMap.set(t.id, t);
  }

  for (const tagRef of group.refererTags) {
    if (tagRef.decision !== decision) continue;
    const mode: RefererHeaderMode = tagRef.headerMode || group.refererHeaderMode || 'both';
    const tagObj =
      tagMap.get(tagRef.tagId) ||
      allTags.find((t) => t.name.toLowerCase() === tagRef.tagName.toLowerCase());
    if (tagObj && tagObj.items.length > 0) {
      const expanded = expandRefererTagToBasePatterns(tagObj);
      const baseUrls = expanded.map((e) => e.baseUrl).join(', ');
      tagComments.push(
        `Tag "${tagObj.name}" (${decision.toUpperCase()}, mode=${mode}) expanded to base URLs: ${baseUrls}`
      );
      for (const item of tagObj.items) {
        rawKeysByMode[mode].push(item.key);
      }
    } else {
      tagComments.push(
        `Tag "${tagRef.tagName}" (${decision.toUpperCase()}, mode=${mode}) [no items found in tag]`
      );
    }
  }

  for (const mode of ['both', 'referer', 'origin'] as RefererHeaderMode[]) {
    if (rawKeysByMode[mode].length > 0) {
      byMode[mode] = expandRefererKeysToBasePatterns(rawKeysByMode[mode]);
    }
  }

  return { byMode, tagComments };
}

/**
 * Generates ready-to-use IIS URL Rewrite `<system.webServer><rewrite><rules>` XML
 * from the provided `RewriteRuleGroup` list and `RefererTag` definitions.
 *
 * Key synthesis capabilities:
 * - Translates *"Allow Service/URI X if Referer/Origin is Y, unless User-Agent is Z"* into
 *   ordered IIS `<rule>` blocks with `<action type="CustomResponse" statusCode="403" ... />`.
 * - Supports `RefererHeaderMode`:
 *   - `'referer'`: matches `{HTTP_REFERER}`
 *   - `'origin'`: matches `{HTTP_ORIGIN}`
 *   - `'both'`: matches `{HTTP_REFERER}` OR `{HTTP_ORIGIN}` (using `MatchAny` when blocking,
 *     and De Morgan's Law `MatchAll` + `negate="true"` on both headers when enforcing an allowlist
 *     so requests matching *either* `Referer` or `Origin` are allowed through!).
 * - Expands Referer Tags into canonical base-URL patterns (`https?://([a-z0-9-]+\.)*domain\.gov...`).
 */
export function generateIisRewriteXml(
  groups: readonly RewriteRuleGroup[],
  allTags: readonly RefererTag[] = [],
  options: { includeWebConfigWrapper?: boolean } = {}
): string {
  const includeWrapper = options.includeWebConfigWrapper !== false;
  const enabledGroups = groups.filter((g) => g.enabled);

  const lines: string[] = [];
  if (includeWrapper) {
    lines.push('<?xml version="1.0" encoding="UTF-8"?>');
    lines.push('<configuration>');
    lines.push('  <system.webServer>');
    lines.push('    <rewrite>');
    lines.push('      <rules>');
  } else {
    lines.push('<rules>');
  }

  const indent = includeWrapper ? '        ' : '  ';
  let emittedRuleCount = 0;

  for (const group of enabledGroups) {
    const allowedServices = group.services.filter((s) => s.decision === 'allow');
    const blockedServices = group.services.filter((s) => s.decision === 'block');
    const allowedUris = group.uris.filter((u) => u.decision === 'allow');
    const blockedUris = group.uris.filter((u) => u.decision === 'block');

    const allowedUas = group.userAgents.filter((u) => u.decision === 'allow');
    const blockedUas = group.userAgents.filter((u) => u.decision === 'block');

    const allowRefResolved = resolveGroupRefererPatternsByMode(group, 'allow', allTags);
    const blockRefResolved = resolveGroupRefererPatternsByMode(group, 'block', allTags);

    const hasAllowedRefs =
      allowRefResolved.byMode.both.length > 0 ||
      allowRefResolved.byMode.referer.length > 0 ||
      allowRefResolved.byMode.origin.length > 0;
    const hasBlockedRefs =
      blockRefResolved.byMode.both.length > 0 ||
      blockRefResolved.byMode.referer.length > 0 ||
      blockRefResolved.byMode.origin.length > 0;

    const hasUaOrRefConditions =
      allowedUas.length > 0 ||
      blockedUas.length > 0 ||
      hasAllowedRefs ||
      hasBlockedRefs;

    const totalTargets =
      group.services.length +
      group.uris.length +
      group.userAgents.length +
      group.referers.length +
      group.refererTags.length;

    if (totalTargets === 0) {
      continue;
    }

    lines.push(`${indent}<!-- ===================================================================== -->`);
    lines.push(`${indent}<!-- Rule Group: ${sanitizeXmlComment(group.name)} -->`);
    if (group.description) {
      lines.push(`${indent}<!-- Description: ${sanitizeXmlComment(group.description)} -->`);
    }
    for (const tc of [...allowRefResolved.tagComments, ...blockRefResolved.tagComments]) {
      lines.push(`${indent}<!-- ${sanitizeXmlComment(tc)} -->`);
    }

    // Determine primary URI scope for UA/Referer rules:
    // - If Allowed Services/URIs are present, they define the target URI scope.
    // - Else if Blocked Services/URIs are present AND there are UA/Referer conditions, scope to those Blocked Services/URIs.
    // - Otherwise scope is global (".*").
    const hasAllowedScope = allowedServices.length > 0 || allowedUris.length > 0;
    const hasBlockedScope = blockedServices.length > 0 || blockedUris.length > 0;

    const primaryScopeRegex = hasAllowedScope
      ? buildCombinedScopeUriRegex(allowedServices, allowedUris)
      : hasBlockedScope && hasUaOrRefConditions
        ? buildCombinedScopeUriRegex(blockedServices, blockedUris)
        : '.*';

    // 1. If the group has explicitly Blocked Services/URIs AND either:
    //    (a) no UA/Referer conditions exist, OR
    //    (b) Allowed Services/URIs are also present (so Blocked Services/URIs are unconditional blocks)
    if (hasBlockedScope && (!hasUaOrRefConditions || hasAllowedScope)) {
      const blockedUriRegex = buildCombinedScopeUriRegex(blockedServices, blockedUris);
      const ruleName = `${group.name} - Block Restricted Endpoints`;
      lines.push(`${indent}<rule name="${escapeXmlAttr(ruleName)}" stopProcessing="true">`);
      lines.push(`${indent}  <match url="${escapeXmlAttr(blockedUriRegex)}" ignoreCase="true" />`);

      const safeguardConds = buildSafeguardConditionsXml(group, allowedUas);
      if (safeguardConds.length > 0) {
        lines.push(`${indent}  <conditions logicalGrouping="MatchAll">`);
        for (const c of safeguardConds) {
          lines.push(`${indent}    ${c}`);
        }
        lines.push(`${indent}  </conditions>`);
      }

      lines.push(
        `${indent}  <action type="CustomResponse" statusCode="403" subStatusCode="0" statusReason="Forbidden: Endpoint blocked by policy" statusDescription="Access to this endpoint is blocked by IIS traffic policy." />`
      );
      lines.push(`${indent}</rule>`);
      emittedRuleCount++;
    }

    // 2. Step A — Explicit Block / "Unless" Rule (Blocked User-Agents and/or Blocked Referers/Origins)
    if (blockedUas.length > 0 || hasBlockedRefs) {
      const denyConditions: string[] = [];

      if (blockedUas.length > 0) {
        const uaRegex = buildCombinedUserAgentRegex(blockedUas);
        if (uaRegex) {
          denyConditions.push(
            `<add input="{HTTP_USER_AGENT}" pattern="${escapeXmlAttr(uaRegex)}" ignoreCase="true" />`
          );
        }
      }

      for (const mode of ['both', 'referer', 'origin'] as RefererHeaderMode[]) {
        const patterns = blockRefResolved.byMode[mode];
        if (patterns.length === 0) continue;
        const combined = buildCombinedRefererAndOriginRegex(patterns, false);
        if (mode === 'referer' || mode === 'both') {
          denyConditions.push(
            `<add input="{HTTP_REFERER}" pattern="${escapeXmlAttr(combined.refererPattern)}" ignoreCase="true" />`
          );
        }
        if (mode === 'origin' || mode === 'both') {
          denyConditions.push(
            `<add input="{HTTP_ORIGIN}" pattern="${escapeXmlAttr(combined.originPattern)}" ignoreCase="true" />`
          );
        }
      }

      if (denyConditions.length > 0) {
        const ruleName = `${group.name} - Block Deny List`;
        lines.push(`${indent}<rule name="${escapeXmlAttr(ruleName)}" stopProcessing="true">`);
        lines.push(`${indent}  <match url="${escapeXmlAttr(primaryScopeRegex)}" ignoreCase="true" />`);
        lines.push(`${indent}  <conditions logicalGrouping="MatchAny">`);
        for (const cond of denyConditions) {
          lines.push(`${indent}    ${cond}`);
        }
        lines.push(`${indent}  </conditions>`);
        lines.push(
          `${indent}  <action type="CustomResponse" statusCode="403" subStatusCode="0" statusReason="Forbidden: Blocked by traffic policy" statusDescription="Request matched blocked User-Agent, Referer, or Origin policy." />`
        );
        lines.push(`${indent}</rule>`);
        emittedRuleCount++;
      }
    }

    // 3. Step B — Referer / Origin Allowlist Enforcement Rule ("Allow X only if Referer/Origin is Y")
    if (hasAllowedRefs) {
      const ruleName = `${group.name} - Enforce Referer and Origin Allowlist`;
      lines.push(`${indent}<rule name="${escapeXmlAttr(ruleName)}" stopProcessing="true">`);
      lines.push(`${indent}  <match url="${escapeXmlAttr(primaryScopeRegex)}" ignoreCase="true" />`);
      lines.push(`${indent}  <conditions logicalGrouping="MatchAll">`);

      const safeguards = buildSafeguardConditionsXml(group, []);
      for (const s of safeguards) {
        lines.push(`${indent}    ${s}`);
      }

      // Emit negated conditions for each active RefererHeaderMode bucket.
      // Note: For 'both', emitting negate="true" on {HTTP_REFERER} AND negate="true" on {HTTP_ORIGIN}
      // inside logicalGrouping="MatchAll" implements De Morgan's Law:
      // Block (403) ONLY when NEITHER HTTP_REFERER NOR HTTP_ORIGIN matches the allowed base URLs.
      for (const mode of ['both', 'referer', 'origin'] as RefererHeaderMode[]) {
        const patterns = allowRefResolved.byMode[mode];
        if (patterns.length === 0) continue;
        const combined = buildCombinedRefererAndOriginRegex(
          patterns,
          Boolean(group.allowEmptyReferer)
        );
        if (mode === 'referer' || mode === 'both') {
          lines.push(
            `${indent}    <add input="{HTTP_REFERER}" pattern="${escapeXmlAttr(combined.refererPattern)}" negate="true" ignoreCase="true" />`
          );
        }
        if (mode === 'origin' || mode === 'both') {
          lines.push(
            `${indent}    <add input="{HTTP_ORIGIN}" pattern="${escapeXmlAttr(combined.originPattern)}" negate="true" ignoreCase="true" />`
          );
        }
      }

      lines.push(`${indent}  </conditions>`);
      lines.push(
        `${indent}  <action type="CustomResponse" statusCode="403" subStatusCode="0" statusReason="Forbidden: Referer or Origin not in allowlist" statusDescription="Access requires an authorized Referer or Origin header." />`
      );
      lines.push(`${indent}</rule>`);
      emittedRuleCount++;
    }

    // 4. Step C — User-Agent Allowlist Enforcement Rule (when Allowed UAs are specified)
    if (allowedUas.length > 0) {
      const uaAllowRegex = buildCombinedUserAgentRegex(allowedUas);
      if (uaAllowRegex) {
        const ruleName = `${group.name} - Enforce User-Agent Allowlist`;
        lines.push(`${indent}<rule name="${escapeXmlAttr(ruleName)}" stopProcessing="true">`);
        lines.push(`${indent}  <match url="${escapeXmlAttr(primaryScopeRegex)}" ignoreCase="true" />`);
        lines.push(`${indent}  <conditions logicalGrouping="MatchAll">`);

        const safeguards = buildSafeguardConditionsXml(group, []);
        for (const s of safeguards) {
          lines.push(`${indent}    ${s}`);
        }

        lines.push(
          `${indent}    <add input="{HTTP_USER_AGENT}" pattern="${escapeXmlAttr(uaAllowRegex)}" negate="true" ignoreCase="true" />`
        );
        lines.push(`${indent}  </conditions>`);
        lines.push(
          `${indent}  <action type="CustomResponse" statusCode="403" subStatusCode="0" statusReason="Forbidden: User-Agent not in allowlist" statusDescription="Access requires an authorized User-Agent." />`
        );
        lines.push(`${indent}</rule>`);
        emittedRuleCount++;
      }
    }

    // 5. Pure Endpoint Allow Rule (when a group ONLY marks Services/URIs as Allow so they bypass later rules)
    if (hasAllowedScope && !hasUaOrRefConditions) {
      const ruleName = `${group.name} - Allow Endpoints`;
      lines.push(`${indent}<rule name="${escapeXmlAttr(ruleName)}" stopProcessing="true">`);
      lines.push(`${indent}  <match url="${escapeXmlAttr(primaryScopeRegex)}" ignoreCase="true" />`);
      lines.push(`${indent}  <action type="None" />`);
      lines.push(`${indent}</rule>`);
      emittedRuleCount++;
    }
  }

  if (emittedRuleCount === 0) {
    lines.push(
      `${indent}<!-- No active allow/block targets selected yet. Toggle Rule Builder Mode and click [Allow] or [Block] on any URI, User-Agent, or Referer row. -->`
    );
  }

  if (includeWrapper) {
    lines.push('      </rules>');
    lines.push('    </rewrite>');
    lines.push('  </system.webServer>');
    lines.push('</configuration>');
  } else {
    lines.push('</rules>');
  }

  return lines.join('\n');
}

/**
 * Builds common safeguard `<add ... />` condition lines (`OPTIONS` preflight exemption,
 * health-check probe exemption, and explicit User-Agent allow exemptions) for `MatchAll` rules.
 */
function buildSafeguardConditionsXml(
  group: RewriteRuleGroup,
  explicitAllowedUas: readonly RuleTargetUserAgent[]
): string[] {
  const conds: string[] = [];
  if (group.exemptOptionsRequests) {
    conds.push('<add input="{REQUEST_METHOD}" pattern="^OPTIONS$" negate="true" ignoreCase="true" />');
  }
  if (group.exemptHealthChecks) {
    conds.push(
      '<add input="{HTTP_USER_AGENT}" pattern="(ELB-HealthChecker|UptimeRobot)" negate="true" ignoreCase="true" />'
    );
    conds.push(
      '<add input="{URL}" pattern="^/?arcgis/rest/info/healthCheck" negate="true" ignoreCase="true" />'
    );
  }
  if (explicitAllowedUas.length > 0) {
    const allowUaRegex = buildCombinedUserAgentRegex(explicitAllowedUas);
    if (allowUaRegex) {
      conds.push(
        `<add input="{HTTP_USER_AGENT}" pattern="${escapeXmlAttr(allowUaRegex)}" negate="true" ignoreCase="true" />`
      );
    }
  }
  return conds;
}

/**
 * Formats a human-readable label for a `RefererHeaderMode`.
 */
export function formatRefererHeaderModeLabel(mode: RefererHeaderMode): string {
  switch (mode) {
    case 'referer':
      return 'Referer Only ({HTTP_REFERER})';
    case 'origin':
      return 'Origin Only ({HTTP_ORIGIN})';
    case 'both':
    default:
      return 'Referer or Origin (Both)';
  }
}

/**
 * Generates a comprehensive Markdown policy summary document describing all Rule Groups,
 * expanded Referer Tag base URLs, simulated traffic impact, and the generated IIS `web.config` XML.
 */
export function generatePolicySummaryMarkdown(
  groups: readonly RewriteRuleGroup[],
  allTags: readonly RefererTag[] = [],
  impact?: RuleImpactSummary | null
): string {
  const lines: string[] = [
    '# IIS URL Rewrite Traffic Policy Summary',
    '',
    `Generated: ${new Date().toISOString()}`,
    '',
  ];

  if (impact && impact.totalEvaluatedRequests > 0) {
    const blockedMb = (impact.blockedBytes / (1024 * 1024)).toFixed(2);
    const allowedMb = (impact.allowedBytes / (1024 * 1024)).toFixed(2);
    lines.push('## Simulated Traffic Impact (Active Time Window)');
    lines.push('');
    lines.push(
      `- **Total Evaluated Requests**: ${impact.totalEvaluatedRequests.toLocaleString()}`
    );
    lines.push(
      `- **Would Block (HTTP 403)**: ${impact.blockedRequests.toLocaleString()} requests (${impact.blockedPercent.toFixed(2)}%, ${blockedMb} MB)`
    );
    lines.push(
      `- **Would Allow**: ${impact.allowedRequests.toLocaleString()} requests (${allowedMb} MB)`
    );
    lines.push('');
  }

  lines.push('## Rule Groups');
  lines.push('');

  for (const group of groups) {
    lines.push(`### ${group.name} (${group.enabled ? 'Enabled' : 'Disabled'})`);
    if (group.description) {
      lines.push(`> ${group.description}`);
    }
    lines.push(
      `- **Default Referer/Origin Header Match**: ${formatRefererHeaderModeLabel(group.refererHeaderMode)}`
    );
    lines.push(
      `- **Safeguards**: Exempt CORS OPTIONS=${group.exemptOptionsRequests ? 'Yes' : 'No'}, Exempt Health Checks=${group.exemptHealthChecks ? 'Yes' : 'No'}, Allow Empty Referer=${group.allowEmptyReferer ? 'Yes' : 'No'}`
    );

    if (group.services.length > 0 || group.uris.length > 0) {
      lines.push('- **Target Services & URIs**:');
      for (const s of group.services) {
        lines.push(`  - \`[${s.decision.toUpperCase()}]\` Service: \`${s.label}\``);
      }
      for (const u of group.uris) {
        lines.push(`  - \`[${u.decision.toUpperCase()}]\` URI Stem: \`${u.stem}\``);
      }
    } else {
      lines.push('- **Target Services & URIs**: All Endpoints (`.*`)');
    }

    if (group.referers.length > 0 || group.refererTags.length > 0) {
      lines.push('- **Referer & Origin Rules**:');
      for (const r of group.referers) {
        const expanded = expandRefererKeyToBasePattern(r.key);
        const mode = r.headerMode || group.refererHeaderMode;
        lines.push(
          `  - \`[${r.decision.toUpperCase()}]\` Referer \`${r.key}\` (Base URL: \`${expanded.baseUrl}\`, Match: \`${mode}\`)`
        );
      }
      for (const rt of group.refererTags) {
        const tagObj = allTags.find((t) => t.id === rt.tagId || t.name === rt.tagName);
        const expandedList = tagObj ? expandRefererTagToBasePatterns(tagObj) : [];
        const baseUrls = expandedList.map((e) => `\`${e.baseUrl}\``).join(', ') || '*(empty tag)*';
        const mode = rt.headerMode || group.refererHeaderMode;
        lines.push(
          `  - \`[${rt.decision.toUpperCase()}]\` Referer Tag **${rt.tagName}** (Match: \`${mode}\`) -> Base URLs: ${baseUrls}`
        );
      }
    }

    if (group.userAgents.length > 0) {
      lines.push('- **User-Agent Rules**:');
      for (const ua of group.userAgents) {
        const kindLabel =
          ua.kind === 'category' && ua.category
            ? `Category: ${UA_CATEGORY_LABELS[ua.category]}`
            : `User-Agent: ${ua.label}`;
        lines.push(`  - \`[${ua.decision.toUpperCase()}]\` \`${kindLabel}\``);
      }
    }

    lines.push('');
  }

  lines.push('## Generated IIS `web.config` XML');
  lines.push('');
  lines.push('```xml');
  lines.push(generateIisRewriteXml(groups, allTags, { includeWebConfigWrapper: true }));
  lines.push('```');
  lines.push('');

  return lines.join('\n');
}

/**
 * Persisted state container for `RewriteRuleStore`.
 */
interface PersistedRuleStorePayload {
  version?: number;
  activeGroupId: string;
  groups: RewriteRuleGroup[];
}

/**
 * Manages named IIS URL Rewrite Rule Groups (`RewriteRuleGroup[]`) with browser
 * `localStorage` persistence and one-click `Allow` / `Block` item toggling.
 */
export class RewriteRuleStore {
  private groups: RewriteRuleGroup[] = [];
  private activeGroupId: string = '';
  private storage: TagStorageAdapter;
  private changeListeners: Array<() => void> = [];

  constructor(customStorage?: TagStorageAdapter) {
    this.storage = customStorage || RewriteRuleStore.createDefaultStorage();
    this.loadFromStorage();
  }

  private static createDefaultStorage(): TagStorageAdapter {
    if (typeof window !== 'undefined' && window.localStorage) {
      return {
        getItem: (k: string) => {
          try {
            return window.localStorage.getItem(k);
          } catch {
            return null;
          }
        },
        setItem: (k: string, v: string) => {
          try {
            window.localStorage.setItem(k, v);
          } catch {
            // Ignore storage quota errors
          }
        },
      };
    }
    const memoryMap = new Map<string, string>();
    return {
      getItem: (k: string) => memoryMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        memoryMap.set(k, v);
      },
    };
  }

  private static createBlankGroup(indexNumber: number, name?: string): RewriteRuleGroup {
    const now = new Date().toISOString();
    return {
      id: `rule_grp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${indexNumber}`,
      name: (name || '').trim() || `Rule ${indexNumber}: Traffic Policy`,
      enabled: true,
      description: '',
      refererHeaderMode: 'both',
      allowEmptyReferer: false,
      exemptOptionsRequests: true,
      exemptHealthChecks: true,
      services: [],
      uris: [],
      userAgents: [],
      referers: [],
      refererTags: [],
      createdAt: now,
      updatedAt: now,
    };
  }

  public onChange(listener: () => void): void {
    this.changeListeners.push(listener);
  }

  private notifyChange(): void {
    this.saveToStorage();
    for (const listener of this.changeListeners) {
      listener();
    }
  }

  public loadFromStorage(): void {
    const raw = this.storage.getItem(RULE_STORAGE_KEY);
    if (!raw) {
      const initial = RewriteRuleStore.createBlankGroup(1);
      this.groups = [initial];
      this.activeGroupId = initial.id;
      return;
    }

    try {
      const parsed = JSON.parse(raw) as Partial<PersistedRuleStorePayload>;
      const rawGroups = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.groups)
          ? parsed.groups
          : null;

      if (!rawGroups) {
        this.storage.setItem(RULE_STORAGE_BACKUP_KEY, raw);
        const initial = RewriteRuleStore.createBlankGroup(1);
        this.groups = [initial];
        this.activeGroupId = initial.id;
        return;
      }

      const sanitized = rawGroups
        .filter((g) => g && typeof g.id === 'string' && typeof g.name === 'string')
        .map((g, idx) => RewriteRuleStore.sanitizeGroup(g, idx + 1));

      if (sanitized.length === 0) {
        if (rawGroups.length > 0) {
          this.storage.setItem(RULE_STORAGE_BACKUP_KEY, raw);
        }
        const initial = RewriteRuleStore.createBlankGroup(1);
        this.groups = [initial];
        this.activeGroupId = initial.id;
        return;
      }

      this.groups = sanitized;
      const requestedActive =
        typeof parsed?.activeGroupId === 'string' ? parsed.activeGroupId : '';
      this.activeGroupId = this.groups.some((g) => g.id === requestedActive)
        ? requestedActive
        : this.groups[0].id;
    } catch {
      this.storage.setItem(RULE_STORAGE_BACKUP_KEY, raw);
      const initial = RewriteRuleStore.createBlankGroup(1);
      this.groups = [initial];
      this.activeGroupId = initial.id;
    }
  }

  private static sanitizeGroup(
    raw: Partial<RewriteRuleGroup>,
    fallbackNumber: number
  ): RewriteRuleGroup {
    const now = new Date().toISOString();
    const validMode = (m: unknown): RefererHeaderMode =>
      m === 'referer' || m === 'origin' || m === 'both' ? m : 'both';
    const validDecision = (d: unknown): RuleDecision => (d === 'allow' ? 'allow' : 'block');

    return {
      ...raw,
      id: String(raw.id || `rule_grp_${Date.now()}_${fallbackNumber}`),
      name: String(raw.name || '').trim() || `Rule ${fallbackNumber}: Traffic Policy`,
      enabled: raw.enabled !== false,
      description: typeof raw.description === 'string' ? raw.description : '',
      refererHeaderMode: validMode(raw.refererHeaderMode),
      allowEmptyReferer: Boolean(raw.allowEmptyReferer),
      exemptOptionsRequests: raw.exemptOptionsRequests !== false,
      exemptHealthChecks: raw.exemptHealthChecks !== false,
      services: Array.isArray(raw.services)
        ? raw.services
            .filter(
              (s) =>
                s &&
                (typeof s.serviceId === 'number' ||
                  (typeof s.label === 'string' && s.label.trim().length > 0))
            )
            .map((s) => ({
              ...s,
              serviceId: typeof s.serviceId === 'number' ? Number(s.serviceId) : -1,
              label: String(s.label || ''),
              folder: s.folder ? String(s.folder) : null,
              serviceName: String(s.serviceName || ''),
              serviceType: String(s.serviceType || 'MapServer'),
              decision: validDecision(s.decision),
            }))
        : [],
      uris: Array.isArray(raw.uris)
        ? raw.uris
            .filter(
              (u) =>
                u &&
                typeof u.stem === 'string' &&
                u.stem.trim().length > 0
            )
            .map((u) => ({
              ...u,
              uriId: typeof u.uriId === 'number' ? Number(u.uriId) : -1,
              stem: String(u.stem),
              decision: validDecision(u.decision),
            }))
        : [],
      userAgents: Array.isArray(raw.userAgents)
        ? raw.userAgents
            .filter((ua) => ua && typeof ua.key === 'string')
            .map((ua) => ({
              ...ua,
              key: String(ua.key),
              kind: ua.kind === 'category' ? 'category' : 'raw',
              category: ua.category,
              uaId: typeof ua.uaId === 'number' ? ua.uaId : undefined,
              label: String(ua.label || ua.key),
              raw: typeof ua.raw === 'string' ? ua.raw : undefined,
              family: typeof ua.family === 'string' ? ua.family : undefined,
              decision: validDecision(ua.decision),
            }))
        : [],
      referers: Array.isArray(raw.referers)
        ? raw.referers
            .filter((r) => r && typeof r.key === 'string' && r.key.trim().length > 0)
            .map((r) => ({
              ...r,
              key: String(r.key).trim(),
              decision: validDecision(r.decision),
              headerMode: r.headerMode ? validMode(r.headerMode) : undefined,
            }))
        : [],
      refererTags: Array.isArray(raw.refererTags)
        ? raw.refererTags
            .filter((rt) => rt && (typeof rt.tagId === 'string' || typeof rt.tagName === 'string'))
            .map((rt) => ({
              ...rt,
              tagId: String(rt.tagId || rt.tagName || ''),
              tagName: String(rt.tagName || rt.tagId || ''),
              decision: validDecision(rt.decision),
              headerMode: rt.headerMode ? validMode(rt.headerMode) : undefined,
            }))
        : [],
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : now,
    };
  }

  public saveToStorage(): void {
    const payload: PersistedRuleStorePayload = {
      version: RULE_STORAGE_SCHEMA_VERSION,
      activeGroupId: this.activeGroupId,
      groups: this.groups,
    };
    this.storage.setItem(RULE_STORAGE_KEY, JSON.stringify(payload));
  }

  private cloneGroup(g: RewriteRuleGroup): RewriteRuleGroup {
    return {
      ...g,
      services: g.services.map((s) => ({ ...s })),
      uris: g.uris.map((u) => ({ ...u })),
      userAgents: g.userAgents.map((ua) => ({ ...ua })),
      referers: g.referers.map((r) => ({ ...r })),
      refererTags: g.refererTags.map((rt) => ({ ...rt })),
    };
  }

  public getGroups(): RewriteRuleGroup[] {
    return this.groups.map((g) => this.cloneGroup(g));
  }

  public getActiveGroupId(): string {
    return this.activeGroupId;
  }

  public getActiveGroup(): RewriteRuleGroup {
    const found = this.groups.find((g) => g.id === this.activeGroupId) || this.groups[0];
    return this.cloneGroup(found);
  }

  public setActiveGroupId(groupId: string): boolean {
    if (this.groups.some((g) => g.id === groupId)) {
      this.activeGroupId = groupId;
      this.notifyChange();
      return true;
    }
    return false;
  }

  private resolveTargetGroup(groupId?: string): RewriteRuleGroup {
    const id = groupId || this.activeGroupId;
    return this.groups.find((g) => g.id === id) || this.groups[0];
  }

  public createGroup(name?: string): RewriteRuleGroup {
    const nextNum = this.groups.length + 1;
    const grp = RewriteRuleStore.createBlankGroup(nextNum, name);
    this.groups.push(grp);
    this.activeGroupId = grp.id;
    this.notifyChange();
    return this.cloneGroup(grp);
  }

  public updateGroup(
    groupId: string,
    updates: Partial<
      Pick<
        RewriteRuleGroup,
        | 'name'
        | 'enabled'
        | 'description'
        | 'refererHeaderMode'
        | 'allowEmptyReferer'
        | 'exemptOptionsRequests'
        | 'exemptHealthChecks'
      >
    >
  ): RewriteRuleGroup | null {
    const grp = this.groups.find((g) => g.id === groupId);
    if (!grp) return null;

    if (updates.name !== undefined && updates.name.trim()) {
      grp.name = updates.name.trim();
    }
    if (updates.enabled !== undefined) {
      grp.enabled = Boolean(updates.enabled);
    }
    if (updates.description !== undefined) {
      grp.description = updates.description;
    }
    if (updates.refererHeaderMode !== undefined) {
      grp.refererHeaderMode = updates.refererHeaderMode;
    }
    if (updates.allowEmptyReferer !== undefined) {
      grp.allowEmptyReferer = Boolean(updates.allowEmptyReferer);
    }
    if (updates.exemptOptionsRequests !== undefined) {
      grp.exemptOptionsRequests = Boolean(updates.exemptOptionsRequests);
    }
    if (updates.exemptHealthChecks !== undefined) {
      grp.exemptHealthChecks = Boolean(updates.exemptHealthChecks);
    }
    grp.updatedAt = new Date().toISOString();
    this.notifyChange();
    return this.cloneGroup(grp);
  }

  public deleteGroup(groupId: string): boolean {
    const idx = this.groups.findIndex((g) => g.id === groupId);
    if (idx === -1) return false;
    this.groups.splice(idx, 1);
    if (this.groups.length === 0) {
      const fresh = RewriteRuleStore.createBlankGroup(1);
      this.groups.push(fresh);
    }
    if (!this.groups.some((g) => g.id === this.activeGroupId)) {
      this.activeGroupId = this.groups[0].id;
    }
    this.notifyChange();
    return true;
  }

  public clearGroupItems(groupId?: string): void {
    const grp = this.resolveTargetGroup(groupId);
    grp.services = [];
    grp.uris = [];
    grp.userAgents = [];
    grp.referers = [];
    grp.refererTags = [];
    grp.updatedAt = new Date().toISOString();
    this.notifyChange();
  }

  // --- Service Targets ---
  public getServiceDecision(serviceId: number, groupId?: string, label?: string): RuleDecision | null {
    const grp = this.resolveTargetGroup(groupId);
    const normLabel = (label || '').trim().toLowerCase();
    const found = grp.services.find(
      (s) =>
        s.serviceId === serviceId ||
        (normLabel.length > 0 && s.label.trim().toLowerCase() === normLabel)
    );
    return found ? found.decision : null;
  }

  public toggleServiceDecision(
    target: Omit<RuleTargetService, 'decision'>,
    decision: RuleDecision,
    groupId?: string
  ): RuleDecision | null {
    const grp = this.resolveTargetGroup(groupId);
    const normLabel = (target.label || '').trim().toLowerCase();
    const idx = grp.services.findIndex(
      (s) =>
        s.serviceId === target.serviceId ||
        (normLabel.length > 0 && s.label.trim().toLowerCase() === normLabel)
    );
    let result: RuleDecision | null = decision;
    if (idx >= 0) {
      if (grp.services[idx].decision === decision) {
        grp.services.splice(idx, 1);
        result = null;
      } else {
        grp.services[idx] = {
          ...grp.services[idx],
          ...target,
          decision,
        };
      }
    } else {
      grp.services.push({ ...target, decision });
    }
    grp.updatedAt = new Date().toISOString();
    this.notifyChange();
    return result;
  }

  public removeServiceTarget(serviceId: number, groupId?: string, label?: string): boolean {
    const grp = this.resolveTargetGroup(groupId);
    const normLabel = (label || '').trim().toLowerCase();
    const before = grp.services.length;
    grp.services = grp.services.filter(
      (s) =>
        s.serviceId !== serviceId &&
        !(normLabel.length > 0 && s.label.trim().toLowerCase() === normLabel)
    );
    if (grp.services.length !== before) {
      grp.updatedAt = new Date().toISOString();
      this.notifyChange();
      return true;
    }
    return false;
  }

  // --- URI Targets ---
  public getUriDecision(uriId: number, groupId?: string, stem?: string): RuleDecision | null {
    const grp = this.resolveTargetGroup(groupId);
    const normStem = (stem || '').trim().toLowerCase();
    const found = grp.uris.find(
      (u) =>
        u.uriId === uriId ||
        (normStem.length > 0 && u.stem.trim().toLowerCase() === normStem)
    );
    return found ? found.decision : null;
  }

  public toggleUriDecision(
    target: Omit<RuleTargetUri, 'decision'>,
    decision: RuleDecision,
    groupId?: string
  ): RuleDecision | null {
    const grp = this.resolveTargetGroup(groupId);
    const normStem = (target.stem || '').trim().toLowerCase();
    const idx = grp.uris.findIndex(
      (u) =>
        u.uriId === target.uriId ||
        (normStem.length > 0 && u.stem.trim().toLowerCase() === normStem)
    );
    let result: RuleDecision | null = decision;
    if (idx >= 0) {
      if (grp.uris[idx].decision === decision) {
        grp.uris.splice(idx, 1);
        result = null;
      } else {
        grp.uris[idx] = {
          ...grp.uris[idx],
          ...target,
          decision,
        };
      }
    } else {
      grp.uris.push({ ...target, decision });
    }
    grp.updatedAt = new Date().toISOString();
    this.notifyChange();
    return result;
  }

  public removeUriTarget(uriId: number, groupId?: string, stem?: string): boolean {
    const grp = this.resolveTargetGroup(groupId);
    const normStem = (stem || '').trim().toLowerCase();
    const before = grp.uris.length;
    grp.uris = grp.uris.filter(
      (u) =>
        u.uriId !== uriId &&
        !(normStem.length > 0 && u.stem.trim().toLowerCase() === normStem)
    );
    if (grp.uris.length !== before) {
      grp.updatedAt = new Date().toISOString();
      this.notifyChange();
      return true;
    }
    return false;
  }

  // --- User-Agent Targets ---
  public getUserAgentDecision(
    key: string,
    groupId?: string,
    labelOrRaw?: string
  ): RuleDecision | null {
    const grp = this.resolveTargetGroup(groupId);
    const normText = (labelOrRaw || '').trim().toLowerCase();
    const found = grp.userAgents.find((ua) => {
      if (ua.key === key) return true;
      if (normText.length > 0 && ua.kind === 'raw') {
        if (ua.label.trim().toLowerCase() === normText) return true;
        if (ua.raw && ua.raw.trim().toLowerCase() === normText) return true;
      }
      return false;
    });
    return found ? found.decision : null;
  }

  public toggleUserAgentDecision(
    target: Omit<RuleTargetUserAgent, 'decision'>,
    decision: RuleDecision,
    groupId?: string
  ): RuleDecision | null {
    const grp = this.resolveTargetGroup(groupId);
    const normLabel = (target.label || '').trim().toLowerCase();
    const normRaw = (target.raw || '').trim().toLowerCase();
    const idx = grp.userAgents.findIndex((ua) => {
      if (ua.key === target.key) return true;
      if (target.kind === 'category' && ua.kind === 'category' && target.category && ua.category === target.category) {
        return true;
      }
      if (target.kind === 'raw' && ua.kind === 'raw') {
        if (typeof target.uaId === 'number' && ua.uaId === target.uaId) return true;
        const candLabel = ua.label.trim().toLowerCase();
        const candRaw = (ua.raw || '').trim().toLowerCase();
        if (normRaw.length > 0 && (candRaw === normRaw || candLabel === normRaw)) return true;
        if (normLabel.length > 0 && (candLabel === normLabel || candRaw === normLabel)) return true;
      }
      return false;
    });
    let result: RuleDecision | null = decision;
    if (idx >= 0) {
      if (grp.userAgents[idx].decision === decision) {
        grp.userAgents.splice(idx, 1);
        result = null;
      } else {
        grp.userAgents[idx] = {
          ...grp.userAgents[idx],
          ...target,
          decision,
        };
      }
    } else {
      grp.userAgents.push({ ...target, decision });
    }
    grp.updatedAt = new Date().toISOString();
    this.notifyChange();
    return result;
  }

  public removeUserAgentTarget(key: string, groupId?: string, labelOrRaw?: string): boolean {
    const grp = this.resolveTargetGroup(groupId);
    const normText = (labelOrRaw || '').trim().toLowerCase();
    const before = grp.userAgents.length;
    grp.userAgents = grp.userAgents.filter((ua) => {
      if (ua.key === key) return false;
      if (normText.length > 0 && ua.kind === 'raw') {
        if (ua.label.trim().toLowerCase() === normText) return false;
        if (ua.raw && ua.raw.trim().toLowerCase() === normText) return false;
      }
      return true;
    });
    if (grp.userAgents.length !== before) {
      grp.updatedAt = new Date().toISOString();
      this.notifyChange();
      return true;
    }
    return false;
  }

  // --- Referer Targets ---
  public getRefererDecision(refererKey: string, groupId?: string): RuleDecision | null {
    const grp = this.resolveTargetGroup(groupId);
    const norm = normalizeRefererKey(refererKey);
    const found = grp.referers.find((r) => normalizeRefererKey(r.key) === norm);
    return found ? found.decision : null;
  }

  public toggleRefererDecision(
    refererKey: string,
    decision: RuleDecision,
    headerMode?: RefererHeaderMode,
    groupId?: string
  ): RuleDecision | null {
    const grp = this.resolveTargetGroup(groupId);
    const norm = normalizeRefererKey(refererKey);
    const idx = grp.referers.findIndex((r) => normalizeRefererKey(r.key) === norm);
    let result: RuleDecision | null = decision;
    if (idx >= 0) {
      if (grp.referers[idx].decision === decision) {
        grp.referers.splice(idx, 1);
        result = null;
      } else {
        grp.referers[idx].decision = decision;
        if (headerMode) grp.referers[idx].headerMode = headerMode;
      }
    } else {
      grp.referers.push({
        key: refererKey.trim(),
        decision,
        headerMode,
      });
    }
    grp.updatedAt = new Date().toISOString();
    this.notifyChange();
    return result;
  }

  public setRefererHeaderModeForItem(
    refererKey: string,
    headerMode: RefererHeaderMode | undefined,
    groupId?: string
  ): void {
    const grp = this.resolveTargetGroup(groupId);
    const norm = normalizeRefererKey(refererKey);
    const found = grp.referers.find((r) => normalizeRefererKey(r.key) === norm);
    if (found) {
      found.headerMode = headerMode;
      grp.updatedAt = new Date().toISOString();
      this.notifyChange();
    }
  }

  public removeRefererTarget(refererKey: string, groupId?: string): boolean {
    const grp = this.resolveTargetGroup(groupId);
    const norm = normalizeRefererKey(refererKey);
    const before = grp.referers.length;
    grp.referers = grp.referers.filter((r) => normalizeRefererKey(r.key) !== norm);
    if (grp.referers.length !== before) {
      grp.updatedAt = new Date().toISOString();
      this.notifyChange();
      return true;
    }
    return false;
  }

  // --- Referer Tag Targets ---
  public getRefererTagDecision(
    tagId: string,
    groupId?: string,
    tagName?: string
  ): RuleDecision | null {
    const grp = this.resolveTargetGroup(groupId);
    const normName = (tagName || '').trim().toLowerCase();
    const found = grp.refererTags.find(
      (rt) =>
        rt.tagId === tagId ||
        (normName.length > 0 && rt.tagName.trim().toLowerCase() === normName)
    );
    return found ? found.decision : null;
  }

  public toggleRefererTagDecision(
    tag: Pick<RefererTag, 'id' | 'name'>,
    decision: RuleDecision,
    headerMode?: RefererHeaderMode,
    groupId?: string
  ): RuleDecision | null {
    const grp = this.resolveTargetGroup(groupId);
    const normName = (tag.name || '').trim().toLowerCase();
    const idx = grp.refererTags.findIndex(
      (rt) =>
        rt.tagId === tag.id ||
        (normName.length > 0 && rt.tagName.trim().toLowerCase() === normName)
    );
    let result: RuleDecision | null = decision;
    if (idx >= 0) {
      if (grp.refererTags[idx].decision === decision) {
        grp.refererTags.splice(idx, 1);
        result = null;
      } else {
        grp.refererTags[idx].decision = decision;
        grp.refererTags[idx].tagId = tag.id;
        grp.refererTags[idx].tagName = tag.name;
        if (headerMode) grp.refererTags[idx].headerMode = headerMode;
      }
    } else {
      grp.refererTags.push({
        tagId: tag.id,
        tagName: tag.name,
        decision,
        headerMode,
      });
    }
    grp.updatedAt = new Date().toISOString();
    this.notifyChange();
    return result;
  }

  public setRefererTagHeaderModeForItem(
    tagId: string,
    headerMode: RefererHeaderMode | undefined,
    groupId?: string
  ): void {
    const grp = this.resolveTargetGroup(groupId);
    const found = grp.refererTags.find((rt) => rt.tagId === tagId);
    if (found) {
      found.headerMode = headerMode;
      grp.updatedAt = new Date().toISOString();
      this.notifyChange();
    }
  }

  public removeRefererTagTarget(
    tagId: string,
    groupId?: string,
    tagName?: string
  ): boolean {
    const grp = this.resolveTargetGroup(groupId);
    const normName = (tagName || '').trim().toLowerCase();
    const before = grp.refererTags.length;
    grp.refererTags = grp.refererTags.filter(
      (rt) =>
        rt.tagId !== tagId &&
        !(normName.length > 0 && rt.tagName.trim().toLowerCase() === normName)
    );
    if (grp.refererTags.length !== before) {
      grp.updatedAt = new Date().toISOString();
      this.notifyChange();
      return true;
    }
    return false;
  }

  /**
   * Reconciles stored numeric IDs (`serviceId`, `uriId`, `uaId`, `tagId`) against the
   * currently loaded dictionary entries and Referer Tags using canonical string keys
   * (`service.label`, `uri.stem`, `ua.raw` / `ua.display`, `tag.name`).
   * Ensures rules remain 100% accurate even if dictionaries were rebuilt on another machine
   * or rules were imported across environments.
   */
  public reconcileWithDictionaries(lookup: DictionaryLookupMaps): ReconcileResult {
    let updatedServices = 0;
    let updatedUris = 0;
    let updatedUserAgents = 0;
    let updatedRefererTags = 0;

    const serviceByLabel = new Map<
      string,
      NonNullable<DictionaryLookupMaps['services']>[number]
    >();
    const serviceByTuple = new Map<
      string,
      NonNullable<DictionaryLookupMaps['services']>[number]
    >();
    if (lookup.services) {
      for (const s of lookup.services) {
        serviceByLabel.set(s.label.trim().toLowerCase(), s);
        const tupleKey = `${(s.folder || '').toLowerCase()}|${s.serviceName.toLowerCase()}|${s.serviceType.toLowerCase()}`;
        serviceByTuple.set(tupleKey, s);
      }
    }

    const uriByStem = new Map<string, NonNullable<DictionaryLookupMaps['uris']>[number]>();
    if (lookup.uris) {
      for (const u of lookup.uris) {
        uriByStem.set(u.stem.trim().toLowerCase(), u);
      }
    }

    const uaByString = new Map<
      string,
      NonNullable<DictionaryLookupMaps['userAgents']>[number]
    >();
    if (lookup.userAgents) {
      for (const ua of lookup.userAgents) {
        if (ua.raw) {
          uaByString.set(ua.raw.trim().toLowerCase(), ua);
        }
        if (ua.display) {
          uaByString.set(ua.display.trim().toLowerCase(), ua);
        }
      }
    }

    const tagById = new Map<string, NonNullable<DictionaryLookupMaps['refererTags']>[number]>();
    const tagByName = new Map<string, NonNullable<DictionaryLookupMaps['refererTags']>[number]>();
    if (lookup.refererTags) {
      for (const t of lookup.refererTags) {
        tagById.set(t.id, t);
        tagByName.set(t.name.trim().toLowerCase(), t);
      }
    }

    for (const grp of this.groups) {
      // 1. Reconcile Services
      if (lookup.services && lookup.services.length > 0) {
        for (const s of grp.services) {
          const tupleKey = `${(s.folder || '').toLowerCase()}|${(s.serviceName || '').toLowerCase()}|${(s.serviceType || '').toLowerCase()}`;
          const matched =
            serviceByLabel.get(s.label.trim().toLowerCase()) ||
            serviceByTuple.get(tupleKey);
          if (matched) {
            if (
              s.serviceId !== matched.id ||
              s.label !== matched.label ||
              s.folder !== matched.folder ||
              s.serviceName !== matched.serviceName ||
              s.serviceType !== matched.serviceType
            ) {
              s.serviceId = matched.id;
              s.label = matched.label;
              s.folder = matched.folder;
              s.serviceName = matched.serviceName;
              s.serviceType = matched.serviceType;
              updatedServices++;
            }
          }
        }
      }

      // 2. Reconcile URIs
      if (lookup.uris && lookup.uris.length > 0) {
        for (const u of grp.uris) {
          const matched = uriByStem.get(u.stem.trim().toLowerCase());
          if (matched && (u.uriId !== matched.id || u.stem !== matched.stem)) {
            u.uriId = matched.id;
            u.stem = matched.stem;
            updatedUris++;
          }
        }
      }

      // 3. Reconcile Raw User-Agents
      if (lookup.userAgents && lookup.userAgents.length > 0) {
        for (const ua of grp.userAgents) {
          if (ua.kind !== 'raw') continue;
          const rawCandidate = (ua.raw || '').trim().toLowerCase();
          const labelCandidate = (ua.label || '').trim().toLowerCase();
          const matched =
            (rawCandidate ? uaByString.get(rawCandidate) : undefined) ||
            (labelCandidate ? uaByString.get(labelCandidate) : undefined);
          if (matched) {
            const expectedKey = `ua:${matched.id}`;
            if (
              ua.uaId !== matched.id ||
              ua.key !== expectedKey ||
              !ua.raw
            ) {
              ua.uaId = matched.id;
              ua.key = expectedKey;
              ua.raw = matched.raw;
              if (!ua.label) {
                ua.label = matched.display || matched.raw;
              }
              if (matched.family && !ua.family) {
                ua.family = matched.family;
              }
              updatedUserAgents++;
            }
          }
        }
      }

      // 4. Reconcile Referer Tags
      if (lookup.refererTags && lookup.refererTags.length > 0) {
        for (const rt of grp.refererTags) {
          const byId = tagById.get(rt.tagId);
          if (byId) {
            if (rt.tagName !== byId.name) {
              rt.tagName = byId.name;
              updatedRefererTags++;
            }
          } else {
            const byName = tagByName.get(rt.tagName.trim().toLowerCase());
            if (byName && (rt.tagId !== byName.id || rt.tagName !== byName.name)) {
              rt.tagId = byName.id;
              rt.tagName = byName.name;
              updatedRefererTags++;
            }
          }
        }
      }
    }

    if (
      updatedServices > 0 ||
      updatedUris > 0 ||
      updatedUserAgents > 0 ||
      updatedRefererTags > 0
    ) {
      this.saveToStorage();
    }

    return {
      updatedServices,
      updatedUris,
      updatedUserAgents,
      updatedRefererTags,
    };
  }

  public exportJson(): string {
    return JSON.stringify(
      {
        version: RULE_STORAGE_SCHEMA_VERSION,
        activeGroupId: this.activeGroupId,
        groups: this.groups,
      },
      null,
      2
    );
  }

  public importJson(jsonString: string): number {
    const parsed = JSON.parse(jsonString);
    const rawGroups = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.groups)
        ? parsed.groups
        : [];
    if (rawGroups.length === 0) {
      throw new Error('No valid rule groups found in JSON.');
    }
    const sanitized = rawGroups.map((g: Partial<RewriteRuleGroup>, i: number) =>
      RewriteRuleStore.sanitizeGroup(g, i + 1)
    );
    this.groups = sanitized;
    this.activeGroupId = sanitized[0].id;
    this.notifyChange();
    return sanitized.length;
  }
}
