import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import { createD1Mock } from './helpers/d1Mock.js';
import { createUser } from '../worker/userRepository.js';
import { saveAdminOltSnapshot } from '../worker/adminOltRepository.js';
import { saveSmartOltSnapshot } from '../worker/smartOltRepository.js';
import { base64UrlEncode } from '../worker/webPush.js';
import {
  getMutedNotificationKeys,
  listNotificationTargets,
  updateNotificationTargets,
} from '../worker/notificationTargetsRepository.js';
import {
  processAdminOltStatusChangesForPush,
  processSmartOltStatusChangesForPush,
  upsertPushSubscription,
} from '../worker/pushRepository.js';

function makeRequest(path, { method = 'GET', body, token, headers = {} } = {}) {
  const reqHeaders = new Headers({
    Accept: 'application/json',
    ...headers,
  });
  if (token) {
    reqHeaders.set('Authorization', `Bearer ${token}`);
  }
  const init = { method, headers: reqHeaders };
  if (body !== undefined) {
    reqHeaders.set('Content-Type', 'application/json');
    init.body = JSON.stringify(body);
  }
  return new Request(`https://registro-noc.example${path}`, init);
}

async function loginRole(env, clave, scope = 'noc') {
  const res = await worker.fetch(
    makeRequest('/api/auth/login', {
      method: 'POST',
      body: { clave, scope },
    }),
    env
  );
  assert.equal(res.status, 200);
  const json = await res.json();
  return json.token;
}

function makeFakeSubscription(endpoint = 'https://push.example/sub/notif-targets-1') {
  const p256dh = new Uint8Array(65);
  p256dh[0] = 0x04;
  p256dh[1] = 0x22;
  const auth = new Uint8Array(16).fill(0x11);
  return {
    endpoint,
    keys: {
      p256dh: base64UrlEncode(p256dh),
      auth: base64UrlEncode(auth),
    },
  };
}

function makeAdminOltSnapshot({
  olt10 = { statusCode: 'online', statusLabel: 'Online' },
  hubIsleta = { statusCode: 'online', statusLabel: 'Online', statusRaw: 'Online' },
} = {}) {
  return {
    olts: [
      {
        id: 10,
        key: 'olt:10',
        name: 'OLT1-PORLAMAR',
        statusCode: olt10.statusCode,
        statusLabel: olt10.statusLabel,
        totalOnus: 100,
      },
      {
        id: 99,
        key: 'olt:99',
        name: 'OLT1-R1-CGNAT1-CRPN',
        statusCode: 'online',
        statusLabel: 'Online',
        totalOnus: 10,
      },
    ],
    hubOnus: [
      {
        key: 'hub-isleta',
        stateKey: 'onu:hub-isleta',
        sourceName: '4861-Kelvin-Rodriguez-HUB-Tortu',
        displayName: 'HUB - Isleta',
        statusCode: hubIsleta.statusCode,
        statusLabel: hubIsleta.statusLabel,
        statusRaw: hubIsleta.statusRaw,
      },
    ],
    excludedCount: 1,
    fetchedAt: new Date().toISOString(),
  };
}

function makeSmartOltSnapshot({
  olt10 = { statusCode: 'online', statusLabel: 'Online' },
  hubCarupano = { statusCode: 'online', statusLabel: 'Online' },
  sectorial = { statusCode: 'online', statusLabel: 'Online' },
  partialLos = [],
  fullLos = [],
} = {}) {
  return {
    olts: [
      {
        id: 10,
        key: 'olt:10',
        name: 'OLT-SMART-10',
        statusCode: olt10.statusCode,
        statusLabel: olt10.statusLabel,
      },
      {
        id: 20,
        key: 'olt:20',
        name: 'OLT-SMART-20',
        statusCode: 'online',
        statusLabel: 'Online',
      },
    ],
    hubs: [
      {
        key: 'hub-carupano',
        displayName: 'HUB-CARUPANO',
        statusCode: hubCarupano.statusCode,
        statusLabel: hubCarupano.statusLabel,
      },
    ],
    sectoriales: [
      {
        key: 'nodo-casa-alta',
        displayName: 'NODO-CASA-ALTA',
        statusCode: sectorial.statusCode,
        statusLabel: sectorial.statusLabel,
      },
    ],
    sections: {
      partialLos,
      fullLos,
      powerFail: [],
      offline: [],
      signalVariations: [],
      vipAffected: [],
    },
  };
}

describe('notificationTargetsRepository', () => {
  it('lists static defaults + dynamic snapshots (excluding EXCLUDED_OLT_NAMES), persists updates, preserves orphans, and rejects invalid inputs', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    try {
      await saveAdminOltSnapshot(db, makeAdminOltSnapshot());
      await saveSmartOltSnapshot(db, {
        agentHealth: { status: 'ok' },
        snapshot: makeSmartOltSnapshot(),
      });

      const initial = await listNotificationTargets(db);
      assert.ok(initial.items.length > 0);
      assert.equal(initial.summary.mutedCount, 0);
      assert.equal(initial.summary.enabledCount, initial.summary.total);
      assert.deepEqual(initial.mutedKeys, { adminolt: [], smartolt: [] });

      // Dynamic AdminOLT OLT included, excluded OLT omitted
      assert.ok(
        initial.items.some((i) => i.source === 'adminolt' && i.itemKey === 'olt:10' && i.inSnapshot)
      );
      assert.ok(!initial.items.some((i) => i.displayName === 'OLT1-R1-CGNAT1-CRPN'));
      // Static AdminOLT HUB enriched by snapshot
      const hubIsleta = initial.items.find(
        (i) => i.source === 'adminolt' && i.itemKey === 'onu:hub-isleta'
      );
      assert.ok(hubIsleta);
      assert.equal(hubIsleta.enabled, true);
      assert.equal(hubIsleta.inSnapshot, true);
      // SmartOLT dynamic + fallback targets
      assert.ok(
        initial.items.some((i) => i.source === 'smartolt' && i.itemKey === 'olt:10' && i.inSnapshot)
      );
      assert.ok(
        initial.items.some(
          (i) => i.source === 'smartolt' && i.itemKey === 'olt:202' && i.enabled === true
        )
      );
      assert.ok(
        initial.items.some(
          (i) => i.source === 'smartolt' && i.itemKey === 'hub:hub-carupano' && i.inSnapshot
        )
      );
      assert.ok(
        initial.items.some(
          (i) => i.source === 'smartolt' && i.itemKey === 'sectorial:nodo-casa-alta' && i.inSnapshot
        )
      );

      // Update single + orphan muted item
      const updated = await updateNotificationTargets(
        db,
        {
          targets: [
            {
              source: 'adminolt',
              itemKey: 'olt:10',
              kind: 'olt',
              displayName: 'OLT1-PORLAMAR',
              enabled: false,
            },
            {
              source: 'smartolt',
              itemKey: 'hub-carupano',
              kind: 'hub',
              displayName: 'HUB-CARUPANO',
              enabled: false,
            },
            {
              source: 'adminolt',
              itemKey: 'olt:999',
              kind: 'olt',
              displayName: 'OLT-RETIRADA',
              enabled: false,
            },
          ],
        },
        { userId: 1, nombre: 'Superadmin' }
      );

      assert.equal(updated.summary.mutedCount, 3);
      assert.deepEqual(updated.mutedKeys.adminolt, ['olt:10', 'olt:999']);
      assert.deepEqual(updated.mutedKeys.smartolt, ['hub:hub-carupano']);
      const orphan = updated.items.find(
        (i) => i.source === 'adminolt' && i.itemKey === 'olt:999'
      );
      assert.ok(orphan);
      assert.equal(orphan.enabled, false);
      assert.equal(orphan.inSnapshot, false);
      assert.equal(orphan.updatedBy, 'Superadmin');
      assert.ok(orphan.updatedAt);

      assert.deepEqual(await getMutedNotificationKeys(db, 'adminolt'), ['olt:10', 'olt:999']);
      assert.deepEqual(await getMutedNotificationKeys(db, 'smartolt'), ['hub:hub-carupano']);

      // Re-enable olt:10
      const reEnabled = await updateNotificationTargets(
        db,
        {
          targets: [
            {
              source: 'adminolt',
              itemKey: 'olt:10',
              kind: 'olt',
              displayName: 'OLT1-PORLAMAR',
              enabled: true,
            },
          ],
        },
        { userId: 1, nombre: 'Superadmin' }
      );
      assert.deepEqual(reEnabled.mutedKeys.adminolt, ['olt:999']);

      // Reject invalid inputs
      for (const bad of [
        null,
        {},
        { targets: [] },
        { targets: [{ source: 'invalid', itemKey: 'olt:1', kind: 'olt', enabled: false }] },
        { targets: [{ source: 'adminolt', itemKey: '', kind: 'olt', enabled: false }] },
        { targets: [{ source: 'adminolt', itemKey: 'olt:1', kind: 'olt', enabled: 'no' }] },
        { targets: [{ source: 'adminolt', itemKey: 'unknown-key', enabled: false }] },
      ]) {
        await assert.rejects(
          () => updateNotificationTargets(db, bad, { userId: 1, nombre: 'Superadmin' }),
          (err) => err?.status === 400
        );
      }
    } finally {
      close();
    }
  });
});

describe('notification targets router auth and status exposure', () => {
  it('enforces auth/roles on GET and PUT /api/system/notification-targets and conditionally includes mutedNotificationKeys on status routes', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const env = {
      DB: db,
      AUTH_TOKEN_SECRET: 'test-auth-secret-notif-targets',
      CORS_ALLOWED_ORIGINS: '*',
      ADMINOLT_CLIENT: {
        async fetchMonitorSnapshot() {
          return makeAdminOltSnapshot();
        },
      },
    };

    try {
      await createUser(
        db,
        { nombre: 'Tecnico Field', rol: 'tecnico', area: 'Operaciones', clave: 'tecnico-nt-key' },
        'superadmin'
      );
      await saveSmartOltSnapshot(db, {
        agentHealth: { status: 'ok' },
        snapshot: makeSmartOltSnapshot(),
      });

      const superToken = await loginRole(env, '31241', 'noc');
      const adminToken = await loginRole(env, 'wave2026', 'noc');
      const analistaToken = await loginRole(env, 'wave123', 'noc');
      const tecnicoToken = await loginRole(env, 'tecnico-nt-key', 'tecnico');

      // Unauthenticated -> 401
      assert.equal(
        (await worker.fetch(makeRequest('/api/system/notification-targets'), env)).status,
        401
      );
      assert.equal(
        (
          await worker.fetch(
            makeRequest('/api/system/notification-targets', {
              method: 'PUT',
              body: {
                targets: [
                  { source: 'adminolt', itemKey: 'olt:10', kind: 'olt', enabled: false },
                ],
              },
            }),
            env
          )
        ).status,
        401
      );

      // Tecnico -> 403
      assert.equal(
        (
          await worker.fetch(
            makeRequest('/api/system/notification-targets', { token: tecnicoToken }),
            env
          )
        ).status,
        403
      );

      // Analista & Admin -> GET 200, PUT 403
      for (const tok of [analistaToken, adminToken]) {
        assert.equal(
          (
            await worker.fetch(
              makeRequest('/api/system/notification-targets', { token: tok }),
              env
            )
          ).status,
          200
        );
        assert.equal(
          (
            await worker.fetch(
              makeRequest('/api/system/notification-targets', {
                method: 'PUT',
                token: tok,
                body: {
                  targets: [
                    { source: 'adminolt', itemKey: 'olt:10', kind: 'olt', enabled: false },
                  ],
                },
              }),
              env
            )
          ).status,
          403
        );
      }

      // Status endpoints omit mutedNotificationKeys when empty
      const adminStatusBefore = await (
        await worker.fetch(makeRequest('/api/adminolt/status'), env)
      ).json();
      assert.equal('mutedNotificationKeys' in adminStatusBefore, false);

      const smartStatusBefore = await (
        await worker.fetch(makeRequest('/api/smartolt/status'), env)
      ).json();
      assert.equal('mutedNotificationKeys' in smartStatusBefore, false);

      // Superadmin mutes AdminOLT olt:10 and SmartOLT olt:10
      const putRes = await worker.fetch(
        makeRequest('/api/system/notification-targets', {
          method: 'PUT',
          token: superToken,
          body: {
            targets: [
              { source: 'adminolt', itemKey: 'olt:10', kind: 'olt', enabled: false },
              { source: 'smartolt', itemKey: 'olt:10', kind: 'olt', enabled: false },
            ],
          },
        }),
        env
      );
      assert.equal(putRes.status, 200);
      const putBody = await putRes.json();
      assert.deepEqual(putBody.mutedKeys.adminolt, ['olt:10']);
      assert.deepEqual(putBody.mutedKeys.smartolt, ['olt:10']);

      // Status endpoints now include mutedNotificationKeys
      const adminStatusAfter = await (
        await worker.fetch(makeRequest('/api/adminolt/status'), env)
      ).json();
      assert.deepEqual(adminStatusAfter.mutedNotificationKeys, ['olt:10']);

      const smartStatusAfter = await (
        await worker.fetch(makeRequest('/api/smartolt/status'), env)
      ).json();
      assert.deepEqual(smartStatusAfter.mutedNotificationKeys, ['olt:10']);
    } finally {
      close();
    }
  });
});

describe('backend push and history suppression for muted targets', () => {
  it('suppresses muted AdminOLT targets from push and notificaciones while advancing state map', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const sent = [];
    const env = {
      PUSH_SENDER: async (_sub, payload) => {
        sent.push(payload);
        return { ok: true, status: 201, expired: false };
      },
    };

    try {
      await upsertPushSubscription(db, makeFakeSubscription(), 'NOC-Test/1.0');
      await updateNotificationTargets(db, {
        targets: [{ source: 'adminolt', itemKey: 'olt:10', kind: 'olt', enabled: false }],
      });

      // Baseline
      await processAdminOltStatusChangesForPush(db, env, makeAdminOltSnapshot());
      assert.equal(sent.length, 0);

      // Only muted OLT goes offline -> 0 pushes, 0 notificaciones, state map updated
      const mutedOnly = await processAdminOltStatusChangesForPush(
        db,
        env,
        makeAdminOltSnapshot({ olt10: { statusCode: 'offline', statusLabel: 'Offline' } })
      );
      assert.equal(mutedOnly.changeCount, 0);
      assert.equal(mutedOnly.sent, 0);
      assert.equal(sent.length, 0);
      const notifCount1 = await db.prepare('SELECT COUNT(*) AS c FROM notificaciones').first();
      assert.equal(notifCount1.c, 0);

      const savedState = JSON.parse(
        (await db.prepare('SELECT states_json FROM push_adminolt_state WHERE id = 1').first())
          .states_json
      );
      assert.equal(savedState['olt:10'].statusCode, 'offline');

      // Re-enable olt:10 -> unchanged offline tick must NOT emit a ghost alert
      await updateNotificationTargets(db, {
        targets: [{ source: 'adminolt', itemKey: 'olt:10', kind: 'olt', enabled: true }],
      });
      await processAdminOltStatusChangesForPush(
        db,
        env,
        makeAdminOltSnapshot({ olt10: { statusCode: 'offline', statusLabel: 'Offline' } })
      );
      assert.equal(sent.length, 0);

      // Mute olt:10 again, then transition BOTH olt:10 (offline->online) and hub-isleta (online->offline)
      await updateNotificationTargets(db, {
        targets: [{ source: 'adminolt', itemKey: 'olt:10', kind: 'olt', enabled: false }],
      });
      const mixed = await processAdminOltStatusChangesForPush(
        db,
        env,
        makeAdminOltSnapshot({
          olt10: { statusCode: 'online', statusLabel: 'Online' },
          hubIsleta: { statusCode: 'offline', statusLabel: 'Power fail', statusRaw: 'Power fail' },
        })
      );
      assert.equal(mixed.changeCount, 1);
      assert.equal(sent.length, 1);
      assert.equal(sent[0].title, 'AdminOLT · HUB - Isleta');
      const notifCount2 = await db.prepare('SELECT COUNT(*) AS c FROM notificaciones').first();
      assert.equal(notifCount2.c, 1);
    } finally {
      close();
    }
  });

  it('suppresses muted SmartOLT OLT, its PON LOS alerts, and muted HUBs while notifying active items', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const sent = [];
    const env = {
      PUSH_SENDER: async (_sub, payload) => {
        sent.push(payload);
        return { ok: true, status: 201, expired: false };
      },
    };

    try {
      await upsertPushSubscription(db, makeFakeSubscription('https://push.example/sub/smart-nt'), 'NOC-Test/1.0');
      await updateNotificationTargets(db, {
        targets: [
          { source: 'smartolt', itemKey: 'olt:10', kind: 'olt', enabled: false },
          { source: 'smartolt', itemKey: 'hub:hub-carupano', kind: 'hub', enabled: false },
        ],
      });

      // Baseline
      await processSmartOltStatusChangesForPush(db, env, makeSmartOltSnapshot());
      assert.equal(sent.length, 0);

      // Muted OLT 10 goes offline + muted HUB offline + LOS on muted OLT 10 -> ALL suppressed
      const suppressedRes = await processSmartOltStatusChangesForPush(
        db,
        env,
        makeSmartOltSnapshot({
          olt10: { statusCode: 'offline', statusLabel: 'Offline' },
          hubCarupano: { statusCode: 'los', statusLabel: 'LOS' },
          partialLos: [
            {
              key: '10:0/1:2',
              oltId: 10,
              name: 'PON OLT10',
              statusCode: 'active',
              statusLabel: 'LOS Parcial',
            },
          ],
        })
      );
      assert.equal(suppressedRes.changesCount, 0);
      assert.equal(sent.length, 0);
      const stateAfter = JSON.parse(
        (await db.prepare('SELECT states_json FROM push_smartolt_state WHERE id = 1').first())
          .states_json
      );
      assert.equal(stateAfter['olt:10'].statusCode, 'offline');
      assert.equal(stateAfter['hub:hub-carupano'].statusCode, 'los');

      // Active sectorial + LOS on non-muted OLT 20 -> SHOULD notify
      const activeRes = await processSmartOltStatusChangesForPush(
        db,
        env,
        makeSmartOltSnapshot({
          olt10: { statusCode: 'offline', statusLabel: 'Offline' },
          hubCarupano: { statusCode: 'los', statusLabel: 'LOS' },
          sectorial: { statusCode: 'power_fail', statusLabel: 'Power fail' },
          partialLos: [
            {
              key: '10:0/1:2',
              oltId: 10,
              name: 'PON OLT10',
              statusCode: 'active',
              statusLabel: 'LOS Parcial',
            },
          ],
          fullLos: [
            {
              key: '20:0/1:1',
              oltId: 20,
              name: 'PON OLT20',
              statusCode: 'active',
              statusLabel: 'LOS Total',
            },
          ],
        })
      );
      assert.equal(activeRes.changesCount, 2);
      assert.equal(sent.length, 1);
      assert.match(sent[0].body, /NODO-CASA-ALTA/);
      assert.match(sent[0].body, /PON OLT20/);
      assert.doesNotMatch(sent[0].body, /OLT-SMART-10/);
      assert.doesNotMatch(sent[0].body, /HUB-CARUPANO/);
      assert.doesNotMatch(sent[0].body, /PON OLT10/);
    } finally {
      close();
    }
  });
});
