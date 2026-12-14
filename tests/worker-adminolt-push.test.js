import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createD1Mock } from './helpers/d1Mock.js';
import worker from '../worker/index.js';
import { base64UrlEncode } from '../worker/webPush.js';
import { buildAdminOltChangeFingerprint } from '../js/domain/adminOlt.js';
import { buildAdminOltChangesPushPayload } from '../worker/pushRepository.js';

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

function makeFakeSubscription(endpoint = 'https://push.example/sub/adminolt-1') {
  const p256dh = new Uint8Array(65);
  p256dh[0] = 0x04;
  p256dh[1] = 0x33;
  const auth = new Uint8Array(16).fill(0x44);
  return {
    endpoint,
    keys: {
      p256dh: base64UrlEncode(p256dh),
      auth: base64UrlEncode(auth),
    },
  };
}

function makeSnapshot({
  olt1Status = { statusCode: 'online', statusLabel: 'Online' },
  olt2Status = { statusCode: 'online', statusLabel: 'Online' },
  hub1Status = { statusCode: 'online', statusLabel: 'Online', statusRaw: 'Online' },
  fromCache = false,
} = {}) {
  return {
    olts: [
      {
        id: 10,
        key: 'olt:10',
        name: 'OLT1-PORLAMAR',
        statusCode: olt1Status.statusCode,
        statusLabel: olt1Status.statusLabel,
        totalOnus: 120,
        uptime: '5 days',
        uptimeShort: '5d',
        updatedAt: '2026-12-12T16:00:00Z',
      },
      {
        id: 20,
        key: 'olt:20',
        name: 'OLT2-JUANGRIEGO',
        statusCode: olt2Status.statusCode,
        statusLabel: olt2Status.statusLabel,
        totalOnus: 80,
        uptime: '2 days',
        uptimeShort: '2d',
        updatedAt: '2026-12-12T16:00:00Z',
      },
    ],
    hubOnus: [
      {
        key: 'hub-isleta',
        stateKey: 'onu:hub-isleta',
        sourceName: '4861-Kelvin-Rodriguez-HUB-Tortu',
        displayName: 'HUB - Isleta',
        onuId: 4861,
        oltName: 'OLT1-PORLAMAR',
        statusCode: hub1Status.statusCode,
        statusLabel: hub1Status.statusLabel,
        statusRaw: hub1Status.statusRaw,
      },
    ],
    excludedCount: 4,
    fetchedAt: '2026-12-12T16:00:00.000Z',
    fromCache,
  };
}

describe('AdminOLT status route, D1 state tracking, Web Push broadcast, and 1-minute Cron', () => {
  it('handles GET /api/adminolt/status, initializes push_adminolt_state silently, and rejects POST with 405', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const sentMessages = [];
    const refreshCalls = [];

    const env = {
      DB: db,
      CORS_ALLOWED_ORIGINS: '*',
      PUSH_SENDER: async (sub, payload) => {
        sentMessages.push({ endpoint: sub.endpoint, payload });
        return { ok: true, status: 201, expired: false };
      },
      ADMINOLT_CLIENT: {
        async fetchMonitorSnapshot(opts = {}) {
          refreshCalls.push(Boolean(opts.forceRefresh));
          return makeSnapshot({ fromCache: false });
        },
        async keepAlive() {
          return { ok: true };
        },
      },
    };

    try {
      await worker.fetch(
        makeRequest('/api/push/subscribe', { method: 'POST', body: makeFakeSubscription() }),
        env
      );

      // Scenario 1: initial GET initializes baseline silently (0 pushes)
      const waited = [];
      const res = await worker.fetch(makeRequest('/api/adminolt/status'), env, {
        waitUntil: (p) => waited.push(p),
      });
      await Promise.all(waited);

      assert.equal(res.status, 200);
      const body = await res.json();
      assert.deepEqual(body, {
        ok: true,
        data: {
          olts: makeSnapshot().olts,
          hubOnus: makeSnapshot().hubOnus,
        },
        excludedCount: 4,
        fetchedAt: '2026-12-12T16:00:00.000Z',
        fromCache: false,
      });
      assert.equal(sentMessages.length, 0);
      assert.deepEqual(refreshCalls, [false]);

      const stateRow = await db
        .prepare('SELECT id, states_json FROM push_adminolt_state WHERE id = 1')
        .first();
      assert.equal(stateRow.id, 1);
      const storedMap = JSON.parse(stateRow.states_json);
      assert.equal(storedMap['olt:10'].statusCode, 'online');
      assert.equal(storedMap['onu:hub-isleta'].statusCode, 'online');

      // Scenario 4: ?refresh=1 passes forceRefresh: true; POST returns 405
      const refreshRes = await worker.fetch(makeRequest('/api/adminolt/status?refresh=1'), env);
      assert.equal(refreshRes.status, 200);
      assert.deepEqual(refreshCalls, [false, true]);

      const postRes = await worker.fetch(
        makeRequest('/api/adminolt/status', { method: 'POST', body: {} }),
        env
      );
      assert.equal(postRes.status, 405);
    } finally {
      close();
    }
  });

  it('tracks state across scheduled() ticks, deduplicates unchanged state, ignores transient unknown, and pushes on transitions/recovery', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const sentMessages = [];
    let currentSnapshot = makeSnapshot();

    const env = {
      DB: db,
      CORS_ALLOWED_ORIGINS: '*',
      PUSH_SENDER: async (sub, payload) => {
        sentMessages.push({ endpoint: sub.endpoint, payload });
        return { ok: true, status: 201, expired: false };
      },
      ADMINOLT_CLIENT: {
        async fetchMonitorSnapshot() {
          return currentSnapshot;
        },
        async keepAlive() {
          return { ok: true };
        },
      },
      SAE_CLIENT: {
        async keepAlive() {
          return { ok: true };
        },
      },
    };

    try {
      await worker.fetch(
        makeRequest('/api/push/subscribe', { method: 'POST', body: makeFakeSubscription() }),
        env
      );

      // Baseline init via GET
      await worker.fetch(makeRequest('/api/adminolt/status'), env);
      assert.equal(sentMessages.length, 0);

      // Scenario 2a: scheduled() tick with unchanged state -> 0 pushes
      const waited1 = [];
      await worker.scheduled(
        { cron: '*/1 * * * *', scheduledTime: 2 * 60_000 },
        env,
        { waitUntil: (p) => waited1.push(p) }
      );
      await Promise.all(waited1);
      assert.equal(sentMessages.length, 0);

      // Scenario 2b: OLT Online -> Offline AND HUB ONU Online -> Power fail -> 1 Web Push
      currentSnapshot = makeSnapshot({
        olt1Status: { statusCode: 'offline', statusLabel: 'Offline' },
        hub1Status: { statusCode: 'offline', statusLabel: 'Power fail', statusRaw: 'Power fail' },
      });

      const waited2 = [];
      await worker.scheduled(
        { cron: '*/1 * * * *', scheduledTime: 3 * 60_000 },
        env,
        { waitUntil: (p) => waited2.push(p) }
      );
      await Promise.all(waited2);

      assert.equal(sentMessages.length, 1);
      const multiPayload = sentMessages[0].payload;
      assert.equal(multiPayload.title, 'AdminOLT: 2 cambios de estado');
      assert.equal(
        multiPayload.body,
        'OLT1-PORLAMAR (Online → Offline), HUB - Isleta (Online → Power fail)'
      );
      assert.equal(multiPayload.data.type, 'adminolt');
      assert.equal(multiPayload.data.url, '/#open=adminolt');
      assert.equal(multiPayload.data.changes.length, 2);
      const expectedTag =
        'adminolt-change-' + buildAdminOltChangeFingerprint(multiPayload.data.changes);
      assert.equal(multiPayload.tag, expectedTag);

      // Scenario 3a: OLT1 transiently reports unknown -> 0 pushes and preserves 'offline' in D1
      currentSnapshot = makeSnapshot({
        olt1Status: { statusCode: 'unknown', statusLabel: 'Desconocido' },
        hub1Status: { statusCode: 'offline', statusLabel: 'Power fail', statusRaw: 'Power fail' },
      });

      const waited3 = [];
      await worker.scheduled(
        { cron: '*/1 * * * *', scheduledTime: 4 * 60_000 },
        env,
        { waitUntil: (p) => waited3.push(p) }
      );
      await Promise.all(waited3);
      assert.equal(sentMessages.length, 1);

      const stateAfterUnknown = JSON.parse(
        (await db.prepare('SELECT states_json FROM push_adminolt_state WHERE id = 1').first())
          .states_json
      );
      assert.equal(stateAfterUnknown['olt:10'].statusCode, 'offline');
      assert.equal(stateAfterUnknown['olt:10'].statusLabel, 'Offline');

      // Scenario 3b: OLT1 recovers Offline -> Online -> 1 single-change Web Push
      currentSnapshot = makeSnapshot({
        olt1Status: { statusCode: 'online', statusLabel: 'Online' },
        hub1Status: { statusCode: 'offline', statusLabel: 'Power fail', statusRaw: 'Power fail' },
      });

      const waited4 = [];
      await worker.scheduled(
        { cron: '*/1 * * * *', scheduledTime: 5 * 60_000 },
        env,
        { waitUntil: (p) => waited4.push(p) }
      );
      await Promise.all(waited4);

      assert.equal(sentMessages.length, 2);
      const recoveryPayload = sentMessages[1].payload;
      assert.equal(recoveryPayload.title, 'AdminOLT · OLT1-PORLAMAR');
      assert.equal(recoveryPayload.body, 'Offline → Online');
      assert.equal(recoveryPayload.data.type, 'adminolt');
      assert.equal(recoveryPayload.data.url, '/#open=adminolt');
      assert.equal(recoveryPayload.data.itemKey, 'olt:10');
    } finally {
      close();
    }
  });

  it('formats >3 AdminOLT changes with +M más summary', () => {
    const payload = buildAdminOltChangesPushPayload([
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
        itemKey: 'olt:2',
        kind: 'olt',
        name: 'OLT-2',
        prevStatusCode: 'online',
        prevStatusLabel: 'Online',
        nextStatusCode: 'offline',
        nextStatusLabel: 'Offline',
      },
      {
        itemKey: 'onu:hub-isleta',
        kind: 'onu',
        name: 'HUB - Isleta',
        prevStatusCode: 'online',
        prevStatusLabel: 'Online',
        nextStatusCode: 'offline',
        nextStatusLabel: 'Power fail',
      },
      {
        itemKey: 'onu:hub-boca-de-rio',
        kind: 'onu',
        name: 'HUB - Boca de Rio',
        prevStatusCode: 'online',
        prevStatusLabel: 'Online',
        nextStatusCode: 'offline',
        nextStatusLabel: 'LOS',
      },
    ]);

    assert.equal(payload.title, 'AdminOLT: 4 cambios de estado');
    assert.equal(
      payload.body,
      'OLT-1 (Online → Offline), OLT-2 (Online → Offline), HUB - Isleta (Online → Power fail), +1 más'
    );
  });

  it('does not block SaePlus when AdminOLT fails and gates SaePlus to even minutes (or missing scheduledTime)', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    let adminOltCalls = 0;
    let saeKeepAliveCalls = 0;
    let saeFetchCalls = 0;

    const env = {
      DB: db,
      PUSH_SENDER: async () => ({ ok: true, status: 201, expired: false }),
      ADMINOLT_CLIENT: {
        async fetchMonitorSnapshot() {
          adminOltCalls += 1;
          throw new Error('Upstream AdminOLT timeout');
        },
        async keepAlive() {
          adminOltCalls += 1;
          throw new Error('Upstream AdminOLT timeout');
        },
      },
      SAE_CLIENT: {
        async keepAlive() {
          saeKeepAliveCalls += 1;
          return { ok: true };
        },
        async fetchAsignarImprimirOrdenes() {
          saeFetchCalls += 1;
          return { orders: [] };
        },
      },
    };

    try {
      // Even minute (minute 2): AdminOLT runs (and fails), SaePlus MUST still run
      const waitedEven = [];
      await worker.scheduled(
        { cron: '*/1 * * * *', scheduledTime: 2 * 60_000 },
        env,
        { waitUntil: (p) => waitedEven.push(p) }
      );
      await Promise.all(waitedEven);
      assert.equal(adminOltCalls, 1);
      assert.equal(saeKeepAliveCalls, 1);
      assert.equal(saeFetchCalls, 1);

      // Odd minute (minute 3): AdminOLT runs, SaePlus is skipped
      const waitedOdd = [];
      await worker.scheduled(
        { cron: '*/1 * * * *', scheduledTime: 3 * 60_000 },
        env,
        { waitUntil: (p) => waitedOdd.push(p) }
      );
      await Promise.all(waitedOdd);
      assert.equal(adminOltCalls, 2);
      assert.equal(saeKeepAliveCalls, 1);
      assert.equal(saeFetchCalls, 1);

      // Missing scheduledTime: both run
      const waitedMissing = [];
      await worker.scheduled(
        { cron: '*/1 * * * *' },
        env,
        { waitUntil: (p) => waitedMissing.push(p) }
      );
      await Promise.all(waitedMissing);
      assert.equal(adminOltCalls, 3);
      assert.equal(saeKeepAliveCalls, 2);
      assert.equal(saeFetchCalls, 2);
    } finally {
      close();
    }
  });

  it('calls keepAlive when push is disabled, skips ADMINOLT_NOT_CONFIGURED cleanly, and skips push processing on cached GET', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    let keepAliveCalls = 0;
    let snapshotCalls = 0;
    let saeKeepAliveCalls = 0;
    const sentMessages = [];

    try {
      // 1) Push disabled -> scheduled() calls adminOltClient.keepAlive()
      const waitedNoPush = [];
      await worker.scheduled(
        { cron: '*/1 * * * *', scheduledTime: 2 * 60_000 },
        {
          DB: db,
          ADMINOLT_CLIENT: {
            async fetchMonitorSnapshot() {
              snapshotCalls += 1;
              return makeSnapshot();
            },
            async keepAlive() {
              keepAliveCalls += 1;
              return { ok: true };
            },
          },
          SAE_CLIENT: {
            async keepAlive() {
              saeKeepAliveCalls += 1;
              return { ok: true };
            },
          },
        },
        { waitUntil: (p) => waitedNoPush.push(p) }
      );
      await Promise.all(waitedNoPush);
      assert.equal(keepAliveCalls, 1);
      assert.equal(snapshotCalls, 0);
      assert.equal(saeKeepAliveCalls, 1);

      // 2) Unconfigured AdminOLT credentials (no ADMINOLT_CLIENT) -> does not block SaePlus
      const waitedUnconf = [];
      await worker.scheduled(
        { cron: '*/1 * * * *', scheduledTime: 2 * 60_000 },
        {
          DB: db,
          PUSH_SENDER: async () => ({ ok: true, status: 201, expired: false }),
          SAE_CLIENT: {
            async keepAlive() {
              saeKeepAliveCalls += 1;
              return { ok: true };
            },
            async fetchAsignarImprimirOrdenes() {
              return { orders: [] };
            },
          },
        },
        { waitUntil: (p) => waitedUnconf.push(p) }
      );
      await Promise.all(waitedUnconf);
      assert.equal(saeKeepAliveCalls, 2);

      // 3) Cached GET /api/adminolt/status (fromCache: true) does not initialize or push
      const cachedRes = await worker.fetch(makeRequest('/api/adminolt/status'), {
        DB: db,
        CORS_ALLOWED_ORIGINS: '*',
        PUSH_SENDER: async (sub, payload) => {
          sentMessages.push({ sub, payload });
          return { ok: true, status: 201, expired: false };
        },
        ADMINOLT_CLIENT: {
          async fetchMonitorSnapshot() {
            return makeSnapshot({ fromCache: true });
          },
        },
      });
      assert.equal(cachedRes.status, 200);
      assert.equal((await cachedRes.json()).fromCache, true);
      assert.equal(sentMessages.length, 0);
      const row = await db.prepare('SELECT id FROM push_adminolt_state WHERE id = 1').first();
      assert.equal(row, null);
    } finally {
      close();
    }
  });

  it('serves GET /api/adminolt/status from D1 after scheduled() saves a fresh snapshot and bypasses D1 on ?refresh=1', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const fetchCalls = [];
    const freshSnapshot = () => ({
      ...makeSnapshot(),
      fetchedAt: new Date().toISOString(),
      fromCache: false,
    });

    const env = {
      DB: db,
      CORS_ALLOWED_ORIGINS: '*',
      PUSH_SENDER: async () => ({ ok: true, status: 201, expired: false }),
      ADMINOLT_CLIENT: {
        async fetchMonitorSnapshot(opts = {}) {
          fetchCalls.push(Boolean(opts.forceRefresh));
          return freshSnapshot();
        },
        async keepAlive() {
          return { ok: true };
        },
      },
      SAE_CLIENT: {
        async keepAlive() {
          return { ok: true };
        },
      },
    };

    try {
      const waited = [];
      await worker.scheduled(
        { cron: '*/1 * * * *', scheduledTime: 3 * 60_000 },
        env,
        { waitUntil: (p) => waited.push(p) }
      );
      await Promise.all(waited);
      assert.deepEqual(fetchCalls, [true]);

      // GET /api/adminolt/status should read directly from D1 without calling ADMINOLT_CLIENT
      const cachedRes = await worker.fetch(makeRequest('/api/adminolt/status'), env);
      assert.equal(cachedRes.status, 200);
      const cachedBody = await cachedRes.json();
      assert.equal(cachedBody.fromCache, true);
      assert.equal(cachedBody.data.olts.length, 2);
      assert.deepEqual(fetchCalls, [true]);

      // GET /api/adminolt/status?refresh=1 bypasses D1 and refreshes live
      const liveRes = await worker.fetch(makeRequest('/api/adminolt/status?refresh=1'), env);
      assert.equal(liveRes.status, 200);
      const liveBody = await liveRes.json();
      assert.equal(liveBody.fromCache, false);
      assert.deepEqual(fetchCalls, [true, true]);
    } finally {
      close();
    }
  });
});
