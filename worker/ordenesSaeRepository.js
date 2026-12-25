import { HttpError } from './errors.js';
import { parseRequiredPositiveId } from './catalogRepository.js';
import { nowCaracasSql } from './mappers.js';
import { parseOrderCreationTimestamp } from './saePlusClient.js';
import { filterNocScopedOrders } from '../js/domain/nocOrders.js';
import { withEnsuredSchema } from './schemaGuard.js';

export const SAE_ORDER_WATCH_WINDOW_MS = 24 * 60 * 60 * 1000;
export const MAX_STATUS_CHECKS_PER_CYCLE = 50;

const DEFAULT_LIST_LIMIT = 500;
const MAX_LIST_LIMIT = 1000;
const SLA_TARGET_MINUTES = 15;
const SLA_TARGET_SECONDS = SLA_TARGET_MINUTES * 60;

function cleanStr(val) {
  if (val === null || val === undefined) return '';
  return String(val).trim();
}

function normalizeMatchText(value) {
  return cleanStr(value)
    .normalize('NFD')
    .replace(/\p{Mn}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function collapseDoubles(value) {
  return String(value ?? '').replace(/(.)\1+/g, '$1');
}

function toTitleCase(value) {
  const clean = cleanStr(value);
  if (!clean) return '';
  return clean
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

function normalizeDateYmd(rawDate) {
  const clean = cleanStr(rawDate);
  if (!clean) return '';
  const dmy = clean.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:[T ].*)?$/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  }
  const ymd = clean.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/);
  if (ymd) {
    return `${ymd[1]}-${ymd[2]}-${ymd[3]}`;
  }
  return '';
}

function parseOrderKey(order) {
  return cleanStr(order?.idOrden || '');
}

/**
 * Ensures `ordenes_sae` and `ordenes_sae_seguimiento` tables and indexes exist in D1.
 */
export async function ensureOrdenesSaeTables(db) {
  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS ordenes_sae (' +
        'id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
        'descripcion TEXT NOT NULL, ' +
        'analista_id INTEGER DEFAULT NULL REFERENCES analistas(id) ON DELETE SET NULL ON UPDATE CASCADE, ' +
        "fecha_registro TEXT NOT NULL DEFAULT (datetime('now'))" +
        ')'
    )
    .run();

  await db
    .prepare(
      'CREATE INDEX IF NOT EXISTS idx_ordenes_sae_analista ON ordenes_sae(analista_id)'
    )
    .run();

  await db
    .prepare(
      'CREATE INDEX IF NOT EXISTS idx_ordenes_sae_fecha_registro ON ordenes_sae(fecha_registro)'
    )
    .run();

  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS ordenes_sae_seguimiento (' +
        'id_orden TEXT PRIMARY KEY, ' +
        "nro_orden TEXT NOT NULL DEFAULT '', " +
        'first_seen_at TEXT NOT NULL, ' +
        'watch_until TEXT NOT NULL, ' +
        "status TEXT NOT NULL DEFAULT 'TRACKING' CHECK (status IN ('TRACKING', 'FINALIZADA', 'CANCELADA', 'EXPIRED')), " +
        'last_checked_at TEXT DEFAULT NULL, ' +
        'resolved_at TEXT DEFAULT NULL, ' +
        'ordenes_sae_id INTEGER DEFAULT NULL REFERENCES ordenes_sae(id) ON DELETE SET NULL ON UPDATE CASCADE, ' +
        "order_snapshot_json TEXT NOT NULL DEFAULT '{}'" +
        ')'
    )
    .run();

  await db
    .prepare(
      'CREATE INDEX IF NOT EXISTS idx_ordenes_sae_seg_status_watch ' +
        'ON ordenes_sae_seguimiento(status, watch_until)'
    )
    .run();
}

/**
 * Classifies a SaePlus order status into terminal states or null when still active/open.
 */
export function classifySaeOrderTerminalStatus(statusOrden) {
  const upper = cleanStr(statusOrden).toUpperCase();
  if (!upper) return null;
  if (upper.startsWith('FINALIZAD')) return 'FINALIZADA';
  if (upper.startsWith('CANCELAD') || upper.startsWith('ANULAD')) return 'CANCELADA';
  return null;
}

/**
 * Formats a non-negative duration in seconds into readable Spanish elapsed time.
 */
export function formatElapsedDuration(diffSeconds) {
  const safeSec = Number.isFinite(diffSeconds) ? Math.max(0, Math.floor(diffSeconds)) : 0;
  const totalMin = Math.floor(safeSec / 60);
  const secs = safeSec % 60;
  return `${totalMin} min ${secs} seg`;
}

/**
 * Computes start, completion, and elapsed duration from order detail and initial snapshot.
 */
export function computeFinalizedTiming(detail = {}, snapshot = {}) {
  const fechaInicioRaw = cleanStr(detail.fechaOrden || snapshot.fechaOrden);
  const horaInicioRaw = cleanStr(detail.horaEmi || snapshot.horaOrden);

  let parsedStart = parseOrderCreationTimestamp(fechaInicioRaw, horaInicioRaw);
  let startMs = parsedStart ? parsedStart.createdAtMs : NaN;
  if (!Number.isFinite(startMs) && snapshot.createdAt) {
    const snapMs = Date.parse(String(snapshot.createdAt));
    if (Number.isFinite(snapMs)) {
      startMs = snapMs;
    }
  }

  const fechaFinRaw = cleanStr(detail.fechaFinal || detail.fechaOrden || snapshot.fechaOrden);
  const horaFinRaw = cleanStr(detail.horaFin);
  const parsedEnd = parseOrderCreationTimestamp(fechaFinRaw, horaFinRaw);
  const endMs = parsedEnd ? parsedEnd.createdAtMs : NaN;

  let diffSeconds = null;
  let diffMinutes = null;
  let elapsedText = '';
  if (Number.isFinite(startMs) && Number.isFinite(endMs)) {
    diffSeconds = Math.max(0, Math.floor((endMs - startMs) / 1000));
    diffMinutes = Math.floor(diffSeconds / 60);
    elapsedText = formatElapsedDuration(diffSeconds);
  }

  return {
    fechaInicio: normalizeDateYmd(fechaInicioRaw),
    horaInicio: parsedStart ? parsedStart.horaOrden : horaInicioRaw,
    inicioIso: Number.isFinite(startMs) ? new Date(startMs).toISOString() : '',
    fechaFinalizacion: normalizeDateYmd(fechaFinRaw),
    horaFinalizacion: parsedEnd ? parsedEnd.horaOrden : horaFinRaw,
    finalizacionIso: Number.isFinite(endMs) ? new Date(endMs).toISOString() : '',
    tiempoTranscurridoSeg: diffSeconds,
    tiempoTranscurridoMin: diffMinutes,
    tiempoTranscurridoTexto: elapsedText || '—',
  };
}

/**
 * Resolves the local analyst record (`analistas.id`) matching a SaePlus `login_fin`.
 */
export function matchAnalistaFromSaeLogin(loginFin, saeUsersMap, dbAnalistas = []) {
  const cleanLogin = cleanStr(loginFin).toUpperCase();
  const list = Array.isArray(dbAnalistas) ? dbAnalistas : [];

  let saeUser = null;
  if (cleanLogin && saeUsersMap instanceof Map) {
    saeUser = saeUsersMap.get(cleanLogin) || null;
  } else if (cleanLogin && saeUsersMap && typeof saeUsersMap === 'object') {
    saeUser = saeUsersMap[cleanLogin] || null;
  }

  const saeFullName = cleanStr(saeUser?.fullName);
  const normSaeFull = collapseDoubles(normalizeMatchText(saeFullName));
  const saeTokens = new Set(normSaeFull.split(' ').filter(Boolean));

  let matched = null;
  if (saeTokens.size > 0) {
    const scored = [];
    for (const row of list) {
      const nombre = cleanStr(row?.nombre);
      if (!nombre) continue;
      const tokens = collapseDoubles(normalizeMatchText(nombre)).split(' ').filter(Boolean);
      if (tokens.length === 0) continue;
      if (tokens.every((t) => saeTokens.has(t))) {
        scored.push({ row, score: tokens.length });
      }
    }
    if (scored.length === 1) {
      matched = scored[0].row;
    } else if (scored.length > 1) {
      scored.sort((a, b) => b.score - a.score);
      if (scored[0].score > scored[1].score) {
        matched = scored[0].row;
      }
    }
  }

  if (!matched && cleanLogin) {
    const strippedLogin = collapseDoubles(cleanLogin.replace(/^WV/i, '').toLowerCase());
    if (strippedLogin.length >= 3) {
      const candidates = [];
      for (const row of list) {
        const nombre = cleanStr(row?.nombre);
        if (!nombre) continue;
        const tokens = collapseDoubles(normalizeMatchText(nombre)).split(' ').filter(Boolean);
        if (tokens.length === 0) continue;
        const first = tokens[0];
        const compactFull = tokens.join('');
        if (
          strippedLogin === first ||
          (tokens.length >= 2 && strippedLogin === `${first}${tokens[1].charAt(0)}`) ||
          compactFull.startsWith(strippedLogin)
        ) {
          candidates.push(row);
        }
      }
      if (candidates.length === 1) {
        matched = candidates[0];
      }
    }
  }

  return {
    analistaId: matched && Number.isFinite(Number(matched.id)) ? Number(matched.id) : null,
    analistaNombre:
      cleanStr(matched?.nombre) || (saeFullName ? toTitleCase(saeFullName) : '') || cleanLogin,
    loginFinalizacion: cleanLogin,
  };
}

function buildFinalizedOrderPayload(detail, snapshot, timing, analystInfo) {
  return {
    idOrden: cleanStr(detail.idOrden || snapshot.idOrden),
    nroOrden: cleanStr(detail.nroOrden || snapshot.nroOrden),
    nroContrato: cleanStr(detail.nroContrato || snapshot.nroContrato),
    cliente: cleanStr(detail.cliente || snapshot.cliente),
    statusOrden: 'FINALIZADA',
    tipoOrden: cleanStr(detail.tipoOrden || snapshot.tipoOrden),
    detalleTipoOrden: cleanStr(detail.detalleTipoOrden || snapshot.detalleTipoOrden),
    grupoTrabajo: cleanStr(detail.grupoTrabajo || snapshot.grupoTrabajo),
    franquicia: cleanStr(detail.franquicia || snapshot.franquicia),
    ciudad: cleanStr(detail.ciudad || snapshot.ciudad),
    sector: cleanStr(detail.sector || snapshot.sector),
    observacion: cleanStr(detail.observacion || snapshot.observacion),
    comentarioFinalizacion: cleanStr(detail.comentarioFinalizacion),
    loginEmision: cleanStr(detail.loginEmi),
    loginImpresion: cleanStr(detail.loginImp),
    loginFinalizacion: analystInfo.loginFinalizacion,
    analistaNombre: analystInfo.analistaNombre,
    fechaInicio: timing.fechaInicio,
    horaInicio: timing.horaInicio,
    inicioIso: timing.inicioIso,
    fechaFinalizacion: timing.fechaFinalizacion,
    horaFinalizacion: timing.horaFinalizacion,
    finalizacionIso: timing.finalizacionIso,
    tiempoTranscurridoSeg: timing.tiempoTranscurridoSeg,
    tiempoTranscurridoMin: timing.tiempoTranscurridoMin,
    tiempoTranscurridoTexto: timing.tiempoTranscurridoTexto,
  };
}

async function loadAnalistasFromDb(db) {
  const res = await db.prepare('SELECT id, nombre FROM analistas ORDER BY id ASC').all();
  return Array.isArray(res?.results) ? res.results : [];
}

/**
 * Tracks scoped NOC orders for 30 minutes, checking status transitions and storing finalized orders in `ordenes_sae`.
 */
export async function syncTrackedSaeOrders(
  db,
  saeClient,
  rawOrders,
  { nowMs = Date.now(), maxChecks = MAX_STATUS_CHECKS_PER_CYCLE } = {}
) {
  if (!db) {
    return {
      trackedAdded: 0,
      checked: 0,
      finalizedSaved: 0,
      cancelledStopped: 0,
      expiredStopped: 0,
      activeTracking: 0,
    };
  }

  const nowIso = new Date(nowMs).toISOString();
  const watchUntilIso = new Date(nowMs + SAE_ORDER_WATCH_WINDOW_MS).toISOString();
  const list = Array.isArray(rawOrders) ? rawOrders : [];
  const scopedOrders = filterNocScopedOrders(list);

  const openStatusById = new Map();
  for (const order of list) {
    const idOrden = parseOrderKey(order);
    if (idOrden) {
      openStatusById.set(idOrden, cleanStr(order?.statusOrden).toUpperCase());
    }
  }

  let trackedAdded = 0;
  for (const order of scopedOrders) {
    const idOrden = parseOrderKey(order);
    if (!idOrden) continue;
    const nroOrden = cleanStr(order?.nroOrden);
    const snapshotJson = JSON.stringify(order);

    const existing = await withEnsuredSchema(db, ensureOrdenesSaeTables, () =>
      db
        .prepare('SELECT status, ordenes_sae_id FROM ordenes_sae_seguimiento WHERE id_orden = ? LIMIT 1')
        .bind(idOrden)
        .first()
    );

    if (!existing) {
      await db
        .prepare(
          'INSERT INTO ordenes_sae_seguimiento ' +
            '(id_orden, nro_orden, first_seen_at, watch_until, status, last_checked_at, order_snapshot_json) ' +
            "VALUES (?, ?, ?, ?, 'TRACKING', ?, ?)"
        )
        .bind(idOrden, nroOrden, nowIso, watchUntilIso, nowIso, snapshotJson)
        .run();
      trackedAdded += 1;
    } else if (existing.status === 'TRACKING') {
      await db
        .prepare(
          'UPDATE ordenes_sae_seguimiento ' +
            "SET nro_orden = CASE WHEN ? != '' THEN ? ELSE nro_orden END, " +
            'watch_until = ?, last_checked_at = ?, order_snapshot_json = ? ' +
            "WHERE id_orden = ? AND status = 'TRACKING'"
        )
        .bind(nroOrden, nroOrden, watchUntilIso, nowIso, snapshotJson, idOrden)
        .run();
    } else if (existing.status === 'EXPIRED' && existing.ordenes_sae_id === null) {
      await db
        .prepare(
          'UPDATE ordenes_sae_seguimiento ' +
            "SET status = 'TRACKING', " +
            "nro_orden = CASE WHEN ? != '' THEN ? ELSE nro_orden END, " +
            'watch_until = ?, last_checked_at = ?, resolved_at = NULL, order_snapshot_json = ? ' +
            "WHERE id_orden = ? AND status = 'EXPIRED' AND ordenes_sae_id IS NULL"
        )
        .bind(nroOrden, nroOrden, watchUntilIso, nowIso, snapshotJson, idOrden)
        .run();
      trackedAdded += 1;
    }
  }

  const trackingRes = await withEnsuredSchema(db, ensureOrdenesSaeTables, () =>
    db
      .prepare(
        'SELECT id_orden, nro_orden, first_seen_at, watch_until, order_snapshot_json ' +
          "FROM ordenes_sae_seguimiento WHERE status = 'TRACKING' " +
          'ORDER BY first_seen_at ASC'
      )
      .all()
  );
  const trackingRows = Array.isArray(trackingRes?.results) ? trackingRes.results : [];

  const canFetchDetail = typeof saeClient?.fetchOrderDetailById === 'function';
  let checked = 0;
  let finalizedSaved = 0;
  let cancelledStopped = 0;
  let expiredStopped = 0;

  if (!canFetchDetail) {
    for (const row of trackingRows) {
      const watchUntilMs = Date.parse(String(row.watch_until || ''));
      if (Number.isFinite(watchUntilMs) && nowMs >= watchUntilMs) {
        await db
          .prepare(
            "UPDATE ordenes_sae_seguimiento SET status = 'EXPIRED', last_checked_at = ?, resolved_at = ? " +
              "WHERE id_orden = ? AND status = 'TRACKING'"
          )
          .bind(nowIso, nowIso, row.id_orden)
          .run();
        expiredStopped += 1;
      }
    }
    const activeRow = await db
      .prepare("SELECT COUNT(*) AS total FROM ordenes_sae_seguimiento WHERE status = 'TRACKING'")
      .first();
    return {
      trackedAdded,
      checked,
      finalizedSaved,
      cancelledStopped,
      expiredStopped,
      activeTracking: Number(activeRow?.total ?? 0),
    };
  }

  const candidates = trackingRows.filter((row) => {
    const idOrden = cleanStr(row.id_orden);
    const currentStatus = openStatusById.get(idOrden);
    const missingFromOpenList = !openStatusById.has(idOrden);
    const hasTerminalInOpenList = classifySaeOrderTerminalStatus(currentStatus) !== null;
    const watchUntilMs = Date.parse(String(row.watch_until || ''));
    const isWatchExpired = Number.isFinite(watchUntilMs) && nowMs >= watchUntilMs;
    return missingFromOpenList || hasTerminalInOpenList || isWatchExpired;
  });

  let saeUsersLoaded = false;
  let saeUsersMap = new Map();
  let dbAnalistasLoaded = false;
  let dbAnalistas = [];

  for (const row of candidates.slice(0, Math.max(0, Number(maxChecks) || 0))) {
    const idOrden = cleanStr(row.id_orden);
    const watchUntilMs = Date.parse(String(row.watch_until || ''));
    const isOverdue = Number.isFinite(watchUntilMs) && nowMs >= watchUntilMs;

    let detail = null;
    try {
      detail = await saeClient.fetchOrderDetailById(idOrden);
      checked += 1;
    } catch (err) {
      console.warn(
        JSON.stringify({
          level: 'warn',
          scope: 'ordenes_sae',
          action: 'fetchOrderDetailById',
          idOrden,
          error: err instanceof Error ? err.message : String(err),
        })
      );
      continue;
    }

    if (!detail) {
      if (isOverdue) {
        await db
          .prepare(
            "UPDATE ordenes_sae_seguimiento SET status = 'EXPIRED', last_checked_at = ?, resolved_at = ? " +
              "WHERE id_orden = ? AND status = 'TRACKING'"
          )
          .bind(nowIso, nowIso, idOrden)
          .run();
        expiredStopped += 1;
      } else {
        await db
          .prepare(
            'UPDATE ordenes_sae_seguimiento SET last_checked_at = ? ' +
              "WHERE id_orden = ? AND status = 'TRACKING'"
          )
          .bind(nowIso, idOrden)
          .run();
      }
      continue;
    }

    const terminalStatus = classifySaeOrderTerminalStatus(detail.statusOrden);
    if (terminalStatus === 'FINALIZADA') {
      const currentSeg = await db
        .prepare('SELECT status, ordenes_sae_id FROM ordenes_sae_seguimiento WHERE id_orden = ? LIMIT 1')
        .bind(idOrden)
        .first();
      if (!currentSeg || currentSeg.status !== 'TRACKING' || currentSeg.ordenes_sae_id !== null) {
        continue;
      }

      if (!saeUsersLoaded) {
        saeUsersLoaded = true;
        if (typeof saeClient?.fetchSaeUsersMap === 'function') {
          try {
            saeUsersMap = await saeClient.fetchSaeUsersMap();
          } catch {
            saeUsersMap = new Map();
          }
        }
      }
      if (!dbAnalistasLoaded) {
        dbAnalistasLoaded = true;
        dbAnalistas = await loadAnalistasFromDb(db);
      }

      let snapshot = {};
      try {
        snapshot = JSON.parse(String(row.order_snapshot_json || '{}')) || {};
      } catch {
        snapshot = {};
      }

      const timing = computeFinalizedTiming(detail, snapshot);
      const analystInfo = matchAnalistaFromSaeLogin(detail.loginFin, saeUsersMap, dbAnalistas);
      const payload = buildFinalizedOrderPayload(detail, snapshot, timing, analystInfo);
      const fechaRegistro = nowCaracasSql(new Date(nowMs));

      const insertRes = await db
        .prepare('INSERT INTO ordenes_sae (descripcion, analista_id, fecha_registro) VALUES (?, ?, ?)')
        .bind(JSON.stringify(payload), analystInfo.analistaId, fechaRegistro)
        .run();
      const insertedId = Number(insertRes?.meta?.last_row_id ?? 0) || null;

      await db
        .prepare(
          "UPDATE ordenes_sae_seguimiento SET status = 'FINALIZADA', last_checked_at = ?, resolved_at = ?, ordenes_sae_id = ? " +
            "WHERE id_orden = ? AND status = 'TRACKING'"
        )
        .bind(nowIso, nowIso, insertedId, idOrden)
        .run();
      finalizedSaved += 1;
    } else if (terminalStatus === 'CANCELADA') {
      await db
        .prepare(
          "UPDATE ordenes_sae_seguimiento SET status = 'CANCELADA', last_checked_at = ?, resolved_at = ? " +
            "WHERE id_orden = ? AND status = 'TRACKING'"
        )
        .bind(nowIso, nowIso, idOrden)
        .run();
      cancelledStopped += 1;
    } else if (isOverdue) {
      await db
        .prepare(
          "UPDATE ordenes_sae_seguimiento SET status = 'EXPIRED', last_checked_at = ?, resolved_at = ? " +
            "WHERE id_orden = ? AND status = 'TRACKING'"
        )
        .bind(nowIso, nowIso, idOrden)
        .run();
      expiredStopped += 1;
    } else {
      await db
        .prepare(
          'UPDATE ordenes_sae_seguimiento SET last_checked_at = ? ' +
            "WHERE id_orden = ? AND status = 'TRACKING'"
        )
        .bind(nowIso, idOrden)
        .run();
    }
  }

  const activeRow = await db
    .prepare("SELECT COUNT(*) AS total FROM ordenes_sae_seguimiento WHERE status = 'TRACKING'")
    .first();

  return {
    trackedAdded,
    checked,
    finalizedSaved,
    cancelledStopped,
    expiredStopped,
    activeTracking: Number(activeRow?.total ?? 0),
  };
}

function parseStoredOrderRow(row) {
  let desc = {};
  try {
    const parsed = JSON.parse(String(row?.descripcion ?? '{}'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      desc = parsed;
    }
  } catch {
    desc = {};
  }

  const analistaId =
    row?.analista_id !== null && row?.analista_id !== undefined && Number.isFinite(Number(row.analista_id))
      ? Number(row.analista_id)
      : null;
  const dbAnalistaNombre = cleanStr(row?.analista_nombre_db);
  const tiempoMin =
    desc.tiempoTranscurridoMin !== null &&
    desc.tiempoTranscurridoMin !== undefined &&
    Number.isFinite(Number(desc.tiempoTranscurridoMin))
      ? Number(desc.tiempoTranscurridoMin)
      : null;

  const tiempoSeg =
    desc.tiempoTranscurridoSeg !== null &&
    desc.tiempoTranscurridoSeg !== undefined &&
    desc.tiempoTranscurridoSeg !== '' &&
    Number.isFinite(Number(desc.tiempoTranscurridoSeg))
      ? Math.max(0, Math.floor(Number(desc.tiempoTranscurridoSeg)))
      : null;

  return {
    id: Number(row?.id ?? 0),
    idOrden: cleanStr(desc.idOrden),
    nroOrden: cleanStr(desc.nroOrden),
    nroContrato: cleanStr(desc.nroContrato),
    cliente: cleanStr(desc.cliente),
    statusOrden: cleanStr(desc.statusOrden || 'FINALIZADA'),
    tipoOrden: cleanStr(desc.tipoOrden),
    detalleTipoOrden: cleanStr(desc.detalleTipoOrden),
    grupoTrabajo: cleanStr(desc.grupoTrabajo),
    franquicia: cleanStr(desc.franquicia),
    ciudad: cleanStr(desc.ciudad),
    sector: cleanStr(desc.sector),
    observacion: cleanStr(desc.observacion),
    comentarioFinalizacion: cleanStr(desc.comentarioFinalizacion),
    loginEmision: cleanStr(desc.loginEmision),
    loginImpresion: cleanStr(desc.loginImpresion),
    loginFinalizacion: cleanStr(desc.loginFinalizacion),
    analistaId,
    analistaNombre: dbAnalistaNombre || cleanStr(desc.analistaNombre) || cleanStr(desc.loginFinalizacion),
    fechaInicio: cleanStr(desc.fechaInicio),
    horaInicio: cleanStr(desc.horaInicio),
    inicioIso: cleanStr(desc.inicioIso),
    fechaFinalizacion: cleanStr(desc.fechaFinalizacion),
    horaFinalizacion: cleanStr(desc.horaFinalizacion),
    finalizacionIso: cleanStr(desc.finalizacionIso),
    tiempoTranscurridoSeg: tiempoSeg,
    tiempoTranscurridoMin: tiempoMin,
    tiempoTranscurridoTexto:
      tiempoSeg !== null
        ? formatElapsedDuration(tiempoSeg)
        : cleanStr(desc.tiempoTranscurridoTexto || '—'),
    fechaRegistro: cleanStr(row?.fecha_registro),
    descripcion: desc,
  };
}

/**
 * Lists finalized SaePlus orders stored in `ordenes_sae` with optional month, analyst, and text filters.
 */
export async function listOrdenesSae(
  db,
  { month = '', analistaId = null, q = '', limit = DEFAULT_LIST_LIMIT } = {}
) {
  const cleanMonth = cleanStr(month);
  if (cleanMonth !== '' && !/^\d{4}-(0[1-9]|1[0-2])$/.test(cleanMonth)) {
    throw new HttpError(400, 'El parámetro month debe tener formato YYYY-MM', 'INVALID_FILTER');
  }

  let parsedAnalistaId = null;
  if (analistaId !== null && analistaId !== undefined && String(analistaId).trim() !== '') {
    const rawAnalista = String(analistaId).trim();
    if (!/^\d+$/.test(rawAnalista) || Number.parseInt(rawAnalista, 10) <= 0) {
      throw new HttpError(400, 'El parámetro analista_id es inválido', 'INVALID_FILTER');
    }
    parsedAnalistaId = Number.parseInt(rawAnalista, 10);
  }

  const parsedLimit = Math.min(
    MAX_LIST_LIMIT,
    Math.max(1, Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : DEFAULT_LIST_LIMIT)
  );

  const [rowsRes, segCountsRes] = await withEnsuredSchema(db, ensureOrdenesSaeTables, () =>
    Promise.all([
      db
        .prepare(
          'SELECT o.id, o.descripcion, o.analista_id, o.fecha_registro, a.nombre AS analista_nombre_db ' +
            'FROM ordenes_sae o ' +
            'LEFT JOIN analistas a ON a.id = o.analista_id ' +
            'ORDER BY o.id DESC ' +
            'LIMIT ?'
        )
        .bind(parsedLimit)
        .all(),
      db
        .prepare('SELECT status, COUNT(*) AS total FROM ordenes_sae_seguimiento GROUP BY status')
        .all(),
    ])
  );

  let activeTracking = 0;
  let expiredTracking = 0;
  let cancelledTracking = 0;
  for (const sRow of Array.isArray(segCountsRes?.results) ? segCountsRes.results : []) {
    const st = cleanStr(sRow?.status).toUpperCase();
    const cnt = Number(sRow?.total ?? 0);
    if (st === 'TRACKING') activeTracking += cnt;
    else if (st === 'EXPIRED') expiredTracking += cnt;
    else if (st === 'CANCELADA') cancelledTracking += cnt;
  }

  const rawRows = Array.isArray(rowsRes?.results) ? rowsRes.results : [];
  const allParsed = rawRows.map(parseStoredOrderRow);

  const words = normalizeMatchText(q).split(' ').filter(Boolean);
  const filtered = allParsed.filter((item) => {
    if (cleanMonth) {
      const refMonth = (item.fechaFinalizacion || item.fechaInicio || item.fechaRegistro).slice(0, 7);
      if (refMonth !== cleanMonth) return false;
    }
    if (parsedAnalistaId !== null && item.analistaId !== parsedAnalistaId) {
      return false;
    }
    if (words.length > 0) {
      const haystack = normalizeMatchText(
        [
          item.nroOrden,
          item.nroContrato,
          item.cliente,
          item.tipoOrden,
          item.detalleTipoOrden,
          item.grupoTrabajo,
          item.franquicia,
          item.ciudad,
          item.sector,
          item.observacion,
          item.comentarioFinalizacion,
          item.analistaNombre,
          item.loginFinalizacion,
        ].join(' ')
      );
      if (!words.every((w) => haystack.includes(w))) {
        return false;
      }
    }
    return true;
  });

  let secondsSum = 0;
  let secondsCount = 0;
  let withinSla = 0;
  let outsideSla = 0;
  for (const item of filtered) {
    const secs =
      item.tiempoTranscurridoSeg !== null
        ? item.tiempoTranscurridoSeg
        : item.tiempoTranscurridoMin !== null
          ? item.tiempoTranscurridoMin * 60
          : null;
    if (secs !== null) {
      secondsSum += secs;
      secondsCount += 1;
      if (secs <= SLA_TARGET_SECONDS) {
        withinSla += 1;
      } else {
        outsideSla += 1;
      }
    }
  }

  const avgSeconds = secondsCount > 0 ? Math.round(secondsSum / secondsCount) : null;
  const avgMinutes =
    secondsCount > 0 ? Math.round((secondsSum / secondsCount / 60) * 10) / 10 : null;
  const avgTexto = avgSeconds !== null ? formatElapsedDuration(avgSeconds) : null;

  return {
    data: filtered,
    stats: {
      total: filtered.length,
      activeTracking,
      expiredTracking,
      cancelledTracking,
      avgMinutes,
      avgSeconds,
      avgTexto,
      withinSla,
      outsideSla,
    },
  };
}

/**
 * Superadmin-only: permanently deletes a finalized order saved in `ordenes_sae`.
 * The tracking row is kept (detached) so the same order is never saved again.
 */
export async function deleteOrdenSae(db, id) {
  const numericId = parseRequiredPositiveId(id, 'El ID de la orden SAE es inválido', 'INVALID_ID');

  const existing = await withEnsuredSchema(db, ensureOrdenesSaeTables, () =>
    db.prepare('SELECT id FROM ordenes_sae WHERE id = ? LIMIT 1').bind(numericId).first()
  );
  if (!existing) {
    throw new HttpError(404, 'Orden SAE no encontrada', 'NOT_FOUND');
  }

  await db
    .prepare('UPDATE ordenes_sae_seguimiento SET ordenes_sae_id = NULL WHERE ordenes_sae_id = ?')
    .bind(numericId)
    .run();
  await db.prepare('DELETE FROM ordenes_sae WHERE id = ?').bind(numericId).run();

  return { id: numericId };
}
