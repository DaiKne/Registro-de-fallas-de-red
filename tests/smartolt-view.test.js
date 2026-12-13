import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  APP_VERSION,
  AUTH_ROLES,
  DEFAULT_API_BASE,
  ROLE_ALLOWED_PAGES,
  SMARTOLT_POLL_INTERVAL_MS,
} from '../js/config.js';
import {
  MONITORED_SMARTOLT_HUBS,
  MONITORED_SMARTOLT_SECTORIALES,
  SMARTOLT_OLT_FALLBACK_NAMES,
} from '../js/domain/smartOlt.js';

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

function parseActionAttrNodes(html, regex, datasetKey, parent) {
  const nodes = [];
  let match;
  while ((match = regex.exec(html)) !== null) {
    const btn = createMockElement('button');
    btn.dataset[datasetKey] = unescapeAttr(match[1]);
    btn.parentNode = parent;
    nodes.push(btn);
  }
  return nodes;
}

function matchesSimpleSelector(el, sel) {
  if (!el || !sel) return false;
  if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
  if (sel.startsWith('#')) return el.id === sel.slice(1);
  if (sel === '[data-action]') return el.dataset?.action !== undefined;
  if (sel === '[data-notif-smartolt]') return el.dataset?.notifSmartolt !== undefined;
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
    placeholder: '',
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
      if (el.id === 'smartoltBanner') {
        el.children = parseActionAttrNodes(_innerHTML, /data-action="([^"]*)"/g, 'action', el);
      } else if (el.id === 'nocNotifList') {
        el.children = parseActionAttrNodes(
          _innerHTML,
          /data-notif-smartolt="([^"]*)"/g,
          'notifSmartolt',
          el
        );
      }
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

function createMockDocument() {
  const elements = new Map();
  const root = createMockElement('div', '__root__');
  const body = createMockElement('body');
  const documentElement = createMockElement('html');
  const docListeners = new Map();

  function register(id, tag = 'div') {
    const el = createMockElement(tag, id);
    elements.set(id, el);
    root.appendChild(el);
    return el;
  }

  const ids = [
    ['pSmartolt', 'section'],
    ['smartoltBanner', 'div'],
    ['smartoltAgentBadge', 'span'],
    ['smartoltUpdatedAt', 'div'],
    ['btnSmartoltRefresh', 'button'],
    ['smartoltKpis', 'div'],
    ['smartoltOltsSubtitle', 'p'],
    ['smartoltOltsList', 'div'],
    ['smartoltHubsSubtitle', 'p'],
    ['smartoltHubsList', 'div'],
    ['smartoltSectorialesSubtitle', 'p'],
    ['smartoltSectorialesList', 'div'],
    ['smartoltVipCard', 'details'],
    ['smartoltVipSubtitle', 'p'],
    ['smartoltVipAlert', 'div'],
    ['smartoltVipList', 'div'],
    ['smartoltSignalsCard', 'details'],
    ['smartoltSignalsSubtitle', 'p'],
    ['smartoltSignalsAlert', 'div'],
    ['smartoltSignalsList', 'div'],
    ['smartoltPartialLosCard', 'details'],
    ['smartoltPartialLosSubtitle', 'p'],
    ['smartoltPartialLosAlert', 'div'],
    ['smartoltPartialLosList', 'div'],
    ['smartoltFullLosCard', 'details'],
    ['smartoltFullLosSubtitle', 'p'],
    ['smartoltFullLosAlert', 'div'],
    ['smartoltFullLosList', 'div'],
    ['smartoltPowerCard', 'details'],
    ['smartoltPowerSubtitle', 'p'],
    ['smartoltPowerAlert', 'div'],
    ['smartoltPowerList', 'div'],
    ['smartoltOfflineCard', 'details'],
    ['smartoltOfflineSubtitle', 'p'],
    ['smartoltOfflineAlert', 'div'],
    ['smartoltOfflineList', 'div'],
    ['nocNotifBadge', 'span'],
    ['btnNocNotif', 'button'],
    ['btnNocNotifClear', 'button'],
    ['nocNotifPanel', 'div'],
    ['nocNotifList', 'div'],
    ['toast', 'div'],
  ];

  for (const [id, tag] of ids) {
    register(id, tag);
  }

  const refreshBtn = elements.get('btnSmartoltRefresh');
  refreshBtn.dataset.action = 'smartolt-refresh';

  return {
    title: 'Registro-NOC',
    body,
    documentElement,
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
  document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
  window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
  setInterval: Object.getOwnPropertyDescriptor(globalThis, 'setInterval'),
  clearInterval: Object.getOwnPropertyDescriptor(globalThis, 'clearInterval'),
};

const memoryStorage = createMemoryStorage();
let mockDoc = createMockDocument();
const intervalCalls = [];
const clearedIntervals = [];

Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: memoryStorage,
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
    addEventListener: () => {},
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

const { setApiBaseUrl } = await import('../js/state/store.js');
const { getSmartOltUnreadAlerts, resetNotificationCenterState } = await import(
  '../js/ui/notificationCenter.js'
);
const {
  initSmartOltView,
  refreshSmartOltView,
  renderSmartOltView,
  resetSmartOltViewState,
  startSmartOltPolling,
  stopSmartOltPolling,
} = await import('../js/ui/smartOltView.js');

after(() => {
  for (const [key, desc] of Object.entries(originalDescriptors)) {
    if (desc) {
      Object.defineProperty(globalThis, key, desc);
    } else {
      delete globalThis[key];
    }
  }
});

function makeFullSnapshot({
  hasData = true,
  stale = false,
  ageSeconds = 18,
  agentHealth = { status: 'ok', lastSuccessAt: '2026-12-13T15:00:00.000Z' },
  emptySections = false,
} = {}) {
  if (!hasData) {
    return {
      ok: true,
      hasData: false,
      stale: true,
      ageSeconds: null,
      agentHealth,
      data: null,
      collectedAt: null,
      receivedAt: null,
    };
  }

  const olts = Object.entries(SMARTOLT_OLT_FALLBACK_NAMES).map(([id, name], idx) => ({
    id: Number(id),
    key: `olt:${id}`,
    name,
    statusCode: idx === 1 ? 'offline' : 'online',
    statusLabel: idx === 1 ? 'Offline' : 'Online',
    totalOnus: 900 + idx * 100,
    uptime: idx === 1 ? 'Ping timeout (3/3)' : `99.9% · ${10 + idx} ms`,
  }));

  const hubs = MONITORED_SMARTOLT_HUBS.map((target, idx) => {
    const states = [
      { code: 'online', label: 'Online' },
      { code: 'power_fail', label: 'Power fail' },
      { code: 'los', label: 'LOS' },
      { code: 'offline', label: 'Offline' },
      { code: 'disabled', label: 'Disabled' },
    ];
    const st = idx === 0 ? states[0] : states[idx % states.length];
    return {
      key: target.key,
      kind: 'hub',
      displayName: target.displayName,
      sourceName: `WM-${idx + 1} - ${target.displayName}`,
      onuId: 1000 + idx,
      statusCode: st.code,
      statusLabel: st.label,
      oltName: olts[idx % olts.length].name,
      ponPort: `gpon-onu_0/${idx + 1}/1:1`,
      signalRx1490: st.code === 'online' ? '-16.20 dBm' : '—',
      signalRx1310: st.code === 'online' ? '-17.10 dBm' : '—',
      lastStatusChange: '2026-12-13 14:30:00',
      lastStatusChangeAgo: '30 minutos hace',
      isVip: idx === 0,
    };
  });

  const sectoriales = MONITORED_SMARTOLT_SECTORIALES.map((target, idx) => ({
    key: target.key,
    kind: 'sectorial',
    displayName: target.displayName,
    sourceName: `SEC-${idx + 1} - ${target.displayName}`,
    onuId: 2000 + idx,
    statusCode: idx === 3 ? 'power_fail' : 'online',
    statusLabel: idx === 3 ? 'Power fail' : 'Online',
    oltName: olts[idx].name,
    ponPort: `gpon-onu_0/2/${idx + 1}:4`,
    signalRx1490: idx === 3 ? '-' : '-18.40 dBm',
    signalRx1310: idx === 3 ? '-' : '-19.10 dBm',
    lastStatusChange: '2026-12-13 14:40:00',
    lastStatusChangeAgo: '20 minutos hace',
    isVip: false,
  }));

  const sections = emptySections
    ? {
        vipAffected: [],
        hiddenVipCount: 0,
        signalVariations: [],
        partialLos: [],
        fullLos: [],
        powerFail: [],
        offline: [],
      }
    : {
        vipAffected: [
          {
            key: 'onu:5002',
            onuId: 5002,
            name: 'WM0002 - VIP CLIENTE DEMO',
            statusCode: 'los',
            statusLabel: 'LOS',
            sinceLabel: '5 minutos hace',
            sinceTitle: '13-Dic-2026 14:55:00',
            oltId: 202,
            oltName: 'OLT-HUAWEI-CARUPANO(Wavered)',
            board: '0',
            port: '5',
          },
        ],
        hiddenVipCount: 2,
        signalVariations: [
          {
            key: 'onu:7001',
            onuId: 7001,
            name: 'WM0070 - ENLACE DEGRADADO',
            oltId: 202,
            oltName: 'OLT-HUAWEI-CARUPANO(Wavered)',
            board: '0',
            port: '2',
            detail: '-28.40 dBm (-6.2 dB)',
            sinceLabel: '12 minutos hace',
          },
        ],
        partialLos: [
          {
            key: '202:0:1',
            section: 'partial_los',
            oltId: 202,
            oltName: 'OLT-HUAWEI-CARUPANO(Wavered)',
            board: '0',
            port: '1',
            zoneName: 'Zona Centro Carúpano',
            totalOnus: 40,
            affectedOnus: 8,
            affectedPercent: 20,
            sinceLabel: '15m',
            sinceTitle: '13-Dic-2026 14:45:00',
            vips: [],
          },
        ],
        fullLos: [
          {
            key: '207:1:2',
            section: 'los',
            oltId: 207,
            oltName: 'OLT-HUAWEI-MARIÑO-BLUESKY(Wave)',
            board: '1',
            port: '2',
            zoneName: 'Sector Bluesky Norte',
            totalOnus: 32,
            affectedOnus: 32,
            affectedPercent: 100,
            sinceLabel: '9m',
            sinceTitle: '13-Dic-2026 14:51:00',
            vips: [],
          },
        ],
        powerFail: [
          {
            key: '208:1:0',
            section: 'power',
            oltId: 208,
            oltName: 'OLT-HUAWEI-ANTOLIN-VISTA-HERMOSA(Wave)',
            board: '1',
            port: '0',
            zoneName: 'Zona Vista Hermosa',
            totalOnus: 30,
            affectedOnus: 10,
            affectedPercent: 33.3,
            sinceLabel: '10m',
            sinceTitle: '13-Dic-2026 14:50:00',
            vips: ['WM0001 - VIP POWER'],
          },
        ],
        offline: [
          {
            key: '233:0:4',
            section: 'offline',
            oltId: 233,
            oltName: 'OLT-HUAWEI-MGTA-ARISMENDI(Wave)',
            board: '0',
            port: '4',
            zoneName: 'La Asunción',
            totalOnus: 24,
            affectedOnus: 6,
            affectedPercent: 25,
            sinceLabel: '22m',
            sinceTitle: '13-Dic-2026 14:38:00',
            vips: [],
          },
        ],
      };

  return {
    ok: true,
    hasData: true,
    stale,
    ageSeconds,
    agentHealth,
    data: {
      kpis: {
        totalOlts: olts.length,
        oltsOnline: olts.filter((o) => o.statusCode === 'online').length,
        oltsOffline: olts.filter((o) => o.statusCode === 'offline').length,
        hubsOnline: hubs.filter((h) => h.statusCode === 'online').length,
        hubsOffline: hubs.filter((h) => h.statusCode !== 'online').length,
        sectorialesOnline: sectoriales.filter((s) => s.statusCode === 'online').length,
        sectorialesOffline: sectoriales.filter((s) => s.statusCode !== 'online').length,
        totalAlerts: 6,
      },
      onuStats: {
        online: 7470,
        offline: 159,
        powerFail: 251,
        los: 36,
        totalOffline: 446,
        totalAuth: 10508,
        disabled: 2594,
        waitingAuth: 168,
        signalCritical: 408,
        signalWarning: 1339,
        totalSignalLow: 1747,
      },
      olts,
      hubs,
      sectoriales,
      sections,
    },
    collectedAt: '2026-12-13T14:59:42.000Z',
    receivedAt: '2026-12-13T15:00:00.000Z',
  };
}

function resetTestEnv() {
  mockDoc = createMockDocument();
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: mockDoc,
  });
  setApiBaseUrl(DEFAULT_API_BASE);
  intervalCalls.length = 0;
  clearedIntervals.length = 0;
  stopSmartOltPolling();
  resetSmartOltViewState();
  resetNotificationCenterState();
}

describe('smartOltView - states, 9 sections, filters, polling, and XSS', () => {
  beforeEach(resetTestEnv);

  it('renders waiting state when hasData is false with clean empty messages for all 9 sections', async () => {
    initSmartOltView({
      fetchStatusImpl: async () => makeFullSnapshot({ hasData: false }),
    });

    const ok = await refreshSmartOltView();
    assert.equal(ok, true);

    const badge = mockDoc.getElementById('smartoltAgentBadge');
    assert.equal(badge.textContent, 'Esperando agente local');
    assert.equal(badge.classList.contains('is-neutral'), true);

    assert.match(mockDoc.getElementById('smartoltVipList').innerHTML, /Sin VIP afectados adicionales/);
    assert.match(mockDoc.getElementById('smartoltSignalsList').innerHTML, /Las señales ópticas son estables\./);
    assert.match(mockDoc.getElementById('smartoltPartialLosList').innerHTML, /Sin alertas activas\./);
    assert.match(mockDoc.getElementById('smartoltFullLosList').innerHTML, /Sin alertas activas\./);
    assert.match(mockDoc.getElementById('smartoltPowerList').innerHTML, /Sin alertas activas\./);
    assert.match(mockDoc.getElementById('smartoltOfflineList').innerHTML, /Sin alertas activas\./);
  });

  it('renders En vivo badge, 4 KPI cards, 9 OLTs (3 cols), 11 HUBs, 4 Sectoriales (uptime only), and all 6 incident sections', async () => {
    initSmartOltView({
      fetchStatusImpl: async () => makeFullSnapshot(),
    });

    await refreshSmartOltView();

    const badge = mockDoc.getElementById('smartoltAgentBadge');
    assert.equal(badge.textContent, 'En vivo');
    assert.equal(badge.classList.contains('is-live'), true);
    assert.notEqual(mockDoc.getElementById('smartoltUpdatedAt').textContent, '');

    const kpiHtml = mockDoc.getElementById('smartoltKpis').innerHTML;
    assert.match(kpiHtml, /Equipos/);
    assert.match(kpiHtml, /14\/24/);
    assert.match(kpiHtml, /OLTs Online/);
    assert.match(kpiHtml, /8\/9/);
    assert.match(kpiHtml, /HUBs/);
    assert.match(kpiHtml, /3\/11/);
    assert.match(kpiHtml, /Sectoriales/);
    assert.match(kpiHtml, /3\/4/);
    assert.doesNotMatch(kpiHtml, /En línea|Desconectadas|Deshabilitadas|Sin autorizar|Señales bajas/);

    // 1. 9 OLTs (without Detalle de ping column)
    const oltsHtml = mockDoc.getElementById('smartoltOltsList').innerHTML;
    for (const name of Object.values(SMARTOLT_OLT_FALLBACK_NAMES)) {
      assert.ok(oltsHtml.includes(name), `Missing OLT ${name}`);
    }
    assert.doesNotMatch(oltsHtml, /Detalle de ping/);
    assert.doesNotMatch(oltsHtml, /99\.9% · 10 ms/);
    assert.doesNotMatch(oltsHtml, /Ping timeout \(3\/3\)/);

    // 2. 11 HUBs (uptime only, without OLT/PON, Rx signals, or Último cambio)
    const hubsHtml = mockDoc.getElementById('smartoltHubsList').innerHTML;
    for (const target of MONITORED_SMARTOLT_HUBS) {
      assert.ok(hubsHtml.includes(target.displayName), `Missing HUB ${target.displayName}`);
    }
    assert.match(hubsHtml, /Tiempo activo: <b>30 minutos<\/b>/);
    assert.match(hubsHtml, /Tiempo de desconexión: <b>30 minutos<\/b>/);
    assert.doesNotMatch(hubsHtml, /Tiempo activo: <b>—<\/b>/);
    assert.doesNotMatch(hubsHtml, /OLT\/PON:|Rx 1490|Rx 1310|Último cambio:|-16\.20 dBm/);
    assert.match(hubsHtml, /Power fail/);
    assert.match(hubsHtml, /LOS/);
    assert.match(hubsHtml, /Disabled/);

    // 3. 4 Sectoriales (uptime when online, disconnection time when non-online, without OLT/PON, Rx signals, or Último cambio)
    const secHtml = mockDoc.getElementById('smartoltSectorialesList').innerHTML;
    for (const target of MONITORED_SMARTOLT_SECTORIALES) {
      assert.ok(secHtml.includes(target.displayName), `Missing Sectorial ${target.displayName}`);
    }
    assert.match(secHtml, /Tiempo activo: <b>20 minutos<\/b>/);
    assert.match(secHtml, /Tiempo de desconexión: <b>20 minutos<\/b>/);
    assert.doesNotMatch(secHtml, /Tiempo activo: <b>—<\/b>/);
    assert.doesNotMatch(secHtml, /OLT\/PON:|Rx 1490|Rx 1310|Último cambio:|-18\.40 dBm/);
    assert.match(secHtml, /Power fail/);

    // 4. VIP afectados + hiddenVipCount hint
    const vipHtml = mockDoc.getElementById('smartoltVipList').innerHTML;
    assert.match(vipHtml, /WM0002 - VIP CLIENTE DEMO/);
    assert.match(vipHtml, /2 VIP/);

    // 5. Variaciones de señal
    const sigHtml = mockDoc.getElementById('smartoltSignalsList').innerHTML;
    assert.match(sigHtml, /WM0070 - ENLACE DEGRADADO/);
    assert.match(sigHtml, /-28\.40 dBm/);

    // 6. LOS Parcial
    const partialHtml = mockDoc.getElementById('smartoltPartialLosList').innerHTML;
    assert.match(partialHtml, /Zona Centro Carúpano/);
    assert.match(partialHtml, /8\/40/);

    // 7. LOS Total
    const fullLosHtml = mockDoc.getElementById('smartoltFullLosList').innerHTML;
    assert.match(fullLosHtml, /Sector Bluesky Norte/);
    assert.match(fullLosHtml, /32\/32/);

    // 8. Fallo de energía
    const powerHtml = mockDoc.getElementById('smartoltPowerList').innerHTML;
    assert.match(powerHtml, /Zona Vista Hermosa/);
    assert.match(powerHtml, /10\/30/);

    // 9. Offline
    const offlineHtml = mockDoc.getElementById('smartoltOfflineList').innerHTML;
    assert.match(offlineHtml, /La Asunción/);
    assert.match(offlineHtml, /6\/24/);

    // Collapsible header alerts show ring dot + title + Desde label when affected
    assert.equal(mockDoc.getElementById('smartoltPowerCard').classList.contains('has-alert'), true);
    assert.equal(mockDoc.getElementById('smartoltPowerCard').classList.contains('is-warn'), true);
    const powerAlert = mockDoc.getElementById('smartoltPowerAlert');
    assert.equal(powerAlert.classList.contains('is-active'), true);
    assert.match(powerAlert.innerHTML, /smartolt-ring-dot/);
    assert.match(powerAlert.innerHTML, /Fallo de energía/);
    assert.match(powerAlert.innerHTML, /Desde: 10m/);

    assert.equal(mockDoc.getElementById('smartoltFullLosCard').classList.contains('has-alert'), true);
    assert.equal(mockDoc.getElementById('smartoltFullLosCard').classList.contains('is-danger'), true);
    assert.match(mockDoc.getElementById('smartoltFullLosAlert').innerHTML, /LOS Total/);
    assert.match(mockDoc.getElementById('smartoltFullLosAlert').innerHTML, /Desde: 9m/);

    // Cleared sections remove alert headers
    initSmartOltView({
      fetchStatusImpl: async () => makeFullSnapshot({ emptySections: true }),
    });
    await refreshSmartOltView();
    assert.equal(mockDoc.getElementById('smartoltPowerCard').classList.contains('has-alert'), false);
    assert.equal(mockDoc.getElementById('smartoltPowerAlert').innerHTML, '');
  });

  it('notifies sound, push, toast, and topbar notification center ONLY for OLT, HUB, Sectorial, and active LOS Total/Parcial changes', async () => {
    let currentSnap = makeFullSnapshot({ emptySections: true });
    const sounds = [];
    const pushes = [];
    const navigated = [];

    initSmartOltView({
      fetchStatusImpl: async () => currentSnap,
      onNavigateToSmartOlt: () => navigated.push('smartolt'),
      playSoundImpl: async () => {
        sounds.push(1);
        return true;
      },
      notifyChangesPushImpl: async (changes) => {
        pushes.push(changes);
        return true;
      },
    });

    // Baseline should be silent
    await refreshSmartOltView();
    assert.equal(sounds.length, 0);
    assert.equal(pushes.length, 0);
    assert.equal(getSmartOltUnreadAlerts().length, 0);

    // Non-notifiable changes (powerFail, offline, signalVariations, vipAffected) must stay silent
    const onlyNonNotifiable = makeFullSnapshot();
    currentSnap = {
      ...currentSnap,
      data: {
        ...currentSnap.data,
        sections: {
          ...onlyNonNotifiable.data.sections,
          partialLos: [],
          fullLos: [],
        },
      },
    };
    await refreshSmartOltView();
    assert.equal(sounds.length, 0);
    assert.equal(pushes.length, 0);
    assert.equal(getSmartOltUnreadAlerts().length, 0);

    // Notifiable changes: OLT offline->online, HUB power_fail->offline, Sectorial online->los, + active partialLos & fullLos
    const degraded = makeFullSnapshot({ emptySections: true });
    degraded.data.olts[1].statusCode = 'online';
    degraded.data.olts[1].statusLabel = 'Online';
    degraded.data.hubs[1].statusCode = 'offline';
    degraded.data.hubs[1].statusLabel = 'Offline';
    degraded.data.sectoriales[0].statusCode = 'los';
    degraded.data.sectoriales[0].statusLabel = 'LOS';
    degraded.data.sections.partialLos = onlyNonNotifiable.data.sections.partialLos;
    degraded.data.sections.fullLos = onlyNonNotifiable.data.sections.fullLos;
    currentSnap = degraded;

    await refreshSmartOltView();
    assert.equal(sounds.length, 1);
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0].length, 5);
    assert.equal(getSmartOltUnreadAlerts().length, 5);
    assert.equal(mockDoc.getElementById('nocNotifBadge').textContent, '5');

    // Click a SmartOLT notification bell item -> dismisses it and navigates
    const notifBtn = mockDoc.getElementById('nocNotifList').querySelector('[data-notif-smartolt]');
    assert.ok(notifBtn);
    await mockDoc.getElementById('nocNotifList').dispatchEvent({ type: 'click', target: notifBtn });
    assert.equal(getSmartOltUnreadAlerts().length, 4);
    assert.deepEqual(navigated, ['smartolt']);
  });

  it('renders warning badge when stale is true and danger badge + banner when circuit_open', async () => {
    let scenario = 'stale';
    initSmartOltView({
      fetchStatusImpl: async () => {
        if (scenario === 'stale') {
          return makeFullSnapshot({ stale: true, ageSeconds: 300 });
        }
        return makeFullSnapshot({
          stale: true,
          ageSeconds: 420,
          agentHealth: {
            status: 'circuit_open',
            reason: 'HTTP_404_IPS_GUARD',
            cooldownUntil: '2026-12-13T15:30:00.000Z',
          },
        });
      },
    });

    await refreshSmartOltView();
    const badge = mockDoc.getElementById('smartoltAgentBadge');
    assert.equal(badge.textContent, 'Desactualizado (hace 5 min)');
    assert.equal(badge.classList.contains('is-warn'), true);

    scenario = 'circuit_open';
    await refreshSmartOltView();
    assert.equal(badge.textContent, 'Protección IPS activa');
    assert.equal(badge.classList.contains('is-danger'), true);
    const banner = mockDoc.getElementById('smartoltBanner');
    assert.equal(banner.classList.contains('show'), true);
    assert.match(banner.innerHTML, /Protección IPS/);
  });

  it('handles refresh button click and preserves last snapshot on transient fetch error', async () => {
    let shouldFail = false;
    let calls = 0;
    initSmartOltView({
      fetchStatusImpl: async () => {
        calls += 1;
        if (shouldFail) throw new Error('HTTP 502');
        return makeFullSnapshot();
      },
    });

    await mockDoc.getElementById('btnSmartoltRefresh').click();
    assert.equal(calls, 1);
    assert.match(mockDoc.getElementById('smartoltOltsList').innerHTML, /OLT-HUAWEI-CARUPANO/);

    shouldFail = true;
    const ok = await refreshSmartOltView({ manual: true });
    assert.equal(ok, false);
    assert.match(mockDoc.getElementById('smartoltOltsList').innerHTML, /OLT-HUAWEI-CARUPANO/);
    const banner = mockDoc.getElementById('smartoltBanner');
    assert.equal(banner.classList.contains('show'), true);
    assert.match(banner.innerHTML, /data-action="smartolt-refresh"/);
  });

  it('escapes all XSS payloads across OLTs, HUBs, Sectoriales, VIPs, Signals, and PON outage sections', async () => {
    const xss = '<script>alert(1)</script><img src=x onerror=alert(2)>';
    const snap = makeFullSnapshot();
    snap.agentHealth = { status: 'circuit_open', reason: xss };
    snap.data.olts = [
      { id: 202, key: 'olt:202', name: xss, statusCode: 'offline', statusLabel: '<b>Offline</b>', totalOnus: 1, uptime: '<svg onload=alert(3)>' },
    ];
    snap.data.hubs = [
      {
        key: 'hub-1',
        kind: 'hub',
        displayName: xss,
        sourceName: xss,
        onuId: 1,
        statusCode: 'los',
        statusLabel: '<i>LOS</i>',
        oltName: xss,
        ponPort: '<img src=x onerror=alert(4)>',
        signalRx1490: '<script>1</script>',
        signalRx1310: '<script>2</script>',
        lastStatusChange: xss,
        lastStatusChangeAgo: '',
        isVip: false,
      },
    ];
    snap.data.sectoriales = [
      {
        key: 'sec-1',
        kind: 'sectorial',
        displayName: xss,
        sourceName: xss,
        onuId: 2,
        statusCode: 'power_fail',
        statusLabel: '<b>Power</b>',
        oltName: xss,
        ponPort: xss,
        signalRx1490: xss,
        signalRx1310: xss,
        lastStatusChange: xss,
        lastStatusChangeAgo: '',
        isVip: false,
      },
    ];
    snap.data.sections.vipAffected = [
      { key: 'onu:9', onuId: 9, name: xss, statusCode: 'los', statusLabel: xss, sinceLabel: xss, sinceTitle: '', oltId: 202, oltName: xss, board: '0', port: '1' },
    ];
    snap.data.sections.signalVariations = [
      { key: 'onu:8', onuId: 8, name: xss, oltId: 202, oltName: xss, board: '0', port: '1', detail: xss, sinceLabel: xss },
    ];
    snap.data.sections.partialLos = [
      { key: '202:0:1', section: 'partial_los', oltId: 202, oltName: xss, board: '0', port: '1', zoneName: xss, totalOnus: 10, affectedOnus: 2, affectedPercent: 20, sinceLabel: xss, sinceTitle: '', vips: [xss] },
    ];
    snap.data.sections.fullLos = [
      { key: '202:0:2', section: 'los', oltId: 202, oltName: xss, board: '0', port: '2', zoneName: xss, totalOnus: 10, affectedOnus: 10, affectedPercent: 100, sinceLabel: xss, sinceTitle: '', vips: [] },
    ];
    snap.data.sections.powerFail = [
      { key: '202:0:3', section: 'power', oltId: 202, oltName: xss, board: '0', port: '3', zoneName: xss, totalOnus: 10, affectedOnus: 5, affectedPercent: 50, sinceLabel: xss, sinceTitle: '', vips: [] },
    ];
    snap.data.sections.offline = [
      { key: '202:0:4', section: 'offline', oltId: 202, oltName: xss, board: '0', port: '4', zoneName: xss, totalOnus: 10, affectedOnus: 3, affectedPercent: 30, sinceLabel: xss, sinceTitle: '', vips: [] },
    ];

    initSmartOltView({
      fetchStatusImpl: async () => snap,
    });

    await refreshSmartOltView();

    const containers = [
      'smartoltBanner',
      'smartoltOltsList',
      'smartoltHubsList',
      'smartoltSectorialesList',
      'smartoltVipList',
      'smartoltSignalsList',
      'smartoltPartialLosList',
      'smartoltFullLosList',
      'smartoltPowerList',
      'smartoltOfflineList',
    ];
    for (const id of containers) {
      const html = mockDoc.getElementById(id).innerHTML;
      assert.doesNotMatch(html, /<script>/i, `Unescaped script in ${id}`);
      assert.doesNotMatch(html, /<img /i, `Unescaped img in ${id}`);
      assert.doesNotMatch(html, /<svg onload=/i, `Unescaped svg in ${id}`);
      assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/, `Expected escaped script in ${id}`);
    }
  });

  it('starts background polling at SMARTOLT_POLL_INTERVAL_MS and cleans up on stop', () => {
    assert.equal(SMARTOLT_POLL_INTERVAL_MS, 60000);
    initSmartOltView({
      fetchStatusImpl: async () => makeFullSnapshot({ hasData: false }),
      pollIntervalMs: SMARTOLT_POLL_INTERVAL_MS,
    });

    startSmartOltPolling();
    assert.deepEqual(
      intervalCalls.map((c) => c.ms),
      [SMARTOLT_POLL_INTERVAL_MS]
    );

    stopSmartOltPolling();
    assert.deepEqual(clearedIntervals, [1]);
  });

  it('verifies config, version.js, index.html, css/components.css, and main.js SmartOLT integration', () => {
    assert.equal(APP_VERSION, '67');
    assert.equal(ROLE_ALLOWED_PAGES[AUTH_ROLES.ANALISTA].includes('smartolt'), true);
    assert.equal(ROLE_ALLOWED_PAGES[AUTH_ROLES.ADMIN].includes('smartolt'), true);

    const versionJs = fs.readFileSync(path.join(process.cwd(), 'js/version.js'), 'utf8');
    assert.match(versionJs, /VERSION\s*=\s*['"]67['"]/);

    const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
    assert.match(html, /css\/variables\.css\?v=67/);
    assert.match(html, /css\/layout\.css\?v=67/);
    assert.match(html, /css\/components\.css\?v=67/);
    assert.match(html, /js\/main\.js\?v=67/);
    assert.match(html, /class="smartolt-main-grid/);
    assert.match(html, /class="panel-card smartolt-olts-col"/);
    assert.match(html, /class="panel-card smartolt-hubs-col"/);
    assert.match(html, /class="panel-card smartolt-sectoriales-col"/);
    assert.match(html, /<details class="panel-card smartolt-collapsible-card" id="smartoltVipCard">/);
    assert.match(html, /<details class="panel-card smartolt-collapsible-card" id="smartoltPowerCard">/);
    assert.match(html, /id="smartoltVipAlert"/);
    assert.match(html, /id="smartoltSignalsAlert"/);
    assert.match(html, /id="smartoltPartialLosAlert"/);
    assert.match(html, /id="smartoltFullLosAlert"/);
    assert.match(html, /id="smartoltPowerAlert"/);
    assert.match(html, /id="smartoltOfflineAlert"/);
    assert.match(html, /data-go="smartolt"/);
    assert.match(html, /id="pSmartolt"/);
    assert.match(html, /id="smartoltAgentBadge"/);
    assert.match(html, /id="smartoltUpdatedAt"/);
    assert.match(html, /data-action="smartolt-refresh"/);
    assert.match(html, /https:\/\/fibextelecom\.smartolt\.com/);
    assert.match(html, /id="smartoltKpis"/);
    assert.doesNotMatch(html, /id="smartoltSearch"|id="smartoltChips"|smartolt-controls-card/);
    assert.match(html, /id="smartoltOltsList"/);
    assert.match(html, /id="smartoltHubsList"/);
    assert.match(html, /id="smartoltSectorialesList"/);
    assert.match(html, /id="smartoltVipList"/);
    assert.match(html, /id="smartoltSignalsList"/);
    assert.match(html, /id="smartoltPartialLosList"/);
    assert.match(html, /id="smartoltFullLosList"/);
    assert.match(html, /id="smartoltPowerList"/);
    assert.match(html, /id="smartoltOfflineList"/);

    const css = fs.readFileSync(path.join(process.cwd(), 'css/components.css'), 'utf8');
    assert.match(css, /\.smartolt-agent-badge\b/);
    assert.match(css, /\.smartolt-infra-grid\b/);
    assert.match(css, /\.smartolt-sectoriales-col\b/);
    assert.match(css, /\.smartolt-hubs-col\s+\.smartolt-infra-grid\b/);
    assert.match(css, /\.smartolt-sectoriales-col\s+\.smartolt-infra-grid\b/);
    assert.match(css, /\.smartolt-collapsible-card\b/);
    assert.match(css, /\.smartolt-collapse-alert\b/);
    assert.match(css, /\.smartolt-ring-dot\b/);

    const mainJs = fs.readFileSync(path.join(process.cwd(), 'js/main.js'), 'utf8');
    assert.match(mainJs, /smartolt:\s*'SmartOLT'/);
    assert.match(mainJs, /initSmartOltView\s*\(\s*\{/);
    assert.match(mainJs, /onNavigateToSmartOlt/);
    assert.match(mainJs, /startSmartOltPolling\s*\(/);
    assert.match(mainJs, /stopSmartOltPolling\s*\(/);
  });
});
