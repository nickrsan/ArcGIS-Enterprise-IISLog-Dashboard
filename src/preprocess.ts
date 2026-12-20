import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import {
  CUBE_HEADER_BYTES,
  CUBE_MAGIC,
  CUBE_VERSION,
  DictionariesPayload,
  PersistentIdRegistry,
  RefererEntry,
  ServiceEntry,
  UriEntry,
  UserAgentEntry,
} from './types';
import { classifyUri } from './classifiers/uriClassifier';
import { classifyUserAgent } from './classifiers/uaClassifier';
import { parseReferer } from './classifiers/refererParser';

export interface DailyTupleRecord {
  h: number;      // hour index within day or ISO hour index in local table
  u: number;      // local uri index
  a: number;      // local ua index
  r: number;      // local referer index
  s: number;      // status code (e.g. 200)
  c: number;      // request count
  b: number;      // total sc-bytes
  t: number;      // total time-taken (ms)
}

export interface DailyCachePayload {
  version: number;
  fileName: string;
  fileSize: number;
  mtimeMs: number;
  totalLines: number;
  hours: string[];
  uris: string[];
  userAgents: string[];
  referers: string[];
  tuples: DailyTupleRecord[];
}

const DAILY_CACHE_VERSION = 1;
const ID_REGISTRY_VERSION = 1;
export const ID_REGISTRY_FILENAME = 'id-registry.json';

function parseServiceLabelToEntry(id: number, label: string): ServiceEntry {
  const trimmed = (label || '').trim() || '[System] -';
  if (trimmed.startsWith('[System]')) {
    const sysName = trimmed.slice('[System]'.length).trim() || '-';
    return {
      id,
      label: trimmed,
      folder: null,
      serviceName: sysName,
      serviceType: 'System',
    };
  }
  const typeMatch = trimmed.match(/^(.*)\s+\(([^()]+)\)$/);
  if (typeMatch) {
    const fullService = typeMatch[1].trim();
    const serviceType = typeMatch[2].trim();
    const slashIdx = fullService.lastIndexOf('/');
    if (slashIdx > 0) {
      return {
        id,
        label: trimmed,
        folder: fullService.slice(0, slashIdx),
        serviceName: fullService.slice(slashIdx + 1),
        serviceType,
      };
    }
    return {
      id,
      label: trimmed,
      folder: null,
      serviceName: fullService,
      serviceType,
    };
  }
  return {
    id,
    label: trimmed,
    folder: null,
    serviceName: trimmed,
    serviceType: 'MapServer',
  };
}

/**
 * Loads the persistent build-cache ID registry from `data/cache/id-registry.json`.
 * If `id-registry.json` does not exist yet, checks whether `data/dictionaries.json`
 * already exists and seeds all current `services`, `uris`, `userAgents`, and `referers`
 * in their exact `0..N-1` index order so existing browser localStorage and share links
 * remain 100% locked in.
 */
export function loadOrSeedIdRegistry(cacheDir: string, dataDir: string): PersistentIdRegistry {
  const registryPath = path.join(cacheDir, ID_REGISTRY_FILENAME);
  if (fs.existsSync(registryPath)) {
    try {
      const raw = fs.readFileSync(registryPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistentIdRegistry>;
      if (
        Array.isArray(parsed.services) &&
        Array.isArray(parsed.uris) &&
        Array.isArray(parsed.userAgents) &&
        Array.isArray(parsed.referers)
      ) {
        return {
          version: typeof parsed.version === 'number' ? parsed.version : ID_REGISTRY_VERSION,
          updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
          services: parsed.services.map((s) => String(s)),
          uris: parsed.uris.map((u) => String(u)),
          userAgents: parsed.userAgents.map((a) => String(a)),
          referers: parsed.referers.map((r) => String(r)),
        };
      }
    } catch {
      // Fall through to seed from dictionaries.json if registry is unreadable
    }
  }

  const dictPath = path.join(dataDir, 'dictionaries.json');
  if (fs.existsSync(dictPath)) {
    try {
      const rawDict = fs.readFileSync(dictPath, 'utf8');
      const parsedDict = JSON.parse(rawDict) as Partial<DictionariesPayload>;
      const seeded: PersistentIdRegistry = {
        version: ID_REGISTRY_VERSION,
        updatedAt: new Date().toISOString(),
        services: Array.isArray(parsedDict.services)
          ? parsedDict.services.map((s) => String(s.label))
          : [],
        uris: Array.isArray(parsedDict.uris)
          ? parsedDict.uris.map((u) => String(u.stem))
          : [],
        userAgents: Array.isArray(parsedDict.userAgents)
          ? parsedDict.userAgents.map((a) => String(a.raw))
          : [],
        referers: Array.isArray(parsedDict.referers)
          ? parsedDict.referers.map((r) => String(r.raw))
          : [],
      };
      saveIdRegistry(cacheDir, seeded);
      console.log(
        `[Preprocess] Seeded persistent ID registry from ${dictPath} (${seeded.services.length.toLocaleString()} services, ${seeded.uris.length.toLocaleString()} URIs, ${seeded.userAgents.length.toLocaleString()} UAs, ${seeded.referers.length.toLocaleString()} referers)`
      );
      return seeded;
    } catch {
      // Fall through to empty registry
    }
  }

  return {
    version: ID_REGISTRY_VERSION,
    updatedAt: new Date().toISOString(),
    services: [],
    uris: [],
    userAgents: [],
    referers: [],
  };
}

/**
 * Persists the updated `PersistentIdRegistry` to `data/cache/id-registry.json`.
 */
export function saveIdRegistry(cacheDir: string, registry: PersistentIdRegistry): void {
  fs.mkdirSync(cacheDir, { recursive: true });
  const registryPath = path.join(cacheDir, ID_REGISTRY_FILENAME);
  const payload: PersistentIdRegistry = {
    version: ID_REGISTRY_VERSION,
    updatedAt: new Date().toISOString(),
    services: registry.services,
    uris: registry.uris,
    userAgents: registry.userAgents,
    referers: registry.referers,
  };
  fs.writeFileSync(registryPath, JSON.stringify(payload));
}

export async function runPreprocess(projectRoot: string = process.cwd()): Promise<void> {
  const startTime = Date.now();
  const logsDir = path.join(projectRoot, 'logs');
  const dataDir = path.join(projectRoot, 'data');
  const cacheDir = path.join(dataDir, 'cache');

  if (!fs.existsSync(logsDir)) {
    throw new Error(`Logs directory not found at ${logsDir}`);
  }
  fs.mkdirSync(cacheDir, { recursive: true });

  const logFiles = fs
    .readdirSync(logsDir)
    .filter((f) => /^u_ex\d+\.log$/i.test(f))
    .sort();

  if (logFiles.length === 0) {
    throw new Error(`No u_ex*.log files found in ${logsDir}`);
  }

  console.log(`[Preprocess] Found ${logFiles.length} daily W3C log files in ${logsDir}`);

  let parsedCount = 0;
  let cachedCount = 0;

  for (let i = 0; i < logFiles.length; i++) {
    const fileName = logFiles[i];
    const logPath = path.join(logsDir, fileName);
    const cachePath = path.join(cacheDir, `${fileName}.json`);
    const stat = fs.statSync(logPath);

    let cacheValid = false;
    if (fs.existsSync(cachePath)) {
      try {
        // Read just the header metadata or full JSON to check validity
        const rawCache = fs.readFileSync(cachePath, 'utf8');
        const parsedCache = JSON.parse(rawCache) as DailyCachePayload;
        if (
          parsedCache.version === DAILY_CACHE_VERSION &&
          parsedCache.fileSize === stat.size &&
          Math.abs(parsedCache.mtimeMs - stat.mtimeMs) < 1000
        ) {
          cacheValid = true;
        }
      } catch {
        cacheValid = false;
      }
    }

    if (cacheValid) {
      cachedCount++;
      if ((i + 1) % 15 === 0 || i === logFiles.length - 1) {
        console.log(`[Preprocess] [${i + 1}/${logFiles.length}] Using cached summary for ${fileName}`);
      }
      continue;
    }

    const fileStart = Date.now();
    const summary = await parseSingleLogFile(logPath, fileName, stat.size, stat.mtimeMs);
    fs.writeFileSync(cachePath, JSON.stringify(summary));
    parsedCount++;
    const elapsed = ((Date.now() - fileStart) / 1000).toFixed(2);
    console.log(
      `[Preprocess] [${i + 1}/${logFiles.length}] Parsed ${fileName} (${summary.totalLines.toLocaleString()} rows -> ${summary.tuples.length.toLocaleString()} hourly tuples) in ${elapsed}s`
    );
  }

  console.log(
    `[Preprocess] Daily stage complete (${parsedCount} parsed, ${cachedCount} from cache). Merging global dictionaries and binary cube...`
  );

  await mergeDailyCaches(logFiles, cacheDir, dataDir);

  const totalSec = ((Date.now() - startTime) / 1000).toFixed(2);
  console.log(`[Preprocess] Completed in ${totalSec}s.`);
}

async function parseSingleLogFile(
  logPath: string,
  fileName: string,
  fileSize: number,
  mtimeMs: number
): Promise<DailyCachePayload> {
  const hours: string[] = [];
  const hourMap = new Map<string, number>();

  const uris: string[] = [];
  const uriMap = new Map<string, number>();

  const userAgents: string[] = [];
  const uaMap = new Map<string, number>();

  const referers: string[] = [];
  const refererMap = new Map<string, number>();

  // Raw stem -> normalized stem fast memoization cache per file
  const rawStemNormCache = new Map<string, number>();

  const tupleMap = new Map<string, DailyTupleRecord>();
  let totalLines = 0;

  const stream = fs.createReadStream(logPath, {
    encoding: 'utf8',
    highWaterMark: 1024 * 1024, // 1 MB stream buffer
  });

  const rl = readline.createInterface({
    input: stream,
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    if (!line || line.charCodeAt(0) === 35 /* '#' */) {
      continue;
    }

    // Standard W3C fields:
    // 0:date 1:time 2:s-ip 3:cs-method 4:cs-uri-stem 5:cs-uri-query 6:s-port 7:cs-username
    // 8:c-ip 9:cs(User-Agent) 10:cs(Referer) 11:sc-status 12:sc-substatus 13:sc-win32-status
    // 14:sc-bytes 15:cs-bytes 16:time-taken
    const parts = line.split(' ');
    if (parts.length < 15) {
      continue;
    }

    const dateStr = parts[0];
    const timeStr = parts[1];
    const rawStem = parts[4];
    const rawUa = parts[9];
    const rawReferer = parts[10];
    const statusCode = parseInt(parts[11], 10);
    if (isNaN(statusCode)) {
      continue;
    }

    const scBytes = parts.length > 14 ? parseInt(parts[14], 10) || 0 : 0;
    const timeTaken = parts.length > 16 ? parseInt(parts[16], 10) || 0 : 0;

    totalLines++;

    const hourIso = `${dateStr}T${timeStr.slice(0, 2)}:00:00Z`;
    let hIdx = hourMap.get(hourIso);
    if (hIdx === undefined) {
      hIdx = hours.length;
      hours.push(hourIso);
      hourMap.set(hourIso, hIdx);
    }

    let uIdx = rawStemNormCache.get(rawStem);
    if (uIdx === undefined) {
      const classified = classifyUri(rawStem);
      const normStem = classified.normalizedStem;
      uIdx = uriMap.get(normStem);
      if (uIdx === undefined) {
        uIdx = uris.length;
        uris.push(normStem);
        uriMap.set(normStem, uIdx);
      }
      if (rawStemNormCache.size < 50000) {
        rawStemNormCache.set(rawStem, uIdx);
      }
    }

    let aIdx = uaMap.get(rawUa);
    if (aIdx === undefined) {
      aIdx = userAgents.length;
      userAgents.push(rawUa);
      uaMap.set(rawUa, aIdx);
    }

    let rIdx = refererMap.get(rawReferer);
    if (rIdx === undefined) {
      rIdx = referers.length;
      referers.push(rawReferer);
      refererMap.set(rawReferer, rIdx);
    }

    const key = `${hIdx}|${uIdx}|${aIdx}|${rIdx}|${statusCode}`;
    const existing = tupleMap.get(key);
    if (existing !== undefined) {
      existing.c += 1;
      existing.b += scBytes;
      existing.t += timeTaken;
    } else {
      tupleMap.set(key, {
        h: hIdx,
        u: uIdx,
        a: aIdx,
        r: rIdx,
        s: statusCode,
        c: 1,
        b: scBytes,
        t: timeTaken,
      });
    }
  }

  return {
    version: DAILY_CACHE_VERSION,
    fileName,
    fileSize,
    mtimeMs,
    totalLines,
    hours,
    uris,
    userAgents,
    referers,
    tuples: Array.from(tupleMap.values()),
  };
}

export async function mergeDailyCaches(logFiles: string[], cacheDir: string, dataDir: string): Promise<void> {
  const dailySummaries: DailyCachePayload[] = [];
  const allHoursSet = new Set<string>();
  const allStatusesSet = new Set<number>();

  const idRegistry = loadOrSeedIdRegistry(cacheDir, dataDir);

  const globalServices: ServiceEntry[] = [];
  const serviceLabelToId = new Map<string, number>();

  const globalUris: UriEntry[] = [];
  const uriStemToId = new Map<string, number>();

  const globalUserAgents: UserAgentEntry[] = [];
  const uaRawToId = new Map<string, number>();

  const globalReferers: RefererEntry[] = [];
  const refererRawToId = new Map<string, number>();

  // 1. Pre-populate globalServices from idRegistry in permanent index order 0..N-1
  for (let i = 0; i < idRegistry.services.length; i++) {
    const label = idRegistry.services[i];
    if (!serviceLabelToId.has(label)) {
      const sid = globalServices.length;
      globalServices.push(parseServiceLabelToEntry(sid, label));
      serviceLabelToId.set(label, sid);
    }
  }

  // 2. Pre-populate globalUris from idRegistry in permanent index order 0..N-1
  //    (re-running classifyUri so classifier metadata updates in place while keeping uriId fixed)
  for (let i = 0; i < idRegistry.uris.length; i++) {
    const stem = idRegistry.uris[i];
    if (!uriStemToId.has(stem)) {
      const classified = classifyUri(stem);
      let serviceId = serviceLabelToId.get(classified.serviceLabel);
      if (serviceId === undefined) {
        serviceId = globalServices.length;
        globalServices.push({
          id: serviceId,
          label: classified.serviceLabel,
          folder: classified.folder,
          serviceName: classified.serviceName,
          serviceType: classified.serviceType,
        });
        serviceLabelToId.set(classified.serviceLabel, serviceId);
      } else {
        globalServices[serviceId] = {
          id: serviceId,
          label: classified.serviceLabel,
          folder: classified.folder,
          serviceName: classified.serviceName,
          serviceType: classified.serviceType,
        };
      }

      const uriId = globalUris.length;
      globalUris.push({
        id: uriId,
        stem: classified.normalizedStem,
        serviceId,
        operation: classified.operation,
        isHealthProbe: classified.isHealthProbe,
      });
      uriStemToId.set(stem, uriId);
      if (classified.normalizedStem !== stem && !uriStemToId.has(classified.normalizedStem)) {
        uriStemToId.set(classified.normalizedStem, uriId);
      }
    }
  }

  // 3. Pre-populate globalUserAgents from idRegistry in permanent index order 0..N-1
  for (let i = 0; i < idRegistry.userAgents.length; i++) {
    const rawUa = idRegistry.userAgents[i];
    if (!uaRawToId.has(rawUa)) {
      const classified = classifyUserAgent(rawUa);
      const uaId = globalUserAgents.length;
      globalUserAgents.push({
        id: uaId,
        raw: classified.raw,
        display: classified.display,
        category: classified.category,
        family: classified.family,
        isHealthProbe: classified.isHealthProbe,
      });
      uaRawToId.set(rawUa, uaId);
    }
  }

  // 4. Pre-populate globalReferers from idRegistry in permanent index order 0..N-1
  for (let i = 0; i < idRegistry.referers.length; i++) {
    const rawRef = idRegistry.referers[i];
    if (!refererRawToId.has(rawRef)) {
      const parsed = parseReferer(rawRef);
      const refId = globalReferers.length;
      globalReferers.push({
        id: refId,
        raw: parsed.raw,
        host: parsed.host,
        revLabels: parsed.revLabels,
        isIpOrSpecial: parsed.isIpOrSpecial,
      });
      refererRawToId.set(rawRef, refId);
    }
  }

  for (const fileName of logFiles) {
    const cachePath = path.join(cacheDir, `${fileName}.json`);
    const summary = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as DailyCachePayload;
    dailySummaries.push(summary);

    for (const h of summary.hours) {
      allHoursSet.add(h);
    }

    for (const normStem of summary.uris) {
      if (!uriStemToId.has(normStem)) {
        const classified = classifyUri(normStem);
        let serviceId = serviceLabelToId.get(classified.serviceLabel);
        if (serviceId === undefined) {
          serviceId = globalServices.length;
          globalServices.push({
            id: serviceId,
            label: classified.serviceLabel,
            folder: classified.folder,
            serviceName: classified.serviceName,
            serviceType: classified.serviceType,
          });
          serviceLabelToId.set(classified.serviceLabel, serviceId);
        }

        let uriId = uriStemToId.get(classified.normalizedStem);
        if (uriId === undefined) {
          uriId = globalUris.length;
          globalUris.push({
            id: uriId,
            stem: classified.normalizedStem,
            serviceId,
            operation: classified.operation,
            isHealthProbe: classified.isHealthProbe,
          });
          uriStemToId.set(classified.normalizedStem, uriId);
        }
        uriStemToId.set(normStem, uriId);
      }
    }

    for (const rawUa of summary.userAgents) {
      if (!uaRawToId.has(rawUa)) {
        const classified = classifyUserAgent(rawUa);
        const uaId = globalUserAgents.length;
        globalUserAgents.push({
          id: uaId,
          raw: classified.raw,
          display: classified.display,
          category: classified.category,
          family: classified.family,
          isHealthProbe: classified.isHealthProbe,
        });
        uaRawToId.set(rawUa, uaId);
      }
    }

    for (const rawRef of summary.referers) {
      if (!refererRawToId.has(rawRef)) {
        const parsed = parseReferer(rawRef);
        const refId = globalReferers.length;
        globalReferers.push({
          id: refId,
          raw: parsed.raw,
          host: parsed.host,
          revLabels: parsed.revLabels,
          isIpOrSpecial: parsed.isIpOrSpecial,
        });
        refererRawToId.set(rawRef, refId);
      }
    }

    for (const tup of summary.tuples) {
      allStatusesSet.add(tup.s);
    }
  }

  // Persist the updated ID registry to data/cache/id-registry.json (server build cache only)
  saveIdRegistry(cacheDir, {
    version: ID_REGISTRY_VERSION,
    updatedAt: new Date().toISOString(),
    services: globalServices.map((s) => s.label),
    uris: globalUris.map((u) => u.stem),
    userAgents: globalUserAgents.map((a) => a.raw),
    referers: globalReferers.map((r) => r.raw),
  });

  // Build continuous sorted hourly timeline from minHour to maxHour
  const observedHours = Array.from(allHoursSet).sort();
  const globalHours: string[] = [];
  const globalHourToIdx = new Map<string, number>();

  if (observedHours.length > 0) {
    const startMs = Date.parse(observedHours[0]);
    const endMs = Date.parse(observedHours[observedHours.length - 1]);
    for (let ts = startMs; ts <= endMs; ts += 3600_000) {
      const iso = new Date(ts).toISOString().slice(0, 13) + ':00:00Z';
      globalHourToIdx.set(iso, globalHours.length);
      globalHours.push(iso);
    }
  }

  const globalStatuses = Array.from(allStatusesSet).sort((a, b) => a - b);
  const statusToIdx = new Map<number, number>();
  globalStatuses.forEach((st, idx) => statusToIdx.set(st, idx));

  // Merge tuples across all daily files (in case two files share an hour boundary)
  interface GlobalTupleAccum {
    hourIdx: number;
    uriId: number;
    uaId: number;
    refererId: number;
    statusIdx: number;
    flags: number;
    count: number;
    totalBytes: number;
    totalTime: number;
  }

  const globalTupleMap = new Map<string, GlobalTupleAccum>();
  let totalRequests = 0;
  let totalBytes = 0;
  let totalTimeMs = 0;

  for (const summary of dailySummaries) {
    const localHourToGlobal = summary.hours.map((h) => globalHourToIdx.get(h) ?? 0);
    const localUriToGlobal = summary.uris.map((u) => uriStemToId.get(u) ?? 0);
    const localUaToGlobal = summary.userAgents.map((a) => uaRawToId.get(a) ?? 0);
    const localRefToGlobal = summary.referers.map((r) => refererRawToId.get(r) ?? 0);

    for (const tup of summary.tuples) {
      const hourIdx = localHourToGlobal[tup.h];
      const uriId = localUriToGlobal[tup.u];
      const uaId = localUaToGlobal[tup.a];
      const refererId = localRefToGlobal[tup.r];
      const statusIdx = statusToIdx.get(tup.s) ?? 0;

      const isHealth =
        globalUserAgents[uaId].isHealthProbe ||
        (globalUris[uriId].isHealthProbe && globalUris[uriId].operation === 'healthCheck');
      const flags = isHealth ? 1 : 0;

      const key = `${hourIdx}|${uriId}|${uaId}|${refererId}|${statusIdx}`;
      const existing = globalTupleMap.get(key);
      if (existing !== undefined) {
        existing.count += tup.c;
        existing.totalBytes += tup.b;
        existing.totalTime += tup.t;
      } else {
        globalTupleMap.set(key, {
          hourIdx,
          uriId,
          uaId,
          refererId,
          statusIdx,
          flags,
          count: tup.c,
          totalBytes: tup.b,
          totalTime: tup.t,
        });
      }

      totalRequests += tup.c;
      totalBytes += tup.b;
      totalTimeMs += tup.t;
    }
  }

  const mergedTuples = Array.from(globalTupleMap.values());

  // Sort merged tuples by hourIdx ascending for cache-friendly time-window scans
  mergedTuples.sort((a, b) => a.hourIdx - b.hourIdx || a.uriId - b.uriId);

  const rowCount = mergedTuples.length;

  // Write columnar binary cube:
  // Header: 16 bytes [magic: u32, version: u32, rowCount: u32, reserved: u32]
  // Body (aligned to 8 bytes by placing 8-byte arrays first, then 4-byte, 2-byte, 1-byte):
  // Wait — let's keep exact byte offsets deterministic and documented!
  // Let's check alignment for TypedArray views on a single ArrayBuffer in the Web Worker:
  // Float64Array requires byteOffset % 8 === 0
  // Uint32Array requires byteOffset % 4 === 0
  // Uint16Array requires byteOffset % 2 === 0
  // Header is 16 bytes (multiple of 8!).
  // If we order the columns in the file from largest element size to smallest:
  // 1. totalBytes: Float64Array[rowCount] (offset 16, size 8 * rowCount -> ends at multiple of 8)
  // 2. totalTime:  Float64Array[rowCount] (size 8 * rowCount -> ends at multiple of 8)
  // 3. uriId:      Uint32Array[rowCount]  (size 4 * rowCount -> ends at multiple of 4)
  // 4. uaId:       Uint32Array[rowCount]  (size 4 * rowCount -> ends at multiple of 4)
  // 5. refererId:  Uint32Array[rowCount]  (size 4 * rowCount -> ends at multiple of 4)
  // 6. count:      Uint32Array[rowCount]  (size 4 * rowCount -> ends at multiple of 4)
  // 7. hourIdx:    Uint16Array[rowCount]  (size 2 * rowCount -> ends at multiple of 2)
  // 8. statusIdx:  Uint8Array[rowCount]   (size 1 * rowCount)
  // 9. flags:      Uint8Array[rowCount]   (size 1 * rowCount)
  // Because 8+8+4+4+4+4+2+1+1 = 36 bytes per row, and every column starts at a natural multiple of its element byte size regardless of rowCount!
  const bytesPerRow = 36;
  const totalBufferBytes = CUBE_HEADER_BYTES + rowCount * bytesPerRow;
  const arrayBuf = new ArrayBuffer(totalBufferBytes);
  const headerView = new DataView(arrayBuf, 0, CUBE_HEADER_BYTES);
  headerView.setUint32(0, CUBE_MAGIC, true);
  headerView.setUint32(4, CUBE_VERSION, true);
  headerView.setUint32(8, rowCount, true);
  headerView.setUint32(12, 0, true);

  let offset = CUBE_HEADER_BYTES;
  const colTotalBytes = new Float64Array(arrayBuf, offset, rowCount);
  offset += rowCount * 8;
  const colTotalTime = new Float64Array(arrayBuf, offset, rowCount);
  offset += rowCount * 8;
  const colUriId = new Uint32Array(arrayBuf, offset, rowCount);
  offset += rowCount * 4;
  const colUaId = new Uint32Array(arrayBuf, offset, rowCount);
  offset += rowCount * 4;
  const colRefererId = new Uint32Array(arrayBuf, offset, rowCount);
  offset += rowCount * 4;
  const colCount = new Uint32Array(arrayBuf, offset, rowCount);
  offset += rowCount * 4;
  const colHourIdx = new Uint16Array(arrayBuf, offset, rowCount);
  offset += rowCount * 2;
  const colStatusIdx = new Uint8Array(arrayBuf, offset, rowCount);
  offset += rowCount * 1;
  const colFlags = new Uint8Array(arrayBuf, offset, rowCount);

  for (let i = 0; i < rowCount; i++) {
    const t = mergedTuples[i];
    colTotalBytes[i] = t.totalBytes;
    colTotalTime[i] = t.totalTime;
    colUriId[i] = t.uriId;
    colUaId[i] = t.uaId;
    colRefererId[i] = t.refererId;
    colCount[i] = t.count;
    colHourIdx[i] = t.hourIdx;
    colStatusIdx[i] = t.statusIdx;
    colFlags[i] = t.flags;
  }

  const cubePath = path.join(dataDir, 'cube.bin');
  fs.writeFileSync(cubePath, Buffer.from(arrayBuf));

  const dictionariesPayload: DictionariesPayload = {
    hours: globalHours,
    services: globalServices,
    uris: globalUris,
    userAgents: globalUserAgents,
    referers: globalReferers,
    statuses: globalStatuses,
    stats: {
      totalRequests,
      totalBytes,
      totalTimeMs,
      totalFiles: logFiles.length,
      totalTuples: rowCount,
      startDate: globalHours[0] ?? '',
      endDate: globalHours[globalHours.length - 1] ?? '',
    },
  };

  const dictPath = path.join(dataDir, 'dictionaries.json');
  fs.writeFileSync(dictPath, JSON.stringify(dictionariesPayload));

  console.log(`[Preprocess] Wrote ${dictPath}:`);
  console.log(`  - Hours:       ${globalHours.length.toLocaleString()}`);
  console.log(`  - Services:    ${globalServices.length.toLocaleString()}`);
  console.log(`  - URIs:        ${globalUris.length.toLocaleString()}`);
  console.log(`  - User-Agents: ${globalUserAgents.length.toLocaleString()}`);
  console.log(`  - Referers:    ${globalReferers.length.toLocaleString()}`);
  console.log(`  - Statuses:    ${globalStatuses.join(', ')}`);
  console.log(
    `[Preprocess] Wrote ${cubePath}: ${rowCount.toLocaleString()} tuples (${(totalBufferBytes / (1024 * 1024)).toFixed(2)} MB) representing ${totalRequests.toLocaleString()} requests.`
  );

  // Also emit static browser bundle (public/js/bundle.js and public/js/worker.js)
  // so public/index.html can be opened via any static server or directly in the browser without the Node server.
  try {
    const projectRoot = path.dirname(dataDir);
    const { writeStaticClientBundle } = require('./server');
    if (typeof writeStaticClientBundle === 'function') {
      writeStaticClientBundle(projectRoot);
      console.log(`[Preprocess] Updated static browser bundles in ${path.join(projectRoot, 'public', 'js')}`);
    }
  } catch {
    // Ignore if client files are not compiled yet
  }
}

if (require.main === module) {
  runPreprocess().catch((err) => {
    console.error('[Preprocess] Fatal error:', err);
    process.exit(1);
  });
}
