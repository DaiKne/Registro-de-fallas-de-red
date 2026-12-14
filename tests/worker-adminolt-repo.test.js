import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createD1Mock } from './helpers/d1Mock.js';
import {
  DEFAULT_ADMINOLT_SNAPSHOT_MAX_AGE_MS,
  getAdminOltSnapshot,
  saveAdminOltSnapshot,
} from '../worker/adminOltRepository.js';

function makeSampleSnapshot({ fetchedAt = '2026-12-14T14:00:00.000Z', excludedCount = 4 } = {}) {
  return {
    olts: [
      {
        id: 101,
        key: 'olt:101',
        name: 'OLT-CARUPANO',
        statusCode: 'online',
        statusLabel: 'Online',
        totalOnus: 540,
        uptime: '12 days',
        uptimeShort: '12d',
        updatedAt: '2026-12-14 10:00:00',
      },
    ],
    hubOnus: [
      {
        key: 'hub-isleta',
        stateKey: 'onu:hub-isleta',
        sourceName: '4861-Kelvin-Rodriguez-HUB-Tortu',
        displayName: 'HUB - Isleta',
        onuId: 4861,
        oltName: 'OLT-CARUPANO',
        statusCode: 'online',
        statusLabel: 'Online',
        statusRaw: 'Online',
      },
    ],
    excludedCount,
    fetchedAt,
  };
}

describe('worker adminOltRepository', () => {
  it('returns null when D1 has no persisted snapshot', async () => {
    const { db, close } = createD1Mock({ applyMigrations: false, applySeeds: false });
    try {
      const res = await getAdminOltSnapshot(db);
      assert.equal(res, null);
    } finally {
      close();
    }
  });

  it('persists snapshot and computes isFresh=true within maxAgeMs and isFresh=false after maxAgeMs', async () => {
    const { db, close } = createD1Mock({ applyMigrations: false, applySeeds: false });
    try {
      const fetchedAt = '2026-12-14T14:00:00.000Z';
      const fetchedMs = Date.parse(fetchedAt);
      const sample = makeSampleSnapshot({ fetchedAt, excludedCount: 4 });

      await saveAdminOltSnapshot(db, sample);

      const fresh = await getAdminOltSnapshot(db, {
        nowMs: fetchedMs + 60_000,
        maxAgeMs: DEFAULT_ADMINOLT_SNAPSHOT_MAX_AGE_MS,
      });
      assert.ok(fresh);
      assert.equal(fresh.isFresh, true);
      assert.equal(fresh.fromCache, true);
      assert.equal(fresh.ageMs, 60_000);
      assert.equal(fresh.excludedCount, 4);
      assert.equal(fresh.fetchedAt, fetchedAt);
      assert.deepEqual(fresh.olts, sample.olts);
      assert.deepEqual(fresh.hubOnus, sample.hubOnus);

      const stale = await getAdminOltSnapshot(db, {
        nowMs: fetchedMs + DEFAULT_ADMINOLT_SNAPSHOT_MAX_AGE_MS + 1_000,
        maxAgeMs: DEFAULT_ADMINOLT_SNAPSHOT_MAX_AGE_MS,
      });
      assert.ok(stale);
      assert.equal(stale.isFresh, false);
      assert.equal(stale.ageMs, DEFAULT_ADMINOLT_SNAPSHOT_MAX_AGE_MS + 1_000);
    } finally {
      close();
    }
  });

  it('overwrites row id=1 cleanly on subsequent saves and handles corrupt JSON safely', async () => {
    const { db, close } = createD1Mock({ applyMigrations: false, applySeeds: false });
    try {
      await saveAdminOltSnapshot(db, makeSampleSnapshot({ fetchedAt: '2026-12-14T14:00:00.000Z', excludedCount: 2 }));
      await saveAdminOltSnapshot(db, makeSampleSnapshot({ fetchedAt: '2026-12-14T14:01:00.000Z', excludedCount: 5 }));

      const countRow = await db.prepare('SELECT COUNT(*) AS total FROM adminolt_snapshot').first();
      assert.equal(countRow.total, 1);

      const latest = await getAdminOltSnapshot(db, {
        nowMs: Date.parse('2026-12-14T14:01:30.000Z'),
      });
      assert.equal(latest.excludedCount, 5);
      assert.equal(latest.fetchedAt, '2026-12-14T14:01:00.000Z');

      await db
        .prepare("UPDATE adminolt_snapshot SET snapshot_json = '{bad json' WHERE id = 1")
        .run();
      const corrupted = await getAdminOltSnapshot(db);
      assert.equal(corrupted, null);
    } finally {
      close();
    }
  });
});
