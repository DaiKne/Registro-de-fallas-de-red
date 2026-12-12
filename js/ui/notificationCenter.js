import { escapeHtml } from '../domain/formatters.js';
import { syncAppBadgeAndTitle } from '../services/backgroundKeepAlive.js';
import { $ } from './dom.js';

const MAX_ADMINOLT_ALERTS = 40;
const MAX_RENDERED_ITEMS_PER_SOURCE = 25;

let nocOrders = [];
let adminOltAlerts = [];

function getOrderKey(order) {
  return String(order?.idOrden || order?.nroOrden || '').trim();
}

function getSlaStatusClass(sla) {
  if (sla === 'ok') return 'finalizacion';
  if (sla === 'warning') return 'inicio';
  if (sla === 'danger') return 'danger';
  return 'actualizacion';
}

function getAdminOltDotClass(nextStatusCode) {
  if (nextStatusCode === 'online') return 'finalizacion';
  if (nextStatusCode === 'offline') return 'danger';
  return '';
}

function normalizeAdminOltAlert(change) {
  const itemKey = String(change?.itemKey || '').trim();
  const explicitId = String(change?.id || '').trim();
  if (!explicitId && !itemKey) {
    return null;
  }

  const prevStatusCode = String(change?.prevStatusCode || '').trim();
  const nextStatusCode = String(change?.nextStatusCode || '').trim();
  const id = explicitId || `${itemKey}:${prevStatusCode}->${nextStatusCode}`;

  return {
    id,
    itemKey,
    kind: String(change?.kind || 'olt').trim(),
    name: String(change?.name || itemKey || 'Equipo').trim(),
    prevStatusCode,
    prevStatusLabel: String(
      change?.prevStatusLabel || prevStatusCode || 'Desconocido'
    ).trim(),
    nextStatusCode,
    nextStatusLabel: String(
      change?.nextStatusLabel || nextStatusCode || 'Desconocido'
    ).trim(),
    createdAt: String(change?.createdAt || new Date().toISOString()),
  };
}

function renderAdminOltAlertItem(alert) {
  const dotClass = getAdminOltDotClass(alert.nextStatusCode);
  const dotClassAttr = dotClass ? ` ${dotClass}` : '';
  return `<button type="button" class="notif-item" data-notif-adminolt="${escapeHtml(alert.id)}">
        <span class="notif-item-dot${dotClassAttr}"></span>
        <span class="notif-item-body">
          <div class="notif-item-title">${escapeHtml(`AdminOLT · ${alert.name}`)}</div>
          <div class="notif-item-sub">${escapeHtml(`${alert.prevStatusLabel} → ${alert.nextStatusLabel}`)}</div>
        </span>
      </button>`;
}

function renderNocOrderItem(order) {
  const key = escapeHtml(getOrderKey(order));
  const dotClass = getSlaStatusClass(order.sla);
  const title = `${order.nroOrden || '—'} · ${order.cliente || order.nroContrato || 'Orden NOC'}`;
  const sub = [order.grupoTrabajo || 'Sin asignar', order.tipoOrden, order.observacion]
    .filter(Boolean)
    .join(' · ');
  return `<button type="button" class="notif-item" data-notif-order="${key}">
        <span class="notif-item-dot ${dotClass}"></span>
        <span class="notif-item-body">
          <div class="notif-item-title">${escapeHtml(title)}</div>
          <div class="notif-item-sub">${escapeHtml(sub || 'Nueva orden asignada al NOC')}</div>
        </span>
      </button>`;
}

/**
 * Sets the unread SAE NOC orders list and refreshes the unified notification center.
 */
export function setNocUnreadOrders(orders) {
  nocOrders = Array.isArray(orders) ? [...orders] : [];
  renderNotificationCenter();
}

/**
 * Prepends and deduplicates AdminOLT state-change alerts (capped at 40 items) and re-renders.
 */
export function addAdminOltAlerts(changes = []) {
  if (!Array.isArray(changes) || changes.length === 0) {
    renderNotificationCenter();
    return;
  }

  const incoming = [];
  const incomingIds = new Set();
  for (const raw of changes) {
    const alert = normalizeAdminOltAlert(raw);
    if (!alert || incomingIds.has(alert.id)) {
      continue;
    }
    incomingIds.add(alert.id);
    incoming.push(alert);
  }

  if (incoming.length > 0) {
    const remaining = adminOltAlerts.filter((a) => !incomingIds.has(a.id));
    adminOltAlerts = [...incoming, ...remaining].slice(0, MAX_ADMINOLT_ALERTS);
  }

  renderNotificationCenter();
}

/**
 * Removes a single unread AdminOLT alert by id and refreshes the notification center.
 */
export function dismissAdminOltAlert(alertId) {
  const cleanId = String(alertId ?? '').trim();
  adminOltAlerts = adminOltAlerts.filter((a) => a.id !== cleanId);
  renderNotificationCenter();
}

/**
 * Clears all unread notifications across both SAE NOC orders and AdminOLT alerts.
 */
export function clearAllUnreadNotifications() {
  nocOrders = [];
  adminOltAlerts = [];
  renderNotificationCenter();
}

/**
 * Returns a shallow copy of current unread SAE NOC orders.
 */
export function getNocUnreadOrdersList() {
  return [...nocOrders];
}

/**
 * Returns a shallow copy of current unread AdminOLT alerts.
 */
export function getAdminOltUnreadAlerts() {
  return [...adminOltAlerts];
}

/**
 * Renders the unified topbar notification bell badge, clear button, list, and document title/badge.
 */
export function renderNotificationCenter() {
  const badge = $('nocNotifBadge');
  const clearBtn = $('btnNocNotifClear');
  const listEl = $('nocNotifList');
  const totalCount = nocOrders.length + adminOltAlerts.length;

  syncAppBadgeAndTitle(totalCount);

  if (badge) {
    badge.textContent = String(totalCount);
    badge.classList.toggle('is-hidden', totalCount === 0);
  }
  if (clearBtn) {
    clearBtn.classList.toggle('is-hidden', totalCount === 0);
  }
  if (!listEl) return;

  if (totalCount === 0) {
    listEl.innerHTML = '<div class="notif-empty">Sin órdenes nuevas por ahora.</div>';
    return;
  }

  const adminHtml = adminOltAlerts
    .slice(0, MAX_RENDERED_ITEMS_PER_SOURCE)
    .map(renderAdminOltAlertItem)
    .join('');
  const ordersHtml = nocOrders
    .slice(0, MAX_RENDERED_ITEMS_PER_SOURCE)
    .map(renderNocOrderItem)
    .join('');

  listEl.innerHTML = `${adminHtml}${ordersHtml}`;
}

/**
 * Resets both unread lists and renders the empty notification center state.
 */
export function resetNotificationCenterState() {
  nocOrders = [];
  adminOltAlerts = [];
  renderNotificationCenter();
}
