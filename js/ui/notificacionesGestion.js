import { AUTH_ROLES } from '../config.js';
import {
  buildNotificacionesExportFilename,
  buildNotificacionesJson,
} from '../domain/export.js';
import { escapeHtml } from '../domain/formatters.js';
import { fetchNotificaciones } from '../services/api.js';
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

const boundElements = new WeakMap();
const boundDocs = new WeakSet();

let itemsList = [];
let totalCount = 0;
let currentPage = 1;
let totalPages = 1;
let hasMore = false;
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
let fetchNotificacionesFn = fetchNotificaciones;
let downloadFn = triggerJsonDownload;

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

function triggerJsonDownload(content, filename) {
  if (typeof Blob === 'undefined' || typeof URL === 'undefined' || !document?.createElement) {
    return;
  }
  const blob = new Blob([content], { type: 'application/json;charset=utf-8;' });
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
  const countText = isAdminOrSuperadmin(actorRole) ? String(totalCount) : '0';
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
  };
}

export function closeNotificacionDetailModal() {
  selectedNotifId = 0;
  $('notifDetailModal')?.classList?.remove('show');
}

export function openNotificacionDetailModal(notifId, actorRole) {
  if (!isAdminOrSuperadmin(actorRole)) {
    showToast('Solo administradores pueden consultar el detalle de notificaciones', 'alert-triangle');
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
  itemsList = [];
  totalCount = 0;
  currentPage = 1;
  totalPages = 1;
  hasMore = false;
  categoriaFilter = '';
  destinoFilter = '';
  monthFilter = '';
  dateFilter = '';
  isLoading = false;
  isExporting = false;
  loadError = '';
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
      <button type="button" class="btn btn-compact" data-notif-action="export"${isExporting ? ' disabled' : ''}>
        ${renderIcon('download', 'icon-xs')}<span>${isExporting ? 'Exportando…' : 'Exportar JSON'}</span>
      </button>
    </div>
  </div>`;
}

export function renderNotificacionesGestion(actorRole) {
  const listEl = $('gList');
  if (!isAdminOrSuperadmin(actorRole)) {
    syncNotificacionesGestionCountBadge(actorRole);
    if (listEl) {
      listEl.innerHTML =
        '<div class="empty">Solo administradores pueden consultar el historial de notificaciones.</div>';
    }
    return;
  }

  syncNotificacionesGestionCountBadge(actorRole);

  const titleEl = $('gSectionTitle');
  if (titleEl) {
    titleEl.textContent = 'Notificaciones';
  }
  const subtitleEl = $('gSectionSubtitle');
  if (subtitleEl) {
    subtitleEl.textContent = `${totalCount} ${totalCount === 1 ? 'notificación registrada' : 'notificaciones registradas'}`;
  }
  const searchInput = $('gSearch');
  if (searchInput) {
    searchInput.placeholder = 'Buscar por título, mensaje, actor, correlativo o tipo...';
  }

  if (!listEl) return;

  const filterBarHtml = renderFilterBarHtml();

  if (isLoading && itemsList.length === 0) {
    listEl.innerHTML = `${filterBarHtml}<div class="empty">Cargando historial de notificaciones…</div>`;
    return;
  }

  if (loadError && itemsList.length === 0) {
    listEl.innerHTML = `${filterBarHtml}<div class="empty">${escapeHtml(loadError)}</div>`;
    return;
  }

  if (itemsList.length === 0) {
    listEl.innerHTML = `${filterBarHtml}<div class="empty">No hay notificaciones para los filtros seleccionados.</div>`;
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

  listEl.innerHTML = filterBarHtml + headHtml + rowsHtml + paginationHtml;
}

export async function loadNotificacionesGestion({ page = null, resetPage = false } = {}) {
  if (!isAdminOrSuperadmin()) {
    syncNotificacionesGestionCountBadge();
    return false;
  }

  const targetPage = resetPage ? 1 : Math.max(1, Number(page ?? currentPage) || 1);
  const epoch = ++requestEpoch;
  const requestApiBase = store.apiBaseUrl;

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

async function handleExportFilteredJson() {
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
    downloadFn(json, filename);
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
      void handleExportFilteredJson();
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
  fetchNotificacionesImpl = fetchNotificaciones,
  downloadImpl = triggerJsonDownload,
  debounceMs = DEFAULT_SEARCH_DEBOUNCE_MS,
} = {}) {
  getRoleHandler = typeof getRole === 'function' ? getRole : null;
  onOpenRemitidoHandler = typeof onOpenRemitido === 'function' ? onOpenRemitido : null;
  onUnauthorizedHandler = typeof onUnauthorized === 'function' ? onUnauthorized : null;
  fetchNotificacionesFn =
    typeof fetchNotificacionesImpl === 'function' ? fetchNotificacionesImpl : fetchNotificaciones;
  downloadFn = typeof downloadImpl === 'function' ? downloadImpl : triggerJsonDownload;
  activeDebounceMs = Number(debounceMs) >= 0 ? Number(debounceMs) : DEFAULT_SEARCH_DEBOUNCE_MS;

  bindListeners();
}
