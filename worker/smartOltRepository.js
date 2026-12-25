/**
 * D1 repository and bearer authentication helpers for the SmartOLT monitor snapshot.
 */

import {
  computeSnapshotFreshness,
  validateSmartOltIngestPayload,
} from '../js/domain/smartOlt.js';
import { HttpError } from './errors.js';
import { nowCaracasSql } from './mappers.js';
import { withEnsuredSchema } from './schemaGuard.js';

const DEFAULT_AGENT_HEALTH = Object.freeze({ status: 'unknown' });

/**
 * Compares two strings in constant time without short-circuiting on character mismatch.
 */
function constantTimeEqual(a, b) {
  const strA = String(a ?? '');
  const strB = String(b ?? '');
  const maxLen = Math.max(strA.length, strB.length);
  let diff = strA.length ^ strB.length;
  for (let i = 0; i < maxLen; i += 1) {
    const codeA = i < strA.length ? strA.charCodeAt(i) : 0;
    const codeB = i < strB.length ? strB.charCodeAt(i) : 0;
    diff |= codeA ^ codeB;
  }
  return diff === 0;
}

function parseJsonObject(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function extractCollectedAt(payload) {
  if (typeof payload?.collectedAt === 'string' && payload.collectedAt.trim() !== '') {
    return payload.collectedAt.trim();
  }
  if (typeof payload?.snapshot?.collectedAt === 'string' && payload.snapshot.collectedAt.trim() !== '') {
    return payload.snapshot.collectedAt.trim();
  }
  return null;
}

/**
 * Ensures SmartOLT monitor D1 tables exist idempotently.
 */
export async function ensureSmartOltTables(db) {
  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS smartolt_snapshot (' +
        'id INTEGER PRIMARY KEY CHECK (id = 1), ' +
        'snapshot_json TEXT, ' +
        'agent_health_json TEXT NOT NULL, ' +
        'collected_at TEXT, ' +
        'received_at TEXT, ' +
        'updated_at TEXT NOT NULL' +
        ')'
    )
    .run();

  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS push_smartolt_state (' +
        'id INTEGER PRIMARY KEY CHECK (id = 1), ' +
        "states_json TEXT NOT NULL DEFAULT '{}', " +
        'updated_at TEXT NOT NULL' +
        ')'
    )
    .run();
}

/**
 * Verifies the Bearer token on SmartOLT ingest requests against env.SMARTOLT_INGEST_TOKEN.
 */
export function verifySmartOltIngestToken(request, env) {
  const expectedToken =
    typeof env?.SMARTOLT_INGEST_TOKEN === 'string' ? env.SMARTOLT_INGEST_TOKEN.trim() : '';
  if (!expectedToken) {
    throw new HttpError(503, 'Ingest SmartOLT no configurado', 'SMARTOLT_NOT_CONFIGURED');
  }

  const authHeader =
    typeof request?.headers?.get === 'function' ? request.headers.get('Authorization') || '' : '';
  const match = String(authHeader).trim().match(/^Bearer\s+(.+)$/i);
  const providedToken = match ? match[1].trim() : '';

  if (!constantTimeEqual(providedToken, expectedToken)) {
    throw new HttpError(401, 'Token de ingest SmartOLT inválido o ausente', 'UNAUTHORIZED');
  }
}

/**
 * Validates and persists a SmartOLT ingest payload, preserving the prior snapshot when snapshot is omitted.
 */
export async function saveSmartOltSnapshot(db, payload, receivedAtIso = new Date().toISOString()) {
  const validation = validateSmartOltIngestPayload(payload);
  if (!validation.valid) {
    throw new HttpError(400, validation.error, 'INVALID_SMARTOLT_PAYLOAD');
  }

  if (
    payload.snapshot !== undefined &&
    payload.snapshot !== null &&
    (typeof payload.snapshot !== 'object' || Array.isArray(payload.snapshot))
  ) {
    throw new HttpError(400, 'snapshot debe ser un objeto válido', 'INVALID_SMARTOLT_PAYLOAD');
  }

  const existing = await withEnsuredSchema(db, ensureSmartOltTables, () =>
    db
      .prepare('SELECT snapshot_json, collected_at, received_at FROM smartolt_snapshot WHERE id = 1')
      .first()
  );

  const hasSnapshot = payload.snapshot !== undefined && payload.snapshot !== null;
  const normalizedReceivedAt =
    typeof receivedAtIso === 'string' && receivedAtIso.trim() !== ''
      ? receivedAtIso.trim()
      : new Date().toISOString();

  const snapshotJson = hasSnapshot
    ? JSON.stringify(payload.snapshot)
    : (existing?.snapshot_json ?? null);
  const collectedAt = hasSnapshot
    ? extractCollectedAt(payload)
    : (existing?.collected_at ?? null);
  const receivedAt = hasSnapshot
    ? normalizedReceivedAt
    : (existing?.received_at ?? null);
  const agentHealthJson = JSON.stringify(payload.agentHealth);
  const updatedAt = nowCaracasSql();

  await db
    .prepare(
      'INSERT INTO smartolt_snapshot (id, snapshot_json, agent_health_json, collected_at, received_at, updated_at) ' +
        'VALUES (1, ?, ?, ?, ?, ?) ' +
        'ON CONFLICT(id) DO UPDATE SET ' +
        'snapshot_json = excluded.snapshot_json, ' +
        'agent_health_json = excluded.agent_health_json, ' +
        'collected_at = excluded.collected_at, ' +
        'received_at = excluded.received_at, ' +
        'updated_at = excluded.updated_at'
    )
    .bind(snapshotJson, agentHealthJson, collectedAt, receivedAt, updatedAt)
    .run();

  return {
    receivedAt: normalizedReceivedAt,
    agentStatus: String(payload.agentHealth.status).trim(),
  };
}

/**
 * Reads the persisted SmartOLT snapshot and computes freshness metadata.
 */
export async function getSmartOltSnapshot(
  db,
  { nowMs = Date.now(), staleAfterMs = 180_000 } = {}
) {
  const row = await withEnsuredSchema(db, ensureSmartOltTables, () =>
    db
      .prepare(
        'SELECT snapshot_json, agent_health_json, collected_at, received_at FROM smartolt_snapshot WHERE id = 1'
      )
      .first()
  );

  const agentHealth = parseJsonObject(row?.agent_health_json) || { ...DEFAULT_AGENT_HEALTH };
  const data = parseJsonObject(row?.snapshot_json);

  if (!row || !data) {
    return {
      hasData: false,
      stale: true,
      ageSeconds: null,
      agentHealth,
      data: null,
      collectedAt: null,
      receivedAt: null,
    };
  }

  const { stale, ageSeconds } = computeSnapshotFreshness(row.received_at, nowMs, staleAfterMs);

  return {
    hasData: true,
    stale,
    ageSeconds,
    agentHealth,
    data,
    collectedAt: row.collected_at || null,
    receivedAt: row.received_at || null,
  };
}
