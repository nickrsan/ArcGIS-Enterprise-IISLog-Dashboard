var exports = {};
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CubeQueryEngine = void 0;
exports.doesRefererKeyMatchTarget = doesRefererKeyMatchTarget;
exports.sliceRefererAtDepth = sliceRefererAtDepth;
const CUBE_MAGIC = 0x49495343;
const CUBE_HEADER_BYTES = 16;
const UA_CATEGORY_LABELS = {
    browser: 'Typical Browser',
    gis: 'GIS Client',
    monitoring: 'Monitoring / Health Check',
    bot_script: 'Bots / Scripts',
};
const ALL_UA_CATEGORIES = ['browser', 'gis', 'bot_script', 'monitoring'];
class CubeQueryEngine {
    constructor(dicts, cubeBuffer) {
        // Precomputed referer depth mapping caches
        // depthKey -> { groupLabels: string[], refererIdToGroupId: Uint32Array }
        this.refererDepthCache = new Map();
        // Precomputed referer target mask cache: normalizedTargetKey -> Uint8Array[referers.length]
        this.refererTargetMaskCache = new Map();
        // Precomputed timezone calendar lookup cache: timeZone -> { hourOfDay, dayOfWeek, hourLabels, dayKeys }
        this.timeZoneLookupCache = new Map();
        this.dicts = dicts;
        const header = new DataView(cubeBuffer, 0, CUBE_HEADER_BYTES);
        const magic = header.getUint32(0, true);
        if (magic !== CUBE_MAGIC) {
            throw new Error(`Invalid cube.bin magic header: 0x${magic.toString(16)}`);
        }
        const rowCount = header.getUint32(8, true);
        this.rowCount = rowCount;
        let offset = CUBE_HEADER_BYTES;
        this.colTotalBytes = new Float64Array(cubeBuffer, offset, rowCount);
        offset += rowCount * 8;
        this.colTotalTime = new Float64Array(cubeBuffer, offset, rowCount);
        offset += rowCount * 8;
        this.colUriId = new Uint32Array(cubeBuffer, offset, rowCount);
        offset += rowCount * 4;
        this.colUaId = new Uint32Array(cubeBuffer, offset, rowCount);
        offset += rowCount * 4;
        this.colRefererId = new Uint32Array(cubeBuffer, offset, rowCount);
        offset += rowCount * 4;
        this.colCount = new Uint32Array(cubeBuffer, offset, rowCount);
        offset += rowCount * 4;
        this.colHourIdx = new Uint16Array(cubeBuffer, offset, rowCount);
        offset += rowCount * 2;
        this.colStatusIdx = new Uint8Array(cubeBuffer, offset, rowCount);
        offset += rowCount * 1;
        this.colFlags = new Uint8Array(cubeBuffer, offset, rowCount);
        // Precompute uriId -> serviceId
        this.uriToServiceId = new Uint32Array(dicts.uris.length);
        for (let i = 0; i < dicts.uris.length; i++) {
            this.uriToServiceId[i] = dicts.uris[i].serviceId;
        }
        // Precompute uaId -> categoryIdx (0: browser, 1: gis, 2: bot_script, 3: monitoring)
        this.uaToCategoryIdx = new Uint8Array(dicts.userAgents.length);
        for (let i = 0; i < dicts.userAgents.length; i++) {
            const cat = dicts.userAgents[i].category;
            this.uaToCategoryIdx[i] =
                cat === 'browser' ? 0 : cat === 'gis' ? 1 : cat === 'bot_script' ? 2 : 3;
        }
        // Precompute hour-of-day (0..23) and day-of-week (0..6) for each hourIdx
        this.hourOfDayByHourIdx = new Uint8Array(dicts.hours.length);
        this.dayOfWeekByHourIdx = new Uint8Array(dicts.hours.length);
        for (let i = 0; i < dicts.hours.length; i++) {
            const dt = new Date(dicts.hours[i]);
            this.hourOfDayByHourIdx[i] = dt.getUTCHours();
            this.dayOfWeekByHourIdx[i] = dt.getUTCDay();
        }
        this.serviceCounts = new Float64Array(dicts.services.length);
        this.serviceBytes = new Float64Array(dicts.services.length);
        this.serviceTimes = new Float64Array(dicts.services.length);
        this.uriCounts = new Float64Array(dicts.uris.length);
        this.uriBytes = new Float64Array(dicts.uris.length);
        this.uriTimes = new Float64Array(dicts.uris.length);
        this.uaCounts = new Float64Array(dicts.userAgents.length);
        this.uaBytes = new Float64Array(dicts.userAgents.length);
        this.uaTimes = new Float64Array(dicts.userAgents.length);
        this.refererCounts = new Float64Array(dicts.referers.length);
        this.refererBytes = new Float64Array(dicts.referers.length);
        this.refererTimes = new Float64Array(dicts.referers.length);
    }
    getRefererTargetMask(targetKey) {
        const norm = normalizeRefererKeyWorker(targetKey);
        const cached = this.refererTargetMaskCache.get(norm);
        if (cached)
            return cached;
        const referers = this.dicts.referers;
        const mask = new Uint8Array(referers.length);
        for (let i = 0; i < referers.length; i++) {
            const entry = referers[i];
            if (doesRefererKeyMatchTarget(entry.host, norm) ||
                (entry.raw !== '-' && doesRefererKeyMatchTarget(entry.raw, norm))) {
                mask[i] = 1;
            }
        }
        this.refererTargetMaskCache.set(norm, mask);
        return mask;
    }
    getRefererDepthMapping(depth) {
        const cached = this.refererDepthCache.get(depth);
        if (cached)
            return cached;
        const referers = this.dicts.referers;
        const groupLabels = [];
        const labelToId = new Map();
        const refererIdToGroupId = new Uint32Array(referers.length);
        for (let i = 0; i < referers.length; i++) {
            const entry = referers[i];
            const key = sliceRefererAtDepth(entry, depth);
            let gId = labelToId.get(key);
            if (gId === undefined) {
                gId = groupLabels.length;
                groupLabels.push(key);
                labelToId.set(key, gId);
            }
            refererIdToGroupId[i] = gId;
        }
        const built = { groupLabels, refererIdToGroupId };
        this.refererDepthCache.set(depth, built);
        return built;
    }
    /**
     * Returns a cached lookup table mapping each `hourIdx` in `dicts.hours` to its
     * hour-of-day (0..23), day-of-week (0=Sun..6=Sat), formatted hourly label, and
     * `YYYY-MM-DD` date key in the requested IANA `timeZone` (defaults to 'UTC').
     */
    getTimeZoneLookup(requestedTz) {
        const cleanTz = (requestedTz || 'UTC').trim() || 'UTC';
        const isUtc = cleanTz.toUpperCase() === 'UTC';
        const cacheKey = isUtc ? 'UTC' : cleanTz;
        const cached = this.timeZoneLookupCache.get(cacheKey);
        if (cached)
            return cached;
        const numHours = this.dicts.hours.length;
        if (isUtc) {
            const dayKeys = new Array(numHours);
            for (let i = 0; i < numHours; i++) {
                dayKeys[i] = this.dicts.hours[i].slice(0, 10);
            }
            const utcLookup = {
                hourOfDay: this.hourOfDayByHourIdx,
                dayOfWeek: this.dayOfWeekByHourIdx,
                hourLabels: this.dicts.hours,
                dayKeys,
            };
            this.timeZoneLookupCache.set('UTC', utcLookup);
            return utcLookup;
        }
        let formatter;
        try {
            formatter = new Intl.DateTimeFormat('en-US', {
                timeZone: cleanTz,
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                weekday: 'short',
                hour: '2-digit',
                minute: '2-digit',
                timeZoneName: 'short',
                hourCycle: 'h23',
            });
        }
        catch {
            return this.getTimeZoneLookup('UTC');
        }
        const weekdayMap = {
            Sun: 0,
            Mon: 1,
            Tue: 2,
            Wed: 3,
            Thu: 4,
            Fri: 5,
            Sat: 6,
        };
        const hourOfDay = new Uint8Array(numHours);
        const dayOfWeek = new Uint8Array(numHours);
        const hourLabels = new Array(numHours);
        const dayKeys = new Array(numHours);
        for (let i = 0; i < numHours; i++) {
            const dt = new Date(this.dicts.hours[i]);
            const parts = formatter.formatToParts(dt);
            let year = '1970';
            let month = '01';
            let day = '01';
            let hourNum = 0;
            let hourStr = '00';
            let dow = 0;
            let tzShort = cleanTz;
            for (const p of parts) {
                if (p.type === 'year')
                    year = p.value;
                else if (p.type === 'month')
                    month = p.value.padStart(2, '0');
                else if (p.type === 'day')
                    day = p.value.padStart(2, '0');
                else if (p.type === 'hour') {
                    hourNum = Number(p.value) % 24;
                    hourStr = String(hourNum).padStart(2, '0');
                }
                else if (p.type === 'weekday') {
                    dow = weekdayMap[p.value] ?? dt.getUTCDay();
                }
                else if (p.type === 'timeZoneName') {
                    tzShort = p.value;
                }
            }
            hourOfDay[i] = hourNum;
            dayOfWeek[i] = dow;
            const dayKey = `${year}-${month}-${day}`;
            dayKeys[i] = dayKey;
            hourLabels[i] = `${dayKey} ${hourStr}:00 ${tzShort}`;
        }
        const builtLookup = { hourOfDay, dayOfWeek, hourLabels, dayKeys };
        this.timeZoneLookupCache.set(cacheKey, builtLookup);
        return builtLookup;
    }
    executeQuery(filter, topNLimit = 150, uriSearch = '', uaSearch = '', refererSearch = '') {
        const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const numHours = this.dicts.hours.length;
        const startHour = Math.max(0, Math.min(filter.startHourIdx ?? 0, numHours - 1));
        const endHour = Math.max(startHour, Math.min(filter.endHourIdx ?? numHours - 1, numHours - 1));
        const excludeHealth = Boolean(filter.excludeHealthChecks);
        // Build fastUint8 lookup masks for each facet dimension (ignore out-of-range IDs safely)
        const validServiceIds = (filter.selectedServiceIds || []).filter((id) => Number.isInteger(id) && id >= 0 && id < this.dicts.services.length);
        const validUriIds = (filter.selectedUriIds || []).filter((id) => Number.isInteger(id) && id >= 0 && id < this.dicts.uris.length);
        const hasServiceFilter = validServiceIds.length > 0;
        const hasUriFilter = validUriIds.length > 0;
        let uriAllowedMask = null;
        if (hasServiceFilter || hasUriFilter) {
            uriAllowedMask = new Uint8Array(this.dicts.uris.length);
            const serviceSet = hasServiceFilter ? new Set(validServiceIds) : null;
            const uriSet = hasUriFilter ? new Set(validUriIds) : null;
            for (let i = 0; i < this.dicts.uris.length; i++) {
                const sMatch = serviceSet ? serviceSet.has(this.uriToServiceId[i]) : true;
                const uMatch = uriSet ? uriSet.has(i) : true;
                if (sMatch && uMatch) {
                    uriAllowedMask[i] = 1;
                }
            }
        }
        const validUaIds = (filter.selectedUaIds || []).filter((id) => Number.isInteger(id) && id >= 0 && id < this.dicts.userAgents.length);
        const hasUaCatFilter = filter.selectedUaCategories && filter.selectedUaCategories.length > 0;
        const hasUaIdFilter = validUaIds.length > 0;
        let uaAllowedMask = null;
        if (hasUaCatFilter || hasUaIdFilter) {
            uaAllowedMask = new Uint8Array(this.dicts.userAgents.length);
            const catSet = hasUaCatFilter ? new Set(filter.selectedUaCategories) : null;
            const idSet = hasUaIdFilter ? new Set(validUaIds) : null;
            for (let i = 0; i < this.dicts.userAgents.length; i++) {
                const cMatch = catSet ? catSet.has(this.dicts.userAgents[i].category) : true;
                const iMatch = idSet ? idSet.has(i) : true;
                if (cMatch && iMatch) {
                    uaAllowedMask[i] = 1;
                }
            }
        }
        const refMapping = this.getRefererDepthMapping(filter.refererDepth);
        const refIdToGroup = refMapping.refererIdToGroupId;
        const numRefGroups = refMapping.groupLabels.length;
        const hasRefFilter = filter.selectedRefererKeys && filter.selectedRefererKeys.length > 0;
        const hasTagIdFilter = filter.selectedTagIds && filter.selectedTagIds.length > 0;
        const tagFilterKeys = filter.tagFilterKeys || [];
        let refIdAllowedMask = null;
        if (hasRefFilter || hasTagIdFilter) {
            const numReferers = this.dicts.referers.length;
            let selectedRefMask = null;
            if (hasRefFilter) {
                selectedRefMask = new Uint8Array(numReferers);
                for (const key of filter.selectedRefererKeys) {
                    const m = this.getRefererTargetMask(key);
                    for (let r = 0; r < numReferers; r++) {
                        if (m[r] === 1)
                            selectedRefMask[r] = 1;
                    }
                }
            }
            let selectedTagMask = null;
            if (hasTagIdFilter) {
                selectedTagMask = new Uint8Array(numReferers);
                for (const key of tagFilterKeys) {
                    const m = this.getRefererTargetMask(key);
                    for (let r = 0; r < numReferers; r++) {
                        if (m[r] === 1)
                            selectedTagMask[r] = 1;
                    }
                }
            }
            if (selectedRefMask && selectedTagMask) {
                refIdAllowedMask = new Uint8Array(numReferers);
                for (let r = 0; r < numReferers; r++) {
                    if (selectedRefMask[r] === 1 && selectedTagMask[r] === 1) {
                        refIdAllowedMask[r] = 1;
                    }
                }
            }
            else {
                refIdAllowedMask = selectedRefMask || selectedTagMask;
            }
        }
        const hasStatusFilter = filter.selectedStatuses && filter.selectedStatuses.length > 0;
        let statusIdxAllowedMask = null;
        if (hasStatusFilter) {
            statusIdxAllowedMask = new Uint8Array(this.dicts.statuses.length);
            const stSet = new Set(filter.selectedStatuses);
            for (let s = 0; s < this.dicts.statuses.length; s++) {
                const code = this.dicts.statuses[s];
                const cls = Math.floor(code / 100);
                if (stSet.has(code) || stSet.has(cls)) {
                    statusIdxAllowedMask[s] = 1;
                }
            }
        }
        // Reset accumulation buffers
        const useServiceRollup = filter.uriMode === 'service';
        if (useServiceRollup) {
            this.serviceCounts.fill(0);
            this.serviceBytes.fill(0);
            this.serviceTimes.fill(0);
        }
        else {
            this.uriCounts.fill(0);
            this.uriBytes.fill(0);
            this.uriTimes.fill(0);
        }
        this.uaCounts.fill(0);
        this.uaBytes.fill(0);
        this.uaTimes.fill(0);
        const hasTaggedKeys = filter.taggedRefererKeys && filter.taggedRefererKeys.length > 0;
        if (hasTaggedKeys) {
            this.refererCounts.fill(0);
            this.refererBytes.fill(0);
            this.refererTimes.fill(0);
        }
        const refGroupCounts = new Float64Array(numRefGroups);
        const refGroupBytes = new Float64Array(numRefGroups);
        const refGroupTimes = new Float64Array(numRefGroups);
        const hourCounts = new Float64Array(numHours);
        const hourBytes = new Float64Array(numHours);
        const hourTimes = new Float64Array(numHours);
        const hourOfDayHistogram = new Float64Array(24);
        const dayOfWeekHistogram = new Float64Array(7);
        const statusCounts = new Float64Array(this.dicts.statuses.length);
        const statusBytes = new Float64Array(this.dicts.statuses.length);
        let totalRequests = 0;
        let totalBytes = 0;
        let totalTimeMs = 0;
        let matchedTuples = 0;
        // Binary search for starting tuple row since colHourIdx is sorted ascending
        const colHourIdx = this.colHourIdx;
        const rowCount = this.rowCount;
        let lo = 0;
        let hi = rowCount - 1;
        let startRow = 0;
        while (lo <= hi) {
            const mid = (lo + hi) >>> 1;
            if (colHourIdx[mid] < startHour) {
                lo = mid + 1;
            }
            else {
                startRow = mid;
                hi = mid - 1;
            }
        }
        const colFlags = this.colFlags;
        const colStatusIdx = this.colStatusIdx;
        const colUriId = this.colUriId;
        const colUaId = this.colUaId;
        const colRefererId = this.colRefererId;
        const colCount = this.colCount;
        const colTotalBytes = this.colTotalBytes;
        const colTotalTime = this.colTotalTime;
        const uriToServiceId = this.uriToServiceId;
        const tzLookup = this.getTimeZoneLookup(filter.displayTimeZone);
        const hourOfDayByHourIdx = tzLookup.hourOfDay;
        const dayOfWeekByHourIdx = tzLookup.dayOfWeek;
        const compiledRules = filter.ruleGroups && filter.ruleGroups.length > 0
            ? this.compileRuleGroups(filter.ruleGroups, filter.refererTags || [])
            : [];
        const hasCompiledRules = compiledRules.length > 0;
        let simBlockedRequests = 0;
        let simBlockedBytes = 0;
        for (let i = startRow; i < rowCount; i++) {
            const h = colHourIdx[i];
            if (h > endHour) {
                break;
            }
            if (excludeHealth && (colFlags[i] & 1) !== 0) {
                continue;
            }
            const stIdx = colStatusIdx[i];
            if (statusIdxAllowedMask !== null && statusIdxAllowedMask[stIdx] === 0) {
                continue;
            }
            const uId = colUriId[i];
            if (uriAllowedMask !== null && uriAllowedMask[uId] === 0) {
                continue;
            }
            const aId = colUaId[i];
            if (uaAllowedMask !== null && uaAllowedMask[aId] === 0) {
                continue;
            }
            const rId = colRefererId[i];
            if (refIdAllowedMask !== null && refIdAllowedMask[rId] === 0) {
                continue;
            }
            const rGroup = refIdToGroup[rId];
            const c = colCount[i];
            const b = colTotalBytes[i];
            const t = colTotalTime[i];
            matchedTuples++;
            totalRequests += c;
            totalBytes += b;
            totalTimeMs += t;
            if (hasCompiledRules) {
                const isHealthTuple = (colFlags[i] & 1) !== 0;
                for (let gIdx = 0; gIdx < compiledRules.length; gIdx++) {
                    const cg = compiledRules[gIdx];
                    if (cg.exemptHealthChecks && isHealthTuple) {
                        continue;
                    }
                    if (cg.unconditionalBlockUriMask !== null && cg.unconditionalBlockUriMask[uId] === 1) {
                        if (cg.explicitAllowUaOverrideMask === null || cg.explicitAllowUaOverrideMask[aId] === 0) {
                            cg.matchedScopeRequests += c;
                            cg.blockedRequests += c;
                            cg.blockedBytes += b;
                            simBlockedRequests += c;
                            simBlockedBytes += b;
                            break;
                        }
                    }
                    if (cg.scopeUriMask === null || cg.scopeUriMask[uId] === 1) {
                        cg.matchedScopeRequests += c;
                        if ((cg.blockedUaMask !== null && cg.blockedUaMask[aId] === 1) ||
                            (cg.blockedRefMask !== null && cg.blockedRefMask[rId] === 1)) {
                            cg.blockedRequests += c;
                            cg.blockedBytes += b;
                            simBlockedRequests += c;
                            simBlockedBytes += b;
                            break;
                        }
                        if (cg.allowedRefMask !== null && cg.allowedRefMask[rId] === 0) {
                            cg.blockedRequests += c;
                            cg.blockedBytes += b;
                            simBlockedRequests += c;
                            simBlockedBytes += b;
                            break;
                        }
                        if (cg.allowedUaMask !== null && cg.allowedUaMask[aId] === 0) {
                            cg.blockedRequests += c;
                            cg.blockedBytes += b;
                            simBlockedRequests += c;
                            simBlockedBytes += b;
                            break;
                        }
                        if (cg.isPureAllowEndpointRule) {
                            break;
                        }
                    }
                }
            }
            hourCounts[h] += c;
            hourBytes[h] += b;
            hourTimes[h] += t;
            hourOfDayHistogram[hourOfDayByHourIdx[h]] += c;
            dayOfWeekHistogram[dayOfWeekByHourIdx[h]] += c;
            statusCounts[stIdx] += c;
            statusBytes[stIdx] += b;
            if (useServiceRollup) {
                const sId = uriToServiceId[uId];
                this.serviceCounts[sId] += c;
                this.serviceBytes[sId] += b;
                this.serviceTimes[sId] += t;
            }
            else {
                this.uriCounts[uId] += c;
                this.uriBytes[uId] += b;
                this.uriTimes[uId] += t;
            }
            this.uaCounts[aId] += c;
            this.uaBytes[aId] += b;
            this.uaTimes[aId] += t;
            refGroupCounts[rGroup] += c;
            refGroupBytes[rGroup] += b;
            refGroupTimes[rGroup] += t;
            if (hasTaggedKeys) {
                this.refererCounts[rId] += c;
                this.refererBytes[rId] += b;
                this.refererTimes[rId] += t;
            }
        }
        // Build Time Series (hourly if <= 14 days / 336 hours, otherwise daily)
        const spanHours = endHour - startHour + 1;
        const timeGranularity = spanHours <= 336 ? 'hour' : 'day';
        const timeSeries = [];
        if (timeGranularity === 'hour') {
            for (let h = startHour; h <= endHour; h++) {
                const c = hourCounts[h];
                timeSeries.push({
                    hourIdx: h,
                    label: tzLookup.hourLabels[h],
                    count: c,
                    bytes: hourBytes[h],
                    avgTimeMs: c > 0 ? hourTimes[h] / c : 0,
                });
            }
        }
        else {
            const dayMap = new Map();
            for (let h = startHour; h <= endHour; h++) {
                const dayKey = tzLookup.dayKeys[h];
                let bucket = dayMap.get(dayKey);
                if (!bucket) {
                    bucket = { firstHourIdx: h, count: 0, bytes: 0, time: 0 };
                    dayMap.set(dayKey, bucket);
                }
                bucket.count += hourCounts[h];
                bucket.bytes += hourBytes[h];
                bucket.time += hourTimes[h];
            }
            for (const [dayKey, b] of dayMap.entries()) {
                timeSeries.push({
                    hourIdx: b.firstHourIdx,
                    label: dayKey,
                    count: b.count,
                    bytes: b.bytes,
                    avgTimeMs: b.count > 0 ? b.time / b.count : 0,
                });
            }
        }
        // Build Status Breakdown
        const statusBreakdown = [];
        for (let s = 0; s < this.dicts.statuses.length; s++) {
            const c = statusCounts[s];
            if (c > 0) {
                statusBreakdown.push({
                    status: this.dicts.statuses[s],
                    count: c,
                    bytes: statusBytes[s],
                    percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,
                });
            }
        }
        statusBreakdown.sort((a, b) => b.count - a.count);
        // Build URI / Service Facet Rows
        const uriSearchLower = uriSearch.trim().toLowerCase();
        const uriRowsAll = [];
        let totalDistinctUris = 0;
        if (useServiceRollup) {
            const selectedSet = new Set(filter.selectedServiceIds);
            for (let sId = 0; sId < this.dicts.services.length; sId++) {
                const c = this.serviceCounts[sId];
                if (c <= 0 && !selectedSet.has(sId))
                    continue;
                totalDistinctUris++;
                const srv = this.dicts.services[sId];
                if (uriSearchLower && !srv.label.toLowerCase().includes(uriSearchLower)) {
                    continue;
                }
                uriRowsAll.push({
                    key: sId,
                    label: srv.label,
                    sublabel: srv.serviceType,
                    category: srv.folder || srv.serviceType,
                    count: c,
                    bytes: this.serviceBytes[sId],
                    totalTimeMs: this.serviceTimes[sId],
                    avgTimeMs: c > 0 ? this.serviceTimes[sId] / c : 0,
                    percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,
                    isSelected: selectedSet.has(sId),
                });
            }
        }
        else {
            const selectedSet = new Set(filter.selectedUriIds);
            for (let uId = 0; uId < this.dicts.uris.length; uId++) {
                const c = this.uriCounts[uId];
                if (c <= 0 && !selectedSet.has(uId))
                    continue;
                totalDistinctUris++;
                const u = this.dicts.uris[uId];
                const srv = this.dicts.services[u.serviceId];
                if (uriSearchLower &&
                    !u.stem.toLowerCase().includes(uriSearchLower) &&
                    !srv.label.toLowerCase().includes(uriSearchLower)) {
                    continue;
                }
                uriRowsAll.push({
                    key: uId,
                    label: u.stem,
                    sublabel: `${srv.label} • ${u.operation}`,
                    category: u.operation,
                    count: c,
                    bytes: this.uriBytes[uId],
                    totalTimeMs: this.uriTimes[uId],
                    avgTimeMs: c > 0 ? this.uriTimes[uId] / c : 0,
                    percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,
                    isSelected: selectedSet.has(uId),
                });
            }
        }
        uriRowsAll.sort((a, b) => Number(b.isSelected) - Number(a.isSelected) || b.count - a.count);
        const uriRows = uriRowsAll.slice(0, topNLimit);
        // Build User-Agent Facet Rows
        const uaSearchLower = uaSearch.trim().toLowerCase();
        const uaRows = [];
        let totalDistinctUas = 0;
        const selectedUaIdSet = new Set(filter.selectedUaIds);
        const selectedUaCatSet = new Set(filter.selectedUaCategories);
        for (let aId = 0; aId < this.dicts.userAgents.length; aId++) {
            if (this.uaCounts[aId] > 0)
                totalDistinctUas++;
        }
        if (filter.uaMode === 'category') {
            const catGroups = new Map();
            for (const cat of ALL_UA_CATEGORIES) {
                catGroups.set(cat, { count: 0, bytes: 0, time: 0, children: [] });
            }
            for (let aId = 0; aId < this.dicts.userAgents.length; aId++) {
                const c = this.uaCounts[aId];
                const isSel = selectedUaIdSet.has(aId);
                if (c <= 0 && !isSel)
                    continue;
                const ua = this.dicts.userAgents[aId];
                if (uaSearchLower &&
                    !ua.display.toLowerCase().includes(uaSearchLower) &&
                    !ua.family.toLowerCase().includes(uaSearchLower) &&
                    !UA_CATEGORY_LABELS[ua.category].toLowerCase().includes(uaSearchLower)) {
                    continue;
                }
                const grp = catGroups.get(ua.category);
                grp.count += c;
                grp.bytes += this.uaBytes[aId];
                grp.time += this.uaTimes[aId];
                grp.children.push({
                    key: aId,
                    label: ua.display,
                    sublabel: ua.family,
                    category: ua.category,
                    count: c,
                    bytes: this.uaBytes[aId],
                    totalTimeMs: this.uaTimes[aId],
                    avgTimeMs: c > 0 ? this.uaTimes[aId] / c : 0,
                    percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,
                    isSelected: isSel,
                });
            }
            for (const cat of ALL_UA_CATEGORIES) {
                const grp = catGroups.get(cat);
                const isCatSelected = selectedUaCatSet.has(cat);
                if (grp.count <= 0 && !isCatSelected && grp.children.length === 0)
                    continue;
                grp.children.sort((a, b) => Number(b.isSelected) - Number(a.isSelected) || b.count - a.count);
                const totalChildrenCount = grp.children.length;
                const topChildren = grp.children.slice(0, 50);
                uaRows.push({
                    key: cat,
                    label: UA_CATEGORY_LABELS[cat],
                    sublabel: `${totalChildrenCount.toLocaleString()} distinct strings`,
                    category: cat,
                    count: grp.count,
                    bytes: grp.bytes,
                    totalTimeMs: grp.time,
                    avgTimeMs: grp.count > 0 ? grp.time / grp.count : 0,
                    percent: totalRequests > 0 ? (grp.count / totalRequests) * 100 : 0,
                    isSelected: isCatSelected,
                    children: topChildren,
                });
            }
            uaRows.sort((a, b) => Number(b.isSelected) - Number(a.isSelected) || b.count - a.count);
        }
        else {
            const allRawUaRows = [];
            for (let aId = 0; aId < this.dicts.userAgents.length; aId++) {
                const c = this.uaCounts[aId];
                const isSel = selectedUaIdSet.has(aId);
                if (c <= 0 && !isSel)
                    continue;
                const ua = this.dicts.userAgents[aId];
                if (uaSearchLower &&
                    !ua.display.toLowerCase().includes(uaSearchLower) &&
                    !ua.family.toLowerCase().includes(uaSearchLower)) {
                    continue;
                }
                allRawUaRows.push({
                    key: aId,
                    label: ua.display,
                    sublabel: `${UA_CATEGORY_LABELS[ua.category]} • ${ua.family}`,
                    category: ua.category,
                    count: c,
                    bytes: this.uaBytes[aId],
                    totalTimeMs: this.uaTimes[aId],
                    avgTimeMs: c > 0 ? this.uaTimes[aId] / c : 0,
                    percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,
                    isSelected: isSel,
                });
            }
            allRawUaRows.sort((a, b) => Number(b.isSelected) - Number(a.isSelected) || b.count - a.count);
            uaRows.push(...allRawUaRows.slice(0, topNLimit));
        }
        // Build Referer Facet Rows at active depth
        const refSearchLower = refererSearch.trim().toLowerCase();
        const selectedRefSet = new Set(filter.selectedRefererKeys);
        const allRefRows = [];
        let totalDistinctReferers = 0;
        for (let gId = 0; gId < numRefGroups; gId++) {
            const c = refGroupCounts[gId];
            const label = refMapping.groupLabels[gId];
            const isSel = selectedRefSet.has(label);
            if (c <= 0 && !isSel)
                continue;
            totalDistinctReferers++;
            if (refSearchLower && !label.toLowerCase().includes(refSearchLower)) {
                continue;
            }
            allRefRows.push({
                key: label,
                label,
                count: c,
                bytes: refGroupBytes[gId],
                totalTimeMs: refGroupTimes[gId],
                avgTimeMs: c > 0 ? refGroupTimes[gId] / c : 0,
                percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,
                isSelected: isSel,
            });
        }
        allRefRows.sort((a, b) => Number(b.isSelected) - Number(a.isSelected) || b.count - a.count);
        const refererRows = allRefRows.slice(0, topNLimit);
        // Build exact metrics lookup for tagged referers and their active-depth matches
        const refererMetricsByKey = {};
        for (const r of refererRows) {
            const k = String(r.key);
            refererMetricsByKey[k] = {
                key: k,
                count: r.count,
                bytes: r.bytes,
                totalTimeMs: r.totalTimeMs,
                avgTimeMs: r.avgTimeMs,
                percent: r.percent,
            };
        }
        if (hasTaggedKeys && filter.taggedRefererKeys) {
            const numReferers = this.dicts.referers.length;
            for (const targetKey of filter.taggedRefererKeys) {
                const mask = this.getRefererTargetMask(targetKey);
                let c = 0;
                let b = 0;
                let t = 0;
                for (let r = 0; r < numReferers; r++) {
                    if (mask[r] === 1) {
                        c += this.refererCounts[r];
                        b += this.refererBytes[r];
                        t += this.refererTimes[r];
                    }
                }
                const summary = {
                    key: targetKey,
                    count: c,
                    bytes: b,
                    totalTimeMs: t,
                    avgTimeMs: c > 0 ? t / c : 0,
                    percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,
                };
                refererMetricsByKey[targetKey] = summary;
                refererMetricsByKey[normalizeRefererKeyWorker(targetKey)] = summary;
            }
            // Also include active-depth group rows that match any tagged referer key even if outside topNLimit
            const normalizedTargets = filter.taggedRefererKeys.map(normalizeRefererKeyWorker);
            for (let gId = 0; gId < numRefGroups; gId++) {
                const c = refGroupCounts[gId];
                if (c <= 0)
                    continue;
                const label = refMapping.groupLabels[gId];
                if (refererMetricsByKey[label])
                    continue;
                for (const targ of normalizedTargets) {
                    if (doesRefererKeyMatchTarget(label, targ)) {
                        const b = refGroupBytes[gId];
                        const t = refGroupTimes[gId];
                        refererMetricsByKey[label] = {
                            key: label,
                            count: c,
                            bytes: b,
                            totalTimeMs: t,
                            avgTimeMs: c > 0 ? t / c : 0,
                            percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,
                        };
                        break;
                    }
                }
            }
        }
        let ruleImpact;
        if (filter.ruleGroups) {
            const byGroupId = {};
            for (const g of filter.ruleGroups) {
                byGroupId[g.id] = {
                    blockedRequests: 0,
                    blockedBytes: 0,
                    matchedScopeRequests: 0,
                };
            }
            for (const cg of compiledRules) {
                byGroupId[cg.id] = {
                    blockedRequests: cg.blockedRequests,
                    blockedBytes: cg.blockedBytes,
                    matchedScopeRequests: cg.matchedScopeRequests,
                };
            }
            ruleImpact = {
                totalEvaluatedRequests: totalRequests,
                totalEvaluatedBytes: totalBytes,
                blockedRequests: simBlockedRequests,
                blockedBytes: simBlockedBytes,
                blockedPercent: totalRequests > 0 ? (simBlockedRequests / totalRequests) * 100 : 0,
                allowedRequests: Math.max(0, totalRequests - simBlockedRequests),
                allowedBytes: Math.max(0, totalBytes - simBlockedBytes),
                byGroupId,
            };
        }
        const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
        return {
            totalRequests,
            totalBytes,
            totalTimeMs,
            avgTimeMs: totalRequests > 0 ? totalTimeMs / totalRequests : 0,
            matchedTuples,
            queryElapsedMs: Math.round((t1 - t0) * 100) / 100,
            timeGranularity,
            timeSeries,
            hourOfDayHistogram: Array.from(hourOfDayHistogram),
            dayOfWeekHistogram: Array.from(dayOfWeekHistogram),
            statusBreakdown,
            uriRows,
            uaRows,
            refererRows,
            refererMetricsByKey,
            ruleImpact,
            totalDistinctUris,
            totalDistinctUas,
            totalDistinctReferers,
        };
    }
    /**
     * Evaluates a set of `RewriteRuleGroup` definitions against the active `FilterState`
     * and returns the simulated traffic impact (`RuleImpactSummary`).
     */
    evaluateRuleGroupsImpact(filter, groups, tags = []) {
        const res = this.executeQuery({
            ...filter,
            ruleGroups: [...groups],
            refererTags: [...tags],
        });
        return (res.ruleImpact || {
            totalEvaluatedRequests: res.totalRequests,
            totalEvaluatedBytes: res.totalBytes,
            blockedRequests: 0,
            blockedBytes: 0,
            blockedPercent: 0,
            allowedRequests: res.totalRequests,
            allowedBytes: res.totalBytes,
            byGroupId: {},
        });
    }
    compileRuleGroups(groups, allTags) {
        const compiled = [];
        const numUris = this.dicts.uris.length;
        const numUas = this.dicts.userAgents.length;
        const numReferers = this.dicts.referers.length;
        const tagMap = new Map();
        for (const t of allTags) {
            tagMap.set(t.id, t);
        }
        for (const group of groups) {
            if (!group.enabled)
                continue;
            const totalItems = group.services.length +
                group.uris.length +
                group.userAgents.length +
                group.referers.length +
                group.refererTags.length;
            if (totalItems === 0)
                continue;
            const allowedServices = group.services.filter((s) => s.decision === 'allow');
            const blockedServices = group.services.filter((s) => s.decision === 'block');
            const allowedUris = group.uris.filter((u) => u.decision === 'allow');
            const blockedUris = group.uris.filter((u) => u.decision === 'block');
            const allowedUas = group.userAgents.filter((u) => u.decision === 'allow');
            const blockedUas = group.userAgents.filter((u) => u.decision === 'block');
            const allowedRefKeys = [];
            const blockedRefKeys = [];
            for (const r of group.referers) {
                if (r.decision === 'allow')
                    allowedRefKeys.push(r.key);
                else
                    blockedRefKeys.push(r.key);
            }
            for (const rt of group.refererTags) {
                const tagObj = tagMap.get(rt.tagId) ||
                    allTags.find((t) => t.name.toLowerCase() === rt.tagName.toLowerCase());
                if (!tagObj)
                    continue;
                for (const item of tagObj.items) {
                    if (rt.decision === 'allow')
                        allowedRefKeys.push(item.key);
                    else
                        blockedRefKeys.push(item.key);
                }
            }
            const hasUaOrRefConditions = allowedUas.length > 0 ||
                blockedUas.length > 0 ||
                allowedRefKeys.length > 0 ||
                blockedRefKeys.length > 0;
            const hasAllowedScope = allowedServices.length > 0 || allowedUris.length > 0;
            const hasBlockedScope = blockedServices.length > 0 || blockedUris.length > 0;
            const buildUriMask = (srvList, uriList) => {
                const mask = new Uint8Array(numUris);
                const srvSet = new Set();
                const srvLabelLowerSet = new Set();
                const srvTupleLowerSet = new Set();
                for (const s of srvList) {
                    if (typeof s.serviceId === 'number' &&
                        s.serviceId >= 0 &&
                        s.serviceId < this.dicts.services.length &&
                        (!s.label ||
                            this.dicts.services[s.serviceId].label.trim().toLowerCase() ===
                                s.label.trim().toLowerCase())) {
                        srvSet.add(s.serviceId);
                    }
                    else {
                        if (s.label) {
                            srvLabelLowerSet.add(s.label.trim().toLowerCase());
                        }
                        if (s.serviceName) {
                            srvTupleLowerSet.add(`${(s.folder || '').toLowerCase()}|${s.serviceName.toLowerCase()}|${(s.serviceType || '').toLowerCase()}`);
                        }
                    }
                }
                if (srvLabelLowerSet.size > 0 || srvTupleLowerSet.size > 0) {
                    for (let sid = 0; sid < this.dicts.services.length; sid++) {
                        const se = this.dicts.services[sid];
                        const tuple = `${(se.folder || '').toLowerCase()}|${se.serviceName.toLowerCase()}|${se.serviceType.toLowerCase()}`;
                        if (srvLabelLowerSet.has(se.label.trim().toLowerCase()) ||
                            srvTupleLowerSet.has(tuple)) {
                            srvSet.add(sid);
                        }
                    }
                }
                const uriSet = new Set();
                const uriStemLowerSet = new Set();
                for (const u of uriList) {
                    if (typeof u.uriId === 'number' &&
                        u.uriId >= 0 &&
                        u.uriId < numUris &&
                        (!u.stem ||
                            this.dicts.uris[u.uriId].stem.trim().toLowerCase() ===
                                u.stem.trim().toLowerCase())) {
                        uriSet.add(u.uriId);
                    }
                    else if (u.stem) {
                        uriStemLowerSet.add(u.stem.trim().toLowerCase());
                    }
                }
                for (let u = 0; u < numUris; u++) {
                    if (uriSet.has(u) ||
                        srvSet.has(this.uriToServiceId[u]) ||
                        (uriStemLowerSet.size > 0 &&
                            uriStemLowerSet.has(this.dicts.uris[u].stem.trim().toLowerCase()))) {
                        mask[u] = 1;
                    }
                }
                return mask;
            };
            let unconditionalBlockUriMask = null;
            if (hasBlockedScope && (!hasUaOrRefConditions || hasAllowedScope)) {
                unconditionalBlockUriMask = buildUriMask(blockedServices, blockedUris);
            }
            let scopeUriMask = null;
            if (hasAllowedScope) {
                scopeUriMask = buildUriMask(allowedServices, allowedUris);
            }
            else if (hasBlockedScope && hasUaOrRefConditions) {
                scopeUriMask = buildUriMask(blockedServices, blockedUris);
            }
            const buildUaMask = (uaList) => {
                const mask = new Uint8Array(numUas);
                const catSet = new Set();
                const idSet = new Set();
                const labelLowerSet = new Set();
                for (const item of uaList) {
                    if (item.kind === 'category' && item.category) {
                        catSet.add(item.category);
                    }
                    else {
                        if (typeof item.uaId === 'number') {
                            idSet.add(item.uaId);
                        }
                        if (item.label) {
                            labelLowerSet.add(item.label.trim().toLowerCase());
                        }
                        if (item.raw) {
                            labelLowerSet.add(item.raw.trim().toLowerCase());
                        }
                    }
                }
                for (let a = 0; a < numUas; a++) {
                    const entry = this.dicts.userAgents[a];
                    if (idSet.has(a) ||
                        catSet.has(entry.category) ||
                        labelLowerSet.has(entry.display.toLowerCase()) ||
                        labelLowerSet.has(entry.raw.toLowerCase())) {
                        mask[a] = 1;
                    }
                }
                return mask;
            };
            const explicitAllowUaOverrideMask = allowedUas.length > 0 ? buildUaMask(allowedUas) : null;
            let blockedUaMask = null;
            if (blockedUas.length > 0) {
                blockedUaMask = buildUaMask(blockedUas);
                // Explicit raw UA allow overrides a category block
                const rawAllowedUas = allowedUas.filter((u) => u.kind === 'raw');
                if (rawAllowedUas.length > 0) {
                    const rawAllowMask = buildUaMask(rawAllowedUas);
                    for (let a = 0; a < numUas; a++) {
                        if (rawAllowMask[a] === 1) {
                            blockedUaMask[a] = 0;
                        }
                    }
                }
            }
            const allowedUaMask = allowedUas.length > 0 ? explicitAllowUaOverrideMask : null;
            let allowedRefMask = null;
            if (allowedRefKeys.length > 0) {
                allowedRefMask = new Uint8Array(numReferers);
                for (const k of allowedRefKeys) {
                    const m = this.getRefererTargetMask(k);
                    for (let r = 0; r < numReferers; r++) {
                        if (m[r] === 1)
                            allowedRefMask[r] = 1;
                    }
                }
                if (group.allowEmptyReferer) {
                    const directMask = this.getRefererTargetMask('(Direct / None)');
                    for (let r = 0; r < numReferers; r++) {
                        if (directMask[r] === 1)
                            allowedRefMask[r] = 1;
                    }
                }
            }
            let blockedRefMask = null;
            if (blockedRefKeys.length > 0) {
                blockedRefMask = new Uint8Array(numReferers);
                for (const k of blockedRefKeys) {
                    const m = this.getRefererTargetMask(k);
                    for (let r = 0; r < numReferers; r++) {
                        if (m[r] === 1)
                            blockedRefMask[r] = 1;
                    }
                }
            }
            compiled.push({
                id: group.id,
                exemptHealthChecks: Boolean(group.exemptHealthChecks),
                unconditionalBlockUriMask,
                explicitAllowUaOverrideMask,
                scopeUriMask,
                blockedUaMask,
                allowedUaMask,
                blockedRefMask,
                allowedRefMask,
                isPureAllowEndpointRule: hasAllowedScope && !hasUaOrRefConditions,
                blockedRequests: 0,
                blockedBytes: 0,
                matchedScopeRequests: 0,
            });
        }
        return compiled;
    }
}
exports.CubeQueryEngine = CubeQueryEngine;
function normalizeRefererKeyWorker(value) {
    const trimmed = (value || '').trim();
    if (!trimmed || trimmed === '-' || trimmed.toLowerCase() === '(direct / none)') {
        return '(direct / none)';
    }
    return trimmed.toLowerCase();
}
function extractHostWorker(refererKeyOrUrl) {
    const norm = normalizeRefererKeyWorker(refererKeyOrUrl);
    if (norm === '(direct / none)')
        return norm;
    let working = norm;
    const schemeMatch = working.match(/^[a-z][a-z0-9+.-]*:\/\/(.*)$/i);
    if (schemeMatch) {
        working = schemeMatch[1];
    }
    else if (working.startsWith('//')) {
        working = working.slice(2);
    }
    const slashIdx = working.search(/[/?#]/);
    let hostPort = slashIdx >= 0 ? working.slice(0, slashIdx) : working;
    const atIdx = hostPort.lastIndexOf('@');
    if (atIdx >= 0)
        hostPort = hostPort.slice(atIdx + 1);
    if (!hostPort.startsWith('[')) {
        const colonIdx = hostPort.indexOf(':');
        if (colonIdx >= 0)
            hostPort = hostPort.slice(0, colonIdx);
    }
    hostPort = hostPort.replace(/\.+$/, '').trim();
    if (hostPort.startsWith('www.') && hostPort.length > 4) {
        hostPort = hostPort.slice(4);
    }
    return hostPort || '(direct / none)';
}
function isIpLiteralWorker(host) {
    return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[') || host.includes(':');
}
function doesRefererKeyMatchTarget(candidate, target) {
    const candNorm = normalizeRefererKeyWorker(candidate);
    const targNorm = normalizeRefererKeyWorker(target);
    if (!candNorm || !targNorm)
        return false;
    if (candNorm === targNorm)
        return true;
    if (candNorm === '(direct / none)' || targNorm === '(direct / none)')
        return false;
    const targetIsFullUrl = targNorm.includes('://') || targNorm.includes('/');
    if (targetIsFullUrl) {
        if (candNorm.startsWith(targNorm)) {
            const nextChar = candNorm.charAt(targNorm.length);
            if (targNorm.endsWith('/') || nextChar === '/' || nextChar === '?' || nextChar === '#') {
                return true;
            }
        }
        return false;
    }
    const targHost = extractHostWorker(targNorm);
    const candHost = extractHostWorker(candNorm);
    if (candHost === targHost)
        return true;
    if (!isIpLiteralWorker(targHost) && !isIpLiteralWorker(candHost)) {
        if (candHost.endsWith('.' + targHost))
            return true;
    }
    return false;
}
function sliceRefererAtDepth(entry, depth) {
    if (depth === -1) {
        return entry.raw === '-' ? '(Direct / None)' : entry.raw;
    }
    if (depth === 0 || entry.isIpOrSpecial) {
        return entry.host;
    }
    const count = Math.min(Math.max(1, depth), entry.revLabels.length);
    const sliced = [];
    for (let i = count - 1; i >= 0; i--) {
        sliced.push(entry.revLabels[i]);
    }
    return sliced.join('.');
}
// Browser Web Worker message loop (active only when running inside a Web Worker)
const isBrowserWorker = typeof self !== 'undefined' &&
    typeof self.postMessage === 'function' &&
    typeof window === 'undefined';
if (isBrowserWorker) {
    let engine = null;
    const workerSelf = self;
    workerSelf.onmessage = async (ev) => {
        const msg = ev.data;
        if (!msg || typeof msg.type !== 'string')
            return;
        try {
            if (msg.type === 'INIT') {
                const baseCandidates = ['/data', '../data', './data'];
                let dicts = null;
                let cubeBuffer = null;
                let lastErr = '';
                for (const base of baseCandidates) {
                    try {
                        const [dictRes, cubeRes] = await Promise.all([
                            fetch(`${base}/dictionaries.json`),
                            fetch(`${base}/cube.bin`),
                        ]);
                        if (dictRes.ok && cubeRes.ok) {
                            [dicts, cubeBuffer] = await Promise.all([
                                dictRes.json(),
                                cubeRes.arrayBuffer(),
                            ]);
                            break;
                        }
                        lastErr = `HTTP ${dictRes.status}/${cubeRes.status} at ${base}`;
                    }
                    catch (e) {
                        lastErr = e instanceof Error ? e.message : String(e);
                    }
                }
                if (!dicts || !cubeBuffer) {
                    workerSelf.postMessage({
                        type: 'NEED_LOCAL_FILES',
                        reason: lastErr || 'Unable to fetch data files automatically (e.g. opened via file://).',
                    });
                    return;
                }
                engine = new CubeQueryEngine(dicts, cubeBuffer);
                workerSelf.postMessage({
                    type: 'INIT_READY',
                    hours: dicts.hours,
                    statuses: dicts.statuses,
                    stats: dicts.stats,
                    services: dicts.services,
                    uris: dicts.uris,
                    userAgents: dicts.userAgents,
                });
            }
            else if (msg.type === 'INIT_FROM_BUFFERS') {
                const dicts = msg.dicts;
                const cubeBuffer = msg.cubeBuffer;
                engine = new CubeQueryEngine(dicts, cubeBuffer);
                workerSelf.postMessage({
                    type: 'INIT_READY',
                    hours: dicts.hours,
                    statuses: dicts.statuses,
                    stats: dicts.stats,
                    services: dicts.services,
                    uris: dicts.uris,
                    userAgents: dicts.userAgents,
                });
            }
            else if (msg.type === 'QUERY') {
                if (!engine) {
                    throw new Error('CubeQueryEngine is not initialized yet.');
                }
                const result = engine.executeQuery(msg.filter, msg.topNLimit || 150, msg.uriSearch || '', msg.uaSearch || '', msg.refererSearch || '');
                workerSelf.postMessage({
                    type: 'QUERY_RESULT',
                    requestId: msg.requestId,
                    result,
                });
            }
        }
        catch (err) {
            workerSelf.postMessage({
                type: 'ERROR',
                error: err instanceof Error ? err.message : String(err),
            });
        }
    };
}
