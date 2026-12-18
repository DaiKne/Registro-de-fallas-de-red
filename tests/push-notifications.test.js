import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ADMINOLT_POLL_INTERVAL_MS, APP_VERSION } from '../js/config.js';
import { buildAdminOltChangeFingerprint } from '../js/domain/adminOlt.js';
import { buildSmartOltChangeFingerprint } from '../js/domain/smartOlt.js';
import {
  enablePushNotifications,
  getActivePushEndpoint,
  getPushState,
  initPushNotifications,
  notifyAdminOltChangesPush,
  notifyPush,
  notifySmartOltChangesPush,
  resetPushNotificationsState,
  serializePushSubscription,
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
    ['pushMobileHint', createMockElement('pushMobileHint')],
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
  it('defines ADMINOLT_POLL_INTERVAL_MS = 60000 and APP_VERSION = 75', () => {
    assert.equal(ADMINOLT_POLL_INTERVAL_MS, 60000);
    assert.equal(APP_VERSION, '75');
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

describe('Mobile Web Push & responsive PWA readiness', () => {
  beforeEach(resetEnv);

  it('awaits navigator.serviceWorker.ready, serializes getKey() buffers, and rotates mismatched VAPID keys', async () => {
    const fetchCalls = [];
    const oldKeyBytes = new Uint8Array(65).fill(0x01);
    oldKeyBytes[0] = 0x04;
    const newKeyBytes = new Uint8Array(65).fill(0x09);
    newKeyBytes[0] = 0x04;
    const newKeyB64 = Buffer.from(newKeyBytes)
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');

    const p256dhBuf = new Uint8Array(65).fill(0xab);
    p256dhBuf[0] = 0x04;
    const authBuf = new Uint8Array(16).fill(0xcd);

    let unsubscribedOld = false;
    const oldSub = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/old',
      options: { applicationServerKey: oldKeyBytes.buffer },
      unsubscribe: async () => {
        unsubscribedOld = true;
        return true;
      },
    };
    const newSub = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/mobile-1',
      getKey: (name) => (name === 'p256dh' ? p256dhBuf.buffer : authBuf.buffer),
    };

    const serialized = serializePushSubscription(newSub);
    assert.ok(serialized);
    assert.doesNotMatch(serialized.keys.p256dh, /[+/=]/);
    assert.doesNotMatch(serialized.keys.auth, /[+/=]/);

    const shownSw = [];
    const activeReg = {
      installing: null,
      waiting: null,
      active: { state: 'activated' },
      pushManager: {
        getSubscription: async () => oldSub,
        subscribe: async () => newSub,
      },
      showNotification: async (title, opts) => {
        shownSw.push({ title, opts });
      },
    };

    class MobileNotification {
      static permission = 'granted';
    }

    initPushNotifications({
      envOverrides: {
        Notification: MobileNotification,
        navigator: {
          serviceWorker: {
            register: async () => ({
              installing: { state: 'installing' },
              waiting: null,
              active: null,
            }),
            ready: Promise.resolve(activeReg),
            addEventListener: () => {},
          },
        },
        fetchImpl: async (url, opts) => {
          fetchCalls.push({ url, opts });
          if (url.startsWith('api/push/public-key')) {
            return {
              ok: true,
              status: 200,
              json: async () => ({ ok: true, configured: true, publicKey: newKeyB64 }),
            };
          }
          if (url === 'api/push/subscribe') {
            return { ok: true, status: 201, json: async () => ({ ok: true, subscribed: true }) };
          }
          throw new Error(`Unexpected fetch: ${url}`);
        },
      },
    });

    const state = await enablePushNotifications({ silent: true });
    assert.equal(unsubscribedOld, true);
    assert.equal(state.mode, 'web-push');
    assert.equal(getActivePushEndpoint(), 'https://fcm.googleapis.com/fcm/send/mobile-1');
    assert.ok(fetchCalls.some((c) => c.url === 'api/push/subscribe'));

    // On Android Chrome, new Notification() throws Illegal constructor; notifyPush uses SW showNotification
    assert.equal(await notifyPush({ title: 'NOC', body: 'Test móvil', tag: 'm1' }), true);
    assert.equal(shownSw.length, 1);
    assert.equal(shownSw[0].opts.icon, './icons/icon-192.png');
    assert.equal(shownSw[0].opts.badge, './icons/badge-96.png');
  });

  it('shows iOS Home Screen PWA guidance when Notification API is unavailable on iOS Safari tab, and HTTPS warning on insecure context', () => {
    initPushNotifications({
      envOverrides: {
        Notification: null,
        navigator: {
          userAgent:
            'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
          platform: 'iPhone',
          maxTouchPoints: 5,
        },
        window: {
          isSecureContext: true,
          matchMedia: () => ({ matches: false }),
        },
      },
    });

    const iosState = getPushState();
    assert.equal(iosState.requiresIosPwa, true);
    assert.equal(mockDoc.getElementById('pushStatusText').textContent, 'Instalar en Inicio (iOS)');
    assert.equal(mockDoc.getElementById('pushMobileHint').classList.contains('is-hidden'), false);
    assert.match(mockDoc.getElementById('pushMobileHint').textContent, /Añadir a pantalla de inicio/);

    resetEnv();
    initPushNotifications({
      envOverrides: {
        Notification: null,
        navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/126.0 Mobile' },
        window: { isSecureContext: false },
      },
    });

    const httpState = getPushState();
    assert.equal(httpState.requiresHttps, true);
    assert.equal(mockDoc.getElementById('pushStatusText').textContent, 'Requiere HTTPS');
    assert.equal(mockDoc.getElementById('pushMobileHint').classList.contains('is-hidden'), false);
  });

  it('verifies PWA icons, manifest, Service Worker pushsubscriptionchange, and mobile responsive CSS rules', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'manifest.webmanifest'), 'utf8')
    );
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);
    for (const iconRel of [
      'icons/favicon-32.png',
      'icons/icon-192.png',
      'icons/icon-512.png',
      'icons/apple-touch-icon.png',
      'icons/badge-96.png',
    ]) {
      const fullPath = path.join(process.cwd(), iconRel);
      assert.equal(fs.existsSync(fullPath), true, `Missing ${iconRel}`);
      const header = fs.readFileSync(fullPath).subarray(0, 4);
      assert.deepEqual([...header], [0x89, 0x50, 0x4e, 0x47]);
    }

    const swSource = fs.readFileSync(path.join(process.cwd(), 'sw.js'), 'utf8');
    assert.match(swSource, /pushsubscriptionchange/);
    assert.match(swSource, /icons\/icon-192\.png/);
    assert.match(swSource, /icons\/badge-96\.png/);
    assert.match(swSource, /vibrate/);

    const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
    assert.match(html, /apple-mobile-web-app-capable/);
    assert.match(html, /apple-touch-icon/);
    assert.match(html, /icons\/favicon-32\.png/);
    assert.match(html, /class="brand-logo" src="icons\/icon-192\.png"/);
    assert.doesNotMatch(html, /id="btnPushTest"/);
    assert.match(html, /id="pushMobileHint"/);

    const layoutCss = fs.readFileSync(path.join(process.cwd(), 'css/layout.css'), 'utf8');
    const componentsCss = fs.readFileSync(path.join(process.cwd(), 'css/components.css'), 'utf8');
    assert.match(layoutCss, /overflow-x:\s*clip/);
    assert.match(layoutCss, /100dvh/);
    assert.match(layoutCss, /env\(safe-area-inset-top/);
    assert.match(componentsCss, /\.notif-panel[\s\S]*position:\s*fixed/);
    assert.match(componentsCss, /font-size:\s*16px/);
    assert.match(componentsCss, /border-radius:\s*18px 18px 0 0/);
  });
});
