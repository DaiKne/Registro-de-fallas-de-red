import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AUTH_ROLES, GESTION_CACHE_TTL_MS } from '../js/config.js';
import { store } from '../js/state/store.js';
import {
  getActiveGestionTab,
  initGestionView,
  loadActiveGestionTabData,
  renderGestionView,
  setActiveGestionTab,
} from '../js/ui/gestionView.js';
import {
  initUsuariosGestion,
  resetUsuariosGestionState,
} from '../js/ui/usuariosGestion.js';
import {
  initNotificacionesGestion,
  invalidateNotificacionesGestionCache,
  resetNotificacionesGestionState,
  setNotificacionesSubTab,
} from '../js/ui/notificacionesGestion.js';
import {
  initRemitidosGestion,
  invalidateRemitidosGestionCache,
  resetRemitidosGestionState,
} from '../js/ui/remitidosGestion.js';
import {
  initOrdenesSaeGestion,
  invalidateOrdenesSaeGestionCache,
  resetOrdenesSaeGestionState,
} from '../js/ui/ordenesSaeGestion.js';
import {
  initSistemaGestion,
  invalidateSistemaGestionCache,
  resetSistemaGestionState,
} from '../js/ui/sistemaGestion.js';

function createClassList(initial = []) {
  const set = new Set(initial);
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

function createMockEl(tagName = 'div', id = '', initialClasses = []) {
  const listeners = new Map();
  let _innerHTML = '';
  const el = {
    tagName: tagName.toUpperCase(),
    id,
    dataset: {},
    style: {},
    value: '',
    placeholder: '',
    disabled: false,
    textContent: '',
    children: [],
    classList: createClassList(initialClasses),
    appendChild(child) {
      el.children.push(child);
      return child;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(type, event = {}) {
      const fns = listeners.get(type) || [];
      for (const fn of fns) {
        fn({ target: el, preventDefault() {}, ...event });
      }
    },
    closest(selector) {
      if (selector === '[data-g-tab]' && el.dataset.gTab !== undefined) return el;
      return null;
    },
    set innerHTML(val) {
      _innerHTML = String(val ?? '');
    },
    get innerHTML() {
      return _innerHTML;
    },
  };
  return el;
}

const origDocument = globalThis.document;
const origFetch = globalThis.fetch;

const elements = new Map();
let tabButtons = [];
let countBadges = [];
let searchBarEl = null;

function setupDom() {
  elements.clear();
  tabButtons = [];
  countBadges = [];

  for (const id of [
    'gTabs',
    'gList',
    'gSectionTitle',
    'gSectionSubtitle',
    'gSearch',
    'btnGestionAdd',
    'btnGestionRefresh',
    'toast',
    'notifDetailModal',
    'userModal',
    'remitidoEditModal',
    'reporteEditModal',
    'systemTeardownModal',
  ]) {
    const tag = id === 'gSearch' ? 'input' : id.startsWith('btn') ? 'button' : 'div';
    elements.set(id, createMockEl(tag, id));
  }

  searchBarEl = createMockEl('div', '', ['gestion-search-bar']);

  const tabs = [
    'analistas',
    'equipos',
    'tipos-falla',
    'usuarios',
    'notificaciones',
    'remitidos',
    'ordenes-sae',
    'reportes',
    'sistema',
  ];
  for (const key of tabs) {
    const btn = createMockEl('button', '', key === 'analistas' ? ['filter-btn', 'active'] : ['filter-btn']);
    btn.dataset.gTab = key;
    tabButtons.push(btn);
    elements.get('gTabs').appendChild(btn);

    if (key !== 'sistema') {
      const badge = createMockEl('span', '', ['tab-count']);
      badge.dataset.gcount = key;
      badge.textContent = ['usuarios', 'notificaciones', 'remitidos', 'ordenes-sae'].includes(key)
        ? '—'
        : '0';
      countBadges.push(badge);
    }
  }

  globalThis.document = {
    getElementById: (id) => elements.get(id) || null,
    querySelector: (selector) => {
      if (selector === '#gTabs [data-g-tab].active') {
        return tabButtons.find((b) => b.classList.contains('active')) || null;
      }
      if (selector === '.gestion-search-bar') return searchBarEl;
      return null;
    },
    querySelectorAll: (selector) => {
      if (selector === '#gTabs [data-gcount]') return countBadges;
      if (selector === '#gTabs [data-g-tab]') return tabButtons;
      return [];
    },
    createElement: (tag) => createMockEl(tag),
    addEventListener: () => {},
  };
}

function getBadgeText(key) {
  return countBadges.find((b) => b.dataset.gcount === key)?.textContent;
}

function clickTab(tabKey) {
  const btn = tabButtons.find((b) => b.dataset.gTab === tabKey);
  assert.ok(btn, `Expected tab button for ${tabKey}`);
  elements.get('gTabs').dispatchEvent('click', { target: btn });
}

function makeResponse(payload) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Gestión Proposal 1: per-sub-tab lazy loading + TTL cache', () => {
  let fetchCalls;
  let ensureCatalogsCalls;
  let refreshReportesCalls;

  beforeEach(() => {
    setupDom();
    store.apiBaseUrl = 'https://example.test/api';
    store.catalogs = {
      analistas: [{ id: 1, nombre: 'David Moro' }],
      equipos: [{ id: 1, descripcion: 'HUB-1' }],
      tiposFalla: [{ id: 1, descripcion: 'Corte FO' }],
    };

    fetchCalls = [];
    ensureCatalogsCalls = [];
    refreshReportesCalls = 0;

    globalThis.fetch = async (url) => {
      const u = String(url);
      fetchCalls.push(u);
      if (u.includes('/usuarios')) {
        return makeResponse({ ok: true, data: [{ id: 1, nombre: 'User 1', rol: 'analista', activo: true }] });
      }
      if (u.includes('/notificaciones')) {
        return makeResponse({
          ok: true,
          data: [{ id: 10, tipo: 't', categoria: 'operaciones', destinoRol: 'noc', titulo: 'N1', mensaje: 'M', payload: {} }],
          maxId: 10,
          total: 5,
          page: 1,
          limit: 25,
          totalPages: 1,
          hasMore: false,
        });
      }
      if (u.includes('/system/notification-targets')) {
        return makeResponse({
          ok: true,
          items: [],
          mutedKeys: { adminolt: [], smartolt: [] },
          summary: {
            total: 0,
            enabledCount: 0,
            mutedCount: 0,
            bySource: {
              adminolt: { total: 0, enabledCount: 0, mutedCount: 0 },
              smartolt: { total: 0, enabledCount: 0, mutedCount: 0 },
            },
          },
        });
      }
      if (u.includes('/derivaciones/destinos')) {
        return makeResponse({ ok: true, data: [] });
      }
      if (u.includes('/derivaciones')) {
        return makeResponse({ ok: true, data: [{ id: 1, estado: 'PENDIENTE', oculto: false }] });
      }
      if (u.includes('/ordenes-sae')) {
        return makeResponse({ ok: true, data: [{ id: 7, nroOrden: 'WM001' }] });
      }
      if (u.includes('/system/integrations')) {
        return makeResponse({
          ok: true,
          allEnabled: true,
          allDisabled: false,
          integrations: {
            saeplus: { enabled: true },
            adminolt: { enabled: true },
            smartolt: { enabled: true },
          },
        });
      }
      if (u.includes('/system/teardown/status')) {
        return makeResponse({ ok: true, ready: false, checks: {}, inventory: {} });
      }
      return makeResponse({ ok: true });
    };

    const getRole = () => AUTH_ROLES.SUPERADMIN;
    resetUsuariosGestionState();
    resetNotificacionesGestionState();
    resetRemitidosGestionState();
    resetOrdenesSaeGestionState();
    resetSistemaGestionState();

    initUsuariosGestion({ getRole });
    initNotificacionesGestion({ getRole });
    initRemitidosGestion({ getRole });
    initOrdenesSaeGestion({ getRole });
    initSistemaGestion({ getRole });
    initGestionView({
      getRole,
      onEnsureCatalogs: (opts) => {
        ensureCatalogsCalls.push(opts);
      },
      onRefreshReportes: () => {
        refreshReportesCalls += 1;
      },
    });
  });

  after(() => {
    globalThis.document = origDocument;
    globalThis.fetch = origFetch;
  });

  it('exports GESTION_CACHE_TTL_MS = 60000 and shows — for unvisited lazy badges', () => {
    assert.equal(GESTION_CACHE_TTL_MS, 60000);
    renderGestionView();

    assert.equal(getBadgeText('analistas'), '1');
    assert.equal(getBadgeText('equipos'), '1');
    assert.equal(getBadgeText('tipos-falla'), '1');
    assert.equal(getBadgeText('usuarios'), '—');
    assert.equal(getBadgeText('notificaciones'), '—');
    assert.equal(getBadgeText('remitidos'), '—');
    assert.equal(getBadgeText('ordenes-sae'), '—');
  });

  it('loads only catalogs (force: false) on analistas and makes 0 requests to other Gestión tabs', async () => {
    assert.equal(getActiveGestionTab(), 'analistas');
    await loadActiveGestionTabData({ force: false });

    assert.deepEqual(ensureCatalogsCalls, [{ force: false }]);
    assert.equal(fetchCalls.length, 0);
  });

  it('loads each sub-tab lazily on click, caches within TTL, and resets badges on logout', async () => {
    clickTab('usuarios');
    await new Promise((r) => setImmediate(r));
    assert.equal(fetchCalls.filter((u) => u.includes('/usuarios')).length, 1);
    assert.equal(fetchCalls.length, 1);
    assert.equal(getBadgeText('usuarios'), '1');

    // Switch away and back within TTL -> cache hit (no extra fetch)
    clickTab('analistas');
    await new Promise((r) => setImmediate(r));
    clickTab('usuarios');
    await new Promise((r) => setImmediate(r));
    assert.equal(fetchCalls.filter((u) => u.includes('/usuarios')).length, 1);

    // Remitidos lazy load + cache hit + invalidation
    fetchCalls.length = 0;
    clickTab('remitidos');
    await new Promise((r) => setImmediate(r));
    assert.equal(fetchCalls.filter((u) => u.includes('/derivaciones')).length, 2);
    assert.equal(getBadgeText('remitidos'), '1');

    clickTab('analistas');
    clickTab('remitidos');
    await new Promise((r) => setImmediate(r));
    assert.equal(fetchCalls.filter((u) => u.includes('/derivaciones')).length, 2);

    invalidateRemitidosGestionCache();
    clickTab('analistas');
    clickTab('remitidos');
    await new Promise((r) => setImmediate(r));
    assert.equal(fetchCalls.filter((u) => u.includes('/derivaciones')).length, 4);

    // Ordenes SAE lazy load + invalidation
    fetchCalls.length = 0;
    clickTab('ordenes-sae');
    await new Promise((r) => setImmediate(r));
    assert.equal(fetchCalls.filter((u) => u.includes('/ordenes-sae')).length, 1);
    assert.equal(getBadgeText('ordenes-sae'), '1');

    invalidateOrdenesSaeGestionCache();
    clickTab('analistas');
    clickTab('ordenes-sae');
    await new Promise((r) => setImmediate(r));
    assert.equal(fetchCalls.filter((u) => u.includes('/ordenes-sae')).length, 2);

    // Sistema lazy load + cache hit + invalidation
    fetchCalls.length = 0;
    clickTab('sistema');
    await new Promise((r) => setImmediate(r));
    assert.equal(fetchCalls.filter((u) => u.includes('/system/integrations')).length, 1);
    assert.equal(fetchCalls.filter((u) => u.includes('/system/teardown/status')).length, 1);

    clickTab('analistas');
    clickTab('sistema');
    await new Promise((r) => setImmediate(r));
    assert.equal(fetchCalls.filter((u) => u.includes('/system/integrations')).length, 1);
    assert.equal(fetchCalls.filter((u) => u.includes('/system/teardown/status')).length, 1);

    invalidateSistemaGestionCache();
    clickTab('analistas');
    clickTab('sistema');
    await new Promise((r) => setImmediate(r));
    assert.equal(fetchCalls.filter((u) => u.includes('/system/integrations')).length, 2);
    assert.equal(fetchCalls.filter((u) => u.includes('/system/teardown/status')).length, 2);

    // Reset reverts badges back to —
    resetUsuariosGestionState();
    resetNotificacionesGestionState();
    resetRemitidosGestionState();
    resetOrdenesSaeGestionState();
    assert.equal(getBadgeText('usuarios'), '—');
    assert.equal(getBadgeText('notificaciones'), '—');
    assert.equal(getBadgeText('remitidos'), '—');
    assert.equal(getBadgeText('ordenes-sae'), '—');
  });

  it('does not fetch notification targets until switching to the Equipos y HUBs sub-tab', async () => {
    clickTab('notificaciones');
    await new Promise((r) => setImmediate(r));

    assert.equal(fetchCalls.filter((u) => u.includes('/notificaciones')).length, 1);
    assert.equal(fetchCalls.filter((u) => u.includes('/system/notification-targets')).length, 0);
    assert.equal(getBadgeText('notificaciones'), '5');

    // Invalidate historial cache and re-enter -> refetches historial only
    invalidateNotificacionesGestionCache();
    clickTab('analistas');
    clickTab('notificaciones');
    await new Promise((r) => setImmediate(r));
    assert.equal(fetchCalls.filter((u) => u.includes('/notificaciones')).length, 2);
    assert.equal(fetchCalls.filter((u) => u.includes('/system/notification-targets')).length, 0);

    // Switch to targets sub-tab -> now fetches targets once and caches
    setNotificacionesSubTab('targets', AUTH_ROLES.SUPERADMIN);
    await new Promise((r) => setImmediate(r));
    assert.equal(fetchCalls.filter((u) => u.includes('/system/notification-targets')).length, 1);

    setNotificacionesSubTab('historial', AUTH_ROLES.SUPERADMIN);
    await new Promise((r) => setImmediate(r));
    setNotificacionesSubTab('targets', AUTH_ROLES.SUPERADMIN);
    await new Promise((r) => setImmediate(r));
    assert.equal(fetchCalls.filter((u) => u.includes('/system/notification-targets')).length, 1);
  });

  it('toggles #btnGestionRefresh visibility per tab and forces refresh on click', async () => {
    const refreshBtn = elements.get('btnGestionRefresh');

    assert.equal(refreshBtn.classList.contains('is-hidden'), false);
    clickTab('usuarios');
    await new Promise((r) => setImmediate(r));
    assert.equal(refreshBtn.classList.contains('is-hidden'), false);
    assert.equal(fetchCalls.filter((u) => u.includes('/usuarios')).length, 1);

    // Manual refresh forces reload even inside TTL
    refreshBtn.dispatchEvent('click');
    await new Promise((r) => setImmediate(r));
    assert.equal(fetchCalls.filter((u) => u.includes('/usuarios')).length, 2);

    // Reportes manual refresh invokes onRefreshReportes
    clickTab('reportes');
    await new Promise((r) => setImmediate(r));
    assert.equal(refreshBtn.classList.contains('is-hidden'), false);
    refreshBtn.dispatchEvent('click');
    await new Promise((r) => setImmediate(r));
    assert.equal(refreshReportesCalls, 1);

    // Hidden on notificaciones and sistema (they have their own refresh buttons)
    setActiveGestionTab('notificaciones');
    renderGestionView();
    assert.equal(refreshBtn.classList.contains('is-hidden'), true);

    setActiveGestionTab('sistema');
    renderGestionView();
    assert.equal(refreshBtn.classList.contains('is-hidden'), true);
  });

  it('verifies index.html and main.js wiring for Proposal 1', () => {
    const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
    assert.match(html, /id="btnGestionRefresh"/);
    assert.match(html, /data-gcount="usuarios">—<\/span>/);
    assert.match(html, /data-gcount="notificaciones">—<\/span>/);
    assert.match(html, /data-gcount="remitidos">—<\/span>/);
    assert.match(html, /data-gcount="ordenes-sae">—<\/span>/);

    const mainSrc = fs.readFileSync(path.join(process.cwd(), 'js/main.js'), 'utf8');
    const gestionNavMatch = mainSrc.match(/else if \(pageName === 'gestion'\) \{([\s\S]*?)\r?\n  \}/);
    assert.ok(gestionNavMatch, 'Expected gestion branch in navigateTo');
    assert.match(gestionNavMatch[1], /loadActiveGestionTabData\(\{\s*force:\s*false\s*\}\)/);
    assert.doesNotMatch(gestionNavMatch[1], /loadSistemaTeardownStatus/);
    assert.doesNotMatch(gestionNavMatch[1], /loadRemitidosGestion/);
    assert.doesNotMatch(gestionNavMatch[1], /loadOrdenesSaeGestion/);
    assert.doesNotMatch(gestionNavMatch[1], /loadUsuariosGestion/);
  });
});
