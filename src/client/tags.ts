import {
  FacetRow,
  RefererMetricsSummary,
  RefererTag,
  RefererTagMatch,
  TaggedRefererItem,
} from '../types';

/**
 * Browser localStorage key used to persist user-created Referer tags.
 */
export const TAG_STORAGE_KEY = 'iis_log_viewer_referer_tags_v1';

/**
 * Backup localStorage key where raw payload is preserved if `TAG_STORAGE_KEY`
 * ever fails JSON parsing or contains an unrecognized schema during an upgrade.
 */
export const TAG_STORAGE_BACKUP_KEY = 'iis_log_viewer_referer_tags_v1_backup';

export const TAG_STORAGE_SCHEMA_VERSION = 2;

/**
 * Preset dark-UI-friendly color palette for Referer tags.
 */
export const TAG_COLOR_PALETTE: readonly string[] = [
  '#38bdf8', // Sky Blue
  '#22c55e', // Emerald Green
  '#f59e0b', // Amber Gold
  '#a855f7', // Purple
  '#ec4899', // Pink
  '#14b8a6', // Teal
  '#f97316', // Orange
  '#ef4444', // Red
];

/**
 * Minimal storage interface allowing RefererTagStore to run against
 * browser window.localStorage or an in-memory store during unit tests.
 */
export interface TagStorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Formats a numeric referer rollup depth code into a human-readable label.
 */
export function formatRefererDepthLabel(depth: number): string {
  switch (depth) {
    case 1:
      return 'Depth 1 (TLD)';
    case 2:
      return 'Depth 2 (Base Domain)';
    case 3:
      return 'Depth 3 (1st Subdomain)';
    case 4:
      return 'Depth 4 (2nd Subdomain)';
    case 5:
      return 'Depth 5 (3rd Subdomain)';
    case 0:
      return 'Full Host';
    case -1:
      return 'Full URL';
    default:
      return `Depth ${depth}`;
  }
}

/**
 * Normalizes a referer key or raw token for case-insensitive comparison.
 * Maps '-' to '(direct / none)'.
 */
export function normalizeRefererKey(value: string): string {
  const trimmed = (value || '').trim();
  if (!trimmed || trimmed === '-' || trimmed.toLowerCase() === '(direct / none)') {
    return '(direct / none)';
  }
  return trimmed.toLowerCase();
}

/**
 * Extracts a normalized hostname from either a host key (e.g., "maps.conservation.ca.gov")
 * or a full URL (e.g., "https://maps.conservation.ca.gov:8443/viewer/index.html").
 */
export function extractCandidateHost(refererKeyOrUrl: string): string {
  const norm = normalizeRefererKey(refererKeyOrUrl);
  if (norm === '(direct / none)') {
    return norm;
  }

  let working = norm;
  const schemeMatch = working.match(/^[a-z][a-z0-9+.-]*:\/\/(.*)$/i);
  if (schemeMatch) {
    working = schemeMatch[1];
  } else if (working.startsWith('//')) {
    working = working.slice(2);
  }

  // Strip path, query string, or fragment
  const slashIdx = working.search(/[/?#]/);
  let hostPort = slashIdx >= 0 ? working.slice(0, slashIdx) : working;

  // Strip userinfo if present
  const atIdx = hostPort.lastIndexOf('@');
  if (atIdx >= 0) {
    hostPort = hostPort.slice(atIdx + 1);
  }

  // Strip port if not IPv6 bracketed
  if (!hostPort.startsWith('[')) {
    const colonIdx = hostPort.indexOf(':');
    if (colonIdx >= 0) {
      hostPort = hostPort.slice(0, colonIdx);
    }
  }

  hostPort = hostPort.replace(/\.+$/, '').trim();
  if (hostPort.startsWith('www.') && hostPort.length > 4) {
    hostPort = hostPort.slice(4);
  }

  return hostPort || '(direct / none)';
}

/**
 * Checks whether a string looks like an IPv4 or IPv6 literal so we don't apply
 * domain suffix matching across numeric IP octets.
 */
function isIpLiteral(host: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    return true;
  }
  if (host.startsWith('[') || host.includes(':')) {
    return true;
  }
  return false;
}

/**
 * Evaluates whether `candidate` (a referer row key, domain, or full URL) matches
 * a tagged `target` key using exact match + dot-boundary domain hierarchy matching.
 *
 * Examples:
 * - candidate "conservation.ca.gov" vs target "conservation.ca.gov" -> { matched: true, isDirect: true }
 * - candidate "maps.conservation.ca.gov" vs target "conservation.ca.gov" -> { matched: true, isDirect: false }
 * - candidate "https://maps.conservation.ca.gov/app" vs target "conservation.ca.gov" -> { matched: true, isDirect: false }
 * - candidate "fakeconservation.ca.gov" vs target "conservation.ca.gov" -> { matched: false, isDirect: false }
 */
export function doesRefererMatchTarget(
  candidate: string,
  target: string
): { matched: boolean; isDirect: boolean } {
  const candNorm = normalizeRefererKey(candidate);
  const targNorm = normalizeRefererKey(target);

  if (!candNorm || !targNorm) {
    return { matched: false, isDirect: false };
  }

  // 1. Exact case-insensitive match
  if (candNorm === targNorm) {
    return { matched: true, isDirect: true };
  }

  // Direct/None only matches itself
  if (candNorm === '(direct / none)' || targNorm === '(direct / none)') {
    return { matched: false, isDirect: false };
  }

  const targetIsFullUrl = targNorm.includes('://') || targNorm.includes('/');
  if (targetIsFullUrl) {
    // If target is a full URL, only match candidate URLs that share that URL prefix on a boundary
    if (candNorm.startsWith(targNorm)) {
      const nextChar = candNorm.charAt(targNorm.length);
      if (targNorm.endsWith('/') || nextChar === '/' || nextChar === '?' || nextChar === '#') {
        return { matched: true, isDirect: false };
      }
    }
    return { matched: false, isDirect: false };
  }

  // Target is a domain/host key (e.g. "ca.gov", "conservation.ca.gov", or "32.185.201.223")
  const targHost = extractCandidateHost(targNorm);
  const candHost = extractCandidateHost(candNorm);

  if (candHost === targHost) {
    // e.g., target is "maps.conservation.ca.gov" and candidate is "https://maps.conservation.ca.gov/viewer"
    return { matched: true, isDirect: false };
  }

  // Enforce strict dot-boundary suffix match for non-IP domains
  if (!isIpLiteral(targHost) && !isIpLiteral(candHost)) {
    if (candHost.endsWith('.' + targHost)) {
      return { matched: true, isDirect: false };
    }
  }

  return { matched: false, isDirect: false };
}

/**
 * Returns all RefererTagMatch entries for a candidate referer key across the provided tags.
 * If a tag matches both directly and via a parent domain, the direct match takes precedence.
 */
export function getMatchingTagsForReferer(
  candidateKey: string,
  tags: readonly RefererTag[]
): RefererTagMatch[] {
  const matches: RefererTagMatch[] = [];

  for (const tag of tags) {
    let bestMatch: RefererTagMatch | null = null;
    for (const item of tag.items) {
      const res = doesRefererMatchTarget(candidateKey, item.key);
      if (!res.matched) continue;

      if (res.isDirect) {
        bestMatch = {
          tagId: tag.id,
          tagName: tag.name,
          color: tag.color,
          isDirect: true,
          matchedViaKey: item.key,
        };
        break;
      } else if (!bestMatch) {
        bestMatch = {
          tagId: tag.id,
          tagName: tag.name,
          color: tag.color,
          isDirect: false,
          matchedViaKey: item.key,
        };
      }
    }
    if (bestMatch) {
      matches.push(bestMatch);
    }
  }

  return matches;
}

/**
 * Manages user-defined Referer Tags and persists them in browser localStorage.
 */
export class RefererTagStore {
  private tags: RefererTag[] = [];
  private storage: TagStorageAdapter;
  private changeListeners: Array<() => void> = [];

  constructor(customStorage?: TagStorageAdapter) {
    this.storage = customStorage || RefererTagStore.createDefaultStorage();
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
            // Ignore quota or private-browsing storage errors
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

  public onChange(listener: () => void): void {
    this.changeListeners.push(listener);
  }

  private notifyChange(): void {
    this.saveToStorage();
    for (const listener of this.changeListeners) {
      listener();
    }
  }

  private static sanitizeTag(t: Partial<RefererTag>, idx: number): RefererTag {
    return {
      ...t,
      id: String(t.id || `tag_${Date.now()}_${idx}`),
      name: String(t.name || '').trim() || `Tag ${idx + 1}`,
      color:
        typeof t.color === 'string' && t.color.startsWith('#')
          ? t.color
          : TAG_COLOR_PALETTE[idx % TAG_COLOR_PALETTE.length],
      items: Array.isArray(t.items)
        ? t.items
            .filter(
              (it: Partial<TaggedRefererItem>) =>
                it && typeof it.key === 'string' && it.key.trim().length > 0
            )
            .map((it: Partial<TaggedRefererItem>) => ({
              ...it,
              key: String(it.key).trim(),
              depthAtTagging: typeof it.depthAtTagging === 'number' ? it.depthAtTagging : 3,
              addedAt: typeof it.addedAt === 'string' ? it.addedAt : new Date().toISOString(),
            }))
        : [],
    };
  }

  public loadFromStorage(): void {
    const raw = this.storage.getItem(TAG_STORAGE_KEY);
    if (!raw) {
      this.tags = [];
      return;
    }
    try {
      const parsed = JSON.parse(raw);
      const rawTags: Partial<RefererTag>[] | null = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray(parsed.tags)
          ? parsed.tags
          : null;

      if (rawTags) {
        this.tags = rawTags
          .filter((t) => t && typeof t.id === 'string' && typeof t.name === 'string')
          .map((t, idx) => RefererTagStore.sanitizeTag(t, idx));
      } else {
        this.storage.setItem(TAG_STORAGE_BACKUP_KEY, raw);
        this.tags = [];
      }
    } catch {
      this.storage.setItem(TAG_STORAGE_BACKUP_KEY, raw);
      this.tags = [];
    }
  }

  public saveToStorage(): void {
    const payload = {
      version: TAG_STORAGE_SCHEMA_VERSION,
      tags: this.tags,
    };
    this.storage.setItem(TAG_STORAGE_KEY, JSON.stringify(payload));
  }

  public exportJson(): string {
    return JSON.stringify(
      {
        version: TAG_STORAGE_SCHEMA_VERSION,
        tags: this.tags,
      },
      null,
      2
    );
  }

  public importJson(jsonString: string): number {
    const parsed = JSON.parse(jsonString);
    const rawTags = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray(parsed.tags)
        ? parsed.tags
        : [];
    if (rawTags.length === 0) {
      throw new Error('No valid referer tags found in JSON.');
    }
    const sanitized = rawTags
      .filter((t: Partial<RefererTag>) => t && typeof t.id === 'string' && typeof t.name === 'string')
      .map((t: Partial<RefererTag>, idx: number) => RefererTagStore.sanitizeTag(t, idx));
    if (sanitized.length === 0) {
      throw new Error('No valid referer tags found in JSON.');
    }
    this.tags = sanitized;
    this.notifyChange();
    return sanitized.length;
  }

  public getTags(): RefererTag[] {
    return this.tags.map((t) => ({
      ...t,
      items: [...t.items],
    }));
  }

  public getTagById(tagId: string): RefererTag | undefined {
    const found = this.tags.find((t) => t.id === tagId);
    return found ? { ...found, items: [...found.items] } : undefined;
  }

  public getNextSuggestedColor(): string {
    const usedColors = new Set(this.tags.map((t) => t.color.toLowerCase()));
    for (const color of TAG_COLOR_PALETTE) {
      if (!usedColors.has(color.toLowerCase())) {
        return color;
      }
    }
    return TAG_COLOR_PALETTE[this.tags.length % TAG_COLOR_PALETTE.length];
  }

  public createTag(name: string, color?: string): RefererTag {
    const cleanName = name.trim();
    if (!cleanName) {
      throw new Error('Tag name cannot be empty.');
    }
    const existing = this.tags.find((t) => t.name.toLowerCase() === cleanName.toLowerCase());
    if (existing) {
      return { ...existing, items: [...existing.items] };
    }

    const chosenColor =
      color && color.trim().startsWith('#') ? color.trim() : this.getNextSuggestedColor();
    const newTag: RefererTag = {
      id: `tag_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name: cleanName,
      color: chosenColor,
      items: [],
    };
    this.tags.push(newTag);
    this.notifyChange();
    return { ...newTag, items: [] };
  }

  public updateTag(tagId: string, updates: { name?: string; color?: string }): RefererTag | null {
    const tag = this.tags.find((t) => t.id === tagId);
    if (!tag) return null;

    if (updates.name !== undefined) {
      const cleanName = updates.name.trim();
      if (cleanName) {
        tag.name = cleanName;
      }
    }
    if (updates.color !== undefined && updates.color.trim().startsWith('#')) {
      tag.color = updates.color.trim();
    }
    this.notifyChange();
    return { ...tag, items: [...tag.items] };
  }

  public deleteTag(tagId: string): boolean {
    const idx = this.tags.findIndex((t) => t.id === tagId);
    if (idx === -1) return false;
    this.tags.splice(idx, 1);
    this.notifyChange();
    return true;
  }

  public isDirectlyTagged(tagId: string, refererKey: string): boolean {
    const tag = this.tags.find((t) => t.id === tagId);
    if (!tag) return false;
    const norm = normalizeRefererKey(refererKey);
    return tag.items.some((it) => normalizeRefererKey(it.key) === norm);
  }

  public addRefererToTag(tagId: string, refererKey: string, depthAtTagging: number = 3): boolean {
    const tag = this.tags.find((t) => t.id === tagId);
    if (!tag) return false;
    const cleanKey = refererKey.trim();
    if (!cleanKey) return false;

    const norm = normalizeRefererKey(cleanKey);
    if (tag.items.some((it) => normalizeRefererKey(it.key) === norm)) {
      return false;
    }

    tag.items.push({
      key: cleanKey,
      depthAtTagging,
      addedAt: new Date().toISOString(),
    });
    this.notifyChange();
    return true;
  }

  public removeRefererFromTag(tagId: string, refererKey: string): boolean {
    const tag = this.tags.find((t) => t.id === tagId);
    if (!tag) return false;
    const norm = normalizeRefererKey(refererKey);
    const before = tag.items.length;
    tag.items = tag.items.filter((it) => normalizeRefererKey(it.key) !== norm);
    if (tag.items.length !== before) {
      this.notifyChange();
      return true;
    }
    return false;
  }

  /**
   * Toggles a referer key on a tag with a single click.
   * - If the exact refererKey is already directly assigned to the tag, removes it and returns `false`.
   * - Otherwise adds the exact refererKey to the tag and returns `true`.
   */
  public toggleRefererOnTag(tagId: string, refererKey: string, depthAtTagging: number = 3): boolean {
    if (this.isDirectlyTagged(tagId, refererKey)) {
      this.removeRefererFromTag(tagId, refererKey);
      return false;
    } else {
      this.addRefererToTag(tagId, refererKey, depthAtTagging);
      return true;
    }
  }

  public getMatchingTags(refererKey: string): RefererTagMatch[] {
    return getMatchingTagsForReferer(refererKey, this.tags);
  }

  /**
   * Returns a deduplicated list of all referer keys present across all tags.
   */
  public getAllTaggedKeys(): string[] {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const tag of this.tags) {
      for (const item of tag.items) {
        if (!seen.has(item.key)) {
          seen.add(item.key);
          result.push(item.key);
        }
      }
    }
    return result;
  }

  /**
   * Returns a deduplicated list of referer keys belonging to the specified tag IDs.
   */
  public getKeysForTagIds(tagIds: readonly string[]): string[] {
    const idSet = new Set(tagIds);
    const seen = new Set<string>();
    const result: string[] = [];
    for (const tag of this.tags) {
      if (!idSet.has(tag.id)) continue;
      for (const item of tag.items) {
        if (!seen.has(item.key)) {
          seen.add(item.key);
          result.push(item.key);
        }
      }
    }
    return result;
  }
}

export interface TagExportRow {
  tagId: string;
  tagName: string;
  tagColor: string;
  refererKey: string;
  matchType: string;      // "Direct" or "Subdomain (via <parent>)"
  isDirect: boolean;
  matchedViaKey: string;
  depthLabel: string;
  count: number;
  percent: number;
  bytes: number;
  avgTimeMs: number;
}

/**
 * Builds structured rows of tagged referers and their active-filter traffic metrics
 * for display in the Tags Modal and for CSV export.
 */
export function buildTagExportRows(options: {
  tags: readonly RefererTag[];
  filterTagId?: string | null;
  refererMetricsByKey?: Record<string, RefererMetricsSummary>;
  activeRefererRows?: readonly FacetRow[];
  activeDepth: number;
  includeSubdomainMatches?: boolean;
}): TagExportRow[] {
  const {
    tags,
    filterTagId,
    refererMetricsByKey = {},
    activeRefererRows = [],
    activeDepth,
    includeSubdomainMatches = true,
  } = options;

  const targetTags = filterTagId ? tags.filter((t) => t.id === filterTagId) : tags;
  const rows: TagExportRow[] = [];

  // Fallback map from activeRefererRows in case refererMetricsByKey isn't populated for a row
  const activeRowMap = new Map<string, FacetRow>();
  for (const r of activeRefererRows) {
    activeRowMap.set(String(r.key), r);
  }

  const getMetrics = (key: string): RefererMetricsSummary => {
    const direct = refererMetricsByKey[key] || refererMetricsByKey[normalizeRefererKey(key)];
    if (direct) return direct;
    const fromRow = activeRowMap.get(key);
    if (fromRow) {
      return {
        key,
        count: fromRow.count,
        bytes: fromRow.bytes,
        totalTimeMs: fromRow.totalTimeMs,
        avgTimeMs: fromRow.avgTimeMs,
        percent: fromRow.percent,
      };
    }
    return {
      key,
      count: 0,
      bytes: 0,
      totalTimeMs: 0,
      avgTimeMs: 0,
      percent: 0,
    };
  };

  for (const tag of targetTags) {
    const addedKeysLower = new Set<string>();
    const tagRows: TagExportRow[] = [];

    // 1. Add all directly assigned items on this tag
    for (const item of tag.items) {
      const m = getMetrics(item.key);
      const normKey = normalizeRefererKey(item.key);
      addedKeysLower.add(normKey);
      tagRows.push({
        tagId: tag.id,
        tagName: tag.name,
        tagColor: tag.color,
        refererKey: item.key,
        matchType: 'Direct',
        isDirect: true,
        matchedViaKey: item.key,
        depthLabel: formatRefererDepthLabel(item.depthAtTagging),
        count: m.count,
        percent: m.percent,
        bytes: m.bytes,
        avgTimeMs: m.avgTimeMs,
      });
    }

    // 2. Optionally include active-depth subdomain/URL rows that inherited this tag
    if (includeSubdomainMatches && tag.items.length > 0) {
      // Candidate keys from refererMetricsByKey and activeRefererRows
      const candidateKeys = new Set<string>();
      for (const r of activeRefererRows) {
        candidateKeys.add(String(r.key));
      }
      for (const k of Object.keys(refererMetricsByKey)) {
        candidateKeys.add(k);
      }

      for (const candKey of candidateKeys) {
        const normCand = normalizeRefererKey(candKey);
        if (addedKeysLower.has(normCand)) continue;

        for (const item of tag.items) {
          const match = doesRefererMatchTarget(candKey, item.key);
          if (match.matched && !match.isDirect) {
            const m = getMetrics(candKey);
            if (m.count <= 0) continue;
            addedKeysLower.add(normCand);
            tagRows.push({
              tagId: tag.id,
              tagName: tag.name,
              tagColor: tag.color,
              refererKey: candKey,
              matchType: `Inherited (via ${item.key})`,
              isDirect: false,
              matchedViaKey: item.key,
              depthLabel: formatRefererDepthLabel(activeDepth),
              count: m.count,
              percent: m.percent,
              bytes: m.bytes,
              avgTimeMs: m.avgTimeMs,
            });
            break;
          }
        }
      }
    }

    // Sort direct matches first or by descending request count
    tagRows.sort((a, b) => b.count - a.count || a.refererKey.localeCompare(b.refererKey));
    rows.push(...tagRows);
  }

  return rows;
}

/**
 * Escapes a single cell value according to RFC-4180 CSV rules.
 */
export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Generates an RFC-4180 CSV string for the provided TagExportRow list.
 */
export function buildTagsCsv(rows: readonly TagExportRow[]): string {
  const headers = [
    'Tag Name',
    'Referer',
    'Match Type',
    'Rollup Depth',
    'Requests',
    'Share %',
    'Total Bytes',
    'Avg Latency (ms)',
  ];

  const lines: string[] = [headers.map(escapeCsvCell).join(',')];

  for (const r of rows) {
    const line = [
      r.tagName,
      r.refererKey,
      r.matchType,
      r.depthLabel,
      r.count,
      r.percent.toFixed(2),
      r.bytes,
      r.avgTimeMs.toFixed(1),
    ]
      .map(escapeCsvCell)
      .join(',');
    lines.push(line);
  }

  return lines.join('\r\n') + '\r\n';
}
