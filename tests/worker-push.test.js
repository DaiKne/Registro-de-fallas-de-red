import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createD1Mock } from './helpers/d1Mock.js';
import worker from '../worker/index.js';
import { base64UrlEncode, generateVapidKeyPair } from '../worker/webPush.js';

function makeRequest(urlPath, { method = 'GET', body, origin = 'https://noc.example' } = {}) {
  const headers = new Headers({ Accept: 'application/json', 'User-Agent': 'NOC-Test/1.0' });
  if (origin) headers.set('Origin', origin);
  const init = { method, headers };
  if (body !== undefined) {
    headers.set('Content-Type', 'application/json');
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  return new Request(`https://registro-noc.workers.dev${urlPath}`, init);
}

function makeFakeSubscription(endpoint = 'https://push.example/sub/1') {
  const p256dh = new Uint8Array(65);
  p256dh[0] = 0x04;
  p256dh[1] = 0x11;
  const auth = new Uint8Array(16).fill(0x22);
  return {
    endpoint,
    keys: {
      p256dh: base64UrlEncode(p256dh),
      auth: base64UrlEncode(auth),
    },
  };
}

describe('worker Push endpoints and automatic notifications', () => {
  it('exposes /api/push/public-key and manages subscribe/unsubscribe validation and persistence', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const vapid = await generateVapidKeyPair();

    try {
      // Unconfigured VAPID
      const unconfRes = await worker.fetch(makeRequest('/api/push/public-key'), {
        DB: db,
        CORS_ALLOWED_ORIGINS: '*',
      });
      assert.equal(unconfRes.status, 200);
      assert.deepEqual(await unconfRes.json(), { ok: true, configured: false, publicKey: '' });

      // Configured VAPID
      const confEnv = {
        DB: db,
        CORS_ALLOWED_ORIGINS: '*',
        VAPID_PUBLIC_KEY: vapid.publicKey,
        VAPID_PRIVATE_KEY: vapid.privateKey,
      };
      const confRes = await worker.fetch(makeRequest('/api/push/public-key'), confEnv);
      assert.equal(confRes.status, 200);
      assert.deepEqual(await confRes.json(), {
        ok: true,
        configured: true,
        publicKey: vapid.publicKey,
      });

      // Invalid subscription rejected with 400
      const badSubRes = await worker.fetch(
        makeRequest('/api/push/subscribe', {
          method: 'POST',
          body: { endpoint: 'http://insecure.example/sub', keys: { p256dh: 'bad', auth: 'bad' } },
        }),
        confEnv
      );
      assert.equal(badSubRes.status, 400);
      assert.equal((await badSubRes.json()).code, 'INVALID_PUSH_SUBSCRIPTION');

      // Valid subscribe + upsert
      const sub1 = makeFakeSubscription('https://push.example/sub/1');
      const subRes = await worker.fetch(
        makeRequest('/api/push/subscribe', { method: 'POST', body: sub1 }),
        confEnv
      );
      assert.equal(subRes.status, 201);
      assert.equal((await subRes.json()).subscribed, true);

      // Unsubscribe removes subscription
      const unsubRes = await worker.fetch(
        makeRequest('/api/push/unsubscribe', {
          method: 'POST',
          body: { endpoint: sub1.endpoint },
        }),
        confEnv
      );
      assert.equal(unsubRes.status, 200);
      assert.deepEqual(await unsubRes.json(), { ok: true, unsubscribed: true, deleted: true });
    } finally {
      close();
    }
  });

  it('does NOT broadcast Web Push on INICIO, ACTUALIZACION, or FINALIZACION registros', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const sentMessages = [];
    const env = {
      DB: db,
      CORS_ALLOWED_ORIGINS: '*',
      PUSH_SENDER: async (sub, payload) => {
        sentMessages.push({ endpoint: sub.endpoint, payload });
        return { ok: true, status: 201, expired: false };
      },
    };

    try {
      const subOther = makeFakeSubscription('https://push.example/sub/other');
      const subRes = await worker.fetch(
        makeRequest('/api/push/subscribe', { method: 'POST', body: subOther }),
        env
      );
      assert.equal(subRes.status, 201);

      const inicioRes = await worker.fetch(
        makeRequest('/api/registros', {
          method: 'POST',
          body: {
            estado: 'INICIO',
            analista: 'David Moro',
            fecha: '2026-12-12',
            hora: '09:30',
            tipoFalla: 'Avería de Red',
            olt: 'HUB-CARUPANO',
            observacion: 'Corte en troncal',
            clientUid: 'push-uid-inicio',
          },
        }),
        env
      );
      assert.equal(inicioRes.status, 201);
      const inicioJson = await inicioRes.json();

      const updateRes = await worker.fetch(
        makeRequest('/api/registros', {
          method: 'POST',
          body: {
            id: inicioJson.id,
            estado: 'ACTUALIZACION',
            analista: 'David Moro',
            fecha: '2026-12-12',
            hora: '09:30',
            horaAccion: '10:00',
            tipoFalla: 'Avería de Red',
            olt: 'HUB-CARUPANO',
            observacion: 'Cuadrilla en sitio',
            clientUid: 'push-uid-upd',
          },
        }),
        env
      );
      assert.equal(updateRes.status, 201);

      const finalRes = await worker.fetch(
        makeRequest('/api/registros', {
          method: 'POST',
          body: {
            id: inicioJson.id,
            estado: 'FINALIZACION',
            analista: 'David Moro',
            fecha: '2026-12-12',
            hora: '09:30',
            horaAccion: '10:30',
            tipoFalla: 'Avería de Red',
            olt: 'HUB-CARUPANO',
            observacion: 'Restablecido',
            clientUid: 'push-uid-fin',
          },
        }),
        env
      );
      assert.equal(finalRes.status, 201);
      assert.equal(sentMessages.length, 0);
    } finally {
      close();
    }
  });

  it('initializes baseline on first SAE poll, pushes on subsequent new scoped orders, and prunes 410 endpoints', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const sentMessages = [];

    let orders = [
      {
        idOrden: 'ORD-100',
        nroOrden: 'WM100',
        nroContrato: 'WM001',
        cliente: 'Cliente Uno',
        statusOrden: 'CREADA',
        tipoOrden: 'ORDEN DE SERVICIOS',
        detalleTipoOrden: 'SOPORTE',
        fechaOrden: '12/12/2026',
        fechaCompromiso: '12/12/2026',
        observacion: 'Revisión inicial',
        franquicia: 'WAVE MGTA',
        ciudad: 'PORLAMAR',
        sector: 'CENTRO',
        grupoTrabajo: 'Soporte nivel 2',
        razon: '',
        tiempoAtencion: '24 horas',
        tiempoTranscurrido: '1 hora',
        sla: 'ok',
        slaLabel: 'Con tiempo',
        hasRejections: false,
      },
    ];

    const env = {
      DB: db,
      CORS_ALLOWED_ORIGINS: '*',
      PUSH_SENDER: async (sub, payload) => {
        sentMessages.push({ endpoint: sub.endpoint, payload });
        if (sub.endpoint.endsWith('/gone')) {
          return { ok: false, status: 410, expired: true };
        }
        return { ok: true, status: 201, expired: false };
      },
      SAE_CLIENT: {
        async keepAlive() {
          return { ok: true };
        },
        async fetchAsignarImprimirOrdenes() {
          return {
            orders,
            totalCount: orders.length,
            returnedCount: orders.length,
            truncated: false,
            fetchedAt: '2026-12-12T13:00:00.000Z',
            fromCache: false,
          };
        },
      },
    };

    try {
      const sub = makeFakeSubscription('https://push.example/sub/noc1');
      const subGone = makeFakeSubscription('https://push.example/sub/gone');
      await worker.fetch(makeRequest('/api/push/subscribe', { method: 'POST', body: sub }), env);
      await worker.fetch(makeRequest('/api/push/subscribe', { method: 'POST', body: subGone }), env);

      // 1) Initial GET /api/noc/ordenes initializes baseline without spamming
      const firstRes = await worker.fetch(makeRequest('/api/noc/ordenes'), env);
      assert.equal(firstRes.status, 200);
      assert.equal(sentMessages.length, 0);

      // 2) Add 1 excluded order (Operaciones) and 1 scoped NOC order -> pushes only for scoped order
      orders = [
        {
          ...orders[0],
          idOrden: 'ORD-EXC',
          nroOrden: 'WM999',
          grupoTrabajo: 'Operaciones',
          observacion: 'SOPORTE L1 Y L2 (NOC)',
        },
        {
          ...orders[0],
          idOrden: 'ORD-101',
          nroOrden: 'WM101',
          cliente: 'Cliente Dos',
          grupoTrabajo: 'Revisiones NOC',
        },
        ...orders,
      ];

      const waited = [];
      await worker.scheduled(
        { cron: '*/5 * * * *' },
        env,
        { waitUntil: (p) => waited.push(p) }
      );
      await Promise.all(waited);

      assert.equal(sentMessages.length, 2);
      assert.equal(sentMessages[0].payload.title, 'Nueva orden SAE: WM101');
      assert.match(sentMessages[0].payload.body, /Cliente Dos/);
      assert.equal(sentMessages[0].payload.data.type, 'noc-order');
      assert.equal(sentMessages[0].payload.data.orderId, 'ORD-101');

      // subGone was pruned after returning 410
      const remaining = await db.prepare('SELECT endpoint FROM push_subscriptions ORDER BY id ASC').all();
      assert.deepEqual(
        remaining.results.map((r) => r.endpoint),
        [sub.endpoint]
      );

      // 3) Re-polling same orders must not push again
      const thirdRes = await worker.fetch(makeRequest('/api/noc/ordenes'), env);
      assert.equal(thirdRes.status, 200);
      assert.equal(sentMessages.length, 2);
    } finally {
      close();
    }
  });

  it('normalizes standard Base64 (+/) keys on POST /api/push/subscribe to canonical base64url in D1', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const env = {
      DB: db,
      CORS_ALLOWED_ORIGINS: '*',
    };

    try {
      const p256dh = new Uint8Array(65).fill(0xff);
      p256dh[0] = 0x04;
      const auth = new Uint8Array(16).fill(0xfe);

      const stdSub = {
        endpoint: 'https://web.push.apple.com/sub/ios-1',
        keys: {
          p256dh: Buffer.from(p256dh).toString('base64'),
          auth: Buffer.from(auth).toString('base64'),
        },
      };
      assert.match(stdSub.keys.p256dh, /[+/=]/);

      const subRes = await worker.fetch(
        makeRequest('/api/push/subscribe', { method: 'POST', body: stdSub }),
        env
      );
      assert.equal(subRes.status, 201);

      const stored = await db
        .prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE endpoint = ?')
        .bind(stdSub.endpoint)
        .first();
      assert.equal(stored.endpoint, stdSub.endpoint);
      assert.equal(stored.p256dh, base64UrlEncode(p256dh));
      assert.equal(stored.auth, base64UrlEncode(auth));
      assert.doesNotMatch(stored.p256dh, /[+/=]/);
      assert.doesNotMatch(stored.auth, /[+/=]/);
    } finally {
      close();
    }
  });
});
