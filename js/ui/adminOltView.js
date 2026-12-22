import { ADMINOLT_POLL_INTERVAL_MS } from '../config.js';
import {
  buildAdminOltStateMap,
  computeAdminOltStats,
  detectAdminOltStateChanges,
  filterAdminOltItems,
  filterMonitoredOlts,
} from '../domain/adminOlt.js';
import { filterAllowedAdminOltChanges } from '../domain/notificationTargets.js';
import { escapeHtml } from '../domain/formatters.js';
import { fetchAdminOltStatus } from '../services/api.js';
import { createBackgroundInterval } from '../services/backgroundKeepAlive.js';
import { store } from '../state/store.js';
import { $, showToast } from './dom.js';
import { renderIcon } from './icons.js';
import {
  addAdminOltAlerts,
  dismissAdminOltAlert,
  renderNotificationCenter,
} from './notificationCenter.js';
import { notifyAdminOltChangesPush } from './pushNotifications.js';
import { playNotificationSound } from './sound.js';

let olts = [];
let hubOnus = [];
let fetchedAt = '';
let lastSyncMs = 0;
let lastError = '';
let isLoading = false;
let isDisabled = false;
let disabledAt = null;
let disabledBy = null;
let pollHandle = null;

let hasBaseline = false;
let prevStateMap = {};
let mutedNotificationKeys = new Set();
let mutedKeysSyncedFromResponse = false;

let statusFilter = '';
let searchQuery = '';

let fetchStatusFn = fetchAdminOltStatus;
let activePollIntervalMs = ADMINOLT_POLL_INTERVAL_MS;
let onNavigateToAdminOltFn = null;
let onDataUpdatedFn = null;
let playSoundFn = playNotificationSound;
let notifyChangesPushFn = notifyAdminOltChangesPush;

export function getAdminOltSnapshot() {
  return {
    olts,
    hubOnus,
    fetchedAt,
    lastError,
    isLoading,
    disabled: isDisabled,
    disabledAt,
    disabledBy,
  };
}

/**
 * Updates the locally cached set of muted AdminOLT notification keys.
 */
export function setAdminOltMutedNotificationKeys(keys = []) {
  mutedNotificationKeys = new Set(
    Array.isArray(keys) ? keys.map((k) => String(k ?? '').trim()).filter(Boolean) : []
  );
  mutedKeysSyncedFromResponse = false;
}

/**
 * Updates the local paused state for AdminOLT (e.g. right after a superadmin toggle).
 */
export function setAdminOltIntegrationDisabled({
  disabled,
  disabledAt: at = null,
  disabledBy: by = null,
} = {}) {
  isDisabled = Boolean(disabled);
  disabledAt = isDisabled ? at ?? null : null;
  disabledBy = isDisabled ? by ?? null : null;
  if (isDisabled) {
    olts = [];
    hubOnus = [];
    fetchedAt = '';
    lastError = '';
    hasBaseline = false;
    prevStateMap = {};
    lastSyncMs = Date.now();
  }
  renderAdminOltView();
  onDataUpdatedFn?.();
}

function renderPausedState() {
  const atLine = disabledAt ? ` (${escapeHtml(disabledAt)})` : '';
  return `<div class="integration-paused-notice">
    <strong>${renderIcon('lock', 'icon-sm')} AdminOLT desactivado temporalmente</strong>
    <span>La integración con AdminOLT fue pausada temporalmente${atLine} hasta nuevo aviso.</span>
  </div>`;
}

let boundElements = new WeakSet();
let boundDocuments = new WeakSet();
let boundWindows = new WeakSet();

function getStatusPillClass(statusCode) {
  if (statusCode === 'online') return 'finalizacion';
  if (statusCode === 'offline') return 'danger';
  return 'actualizacion';
}

function renderStatusPill(statusCode, statusLabel, fallbackLabel = 'Desconocido') {
  const pillClass = getStatusPillClass(statusCode);
  const label = escapeHtml(statusLabel || fallbackLabel);
  return `<span class="status-pill ${pillClass}">
    <span class="status-dot"></span>
    <span>${label}</span>
  </span>`;
}

function renderErrorState(message) {
  return `<div class="empty adminolt-error-state">
    <div>No se pudo consultar AdminOLT: <b>${escapeHtml(message)}</b></div>
    <div class="mt-md">
      <button type="button" class="btn btn-compact" data-action="adminolt-retry">
        ${renderIcon('refresh', 'icon-xs')}<span>Reintentar</span>
      </button>
    </div>
  </div>`;
}

function syncAdminOltTabs() {
  document.querySelectorAll('#adminOltChips .filter-btn').forEach((btn) => {
    btn.classList.toggle('active', (btn.dataset.adminoltStatus || '') === statusFilter);
  });
}

function updateAdminOltTabCounts(stats) {
  const map = {
    '': stats.totalOlts,
    online: stats.oltsOnline,
    offline: stats.oltsOffline,
  };
  document.querySelectorAll('#adminOltChips [data-adminolt-count]').forEach((el) => {
    const key = el.dataset.adminoltCount ?? '';
    el.textContent = String(map[key] ?? 0);
  });
}

function renderAdminOltKpiCards(stats) {
  const container = $('adminOltKpiGrid');
  if (!container) return;

  const cards = [
    {
      kpi: '',
      icon: 'server',
      dark: false,
      value: stats.totalOlts,
      label: 'OLTs monitoreadas',
      active: statusFilter === '',
    },
    {
      kpi: 'online',
      icon: 'check-circle',
      dark: false,
      value: stats.oltsOnline,
      label: 'OLTs Online',
      active: statusFilter === 'online',
    },
    {
      kpi: 'offline',
      icon: 'alert-triangle',
      dark: true,
      value: stats.oltsOffline,
      label: 'OLTs Offline',
      active: statusFilter === 'offline',
    },
    {
      kpi: 'hub-online',
      icon: 'activity',
      dark: false,
      value: `${stats.hubsOnline}/${stats.totalHubs}`,
      label: 'HUBs Online',
      active: false,
    },
  ];

  container.innerHTML = cards
    .map(
      (card) => `<button type="button" class="kpi-card ${card.active ? 'active' : ''}" data-adminolt-kpi="${escapeHtml(card.kpi)}">
        <div class="kpi-top">
          <span class="kpi-icon ${card.dark ? 'kpi-icon--dark' : ''}">${renderIcon(card.icon, 'icon-lg')}</span>
          <span class="kpi-arrow">${renderIcon('chevron-right', 'icon-sm')}</span>
        </div>
        <div class="kpi-value">${escapeHtml(String(card.value))}</div>
        <div class="kpi-label">${escapeHtml(card.label)}</div>
      </button>`
    )
    .join('');
}

function updateAdminOltSyncInfo() {
  const infoEl = $('adminOltSyncInfo');
  if (!infoEl) return;

  if (isDisabled) {
    infoEl.textContent = 'AdminOLT desactivado temporalmente';
    return;
  }
  if (isLoading && !olts.length && !hubOnus.length) {
    infoEl.textContent = 'Consultando AdminOLT…';
    return;
  }
  if (!fetchedAt) {
    infoEl.textContent = lastError ? 'Sin sincronizar con AdminOLT' : 'Listo para sincronizar';
    return;
  }

  const timeLabel = new Date(fetchedAt).toLocaleTimeString('es-VE');
  infoEl.textContent = `Actualizado ${timeLabel} · ${olts.length} OLTs · ${hubOnus.length} HUBs (auto cada 60s)`;
}

function updateAdminOltBanner() {
  const banner = $('adminOltBanner');
  if (!banner) return;

  if (lastError && (olts.length > 0 || hubOnus.length > 0)) {
    banner.className = 'banner warn show';
    banner.innerHTML = `<span class="banner-inner">${renderIcon('alert-triangle', 'icon-sm')}<span><b>No se pudo actualizar AdminOLT:</b> ${escapeHtml(lastError)}. Mostrando la última lectura sincronizada.</span></span><button type="button" class="btn-action btn-update" data-action="adminolt-retry">${renderIcon('refresh', 'icon-xs')}Reintentar</button>`;
    return;
  }

  banner.className = 'banner';
  banner.innerHTML = '';
}

function renderHubOnuCard(hub) {
  const statusCode = String(hub?.statusCode || 'unknown');
  const offlineClass = statusCode === 'offline' ? ' is-offline' : '';
  const displayName = escapeHtml(hub?.displayName || hub?.sourceName || 'HUB');
  const sourceName = escapeHtml(hub?.sourceName || '');
  const oltName = escapeHtml(hub?.oltName || 'Sin OLT asignada');

  return `<div class="adminolt-hub-card${offlineClass}" data-hub-key="${escapeHtml(hub?.key || '')}">
    <div class="adminolt-hub-top">
      <div class="adminolt-hub-name">${displayName}</div>
      ${renderStatusPill(statusCode, hub?.statusLabel, 'No encontrada')}
    </div>
    <div class="adminolt-hub-meta">
      <span class="adminolt-hub-olt">OLT: <b>${oltName}</b></span>
      ${sourceName ? `<span class="adminolt-hub-source">${sourceName}</span>` : ''}
    </div>
  </div>`;
}

function renderHubOnuList(filteredHubs) {
  const subtitle = $('adminOltHubSubtitle');
  if (subtitle) {
    subtitle.textContent = `${filteredHubs.length} de ${hubOnus.length} HUBs`;
  }

  const container = $('adminOltHubList');
  if (!container) return;

  if (isDisabled) {
    container.innerHTML = renderPausedState();
    return;
  }

  if (hubOnus.length === 0 && isLoading) {
    container.innerHTML = '<div class="empty">Consultando ONUs HUB en AdminOLT…</div>';
    return;
  }

  if (hubOnus.length === 0 && lastError) {
    container.innerHTML = renderErrorState(lastError);
    return;
  }

  if (filteredHubs.length === 0) {
    container.innerHTML = '<div class="empty">Sin ONUs HUB para mostrar con los filtros actuales.</div>';
    return;
  }

  container.innerHTML = `<div class="adminolt-hub-grid">${filteredHubs.map(renderHubOnuCard).join('')}</div>`;
}

function renderOltRow(olt) {
  const statusCode = String(olt?.statusCode || 'unknown');
  const totalOnus = Number.isFinite(Number(olt?.totalOnus)) ? Math.max(0, Math.trunc(Number(olt.totalOnus))) : 0;
  const uptimeText = escapeHtml(olt?.uptime || olt?.uptimeShort || '—');

  return `<tr data-olt-key="${escapeHtml(olt?.key || '')}">
    <td data-label="Nombre"><span class="adminolt-olt-name">${escapeHtml(olt?.name || '—')}</span></td>
    <td data-label="Estado actual">${renderStatusPill(statusCode, olt?.statusLabel, 'Desconocido')}</td>
    <td data-label="ONU's"><span class="adminolt-onus-count">${escapeHtml(String(totalOnus))}</span></td>
    <td data-label="Tiempo encendidas"><span class="adminolt-uptime">${uptimeText}</span></td>
  </tr>`;
}

function renderOltTable(filteredOlts) {
  const subtitle = $('adminOltSubtitle');
  if (subtitle) {
    subtitle.textContent = `${filteredOlts.length} de ${olts.length} OLTs`;
  }

  const container = $('adminOltTable');
  if (!container) return;

  if (isDisabled) {
    container.innerHTML = renderPausedState();
    return;
  }

  if (olts.length === 0 && isLoading) {
    container.innerHTML = '<div class="empty">Consultando OLTs en AdminOLT…</div>';
    return;
  }

  if (olts.length === 0 && lastError) {
    container.innerHTML = renderErrorState(lastError);
    return;
  }

  if (filteredOlts.length === 0) {
    container.innerHTML = '<div class="empty">Sin OLTs para mostrar con los filtros actuales.</div>';
    return;
  }

  container.innerHTML = `<div class="adminolt-table-wrap">
    <table class="adminolt-table">
      <thead>
        <tr>
          <th>Nombre</th>
          <th>Estado actual</th>
          <th>ONU&#39;s</th>
          <th>Tiempo encendidas</th>
        </tr>
      </thead>
      <tbody>${filteredOlts.map(renderOltRow).join('')}</tbody>
    </table>
  </div>`;
}

/**
 * Renders KPI cards, filter tabs, HUB ONU panel, OLT table, sync strip, and warning banner.
 */
export function renderAdminOltView() {
  const stats = computeAdminOltStats({ olts, hubOnus });
  updateAdminOltTabCounts(stats);
  renderAdminOltKpiCards(stats);
  syncAdminOltTabs();
  updateAdminOltSyncInfo();
  updateAdminOltBanner();

  const query = $('adminOltSearch') ? $('adminOltSearch').value : searchQuery;
  searchQuery = query;

  const filtered = filterAdminOltItems(
    { olts, hubOnus },
    { status: statusFilter, query }
  );

  renderHubOnuList(filtered.hubOnus);
  renderOltTable(filtered.olts);
}

function setRefreshButtonBusy(busy) {
  const btn = $('btnAdminOltRefresh');
  if (!btn) return;
  btn.disabled = busy;
}

function trackAdminOltStateChanges(snapshot) {
  if (!hasBaseline) {
    hasBaseline = true;
    prevStateMap = buildAdminOltStateMap(snapshot);
    renderNotificationCenter();
    return;
  }

  const rawChanges = detectAdminOltStateChanges(prevStateMap, snapshot);
  prevStateMap = buildAdminOltStateMap(snapshot, prevStateMap);
  const changes = filterAllowedAdminOltChanges(rawChanges, mutedNotificationKeys);

  if (changes.length > 0) {
    addAdminOltAlerts(changes);
    void playSoundFn();
    void notifyChangesPushFn(changes);
    const first = changes[0];
    const message =
      changes.length === 1
        ? `AdminOLT · ${first.name}: ${first.prevStatusLabel} → ${first.nextStatusLabel}`
        : `AdminOLT · ${changes.length} cambios de estado`;
    showToast(message, first.nextStatusCode === 'offline' ? 'alert-triangle' : 'bell');
    return;
  }

  renderNotificationCenter();
}

/**
 * Fetches live OLT and HUB ONU status from /api/adminolt/status, updates the view,
 * and triggers notifications for known-to-known status transitions after baseline.
 */
export async function loadAdminOltStatus({ manual = false, forceRefresh = false } = {}) {
  if (isLoading) return false;

  isLoading = true;
  setRefreshButtonBusy(true);
  updateAdminOltSyncInfo();
  if (!olts.length && !hubOnus.length) {
    renderAdminOltView();
    onDataUpdatedFn?.();
  }

  try {
    const res = await fetchStatusFn(store.apiBaseUrl, { refresh: forceRefresh });
    if (res?.disabled === true) {
      olts = [];
      hubOnus = [];
      fetchedAt = '';
      lastError = '';
      isDisabled = true;
      disabledAt = res?.disabledAt ?? null;
      disabledBy = res?.disabledBy ?? null;
      hasBaseline = false;
      prevStateMap = {};
      lastSyncMs = Date.now();
      isLoading = false;
      renderAdminOltView();
      onDataUpdatedFn?.();
      if (manual) {
        showToast('AdminOLT está desactivado temporalmente', 'lock');
      }
      return true;
    }
    isDisabled = false;
    disabledAt = null;
    disabledBy = null;
    if (Array.isArray(res?.mutedNotificationKeys)) {
      mutedNotificationKeys = new Set(
        res.mutedNotificationKeys.map((k) => String(k ?? '').trim()).filter(Boolean)
      );
      mutedKeysSyncedFromResponse = true;
    } else if (mutedKeysSyncedFromResponse) {
      mutedNotificationKeys.clear();
      mutedKeysSyncedFromResponse = false;
    }
    const nextOlts = filterMonitoredOlts(Array.isArray(res?.olts) ? res.olts : []);
    const nextHubs = Array.isArray(res?.hubOnus) ? res.hubOnus : [];

    olts = nextOlts;
    hubOnus = nextHubs;
    fetchedAt = String(res?.fetchedAt || new Date().toISOString());
    lastSyncMs = Date.now();
    lastError = '';
    isLoading = false;

    trackAdminOltStateChanges({ olts: nextOlts, hubOnus: nextHubs });
    renderAdminOltView();
    onDataUpdatedFn?.();

    if (manual) {
      showToast(`AdminOLT actualizado · ${olts.length} OLTs`, 'check-circle');
    }
    return true;
  } catch (err) {
    lastError = err instanceof Error && err.message ? err.message : 'Error al consultar AdminOLT';
    isLoading = false;
    renderAdminOltView();
    onDataUpdatedFn?.();
    if (manual) {
      showToast(lastError, 'alert-triangle');
    }
    return false;
  } finally {
    isLoading = false;
    setRefreshButtonBusy(false);
    updateAdminOltSyncInfo();
  }
}

/**
 * Stops the background Web Worker polling timer for AdminOLT.
 */
export function stopAdminOltPolling() {
  if (pollHandle !== null) {
    pollHandle.stop();
    pollHandle = null;
  }
}

/**
 * Starts background Web Worker polling for AdminOLT and loads immediately when stale.
 */
export function startAdminOltPolling() {
  const stale = lastSyncMs === 0 || Date.now() - lastSyncMs >= activePollIntervalMs;
  if (stale && !isLoading) {
    void loadAdminOltStatus({ manual: false, forceRefresh: false });
  } else {
    renderAdminOltView();
  }

  if (pollHandle === null) {
    pollHandle = createBackgroundInterval(() => {
      if (!isLoading) {
        void loadAdminOltStatus({ manual: false, forceRefresh: false });
      }
    }, activePollIntervalMs);
  }
}

/**
 * Resets all AdminOLT view state, polling timers, and dependency overrides (used in tests).
 */
export function resetAdminOltViewState() {
  stopAdminOltPolling();
  olts = [];
  hubOnus = [];
  fetchedAt = '';
  lastSyncMs = 0;
  lastError = '';
  isLoading = false;
  isDisabled = false;
  disabledAt = null;
  disabledBy = null;
  hasBaseline = false;
  prevStateMap = {};
  mutedNotificationKeys = new Set();
  mutedKeysSyncedFromResponse = false;
  statusFilter = '';
  searchQuery = '';
  fetchStatusFn = fetchAdminOltStatus;
  activePollIntervalMs = ADMINOLT_POLL_INTERVAL_MS;
  onNavigateToAdminOltFn = null;
  onDataUpdatedFn = null;
  playSoundFn = playNotificationSound;
  notifyChangesPushFn = notifyAdminOltChangesPush;
  boundElements = new WeakSet();
}

function applyStatusFilter(nextStatus) {
  statusFilter = nextStatus;
  renderAdminOltView();
}

function bindOnce(el, type, handler) {
  if (!el || boundElements.has(el)) return;
  boundElements.add(el);
  el.addEventListener(type, handler);
}

function handleRetryClick(event) {
  const actionEl = event.target.closest('[data-action]');
  if (actionEl?.dataset.action === 'adminolt-retry') {
    void loadAdminOltStatus({ manual: true, forceRefresh: true });
  }
}

/**
 * Initializes the AdminOLT view, DOM event bindings, notification click handler,
 * and background visibility/network catch-up listeners.
 */
export function initAdminOltView({
  fetchStatusImpl = fetchAdminOltStatus,
  pollIntervalMs = ADMINOLT_POLL_INTERVAL_MS,
  onNavigateToAdminOlt = null,
  onDataUpdated = null,
  playSoundImpl = playNotificationSound,
  notifyChangesPushImpl = notifyAdminOltChangesPush,
} = {}) {
  fetchStatusFn = fetchStatusImpl;
  activePollIntervalMs =
    Number(pollIntervalMs) > 0 ? Number(pollIntervalMs) : ADMINOLT_POLL_INTERVAL_MS;
  onNavigateToAdminOltFn = typeof onNavigateToAdminOlt === 'function' ? onNavigateToAdminOlt : null;
  onDataUpdatedFn = typeof onDataUpdated === 'function' ? onDataUpdated : null;
  playSoundFn = typeof playSoundImpl === 'function' ? playSoundImpl : playNotificationSound;
  notifyChangesPushFn =
    typeof notifyChangesPushImpl === 'function' ? notifyChangesPushImpl : notifyAdminOltChangesPush;

  bindOnce($('adminOltSearch'), 'input', (event) => {
    searchQuery = event.target.value || '';
    renderAdminOltView();
  });

  bindOnce($('adminOltChips'), 'click', (event) => {
    const btn = event.target.closest('.filter-btn');
    if (!btn) return;
    applyStatusFilter(btn.dataset.adminoltStatus || '');
  });

  bindOnce($('adminOltKpiGrid'), 'click', (event) => {
    const btn = event.target.closest('[data-adminolt-kpi]');
    if (!btn) return;
    const targetKpi = btn.dataset.adminoltKpi || '';
    applyStatusFilter(targetKpi === 'hub-online' ? 'online' : targetKpi);
  });

  bindOnce($('btnAdminOltRefresh'), 'click', () => {
    void loadAdminOltStatus({ manual: true, forceRefresh: true });
  });

  bindOnce($('adminOltBanner'), 'click', handleRetryClick);
  bindOnce($('adminOltHubList'), 'click', handleRetryClick);
  bindOnce($('adminOltTable'), 'click', handleRetryClick);

  bindOnce($('nocNotifList'), 'click', (event) => {
    const item = event.target.closest('[data-notif-adminolt]');
    if (!item) return;
    dismissAdminOltAlert(item.dataset.notifAdminolt);
    $('nocNotifPanel')?.classList.remove('show');
    $('btnNocNotif')?.setAttribute('aria-expanded', 'false');
    onNavigateToAdminOltFn?.();
  });

  if (typeof document !== 'undefined' && !boundDocuments.has(document)) {
    boundDocuments.add(document);
    document.addEventListener('visibilitychange', () => {
      if (
        document.visibilityState !== 'hidden' &&
        pollHandle !== null &&
        !isLoading &&
        Date.now() - lastSyncMs >= activePollIntervalMs
      ) {
        void loadAdminOltStatus({ manual: false, forceRefresh: false });
      }
    });
  }

  if (
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function' &&
    !boundWindows.has(window)
  ) {
    boundWindows.add(window);
    window.addEventListener('online', () => {
      if (pollHandle !== null && !isLoading) {
        void loadAdminOltStatus({ manual: false, forceRefresh: false });
      }
    });
  }
}
