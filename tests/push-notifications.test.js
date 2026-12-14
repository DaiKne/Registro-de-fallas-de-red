import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ADMINOLT_POLL_INTERVAL_MS, APP_VERSION } from '../js/config.js';
import { buildAdminOltChangeFingerprint } from '../js/domain/adminOlt.js';
import { buildSmartOltChangeFingerprint } from '../js/domain/smartOlt.js';
import {
  enablePushNotifications,
  initPushNotifications,
  notifyAdminOltChangesPush,
  notifySmartOltChangesPush,
  resetPushNotificationsState,
} from '../js/ui/pushNotifications.js';
import {
  addAdminOltAlerts,
  addSmartOltAlerts,
  clearAllUnreadNotifications,
  dismissAdminOltAlert,
  dismissSmartOltAlert,
  getAdminOltUnreadAlerts,
  getNocUnreadOrdersList,
  getSmartOltUnreadAlerts,
  renderNotificationCenter,
  resetNotificationCenterState,
  setNocUnreadOrders,
} from '../js/ui/notificationCenter.js';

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

function createMockElement(id) {
  return {
    id,
    textContent: '',
    innerHTML: '',
    disabled: false,
    classList: createClassList(),
    attributes: new Map(),
    listeners: new Map(),
    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    },
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
  };
}

function createMockDom() {
  const elements = new Map([
    ['nocNotifBadge', createMockElement('nocNotifBadge')],
    ['btnNocNotifClear', createMockElement('btnNocNotifClear')],
    ['nocNotifList', createMockElement('nocNotifList')],
    ['pushStatusText', createMockElement('pushStatusText')],
    ['btnPushToggle', createMockElement('btnPushToggle')],
    ['toast', createMockElement('toast')],
  ]);

  return {
    title: 'Registro-NOC',
    getElementById(id) {
      return elements.get(id) ?? null;
    },
  };
}

const originalDescriptors = {
  document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
  localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
};

let mockDoc;

function resetEnv() {
  mockDoc = createMockDom();
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: mockDoc,
  });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: createMemoryStorage(),
  });
  resetPushNotificationsState();
  resetNotificationCenterState();
}

after(() => {
  for (const [key, desc] of Object.entries(originalDescriptors)) {
    if (desc) {
      Object.defineProperty(globalThis, key, desc);
    } else {
      delete globalThis[key];
    }
  }
});

describe('AdminOLT frontend config constants', () => {
  it('defines ADMINOLT_POLL_INTERVAL_MS = 60000 and APP_VERSION = 71', () => {
    assert.equal(ADMINOLT_POLL_INTERVAL_MS, 60000);
    assert.equal(APP_VERSION, '71');
  });
});

describe('notifyAdminOltChangesPush', () => {
  beforeEach(resetEnv);

  it('returns false when changes is empty or not an array', async () => {
    assert.equal(await notifyAdminOltChangesPush([]), false);
    assert.equal(await notifyAdminOltChangesPush(null), false);
    assert.equal(await notifyAdminOltChangesPush(undefined), false);
  });

  it('sends single change notification with deterministic tag and AdminOLT data payload', async () => {
    const shown = [];
    class MockNotification {
      static permission = 'granted';
      constructor(title, options) {
        shown.push({ title, options });
      }
    }

    initPushNotifications({
      envOverrides: {
        Notification: MockNotification,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => ({ ok: true, configured: false, publicKey: '' }),
        }),
      },
    });
    await enablePushNotifications({ silent: true });

    const changes = [
      {
        itemKey: 'olt:2',
        kind: 'olt',
        name: 'OLT-CARUPANO',
        prevStatusCode: 'online',
        prevStatusLabel: 'Online',
        nextStatusCode: 'offline',
        nextStatusLabel: 'Offline',
      },
    ];

    const sent = await notifyAdminOltChangesPush(changes);
    assert.equal(sent, true);
    assert.equal(shown.length, 1);
    assert.equal(shown[0].title, 'AdminOLT · OLT-CARUPANO');
    assert.equal(shown[0].options.body, 'Online → Offline');
    assert.equal(
      shown[0].options.tag,
      `adminolt-change-${buildAdminOltChangeFingerprint(changes)}`
    );
    assert.deepEqual(shown[0].options.data, {
      type: 'adminolt',
      itemKey: 'olt:2',
      url: '/#open=adminolt',
    });
  });

  it('formats multi-change notifications with up to 3 items plus overflow count and order-independent tag', async () => {
    const shown = [];
    class MockNotification {
      static permission = 'granted';
      constructor(title, options) {
        shown.push({ title, options });
      }
    }

    initPushNotifications({
      envOverrides: {
        Notification: MockNotification,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => ({ ok: true, configured: false, publicKey: '' }),
        }),
      },
    });
    await enablePushNotifications({ silent: true });

    const changes = [
      {
        itemKey: 'olt:1',
        kind: 'olt',
        name: 'OLT-1',
        prevStatusCode: 'online',
        prevStatusLabel: 'Online',
        nextStatusCode: 'offline',
        nextStatusLabel: 'Offline',
      },
      {
        itemKey: 'onu:hub-isleta',
        kind: 'onu',
        name: 'HUB - Isleta',
        prevStatusCode: 'offline',
        prevStatusLabel: 'Offline',
        nextStatusCode: 'online',
        nextStatusLabel: 'Online',
      },
      {
        itemKey: 'olt:3',
        kind: 'olt',
        name: 'OLT-3',
        prevStatusCode: 'online',
        prevStatusLabel: 'Online',
        nextStatusCode: 'offline',
        nextStatusLabel: 'Offline (sin respuesta)',
      },
      {
        itemKey: 'olt:4',
        kind: 'olt',
        name: 'OLT-4',
        prevStatusCode: 'offline',
        prevStatusLabel: 'Offline',
        nextStatusCode: 'online',
        nextStatusLabel: 'Online',
      },
      {
        itemKey: 'olt:5',
        kind: 'olt',
        name: 'OLT-5',
        prevStatusCode: 'online',
        prevStatusLabel: 'Online',
        nextStatusCode: 'offline',
        nextStatusLabel: 'Offline',
      },
    ];

    const sent = await notifyAdminOltChangesPush(changes);
    assert.equal(sent, true);
    assert.equal(shown[0].title, 'AdminOLT: 5 cambios de estado');
    assert.equal(
      shown[0].options.body,
      'OLT-1 (Online → Offline), HUB - Isleta (Offline → Online), OLT-3 (Online → Offline (sin respuesta)), +2 más'
    );

    const reversedSent = await notifyAdminOltChangesPush([...changes].reverse());
    assert.equal(reversedSent, true);
    assert.equal(shown[1].options.tag, shown[0].options.tag);
  });
});

describe('notifySmartOltChangesPush', () => {
  beforeEach(resetEnv);

  it('returns false when changes is empty or not an array', async () => {
    assert.equal(await notifySmartOltChangesPush([]), false);
    assert.equal(await notifySmartOltChangesPush(null), false);
  });

  it('formats device state changes and LOS alerts with deterministic tag matching backend', async () => {
    const shown = [];
    class MockNotification {
      static permission = 'granted';
      constructor(title, options) {
        shown.push({ title, options });
      }
    }

    initPushNotifications({
      envOverrides: {
        Notification: MockNotification,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => ({ ok: true, configured: false, publicKey: '' }),
        }),
      },
    });
    await enablePushNotifications({ silent: true });

    const oltChange = [
      {
        itemKey: 'olt:202',
        kind: 'olt',
        name: 'OLT-CARUPANO',
        prevStatusCode: 'online',
        prevStatusLabel: 'Online',
        nextStatusCode: 'offline',
        nextStatusLabel: 'Offline',
      },
    ];
    assert.equal(await notifySmartOltChangesPush(oltChange), true);
    assert.equal(shown[0].title, 'SmartOLT · OLT-CARUPANO');
    assert.equal(shown[0].options.body, 'Online → Offline');
    assert.equal(
      shown[0].options.tag,
      `smartolt-change-${buildSmartOltChangeFingerprint(oltChange)}`
    );
    assert.deepEqual(shown[0].options.data, {
      type: 'smartolt',
      page: 'smartolt',
      itemKey: 'olt:202',
      url: '/#open=smartolt',
    });

    const losChange = [
      {
        itemKey: 'los:208:1:0',
        kind: 'los',
        name: 'OLT-HUAWEI-ANTOLIN-VISTA-HERMOSA(Wave) · PON 1/0 · El Tirano',
        prevStatusCode: 'clear',
        prevStatusLabel: 'Normal',
        nextStatusCode: 'active',
        nextStatusLabel: 'LOS Total',
      },
    ];
    assert.equal(await notifySmartOltChangesPush(losChange), true);
    assert.equal(shown[1].title, 'SmartOLT · LOS Total');
    assert.equal(shown[1].options.body, 'OLT-HUAWEI-ANTOLIN-VISTA-HERMOSA(Wave) · PON 1/0 · El Tirano');
  });
});

describe('Unified notificationCenter', () => {
  beforeEach(resetEnv);

  it('renders empty state with "Sin órdenes nuevas por ahora." and hides badge/clear when empty', () => {
    renderNotificationCenter();
    assert.equal(mockDoc.getElementById('nocNotifBadge').classList.contains('is-hidden'), true);
    assert.equal(mockDoc.getElementById('btnNocNotifClear').classList.contains('is-hidden'), true);
    assert.equal(
      mockDoc.getElementById('nocNotifList').innerHTML,
      '<div class="notif-empty">Sin órdenes nuevas por ahora.</div>'
    );
    assert.equal(mockDoc.title, 'Registro-NOC');
  });

  it('unifies AdminOLT alerts and SAE orders, escapes HTML, and handles dismiss and clearAll', () => {
    addAdminOltAlerts([
      {
        itemKey: 'olt:10',
        kind: 'olt',
        name: 'OLT <script>alert(1)</script>',
        prevStatusCode: 'online',
        prevStatusLabel: 'Online',
        nextStatusCode: 'offline',
        nextStatusLabel: 'Offline',
      },
      {
        itemKey: 'onu:hub-isleta',
        kind: 'onu',
        name: 'HUB - Isleta',
        prevStatusCode: 'offline',
        prevStatusLabel: 'Offline',
        nextStatusCode: 'online',
        nextStatusLabel: 'Online',
      },
    ]);

    // Adding the exact same transition again should deduplicate
    addAdminOltAlerts([
      {
        itemKey: 'olt:10',
        kind: 'olt',
        name: 'OLT <script>alert(1)</script>',
        prevStatusCode: 'online',
        prevStatusLabel: 'Online',
        nextStatusCode: 'offline',
        nextStatusLabel: 'Offline',
      },
    ]);

    assert.equal(getAdminOltUnreadAlerts().length, 2);

    setNocUnreadOrders([
      {
        idOrden: 'ORD-1',
        nroOrden: 'WM1001',
        cliente: 'Cliente SAE',
        grupoTrabajo: 'Soporte nivel 2',
        tipoOrden: 'RECLAMOS',
        observacion: 'Sin señal',
        sla: 'warning',
      },
    ]);

    assert.equal(getNocUnreadOrdersList().length, 1);
    assert.equal(mockDoc.getElementById('nocNotifBadge').textContent, '3');
    assert.equal(mockDoc.getElementById('nocNotifBadge').classList.contains('is-hidden'), false);
    assert.equal(mockDoc.getElementById('btnNocNotifClear').classList.contains('is-hidden'), false);
    assert.equal(mockDoc.title, '(3) Registro-NOC');

    const html = mockDoc.getElementById('nocNotifList').innerHTML;
    assert.match(html, /data-notif-adminolt="/);
    assert.match(html, /data-notif-order="ORD-1"/);
    assert.match(html, /AdminOLT · OLT &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.doesNotMatch(html, /<script>/i);
    assert.match(html, /notif-item-dot danger/);
    assert.match(html, /notif-item-dot finalizacion/);
    assert.match(html, /Online → Offline/);

    // Dismiss one AdminOLT alert
    const firstAlertId = getAdminOltUnreadAlerts()[0].id;
    dismissAdminOltAlert(firstAlertId);
    assert.equal(getAdminOltUnreadAlerts().length, 1);
    assert.equal(getNocUnreadOrdersList().length, 1);
    assert.equal(mockDoc.getElementById('nocNotifBadge').textContent, '2');
    assert.equal(mockDoc.title, '(2) Registro-NOC');

    // Clear all notifications across both sources
    clearAllUnreadNotifications();
    assert.equal(getAdminOltUnreadAlerts().length, 0);
    assert.equal(getNocUnreadOrdersList().length, 0);
    assert.equal(mockDoc.getElementById('nocNotifBadge').classList.contains('is-hidden'), true);
    assert.equal(mockDoc.getElementById('btnNocNotifClear').classList.contains('is-hidden'), true);
    assert.equal(
      mockDoc.getElementById('nocNotifList').innerHTML,
      '<div class="notif-empty">Sin órdenes nuevas por ahora.</div>'
    );
    assert.equal(mockDoc.title, 'Registro-NOC');
  });

  it('caps stored AdminOLT alerts at 40 items', () => {
    const many = Array.from({ length: 50 }, (_, idx) => ({
      itemKey: `olt:${idx + 1}`,
      kind: 'olt',
      name: `OLT-${idx + 1}`,
      prevStatusCode: 'online',
      prevStatusLabel: 'Online',
      nextStatusCode: 'offline',
      nextStatusLabel: 'Offline',
    }));
    addAdminOltAlerts(many);
    assert.equal(getAdminOltUnreadAlerts().length, 40);
  });

  it('tracks, renders, dismisses, and clears SmartOLT alerts in unified notificationCenter', () => {
    addSmartOltAlerts([
      {
        itemKey: 'los:202:0:1',
        kind: 'los',
        name: 'OLT-CARUPANO · PON 0/1 · Centro',
        prevStatusCode: 'clear',
        prevStatusLabel: 'Normal',
        nextStatusCode: 'active',
        nextStatusLabel: 'LOS Total',
      },
      {
        itemKey: 'hub:hub-carupano',
        kind: 'hub',
        name: 'HUB-CARUPANO',
        prevStatusCode: 'online',
        prevStatusLabel: 'Online',
        nextStatusCode: 'power_fail',
        nextStatusLabel: 'Power fail',
      },
    ]);

    assert.equal(getSmartOltUnreadAlerts().length, 2);
    assert.equal(mockDoc.getElementById('nocNotifBadge').textContent, '2');
    const html = mockDoc.getElementById('nocNotifList').innerHTML;
    assert.match(html, /data-notif-smartolt="/);
    assert.match(html, /SmartOLT · OLT-CARUPANO · PON 0\/1 · Centro/);
    assert.match(html, /SmartOLT · HUB-CARUPANO/);
    assert.match(html, /Online → Power fail/);

    dismissSmartOltAlert(getSmartOltUnreadAlerts()[0].id);
    assert.equal(getSmartOltUnreadAlerts().length, 1);
    assert.equal(mockDoc.getElementById('nocNotifBadge').textContent, '1');

    clearAllUnreadNotifications();
    assert.equal(getSmartOltUnreadAlerts().length, 0);
    assert.equal(mockDoc.getElementById('nocNotifBadge').classList.contains('is-hidden'), true);
  });
});
