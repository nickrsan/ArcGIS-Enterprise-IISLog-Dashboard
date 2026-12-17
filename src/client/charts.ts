import type { StatusBreakdownItem, TimeSeriesPoint } from '../types';

export interface TimeRangeSelectionCallback {
  (startHourIdx: number, endHourIdx: number): void;
}

export class DashboardCharts {
  private timeSeriesContainer: HTMLElement;
  private hodContainer: HTMLElement;
  private dowContainer: HTMLElement;
  private statusContainer: HTMLElement;
  private onTimeRangeSelect: TimeRangeSelectionCallback;
  private onStatusSelect: (statusCodeOrClass: number) => void;

  constructor(options: {
    timeSeriesContainer: HTMLElement;
    hodContainer: HTMLElement;
    dowContainer: HTMLElement;
    statusContainer: HTMLElement;
    onTimeRangeSelect: TimeRangeSelectionCallback;
    onStatusSelect: (statusCodeOrClass: number) => void;
  }) {
    this.timeSeriesContainer = options.timeSeriesContainer;
    this.hodContainer = options.hodContainer;
    this.dowContainer = options.dowContainer;
    this.statusContainer = options.statusContainer;
    this.onTimeRangeSelect = options.onTimeRangeSelect;
    this.onStatusSelect = options.onStatusSelect;
  }

  public renderTimeSeries(
    points: TimeSeriesPoint[],
    granularity: 'hour' | 'day',
    metric: 'count' | 'bytes' | 'avgTimeMs' = 'count'
  ): void {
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

    const values = points.map((p) =>
      metric === 'bytes' ? p.bytes : metric === 'avgTimeMs' ? p.avgTimeMs : p.count
    );
    let maxVal = 0;
    for (let i = 0; i < values.length; i++) {
      if (values[i] > maxVal) maxVal = values[i];
    }
    if (maxVal <= 0) maxVal = 1;

    const n = points.length;
    const getX = (idx: number) =>
      padLeft + (n === 1 ? plotW / 2 : (idx / (n - 1)) * plotW);
    const getY = (val: number) => padTop + plotH - (val / maxVal) * plotH;

    let pathD = '';
    for (let i = 0; i < n; i++) {
      const x = getX(i).toFixed(1);
      const y = getY(values[i]).toFixed(1);
      pathD += (i === 0 ? 'M' : 'L') + `${x},${y} `;
    }

    const areaD =
      pathD +
      `L${getX(n - 1).toFixed(1)},${(padTop + plotH).toFixed(1)} L${getX(0).toFixed(1)},${(padTop + plotH).toFixed(1)} Z`;

    // Horizontal grid lines
    const yTicks = [0, 0.25, 0.5, 0.75, 1];
    const gridSvg = yTicks
      .map((t) => {
        const y = (padTop + plotH * (1 - t)).toFixed(1);
        const val = maxVal * t;
        const label =
          metric === 'bytes'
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
    const xLabelsSvg: string[] = [];
    for (let k = 0; k < xTickCount; k++) {
      const idx = xTickCount === 1 ? 0 : Math.round((k * (n - 1)) / (xTickCount - 1));
      const x = getX(idx).toFixed(1);
      const rawLbl = points[idx].label;
      const shortLbl =
        granularity === 'hour'
          ? `${rawLbl.slice(5, 10)} ${rawLbl.slice(11, 16)}`
          : rawLbl.slice(5, 10);
      xLabelsSvg.push(
        `<text x="${x}" y="${height - 8}" text-anchor="middle" class="chart-axis-text">${shortLbl}</text>`
      );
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

    const svgEl = this.timeSeriesContainer.querySelector('.ts-svg') as SVGSVGElement | null;
    const hitArea = this.timeSeriesContainer.querySelector('#ts-hit-area') as SVGRectElement | null;
    const hoverLine = this.timeSeriesContainer.querySelector('#ts-hover-line') as SVGLineElement | null;
    const hoverDot = this.timeSeriesContainer.querySelector('#ts-hover-dot') as SVGCircleElement | null;
    const brushRect = this.timeSeriesContainer.querySelector('#ts-brush-rect') as SVGRectElement | null;
    const tooltip = this.timeSeriesContainer.querySelector('#ts-tooltip') as HTMLElement | null;

    if (!svgEl || !hitArea || !hoverLine || !hoverDot || !brushRect || !tooltip) return;

    let isDragging = false;
    let dragStartIdx = -1;

    const clientXToIdx = (clientX: number): number => {
      const rect = svgEl.getBoundingClientRect();
      const scaleX = width / rect.width;
      const relX = (clientX - rect.left) * scaleX - padLeft;
      const ratio = Math.max(0, Math.min(1, relX / plotW));
      return Math.round(ratio * (n - 1));
    };

    hitArea.addEventListener('mousemove', (ev: MouseEvent) => {
      const idx = clientXToIdx(ev.clientX);
      const pt = points[idx];
      if (!pt) return;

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

    hitArea.addEventListener('mousedown', (ev: MouseEvent) => {
      isDragging = true;
      dragStartIdx = clientXToIdx(ev.clientX);
    });

    hitArea.addEventListener('mouseup', (ev: MouseEvent) => {
      if (!isDragging) return;
      isDragging = false;
      brushRect.setAttribute('visibility', 'hidden');
      const endIdx = clientXToIdx(ev.clientX);
      if (dragStartIdx !== -1 && Math.abs(endIdx - dragStartIdx) >= 1) {
        const iMin = Math.min(dragStartIdx, endIdx);
        const iMax = Math.max(dragStartIdx, endIdx);
        const startHourIdx = points[iMin].hourIdx;
        const endHourIdx =
          granularity === 'day' ? points[iMax].hourIdx + 23 : points[iMax].hourIdx;
        this.onTimeRangeSelect(startHourIdx, endHourIdx);
      }
      dragStartIdx = -1;
    });
  }

  public renderHistograms(
    hourOfDay: number[],
    dayOfWeek: number[],
    statusBreakdown: StatusBreakdownItem[],
    selectedStatuses: number[],
    timeZoneLabel: string = 'UTC'
  ): void {
    // 1. Hour-of-Day Histogram (00..23 in active display timezone)
    let maxHod = 1;
    for (const v of hourOfDay) {
      if (v > maxHod) maxHod = v;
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
      if (v > maxDow) maxDow = v;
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
        const badgeClass =
          cls === 2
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
        const code = Number((el as HTMLElement).dataset.status);
        if (!isNaN(code)) {
          this.onStatusSelect(code);
        }
      });
    });
  }
}

export function formatNumberCompact(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(2) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'K';
  return Math.round(n).toLocaleString();
}

export function formatBytesCompact(bytes: number): string {
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(2) + ' GB';
  if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + ' MB';
  if (bytes >= 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return Math.round(bytes) + ' B';
}
