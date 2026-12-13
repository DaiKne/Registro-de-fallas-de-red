import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createD1Mock } from './helpers/d1Mock.js';
import { HttpError } from '../worker/errors.js';
import {
  ensureSmartOltTables,
  verifySmartOltIngestToken,
  saveSmartOltSnapshot,
  getSmartOltSnapshot,
} from '../worker/smartOltRepository.js';

function createIngestRequest(authHeader = null) {
  const headers = new Headers();
  if (authHeader !== null) {
    headers.set('Authorization', authHeader);
  }
  return new Request('https://example.workers.dev/api/smartolt/ingest', {
    method: 'POST',
    headers,
  });
}

describe('worker smartOltRepository', () => {
  describe('migrations/0006_smartolt_monitor.sql', () => {
    it('creates smartolt_snapshot and push_smartolt_state idempotently', async () => {
      const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: false });
      try {
        const sql = fs.readFileSync(
          path.join(process.cwd(), 'migrations', '0006_smartolt_monitor.sql'),
          'utf8'
        );
        await db.exec(sql);
        await db.exec(sql);

        const tables = await db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('smartolt_snapshot', 'push_smartolt_state') ORDER BY name ASC"
          )
          .all();
        assert.deepEqual(
          tables.results.map((r) => r.name),
          ['push_smartolt_state', 'smartolt_snapshot']
        );
      } finally {
        close();
      }
    });
  });

  describe('verifySmartOltIngestToken', () => {
    it('throws 503 SMARTOLT_NOT_CONFIGURED when SMARTOLT_INGEST_TOKEN is missing or blank', () => {
      const req = createIngestRequest('Bearer test-token-123');
      assert.throws(
        () => verifySmartOltIngestToken(req, {}),
        (err) => err instanceof HttpError && err.status === 503 && err.code === 'SMARTOLT_NOT_CONFIGURED'
      );
      assert.throws(
        () => verifySmartOltIngestToken(req, { SMARTOLT_INGEST_TOKEN: '   ' }),
        (err) => err instanceof HttpError && err.status === 503 && err.code === 'SMARTOLT_NOT_CONFIGURED'
      );
    });

    it('throws 401 UNAUTHORIZED when Authorization header is missing, non-Bearer, or mismatched', () => {
      const env = { SMARTOLT_INGEST_TOKEN: 'secret-ingest-token-value' };

      assert.throws(
        () => verifySmartOltIngestToken(createIngestRequest(null), env),
        (err) => err instanceof HttpError && err.status === 401 && err.code === 'UNAUTHORIZED'
      );
      assert.throws(
        () => verifySmartOltIngestToken(createIngestRequest('Basic c2VjcmV0'), env),
        (err) => err instanceof HttpError && err.status === 401 && err.code === 'UNAUTHORIZED'
      );
      assert.throws(
        () => verifySmartOltIngestToken(createIngestRequest('Bearer '), env),
        (err) => err instanceof HttpError && err.status === 401 && err.code === 'UNAUTHORIZED'
      );
      assert.throws(
        () => verifySmartOltIngestToken(createIngestRequest('Bearer secret-ingest-token-valuX'), env),
        (err) => err instanceof HttpError && err.status === 401 && err.code === 'UNAUTHORIZED'
      );
      assert.throws(
        () => verifySmartOltIngestToken(createIngestRequest('Bearer short'), env),
        (err) => err instanceof HttpError && err.status === 401 && err.code === 'UNAUTHORIZED'
      );
    });

    it('passes when Authorization Bearer token matches configured secret', () => {
      const env = { SMARTOLT_INGEST_TOKEN: '  secret-ingest-token-value  ' };
      assert.doesNotThrow(() => {
        verifySmartOltIngestToken(createIngestRequest('Bearer secret-ingest-token-value'), env);
      });
    });
  });

  describe('saveSmartOltSnapshot', () => {
    it('rejects raw HTML and invalid payloads with HttpError 400', async () => {
      const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: false });
      try {
        await assert.rejects(
          () =>
            saveSmartOltSnapshot(db, {
              agentHealth: { status: 'ok' },
              snapshot: { html: '<div>raw</div>' },
            }),
          (err) => err instanceof HttpError && err.status === 400 && err.code === 'INVALID_SMARTOLT_PAYLOAD'
        );

        await assert.rejects(
          () =>
            saveSmartOltSnapshot(db, {
              agentHealth: { status: 'ok' },
              snapshot: { olts: [{ name: '<script>alert(1)</script>' }] },
            }),
          (err) => err instanceof HttpError && err.status === 400 && err.code === 'INVALID_SMARTOLT_PAYLOAD'
        );

        await assert.rejects(
          () =>
            saveSmartOltSnapshot(db, {
              agentHealth: { status: 'unknown' },
            }),
          (err) => err instanceof HttpError && err.status === 400 && err.code === 'INVALID_SMARTOLT_PAYLOAD'
        );
      } finally {
        close();
      }
    });

    it('saves snapshot and preserves previous snapshot_json, collected_at, and received_at on subsequent circuit_open ingest', async () => {
      const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: false });
      try {
        const firstReceivedAt = '2026-12-13T15:00:00.000Z';
        const firstCollectedAt = '2026-12-13T14:59:50.000Z';
        const snapshotPayload = {
          kpis: { totalOlts: 1, oltsOnline: 1, oltsOffline: 0, totalAlerts: 0 },
          olts: [{ id: 202, name: 'OLT-CARUPANO', statusCode: 'online', statusLabel: 'Online' }],
          hubs: [],
          sectoriales: [],
          sections: {
            vipAffected: [],
            hiddenVipCount: 0,
            signalVariations: [],
            partialLos: [],
            fullLos: [],
            powerFail: [],
            offline: [],
          },
        };

        const res1 = await saveSmartOltSnapshot(
          db,
          {
            agentHealth: { status: 'ok', consecutiveFailures: 0 },
            collectedAt: firstCollectedAt,
            snapshot: snapshotPayload,
          },
          firstReceivedAt
        );
        assert.deepEqual(res1, { receivedAt: firstReceivedAt, agentStatus: 'ok' });

        const secondReceivedAt = '2026-12-13T15:01:00.000Z';
        const res2 = await saveSmartOltSnapshot(
          db,
          {
            agentHealth: {
              status: 'circuit_open',
              consecutiveFailures: 3,
              lastError: 'HTTP 502',
            },
          },
          secondReceivedAt
        );
        assert.deepEqual(res2, { receivedAt: secondReceivedAt, agentStatus: 'circuit_open' });

        const snap = await getSmartOltSnapshot(db, {
          nowMs: Date.parse('2026-12-13T15:01:30.000Z'),
        });
        assert.equal(snap.hasData, true);
        assert.equal(snap.stale, false);
        assert.equal(snap.ageSeconds, 90);
        assert.deepEqual(snap.data, snapshotPayload);
        assert.equal(snap.collectedAt, firstCollectedAt);
        assert.equal(snap.receivedAt, firstReceivedAt);
        assert.deepEqual(snap.agentHealth, {
          status: 'circuit_open',
          consecutiveFailures: 3,
          lastError: 'HTTP 502',
        });
      } finally {
        close();
      }
    });

    it('persists error agentHealth when no prior snapshot exists without marking hasData true', async () => {
      const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: false });
      try {
        const receivedAt = '2026-12-13T15:05:00.000Z';
        const res = await saveSmartOltSnapshot(
          db,
          { agentHealth: { status: 'error', lastError: 'Timeout' } },
          receivedAt
        );
        assert.deepEqual(res, { receivedAt, agentStatus: 'error' });

        const snap = await getSmartOltSnapshot(db);
        assert.equal(snap.hasData, false);
        assert.equal(snap.stale, true);
        assert.equal(snap.data, null);
        assert.deepEqual(snap.agentHealth, { status: 'error', lastError: 'Timeout' });
      } finally {
        close();
      }
    });
  });

  describe('getSmartOltSnapshot', () => {
    it('returns hasData false and stale true when DB has no snapshot', async () => {
      const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: false });
      try {
        await ensureSmartOltTables(db);
        const snap = await getSmartOltSnapshot(db);
        assert.equal(snap.hasData, false);
        assert.equal(snap.stale, true);
        assert.equal(snap.ageSeconds, null);
        assert.equal(snap.data, null);
        assert.equal(snap.collectedAt, null);
        assert.equal(snap.receivedAt, null);
        assert.equal(snap.agentHealth?.status, 'unknown');
      } finally {
        close();
      }
    });

    it('computes fresh (ageSeconds 60) and stale (ageSeconds 181) snapshot states', async () => {
      const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: false });
      try {
        const receivedAt = '2026-12-13T15:00:00.000Z';
        const baseMs = Date.parse(receivedAt);

        await saveSmartOltSnapshot(
          db,
          {
            agentHealth: { status: 'ok' },
            collectedAt: '2026-12-13T14:59:55.000Z',
            snapshot: { olts: [], hubs: [], sectoriales: [], sections: {} },
          },
          receivedAt
        );

        const fresh = await getSmartOltSnapshot(db, { nowMs: baseMs + 60_000 });
        assert.equal(fresh.hasData, true);
        assert.equal(fresh.stale, false);
        assert.equal(fresh.ageSeconds, 60);

        const stale = await getSmartOltSnapshot(db, { nowMs: baseMs + 181_000 });
        assert.equal(stale.hasData, true);
        assert.equal(stale.stale, true);
        assert.equal(stale.ageSeconds, 181);
      } finally {
        close();
      }
    });
  });
});
