import { HttpError } from './errors.js';
import { nowCaracasSql } from './mappers.js';
import { withEnsuredSchema } from './schemaGuard.js';
import {
  filterNocScopedOrders,
  sortNocOrdersNewestFirst,
} from '../js/domain/nocOrders.js';
import {
  buildAdminOltChangeFingerprint,
  buildAdminOltStateMap,
  detectAdminOltStateChanges,
} from '../js/domain/adminOlt.js';
import {
  buildSmartOltChangeFingerprint,
  buildSmartOltStateMap,
  detectSmartOltStateChanges,
  filterNotifiableSmartOltChanges,
} from '../js/domain/smartOlt.js';
import {
  base64UrlDecode,
  base64UrlEncode,
  getVapidConfig,
  sendWebPushMessage,
} from './webPush.js';
import { saveNotificacion } from './notificacionesRepository.js';
import { getMutedNotificationKeys } from './notificationTargetsRepository.js';
import {
  filterAllowedAdminOltChanges,
  filterAllowedSmartOltChanges,
} from '../js/domain/notificationTargets.js';

const MAX_SEEN_NOC_IDS = 500;

export async function ensurePushTables(db) {
  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS push_subscriptions (' +
        'id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
        'endpoint TEXT NOT NULL UNIQUE, ' +
        'p256dh TEXT NOT NULL, ' +
        'auth TEXT NOT NULL, ' +
        'user_agent TEXT DEFAULT NULL, ' +
        'created_at TEXT NOT NULL, ' +
        'updated_at TEXT NOT NULL' +
        ')'
    )
    .run();

  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS push_noc_state (' +
        'id INTEGER PRIMARY KEY CHECK (id = 1), ' +
        "seen_ids_json TEXT NOT NULL DEFAULT '[]', " +
        'updated_at TEXT NOT NULL' +
        ')'
    )
    .run();

  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS push_adminolt_state (' +
        'id INTEGER PRIMARY KEY CHECK (id = 1), ' +
        "states_json TEXT NOT NULL DEFAULT '{}', " +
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

  const tableInfo = await db.prepare('PRAGMA table_info(push_subscriptions)').all();
  const existingCols = new Set(
    (Array.isArray(tableInfo?.results) ? tableInfo.results : []).map((col) =>
      String(col?.name || '').toLowerCase()
    )
  );
  if (!existingCols.has('user_id')) {
    await db
      .prepare('ALTER TABLE push_subscriptions ADD COLUMN user_id INTEGER DEFAULT NULL')
      .run();
  }
  if (!existingCols.has('role')) {
    await db
      .prepare("ALTER TABLE push_subscriptions ADD COLUMN role TEXT NOT NULL DEFAULT 'noc'")
      .run();
  }
  await db
    .prepare(
      'CREATE INDEX IF NOT EXISTS idx_push_subscriptions_role_user ON push_subscriptions(role, user_id)'
    )
    .run();
}

function normalizePushRole(role) {
  return String(role ?? '').trim().toLowerCase() === 'tecnico' ? 'tecnico' : 'noc';
}

function normalizePushUserId(userId) {
  if (typeof userId !== 'number' && typeof userId !== 'string') {
    return null;
  }
  const raw = typeof userId === 'string' ? userId.trim() : userId;
  if (raw === '') return null;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function validatePushSubscriptionInput(body) {
  const endpoint = typeof body?.endpoint === 'string' ? body.endpoint.trim() : '';
  if (!endpoint || endpoint.length > 2048) {
    throw new HttpError(400, 'Endpoint de suscripción inválido', 'INVALID_PUSH_SUBSCRIPTION');
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(endpoint);
  } catch {
    throw new HttpError(400, 'URL de suscripción inválida', 'INVALID_PUSH_SUBSCRIPTION');
  }

  if (parsedUrl.protocol !== 'https:') {
    throw new HttpError(
      400,
      'El endpoint de suscripción debe usar HTTPS',
      'INVALID_PUSH_SUBSCRIPTION'
    );
  }

  const p256dh = typeof body?.keys?.p256dh === 'string' ? body.keys.p256dh.trim() : '';
  const auth = typeof body?.keys?.auth === 'string' ? body.keys.auth.trim() : '';
  if (!p256dh || !auth) {
    throw new HttpError(
      400,
      'Faltan las claves de cifrado de la suscripción',
      'INVALID_PUSH_SUBSCRIPTION'
    );
  }

  let canonicalP256dh = '';
  let canonicalAuth = '';
  try {
    const p256dhBytes = base64UrlDecode(p256dh);
    const authBytes = base64UrlDecode(auth);
    if (p256dhBytes.length !== 65 || p256dhBytes[0] !== 0x04 || authBytes.length !== 16) {
      throw new Error('Invalid key sizes');
    }
    canonicalP256dh = base64UrlEncode(p256dhBytes);
    canonicalAuth = base64UrlEncode(authBytes);
  } catch {
    throw new HttpError(
      400,
      'Las claves p256dh o auth de la suscripción son inválidas',
      'INVALID_PUSH_SUBSCRIPTION'
    );
  }

  return { endpoint, p256dh: canonicalP256dh, auth: canonicalAuth };
}

export async function upsertPushSubscription(
  db,
  body,
  userAgent = '',
  { userId = null, role = 'noc', authenticated = false } = {}
) {
  const { endpoint, p256dh, auth } = validatePushSubscriptionInput(body);
  const normalizedRole = normalizePushRole(role);
  const normalizedUserId = normalizePushUserId(userId);

  await withEnsuredSchema(db, ensurePushTables, async () => {
    if (!authenticated && normalizedUserId === null) {
      const existing = await db
        .prepare('SELECT role FROM push_subscriptions WHERE endpoint = ? LIMIT 1')
        .bind(endpoint)
        .first();
      if (existing && String(existing.role ?? '').trim().toLowerCase() === 'tecnico') {
        throw new HttpError(
          401,
          'Autenticación requerida para actualizar esta suscripción',
          'UNAUTHORIZED'
        );
      }
    }

    const cleanUa = String(userAgent ?? '').trim().slice(0, 500) || null;
    const now = nowCaracasSql();

    await db
      .prepare(
        'INSERT INTO push_subscriptions (endpoint, p256dh, auth, user_agent, user_id, role, created_at, updated_at) ' +
          'VALUES (?, ?, ?, ?, ?, ?, ?, ?) ' +
          'ON CONFLICT(endpoint) DO UPDATE SET ' +
          'p256dh = excluded.p256dh, ' +
          'auth = excluded.auth, ' +
          'user_agent = excluded.user_agent, ' +
          'user_id = excluded.user_id, ' +
          'role = excluded.role, ' +
          'updated_at = excluded.updated_at'
      )
      .bind(endpoint, p256dh, auth, cleanUa, normalizedUserId, normalizedRole, now, now)
      .run();
  });

  return {
    subscribed: true,
    endpoint,
    role: normalizedRole,
    userId: normalizedUserId,
  };
}

export async function deletePushSubscription(db, endpoint) {
  const cleanEndpoint = typeof endpoint === 'string' ? endpoint.trim() : '';
  if (!cleanEndpoint) {
    throw new HttpError(400, 'El endpoint de suscripción es obligatorio', 'INVALID_PUSH_SUBSCRIPTION');
  }

  const res = await withEnsuredSchema(db, ensurePushTables, () =>
    db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(cleanEndpoint).run()
  );

  return {
    unsubscribed: true,
    deleted: Number(res?.meta?.changes ?? 0) > 0,
  };
}

export async function listPushSubscriptions(
  db,
  { role = null, userId = null, userIds = null } = {}
) {
  const whereClauses = [];
  const params = [];

  if (role !== null && role !== undefined && String(role).trim() !== '') {
    const strictRole = String(role).trim().toLowerCase();
    if (strictRole !== 'noc' && strictRole !== 'tecnico') {
      return [];
    }
    whereClauses.push('role = ?');
    params.push(strictRole);
  }

  if (Array.isArray(userIds)) {
    const cleanIds = Array.from(
      new Set(userIds.map((id) => normalizePushUserId(id)).filter((id) => id !== null))
    );
    if (cleanIds.length === 0) {
      return [];
    }
    whereClauses.push(`user_id IN (${cleanIds.map(() => '?').join(', ')})`);
    params.push(...cleanIds);
  } else {
    const hasUserIdFilter =
      userId !== null &&
      userId !== undefined &&
      (typeof userId !== 'string' || userId.trim() !== '');
    if (hasUserIdFilter) {
      const normalizedUserId = normalizePushUserId(userId);
      if (normalizedUserId === null) {
        return [];
      }
      whereClauses.push('user_id = ?');
      params.push(normalizedUserId);
    }
  }

  const whereSql = whereClauses.length > 0 ? ` WHERE ${whereClauses.join(' AND ')}` : '';
  const res = await withEnsuredSchema(db, ensurePushTables, () => {
    const stmt = db.prepare(
      `SELECT endpoint, p256dh, auth FROM push_subscriptions${whereSql} ORDER BY id ASC`
    );
    return params.length > 0 ? stmt.bind(...params).all() : stmt.all();
  });

  const rows = Array.isArray(res?.results) ? res.results : [];
  return rows.map((row) => ({
    endpoint: String(row.endpoint),
    keys: {
      p256dh: String(row.p256dh),
      auth: String(row.auth),
    },
  }));
}

export function buildRegistroPushPayload(record = {}) {
  const estado = String(record.estado || '').toUpperCase();
  let title = 'Nuevo evento NOC';
  if (estado === 'ACTUALIZACION') title = 'Evento NOC actualizado';
  else if (estado === 'FINALIZACION') title = 'Evento NOC finalizado';

  const idLabel = String(record.id || '').trim();
  const falla = String(record.tipoFalla || 'Incidencia de red').trim();
  const olt = String(record.olt || '').trim();
  const detail = olt ? `${falla} en ${olt}` : falla;
  const body = idLabel ? `${idLabel} · ${detail}` : detail;
  const corr = String(record.corr || '').trim();
  const tagKey = record.dbId || idLabel || corr || Date.now();

  return {
    title,
    body,
    tag: `noc-registro-${tagKey}`,
    data: {
      type: 'registro',
      id: idLabel,
      corr,
      dbId: record.dbId ?? null,
      url: corr ? `/#open=ticket&corr=${encodeURIComponent(corr)}` : '/',
    },
  };
}

function getOrderKey(order) {
  return String(order?.idOrden || order?.nroOrden || '').trim();
}

export function buildNocOrdersPushPayload(newOrders = []) {
  const list = Array.isArray(newOrders) ? newOrders : [];
  const latest = list[0] || {};
  const orderId = getOrderKey(latest);
  const nroOrden = String(latest.nroOrden || latest.idOrden || '').trim();
  const title =
    list.length <= 1
      ? `Nueva orden SAE: ${nroOrden || 'NOC'}`
      : `${list.length} nuevas órdenes SAE`;

  let body;
  if (list.length <= 1) {
    const parts = [
      latest.cliente || latest.nroContrato || '',
      latest.grupoTrabajo || '',
      latest.tipoOrden || '',
    ]
      .map((s) => String(s).trim())
      .filter(Boolean);
    body = parts.join(' · ') || 'Nueva orden técnica asignada al NOC';
  } else {
    body = `Última: ${nroOrden || 'Orden NOC'} · ${latest.cliente || latest.grupoTrabajo || 'NOC'}`;
  }

  return {
    title,
    body,
    tag: `noc-order-${orderId || Date.now()}`,
    data: {
      type: 'noc-order',
      orderId,
      url: orderId ? `/#open=noc&order=${encodeURIComponent(orderId)}` : '/#open=noc',
    },
  };
}

export async function broadcastWebPush(
  db,
  env,
  payload,
  {
    excludeEndpoint = '',
    targetRole = 'noc',
    targetUserId = null,
    targetUserIds = null,
    fetchImpl = globalThis.fetch,
  } = {}
) {
  const customSender = typeof env?.PUSH_SENDER === 'function' ? env.PUSH_SENDER : null;
  const vapidConfig = getVapidConfig(env);

  if (!customSender && !vapidConfig.configured) {
    return { sent: 0, failed: 0, pruned: 0, skipped: true };
  }

  const allSubs = await listPushSubscriptions(db, {
    role: targetRole,
    userId: targetUserId,
    userIds: targetUserIds,
  });
  const excludeClean = String(excludeEndpoint || '').trim();
  const targets = excludeClean
    ? allSubs.filter((sub) => sub.endpoint !== excludeClean)
    : allSubs;

  if (targets.length === 0) {
    return { sent: 0, failed: 0, pruned: 0, skipped: false };
  }

  const results = await Promise.allSettled(
    targets.map((sub) =>
      customSender
        ? customSender(sub, payload, vapidConfig)
        : sendWebPushMessage(sub, payload, vapidConfig, { fetchImpl })
    )
  );

  let sent = 0;
  let failed = 0;
  const expiredEndpoints = [];

  results.forEach((res, idx) => {
    const endpoint = targets[idx].endpoint;
    let endpointHost = '';
    try {
      endpointHost = new URL(endpoint).host;
    } catch {
      endpointHost = '';
    }
    if (res.status === 'fulfilled') {
      if (res.value?.ok) {
        sent += 1;
      } else {
        failed += 1;
        if (res.value?.expired) {
          expiredEndpoints.push(endpoint);
        }
        console.warn(
          JSON.stringify({
            level: 'warn',
            scope: 'push',
            action: 'delivery_failed',
            endpointHost,
            status: Number(res.value?.status ?? 0),
            expired: Boolean(res.value?.expired),
            error: res.value?.errorBody || '',
          })
        );
      }
    } else {
      failed += 1;
      console.warn(
        JSON.stringify({
          level: 'warn',
          scope: 'push',
          action: 'delivery_failed',
          endpointHost,
          status: 0,
          expired: false,
          error: res.reason instanceof Error ? res.reason.message : String(res.reason || ''),
        })
      );
    }
  });

  for (const endpoint of expiredEndpoints) {
    await db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(endpoint).run();
  }

  console.log(
    JSON.stringify({
      level: 'info',
      scope: 'push',
      action: 'broadcast',
      sent,
      failed,
      pruned: expiredEndpoints.length,
    })
  );

  return {
    sent,
    failed,
    pruned: expiredEndpoints.length,
    skipped: false,
  };
}

/**
 * Builds the Web Push payload for a technician report derivation.
 */
export function buildDerivacionPushPayload(derivacion = {}) {
  const rawId = derivacion?.id ?? derivacion?.derivacionId ?? null;
  const derivacionId = normalizePushUserId(rawId);
  const corr = String(derivacion?.correlativo ?? derivacion?.corr ?? '').trim();
  const idEvento = String(derivacion?.idEvento ?? '').trim();
  const targetUrl =
    derivacionId !== null
      ? `/tecnicos#derivacion=${encodeURIComponent(String(derivacionId))}`
      : '/tecnicos';

  const title = `Nuevo reporte remitido · ${idEvento || corr || 'NOC'}`;
  const bodyParts = [
    derivacion?.tipoFalla,
    derivacion?.olt,
    derivacion?.observacionDerivacion,
  ]
    .map((part) => String(part ?? '').trim())
    .filter(Boolean);
  const body = bodyParts.join(' · ') || 'Tienes un nuevo reporte remitido en tu portal';

  return {
    title,
    body,
    tag: `noc-derivacion-${derivacionId || corr || Date.now()}`,
    url: targetUrl,
    data: {
      type: 'derivacion',
      derivacionId,
      corr,
      idEvento,
      url: targetUrl,
    },
  };
}

/**
 * Resolves all active technician user IDs belonging to the target department (`area`) or owner ID.
 */
async function resolveDepartmentTecnicoIds(db, derivacion = {}) {
  const ownerId = normalizePushUserId(derivacion?.tecnicoUsuarioId);
  const rawArea = String(derivacion?.areaDerivada || derivacion?.tecnicoArea || '').trim();
  const areaKey = rawArea.toLowerCase();
  const ids = new Set();
  if (ownerId) ids.add(ownerId);

  if (!db) {
    return Array.from(ids);
  }

  try {
    let deptKey = areaKey;
    if (!deptKey && ownerId) {
      const ownerRow = await db
        .prepare('SELECT area FROM usuarios WHERE id = ? LIMIT 1')
        .bind(ownerId)
        .first();
      deptKey = String(ownerRow?.area ?? '').trim().toLowerCase();
    }
    if (deptKey) {
      const res = await db
        .prepare(
          "SELECT id FROM usuarios WHERE rol = 'tecnico' AND activo = 1 AND LOWER(TRIM(COALESCE(area, ''))) = ?"
        )
        .bind(deptKey)
        .all();
      for (const row of Array.isArray(res?.results) ? res.results : []) {
        const uid = normalizePushUserId(row?.id);
        if (uid) ids.add(uid);
      }
    }
  } catch {
    // Fallback to ownerId when usuarios table is not present in minimal test DBs
  }

  return Array.from(ids);
}

/**
 * Sends a scoped Web Push notification to all active technicians in the target department.
 */
export async function sendDerivacionPushToTecnico(
  db,
  env,
  derivacion,
  { fetchImpl = globalThis.fetch } = {}
) {
  const payload = buildDerivacionPushPayload(derivacion);
  try {
    await saveNotificacion(db, {
      tipo: 'derivacion_creada',
      categoria: 'derivacion',
      destinoRol: 'tecnico',
      titulo: payload.title,
      mensaje: payload.body,
      actorUsuarioId: null,
      actorNombre: derivacion?.remitidoPor || 'NOC',
      derivacionId: derivacion?.id ?? null,
      correlativo: derivacion?.correlativo || null,
      payload: {
        derivacionId: derivacion?.id ?? null,
        correlativo: derivacion?.correlativo || '',
        idEvento: derivacion?.idEvento || '',
        tipoFalla: derivacion?.tipoFalla || '',
        olt: derivacion?.olt || '',
        areaDerivada: derivacion?.areaDerivada || '',
        tecnicoUsuarioId: derivacion?.tecnicoUsuarioId ?? null,
        tecnicoNombre: derivacion?.tecnicoNombre || '',
        remitidoPor: derivacion?.remitidoPor || '',
        observacionDerivacion: derivacion?.observacionDerivacion || '',
      },
    });
  } catch {
    // Best-effort notification persistence
  }

  const customSender = typeof env?.PUSH_SENDER === 'function' ? env.PUSH_SENDER : null;
  const vapidConfig = getVapidConfig(env);
  const targetIds = await resolveDepartmentTecnicoIds(db, derivacion);

  if (targetIds.length === 0 || (!customSender && !vapidConfig.configured)) {
    return { sent: 0, failed: 0, pruned: 0, skipped: true };
  }

  return broadcastWebPush(db, env, payload, {
    targetRole: 'tecnico',
    targetUserIds: targetIds,
    fetchImpl,
  });
}

/**
 * Builds the Web Push payload sent to NOC operators when Operaciones updates a derivation.
 */
export function buildOperacionesNocPushPayload(notif = {}) {
  const derivacionId = normalizePushUserId(notif?.derivacionId ?? notif?.payload?.derivacionId);
  const notifId = normalizePushUserId(notif?.id);
  const corr = String(notif?.correlativo ?? notif?.payload?.correlativo ?? '').trim();
  const idEvento = String(notif?.payload?.idEvento ?? '').trim();
  const targetUrl =
    derivacionId !== null
      ? `/#open=remitidos&id=${encodeURIComponent(String(derivacionId))}`
      : '/#open=remitidos';

  return {
    title: String(notif?.titulo || `Actualización de Operaciones · ${idEvento || corr || 'NOC'}`),
    body: String(notif?.mensaje || 'Operaciones actualizó una orden remitida.'),
    tag: `noc-operaciones-${notifId || derivacionId || Date.now()}`,
    url: targetUrl,
    data: {
      type: 'derivacion-noc',
      eventType: String(notif?.tipo || 'operaciones_actualizacion'),
      notificationId: notifId,
      derivacionId,
      corr,
      idEvento,
      url: targetUrl,
    },
  };
}

/**
 * Broadcasts an Operaciones update notification to all subscribed NOC clients.
 */
export async function sendOperacionesNotificationToNoc(
  db,
  env,
  notif,
  { fetchImpl = globalThis.fetch } = {}
) {
  const customSender = typeof env?.PUSH_SENDER === 'function' ? env.PUSH_SENDER : null;
  const vapidConfig = getVapidConfig(env);
  if (!customSender && !vapidConfig.configured) {
    return { sent: 0, failed: 0, pruned: 0, skipped: true };
  }

  return broadcastWebPush(db, env, buildOperacionesNocPushPayload(notif), {
    targetRole: 'noc',
    fetchImpl,
  });
}

export async function processNewNocOrdersForPush(
  db,
  env,
  rawOrders,
  { fetchImpl = globalThis.fetch } = {}
) {
  const scopedOrders = sortNocOrdersNewestFirst(filterNocScopedOrders(rawOrders));
  const currentKeys = scopedOrders.map(getOrderKey).filter(Boolean);
  const now = nowCaracasSql();

  const row = await withEnsuredSchema(db, ensurePushTables, () =>
    db.prepare('SELECT seen_ids_json FROM push_noc_state WHERE id = 1 LIMIT 1').first()
  );

  if (!row) {
    const initialIds = Array.from(new Set(currentKeys)).slice(0, MAX_SEEN_NOC_IDS);
    await db
      .prepare(
        'INSERT INTO push_noc_state (id, seen_ids_json, updated_at) VALUES (1, ?, ?) ' +
          'ON CONFLICT(id) DO UPDATE SET seen_ids_json = excluded.seen_ids_json, updated_at = excluded.updated_at'
      )
      .bind(JSON.stringify(initialIds), now)
      .run();

    return {
      baselineInitialized: true,
      newCount: 0,
      sent: 0,
      failed: 0,
      pruned: 0,
    };
  }

  let prevIds = [];
  try {
    const parsed = JSON.parse(String(row.seen_ids_json || '[]'));
    if (Array.isArray(parsed)) {
      prevIds = parsed.map((id) => String(id).trim()).filter(Boolean);
    }
  } catch {
    prevIds = [];
  }

  const seenSet = new Set(prevIds);
  const newOrders = [];
  for (const order of scopedOrders) {
    const key = getOrderKey(order);
    if (key && !seenSet.has(key)) {
      seenSet.add(key);
      newOrders.push(order);
    }
  }

  const mergedIds = Array.from(new Set([...currentKeys, ...prevIds])).slice(0, MAX_SEEN_NOC_IDS);
  await db
    .prepare('UPDATE push_noc_state SET seen_ids_json = ?, updated_at = ? WHERE id = 1')
    .bind(JSON.stringify(mergedIds), now)
    .run();

  if (newOrders.length === 0) {
    return {
      baselineInitialized: false,
      newCount: 0,
      sent: 0,
      failed: 0,
      pruned: 0,
    };
  }

  const pushPayload = buildNocOrdersPushPayload(newOrders);
  try {
    await saveNotificacion(db, {
      tipo: 'sae_nuevas_ordenes',
      categoria: 'sae',
      destinoRol: 'noc',
      titulo: pushPayload.title,
      mensaje: pushPayload.body,
      payload: {
        count: newOrders.length,
        orders: newOrders.slice(0, 20).map((o) => ({
          idOrden: o?.idOrden || '',
          nroOrden: o?.nroOrden || '',
          cliente: o?.cliente || '',
          grupoTrabajo: o?.grupoTrabajo || '',
          tipoOrden: o?.tipoOrden || '',
        })),
      },
    });
  } catch {
    // Best-effort notification persistence
  }

  const broadcastResult = await broadcastWebPush(
    db,
    env,
    pushPayload,
    { fetchImpl }
  );

  return {
    baselineInitialized: false,
    newCount: newOrders.length,
    ...broadcastResult,
  };
}

/**
 * Builds the Web Push payload for one or more AdminOLT OLT/HUB ONU state changes.
 */
export function buildAdminOltChangesPushPayload(changes = []) {
  const list = Array.isArray(changes) ? changes : [];
  let title;
  let body;

  if (list.length === 1) {
    const single = list[0] || {};
    title = `AdminOLT · ${single.name || ''}`;
    body = `${single.prevStatusLabel || ''} → ${single.nextStatusLabel || ''}`;
  } else {
    title = `AdminOLT: ${list.length} cambios de estado`;
    const preview = list
      .slice(0, 3)
      .map((c) => `${c?.name || ''} (${c?.prevStatusLabel || ''} → ${c?.nextStatusLabel || ''})`)
      .join(', ');
    body = list.length > 3 ? `${preview}, +${list.length - 3} más` : preview;
  }

  return {
    title,
    body,
    tag: `adminolt-change-${buildAdminOltChangeFingerprint(list)}`,
    data: {
      type: 'adminolt',
      itemKey: list[0]?.itemKey || '',
      changes: list.slice(0, 10),
      url: '/#open=adminolt',
    },
  };
}

/**
 * Diffs an AdminOLT snapshot against persisted D1 state and broadcasts Web Push on transitions.
 */
export async function processAdminOltStatusChangesForPush(
  db,
  env,
  snapshot,
  { fetchImpl = globalThis.fetch } = {}
) {
  const now = nowCaracasSql();

  const row = await withEnsuredSchema(db, ensurePushTables, () =>
    db.prepare('SELECT states_json FROM push_adminolt_state WHERE id = 1 LIMIT 1').first()
  );

  if (!row) {
    const baselineMap = buildAdminOltStateMap(snapshot);
    await db
      .prepare(
        'INSERT INTO push_adminolt_state (id, states_json, updated_at) VALUES (1, ?, ?) ' +
          'ON CONFLICT(id) DO UPDATE SET states_json = excluded.states_json, updated_at = excluded.updated_at'
      )
      .bind(JSON.stringify(baselineMap), now)
      .run();

    return {
      baselineInitialized: true,
      changeCount: 0,
      changes: [],
      sent: 0,
      failed: 0,
      pruned: 0,
    };
  }

  let prevMap = {};
  try {
    const parsed = JSON.parse(String(row.states_json || '{}'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      prevMap = parsed;
    }
  } catch {
    prevMap = {};
  }

  const rawChanges = detectAdminOltStateChanges(prevMap, snapshot);
  const nextMap = buildAdminOltStateMap(snapshot, prevMap);
  await db
    .prepare('UPDATE push_adminolt_state SET states_json = ?, updated_at = ? WHERE id = 1')
    .bind(JSON.stringify(nextMap), now)
    .run();

  let mutedKeys = [];
  try {
    mutedKeys = await getMutedNotificationKeys(db, 'adminolt');
  } catch {
    mutedKeys = [];
  }
  const changes = filterAllowedAdminOltChanges(rawChanges, mutedKeys);

  if (changes.length === 0) {
    return {
      baselineInitialized: false,
      changeCount: 0,
      changes: [],
      sent: 0,
      failed: 0,
      pruned: 0,
    };
  }

  const pushPayload = buildAdminOltChangesPushPayload(changes);
  try {
    await saveNotificacion(db, {
      tipo: 'adminolt_cambio_estado',
      categoria: 'adminolt',
      destinoRol: 'noc',
      titulo: pushPayload.title,
      mensaje: pushPayload.body,
      payload: {
        count: changes.length,
        changes: changes.slice(0, 20),
      },
    });
  } catch {
    // Best-effort notification persistence
  }

  const broadcastResult = await broadcastWebPush(
    db,
    env,
    pushPayload,
    { fetchImpl }
  );

  return {
    baselineInitialized: false,
    changeCount: changes.length,
    changes,
    ...broadcastResult,
  };
}

function getSmartOltDisplayName(change) {
  const kind = String(change?.kind || '').trim();
  if (kind === 'vip') return 'Cliente VIP';
  if (kind === 'degradation') return 'Degradación de señal';
  return String(change?.name || change?.itemKey || 'SmartOLT').trim();
}

function isSmartOltLosChange(change) {
  const kind = String(change?.kind || '').trim();
  return kind === 'los' || kind === 'partial_los';
}

function formatSmartOltChangeSummary(change) {
  const name = getSmartOltDisplayName(change);
  const next = String(change?.nextStatusLabel || change?.nextStatusCode || '').trim();
  if (isSmartOltLosChange(change)) {
    return `${next || (change?.kind === 'los' ? 'LOS Total' : 'LOS Parcial')}: ${name}`;
  }
  const prev = String(change?.prevStatusLabel || change?.prevStatusCode || '').trim();
  return `${name} (${prev} → ${next})`;
}

/**
 * Builds a concise, PII-free Web Push payload for SmartOLT state transitions.
 */
export function buildSmartOltChangesPushPayload(changes = []) {
  const list = Array.isArray(changes) ? changes : [];
  let title;
  let body;

  if (list.length === 1) {
    const single = list[0] || {};
    if (isSmartOltLosChange(single)) {
      const losLabel =
        String(single.nextStatusLabel || '').trim() ||
        (single.kind === 'los' ? 'LOS Total' : 'LOS Parcial');
      title = `SmartOLT · ${losLabel}`;
      body = getSmartOltDisplayName(single);
    } else {
      title = `SmartOLT · ${getSmartOltDisplayName(single)}`;
      const prev = String(single.prevStatusLabel || single.prevStatusCode || '').trim();
      const next = String(single.nextStatusLabel || single.nextStatusCode || '').trim();
      body = `${prev} → ${next}`;
    }
  } else {
    title = `SmartOLT: ${list.length} alertas de estado`;
    const preview = list.slice(0, 3).map(formatSmartOltChangeSummary).join(', ');
    body = list.length > 3 ? `${preview}, +${list.length - 3} más` : preview;
  }

  return {
    title,
    body,
    tag: `smartolt-change-${buildSmartOltChangeFingerprint(list)}`,
    url: '/#open=smartolt',
    data: {
      type: 'smartolt',
      page: 'smartolt',
      changesCount: list.length,
      url: '/#open=smartolt',
    },
  };
}

/**
 * Diffs a SmartOLT snapshot against persisted D1 state and broadcasts Web Push on transitions.
 */
export async function processSmartOltStatusChangesForPush(
  db,
  env,
  snapshot,
  { fetchImpl = globalThis.fetch } = {}
) {
  const pushEnabled =
    typeof env?.PUSH_SENDER === 'function' || getVapidConfig(env).configured;
  if (!pushEnabled || !db || !snapshot || typeof snapshot !== 'object') {
    return { seeded: false, changesCount: 0, sent: 0 };
  }

  const now = nowCaracasSql();

  const row = await withEnsuredSchema(db, ensurePushTables, () =>
    db.prepare('SELECT states_json FROM push_smartolt_state WHERE id = 1 LIMIT 1').first()
  );

  const rawStatesJson = typeof row?.states_json === 'string' ? row.states_json.trim() : '';
  let prevMap = null;
  if (rawStatesJson && rawStatesJson !== '{}') {
    try {
      const parsed = JSON.parse(rawStatesJson);
      if (
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        Object.keys(parsed).length > 0
      ) {
        prevMap = parsed;
      }
    } catch {
      prevMap = null;
    }
  }

  if (!row || !prevMap) {
    const baselineMap = buildSmartOltStateMap(snapshot);
    await db
      .prepare(
        'INSERT INTO push_smartolt_state (id, states_json, updated_at) VALUES (1, ?, ?) ' +
          'ON CONFLICT(id) DO UPDATE SET states_json = excluded.states_json, updated_at = excluded.updated_at'
      )
      .bind(JSON.stringify(baselineMap), now)
      .run();

    return { seeded: true, changesCount: 0, sent: 0 };
  }

  const allChanges = detectSmartOltStateChanges(prevMap, snapshot);
  const notifiableChanges = filterNotifiableSmartOltChanges(allChanges);
  let mutedKeys = [];
  try {
    mutedKeys = await getMutedNotificationKeys(db, 'smartolt');
  } catch {
    mutedKeys = [];
  }
  const changes = filterAllowedSmartOltChanges(notifiableChanges, mutedKeys);
  const nextMap = buildSmartOltStateMap(snapshot, prevMap);

  if (changes.length === 0) {
    await db
      .prepare('UPDATE push_smartolt_state SET states_json = ?, updated_at = ? WHERE id = 1')
      .bind(JSON.stringify(nextMap), now)
      .run();

    return { seeded: false, changesCount: 0, sent: 0 };
  }

  const payload = buildSmartOltChangesPushPayload(changes);
  try {
    await saveNotificacion(db, {
      tipo: 'smartolt_cambio_estado',
      categoria: 'smartolt',
      destinoRol: 'noc',
      titulo: payload.title,
      mensaje: payload.body,
      payload: {
        count: changes.length,
        changes: changes.slice(0, 20),
      },
    });
  } catch {
    // Best-effort notification persistence
  }
  const broadcastResult = await broadcastWebPush(db, env, payload, { fetchImpl });

  await db
    .prepare('UPDATE push_smartolt_state SET states_json = ?, updated_at = ? WHERE id = 1')
    .bind(JSON.stringify(nextMap), now)
    .run();

  return {
    seeded: false,
    changesCount: changes.length,
    sent: broadcastResult.sent,
  };
}
