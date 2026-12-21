import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createD1Mock, createKvMock } from './helpers/d1Mock.js';
import { HttpError } from '../worker/errors.js';
import {
  dropAllUserTables,
  exportFullDatabaseBackup,
  getSystemInventory,
  listUserTables,
  purgeAllKvKeys,
} from '../worker/systemBackupRepository.js';

describe('worker/systemBackupRepository', () => {
  it('computes real inventory across D1 tables and KV (with list, without list fallback, and null kv)', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    try {
      const kv = createKvMock({
        'cierres_jornada.json': JSON.stringify([{ id: 'c1' }]),
        'extra_key': 'valor',
      });

      const inv = await getSystemInventory(db, kv);
      assert.equal(inv.tableCount > 0, true);
      assert.equal(inv.totalRows > 0, true);
      assert.equal(inv.kvKeyCount, 2);
      assert.equal(inv.tables.length, inv.tableCount);
      const sumRows = inv.tables.reduce((acc, item) => acc + item.rowCount, 0);
      assert.equal(sumRows, inv.totalRows);

      const kvWithoutList = {
        async get(key) {
          return key === 'cierres_jornada.json' ? '[]' : null;
        },
      };
      const invNoList = await getSystemInventory(db, kvWithoutList);
      assert.equal(invNoList.kvKeyCount, 1);

      const invEmptyNoList = await getSystemInventory(db, { async get() { return null; } });
      assert.equal(invEmptyNoList.kvKeyCount, 0);

      const invNullKv = await getSystemInventory(db, null);
      assert.equal(invNullKv.kvKeyCount, 0);
    } finally {
      close();
    }
  });

  it('includes tables matching xcf_* (escaped underscore in NOT LIKE) in list, export, and drop', async () => {
    const { db, sqlite, close } = createD1Mock({ applyMigrations: false, applySeeds: false });
    try {
      sqlite.exec(`
        CREATE TABLE xcf_logs (
          id INTEGER PRIMARY KEY,
          msg TEXT NOT NULL
        );
        CREATE INDEX idx_xcf_logs_msg ON xcf_logs(msg);
        INSERT INTO xcf_logs (id, msg) VALUES (1, 'ok');
      `);

      const tables = await listUserTables(db);
      assert.deepEqual(tables.map((t) => t.name), ['xcf_logs']);

      const backup = await exportFullDatabaseBackup(db, null);
      assert.equal(backup.summary.tableCount, 1);
      assert.equal(backup.summary.totalRows, 1);
      assert.ok(backup.tables.xcf_logs);
      assert.match(backup.sqlText, /CREATE TABLE xcf_logs/);
      assert.match(backup.sqlText, /CREATE INDEX idx_xcf_logs_msg/);

      const dropped = await dropAllUserTables(db);
      assert.equal(dropped.droppedCount, 1);
      assert.deepEqual(dropped.droppedTables, ['xcf_logs']);
      assert.deepEqual(await listUserTables(db), []);
    } finally {
      close();
    }
  });

  it('exports full D1 (SQL + JSON with standard escaping, NUL text, blobs, bigint, >500 pagination, indexes/views/triggers, trailing comments) and KV, and round-trips sqlText cleanly', async () => {
    const { db, sqlite, close } = createD1Mock({ applyMigrations: false, applySeeds: false });
    try {
      sqlite.exec(`
        CREATE TABLE "weird""table" (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          texto TEXT,
          texto_nul TEXT,
          nullable_col TEXT,
          num REAL,
          payload BLOB -- trailing comment
        );
        CREATE TABLE items_paginated (
          id INTEGER PRIMARY KEY,
          label TEXT NOT NULL
        );
        CREATE INDEX idx_items_label ON items_paginated(label);
        CREATE VIEW v_items_count AS SELECT COUNT(*) AS total FROM items_paginated -- view comment
        ;
        CREATE TABLE audit_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          item_id INTEGER NOT NULL
        );
        CREATE TRIGGER trg_items_after_insert AFTER INSERT ON items_paginated
        BEGIN
          INSERT INTO audit_log(item_id) VALUES (NEW.id);
        END;
      `);

      const binaryBytes = new Uint8Array([0x00, 0x01, 0xfe, 0xff, 0x41]);
      const standardText = "O'Reilly\nLine 2\r\nEnd";
      const nulText = 'Before\0After';

      sqlite
        .prepare(
          'INSERT INTO "weird""table" (texto, texto_nul, nullable_col, num, payload) VALUES (?, ?, ?, ?, ?)'
        )
        .run(standardText, nulText, null, 42.5, binaryBytes);

      const insertItem = sqlite.prepare('INSERT INTO items_paginated (id, label) VALUES (?, ?)');
      for (let i = 1; i <= 505; i += 1) {
        insertItem.run(i, `item-${i}`);
      }

      const kv = {
        async list({ cursor } = {}) {
          if (!cursor) {
            return {
              keys: [{ name: 'cierres_jornada.json', expiration: 1893456000, metadata: { v: 1 } }],
              list_complete: false,
              cursor: '1',
            };
          }
          return {
            keys: [{ name: 'config_extra.json' }],
            list_complete: true,
          };
        },
        async getWithMetadata(name) {
          if (name === 'cierres_jornada.json') {
            return { value: '[{"id":"c1"}]', metadata: { v: 1 } };
          }
          return { value: '{"ok":true}', metadata: { source: 'kv' } };
        },
      };

      const fixedNow = new Date('2026-12-20T18:30:00Z');
      const backup = await exportFullDatabaseBackup(db, kv, {
        workerName: 'registro-noc-test',
        actor: { userId: 7, nombre: 'Admin Test', rol: 'superadmin' },
        now: fixedNow,
      });

      assert.equal(backup.summary.tableCount, 3);
      assert.equal(backup.summary.totalRows, 1 + 505 + 505);
      assert.equal(backup.summary.kvKeyCount, 2);

      assert.match(backup.sqlText, /^--/m);
      assert.match(backup.sqlText, /wrangler d1 execute/i);
      assert.match(backup.sqlText, /PRAGMA foreign_keys = OFF;/);
      assert.match(backup.sqlText, /BEGIN TRANSACTION;/);
      assert.match(backup.sqlText, /COMMIT;/);
      assert.match(backup.sqlText, /PRAGMA foreign_keys = ON;/);
      assert.match(backup.sqlText, /'O''Reilly\nLine 2\r\nEnd'/);
      assert.match(backup.sqlText, /CAST\(X'4265666F7265004166746572' AS TEXT\)/);
      assert.match(backup.sqlText, /CREATE INDEX idx_items_label/);
      assert.match(backup.sqlText, /CREATE VIEW v_items_count/);
      assert.match(backup.sqlText, /CREATE TRIGGER trg_items_after_insert/);

      const parsedJson = JSON.parse(backup.jsonText);
      assert.equal(parsedJson.version, 1);
      assert.equal(parsedJson.exportedAt, '2026-12-20T18:30:00.000Z');
      assert.equal(parsedJson.exportedAtCaracas, '2026-12-20 14:30:00');
      assert.equal(parsedJson.workerName, 'registro-noc-test');
      assert.deepEqual(parsedJson.actor, { userId: 7, nombre: 'Admin Test', rol: 'superadmin' });
      assert.deepEqual(parsedJson.summary, backup.summary);
      assert.equal(parsedJson.tables.items_paginated.rowCount, 505);
      assert.equal(parsedJson.tables['weird"table'].rows[0].payload.__type, 'blob');
      assert.equal(
        parsedJson.tables['weird"table'].rows[0].payload.base64,
        Buffer.from(binaryBytes).toString('base64')
      );
      assert.deepEqual(parsedJson.kv, {
        available: true,
        keys: [
          {
            name: 'cierres_jornada.json',
            value: '[{"id":"c1"}]',
            expiration: 1893456000,
            metadata: { v: 1 },
          },
          {
            name: 'config_extra.json',
            value: '{"ok":true}',
            expiration: null,
            metadata: { source: 'kv' },
          },
        ],
      });

      // Round-trip restore into a clean in-memory SQLite database
      const restored = new DatabaseSync(':memory:');
      try {
        restored.exec(backup.sqlText);

        const restoredWeird = restored.prepare('SELECT * FROM "weird""table"').get();
        assert.equal(restoredWeird.texto, standardText);
        assert.equal(restoredWeird.texto_nul, nulText);
        assert.equal(restoredWeird.nullable_col, null);
        assert.equal(restoredWeird.num, 42.5);
        assert.deepEqual(Array.from(restoredWeird.payload), Array.from(binaryBytes));

        const restoredView = restored.prepare('SELECT total FROM v_items_count').get();
        assert.equal(restoredView.total, 505);

        const restoredAudit = restored.prepare('SELECT COUNT(*) AS cnt FROM audit_log').get();
        assert.equal(restoredAudit.cnt, 505);
      } finally {
        restored.close();
      }
    } finally {
      close();
    }
  });

  it('serializes bigint values cleanly in jsonText and restores full migrated schema with zero PRAGMA foreign_key_check violations', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    try {
      const backup = await exportFullDatabaseBackup(db, null);
      const restored = new DatabaseSync(':memory:');
      try {
        restored.exec(backup.sqlText);
        const fkErrors = restored.prepare('PRAGMA foreign_key_check').all();
        assert.deepEqual(fkErrors, []);
      } finally {
        restored.close();
      }
    } finally {
      close();
    }

    const mockBigIntDb = {
      prepare(sql) {
        return {
          bind() {
            return this;
          },
          async all() {
            if (/type = 'table'/i.test(sql)) {
              return {
                success: true,
                results: [{ name: 'big_tbl', sql: 'CREATE TABLE big_tbl (id INTEGER PRIMARY KEY)' }],
              };
            }
            if (/FROM "big_tbl"/i.test(sql)) {
              return {
                success: true,
                results: [{ id: 9007199254740993n }],
              };
            }
            return { success: true, results: [] };
          },
        };
      },
    };

    const bigBackup = await exportFullDatabaseBackup(mockBigIntDb, null);
    assert.match(bigBackup.sqlText, /VALUES \(9007199254740993\);/);
    const bigJson = JSON.parse(bigBackup.jsonText);
    assert.deepEqual(bigJson.tables.big_tbl.rows[0].id, {
      __type: 'bigint',
      value: '9007199254740993',
    });
  });

  it('purges all KV keys across paginated list({ limit: 1 }), reports real remainingCount > 10 when delete fails, and detects cyclic cursors', async () => {
    const baseKv = createKvMock({
      'k1': 'v1',
      'k2': 'v2',
      'k3': 'v3',
    });

    const limit1Kv = {
      get: baseKv.get,
      put: baseKv.put,
      delete: baseKv.delete,
      list({ cursor, prefix = '' } = {}) {
        return baseKv.list({ cursor, limit: 1, prefix });
      },
    };

    const purged = await purgeAllKvKeys(limit1Kv);
    assert.equal(purged.deletedCount, 3);
    assert.deepEqual(purged.deletedKeys, ['k1', 'k2', 'k3']);
    assert.equal(purged.remainingCount, 0);
    assert.equal(baseKv.store.size, 0);

    // Real remainingCount > 10 when delete is a no-op
    const stubbornEntries = {};
    for (let i = 1; i <= 12; i += 1) {
      stubbornEntries[`stubborn-${String(i).padStart(2, '0')}`] = `val-${i}`;
    }
    const stubbornKvBase = createKvMock(stubbornEntries);
    const stubbornKv = {
      list: stubbornKvBase.list,
      get: stubbornKvBase.get,
      async delete() {
        // intentionally fails to delete
      },
    };
    const stubbornPurge = await purgeAllKvKeys(stubbornKv);
    assert.equal(stubbornPurge.deletedCount, 12);
    assert.equal(stubbornPurge.remainingCount, 12);

    // Fallback without list when delete fails to remove cierres_jornada.json
    const stubbornFallbackKv = {
      async get(key) {
        return key === 'cierres_jornada.json' ? '[]' : null;
      },
      async delete() {
        // no-op
      },
    };
    const stubbornFallbackPurge = await purgeAllKvKeys(stubbornFallbackKv);
    assert.equal(stubbornFallbackPurge.remainingCount, 1);

    // Cyclic cursor A -> B -> A must reject with KV_LIST_TRUNCATED instead of hanging
    const cyclicKv = {
      async list({ cursor } = {}) {
        if (!cursor) {
          return { keys: [{ name: 'k1' }], list_complete: false, cursor: 'A' };
        }
        if (cursor === 'A') {
          return { keys: [{ name: 'k2' }], list_complete: false, cursor: 'B' };
        }
        return { keys: [{ name: 'k1' }], list_complete: false, cursor: 'A' };
      },
      async get(name) {
        return `val-${name}`;
      },
      async delete() {},
    };

    const { db, close } = createD1Mock({ applyMigrations: false, applySeeds: false });
    try {
      await assert.rejects(
        () => getSystemInventory(db, cyclicKv),
        (err) => err instanceof HttpError && err.status === 500 && err.code === 'KV_LIST_TRUNCATED'
      );
      await assert.rejects(
        () => exportFullDatabaseBackup(db, cyclicKv),
        (err) => err instanceof HttpError && err.status === 500 && err.code === 'KV_LIST_TRUNCATED'
      );
      await assert.rejects(
        () => purgeAllKvKeys(cyclicKv),
        (err) => err instanceof HttpError && err.status === 500 && err.code === 'KV_LIST_TRUNCATED'
      );
    } finally {
      close();
    }

    const nullPurge = await purgeAllKvKeys(null);
    assert.deepEqual(nullPurge, { deletedCount: 0, deletedKeys: [], remainingCount: 0 });
  });

  it('drops all user tables and user views in multiple passes with PRAGMA foreign_keys = ON and is idempotent when empty', async () => {
    const { db, sqlite, close } = createD1Mock({ applyMigrations: false, applySeeds: false });
    try {
      const emptyDrop = await dropAllUserTables(db);
      assert.deepEqual(emptyDrop, {
        droppedCount: 0,
        droppedTables: [],
        remainingTables: [],
      });

      // Alphabetical order puts aaa_parent BEFORE mmm_middle BEFORE zzz_child
      sqlite.exec(`
        PRAGMA foreign_keys = ON;
        CREATE TABLE aaa_parent (id INTEGER PRIMARY KEY);
        CREATE TABLE mmm_middle (
          id INTEGER PRIMARY KEY,
          parent_id INTEGER NOT NULL REFERENCES aaa_parent(id)
        );
        CREATE TABLE zzz_child (
          id INTEGER PRIMARY KEY,
          middle_id INTEGER NOT NULL REFERENCES mmm_middle(id)
        );
        CREATE VIEW v_summary AS SELECT COUNT(*) AS total FROM zzz_child;
        INSERT INTO aaa_parent (id) VALUES (1);
        INSERT INTO mmm_middle (id, parent_id) VALUES (10, 1);
        INSERT INTO zzz_child (id, middle_id) VALUES (100, 10);
      `);

      const dropRes = await dropAllUserTables(db);
      assert.equal(dropRes.droppedCount, 3);
      assert.deepEqual(dropRes.remainingTables, []);
      assert.deepEqual(new Set(dropRes.droppedTables), new Set(['aaa_parent', 'mmm_middle', 'zzz_child']));

      const tablesAfter = await listUserTables(db);
      assert.equal(tablesAfter.length, 0);

      const viewsAfter = sqlite
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'view' AND lower(name) NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND lower(name) NOT LIKE '\\_cf\\_%' ESCAPE '\\'"
        )
        .all();
      assert.equal(viewsAfter.length, 0);
    } finally {
      close();
    }
  });

  it('drops full migrated & seeded D1 schema cleanly with foreign_keys = ON and throws D1_DROP_INCOMPLETE with lastErrors if a table cannot be dropped', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    try {
      const initialTables = await listUserTables(db);
      assert.equal(initialTables.length > 0, true);

      const res = await dropAllUserTables(db);
      assert.equal(res.droppedCount, initialTables.length);
      assert.deepEqual(res.remainingTables, []);
      assert.deepEqual(await listUserTables(db), []);
    } finally {
      close();
    }

    const stuckDb = {
      prepare(sql) {
        return {
          bind() {
            return this;
          },
          async all() {
            if (/type = 'table'/i.test(sql)) {
              return { success: true, results: [{ name: 'stuck_table', sql: 'CREATE TABLE stuck_table (id INT)' }] };
            }
            return { success: true, results: [] };
          },
          async run() {
            if (/DROP TABLE/i.test(sql)) {
              throw new Error('FOREIGN KEY constraint failed');
            }
            return { success: true, results: [], meta: {} };
          },
        };
      },
    };

    await assert.rejects(
      () => dropAllUserTables(stuckDb),
      (err) =>
        err instanceof HttpError &&
        err.status === 500 &&
        err.code === 'D1_DROP_INCOMPLETE' &&
        Array.isArray(err.details?.remainingTables) &&
        err.details.remainingTables.includes('stuck_table') &&
        err.details?.lastErrors?.stuck_table === 'FOREIGN KEY constraint failed'
    );
  });

  it('uses db.batch() in inventory, export, and dropAllUserTables to stay under Cloudflare Workers Free 50-query limit', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const kv = createKvMock({ 'cierres_jornada.json': '{"cierres":[]}' });
    let d1Invocations = 0;
    let batchCalls = 0;
    let inBatch = false;
    const countedDb = {
      prepare(sql) {
        const stmt = db.prepare(sql);
        const origAll = stmt.all.bind(stmt);
        const origFirst = stmt.first.bind(stmt);
        const origRun = stmt.run.bind(stmt);
        stmt.all = async (...args) => {
          if (!inBatch) d1Invocations += 1;
          return origAll(...args);
        };
        stmt.first = async (...args) => {
          if (!inBatch) d1Invocations += 1;
          return origFirst(...args);
        };
        stmt.run = async (...args) => {
          if (!inBatch) d1Invocations += 1;
          return origRun(...args);
        };
        return stmt;
      },
      async batch(stmts) {
        d1Invocations += 1;
        batchCalls += 1;
        inBatch = true;
        try {
          return await db.batch(stmts);
        } finally {
          inBatch = false;
        }
      },
    };

    try {
      d1Invocations = 0;
      batchCalls = 0;
      const inv = await getSystemInventory(countedDb, kv);
      assert.ok(inv.tableCount >= 10);
      assert.ok(batchCalls >= 1, 'inventory should use db.batch()');
      assert.ok(d1Invocations <= 4, `expected <= 4 D1 calls for inventory, got ${d1Invocations}`);

      d1Invocations = 0;
      batchCalls = 0;
      const backup = await exportFullDatabaseBackup(countedDb, kv, {
        workerName: 'registro-noc',
        actor: { userId: 1, nombre: 'Super', rol: 'superadmin' },
      });
      assert.equal(backup.summary.tableCount, inv.tableCount);
      assert.ok(batchCalls >= 1, 'export should use db.batch()');
      assert.ok(d1Invocations <= 5, `expected <= 5 D1 calls for initial export, got ${d1Invocations}`);

      d1Invocations = 0;
      batchCalls = 0;
      const dropped = await dropAllUserTables(countedDb);
      assert.equal(dropped.droppedCount, inv.tableCount);
      assert.deepEqual(dropped.remainingTables, []);
      assert.ok(batchCalls >= 1, 'drop should use db.batch()');
      assert.ok(d1Invocations <= 8, `expected <= 8 D1 calls for drop, got ${d1Invocations}`);
    } finally {
      close();
    }
  });
});
