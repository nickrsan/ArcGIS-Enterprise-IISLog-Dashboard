import type {
  FacetRow,
  RefererTag,
  RewriteRuleGroup,
  RuleDecision,
  UACategory,
} from '../types';
import { formatBytesCompact } from './charts';
import { getMatchingTagsForReferer, normalizeRefererKey } from './tags';

export interface RuleTableRenderOptions {
  ruleBuilderMode?: boolean;
  activeRuleGroup?: RewriteRuleGroup | null;
}

export interface FacetTablesCallbacks {
  onToggleServiceId: (serviceId: number) => void;
  onToggleUriId: (uriId: number) => void;
  onToggleUaCategory: (category: UACategory) => void;
  onToggleUaId: (uaId: number) => void;
  onToggleRefererKey: (refererKey: string) => void;
  onToggleRefererTag?: (tagId: string, refererKey: string) => void;
  onCreateAndAssignRefererTag?: (tagName: string, refererKey: string) => void;
  onOpenTagsModal?: () => void;
  onRuleToggleService?: (serviceId: number, label: string, decision: RuleDecision) => void;
  onRuleToggleUri?: (uriId: number, stem: string, decision: RuleDecision) => void;
  onRuleToggleUaCategory?: (category: UACategory, label: string, decision: RuleDecision) => void;
  onRuleToggleUaRaw?: (uaId: number, label: string, sublabel: string | undefined, decision: RuleDecision) => void;
  onRuleToggleReferer?: (refererKey: string, decision: RuleDecision) => void;
}

export class FacetTablesRenderer {
  private uriTableBody: HTMLElement;
  private uaTableBody: HTMLElement;
  private refererTableBody: HTMLElement;
  private callbacks: FacetTablesCallbacks;
  private expandedUaCategories = new Set<string>(['bot_script', 'gis']);
  private ruleBuilderMode: boolean = false;
  private activeRuleGroup: RewriteRuleGroup | null = null;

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

  public setRuleBuilderState(
    ruleBuilderMode: boolean,
    activeRuleGroup: RewriteRuleGroup | null
  ): void {
    this.ruleBuilderMode = ruleBuilderMode;
    this.activeRuleGroup = activeRuleGroup;
  }

  private renderRuleActionButtonsHtml(
    decision: RuleDecision | null,
    dataAttrs: string,
    targetTitle: string
  ): string {
    const allowActive = decision === 'allow' ? 'active' : '';
    const blockActive = decision === 'block' ? 'active' : '';
    return `<span class="rule-row-actions">
      <button type="button" class="rule-action-btn allow-btn ${allowActive}" data-rule-decision="allow" ${dataAttrs} title="Allow ${escapeHtml(
        targetTitle
      )} in active IIS Rewrite Rule Group">✓ Allow</button>
      <button type="button" class="rule-action-btn block-btn ${blockActive}" data-rule-decision="block" ${dataAttrs} title="Block (403) ${escapeHtml(
        targetTitle
      )} in active IIS Rewrite Rule Group">✕ Block</button>
    </span>`;
  }

  public renderUriTable(
    rows: FacetRow[],
    mode: 'service' | 'raw',
    ruleOptions?: RuleTableRenderOptions
  ): void {
    if (!rows || rows.length === 0) {
      this.uriTableBody.innerHTML = `<tr><td colspan="4" class="empty-cell">No matching ${
        mode === 'service' ? 'services' : 'URIs'
      }</td></tr>`;
      return;
    }

    const isRuleMode =
      ruleOptions?.ruleBuilderMode !== undefined
        ? ruleOptions.ruleBuilderMode
        : this.ruleBuilderMode;
    const activeGroup =
      ruleOptions?.activeRuleGroup !== undefined
        ? ruleOptions.activeRuleGroup
        : this.activeRuleGroup;

    const serviceDecisionMap = new Map<number, RuleDecision>();
    const serviceDecisionByLabel = new Map<string, RuleDecision>();
    const uriDecisionMap = new Map<number, RuleDecision>();
    const uriDecisionByStem = new Map<string, RuleDecision>();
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
      if (r.count > maxCount) maxCount = r.count;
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
        const ruleRowClass =
          decision === 'allow'
            ? 'rule-row-allowed'
            : decision === 'block'
              ? 'rule-row-blocked'
              : '';
        const badgeHtml = row.sublabel
          ? `<span class="row-subbadge">${escapeHtml(row.sublabel)}</span>`
          : '';
        const ruleBtnsHtml = isRuleMode
          ? this.renderRuleActionButtonsHtml(
              decision,
              `data-uri-key="${numKey}" data-uri-label="${escapeHtml(row.label)}"`,
              row.label
            )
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
            <td class="col-bytes">${formatBytesCompact(row.bytes)}</td>
          </tr>
        `;
      })
      .join('');

    this.uriTableBody.querySelectorAll('.rule-action-btn').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const el = btn as HTMLElement;
        const decision = el.dataset.ruleDecision as RuleDecision | undefined;
        const id = Number(el.dataset.uriKey);
        const label = el.dataset.uriLabel || '';
        if (!decision || isNaN(id)) return;
        if (mode === 'service') {
          this.callbacks.onRuleToggleService?.(id, label, decision);
        } else {
          this.callbacks.onRuleToggleUri?.(id, label, decision);
        }
      });
    });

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

  public renderUaTable(
    rows: FacetRow[],
    mode: 'category' | 'raw',
    ruleOptions?: RuleTableRenderOptions
  ): void {
    if (!rows || rows.length === 0) {
      this.uaTableBody.innerHTML = `<tr><td colspan="4" class="empty-cell">No matching User-Agents</td></tr>`;
      return;
    }

    const isRuleMode =
      ruleOptions?.ruleBuilderMode !== undefined
        ? ruleOptions.ruleBuilderMode
        : this.ruleBuilderMode;
    const activeGroup =
      ruleOptions?.activeRuleGroup !== undefined
        ? ruleOptions.activeRuleGroup
        : this.activeRuleGroup;

    const uaDecisionByKey = new Map<string, RuleDecision>();
    const uaDecisionByString = new Map<string, RuleDecision>();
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
      if (r.count > maxCount) maxCount = r.count;
    }

    if (mode === 'category') {
      const htmlParts: string[] = [];
      for (const catRow of rows) {
        const catKey = String(catRow.key);
        const isExpanded = this.expandedUaCategories.has(catKey);
        const barW = Math.max(1, Math.round((catRow.count / maxCount) * 100));
        const catBadgeClass = `ua-cat-${catKey}`;
        const catDecision = isRuleMode ? uaDecisionByKey.get(`cat:${catKey}`) ?? null : null;
        const catRuleRowClass =
          catDecision === 'allow'
            ? 'rule-row-allowed'
            : catDecision === 'block'
              ? 'rule-row-blocked'
              : '';
        const catRuleBtns = isRuleMode
          ? this.renderRuleActionButtonsHtml(
              catDecision,
              `data-rule-ua-kind="category" data-rule-ua-cat="${escapeHtml(
                catKey
              )}" data-rule-ua-label="${escapeHtml(catRow.label)}"`,
              catRow.label
            )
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
            const normChildLabel = (child.label || '').trim().toLowerCase();
            const childDecision = isRuleMode
              ? uaDecisionByKey.get(`ua:${child.key}`) ??
                uaDecisionByString.get(normChildLabel) ??
                null
              : null;
            const childRuleRowClass =
              childDecision === 'allow'
                ? 'rule-row-allowed'
                : childDecision === 'block'
                  ? 'rule-row-blocked'
                  : '';
            const childRuleBtns = isRuleMode
              ? this.renderRuleActionButtonsHtml(
                  childDecision,
                  `data-rule-ua-kind="raw" data-rule-ua-id="${child.key}" data-rule-ua-label="${escapeHtml(
                    child.label
                  )}" data-rule-ua-sublabel="${escapeHtml(child.sublabel || '')}"`,
                  child.label
                )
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
          this.renderUaTable(rows, mode, ruleOptions);
        });
      });

      this.attachUaRuleActionListeners();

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
          const normRowLabel = (row.label || '').trim().toLowerCase();
          const rawDecision = isRuleMode
            ? uaDecisionByKey.get(`ua:${row.key}`) ??
              uaDecisionByString.get(normRowLabel) ??
              null
            : null;
          const rawRuleRowClass =
            rawDecision === 'allow'
              ? 'rule-row-allowed'
              : rawDecision === 'block'
                ? 'rule-row-blocked'
                : '';
          const rawRuleBtns = isRuleMode
            ? this.renderRuleActionButtonsHtml(
                rawDecision,
                `data-rule-ua-kind="raw" data-rule-ua-id="${row.key}" data-rule-ua-label="${escapeHtml(
                  row.label
                )}" data-rule-ua-sublabel="${escapeHtml(row.sublabel || '')}"`,
                row.label
              )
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
              <td class="col-bytes">${formatBytesCompact(row.bytes)}</td>
            </tr>
          `;
        })
        .join('');

      this.attachUaRuleActionListeners();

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

  private attachUaRuleActionListeners(): void {
    this.uaTableBody.querySelectorAll('.rule-action-btn').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const el = btn as HTMLElement;
        const decision = el.dataset.ruleDecision as RuleDecision | undefined;
        const kind = el.dataset.ruleUaKind;
        if (!decision) return;
        if (kind === 'category') {
          const cat = el.dataset.ruleUaCat as UACategory | undefined;
          const label = el.dataset.ruleUaLabel || '';
          if (cat) {
            this.callbacks.onRuleToggleUaCategory?.(cat, label, decision);
          }
        } else {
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

  public renderRefererTable(
    rows: FacetRow[],
    tags: readonly RefererTag[] = [],
    ruleOptions?: RuleTableRenderOptions
  ): void {
    if (!rows || rows.length === 0) {
      this.refererTableBody.innerHTML = `<tr><td colspan="4" class="empty-cell">No matching Referers</td></tr>`;
      return;
    }

    const isRuleMode =
      ruleOptions?.ruleBuilderMode !== undefined
        ? ruleOptions.ruleBuilderMode
        : this.ruleBuilderMode;
    const activeGroup =
      ruleOptions?.activeRuleGroup !== undefined
        ? ruleOptions.activeRuleGroup
        : this.activeRuleGroup;

    const refererDecisionByNormKey = new Map<string, RuleDecision>();
    if (isRuleMode && activeGroup) {
      for (const r of activeGroup.referers) {
        refererDecisionByNormKey.set(normalizeRefererKey(r.key), r.decision);
      }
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

      const refDecision = isRuleMode
        ? refererDecisionByNormKey.get(normalizeRefererKey(keyStr)) ?? null
        : null;
      const refRuleRowClass =
        refDecision === 'allow'
          ? 'rule-row-allowed'
          : refDecision === 'block'
            ? 'rule-row-blocked'
            : '';
      const refRuleBtns = isRuleMode
        ? this.renderRuleActionButtonsHtml(
            refDecision,
            `data-rule-ref-key="${escapeHtml(keyStr)}"`,
            keyStr
          )
        : '';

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
          <td class="col-bytes">${formatBytesCompact(row.bytes)}</td>
        </tr>
      `);

      // When a referer row is selected (filtered) AND we are NOT in Rule Builder Mode,
      // render the quick one-click tag bar directly beneath it.
      // In Rule Builder Mode, suppress this inline tagging bar to avoid UI clutter.
      if (row.isSelected && !isRuleMode) {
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

    this.refererTableBody.querySelectorAll('.rule-action-btn').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const el = btn as HTMLElement;
        const decision = el.dataset.ruleDecision as RuleDecision | undefined;
        const refKey = el.dataset.ruleRefKey;
        if (decision && refKey !== undefined) {
          this.callbacks.onRuleToggleReferer?.(refKey, decision);
        }
      });
    });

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
