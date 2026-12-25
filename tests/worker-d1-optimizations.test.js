import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createD1Mock } from './helpers/d1Mock.js';
import worker from '../worker/index.js';
import { DB_SCHEMA_ID, STORAGE_KEY } from '../js/config.js';
import { listNotificaciones, saveNotificacion } from '../worker/notificacionesRepository.js';
import { createRegistro, listRegistros } from '../worker/registroRepository.js';
import { getIntegrationControls, isIntegrationEnabled } from '../worker/integrationControlsRepository.js';
import { getMutedNotificationKeys, getMutedNotificationKeysBySource } from '../worker/notificationTargetsRepository.js';
import { getAdminOltSnapshot } from '../worker/adminOltRepository.js';
import { getSmartOltSnapshot } from '../worker/smartOltRepository.js';
import { listOrdenesSae } from '../worker/ordenesSaeRepository.js';
import { listPushSubscriptions } from '../worker/pushRepository.js';
import { listDerivaciones } from '../worker/derivacionesRepository.js';
import { listCierres } from '../worker/cierreRepository.js';

function createMemoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, val) => data.set(key, String(val)),
    removeItem: (key) => data.delete(key),
  };
}

const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  enumerable: true,
  writable: true,
  value: createMemoryStorage({ [`${STORAGE_KEY}_db_id`]: DB_SCHEMA_ID }),
});

const { applyIncrementalRows, applySyncedRows, store } = await import('../js/state/store.js');

after(() => {
  if (originalLocalStorage) {
    Object.defineProperty(globalThis, 'localStorage', originalLocalStorage);
  }
});

function wrapDbRecorder(db) {
  const queries = [];
  const wrapped = {
    prepare(sql) {
      queries.push(String(sql));
      return db.prepare(sql);
    },
    batch: db.batch.bind(db),
    exec(sql) {
      queries.push(String(sql));
      return db.exec(sql);
    },
  };
  return {
    db: wrapped,
    queries,
    reset() {
      queries.length = 0;
    },
    ddlQueries() {
      return queries.filter((sql) => /\b(CREATE\s+TABLE|CREATE\s+INDEX|ALTER\s+TABLE|PRAGMA)\b/i.test(sql));
    },
  };
}

function applyAllRemainingMigrations(sqlite) {
  const rootDir = process.cwd();
  for (const file of [
    '0006_smartolt_monitor.sql',
    '0007_adminolt_snapshot.sql',
    '0008_ordenes_sae.sql',
    '0013_integration_controls.sql',
    '0014_notification_targets.sql',
  ]) {
    const sql = fs.readFileSync(path.join(rootDir, 'migrations', file), 'utf8');
    sqlite.exec(sql);
  }
}

describe('D1 optimizations and error handling', () => {
  it('Propuesta 1: idx_notificaciones_destino_cat_id exists and is used by SQLite query planner', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    try {
      const idxRow = await db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_notificaciones_destino_cat_id'"
        )
        .first();
      assert.equal(idxRow?.name, 'idx_notificaciones_destino_cat_id');

      const planRes = await db
        .prepare(
          "EXPLAIN QUERY PLAN SELECT * FROM notificaciones WHERE destino_rol = 'noc' AND categoria = 'operaciones' AND id > 10 ORDER BY id DESC LIMIT 100"
        )
        .all();
      const details = planRes.results.map((r) => String(r.detail || '')).join(' | ');
      assert.match(details, /idx_notificaciones_destino_cat_id/);
    } finally {
      close();
    }
  });

  it('Propuesta 2: incremental listNotificaciones executes only 1 query and skips COUNT(*)/MAX(id)', async () => {
    const { db: rawDb, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const rec = wrapDbRecorder(rawDb);
    try {
      const n1 = await saveNotificacion(rawDb, {
        tipo: 'operaciones_recibida',
        categoria: 'operaciones',
        destinoRol: 'noc',
        titulo: 'N1',
      });
      const n2 = await saveNotificacion(rawDb, {
        tipo: 'operaciones_recibida',
        categoria: 'operaciones',
        destinoRol: 'noc',
        titulo: 'N2',
      });
      const n3 = await saveNotificacion(rawDb, {
        tipo: 'operaciones_finalizada',
        categoria: 'operaciones',
        destinoRol: 'noc',
        titulo: 'N3',
      });

      rec.reset();
      const noNew = await listNotificaciones(rec.db, {
        categoria: 'operaciones',
        destino: 'noc',
        sinceId: n3.id,
        limit: 100,
      });
      assert.equal(rec.queries.length, 1);
      assert.doesNotMatch(rec.queries[0], /COUNT\(\*\)|MAX\(id\)/i);
      assert.equal(noNew.data.length, 0);
      assert.equal(noNew.maxId, n3.id);
      assert.equal(noNew.hasMore, false);

      rec.reset();
      const withMore = await listNotificaciones(rec.db, {
        categoria: 'operaciones',
        destino: 'noc',
        sinceId: n1.id,
        limit: 1,
      });
      assert.equal(rec.queries.length, 1);
      assert.equal(withMore.data.length, 1);
      assert.equal(withMore.data[0].id, n3.id);
      assert.equal(withMore.maxId, n3.id);
      assert.equal(withMore.hasMore, true);
      assert.equal(withMore.totalPages, 2);

      // Baseline without since_id still runs full query + count + max
      rec.reset();
      const baseline = await listNotificaciones(rec.db, {
        categoria: 'operaciones',
        destino: 'noc',
        limit: 10,
      });
      assert.equal(rec.queries.length, 3);
      assert.equal(baseline.total, 3);
      assert.equal(baseline.maxId, n3.id);
      assert.ok(n2.id > n1.id);
    } finally {
      close();
    }
  });

  it('Propuesta 3: listRegistros minimizes queries and applyIncrementalRows tolerates totalCount: null', async () => {
    const { db: rawDb, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const rec = wrapDbRecorder(rawDb);
    try {
      const r1 = await createRegistro(rawDb, {
        estado: 'INICIO',
        fecha: '2026-12-20',
        hora: '08:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Evento 1',
      });
      const r2 = await createRegistro(rawDb, {
        estado: 'INICIO',
        fecha: '2026-12-20',
        hora: '09:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Evento 2',
      });
      const r3 = await createRegistro(rawDb, {
        estado: 'INICIO',
        fecha: '2026-12-20',
        hora: '10:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Evento 3',
      });

      // Full unfiltered sync uses 1 query
      rec.reset();
      const full = await listRegistros(rec.db, {});
      assert.equal(rec.queries.length, 1);
      assert.equal(full.totalCount, 3);
      assert.equal(full.maxId, r3.data.dbId);
      assert.equal(full.data.length, 3);

      // Incremental with skipTotal and no new rows uses only MAX(id)
      rec.reset();
      const emptySkip = await listRegistros(rec.db, {
        sinceId: r3.data.dbId,
        skipTotal: true,
      });
      assert.equal(rec.queries.length, 1);
      assert.match(rec.queries[0], /SELECT COALESCE\(MAX\(id\), 0\)/i);
      assert.deepEqual(emptySkip, {
        data: [],
        maxId: r3.data.dbId,
        totalCount: null,
      });

      // Incremental with skipTotal and new rows skips COUNT(*)
      rec.reset();
      const incSkip = await listRegistros(rec.db, {
        sinceId: r1.data.dbId,
        skipTotal: true,
      });
      assert.equal(rec.queries.length, 2);
      assert.ok(rec.queries.every((q) => !/COUNT\(\*\)/i.test(q)));
      assert.equal(incSkip.data.length, 2);
      assert.equal(incSkip.maxId, r3.data.dbId);
      assert.equal(incSkip.totalCount, null);
      assert.ok(r2.data.dbId > r1.data.dbId);

      // Store applyIncrementalRows must not trigger full resync when totalCount is null
      applySyncedRows(full.data);
      assert.equal(store.lastDbId, r3.data.dbId);

      const noResync = applyIncrementalRows({
        data: [],
        maxId: r3.data.dbId,
        totalCount: null,
      });
      assert.equal(noResync.needsFullResync, false);

      const resetResync = applyIncrementalRows({
        data: [],
        maxId: r1.data.dbId,
        totalCount: null,
      });
      assert.equal(resetResync.needsFullResync, true);
    } finally {
      close();
    }
  });

  it('Propuesta 4A: repositories execute 0 DDL on migrated DBs and auto-create tables on empty DBs', async () => {
    // 1) Fully migrated DB -> 0 DDL
    const migrated = createD1Mock({ applyMigrations: true, applySeeds: true });
    applyAllRemainingMigrations(migrated.sqlite);
    const recMigrated = wrapDbRecorder(migrated.db);
    try {
      await getIntegrationControls(recMigrated.db);
      await isIntegrationEnabled(recMigrated.db, 'saeplus');
      await getMutedNotificationKeysBySource(recMigrated.db);
      await getMutedNotificationKeys(recMigrated.db, 'adminolt');
      await getAdminOltSnapshot(recMigrated.db);
      await getSmartOltSnapshot(recMigrated.db);
      await listOrdenesSae(recMigrated.db);
      await listPushSubscriptions(recMigrated.db);
      await listNotificaciones(recMigrated.db, { limit: 10 });
      await listDerivaciones(recMigrated.db, { limit: 10 });
      await listCierres(null, { db: recMigrated.db, limit: 10 });

      assert.deepEqual(recMigrated.ddlQueries(), []);
    } finally {
      migrated.close();
    }

    // 2) Empty DB (missing tables) -> lazy ensure auto-creates on first missing-table error
    const empty = createD1Mock({ applyMigrations: false, applySeeds: false });
    const recEmpty = wrapDbRecorder(empty.db);
    try {
      const controls = await getIntegrationControls(recEmpty.db);
      assert.equal(controls.allEnabled, true);
      const muted = await getMutedNotificationKeys(recEmpty.db, 'adminolt');
      assert.deepEqual(muted, []);
      assert.equal(await getAdminOltSnapshot(recEmpty.db), null);
      const smart = await getSmartOltSnapshot(recEmpty.db);
      assert.equal(smart.hasData, false);
      const subs = await listPushSubscriptions(recEmpty.db);
      assert.deepEqual(subs, []);
      const cierres = await listCierres(null, { db: recEmpty.db, limit: 10 });
      assert.deepEqual(cierres.data, []);
      assert.equal(cierres.migrationRequired, false);
      assert.ok(recEmpty.ddlQueries().length > 0);
    } finally {
      empty.close();
    }
  });

  it('Propuesta 4B: router maps D1 quota and transient errors to 503 while preserving 500 for unexpected errors', async () => {
    const makeFailingEnv = (errMessage) => ({
      CORS_ALLOWED_ORIGINS: '*',
      AUTH_TOKEN_SECRET: 'test-secret-d1-errors',
      DB: {
        prepare() {
          const stmt = {
            bind() {
              return stmt;
            },
            async first() {
              throw new Error(errMessage);
            },
            async all() {
              throw new Error(errMessage);
            },
            async run() {
              throw new Error(errMessage);
            },
          };
          return stmt;
        },
      },
    });

    const quotaReq = new Request('https://registro-noc.workers.dev/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://noc.example' },
      body: JSON.stringify({ clave: 'test', scope: 'noc' }),
    });
    const quotaRes = await worker.fetch(
      quotaReq,
      makeFailingEnv(
        "D1_ERROR: Your account has exceeded D1's free tier daily row read limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue."
      )
    );
    assert.equal(quotaRes.status, 503);
    const quotaJson = await quotaRes.json();
    assert.equal(quotaJson.code, 'D1_QUOTA_EXCEEDED');
    assert.match(quotaJson.error, /Límite diario/i);

    const busyReq = new Request('https://registro-noc.workers.dev/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://noc.example' },
      body: JSON.stringify({ clave: 'test', scope: 'noc' }),
    });
    const busyRes = await worker.fetch(busyReq, makeFailingEnv('D1_ERROR: database is locked'));
    assert.equal(busyRes.status, 503);
    const busyJson = await busyRes.json();
    assert.equal(busyJson.code, 'D1_UNAVAILABLE');

    const genericReq = new Request('https://registro-noc.workers.dev/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://noc.example' },
      body: JSON.stringify({ clave: 'test', scope: 'noc' }),
    });
    const genericRes = await worker.fetch(genericReq, makeFailingEnv('Unexpected boom'));
    assert.equal(genericRes.status, 500);
    const genericJson = await genericRes.json();
    assert.equal(genericJson.code, 'INTERNAL_ERROR');
  });
});
