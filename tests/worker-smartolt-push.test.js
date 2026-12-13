import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createD1Mock } from './helpers/d1Mock.js';
import { base64UrlEncode } from '../worker/webPush.js';
import {
  ensurePushTables,
  processSmartOltStatusChangesForPush,
  upsertPushSubscription,
} from '../worker/pushRepository.js';

function makeFakeSubscription(endpoint = 'https://push.example/sub/smartolt-1') {
  const p256dh = new Uint8Array(65);
  p256dh[0] = 0x04;
  p256dh[1] = 0x55;
  const auth = new Uint8Array(16).fill(0x66);
  return {
    endpoint,
    keys: {
      p256dh: base64UrlEncode(p256dh),
      auth: base64UrlEncode(auth),
    },
  };
}

function makeSmartOltSnapshot({
  olt1Status = { statusCode: 'online', statusLabel: 'Online' },
  hubCarupanoStatus = { statusCode: 'online', statusLabel: 'Online' },
  sectorialStatus = { statusCode: 'online', statusLabel: 'Online' },
  partialLos = [],
  fullLos = [],
  powerFail = [],
  offline = [],
  signalVariations = [],
  vipAffected = [],
} = {}) {
  return {
    olts: [
      {
        id: 10,
        key: 'olt:10',
        name: 'OLT-TEST-1',
        statusCode: olt1Status.statusCode,
        statusLabel: olt1Status.statusLabel,
      },
    ],
    hubs: [
      {
        key: 'hub-carupano',
        displayName: 'HUB-CARUPANO',
        statusCode: hubCarupanoStatus.statusCode,
        statusLabel: hubCarupanoStatus.statusLabel,
      },
    ],
    sectoriales: [
      {
        key: 'nodo-casa-alta',
        displayName: 'NODO-CASA-ALTA',
        statusCode: sectorialStatus.statusCode,
        statusLabel: sectorialStatus.statusLabel,
      },
    ],
    sections: {
      partialLos,
      fullLos,
      powerFail,
      offline,
      signalVariations,
      vipAffected,
    },
  };
}

describe('SmartOLT Web Push notifications in pushRepository', () => {
  it('seeds initial baseline silently even with offline OLT and active PON outage (never calls PUSH_SENDER)', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const sentMessages = [];
    const env = {
      PUSH_SENDER: async (sub, payload) => {
        sentMessages.push({ endpoint: sub.endpoint, payload });
        return { ok: true, status: 201, expired: false };
      },
    };

    try {
      await upsertPushSubscription(db, makeFakeSubscription(), 'NOC-Test/1.0');

      const initialSnapshot = makeSmartOltSnapshot({
        olt1Status: { statusCode: 'offline', statusLabel: 'Offline' },
        partialLos: [
          {
            key: '10:0/1:2',
            name: 'Zona Centro (0/1/2)',
            statusCode: 'active',
            statusLabel: 'Partial LOS',
          },
        ],
      });

      const result = await processSmartOltStatusChangesForPush(db, env, initialSnapshot);

      assert.deepEqual(result, { seeded: true, changesCount: 0, sent: 0 });
      assert.equal(sentMessages.length, 0);

      const stateRow = await db
        .prepare('SELECT id, states_json FROM push_smartolt_state WHERE id = 1')
        .first();
      assert.equal(stateRow.id, 1);
      const savedMap = JSON.parse(stateRow.states_json);
      assert.equal(savedMap['olt:10'].statusCode, 'offline');
      assert.equal(savedMap['partial_los:10:0/1:2'].statusCode, 'active');
    } finally {
      close();
    }
  });

  it('sends Web Push on OLT, HUB, Sectorial, partialLos, or fullLos changes, ignores powerFail/offline/signals/VIP/LOS clear, and prunes expired subscriptions', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const sentMessages = [];
    const env = {
      PUSH_SENDER: async (sub, payload) => {
        sentMessages.push({ endpoint: sub.endpoint, payload });
        if (sub.endpoint.endsWith('/expired')) {
          return { ok: false, status: 410, expired: true };
        }
        return { ok: true, status: 201, expired: false };
      },
    };

    try {
      await upsertPushSubscription(
        db,
        makeFakeSubscription('https://push.example/sub/smartolt-active'),
        'NOC-Test/1.0'
      );
      await upsertPushSubscription(
        db,
        makeFakeSubscription('https://push.example/sub/expired'),
        'NOC-Test/1.0'
      );

      // Baseline healthy snapshot
      const baseline = makeSmartOltSnapshot();
      const seedRes = await processSmartOltStatusChangesForPush(db, env, baseline);
      assert.deepEqual(seedRes, { seeded: true, changesCount: 0, sent: 0 });
      assert.equal(sentMessages.length, 0);

      // Second snapshot: OLT offline, HUB-CARUPANO power_fail, Sectorial offline, new partialLos + fullLos, plus non-notifiable powerFail/offline/signals/VIP
      const degradedSnapshot = makeSmartOltSnapshot({
        olt1Status: { statusCode: 'offline', statusLabel: 'Offline' },
        hubCarupanoStatus: { statusCode: 'power_fail', statusLabel: 'Power fail' },
        sectorialStatus: { statusCode: 'offline', statusLabel: 'Offline' },
        partialLos: [
          {
            key: '10:0/2:1',
            name: 'Zona Este (0/2/1)',
            statusCode: 'active',
            statusLabel: 'LOS Parcial',
          },
        ],
        fullLos: [
          {
            key: '10:0/4:1',
            name: 'Zona Norte (0/4/1)',
            statusCode: 'active',
            statusLabel: 'LOS Total',
          },
        ],
        powerFail: [
          {
            key: '10:0/3:4',
            name: 'Zona Oeste (0/3/4)',
            statusCode: 'active',
            statusLabel: 'Fallo de energía',
          },
        ],
        offline: [
          {
            key: '10:0/5:1',
            name: 'Zona Sur (0/5/1)',
            statusCode: 'active',
            statusLabel: 'Offline',
          },
        ],
        signalVariations: [
          {
            key: 'sig:1',
            name: 'Degradado',
            statusCode: 'active',
            statusLabel: 'Degradación',
          },
        ],
        vipAffected: [
          {
            key: 'onu:99',
            name: 'VIP Afectado',
            statusCode: 'power_fail',
            statusLabel: 'Fallo de energía',
          },
        ],
      });

      const pushRes = await processSmartOltStatusChangesForPush(db, env, degradedSnapshot);
      assert.equal(pushRes.seeded, false);
      assert.equal(pushRes.changesCount, 5);
      assert.equal(pushRes.sent, 1);

      // Both subscriptions were attempted; expired one was pruned
      assert.equal(sentMessages.length, 2);
      const payload = sentMessages[0].payload;
      assert.match(payload.tag, /^smartolt-change-[a-zA-Z0-9_-]+$/);
      assert.equal(payload.url, '/#open=smartolt');
      assert.equal(payload.data.type, 'smartolt');
      assert.equal(payload.data.page, 'smartolt');
      assert.equal(payload.data.changesCount, 5);
      assert.ok(payload.title.length > 0);
      assert.ok(payload.body.length > 0);

      // Next snapshot resolving partialLos/fullLos AND adding non-notifiable power/VIP alerts should NOT send push
      const nonNotifiableUpdate = makeSmartOltSnapshot({
        olt1Status: { statusCode: 'offline', statusLabel: 'Offline' },
        hubCarupanoStatus: { statusCode: 'power_fail', statusLabel: 'Power fail' },
        sectorialStatus: { statusCode: 'offline', statusLabel: 'Offline' },
        partialLos: [],
        fullLos: [],
        powerFail: [
          {
            key: '10:0/6:1',
            name: 'Nueva Energía (0/6/1)',
            statusCode: 'active',
            statusLabel: 'Fallo de energía',
          },
        ],
        vipAffected: [
          {
            key: 'onu:100',
            name: 'VIP Nuevo',
            statusCode: 'offline',
            statusLabel: 'Offline',
          },
        ],
      });
      const pushResNonNotif = await processSmartOltStatusChangesForPush(db, env, nonNotifiableUpdate);
      assert.deepEqual(pushResNonNotif, { seeded: false, changesCount: 0, sent: 0 });
      assert.equal(sentMessages.length, 2);

      const remaining = await db
        .prepare('SELECT endpoint FROM push_subscriptions ORDER BY id ASC')
        .all();
      assert.deepEqual(
        remaining.results.map((r) => r.endpoint),
        ['https://push.example/sub/smartolt-active']
      );
    } finally {
      close();
    }
  });

  it('deduplicates identical third snapshot and returns changesCount: 0, sent: 0', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const sentMessages = [];
    const env = {
      PUSH_SENDER: async (sub, payload) => {
        sentMessages.push({ endpoint: sub.endpoint, payload });
        return { ok: true, status: 201, expired: false };
      },
    };

    try {
      await upsertPushSubscription(db, makeFakeSubscription(), 'NOC-Test/1.0');

      const snap1 = makeSmartOltSnapshot();
      await processSmartOltStatusChangesForPush(db, env, snap1);

      const snap2 = makeSmartOltSnapshot({
        hubCarupanoStatus: { statusCode: 'power_fail', statusLabel: 'Power fail' },
      });
      const res2 = await processSmartOltStatusChangesForPush(db, env, snap2);
      assert.equal(res2.seeded, false);
      assert.equal(res2.changesCount, 1);
      assert.equal(res2.sent, 1);
      assert.equal(sentMessages.length, 1);

      // Third identical snapshot -> 0 notifications
      const res3 = await processSmartOltStatusChangesForPush(db, env, snap2);
      assert.deepEqual(res3, { seeded: false, changesCount: 0, sent: 0 });
      assert.equal(sentMessages.length, 1);
    } finally {
      close();
    }
  });

  it('returns cleanly when push is disabled or inputs are missing, and seeds when push_smartolt_state has empty {}', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const sentMessages = [];

    try {
      const snap = makeSmartOltSnapshot({
        olt1Status: { statusCode: 'offline', statusLabel: 'Offline' },
      });

      // Push disabled
      assert.deepEqual(await processSmartOltStatusChangesForPush(db, {}, snap), {
        seeded: false,
        changesCount: 0,
        sent: 0,
      });

      const env = {
        PUSH_SENDER: async (sub, payload) => {
          sentMessages.push({ endpoint: sub.endpoint, payload });
          return { ok: true, status: 201, expired: false };
        },
      };

      // Missing snapshot or db
      assert.deepEqual(await processSmartOltStatusChangesForPush(null, env, snap), {
        seeded: false,
        changesCount: 0,
        sent: 0,
      });
      assert.deepEqual(await processSmartOltStatusChangesForPush(db, env, null), {
        seeded: false,
        changesCount: 0,
        sent: 0,
      });

      // Row exists with empty '{}' -> still seeds silently
      await ensurePushTables(db);
      await upsertPushSubscription(db, makeFakeSubscription(), 'NOC-Test/1.0');
      await db
        .prepare("INSERT INTO push_smartolt_state (id, states_json, updated_at) VALUES (1, '{}', '2026-12-13 00:00:00')")
        .run();

      const resSeed = await processSmartOltStatusChangesForPush(db, env, snap);
      assert.deepEqual(resSeed, { seeded: true, changesCount: 0, sent: 0 });
      assert.equal(sentMessages.length, 0);
    } finally {
      close();
    }
  });
});
