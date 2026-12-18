import { STORAGE_KEY } from '../config.js';
import { buildAdminOltChangeFingerprint } from '../domain/adminOlt.js';
import { buildSmartOltChangeFingerprint } from '../domain/smartOlt.js';
import {
  fetchPushPublicKey,
  subscribePush,
  unsubscribePush,
} from '../services/api.js';
import { store } from '../state/store.js';
import { $, showToast } from './dom.js';

const PUSH_STORAGE_KEY = `${STORAGE_KEY}_push_enabled`;
const SW_READY_TIMEOUT_MS = 8000;

let enabledPreference = false;
let activeMode = 'off';
let activeEndpoint = '';
let swRegistration = null;
let onNotificationClickFn = null;
let onPushReceivedFn = null;
let docMessageBound = false;
let docLifecycleBound = false;
let winOnlineBound = false;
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

export function isIosMobileDevice() {
  const nav = getNavigatorApi();
  if (!nav) return false;
  const ua = String(nav.userAgent || '');
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  const platform = String(nav.platform || '');
  const maxTouchPoints = Number(nav.maxTouchPoints || 0);
  return platform === 'MacIntel' && maxTouchPoints > 1;
}

export function isStandaloneDisplayMode() {
  const nav = getNavigatorApi();
  const win = getWindowApi();
  if (nav?.standalone === true) return true;
  try {
    return Boolean(win?.matchMedia?.('(display-mode: standalone)')?.matches);
  } catch {
    return false;
  }
}

function isInsecureContext() {
  const win = getWindowApi();
  return win?.isSecureContext === false;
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

function uint8ArrayToBase64Url(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function normalizeBase64Url(value) {
  return String(value ?? '').trim().replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function serializePushSubscription(sub) {
  if (!sub) return null;
  const endpoint = String(sub.endpoint ?? '').trim();
  if (!endpoint) return null;

  let p256dh = '';
  let auth = '';
  if (typeof sub.getKey === 'function') {
    try {
      const p256dhBuf = sub.getKey('p256dh');
      const authBuf = sub.getKey('auth');
      if (p256dhBuf) p256dh = uint8ArrayToBase64Url(p256dhBuf);
      if (authBuf) auth = uint8ArrayToBase64Url(authBuf);
    } catch {
      // Fallback to toJSON
    }
  }

  if ((!p256dh || !auth) && typeof sub.toJSON === 'function') {
    const json = sub.toJSON();
    if (!p256dh && json?.keys?.p256dh) p256dh = normalizeBase64Url(json.keys.p256dh);
    if (!auth && json?.keys?.auth) auth = normalizeBase64Url(json.keys.auth);
  } else if ((!p256dh || !auth) && sub?.keys) {
    if (!p256dh && sub.keys.p256dh) p256dh = normalizeBase64Url(sub.keys.p256dh);
    if (!auth && sub.keys.auth) auth = normalizeBase64Url(sub.keys.auth);
  }

  if (!p256dh || !auth) return null;
  return {
    endpoint,
    keys: { p256dh, auth },
  };
}

function isSameApplicationServerKey(sub, expectedKeyBytes) {
  const rawExisting = sub?.options?.applicationServerKey;
  if (!rawExisting || !expectedKeyBytes) return true;
  const existing = rawExisting instanceof Uint8Array ? rawExisting : new Uint8Array(rawExisting);
  if (existing.length !== expectedKeyBytes.length) return false;
  for (let i = 0; i < existing.length; i += 1) {
    if (existing[i] !== expectedKeyBytes[i]) return false;
  }
  return true;
}

export function getActivePushEndpoint() {
  return activeEndpoint;
}

export function getPushState() {
  const NotificationApi = getNotificationApi();
  const supported = Boolean(NotificationApi);
  const permission = supported ? String(NotificationApi.permission || 'default') : 'unsupported';
  const requiresIosPwa = Boolean(!supported && isIosMobileDevice() && !isStandaloneDisplayMode());
  const requiresHttps = Boolean(!supported && !requiresIosPwa && isInsecureContext());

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
    requiresIosPwa,
    requiresHttps,
  };
}

export function renderPushStatus() {
  const statusEl = $('pushStatusText');
  const btnEl = $('btnPushToggle');
  const hintEl = $('pushMobileHint');
  const state = getPushState();

  if (statusEl) {
    if (!state.supported) {
      if (state.requiresIosPwa) {
        statusEl.textContent = 'Instalar en Inicio (iOS)';
      } else if (state.requiresHttps) {
        statusEl.textContent = 'Requiere HTTPS';
      } else {
        statusEl.textContent = 'No compatible';
      }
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

  if (hintEl) {
    if (state.requiresIosPwa) {
      hintEl.textContent =
        'En iPhone/iPad: toca Compartir → "Añadir a pantalla de inicio" y abre la app desde el ícono para recibir notificaciones Push.';
      hintEl.classList.remove('is-hidden');
    } else if (state.requiresHttps) {
      hintEl.textContent =
        'Las notificaciones Push en móvil requieren abrir el panel mediante HTTPS.';
      hintEl.classList.remove('is-hidden');
    } else {
      hintEl.textContent = '';
      hintEl.classList.add('is-hidden');
    }
  }

  if (btnEl) {
    btnEl.disabled = !state.supported || state.permission === 'denied';
    btnEl.textContent = state.enabled ? 'Desactivar' : 'Activar';
    btnEl.setAttribute('aria-pressed', String(state.enabled));
    btnEl.classList.toggle('active', state.enabled);
  }
}

function isRegistrationStale(reg) {
  if (!reg) return true;
  const hasLifecycleProps =
    'installing' in reg && 'waiting' in reg && 'active' in reg;
  if (!hasLifecycleProps) return false;
  return reg.installing === null && reg.waiting === null && reg.active === null;
}

async function waitForActiveServiceWorker(swContainer, registered) {
  if (!registered || registered.active) {
    return registered;
  }
  const readyPromise = swContainer?.ready;
  if (!readyPromise || typeof readyPromise.then !== 'function') {
    return registered;
  }
  let timerId = null;
  try {
    const activeReg = await Promise.race([
      readyPromise,
      new Promise((resolve) => {
        timerId = setTimeout(() => resolve(registered), SW_READY_TIMEOUT_MS);
        if (typeof timerId?.unref === 'function') {
          timerId.unref();
        }
      }),
    ]);
    return activeReg || registered;
  } catch {
    return registered;
  } finally {
    if (timerId !== null) {
      clearTimeout(timerId);
    }
  }
}

async function ensureServiceWorkerRegistration() {
  const nav = getNavigatorApi();
  if (!nav?.serviceWorker || typeof nav.serviceWorker.register !== 'function') {
    return null;
  }

  if (swRegistration && !isRegistrationStale(swRegistration)) {
    return swRegistration;
  }

  try {
    const reg = await nav.serviceWorker.register('./sw.js');
    const resolved = await waitForActiveServiceWorker(nav.serviceWorker, reg);
    swRegistration = resolved || reg;
    return swRegistration;
  } catch {
    return null;
  }
}

function notifySwPushScope(reg, scope = 'noc') {
  const msg = { type: 'NOC_PUSH_SET_SCOPE', scope };
  try {
    reg?.active?.postMessage?.(msg);
  } catch {
    // Ignore postMessage errors
  }
  try {
    const nav = getNavigatorApi();
    const controller = nav?.serviceWorker?.controller;
    if (controller && controller !== reg?.active) {
      controller.postMessage?.(msg);
    }
  } catch {
    // Ignore postMessage errors
  }
}

async function syncWebPushSubscription() {
  if (typeof document !== 'undefined' && document.body?.classList?.contains('auth-locked')) {
    activeMode = 'off';
    activeEndpoint = '';
    return 'off';
  }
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
  notifySwPushScope(reg, 'noc');
  if (!reg?.pushManager || typeof reg.pushManager.subscribe !== 'function') {
    activeMode = 'local';
    activeEndpoint = '';
    return 'local';
  }

  try {
    const expectedKey = urlBase64ToUint8Array(keyInfo.publicKey);
    let sub =
      typeof reg.pushManager.getSubscription === 'function'
        ? await reg.pushManager.getSubscription()
        : null;

    if (sub && !isSameApplicationServerKey(sub, expectedKey)) {
      await sub.unsubscribe?.().catch(() => {});
      sub = null;
    }

    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: expectedKey,
      });
    }

    const subJson = serializePushSubscription(sub);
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
      const state = getPushState();
      if (state.requiresIosPwa) {
        showToast('En iOS añade la app a tu pantalla de inicio para activar Push', 'alert-triangle');
      } else if (state.requiresHttps) {
        showToast('Las notificaciones Push requieren HTTPS', 'alert-triangle');
      } else {
        showToast('Este navegador no soporta notificaciones Push', 'alert-triangle');
      }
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

/**
 * Unsubscribes any active Web Push subscription during logout without throwing when offline.
 */
export async function unsubscribePushOnLogout({
  fetchImpl = getFetchApi(),
  apiBaseUrl = store.apiBaseUrl,
  authToken,
} = {}) {
  const prevEndpoint = activeEndpoint;
  enabledPreference = false;
  writeStoredPreference(false);
  activeMode = 'off';
  activeEndpoint = '';
  renderPushStatus();

  try {
    const nav = getNavigatorApi();
    let reg = swRegistration;
    if (!reg && nav?.serviceWorker && typeof nav.serviceWorker.getRegistration === 'function') {
      reg = await nav.serviceWorker.getRegistration('./').catch(() => null);
    }
    const sub =
      reg?.pushManager && typeof reg.pushManager.getSubscription === 'function'
        ? await reg.pushManager.getSubscription().catch(() => null)
        : null;
    const subEndpoint = String(sub?.endpoint || prevEndpoint || '').trim();
    if (sub && typeof sub.unsubscribe === 'function') {
      await sub.unsubscribe().catch(() => {});
    }
    if (subEndpoint) {
      await unsubscribePush(apiBaseUrl, subEndpoint, fetchImpl, { authToken }).catch(() => {});
    }
  } catch {
    // Ignore unsubscribe errors when offline or unavailable
  }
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
  const baseOptions = {
    body: cleanBody,
    tag: tag ? String(tag) : undefined,
    data,
  };

  let reg = swRegistration;
  if (!reg || typeof reg.showNotification !== 'function') {
    reg = await ensureServiceWorkerRegistration();
  }

  if (reg && typeof reg.showNotification === 'function') {
    try {
      await reg.showNotification(cleanTitle, {
        ...baseOptions,
        icon: './icons/icon-192.png',
        badge: './icons/badge-96.png',
        vibrate: [200, 100, 200],
      });
      return true;
    } catch {
      // Fall back to window Notification constructor
    }
  }

  try {
    const instance = new NotificationApi(cleanTitle, baseOptions);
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

/**
 * Sends a browser/SW push notification summarizing Operaciones updates on remitted orders.
 */
export function notifyOperacionesUpdatePush(alerts = []) {
  if (!Array.isArray(alerts) || alerts.length === 0) {
    return Promise.resolve(false);
  }
  const latest = alerts[0] || {};
  const derivacionId = Number(latest?.derivacionId || latest?.payload?.derivacionId || 0);
  const title =
    alerts.length === 1
      ? String(latest.titulo || 'Actualización de Operaciones')
      : `Operaciones: ${alerts.length} actualizaciones en remisiones`;
  const body =
    alerts.length === 1
      ? String(latest.mensaje || 'Operaciones actualizó una orden remitida')
      : `Última: ${latest.titulo || 'Orden'} · ${latest.mensaje || ''}`;
  const targetUrl =
    derivacionId > 0
      ? `/#open=remitidos&id=${encodeURIComponent(String(derivacionId))}`
      : '/#open=remitidos';

  return notifyPush({
    title,
    body,
    tag: `noc-operaciones-${latest.id || derivacionId || Date.now()}`,
    data: {
      type: 'derivacion-noc',
      derivacionId: derivacionId || null,
      url: targetUrl,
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

function tryHealWebPushSubscription() {
  if (typeof document !== 'undefined' && document.body?.classList?.contains('auth-locked')) {
    return;
  }
  const NotificationApi = getNotificationApi();
  if (
    enabledPreference &&
    NotificationApi?.permission === 'granted' &&
    activeMode !== 'web-push'
  ) {
    void syncWebPushSubscription().then(() => {
      renderPushStatus();
    });
  }
}

function bindHealListeners() {
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function' && !docLifecycleBound) {
    docLifecycleBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'hidden') {
        tryHealWebPushSubscription();
      }
    });
  }

  const win = getWindowApi();
  if (win && typeof win.addEventListener === 'function' && !winOnlineBound && !envOverride.window) {
    winOnlineBound = true;
    win.addEventListener('online', () => {
      tryHealWebPushSubscription();
    });
  }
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
  bindHealListeners();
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
