(function() {
  window.__INLINE_WORKER_SOURCE__ = "var exports = {};\n\"use strict\";\nObject.defineProperty(exports, \"__esModule\", { value: true });\nexports.CubeQueryEngine = void 0;\nexports.doesRefererKeyMatchTarget = doesRefererKeyMatchTarget;\nexports.sliceRefererAtDepth = sliceRefererAtDepth;\nconst CUBE_MAGIC = 0x49495343;\nconst CUBE_HEADER_BYTES = 16;\nconst UA_CATEGORY_LABELS = {\n    browser: 'Typical Browser',\n    gis: 'GIS Client',\n    monitoring: 'Monitoring / Health Check',\n    bot_script: 'Bots / Scripts',\n};\nconst ALL_UA_CATEGORIES = ['browser', 'gis', 'bot_script', 'monitoring'];\nclass CubeQueryEngine {\n    constructor(dicts, cubeBuffer) {\n        // Precomputed referer depth mapping caches\n        // depthKey -> { groupLabels: string[], refererIdToGroupId: Uint32Array }\n        this.refererDepthCache = new Map();\n        // Precomputed referer target mask cache: normalizedTargetKey -> Uint8Array[referers.length]\n        this.refererTargetMaskCache = new Map();\n        // Precomputed timezone calendar lookup cache: timeZone -> { hourOfDay, dayOfWeek, hourLabels, dayKeys }\n        this.timeZoneLookupCache = new Map();\n        this.dicts = dicts;\n        const header = new DataView(cubeBuffer, 0, CUBE_HEADER_BYTES);\n        const magic = header.getUint32(0, true);\n        if (magic !== CUBE_MAGIC) {\n            throw new Error(`Invalid cube.bin magic header: 0x${magic.toString(16)}`);\n        }\n        const rowCount = header.getUint32(8, true);\n        this.rowCount = rowCount;\n        let offset = CUBE_HEADER_BYTES;\n        this.colTotalBytes = new Float64Array(cubeBuffer, offset, rowCount);\n        offset += rowCount * 8;\n        this.colTotalTime = new Float64Array(cubeBuffer, offset, rowCount);\n        offset += rowCount * 8;\n        this.colUriId = new Uint32Array(cubeBuffer, offset, rowCount);\n        offset += rowCount * 4;\n        this.colUaId = new Uint32Array(cubeBuffer, offset, rowCount);\n        offset += rowCount * 4;\n        this.colRefererId = new Uint32Array(cubeBuffer, offset, rowCount);\n        offset += rowCount * 4;\n        this.colCount = new Uint32Array(cubeBuffer, offset, rowCount);\n        offset += rowCount * 4;\n        this.colHourIdx = new Uint16Array(cubeBuffer, offset, rowCount);\n        offset += rowCount * 2;\n        this.colStatusIdx = new Uint8Array(cubeBuffer, offset, rowCount);\n        offset += rowCount * 1;\n        this.colFlags = new Uint8Array(cubeBuffer, offset, rowCount);\n        // Precompute uriId -> serviceId\n        this.uriToServiceId = new Uint32Array(dicts.uris.length);\n        for (let i = 0; i < dicts.uris.length; i++) {\n            this.uriToServiceId[i] = dicts.uris[i].serviceId;\n        }\n        // Precompute uaId -> categoryIdx (0: browser, 1: gis, 2: bot_script, 3: monitoring)\n        this.uaToCategoryIdx = new Uint8Array(dicts.userAgents.length);\n        for (let i = 0; i < dicts.userAgents.length; i++) {\n            const cat = dicts.userAgents[i].category;\n            this.uaToCategoryIdx[i] =\n                cat === 'browser' ? 0 : cat === 'gis' ? 1 : cat === 'bot_script' ? 2 : 3;\n        }\n        // Precompute hour-of-day (0..23) and day-of-week (0..6) for each hourIdx\n        this.hourOfDayByHourIdx = new Uint8Array(dicts.hours.length);\n        this.dayOfWeekByHourIdx = new Uint8Array(dicts.hours.length);\n        for (let i = 0; i < dicts.hours.length; i++) {\n            const dt = new Date(dicts.hours[i]);\n            this.hourOfDayByHourIdx[i] = dt.getUTCHours();\n            this.dayOfWeekByHourIdx[i] = dt.getUTCDay();\n        }\n        this.serviceCounts = new Float64Array(dicts.services.length);\n        this.serviceBytes = new Float64Array(dicts.services.length);\n        this.serviceTimes = new Float64Array(dicts.services.length);\n        this.uriCounts = new Float64Array(dicts.uris.length);\n        this.uriBytes = new Float64Array(dicts.uris.length);\n        this.uriTimes = new Float64Array(dicts.uris.length);\n        this.uaCounts = new Float64Array(dicts.userAgents.length);\n        this.uaBytes = new Float64Array(dicts.userAgents.length);\n        this.uaTimes = new Float64Array(dicts.userAgents.length);\n        this.refererCounts = new Float64Array(dicts.referers.length);\n        this.refererBytes = new Float64Array(dicts.referers.length);\n        this.refererTimes = new Float64Array(dicts.referers.length);\n    }\n    getRefererTargetMask(targetKey) {\n        const norm = normalizeRefererKeyWorker(targetKey);\n        const cached = this.refererTargetMaskCache.get(norm);\n        if (cached)\n            return cached;\n        const referers = this.dicts.referers;\n        const mask = new Uint8Array(referers.length);\n        for (let i = 0; i < referers.length; i++) {\n            const entry = referers[i];\n            if (doesRefererKeyMatchTarget(entry.host, norm) ||\n                (entry.raw !== '-' && doesRefererKeyMatchTarget(entry.raw, norm))) {\n                mask[i] = 1;\n            }\n        }\n        this.refererTargetMaskCache.set(norm, mask);\n        return mask;\n    }\n    getRefererDepthMapping(depth) {\n        const cached = this.refererDepthCache.get(depth);\n        if (cached)\n            return cached;\n        const referers = this.dicts.referers;\n        const groupLabels = [];\n        const labelToId = new Map();\n        const refererIdToGroupId = new Uint32Array(referers.length);\n        for (let i = 0; i < referers.length; i++) {\n            const entry = referers[i];\n            const key = sliceRefererAtDepth(entry, depth);\n            let gId = labelToId.get(key);\n            if (gId === undefined) {\n                gId = groupLabels.length;\n                groupLabels.push(key);\n                labelToId.set(key, gId);\n            }\n            refererIdToGroupId[i] = gId;\n        }\n        const built = { groupLabels, refererIdToGroupId };\n        this.refererDepthCache.set(depth, built);\n        return built;\n    }\n    /**\n     * Returns a cached lookup table mapping each `hourIdx` in `dicts.hours` to its\n     * hour-of-day (0..23), day-of-week (0=Sun..6=Sat), formatted hourly label, and\n     * `YYYY-MM-DD` date key in the requested IANA `timeZone` (defaults to 'UTC').\n     */\n    getTimeZoneLookup(requestedTz) {\n        const cleanTz = (requestedTz || 'UTC').trim() || 'UTC';\n        const isUtc = cleanTz.toUpperCase() === 'UTC';\n        const cacheKey = isUtc ? 'UTC' : cleanTz;\n        const cached = this.timeZoneLookupCache.get(cacheKey);\n        if (cached)\n            return cached;\n        const numHours = this.dicts.hours.length;\n        if (isUtc) {\n            const dayKeys = new Array(numHours);\n            for (let i = 0; i < numHours; i++) {\n                dayKeys[i] = this.dicts.hours[i].slice(0, 10);\n            }\n            const utcLookup = {\n                hourOfDay: this.hourOfDayByHourIdx,\n                dayOfWeek: this.dayOfWeekByHourIdx,\n                hourLabels: this.dicts.hours,\n                dayKeys,\n            };\n            this.timeZoneLookupCache.set('UTC', utcLookup);\n            return utcLookup;\n        }\n        let formatter;\n        try {\n            formatter = new Intl.DateTimeFormat('en-US', {\n                timeZone: cleanTz,\n                year: 'numeric',\n                month: '2-digit',\n                day: '2-digit',\n                weekday: 'short',\n                hour: '2-digit',\n                minute: '2-digit',\n                timeZoneName: 'short',\n                hourCycle: 'h23',\n            });\n        }\n        catch {\n            return this.getTimeZoneLookup('UTC');\n        }\n        const weekdayMap = {\n            Sun: 0,\n            Mon: 1,\n            Tue: 2,\n            Wed: 3,\n            Thu: 4,\n            Fri: 5,\n            Sat: 6,\n        };\n        const hourOfDay = new Uint8Array(numHours);\n        const dayOfWeek = new Uint8Array(numHours);\n        const hourLabels = new Array(numHours);\n        const dayKeys = new Array(numHours);\n        for (let i = 0; i < numHours; i++) {\n            const dt = new Date(this.dicts.hours[i]);\n            const parts = formatter.formatToParts(dt);\n            let year = '1970';\n            let month = '01';\n            let day = '01';\n            let hourNum = 0;\n            let hourStr = '00';\n            let dow = 0;\n            let tzShort = cleanTz;\n            for (const p of parts) {\n                if (p.type === 'year')\n                    year = p.value;\n                else if (p.type === 'month')\n                    month = p.value.padStart(2, '0');\n                else if (p.type === 'day')\n                    day = p.value.padStart(2, '0');\n                else if (p.type === 'hour') {\n                    hourNum = Number(p.value) % 24;\n                    hourStr = String(hourNum).padStart(2, '0');\n                }\n                else if (p.type === 'weekday') {\n                    dow = weekdayMap[p.value] ?? dt.getUTCDay();\n                }\n                else if (p.type === 'timeZoneName') {\n                    tzShort = p.value;\n                }\n            }\n            hourOfDay[i] = hourNum;\n            dayOfWeek[i] = dow;\n            const dayKey = `${year}-${month}-${day}`;\n            dayKeys[i] = dayKey;\n            hourLabels[i] = `${dayKey} ${hourStr}:00 ${tzShort}`;\n        }\n        const builtLookup = { hourOfDay, dayOfWeek, hourLabels, dayKeys };\n        this.timeZoneLookupCache.set(cacheKey, builtLookup);\n        return builtLookup;\n    }\n    executeQuery(filter, topNLimit = 150, uriSearch = '', uaSearch = '', refererSearch = '') {\n        const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();\n        const numHours = this.dicts.hours.length;\n        const startHour = Math.max(0, Math.min(filter.startHourIdx ?? 0, numHours - 1));\n        const endHour = Math.max(startHour, Math.min(filter.endHourIdx ?? numHours - 1, numHours - 1));\n        const excludeHealth = Boolean(filter.excludeHealthChecks);\n        // Build fastUint8 lookup masks for each facet dimension (ignore out-of-range IDs safely)\n        const validServiceIds = (filter.selectedServiceIds || []).filter((id) => Number.isInteger(id) && id >= 0 && id < this.dicts.services.length);\n        const validUriIds = (filter.selectedUriIds || []).filter((id) => Number.isInteger(id) && id >= 0 && id < this.dicts.uris.length);\n        const hasServiceFilter = validServiceIds.length > 0;\n        const hasUriFilter = validUriIds.length > 0;\n        let uriAllowedMask = null;\n        if (hasServiceFilter || hasUriFilter) {\n            uriAllowedMask = new Uint8Array(this.dicts.uris.length);\n            const serviceSet = hasServiceFilter ? new Set(validServiceIds) : null;\n            const uriSet = hasUriFilter ? new Set(validUriIds) : null;\n            for (let i = 0; i < this.dicts.uris.length; i++) {\n                const sMatch = serviceSet ? serviceSet.has(this.uriToServiceId[i]) : true;\n                const uMatch = uriSet ? uriSet.has(i) : true;\n                if (sMatch && uMatch) {\n                    uriAllowedMask[i] = 1;\n                }\n            }\n        }\n        const validUaIds = (filter.selectedUaIds || []).filter((id) => Number.isInteger(id) && id >= 0 && id < this.dicts.userAgents.length);\n        const hasUaCatFilter = filter.selectedUaCategories && filter.selectedUaCategories.length > 0;\n        const hasUaIdFilter = validUaIds.length > 0;\n        let uaAllowedMask = null;\n        if (hasUaCatFilter || hasUaIdFilter) {\n            uaAllowedMask = new Uint8Array(this.dicts.userAgents.length);\n            const catSet = hasUaCatFilter ? new Set(filter.selectedUaCategories) : null;\n            const idSet = hasUaIdFilter ? new Set(validUaIds) : null;\n            for (let i = 0; i < this.dicts.userAgents.length; i++) {\n                const cMatch = catSet ? catSet.has(this.dicts.userAgents[i].category) : true;\n                const iMatch = idSet ? idSet.has(i) : true;\n                if (cMatch && iMatch) {\n                    uaAllowedMask[i] = 1;\n                }\n            }\n        }\n        const refMapping = this.getRefererDepthMapping(filter.refererDepth);\n        const refIdToGroup = refMapping.refererIdToGroupId;\n        const numRefGroups = refMapping.groupLabels.length;\n        const hasRefFilter = filter.selectedRefererKeys && filter.selectedRefererKeys.length > 0;\n        const hasTagIdFilter = filter.selectedTagIds && filter.selectedTagIds.length > 0;\n        const tagFilterKeys = filter.tagFilterKeys || [];\n        let refIdAllowedMask = null;\n        if (hasRefFilter || hasTagIdFilter) {\n            const numReferers = this.dicts.referers.length;\n            let selectedRefMask = null;\n            if (hasRefFilter) {\n                selectedRefMask = new Uint8Array(numReferers);\n                for (const key of filter.selectedRefererKeys) {\n                    const m = this.getRefererTargetMask(key);\n                    for (let r = 0; r < numReferers; r++) {\n                        if (m[r] === 1)\n                            selectedRefMask[r] = 1;\n                    }\n                }\n            }\n            let selectedTagMask = null;\n            if (hasTagIdFilter) {\n                selectedTagMask = new Uint8Array(numReferers);\n                for (const key of tagFilterKeys) {\n                    const m = this.getRefererTargetMask(key);\n                    for (let r = 0; r < numReferers; r++) {\n                        if (m[r] === 1)\n                            selectedTagMask[r] = 1;\n                    }\n                }\n            }\n            if (selectedRefMask && selectedTagMask) {\n                refIdAllowedMask = new Uint8Array(numReferers);\n                for (let r = 0; r < numReferers; r++) {\n                    if (selectedRefMask[r] === 1 && selectedTagMask[r] === 1) {\n                        refIdAllowedMask[r] = 1;\n                    }\n                }\n            }\n            else {\n                refIdAllowedMask = selectedRefMask || selectedTagMask;\n            }\n        }\n        const hasStatusFilter = filter.selectedStatuses && filter.selectedStatuses.length > 0;\n        let statusIdxAllowedMask = null;\n        if (hasStatusFilter) {\n            statusIdxAllowedMask = new Uint8Array(this.dicts.statuses.length);\n            const stSet = new Set(filter.selectedStatuses);\n            for (let s = 0; s < this.dicts.statuses.length; s++) {\n                const code = this.dicts.statuses[s];\n                const cls = Math.floor(code / 100);\n                if (stSet.has(code) || stSet.has(cls)) {\n                    statusIdxAllowedMask[s] = 1;\n                }\n            }\n        }\n        // Reset accumulation buffers\n        const useServiceRollup = filter.uriMode === 'service';\n        if (useServiceRollup) {\n            this.serviceCounts.fill(0);\n            this.serviceBytes.fill(0);\n            this.serviceTimes.fill(0);\n        }\n        else {\n            this.uriCounts.fill(0);\n            this.uriBytes.fill(0);\n            this.uriTimes.fill(0);\n        }\n        this.uaCounts.fill(0);\n        this.uaBytes.fill(0);\n        this.uaTimes.fill(0);\n        const hasTaggedKeys = filter.taggedRefererKeys && filter.taggedRefererKeys.length > 0;\n        if (hasTaggedKeys) {\n            this.refererCounts.fill(0);\n            this.refererBytes.fill(0);\n            this.refererTimes.fill(0);\n        }\n        const refGroupCounts = new Float64Array(numRefGroups);\n        const refGroupBytes = new Float64Array(numRefGroups);\n        const refGroupTimes = new Float64Array(numRefGroups);\n        const hourCounts = new Float64Array(numHours);\n        const hourBytes = new Float64Array(numHours);\n        const hourTimes = new Float64Array(numHours);\n        const hourOfDayHistogram = new Float64Array(24);\n        const dayOfWeekHistogram = new Float64Array(7);\n        const statusCounts = new Float64Array(this.dicts.statuses.length);\n        const statusBytes = new Float64Array(this.dicts.statuses.length);\n        let totalRequests = 0;\n        let totalBytes = 0;\n        let totalTimeMs = 0;\n        let matchedTuples = 0;\n        // Binary search for starting tuple row since colHourIdx is sorted ascending\n        const colHourIdx = this.colHourIdx;\n        const rowCount = this.rowCount;\n        let lo = 0;\n        let hi = rowCount - 1;\n        let startRow = 0;\n        while (lo <= hi) {\n            const mid = (lo + hi) >>> 1;\n            if (colHourIdx[mid] < startHour) {\n                lo = mid + 1;\n            }\n            else {\n                startRow = mid;\n                hi = mid - 1;\n            }\n        }\n        const colFlags = this.colFlags;\n        const colStatusIdx = this.colStatusIdx;\n        const colUriId = this.colUriId;\n        const colUaId = this.colUaId;\n        const colRefererId = this.colRefererId;\n        const colCount = this.colCount;\n        const colTotalBytes = this.colTotalBytes;\n        const colTotalTime = this.colTotalTime;\n        const uriToServiceId = this.uriToServiceId;\n        const tzLookup = this.getTimeZoneLookup(filter.displayTimeZone);\n        const hourOfDayByHourIdx = tzLookup.hourOfDay;\n        const dayOfWeekByHourIdx = tzLookup.dayOfWeek;\n        const compiledRules = filter.ruleGroups && filter.ruleGroups.length > 0\n            ? this.compileRuleGroups(filter.ruleGroups, filter.refererTags || [])\n            : [];\n        const hasCompiledRules = compiledRules.length > 0;\n        let simBlockedRequests = 0;\n        let simBlockedBytes = 0;\n        for (let i = startRow; i < rowCount; i++) {\n            const h = colHourIdx[i];\n            if (h > endHour) {\n                break;\n            }\n            if (excludeHealth && (colFlags[i] & 1) !== 0) {\n                continue;\n            }\n            const stIdx = colStatusIdx[i];\n            if (statusIdxAllowedMask !== null && statusIdxAllowedMask[stIdx] === 0) {\n                continue;\n            }\n            const uId = colUriId[i];\n            if (uriAllowedMask !== null && uriAllowedMask[uId] === 0) {\n                continue;\n            }\n            const aId = colUaId[i];\n            if (uaAllowedMask !== null && uaAllowedMask[aId] === 0) {\n                continue;\n            }\n            const rId = colRefererId[i];\n            if (refIdAllowedMask !== null && refIdAllowedMask[rId] === 0) {\n                continue;\n            }\n            const rGroup = refIdToGroup[rId];\n            const c = colCount[i];\n            const b = colTotalBytes[i];\n            const t = colTotalTime[i];\n            matchedTuples++;\n            totalRequests += c;\n            totalBytes += b;\n            totalTimeMs += t;\n            if (hasCompiledRules) {\n                const isHealthTuple = (colFlags[i] & 1) !== 0;\n                for (let gIdx = 0; gIdx < compiledRules.length; gIdx++) {\n                    const cg = compiledRules[gIdx];\n                    if (cg.exemptHealthChecks && isHealthTuple) {\n                        continue;\n                    }\n                    if (cg.unconditionalBlockUriMask !== null && cg.unconditionalBlockUriMask[uId] === 1) {\n                        if (cg.explicitAllowUaOverrideMask === null || cg.explicitAllowUaOverrideMask[aId] === 0) {\n                            cg.matchedScopeRequests += c;\n                            cg.blockedRequests += c;\n                            cg.blockedBytes += b;\n                            simBlockedRequests += c;\n                            simBlockedBytes += b;\n                            break;\n                        }\n                    }\n                    if (cg.scopeUriMask === null || cg.scopeUriMask[uId] === 1) {\n                        cg.matchedScopeRequests += c;\n                        if ((cg.blockedUaMask !== null && cg.blockedUaMask[aId] === 1) ||\n                            (cg.blockedRefMask !== null && cg.blockedRefMask[rId] === 1)) {\n                            cg.blockedRequests += c;\n                            cg.blockedBytes += b;\n                            simBlockedRequests += c;\n                            simBlockedBytes += b;\n                            break;\n                        }\n                        if (cg.allowedRefMask !== null && cg.allowedRefMask[rId] === 0) {\n                            cg.blockedRequests += c;\n                            cg.blockedBytes += b;\n                            simBlockedRequests += c;\n                            simBlockedBytes += b;\n                            break;\n                        }\n                        if (cg.allowedUaMask !== null && cg.allowedUaMask[aId] === 0) {\n                            cg.blockedRequests += c;\n                            cg.blockedBytes += b;\n                            simBlockedRequests += c;\n                            simBlockedBytes += b;\n                            break;\n                        }\n                        if (cg.isPureAllowEndpointRule) {\n                            break;\n                        }\n                    }\n                }\n            }\n            hourCounts[h] += c;\n            hourBytes[h] += b;\n            hourTimes[h] += t;\n            hourOfDayHistogram[hourOfDayByHourIdx[h]] += c;\n            dayOfWeekHistogram[dayOfWeekByHourIdx[h]] += c;\n            statusCounts[stIdx] += c;\n            statusBytes[stIdx] += b;\n            if (useServiceRollup) {\n                const sId = uriToServiceId[uId];\n                this.serviceCounts[sId] += c;\n                this.serviceBytes[sId] += b;\n                this.serviceTimes[sId] += t;\n            }\n            else {\n                this.uriCounts[uId] += c;\n                this.uriBytes[uId] += b;\n                this.uriTimes[uId] += t;\n            }\n            this.uaCounts[aId] += c;\n            this.uaBytes[aId] += b;\n            this.uaTimes[aId] += t;\n            refGroupCounts[rGroup] += c;\n            refGroupBytes[rGroup] += b;\n            refGroupTimes[rGroup] += t;\n            if (hasTaggedKeys) {\n                this.refererCounts[rId] += c;\n                this.refererBytes[rId] += b;\n                this.refererTimes[rId] += t;\n            }\n        }\n        // Build Time Series (hourly if <= 14 days / 336 hours, otherwise daily)\n        const spanHours = endHour - startHour + 1;\n        const timeGranularity = spanHours <= 336 ? 'hour' : 'day';\n        const timeSeries = [];\n        if (timeGranularity === 'hour') {\n            for (let h = startHour; h <= endHour; h++) {\n                const c = hourCounts[h];\n                timeSeries.push({\n                    hourIdx: h,\n                    label: tzLookup.hourLabels[h],\n                    count: c,\n                    bytes: hourBytes[h],\n                    avgTimeMs: c > 0 ? hourTimes[h] / c : 0,\n                });\n            }\n        }\n        else {\n            const dayMap = new Map();\n            for (let h = startHour; h <= endHour; h++) {\n                const dayKey = tzLookup.dayKeys[h];\n                let bucket = dayMap.get(dayKey);\n                if (!bucket) {\n                    bucket = { firstHourIdx: h, count: 0, bytes: 0, time: 0 };\n                    dayMap.set(dayKey, bucket);\n                }\n                bucket.count += hourCounts[h];\n                bucket.bytes += hourBytes[h];\n                bucket.time += hourTimes[h];\n            }\n            for (const [dayKey, b] of dayMap.entries()) {\n                timeSeries.push({\n                    hourIdx: b.firstHourIdx,\n                    label: dayKey,\n                    count: b.count,\n                    bytes: b.bytes,\n                    avgTimeMs: b.count > 0 ? b.time / b.count : 0,\n                });\n            }\n        }\n        // Build Status Breakdown\n        const statusBreakdown = [];\n        for (let s = 0; s < this.dicts.statuses.length; s++) {\n            const c = statusCounts[s];\n            if (c > 0) {\n                statusBreakdown.push({\n                    status: this.dicts.statuses[s],\n                    count: c,\n                    bytes: statusBytes[s],\n                    percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,\n                });\n            }\n        }\n        statusBreakdown.sort((a, b) => b.count - a.count);\n        // Build URI / Service Facet Rows\n        const uriSearchLower = uriSearch.trim().toLowerCase();\n        const uriRowsAll = [];\n        let totalDistinctUris = 0;\n        if (useServiceRollup) {\n            const selectedSet = new Set(filter.selectedServiceIds);\n            for (let sId = 0; sId < this.dicts.services.length; sId++) {\n                const c = this.serviceCounts[sId];\n                if (c <= 0 && !selectedSet.has(sId))\n                    continue;\n                totalDistinctUris++;\n                const srv = this.dicts.services[sId];\n                if (uriSearchLower && !srv.label.toLowerCase().includes(uriSearchLower)) {\n                    continue;\n                }\n                uriRowsAll.push({\n                    key: sId,\n                    label: srv.label,\n                    sublabel: srv.serviceType,\n                    category: srv.folder || srv.serviceType,\n                    count: c,\n                    bytes: this.serviceBytes[sId],\n                    totalTimeMs: this.serviceTimes[sId],\n                    avgTimeMs: c > 0 ? this.serviceTimes[sId] / c : 0,\n                    percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,\n                    isSelected: selectedSet.has(sId),\n                });\n            }\n        }\n        else {\n            const selectedSet = new Set(filter.selectedUriIds);\n            for (let uId = 0; uId < this.dicts.uris.length; uId++) {\n                const c = this.uriCounts[uId];\n                if (c <= 0 && !selectedSet.has(uId))\n                    continue;\n                totalDistinctUris++;\n                const u = this.dicts.uris[uId];\n                const srv = this.dicts.services[u.serviceId];\n                if (uriSearchLower &&\n                    !u.stem.toLowerCase().includes(uriSearchLower) &&\n                    !srv.label.toLowerCase().includes(uriSearchLower)) {\n                    continue;\n                }\n                uriRowsAll.push({\n                    key: uId,\n                    label: u.stem,\n                    sublabel: `${srv.label} • ${u.operation}`,\n                    category: u.operation,\n                    count: c,\n                    bytes: this.uriBytes[uId],\n                    totalTimeMs: this.uriTimes[uId],\n                    avgTimeMs: c > 0 ? this.uriTimes[uId] / c : 0,\n                    percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,\n                    isSelected: selectedSet.has(uId),\n                });\n            }\n        }\n        uriRowsAll.sort((a, b) => Number(b.isSelected) - Number(a.isSelected) || b.count - a.count);\n        const uriRows = uriRowsAll.slice(0, topNLimit);\n        // Build User-Agent Facet Rows\n        const uaSearchLower = uaSearch.trim().toLowerCase();\n        const uaRows = [];\n        let totalDistinctUas = 0;\n        const selectedUaIdSet = new Set(filter.selectedUaIds);\n        const selectedUaCatSet = new Set(filter.selectedUaCategories);\n        for (let aId = 0; aId < this.dicts.userAgents.length; aId++) {\n            if (this.uaCounts[aId] > 0)\n                totalDistinctUas++;\n        }\n        if (filter.uaMode === 'category') {\n            const catGroups = new Map();\n            for (const cat of ALL_UA_CATEGORIES) {\n                catGroups.set(cat, { count: 0, bytes: 0, time: 0, children: [] });\n            }\n            for (let aId = 0; aId < this.dicts.userAgents.length; aId++) {\n                const c = this.uaCounts[aId];\n                const isSel = selectedUaIdSet.has(aId);\n                if (c <= 0 && !isSel)\n                    continue;\n                const ua = this.dicts.userAgents[aId];\n                if (uaSearchLower &&\n                    !ua.display.toLowerCase().includes(uaSearchLower) &&\n                    !ua.family.toLowerCase().includes(uaSearchLower) &&\n                    !UA_CATEGORY_LABELS[ua.category].toLowerCase().includes(uaSearchLower)) {\n                    continue;\n                }\n                const grp = catGroups.get(ua.category);\n                grp.count += c;\n                grp.bytes += this.uaBytes[aId];\n                grp.time += this.uaTimes[aId];\n                grp.children.push({\n                    key: aId,\n                    label: ua.display,\n                    sublabel: ua.family,\n                    category: ua.category,\n                    count: c,\n                    bytes: this.uaBytes[aId],\n                    totalTimeMs: this.uaTimes[aId],\n                    avgTimeMs: c > 0 ? this.uaTimes[aId] / c : 0,\n                    percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,\n                    isSelected: isSel,\n                });\n            }\n            for (const cat of ALL_UA_CATEGORIES) {\n                const grp = catGroups.get(cat);\n                const isCatSelected = selectedUaCatSet.has(cat);\n                if (grp.count <= 0 && !isCatSelected && grp.children.length === 0)\n                    continue;\n                grp.children.sort((a, b) => Number(b.isSelected) - Number(a.isSelected) || b.count - a.count);\n                const totalChildrenCount = grp.children.length;\n                const topChildren = grp.children.slice(0, 50);\n                uaRows.push({\n                    key: cat,\n                    label: UA_CATEGORY_LABELS[cat],\n                    sublabel: `${totalChildrenCount.toLocaleString()} distinct strings`,\n                    category: cat,\n                    count: grp.count,\n                    bytes: grp.bytes,\n                    totalTimeMs: grp.time,\n                    avgTimeMs: grp.count > 0 ? grp.time / grp.count : 0,\n                    percent: totalRequests > 0 ? (grp.count / totalRequests) * 100 : 0,\n                    isSelected: isCatSelected,\n                    children: topChildren,\n                });\n            }\n            uaRows.sort((a, b) => Number(b.isSelected) - Number(a.isSelected) || b.count - a.count);\n        }\n        else {\n            const allRawUaRows = [];\n            for (let aId = 0; aId < this.dicts.userAgents.length; aId++) {\n                const c = this.uaCounts[aId];\n                const isSel = selectedUaIdSet.has(aId);\n                if (c <= 0 && !isSel)\n                    continue;\n                const ua = this.dicts.userAgents[aId];\n                if (uaSearchLower &&\n                    !ua.display.toLowerCase().includes(uaSearchLower) &&\n                    !ua.family.toLowerCase().includes(uaSearchLower)) {\n                    continue;\n                }\n                allRawUaRows.push({\n                    key: aId,\n                    label: ua.display,\n                    sublabel: `${UA_CATEGORY_LABELS[ua.category]} • ${ua.family}`,\n                    category: ua.category,\n                    count: c,\n                    bytes: this.uaBytes[aId],\n                    totalTimeMs: this.uaTimes[aId],\n                    avgTimeMs: c > 0 ? this.uaTimes[aId] / c : 0,\n                    percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,\n                    isSelected: isSel,\n                });\n            }\n            allRawUaRows.sort((a, b) => Number(b.isSelected) - Number(a.isSelected) || b.count - a.count);\n            uaRows.push(...allRawUaRows.slice(0, topNLimit));\n        }\n        // Build Referer Facet Rows at active depth\n        const refSearchLower = refererSearch.trim().toLowerCase();\n        const selectedRefSet = new Set(filter.selectedRefererKeys);\n        const allRefRows = [];\n        let totalDistinctReferers = 0;\n        for (let gId = 0; gId < numRefGroups; gId++) {\n            const c = refGroupCounts[gId];\n            const label = refMapping.groupLabels[gId];\n            const isSel = selectedRefSet.has(label);\n            if (c <= 0 && !isSel)\n                continue;\n            totalDistinctReferers++;\n            if (refSearchLower && !label.toLowerCase().includes(refSearchLower)) {\n                continue;\n            }\n            allRefRows.push({\n                key: label,\n                label,\n                count: c,\n                bytes: refGroupBytes[gId],\n                totalTimeMs: refGroupTimes[gId],\n                avgTimeMs: c > 0 ? refGroupTimes[gId] / c : 0,\n                percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,\n                isSelected: isSel,\n            });\n        }\n        allRefRows.sort((a, b) => Number(b.isSelected) - Number(a.isSelected) || b.count - a.count);\n        const refererRows = allRefRows.slice(0, topNLimit);\n        // Build exact metrics lookup for tagged referers and their active-depth matches\n        const refererMetricsByKey = {};\n        for (const r of refererRows) {\n            const k = String(r.key);\n            refererMetricsByKey[k] = {\n                key: k,\n                count: r.count,\n                bytes: r.bytes,\n                totalTimeMs: r.totalTimeMs,\n                avgTimeMs: r.avgTimeMs,\n                percent: r.percent,\n            };\n        }\n        if (hasTaggedKeys && filter.taggedRefererKeys) {\n            const numReferers = this.dicts.referers.length;\n            for (const targetKey of filter.taggedRefererKeys) {\n                const mask = this.getRefererTargetMask(targetKey);\n                let c = 0;\n                let b = 0;\n                let t = 0;\n                for (let r = 0; r < numReferers; r++) {\n                    if (mask[r] === 1) {\n                        c += this.refererCounts[r];\n                        b += this.refererBytes[r];\n                        t += this.refererTimes[r];\n                    }\n                }\n                const summary = {\n                    key: targetKey,\n                    count: c,\n                    bytes: b,\n                    totalTimeMs: t,\n                    avgTimeMs: c > 0 ? t / c : 0,\n                    percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,\n                };\n                refererMetricsByKey[targetKey] = summary;\n                refererMetricsByKey[normalizeRefererKeyWorker(targetKey)] = summary;\n            }\n            // Also include active-depth group rows that match any tagged referer key even if outside topNLimit\n            const normalizedTargets = filter.taggedRefererKeys.map(normalizeRefererKeyWorker);\n            for (let gId = 0; gId < numRefGroups; gId++) {\n                const c = refGroupCounts[gId];\n                if (c <= 0)\n                    continue;\n                const label = refMapping.groupLabels[gId];\n                if (refererMetricsByKey[label])\n                    continue;\n                for (const targ of normalizedTargets) {\n                    if (doesRefererKeyMatchTarget(label, targ)) {\n                        const b = refGroupBytes[gId];\n                        const t = refGroupTimes[gId];\n                        refererMetricsByKey[label] = {\n                            key: label,\n                            count: c,\n                            bytes: b,\n                            totalTimeMs: t,\n                            avgTimeMs: c > 0 ? t / c : 0,\n                            percent: totalRequests > 0 ? (c / totalRequests) * 100 : 0,\n                        };\n                        break;\n                    }\n                }\n            }\n        }\n        let ruleImpact;\n        if (filter.ruleGroups) {\n            const byGroupId = {};\n            for (const g of filter.ruleGroups) {\n                byGroupId[g.id] = {\n                    blockedRequests: 0,\n                    blockedBytes: 0,\n                    matchedScopeRequests: 0,\n                };\n            }\n            for (const cg of compiledRules) {\n                byGroupId[cg.id] = {\n                    blockedRequests: cg.blockedRequests,\n                    blockedBytes: cg.blockedBytes,\n                    matchedScopeRequests: cg.matchedScopeRequests,\n                };\n            }\n            ruleImpact = {\n                totalEvaluatedRequests: totalRequests,\n                totalEvaluatedBytes: totalBytes,\n                blockedRequests: simBlockedRequests,\n                blockedBytes: simBlockedBytes,\n                blockedPercent: totalRequests > 0 ? (simBlockedRequests / totalRequests) * 100 : 0,\n                allowedRequests: Math.max(0, totalRequests - simBlockedRequests),\n                allowedBytes: Math.max(0, totalBytes - simBlockedBytes),\n                byGroupId,\n            };\n        }\n        const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();\n        return {\n            totalRequests,\n            totalBytes,\n            totalTimeMs,\n            avgTimeMs: totalRequests > 0 ? totalTimeMs / totalRequests : 0,\n            matchedTuples,\n            queryElapsedMs: Math.round((t1 - t0) * 100) / 100,\n            timeGranularity,\n            timeSeries,\n            hourOfDayHistogram: Array.from(hourOfDayHistogram),\n            dayOfWeekHistogram: Array.from(dayOfWeekHistogram),\n            statusBreakdown,\n            uriRows,\n            uaRows,\n            refererRows,\n            refererMetricsByKey,\n            ruleImpact,\n            totalDistinctUris,\n            totalDistinctUas,\n            totalDistinctReferers,\n        };\n    }\n    /**\n     * Evaluates a set of `RewriteRuleGroup` definitions against the active `FilterState`\n     * and returns the simulated traffic impact (`RuleImpactSummary`).\n     */\n    evaluateRuleGroupsImpact(filter, groups, tags = []) {\n        const res = this.executeQuery({\n            ...filter,\n            ruleGroups: [...groups],\n            refererTags: [...tags],\n        });\n        return (res.ruleImpact || {\n            totalEvaluatedRequests: res.totalRequests,\n            totalEvaluatedBytes: res.totalBytes,\n            blockedRequests: 0,\n            blockedBytes: 0,\n            blockedPercent: 0,\n            allowedRequests: res.totalRequests,\n            allowedBytes: res.totalBytes,\n            byGroupId: {},\n        });\n    }\n    compileRuleGroups(groups, allTags) {\n        const compiled = [];\n        const numUris = this.dicts.uris.length;\n        const numUas = this.dicts.userAgents.length;\n        const numReferers = this.dicts.referers.length;\n        const tagMap = new Map();\n        for (const t of allTags) {\n            tagMap.set(t.id, t);\n        }\n        for (const group of groups) {\n            if (!group.enabled)\n                continue;\n            const totalItems = group.services.length +\n                group.uris.length +\n                group.userAgents.length +\n                group.referers.length +\n                group.refererTags.length;\n            if (totalItems === 0)\n                continue;\n            const allowedServices = group.services.filter((s) => s.decision === 'allow');\n            const blockedServices = group.services.filter((s) => s.decision === 'block');\n            const allowedUris = group.uris.filter((u) => u.decision === 'allow');\n            const blockedUris = group.uris.filter((u) => u.decision === 'block');\n            const allowedUas = group.userAgents.filter((u) => u.decision === 'allow');\n            const blockedUas = group.userAgents.filter((u) => u.decision === 'block');\n            const allowedRefKeys = [];\n            const blockedRefKeys = [];\n            for (const r of group.referers) {\n                if (r.decision === 'allow')\n                    allowedRefKeys.push(r.key);\n                else\n                    blockedRefKeys.push(r.key);\n            }\n            for (const rt of group.refererTags) {\n                const tagObj = tagMap.get(rt.tagId) ||\n                    allTags.find((t) => t.name.toLowerCase() === rt.tagName.toLowerCase());\n                if (!tagObj)\n                    continue;\n                for (const item of tagObj.items) {\n                    if (rt.decision === 'allow')\n                        allowedRefKeys.push(item.key);\n                    else\n                        blockedRefKeys.push(item.key);\n                }\n            }\n            const hasUaOrRefConditions = allowedUas.length > 0 ||\n                blockedUas.length > 0 ||\n                allowedRefKeys.length > 0 ||\n                blockedRefKeys.length > 0;\n            const hasAllowedScope = allowedServices.length > 0 || allowedUris.length > 0;\n            const hasBlockedScope = blockedServices.length > 0 || blockedUris.length > 0;\n            const buildUriMask = (srvList, uriList) => {\n                const mask = new Uint8Array(numUris);\n                const srvSet = new Set();\n                const srvLabelLowerSet = new Set();\n                const srvTupleLowerSet = new Set();\n                for (const s of srvList) {\n                    if (typeof s.serviceId === 'number' &&\n                        s.serviceId >= 0 &&\n                        s.serviceId < this.dicts.services.length &&\n                        (!s.label ||\n                            this.dicts.services[s.serviceId].label.trim().toLowerCase() ===\n                                s.label.trim().toLowerCase())) {\n                        srvSet.add(s.serviceId);\n                    }\n                    else {\n                        if (s.label) {\n                            srvLabelLowerSet.add(s.label.trim().toLowerCase());\n                        }\n                        if (s.serviceName) {\n                            srvTupleLowerSet.add(`${(s.folder || '').toLowerCase()}|${s.serviceName.toLowerCase()}|${(s.serviceType || '').toLowerCase()}`);\n                        }\n                    }\n                }\n                if (srvLabelLowerSet.size > 0 || srvTupleLowerSet.size > 0) {\n                    for (let sid = 0; sid < this.dicts.services.length; sid++) {\n                        const se = this.dicts.services[sid];\n                        const tuple = `${(se.folder || '').toLowerCase()}|${se.serviceName.toLowerCase()}|${se.serviceType.toLowerCase()}`;\n                        if (srvLabelLowerSet.has(se.label.trim().toLowerCase()) ||\n                            srvTupleLowerSet.has(tuple)) {\n                            srvSet.add(sid);\n                        }\n                    }\n                }\n                const uriSet = new Set();\n                const uriStemLowerSet = new Set();\n                for (const u of uriList) {\n                    if (typeof u.uriId === 'number' &&\n                        u.uriId >= 0 &&\n                        u.uriId < numUris &&\n                        (!u.stem ||\n                            this.dicts.uris[u.uriId].stem.trim().toLowerCase() ===\n                                u.stem.trim().toLowerCase())) {\n                        uriSet.add(u.uriId);\n                    }\n                    else if (u.stem) {\n                        uriStemLowerSet.add(u.stem.trim().toLowerCase());\n                    }\n                }\n                for (let u = 0; u < numUris; u++) {\n                    if (uriSet.has(u) ||\n                        srvSet.has(this.uriToServiceId[u]) ||\n                        (uriStemLowerSet.size > 0 &&\n                            uriStemLowerSet.has(this.dicts.uris[u].stem.trim().toLowerCase()))) {\n                        mask[u] = 1;\n                    }\n                }\n                return mask;\n            };\n            let unconditionalBlockUriMask = null;\n            if (hasBlockedScope && (!hasUaOrRefConditions || hasAllowedScope)) {\n                unconditionalBlockUriMask = buildUriMask(blockedServices, blockedUris);\n            }\n            let scopeUriMask = null;\n            if (hasAllowedScope) {\n                scopeUriMask = buildUriMask(allowedServices, allowedUris);\n            }\n            else if (hasBlockedScope && hasUaOrRefConditions) {\n                scopeUriMask = buildUriMask(blockedServices, blockedUris);\n            }\n            const buildUaMask = (uaList) => {\n                const mask = new Uint8Array(numUas);\n                const catSet = new Set();\n                const idSet = new Set();\n                const labelLowerSet = new Set();\n                for (const item of uaList) {\n                    if (item.kind === 'category' && item.category) {\n                        catSet.add(item.category);\n                    }\n                    else {\n                        if (typeof item.uaId === 'number') {\n                            idSet.add(item.uaId);\n                        }\n                        if (item.label) {\n                            labelLowerSet.add(item.label.trim().toLowerCase());\n                        }\n                        if (item.raw) {\n                            labelLowerSet.add(item.raw.trim().toLowerCase());\n                        }\n                    }\n                }\n                for (let a = 0; a < numUas; a++) {\n                    const entry = this.dicts.userAgents[a];\n                    if (idSet.has(a) ||\n                        catSet.has(entry.category) ||\n                        labelLowerSet.has(entry.display.toLowerCase()) ||\n                        labelLowerSet.has(entry.raw.toLowerCase())) {\n                        mask[a] = 1;\n                    }\n                }\n                return mask;\n            };\n            const explicitAllowUaOverrideMask = allowedUas.length > 0 ? buildUaMask(allowedUas) : null;\n            let blockedUaMask = null;\n            if (blockedUas.length > 0) {\n                blockedUaMask = buildUaMask(blockedUas);\n                // Explicit raw UA allow overrides a category block\n                const rawAllowedUas = allowedUas.filter((u) => u.kind === 'raw');\n                if (rawAllowedUas.length > 0) {\n                    const rawAllowMask = buildUaMask(rawAllowedUas);\n                    for (let a = 0; a < numUas; a++) {\n                        if (rawAllowMask[a] === 1) {\n                            blockedUaMask[a] = 0;\n                        }\n                    }\n                }\n            }\n            const allowedUaMask = allowedUas.length > 0 ? explicitAllowUaOverrideMask : null;\n            let allowedRefMask = null;\n            if (allowedRefKeys.length > 0) {\n                allowedRefMask = new Uint8Array(numReferers);\n                for (const k of allowedRefKeys) {\n                    const m = this.getRefererTargetMask(k);\n                    for (let r = 0; r < numReferers; r++) {\n                        if (m[r] === 1)\n                            allowedRefMask[r] = 1;\n                    }\n                }\n                if (group.allowEmptyReferer) {\n                    const directMask = this.getRefererTargetMask('(Direct / None)');\n                    for (let r = 0; r < numReferers; r++) {\n                        if (directMask[r] === 1)\n                            allowedRefMask[r] = 1;\n                    }\n                }\n            }\n            let blockedRefMask = null;\n            if (blockedRefKeys.length > 0) {\n                blockedRefMask = new Uint8Array(numReferers);\n                for (const k of blockedRefKeys) {\n                    const m = this.getRefererTargetMask(k);\n                    for (let r = 0; r < numReferers; r++) {\n                        if (m[r] === 1)\n                            blockedRefMask[r] = 1;\n                    }\n                }\n            }\n            compiled.push({\n                id: group.id,\n                exemptHealthChecks: Boolean(group.exemptHealthChecks),\n                unconditionalBlockUriMask,\n                explicitAllowUaOverrideMask,\n                scopeUriMask,\n                blockedUaMask,\n                allowedUaMask,\n                blockedRefMask,\n                allowedRefMask,\n                isPureAllowEndpointRule: hasAllowedScope && !hasUaOrRefConditions,\n                blockedRequests: 0,\n                blockedBytes: 0,\n                matchedScopeRequests: 0,\n            });\n        }\n        return compiled;\n    }\n}\nexports.CubeQueryEngine = CubeQueryEngine;\nfunction normalizeRefererKeyWorker(value) {\n    const trimmed = (value || '').trim();\n    if (!trimmed || trimmed === '-' || trimmed.toLowerCase() === '(direct / none)') {\n        return '(direct / none)';\n    }\n    return trimmed.toLowerCase();\n}\nfunction extractHostWorker(refererKeyOrUrl) {\n    const norm = normalizeRefererKeyWorker(refererKeyOrUrl);\n    if (norm === '(direct / none)')\n        return norm;\n    let working = norm;\n    const schemeMatch = working.match(/^[a-z][a-z0-9+.-]*:\\/\\/(.*)$/i);\n    if (schemeMatch) {\n        working = schemeMatch[1];\n    }\n    else if (working.startsWith('//')) {\n        working = working.slice(2);\n    }\n    const slashIdx = working.search(/[/?#]/);\n    let hostPort = slashIdx >= 0 ? working.slice(0, slashIdx) : working;\n    const atIdx = hostPort.lastIndexOf('@');\n    if (atIdx >= 0)\n        hostPort = hostPort.slice(atIdx + 1);\n    if (!hostPort.startsWith('[')) {\n        const colonIdx = hostPort.indexOf(':');\n        if (colonIdx >= 0)\n            hostPort = hostPort.slice(0, colonIdx);\n    }\n    hostPort = hostPort.replace(/\\.+$/, '').trim();\n    if (hostPort.startsWith('www.') && hostPort.length > 4) {\n        hostPort = hostPort.slice(4);\n    }\n    return hostPort || '(direct / none)';\n}\nfunction isIpLiteralWorker(host) {\n    return /^\\d{1,3}(\\.\\d{1,3}){3}$/.test(host) || host.startsWith('[') || host.includes(':');\n}\nfunction doesRefererKeyMatchTarget(candidate, target) {\n    const candNorm = normalizeRefererKeyWorker(candidate);\n    const targNorm = normalizeRefererKeyWorker(target);\n    if (!candNorm || !targNorm)\n        return false;\n    if (candNorm === targNorm)\n        return true;\n    if (candNorm === '(direct / none)' || targNorm === '(direct / none)')\n        return false;\n    const targetIsFullUrl = targNorm.includes('://') || targNorm.includes('/');\n    if (targetIsFullUrl) {\n        if (candNorm.startsWith(targNorm)) {\n            const nextChar = candNorm.charAt(targNorm.length);\n            if (targNorm.endsWith('/') || nextChar === '/' || nextChar === '?' || nextChar === '#') {\n                return true;\n            }\n        }\n        return false;\n    }\n    const targHost = extractHostWorker(targNorm);\n    const candHost = extractHostWorker(candNorm);\n    if (candHost === targHost)\n        return true;\n    if (!isIpLiteralWorker(targHost) && !isIpLiteralWorker(candHost)) {\n        if (candHost.endsWith('.' + targHost))\n            return true;\n    }\n    return false;\n}\nfunction sliceRefererAtDepth(entry, depth) {\n    if (depth === -1) {\n        return entry.raw === '-' ? '(Direct / None)' : entry.raw;\n    }\n    if (depth === 0 || entry.isIpOrSpecial) {\n        return entry.host;\n    }\n    const count = Math.min(Math.max(1, depth), entry.revLabels.length);\n    const sliced = [];\n    for (let i = count - 1; i >= 0; i--) {\n        sliced.push(entry.revLabels[i]);\n    }\n    return sliced.join('.');\n}\n// Browser Web Worker message loop (active only when running inside a Web Worker)\nconst isBrowserWorker = typeof self !== 'undefined' &&\n    typeof self.postMessage === 'function' &&\n    typeof window === 'undefined';\nif (isBrowserWorker) {\n    let engine = null;\n    const workerSelf = self;\n    workerSelf.onmessage = async (ev) => {\n        const msg = ev.data;\n        if (!msg || typeof msg.type !== 'string')\n            return;\n        try {\n            if (msg.type === 'INIT') {\n                const baseCandidates = ['/data', '../data', './data'];\n                let dicts = null;\n                let cubeBuffer = null;\n                let lastErr = '';\n                for (const base of baseCandidates) {\n                    try {\n                        const [dictRes, cubeRes] = await Promise.all([\n                            fetch(`${base}/dictionaries.json`),\n                            fetch(`${base}/cube.bin`),\n                        ]);\n                        if (dictRes.ok && cubeRes.ok) {\n                            [dicts, cubeBuffer] = await Promise.all([\n                                dictRes.json(),\n                                cubeRes.arrayBuffer(),\n                            ]);\n                            break;\n                        }\n                        lastErr = `HTTP ${dictRes.status}/${cubeRes.status} at ${base}`;\n                    }\n                    catch (e) {\n                        lastErr = e instanceof Error ? e.message : String(e);\n                    }\n                }\n                if (!dicts || !cubeBuffer) {\n                    workerSelf.postMessage({\n                        type: 'NEED_LOCAL_FILES',\n                        reason: lastErr || 'Unable to fetch data files automatically (e.g. opened via file://).',\n                    });\n                    return;\n                }\n                engine = new CubeQueryEngine(dicts, cubeBuffer);\n                workerSelf.postMessage({\n                    type: 'INIT_READY',\n                    hours: dicts.hours,\n                    statuses: dicts.statuses,\n                    stats: dicts.stats,\n                    services: dicts.services,\n                    uris: dicts.uris,\n                    userAgents: dicts.userAgents,\n                });\n            }\n            else if (msg.type === 'INIT_FROM_BUFFERS') {\n                const dicts = msg.dicts;\n                const cubeBuffer = msg.cubeBuffer;\n                engine = new CubeQueryEngine(dicts, cubeBuffer);\n                workerSelf.postMessage({\n                    type: 'INIT_READY',\n                    hours: dicts.hours,\n                    statuses: dicts.statuses,\n                    stats: dicts.stats,\n                    services: dicts.services,\n                    uris: dicts.uris,\n                    userAgents: dicts.userAgents,\n                });\n            }\n            else if (msg.type === 'QUERY') {\n                if (!engine) {\n                    throw new Error('CubeQueryEngine is not initialized yet.');\n                }\n                const result = engine.executeQuery(msg.filter, msg.topNLimit || 150, msg.uriSearch || '', msg.uaSearch || '', msg.refererSearch || '');\n                workerSelf.postMessage({\n                    type: 'QUERY_RESULT',\n                    requestId: msg.requestId,\n                    result,\n                });\n            }\n        }\n        catch (err) {\n            workerSelf.postMessage({\n                type: 'ERROR',\n                error: err instanceof Error ? err.message : String(err),\n            });\n        }\n    };\n}\n";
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
exports.RefererTagStore = exports.TAG_COLOR_PALETTE = exports.TAG_STORAGE_SCHEMA_VERSION = exports.TAG_STORAGE_BACKUP_KEY = exports.TAG_STORAGE_KEY = void 0;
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
 * Backup localStorage key where raw payload is preserved if `TAG_STORAGE_KEY`
 * ever fails JSON parsing or contains an unrecognized schema during an upgrade.
 */
exports.TAG_STORAGE_BACKUP_KEY = 'iis_log_viewer_referer_tags_v1_backup';
exports.TAG_STORAGE_SCHEMA_VERSION = 2;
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
    static sanitizeTag(t, idx) {
        return {
            ...t,
            id: String(t.id || `tag_${Date.now()}_${idx}`),
            name: String(t.name || '').trim() || `Tag ${idx + 1}`,
            color: typeof t.color === 'string' && t.color.startsWith('#')
                ? t.color
                : exports.TAG_COLOR_PALETTE[idx % exports.TAG_COLOR_PALETTE.length],
            items: Array.isArray(t.items)
                ? t.items
                    .filter((it) => it && typeof it.key === 'string' && it.key.trim().length > 0)
                    .map((it) => ({
                    ...it,
                    key: String(it.key).trim(),
                    depthAtTagging: typeof it.depthAtTagging === 'number' ? it.depthAtTagging : 3,
                    addedAt: typeof it.addedAt === 'string' ? it.addedAt : new Date().toISOString(),
                }))
                : [],
        };
    }
    loadFromStorage() {
        const raw = this.storage.getItem(exports.TAG_STORAGE_KEY);
        if (!raw) {
            this.tags = [];
            return;
        }
        try {
            const parsed = JSON.parse(raw);
            const rawTags = Array.isArray(parsed)
                ? parsed
                : parsed && typeof parsed === 'object' && Array.isArray(parsed.tags)
                    ? parsed.tags
                    : null;
            if (rawTags) {
                this.tags = rawTags
                    .filter((t) => t && typeof t.id === 'string' && typeof t.name === 'string')
                    .map((t, idx) => RefererTagStore.sanitizeTag(t, idx));
            }
            else {
                this.storage.setItem(exports.TAG_STORAGE_BACKUP_KEY, raw);
                this.tags = [];
            }
        }
        catch {
            this.storage.setItem(exports.TAG_STORAGE_BACKUP_KEY, raw);
            this.tags = [];
        }
    }
    saveToStorage() {
        const payload = {
            version: exports.TAG_STORAGE_SCHEMA_VERSION,
            tags: this.tags,
        };
        this.storage.setItem(exports.TAG_STORAGE_KEY, JSON.stringify(payload));
    }
    exportJson() {
        return JSON.stringify({
            version: exports.TAG_STORAGE_SCHEMA_VERSION,
            tags: this.tags,
        }, null, 2);
    }
    importJson(jsonString) {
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
            .filter((t) => t && typeof t.id === 'string' && typeof t.name === 'string')
            .map((t, idx) => RefererTagStore.sanitizeTag(t, idx));
        if (sanitized.length === 0) {
            throw new Error('No valid referer tags found in JSON.');
        }
        this.tags = sanitized;
        this.notifyChange();
        return sanitized.length;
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
  __modules["ruleBuilder"] = function(exports, require, module) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RewriteRuleStore = exports.UA_CATEGORY_IIS_REGEX = exports.RULE_STORAGE_SCHEMA_VERSION = exports.RULE_STORAGE_BACKUP_KEY = exports.RULE_STORAGE_KEY = void 0;
exports.escapeRegexLiteral = escapeRegexLiteral;
exports.escapeXmlAttr = escapeXmlAttr;
exports.sanitizeXmlComment = sanitizeXmlComment;
exports.expandRefererKeyToBasePattern = expandRefererKeyToBasePattern;
exports.expandRefererKeysToBasePatterns = expandRefererKeysToBasePatterns;
exports.expandRefererTagToBasePatterns = expandRefererTagToBasePatterns;
exports.buildCombinedRefererAndOriginRegex = buildCombinedRefererAndOriginRegex;
exports.buildServiceUriRegex = buildServiceUriRegex;
exports.buildUriStemRegex = buildUriStemRegex;
exports.buildCombinedScopeUriRegex = buildCombinedScopeUriRegex;
exports.buildUserAgentTargetRegex = buildUserAgentTargetRegex;
exports.buildCombinedUserAgentRegex = buildCombinedUserAgentRegex;
exports.resolveGroupRefererPatternsByMode = resolveGroupRefererPatternsByMode;
exports.generateIisRewriteXml = generateIisRewriteXml;
exports.formatRefererHeaderModeLabel = formatRefererHeaderModeLabel;
exports.generatePolicySummaryMarkdown = generatePolicySummaryMarkdown;
const tags_1 = require("./tags");
const UA_CATEGORY_LABELS = {
    browser: 'Typical Browser',
    gis: 'GIS Client',
    monitoring: 'Monitoring / Health Check',
    bot_script: 'Bots / Scripts',
};
/**
 * Browser localStorage key used to persist user-created IIS URL Rewrite Rule Groups.
 */
exports.RULE_STORAGE_KEY = 'iis_log_viewer_rewrite_rules_v1';
/**
 * Backup localStorage key where raw payload is preserved if `RULE_STORAGE_KEY`
 * ever fails JSON parsing or contains an unrecognized schema during an upgrade.
 */
exports.RULE_STORAGE_BACKUP_KEY = 'iis_log_viewer_rewrite_rules_v1_backup';
exports.RULE_STORAGE_SCHEMA_VERSION = 2;
/**
 * Escapes characters that have special meaning in regular expressions.
 */
function escapeRegexLiteral(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
/**
 * Escapes special characters for safe inclusion in XML attribute values and comments.
 */
function escapeXmlAttr(value) {
    return (value || '')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}
/**
 * Sanitizes text for inclusion inside an XML `<!-- ... -->` comment (prevents `--`).
 */
function sanitizeXmlComment(text) {
    return (text || '').replace(/--+/g, '-').trim();
}
/**
 * Checks whether a hostname is an IPv4 or IPv6 literal.
 */
function isIpHost(host) {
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
function expandRefererKeyToBasePattern(refererKeyOrUrl) {
    const norm = (0, tags_1.normalizeRefererKey)(refererKeyOrUrl);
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
    const baseHost = (0, tags_1.extractCandidateHost)(norm);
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
function expandRefererKeysToBasePatterns(keys) {
    const rawExpanded = keys.map((k) => expandRefererKeyToBasePattern(k));
    const uniqueByHost = [];
    const seenHosts = new Set();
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
    const deduplicated = [];
    for (const candidate of uniqueByHost) {
        if (candidate.isDirectEmpty || candidate.isIpLiteral) {
            deduplicated.push(candidate);
            continue;
        }
        const coveredByParent = uniqueByHost.some((other) => !other.isDirectEmpty &&
            !other.isIpLiteral &&
            other.baseHost !== candidate.baseHost &&
            (0, tags_1.doesRefererMatchTarget)(candidate.baseHost, other.baseHost).matched);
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
function expandRefererTagToBasePatterns(tag) {
    return expandRefererKeysToBasePatterns(tag.items.map((it) => it.key));
}
/**
 * Combines multiple `ExpandedRefererBasePattern` items into a single compact IIS regex
 * for `{HTTP_REFERER}` and `{HTTP_ORIGIN}`.
 */
function buildCombinedRefererAndOriginRegex(patterns, includeEmptyDirect = false) {
    const domainPatterns = patterns.filter((p) => !p.isDirectEmpty);
    const hasDirect = includeEmptyDirect || patterns.some((p) => p.isDirectEmpty);
    const subCapableHosts = [];
    const exactIpHosts = [];
    const baseUrls = [];
    for (const p of domainPatterns) {
        baseUrls.push(p.baseUrl);
        if (p.isIpLiteral) {
            exactIpHosts.push(escapeRegexLiteral(p.baseHost));
        }
        else {
            subCapableHosts.push(escapeRegexLiteral(p.baseHost));
        }
    }
    const hostBranches = [];
    if (subCapableHosts.length === 1) {
        hostBranches.push(`([a-z0-9-]+\\.)*${subCapableHosts[0]}`);
    }
    else if (subCapableHosts.length > 1) {
        hostBranches.push(`([a-z0-9-]+\\.)*(${subCapableHosts.join('|')})`);
    }
    if (exactIpHosts.length === 1) {
        hostBranches.push(exactIpHosts[0]);
    }
    else if (exactIpHosts.length > 1) {
        hostBranches.push(`(${exactIpHosts.join('|')})`);
    }
    if (hostBranches.length === 0) {
        return {
            refererPattern: '^(-|)$',
            originPattern: '^(-|)$',
            baseUrls: hasDirect ? ['(Direct / Empty Referer)'] : [],
        };
    }
    const combinedHostGroup = hostBranches.length === 1 ? hostBranches[0] : `(${hostBranches.join('|')})`;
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
function buildServiceUriRegex(service) {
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
function buildUriStemRegex(stem) {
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
function buildCombinedScopeUriRegex(services, uris) {
    const branches = [];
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
exports.UA_CATEGORY_IIS_REGEX = {
    bot_script: '(Trove|python-requests|python-urllib|DeedloreReports|curl|wget|aiohttp|httpx|axios|Go-http-client|Java/|Scrapy|bot|crawler|spider|headless|^-$|^$)',
    gis: '(ArcGIS|ArcMap|ArcCatalog|QGIS|GDAL|OGR|FME|GeoServer|MapInfo)',
    monitoring: '(ELB-HealthChecker|UptimeRobot|Pingdom|Datadog|NewRelic|Nagios|Zabbix|StatusCake|Site24x7)',
    browser: 'Mozilla/5\\.0.*(Chrome|CriOS|Edg|Firefox|FxiOS|Safari)',
};
/**
 * Converts a single `RuleTargetUserAgent` (category or raw UA string) into an IIS
 * `{HTTP_USER_AGENT}` regex fragment.
 */
function buildUserAgentTargetRegex(target) {
    if (target.kind === 'category' && target.category) {
        return exports.UA_CATEGORY_IIS_REGEX[target.category] || escapeRegexLiteral(target.label);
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
function buildCombinedUserAgentRegex(targets) {
    if (targets.length === 0)
        return '';
    const parts = targets.map((t) => buildUserAgentTargetRegex(t)).filter(Boolean);
    if (parts.length === 0)
        return '';
    if (parts.length === 1)
        return parts[0];
    return `(${parts.join('|')})`;
}
/**
 * Internal helper that resolves all Referer and RefererTag targets with a given `decision`
 * (`'allow'` or `'block'`), grouped by effective `RefererHeaderMode` (`'both'`, `'referer'`, `'origin'`).
 */
function resolveGroupRefererPatternsByMode(group, decision, allTags) {
    const byMode = {
        both: [],
        referer: [],
        origin: [],
    };
    const rawKeysByMode = {
        both: [],
        referer: [],
        origin: [],
    };
    const tagComments = [];
    for (const ref of group.referers) {
        if (ref.decision !== decision)
            continue;
        const mode = ref.headerMode || group.refererHeaderMode || 'both';
        rawKeysByMode[mode].push(ref.key);
    }
    const tagMap = new Map();
    for (const t of allTags) {
        tagMap.set(t.id, t);
    }
    for (const tagRef of group.refererTags) {
        if (tagRef.decision !== decision)
            continue;
        const mode = tagRef.headerMode || group.refererHeaderMode || 'both';
        const tagObj = tagMap.get(tagRef.tagId) ||
            allTags.find((t) => t.name.toLowerCase() === tagRef.tagName.toLowerCase());
        if (tagObj && tagObj.items.length > 0) {
            const expanded = expandRefererTagToBasePatterns(tagObj);
            const baseUrls = expanded.map((e) => e.baseUrl).join(', ');
            tagComments.push(`Tag "${tagObj.name}" (${decision.toUpperCase()}, mode=${mode}) expanded to base URLs: ${baseUrls}`);
            for (const item of tagObj.items) {
                rawKeysByMode[mode].push(item.key);
            }
        }
        else {
            tagComments.push(`Tag "${tagRef.tagName}" (${decision.toUpperCase()}, mode=${mode}) [no items found in tag]`);
        }
    }
    for (const mode of ['both', 'referer', 'origin']) {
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
function generateIisRewriteXml(groups, allTags = [], options = {}) {
    const includeWrapper = options.includeWebConfigWrapper !== false;
    const enabledGroups = groups.filter((g) => g.enabled);
    const lines = [];
    if (includeWrapper) {
        lines.push('<?xml version="1.0" encoding="UTF-8"?>');
        lines.push('<configuration>');
        lines.push('  <system.webServer>');
        lines.push('    <rewrite>');
        lines.push('      <rules>');
    }
    else {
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
        const hasAllowedRefs = allowRefResolved.byMode.both.length > 0 ||
            allowRefResolved.byMode.referer.length > 0 ||
            allowRefResolved.byMode.origin.length > 0;
        const hasBlockedRefs = blockRefResolved.byMode.both.length > 0 ||
            blockRefResolved.byMode.referer.length > 0 ||
            blockRefResolved.byMode.origin.length > 0;
        const hasUaOrRefConditions = allowedUas.length > 0 ||
            blockedUas.length > 0 ||
            hasAllowedRefs ||
            hasBlockedRefs;
        const totalTargets = group.services.length +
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
            lines.push(`${indent}  <action type="CustomResponse" statusCode="403" subStatusCode="0" statusReason="Forbidden: Endpoint blocked by policy" statusDescription="Access to this endpoint is blocked by IIS traffic policy." />`);
            lines.push(`${indent}</rule>`);
            emittedRuleCount++;
        }
        // 2. Step A — Explicit Block / "Unless" Rule (Blocked User-Agents and/or Blocked Referers/Origins)
        if (blockedUas.length > 0 || hasBlockedRefs) {
            const denyConditions = [];
            if (blockedUas.length > 0) {
                const uaRegex = buildCombinedUserAgentRegex(blockedUas);
                if (uaRegex) {
                    denyConditions.push(`<add input="{HTTP_USER_AGENT}" pattern="${escapeXmlAttr(uaRegex)}" ignoreCase="true" />`);
                }
            }
            for (const mode of ['both', 'referer', 'origin']) {
                const patterns = blockRefResolved.byMode[mode];
                if (patterns.length === 0)
                    continue;
                const combined = buildCombinedRefererAndOriginRegex(patterns, false);
                if (mode === 'referer' || mode === 'both') {
                    denyConditions.push(`<add input="{HTTP_REFERER}" pattern="${escapeXmlAttr(combined.refererPattern)}" ignoreCase="true" />`);
                }
                if (mode === 'origin' || mode === 'both') {
                    denyConditions.push(`<add input="{HTTP_ORIGIN}" pattern="${escapeXmlAttr(combined.originPattern)}" ignoreCase="true" />`);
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
                lines.push(`${indent}  <action type="CustomResponse" statusCode="403" subStatusCode="0" statusReason="Forbidden: Blocked by traffic policy" statusDescription="Request matched blocked User-Agent, Referer, or Origin policy." />`);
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
            for (const mode of ['both', 'referer', 'origin']) {
                const patterns = allowRefResolved.byMode[mode];
                if (patterns.length === 0)
                    continue;
                const combined = buildCombinedRefererAndOriginRegex(patterns, Boolean(group.allowEmptyReferer));
                if (mode === 'referer' || mode === 'both') {
                    lines.push(`${indent}    <add input="{HTTP_REFERER}" pattern="${escapeXmlAttr(combined.refererPattern)}" negate="true" ignoreCase="true" />`);
                }
                if (mode === 'origin' || mode === 'both') {
                    lines.push(`${indent}    <add input="{HTTP_ORIGIN}" pattern="${escapeXmlAttr(combined.originPattern)}" negate="true" ignoreCase="true" />`);
                }
            }
            lines.push(`${indent}  </conditions>`);
            lines.push(`${indent}  <action type="CustomResponse" statusCode="403" subStatusCode="0" statusReason="Forbidden: Referer or Origin not in allowlist" statusDescription="Access requires an authorized Referer or Origin header." />`);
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
                lines.push(`${indent}    <add input="{HTTP_USER_AGENT}" pattern="${escapeXmlAttr(uaAllowRegex)}" negate="true" ignoreCase="true" />`);
                lines.push(`${indent}  </conditions>`);
                lines.push(`${indent}  <action type="CustomResponse" statusCode="403" subStatusCode="0" statusReason="Forbidden: User-Agent not in allowlist" statusDescription="Access requires an authorized User-Agent." />`);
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
        lines.push(`${indent}<!-- No active allow/block targets selected yet. Toggle Rule Builder Mode and click [Allow] or [Block] on any URI, User-Agent, or Referer row. -->`);
    }
    if (includeWrapper) {
        lines.push('      </rules>');
        lines.push('    </rewrite>');
        lines.push('  </system.webServer>');
        lines.push('</configuration>');
    }
    else {
        lines.push('</rules>');
    }
    return lines.join('\n');
}
/**
 * Builds common safeguard `<add ... />` condition lines (`OPTIONS` preflight exemption,
 * health-check probe exemption, and explicit User-Agent allow exemptions) for `MatchAll` rules.
 */
function buildSafeguardConditionsXml(group, explicitAllowedUas) {
    const conds = [];
    if (group.exemptOptionsRequests) {
        conds.push('<add input="{REQUEST_METHOD}" pattern="^OPTIONS$" negate="true" ignoreCase="true" />');
    }
    if (group.exemptHealthChecks) {
        conds.push('<add input="{HTTP_USER_AGENT}" pattern="(ELB-HealthChecker|UptimeRobot)" negate="true" ignoreCase="true" />');
        conds.push('<add input="{URL}" pattern="^/?arcgis/rest/info/healthCheck" negate="true" ignoreCase="true" />');
    }
    if (explicitAllowedUas.length > 0) {
        const allowUaRegex = buildCombinedUserAgentRegex(explicitAllowedUas);
        if (allowUaRegex) {
            conds.push(`<add input="{HTTP_USER_AGENT}" pattern="${escapeXmlAttr(allowUaRegex)}" negate="true" ignoreCase="true" />`);
        }
    }
    return conds;
}
/**
 * Formats a human-readable label for a `RefererHeaderMode`.
 */
function formatRefererHeaderModeLabel(mode) {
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
function generatePolicySummaryMarkdown(groups, allTags = [], impact) {
    const lines = [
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
        lines.push(`- **Total Evaluated Requests**: ${impact.totalEvaluatedRequests.toLocaleString()}`);
        lines.push(`- **Would Block (HTTP 403)**: ${impact.blockedRequests.toLocaleString()} requests (${impact.blockedPercent.toFixed(2)}%, ${blockedMb} MB)`);
        lines.push(`- **Would Allow**: ${impact.allowedRequests.toLocaleString()} requests (${allowedMb} MB)`);
        lines.push('');
    }
    lines.push('## Rule Groups');
    lines.push('');
    for (const group of groups) {
        lines.push(`### ${group.name} (${group.enabled ? 'Enabled' : 'Disabled'})`);
        if (group.description) {
            lines.push(`> ${group.description}`);
        }
        lines.push(`- **Default Referer/Origin Header Match**: ${formatRefererHeaderModeLabel(group.refererHeaderMode)}`);
        lines.push(`- **Safeguards**: Exempt CORS OPTIONS=${group.exemptOptionsRequests ? 'Yes' : 'No'}, Exempt Health Checks=${group.exemptHealthChecks ? 'Yes' : 'No'}, Allow Empty Referer=${group.allowEmptyReferer ? 'Yes' : 'No'}`);
        if (group.services.length > 0 || group.uris.length > 0) {
            lines.push('- **Target Services & URIs**:');
            for (const s of group.services) {
                lines.push(`  - \`[${s.decision.toUpperCase()}]\` Service: \`${s.label}\``);
            }
            for (const u of group.uris) {
                lines.push(`  - \`[${u.decision.toUpperCase()}]\` URI Stem: \`${u.stem}\``);
            }
        }
        else {
            lines.push('- **Target Services & URIs**: All Endpoints (`.*`)');
        }
        if (group.referers.length > 0 || group.refererTags.length > 0) {
            lines.push('- **Referer & Origin Rules**:');
            for (const r of group.referers) {
                const expanded = expandRefererKeyToBasePattern(r.key);
                const mode = r.headerMode || group.refererHeaderMode;
                lines.push(`  - \`[${r.decision.toUpperCase()}]\` Referer \`${r.key}\` (Base URL: \`${expanded.baseUrl}\`, Match: \`${mode}\`)`);
            }
            for (const rt of group.refererTags) {
                const tagObj = allTags.find((t) => t.id === rt.tagId || t.name === rt.tagName);
                const expandedList = tagObj ? expandRefererTagToBasePatterns(tagObj) : [];
                const baseUrls = expandedList.map((e) => `\`${e.baseUrl}\``).join(', ') || '*(empty tag)*';
                const mode = rt.headerMode || group.refererHeaderMode;
                lines.push(`  - \`[${rt.decision.toUpperCase()}]\` Referer Tag **${rt.tagName}** (Match: \`${mode}\`) -> Base URLs: ${baseUrls}`);
            }
        }
        if (group.userAgents.length > 0) {
            lines.push('- **User-Agent Rules**:');
            for (const ua of group.userAgents) {
                const kindLabel = ua.kind === 'category' && ua.category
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
 * Manages named IIS URL Rewrite Rule Groups (`RewriteRuleGroup[]`) with browser
 * `localStorage` persistence and one-click `Allow` / `Block` item toggling.
 */
class RewriteRuleStore {
    constructor(customStorage) {
        this.groups = [];
        this.activeGroupId = '';
        this.changeListeners = [];
        this.storage = customStorage || RewriteRuleStore.createDefaultStorage();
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
                        // Ignore storage quota errors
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
    static createBlankGroup(indexNumber, name) {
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
        const raw = this.storage.getItem(exports.RULE_STORAGE_KEY);
        if (!raw) {
            const initial = RewriteRuleStore.createBlankGroup(1);
            this.groups = [initial];
            this.activeGroupId = initial.id;
            return;
        }
        try {
            const parsed = JSON.parse(raw);
            const rawGroups = Array.isArray(parsed)
                ? parsed
                : Array.isArray(parsed?.groups)
                    ? parsed.groups
                    : null;
            if (!rawGroups) {
                this.storage.setItem(exports.RULE_STORAGE_BACKUP_KEY, raw);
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
                    this.storage.setItem(exports.RULE_STORAGE_BACKUP_KEY, raw);
                }
                const initial = RewriteRuleStore.createBlankGroup(1);
                this.groups = [initial];
                this.activeGroupId = initial.id;
                return;
            }
            this.groups = sanitized;
            const requestedActive = typeof parsed?.activeGroupId === 'string' ? parsed.activeGroupId : '';
            this.activeGroupId = this.groups.some((g) => g.id === requestedActive)
                ? requestedActive
                : this.groups[0].id;
        }
        catch {
            this.storage.setItem(exports.RULE_STORAGE_BACKUP_KEY, raw);
            const initial = RewriteRuleStore.createBlankGroup(1);
            this.groups = [initial];
            this.activeGroupId = initial.id;
        }
    }
    static sanitizeGroup(raw, fallbackNumber) {
        const now = new Date().toISOString();
        const validMode = (m) => m === 'referer' || m === 'origin' || m === 'both' ? m : 'both';
        const validDecision = (d) => (d === 'allow' ? 'allow' : 'block');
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
                    .filter((s) => s &&
                    (typeof s.serviceId === 'number' ||
                        (typeof s.label === 'string' && s.label.trim().length > 0)))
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
                    .filter((u) => u &&
                    typeof u.stem === 'string' &&
                    u.stem.trim().length > 0)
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
    saveToStorage() {
        const payload = {
            version: exports.RULE_STORAGE_SCHEMA_VERSION,
            activeGroupId: this.activeGroupId,
            groups: this.groups,
        };
        this.storage.setItem(exports.RULE_STORAGE_KEY, JSON.stringify(payload));
    }
    cloneGroup(g) {
        return {
            ...g,
            services: g.services.map((s) => ({ ...s })),
            uris: g.uris.map((u) => ({ ...u })),
            userAgents: g.userAgents.map((ua) => ({ ...ua })),
            referers: g.referers.map((r) => ({ ...r })),
            refererTags: g.refererTags.map((rt) => ({ ...rt })),
        };
    }
    getGroups() {
        return this.groups.map((g) => this.cloneGroup(g));
    }
    getActiveGroupId() {
        return this.activeGroupId;
    }
    getActiveGroup() {
        const found = this.groups.find((g) => g.id === this.activeGroupId) || this.groups[0];
        return this.cloneGroup(found);
    }
    setActiveGroupId(groupId) {
        if (this.groups.some((g) => g.id === groupId)) {
            this.activeGroupId = groupId;
            this.notifyChange();
            return true;
        }
        return false;
    }
    resolveTargetGroup(groupId) {
        const id = groupId || this.activeGroupId;
        return this.groups.find((g) => g.id === id) || this.groups[0];
    }
    createGroup(name) {
        const nextNum = this.groups.length + 1;
        const grp = RewriteRuleStore.createBlankGroup(nextNum, name);
        this.groups.push(grp);
        this.activeGroupId = grp.id;
        this.notifyChange();
        return this.cloneGroup(grp);
    }
    updateGroup(groupId, updates) {
        const grp = this.groups.find((g) => g.id === groupId);
        if (!grp)
            return null;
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
    deleteGroup(groupId) {
        const idx = this.groups.findIndex((g) => g.id === groupId);
        if (idx === -1)
            return false;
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
    clearGroupItems(groupId) {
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
    getServiceDecision(serviceId, groupId, label) {
        const grp = this.resolveTargetGroup(groupId);
        const normLabel = (label || '').trim().toLowerCase();
        const found = grp.services.find((s) => s.serviceId === serviceId ||
            (normLabel.length > 0 && s.label.trim().toLowerCase() === normLabel));
        return found ? found.decision : null;
    }
    toggleServiceDecision(target, decision, groupId) {
        const grp = this.resolveTargetGroup(groupId);
        const normLabel = (target.label || '').trim().toLowerCase();
        const idx = grp.services.findIndex((s) => s.serviceId === target.serviceId ||
            (normLabel.length > 0 && s.label.trim().toLowerCase() === normLabel));
        let result = decision;
        if (idx >= 0) {
            if (grp.services[idx].decision === decision) {
                grp.services.splice(idx, 1);
                result = null;
            }
            else {
                grp.services[idx] = {
                    ...grp.services[idx],
                    ...target,
                    decision,
                };
            }
        }
        else {
            grp.services.push({ ...target, decision });
        }
        grp.updatedAt = new Date().toISOString();
        this.notifyChange();
        return result;
    }
    removeServiceTarget(serviceId, groupId, label) {
        const grp = this.resolveTargetGroup(groupId);
        const normLabel = (label || '').trim().toLowerCase();
        const before = grp.services.length;
        grp.services = grp.services.filter((s) => s.serviceId !== serviceId &&
            !(normLabel.length > 0 && s.label.trim().toLowerCase() === normLabel));
        if (grp.services.length !== before) {
            grp.updatedAt = new Date().toISOString();
            this.notifyChange();
            return true;
        }
        return false;
    }
    // --- URI Targets ---
    getUriDecision(uriId, groupId, stem) {
        const grp = this.resolveTargetGroup(groupId);
        const normStem = (stem || '').trim().toLowerCase();
        const found = grp.uris.find((u) => u.uriId === uriId ||
            (normStem.length > 0 && u.stem.trim().toLowerCase() === normStem));
        return found ? found.decision : null;
    }
    toggleUriDecision(target, decision, groupId) {
        const grp = this.resolveTargetGroup(groupId);
        const normStem = (target.stem || '').trim().toLowerCase();
        const idx = grp.uris.findIndex((u) => u.uriId === target.uriId ||
            (normStem.length > 0 && u.stem.trim().toLowerCase() === normStem));
        let result = decision;
        if (idx >= 0) {
            if (grp.uris[idx].decision === decision) {
                grp.uris.splice(idx, 1);
                result = null;
            }
            else {
                grp.uris[idx] = {
                    ...grp.uris[idx],
                    ...target,
                    decision,
                };
            }
        }
        else {
            grp.uris.push({ ...target, decision });
        }
        grp.updatedAt = new Date().toISOString();
        this.notifyChange();
        return result;
    }
    removeUriTarget(uriId, groupId, stem) {
        const grp = this.resolveTargetGroup(groupId);
        const normStem = (stem || '').trim().toLowerCase();
        const before = grp.uris.length;
        grp.uris = grp.uris.filter((u) => u.uriId !== uriId &&
            !(normStem.length > 0 && u.stem.trim().toLowerCase() === normStem));
        if (grp.uris.length !== before) {
            grp.updatedAt = new Date().toISOString();
            this.notifyChange();
            return true;
        }
        return false;
    }
    // --- User-Agent Targets ---
    getUserAgentDecision(key, groupId, labelOrRaw) {
        const grp = this.resolveTargetGroup(groupId);
        const normText = (labelOrRaw || '').trim().toLowerCase();
        const found = grp.userAgents.find((ua) => {
            if (ua.key === key)
                return true;
            if (normText.length > 0 && ua.kind === 'raw') {
                if (ua.label.trim().toLowerCase() === normText)
                    return true;
                if (ua.raw && ua.raw.trim().toLowerCase() === normText)
                    return true;
            }
            return false;
        });
        return found ? found.decision : null;
    }
    toggleUserAgentDecision(target, decision, groupId) {
        const grp = this.resolveTargetGroup(groupId);
        const normLabel = (target.label || '').trim().toLowerCase();
        const normRaw = (target.raw || '').trim().toLowerCase();
        const idx = grp.userAgents.findIndex((ua) => {
            if (ua.key === target.key)
                return true;
            if (target.kind === 'category' && ua.kind === 'category' && target.category && ua.category === target.category) {
                return true;
            }
            if (target.kind === 'raw' && ua.kind === 'raw') {
                if (typeof target.uaId === 'number' && ua.uaId === target.uaId)
                    return true;
                const candLabel = ua.label.trim().toLowerCase();
                const candRaw = (ua.raw || '').trim().toLowerCase();
                if (normRaw.length > 0 && (candRaw === normRaw || candLabel === normRaw))
                    return true;
                if (normLabel.length > 0 && (candLabel === normLabel || candRaw === normLabel))
                    return true;
            }
            return false;
        });
        let result = decision;
        if (idx >= 0) {
            if (grp.userAgents[idx].decision === decision) {
                grp.userAgents.splice(idx, 1);
                result = null;
            }
            else {
                grp.userAgents[idx] = {
                    ...grp.userAgents[idx],
                    ...target,
                    decision,
                };
            }
        }
        else {
            grp.userAgents.push({ ...target, decision });
        }
        grp.updatedAt = new Date().toISOString();
        this.notifyChange();
        return result;
    }
    removeUserAgentTarget(key, groupId, labelOrRaw) {
        const grp = this.resolveTargetGroup(groupId);
        const normText = (labelOrRaw || '').trim().toLowerCase();
        const before = grp.userAgents.length;
        grp.userAgents = grp.userAgents.filter((ua) => {
            if (ua.key === key)
                return false;
            if (normText.length > 0 && ua.kind === 'raw') {
                if (ua.label.trim().toLowerCase() === normText)
                    return false;
                if (ua.raw && ua.raw.trim().toLowerCase() === normText)
                    return false;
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
    getRefererDecision(refererKey, groupId) {
        const grp = this.resolveTargetGroup(groupId);
        const norm = (0, tags_1.normalizeRefererKey)(refererKey);
        const found = grp.referers.find((r) => (0, tags_1.normalizeRefererKey)(r.key) === norm);
        return found ? found.decision : null;
    }
    toggleRefererDecision(refererKey, decision, headerMode, groupId) {
        const grp = this.resolveTargetGroup(groupId);
        const norm = (0, tags_1.normalizeRefererKey)(refererKey);
        const idx = grp.referers.findIndex((r) => (0, tags_1.normalizeRefererKey)(r.key) === norm);
        let result = decision;
        if (idx >= 0) {
            if (grp.referers[idx].decision === decision) {
                grp.referers.splice(idx, 1);
                result = null;
            }
            else {
                grp.referers[idx].decision = decision;
                if (headerMode)
                    grp.referers[idx].headerMode = headerMode;
            }
        }
        else {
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
    setRefererHeaderModeForItem(refererKey, headerMode, groupId) {
        const grp = this.resolveTargetGroup(groupId);
        const norm = (0, tags_1.normalizeRefererKey)(refererKey);
        const found = grp.referers.find((r) => (0, tags_1.normalizeRefererKey)(r.key) === norm);
        if (found) {
            found.headerMode = headerMode;
            grp.updatedAt = new Date().toISOString();
            this.notifyChange();
        }
    }
    removeRefererTarget(refererKey, groupId) {
        const grp = this.resolveTargetGroup(groupId);
        const norm = (0, tags_1.normalizeRefererKey)(refererKey);
        const before = grp.referers.length;
        grp.referers = grp.referers.filter((r) => (0, tags_1.normalizeRefererKey)(r.key) !== norm);
        if (grp.referers.length !== before) {
            grp.updatedAt = new Date().toISOString();
            this.notifyChange();
            return true;
        }
        return false;
    }
    // --- Referer Tag Targets ---
    getRefererTagDecision(tagId, groupId, tagName) {
        const grp = this.resolveTargetGroup(groupId);
        const normName = (tagName || '').trim().toLowerCase();
        const found = grp.refererTags.find((rt) => rt.tagId === tagId ||
            (normName.length > 0 && rt.tagName.trim().toLowerCase() === normName));
        return found ? found.decision : null;
    }
    toggleRefererTagDecision(tag, decision, headerMode, groupId) {
        const grp = this.resolveTargetGroup(groupId);
        const normName = (tag.name || '').trim().toLowerCase();
        const idx = grp.refererTags.findIndex((rt) => rt.tagId === tag.id ||
            (normName.length > 0 && rt.tagName.trim().toLowerCase() === normName));
        let result = decision;
        if (idx >= 0) {
            if (grp.refererTags[idx].decision === decision) {
                grp.refererTags.splice(idx, 1);
                result = null;
            }
            else {
                grp.refererTags[idx].decision = decision;
                grp.refererTags[idx].tagId = tag.id;
                grp.refererTags[idx].tagName = tag.name;
                if (headerMode)
                    grp.refererTags[idx].headerMode = headerMode;
            }
        }
        else {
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
    setRefererTagHeaderModeForItem(tagId, headerMode, groupId) {
        const grp = this.resolveTargetGroup(groupId);
        const found = grp.refererTags.find((rt) => rt.tagId === tagId);
        if (found) {
            found.headerMode = headerMode;
            grp.updatedAt = new Date().toISOString();
            this.notifyChange();
        }
    }
    removeRefererTagTarget(tagId, groupId, tagName) {
        const grp = this.resolveTargetGroup(groupId);
        const normName = (tagName || '').trim().toLowerCase();
        const before = grp.refererTags.length;
        grp.refererTags = grp.refererTags.filter((rt) => rt.tagId !== tagId &&
            !(normName.length > 0 && rt.tagName.trim().toLowerCase() === normName));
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
    reconcileWithDictionaries(lookup) {
        let updatedServices = 0;
        let updatedUris = 0;
        let updatedUserAgents = 0;
        let updatedRefererTags = 0;
        const serviceByLabel = new Map();
        const serviceByTuple = new Map();
        if (lookup.services) {
            for (const s of lookup.services) {
                serviceByLabel.set(s.label.trim().toLowerCase(), s);
                const tupleKey = `${(s.folder || '').toLowerCase()}|${s.serviceName.toLowerCase()}|${s.serviceType.toLowerCase()}`;
                serviceByTuple.set(tupleKey, s);
            }
        }
        const uriByStem = new Map();
        if (lookup.uris) {
            for (const u of lookup.uris) {
                uriByStem.set(u.stem.trim().toLowerCase(), u);
            }
        }
        const uaByString = new Map();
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
        const tagById = new Map();
        const tagByName = new Map();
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
                    const matched = serviceByLabel.get(s.label.trim().toLowerCase()) ||
                        serviceByTuple.get(tupleKey);
                    if (matched) {
                        if (s.serviceId !== matched.id ||
                            s.label !== matched.label ||
                            s.folder !== matched.folder ||
                            s.serviceName !== matched.serviceName ||
                            s.serviceType !== matched.serviceType) {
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
                    if (ua.kind !== 'raw')
                        continue;
                    const rawCandidate = (ua.raw || '').trim().toLowerCase();
                    const labelCandidate = (ua.label || '').trim().toLowerCase();
                    const matched = (rawCandidate ? uaByString.get(rawCandidate) : undefined) ||
                        (labelCandidate ? uaByString.get(labelCandidate) : undefined);
                    if (matched) {
                        const expectedKey = `ua:${matched.id}`;
                        if (ua.uaId !== matched.id ||
                            ua.key !== expectedKey ||
                            !ua.raw) {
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
                    }
                    else {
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
        if (updatedServices > 0 ||
            updatedUris > 0 ||
            updatedUserAgents > 0 ||
            updatedRefererTags > 0) {
            this.saveToStorage();
        }
        return {
            updatedServices,
            updatedUris,
            updatedUserAgents,
            updatedRefererTags,
        };
    }
    exportJson() {
        return JSON.stringify({
            version: exports.RULE_STORAGE_SCHEMA_VERSION,
            activeGroupId: this.activeGroupId,
            groups: this.groups,
        }, null, 2);
    }
    importJson(jsonString) {
        const parsed = JSON.parse(jsonString);
        const rawGroups = Array.isArray(parsed)
            ? parsed
            : Array.isArray(parsed?.groups)
                ? parsed.groups
                : [];
        if (rawGroups.length === 0) {
            throw new Error('No valid rule groups found in JSON.');
        }
        const sanitized = rawGroups.map((g, i) => RewriteRuleStore.sanitizeGroup(g, i + 1));
        this.groups = sanitized;
        this.activeGroupId = sanitized[0].id;
        this.notifyChange();
        return sanitized.length;
    }
}
exports.RewriteRuleStore = RewriteRuleStore;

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
        this.ruleBuilderMode = false;
        this.activeRuleGroup = null;
        this.uriTableBody = options.uriTableBody;
        this.uaTableBody = options.uaTableBody;
        this.refererTableBody = options.refererTableBody;
        this.callbacks = options.callbacks;
    }
    setRuleBuilderState(ruleBuilderMode, activeRuleGroup) {
        this.ruleBuilderMode = ruleBuilderMode;
        this.activeRuleGroup = activeRuleGroup;
    }
    renderRuleActionButtonsHtml(decision, dataAttrs, targetTitle) {
        const allowActive = decision === 'allow' ? 'active' : '';
        const blockActive = decision === 'block' ? 'active' : '';
        return `<span class="rule-row-actions">
      <button type="button" class="rule-action-btn allow-btn ${allowActive}" data-rule-decision="allow" ${dataAttrs} title="Allow ${escapeHtml(targetTitle)} in active IIS Rewrite Rule Group">✓ Allow</button>
      <button type="button" class="rule-action-btn block-btn ${blockActive}" data-rule-decision="block" ${dataAttrs} title="Block (403) ${escapeHtml(targetTitle)} in active IIS Rewrite Rule Group">✕ Block</button>
    </span>`;
    }
    renderUriTable(rows, mode, ruleOptions) {
        if (!rows || rows.length === 0) {
            this.uriTableBody.innerHTML = `<tr><td colspan="4" class="empty-cell">No matching ${mode === 'service' ? 'services' : 'URIs'}</td></tr>`;
            return;
        }
        const isRuleMode = ruleOptions?.ruleBuilderMode !== undefined
            ? ruleOptions.ruleBuilderMode
            : this.ruleBuilderMode;
        const activeGroup = ruleOptions?.activeRuleGroup !== undefined
            ? ruleOptions.activeRuleGroup
            : this.activeRuleGroup;
        const serviceDecisionMap = new Map();
        const serviceDecisionByLabel = new Map();
        const uriDecisionMap = new Map();
        const uriDecisionByStem = new Map();
        if (isRuleMode && activeGroup) {
            for (const s of activeGroup.services) {
                serviceDecisionMap.set(s.serviceId, s.decision);
                if (s.label) {
                    serviceDecisionByLabel.set(s.label.trim().toLowerCase(), s.decision);
                }
            }
            for (const u of activeGroup.uris) {
                uriDecisionMap.set(u.uriId, u.decision);
                if (u.stem) {
                    uriDecisionByStem.set(u.stem.trim().toLowerCase(), u.decision);
                }
            }
        }
        let maxCount = 1;
        for (const r of rows) {
            if (r.count > maxCount)
                maxCount = r.count;
        }
        this.uriTableBody.innerHTML = rows
            .map((row) => {
            const barW = Math.max(1, Math.round((row.count / maxCount) * 100));
            const numKey = Number(row.key);
            const normLabel = (row.label || '').trim().toLowerCase();
            const decision = isRuleMode
                ? mode === 'service'
                    ? serviceDecisionMap.get(numKey) ??
                        serviceDecisionByLabel.get(normLabel) ??
                        null
                    : uriDecisionMap.get(numKey) ??
                        uriDecisionByStem.get(normLabel) ??
                        null
                : null;
            const ruleRowClass = decision === 'allow'
                ? 'rule-row-allowed'
                : decision === 'block'
                    ? 'rule-row-blocked'
                    : '';
            const badgeHtml = row.sublabel
                ? `<span class="row-subbadge">${escapeHtml(row.sublabel)}</span>`
                : '';
            const ruleBtnsHtml = isRuleMode
                ? this.renderRuleActionButtonsHtml(decision, `data-uri-key="${numKey}" data-uri-label="${escapeHtml(row.label)}"`, row.label)
                : '';
            return `
          <tr class="facet-row ${row.isSelected ? 'selected' : ''} ${ruleRowClass}" data-key="${row.key}">
            <td class="col-label" title="${escapeHtml(row.label)}">
              <div class="label-with-bar">
                <div class="pct-bar" style="width:${barW}%"></div>
                <div class="label-content">
                  ${ruleBtnsHtml}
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
        this.uriTableBody.querySelectorAll('.rule-action-btn').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const el = btn;
                const decision = el.dataset.ruleDecision;
                const id = Number(el.dataset.uriKey);
                const label = el.dataset.uriLabel || '';
                if (!decision || isNaN(id))
                    return;
                if (mode === 'service') {
                    this.callbacks.onRuleToggleService?.(id, label, decision);
                }
                else {
                    this.callbacks.onRuleToggleUri?.(id, label, decision);
                }
            });
        });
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
    renderUaTable(rows, mode, ruleOptions) {
        if (!rows || rows.length === 0) {
            this.uaTableBody.innerHTML = `<tr><td colspan="4" class="empty-cell">No matching User-Agents</td></tr>`;
            return;
        }
        const isRuleMode = ruleOptions?.ruleBuilderMode !== undefined
            ? ruleOptions.ruleBuilderMode
            : this.ruleBuilderMode;
        const activeGroup = ruleOptions?.activeRuleGroup !== undefined
            ? ruleOptions.activeRuleGroup
            : this.activeRuleGroup;
        const uaDecisionByKey = new Map();
        const uaDecisionByString = new Map();
        if (isRuleMode && activeGroup) {
            for (const ua of activeGroup.userAgents) {
                uaDecisionByKey.set(ua.key, ua.decision);
                if (ua.kind === 'raw') {
                    if (ua.label) {
                        uaDecisionByString.set(ua.label.trim().toLowerCase(), ua.decision);
                    }
                    if (ua.raw) {
                        uaDecisionByString.set(ua.raw.trim().toLowerCase(), ua.decision);
                    }
                }
            }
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
                const catDecision = isRuleMode ? uaDecisionByKey.get(`cat:${catKey}`) ?? null : null;
                const catRuleRowClass = catDecision === 'allow'
                    ? 'rule-row-allowed'
                    : catDecision === 'block'
                        ? 'rule-row-blocked'
                        : '';
                const catRuleBtns = isRuleMode
                    ? this.renderRuleActionButtonsHtml(catDecision, `data-rule-ua-kind="category" data-rule-ua-cat="${escapeHtml(catKey)}" data-rule-ua-label="${escapeHtml(catRow.label)}"`, catRow.label)
                    : '';
                htmlParts.push(`
          <tr class="facet-row ua-category-row ${catRow.isSelected ? 'selected' : ''} ${catRuleRowClass}" data-cat="${escapeHtml(catKey)}">
            <td class="col-label">
              <div class="label-with-bar">
                <div class="pct-bar ${catBadgeClass}-bar" style="width:${barW}%"></div>
                <div class="label-content">
                  <button type="button" class="expand-btn" data-expand-cat="${escapeHtml(catKey)}" title="Expand / collapse individual User-Agent strings">
                    ${isExpanded ? '▼' : '▶'}
                  </button>
                  ${catRuleBtns}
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
                        const normChildLabel = (child.label || '').trim().toLowerCase();
                        const childDecision = isRuleMode
                            ? uaDecisionByKey.get(`ua:${child.key}`) ??
                                uaDecisionByString.get(normChildLabel) ??
                                null
                            : null;
                        const childRuleRowClass = childDecision === 'allow'
                            ? 'rule-row-allowed'
                            : childDecision === 'block'
                                ? 'rule-row-blocked'
                                : '';
                        const childRuleBtns = isRuleMode
                            ? this.renderRuleActionButtonsHtml(childDecision, `data-rule-ua-kind="raw" data-rule-ua-id="${child.key}" data-rule-ua-label="${escapeHtml(child.label)}" data-rule-ua-sublabel="${escapeHtml(child.sublabel || '')}"`, child.label)
                            : '';
                        htmlParts.push(`
              <tr class="facet-row ua-child-row ${child.isSelected ? 'selected' : ''} ${childRuleRowClass}" data-ua-id="${child.key}">
                <td class="col-label child-indent" title="${escapeHtml(child.label)}">
                  <div class="label-with-bar">
                    <div class="pct-bar child-pct-bar" style="width:${chBarW}%"></div>
                    <div class="label-content">
                      ${childRuleBtns}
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
                    this.renderUaTable(rows, mode, ruleOptions);
                });
            });
            this.attachUaRuleActionListeners();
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
                const normRowLabel = (row.label || '').trim().toLowerCase();
                const rawDecision = isRuleMode
                    ? uaDecisionByKey.get(`ua:${row.key}`) ??
                        uaDecisionByString.get(normRowLabel) ??
                        null
                    : null;
                const rawRuleRowClass = rawDecision === 'allow'
                    ? 'rule-row-allowed'
                    : rawDecision === 'block'
                        ? 'rule-row-blocked'
                        : '';
                const rawRuleBtns = isRuleMode
                    ? this.renderRuleActionButtonsHtml(rawDecision, `data-rule-ua-kind="raw" data-rule-ua-id="${row.key}" data-rule-ua-label="${escapeHtml(row.label)}" data-rule-ua-sublabel="${escapeHtml(row.sublabel || '')}"`, row.label)
                    : '';
                return `
            <tr class="facet-row ${row.isSelected ? 'selected' : ''} ${rawRuleRowClass}" data-ua-id="${row.key}">
              <td class="col-label" title="${escapeHtml(row.label)}">
                <div class="label-with-bar">
                  <div class="pct-bar ${catClass}-bar" style="width:${barW}%"></div>
                  <div class="label-content">
                    ${rawRuleBtns}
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
            this.attachUaRuleActionListeners();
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
    attachUaRuleActionListeners() {
        this.uaTableBody.querySelectorAll('.rule-action-btn').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const el = btn;
                const decision = el.dataset.ruleDecision;
                const kind = el.dataset.ruleUaKind;
                if (!decision)
                    return;
                if (kind === 'category') {
                    const cat = el.dataset.ruleUaCat;
                    const label = el.dataset.ruleUaLabel || '';
                    if (cat) {
                        this.callbacks.onRuleToggleUaCategory?.(cat, label, decision);
                    }
                }
                else {
                    const uaId = Number(el.dataset.ruleUaId);
                    const label = el.dataset.ruleUaLabel || '';
                    const sublabel = el.dataset.ruleUaSublabel || undefined;
                    if (!isNaN(uaId)) {
                        this.callbacks.onRuleToggleUaRaw?.(uaId, label, sublabel, decision);
                    }
                }
            });
        });
    }
    renderRefererTable(rows, tags = [], ruleOptions) {
        if (!rows || rows.length === 0) {
            this.refererTableBody.innerHTML = `<tr><td colspan="4" class="empty-cell">No matching Referers</td></tr>`;
            return;
        }
        const isRuleMode = ruleOptions?.ruleBuilderMode !== undefined
            ? ruleOptions.ruleBuilderMode
            : this.ruleBuilderMode;
        const activeGroup = ruleOptions?.activeRuleGroup !== undefined
            ? ruleOptions.activeRuleGroup
            : this.activeRuleGroup;
        const refererDecisionByNormKey = new Map();
        if (isRuleMode && activeGroup) {
            for (const r of activeGroup.referers) {
                refererDecisionByNormKey.set((0, tags_1.normalizeRefererKey)(r.key), r.decision);
            }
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
            const refDecision = isRuleMode
                ? refererDecisionByNormKey.get((0, tags_1.normalizeRefererKey)(keyStr)) ?? null
                : null;
            const refRuleRowClass = refDecision === 'allow'
                ? 'rule-row-allowed'
                : refDecision === 'block'
                    ? 'rule-row-blocked'
                    : '';
            const refRuleBtns = isRuleMode
                ? this.renderRuleActionButtonsHtml(refDecision, `data-rule-ref-key="${escapeHtml(keyStr)}"`, keyStr)
                : '';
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
        <tr class="facet-row referer-main-row ${row.isSelected ? 'selected' : ''} ${refRuleRowClass}" data-ref-key="${escapeHtml(keyStr)}">
          <td class="col-label" title="${escapeHtml(row.label)}">
            <div class="label-with-bar">
              <div class="pct-bar ref-pct-bar" style="width:${barW}%"></div>
              <div class="label-content">
                ${refRuleBtns}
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
            // When a referer row is selected (filtered) AND we are NOT in Rule Builder Mode,
            // render the quick one-click tag bar directly beneath it.
            // In Rule Builder Mode, suppress this inline tagging bar to avoid UI clutter.
            if (row.isSelected && !isRuleMode) {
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
        this.refererTableBody.querySelectorAll('.rule-action-btn').forEach((btn) => {
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const el = btn;
                const decision = el.dataset.ruleDecision;
                const refKey = el.dataset.ruleRefKey;
                if (decision && refKey !== undefined) {
                    this.callbacks.onRuleToggleReferer?.(refKey, decision);
                }
            });
        });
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
const ruleBuilder_1 = require("./ruleBuilder");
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
        this.serviceEntriesById = new Map();
        this.uriEntries = [];
        this.uaEntries = [];
        this.uaRawById = new Map();
        this.tagStore = new tags_1.RefererTagStore();
        this.ruleStore = new ruleBuilder_1.RewriteRuleStore();
        this.ruleBuilderMode = false;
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
                onRuleToggleService: (serviceId, label, decision) => {
                    const entry = this.resolveServiceTargetInfo(serviceId, label);
                    this.ruleStore.toggleServiceDecision(entry, decision);
                    this.refreshRuleBuilderUIAndQuery();
                },
                onRuleToggleUri: (uriId, stem, decision) => {
                    this.ruleStore.toggleUriDecision({ uriId, stem }, decision);
                    this.refreshRuleBuilderUIAndQuery();
                },
                onRuleToggleUaCategory: (category, label, decision) => {
                    this.ruleStore.toggleUserAgentDecision({
                        key: `cat:${category}`,
                        kind: 'category',
                        category,
                        label: label || UA_CATEGORY_LABELS[category],
                    }, decision);
                    this.refreshRuleBuilderUIAndQuery();
                },
                onRuleToggleUaRaw: (uaId, label, sublabel, decision) => {
                    const rawUa = this.uaRawById.get(uaId) || label;
                    this.ruleStore.toggleUserAgentDecision({
                        key: `ua:${uaId}`,
                        kind: 'raw',
                        uaId,
                        label,
                        raw: rawUa,
                        family: sublabel,
                    }, decision);
                    this.refreshRuleBuilderUIAndQuery();
                },
                onRuleToggleReferer: (refererKey, decision) => {
                    this.ruleStore.toggleRefererDecision(refererKey, decision);
                    this.refreshRuleBuilderUIAndQuery();
                },
            },
        });
        this.initTimeZoneControls();
        this.renderTagFilterBar();
        this.syncRuleBuilderModeUI();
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
                this.servicesById.clear();
                this.serviceEntriesById.clear();
                for (const s of services) {
                    this.servicesById.set(s.id, s.label);
                    this.serviceEntriesById.set(s.id, s);
                }
                this.uriEntries = msg.uris || [];
                this.uaEntries = msg.userAgents || [];
                this.uaRawById.clear();
                for (const ua of this.uaEntries) {
                    this.uaRawById.set(ua.id, ua.raw);
                }
                // Reconcile any stored RewriteRuleStore target IDs against the loaded dictionaries & tags
                this.ruleStore.reconcileWithDictionaries({
                    services,
                    uris: this.uriEntries,
                    userAgents: this.uaEntries,
                    refererTags: this.tagStore.getTags(),
                });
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
        // Rule Builder Mode toggle & Docked Tray events
        document.getElementById('btn-toggle-rule-mode')?.addEventListener('click', () => {
            this.ruleBuilderMode = !this.ruleBuilderMode;
            this.syncRuleBuilderModeUI();
            this.triggerQuery();
        });
        document.getElementById('btn-exit-rule-mode')?.addEventListener('click', () => {
            this.ruleBuilderMode = false;
            this.syncRuleBuilderModeUI();
            this.triggerQuery();
        });
        const trayGroupSelect = document.getElementById('tray-rule-group-select');
        trayGroupSelect?.addEventListener('change', () => {
            if (trayGroupSelect.value) {
                this.ruleStore.setActiveGroupId(trayGroupSelect.value);
                this.refreshRuleBuilderUIAndQuery();
            }
        });
        document.getElementById('btn-tray-new-group')?.addEventListener('click', () => {
            const nextNum = this.ruleStore.getGroups().length + 1;
            const entered = window.prompt('Enter a name for the new Rule Group:', `Rule ${nextNum}: Traffic Policy`);
            if (entered && entered.trim()) {
                this.ruleStore.createGroup(entered.trim());
                this.refreshRuleBuilderUIAndQuery();
            }
        });
        const trayRefModeSelect = document.getElementById('tray-referer-mode-select');
        trayRefModeSelect?.addEventListener('change', () => {
            const mode = trayRefModeSelect.value;
            const active = this.ruleStore.getActiveGroup();
            this.ruleStore.updateGroup(active.id, { refererHeaderMode: mode });
            this.refreshRuleBuilderUIAndQuery();
        });
        const handleTrayTagDecision = (decision) => {
            const tagSelect = document.getElementById('tray-referer-tag-select');
            const tagId = tagSelect?.value || '';
            if (!tagId)
                return;
            const tag = this.tagStore.getTagById(tagId);
            if (!tag)
                return;
            this.ruleStore.toggleRefererTagDecision(tag, decision);
            this.refreshRuleBuilderUIAndQuery();
        };
        document.getElementById('btn-tray-allow-tag')?.addEventListener('click', () => {
            handleTrayTagDecision('allow');
        });
        document.getElementById('btn-tray-block-tag')?.addEventListener('click', () => {
            handleTrayTagDecision('block');
        });
        document.getElementById('btn-tray-clear-group')?.addEventListener('click', () => {
            this.ruleStore.clearGroupItems();
            this.refreshRuleBuilderUIAndQuery();
        });
        document.getElementById('btn-open-rule-modal')?.addEventListener('click', () => {
            this.openRuleBuilderModal();
        });
        // Rule Builder Modal events
        document.getElementById('btn-close-rule-modal')?.addEventListener('click', () => {
            this.closeRuleBuilderModal();
        });
        const ruleModalBackdrop = document.getElementById('rule-builder-modal-backdrop');
        ruleModalBackdrop?.addEventListener('click', (ev) => {
            if (ev.target === ruleModalBackdrop) {
                this.closeRuleBuilderModal();
            }
        });
        window.addEventListener('keydown', (ev) => {
            if (ev.key === 'Escape' &&
                ruleModalBackdrop &&
                !ruleModalBackdrop.classList.contains('hidden')) {
                this.closeRuleBuilderModal();
            }
        });
        const handleModalCreateRuleGroup = () => {
            const inp = document.getElementById('input-new-rule-group-name');
            const customName = inp?.value.trim() || '';
            this.ruleStore.createGroup(customName || undefined);
            if (inp)
                inp.value = '';
            this.refreshRuleBuilderUIAndQuery();
        };
        document
            .getElementById('btn-modal-create-rule-group')
            ?.addEventListener('click', handleModalCreateRuleGroup);
        document
            .getElementById('input-new-rule-group-name')
            ?.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') {
                ev.preventDefault();
                handleModalCreateRuleGroup();
            }
        });
        document.getElementById('btn-copy-rule-xml')?.addEventListener('click', () => {
            this.copyRuleXmlToClipboard();
        });
        document.getElementById('btn-download-rule-xml')?.addEventListener('click', () => {
            this.downloadRuleXmlFile();
        });
        document.getElementById('btn-download-rule-md')?.addEventListener('click', () => {
            this.downloadRuleMarkdownSummary();
        });
        document.getElementById('btn-export-rules-json')?.addEventListener('click', () => {
            this.downloadRulesJsonBackup();
        });
        const importJsonInput = document.getElementById('input-import-rules-json');
        importJsonInput?.addEventListener('change', async () => {
            const file = importJsonInput.files?.[0];
            if (!file)
                return;
            try {
                const text = await file.text();
                this.ruleStore.importJson(text);
                this.ruleStore.reconcileWithDictionaries({
                    services: Array.from(this.serviceEntriesById.values()),
                    uris: this.uriEntries,
                    userAgents: this.uaEntries,
                    refererTags: this.tagStore.getTags(),
                });
                importJsonInput.value = '';
                this.refreshRuleBuilderUIAndQuery();
            }
            catch (err) {
                alert(`Failed to import Rule Groups JSON: ${String(err)}`);
            }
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
        // Bounds-check numeric dictionary IDs in URL hash so out-of-range IDs never break queries
        if (this.serviceEntriesById.size > 0) {
            parsed.filter.selectedServiceIds = (parsed.filter.selectedServiceIds || []).filter((id) => this.serviceEntriesById.has(id));
        }
        if (this.uriEntries.length > 0) {
            parsed.filter.selectedUriIds = (parsed.filter.selectedUriIds || []).filter((id) => Number.isInteger(id) && id >= 0 && id < this.uriEntries.length);
        }
        if (this.uaEntries.length > 0) {
            parsed.filter.selectedUaIds = (parsed.filter.selectedUaIds || []).filter((id) => Number.isInteger(id) && id >= 0 && id < this.uaEntries.length);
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
        this.ruleStore.reconcileWithDictionaries({
            refererTags: this.tagStore.getTags(),
        });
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
    resolveServiceTargetInfo(serviceId, fallbackLabel) {
        const known = this.serviceEntriesById.get(serviceId);
        if (known) {
            return {
                serviceId: known.id,
                label: known.label,
                folder: known.folder,
                serviceName: known.serviceName,
                serviceType: known.serviceType,
            };
        }
        // Fallback parser for "<Folder>/<Service> (<ServiceType>)" or "[System] /path"
        const lbl = (fallbackLabel || this.servicesById.get(serviceId) || `Service_${serviceId}`).trim();
        if (lbl.startsWith('[System]')) {
            const sysPath = lbl.replace(/^\[System\]\s*/, '').trim() || '/';
            return {
                serviceId,
                label: lbl,
                folder: null,
                serviceName: sysPath,
                serviceType: 'System',
            };
        }
        const match = lbl.match(/^(?:([^/]+)\/)?([^\s(]+)\s*\(([^)]+)\)$/);
        if (match) {
            return {
                serviceId,
                label: lbl,
                folder: match[1] || null,
                serviceName: match[2],
                serviceType: match[3],
            };
        }
        return {
            serviceId,
            label: lbl,
            folder: null,
            serviceName: lbl,
            serviceType: 'MapServer',
        };
    }
    getTotalRuleTargetCount() {
        let total = 0;
        for (const g of this.ruleStore.getGroups()) {
            total +=
                g.services.length +
                    g.uris.length +
                    g.userAgents.length +
                    g.referers.length +
                    g.refererTags.length;
        }
        return total;
    }
    syncRuleBuilderModeUI() {
        const toggleBtn = document.getElementById('btn-toggle-rule-mode');
        if (toggleBtn) {
            toggleBtn.classList.toggle('active', this.ruleBuilderMode);
        }
        const countPill = document.getElementById('rule-mode-count-pill');
        if (countPill) {
            countPill.textContent = String(this.getTotalRuleTargetCount());
        }
        // Declutter Referers header in Rule Builder Mode: hide "🏷 Tags & Export" button
        // while keeping "#referer-tag-filter-bar" visible for slicing traffic by tag
        const openTagsBtn = document.getElementById('btn-open-tags-modal');
        if (openTagsBtn) {
            openTagsBtn.classList.toggle('hidden', this.ruleBuilderMode);
        }
        const tray = document.getElementById('rule-builder-tray');
        if (tray) {
            tray.classList.toggle('hidden', !this.ruleBuilderMode);
        }
        document.body.classList.toggle('rule-builder-active', this.ruleBuilderMode);
        this.tables.setRuleBuilderState(this.ruleBuilderMode, this.ruleStore.getActiveGroup());
        this.renderRuleBuilderTray();
    }
    refreshRuleBuilderUIAndQuery() {
        this.syncRuleBuilderModeUI();
        this.renderRuleBuilderModal();
        this.triggerQuery();
    }
    renderRuleBuilderTray() {
        const groups = this.ruleStore.getGroups();
        const activeGroup = this.ruleStore.getActiveGroup();
        const groupSelect = document.getElementById('tray-rule-group-select');
        if (groupSelect) {
            groupSelect.innerHTML = groups
                .map((g) => {
                const itemCount = g.services.length +
                    g.uris.length +
                    g.userAgents.length +
                    g.referers.length +
                    g.refererTags.length;
                return `<option value="${(0, tables_1.escapeHtml)(g.id)}" ${g.id === activeGroup.id ? 'selected' : ''}>${(0, tables_1.escapeHtml)(g.name)} (${itemCount})</option>`;
            })
                .join('');
        }
        const refModeSelect = document.getElementById('tray-referer-mode-select');
        if (refModeSelect) {
            refModeSelect.value = activeGroup.refererHeaderMode;
        }
        // Populate saved Referer Tags dropdown in tray for quick one-click Allow/Block Tag assignment
        const tagQuickWrap = document.getElementById('tray-tag-quick-wrap');
        const tagSelect = document.getElementById('tray-referer-tag-select');
        const allTags = this.tagStore.getTags();
        if (tagQuickWrap && tagSelect) {
            if (allTags.length === 0) {
                tagQuickWrap.classList.add('hidden');
            }
            else {
                tagQuickWrap.classList.remove('hidden');
                const prevVal = tagSelect.value;
                tagSelect.innerHTML = allTags
                    .map((t) => {
                    const existing = activeGroup.refererTags.find((rt) => rt.tagId === t.id);
                    const statusSuffix = existing ? ` [${existing.decision.toUpperCase()}]` : '';
                    return `<option value="${(0, tables_1.escapeHtml)(t.id)}">🏷 ${(0, tables_1.escapeHtml)(t.name)} (${t.items.length})${statusSuffix}</option>`;
                })
                    .join('');
                if (prevVal && allTags.some((t) => t.id === prevVal)) {
                    tagSelect.value = prevVal;
                }
            }
        }
        // Active group Allow / Block item counts
        const summaryEl = document.getElementById('tray-group-summary');
        if (summaryEl) {
            const allowCount = activeGroup.services.filter((s) => s.decision === 'allow').length +
                activeGroup.uris.filter((u) => u.decision === 'allow').length +
                activeGroup.userAgents.filter((ua) => ua.decision === 'allow').length +
                activeGroup.referers.filter((r) => r.decision === 'allow').length +
                activeGroup.refererTags.filter((rt) => rt.decision === 'allow').length;
            const blockCount = activeGroup.services.filter((s) => s.decision === 'block').length +
                activeGroup.uris.filter((u) => u.decision === 'block').length +
                activeGroup.userAgents.filter((ua) => ua.decision === 'block').length +
                activeGroup.referers.filter((r) => r.decision === 'block').length +
                activeGroup.refererTags.filter((rt) => rt.decision === 'block').length;
            summaryEl.innerHTML = `
        <span class="tray-summary-pill allow" title="Items marked Allow in ${(0, tables_1.escapeHtml)(activeGroup.name)}">✓ Allow: ${allowCount}</span>
        <span class="tray-summary-pill block" title="Items marked Block (403) in ${(0, tables_1.escapeHtml)(activeGroup.name)}">✕ Block: ${blockCount}</span>
      `;
        }
        // Live traffic impact simulation badge
        const impactEl = document.getElementById('tray-impact-badge');
        if (impactEl) {
            const impact = this.lastQueryResult?.ruleImpact;
            if (impact && impact.totalEvaluatedRequests > 0) {
                impactEl.textContent = `Would Block (403): ${impact.blockedRequests.toLocaleString()} reqs (${impact.blockedPercent.toFixed(1)}% • ${(0, charts_1.formatBytesCompact)(impact.blockedBytes)})`;
            }
            else {
                impactEl.textContent = 'Simulated Impact: 0 blocked';
            }
        }
    }
    openRuleBuilderModal() {
        const modal = document.getElementById('rule-builder-modal-backdrop');
        if (modal) {
            modal.classList.remove('hidden');
            this.renderRuleBuilderModal();
        }
    }
    closeRuleBuilderModal() {
        const modal = document.getElementById('rule-builder-modal-backdrop');
        if (modal) {
            modal.classList.add('hidden');
        }
    }
    renderRuleBuilderModal() {
        const modal = document.getElementById('rule-builder-modal-backdrop');
        if (!modal || modal.classList.contains('hidden'))
            return;
        const groups = this.ruleStore.getGroups();
        const activeGroup = this.ruleStore.getActiveGroup();
        const allTags = this.tagStore.getTags();
        const impact = this.lastQueryResult?.ruleImpact;
        // 1. Render Rule Group Tabs
        const tabsEl = document.getElementById('rule-modal-group-tabs');
        if (tabsEl) {
            tabsEl.innerHTML = groups
                .map((g) => {
                const itemCount = g.services.length +
                    g.uris.length +
                    g.userAgents.length +
                    g.referers.length +
                    g.refererTags.length;
                const grpImpact = impact?.byGroupId[g.id];
                const blockedSub = grpImpact && grpImpact.blockedRequests > 0
                    ? ` • ${grpImpact.blockedRequests.toLocaleString()} blocked`
                    : '';
                return `<button type="button" class="modal-tag-tab ${g.id === activeGroup.id ? 'active' : ''}" data-rule-group-tab="${(0, tables_1.escapeHtml)(g.id)}">
            <span>${g.enabled ? '🟢' : '⚪'} ${(0, tables_1.escapeHtml)(g.name)}</span>
            <span class="tag-pill-count">(${itemCount}${blockedSub})</span>
          </button>`;
            })
                .join('');
            tabsEl.querySelectorAll('[data-rule-group-tab]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const gId = btn.dataset.ruleGroupTab;
                    if (gId) {
                        this.ruleStore.setActiveGroupId(gId);
                        this.syncRuleBuilderModeUI();
                        this.renderRuleBuilderModal();
                    }
                });
            });
        }
        // 2. Render Active Rule Group Config & Safety Toggles
        const configEl = document.getElementById('rule-modal-active-group-config');
        if (configEl) {
            configEl.innerHTML = `
        <div class="rule-config-left">
          <label class="checkbox-label" title="Enable or disable this Rule Group in XML output and traffic impact simulation">
            <input type="checkbox" id="modal-rule-enabled" ${activeGroup.enabled ? 'checked' : ''} />
            <span>Enabled</span>
          </label>
          <input type="text" id="modal-rule-name-input" class="facet-search" value="${(0, tables_1.escapeHtml)(activeGroup.name)}" maxlength="60" style="width: 220px;" title="Rule Group Name" />
          <button type="button" id="btn-modal-save-rule-name" class="pill-btn">Rename</button>

          <label class="rule-tray-field-label" for="modal-rule-ref-mode">Default Referer Match:</label>
          <select id="modal-rule-ref-mode" class="rule-tray-select">
            <option value="both" ${activeGroup.refererHeaderMode === 'both' ? 'selected' : ''}>Referer or Origin (Both)</option>
            <option value="referer" ${activeGroup.refererHeaderMode === 'referer' ? 'selected' : ''}>Referer Only ({HTTP_REFERER})</option>
            <option value="origin" ${activeGroup.refererHeaderMode === 'origin' ? 'selected' : ''}>Origin Only ({HTTP_ORIGIN})</option>
          </select>
        </div>

        <div class="rule-config-right">
          <label class="checkbox-label" title="Exempt HTTP OPTIONS CORS preflight requests from 403 blocks">
            <input type="checkbox" id="modal-rule-exempt-options" ${activeGroup.exemptOptionsRequests ? 'checked' : ''} />
            <span>Exempt CORS OPTIONS</span>
          </label>
          <label class="checkbox-label" title="Exempt ELB-HealthChecker, UptimeRobot, and /arcgis/rest/info/healthCheck probes">
            <input type="checkbox" id="modal-rule-exempt-health" ${activeGroup.exemptHealthChecks ? 'checked' : ''} />
            <span>Exempt Health Checks</span>
          </label>
          <label class="checkbox-label" title="Allow requests with an empty/direct '-' Referer when enforcing a Referer allowlist">
            <input type="checkbox" id="modal-rule-allow-empty-ref" ${activeGroup.allowEmptyReferer ? 'checked' : ''} />
            <span>Allow Empty Referer (-)</span>
          </label>
          <button type="button" id="btn-modal-clear-group" class="pill-btn" title="Remove all targets from this Rule Group">Clear Items</button>
          <button type="button" id="btn-modal-delete-group" class="btn-danger-sm" title="Delete this Rule Group">Delete Group</button>
        </div>
      `;
            document.getElementById('modal-rule-enabled')?.addEventListener('change', (ev) => {
                const checked = ev.target.checked;
                this.ruleStore.updateGroup(activeGroup.id, { enabled: checked });
                this.refreshRuleBuilderUIAndQuery();
            });
            const saveRuleName = () => {
                const inp = document.getElementById('modal-rule-name-input');
                const val = inp?.value.trim() || '';
                if (val) {
                    this.ruleStore.updateGroup(activeGroup.id, { name: val });
                    this.refreshRuleBuilderUIAndQuery();
                }
            };
            document.getElementById('btn-modal-save-rule-name')?.addEventListener('click', saveRuleName);
            document.getElementById('modal-rule-name-input')?.addEventListener('keydown', (ev) => {
                if (ev.key === 'Enter') {
                    ev.preventDefault();
                    saveRuleName();
                }
            });
            document.getElementById('modal-rule-ref-mode')?.addEventListener('change', (ev) => {
                const mode = ev.target.value;
                this.ruleStore.updateGroup(activeGroup.id, { refererHeaderMode: mode });
                this.refreshRuleBuilderUIAndQuery();
            });
            document.getElementById('modal-rule-exempt-options')?.addEventListener('change', (ev) => {
                const checked = ev.target.checked;
                this.ruleStore.updateGroup(activeGroup.id, { exemptOptionsRequests: checked });
                this.refreshRuleBuilderUIAndQuery();
            });
            document.getElementById('modal-rule-exempt-health')?.addEventListener('change', (ev) => {
                const checked = ev.target.checked;
                this.ruleStore.updateGroup(activeGroup.id, { exemptHealthChecks: checked });
                this.refreshRuleBuilderUIAndQuery();
            });
            document.getElementById('modal-rule-allow-empty-ref')?.addEventListener('change', (ev) => {
                const checked = ev.target.checked;
                this.ruleStore.updateGroup(activeGroup.id, { allowEmptyReferer: checked });
                this.refreshRuleBuilderUIAndQuery();
            });
            document.getElementById('btn-modal-clear-group')?.addEventListener('click', () => {
                this.ruleStore.clearGroupItems(activeGroup.id);
                this.refreshRuleBuilderUIAndQuery();
            });
            document.getElementById('btn-modal-delete-group')?.addEventListener('click', () => {
                this.ruleStore.deleteGroup(activeGroup.id);
                this.refreshRuleBuilderUIAndQuery();
            });
        }
        // 3. Render Left Panel: Categorized Allow / Block Targets for Active Rule Group
        const itemsPanel = document.getElementById('rule-modal-items-panel');
        if (itemsPanel) {
            // Dimension 1: Services & URIs
            const serviceAndUriChips = [];
            for (const s of activeGroup.services) {
                serviceAndUriChips.push(`
          <div class="rule-target-chip ${s.decision}">
            <div class="rule-chip-left">
              <span class="rule-decision-badge ${s.decision}">${s.decision}</span>
              <strong>Service:</strong>
              <span>${(0, tables_1.escapeHtml)(s.label)}</span>
              <span class="row-subbadge">REST + arcgisoutput</span>
            </div>
            <div class="rule-chip-right">
              <button type="button" class="pill-btn" data-flip-service="${s.serviceId}" data-next-decision="${s.decision === 'allow' ? 'block' : 'allow'}">Switch to ${s.decision === 'allow' ? 'Block' : 'Allow'}</button>
              <button type="button" class="btn-danger-sm" data-remove-service="${s.serviceId}">Remove</button>
            </div>
          </div>
        `);
            }
            for (const u of activeGroup.uris) {
                serviceAndUriChips.push(`
          <div class="rule-target-chip ${u.decision}">
            <div class="rule-chip-left">
              <span class="rule-decision-badge ${u.decision}">${u.decision}</span>
              <strong>URI Stem:</strong>
              <span class="mono-sm">${(0, tables_1.escapeHtml)(u.stem)}</span>
            </div>
            <div class="rule-chip-right">
              <button type="button" class="pill-btn" data-flip-uri="${u.uriId}" data-next-decision="${u.decision === 'allow' ? 'block' : 'allow'}">Switch to ${u.decision === 'allow' ? 'Block' : 'Allow'}</button>
              <button type="button" class="btn-danger-sm" data-remove-uri="${u.uriId}">Remove</button>
            </div>
          </div>
        `);
            }
            // Dimension 2: Referers & Referer Tags (with Base URL preview & per-item Referer/Origin mode)
            const refAndTagChips = [];
            for (const rt of activeGroup.refererTags) {
                const tagObj = allTags.find((t) => t.id === rt.tagId || t.name === rt.tagName);
                const expanded = tagObj ? (0, ruleBuilder_1.expandRefererTagToBasePatterns)(tagObj) : [];
                const baseUrlsText = expanded.map((e) => e.baseUrl).join(', ') || '(No domains in tag)';
                const curMode = rt.headerMode || '';
                refAndTagChips.push(`
          <div class="rule-target-chip ${rt.decision}">
            <div class="rule-chip-left">
              <span class="rule-decision-badge ${rt.decision}">${rt.decision}</span>
              <strong>🏷 Tag: ${(0, tables_1.escapeHtml)(rt.tagName)}</strong>
              <span class="rule-chip-base-url" title="Expanded Base URLs in IIS Policy">→ ${(0, tables_1.escapeHtml)(baseUrlsText)}</span>
            </div>
            <div class="rule-chip-right">
              <select class="rule-tray-select" data-tag-header-mode="${(0, tables_1.escapeHtml)(rt.tagId)}" title="Header matching mode for this Referer Tag">
                <option value="" ${curMode === '' ? 'selected' : ''}>Default (${(0, tables_1.escapeHtml)(activeGroup.refererHeaderMode)})</option>
                <option value="both" ${curMode === 'both' ? 'selected' : ''}>Referer or Origin (Both)</option>
                <option value="referer" ${curMode === 'referer' ? 'selected' : ''}>Referer Only</option>
                <option value="origin" ${curMode === 'origin' ? 'selected' : ''}>Origin Only</option>
              </select>
              <button type="button" class="pill-btn" data-flip-ref-tag="${(0, tables_1.escapeHtml)(rt.tagId)}" data-flip-ref-tag-name="${(0, tables_1.escapeHtml)(rt.tagName)}" data-next-decision="${rt.decision === 'allow' ? 'block' : 'allow'}">Switch to ${rt.decision === 'allow' ? 'Block' : 'Allow'}</button>
              <button type="button" class="btn-danger-sm" data-remove-ref-tag="${(0, tables_1.escapeHtml)(rt.tagId)}">Remove</button>
            </div>
          </div>
        `);
            }
            for (const r of activeGroup.referers) {
                const expanded = (0, ruleBuilder_1.expandRefererKeyToBasePattern)(r.key);
                const curMode = r.headerMode || '';
                refAndTagChips.push(`
          <div class="rule-target-chip ${r.decision}">
            <div class="rule-chip-left">
              <span class="rule-decision-badge ${r.decision}">${r.decision}</span>
              <strong>Referer:</strong>
              <span>${(0, tables_1.escapeHtml)(r.key)}</span>
              <span class="rule-chip-base-url" title="Canonical Base URL in IIS Policy">(${(0, tables_1.escapeHtml)(expanded.baseUrl)})</span>
            </div>
            <div class="rule-chip-right">
              <select class="rule-tray-select" data-ref-header-mode="${(0, tables_1.escapeHtml)(r.key)}" title="Match this domain against HTTP_REFERER, HTTP_ORIGIN, or both">
                <option value="" ${curMode === '' ? 'selected' : ''}>Default (${(0, tables_1.escapeHtml)(activeGroup.refererHeaderMode)})</option>
                <option value="both" ${curMode === 'both' ? 'selected' : ''}>Referer or Origin (Both)</option>
                <option value="referer" ${curMode === 'referer' ? 'selected' : ''}>Referer Only</option>
                <option value="origin" ${curMode === 'origin' ? 'selected' : ''}>Origin Only</option>
              </select>
              <button type="button" class="pill-btn" data-flip-ref="${(0, tables_1.escapeHtml)(r.key)}" data-next-decision="${r.decision === 'allow' ? 'block' : 'allow'}">Switch to ${r.decision === 'allow' ? 'Block' : 'Allow'}</button>
              <button type="button" class="btn-danger-sm" data-remove-ref="${(0, tables_1.escapeHtml)(r.key)}">Remove</button>
            </div>
          </div>
        `);
            }
            // Dimension 3: User-Agents
            const uaChips = [];
            for (const ua of activeGroup.userAgents) {
                const kindBadge = ua.kind === 'category' ? 'Category' : ua.family || 'Raw UA';
                uaChips.push(`
          <div class="rule-target-chip ${ua.decision}">
            <div class="rule-chip-left">
              <span class="rule-decision-badge ${ua.decision}">${ua.decision}</span>
              <span class="row-subbadge">${(0, tables_1.escapeHtml)(kindBadge)}</span>
              <span class="mono-sm">${(0, tables_1.escapeHtml)(ua.label)}</span>
            </div>
            <div class="rule-chip-right">
              <button type="button" class="pill-btn" data-flip-ua="${(0, tables_1.escapeHtml)(ua.key)}" data-next-decision="${ua.decision === 'allow' ? 'block' : 'allow'}">Switch to ${ua.decision === 'allow' ? 'Block' : 'Allow'}</button>
              <button type="button" class="btn-danger-sm" data-remove-ua="${(0, tables_1.escapeHtml)(ua.key)}">Remove</button>
            </div>
          </div>
        `);
            }
            const tagOptionsHtml = allTags.length > 0
                ? `<div style="display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin-top:8px;">
              <select id="modal-quick-add-tag-select" class="rule-tray-select">
                ${allTags
                    .map((t) => `<option value="${(0, tables_1.escapeHtml)(t.id)}">🏷 Tag: ${(0, tables_1.escapeHtml)(t.name)} (${t.items.length} items)</option>`)
                    .join('')}
              </select>
              <button type="button" id="btn-modal-allow-tag" class="rule-action-btn allow-btn">✓ Allow Tag</button>
              <button type="button" id="btn-modal-block-tag" class="rule-action-btn block-btn">✕ Block Tag</button>
            </div>`
                : '';
            itemsPanel.innerHTML = `
        <div class="rule-dimension-box">
          <div class="rule-dimension-header">
            <span class="rule-dimension-title">1. Target URIs &amp; ArcGIS Services</span>
            <span class="rule-dimension-hint">${serviceAndUriChips.length === 0
                ? 'Global Scope (.*) — or click [Allow]/[Block] on any Service/URI row'
                : `${serviceAndUriChips.length} selected`}</span>
          </div>
          <div class="rule-items-list">
            ${serviceAndUriChips.length > 0
                ? serviceAndUriChips.join('')
                : `<span class="quick-tag-empty">No specific Services/URIs selected — rules in this group apply globally (<code>.*</code>) unless you mark Services/URIs as Allow or Block.</span>`}
          </div>
        </div>

        <div class="rule-dimension-box">
          <div class="rule-dimension-header">
            <span class="rule-dimension-title">2. Referers, Origins &amp; Referer Tags</span>
            <span class="rule-dimension-hint">Expanded to Base URLs • ${(0, ruleBuilder_1.formatRefererHeaderModeLabel)(activeGroup.refererHeaderMode)}</span>
          </div>
          <div class="rule-items-list">
            ${refAndTagChips.length > 0
                ? refAndTagChips.join('')
                : `<span class="quick-tag-empty">No Referer or Origin restrictions in this group.</span>`}
          </div>
          <div style="display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin-top:8px;">
            <input type="text" id="modal-quick-add-ref-input" class="facet-search" placeholder="Add domain or URL (e.g. conservation.ca.gov)..." style="width: 230px;" />
            <button type="button" id="btn-modal-allow-ref" class="rule-action-btn allow-btn">✓ Allow Domain</button>
            <button type="button" id="btn-modal-block-ref" class="rule-action-btn block-btn">✕ Block Domain</button>
          </div>
          ${tagOptionsHtml}
        </div>

        <div class="rule-dimension-box">
          <div class="rule-dimension-header">
            <span class="rule-dimension-title">3. User-Agents ("Unless" Exceptions &amp; Allowlists)</span>
            <span class="rule-dimension-hint">${uaChips.length} selected</span>
          </div>
          <div class="rule-items-list">
            ${uaChips.length > 0
                ? uaChips.join('')
                : `<span class="quick-tag-empty">No User-Agent restrictions in this group. Click [Block] on any User-Agent row (e.g. Trove/1.0 or Bots/Scripts) to add an "unless" block rule.</span>`}
          </div>
        </div>
      `;
            // Attach item chip listeners inside itemsPanel
            itemsPanel.querySelectorAll('[data-flip-service]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const el = btn;
                    const sId = Number(el.dataset.flipService);
                    const nextDec = el.dataset.nextDecision;
                    const existing = activeGroup.services.find((s) => s.serviceId === sId);
                    if (existing && nextDec) {
                        this.ruleStore.toggleServiceDecision(existing, nextDec, activeGroup.id);
                        this.refreshRuleBuilderUIAndQuery();
                    }
                });
            });
            itemsPanel.querySelectorAll('[data-remove-service]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const sId = Number(btn.dataset.removeService);
                    this.ruleStore.removeServiceTarget(sId, activeGroup.id);
                    this.refreshRuleBuilderUIAndQuery();
                });
            });
            itemsPanel.querySelectorAll('[data-flip-uri]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const el = btn;
                    const uId = Number(el.dataset.flipUri);
                    const nextDec = el.dataset.nextDecision;
                    const existing = activeGroup.uris.find((u) => u.uriId === uId);
                    if (existing && nextDec) {
                        this.ruleStore.toggleUriDecision(existing, nextDec, activeGroup.id);
                        this.refreshRuleBuilderUIAndQuery();
                    }
                });
            });
            itemsPanel.querySelectorAll('[data-remove-uri]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const uId = Number(btn.dataset.removeUri);
                    this.ruleStore.removeUriTarget(uId, activeGroup.id);
                    this.refreshRuleBuilderUIAndQuery();
                });
            });
            itemsPanel.querySelectorAll('[data-ref-header-mode]').forEach((sel) => {
                sel.addEventListener('change', () => {
                    const el = sel;
                    const refKey = el.dataset.refHeaderMode || '';
                    const val = (el.value || undefined);
                    this.ruleStore.setRefererHeaderModeForItem(refKey, val, activeGroup.id);
                    this.refreshRuleBuilderUIAndQuery();
                });
            });
            itemsPanel.querySelectorAll('[data-flip-ref]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const el = btn;
                    const refKey = el.dataset.flipRef || '';
                    const nextDec = el.dataset.nextDecision;
                    if (refKey && nextDec) {
                        this.ruleStore.toggleRefererDecision(refKey, nextDec, undefined, activeGroup.id);
                        this.refreshRuleBuilderUIAndQuery();
                    }
                });
            });
            itemsPanel.querySelectorAll('[data-remove-ref]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const refKey = btn.dataset.removeRef || '';
                    this.ruleStore.removeRefererTarget(refKey, activeGroup.id);
                    this.refreshRuleBuilderUIAndQuery();
                });
            });
            itemsPanel.querySelectorAll('[data-tag-header-mode]').forEach((sel) => {
                sel.addEventListener('change', () => {
                    const el = sel;
                    const tagId = el.dataset.tagHeaderMode || '';
                    const val = (el.value || undefined);
                    this.ruleStore.setRefererTagHeaderModeForItem(tagId, val, activeGroup.id);
                    this.refreshRuleBuilderUIAndQuery();
                });
            });
            itemsPanel.querySelectorAll('[data-flip-ref-tag]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const el = btn;
                    const tagId = el.dataset.flipRefTag || '';
                    const tagName = el.dataset.flipRefTagName || tagId;
                    const nextDec = el.dataset.nextDecision;
                    if (tagId && nextDec) {
                        this.ruleStore.toggleRefererTagDecision({ id: tagId, name: tagName }, nextDec, undefined, activeGroup.id);
                        this.refreshRuleBuilderUIAndQuery();
                    }
                });
            });
            itemsPanel.querySelectorAll('[data-remove-ref-tag]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const tagId = btn.dataset.removeRefTag || '';
                    this.ruleStore.removeRefererTagTarget(tagId, activeGroup.id);
                    this.refreshRuleBuilderUIAndQuery();
                });
            });
            itemsPanel.querySelectorAll('[data-flip-ua]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const el = btn;
                    const uaKey = el.dataset.flipUa || '';
                    const nextDec = el.dataset.nextDecision;
                    const existing = activeGroup.userAgents.find((u) => u.key === uaKey);
                    if (existing && nextDec) {
                        this.ruleStore.toggleUserAgentDecision(existing, nextDec, activeGroup.id);
                        this.refreshRuleBuilderUIAndQuery();
                    }
                });
            });
            itemsPanel.querySelectorAll('[data-remove-ua]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const uaKey = btn.dataset.removeUa || '';
                    this.ruleStore.removeUserAgentTarget(uaKey, activeGroup.id);
                    this.refreshRuleBuilderUIAndQuery();
                });
            });
            const addManualRef = (decision) => {
                const inp = document.getElementById('modal-quick-add-ref-input');
                const key = inp?.value.trim() || '';
                if (!key)
                    return;
                this.ruleStore.toggleRefererDecision(key, decision, undefined, activeGroup.id);
                if (inp)
                    inp.value = '';
                this.refreshRuleBuilderUIAndQuery();
            };
            document.getElementById('btn-modal-allow-ref')?.addEventListener('click', () => {
                addManualRef('allow');
            });
            document.getElementById('btn-modal-block-ref')?.addEventListener('click', () => {
                addManualRef('block');
            });
            const addModalTag = (decision) => {
                const sel = document.getElementById('modal-quick-add-tag-select');
                const tagId = sel?.value || '';
                const tag = this.tagStore.getTagById(tagId);
                if (!tag)
                    return;
                this.ruleStore.toggleRefererTagDecision(tag, decision, undefined, activeGroup.id);
                this.refreshRuleBuilderUIAndQuery();
            };
            document.getElementById('btn-modal-allow-tag')?.addEventListener('click', () => {
                addModalTag('allow');
            });
            document.getElementById('btn-modal-block-tag')?.addEventListener('click', () => {
                addModalTag('block');
            });
        }
        // 4. Render Right Panel: Simulated Impact & Live IIS XML Code
        const impactSubEl = document.getElementById('rule-modal-impact-summary');
        if (impactSubEl) {
            if (impact && impact.totalEvaluatedRequests > 0) {
                impactSubEl.textContent = `Simulated Impact (Active Filter): Would Block ${impact.blockedRequests.toLocaleString()} reqs (${impact.blockedPercent.toFixed(2)}%, ${(0, charts_1.formatBytesCompact)(impact.blockedBytes)}) • Would Allow ${impact.allowedRequests.toLocaleString()} reqs`;
            }
            else {
                impactSubEl.textContent = 'Simulated Impact: 0 requests blocked';
            }
        }
        const xmlCodeEl = document.getElementById('rule-modal-xml-code');
        if (xmlCodeEl) {
            xmlCodeEl.textContent = (0, ruleBuilder_1.generateIisRewriteXml)(groups, allTags, {
                includeWebConfigWrapper: true,
            });
        }
    }
    async copyRuleXmlToClipboard() {
        const xml = (0, ruleBuilder_1.generateIisRewriteXml)(this.ruleStore.getGroups(), this.tagStore.getTags(), {
            includeWebConfigWrapper: true,
        });
        let copied = false;
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            try {
                await navigator.clipboard.writeText(xml);
                copied = true;
            }
            catch {
                copied = false;
            }
        }
        if (!copied) {
            const ta = document.createElement('textarea');
            ta.value = xml;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            try {
                document.execCommand('copy');
            }
            catch {
                // Ignore copy fallback errors
            }
            document.body.removeChild(ta);
        }
        const copyBtn = document.getElementById('btn-copy-rule-xml');
        if (copyBtn) {
            copyBtn.textContent = '✓ XML Copied!';
            window.setTimeout(() => {
                copyBtn.textContent = '📋 Copy XML';
            }, 2000);
        }
    }
    triggerTextDownload(filename, content, mimeType) {
        const blob = new Blob([content], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    }
    downloadRuleXmlFile() {
        const xml = (0, ruleBuilder_1.generateIisRewriteXml)(this.ruleStore.getGroups(), this.tagStore.getTags(), {
            includeWebConfigWrapper: true,
        });
        const dateSlug = new Date().toISOString().slice(0, 10);
        this.triggerTextDownload(`iis-rewrite-rules-${dateSlug}.web.config`, xml, 'application/xml;charset=utf-8;');
    }
    downloadRuleMarkdownSummary() {
        const md = (0, ruleBuilder_1.generatePolicySummaryMarkdown)(this.ruleStore.getGroups(), this.tagStore.getTags(), this.lastQueryResult?.ruleImpact);
        const dateSlug = new Date().toISOString().slice(0, 10);
        this.triggerTextDownload(`iis-traffic-policy-summary-${dateSlug}.md`, md, 'text/markdown;charset=utf-8;');
    }
    downloadRulesJsonBackup() {
        const json = this.ruleStore.exportJson();
        const dateSlug = new Date().toISOString().slice(0, 10);
        this.triggerTextDownload(`iis-rewrite-rule-groups-${dateSlug}.json`, json, 'application/json;charset=utf-8;');
    }
    triggerQuery() {
        this.syncTagFilterState();
        this.filter.displayTimeZone = this.getEffectiveTimeZone();
        this.filter.ruleGroups = this.ruleStore.getGroups();
        this.filter.refererTags = this.tagStore.getTags();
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
        // Render facet tables (syncing current Rule Builder Mode state)
        this.tables.setRuleBuilderState(this.ruleBuilderMode, this.ruleStore.getActiveGroup());
        this.tables.renderUriTable(res.uriRows, this.filter.uriMode);
        this.tables.renderUaTable(res.uaRows, this.filter.uaMode);
        this.tables.renderRefererTable(res.refererRows, this.tagStore.getTags());
        this.renderTagFilterBar();
        this.renderTagsModal();
        this.renderRuleBuilderTray();
        this.renderRuleBuilderModal();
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