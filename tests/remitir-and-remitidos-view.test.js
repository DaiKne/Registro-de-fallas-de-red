import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AUTH_ROLES, DB_SCHEMA_ID, DEFAULT_API_BASE, STORAGE_KEY } from '../js/config.js';
import { createSession, clearSession } from '../js/services/auth.js';

function createMemoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, val) => data.set(key, String(val)),
    removeItem: (key) => data.delete(key),
  };
}

function unescapeAttr(val) {
  return String(val)
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function createClassList(el) {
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
    _set: set,
  };
}

function parseButtonsFromHtml(html, parent) {
  const nodes = [];
  const btnRe = /<button\b([^>]*)>([\s\S]*?)<\/button>/gi;
  let match;
  while ((match = btnRe.exec(html)) !== null) {
    const attrsStr = match[1] || '';
    const inner = match[2] || '';
    const btn = createMockElement('button');
    btn.parentNode = parent;
    btn.innerHTML = inner;

    const classMatch = /class="([^"]*)"/i.exec(attrsStr);
    if (classMatch) {
      btn.className = unescapeAttr(classMatch[1]);
    }
    const attrRe = /data-([a-z0-9-]+)="([^"]*)"/gi;
    let attrMatch;
    while ((attrMatch = attrRe.exec(attrsStr)) !== null) {
      const camel = attrMatch[1].replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      btn.dataset[camel] = unescapeAttr(attrMatch[2]);
    }
    nodes.push(btn);
  }
  return nodes;
}

function createMockElement(tagName = 'div', id = '') {
  const attrs = new Map();
  const listeners = new Map();
  let _innerHTML = '';
  let _value = '';
  let _hasExplicitValue = false;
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
    selected: false,
    classList: null,
    set className(val) {
      el.classList._set.clear();
      String(val || '')
        .split(/\s+/)
        .filter(Boolean)
        .forEach((c) => el.classList._set.add(c));
    },
    get className() {
      return Array.from(el.classList._set).join(' ');
    },
    get options() {
      return el.children.filter((c) => c.tagName === 'OPTION');
    },
    get value() {
      if (el.tagName === 'SELECT') {
        const selected = el.options.find((o) => o.selected);
        if (selected) return selected.value;
        return el.options[0]?.value ?? _value;
      }
      return _value;
    },
    set value(v) {
      const str = String(v ?? '');
      _value = str;
      _hasExplicitValue = true;
      if (el.tagName === 'SELECT') {
        let matched = false;
        for (const opt of el.options) {
          if (!matched && opt.value === str) {
            opt.selected = true;
            matched = true;
          } else {
            opt.selected = false;
          }
        }
      }
    },
    get textContent() {
      return _textContent;
    },
    set textContent(v) {
      _textContent = String(v ?? '');
      if (el.tagName === 'OPTION' && !_hasExplicitValue) {
        _value = _textContent;
      }
    },
    get innerHTML() {
      return _innerHTML;
    },
    set innerHTML(html) {
      _innerHTML = String(html ?? '');
      if (_innerHTML === '') {
        el.children = [];
        return;
      }
      if (
        el.id === 'list' ||
        el.id === 'remitidosList' ||
        el.id === 'remitidosKpiGrid' ||
        el.id === 'kpiGrid' ||
        el.id === 'nocNotifList'
      ) {
        el.children = parseButtonsFromHtml(_innerHTML, el);
      }
    },
    appendChild(child) {
      child.parentNode = el;
      el.children.push(child);
      if (el.tagName === 'SELECT' && el.options.length === 1 && !el.options.some((o) => o.selected)) {
        child.selected = true;
      }
      return child;
    },
    removeChild(child) {
      el.children = el.children.filter((c) => c !== child);
      child.parentNode = null;
      return child;
    },
    remove() {
      if (el.parentNode) {
        el.parentNode.removeChild(el);
      }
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
    _listeners: listeners,
    async dispatchEvent(eventObj) {
      const evt = typeof eventObj === 'string' ? { type: eventObj } : eventObj;
      evt.target = evt.target || el;
      let stopped = false;
      evt.preventDefault = evt.preventDefault || (() => {});
      evt.stopPropagation =
        evt.stopPropagation ||
        (() => {
          stopped = true;
        });
      let cur = el;
      while (cur) {
        for (const fn of cur._listeners?.get(evt.type) || []) {
          await fn(evt);
        }
        if (stopped || evt.type !== 'click') break;
        cur = cur.parentNode;
      }
    },
    click() {
      return el.dispatchEvent({ type: 'click', target: el });
    },
    focus() {},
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

  el.classList = createClassList(el);
  return el;
}

function matchesSimpleSelector(el, sel) {
  if (!el || !sel) return false;
  if (sel === 'option[data-dynamic="true"]') {
    return el.tagName === 'OPTION' && el.dataset?.dynamic === 'true';
  }
  if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
  if (sel.startsWith('#')) return el.id === sel.slice(1);
  if (sel === '[data-action]') return el.dataset?.action !== undefined;
  if (sel === '[data-count-for]') return el.dataset?.countFor !== undefined;
  if (sel === '[data-kpi-filter]') return el.dataset?.kpiFilter !== undefined;
  if (sel === '[data-rem-count]') return el.dataset?.remCount !== undefined;
  if (sel === '[data-rem-estado]') return el.dataset?.remEstado !== undefined;
  if (sel === '[data-rem-kpi]') return el.dataset?.remKpi !== undefined;
  if (sel === '[data-notif-operaciones]') return el.dataset?.notifOperaciones !== undefined;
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

function createMockDocument() {
  const elements = new Map();
  const root = createMockElement('div', '__root__');
  const body = createMockElement('body');
  const docListeners = new Map();

  function register(id, tag = 'div') {
    const el = createMockElement(tag, id);
    elements.set(id, el);
    root.appendChild(el);
    return el;
  }

  const ids = [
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
    ['remitirModal', 'div'],
    ['rmEventTitle', 'h3'],
    ['rmEventMeta', 'div'],
    ['rmTecnico', 'select'],
    ['rmRemitidoPor', 'select'],
    ['rmObs', 'textarea'],
    ['btnConfirmRemitir', 'button'],
    ['btnCancelarRemitir', 'button'],
    ['btnCloseRemitirModal', 'button'],
    ['pRemitidos', 'section'],
    ['remitidosBanner', 'div'],
    ['remitidosAreaFilter', 'select'],
    ['remitidosMonth', 'select'],
    ['remitidosSyncInfo', 'div'],
    ['btnRemitidosRefresh', 'button'],
    ['remitidosKpiGrid', 'div'],
    ['remitidosChips', 'div'],
    ['remitidosSubtitle', 'p'],
    ['remitidosSearch', 'input'],
    ['remitidosList', 'div'],
    ['remitidoDetailModal', 'div'],
    ['remDetailTitle', 'h3'],
    ['remDetailSubtitle', 'div'],
    ['remDetailNocMeta', 'div'],
    ['remDetailObsDerivacion', 'div'],
    ['remDetailTechMeta', 'div'],
    ['remDetailObsAreaMeta', 'span'],
    ['remDetailObsArea', 'div'],
    ['btnRemDetailTicket', 'button'],
    ['btnCloseRemDetailModal', 'button'],
    ['btnCloseRemDetailFooter', 'button'],
    ['nocNotifPanel', 'div'],
    ['btnNocNotif', 'button'],
    ['nocNotifBadge', 'span'],
    ['btnNocNotifClear', 'button'],
    ['nocNotifList', 'div'],
    ['pushStatusText', 'span'],
    ['btnPushToggle', 'button'],
    ['pushMobileHint', 'div'],
    ['toast', 'div'],
  ];

  for (const [id, tag] of ids) {
    register(id, tag);
  }

  elements.get('remitirModal').classList.add('sheet');
  elements.get('remitidoDetailModal').classList.add('sheet');

  const chipsEl = elements.get('chips');
  for (const [eVal, label] of [
    ['', 'Todos'],
    ['INICIO', 'Iniciados'],
    ['ACTUALIZACION', 'Actualizados'],
    ['FINALIZACION', 'Finalizados'],
  ]) {
    const btn = createMockElement('button');
    btn.classList.add('filter-btn');
    if (eVal === '') btn.classList.add('active');
    btn.dataset.e = eVal;
    const count = createMockElement('span');
    count.classList.add('tab-count');
    count.dataset.countFor = eVal;
    count.textContent = '0';
    btn.appendChild(count);
    btn.textContent = label;
    chipsEl.appendChild(btn);
  }

  const remChipsEl = elements.get('remitidosChips');
  for (const [estadoVal, label] of [
    ['', 'Todos'],
    ['PENDIENTE', 'Pendientes'],
    ['EN_PROCESO', 'Recibidos'],
    ['RESUELTO', 'Finalizados'],
  ]) {
    const btn = createMockElement('button');
    btn.classList.add('filter-btn');
    if (estadoVal === '') btn.classList.add('active');
    btn.dataset.remEstado = estadoVal;
    const count = createMockElement('span');
    count.classList.add('tab-count');
    count.dataset.remCount = estadoVal;
    count.textContent = '0';
    btn.appendChild(count);
    btn.textContent = label;
    remChipsEl.appendChild(btn);
  }

  return {
    body,
    visibilityState: 'visible',
    getElementById: (id) => elements.get(id) || null,
    createElement: (tag) => createMockElement(tag),
    querySelector: (sel) => queryAllInSubtree(root, sel)[0] || null,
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
  };
}

const originalDescriptors = {
  localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
  sessionStorage: Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage'),
  document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
  fetch: Object.getOwnPropertyDescriptor(globalThis, 'fetch'),
  navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
};

const memoryLocalStorage = createMemoryStorage({
  [`${STORAGE_KEY}_db_id`]: DB_SCHEMA_ID,
  [`${STORAGE_KEY}_rows`]: '[]',
});
const memorySessionStorage = createMemoryStorage();
let mockDoc = createMockDocument();

Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: memoryLocalStorage });
Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: memorySessionStorage });
Object.defineProperty(globalThis, 'document', { configurable: true, value: mockDoc });

const { getLocalMonthKey } = await import('../js/domain/records.js');
const { applySyncedRows, getConsolidated, setCatalogs, setLiveMonth, store } = await import(
  '../js/state/store.js'
);
const { initLiveView, renderLiveList } = await import('../js/ui/liveView.js');
const {
  closeRemitirModal,
  initRemitirModal,
  openRemitirModal,
  resetRemitirModalState,
  setRemitirDestinos,
} = await import('../js/ui/remitirModal.js');
const {
  closeRemitidoDetailModal,
  initRemitidosView,
  loadRemitidos,
  openRemitidoDetailModal,
  pollOperacionesNotifications,
  renderRemitidosView,
  resetRemitidosViewState,
  setRemitidosData,
} = await import('../js/ui/remitidosView.js');
const {
  getOperacionesUnreadAlerts,
  resetNotificationCenterState,
} = await import('../js/ui/notificationCenter.js');
const {
  enablePushNotifications,
  getPushState,
  initPushNotifications,
  resetPushNotificationsState,
  unsubscribePushOnLogout,
} = await import('../js/ui/pushNotifications.js');

function resetEnv() {
  mockDoc = createMockDocument();
  Object.defineProperty(globalThis, 'document', { configurable: true, value: mockDoc });
  clearSession({ storage: memorySessionStorage });
  store.rows = [];
  store.lastDbId = 0;
  store.vistos = new Set();
  store.propios = new Set();
  store.pendingKeys = new Set();
  store.filtro = '';
  store.liveMonth = getLocalMonthKey();
  store.apiBaseUrl = DEFAULT_API_BASE;
  setCatalogs({
    analistas: [
      { id: 1, nombre: 'David Moro', nivel: '2' },
      { id: 2, nombre: 'Yunay Carreño', nivel: '2' },
      { id: 3, nombre: 'S/A', nivel: '1' },
    ],
    tiposFalla: [{ id: 1, descripcion: 'Avería de Red' }],
    equipos: [{ id: 1, descripcion: 'HUB-CARUPANO' }],
  });
  resetRemitidosViewState();
  resetRemitirModalState();
  resetPushNotificationsState();
  closeRemitirModal();
  closeRemitidoDetailModal();
}

after(() => {
  for (const [key, desc] of Object.entries(originalDescriptors)) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete globalThis[key];
  }
});

describe('NOC Remitir workflow & Remitidos view', () => {
  beforeEach(resetEnv);

  it('renders Remitir button ONLY on active reports (INICIO/ACTUALIZACION) and NOT on FINALIZACION, and triggers onOpenRemitir(corr)', async () => {
    const currentMonth = getLocalMonthKey();
    const remittedClicks = [];

    initLiveView({
      onOpenSheet: () => {},
      onOpenTicket: () => {},
      onGoToTickets: () => {},
      onOpenRemitir: (corr) => remittedClicks.push(corr),
    });

    applySyncedRows([
      {
        dbId: 101,
        id: 'EV-I-0000101',
        corr: '0000101',
        estado: 'INICIO',
        analista: 'David Moro',
        fecha: `${currentMonth}-10`,
        hora: '08:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Fibra cortada',
        timestamp: `${currentMonth}-10T08:00:00-04:00`,
      },
      {
        dbId: 102,
        id: 'EV-A-0000102',
        corr: '0000102',
        estado: 'ACTUALIZACION',
        analista: 'Yunay Carreño',
        fecha: `${currentMonth}-10`,
        hora: '09:00',
        tipoFalla: 'Afectación OLT',
        olt: 'OLT6-ZONA1',
        observacion: 'En revisión',
        timestamp: `${currentMonth}-10T09:00:00-04:00`,
      },
      {
        dbId: 103,
        id: 'EV-F-0000103',
        corr: '0000103',
        estado: 'FINALIZACION',
        analista: 'David Moro',
        fecha: `${currentMonth}-10`,
        hora: '07:00',
        fechaFinal: `${currentMonth}-10`,
        tipoFalla: 'Avería de Red',
        olt: 'HUB-BLUESKY',
        observacion: 'Resuelto',
        timestamp: `${currentMonth}-10T10:00:00-04:00`,
      },
    ]);
    setLiveMonth(currentMonth);
    renderLiveList();

    const listEl = mockDoc.getElementById('list');
    const remitirBtns = listEl.querySelectorAll('button').filter((b) => b.dataset.action === 'remitir');
    assert.equal(remitirBtns.length, 2);
    assert.deepEqual(
      remitirBtns.map((b) => b.dataset.corr),
      ['0000102', '0000101']
    );
    assert.equal(
      remitirBtns.some((b) => b.dataset.corr === '0000103'),
      false
    );

    await listEl.dispatchEvent({ type: 'click', target: remitirBtns[0] });
    assert.deepEqual(remittedClicks, ['0000102']);
  });

  it('submits #remitirModal to POST /api/derivaciones, finalizes event in store, closes modal, and calls onRemitted', async () => {
    const currentMonth = getLocalMonthKey();
    createSession(AUTH_ROLES.ANALISTA, {
      storage: memorySessionStorage,
      token: 'tok-ana',
      userId: 3,
      nombre: 'David Moro',
    });

    applySyncedRows([
      {
        dbId: 201,
        id: 'EV-I-0000201',
        corr: '0000201',
        estado: 'INICIO',
        analista: 'David Moro',
        fecha: `${currentMonth}-12`,
        hora: '10:30',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        tarjeta: '1',
        pon: '4',
        cajaNap: 'NAP-12',
        coordenadas: '10.99, -63.80',
        usuarios: 25,
        ticket: 'TK-900',
        observacion: 'Corte en troncal',
        timestamp: `${currentMonth}-12T10:30:00-04:00`,
      },
    ]);

    const fetchCalls = [];
    globalThis.fetch = async (url, opts = {}) => {
      fetchCalls.push({
        url: String(url),
        method: opts.method,
        headers: opts.headers,
        body: opts.body ? JSON.parse(opts.body) : null,
      });
      return {
        ok: true,
        status: 201,
        json: async () => ({
          ok: true,
          data: {
            id: 55,
            registroId: 202,
            correlativo: '0000201',
            idEvento: 'EV-F-0000201',
            tecnicoUsuarioId: 7,
            tecnicoNombre: 'Carlos Fibra',
            areaDerivada: 'Planta Externa',
            remitidoPor: 'David Moro',
            observacionDerivacion: 'Revisar empalme km 4',
            fechaDerivacion: `${currentMonth}-12 11:00:00`,
            estado: 'PENDIENTE',
          },
          registroFinalizado: {
            dbId: 202,
            id: 'EV-F-0000201',
            corr: '0000201',
            estado: 'FINALIZACION',
            analista: 'David Moro',
            fecha: `${currentMonth}-12`,
            hora: '10:30',
            fechaAccion: `${currentMonth}-12`,
            horaAccion: '11:00',
            fechaFinal: `${currentMonth}-12`,
            tipoFalla: 'Avería de Red',
            olt: 'HUB-CARUPANO',
            observacion: 'Corte en troncal',
            observacionActualizacion: 'Remitido a Planta Externa (Carlos Fibra): Revisar empalme km 4',
            timestamp: `${currentMonth}-12T11:00:00-04:00`,
          },
        }),
      };
    };

    const remittedPayloads = [];
    initRemitirModal({
      onRemitted: (res) => remittedPayloads.push(res),
      getSession: () => ({ role: 'analista', nombre: 'David Moro' }),
    });
    setRemitirDestinos([
      { id: 7, nombre: 'Carlos Fibra', area: 'Planta Externa' },
      { id: 8, nombre: 'Luis Energía', area: 'Energía' },
    ]);

    openRemitirModal('0000201');
    assert.equal(mockDoc.getElementById('remitirModal').classList.contains('show'), true);
    assert.match(mockDoc.getElementById('rmEventTitle').textContent, /EV-I-0000201/);
    assert.equal(mockDoc.getElementById('rmTecnico').options.length, 3);

    const optValues = mockDoc.getElementById('rmRemitidoPor').options.map((o) => o.value);
    assert.deepEqual(optValues, ['David Moro', 'Yunay Carreño', 'S/A']);
    assert.equal(optValues.includes('[object Object]'), false);

    mockDoc.getElementById('rmTecnico').value = '7';
    mockDoc.getElementById('rmRemitidoPor').value = 'David Moro';
    mockDoc.getElementById('rmObs').value = 'Revisar empalme km 4';

    await mockDoc.getElementById('btnConfirmRemitir').click();

    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, `${DEFAULT_API_BASE}/derivaciones`);
    assert.equal(fetchCalls[0].method, 'POST');
    assert.equal(fetchCalls[0].headers.Authorization, 'Bearer tok-ana');
    assert.deepEqual(fetchCalls[0].body, {
      registroId: 201,
      corr: '0000201',
      tecnicoUsuarioId: 7,
      remitidoPor: 'David Moro',
      observacionDerivacion: 'Revisar empalme km 4',
    });

    assert.equal(mockDoc.getElementById('remitirModal').classList.contains('show'), false);
    assert.equal(remittedPayloads.length, 1);
    assert.equal(remittedPayloads[0].data.id, 55);

    const consolidated = getConsolidated().find((r) => r.corr === '0000201');
    assert.equal(consolidated.estado, 'FINALIZACION');
    assert.equal(consolidated.id, 'EV-F-0000201');
  });

  it('renders Remitidos KPI counts, filters by estado/areaDerivada/search, opens detail modal, and escapes XSS', async () => {
    const openedTickets = [];
    applySyncedRows([
      {
        dbId: 301,
        id: 'EV-F-0000301',
        corr: '0000301',
        estado: 'FINALIZACION',
        fecha: '2026-12-10',
        hora: '08:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        timestamp: '2026-12-10T09:00:00-04:00',
      },
    ]);

    initRemitidosView({
      onOpenTicket: (corr) => openedTickets.push(corr),
    });

    const sampleItems = [
      {
        id: 1,
        registroId: 301,
        correlativo: '0000301',
        idEvento: 'EV-F-0000301',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        tarjeta: '2',
        pon: '8',
        cajaNap: 'NAP-99',
        coordenadas: '10.67, -63.25',
        remitidoPor: '<img src=x onerror=alert(1)>Analista',
        areaDerivada: '<script>alert(2)</script>Planta Externa',
        tecnicoNombre: 'Carlos Técnico',
        fechaDerivacion: '2026-12-10 09:00:00',
        estado: 'PENDIENTE',
        vistoAt: null,
        recibidoAt: null,
        observacionDerivacion: '<svg onload=alert(3)>Revisar fibra',
        registroAreaDerivada: '',
        observacionArea: '<b>En ruta</b>',
      },
      {
        id: 2,
        registroId: 302,
        correlativo: '0000302',
        idEvento: 'EV-F-0000302',
        tipoFalla: 'Falla eléctrica en el HUB',
        olt: 'HUB-BLUESKY',
        remitidoPor: 'Yunay Carreño',
        areaDerivada: 'Energía',
        tecnicoNombre: 'Luis Energía',
        fechaDerivacion: '2026-12-11 14:20:00',
        estado: 'EN_PROCESO',
        vistoAt: '2026-12-11 14:25:00',
        recibidoAt: null,
        observacionDerivacion: 'Verificar planta eléctrica',
        registroAreaDerivada: '2026-12-11 15:00:00',
        observacionArea: 'Transferencia en prueba',
      },
      {
        id: 3,
        registroId: 303,
        correlativo: '0000303',
        idEvento: 'EV-F-0000303',
        tipoFalla: 'Problemas en NAP',
        olt: 'OLT3-N4BDR-ZONA3',
        remitidoPor: 'David Moro',
        areaDerivada: 'Empalme',
        tecnicoNombre: 'Pedro Empalme',
        fechaDerivacion: '2026-12-12 16:00:00',
        estado: 'RESUELTO',
        vistoAt: '2026-12-12 16:04:00',
        recibidoAt: '2026-12-12 18:10:00',
        recibidoPorNombre: 'Pedro Empalme',
        observacionDerivacion: 'Atenuación alta en NAP-14',
        registroAreaDerivada: '2026-12-12 18:10:00',
        observacionArea: 'Fusión rehecha, potencia -17 dBm',
        comentarioAt: '2026-12-12 18:22:00',
        comentarioPorNombre: 'Pedro Empalme',
      },
    ];

    setRemitidosData(sampleItems);
    renderRemitidosView();

    const kpiHtml = mockDoc.getElementById('remitidosKpiGrid').innerHTML;
    assert.match(kpiHtml, /Total remitidos/);
    assert.match(kpiHtml, /Pendientes/);
    assert.match(kpiHtml, /Recibidos/);
    assert.match(kpiHtml, /Finalizados/);

    const countBadges = new Map(
      mockDoc
        .querySelectorAll('#remitidosChips [data-rem-count]')
        .map((el) => [el.dataset.remCount, el.textContent])
    );
    assert.equal(countBadges.get(''), '3');
    assert.equal(countBadges.get('PENDIENTE'), '1');
    assert.equal(countBadges.get('EN_PROCESO'), '1');
    assert.equal(countBadges.get('RESUELTO'), '1');

    const listEl = mockDoc.getElementById('remitidosList');
    assert.doesNotMatch(listEl.innerHTML, /<img\s+src=x/i);
    assert.doesNotMatch(listEl.innerHTML, /<script>/i);
    assert.doesNotMatch(listEl.innerHTML, /<svg\s+onload/i);
    assert.doesNotMatch(listEl.innerHTML, /<b>En ruta<\/b>/i);
    assert.match(listEl.innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;Analista/);
    assert.match(listEl.innerHTML, /&lt;script&gt;alert\(2\)&lt;\/script&gt;Planta Externa/);
    assert.match(listEl.innerHTML, /&lt;b&gt;En ruta&lt;\/b&gt;/);
    assert.match(listEl.innerHTML, /Fusión rehecha, potencia -17 dBm/);
    assert.match(listEl.innerHTML, /<span>Evento<\/span>/);
    assert.match(listEl.innerHTML, /<span>Comentarios de Operaciones<\/span>/);
    assert.match(listEl.innerHTML, /<span>Fecha de remisión<\/span>/);
    assert.match(listEl.innerHTML, /<span>Hora de visto<\/span>/);
    assert.match(listEl.innerHTML, /<span>Hora de recibido<\/span>/);
    assert.match(listEl.innerHTML, /<span>Estado<\/span>/);
    assert.match(listEl.innerHTML, /<span>Acción<\/span>/);
    assert.match(listEl.innerHTML, /Sin ver/);
    assert.match(listEl.innerHTML, /16:04/);
    assert.match(listEl.innerHTML, /18:10/);
    assert.match(listEl.innerHTML, /Por: Pedro Empalme/);
    assert.match(listEl.innerHTML, /18:22 · 12\/12 · Pedro Empalme/);

    // Filter by estado = EN_PROCESO
    const inProgressTab = mockDoc
      .querySelectorAll('#remitidosChips [data-rem-estado]')
      .find((b) => b.dataset.remEstado === 'EN_PROCESO');
    await inProgressTab.click();
    assert.match(listEl.innerHTML, /EV-F-0000302/);
    assert.doesNotMatch(listEl.innerHTML, /EV-F-0000301/);
    assert.doesNotMatch(listEl.innerHTML, /EV-F-0000303/);

    // Reset estado to Todos, filter by areaDerivada = Empalme
    const allTab = mockDoc
      .querySelectorAll('#remitidosChips [data-rem-estado]')
      .find((b) => b.dataset.remEstado === '');
    await allTab.click();
    mockDoc.getElementById('remitidosAreaFilter').value = 'Empalme';
    await mockDoc.getElementById('remitidosAreaFilter').dispatchEvent('change');
    assert.match(listEl.innerHTML, /EV-F-0000303/);
    assert.doesNotMatch(listEl.innerHTML, /EV-F-0000302/);

    // Reset area filter, filter by search query
    mockDoc.getElementById('remitidosAreaFilter').value = '';
    await mockDoc.getElementById('remitidosAreaFilter').dispatchEvent('change');
    mockDoc.getElementById('remitidosSearch').value = 'planta eléctrica';
    await mockDoc.getElementById('remitidosSearch').dispatchEvent('input');
    assert.match(listEl.innerHTML, /EV-F-0000302/);
    assert.doesNotMatch(listEl.innerHTML, /EV-F-0000303/);

    // Clear search and open detail modal for item 1
    mockDoc.getElementById('remitidosSearch').value = '';
    await mockDoc.getElementById('remitidosSearch').dispatchEvent('input');
    openRemitidoDetailModal(1);
    assert.equal(mockDoc.getElementById('remitidoDetailModal').classList.contains('show'), true);
    assert.match(mockDoc.getElementById('remDetailTitle').textContent, /EV-F-0000301/);
    assert.equal(mockDoc.getElementById('remDetailObsDerivacion').textContent, '<svg onload=alert(3)>Revisar fibra');
    assert.equal(mockDoc.getElementById('remDetailObsArea').textContent, '<b>En ruta</b>');
    assert.doesNotMatch(mockDoc.getElementById('remDetailNocMeta').innerHTML, /<img\s+src=x/i);
    assert.doesNotMatch(mockDoc.getElementById('remDetailTechMeta').innerHTML, /<script>/i);
    assert.match(mockDoc.getElementById('remDetailTechMeta').innerHTML, /Hora visto/);
    assert.match(mockDoc.getElementById('remDetailTechMeta').innerHTML, /Hora recibido/);
    assert.match(mockDoc.getElementById('remDetailTechMeta').innerHTML, /Recibido por/);
    assert.match(mockDoc.getElementById('remDetailTechMeta').innerHTML, /Hora comentario/);

    openRemitidoDetailModal(3);
    assert.match(mockDoc.getElementById('remDetailTechMeta').innerHTML, /Pedro Empalme/);
    assert.match(mockDoc.getElementById('remDetailTechMeta').innerHTML, /2026-12-12 18:22:00/);
    assert.match(mockDoc.getElementById('remDetailObsAreaMeta').textContent, /2026-12-12 18:22:00/);
    openRemitidoDetailModal(1);

    await mockDoc.getElementById('btnRemDetailTicket').click();
    assert.deepEqual(openedTickets, ['0000301']);
  });

  it('verifies index.html elements, SW scope postMessage, and unsubscribePushOnLogout()', async () => {
    const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
    assert.match(html, /data-go="remitidos"/);
    assert.match(html, /id="pRemitidos"/);
    assert.match(html, /id="remitidosKpiGrid"/);
    assert.match(html, /id="remitidosChips"/);
    assert.match(html, /id="remitidosAreaFilter"/);
    assert.match(html, /id="remitidosMonth"/);
    assert.match(html, /id="remitidosSearch"/);
    assert.match(html, /id="btnRemitidosRefresh"/);
    assert.match(html, /id="remitidosList"/);
    assert.match(html, /id="remitirModal"/);
    assert.match(html, /id="rmTecnico"/);
    assert.match(html, /id="rmRemitidoPor"/);
    assert.match(html, /id="rmObs"/);
    assert.match(html, /id="btnConfirmRemitir"/);
    assert.match(html, /id="remitidoDetailModal"/);
    assert.match(html, /id="remDetailObsAreaMeta"/);
    assert.match(html, /js\/main\.js\?v=75/);

    const swMessages = [];
    const fetchCalls = [];
    let unsubscribedBrowser = false;

    const fakeSub = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/noc-sub-1',
      getKey: () => new Uint8Array([1, 2, 3, 4]),
      unsubscribe: async () => {
        unsubscribedBrowser = true;
        return true;
      },
    };
    const fakeReg = {
      active: {
        postMessage: (msg) => swMessages.push(msg),
      },
      pushManager: {
        getSubscription: async () => fakeSub,
        subscribe: async () => fakeSub,
      },
    };

    class MockNotification {
      static permission = 'granted';
    }

    initPushNotifications({
      envOverrides: {
        Notification: MockNotification,
        navigator: {
          serviceWorker: {
            register: async () => fakeReg,
            ready: Promise.resolve(fakeReg),
            controller: fakeReg.active,
            addEventListener: () => {},
          },
        },
        fetchImpl: async (url, opts = {}) => {
          fetchCalls.push({
            url: String(url),
            method: opts.method,
            body: opts.body ? JSON.parse(opts.body) : null,
          });
          if (String(url).startsWith('api/push/public-key')) {
            return {
              ok: true,
              status: 200,
              json: async () => ({ ok: true, configured: true, publicKey: 'BA==' }),
            };
          }
          if (String(url).startsWith('api/push/subscribe')) {
            return {
              ok: true,
              status: 201,
              json: async () => ({ ok: true, subscribed: true, endpoint: fakeSub.endpoint }),
            };
          }
          if (String(url).startsWith('api/push/unsubscribe')) {
            return {
              ok: true,
              status: 200,
              json: async () => ({ ok: true, unsubscribed: true, deleted: true }),
            };
          }
          throw new Error(`Unexpected fetch: ${url}`);
        },
      },
    });

    await enablePushNotifications({ silent: true });
    assert.ok(
      swMessages.some((m) => m?.type === 'NOC_PUSH_SET_SCOPE' && m?.scope === 'noc')
    );

    const optValues = mockDoc.getElementById('rmRemitidoPor').options.map((o) => o.value);
    assert.ok(optValues.includes('David Moro') || !optValues.includes('[object Object]'));

    await unsubscribePushOnLogout();
    assert.equal(unsubscribedBrowser, true);
    assert.equal(getPushState().enabled, false);
    assert.equal(memoryLocalStorage.getItem(`${STORAGE_KEY}_push_enabled`), '0');
    assert.ok(
      fetchCalls.some(
        (c) =>
          c.url === 'api/push/unsubscribe' &&
          c.body?.endpoint === 'https://fcm.googleapis.com/fcm/send/noc-sub-1'
      )
    );

    // Even if nocMovil_push_enabled were enabled, locked DOM must never heal/re-subscribe unauthenticated
    memoryLocalStorage.setItem(`${STORAGE_KEY}_push_enabled`, '1');
    mockDoc.body.classList.add('auth-locked');
    const preHealSubCalls = fetchCalls.filter((c) => c.url === 'api/push/subscribe').length;
    await mockDoc.dispatchEvent?.({ type: 'visibilitychange' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const postHealSubCalls = fetchCalls.filter((c) => c.url === 'api/push/subscribe').length;
    assert.equal(postHealSubCalls, preHealSubCalls);
  });

  it('handles remitirModal validation, 409 EVENT_ALREADY_FINALIZED conflict, KPI click filtering, and offline unsubscribePushOnLogout', async () => {
    const currentMonth = getLocalMonthKey();
    applySyncedRows([
      {
        dbId: 401,
        id: 'EV-I-0000401',
        corr: '0000401',
        estado: 'INICIO',
        analista: 'David Moro',
        fecha: `${currentMonth}-14`,
        hora: '12:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Prueba',
        timestamp: `${currentMonth}-14T12:00:00-04:00`,
      },
    ]);

    let conflictCount = 0;
    let fetchCount = 0;
    globalThis.fetch = async () => {
      fetchCount += 1;
      return {
        ok: false,
        status: 409,
        json: async () => ({
          ok: false,
          code: 'EVENT_ALREADY_FINALIZED',
          error: 'El evento ya fue finalizado',
        }),
      };
    };

    initRemitirModal({
      onConflict: () => {
        conflictCount += 1;
      },
    });
    setRemitirDestinos([{ id: 7, nombre: 'Carlos Fibra', area: 'Planta Externa' }]);
    openRemitirModal('0000401');

    // Empty technician -> no fetch
    mockDoc.getElementById('rmTecnico').value = '';
    mockDoc.getElementById('rmObs').value = 'Instrucciones';
    await mockDoc.getElementById('btnConfirmRemitir').click();
    assert.equal(fetchCount, 0);
    assert.equal(mockDoc.getElementById('remitirModal').classList.contains('show'), true);

    // Empty observation -> no fetch
    const optValues = mockDoc.getElementById('rmRemitidoPor').options.map((o) => o.value);
    assert.deepEqual(optValues, ['David Moro', 'Yunay Carreño', 'S/A']);
    assert.equal(optValues.includes('[object Object]'), false);

    mockDoc.getElementById('rmTecnico').value = '7';
    mockDoc.getElementById('rmObs').value = '   ';
    await mockDoc.getElementById('btnConfirmRemitir').click();
    assert.equal(fetchCount, 0);

    // 409 conflict -> closes modal and triggers onConflict
    mockDoc.getElementById('rmObs').value = 'Revisar';
    await mockDoc.getElementById('btnConfirmRemitir').click();
    assert.equal(fetchCount, 1);
    assert.equal(conflictCount, 1);
    assert.equal(mockDoc.getElementById('remitirModal').classList.contains('show'), false);

    // Remitidos KPI click filters by RESUELTO
    initRemitidosView();
    setRemitidosData([
      {
        id: 10,
        idEvento: 'EV-F-0000501',
        tipoFalla: 'Avería',
        olt: 'HUB-A',
        areaDerivada: 'Empalme',
        estado: 'PENDIENTE',
        fechaDerivacion: '2026-12-14 10:00:00',
      },
      {
        id: 11,
        idEvento: 'EV-F-0000502',
        tipoFalla: 'Avería',
        olt: 'HUB-B',
        areaDerivada: 'Energía',
        estado: 'RESUELTO',
        fechaDerivacion: '2026-12-14 11:00:00',
      },
    ]);
    renderRemitidosView();
    const resolvedKpi = mockDoc
      .querySelectorAll('#remitidosKpiGrid [data-rem-kpi]')
      .find((b) => b.dataset.remKpi === 'RESUELTO');
    await resolvedKpi.click();
    assert.match(mockDoc.getElementById('remitidosList').innerHTML, /EV-F-0000502/);
    assert.doesNotMatch(mockDoc.getElementById('remitidosList').innerHTML, /EV-F-0000501/);

    // Offline unsubscribePushOnLogout never throws
    await assert.doesNotReject(
      unsubscribePushOnLogout({
        fetchImpl: async () => {
          throw new TypeError('Offline');
        },
      })
    );
  });

  it('preserves onOpenTicket after resetRemitidosViewState() and discards stale in-flight loadRemitidos / remitirModal responses', async () => {
    const currentMonth = getLocalMonthKey();
    const openedTickets = [];

    // 1. resetRemitidosViewState() must preserve onOpenTicket registered in initRemitidosView()
    initRemitidosView({
      onOpenTicket: (corr) => openedTickets.push(corr),
    });
    resetRemitidosViewState();

    applySyncedRows([
      {
        dbId: 601,
        id: 'EV-F-0000601',
        corr: '0000601',
        estado: 'FINALIZACION',
        fecha: `${currentMonth}-15`,
        hora: '09:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        timestamp: `${currentMonth}-15T09:00:00-04:00`,
      },
    ]);
    setRemitidosData([
      {
        id: 77,
        idEvento: 'EV-F-0000601',
        correlativo: '0000601',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        areaDerivada: 'Planta Externa',
        estado: 'PENDIENTE',
        fechaDerivacion: `${currentMonth}-15 09:30:00`,
      },
    ]);
    openRemitidoDetailModal(77);
    await mockDoc.getElementById('btnRemDetailTicket').click();
    assert.deepEqual(openedTickets, ['0000601']);
    closeRemitidoDetailModal();

    // 2. loadRemitidos() discards stale response when resetRemitidosViewState() or apiBaseUrl changes mid-flight
    let resolveLoad1;
    let resolveLoad2;
    let loadCallCount = 0;
    initRemitidosView({
      onOpenTicket: (corr) => openedTickets.push(corr),
      fetchDerivacionesImpl: async () => {
        loadCallCount += 1;
        if (loadCallCount === 1) {
          return new Promise((resolve) => {
            resolveLoad1 = resolve;
          });
        }
        return new Promise((resolve) => {
          resolveLoad2 = resolve;
        });
      },
    });

    const pLoad1 = loadRemitidos();
    resetRemitidosViewState();
    resolveLoad1({
      data: [{ id: 901, idEvento: 'EV-F-0000901', estado: 'PENDIENTE', fechaDerivacion: `${currentMonth}-15 10:00:00` }],
      stats: { total: 1, pendiente: 1, enProceso: 0, resuelto: 0 },
    });
    const ok1 = await pLoad1;
    assert.equal(ok1, false);
    assert.doesNotMatch(mockDoc.getElementById('remitidosList').innerHTML, /EV-F-0000901/);

    const pLoad2 = loadRemitidos();
    store.apiBaseUrl = 'https://other-api.example/api';
    resolveLoad2({
      data: [{ id: 902, idEvento: 'EV-F-0000902', estado: 'PENDIENTE', fechaDerivacion: `${currentMonth}-15 10:05:00` }],
      stats: { total: 1, pendiente: 1, enProceso: 0, resuelto: 0 },
    });
    const ok2 = await pLoad2;
    assert.equal(ok2, false);
    assert.doesNotMatch(mockDoc.getElementById('remitidosList').innerHTML, /EV-F-0000902/);
    store.apiBaseUrl = DEFAULT_API_BASE;

    // 3. remitirModal: refreshDestinosFromApi() deduplicates in-flight fetches & discards stale destinos on reset/apiBase change
    let destinosCalls = 0;
    let resolveDestinos;
    let resolveSubmit;
    let remittedCalls = 0;

    applySyncedRows([
      {
        dbId: 701,
        id: 'EV-I-0000701',
        corr: '0000701',
        estado: 'INICIO',
        analista: 'David Moro',
        fecha: `${currentMonth}-15`,
        hora: '11:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        timestamp: `${currentMonth}-15T11:00:00-04:00`,
      },
    ]);

    initRemitirModal({
      onRemitted: () => {
        remittedCalls += 1;
      },
      fetchDestinosImpl: async () => {
        destinosCalls += 1;
        return new Promise((resolve) => {
          resolveDestinos = resolve;
        });
      },
      createDerivacionImpl: async () =>
        new Promise((resolve) => {
          resolveSubmit = resolve;
        }),
    });

    openRemitirModal('0000701');
    openRemitirModal('0000701');
    assert.equal(destinosCalls, 1);

    resetRemitirModalState();
    resolveDestinos([{ id: 99, nombre: 'Stale Tech', area: 'Stale Area' }]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(
      mockDoc.getElementById('rmTecnico').options.some((o) => o.value === '99'),
      false
    );

    // 4. remitirModal: handleSubmitRemitir() discards stale response when apiBaseUrl changes or resetRemitirModalState() runs mid-flight
    setRemitirDestinos([{ id: 7, nombre: 'Carlos Fibra', area: 'Planta Externa' }]);
    openRemitirModal('0000701');
    const optValues = mockDoc.getElementById('rmRemitidoPor').options.map((o) => o.value);
    assert.deepEqual(optValues, ['David Moro', 'Yunay Carreño', 'S/A']);
    assert.equal(optValues.includes('[object Object]'), false);

    mockDoc.getElementById('rmTecnico').value = '7';
    mockDoc.getElementById('rmObs').value = 'Revisar';

    const submitPromise = mockDoc.getElementById('btnConfirmRemitir').click();
    assert.equal(mockDoc.getElementById('btnConfirmRemitir').disabled, true);
    store.apiBaseUrl = 'https://changed-api.example/api';
    resolveSubmit({
      ok: true,
      data: { id: 88 },
      registroFinalizado: {
        dbId: 702,
        id: 'EV-F-0000701',
        corr: '0000701',
        estado: 'FINALIZACION',
        fecha: `${currentMonth}-15`,
        hora: '11:00',
        fechaFinal: `${currentMonth}-15`,
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        timestamp: `${currentMonth}-15T11:10:00-04:00`,
      },
    });
    await submitPromise;

    assert.equal(remittedCalls, 0);
    assert.equal(getConsolidated().find((r) => r.corr === '0000701').estado, 'INICIO');
    assert.equal(mockDoc.getElementById('btnConfirmRemitir').disabled, false);
  });

  it('polls Operaciones -> NOC notifications, triggers alerts/sound/push, and opens Remitidos detail on click', async () => {
    resetNotificationCenterState();
    resetRemitidosViewState();

    let pollCount = 0;
    let soundCalls = 0;
    const pushAlerts = [];
    let navigatedToRemitidos = 0;

    const notifItem = {
      id: 42,
      tipo: 'operaciones_recibida',
      categoria: 'operaciones',
      destinoRol: 'noc',
      titulo: 'Operaciones recibió · EV-F-0000801',
      mensaje: 'Operador Uno marcó como recibida la orden (Avería · HUB-CARUPANO)',
      derivacionId: 801,
      correlativo: '0000801',
      createdAt: '2026-12-18 13:15:00',
    };

    const derivItem = {
      id: 801,
      registroId: 901,
      correlativo: '0000801',
      idEvento: 'EV-F-0000801',
      tipoFalla: 'Avería de Red',
      olt: 'HUB-CARUPANO',
      areaDerivada: 'Operaciones',
      tecnicoNombre: 'Operador Uno',
      remitidoPor: 'David Moro',
      fechaDerivacion: '2026-12-18 13:00:00',
      estado: 'EN_PROCESO',
      vistoAt: '2026-12-18 13:05:00',
      recibidoAt: '2026-12-18 13:15:00',
      recibidoPorNombre: 'Operador Uno',
      observacionDerivacion: 'Verificar troncal',
      observacionArea: 'En camino',
      comentarioAt: '2026-12-18 13:15:00',
      comentarioPorNombre: 'Operador Uno',
    };

    initRemitidosView({
      onNavigateToRemitidos: () => {
        navigatedToRemitidos += 1;
      },
      fetchDerivacionesImpl: async () => ({
        data: [derivItem],
        stats: { total: 1, pendiente: 0, enProceso: 1, resuelto: 0 },
      }),
      fetchNotificacionesImpl: async (_apiBase, params) => {
        pollCount += 1;
        if (pollCount === 1) {
          assert.equal(params.sinceId ?? '', '');
          return { ok: true, data: [], maxId: 40, total: 0 };
        }
        assert.equal(params.sinceId, 40);
        return { ok: true, data: [notifItem], maxId: 42, total: 1 };
      },
      playSoundImpl: async () => {
        soundCalls += 1;
      },
      notifyOperacionesPushImpl: async (alerts) => {
        pushAlerts.push(...alerts);
        return true;
      },
    });

    // First poll sets baseline (maxId = 40) without alerting
    await pollOperacionesNotifications();
    assert.equal(getOperacionesUnreadAlerts().length, 0);
    assert.equal(soundCalls, 0);

    // Second poll receives new notification id=42 -> alerts NOC
    await pollOperacionesNotifications();
    assert.equal(getOperacionesUnreadAlerts().length, 1);
    assert.equal(soundCalls, 1);
    assert.equal(pushAlerts.length, 1);
    assert.equal(mockDoc.getElementById('nocNotifBadge').textContent, '1');
    assert.match(mockDoc.getElementById('nocNotifList').innerHTML, /Operaciones recibió/);

    // Click notification -> dismisses alert, navigates to Remitidos, and opens detail modal
    const notifBtn = mockDoc
      .getElementById('nocNotifList')
      .querySelectorAll('[data-notif-operaciones]')[0];
    assert.ok(notifBtn);
    await mockDoc.getElementById('nocNotifList').dispatchEvent({ type: 'click', target: notifBtn });
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.equal(getOperacionesUnreadAlerts().length, 0);
    assert.equal(navigatedToRemitidos, 1);
    assert.equal(mockDoc.getElementById('remitidoDetailModal').classList.contains('show'), true);
    assert.match(mockDoc.getElementById('remDetailTitle').textContent, /EV-F-0000801/);
  });
});
