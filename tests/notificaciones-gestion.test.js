import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AUTH_ROLES } from '../js/config.js';
import { store } from '../js/state/store.js';
import {
  getActiveGestionTab,
  initGestionView,
  renderGestionView,
  setActiveGestionTab,
} from '../js/ui/gestionView.js';
import {
  closeNotificacionDetailModal,
  getNotificacionesGestionState,
  initNotificacionesGestion,
  loadNotificacionesGestion,
  openNotificacionDetailModal,
  renderNotificacionesGestion,
  resetNotificacionesGestionState,
} from '../js/ui/notificacionesGestion.js';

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
    classList: createClassList(initialClasses),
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
      if (selector === `[data-notif-filter]` && el.dataset.notifFilter !== undefined) return el;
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

const elements = new Map();
let notifTabBtn;
let notifCountBadge;
let activeTabBtn;

function setupDom() {
  elements.clear();
  for (const id of [
    'gList',
    'gSectionTitle',
    'gSectionSubtitle',
    'gSearch',
    'btnGestionAdd',
    'toast',
    'notifDetailModal',
    'ndTitle',
    'ndSubtitle',
    'ndMeta',
    'ndMessage',
    'ndPayload',
    'btnCloseNotifDetailModal',
    'btnCloseNotifDetailFooter',
    'btnNotifCopyJson',
    'btnNotifOpenRemitido',
  ]) {
    const tag = id === 'gSearch' ? 'input' : id.startsWith('btn') ? 'button' : 'div';
    elements.set(id, createMockEl(tag, id));
  }
  notifTabBtn = createMockEl('button', '', ['filter-btn', 'active']);
  notifTabBtn.dataset.gTab = 'notificaciones';
  activeTabBtn = notifTabBtn;

  notifCountBadge = createMockEl('span', '', ['tab-count']);
  notifCountBadge.dataset.gcount = 'notificaciones';
  notifCountBadge.textContent = '0';

  globalThis.document = {
    getElementById: (id) => elements.get(id) || null,
    querySelector: (selector) => {
      if (selector === '#gTabs [data-g-tab].active') return activeTabBtn;
      return null;
    },
    querySelectorAll: (selector) => {
      if (selector === '#gTabs [data-gcount]') return [notifCountBadge];
      if (selector === '#gTabs [data-g-tab]') return [notifTabBtn];
      return [];
    },
    createElement: (tag) => createMockEl(tag),
    addEventListener: () => {},
  };
}

function makeTarget(dataset = {}, value = '') {
  return {
    value,
    dataset,
    disabled: false,
    closest(selector) {
      if (selector === '[data-notif-filter]' && dataset.notifFilter !== undefined) return this;
      if (selector === '[data-notif-page]' && dataset.notifPage !== undefined) return this;
      if (selector === '[data-notif-action]' && dataset.notifAction !== undefined) return this;
      if (selector === '[data-notif-detail]' && dataset.notifDetail !== undefined) return this;
      return null;
    },
  };
}

describe('notificacionesGestion UI module', () => {
  beforeEach(() => {
    setupDom();
    store.apiBaseUrl = 'https://example.test/api';
    resetNotificacionesGestionState();
  });

  after(() => {
    globalThis.document = origDocument;
  });

  it('allows admin and superadmin to render table and badge, blocks analista', async () => {
    let currentRole = AUTH_ROLES.ADMIN;
    initNotificacionesGestion({
      getRole: () => currentRole,
      fetchNotificacionesImpl: async () => ({
        ok: true,
        data: [
          {
            id: 12,
            tipo: 'operaciones_recibida',
            categoria: 'operaciones',
            destinoRol: 'noc',
            titulo: 'Orden recibida · 000012',
            mensaje: 'Confirmada por Juan',
            actorNombre: 'Juan',
            derivacionId: 7,
            correlativo: '000012',
            payload: { derivacionId: 7 },
            createdAt: '2026-12-19 09:00:00',
          },
        ],
        maxId: 12,
        total: 42,
        page: 1,
        limit: 25,
        totalPages: 2,
        hasMore: true,
      }),
    });

    const loaded = await loadNotificacionesGestion({ resetPage: true });
    assert.equal(loaded, true);
    renderNotificacionesGestion();
    assert.equal(notifCountBadge.textContent, '42');
    assert.match(elements.get('gList').innerHTML, /Orden recibida · 000012/);
    assert.match(elements.get('gList').innerHTML, /Mostrando <b>1–1<\/b> de <b>42<\/b>/);

    currentRole = AUTH_ROLES.SUPERADMIN;
    renderNotificacionesGestion();
    assert.equal(notifCountBadge.textContent, '42');

    currentRole = AUTH_ROLES.ANALISTA;
    renderNotificacionesGestion();
    assert.equal(notifCountBadge.textContent, '0');
    assert.match(elements.get('gList').innerHTML, /Solo administradores/i);
  });

  it('resets page on filter change and navigates pagination with disabled bounds', async () => {
    const calls = [];
    initNotificacionesGestion({
      getRole: () => AUTH_ROLES.ADMIN,
      fetchNotificacionesImpl: async (_base, params) => {
        calls.push(params);
        const page = Number(params.page || 1);
        return {
          ok: true,
          data: [
            {
              id: 100 - page,
              tipo: 'operaciones_comentario',
              categoria: params.categoria || 'operaciones',
              destinoRol: params.destino || 'noc',
              titulo: `Item página ${page}`,
              mensaje: 'Msg',
              payload: {},
              createdAt: '2026-12-19 09:10:00',
            },
          ],
          maxId: 99,
          total: 60,
          page,
          limit: 25,
          totalPages: 3,
          hasMore: page < 3,
        };
      },
    });

    await loadNotificacionesGestion({ resetPage: true });
    renderNotificacionesGestion();
    assert.match(elements.get('gList').innerHTML, /data-notif-page="prev" disabled/);

    // Next page -> page 2
    elements.get('gList').dispatchEvent('click', {
      target: makeTarget({ notifPage: 'next' }),
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(calls.at(-1).page, 2);
    assert.equal(getNotificacionesGestionState().page, 2);

    // Change filter -> resets page back to 1
    elements.get('gList').dispatchEvent('change', {
      target: makeTarget({ notifFilter: 'categoria' }, 'adminolt'),
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(calls.at(-1).categoria, 'adminolt');
    assert.equal(calls.at(-1).page, 1);
    assert.equal(getNotificacionesGestionState().page, 1);

    // Last page disables next
    await loadNotificacionesGestion({ page: 3 });
    renderNotificacionesGestion();
    assert.match(elements.get('gList').innerHTML, /data-notif-page="next" disabled/);
  });

  it('discards stale responses using requestEpoch and invalidates on reset', async () => {
    const resolvers = [];
    initNotificacionesGestion({
      getRole: () => AUTH_ROLES.ADMIN,
      fetchNotificacionesImpl: () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        }),
    });

    const p1 = loadNotificacionesGestion({ page: 1 });
    const p2 = loadNotificacionesGestion({ page: 2 });

    // Second request finishes first
    resolvers[1]({
      ok: true,
      data: [{ id: 2, titulo: 'FRESH', tipo: 't', categoria: 'sae', destinoRol: 'noc', payload: {} }],
      maxId: 2,
      total: 1,
      page: 2,
      limit: 25,
      totalPages: 2,
      hasMore: false,
    });
    await p2;

    // First (stale) request resolves later
    resolvers[0]({
      ok: true,
      data: [{ id: 1, titulo: 'STALE', tipo: 't', categoria: 'sae', destinoRol: 'noc', payload: {} }],
      maxId: 1,
      total: 99,
      page: 1,
      limit: 25,
      totalPages: 4,
      hasMore: true,
    });
    await p1;

    assert.equal(getNotificacionesGestionState().items[0].titulo, 'FRESH');
    assert.equal(getNotificacionesGestionState().total, 1);

    // Reset invalidates in-flight call
    const p3 = loadNotificacionesGestion({ page: 1 });
    resetNotificacionesGestionState();
    resolvers[2]({
      ok: true,
      data: [{ id: 3, titulo: 'AFTER_RESET', tipo: 't', categoria: 'sae', destinoRol: 'noc', payload: {} }],
      maxId: 3,
      total: 5,
      page: 1,
      limit: 25,
      totalPages: 1,
      hasMore: false,
    });
    await p3;
    assert.equal(getNotificacionesGestionState().items.length, 0);
  });

  it('opens #notifDetailModal with pretty JSON and toggles #btnNotifOpenRemitido by derivacionId', async () => {
    const openedIds = [];
    initNotificacionesGestion({
      getRole: () => AUTH_ROLES.ADMIN,
      onOpenRemitido: (id) => openedIds.push(id),
      fetchNotificacionesImpl: async () => ({
        ok: true,
        data: [
          {
            id: 1,
            tipo: 'operaciones_finalizada',
            categoria: 'operaciones',
            destinoRol: 'noc',
            titulo: 'Finalizada #42',
            mensaje: 'Todo resuelto',
            actorNombre: 'Pedro',
            derivacionId: 42,
            correlativo: '000042',
            payload: { derivacionId: 42, estado: 'RESUELTO' },
            createdAt: '2026-12-19 08:30:00',
          },
          {
            id: 2,
            tipo: 'adminolt_estado',
            categoria: 'adminolt',
            destinoRol: 'noc',
            titulo: 'AdminOLT · OLT2',
            mensaje: 'OFFLINE',
            derivacionId: null,
            payload: { olt: 'OLT2' },
            createdAt: '2026-12-19 08:40:00',
          },
        ],
        maxId: 2,
        total: 2,
        page: 1,
        limit: 25,
        totalPages: 1,
        hasMore: false,
      }),
    });

    await loadNotificacionesGestion({ resetPage: true });
    assert.equal(openNotificacionDetailModal(1), true);
    assert.equal(elements.get('notifDetailModal').classList.contains('show'), true);
    assert.match(elements.get('ndPayload').textContent, /"derivacionId": 42/);
    assert.equal(elements.get('btnNotifOpenRemitido').classList.contains('is-hidden'), false);

    elements.get('btnNotifOpenRemitido').dispatchEvent('click');
    assert.deepEqual(openedIds, [42]);
    assert.equal(elements.get('notifDetailModal').classList.contains('show'), false);

    assert.equal(openNotificacionDetailModal(2), true);
    assert.equal(elements.get('btnNotifOpenRemitido').classList.contains('is-hidden'), true);
    closeNotificacionDetailModal();
    assert.equal(elements.get('notifDetailModal').classList.contains('show'), false);
  });

  it('exports full filtered set with limit=1000 instead of only current page items', async () => {
    const calls = [];
    const downloads = [];
    initNotificacionesGestion({
      getRole: () => AUTH_ROLES.ADMIN,
      fetchNotificacionesImpl: async (_base, params) => {
        calls.push(params);
        if (params.limit === 1000) {
          return {
            ok: true,
            data: Array.from({ length: 60 }, (_, idx) => ({ id: idx + 1, categoria: 'operaciones' })),
            maxId: 60,
            total: 60,
            page: 1,
            limit: 1000,
            totalPages: 1,
            hasMore: false,
          };
        }
        return {
          ok: true,
          data: Array.from({ length: 25 }, (_, idx) => ({ id: idx + 1, categoria: 'operaciones' })),
          maxId: 60,
          total: 60,
          page: 1,
          limit: 25,
          totalPages: 3,
          hasMore: true,
        };
      },
      downloadImpl: (content, filename) => {
        downloads.push({ content, filename });
      },
    });

    await loadNotificacionesGestion({ resetPage: true });
    elements.get('gList').dispatchEvent('change', {
      target: makeTarget({ notifFilter: 'categoria' }, 'operaciones'),
    });
    await new Promise((r) => setImmediate(r));

    elements.get('gList').dispatchEvent('click', {
      target: makeTarget({ notifAction: 'export' }),
    });
    await new Promise((r) => setImmediate(r));

    const exportCall = calls.find((c) => c.limit === 1000);
    assert.ok(exportCall);
    assert.equal(exportCall.categoria, 'operaciones');
    assert.equal(exportCall.page, 1);
    assert.equal(downloads.length, 1);
    assert.equal(downloads[0].filename, 'notificaciones_noc_operaciones.json');
    const parsed = JSON.parse(downloads[0].content);
    assert.equal(parsed.count, 60);
    assert.equal(parsed.notificaciones.length, 60);
  });

  it('exports full filtered set as Excel (.xlsx) with limit=1000 and XLSX MIME type', async () => {
    const calls = [];
    const downloads = [];
    initNotificacionesGestion({
      getRole: () => AUTH_ROLES.ADMIN,
      fetchNotificacionesImpl: async (_base, params) => {
        calls.push(params);
        if (params.limit === 1000) {
          return {
            ok: true,
            data: [
              {
                id: 1,
                createdAt: '2026-12-19 09:00:00',
                categoria: 'operaciones',
                destinoRol: 'noc',
                tipo: 'operaciones_recibida',
                titulo: 'Orden recibida',
                mensaje: 'Confirmada por Técnico A',
                actorNombre: 'Técnico A',
                correlativo: '000001',
                derivacionId: 5,
                payload: { derivacionId: 5 },
              },
            ],
            maxId: 1,
            total: 1,
            page: 1,
            limit: 1000,
            totalPages: 1,
            hasMore: false,
          };
        }
        return {
          ok: true,
          data: [],
          maxId: 0,
          total: 0,
          page: 1,
          limit: 25,
          totalPages: 1,
          hasMore: false,
        };
      },
      downloadImpl: (content, filename, mimeType) => {
        downloads.push({ content, filename, mimeType });
      },
    });

    await loadNotificacionesGestion({ resetPage: true });
    elements.get('gList').dispatchEvent('change', {
      target: makeTarget({ notifFilter: 'categoria' }, 'operaciones'),
    });
    await new Promise((r) => setImmediate(r));

    elements.get('gList').dispatchEvent('change', {
      target: makeTarget({ notifFilter: 'destino' }, 'noc'),
    });
    await new Promise((r) => setImmediate(r));

    elements.get('gList').dispatchEvent('click', {
      target: makeTarget({ notifAction: 'export-excel' }),
    });
    await new Promise((r) => setImmediate(r));

    const exportCall = calls.find((c) => c.limit === 1000);
    assert.ok(exportCall);
    assert.equal(exportCall.categoria, 'operaciones');
    assert.equal(exportCall.destino, 'noc');
    assert.equal(exportCall.page, 1);
    assert.equal(downloads.length, 1);
    assert.equal(downloads[0].filename, 'notificaciones_noc_operaciones.xlsx');
    assert.equal(
      downloads[0].mimeType,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    assert.ok(downloads[0].content instanceof Uint8Array);
    assert.equal(downloads[0].content[0], 0x50);
    assert.equal(downloads[0].content[1], 0x4b);
    assert.equal(downloads[0].content[2], 0x03);
    assert.equal(downloads[0].content[3], 0x04);
  });

  it('cancels in-flight export download and toast after resetNotificacionesGestionState (requestEpoch guard)', async () => {
    let resolveExport = null;
    const downloads = [];
    initNotificacionesGestion({
      getRole: () => AUTH_ROLES.ADMIN,
      fetchNotificacionesImpl: (_base, params) => {
        if (params.limit === 1000) {
          return new Promise((resolve) => {
            resolveExport = resolve;
          });
        }
        return Promise.resolve({
          ok: true,
          data: [{ id: 1, categoria: 'operaciones' }],
          maxId: 1,
          total: 1,
          page: 1,
          limit: 25,
          totalPages: 1,
          hasMore: false,
        });
      },
      downloadImpl: (content, filename) => downloads.push({ content, filename }),
    });

    await loadNotificacionesGestion({ resetPage: true });
    elements.get('gList').dispatchEvent('click', {
      target: makeTarget({ notifAction: 'export' }),
    });
    assert.equal(typeof resolveExport, 'function');

    // Simulate logout before export resolves
    resetNotificacionesGestionState();
    resolveExport({
      ok: true,
      data: [{ id: 1, categoria: 'operaciones' }],
      maxId: 1,
      total: 1,
      page: 1,
      limit: 1000,
      totalPages: 1,
      hasMore: false,
    });
    await new Promise((r) => setImmediate(r));

    assert.equal(downloads.length, 0);
    assert.equal(elements.get('toast').innerHTML, '');
  });

  it('omits month from query params when a specific date filter is active', async () => {
    const calls = [];
    initNotificacionesGestion({
      getRole: () => AUTH_ROLES.ADMIN,
      fetchNotificacionesImpl: async (_base, params) => {
        calls.push(params);
        return {
          ok: true,
          data: [],
          maxId: 0,
          total: 0,
          page: 1,
          limit: 25,
          totalPages: 1,
          hasMore: false,
        };
      },
    });

    elements.get('gList').dispatchEvent('change', {
      target: makeTarget({ notifFilter: 'month' }, '2026-11'),
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(calls.at(-1).month, '2026-11');

    elements.get('gList').dispatchEvent('change', {
      target: makeTarget({ notifFilter: 'date' }, '2026-12-19'),
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(calls.at(-1).date, '2026-12-19');
    assert.equal(calls.at(-1).month, undefined);
  });

  it('recovers automatically when target page exceeds totalPages while total > 0', async () => {
    const calls = [];
    initNotificacionesGestion({
      getRole: () => AUTH_ROLES.ADMIN,
      fetchNotificacionesImpl: async (_base, params) => {
        calls.push(params);
        if (params.page === 5) {
          return {
            ok: true,
            data: [],
            maxId: 30,
            total: 30,
            page: 5,
            limit: 25,
            totalPages: 2,
            hasMore: false,
          };
        }
        return {
          ok: true,
          data: [{ id: 1, titulo: 'Recovered page 2', tipo: 't', categoria: 'sae', destinoRol: 'noc', payload: {} }],
          maxId: 30,
          total: 30,
          page: 2,
          limit: 25,
          totalPages: 2,
          hasMore: false,
        };
      },
    });

    const ok = await loadNotificacionesGestion({ page: 5 });
    assert.equal(ok, true);
    assert.deepEqual(
      calls.map((c) => c.page),
      [5, 2]
    );
    assert.equal(getNotificacionesGestionState().page, 2);
    assert.equal(getNotificacionesGestionState().items.length, 1);
    assert.equal(getNotificacionesGestionState().items[0].titulo, 'Recovered page 2');
  });

  it('falls back to document.execCommand copy when navigator.clipboard is unavailable or rejects', async () => {
    let copied = false;
    let appended = null;
    const prevBody = globalThis.document.body;
    const prevExec = globalThis.document.execCommand;
    globalThis.document.body = {
      appendChild: (node) => {
        appended = node;
      },
      removeChild: () => {},
    };
    globalThis.document.execCommand = (cmd) => {
      if (cmd === 'copy') copied = true;
      return true;
    };

    try {
      initNotificacionesGestion({
        getRole: () => AUTH_ROLES.ADMIN,
        fetchNotificacionesImpl: async () => ({
          ok: true,
          data: [
            {
              id: 9,
              titulo: 'Copy test',
              tipo: 't',
              categoria: 'sae',
              destinoRol: 'noc',
              payload: { alpha: 1 },
            },
          ],
          maxId: 9,
          total: 1,
          page: 1,
          limit: 25,
          totalPages: 1,
          hasMore: false,
        }),
      });
      await loadNotificacionesGestion({ resetPage: true });
      openNotificacionDetailModal(9);
      const fakeTextarea = createMockEl('textarea');
      fakeTextarea.select = () => {};
      fakeTextarea.setAttribute = () => {};
      globalThis.document.createElement = (tag) => (tag === 'textarea' ? fakeTextarea : createMockEl(tag));

      elements.get('btnNotifCopyJson').dispatchEvent('click');
      await new Promise((r) => setImmediate(r));

      assert.equal(copied, true);
      assert.ok(appended);
      assert.match(appended.value, /"alpha": 1/);
      assert.match(elements.get('toast').innerHTML, /JSON copiado al portapapeles/);
    } finally {
      globalThis.document.body = prevBody;
      globalThis.document.execCommand = prevExec;
    }
  });
});

describe('notificacionesGestion integration with index.html and gestionView', () => {
  beforeEach(() => {
    setupDom();
    store.apiBaseUrl = 'https://example.test/api';
    resetNotificacionesGestionState();
  });

  after(() => {
    globalThis.document = origDocument;
  });

  it('defines notifications sub-tab without data-superadmin-only and full #notifDetailModal contract in index.html', () => {
    const htmlPath = path.resolve(process.cwd(), 'index.html');
    const html = fs.readFileSync(htmlPath, 'utf8');

    const gTabsMatch = html.match(/id="gTabs"[\s\S]*?<\/div>/i);
    assert.ok(gTabsMatch, 'index.html should contain #gTabs');
    const gTabsHtml = gTabsMatch[0];

    const tabBtnMatch = gTabsHtml.match(/<button[^>]*data-g-tab="notificaciones"[^>]*>[\s\S]*?<\/button>/i);
    assert.ok(tabBtnMatch, '#gTabs should contain button[data-g-tab="notificaciones"]');
    assert.doesNotMatch(tabBtnMatch[0], /data-superadmin-only/i);
    assert.match(tabBtnMatch[0], /data-gcount="notificaciones"/);

    for (const requiredId of [
      'notifDetailModal',
      'ndTitle',
      'ndSubtitle',
      'ndMeta',
      'ndMessage',
      'ndPayload',
      'btnNotifOpenRemitido',
      'btnNotifCopyJson',
      'btnCloseNotifDetailModal',
      'btnCloseNotifDetailFooter',
    ]) {
      assert.match(html, new RegExp(`id="${requiredId}"`), `index.html missing #${requiredId}`);
    }
  });

  it('allows admin to activate notificaciones tab, hides #btnGestionAdd, keeps remitidos blocked, and restores #btnGestionAdd', () => {
    initGestionView({ getRole: () => AUTH_ROLES.ADMIN });

    setActiveGestionTab('notificaciones');
    assert.equal(getActiveGestionTab(), 'notificaciones');
    renderGestionView();
    assert.equal(elements.get('btnGestionAdd').classList.contains('is-hidden'), true);
    assert.equal(
      elements.get('gSearch').placeholder,
      'Buscar por título, mensaje, actor, correlativo o tipo...'
    );

    setActiveGestionTab('remitidos');
    assert.equal(getActiveGestionTab(), 'notificaciones');

    setActiveGestionTab('analistas');
    assert.equal(getActiveGestionTab(), 'analistas');
    renderGestionView();
    assert.equal(elements.get('btnGestionAdd').classList.contains('is-hidden'), false);
  });
});
