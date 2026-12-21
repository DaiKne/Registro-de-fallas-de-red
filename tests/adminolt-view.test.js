import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ADMINOLT_POLL_INTERVAL_MS, DEFAULT_API_BASE, STORAGE_KEY } from '../js/config.js';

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
      if (el.id === 'adminOltKpiGrid') {
        el.children = parseActionAttrNodes(_innerHTML, /data-adminolt-kpi="([^"]*)"/g, 'adminoltKpi', el);
      } else if (el.id === 'adminOltBanner' || el.id === 'adminOltTable' || el.id === 'adminOltHubList') {
        el.children = parseActionAttrNodes(_innerHTML, /data-action="([^"]*)"/g, 'action', el);
      } else if (el.id === 'nocNotifList') {
        el.children = parseNotifNodes(_innerHTML, el);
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

function parseNotifNodes(html, parent) {
  const nodes = [];
  const adminRe = /data-notif-adminolt="([^"]*)"/g;
  let match;
  while ((match = adminRe.exec(html)) !== null) {
    const btn = createMockElement('button');
    btn.classList.add('notif-item');
    btn.dataset.notifAdminolt = unescapeAttr(match[1]);
    btn.parentNode = parent;
    nodes.push(btn);
  }
  const orderRe = /data-notif-order="([^"]*)"/g;
  while ((match = orderRe.exec(html)) !== null) {
    const btn = createMockElement('button');
    btn.classList.add('notif-item');
    btn.dataset.notifOrder = unescapeAttr(match[1]);
    btn.parentNode = parent;
    nodes.push(btn);
  }
  return nodes;
}

function matchesSimpleSelector(el, sel) {
  if (!el || !sel) return false;
  if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
  if (sel.startsWith('#')) return el.id === sel.slice(1);
  if (sel === '[data-go]') return el.dataset?.go !== undefined;
  if (sel === '[data-action]') return el.dataset?.action !== undefined;
  if (sel === '[data-adminolt-status]') return el.dataset?.adminoltStatus !== undefined;
  if (sel === '[data-adminolt-count]') return el.dataset?.adminoltCount !== undefined;
  if (sel === '[data-adminolt-kpi]') return el.dataset?.adminoltKpi !== undefined;
  if (sel === '[data-notif-adminolt]') return el.dataset?.notifAdminolt !== undefined;
  if (sel === '[data-notif-order]') return el.dataset?.notifOrder !== undefined;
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
  const documentElement = createMockElement('html');
  const docListeners = new Map();

  function register(id, tag = 'div') {
    const el = createMockElement(tag, id);
    elements.set(id, el);
    root.appendChild(el);
    return el;
  }

  const ids = [
    ['sidebar', 'aside'],
    ['sidebarBackdrop', 'div'],
    ['btnMenuToggle', 'button'],
    ['btnSidebarClose', 'button'],
    ['topbarDate', 'div'],
    ['topbarTitle', 'div'],
    ['pLive', 'section'],
    ['pNoc', 'section'],
    ['pAdminolt', 'section'],
    ['adminOltBanner', 'div'],
    ['adminOltSyncInfo', 'div'],
    ['btnAdminOltRefresh', 'button'],
    ['adminOltKpiGrid', 'div'],
    ['adminOltHubSubtitle', 'p'],
    ['adminOltHubList', 'div'],
    ['adminOltChips', 'div'],
    ['adminOltSubtitle', 'p'],
    ['adminOltSearch', 'input'],
    ['adminOltTable', 'div'],
    ['nocNotifWrap', 'div'],
    ['btnNocNotif', 'button'],
    ['nocNotifBadge', 'span'],
    ['nocNotifPanel', 'div'],
    ['btnNocNotifClear', 'button'],
    ['nocNotifList', 'div'],
    ['toast', 'div'],
  ];

  for (const [id, tag] of ids) {
    register(id, tag);
  }

  for (const id of ['pLive', 'pNoc', 'pAdminolt']) {
    elements.get(id).classList.add('page');
  }
  elements.get('pLive').classList.add('on');

  const sidebarEl = elements.get('sidebar');
  for (const go of ['live', 'noc', 'adminolt']) {
    const navBtn = createMockElement('button');
    navBtn.classList.add('nav-item');
    if (go === 'live') navBtn.classList.add('active');
    navBtn.dataset.go = go;
    sidebarEl.appendChild(navBtn);
  }

  const chipsEl = elements.get('adminOltChips');
  for (const key of ['', 'online', 'offline']) {
    const btn = createMockElement('button');
    btn.classList.add('filter-btn');
    if (key === '') btn.classList.add('active');
    btn.dataset.adminoltStatus = key;
    const countSpan = createMockElement('span');
    countSpan.classList.add('tab-count');
    countSpan.dataset.adminoltCount = key;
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
    querySelector: () => null,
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
const { resetNotificationCenterState } = await import('../js/ui/notificationCenter.js');
const {
  initAdminOltView,
  loadAdminOltStatus,
  renderAdminOltView,
  resetAdminOltViewState,
  startAdminOltPolling,
  stopAdminOltPolling,
} = await import('../js/ui/adminOltView.js');

after(() => {
  for (const [key, desc] of Object.entries(originalDescriptors)) {
    if (desc) {
      Object.defineProperty(globalThis, key, desc);
    } else {
      delete globalThis[key];
    }
  }
});

function makeBaselineSnapshot() {
  return {
    olts: [
      {
        id: 10,
        key: 'olt:10',
        name: 'OLT-CARUPANO',
        statusCode: 'online',
        statusLabel: 'Online',
        totalOnus: 420,
        uptime: '12 days, 4 hours',
        uptimeShort: '12d 4h',
        updatedAt: '2026-12-12 16:00:00',
      },
      {
        id: 20,
        key: 'olt:20',
        name: 'OLT-ATAMO',
        statusCode: 'online',
        statusLabel: 'Online',
        totalOnus: 185,
        uptime: '8 days, 1 hour',
        uptimeShort: '8d 1h',
        updatedAt: '2026-12-12 16:00:00',
      },
      {
        id: 99,
        key: 'olt:99',
        name: 'OLT1-R1-CGNAT1-CRPN',
        statusCode: 'offline',
        statusLabel: 'Offline',
        totalOnus: 10,
        uptime: '—',
        uptimeShort: '—',
        updatedAt: '2026-12-12 16:00:00',
      },
    ],
    hubOnus: [
      {
        key: 'hub-isleta',
        stateKey: 'onu:hub-isleta',
        sourceName: '4861-Kelvin-Rodriguez-HUB-Tortu',
        displayName: 'HUB - Isleta',
        onuId: 4861,
        oltName: 'OLT-ISLETA',
        statusCode: 'online',
        statusLabel: 'Online',
        statusRaw: 'Online',
      },
      {
        key: 'hub-boca-de-rio',
        stateKey: 'onu:hub-boca-de-rio',
        sourceName: '17938-WAVE-HUB-BDR',
        displayName: 'HUB - Boca de Rio',
        onuId: 17938,
        oltName: 'OLT-BDR',
        statusCode: 'online',
        statusLabel: 'Online',
        statusRaw: 'Online',
      },
      {
        key: 'hub-boca-de-pozo',
        stateKey: 'onu:hub-boca-de-pozo',
        sourceName: '17992-HUB-BDPZ',
        displayName: 'HUB - Boca de Pozo',
        onuId: 17992,
        oltName: 'OLT-BDPZ',
        statusCode: 'online',
        statusLabel: 'Online',
        statusRaw: 'Online',
      },
      {
        key: 'hub-boca-de-pozo-corpoelec',
        stateKey: 'onu:hub-boca-de-pozo-corpoelec',
        sourceName: '17993-BDPZ-CORPOELEC',
        displayName: 'HUB - Boca de Pozo - Corpoelec',
        onuId: 17993,
        oltName: 'OLT-BDPZ',
        statusCode: 'online',
        statusLabel: 'Online',
        statusRaw: 'Online',
      },
    ],
    excludedCount: 1,
    fetchedAt: '2026-12-12T16:00:00.000Z',
    fromCache: false,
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
  stopAdminOltPolling();
  resetAdminOltViewState();
  resetNotificationCenterState();
  memoryStorage.removeItem(`${STORAGE_KEY}_push_enabled`);
}

describe('adminOltView - rendering, polling, notifications, error degradation, and XSS', () => {
  beforeEach(resetTestEnv);

  it('renders non-excluded OLTs with 4 required columns and the 4 HUB ONUs with zero baseline notifications', async () => {
    let soundCalls = 0;
    let pushCalls = 0;

    initAdminOltView({
      fetchStatusImpl: async () => makeBaselineSnapshot(),
      pollIntervalMs: ADMINOLT_POLL_INTERVAL_MS,
      playSoundImpl: async () => {
        soundCalls += 1;
        return true;
      },
      notifyChangesPushImpl: async () => {
        pushCalls += 1;
        return true;
      },
    });

    const ok = await loadAdminOltStatus();
    assert.equal(ok, true);

    // Table headers and non-excluded OLTs
    const tableHtml = mockDoc.getElementById('adminOltTable').innerHTML;
    assert.match(tableHtml, /Nombre/);
    assert.match(tableHtml, /Estado actual/);
    assert.match(tableHtml, /ONU&#39;s|ONU's/);
    assert.match(tableHtml, /Tiempo encendidas/);
    assert.match(tableHtml, /OLT-CARUPANO/);
    assert.match(tableHtml, /OLT-ATAMO/);
    assert.match(tableHtml, /420/);
    assert.match(tableHtml, /12 days, 4 hours/);
    assert.doesNotMatch(tableHtml, /OLT1-R1-CGNAT1-CRPN/);

    // All 4 HUB ONUs rendered
    const hubHtml = mockDoc.getElementById('adminOltHubList').innerHTML;
    assert.match(hubHtml, /HUB - Isleta/);
    assert.match(hubHtml, /HUB - Boca de Rio/);
    assert.match(hubHtml, /HUB - Boca de Pozo/);
    assert.match(hubHtml, /HUB - Boca de Pozo - Corpoelec/);
    assert.match(hubHtml, /OLT-ISLETA/);

    // 4 KPI cards rendered with exact labels
    const kpiHtml = mockDoc.getElementById('adminOltKpiGrid').innerHTML;
    assert.match(kpiHtml, /OLTs monitoreadas/);
    assert.match(kpiHtml, /OLTs Online/);
    assert.match(kpiHtml, /OLTs Offline/);
    assert.match(kpiHtml, /HUBs Online/);

    // Zero baseline notifications
    assert.equal(soundCalls, 0);
    assert.equal(pushCalls, 0);
    assert.equal(mockDoc.getElementById('nocNotifBadge').textContent, '0');
    assert.equal(mockDoc.getElementById('nocNotifBadge').classList.contains('is-hidden'), true);
    assert.equal(mockDoc.title, 'Registro-NOC');
  });

  it('triggers sound, push, notification center alert, title badge, and click navigation on OLT/HUB state changes', async () => {
    let pollStep = 0;
    let soundCalls = 0;
    const pushedBatches = [];
    let navigatedCount = 0;

    initAdminOltView({
      fetchStatusImpl: async () => {
        pollStep += 1;
        const snap = makeBaselineSnapshot();
        if (pollStep >= 2) {
          snap.olts[0].statusCode = 'offline';
          snap.olts[0].statusLabel = 'Offline';
          snap.olts[0].uptime = '—';
          snap.hubOnus[1].statusCode = 'offline';
          snap.hubOnus[1].statusLabel = 'LOS';
          snap.hubOnus[1].statusRaw = 'LOS';
          snap.fetchedAt = '2026-12-12T16:01:00.000Z';
        }
        return snap;
      },
      onNavigateToAdminOlt: () => {
        navigatedCount += 1;
      },
      playSoundImpl: async () => {
        soundCalls += 1;
        return true;
      },
      notifyChangesPushImpl: async (changes) => {
        pushedBatches.push(changes);
        return true;
      },
    });

    // Poll 1: baseline
    await loadAdminOltStatus();
    assert.equal(soundCalls, 0);
    assert.equal(pushedBatches.length, 0);

    // Poll 2: OLT-CARUPANO Online->Offline + HUB - Boca de Rio Online->LOS
    await loadAdminOltStatus();
    assert.equal(soundCalls, 1);
    assert.equal(pushedBatches.length, 1);
    assert.equal(pushedBatches[0].length, 2);

    const badge = mockDoc.getElementById('nocNotifBadge');
    assert.equal(badge.textContent, '2');
    assert.equal(badge.classList.contains('is-hidden'), false);
    assert.equal(mockDoc.title, '(2) Registro-NOC');

    const notifList = mockDoc.getElementById('nocNotifList');
    const adminNotifItems = notifList.querySelectorAll('[data-notif-adminolt]');
    assert.equal(adminNotifItems.length, 2);

    // Open panel and click first AdminOLT notification
    mockDoc.getElementById('nocNotifPanel').classList.add('show');
    await notifList.dispatchEvent({ type: 'click', target: adminNotifItems[0] });

    assert.equal(navigatedCount, 1);
    assert.equal(mockDoc.getElementById('nocNotifPanel').classList.contains('show'), false);
    assert.equal(badge.textContent, '1');
    assert.equal(mockDoc.title, '(1) Registro-NOC');
  });

  it('ignores transient unknown readings and fires 1 notification upon Offline -> Online recovery', async () => {
    let pollStep = 0;
    const pushedBatches = [];
    let soundCalls = 0;

    initAdminOltView({
      fetchStatusImpl: async () => {
        pollStep += 1;
        const snap = makeBaselineSnapshot();
        if (pollStep === 2) {
          snap.olts[0].statusCode = 'offline';
          snap.olts[0].statusLabel = 'Offline';
        } else if (pollStep === 3) {
          snap.olts[0].statusCode = 'unknown';
          snap.olts[0].statusLabel = 'Desconocido';
        } else if (pollStep === 4) {
          snap.olts[0].statusCode = 'online';
          snap.olts[0].statusLabel = 'Online';
        }
        return snap;
      },
      playSoundImpl: async () => {
        soundCalls += 1;
        return true;
      },
      notifyChangesPushImpl: async (changes) => {
        pushedBatches.push(changes);
        return true;
      },
    });

    await loadAdminOltStatus(); // Poll 1: baseline Online
    await loadAdminOltStatus(); // Poll 2: Online -> Offline
    assert.equal(pushedBatches.length, 1);
    assert.equal(soundCalls, 1);

    await loadAdminOltStatus(); // Poll 3: transient unknown -> NO notification
    assert.equal(pushedBatches.length, 1);
    assert.equal(soundCalls, 1);

    await loadAdminOltStatus(); // Poll 4: recovery Offline -> Online -> 1 notification
    assert.equal(pushedBatches.length, 2);
    assert.equal(soundCalls, 2);
    assert.equal(pushedBatches[1].length, 1);
    assert.equal(pushedBatches[1][0].prevStatusCode, 'offline');
    assert.equal(pushedBatches[1][0].nextStatusCode, 'online');
  });

  it('degrades gracefully on 502 error after baseline and renders clean retry state on initial error', async () => {
    let shouldFail = true;
    let callCount = 0;

    initAdminOltView({
      fetchStatusImpl: async () => {
        callCount += 1;
        if (shouldFail) {
          throw new Error('HTTP 502 Bad Gateway');
        }
        return makeBaselineSnapshot();
      },
    });

    // Initial error before data loaded -> clean retry state in table and HUB list
    const initialOk = await loadAdminOltStatus();
    assert.equal(initialOk, false);
    assert.match(mockDoc.getElementById('adminOltTable').innerHTML, /Reintentar/);
    assert.match(mockDoc.getElementById('adminOltHubList').innerHTML, /Reintentar/);
    assert.equal(mockDoc.getElementById('adminOltBanner').classList.contains('show'), false);

    // Retry succeeds -> tables render
    shouldFail = false;
    const retryBtn = mockDoc.getElementById('adminOltTable').querySelector('[data-action]');
    assert.ok(retryBtn);
    await mockDoc.getElementById('adminOltTable').dispatchEvent({ type: 'click', target: retryBtn });
    assert.equal(callCount, 2);
    assert.match(mockDoc.getElementById('adminOltTable').innerHTML, /OLT-CARUPANO/);
    assert.match(mockDoc.getElementById('adminOltHubList').innerHTML, /HUB - Isleta/);

    // Subsequent transient 502 keeps tables visible and displays warning banner with Reintentar
    shouldFail = true;
    const failAfterOk = await loadAdminOltStatus();
    assert.equal(failAfterOk, false);
    assert.match(mockDoc.getElementById('adminOltTable').innerHTML, /OLT-CARUPANO/);
    assert.match(mockDoc.getElementById('adminOltHubList').innerHTML, /HUB - Isleta/);

    const banner = mockDoc.getElementById('adminOltBanner');
    assert.equal(banner.classList.contains('warn'), true);
    assert.equal(banner.classList.contains('show'), true);
    assert.match(banner.innerHTML, /data-action="adminolt-retry"/);
    assert.match(banner.innerHTML, /Reintentar/);
  });

  it('escapes XSS payloads in OLT name/uptime and HUB statusLabel/displayName/oltName', async () => {
    initAdminOltView({
      fetchStatusImpl: async () => ({
        olts: [
          {
            id: 50,
            key: 'olt:50',
            name: '<script>alert("olt")</script>',
            statusCode: 'online',
            statusLabel: '<b>Online</b>',
            totalOnus: 10,
            uptime: '<img src=x onerror=alert(1)>',
            uptimeShort: '1d',
            updatedAt: '',
          },
        ],
        hubOnus: [
          {
            key: 'hub-isleta',
            stateKey: 'onu:hub-isleta',
            sourceName: '4861',
            displayName: 'HUB - Isleta <svg onload=alert(2)>',
            onuId: 4861,
            oltName: '<iframe src="evil">',
            statusCode: 'offline',
            statusLabel: '<script>xss()</script>',
            statusRaw: '<script>xss()</script>',
          },
        ],
        excludedCount: 0,
        fetchedAt: '2026-12-12T16:00:00.000Z',
        fromCache: false,
      }),
    });

    await loadAdminOltStatus();

    const tableHtml = mockDoc.getElementById('adminOltTable').innerHTML;
    const hubHtml = mockDoc.getElementById('adminOltHubList').innerHTML;

    assert.doesNotMatch(tableHtml, /<script>/i);
    assert.doesNotMatch(tableHtml, /<img /i);
    assert.match(tableHtml, /&lt;script&gt;alert\(&quot;olt&quot;\)&lt;\/script&gt;/);
    assert.match(tableHtml, /&lt;img src=x onerror=alert\(1\)&gt;/);

    assert.doesNotMatch(hubHtml, /<svg onload=/i);
    assert.doesNotMatch(hubHtml, /<iframe/i);
    assert.doesNotMatch(hubHtml, /<script>/i);
    assert.match(hubHtml, /&lt;script&gt;xss\(\)&lt;\/script&gt;/);
  });

  it('starts background interval polling at ADMINOLT_POLL_INTERVAL_MS and cleans up on stop', () => {
    initAdminOltView({
      fetchStatusImpl: async () => makeBaselineSnapshot(),
      pollIntervalMs: ADMINOLT_POLL_INTERVAL_MS,
    });

    startAdminOltPolling();
    assert.deepEqual(
      intervalCalls.map((c) => c.ms),
      [ADMINOLT_POLL_INTERVAL_MS]
    );

    stopAdminOltPolling();
    assert.deepEqual(clearedIntervals, [1]);
  });

  it('filters OLTs and HUBs via tabs, KPI cards, and search input', async () => {
    initAdminOltView({
      fetchStatusImpl: async () => {
        const snap = makeBaselineSnapshot();
        snap.olts[1].statusCode = 'offline';
        snap.olts[1].statusLabel = 'Offline';
        return snap;
      },
    });

    await loadAdminOltStatus();
    assert.match(mockDoc.getElementById('adminOltTable').innerHTML, /OLT-CARUPANO/);
    assert.match(mockDoc.getElementById('adminOltTable').innerHTML, /OLT-ATAMO/);

    // Filter via Offline tab
    const offlineTab = mockDoc.getElementById('adminOltChips').children[2];
    await mockDoc.getElementById('adminOltChips').dispatchEvent({ type: 'click', target: offlineTab });
    assert.doesNotMatch(mockDoc.getElementById('adminOltTable').innerHTML, /OLT-CARUPANO/);
    assert.match(mockDoc.getElementById('adminOltTable').innerHTML, /OLT-ATAMO/);

    // Reset to Todas via KPI card, then search
    const allKpi = mockDoc.getElementById('adminOltKpiGrid').children[0];
    await mockDoc.getElementById('adminOltKpiGrid').dispatchEvent({ type: 'click', target: allKpi });
    const searchEl = mockDoc.getElementById('adminOltSearch');
    searchEl.value = 'carupano';
    await searchEl.dispatchEvent({ type: 'input', target: searchEl });
    assert.match(mockDoc.getElementById('adminOltTable').innerHTML, /OLT-CARUPANO/);
    assert.doesNotMatch(mockDoc.getElementById('adminOltTable').innerHTML, /OLT-ATAMO/);
  });

  it('verifies index.html contains AdminOLT nav, section, containers, and ?v=78 cache-busting', () => {
    const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
    assert.match(html, /data-go="adminolt"/);
    assert.match(html, /id="pAdminolt"/);
    assert.match(html, /id="adminOltTable"/);
    assert.match(html, /id="adminOltHubList"/);
    assert.match(html, /\?v=78/);
    assert.doesNotMatch(html, /\?v=74/);
  });

  it('verifies css/components.css defines responsive .adminolt-* styles using design tokens', () => {
    const css = fs.readFileSync(path.join(process.cwd(), 'css/components.css'), 'utf8');
    assert.match(css, /\.adminolt-sync-wrap\b/);
    assert.match(css, /\.adminolt-hub-grid\b/);
    assert.match(css, /\.adminolt-hub-card\b/);
    assert.match(css, /\.adminolt-hub-card\.is-offline\b/);
    assert.match(css, /\.adminolt-table-wrap\b/);
    assert.match(css, /\.adminolt-table\b/);
    assert.match(css, /\.adminolt-table\s+td\[data-label\]::before/);
    assert.match(css, /var\(--status-danger-border\)/);
  });

  it('verifies docs/CLOUDFLARE_DEPLOY.md documents AdminOLT secrets, migration 0004, and status endpoint with placeholders only', () => {
    const doc = fs.readFileSync(path.join(process.cwd(), 'docs/CLOUDFLARE_DEPLOY.md'), 'utf8');
    assert.match(doc, /ADMINOLT_USER/);
    assert.match(doc, /ADMINOLT_PASSWORD/);
    assert.match(doc, /0004_push_adminolt_state\.sql/);
    assert.match(doc, /\/api\/adminolt\/status/);
    assert.match(doc, /<USUARIO_ADMINOLT>/);
    assert.match(doc, /<CONTRASENA_ADMINOLT>/);
    const emails = doc.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [];
    const unexpectedEmails = emails.filter(
      (email) => email.toLowerCase() !== 'indriagodiego6@gmail.com'
    );
    assert.deepEqual(unexpectedEmails, []);
  });

  it('verifies js/main.js wires AdminOLT page title, navigation, #open=adminolt deep link, push wake-up, and background polling', () => {
    const mainJs = fs.readFileSync(path.join(process.cwd(), 'js/main.js'), 'utf8');
    assert.match(mainJs, /adminolt:\s*'AdminOLT'/);
    assert.match(mainJs, /pageName\s*===\s*'adminolt'/);
    assert.match(mainJs, /target\s*===\s*'adminolt'/);
    assert.match(mainJs, /data\.type\s*===\s*'adminolt'/);
    assert.match(mainJs, /initAdminOltView\s*\(/);
    assert.match(mainJs, /startAdminOltPolling\s*\(/);
  });
});
