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
  if (sel === '[data-smartolt-status]') return el.dataset?.smartoltStatus !== undefined;
  if (sel === '[data-smartolt-count]') return el.dataset?.smartoltCount !== undefined;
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
    ['smartoltSearch', 'input'],
    ['smartoltChips', 'div'],
    ['smartoltOltsSubtitle', 'p'],
    ['smartoltOltsList', 'div'],
    ['smartoltHubsSubtitle', 'p'],
    ['smartoltHubsList', 'div'],
    ['smartoltSectorialesSubtitle', 'p'],
    ['smartoltSectorialesList', 'div'],
    ['smartoltVipSubtitle', 'p'],
    ['smartoltVipList', 'div'],
    ['smartoltSignalsSubtitle', 'p'],
    ['smartoltSignalsList', 'div'],
    ['smartoltPartialLosSubtitle', 'p'],
    ['smartoltPartialLosList', 'div'],
    ['smartoltFullLosSubtitle', 'p'],
    ['smartoltFullLosList', 'div'],
    ['smartoltPowerSubtitle', 'p'],
    ['smartoltPowerList', 'div'],
    ['smartoltOfflineSubtitle', 'p'],
    ['smartoltOfflineList', 'div'],
    ['toast', 'div'],
  ];

  for (const [id, tag] of ids) {
    register(id, tag);
  }

  const refreshBtn = elements.get('btnSmartoltRefresh');
  refreshBtn.dataset.action = 'smartolt-refresh';

  const chipsEl = elements.get('smartoltChips');
  for (const key of ['', 'online', 'offline']) {
    const btn = createMockElement('button');
    btn.classList.add('filter-btn');
    if (key === '') btn.classList.add('active');
    btn.dataset.smartoltStatus = key;
    const countSpan = createMockElement('span');
    countSpan.classList.add('tab-count');
    countSpan.dataset.smartoltCount = key;
    countSpan.textContent = '0';
    btn.appendChild(countSpan);
    chipsEl.appendChild(btn);
  }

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

  it('renders En vivo badge, 5 KPI cards, 9 OLTs, 11 HUBs, 4 Sectoriales, and all 6 incident sections', async () => {
    initSmartOltView({
      fetchStatusImpl: async () => makeFullSnapshot(),
    });

    await refreshSmartOltView();

    const badge = mockDoc.getElementById('smartoltAgentBadge');
    assert.equal(badge.textContent, 'En vivo');
    assert.equal(badge.classList.contains('is-live'), true);
    assert.notEqual(mockDoc.getElementById('smartoltUpdatedAt').textContent, '');

    const kpiHtml = mockDoc.getElementById('smartoltKpis').innerHTML;
    assert.match(kpiHtml, /En línea/);
    assert.match(kpiHtml, /7470/);
    assert.match(kpiHtml, /Desconectadas/);
    assert.match(kpiHtml, /446/);
    assert.match(kpiHtml, /Power fail/);
    assert.match(kpiHtml, /251/);
    assert.match(kpiHtml, /LoS/);
    assert.match(kpiHtml, /36/);
    assert.match(kpiHtml, /Offline/);
    assert.match(kpiHtml, /159/);
    assert.match(kpiHtml, /Deshabilitadas/);
    assert.match(kpiHtml, /2594/);
    assert.match(kpiHtml, /Sin autorizar/);
    assert.match(kpiHtml, /168/);
    assert.match(kpiHtml, /Señales bajas/);
    assert.match(kpiHtml, /1747/);
    assert.match(kpiHtml, /Críticas/);
    assert.match(kpiHtml, /408/);
    assert.match(kpiHtml, /Advertencia/);
    assert.match(kpiHtml, /1339/);

    // 1. 9 OLTs
    const oltsHtml = mockDoc.getElementById('smartoltOltsList').innerHTML;
    for (const name of Object.values(SMARTOLT_OLT_FALLBACK_NAMES)) {
      assert.ok(oltsHtml.includes(name), `Missing OLT ${name}`);
    }
    assert.match(oltsHtml, /99\.9% · 10 ms/);
    assert.match(oltsHtml, /Ping timeout \(3\/3\)/);

    // 2. 11 HUBs
    const hubsHtml = mockDoc.getElementById('smartoltHubsList').innerHTML;
    for (const target of MONITORED_SMARTOLT_HUBS) {
      assert.ok(hubsHtml.includes(target.displayName), `Missing HUB ${target.displayName}`);
    }
    assert.match(hubsHtml, /-16\.20 dBm/);
    assert.match(hubsHtml, /-17\.10 dBm/);
    assert.match(hubsHtml, /Power fail/);
    assert.match(hubsHtml, /LOS/);
    assert.match(hubsHtml, /Disabled/);

    // 3. 4 Sectoriales
    const secHtml = mockDoc.getElementById('smartoltSectorialesList').innerHTML;
    for (const target of MONITORED_SMARTOLT_SECTORIALES) {
      assert.ok(secHtml.includes(target.displayName), `Missing Sectorial ${target.displayName}`);
    }
    assert.match(secHtml, /-18\.40 dBm/);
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

  it('filters OLTs, HUBs, and Sectoriales via #smartoltChips and #smartoltSearch', async () => {
    initSmartOltView({
      fetchStatusImpl: async () => makeFullSnapshot(),
    });

    await refreshSmartOltView();

    const offlineChip = mockDoc.getElementById('smartoltChips').children[2];
    await mockDoc.getElementById('smartoltChips').dispatchEvent({ type: 'click', target: offlineChip });
    assert.doesNotMatch(mockDoc.getElementById('smartoltOltsList').innerHTML, /OLT-HUAWEI-CARUPANO\(Wavered\)/);
    assert.match(mockDoc.getElementById('smartoltOltsList').innerHTML, /OLT-HUAWEI-MARIÑO-BLUESKY\(Wave\)/);
    assert.doesNotMatch(mockDoc.getElementById('smartoltHubsList').innerHTML, />HUB-PUNTA-DE-PIEDRAS-CORPOELEC</);
    assert.match(mockDoc.getElementById('smartoltHubsList').innerHTML, /HUB-VISTA-HERMOSA-CORPOELEC/);
    assert.match(mockDoc.getElementById('smartoltSectorialesList').innerHTML, /NODO RIOMAR/);

    const allChip = mockDoc.getElementById('smartoltChips').children[0];
    await mockDoc.getElementById('smartoltChips').dispatchEvent({ type: 'click', target: allChip });
    const searchEl = mockDoc.getElementById('smartoltSearch');
    searchEl.value = 'bluesky';
    await searchEl.dispatchEvent({ type: 'input', target: searchEl });

    assert.match(mockDoc.getElementById('smartoltOltsList').innerHTML, /BLUESKY/);
    assert.doesNotMatch(mockDoc.getElementById('smartoltOltsList').innerHTML, /CARUPANO/);
    assert.match(mockDoc.getElementById('smartoltHubsList').innerHTML, /HUB-BLUESKY/);
    assert.match(mockDoc.getElementById('smartoltSectorialesList').innerHTML, /NODO ESPARTACUS/);
    assert.doesNotMatch(mockDoc.getElementById('smartoltSectorialesList').innerHTML, /NODO RIOMAR/);

    searchEl.value = 'riomar';
    await searchEl.dispatchEvent({ type: 'input', target: searchEl });
    assert.match(mockDoc.getElementById('smartoltOltsList').innerHTML, /Sin OLTs/);
    assert.match(mockDoc.getElementById('smartoltSectorialesList').innerHTML, /NODO RIOMAR/);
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
    assert.equal(APP_VERSION, '62');
    assert.equal(ROLE_ALLOWED_PAGES[AUTH_ROLES.ANALISTA].includes('smartolt'), true);
    assert.equal(ROLE_ALLOWED_PAGES[AUTH_ROLES.ADMIN].includes('smartolt'), true);

    const versionJs = fs.readFileSync(path.join(process.cwd(), 'js/version.js'), 'utf8');
    assert.match(versionJs, /VERSION\s*=\s*['"]62['"]/);

    const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
    assert.match(html, /css\/variables\.css\?v=62/);
    assert.match(html, /css\/layout\.css\?v=62/);
    assert.match(html, /css\/components\.css\?v=62/);
    assert.match(html, /js\/main\.js\?v=62/);
    assert.match(html, /data-go="smartolt"/);
    assert.match(html, /id="pSmartolt"/);
    assert.match(html, /id="smartoltAgentBadge"/);
    assert.match(html, /id="smartoltUpdatedAt"/);
    assert.match(html, /data-action="smartolt-refresh"/);
    assert.match(html, /https:\/\/fibextelecom\.smartolt\.com/);
    assert.match(html, /id="smartoltKpis"/);
    assert.match(html, /id="smartoltSearch"/);
    assert.match(html, /id="smartoltChips"/);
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

    const mainJs = fs.readFileSync(path.join(process.cwd(), 'js/main.js'), 'utf8');
    assert.match(mainJs, /smartolt:\s*'SmartOLT'/);
    assert.match(mainJs, /initSmartOltView\s*\(/);
    assert.match(mainJs, /startSmartOltPolling\s*\(/);
    assert.match(mainJs, /stopSmartOltPolling\s*\(/);
  });
});
