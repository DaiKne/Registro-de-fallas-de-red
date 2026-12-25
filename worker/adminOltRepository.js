/**
 * D1 repository helpers for persisting and reading the latest AdminOLT monitor snapshot.
 */

import { nowCaracasSql } from './mappers.js';
import { withEnsuredSchema } from './schemaGuard.js';

export const DEFAULT_ADMINOLT_SNAPSHOT_MAX_AGE_MS = 120_000;

function parseSnapshotJson(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      !Array.isArray(parsed.olts) ||
      !Array.isArray(parsed.hubOnus)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Ensures the adminolt_snapshot D1 table exists idempotently.
 */
export async function ensureAdminOltSnapshotTable(db) {
  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS adminolt_snapshot (' +
        'id INTEGER PRIMARY KEY CHECK (id = 1), ' +
        'snapshot_json TEXT NOT NULL, ' +
        'fetched_at TEXT NOT NULL, ' +
        'excluded_count INTEGER NOT NULL DEFAULT 0, ' +
        'updated_at TEXT NOT NULL' +
        ')'
    )
    .run();
}

/**
 * Persists the latest AdminOLT monitor snapshot in D1 row id=1.
 */
export async function saveAdminOltSnapshot(db, snapshot) {
  if (
    !db ||
    !snapshot ||
    typeof snapshot !== 'object' ||
    !Array.isArray(snapshot.olts) ||
    !Array.isArray(snapshot.hubOnus)
  ) {
    return null;
  }

  const fetchedAt = String(snapshot.fetchedAt || new Date().toISOString()).trim();
  const rawExcluded = Number(snapshot.excludedCount);
  const excludedCount = Number.isFinite(rawExcluded) ? Math.max(0, Math.trunc(rawExcluded)) : 0;
  const snapshotJson = JSON.stringify({
    olts: snapshot.olts,
    hubOnus: snapshot.hubOnus,
  });
  const updatedAt = nowCaracasSql();

  await withEnsuredSchema(db, ensureAdminOltSnapshotTable, () =>
    db
      .prepare(
        'INSERT INTO adminolt_snapshot (id, snapshot_json, fetched_at, excluded_count, updated_at) ' +
          'VALUES (1, ?, ?, ?, ?) ' +
          'ON CONFLICT(id) DO UPDATE SET ' +
          'snapshot_json = excluded.snapshot_json, ' +
          'fetched_at = excluded.fetched_at, ' +
          'excluded_count = excluded.excluded_count, ' +
          'updated_at = excluded.updated_at'
      )
      .bind(snapshotJson, fetchedAt, excludedCount, updatedAt)
      .run()
  );

  return {
    fetchedAt,
    excludedCount,
    updatedAt,
  };
}

/**
 * Reads the persisted AdminOLT monitor snapshot from D1 and computes freshness metadata.
 */
export async function getAdminOltSnapshot(
  db,
  { nowMs = Date.now(), maxAgeMs = DEFAULT_ADMINOLT_SNAPSHOT_MAX_AGE_MS } = {}
) {
  if (!db) {
    return null;
  }

  const row = await withEnsuredSchema(db, ensureAdminOltSnapshotTable, () =>
    db
      .prepare(
        'SELECT snapshot_json, fetched_at, excluded_count FROM adminolt_snapshot WHERE id = 1 LIMIT 1'
      )
      .first()
  );

  if (!row) {
    return null;
  }

  const parsed = parseSnapshotJson(row.snapshot_json);
  if (!parsed) {
    return null;
  }

  const fetchedAt = String(row.fetched_at || '').trim();
  const fetchedMs = Date.parse(fetchedAt);
  const ageMs = Number.isFinite(fetchedMs) ? Math.max(0, nowMs - fetchedMs) : Number.POSITIVE_INFINITY;
  const isFresh = Number.isFinite(fetchedMs) && ageMs < maxAgeMs;
  const rawExcluded = Number(row.excluded_count ?? 0);

  return {
    olts: parsed.olts,
    hubOnus: parsed.hubOnus,
    excludedCount: Number.isFinite(rawExcluded) ? Math.max(0, Math.trunc(rawExcluded)) : 0,
    fetchedAt,
    ageMs,
    isFresh,
    fromCache: true,
  };
}
