import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_API_BASE, STORAGE_KEY } from '../js/config.js';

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
    _set: set,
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
    disabled: false,
    parentNode: null,
    children: [],
    dataset: {},
    style: {},
    classList: createClassList(),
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
    get value() {
      return _value;
    },
    set value(v) {
      _value = String(v ?? '');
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
      if (_innerHTML === '') {
        el.children = [];
        return;
      }
      const parsed = [];
      const addNodes = (regex, dataKey) => {
        let match;
        while ((match = regex.exec(_innerHTML)) !== null) {
          const btn = createMockElement('button');
          btn.dataset[dataKey] = unescapeAttr(match[1]);
          btn.parentNode = el;
          parsed.push(btn);
        }
      };
      addNodes(/data-overview-go="([^"]*)"/g, 'overviewGo');
      addNodes(/data-overview-noc-order="([^"]*)"/g, 'overviewNocOrder');
      addNodes(/data-overview-ticket="([^"]*)"/g, 'overviewTicket');
      addNodes(/data-action="([^"]*)"/g, 'action');
      el.children = parsed;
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
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    async dispatchEvent(eventObj) {
      const evt = typeof eventObj === 'string' ? { type: eventObj } : eventObj;
      evt.target = evt.target || el;
      evt.stopPropagation = evt.stopPropagation || (() => {});
      for (const fn of listeners.get(evt.type) || []) {
        await fn(evt);
      }
    },
    click() {
      return el.dispatchEvent({ type: 'click', target: el });
    },
    matches(sel) {
      if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
      if (sel.startsWith('#')) return el.id === sel.slice(1);
      if (sel === '[data-action]') return el.dataset?.action !== undefined;
      if (sel === '[data-overview-go]') return el.dataset?.overviewGo !== undefined;
      if (sel === '[data-overview-noc-order]') return el.dataset?.overviewNocOrder !== undefined;
      if (sel === '[data-overview-ticket]') return el.dataset?.overviewTicket !== undefined;
      return el.tagName === sel.toUpperCase();
    },
    closest(sel) {
      let cur = el;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(sel) {
      const results = [];
      const walk = (node) => {
        for (const child of node.children || []) {
          if (child.matches(sel)) results.push(child);
          walk(child);
        }
      };
      walk(el);
      return results;
    },
    querySelector(sel) {
      return el.querySelectorAll(sel)[0] || null;
    },
  };

  return el;
}

function createMockDocument() {
  const elements = new Map();
  const root = createMockElement('div', '__root__');
  const body = createMockElement('body');

  function register(id, tag = 'div', parent = root) {
    const el = createMockElement(tag, id);
    elements.set(id, el);
    parent.appendChild(el);
    return el;
  }

  const pLive = register('pLive', 'section');
  register('overviewHealthBadge', 'span', pLive);
  register('overviewSyncInfo', 'div', pLive);
  register('btnOverviewRefresh', 'button', pLive);
  register('overviewKpiGrid', 'div', pLive);
  register('overviewSaeCard', 'div', pLive);
  register('overviewSaeSubtitle', 'p', pLive);
  register('overviewSaeMetrics', 'div', pLive);
  register('overviewSaeList', 'div', pLive);
  register('overviewAdminOltCard', 'div', pLive);
  register('overviewAdminOltSubtitle', 'p', pLive);
  register('overviewAdminOltMetrics', 'div', pLive);
  register('overviewAdminOltList', 'div', pLive);
  register('overviewSmartOltCard', 'div', pLive);
  register('overviewSmartOltSubtitle', 'p', pLive);
  register('overviewSmartOltMetrics', 'div', pLive);
  register('overviewSmartOltList', 'div', pLive);
  register('overviewReportsCard', 'div', pLive);
  register('overviewReportsSubtitle', 'p', pLive);
  register('overviewReportsMetrics', 'div', pLive);
  register('overviewReportsList', 'div', pLive);

  for (const [id, tag] of [
    ['btnNocRefresh', 'button'],
    ['nocBanner', 'div'],
    ['nocSyncInfo', 'div'],
    ['nocKpiGrid', 'div'],
    ['nocChips', 'div'],
    ['nocFranq', 'select'],
    ['nocTipo', 'select'],
    ['nocSearch', 'input'],
    ['nocSubtitle', 'p'],
    ['nocList', 'div'],
    ['nocNotifBadge', 'span'],
    ['nocNotifList', 'div'],
    ['btnNocNotifClear', 'button'],
    ['btnAdminOltRefresh', 'button'],
    ['adminOltBanner', 'div'],
    ['adminOltSyncInfo', 'div'],
    ['adminOltKpiGrid', 'div'],
    ['adminOltChips', 'div'],
    ['adminOltSearch', 'input'],
    ['adminOltHubSubtitle', 'p'],
    ['adminOltHubList', 'div'],
    ['adminOltSubtitle', 'p'],
    ['adminOltTable', 'div'],
    ['smartoltAgentBadge', 'span'],
    ['smartoltUpdatedAt', 'div'],
    ['smartoltBanner', 'div'],
    ['btnSmartoltRefresh', 'button'],
    ['smartoltKpis', 'div'],
    ['smartoltOltsSubtitle', 'p'],
    ['smartoltOltsList', 'div'],
    ['smartoltHubsSubtitle', 'p'],
    ['smartoltHubsList', 'div'],
    ['smartoltSectorialesSubtitle', 'p'],
    ['smartoltSectorialesList', 'div'],
    ['smartoltVipCard', 'details'],
    ['smartoltVipAlert', 'div'],
    ['smartoltVipSubtitle', 'p'],
    ['smartoltVipList', 'div'],
    ['smartoltSignalsCard', 'details'],
    ['smartoltSignalsAlert', 'div'],
    ['smartoltSignalsSubtitle', 'p'],
    ['smartoltSignalsList', 'div'],
    ['smartoltPartialLosCard', 'details'],
    ['smartoltPartialLosAlert', 'div'],
    ['smartoltPartialLosSubtitle', 'p'],
    ['smartoltPartialLosList', 'div'],
    ['smartoltFullLosCard', 'details'],
    ['smartoltFullLosAlert', 'div'],
    ['smartoltFullLosSubtitle', 'p'],
    ['smartoltFullLosList', 'div'],
    ['smartoltPowerCard', 'details'],
    ['smartoltPowerAlert', 'div'],
    ['smartoltPowerSubtitle', 'p'],
    ['smartoltPowerList', 'div'],
    ['smartoltOfflineCard', 'details'],
    ['smartoltOfflineAlert', 'div'],
    ['smartoltOfflineSubtitle', 'p'],
    ['smartoltOfflineList', 'div'],
    ['toast', 'div'],
  ]) {
    register(id, tag);
  }

  // Register static navigation buttons inside #pLive
  for (const target of ['noc', 'adminolt', 'smartolt', 'ticket']) {
    const goBtn = createMockElement('button');
    goBtn.dataset.overviewGo = target;
    pLive.appendChild(goBtn);
    elements.set(`__go_${target}`, goBtn);
  }

  return {
    body,
    title: 'Registro-NOC',
    visibilityState: 'visible',
    getElementById: (id) => elements.get(id) || null,
    createElement: (tag) => createMockElement(tag),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    querySelector: (sel) => root.querySelector(sel),
    addEventListener: () => {},
    elements,
  };
}

const originalDescriptors = {
  localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
  document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
  window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
  setInterval: Object.getOwnPropertyDescriptor(globalThis, 'setInterval'),
  clearInterval: Object.getOwnPropertyDescriptor(globalThis, 'clearInterval'),
};

const memoryStorage = createMemoryStorage({
  [`${STORAGE_KEY}_rows`]: '[]',
});
let mockDoc = createMockDocument();

Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: memoryStorage });
Object.defineProperty(globalThis, 'document', { configurable: true, value: mockDoc });
Object.defineProperty(globalThis, 'window', { configurable: true, value: { addEventListener: () => {} } });
Object.defineProperty(globalThis, 'setInterval', { configurable: true, value: () => 1 });
Object.defineProperty(globalThis, 'clearInterval', { configurable: true, value: () => {} });

const { applySyncedRows, setApiBaseUrl } = await import('../js/state/store.js');
const { getLocalMonthKey } = await import('../js/domain/records.js');
const {
  getNocSnapshot,
  initNocView,
  loadNocOrders,
  resetNocViewState,
} = await import('../js/ui/nocView.js');
const {
  getAdminOltSnapshot,
  initAdminOltView,
  loadAdminOltStatus,
  resetAdminOltViewState,
} = await import('../js/ui/adminOltView.js');
const {
  getSmartOltSnapshot,
  initSmartOltView,
  refreshSmartOltView,
  resetSmartOltViewState,
} = await import('../js/ui/smartOltView.js');
const {
  initOverviewView,
  renderOverviewView,
  resetOverviewViewState,
} = await import('../js/ui/overviewView.js');

after(() => {
  resetNocViewState();
  resetAdminOltViewState();
  resetSmartOltViewState();
  resetOverviewViewState();
  for (const [key, desc] of Object.entries(originalDescriptors)) {
    if (desc) {
      Object.defineProperty(globalThis, key, desc);
    } else {
      delete globalThis[key];
    }
  }
});

function resetEnv() {
  mockDoc = createMockDocument();
  Object.defineProperty(globalThis, 'document', { configurable: true, value: mockDoc });
  setApiBaseUrl('https://reset.example/api');
  setApiBaseUrl(DEFAULT_API_BASE);
  applySyncedRows([]);
  resetNocViewState();
  resetAdminOltViewState();
  resetSmartOltViewState();
  resetOverviewViewState();
}

describe('Vista general & Reportes layout reorganization', () => {
  it('verifies index.html places the 4 overview panels in #pLive and moves incident reports into #pTicket', () => {
    const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
    const pLiveStart = html.indexOf('<section class="page on" id="pLive">');
    const pNocStart = html.indexOf('<section class="page" id="pNoc">');
    const pTicketStart = html.indexOf('<section class="page" id="pTicket">');
    const pCierreStart = html.indexOf('<section class="page" id="pCierre">');

    assert.ok(pLiveStart !== -1 && pNocStart > pLiveStart);
    assert.ok(pTicketStart !== -1 && pCierreStart > pTicketStart);

    const pLiveHtml = html.slice(pLiveStart, pNocStart);
    const pTicketHtml = html.slice(pTicketStart, pCierreStart);

    assert.match(html, /id="topbarTitle">Vista general</);
    assert.match(pLiveHtml, /id="overviewHealthBadge"/);
    assert.match(pLiveHtml, /id="overviewSyncInfo"/);
    assert.match(pLiveHtml, /id="btnOverviewRefresh"/);
    assert.match(pLiveHtml, /id="overviewKpiGrid"/);
    assert.match(pLiveHtml, /id="overviewSaeCard"/);
    assert.match(pLiveHtml, /id="overviewAdminOltCard"/);
    assert.match(pLiveHtml, /id="overviewSmartOltCard"/);
    assert.match(pLiveHtml, /id="overviewReportsCard"/);
    assert.match(pLiveHtml, /Órdenes en SAE/);
    assert.match(pLiveHtml, /OLT's en AdminOLT/);
    assert.match(pLiveHtml, /Equipos en SmartOLT/);
    assert.match(pLiveHtml, /Reportes/);
    assert.doesNotMatch(pLiveHtml, /id="kpiGrid"|id="list"|id="liveMonth"/);

    assert.match(pTicketHtml, /<h1 class="hero-title">Reportes<\/h1>/);
    assert.match(pTicketHtml, /id="banner"/);
    assert.match(pTicketHtml, /id="liveMonth"/);
    assert.match(pTicketHtml, /id="sub"/);
    assert.match(pTicketHtml, /id="kpiGrid"/);
    assert.match(pTicketHtml, /id="chips"/);
    assert.match(pTicketHtml, /id="q"/);
    assert.match(pTicketHtml, /id="btnQuickExport"/);
    assert.match(pTicketHtml, /id="list"/);
    assert.doesNotMatch(pTicketHtml, /id="tTable"|id="tChips"|id="tPeriod"|id="mSearch"/);
  });

  it('verifies css/components.css and js/main.js wire overview styles, title, and lifecycle', () => {
    const css = fs.readFileSync(path.join(process.cwd(), 'css/components.css'), 'utf8');
    assert.match(css, /\.overview-grid\b/);
    assert.match(css, /\.overview-card\b/);
    assert.match(css, /\.overview-metrics\b/);
    assert.match(css, /\.overview-row\b/);
    assert.match(css, /\.overview-health-badge\b/);
    assert.match(css, /\.kpi-grid\.overview-kpi-grid\b/);

    const mainJs = fs.readFileSync(path.join(process.cwd(), 'js/main.js'), 'utf8');
    assert.match(mainJs, /live:\s*'Vista general'/);
    assert.match(mainJs, /initOverviewView/);
    assert.match(mainJs, /renderOverviewView/);
  });
});

describe('overviewView.js - rendering, reactivity, interactions, and XSS safety', () => {
  beforeEach(resetEnv);

  it('renders aggregated KPIs and prioritized summaries from SAE, AdminOLT, SmartOLT, and Reportes', async () => {
    const currentMonth = getLocalMonthKey();
    const todayDate = `${currentMonth}-10`;

    applySyncedRows([
      {
        dbId: 1,
        id: 'EV-I-0000001',
        estado: 'INICIO',
        fecha: todayDate,
        hora: '08:30',
        tipoFalla: 'Avería de Red <script>alert(1)</script>',
        olt: 'HUB-CARUPANO <img src=x onerror=alert(1)>',
        ticket: 'TK-100',
        observacion: 'Corte activo',
        timestamp: `${todayDate}T08:30:00-04:00`,
      },
      {
        dbId: 2,
        id: 'EV-F-0000002',
        estado: 'FINALIZACION',
        fecha: todayDate,
        hora: '06:00',
        tipoFalla: 'Mtto. de Red óptica',
        olt: 'OLT6-ZONA1',
        observacion: 'Cerrado',
        timestamp: `${todayDate}T07:00:00-04:00`,
      },
    ]);

    let updateCalls = 0;
    const onDataUpdated = () => {
      updateCalls += 1;
      renderOverviewView();
    };

    initNocView({
      fetchOrdersImpl: async () => ({
        ok: true,
        fetchedAt: '2026-12-13T15:00:00.000Z',
        data: [
          {
            idOrden: 'ORD-1',
            nroOrden: '10001',
            nroContrato: 'WM001',
            cliente: 'Cliente Con Tiempo',
            grupoTrabajo: 'Soporte nivel 1',
            tipoOrden: 'Avería',
            tiempoTranscurrido: '5 min',
          },
          {
            idOrden: 'ORD-2',
            nroOrden: '10002',
            nroContrato: 'WM002',
            cliente: 'Cliente Vencido <b>XSS</b>',
            grupoTrabajo: 'Soporte nivel 2',
            tipoOrden: 'Sin servicio',
            tiempoTranscurrido: '25 min',
          },
        ],
      }),
      onDataUpdated,
    });

    initAdminOltView({
      fetchStatusImpl: async () => ({
        ok: true,
        fetchedAt: '2026-12-13T15:01:00.000Z',
        olts: [
          { id: 1, key: 'olt:1', name: 'OLT-ONLINE-1', statusCode: 'online', statusLabel: 'Online', totalOnus: 120, uptimeShort: '10d' },
          { id: 2, key: 'olt:2', name: 'OLT-OFFLINE-2 <svg>', statusCode: 'offline', statusLabel: 'Offline', totalOnus: 45, uptimeShort: '—' },
        ],
        hubOnus: [
          { key: 'hub-1', displayName: 'HUB - Isleta', oltName: 'OLT-ONLINE-1', statusCode: 'offline', statusLabel: 'LOS' },
        ],
      }),
      onDataUpdated,
    });

    initSmartOltView({
      fetchStatusImpl: async () => ({
        ok: true,
        hasData: true,
        stale: false,
        collectedAt: '2026-12-13T15:02:00.000Z',
        agentHealth: { status: 'ok' },
        data: {
          olts: [
            { key: 'olt:202', name: 'OLT-HUAWEI-CARUPANO', statusCode: 'online', statusLabel: 'Online', totalOnus: 300 },
          ],
          hubs: [
            { key: 'hub-1', displayName: 'HUB-CARUPANO <script>', statusCode: 'los', statusLabel: 'LOS', lastStatusChangeAgo: '12m' },
          ],
          sectoriales: [
            { key: 'sec-1', displayName: 'NODO RIOMAR', statusCode: 'online', statusLabel: 'Online' },
          ],
          sections: {
            fullLos: [{ oltName: 'OLT-HUAWEI-CARUPANO', board: '0', port: '1' }],
            partialLos: [],
            vipAffected: [],
            powerFail: [],
            offline: [],
            signalVariations: [],
          },
        },
      }),
      onDataUpdated,
    });

    initOverviewView();

    await loadNocOrders({ manual: false });
    await loadAdminOltStatus({ manual: false });
    await refreshSmartOltView({ manual: false });

    assert.ok(updateCalls >= 3);
    assert.equal(getNocSnapshot().orders.length, 2);
    assert.equal(getAdminOltSnapshot().olts.length, 2);
    assert.equal(getSmartOltSnapshot().hasData, true);

    assert.equal(mockDoc.getElementById('overviewHealthBadge').textContent, 'Requiere atención');
    assert.match(mockDoc.getElementById('overviewHealthBadge').className, /is-danger/);

    const kpiHtml = mockDoc.getElementById('overviewKpiGrid').innerHTML;
    assert.match(kpiHtml, /Órdenes en SAE/);
    assert.match(kpiHtml, /1 vencidas/);
    assert.match(kpiHtml, /1\/2/);
    assert.match(kpiHtml, /2\/3/);
    assert.match(kpiHtml, /Reportes activos/);

    // SAE prioritizes vencida (ORD-2) first and escapes XSS
    const saeListHtml = mockDoc.getElementById('overviewSaeList').innerHTML;
    assert.ok(saeListHtml.indexOf('10002') < saeListHtml.indexOf('10001'));
    assert.doesNotMatch(saeListHtml, /<b>XSS<\/b>/);
    assert.match(saeListHtml, /&lt;b&gt;XSS&lt;\/b&gt;/);

    // AdminOLT shows offline OLT and offline HUB first and escapes XSS
    const adminListHtml = mockDoc.getElementById('overviewAdminOltList').innerHTML;
    assert.ok(adminListHtml.indexOf('OLT-OFFLINE-2') < adminListHtml.indexOf('OLT-ONLINE-1'));
    assert.match(adminListHtml, /HUB - Isleta/);
    assert.doesNotMatch(adminListHtml, /<svg>/);

    // SmartOLT shows alert chip for LOS Total + degraded HUB with escaped name
    const smartListHtml = mockDoc.getElementById('overviewSmartOltList').innerHTML;
    assert.match(smartListHtml, /LOS Total/);
    assert.match(smartListHtml, /HUB-CARUPANO &lt;script&gt;/);
    assert.doesNotMatch(smartListHtml, /<script>/);

    // Reportes shows ONLY open reports (EV-I-0000001) and excludes finalized (EV-F-0000002), escaping XSS
    const reportsListHtml = mockDoc.getElementById('overviewReportsList').innerHTML;
    assert.match(reportsListHtml, /EV-I-0000001/);
    assert.doesNotMatch(reportsListHtml, /EV-F-0000002/);
    assert.doesNotMatch(reportsListHtml, /<script>alert\(1\)<\/script>/);
    assert.doesNotMatch(reportsListHtml, /<img src=x/);

    // Reportes activos KPI uses green (is-ok) text for monthly summary even when active > 0
    assert.match(
      kpiHtml,
      /data-overview-go="ticket"[\s\S]*?Reportes activos[\s\S]*?overview-kpi-meta is-ok/
    );
    assert.doesNotMatch(
      kpiHtml,
      /data-overview-go="ticket"[\s\S]*?overview-kpi-meta is-warn/
    );
  });

  it('counts only LOS and LOS Parcial as SmartOLT alerts and hides closed reports in #overviewReportsList', async () => {
    const currentMonth = getLocalMonthKey();
    const todayDate = `${currentMonth}-10`;

    applySyncedRows([
      {
        dbId: 10,
        id: 'EV-F-0000010',
        estado: 'FINALIZACION',
        fecha: todayDate,
        hora: '07:00',
        tipoFalla: 'Avería de Red',
        olt: 'OLT6-ZONA1',
        observacion: 'Finalizado',
        timestamp: `${todayDate}T08:00:00-04:00`,
      },
    ]);

    initNocView({
      fetchOrdersImpl: async () => ({
        ok: true,
        fetchedAt: '2026-12-13T15:00:00.000Z',
        data: [],
      }),
    });
    initAdminOltView({
      fetchStatusImpl: async () => ({
        ok: true,
        fetchedAt: '2026-12-13T15:00:00.000Z',
        olts: [{ id: 1, key: 'olt:1', name: 'OLT-1', statusCode: 'online', statusLabel: 'Online', totalOnus: 50, uptimeShort: '5d' }],
        hubOnus: [],
      }),
    });
    initSmartOltView({
      fetchStatusImpl: async () => ({
        ok: true,
        hasData: true,
        stale: false,
        collectedAt: '2026-12-13T15:00:00.000Z',
        agentHealth: { status: 'ok' },
        data: {
          olts: [{ key: 'olt:202', name: 'OLT-SMART', statusCode: 'online', statusLabel: 'Online', totalOnus: 100 }],
          hubs: [{ key: 'hub-1', displayName: 'HUB-1', statusCode: 'online', statusLabel: 'Online' }],
          sectoriales: [],
          sections: {
            fullLos: [],
            partialLos: [],
            vipAffected: [{ name: 'VIP 1' }],
            powerFail: [{ oltName: 'OLT-SMART', board: '0', port: '2' }],
            offline: [{ oltName: 'OLT-SMART', board: '0', port: '3' }],
            signalVariations: [{ name: 'ONU 1' }],
          },
        },
      }),
    });

    await loadNocOrders({ manual: false });
    await loadAdminOltStatus({ manual: false });
    await refreshSmartOltView({ manual: false });

    initOverviewView();

    assert.equal(mockDoc.getElementById('overviewHealthBadge').textContent, 'Operación estable');
    assert.match(mockDoc.getElementById('overviewHealthBadge').className, /is-live/);

    const smartMetricsHtml = mockDoc.getElementById('overviewSmartOltMetrics').innerHTML;
    assert.match(smartMetricsHtml, /<div class="overview-metric-value">0<\/div>\s*<div class="overview-metric-label">Alertas<\/div>/);
    const smartListHtml = mockDoc.getElementById('overviewSmartOltList').innerHTML;
    assert.doesNotMatch(smartListHtml, /overview-alert-chip/);
    assert.doesNotMatch(smartListHtml, /VIP|Fallo energía|Offline|Señal/);

    const reportsListHtml = mockDoc.getElementById('overviewReportsList').innerHTML;
    assert.match(reportsListHtml, /Sin reportes abiertos actualmente/);
    assert.doesNotMatch(reportsListHtml, /EV-F-0000010/);

    // Now test LOS Parcial triggers alert chip and count
    initSmartOltView({
      fetchStatusImpl: async () => ({
        ok: true,
        hasData: true,
        stale: false,
        collectedAt: '2026-12-13T15:05:00.000Z',
        agentHealth: { status: 'ok' },
        data: {
          olts: [{ key: 'olt:202', name: 'OLT-SMART', statusCode: 'online', statusLabel: 'Online', totalOnus: 100 }],
          hubs: [{ key: 'hub-1', displayName: 'HUB-1', statusCode: 'online', statusLabel: 'Online' }],
          sectoriales: [],
          sections: {
            fullLos: [],
            partialLos: [{ oltName: 'OLT-SMART', board: '0', port: '4' }],
            vipAffected: [{ name: 'VIP 1' }],
            powerFail: [],
            offline: [],
            signalVariations: [],
          },
        },
      }),
    });
    await refreshSmartOltView({ manual: false });
    renderOverviewView();

    assert.match(mockDoc.getElementById('overviewSmartOltMetrics').innerHTML, /<div class="overview-metric-value">1<\/div>\s*<div class="overview-metric-label">Alertas<\/div>/);
    assert.match(mockDoc.getElementById('overviewSmartOltList').innerHTML, /LOS Parcial/);
    assert.doesNotMatch(mockDoc.getElementById('overviewSmartOltList').innerHTML, /VIP/);
  });

  it('shows Operación estable and positive SmartOLT banner when all systems are healthy', async () => {
    initNocView({
      fetchOrdersImpl: async () => ({
        ok: true,
        fetchedAt: '2026-12-13T15:00:00.000Z',
        data: [],
      }),
    });
    initAdminOltView({
      fetchStatusImpl: async () => ({
        ok: true,
        fetchedAt: '2026-12-13T15:00:00.000Z',
        olts: [{ id: 1, key: 'olt:1', name: 'OLT-1', statusCode: 'online', statusLabel: 'Online', totalOnus: 50, uptimeShort: '5d' }],
        hubOnus: [],
      }),
    });
    initSmartOltView({
      fetchStatusImpl: async () => ({
        ok: true,
        hasData: true,
        stale: false,
        collectedAt: '2026-12-13T15:00:00.000Z',
        agentHealth: { status: 'ok' },
        data: {
          olts: [{ key: 'olt:202', name: 'OLT-SMART', statusCode: 'online', statusLabel: 'Online', totalOnus: 100 }],
          hubs: [{ key: 'hub-1', displayName: 'HUB-1', statusCode: 'online', statusLabel: 'Online' }],
          sectoriales: [],
          sections: { fullLos: [], partialLos: [], vipAffected: [], powerFail: [], offline: [], signalVariations: [] },
        },
      }),
    });

    await loadNocOrders({ manual: false });
    await loadAdminOltStatus({ manual: false });
    await refreshSmartOltView({ manual: false });

    initOverviewView();

    assert.equal(mockDoc.getElementById('overviewHealthBadge').textContent, 'Operación estable');
    assert.match(mockDoc.getElementById('overviewHealthBadge').className, /is-live/);
    assert.match(mockDoc.getElementById('overviewSmartOltList').innerHTML, /Todos los equipos monitoreados están en línea/);
    assert.match(mockDoc.getElementById('overviewSaeList').innerHTML, /Sin órdenes pendientes en SAE/);
  });

  it('dispatches navigation, order detail, ticket detail, refresh all, and retry callbacks', async () => {
    const currentMonth = getLocalMonthKey();
    const todayDate = `${currentMonth}-11`;
    applySyncedRows([
      {
        dbId: 9,
        id: 'EV-I-0000009',
        estado: 'INICIO',
        fecha: todayDate,
        hora: '10:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Detalle',
        timestamp: `${todayDate}T10:00:00-04:00`,
      },
    ]);

    initNocView({
      fetchOrdersImpl: async () => ({
        ok: true,
        fetchedAt: '2026-12-13T15:00:00.000Z',
        data: [
          {
            idOrden: 'ORD-77',
            nroOrden: '7777',
            nroContrato: 'WM777',
            cliente: 'Prueba',
            grupoTrabajo: 'Soporte nivel 1',
            tipoOrden: 'Avería',
            tiempoTranscurrido: '10 min',
          },
        ],
      }),
    });
    initAdminOltView({
      fetchStatusImpl: async () => {
        throw new Error('AdminOLT timeout');
      },
    });
    initSmartOltView({
      fetchStatusImpl: async () => {
        throw new Error('SmartOLT offline');
      },
    });

    await loadNocOrders({ manual: false });
    await loadAdminOltStatus({ manual: false });
    await refreshSmartOltView({ manual: false });

    const calls = {
      nav: [],
      nocOrder: [],
      ticket: [],
      refreshAll: 0,
      retryNoc: 0,
      retryAdminOlt: 0,
      retrySmartOlt: 0,
    };

    initOverviewView({
      onNavigate: (p) => calls.nav.push(p),
      onOpenNocOrder: (id) => calls.nocOrder.push(id),
      onOpenTicket: (corr) => calls.ticket.push(corr),
      onRefreshAll: () => { calls.refreshAll += 1; },
      onRetryNoc: () => { calls.retryNoc += 1; },
      onRetryAdminOlt: () => { calls.retryAdminOlt += 1; },
      onRetrySmartOlt: () => { calls.retrySmartOlt += 1; },
    });

    await mockDoc.getElementById('btnOverviewRefresh').click();
    assert.equal(calls.refreshAll, 1);

    const kpiNoc = mockDoc.getElementById('overviewKpiGrid').children[0];
    await mockDoc.getElementById('pLive').dispatchEvent({ type: 'click', target: kpiNoc });
    assert.deepEqual(calls.nav, ['noc']);

    const saeRow = mockDoc.getElementById('overviewSaeList').querySelector('[data-overview-noc-order]');
    await mockDoc.getElementById('pLive').dispatchEvent({ type: 'click', target: saeRow });
    assert.deepEqual(calls.nocOrder, ['ORD-77']);

    const reportRow = mockDoc.getElementById('overviewReportsList').querySelector('[data-overview-ticket]');
    await mockDoc.getElementById('pLive').dispatchEvent({ type: 'click', target: reportRow });
    assert.deepEqual(calls.ticket, ['0000009']);

    const retryAdminBtn = mockDoc.getElementById('overviewAdminOltList').querySelector('[data-action]');
    await mockDoc.getElementById('pLive').dispatchEvent({ type: 'click', target: retryAdminBtn });
    assert.equal(calls.retryAdminOlt, 1);

    const retrySmartBtn = mockDoc.getElementById('overviewSmartOltList').querySelector('[data-action]');
    await mockDoc.getElementById('pLive').dispatchEvent({ type: 'click', target: retrySmartBtn });
    assert.equal(calls.retrySmartOlt, 1);
  });
});
