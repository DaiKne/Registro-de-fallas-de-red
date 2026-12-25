/**
 * D1 repository for superadmin temporary enable/disable controls for SaePlus, SmartOLT, and AdminOLT.
 */

import { HttpError } from './errors.js';
import { nowCaracasSql } from './mappers.js';
import { withEnsuredSchema } from './schemaGuard.js';

export const INTEGRATION_SERVICE_KEYS = Object.freeze(['saeplus', 'smartolt', 'adminolt']);

const VALID_SERVICE_KEY_SET = new Set(INTEGRATION_SERVICE_KEYS);

function createDefaultEntry() {
  return {
    enabled: true,
    updatedAt: null,
    updatedBy: null,
  };
}

function buildControlsResponse(rows = []) {
  const integrations = {
    saeplus: createDefaultEntry(),
    smartolt: createDefaultEntry(),
    adminolt: createDefaultEntry(),
  };

  for (const row of rows) {
    const key = String(row?.service_key ?? '').trim().toLowerCase();
    if (!VALID_SERVICE_KEY_SET.has(key)) continue;
    integrations[key] = {
      enabled: Number(row?.enabled ?? 1) === 1,
      updatedAt: row?.updated_at ? String(row.updated_at).trim() : null,
      updatedBy: row?.updated_by_nombre ? String(row.updated_by_nombre).trim() : null,
    };
  }

  const states = INTEGRATION_SERVICE_KEYS.map((key) => integrations[key].enabled);
  const allEnabled = states.every(Boolean);
  const allDisabled = states.every((enabled) => !enabled);

  return {
    integrations,
    allEnabled,
    allDisabled,
  };
}

function assertValidServiceKey(serviceKey) {
  const normalized = String(serviceKey ?? '').trim().toLowerCase();
  if (!VALID_SERVICE_KEY_SET.has(normalized)) {
    throw new HttpError(
      400,
      `Integración inválida: ${normalized || '(vacía)'}`,
      'INVALID_INTEGRATION_KEY'
    );
  }
  return normalized;
}

/**
 * Ensures the system_integration_controls D1 table exists idempotently.
 */
export async function ensureIntegrationControlsTable(db) {
  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS system_integration_controls (' +
        "service_key TEXT PRIMARY KEY CHECK (service_key IN ('saeplus', 'smartolt', 'adminolt')), " +
        'enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)), ' +
        'updated_at TEXT NOT NULL, ' +
        'updated_by_user_id INTEGER DEFAULT NULL REFERENCES usuarios(id) ON DELETE SET NULL ON UPDATE CASCADE, ' +
        'updated_by_nombre TEXT DEFAULT NULL' +
        ')'
    )
    .run();
}

/**
 * Reads the current enable/disable state for SaePlus, SmartOLT, and AdminOLT.
 */
export async function getIntegrationControls(db) {
  if (!db || typeof db.prepare !== 'function') {
    return buildControlsResponse([]);
  }

  const res = await withEnsuredSchema(db, ensureIntegrationControlsTable, () =>
    db
      .prepare(
        'SELECT service_key, enabled, updated_at, updated_by_nombre FROM system_integration_controls'
      )
      .all()
  );

  return buildControlsResponse(Array.isArray(res?.results) ? res.results : []);
}

/**
 * Checks whether a single integration ('saeplus' | 'smartolt' | 'adminolt') is currently enabled.
 */
export async function isIntegrationEnabled(db, serviceKey) {
  const key = assertValidServiceKey(serviceKey);

  if (!db || typeof db.prepare !== 'function') {
    return createDefaultEntry();
  }

  const row = await withEnsuredSchema(db, ensureIntegrationControlsTable, () =>
    db
      .prepare(
        'SELECT service_key, enabled, updated_at, updated_by_nombre ' +
          'FROM system_integration_controls WHERE service_key = ? LIMIT 1'
      )
      .bind(key)
      .first()
  );

  if (!row) {
    return createDefaultEntry();
  }

  return {
    enabled: Number(row.enabled ?? 1) === 1,
    updatedAt: row.updated_at ? String(row.updated_at).trim() : null,
    updatedBy: row.updated_by_nombre ? String(row.updated_by_nombre).trim() : null,
  };
}

function parseUpdateTargets(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new HttpError(
      400,
      'Debes indicar un estado booleano válido para las integraciones',
      'INVALID_INTEGRATION_PAYLOAD'
    );
  }

  const hasMasterEnabled = Object.prototype.hasOwnProperty.call(payload, 'enabled');
  const hasServices = Object.prototype.hasOwnProperty.call(payload, 'services');

  if (!hasMasterEnabled && !hasServices) {
    throw new HttpError(
      400,
      'Debes indicar un estado booleano válido para las integraciones',
      'INVALID_INTEGRATION_PAYLOAD'
    );
  }

  const updates = new Map();

  if (hasMasterEnabled) {
    if (typeof payload.enabled !== 'boolean') {
      throw new HttpError(
        400,
        'Debes indicar un estado booleano válido para las integraciones',
        'INVALID_INTEGRATION_PAYLOAD'
      );
    }
    for (const key of INTEGRATION_SERVICE_KEYS) {
      updates.set(key, payload.enabled);
    }
  }

  if (hasServices) {
    const services = payload.services;
    if (!services || typeof services !== 'object' || Array.isArray(services)) {
      throw new HttpError(
        400,
        'Debes indicar un estado booleano válido para las integraciones',
        'INVALID_INTEGRATION_PAYLOAD'
      );
    }
    const entries = Object.entries(services);
    if (entries.length === 0) {
      throw new HttpError(
        400,
        'Debes indicar un estado booleano válido para las integraciones',
        'INVALID_INTEGRATION_PAYLOAD'
      );
    }
    for (const [rawKey, rawVal] of entries) {
      const normalizedKey = String(rawKey ?? '').trim().toLowerCase();
      if (!VALID_SERVICE_KEY_SET.has(normalizedKey) || typeof rawVal !== 'boolean') {
        throw new HttpError(
          400,
          'Debes indicar un estado booleano válido para las integraciones',
          'INVALID_INTEGRATION_PAYLOAD'
        );
      }
      updates.set(normalizedKey, rawVal);
    }
  }

  return updates;
}

/**
 * Persists master or per-service integration toggle updates and returns the refreshed state map.
 */
export async function updateIntegrationControls(db, payload, actor = null) {
  if (!db || typeof db.prepare !== 'function') {
    throw new HttpError(500, 'Base de datos D1 no configurada', 'DB_NOT_BOUND');
  }

  const updates = parseUpdateTargets(payload);

  const updatedAt = nowCaracasSql();
  const rawUserId = Number(actor?.userId ?? actor?.id);
  const updatedByUserId = Number.isInteger(rawUserId) && rawUserId > 0 ? rawUserId : null;
  const updatedByNombre =
    actor?.nombre !== undefined && actor?.nombre !== null && String(actor.nombre).trim() !== ''
      ? String(actor.nombre).trim()
      : null;

  const sql =
    'INSERT INTO system_integration_controls ' +
    '(service_key, enabled, updated_at, updated_by_user_id, updated_by_nombre) ' +
    'VALUES (?, ?, ?, ?, ?) ' +
    'ON CONFLICT(service_key) DO UPDATE SET ' +
    'enabled = excluded.enabled, ' +
    'updated_at = excluded.updated_at, ' +
    'updated_by_user_id = excluded.updated_by_user_id, ' +
    'updated_by_nombre = excluded.updated_by_nombre';

  await withEnsuredSchema(db, ensureIntegrationControlsTable, async () => {
    const statements = Array.from(updates.entries()).map(([serviceKey, enabled]) =>
      db.prepare(sql).bind(serviceKey, enabled ? 1 : 0, updatedAt, updatedByUserId, updatedByNombre)
    );

    if (typeof db.batch === 'function' && statements.length > 1) {
      await db.batch(statements);
    } else {
      for (const stmt of statements) {
        await stmt.run();
      }
    }
  });

  return getIntegrationControls(db);
}
