import { HttpError } from './errors.js';
import { nowCaracasSql } from './mappers.js';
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

export async function upsertPushSubscription(db, body, userAgent = '') {
  await ensurePushTables(db);
  const { endpoint, p256dh, auth } = validatePushSubscriptionInput(body);
  const cleanUa = String(userAgent ?? '').trim().slice(0, 500) || null;
  const now = nowCaracasSql();

  await db
    .prepare(
      'INSERT INTO push_subscriptions (endpoint, p256dh, auth, user_agent, created_at, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?) ' +
        'ON CONFLICT(endpoint) DO UPDATE SET ' +
        'p256dh = excluded.p256dh, ' +
        'auth = excluded.auth, ' +
        'user_agent = excluded.user_agent, ' +
        'updated_at = excluded.updated_at'
    )
    .bind(endpoint, p256dh, auth, cleanUa, now, now)
    .run();

  return { subscribed: true, endpoint };
}

export async function deletePushSubscription(db, endpoint) {
  await ensurePushTables(db);
  const cleanEndpoint = typeof endpoint === 'string' ? endpoint.trim() : '';
  if (!cleanEndpoint) {
    throw new HttpError(400, 'El endpoint de suscripción es obligatorio', 'INVALID_PUSH_SUBSCRIPTION');
  }

  const res = await db
    .prepare('DELETE FROM push_subscriptions WHERE endpoint = ?')
    .bind(cleanEndpoint)
    .run();

  return {
    unsubscribed: true,
    deleted: Number(res?.meta?.changes ?? 0) > 0,
  };
}

export async function listPushSubscriptions(db) {
  await ensurePushTables(db);
  const res = await db
    .prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions ORDER BY id ASC')
    .all();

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
  { excludeEndpoint = '', fetchImpl = globalThis.fetch } = {}
) {
  const customSender = typeof env?.PUSH_SENDER === 'function' ? env.PUSH_SENDER : null;
  const vapidConfig = getVapidConfig(env);

  if (!customSender && !vapidConfig.configured) {
    return { sent: 0, failed: 0, pruned: 0, skipped: true };
  }

  const allSubs = await listPushSubscriptions(db);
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

export async function processNewNocOrdersForPush(
  db,
  env,
  rawOrders,
  { fetchImpl = globalThis.fetch } = {}
) {
  await ensurePushTables(db);

  const scopedOrders = sortNocOrdersNewestFirst(filterNocScopedOrders(rawOrders));
  const currentKeys = scopedOrders.map(getOrderKey).filter(Boolean);
  const now = nowCaracasSql();

  const row = await db
    .prepare('SELECT seen_ids_json FROM push_noc_state WHERE id = 1 LIMIT 1')
    .first();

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

  const broadcastResult = await broadcastWebPush(
    db,
    env,
    buildNocOrdersPushPayload(newOrders),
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
  await ensurePushTables(db);
  const now = nowCaracasSql();

  const row = await db
    .prepare('SELECT states_json FROM push_adminolt_state WHERE id = 1 LIMIT 1')
    .first();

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

  const changes = detectAdminOltStateChanges(prevMap, snapshot);
  const nextMap = buildAdminOltStateMap(snapshot, prevMap);
  await db
    .prepare('UPDATE push_adminolt_state SET states_json = ?, updated_at = ? WHERE id = 1')
    .bind(JSON.stringify(nextMap), now)
    .run();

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

  const broadcastResult = await broadcastWebPush(
    db,
    env,
    buildAdminOltChangesPushPayload(changes),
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

  await ensurePushTables(db);
  const now = nowCaracasSql();

  const row = await db
    .prepare('SELECT states_json FROM push_smartolt_state WHERE id = 1 LIMIT 1')
    .first();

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
  const changes = filterNotifiableSmartOltChanges(allChanges);
  const nextMap = buildSmartOltStateMap(snapshot, prevMap);

  if (changes.length === 0) {
    await db
      .prepare('UPDATE push_smartolt_state SET states_json = ?, updated_at = ? WHERE id = 1')
      .bind(JSON.stringify(nextMap), now)
      .run();

    return { seeded: false, changesCount: 0, sent: 0 };
  }

  const payload = buildSmartOltChangesPushPayload(changes);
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
