import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AUTH_ROLES } from '../js/config.js';
import { store } from '../js/state/store.js';
import {
  getNotificacionesGestionState,
  handleNotificacionesGestionSearch,
  initNotificacionesGestion,
  loadNotificationTargetsGestion,
  renderNotificacionesGestion,
  resetNotificacionesGestionState,
  setNotificacionesSubTab,
} from '../js/ui/notificacionesGestion.js';
import {
  getAdminOltSnapshot,
  initAdminOltView,
  loadAdminOltStatus,
  resetAdminOltViewState,
  setAdminOltMutedNotificationKeys,
} from '../js/ui/adminOltView.js';
import {
  getSmartOltSnapshot,
  initSmartOltView,
  refreshSmartOltView,
  resetSmartOltViewState,
  setSmartOltMutedNotificationKeys,
} from '../js/ui/smartOltView.js';
import {
  getAdminOltUnreadAlerts,
  getSmartOltUnreadAlerts,
  resetNotificationCenterState,
} from '../js/ui/notificationCenter.js';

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
    setAttribute() {},
    closest() {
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

function makeTarget(dataset = {}, value = '', disabled = false) {
  return {
    value,
    dataset,
    disabled,
    closest(selector) {
      if (selector === '[data-notif-subtab]' && dataset.notifSubtab !== undefined) return this;
      if (selector === '[data-notif-target-filter]' && dataset.notifTargetFilter !== undefined) {
        return this;
      }
      if (selector === '[data-notif-target-action]' && dataset.notifTargetAction !== undefined) {
        return this;
      }
      if (selector === '[data-notif-target-toggle]' && dataset.notifTargetToggle !== undefined) {
        return this;
      }
      return null;
    },
  };
}

const origDocument = globalThis.document;
const elements = new Map();
let notifTabBtn;
let notifCountBadge;

function setupDom() {
  elements.clear();
  for (const id of [
    'gList',
    'gSectionTitle',
    'gSectionSubtitle',
    'gSearch',
    'btnGestionAdd',
    'toast',
    'nocNotifBadge',
    'btnNocNotifClear',
    'nocNotifList',
    'adminOltKpiGrid',
    'adminOltSyncInfo',
    'adminOltBanner',
    'adminOltHubSubtitle',
    'adminOltHubList',
    'adminOltSubtitle',
    'adminOltTable',
    'smartoltAgentBadge',
    'smartoltUpdatedAt',
    'smartoltBanner',
    'smartoltKpis',
    'smartoltOltsSubtitle',
    'smartoltOltsList',
    'smartoltHubsSubtitle',
    'smartoltHubsList',
    'smartoltSectorialesSubtitle',
    'smartoltSectorialesList',
  ]) {
    const tag = id === 'gSearch' ? 'input' : 'div';
    elements.set(id, createMockEl(tag, id));
  }
  notifTabBtn = createMockEl('button', '', ['filter-btn', 'active']);
  notifTabBtn.dataset.gTab = 'notificaciones';

  notifCountBadge = createMockEl('span', '', ['tab-count']);
  notifCountBadge.dataset.gcount = 'notificaciones';
  notifCountBadge.textContent = '0';

  globalThis.document = {
    getElementById: (id) => elements.get(id) || null,
    querySelector: (selector) => {
      if (selector === '#gTabs [data-g-tab].active') return notifTabBtn;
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

function makeSampleTargets() {
  return [
    {
      source: 'adminolt',
      itemKey: 'onu:hub-isleta',
      kind: 'hub',
      displayName: 'HUB - Isleta',
      enabled: true,
      statusCode: 'online',
      statusLabel: 'Online',
      inSnapshot: true,
      updatedAt: null,
      updatedBy: null,
    },
    {
      source: 'adminolt',
      itemKey: 'olt:10',
      kind: 'olt',
      displayName: 'OLT1-PORLAMAR',
      enabled: true,
      statusCode: 'online',
      statusLabel: 'Online',
      inSnapshot: true,
      updatedAt: null,
      updatedBy: null,
    },
    {
      source: 'smartolt',
      itemKey: 'hub:hub-carupano',
      kind: 'hub',
      displayName: 'HUB-CARUPANO',
      enabled: false,
      statusCode: 'online',
      statusLabel: 'Online',
      inSnapshot: true,
      updatedAt: '2026-12-22 10:00:00',
      updatedBy: 'Superadmin',
    },
    {
      source: 'smartolt',
      itemKey: 'sectorial:nodo-casa-alta',
      kind: 'sectorial',
      displayName: 'NODO-CASA-ALTA',
      enabled: true,
      statusCode: 'online',
      statusLabel: 'Online',
      inSnapshot: true,
      updatedAt: null,
      updatedBy: null,
    },
  ];
}

function summarize(items) {
  const enabledCount = items.filter((i) => i.enabled).length;
  const mutedCount = items.length - enabledCount;
  return {
    total: items.length,
    enabledCount,
    mutedCount,
    bySource: {
      adminolt: {
        total: items.filter((i) => i.source === 'adminolt').length,
        enabledCount: items.filter((i) => i.source === 'adminolt' && i.enabled).length,
        mutedCount: items.filter((i) => i.source === 'adminolt' && !i.enabled).length,
      },
      smartolt: {
        total: items.filter((i) => i.source === 'smartolt').length,
        enabledCount: items.filter((i) => i.source === 'smartolt' && i.enabled).length,
        mutedCount: items.filter((i) => i.source === 'smartolt' && !i.enabled).length,
      },
    },
  };
}

function mutedFrom(items) {
  return {
    adminolt: items.filter((i) => i.source === 'adminolt' && !i.enabled).map((i) => i.itemKey),
    smartolt: items.filter((i) => i.source === 'smartolt' && !i.enabled).map((i) => i.itemKey),
  };
}

describe('notificacionesGestion Option A sub-tab (Equipos y HUBs)', () => {
  beforeEach(() => {
    setupDom();
    store.apiBaseUrl = 'https://example.test/api';
    resetNotificacionesGestionState();
  });

  after(() => {
    globalThis.document = origDocument;
  });

  it('hides sub-tab switcher from admin and blocks switching to targets', () => {
    initNotificacionesGestion({ getRole: () => AUTH_ROLES.ADMIN });
    renderNotificacionesGestion();
    assert.doesNotMatch(elements.get('gList').innerHTML, /data-notif-subtab/);

    assert.equal(setNotificacionesSubTab('targets'), false);
    assert.equal(getNotificacionesGestionState().subTab, 'historial');
  });

  it('lets superadmin switch to targets, filter, toggle individual target, bulk mute/enable, and fire callback', async () => {
    let dbItems = makeSampleTargets();
    const callbackEvents = [];
    const updateCalls = [];

    initNotificacionesGestion({
      getRole: () => AUTH_ROLES.SUPERADMIN,
      onNotificationTargetsChanged: (res) => callbackEvents.push(res.mutedKeys),
      fetchNotificationTargetsImpl: async () => ({
        ok: true,
        items: dbItems.map((i) => ({ ...i })),
        mutedKeys: mutedFrom(dbItems),
        summary: summarize(dbItems),
      }),
      updateNotificationTargetsImpl: async (_base, payload) => {
        updateCalls.push(payload.targets);
        for (const t of payload.targets) {
          dbItems = dbItems.map((item) =>
            item.source === t.source && item.itemKey === t.itemKey
              ? { ...item, enabled: t.enabled, updatedAt: '2026-12-22 12:30:00' }
              : item
          );
        }
        return {
          ok: true,
          items: dbItems.map((i) => ({ ...i })),
          mutedKeys: mutedFrom(dbItems),
          summary: summarize(dbItems),
        };
      },
    });

    await loadNotificationTargetsGestion();
    renderNotificacionesGestion();
    assert.match(elements.get('gList').innerHTML, /data-notif-subtab="targets"/);
    assert.match(elements.get('gList').innerHTML, /1 silenciado/);

    // Switch to targets sub-tab
    elements.get('gList').dispatchEvent('click', {
      target: makeTarget({ notifSubtab: 'targets' }),
    });
    assert.equal(getNotificacionesGestionState().subTab, 'targets');
    assert.match(elements.get('gList').innerHTML, /HUB - Isleta/);
    assert.match(elements.get('gList').innerHTML, /OLT1-PORLAMAR/);
    assert.match(elements.get('gList').innerHTML, /NODO-CASA-ALTA/);

    // Filter by source = adminolt + search "porla"
    elements.get('gList').dispatchEvent('change', {
      target: makeTarget({ notifTargetFilter: 'source' }, 'adminolt'),
    });
    elements.get('gSearch').value = 'porla';
    handleNotificacionesGestionSearch();
    assert.match(elements.get('gList').innerHTML, /OLT1-PORLAMAR/);
    assert.doesNotMatch(elements.get('gList').innerHTML, /HUB - Isleta/);
    assert.doesNotMatch(elements.get('gList').innerHTML, /HUB-CARUPANO/);

    // Mute OLT1-PORLAMAR via single toggle
    elements.get('gList').dispatchEvent('click', {
      target: makeTarget({
        notifTargetToggle: '1',
        targetSource: 'adminolt',
        targetKey: 'olt:10',
        targetKind: 'olt',
        targetName: 'OLT1-PORLAMAR',
        nextEnabled: '0',
      }),
    });
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(updateCalls.at(-1), [
      {
        source: 'adminolt',
        itemKey: 'olt:10',
        kind: 'olt',
        displayName: 'OLT1-PORLAMAR',
        enabled: false,
      },
    ]);
    assert.deepEqual(callbackEvents.at(-1), {
      adminolt: ['olt:10'],
      smartolt: ['hub:hub-carupano'],
    });

    // Clear search and source filter, then bulk enable visible muted targets
    elements.get('gSearch').value = '';
    elements.get('gList').dispatchEvent('change', {
      target: makeTarget({ notifTargetFilter: 'source' }, ''),
    });
    elements.get('gList').dispatchEvent('click', {
      target: makeTarget({ notifTargetAction: 'enable-visible' }),
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(updateCalls.at(-1).length, 2);
    assert.deepEqual(callbackEvents.at(-1), { adminolt: [], smartolt: [] });
  });
});

describe('frontend monitor notification suppression', () => {
  beforeEach(() => {
    setupDom();
    store.apiBaseUrl = 'https://example.test/api';
    resetNotificationCenterState();
    resetAdminOltViewState();
    resetSmartOltViewState();
  });

  after(() => {
    globalThis.document = origDocument;
  });

  it('keeps muted AdminOLT equipment visible, updates baseline, and suppresses bell/sound/push alerts', async () => {
    const sounds = [];
    const pushes = [];
    let currentResponse = {
      olts: [{ id: 10, key: 'olt:10', name: 'OLT1-PORLAMAR', statusCode: 'online', statusLabel: 'Online', totalOnus: 10 }],
      hubOnus: [{ key: 'hub-isleta', stateKey: 'onu:hub-isleta', displayName: 'HUB - Isleta', statusCode: 'online', statusLabel: 'Online' }],
      fetchedAt: '2026-12-22T12:00:00Z',
    };

    initAdminOltView({
      fetchStatusImpl: async () => currentResponse,
      playSoundImpl: async () => sounds.push('sound'),
      notifyChangesPushImpl: async (changes) => pushes.push(changes),
    });
    setAdminOltMutedNotificationKeys(['olt:10']);

    // Baseline
    await loadAdminOltStatus();
    assert.equal(getAdminOltUnreadAlerts().length, 0);

    // Muted OLT goes offline -> still visible, 0 alerts/sound/push
    currentResponse = {
      ...currentResponse,
      olts: [{ id: 10, key: 'olt:10', name: 'OLT1-PORLAMAR', statusCode: 'offline', statusLabel: 'Offline', totalOnus: 10 }],
    };
    await loadAdminOltStatus();
    assert.equal(getAdminOltSnapshot().olts[0].statusCode, 'offline');
    assert.equal(getAdminOltUnreadAlerts().length, 0);
    assert.equal(sounds.length, 0);
    assert.equal(pushes.length, 0);

    // Unmute -> unchanged tick must NOT alert
    setAdminOltMutedNotificationKeys([]);
    await loadAdminOltStatus();
    assert.equal(getAdminOltUnreadAlerts().length, 0);

    // Mute OLT again, both change -> only HUB notifies
    setAdminOltMutedNotificationKeys(['olt:10']);
    currentResponse = {
      ...currentResponse,
      olts: [{ id: 10, key: 'olt:10', name: 'OLT1-PORLAMAR', statusCode: 'online', statusLabel: 'Online', totalOnus: 10 }],
      hubOnus: [{ key: 'hub-isleta', stateKey: 'onu:hub-isleta', displayName: 'HUB - Isleta', statusCode: 'offline', statusLabel: 'Power fail' }],
    };
    await loadAdminOltStatus();
    assert.equal(getAdminOltUnreadAlerts().length, 1);
    assert.equal(getAdminOltUnreadAlerts()[0].itemKey, 'onu:hub-isleta');
    assert.equal(sounds.length, 1);
    assert.equal(pushes.length, 1);
  });

  it('suppresses muted SmartOLT OLT and its PON LOS alerts while keeping monitor visible and notifying other OLTs', async () => {
    const sounds = [];
    const pushes = [];
    let currentData = {
      olts: [
        { id: 10, key: 'olt:10', name: 'OLT-SMART-10', statusCode: 'online', statusLabel: 'Online' },
        { id: 20, key: 'olt:20', name: 'OLT-SMART-20', statusCode: 'online', statusLabel: 'Online' },
      ],
      hubs: [],
      sectoriales: [],
      sections: { partialLos: [], fullLos: [], powerFail: [], offline: [], signalVariations: [], vipAffected: [] },
    };

    initSmartOltView({
      fetchStatusImpl: async () => ({
        ok: true,
        hasData: true,
        stale: false,
        ageSeconds: 10,
        agentHealth: { status: 'ok' },
        data: currentData,
      }),
      playSoundImpl: async () => sounds.push('sound'),
      notifyChangesPushImpl: async (changes) => pushes.push(changes),
    });
    setSmartOltMutedNotificationKeys(['olt:10']);

    await refreshSmartOltView();
    assert.equal(getSmartOltUnreadAlerts().length, 0);

    // Muted OLT 10 + PON LOS on OLT 10 -> suppressed, still visible in snapshot
    currentData = {
      ...currentData,
      olts: [
        { id: 10, key: 'olt:10', name: 'OLT-SMART-10', statusCode: 'offline', statusLabel: 'Offline' },
        { id: 20, key: 'olt:20', name: 'OLT-SMART-20', statusCode: 'online', statusLabel: 'Online' },
      ],
      sections: {
        ...currentData.sections,
        partialLos: [{ key: '10:0/1:2', oltId: 10, name: 'PON OLT10', statusCode: 'active', statusLabel: 'LOS Parcial' }],
      },
    };
    await refreshSmartOltView();
    assert.equal(getSmartOltSnapshot().data.olts[0].statusCode, 'offline');
    assert.equal(getSmartOltUnreadAlerts().length, 0);
    assert.equal(sounds.length, 0);
    assert.equal(pushes.length, 0);

    // Active PON LOS on OLT 20 -> SHOULD notify
    currentData = {
      ...currentData,
      sections: {
        ...currentData.sections,
        fullLos: [{ key: '20:0/1:1', oltId: 20, name: 'PON OLT20', statusCode: 'active', statusLabel: 'LOS Total' }],
      },
    };
    await refreshSmartOltView();
    assert.equal(getSmartOltUnreadAlerts().length, 1);
    assert.equal(getSmartOltUnreadAlerts()[0].itemKey, 'los:20:0/1:1');
    assert.equal(sounds.length, 1);
    assert.equal(pushes.length, 1);
  });
});
