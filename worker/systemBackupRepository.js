/**
 * D1 full SQL/JSON backup, KV export/purge, and FK-tolerant multi-pass teardown helpers.
 */

import { HttpError } from './errors.js';
import { nowCaracasSql } from './mappers.js';

const TABLE_BATCH_SIZE = 500;
const KV_LIST_LIMIT = 1000;
const KV_FALLBACK_KEY = 'cierres_jornada.json';
const SYSTEM_NAME_FILTER =
  "lower(name) NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND lower(name) NOT LIKE '\\_cf\\_%' ESCAPE '\\'";

function assertDb(db) {
  if (!db || typeof db.prepare !== 'function') {
    throw new HttpError(500, 'Base de datos D1 no configurada', 'D1_NOT_BOUND');
  }
}

function quoteIdentifier(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function hasTrailingLineComment(sql) {
  const lastNewline = sql.lastIndexOf('\n');
  const lastLine = lastNewline === -1 ? sql : sql.slice(lastNewline + 1);
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < lastLine.length; i += 1) {
    const ch = lastLine[i];
    if (ch === "'" && !inDouble) {
      if (inSingle && lastLine[i + 1] === "'") {
        i += 1;
      } else {
        inSingle = !inSingle;
      }
    } else if (ch === '"' && !inSingle) {
      if (inDouble && lastLine[i + 1] === '"') {
        i += 1;
      } else {
        inDouble = !inDouble;
      }
    } else if (ch === '-' && lastLine[i + 1] === '-' && !inSingle && !inDouble) {
      return true;
    }
  }
  return false;
}

function ensureSemicolon(sql) {
  const trimmed = String(sql ?? '').trim();
  if (!trimmed) return '';
  if (hasTrailingLineComment(trimmed)) {
    return `${trimmed}\n;`;
  }
  const withoutSemi = trimmed.replace(/;+\s*$/, '');
  return withoutSemi ? `${withoutSemi};` : '';
}

function sanitizeCommentValue(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
}

function toUint8Array(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return null;
}

function bytesToHex(bytes) {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0').toUpperCase();
  }
  return hex;
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

/**
 * Formats a JS/SQLite column value into a safe SQLite SQL literal.
 */
export function sqlLiteral(val) {
  if (val === null || val === undefined) {
    return 'NULL';
  }
  if (typeof val === 'boolean') {
    return val ? '1' : '0';
  }
  if (typeof val === 'number') {
    return Number.isFinite(val) ? String(val) : 'NULL';
  }
  if (typeof val === 'bigint') {
    return String(val);
  }

  const bytes = toUint8Array(val);
  if (bytes) {
    return `X'${bytesToHex(bytes)}'`;
  }

  if (typeof val === 'string') {
    if (val.includes('\0')) {
      const utf8 = new TextEncoder().encode(val);
      return `CAST(X'${bytesToHex(utf8)}' AS TEXT)`;
    }
    return `'${val.replace(/'/g, "''")}'`;
  }

  return sqlLiteral(JSON.stringify(val));
}

function serializeValueForJson(val) {
  if (typeof val === 'bigint') {
    return {
      __type: 'bigint',
      value: val.toString(),
    };
  }
  const bytes = toUint8Array(val);
  if (bytes) {
    return {
      __type: 'blob',
      base64: bytesToBase64(bytes),
    };
  }
  return val;
}

function serializeRowForJson(row) {
  if (!row || typeof row !== 'object') {
    return row;
  }
  const out = {};
  for (const key of Object.keys(row)) {
    out[key] = serializeValueForJson(row[key]);
  }
  return out;
}

async function listAllKvEntries(kv) {
  if (!kv) {
    return { available: false, hasList: false, entries: [] };
  }

  if (typeof kv.list === 'function') {
    const entries = [];
    const seenCursors = new Set();
    const seenNames = new Set();
    let cursor = undefined;
    let guard = 0;

    while (guard < 10000) {
      guard += 1;
      const page = await kv.list(
        cursor !== undefined ? { cursor, limit: KV_LIST_LIMIT } : { limit: KV_LIST_LIMIT }
      );
      const keys = Array.isArray(page?.keys) ? page.keys : [];
      for (const entry of keys) {
        if (entry && typeof entry.name === 'string' && !seenNames.has(entry.name)) {
          seenNames.add(entry.name);
          entries.push({
            name: entry.name,
            expiration: entry.expiration ?? null,
            metadata: entry.metadata ?? null,
          });
        }
      }

      if (page?.list_complete === true) {
        return { available: true, hasList: true, entries };
      }

      const nextCursor = page?.cursor;
      if (typeof nextCursor !== 'string' || nextCursor === '' || seenCursors.has(nextCursor)) {
        throw new HttpError(500, 'Cursor cíclico o incompleto al listar KV', 'KV_LIST_TRUNCATED');
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }

    throw new HttpError(500, 'Cursor cíclico o incompleto al listar KV', 'KV_LIST_TRUNCATED');
  }

  const canReadOrDelete =
    typeof kv.get === 'function' ||
    typeof kv.getWithMetadata === 'function' ||
    typeof kv.delete === 'function';

  return {
    available: canReadOrDelete,
    hasList: false,
    entries: canReadOrDelete ? [{ name: KV_FALLBACK_KEY, expiration: null, metadata: null }] : [],
  };
}

async function readKvValueAndMetadata(kv, entry) {
  if (typeof kv.getWithMetadata === 'function') {
    const res = await kv.getWithMetadata(entry.name, 'text');
    return {
      value: res?.value ?? null,
      expiration: res?.expiration ?? entry.expiration ?? null,
      metadata: res?.metadata ?? entry.metadata ?? null,
    };
  }
  if (typeof kv.get === 'function') {
    const value = await kv.get(entry.name, 'text');
    return {
      value: value ?? null,
      expiration: entry.expiration ?? null,
      metadata: entry.metadata ?? null,
    };
  }
  return {
    value: null,
    expiration: entry.expiration ?? null,
    metadata: entry.metadata ?? null,
  };
}

async function listSchemaObjects(db) {
  const result = await db
    .prepare(
      `SELECT type, name, sql FROM sqlite_master WHERE type IN ('index', 'trigger', 'view') ` +
        `AND ${SYSTEM_NAME_FILTER} AND sql IS NOT NULL ` +
        "ORDER BY CASE type WHEN 'index' THEN 1 WHEN 'view' THEN 2 WHEN 'trigger' THEN 3 ELSE 4 END, name ASC"
    )
    .all();

  return (result?.results ?? []).map((row) => ({
    type: String(row.type),
    name: String(row.name),
    sql: String(row.sql),
  }));
}

async function listUserViews(db) {
  const result = await db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'view' AND ${SYSTEM_NAME_FILTER} AND sql IS NOT NULL ORDER BY name ASC`
    )
    .all();

  return (result?.results ?? []).map((row) => String(row.name));
}

/**
 * Lists all user-defined tables in D1 ordered deterministically by name.
 */
export async function listUserTables(db) {
  assertDb(db);
  const result = await db
    .prepare(
      `SELECT name, sql FROM sqlite_master WHERE type = 'table' AND ${SYSTEM_NAME_FILTER} AND sql IS NOT NULL ORDER BY name ASC`
    )
    .all();

  return (result?.results ?? []).map((row) => ({
    name: String(row.name),
    sql: String(row.sql),
  }));
}

/**
 * Computes current inventory counts for D1 tables/rows and KV keys.
 */
export async function getSystemInventory(db, kv) {
  const userTables = await listUserTables(db);
  const tables = [];
  let totalRows = 0;

  if (userTables.length > 0 && typeof db.batch === 'function') {
    const stmts = userTables.map((table) =>
      db.prepare(`SELECT COUNT(*) AS total FROM ${quoteIdentifier(table.name)}`)
    );
    const batchResults = await db.batch(stmts);
    for (let i = 0; i < userTables.length; i += 1) {
      const rowCount = Number(batchResults?.[i]?.results?.[0]?.total ?? 0);
      tables.push({ name: userTables[i].name, rowCount });
      totalRows += rowCount;
    }
  } else {
    for (const table of userTables) {
      const countRow = await db
        .prepare(`SELECT COUNT(*) AS total FROM ${quoteIdentifier(table.name)}`)
        .first();
      const rowCount = Number(countRow?.total ?? 0);
      tables.push({ name: table.name, rowCount });
      totalRows += rowCount;
    }
  }

  let kvKeyCount = 0;
  const kvListing = await listAllKvEntries(kv);
  if (kvListing.available) {
    if (kvListing.hasList) {
      kvKeyCount = kvListing.entries.length;
    } else if (typeof kv?.getWithMetadata === 'function' || typeof kv?.get === 'function') {
      const fallbackRead = await readKvValueAndMetadata(kv, kvListing.entries[0]);
      if (fallbackRead.value !== null && fallbackRead.value !== undefined) {
        kvKeyCount = 1;
      }
    }
  }

  return {
    tableCount: tables.length,
    totalRows,
    kvKeyCount,
    tables,
  };
}

/**
 * Exports a full D1 SQL + JSON snapshot along with all KV entries.
 */
export async function exportFullDatabaseBackup(db, kv, options = {}) {
  const nowDate =
    options?.now instanceof Date && !Number.isNaN(options.now.getTime())
      ? options.now
      : new Date();
  const workerName =
    typeof options?.workerName === 'string' && options.workerName.trim() !== ''
      ? options.workerName.trim()
      : null;
  const actor =
    options?.actor && typeof options.actor === 'object' ? options.actor : null;

  const userTables = await listUserTables(db);
  const schemaObjects = await listSchemaObjects(db);

  const tables = {};
  const jsonTables = {};
  const insertStatements = [];
  let totalRows = 0;

  const initialBatchResults =
    userTables.length > 0 && typeof db.batch === 'function'
      ? await db.batch(
          userTables.map((table) =>
            db
              .prepare(`SELECT * FROM ${quoteIdentifier(table.name)} LIMIT ? OFFSET ?`)
              .bind(TABLE_BATCH_SIZE, 0)
          )
        )
      : null;

  for (let tableIdx = 0; tableIdx < userTables.length; tableIdx += 1) {
    const table = userTables[tableIdx];
    const quotedTable = quoteIdentifier(table.name);
    const rows = [];
    let offset = 0;

    while (true) {
      const batch =
        offset === 0 && initialBatchResults
          ? initialBatchResults[tableIdx]
          : await db
              .prepare(`SELECT * FROM ${quotedTable} LIMIT ? OFFSET ?`)
              .bind(TABLE_BATCH_SIZE, offset)
              .all();
      const batchRows = Array.isArray(batch?.results) ? batch.results : [];
      if (batchRows.length === 0) {
        break;
      }
      rows.push(...batchRows);
      offset += batchRows.length;
      if (batchRows.length < TABLE_BATCH_SIZE) {
        break;
      }
    }

    totalRows += rows.length;
    tables[table.name] = {
      sql: table.sql,
      rowCount: rows.length,
      rows,
    };
    jsonTables[table.name] = {
      sql: table.sql,
      rowCount: rows.length,
      rows: rows.map(serializeRowForJson),
    };

    for (const row of rows) {
      const cols = Object.keys(row);
      if (cols.length === 0) continue;
      const colList = cols.map(quoteIdentifier).join(', ');
      const valList = cols.map((col) => sqlLiteral(row[col])).join(', ');
      insertStatements.push(`INSERT INTO ${quotedTable} (${colList}) VALUES (${valList});`);
    }
  }

  const kvListing = await listAllKvEntries(kv);
  const kvKeys = [];
  if (kvListing.available) {
    for (const entry of kvListing.entries) {
      const { value, expiration, metadata } = await readKvValueAndMetadata(kv, entry);
      if (!kvListing.hasList && (value === null || value === undefined)) {
        continue;
      }
      kvKeys.push({
        name: entry.name,
        value,
        expiration,
        metadata,
      });
    }
  }

  const kvData = {
    available: Boolean(kv && kvListing.available),
    keys: kvKeys,
  };

  const summary = {
    tableCount: userTables.length,
    totalRows,
    kvKeyCount: kvKeys.length,
  };

  const exportedAt = nowDate.toISOString();
  const exportedAtCaracas = nowCaracasSql(nowDate);
  const actorLabel = actor
    ? sanitizeCommentValue(
        [actor.userId ?? '', actor.nombre ?? '', actor.rol ?? '']
          .filter((part) => part !== '')
          .join(' / ')
      )
    : 'N/A';

  const sqlLines = [
    '-- Registro NOC - Full D1 Backup',
    '-- Formato SQLite estandar (PRAGMA foreign_keys = OFF; BEGIN TRANSACTION; ... COMMIT; PRAGMA foreign_keys = ON;).',
    '-- Nota para Cloudflare D1: si se importa con `cf d1 query` o `wrangler d1 execute --file`, retirar BEGIN/COMMIT y PRAGMA foreign_keys (D1 gestiona transacciones automaticamente y recomienda PRAGMA defer_foreign_keys = ON o respetar el orden FK).',
    `-- Exported At (UTC): ${sanitizeCommentValue(exportedAt)}`,
    `-- Exported At (America/Caracas): ${sanitizeCommentValue(exportedAtCaracas)}`,
    `-- Worker: ${sanitizeCommentValue(workerName ?? 'N/A')}`,
    `-- Actor: ${actorLabel || 'N/A'}`,
    `-- Summary: tables=${summary.tableCount}, rows=${summary.totalRows}, kvKeys=${summary.kvKeyCount}`,
    '',
    'PRAGMA foreign_keys = OFF;',
    'BEGIN TRANSACTION;',
    '',
  ];

  for (const table of userTables) {
    sqlLines.push(ensureSemicolon(table.sql));
  }

  if (insertStatements.length > 0) {
    sqlLines.push('');
    sqlLines.push(...insertStatements);
  }

  if (schemaObjects.length > 0) {
    sqlLines.push('');
    for (const obj of schemaObjects) {
      sqlLines.push(ensureSemicolon(obj.sql));
    }
  }

  sqlLines.push('');
  sqlLines.push('COMMIT;');
  sqlLines.push('PRAGMA foreign_keys = ON;');
  sqlLines.push('');

  const sqlText = sqlLines.join('\n');
  const jsonText = JSON.stringify(
    {
      version: 1,
      exportedAt,
      exportedAtCaracas,
      workerName,
      actor,
      summary,
      tables: jsonTables,
      kv: kvData,
    },
    null,
    2
  );

  return {
    sqlText,
    jsonText,
    summary,
    tables,
    kv: kvData,
  };
}

/**
 * Deletes all keys from KV using paginated list + delete and verifies remaining count.
 */
export async function purgeAllKvKeys(kv) {
  if (!kv) {
    return {
      deletedCount: 0,
      deletedKeys: [],
      remainingCount: 0,
    };
  }

  const kvListing = await listAllKvEntries(kv);
  const deletedKeys = [];

  if (kvListing.hasList) {
    for (const entry of kvListing.entries) {
      await kv.delete(entry.name);
      deletedKeys.push(entry.name);
    }

    const remainingListing = await listAllKvEntries(kv);
    return {
      deletedCount: deletedKeys.length,
      deletedKeys,
      remainingCount: remainingListing.entries.length,
    };
  }

  if (typeof kv.delete === 'function') {
    let shouldDelete = true;
    if (typeof kv.get === 'function') {
      const existing = await kv.get(KV_FALLBACK_KEY, 'text');
      shouldDelete = existing !== null && existing !== undefined;
    }
    if (shouldDelete) {
      await kv.delete(KV_FALLBACK_KEY);
      deletedKeys.push(KV_FALLBACK_KEY);
    }
  }

  let remainingCount = 0;
  if (typeof kv.get === 'function') {
    const afterDelete = await kv.get(KV_FALLBACK_KEY, 'text');
    remainingCount = afterDelete !== null && afterDelete !== undefined ? 1 : 0;
  }

  return {
    deletedCount: deletedKeys.length,
    deletedKeys,
    remainingCount,
  };
}

/**
 * Drops all user views and user tables in D1 using multiple rounds to tolerate PRAGMA foreign_keys = ON.
 */
export async function dropAllUserTables(db) {
  const initialTables = await listUserTables(db);
  const initialViews = await listUserViews(db);

  if (initialTables.length === 0 && initialViews.length === 0) {
    return {
      droppedCount: 0,
      droppedTables: [],
      remainingTables: [],
    };
  }

  const lastErrors = {};

  if (initialViews.length > 0) {
    if (typeof db.batch === 'function') {
      try {
        await db.batch(
          initialViews.map((viewName) =>
            db.prepare(`DROP VIEW IF EXISTS ${quoteIdentifier(viewName)}`)
          )
        );
      } catch {
        for (const viewName of initialViews) {
          try {
            await db.prepare(`DROP VIEW IF EXISTS ${quoteIdentifier(viewName)}`).run();
          } catch (err) {
            lastErrors[`view:${viewName}`] = err instanceof Error ? err.message : String(err);
          }
        }
      }
    } else {
      for (const viewName of initialViews) {
        try {
          await db.prepare(`DROP VIEW IF EXISTS ${quoteIdentifier(viewName)}`).run();
        } catch (err) {
          lastErrors[`view:${viewName}`] = err instanceof Error ? err.message : String(err);
        }
      }
    }
  }

  let pending = initialTables.map((t) => t.name);
  const droppedTables = [];

  if (pending.length > 0 && typeof db.batch === 'function') {
    try {
      await db.batch(
        pending.map((tableName) =>
          db.prepare(`DROP TABLE IF EXISTS ${quoteIdentifier(tableName)}`)
        )
      );
      droppedTables.push(...pending);
      pending = [];
    } catch {
      // Fallback to multi-round individual drops when FK constraints block batch order
    }
  }

  const maxRounds = pending.length + 2;

  for (let round = 0; round < maxRounds && pending.length > 0; round += 1) {
    let droppedInRound = 0;
    const nextPending = [];

    for (const tableName of pending) {
      try {
        await db.prepare(`DROP TABLE IF EXISTS ${quoteIdentifier(tableName)}`).run();
        delete lastErrors[tableName];
        droppedTables.push(tableName);
        droppedInRound += 1;
      } catch (err) {
        lastErrors[tableName] = err instanceof Error ? err.message : String(err);
        nextPending.push(tableName);
      }
    }

    pending = nextPending;
    if (droppedInRound === 0) {
      break;
    }
  }

  const remainingTables = (await listUserTables(db)).map((t) => t.name);
  const remainingViews = await listUserViews(db);

  if (remainingTables.length > 0 || remainingViews.length > 0) {
    throw new HttpError(
      500,
      'No se pudieron eliminar todas las tablas de la base de datos',
      'D1_DROP_INCOMPLETE',
      { remainingTables, remainingViews, lastErrors }
    );
  }

  return {
    droppedCount: droppedTables.length,
    droppedTables,
    remainingTables: [],
  };
}
