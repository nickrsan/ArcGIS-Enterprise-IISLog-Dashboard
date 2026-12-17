import type { FilterState, TimezoneMode, UACategory } from '../types';

/**
 * Curated list of common IANA timezones shown at the top of the custom timezone selector.
 */
export const COMMON_TIMEZONES: readonly string[] = [
  'UTC',
  'America/Los_Angeles',
  'America/Denver',
  'America/Phoenix',
  'America/Chicago',
  'America/New_York',
  'America/Anchorage',
  'Pacific/Honolulu',
  'America/Toronto',
  'America/Vancouver',
  'America/Mexico_City',
  'America/Sao_Paulo',
  'Europe/London',
  'Europe/Paris',
  'Europe/Berlin',
  'Europe/Madrid',
  'Asia/Tokyo',
  'Asia/Seoul',
  'Asia/Singapore',
  'Asia/Kolkata',
  'Australia/Sydney',
  'Pacific/Auckland',
];

const VALID_UA_CATEGORIES = new Set<UACategory>(['browser', 'gis', 'monitoring', 'bot_script']);

/**
 * Returns the browser/runtime's local IANA timezone identifier, falling back to 'UTC'.
 */
export function getBrowserTimeZone(): string {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (resolved && isValidTimeZone(resolved)) {
      return resolved;
    }
  } catch {
    // Ignore Intl errors
  }
  return 'UTC';
}

/**
 * Checks whether a candidate string is a valid IANA timezone recognized by `Intl.DateTimeFormat`.
 */
export function isValidTimeZone(tz: string): boolean {
  const clean = (tz || '').trim();
  if (!clean) return false;
  if (clean.toUpperCase() === 'UTC') return true;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: clean });
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves the active IANA timezone string from the selected `TimezoneMode`,
 * custom timezone string, and browser timezone.
 */
export function resolveEffectiveTimeZone(
  mode: TimezoneMode,
  customTimeZone?: string,
  browserTimeZone?: string
): string {
  if (mode === 'utc') {
    return 'UTC';
  }
  if (mode === 'local') {
    const localCandidate = (browserTimeZone || getBrowserTimeZone()).trim();
    return isValidTimeZone(localCandidate) ? localCandidate : 'UTC';
  }
  const customCandidate = (customTimeZone || '').trim();
  if (isValidTimeZone(customCandidate)) {
    return customCandidate.toUpperCase() === 'UTC' ? 'UTC' : customCandidate;
  }
  const fallback = (browserTimeZone || getBrowserTimeZone()).trim();
  return isValidTimeZone(fallback) ? fallback : 'UTC';
}

/**
 * Returns a deduplicated list of supported IANA timezones, placing `COMMON_TIMEZONES`
 * first followed by all runtime-supported timezones from `Intl.supportedValuesOf('timeZone')`.
 */
export function getSupportedTimeZones(): string[] {
  const result: string[] = [];
  const seen = new Set<string>();

  const addTz = (tz: string) => {
    const trimmed = tz.trim();
    if (!trimmed || seen.has(trimmed)) return;
    if (isValidTimeZone(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
    }
  };

  for (const tz of COMMON_TIMEZONES) {
    addTz(tz);
  }

  try {
    const intlWithSupported = Intl as unknown as {
      supportedValuesOf?: (key: string) => string[];
    };
    if (typeof intlWithSupported.supportedValuesOf === 'function') {
      for (const tz of intlWithSupported.supportedValuesOf('timeZone')) {
        addTz(tz);
      }
    }
  } catch {
    // Runtime does not support Intl.supportedValuesOf
  }

  return result;
}

/**
 * Extracts a short timezone abbreviation (e.g. "UTC", "PDT", "PST", "EDT", "GMT+1")
 * for the given IANA timezone at a reference date/ISO string.
 */
export function getTimeZoneShortName(
  timeZone: string,
  referenceIsoOrDate?: string | Date
): string {
  const validTz = isValidTimeZone(timeZone) ? timeZone : 'UTC';
  if (validTz.toUpperCase() === 'UTC') {
    return 'UTC';
  }
  try {
    const refDate = referenceIsoOrDate
      ? typeof referenceIsoOrDate === 'string'
        ? new Date(referenceIsoOrDate)
        : referenceIsoOrDate
      : new Date();
    const safeDate = isNaN(refDate.getTime()) ? new Date() : refDate;
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: validTz,
      timeZoneName: 'short',
    }).formatToParts(safeDate);
    const tzPart = parts.find((p) => p.type === 'timeZoneName');
    return tzPart?.value || validTz;
  } catch {
    return validTz;
  }
}

/**
 * Formats a concise human-readable timezone label for UI headers (e.g., "UTC" or "America/Los_Angeles (PDT)").
 */
export function formatTimeZoneDisplayLabel(
  timeZone: string,
  referenceIso?: string
): string {
  const validTz = isValidTimeZone(timeZone) ? timeZone : 'UTC';
  if (validTz.toUpperCase() === 'UTC') {
    return 'UTC';
  }
  const shortAbbrev = getTimeZoneShortName(validTz, referenceIso);
  if (shortAbbrev && shortAbbrev !== validTz) {
    return `${validTz} (${shortAbbrev})`;
  }
  return validTz;
}

/**
 * Extracts numeric/string calendar parts (`year`, `month`, `day`, `hour`, `minute`, `second`)
 * for a `Date` in the specified IANA `timeZone`.
 */
function getDateTimePartsInZone(
  dt: Date,
  timeZone: string
): {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  second: string;
} {
  const validTz = isValidTimeZone(timeZone) ? timeZone : 'UTC';
  if (validTz.toUpperCase() === 'UTC') {
    const iso = dt.toISOString();
    return {
      year: iso.slice(0, 4),
      month: iso.slice(5, 7),
      day: iso.slice(8, 10),
      hour: iso.slice(11, 13),
      minute: iso.slice(14, 16),
      second: iso.slice(17, 19),
    };
  }

  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: validTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

  const parts = formatter.formatToParts(dt);
  let year = '1970';
  let month = '01';
  let day = '01';
  let hour = '00';
  let minute = '00';
  let second = '00';

  for (const p of parts) {
    if (p.type === 'year') year = p.value;
    else if (p.type === 'month') month = p.value.padStart(2, '0');
    else if (p.type === 'day') day = p.value.padStart(2, '0');
    else if (p.type === 'hour') {
      const hNum = Number(p.value) % 24;
      hour = String(hNum).padStart(2, '0');
    } else if (p.type === 'minute') minute = p.value.padStart(2, '0');
    else if (p.type === 'second') second = p.value.padStart(2, '0');
  }

  return { year, month, day, hour, minute, second };
}

/**
 * Converts a UTC ISO timestamp (e.g. "2026-09-01T07:00:00Z") into a `YYYY-MM-DDTHH:mm`
 * string formatted in the specified `timeZone`, suitable for `<input type="datetime-local">`.
 */
export function utcIsoToDateTimeLocalInput(utcIso: string, timeZone: string): string {
  if (!utcIso) return '';
  const dt = new Date(utcIso);
  if (isNaN(dt.getTime())) {
    return utcIso.slice(0, 16);
  }
  const parts = getDateTimePartsInZone(dt, timeZone);
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/**
 * Computes the timezone offset in milliseconds (`wallClockAsUtcMs - epochMs`) for a
 * given UTC epoch timestamp in `timeZone`.
 */
function getTimeZoneOffsetMsAtEpoch(epochMs: number, timeZone: string): number {
  const parts = getDateTimePartsInZone(new Date(epochMs), timeZone);
  const wallAsUtcMs = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second)
  );
  return wallAsUtcMs - epochMs;
}

/**
 * Converts a `<input type="datetime-local">` value (`YYYY-MM-DDTHH:mm`) interpreted
 * in `timeZone` back into a canonical UTC ISO hour string (`YYYY-MM-DDTHH:00:00Z`).
 */
export function dateTimeLocalInputToUtcIsoHour(
  localInputValue: string,
  timeZone: string
): string {
  const trimmed = (localInputValue || '').trim();
  if (!trimmed) return '';

  const match = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2})(?::(\d{2}))?(?::(\d{2}))?/
  );
  if (!match) return '';

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5] || '0');

  const validTz = isValidTimeZone(timeZone) ? timeZone : 'UTC';
  const naiveUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0);

  if (validTz.toUpperCase() === 'UTC') {
    const d = new Date(naiveUtcMs);
    return `${d.toISOString().slice(0, 13)}:00:00Z`;
  }

  // Two-pass offset refinement handles standard and Daylight Saving Time boundaries accurately
  const offset1 = getTimeZoneOffsetMsAtEpoch(naiveUtcMs, validTz);
  const candidate1 = naiveUtcMs - offset1;
  const offset2 = getTimeZoneOffsetMsAtEpoch(candidate1, validTz);
  const exactUtcMs = naiveUtcMs - offset2;

  const outDate = new Date(exactUtcMs);
  return `${outDate.toISOString().slice(0, 13)}:00:00Z`;
}

/**
 * Formats a W3C raw log UTC `date` ("YYYY-MM-DD") and `time` ("HH:MM:SS") into the
 * target display `timeZone` (e.g. "2026-09-01 17:00:02 PDT" or "2026-09-02 00:00:02 UTC").
 */
export function formatUtcTimestampForDisplay(
  dateStr: string,
  timeStr: string,
  timeZone: string
): string {
  const validTz = isValidTimeZone(timeZone) ? timeZone : 'UTC';
  if (validTz.toUpperCase() === 'UTC') {
    return `${dateStr} ${timeStr}`;
  }
  const iso = `${dateStr}T${timeStr}Z`;
  const dt = new Date(iso);
  if (isNaN(dt.getTime())) {
    return `${dateStr} ${timeStr}`;
  }
  const parts = getDateTimePartsInZone(dt, validTz);
  const abbrev = getTimeZoneShortName(validTz, dt);
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second} ${abbrev}`;
}

/**
 * Complete dashboard view state that is synchronized to and from the URL hash anchor (`#...`).
 */
export interface ShareableViewState {
  filter: FilterState;
  tzMode: TimezoneMode;
  customTimeZone: string;
  uriSearch: string;
  uaSearch: string;
  refererSearch: string;
  rawSearch: string;
  timeSeriesMetric: 'count' | 'bytes' | 'avgTimeMs';
  activeTab: 'facets' | 'raw';
}

/**
 * Serializes the current dashboard filter, time range, timezone, and view controls into
 * a compact, human-readable URL hash query string (without the leading `#`).
 */
export function serializeViewStateToHash(
  state: ShareableViewState,
  hours: readonly string[]
): string {
  const params = new URLSearchParams();
  const { filter } = state;
  const maxHourIdx = Math.max(0, hours.length - 1);

  // 1. Time Window (encoded as canonical UTC ISO hours when `hours` is loaded)
  const startIdx = Math.max(0, Math.min(filter.startHourIdx, maxHourIdx));
  const endIdx = Math.max(startIdx, Math.min(filter.endHourIdx, maxHourIdx));

  if (hours.length > 0) {
    const startIso = hours[startIdx];
    const endIso = hours[endIdx];
    if (startIso) params.set('start', startIso);
    if (endIso) params.set('end', endIso);
  } else {
    params.set('startIdx', String(filter.startHourIdx));
    params.set('endIdx', String(filter.endHourIdx));
  }

  // 2. Display Timezone
  params.set('tzMode', state.tzMode);
  if (state.tzMode === 'custom' && state.customTimeZone) {
    params.set('tz', state.customTimeZone);
  } else if (state.tzMode === 'local' && filter.displayTimeZone) {
    params.set('tz', filter.displayTimeZone);
  }

  // 3. Global & Facet Mode Toggles
  if (filter.excludeHealthChecks) {
    params.set('health', '1');
  }
  if (filter.uriMode !== 'service') {
    params.set('uriMode', filter.uriMode);
  }
  if (filter.uaMode !== 'category') {
    params.set('uaMode', filter.uaMode);
  }
  if (filter.refererDepth !== 3) {
    params.set('refDepth', String(filter.refererDepth));
  }

  // 4. Selected Facet Filters
  if (filter.selectedServiceIds.length > 0) {
    params.set('services', filter.selectedServiceIds.join(','));
  }
  if (filter.selectedUriIds.length > 0) {
    params.set('uris', filter.selectedUriIds.join(','));
  }
  if (filter.selectedUaCategories.length > 0) {
    params.set('uaCats', filter.selectedUaCategories.join(','));
  }
  if (filter.selectedUaIds.length > 0) {
    params.set('uas', filter.selectedUaIds.join(','));
  }
  if (filter.selectedStatuses.length > 0) {
    params.set('statuses', filter.selectedStatuses.join(','));
  }
  if (filter.selectedRefererKeys.length > 0) {
    params.set('refs', JSON.stringify(filter.selectedRefererKeys));
  }
  if (filter.selectedTagIds && filter.selectedTagIds.length > 0) {
    params.set('tags', filter.selectedTagIds.join(','));
  }
  if (filter.tagFilterKeys && filter.tagFilterKeys.length > 0) {
    // Also persist resolved tag domain keys so shared links work even on browsers without the sender's localStorage tags
    params.set('tagKeys', JSON.stringify(filter.tagFilterKeys));
  }

  // 5. Search Queries & Active View Controls
  if (state.uriSearch.trim()) {
    params.set('uriQ', state.uriSearch.trim());
  }
  if (state.uaSearch.trim()) {
    params.set('uaQ', state.uaSearch.trim());
  }
  if (state.refererSearch.trim()) {
    params.set('refQ', state.refererSearch.trim());
  }
  if (state.rawSearch.trim()) {
    params.set('rawQ', state.rawSearch.trim());
  }
  if (state.timeSeriesMetric !== 'count') {
    params.set('metric', state.timeSeriesMetric);
  }
  if (state.activeTab !== 'facets') {
    params.set('tab', state.activeTab);
  }

  return params.toString();
}

/**
 * Parses a URL hash string (e.g. `#start=2026-09-01T00:00:00Z&end=...` or `?...`)
 * and returns a normalized `ShareableViewState` merged over the provided defaults.
 */
export function parseViewStateFromHash(
  hashOrQuery: string,
  hours: readonly string[],
  defaultState: ShareableViewState
): ShareableViewState | null {
  const cleaned = (hashOrQuery || '').trim().replace(/^[#?]+/, '');
  if (!cleaned) {
    return null;
  }

  const params = new URLSearchParams(cleaned);
  if (Array.from(params.keys()).length === 0) {
    return null;
  }

  const maxHourIdx = Math.max(0, hours.length - 1);
  let startHourIdx = defaultState.filter.startHourIdx;
  let endHourIdx = defaultState.filter.endHourIdx;

  const startIso = params.get('start');
  const endIso = params.get('end');
  if (startIso && hours.length > 0) {
    startHourIdx = findNearestHourIndexInList(hours, startIso, false);
  } else if (params.has('startIdx')) {
    const parsedStart = Number(params.get('startIdx'));
    if (!isNaN(parsedStart)) {
      startHourIdx = Math.max(0, Math.min(parsedStart, maxHourIdx));
    }
  }

  if (endIso && hours.length > 0) {
    endHourIdx = findNearestHourIndexInList(hours, endIso, true);
  } else if (params.has('endIdx')) {
    const parsedEnd = Number(params.get('endIdx'));
    if (!isNaN(parsedEnd)) {
      endHourIdx = Math.max(0, Math.min(parsedEnd, maxHourIdx));
    }
  }
  if (endHourIdx < startHourIdx) {
    endHourIdx = startHourIdx;
  }

  // Timezone mode & custom timezone
  const rawTzMode = params.get('tzMode');
  const tzMode: TimezoneMode =
    rawTzMode === 'local' || rawTzMode === 'custom' || rawTzMode === 'utc'
      ? rawTzMode
      : defaultState.tzMode;

  let customTimeZone = defaultState.customTimeZone;
  const rawTz = params.get('tz');
  if (rawTz && isValidTimeZone(rawTz)) {
    if (tzMode === 'custom') {
      customTimeZone = rawTz;
    }
  }

  const displayTimeZone = resolveEffectiveTimeZone(tzMode, customTimeZone);

  // Modes & toggles
  const excludeHealthChecks =
    params.get('health') === '1' || params.get('health') === 'true';
  const uriMode: 'service' | 'raw' =
    params.get('uriMode') === 'raw' ? 'raw' : 'service';
  const uaMode: 'category' | 'raw' =
    params.get('uaMode') === 'raw' ? 'raw' : 'category';

  let refererDepth = 3;
  if (params.has('refDepth')) {
    const d = Number(params.get('refDepth'));
    if ([-1, 0, 1, 2, 3, 4, 5].includes(d)) {
      refererDepth = d;
    }
  }

  const parseNumberList = (val: string | null): number[] => {
    if (!val) return [];
    return val
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n));
  };

  const parseStringArrayParam = (val: string | null): string[] => {
    if (!val) return [];
    const trimmed = val.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.map((item) => String(item).trim()).filter(Boolean);
        }
      } catch {
        // Fallback to comma split
      }
    }
    return trimmed
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  };

  const selectedServiceIds = parseNumberList(params.get('services'));
  const selectedUriIds = parseNumberList(params.get('uris'));
  const selectedUaCategories = (params.get('uaCats') || '')
    .split(',')
    .map((s) => s.trim() as UACategory)
    .filter((c) => VALID_UA_CATEGORIES.has(c));
  const selectedUaIds = parseNumberList(params.get('uas'));
  const selectedStatuses = parseNumberList(params.get('statuses'));
  const selectedRefererKeys = parseStringArrayParam(params.get('refs'));
  const selectedTagIds = (params.get('tags') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const tagFilterKeys = parseStringArrayParam(params.get('tagKeys'));

  const rawMetric = params.get('metric');
  const timeSeriesMetric: 'count' | 'bytes' | 'avgTimeMs' =
    rawMetric === 'bytes' || rawMetric === 'avgTimeMs' ? rawMetric : 'count';

  const activeTab: 'facets' | 'raw' =
    params.get('tab') === 'raw' ? 'raw' : 'facets';

  return {
    filter: {
      startHourIdx,
      endHourIdx,
      excludeHealthChecks,
      uriMode,
      uaMode,
      refererDepth,
      selectedServiceIds,
      selectedUriIds,
      selectedUaCategories,
      selectedUaIds,
      selectedRefererKeys,
      selectedStatuses,
      selectedTagIds,
      tagFilterKeys,
      taggedRefererKeys: defaultState.filter.taggedRefererKeys || [],
      displayTimeZone,
    },
    tzMode,
    customTimeZone,
    uriSearch: params.get('uriQ') || '',
    uaSearch: params.get('uaQ') || '',
    refererSearch: params.get('refQ') || '',
    rawSearch: params.get('rawQ') || '',
    timeSeriesMetric,
    activeTab,
  };
}

function findNearestHourIndexInList(
  hours: readonly string[],
  isoHour: string,
  preferEnd: boolean
): number {
  const normalizedTarget = isoHour.length === 13 ? `${isoHour}:00:00Z` : isoHour;
  if (!preferEnd) {
    for (let i = 0; i < hours.length; i++) {
      if (hours[i] >= normalizedTarget) return i;
    }
    return 0;
  } else {
    for (let i = hours.length - 1; i >= 0; i--) {
      if (hours[i] <= normalizedTarget) return i;
    }
    return hours.length - 1;
  }
}
