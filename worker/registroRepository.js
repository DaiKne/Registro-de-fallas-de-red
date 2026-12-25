import { HttpError } from './errors.js';
import {
  extractCorrelativo,
  formatEventId,
  mapRowToFrontend,
  nowCaracasSql,
  padCorrelativo,
} from './mappers.js';
import {
  readScalarString,
  resolveAnalistaId,
  resolveOrCreateEquipoId,
  resolveTipoFallaId,
  utf8Length,
} from './catalogRepository.js';

const VALID_ESTADOS = new Set(['INICIO', 'ACTUALIZACION', 'FINALIZACION']);

const BASE_SELECT_SQL =
  'SELECT r.*, a.nombre AS analista_nombre, tf.descripcion AS tipo_falla_desc, e.descripcion AS equipo_desc ' +
  'FROM registros r ' +
  'LEFT JOIN analistas a ON a.id = r.analista_id ' +
  'LEFT JOIN tipos_de_fallas tf ON tf.id = r.tipo_falla_id ' +
  'LEFT JOIN equipo_hub_olt e ON e.id = r.equipo_id';

function isValidCalendarDate(year, month, day) {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function validateIsoDate(value, errorMessage) {
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m || !isValidCalendarDate(Number(m[1]), Number(m[2]), Number(m[3]))) {
    throw new HttpError(400, errorMessage, 'INVALID_DATE');
  }
  return value;
}

function validateSqlTime(value, errorMessage) {
  const m = value.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) {
    throw new HttpError(400, errorMessage, 'INVALID_TIME');
  }
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  const second = m[3] !== undefined ? Number(m[3]) : 0;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    throw new HttpError(400, errorMessage, 'INVALID_TIME');
  }
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`;
}

function validateSqlDateTime(value, errorMessage) {
  const trimmed = value.trim();
  const m = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m || !isValidCalendarDate(Number(m[1]), Number(m[2]), Number(m[3]))) {
    throw new HttpError(400, errorMessage, 'INVALID_DATE');
  }
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = m[6] !== undefined ? Number(m[6]) : 0;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    throw new HttpError(400, errorMessage, 'INVALID_TIME');
  }
  return `${m[1]}-${m[2]}-${m[3]} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`;
}

function hasPositiveNumericValue(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return /^\d+$/.test(trimmed) && Number.parseInt(trimmed, 10) > 0;
  }
  return false;
}

function parseOptionalNonNegativeInt(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean' || typeof value === 'object') {
    throw new HttpError(
      400,
      'El campo usuarios debe ser un número entero mayor o igual a 0',
      'INVALID_USUARIOS'
    );
  }
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 0) {
      throw new HttpError(
        400,
        'El campo usuarios debe ser un número entero mayor o igual a 0',
        'INVALID_USUARIOS'
      );
    }
    return value;
  }
  const trimmed = String(value).trim();
  if (trimmed === '') return null;
  if (!/^\d+$/.test(trimmed)) {
    throw new HttpError(
      400,
      'El campo usuarios debe ser un número entero mayor o igual a 0',
      'INVALID_USUARIOS'
    );
  }
  return Number.parseInt(trimmed, 10);
}

function normalizeOptionalText(value, maxLength, label) {
  const trimmed = readScalarString(value, label);
  if (trimmed === '') return null;
  if (maxLength !== null && utf8Length(trimmed) > maxLength) {
    throw new HttpError(400, `${label} excede el máximo de ${maxLength} caracteres`, 'FIELD_TOO_LONG', {
      field: label,
      maxLength,
    });
  }
  return trimmed;
}

async function fetchJoinedRowsByCorrelativo(db, corrNum) {
  const padded = padCorrelativo(corrNum);
  const sql =
    `${BASE_SELECT_SQL} ` +
    'WHERE r.id_evento IN (?, ?, ?, ?, ?) OR r.id_evento LIKE ? ' +
    'ORDER BY r.id ASC';

  const { results } = await db
    .prepare(sql)
    .bind(`EV-I-${padded}`, `EV-A-${padded}`, `EV-F-${padded}`, padded, String(corrNum), `%-${corrNum}`)
    .all();

  return (results || []).filter((row) => extractCorrelativo(row?.id_evento) === corrNum);
}

async function findByClientUid(db, clientUid) {
  const row = await db
    .prepare(`${BASE_SELECT_SQL} WHERE r.client_uid = ? LIMIT 1`)
    .bind(clientUid)
    .first();
  return row || null;
}

async function findByDbId(db, dbId) {
  const row = await db.prepare(`${BASE_SELECT_SQL} WHERE r.id = ? LIMIT 1`).bind(dbId).first();
  return row || null;
}

async function getMaxCorrelativoInRegistros(db) {
  const { results } = await db.prepare('SELECT id_evento FROM registros').all();
  let max = 0;
  for (const row of results || []) {
    const num = extractCorrelativo(row?.id_evento);
    if (num > max) max = num;
  }
  return max;
}

async function syncCorrelativoSeq(db, corrNum) {
  await db
    .prepare(
      'INSERT INTO correlativo_secuencia (id, last_corr) VALUES (1, ?) ' +
        'ON CONFLICT(id) DO UPDATE SET last_corr = MAX(last_corr, excluded.last_corr)'
    )
    .bind(corrNum)
    .run();
}

async function computeAndAdvanceCorrelativo(db) {
  const maxInRegistros = await getMaxCorrelativoInRegistros(db);
  const candidate = maxInRegistros + 1;
  const row = await db
    .prepare(
      'INSERT INTO correlativo_secuencia (id, last_corr) VALUES (1, ?1) ' +
        'ON CONFLICT(id) DO UPDATE SET last_corr = MAX(last_corr, excluded.last_corr - 1) + 1 ' +
        'RETURNING last_corr'
    )
    .bind(candidate)
    .first();

  return Number(row?.last_corr ?? candidate);
}

function findInicioRow(existingRows) {
  for (const row of existingRows) {
    if (String(row?.estado ?? '').trim().toUpperCase() === 'INICIO') {
      return row;
    }
  }
  return existingRows[0];
}

function isEventCurrentlyFinalized(existingRows) {
  if (!Array.isArray(existingRows) || existingRows.length === 0) return false;
  const latest = existingRows[existingRows.length - 1];
  return String(latest?.estado ?? '').trim().toUpperCase() === 'FINALIZACION';
}

function pickExistingText(latestRow, inicioRow, column) {
  const latest = String(latestRow?.[column] ?? '').trim();
  if (latest !== '') return latest;
  const inicio = String(inicioRow?.[column] ?? '').trim();
  return inicio !== '' ? inicio : null;
}

function pickExistingInt(latestRow, inicioRow, column) {
  for (const row of [latestRow, inicioRow]) {
    const raw = row?.[column];
    if (raw !== null && raw !== undefined && raw !== '' && Number.isFinite(Number(raw))) {
      return Math.trunc(Number(raw));
    }
  }
  return null;
}

function normalizeOptionalSqlTime(value) {
  const m = String(value ?? '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  return `${m[1].padStart(2, '0')}:${m[2]}:${m[3] !== undefined ? m[3] : '00'}`;
}

function resolveFechaActualizacion(
  explicitFechaActualizacion,
  fechaAccion,
  horaAccion,
  fechaInicio,
  horaInicio,
  createdAt
) {
  if (explicitFechaActualizacion !== null) {
    return explicitFechaActualizacion;
  }
  if (fechaAccion !== null && horaAccion !== null) {
    return `${fechaAccion} ${horaAccion}`;
  }
  if (horaAccion !== null && /^\d{4}-\d{2}-\d{2}$/.test(fechaInicio)) {
    let baseDate = fechaInicio;
    const normStart = normalizeOptionalSqlTime(horaInicio);
    if (normStart !== null && horaAccion < normStart) {
      const [y, mo, d] = fechaInicio.split('-').map(Number);
      const next = new Date(Date.UTC(y, mo - 1, d + 1));
      baseDate = `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
    }
    return `${baseDate} ${horaAccion}`;
  }
  return createdAt;
}

function extractPriorUpdateHistory(existingRows, inicioObs) {
  for (let i = existingRows.length - 1; i >= 0; i--) {
    const existingHistory = String(existingRows[i]?.observacion_actualizacion ?? '').trim();
    if (existingHistory !== '') {
      return existingHistory;
    }
  }

  const legacyEntries = [];
  for (const row of existingRows) {
    const estado = String(row?.estado ?? '').trim().toUpperCase();
    if (estado === 'INICIO') continue;
    const obs = String(row?.observacion ?? '').trim();
    if (obs === '' || obs === inicioObs) continue;
    legacyEntries.push(obs);
  }
  return legacyEntries.join('\n\n');
}

function validateAndNormalizeCreateInput(input, nowDate) {
  const estado = readScalarString(input?.estado, 'estado').toUpperCase();
  const fechaRaw = readScalarString(input?.fecha ?? input?.fechaInicio ?? input?.fecha_inicio, 'fecha');
  const horaRaw = readScalarString(input?.hora ?? input?.horaInicio ?? input?.hora_inicio, 'hora');

  const tipoFallaId = input?.tipoFallaId ?? input?.tipo_falla_id ?? null;
  const tipoFallaDesc = readScalarString(input?.tipoFalla ?? input?.tipo_falla, 'tipoFalla');

  const equipoId = input?.equipoId ?? input?.equipo_id ?? null;
  const equipoDesc = readScalarString(input?.olt ?? input?.equipo ?? input?.equipoDesc, 'olt');

  const observacion = readScalarString(input?.observacion, 'observacion');
  const observacionActualizacion = readScalarString(
    input?.observacionActualizacion ?? input?.observacion_actualizacion,
    'observacionActualizacion'
  );
  const analistaNombreRaw = readScalarString(input?.analista, 'analista');

  const missing = [];
  if (estado === '') missing.push('Estado del evento');
  if (fechaRaw === '') missing.push('Fecha de inicio');
  if (horaRaw === '') missing.push('Hora de inicio');
  if (tipoFallaDesc === '' && !hasPositiveNumericValue(tipoFallaId)) missing.push('Tipo de falla');
  if (equipoDesc === '' && !hasPositiveNumericValue(equipoId)) missing.push('HUB / OLT');
  if (observacion === '' && (estado === 'INICIO' || observacionActualizacion === '')) {
    missing.push('Observación');
  }

  if (missing.length > 0) {
    const message =
      missing.length === 1
        ? `Falta completar: ${missing[0]}`
        : `Completa los campos obligatorios: ${missing.join(', ')}`;
    throw new HttpError(400, message, 'MISSING_REQUIRED_FIELDS', { missing });
  }

  if (!VALID_ESTADOS.has(estado)) {
    throw new HttpError(
      400,
      'Estado de evento inválido; usa INICIO, ACTUALIZACION o FINALIZACION',
      'INVALID_ESTADO'
    );
  }

  const fechaInicio = validateIsoDate(fechaRaw, 'Fecha de inicio inválida (formato esperado YYYY-MM-DD)');
  const horaInicio = validateSqlTime(horaRaw, 'Hora de inicio inválida (formato esperado HH:MM)');

  const fechaAccionRaw = readScalarString(input?.fechaAccion ?? input?.fecha_accion, 'fechaAccion');
  const fechaAccion =
    fechaAccionRaw !== ''
      ? validateIsoDate(fechaAccionRaw, 'Fecha de acción inválida (formato esperado YYYY-MM-DD)')
      : null;

  const horaAccionRaw = readScalarString(input?.horaAccion ?? input?.hora_accion, 'horaAccion');
  const horaAccion =
    horaAccionRaw !== ''
      ? validateSqlTime(horaAccionRaw, 'Hora de acción inválida (formato esperado HH:MM)')
      : null;

  const fechaActualizacionRaw = readScalarString(
    input?.fechaActualizacion ?? input?.fecha_actualizacion,
    'fechaActualizacion'
  );
  const fechaActualizacion =
    fechaActualizacionRaw !== ''
      ? validateSqlDateTime(
          fechaActualizacionRaw,
          'Fecha de actualización inválida (formato esperado YYYY-MM-DD HH:MM)'
        )
      : null;

  const usuarios = parseOptionalNonNegativeInt(input?.usuarios ?? null);

  const coordenadasRaw = readScalarString(
    input?.coordenadasNap ?? input?.coordenadas_nap ?? input?.coordenadas,
    'coordenadasNap'
  );
  const coordenadas = coordenadasRaw !== '' ? coordenadasRaw : null;

  const equipoMaxLength = 150;
  if (equipoDesc !== '' && utf8Length(equipoDesc) > equipoMaxLength) {
    throw new HttpError(
      400,
      `La descripción del equipo HUB/OLT excede el máximo de ${equipoMaxLength} caracteres`,
      'EQUIPO_TOO_LONG',
      { maxLength: equipoMaxLength }
    );
  }

  const tarjeta = normalizeOptionalText(input?.tarjeta, 50, 'Tarjeta');
  const pon = normalizeOptionalText(input?.pon, 50, 'PON');
  const cajaNap = normalizeOptionalText(input?.cajaNap ?? input?.caja_nap, null, 'Caja NAP');
  const ticket = normalizeOptionalText(input?.ticket, 50, 'Ticket');
  const tiempoAfectacion = normalizeOptionalText(
    input?.tiempoAfectacion ?? input?.tiempo_afectacion,
    50,
    'Tiempo de afectación'
  );
  const clientUid = normalizeOptionalText(input?.clientUid ?? input?.client_uid, 64, 'clientUid');
  const accionesRaw = readScalarString(input?.acciones, 'acciones');
  const acciones = accionesRaw !== '' ? accionesRaw : null;

  const rawId = readScalarString(input?.id ?? input?.idEvento ?? input?.id_evento, 'id');
  let requestedCorr = null;
  if (rawId !== '') {
    const parsedCorr = extractCorrelativo(rawId);
    if (parsedCorr <= 0) {
      throw new HttpError(400, 'ID de evento inválido', 'INVALID_EVENT_ID');
    }
    requestedCorr = parsedCorr;
  }

  return {
    estado,
    requestedCorr,
    analistaId: input?.analistaId ?? input?.analista_id ?? null,
    analistaNombre: analistaNombreRaw !== '' ? analistaNombreRaw : null,
    fechaInicio,
    horaInicio,
    fechaAccion,
    horaAccion,
    tipoFallaId,
    tipoFallaDesc,
    equipoId,
    equipoDesc,
    equipoMaxLength,
    tarjeta,
    pon,
    cajaNap,
    coordenadas,
    usuarios,
    ticket,
    tiempoAfectacion,
    observacion,
    observacionActualizacion,
    fechaActualizacion,
    acciones,
    clientUid,
    createdAt: nowCaracasSql(nowDate),
  };
}

function parseOptionalBoolFlag(rawVal) {
  if (rawVal === true) return true;
  if (typeof rawVal === 'string') {
    const clean = rawVal.trim().toLowerCase();
    return clean === '1' || clean === 'true';
  }
  return false;
}

export async function listRegistros(db, filters = {}, nowDate = new Date()) {
  const whereClauses = [];
  const params = [];

  const sinceStr = readScalarString(filters?.since_id ?? filters?.sinceId, 'since_id');
  let sinceId = 0;
  if (sinceStr !== '') {
    if (!/^\d+$/.test(sinceStr)) {
      throw new HttpError(400, 'El parámetro since_id es inválido', 'INVALID_FILTER');
    }
    sinceId = Number.parseInt(sinceStr, 10);
    if (sinceId > 0) {
      whereClauses.push('r.id > ?');
      params.push(sinceId);
    }
  }

  const estado = readScalarString(filters?.estado, 'estado').toUpperCase();
  if (estado !== '') {
    whereClauses.push('r.estado = ?');
    params.push(estado);
  }

  const q = readScalarString(filters?.q, 'q');
  if (q !== '') {
    const escaped = q.replace(/[!%_]/g, (ch) => `!${ch}`);
    const likeValue = `%${escaped}%`;
    const searchCols = [
      "COALESCE(r.id_evento, '') LIKE ? ESCAPE '!'",
      "COALESCE(r.estado, '') LIKE ? ESCAPE '!'",
      "COALESCE(a.nombre, '') LIKE ? ESCAPE '!'",
      "COALESCE(tf.descripcion, '') LIKE ? ESCAPE '!'",
      "COALESCE(e.descripcion, '') LIKE ? ESCAPE '!'",
      "COALESCE(r.ticket, '') LIKE ? ESCAPE '!'",
      "COALESCE(r.caja_nap, '') LIKE ? ESCAPE '!'",
      "COALESCE(r.observacion, '') LIKE ? ESCAPE '!'",
      "COALESCE(r.fecha_inicio, '') LIKE ? ESCAPE '!'",
      "COALESCE(r.acciones, '') LIKE ? ESCAPE '!'",
      "COALESCE(r.observacion_actualizacion, '') LIKE ? ESCAPE '!'",
    ];
    for (let i = 0; i < searchCols.length; i++) {
      params.push(likeValue);
    }
    whereClauses.push(`(${searchCols.join(' OR ')})`);
  }

  const limitStr = readScalarString(filters?.limit, 'limit');
  let limitVal = null;
  if (limitStr !== '') {
    if (!/^\d+$/.test(limitStr) || Number.parseInt(limitStr, 10) <= 0) {
      throw new HttpError(400, 'El parámetro limit es inválido', 'INVALID_FILTER');
    }
    limitVal = Math.min(5000, Number.parseInt(limitStr, 10));
  }

  const skipTotal = parseOptionalBoolFlag(filters?.skip_total ?? filters?.skipTotal);

  let sql = BASE_SELECT_SQL;
  if (whereClauses.length > 0) {
    sql += ` WHERE ${whereClauses.join(' AND ')}`;
  }
  sql += ' ORDER BY r.id ASC';

  const queryParams = [...params];
  if (limitVal !== null) {
    sql += ' LIMIT ?';
    queryParams.push(limitVal);
  }

  // Path 1: full unfiltered sync -> single query, derive count and maxId in memory.
  if (whereClauses.length === 0 && limitVal === null) {
    const { results } = await db.prepare(sql).all();
    const rows = results || [];
    const lastRow = rows.length > 0 ? rows[rows.length - 1] : null;
    return {
      data: rows.map((row) => mapRowToFrontend(row, nowDate)),
      maxId: Number(lastRow?.id ?? 0),
      totalCount: rows.length,
    };
  }

  // Path 2: lightweight incremental poll with skip_total -> only read MAX(id) (1 PK row).
  if (skipTotal && sinceId > 0) {
    const maxRow = await db.prepare('SELECT COALESCE(MAX(id), 0) AS max_id FROM registros').first();
    const maxId = Number(maxRow?.max_id ?? 0);
    if (maxId <= sinceId) {
      return {
        data: [],
        maxId,
        totalCount: null,
      };
    }
    const { results } = await db.prepare(sql).bind(...queryParams).all();
    return {
      data: (results || []).map((row) => mapRowToFrontend(row, nowDate)),
      maxId,
      totalCount: null,
    };
  }

  // Path 3: standard metadata query (includes totalCount for reconciliation or filtered queries).
  const meta = (await db
    .prepare('SELECT COUNT(*) AS total_count, COALESCE(MAX(id), 0) AS max_id FROM registros')
    .first()) || { total_count: 0, max_id: 0 };
  const maxId = Number(meta?.max_id ?? 0);
  const totalCount = Number(meta?.total_count ?? 0);

  if (sinceId > 0 && maxId <= sinceId) {
    return {
      data: [],
      maxId,
      totalCount,
    };
  }

  const { results } = await db.prepare(sql).bind(...queryParams).all();
  return {
    data: (results || []).map((row) => mapRowToFrontend(row, nowDate)),
    maxId,
    totalCount,
  };
}

export async function findRegistrosByCorrelativo(db, corr, nowDate = new Date()) {
  const corrNum = extractCorrelativo(corr);
  if (corrNum <= 0) return [];
  const rows = await fetchJoinedRowsByCorrelativo(db, corrNum);
  return rows.map((row) => mapRowToFrontend(row, nowDate));
}

export async function allocateNextCorrelativo(db) {
  const next = await computeAndAdvanceCorrelativo(db);
  return {
    corr: padCorrelativo(next),
    id: formatEventId('INICIO', next),
  };
}

export async function createRegistro(db, input, nowDate = new Date()) {
  const validated = validateAndNormalizeCreateInput(input, nowDate);

  if (validated.clientUid !== null) {
    const existingByUid = await findByClientUid(db, validated.clientUid);
    if (existingByUid) {
      const existingCorr = extractCorrelativo(existingByUid.id_evento);
      return {
        data: mapRowToFrontend(existingByUid, nowDate),
        id: String(existingByUid.id_evento ?? ''),
        corr: padCorrelativo(existingCorr),
        reassigned: false,
        deduplicated: true,
      };
    }
  }

  const analistaId = await resolveAnalistaId(db, validated.analistaId, validated.analistaNombre);
  const tipoFallaId = await resolveTipoFallaId(db, validated.tipoFallaId, validated.tipoFallaDesc);

  const requestedCorr = validated.requestedCorr;
  let corrNum;
  let reassigned = false;
  let existingRows = [];

  if (requestedCorr === null) {
    corrNum = await computeAndAdvanceCorrelativo(db);
  } else {
    existingRows = await fetchJoinedRowsByCorrelativo(db, requestedCorr);
    if (validated.estado === 'INICIO' && existingRows.length > 0) {
      corrNum = await computeAndAdvanceCorrelativo(db);
      reassigned = true;
      existingRows = [];
    } else {
      if (validated.estado === 'FINALIZACION' && isEventCurrentlyFinalized(existingRows)) {
        throw new HttpError(409, 'Este evento ya se encuentra finalizado', 'EVENT_ALREADY_FINALIZED', {
          corr: padCorrelativo(requestedCorr),
        });
      }
      corrNum = requestedCorr;
      if (existingRows.length === 0) {
        await syncCorrelativoSeq(db, corrNum);
      }
    }
  }

  const equipoId = await resolveOrCreateEquipoId(
    db,
    validated.equipoId,
    validated.equipoDesc,
    validated.equipoMaxLength
  );

  const isFollowUp = validated.estado !== 'INICIO';
  const inicioRow = existingRows.length > 0 ? findInicioRow(existingRows) : null;
  const latestRow = existingRows.length > 0 ? existingRows[existingRows.length - 1] : null;

  let tarjeta;
  let pon;
  let cajaNap;
  let coordenadas;
  let ticket;
  let usuarios;

  if (isFollowUp && latestRow && inicioRow) {
    tarjeta = validated.tarjeta ?? pickExistingText(latestRow, inicioRow, 'tarjeta');
    pon = validated.pon ?? pickExistingText(latestRow, inicioRow, 'pon');
    cajaNap = validated.cajaNap ?? pickExistingText(latestRow, inicioRow, 'caja_nap');
    coordenadas = validated.coordenadas ?? pickExistingText(latestRow, inicioRow, 'coordenadas');
    ticket = validated.ticket ?? pickExistingText(latestRow, inicioRow, 'ticket');
    usuarios = validated.usuarios ?? pickExistingInt(latestRow, inicioRow, 'usuarios');
  } else {
    tarjeta = validated.tarjeta;
    pon = validated.pon;
    cajaNap = validated.cajaNap;
    coordenadas = validated.coordenadas;
    ticket = validated.ticket;
    usuarios = validated.usuarios;
  }

  const idEvento = formatEventId(validated.estado, corrNum);
  const paddedCorr = padCorrelativo(corrNum);

  let observacionValue = validated.observacion;
  let fechaActualizacionValue = null;
  let observacionActualizacionValue = null;

  if (isFollowUp) {
    fechaActualizacionValue = resolveFechaActualizacion(
      validated.fechaActualizacion,
      validated.fechaAccion,
      validated.horaAccion,
      String(inicioRow?.fecha_inicio ?? validated.fechaInicio),
      String(inicioRow?.hora_inicio ?? validated.horaInicio),
      validated.createdAt
    );

    const inicioObs = inicioRow ? String(inicioRow.observacion ?? '').trim() : '';
    observacionValue =
      inicioObs !== ''
        ? inicioObs
        : observacionValue !== ''
          ? observacionValue
          : validated.observacionActualizacion;

    const newUpdateText =
      validated.observacionActualizacion !== '' ? validated.observacionActualizacion : validated.observacion;
    if (newUpdateText !== '') {
      const priorUpdates = existingRows.length > 0 ? extractPriorUpdateHistory(existingRows, inicioObs) : '';
      observacionActualizacionValue = priorUpdates !== '' ? `${priorUpdates}\n\n${newUpdateText}` : newUpdateText;
    }
  }

  const columns = {
    id_evento: idEvento,
    estado: validated.estado,
    analista_id: analistaId,
    fecha_inicio: validated.fechaInicio,
    hora_inicio: validated.horaInicio,
    hora_accion: validated.horaAccion,
    tipo_falla_id: tipoFallaId,
    equipo_id: equipoId,
    origen: null,
    tarjeta,
    pon,
    caja_nap: cajaNap,
    coordenadas,
    usuarios,
    ticket,
    tiempo_afectacion: validated.tiempoAfectacion,
    observacion: observacionValue,
    fecha_accion: validated.fechaAccion,
    acciones: validated.acciones,
    created_at: validated.createdAt,
    client_uid: validated.clientUid,
    fecha_actualizacion: fechaActualizacionValue,
    observacion_actualizacion: observacionActualizacionValue,
  };

  const colNames = Object.keys(columns);
  const placeholders = colNames.map(() => '?').join(', ');
  const values = colNames.map((col) => columns[col]);
  const insertSql = `INSERT INTO registros (${colNames.join(', ')}) VALUES (${placeholders})`;

  let insertRes;
  try {
    insertRes = await db.prepare(insertSql).bind(...values).run();
  } catch (err) {
    if (validated.clientUid !== null && String(err?.message ?? '').includes('client_uid')) {
      const raced = await findByClientUid(db, validated.clientUid);
      if (raced) {
        const racedCorr = extractCorrelativo(raced.id_evento);
        return {
          data: mapRowToFrontend(raced, nowDate),
          id: String(raced.id_evento ?? ''),
          corr: padCorrelativo(racedCorr),
          reassigned: false,
          deduplicated: true,
        };
      }
    }
    throw err;
  }

  const insertedId = Number(insertRes?.meta?.last_row_id ?? 0);
  const insertedRow = await findByDbId(db, insertedId);
  if (!insertedRow) {
    throw new HttpError(500, 'No se pudo recuperar el registro insertado', 'INSERT_LOOKUP_FAILED');
  }

  return {
    data: mapRowToFrontend(insertedRow, nowDate),
    id: idEvento,
    corr: paddedCorr,
    reassigned,
    deduplicated: false,
  };
}

export async function getRegistroStats(db) {
  const { results } = await db.prepare('SELECT id, id_evento, estado FROM registros ORDER BY id ASC').all();
  const rows = results || [];
  const totalRows = rows.length;
  let maxId = 0;
  const latestByEvent = new Map();

  for (const row of rows) {
    const dbId = Number(row?.id ?? 0);
    if (dbId > maxId) maxId = dbId;
    const corr = extractCorrelativo(row?.id_evento);
    const eventKey = corr > 0 ? String(corr) : `raw_${dbId}`;
    latestByEvent.set(eventKey, String(row?.estado ?? '').trim().toUpperCase());
  }

  let inicio = 0;
  let actualizacion = 0;
  let finalizacion = 0;
  for (const estado of latestByEvent.values()) {
    if (estado === 'INICIO') inicio++;
    else if (estado === 'ACTUALIZACION') actualizacion++;
    else if (estado === 'FINALIZACION') finalizacion++;
  }

  return {
    total: latestByEvent.size,
    active: inicio + actualizacion,
    inicio,
    actualizacion,
    finalizacion,
    totalRows,
    maxId,
  };
}

function buildInClause(count) {
  return Array.from({ length: count }, () => '?').join(', ');
}

/**
 * Superadmin-only: edits shared fields of every row of an event (and the estado of its latest row).
 */
export async function updateRegistroEvent(db, corr, input, nowDate = new Date()) {
  const corrNum = extractCorrelativo(corr);
  if (corrNum <= 0) {
    throw new HttpError(400, 'ID de evento inválido', 'INVALID_EVENT_ID');
  }

  const rows = await fetchJoinedRowsByCorrelativo(db, corrNum);
  if (rows.length === 0) {
    throw new HttpError(404, 'Evento no encontrado', 'NOT_FOUND');
  }

  const body = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const has = (...keys) => keys.some((key) => Object.prototype.hasOwnProperty.call(body, key));
  const sets = {};

  if (has('analistaId', 'analista')) {
    sets.analista_id = await resolveAnalistaId(db, body.analistaId ?? null, body.analista ?? null);
  }

  if (has('tipoFallaId', 'tipoFalla')) {
    const tipoFallaId = await resolveTipoFallaId(db, body.tipoFallaId ?? null, body.tipoFalla ?? null);
    if (tipoFallaId === null) {
      throw new HttpError(400, 'Falta completar: Tipo de falla', 'MISSING_REQUIRED_FIELDS');
    }
    sets.tipo_falla_id = tipoFallaId;
  }

  if (has('equipoId', 'olt')) {
    const equipoId = await resolveOrCreateEquipoId(db, body.equipoId ?? null, body.olt ?? null, 150);
    if (equipoId === null) {
      throw new HttpError(400, 'Falta completar: HUB / OLT', 'MISSING_REQUIRED_FIELDS');
    }
    sets.equipo_id = equipoId;
  }

  if (has('tarjeta')) sets.tarjeta = normalizeOptionalText(body.tarjeta, 50, 'Tarjeta');
  if (has('pon')) sets.pon = normalizeOptionalText(body.pon, 50, 'PON');
  if (has('cajaNap')) sets.caja_nap = normalizeOptionalText(body.cajaNap, null, 'Caja NAP');
  if (has('coordenadasNap')) {
    sets.coordenadas = normalizeOptionalText(body.coordenadasNap, null, 'Coordenadas NAP');
  }
  if (has('ticket')) sets.ticket = normalizeOptionalText(body.ticket, 50, 'Ticket');
  if (has('tiempoAfectacion')) {
    sets.tiempo_afectacion = normalizeOptionalText(body.tiempoAfectacion, 50, 'Tiempo de afectación');
  }
  if (has('usuarios')) sets.usuarios = parseOptionalNonNegativeInt(body.usuarios ?? null);

  if (has('observacion')) {
    const observacion = readScalarString(body.observacion, 'observacion');
    if (observacion === '') {
      throw new HttpError(400, 'Falta completar: Observación', 'MISSING_REQUIRED_FIELDS');
    }
    sets.observacion = observacion;
  }

  const ids = rows.map((row) => Number(row.id));
  const latestRow = rows[rows.length - 1];
  let estadoUpdate = null;

  if (has('estado')) {
    const nextEstado = readScalarString(body.estado, 'estado').toUpperCase();
    if (!VALID_ESTADOS.has(nextEstado)) {
      throw new HttpError(
        400,
        'Estado de evento inválido; usa INICIO, ACTUALIZACION o FINALIZACION',
        'INVALID_ESTADO'
      );
    }
    const currentEstado = String(latestRow?.estado ?? '').trim().toUpperCase();
    if (nextEstado !== currentEstado) {
      estadoUpdate = { id: Number(latestRow.id), estado: nextEstado, idEvento: formatEventId(nextEstado, corrNum) };
    }
  }

  const setColumns = Object.keys(sets);
  if (setColumns.length > 0) {
    const sql = `UPDATE registros SET ${setColumns.map((col) => `${col} = ?`).join(', ')} WHERE id IN (${buildInClause(ids.length)})`;
    await db
      .prepare(sql)
      .bind(...setColumns.map((col) => sets[col]), ...ids)
      .run();
  }

  if (estadoUpdate) {
    await db
      .prepare('UPDATE registros SET estado = ?, id_evento = ? WHERE id = ?')
      .bind(estadoUpdate.estado, estadoUpdate.idEvento, estadoUpdate.id)
      .run();
  }

  const updatedRows = await fetchJoinedRowsByCorrelativo(db, corrNum);
  return {
    corr: padCorrelativo(corrNum),
    data: updatedRows.map((row) => mapRowToFrontend(row, nowDate)),
  };
}

/**
 * Superadmin-only: permanently deletes every row of an event (and its derivaciones).
 */
export async function deleteRegistroEvent(db, corr) {
  const corrNum = extractCorrelativo(corr);
  if (corrNum <= 0) {
    throw new HttpError(400, 'ID de evento inválido', 'INVALID_EVENT_ID');
  }

  const rows = await fetchJoinedRowsByCorrelativo(db, corrNum);
  if (rows.length === 0) {
    throw new HttpError(404, 'Evento no encontrado', 'NOT_FOUND');
  }

  const ids = rows.map((row) => Number(row.id));
  const placeholders = buildInClause(ids.length);

  try {
    await db.prepare(`DELETE FROM derivaciones WHERE registro_id IN (${placeholders})`).bind(...ids).run();
  } catch (err) {
    if (!String(err?.message ?? '').includes('no such table')) {
      throw err;
    }
  }
  await db.prepare(`DELETE FROM registros WHERE id IN (${placeholders})`).bind(...ids).run();

  return { corr: padCorrelativo(corrNum), deletedRows: ids.length };
}
