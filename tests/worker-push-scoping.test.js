import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createD1Mock } from './helpers/d1Mock.js';
import worker from '../worker/index.js';
import { base64UrlEncode } from '../worker/webPush.js';
import {
  buildDerivacionPushPayload,
  ensurePushTables,
  listPushSubscriptions,
  processAdminOltStatusChangesForPush,
  processNewNocOrdersForPush,
  processSmartOltStatusChangesForPush,
  sendDerivacionPushToTecnico,
  upsertPushSubscription,
} from '../worker/pushRepository.js';

function makeRequest(
  urlPath,
  { method = 'GET', body, token, origin = 'https://noc.example', userAgent = 'NOC-Test/1.0' } = {}
) {
  const headers = new Headers({
    Accept: 'application/json',
    'User-Agent': userAgent,
  });
  if (origin) headers.set('Origin', origin);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const init = { method, headers };
  if (body !== undefined) {
    headers.set('Content-Type', 'application/json');
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  return new Request(`https://registro-noc.workers.dev${urlPath}`, init);
}

function makeFakeSubscription(endpoint) {
  const p256dh = new Uint8Array(65);
  p256dh[0] = 0x04;
  p256dh[1] = 0x77;
  const auth = new Uint8Array(16).fill(0x88);
  return {
    endpoint,
    keys: {
      p256dh: base64UrlEncode(p256dh),
      auth: base64UrlEncode(auth),
    },
  };
}

function makeEnv(db, sentMessages) {
  return {
    DB: db,
    CORS_ALLOWED_ORIGINS: '*',
    AUTH_TOKEN_SECRET: 'push-scoping-test-secret',
    PUSH_SENDER: async (sub, payload) => {
      sentMessages.push({ endpoint: sub.endpoint, payload });
      return { ok: true, status: 201, expired: false };
    },
  };
}

async function loginAs(env, clave, scope = 'noc') {
  const res = await worker.fetch(
    makeRequest('/api/auth/login', {
      method: 'POST',
      body: { clave, scope },
    }),
    env
  );
  assert.equal(res.status, 200);
  return res.json();
}

async function seedUsersAndReport(env) {
  const adminLogin = await loginAs(env, 'wave2026', 'noc');
  const analistaLogin = await loginAs(env, 'wave123', 'noc');

  const resTechA = await worker.fetch(
    makeRequest('/api/usuarios', {
      method: 'POST',
      token: adminLogin.token,
      body: { nombre: 'Técnico A', rol: 'tecnico', area: 'Planta Externa', clave: 'techa-push-1' },
    }),
    env
  );
  assert.equal(resTechA.status, 201);
  const techA = (await resTechA.json()).data;

  const resTechB = await worker.fetch(
    makeRequest('/api/usuarios', {
      method: 'POST',
      token: adminLogin.token,
      body: { nombre: 'Técnico B', rol: 'tecnico', area: 'Empalme', clave: 'techb-push-2' },
    }),
    env
  );
  assert.equal(resTechB.status, 201);
  const techB = (await resTechB.json()).data;

  const techALogin = await loginAs(env, 'techa-push-1', 'tecnico');
  const techBLogin = await loginAs(env, 'techb-push-2', 'tecnico');

  const resReport = await worker.fetch(
    makeRequest('/api/registros', {
      method: 'POST',
      token: analistaLogin.token,
      body: {
        estado: 'INICIO',
        analista: 'David Moro',
        fecha: '2026-12-15',
        hora: '10:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        tarjeta: '2',
        pon: '8',
        cajaNap: 'NAP-12',
        usuarios: 18,
        ticket: 'TK-4001',
        observacion: 'Atenuación crítica en troncal',
      },
    }),
    env
  );
  assert.equal(resReport.status, 201);
  const report = await resReport.json();

  return {
    adminLogin,
    analistaLogin,
    techA,
    techB,
    techALogin,
    techBLogin,
    report,
  };
}

function makeSaeOrder(idOrden, nroOrden) {
  return {
    idOrden,
    nroOrden,
    nroContrato: 'WM001',
    cliente: 'Cliente Prueba',
    statusOrden: 'CREADA',
    tipoOrden: 'ORDEN DE SERVICIOS',
    detalleTipoOrden: 'SOPORTE',
    fechaOrden: '15/12/2026',
    fechaCompromiso: '15/12/2026',
    observacion: 'Revisión NOC',
    franquicia: 'WAVE MGTA',
    ciudad: 'PORLAMAR',
    sector: 'CENTRO',
    grupoTrabajo: 'Revisiones NOC',
    razon: '',
    tiempoAtencion: '24 horas',
    tiempoTranscurrido: '1 hora',
    sla: 'ok',
    slaLabel: 'Con tiempo',
    hasRejections: false,
  };
}

function makeAdminOltSnapshot(statusCode = 'online', statusLabel = 'Online') {
  return {
    olts: [
      {
        id: 10,
        key: 'olt:10',
        name: 'OLT1-PORLAMAR',
        statusCode,
        statusLabel,
        totalOnus: 100,
      },
    ],
    hubOnus: [],
    excludedCount: 0,
    fetchedAt: '2026-12-15T14:00:00.000Z',
    fromCache: false,
  };
}

function makeSmartOltSnapshot(statusCode = 'online', statusLabel = 'Online') {
  return {
    olts: [
      {
        id: 10,
        key: 'olt:10',
        name: 'OLT-TEST-1',
        statusCode,
        statusLabel,
      },
    ],
    hubs: [],
    sectoriales: [],
    sections: {
      partialLos: [],
      fullLos: [],
      powerFail: [],
      offline: [],
      signalVariations: [],
      vipAffected: [],
    },
  };
}

function loadServiceWorker({
  scope = 'https://noc.example/',
  openClients = [],
  fetchImpl = async () => ({ ok: false, status: 500, json: async () => ({}) }),
  newSubscription = null,
  enableCaches = true,
} = {}) {
  const swCode = fs.readFileSync(path.join(process.cwd(), 'sw.js'), 'utf8');
  const listeners = new Map();
  const openedWindows = [];
  const focusedClients = [];
  const postedMessages = [];
  const notificationsShown = [];
  const cacheStores = new Map();

  const cachesMock = {
    open: async (name) => {
      if (!cacheStores.has(name)) cacheStores.set(name, new Map());
      const store = cacheStores.get(name);
      return {
        match: async (key) => store.get(String(key)) || undefined,
        put: async (key, response) => {
          store.set(String(key), response);
        },
      };
    },
  };

  const selfMock = {
    location: { origin: new URL(scope).origin, href: scope },
    registration: {
      scope,
      showNotification: async (title, options) => {
        notificationsShown.push({ title, options });
      },
      pushManager: {
        subscribe: async () => newSubscription,
      },
    },
    navigator: {
      setAppBadge: async () => {},
      clearAppBadge: async () => {},
    },
    clients: {
      claim: async () => {},
      matchAll: async () => openClients,
      openWindow: async (url) => {
        openedWindows.push(url);
        const win = {
          url,
          postMessage: (msg) => postedMessages.push({ url, msg: JSON.parse(JSON.stringify(msg)) }),
        };
        return win;
      },
    },
    skipWaiting: () => {},
    addEventListener: (type, fn) => {
      listeners.set(type, fn);
    },
  };

  for (const client of openClients) {
    client._origFocus = client.focus;
    client.focus = async () => {
      focusedClients.push(client.url);
      if (client._origFocus) return client._origFocus();
    };
    client.postMessage = (msg) => {
      postedMessages.push({ url: client.url, msg: JSON.parse(JSON.stringify(msg)) });
    };
  }

  const contextGlobals = {
    self: selfMock,
    URL,
    Promise,
    Uint8Array,
    Date,
    String,
    Number,
    Boolean,
    Object,
    Array,
    Response,
    encodeURIComponent,
    fetch: fetchImpl,
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
  };
  if (enableCaches) {
    contextGlobals.caches = cachesMock;
  }

  const context = vm.createContext(contextGlobals);
  vm.runInContext(swCode, context, { filename: 'sw.js' });

  return {
    context,
    listeners,
    openedWindows,
    focusedClients,
    postedMessages,
    notificationsShown,
    cacheStores,
    resolveNotificationTargetUrl: context.resolveNotificationTargetUrl,
    async dispatchMessage(data) {
      const handler = listeners.get('message');
      assert.equal(typeof handler, 'function', 'message handler must be registered');
      let pending = Promise.resolve();
      handler({
        data,
        waitUntil: (p) => {
          pending = Promise.resolve(p);
        },
      });
      await pending;
    },
    async dispatchPush(payload) {
      const handler = listeners.get('push');
      assert.equal(typeof handler, 'function', 'push handler must be registered');
      let pending = Promise.resolve();
      handler({
        data: {
          json: () => payload,
          text: () => JSON.stringify(payload),
        },
        waitUntil: (p) => {
          pending = Promise.resolve(p);
        },
      });
      await pending;
    },
    async dispatchPushSubscriptionChange({ oldEndpoint = '', applicationServerKey = new Uint8Array([1, 2, 3]) } = {}) {
      const handler = listeners.get('pushsubscriptionchange');
      assert.equal(typeof handler, 'function', 'pushsubscriptionchange handler must be registered');
      let pending = Promise.resolve();
      handler({
        oldSubscription: {
          endpoint: oldEndpoint,
          options: { applicationServerKey },
        },
        waitUntil: (p) => {
          pending = Promise.resolve(p);
        },
      });
      await pending;
    },
    async dispatchNotificationClick(data) {
      const handler = listeners.get('notificationclick');
      assert.equal(typeof handler, 'function', 'notificationclick handler must be registered');
      let pending = Promise.resolve();
      let closed = false;
      handler({
        notification: {
          data,
          close: () => {
            closed = true;
          },
        },
        waitUntil: (p) => {
          pending = Promise.resolve(p);
        },
      });
      await pending;
      return { closed };
    },
  };
}

describe('Scoped Web Push notifications (NOC vs Técnico)', () => {
  it('isolates NOC alerts (SAE, AdminOLT, SmartOLT) from technician endpoints and sends derivacion push only to target technician', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const sentMessages = [];
    const env = makeEnv(db, sentMessages);

    try {
      const { analistaLogin, techA, techB, techALogin, techBLogin, report } =
        await seedUsersAndReport(env);

      const nocEndpoint = 'https://push.example/sub/noc-1';
      const techAEndpoint = 'https://push.example/sub/tech-a';
      const techBEndpoint = 'https://push.example/sub/tech-b';

      const subNocRes = await worker.fetch(
        makeRequest('/api/push/subscribe', {
          method: 'POST',
          token: analistaLogin.token,
          body: makeFakeSubscription(nocEndpoint),
        }),
        env
      );
      assert.equal(subNocRes.status, 201);
      assert.equal((await subNocRes.json()).role, 'noc');

      const subTechARes = await worker.fetch(
        makeRequest('/api/push/subscribe', {
          method: 'POST',
          token: techALogin.token,
          body: makeFakeSubscription(techAEndpoint),
        }),
        env
      );
      assert.equal(subTechARes.status, 201);
      const subTechAJson = await subTechARes.json();
      assert.equal(subTechAJson.role, 'tecnico');
      assert.equal(subTechAJson.userId, techA.id);

      const subTechBRes = await worker.fetch(
        makeRequest('/api/push/subscribe', {
          method: 'POST',
          token: techBLogin.token,
          body: makeFakeSubscription(techBEndpoint),
        }),
        env
      );
      assert.equal(subTechBRes.status, 201);
      const subTechBJson = await subTechBRes.json();
      assert.equal(subTechBJson.role, 'tecnico');
      assert.equal(subTechBJson.userId, techB.id);

      // 1) SAE Plus push -> ONLY NOC endpoint
      await processNewNocOrdersForPush(db, env, [makeSaeOrder('ORD-1', 'WM1')]);
      assert.equal(sentMessages.length, 0); // baseline
      await processNewNocOrdersForPush(db, env, [
        makeSaeOrder('ORD-2', 'WM2'),
        makeSaeOrder('ORD-1', 'WM1'),
      ]);
      assert.equal(sentMessages.length, 1);
      assert.equal(sentMessages[0].endpoint, nocEndpoint);
      assert.equal(sentMessages[0].payload.data.type, 'noc-order');

      // 2) AdminOLT push -> ONLY NOC endpoint
      sentMessages.length = 0;
      await processAdminOltStatusChangesForPush(db, env, makeAdminOltSnapshot('online', 'Online'));
      await processAdminOltStatusChangesForPush(db, env, makeAdminOltSnapshot('offline', 'Offline'));
      assert.equal(sentMessages.length, 1);
      assert.equal(sentMessages[0].endpoint, nocEndpoint);
      assert.equal(sentMessages[0].payload.data.type, 'adminolt');

      // 3) SmartOLT push -> ONLY NOC endpoint
      sentMessages.length = 0;
      await processSmartOltStatusChangesForPush(db, env, makeSmartOltSnapshot('online', 'Online'));
      await processSmartOltStatusChangesForPush(db, env, makeSmartOltSnapshot('offline', 'Offline'));
      assert.equal(sentMessages.length, 1);
      assert.equal(sentMessages[0].endpoint, nocEndpoint);
      assert.equal(sentMessages[0].payload.data.type, 'smartolt');

      // 4) POST /api/derivaciones to Technician A -> ONLY Technician A endpoint
      sentMessages.length = 0;
      const waited = [];
      const derivRes = await worker.fetch(
        makeRequest('/api/derivaciones', {
          method: 'POST',
          token: analistaLogin.token,
          body: {
            corr: report.corr,
            tecnicoUsuarioId: techA.id,
            observacionDerivacion: 'Verificar empalme en NAP-12',
          },
        }),
        env,
        { waitUntil: (p) => waited.push(p) }
      );
      await Promise.all(waited);

      assert.equal(derivRes.status, 201);
      const derivJson = await derivRes.json();
      const derivacionId = derivJson.data.id;

      assert.equal(sentMessages.length, 1);
      assert.equal(sentMessages[0].endpoint, techAEndpoint);
      assert.equal(sentMessages[0].payload.data.type, 'derivacion');
      assert.equal(sentMessages[0].payload.data.derivacionId, derivacionId);
      assert.equal(sentMessages[0].payload.data.url, `/tecnicos#derivacion=${derivacionId}`);
      assert.equal(sentMessages[0].payload.url, `/tecnicos#derivacion=${derivacionId}`);
      assert.match(sentMessages[0].payload.title, /Nuevo reporte remitido/);
      assert.match(sentMessages[0].payload.body, /Avería de Red/);
    } finally {
      close();
    }
  });

  it('overwrites (role, user_id) when re-subscribing the same endpoint across sessions and stops NOC alerts reaching that device', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const sentMessages = [];
    const env = makeEnv(db, sentMessages);

    try {
      const { analistaLogin, techA, techALogin } = await seedUsersAndReport(env);
      const sharedEndpoint = 'https://push.example/sub/shared-device';

      // Initially subscribed as NOC analyst
      const firstSub = await worker.fetch(
        makeRequest('/api/push/subscribe', {
          method: 'POST',
          token: analistaLogin.token,
          body: makeFakeSubscription(sharedEndpoint),
        }),
        env
      );
      assert.equal(firstSub.status, 201);

      let row = await db
        .prepare('SELECT role, user_id FROM push_subscriptions WHERE endpoint = ?')
        .bind(sharedEndpoint)
        .first();
      assert.equal(row.role, 'noc');
      assert.equal(row.user_id, analistaLogin.user.id);

      // Re-subscribe same endpoint as Technician A
      const secondSub = await worker.fetch(
        makeRequest('/api/push/subscribe', {
          method: 'POST',
          token: techALogin.token,
          body: makeFakeSubscription(sharedEndpoint),
        }),
        env
      );
      assert.equal(secondSub.status, 201);

      row = await db
        .prepare('SELECT role, user_id FROM push_subscriptions WHERE endpoint = ?')
        .bind(sharedEndpoint)
        .first();
      assert.equal(row.role, 'tecnico');
      assert.equal(row.user_id, techA.id);

      // Subsequent NOC alerts must NOT reach sharedEndpoint
      await processNewNocOrdersForPush(db, env, [makeSaeOrder('ORD-10', 'WM10')]);
      await processNewNocOrdersForPush(db, env, [
        makeSaeOrder('ORD-11', 'WM11'),
        makeSaeOrder('ORD-10', 'WM10'),
      ]);
      assert.equal(sentMessages.length, 0);
    } finally {
      close();
    }
  });

  it('ignores spoofed role or userId in POST /api/push/subscribe body and enforces session identity', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const sentMessages = [];
    const env = makeEnv(db, sentMessages);

    try {
      const { techA, techALogin } = await seedUsersAndReport(env);
      const endpoint = 'https://push.example/sub/spoof-attempt';

      const res = await worker.fetch(
        makeRequest('/api/push/subscribe', {
          method: 'POST',
          token: techALogin.token,
          body: {
            ...makeFakeSubscription(endpoint),
            role: 'noc',
            userId: 999,
            user_id: 1,
          },
        }),
        env
      );
      assert.equal(res.status, 201);
      const json = await res.json();
      assert.equal(json.role, 'tecnico');
      assert.equal(json.userId, techA.id);

      const stored = await db
        .prepare('SELECT role, user_id FROM push_subscriptions WHERE endpoint = ?')
        .bind(endpoint)
        .first();
      assert.equal(stored.role, 'tecnico');
      assert.equal(stored.user_id, techA.id);
    } finally {
      close();
    }
  });

  it('supports listPushSubscriptions filtering, ensurePushTables migration on legacy tables, and skipped sendDerivacionPushToTecnico', async () => {
    const { db, close } = createD1Mock({ applyMigrations: false, applySeeds: false });
    try {
      // Simulate pre-0009 push_subscriptions table without user_id / role
      await db
        .prepare(
          'CREATE TABLE push_subscriptions (' +
            'id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
            'endpoint TEXT NOT NULL UNIQUE, ' +
            'p256dh TEXT NOT NULL, ' +
            'auth TEXT NOT NULL, ' +
            'user_agent TEXT DEFAULT NULL, ' +
            'created_at TEXT NOT NULL, ' +
            'updated_at TEXT NOT NULL' +
            ')'
        )
        .run();

      await ensurePushTables(db);
      const info = await db.prepare('PRAGMA table_info(push_subscriptions)').all();
      const colNames = info.results.map((c) => c.name);
      assert.ok(colNames.includes('user_id'));
      assert.ok(colNames.includes('role'));

      await upsertPushSubscription(db, makeFakeSubscription('https://push.example/sub/n1'), 'UA', {
        role: 'invalid-role',
        userId: -5,
      });
      await upsertPushSubscription(db, makeFakeSubscription('https://push.example/sub/t1'), 'UA', {
        role: 'tecnico',
        userId: 10,
      });
      await upsertPushSubscription(db, makeFakeSubscription('https://push.example/sub/t2'), 'UA', {
        role: 'tecnico',
        userId: 20,
      });

      const all = await listPushSubscriptions(db);
      assert.equal(all.length, 3);
      const nocOnly = await listPushSubscriptions(db, { role: 'noc' });
      assert.deepEqual(
        nocOnly.map((s) => s.endpoint),
        ['https://push.example/sub/n1']
      );
      const tech10 = await listPushSubscriptions(db, { role: 'tecnico', userId: 10 });
      assert.deepEqual(
        tech10.map((s) => s.endpoint),
        ['https://push.example/sub/t1']
      );

      const skippedNoTech = await sendDerivacionPushToTecnico(db, { PUSH_SENDER: async () => ({ ok: true }) }, {});
      assert.equal(skippedNoTech.skipped, true);
      assert.equal(skippedNoTech.sent, 0);

      const skippedNoPush = await sendDerivacionPushToTecnico(db, {}, { id: 1, tecnicoUsuarioId: 10 });
      assert.equal(skippedNoPush.skipped, true);
      assert.equal(skippedNoPush.sent, 0);

      const fallbackPayload = buildDerivacionPushPayload({});
      assert.equal(fallbackPayload.url, '/tecnicos');
      assert.equal(fallbackPayload.data.url, '/tecnicos');
      assert.equal(fallbackPayload.data.type, 'derivacion');
    } finally {
      close();
    }
  });

  it('routes notificationclick in sw.js between /tecnicos and NOC tabs without cross-focusing', async () => {
    // Case A: only "/" NOC tab is open, user clicks derivacion push -> must NOT focus "/" and must openWindow("/tecnicos#derivacion=42")
    const swOnlyNocOpen = loadServiceWorker({
      scope: 'https://noc.example/',
      openClients: [{ url: 'https://noc.example/#open=noc' }],
    });
    assert.equal(
      swOnlyNocOpen.resolveNotificationTargetUrl('/tecnicos#derivacion=42'),
      'https://noc.example/tecnicos#derivacion=42'
    );
    assert.equal(
      swOnlyNocOpen.resolveNotificationTargetUrl('/#open=noc'),
      'https://noc.example/#open=noc'
    );

    const clickResA = await swOnlyNocOpen.dispatchNotificationClick({
      type: 'derivacion',
      derivacionId: 42,
      url: '/tecnicos#derivacion=42',
    });
    assert.equal(clickResA.closed, true);
    assert.deepEqual(swOnlyNocOpen.focusedClients, []);
    assert.deepEqual(swOnlyNocOpen.openedWindows, ['https://noc.example/tecnicos#derivacion=42']);

    // Case B: both "/" and "/tecnicos" are open, derivacion click focuses "/tecnicos"
    const swBothOpen = loadServiceWorker({
      scope: 'https://noc.example/',
      openClients: [
        { url: 'https://noc.example/' },
        { url: 'https://noc.example/tecnicos' },
      ],
    });
    await swBothOpen.dispatchNotificationClick({
      type: 'derivacion',
      derivacionId: 42,
      url: '/tecnicos#derivacion=42',
    });
    assert.deepEqual(swBothOpen.focusedClients, ['https://noc.example/tecnicos']);
    assert.deepEqual(swBothOpen.openedWindows, []);

    // Case C: only "/tecnicos" is open, NOC alert click must NOT focus "/tecnicos" and opens "/#open=noc"
    const swOnlyTechOpen = loadServiceWorker({
      scope: 'https://noc.example/',
      openClients: [{ url: 'https://noc.example/tecnicos' }],
    });
    await swOnlyTechOpen.dispatchNotificationClick({
      type: 'noc-order',
      orderId: 'ORD-1',
      url: '/#open=noc&order=ORD-1',
    });
    assert.deepEqual(swOnlyTechOpen.focusedClients, []);
    assert.deepEqual(swOnlyTechOpen.openedWindows, ['https://noc.example/#open=noc&order=ORD-1']);

    // Case D: derivacion notification without data.url defaults to /tecnicos
    const swMissingUrl = loadServiceWorker({
      scope: 'https://noc.example/',
      openClients: [{ url: 'https://noc.example/' }],
    });
    await swMissingUrl.dispatchNotificationClick({
      type: 'derivacion',
      derivacionId: 5,
    });
    assert.deepEqual(swMissingUrl.focusedClients, []);
    assert.deepEqual(swMissingUrl.openedWindows, ['https://noc.example/tecnicos']);
  });

  it('rejects unauthenticated POST /api/push/subscribe for an existing technician endpoint with 401 and rejects analista role spoofing', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const sentMessages = [];
    const env = makeEnv(db, sentMessages);

    try {
      const { analistaLogin, techA, techALogin } = await seedUsersAndReport(env);
      const techEndpoint = 'https://push.example/sub/tech-protected';
      const subPayload = makeFakeSubscription(techEndpoint);

      const techSubRes = await worker.fetch(
        makeRequest('/api/push/subscribe', {
          method: 'POST',
          token: techALogin.token,
          body: subPayload,
        }),
        env
      );
      assert.equal(techSubRes.status, 201);

      // Unauthenticated call (e.g. background sw pushsubscriptionchange) must return 401 and preserve technician binding
      const unauthRes = await worker.fetch(
        makeRequest('/api/push/subscribe', {
          method: 'POST',
          body: subPayload,
        }),
        env
      );
      assert.equal(unauthRes.status, 401);
      const unauthJson = await unauthRes.json();
      assert.equal(unauthJson.code, 'UNAUTHORIZED');

      const storedTech = await db
        .prepare('SELECT role, user_id FROM push_subscriptions WHERE endpoint = ?')
        .bind(techEndpoint)
        .first();
      assert.equal(storedTech.role, 'tecnico');
      assert.equal(storedTech.user_id, techA.id);

      // Analista cannot spoof role: 'tecnico'
      const analistaEndpoint = 'https://push.example/sub/analista-spoof';
      const spoofRes = await worker.fetch(
        makeRequest('/api/push/subscribe', {
          method: 'POST',
          token: analistaLogin.token,
          body: {
            ...makeFakeSubscription(analistaEndpoint),
            role: 'tecnico',
            userId: techA.id,
          },
        }),
        env
      );
      assert.equal(spoofRes.status, 201);
      const spoofJson = await spoofRes.json();
      assert.equal(spoofJson.role, 'noc');
      assert.equal(spoofJson.userId, analistaLogin.user.id);

      const storedAnalista = await db
        .prepare('SELECT role, user_id FROM push_subscriptions WHERE endpoint = ?')
        .bind(analistaEndpoint)
        .first();
      assert.equal(storedAnalista.role, 'noc');
      assert.equal(storedAnalista.user_id, analistaLogin.user.id);
    } finally {
      close();
    }
  });

  it('fails closed in listPushSubscriptions and validates positive derivacionId in buildDerivacionPushPayload', async () => {
    const { db, close } = createD1Mock({ applyMigrations: false, applySeeds: false });
    try {
      await ensurePushTables(db);
      await upsertPushSubscription(db, makeFakeSubscription('https://push.example/sub/n1'), 'UA', {
        role: 'noc',
        userId: null,
      });
      await upsertPushSubscription(db, makeFakeSubscription('https://push.example/sub/t1'), 'UA', {
        role: 'tecnico',
        userId: 10,
      });

      assert.deepEqual(await listPushSubscriptions(db, { role: 'tecnico', userId: -1 }), []);
      assert.deepEqual(await listPushSubscriptions(db, { role: 'tecnico', userId: 0 }), []);
      assert.deepEqual(await listPushSubscriptions(db, { role: 'tecnico', userId: 'abc' }), []);
      assert.deepEqual(await listPushSubscriptions(db, { role: 'tecnico', userId: [1] }), []);
      assert.deepEqual(await listPushSubscriptions(db, { role: 'invalid' }), []);
      assert.deepEqual(await listPushSubscriptions(db, { role: 'admin' }), []);

      for (const badId of [0, '0', -3, 'abc', null, undefined, '']) {
        const payload = buildDerivacionPushPayload({ id: badId });
        assert.equal(payload.url, '/tecnicos');
        assert.equal(payload.data.url, '/tecnicos');
      }

      const validPayload = buildDerivacionPushPayload({ id: 42, idEvento: 'FINALIZACION-00042' });
      assert.equal(validPayload.url, '/tecnicos#derivacion=42');
      assert.equal(validPayload.data.url, '/tecnicos#derivacion=42');
      assert.equal(validPayload.data.derivacionId, 42);
    } finally {
      close();
    }
  });

  it('isolates NOC_PUSH_RECEIVED in sw.js push events and guards pushsubscriptionchange for technician mode and failed subscribes', async () => {
    // 1) push event isolates NOC_PUSH_RECEIVED between "/" and "/tecnicos"
    const swPush = loadServiceWorker({
      scope: 'https://noc.example/',
      openClients: [
        { url: 'https://noc.example/' },
        { url: 'https://noc.example/tecnicos.html' },
      ],
    });

    await swPush.dispatchPush({
      title: 'Nuevo reporte remitido · FINALIZACION-00010',
      body: 'Avería de Red',
      data: { type: 'derivacion', derivacionId: 10, url: '/tecnicos#derivacion=10' },
    });
    assert.deepEqual(swPush.postedMessages, [
      {
        url: 'https://noc.example/tecnicos.html',
        msg: {
          type: 'NOC_PUSH_RECEIVED',
          data: { type: 'derivacion', derivacionId: 10, url: '/tecnicos#derivacion=10' },
        },
      },
    ]);

    swPush.postedMessages.length = 0;
    await swPush.dispatchPush({
      title: 'Nueva orden SAE',
      body: 'Orden 1',
      data: { type: 'noc-order', orderId: 'ORD-1', url: '/#open=noc' },
    });
    assert.deepEqual(swPush.postedMessages, [
      {
        url: 'https://noc.example/',
        msg: {
          type: 'NOC_PUSH_RECEIVED',
          data: { type: 'noc-order', orderId: 'ORD-1', url: '/#open=noc' },
        },
      },
    ]);

    // 2) pushsubscriptionchange in stored technician scope must NOT call /api/push/subscribe or /api/push/unsubscribe
    const techFetchCalls = [];
    const subFixture = makeFakeSubscription('https://push.example/sub/new-tech');
    const swTechChange = loadServiceWorker({
      scope: 'https://noc.example/',
      openClients: [{ url: 'https://noc.example/tecnicos' }],
      newSubscription: { toJSON: () => subFixture, endpoint: subFixture.endpoint },
      fetchImpl: async (url, opts) => {
        techFetchCalls.push({ url, method: opts?.method });
        return { ok: true, status: 200, json: async () => ({}) };
      },
    });
    await swTechChange.dispatchMessage({ type: 'NOC_PUSH_SET_SCOPE', scope: 'tecnico' });
    await swTechChange.dispatchPushSubscriptionChange({
      oldEndpoint: 'https://push.example/sub/old-tech',
    });
    assert.deepEqual(techFetchCalls, []);
    assert.deepEqual(swTechChange.postedMessages, [
      {
        url: 'https://noc.example/tecnicos',
        msg: { type: 'NOC_PUSH_SUBSCRIPTION_CHANGED' },
      },
    ]);

    // 3) pushsubscriptionchange in NOC mode when POST /api/push/subscribe returns non-2xx must NOT call /api/push/unsubscribe
    const nocFetchCalls = [];
    const subNocFixture = makeFakeSubscription('https://push.example/sub/new-noc');
    const swFailedSub = loadServiceWorker({
      scope: 'https://noc.example/',
      openClients: [{ url: 'https://noc.example/' }],
      newSubscription: { toJSON: () => subNocFixture, endpoint: subNocFixture.endpoint },
      fetchImpl: async (url, opts) => {
        nocFetchCalls.push({ url, method: opts?.method });
        if (String(url).includes('/api/push/subscribe')) {
          return { ok: false, status: 401, json: async () => ({ ok: false }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      },
    });
    await swFailedSub.dispatchPushSubscriptionChange({
      oldEndpoint: 'https://push.example/sub/old-noc',
    });
    assert.equal(nocFetchCalls.length, 1);
    assert.match(nocFetchCalls[0].url, /\/api\/push\/subscribe$/);
  });

  it('pushes new remissions to all department technicians and pushes Operaciones updates exclusively to NOC', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const sentMessages = [];
    const env = makeEnv(db, sentMessages);

    try {
      const seeded = await seedUsersAndReport(env);

      // Add Tech A2 in the same department ('Planta Externa') as Tech A
      const resTechA2 = await worker.fetch(
        makeRequest('/api/usuarios', {
          method: 'POST',
          token: seeded.adminLogin.token,
          body: {
            nombre: 'Técnico A2',
            rol: 'tecnico',
            area: 'Planta Externa',
            clave: 'techa2-push-1',
          },
        }),
        env
      );
      assert.equal(resTechA2.status, 201);
      const techA2Login = await loginAs(env, 'techa2-push-1', 'tecnico');

      const nocSub = makeFakeSubscription('https://push.example/sub/noc-ops');
      const techASub = makeFakeSubscription('https://push.example/sub/techa-dept');
      const techA2Sub = makeFakeSubscription('https://push.example/sub/techa2-dept');
      const techBSub = makeFakeSubscription('https://push.example/sub/techb-other');

      await worker.fetch(
        makeRequest('/api/push/subscribe', {
          method: 'POST',
          token: seeded.analistaLogin.token,
          body: nocSub,
        }),
        env
      );
      await worker.fetch(
        makeRequest('/api/push/subscribe', {
          method: 'POST',
          token: seeded.techALogin.token,
          body: techASub,
        }),
        env
      );
      await worker.fetch(
        makeRequest('/api/push/subscribe', {
          method: 'POST',
          token: techA2Login.token,
          body: techA2Sub,
        }),
        env
      );
      await worker.fetch(
        makeRequest('/api/push/subscribe', {
          method: 'POST',
          token: seeded.techBLogin.token,
          body: techBSub,
        }),
        env
      );

      // 1) NOC remits to Tech A -> both Tech A and Tech A2 (same department) receive push, NOT Tech B or NOC
      sentMessages.length = 0;
      const remitRes = await worker.fetch(
        makeRequest('/api/derivaciones', {
          method: 'POST',
          token: seeded.analistaLogin.token,
          body: {
            corr: seeded.report.corr,
            tecnicoUsuarioId: seeded.techA.id,
            observacionDerivacion: 'Atender corte en troncal',
          },
        }),
        env
      );
      assert.equal(remitRes.status, 201);
      const deriv = (await remitRes.json()).data;

      const deptEndpoints = sentMessages.map((m) => m.endpoint).sort();
      assert.deepEqual(deptEndpoints, [techA2Sub.endpoint, techASub.endpoint].sort());

      // 2) Tech A2 marks recibida + comment -> ONLY NOC subscription receives push (data.type = 'derivacion-noc')
      sentMessages.length = 0;
      const patchRes = await worker.fetch(
        makeRequest(`/api/tecnico/derivaciones/${deriv.id}`, {
          method: 'PATCH',
          token: techA2Login.token,
          body: { recibido: true, observacionArea: 'Saliendo al sitio' },
        }),
        env
      );
      assert.equal(patchRes.status, 200);
      assert.equal(sentMessages.length, 1);
      assert.equal(sentMessages[0].endpoint, nocSub.endpoint);
      assert.equal(sentMessages[0].payload.data.type, 'derivacion-noc');
      assert.equal(sentMessages[0].payload.data.derivacionId, deriv.id);
      assert.match(sentMessages[0].payload.title, /Operaciones recibió/);
      assert.match(sentMessages[0].payload.body, /Técnico A2/);

      // 3) sw.js routes derivacion-noc strictly to NOC window (not /tecnicos)
      const swNoc = loadServiceWorker({
        scope: 'https://noc.example/',
        openClients: [
          { url: 'https://noc.example/' },
          { url: 'https://noc.example/tecnicos.html' },
        ],
      });
      await swNoc.dispatchPush(sentMessages[0].payload);
      assert.deepEqual(swNoc.postedMessages, [
        {
          url: 'https://noc.example/',
          msg: {
            type: 'NOC_PUSH_RECEIVED',
            data: sentMessages[0].payload.data,
          },
        },
      ]);
    } finally {
      close();
    }
  });
});
