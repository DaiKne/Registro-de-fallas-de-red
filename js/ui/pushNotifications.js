import { STORAGE_KEY } from '../config.js';
import { buildAdminOltChangeFingerprint } from '../domain/adminOlt.js';
import { buildSmartOltChangeFingerprint } from '../domain/smartOlt.js';
import { fetchPushPublicKey, subscribePush, unsubscribePush } from '../services/api.js';
import { store } from '../state/store.js';
import { $, showToast } from './dom.js';

const PUSH_STORAGE_KEY = `${STORAGE_KEY}_push_enabled`;

let enabledPreference = false;
let activeMode = 'off';
let activeEndpoint = '';
let swRegistration = null;
let onNotificationClickFn = null;
let onPushReceivedFn = null;
let docMessageBound = false;
let envOverride = {};

function getNotificationApi() {
  if (Object.prototype.hasOwnProperty.call(envOverride, 'Notification')) {
    return envOverride.Notification;
  }
  return typeof globalThis.Notification === 'function' ? globalThis.Notification : null;
}

function getNavigatorApi() {
  if (Object.prototype.hasOwnProperty.call(envOverride, 'navigator')) {
    return envOverride.navigator;
  }
  return typeof globalThis.navigator !== 'undefined' ? globalThis.navigator : null;
}

function getWindowApi() {
  if (Object.prototype.hasOwnProperty.call(envOverride, 'window')) {
    return envOverride.window;
  }
  return typeof globalThis.window !== 'undefined' ? globalThis.window : null;
}

function getFetchApi() {
  if (typeof envOverride.fetchImpl === 'function') {
    return envOverride.fetchImpl;
  }
  return globalThis.fetch;
}

function readStoredPreference() {
  try {
    return localStorage.getItem(PUSH_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeStoredPreference(enabled) {
  try {
    localStorage.setItem(PUSH_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function urlBase64ToUint8Array(base64String) {
  const clean = String(base64String ?? '').trim();
  const padding = '='.repeat((4 - (clean.length % 4)) % 4);
  const base64 = (clean + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function getActivePushEndpoint() {
  return activeEndpoint;
}

export function getPushState() {
  const NotificationApi = getNotificationApi();
  const supported = Boolean(NotificationApi);
  const permission = supported ? String(NotificationApi.permission || 'default') : 'unsupported';

  let mode = activeMode;
  if (!supported) {
    mode = 'unsupported';
  } else if (permission === 'denied') {
    mode = 'denied';
  } else if (!enabledPreference || permission !== 'granted') {
    mode = 'off';
  } else if (mode !== 'web-push' && mode !== 'local') {
    mode = 'local';
  }

  return {
    supported,
    permission,
    enabled: Boolean(supported && enabledPreference && permission === 'granted'),
    mode,
    endpoint: activeEndpoint,
  };
}

export function renderPushStatus() {
  const statusEl = $('pushStatusText');
  const btnEl = $('btnPushToggle');
  const state = getPushState();

  if (statusEl) {
    if (!state.supported) {
      statusEl.textContent = 'No compatible';
    } else if (state.permission === 'denied') {
      statusEl.textContent = 'Bloqueadas en navegador';
    } else if (!state.enabled) {
      statusEl.textContent = 'Desactivadas';
    } else if (state.mode === 'web-push') {
      statusEl.textContent = 'Activas (2° plano)';
    } else {
      statusEl.textContent = 'Activas (navegador)';
    }
  }

  if (btnEl) {
    btnEl.disabled = !state.supported || state.permission === 'denied';
    btnEl.textContent = state.enabled ? 'Desactivar' : 'Activar';
    btnEl.setAttribute('aria-pressed', String(state.enabled));
    btnEl.classList.toggle('active', state.enabled);
  }
}

async function ensureServiceWorkerRegistration() {
  const nav = getNavigatorApi();
  if (!nav?.serviceWorker || typeof nav.serviceWorker.register !== 'function') {
    return null;
  }

  if (swRegistration) {
    return swRegistration;
  }

  try {
    const reg = await nav.serviceWorker.register('./sw.js');
    swRegistration = reg;
    return reg;
  } catch {
    return null;
  }
}

async function syncWebPushSubscription() {
  const NotificationApi = getNotificationApi();
  if (!NotificationApi || NotificationApi.permission !== 'granted') {
    activeMode = 'off';
    activeEndpoint = '';
    return 'off';
  }

  const fetchImpl = getFetchApi();
  const keyInfo = await fetchPushPublicKey(store.apiBaseUrl, fetchImpl);
  if (!keyInfo.configured || !keyInfo.publicKey) {
    activeMode = 'local';
    activeEndpoint = '';
    return 'local';
  }

  const reg = await ensureServiceWorkerRegistration();
  if (!reg?.pushManager || typeof reg.pushManager.subscribe !== 'function') {
    activeMode = 'local';
    activeEndpoint = '';
    return 'local';
  }

  try {
    let sub =
      typeof reg.pushManager.getSubscription === 'function'
        ? await reg.pushManager.getSubscription()
        : null;

    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(keyInfo.publicKey),
      });
    }

    const subJson = typeof sub?.toJSON === 'function' ? sub.toJSON() : sub;
    if (!subJson?.endpoint || !subJson?.keys?.p256dh || !subJson?.keys?.auth) {
      activeMode = 'local';
      activeEndpoint = '';
      return 'local';
    }

    await subscribePush(store.apiBaseUrl, subJson, fetchImpl);
    activeMode = 'web-push';
    activeEndpoint = String(subJson.endpoint);
    return 'web-push';
  } catch {
    activeMode = 'local';
    activeEndpoint = '';
    return 'local';
  }
}

export async function enablePushNotifications({ silent = false } = {}) {
  const NotificationApi = getNotificationApi();
  if (!NotificationApi) {
    if (!silent) {
      showToast('Este navegador no soporta notificaciones Push', 'alert-triangle');
    }
    renderPushStatus();
    return getPushState();
  }

  let permission = NotificationApi.permission;
  if (permission === 'default' && typeof NotificationApi.requestPermission === 'function') {
    permission = await NotificationApi.requestPermission();
  }

  if (permission !== 'granted') {
    enabledPreference = false;
    activeMode = permission === 'denied' ? 'denied' : 'off';
    activeEndpoint = '';
    writeStoredPreference(false);
    renderPushStatus();
    if (!silent) {
      showToast('Permiso de notificaciones denegado', 'alert-triangle');
    }
    return getPushState();
  }

  enabledPreference = true;
  writeStoredPreference(true);
  const mode = await syncWebPushSubscription();
  renderPushStatus();

  if (!silent) {
    showToast(
      mode === 'web-push'
        ? 'Notificaciones Push activadas (segundo plano)'
        : 'Notificaciones de escritorio activadas',
      'bell'
    );
  }
  return getPushState();
}

export async function disablePushNotifications({ silent = false } = {}) {
  enabledPreference = false;
  writeStoredPreference(false);

  const fetchImpl = getFetchApi();
  const prevEndpoint = activeEndpoint;

  try {
    const reg = swRegistration || (await ensureServiceWorkerRegistration());
    const sub =
      reg?.pushManager && typeof reg.pushManager.getSubscription === 'function'
        ? await reg.pushManager.getSubscription()
        : null;
    const subEndpoint = sub?.endpoint || prevEndpoint;
    if (sub && typeof sub.unsubscribe === 'function') {
      await sub.unsubscribe().catch(() => {});
    }
    if (subEndpoint) {
      await unsubscribePush(store.apiBaseUrl, subEndpoint, fetchImpl).catch(() => {});
    }
  } catch {
    // Ignore unsubscribe errors when offline
  }

  activeMode = 'off';
  activeEndpoint = '';
  renderPushStatus();
  if (!silent) {
    showToast('Notificaciones Push desactivadas', 'bell');
  }
  return getPushState();
}

export async function togglePushNotifications() {
  if (getPushState().enabled) {
    return disablePushNotifications();
  }
  return enablePushNotifications();
}

export async function notifyPush({ title, body, tag, data = {} } = {}) {
  const state = getPushState();
  if (!state.enabled) return false;

  const NotificationApi = getNotificationApi();
  if (!NotificationApi) return false;

  const cleanTitle = String(title || 'NOC Wave');
  const cleanBody = String(body || '');
  const options = {
    body: cleanBody,
    tag: tag ? String(tag) : undefined,
    data,
  };

  if (swRegistration && typeof swRegistration.showNotification === 'function') {
    try {
      await swRegistration.showNotification(cleanTitle, options);
      return true;
    } catch {
      // Fall back to window Notification constructor
    }
  }

  try {
    const instance = new NotificationApi(cleanTitle, options);
    instance.onclick = () => {
      try {
        getWindowApi()?.focus?.();
      } catch {
        // ignore focus error
      }
      if (typeof instance.close === 'function') {
        instance.close();
      }
      onNotificationClickFn?.(data);
    };
    return true;
  } catch {
    return false;
  }
}

export function notifyEventsPush(_nuevas = []) {
  return Promise.resolve(false);
}

export function notifyNocOrdersPush(newOrders = []) {
  if (!Array.isArray(newOrders) || newOrders.length === 0) return Promise.resolve(false);
  const latest = newOrders[0];
  const orderId = String(latest?.idOrden || latest?.nroOrden || '').trim();
  const nroOrden = String(latest?.nroOrden || latest?.idOrden || '').trim();
  const title =
    newOrders.length === 1
      ? `Nueva orden SAE: ${nroOrden || 'NOC'}`
      : `${newOrders.length} nuevas órdenes SAE`;

  const body =
    newOrders.length === 1
      ? [latest?.cliente || latest?.nroContrato, latest?.grupoTrabajo, latest?.tipoOrden]
          .filter(Boolean)
          .join(' · ') || 'Nueva orden técnica asignada al NOC'
      : `Última: ${nroOrden || 'Orden NOC'} · ${latest?.cliente || latest?.grupoTrabajo || 'NOC'}`;

  return notifyPush({
    title,
    body,
    tag: `noc-order-${orderId || Date.now()}`,
    data: {
      type: 'noc-order',
      orderId,
    },
  });
}

function formatAdminOltChangeParts(change) {
  return {
    name: String(change?.name || change?.itemKey || 'Equipo').trim(),
    prev: String(change?.prevStatusLabel || change?.prevStatusCode || 'Desconocido').trim(),
    next: String(change?.nextStatusLabel || change?.nextStatusCode || 'Desconocido').trim(),
  };
}

/**
 * Sends a browser/SW push notification summarizing one or more AdminOLT state changes.
 */
export function notifyAdminOltChangesPush(changes = []) {
  if (!Array.isArray(changes) || changes.length === 0) {
    return Promise.resolve(false);
  }

  let title = '';
  let body = '';

  if (changes.length === 1) {
    const { name, prev, next } = formatAdminOltChangeParts(changes[0]);
    title = `AdminOLT · ${name}`;
    body = `${prev} → ${next}`;
  } else {
    title = `AdminOLT: ${changes.length} cambios de estado`;
    const preview = changes
      .slice(0, 3)
      .map((change) => {
        const { name, prev, next } = formatAdminOltChangeParts(change);
        return `${name} (${prev} → ${next})`;
      })
      .join(', ');
    const extra = changes.length > 3 ? `, +${changes.length - 3} más` : '';
    body = `${preview}${extra}`;
  }

  return notifyPush({
    title,
    body,
    tag: `adminolt-change-${buildAdminOltChangeFingerprint(changes)}`,
    data: {
      type: 'adminolt',
      itemKey: String(changes[0]?.itemKey || ''),
      url: '/#open=adminolt',
    },
  });
}

function formatSmartOltChangeParts(change) {
  const kind = String(change?.kind || '').trim();
  const isLos = kind === 'los' || kind === 'partial_los';
  const defaultLos = kind === 'los' ? 'LOS Total' : 'LOS Parcial';
  return {
    isLos,
    name: String(change?.name || change?.itemKey || 'SmartOLT').trim(),
    prev: String(change?.prevStatusLabel || change?.prevStatusCode || 'Desconocido').trim(),
    next:
      String(change?.nextStatusLabel || change?.nextStatusCode || '').trim() ||
      (isLos ? defaultLos : 'Desconocido'),
  };
}

/**
 * Sends a browser/SW push notification summarizing one or more SmartOLT alerts or state changes.
 */
export function notifySmartOltChangesPush(changes = []) {
  if (!Array.isArray(changes) || changes.length === 0) {
    return Promise.resolve(false);
  }

  let title = '';
  let body = '';

  if (changes.length === 1) {
    const { isLos, name, prev, next } = formatSmartOltChangeParts(changes[0]);
    if (isLos) {
      title = `SmartOLT · ${next}`;
      body = name;
    } else {
      title = `SmartOLT · ${name}`;
      body = `${prev} → ${next}`;
    }
  } else {
    title = `SmartOLT: ${changes.length} alertas de estado`;
    const preview = changes
      .slice(0, 3)
      .map((change) => {
        const { isLos, name, prev, next } = formatSmartOltChangeParts(change);
        return isLos ? `${next}: ${name}` : `${name} (${prev} → ${next})`;
      })
      .join(', ');
    const extra = changes.length > 3 ? `, +${changes.length - 3} más` : '';
    body = `${preview}${extra}`;
  }

  return notifyPush({
    title,
    body,
    tag: `smartolt-change-${buildSmartOltChangeFingerprint(changes)}`,
    data: {
      type: 'smartolt',
      page: 'smartolt',
      itemKey: String(changes[0]?.itemKey || ''),
      url: '/#open=smartolt',
    },
  });
}

function bindServiceWorkerMessages() {
  const nav = getNavigatorApi();
  const swContainer = nav?.serviceWorker;
  if (!swContainer || typeof swContainer.addEventListener !== 'function') return;

  if (docMessageBound && !envOverride.navigator) return;
  if (!envOverride.navigator) {
    docMessageBound = true;
  }

  swContainer.addEventListener('message', (event) => {
    const msg = event?.data;
    if (msg?.type === 'NOC_PUSH_CLICK') {
      onNotificationClickFn?.(msg.data || {});
    } else if (msg?.type === 'NOC_PUSH_RECEIVED') {
      onPushReceivedFn?.(msg.data || {});
    }
  });
}

export function initPushNotifications({
  onNotificationClick = null,
  onPushReceived = null,
  envOverrides = {},
} = {}) {
  envOverride = envOverrides && typeof envOverrides === 'object' ? envOverrides : {};
  onNotificationClickFn = typeof onNotificationClick === 'function' ? onNotificationClick : null;
  onPushReceivedFn = typeof onPushReceived === 'function' ? onPushReceived : null;
  enabledPreference = readStoredPreference();
  activeMode = 'off';
  activeEndpoint = '';
  swRegistration = null;

  $('btnPushToggle')?.addEventListener('click', () => {
    void togglePushNotifications();
  });

  bindServiceWorkerMessages();
  renderPushStatus();

  const nav = getNavigatorApi();
  if (nav?.serviceWorker && typeof nav.serviceWorker.register === 'function') {
    void ensureServiceWorkerRegistration();
  }

  const NotificationApi = getNotificationApi();
  if (enabledPreference && NotificationApi?.permission === 'granted') {
    void syncWebPushSubscription().then(() => {
      renderPushStatus();
    });
  }
}

export function resetPushNotificationsState() {
  enabledPreference = false;
  activeMode = 'off';
  activeEndpoint = '';
  swRegistration = null;
  onNotificationClickFn = null;
  onPushReceivedFn = null;
  envOverride = {};
}
