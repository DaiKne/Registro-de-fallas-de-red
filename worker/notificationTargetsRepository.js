/**
 * D1 repository for superadmin per-equipment/HUB/sectorial notification controls
 * covering both AdminOLT and SmartOLT.
 */

import { HttpError } from './errors.js';
import { nowCaracasSql } from './mappers.js';
import { withEnsuredSchema } from './schemaGuard.js';
import { getAdminOltSnapshot } from './adminOltRepository.js';
import { getSmartOltSnapshot } from './smartOltRepository.js';
import { MONITORED_HUB_ONUS, isExcludedOltName } from '../js/domain/adminOlt.js';
import {
  MONITORED_SMARTOLT_HUBS,
  MONITORED_SMARTOLT_SECTORIALES,
  SMARTOLT_OLT_FALLBACK_NAMES,
} from '../js/domain/smartOlt.js';
import {
  inferNotificationTargetKind,
  normalizeNotificationTargetItemKey,
  normalizeNotificationTargetKind,
  normalizeNotificationTargetSource,
} from '../js/domain/notificationTargets.js';

const MAX_UPDATE_BATCH_SIZE = 500;
const MAX_ITEM_KEY_LENGTH = 160;
const MAX_DISPLAY_NAME_LENGTH = 180;

const KIND_SORT_ORDER = Object.freeze({
  hub: 0,
  olt: 1,
  sectorial: 2,
});

const SOURCE_SORT_ORDER = Object.freeze({
  adminolt: 0,
  smartolt: 1,
});

function clean(value) {
  return String(value ?? '').trim();
}

function mapKey(source, itemKey) {
  return `${source}::${itemKey}`;
}

function upsertMapEntry(itemsMap, patch) {
  const source = normalizeNotificationTargetSource(patch?.source);
  const itemKey = clean(patch?.itemKey);
  if (!source || !itemKey) return;

  const key = mapKey(source, itemKey);
  const existing = itemsMap.get(key);
  const nextKind =
    normalizeNotificationTargetKind(patch?.kind) ||
    existing?.kind ||
    inferNotificationTargetKind(source, itemKey) ||
    'olt';
  const nextDisplayName = clean(patch?.displayName) || existing?.displayName || itemKey;

  if (!existing) {
    itemsMap.set(key, {
      source,
      itemKey,
      kind: nextKind,
      displayName: nextDisplayName,
      enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : true,
      statusCode: clean(patch.statusCode) || 'unknown',
      statusLabel: clean(patch.statusLabel) || 'Sin lectura',
      inSnapshot: Boolean(patch.inSnapshot),
      updatedAt: patch.updatedAt ? clean(patch.updatedAt) : null,
      updatedBy: patch.updatedBy ? clean(patch.updatedBy) : null,
    });
    return;
  }

  existing.kind = nextKind;
  existing.displayName = nextDisplayName;
  if (patch.statusCode !== undefined && clean(patch.statusCode) !== '') {
    existing.statusCode = clean(patch.statusCode);
  }
  if (patch.statusLabel !== undefined && clean(patch.statusLabel) !== '') {
    existing.statusLabel = clean(patch.statusLabel);
  }
  if (patch.inSnapshot) {
    existing.inSnapshot = true;
  }
  if (patch.enabled !== undefined) {
    existing.enabled = Boolean(patch.enabled);
  }
  if (patch.updatedAt !== undefined) {
    existing.updatedAt = patch.updatedAt ? clean(patch.updatedAt) : null;
  }
  if (patch.updatedBy !== undefined) {
    existing.updatedBy = patch.updatedBy ? clean(patch.updatedBy) : null;
  }
}

/**
 * Ensures the system_notification_targets D1 table and index exist idempotently.
 */
export async function ensureNotificationTargetsTable(db) {
  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS system_notification_targets (' +
        "source TEXT NOT NULL CHECK (source IN ('adminolt', 'smartolt')), " +
        'item_key TEXT NOT NULL, ' +
        "kind TEXT NOT NULL CHECK (kind IN ('olt', 'hub', 'sectorial')), " +
        "display_name TEXT NOT NULL DEFAULT '', " +
        'enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)), ' +
        'updated_at TEXT NOT NULL, ' +
        'updated_by_user_id INTEGER DEFAULT NULL REFERENCES usuarios(id) ON DELETE SET NULL ON UPDATE CASCADE, ' +
        'updated_by_nombre TEXT DEFAULT NULL, ' +
        'PRIMARY KEY (source, item_key)' +
        ')'
    )
    .run();

  await db
    .prepare(
      'CREATE INDEX IF NOT EXISTS idx_notification_targets_source_enabled ' +
        'ON system_notification_targets(source, enabled)'
    )
    .run();
}

/**
 * Returns muted item_keys grouped by source ({ adminolt: [...], smartolt: [...] }).
 */
export async function getMutedNotificationKeysBySource(db) {
  if (!db || typeof db.prepare !== 'function') {
    return { adminolt: [], smartolt: [] };
  }

  const res = await withEnsuredSchema(db, ensureNotificationTargetsTable, () =>
    db
      .prepare(
        'SELECT source, item_key FROM system_notification_targets ' +
          'WHERE enabled = 0 ORDER BY source ASC, item_key ASC'
      )
      .all()
  );

  const grouped = { adminolt: [], smartolt: [] };
  for (const row of Array.isArray(res?.results) ? res.results : []) {
    const source = normalizeNotificationTargetSource(row?.source);
    const itemKey = clean(row?.item_key);
    if (!source || !itemKey) continue;
    grouped[source].push(itemKey);
  }
  return grouped;
}

/**
 * Returns muted item_keys for a single source ('adminolt' | 'smartolt').
 */
export async function getMutedNotificationKeys(db, source) {
  const normalizedSource = normalizeNotificationTargetSource(source);
  if (!normalizedSource) {
    throw new HttpError(
      400,
      `Fuente de notificaciones inválida: ${clean(source) || '(vacía)'}`,
      'INVALID_NOTIFICATION_SOURCE'
    );
  }

  if (!db || typeof db.prepare !== 'function') {
    return [];
  }

  const res = await withEnsuredSchema(db, ensureNotificationTargetsTable, () =>
    db
      .prepare(
        'SELECT item_key FROM system_notification_targets ' +
          'WHERE source = ? AND enabled = 0 ORDER BY item_key ASC'
      )
      .bind(normalizedSource)
      .all()
  );

  return (Array.isArray(res?.results) ? res.results : [])
    .map((row) => clean(row?.item_key))
    .filter(Boolean);
}

/**
 * Lists unified AdminOLT and SmartOLT notification targets enriched with latest snapshot status
 * and overlaid with persisted superadmin mute/enable preferences.
 */
export async function listNotificationTargets(db) {
  const itemsMap = new Map();

  // Seed static AdminOLT HUBs
  for (const hub of MONITORED_HUB_ONUS) {
    upsertMapEntry(itemsMap, {
      source: 'adminolt',
      itemKey: `onu:${hub.key}`,
      kind: 'hub',
      displayName: hub.displayName,
    });
  }

  // Seed static SmartOLT fallback OLTs, HUBs, and Sectoriales
  for (const [id, name] of Object.entries(SMARTOLT_OLT_FALLBACK_NAMES)) {
    upsertMapEntry(itemsMap, {
      source: 'smartolt',
      itemKey: `olt:${id}`,
      kind: 'olt',
      displayName: name,
    });
  }
  for (const hub of MONITORED_SMARTOLT_HUBS) {
    upsertMapEntry(itemsMap, {
      source: 'smartolt',
      itemKey: `hub:${hub.key}`,
      kind: 'hub',
      displayName: hub.displayName,
    });
  }
  for (const sec of MONITORED_SMARTOLT_SECTORIALES) {
    upsertMapEntry(itemsMap, {
      source: 'smartolt',
      itemKey: `sectorial:${sec.key}`,
      kind: 'sectorial',
      displayName: sec.displayName,
    });
  }

  // Enrich from latest AdminOLT snapshot (best-effort)
  if (db && typeof db.prepare === 'function') {
    try {
      const adminSnap = await getAdminOltSnapshot(db);
      if (adminSnap) {
        for (const olt of Array.isArray(adminSnap.olts) ? adminSnap.olts : []) {
          if (isExcludedOltName(olt?.name)) continue;
          const id = Number(olt?.id);
          const itemKey = clean(olt?.key) || (Number.isFinite(id) && id > 0 ? `olt:${Math.trunc(id)}` : '');
          if (!itemKey) continue;
          upsertMapEntry(itemsMap, {
            source: 'adminolt',
            itemKey,
            kind: 'olt',
            displayName: clean(olt?.name) || itemKey,
            statusCode: clean(olt?.statusCode) || 'unknown',
            statusLabel: clean(olt?.statusLabel) || 'Desconocido',
            inSnapshot: true,
          });
        }
        for (const hub of Array.isArray(adminSnap.hubOnus) ? adminSnap.hubOnus : []) {
          const rawKey = clean(hub?.stateKey) || (clean(hub?.key) ? `onu:${clean(hub.key)}` : '');
          if (!rawKey) continue;
          const itemKey = normalizeNotificationTargetItemKey('adminolt', rawKey, 'hub');
          upsertMapEntry(itemsMap, {
            source: 'adminolt',
            itemKey,
            kind: 'hub',
            displayName: clean(hub?.displayName) || clean(hub?.sourceName) || itemKey,
            statusCode: clean(hub?.statusCode) || 'unknown',
            statusLabel: clean(hub?.statusLabel) || 'No encontrada',
            inSnapshot: true,
          });
        }
      }
    } catch {
      // Ignore missing or unreadable AdminOLT snapshot table
    }

    // Enrich from latest SmartOLT snapshot (best-effort)
    try {
      const smartSnap = await getSmartOltSnapshot(db);
      if (smartSnap?.hasData && smartSnap?.data && typeof smartSnap.data === 'object') {
        const data = smartSnap.data;
        for (const olt of Array.isArray(data.olts) ? data.olts : []) {
          const id = Number(olt?.id);
          const itemKey = clean(olt?.key) || (Number.isFinite(id) && id > 0 ? `olt:${Math.trunc(id)}` : '');
          if (!itemKey) continue;
          upsertMapEntry(itemsMap, {
            source: 'smartolt',
            itemKey,
            kind: 'olt',
            displayName: clean(olt?.name) || itemKey,
            statusCode: clean(olt?.statusCode) || 'unknown',
            statusLabel: clean(olt?.statusLabel) || 'Desconocido',
            inSnapshot: true,
          });
        }
        for (const hub of Array.isArray(data.hubs) ? data.hubs : []) {
          const rawKey = clean(hub?.key);
          if (!rawKey) continue;
          const itemKey = normalizeNotificationTargetItemKey('smartolt', rawKey, 'hub');
          upsertMapEntry(itemsMap, {
            source: 'smartolt',
            itemKey,
            kind: 'hub',
            displayName: clean(hub?.displayName) || clean(hub?.sourceName) || itemKey,
            statusCode: clean(hub?.statusCode) || 'unknown',
            statusLabel: clean(hub?.statusLabel) || 'No encontrado',
            inSnapshot: true,
          });
        }
        for (const sec of Array.isArray(data.sectoriales) ? data.sectoriales : []) {
          const rawKey = clean(sec?.key);
          if (!rawKey) continue;
          const itemKey = normalizeNotificationTargetItemKey('smartolt', rawKey, 'sectorial');
          upsertMapEntry(itemsMap, {
            source: 'smartolt',
            itemKey,
            kind: 'sectorial',
            displayName: clean(sec?.displayName) || clean(sec?.sourceName) || itemKey,
            statusCode: clean(sec?.statusCode) || 'unknown',
            statusLabel: clean(sec?.statusLabel) || 'No encontrado',
            inSnapshot: true,
          });
        }
      }
    } catch {
      // Ignore missing or unreadable SmartOLT snapshot table
    }

    // Overlay persisted preferences
    const persistedRes = await withEnsuredSchema(db, ensureNotificationTargetsTable, () =>
      db
        .prepare(
          'SELECT source, item_key, kind, display_name, enabled, updated_at, updated_by_nombre ' +
            'FROM system_notification_targets'
        )
        .all()
    );

    for (const row of Array.isArray(persistedRes?.results) ? persistedRes.results : []) {
      const source = normalizeNotificationTargetSource(row?.source);
      const itemKey = clean(row?.item_key);
      if (!source || !itemKey) continue;
      upsertMapEntry(itemsMap, {
        source,
        itemKey,
        kind: normalizeNotificationTargetKind(row?.kind) || inferNotificationTargetKind(source, itemKey) || 'olt',
        displayName: clean(row?.display_name) || itemKey,
        enabled: Number(row?.enabled ?? 1) === 1,
        updatedAt: row?.updated_at ? clean(row.updated_at) : null,
        updatedBy: row?.updated_by_nombre ? clean(row.updated_by_nombre) : null,
      });
    }
  }

  const items = Array.from(itemsMap.values()).sort((a, b) => {
    const kindDiff = (KIND_SORT_ORDER[a.kind] ?? 99) - (KIND_SORT_ORDER[b.kind] ?? 99);
    if (kindDiff !== 0) return kindDiff;
    const sourceDiff = (SOURCE_SORT_ORDER[a.source] ?? 99) - (SOURCE_SORT_ORDER[b.source] ?? 99);
    if (sourceDiff !== 0) return sourceDiff;
    return a.displayName.localeCompare(b.displayName, 'es');
  });

  const mutedKeys = { adminolt: [], smartolt: [] };
  const bySource = {
    adminolt: { total: 0, enabledCount: 0, mutedCount: 0 },
    smartolt: { total: 0, enabledCount: 0, mutedCount: 0 },
  };
  let enabledCount = 0;
  let mutedCount = 0;

  for (const item of items) {
    bySource[item.source].total += 1;
    if (item.enabled) {
      enabledCount += 1;
      bySource[item.source].enabledCount += 1;
    } else {
      mutedCount += 1;
      bySource[item.source].mutedCount += 1;
      mutedKeys[item.source].push(item.itemKey);
    }
  }

  mutedKeys.adminolt.sort();
  mutedKeys.smartolt.sort();

  return {
    items,
    mutedKeys,
    summary: {
      total: items.length,
      enabledCount,
      mutedCount,
      bySource,
    },
  };
}

function parseUpdateTargetList(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new HttpError(
      400,
      'Debes enviar una lista válida de equipos en targets',
      'INVALID_NOTIFICATION_TARGET'
    );
  }
  const rawTargets = payload.targets;
  if (!Array.isArray(rawTargets) || rawTargets.length === 0 || rawTargets.length > MAX_UPDATE_BATCH_SIZE) {
    throw new HttpError(
      400,
      `La lista targets debe contener entre 1 y ${MAX_UPDATE_BATCH_SIZE} elementos`,
      'INVALID_NOTIFICATION_TARGET'
    );
  }

  const deduped = new Map();
  for (const entry of rawTargets) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new HttpError(
        400,
        'Cada elemento de targets debe ser un objeto válido',
        'INVALID_NOTIFICATION_TARGET'
      );
    }

    const source = normalizeNotificationTargetSource(entry.source);
    if (!source) {
      throw new HttpError(
        400,
        'Fuente inválida en target (debe ser adminolt o smartolt)',
        'INVALID_NOTIFICATION_TARGET'
      );
    }

    if (typeof entry.enabled !== 'boolean') {
      throw new HttpError(
        400,
        'El campo enabled debe ser booleano',
        'INVALID_NOTIFICATION_TARGET'
      );
    }

    const rawKey = clean(entry.itemKey ?? entry.item_key);
    if (!rawKey) {
      throw new HttpError(
        400,
        'El campo itemKey es obligatorio',
        'INVALID_NOTIFICATION_TARGET'
      );
    }

    const kind =
      normalizeNotificationTargetKind(entry.kind) || inferNotificationTargetKind(source, rawKey);
    if (!kind) {
      throw new HttpError(
        400,
        'Tipo de equipo inválido (debe ser olt, hub o sectorial)',
        'INVALID_NOTIFICATION_TARGET'
      );
    }

    const itemKey = normalizeNotificationTargetItemKey(source, rawKey, kind);
    if (!itemKey || itemKey.length > MAX_ITEM_KEY_LENGTH) {
      throw new HttpError(
        400,
        'El campo itemKey es inválido o demasiado largo',
        'INVALID_NOTIFICATION_TARGET'
      );
    }

    const rawDisplay = clean(entry.displayName ?? entry.display_name);
    const displayName = (rawDisplay || itemKey).slice(0, MAX_DISPLAY_NAME_LENGTH);

    deduped.set(mapKey(source, itemKey), {
      source,
      itemKey,
      kind,
      displayName,
      enabled: entry.enabled,
    });
  }

  return Array.from(deduped.values());
}

/**
 * Persists one or more equipment/HUB/sectorial notification preference updates and returns the refreshed list.
 */
export async function updateNotificationTargets(db, payload, actor = null) {
  if (!db || typeof db.prepare !== 'function') {
    throw new HttpError(500, 'Base de datos D1 no configurada', 'DB_NOT_BOUND');
  }

  const targets = parseUpdateTargetList(payload);

  const updatedAt = nowCaracasSql();
  const rawUserId = Number(actor?.userId ?? actor?.id);
  const updatedByUserId = Number.isInteger(rawUserId) && rawUserId > 0 ? rawUserId : null;
  const updatedByNombre =
    actor?.nombre !== undefined && actor?.nombre !== null && clean(actor.nombre) !== ''
      ? clean(actor.nombre)
      : null;

  const sql =
    'INSERT INTO system_notification_targets ' +
    '(source, item_key, kind, display_name, enabled, updated_at, updated_by_user_id, updated_by_nombre) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(source, item_key) DO UPDATE SET ' +
    'kind = excluded.kind, ' +
    "display_name = CASE WHEN excluded.display_name <> '' THEN excluded.display_name ELSE system_notification_targets.display_name END, " +
    'enabled = excluded.enabled, ' +
    'updated_at = excluded.updated_at, ' +
    'updated_by_user_id = excluded.updated_by_user_id, ' +
    'updated_by_nombre = excluded.updated_by_nombre';

  await withEnsuredSchema(db, ensureNotificationTargetsTable, async () => {
    const statements = targets.map((t) =>
      db
        .prepare(sql)
        .bind(
          t.source,
          t.itemKey,
          t.kind,
          t.displayName,
          t.enabled ? 1 : 0,
          updatedAt,
          updatedByUserId,
          updatedByNombre
        )
    );

    if (typeof db.batch === 'function' && statements.length > 1) {
      await db.batch(statements);
    } else {
      for (const stmt of statements) {
        await stmt.run();
      }
    }
  });

  return listNotificationTargets(db);
}
