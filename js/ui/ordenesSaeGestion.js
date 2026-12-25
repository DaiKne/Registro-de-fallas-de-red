import { AUTH_ROLES, GESTION_CACHE_TTL_MS } from '../config.js';
import { escapeHtml } from '../domain/formatters.js';
import { normalizeSearchText } from '../domain/olt.js';
import { deleteOrdenSae, fetchOrdenesSae } from '../services/api.js';
import { loadSession } from '../services/auth.js';
import { store } from '../state/store.js';
import { $, showToast } from './dom.js';
import { renderIcon } from './icons.js';

const SLA_LIMIT_SECONDS = 15 * 60;
const boundElements = new WeakSet();

let ordersList = [];
let hasLoaded = false;
let lastLoadedAt = 0;
let lastLoadedApiBase = '';
let isLoading = false;
let loadError = '';
let isDeleting = false;

let getRoleHandler = null;
let onOrdenesChangedHandler = null;
let onUnauthorizedHandler = null;

function bindOnce(el, type, handler) {
  if (!el || boundElements.has(el)) return;
  boundElements.add(el);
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

function isSuperadmin(actorRole) {
  return resolveActorRole(actorRole) === AUTH_ROLES.SUPERADMIN;
}

function isOrdenesSaeTabActive() {
  const activeBtn = document.querySelector?.('#gTabs [data-g-tab].active');
  return activeBtn?.dataset?.gTab === 'ordenes-sae';
}

function formatElapsedMinSec(diffSeconds) {
  const safeSec = Number.isFinite(diffSeconds) ? Math.max(0, Math.floor(diffSeconds)) : 0;
  return `${Math.floor(safeSec / 60)} min ${safeSec % 60} seg`;
}

function getOrderElapsedText(order) {
  if (
    order?.tiempoTranscurridoSeg !== null &&
    order?.tiempoTranscurridoSeg !== undefined &&
    order?.tiempoTranscurridoSeg !== '' &&
    Number.isFinite(Number(order.tiempoTranscurridoSeg))
  ) {
    return formatElapsedMinSec(Number(order.tiempoTranscurridoSeg));
  }
  return order?.tiempoTranscurridoTexto || '—';
}

function getSlaPillClass(order) {
  if (
    order?.tiempoTranscurridoSeg !== null &&
    order?.tiempoTranscurridoSeg !== undefined &&
    order?.tiempoTranscurridoSeg !== '' &&
    Number.isFinite(Number(order.tiempoTranscurridoSeg))
  ) {
    return Math.max(0, Math.floor(Number(order.tiempoTranscurridoSeg))) <= SLA_LIMIT_SECONDS
      ? 'finalizacion'
      : 'danger';
  }
  if (
    order?.tiempoTranscurridoMin !== null &&
    order?.tiempoTranscurridoMin !== undefined &&
    order?.tiempoTranscurridoMin !== '' &&
    Number.isFinite(Number(order.tiempoTranscurridoMin))
  ) {
    return Number(order.tiempoTranscurridoMin) <= 15 ? 'finalizacion' : 'danger';
  }
  return 'actualizacion';
}

function isCacheFresh(apiBase, ttlMs = GESTION_CACHE_TTL_MS) {
  return (
    hasLoaded &&
    !loadError &&
    lastLoadedApiBase === apiBase &&
    Date.now() - lastLoadedAt < ttlMs
  );
}

export function invalidateOrdenesSaeGestionCache() {
  lastLoadedAt = 0;
}

export function syncOrdenesSaeGestionCountBadge(actorRole) {
  const countText = isSuperadmin(actorRole)
    ? hasLoaded
      ? String(ordersList.length)
      : '—'
    : '0';
  document.querySelectorAll?.('#gTabs [data-gcount]')?.forEach?.((el) => {
    if (el?.dataset?.gcount === 'ordenes-sae') {
      el.textContent = countText;
    }
  });
}

export function setOrdenesSaeGestionList(items) {
  ordersList = Array.isArray(items) ? [...items] : [];
  hasLoaded = true;
  lastLoadedAt = Date.now();
  lastLoadedApiBase = store.apiBaseUrl;
  loadError = '';
  syncOrdenesSaeGestionCountBadge();
}

export function getOrdenesSaeGestionList() {
  return [...ordersList];
}

export function resetOrdenesSaeGestionState() {
  ordersList = [];
  hasLoaded = false;
  lastLoadedAt = 0;
  lastLoadedApiBase = '';
  isLoading = false;
  loadError = '';
  isDeleting = false;
  syncOrdenesSaeGestionCountBadge('');
}

export function renderOrdenesSaeGestion(actorRole) {
  const listEl = $('gList');
  if (!isSuperadmin(actorRole)) {
    syncOrdenesSaeGestionCountBadge(actorRole);
    if (listEl) {
      listEl.innerHTML =
        '<div class="empty">No tienes permisos para gestionar el historial de órdenes SAE.</div>';
    }
    return;
  }

  syncOrdenesSaeGestionCountBadge(actorRole);

  const titleEl = $('gSectionTitle');
  if (titleEl) titleEl.textContent = 'Historial SAE';

  const subtitleEl = $('gSectionSubtitle');
  if (subtitleEl) {
    subtitleEl.textContent = `${ordersList.length} ${ordersList.length === 1 ? 'orden guardada' : 'órdenes guardadas'}`;
  }

  const searchInput = $('gSearch');
  if (searchInput) {
    searchInput.placeholder = 'Buscar orden SAE por número, abonado, cliente, analista o tipo...';
  }

  if (!listEl) return;

  if (isLoading && !ordersList.length) {
    listEl.innerHTML = '<div class="empty">Cargando órdenes SAE guardadas…</div>';
    return;
  }

  if (loadError && !ordersList.length) {
    listEl.innerHTML = `<div class="empty">${escapeHtml(loadError)}</div>`;
    return;
  }

  const query = normalizeSearchText(searchInput?.value || '');
  const filtered = query
    ? ordersList.filter((order) => {
        const haystack = normalizeSearchText(
          [
            order.nroOrden,
            order.idOrden,
            order.nroContrato,
            order.cliente,
            order.tipoOrden,
            order.detalleTipoOrden,
            order.grupoTrabajo,
            order.analistaNombre,
            order.loginFinalizacion,
            order.observacion,
          ]
            .filter(Boolean)
            .join(' ')
        );
        return haystack.includes(query);
      })
    : ordersList;

  if (!filtered.length) {
    const emptyMsg =
      ordersList.length === 0
        ? 'No hay órdenes SAE guardadas en el historial.'
        : 'No se encontraron órdenes SAE con esa búsqueda.';
    listEl.innerHTML = `<div class="empty">${escapeHtml(emptyMsg)}</div>`;
    return;
  }

  const head = `<div class="gestion-head">
    <span>Orden</span>
    <span>Detalle / Duración</span>
    <span>Acciones</span>
  </div>`;

  const rowsHtml = filtered
    .map((order) => {
      const id = Number(order?.id ?? 0);
      const safeId = escapeHtml(id);
      const orderNum = order?.nroOrden || order?.idOrden || `#${id}`;
      const tipoLabel =
        [order?.tipoOrden, order?.detalleTipoOrden].filter(Boolean).join(' · ') || 'Orden técnica SAE';
      const analistaLabel = order?.analistaNombre || order?.loginFinalizacion || 'Sin asignar';
      const finDate = [order?.fechaFinalizacion, order?.horaFinalizacion].filter(Boolean).join(' ');
      const infoLine = [
        order?.nroContrato ? `Abonado: ${order.nroContrato}` : '',
        order?.cliente || '',
        `Analista: ${analistaLabel}`,
        finDate ? `Fin: ${finDate}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      const obsLine = order?.observacion || '';
      const elapsedText = getOrderElapsedText(order);
      const slaClass = getSlaPillClass(order);

      return `<div class="gestion-row gestion-rem-row" data-os-gestion-id="${safeId}">
        <div class="gestion-id">${escapeHtml(orderNum)}</div>
        <div class="gestion-rem-content">
          <div class="gestion-main">
            <span class="gestion-label">${escapeHtml(tipoLabel)}</span>
            <span class="status-pill ${escapeHtml(slaClass)}"><span class="status-dot"></span><span>${escapeHtml(elapsedText)}</span></span>
          </div>
          ${infoLine ? `<div class="gestion-rem-sub">${escapeHtml(infoLine)}</div>` : ''}
          ${obsLine ? `<div class="gestion-rem-sub">${escapeHtml(obsLine)}</div>` : ''}
        </div>
        <div class="row-actions">
          <button type="button" class="btn-action btn-danger" data-os-gestion-delete="${safeId}">
            ${renderIcon('trash', 'icon-xs')}Eliminar
          </button>
        </div>
      </div>`;
    })
    .join('');

  const footer = `<div class="panel-footer"><span>Mostrando <b>${filtered.length}</b> de <b>${ordersList.length}</b></span></div>`;
  listEl.innerHTML = head + rowsHtml + footer;
}

export async function loadOrdenesSaeGestion(
  actorRole,
  { force = true, ttlMs = GESTION_CACHE_TTL_MS } = {}
) {
  if (!isSuperadmin(actorRole)) {
    return { ok: false, error: 'FORBIDDEN' };
  }

  const requestApiBase = store.apiBaseUrl;
  if (!force && (isLoading || isCacheFresh(requestApiBase, ttlMs))) {
    return { ok: true, data: getOrdenesSaeGestionList(), cached: true };
  }
  isLoading = true;
  loadError = '';
  if (isOrdenesSaeTabActive() && !ordersList.length) {
    renderOrdenesSaeGestion(actorRole);
  }

  try {
    const res = await fetchOrdenesSae(requestApiBase, { limit: 500 });
    if (store.apiBaseUrl !== requestApiBase) {
      return { ok: false, error: 'API base changed' };
    }
    setOrdenesSaeGestionList(res?.data || []);
    if (isOrdenesSaeTabActive()) {
      renderOrdenesSaeGestion(actorRole);
    }
    return { ok: true, data: getOrdenesSaeGestionList() };
  } catch (err) {
    if (err?.status === 401) {
      onUnauthorizedHandler?.(err);
      return { ok: false, error: err?.message || 'Sesión expirada' };
    }
    loadError = err?.message || 'No se pudieron cargar las órdenes SAE';
    if (isOrdenesSaeTabActive()) {
      renderOrdenesSaeGestion(actorRole);
    }
    return { ok: false, error: loadError };
  } finally {
    isLoading = false;
  }
}

async function handleDeleteOrdenSae(orderId, actorRole) {
  if (isDeleting) return;
  if (!isSuperadmin(actorRole)) {
    showToast('No tienes permisos para eliminar órdenes SAE', 'alert-triangle');
    return;
  }

  const numericId = Number(orderId);
  const item = ordersList.find((entry) => Number(entry?.id) === numericId);
  if (!item) return;

  const label = item.nroOrden || item.idOrden || `#${numericId}`;
  const confirmed = confirm(
    `¿Eliminar permanentemente la orden SAE ${label} del historial?\n\nEsta acción no se puede deshacer.`
  );
  if (!confirmed) return;

  isDeleting = true;
  try {
    await deleteOrdenSae(store.apiBaseUrl, numericId);
    ordersList = ordersList.filter((entry) => Number(entry?.id) !== numericId);
    lastLoadedAt = Date.now();
    lastLoadedApiBase = store.apiBaseUrl;
    syncOrdenesSaeGestionCountBadge(actorRole);
    if (isOrdenesSaeTabActive()) {
      renderOrdenesSaeGestion(actorRole);
    }
    showToast('Orden SAE eliminada', 'check-circle');
    await onOrdenesChangedHandler?.();
  } catch (err) {
    if (err?.status === 401) {
      onUnauthorizedHandler?.(err);
      return;
    }
    showToast(err?.message || 'Error al eliminar la orden SAE', 'alert-triangle');
  } finally {
    isDeleting = false;
  }
}

export function initOrdenesSaeGestion({
  getRole = null,
  onOrdenesChanged = null,
  onUnauthorized = null,
} = {}) {
  getRoleHandler = typeof getRole === 'function' ? getRole : null;
  onOrdenesChangedHandler = typeof onOrdenesChanged === 'function' ? onOrdenesChanged : null;
  onUnauthorizedHandler = typeof onUnauthorized === 'function' ? onUnauthorized : null;

  bindOnce($('gList'), 'click', (event) => {
    const delBtn = event.target?.closest?.('[data-os-gestion-delete]');
    if (delBtn) {
      return handleDeleteOrdenSae(delBtn.dataset.osGestionDelete);
    }
  });

  syncOrdenesSaeGestionCountBadge();
}
