import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ADMINOLT_POLL_INTERVAL_MS,
  AUTH_ROLES,
  AUTH_SESSION_TTL_MS,
  AUTH_STORAGE_KEY,
  DB_SCHEMA_ID,
  DEFAULT_API_BASE,
  NOC_POLL_INTERVAL_MS,
  POLL_INTERVAL_MS,
  REMITIDOS_NOTIF_POLL_INTERVAL_MS,
  ROLE_ALLOWED_PAGES,
  SMARTOLT_POLL_INTERVAL_MS,
  STORAGE_KEY,
  TECNICO_AUTH_STORAGE_KEY,
  TECNICO_POLL_INTERVAL_MS,
} from '../js/config.js';
import {
  authenticatePin,
  clearSession,
  createSession,
  getAllowedPages,
  getRoleLabel,
  getSessionRemainingMs,
  getSessionToken,
  isPageAllowed,
  loadSession,
  loginWithClaveApi,
  loginWithPin,
} from '../js/services/auth.js';
import {
  createUsuario,
  deleteUsuario,
  fetchAuthMe,
  fetchUsuarios,
  loginAuth,
  updateUsuario,
} from '../js/services/api.js';

function createMemoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, val) => data.set(key, String(val)),
    removeItem: (key) => data.delete(key),
  };
}

function createClassList() {
  const set = new Set();
  return {
    add: (...names) => names.forEach((n) => set.add(n)),
    remove: (...names) => names.forEach((n) => set.delete(n)),
    toggle: (name, force) => {
      if (force === undefined) {
        if (set.has(name)) {
          set.delete(name);
          return false;
        }
        set.add(name);
        return true;
      }
      if (force) set.add(name);
      else set.delete(name);
      return Boolean(force);
    },
    contains: (name) => set.has(name),
  };
}

function createMockElement(tagName = 'div', id = '') {
  const attrs = new Map();
  const listeners = new Map();
  let _innerHTML = '';
  let _value = '';
  let _textContent = '';

  const el = {
    tagName: tagName.toUpperCase(),
    id,
    type: tagName === 'input' ? 'text' : '',
    checked: false,
    disabled: false,
    parentNode: null,
    children: [],
    dataset: {},
    style: {},
    focused: false,
    classList: createClassList(),
    get options() {
      return el.children.filter((c) => c.tagName === 'OPTION');
    },
    get value() {
      if (el.tagName === 'SELECT') {
        const selected = el.options.find((o) => o.selected);
        return selected ? selected.value : el.options[0]?.value ?? _value;
      }
      return _value;
    },
    set value(v) {
      _value = String(v ?? '');
      if (el.tagName === 'SELECT') {
        for (const opt of el.options) {
          opt.selected = opt.value === _value;
        }
      }
    },
    get textContent() {
      return _textContent;
    },
    set textContent(v) {
      _textContent = String(v ?? '');
    },
    get innerHTML() {
      return _innerHTML;
    },
    set innerHTML(html) {
      _innerHTML = String(html ?? '');
    },
    appendChild(child) {
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    setAttribute(name, val) {
      attrs.set(name, String(val));
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    async dispatchEvent(eventObj) {
      const evt = typeof eventObj === 'string' ? { type: eventObj } : eventObj;
      evt.target = evt.target || el;
      evt.preventDefault = evt.preventDefault || (() => {});
      evt.stopPropagation = evt.stopPropagation || (() => {});
      for (const fn of listeners.get(evt.type) || []) {
        await fn(evt);
      }
    },
    click() {
      return el.dispatchEvent({ type: 'click', target: el });
    },
    focus() {
      el.focused = true;
    },
    contains(other) {
      if (other === el) return true;
      return el.children.some((c) => c.contains?.(other));
    },
    matches(sel) {
      return matchesSimpleSelector(el, sel);
    },
    closest(sel) {
      let cur = el;
      while (cur) {
        if (matchesSimpleSelector(cur, sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(sel) {
      return queryAllInSubtree(el, sel);
    },
    querySelector(sel) {
      return queryAllInSubtree(el, sel)[0] || null;
    },
  };

  return el;
}

function matchesSimpleSelector(el, sel) {
  if (!el || !sel) return false;
  if (sel === 'option[data-dynamic="true"]') {
    return el.tagName === 'OPTION' && el.dataset?.dynamic === 'true';
  }
  if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
  if (sel.startsWith('#')) return el.id === sel.slice(1);
  if (sel === '[data-go]') return el.dataset?.go !== undefined;
  if (sel === '[data-count-for]') return el.dataset?.countFor !== undefined;
  if (sel === '[data-tcount]') return el.dataset?.tcount !== undefined;
  if (sel === '[data-gcount]') return el.dataset?.gcount !== undefined;
  if (sel === '[data-g-tab]') return el.dataset?.gTab !== undefined;
  if (sel === '[data-user-edit]') return el.dataset?.userEdit !== undefined;
  if (sel === '[data-user-delete]') return el.dataset?.userDelete !== undefined;
  if (sel === '[data-noc-count]') return el.dataset?.nocCount !== undefined;
  if (sel === '[data-noc-sla]') return el.dataset?.nocSla !== undefined;
  return el.tagName === sel.toUpperCase();
}

function queryAllInSubtree(root, selector) {
  const parts = selector.trim().split(/\s+/);
  let frontier = [root];
  for (const part of parts) {
    const next = [];
    const collect = (node, allowSelf) => {
      if (allowSelf && matchesSimpleSelector(node, part)) {
        next.push(node);
      }
      for (const child of node.children || []) {
        collect(child, true);
      }
    };
    for (const node of frontier) {
      collect(node, false);
    }
    frontier = next;
  }
  return frontier;
}

function createAuthMockDocument() {
  const elements = new Map();
  const root = createMockElement('div', '__root__');
  const body = createMockElement('body');
  body.classList.add('auth-locked');
  const documentElement = createMockElement('html');
  const docListeners = new Map();
  const metaTheme = createMockElement('meta');
  metaTheme.setAttribute('name', 'theme-color');

  function register(id, tag = 'div') {
    const el = createMockElement(tag, id);
    elements.set(id, el);
    root.appendChild(el);
    return el;
  }

  const ids = [
    ['authGate', 'div'],
    ['authForm', 'form'],
    ['authPinInput', 'input'],
    ['btnAuthTogglePin', 'button'],
    ['authError', 'div'],
    ['btnAuthSubmit', 'button'],
    ['btnLogout', 'button'],
    ['sidebar', 'aside'],
    ['sidebarBackdrop', 'div'],
    ['btnMenuToggle', 'button'],
    ['btnSidebarClose', 'button'],
    ['btnThemeToggle', 'button'],
    ['topbarDate', 'div'],
    ['topbarTitle', 'div'],
    ['btnTopNew', 'button'],
    ['btnQuickExport', 'button'],
    ['pLive', 'section'],
    ['pNoc', 'section'],
    ['pAdminolt', 'section'],
    ['pSmartolt', 'section'],
    ['pTicket', 'section'],
    ['pRemitidos', 'section'],
    ['pCierre', 'section'],
    ['pOrdenesSae', 'section'],
    ['pExport', 'section'],
    ['pGestion', 'section'],
    ['banner', 'div'],
    ['live', 'span'],
    ['liveTxt', 'span'],
    ['sub', 'div'],
    ['liveMonth', 'select'],
    ['kpiGrid', 'div'],
    ['chips', 'div'],
    ['q', 'input'],
    ['listSubtitle', 'p'],
    ['list', 'div'],
    ['idEvento', 'input'],
    ['estado', 'select'],
    ['nAna', 'select'],
    ['fecha', 'input'],
    ['hora', 'input'],
    ['dAcc', 'div'],
    ['fechaAcc', 'input'],
    ['horaAcc', 'input'],
    ['tiempoAfectacion', 'input'],
    ['cat', 'select'],
    ['msOlt', 'div'],
    ['msTrigger', 'div'],
    ['msChips', 'div'],
    ['msSearch', 'input'],
    ['msOpts', 'div'],
    ['msEmpty', 'div'],
    ['tarjeta', 'input'],
    ['pon', 'input'],
    ['cajaNap', 'input'],
    ['coord', 'input'],
    ['usu', 'input'],
    ['ticket', 'input'],
    ['obs', 'textarea'],
    ['dAcciones', 'div'],
    ['acciones', 'textarea'],
    ['btnRegistrar', 'button'],
    ['cfgApiBase', 'input'],
    ['btnGuardarCfg', 'button'],
    ['tChips', 'div'],
    ['mSearch', 'input'],
    ['tPeriod', 'select'],
    ['tTable', 'div'],
    ['cTurno', 'select'],
    ['cFecha', 'input'],
    ['cHora', 'input'],
    ['cAna', 'input'],
    ['cProv', 'textarea'],
    ['cAnt', 'textarea'],
    ['cList', 'div'],
    ['cAdd', 'textarea'],
    ['cPrev', 'div'],
    ['btnCierreAll', 'button'],
    ['btnCierreActive', 'button'],
    ['btnCierreNone', 'button'],
    ['btnGuardarCierre', 'button'],
    ['btnCopiarCierre', 'button'],
    ['eScope', 'select'],
    ['eStatus', 'select'],
    ['eMonth', 'select'],
    ['eSummary', 'div'],
    ['btnExportExcel', 'button'],
    ['btnExportCsv', 'button'],
    ['btnExportJson', 'button'],
    ['eCierreMonth', 'select'],
    ['eCierreDate', 'input'],
    ['eCierreSummary', 'div'],
    ['btnExportCierresExcel', 'button'],
    ['btnExportCierresCsv', 'button'],
    ['btnExportCierresJson', 'button'],
    ['eOrdenesSaeMonth', 'select'],
    ['eOrdenesSaeAnalista', 'select'],
    ['eOrdenesSaeSummary', 'div'],
    ['btnExportOrdenesSaeExcel', 'button'],
    ['btnExportOrdenesSaeCsv', 'button'],
    ['btnExportOrdenesSaeJson', 'button'],
    ['osBanner', 'div'],
    ['osMonth', 'select'],
    ['osAnalista', 'select'],
    ['osSyncInfo', 'div'],
    ['btnOsRefresh', 'button'],
    ['osKpiGrid', 'div'],
    ['osSubtitle', 'p'],
    ['osSearch', 'input'],
    ['btnOsExportExcel', 'button'],
    ['btnOsExportCsv', 'button'],
    ['btnOsExportJson', 'button'],
    ['osList', 'div'],
    ['osDetailModal', 'div'],
    ['osModalTitle', 'h3'],
    ['osModalSubtitle', 'div'],
    ['osModalMeta', 'div'],
    ['osModalObs', 'div'],
    ['osModalCommentWrap', 'div'],
    ['osModalComment', 'div'],
    ['btnCopyOsOrder', 'button'],
    ['btnCloseOsModal', 'button'],
    ['btnCloseOsModalFooter', 'button'],
    ['sheet', 'div'],
    ['sTitle', 'h3'],
    ['sBase', 'div'],
    ['sEstado', 'select'],
    ['sAna', 'select'],
    ['sFecha', 'input'],
    ['sHora', 'input'],
    ['sTiempo', 'input'],
    ['sObs', 'textarea'],
    ['sAcc', 'textarea'],
    ['sHistoryBox', 'div'],
    ['sPrevObs', 'div'],
    ['sPrevUpdatesWrap', 'div'],
    ['sPrevUpdates', 'div'],
    ['btnGuardarCambio', 'button'],
    ['btnCancelarSheet', 'button'],
    ['ticketModal', 'div'],
    ['tmTitle', 'h3'],
    ['tmBase', 'div'],
    ['tmHistory', 'div'],
    ['tmInitObs', 'div'],
    ['tmUpdateDate', 'div'],
    ['tmUpdateObsWrap', 'div'],
    ['tmUpdateObs', 'div'],
    ['mPrev', 'div'],
    ['btnCloseTicketModal', 'button'],
    ['btnCloseTicketFooter', 'button'],
    ['btnCopyTicket', 'button'],
    ['registerModal', 'div'],
    ['rmTitle', 'h3'],
    ['rmSubtitle', 'div'],
    ['btnCloseRegisterModal', 'button'],
    ['btnCancelRegisterModal', 'button'],
    ['gTabs', 'div'],
    ['gSectionTitle', 'h2'],
    ['gSectionSubtitle', 'p'],
    ['gSearch', 'input'],
    ['btnGestionAdd', 'button'],
    ['gList', 'div'],
    ['gestionAddModal', 'div'],
    ['gNewTitle', 'h3'],
    ['gNewSubtitle', 'div'],
    ['btnCloseGestionAddModal', 'button'],
    ['gNewType', 'select'],
    ['gNewLabel', 'label'],
    ['gNewValue', 'input'],
    ['btnGestionSaveNew', 'button'],
    ['gNewSubmitLabel', 'span'],
    ['btnGestionCancelNew', 'button'],
    ['gestionModal', 'div'],
    ['gmTitle', 'h3'],
    ['gmBase', 'div'],
    ['btnCloseGestionModal', 'button'],
    ['gmLabel', 'label'],
    ['gmValue', 'input'],
    ['btnGuardarGestion', 'button'],
    ['btnCancelarGestion', 'button'],
    ['userModal', 'div'],
    ['userModalTitle', 'h3'],
    ['userModalSubtitle', 'div'],
    ['btnCloseUserModal', 'button'],
    ['uNombre', 'input'],
    ['uRol', 'select'],
    ['uArea', 'input'],
    ['uClave', 'input'],
    ['btnToggleUserClave', 'button'],
    ['uClaveHint', 'div'],
    ['uActivo', 'input'],
    ['btnGuardarUsuario', 'button'],
    ['btnCancelarUsuario', 'button'],
    ['nocBanner', 'div'],
    ['nocFranq', 'select'],
    ['nocTipo', 'select'],
    ['nocSyncInfo', 'div'],
    ['btnNocRefresh', 'button'],
    ['nocKpiGrid', 'div'],
    ['nocChips', 'div'],
    ['nocSubtitle', 'p'],
    ['nocSearch', 'input'],
    ['nocList', 'div'],
    ['nocDetailModal', 'div'],
    ['nocModalTitle', 'h3'],
    ['nocModalSubtitle', 'div'],
    ['nocModalMeta', 'div'],
    ['nocModalObs', 'div'],
    ['btnCopyNocOrder', 'button'],
    ['btnCloseNocModal', 'button'],
    ['btnCloseNocModalFooter', 'button'],
    ['nocNotifWrap', 'div'],
    ['btnNocNotif', 'button'],
    ['nocNotifBadge', 'span'],
    ['nocNotifPanel', 'div'],
    ['pushNotifBar', 'div'],
    ['pushStatusText', 'span'],
    ['btnPushToggle', 'button'],
    ['btnNocNotifClear', 'button'],
    ['nocNotifList', 'div'],
    ['btnNocNotifGoNoc', 'button'],
    ['toast', 'div'],
  ];

  for (const [id, tag] of ids) {
    register(id, tag);
  }

  const authCard = createMockElement('div');
  authCard.classList.add('auth-card');
  elements.get('authGate').appendChild(authCard);

  elements.get('authPinInput').type = 'password';
  elements.get('authError').classList.add('is-hidden');

  for (const sheetId of ['sheet', 'registerModal', 'ticketModal', 'nocDetailModal', 'osDetailModal', 'userModal']) {
    elements.get(sheetId).classList.add('sheet');
  }
  elements.get('uClave').type = 'password';
  elements.get('uActivo').type = 'checkbox';
  elements.get('uActivo').checked = true;

  const gTabsEl = elements.get('gTabs');
  for (const key of ['analistas', 'equipos', 'tipos-falla', 'usuarios']) {
    const tabBtn = createMockElement('button');
    tabBtn.classList.add('filter-btn');
    if (key === 'analistas') tabBtn.classList.add('active');
    tabBtn.dataset.gTab = key;
    const countSpan = createMockElement('span');
    countSpan.classList.add('tab-count');
    countSpan.dataset.gcount = key;
    countSpan.textContent = '0';
    tabBtn.appendChild(countSpan);
    gTabsEl.appendChild(tabBtn);
  }

  for (const id of ['pLive', 'pNoc', 'pAdminolt', 'pSmartolt', 'pTicket', 'pRemitidos', 'pCierre', 'pOrdenesSae', 'pExport', 'pGestion']) {
    elements.get(id).classList.add('page');
  }
  elements.get('pLive').classList.add('on');

  const sidebarEl = elements.get('sidebar');
  for (const go of ['live', 'noc', 'adminolt', 'smartolt', 'ticket', 'remitidos', 'cierre', 'ordenesSae', 'export', 'gestion']) {
    const navBtn = createMockElement('button');
    navBtn.classList.add('nav-item');
    if (go === 'live') navBtn.classList.add('active');
    navBtn.dataset.go = go;
    sidebarEl.appendChild(navBtn);
  }

  return {
    body,
    documentElement,
    visibilityState: 'visible',
    getElementById: (id) => elements.get(id) || null,
    createElement: (tag) => createMockElement(tag),
    querySelector: (sel) => {
      if (sel === 'meta[name="theme-color"]') return metaTheme;
      return queryAllInSubtree(root, sel)[0] || null;
    },
    querySelectorAll: (sel) => queryAllInSubtree(root, sel),
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    async dispatchDocEvent(type, evt = {}) {
      for (const fn of docListeners.get(type) || []) {
        await fn({ type, ...evt });
      }
    },
    elements,
  };
}

const originalDescriptors = {
  localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
  sessionStorage: Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage'),
  document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
  window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
  fetch: Object.getOwnPropertyDescriptor(globalThis, 'fetch'),
  setInterval: Object.getOwnPropertyDescriptor(globalThis, 'setInterval'),
  clearInterval: Object.getOwnPropertyDescriptor(globalThis, 'clearInterval'),
  setTimeout: Object.getOwnPropertyDescriptor(globalThis, 'setTimeout'),
  clearTimeout: Object.getOwnPropertyDescriptor(globalThis, 'clearTimeout'),
};

const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;

const memoryLocalStorage = createMemoryStorage({
  [`${STORAGE_KEY}_db_id`]: DB_SCHEMA_ID,
  [`${STORAGE_KEY}_rows`]: '[]',
});
const memorySessionStorage = createMemoryStorage();
let mockDoc = createAuthMockDocument();
const windowListeners = new Map();
const intervalCalls = [];
const clearedIntervals = [];
const longTimers = [];
let nextLongTimerId = 10000;

Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: memoryLocalStorage,
});
Object.defineProperty(globalThis, 'sessionStorage', {
  configurable: true,
  value: memorySessionStorage,
});
Object.defineProperty(globalThis, 'document', {
  configurable: true,
  value: mockDoc,
});
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    scrollTo: () => {},
    matchMedia: () => ({ addEventListener: () => {} }),
    addEventListener: (type, fn) => {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    async dispatchWinEvent(type, evt = {}) {
      for (const fn of windowListeners.get(type) || []) {
        await fn({ type, ...evt });
      }
    },
  },
});
Object.defineProperty(globalThis, 'setInterval', {
  configurable: true,
  writable: true,
  value: (fn, ms) => {
    const id = intervalCalls.length + 1;
    intervalCalls.push({ id, fn, ms });
    return id;
  },
});
Object.defineProperty(globalThis, 'clearInterval', {
  configurable: true,
  writable: true,
  value: (id) => {
    clearedIntervals.push(id);
  },
});
Object.defineProperty(globalThis, 'setTimeout', {
  configurable: true,
  writable: true,
  value: (fn, ms, ...args) => {
    if (ms >= 60_000) {
      const id = nextLongTimerId++;
      longTimers.push({ id, fn, ms, cleared: false });
      return id;
    }
    return realSetTimeout(fn, ms, ...args);
  },
});
Object.defineProperty(globalThis, 'clearTimeout', {
  configurable: true,
  writable: true,
  value: (id) => {
    const entry = longTimers.find((t) => t.id === id);
    if (entry) {
      entry.cleared = true;
      return;
    }
    realClearTimeout(id);
  },
});

const { setApiBaseUrl } = await import('../js/state/store.js');
const { resetNocViewState, stopNocPolling } = await import('../js/ui/nocView.js');
const { resetAdminOltViewState, stopAdminOltPolling } = await import('../js/ui/adminOltView.js');
const { resetSmartOltViewState, stopSmartOltPolling } = await import('../js/ui/smartOltView.js');
const { resetPushNotificationsState } = await import('../js/ui/pushNotifications.js');
const {
  closeUsuarioModal,
  getUsuariosList,
  initUsuariosGestion,
  loadUsuariosGestion,
  openUsuarioCreateModal,
  openUsuarioEditModal,
  renderUsuariosGestion,
  setUsuariosList,
} = await import('../js/ui/usuariosGestion.js');
const { bootstrap, getActiveSession, logout } = await import('../js/main.js');

function stubApiSuccess() {
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    calls.push(String(url));
    if (String(url).startsWith('api/auth/login')) {
      const payload = opts?.body ? JSON.parse(opts.body) : {};
      const clave = String(payload?.clave || '').trim();
      if (clave === 'wave123') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            token: 'tok-analista',
            user: { id: 3, nombre: 'Analista', rol: 'analista', area: null },
            createdAt: '2026-12-15T12:00:00.000Z',
            expiresAt: '2026-12-15T18:00:00.000Z',
          }),
        };
      }
      if (clave === 'wave2026') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            token: 'tok-admin',
            user: { id: 2, nombre: 'Administrador', rol: 'admin', area: null },
            createdAt: '2026-12-15T12:00:00.000Z',
            expiresAt: '2026-12-15T18:00:00.000Z',
          }),
        };
      }
      if (clave === '31241') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            token: 'tok-super',
            user: { id: 1, nombre: 'Superadmin', rol: 'superadmin', area: null },
            createdAt: '2026-12-15T12:00:00.000Z',
            expiresAt: '2026-12-15T18:00:00.000Z',
          }),
        };
      }
      if (clave === 'tech01') {
        return {
          ok: false,
          status: 403,
          json: async () => ({
            ok: false,
            code: 'INVALID_PORTAL_ROLE',
            error: 'Los usuarios técnicos deben iniciar sesión en el portal de técnicos',
          }),
        };
      }
      return {
        ok: false,
        status: 401,
        json: async () => ({
          ok: false,
          code: 'INVALID_CREDENTIALS',
          error: 'Clave de acceso inválida o usuario inactivo',
        }),
      };
    }
    if (String(url).startsWith('api/auth/me')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          user: { id: 2, nombre: 'Administrador', rol: 'admin', area: null },
        }),
      };
    }
    if (String(url).startsWith('api/usuarios')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, data: [] }),
      };
    }
    if (String(url).startsWith('api/catalogs')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, data: { analistas: [], tiposFalla: [], equipos: [] } }),
      };
    }
    if (String(url).startsWith('api/registros')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, data: [], maxId: 0, totalCount: 0 }),
      };
    }
    if (String(url).startsWith('api/noc/ordenes')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          data: [],
          totalCount: 0,
          returnedCount: 0,
          truncated: false,
          fetchedAt: '2026-12-13T09:00:00.000Z',
          fromCache: false,
        }),
      };
    }
    if (String(url).startsWith('api/adminolt/status')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          data: { olts: [], hubOnus: [] },
          excludedCount: 0,
          fetchedAt: '2026-12-13T09:00:00.000Z',
          fromCache: false,
        }),
      };
    }
    if (String(url).startsWith('api/smartolt/status')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          hasData: false,
          stale: true,
          ageSeconds: null,
          agentHealth: { status: 'unknown' },
          data: null,
          collectedAt: null,
          receivedAt: null,
        }),
      };
    }
    if (String(url).startsWith('api/push/public-key')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, configured: false, publicKey: '' }),
      };
    }
    if (String(url).startsWith('api/cierres')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, data: [], migrationRequired: false }),
      };
    }
    if (String(url).startsWith('api/ordenes-sae')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          data: [],
          stats: { total: 0, activeTracking: 0, avgMinutes: null, withinSla: 0, outsideSla: 0 },
        }),
      };
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };
  return calls;
}

function resetAuthTestEnv() {
  logout();
  mockDoc = createAuthMockDocument();
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: mockDoc,
  });
  windowListeners.clear();
  clearSession({ storage: memorySessionStorage });
  memoryLocalStorage.removeItem(AUTH_STORAGE_KEY);
  setApiBaseUrl(DEFAULT_API_BASE);
  intervalCalls.length = 0;
  clearedIntervals.length = 0;
  longTimers.length = 0;
  stopNocPolling();
  resetNocViewState();
  stopAdminOltPolling();
  resetAdminOltViewState();
  stopSmartOltPolling();
  resetSmartOltViewState();
  resetPushNotificationsState();
}

after(() => {
  logout();
  for (const [key, desc] of Object.entries(originalDescriptors)) {
    if (desc) {
      Object.defineProperty(globalThis, key, desc);
    } else {
      delete globalThis[key];
    }
  }
});

describe('auth service (PIN validation, sessionStorage, 6h TTL, role permissions)', () => {
  it('validates the two configured PINs with trim and exact case sensitivity', () => {
    assert.equal(authenticatePin('wave123'), AUTH_ROLES.ANALISTA);
    assert.equal(authenticatePin('  wave123  '), AUTH_ROLES.ANALISTA);
    assert.equal(authenticatePin('wave2026'), AUTH_ROLES.ADMIN);
    assert.equal(authenticatePin(' wave2026 '), AUTH_ROLES.ADMIN);

    assert.equal(authenticatePin('WAVE123'), null);
    assert.equal(authenticatePin('Wave2026'), null);
    assert.equal(authenticatePin('wrong'), null);
    assert.equal(authenticatePin(''), null);
    assert.equal(authenticatePin(null), null);
    assert.equal(authenticatePin(undefined), null);
  });

  it('persists sessions strictly in sessionStorage with a 6-hour (21600000 ms) TTL', () => {
    assert.equal(AUTH_SESSION_TTL_MS, 21_600_000);
    const sStorage = createMemoryStorage();
    const lStorage = createMemoryStorage();
    const t0 = 1_700_000_000_000;

    const fail = loginWithPin('badpin', { storage: sStorage, now: t0 });
    assert.equal(fail.ok, false);
    assert.equal(fail.session, null);
    assert.equal(sStorage.getItem(AUTH_STORAGE_KEY), null);

    const res = loginWithPin('wave123', { storage: sStorage, now: t0 });
    assert.equal(res.ok, true);
    assert.equal(res.session.role, AUTH_ROLES.ANALISTA);
    assert.equal(res.session.createdAt, t0);
    assert.equal(res.session.expiresAt, t0 + AUTH_SESSION_TTL_MS);
    assert.notEqual(sStorage.getItem(AUTH_STORAGE_KEY), null);
    assert.equal(lStorage.getItem(AUTH_STORAGE_KEY), null);

    const justBeforeExpiry = loadSession({
      storage: sStorage,
      now: t0 + AUTH_SESSION_TTL_MS - 1,
    });
    assert.equal(justBeforeExpiry.role, AUTH_ROLES.ANALISTA);
    assert.equal(getSessionRemainingMs(justBeforeExpiry, t0 + AUTH_SESSION_TTL_MS - 1), 1);

    const atExpiry = loadSession({
      storage: sStorage,
      now: t0 + AUTH_SESSION_TTL_MS,
    });
    assert.equal(atExpiry, null);
    assert.equal(sStorage.getItem(AUTH_STORAGE_KEY), null);
  });

  it('rejects and clears tampered, corrupt, or invalid sessions', () => {
    const sStorage = createMemoryStorage();
    const t0 = 1_700_000_000_000;

    sStorage.setItem(AUTH_STORAGE_KEY, '{invalid-json');
    assert.equal(loadSession({ storage: sStorage, now: t0 }), null);
    assert.equal(sStorage.getItem(AUTH_STORAGE_KEY), null);

    sStorage.setItem(AUTH_STORAGE_KEY, '[]');
    assert.equal(loadSession({ storage: sStorage, now: t0 }), null);

    sStorage.setItem(
      AUTH_STORAGE_KEY,
      JSON.stringify({ role: 'rogue-role', createdAt: t0, expiresAt: t0 + 1000 })
    );
    assert.equal(loadSession({ storage: sStorage, now: t0 }), null);

    sStorage.setItem(
      AUTH_STORAGE_KEY,
      JSON.stringify({
        role: AUTH_ROLES.ANALISTA,
        createdAt: t0,
        expiresAt: t0 + AUTH_SESSION_TTL_MS + 10_000,
      })
    );
    assert.equal(loadSession({ storage: sStorage, now: t0 }), null);
    assert.equal(sStorage.getItem(AUTH_STORAGE_KEY), null);

    assert.equal(createSession('invalid-role', { storage: sStorage, now: t0 }), null);
    assert.equal(getSessionRemainingMs(null, t0), 0);
  });

  it('enforces exact allowed pages and labels per role', () => {
    assert.equal(AUTH_ROLES.SUPERADMIN, 'superadmin');
    assert.equal(AUTH_ROLES.TECNICO, 'tecnico');
    assert.equal(TECNICO_AUTH_STORAGE_KEY, `${STORAGE_KEY}_tecnico_session`);
    assert.equal(TECNICO_POLL_INTERVAL_MS, 60000);

    assert.deepEqual(getAllowedPages(AUTH_ROLES.ANALISTA), [
      'live',
      'noc',
      'adminolt',
      'smartolt',
      'ticket',
      'remitidos',
      'cierre',
    ]);
    assert.deepEqual(getAllowedPages(AUTH_ROLES.ADMIN), [
      'live',
      'noc',
      'adminolt',
      'smartolt',
      'ticket',
      'remitidos',
      'cierre',
      'ordenesSae',
      'export',
      'gestion',
    ]);
    assert.deepEqual(getAllowedPages(AUTH_ROLES.SUPERADMIN), [
      'live',
      'noc',
      'adminolt',
      'smartolt',
      'ticket',
      'remitidos',
      'cierre',
      'ordenesSae',
      'export',
      'gestion',
    ]);
    assert.deepEqual(getAllowedPages(AUTH_ROLES.TECNICO), []);
    assert.deepEqual(getAllowedPages('unknown'), []);
    assert.equal(ROLE_ALLOWED_PAGES.analista.includes('ordenesSae'), false);
    assert.equal(ROLE_ALLOWED_PAGES.analista.includes('export'), false);
    assert.equal(ROLE_ALLOWED_PAGES.analista.includes('gestion'), false);

    assert.equal(isPageAllowed(AUTH_ROLES.ANALISTA, 'live'), true);
    assert.equal(isPageAllowed(AUTH_ROLES.ANALISTA, 'noc'), true);
    assert.equal(isPageAllowed(AUTH_ROLES.ANALISTA, 'adminolt'), true);
    assert.equal(isPageAllowed(AUTH_ROLES.ANALISTA, 'smartolt'), true);
    assert.equal(isPageAllowed(AUTH_ROLES.ANALISTA, 'ticket'), true);
    assert.equal(isPageAllowed(AUTH_ROLES.ANALISTA, 'remitidos'), true);
    assert.equal(isPageAllowed(AUTH_ROLES.ANALISTA, 'cierre'), true);
    assert.equal(isPageAllowed(AUTH_ROLES.ANALISTA, 'ordenesSae'), false);
    assert.equal(isPageAllowed(AUTH_ROLES.ANALISTA, 'export'), false);
    assert.equal(isPageAllowed(AUTH_ROLES.ANALISTA, 'gestion'), false);

    assert.equal(isPageAllowed(AUTH_ROLES.ADMIN, 'ordenesSae'), true);
    assert.equal(isPageAllowed(AUTH_ROLES.ADMIN, 'export'), true);
    assert.equal(isPageAllowed(AUTH_ROLES.ADMIN, 'gestion'), true);
    assert.equal(isPageAllowed(AUTH_ROLES.SUPERADMIN, 'gestion'), true);
    assert.equal(isPageAllowed(AUTH_ROLES.TECNICO, 'live'), false);
    assert.equal(isPageAllowed(AUTH_ROLES.TECNICO, 'gestion'), false);

    assert.equal(getRoleLabel(AUTH_ROLES.SUPERADMIN), 'Superadmin');
    assert.equal(getRoleLabel(AUTH_ROLES.ANALISTA), 'Analista');
    assert.equal(getRoleLabel(AUTH_ROLES.ADMIN), 'Administrador');
    assert.equal(getRoleLabel(AUTH_ROLES.TECNICO), 'Técnico');
    assert.equal(getRoleLabel('unknown'), '');
  });

  it('persists token, userId, nombre, and area in session and authenticates against /api/auth/login', async () => {
    const sStorage = createMemoryStorage();
    const t0 = Date.now();
    const created = createSession(AUTH_ROLES.SUPERADMIN, {
      storage: sStorage,
      now: t0,
      token: 'jwt-super',
      userId: 1,
      nombre: 'Root NOC',
      area: 'Gerencia',
    });
    assert.equal(created.role, AUTH_ROLES.SUPERADMIN);
    assert.equal(created.token, 'jwt-super');
    assert.equal(created.userId, 1);
    assert.equal(created.nombre, 'Root NOC');
    assert.equal(created.area, 'Gerencia');
    assert.equal(getSessionToken({ storage: sStorage }), 'jwt-super');

    const loaded = loadSession({ storage: sStorage, now: t0 + 1000 });
    assert.deepEqual(loaded, {
      role: AUTH_ROLES.SUPERADMIN,
      token: 'jwt-super',
      userId: 1,
      nombre: 'Root NOC',
      area: 'Gerencia',
      createdAt: t0,
      expiresAt: t0 + AUTH_SESSION_TTL_MS,
    });

    // Empty clave skips fetch
    let fetchCount = 0;
    const emptyRes = await loginWithClaveApi('api', '   ', {
      storage: sStorage,
      fetchImpl: async () => {
        fetchCount += 1;
        return { ok: true, status: 200, json: async () => ({}) };
      },
    });
    assert.equal(emptyRes.ok, false);
    assert.equal(emptyRes.code, 'MISSING_CLAVE');
    assert.equal(fetchCount, 0);

    // Valid server login
    const okRes = await loginWithClaveApi('api', '31241', {
      storage: sStorage,
      fetchImpl: async (url, opts) => {
        assert.equal(url, 'api/auth/login');
        assert.equal(opts.method, 'POST');
        assert.equal(opts.headers.Authorization, undefined);
        assert.deepEqual(JSON.parse(opts.body), { clave: '31241', scope: 'noc' });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            token: 'srv-token-1',
            user: { id: 1, nombre: 'Superadmin', rol: 'superadmin', area: null },
          }),
        };
      },
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.session.role, 'superadmin');
    assert.equal(okRes.session.token, 'srv-token-1');
    assert.equal(getSessionToken({ storage: sStorage }), 'srv-token-1');

    // Portal scope mismatch (403 INVALID_PORTAL_ROLE)
    const portalErr = await loginWithClaveApi('api', 'tech01', {
      storage: sStorage,
      fetchImpl: async () => ({
        ok: false,
        status: 403,
        json: async () => ({
          ok: false,
          code: 'INVALID_PORTAL_ROLE',
          error: 'Los usuarios técnicos deben iniciar sesión en el portal de técnicos',
        }),
      }),
    });
    assert.equal(portalErr.ok, false);
    assert.equal(portalErr.status, 403);
    assert.equal(portalErr.code, 'INVALID_PORTAL_ROLE');

    // Network failure
    const netErr = await loginWithClaveApi('api', 'wave123', {
      storage: sStorage,
      fetchImpl: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    assert.equal(netErr.ok, false);
    assert.equal(netErr.status, 0);
    assert.equal(netErr.code, 'NETWORK_ERROR');
  });

  it('injects Authorization Bearer token from active session into api.js requests except loginAuth', async () => {
    clearSession({ storage: memorySessionStorage });
    createSession(AUTH_ROLES.ADMIN, {
      storage: memorySessionStorage,
      token: 'bearer-xyz',
      userId: 2,
      nombre: 'Admin',
    });

    const captured = [];
    const mockFetch = async (url, opts) => {
      captured.push({ url: String(url), headers: opts?.headers || {}, method: opts?.method });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          token: 'new-tok',
          user: { id: 2, nombre: 'Admin', rol: 'admin', area: null },
          data: [],
        }),
      };
    };

    await loginAuth('api', { clave: 'wave2026', scope: 'noc' }, mockFetch);
    assert.equal(captured[0].headers.Authorization, undefined);

    await fetchAuthMe('api', mockFetch);
    assert.equal(captured[1].headers.Authorization, 'Bearer bearer-xyz');

    await fetchUsuarios('api', mockFetch);
    assert.equal(captured[2].headers.Authorization, 'Bearer bearer-xyz');

    await createUsuario('api', { nombre: 'Ana', rol: 'analista', clave: 'ana123' }, mockFetch);
    assert.equal(captured[3].headers.Authorization, 'Bearer bearer-xyz');

    await updateUsuario('api', 5, { nombre: 'Ana B' }, mockFetch);
    assert.equal(captured[4].headers.Authorization, 'Bearer bearer-xyz');

    await deleteUsuario('api', 5, mockFetch);
    assert.equal(captured[5].headers.Authorization, 'Bearer bearer-xyz');

    clearSession({ storage: memorySessionStorage });
  });
});

describe('auth UI & bootstrap session lifecycle', () => {
  beforeEach(resetAuthTestEnv);

  it('starts locked without session, blocks polling/fetches, and validates PIN form errors + toggle', async () => {
    const fetchCalls = stubApiSuccess();
    bootstrap();

    assert.equal(getActiveSession(), null);
    assert.equal(mockDoc.body.classList.contains('auth-locked'), true);
    assert.equal(mockDoc.getElementById('authGate').classList.contains('is-hidden'), false);
    assert.equal(intervalCalls.length, 0);
    assert.equal(fetchCalls.length, 0);

    // Toggle PIN visibility
    const toggleBtn = mockDoc.getElementById('btnAuthTogglePin');
    const pinInput = mockDoc.getElementById('authPinInput');
    assert.equal(pinInput.type, 'password');
    await toggleBtn.click();
    assert.equal(pinInput.type, 'text');
    assert.equal(toggleBtn.getAttribute('aria-pressed'), 'true');
    await toggleBtn.click();
    assert.equal(pinInput.type, 'password');
    assert.equal(toggleBtn.getAttribute('aria-pressed'), 'false');

    // Empty submit
    const form = mockDoc.getElementById('authForm');
    pinInput.value = '   ';
    await form.dispatchEvent({ type: 'submit' });
    assert.match(mockDoc.getElementById('authError').textContent, /Ingresa tu PIN/);
    assert.equal(mockDoc.getElementById('authError').classList.contains('is-hidden'), false);
    assert.equal(mockDoc.body.classList.contains('auth-locked'), true);

    // Wrong PIN
    pinInput.value = 'wrong-pin';
    await form.dispatchEvent({ type: 'submit' });
    assert.match(mockDoc.getElementById('authError').textContent, /PIN incorrecto/);
    assert.equal(pinInput.value, '');
    assert.equal(mockDoc.body.classList.contains('auth-locked'), true);
    assert.equal(intervalCalls.length, 0);
    assert.deepEqual(fetchCalls, ['api/auth/login']);

    // Tecnico clave rejected on NOC portal with generic error message
    pinInput.value = 'tech01';
    await form.dispatchEvent({ type: 'submit' });
    assert.match(mockDoc.getElementById('authError').textContent, /Clave invalida/);
    assert.equal(mockDoc.body.classList.contains('auth-locked'), true);

    // Network error handled cleanly
    globalThis.fetch = async () => {
      throw new TypeError('Network down');
    };
    pinInput.value = 'wave123';
    await form.dispatchEvent({ type: 'submit' });
    assert.match(mockDoc.getElementById('authError').textContent, /No se pudo validar el acceso con el servidor/);
    assert.equal(mockDoc.getElementById('btnAuthSubmit').disabled, false);
    assert.equal(mockDoc.body.classList.contains('auth-locked'), true);
  });

  it('unlocks as Analista (wave123) with only the 5 allowed tabs and blocks export/gestion', async () => {
    const fetchCalls = stubApiSuccess();
    bootstrap();

    mockDoc.getElementById('authPinInput').value = 'wave123';
    await mockDoc.getElementById('authForm').dispatchEvent({ type: 'submit' });
    await new Promise((resolve) => realSetTimeout(resolve, 20));

    assert.equal(getActiveSession()?.role, AUTH_ROLES.ANALISTA);
    assert.equal(mockDoc.body.classList.contains('auth-locked'), false);
    assert.equal(mockDoc.getElementById('authGate').classList.contains('is-hidden'), true);
    assert.equal(memoryLocalStorage.getItem(AUTH_STORAGE_KEY), null);
    assert.notEqual(memorySessionStorage.getItem(AUTH_STORAGE_KEY), null);

    // 5 allowed tabs visible, 2 restricted hidden
    const navButtons = mockDoc.querySelectorAll('[data-go]');
    const visibleTabs = navButtons
      .filter((btn) => !btn.classList.contains('is-hidden'))
      .map((btn) => btn.dataset.go);
    const hiddenTabs = navButtons
      .filter((btn) => btn.classList.contains('is-hidden'))
      .map((btn) => btn.dataset.go);

    assert.deepEqual(visibleTabs, ['live', 'noc', 'adminolt', 'smartolt', 'ticket', 'remitidos', 'cierre']);
    assert.deepEqual(hiddenTabs, ['ordenesSae', 'export', 'gestion']);
    assert.equal(mockDoc.getElementById('btnQuickExport').classList.contains('is-hidden'), true);
    assert.equal(mockDoc.getElementById('pOrdenesSae').classList.contains('is-hidden'), true);
    assert.equal(mockDoc.getElementById('pExport').classList.contains('is-hidden'), true);
    assert.equal(mockDoc.getElementById('pGestion').classList.contains('is-hidden'), true);

    // Attempting to navigate to restricted tabs (including ordenesSae) keeps Vista general active
    const ordenesSaeNavBtn = navButtons.find((btn) => btn.dataset.go === 'ordenesSae');
    await ordenesSaeNavBtn.click();
    assert.equal(mockDoc.getElementById('pLive').classList.contains('on'), true);
    assert.equal(mockDoc.getElementById('pOrdenesSae').classList.contains('on'), false);

    // Allowed tab navigation works
    const cierreNavBtn = navButtons.find((btn) => btn.dataset.go === 'cierre');
    await cierreNavBtn.click();
    assert.equal(mockDoc.getElementById('pCierre').classList.contains('on'), true);

    // Polling started after authentication
    assert.deepEqual(
      intervalCalls.map((c) => c.ms),
      [
        POLL_INTERVAL_MS,
        NOC_POLL_INTERVAL_MS,
        ADMINOLT_POLL_INTERVAL_MS,
        SMARTOLT_POLL_INTERVAL_MS,
        REMITIDOS_NOTIF_POLL_INTERVAL_MS,
      ]
    );
    assert.ok(fetchCalls.length > 0);
  });

  it('unlocks as Superadmin (31241) and locks session on 401 from /api/auth/me during bootstrap', async () => {
    stubApiSuccess();
    bootstrap();

    mockDoc.getElementById('authPinInput').value = '31241';
    await mockDoc.getElementById('authForm').dispatchEvent({ type: 'submit' });
    await new Promise((resolve) => realSetTimeout(resolve, 20));

    assert.equal(getActiveSession()?.role, AUTH_ROLES.SUPERADMIN);
    assert.equal(getActiveSession()?.token, 'tok-super');
    assert.equal(mockDoc.getElementById('pGestion').classList.contains('is-hidden'), false);

    // Re-bootstrap with persisted token when server returns 401 -> revokes and locks app
    globalThis.fetch = async (url) => {
      if (String(url).startsWith('api/auth/me')) {
        return {
          ok: false,
          status: 401,
          json: async () => ({ ok: false, code: 'UNAUTHORIZED', error: 'Sesión revocada' }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, data: [] }) };
    };
    bootstrap();
    await new Promise((resolve) => realSetTimeout(resolve, 20));
    assert.equal(getActiveSession(), null);
    assert.equal(mockDoc.body.classList.contains('auth-locked'), true);
  });

  it('unlocks as Admin (wave2026) with full access to all 7 tabs, logout, and role switch without duplicate listeners', async () => {
    stubApiSuccess();
    bootstrap();

    mockDoc.getElementById('authPinInput').value = 'wave2026';
    await mockDoc.getElementById('authForm').dispatchEvent({ type: 'submit' });
    await new Promise((resolve) => realSetTimeout(resolve, 20));

    assert.equal(getActiveSession()?.role, AUTH_ROLES.ADMIN);

    const navButtons = mockDoc.querySelectorAll('[data-go]');
    assert.equal(navButtons.every((btn) => !btn.classList.contains('is-hidden')), true);
    assert.equal(mockDoc.getElementById('btnQuickExport').classList.contains('is-hidden'), false);
    assert.equal(mockDoc.getElementById('pOrdenesSae').classList.contains('is-hidden'), false);
    assert.equal(mockDoc.getElementById('pExport').classList.contains('is-hidden'), false);
    assert.equal(mockDoc.getElementById('pGestion').classList.contains('is-hidden'), false);

    const ordenesSaeBtn = navButtons.find((btn) => btn.dataset.go === 'ordenesSae');
    await ordenesSaeBtn.click();
    assert.equal(mockDoc.getElementById('pOrdenesSae').classList.contains('on'), true);

    const gestionBtn = navButtons.find((btn) => btn.dataset.go === 'gestion');
    await gestionBtn.click();
    assert.equal(mockDoc.getElementById('pGestion').classList.contains('on'), true);

    // Open a modal, then click Cerrar sesión
    mockDoc.getElementById('registerModal').classList.add('show');
    await mockDoc.getElementById('btnLogout').click();

    assert.equal(getActiveSession(), null);
    assert.equal(memorySessionStorage.getItem(AUTH_STORAGE_KEY), null);
    assert.equal(mockDoc.body.classList.contains('auth-locked'), true);
    assert.equal(mockDoc.getElementById('authGate').classList.contains('is-hidden'), false);
    assert.equal(mockDoc.getElementById('registerModal').classList.contains('show'), false);
    assert.equal(clearedIntervals.length, 5);

    // Re-login as Analista in the same document without duplicating polling intervals
    intervalCalls.length = 0;
    mockDoc.getElementById('authPinInput').value = 'wave123';
    await mockDoc.getElementById('authForm').dispatchEvent({ type: 'submit' });
    await new Promise((resolve) => realSetTimeout(resolve, 20));

    assert.equal(getActiveSession()?.role, AUTH_ROLES.ANALISTA);
    assert.equal(mockDoc.getElementById('pLive').classList.contains('on'), true);
    assert.equal(mockDoc.getElementById('btnQuickExport').classList.contains('is-hidden'), true);
    assert.deepEqual(
      intervalCalls.map((c) => c.ms),
      [
        POLL_INTERVAL_MS,
        NOC_POLL_INTERVAL_MS,
        ADMINOLT_POLL_INTERVAL_MS,
        SMARTOLT_POLL_INTERVAL_MS,
        REMITIDOS_NOTIF_POLL_INTERVAL_MS,
      ]
    );
  });

  it('automatically expires and locks the session after 6 hours (timer and visibilitychange)', async () => {
    stubApiSuccess();
    bootstrap();

    mockDoc.getElementById('authPinInput').value = 'wave2026';
    await mockDoc.getElementById('authForm').dispatchEvent({ type: 'submit' });
    await new Promise((resolve) => realSetTimeout(resolve, 20));

    assert.equal(longTimers.length, 1);
    assert.ok(longTimers[0].ms <= AUTH_SESSION_TTL_MS && longTimers[0].ms > AUTH_SESSION_TTL_MS - 5000);

    // Simulate 6-hour timer firing
    longTimers[0].fn();

    assert.equal(getActiveSession(), null);
    assert.equal(memorySessionStorage.getItem(AUTH_STORAGE_KEY), null);
    assert.equal(mockDoc.body.classList.contains('auth-locked'), true);
    assert.match(mockDoc.getElementById('authError').textContent, /6 horas/);
    assert.equal(clearedIntervals.length, 5);

    // Re-authenticate, then simulate session expiry detected on visibilitychange
    mockDoc.getElementById('authPinInput').value = 'wave123';
    await mockDoc.getElementById('authForm').dispatchEvent({ type: 'submit' });
    await new Promise((resolve) => realSetTimeout(resolve, 20));
    assert.equal(getActiveSession()?.role, AUTH_ROLES.ANALISTA);

    const expiredPayload = {
      role: AUTH_ROLES.ANALISTA,
      createdAt: Date.now() - AUTH_SESSION_TTL_MS - 1000,
      expiresAt: Date.now() - 1000,
    };
    memorySessionStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(expiredPayload));
    mockDoc.visibilityState = 'visible';
    await mockDoc.dispatchDocEvent('visibilitychange');

    assert.equal(getActiveSession(), null);
    assert.equal(mockDoc.body.classList.contains('auth-locked'), true);
    assert.match(mockDoc.getElementById('authError').textContent, /6 horas/);
  });

  it('verifies index.html, css/layout.css, and css/components.css auth integration without exposing PINs in HTML', () => {
    const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
    const layoutCss = fs.readFileSync(path.join(process.cwd(), 'css/layout.css'), 'utf8');
    const componentsCss = fs.readFileSync(path.join(process.cwd(), 'css/components.css'), 'utf8');

    assert.match(html, /<body class="auth-locked">/);
    assert.match(html, /id="authGate"/);
    assert.match(html, /id="authForm"/);
    assert.match(html, /id="authPinInput"/);
    assert.match(html, /id="btnAuthTogglePin"/);
    assert.match(html, /id="authError"/);
    assert.match(html, /id="btnAuthSubmit"/);
    assert.doesNotMatch(html, /id="authRoleBadge"/);
    assert.doesNotMatch(html, /id="authRoleLabel"/);
    assert.match(html, /id="btnLogout"/);
    assert.match(html, /id="icon-lock"/);
    assert.match(html, /id="icon-eye"/);
    assert.match(html, /id="icon-eye-off"/);
    assert.match(html, /id="icon-log-out"/);
    assert.match(html, /id="icon-shield"/);

    // PIN values must never be exposed in HTML
    assert.doesNotMatch(html, /wave123/);
    assert.doesNotMatch(html, /wave2026/);
    assert.doesNotMatch(html, /31241/);

    assert.match(html, /data-g-tab="usuarios"/);
    assert.match(html, /data-gcount="usuarios"/);
    assert.match(html, /id="userModal"/);
    assert.match(html, /id="uNombre"/);
    assert.match(html, /id="uRol"/);
    assert.match(html, /id="uArea"/);
    assert.match(html, /id="uClave"/);
    assert.match(html, /id="btnToggleUserClave"/);
    assert.match(html, /id="uClaveHint"/);
    assert.match(html, /id="uActivo"/);
    assert.match(html, /id="btnGuardarUsuario"/);

    assert.match(layoutCss, /body\.auth-locked\s+\.sidebar/);
    assert.match(layoutCss, /\.sidebar-session\b/);
    assert.doesNotMatch(layoutCss, /\.sidebar-role-badge\b/);
    assert.match(layoutCss, /\.sidebar-logout-btn\b/);

    assert.match(componentsCss, /\.auth-gate\b/);
    assert.match(componentsCss, /\.auth-card\b/);
    assert.match(componentsCss, /\.auth-input\b/);
    assert.match(componentsCss, /\.auth-error\b/);
    assert.match(componentsCss, /\.usuario-role-pill\b/);
    assert.match(componentsCss, /\.usuario-status-pill\b/);
    assert.match(componentsCss, /\.is-hidden\s*\{\s*display:\s*none\s*!important;/);
  });

  it('usuariosGestion enforces superadmin visibility, role options, clave creation/rotation, and deletion', async () => {
    const sampleUsers = [
      { id: 1, nombre: 'Root User', rol: 'superadmin', area: 'Gerencia', activo: true },
      { id: 2, nombre: 'Admin User', rol: 'admin', area: 'Operaciones', activo: true },
      { id: 3, nombre: 'Carlos Técnico', rol: 'tecnico', area: 'Planta Externa', activo: true },
      { id: 4, nombre: 'Ana Inactiva', rol: 'analista', area: null, activo: false },
    ];

    initUsuariosGestion({ getRole: () => 'admin' });
    setUsuariosList(sampleUsers);
    assert.equal(getUsuariosList().length, 4);

    // Admin does NOT see superadmin in list or #uRol options
    renderUsuariosGestion('admin');
    const listHtmlAdmin = mockDoc.getElementById('gList').innerHTML;
    assert.doesNotMatch(listHtmlAdmin, /Root User/);
    assert.match(listHtmlAdmin, /Admin User/);
    assert.match(listHtmlAdmin, /Carlos Técnico/);
    assert.match(listHtmlAdmin, /Inactivo/);

    openUsuarioCreateModal('admin');
    const adminRoleValues = mockDoc.getElementById('uRol').options.map((o) => o.value);
    assert.equal(adminRoleValues.includes('superadmin'), false);
    assert.deepEqual(adminRoleValues.sort(), ['admin', 'analista', 'tecnico']);
    closeUsuarioModal();

    // Superadmin DOES see superadmin in list and #uRol options
    renderUsuariosGestion('superadmin');
    assert.match(mockDoc.getElementById('gList').innerHTML, /Root User/);
    openUsuarioCreateModal('superadmin');
    const superRoleValues = mockDoc.getElementById('uRol').options.map((o) => o.value);
    assert.equal(superRoleValues.includes('superadmin'), true);

    // Toggle password visibility
    assert.equal(mockDoc.getElementById('uClave').type, 'password');
    await mockDoc.getElementById('btnToggleUserClave').click();
    assert.equal(mockDoc.getElementById('uClave').type, 'text');
    await mockDoc.getElementById('btnToggleUserClave').click();
    assert.equal(mockDoc.getElementById('uClave').type, 'password');

    // Create user sends POST /api/usuarios
    const calls = [];
    globalThis.fetch = async (url, opts) => {
      calls.push({ url: String(url), method: opts?.method, body: opts?.body ? JSON.parse(opts.body) : null });
      if (opts?.method === 'POST') {
        return {
          ok: true,
          status: 201,
          json: async () => ({
            ok: true,
            data: { id: 10, nombre: 'Luis Fibra', rol: 'tecnico', area: 'Fibra', activo: true },
          }),
        };
      }
      if (opts?.method === 'PUT') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            data: { id: 3, nombre: 'Carlos Editado', rol: 'tecnico', area: 'NOC', activo: true },
          }),
        };
      }
      if (opts?.method === 'DELETE') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, id: 4, deleted: true }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, data: sampleUsers }) };
    };

    mockDoc.getElementById('uNombre').value = 'Luis Fibra';
    mockDoc.getElementById('uRol').value = 'tecnico';
    mockDoc.getElementById('uArea').value = 'Fibra';
    mockDoc.getElementById('uClave').value = 'fibra2026';
    mockDoc.getElementById('uActivo').checked = true;
    await mockDoc.getElementById('btnGuardarUsuario').click();

    assert.equal(calls[0].url, 'api/usuarios');
    assert.equal(calls[0].method, 'POST');
    assert.deepEqual(calls[0].body, {
      nombre: 'Luis Fibra',
      rol: 'tecnico',
      area: 'Fibra',
      clave: 'fibra2026',
      activo: true,
    });
    assert.equal(mockDoc.getElementById('userModal').classList.contains('show'), false);

    // Edit user WITHOUT clave omits clave from PUT payload
    openUsuarioEditModal(3, 'admin');
    mockDoc.getElementById('uNombre').value = 'Carlos Editado';
    mockDoc.getElementById('uArea').value = 'NOC';
    mockDoc.getElementById('uClave').value = '';
    await mockDoc.getElementById('btnGuardarUsuario').click();
    assert.equal(calls[1].url, 'api/usuarios/3');
    assert.equal(calls[1].method, 'PUT');
    assert.equal('clave' in calls[1].body, false);

    // Edit user WITH clave includes new clave (key rotation)
    openUsuarioEditModal(3, 'admin');
    mockDoc.getElementById('uClave').value = 'nueva999';
    await mockDoc.getElementById('btnGuardarUsuario').click();
    assert.equal(calls[2].url, 'api/usuarios/3');
    assert.equal(calls[2].method, 'PUT');
    assert.equal(calls[2].body.clave, 'nueva999');

    // loadUsuariosGestion fetches GET /api/usuarios
    await loadUsuariosGestion();
    assert.equal(calls[3].url.startsWith('api/usuarios'), true);
    assert.equal(calls[3].method, 'GET');

    // Delete user via #gList delegated [data-user-delete] click
    renderUsuariosGestion('superadmin');
    const delBtn = createMockElement('button');
    delBtn.dataset.userDelete = '4';
    mockDoc.getElementById('gList').appendChild(delBtn);
    globalThis.confirm = () => true;
    await mockDoc.getElementById('gList').dispatchEvent({ type: 'click', target: delBtn });
    assert.equal(calls[4].url, 'api/usuarios/4');
    assert.equal(calls[4].method, 'DELETE');
  });

  it('locks active NOC session immediately when a runtime API request returns 401 UNAUTHORIZED', async () => {
    const { sync } = await import('../js/main.js');
    stubApiSuccess();
    await bootstrap();
    mockDoc.getElementById('authPinInput').value = 'wave123';
    await mockDoc.getElementById('authForm').dispatchEvent({ type: 'submit' });
    await new Promise((resolve) => realSetTimeout(resolve, 25));
    assert.equal(getActiveSession()?.role, AUTH_ROLES.ANALISTA);

    globalThis.fetch = async () => ({
      ok: false,
      status: 401,
      json: async () => ({ ok: false, error: 'Sesión revocada', code: 'UNAUTHORIZED' }),
    });

    await sync(true);
    assert.equal(getActiveSession(), null);
    assert.equal(mockDoc.body.classList.contains('auth-locked'), true);
    assert.equal(memorySessionStorage.getItem(AUTH_STORAGE_KEY), null);
  });
});
