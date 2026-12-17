import type {
  DatasetStats,
  FilterState,
  QueryResultPayload,
  RawLogRecord,
  RawLogsApiResponse,
  ServiceEntry,
  TimezoneMode,
  UACategory,
} from '../types';
import { DashboardCharts, formatBytesCompact } from './charts';
import { FacetTablesRenderer, escapeHtml } from './tables';
import {
  RefererTagStore,
  TAG_COLOR_PALETTE,
  buildTagExportRows,
  buildTagsCsv,
} from './tags';
import {
  ShareableViewState,
  dateTimeLocalInputToUtcIsoHour,
  formatTimeZoneDisplayLabel,
  formatUtcTimestampForDisplay,
  getBrowserTimeZone,
  getSupportedTimeZones,
  getTimeZoneShortName,
  parseViewStateFromHash,
  resolveEffectiveTimeZone,
  serializeViewStateToHash,
  utcIsoToDateTimeLocalInput,
} from './urlState';

const UA_CATEGORY_LABELS: Record<UACategory, string> = {
  browser: 'Typical Browser',
  gis: 'GIS Client',
  monitoring: 'Monitoring / Health Check',
  bot_script: 'Bots / Scripts',
};

export class LogViewerApp {
  private worker: Worker;
  private hours: string[] = [];
  private servicesById = new Map<number, string>();
  private tagStore = new RefererTagStore();
  private filter: FilterState = {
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

  private tzMode: TimezoneMode = 'utc';
  private customTimeZone: string =
    getBrowserTimeZone() !== 'UTC' ? getBrowserTimeZone() : 'America/Los_Angeles';

  private uriSearch = '';
  private uaSearch = '';
  private refererSearch = '';
  private timeSeriesMetric: 'count' | 'bytes' | 'avgTimeMs' = 'count';
  private lastQueryResult: QueryResultPayload | null = null;
  private lastRawLogsData: RawLogsApiResponse | null = null;
  private requestCounter = 0;
  private isApplyingHashState = false;

  private activeTab: 'facets' | 'raw' = 'facets';
  private rawOffset = 0;
  private rawLimit = 100;
  private rawSearch = '';

  private modalActiveTagId: string | null = null; // null = "All Tags"
  private newTagSelectedColor: string = TAG_COLOR_PALETTE[0];
  private modalIncludeSubdomains = true;

  private charts!: DashboardCharts;
  private tables!: FacetTablesRenderer;

  constructor() {
    this.worker = this.createWorkerInstance();
    this.initComponents();
    this.bindEvents();
    this.setupWorkerListeners();
    if (window.location.protocol === 'file:') {
      this.promptForLocalDataFiles();
    } else {
      this.setLoadingStatus('Loading 105-day binary cube & dictionaries into Web Worker...');
      this.worker.postMessage({ type: 'INIT' });
    }
  }

  private createWorkerInstance(): Worker {
    const inlineSrc = (window as unknown as { __INLINE_WORKER_SOURCE__?: string }).__INLINE_WORKER_SOURCE__;
    if (window.location.protocol === 'file:' && inlineSrc) {
      const blob = new Blob([inlineSrc], { type: 'application/javascript' });
      return new Worker(URL.createObjectURL(blob));
    }
    try {
      return new Worker('./js/worker.js');
    } catch {
      if (inlineSrc) {
        const blob = new Blob([inlineSrc], { type: 'application/javascript' });
        return new Worker(URL.createObjectURL(blob));
      }
      return new Worker('/js/worker.js');
    }
  }

  private promptForLocalDataFiles(): void {
    const el = document.getElementById('status-indicator');
    if (!el) return;
    el.style.color = '#fbbf24';
    el.innerHTML = `
      Standalone Browser Mode (<code>file://</code>):
      <label class="pill-btn active" style="margin-left: 8px; cursor: pointer; display: inline-block;">
        Select <code>dictionaries.json</code> &amp; <code>cube.bin</code> from <code>data/</code>
        <input type="file" id="local-data-picker" multiple accept=".json,.bin" style="display: none;" />
      </label>
    `;
    const picker = document.getElementById('local-data-picker') as HTMLInputElement | null;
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
      } catch (err) {
        this.setLoadingStatus(`Error reading selected files: ${String(err)}`, true);
      }
    });
  }

  private initComponents(): void {
    this.charts = new DashboardCharts({
      timeSeriesContainer: document.getElementById('chart-timeseries')!,
      hodContainer: document.getElementById('chart-hod')!,
      dowContainer: document.getElementById('chart-dow')!,
      statusContainer: document.getElementById('chart-status')!,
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

    this.tables = new FacetTablesRenderer({
      uriTableBody: document.getElementById('uri-table-body')!,
      uaTableBody: document.getElementById('ua-table-body')!,
      refererTableBody: document.getElementById('referer-table-body')!,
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

  private initTimeZoneControls(): void {
    const localBtn = document.getElementById('btn-tz-local');
    const browserTz = getBrowserTimeZone();
    if (localBtn) {
      const shortAbbrev = getTimeZoneShortName(browserTz);
      localBtn.textContent = shortAbbrev ? `Browser (${shortAbbrev})` : 'Browser';
      localBtn.title = `Display times in your browser timezone (${browserTz})`;
    }

    const customSelect = document.getElementById('select-custom-tz') as HTMLSelectElement | null;
    if (customSelect) {
      const zones = getSupportedTimeZones();
      customSelect.innerHTML = zones
        .map(
          (tz) =>
            `<option value="${escapeHtml(tz)}" ${
              tz === this.customTimeZone ? 'selected' : ''
            }>${escapeHtml(tz)}</option>`
        )
        .join('');
    }
    this.syncTimeZoneControlsAndLabels();
  }

  private getEffectiveTimeZone(): string {
    return resolveEffectiveTimeZone(this.tzMode, this.customTimeZone);
  }

  private syncTimeZoneControlsAndLabels(): void {
    const effectiveTz = this.getEffectiveTimeZone();
    this.filter.displayTimeZone = effectiveTz;

    document.querySelectorAll('[data-tz-mode]').forEach((btn) => {
      const mode = (btn as HTMLElement).dataset.tzMode;
      btn.classList.toggle('active', mode === this.tzMode);
    });

    const customSelect = document.getElementById('select-custom-tz') as HTMLSelectElement | null;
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
    const displayLabel = formatTimeZoneDisplayLabel(effectiveTz, refIso);
    const shortLabel = getTimeZoneShortName(effectiveTz, refIso);

    const windowTzEl = document.getElementById('time-window-tz-label');
    if (windowTzEl) windowTzEl.textContent = displayLabel;

    const hodTzEl = document.getElementById('chart-hod-tz-label');
    if (hodTzEl) hodTzEl.textContent = shortLabel;

    const rawTzEl = document.getElementById('raw-log-tz-label');
    if (rawTzEl) rawTzEl.textContent = shortLabel;
  }

  private setupWorkerListeners(): void {
    this.worker.onmessage = (ev: MessageEvent) => {
      const msg = ev.data;
      if (!msg) return;

      if (msg.type === 'INIT_READY') {
        this.hours = msg.hours || [];
        const services: ServiceEntry[] = msg.services || [];
        for (const s of services) {
          this.servicesById.set(s.id, s.label);
        }
        const stats: DatasetStats = msg.stats;
        this.filter.startHourIdx = 0;
        this.filter.endHourIdx = Math.max(0, this.hours.length - 1);

        // Apply initial URL hash anchor if present
        this.applyStateFromLocationHash();
        this.syncUiControlsFromState();

        this.setLoadingStatus(
          `Ready • ${stats.totalFiles} daily logs (${stats.totalRequests.toLocaleString()} requests)`
        );
        this.triggerQuery();
      } else if (msg.type === 'QUERY_RESULT') {
        if (msg.requestId !== this.requestCounter) return;
        const result: QueryResultPayload = msg.result;
        this.lastQueryResult = result;
        this.renderQueryResult(result);
        if (this.activeTab === 'raw') {
          this.rawOffset = 0;
          this.loadRawLogs();
        }
      } else if (msg.type === 'NEED_LOCAL_FILES') {
        this.promptForLocalDataFiles();
      } else if (msg.type === 'ERROR') {
        this.setLoadingStatus(`Error: ${msg.error}`, true);
      }
    };
  }

  private bindEvents(): void {
    // Date / Time inputs (interpreted in the active display timezone)
    const startInput = document.getElementById('filter-start-dt') as HTMLInputElement;
    const endInput = document.getElementById('filter-end-dt') as HTMLInputElement;

    const applyDateInputs = () => {
      if (!this.hours.length) return;
      const tz = this.getEffectiveTimeZone();
      const startVal = startInput.value
        ? dateTimeLocalInputToUtcIsoHour(startInput.value, tz)
        : '';
      const endVal = endInput.value
        ? dateTimeLocalInputToUtcIsoHour(endInput.value, tz)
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
        const mode = (btn as HTMLElement).dataset.tzMode as TimezoneMode;
        if (!mode || this.tzMode === mode) return;
        this.tzMode = mode;
        this.syncTimeZoneControlsAndLabels();
        this.syncDateInputsFromFilter();
        if (this.lastRawLogsData && this.activeTab === 'raw') {
          this.renderRawLogsTable(this.lastRawLogsData);
        }
        this.triggerQuery();
      });
    });

    const customSelect = document.getElementById('select-custom-tz') as HTMLSelectElement | null;
    customSelect?.addEventListener('change', () => {
      if (!customSelect.value) return;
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
      if (this.isApplyingHashState || !this.hours.length) return;
      if (this.applyStateFromLocationHash()) {
        this.syncUiControlsFromState();
        this.triggerQuery();
      }
    });

    // Quick time presets
    document.querySelectorAll('[data-range-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.hours.length) return;
        const preset = (btn as HTMLElement).dataset.rangePreset;
        const maxIdx = this.hours.length - 1;
        if (preset === 'all') {
          this.filter.startHourIdx = 0;
          this.filter.endHourIdx = maxIdx;
        } else if (preset === '7d') {
          this.filter.endHourIdx = maxIdx;
          this.filter.startHourIdx = Math.max(0, maxIdx - 7 * 24 + 1);
        } else if (preset === '30d') {
          this.filter.endHourIdx = maxIdx;
          this.filter.startHourIdx = Math.max(0, maxIdx - 30 * 24 + 1);
        } else if (preset === 'sep') {
          this.setMonthRange('2026-09');
        } else if (preset === 'oct') {
          this.setMonthRange('2026-10');
        } else if (preset === 'nov') {
          this.setMonthRange('2026-11');
        } else if (preset === 'dec') {
          this.setMonthRange('2026-12');
        }
        this.syncDateInputsFromFilter();
        this.triggerQuery();
      });
    });

    // Exclude Health Checks toggle
    const healthCheckToggle = document.getElementById('toggle-exclude-health') as HTMLInputElement;
    healthCheckToggle?.addEventListener('change', () => {
      this.filter.excludeHealthChecks = healthCheckToggle.checked;
      this.triggerQuery();
    });

    // HTTP Status class buttons
    document.querySelectorAll('[data-status-class]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = (btn as HTMLElement).dataset.statusClass;
        if (val === 'all') {
          this.filter.selectedStatuses = [];
        } else {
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
        const m = (btn as HTMLElement).dataset.tsMetric as 'count' | 'bytes' | 'avgTimeMs';
        if (!m) return;
        this.timeSeriesMetric = m;
        document.querySelectorAll('[data-ts-metric]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.syncUrlHash();
        if (this.lastQueryResult) {
          this.charts.renderTimeSeries(
            this.lastQueryResult.timeSeries,
            this.lastQueryResult.timeGranularity,
            this.timeSeriesMetric
          );
        }
      });
    });

    // URI Combine Mode toggle
    document.querySelectorAll('[data-uri-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = (btn as HTMLElement).dataset.uriMode as 'service' | 'raw';
        if (!mode || this.filter.uriMode === mode) return;
        this.filter.uriMode = mode;
        document.querySelectorAll('[data-uri-mode]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.triggerQuery();
      });
    });

    // User-Agent Combine Mode toggle
    document.querySelectorAll('[data-ua-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = (btn as HTMLElement).dataset.uaMode as 'category' | 'raw';
        if (!mode || this.filter.uaMode === mode) return;
        this.filter.uaMode = mode;
        document.querySelectorAll('[data-ua-mode]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.triggerQuery();
      });
    });

    // Referer Depth buttons
    document.querySelectorAll('[data-ref-depth]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const depth = Number((btn as HTMLElement).dataset.refDepth);
        if (isNaN(depth) || this.filter.refererDepth === depth) return;
        // Clear previous depth-specific referer selections when changing rollup depth so user isn't stuck on a key from another depth
        this.filter.selectedRefererKeys = [];
        this.filter.refererDepth = depth;
        document.querySelectorAll('[data-ref-depth]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.triggerQuery();
      });
    });

    // Facet search inputs
    const bindSearchInput = (id: string, setter: (v: string) => void) => {
      const el = document.getElementById(id) as HTMLInputElement | null;
      let timer: number | undefined;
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
        const tab = (btn as HTMLElement).dataset.mainTab as 'facets' | 'raw';
        if (!tab) return;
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

    const rawSearchEl = document.getElementById('input-raw-search') as HTMLInputElement | null;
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
      const nameInput = document.getElementById('input-new-tag-name') as HTMLInputElement | null;
      const name = nameInput?.value.trim() || '';
      if (!name) return;
      const created = this.tagStore.createTag(name, this.newTagSelectedColor);
      if (nameInput) nameInput.value = '';
      this.modalActiveTagId = created.id;
      this.newTagSelectedColor = this.tagStore.getNextSuggestedColor();
      this.refreshTagStateAndUI();
    };

    document.getElementById('btn-create-tag')?.addEventListener('click', handleCreateTagFromModal);
    document.getElementById('input-new-tag-name')?.addEventListener('keydown', (ev) => {
      if ((ev as KeyboardEvent).key === 'Enter') {
        ev.preventDefault();
        handleCreateTagFromModal();
      }
    });

    const includeSubToggle = document.getElementById(
      'toggle-modal-include-subdomains'
    ) as HTMLInputElement | null;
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

  private setMonthRange(yearMonth: string): void {
    let first = -1;
    let last = -1;
    for (let i = 0; i < this.hours.length; i++) {
      if (this.hours[i].startsWith(yearMonth)) {
        if (first === -1) first = i;
        last = i;
      }
    }
    if (first !== -1 && last !== -1) {
      this.filter.startHourIdx = first;
      this.filter.endHourIdx = last;
    }
  }

  private findNearestHourIdx(isoHour: string, preferEnd: boolean): number {
    for (let i = 0; i < this.hours.length; i++) {
      if (this.hours[i] >= isoHour) return i;
    }
    return preferEnd ? this.hours.length - 1 : 0;
  }

  private syncDateInputsFromFilter(): void {
    if (!this.hours.length) return;
    const tz = this.getEffectiveTimeZone();
    const startIso = this.hours[this.filter.startHourIdx] || this.hours[0];
    const endIso = this.hours[this.filter.endHourIdx] || this.hours[this.hours.length - 1];
    const startInput = document.getElementById('filter-start-dt') as HTMLInputElement | null;
    const endInput = document.getElementById('filter-end-dt') as HTMLInputElement | null;
    if (startInput && startIso) {
      startInput.value = utcIsoToDateTimeLocalInput(startIso, tz);
    }
    if (endInput && endIso) {
      endInput.value = utcIsoToDateTimeLocalInput(endIso, tz);
    }
    this.syncTimeZoneControlsAndLabels();
  }

  private syncMainTabDisplay(): void {
    document.querySelectorAll('[data-main-tab]').forEach((b) => {
      const t = (b as HTMLElement).dataset.mainTab;
      b.classList.toggle('active', t === this.activeTab);
    });
    const facetsPanel = document.getElementById('panel-facets');
    const rawPanel = document.getElementById('panel-raw');
    if (facetsPanel && rawPanel) {
      if (this.activeTab === 'facets') {
        facetsPanel.style.display = 'grid';
        rawPanel.style.display = 'none';
      } else {
        facetsPanel.style.display = 'none';
        rawPanel.style.display = 'block';
      }
    }
  }

  private syncUiControlsFromState(): void {
    this.syncTimeZoneControlsAndLabels();
    this.syncDateInputsFromFilter();
    this.syncStatusButtons();
    this.syncMainTabDisplay();

    const healthCheckToggle = document.getElementById(
      'toggle-exclude-health'
    ) as HTMLInputElement | null;
    if (healthCheckToggle) {
      healthCheckToggle.checked = Boolean(this.filter.excludeHealthChecks);
    }

    document.querySelectorAll('[data-uri-mode]').forEach((btn) => {
      const mode = (btn as HTMLElement).dataset.uriMode;
      btn.classList.toggle('active', mode === this.filter.uriMode);
    });

    document.querySelectorAll('[data-ua-mode]').forEach((btn) => {
      const mode = (btn as HTMLElement).dataset.uaMode;
      btn.classList.toggle('active', mode === this.filter.uaMode);
    });

    document.querySelectorAll('[data-ref-depth]').forEach((btn) => {
      const depth = Number((btn as HTMLElement).dataset.refDepth);
      btn.classList.toggle('active', depth === this.filter.refererDepth);
    });

    document.querySelectorAll('[data-ts-metric]').forEach((btn) => {
      const m = (btn as HTMLElement).dataset.tsMetric;
      btn.classList.toggle('active', m === this.timeSeriesMetric);
    });

    const uriInput = document.getElementById('search-uri') as HTMLInputElement | null;
    if (uriInput) uriInput.value = this.uriSearch;
    const uaInput = document.getElementById('search-ua') as HTMLInputElement | null;
    if (uaInput) uaInput.value = this.uaSearch;
    const refInput = document.getElementById('search-referer') as HTMLInputElement | null;
    if (refInput) refInput.value = this.refererSearch;
    const rawInput = document.getElementById('input-raw-search') as HTMLInputElement | null;
    if (rawInput) rawInput.value = this.rawSearch;
  }

  private getShareableViewState(): ShareableViewState {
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

  private applyStateFromLocationHash(): boolean {
    const rawHash = window.location.hash || '';
    if (!rawHash || rawHash === '#') return false;

    const parsed = parseViewStateFromHash(
      rawHash,
      this.hours,
      this.getShareableViewState()
    );
    if (!parsed) return false;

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
    const unresolvedSharedTagFilter =
      (parsed.filter.selectedTagIds || []).some((id) => !localTagIds.has(id)) &&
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

  private syncUrlHash(): void {
    if (!this.hours.length) return;
    const hashStr = serializeViewStateToHash(this.getShareableViewState(), this.hours);
    const nextHash = hashStr ? `#${hashStr}` : '';
    if (window.location.hash === nextHash) return;

    this.isApplyingHashState = true;
    try {
      const baseUrl = window.location.href.split('#')[0];
      window.history.replaceState(null, '', `${baseUrl}${nextHash}`);
    } catch {
      window.location.hash = nextHash;
    } finally {
      this.isApplyingHashState = false;
    }
  }

  private async copyShareLinkToClipboard(): Promise<void> {
    this.syncUrlHash();
    const shareUrl = window.location.href;
    let copied = false;

    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(shareUrl);
        copied = true;
      } catch {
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
      } catch {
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

  private syncStatusButtons(): void {
    const sel = new Set(this.filter.selectedStatuses);
    document.querySelectorAll('[data-status-class]').forEach((btn) => {
      const val = (btn as HTMLElement).dataset.statusClass;
      if (val === 'all') {
        btn.classList.toggle('active', sel.size === 0);
      } else {
        btn.classList.toggle('active', sel.has(Number(val)));
      }
    });
  }

  private toggleArrayItem<T>(arr: T[], item: T): void {
    const idx = arr.indexOf(item);
    if (idx === -1) {
      arr.push(item);
    } else {
      arr.splice(idx, 1);
    }
  }

  private syncTagFilterState(): void {
    const validTagIds = new Set(this.tagStore.getTags().map((t) => t.id));
    this.filter.selectedTagIds = (this.filter.selectedTagIds || []).filter((id) =>
      validTagIds.has(id)
    );
    this.filter.tagFilterKeys = this.tagStore.getKeysForTagIds(this.filter.selectedTagIds);
    this.filter.taggedRefererKeys = this.tagStore.getAllTaggedKeys();
  }

  private refreshTagStateAndUI(): void {
    this.syncTagFilterState();
    this.renderTagFilterBar();
    this.renderTagsModal();
    this.triggerQuery();
  }

  private renderTagFilterBar(): void {
    const tags = this.tagStore.getTags();
    const countPill = document.getElementById('tags-count-pill');
    if (countPill) {
      countPill.textContent = String(tags.length);
    }

    const bar = document.getElementById('referer-tag-filter-bar');
    if (!bar) return;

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
          return `<button type="button" class="tag-filter-pill ${
            isActive ? 'active' : ''
          }" data-filter-tag-id="${escapeHtml(tag.id)}" style="--tag-color: ${escapeHtml(
            tag.color
          )}" title="Click to filter entire dashboard to referers in tag &quot;${escapeHtml(
            tag.name
          )}&quot; (${tag.items.length} referer${tag.items.length === 1 ? '' : 's'})">
            <span class="tag-dot"></span>
            <span>${escapeHtml(tag.name)}</span>
            <span class="tag-pill-count">(${tag.items.length})</span>
          </button>`;
        })
        .join('')}
    `;

    bar.querySelectorAll('.tag-filter-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tagId = (btn as HTMLElement).dataset.filterTagId;
        if (!tagId) return;
        if (!this.filter.selectedTagIds) {
          this.filter.selectedTagIds = [];
        }
        this.toggleArrayItem(this.filter.selectedTagIds, tagId);
        this.refreshTagStateAndUI();
      });
    });
  }

  private openTagsModal(): void {
    const modal = document.getElementById('tags-modal-backdrop');
    if (modal) {
      modal.classList.remove('hidden');
      this.newTagSelectedColor = this.tagStore.getNextSuggestedColor();
      this.renderTagsModal();
    }
  }

  private closeTagsModal(): void {
    const modal = document.getElementById('tags-modal-backdrop');
    if (modal) {
      modal.classList.add('hidden');
    }
  }

  private renderTagsModal(): void {
    const modal = document.getElementById('tags-modal-backdrop');
    if (!modal || modal.classList.contains('hidden')) return;

    const tags = this.tagStore.getTags();
    if (this.modalActiveTagId && !tags.some((t) => t.id === this.modalActiveTagId)) {
      this.modalActiveTagId = null;
    }

    // 1. Render New Tag Color Swatches
    const swatchContainer = document.getElementById('new-tag-color-swatches');
    if (swatchContainer) {
      swatchContainer.innerHTML = TAG_COLOR_PALETTE.map(
        (color) =>
          `<button type="button" class="color-swatch-btn ${
            this.newTagSelectedColor.toLowerCase() === color.toLowerCase() ? 'active' : ''
          }" data-new-swatch="${escapeHtml(color)}" style="background: ${escapeHtml(
            color
          )}" title="Color ${escapeHtml(color)}"></button>`
      ).join('');

      swatchContainer.querySelectorAll('.color-swatch-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const color = (btn as HTMLElement).dataset.newSwatch;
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
      const allTabHtml = `<button type="button" class="modal-tag-tab ${
        this.modalActiveTagId === null ? 'active' : ''
      }" data-modal-tab-id="__all__">All Tags (${totalItems})</button>`;

      const tagTabsHtml = tags
        .map(
          (t) =>
            `<button type="button" class="modal-tag-tab ${
              this.modalActiveTagId === t.id ? 'active' : ''
            }" data-modal-tab-id="${escapeHtml(t.id)}" style="--tag-color: ${escapeHtml(t.color)}">
              <span class="tag-dot"></span>
              <span>${escapeHtml(t.name)}</span>
              <span class="tag-pill-count">(${t.items.length})</span>
            </button>`
        )
        .join('');

      tabsContainer.innerHTML = allTabHtml + tagTabsHtml;

      tabsContainer.querySelectorAll('.modal-tag-tab').forEach((btn) => {
        btn.addEventListener('click', () => {
          const tabId = (btn as HTMLElement).dataset.modalTabId;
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
      } else {
        selectedBar.classList.remove('hidden');
        const isFilteredByTag = (this.filter.selectedTagIds || []).includes(activeTag.id);

        selectedBar.innerHTML = `
          <div class="modal-selected-tag-left">
            <span class="filter-label">Tag Settings:</span>
            <input type="text" id="input-rename-tag" class="facet-search" style="width: 170px;" value="${escapeHtml(
              activeTag.name
            )}" maxlength="36" />
            <button type="button" id="btn-save-tag-name" class="pill-btn">Rename</button>
            <div class="color-swatch-group" id="edit-tag-color-swatches">
              ${TAG_COLOR_PALETTE.map(
                (color) =>
                  `<button type="button" class="color-swatch-btn ${
                    activeTag.color.toLowerCase() === color.toLowerCase() ? 'active' : ''
                  }" data-edit-swatch="${escapeHtml(color)}" style="background: ${escapeHtml(
                    color
                  )}" title="Set color ${escapeHtml(color)}"></button>`
              ).join('')}
            </div>
          </div>
          <div class="modal-selected-tag-right">
            <input type="text" id="input-manual-add-referer" class="facet-search" style="width: 210px;" placeholder="Add domain (e.g. conservation.ca.gov)..." />
            <button type="button" id="btn-manual-add-referer" class="pill-btn active">+ Add Referer</button>
            <button type="button" id="btn-modal-filter-by-tag" class="pill-btn ${
              isFilteredByTag ? 'active' : ''
            }">
              ${isFilteredByTag ? '✓ Filtering Dashboard' : 'Filter Dashboard by Tag'}
            </button>
            <button type="button" id="btn-delete-tag" class="btn-danger-sm">Delete Tag</button>
          </div>
        `;

        document.getElementById('btn-save-tag-name')?.addEventListener('click', () => {
          const inp = document.getElementById('input-rename-tag') as HTMLInputElement | null;
          const newName = inp?.value.trim() || '';
          if (newName) {
            this.tagStore.updateTag(activeTag.id, { name: newName });
            this.refreshTagStateAndUI();
          }
        });

        selectedBar.querySelectorAll('[data-edit-swatch]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const color = (btn as HTMLElement).dataset.editSwatch;
            if (color) {
              this.tagStore.updateTag(activeTag.id, { color });
              this.refreshTagStateAndUI();
            }
          });
        });

        const handleManualAddReferer = () => {
          const inp = document.getElementById('input-manual-add-referer') as HTMLInputElement | null;
          const key = inp?.value.trim() || '';
          if (key) {
            this.tagStore.addRefererToTag(activeTag.id, key, this.filter.refererDepth);
            if (inp) inp.value = '';
            this.refreshTagStateAndUI();
          }
        };

        document
          .getElementById('btn-manual-add-referer')
          ?.addEventListener('click', handleManualAddReferer);
        document.getElementById('input-manual-add-referer')?.addEventListener('keydown', (ev) => {
          if ((ev as KeyboardEvent).key === 'Enter') {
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
    if (!tbody) return;

    if (tags.length === 0) {
      tbody.innerHTML = `<tr><td colspan="9" class="empty-cell">No tags created yet. Create a tag above, or click any referer in the Referers table to tag it with one click.</td></tr>`;
      return;
    }

    const exportRows = buildTagExportRows({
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
      .map(
        (r) => `
        <tr>
          <td>
            <span class="ref-tag-badge direct" style="--tag-color: ${escapeHtml(r.tagColor)}">
              <span class="tag-dot"></span>${escapeHtml(r.tagName)}
            </span>
          </td>
          <td class="mono-sm">${escapeHtml(r.refererKey)}</td>
          <td>
            <span class="match-type-badge ${r.isDirect ? 'direct' : 'inherited'}">
              ${escapeHtml(r.matchType)}
            </span>
          </td>
          <td class="mono-sm">${escapeHtml(r.depthLabel)}</td>
          <td class="col-num">${r.count.toLocaleString()}</td>
          <td class="col-pct">${r.percent.toFixed(2)}%</td>
          <td class="col-bytes">${formatBytesCompact(r.bytes)}</td>
          <td class="col-num">${r.avgTimeMs.toFixed(1)} ms</td>
          <td class="col-num nowrap">
            <button type="button" class="pill-btn modal-filter-ref-btn" data-ref-key="${escapeHtml(
              r.refererKey
            )}" title="Filter dashboard to this referer">Filter</button>
            ${
              r.isDirect
                ? `<button type="button" class="btn-danger-sm modal-remove-ref-btn" data-tag-id="${escapeHtml(
                    r.tagId
                  )}" data-ref-key="${escapeHtml(
                    r.refererKey
                  )}" title="Remove referer from tag">&times;</button>`
                : `<button type="button" class="pill-btn modal-pin-ref-btn" data-tag-id="${escapeHtml(
                    r.tagId
                  )}" data-ref-key="${escapeHtml(
                    r.refererKey
                  )}" title="Directly pin this subdomain to ${escapeHtml(r.tagName)}">+ Pin</button>`
            }
          </td>
        </tr>
      `
      )
      .join('');

    tbody.querySelectorAll('.modal-filter-ref-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const refKey = (btn as HTMLElement).dataset.refKey;
        if (!refKey) return;
        if (!this.filter.selectedRefererKeys.includes(refKey)) {
          this.filter.selectedRefererKeys.push(refKey);
        }
        this.closeTagsModal();
        this.triggerQuery();
      });
    });

    tbody.querySelectorAll('.modal-remove-ref-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const el = btn as HTMLElement;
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
        const el = btn as HTMLElement;
        const tagId = el.dataset.tagId;
        const refKey = el.dataset.refKey;
        if (tagId && refKey) {
          this.tagStore.addRefererToTag(tagId, refKey, this.filter.refererDepth);
          this.refreshTagStateAndUI();
        }
      });
    });
  }

  private downloadTagsCsv(filterTagId: string | null): void {
    const tags = this.tagStore.getTags();
    const rows = buildTagExportRows({
      tags,
      filterTagId,
      refererMetricsByKey: this.lastQueryResult?.refererMetricsByKey,
      activeRefererRows: this.lastQueryResult?.refererRows,
      activeDepth: this.filter.refererDepth,
      includeSubdomainMatches: this.modalIncludeSubdomains,
    });

    const csvContent = buildTagsCsv(rows);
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

  private triggerQuery(): void {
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

  private renderQueryResult(res: QueryResultPayload): void {
    // Update KPI cards
    const setKpi = (id: string, text: string) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };

    setKpi('kpi-requests', res.totalRequests.toLocaleString());
    setKpi('kpi-bytes', formatBytesCompact(res.totalBytes));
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
    const shortTz = getTimeZoneShortName(
      effectiveTz,
      this.hours[this.filter.startHourIdx] || this.hours[0]
    );
    this.charts.renderTimeSeries(res.timeSeries, res.timeGranularity, this.timeSeriesMetric);
    this.charts.renderHistograms(
      res.hourOfDayHistogram,
      res.dayOfWeekHistogram,
      res.statusBreakdown,
      this.filter.selectedStatuses,
      shortTz
    );

    // Render facet tables
    this.tables.renderUriTable(res.uriRows, this.filter.uriMode);
    this.tables.renderUaTable(res.uaRows, this.filter.uaMode);
    this.tables.renderRefererTable(res.refererRows, this.tagStore.getTags());
    this.renderTagFilterBar();
    this.renderTagsModal();
  }

  private renderActiveFilterChips(): void {
    const container = document.getElementById('active-filter-chips');
    if (!container) return;

    const chips: Array<{ label: string; onRemove: () => void }> = [];

    if (
      this.hours.length > 0 &&
      (this.filter.startHourIdx > 0 || this.filter.endHourIdx < this.hours.length - 1)
    ) {
      const tz = this.getEffectiveTimeZone();
      const shortTz = getTimeZoneShortName(tz, this.hours[this.filter.startHourIdx]);
      const startDisp = utcIsoToDateTimeLocalInput(
        this.hours[this.filter.startHourIdx] || this.hours[0],
        tz
      ).replace('T', ' ');
      const endDisp = utcIsoToDateTimeLocalInput(
        this.hours[this.filter.endHourIdx] || this.hours[this.hours.length - 1],
        tz
      ).replace('T', ' ');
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
          const toggle = document.getElementById('toggle-exclude-health') as HTMLInputElement | null;
          if (toggle) toggle.checked = false;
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
      .map(
        (c, i) => `
        <span class="filter-chip" data-chip-idx="${i}">
          ${escapeHtml(c.label)}
          <button type="button" class="chip-close" title="Remove filter">×</button>
        </span>
      `
      )
      .join('');

    container.querySelectorAll('.filter-chip').forEach((el) => {
      const idx = Number((el as HTMLElement).dataset.chipIdx);
      el.querySelector('.chip-close')?.addEventListener('click', () => {
        chips[idx]?.onRemove();
      });
    });
  }

  private async loadRawLogs(): Promise<void> {
    const tbody = document.getElementById('raw-logs-tbody');
    const metaEl = document.getElementById('raw-logs-meta');
    const rawSearchEl = document.getElementById('input-raw-search') as HTMLInputElement | null;
    if (rawSearchEl) {
      this.rawSearch = rawSearchEl.value;
    }
    if (!tbody || !metaEl) return;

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
      const data = (await res.json()) as RawLogsApiResponse;
      this.renderRawLogsTable(data);
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="9" class="empty-cell">Raw log streaming endpoint (<code>/api/raw-logs</code>) is unavailable in static-only mode (${escapeHtml(
        String(err)
      )}). Run <code>npm start</code> to enable on-demand raw log inspection.</td></tr>`;
    }
  }

  private renderRawLogsTable(data: RawLogsApiResponse): void {
    this.lastRawLogsData = data;
    const tbody = document.getElementById('raw-logs-tbody')!;
    const metaEl = document.getElementById('raw-logs-meta')!;
    const prevBtn = document.getElementById('btn-raw-prev') as HTMLButtonElement | null;
    const nextBtn = document.getElementById('btn-raw-next') as HTMLButtonElement | null;

    if (prevBtn) prevBtn.disabled = this.rawOffset === 0;
    if (nextBtn) nextBtn.disabled = !data.hasMore;

    const startRow = data.records.length > 0 ? this.rawOffset + 1 : 0;
    const endRow = this.rawOffset + data.records.length;
    metaEl.textContent = `Showing rows ${startRow}–${endRow} • Scanned ${data.scannedLines.toLocaleString()} lines across ${data.scannedFiles} daily file(s) in ${data.elapsedMs} ms`;

    if (data.records.length === 0) {
      tbody.innerHTML = `<tr><td colspan="9" class="empty-cell">No matching raw log lines found in selected filter window.</td></tr>`;
      return;
    }

    const effectiveTz = this.getEffectiveTimeZone();
    tbody.innerHTML = data.records
      .map((r: RawLogRecord) => {
        const cls = Math.floor(r.status / 100);
        const statusClass =
          cls === 2
            ? 'status-2xx'
            : cls === 3
            ? 'status-3xx'
            : cls === 4
            ? 'status-4xx'
            : 'status-5xx';
        const queryFormatted = r.uriQuery ? `?${r.uriQuery}` : '';
        const formattedTimestamp = formatUtcTimestampForDisplay(r.date, r.time, effectiveTz);
        return `
          <tr class="raw-log-row">
            <td class="mono-sm nowrap" title="UTC: ${escapeHtml(r.date)} ${escapeHtml(r.time)}">${escapeHtml(
          formattedTimestamp
        )}</td>
            <td><span class="status-badge ${statusClass}">${r.status}</span></td>
            <td class="mono-sm">${escapeHtml(r.method)}</td>
            <td class="raw-uri-cell" title="${escapeHtml(r.uriStem + queryFormatted)}">
              <div class="raw-service-tag">${escapeHtml(r.serviceLabel)}</div>
              <div class="mono-sm raw-stem-text">${escapeHtml(r.uriStem)}</div>
              ${
                r.uriQuery
                  ? `<div class="mono-sm raw-query-text">${escapeHtml(queryFormatted)}</div>`
                  : ''
              }
            </td>
            <td class="raw-ref-cell mono-sm" title="${escapeHtml(r.referer)}">${escapeHtml(
          r.referer
        )}</td>
            <td class="raw-ua-cell" title="${escapeHtml(r.userAgent)}">
              <span class="ua-cat-pill ua-cat-${r.uaCategory}">${escapeHtml(
          UA_CATEGORY_LABELS[r.uaCategory]
        )}</span>
              <div class="mono-sm raw-ua-text">${escapeHtml(r.userAgent)}</div>
            </td>
            <td class="mono-sm nowrap">${escapeHtml(r.cIp)}</td>
            <td class="col-num nowrap">${formatBytesCompact(r.scBytes)}</td>
            <td class="col-num nowrap">${r.timeTaken.toLocaleString()} ms</td>
          </tr>
        `;
      })
      .join('');
  }

  private setLoadingStatus(text: string, isError: boolean = false): void {
    const el = document.getElementById('status-indicator');
    if (el) {
      el.textContent = text;
      el.classList.toggle('error', isError);
    }
  }
}

window.addEventListener('DOMContentLoaded', () => {
  new LogViewerApp();
});
