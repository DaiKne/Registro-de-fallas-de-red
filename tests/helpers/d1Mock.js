import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function toPlainObject(row) {
  if (!row || typeof row !== 'object') return row;
  return { ...row };
}

class D1PreparedStatementMock {
  constructor(sqlite, sql, boundValues = []) {
    this.sqlite = sqlite;
    this.sql = sql;
    this.boundValues = boundValues;
  }

  bind(...values) {
    return new D1PreparedStatementMock(this.sqlite, this.sql, values);
  }

  _executeAll() {
    const stmt = this.sqlite.prepare(this.sql);
    const rows = stmt.all(...this.boundValues);
    return rows.map(toPlainObject);
  }

  _executeRun() {
    if (/\bRETURNING\b/i.test(this.sql)) {
      const rows = this._executeAll();
      return {
        success: true,
        results: rows,
        meta: {
          changes: rows.length,
          last_row_id: rows.length && rows[0].id !== undefined ? Number(rows[0].id) : 0,
        },
      };
    }

    const stmt = this.sqlite.prepare(this.sql);
    const info = stmt.run(...this.boundValues);
    return {
      success: true,
      results: [],
      meta: {
        changes: Number(info?.changes ?? 0),
        last_row_id: Number(info?.lastInsertRowid ?? 0),
      },
    };
  }

  async first(columnName = null) {
    const rows = this._executeAll();
    const row = rows.length ? rows[0] : null;
    if (!row) return null;
    if (typeof columnName === 'string' && columnName.length > 0) {
      return Object.prototype.hasOwnProperty.call(row, columnName) ? row[columnName] : null;
    }
    return row;
  }

  async all() {
    const results = this._executeAll();
    return {
      success: true,
      results,
      meta: { changes: 0, last_row_id: 0 },
    };
  }

  async run() {
    return this._executeRun();
  }
}

export function createD1Mock({ applyMigrations = true, applySeeds = true } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');

  const rootDir = process.cwd();
  if (applyMigrations) {
    const schemaSql = fs.readFileSync(path.join(rootDir, 'migrations', '0001_initial_schema.sql'), 'utf8');
    sqlite.exec(schemaSql);
    const pushSql = fs.readFileSync(path.join(rootDir, 'migrations', '0003_push_subscriptions.sql'), 'utf8');
    sqlite.exec(pushSql);
    const adminOltPushSql = fs.readFileSync(
      path.join(rootDir, 'migrations', '0004_push_adminolt_state.sql'),
      'utf8'
    );
    sqlite.exec(adminOltPushSql);
    const cierresSql = fs.readFileSync(
      path.join(rootDir, 'migrations', '0005_cierres_jornada.sql'),
      'utf8'
    );
    sqlite.exec(cierresSql);
    const usuariosDerivacionesSql = fs.readFileSync(
      path.join(rootDir, 'migrations', '0009_usuarios_derivaciones.sql'),
      'utf8'
    );
    sqlite.exec(usuariosDerivacionesSql);
    const derivVistoRecibidoSql = fs.readFileSync(
      path.join(rootDir, 'migrations', '0010_derivaciones_visto_recibido.sql'),
      'utf8'
    );
    sqlite.exec(derivVistoRecibidoSql);
    const derivOcultoSql = fs.readFileSync(
      path.join(rootDir, 'migrations', '0011_derivaciones_oculto.sql'),
      'utf8'
    );
    sqlite.exec(derivOcultoSql);
    const derivNotifSql = fs.readFileSync(
      path.join(rootDir, 'migrations', '0012_derivaciones_operaciones_notificaciones.sql'),
      'utf8'
    );
    sqlite.exec(derivNotifSql);
    const notifCatIdxSql = fs.readFileSync(
      path.join(rootDir, 'migrations', '0015_notificaciones_destino_categoria_idx.sql'),
      'utf8'
    );
    sqlite.exec(notifCatIdxSql);
  }
  if (applySeeds) {
    const seedSql = fs.readFileSync(path.join(rootDir, 'migrations', '0002_seed_catalogs.sql'), 'utf8');
    sqlite.exec(seedSql);
  }

  const db = {
    prepare(sql) {
      return new D1PreparedStatementMock(sqlite, sql, []);
    },
    async batch(statements) {
      if (!Array.isArray(statements) || statements.length === 0) {
        return [];
      }
      sqlite.exec('BEGIN');
      try {
        const results = [];
        for (const stmt of statements) {
          if (!(stmt instanceof D1PreparedStatementMock)) {
            throw new TypeError('D1 batch expects prepared statements');
          }
          if (/^\s*(SELECT|PRAGMA|WITH)\b/i.test(stmt.sql) || /\bRETURNING\b/i.test(stmt.sql)) {
            results.push(await stmt.all());
          } else {
            results.push(await stmt.run());
          }
        }
        sqlite.exec('COMMIT');
        return results;
      } catch (err) {
        try {
          sqlite.exec('ROLLBACK');
        } catch {
          // ignore rollback error
        }
        throw err;
      }
    },
    async exec(sql) {
      sqlite.exec(sql);
      return { count: 1, duration: 0 };
    },
  };

  return {
    db,
    sqlite,
    close() {
      sqlite.close();
    },
  };
}

export function createKvMock(initialEntries = {}) {
  const store = new Map(Object.entries(initialEntries));
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      store.set(key, String(value));
    },
    async delete(key) {
      store.delete(key);
    },
    async list({ cursor, limit = 1000, prefix = '' } = {}) {
      const normalizedPrefix = typeof prefix === 'string' ? prefix : '';
      const parsedLimit =
        Number.isFinite(Number(limit)) && Number(limit) > 0
          ? Math.min(1000, Math.floor(Number(limit)))
          : 1000;
      const startIndex =
        cursor !== undefined && cursor !== null && cursor !== ''
          ? Math.max(0, Number.parseInt(String(cursor), 10) || 0)
          : 0;

      const matchingKeys = Array.from(store.keys())
        .filter((name) => name.startsWith(normalizedPrefix))
        .sort();

      const page = matchingKeys.slice(startIndex, startIndex + parsedLimit);
      const nextIndex = startIndex + page.length;
      const listComplete = nextIndex >= matchingKeys.length;

      const result = {
        keys: page.map((name) => ({ name })),
        list_complete: listComplete,
      };
      if (!listComplete) {
        result.cursor = String(nextIndex);
      }
      return result;
    },
  };
}
