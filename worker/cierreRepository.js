import { HttpError } from './errors.js';
import { nowCaracasSql } from './mappers.js';
import { readScalarString, resolveAnalistaId, utf8Length } from './catalogRepository.js';
import { withEnsuredSchema } from './schemaGuard.js';

const CIERRES_KV_KEY = 'cierres_jornada.json';

function isValidCalendarDate(year, month, day) {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

export function normalizeFechaIso(fecha, fallbackCreatedAt = '') {
  const clean = String(fecha ?? '').trim();

  const dmy = clean.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    const year = Number(dmy[3]);
    if (isValidCalendarDate(year, month, day)) {
      return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  } else {
    const ymd = clean.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (ymd) {
      const year = Number(ymd[1]);
      const month = Number(ymd[2]);
      const day = Number(ymd[3]);
      if (isValidCalendarDate(year, month, day)) {
        return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      }
    }
  }

  const fallback = String(fallbackCreatedAt ?? '').trim();
  const fbMatch = fallback.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (fbMatch) {
    const year = Number(fbMatch[1]);
    const month = Number(fbMatch[2]);
    const day = Number(fbMatch[3]);
    if (isValidCalendarDate(year, month, day)) {
      return `${fbMatch[1]}-${fbMatch[2]}-${fbMatch[3]}`;
    }
  }

  return '';
}

function hasKvBinding(kv) {
  return Boolean(kv && typeof kv.get === 'function' && typeof kv.put === 'function');
}

function hasDbBinding(db) {
  return Boolean(db && typeof db.prepare === 'function');
}

function assertStorageConfigured(kv, db) {
  if (!hasDbBinding(db) && !hasKvBinding(kv)) {
    throw new HttpError(500, 'Almacenamiento KV de cierres no configurado', 'KV_NOT_BOUND');
  }
}

function validateMonthFilter(month) {
  const cleanMonth = month !== null && month !== undefined ? String(month).trim() : '';
  if (cleanMonth !== '' && !/^\d{4}-(0[1-9]|1[0-2])$/.test(cleanMonth)) {
    throw new HttpError(400, 'El parámetro month es inválido', 'INVALID_FILTER');
  }
  return cleanMonth;
}

function assertMaxLength(value, maxLength, label) {
  if (utf8Length(value) > maxLength) {
    throw new HttpError(400, `${label} excede el máximo de ${maxLength} caracteres`, 'FIELD_TOO_LONG', {
      field: label,
      maxLength,
    });
  }
}

function normalizeEventos(rawEventos) {
  if (rawEventos === null || rawEventos === undefined) {
    return [];
  }
  if (!Array.isArray(rawEventos)) {
    throw new HttpError(400, 'El campo eventos debe ser una lista válida', 'INVALID_FIELD_TYPE', {
      field: 'eventos',
    });
  }

  return rawEventos.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new HttpError(400, 'Cada elemento de eventos debe ser un objeto válido', 'INVALID_FIELD_TYPE', {
        field: 'eventos',
      });
    }
    const usuariosRaw = item.usuarios;
    const usuarios =
      usuariosRaw === null || usuariosRaw === undefined || usuariosRaw === ''
        ? 0
        : Number.isFinite(Number(usuariosRaw))
          ? Math.trunc(Number(usuariosRaw))
          : 0;

    return {
      id: readScalarString(item.id, 'eventos[].id'),
      corr: readScalarString(item.corr, 'eventos[].corr'),
      estado: readScalarString(item.estado, 'eventos[].estado'),
      tipoFalla: readScalarString(item.tipoFalla, 'eventos[].tipoFalla'),
      olt: readScalarString(item.olt, 'eventos[].olt'),
      ticket: readScalarString(item.ticket, 'eventos[].ticket'),
      usuarios,
      tiempoAfectacion: readScalarString(item.tiempoAfectacion, 'eventos[].tiempoAfectacion'),
    };
  });
}

function normalizeEntry(item) {
  const fecha = String(item?.fecha ?? '');
  const createdAt = String(item?.createdAt ?? '');
  const fechaIso = String(item?.fechaIso ?? '') || normalizeFechaIso(fecha, createdAt);
  const eventos = Array.isArray(item?.eventos) ? item.eventos : [];
  const resumenRaw =
    item?.resumen && typeof item.resumen === 'object' && !Array.isArray(item.resumen)
      ? item.resumen
      : {};

  let activos = 0;
  let finalizados = 0;
  for (const ev of eventos) {
    if (String(ev?.estado ?? '').toUpperCase() === 'FINALIZACION') {
      finalizados += 1;
    } else {
      activos += 1;
    }
  }

  const dbIdRaw = item?.dbId;
  const dbId =
    dbIdRaw !== null && dbIdRaw !== undefined && dbIdRaw !== '' && Number.isFinite(Number(dbIdRaw))
      ? Math.trunc(Number(dbIdRaw))
      : null;

  const analistaIdRaw = item?.analistaId;
  const analistaId =
    analistaIdRaw !== null &&
    analistaIdRaw !== undefined &&
    analistaIdRaw !== '' &&
    Number.isFinite(Number(analistaIdRaw))
      ? Math.trunc(Number(analistaIdRaw))
      : null;

  return {
    id: item?.id ?? '',
    dbId,
    turno: String(item?.turno ?? ''),
    fecha,
    fechaIso,
    hora: String(item?.hora ?? ''),
    analistaId,
    analistaNombre: String(item?.analistaNombre ?? ''),
    proveedor: String(item?.proveedor ?? ''),
    antenas: String(item?.antenas ?? ''),
    adicional: String(item?.adicional ?? ''),
    eventos,
    resumen: {
      totalEventos:
        resumenRaw.totalEventos !== undefined ? Number(resumenRaw.totalEventos) : eventos.length,
      activos: resumenRaw.activos !== undefined ? Number(resumenRaw.activos) : activos,
      finalizados: resumenRaw.finalizados !== undefined ? Number(resumenRaw.finalizados) : finalizados,
    },
    mensajeCompleto: String(item?.mensajeCompleto ?? ''),
    createdAt,
  };
}

function sortEntriesNewestFirst(entries) {
  return [...entries].sort((a, b) => {
    const ca = String(a.createdAt ?? '');
    const cb = String(b.createdAt ?? '');
    if (ca !== cb) return cb.localeCompare(ca);

    const fa = String(a.fechaIso ?? '');
    const fb = String(b.fechaIso ?? '');
    if (fa !== fb) return fb.localeCompare(fa);

    const ha = String(a.hora ?? '');
    const hb = String(b.hora ?? '');
    if (ha !== hb) return hb.localeCompare(ha);

    return String(b.id ?? '').localeCompare(String(a.id ?? ''));
  });
}

function generateCierreId(createdAt) {
  const stamp = createdAt.replace(/[-:]/g, '').replace(' ', '-');
  const bytes = new Uint8Array(3);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `cierre-${stamp}-${hex}`;
}

async function ensureCierresTable(db) {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS cierres_jornada (
        id TEXT PRIMARY KEY,
        turno TEXT NOT NULL,
        fecha TEXT NOT NULL,
        fecha_iso TEXT NOT NULL DEFAULT '',
        hora TEXT NOT NULL,
        analista_id INTEGER DEFAULT NULL,
        analista_nombre TEXT NOT NULL DEFAULT '',
        proveedor TEXT NOT NULL DEFAULT '',
        antenas TEXT NOT NULL DEFAULT '',
        adicional TEXT NOT NULL DEFAULT '',
        eventos_json TEXT NOT NULL DEFAULT '[]',
        total_eventos INTEGER NOT NULL DEFAULT 0,
        activos INTEGER NOT NULL DEFAULT 0,
        finalizados INTEGER NOT NULL DEFAULT 0,
        mensaje_completo TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`
    )
    .run();
  await db
    .prepare('CREATE INDEX IF NOT EXISTS idx_cierres_jornada_fecha_iso ON cierres_jornada(fecha_iso)')
    .run();
  await db
    .prepare('CREATE INDEX IF NOT EXISTS idx_cierres_jornada_created_at ON cierres_jornada(created_at)')
    .run();
}

function parseEventosJsonSafe(raw) {
  if (!raw || typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function readD1Cierres(db, { limit = 200 } = {}) {
  const safeLimit = Math.max(1, Math.min(500, Number(limit) || 200));
  const res = await withEnsuredSchema(db, ensureCierresTable, async () => {
    try {
      return await db
        .prepare(
          `SELECT c.id, c.turno, c.fecha, c.fecha_iso, c.hora, c.analista_id,
                  COALESCE(NULLIF(c.analista_nombre, ''), a.nombre, '') AS analista_nombre,
                  c.proveedor, c.antenas, c.adicional, c.eventos_json,
                  c.total_eventos, c.activos, c.finalizados, c.mensaje_completo, c.created_at
           FROM cierres_jornada c
           LEFT JOIN analistas a ON a.id = c.analista_id
           ORDER BY c.created_at DESC, c.id DESC
           LIMIT ?`
        )
        .bind(safeLimit)
        .all();
    } catch {
      return await db
        .prepare(
          `SELECT id, turno, fecha, fecha_iso, hora, analista_id, analista_nombre,
                  proveedor, antenas, adicional, eventos_json,
                  total_eventos, activos, finalizados, mensaje_completo, created_at
           FROM cierres_jornada
           ORDER BY created_at DESC, id DESC
           LIMIT ?`
        )
        .bind(safeLimit)
        .all();
    }
  });

  const rows = Array.isArray(res?.results) ? res.results : [];
  return rows.map((row) =>
    normalizeEntry({
      id: row.id,
      dbId: null,
      turno: row.turno,
      fecha: row.fecha,
      fechaIso: row.fecha_iso,
      hora: row.hora,
      analistaId: row.analista_id,
      analistaNombre: row.analista_nombre,
      proveedor: row.proveedor,
      antenas: row.antenas,
      adicional: row.adicional,
      eventos: parseEventosJsonSafe(row.eventos_json),
      resumen: {
        totalEventos: Number(row.total_eventos ?? 0),
        activos: Number(row.activos ?? 0),
        finalizados: Number(row.finalizados ?? 0),
      },
      mensajeCompleto: row.mensaje_completo,
      createdAt: row.created_at,
    })
  );
}

async function readAllKvCierres(kv) {
  const raw = await kv.get(CIERRES_KV_KEY, 'text');
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return [];
  }

  let decoded;
  try {
    decoded = JSON.parse(String(raw));
  } catch {
    throw new HttpError(500, 'Archivo JSON de cierres dañado', 'CORRUPT_JSON_STORE');
  }

  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded) || !Array.isArray(decoded.cierres)) {
    throw new HttpError(500, 'Archivo JSON de cierres dañado', 'CORRUPT_JSON_STORE');
  }

  const normalized = decoded.cierres
    .filter((item) => item && typeof item === 'object' && !Array.isArray(item))
    .map(normalizeEntry);

  return sortEntriesNewestFirst(normalized);
}

function mergeCierres(d1Entries = [], kvEntries = []) {
  const byId = new Map();
  for (const item of kvEntries) {
    const key = String(item?.id ?? '');
    if (key) byId.set(key, item);
  }
  // D1 entries are strongly consistent and always take precedence over KV snapshots
  for (const item of d1Entries) {
    const key = String(item?.id ?? '');
    if (key) byId.set(key, item);
  }
  return sortEntriesNewestFirst(Array.from(byId.values()));
}

async function readMergedCierres(kv, db) {
  assertStorageConfigured(kv, db);
  const useDb = hasDbBinding(db);
  const useKv = hasKvBinding(kv);

  const d1Entries = useDb ? await readD1Cierres(db, { limit: 500 }) : [];
  let kvEntries = [];
  if (useKv) {
    try {
      kvEntries = await readAllKvCierres(kv);
    } catch (err) {
      if (!useDb) {
        throw err;
      }
      console.error(
        JSON.stringify({
          level: 'warn',
          scope: 'cierres',
          action: 'readAllKvCierres',
          error: err instanceof Error ? err.message : String(err),
        })
      );
    }
  }

  return {
    entries: mergeCierres(d1Entries, kvEntries),
    storage: useDb && useKv ? 'd1+kv' : useDb ? 'd1' : 'kv-json',
  };
}

function filterEntriesByMonth(entries, cleanMonth) {
  if (cleanMonth === '') return entries;
  return entries.filter((entry) => {
    const fechaIso = entry.fechaIso || normalizeFechaIso(entry.fecha, entry.createdAt);
    return fechaIso !== '' && fechaIso.slice(0, 7) === cleanMonth;
  });
}

export async function listCierres(kv, { limit = 30, month = null, db = null } = {}) {
  assertStorageConfigured(kv, db);
  const cleanMonth = validateMonthFilter(month);
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 30));
  const { entries, storage } = await readMergedCierres(kv, db);
  const filtered = filterEntriesByMonth(entries, cleanMonth);

  return {
    data: filtered.slice(0, safeLimit),
    migrationRequired: false,
    storage,
  };
}

export async function createCierre(kv, db, input, nowDate = new Date()) {
  assertStorageConfigured(kv, db);

  const turno = readScalarString(input?.turno, 'turno');
  const fecha = readScalarString(input?.fecha, 'fecha');
  const hora = readScalarString(input?.hora, 'hora');
  let analistaNombre = readScalarString(
    input?.analista ?? input?.analistaNombre ?? input?.analista_nombre,
    'analista'
  );
  const analistaIdInput = input?.analistaId ?? input?.analista_id ?? null;
  const mensajeCompleto = readScalarString(
    input?.mensajeCompleto ?? input?.mensaje_completo,
    'mensajeCompleto'
  );
  const proveedor = readScalarString(input?.proveedor, 'proveedor');
  const antenas = readScalarString(input?.antenas, 'antenas');
  const adicional = readScalarString(input?.adicional, 'adicional');
  const eventos = normalizeEventos(input?.eventos ?? null);

  const missing = [];
  if (turno === '') missing.push('Turno');
  if (fecha === '') missing.push('Fecha');
  if (hora === '') missing.push('Hora');
  if (mensajeCompleto === '') missing.push('Mensaje del cierre');

  if (missing.length > 0) {
    throw new HttpError(
      400,
      `Faltan campos obligatorios para el cierre de jornada: ${missing.join(', ')}`,
      'MISSING_REQUIRED_FIELDS',
      { missing }
    );
  }

  assertMaxLength(turno, 30, 'Turno');
  assertMaxLength(fecha, 20, 'Fecha');
  assertMaxLength(hora, 20, 'Hora');
  if (analistaNombre !== '') {
    assertMaxLength(analistaNombre, 100, 'Analista');
  }

  const useDb = hasDbBinding(db);
  const useKv = hasKvBinding(kv);

  let analistaId = null;
  if (useDb) {
    try {
      analistaId = await resolveAnalistaId(db, analistaIdInput, analistaNombre);
      if (analistaId !== null && analistaNombre === '') {
        const found = await db.prepare('SELECT nombre FROM analistas WHERE id = ? LIMIT 1').bind(analistaId).first();
        if (found && String(found.nombre ?? '').trim() !== '') {
          analistaNombre = String(found.nombre).trim();
        }
      }
    } catch (err) {
      if (err instanceof HttpError) throw err;
    }
  }

  const createdAt = nowCaracasSql(nowDate);
  const fechaIso = normalizeFechaIso(fecha, createdAt);

  let activos = 0;
  let finalizados = 0;
  for (const ev of eventos) {
    if (String(ev.estado).toUpperCase() === 'FINALIZACION') {
      finalizados += 1;
    } else {
      activos += 1;
    }
  }

  const entry = normalizeEntry({
    id: generateCierreId(createdAt),
    dbId: null,
    turno,
    fecha,
    fechaIso,
    hora,
    analistaId,
    analistaNombre,
    proveedor,
    antenas,
    adicional,
    eventos,
    resumen: {
      totalEventos: eventos.length,
      activos,
      finalizados,
    },
    mensajeCompleto,
    createdAt,
  });

  let persistedToDb = false;
  if (useDb) {
    await withEnsuredSchema(db, ensureCierresTable, () =>
      db
        .prepare(
          `INSERT INTO cierres_jornada (
            id, turno, fecha, fecha_iso, hora, analista_id, analista_nombre,
            proveedor, antenas, adicional, eventos_json,
            total_eventos, activos, finalizados, mensaje_completo, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          entry.id,
          entry.turno,
          entry.fecha,
          entry.fechaIso,
          entry.hora,
          entry.analistaId,
          entry.analistaNombre,
          entry.proveedor,
          entry.antenas,
          entry.adicional,
          JSON.stringify(entry.eventos),
          entry.resumen.totalEventos,
          entry.resumen.activos,
          entry.resumen.finalizados,
          entry.mensajeCompleto,
          entry.createdAt
        )
        .run()
    );
    persistedToDb = true;
  }

  let persistedToKv = false;
  if (useKv) {
    try {
      const existingD1 = useDb ? await readD1Cierres(db, { limit: 500 }) : [];
      let existingKv = [];
      try {
        existingKv = await readAllKvCierres(kv);
      } catch (err) {
        if (!persistedToDb) throw err;
      }
      const nextEntries = mergeCierres([entry, ...existingD1], existingKv);
      const payload = {
        version: 1,
        updatedAt: createdAt,
        cierres: nextEntries,
      };
      await kv.put(CIERRES_KV_KEY, `${JSON.stringify(payload, null, 2)}\n`);
      persistedToKv = true;
    } catch (err) {
      if (!persistedToDb) {
        throw err;
      }
      console.error(
        JSON.stringify({
          level: 'warn',
          scope: 'cierres',
          action: 'kvSync',
          error: err instanceof Error ? err.message : String(err),
        })
      );
    }
  }

  const storage =
    persistedToDb && persistedToKv
      ? 'd1+kv'
      : persistedToDb
        ? 'd1'
        : 'kv-json';

  return {
    id: entry.id,
    persisted: true,
    storage,
    data: entry,
  };
}

export async function exportCierresJson(kv, { month = null, db = null } = {}, nowDate = new Date()) {
  assertStorageConfigured(kv, db);
  const cleanMonth = validateMonthFilter(month);
  const { entries } = await readMergedCierres(kv, db);
  const filtered = filterEntriesByMonth(entries, cleanMonth);

  const filename = cleanMonth !== '' ? `cierres_jornada_${cleanMonth}.json` : CIERRES_KV_KEY;
  const payload = {
    version: 1,
    exportedAt: nowCaracasSql(nowDate),
    month: cleanMonth || null,
    total: filtered.length,
    cierres: filtered,
  };

  return {
    filename,
    content: `${JSON.stringify(payload, null, 2)}\n`,
    count: filtered.length,
  };
}
