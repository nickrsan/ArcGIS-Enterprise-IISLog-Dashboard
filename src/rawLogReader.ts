import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import {
  DictionariesPayload,
  FilterState,
  RawLogRecord,
  RawLogsApiResponse,
  UACategory,
} from './types';
import { classifyUri } from './classifiers/uriClassifier';
import { classifyUserAgent, decodeW3CToken } from './classifiers/uaClassifier';
import { getRefererKeyAtDepth, parseReferer } from './classifiers/refererParser';
import { doesRefererMatchTarget } from './client/tags';

export interface RawLogQueryOptions {
  filter: FilterState;
  limit: number;
  offset: number;
  search?: string;
}

export class RawLogReader {
  private logsDir: string;
  private dictionaries: DictionariesPayload;
  private serviceIdToLabel = new Map<number, string>();
  private uriIdToStem = new Map<number, string>();
  private uaIdToRaw = new Map<number, string>();

  constructor(projectRoot: string, dictionaries: DictionariesPayload) {
    this.logsDir = path.join(projectRoot, 'logs');
    this.dictionaries = dictionaries;

    for (const s of dictionaries.services) {
      this.serviceIdToLabel.set(s.id, s.label);
    }
    for (const u of dictionaries.uris) {
      this.uriIdToStem.set(u.id, u.stem);
    }
    for (const ua of dictionaries.userAgents) {
      this.uaIdToRaw.set(ua.id, ua.raw);
    }
  }

  public async queryRawLogs(options: RawLogQueryOptions): Promise<RawLogsApiResponse> {
    const startTime = Date.now();
    const { filter, limit, offset, search } = options;

    const hours = this.dictionaries.hours;
    const startIdx = Math.max(0, Math.min(filter.startHourIdx ?? 0, hours.length - 1));
    const endIdx = Math.max(startIdx, Math.min(filter.endHourIdx ?? hours.length - 1, hours.length - 1));

    const startIso = hours[startIdx] || '2026-09-01T00:00:00Z';
    const endIso = hours[endIdx] || '2026-12-14T23:00:00Z';

    const startDateStr = startIso.slice(0, 10); // "YYYY-MM-DD"
    const endDateStr = endIso.slice(0, 10);

    // Build fast filter sets
    const allowedServiceLabels =
      filter.selectedServiceIds && filter.selectedServiceIds.length > 0
        ? new Set(filter.selectedServiceIds.map((id) => this.serviceIdToLabel.get(id)).filter(Boolean) as string[])
        : null;

    const allowedUriStems =
      filter.selectedUriIds && filter.selectedUriIds.length > 0
        ? new Set(filter.selectedUriIds.map((id) => this.uriIdToStem.get(id)).filter(Boolean) as string[])
        : null;

    const allowedUaCategories =
      filter.selectedUaCategories && filter.selectedUaCategories.length > 0
        ? new Set<UACategory>(filter.selectedUaCategories)
        : null;

    const allowedUaRaws =
      filter.selectedUaIds && filter.selectedUaIds.length > 0
        ? new Set(filter.selectedUaIds.map((id) => this.uaIdToRaw.get(id)).filter(Boolean) as string[])
        : null;

    const selectedRefKeys =
      filter.selectedRefererKeys && filter.selectedRefererKeys.length > 0
        ? filter.selectedRefererKeys
        : null;

    const hasTagIdFilter =
      Boolean(filter.selectedTagIds && filter.selectedTagIds.length > 0);
    const tagFilterKeys = filter.tagFilterKeys || [];

    const allowedStatuses =
      filter.selectedStatuses && filter.selectedStatuses.length > 0
        ? new Set(filter.selectedStatuses)
        : null;

    const searchLower = search && search.trim().length > 0 ? search.trim().toLowerCase() : null;

    // Determine candidate daily files between startDateStr and endDateStr
    const allFiles = fs
      .readdirSync(this.logsDir)
      .filter((f) => /^u_ex\d{6}\.log$/i.test(f))
      .sort();

    const candidateFiles = allFiles.filter((f) => {
      const yymmdd = f.slice(4, 10);
      const fileDate = `20${yymmdd.slice(0, 2)}-${yymmdd.slice(2, 4)}-${yymmdd.slice(4, 6)}`;
      return fileDate >= startDateStr && fileDate <= endDateStr;
    });

    const records: RawLogRecord[] = [];
    let matchedCount = 0;
    let scannedLines = 0;
    let scannedFiles = 0;
    let hasMore = false;

    // Memoize URI and UA and Referer classification per query
    const uriMemo = new Map<string, ReturnType<typeof classifyUri>>();
    const uaMemo = new Map<string, ReturnType<typeof classifyUserAgent>>();
    const refMatchMemo = new Map<string, boolean>();

    for (const fileName of candidateFiles) {
      if (hasMore) break;
      const filePath = path.join(this.logsDir, fileName);
      if (!fs.existsSync(filePath)) continue;

      scannedFiles++;
      const stream = fs.createReadStream(filePath, {
        encoding: 'utf8',
        highWaterMark: 256 * 1024,
      });
      const rl = readline.createInterface({
        input: stream,
        crlfDelay: Infinity,
      });

      try {
        for await (const line of rl) {
          if (!line || line.charCodeAt(0) === 35 /* '#' */) {
            continue;
          }
          scannedLines++;

          const parts = line.split(' ');
          if (parts.length < 15) continue;

          const dateStr = parts[0];
          const timeStr = parts[1];
          const hourIso = `${dateStr}T${timeStr.slice(0, 2)}:00:00Z`;
          if (hourIso < startIso || hourIso > endIso) {
            continue;
          }

          const status = parseInt(parts[11], 10);
          if (allowedStatuses !== null) {
            const statusClass = Math.floor(status / 100);
            if (!allowedStatuses.has(status) && !allowedStatuses.has(statusClass)) {
              continue;
            }
          }

          const rawUa = parts[9];
          if (allowedUaRaws !== null && !allowedUaRaws.has(rawUa)) {
            continue;
          }

          let uaInfo = uaMemo.get(rawUa);
          if (!uaInfo) {
            uaInfo = classifyUserAgent(rawUa);
            if (uaMemo.size < 10000) uaMemo.set(rawUa, uaInfo);
          }

          if (allowedUaCategories !== null && !allowedUaCategories.has(uaInfo.category)) {
            continue;
          }

          const rawStem = parts[4];
          let uriInfo = uriMemo.get(rawStem);
          if (!uriInfo) {
            uriInfo = classifyUri(rawStem);
            if (uriMemo.size < 10000) uriMemo.set(rawStem, uriInfo);
          }

          if (filter.excludeHealthChecks) {
            const isHealth =
              uaInfo.isHealthProbe ||
              (uriInfo.isHealthProbe && uriInfo.operation === 'healthCheck');
            if (isHealth) continue;
          }

          if (allowedServiceLabels !== null && !allowedServiceLabels.has(uriInfo.serviceLabel)) {
            continue;
          }

          if (allowedUriStems !== null && !allowedUriStems.has(uriInfo.normalizedStem)) {
            continue;
          }

          const rawReferer = parts[10];
          if (selectedRefKeys !== null || hasTagIdFilter) {
            let refAllowed = refMatchMemo.get(rawReferer);
            if (refAllowed === undefined) {
              const parsedRef = parseReferer(rawReferer);
              const refKeyAtDepth = getRefererKeyAtDepth(parsedRef, filter.refererDepth);

              let matchesSelectedRef = true;
              if (selectedRefKeys !== null) {
                matchesSelectedRef = selectedRefKeys.some(
                  (target) =>
                    doesRefererMatchTarget(refKeyAtDepth, target).matched ||
                    doesRefererMatchTarget(parsedRef.host, target).matched ||
                    (rawReferer !== '-' && doesRefererMatchTarget(rawReferer, target).matched)
                );
              }

              let matchesTagFilter = true;
              if (hasTagIdFilter) {
                if (tagFilterKeys.length === 0) {
                  matchesTagFilter = false;
                } else {
                  matchesTagFilter = tagFilterKeys.some(
                    (target) =>
                      doesRefererMatchTarget(refKeyAtDepth, target).matched ||
                      doesRefererMatchTarget(parsedRef.host, target).matched ||
                      (rawReferer !== '-' && doesRefererMatchTarget(rawReferer, target).matched)
                  );
                }
              }

              refAllowed = matchesSelectedRef && matchesTagFilter;
              if (refMatchMemo.size < 10000) refMatchMemo.set(rawReferer, refAllowed);
            }
            if (!refAllowed) {
              continue;
            }
          }

          if (searchLower !== null) {
            if (!line.toLowerCase().includes(searchLower)) {
              continue;
            }
          }

          if (matchedCount >= offset && records.length < limit) {
            records.push({
              date: dateStr,
              time: timeStr,
              sIp: parts[2],
              method: parts[3],
              uriStem: rawStem,
              uriQuery: parts[5] === '-' ? '' : parts[5],
              sPort: parts[6],
              username: parts[7],
              cIp: parts[8],
              userAgent: decodeW3CToken(rawUa),
              referer: rawReferer === '-' ? '(Direct / None)' : rawReferer,
              status,
              substatus: parseInt(parts[12], 10) || 0,
              win32Status: parseInt(parts[13], 10) || 0,
              scBytes: parts.length > 14 ? parseInt(parts[14], 10) || 0 : 0,
              csBytes: parts.length > 15 ? parseInt(parts[15], 10) || 0 : 0,
              timeTaken: parts.length > 16 ? parseInt(parts[16], 10) || 0 : 0,
              serviceLabel: uriInfo.serviceLabel,
              uaCategory: uaInfo.category,
            });
          } else if (records.length >= limit) {
            hasMore = true;
            rl.close();
            stream.destroy();
            break;
          }

          matchedCount++;
        }
      } finally {
        stream.destroy();
      }
    }

    return {
      records,
      scannedLines,
      scannedFiles,
      hasMore,
      elapsedMs: Date.now() - startTime,
    };
  }
}
