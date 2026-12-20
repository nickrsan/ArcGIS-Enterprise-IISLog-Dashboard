import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { classifyUri } from '../classifiers/uriClassifier';
import { classifyUserAgent, decodeW3CToken } from '../classifiers/uaClassifier';
import { parseReferer, getRefererKeyAtDepth } from '../classifiers/refererParser';
import { CubeQueryEngine, sliceRefererAtDepth } from '../client/worker';
import {
  RefererTagStore,
  TAG_STORAGE_BACKUP_KEY,
  TAG_STORAGE_KEY,
  buildTagExportRows,
  buildTagsCsv,
  doesRefererMatchTarget,
  getMatchingTagsForReferer,
} from '../client/tags';
import {
  ShareableViewState,
  dateTimeLocalInputToUtcIsoHour,
  formatTimeZoneDisplayLabel,
  formatUtcTimestampForDisplay,
  getSupportedTimeZones,
  isValidTimeZone,
  parseViewStateFromHash,
  resolveEffectiveTimeZone,
  serializeViewStateToHash,
  utcIsoToDateTimeLocalInput,
} from '../client/urlState';
import {
  RULE_STORAGE_BACKUP_KEY,
  RULE_STORAGE_KEY,
  RewriteRuleStore,
  buildServiceUriRegex,
  buildUriStemRegex,
  expandRefererKeyToBasePattern,
  expandRefererTagToBasePatterns,
  generateIisRewriteXml,
  generatePolicySummaryMarkdown,
} from '../client/ruleBuilder';
import { FacetTablesRenderer } from '../client/tables';
import {
  DailyCachePayload,
  ID_REGISTRY_FILENAME,
  loadOrSeedIdRegistry,
  mergeDailyCaches,
} from '../preprocess';
import { RawLogReader } from '../rawLogReader';
import { startServer, writeStaticClientBundle } from '../server';
import { CUBE_MAGIC, DictionariesPayload, FilterState } from '../types';

/**
 * Unit Tests for URI Classifier (`src/classifiers/uriClassifier.ts`)
 */
function runUriClassifierTests(): void {
  console.log('[Tests] Running URI Classifier unit tests...');

  // 1. Standard ArcGIS REST MapServer layer query
  const fireQuery = classifyUri('/arcgis/rest/services/Environment/Fire_Severity_Zones/MapServer/0/query');
  assert.strictEqual(fireQuery.serviceLabel, 'Environment/Fire_Severity_Zones (MapServer)');
  assert.strictEqual(fireQuery.folder, 'Environment');
  assert.strictEqual(fireQuery.serviceName, 'Fire_Severity_Zones');
  assert.strictEqual(fireQuery.serviceType, 'MapServer');
  assert.strictEqual(fireQuery.operation, 'query');
  assert.strictEqual(fireQuery.isHealthProbe, false);

  // 2. Dynamic arcgisoutput image filename normalization & service extraction
  const outputImg = classifyUri(
    '/arcgis/rest/directories/arcgisoutput/IntelligenceMilitary/MilitaryInstallations_MapServer/_ags_map8d200b89c6714e38a145b9608e1fad7e.png'
  );
  assert.strictEqual(
    outputImg.normalizedStem,
    '/arcgis/rest/directories/arcgisoutput/IntelligenceMilitary/MilitaryInstallations_MapServer/_ags_map*.png'
  );
  assert.strictEqual(outputImg.serviceLabel, 'IntelligenceMilitary/MilitaryInstallations (MapServer)');
  assert.strictEqual(outputImg.folder, 'IntelligenceMilitary');
  assert.strictEqual(outputImg.serviceName, 'MilitaryInstallations');
  assert.strictEqual(outputImg.serviceType, 'MapServer');
  assert.strictEqual(outputImg.operation, 'output_image');

  // 3. Root-level service (no folder)
  const rootService = classifyUri('/arcgis/rest/services/SampleWorldCities/MapServer/export');
  assert.strictEqual(rootService.serviceLabel, 'SampleWorldCities (MapServer)');
  assert.strictEqual(rootService.folder, null);
  assert.strictEqual(rootService.serviceName, 'SampleWorldCities');
  assert.strictEqual(rootService.operation, 'export');

  // 4. Tile pyramid coordinate normalization
  const tileUri = classifyUri('/arcgis/rest/services/Basemaps/California_Hillshade/MapServer/tile/12/1583/712');
  assert.strictEqual(
    tileUri.normalizedStem,
    '/arcgis/rest/services/Basemaps/California_Hillshade/MapServer/tile/*/*/*'
  );
  assert.strictEqual(tileUri.serviceLabel, 'Basemaps/California_Hillshade (MapServer)');
  assert.strictEqual(tileUri.operation, 'tile');

  // 5. Health check endpoint detection
  const hc = classifyUri('/arcgis/rest/info/healthCheck');
  assert.strictEqual(hc.isHealthProbe, true);
  assert.strictEqual(hc.operation, 'healthCheck');

  // 6. Non-ArcGIS scanner probe grouping
  const probe = classifyUri('/wp-admin/setup-config.php');
  assert.strictEqual(probe.serviceLabel, '[System] Non-ArcGIS / Web Scanner Probes');
  assert.strictEqual(probe.operation, 'probe');
}

/**
 * Unit Tests for User-Agent Classifier (`src/classifiers/uaClassifier.ts`)
 */
function runUaClassifierTests(): void {
  console.log('[Tests] Running User-Agent Classifier unit tests...');

  // 1. Typical web browsers
  const chrome = classifyUserAgent(
    'Mozilla/5.0+(Windows+NT+10.0;+Win64;+x64)+AppleWebKit/537.36+(KHTML,+like+Gecko)+Chrome/151.0.0.0+Safari/537.36'
  );
  assert.strictEqual(chrome.category, 'browser');
  assert.strictEqual(chrome.family, 'Chrome');
  assert.strictEqual(chrome.isHealthProbe, false);

  const edge = classifyUserAgent(
    'Mozilla/5.0+(Windows+NT+10.0;+Win64;+x64)+AppleWebKit/537.36+(KHTML,+like+Gecko)+Chrome/151.0.0.0+Safari/537.36+Edg/151.0.0.0'
  );
  assert.strictEqual(edge.category, 'browser');
  assert.strictEqual(edge.family, 'Edge');

  // 2. Monitoring / Health check UAs
  const elb = classifyUserAgent('ELB-HealthChecker/2.0');
  assert.strictEqual(elb.category, 'monitoring');
  assert.strictEqual(elb.family, 'ELB-HealthChecker');
  assert.strictEqual(elb.isHealthProbe, true);

  const uptime = classifyUserAgent('Mozilla/5.0+(compatible;+UptimeRobot/2.0;+http://www.uptimerobot.com/)');
  assert.strictEqual(uptime.category, 'monitoring');
  assert.strictEqual(uptime.family, 'UptimeRobot');
  assert.strictEqual(uptime.isHealthProbe, true);

  // 3. GIS Desktop & SDK Clients
  const pro = classifyUserAgent('ArcGIS+Pro/3.2.0+(00000)');
  assert.strictEqual(pro.category, 'gis');
  assert.strictEqual(pro.family, 'ArcGIS Pro');

  const qgis = classifyUserAgent('Mozilla/5.0+QGIS/33404/Windows+11+Version+2009');
  assert.strictEqual(qgis.category, 'gis');
  assert.strictEqual(qgis.family, 'QGIS');

  // 4. Bots & Scripts
  const trove = classifyUserAgent('Trove/1.0');
  assert.strictEqual(trove.category, 'bot_script');
  assert.strictEqual(trove.family, 'Trove');

  const pyReq = classifyUserAgent('python-requests/2.34.2');
  assert.strictEqual(pyReq.category, 'bot_script');
  assert.strictEqual(pyReq.family, 'python-requests');

  const deedlore = classifyUserAgent('DeedloreReports/1.0');
  assert.strictEqual(deedlore.category, 'bot_script');
  assert.strictEqual(deedlore.family, 'DeedloreReports');

  const emptyUa = classifyUserAgent('-');
  assert.strictEqual(emptyUa.category, 'bot_script');
  assert.strictEqual(emptyUa.family, '(Missing UA)');

  // 5. W3C token decoder
  assert.strictEqual(decodeW3CToken('ArcGIS+Pro/3.2'), 'ArcGIS Pro/3.2');
}

/**
 * Unit Tests for Referer Parser & Dynamic Subdomain Depth Slicer (`src/classifiers/refererParser.ts`)
 */
function runRefererParserTests(): void {
  console.log('[Tests] Running Referer Parser & Subdomain Depth unit tests...');

  // 1. Multi-level .ca.gov subdomain slicing
  const caloes = parseReferer('https://myhazards.caloes.ca.gov/map/index.html?id=12');
  assert.strictEqual(caloes.host, 'myhazards.caloes.ca.gov');
  assert.strictEqual(caloes.isIpOrSpecial, false);
  assert.deepStrictEqual(caloes.revLabels, ['gov', 'ca', 'caloes', 'myhazards']);
  assert.strictEqual(getRefererKeyAtDepth(caloes, 2), 'ca.gov');
  assert.strictEqual(getRefererKeyAtDepth(caloes, 3), 'caloes.ca.gov');
  assert.strictEqual(getRefererKeyAtDepth(caloes, 4), 'myhazards.caloes.ca.gov');
  assert.strictEqual(getRefererKeyAtDepth(caloes, 0), 'myhazards.caloes.ca.gov');
  assert.strictEqual(getRefererKeyAtDepth(caloes, -1), 'https://myhazards.caloes.ca.gov/map/index.html?id=12');

  // 2. Conservation maps subdomain slicing
  const cons = parseReferer('https://maps.conservation.ca.gov/cgs/fam/');
  assert.strictEqual(getRefererKeyAtDepth(cons, 2), 'ca.gov');
  assert.strictEqual(getRefererKeyAtDepth(cons, 3), 'conservation.ca.gov');
  assert.strictEqual(getRefererKeyAtDepth(cons, 4), 'maps.conservation.ca.gov');
  assert.strictEqual(sliceRefererAtDepth(cons, 3), 'conservation.ca.gov');

  // 3. Raw IPv4 referer must not split octets as domain TLD labels
  const ipRef = parseReferer('http://32.185.201.223/portal/home');
  assert.strictEqual(ipRef.isIpOrSpecial, true);
  assert.strictEqual(getRefererKeyAtDepth(ipRef, 2), '32.185.201.223');
  assert.strictEqual(getRefererKeyAtDepth(ipRef, 3), '32.185.201.223');
  assert.strictEqual(getRefererKeyAtDepth(ipRef, 4), '32.185.201.223');

  // 4. Direct / missing referer ('-')
  const direct = parseReferer('-');
  assert.strictEqual(direct.isIpOrSpecial, true);
  assert.strictEqual(getRefererKeyAtDepth(direct, 2), '(Direct / None)');
  assert.strictEqual(getRefererKeyAtDepth(direct, -1), '(Direct / None)');
}

/**
 * Unit Tests for Referer Tag Store, Domain Hierarchy Matcher & CSV Export (`src/client/tags.ts`)
 */
function runRefererTagTests(): void {
  console.log('[Tests] Running Referer Tag Store, Domain Hierarchy & CSV unit tests...');

  // 1. Exact + dot-boundary domain hierarchy matching
  const exact = doesRefererMatchTarget('conservation.ca.gov', 'conservation.ca.gov');
  assert.strictEqual(exact.matched, true);
  assert.strictEqual(exact.isDirect, true);

  const sub = doesRefererMatchTarget('maps.conservation.ca.gov', 'conservation.ca.gov');
  assert.strictEqual(sub.matched, true);
  assert.strictEqual(sub.isDirect, false);

  const deepUrl = doesRefererMatchTarget(
    'https://maps.conservation.ca.gov/cgs/fam/?layer=1',
    'conservation.ca.gov'
  );
  assert.strictEqual(deepUrl.matched, true);
  assert.strictEqual(deepUrl.isDirect, false);

  // Must NOT match partial label suffix ("fakeconservation.ca.gov" vs "conservation.ca.gov")
  const falseSuffix = doesRefererMatchTarget('fakeconservation.ca.gov', 'conservation.ca.gov');
  assert.strictEqual(falseSuffix.matched, false);

  // Parent domain ("ca.gov") must NOT match a more specific child target ("conservation.ca.gov")
  const parentVsChild = doesRefererMatchTarget('ca.gov', 'conservation.ca.gov');
  assert.strictEqual(parentVsChild.matched, false);

  // Direct / None matching
  assert.strictEqual(doesRefererMatchTarget('(Direct / None)', '(Direct / None)').matched, true);
  assert.strictEqual(doesRefererMatchTarget('ca.gov', '(Direct / None)').matched, false);

  // IP literal must not match partial octet suffixes
  assert.strictEqual(doesRefererMatchTarget('http://32.185.201.223/home', '32.185.201.223').matched, true);
  assert.strictEqual(doesRefererMatchTarget('132.185.201.223', '32.185.201.223').matched, false);

  // 2. RefererTagStore CRUD & Storage Persistence
  const backingMap = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => backingMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      backingMap.set(k, v);
    },
  };

  const store = new RefererTagStore(mockStorage);
  assert.strictEqual(store.getTags().length, 0);

  const tagAgency = store.createTag('Internal Agency', '#38bdf8');
  const tagPartner = store.createTag('Partner, Inc.', '#22c55e');
  assert.strictEqual(store.getTags().length, 2);

  // One-click toggle adds then removes
  const added1 = store.toggleRefererOnTag(tagAgency.id, 'conservation.ca.gov', 3);
  assert.strictEqual(added1, true);
  assert.strictEqual(store.isDirectlyTagged(tagAgency.id, 'conservation.ca.gov'), true);

  store.addRefererToTag(tagAgency.id, 'caloes.ca.gov', 3);
  store.addRefererToTag(tagPartner.id, 'maps.conservation.ca.gov', 4);

  // Verify getMatchingTagsForReferer returns direct + inherited badges
  const matchesForMaps = getMatchingTagsForReferer('maps.conservation.ca.gov', store.getTags());
  assert.strictEqual(matchesForMaps.length, 2);
  const agencyMatch = matchesForMaps.find((m) => m.tagId === tagAgency.id)!;
  const partnerMatch = matchesForMaps.find((m) => m.tagId === tagPartner.id)!;
  assert.strictEqual(agencyMatch.isDirect, false);
  assert.strictEqual(agencyMatch.matchedViaKey, 'conservation.ca.gov');
  assert.strictEqual(partnerMatch.isDirect, true);

  // Verify persistence reload from mockStorage
  assert.ok(backingMap.has(TAG_STORAGE_KEY));
  const reloadedStore = new RefererTagStore(mockStorage);
  assert.strictEqual(reloadedStore.getTags().length, 2);
  assert.deepStrictEqual(reloadedStore.getAllTaggedKeys(), [
    'conservation.ca.gov',
    'caloes.ca.gov',
    'maps.conservation.ca.gov',
  ]);

  // Verify CSV export generation & RFC-4180 escaping
  const exportRows = buildTagExportRows({
    tags: reloadedStore.getTags(),
    filterTagId: null,
    refererMetricsByKey: {
      'conservation.ca.gov': {
        key: 'conservation.ca.gov',
        count: 12500,
        bytes: 5120000,
        totalTimeMs: 250000,
        avgTimeMs: 20.0,
        percent: 12.5,
      },
      'maps.conservation.ca.gov': {
        key: 'maps.conservation.ca.gov',
        count: 8400,
        bytes: 3200000,
        totalTimeMs: 126000,
        avgTimeMs: 15.0,
        percent: 8.4,
      },
    },
    activeDepth: 4,
    includeSubdomainMatches: true,
  });

  const csv = buildTagsCsv(exportRows);
  assert.ok(
    csv.startsWith('Tag Name,Referer,Match Type,Rollup Depth,Requests,Share %,Total Bytes,Avg Latency (ms)\r\n'),
    'CSV must start with standard RFC-4180 header line'
  );
  assert.ok(csv.includes('"Partner, Inc.",maps.conservation.ca.gov,Direct'), 'Tag name with comma must be properly quoted in CSV');
  assert.ok(
    csv.includes('Internal Agency,maps.conservation.ca.gov,Inherited (via conservation.ca.gov)'),
    'CSV must include inherited subdomain row when includeSubdomainMatches is true'
  );

  // Toggle off and delete tag
  const toggledOff = reloadedStore.toggleRefererOnTag(tagAgency.id, 'conservation.ca.gov', 3);
  assert.strictEqual(toggledOff, false);
  assert.strictEqual(reloadedStore.deleteTag(tagPartner.id), true);
  assert.strictEqual(reloadedStore.getTags().length, 1);
}

/**
 * Integration Tests for Preprocessed Binary Cube, Dictionaries, and CubeQueryEngine
 */
function runCubeIntegrationTests(projectRoot: string): DictionariesPayload {
  console.log('[Tests] Running Binary Cube & CubeQueryEngine integration tests...');

  const dictPath = path.join(projectRoot, 'data', 'dictionaries.json');
  const cubePath = path.join(projectRoot, 'data', 'cube.bin');

  assert.ok(fs.existsSync(dictPath), 'data/dictionaries.json must exist');
  assert.ok(fs.existsSync(cubePath), 'data/cube.bin must exist');

  const dicts = JSON.parse(fs.readFileSync(dictPath, 'utf8')) as DictionariesPayload;
  const cubeBuf = fs.readFileSync(cubePath);
  const cubeAb = cubeBuf.buffer.slice(cubeBuf.byteOffset, cubeBuf.byteOffset + cubeBuf.byteLength);

  // Verify binary cube header
  const view = new DataView(cubeAb, 0, 16);
  assert.strictEqual(view.getUint32(0, true), CUBE_MAGIC, 'Magic header must match IISC');
  assert.strictEqual(view.getUint32(8, true), dicts.stats.totalTuples, 'Row count in cube header must match stats');

  const engine = new CubeQueryEngine(dicts, cubeAb);

  // Scenario 1: Full 105-day query in Service mode vs Raw URI mode
  const baseFilter: FilterState = {
    startHourIdx: 0,
    endHourIdx: dicts.hours.length - 1,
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
  };

  const resService = engine.executeQuery(baseFilter);
  assert.strictEqual(
    resService.totalRequests,
    dicts.stats.totalRequests,
    'Unfiltered totalRequests must match global stats.totalRequests'
  );
  assert.ok(resService.uriRows.length > 0, 'Service rows must be populated');
  assert.strictEqual(resService.hourOfDayHistogram.length, 24);
  assert.strictEqual(resService.dayOfWeekHistogram.length, 7);

  // Verify sum of Hour-of-Day histogram equals totalRequests
  const hodSum = resService.hourOfDayHistogram.reduce((acc, v) => acc + v, 0);
  assert.strictEqual(hodSum, resService.totalRequests, 'Hour-of-Day histogram sum must equal totalRequests');

  // Verify Raw URI mode preserves exact total request count
  const resRawUri = engine.executeQuery({ ...baseFilter, uriMode: 'raw' });
  assert.strictEqual(resRawUri.totalRequests, resService.totalRequests);
  assert.ok(resRawUri.totalDistinctUris > resService.totalDistinctUris, 'Raw URI mode should have more distinct items than grouped Service mode');

  // Scenario 2: Exclude Health Checks filter removes monitoring health checks
  const resNoHealth = engine.executeQuery({ ...baseFilter, excludeHealthChecks: true });
  assert.ok(
    resNoHealth.totalRequests < resService.totalRequests,
    'Excluding health checks must reduce total requests'
  );
  const monitoringRow = resNoHealth.uaRows.find((r) => r.key === 'monitoring');
  assert.strictEqual(monitoringRow, undefined, 'Monitoring category should have 0 requests when health checks are excluded');

  // Scenario 3: Dynamic Referer Depth Rollup (Depth 2 vs Depth 3 vs Depth 4)
  const resDepth2 = engine.executeQuery({ ...baseFilter, refererDepth: 2 });
  const resDepth3 = engine.executeQuery({ ...baseFilter, refererDepth: 3 });
  const resDepth4 = engine.executeQuery({ ...baseFilter, refererDepth: 4 });

  const caGovDepth2 = resDepth2.refererRows.find((r) => r.key === 'ca.gov');
  assert.ok(caGovDepth2 && caGovDepth2.count > 1_000_000, 'ca.gov at Depth 2 must roll up all *.ca.gov traffic');

  const waterboardsDepth3 = resDepth3.refererRows.find((r) => r.key === 'waterboards.ca.gov');
  const caloesDepth3 = resDepth3.refererRows.find((r) => r.key === 'caloes.ca.gov');
  const conservationDepth3 = resDepth3.refererRows.find((r) => r.key === 'conservation.ca.gov');
  assert.ok(waterboardsDepth3 && waterboardsDepth3.count > 0, 'waterboards.ca.gov should appear at Depth 3');
  assert.ok(caloesDepth3 && caloesDepth3.count > 0, 'caloes.ca.gov should appear at Depth 3');
  assert.ok(conservationDepth3 && conservationDepth3.count > 0, 'conservation.ca.gov should appear at Depth 3');
  assert.ok(
    resDepth4.totalDistinctReferers > resDepth3.totalDistinctReferers,
    'Depth 4 should have more distinct referer groups than Depth 3'
  );

  // Scenario 4: Cross-facet filtering (filtering by a specific Referer key and Status 200)
  const resFiltered = engine.executeQuery({
    ...baseFilter,
    refererDepth: 3,
    selectedRefererKeys: ['caloes.ca.gov'],
    selectedStatuses: [200],
  });
  assert.ok(resFiltered.totalRequests > 0 && resFiltered.totalRequests < caloesDepth3!.count + 1);
  assert.strictEqual(resFiltered.statusBreakdown.length, 1);
  assert.strictEqual(resFiltered.statusBreakdown[0].status, 200);

  // Scenario 5: Referer Tag Filtering & Cross-Depth Tagged Referer Metrics
  const resTagFiltered = engine.executeQuery({
    ...baseFilter,
    refererDepth: 4,
    selectedTagIds: ['tag_agency'],
    tagFilterKeys: ['conservation.ca.gov', 'caloes.ca.gov'],
    taggedRefererKeys: ['conservation.ca.gov', 'caloes.ca.gov'],
  });
  assert.strictEqual(
    resTagFiltered.totalRequests,
    conservationDepth3!.count + caloesDepth3!.count,
    'Filtering by tag containing conservation.ca.gov + caloes.ca.gov at Depth 4 must equal sum of their Depth 3 counts'
  );
  assert.ok(
    resTagFiltered.refererMetricsByKey &&
      resTagFiltered.refererMetricsByKey['conservation.ca.gov']?.count === conservationDepth3!.count,
    'refererMetricsByKey must return exact rolled-up count for tagged parent domain conservation.ca.gov even when viewing Depth 4'
  );

  // Scenario 6: Timezone-Aware Hour-of-Day, Day-of-Week, and Time-Series Bucketing
  // Hour index 0 is 2026-09-01T00:00:00Z (Tuesday 00:00 UTC, which is Monday 2026-08-31 17:00 PDT in America/Los_Angeles)
  const singleHourUtc = engine.executeQuery({
    ...baseFilter,
    startHourIdx: 0,
    endHourIdx: 0,
    displayTimeZone: 'UTC',
  });
  const singleHourLa = engine.executeQuery({
    ...baseFilter,
    startHourIdx: 0,
    endHourIdx: 0,
    displayTimeZone: 'America/Los_Angeles',
  });
  assert.strictEqual(
    singleHourLa.totalRequests,
    singleHourUtc.totalRequests,
    'Changing display timezone must preserve exact total request count'
  );
  assert.strictEqual(
    singleHourUtc.hourOfDayHistogram[0],
    singleHourUtc.totalRequests,
    '2026-09-01T00:00:00Z in UTC must land in Hour-of-Day bucket 00'
  );
  assert.strictEqual(
    singleHourLa.hourOfDayHistogram[17],
    singleHourLa.totalRequests,
    '2026-09-01T00:00:00Z in America/Los_Angeles (PDT, UTC-7) must land in Hour-of-Day bucket 17'
  );
  assert.strictEqual(
    singleHourUtc.dayOfWeekHistogram[2],
    singleHourUtc.totalRequests,
    '2026-09-01T00:00:00Z in UTC is Tuesday (day index 2)'
  );
  assert.strictEqual(
    singleHourLa.dayOfWeekHistogram[1],
    singleHourLa.totalRequests,
    '2026-09-01T00:00:00Z in America/Los_Angeles is Monday 2026-08-31 17:00 PDT (day index 1)'
  );
  assert.ok(
    singleHourLa.timeSeries[0].label.startsWith('2026-08-31 17:00'),
    `Expected hourly timeSeries label in America/Los_Angeles to start with "2026-08-31 17:00", got "${singleHourLa.timeSeries[0].label}"`
  );

  // Scenario 7: IIS URL Rewrite Rule Builder Live Traffic Impact Simulation on CubeQueryEngine
  const sampleServiceId = Number(resService.uriRows[0].key);
  const sampleServiceEntry = dicts.services[sampleServiceId];
  const singleServiceRes = engine.executeQuery({
    ...baseFilter,
    selectedServiceIds: [sampleServiceId],
  });

  // Rule 1: Unconditional block on sampleServiceEntry (with exemptHealthChecks=false to match exact service count)
  const impactUnconditionalBlock = engine.evaluateRuleGroupsImpact(baseFilter, [
    {
      id: 'grp_block_srv',
      name: 'Block Top Service',
      enabled: true,
      refererHeaderMode: 'both',
      allowEmptyReferer: false,
      exemptOptionsRequests: true,
      exemptHealthChecks: false,
      services: [
        {
          serviceId: sampleServiceEntry.id,
          label: sampleServiceEntry.label,
          folder: sampleServiceEntry.folder,
          serviceName: sampleServiceEntry.serviceName,
          serviceType: sampleServiceEntry.serviceType,
          decision: 'block',
        },
      ],
      uris: [],
      userAgents: [],
      referers: [],
      refererTags: [],
      createdAt: '2026-12-16T00:00:00Z',
      updatedAt: '2026-12-16T00:00:00Z',
    },
  ]);

  assert.strictEqual(
    impactUnconditionalBlock.blockedRequests,
    singleServiceRes.totalRequests,
    'Blocking a service unconditionally with exemptHealthChecks=false must block all requests to that service'
  );
  assert.strictEqual(
    impactUnconditionalBlock.allowedRequests,
    resService.totalRequests - singleServiceRes.totalRequests
  );
  assert.strictEqual(
    impactUnconditionalBlock.byGroupId['grp_block_srv'].blockedRequests,
    singleServiceRes.totalRequests
  );

  // Rule 2: Allow sampleServiceEntry only if Referer matches 'conservation.ca.gov', unless UA category is 'bot_script'
  const impactAllowIfRefUnlessBot = engine.evaluateRuleGroupsImpact(baseFilter, [
    {
      id: 'grp_complex',
      name: 'Protect Service Policy',
      enabled: true,
      refererHeaderMode: 'both',
      allowEmptyReferer: false,
      exemptOptionsRequests: true,
      exemptHealthChecks: true,
      services: [
        {
          serviceId: sampleServiceEntry.id,
          label: sampleServiceEntry.label,
          folder: sampleServiceEntry.folder,
          serviceName: sampleServiceEntry.serviceName,
          serviceType: sampleServiceEntry.serviceType,
          decision: 'allow',
        },
      ],
      uris: [],
      userAgents: [
        {
          key: 'cat:bot_script',
          kind: 'category',
          category: 'bot_script',
          label: 'Bots / Scripts',
          decision: 'block',
        },
      ],
      referers: [
        {
          key: 'conservation.ca.gov',
          decision: 'allow',
          headerMode: 'both',
        },
      ],
      refererTags: [],
      createdAt: '2026-12-16T00:00:00Z',
      updatedAt: '2026-12-16T00:00:00Z',
    },
  ]);

  assert.ok(
    impactAllowIfRefUnlessBot.blockedRequests > 0 &&
      impactAllowIfRefUnlessBot.blockedRequests <= singleServiceRes.totalRequests,
    'Scoped allowlist + bot block rule must block non-matching requests within the target service'
  );

  return dicts;
}

/**
 * Unit Tests for IIS URL Rewrite Rule Builder, Referer Tag Base-URL Expansion,
 * Referer/Origin Header Modes, and Clutter-Free Table Rendering (`src/client/ruleBuilder.ts`, `src/client/tables.ts`)
 */
function runRuleBuilderTests(): void {
  console.log('[Tests] Running IIS URL Rewrite Rule Builder & Table UI unit tests...');

  // 1. Referer Key & Tag Base-URL Expansion
  const domainExpanded = expandRefererKeyToBasePattern('conservation.ca.gov');
  assert.strictEqual(domainExpanded.isDirectEmpty, false);
  assert.strictEqual(domainExpanded.baseHost, 'conservation.ca.gov');
  assert.strictEqual(domainExpanded.baseUrl, 'https://conservation.ca.gov');
  assert.strictEqual(
    domainExpanded.refererRegex,
    '^https?://([a-z0-9-]+\\.)*conservation\\.ca\\.gov(:[0-9]+)?(/.*|$)'
  );
  assert.strictEqual(
    domainExpanded.originRegex,
    '^https?://([a-z0-9-]+\\.)*conservation\\.ca\\.gov(:[0-9]+)?$'
  );

  // Full URL with path and query string must normalize to base URL in policy
  const fullUrlExpanded = expandRefererKeyToBasePattern(
    'https://myhazards.caloes.ca.gov/viewer/index.html?layer=fire#map'
  );
  assert.strictEqual(fullUrlExpanded.baseHost, 'myhazards.caloes.ca.gov');
  assert.strictEqual(fullUrlExpanded.baseUrl, 'https://myhazards.caloes.ca.gov');

  // IP literal referer must not prepend subdomain wildcard
  const ipExpanded = expandRefererKeyToBasePattern('http://32.185.201.223/portal/home');
  assert.strictEqual(ipExpanded.isIpLiteral, true);
  assert.strictEqual(ipExpanded.baseHost, '32.185.201.223');
  assert.strictEqual(ipExpanded.baseUrl, 'http://32.185.201.223');
  assert.strictEqual(ipExpanded.refererRegex, '^https?://32\\.185\\.201\\.223(:[0-9]+)?(/.*|$)');
  assert.strictEqual(ipExpanded.originRegex, '^https?://32\\.185\\.201\\.223(:[0-9]+)?$');

  // Referer Tag expansion deduplicates child subdomains covered by a parent domain in the same tag
  const agencyTagPatterns = expandRefererTagToBasePatterns({
    id: 'tag_ca_agencies',
    name: 'CA Agencies',
    items: [
      { key: 'conservation.ca.gov', depthAtTagging: 3, addedAt: '2026-12-16T00:00:00Z' },
      {
        key: 'https://maps.conservation.ca.gov/app/index.html',
        depthAtTagging: -1,
        addedAt: '2026-12-16T00:00:00Z',
      },
      {
        key: 'https://myhazards.caloes.ca.gov/viewer',
        depthAtTagging: -1,
        addedAt: '2026-12-16T00:00:00Z',
      },
    ],
  });
  assert.strictEqual(
    agencyTagPatterns.length,
    2,
    'maps.conservation.ca.gov should be deduplicated under parent conservation.ca.gov'
  );
  assert.deepStrictEqual(
    agencyTagPatterns.map((p) => p.baseUrl),
    ['https://conservation.ca.gov', 'https://myhazards.caloes.ca.gov']
  );

  // 2. ArcGIS Service & URI Stem Regex Generation (covering both rest/services and arcgisoutput)
  const fireServiceRegex = buildServiceUriRegex({
    folder: 'Environment',
    serviceName: 'Fire_Severity_Zones',
    serviceType: 'MapServer',
    label: 'Environment/Fire_Severity_Zones (MapServer)',
  });
  const compiledFireRe = new RegExp(fireServiceRegex, 'i');
  assert.ok(
    compiledFireRe.test('arcgis/rest/services/Environment/Fire_Severity_Zones/MapServer/0/query'),
    'Service regex must match REST service endpoint without leading slash'
  );
  assert.ok(
    compiledFireRe.test('/arcgis/rest/services/Environment/Fire_Severity_Zones/MapServer/export'),
    'Service regex must match REST service endpoint with leading slash'
  );
  assert.ok(
    compiledFireRe.test(
      'arcgis/rest/directories/arcgisoutput/Environment/Fire_Severity_Zones_MapServer/_ags_map123.png'
    ),
    'Service regex must also match dynamic arcgisoutput image directory'
  );
  assert.strictEqual(
    compiledFireRe.test('arcgis/rest/services/Environment/Other_Service/MapServer/0/query'),
    false
  );

  const wildcardUriRe = new RegExp(
    buildUriStemRegex(
      '/arcgis/rest/directories/arcgisoutput/Environment/Fire_Severity_Zones_MapServer/_ags_map*.png'
    ),
    'i'
  );
  assert.ok(
    wildcardUriRe.test(
      'arcgis/rest/directories/arcgisoutput/Environment/Fire_Severity_Zones_MapServer/_ags_map8d200b.png'
    )
  );

  // 3. RewriteRuleStore persistence & "Allow Service X if Referer Tag Y, unless UA Z" XML synthesis
  const memMap = new Map<string, string>();
  const store = new RewriteRuleStore({
    getItem: (k) => memMap.get(k) ?? null,
    setItem: (k, v) => memMap.set(k, v),
  });

  const grp1 = store.getActiveGroup();
  store.updateGroup(grp1.id, {
    name: 'Protect Fire Severity Service',
    refererHeaderMode: 'both',
    exemptOptionsRequests: true,
    exemptHealthChecks: true,
    allowEmptyReferer: false,
  });

  store.toggleServiceDecision(
    {
      serviceId: 5,
      label: 'Environment/Fire_Severity_Zones (MapServer)',
      folder: 'Environment',
      serviceName: 'Fire_Severity_Zones',
      serviceType: 'MapServer',
    },
    'allow'
  );
  store.toggleRefererTagDecision(
    { id: 'tag_ca_agencies', name: 'CA Agencies' },
    'allow',
    'both'
  );
  store.toggleUserAgentDecision(
    {
      key: 'ua:42',
      kind: 'raw',
      uaId: 42,
      label: 'Trove/1.0',
      family: 'Trove',
    },
    'block'
  );

  assert.ok(memMap.has(RULE_STORAGE_KEY), 'RewriteRuleStore must persist to storage');

  const sampleTags = [
    {
      id: 'tag_ca_agencies',
      name: 'CA Agencies',
      color: '#38bdf8',
      createdAt: '2026-12-16T00:00:00Z',
      items: [
        { key: 'conservation.ca.gov', depthAtTagging: 3, addedAt: '2026-12-16T00:00:00Z' },
        {
          key: 'https://myhazards.caloes.ca.gov/viewer/index.html',
          depthAtTagging: -1,
          addedAt: '2026-12-16T00:00:00Z',
        },
      ],
    },
  ];

  const xmlBoth = generateIisRewriteXml(store.getGroups(), sampleTags);
  assert.ok(xmlBoth.includes('<system.webServer>'));
  assert.ok(
    xmlBoth.includes(
      'Tag "CA Agencies" (ALLOW, mode=both) expanded to base URLs: https://conservation.ca.gov, https://myhazards.caloes.ca.gov'
    ),
    'XML comment must document the Referer Tag expanded base URLs'
  );
  assert.ok(
    xmlBoth.includes('name="Protect Fire Severity Service - Block Deny List"'),
    'XML must include explicit Block Deny List rule for Unless UA condition'
  );
  assert.ok(
    xmlBoth.includes('<add input="{HTTP_USER_AGENT}" pattern="Trove/1\\.0" ignoreCase="true" />')
  );
  assert.ok(
    xmlBoth.includes(
      'name="Protect Fire Severity Service - Enforce Referer and Origin Allowlist"'
    ),
    'XML must include Enforce Referer and Origin Allowlist rule'
  );
  // De Morgan's Law for 'both': MatchAll with negate="true" on BOTH {HTTP_REFERER} and {HTTP_ORIGIN}
  assert.ok(
    xmlBoth.includes(
      '<add input="{HTTP_REFERER}" pattern="^https?://([a-z0-9-]+\\.)*(conservation\\.ca\\.gov|myhazards\\.caloes\\.ca\\.gov)(:[0-9]+)?(/.*|$)" negate="true" ignoreCase="true" />'
    ),
    'Allowlist in "both" mode must emit negated HTTP_REFERER base-URL pattern'
  );
  assert.ok(
    xmlBoth.includes(
      '<add input="{HTTP_ORIGIN}" pattern="^https?://([a-z0-9-]+\\.)*(conservation\\.ca\\.gov|myhazards\\.caloes\\.ca\\.gov)(:[0-9]+)?$" negate="true" ignoreCase="true" />'
    ),
    'Allowlist in "both" mode must emit negated HTTP_ORIGIN base-URL pattern'
  );

  // Verify 'referer' only mode emits {HTTP_REFERER} and NOT {HTTP_ORIGIN}
  store.setRefererTagHeaderModeForItem('tag_ca_agencies', 'referer');
  const xmlRefererOnly = generateIisRewriteXml(store.getGroups(), sampleTags);
  assert.ok(xmlRefererOnly.includes('input="{HTTP_REFERER}"'));
  assert.strictEqual(xmlRefererOnly.includes('input="{HTTP_ORIGIN}"'), false);

  // Verify 'origin' only mode emits {HTTP_ORIGIN} and NOT {HTTP_REFERER}
  store.setRefererTagHeaderModeForItem('tag_ca_agencies', 'origin');
  const xmlOriginOnly = generateIisRewriteXml(store.getGroups(), sampleTags);
  assert.ok(xmlOriginOnly.includes('input="{HTTP_ORIGIN}"'));
  assert.strictEqual(xmlOriginOnly.includes('input="{HTTP_REFERER}"'), false);

  // Verify Markdown policy summary includes expanded base URLs and XML block
  store.setRefererTagHeaderModeForItem('tag_ca_agencies', 'both');
  const summaryMd = generatePolicySummaryMarkdown(store.getGroups(), sampleTags);
  assert.ok(summaryMd.includes('# IIS URL Rewrite Traffic Policy Summary'));
  assert.ok(summaryMd.includes('`https://conservation.ca.gov`'));
  assert.ok(summaryMd.includes('`https://myhazards.caloes.ca.gov`'));

  // 4. Verify UI Decluttering in FacetTablesRenderer.renderRefererTable:
  //    When ruleBuilderMode is true, .referer-quick-tag-row is suppressed even when a row is selected,
  //    while .ref-tag-badge and .rule-action-btn are rendered!
  const mockElement = () =>
    ({
      innerHTML: '',
      querySelectorAll: () => [],
    }) as unknown as HTMLElement;

  const refBody = mockElement();
  const tables = new FacetTablesRenderer({
    uriTableBody: mockElement(),
    uaTableBody: mockElement(),
    refererTableBody: refBody,
    callbacks: {
      onToggleServiceId: () => {},
      onToggleUriId: () => {},
      onToggleUaCategory: () => {},
      onToggleUaId: () => {},
      onToggleRefererKey: () => {},
    },
  });

  const selectedRefRows = [
    {
      key: 'conservation.ca.gov',
      label: 'conservation.ca.gov',
      count: 1500,
      percent: 50,
      bytes: 102400,
      totalTimeMs: 18000,
      avgTimeMs: 12,
      isSelected: true,
    },
  ];

  // Normal mode (ruleBuilderMode = false): selected referer row renders .referer-quick-tag-row
  tables.renderRefererTable(selectedRefRows, sampleTags, {
    ruleBuilderMode: false,
    activeRuleGroup: store.getActiveGroup(),
  });
  assert.ok(
    refBody.innerHTML.includes('referer-quick-tag-row'),
    'Normal mode must render inline quick-tagging bar beneath selected referer row'
  );
  assert.strictEqual(
    refBody.innerHTML.includes('rule-action-btn'),
    false,
    'Normal mode must not render [Allow]/[Block] rule buttons'
  );

  // Rule Builder Mode (ruleBuilderMode = true): .referer-quick-tag-row is hidden to prevent UI clutter,
  // while .rule-action-btn and .ref-tag-badge remain visible!
  tables.renderRefererTable(selectedRefRows, sampleTags, {
    ruleBuilderMode: true,
    activeRuleGroup: store.getActiveGroup(),
  });
  assert.strictEqual(
    refBody.innerHTML.includes('referer-quick-tag-row'),
    false,
    'Rule Builder Mode must hide inline .referer-quick-tag-row to prevent UI clutter'
  );
  assert.ok(
    refBody.innerHTML.includes('rule-action-btn allow-btn') &&
      refBody.innerHTML.includes('rule-action-btn block-btn'),
    'Rule Builder Mode must render [✓ Allow] and [✕ Block] action buttons on Referer rows'
  );
  assert.ok(
    refBody.innerHTML.includes('ref-tag-badge'),
    'Rule Builder Mode must preserve Referer Tag badges on rows'
  );
}

/**
 * Unit Tests for Timezone Conversion & Shareable URL Hash Anchor State (`src/client/urlState.ts`)
 */
function runTimezoneAndUrlHashTests(): void {
  console.log('[Tests] Running Timezone & URL Hash State unit tests...');

  // 1. Timezone validation & effective timezone resolution
  assert.strictEqual(isValidTimeZone('UTC'), true);
  assert.strictEqual(isValidTimeZone('America/Los_Angeles'), true);
  assert.strictEqual(isValidTimeZone('Invalid/NoSuchZone_123'), false);

  assert.strictEqual(resolveEffectiveTimeZone('utc', 'America/New_York', 'America/Los_Angeles'), 'UTC');
  assert.strictEqual(
    resolveEffectiveTimeZone('local', 'America/New_York', 'America/Los_Angeles'),
    'America/Los_Angeles'
  );
  assert.strictEqual(
    resolveEffectiveTimeZone('custom', 'America/New_York', 'America/Los_Angeles'),
    'America/New_York'
  );

  const zones = getSupportedTimeZones();
  assert.ok(zones.includes('UTC'));
  assert.ok(zones.includes('America/Los_Angeles'));
  assert.ok(zones.includes('America/New_York'));

  const labelLa = formatTimeZoneDisplayLabel('America/Los_Angeles', '2026-09-01T00:00:00Z');
  assert.ok(labelLa.includes('America/Los_Angeles'));

  // 2. DateTime-local input <-> UTC ISO hour round-trip in UTC, PDT (-07:00), PST (-08:00), and Tokyo (+09:00)
  const sampleSummerUtc = '2026-09-01T07:00:00Z';
  assert.strictEqual(utcIsoToDateTimeLocalInput(sampleSummerUtc, 'UTC'), '2026-09-01T07:00');
  assert.strictEqual(
    utcIsoToDateTimeLocalInput(sampleSummerUtc, 'America/Los_Angeles'),
    '2026-09-01T00:00'
  );
  assert.strictEqual(
    dateTimeLocalInputToUtcIsoHour('2026-09-01T00:00', 'America/Los_Angeles'),
    sampleSummerUtc
  );

  const sampleWinterUtc = '2026-12-01T08:00:00Z';
  assert.strictEqual(
    utcIsoToDateTimeLocalInput(sampleWinterUtc, 'America/Los_Angeles'),
    '2026-12-01T00:00'
  );
  assert.strictEqual(
    dateTimeLocalInputToUtcIsoHour('2026-12-01T00:00', 'America/Los_Angeles'),
    sampleWinterUtc
  );

  const sampleTokyoUtc = '2026-10-15T15:00:00Z';
  assert.strictEqual(
    utcIsoToDateTimeLocalInput(sampleTokyoUtc, 'Asia/Tokyo'),
    '2026-10-16T00:00'
  );
  assert.strictEqual(
    dateTimeLocalInputToUtcIsoHour('2026-10-16T00:00', 'Asia/Tokyo'),
    sampleTokyoUtc
  );

  // 3. Raw log timestamp formatting
  assert.strictEqual(
    formatUtcTimestampForDisplay('2026-09-01', '00:15:30', 'UTC'),
    '2026-09-01 00:15:30'
  );
  const formattedLa = formatUtcTimestampForDisplay(
    '2026-09-01',
    '00:15:30',
    'America/Los_Angeles'
  );
  assert.ok(
    formattedLa.startsWith('2026-08-31 17:15:30'),
    `Expected raw log timestamp in America/Los_Angeles to start with "2026-08-31 17:15:30", got "${formattedLa}"`
  );

  // 4. URL Hash Anchor serialization & parsing round-trip
  const sampleHours = [
    '2026-09-01T00:00:00Z',
    '2026-09-01T01:00:00Z',
    '2026-09-01T02:00:00Z',
    '2026-09-01T03:00:00Z',
    '2026-09-01T04:00:00Z',
  ];

  const defaultState: ShareableViewState = {
    filter: {
      startHourIdx: 0,
      endHourIdx: 4,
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
    },
    tzMode: 'utc',
    customTimeZone: 'America/Los_Angeles',
    uriSearch: '',
    uaSearch: '',
    refererSearch: '',
    rawSearch: '',
    timeSeriesMetric: 'count',
    activeTab: 'facets',
  };

  const originalState: ShareableViewState = {
    filter: {
      startHourIdx: 1,
      endHourIdx: 3,
      excludeHealthChecks: true,
      uriMode: 'raw',
      uaMode: 'raw',
      refererDepth: 4,
      selectedServiceIds: [12, 34],
      selectedUriIds: [56],
      selectedUaCategories: ['browser', 'gis'],
      selectedUaIds: [78],
      selectedRefererKeys: ['maps.conservation.ca.gov', '(Direct / None)'],
      selectedStatuses: [200, 4],
      selectedTagIds: ['tag_agency'],
      tagFilterKeys: ['conservation.ca.gov'],
      taggedRefererKeys: ['conservation.ca.gov'],
      displayTimeZone: 'America/New_York',
    },
    tzMode: 'custom',
    customTimeZone: 'America/New_York',
    uriSearch: 'Fire_Severity',
    uaSearch: 'Chrome',
    refererSearch: 'conservation',
    rawSearch: 'geometry',
    timeSeriesMetric: 'bytes',
    activeTab: 'raw',
  };

  const hashStr = serializeViewStateToHash(originalState, sampleHours);
  assert.ok(hashStr.includes('start=2026-09-01T01%3A00%3A00Z'));
  assert.ok(hashStr.includes('end=2026-09-01T03%3A00%3A00Z'));
  assert.ok(hashStr.includes('tzMode=custom'));
  assert.ok(hashStr.includes('tz=America%2FNew_York'));

  const restored = parseViewStateFromHash(`#${hashStr}`, sampleHours, defaultState);
  assert.ok(restored, 'parseViewStateFromHash must return a valid ShareableViewState');
  assert.strictEqual(restored!.filter.startHourIdx, 1);
  assert.strictEqual(restored!.filter.endHourIdx, 3);
  assert.strictEqual(restored!.filter.excludeHealthChecks, true);
  assert.strictEqual(restored!.filter.uriMode, 'raw');
  assert.strictEqual(restored!.filter.uaMode, 'raw');
  assert.strictEqual(restored!.filter.refererDepth, 4);
  assert.deepStrictEqual(restored!.filter.selectedServiceIds, [12, 34]);
  assert.deepStrictEqual(restored!.filter.selectedUriIds, [56]);
  assert.deepStrictEqual(restored!.filter.selectedUaCategories, ['browser', 'gis']);
  assert.deepStrictEqual(restored!.filter.selectedUaIds, [78]);
  assert.deepStrictEqual(restored!.filter.selectedRefererKeys, [
    'maps.conservation.ca.gov',
    '(Direct / None)',
  ]);
  assert.deepStrictEqual(restored!.filter.selectedStatuses, [200, 4]);
  assert.deepStrictEqual(restored!.filter.selectedTagIds, ['tag_agency']);
  assert.deepStrictEqual(restored!.filter.tagFilterKeys, ['conservation.ca.gov']);
  assert.strictEqual(restored!.tzMode, 'custom');
  assert.strictEqual(restored!.customTimeZone, 'America/New_York');
  assert.strictEqual(restored!.filter.displayTimeZone, 'America/New_York');
  assert.strictEqual(restored!.uriSearch, 'Fire_Severity');
  assert.strictEqual(restored!.uaSearch, 'Chrome');
  assert.strictEqual(restored!.refererSearch, 'conservation');
  assert.strictEqual(restored!.rawSearch, 'geometry');
  assert.strictEqual(restored!.timeSeriesMetric, 'bytes');
  assert.strictEqual(restored!.activeTab, 'raw');
}

/**
 * End-to-End Tests for RawLogReader and HTTP Server Endpoints (`/`, `/js/bundle.js`, `/js/worker.js`, `/data/*`, `/api/raw-logs`)
 */
async function runServerEndToEndTests(projectRoot: string, dicts: DictionariesPayload): Promise<void> {
  console.log('[Tests] Running HTTP Server & RawLogReader end-to-end tests...');

  // Direct RawLogReader check
  const reader = new RawLogReader(projectRoot, dicts);
  const sampleFilter: FilterState = {
    startHourIdx: 0,
    endHourIdx: 24,
    excludeHealthChecks: true,
    uriMode: 'service',
    uaMode: 'category',
    refererDepth: 3,
    selectedServiceIds: [],
    selectedUriIds: [],
    selectedUaCategories: [],
    selectedUaIds: [],
    selectedRefererKeys: ['caloes.ca.gov'],
    selectedStatuses: [200],
  };

  const readerResult = await reader.queryRawLogs({
    filter: sampleFilter,
    limit: 5,
    offset: 0,
  });
  assert.strictEqual(readerResult.records.length, 5);
  for (const rec of readerResult.records) {
    assert.strictEqual(rec.status, 200);
    assert.ok(rec.referer.toLowerCase().includes('caloes.ca.gov'));
  }

  // Verify RawLogReader with Referer Tag filter at Depth 4 matching parent domain at Depth 3
  const tagReaderResult = await reader.queryRawLogs({
    filter: {
      ...sampleFilter,
      refererDepth: 4,
      selectedRefererKeys: [],
      selectedTagIds: ['tag_agency'],
      tagFilterKeys: ['conservation.ca.gov'],
    },
    limit: 5,
    offset: 0,
  });
  assert.strictEqual(tagReaderResult.records.length, 5);
  for (const rec of tagReaderResult.records) {
    assert.ok(rec.referer.toLowerCase().includes('conservation.ca.gov'));
  }

  // Verify static bundle generation for serverless / standalone browser mode
  writeStaticClientBundle(projectRoot);
  const staticBundlePath = path.join(projectRoot, 'public', 'js', 'bundle.js');
  const staticWorkerPath = path.join(projectRoot, 'public', 'js', 'worker.js');
  const readmePath = path.join(projectRoot, 'README.md');
  assert.ok(fs.existsSync(staticBundlePath), 'public/js/bundle.js must exist for standalone browser mode');
  assert.ok(fs.existsSync(staticWorkerPath), 'public/js/worker.js must exist for static server mode');
  assert.ok(fs.existsSync(readmePath), 'README.md must exist at project root');
  const staticBundleContent = fs.readFileSync(staticBundlePath, 'utf8');
  assert.ok(staticBundleContent.includes('__INLINE_WORKER_SOURCE__'), 'bundle.js must embed inline worker source for file:// mode');
  assert.ok(staticBundleContent.includes('__modules["tags"]'), 'bundle.js must include the RefererTagStore tags module');
  assert.ok(staticBundleContent.includes('__modules["urlState"]'), 'bundle.js must include the urlState module for timezone & URL anchor sharing');
  assert.ok(staticBundleContent.includes('__modules["ruleBuilder"]'), 'bundle.js must include the ruleBuilder module for IIS URL Rewrite rule generation');

  // Start HTTP server on an ephemeral port
  const srv = await startServer(0);
  try {
    const addr = srv.address();
    const port = typeof addr === 'object' && addr ? addr.port : 3456;
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Verify HTML index page
    const resIndex = await fetch(`${baseUrl}/`);
    assert.strictEqual(resIndex.status, 200);
    const html = await resIndex.text();
    assert.ok(html.includes('ArcGIS Enterprise IIS Traffic Explorer'));
    assert.ok(html.includes('data-tz-mode="utc"') && html.includes('data-tz-mode="local"') && html.includes('data-tz-mode="custom"'));
    assert.ok(html.includes('btn-share-view'));
    assert.ok(html.includes('btn-toggle-rule-mode') && html.includes('rule-builder-tray'));

    // 2. Verify CSS stylesheet
    const resCss = await fetch(`${baseUrl}/styles.css`);
    assert.strictEqual(resCss.status, 200);

    // 3. Verify bundled client JS and Web Worker JS
    const resBundle = await fetch(`${baseUrl}/js/bundle.js`);
    assert.strictEqual(resBundle.status, 200);
    const bundleText = await resBundle.text();
    assert.ok(bundleText.includes('LogViewerApp'));
    assert.ok(bundleText.includes('serializeViewStateToHash'));

    const resWorker = await fetch(`${baseUrl}/js/worker.js`);
    assert.strictEqual(resWorker.status, 200);
    const workerText = await resWorker.text();
    assert.ok(workerText.includes('CubeQueryEngine'));

    // 4. Verify /api/health
    const resHealth = await fetch(`${baseUrl}/api/health`);
    assert.strictEqual(resHealth.status, 200);
    const healthJson = (await resHealth.json()) as { status: string; stats: { totalRequests: number } };
    assert.strictEqual(healthJson.status, 'ok');
    assert.strictEqual(healthJson.stats.totalRequests, dicts.stats.totalRequests);

    // 5. Verify /api/raw-logs endpoint with filter & pagination
    const apiRes = await fetch(
      `${baseUrl}/api/raw-logs?limit=8&offset=0&filter=${encodeURIComponent(JSON.stringify(sampleFilter))}`
    );
    assert.strictEqual(apiRes.status, 200);
    const apiData = (await apiRes.json()) as { records: Array<{ status: number; referer: string }>; hasMore: boolean };
    assert.strictEqual(apiData.records.length, 8);
    assert.strictEqual(apiData.hasMore, true);
  } finally {
    srv.close();
  }
}

/**
 * Unit & Integration Tests for Persistent Build-Cache ID Registry (`id-registry.json`),
 * Prepending Older Historical Log Files, Client-Side Canonical Key Reconciliation,
 * and Non-Destructive `localStorage` Backup Protection.
 */
async function runPersistentIdAndReconciliationTests(
  projectRoot: string,
  dicts: DictionariesPayload
): Promise<void> {
  console.log('[Tests] Running Persistent ID Registry & Client Reconciliation tests...');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'iis-id-stability-test-'));
  try {
    const tmpDataDir = path.join(tmpRoot, 'data');
    const tmpCacheDir = path.join(tmpDataDir, 'cache');
    fs.mkdirSync(tmpCacheDir, { recursive: true });

    // 1. Verify seeding id-registry.json from an existing dictionaries.json when id-registry.json is absent
    const sampleExistingDicts: DictionariesPayload = {
      hours: ['2026-09-01T00:00:00Z'],
      services: [
        {
          id: 0,
          label: 'Environment/Fire_Severity_Zones (MapServer)',
          folder: 'Environment',
          serviceName: 'Fire_Severity_Zones',
          serviceType: 'MapServer',
        },
        {
          id: 1,
          label: 'Water/Groundwater_Basins (FeatureServer)',
          folder: 'Water',
          serviceName: 'Groundwater_Basins',
          serviceType: 'FeatureServer',
        },
      ],
      uris: [
        {
          id: 0,
          stem: '/arcgis/rest/services/Environment/Fire_Severity_Zones/MapServer/0/query',
          serviceId: 0,
          operation: 'query',
          isHealthProbe: false,
        },
        {
          id: 1,
          stem: '/arcgis/rest/services/Water/Groundwater_Basins/FeatureServer/0/query',
          serviceId: 1,
          operation: 'query',
          isHealthProbe: false,
        },
      ],
      userAgents: [
        {
          id: 0,
          raw: 'Trove/1.0',
          display: 'Trove/1.0',
          category: 'bot_script',
          family: 'Trove',
          isHealthProbe: false,
        },
        {
          id: 1,
          raw: 'ArcGISPro/3.2',
          display: 'ArcGISPro/3.2',
          category: 'gis',
          family: 'ArcGIS Pro',
          isHealthProbe: false,
        },
      ],
      referers: [
        {
          id: 0,
          raw: 'https://maps.conservation.ca.gov/fire/',
          host: 'maps.conservation.ca.gov',
          revLabels: ['gov', 'ca', 'conservation', 'maps'],
          isIpOrSpecial: false,
        },
      ],
      statuses: [200],
      stats: {
        totalRequests: 100,
        totalBytes: 50000,
        totalTimeMs: 1200,
        totalFiles: 1,
        totalTuples: 2,
        startDate: '2026-09-01T00:00:00Z',
        endDate: '2026-09-01T00:00:00Z',
      },
    };

    fs.writeFileSync(path.join(tmpDataDir, 'dictionaries.json'), JSON.stringify(sampleExistingDicts));
    const seededReg = loadOrSeedIdRegistry(tmpCacheDir, tmpDataDir);
    assert.ok(
      fs.existsSync(path.join(tmpCacheDir, ID_REGISTRY_FILENAME)),
      'loadOrSeedIdRegistry must create id-registry.json when seeding from existing dictionaries.json'
    );
    assert.deepStrictEqual(seededReg.services, [
      'Environment/Fire_Severity_Zones (MapServer)',
      'Water/Groundwater_Basins (FeatureServer)',
    ]);
    assert.deepStrictEqual(seededReg.uris, [
      '/arcgis/rest/services/Environment/Fire_Severity_Zones/MapServer/0/query',
      '/arcgis/rest/services/Water/Groundwater_Basins/FeatureServer/0/query',
    ]);
    assert.deepStrictEqual(seededReg.userAgents, ['Trove/1.0', 'ArcGISPro/3.2']);
    assert.deepStrictEqual(seededReg.referers, ['https://maps.conservation.ca.gov/fire/']);

    // 2. Simulate preprocessing September log (u_ex260901.log) first, then prepending an OLDER August log (u_ex260801.log)
    const sepCache: DailyCachePayload = {
      version: 1,
      fileName: 'u_ex260901.log',
      fileSize: 1024,
      mtimeMs: 1000,
      totalLines: 50,
      hours: ['2026-09-01T00:00:00Z'],
      uris: [
        '/arcgis/rest/services/Environment/Fire_Severity_Zones/MapServer/0/query',
        '/arcgis/rest/services/Water/Groundwater_Basins/FeatureServer/0/query',
      ],
      userAgents: ['Trove/1.0', 'ArcGISPro/3.2'],
      referers: ['https://maps.conservation.ca.gov/fire/'],
      tuples: [
        { h: 0, u: 0, a: 0, r: 0, s: 200, c: 30, b: 15000, t: 600 },
        { h: 0, u: 1, a: 1, r: 0, s: 200, c: 20, b: 10000, t: 400 },
      ],
    };
    fs.writeFileSync(
      path.join(tmpCacheDir, 'u_ex260901.log.json'),
      JSON.stringify(sepCache)
    );

    // Run merge with only September log first
    await mergeDailyCaches(['u_ex260901.log'], tmpCacheDir, tmpDataDir);
    const dictsAfterSep = JSON.parse(
      fs.readFileSync(path.join(tmpDataDir, 'dictionaries.json'), 'utf8')
    ) as DictionariesPayload;

    assert.strictEqual(dictsAfterSep.services[0].label, 'Environment/Fire_Severity_Zones (MapServer)');
    assert.strictEqual(dictsAfterSep.services[1].label, 'Water/Groundwater_Basins (FeatureServer)');
    assert.strictEqual(
      dictsAfterSep.uris[0].stem,
      '/arcgis/rest/services/Environment/Fire_Severity_Zones/MapServer/0/query'
    );
    assert.strictEqual(dictsAfterSep.userAgents[0].raw, 'Trove/1.0');
    assert.strictEqual(dictsAfterSep.referers[0].raw, 'https://maps.conservation.ca.gov/fire/');

    // Now prepend an OLDER historical log file (u_ex260801.log) that comes FIRST alphabetically!
    // It introduces brand-new Services, URIs, User-Agents, and Referers as well as overlapping ones.
    const augCache: DailyCachePayload = {
      version: 1,
      fileName: 'u_ex260801.log',
      fileSize: 2048,
      mtimeMs: 900,
      totalLines: 75,
      hours: ['2026-08-01T00:00:00Z'],
      uris: [
        '/arcgis/rest/services/Legacy/August_Historical_Parcel_Service/MapServer/export',
        '/arcgis/rest/services/Environment/Fire_Severity_Zones/MapServer/0/query',
      ],
      userAgents: ['LegacyBot/0.9', 'Trove/1.0'],
      referers: ['https://august-portal.ca.gov/', 'https://maps.conservation.ca.gov/fire/'],
      tuples: [
        { h: 0, u: 0, a: 0, r: 0, s: 200, c: 45, b: 90000, t: 900 },
        { h: 0, u: 1, a: 1, r: 1, s: 200, c: 30, b: 15000, t: 500 },
      ],
    };
    fs.writeFileSync(
      path.join(tmpCacheDir, 'u_ex260801.log.json'),
      JSON.stringify(augCache)
    );

    // Merge with ['u_ex260801.log', 'u_ex260901.log'] (older file first!)
    await mergeDailyCaches(
      ['u_ex260801.log', 'u_ex260901.log'],
      tmpCacheDir,
      tmpDataDir
    );
    const dictsAfterAugPrepended = JSON.parse(
      fs.readFileSync(path.join(tmpDataDir, 'dictionaries.json'), 'utf8')
    ) as DictionariesPayload;

    // Verify 100% of September IDs (0..N-1) are UNCHANGED even though u_ex260801.log was processed first!
    assert.strictEqual(
      dictsAfterAugPrepended.services[0].label,
      'Environment/Fire_Severity_Zones (MapServer)',
      'Service ID 0 must not shift when an older log file is prepended'
    );
    assert.strictEqual(
      dictsAfterAugPrepended.services[1].label,
      'Water/Groundwater_Basins (FeatureServer)',
      'Service ID 1 must not shift when an older log file is prepended'
    );
    assert.strictEqual(
      dictsAfterAugPrepended.services[2].label,
      'Legacy/August_Historical_Parcel_Service (MapServer)',
      'Newly discovered service from older log file must be appended at ID 2'
    );

    assert.strictEqual(
      dictsAfterAugPrepended.uris[0].stem,
      '/arcgis/rest/services/Environment/Fire_Severity_Zones/MapServer/0/query',
      'URI ID 0 must not shift when an older log file is prepended'
    );
    assert.strictEqual(
      dictsAfterAugPrepended.uris[1].stem,
      '/arcgis/rest/services/Water/Groundwater_Basins/FeatureServer/0/query',
      'URI ID 1 must not shift when an older log file is prepended'
    );
    assert.strictEqual(
      dictsAfterAugPrepended.uris[2].stem,
      '/arcgis/rest/services/Legacy/August_Historical_Parcel_Service/MapServer/export',
      'Newly discovered URI from older log file must be appended at ID 2'
    );

    assert.strictEqual(dictsAfterAugPrepended.userAgents[0].raw, 'Trove/1.0');
    assert.strictEqual(dictsAfterAugPrepended.userAgents[1].raw, 'ArcGISPro/3.2');
    assert.strictEqual(dictsAfterAugPrepended.userAgents[2].raw, 'LegacyBot/0.9');

    assert.strictEqual(
      dictsAfterAugPrepended.referers[0].raw,
      'https://maps.conservation.ca.gov/fire/'
    );
    assert.strictEqual(
      dictsAfterAugPrepended.referers[1].raw,
      'https://august-portal.ca.gov/'
    );

    // Verify CubeQueryEngine over the merged August+September cube returns exact counts by original IDs
    const mergedCubeBuf = fs.readFileSync(path.join(tmpDataDir, 'cube.bin'));
    const mergedCubeAb = mergedCubeBuf.buffer.slice(
      mergedCubeBuf.byteOffset,
      mergedCubeBuf.byteOffset + mergedCubeBuf.byteLength
    );
    const mergedEngine = new CubeQueryEngine(dictsAfterAugPrepended, mergedCubeAb);
    const fireServiceRes = mergedEngine.executeQuery({
      startHourIdx: 0,
      endHourIdx: dictsAfterAugPrepended.hours.length - 1,
      excludeHealthChecks: false,
      uriMode: 'service',
      uaMode: 'category',
      refererDepth: 3,
      selectedServiceIds: [0], // Original Service ID 0!
      selectedUriIds: [],
      selectedUaCategories: [],
      selectedUaIds: [],
      selectedRefererKeys: [],
      selectedStatuses: [],
    });
    assert.strictEqual(
      fireServiceRes.totalRequests,
      60,
      'Service ID 0 (Fire_Severity_Zones) must aggregate 30 requests from Sep + 30 requests from Aug = 60'
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  // 3. Verify Client-Side Canonical Key Reconciliation (`RewriteRuleStore.reconcileWithDictionaries`)
  const memMap = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => memMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      memMap.set(k, v);
    },
  };

  // Seed storage with a rule group whose numeric IDs (99999, 88888, 77777, old_tag_id) are stale/shifted
  const realService = dicts.services[0];
  const realUri = dicts.uris[0];
  const realUa = dicts.userAgents[0];

  const stalePayload = {
    version: 1,
    activeGroupId: 'grp_stale',
    groups: [
      {
        id: 'grp_stale',
        name: 'Cross-Env Rule Group',
        enabled: true,
        refererHeaderMode: 'both',
        allowEmptyReferer: false,
        exemptOptionsRequests: true,
        exemptHealthChecks: false,
        services: [
          {
            serviceId: 99999,
            label: realService.label,
            folder: realService.folder,
            serviceName: realService.serviceName,
            serviceType: realService.serviceType,
            decision: 'block',
          },
        ],
        uris: [
          {
            uriId: 88888,
            stem: realUri.stem,
            decision: 'allow',
          },
        ],
        userAgents: [
          {
            key: 'ua:77777',
            kind: 'raw',
            uaId: 77777,
            label: realUa.display,
            raw: realUa.raw,
            decision: 'block',
          },
        ],
        referers: [],
        refererTags: [
          {
            tagId: 'tag_old_deleted_id',
            tagName: 'Partner Agencies',
            decision: 'allow',
          },
        ],
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      },
    ],
  };
  mockStorage.setItem(RULE_STORAGE_KEY, JSON.stringify(stalePayload));

  const ruleStore = new RewriteRuleStore(mockStorage);

  // Even BEFORE reconcileWithDictionaries is called, getServiceDecision / getUriDecision / getUserAgentDecision
  // must match by canonical string fallback!
  assert.strictEqual(
    ruleStore.getServiceDecision(realService.id, 'grp_stale', realService.label),
    'block',
    'getServiceDecision must match by canonical service label even when numeric serviceId differs'
  );
  assert.strictEqual(
    ruleStore.getUriDecision(realUri.id, 'grp_stale', realUri.stem),
    'allow',
    'getUriDecision must match by canonical URI stem even when numeric uriId differs'
  );
  assert.strictEqual(
    ruleStore.getUserAgentDecision(`ua:${realUa.id}`, 'grp_stale', realUa.raw),
    'block',
    'getUserAgentDecision must match by canonical UA string even when numeric uaId differs'
  );

  // Now run reconcileWithDictionaries and verify all numeric IDs are healed in place
  const reconResult = ruleStore.reconcileWithDictionaries({
    services: dicts.services,
    uris: dicts.uris,
    userAgents: dicts.userAgents,
    refererTags: [{ id: 'tag_new_partner_id', name: 'Partner Agencies' }],
  });
  assert.strictEqual(reconResult.updatedServices, 1);
  assert.strictEqual(reconResult.updatedUris, 1);
  assert.strictEqual(reconResult.updatedUserAgents, 1);
  assert.strictEqual(reconResult.updatedRefererTags, 1);

  const healedGroup = ruleStore.getActiveGroup();
  assert.strictEqual(healedGroup.services[0].serviceId, realService.id);
  assert.strictEqual(healedGroup.uris[0].uriId, realUri.id);
  assert.strictEqual(healedGroup.userAgents[0].uaId, realUa.id);
  assert.strictEqual(healedGroup.userAgents[0].key, `ua:${realUa.id}`);
  assert.strictEqual(healedGroup.refererTags[0].tagId, 'tag_new_partner_id');

  // 4. Verify Non-Destructive localStorage Backup on Corrupted Payload for both Stores
  const corruptMap = new Map<string, string>();
  const corruptStorage = {
    getItem: (k: string) => corruptMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      corruptMap.set(k, v);
    },
  };

  corruptStorage.setItem(TAG_STORAGE_KEY, '{corrupted_json_payload');
  corruptStorage.setItem(RULE_STORAGE_KEY, '{corrupted_rules_payload');

  const recoveredTagStore = new RefererTagStore(corruptStorage);
  const recoveredRuleStore = new RewriteRuleStore(corruptStorage);

  assert.strictEqual(
    corruptStorage.getItem(TAG_STORAGE_BACKUP_KEY),
    '{corrupted_json_payload',
    'RefererTagStore must preserve unparseable localStorage payload in TAG_STORAGE_BACKUP_KEY'
  );
  assert.strictEqual(
    corruptStorage.getItem(RULE_STORAGE_BACKUP_KEY),
    '{corrupted_rules_payload',
    'RewriteRuleStore must preserve unparseable localStorage payload in RULE_STORAGE_BACKUP_KEY'
  );
  assert.strictEqual(recoveredTagStore.getTags().length, 0);
  assert.strictEqual(recoveredRuleStore.getGroups().length, 1);

  // Verify RefererTagStore v1 array compatibility and v2 exportJson / importJson round-trip
  corruptStorage.setItem(
    TAG_STORAGE_KEY,
    JSON.stringify([
      {
        id: 'tag_v1',
        name: 'Legacy V1 Array Tag',
        color: '#38bdf8',
        items: [{ key: 'conservation.ca.gov', depthAtTagging: 3, addedAt: '2026-12-01T00:00:00Z' }],
      },
    ])
  );
  recoveredTagStore.loadFromStorage();
  assert.strictEqual(recoveredTagStore.getTags().length, 1);
  assert.strictEqual(recoveredTagStore.getTags()[0].name, 'Legacy V1 Array Tag');
  const exportedTagsJson = recoveredTagStore.exportJson();
  assert.ok(exportedTagsJson.includes('"version": 2'));
  const importedCount = recoveredTagStore.importJson(exportedTagsJson);
  assert.strictEqual(importedCount, 1);

  // Verify real data/cache/id-registry.json exists or can be loaded/seeded cleanly
  const realCacheDir = path.join(projectRoot, 'data', 'cache');
  const realDataDir = path.join(projectRoot, 'data');
  const realRegistry = loadOrSeedIdRegistry(realCacheDir, realDataDir);
  assert.strictEqual(realRegistry.services.length, dicts.services.length);
  assert.strictEqual(realRegistry.uris.length, dicts.uris.length);
  assert.strictEqual(realRegistry.userAgents.length, dicts.userAgents.length);
  assert.strictEqual(realRegistry.referers.length, dicts.referers.length);
}

async function main(): Promise<void> {
  const t0 = Date.now();
  const projectRoot = process.cwd();

  runUriClassifierTests();
  runUaClassifierTests();
  runRefererParserTests();
  runRefererTagTests();
  runRuleBuilderTests();
  runTimezoneAndUrlHashTests();
  const dicts = runCubeIntegrationTests(projectRoot);
  await runPersistentIdAndReconciliationTests(projectRoot, dicts);
  await runServerEndToEndTests(projectRoot, dicts);

  const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
  console.log(`[Tests] All unit, integration, and end-to-end tests passed in ${elapsed}s!`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[Tests] Test suite failed:', err);
    process.exit(1);
  });
}
