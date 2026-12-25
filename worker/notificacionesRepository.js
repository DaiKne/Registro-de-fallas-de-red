/**
 * D1 repository for persisting and querying structured JSON notifications.
 */

import { HttpError } from './errors.js';
import { readScalarString, utf8Length } from './catalogRepository.js';
import { nowCaracasSql } from './mappers.js';
import { withEnsuredSchema } from './schemaGuard.js';

const DEFAULT_LIST_LIMIT = 200;
const MAX_LIST_LIMIT = 1000;
const MAX_TITULO_LENGTH = 255;
const MAX_MENSAJE_LENGTH = 2000;
const VALID_DESTINOS = new Set(['noc', 'tecnico']);
const VALID_CATEGORIAS = new Set([
  'operaciones',
  'derivacion',
  'sae',
  'adminolt',
  'smartolt',
  'registro',
]);

const ensuredNotifDbs = new WeakSet();

/**
 * Ensures the `notificaciones` table and indexes exist in D1 (idempotent per DB instance).
 */
export async function ensureNotificacionesTable(db) {
  if (!db || ensuredNotifDbs.has(db)) return;

  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS notificaciones (' +
        'id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
        'tipo TEXT NOT NULL, ' +
        "categoria TEXT NOT NULL DEFAULT 'operaciones', " +
        "destino_rol TEXT NOT NULL DEFAULT 'noc', " +
        'titulo TEXT NOT NULL, ' +
        "mensaje TEXT NOT NULL DEFAULT '', " +
        'actor_usuario_id INTEGER DEFAULT NULL REFERENCES usuarios(id) ON DELETE SET NULL ON UPDATE CASCADE, ' +
        'actor_nombre TEXT DEFAULT NULL, ' +
        'derivacion_id INTEGER DEFAULT NULL REFERENCES derivaciones(id) ON DELETE SET NULL ON UPDATE CASCADE, ' +
        'correlativo TEXT DEFAULT NULL, ' +
        "payload_json TEXT NOT NULL DEFAULT '{}', " +
        'created_at TEXT NOT NULL' +
        ')'
    )
    .run();

  await db
    .prepare(
      'CREATE INDEX IF NOT EXISTS idx_notificaciones_destino_id ON notificaciones(destino_rol, id)'
    )
    .run();
  await db
    .prepare(
      'CREATE INDEX IF NOT EXISTS idx_notificaciones_destino_cat_id ON notificaciones(destino_rol, categoria, id)'
    )
    .run();
  await db
    .prepare(
      'CREATE INDEX IF NOT EXISTS idx_notificaciones_tipo_created ON notificaciones(tipo, created_at)'
    )
    .run();
  await db
    .prepare('CREATE INDEX IF NOT EXISTS idx_notificaciones_created_at ON notificaciones(created_at)')
    .run();

  ensuredNotifDbs.add(db);
}

function parseOptionalPositiveInt(rawVal) {
  if (rawVal === null || rawVal === undefined || rawVal === '') return null;
  const num = Number(rawVal);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function normalizeBoundedText(rawVal, maxLength) {
  const clean = String(rawVal ?? '').trim();
  if (!clean) return '';
  if (utf8Length(clean) <= maxLength) return clean;
  return clean.slice(0, maxLength);
}

function escapeLikeLiteral(text) {
  return String(text ?? '').replace(/[!%_]/g, '!$&');
}

function normalizePayload(rawPayload) {
  if (rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload)) {
    return rawPayload;
  }
  if (typeof rawPayload === 'string' && rawPayload.trim() !== '') {
    try {
      const parsed = JSON.parse(rawPayload);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      return {};
    }
  }
  return {};
}

function mapNotificacionRow(row) {
  let payload = {};
  try {
    const parsed = JSON.parse(String(row?.payload_json || '{}'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      payload = parsed;
    }
  } catch {
    payload = {};
  }

  return {
    id: Number(row?.id ?? 0),
    tipo: String(row?.tipo ?? ''),
    categoria: String(row?.categoria ?? 'operaciones'),
    destinoRol: String(row?.destino_rol ?? 'noc'),
    titulo: String(row?.titulo ?? ''),
    mensaje: String(row?.mensaje ?? ''),
    actorUsuarioId: parseOptionalPositiveInt(row?.actor_usuario_id),
    actorNombre:
      row?.actor_nombre !== null && row?.actor_nombre !== undefined && String(row.actor_nombre).trim() !== ''
        ? String(row.actor_nombre).trim()
        : null,
    derivacionId: parseOptionalPositiveInt(row?.derivacion_id),
    correlativo:
      row?.correlativo !== null && row?.correlativo !== undefined && String(row.correlativo).trim() !== ''
        ? String(row.correlativo).trim()
        : null,
    payload,
    createdAt: String(row?.created_at ?? ''),
  };
}

/**
 * Persists a structured notification record with a JSON payload in `notificaciones`.
 */
export async function saveNotificacion(db, input = {}, nowDate = new Date()) {
  if (!db) return null;

  const tipo = normalizeBoundedText(input?.tipo || 'evento', 64) || 'evento';
  const rawCategoria = String(input?.categoria ?? 'operaciones').trim().toLowerCase();
  const categoria = VALID_CATEGORIAS.has(rawCategoria) ? rawCategoria : 'operaciones';
  const rawDestino = String(input?.destinoRol ?? input?.destino_rol ?? 'noc').trim().toLowerCase();
  const destinoRol = VALID_DESTINOS.has(rawDestino) ? rawDestino : 'noc';
  const titulo = normalizeBoundedText(input?.titulo || 'Notificación NOC', MAX_TITULO_LENGTH) || 'Notificación NOC';
  const mensaje = normalizeBoundedText(input?.mensaje || '', MAX_MENSAJE_LENGTH);
  const actorUsuarioId = parseOptionalPositiveInt(input?.actorUsuarioId ?? input?.actor_usuario_id);
  const actorNombreClean = normalizeBoundedText(input?.actorNombre ?? input?.actor_nombre ?? '', 150);
  const actorNombre = actorNombreClean !== '' ? actorNombreClean : null;
  const derivacionId = parseOptionalPositiveInt(input?.derivacionId ?? input?.derivacion_id);
  const corrClean = normalizeBoundedText(input?.correlativo ?? '', 50);
  const correlativo = corrClean !== '' ? corrClean : null;
  const payloadObj = normalizePayload(input?.payload ?? input?.payloadJson ?? input?.payload_json);
  const payloadJson = JSON.stringify(payloadObj);
  const createdAt = nowCaracasSql(nowDate);

  const insertRes = await withEnsuredSchema(db, ensureNotificacionesTable, () =>
    db
      .prepare(
        'INSERT INTO notificaciones ' +
          '(tipo, categoria, destino_rol, titulo, mensaje, actor_usuario_id, actor_nombre, derivacion_id, correlativo, payload_json, created_at) ' +
          'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(
        tipo,
        categoria,
        destinoRol,
        titulo,
        mensaje,
        actorUsuarioId,
        actorNombre,
        derivacionId,
        correlativo,
        payloadJson,
        createdAt
      )
      .run()
  );

  const insertedId = Number(insertRes?.meta?.last_row_id ?? 0);
  if (insertedId > 0) {
    const saved = await db
      .prepare('SELECT * FROM notificaciones WHERE id = ? LIMIT 1')
      .bind(insertedId)
      .first();
    if (saved) {
      return mapNotificacionRow(saved);
    }
  }

  return {
    id: insertedId,
    tipo,
    categoria,
    destinoRol,
    titulo,
    mensaje,
    actorUsuarioId,
    actorNombre,
    derivacionId,
    correlativo,
    payload: payloadObj,
    createdAt,
  };
}

/**
 * Lists notifications with optional `sinceId`, `month`, `date`, `categoria`, `tipo`, `destino`, `q`, `page`, and `limit` filters.
 */
export async function listNotificaciones(db, filters = {}) {
  const whereClauses = [];
  const params = [];
  const maxWhereClauses = [];
  const maxParams = [];

  const destino = readScalarString(filters?.destino ?? filters?.destinoRol, 'destino').toLowerCase();
  if (destino !== '') {
    if (!VALID_DESTINOS.has(destino)) {
      throw new HttpError(400, `Destino de notificación inválido: ${destino}`, 'INVALID_FILTER', {
        field: 'destino',
      });
    }
    whereClauses.push('destino_rol = ?');
    params.push(destino);
    maxWhereClauses.push('destino_rol = ?');
    maxParams.push(destino);
  }

  const categoria = readScalarString(filters?.categoria, 'categoria').toLowerCase();
  if (categoria !== '') {
    if (!VALID_CATEGORIAS.has(categoria)) {
      throw new HttpError(400, `Categoría de notificación inválida: ${categoria}`, 'INVALID_FILTER', {
        field: 'categoria',
      });
    }
    whereClauses.push('categoria = ?');
    params.push(categoria);
    maxWhereClauses.push('categoria = ?');
    maxParams.push(categoria);
  }

  const tipo = readScalarString(filters?.tipo, 'tipo');
  if (tipo !== '') {
    whereClauses.push('tipo = ?');
    params.push(tipo);
    maxWhereClauses.push('tipo = ?');
    maxParams.push(tipo);
  }

  const month = readScalarString(filters?.month, 'month');
  if (month !== '') {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new HttpError(400, 'El parámetro month debe tener formato YYYY-MM', 'INVALID_FILTER', {
        field: 'month',
      });
    }
    whereClauses.push('substr(created_at, 1, 7) = ?');
    params.push(month);
  }

  const date = readScalarString(filters?.date, 'date');
  if (date !== '') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new HttpError(400, 'El parámetro date debe tener formato YYYY-MM-DD', 'INVALID_FILTER', {
        field: 'date',
      });
    }
    whereClauses.push('substr(created_at, 1, 10) = ?');
    params.push(date);
  }

  const rawSinceId = readScalarString(filters?.sinceId ?? filters?.since_id, 'since_id');
  let sinceId = 0;
  if (rawSinceId !== '') {
    if (!/^\d+$/.test(rawSinceId)) {
      throw new HttpError(400, 'El parámetro since_id es inválido', 'INVALID_FILTER', {
        field: 'since_id',
      });
    }
    sinceId = Number.parseInt(rawSinceId, 10);
    if (sinceId > 0) {
      whereClauses.push('id > ?');
      params.push(sinceId);
    }
  }

  const q = readScalarString(filters?.q, 'q').trim();
  if (q !== '') {
    const likePattern = `%${escapeLikeLiteral(q.toLowerCase())}%`;
    whereClauses.push(
      "(LOWER(titulo) LIKE ? ESCAPE '!' " +
        "OR LOWER(mensaje) LIKE ? ESCAPE '!' " +
        "OR LOWER(COALESCE(actor_nombre, '')) LIKE ? ESCAPE '!' " +
        "OR LOWER(COALESCE(correlativo, '')) LIKE ? ESCAPE '!' " +
        "OR LOWER(tipo) LIKE ? ESCAPE '!')"
    );
    params.push(likePattern, likePattern, likePattern, likePattern, likePattern);
  }

  const rawLimit = readScalarString(filters?.limit, 'limit');
  let limit = DEFAULT_LIST_LIMIT;
  if (rawLimit !== '') {
    if (!/^\d+$/.test(rawLimit) || Number.parseInt(rawLimit, 10) <= 0) {
      throw new HttpError(400, 'El parámetro limit es inválido', 'INVALID_FILTER', {
        field: 'limit',
      });
    }
    limit = Math.min(MAX_LIST_LIMIT, Number.parseInt(rawLimit, 10));
  }

  const rawPage = readScalarString(filters?.page, 'page');
  let page = 1;
  if (rawPage !== '') {
    if (!/^\d+$/.test(rawPage) || Number.parseInt(rawPage, 10) <= 0) {
      throw new HttpError(400, 'El parámetro page es inválido', 'INVALID_FILTER', {
        field: 'page',
      });
    }
    page = Number.parseInt(rawPage, 10);
  }

  const whereSql = whereClauses.length > 0 ? ` WHERE ${whereClauses.join(' AND ')}` : '';
  const isIncrementalPoll =
    sinceId > 0 && page === 1 && month === '' && date === '' && q === '';

  if (isIncrementalPoll) {
    const incSql = `SELECT * FROM notificaciones${whereSql} ORDER BY id DESC LIMIT ?`;
    const incParams = [...params, limit + 1];
    const listRes = await withEnsuredSchema(db, ensureNotificacionesTable, () =>
      db.prepare(incSql).bind(...incParams).all()
    );
    const rawRows = Array.isArray(listRes?.results) ? listRes.results : [];
    const hasMore = rawRows.length > limit;
    const items = (hasMore ? rawRows.slice(0, limit) : rawRows).map(mapNotificacionRow);
    const maxId = items.reduce((acc, item) => Math.max(acc, Number(item.id) || 0), sinceId);
    const total = items.length;
    return {
      data: items,
      maxId,
      total,
      page: 1,
      limit,
      totalPages: hasMore ? 2 : 1,
      hasMore,
    };
  }

  const offset = (page - 1) * limit;
  const sql = `SELECT * FROM notificaciones${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`;
  const listParams = [...params, limit, offset];
  const countSql = `SELECT COUNT(*) AS total_count FROM notificaciones${whereSql}`;

  let maxSql = 'SELECT COALESCE(MAX(id), 0) AS max_id FROM notificaciones';
  if (maxWhereClauses.length > 0) {
    maxSql += ` WHERE ${maxWhereClauses.join(' AND ')}`;
  }

  const [listRes, countRow, maxRow] = await withEnsuredSchema(
    db,
    ensureNotificacionesTable,
    () =>
      Promise.all([
        db.prepare(sql).bind(...listParams).all(),
        params.length > 0
          ? db.prepare(countSql).bind(...params).first()
          : db.prepare(countSql).first(),
        maxParams.length > 0
          ? db.prepare(maxSql).bind(...maxParams).first()
          : db.prepare(maxSql).first(),
      ])
  );

  const items = (Array.isArray(listRes?.results) ? listRes.results : []).map(mapNotificacionRow);
  const maxId = Number(maxRow?.max_id ?? 0);
  const total = Number(countRow?.total_count ?? items.length);
  const totalPages = Math.max(1, Math.ceil(total / limit));

  return {
    data: items,
    maxId,
    total,
    page,
    limit,
    totalPages,
    hasMore: page * limit < total,
  };
}
