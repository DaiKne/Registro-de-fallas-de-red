import {
  AUTH_SESSION_TTL_MS,
  DEFAULT_API_BASE,
  STORAGE_KEY,
  TECNICO_AUTH_STORAGE_KEY,
  TECNICO_POLL_INTERVAL_MS,
} from './config.js';
import { escapeHtml, formatFriendlyDate, formatTicketText } from './domain/formatters.js';
import {
  confirmTecnicoDerivacionRecibido,
  fetchTecnicoDerivaciones,
  fetchTecnicoMe,
  fetchTecnicoPushPublicKey,
  finalizeTecnicoDerivacion,
  loginTecnico,
  markTecnicoDerivacionesVisto,
  saveTecnicoDerivacionComentario,
  subscribeTecnicoPush,
  unsubscribeTecnicoPush,
} from './services/tecnicoApi.js';
import { syncAppBadgeAndTitle } from './services/backgroundKeepAlive.js';
import { playNotificationSound, primeNotificationAudio } from './ui/sound.js';

const THEME_STORAGE_KEY = `${STORAGE_KEY}_theme`;
const TEC_PUSH_STORAGE_KEY = `${STORAGE_KEY}_tec_push_enabled`;
const SW_READY_TIMEOUT_MS = 8000;
const DEFAULT_MAP_CENTER = Object.freeze([10.98, -63.92]);
const DEFAULT_MAP_ZOOM = 11;
const THEME_COLORS = Object.freeze({
  light: '#112236',
  dark: '#0b1220',
});

const ESTADO_META = Object.freeze({
  PENDIENTE: { label: 'Pendiente', cls: 'rem-pendiente' },
  EN_PROCESO: { label: 'Recibido', cls: 'rem-en-proceso' },
  RESUELTO: { label: 'Finalizado', cls: 'rem-resuelto' },
});

const initialState = () => ({
  session: null,
  items: [],
  stats: { total: 0, pendiente: 0, enProceso: 0, resuelto: 0 },
  filterEstado: 'PENDIENTE',
  searchQuery: '',
  activeView: 'list',
  detailId: 0,
  commentingId: 0,
  isSavingComment: false,
  highlightedId: 0,
  confirmingIds: new Set(),
  finalizingIds: new Set(),
  hasNotifBaseline: false,
  seenIds: new Set(),
  unreadItems: [],
  vistoSentIds: new Set(),
  requestEpoch: 0,
  loadSeq: 0,
  pollTimer: null,
  toastTimer: null,
  highlightTimer: null,
  pushEnabled: false,
  pushMode: 'off',
  activeEndpoint: '',
  swRegistration: null,
  mapInstance: null,
  mapLayerGroup: null,
  lastMapBounds: null,
  focusedMapItemId: 0,
  mapItemsIndex: new Map(),
  theme: 'light',
  handledHash: '',
  runtime: null,
  cleanups: [],
});

let state = initialState();

/**
 * Extracts all valid geographic coordinate pairs (`lat, lng`) from a raw string.
 */
export function extractCoordinatesList(coordenadas) {
  const raw = String(coordenadas ?? '').trim();
  if (!raw) return [];
  const results = [];
  const seen = new Set();
  const re = /(?:^|[^0-9.-])(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)(?=$|[^0-9.])/g;
  let match;
  while ((match = re.exec(raw)) !== null) {
    const lat = Number(match[1]);
    const lng = Number(match[2]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) continue;
    const key = `${lat.toFixed(6)},${lng.toFixed(6)}`;
    if (!seen.has(key)) {
      seen.add(key);
      results.push({
        lat,
        lng,
        rawLat: match[1],
        rawLng: match[2],
      });
    }
  }
  return results;
}

/**
 * Extracts a safe Google Maps URL from a coordinate string (`lat, lng`) or returns `''` if invalid.
 */
export function parseGoogleMapsUrl(coordenadas) {
  const points = extractCoordinatesList(coordenadas);
  if (points.length === 0) return '';
  const first = points[0];
  const coords = `${first.rawLat},${first.rawLng}`;
  return `https://www.google.com/maps?q=${encodeURIComponent(coords)}`;
}

function buildWazeUrl(point) {
  if (!point) return '';
  return `https://waze.com/ul?ll=${encodeURIComponent(`${point.rawLat},${point.rawLng}`)}&navigate=yes`;
}

function destroyMapInstance() {
  try {
    state.mapLayerGroup?.clearLayers?.();
  } catch {
    // Ignore Leaflet cleanup error
  }
  try {
    state.mapInstance?.remove?.();
  } catch {
    // Ignore Leaflet teardown error
  }
  state.mapLayerGroup = null;
  state.mapInstance = null;
  state.lastMapBounds = null;
  state.focusedMapItemId = 0;
  state.mapItemsIndex?.clear?.();
}

/**
 * Returns a shallow copy of the active technician session or `null` when locked/expired.
 */
export function getTecnicoSessionState() {
  if (!state.session) return null;
  if (!isSessionValid(state.session)) return null;
  return { ...state.session };
}

/**
 * Resets all portal state, timers, and listeners (primarily for unit tests).
 */
export function resetTecnicoPortalState() {
  stopPolling();
  if (state.toastTimer !== null) {
    clearTimeout(state.toastTimer);
  }
  if (state.highlightTimer !== null) {
    clearTimeout(state.highlightTimer);
  }
  destroyMapInstance();
  syncAppBadgeAndTitle(0, {
    doc: state.runtime?.doc ?? null,
    nav: state.runtime?.navigatorObj ?? null,
    baseTitle: 'Portal Técnicos · NOC Wave',
  });
  for (const fn of state.cleanups) {
    try {
      fn();
    } catch {
      // Ignore cleanup errors
    }
  }
  state = initialState();
}

function getDoc() {
  return state.runtime?.doc ?? null;
}

function el(id) {
  return getDoc()?.getElementById?.(id) ?? null;
}

function parseTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  const str = String(value ?? '').trim();
  if (!str) return NaN;
  const parsed = Date.parse(str);
  return Number.isFinite(parsed) ? parsed : NaN;
}

function isSessionValid(session, now = Date.now()) {
  if (!session || typeof session !== 'object') return false;
  if (session.role !== 'tecnico') return false;
  if (!String(session.token ?? '').trim()) return false;
  const expMs = parseTimestampMs(session.expiresAt);
  return Number.isFinite(expMs) && expMs > now;
}

function readStoredSession(storage, now = Date.now()) {
  if (!storage || typeof storage.getItem !== 'function') return null;
  try {
    const raw = storage.getItem(TECNICO_AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!isSessionValid(parsed, now)) {
      storage.removeItem?.(TECNICO_AUTH_STORAGE_KEY);
      return null;
    }
    return {
      token: String(parsed.token),
      userId: parsed.userId ?? null,
      nombre: String(parsed.nombre || 'Técnico'),
      area: String(parsed.area || ''),
      role: 'tecnico',
      createdAt: parsed.createdAt || new Date(now).toISOString(),
      expiresAt: parsed.expiresAt,
    };
  } catch {
    return null;
  }
}

function writeStoredSession(storage, session) {
  if (!storage || typeof storage.setItem !== 'function') return;
  try {
    storage.setItem(TECNICO_AUTH_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage quota errors
  }
}

function clearStoredSession(storage) {
  if (!storage) return;
  try {
    if (typeof storage.removeItem === 'function') {
      storage.removeItem(TECNICO_AUTH_STORAGE_KEY);
    } else if (typeof storage.setItem === 'function') {
      storage.setItem(TECNICO_AUTH_STORAGE_KEY, '');
    }
  } catch {
    // Ignore storage errors
  }
}

function normalizeLoginResponse(res, now = Date.now()) {
  const user = res?.user;
  if (!res?.token || !user || user.rol !== 'tecnico') {
    return null;
  }
  const createdAt = res.createdAt || new Date(now).toISOString();
  const expiresAt = res.expiresAt || new Date(now + AUTH_SESSION_TTL_MS).toISOString();
  const session = {
    token: String(res.token),
    userId: user.id ?? null,
    nombre: String(user.nombre || 'Técnico'),
    area: String(user.area || ''),
    role: 'tecnico',
    createdAt,
    expiresAt,
  };
  return isSessionValid(session, now) ? session : null;
}

function readLocalValue(key) {
  const ls = state.runtime?.localStorageObj;
  try {
    return ls?.getItem?.(key) ?? null;
  } catch {
    return null;
  }
}

function writeLocalValue(key, val) {
  const ls = state.runtime?.localStorageObj;
  try {
    ls?.setItem?.(key, String(val));
  } catch {
    // Ignore localStorage errors
  }
}

function removeLocalValue(key) {
  const ls = state.runtime?.localStorageObj;
  try {
    if (typeof ls?.removeItem === 'function') {
      ls.removeItem(key);
    } else if (typeof ls?.setItem === 'function') {
      ls.setItem(key, '');
    }
  } catch {
    // Ignore localStorage errors
  }
}

function applyTheme(theme) {
  const normalized = theme === 'dark' ? 'dark' : 'light';
  const isDark = normalized === 'dark';
  state.theme = normalized;

  const doc = getDoc();
  const root = doc?.documentElement;
  if (root) {
    if (isDark) {
      root.setAttribute('data-theme', 'dark');
    } else {
      root.removeAttribute('data-theme');
    }
  }

  const meta = doc?.querySelector?.('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', THEME_COLORS[normalized]);
  }

  const btn = el('btnTecTheme');
  if (btn) {
    btn.setAttribute('aria-checked', String(isDark));
    btn.setAttribute('aria-label', isDark ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro');
  }
}

function showToast(message) {
  const toastEl = el('tecToast');
  if (!toastEl) return;
  toastEl.textContent = String(message || '');
  toastEl.classList.remove('is-hidden');
  toastEl.classList.add('show');
  if (state.toastTimer !== null) {
    clearTimeout(state.toastTimer);
  }
  state.toastTimer = setTimeout(() => {
    toastEl.classList.remove('show');
    state.toastTimer = null;
  }, 3200);
  if (typeof state.toastTimer?.unref === 'function') {
    state.toastTimer.unref();
  }
}

function isIosSafari(nav, win) {
  if (!nav) return false;
  const ua = String(nav.userAgent || '');
  const isIos =
    /iPhone|iPad|iPod/i.test(ua) ||
    (String(nav.platform || '') === 'MacIntel' && Number(nav.maxTouchPoints || 0) > 1);
  if (!isIos) return false;
  const standalone =
    nav.standalone === true || Boolean(win?.matchMedia?.('(display-mode: standalone)')?.matches);
  return !standalone;
}

function updateIosHint() {
  const hintEl = el('tecIosPushHint');
  if (!hintEl) return;
  const nav = state.runtime?.navigatorObj;
  const win = state.runtime?.win;
  const NotificationApi = state.runtime?.NotificationApi;
  if (isIosSafari(nav, win)) {
    hintEl.textContent =
      'En iPhone/iPad: toca Compartir → "Añadir a pantalla de inicio" y abre la app desde el ícono para activar notificaciones Push.';
    hintEl.classList.remove('is-hidden');
    return;
  }
  if (win?.isSecureContext === false && NotificationApi) {
    hintEl.textContent =
      'Las notificaciones Push en móvil requieren abrir el portal mediante HTTPS.';
    hintEl.classList.remove('is-hidden');
    return;
  }
  hintEl.textContent = '';
  hintEl.classList.add('is-hidden');
}

function setCommentError(message = '') {
  const errEl = el('tcError');
  if (!errEl) return;
  const clean = String(message || '').trim();
  errEl.textContent = clean;
  errEl.classList.toggle('is-hidden', !clean);
}

function setAuthError(message = '') {
  const errEl = el('tecAuthError');
  if (!errEl) return;
  const clean = String(message || '').trim();
  errEl.textContent = clean;
  errEl.classList.toggle('is-hidden', !clean);
}

function setNotifPanelOpen(isOpen) {
  const panel = el('tecNotifPanel');
  const btn = el('btnTecNotif');
  if (panel) panel.classList.toggle('show', Boolean(isOpen));
  if (btn) btn.setAttribute('aria-expanded', String(Boolean(isOpen)));
}

function renderTecnicoNotificationCenter() {
  const unreadCount = state.unreadItems.length;
  syncAppBadgeAndTitle(unreadCount, {
    doc: getDoc(),
    nav: state.runtime?.navigatorObj ?? null,
    baseTitle: 'Portal Técnicos · NOC Wave',
  });

  const badge = el('tecNotifBadge');
  if (badge) {
    badge.textContent = String(unreadCount);
    badge.classList.toggle('is-hidden', unreadCount === 0);
  }

  const clearBtn = el('btnTecNotifClear');
  if (clearBtn) {
    clearBtn.classList.toggle('is-hidden', unreadCount === 0);
  }

  const listEl = el('tecNotifList');
  if (!listEl) return;

  if (unreadCount === 0) {
    listEl.innerHTML = '<div class="notif-empty">Sin reportes nuevos por ahora.</div>';
    return;
  }

  listEl.innerHTML = state.unreadItems
    .slice(0, 25)
    .map((item) => {
      const title = `${item.idEvento || `#${item.id}`} · ${item.tipoFalla || 'Incidencia'}`;
      const sub = [item.olt, item.cajaNap, item.observacionDerivacion].filter(Boolean).join(' · ');
      return `<button type="button" class="notif-item" data-tec-notif-id="${Number(item.id)}">
        <span class="notif-item-dot inicio"></span>
        <span class="notif-item-body">
          <div class="notif-item-title">${escapeHtml(title)}</div>
          <div class="notif-item-sub">${escapeHtml(sub || 'Nuevo reporte remitido desde NOC')}</div>
        </span>
      </button>`;
    })
    .join('');
}

async function notifyNewDerivacionesLocal(newOnes = []) {
  if (!Array.isArray(newOnes) || newOnes.length === 0) return false;
  const NotificationApi = state.runtime?.NotificationApi;
  if (!state.pushEnabled || !NotificationApi || NotificationApi.permission !== 'granted') {
    return false;
  }

  const latest = newOnes[0] || {};
  const derivacionId = Number(latest?.id || 0);
  const corr = String(latest?.correlativo || '').trim();
  const idEvento = String(latest?.idEvento || '').trim();
  const targetUrl =
    derivacionId > 0
      ? `/tecnicos#derivacion=${encodeURIComponent(String(derivacionId))}`
      : '/tecnicos';

  const title =
    newOnes.length === 1
      ? `Nuevo reporte remitido · ${idEvento || corr || 'NOC'}`
      : `${newOnes.length} nuevos reportes remitidos`;
  const body =
    newOnes.length === 1
      ? [latest?.tipoFalla, latest?.olt, latest?.observacionDerivacion]
          .map((s) => String(s ?? '').trim())
          .filter(Boolean)
          .join(' · ') || 'Tienes un nuevo reporte remitido en tu portal'
      : `Último: ${idEvento || corr || 'Reporte NOC'} · ${latest?.tipoFalla || latest?.olt || 'NOC'}`;
  const tag = `noc-derivacion-${derivacionId || corr || Date.now()}`;
  const data = {
    type: 'derivacion',
    derivacionId: derivacionId || null,
    corr,
    idEvento,
    url: targetUrl,
  };

  let reg = state.swRegistration;
  if (!reg || typeof reg.showNotification !== 'function') {
    reg = await ensureSwRegistration();
  }

  if (reg && typeof reg.showNotification === 'function') {
    try {
      await reg.showNotification(title, {
        body,
        tag,
        data,
        icon: './icons/icon-192.png',
        badge: './icons/badge-96.png',
        vibrate: [200, 100, 200],
        timestamp: Date.now(),
        renotify: true,
      });
      return true;
    } catch {
      // Fallback to Notification constructor
    }
  }

  try {
    const instance = new NotificationApi(title, {
      body,
      tag,
      data,
      icon: './icons/icon-192.png',
      badge: './icons/badge-96.png',
      vibrate: [200, 100, 200],
    });
    instance.onclick = () => {
      try {
        state.runtime?.win?.focus?.();
      } catch {
        // Ignore window focus error
      }
      if (typeof instance.close === 'function') {
        instance.close();
      }
      if (derivacionId > 0) {
        void focusDerivacionById(derivacionId);
      }
    };
    return true;
  } catch {
    return false;
  }
}

function trackDerivacionNotifications(items = [], { fromPush = false } = {}) {
  const list = Array.isArray(items) ? items : [];
  if (!state.hasNotifBaseline) {
    state.hasNotifBaseline = true;
    state.seenIds = new Set(list.map((d) => Number(d?.id || 0)).filter((id) => id > 0));
    renderTecnicoNotificationCenter();
    return;
  }

  const newOnes = [];
  for (const item of list) {
    const id = Number(item?.id || 0);
    if (id > 0 && !state.seenIds.has(id)) {
      state.seenIds.add(id);
      newOnes.push(item);
    }
  }

  if (newOnes.length === 0) {
    renderTecnicoNotificationCenter();
    return;
  }

  const newIdSet = new Set(newOnes.map((item) => Number(item.id)));
  state.unreadItems = [
    ...newOnes,
    ...state.unreadItems.filter((item) => !newIdSet.has(Number(item.id))),
  ].slice(0, 40);

  renderTecnicoNotificationCenter();

  if (!fromPush) {
    const playSound = state.runtime?.playSoundImpl || playNotificationSound;
    void playSound();
    void notifyNewDerivacionesLocal(newOnes);
    const latest = newOnes[0];
    showToast(
      newOnes.length === 1
        ? `Nuevo reporte remitido: ${latest?.idEvento || `#${latest?.id}`}`
        : `${newOnes.length} nuevos reportes remitidos`
    );
  }
}

function renderUserMeta() {
  const nameEl = el('tecUserName');
  const areaEl = el('tecUserArea');
  if (nameEl) {
    nameEl.textContent = state.session?.nombre || 'Técnico';
  }
  if (areaEl) {
    areaEl.textContent = state.session?.area || 'Área operativa';
  }
}

function renderPushButton() {
  const btn = el('btnTecPush');
  const statusEl = el('tecPushStatusText');
  const notifBtn = el('btnTecNotif');
  const NotificationApi = state.runtime?.NotificationApi;
  const win = state.runtime?.win;
  const supported = Boolean(NotificationApi);
  const denied = supported && NotificationApi.permission === 'denied';
  const active = Boolean(supported && state.pushEnabled && NotificationApi.permission === 'granted');

  if (btn) {
    btn.disabled = !supported || denied;
    btn.textContent = active ? 'Desactivar' : 'Activar';
    btn.setAttribute('aria-pressed', String(active));
    btn.classList.toggle('active', active);
  }

  if (notifBtn) {
    notifBtn.classList?.toggle?.('has-push', active);
  }

  if (statusEl) {
    let statusText = 'Desactivadas';
    if (isIosSafari(state.runtime?.navigatorObj, win) && !supported) {
      statusText = 'Requiere instalar app en iOS';
    } else if (win?.isSecureContext === false && !supported) {
      statusText = 'Requiere HTTPS en móvil';
    } else if (!supported) {
      statusText = 'No compatible en este navegador';
    } else if (denied) {
      statusText = 'Bloqueadas en el navegador';
    } else if (active && state.pushMode === 'push') {
      statusText = 'Activas en segundo plano (móvil y web)';
    } else if (active) {
      statusText = 'Activas en este navegador';
    }
    statusEl.textContent = statusText;
  }

  updateIosHint();
}

function stopPolling() {
  if (state.pollTimer !== null) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

function startPolling() {
  stopPolling();
  const intervalMs = state.runtime?.pollIntervalMs ?? TECNICO_POLL_INTERVAL_MS;
  state.pollTimer = setInterval(() => {
    if (!state.session || !isSessionValid(state.session)) {
      lockPortal('Tu sesión expiró. Ingresa nuevamente.');
      return;
    }
    loadDerivaciones();
  }, intervalMs);
  if (typeof state.pollTimer?.unref === 'function') {
    state.pollTimer.unref();
  }
}

function lockPortal(errorMessage = '') {
  stopPolling();
  state.requestEpoch += 1;
  state.session = null;
  state.items = [];
  state.stats = { total: 0, pendiente: 0, enProceso: 0, resuelto: 0 };
  state.filterEstado = 'PENDIENTE';
  state.highlightedId = 0;
  state.detailId = 0;
  state.commentingId = 0;
  state.isSavingComment = false;
  state.confirmingIds.clear();
  state.finalizingIds.clear();
  state.hasNotifBaseline = false;
  state.seenIds.clear();
  state.unreadItems = [];
  state.vistoSentIds.clear();
  state.activeView = 'list';
  destroyMapInstance();
  clearStoredSession(state.runtime?.storage);

  const doc = getDoc();
  doc?.body?.classList?.add('auth-locked');
  el('tecAuthGate')?.classList?.remove('is-hidden');
  el('tecApp')?.classList?.add('is-hidden');
  el('tecCommentModal')?.classList?.add('is-hidden');
  el('tecDetailModal')?.classList?.add('is-hidden');
  setNotifPanelOpen(false);
  renderTecnicoNotificationCenter();
  setAuthError(errorMessage);
}

function unlockPortal() {
  const doc = getDoc();
  doc?.body?.classList?.remove('auth-locked');
  el('tecAuthGate')?.classList?.add('is-hidden');
  el('tecApp')?.classList?.remove('is-hidden');
  setAuthError('');
  renderUserMeta();
  renderPushButton();
  renderTecnicoNotificationCenter();
  updateIosHint();
}

function getEstadoMeta(estado) {
  const key = String(estado || '').trim().toUpperCase();
  return ESTADO_META[key] || { label: key || 'Pendiente', cls: 'rem-pendiente' };
}

function computeStatsFromItems(items) {
  const stats = { total: items.length, pendiente: 0, enProceso: 0, resuelto: 0 };
  for (const item of items) {
    const est = String(item?.estado || '').toUpperCase();
    if (est === 'PENDIENTE') stats.pendiente += 1;
    else if (est === 'EN_PROCESO') stats.enProceso += 1;
    else if (est === 'RESUELTO') stats.resuelto += 1;
  }
  return stats;
}

function normalizeEstadoKey(estado) {
  return String(estado || 'PENDIENTE').trim().toUpperCase() || 'PENDIENTE';
}

function getFilteredItems() {
  const q = state.searchQuery.trim().toLowerCase();
  return state.items.filter((item) => {
    const est = normalizeEstadoKey(item?.estado);
    if (state.filterEstado && est !== state.filterEstado) {
      return false;
    }
    if (!q) return true;
    const haystack = [
      item.idEvento,
      item.tipoFalla,
      item.olt,
      item.cajaNap,
      item.tarjeta,
      item.pon,
      item.ticket,
      item.remitidoPor,
      item.tecnicoNombre,
      item.recibidoPorNombre,
      item.areaDerivada,
      item.observacion,
      item.acciones,
      item.observacionDerivacion,
      item.observacionArea,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

function renderChips() {
  const chipsEl = el('tecChips');
  if (!chipsEl) return;
  const counts = state.stats || computeStatsFromItems(state.items);
  const defs = [
    { key: 'PENDIENTE', label: 'Pendientes', count: counts.pendiente ?? 0 },
    { key: '', label: 'Todos', count: counts.total ?? state.items.length },
    { key: 'EN_PROCESO', label: 'Recibidos', count: counts.enProceso ?? 0 },
    { key: 'RESUELTO', label: 'Finalizados', count: counts.resuelto ?? 0 },
  ];

  chipsEl.innerHTML = defs
    .map(
      (chip) => `
      <button type="button" class="tec-chip${state.filterEstado === chip.key ? ' active' : ''}" data-tec-filter="${escapeHtml(chip.key)}">
        <span>${escapeHtml(chip.label)}</span>
        <span class="tec-chip-count">${Number(chip.count || 0)}</span>
      </button>`
    )
    .join('');
}

function formatShortTime(rawTimestamp) {
  const clean = String(rawTimestamp ?? '').trim();
  if (!clean) return '';
  const timeMatch = clean.match(/\b(\d{2}:\d{2})(?::\d{2})?\b/);
  if (timeMatch) return timeMatch[1];
  return formatFriendlyDate(clean);
}

function renderEstadoActionHtml(item, { showTimeOnFinal = false } = {}) {
  const id = Number(item.id);
  const estadoKey = normalizeEstadoKey(item.estado);
  const isConfirming = state.confirmingIds.has(id);
  const isFinalizing = state.finalizingIds.has(id);

  if (estadoKey === 'RESUELTO') {
    const finTs = item.registroAreaDerivada || item.recibidoAt || '';
    const badgeLabel = showTimeOnFinal && finTs ? `Finalizado · ${formatShortTime(finTs)}` : 'Finalizado';
    return `<span class="tec-confirmed-badge">
        <svg class="icon icon-sm" aria-hidden="true"><use href="#icon-check-circle"></use></svg>
        <span>${escapeHtml(badgeLabel)}</span>
      </span>`;
  }

  if (estadoKey === 'EN_PROCESO') {
    return `<button type="button" class="btn btn-compact tec-btn-finalize" data-tec-action="finalize" data-id="${id}"${isFinalizing ? ' disabled' : ''}>
        <svg class="icon icon-sm" aria-hidden="true"><use href="#icon-check-circle"></use></svg>
        <span>${isFinalizing ? 'Finalizando…' : 'Marcar finalizada'}</span>
      </button>`;
  }

  return `<button type="button" class="btn btn-compact tec-btn-confirm" data-tec-action="confirm" data-id="${id}"${isConfirming ? ' disabled' : ''}>
      <svg class="icon icon-sm" aria-hidden="true"><use href="#icon-check-circle"></use></svg>
      <span>${isConfirming ? 'Confirmando…' : 'Confirmar recibido'}</span>
    </button>`;
}

function formatFriendlyWithFallback(rawTimestamp) {
  const friendly = formatFriendlyDate(rawTimestamp);
  if (friendly && friendly !== '—') return friendly;
  return String(rawTimestamp ?? '').trim() || '—';
}

function buildTecnicoTicketRecord(item = {}) {
  const corrTs = String(item.fechaDerivacion || item.fechaActualizacion || '').trim();
  const datePart = corrTs.match(/^(\d{4}-\d{2}-\d{2})/)?.[1] || item.fechaAccion || item.fechaInicio || '';
  const timePart = corrTs.match(/[T ](\d{2}:\d{2})/)?.[1] || item.horaAccion || item.horaInicio || '';
  const estadoTicket =
    String(item.registroEstado || '').trim().toUpperCase() || 'FINALIZACION';
  const obsActualizacion =
    String(item.observacionActualizacion || '').trim() ||
    (item.observacionDerivacion
      ? `Remitido a ${item.areaDerivada || 'Operaciones'}: ${item.observacionDerivacion}`
      : '');

  return {
    id: item.idEvento || item.correlativo || `#${item.id || ''}`,
    estado: estadoTicket,
    analista: item.analistaNombre || item.remitidoPor || 'NOC',
    fecha: item.fechaInicio || datePart,
    hora: item.horaInicio || timePart,
    fechaAccion: item.fechaAccion || datePart,
    horaAccion: item.horaAccion || timePart,
    fechaActualizacion: item.fechaActualizacion || item.fechaDerivacion || '',
    tipoFalla: item.tipoFalla || '',
    olt: item.olt || '',
    tarjeta: item.tarjeta || '',
    pon: item.pon || '',
    cajaNap: item.cajaNap || '',
    coordenadasNap: item.coordenadas || '',
    usuarios: item.usuarios,
    ticket: item.ticket || '',
    tiempoAfectacion: item.tiempoAfectacion || '',
    observacion: item.observacion || item.observacionDerivacion || '',
    observacionInicial: item.observacion || '',
    observacionActualizacion: obsActualizacion,
    acciones: item.acciones || '',
  };
}

function renderDerivacionCard(item) {
  const estadoKey = normalizeEstadoKey(item.estado);
  const meta = getEstadoMeta(estadoKey);
  const hasCoords = extractCoordinatesList(item.coordenadas).length > 0;
  const fechaLabel = formatFriendlyDate(item.fechaDerivacion);
  const recibidoTs = item.recibidoAt || (estadoKey !== 'PENDIENTE' ? item.registroAreaDerivada : '');
  const finalizadoTs = estadoKey === 'RESUELTO' ? (item.registroAreaDerivada || '') : '';
  const isHighlighted = state.highlightedId > 0 && state.highlightedId === Number(item.id);
  const usuariosText =
    item.usuarios !== '' && item.usuarios !== null && item.usuarios !== undefined
      ? String(item.usuarios)
      : '—';
  const inicioText = [item.fechaInicio, item.horaInicio].filter(Boolean).join(' ') || '—';
  const asignadoAreaText =
    [item.tecnicoNombre, item.areaDerivada].filter(Boolean).join(' · ') || 'Operaciones';
  const recibidoMetaText = recibidoTs
    ? `Recibido: ${formatFriendlyWithFallback(recibidoTs)}${
        item.recibidoPorNombre ? ` · Por: ${item.recibidoPorNombre}` : ''
      }`
    : '';
  const comentarioMetaParts = [
    item.comentarioAt ? formatFriendlyWithFallback(item.comentarioAt) : '',
    item.comentarioPorNombre || '',
  ].filter(Boolean);

  const mapsBtnHtml = hasCoords
    ? `<button type="button" class="btn ghost btn-compact tec-btn-maps" data-tec-action="open-map" data-id="${Number(item.id)}">
        <svg class="icon icon-sm" aria-hidden="true"><use href="#icon-map-pin"></use></svg>
        <span>Ver mapa</span>
      </button>`
    : '';

  const respHtml =
    estadoKey !== 'PENDIENTE' || recibidoTs || item.observacionArea
      ? `<div class="tec-card-block tec-card-response">
          <div class="tec-block-title">Respuesta de Operaciones</div>
          ${
            recibidoMetaText
              ? `<div class="tec-block-meta">${escapeHtml(recibidoMetaText)}</div>`
              : ''
          }
          ${
            finalizadoTs
              ? `<div class="tec-block-meta">Finalizado: ${escapeHtml(formatFriendlyWithFallback(finalizadoTs))}</div>`
              : ''
          }
          ${
            item.observacionArea
              ? `${
                  comentarioMetaParts.length > 0
                    ? `<div class="tec-block-meta">Comentario (${escapeHtml(comentarioMetaParts.join(' · '))}):</div>`
                    : ''
                }<p class="tec-block-text">${escapeHtml(item.observacionArea)}</p>`
              : ''
          }
        </div>`
      : '';

  const initialObsText = String(item.observacion || '').trim();
  const derivObsText = String(item.observacionDerivacion || '').trim();
  const initialObsHtml =
    initialObsText && initialObsText !== derivObsText
      ? `<div class="tec-card-block">
          <div class="tec-block-title">Observación inicial${item.analistaNombre ? ` · ${escapeHtml(item.analistaNombre)}` : ''}</div>
          <p class="tec-block-text">${escapeHtml(initialObsText)}</p>
        </div>`
      : '';

  const accionesHtml = item.acciones
    ? `<div class="tec-card-block">
        <div class="tec-block-title">Acciones implementadas</div>
        <p class="tec-block-text">${escapeHtml(item.acciones)}</p>
      </div>`
    : '';

  const detailBtnHtml = `<button type="button" class="btn ghost btn-compact tec-btn-detail" data-tec-action="detail" data-id="${Number(item.id)}">
    <svg class="icon icon-sm" aria-hidden="true"><use href="#icon-ticket"></use></svg>
    <span>Ver tarjeta</span>
  </button>`;

  const commentLabel = item.observacionArea ? 'Editar comentario' : 'Agregar comentario';
  const commentBtnHtml = `<button type="button" class="btn ghost btn-compact tec-btn-comment" data-tec-action="comment" data-id="${Number(item.id)}">
    <svg class="icon icon-sm" aria-hidden="true"><use href="#icon-message-square"></use></svg>
    <span>${escapeHtml(commentLabel)}</span>
  </button>`;

  const actionHtml = renderEstadoActionHtml(item, { showTimeOnFinal: true });

  return `
    <article class="tec-card${isHighlighted ? ' tec-card--highlight' : ''}" data-derivacion-id="${Number(item.id)}">
      <header class="tec-card-head">
        <div class="tec-card-title-group">
          <span class="tec-event-id">${escapeHtml(item.idEvento || `#${item.id}`)}</span>
          <h3 class="tec-card-falla">${escapeHtml(item.tipoFalla || 'Incidencia de red')}</h3>
        </div>
        <div class="tec-card-status-col">
          <span class="status-pill ${escapeHtml(meta.cls)}">
            <span class="status-dot"></span>
            <span>${escapeHtml(meta.label)}</span>
          </span>
          <span class="tec-card-date">${escapeHtml(fechaLabel)}</span>
        </div>
      </header>

      <div class="tec-card-tech-grid">
        <div class="tec-tech-cell">
          <span class="tec-tech-label">OLT / Hub</span>
          <span class="tec-tech-val">${escapeHtml(item.olt || '—')}</span>
        </div>
        <div class="tec-tech-cell">
          <span class="tec-tech-label">Tarjeta / PON</span>
          <span class="tec-tech-val">${escapeHtml(item.tarjeta || '—')} / ${escapeHtml(item.pon || '—')}</span>
        </div>
        <div class="tec-tech-cell">
          <span class="tec-tech-label">Caja NAP</span>
          <span class="tec-tech-val">${escapeHtml(item.cajaNap || '—')}</span>
        </div>
        <div class="tec-tech-cell">
          <span class="tec-tech-label">Usuarios</span>
          <span class="tec-tech-val">${escapeHtml(usuariosText)}</span>
        </div>
        <div class="tec-tech-cell">
          <span class="tec-tech-label">Ticket</span>
          <span class="tec-tech-val">${escapeHtml(item.ticket || '—')}</span>
        </div>
        <div class="tec-tech-cell">
          <span class="tec-tech-label">Inicio / Afectación</span>
          <span class="tec-tech-val">${escapeHtml(`${inicioText}${item.tiempoAfectacion ? ` (${item.tiempoAfectacion})` : ''}`)}</span>
        </div>
        <div class="tec-tech-cell">
          <span class="tec-tech-label">Departamento / Asignado</span>
          <span class="tec-tech-val">${escapeHtml(asignadoAreaText)}</span>
        </div>
        ${
          item.coordenadas
            ? `<div class="tec-tech-cell">
          <span class="tec-tech-label">Coordenadas GPS</span>
          <span class="tec-tech-val">${escapeHtml(item.coordenadas)}</span>
        </div>`
            : ''
        }
      </div>

      ${initialObsHtml}

      <div class="tec-card-block">
        <div class="tec-block-title">Remitido por ${escapeHtml(item.remitidoPor || 'NOC')}</div>
        <p class="tec-block-text">${escapeHtml(item.observacionDerivacion || 'Sin observación adicional.')}</p>
      </div>

      ${accionesHtml}

      ${respHtml}

      <footer class="tec-card-actions">
        ${detailBtnHtml}
        ${mapsBtnHtml}
        ${commentBtnHtml}
        ${actionHtml}
      </footer>
    </article>`;
}

function haversineMeters(a, b) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const r = 6371000;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return 2 * r * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

const MAP_COLORS = Object.freeze({
  PENDIENTE: { color: '#f59e0b', fillColor: '#ef4444' },
  EN_PROCESO: { color: '#2563eb', fillColor: '#3b82f6' },
  RESUELTO: { color: '#059669', fillColor: '#10b981' },
});

function buildMapPopupHtml(item, points) {
  const estadoKey = normalizeEstadoKey(item.estado);
  const meta = getEstadoMeta(estadoKey);
  const firstPoint = points[0];
  const gmapsUrl = `https://www.google.com/maps?q=${encodeURIComponent(`${firstPoint.rawLat},${firstPoint.rawLng}`)}`;
  const wazeUrl = buildWazeUrl(firstPoint);
  const commentLabel = item.observacionArea ? 'Editar comentario' : 'Agregar comentario';
  const detailLines = [
    item.olt ? `OLT: ${item.olt}` : '',
    item.cajaNap ? `NAP: ${item.cajaNap}` : '',
    item.usuarios !== '' && item.usuarios !== null && item.usuarios !== undefined
      ? `Usuarios: ${item.usuarios}`
      : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const obsHtml = item.observacionDerivacion
    ? `<p class="tec-map-popup-obs"><b>NOC:</b> ${escapeHtml(item.observacionDerivacion)}</p>`
    : '';
  const areaObsHtml = item.observacionArea
    ? `<p class="tec-map-popup-obs"><b>Comentario:</b> ${escapeHtml(item.observacionArea)}</p>`
    : '';

  const stateActionHtml = renderEstadoActionHtml(item);

  return `<div class="tec-map-popup">
    <div class="tec-map-popup-head">
      <span class="tec-event-id">${escapeHtml(item.idEvento || `#${item.id}`)}</span>
      <span class="status-pill ${escapeHtml(meta.cls)}"><span>${escapeHtml(meta.label)}</span></span>
    </div>
    <div class="tec-map-popup-title">${escapeHtml(item.tipoFalla || 'Incidencia de red')}</div>
    ${detailLines ? `<div class="tec-map-popup-meta">${escapeHtml(detailLines)}</div>` : ''}
    ${obsHtml}
    ${areaObsHtml}
    <div class="tec-map-popup-actions">
      <a class="btn btn-compact tec-btn-gmaps" href="${escapeHtml(gmapsUrl)}" target="_blank" rel="noopener noreferrer">
        <svg class="icon icon-sm" aria-hidden="true"><use href="#icon-map-pin"></use></svg>
        <span>Google Maps</span>
        <svg class="icon icon-sm" aria-hidden="true"><use href="#icon-external-link"></use></svg>
      </a>
      <a class="btn ghost btn-compact tec-btn-maps" href="${escapeHtml(wazeUrl)}" target="_blank" rel="noopener noreferrer">Waze</a>
      <button type="button" class="btn ghost btn-compact tec-btn-detail" data-tec-action="detail" data-id="${Number(item.id)}">Ver tarjeta</button>
      <button type="button" class="btn ghost btn-compact tec-btn-comment" data-tec-action="comment" data-id="${Number(item.id)}">${escapeHtml(commentLabel)}</button>
      ${stateActionHtml}
    </div>
  </div>`;
}

function centerFocusedIncident(targetId = state.focusedMapItemId, { openPopup = true } = {}) {
  const map = state.mapInstance;
  if (!map) return false;

  let entry = Number(targetId) > 0 ? state.mapItemsIndex.get(Number(targetId)) : null;
  if (!entry && state.mapItemsIndex.size > 0) {
    entry = state.mapItemsIndex.values().next().value;
  }

  if (entry) {
    state.focusedMapItemId = entry.id;
    if (entry.bounds.length > 1 && typeof map.fitBounds === 'function') {
      map.fitBounds(entry.bounds, { padding: [40, 40], maxZoom: 16 });
    } else if (typeof map.setView === 'function') {
      map.setView(entry.center, 16);
    } else if (typeof map.fitBounds === 'function') {
      map.fitBounds(entry.bounds, { padding: [40, 40], maxZoom: 16 });
    }
    if (openPopup) {
      entry.focusLayer?.openPopup?.();
    }
    return true;
  }

  if (Array.isArray(state.lastMapBounds) && state.lastMapBounds.length > 0 && typeof map.fitBounds === 'function') {
    map.fitBounds(state.lastMapBounds, { padding: [36, 36], maxZoom: 16 });
    return true;
  }
  map.setView?.(DEFAULT_MAP_CENTER, DEFAULT_MAP_ZOOM);
  return false;
}

function renderTecnicoMap(filteredItems = getFilteredItems(), { focusItemId = 0 } = {}) {
  const countBadge = el('tecMapCount');
  const mappedEntries = [];
  const unmappedItems = [];

  for (const item of filteredItems) {
    const pts = extractCoordinatesList(item?.coordenadas);
    if (pts.length > 0) {
      mappedEntries.push({ item, points: pts });
    } else {
      unmappedItems.push(item);
    }
  }

  if (countBadge) {
    countBadge.textContent = String(mappedEntries.length);
  }

  const unmappedEl = el('tecMapUnmapped');
  if (unmappedEl) {
    if (unmappedItems.length === 0) {
      unmappedEl.innerHTML = '';
      unmappedEl.classList?.add?.('is-hidden');
    } else {
      unmappedEl.classList?.remove?.('is-hidden');
      const rowsHtml = unmappedItems
        .map((item) => {
          const commentLabel = item.observacionArea ? 'Editar comentario' : 'Agregar comentario';
          const stateBtn = renderEstadoActionHtml(item);
          return `<div class="tec-map-unmapped-row">
            <div class="tec-map-unmapped-info">
              <b>${escapeHtml(item.idEvento || `#${item.id}`)} · ${escapeHtml(item.tipoFalla || 'Incidencia')}</b>
              <span class="tec-map-unmapped-sub">${escapeHtml([item.olt, item.cajaNap].filter(Boolean).join(' · ') || 'Sin equipo especificado')}</span>
            </div>
            <div class="tec-map-unmapped-actions">
              <button type="button" class="btn ghost btn-compact tec-btn-detail" data-tec-action="detail" data-id="${Number(item.id)}">Ver tarjeta</button>
              <button type="button" class="btn ghost btn-compact tec-btn-comment" data-tec-action="comment" data-id="${Number(item.id)}">${escapeHtml(commentLabel)}</button>
              ${stateBtn}
            </div>
          </div>`;
        })
        .join('');
      unmappedEl.innerHTML = `<div class="tec-map-unmapped-title">Incidencias sin coordenadas GPS (${unmappedItems.length})</div>${rowsHtml}`;
    }
  }

  if (state.activeView !== 'map') return;

  const canvas = el('tecMapCanvas');
  const emptyEl = el('tecMapEmpty');
  const L = state.runtime?.leafletApi ?? state.runtime?.win?.L ?? globalThis.L ?? null;

  if (!canvas || !L || typeof L.map !== 'function') {
    state.mapItemsIndex.clear();
    if (emptyEl) {
      emptyEl.textContent = 'Mapa no disponible en este navegador (Leaflet no cargado).';
      emptyEl.classList?.remove?.('is-hidden');
    }
    return;
  }

  if (!state.mapInstance) {
    const map = L.map(canvas, { zoomControl: true }).setView(DEFAULT_MAP_CENTER, DEFAULT_MAP_ZOOM);
    if (typeof L.tileLayer === 'function') {
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap contributors',
        maxZoom: 19,
      }).addTo(map);
    }
    state.mapInstance = map;
    state.mapLayerGroup =
      typeof L.layerGroup === 'function' ? L.layerGroup().addTo(map) : null;
  }

  state.mapLayerGroup?.clearLayers?.();
  state.mapItemsIndex.clear();

  if (mappedEntries.length === 0) {
    if (emptyEl) {
      emptyEl.textContent = 'Ninguna incidencia filtrada tiene coordenadas GPS registradas.';
      emptyEl.classList?.remove?.('is-hidden');
    }
    state.lastMapBounds = null;
    state.mapInstance?.setView?.(DEFAULT_MAP_CENTER, DEFAULT_MAP_ZOOM);
    return;
  }

  emptyEl?.classList?.add?.('is-hidden');
  const boundsPoints = [];
  const targetLayer = state.mapLayerGroup || state.mapInstance;

  for (const { item, points } of mappedEntries) {
    const itemId = Number(item.id);
    const estadoKey = normalizeEstadoKey(item.estado);
    const { color, fillColor } = MAP_COLORS[estadoKey] || MAP_COLORS.PENDIENTE;
    const popupHtml = buildMapPopupHtml(item, points);

    let sumLat = 0;
    let sumLng = 0;
    for (const pt of points) {
      sumLat += pt.lat;
      sumLng += pt.lng;
    }
    const centroid = {
      lat: sumLat / points.length,
      lng: sumLng / points.length,
    };
    let maxDist = 0;
    for (const pt of points) {
      const d = haversineMeters(centroid, pt);
      if (d > maxDist) maxDist = d;
    }
    const zoneRadius = Math.max(120, Math.round(maxDist + 80));

    let focusLayer = null;
    const itemBounds = [];

    if (typeof L.circle === 'function') {
      const circle = L.circle([centroid.lat, centroid.lng], {
        radius: zoneRadius,
        color,
        fillColor,
        fillOpacity: 0.16,
        weight: 2,
      });
      circle.bindPopup?.(popupHtml);
      circle.on?.('click', () => {
        state.focusedMapItemId = itemId;
      });
      circle.addTo?.(targetLayer);
      focusLayer = circle;
    }

    for (const pt of points) {
      const pair = [pt.lat, pt.lng];
      boundsPoints.push(pair);
      itemBounds.push(pair);
      if (typeof L.circleMarker === 'function') {
        const marker = L.circleMarker(pair, {
          radius: 8,
          color,
          fillColor,
          fillOpacity: 0.92,
          weight: 2,
        });
        marker.bindPopup?.(popupHtml);
        marker.on?.('click', () => {
          state.focusedMapItemId = itemId;
        });
        marker.addTo?.(targetLayer);
        focusLayer = marker;
      } else if (typeof L.marker === 'function') {
        const marker = L.marker(pair);
        marker.bindPopup?.(popupHtml);
        marker.on?.('click', () => {
          state.focusedMapItemId = itemId;
        });
        marker.addTo?.(targetLayer);
        focusLayer = marker;
      }
    }

    state.mapItemsIndex.set(itemId, {
      id: itemId,
      center: [centroid.lat, centroid.lng],
      bounds: itemBounds,
      focusLayer,
    });
  }

  state.lastMapBounds = boundsPoints;
  const requestedFocusId = Number(focusItemId || 0);
  if (requestedFocusId > 0 && state.mapItemsIndex.has(requestedFocusId)) {
    centerFocusedIncident(requestedFocusId, { openPopup: true });
  } else {
    if (state.focusedMapItemId > 0 && !state.mapItemsIndex.has(state.focusedMapItemId)) {
      state.focusedMapItemId = 0;
    }
    if (boundsPoints.length > 0 && typeof state.mapInstance?.fitBounds === 'function') {
      state.mapInstance.fitBounds(boundsPoints, { padding: [36, 36], maxZoom: 16 });
    }
  }
}

function setActiveView(nextView, { focusItemId = 0 } = {}) {
  const normalized = nextView === 'map' ? 'map' : 'list';
  state.activeView = normalized;
  if (normalized === 'map' && Number(focusItemId) > 0) {
    state.focusedMapItemId = Number(focusItemId);
  }

  const listEl = el('tecList');
  const mapEl = el('tecMapSection');
  const btnList = el('btnTecViewList');
  const btnMap = el('btnTecViewMap');

  listEl?.classList?.toggle?.('is-hidden', normalized !== 'list');
  mapEl?.classList?.toggle?.('is-hidden', normalized !== 'map');
  btnList?.classList?.toggle?.('active', normalized === 'list');
  btnMap?.classList?.toggle?.('active', normalized === 'map');
  btnList?.setAttribute?.('aria-pressed', String(normalized === 'list'));
  btnMap?.setAttribute?.('aria-pressed', String(normalized === 'map'));

  if (normalized === 'map') {
    state.mapInstance?.invalidateSize?.();
    renderTecnicoMap(getFilteredItems(), { focusItemId: Number(focusItemId || 0) });
    state.mapInstance?.invalidateSize?.();
  }
}

function openItemInMap(derivacionId) {
  const id = Number(derivacionId || 0);
  if (!id || !state.session) return;
  const item = state.items.find((d) => Number(d.id) === id);
  if (!item) return;
  state.focusedMapItemId = id;
  setActiveView('map', { focusItemId: id });
  el('tecMapSection')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
}

function openDetailModal(derivacionId) {
  const item = state.items.find((d) => Number(d.id) === Number(derivacionId));
  if (!item) return false;

  state.detailId = Number(item.id);
  const meta = getEstadoMeta(normalizeEstadoKey(item.estado));
  const titleEl = el('tdTitle');
  const subEl = el('tdSubtitle');
  const metaEl = el('tdMeta');
  const historyEl = el('tdHistory');
  const ticketEl = el('tdTicketPrev');

  if (titleEl) {
    titleEl.textContent = `Tarjeta · ${item.idEvento || item.correlativo || `#${item.id}`}`;
  }
  if (subEl) {
    subEl.textContent = `${item.tipoFalla || 'Incidencia'} en ${item.olt || '—'} · ${meta.label}`;
  }

  if (metaEl) {
    const tarjetaPon =
      [item.tarjeta ? `T:${item.tarjeta}` : '', item.pon ? `P:${item.pon}` : '']
        .filter(Boolean)
        .join(' / ') || '—';
    const recibidoTs = item.recibidoAt || (normalizeEstadoKey(item.estado) !== 'PENDIENTE' ? item.registroAreaDerivada : '');
    const metaRows = [
      ['ID Evento', item.idEvento || item.correlativo || '—'],
      ['Estado', meta.label],
      ['Tipo de falla', item.tipoFalla || '—'],
      ['OLT / Hub', item.olt || '—'],
      ['Tarjeta / PON', tarjetaPon],
      ['Caja NAP', item.cajaNap || '—'],
      ['Coordenadas', item.coordenadas || '—'],
      [
        'Usuarios afectados',
        item.usuarios !== '' && item.usuarios !== null && item.usuarios !== undefined
          ? String(item.usuarios)
          : '—',
      ],
      ['Ticket', item.ticket || '—'],
      ['Inicio incidencia', [item.fechaInicio, item.horaInicio].filter(Boolean).join(' ') || '—'],
      ['T. afectación', item.tiempoAfectacion || '—'],
      ['Remitido por', item.remitidoPor || 'NOC'],
      ['Fecha remisión', item.fechaDerivacion || '—'],
      ['Departamento', item.areaDerivada || 'Operaciones'],
      ['Asignado a', item.tecnicoNombre || '—'],
      ['Recibido por', item.recibidoPorNombre || (recibidoTs ? 'Confirmado' : 'Pendiente')],
      ['Hora recibido', recibidoTs || 'Pendiente'],
    ];
    metaEl.innerHTML = metaRows
      .map(
        ([label, value]) => `<div class="noc-meta-item">
          <div class="noc-meta-label">${escapeHtml(label)}</div>
          <div class="noc-meta-value">${escapeHtml(value)}</div>
        </div>`
      )
      .join('');
  }

  if (historyEl) {
    const sections = [];
    if (item.observacion) {
      sections.push(`<div class="obs-history-section">
        <div class="obs-history-title">Observación inicial</div>
        <div class="obs-history-text">${escapeHtml(item.observacion)}</div>
      </div>`);
    }
    if (item.observacionDerivacion) {
      sections.push(`<div class="obs-history-section">
        <div class="obs-history-title">Instrucción de remisión (${escapeHtml(item.remitidoPor || 'NOC')})</div>
        <div class="obs-history-text">${escapeHtml(item.observacionDerivacion)}</div>
      </div>`);
    }
    if (item.acciones) {
      sections.push(`<div class="obs-history-section">
        <div class="obs-history-title">Acciones implementadas</div>
        <div class="obs-history-text">${escapeHtml(item.acciones)}</div>
      </div>`);
    }
    if (item.observacionArea) {
      const commentMeta = [
        item.comentarioAt ? formatFriendlyWithFallback(item.comentarioAt) : '',
        item.comentarioPorNombre || '',
      ]
        .filter(Boolean)
        .join(' · ');
      sections.push(`<div class="obs-history-section">
        <div class="obs-history-title-row">
          <span class="obs-history-title">Comentario de Operaciones</span>
          ${commentMeta ? `<span class="obs-history-meta">${escapeHtml(commentMeta)}</span>` : ''}
        </div>
        <div class="obs-history-text">${escapeHtml(item.observacionArea)}</div>
      </div>`);
    }
    historyEl.innerHTML = sections.join('');
    historyEl.classList?.toggle?.('is-hidden', sections.length === 0);
  }

  if (ticketEl) {
    ticketEl.textContent = formatTicketText(buildTecnicoTicketRecord(item));
  }

  el('tecDetailModal')?.classList?.remove?.('is-hidden');
  return true;
}

function closeDetailModal() {
  state.detailId = 0;
  el('tecDetailModal')?.classList?.add?.('is-hidden');
}

async function copyDetailTicket() {
  const text = String(el('tdTicketPrev')?.textContent || '').trim();
  if (!text) return;
  const nav = state.runtime?.navigatorObj;
  const doc = getDoc();
  try {
    if (nav?.clipboard && typeof nav.clipboard.writeText === 'function') {
      await nav.clipboard.writeText(text);
      showToast('Tarjeta copiada');
      return;
    }
  } catch {
    // Fallback to textarea copy
  }
  if (doc?.createElement && doc?.body?.appendChild) {
    try {
      const ta = doc.createElement('textarea');
      ta.value = text;
      doc.body.appendChild(ta);
      ta.select?.();
      doc.execCommand?.('copy');
      ta.remove?.();
      showToast('Tarjeta copiada');
      return;
    } catch {
      // Ignore copy fallback failure
    }
  }
  showToast('No se pudo copiar la tarjeta');
}

function openCommentModal(derivacionId) {
  const item = state.items.find((d) => Number(d.id) === Number(derivacionId));
  if (!item) return;

  state.commentingId = Number(item.id);
  setCommentError('');

  const titleEl = el('tcTitle');
  const baseEl = el('tcBase');
  const obsEl = el('tcObs');
  const modalEl = el('tecCommentModal');

  if (titleEl) {
    titleEl.textContent = `Comentario · ${item.idEvento || `#${item.id}`}`;
  }
  if (baseEl) {
    baseEl.textContent = [item.tipoFalla, item.olt, item.cajaNap ? `NAP: ${item.cajaNap}` : '']
      .filter(Boolean)
      .join(' · ');
  }
  if (obsEl) {
    obsEl.value = item.observacionArea || '';
  }
  modalEl?.classList?.remove?.('is-hidden');
  obsEl?.focus?.();
}

function closeCommentModal() {
  state.commentingId = 0;
  setCommentError('');
  el('tecCommentModal')?.classList?.add?.('is-hidden');
}

async function saveCommentModal() {
  if (state.isSavingComment || !state.commentingId || !state.session) return;
  const obs = String(el('tcObs')?.value || '').trim();
  const saveBtn = el('btnTecSaveComment');
  const targetId = state.commentingId;
  const epoch = state.requestEpoch;
  const { apiBase, fetchImpl } = state.runtime;

  state.isSavingComment = true;
  if (saveBtn) saveBtn.disabled = true;
  setCommentError('');

  try {
    const res = await saveTecnicoDerivacionComentario(
      apiBase,
      state.session.token,
      targetId,
      obs,
      fetchImpl
    );
    if (epoch !== state.requestEpoch || !state.session) return;

    state.loadSeq += 1;
    const updated = res?.data;
    if (updated) {
      const idx = state.items.findIndex((d) => Number(d.id) === targetId);
      if (idx >= 0) {
        state.items[idx] = updated;
      }
      state.stats = computeStatsFromItems(state.items);
    }

    closeCommentModal();
    renderList();
    showToast('Comentario guardado');
  } catch (err) {
    if (epoch !== state.requestEpoch) return;
    if (!handleApiFailure(err, 'No se pudo guardar el comentario')) {
      setCommentError(err?.message || 'Error al guardar el comentario');
    }
  } finally {
    state.isSavingComment = false;
    if (saveBtn) saveBtn.disabled = false;
  }
}

function renderList() {
  renderChips();
  const filtered = getFilteredItems();
  const listEl = el('tecList');
  if (listEl) {
    if (filtered.length === 0) {
      const emptyMsg =
        state.items.length === 0
          ? 'No hay incidencias remitidas en tu departamento en este momento.'
          : 'No hay incidencias que coincidan con el filtro aplicado.';
      listEl.innerHTML = `<div class="tec-empty">${escapeHtml(emptyMsg)}</div>`;
    } else {
      listEl.innerHTML = filtered.map(renderDerivacionCard).join('');
    }
  }
  renderTecnicoMap(filtered);
}

async function markVisibleUnseenDerivaciones() {
  if (!state.session || !isSessionValid(state.session)) return;
  const doc = getDoc();
  if (doc && doc.visibilityState === 'hidden') return;

  const unseenIds = [];
  for (const item of state.items) {
    const id = Number(item?.id || 0);
    if (id > 0 && !item.vistoAt && !state.vistoSentIds.has(id)) {
      unseenIds.push(id);
      state.vistoSentIds.add(id);
    }
  }
  if (unseenIds.length === 0) return;

  const epoch = state.requestEpoch;
  const { apiBase, fetchImpl } = state.runtime;
  try {
    const res = await markTecnicoDerivacionesVisto(
      apiBase,
      state.session.token,
      unseenIds,
      fetchImpl
    );
    if (epoch !== state.requestEpoch || !state.session) return;
    if (res?.vistoAt) {
      const idSet = new Set(unseenIds);
      for (const item of state.items) {
        if (idSet.has(Number(item?.id || 0)) && !item.vistoAt) {
          item.vistoAt = res.vistoAt;
        }
      }
    }
  } catch (err) {
    for (const id of unseenIds) {
      state.vistoSentIds.delete(id);
    }
    if (epoch === state.requestEpoch && (err?.status === 401 || err?.code === 'UNAUTHORIZED')) {
      lockPortal('Tu sesión ha expirado. Inicia sesión nuevamente.');
    }
  }
}

function handleApiFailure(err, fallbackMsg) {
  if (err?.status === 401 || err?.code === 'UNAUTHORIZED') {
    lockPortal('Tu sesión ha expirado. Inicia sesión nuevamente.');
    return true;
  }
  showToast(err?.message || fallbackMsg);
  return false;
}

async function loadDerivaciones({ showFeedback = false, fromPush = false } = {}) {
  if (!state.session || !isSessionValid(state.session)) {
    lockPortal('Tu sesión expiró. Ingresa nuevamente.');
    return false;
  }

  const epoch = state.requestEpoch;
  const seq = (state.loadSeq += 1);
  const { apiBase, fetchImpl } = state.runtime;
  try {
    const res = await fetchTecnicoDerivaciones(apiBase, state.session.token, {}, fetchImpl);
    if (epoch !== state.requestEpoch || seq !== state.loadSeq || !state.session) {
      return false;
    }
    state.items = Array.isArray(res?.data) ? res.data : [];
    state.stats = res?.stats || computeStatsFromItems(state.items);
    const pendingSet = new Set(
      state.items
        .filter((item) => normalizeEstadoKey(item?.estado) === 'PENDIENTE')
        .map((item) => Number(item.id))
    );
    state.unreadItems = state.unreadItems.filter((item) => pendingSet.has(Number(item.id)));

    trackDerivacionNotifications(state.items, { fromPush });
    renderList();
    void markVisibleUnseenDerivaciones();
    void handleHashTarget();
    if (showFeedback) {
      showToast('Listado actualizado');
    }
    return true;
  } catch (err) {
    if (epoch !== state.requestEpoch || !state.session) return false;
    handleApiFailure(err, 'No se pudieron cargar las remisiones');
    return false;
  }
}

async function transitionDerivacionState(
  derivacionId,
  { pendingSet, apiCall, successToast, errorToast }
) {
  const targetId = Number(derivacionId || 0);
  if (!targetId || pendingSet.has(targetId) || !state.session) return;

  const item = state.items.find((d) => Number(d.id) === targetId);
  if (!item) return;

  pendingSet.add(targetId);
  renderList();

  const epoch = state.requestEpoch;
  const { apiBase, fetchImpl } = state.runtime;

  try {
    const res = await apiCall(apiBase, state.session.token, targetId, fetchImpl);
    if (epoch !== state.requestEpoch || !state.session) return;

    state.loadSeq += 1;
    const updated = res?.data;
    if (updated) {
      const idx = state.items.findIndex((d) => Number(d.id) === targetId);
      if (idx >= 0) {
        state.items[idx] = updated;
      } else {
        state.items.unshift(updated);
      }
      state.stats = computeStatsFromItems(state.items);
    }
    state.unreadItems = state.unreadItems.filter((d) => Number(d.id) !== targetId);
    renderTecnicoNotificationCenter();
    renderList();
    showToast(successToast);
  } catch (err) {
    if (epoch !== state.requestEpoch) return;
    handleApiFailure(err, errorToast);
  } finally {
    pendingSet.delete(targetId);
    if (epoch === state.requestEpoch && state.session) {
      renderList();
    }
  }
}

function confirmRecibido(derivacionId) {
  return transitionDerivacionState(derivacionId, {
    pendingSet: state.confirmingIds,
    apiCall: confirmTecnicoDerivacionRecibido,
    successToast: 'Recepción confirmada',
    errorToast: 'No se pudo confirmar la recepción',
  });
}

function finalizeDerivacion(derivacionId) {
  return transitionDerivacionState(derivacionId, {
    pendingSet: state.finalizingIds,
    apiCall: finalizeTecnicoDerivacion,
    successToast: 'Incidencia marcada como finalizada',
    errorToast: 'No se pudo marcar como finalizada',
  });
}

function parseDerivacionHash(hash) {
  const match = String(hash || '').match(/derivacion=(\d+)/i);
  return match ? Number(match[1]) : 0;
}

async function focusDerivacionById(derivacionId) {
  if (!derivacionId || !state.session) return;
  const epoch = state.requestEpoch;
  let needsRender = false;
  if (state.searchQuery) {
    state.searchQuery = '';
    needsRender = true;
  }
  const searchEl = el('tecSearch');
  if (searchEl && searchEl.value !== '') {
    searchEl.value = '';
  }

  let exists = state.items.find((d) => Number(d.id) === Number(derivacionId));
  if (!exists) {
    await loadDerivaciones();
    if (epoch !== state.requestEpoch || !state.session) return;
    exists = state.items.find((d) => Number(d.id) === Number(derivacionId));
    if (!exists) return;
  }

  if (state.activeView !== 'list') {
    setActiveView('list');
  }
  if (state.filterEstado && normalizeEstadoKey(exists.estado) !== state.filterEstado) {
    state.filterEstado = '';
    needsRender = true;
  }
  state.highlightedId = Number(derivacionId);
  needsRender = true;
  if (needsRender) {
    renderList();
  }
  const card = el('tecList')?.querySelector?.(`[data-derivacion-id="${Number(derivacionId)}"]`);
  card?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  if (state.highlightTimer !== null) {
    clearTimeout(state.highlightTimer);
  }
  state.highlightTimer = setTimeout(() => {
    if (state.highlightedId === Number(derivacionId)) {
      state.highlightedId = 0;
      renderList();
    }
    state.highlightTimer = null;
  }, 4000);
  if (typeof state.highlightTimer?.unref === 'function') {
    state.highlightTimer.unref();
  }
}

function handleHashTarget(force = false) {
  const hash = String(state.runtime?.win?.location?.hash || '');
  const targetId = parseDerivacionHash(hash);
  if (targetId <= 0) return;
  if (!force && hash === state.handledHash) return;
  state.handledHash = hash;
  return focusDerivacionById(targetId);
}

function urlBase64ToUint8Array(base64String) {
  const clean = String(base64String ?? '').trim();
  const padding = '='.repeat((4 - (clean.length % 4)) % 4);
  const base64 = (clean + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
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

function serializePushSubscription(sub) {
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
  return { endpoint, keys: { p256dh, auth } };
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

function notifySwTecnicoScope(reg) {
  const msg = { type: 'NOC_PUSH_SET_SCOPE', scope: 'tecnico' };
  try {
    reg?.active?.postMessage?.(msg);
  } catch {
    // Ignore postMessage error
  }
  try {
    const controller = state.runtime?.navigatorObj?.serviceWorker?.controller;
    if (controller && controller !== reg?.active) {
      controller.postMessage?.(msg);
    }
  } catch {
    // Ignore postMessage error
  }
}

async function waitForActiveSw(swContainer, registered) {
  if (!registered || registered.active) return registered;
  const readyPromise = swContainer?.ready;
  if (!readyPromise || typeof readyPromise.then !== 'function') return registered;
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
    if (timerId !== null) clearTimeout(timerId);
  }
}

function resolveSwTarget() {
  return { swUrl: './sw.js', scope: './' };
}

async function ensureSwRegistration() {
  const sw = state.runtime?.navigatorObj?.serviceWorker;
  if (!sw || typeof sw.register !== 'function') return null;
  if (state.swRegistration) {
    notifySwTecnicoScope(state.swRegistration);
    return state.swRegistration;
  }
  try {
    const { swUrl, scope } = resolveSwTarget();
    const reg = await sw.register(swUrl, { scope });
    const resolved = await waitForActiveSw(sw, reg);
    state.swRegistration = resolved || reg;
    notifySwTecnicoScope(state.swRegistration);
    return state.swRegistration;
  } catch {
    return null;
  }
}

async function syncTecnicoPushSubscription() {
  const epoch = state.requestEpoch;
  if (!state.session || !isSessionValid(state.session)) return false;
  const NotificationApi = state.runtime?.NotificationApi;
  if (!NotificationApi || NotificationApi.permission !== 'granted') return false;

  const isStale = () =>
    epoch !== state.requestEpoch || !state.session || !isSessionValid(state.session);

  const { apiBase, fetchImpl } = state.runtime;
  try {
    const keyInfo = await fetchTecnicoPushPublicKey(apiBase, fetchImpl);
    if (isStale()) return false;
    if (!keyInfo?.configured || !keyInfo?.publicKey) {
      state.pushMode = 'local';
      state.pushEnabled = true;
      writeLocalValue(TEC_PUSH_STORAGE_KEY, '1');
      renderPushButton();
      return true;
    }

    const reg = await ensureSwRegistration();
    if (isStale()) return false;
    notifySwTecnicoScope(reg);
    if (!reg?.pushManager || typeof reg.pushManager.subscribe !== 'function') {
      state.pushMode = 'local';
      state.pushEnabled = true;
      writeLocalValue(TEC_PUSH_STORAGE_KEY, '1');
      renderPushButton();
      return true;
    }

    const expectedKey = urlBase64ToUint8Array(keyInfo.publicKey);
    let sub =
      typeof reg.pushManager.getSubscription === 'function'
        ? await reg.pushManager.getSubscription()
        : null;
    if (isStale()) return false;

    if (sub && !isSameApplicationServerKey(sub, expectedKey)) {
      await sub.unsubscribe?.().catch(() => {});
      if (isStale()) return false;
      sub = null;
    }

    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: expectedKey,
      });
      if (isStale()) return false;
    }

    const subJson = serializePushSubscription(sub);
    if (!subJson) return false;

    await subscribeTecnicoPush(apiBase, state.session.token, subJson, fetchImpl);
    if (isStale()) return false;

    state.activeEndpoint = subJson.endpoint;
    state.pushMode = 'push';
    state.pushEnabled = true;
    writeLocalValue(TEC_PUSH_STORAGE_KEY, '1');
    renderPushButton();
    return true;
  } catch (err) {
    if (err?.status === 401 && epoch === state.requestEpoch) {
      lockPortal('Tu sesión expiró. Ingresa nuevamente.');
    }
    return false;
  }
}

async function enableTecnicoPush() {
  const NotificationApi = state.runtime?.NotificationApi;
  if (!NotificationApi) {
    updateIosHint();
    showToast('Las notificaciones Push no están disponibles en este navegador');
    return;
  }

  let permission = NotificationApi.permission;
  if (permission === 'default' && typeof NotificationApi.requestPermission === 'function') {
    permission = await NotificationApi.requestPermission();
  }

  if (permission !== 'granted') {
    state.pushEnabled = false;
    writeLocalValue(TEC_PUSH_STORAGE_KEY, '0');
    renderPushButton();
    showToast('Permiso de notificaciones denegado');
    return;
  }

  const ok = await syncTecnicoPushSubscription();
  if (ok) {
    showToast(
      state.pushMode === 'push'
        ? 'Notificaciones Push activadas (móvil y web)'
        : 'Notificaciones activadas en este navegador'
    );
  } else {
    renderPushButton();
    showToast('No se pudieron activar las notificaciones Push');
  }
}

function tryHealTecnicoPushSubscription() {
  const NotificationApi = state.runtime?.NotificationApi;
  if (
    state.session &&
    isSessionValid(state.session) &&
    state.pushEnabled &&
    NotificationApi?.permission === 'granted' &&
    state.pushMode !== 'push'
  ) {
    void syncTecnicoPushSubscription();
  }
}

async function disableTecnicoPush({ silent = false } = {}) {
  const { apiBase, fetchImpl } = state.runtime;
  const token = state.session?.token || '';
  const prevEndpoint = state.activeEndpoint;

  state.pushEnabled = false;
  state.activeEndpoint = '';
  writeLocalValue(TEC_PUSH_STORAGE_KEY, '0');

  try {
    const reg = state.swRegistration || (await ensureSwRegistration());
    const sub =
      reg?.pushManager && typeof reg.pushManager.getSubscription === 'function'
        ? await reg.pushManager.getSubscription()
        : null;
    const endpoint = String(sub?.endpoint || prevEndpoint || '').trim();
    if (sub && typeof sub.unsubscribe === 'function') {
      await sub.unsubscribe().catch(() => {});
    }
    if (endpoint) {
      await unsubscribeTecnicoPush(apiBase, token, endpoint, fetchImpl).catch(() => {});
    }
  } catch {
    // Ignore offline unsubscribe failures
  }

  renderPushButton();
  if (!silent) {
    showToast('Notificaciones Push desactivadas');
  }
}

async function logoutTecnico() {
  const token = state.session?.token || '';
  const prevEndpoint = state.activeEndpoint;
  const { apiBase, fetchImpl, navigatorObj } = state.runtime;

  stopPolling();
  state.requestEpoch += 1;
  state.pushEnabled = false;
  state.activeEndpoint = '';
  removeLocalValue(TEC_PUSH_STORAGE_KEY);

  try {
    let reg = state.swRegistration;
    if (!reg && navigatorObj?.serviceWorker?.getRegistration) {
      const { scope } = resolveSwTarget();
      reg = await navigatorObj.serviceWorker.getRegistration(scope).catch(() => null);
    }
    const sub =
      reg?.pushManager && typeof reg.pushManager.getSubscription === 'function'
        ? await reg.pushManager.getSubscription().catch(() => null)
        : null;
    const endpoint = String(sub?.endpoint || prevEndpoint || '').trim();
    if (sub && typeof sub.unsubscribe === 'function') {
      await sub.unsubscribe().catch(() => {});
    }
    if (endpoint) {
      await unsubscribeTecnicoPush(apiBase, token, endpoint, fetchImpl).catch(() => {});
    }
  } catch {
    // Ignore logout push errors
  }

  lockPortal('');
}

function handleSwMessage(event) {
  const msg = event?.data;
  if (!msg || typeof msg !== 'object') return;
  if (!state.session || !isSessionValid(state.session)) return;

  if (msg.type === 'NOC_PUSH_RECEIVED') {
    if (msg.data?.type === 'derivacion') {
      const playSound = state.runtime?.playSoundImpl || playNotificationSound;
      void playSound();
      return loadDerivaciones({ fromPush: true });
    }
    return undefined;
  }

  if (msg.type === 'NOC_PUSH_CLICK') {
    if (msg.data?.type === 'derivacion' || msg.data?.derivacionId) {
      const targetId = Number(msg.data?.derivacionId || 0);
      if (targetId > 0) {
        return focusDerivacionById(targetId);
      }
      return loadDerivaciones();
    }
    return undefined;
  }

  if (msg.type === 'NOC_PUSH_SUBSCRIPTION_CHANGED') {
    if (state.pushEnabled) {
      return syncTecnicoPushSubscription();
    }
  }
  return undefined;
}

async function handleLoginSubmit(event) {
  event?.preventDefault?.();
  const pinInput = el('tecPinInput');
  const submitBtn = el('btnTecSubmit');
  const clave = String(pinInput?.value || '').trim();
  if (!clave) {
    setAuthError('Ingresa tu clave de acceso.');
    return;
  }

  setAuthError('');
  if (submitBtn) submitBtn.disabled = true;

  const { apiBase, fetchImpl, storage } = state.runtime;
  try {
    const res = await loginTecnico(apiBase, clave, fetchImpl);
    const session = normalizeLoginResponse(res);
    if (!session) {
      setAuthError('Esta clave pertenece al panel NOC principal (/).');
      return;
    }

    state.session = session;
    state.requestEpoch += 1;
    const epoch = state.requestEpoch;
    writeStoredSession(storage, session);
    if (pinInput) pinInput.value = '';

    unlockPortal();
    await ensureSwRegistration();
    if (epoch !== state.requestEpoch || !state.session) return;

    if (state.pushEnabled) {
      await syncTecnicoPushSubscription();
      if (epoch !== state.requestEpoch || !state.session) return;
    }

    await loadDerivaciones();
    if (epoch !== state.requestEpoch || !state.session) return;
    startPolling();
  } catch (err) {
    if (err?.code === 'INVALID_PORTAL_ROLE') {
      setAuthError('Esta clave pertenece al panel NOC principal (/).');
    } else {
      setAuthError(err?.message || 'Clave de acceso inválida');
    }
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

function wireEvents() {
  const togglePinBtn = el('btnTecTogglePin');
  if (togglePinBtn) {
    togglePinBtn.addEventListener('click', () => {
      const input = el('tecPinInput');
      if (!input) return;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      togglePinBtn.setAttribute('aria-pressed', String(show));
      togglePinBtn.setAttribute('aria-label', show ? 'Ocultar clave' : 'Mostrar clave');
      const useEl = togglePinBtn.querySelector?.('use');
      useEl?.setAttribute?.('href', show ? '#icon-eye-off' : '#icon-eye');
    });
  }

  const authForm = el('tecAuthForm');
  if (authForm) {
    authForm.addEventListener('submit', handleLoginSubmit);
  }

  const chipsEl = el('tecChips');
  if (chipsEl) {
    chipsEl.addEventListener('click', (event) => {
      const btn = event?.target?.closest?.('[data-tec-filter]') ?? event?.target;
      const filter = btn?.dataset?.tecFilter;
      if (filter === undefined) return;
      state.filterEstado = filter;
      renderList();
    });
  }

  const searchInput = el('tecSearch');
  if (searchInput) {
    searchInput.addEventListener('input', (event) => {
      state.searchQuery = String(event?.target?.value ?? searchInput.value ?? '');
      renderList();
    });
  }

  const handleDerivacionActionClick = (event) => {
    const btn = event?.target?.closest?.('[data-tec-action]') ?? event?.target;
    const action = btn?.dataset?.tecAction;
    const id = Number(btn?.dataset?.id || 0);
    if (!action || id <= 0) return undefined;
    if (action === 'confirm') {
      return confirmRecibido(id);
    }
    if (action === 'finalize') {
      return finalizeDerivacion(id);
    }
    if (action === 'open-map') {
      openItemInMap(id);
      return undefined;
    }
    if (action === 'comment') {
      openCommentModal(id);
      return undefined;
    }
    if (action === 'detail') {
      openDetailModal(id);
      return undefined;
    }
    return undefined;
  };

  el('tecList')?.addEventListener('click', handleDerivacionActionClick);
  el('tecMapCanvas')?.addEventListener('click', handleDerivacionActionClick);
  el('tecMapUnmapped')?.addEventListener('click', handleDerivacionActionClick);

  el('btnTecViewList')?.addEventListener('click', () => setActiveView('list'));
  el('btnTecViewMap')?.addEventListener('click', () => setActiveView('map'));
  el('btnTecMapFit')?.addEventListener('click', () => {
    centerFocusedIncident(state.focusedMapItemId, { openPopup: true });
  });

  el('btnTecSaveComment')?.addEventListener('click', () => saveCommentModal());
  el('btnTecCancelComment')?.addEventListener('click', () => closeCommentModal());
  el('btnCloseTecCommentModal')?.addEventListener('click', () => closeCommentModal());
  const commentBackdrop = el('tecCommentModal');
  if (commentBackdrop) {
    commentBackdrop.addEventListener('click', (event) => {
      if (event?.target === commentBackdrop) {
        closeCommentModal();
      }
    });
  }

  el('btnCloseTecDetailModal')?.addEventListener('click', () => closeDetailModal());
  el('btnCloseTecDetailFooter')?.addEventListener('click', () => closeDetailModal());
  el('btnTecCopyTicket')?.addEventListener('click', () => void copyDetailTicket());
  const detailBackdrop = el('tecDetailModal');
  if (detailBackdrop) {
    detailBackdrop.addEventListener('click', (event) => {
      if (event?.target === detailBackdrop) {
        closeDetailModal();
      }
    });
  }

  el('btnTecNotif')?.addEventListener('click', (event) => {
    event?.stopPropagation?.();
    const isOpen = el('tecNotifPanel')?.classList?.contains?.('show');
    setNotifPanelOpen(!isOpen);
  });

  el('btnTecNotifClear')?.addEventListener('click', () => {
    state.unreadItems = [];
    renderTecnicoNotificationCenter();
  });

  el('tecNotifList')?.addEventListener('click', (event) => {
    const itemBtn = event?.target?.closest?.('[data-tec-notif-id]') ?? event?.target;
    const id = Number(itemBtn?.dataset?.tecNotifId || 0);
    if (id <= 0) return;
    state.unreadItems = state.unreadItems.filter((item) => Number(item.id) !== id);
    renderTecnicoNotificationCenter();
    setNotifPanelOpen(false);
    void focusDerivacionById(id);
  });

  el('btnTecRefresh')?.addEventListener('click', () =>
    loadDerivaciones({ showFeedback: true })
  );

  el('btnTecTheme')?.addEventListener('click', () => {
    const next = state.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    writeLocalValue(THEME_STORAGE_KEY, next);
  });

  el('btnTecPush')?.addEventListener('click', () =>
    state.pushEnabled ? disableTecnicoPush() : enableTecnicoPush()
  );

  el('btnTecLogout')?.addEventListener('click', () => logoutTecnico());

  const doc = getDoc();
  if (doc && typeof doc.addEventListener === 'function') {
    const onDocClick = (event) => {
      const wrap = el('tecNotifWrap');
      if (
        el('tecNotifPanel')?.classList?.contains?.('show') &&
        wrap &&
        typeof wrap.contains === 'function' &&
        !wrap.contains(event?.target)
      ) {
        setNotifPanelOpen(false);
      }
    };
    const onKeyDown = (event) => {
      if (event?.key === 'Escape') {
        if (state.detailId > 0) {
          closeDetailModal();
        }
        if (state.commentingId > 0) {
          closeCommentModal();
        }
        if (el('tecNotifPanel')?.classList?.contains?.('show')) {
          setNotifPanelOpen(false);
        }
      }
    };
    const onVisibilityChange = () => {
      if (doc.visibilityState !== 'hidden' && state.session) {
        tryHealTecnicoPushSubscription();
        void markVisibleUnseenDerivaciones();
        if (state.pollTimer !== null) {
          void loadDerivaciones();
        }
      }
    };
    doc.addEventListener('click', onDocClick);
    doc.addEventListener('keydown', onKeyDown);
    doc.addEventListener('visibilitychange', onVisibilityChange);
    state.cleanups.push(() => {
      doc.removeEventListener?.('click', onDocClick);
      doc.removeEventListener?.('keydown', onKeyDown);
      doc.removeEventListener?.('visibilitychange', onVisibilityChange);
    });
  }

  const win = state.runtime?.win;
  if (win && typeof win.addEventListener === 'function') {
    const onHash = () => handleHashTarget(true);
    const onOnline = () => {
      tryHealTecnicoPushSubscription();
      if (state.pollTimer !== null && state.session) {
        void loadDerivaciones();
      }
    };
    const onPrimeAudio = () => {
      primeNotificationAudio();
      win.removeEventListener?.('click', onPrimeAudio);
    };
    win.addEventListener('hashchange', onHash);
    win.addEventListener('online', onOnline);
    win.addEventListener('click', onPrimeAudio);
    state.cleanups.push(() => {
      win.removeEventListener?.('hashchange', onHash);
      win.removeEventListener?.('online', onOnline);
      win.removeEventListener?.('click', onPrimeAudio);
    });
  }

  const sw = state.runtime?.navigatorObj?.serviceWorker;
  if (sw && typeof sw.addEventListener === 'function') {
    const onMsg = (evt) => handleSwMessage(evt);
    sw.addEventListener('message', onMsg);
    state.cleanups.push(() => sw.removeEventListener?.('message', onMsg));
  }
}

/**
 * Bootstraps the isolated technician portal with injectable browser dependencies for testing.
 */
export async function bootstrapTecnicos({
  doc = typeof document !== 'undefined' ? document : null,
  win = typeof window !== 'undefined' ? window : null,
  storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null,
  localStorageObj = typeof localStorage !== 'undefined' ? localStorage : null,
  fetchImpl = globalThis.fetch,
  navigatorObj = typeof navigator !== 'undefined' ? navigator : null,
  NotificationApi = typeof globalThis.Notification === 'function' ? globalThis.Notification : null,
  playSoundImpl = playNotificationSound,
  leafletApi = null,
  apiBase = DEFAULT_API_BASE,
  pollIntervalMs = TECNICO_POLL_INTERVAL_MS,
} = {}) {
  state.runtime = {
    doc,
    win,
    storage,
    localStorageObj,
    fetchImpl,
    navigatorObj,
    NotificationApi,
    playSoundImpl: typeof playSoundImpl === 'function' ? playSoundImpl : playNotificationSound,
    leafletApi,
    apiBase,
    pollIntervalMs,
  };

  state.pushEnabled = readLocalValue(TEC_PUSH_STORAGE_KEY) === '1';
  applyTheme(readLocalValue(THEME_STORAGE_KEY));
  updateIosHint();
  wireEvents();

  const stored = readStoredSession(storage);
  if (!stored) {
    lockPortal('');
    return;
  }

  state.session = stored;
  const epoch = state.requestEpoch;
  unlockPortal();

  try {
    const me = await fetchTecnicoMe(apiBase, stored.token, fetchImpl);
    if (epoch !== state.requestEpoch || !state.session) return;
    if (me?.user?.rol && me.user.rol !== 'tecnico') {
      lockPortal('Esta clave pertenece al panel NOC principal (/).');
      return;
    }
    if (me?.user) {
      state.session = {
        ...state.session,
        userId: me.user.id ?? state.session.userId,
        nombre: String(me.user.nombre || state.session.nombre),
        area: String(me.user.area || state.session.area),
      };
      writeStoredSession(storage, state.session);
      renderUserMeta();
    }
  } catch (err) {
    if (epoch !== state.requestEpoch || !state.session) return;
    if (err?.status === 401 || err?.status === 403) {
      lockPortal('Tu sesión expiró. Ingresa nuevamente.');
      return;
    }
  }

  await ensureSwRegistration();
  if (epoch !== state.requestEpoch || !state.session) return;

  if (state.pushEnabled) {
    await syncTecnicoPushSubscription();
    if (epoch !== state.requestEpoch || !state.session) return;
  }

  await loadDerivaciones();
  if (epoch !== state.requestEpoch || !state.session) return;
  startPolling();
}

if (typeof document !== 'undefined' && document.getElementById('tecAuthGate')) {
  bootstrapTecnicos();
}
