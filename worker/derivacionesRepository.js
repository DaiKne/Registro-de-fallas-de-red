/**
 * D1 repository for `derivaciones`, atomic NOC remit workflow, and technician portal updates.
 */

import { HttpError } from './errors.js';
import {
  parseRequiredPositiveId,
  readScalarString,
  resolveAnalistaId,
  utf8Length,
} from './catalogRepository.js';
import {
  extractCorrelativo,
  formatEventId,
  normalizeFullTime,
  normalizeTime,
  nowCaracasSql,
  padCorrelativo,
} from './mappers.js';
import { createRegistro, findRegistrosByCorrelativo } from './registroRepository.js';
import { withEnsuredSchema } from './schemaGuard.js';

export const VALID_DERIVACION_ESTADOS = new Set(['PENDIENTE', 'EN_PROCESO', 'RESUELTO']);

const MAX_OBSERVACION_LENGTH = 2000;
const MAX_AREA_LENGTH = 100;
const MAX_REMITIDO_POR_LENGTH = 150;
const DEFAULT_LIST_LIMIT = 500;
const MAX_LIST_LIMIT = 1000;

const dbCorrelativoLocks = new WeakMap();
const ensuredTimestampsDbs = new WeakSet();

async function ensureDerivacionesTimestamps(db) {
  if (!db || ensuredTimestampsDbs.has(db)) return;
  const res = await db.prepare('PRAGMA table_info(derivaciones)').all();
  const cols = new Set(
    (Array.isArray(res?.results) ? res.results : []).map((col) =>
      String(col?.name || '').toLowerCase()
    )
  );
  if (!cols.has('visto_at')) {
    await db.prepare('ALTER TABLE derivaciones ADD COLUMN visto_at TEXT DEFAULT NULL').run();
  }
  if (!cols.has('recibido_at')) {
    await db.prepare('ALTER TABLE derivaciones ADD COLUMN recibido_at TEXT DEFAULT NULL').run();
  }
  if (!cols.has('oculto')) {
    await db
      .prepare('ALTER TABLE derivaciones ADD COLUMN oculto INTEGER NOT NULL DEFAULT 0')
      .run();
  }
  if (!cols.has('recibido_por_usuario_id')) {
    await db
      .prepare('ALTER TABLE derivaciones ADD COLUMN recibido_por_usuario_id INTEGER DEFAULT NULL')
      .run();
  }
  if (!cols.has('recibido_por_nombre')) {
    await db
      .prepare('ALTER TABLE derivaciones ADD COLUMN recibido_por_nombre TEXT DEFAULT NULL')
      .run();
  }
  if (!cols.has('comentario_at')) {
    await db
      .prepare('ALTER TABLE derivaciones ADD COLUMN comentario_at TEXT DEFAULT NULL')
      .run();
  }
  if (!cols.has('comentario_por_usuario_id')) {
    await db
      .prepare('ALTER TABLE derivaciones ADD COLUMN comentario_por_usuario_id INTEGER DEFAULT NULL')
      .run();
  }
  if (!cols.has('comentario_por_nombre')) {
    await db
      .prepare('ALTER TABLE derivaciones ADD COLUMN comentario_por_nombre TEXT DEFAULT NULL')
      .run();
  }
  ensuredTimestampsDbs.add(db);
}

const BASE_DERIVACION_SELECT =
  'SELECT ' +
  'd.*, ' +
  'r.id_evento, ' +
  'r.estado AS registro_estado, ' +
  'r.fecha_inicio, ' +
  'r.hora_inicio, ' +
  'r.fecha_accion, ' +
  'r.hora_accion, ' +
  'r.fecha_actualizacion, ' +
  'r.tarjeta, ' +
  'r.pon, ' +
  'r.caja_nap, ' +
  'r.coordenadas, ' +
  'r.usuarios, ' +
  'r.ticket, ' +
  'r.tiempo_afectacion, ' +
  'r.observacion, ' +
  'r.observacion_actualizacion, ' +
  'r.acciones, ' +
  'a.nombre AS analista_nombre, ' +
  'tf.descripcion AS tipo_falla_desc, ' +
  'e.descripcion AS equipo_desc, ' +
  'u.nombre AS tecnico_nombre, ' +
  'u.area AS tecnico_area ' +
  'FROM derivaciones d ' +
  'INNER JOIN registros r ON r.id = d.registro_id ' +
  'LEFT JOIN analistas a ON a.id = r.analista_id ' +
  'LEFT JOIN tipos_de_fallas tf ON tf.id = r.tipo_falla_id ' +
  'LEFT JOIN equipo_hub_olt e ON e.id = r.equipo_id ' +
  'LEFT JOIN usuarios u ON u.id = d.tecnico_usuario_id';

function normalizeAreaKey(value) {
  return String(value ?? '').trim().toLowerCase();
}

const EFFECTIVE_AREA_EXPR =
  "LOWER(TRIM(COALESCE(NULLIF(TRIM(d.area_derivada), ''), u.area, '')))";

async function resolveTecnicoUser(db, tecnicoUserId) {
  const id = parseRequiredPositiveId(
    tecnicoUserId,
    'El ID del técnico es inválido',
    'INVALID_TECNICO_ID'
  );
  const row = await db
    .prepare('SELECT id, nombre, rol, area, activo FROM usuarios WHERE id = ? LIMIT 1')
    .bind(id)
    .first();
  if (!row) {
    throw new HttpError(404, 'Técnico no encontrado', 'NOT_FOUND');
  }
  return {
    id: Number(row.id),
    nombre: String(row.nombre ?? '').trim() || 'Técnico',
    rol: String(row.rol ?? '').trim().toLowerCase(),
    area: String(row.area ?? '').trim(),
    areaKey: normalizeAreaKey(row.area),
    activo: Number(row.activo) === 1,
  };
}

function withCorrelativoLock(db, paddedCorr, taskFn) {
  let lockMap = dbCorrelativoLocks.get(db);
  if (!lockMap) {
    lockMap = new Map();
    dbCorrelativoLocks.set(db, lockMap);
  }

  const prev = lockMap.get(paddedCorr) || Promise.resolve();
  const next = prev.catch(() => {}).then(() => taskFn());
  lockMap.set(paddedCorr, next);

  const cleanup = () => {
    if (lockMap.get(paddedCorr) === next) {
      lockMap.delete(paddedCorr);
    }
  };
  next.then(cleanup, cleanup);

  return next;
}

function normalizeUsuarios(rawUsuarios) {
  if (rawUsuarios === null || rawUsuarios === undefined || rawUsuarios === '') {
    return '';
  }
  const num = Number(rawUsuarios);
  if (Number.isFinite(num)) {
    return Math.trunc(num);
  }
  return String(rawUsuarios);
}

function mapDerivacionRow(row) {
  const regArea = row?.registro_area_derivada;
  const regAreaClean =
    regArea !== null && regArea !== undefined && String(regArea).trim() !== ''
      ? String(regArea).trim()
      : null;
  const rawVisto = row?.visto_at;
  const vistoAt =
    rawVisto !== null && rawVisto !== undefined && String(rawVisto).trim() !== ''
      ? String(rawVisto).trim()
      : null;
  const rawRecibido = row?.recibido_at;
  const recibidoAtExplicit =
    rawRecibido !== null && rawRecibido !== undefined && String(rawRecibido).trim() !== ''
      ? String(rawRecibido).trim()
      : null;
  const estado = String(row.estado ?? 'PENDIENTE');
  const recibidoAt =
    recibidoAtExplicit !== null
      ? recibidoAtExplicit
      : estado.toUpperCase() === 'RESUELTO'
        ? regAreaClean
        : null;
  const observacionArea = String(row.observacion_area ?? '').trim();
  const tecnicoNombre = String(row.tecnico_nombre ?? '').trim();

  const rawRecibidoPorId = row?.recibido_por_usuario_id;
  const recibidoPorUsuarioId =
    rawRecibidoPorId !== null && rawRecibidoPorId !== undefined && Number(rawRecibidoPorId) > 0
      ? Number(rawRecibidoPorId)
      : null;
  const rawRecibidoPorNombre =
    row?.recibido_por_nombre !== null &&
    row?.recibido_por_nombre !== undefined &&
    String(row.recibido_por_nombre).trim() !== ''
      ? String(row.recibido_por_nombre).trim()
      : null;
  const recibidoPorNombre =
    rawRecibidoPorNombre !== null
      ? rawRecibidoPorNombre
      : recibidoAt !== null && tecnicoNombre !== ''
        ? tecnicoNombre
        : null;

  const rawComentarioAt = row?.comentario_at;
  const comentarioAtExplicit =
    rawComentarioAt !== null && rawComentarioAt !== undefined && String(rawComentarioAt).trim() !== ''
      ? String(rawComentarioAt).trim()
      : null;
  const comentarioAt =
    comentarioAtExplicit !== null
      ? comentarioAtExplicit
      : observacionArea !== ''
        ? regAreaClean
        : null;
  const rawComentarioPorId = row?.comentario_por_usuario_id;
  const comentarioPorUsuarioId =
    rawComentarioPorId !== null && rawComentarioPorId !== undefined && Number(rawComentarioPorId) > 0
      ? Number(rawComentarioPorId)
      : null;
  const rawComentarioPorNombre =
    row?.comentario_por_nombre !== null &&
    row?.comentario_por_nombre !== undefined &&
    String(row.comentario_por_nombre).trim() !== ''
      ? String(row.comentario_por_nombre).trim()
      : null;
  const comentarioPorNombre =
    rawComentarioPorNombre !== null
      ? rawComentarioPorNombre
      : observacionArea !== '' && tecnicoNombre !== ''
        ? tecnicoNombre
        : null;

  return {
    id: Number(row.id),
    registroId: Number(row.registro_id),
    correlativo: String(row.correlativo ?? ''),
    idEvento: String(row.id_evento ?? ''),
    registroEstado: String(row.registro_estado ?? ''),
    analistaNombre: String(row.analista_nombre ?? ''),
    tipoFalla: String(row.tipo_falla_desc ?? ''),
    olt: String(row.equipo_desc ?? ''),
    tarjeta: String(row.tarjeta ?? ''),
    pon: String(row.pon ?? ''),
    cajaNap: String(row.caja_nap ?? ''),
    coordenadas: String(row.coordenadas ?? ''),
    usuarios: normalizeUsuarios(row.usuarios),
    ticket: String(row.ticket ?? ''),
    fechaInicio: String(row.fecha_inicio ?? ''),
    horaInicio: normalizeTime(row.hora_inicio),
    fechaAccion: String(row.fecha_accion ?? ''),
    horaAccion: normalizeTime(row.hora_accion),
    fechaActualizacion: String(row.fecha_actualizacion ?? ''),
    tiempoAfectacion: String(row.tiempo_afectacion ?? ''),
    acciones: String(row.acciones ?? ''),
    tecnicoUsuarioId:
      row.tecnico_usuario_id !== null && row.tecnico_usuario_id !== undefined
        ? Number(row.tecnico_usuario_id)
        : null,
    tecnicoNombre: String(row.tecnico_nombre ?? ''),
    tecnicoArea: String(row.tecnico_area ?? ''),
    areaDerivada: String(row.area_derivada ?? ''),
    remitidoPor: String(row.remitido_por ?? ''),
    observacionDerivacion: String(row.observacion_derivacion ?? ''),
    fechaDerivacion: String(row.fecha_derivacion ?? ''),
    estado,
    vistoAt,
    recibidoAt,
    recibidoPorUsuarioId,
    recibidoPorNombre,
    registroAreaDerivada: regAreaClean,
    observacionArea: String(row.observacion_area ?? ''),
    comentarioAt,
    comentarioPorUsuarioId,
    comentarioPorNombre,
    oculto: Boolean(Number(row?.oculto ?? 0)),
    observacion: String(row.observacion ?? ''),
    observacionActualizacion: String(row.observacion_actualizacion ?? ''),
  };
}

function computeCaracasElapsedText(fechaInicio, horaInicio, nowDate = new Date()) {
  const dateStr = String(fechaInicio ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return '0 min';
  }
  const startTime = normalizeFullTime(horaInicio) ?? '00:00:00';
  const startMs = Date.parse(`${dateStr}T${startTime}-04:00`);
  if (Number.isNaN(startMs)) {
    return '0 min';
  }
  const totalMinutes = Math.max(0, Math.floor((nowDate.getTime() - startMs) / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours ? `${hours} h ` : ''}${minutes} min`;
}

function validateOptionalText(rawValue, fieldName) {
  const trimmed = readScalarString(rawValue, fieldName);
  if (trimmed !== '' && utf8Length(trimmed) > MAX_OBSERVACION_LENGTH) {
    throw new HttpError(
      400,
      `El campo ${fieldName} excede el máximo de ${MAX_OBSERVACION_LENGTH} caracteres`,
      'VALUE_TOO_LONG',
      { field: fieldName, maxLength: MAX_OBSERVACION_LENGTH }
    );
  }
  return trimmed;
}

async function resolveEventCorrelativo(db, body) {
  const corrRaw = readScalarString(body?.corr ?? body?.idEvento ?? body?.id, 'corr');
  if (corrRaw !== '') {
    const corrNum = extractCorrelativo(corrRaw);
    if (corrNum <= 0) {
      throw new HttpError(400, 'Correlativo o ID de evento inválido', 'INVALID_EVENT_ID', {
        field: 'corr',
      });
    }
    return corrNum;
  }

  const rawRegistroId = body?.registroId ?? body?.registro_id;
  if (rawRegistroId !== undefined && rawRegistroId !== null && String(rawRegistroId).trim() !== '') {
    const registroId = parseRequiredPositiveId(
      rawRegistroId,
      'El ID del registro es inválido',
      'INVALID_ID'
    );
    const row = await db
      .prepare('SELECT id, id_evento FROM registros WHERE id = ? LIMIT 1')
      .bind(registroId)
      .first();
    if (!row) {
      throw new HttpError(404, 'Evento no encontrado', 'NOT_FOUND');
    }
    const corrNum = extractCorrelativo(row.id_evento);
    if (corrNum <= 0) {
      throw new HttpError(400, 'ID de evento inválido en el registro', 'INVALID_EVENT_ID');
    }
    return corrNum;
  }

  throw new HttpError(
    400,
    'Debe indicar el correlativo o ID del registro a remitir',
    'MISSING_REQUIRED_FIELDS',
    { missing: ['corr'] }
  );
}

async function fetchDerivacionById(db, derivacionId) {
  const row = await db
    .prepare(`${BASE_DERIVACION_SELECT} WHERE d.id = ? LIMIT 1`)
    .bind(derivacionId)
    .first();
  if (!row) {
    throw new HttpError(500, 'No se pudo recuperar la derivación creada', 'INSERT_LOOKUP_FAILED');
  }
  return mapDerivacionRow(row);
}

function buildSearchWhereClause(q, params) {
  const escaped = q.replace(/[!%_]/g, (ch) => `!${ch}`);
  const likeValue = `%${escaped}%`;
  const searchCols = [
    "COALESCE(d.correlativo, '') LIKE ? ESCAPE '!'",
    "COALESCE(r.id_evento, '') LIKE ? ESCAPE '!'",
    "COALESCE(tf.descripcion, '') LIKE ? ESCAPE '!'",
    "COALESCE(e.descripcion, '') LIKE ? ESCAPE '!'",
    "COALESCE(r.caja_nap, '') LIKE ? ESCAPE '!'",
    "COALESCE(r.ticket, '') LIKE ? ESCAPE '!'",
    "COALESCE(d.area_derivada, '') LIKE ? ESCAPE '!'",
    "COALESCE(d.remitido_por, '') LIKE ? ESCAPE '!'",
    "COALESCE(d.observacion_derivacion, '') LIKE ? ESCAPE '!'",
    "COALESCE(d.observacion_area, '') LIKE ? ESCAPE '!'",
    "COALESCE(d.recibido_por_nombre, '') LIKE ? ESCAPE '!'",
    "COALESCE(u.nombre, '') LIKE ? ESCAPE '!'",
  ];
  for (let i = 0; i < searchCols.length; i++) {
    params.push(likeValue);
  }
  return `(${searchCols.join(' OR ')})`;
}

async function computeDerivacionStats(db, whereSql = '', params = []) {
  const sql = `SELECT d.estado, COALESCE(d.oculto, 0) AS is_oculto, COUNT(*) AS cnt FROM derivaciones d LEFT JOIN usuarios u ON u.id = d.tecnico_usuario_id ${whereSql} GROUP BY d.estado, COALESCE(d.oculto, 0)`;
  const { results } = await db.prepare(sql).bind(...params).all();
  let total = 0;
  let pendiente = 0;
  let enProceso = 0;
  let resuelto = 0;
  let ocultos = 0;

  for (const row of results || []) {
    const cnt = Number(row?.cnt ?? 0);
    const estado = String(row?.estado ?? '').trim().toUpperCase();
    const isOculto = Number(row?.is_oculto ?? 0) === 1;
    total += cnt;
    if (isOculto) ocultos += cnt;
    if (estado === 'PENDIENTE') pendiente += cnt;
    else if (estado === 'EN_PROCESO') enProceso += cnt;
    else if (estado === 'RESUELTO') resuelto += cnt;
  }

  return { total, pendiente, enProceso, resuelto, ocultos };
}

function parseOptionalEstadoFilter(rawEstado) {
  const estado = readScalarString(rawEstado, 'estado').toUpperCase();
  if (estado === '' || estado === 'ALL' || estado === 'TODOS') {
    return '';
  }
  if (!VALID_DERIVACION_ESTADOS.has(estado)) {
    throw new HttpError(400, `Estado de derivación inválido: ${estado}`, 'INVALID_FILTER', {
      field: 'estado',
    });
  }
  return estado;
}

function parseOptionalListLimit(rawLimit) {
  const limitStr = readScalarString(rawLimit, 'limit');
  if (limitStr === '') return DEFAULT_LIST_LIMIT;
  if (!/^\d+$/.test(limitStr) || Number.parseInt(limitStr, 10) <= 0) {
    throw new HttpError(400, 'El parámetro limit es inválido', 'INVALID_FILTER');
  }
  return Math.min(MAX_LIST_LIMIT, Number.parseInt(limitStr, 10));
}

/**
 * Atomically finalizes an active event in `registros` and creates its `derivaciones` record.
 */
export async function createDerivacion(db, body, session, nowDate = new Date()) {
  const tecnicoUsuarioId = parseRequiredPositiveId(
    body?.tecnicoUsuarioId ?? body?.tecnico_usuario_id,
    'El técnico asignado es inválido',
    'INVALID_TECNICO_ID'
  );

  const tecnicoRow = await db
    .prepare('SELECT id, nombre, rol, area, activo FROM usuarios WHERE id = ? LIMIT 1')
    .bind(tecnicoUsuarioId)
    .first();

  if (!tecnicoRow) {
    throw new HttpError(404, 'Técnico no encontrado', 'NOT_FOUND', { field: 'tecnicoUsuarioId' });
  }
  if (
    String(tecnicoRow.rol ?? '').trim().toLowerCase() !== 'tecnico' ||
    Number(tecnicoRow.activo) !== 1
  ) {
    throw new HttpError(400, 'El usuario seleccionado no es un técnico activo', 'INVALID_TECNICO', {
      field: 'tecnicoUsuarioId',
    });
  }

  const remitidoBody = readScalarString(body?.remitidoPor ?? body?.remitido_por, 'remitidoPor');
  const remitidoSession = readScalarString(session?.nombre, 'remitidoPor');
  const remitidoPor = remitidoBody !== '' ? remitidoBody : remitidoSession;
  if (remitidoPor === '') {
    throw new HttpError(400, 'El campo remitidoPor es obligatorio', 'MISSING_REQUIRED_FIELDS', {
      field: 'remitidoPor',
    });
  }

  const observacionDerivacion = validateOptionalText(
    body?.observacionDerivacion ?? body?.observacion_derivacion,
    'observacionDerivacion'
  );
  const acciones = validateOptionalText(body?.acciones, 'acciones');

  const corrNum = await resolveEventCorrelativo(db, body);
  const paddedCorr = padCorrelativo(corrNum);

  return withCorrelativoLock(db, paddedCorr, async () => {
    const existingRows = await findRegistrosByCorrelativo(db, paddedCorr, nowDate);
    if (existingRows.length === 0) {
      throw new HttpError(404, 'Evento no encontrado', 'NOT_FOUND');
    }

    const latestExistingRow = existingRows[existingRows.length - 1];
    const isFinalized =
      String(latestExistingRow?.estado ?? '').trim().toUpperCase() === 'FINALIZACION';
    if (isFinalized) {
      throw new HttpError(409, 'Este evento ya se encuentra finalizado', 'EVENT_ALREADY_FINALIZED', {
        corr: paddedCorr,
      });
    }

    const regIds = existingRows
      .map((row) => Number(row?.dbId ?? 0))
      .filter((id) => Number.isInteger(id) && id > 0);
    const idPlaceholders = regIds.map(() => '?').join(', ');
    const existingDerivSql =
      regIds.length > 0
        ? `SELECT id FROM derivaciones WHERE correlativo = ? OR registro_id IN (${idPlaceholders}) LIMIT 1`
        : 'SELECT id FROM derivaciones WHERE correlativo = ? LIMIT 1';
    const existingDeriv = await db
      .prepare(existingDerivSql)
      .bind(paddedCorr, ...regIds)
      .first();

    if (existingDeriv) {
      throw new HttpError(
        409,
        'Este evento ya fue remitido anteriormente',
        'EVENT_ALREADY_FINALIZED',
        { corr: paddedCorr }
      );
    }

    const inicioRow =
      existingRows.find((row) => String(row?.estado ?? '').trim().toUpperCase() === 'INICIO') ||
      existingRows[0];
    const latestRow = existingRows[existingRows.length - 1];

    const areaDerivada =
      tecnicoRow.area !== null &&
      tecnicoRow.area !== undefined &&
      String(tecnicoRow.area).trim() !== ''
        ? String(tecnicoRow.area).trim()
        : String(tecnicoRow.nombre ?? '').trim();

    const matchedAnalistaId = await resolveAnalistaId(db, null, remitidoPor);
    const fallbackAnalistaId = latestRow.analistaId ?? inicioRow.analistaId ?? null;
    const fallbackAnalistaNombre = latestRow.analista || inicioRow.analista || 'S/A';

    const nowSql = nowCaracasSql(nowDate);
    const [fechaAccion, horaAccion] = nowSql.split(' ');
    const tiempoAfectacion = computeCaracasElapsedText(inicioRow.fecha, inicioRow.hora, nowDate);
    const observacionActualizacion =
      `Remitido a ${areaDerivada}` + (observacionDerivacion !== '' ? `: ${observacionDerivacion}` : '');

    const createdReg = await createRegistro(
      db,
      {
        id: formatEventId('FINALIZACION', corrNum),
        estado: 'FINALIZACION',
        analistaId: matchedAnalistaId !== null ? matchedAnalistaId : fallbackAnalistaId,
        analista: matchedAnalistaId !== null ? remitidoPor : fallbackAnalistaNombre,
        fecha: inicioRow.fecha,
        hora: inicioRow.hora,
        fechaAccion,
        horaAccion,
        fechaActualizacion: nowSql,
        tipoFallaId: latestRow.tipoFallaId ?? inicioRow.tipoFallaId,
        tipoFalla: latestRow.tipoFalla || inicioRow.tipoFalla,
        equipoId: latestRow.equipoId ?? inicioRow.equipoId,
        olt: latestRow.olt || inicioRow.olt,
        tarjeta: latestRow.tarjeta || inicioRow.tarjeta,
        pon: latestRow.pon || inicioRow.pon,
        cajaNap: latestRow.cajaNap || inicioRow.cajaNap,
        coordenadasNap: latestRow.coordenadasNap || inicioRow.coordenadasNap,
        usuarios:
          latestRow.usuarios !== '' && latestRow.usuarios !== null && latestRow.usuarios !== undefined
            ? latestRow.usuarios
            : inicioRow.usuarios,
        ticket: latestRow.ticket || inicioRow.ticket,
        tiempoAfectacion,
        observacion: inicioRow.observacion,
        observacionActualizacion,
        acciones: acciones !== '' ? acciones : latestRow.acciones || '',
      },
      nowDate
    );

    const finalizedDbId = Number(createdReg.data.dbId);
    let insertRes;
    try {
      insertRes = await withEnsuredSchema(db, ensureDerivacionesTimestamps, () =>
        db
          .prepare(
            'INSERT INTO derivaciones ' +
              '(registro_id, correlativo, tecnico_usuario_id, observacion_derivacion, fecha_derivacion, area_derivada, remitido_por, estado) ' +
              'SELECT ?, ?, ?, ?, ?, ?, ?, ? ' +
              'WHERE NOT EXISTS (SELECT 1 FROM derivaciones WHERE correlativo = ?)'
          )
          .bind(
            finalizedDbId,
            paddedCorr,
            tecnicoUsuarioId,
            observacionDerivacion !== '' ? observacionDerivacion : null,
            nowSql,
            areaDerivada,
            remitidoPor,
            'PENDIENTE',
            paddedCorr
          )
          .run()
      );
    } catch (err) {
      await db.prepare('DELETE FROM registros WHERE id = ?').bind(finalizedDbId).run().catch(() => {});
      if (/UNIQUE/i.test(String(err?.message || ''))) {
        throw new HttpError(
          409,
          'Este evento ya fue remitido anteriormente',
          'EVENT_ALREADY_FINALIZED',
          { corr: paddedCorr }
        );
      }
      throw err;
    }

    if (Number(insertRes?.meta?.changes ?? 0) === 0) {
      await db.prepare('DELETE FROM registros WHERE id = ?').bind(finalizedDbId).run().catch(() => {});
      throw new HttpError(
        409,
        'Este evento ya fue remitido anteriormente',
        'EVENT_ALREADY_FINALIZED',
        { corr: paddedCorr }
      );
    }

    const derivacionId = Number(insertRes?.meta?.last_row_id ?? 0);
    const derivacion = await fetchDerivacionById(db, derivacionId);

    return {
      derivacion,
      registroFinalizado: createdReg.data,
    };
  });
}

/**
 * Lists remitted reports for NOC operators with stats and optional filters.
 */
export async function listDerivaciones(db, filters = {}) {
  const month = readScalarString(filters?.month, 'month');
  if (month !== '' && !/^\d{4}-\d{2}$/.test(month)) {
    throw new HttpError(400, 'El parámetro month debe tener formato YYYY-MM', 'INVALID_FILTER', {
      field: 'month',
    });
  }

  const includeHidden = Boolean(filters?.includeHidden);
  const statsWhereClauses = [];
  const statsParams = [];
  if (!includeHidden) {
    statsWhereClauses.push('COALESCE(d.oculto, 0) = 0');
  }
  if (month !== '') {
    statsWhereClauses.push('substr(d.fecha_derivacion, 1, 7) = ?');
    statsParams.push(month);
  }
  const statsWhereSql =
    statsWhereClauses.length > 0 ? `WHERE ${statsWhereClauses.join(' AND ')}` : '';

  const whereClauses = [];
  const params = [];

  if (!includeHidden) {
    whereClauses.push('COALESCE(d.oculto, 0) = 0');
  }

  if (month !== '') {
    whereClauses.push('substr(d.fecha_derivacion, 1, 7) = ?');
    params.push(month);
  }

  const estado = parseOptionalEstadoFilter(filters?.estado);
  if (estado !== '') {
    whereClauses.push('d.estado = ?');
    params.push(estado);
  }

  const rawTecnicoId = filters?.tecnicoUsuarioId ?? filters?.tecnico_usuario_id;
  if (rawTecnicoId !== undefined && rawTecnicoId !== null && String(rawTecnicoId).trim() !== '') {
    const tecnicoId = parseRequiredPositiveId(
      rawTecnicoId,
      'El parámetro tecnico_usuario_id es inválido',
      'INVALID_FILTER'
    );
    whereClauses.push('d.tecnico_usuario_id = ?');
    params.push(tecnicoId);
  }

  const q = readScalarString(filters?.q, 'q');
  if (q !== '') {
    whereClauses.push(buildSearchWhereClause(q, params));
  }

  const limit = parseOptionalListLimit(filters?.limit);

  let sql = BASE_DERIVACION_SELECT;
  if (whereClauses.length > 0) {
    sql += ` WHERE ${whereClauses.join(' AND ')}`;
  }
  sql += ' ORDER BY d.id DESC LIMIT ?';
  params.push(limit);

  const { stats, results } = await withEnsuredSchema(db, ensureDerivacionesTimestamps, async () => {
    const statsRes = await computeDerivacionStats(db, statsWhereSql, statsParams);
    const listRes = await db.prepare(sql).bind(...params).all();
    return { stats: statsRes, results: listRes.results };
  });
  return {
    data: (results || []).map(mapDerivacionRow),
    stats,
  };
}

/**
 * Lists derivations visible to the authenticated technician user or their department (`area`).
 */
export async function listDerivacionesForTecnico(db, tecnicoUserId, filters = {}) {
  const actor = await resolveTecnicoUser(db, tecnicoUserId);

  const scopeClause =
    actor.areaKey !== ''
      ? `(d.tecnico_usuario_id = ? OR ${EFFECTIVE_AREA_EXPR} = ?)`
      : 'd.tecnico_usuario_id = ?';
  const scopeParams = actor.areaKey !== '' ? [actor.id, actor.areaKey] : [actor.id];

  const whereClauses = [scopeClause, 'COALESCE(d.oculto, 0) = 0'];
  const params = [...scopeParams];

  const estado = parseOptionalEstadoFilter(filters?.estado);
  if (estado !== '') {
    whereClauses.push('d.estado = ?');
    params.push(estado);
  }

  const q = readScalarString(filters?.q, 'q');
  if (q !== '') {
    whereClauses.push(buildSearchWhereClause(q, params));
  }

  const sql = `${BASE_DERIVACION_SELECT} WHERE ${whereClauses.join(' AND ')} ORDER BY d.id DESC`;
  const { stats, results } = await withEnsuredSchema(db, ensureDerivacionesTimestamps, async () => {
    const statsRes = await computeDerivacionStats(
      db,
      `WHERE ${scopeClause} AND COALESCE(d.oculto, 0) = 0`,
      scopeParams
    );
    const listRes = await db.prepare(sql).bind(...params).all();
    return { stats: statsRes, results: listRes.results };
  });

  return {
    data: (results || []).map(mapDerivacionRow),
    stats,
  };
}

/**
 * Stamps `visto_at` (first-seen timestamp) on one or more derivations visible to the technician/department.
 */
export async function markDerivacionesVistoByTecnico(
  db,
  tecnicoUserId,
  body = {},
  nowDate = new Date()
) {
  const actor = await resolveTecnicoUser(db, tecnicoUserId);

  const rawList = Array.isArray(body?.ids)
    ? body.ids
    : body?.id !== undefined && body?.id !== null
      ? [body.id]
      : [];

  const cleanIds = [];
  const seen = new Set();
  for (const rawId of rawList) {
    const id = parseRequiredPositiveId(rawId, 'El ID de la derivación es inválido', 'INVALID_ID');
    if (!seen.has(id)) {
      seen.add(id);
      cleanIds.push(id);
    }
    if (cleanIds.length >= 200) break;
  }

  if (cleanIds.length === 0) {
    return { updatedCount: 0, vistoAt: null };
  }

  const scopeClause =
    actor.areaKey !== ''
      ? `(d.tecnico_usuario_id = ? OR ${EFFECTIVE_AREA_EXPR} = ?)`
      : 'd.tecnico_usuario_id = ?';
  const scopeParams = actor.areaKey !== '' ? [actor.id, actor.areaKey] : [actor.id];
  const placeholders = cleanIds.map(() => '?').join(', ');

  const eligibleRes = await withEnsuredSchema(db, ensureDerivacionesTimestamps, () =>
    db
      .prepare(
        'SELECT d.id FROM derivaciones d ' +
          'LEFT JOIN usuarios u ON u.id = d.tecnico_usuario_id ' +
          `WHERE ${scopeClause} AND COALESCE(d.oculto, 0) = 0 AND d.visto_at IS NULL AND d.id IN (${placeholders})`
      )
      .bind(...scopeParams, ...cleanIds)
      .all()
  );
  const eligibleIds = (Array.isArray(eligibleRes?.results) ? eligibleRes.results : [])
    .map((r) => Number(r?.id ?? 0))
    .filter((id) => id > 0);

  if (eligibleIds.length === 0) {
    return { updatedCount: 0, vistoAt: null };
  }

  const nowSql = nowCaracasSql(nowDate);
  const updPlaceholders = eligibleIds.map(() => '?').join(', ');
  const res = await db
    .prepare(
      `UPDATE derivaciones SET visto_at = ? WHERE visto_at IS NULL AND id IN (${updPlaceholders})`
    )
    .bind(nowSql, ...eligibleIds)
    .run();

  return {
    updatedCount: Number(res?.meta?.changes ?? 0),
    vistoAt: nowSql,
  };
}

/**
 * Updates a derivation by an authorized technician (owner or same department) and returns `{ derivacion, notificationEvent }`.
 */
export async function updateDerivacionByTecnicoWithEvent(
  db,
  derivacionId,
  tecnicoUserId,
  body = {},
  nowDate = new Date()
) {
  const id = parseRequiredPositiveId(
    derivacionId,
    'El ID de la derivación es inválido',
    'INVALID_ID'
  );
  const actor = await resolveTecnicoUser(db, tecnicoUserId);

  const isRecibidoFlag = body?.recibido === true || body?.recibido === 1 || body?.recibido === '1';
  const isFinalizadoFlag =
    body?.finalizado === true || body?.finalizado === 1 || body?.finalizado === '1';
  const rawInputEstado = readScalarString(body?.estado, 'estado').toUpperCase();
  const normalizedEstado =
    rawInputEstado === 'RECIBIDO'
      ? 'EN_PROCESO'
      : rawInputEstado === 'FINALIZADO'
        ? 'RESUELTO'
        : rawInputEstado;
  const hasObservacionField =
    body?.observacionArea !== undefined || body?.observacion_area !== undefined;

  if (normalizedEstado !== '' && !VALID_DERIVACION_ESTADOS.has(normalizedEstado)) {
    throw new HttpError(400, `Estado de derivación inválido: ${rawInputEstado}`, 'INVALID_ESTADO', {
      field: 'estado',
    });
  }
  if (normalizedEstado === '' && !isRecibidoFlag && !isFinalizadoFlag && !hasObservacionField) {
    throw new HttpError(400, 'El estado es obligatorio', 'MISSING_REQUIRED_FIELDS', {
      field: 'estado',
    });
  }

  const existing = await withEnsuredSchema(db, ensureDerivacionesTimestamps, () =>
    db
      .prepare(
        'SELECT d.id, d.tecnico_usuario_id, d.area_derivada, d.estado, d.observacion_area, ' +
          'd.recibido_at, d.recibido_por_usuario_id, d.recibido_por_nombre, ' +
          'd.comentario_at, d.comentario_por_usuario_id, d.comentario_por_nombre, ' +
          'd.oculto, u.area AS tecnico_area ' +
          'FROM derivaciones d ' +
          'LEFT JOIN usuarios u ON u.id = d.tecnico_usuario_id ' +
          'WHERE d.id = ? LIMIT 1'
      )
      .bind(id)
      .first()
  );
  if (!existing || Number(existing.oculto ?? 0) === 1) {
    throw new HttpError(404, 'Derivación no encontrada', 'NOT_FOUND');
  }

  const derivAreaKey = normalizeAreaKey(existing.area_derivada || existing.tecnico_area);
  const isOwner = Number(existing.tecnico_usuario_id) === actor.id;
  const isSameDepartment =
    actor.areaKey !== '' && derivAreaKey !== '' && actor.areaKey === derivAreaKey;
  if (!isOwner && !isSameDepartment) {
    throw new HttpError(
      403,
      'No tienes permisos para actualizar esta derivación',
      'FORBIDDEN_ROLE'
    );
  }

  const prevEstado = String(existing.estado || 'PENDIENTE').trim().toUpperCase() || 'PENDIENTE';
  const prevObsArea = String(existing.observacion_area ?? '').trim();

  let nextObservacionArea = existing.observacion_area ?? null;
  let commentChanged = false;
  let nextCommentAddedOrEdited = false;
  if (hasObservacionField) {
    const obsText = validateOptionalText(
      body?.observacionArea ?? body?.observacion_area,
      'observacionArea'
    );
    nextObservacionArea = obsText !== '' ? obsText : null;
    commentChanged = obsText !== prevObsArea;
    nextCommentAddedOrEdited = obsText !== '' && commentChanged;
  }

  const nextEstado =
    normalizedEstado !== ''
      ? normalizedEstado
      : isFinalizadoFlag
        ? 'RESUELTO'
        : isRecibidoFlag
          ? 'EN_PROCESO'
          : prevEstado;
  const shouldStampRecibido =
    isRecibidoFlag || nextEstado === 'EN_PROCESO' || nextEstado === 'RESUELTO';

  const nowSql = nowCaracasSql(nowDate);

  let nextComentarioAt = existing.comentario_at ?? null;
  let nextComentarioPorId =
    existing.comentario_por_usuario_id !== null && existing.comentario_por_usuario_id !== undefined
      ? Number(existing.comentario_por_usuario_id)
      : null;
  let nextComentarioPorNombre = existing.comentario_por_nombre ?? null;

  if (hasObservacionField) {
    if (nextObservacionArea === null) {
      nextComentarioAt = null;
      nextComentarioPorId = null;
      nextComentarioPorNombre = null;
    } else if (commentChanged) {
      nextComentarioAt = nowSql;
      nextComentarioPorId = actor.id;
      nextComentarioPorNombre = actor.nombre;
    }
  }

  if (shouldStampRecibido) {
    await db
      .prepare(
        'UPDATE derivaciones ' +
          'SET estado = ?, observacion_area = ?, registro_area_derivada = ?, ' +
          'visto_at = COALESCE(visto_at, ?), ' +
          'recibido_at = COALESCE(recibido_at, ?), ' +
          'recibido_por_usuario_id = COALESCE(recibido_por_usuario_id, ?), ' +
          'recibido_por_nombre = COALESCE(recibido_por_nombre, ?), ' +
          'comentario_at = ?, comentario_por_usuario_id = ?, comentario_por_nombre = ? ' +
          'WHERE id = ?'
      )
      .bind(
        nextEstado,
        nextObservacionArea,
        nowSql,
        nowSql,
        nowSql,
        actor.id,
        actor.nombre,
        nextComentarioAt,
        nextComentarioPorId,
        nextComentarioPorNombre,
        id
      )
      .run();
  } else {
    await db
      .prepare(
        'UPDATE derivaciones ' +
          'SET estado = ?, observacion_area = ?, registro_area_derivada = ?, ' +
          'visto_at = COALESCE(visto_at, ?), ' +
          'comentario_at = ?, comentario_por_usuario_id = ?, comentario_por_nombre = ? ' +
          'WHERE id = ?'
      )
      .bind(
        nextEstado,
        nextObservacionArea,
        nowSql,
        nowSql,
        nextComentarioAt,
        nextComentarioPorId,
        nextComentarioPorNombre,
        id
      )
      .run();
  }

  const updated = await fetchDerivacionById(db, id);

  const markedFinalizado = prevEstado !== 'RESUELTO' && nextEstado === 'RESUELTO';
  const markedRecibido =
    !markedFinalizado &&
    shouldStampRecibido &&
    (!existing.recibido_at || prevEstado === 'PENDIENTE');

  let notificationEvent = null;
  if (markedFinalizado) {
    notificationEvent = {
      tipo: 'operaciones_finalizada',
      actorUsuarioId: actor.id,
      actorNombre: actor.nombre,
      comentario: nextObservacionArea || '',
    };
  } else if (markedRecibido) {
    notificationEvent = {
      tipo: 'operaciones_recibida',
      actorUsuarioId: actor.id,
      actorNombre: actor.nombre,
      comentario: nextObservacionArea || '',
    };
  } else if (nextCommentAddedOrEdited) {
    notificationEvent = {
      tipo: 'operaciones_comentario',
      actorUsuarioId: actor.id,
      actorNombre: actor.nombre,
      comentario: nextObservacionArea || '',
    };
  }

  return {
    derivacion: updated,
    notificationEvent,
  };
}

/**
 * Allows an authenticated technician (or department member) to update status/observacionArea on a derivation.
 */
export async function updateDerivacionByTecnico(
  db,
  derivacionId,
  tecnicoUserId,
  body = {},
  nowDate = new Date()
) {
  const result = await updateDerivacionByTecnicoWithEvent(
    db,
    derivacionId,
    tecnicoUserId,
    body,
    nowDate
  );
  return result.derivacion;
}

function coerceOcultoFlag(raw) {
  if (raw === true || raw === 1 || raw === '1') return 1;
  if (raw === false || raw === 0 || raw === '0') return 0;
  if (typeof raw === 'string') {
    const clean = raw.trim().toLowerCase();
    if (clean === 'true' || clean === '1') return 1;
    if (clean === 'false' || clean === '0') return 0;
  }
  throw new HttpError(400, 'El campo oculto debe ser booleano', 'INVALID_FIELD_TYPE', {
    field: 'oculto',
  });
}

function validateBoundedScalarText(rawValue, fieldName, maxLen) {
  const trimmed = readScalarString(rawValue, fieldName);
  if (trimmed !== '' && utf8Length(trimmed) > maxLen) {
    throw new HttpError(
      400,
      `El campo ${fieldName} excede el máximo de ${maxLen} caracteres`,
      'VALUE_TOO_LONG',
      { field: fieldName, maxLength: maxLen }
    );
  }
  return trimmed;
}

/**
 * Allows superadmin to edit any derivation field, toggle visibility (`oculto`), or adjust estado.
 */
export async function updateDerivacionBySuperadmin(
  db,
  derivacionId,
  body = {},
  nowDate = new Date()
) {
  const id = parseRequiredPositiveId(
    derivacionId,
    'El ID de la derivación es inválido',
    'INVALID_ID'
  );

  const existing = await withEnsuredSchema(db, ensureDerivacionesTimestamps, () =>
    db.prepare('SELECT * FROM derivaciones WHERE id = ? LIMIT 1').bind(id).first()
  );
  if (!existing) {
    throw new HttpError(404, 'Derivación no encontrada', 'NOT_FOUND');
  }

  const hasTecnico =
    body?.tecnicoUsuarioId !== undefined || body?.tecnico_usuario_id !== undefined;
  const hasArea = body?.areaDerivada !== undefined || body?.area_derivada !== undefined;
  const hasRemitidoPor = body?.remitidoPor !== undefined || body?.remitido_por !== undefined;
  const hasEstado = body?.estado !== undefined;
  const hasObsDeriv =
    body?.observacionDerivacion !== undefined || body?.observacion_derivacion !== undefined;
  const hasObsArea =
    body?.observacionArea !== undefined || body?.observacion_area !== undefined;
  const hasOculto = body?.oculto !== undefined;

  if (
    !hasTecnico &&
    !hasArea &&
    !hasRemitidoPor &&
    !hasEstado &&
    !hasObsDeriv &&
    !hasObsArea &&
    !hasOculto
  ) {
    throw new HttpError(
      400,
      'No se enviaron campos válidos para actualizar',
      'MISSING_REQUIRED_FIELDS'
    );
  }

  let nextTecnicoId =
    existing.tecnico_usuario_id !== null && existing.tecnico_usuario_id !== undefined
      ? Number(existing.tecnico_usuario_id)
      : null;
  let nextAreaDerivada = existing.area_derivada ?? null;

  if (hasTecnico) {
    const rawTec = body?.tecnicoUsuarioId ?? body?.tecnico_usuario_id;
    const parsedTecId = parseRequiredPositiveId(
      rawTec,
      'El técnico asignado es inválido',
      'INVALID_TECNICO_ID'
    );
    const tecRow = await db
      .prepare('SELECT id, rol, area FROM usuarios WHERE id = ? LIMIT 1')
      .bind(parsedTecId)
      .first();
    if (!tecRow || String(tecRow.rol ?? '').trim().toLowerCase() !== 'tecnico') {
      throw new HttpError(400, 'El usuario seleccionado no es un técnico válido', 'INVALID_TECNICO', {
        field: 'tecnicoUsuarioId',
      });
    }
    nextTecnicoId = Number(tecRow.id);
    if (!hasArea && tecRow.area && String(tecRow.area).trim() !== '') {
      nextAreaDerivada = String(tecRow.area).trim();
    }
  }

  if (hasArea) {
    const areaText = validateBoundedScalarText(
      body?.areaDerivada ?? body?.area_derivada,
      'areaDerivada',
      MAX_AREA_LENGTH
    );
    nextAreaDerivada = areaText !== '' ? areaText : null;
  }

  let nextRemitidoPor = existing.remitido_por ?? null;
  if (hasRemitidoPor) {
    const remText = validateBoundedScalarText(
      body?.remitidoPor ?? body?.remitido_por,
      'remitidoPor',
      MAX_REMITIDO_POR_LENGTH
    );
    nextRemitidoPor = remText !== '' ? remText : null;
  }

  let nextEstado = String(existing.estado ?? 'PENDIENTE').trim().toUpperCase() || 'PENDIENTE';
  let nextRecibidoAt = existing.recibido_at ?? null;
  let nextRegistroArea = existing.registro_area_derivada ?? null;
  let nextRecibidoPorId =
    existing.recibido_por_usuario_id !== null && existing.recibido_por_usuario_id !== undefined
      ? Number(existing.recibido_por_usuario_id)
      : null;
  let nextRecibidoPorNombre = existing.recibido_por_nombre ?? null;
  const nowSql = nowCaracasSql(nowDate);

  if (hasEstado) {
    const rawEstado = readScalarString(body?.estado, 'estado').toUpperCase();
    const normalized =
      rawEstado === 'RECIBIDO'
        ? 'EN_PROCESO'
        : rawEstado === 'FINALIZADO'
          ? 'RESUELTO'
          : rawEstado;
    if (!VALID_DERIVACION_ESTADOS.has(normalized)) {
      throw new HttpError(400, `Estado de derivación inválido: ${rawEstado}`, 'INVALID_ESTADO', {
        field: 'estado',
      });
    }
    nextEstado = normalized;
    if (nextEstado === 'PENDIENTE') {
      nextRecibidoAt = null;
      nextRegistroArea = null;
      nextRecibidoPorId = null;
      nextRecibidoPorNombre = null;
    } else if (nextEstado === 'EN_PROCESO') {
      nextRecibidoAt = existing.recibido_at || nowSql;
      nextRegistroArea = null;
    } else if (nextEstado === 'RESUELTO') {
      nextRecibidoAt = existing.recibido_at || nowSql;
      nextRegistroArea = existing.registro_area_derivada || nowSql;
    }
  }

  let nextObsDeriv = existing.observacion_derivacion ?? null;
  if (hasObsDeriv) {
    const txt = validateOptionalText(
      body?.observacionDerivacion ?? body?.observacion_derivacion,
      'observacionDerivacion'
    );
    nextObsDeriv = txt !== '' ? txt : null;
  }

  let nextObsArea = existing.observacion_area ?? null;
  let nextComentarioAt = existing.comentario_at ?? null;
  let nextComentarioPorId =
    existing.comentario_por_usuario_id !== null && existing.comentario_por_usuario_id !== undefined
      ? Number(existing.comentario_por_usuario_id)
      : null;
  let nextComentarioPorNombre = existing.comentario_por_nombre ?? null;

  if (hasObsArea) {
    const txt = validateOptionalText(
      body?.observacionArea ?? body?.observacion_area,
      'observacionArea'
    );
    nextObsArea = txt !== '' ? txt : null;
    if (nextObsArea === null) {
      nextComentarioAt = null;
      nextComentarioPorId = null;
      nextComentarioPorNombre = null;
    } else if (txt !== String(existing.observacion_area ?? '').trim()) {
      nextComentarioAt = nowSql;
    }
  }

  const nextOculto = hasOculto ? coerceOcultoFlag(body.oculto) : Number(existing.oculto ?? 0);

  await db
    .prepare(
      'UPDATE derivaciones ' +
        'SET tecnico_usuario_id = ?, area_derivada = ?, remitido_por = ?, estado = ?, ' +
        'observacion_derivacion = ?, observacion_area = ?, recibido_at = ?, ' +
        'recibido_por_usuario_id = ?, recibido_por_nombre = ?, ' +
        'comentario_at = ?, comentario_por_usuario_id = ?, comentario_por_nombre = ?, ' +
        'registro_area_derivada = ?, oculto = ? ' +
        'WHERE id = ?'
    )
    .bind(
      nextTecnicoId,
      nextAreaDerivada,
      nextRemitidoPor,
      nextEstado,
      nextObsDeriv,
      nextObsArea,
      nextRecibidoAt,
      nextRecibidoPorId,
      nextRecibidoPorNombre,
      nextComentarioAt,
      nextComentarioPorId,
      nextComentarioPorNombre,
      nextRegistroArea,
      nextOculto,
      id
    )
    .run();

  return fetchDerivacionById(db, id);
}

/**
 * Permanently deletes a derivation record by ID (superadmin only), keeping historical `registros`.
 */
export async function deleteDerivacionBySuperadmin(db, derivacionId) {
  const id = parseRequiredPositiveId(
    derivacionId,
    'El ID de la derivación es inválido',
    'INVALID_ID'
  );

  const existing = await withEnsuredSchema(db, ensureDerivacionesTimestamps, () =>
    db.prepare('SELECT id FROM derivaciones WHERE id = ? LIMIT 1').bind(id).first()
  );
  if (!existing) {
    throw new HttpError(404, 'Derivación no encontrada', 'NOT_FOUND');
  }

  await db.prepare('DELETE FROM derivaciones WHERE id = ?').bind(id).run();
  return { id, deleted: true };
}
