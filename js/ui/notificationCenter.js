import { escapeHtml } from '../domain/formatters.js';
import { syncAppBadgeAndTitle } from '../services/backgroundKeepAlive.js';
import { $ } from './dom.js';

const MAX_ADMINOLT_ALERTS = 40;
const MAX_SMARTOLT_ALERTS = 40;
const MAX_OPERACIONES_ALERTS = 40;
const MAX_RENDERED_ITEMS_PER_SOURCE = 25;

let nocOrders = [];
let adminOltAlerts = [];
let smartOltAlerts = [];
let operacionesAlerts = [];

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

function getSmartOltDotClass(alert) {
  if (alert.kind === 'los') return 'danger';
  if (alert.kind === 'partial_los') return 'inicio';
  if (alert.nextStatusCode === 'online') return 'finalizacion';
  if (alert.nextStatusCode === 'power_fail') return 'inicio';
  if (alert.nextStatusCode === 'offline' || alert.nextStatusCode === 'los') return 'danger';
  return '';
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

function renderSmartOltAlertItem(alert) {
  const dotClass = getSmartOltDotClass(alert);
  const dotClassAttr = dotClass ? ` ${dotClass}` : '';
  const isLos = alert.kind === 'los' || alert.kind === 'partial_los';
  const sub = isLos
    ? alert.nextStatusLabel
    : `${alert.prevStatusLabel} → ${alert.nextStatusLabel}`;
  return `<button type="button" class="notif-item" data-notif-smartolt="${escapeHtml(alert.id)}">
        <span class="notif-item-dot${dotClassAttr}"></span>
        <span class="notif-item-body">
          <div class="notif-item-title">${escapeHtml(`SmartOLT · ${alert.name}`)}</div>
          <div class="notif-item-sub">${escapeHtml(sub)}</div>
        </span>
      </button>`;
}

function getOperacionesDotClass(tipo) {
  if (tipo === 'operaciones_finalizada') return 'finalizacion';
  if (tipo === 'operaciones_recibida') return 'actualizacion';
  return 'inicio';
}

function normalizeOperacionesAlert(raw) {
  const idNum = Number(raw?.id ?? 0);
  const derivacionId = Number(raw?.derivacionId ?? raw?.payload?.derivacionId ?? 0);
  const explicitId = String(raw?.id ?? '').trim();
  if (!explicitId && derivacionId <= 0) {
    return null;
  }
  const id = idNum > 0 ? String(idNum) : explicitId || `op:${derivacionId}:${raw?.tipo || 'upd'}`;
  return {
    id,
    tipo: String(raw?.tipo || 'operaciones_actualizacion').trim(),
    titulo: String(raw?.titulo || 'Actualización de Operaciones').trim(),
    mensaje: String(raw?.mensaje || 'Operaciones actualizó una orden remitida').trim(),
    derivacionId: derivacionId > 0 ? derivacionId : 0,
    correlativo: String(raw?.correlativo || raw?.payload?.correlativo || '').trim(),
    actorNombre: String(raw?.actorNombre || raw?.payload?.actorNombre || '').trim(),
    createdAt: String(raw?.createdAt || new Date().toISOString()),
  };
}

function renderOperacionesAlertItem(alert) {
  const dotClass = getOperacionesDotClass(alert.tipo);
  const timeMatch = String(alert.createdAt || '').match(/\b(\d{2}:\d{2})(?::\d{2})?\b/);
  const subText = timeMatch ? `${timeMatch[1]} · ${alert.mensaje}` : alert.mensaje;
  return `<button type="button" class="notif-item" data-notif-operaciones="${escapeHtml(alert.id)}" data-derivacion-id="${Number(alert.derivacionId || 0)}">
        <span class="notif-item-dot ${dotClass}"></span>
        <span class="notif-item-body">
          <div class="notif-item-title">${escapeHtml(alert.titulo)}</div>
          <div class="notif-item-sub">${escapeHtml(subText)}</div>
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
 * Prepends and deduplicates alert list (capped at maxAlerts) and returns updated array.
 */
function mergeAlertList(currentAlerts, changes, maxAlerts) {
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
  if (incoming.length === 0) return currentAlerts;
  const remaining = currentAlerts.filter((a) => !incomingIds.has(a.id));
  return [...incoming, ...remaining].slice(0, maxAlerts);
}

/**
 * Prepends and deduplicates AdminOLT state-change alerts (capped at 40 items) and re-renders.
 */
export function addAdminOltAlerts(changes = []) {
  if (!Array.isArray(changes) || changes.length === 0) {
    renderNotificationCenter();
    return;
  }

  adminOltAlerts = mergeAlertList(adminOltAlerts, changes, MAX_ADMINOLT_ALERTS);
  renderNotificationCenter();
}

/**
 * Prepends and deduplicates SmartOLT alerts (capped at 40 items) and re-renders.
 */
export function addSmartOltAlerts(changes = []) {
  if (!Array.isArray(changes) || changes.length === 0) {
    renderNotificationCenter();
    return;
  }

  smartOltAlerts = mergeAlertList(smartOltAlerts, changes, MAX_SMARTOLT_ALERTS);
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
 * Removes a single unread SmartOLT alert by id and refreshes the notification center.
 */
export function dismissSmartOltAlert(alertId) {
  const cleanId = String(alertId ?? '').trim();
  smartOltAlerts = smartOltAlerts.filter((a) => a.id !== cleanId);
  renderNotificationCenter();
}

/**
 * Prepends and deduplicates Operaciones -> NOC alerts (capped at 40 items) and re-renders.
 */
export function addOperacionesAlerts(alerts = []) {
  if (!Array.isArray(alerts) || alerts.length === 0) {
    renderNotificationCenter();
    return;
  }
  const incoming = [];
  const incomingIds = new Set();
  for (const raw of alerts) {
    const item = normalizeOperacionesAlert(raw);
    if (!item || incomingIds.has(item.id)) continue;
    incomingIds.add(item.id);
    incoming.push(item);
  }
  if (incoming.length === 0) {
    renderNotificationCenter();
    return;
  }
  const remaining = operacionesAlerts.filter((a) => !incomingIds.has(a.id));
  operacionesAlerts = [...incoming, ...remaining].slice(0, MAX_OPERACIONES_ALERTS);
  renderNotificationCenter();
}

/**
 * Removes a single unread Operaciones alert by id and refreshes the notification center.
 */
export function dismissOperacionesAlert(alertId) {
  const cleanId = String(alertId ?? '').trim();
  operacionesAlerts = operacionesAlerts.filter((a) => a.id !== cleanId);
  renderNotificationCenter();
}

/**
 * Returns a shallow copy of current unread Operaciones -> NOC alerts.
 */
export function getOperacionesUnreadAlerts() {
  return [...operacionesAlerts];
}

/**
 * Clears all unread notifications across SAE NOC orders, Operaciones, AdminOLT, and SmartOLT alerts.
 */
export function clearAllUnreadNotifications() {
  nocOrders = [];
  operacionesAlerts = [];
  adminOltAlerts = [];
  smartOltAlerts = [];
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
 * Returns a shallow copy of current unread SmartOLT alerts.
 */
export function getSmartOltUnreadAlerts() {
  return [...smartOltAlerts];
}

/**
 * Renders the unified topbar notification bell badge, clear button, list, and document title/badge.
 */
export function renderNotificationCenter() {
  const badge = $('nocNotifBadge');
  const clearBtn = $('btnNocNotifClear');
  const listEl = $('nocNotifList');
  const totalCount =
    nocOrders.length +
    operacionesAlerts.length +
    adminOltAlerts.length +
    smartOltAlerts.length;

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

  const operacionesHtml = operacionesAlerts
    .slice(0, MAX_RENDERED_ITEMS_PER_SOURCE)
    .map(renderOperacionesAlertItem)
    .join('');
  const smartOltHtml = smartOltAlerts
    .slice(0, MAX_RENDERED_ITEMS_PER_SOURCE)
    .map(renderSmartOltAlertItem)
    .join('');
  const adminHtml = adminOltAlerts
    .slice(0, MAX_RENDERED_ITEMS_PER_SOURCE)
    .map(renderAdminOltAlertItem)
    .join('');
  const ordersHtml = nocOrders
    .slice(0, MAX_RENDERED_ITEMS_PER_SOURCE)
    .map(renderNocOrderItem)
    .join('');

  listEl.innerHTML = `${operacionesHtml}${smartOltHtml}${adminHtml}${ordersHtml}`;
}

/**
 * Resets all unread lists and renders the empty notification center state.
 */
export function resetNotificationCenterState() {
  nocOrders = [];
  operacionesAlerts = [];
  adminOltAlerts = [];
  smartOltAlerts = [];
  renderNotificationCenter();
}
