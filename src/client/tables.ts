import type { FacetRow, RefererTag, UACategory } from '../types';
import { formatBytesCompact } from './charts';
import { getMatchingTagsForReferer } from './tags';

export interface FacetTablesCallbacks {
  onToggleServiceId: (serviceId: number) => void;
  onToggleUriId: (uriId: number) => void;
  onToggleUaCategory: (category: UACategory) => void;
  onToggleUaId: (uaId: number) => void;
  onToggleRefererKey: (refererKey: string) => void;
  onToggleRefererTag?: (tagId: string, refererKey: string) => void;
  onCreateAndAssignRefererTag?: (tagName: string, refererKey: string) => void;
  onOpenTagsModal?: () => void;
}

export class FacetTablesRenderer {
  private uriTableBody: HTMLElement;
  private uaTableBody: HTMLElement;
  private refererTableBody: HTMLElement;
  private callbacks: FacetTablesCallbacks;
  private expandedUaCategories = new Set<string>(['bot_script', 'gis']);

  constructor(options: {
    uriTableBody: HTMLElement;
    uaTableBody: HTMLElement;
    refererTableBody: HTMLElement;
    callbacks: FacetTablesCallbacks;
  }) {
    this.uriTableBody = options.uriTableBody;
    this.uaTableBody = options.uaTableBody;
    this.refererTableBody = options.refererTableBody;
    this.callbacks = options.callbacks;
  }

  public renderUriTable(rows: FacetRow[], mode: 'service' | 'raw'): void {
    if (!rows || rows.length === 0) {
      this.uriTableBody.innerHTML = `<tr><td colspan="4" class="empty-cell">No matching ${
        mode === 'service' ? 'services' : 'URIs'
      }</td></tr>`;
      return;
    }

    let maxCount = 1;
    for (const r of rows) {
      if (r.count > maxCount) maxCount = r.count;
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
            <td class="col-bytes">${formatBytesCompact(row.bytes)}</td>
          </tr>
        `;
      })
      .join('');

    this.uriTableBody.querySelectorAll('.facet-row').forEach((tr) => {
      tr.addEventListener('click', () => {
        const id = Number((tr as HTMLElement).dataset.key);
        if (!isNaN(id)) {
          if (mode === 'service') {
            this.callbacks.onToggleServiceId(id);
          } else {
            this.callbacks.onToggleUriId(id);
          }
        }
      });
    });
  }

  public renderUaTable(rows: FacetRow[], mode: 'category' | 'raw'): void {
    if (!rows || rows.length === 0) {
      this.uaTableBody.innerHTML = `<tr><td colspan="4" class="empty-cell">No matching User-Agents</td></tr>`;
      return;
    }

    let maxCount = 1;
    for (const r of rows) {
      if (r.count > maxCount) maxCount = r.count;
    }

    if (mode === 'category') {
      const htmlParts: string[] = [];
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
            <td class="col-bytes">${formatBytesCompact(catRow.bytes)}</td>
          </tr>
        `);

        if (isExpanded && catRow.children && catRow.children.length > 0) {
          let maxChild = 1;
          for (const ch of catRow.children) {
            if (ch.count > maxChild) maxChild = ch.count;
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
                <td class="col-bytes">${formatBytesCompact(child.bytes)}</td>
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
          const catKey = (btn as HTMLElement).dataset.expandCat;
          if (!catKey) return;
          if (this.expandedUaCategories.has(catKey)) {
            this.expandedUaCategories.delete(catKey);
          } else {
            this.expandedUaCategories.add(catKey);
          }
          this.renderUaTable(rows, mode);
        });
      });

      // Attach category filter click listeners
      this.uaTableBody.querySelectorAll('.ua-category-row').forEach((tr) => {
        tr.addEventListener('click', () => {
          const catKey = (tr as HTMLElement).dataset.cat as UACategory | undefined;
          if (catKey) {
            this.callbacks.onToggleUaCategory(catKey);
          }
        });
      });

      // Attach child raw UA filter click listeners
      this.uaTableBody.querySelectorAll('.ua-child-row').forEach((tr) => {
        tr.addEventListener('click', () => {
          const uaId = Number((tr as HTMLElement).dataset.uaId);
          if (!isNaN(uaId)) {
            this.callbacks.onToggleUaId(uaId);
          }
        });
      });
    } else {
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
              <td class="col-bytes">${formatBytesCompact(row.bytes)}</td>
            </tr>
          `;
        })
        .join('');

      this.uaTableBody.querySelectorAll('.facet-row').forEach((tr) => {
        tr.addEventListener('click', () => {
          const uaId = Number((tr as HTMLElement).dataset.uaId);
          if (!isNaN(uaId)) {
            this.callbacks.onToggleUaId(uaId);
          }
        });
      });
    }
  }

  public renderRefererTable(rows: FacetRow[], tags: readonly RefererTag[] = []): void {
    if (!rows || rows.length === 0) {
      this.refererTableBody.innerHTML = `<tr><td colspan="4" class="empty-cell">No matching Referers</td></tr>`;
      return;
    }

    let maxCount = 1;
    for (const r of rows) {
      if (r.count > maxCount) maxCount = r.count;
    }

    const htmlParts: string[] = [];

    for (const row of rows) {
      const barW = Math.max(1, Math.round((row.count / maxCount) * 100));
      const keyStr = String(row.key);
      const matches = tags.length > 0 ? getMatchingTagsForReferer(keyStr, tags) : [];

      const badgesHtml =
        matches.length > 0
          ? `<span class="ref-row-tag-badges">${matches
              .map((m) => {
                const tooltip = m.isDirect
                  ? `Tagged: ${m.tagName}`
                  : `Inherited from ${m.matchedViaKey}: ${m.tagName}`;
                const prefix = m.isDirect ? '' : '<span class="inherited-arrow">↳</span>';
                return `<span class="ref-tag-badge ${m.isDirect ? 'direct' : 'inherited'}" style="--tag-color: ${escapeHtml(
                  m.color
                )}" title="${escapeHtml(tooltip)}"><span class="tag-dot"></span>${prefix}${escapeHtml(
                  m.tagName
                )}</span>`;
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
          <td class="col-bytes">${formatBytesCompact(row.bytes)}</td>
        </tr>
      `);

      // When a referer row is selected (filtered), render the quick one-click tag bar directly beneath it
      if (row.isSelected) {
        const matchByTagId = new Map(matches.map((m) => [m.tagId, m]));
        const tagPillsHtml =
          tags.length > 0
            ? tags
                .map((tag) => {
                  const m = matchByTagId.get(tag.id);
                  const isDirect = Boolean(m && m.isDirect);
                  const isInherited = Boolean(m && !m.isDirect);
                  const stateClass = isDirect ? 'assigned' : isInherited ? 'inherited' : 'unassigned';
                  const icon = isDirect ? '✓' : isInherited ? '↳' : '+';
                  const viaText =
                    isInherited && m
                      ? ` <span class="quick-tag-via">via ${escapeHtml(m.matchedViaKey)}</span>`
                      : '';
                  const titleText = isDirect
                    ? `Click to remove "${tag.name}" from ${keyStr}`
                    : isInherited && m
                    ? `Inherited via ${m.matchedViaKey}. Click to assign "${tag.name}" directly to ${keyStr}`
                    : `Click to add "${tag.name}" to ${keyStr}`;

                  return `<button type="button" class="quick-tag-pill ${stateClass}" data-tag-id="${escapeHtml(
                    tag.id
                  )}" data-ref-key="${escapeHtml(keyStr)}" style="--tag-color: ${escapeHtml(
                    tag.color
                  )}" title="${escapeHtml(titleText)}">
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
                  <button type="button" class="quick-new-tag-trigger" data-ref-key="${escapeHtml(
                    keyStr
                  )}" title="Create a new tag and apply it to this referer">+ New Tag</button>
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
        const key = (tr as HTMLElement).dataset.refKey;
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
        const el = btn as HTMLElement;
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
        const wrap = (btn as HTMLElement).parentElement;
        if (!wrap) return;
        const inlineBox = wrap.querySelector('.quick-new-tag-inline') as HTMLElement | null;
        const input = wrap.querySelector('.quick-new-tag-input') as HTMLInputElement | null;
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
        const el = btn as HTMLElement;
        const refKey = el.dataset.refKey;
        const inlineBox = el.closest('.quick-new-tag-inline');
        const input = inlineBox?.querySelector('.quick-new-tag-input') as HTMLInputElement | null;
        const name = input?.value.trim() || '';
        if (name && refKey !== undefined && this.callbacks.onCreateAndAssignRefererTag) {
          this.callbacks.onCreateAndAssignRefererTag(name, refKey);
        }
      });
    });

    this.refererTableBody.querySelectorAll('.quick-new-tag-input').forEach((inp) => {
      inp.addEventListener('keydown', (ev) => {
        const ke = ev as KeyboardEvent;
        ke.stopPropagation();
        if (ke.key === 'Enter') {
          ke.preventDefault();
          const inlineBox = (inp as HTMLElement).closest('.quick-new-tag-inline') as HTMLElement | null;
          const refKey = inlineBox?.dataset.refKey;
          const name = (inp as HTMLInputElement).value.trim();
          if (name && refKey !== undefined && this.callbacks.onCreateAndAssignRefererTag) {
            this.callbacks.onCreateAndAssignRefererTag(name, refKey);
          }
        } else if (ke.key === 'Escape') {
          const inlineBox = (inp as HTMLElement).closest('.quick-new-tag-inline') as HTMLElement | null;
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

export function escapeHtml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
