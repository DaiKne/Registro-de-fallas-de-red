import { AUTH_ROLES, GESTION_CACHE_TTL_MS, POLL_INTERVAL_MS } from './config.js';
import { formatTicketText } from './domain/formatters.js';
import {
  fetchAuthMe,
  fetchCatalogs,
  fetchRegistros,
  fetchSystemNotificationTargets,
  setUnauthorizedHandler,
} from './services/api.js';
import {
  clearSession,
  getSessionRemainingMs,
  getSessionToken,
  isPageAllowed,
  loadSession,
} from './services/auth.js';
import {
  acquireBackgroundKeepAliveLock,
  createBackgroundInterval,
} from './services/backgroundKeepAlive.js';
import {
  applyIncrementalRows,
  applySyncedRows,
  setCatalogs,
  store,
} from './state/store.js';
import {
  getAdminOltSnapshot,
  initAdminOltView,
  loadAdminOltStatus,
  setAdminOltIntegrationDisabled,
  setAdminOltMutedNotificationKeys,
  startAdminOltPolling,
  stopAdminOltPolling,
} from './ui/adminOltView.js';
import {
  applyRolePermissions,
  hideAuthGate,
  initAuthView,
  showAuthGate,
} from './ui/authView.js';
import { initCierreView, prepareCierre, refreshCierreEvents } from './ui/cierreView.js';
import { $, showToast } from './ui/dom.js';
import {
  initExportView,
  refreshCierresAvailability,
  refreshNotificacionesAvailability,
  refreshOrdenesSaeAvailability,
  updateExportSummary,
} from './ui/exportView.js';
import {
  initGestionView,
  loadActiveGestionTabData,
  renderGestionView,
} from './ui/gestionView.js';
import {
  initNotificacionesGestion,
  invalidateNotificacionesGestionCache,
  resetNotificacionesGestionState,
} from './ui/notificacionesGestion.js';
import {
  initOrdenesSaeGestion,
  invalidateOrdenesSaeGestionCache,
  resetOrdenesSaeGestionState,
} from './ui/ordenesSaeGestion.js';
import {
  initRemitidosGestion,
  invalidateRemitidosGestionCache,
  resetRemitidosGestionState,
} from './ui/remitidosGestion.js';
import {
  initReportesGestion,
  resetReportesGestionState,
  syncReportesGestionCountBadge,
} from './ui/reportesGestion.js';
import {
  initSistemaGestion,
  resetSistemaGestionState,
} from './ui/sistemaGestion.js';
import {
  initUsuariosGestion,
  resetUsuariosGestionState,
} from './ui/usuariosGestion.js';
import {
  initLiveView,
  renderLiveList,
  setConnectionStatus,
} from './ui/liveView.js';
import { initMultiselect, populateOlts } from './ui/multiselect.js';
import {
  getNocSnapshot,
  initNocView,
  loadNocOrders,
  openNocOrderDetail,
  setNocIntegrationDisabled,
  startNocPolling,
  stopNocPolling,
} from './ui/nocView.js';
import { initOverviewView, renderOverviewView } from './ui/overviewView.js';
import {
  initOrdenesSaeView,
  loadOrdenesSae,
  resetOrdenesSaeViewState,
} from './ui/ordenesSaeView.js';
import {
  initPushNotifications,
  unsubscribePushOnLogout,
} from './ui/pushNotifications.js';
import {
  initRemitirModal,
  openRemitirModal,
  resetRemitirModalState,
} from './ui/remitirModal.js';
import {
  initRemitidosView,
  loadRemitidos,
  openRemitidoDetailModal,
  pollOperacionesNotifications,
  resetRemitidosViewState,
  startRemitidosNotificationsPolling,
  stopRemitidosNotificationsPolling,
} from './ui/remitidosView.js';
import {
  fillDefaultDateTime,
  handleEstadoChange,
  initRegisterView,
  openRegisterModal,
  populateCatalogSelects,
} from './ui/registerView.js';
import { initSheetModal, openSheet } from './ui/sheetModal.js';
import {
  getSmartOltSnapshot,
  initSmartOltView,
  refreshSmartOltView,
  setSmartOltIntegrationDisabled,
  setSmartOltMutedNotificationKeys,
  startSmartOltPolling,
  stopSmartOltPolling,
} from './ui/smartOltView.js';
import { initTheme } from './ui/theme.js';
import {
  initTicketView,
  openTicketFor,
  renderTicketTable,
  showDirectTicket,
} from './ui/ticketView.js';

const PAGE_TITLES = {
  live: 'Vista general',
  noc: 'NOC · Órdenes técnicas',
  adminolt: 'AdminOLT',
  smartolt: 'SmartOLT',
  ticket: 'Reportes',
  remitidos: 'Remitidos',
  cierre: 'Cierre de jornada',
  ordenesSae: 'Historial SAE',
  export: 'Exportación de datos',
  gestion: 'Gestión de catálogos',
};

const REGISTROS_SYNC_PAGES = new Set(['live', 'ticket', 'cierre', 'export']);

let activeSession = null;
let sessionExpiryTimer = null;
let initializedDoc = null;
let lifecycleDoc = null;
let themeDoc = null;
let pendingDeepLink = null;

function updateTopbarDate() {
  const dateEl = $('topbarDate');
  if (!dateEl) return;
  const formatted = new Intl.DateTimeFormat('es-ES', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(new Date());
  dateEl.textContent = formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

function setMobileMenuOpen(isOpen) {
  const sidebar = $('sidebar');
  const backdrop = $('sidebarBackdrop');
  const toggleBtn = $('btnMenuToggle');
  if (!sidebar || !backdrop || !toggleBtn) return;

  sidebar.classList.toggle('open', isOpen);
  backdrop.classList.toggle('show', isOpen);
  document.body.classList.toggle('menu-open', isOpen);
  toggleBtn.setAttribute('aria-expanded', String(isOpen));
}

function closeMobileMenu() {
  setMobileMenuOpen(false);
}

function clearSessionExpiryTimer() {
  if (sessionExpiryTimer !== null) {
    clearTimeout(sessionExpiryTimer);
    sessionExpiryTimer = null;
  }
}

function closeAllModals() {
  document.querySelectorAll('.sheet').forEach((sheet) => {
    sheet.classList.remove('show');
  });
  $('nocNotifPanel')?.classList.remove('show');
  $('btnNocNotif')?.setAttribute('aria-expanded', 'false');
  closeMobileMenu();
}

function stopAllBackgroundActivity({ preserveSystemDestroyed = false } = {}) {
  if (pollHandle !== null) {
    pollHandle.stop();
    pollHandle = null;
  }
  if (keepAliveLock) {
    keepAliveLock.release();
    keepAliveLock = null;
  }
  stopNocPolling();
  stopAdminOltPolling();
  stopSmartOltPolling();
  stopRemitidosNotificationsPolling();
  resetOrdenesSaeViewState();
  resetRemitidosViewState();
  resetUsuariosGestionState();
  resetRemitidosGestionState();
  resetNotificacionesGestionState();
  resetOrdenesSaeGestionState();
  resetReportesGestionState();
  resetSistemaGestionState({ preserveDestroyedResult: preserveSystemDestroyed });
  resetRemitirModalState();
  lastCatalogsLoadedAt = 0;
  lastCatalogsApiBase = '';
}

function lockApp({ message = '' } = {}) {
  clearSessionExpiryTimer();
  clearSession();
  activeSession = null;
  stopAllBackgroundActivity();
  closeAllModals();
  showAuthGate({ message });
}

function handleSessionExpired() {
  lockApp({
    message: 'Tu sesión expiró tras 6 horas. Ingresa tu PIN para continuar.',
  });
}

function ensureActiveSession() {
  if (!activeSession) {
    return false;
  }
  const current = loadSession();
  if (!current) {
    handleSessionExpired();
    return false;
  }
  activeSession = current;
  return true;
}

function scheduleSessionExpiry(session) {
  clearSessionExpiryTimer();
  const remainingMs = getSessionRemainingMs(session);
  if (remainingMs <= 0) {
    handleSessionExpired();
    return;
  }
  sessionExpiryTimer = setTimeout(() => {
    sessionExpiryTimer = null;
    handleSessionExpired();
  }, remainingMs);
  if (typeof sessionExpiryTimer?.unref === 'function') {
    sessionExpiryTimer.unref();
  }
}

function navigateTo(pageName, { skipRegistrosSync = false } = {}) {
  if (activeSession && !ensureActiveSession()) {
    return;
  }

  if (activeSession && !isPageAllowed(activeSession.role, pageName)) {
    pageName = 'live';
  }

  document.querySelectorAll('.page').forEach((page) => page.classList.remove('on'));
  const target = $(`p${pageName.charAt(0).toUpperCase()}${pageName.slice(1)}`);
  if (target) {
    target.classList.add('on');
  }

  document.querySelectorAll('[data-go]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.go === pageName);
  });

  const titleEl = $('topbarTitle');
  if (titleEl && PAGE_TITLES[pageName]) {
    titleEl.textContent = PAGE_TITLES[pageName];
  }

  if (pageName === 'live') {
    renderOverviewView();
  } else if (pageName === 'noc') {
    startNocPolling();
  } else if (pageName === 'adminolt') {
    startAdminOltPolling();
  } else if (pageName === 'smartolt') {
    startSmartOltPolling();
  } else if (pageName === 'ticket') {
    renderLiveList();
  } else if (pageName === 'remitidos') {
    void loadRemitidos({ manual: false });
  }

  if (pageName === 'cierre') {
    prepareCierre();
  } else if (pageName === 'ordenesSae') {
    void loadOrdenesSae({ manual: false });
  } else if (pageName === 'export') {
    updateExportSummary();
    void refreshCierresAvailability();
    void refreshOrdenesSaeAvailability();
    void refreshNotificacionesAvailability();
  } else if (pageName === 'gestion') {
    renderGestionView();
    void loadActiveGestionTabData({ force: false });
  }

  if (!skipRegistrosSync && REGISTROS_SYNC_PAGES.has(pageName)) {
    void sync(false);
  }

  closeMobileMenu();
  window.scrollTo(0, 0);
}

let isSyncing = false;
let pendingFullSync = false;
let incrementalSyncCount = 0;
let pollHandle = null;
let keepAliveLock = null;
let lastCatalogsLoadedAt = 0;
let lastCatalogsApiBase = '';

function hasCatalogData(catalogs) {
  return Boolean(
    catalogs?.analistas?.length ||
      catalogs?.tiposFalla?.length ||
      catalogs?.equipos?.length
  );
}

function refreshAllViews() {
  renderOverviewView();
  renderLiveList();
  renderTicketTable();
  populateOlts(store.rows, store.catalogs.equipos);
  updateExportSummary();
  if ($('pCierre')?.classList.contains('on')) {
    refreshCierreEvents();
  }
  if ($('pGestion')?.classList.contains('on')) {
    renderGestionView();
  } else {
    syncReportesGestionCountBadge();
  }
}

/**
 * Loads dynamic catalogs from GET /catalogs and hydrates selects and OLT groups,
 * falling back to cached store catalogs when offline.
 */
export async function loadCatalogsFromApi({ force = true, ttlMs = GESTION_CACHE_TTL_MS } = {}) {
  const requestApiBase = store.apiBaseUrl;
  if (
    !force &&
    hasCatalogData(store.catalogs) &&
    lastCatalogsApiBase === requestApiBase &&
    Date.now() - lastCatalogsLoadedAt < ttlMs
  ) {
    return;
  }
  try {
    const catalogs = await fetchCatalogs(requestApiBase);
    if (store.apiBaseUrl !== requestApiBase) return;
    setCatalogs(catalogs);
    lastCatalogsLoadedAt = Date.now();
    lastCatalogsApiBase = requestApiBase;
    populateCatalogSelects(store.catalogs, { allowEmpty: true });
    populateOlts(store.rows, store.catalogs.equipos);
    renderGestionView();
  } catch {
    if (hasCatalogData(store.catalogs)) {
      populateCatalogSelects(store.catalogs);
      populateOlts(store.rows, store.catalogs.equipos);
      renderGestionView();
    }
  }
}

/**
 * Synchronizes event rows with the MySQL REST API using incremental since_id polling
 * or a full reload when requested or when reconciliation is required.
 */
export async function sync(full = false, { manual = full } = {}) {
  if (isSyncing) {
    if (full) {
      pendingFullSync = true;
    }
    return;
  }

  isSyncing = true;
  const requestApiBase = store.apiBaseUrl;

  try {
    let syncResult;
    if (full || store.lastDbId === 0) {
      incrementalSyncCount = 0;
      const res = await fetchRegistros(requestApiBase);
      if (store.apiBaseUrl !== requestApiBase) return;
      syncResult = applySyncedRows(res.data);
      store.lastDbId = Math.max(store.lastDbId, Number(res.maxId) || 0);
    } else {
      incrementalSyncCount += 1;
      const res = await fetchRegistros(requestApiBase, {
        sinceId: store.lastDbId,
        skipTotal: incrementalSyncCount % 6 !== 0,
      });
      if (store.apiBaseUrl !== requestApiBase) return;
      const incremental = applyIncrementalRows(res);
      if (incremental.needsFullResync) {
        incrementalSyncCount = 0;
        const fullRes = await fetchRegistros(requestApiBase);
        if (store.apiBaseUrl !== requestApiBase) return;
        syncResult = applySyncedRows(fullRes.data);
        store.lastDbId = Math.max(store.lastDbId, Number(fullRes.maxId) || 0);
      } else {
        syncResult = incremental;
      }
    }

    const { changed } = syncResult;
    setConnectionStatus(true, store.rows.length);

    if (changed) {
      refreshAllViews();
    }
  } catch {
    setConnectionStatus(false, store.rows.length);
    if (manual) {
      showToast('No se pudo conectar', 'alert-triangle');
    }
  } finally {
    isSyncing = false;
    if (pendingFullSync) {
      pendingFullSync = false;
      sync(true);
    }
  }
}

function initNavigation() {
  document.querySelectorAll('[data-go]').forEach((btn) => {
    btn.addEventListener('click', () => {
      navigateTo(btn.dataset.go);
    });
  });

  $('btnTopNew')?.addEventListener('click', () => {
    closeMobileMenu();
    openRegisterModal();
    if (!activeSession || ensureActiveSession()) {
      void sync(false);
    }
  });
  $('btnQuickExport')?.addEventListener('click', () => navigateTo('export'));

  $('btnMenuToggle')?.addEventListener('click', () => {
    const isOpen = $('sidebar').classList.contains('open');
    setMobileMenuOpen(!isOpen);
  });
  $('btnSidebarClose')?.addEventListener('click', closeMobileMenu);
  $('sidebarBackdrop')?.addEventListener('click', closeMobileMenu);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && $('sidebar').classList.contains('open')) {
      closeMobileMenu();
    }
  });

  window.matchMedia('(min-width: 901px)').addEventListener('change', (event) => {
    if (event.matches) {
      closeMobileMenu();
    }
  });
}

function handlePushDeepLinkData(data) {
  if (!data || typeof data !== 'object') return;
  if (data.type === 'registro') {
    if (!data.corr || !openTicketFor(data.corr)) {
      navigateTo('ticket');
    }
    return;
  }
  if (data.type === 'noc-order') {
    navigateTo('noc');
    if (data.orderId) {
      openNocOrderDetail(data.orderId);
    }
    return;
  }
  if (data.type === 'adminolt') {
    navigateTo('adminolt');
    return;
  }
  if (data.type === 'smartolt') {
    navigateTo('smartolt');
    return;
  }
  if (data.type === 'derivacion-noc') {
    navigateTo('remitidos');
    const derivId = Number(data.derivacionId || 0);
    if (derivId > 0) {
      if (!openRemitidoDetailModal(derivId)) {
        void loadRemitidos({ manual: false }).then((ok) => {
          if (ok) openRemitidoDetailModal(derivId);
        });
      }
    }
  }
}

function parseInitialPushHash() {
  const hash = typeof globalThis.location?.hash === 'string' ? globalThis.location.hash : '';
  if (!hash.startsWith('#open=')) return null;
  const params = new URLSearchParams(hash.slice(1));
  const target = params.get('open');
  if (target === 'ticket') {
    return { type: 'registro', corr: params.get('corr') || '' };
  }
  if (target === 'noc') {
    return { type: 'noc-order', orderId: params.get('order') || '' };
  }
  if (target === 'adminolt') {
    return { type: 'adminolt' };
  }
  if (target === 'smartolt') {
    return { type: 'smartolt' };
  }
  if (target === 'remitidos') {
    return { type: 'derivacion-noc', derivacionId: params.get('id') || '' };
  }
  return null;
}

function initAppViewsOnce() {
  if (initializedDoc === document) {
    return;
  }
  initializedDoc = document;

  setUnauthorizedHandler(() => {
    if (activeSession) {
      lockApp({
        message: 'Tu sesión fue revocada o expiró. Ingresa tu clave nuevamente.',
      });
    }
  });

  initNavigation();
  initMultiselect();

  initLiveView({
    onOpenSheet: (corr, initialEstado) => openSheet(corr, initialEstado),
    onOpenTicket: (corr) => {
      openTicketFor(corr);
    },
    onGoToTickets: () => navigateTo('ticket'),
    onOpenRemitir: (corr) => openRemitirModal(corr),
  });

  initRemitirModal({
    onRemitted: () => {
      invalidateRemitidosGestionCache();
      invalidateNotificacionesGestionCache();
      refreshAllViews();
      void sync(false);
      void loadRemitidos({ manual: false });
    },
    onConflict: () => {
      void sync(true);
    },
    getSession: () => activeSession,
  });

  initRemitidosView({
    onOpenTicket: (corr) => openTicketFor(corr),
    onNavigateToRemitidos: () => navigateTo('remitidos'),
  });

  initRegisterView({
    onEventRegistered: (normalizedRecord) => {
      refreshAllViews();
      sync(false);
      showDirectTicket(formatTicketText(normalizedRecord), normalizedRecord);
    },
    onConfigSaved: () => {
      refreshAllViews();
      lastCatalogsLoadedAt = 0;
      loadCatalogsFromApi({ force: true });
      sync(true);
    },
  });

  initTicketView();
  initNocView({
    onNavigateToNoc: () => navigateTo('noc'),
    onDataUpdated: () => renderOverviewView(),
  });
  initAdminOltView({
    onNavigateToAdminOlt: () => navigateTo('adminolt'),
    onDataUpdated: () => renderOverviewView(),
  });
  initSmartOltView({
    onNavigateToSmartOlt: () => navigateTo('smartolt'),
    onDataUpdated: () => renderOverviewView(),
  });
  initOverviewView({
    onNavigate: (page) => navigateTo(page),
    onOpenNocOrder: (orderKey) => openNocOrderDetail(orderKey),
    onOpenTicket: (corr) => openTicketFor(corr),
    onRefreshAll: () => {
      void sync(true, { manual: true });
      void loadNocOrders({ manual: false, forceRefresh: true });
      void loadAdminOltStatus({ manual: false, forceRefresh: true });
      void refreshSmartOltView({ manual: false });
    },
    onRetryNoc: () => void loadNocOrders({ manual: true, forceRefresh: true }),
    onRetryAdminOlt: () => void loadAdminOltStatus({ manual: true, forceRefresh: true }),
    onRetrySmartOlt: () => void refreshSmartOltView({ manual: true }),
  });
  initPushNotifications({
    onNotificationClick: (data) => {
      if (!ensureActiveSession()) return;
      handlePushDeepLinkData(data);
    },
    onPushReceived: (data) => {
      if (!ensureActiveSession()) return;
      if (data?.type === 'noc-order') {
        invalidateNotificacionesGestionCache();
        void loadNocOrders({ manual: false, forceRefresh: false });
      } else if (data?.type === 'adminolt') {
        invalidateNotificacionesGestionCache();
        void loadAdminOltStatus({ manual: false, forceRefresh: false });
      } else if (data?.type === 'smartolt') {
        invalidateNotificacionesGestionCache();
        void refreshSmartOltView({ manual: false });
      } else if (data?.type === 'derivacion-noc') {
        invalidateRemitidosGestionCache();
        invalidateNotificacionesGestionCache();
        void pollOperacionesNotifications({ fromPush: true });
        void loadRemitidos({ manual: false });
      } else {
        invalidateNotificacionesGestionCache();
        void sync(false);
      }
    },
  });
  initCierreView({
    onSaved: () => {
      if (!activeSession || isPageAllowed(activeSession.role, 'export')) {
        void refreshCierresAvailability();
      }
    },
  });
  initExportView();
  initOrdenesSaeView({
    getRole: () => activeSession?.role || '',
  });
  initGestionView({
    getRole: () => activeSession?.role || '',
    onEnsureCatalogs: ({ force = false } = {}) => loadCatalogsFromApi({ force }),
    onRefreshReportes: () => sync(true, { manual: true }),
    onCatalogMutated: async ({ shouldResyncRows = false } = {}) => {
      await loadCatalogsFromApi({ force: true });
      if (shouldResyncRows) {
        await sync(true, { manual: false });
      }
    },
  });
  initUsuariosGestion({
    getRole: () => activeSession?.role || '',
    onUsersChanged: () => {
      renderGestionView();
    },
    onUnauthorized: () => {
      lockApp({
        message: 'Tu sesión fue revocada o expiró. Ingresa tu clave nuevamente.',
      });
    },
  });
  const applyNotificationTargetsUpdate = (result) => {
    setAdminOltMutedNotificationKeys(result?.mutedKeys?.adminolt || []);
    setSmartOltMutedNotificationKeys(result?.mutedKeys?.smartolt || []);
  };
  initNotificacionesGestion({
    getRole: () => activeSession?.role || '',
    onNotificationTargetsChanged: applyNotificationTargetsUpdate,
    onOpenRemitido: (derivId) => {
      navigateTo('remitidos');
      if (derivId > 0 && !openRemitidoDetailModal(derivId)) {
        void loadRemitidos({ manual: false }).then((ok) => {
          if (ok) openRemitidoDetailModal(derivId);
        });
      }
    },
    onUnauthorized: () => {
      lockApp({
        message: 'Tu sesión fue revocada o expiró. Ingresa tu clave nuevamente.',
      });
    },
  });
  initRemitidosGestion({
    getRole: () => activeSession?.role || '',
    onRemitidosChanged: () => {
      void loadRemitidos({ manual: false });
    },
    onUnauthorized: () => {
      lockApp({
        message: 'Tu sesión fue revocada o expiró. Ingresa tu clave nuevamente.',
      });
    },
  });
  initOrdenesSaeGestion({
    getRole: () => activeSession?.role || '',
    onOrdenesChanged: () => {
      void loadOrdenesSae({ manual: false });
      void refreshOrdenesSaeAvailability();
    },
    onUnauthorized: () => {
      lockApp({
        message: 'Tu sesión fue revocada o expiró. Ingresa tu clave nuevamente.',
      });
    },
  });
  initReportesGestion({
    getRole: () => activeSession?.role || '',
    onReportesChanged: async () => {
      invalidateRemitidosGestionCache();
      await sync(true, { manual: false });
      renderGestionView();
      void loadRemitidos({ manual: false });
    },
    onUnauthorized: () => {
      lockApp({
        message: 'Tu sesión fue revocada o expiró. Ingresa tu clave nuevamente.',
      });
    },
  });
  initSistemaGestion({
    getRole: () => activeSession?.role || '',
    onIntegrationsChanged: (controls) => {
      const map = controls?.integrations || {};
      const sae = map.saeplus;
      const adminOlt = map.adminolt;
      const smartOlt = map.smartolt;

      if (sae && typeof sae.enabled === 'boolean') {
        const wasDisabled = getNocSnapshot().disabled;
        setNocIntegrationDisabled({
          disabled: !sae.enabled,
          disabledAt: sae.updatedAt,
          disabledBy: sae.updatedBy,
        });
        if (wasDisabled && sae.enabled) {
          void loadNocOrders({ manual: false, forceRefresh: false });
        }
      }

      if (adminOlt && typeof adminOlt.enabled === 'boolean') {
        const wasDisabled = getAdminOltSnapshot().disabled;
        setAdminOltIntegrationDisabled({
          disabled: !adminOlt.enabled,
          disabledAt: adminOlt.updatedAt,
          disabledBy: adminOlt.updatedBy,
        });
        if (wasDisabled && adminOlt.enabled) {
          void loadAdminOltStatus({ manual: false, forceRefresh: false });
        }
      }

      if (smartOlt && typeof smartOlt.enabled === 'boolean') {
        const wasDisabled = getSmartOltSnapshot().disabled;
        setSmartOltIntegrationDisabled({
          disabled: !smartOlt.enabled,
          disabledAt: smartOlt.updatedAt,
          disabledBy: smartOlt.updatedBy,
        });
        if (wasDisabled && smartOlt.enabled) {
          void refreshSmartOltView({ manual: false });
        }
      }

      renderOverviewView();
    },
    onSystemDestroyed: () => {
      clearSessionExpiryTimer();
      clearSession();
      activeSession = null;
      stopAllBackgroundActivity({ preserveSystemDestroyed: true });
    },
    onUnauthorized: () => {
      if (!activeSession) return;
      lockApp({
        message: 'Tu sesión fue revocada o expiró. Ingresa tu clave nuevamente.',
      });
    },
  });

  initSheetModal({
    onSaved: (savedRecord) => {
      refreshAllViews();
      sync(false);
      if (savedRecord) {
        showDirectTicket(formatTicketText(savedRecord), savedRecord);
      }
    },
    onConflict: () => {
      sync(true);
    },
  });
}

function startAuthenticatedSession(session) {
  activeSession = session;
  applyRolePermissions(session);
  hideAuthGate();
  scheduleSessionExpiry(session);
  initAppViewsOnce();
  navigateTo('live', { skipRegistrosSync: true });

  populateCatalogSelects(store.catalogs);
  refreshAllViews();
  fillDefaultDateTime();
  handleEstadoChange();

  loadCatalogsFromApi();
  void sync(true).then(() => {
    if (!ensureActiveSession()) return;
    if (pendingDeepLink) {
      const deepLink = pendingDeepLink;
      pendingDeepLink = null;
      handlePushDeepLinkData(deepLink);
    }
  });

  if (pollHandle !== null) {
    pollHandle.stop();
  }
  pollHandle = createBackgroundInterval(() => {
    if (!ensureActiveSession()) return;
    void sync(false);
  }, POLL_INTERVAL_MS);

  keepAliveLock?.release();
  keepAliveLock = acquireBackgroundKeepAliveLock();

  void fetchSystemNotificationTargets(store.apiBaseUrl)
    .then((result) => {
      setAdminOltMutedNotificationKeys(result?.mutedKeys?.adminolt || []);
      setSmartOltMutedNotificationKeys(result?.mutedKeys?.smartolt || []);
    })
    .catch(() => {});
  startNocPolling();
  startAdminOltPolling();
  startSmartOltPolling();
  startRemitidosNotificationsPolling();
}

function bindLifecycleListenersOnce() {
  if (lifecycleDoc === document || typeof document === 'undefined') {
    return;
  }
  lifecycleDoc = document;

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden' && ensureActiveSession()) {
      void sync(false);
    }
  });

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('focus', () => {
      ensureActiveSession();
    });
    window.addEventListener('online', () => {
      if (ensureActiveSession()) {
        void sync(false);
      }
    });
  }
}

async function validateActiveSessionWithServer() {
  const current = activeSession;
  if (!current || !current.token) return;
  try {
    const me = await fetchAuthMe(store.apiBaseUrl);
    if (!activeSession || activeSession.token !== current.token) return;
    if (me?.user) {
      const updatedRole = String(me.user.rol || activeSession.role).trim().toLowerCase();
      const updatedNombre = String(me.user.nombre ?? activeSession.nombre ?? '');
      const updatedArea = me.user.area ?? activeSession.area ?? null;
      if (
        updatedRole !== activeSession.role ||
        updatedNombre !== activeSession.nombre ||
        updatedArea !== activeSession.area
      ) {
        activeSession = {
          ...activeSession,
          role: updatedRole,
          nombre: updatedNombre,
          area: updatedArea,
        };
        applyRolePermissions(activeSession);
      }
    }
  } catch (err) {
    if (err?.status === 401 && activeSession?.token === current.token) {
      lockApp({
        message: 'Tu sesión fue revocada o expiró. Ingresa tu clave nuevamente.',
      });
    }
  }
}

export function getActiveSession() {
  return activeSession;
}

export function logout() {
  const authToken = activeSession?.token || getSessionToken();
  const pushUnsubscribePromise = unsubscribePushOnLogout({ authToken });
  lockApp({ message: '' });
  return pushUnsubscribePromise;
}

export function bootstrap() {
  if (themeDoc !== document) {
    themeDoc = document;
    initTheme();
  }
  updateTopbarDate();
  pendingDeepLink = parseInitialPushHash();

  initAuthView({
    onAuthenticated: (session) => {
      startAuthenticatedSession(session);
    },
    onLogout: () => {
      logout();
    },
    getApiBase: () => store.apiBaseUrl,
  });

  bindLifecycleListenersOnce();

  const existingSession = loadSession();
  if (existingSession) {
    startAuthenticatedSession(existingSession);
    if (existingSession.token) {
      void validateActiveSessionWithServer();
    }
    return;
  }

  clearSessionExpiryTimer();
  activeSession = null;
  stopAllBackgroundActivity();
  showAuthGate({ message: '' });
}

if (typeof document !== 'undefined') {
  bootstrap();
}
