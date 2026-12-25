import { AUTH_ROLES, GESTION_CACHE_TTL_MS } from '../config.js';
import {
  XLSX_MIME_TYPE,
  buildNotificacionesExportFilename,
  buildNotificacionesJson,
  buildNotificacionesXlsx,
} from '../domain/export.js';
import { escapeHtml } from '../domain/formatters.js';
import { normalizeSearchText } from '../domain/olt.js';
import {
  fetchNotificaciones,
  fetchSystemNotificationTargets,
  updateSystemNotificationTargets,
} from '../services/api.js';
import { loadSession } from '../services/auth.js';
import { store } from '../state/store.js';
import { $, showToast } from './dom.js';
import { renderIcon } from './icons.js';

const PAGE_SIZE = 25;
const EXPORT_LIMIT = 1000;
const DEFAULT_SEARCH_DEBOUNCE_MS = 250;

const CATEGORIA_META = Object.freeze({
  operaciones: { label: 'Operaciones', cls: 'operaciones' },
  derivacion: { label: 'Derivaciones', cls: 'derivacion' },
  sae: { label: 'SAE', cls: 'sae' },
  adminolt: { label: 'AdminOLT', cls: 'adminolt' },
  smartolt: { label: 'SmartOLT', cls: 'smartolt' },
  registro: { label: 'Registros', cls: 'registro' },
});

const DESTINO_META = Object.freeze({
  noc: 'NOC',
  tecnico: 'Operaciones',
});

const TARGET_SOURCE_LABEL = Object.freeze({
  adminolt: 'AdminOLT',
  smartolt: 'SmartOLT',
});

const TARGET_KIND_LABEL = Object.freeze({
  hub: 'HUB',
  olt: 'OLT',
  sectorial: 'Sectorial',
});

const TARGET_GROUPS = Object.freeze([
  { kind: 'hub', title: 'HUBs' },
  { kind: 'olt', title: 'OLTs' },
  { kind: 'sectorial', title: 'Sectoriales' },
]);

function createEmptyTargetsSummary() {
  return {
    total: 0,
    enabledCount: 0,
    mutedCount: 0,
    bySource: {
      adminolt: { total: 0, enabledCount: 0, mutedCount: 0 },
      smartolt: { total: 0, enabledCount: 0, mutedCount: 0 },
    },
  };
}

const boundElements = new WeakMap();
const boundDocs = new WeakSet();

let itemsList = [];
let totalCount = 0;
let currentPage = 1;
let totalPages = 1;
let hasMore = false;
let hasLoaded = false;
let lastLoadedAt = 0;
let lastLoadedApiBase = '';
let categoriaFilter = '';
let destinoFilter = '';
let monthFilter = '';
let dateFilter = '';
let isLoading = false;
let isExporting = false;
let loadError = '';
let selectedNotifId = 0;
let requestEpoch = 0;
let searchDebounceTimer = null;
let activeDebounceMs = DEFAULT_SEARCH_DEBOUNCE_MS;

let getRoleHandler = null;
let onOpenRemitidoHandler = null;
let onUnauthorizedHandler = null;
let onNotificationTargetsChangedHandler = null;
let fetchNotificacionesFn = fetchNotificaciones;
let fetchNotificationTargetsFn = fetchSystemNotificationTargets;
let updateNotificationTargetsFn = updateSystemNotificationTargets;
let downloadFn = triggerJsonDownload;

let activeSubTab = 'historial';
let targetsList = [];
let targetsSummary = createEmptyTargetsSummary();
let targetSourceFilter = '';
let targetKindFilter = '';
let targetStateFilter = '';
let isLoadingTargets = false;
let isSavingTargets = false;
let targetsError = '';
let targetsLoaded = false;
let lastTargetsLoadedAt = 0;
let lastTargetsApiBase = '';
let targetsEpoch = 0;

function isNotifCacheFresh(apiBase, ttlMs = GESTION_CACHE_TTL_MS) {
  return (
    hasLoaded &&
    !loadError &&
    lastLoadedApiBase === apiBase &&
    Date.now() - lastLoadedAt < ttlMs
  );
}

function isTargetsCacheFresh(apiBase, ttlMs = GESTION_CACHE_TTL_MS) {
  return (
    targetsLoaded &&
    !targetsError &&
    lastTargetsApiBase === apiBase &&
    Date.now() - lastTargetsLoadedAt < ttlMs
  );
}

export function invalidateNotificacionesGestionCache() {
  lastLoadedAt = 0;
}

function bindOnce(el, type, handler) {
  if (!el) return;
  let types = boundElements.get(el);
  if (!types) {
    types = new Set();
    boundElements.set(el, types);
  }
  if (types.has(type)) return;
  types.add(type);
  el.addEventListener(type, handler);
}

function resolveActorRole(actorRole) {
  if (actorRole !== undefined && actorRole !== null && String(actorRole).trim() !== '') {
    return String(actorRole).trim().toLowerCase();
  }
  if (typeof getRoleHandler === 'function') {
    const fromCallback = String(getRoleHandler() || '').trim().toLowerCase();
    if (fromCallback) return fromCallback;
  }
  return String(loadSession()?.role || '').trim().toLowerCase();
}

function isAdminOrSuperadmin(actorRole) {
  const role = resolveActorRole(actorRole);
  return role === AUTH_ROLES.ADMIN || role === AUTH_ROLES.SUPERADMIN;
}

function isSuperadmin(actorRole) {
  return resolveActorRole(actorRole) === AUTH_ROLES.SUPERADMIN;
}

function getEffectiveSubTab(actorRole) {
  return activeSubTab === 'targets' && isSuperadmin(actorRole) ? 'targets' : 'historial';
}

function isNotificacionesTabActive() {
  const activeBtn = document.querySelector?.('#gTabs [data-g-tab].active');
  return activeBtn?.dataset?.gTab === 'notificaciones';
}

function getCategoriaMeta(categoria) {
  const key = String(categoria || '').trim().toLowerCase();
  return CATEGORIA_META[key] || { label: key || 'General', cls: 'default' };
}

function getDestinoLabel(destino) {
  const key = String(destino || '').trim().toLowerCase();
  return DESTINO_META[key] || (key ? key.toUpperCase() : '—');
}

function clearSearchDebounce() {
  if (searchDebounceTimer !== null) {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;
  }
}

function getActiveSearchQuery() {
  if (!isNotificacionesTabActive()) return '';
  return String($('gSearch')?.value ?? '').trim();
}

function triggerJsonDownload(content, filename, mimeType = 'application/json;charset=utf-8;') {
  if (typeof Blob === 'undefined' || typeof URL === 'undefined' || !document?.createElement) {
    return;
  }
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  if (document.body?.appendChild) {
    document.body.appendChild(anchor);
  }
  anchor.click?.();
  anchor.remove?.();
  URL.revokeObjectURL(url);
}

function buildFilterParams({ page = currentPage, limit = PAGE_SIZE, q = getActiveSearchQuery() } = {}) {
  const effectiveMonth = dateFilter ? '' : monthFilter;
  return {
    page,
    limit,
    ...(categoriaFilter ? { categoria: categoriaFilter } : {}),
    ...(destinoFilter ? { destino: destinoFilter } : {}),
    ...(effectiveMonth ? { month: effectiveMonth } : {}),
    ...(dateFilter ? { date: dateFilter } : {}),
    ...(q ? { q } : {}),
  };
}

export function syncNotificacionesGestionCountBadge(actorRole) {
  const countText = isAdminOrSuperadmin(actorRole)
    ? hasLoaded
      ? String(totalCount)
      : '—'
    : '0';
  document.querySelectorAll?.('#gTabs [data-gcount]')?.forEach?.((el) => {
    if (el?.dataset?.gcount === 'notificaciones') {
      el.textContent = countText;
    }
  });
}

export function getNotificacionesGestionState() {
  return {
    items: [...itemsList],
    total: totalCount,
    page: currentPage,
    pageSize: PAGE_SIZE,
    totalPages,
    hasMore,
    categoria: categoriaFilter,
    destino: destinoFilter,
    month: monthFilter,
    date: dateFilter,
    isLoading,
    loadError,
    subTab: activeSubTab,
    targets: [...targetsList],
    targetsSummary: {
      total: Number(targetsSummary?.total ?? 0),
      enabledCount: Number(targetsSummary?.enabledCount ?? 0),
      mutedCount: Number(targetsSummary?.mutedCount ?? 0),
      bySource: {
        adminolt: {
          total: Number(targetsSummary?.bySource?.adminolt?.total ?? 0),
          enabledCount: Number(targetsSummary?.bySource?.adminolt?.enabledCount ?? 0),
          mutedCount: Number(targetsSummary?.bySource?.adminolt?.mutedCount ?? 0),
        },
        smartolt: {
          total: Number(targetsSummary?.bySource?.smartolt?.total ?? 0),
          enabledCount: Number(targetsSummary?.bySource?.smartolt?.enabledCount ?? 0),
          mutedCount: Number(targetsSummary?.bySource?.smartolt?.mutedCount ?? 0),
        },
      },
    },
    targetSourceFilter,
    targetKindFilter,
    targetStateFilter,
    isLoadingTargets,
    isSavingTargets,
    targetsError,
    targetsLoaded,
  };
}

export function closeNotificacionDetailModal() {
  selectedNotifId = 0;
  $('notifDetailModal')?.classList?.remove('show');
}

export function openNotificacionDetailModal(notifId, actorRole) {
  if (!isAdminOrSuperadmin(actorRole)) {
    showToast('No tienes permisos para consultar el detalle de notificaciones', 'alert-triangle');
    return false;
  }

  const numericId = Number(notifId);
  const item = itemsList.find((entry) => Number(entry?.id) === numericId);
  if (!item) return false;

  selectedNotifId = numericId;
  const catMeta = getCategoriaMeta(item.categoria);
  const destLabel = getDestinoLabel(item.destinoRol);
  const derivacionId = Number(item.derivacionId ?? item.payload?.derivacionId ?? 0);

  const titleEl = $('ndTitle');
  if (titleEl) {
    titleEl.textContent = String(item.titulo || `Notificación #${numericId}`);
  }
  const subtitleEl = $('ndSubtitle');
  if (subtitleEl) {
    subtitleEl.textContent = [`ID #${numericId}`, catMeta.label, destLabel, item.createdAt || '']
      .filter(Boolean)
      .join(' · ');
  }

  const metaEl = $('ndMeta');
  if (metaEl) {
    const metaItems = [
      ['Tipo', item.tipo || '—'],
      ['Categoría', catMeta.label],
      ['Destino', destLabel],
      ['Actor', item.actorNombre || 'Sistema'],
      ['Correlativo', item.correlativo || '—'],
      ['Derivación', derivacionId > 0 ? `#${derivacionId}` : '—'],
      ['Fecha / Hora', item.createdAt || '—'],
    ];
    metaEl.innerHTML = metaItems
      .map(
        ([label, val]) => `<div class="notif-detail-meta-item">
          <span class="notif-detail-meta-label">${escapeHtml(label)}</span>
          <span class="notif-detail-meta-value">${escapeHtml(val)}</span>
        </div>`
      )
      .join('');
  }

  const msgEl = $('ndMessage');
  if (msgEl) {
    msgEl.textContent = String(item.mensaje || 'Sin mensaje adicional.');
  }

  const payloadEl = $('ndPayload');
  if (payloadEl) {
    let pretty = '{}';
    try {
      pretty = JSON.stringify(item.payload ?? {}, null, 2);
    } catch {
      pretty = '{}';
    }
    payloadEl.textContent = pretty;
  }

  const openRemBtn = $('btnNotifOpenRemitido');
  if (openRemBtn) {
    openRemBtn.classList?.toggle('is-hidden', !(derivacionId > 0));
  }

  $('notifDetailModal')?.classList?.add('show');
  return true;
}

export function resetNotificacionesGestionState() {
  clearSearchDebounce();
  requestEpoch += 1;
  targetsEpoch += 1;
  itemsList = [];
  totalCount = 0;
  currentPage = 1;
  totalPages = 1;
  hasMore = false;
  hasLoaded = false;
  lastLoadedAt = 0;
  lastLoadedApiBase = '';
  categoriaFilter = '';
  destinoFilter = '';
  monthFilter = '';
  dateFilter = '';
  isLoading = false;
  isExporting = false;
  loadError = '';
  activeSubTab = 'historial';
  targetsList = [];
  targetsSummary = createEmptyTargetsSummary();
  targetSourceFilter = '';
  targetKindFilter = '';
  targetStateFilter = '';
  isLoadingTargets = false;
  isSavingTargets = false;
  targetsError = '';
  targetsLoaded = false;
  lastTargetsLoadedAt = 0;
  lastTargetsApiBase = '';
  closeNotificacionDetailModal();
  syncNotificacionesGestionCountBadge('');
}

function renderFilterBarHtml() {
  const catOptions = [
    ['', 'Todas las categorías'],
    ...Object.entries(CATEGORIA_META).map(([value, meta]) => [value, meta.label]),
  ]
    .map(
      ([value, label]) =>
        `<option value="${escapeHtml(value)}"${categoriaFilter === value ? ' selected' : ''}>${escapeHtml(label)}</option>`
    )
    .join('');

  const destOptions = [
    ['', 'Todos los destinos'],
    ['noc', 'NOC'],
    ['tecnico', 'Operaciones'],
  ]
    .map(
      ([value, label]) =>
        `<option value="${escapeHtml(value)}"${destinoFilter === value ? ' selected' : ''}>${escapeHtml(label)}</option>`
    )
    .join('');

  return `<div class="gestion-notif-filter-bar" role="group" aria-label="Filtros de historial de notificaciones">
    <select class="filter-select" data-notif-filter="categoria" aria-label="Filtrar por categoría">${catOptions}</select>
    <select class="filter-select" data-notif-filter="destino" aria-label="Filtrar por destino">${destOptions}</select>
    <input type="month" class="filter-select" data-notif-filter="month" value="${escapeHtml(monthFilter)}" aria-label="Filtrar por mes">
    <input type="date" class="filter-select" data-notif-filter="date" value="${escapeHtml(dateFilter)}" aria-label="Filtrar por fecha">
    <div class="gestion-notif-actions">
      <button type="button" class="btn ghost btn-compact" data-notif-action="refresh"${isLoading ? ' disabled' : ''}>
        ${renderIcon('refresh', 'icon-xs')}<span>Actualizar</span>
      </button>
      <button type="button" class="btn ghost btn-compact" data-notif-action="clear">
        ${renderIcon('x', 'icon-xs')}<span>Limpiar</span>
      </button>
      <button type="button" class="btn btn-excel btn-compact" data-notif-action="export-excel"${isExporting ? ' disabled' : ''}>
        ${renderIcon('file-table', 'icon-xs')}<span>${isExporting ? 'Exportando…' : 'Exportar Excel'}</span>
      </button>
      <button type="button" class="btn ghost btn-compact" data-notif-action="export"${isExporting ? ' disabled' : ''}>
        ${renderIcon('download', 'icon-xs')}<span>${isExporting ? 'Exportando…' : 'Exportar JSON'}</span>
      </button>
    </div>
  </div>`;
}

function computeSummaryFromItems(items = []) {
  const summary = createEmptyTargetsSummary();
  for (const item of items) {
    const src = item?.source === 'smartolt' ? 'smartolt' : 'adminolt';
    summary.total += 1;
    summary.bySource[src].total += 1;
    if (item?.enabled !== false) {
      summary.enabledCount += 1;
      summary.bySource[src].enabledCount += 1;
    } else {
      summary.mutedCount += 1;
      summary.bySource[src].mutedCount += 1;
    }
  }
  return summary;
}

function getFilteredTargets() {
  const query = normalizeSearchText(getActiveSearchQuery());
  return targetsList.filter((item) => {
    if (targetSourceFilter && item.source !== targetSourceFilter) return false;
    if (targetKindFilter && item.kind !== targetKindFilter) return false;
    if (targetStateFilter === 'enabled' && item.enabled === false) return false;
    if (targetStateFilter === 'muted' && item.enabled !== false) return false;
    if (query) {
      const haystack = normalizeSearchText(
        `${item.displayName || ''} ${item.itemKey || ''} ${TARGET_SOURCE_LABEL[item.source] || item.source} ${TARGET_KIND_LABEL[item.kind] || item.kind}`
      );
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

function renderSubTabSwitcherHtml(actorRole) {
  if (!isSuperadmin(actorRole)) return '';

  const effective = getEffectiveSubTab(actorRole);
  const mutedCount = Number(targetsSummary?.mutedCount ?? 0);
  const targetsChipText = targetsLoaded
    ? mutedCount > 0
      ? `${mutedCount} silenciado${mutedCount === 1 ? '' : 's'}`
      : `${targetsSummary.enabledCount}/${targetsSummary.total}`
    : 'Configurar';
  const targetsChipClass =
    targetsLoaded && mutedCount > 0 ? 'notif-subtab-chip has-muted' : 'notif-subtab-chip';

  return `<div class="notif-subtabs-bar" role="tablist" aria-label="Secciones de notificaciones">
    <button type="button" role="tab" aria-selected="${effective === 'historial' ? 'true' : 'false'}" class="notif-subtab-btn${effective === 'historial' ? ' active' : ''}" data-notif-subtab="historial">
      ${renderIcon('bell', 'icon-xs')}
      <span>Historial</span>
      <span class="notif-subtab-chip">${escapeHtml(String(totalCount))}</span>
    </button>
    <button type="button" role="tab" aria-selected="${effective === 'targets' ? 'true' : 'false'}" class="notif-subtab-btn${effective === 'targets' ? ' active' : ''}" data-notif-subtab="targets">
      ${renderIcon('settings', 'icon-xs')}
      <span>Equipos y HUBs</span>
      <span class="${targetsChipClass}">${escapeHtml(targetsChipText)}</span>
    </button>
  </div>`;
}

function renderTargetsViewHtml(actorRole) {
  const subTabsHtml = renderSubTabSwitcherHtml(actorRole);
  const filtered = getFilteredTargets();
  const mutedInFiltered = filtered.filter((t) => t.enabled === false);
  const enabledInFiltered = filtered.filter((t) => t.enabled !== false);
  const controlsDisabled = isLoadingTargets || isSavingTargets;
  const refreshDisabledAttr = controlsDisabled ? ' disabled' : '';
  const enableVisibleDisabledAttr =
    controlsDisabled || mutedInFiltered.length === 0 ? ' disabled' : '';
  const disableVisibleDisabledAttr =
    controlsDisabled || enabledInFiltered.length === 0 ? ' disabled' : '';

  const sourceOptions = [
    ['', 'Todas las fuentes'],
    ['adminolt', 'AdminOLT'],
    ['smartolt', 'SmartOLT'],
  ]
    .map(
      ([value, label]) =>
        `<option value="${escapeHtml(value)}"${targetSourceFilter === value ? ' selected' : ''}>${escapeHtml(label)}</option>`
    )
    .join('');

  const kindOptions = [
    ['', 'Todos los tipos'],
    ['hub', 'HUBs'],
    ['olt', 'OLTs'],
    ['sectorial', 'Sectoriales'],
  ]
    .map(
      ([value, label]) =>
        `<option value="${escapeHtml(value)}"${targetKindFilter === value ? ' selected' : ''}>${escapeHtml(label)}</option>`
    )
    .join('');

  const stateOptions = [
    ['', 'Todos los estados'],
    ['enabled', 'Activos'],
    ['muted', 'Silenciados'],
  ]
    .map(
      ([value, label]) =>
        `<option value="${escapeHtml(value)}"${targetStateFilter === value ? ' selected' : ''}>${escapeHtml(label)}</option>`
    )
    .join('');

  const filterBarHtml = `<div class="gestion-notif-filter-bar" role="group" aria-label="Filtros de equipos y HUBs notificables">
    <select class="filter-select" data-notif-target-filter="source" aria-label="Filtrar por fuente">${sourceOptions}</select>
    <select class="filter-select" data-notif-target-filter="kind" aria-label="Filtrar por tipo de equipo">${kindOptions}</select>
    <select class="filter-select" data-notif-target-filter="state" aria-label="Filtrar por estado de notificación">${stateOptions}</select>
    <div class="gestion-notif-actions">
      <button type="button" class="btn ghost btn-compact" data-notif-target-action="refresh"${refreshDisabledAttr}>
        ${renderIcon('refresh', 'icon-xs')}<span>${isLoadingTargets ? 'Cargando…' : 'Actualizar'}</span>
      </button>
      <button type="button" class="btn btn-compact" data-notif-target-action="enable-visible"${enableVisibleDisabledAttr}>
        ${renderIcon('check-circle', 'icon-xs')}<span>Activar visibles</span>
      </button>
      <button type="button" class="btn ghost btn-compact" data-notif-target-action="disable-visible"${disableVisibleDisabledAttr}>
        ${renderIcon('lock', 'icon-xs')}<span>Silenciar visibles</span>
      </button>
    </div>
  </div>`;

  const hintHtml = `<div class="notif-targets-hint">
    ${renderIcon('bell', 'icon-xs')}
    <span>Los equipos silenciados siguen visibles en vivo en AdminOLT y SmartOLT, pero no generan alertas Push, campanita, sonido, toast ni historial. Al silenciar una OLT de SmartOLT también se silencian sus alertas LOS de puertos PON.</span>
  </div>`;

  const errorHtml = targetsError
    ? `<div class="teardown-error-banner" role="alert">
        <div class="teardown-error-text">
          ${renderIcon('alert-triangle', 'icon-sm')}
          <span>${escapeHtml(targetsError)}</span>
        </div>
        <button type="button" class="btn ghost btn-compact" data-notif-target-action="refresh"${refreshDisabledAttr}>
          ${renderIcon('refresh', 'icon-xs')}<span>Reintentar</span>
        </button>
      </div>`
    : '';

  if (isLoadingTargets && targetsList.length === 0) {
    return `${subTabsHtml}${filterBarHtml}${hintHtml}${errorHtml}<div class="empty">Cargando equipos y HUBs monitoreados…</div>`;
  }

  if (targetsError && targetsList.length === 0) {
    return `${subTabsHtml}${filterBarHtml}${hintHtml}${errorHtml}`;
  }

  if (filtered.length === 0) {
    return `${subTabsHtml}${filterBarHtml}${hintHtml}${errorHtml}<div class="empty">No se encontraron equipos o HUBs con esos filtros.</div>`;
  }

  const groupsHtml = TARGET_GROUPS.map(({ kind, title }) => {
    const groupItems = filtered.filter((item) => item.kind === kind);
    if (groupItems.length === 0) return '';
    const activeInGroup = groupItems.filter((item) => item.enabled !== false).length;

    const rowsHtml = groupItems
      .map((item) => {
        const enabled = item.enabled !== false;
        const sourceLabel = TARGET_SOURCE_LABEL[item.source] || item.source;
        const kindLabel = TARGET_KIND_LABEL[item.kind] || item.kind;
        const monitorMeta = item.inSnapshot
          ? `Estado actual: ${item.statusLabel || item.statusCode || 'Desconocido'}`
          : 'Catálogo base (sin lectura reciente)';
        const updatedMeta = item.updatedAt ? ` · Configurado ${item.updatedAt}` : '';
        const toggleDisabledAttr = controlsDisabled ? ' disabled' : '';

        return `<div class="notif-target-row${enabled ? '' : ' is-muted'}" data-target-row="${escapeHtml(`${item.source}:${item.itemKey}`)}">
          <div class="notif-target-main">
            <div class="notif-target-name">${escapeHtml(item.displayName || item.itemKey)}</div>
            <div class="notif-target-meta">${escapeHtml(`${monitorMeta}${updatedMeta}`)}</div>
          </div>
          <div class="notif-target-badges">
            <span class="notif-cat-badge notif-cat-badge--${escapeHtml(item.source)}">${escapeHtml(sourceLabel)}</span>
            <span class="notif-kind-badge">${escapeHtml(kindLabel)}</span>
          </div>
          <div class="notif-target-status">
            <span class="integration-service-badge ${enabled ? 'is-enabled' : 'is-disabled'}">
              ${renderIcon(enabled ? 'check-circle' : 'lock', 'icon-xs')}
              <span>${enabled ? 'Notificando' : 'Silenciado'}</span>
            </span>
          </div>
          <div class="notif-target-actions">
            <button
              type="button"
              class="${enabled ? 'btn ghost btn-compact' : 'btn btn-compact'}"
              data-notif-target-toggle="1"
              data-target-source="${escapeHtml(item.source)}"
              data-target-key="${escapeHtml(item.itemKey)}"
              data-target-kind="${escapeHtml(item.kind)}"
              data-target-name="${escapeHtml(item.displayName || item.itemKey)}"
              data-next-enabled="${enabled ? '0' : '1'}"${toggleDisabledAttr}>
              <span>${enabled ? 'Silenciar' : 'Activar'}</span>
            </button>
          </div>
        </div>`;
      })
      .join('');

    return `<section class="notif-targets-group" data-target-group="${escapeHtml(kind)}">
      <div class="notif-targets-group-head">
        <span>${escapeHtml(title)}</span>
        <span class="notif-targets-group-count">${escapeHtml(`${activeInGroup}/${groupItems.length} activos`)}</span>
      </div>
      ${rowsHtml}
    </section>`;
  }).join('');

  const footerHtml = `<div class="panel-footer">
    <span>Mostrando <b>${filtered.length}</b> de <b>${targetsList.length}</b> · Activos: <b>${targetsSummary.enabledCount}</b> · Silenciados: <b>${targetsSummary.mutedCount}</b></span>
  </div>`;

  return `${subTabsHtml}${filterBarHtml}${hintHtml}${errorHtml}${groupsHtml}${footerHtml}`;
}

export function setNotificacionesSubTab(nextSubTab, actorRole) {
  const desired = String(nextSubTab ?? '').trim().toLowerCase() === 'targets' ? 'targets' : 'historial';
  if (desired === 'targets' && !isSuperadmin(actorRole)) {
    activeSubTab = 'historial';
    if (isNotificacionesTabActive()) {
      renderNotificacionesGestion(actorRole);
    }
    return false;
  }

  activeSubTab = desired;
  clearSearchDebounce();
  const searchEl = $('gSearch');
  if (searchEl) searchEl.value = '';
  if (isNotificacionesTabActive()) {
    renderNotificacionesGestion(actorRole);
  }
  if (activeSubTab === 'targets') {
    void loadNotificationTargetsGestion(actorRole, { force: false });
  } else if (activeSubTab === 'historial') {
    void loadNotificacionesGestion({ resetPage: false, force: false });
  }
  return true;
}

export function renderNotificacionesGestion(actorRole) {
  const listEl = $('gList');
  if (!isAdminOrSuperadmin(actorRole)) {
    syncNotificacionesGestionCountBadge(actorRole);
    if (listEl) {
      listEl.innerHTML =
        '<div class="empty">No tienes permisos para consultar el historial de notificaciones.</div>';
    }
    return;
  }

  syncNotificacionesGestionCountBadge(actorRole);

  const effectiveSubTab = getEffectiveSubTab(actorRole);
  if (effectiveSubTab !== activeSubTab) {
    activeSubTab = effectiveSubTab;
  }

  const titleEl = $('gSectionTitle');
  const subtitleEl = $('gSectionSubtitle');
  const searchInput = $('gSearch');

  if (effectiveSubTab === 'targets') {
    if (titleEl) {
      titleEl.textContent = 'Notificaciones · Equipos y HUBs';
    }
    if (subtitleEl) {
      subtitleEl.textContent = targetsLoaded
        ? `${targetsSummary.enabledCount} activos · ${targetsSummary.mutedCount} silenciados (AdminOLT y SmartOLT)`
        : 'Control de alertas por equipo, HUB y sectorial';
    }
    if (searchInput) {
      searchInput.placeholder = 'Buscar equipo, HUB, OLT o sectorial...';
    }
    if (!listEl) return;
    listEl.innerHTML = renderTargetsViewHtml(actorRole);
    return;
  }

  if (titleEl) {
    titleEl.textContent = 'Notificaciones';
  }
  if (subtitleEl) {
    subtitleEl.textContent = `${totalCount} ${totalCount === 1 ? 'notificación registrada' : 'notificaciones registradas'}`;
  }
  if (searchInput) {
    searchInput.placeholder = 'Buscar por título, mensaje, actor, correlativo o tipo...';
  }

  if (!listEl) return;

  const subTabsHtml = renderSubTabSwitcherHtml(actorRole);
  const filterBarHtml = renderFilterBarHtml();

  if (isLoading && itemsList.length === 0) {
    listEl.innerHTML = `${subTabsHtml}${filterBarHtml}<div class="empty">Cargando historial de notificaciones…</div>`;
    return;
  }

  if (loadError && itemsList.length === 0) {
    listEl.innerHTML = `${subTabsHtml}${filterBarHtml}<div class="empty">${escapeHtml(loadError)}</div>`;
    return;
  }

  if (itemsList.length === 0) {
    listEl.innerHTML = `${subTabsHtml}${filterBarHtml}<div class="empty">No hay notificaciones para los filtros seleccionados.</div>`;
    return;
  }

  const headHtml = `<div class="notif-gestion-head">
    <span>ID / Fecha</span>
    <span>Origen</span>
    <span>Detalle</span>
    <span>Actor / Ref</span>
    <span>Acciones</span>
  </div>`;

  const rowsHtml = itemsList
    .map((item) => {
      const id = Number(item?.id ?? 0);
      const safeId = escapeHtml(id);
      const catMeta = getCategoriaMeta(item?.categoria);
      const destLabel = getDestinoLabel(item?.destinoRol);
      const destKey = String(item?.destinoRol || 'noc').toLowerCase() === 'tecnico' ? 'tecnico' : 'noc';
      const actor = String(item?.actorNombre || 'Sistema').trim();
      const refText = item?.correlativo
        ? `Corr: ${item.correlativo}`
        : Number(item?.derivacionId ?? 0) > 0
          ? `Der: #${Number(item.derivacionId)}`
          : '';

      return `<div class="notif-gestion-row" data-notif-row-id="${safeId}">
        <div class="notif-col-id">
          <span class="gestion-id">#${safeId}</span>
          <span class="notif-col-date">${escapeHtml(item?.createdAt || '—')}</span>
        </div>
        <div class="notif-col-badges">
          <span class="notif-cat-badge notif-cat-badge--${escapeHtml(catMeta.cls)}">${escapeHtml(catMeta.label)}</span>
          <span class="notif-dest-badge notif-dest-badge--${escapeHtml(destKey)}">${escapeHtml(destLabel)}</span>
        </div>
        <div class="notif-col-main">
          <div class="notif-col-title">${escapeHtml(item?.titulo || 'Sin título')}</div>
          <div class="notif-col-msg">${escapeHtml(item?.mensaje || '—')}</div>
        </div>
        <div class="notif-col-actor">
          <span class="notif-actor-name">${escapeHtml(actor)}</span>
          ${refText ? `<span class="notif-ref-chip">${escapeHtml(refText)}</span>` : ''}
        </div>
        <div class="row-actions">
          <button type="button" class="btn-action btn-update" data-notif-detail="${safeId}">
            ${renderIcon('file-code', 'icon-xs')}Ver JSON
          </button>
        </div>
      </div>`;
    })
    .join('');

  const rangeStart = (currentPage - 1) * PAGE_SIZE + 1;
  const rangeEnd = Math.min(totalCount, rangeStart + itemsList.length - 1);
  const prevDisabled = currentPage <= 1 || isLoading ? ' disabled' : '';
  const nextDisabled = !hasMore || isLoading ? ' disabled' : '';

  const paginationHtml = `<div class="panel-footer notif-pagination-bar">
    <span>Mostrando <b>${rangeStart}–${rangeEnd}</b> de <b>${totalCount}</b> · Página <b>${currentPage}</b> de <b>${totalPages}</b></span>
    <div class="notif-pagination-controls">
      <button type="button" class="btn ghost btn-compact" data-notif-page="prev"${prevDisabled}>Anterior</button>
      <button type="button" class="btn ghost btn-compact" data-notif-page="next"${nextDisabled}>Siguiente</button>
    </div>
  </div>`;

  listEl.innerHTML = subTabsHtml + filterBarHtml + headHtml + rowsHtml + paginationHtml;
}

export async function loadNotificationTargetsGestion(
  actorRole,
  { force = true, ttlMs = GESTION_CACHE_TTL_MS } = {}
) {
  if (!isSuperadmin(actorRole)) {
    return false;
  }

  const requestApiBase = store.apiBaseUrl;
  if (!force && (isLoadingTargets || isTargetsCacheFresh(requestApiBase, ttlMs))) {
    return true;
  }

  const epoch = ++targetsEpoch;
  isLoadingTargets = true;
  targetsError = '';
  if (isNotificacionesTabActive()) {
    renderNotificacionesGestion(actorRole);
  }

  try {
    const res = await fetchNotificationTargetsFn(requestApiBase);
    if (epoch !== targetsEpoch || store.apiBaseUrl !== requestApiBase) {
      return false;
    }
    const items = Array.isArray(res?.items) ? res.items : [];
    targetsList = items;
    targetsSummary =
      res?.summary && typeof res.summary === 'object' ? res.summary : computeSummaryFromItems(items);
    targetsLoaded = true;
    lastTargetsLoadedAt = Date.now();
    lastTargetsApiBase = requestApiBase;
    targetsError = '';
    onNotificationTargetsChangedHandler?.(res);
    return true;
  } catch (err) {
    if (epoch !== targetsEpoch) {
      return false;
    }
    if (err?.status === 401 && typeof onUnauthorizedHandler === 'function') {
      onUnauthorizedHandler(err);
      return false;
    }
    targetsError = err?.message || 'Error al cargar la configuración de equipos y HUBs';
    return false;
  } finally {
    if (epoch === targetsEpoch) {
      isLoadingTargets = false;
      if (isNotificacionesTabActive()) {
        renderNotificacionesGestion(actorRole);
      }
    }
  }
}

async function applyNotificationTargetsUpdate(targetsPayload, successMessage, actorRole) {
  if (!isSuperadmin(actorRole) || isSavingTargets || !Array.isArray(targetsPayload) || targetsPayload.length === 0) {
    return false;
  }

  const epoch = ++targetsEpoch;
  const requestApiBase = store.apiBaseUrl;
  isSavingTargets = true;
  targetsError = '';
  if (isNotificacionesTabActive()) {
    renderNotificacionesGestion(actorRole);
  }

  try {
    const res = await updateNotificationTargetsFn(requestApiBase, { targets: targetsPayload });
    if (epoch !== targetsEpoch || store.apiBaseUrl !== requestApiBase) {
      return false;
    }
    const items = Array.isArray(res?.items) ? res.items : [];
    targetsList = items;
    targetsSummary =
      res?.summary && typeof res.summary === 'object' ? res.summary : computeSummaryFromItems(items);
    targetsLoaded = true;
    lastTargetsLoadedAt = Date.now();
    lastTargetsApiBase = requestApiBase;
    targetsError = '';
    isSavingTargets = false;
    onNotificationTargetsChangedHandler?.(res);
    if (isNotificacionesTabActive()) {
      renderNotificacionesGestion(actorRole);
    }
    if (successMessage) {
      showToast(successMessage, 'check-circle');
    }
    return true;
  } catch (err) {
    if (epoch !== targetsEpoch) {
      return false;
    }
    isSavingTargets = false;
    if (err?.status === 401 && typeof onUnauthorizedHandler === 'function') {
      onUnauthorizedHandler(err);
      return false;
    }
    targetsError = err?.message || 'No se pudo actualizar la configuración de notificaciones';
    if (isNotificacionesTabActive()) {
      renderNotificacionesGestion(actorRole);
    }
    showToast(targetsError, 'alert-triangle');
    return false;
  }
}

export async function loadNotificacionesGestion({
  page = null,
  resetPage = false,
  force = true,
  ttlMs = GESTION_CACHE_TTL_MS,
} = {}) {
  if (!isAdminOrSuperadmin()) {
    syncNotificacionesGestionCountBadge();
    return false;
  }

  const requestApiBase = store.apiBaseUrl;
  if (!force && !resetPage && page === null && (isLoading || isNotifCacheFresh(requestApiBase, ttlMs))) {
    syncNotificacionesGestionCountBadge();
    return true;
  }

  const targetPage = resetPage ? 1 : Math.max(1, Number(page ?? currentPage) || 1);
  const epoch = ++requestEpoch;

  isLoading = true;
  loadError = '';
  if (isNotificacionesTabActive()) {
    renderNotificacionesGestion();
  }

  try {
    const res = await fetchNotificacionesFn(
      requestApiBase,
      buildFilterParams({ page: targetPage, limit: PAGE_SIZE })
    );
    if (epoch !== requestEpoch || store.apiBaseUrl !== requestApiBase) {
      return false;
    }

    const data = Array.isArray(res?.data) ? res.data : [];
    const nextTotal = Number(res?.total ?? data.length);
    const nextPage = Number(res?.page ?? targetPage);
    const nextTotalPages = Math.max(1, Number(res?.totalPages ?? Math.ceil(nextTotal / PAGE_SIZE)));

    if (data.length === 0 && nextTotal > 0 && targetPage > nextTotalPages) {
      totalCount = nextTotal;
      totalPages = nextTotalPages;
      currentPage = nextTotalPages;
      hasMore = false;
      syncNotificacionesGestionCountBadge();
      return await loadNotificacionesGestion({ page: nextTotalPages });
    }

    itemsList = data;
    totalCount = nextTotal;
    currentPage = nextPage;
    totalPages = nextTotalPages;
    hasMore = Boolean(res?.hasMore ?? currentPage * PAGE_SIZE < totalCount);
    hasLoaded = true;
    lastLoadedAt = Date.now();
    lastLoadedApiBase = requestApiBase;
    loadError = '';
    syncNotificacionesGestionCountBadge();
    return true;
  } catch (err) {
    if (epoch !== requestEpoch) {
      return false;
    }
    if (err?.status === 401 && typeof onUnauthorizedHandler === 'function') {
      onUnauthorizedHandler();
      return false;
    }
    loadError = err?.message || 'Error al cargar el historial de notificaciones';
    return false;
  } finally {
    if (epoch === requestEpoch) {
      isLoading = false;
      if (isNotificacionesTabActive()) {
        renderNotificacionesGestion();
      }
    }
  }
}

async function handleExportFiltered(format = 'json') {
  if (isExporting || !isAdminOrSuperadmin()) return;
  const epoch = requestEpoch;
  const requestApiBase = store.apiBaseUrl;
  isExporting = true;
  if (isNotificacionesTabActive()) {
    renderNotificacionesGestion();
  }

  const q = getActiveSearchQuery();
  const effectiveMonth = dateFilter ? '' : monthFilter;
  try {
    const res = await fetchNotificacionesFn(
      requestApiBase,
      buildFilterParams({ page: 1, limit: EXPORT_LIMIT, q })
    );
    if (epoch !== requestEpoch || store.apiBaseUrl !== requestApiBase) {
      return;
    }
    const items = Array.isArray(res?.data) ? res.data : [];
    if (!items.length) {
      showToast('No hay notificaciones para exportar con ese filtro', 'alert-triangle');
      return;
    }

    if (format === 'xlsx') {
      const xlsxBytes = buildNotificacionesXlsx(items, {
        month: effectiveMonth,
        date: dateFilter,
        categoria: categoriaFilter,
        destino: destinoFilter,
      });
      const filename = buildNotificacionesExportFilename('xlsx', {
        month: effectiveMonth,
        date: dateFilter,
        categoria: categoriaFilter,
      });
      downloadFn(xlsxBytes, filename, XLSX_MIME_TYPE);
      showToast(`Exportadas ${items.length} notificación(es) en Excel (.xlsx)`, 'download');
      return;
    }

    const json = buildNotificacionesJson(items, {
      month: effectiveMonth || null,
      date: dateFilter || null,
      categoria: categoriaFilter || null,
    });
    const filename = buildNotificacionesExportFilename('json', {
      month: effectiveMonth,
      date: dateFilter,
      categoria: categoriaFilter,
    });
    downloadFn(json, filename, 'application/json;charset=utf-8;');
    showToast(`Exportadas ${items.length} notificación(es) en JSON`, 'download');
  } catch (err) {
    if (epoch !== requestEpoch) {
      return;
    }
    if (err?.status === 401 && typeof onUnauthorizedHandler === 'function') {
      onUnauthorizedHandler();
      return;
    }
    showToast(err?.message || 'Error al exportar notificaciones', 'alert-triangle');
  } finally {
    if (epoch === requestEpoch) {
      isExporting = false;
      if (isNotificacionesTabActive()) {
        renderNotificacionesGestion();
      }
    }
  }
}

export function handleNotificacionesGestionSearch() {
  if (getEffectiveSubTab() === 'targets') {
    clearSearchDebounce();
    if (isNotificacionesTabActive()) {
      renderNotificacionesGestion();
    }
    return;
  }
  clearSearchDebounce();
  searchDebounceTimer = setTimeout(() => {
    searchDebounceTimer = null;
    if (!isNotificacionesTabActive()) return;
    void loadNotificacionesGestion({ resetPage: true });
  }, activeDebounceMs);
}

function fallbackCopyJson(payloadText) {
  if (!document?.createElement || !document?.body?.appendChild) {
    showToast('No se pudo copiar el JSON automáticamente', 'alert-triangle');
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = payloadText;
  textarea.setAttribute?.('readonly', '');
  if (textarea.style) {
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
  }
  document.body.appendChild(textarea);
  textarea.select?.();
  try {
    if (typeof document.execCommand === 'function' && document.execCommand('copy')) {
      showToast('JSON copiado al portapapeles', 'check-circle');
    } else {
      showToast('No se pudo copiar el JSON automáticamente', 'alert-triangle');
    }
  } catch {
    showToast('No se pudo copiar el JSON automáticamente', 'alert-triangle');
  } finally {
    document.body.removeChild?.(textarea);
  }
}

async function copySelectedJson() {
  const payloadText = $('ndPayload')?.textContent || '{}';
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(payloadText);
      showToast('JSON copiado al portapapeles', 'check-circle');
      return;
    }
  } catch {
    // Fallback below
  }
  fallbackCopyJson(payloadText);
}

function bindListeners() {
  const listEl = $('gList');
  bindOnce(listEl, 'change', (event) => {
    if (!isNotificacionesTabActive()) return;
    const targetFilterEl = event.target?.closest?.('[data-notif-target-filter]');
    if (targetFilterEl) {
      const key = targetFilterEl.dataset?.notifTargetFilter;
      const val = String(targetFilterEl.value ?? '').trim();
      if (key === 'source') targetSourceFilter = val;
      else if (key === 'kind') targetKindFilter = val;
      else if (key === 'state') targetStateFilter = val;
      else return;
      renderNotificacionesGestion();
      return;
    }

    const filterEl = event.target?.closest?.('[data-notif-filter]');
    if (!filterEl) return;
    const key = filterEl.dataset?.notifFilter;
    const val = String(filterEl.value ?? '').trim();
    if (key === 'categoria') categoriaFilter = val;
    else if (key === 'destino') destinoFilter = val;
    else if (key === 'month') monthFilter = val;
    else if (key === 'date') dateFilter = val;
    else return;
    void loadNotificacionesGestion({ resetPage: true });
  });

  bindOnce(listEl, 'click', (event) => {
    if (!isNotificacionesTabActive()) return;

    const subTabBtn = event.target?.closest?.('[data-notif-subtab]');
    if (subTabBtn) {
      setNotificacionesSubTab(subTabBtn.dataset.notifSubtab);
      return;
    }

    const targetToggleBtn = event.target?.closest?.('[data-notif-target-toggle]');
    if (targetToggleBtn && !targetToggleBtn.disabled) {
      const source = String(targetToggleBtn.dataset?.targetSource ?? '').trim();
      const itemKey = String(targetToggleBtn.dataset?.targetKey ?? '').trim();
      const kind = String(targetToggleBtn.dataset?.targetKind ?? '').trim();
      const displayName = String(targetToggleBtn.dataset?.targetName ?? '').trim() || itemKey;
      const nextEnabled = String(targetToggleBtn.dataset?.nextEnabled ?? '') === '1';
      void applyNotificationTargetsUpdate(
        [{ source, itemKey, kind, displayName, enabled: nextEnabled }],
        nextEnabled
          ? `Notificaciones activadas para ${displayName}`
          : `Notificaciones silenciadas para ${displayName}`
      );
      return;
    }

    const targetActionBtn = event.target?.closest?.('[data-notif-target-action]');
    if (targetActionBtn && !targetActionBtn.disabled) {
      const action = targetActionBtn.dataset.notifTargetAction;
      if (action === 'refresh') {
        void loadNotificationTargetsGestion();
      } else if (action === 'enable-visible' || action === 'disable-visible') {
        const nextEnabled = action === 'enable-visible';
        const visibleToChange = getFilteredTargets().filter((item) =>
          nextEnabled ? item.enabled === false : item.enabled !== false
        );
        if (visibleToChange.length > 0) {
          void applyNotificationTargetsUpdate(
            visibleToChange.map((item) => ({
              source: item.source,
              itemKey: item.itemKey,
              kind: item.kind,
              displayName: item.displayName || item.itemKey,
              enabled: nextEnabled,
            })),
            nextEnabled
              ? `Notificaciones activadas para ${visibleToChange.length} equipo(s)`
              : `Notificaciones silenciadas para ${visibleToChange.length} equipo(s)`
          );
        }
      }
      return;
    }

    const detailBtn = event.target?.closest?.('[data-notif-detail]');
    if (detailBtn) {
      openNotificacionDetailModal(detailBtn.dataset.notifDetail);
      return;
    }

    const pageBtn = event.target?.closest?.('[data-notif-page]');
    if (pageBtn && !pageBtn.disabled) {
      const dir = pageBtn.dataset.notifPage;
      if (dir === 'prev' && currentPage > 1) {
        void loadNotificacionesGestion({ page: currentPage - 1 });
      } else if (dir === 'next' && hasMore) {
        void loadNotificacionesGestion({ page: currentPage + 1 });
      }
      return;
    }

    const actionBtn = event.target?.closest?.('[data-notif-action]');
    if (!actionBtn || actionBtn.disabled) return;
    const action = actionBtn.dataset.notifAction;
    if (action === 'refresh') {
      void loadNotificacionesGestion({ page: currentPage });
    } else if (action === 'clear') {
      categoriaFilter = '';
      destinoFilter = '';
      monthFilter = '';
      dateFilter = '';
      const searchEl = $('gSearch');
      if (searchEl) searchEl.value = '';
      void loadNotificacionesGestion({ resetPage: true });
    } else if (action === 'export') {
      void handleExportFiltered('json');
    } else if (action === 'export-excel') {
      void handleExportFiltered('xlsx');
    }
  });

  bindOnce($('btnCloseNotifDetailModal'), 'click', closeNotificacionDetailModal);
  bindOnce($('btnCloseNotifDetailFooter'), 'click', closeNotificacionDetailModal);
  bindOnce($('btnNotifCopyJson'), 'click', () => {
    void copySelectedJson();
  });
  bindOnce($('btnNotifOpenRemitido'), 'click', () => {
    const item = itemsList.find((entry) => Number(entry?.id) === selectedNotifId);
    const derivacionId = Number(item?.derivacionId ?? item?.payload?.derivacionId ?? 0);
    closeNotificacionDetailModal();
    if (derivacionId > 0 && typeof onOpenRemitidoHandler === 'function') {
      onOpenRemitidoHandler(derivacionId);
    }
  });
  bindOnce($('notifDetailModal'), 'click', (event) => {
    if (event.target === $('notifDetailModal')) {
      closeNotificacionDetailModal();
    }
  });

  if (typeof document !== 'undefined' && !boundDocs.has(document) && document.addEventListener) {
    boundDocs.add(document);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && $('notifDetailModal')?.classList?.contains('show')) {
        closeNotificacionDetailModal();
      }
    });
  }
}

export function initNotificacionesGestion({
  getRole = null,
  onOpenRemitido = null,
  onUnauthorized = null,
  onNotificationTargetsChanged = null,
  fetchNotificacionesImpl = fetchNotificaciones,
  fetchNotificationTargetsImpl = fetchSystemNotificationTargets,
  updateNotificationTargetsImpl = updateSystemNotificationTargets,
  downloadImpl = triggerJsonDownload,
  debounceMs = DEFAULT_SEARCH_DEBOUNCE_MS,
} = {}) {
  getRoleHandler = typeof getRole === 'function' ? getRole : null;
  onOpenRemitidoHandler = typeof onOpenRemitido === 'function' ? onOpenRemitido : null;
  onUnauthorizedHandler = typeof onUnauthorized === 'function' ? onUnauthorized : null;
  onNotificationTargetsChangedHandler =
    typeof onNotificationTargetsChanged === 'function' ? onNotificationTargetsChanged : null;
  fetchNotificacionesFn =
    typeof fetchNotificacionesImpl === 'function' ? fetchNotificacionesImpl : fetchNotificaciones;
  fetchNotificationTargetsFn =
    typeof fetchNotificationTargetsImpl === 'function'
      ? fetchNotificationTargetsImpl
      : fetchSystemNotificationTargets;
  updateNotificationTargetsFn =
    typeof updateNotificationTargetsImpl === 'function'
      ? updateNotificationTargetsImpl
      : updateSystemNotificationTargets;
  downloadFn = typeof downloadImpl === 'function' ? downloadImpl : triggerJsonDownload;
  activeDebounceMs = Number(debounceMs) >= 0 ? Number(debounceMs) : DEFAULT_SEARCH_DEBOUNCE_MS;

  bindListeners();
}
