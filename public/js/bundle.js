(function() {
  window.__INLINE_WORKER_SOURCE__ = "var exports = {};\n\"use strict\";\nObject.defineProperty(exports, \"__esModule\", { value: true });\nexports.CubeQueryEngine = void 0;\nexports.doesRefererKeyMatchTarget = doesRefererKeyMatchTarget;\nexports.sliceRefererAtDepth = sliceRefererAtDepth;\nconst CUBE_MAGIC = 0x49495343;\nconst CUBE_HEADER_BYTES = 16;\nconst UA_CATEGORY_LABELS = {\n    browser: 'Typical Browser',\n    gis: 'GIS Client',\n    monitoring: 'Monitoring / Health Check',\n    bot_script: 'Bots / Scripts',\n};\nconst ALL_UA_CATEGORIES = ['browser', 'gis', 'bot_script', 'monitoring'];\nclass CubeQueryEngine {\n    constructor(dicts, cubeBuffer) {\n        // Precomputed referer depth mapping caches\n        // depthKey -> { groupLabels: string[], refererIdToGroupId: Uint32Array }\n        this.refererDepthCache = new Map();\n        // Precomputed referer target mask cache: normalizedTargetKey -> Uint8Array[referers.length]\n        this.refererTargetMaskCache = new Map();\n        // Precomputed timezone calendar lookup cache: timeZone -> { hourOfDay, dayOfWeek, hourLabels, dayKeys }\n        this.timeZoneLookupCache = new Map();\n        this.dicts = dicts;\n        const header = new DataView(cubeBuffer, 0, CUBE_HEADER_BYTES);\n        const magic = header.getUint32(0, true);\n        if (magic !== CUBE_MAGIC) {\n            throw new Error(`Invalid cube.bin magic header: 0x${magic.toString(16)}`);\n        }\n        const rowCount = header.getUint32(8, true);\n        this.rowCount = rowCount;\n        let offset = CUBE_HEADER_BYTES;\n        this.colTotalBytes = new Float64Array(cubeBuffer, offset, rowCount);\n        offset += rowCount * 8;\n        this.colTotalTime = new Float64Array(cubeBuffer, offset, rowCount);\n        offset += rowCount * 8;\n        this.colUriId = new Uint32Array(cubeBuffer, offset, rowCount);\n        offset += rowCount * 4;\n        this.colUaId = new Uint32Array(cubeBuffer, offset, rowCount);\n        offset += rowCount * 4;\n        this.colRefererId = new Uint32Array(cubeBuffer, offset, rowCount);\n        offset += rowCount * 4;\n        this.colCount = new Uint32Array(cubeBuffer, offset, rowCount);\n        offset += rowCount * 4;\n        this.colHourIdx = new Uint16Array(cubeBuffer, offset, rowCount);\n        offset += rowCount * 2;\n        this.colStatusIdx = new Uint8Array(cubeBuffer, offset, rowCount);\n        offset += rowCount * 1;\n        this.colFlags = new Uint8Array(cubeBuffer, offset, rowCount);\n        // Precompute uriId -> serviceId\n        this.uriToServiceId = new Uint32Array(dicts.uris.length);\n        for (let i = 0; i < dicts.uris.length; i++) {\n            this.uriToServiceId[i] = dicts.uris[i].serviceId;\n        }\n        // Precompute uaId -> categoryIdx (0: browser, 1: gis, 2: bot_script, 3: monitoring)\n        this.uaToCategoryIdx = new Uint8Array(dicts.userAgents.length);\n        for (let i = 0; i < dicts.userAgents.length; i++) {\n            const cat = dicts.userAgents[i].category;\n            this.uaToCategoryIdx[i] =\n                cat === 'browser' ? 0 : cat === 'gis' ? 1 : cat === 'bot_script' ? 2 : 3;\n        }\n        // Precompute hour-of-day (0..23) and day-of-week (0..6) for each hourIdx\n        this.hourOfDayByHourIdx = new Uint8Array(dicts.hours.length);\n        this.dayOfWeekByHourIdx = new Uint8Array(dicts.hours.length);\n        for (let i = 0; i < dicts.hours.length; i++) {\n            const dt = new Date(dicts.hours[i]);\n            this.hourOfDayByHourIdx[i] = dt.getUTCHours();\n            this.dayOfWeekByHourIdx[i] = dt.getUTCDay();\n        }\n        this.serviceCounts = new Float64Array(dicts.services.length);\n        this.serviceBytes = new Float64Array(dicts.services.length);\n        this.serviceTimes = new Float64Array(dicts.services.length);\n        this.uriCounts = new Float64Array(dicts.uris.length);\n        this.uriBytes = new Float64Array(dicts.uris.length);\n        this.uriTimes = new Float64Array(dicts.uris.length);\n        this.uaCounts = new Float64Array(dicts.userAgents.length);\n        this.uaBytes = new Float64Array(dicts.userAgents.length);\n        this.uaTimes = new Float64Array(dicts.userAgents.length);\n        this.refererCounts = new Float64Array(dicts.referers.length);\n        this.refererBytes = new Float64Array(dicts.referers.length);\n        this.refererTimes = new Float64Array(dicts.referers.length);\n    }\n    getRefererTargetMask(targetKey) {\n        const norm = normalizeRefererKeyWorker(targetKey);\n        const cached = this.refererTargetMaskCache.get(norm);\n        if (cached)\n            return cached;\n        const referers = this.dicts.referers;\n        const mask = new Uint8Array(referers.length);\n        for (let i = 0; i < referers.length; i++) {\n            const entry = referers[i];\n            if (doesRefererKeyMatchTarget(entry.host, norm) ||\n                (entry.raw !== '-' && doesRefererKeyMatchTarget(entry.raw, norm))) {\n                mask[i] = 1;\n            }\n        }\n        this.refererTargetMaskCache.set(norm, mask);\n        return mask;\n    }\n    getRefererDepthMapping(depth) {\n        const cached = this.refererDepthCache.get(depth);\n        if (cached)\n            return cached;\n        const referers = this.dicts.referers;\n        const groupLabels = [];\n        const labelToId = new Map();\n        const refererIdToGroupId = new Uint32Array(referers.length);\n        for (let i = 0; i < referers.length; i++) {\n            const entry = referers[i];\n            const key = sliceRefererAtDepth(entry, depth);\n            let gId = labelToId.get(key);\n            if (gId === undefined) {\n                gId = groupLabels.length;\n                groupLabels.push(key);\n                labelToId.set(key, gId);\n            }\n            refererIdToGroupId[i] = gId;\n        }\n        const built = { groupLabels, refererIdToGroupId };\n        this.refererDepthCache.set(depth, built);\n        return built;\n    }\n    /**\n     * Returns a cached lookup table mapping each `hourIdx` in `dicts.hours` to its\n     * hour-of-day (0..23), day-of-week (0=Sun..6=Sat), formatted hourly label, and\n     * `YYYY-MM-DD` date key in the requested IANA `timeZone` (defaults to 'UTC').\n     */\n    getTimeZoneLookup(requestedTz) {\n        const cleanTz = (requestedTz || 'UTC').trim() || 'UTC';\n        const isUtc = cleanTz.toUpperCase() === 'UTC';\n        const cacheKey = isUtc ? 'UTC' : cleanTz;\n        const cached = this.timeZoneLookupCache.get(cacheKey);\n        if (cached)\n            return cached;\n        const numHours = this.dicts.hours.length;\n        if (isUtc) {\n            const dayKeys = new Array(numHours);\n            for (let i = 0; i < numHours; i++) {\n                dayKeys[i] = this.dicts.hours[i].slice(0, 10);\n            }\n            const utcLookup = {\n                hourOfDay: this.hourOfDayByHourIdx,\n                dayOfWeek: this.dayOfWeekByHourIdx,\n                hourLabels: this.dicts.hours,\n                dayKeys,\n            };\n            this.timeZoneLookupCache.set('UTC', utcLookup);\n            return utcLookup;\n        }\n        let formatter;\n        try {\n            formatter = new Intl.DateTimeFormat('en-US', {\n                timeZone: cleanTz,\n                year: 'numeric',\n                month: '2-digit',\n                day: '2-digit',\n                weekday: 'short',\n                hour: '2-digit',\n                minute: '2-digit',\n                timeZoneName: 'short',\n                hourCycle: 'h23',\n            });\n        }\n        catch {\n            return this.getTimeZoneLookup('UTC');\n        }\n        const weekdayMap = {\n            Sun: 0,\n            Mon: 1,\n            Tue: 2,\n            Wed: 3,\n            Thu: 4,\n            Fri: 5,\n            Sat: 6,\n        };\n        const hourOfDay = new Uint8Array(numHours);\n        const dayOfWeek = new Uint8Array(numHours);\n        const hourLabels = new Array(numHours);\n        const dayKeys = new Array(numHours);\n        for (let i = 0; i < numHours; i++) {\n            const dt = new Date(this.dicts.hours[i]);\n            const parts = formatter.formatToParts(dt);\n            let year = '1970';\n            let month = '01';\n            let day = '01';\n            let hourNum = 0;\n            let hourStr = '00';\n            let dow = 0;\n            let tzShort = cleanTz;\n            for (const p of parts) {\n                if (p.type === 'year')\n                    year = p.value;\n                else if (p.type === 'month')\n                    month = p.value.padStart(2, '0');\n                else if (p.type === 'day')\n                    day = p.value.padStart(2, '0');\n                else if (p.type === 'hour') {\n                    hourNum = Number(p.value) % 24;\n                    hourStr = String(hourNum).padStart(2, '0');\n                }\n                else if (p.type === 'weekday') {\n                    dow = weekdayMap[p.value] ?? dt.getUTCDay();\n                }\n                else if (p.type === 'timeZoneName') {\n                    tzShort = p.value;\n                }\n            }\n            hourOfDay[i] = hourNum;\n            dayOfWeek[i] = dow;\n            const dayKey = `${year}-${month}-${day}`;\n            dayKeys[i] = dayKey;\n            hourLabels[i] = `${dayKey} ${hourStr}:00 ${tzShort}`;\n        }\n        const builtLookup = { hourOfDay, dayOfWeek, hourLabels, dayKeys };\n        this.timeZoneLookupCache.set(cacheKey, builtLookup);\n        return builtLookup;\n    }\n    executeQuery(filter, topNLimit = 150, uriSearch = '', uaSearch = '', refererSearch = '') {\n        const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();\n        const numHours = this.dicts.hours.length;\n        const startHour = Math.max(0, Math.min(filter.startHourIdx ?? 0, numHours - 1));\n        const endHour = Math.max(startHour, Math.min(filter.endHourIdx ?? numHours - 1, numHours - 1));\n        const excludeHealth = Boolean(filter.excludeHealthChecks);\n        // Build fastUint8 lookup masks for each facet dimension\n        const hasServiceFilter = filter.selectedServiceIds && filter.selectedServiceIds.length > 0;\n        const hasUriFilter = filter.selectedUriIds && filter.selectedUriIds.length > 0;\n        let uriAllowedMask = null;\n        if (hasServiceFilter || hasUriFilter) {\n            uriAllowedMask = new Uint8Array(this.dicts.uris.length);\n            const serviceSet = hasServiceFilter ? new Set(filter.selectedServiceIds) : null;\n            const uriSet = hasUriFilter ? new Set(filter.selectedUriIds) : null;\n            for (let i = 0; i < this.dicts.uris.length; i++) {\n                const sMatch = serviceSet ? serviceSet.has(this.uriToServiceId[i]) : true;\n                const uMatch = uriSet ? uriSet.has(i) : true;\n                if (sMatch && uMatch) {\n                    uriAllowedMask[i] = 1;\n                }\n            }\n        }\n        const hasUaCatFilter = filter.selectedUaCategories && filter.selectedUaCategories.length > 0;\n        const hasUaIdFilter = filter.selectedUaIds && filter.selectedUaIds.length > 0;\n        let uaAllowedMask = null;\n        if (hasUaCatFilter || hasUaIdFilter) {\n            uaAllowedMask = new Uint8Array(this.dicts.userAgents.length);\n            const catSet = hasUaCatFilter ? new Set(filter.selectedUaCategories) : null;\n            const idSet = hasUaIdFilter ? new Set(filter.selectedUaIds) : null;\n            for (let i = 0; i < this.dicts.userAgents.length; i++) {\n                const cMatch = catSet ? catSet.has(this.dicts.userAgents[i].category) : true;\n                const iMatch = idSet ? idSet.has(i) : true;\n                if (cMatch && iMatch) {\n                    uaAllowedMask[i] = 1;\n                }\n            }\n        }\n        const refMapping = this.getRefererDepthMapping(filter.refererDepth);\n        const refIdToGroup = refMapping.refererIdToGroupId;\n        const numRefGroups = refMapping.groupLabels.length;\n        const hasRefFilter = filter.selectedRefererKeys && filter.selectedRefererKeys.length > 0;\n        const hasTagIdFilter = filter.selectedTagIds && filter.selectedTagIds.length > 0;\n        const tagFilterKeys = filter.tagFilterKeys || [];\n        let refIdAllowedMask = null;\n        if (hasRefFilter || hasTagIdFilter) {\n            const numReferers = this.dicts.referers.length;\n            let selectedRefMask = null;\n            if (hasRefFilter) {\n                selectedRefMask = new Uint8Array(numReferers);\n                for (const key of filter.selectedRefererKeys) {\n                    const m = this.getRefererTargetMask(key);\n                    for (let r = 0; r < numReferers; r++) {\n                        if (m[r] === 1)\n                            selectedRefMask[r] = 1;\n                    }\n                }\n            }\n            let selectedTagMask = null;\n            if (hasTagIdFilter) {\n                selectedTagMask = new Uint8Array(numReferers);\n                for (const key of tagFilterKeys) {\n                    const m = this.getRefererTargetMask(key);\n                    for (let r = 0; r < numReferers; r++) {\n                        if (m[r] === 1)\n                            selectedTagMask[r] = 1;\n                    }\n                }\n            }\n            if (selectedRefMask && selectedTagMask) {\n                refIdAllowedMask = new Uint8Array(numReferers);\n                for (let r = 0; r < numReferers; r++) {\n                    if (selectedRefMask[r] === 1 && selectedTagMask[r] === 1) {\n                        refIdAllowedMask[r] = 1;\n                    }\n                }\n            }\n            else {\n                refIdAllowedMask = selectedRefMask || selectedTagMask;\n            }\n        }\n        const hasStatusFilter = filter.selectedStatuses && filter.selectedStatuses.length > 0;\n        let statusIdxAllowedMask = null;\n        if (hasStatusFilter) {\n            statusIdxAllowedMask = new Uint8Array(this.dicts.statuses.length);\n            const stSet = new Set(filter.selectedStatuses);\n            for (let s = 0; s < this.dicts.statuses.length; s++) {\n                const code = this.dicts.statuses[s];\n                const cls = Math.floor(code / 100);\n                if (stSet.has(code) || stSet.has(cls)) {\n                    statusIdxAllowedMask[s] = 1;\n                }\n            }\n        }\n        // Reset accumulation buffers\n        const useServiceRollup = filter.uriMode === 'service';\n        if (useServiceRollup) {\n            this.serviceCounts.fill(0);\n            this.serviceBytes.fill(0);\n            this.serviceTimes.fill(0);\n        }\n        else {\n            this.uriCounts.fill(0);\n            this.uriBytes.fill(0);\n            this.uriTimes.fill(0);\n        }\n        this.uaCounts.fill(0);\n        this.uaBytes.fill(0);\n        this.uaTimes.fill(0);\n        const hasTaggedKeys = filter.taggedRefererKeys && filter.taggedRefererKeys.length > 0;\n        if (hasTaggedKeys) {\n            this.refererCounts.fill(0);\n            this.refererBytes.fill(0);\n            this.refererTimes.fill(0);\n        }\n        const refGroupCounts = new Float64Array(numRefGroups);\n        const refGroupBytes = new Float64Array(numRefGroups);\n        const refGroupTimes = new Float64Array(numRefGroups);\n        const hourCounts = new Float64Array(numHours);\n        const hourBytes = new Float64Array(numHours);\n        const hourTimes = new Float64Array(numHours);\n        const hourOfDayHistogram = new Float64Array(24);\n        const dayOfWeekHistogram = new Float64Array(7);\n        const statusCounts = new Float64Array(this.dicts.statuses.length);\n        const statusBytes = new Float64Array(this.dicts.statuses.length);\n        let totalRequests = 0;\n        let totalBytes = 0;\n        let totalTimeMs = 0;\n        let matchedTuples = 0;\n        // Binary search for starting tuple row since colHourIdx is sorted ascending\n        const colHourIdx = this.colHourIdx;\n        const rowCount = this.rowCount;\n        let lo = 0;\n        let hi = rowCount - 1;\n        let startRow = 0;\n        while (lo <= hi) {\n            const mid = (lo + hi) >>> 1;\n            if (colHourIdx[mid] < startHour) {\n                lo = mid + 1;\n            }\n            else {\n                startRow = mid;\n                hi = mid - 1;\n            }\n        }\n        const colFlags = this.colFlags;\n        const colStatusIdx = this.colStatusIdx;\n        const colUriId = this.colUriId;\n        const colUaId = this.colUaId;\n        const colRefererId = this.colRefererId;\n        const colCount = this.colCount;\n        const colTotalBytes = this.colTotalBytes;\n        const colTotalTime = this.colTotalTime;\n        const uriToServiceId = this.uriToServiceId;\n        const tzLookup = this.getTimeZoneLookup(filter.displayTimeZone);\n        const hourOfDayByHourIdx = tzLookup.hourOfDay;\n        const dayOfWeekByHourIdx = tzLookup.dayOfWeek;\n        for (let i = startRow; i < rowCount; i++) {\n            const h = colHourIdx[i];\n            if (h > endHour) {\n                break;\n            }\n            if (excludeHealth && (colFlags[i] & 1) !== 0) {\n                continue;\n            }\n            const stIdx = colStatusIdx[i];\n            if (statusIdxAllowedMask !== null && statusIdxAllowedMask[stIdx] === 0) {\n                continue;\n            }\n            const uId = colUriId[i];\n            if (uriAllowedMask !== null && uriAllowedMask[uId] === 0) {\n                continue;\n            }\n            const aId = colUaId[i];\n            if (uaAllowedMask !== null && uaAllowedMask[aId] === 0) {\n                continue;\n            }\n            const rId = colRefererId[i];\n            if (refIdAllowedMask !== null && refIdAllowedMask[rId] === 0) {\n                continue;\n            }\n            const rGroup = refIdToGroup[rId];\n            const c = colCount[i];\n            const b = colTotalBytes[i];\n            const t = colTotalTime[i];\n            matchedTuples++;\n            totalRequests += c;\n            totalBytes += b;\n            totalTimeMs += t;\n            hourCounts[h] += c;\n            hourBytes[h] += b;\n            hourTimes[h] += t;\n            hourOfDayHistogram[hourOfDayByHourIdx[h]] += c;\n            dayOfWeekHistogram[dayOfWeekByHourIdx[h]] += c;\n            statusCounts[stIdx] += c;\n            statusBytes[stIdx] += b;\n            if (useServiceRollup) {\n                const sId = uriToServiceId[uId];\n                this.serviceCounts[sId] += c;\n                this.serviceBytes[sId] += b;\n                this.serviceTimes[sId] += t;\n            }\n            else {\n                this.uriCounts[uId] += c;\n                this.uriBytes[uId] += b;\n                this.uriTimes[uId] += t;\n            }\n            this.uaCounts[aId] += c;\n            this.uaBytes[aId] += b;\n            this.uaTimes[aId] += t;\n            refGroupCounts[rGroup] += c;\n            refGroupBytes[rGroup] += b;\n            refGroupTimes[rGroup] += t;\n            if (hasTaggedKeys) {\n                this.refererCounts[rId] += c;\n                this.refererBytes[rId] += b;\n                this.refererTimes[rId] += t;\n            }\n        }\n        // Build Time Series (hourly if <= 14 days / 336 hours, otherwise daily)\n        const spanHours = endHour - startHour + 1;\n        const timeGranularity = spanHours <= 336 ? 'hour' : 'day';\n        const timeSeries = [];\n        if (timeGranularity === 'hour') {\n            for (let h = startHour; h <= endHour; h++) {\n                const c = hourCounts[h];\n                timeSeries.push({\n                    hourIdx: h,\n                    label: tzLookup.hourLabels[h],\n                    count: c,\n                    bytes: hourBytes[h],\n                    avgTimeMs: c > 0 ? hourTimes[h] / c : 0,\n                });\n            }\n        }\n        else {\n            const dayMap = new Map();\n            for (let h = startHour; h <= endHour; h++) {\n                const dayKey = tzLookup.dayKeys[h];\n                let bucket = dayMap.get(dayKey);\n                if (!bucket) {\n                    bucket = { firstHourIdx: h, count: 0, bytes: 0, time: 0 };\n                    dayMap.set(dayKey, bucket);\n                }\n                bucket.count += hourCounts[h];\n                bucket.bytes += hourBytes[h];\n                bucket.time += hourTimes[h];\n            }\n            for (const [dayKey, b] of dayMap.entries()) {\n                timeSeries.push({\n                    hourIdx: b.firstHourIdx,\n                    label: dayKey,\n                    count: b.count,\n                    bytes: b.bytes,\n                    avgTimeMs: b.count > 0 ? b.time / b.count : 0,\n                });\n            }\n        }\n        // Build Status Breakdown\n        const statusBreakdown = [];\n        for (let s = 0; s < this.dicts.statuses.length; s++) {\n            const c = statusCounts[s];\n            if (c > 0) {\n                statusBreakdown.push({\n                    status: this.dicts.statuses[s],\n                    count: c,\n                    bytes: statusBytes[s],\n                    percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,\n                });\n            }\n        }\n        statusBreakdown.sort((a, b) => b.count - a.count);\n        // Build URI / Service Facet Rows\n        const uriSearchLower = uriSearch.trim().toLowerCase();\n        const uriRowsAll = [];\n        let totalDistinctUris = 0;\n        if (useServiceRollup) {\n            const selectedSet = new Set(filter.selectedServiceIds);\n            for (let sId = 0; sId < this.dicts.services.length; sId++) {\n                const c = this.serviceCounts[sId];\n                if (c <= 0 && !selectedSet.has(sId))\n                    continue;\n                totalDistinctUris++;\n                const srv = this.dicts.services[sId];\n                if (uriSearchLower && !srv.label.toLowerCase().includes(uriSearchLower)) {\n                    continue;\n                }\n                uriRowsAll.push({\n                    key: sId,\n                    label: srv.label,\n                    sublabel: srv.serviceType,\n                    category: srv.folder || srv.serviceType,\n                    count: c,\n                    bytes: this.serviceBytes[sId],\n                    totalTimeMs: this.serviceTimes[sId],\n                    avgTimeMs: c > 0 ? this.serviceTimes[sId] / c : 0,\n                    percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,\n                    isSelected: selectedSet.has(sId),\n                });\n            }\n        }\n        else {\n            const selectedSet = new Set(filter.selectedUriIds);\n            for (let uId = 0; uId < this.dicts.uris.length; uId++) {\n                const c = this.uriCounts[uId];\n                if (c <= 0 && !selectedSet.has(uId))\n                    continue;\n                totalDistinctUris++;\n                const u = this.dicts.uris[uId];\n                const srv = this.dicts.services[u.serviceId];\n                if (uriSearchLower &&\n                    !u.stem.toLowerCase().includes(uriSearchLower) &&\n                    !srv.label.toLowerCase().includes(uriSearchLower)) {\n                    continue;\n                }\n                uriRowsAll.push({\n                    key: uId,\n                    label: u.stem,\n                    sublabel: `${srv.label} • ${u.operation}`,\n                    category: u.operation,\n                    count: c,\n                    bytes: this.uriBytes[uId],\n                    totalTimeMs: this.uriTimes[uId],\n                    avgTimeMs: c > 0 ? this.uriTimes[uId] / c : 0,\n                    percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,\n                    isSelected: selectedSet.has(uId),\n                });\n            }\n        }\n        uriRowsAll.sort((a, b) => Number(b.isSelected) - Number(a.isSelected) || b.count - a.count);\n        const uriRows = uriRowsAll.slice(0, topNLimit);\n        // Build User-Agent Facet Rows\n        const uaSearchLower = uaSearch.trim().toLowerCase();\n        const uaRows = [];\n        let totalDistinctUas = 0;\n        const selectedUaIdSet = new Set(filter.selectedUaIds);\n        const selectedUaCatSet = new Set(filter.selectedUaCategories);\n        for (let aId = 0; aId < this.dicts.userAgents.length; aId++) {\n            if (this.uaCounts[aId] > 0)\n                totalDistinctUas++;\n        }\n        if (filter.uaMode === 'category') {\n            const catGroups = new Map();\n            for (const cat of ALL_UA_CATEGORIES) {\n                catGroups.set(cat, { count: 0, bytes: 0, time: 0, children: [] });\n            }\n            for (let aId = 0; aId < this.dicts.userAgents.length; aId++) {\n                const c = this.uaCounts[aId];\n                const isSel = selectedUaIdSet.has(aId);\n                if (c <= 0 && !isSel)\n                    continue;\n                const ua = this.dicts.userAgents[aId];\n                if (uaSearchLower &&\n                    !ua.display.toLowerCase().includes(uaSearchLower) &&\n                    !ua.family.toLowerCase().includes(uaSearchLower) &&\n                    !UA_CATEGORY_LABELS[ua.category].toLowerCase().includes(uaSearchLower)) {\n                    continue;\n                }\n                const grp = catGroups.get(ua.category);\n                grp.count += c;\n                grp.bytes += this.uaBytes[aId];\n                grp.time += this.uaTimes[aId];\n                grp.children.push({\n                    key: aId,\n                    label: ua.display,\n                    sublabel: ua.family,\n                    category: ua.category,\n                    count: c,\n                    bytes: this.uaBytes[aId],\n                    totalTimeMs: this.uaTimes[aId],\n                    avgTimeMs: c > 0 ? this.uaTimes[aId] / c : 0,\n                    percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,\n                    isSelected: isSel,\n                });\n            }\n            for (const cat of ALL_UA_CATEGORIES) {\n                const grp = catGroups.get(cat);\n                const isCatSelected = selectedUaCatSet.has(cat);\n                if (grp.count <= 0 && !isCatSelected && grp.children.length === 0)\n                    continue;\n                grp.children.sort((a, b) => Number(b.isSelected) - Number(a.isSelected) || b.count - a.count);\n                const totalChildrenCount = grp.children.length;\n                const topChildren = grp.children.slice(0, 50);\n                uaRows.push({\n                    key: cat,\n                    label: UA_CATEGORY_LABELS[cat],\n                    sublabel: `${totalChildrenCount.toLocaleString()} distinct strings`,\n                    category: cat,\n                    count: grp.count,\n                    bytes: grp.bytes,\n                    totalTimeMs: grp.time,\n                    avgTimeMs: grp.count > 0 ? grp.time / grp.count : 0,\n                    percent: totalRequests > 0 ? (grp.count / totalRequests) * 100 : 0,\n                    isSelected: isCatSelected,\n                    children: topChildren,\n                });\n            }\n            uaRows.sort((a, b) => Number(b.isSelected) - Number(a.isSelected) || b.count - a.count);\n        }\n        else {\n            const allRawUaRows = [];\n            for (let aId = 0; aId < this.dicts.userAgents.length; aId++) {\n                const c = this.uaCounts[aId];\n                const isSel = selectedUaIdSet.has(aId);\n                if (c <= 0 && !isSel)\n                    continue;\n                const ua = this.dicts.userAgents[aId];\n                if (uaSearchLower &&\n                    !ua.display.toLowerCase().includes(uaSearchLower) &&\n                    !ua.family.toLowerCase().includes(uaSearchLower)) {\n                    continue;\n                }\n                allRawUaRows.push({\n                    key: aId,\n                    label: ua.display,\n                    sublabel: `${UA_CATEGORY_LABELS[ua.category]} • ${ua.family}`,\n                    category: ua.category,\n                    count: c,\n                    bytes: this.uaBytes[aId],\n                    totalTimeMs: this.uaTimes[aId],\n                    avgTimeMs: c > 0 ? this.uaTimes[aId] / c : 0,\n                    percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,\n                    isSelected: isSel,\n                });\n            }\n            allRawUaRows.sort((a, b) => Number(b.isSelected) - Number(a.isSelected) || b.count - a.count);\n            uaRows.push(...allRawUaRows.slice(0, topNLimit));\n        }\n        // Build Referer Facet Rows at active depth\n        const refSearchLower = refererSearch.trim().toLowerCase();\n        const selectedRefSet = new Set(filter.selectedRefererKeys);\n        const allRefRows = [];\n        let totalDistinctReferers = 0;\n        for (let gId = 0; gId < numRefGroups; gId++) {\n            const c = refGroupCounts[gId];\n            const label = refMapping.groupLabels[gId];\n            const isSel = selectedRefSet.has(label);\n            if (c <= 0 && !isSel)\n                continue;\n            totalDistinctReferers++;\n            if (refSearchLower && !label.toLowerCase().includes(refSearchLower)) {\n                continue;\n            }\n            allRefRows.push({\n                key: label,\n                label,\n                count: c,\n                bytes: refGroupBytes[gId],\n                totalTimeMs: refGroupTimes[gId],\n                avgTimeMs: c > 0 ? refGroupTimes[gId] / c : 0,\n                percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,\n                isSelected: isSel,\n            });\n        }\n        allRefRows.sort((a, b) => Number(b.isSelected) - Number(a.isSelected) || b.count - a.count);\n        const refererRows = allRefRows.slice(0, topNLimit);\n        // Build exact metrics lookup for tagged referers and their active-depth matches\n        const refererMetricsByKey = {};\n        for (const r of refererRows) {\n            const k = String(r.key);\n            refererMetricsByKey[k] = {\n                key: k,\n                count: r.count,\n                bytes: r.bytes,\n                totalTimeMs: r.totalTimeMs,\n                avgTimeMs: r.avgTimeMs,\n                percent: r.percent,\n            };\n        }\n        if (hasTaggedKeys && filter.taggedRefererKeys) {\n            const numReferers = this.dicts.referers.length;\n            for (const targetKey of filter.taggedRefererKeys) {\n                const mask = this.getRefererTargetMask(targetKey);\n                let c = 0;\n                let b = 0;\n                let t = 0;\n                for (let r = 0; r < numReferers; r++) {\n                    if (mask[r] === 1) {\n                        c += this.refererCounts[r];\n                        b += this.refererBytes[r];\n                        t += this.refererTimes[r];\n                    }\n                }\n                const summary = {\n                    key: targetKey,\n                    count: c,\n                    bytes: b,\n                    totalTimeMs: t,\n                    avgTimeMs: c > 0 ? t / c : 0,\n                    percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,\n                };\n                refererMetricsByKey[targetKey] = summary;\n                refererMetricsByKey[normalizeRefererKeyWorker(targetKey)] = summary;\n            }\n            // Also include active-depth group rows that match any tagged referer key even if outside topNLimit\n            const normalizedTargets = filter.taggedRefererKeys.map(normalizeRefererKeyWorker);\n            for (let gId = 0; gId < numRefGroups; gId++) {\n                const c = refGroupCounts[gId];\n                if (c <= 0)\n                    continue;\n                const label = refMapping.groupLabels[gId];\n                if (refererMetricsByKey[label])\n                    continue;\n                for (const targ of normalizedTargets) {\n                    if (doesRefererKeyMatchTarget(label, targ)) {\n                        const b = refGroupBytes[gId];\n                        const t = refGroupTimes[gId];\n                        refererMetricsByKey[label] = {\n                            key: label,\n                            count: c,\n                            bytes: b,\n                            totalTimeMs: t,\n                            avgTimeMs: c > 0 ? t / c : 0,\n                            percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,\n                        };\n                        break;\n                    }\n                }\n            }\n        }\n        const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();\n        return {\n            totalRequests,\n            totalBytes,\n            totalTimeMs,\n            avgTimeMs: totalRequests > 0 ? totalTimeMs / totalRequests : 0,\n            matchedTuples,\n            queryElapsedMs: Math.round((t1 - t0) * 100) / 100,\n            timeGranularity,\n            timeSeries,\n            hourOfDayHistogram: Array.from(hourOfDayHistogram),\n            dayOfWeekHistogram: Array.from(dayOfWeekHistogram),\n            statusBreakdown,\n            uriRows,\n            uaRows,\n            refererRows,\n            refererMetricsByKey,\n            totalDistinctUris,\n            totalDistinctUas,\n            totalDistinctReferers,\n        };\n    }\n}\nexports.CubeQueryEngine = CubeQueryEngine;\nfunction normalizeRefererKeyWorker(value) {\n    const trimmed = (value || '').trim();\n    if (!trimmed || trimmed === '-' || trimmed.toLowerCase() === '(direct / none)') {\n        return '(direct / none)';\n    }\n    return trimmed.toLowerCase();\n}\nfunction extractHostWorker(refererKeyOrUrl) {\n    const norm = normalizeRefererKeyWorker(refererKeyOrUrl);\n    if (norm === '(direct / none)')\n        return norm;\n    let working = norm;\n    const schemeMatch = working.match(/^[a-z][a-z0-9+.-]*:\\/\\/(.*)$/i);\n    if (schemeMatch) {\n        working = schemeMatch[1];\n    }\n    else if (working.startsWith('//')) {\n        working = working.slice(2);\n    }\n    const slashIdx = working.search(/[/?#]/);\n    let hostPort = slashIdx >= 0 ? working.slice(0, slashIdx) : working;\n    const atIdx = hostPort.lastIndexOf('@');\n    if (atIdx >= 0)\n        hostPort = hostPort.slice(atIdx + 1);\n    if (!hostPort.startsWith('[')) {\n        const colonIdx = hostPort.indexOf(':');\n        if (colonIdx >= 0)\n            hostPort = hostPort.slice(0, colonIdx);\n    }\n    hostPort = hostPort.replace(/\\.+$/, '').trim();\n    if (hostPort.startsWith('www.') && hostPort.length > 4) {\n        hostPort = hostPort.slice(4);\n    }\n    return hostPort || '(direct / none)';\n}\nfunction isIpLiteralWorker(host) {\n    return /^\\d{1,3}(\\.\\d{1,3}){3}$/.test(host) || host.startsWith('[') || host.includes(':');\n}\nfunction doesRefererKeyMatchTarget(candidate, target) {\n    const candNorm = normalizeRefererKeyWorker(candidate);\n    const targNorm = normalizeRefererKeyWorker(target);\n    if (!candNorm || !targNorm)\n        return false;\n    if (candNorm === targNorm)\n        return true;\n    if (candNorm === '(direct / none)' || targNorm === '(direct / none)')\n        return false;\n    const targetIsFullUrl = targNorm.includes('://') || targNorm.includes('/');\n    if (targetIsFullUrl) {\n        if (candNorm.startsWith(targNorm)) {\n            const nextChar = candNorm.charAt(targNorm.length);\n            if (targNorm.endsWith('/') || nextChar === '/' || nextChar === '?' || nextChar === '#') {\n                return true;\n            }\n        }\n        return false;\n    }\n    const targHost = extractHostWorker(targNorm);\n    const candHost = extractHostWorker(candNorm);\n    if (candHost === targHost)\n        return true;\n    if (!isIpLiteralWorker(targHost) && !isIpLiteralWorker(candHost)) {\n        if (candHost.endsWith('.' + targHost))\n            return true;\n    }\n    return false;\n}\nfunction sliceRefererAtDepth(entry, depth) {\n    if (depth === -1) {\n        return entry.raw === '-' ? '(Direct / None)' : entry.raw;\n    }\n    if (depth === 0 || entry.isIpOrSpecial) {\n        return entry.host;\n    }\n    const count = Math.min(Math.max(1, depth), entry.revLabels.length);\n    const sliced = [];\n    for (let i = count - 1; i >= 0; i--) {\n        sliced.push(entry.revLabels[i]);\n    }\n    return sliced.join('.');\n}\n// Browser Web Worker message loop (active only when running inside a Web Worker)\nconst isBrowserWorker = typeof self !== 'undefined' &&\n    typeof self.postMessage === 'function' &&\n    typeof window === 'undefined';\nif (isBrowserWorker) {\n    let engine = null;\n    const workerSelf = self;\n    workerSelf.onmessage = async (ev) => {\n        const msg = ev.data;\n        if (!msg || typeof msg.type !== 'string')\n            return;\n        try {\n            if (msg.type === 'INIT') {\n                const baseCandidates = ['/data', '../data', './data'];\n                let dicts = null;\n                let cubeBuffer = null;\n                let lastErr = '';\n                for (const base of baseCandidates) {\n                    try {\n                        const [dictRes, cubeRes] = await Promise.all([\n                            fetch(`${base}/dictionaries.json`),\n                            fetch(`${base}/cube.bin`),\n                        ]);\n                        if (dictRes.ok && cubeRes.ok) {\n                            [dicts, cubeBuffer] = await Promise.all([\n                                dictRes.json(),\n                                cubeRes.arrayBuffer(),\n                            ]);\n                            break;\n                        }\n                        lastErr = `HTTP ${dictRes.status}/${cubeRes.status} at ${base}`;\n                    }\n                    catch (e) {\n                        lastErr = e instanceof Error ? e.message : String(e);\n                    }\n                }\n                if (!dicts || !cubeBuffer) {\n                    workerSelf.postMessage({\n                        type: 'NEED_LOCAL_FILES',\n                        reason: lastErr || 'Unable to fetch data files automatically (e.g. opened via file://).',\n                    });\n                    return;\n                }\n                engine = new CubeQueryEngine(dicts, cubeBuffer);\n                workerSelf.postMessage({\n                    type: 'INIT_READY',\n                    hours: dicts.hours,\n                    statuses: dicts.statuses,\n                    stats: dicts.stats,\n                    services: dicts.services,\n                });\n            }\n            else if (msg.type === 'INIT_FROM_BUFFERS') {\n                const dicts = msg.dicts;\n                const cubeBuffer = msg.cubeBuffer;\n                engine = new CubeQueryEngine(dicts, cubeBuffer);\n                workerSelf.postMessage({\n                    type: 'INIT_READY',\n                    hours: dicts.hours,\n                    statuses: dicts.statuses,\n                    stats: dicts.stats,\n                    services: dicts.services,\n                });\n            }\n            else if (msg.type === 'QUERY') {\n                if (!engine) {\n                    throw new Error('CubeQueryEngine is not initialized yet.');\n                }\n                const result = engine.executeQuery(msg.filter, msg.topNLimit || 150, msg.uriSearch || '', msg.uaSearch || '', msg.refererSearch || '');\n                workerSelf.postMessage({\n                    type: 'QUERY_RESULT',\n                    requestId: msg.requestId,\n                    result,\n                });\n            }\n        }\n        catch (err) {\n            workerSelf.postMessage({\n                type: 'ERROR',\n                error: err instanceof Error ? err.message : String(err),\n            });\n        }\n    };\n}\n";
  const __modules = {};
  const __cache = {};
  function __require(name) {
    const key = name.replace(/^\.\//, "").replace(/\.js$/, "");
    if (__cache[key]) return __cache[key].exports;
    const mod = { exports: {} };
    __cache[key] = mod;
    if (__modules[key]) __modules[key](mod.exports, __require, mod);
    return mod.exports;
  }
  __modules["urlState"] = function(exports, require, module) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.COMMON_TIMEZONES = void 0;
exports.getBrowserTimeZone = getBrowserTimeZone;
exports.isValidTimeZone = isValidTimeZone;
exports.resolveEffectiveTimeZone = resolveEffectiveTimeZone;
exports.getSupportedTimeZones = getSupportedTimeZones;
exports.getTimeZoneShortName = getTimeZoneShortName;
exports.formatTimeZoneDisplayLabel = formatTimeZoneDisplayLabel;
exports.utcIsoToDateTimeLocalInput = utcIsoToDateTimeLocalInput;
exports.dateTimeLocalInputToUtcIsoHour = dateTimeLocalInputToUtcIsoHour;
exports.formatUtcTimestampForDisplay = formatUtcTimestampForDisplay;
exports.serializeViewStateToHash = serializeViewStateToHash;
exports.parseViewStateFromHash = parseViewStateFromHash;
/**
 * Curated list of common IANA timezones shown at the top of the custom timezone selector.
 */
exports.COMMON_TIMEZONES = [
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
const VALID_UA_CATEGORIES = new Set(['browser', 'gis', 'monitoring', 'bot_script']);
/**
 * Returns the browser/runtime's local IANA timezone identifier, falling back to 'UTC'.
 */
function getBrowserTimeZone() {
    try {
        const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (resolved && isValidTimeZone(resolved)) {
            return resolved;
        }
    }
    catch {
        // Ignore Intl errors
    }
    return 'UTC';
}
/**
 * Checks whether a candidate string is a valid IANA timezone recognized by `Intl.DateTimeFormat`.
 */
function isValidTimeZone(tz) {
    const clean = (tz || '').trim();
    if (!clean)
        return false;
    if (clean.toUpperCase() === 'UTC')
        return true;
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: clean });
        return true;
    }
    catch {
        return false;
    }
}
/**
 * Resolves the active IANA timezone string from the selected `TimezoneMode`,
 * custom timezone string, and browser timezone.
 */
function resolveEffectiveTimeZone(mode, customTimeZone, browserTimeZone) {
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
function getSupportedTimeZones() {
    const result = [];
    const seen = new Set();
    const addTz = (tz) => {
        const trimmed = tz.trim();
        if (!trimmed || seen.has(trimmed))
            return;
        if (isValidTimeZone(trimmed)) {
            seen.add(trimmed);
            result.push(trimmed);
        }
    };
    for (const tz of exports.COMMON_TIMEZONES) {
        addTz(tz);
    }
    try {
        const intlWithSupported = Intl;
        if (typeof intlWithSupported.supportedValuesOf === 'function') {
            for (const tz of intlWithSupported.supportedValuesOf('timeZone')) {
                addTz(tz);
            }
        }
    }
    catch {
        // Runtime does not support Intl.supportedValuesOf
    }
    return result;
}
/**
 * Extracts a short timezone abbreviation (e.g. "UTC", "PDT", "PST", "EDT", "GMT+1")
 * for the given IANA timezone at a reference date/ISO string.
 */
function getTimeZoneShortName(timeZone, referenceIsoOrDate) {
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
    }
    catch {
        return validTz;
    }
}
/**
 * Formats a concise human-readable timezone label for UI headers (e.g., "UTC" or "America/Los_Angeles (PDT)").
 */
function formatTimeZoneDisplayLabel(timeZone, referenceIso) {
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
function getDateTimePartsInZone(dt, timeZone) {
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
        if (p.type === 'year')
            year = p.value;
        else if (p.type === 'month')
            month = p.value.padStart(2, '0');
        else if (p.type === 'day')
            day = p.value.padStart(2, '0');
        else if (p.type === 'hour') {
            const hNum = Number(p.value) % 24;
            hour = String(hNum).padStart(2, '0');
        }
        else if (p.type === 'minute')
            minute = p.value.padStart(2, '0');
        else if (p.type === 'second')
            second = p.value.padStart(2, '0');
    }
    return { year, month, day, hour, minute, second };
}
/**
 * Converts a UTC ISO timestamp (e.g. "2026-09-01T07:00:00Z") into a `YYYY-MM-DDTHH:mm`
 * string formatted in the specified `timeZone`, suitable for `<input type="datetime-local">`.
 */
function utcIsoToDateTimeLocalInput(utcIso, timeZone) {
    if (!utcIso)
        return '';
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
function getTimeZoneOffsetMsAtEpoch(epochMs, timeZone) {
    const parts = getDateTimePartsInZone(new Date(epochMs), timeZone);
    const wallAsUtcMs = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
    return wallAsUtcMs - epochMs;
}
/**
 * Converts a `<input type="datetime-local">` value (`YYYY-MM-DDTHH:mm`) interpreted
 * in `timeZone` back into a canonical UTC ISO hour string (`YYYY-MM-DDTHH:00:00Z`).
 */
function dateTimeLocalInputToUtcIsoHour(localInputValue, timeZone) {
    const trimmed = (localInputValue || '').trim();
    if (!trimmed)
        return '';
    const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2})(?::(\d{2}))?(?::(\d{2}))?/);
    if (!match)
        return '';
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
function formatUtcTimestampForDisplay(dateStr, timeStr, timeZone) {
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
 * Serializes the current dashboard filter, time range, timezone, and view controls into
 * a compact, human-readable URL hash query string (without the leading `#`).
 */
function serializeViewStateToHash(state, hours) {
    const params = new URLSearchParams();
    const { filter } = state;
    const maxHourIdx = Math.max(0, hours.length - 1);
    // 1. Time Window (encoded as canonical UTC ISO hours when `hours` is loaded)
    const startIdx = Math.max(0, Math.min(filter.startHourIdx, maxHourIdx));
    const endIdx = Math.max(startIdx, Math.min(filter.endHourIdx, maxHourIdx));
    if (hours.length > 0) {
        const startIso = hours[startIdx];
        const endIso = hours[endIdx];
        if (startIso)
            params.set('start', startIso);
        if (endIso)
            params.set('end', endIso);
    }
    else {
        params.set('startIdx', String(filter.startHourIdx));
        params.set('endIdx', String(filter.endHourIdx));
    }
    // 2. Display Timezone
    params.set('tzMode', state.tzMode);
    if (state.tzMode === 'custom' && state.customTimeZone) {
        params.set('tz', state.customTimeZone);
    }
    else if (state.tzMode === 'local' && filter.displayTimeZone) {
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
function parseViewStateFromHash(hashOrQuery, hours, defaultState) {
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
    }
    else if (params.has('startIdx')) {
        const parsedStart = Number(params.get('startIdx'));
        if (!isNaN(parsedStart)) {
            startHourIdx = Math.max(0, Math.min(parsedStart, maxHourIdx));
        }
    }
    if (endIso && hours.length > 0) {
        endHourIdx = findNearestHourIndexInList(hours, endIso, true);
    }
    else if (params.has('endIdx')) {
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
    const tzMode = rawTzMode === 'local' || rawTzMode === 'custom' || rawTzMode === 'utc'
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
    const excludeHealthChecks = params.get('health') === '1' || params.get('health') === 'true';
    const uriMode = params.get('uriMode') === 'raw' ? 'raw' : 'service';
    const uaMode = params.get('uaMode') === 'raw' ? 'raw' : 'category';
    let refererDepth = 3;
    if (params.has('refDepth')) {
        const d = Number(params.get('refDepth'));
        if ([-1, 0, 1, 2, 3, 4, 5].includes(d)) {
            refererDepth = d;
        }
    }
    const parseNumberList = (val) => {
        if (!val)
            return [];
        return val
            .split(',')
            .map((s) => Number(s.trim()))
            .filter((n) => Number.isFinite(n));
    };
    const parseStringArrayParam = (val) => {
        if (!val)
            return [];
        const trimmed = val.trim();
        if (trimmed.startsWith('[')) {
            try {
                const parsed = JSON.parse(trimmed);
                if (Array.isArray(parsed)) {
                    return parsed.map((item) => String(item).trim()).filter(Boolean);
                }
            }
            catch {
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
        .map((s) => s.trim())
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
    const timeSeriesMetric = rawMetric === 'bytes' || rawMetric === 'avgTimeMs' ? rawMetric : 'count';
    const activeTab = params.get('tab') === 'raw' ? 'raw' : 'facets';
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
function findNearestHourIndexInList(hours, isoHour, preferEnd) {
    const normalizedTarget = isoHour.length === 13 ? `${isoHour}:00:00Z` : isoHour;
    if (!preferEnd) {
        for (let i = 0; i < hours.length; i++) {
            if (hours[i] >= normalizedTarget)
                return i;
        }
        return 0;
    }
    else {
        for (let i = hours.length - 1; i >= 0; i--) {
            if (hours[i] <= normalizedTarget)
                return i;
        }
        return hours.length - 1;
    }
}

  };
  __modules["tags"] = function(exports, require, module) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RefererTagStore = exports.TAG_COLOR_PALETTE = exports.TAG_STORAGE_KEY = void 0;
exports.formatRefererDepthLabel = formatRefererDepthLabel;
exports.normalizeRefererKey = normalizeRefererKey;
exports.extractCandidateHost = extractCandidateHost;
exports.doesRefererMatchTarget = doesRefererMatchTarget;
exports.getMatchingTagsForReferer = getMatchingTagsForReferer;
exports.buildTagExportRows = buildTagExportRows;
exports.escapeCsvCell = escapeCsvCell;
exports.buildTagsCsv = buildTagsCsv;
/**
 * Browser localStorage key used to persist user-created Referer tags.
 */
exports.TAG_STORAGE_KEY = 'iis_log_viewer_referer_tags_v1';
/**
 * Preset dark-UI-friendly color palette for Referer tags.
 */
exports.TAG_COLOR_PALETTE = [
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
 * Formats a numeric referer rollup depth code into a human-readable label.
 */
function formatRefererDepthLabel(depth) {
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
function normalizeRefererKey(value) {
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
function extractCandidateHost(refererKeyOrUrl) {
    const norm = normalizeRefererKey(refererKeyOrUrl);
    if (norm === '(direct / none)') {
        return norm;
    }
    let working = norm;
    const schemeMatch = working.match(/^[a-z][a-z0-9+.-]*:\/\/(.*)$/i);
    if (schemeMatch) {
        working = schemeMatch[1];
    }
    else if (working.startsWith('//')) {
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
function isIpLiteral(host) {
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
function doesRefererMatchTarget(candidate, target) {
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
function getMatchingTagsForReferer(candidateKey, tags) {
    const matches = [];
    for (const tag of tags) {
        let bestMatch = null;
        for (const item of tag.items) {
            const res = doesRefererMatchTarget(candidateKey, item.key);
            if (!res.matched)
                continue;
            if (res.isDirect) {
                bestMatch = {
                    tagId: tag.id,
                    tagName: tag.name,
                    color: tag.color,
                    isDirect: true,
                    matchedViaKey: item.key,
                };
                break;
            }
            else if (!bestMatch) {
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
class RefererTagStore {
    constructor(customStorage) {
        this.tags = [];
        this.changeListeners = [];
        this.storage = customStorage || RefererTagStore.createDefaultStorage();
        this.loadFromStorage();
    }
    static createDefaultStorage() {
        if (typeof window !== 'undefined' && window.localStorage) {
            return {
                getItem: (k) => {
                    try {
                        return window.localStorage.getItem(k);
                    }
                    catch {
                        return null;
                    }
                },
                setItem: (k, v) => {
                    try {
                        window.localStorage.setItem(k, v);
                    }
                    catch {
                        // Ignore quota or private-browsing storage errors
                    }
                },
            };
        }
        const memoryMap = new Map();
        return {
            getItem: (k) => memoryMap.get(k) ?? null,
            setItem: (k, v) => {
                memoryMap.set(k, v);
            },
        };
    }
    onChange(listener) {
        this.changeListeners.push(listener);
    }
    notifyChange() {
        this.saveToStorage();
        for (const listener of this.changeListeners) {
            listener();
        }
    }
    loadFromStorage() {
        const raw = this.storage.getItem(exports.TAG_STORAGE_KEY);
        if (!raw) {
            this.tags = [];
            return;
        }
        try {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                this.tags = parsed
                    .filter((t) => t && typeof t.id === 'string' && typeof t.name === 'string')
                    .map((t, idx) => ({
                    id: String(t.id),
                    name: String(t.name).trim() || `Tag ${idx + 1}`,
                    color: typeof t.color === 'string' && t.color.startsWith('#')
                        ? t.color
                        : exports.TAG_COLOR_PALETTE[idx % exports.TAG_COLOR_PALETTE.length],
                    items: Array.isArray(t.items)
                        ? t.items
                            .filter((it) => it && typeof it.key === 'string' && it.key.trim().length > 0)
                            .map((it) => ({
                            key: String(it.key).trim(),
                            depthAtTagging: typeof it.depthAtTagging === 'number' ? it.depthAtTagging : 3,
                            addedAt: typeof it.addedAt === 'string' ? it.addedAt : new Date().toISOString(),
                        }))
                        : [],
                }));
            }
            else {
                this.tags = [];
            }
        }
        catch {
            this.tags = [];
        }
    }
    saveToStorage() {
        this.storage.setItem(exports.TAG_STORAGE_KEY, JSON.stringify(this.tags));
    }
    getTags() {
        return this.tags.map((t) => ({
            ...t,
            items: [...t.items],
        }));
    }
    getTagById(tagId) {
        const found = this.tags.find((t) => t.id === tagId);
        return found ? { ...found, items: [...found.items] } : undefined;
    }
    getNextSuggestedColor() {
        const usedColors = new Set(this.tags.map((t) => t.color.toLowerCase()));
        for (const color of exports.TAG_COLOR_PALETTE) {
            if (!usedColors.has(color.toLowerCase())) {
                return color;
            }
        }
        return exports.TAG_COLOR_PALETTE[this.tags.length % exports.TAG_COLOR_PALETTE.length];
    }
    createTag(name, color) {
        const cleanName = name.trim();
        if (!cleanName) {
            throw new Error('Tag name cannot be empty.');
        }
        const existing = this.tags.find((t) => t.name.toLowerCase() === cleanName.toLowerCase());
        if (existing) {
            return { ...existing, items: [...existing.items] };
        }
        const chosenColor = color && color.trim().startsWith('#') ? color.trim() : this.getNextSuggestedColor();
        const newTag = {
            id: `tag_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            name: cleanName,
            color: chosenColor,
            items: [],
        };
        this.tags.push(newTag);
        this.notifyChange();
        return { ...newTag, items: [] };
    }
    updateTag(tagId, updates) {
        const tag = this.tags.find((t) => t.id === tagId);
        if (!tag)
            return null;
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
    deleteTag(tagId) {
        const idx = this.tags.findIndex((t) => t.id === tagId);
        if (idx === -1)
            return false;
        this.tags.splice(idx, 1);
        this.notifyChange();
        return true;
    }
    isDirectlyTagged(tagId, refererKey) {
        const tag = this.tags.find((t) => t.id === tagId);
        if (!tag)
            return false;
        const norm = normalizeRefererKey(refererKey);
        return tag.items.some((it) => normalizeRefererKey(it.key) === norm);
    }
    addRefererToTag(tagId, refererKey, depthAtTagging = 3) {
        const tag = this.tags.find((t) => t.id === tagId);
        if (!tag)
            return false;
        const cleanKey = refererKey.trim();
        if (!cleanKey)
            return false;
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
    removeRefererFromTag(tagId, refererKey) {
        const tag = this.tags.find((t) => t.id === tagId);
        if (!tag)
            return false;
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
    toggleRefererOnTag(tagId, refererKey, depthAtTagging = 3) {
        if (this.isDirectlyTagged(tagId, refererKey)) {
            this.removeRefererFromTag(tagId, refererKey);
            return false;
        }
        else {
            this.addRefererToTag(tagId, refererKey, depthAtTagging);
            return true;
        }
    }
    getMatchingTags(refererKey) {
        return getMatchingTagsForReferer(refererKey, this.tags);
    }
    /**
     * Returns a deduplicated list of all referer keys present across all tags.
     */
    getAllTaggedKeys() {
        const seen = new Set();
        const result = [];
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
    getKeysForTagIds(tagIds) {
        const idSet = new Set(tagIds);
        const seen = new Set();
        const result = [];
        for (const tag of this.tags) {
            if (!idSet.has(tag.id))
                continue;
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
exports.RefererTagStore = RefererTagStore;
/**
 * Builds structured rows of tagged referers and their active-filter traffic metrics
 * for display in the Tags Modal and for CSV export.
 */
function buildTagExportRows(options) {
    const { tags, filterTagId, refererMetricsByKey = {}, activeRefererRows = [], activeDepth, includeSubdomainMatches = true, } = options;
    const targetTags = filterTagId ? tags.filter((t) => t.id === filterTagId) : tags;
    const rows = [];
    // Fallback map from activeRefererRows in case refererMetricsByKey isn't populated for a row
    const activeRowMap = new Map();
    for (const r of activeRefererRows) {
        activeRowMap.set(String(r.key), r);
    }
    const getMetrics = (key) => {
        const direct = refererMetricsByKey[key] || refererMetricsByKey[normalizeRefererKey(key)];
        if (direct)
            return direct;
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
        const addedKeysLower = new Set();
        const tagRows = [];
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
            const candidateKeys = new Set();
            for (const r of activeRefererRows) {
                candidateKeys.add(String(r.key));
            }
            for (const k of Object.keys(refererMetricsByKey)) {
                candidateKeys.add(k);
            }
            for (const candKey of candidateKeys) {
                const normCand = normalizeRefererKey(candKey);
                if (addedKeysLower.has(normCand))
                    continue;
                for (const item of tag.items) {
                    const match = doesRefererMatchTarget(candKey, item.key);
                    if (match.matched && !match.isDirect) {
                        const m = getMetrics(candKey);
                        if (m.count <= 0)
                            continue;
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
function escapeCsvCell(value) {
    const str = value === null || value === undefined ? '' : String(value);
    if (/[",\r\n]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}
/**
 * Generates an RFC-4180 CSV string for the provided TagExportRow list.
 */
function buildTagsCsv(rows) {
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
    const lines = [headers.map(escapeCsvCell).join(',')];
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

  };
  __modules["charts"] = function(exports, require, module) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DashboardCharts = void 0;
exports.formatNumberCompact = formatNumberCompact;
exports.formatBytesCompact = formatBytesCompact;
class DashboardCharts {
    constructor(options) {
        this.timeSeriesContainer = options.timeSeriesContainer;
        this.hodContainer = options.hodContainer;
        this.dowContainer = options.dowContainer;
        this.statusContainer = options.statusContainer;
        this.onTimeRangeSelect = options.onTimeRangeSelect;
        this.onStatusSelect = options.onStatusSelect;
    }
    renderTimeSeries(points, granularity, metric = 'count') {
        if (!points || points.length === 0) {
            this.timeSeriesContainer.innerHTML = `<div class="chart-empty">No traffic in selected window</div>`;
            return;
        }
        const width = Math.max(540, this.timeSeriesContainer.clientWidth || 720);
        const height = 210;
        const padLeft = 56;
        const padRight = 18;
        const padTop = 16;
        const padBottom = 30;
        const plotW = width - padLeft - padRight;
        const plotH = height - padTop - padBottom;
        const values = points.map((p) => metric === 'bytes' ? p.bytes : metric === 'avgTimeMs' ? p.avgTimeMs : p.count);
        let maxVal = 0;
        for (let i = 0; i < values.length; i++) {
            if (values[i] > maxVal)
                maxVal = values[i];
        }
        if (maxVal <= 0)
            maxVal = 1;
        const n = points.length;
        const getX = (idx) => padLeft + (n === 1 ? plotW / 2 : (idx / (n - 1)) * plotW);
        const getY = (val) => padTop + plotH - (val / maxVal) * plotH;
        let pathD = '';
        for (let i = 0; i < n; i++) {
            const x = getX(i).toFixed(1);
            const y = getY(values[i]).toFixed(1);
            pathD += (i === 0 ? 'M' : 'L') + `${x},${y} `;
        }
        const areaD = pathD +
            `L${getX(n - 1).toFixed(1)},${(padTop + plotH).toFixed(1)} L${getX(0).toFixed(1)},${(padTop + plotH).toFixed(1)} Z`;
        // Horizontal grid lines
        const yTicks = [0, 0.25, 0.5, 0.75, 1];
        const gridSvg = yTicks
            .map((t) => {
            const y = (padTop + plotH * (1 - t)).toFixed(1);
            const val = maxVal * t;
            const label = metric === 'bytes'
                ? formatBytesCompact(val)
                : metric === 'avgTimeMs'
                    ? `${Math.round(val)}ms`
                    : formatNumberCompact(val);
            return `
          <line x1="${padLeft}" y1="${y}" x2="${width - padRight}" y2="${y}" class="chart-grid-line" />
          <text x="${padLeft - 6}" y="${Number(y) + 4}" text-anchor="end" class="chart-axis-text">${label}</text>
        `;
        })
            .join('');
        // X-axis labels (up to 7 evenly spaced labels)
        const xTickCount = Math.min(7, n);
        const xLabelsSvg = [];
        for (let k = 0; k < xTickCount; k++) {
            const idx = xTickCount === 1 ? 0 : Math.round((k * (n - 1)) / (xTickCount - 1));
            const x = getX(idx).toFixed(1);
            const rawLbl = points[idx].label;
            const shortLbl = granularity === 'hour'
                ? `${rawLbl.slice(5, 10)} ${rawLbl.slice(11, 16)}`
                : rawLbl.slice(5, 10);
            xLabelsSvg.push(`<text x="${x}" y="${height - 8}" text-anchor="middle" class="chart-axis-text">${shortLbl}</text>`);
        }
        this.timeSeriesContainer.innerHTML = `
      <div class="ts-wrapper" style="position:relative; user-select:none;">
        <svg width="100%" height="${height}" viewBox="0 0 ${width} ${height}" class="ts-svg">
          <defs>
            <linearGradient id="tsGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.38" />
              <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.02" />
            </linearGradient>
          </defs>
          ${gridSvg}
          <path d="${areaD}" fill="url(#tsGrad)" />
          <path d="${pathD}" fill="none" stroke="#38bdf8" stroke-width="2" />
          ${xLabelsSvg.join('')}
          <line id="ts-hover-line" x1="0" y1="${padTop}" x2="0" y2="${padTop + plotH}" stroke="#94a3b8" stroke-dasharray="3,3" visibility="hidden" />
          <circle id="ts-hover-dot" cx="0" cy="0" r="4" fill="#38bdf8" stroke="#0f172a" stroke-width="2" visibility="hidden" />
          <rect id="ts-brush-rect" x="0" y="${padTop}" width="0" height="${plotH}" fill="rgba(56, 189, 248, 0.22)" stroke="#38bdf8" visibility="hidden" />
          <rect id="ts-hit-area" x="${padLeft}" y="${padTop}" width="${plotW}" height="${plotH}" fill="transparent" style="cursor:crosshair;" />
        </svg>
        <div id="ts-tooltip" class="chart-tooltip" style="display:none;"></div>
      </div>
    `;
        const svgEl = this.timeSeriesContainer.querySelector('.ts-svg');
        const hitArea = this.timeSeriesContainer.querySelector('#ts-hit-area');
        const hoverLine = this.timeSeriesContainer.querySelector('#ts-hover-line');
        const hoverDot = this.timeSeriesContainer.querySelector('#ts-hover-dot');
        const brushRect = this.timeSeriesContainer.querySelector('#ts-brush-rect');
        const tooltip = this.timeSeriesContainer.querySelector('#ts-tooltip');
        if (!svgEl || !hitArea || !hoverLine || !hoverDot || !brushRect || !tooltip)
            return;
        let isDragging = false;
        let dragStartIdx = -1;
        const clientXToIdx = (clientX) => {
            const rect = svgEl.getBoundingClientRect();
            const scaleX = width / rect.width;
            const relX = (clientX - rect.left) * scaleX - padLeft;
            const ratio = Math.max(0, Math.min(1, relX / plotW));
            return Math.round(ratio * (n - 1));
        };
        hitArea.addEventListener('mousemove', (ev) => {
            const idx = clientXToIdx(ev.clientX);
            const pt = points[idx];
            if (!pt)
                return;
            const cx = getX(idx);
            const cy = getY(values[idx]);
            hoverLine.setAttribute('x1', String(cx));
            hoverLine.setAttribute('x2', String(cx));
            hoverLine.setAttribute('visibility', 'visible');
            hoverDot.setAttribute('cx', String(cx));
            hoverDot.setAttribute('cy', String(cy));
            hoverDot.setAttribute('visibility', 'visible');
            tooltip.style.display = 'block';
            const leftPx = Math.min(width - 190, Math.max(8, cx - 70));
            tooltip.style.left = `${leftPx}px`;
            tooltip.style.top = `8px`;
            tooltip.innerHTML = `
        <div class="tt-title">${pt.label}${granularity === 'day' ? ' (Daily)' : ''}</div>
        <div class="tt-row"><span>Requests:</span> <strong>${pt.count.toLocaleString()}</strong></div>
        <div class="tt-row"><span>Bandwidth:</span> <strong>${formatBytesCompact(pt.bytes)}</strong></div>
        <div class="tt-row"><span>Avg Latency:</span> <strong>${pt.avgTimeMs.toFixed(1)} ms</strong></div>
        <div class="tt-hint">Drag across chart to zoom time range</div>
      `;
            if (isDragging && dragStartIdx !== -1) {
                const x1 = getX(Math.min(dragStartIdx, idx));
                const x2 = getX(Math.max(dragStartIdx, idx));
                brushRect.setAttribute('x', String(x1));
                brushRect.setAttribute('width', String(Math.max(2, x2 - x1)));
                brushRect.setAttribute('visibility', 'visible');
            }
        });
        hitArea.addEventListener('mouseleave', () => {
            hoverLine.setAttribute('visibility', 'hidden');
            hoverDot.setAttribute('visibility', 'hidden');
            tooltip.style.display = 'none';
            if (isDragging) {
                isDragging = false;
                brushRect.setAttribute('visibility', 'hidden');
            }
        });
        hitArea.addEventListener('mousedown', (ev) => {
            isDragging = true;
            dragStartIdx = clientXToIdx(ev.clientX);
        });
        hitArea.addEventListener('mouseup', (ev) => {
            if (!isDragging)
                return;
            isDragging = false;
            brushRect.setAttribute('visibility', 'hidden');
            const endIdx = clientXToIdx(ev.clientX);
            if (dragStartIdx !== -1 && Math.abs(endIdx - dragStartIdx) >= 1) {
                const iMin = Math.min(dragStartIdx, endIdx);
                const iMax = Math.max(dragStartIdx, endIdx);
                const startHourIdx = points[iMin].hourIdx;
                const endHourIdx = granularity === 'day' ? points[iMax].hourIdx + 23 : points[iMax].hourIdx;
                this.onTimeRangeSelect(startHourIdx, endHourIdx);
            }
            dragStartIdx = -1;
        });
    }
    renderHistograms(hourOfDay, dayOfWeek, statusBreakdown, selectedStatuses, timeZoneLabel = 'UTC') {
        // 1. Hour-of-Day Histogram (00..23 in active display timezone)
        let maxHod = 1;
        for (const v of hourOfDay) {
            if (v > maxHod)
                maxHod = v;
        }
        const hodBarsHtml = hourOfDay
            .map((val, h) => {
            const pct = Math.max(2, Math.round((val / maxHod) * 100));
            const label = String(h).padStart(2, '0');
            return `
          <div class="hist-col" title="${label}:00 ${timeZoneLabel} — ${val.toLocaleString()} requests">
            <div class="hist-bar-track">
              <div class="hist-bar-fill" style="height:${val === 0 ? 0 : pct}%"></div>
            </div>
            <span class="hist-col-lbl">${h % 3 === 0 ? label : ''}</span>
          </div>
        `;
        })
            .join('');
        this.hodContainer.innerHTML = `<div class="hist-columns-wrap">${hodBarsHtml}</div>`;
        // 2. Day-of-Week Histogram (Sun..Sat)
        const dowNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        let maxDow = 1;
        for (const v of dayOfWeek) {
            if (v > maxDow)
                maxDow = v;
        }
        const dowHtml = dayOfWeek
            .map((val, d) => {
            const pct = Math.round((val / maxDow) * 100);
            return `
          <div class="horiz-bar-row" title="${dowNames[d]}: ${val.toLocaleString()} requests">
            <span class="horiz-bar-lbl">${dowNames[d]}</span>
            <div class="horiz-bar-track">
              <div class="horiz-bar-fill" style="width:${pct}%"></div>
            </div>
            <span class="horiz-bar-val">${formatNumberCompact(val)}</span>
          </div>
        `;
        })
            .join('');
        this.dowContainer.innerHTML = `<div class="horiz-bars-wrap">${dowHtml}</div>`;
        // 3. HTTP Status Breakdown
        const selSet = new Set(selectedStatuses);
        const statusHtml = statusBreakdown
            .map((item) => {
            const cls = Math.floor(item.status / 100);
            const isSel = selSet.has(item.status) || selSet.has(cls);
            const badgeClass = cls === 2
                ? 'status-2xx'
                : cls === 3
                    ? 'status-3xx'
                    : cls === 4
                        ? 'status-4xx'
                        : 'status-5xx';
            return `
          <div class="status-bar-row ${isSel ? 'selected' : ''}" data-status="${item.status}" title="Click to toggle filter for HTTP ${item.status} (${item.count.toLocaleString()} requests)">
            <span class="status-badge ${badgeClass}">${item.status}</span>
            <div class="horiz-bar-track">
              <div class="horiz-bar-fill ${badgeClass}-fill" style="width:${Math.max(2, item.percent)}%"></div>
            </div>
            <span class="horiz-bar-val">${formatNumberCompact(item.count)} <small>(${item.percent.toFixed(1)}%)</small></span>
          </div>
        `;
        })
            .join('');
        this.statusContainer.innerHTML =
            statusBreakdown.length > 0
                ? `<div class="horiz-bars-wrap">${statusHtml}</div>`
                : `<div class="chart-empty">No matching status codes</div>`;
        this.statusContainer.querySelectorAll('.status-bar-row').forEach((el) => {
            el.addEventListener('click', () => {
                const code = Number(el.dataset.status);
                if (!isNaN(code)) {
                    this.onStatusSelect(code);
                }
            });
        });
    }
}
exports.DashboardCharts = DashboardCharts;
function formatNumberCompact(n) {
    if (n >= 1000000)
        return (n / 1000000).toFixed(2) + 'M';
    if (n >= 1000)
        return (n / 1000).toFixed(1) + 'K';
    return Math.round(n).toLocaleString();
}
function formatBytesCompact(bytes) {
    if (bytes >= 1024 ** 3)
        return (bytes / 1024 ** 3).toFixed(2) + ' GB';
    if (bytes >= 1024 ** 2)
        return (bytes / 1024 ** 2).toFixed(1) + ' MB';
    if (bytes >= 1024)
        return (bytes / 1024).toFixed(1) + ' KB';
    return Math.round(bytes) + ' B';
}

  };
  __modules["tables"] = function(exports, require, module) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FacetTablesRenderer = void 0;
exports.escapeHtml = escapeHtml;
const charts_1 = require("./charts");
const tags_1 = require("./tags");
class FacetTablesRenderer {
    constructor(options) {
        this.expandedUaCategories = new Set(['bot_script', 'gis']);
        this.uriTableBody = options.uriTableBody;
        this.uaTableBody = options.uaTableBody;
        this.refererTableBody = options.refererTableBody;
        this.callbacks = options.callbacks;
    }
    renderUriTable(rows, mode) {
        if (!rows || rows.length === 0) {
            this.uriTableBody.innerHTML = `<tr><td colspan="4" class="empty-cell">No matching ${mode === 'service' ? 'services' : 'URIs'}</td></tr>`;
            return;
        }
        let maxCount = 1;
        for (const r of rows) {
            if (r.count > maxCount)
                maxCount = r.count;
        }
        this.uriTableBody.innerHTML = rows
            .map((row) => {
            const barW = Math.max(1, Math.round((row.count / maxCount) * 100));
            const badgeHtml = row.sublabel
                ? `<span class="row-subbadge">${escapeHtml(row.sublabel)}</span>`
                : '';
            return `
          <tr class="facet-row ${row.isSelected ? 'selected' : ''}" data-key="${row.key}">
            <td class="col-label" title="${escapeHtml(row.label)}">
              <div class="label-with-bar">
                <div class="pct-bar" style="width:${barW}%"></div>
                <div class="label-content">
                  <span class="primary-label">${escapeHtml(row.label)}</span>
                  ${badgeHtml}
                </div>
              </div>
            </td>
            <td class="col-num">${row.count.toLocaleString()}</td>
            <td class="col-pct">${row.percent.toFixed(1)}%</td>
            <td class="col-bytes">${(0, charts_1.formatBytesCompact)(row.bytes)}</td>
          </tr>
        `;
        })
            .join('');
        this.uriTableBody.querySelectorAll('.facet-row').forEach((tr) => {
            tr.addEventListener('click', () => {
                const id = Number(tr.dataset.key);
                if (!isNaN(id)) {
                    if (mode === 'service') {
                        this.callbacks.onToggleServiceId(id);
                    }
                    else {
                        this.callbacks.onToggleUriId(id);
                    }
                }
            });
        });
    }
    renderUaTable(rows, mode) {
        if (!rows || rows.length === 0) {
            this.uaTableBody.innerHTML = `<tr><td colspan="4" class="empty-cell">No matching User-Agents</td></tr>`;
            return;
        }
        let maxCount = 1;
        for (const r of rows) {
            if (r.count > maxCount)
                maxCount = r.count;
        }
        if (mode === 'category') {
            const htmlParts = [];
            for (const catRow of rows) {
                const catKey = String(catRow.key);
                const isExpanded = this.expandedUaCategories.has(catKey);
                const barW = Math.max(1, Math.round((catRow.count / maxCount) * 100));
                const catBadgeClass = `ua-cat-${catKey}`;
                htmlParts.push(`
          <tr class="facet-row ua-category-row ${catRow.isSelected ? 'selected' : ''}" data-cat="${escapeHtml(catKey)}">
            <td class="col-label">
              <div class="label-with-bar">
                <div class="pct-bar ${catBadgeClass}-bar" style="width:${barW}%"></div>
                <div class="label-content">
                  <button type="button" class="expand-btn" data-expand-cat="${escapeHtml(catKey)}" title="Expand / collapse individual User-Agent strings">
                    ${isExpanded ? '▼' : '▶'}
                  </button>
                  <span class="ua-cat-pill ${catBadgeClass}">${escapeHtml(catRow.label)}</span>
                  <span class="row-subbadge">${escapeHtml(catRow.sublabel || '')}</span>
                </div>
              </div>
            </td>
            <td class="col-num"><strong>${catRow.count.toLocaleString()}</strong></td>
            <td class="col-pct">${catRow.percent.toFixed(1)}%</td>
            <td class="col-bytes">${(0, charts_1.formatBytesCompact)(catRow.bytes)}</td>
          </tr>
        `);
                if (isExpanded && catRow.children && catRow.children.length > 0) {
                    let maxChild = 1;
                    for (const ch of catRow.children) {
                        if (ch.count > maxChild)
                            maxChild = ch.count;
                    }
                    for (const child of catRow.children) {
                        const chBarW = Math.max(1, Math.round((child.count / maxChild) * 100));
                        htmlParts.push(`
              <tr class="facet-row ua-child-row ${child.isSelected ? 'selected' : ''}" data-ua-id="${child.key}">
                <td class="col-label child-indent" title="${escapeHtml(child.label)}">
                  <div class="label-with-bar">
                    <div class="pct-bar child-pct-bar" style="width:${chBarW}%"></div>
                    <div class="label-content">
                      <span class="family-tag">${escapeHtml(child.sublabel || '')}</span>
                      <span class="primary-label mono-sm">${escapeHtml(child.label)}</span>
                    </div>
                  </div>
                </td>
                <td class="col-num">${child.count.toLocaleString()}</td>
                <td class="col-pct">${child.percent.toFixed(1)}%</td>
                <td class="col-bytes">${(0, charts_1.formatBytesCompact)(child.bytes)}</td>
              </tr>
            `);
                    }
                }
            }
            this.uaTableBody.innerHTML = htmlParts.join('');
            // Attach expand button listeners
            this.uaTableBody.querySelectorAll('.expand-btn').forEach((btn) => {
                btn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    const catKey = btn.dataset.expandCat;
                    if (!catKey)
                        return;
                    if (this.expandedUaCategories.has(catKey)) {
                        this.expandedUaCategories.delete(catKey);
                    }
                    else {
                        this.expandedUaCategories.add(catKey);
                    }
                    this.renderUaTable(rows, mode);
                });
            });
            // Attach category filter click listeners
            this.uaTableBody.querySelectorAll('.ua-category-row').forEach((tr) => {
                tr.addEventListener('click', () => {
                    const catKey = tr.dataset.cat;
                    if (catKey) {
                        this.callbacks.onToggleUaCategory(catKey);
                    }
                });
            });
            // Attach child raw UA filter click listeners
            this.uaTableBody.querySelectorAll('.ua-child-row').forEach((tr) => {
                tr.addEventListener('click', () => {
                    const uaId = Number(tr.dataset.uaId);
                    if (!isNaN(uaId)) {
                        this.callbacks.onToggleUaId(uaId);
                    }
                });
            });
        }
        else {
            this.uaTableBody.innerHTML = rows
                .map((row) => {
                const barW = Math.max(1, Math.round((row.count / maxCount) * 100));
                const catClass = `ua-cat-${row.category || 'bot_script'}`;
                return `
            <tr class="facet-row ${row.isSelected ? 'selected' : ''}" data-ua-id="${row.key}">
              <td class="col-label" title="${escapeHtml(row.label)}">
                <div class="label-with-bar">
                  <div class="pct-bar ${catClass}-bar" style="width:${barW}%"></div>
                  <div class="label-content">
                    <span class="row-subbadge">${escapeHtml(row.sublabel || '')}</span>
                    <span class="primary-label mono-sm">${escapeHtml(row.label)}</span>
                  </div>
                </div>
              </td>
              <td class="col-num">${row.count.toLocaleString()}</td>
              <td class="col-pct">${row.percent.toFixed(1)}%</td>
              <td class="col-bytes">${(0, charts_1.formatBytesCompact)(row.bytes)}</td>
            </tr>
          `;
            })
                .join('');
            this.uaTableBody.querySelectorAll('.facet-row').forEach((tr) => {
                tr.addEventListener('click', () => {
                    const uaId = Number(tr.dataset.uaId);
                    if (!isNaN(uaId)) {
                        this.callbacks.onToggleUaId(uaId);
                    }
                });
            });
        }
    }
    renderRefererTable(rows, tags = []) {
        if (!rows || rows.length === 0) {
            this.refererTableBody.innerHTML = `<tr><td colspan="4" class="empty-cell">No matching Referers</td></tr>`;
            return;
        }
        let maxCount = 1;
        for (const r of rows) {
            if (r.count > maxCount)
                maxCount = r.count;
        }
        const htmlParts = [];
        for (const row of rows) {
            const barW = Math.max(1, Math.round((row.count / maxCount) * 100));
            const keyStr = String(row.key);
            const matches = tags.length > 0 ? (0, tags_1.getMatchingTagsForReferer)(keyStr, tags) : [];
            const badgesHtml = matches.length > 0
                ? `<span class="ref-row-tag-badges">${matches
                    .map((m) => {
                    const tooltip = m.isDirect
                        ? `Tagged: ${m.tagName}`
                        : `Inherited from ${m.matchedViaKey}: ${m.tagName}`;
                    const prefix = m.isDirect ? '' : '<span class="inherited-arrow">↳</span>';
                    return `<span class="ref-tag-badge ${m.isDirect ? 'direct' : 'inherited'}" style="--tag-color: ${escapeHtml(m.color)}" title="${escapeHtml(tooltip)}"><span class="tag-dot"></span>${prefix}${escapeHtml(m.tagName)}</span>`;
                })
                    .join('')}</span>`
                : '';
            htmlParts.push(`
        <tr class="facet-row referer-main-row ${row.isSelected ? 'selected' : ''}" data-ref-key="${escapeHtml(keyStr)}">
          <td class="col-label" title="${escapeHtml(row.label)}">
            <div class="label-with-bar">
              <div class="pct-bar ref-pct-bar" style="width:${barW}%"></div>
              <div class="label-content">
                <span class="primary-label">${escapeHtml(row.label)}</span>
                ${badgesHtml}
              </div>
            </div>
          </td>
          <td class="col-num">${row.count.toLocaleString()}</td>
          <td class="col-pct">${row.percent.toFixed(1)}%</td>
          <td class="col-bytes">${(0, charts_1.formatBytesCompact)(row.bytes)}</td>
        </tr>
      `);
            // When a referer row is selected (filtered), render the quick one-click tag bar directly beneath it
            if (row.isSelected) {
                const matchByTagId = new Map(matches.map((m) => [m.tagId, m]));
                const tagPillsHtml = tags.length > 0
                    ? tags
                        .map((tag) => {
                        const m = matchByTagId.get(tag.id);
                        const isDirect = Boolean(m && m.isDirect);
                        const isInherited = Boolean(m && !m.isDirect);
                        const stateClass = isDirect ? 'assigned' : isInherited ? 'inherited' : 'unassigned';
                        const icon = isDirect ? '✓' : isInherited ? '↳' : '+';
                        const viaText = isInherited && m
                            ? ` <span class="quick-tag-via">via ${escapeHtml(m.matchedViaKey)}</span>`
                            : '';
                        const titleText = isDirect
                            ? `Click to remove "${tag.name}" from ${keyStr}`
                            : isInherited && m
                                ? `Inherited via ${m.matchedViaKey}. Click to assign "${tag.name}" directly to ${keyStr}`
                                : `Click to add "${tag.name}" to ${keyStr}`;
                        return `<button type="button" class="quick-tag-pill ${stateClass}" data-tag-id="${escapeHtml(tag.id)}" data-ref-key="${escapeHtml(keyStr)}" style="--tag-color: ${escapeHtml(tag.color)}" title="${escapeHtml(titleText)}">
                    <span class="quick-tag-icon">${icon}</span>
                    <span class="quick-tag-name">${escapeHtml(tag.name)}</span>${viaText}
                  </button>`;
                    })
                        .join('')
                    : `<span class="quick-tag-empty">No tags created yet —</span>`;
                htmlParts.push(`
          <tr class="referer-quick-tag-row" data-parent-ref="${escapeHtml(keyStr)}">
            <td colspan="4" class="quick-tag-cell">
              <div class="quick-tag-bar">
                <span class="quick-tag-label">🏷 Apply Tag:</span>
                <div class="quick-tag-pills-wrap">
                  ${tagPillsHtml}
                  <button type="button" class="quick-new-tag-trigger" data-ref-key="${escapeHtml(keyStr)}" title="Create a new tag and apply it to this referer">+ New Tag</button>
                  <span class="quick-new-tag-inline hidden" data-ref-key="${escapeHtml(keyStr)}">
                    <input type="text" class="quick-new-tag-input" placeholder="Tag name..." maxlength="32" />
                    <button type="button" class="quick-new-tag-save" data-ref-key="${escapeHtml(keyStr)}">Add</button>
                  </span>
                  <button type="button" class="quick-manage-tags-link" title="Open Tags Manager & CSV Export">Manage / CSV…</button>
                </div>
              </div>
            </td>
          </tr>
        `);
            }
        }
        this.refererTableBody.innerHTML = htmlParts.join('');
        this.refererTableBody.querySelectorAll('.referer-main-row').forEach((tr) => {
            tr.addEventListener('click', () => {
                const key = tr.dataset.refKey;
                if (key !== undefined) {
                    this.callbacks.onToggleRefererKey(key);
                }
            });
        });
        // Prevent clicks inside the quick-tag sub-row from bubbling or toggling the referer selection
        this.refererTableBody.querySelectorAll('.referer-quick-tag-row').forEach((tr) => {
            tr.addEventListener('click', (ev) => {
                ev.stopPropagation();
            });
        });
        // One-click tag toggle pills
        this.refererTableBody.querySelectorAll('.quick-tag-pill').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const el = btn;
                const tagId = el.dataset.tagId;
                const refKey = el.dataset.refKey;
                if (tagId && refKey !== undefined && this.callbacks.onToggleRefererTag) {
                    this.callbacks.onToggleRefererTag(tagId, refKey);
                }
            });
        });
        // Inline "+ New Tag" trigger
        this.refererTableBody.querySelectorAll('.quick-new-tag-trigger').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const wrap = btn.parentElement;
                if (!wrap)
                    return;
                const inlineBox = wrap.querySelector('.quick-new-tag-inline');
                const input = wrap.querySelector('.quick-new-tag-input');
                if (inlineBox && input) {
                    btn.classList.add('hidden');
                    inlineBox.classList.remove('hidden');
                    input.focus();
                }
            });
        });
        // Inline new tag save button & Enter key
        this.refererTableBody.querySelectorAll('.quick-new-tag-save').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const el = btn;
                const refKey = el.dataset.refKey;
                const inlineBox = el.closest('.quick-new-tag-inline');
                const input = inlineBox?.querySelector('.quick-new-tag-input');
                const name = input?.value.trim() || '';
                if (name && refKey !== undefined && this.callbacks.onCreateAndAssignRefererTag) {
                    this.callbacks.onCreateAndAssignRefererTag(name, refKey);
                }
            });
        });
        this.refererTableBody.querySelectorAll('.quick-new-tag-input').forEach((inp) => {
            inp.addEventListener('keydown', (ev) => {
                const ke = ev;
                ke.stopPropagation();
                if (ke.key === 'Enter') {
                    ke.preventDefault();
                    const inlineBox = inp.closest('.quick-new-tag-inline');
                    const refKey = inlineBox?.dataset.refKey;
                    const name = inp.value.trim();
                    if (name && refKey !== undefined && this.callbacks.onCreateAndAssignRefererTag) {
                        this.callbacks.onCreateAndAssignRefererTag(name, refKey);
                    }
                }
                else if (ke.key === 'Escape') {
                    const inlineBox = inp.closest('.quick-new-tag-inline');
                    const wrap = inlineBox?.parentElement;
                    const trigger = wrap?.querySelector('.quick-new-tag-trigger');
                    inlineBox?.classList.add('hidden');
                    trigger?.classList.remove('hidden');
                }
            });
        });
        // Manage / CSV link inside the quick-tag bar
        this.refererTableBody.querySelectorAll('.quick-manage-tags-link').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                if (this.callbacks.onOpenTagsModal) {
                    this.callbacks.onOpenTagsModal();
                }
            });
        });
    }
}
exports.FacetTablesRenderer = FacetTablesRenderer;
function escapeHtml(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

  };
  __modules["app"] = function(exports, require, module) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.LogViewerApp = void 0;
const charts_1 = require("./charts");
const tables_1 = require("./tables");
const tags_1 = require("./tags");
const urlState_1 = require("./urlState");
const UA_CATEGORY_LABELS = {
    browser: 'Typical Browser',
    gis: 'GIS Client',
    monitoring: 'Monitoring / Health Check',
    bot_script: 'Bots / Scripts',
};
class LogViewerApp {
    constructor() {
        this.hours = [];
        this.servicesById = new Map();
        this.tagStore = new tags_1.RefererTagStore();
        this.filter = {
            startHourIdx: 0,
            endHourIdx: 0,
            excludeHealthChecks: false,
            uriMode: 'service',
            uaMode: 'category',
            refererDepth: 3,
            selectedServiceIds: [],
            selectedUriIds: [],
            selectedUaCategories: [],
            selectedUaIds: [],
            selectedRefererKeys: [],
            selectedStatuses: [],
            selectedTagIds: [],
            tagFilterKeys: [],
            taggedRefererKeys: [],
            displayTimeZone: 'UTC',
        };
        this.tzMode = 'utc';
        this.customTimeZone = (0, urlState_1.getBrowserTimeZone)() !== 'UTC' ? (0, urlState_1.getBrowserTimeZone)() : 'America/Los_Angeles';
        this.uriSearch = '';
        this.uaSearch = '';
        this.refererSearch = '';
        this.timeSeriesMetric = 'count';
        this.lastQueryResult = null;
        this.lastRawLogsData = null;
        this.requestCounter = 0;
        this.isApplyingHashState = false;
        this.activeTab = 'facets';
        this.rawOffset = 0;
        this.rawLimit = 100;
        this.rawSearch = '';
        this.modalActiveTagId = null; // null = "All Tags"
        this.newTagSelectedColor = tags_1.TAG_COLOR_PALETTE[0];
        this.modalIncludeSubdomains = true;
        this.worker = this.createWorkerInstance();
        this.initComponents();
        this.bindEvents();
        this.setupWorkerListeners();
        if (window.location.protocol === 'file:') {
            this.promptForLocalDataFiles();
        }
        else {
            this.setLoadingStatus('Loading 105-day binary cube & dictionaries into Web Worker...');
            this.worker.postMessage({ type: 'INIT' });
        }
    }
    createWorkerInstance() {
        const inlineSrc = window.__INLINE_WORKER_SOURCE__;
        if (window.location.protocol === 'file:' && inlineSrc) {
            const blob = new Blob([inlineSrc], { type: 'application/javascript' });
            return new Worker(URL.createObjectURL(blob));
        }
        try {
            return new Worker('./js/worker.js');
        }
        catch {
            if (inlineSrc) {
                const blob = new Blob([inlineSrc], { type: 'application/javascript' });
                return new Worker(URL.createObjectURL(blob));
            }
            return new Worker('/js/worker.js');
        }
    }
    promptForLocalDataFiles() {
        const el = document.getElementById('status-indicator');
        if (!el)
            return;
        el.style.color = '#fbbf24';
        el.innerHTML = `
      Standalone Browser Mode (<code>file://</code>):
      <label class="pill-btn active" style="margin-left: 8px; cursor: pointer; display: inline-block;">
        Select <code>dictionaries.json</code> &amp; <code>cube.bin</code> from <code>data/</code>
        <input type="file" id="local-data-picker" multiple accept=".json,.bin" style="display: none;" />
      </label>
    `;
        const picker = document.getElementById('local-data-picker');
        picker?.addEventListener('change', async () => {
            const files = Array.from(picker.files || []);
            const dictFile = files.find((f) => f.name.endsWith('dictionaries.json') || f.name.endsWith('.json'));
            const cubeFile = files.find((f) => f.name.endsWith('cube.bin') || f.name.endsWith('.bin'));
            if (!dictFile || !cubeFile) {
                alert('Please select both data/dictionaries.json and data/cube.bin together.');
                return;
            }
            this.setLoadingStatus('Reading local dictionaries.json & cube.bin into Web Worker...');
            try {
                const [dictText, cubeBuffer] = await Promise.all([
                    dictFile.text(),
                    cubeFile.arrayBuffer(),
                ]);
                const dicts = JSON.parse(dictText);
                this.worker.postMessage({ type: 'INIT_FROM_BUFFERS', dicts, cubeBuffer }, [cubeBuffer]);
            }
            catch (err) {
                this.setLoadingStatus(`Error reading selected files: ${String(err)}`, true);
            }
        });
    }
    initComponents() {
        this.charts = new charts_1.DashboardCharts({
            timeSeriesContainer: document.getElementById('chart-timeseries'),
            hodContainer: document.getElementById('chart-hod'),
            dowContainer: document.getElementById('chart-dow'),
            statusContainer: document.getElementById('chart-status'),
            onTimeRangeSelect: (startIdx, endIdx) => {
                this.filter.startHourIdx = Math.max(0, startIdx);
                this.filter.endHourIdx = Math.min(this.hours.length - 1, endIdx);
                this.syncDateInputsFromFilter();
                this.triggerQuery();
            },
            onStatusSelect: (statusCode) => {
                this.toggleArrayItem(this.filter.selectedStatuses, statusCode);
                this.syncStatusButtons();
                this.triggerQuery();
            },
        });
        this.tables = new tables_1.FacetTablesRenderer({
            uriTableBody: document.getElementById('uri-table-body'),
            uaTableBody: document.getElementById('ua-table-body'),
            refererTableBody: document.getElementById('referer-table-body'),
            callbacks: {
                onToggleServiceId: (id) => {
                    this.toggleArrayItem(this.filter.selectedServiceIds, id);
                    this.triggerQuery();
                },
                onToggleUriId: (id) => {
                    this.toggleArrayItem(this.filter.selectedUriIds, id);
                    this.triggerQuery();
                },
                onToggleUaCategory: (cat) => {
                    this.toggleArrayItem(this.filter.selectedUaCategories, cat);
                    this.triggerQuery();
                },
                onToggleUaId: (id) => {
                    this.toggleArrayItem(this.filter.selectedUaIds, id);
                    this.triggerQuery();
                },
                onToggleRefererKey: (key) => {
                    this.toggleArrayItem(this.filter.selectedRefererKeys, key);
                    this.triggerQuery();
                },
                onToggleRefererTag: (tagId, refKey) => {
                    this.tagStore.toggleRefererOnTag(tagId, refKey, this.filter.refererDepth);
                    this.refreshTagStateAndUI();
                },
                onCreateAndAssignRefererTag: (tagName, refKey) => {
                    const created = this.tagStore.createTag(tagName);
                    this.tagStore.addRefererToTag(created.id, refKey, this.filter.refererDepth);
                    this.refreshTagStateAndUI();
                },
                onOpenTagsModal: () => {
                    this.openTagsModal();
                },
            },
        });
        this.initTimeZoneControls();
        this.renderTagFilterBar();
    }
    initTimeZoneControls() {
        const localBtn = document.getElementById('btn-tz-local');
        const browserTz = (0, urlState_1.getBrowserTimeZone)();
        if (localBtn) {
            const shortAbbrev = (0, urlState_1.getTimeZoneShortName)(browserTz);
            localBtn.textContent = shortAbbrev ? `Browser (${shortAbbrev})` : 'Browser';
            localBtn.title = `Display times in your browser timezone (${browserTz})`;
        }
        const customSelect = document.getElementById('select-custom-tz');
        if (customSelect) {
            const zones = (0, urlState_1.getSupportedTimeZones)();
            customSelect.innerHTML = zones
                .map((tz) => `<option value="${(0, tables_1.escapeHtml)(tz)}" ${tz === this.customTimeZone ? 'selected' : ''}>${(0, tables_1.escapeHtml)(tz)}</option>`)
                .join('');
        }
        this.syncTimeZoneControlsAndLabels();
    }
    getEffectiveTimeZone() {
        return (0, urlState_1.resolveEffectiveTimeZone)(this.tzMode, this.customTimeZone);
    }
    syncTimeZoneControlsAndLabels() {
        const effectiveTz = this.getEffectiveTimeZone();
        this.filter.displayTimeZone = effectiveTz;
        document.querySelectorAll('[data-tz-mode]').forEach((btn) => {
            const mode = btn.dataset.tzMode;
            btn.classList.toggle('active', mode === this.tzMode);
        });
        const customSelect = document.getElementById('select-custom-tz');
        if (customSelect) {
            customSelect.classList.toggle('hidden', this.tzMode !== 'custom');
            if (this.customTimeZone && customSelect.value !== this.customTimeZone) {
                if (!Array.from(customSelect.options).some((opt) => opt.value === this.customTimeZone)) {
                    const opt = document.createElement('option');
                    opt.value = this.customTimeZone;
                    opt.textContent = this.customTimeZone;
                    customSelect.prepend(opt);
                }
                customSelect.value = this.customTimeZone;
            }
        }
        const refIso = this.hours[this.filter.startHourIdx] || this.hours[0];
        const displayLabel = (0, urlState_1.formatTimeZoneDisplayLabel)(effectiveTz, refIso);
        const shortLabel = (0, urlState_1.getTimeZoneShortName)(effectiveTz, refIso);
        const windowTzEl = document.getElementById('time-window-tz-label');
        if (windowTzEl)
            windowTzEl.textContent = displayLabel;
        const hodTzEl = document.getElementById('chart-hod-tz-label');
        if (hodTzEl)
            hodTzEl.textContent = shortLabel;
        const rawTzEl = document.getElementById('raw-log-tz-label');
        if (rawTzEl)
            rawTzEl.textContent = shortLabel;
    }
    setupWorkerListeners() {
        this.worker.onmessage = (ev) => {
            const msg = ev.data;
            if (!msg)
                return;
            if (msg.type === 'INIT_READY') {
                this.hours = msg.hours || [];
                const services = msg.services || [];
                for (const s of services) {
                    this.servicesById.set(s.id, s.label);
                }
                const stats = msg.stats;
                this.filter.startHourIdx = 0;
                this.filter.endHourIdx = Math.max(0, this.hours.length - 1);
                // Apply initial URL hash anchor if present
                this.applyStateFromLocationHash();
                this.syncUiControlsFromState();
                this.setLoadingStatus(`Ready • ${stats.totalFiles} daily logs (${stats.totalRequests.toLocaleString()} requests)`);
                this.triggerQuery();
            }
            else if (msg.type === 'QUERY_RESULT') {
                if (msg.requestId !== this.requestCounter)
                    return;
                const result = msg.result;
                this.lastQueryResult = result;
                this.renderQueryResult(result);
                if (this.activeTab === 'raw') {
                    this.rawOffset = 0;
                    this.loadRawLogs();
                }
            }
            else if (msg.type === 'NEED_LOCAL_FILES') {
                this.promptForLocalDataFiles();
            }
            else if (msg.type === 'ERROR') {
                this.setLoadingStatus(`Error: ${msg.error}`, true);
            }
        };
    }
    bindEvents() {
        // Date / Time inputs (interpreted in the active display timezone)
        const startInput = document.getElementById('filter-start-dt');
        const endInput = document.getElementById('filter-end-dt');
        const applyDateInputs = () => {
            if (!this.hours.length)
                return;
            const tz = this.getEffectiveTimeZone();
            const startVal = startInput.value
                ? (0, urlState_1.dateTimeLocalInputToUtcIsoHour)(startInput.value, tz)
                : '';
            const endVal = endInput.value
                ? (0, urlState_1.dateTimeLocalInputToUtcIsoHour)(endInput.value, tz)
                : '';
            if (startVal) {
                const idx = this.findNearestHourIdx(startVal, false);
                this.filter.startHourIdx = idx;
            }
            if (endVal) {
                const idx = this.findNearestHourIdx(endVal, true);
                this.filter.endHourIdx = Math.max(this.filter.startHourIdx, idx);
            }
            this.syncDateInputsFromFilter();
            this.triggerQuery();
        };
        startInput?.addEventListener('change', applyDateInputs);
        endInput?.addEventListener('change', applyDateInputs);
        // Display Timezone mode buttons (UTC / Browser / Custom)
        document.querySelectorAll('[data-tz-mode]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const mode = btn.dataset.tzMode;
                if (!mode || this.tzMode === mode)
                    return;
                this.tzMode = mode;
                this.syncTimeZoneControlsAndLabels();
                this.syncDateInputsFromFilter();
                if (this.lastRawLogsData && this.activeTab === 'raw') {
                    this.renderRawLogsTable(this.lastRawLogsData);
                }
                this.triggerQuery();
            });
        });
        const customSelect = document.getElementById('select-custom-tz');
        customSelect?.addEventListener('change', () => {
            if (!customSelect.value)
                return;
            this.customTimeZone = customSelect.value;
            this.tzMode = 'custom';
            this.syncTimeZoneControlsAndLabels();
            this.syncDateInputsFromFilter();
            if (this.lastRawLogsData && this.activeTab === 'raw') {
                this.renderRawLogsTable(this.lastRawLogsData);
            }
            this.triggerQuery();
        });
        // Shareable link button
        document.getElementById('btn-share-view')?.addEventListener('click', () => {
            this.copyShareLinkToClipboard();
        });
        // Listen to manual URL hash navigation (e.g. Back/Forward or pasting a #... link)
        window.addEventListener('hashchange', () => {
            if (this.isApplyingHashState || !this.hours.length)
                return;
            if (this.applyStateFromLocationHash()) {
                this.syncUiControlsFromState();
                this.triggerQuery();
            }
        });
        // Quick time presets
        document.querySelectorAll('[data-range-preset]').forEach((btn) => {
            btn.addEventListener('click', () => {
                if (!this.hours.length)
                    return;
                const preset = btn.dataset.rangePreset;
                const maxIdx = this.hours.length - 1;
                if (preset === 'all') {
                    this.filter.startHourIdx = 0;
                    this.filter.endHourIdx = maxIdx;
                }
                else if (preset === '7d') {
                    this.filter.endHourIdx = maxIdx;
                    this.filter.startHourIdx = Math.max(0, maxIdx - 7 * 24 + 1);
                }
                else if (preset === '30d') {
                    this.filter.endHourIdx = maxIdx;
                    this.filter.startHourIdx = Math.max(0, maxIdx - 30 * 24 + 1);
                }
                else if (preset === 'sep') {
                    this.setMonthRange('2026-09');
                }
                else if (preset === 'oct') {
                    this.setMonthRange('2026-10');
                }
                else if (preset === 'nov') {
                    this.setMonthRange('2026-11');
                }
                else if (preset === 'dec') {
                    this.setMonthRange('2026-12');
                }
                this.syncDateInputsFromFilter();
                this.triggerQuery();
            });
        });
        // Exclude Health Checks toggle
        const healthCheckToggle = document.getElementById('toggle-exclude-health');
        healthCheckToggle?.addEventListener('change', () => {
            this.filter.excludeHealthChecks = healthCheckToggle.checked;
            this.triggerQuery();
        });
        // HTTP Status class buttons
        document.querySelectorAll('[data-status-class]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const val = btn.dataset.statusClass;
                if (val === 'all') {
                    this.filter.selectedStatuses = [];
                }
                else {
                    const code = Number(val);
                    this.toggleArrayItem(this.filter.selectedStatuses, code);
                }
                this.syncStatusButtons();
                this.triggerQuery();
            });
        });
        // Reset all filters button
        document.getElementById('btn-reset-filters')?.addEventListener('click', () => {
            this.filter = {
                startHourIdx: 0,
                endHourIdx: Math.max(0, this.hours.length - 1),
                excludeHealthChecks: false,
                uriMode: this.filter.uriMode,
                uaMode: this.filter.uaMode,
                refererDepth: this.filter.refererDepth,
                selectedServiceIds: [],
                selectedUriIds: [],
                selectedUaCategories: [],
                selectedUaIds: [],
                selectedRefererKeys: [],
                selectedStatuses: [],
                selectedTagIds: [],
                tagFilterKeys: [],
                taggedRefererKeys: this.tagStore.getAllTaggedKeys(),
                displayTimeZone: this.getEffectiveTimeZone(),
            };
            this.uriSearch = '';
            this.uaSearch = '';
            this.refererSearch = '';
            this.rawSearch = '';
            this.syncUiControlsFromState();
            this.renderTagFilterBar();
            this.triggerQuery();
        });
        // Open Referer Tags Modal button
        document.getElementById('btn-open-tags-modal')?.addEventListener('click', () => {
            this.openTagsModal();
        });
        // Time-series metric toggle
        document.querySelectorAll('[data-ts-metric]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const m = btn.dataset.tsMetric;
                if (!m)
                    return;
                this.timeSeriesMetric = m;
                document.querySelectorAll('[data-ts-metric]').forEach((b) => b.classList.remove('active'));
                btn.classList.add('active');
                this.syncUrlHash();
                if (this.lastQueryResult) {
                    this.charts.renderTimeSeries(this.lastQueryResult.timeSeries, this.lastQueryResult.timeGranularity, this.timeSeriesMetric);
                }
            });
        });
        // URI Combine Mode toggle
        document.querySelectorAll('[data-uri-mode]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const mode = btn.dataset.uriMode;
                if (!mode || this.filter.uriMode === mode)
                    return;
                this.filter.uriMode = mode;
                document.querySelectorAll('[data-uri-mode]').forEach((b) => b.classList.remove('active'));
                btn.classList.add('active');
                this.triggerQuery();
            });
        });
        // User-Agent Combine Mode toggle
        document.querySelectorAll('[data-ua-mode]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const mode = btn.dataset.uaMode;
                if (!mode || this.filter.uaMode === mode)
                    return;
                this.filter.uaMode = mode;
                document.querySelectorAll('[data-ua-mode]').forEach((b) => b.classList.remove('active'));
                btn.classList.add('active');
                this.triggerQuery();
            });
        });
        // Referer Depth buttons
        document.querySelectorAll('[data-ref-depth]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const depth = Number(btn.dataset.refDepth);
                if (isNaN(depth) || this.filter.refererDepth === depth)
                    return;
                // Clear previous depth-specific referer selections when changing rollup depth so user isn't stuck on a key from another depth
                this.filter.selectedRefererKeys = [];
                this.filter.refererDepth = depth;
                document.querySelectorAll('[data-ref-depth]').forEach((b) => b.classList.remove('active'));
                btn.classList.add('active');
                this.triggerQuery();
            });
        });
        // Facet search inputs
        const bindSearchInput = (id, setter) => {
            const el = document.getElementById(id);
            let timer;
            el?.addEventListener('input', () => {
                window.clearTimeout(timer);
                timer = window.setTimeout(() => {
                    setter(el.value);
                    this.triggerQuery();
                }, 120);
            });
        };
        bindSearchInput('search-uri', (v) => (this.uriSearch = v));
        bindSearchInput('search-ua', (v) => (this.uaSearch = v));
        bindSearchInput('search-referer', (v) => (this.refererSearch = v));
        // Main tab switch (Facet Explorer vs Raw Logs Inspector)
        document.querySelectorAll('[data-main-tab]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const tab = btn.dataset.mainTab;
                if (!tab)
                    return;
                this.activeTab = tab;
                this.syncMainTabDisplay();
                this.syncUrlHash();
                if (tab === 'raw') {
                    this.rawOffset = 0;
                    this.loadRawLogs();
                }
            });
        });
        // Raw logs controls
        document.getElementById('btn-raw-refresh')?.addEventListener('click', () => {
            this.rawOffset = 0;
            this.syncUrlHash();
            this.loadRawLogs();
        });
        document.getElementById('btn-raw-prev')?.addEventListener('click', () => {
            if (this.rawOffset >= this.rawLimit) {
                this.rawOffset -= this.rawLimit;
                this.loadRawLogs();
            }
        });
        document.getElementById('btn-raw-next')?.addEventListener('click', () => {
            this.rawOffset += this.rawLimit;
            this.loadRawLogs();
        });
        const rawSearchEl = document.getElementById('input-raw-search');
        rawSearchEl?.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') {
                this.rawSearch = rawSearchEl.value;
                this.rawOffset = 0;
                this.syncUrlHash();
                this.loadRawLogs();
            }
        });
        // Tags Manager & CSV Export Modal events
        document.getElementById('btn-close-tags-modal')?.addEventListener('click', () => {
            this.closeTagsModal();
        });
        const modalBackdrop = document.getElementById('tags-modal-backdrop');
        modalBackdrop?.addEventListener('click', (ev) => {
            if (ev.target === modalBackdrop) {
                this.closeTagsModal();
            }
        });
        window.addEventListener('keydown', (ev) => {
            if (ev.key === 'Escape' && modalBackdrop && !modalBackdrop.classList.contains('hidden')) {
                this.closeTagsModal();
            }
        });
        const handleCreateTagFromModal = () => {
            const nameInput = document.getElementById('input-new-tag-name');
            const name = nameInput?.value.trim() || '';
            if (!name)
                return;
            const created = this.tagStore.createTag(name, this.newTagSelectedColor);
            if (nameInput)
                nameInput.value = '';
            this.modalActiveTagId = created.id;
            this.newTagSelectedColor = this.tagStore.getNextSuggestedColor();
            this.refreshTagStateAndUI();
        };
        document.getElementById('btn-create-tag')?.addEventListener('click', handleCreateTagFromModal);
        document.getElementById('input-new-tag-name')?.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') {
                ev.preventDefault();
                handleCreateTagFromModal();
            }
        });
        const includeSubToggle = document.getElementById('toggle-modal-include-subdomains');
        includeSubToggle?.addEventListener('change', () => {
            this.modalIncludeSubdomains = includeSubToggle.checked;
            this.renderTagsModal();
        });
        document.getElementById('btn-export-current-tag-csv')?.addEventListener('click', () => {
            this.downloadTagsCsv(this.modalActiveTagId);
        });
        document.getElementById('btn-export-all-tags-csv')?.addEventListener('click', () => {
            this.downloadTagsCsv(null);
        });
    }
    setMonthRange(yearMonth) {
        let first = -1;
        let last = -1;
        for (let i = 0; i < this.hours.length; i++) {
            if (this.hours[i].startsWith(yearMonth)) {
                if (first === -1)
                    first = i;
                last = i;
            }
        }
        if (first !== -1 && last !== -1) {
            this.filter.startHourIdx = first;
            this.filter.endHourIdx = last;
        }
    }
    findNearestHourIdx(isoHour, preferEnd) {
        for (let i = 0; i < this.hours.length; i++) {
            if (this.hours[i] >= isoHour)
                return i;
        }
        return preferEnd ? this.hours.length - 1 : 0;
    }
    syncDateInputsFromFilter() {
        if (!this.hours.length)
            return;
        const tz = this.getEffectiveTimeZone();
        const startIso = this.hours[this.filter.startHourIdx] || this.hours[0];
        const endIso = this.hours[this.filter.endHourIdx] || this.hours[this.hours.length - 1];
        const startInput = document.getElementById('filter-start-dt');
        const endInput = document.getElementById('filter-end-dt');
        if (startInput && startIso) {
            startInput.value = (0, urlState_1.utcIsoToDateTimeLocalInput)(startIso, tz);
        }
        if (endInput && endIso) {
            endInput.value = (0, urlState_1.utcIsoToDateTimeLocalInput)(endIso, tz);
        }
        this.syncTimeZoneControlsAndLabels();
    }
    syncMainTabDisplay() {
        document.querySelectorAll('[data-main-tab]').forEach((b) => {
            const t = b.dataset.mainTab;
            b.classList.toggle('active', t === this.activeTab);
        });
        const facetsPanel = document.getElementById('panel-facets');
        const rawPanel = document.getElementById('panel-raw');
        if (facetsPanel && rawPanel) {
            if (this.activeTab === 'facets') {
                facetsPanel.style.display = 'grid';
                rawPanel.style.display = 'none';
            }
            else {
                facetsPanel.style.display = 'none';
                rawPanel.style.display = 'block';
            }
        }
    }
    syncUiControlsFromState() {
        this.syncTimeZoneControlsAndLabels();
        this.syncDateInputsFromFilter();
        this.syncStatusButtons();
        this.syncMainTabDisplay();
        const healthCheckToggle = document.getElementById('toggle-exclude-health');
        if (healthCheckToggle) {
            healthCheckToggle.checked = Boolean(this.filter.excludeHealthChecks);
        }
        document.querySelectorAll('[data-uri-mode]').forEach((btn) => {
            const mode = btn.dataset.uriMode;
            btn.classList.toggle('active', mode === this.filter.uriMode);
        });
        document.querySelectorAll('[data-ua-mode]').forEach((btn) => {
            const mode = btn.dataset.uaMode;
            btn.classList.toggle('active', mode === this.filter.uaMode);
        });
        document.querySelectorAll('[data-ref-depth]').forEach((btn) => {
            const depth = Number(btn.dataset.refDepth);
            btn.classList.toggle('active', depth === this.filter.refererDepth);
        });
        document.querySelectorAll('[data-ts-metric]').forEach((btn) => {
            const m = btn.dataset.tsMetric;
            btn.classList.toggle('active', m === this.timeSeriesMetric);
        });
        const uriInput = document.getElementById('search-uri');
        if (uriInput)
            uriInput.value = this.uriSearch;
        const uaInput = document.getElementById('search-ua');
        if (uaInput)
            uaInput.value = this.uaSearch;
        const refInput = document.getElementById('search-referer');
        if (refInput)
            refInput.value = this.refererSearch;
        const rawInput = document.getElementById('input-raw-search');
        if (rawInput)
            rawInput.value = this.rawSearch;
    }
    getShareableViewState() {
        return {
            filter: this.filter,
            tzMode: this.tzMode,
            customTimeZone: this.customTimeZone,
            uriSearch: this.uriSearch,
            uaSearch: this.uaSearch,
            refererSearch: this.refererSearch,
            rawSearch: this.rawSearch,
            timeSeriesMetric: this.timeSeriesMetric,
            activeTab: this.activeTab,
        };
    }
    applyStateFromLocationHash() {
        const rawHash = window.location.hash || '';
        if (!rawHash || rawHash === '#')
            return false;
        const parsed = (0, urlState_1.parseViewStateFromHash)(rawHash, this.hours, this.getShareableViewState());
        if (!parsed)
            return false;
        this.tzMode = parsed.tzMode;
        this.customTimeZone = parsed.customTimeZone;
        this.uriSearch = parsed.uriSearch;
        this.uaSearch = parsed.uaSearch;
        this.refererSearch = parsed.refererSearch;
        this.rawSearch = parsed.rawSearch;
        this.timeSeriesMetric = parsed.timeSeriesMetric;
        this.activeTab = parsed.activeTab;
        // If a shared link includes tagFilterKeys for a tag ID not present in this browser's localStorage,
        // promote those keys into selectedRefererKeys so the recipient sees the exact same filtered view
        const localTagIds = new Set(this.tagStore.getTags().map((t) => t.id));
        const unresolvedSharedTagFilter = (parsed.filter.selectedTagIds || []).some((id) => !localTagIds.has(id)) &&
            (parsed.filter.tagFilterKeys || []).length > 0;
        if (unresolvedSharedTagFilter && parsed.filter.tagFilterKeys) {
            const mergedRefs = new Set([
                ...parsed.filter.selectedRefererKeys,
                ...parsed.filter.tagFilterKeys,
            ]);
            parsed.filter.selectedRefererKeys = Array.from(mergedRefs);
        }
        this.filter = {
            ...parsed.filter,
            displayTimeZone: this.getEffectiveTimeZone(),
        };
        return true;
    }
    syncUrlHash() {
        if (!this.hours.length)
            return;
        const hashStr = (0, urlState_1.serializeViewStateToHash)(this.getShareableViewState(), this.hours);
        const nextHash = hashStr ? `#${hashStr}` : '';
        if (window.location.hash === nextHash)
            return;
        this.isApplyingHashState = true;
        try {
            const baseUrl = window.location.href.split('#')[0];
            window.history.replaceState(null, '', `${baseUrl}${nextHash}`);
        }
        catch {
            window.location.hash = nextHash;
        }
        finally {
            this.isApplyingHashState = false;
        }
    }
    async copyShareLinkToClipboard() {
        this.syncUrlHash();
        const shareUrl = window.location.href;
        let copied = false;
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            try {
                await navigator.clipboard.writeText(shareUrl);
                copied = true;
            }
            catch {
                copied = false;
            }
        }
        if (!copied) {
            const ta = document.createElement('textarea');
            ta.value = shareUrl;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            try {
                document.execCommand('copy');
            }
            catch {
                // Ignore fallback copy errors
            }
            document.body.removeChild(ta);
        }
        const shareBtn = document.getElementById('btn-share-view');
        if (shareBtn) {
            shareBtn.classList.add('copied');
            shareBtn.textContent = '✓ Link Copied!';
            window.setTimeout(() => {
                shareBtn.classList.remove('copied');
                shareBtn.textContent = '🔗 Share Link';
            }, 2000);
        }
    }
    syncStatusButtons() {
        const sel = new Set(this.filter.selectedStatuses);
        document.querySelectorAll('[data-status-class]').forEach((btn) => {
            const val = btn.dataset.statusClass;
            if (val === 'all') {
                btn.classList.toggle('active', sel.size === 0);
            }
            else {
                btn.classList.toggle('active', sel.has(Number(val)));
            }
        });
    }
    toggleArrayItem(arr, item) {
        const idx = arr.indexOf(item);
        if (idx === -1) {
            arr.push(item);
        }
        else {
            arr.splice(idx, 1);
        }
    }
    syncTagFilterState() {
        const validTagIds = new Set(this.tagStore.getTags().map((t) => t.id));
        this.filter.selectedTagIds = (this.filter.selectedTagIds || []).filter((id) => validTagIds.has(id));
        this.filter.tagFilterKeys = this.tagStore.getKeysForTagIds(this.filter.selectedTagIds);
        this.filter.taggedRefererKeys = this.tagStore.getAllTaggedKeys();
    }
    refreshTagStateAndUI() {
        this.syncTagFilterState();
        this.renderTagFilterBar();
        this.renderTagsModal();
        this.triggerQuery();
    }
    renderTagFilterBar() {
        const tags = this.tagStore.getTags();
        const countPill = document.getElementById('tags-count-pill');
        if (countPill) {
            countPill.textContent = String(tags.length);
        }
        const bar = document.getElementById('referer-tag-filter-bar');
        if (!bar)
            return;
        if (tags.length === 0) {
            bar.classList.add('hidden');
            bar.innerHTML = '';
            return;
        }
        bar.classList.remove('hidden');
        const selectedSet = new Set(this.filter.selectedTagIds || []);
        bar.innerHTML = `
      <span class="tag-filter-bar-label">Filter by Tag:</span>
      ${tags
            .map((tag) => {
            const isActive = selectedSet.has(tag.id);
            return `<button type="button" class="tag-filter-pill ${isActive ? 'active' : ''}" data-filter-tag-id="${(0, tables_1.escapeHtml)(tag.id)}" style="--tag-color: ${(0, tables_1.escapeHtml)(tag.color)}" title="Click to filter entire dashboard to referers in tag &quot;${(0, tables_1.escapeHtml)(tag.name)}&quot; (${tag.items.length} referer${tag.items.length === 1 ? '' : 's'})">
            <span class="tag-dot"></span>
            <span>${(0, tables_1.escapeHtml)(tag.name)}</span>
            <span class="tag-pill-count">(${tag.items.length})</span>
          </button>`;
        })
            .join('')}
    `;
        bar.querySelectorAll('.tag-filter-pill').forEach((btn) => {
            btn.addEventListener('click', () => {
                const tagId = btn.dataset.filterTagId;
                if (!tagId)
                    return;
                if (!this.filter.selectedTagIds) {
                    this.filter.selectedTagIds = [];
                }
                this.toggleArrayItem(this.filter.selectedTagIds, tagId);
                this.refreshTagStateAndUI();
            });
        });
    }
    openTagsModal() {
        const modal = document.getElementById('tags-modal-backdrop');
        if (modal) {
            modal.classList.remove('hidden');
            this.newTagSelectedColor = this.tagStore.getNextSuggestedColor();
            this.renderTagsModal();
        }
    }
    closeTagsModal() {
        const modal = document.getElementById('tags-modal-backdrop');
        if (modal) {
            modal.classList.add('hidden');
        }
    }
    renderTagsModal() {
        const modal = document.getElementById('tags-modal-backdrop');
        if (!modal || modal.classList.contains('hidden'))
            return;
        const tags = this.tagStore.getTags();
        if (this.modalActiveTagId && !tags.some((t) => t.id === this.modalActiveTagId)) {
            this.modalActiveTagId = null;
        }
        // 1. Render New Tag Color Swatches
        const swatchContainer = document.getElementById('new-tag-color-swatches');
        if (swatchContainer) {
            swatchContainer.innerHTML = tags_1.TAG_COLOR_PALETTE.map((color) => `<button type="button" class="color-swatch-btn ${this.newTagSelectedColor.toLowerCase() === color.toLowerCase() ? 'active' : ''}" data-new-swatch="${(0, tables_1.escapeHtml)(color)}" style="background: ${(0, tables_1.escapeHtml)(color)}" title="Color ${(0, tables_1.escapeHtml)(color)}"></button>`).join('');
            swatchContainer.querySelectorAll('.color-swatch-btn').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const color = btn.dataset.newSwatch;
                    if (color) {
                        this.newTagSelectedColor = color;
                        this.renderTagsModal();
                    }
                });
            });
        }
        // 2. Render Tag Tabs
        const tabsContainer = document.getElementById('modal-tag-tabs');
        if (tabsContainer) {
            const totalItems = tags.reduce((acc, t) => acc + t.items.length, 0);
            const allTabHtml = `<button type="button" class="modal-tag-tab ${this.modalActiveTagId === null ? 'active' : ''}" data-modal-tab-id="__all__">All Tags (${totalItems})</button>`;
            const tagTabsHtml = tags
                .map((t) => `<button type="button" class="modal-tag-tab ${this.modalActiveTagId === t.id ? 'active' : ''}" data-modal-tab-id="${(0, tables_1.escapeHtml)(t.id)}" style="--tag-color: ${(0, tables_1.escapeHtml)(t.color)}">
              <span class="tag-dot"></span>
              <span>${(0, tables_1.escapeHtml)(t.name)}</span>
              <span class="tag-pill-count">(${t.items.length})</span>
            </button>`)
                .join('');
            tabsContainer.innerHTML = allTabHtml + tagTabsHtml;
            tabsContainer.querySelectorAll('.modal-tag-tab').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const tabId = btn.dataset.modalTabId;
                    this.modalActiveTagId = tabId === '__all__' || !tabId ? null : tabId;
                    this.renderTagsModal();
                });
            });
        }
        // 3. Render Selected Tag Management Bar
        const selectedBar = document.getElementById('modal-selected-tag-bar');
        const activeTag = this.modalActiveTagId ? this.tagStore.getTagById(this.modalActiveTagId) : undefined;
        if (selectedBar) {
            if (!activeTag) {
                selectedBar.classList.add('hidden');
                selectedBar.innerHTML = '';
            }
            else {
                selectedBar.classList.remove('hidden');
                const isFilteredByTag = (this.filter.selectedTagIds || []).includes(activeTag.id);
                selectedBar.innerHTML = `
          <div class="modal-selected-tag-left">
            <span class="filter-label">Tag Settings:</span>
            <input type="text" id="input-rename-tag" class="facet-search" style="width: 170px;" value="${(0, tables_1.escapeHtml)(activeTag.name)}" maxlength="36" />
            <button type="button" id="btn-save-tag-name" class="pill-btn">Rename</button>
            <div class="color-swatch-group" id="edit-tag-color-swatches">
              ${tags_1.TAG_COLOR_PALETTE.map((color) => `<button type="button" class="color-swatch-btn ${activeTag.color.toLowerCase() === color.toLowerCase() ? 'active' : ''}" data-edit-swatch="${(0, tables_1.escapeHtml)(color)}" style="background: ${(0, tables_1.escapeHtml)(color)}" title="Set color ${(0, tables_1.escapeHtml)(color)}"></button>`).join('')}
            </div>
          </div>
          <div class="modal-selected-tag-right">
            <input type="text" id="input-manual-add-referer" class="facet-search" style="width: 210px;" placeholder="Add domain (e.g. conservation.ca.gov)..." />
            <button type="button" id="btn-manual-add-referer" class="pill-btn active">+ Add Referer</button>
            <button type="button" id="btn-modal-filter-by-tag" class="pill-btn ${isFilteredByTag ? 'active' : ''}">
              ${isFilteredByTag ? '✓ Filtering Dashboard' : 'Filter Dashboard by Tag'}
            </button>
            <button type="button" id="btn-delete-tag" class="btn-danger-sm">Delete Tag</button>
          </div>
        `;
                document.getElementById('btn-save-tag-name')?.addEventListener('click', () => {
                    const inp = document.getElementById('input-rename-tag');
                    const newName = inp?.value.trim() || '';
                    if (newName) {
                        this.tagStore.updateTag(activeTag.id, { name: newName });
                        this.refreshTagStateAndUI();
                    }
                });
                selectedBar.querySelectorAll('[data-edit-swatch]').forEach((btn) => {
                    btn.addEventListener('click', () => {
                        const color = btn.dataset.editSwatch;
                        if (color) {
                            this.tagStore.updateTag(activeTag.id, { color });
                            this.refreshTagStateAndUI();
                        }
                    });
                });
                const handleManualAddReferer = () => {
                    const inp = document.getElementById('input-manual-add-referer');
                    const key = inp?.value.trim() || '';
                    if (key) {
                        this.tagStore.addRefererToTag(activeTag.id, key, this.filter.refererDepth);
                        if (inp)
                            inp.value = '';
                        this.refreshTagStateAndUI();
                    }
                };
                document
                    .getElementById('btn-manual-add-referer')
                    ?.addEventListener('click', handleManualAddReferer);
                document.getElementById('input-manual-add-referer')?.addEventListener('keydown', (ev) => {
                    if (ev.key === 'Enter') {
                        ev.preventDefault();
                        handleManualAddReferer();
                    }
                });
                document.getElementById('btn-modal-filter-by-tag')?.addEventListener('click', () => {
                    if (!this.filter.selectedTagIds) {
                        this.filter.selectedTagIds = [];
                    }
                    this.toggleArrayItem(this.filter.selectedTagIds, activeTag.id);
                    this.refreshTagStateAndUI();
                });
                document.getElementById('btn-delete-tag')?.addEventListener('click', () => {
                    this.tagStore.deleteTag(activeTag.id);
                    this.modalActiveTagId = null;
                    this.refreshTagStateAndUI();
                });
            }
        }
        // 4. Render Tagged Referers Table
        const tbody = document.getElementById('modal-tags-tbody');
        if (!tbody)
            return;
        if (tags.length === 0) {
            tbody.innerHTML = `<tr><td colspan="9" class="empty-cell">No tags created yet. Create a tag above, or click any referer in the Referers table to tag it with one click.</td></tr>`;
            return;
        }
        const exportRows = (0, tags_1.buildTagExportRows)({
            tags,
            filterTagId: this.modalActiveTagId,
            refererMetricsByKey: this.lastQueryResult?.refererMetricsByKey,
            activeRefererRows: this.lastQueryResult?.refererRows,
            activeDepth: this.filter.refererDepth,
            includeSubdomainMatches: this.modalIncludeSubdomains,
        });
        if (exportRows.length === 0) {
            tbody.innerHTML = `<tr><td colspan="9" class="empty-cell">No referers assigned to this tag yet. Click a referer row in the Referers table to assign this tag with one click, or add a domain above.</td></tr>`;
            return;
        }
        tbody.innerHTML = exportRows
            .map((r) => `
        <tr>
          <td>
            <span class="ref-tag-badge direct" style="--tag-color: ${(0, tables_1.escapeHtml)(r.tagColor)}">
              <span class="tag-dot"></span>${(0, tables_1.escapeHtml)(r.tagName)}
            </span>
          </td>
          <td class="mono-sm">${(0, tables_1.escapeHtml)(r.refererKey)}</td>
          <td>
            <span class="match-type-badge ${r.isDirect ? 'direct' : 'inherited'}">
              ${(0, tables_1.escapeHtml)(r.matchType)}
            </span>
          </td>
          <td class="mono-sm">${(0, tables_1.escapeHtml)(r.depthLabel)}</td>
          <td class="col-num">${r.count.toLocaleString()}</td>
          <td class="col-pct">${r.percent.toFixed(2)}%</td>
          <td class="col-bytes">${(0, charts_1.formatBytesCompact)(r.bytes)}</td>
          <td class="col-num">${r.avgTimeMs.toFixed(1)} ms</td>
          <td class="col-num nowrap">
            <button type="button" class="pill-btn modal-filter-ref-btn" data-ref-key="${(0, tables_1.escapeHtml)(r.refererKey)}" title="Filter dashboard to this referer">Filter</button>
            ${r.isDirect
            ? `<button type="button" class="btn-danger-sm modal-remove-ref-btn" data-tag-id="${(0, tables_1.escapeHtml)(r.tagId)}" data-ref-key="${(0, tables_1.escapeHtml)(r.refererKey)}" title="Remove referer from tag">&times;</button>`
            : `<button type="button" class="pill-btn modal-pin-ref-btn" data-tag-id="${(0, tables_1.escapeHtml)(r.tagId)}" data-ref-key="${(0, tables_1.escapeHtml)(r.refererKey)}" title="Directly pin this subdomain to ${(0, tables_1.escapeHtml)(r.tagName)}">+ Pin</button>`}
          </td>
        </tr>
      `)
            .join('');
        tbody.querySelectorAll('.modal-filter-ref-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                const refKey = btn.dataset.refKey;
                if (!refKey)
                    return;
                if (!this.filter.selectedRefererKeys.includes(refKey)) {
                    this.filter.selectedRefererKeys.push(refKey);
                }
                this.closeTagsModal();
                this.triggerQuery();
            });
        });
        tbody.querySelectorAll('.modal-remove-ref-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                const el = btn;
                const tagId = el.dataset.tagId;
                const refKey = el.dataset.refKey;
                if (tagId && refKey) {
                    this.tagStore.removeRefererFromTag(tagId, refKey);
                    this.refreshTagStateAndUI();
                }
            });
        });
        tbody.querySelectorAll('.modal-pin-ref-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                const el = btn;
                const tagId = el.dataset.tagId;
                const refKey = el.dataset.refKey;
                if (tagId && refKey) {
                    this.tagStore.addRefererToTag(tagId, refKey, this.filter.refererDepth);
                    this.refreshTagStateAndUI();
                }
            });
        });
    }
    downloadTagsCsv(filterTagId) {
        const tags = this.tagStore.getTags();
        const rows = (0, tags_1.buildTagExportRows)({
            tags,
            filterTagId,
            refererMetricsByKey: this.lastQueryResult?.refererMetricsByKey,
            activeRefererRows: this.lastQueryResult?.refererRows,
            activeDepth: this.filter.refererDepth,
            includeSubdomainMatches: this.modalIncludeSubdomains,
        });
        const csvContent = (0, tags_1.buildTagsCsv)(rows);
        const activeTag = filterTagId ? this.tagStore.getTagById(filterTagId) : undefined;
        const slug = activeTag
            ? activeTag.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'tag'
            : 'all-tags';
        const dateSlug = new Date().toISOString().slice(0, 10);
        const filename = `referer-tags-${slug}-${dateSlug}.csv`;
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    }
    triggerQuery() {
        this.syncTagFilterState();
        this.filter.displayTimeZone = this.getEffectiveTimeZone();
        this.syncUrlHash();
        this.requestCounter++;
        this.renderActiveFilterChips();
        this.worker.postMessage({
            type: 'QUERY',
            requestId: this.requestCounter,
            filter: this.filter,
            topNLimit: 150,
            uriSearch: this.uriSearch,
            uaSearch: this.uaSearch,
            refererSearch: this.refererSearch,
        });
    }
    renderQueryResult(res) {
        // Update KPI cards
        const setKpi = (id, text) => {
            const el = document.getElementById(id);
            if (el)
                el.textContent = text;
        };
        setKpi('kpi-requests', res.totalRequests.toLocaleString());
        setKpi('kpi-bytes', (0, charts_1.formatBytesCompact)(res.totalBytes));
        setKpi('kpi-latency', `${res.avgTimeMs.toFixed(1)} ms`);
        setKpi('kpi-services', res.totalDistinctUris.toLocaleString());
        setKpi('kpi-referers', res.totalDistinctReferers.toLocaleString());
        setKpi('kpi-query-time', `${res.queryElapsedMs.toFixed(1)} ms`);
        // Update counts in facet headers
        setKpi('count-uri-badge', `${res.totalDistinctUris.toLocaleString()} ${this.filter.uriMode === 'service' ? 'services' : 'URIs'}`);
        setKpi('count-ua-badge', `${res.totalDistinctUas.toLocaleString()} UAs`);
        setKpi('count-ref-badge', `${res.totalDistinctReferers.toLocaleString()} groups`);
        // Render charts
        const effectiveTz = this.getEffectiveTimeZone();
        const shortTz = (0, urlState_1.getTimeZoneShortName)(effectiveTz, this.hours[this.filter.startHourIdx] || this.hours[0]);
        this.charts.renderTimeSeries(res.timeSeries, res.timeGranularity, this.timeSeriesMetric);
        this.charts.renderHistograms(res.hourOfDayHistogram, res.dayOfWeekHistogram, res.statusBreakdown, this.filter.selectedStatuses, shortTz);
        // Render facet tables
        this.tables.renderUriTable(res.uriRows, this.filter.uriMode);
        this.tables.renderUaTable(res.uaRows, this.filter.uaMode);
        this.tables.renderRefererTable(res.refererRows, this.tagStore.getTags());
        this.renderTagFilterBar();
        this.renderTagsModal();
    }
    renderActiveFilterChips() {
        const container = document.getElementById('active-filter-chips');
        if (!container)
            return;
        const chips = [];
        if (this.hours.length > 0 &&
            (this.filter.startHourIdx > 0 || this.filter.endHourIdx < this.hours.length - 1)) {
            const tz = this.getEffectiveTimeZone();
            const shortTz = (0, urlState_1.getTimeZoneShortName)(tz, this.hours[this.filter.startHourIdx]);
            const startDisp = (0, urlState_1.utcIsoToDateTimeLocalInput)(this.hours[this.filter.startHourIdx] || this.hours[0], tz).replace('T', ' ');
            const endDisp = (0, urlState_1.utcIsoToDateTimeLocalInput)(this.hours[this.filter.endHourIdx] || this.hours[this.hours.length - 1], tz).replace('T', ' ');
            chips.push({
                label: `Time: ${startDisp} → ${endDisp} ${shortTz}`,
                onRemove: () => {
                    this.filter.startHourIdx = 0;
                    this.filter.endHourIdx = Math.max(0, this.hours.length - 1);
                    this.syncDateInputsFromFilter();
                    this.triggerQuery();
                },
            });
        }
        if (this.filter.excludeHealthChecks) {
            chips.push({
                label: 'Excluded: Health Checks',
                onRemove: () => {
                    this.filter.excludeHealthChecks = false;
                    const toggle = document.getElementById('toggle-exclude-health');
                    if (toggle)
                        toggle.checked = false;
                    this.triggerQuery();
                },
            });
        }
        for (const sId of this.filter.selectedServiceIds) {
            const lbl = this.servicesById.get(sId) || `Service #${sId}`;
            chips.push({
                label: `Service: ${lbl}`,
                onRemove: () => {
                    this.toggleArrayItem(this.filter.selectedServiceIds, sId);
                    this.triggerQuery();
                },
            });
        }
        for (const uId of this.filter.selectedUriIds) {
            chips.push({
                label: `URI #${uId}`,
                onRemove: () => {
                    this.toggleArrayItem(this.filter.selectedUriIds, uId);
                    this.triggerQuery();
                },
            });
        }
        for (const cat of this.filter.selectedUaCategories) {
            chips.push({
                label: `UA Group: ${UA_CATEGORY_LABELS[cat]}`,
                onRemove: () => {
                    this.toggleArrayItem(this.filter.selectedUaCategories, cat);
                    this.triggerQuery();
                },
            });
        }
        for (const aId of this.filter.selectedUaIds) {
            chips.push({
                label: `UA #${aId}`,
                onRemove: () => {
                    this.toggleArrayItem(this.filter.selectedUaIds, aId);
                    this.triggerQuery();
                },
            });
        }
        for (const refKey of this.filter.selectedRefererKeys) {
            chips.push({
                label: `Referer: ${refKey}`,
                onRemove: () => {
                    this.toggleArrayItem(this.filter.selectedRefererKeys, refKey);
                    this.triggerQuery();
                },
            });
        }
        for (const tagId of this.filter.selectedTagIds || []) {
            const tag = this.tagStore.getTagById(tagId);
            const tagLabel = tag ? tag.name : tagId;
            chips.push({
                label: `Referer Tag: ${tagLabel}`,
                onRemove: () => {
                    if (this.filter.selectedTagIds) {
                        this.toggleArrayItem(this.filter.selectedTagIds, tagId);
                    }
                    this.refreshTagStateAndUI();
                },
            });
        }
        for (const st of this.filter.selectedStatuses) {
            const stLbl = st < 10 ? `${st}xx` : String(st);
            chips.push({
                label: `Status: ${stLbl}`,
                onRemove: () => {
                    this.toggleArrayItem(this.filter.selectedStatuses, st);
                    this.syncStatusButtons();
                    this.triggerQuery();
                },
            });
        }
        if (chips.length === 0) {
            container.innerHTML = `<span class="no-chips-hint">Click any Service, URI, User-Agent, Referer, Status bar, or drag across the time chart to cross-filter</span>`;
            return;
        }
        container.innerHTML = chips
            .map((c, i) => `
        <span class="filter-chip" data-chip-idx="${i}">
          ${(0, tables_1.escapeHtml)(c.label)}
          <button type="button" class="chip-close" title="Remove filter">×</button>
        </span>
      `)
            .join('');
        container.querySelectorAll('.filter-chip').forEach((el) => {
            const idx = Number(el.dataset.chipIdx);
            el.querySelector('.chip-close')?.addEventListener('click', () => {
                chips[idx]?.onRemove();
            });
        });
    }
    async loadRawLogs() {
        const tbody = document.getElementById('raw-logs-tbody');
        const metaEl = document.getElementById('raw-logs-meta');
        const rawSearchEl = document.getElementById('input-raw-search');
        if (rawSearchEl) {
            this.rawSearch = rawSearchEl.value;
        }
        if (!tbody || !metaEl)
            return;
        if (window.location.protocol === 'file:') {
            metaEl.textContent = 'Standalone Browser Mode (file://)';
            tbody.innerHTML = `<tr><td colspan="9" class="empty-cell">Raw W3C log streaming requires the local Node server (<code>npm start</code>) because raw query parameters are streamed on-demand from the 6.5 GB <code>logs/u_ex*.log</code> files. All interactive facets, charts, and rollups work 100% client-side in standalone mode.</td></tr>`;
            return;
        }
        tbody.innerHTML = `<tr><td colspan="9" class="empty-cell">Scanning daily W3C log files for matching records...</td></tr>`;
        metaEl.textContent = 'Querying /api/raw-logs...';
        try {
            const params = new URLSearchParams({
                filter: JSON.stringify(this.filter),
                limit: String(this.rawLimit),
                offset: String(this.rawOffset),
            });
            if (this.rawSearch.trim()) {
                params.set('search', this.rawSearch.trim());
            }
            const res = await fetch(`/api/raw-logs?${params.toString()}`);
            if (!res.ok) {
                throw new Error(`HTTP ${res.status}`);
            }
            const data = (await res.json());
            this.renderRawLogsTable(data);
        }
        catch (err) {
            tbody.innerHTML = `<tr><td colspan="9" class="empty-cell">Raw log streaming endpoint (<code>/api/raw-logs</code>) is unavailable in static-only mode (${(0, tables_1.escapeHtml)(String(err))}). Run <code>npm start</code> to enable on-demand raw log inspection.</td></tr>`;
        }
    }
    renderRawLogsTable(data) {
        this.lastRawLogsData = data;
        const tbody = document.getElementById('raw-logs-tbody');
        const metaEl = document.getElementById('raw-logs-meta');
        const prevBtn = document.getElementById('btn-raw-prev');
        const nextBtn = document.getElementById('btn-raw-next');
        if (prevBtn)
            prevBtn.disabled = this.rawOffset === 0;
        if (nextBtn)
            nextBtn.disabled = !data.hasMore;
        const startRow = data.records.length > 0 ? this.rawOffset + 1 : 0;
        const endRow = this.rawOffset + data.records.length;
        metaEl.textContent = `Showing rows ${startRow}–${endRow} • Scanned ${data.scannedLines.toLocaleString()} lines across ${data.scannedFiles} daily file(s) in ${data.elapsedMs} ms`;
        if (data.records.length === 0) {
            tbody.innerHTML = `<tr><td colspan="9" class="empty-cell">No matching raw log lines found in selected filter window.</td></tr>`;
            return;
        }
        const effectiveTz = this.getEffectiveTimeZone();
        tbody.innerHTML = data.records
            .map((r) => {
            const cls = Math.floor(r.status / 100);
            const statusClass = cls === 2
                ? 'status-2xx'
                : cls === 3
                    ? 'status-3xx'
                    : cls === 4
                        ? 'status-4xx'
                        : 'status-5xx';
            const queryFormatted = r.uriQuery ? `?${r.uriQuery}` : '';
            const formattedTimestamp = (0, urlState_1.formatUtcTimestampForDisplay)(r.date, r.time, effectiveTz);
            return `
          <tr class="raw-log-row">
            <td class="mono-sm nowrap" title="UTC: ${(0, tables_1.escapeHtml)(r.date)} ${(0, tables_1.escapeHtml)(r.time)}">${(0, tables_1.escapeHtml)(formattedTimestamp)}</td>
            <td><span class="status-badge ${statusClass}">${r.status}</span></td>
            <td class="mono-sm">${(0, tables_1.escapeHtml)(r.method)}</td>
            <td class="raw-uri-cell" title="${(0, tables_1.escapeHtml)(r.uriStem + queryFormatted)}">
              <div class="raw-service-tag">${(0, tables_1.escapeHtml)(r.serviceLabel)}</div>
              <div class="mono-sm raw-stem-text">${(0, tables_1.escapeHtml)(r.uriStem)}</div>
              ${r.uriQuery
                ? `<div class="mono-sm raw-query-text">${(0, tables_1.escapeHtml)(queryFormatted)}</div>`
                : ''}
            </td>
            <td class="raw-ref-cell mono-sm" title="${(0, tables_1.escapeHtml)(r.referer)}">${(0, tables_1.escapeHtml)(r.referer)}</td>
            <td class="raw-ua-cell" title="${(0, tables_1.escapeHtml)(r.userAgent)}">
              <span class="ua-cat-pill ua-cat-${r.uaCategory}">${(0, tables_1.escapeHtml)(UA_CATEGORY_LABELS[r.uaCategory])}</span>
              <div class="mono-sm raw-ua-text">${(0, tables_1.escapeHtml)(r.userAgent)}</div>
            </td>
            <td class="mono-sm nowrap">${(0, tables_1.escapeHtml)(r.cIp)}</td>
            <td class="col-num nowrap">${(0, charts_1.formatBytesCompact)(r.scBytes)}</td>
            <td class="col-num nowrap">${r.timeTaken.toLocaleString()} ms</td>
          </tr>
        `;
        })
            .join('');
    }
    setLoadingStatus(text, isError = false) {
        const el = document.getElementById('status-indicator');
        if (el) {
            el.textContent = text;
            el.classList.toggle('error', isError);
        }
    }
}
exports.LogViewerApp = LogViewerApp;
window.addEventListener('DOMContentLoaded', () => {
    new LogViewerApp();
});

  };
  __require("app");
})();