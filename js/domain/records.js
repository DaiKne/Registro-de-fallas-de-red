import { normalizeSearchText } from './olt.js';

function parsePositiveInt(value) {
  if (
    value === null ||
    value === undefined ||
    value === '' ||
    typeof value === 'boolean'
  ) {
    return null;
  }
  const num = typeof value === 'number' ? value : Number(String(value).trim());
  return Number.isInteger(num) && num > 0 ? num : null;
}

/**
 * Builds the unique key for a raw event row, preferring MySQL dbId when positive.
 */
export function recordKey(record) {
  const dbId = parsePositiveInt(record?.dbId);
  if (dbId !== null) {
    return `db:${dbId}`;
  }
  return `${record?.id ?? ''}|${record?.timestamp ?? ''}`;
}

/**
 * Normalizes a H:MM, HH:MM, or H:MM:SS string into zero-padded HH:MM.
 */
export function normalizeTimeString(value) {
  if (value === null || value === undefined) return '';
  const str = String(value).trim();
  if (!str) return '';
  const match = str.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (match) {
    return `${match[1].padStart(2, '0')}:${match[2]}`;
  }
  return str;
}

/**
 * Normalizes a raw record object from the API or local form into a predictable shape.
 */
export function normalizeRecord(raw = {}) {
  const safeRaw = raw && typeof raw === 'object' ? raw : {};
  return {
    dbId: parsePositiveInt(safeRaw.dbId),
    id: safeRaw.id || '',
    estado: safeRaw.estado || '',
    analista: safeRaw.analista || '',
    analistaId: parsePositiveInt(safeRaw.analistaId),
    fecha: safeRaw.fecha || '',
    hora: normalizeTimeString(safeRaw.hora),
    horaAccion: normalizeTimeString(safeRaw.horaAccion),
    tipoFalla: safeRaw.tipoFalla || '',
    tipoFallaId: parsePositiveInt(safeRaw.tipoFallaId),
    olt: safeRaw.olt || '',
    equipoId: parsePositiveInt(safeRaw.equipoId),
    tarjeta: safeRaw.tarjeta || '',
    pon: safeRaw.pon || '',
    cajaNap: safeRaw.cajaNap || '',
    coordenadasNap: safeRaw.coordenadasNap || '',
    ticket: safeRaw.ticket || '',
    usuarios: safeRaw.usuarios ?? '',
    tiempoAfectacion: safeRaw.tiempoAfectacion || '',
    observacion: safeRaw.observacion || '',
    acciones: safeRaw.acciones || '',
    fechaActualizacion: safeRaw.fechaActualizacion || '',
    observacionActualizacion: safeRaw.observacionActualizacion || '',
    timestamp: safeRaw.timestamp || '',
    tipoRegistro: safeRaw.tipoRegistro || safeRaw.estado || '',
  };
}

/**
 * Merges incoming rows with existing rows using recordKey, preferring incoming values on collision.
 */
export function mergeRecords(existingRows = [], incomingRows = []) {
  const map = new Map();
  existingRows.forEach((row) => map.set(recordKey(row), row));
  incomingRows.forEach((row) => map.set(recordKey(row), row));
  return Array.from(map.values());
}

/**
 * Extracts the final non-empty paragraph block from a multi-paragraph observation text.
 */
function extractLastParagraph(text) {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return '';
  const blocks = normalized
    .split(/\n[ \t]*\n/)
    .map((block) => block.trim())
    .filter(Boolean);
  return blocks.length ? blocks[blocks.length - 1] : '';
}

/**
 * Reconstructs prior accumulated update text from preceding rows in the event history.
 */
function extractPriorUpdateHistory(priorRows, observacionInicial) {
  for (let i = priorRows.length - 1; i >= 0; i--) {
    const existingHistory = String(priorRows[i]?.observacionActualizacion ?? '').trim();
    if (existingHistory !== '') {
      return existingHistory;
    }
  }

  const legacyEntries = [];
  for (const row of priorRows) {
    const est = String(row?.estado || row?.tipoRegistro || '').trim().toUpperCase();
    if (est === 'INICIO') continue;
    const obs = String(row?.observacion ?? '').trim();
    if (!obs || obs === observacionInicial) continue;
    legacyEntries.push(obs);
  }
  return legacyEntries.join('\n\n');
}

/**
 * Extracts only the latest update/finalization observation for WhatsApp ticket display.
 */
function extractLatestUpdateObservation(sorted, observacionInicial) {
  if (!sorted.length) return '';
  const last = sorted[sorted.length - 1];
  const lastEstado = String(last?.estado || last?.tipoRegistro || '').trim().toUpperCase();
  if (lastEstado === 'INICIO') {
    return '';
  }

  const lastTracked = String(last?.observacionActualizacion ?? '').trim();
  if (lastTracked !== '') {
    const priorHistory = extractPriorUpdateHistory(sorted.slice(0, -1), observacionInicial);
    if (priorHistory !== '') {
      if (lastTracked.startsWith(priorHistory)) {
        const remainder = lastTracked.slice(priorHistory.length).trim();
        if (remainder !== '') {
          return remainder;
        }
      }
      return extractLastParagraph(lastTracked);
    }
    if (sorted.length > 1) {
      return lastTracked;
    }
    return extractLastParagraph(lastTracked);
  }

  const lastObs = String(last?.observacion ?? '').trim();
  if (lastObs !== '' && lastObs !== observacionInicial) {
    return lastObs;
  }

  for (let i = sorted.length - 1; i >= 0; i--) {
    const est = String(sorted[i]?.estado || sorted[i]?.tipoRegistro || '').trim().toUpperCase();
    if (est === 'INICIO') continue;
    const obs = String(sorted[i]?.observacion ?? '').trim();
    if (obs !== '' && obs !== observacionInicial) {
      return obs;
    }
  }
  return '';
}

/**
 * Groups individual log rows by correlativo and returns consolidated event summaries.
 */
export function consolidateEvents(rows) {
  const groups = new Map();
  rows.forEach((row) => {
    const parts = (row.id || '').split('-');
    const corr = parts.length === 3 ? parts[2] : row.id;
    if (!groups.has(corr)) {
      groups.set(corr, []);
    }
    groups.get(corr).push(row);
  });

  return Array.from(groups.entries()).map(([corr, history]) => {
    const sorted = [...history].sort((a, b) => {
      const aDbId = parsePositiveInt(a?.dbId);
      const bDbId = parsePositiveInt(b?.dbId);
      if (aDbId !== null && bDbId !== null && aDbId !== bDbId) {
        return aDbId - bDbId;
      }
      const tA = new Date(a.timestamp).getTime();
      const tB = new Date(b.timestamp).getTime();
      const validA = !Number.isNaN(tA);
      const validB = !Number.isNaN(tB);
      if (validA && validB && tA !== tB) {
        return tA - tB;
      }
      if (validA !== validB) {
        return validA ? -1 : 1;
      }
      return 0;
    });
    const base = sorted.find((x) => x.tipoRegistro === 'INICIO') || sorted[0];
    const last = sorted[sorted.length - 1];
    const dup =
      sorted.filter((x) => x.tipoRegistro === 'INICIO').length > 1 ||
      new Set(sorted.map((x) => x.timestamp)).size !== sorted.length;
    const fechaFinal =
      last.estado === 'FINALIZACION' ? (last.timestamp || '').slice(0, 10) : '';
    const observacionInicial = String(base?.observacion ?? '').trim();
    const hasTrackedUpdates = sorted.some((item) =>
      Boolean(String(item?.observacionActualizacion ?? '').trim())
    );
    let observacionActualizacion = String(last?.observacionActualizacion ?? '').trim();
    if (!observacionActualizacion && sorted.length > 1) {
      const legacyEntries = [];
      for (const item of sorted) {
        const est = String(item?.estado || item?.tipoRegistro || '').trim().toUpperCase();
        if (est === 'INICIO') continue;
        const obs = String(item?.observacion ?? '').trim();
        if (!obs || obs === observacionInicial) continue;
        legacyEntries.push(obs);
      }
      observacionActualizacion = legacyEntries.join('\n\n');
    }

    const ultimaObservacionActualizacion = extractLatestUpdateObservation(
      sorted,
      observacionInicial
    );

    return {
      ...base,
      ...last,
      fecha: last.fecha || base.fecha,
      hora: last.hora || base.hora,
      tipoFalla: last.tipoFalla || base.tipoFalla,
      olt: last.olt || base.olt,
      observacion: hasTrackedUpdates
        ? (observacionInicial || last.observacion || '')
        : (last.observacion || base.observacion || ''),
      observacionInicial,
      fechaActualizacion: last.fechaActualizacion || '',
      observacionActualizacion,
      ultimaObservacionActualizacion,
      corr,
      n: sorted.length,
      dup,
      fechaFinal,
    };
  });
}

/**
 * Computes the next 7-digit zero-padded correlativo from existing rows.
 */
export function getNextCorrelativo(rows) {
  let max = 0;
  rows.forEach((row) => {
    const parts = (row.id || '').split('-');
    if (parts.length === 3) {
      const num = parseInt(parts[2], 10);
      if (!Number.isNaN(num) && num > max) {
        max = num;
      }
    }
  });
  return String(max + 1).padStart(7, '0');
}

/**
 * Maps an event estado string to its CSS modifier class.
 */
export function getStatusClass(estado) {
  if (estado === 'INICIO') return 'inicio';
  if (estado === 'ACTUALIZACION') return 'actualizacion';
  return 'finalizacion';
}

/**
 * Calculates human-readable duration between start time and action time (supports multi-day fechaAccion or midnight rollover).
 */
export function calculateDuration(fecha, horaInicio, horaAccion, fechaAccion = '') {
  const start = normalizeTimeString(horaInicio);
  const end = normalizeTimeString(horaAccion);
  if (!fecha || !start || !end) {
    return '';
  }
  const hasExplicitActionDate = /^\d{4}-\d{2}-\d{2}$/.test(String(fechaAccion || '').trim());
  const targetFecha = hasExplicitActionDate ? String(fechaAccion).trim() : fecha;
  let diffMs =
    new Date(`${targetFecha}T${end}:00`) -
    new Date(`${fecha}T${start}:00`);
  if (Number.isNaN(diffMs)) {
    return '';
  }
  if (diffMs < 0) {
    if (hasExplicitActionDate && targetFecha !== fecha) {
      return '';
    }
    diffMs += 86400000;
  }
  const totalMinutes = Math.floor(diffMs / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const parts = [];
  if (hours) parts.push(`${hours} hora(s)`);
  if (minutes) parts.push(`${minutes} minuto(s)`);
  return parts.join(' ');
}

/**
 * Builds a validated local Date from YYYY-MM-DD and HH:MM strings, preserving fallback seconds/ms.
 */
export function buildActionDate(actionFecha, actionHora, fallbackDate = new Date()) {
  const dateStr = String(actionFecha ?? '').trim();
  const timeStr = normalizeTimeString(actionHora);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || !/^\d{2}:\d{2}$/.test(timeStr)) {
    return null;
  }
  const [year, month, day] = dateStr.split('-').map(Number);
  const [hour, minute] = timeStr.split(':').map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  const safeFallback =
    fallbackDate instanceof Date && !Number.isNaN(fallbackDate.getTime())
      ? fallbackDate
      : new Date();
  const parsed = new Date(
    year,
    month - 1,
    day,
    hour,
    minute,
    safeFallback.getSeconds(),
    safeFallback.getMilliseconds()
  );
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day
  ) {
    return null;
  }
  return parsed;
}

/**
 * Returns true when actionDate (at minute precision) precedes the event's start date and time.
 */
export function isActionBeforeStart(startFecha, startHora, actionDate) {
  if (!(actionDate instanceof Date) || Number.isNaN(actionDate.getTime())) {
    return false;
  }
  const dateStr = String(startFecha ?? '').trim();
  const timeStr = normalizeTimeString(startHora);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || !/^\d{2}:\d{2}$/.test(timeStr)) {
    return false;
  }
  const startDate = new Date(`${dateStr}T${timeStr}:00`);
  if (Number.isNaN(startDate.getTime())) {
    return false;
  }
  const actionMinute = new Date(
    actionDate.getFullYear(),
    actionDate.getMonth(),
    actionDate.getDate(),
    actionDate.getHours(),
    actionDate.getMinutes(),
    0,
    0
  );
  return actionMinute.getTime() < startDate.getTime();
}

/**
 * Calculates compact elapsed time since an event start date/time.
 */
export function calculateElapsedSinceStart(fecha, hora, nowDate = new Date()) {
  const fallbackDate = nowDate.toISOString().slice(0, 10);
  const dateStr = fecha || fallbackDate;
  const timeStr = normalizeTimeString(hora) || '00:00';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || !/^\d{2}:\d{2}(:\d{2})?$/.test(timeStr)) {
    return '0 min';
  }
  const normalizedTime = timeStr.length === 5 ? `${timeStr}:00` : timeStr;
  const startDate = new Date(`${dateStr}T${normalizedTime}`);
  const totalMinutes = Number.isNaN(startDate.getTime())
    ? 0
    : Math.max(0, Math.floor((nowDate - startDate) / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours ? `${hours} h ` : ''}${minutes} min`;
}

/**
 * Builds a lightweight signature to detect whether rows changed.
 */
export function buildSignature(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const last = list.length ? list[list.length - 1] : null;
  return `${list.length}|${last?.dbId ?? ''}|${last?.timestamp ?? ''}`;
}

/**
 * Computes summary KPI counts from consolidated events.
 */
export function computeEventStats(consolidated, nowDate = new Date()) {
  const today = `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, '0')}-${String(nowDate.getDate()).padStart(2, '0')}`;
  let inicio = 0;
  let actualizacion = 0;
  let finalizacion = 0;
  let finalizadosHoy = 0;

  consolidated.forEach((ev) => {
    if (ev.estado === 'INICIO') inicio += 1;
    else if (ev.estado === 'ACTUALIZACION') actualizacion += 1;
    else if (ev.estado === 'FINALIZACION') {
      finalizacion += 1;
      if (ev.fechaFinal === today) {
        finalizadosHoy += 1;
      }
    }
  });

  const active = inicio + actualizacion;
  const seguimiento = actualizacion;

  return {
    total: consolidated.length,
    active,
    inicio,
    actualizacion,
    seguimiento,
    finalizacion,
    finalizadosHoy,
  };
}

const SPANISH_MONTHS = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
];

function isValidMonthKey(value) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(value ?? '').trim());
}

function extractMonthFromDateString(raw) {
  const str = String(raw ?? '').trim();
  if (!str) return '';

  const isoMatch = str.match(/^(\d{4})-(0[1-9]|1[0-2])(?:-\d{2})?(?:[T\s].*)?$/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}`;
  }

  const dmyMatch = str.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]);
    const year = Number(dmyMatch[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const check = new Date(year, month - 1, day);
      if (
        check.getFullYear() === year &&
        check.getMonth() === month - 1 &&
        check.getDate() === day
      ) {
        return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
      }
    }
    return '';
  }

  return '';
}

/**
 * Formats a Date into local YYYY-MM-DD key.
 */
export function getLocalDateKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/**
 * Formats a Date into local YYYY-MM key.
 */
export function getLocalMonthKey(date = new Date()) {
  const safe = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  return `${safe.getFullYear()}-${String(safe.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * Extracts a canonical YYYY-MM month key from a record or cierre object.
 */
export function extractRecordMonthKey(record) {
  if (!record || typeof record !== 'object') {
    return '';
  }

  const fromFechaIso = extractMonthFromDateString(record.fechaIso);
  if (fromFechaIso) return fromFechaIso;

  const fromFecha = extractMonthFromDateString(record.fecha);
  if (fromFecha) return fromFecha;

  const tsRaw = String(record.timestamp ?? record.createdAt ?? '').trim();
  if (tsRaw) {
    const parsed = new Date(tsRaw);
    if (!Number.isNaN(parsed.getTime())) {
      return getLocalMonthKey(parsed);
    }
  }

  const fromFechaFinal = extractMonthFromDateString(record.fechaFinal);
  if (fromFechaFinal) return fromFechaFinal;

  return '';
}

/**
 * Formats a YYYY-MM key into a Spanish month label (e.g., "Diciembre 2026").
 */
export function formatMonthLabel(monthKey) {
  const clean = String(monthKey ?? '').trim();
  if (!isValidMonthKey(clean)) {
    return clean;
  }
  const [year, monthStr] = clean.split('-');
  const monthIdx = parseInt(monthStr, 10) - 1;
  const monthName = SPANISH_MONTHS[monthIdx];
  return monthName ? `${monthName} ${year}` : clean;
}

/**
 * Collects unique YYYY-MM month keys sorted newest-first, optionally ensuring the current month is included.
 */
export function getAvailableMonths(
  records = [],
  { nowDate = new Date(), includeCurrentMonth = true } = {}
) {
  const months = new Set();
  if (includeCurrentMonth) {
    months.add(getLocalMonthKey(nowDate));
  }
  (Array.isArray(records) ? records : []).forEach((record) => {
    const key = extractRecordMonthKey(record);
    if (isValidMonthKey(key)) {
      months.add(key);
    }
  });
  return Array.from(months).sort((a, b) => b.localeCompare(a));
}

/**
 * Filters records by canonical YYYY-MM month key, returning a shallow copy when monthKey is empty.
 */
export function filterRecordsByMonth(records = [], monthKey = '') {
  const list = Array.isArray(records) ? records : [];
  const clean = String(monthKey ?? '').trim();
  if (!clean) {
    return [...list];
  }
  return list.filter((record) => extractRecordMonthKey(record) === clean);
}

/**
 * Determines whether a finalized date group should render expanded (today open by default; other days collapsed by default).
 */
export function isDateGroupExpanded(
  dateKey,
  { today = getLocalDateKey(), openDates = new Set(), closedDates = new Set() } = {}
) {
  if (dateKey === today) {
    return !closedDates.has(dateKey);
  }
  return openDates.has(dateKey);
}

/**
 * Filters consolidated events by search text across key fields for ticket selection.
 */
export function filterTicketEvents(events, query = '') {
  const normalized = (query || '').trim().toLowerCase();
  if (!normalized) {
    return [...events];
  }
  return events.filter((ev) =>
    [
      ev.id,
      ev.tipoFalla,
      ev.olt,
      ev.ticket,
      ev.estado,
      ev.fecha,
      ev.observacion,
      ev.observacionInicial,
      ev.observacionActualizacion,
    ]
      .filter(Boolean)
      .some((field) => String(field).toLowerCase().includes(normalized))
  );
}

/**
 * Sorts events newest-first and applies status, period, and search query filters for ticket selection.
 */
export function prepareTicketEvents(
  events,
  { query = '', status = '', period = '', month = '', nowDate = new Date() } = {}
) {
  const startOfDay = (d) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const todayStart = startOfDay(nowDate);
  const sevenDaysAgo = todayStart - 6 * 86400000;

  let list = filterTicketEvents(events, query);

  const effectiveMonth = month || (isValidMonthKey(period) ? period : '');
  if (effectiveMonth) {
    list = filterRecordsByMonth(list, effectiveMonth);
  }

  if (status === 'ACTIVOS') {
    list = list.filter((ev) => ev.estado !== 'FINALIZACION');
  } else if (status) {
    list = list.filter((ev) => ev.estado === status);
  }

  if (period === 'today' || period === '7d') {
    const minDay = period === 'today' ? todayStart : sevenDaysAgo;
    list = list.filter((ev) => {
      const parsed = new Date(ev.timestamp);
      if (Number.isNaN(parsed.getTime())) return false;
      const dayTime = startOfDay(parsed);
      return dayTime >= minDay && dayTime <= todayStart;
    });
  }

  return [...list].sort((a, b) => {
    const tA = new Date(a.timestamp).getTime();
    const tB = new Date(b.timestamp).getTime();
    const validA = !Number.isNaN(tA);
    const validB = !Number.isNaN(tB);
    if (validA && validB && tB !== tA) {
      return tB - tA;
    }
    if (validA !== validB) {
      return validB ? 1 : -1;
    }
    return (parseInt(b.corr, 10) || 0) - (parseInt(a.corr, 10) || 0);
  });
}

function isDateOnDay(value, dayKey) {
  if (!value) return false;
  const str = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    return str === dayKey;
  }
  const parsed = new Date(str);
  if (Number.isNaN(parsed.getTime())) {
    return false;
  }
  return getLocalDateKey(parsed) === dayKey;
}

/**
 * Collects candidate events for "Cierre de jornada": all currently active events plus all events
 * created, updated, or finalized on the target local day, sorted active-first and newest-first.
 */
export function getCierreCandidateEvents({
  rows = [],
  consolidated = null,
  nowDate = new Date(),
} = {}) {
  const today = getLocalDateKey(nowDate);
  const events = Array.isArray(consolidated) ? consolidated : consolidateEvents(rows);

  const todayCorrs = new Set();
  (rows || []).forEach((row) => {
    const parts = (row.id || '').split('-');
    const corr = parts.length === 3 ? parts[2] : row.id;
    if (corr && (isDateOnDay(row.timestamp, today) || isDateOnDay(row.fecha, today))) {
      todayCorrs.add(corr);
    }
  });

  const candidates = events.filter((ev) => {
    if (ev.estado !== 'FINALIZACION') return true;
    if (todayCorrs.has(ev.corr)) return true;
    if (isDateOnDay(ev.fecha, today)) return true;
    if (ev.timestamp && !Number.isNaN(new Date(ev.timestamp).getTime())) {
      return isDateOnDay(ev.timestamp, today);
    }
    return isDateOnDay(ev.fechaFinal, today);
  });

  return [...candidates].sort((a, b) => {
    const aActive = a.estado !== 'FINALIZACION';
    const bActive = b.estado !== 'FINALIZACION';
    if (aActive !== bActive) {
      return aActive ? -1 : 1;
    }
    const tA = new Date(a.timestamp).getTime();
    const tB = new Date(b.timestamp).getTime();
    const validA = !Number.isNaN(tA);
    const validB = !Number.isNaN(tB);
    if (validA && validB && tB !== tA) {
      return tB - tA;
    }
    if (validA !== validB) {
      return validB ? 1 : -1;
    }
    return (parseInt(b.corr, 10) || 0) - (parseInt(a.corr, 10) || 0);
  });
}

const REQUIRED_EVENT_FIELDS = [
  { field: 'estado', label: 'Estado del evento' },
  { field: 'fecha', label: 'Fecha de inicio' },
  { field: 'hora', label: 'Hora de inicio' },
  { field: 'tipoFalla', label: 'Tipo de falla' },
  { field: 'olt', label: 'HUB / OLT' },
  { field: 'observacion', label: 'Observación' },
];

/**
 * Validates that all required fields for registering an event are non-empty.
 */
export function validateRequiredEventFields(fields = {}) {
  const missing = REQUIRED_EVENT_FIELDS.filter(
    ({ field }) => String(fields[field] ?? '').trim() === ''
  );

  let message = '';
  if (missing.length === 1) {
    message = `Falta completar: ${missing[0].label}`;
  } else if (missing.length > 1) {
    message = `Completa los campos obligatorios: ${missing.map((m) => m.label).join(', ')}`;
  }

  return {
    valid: missing.length === 0,
    missing,
    message,
  };
}

/**
 * Extracts a positive 7-digit zero-padded correlativo from an event ID or numeric string.
 */
export function extractCorrelativo(rawId) {
  const str = String(rawId ?? '').trim();
  if (!str) return '';
  const parts = str.split('-');
  const candidate = parts.length === 3 ? parts[2] : parts.length === 1 ? parts[0] : '';
  if (!/^\d+$/.test(candidate)) {
    return '';
  }
  const num = parseInt(candidate, 10);
  if (Number.isNaN(num) || num <= 0) {
    return '';
  }
  return String(num).padStart(7, '0');
}

/**
 * Formats an event ID using the canonical prefix for the given estado.
 */
export function formatEventId(estado, corr) {
  const padded = extractCorrelativo(corr);
  if (!padded) return '';
  if (estado === 'INICIO') return `EV-I-${padded}`;
  if (estado === 'FINALIZACION') return `EV-F-${padded}`;
  return `EV-A-${padded}`;
}

/**
 * Validates whether an update/finalization reference points to a valid existing consolidated event.
 */
export function validateExistingEventReference({
  estado = '',
  rawId = '',
  consolidated = [],
} = {}) {
  const trimmed = String(rawId ?? '').trim();
  if (!estado || estado === 'INICIO' || !trimmed) {
    return { valid: true, mode: 'new', corr: '', base: null, message: '' };
  }

  const corr = extractCorrelativo(trimmed);
  if (!corr) {
    return {
      valid: false,
      mode: 'invalid',
      corr: '',
      base: null,
      message:
        'ID de evento inválido. Usa el formato EV-I-0000001 o déjalo vacío para crear uno nuevo.',
    };
  }

  const base =
    consolidated.find((ev) => extractCorrelativo(ev.corr || ev.id) === corr) || null;
  if (!base) {
    return {
      valid: false,
      mode: 'not_found',
      corr,
      base: null,
      message: `No existe un evento con el ID ${trimmed}. Verifica el correlativo o usa Actualizar desde la lista.`,
    };
  }

  return { valid: true, mode: 'existing', corr, base, message: '' };
}

/**
 * Reconciles authoritative incoming server rows with unconfirmed local pending rows,
 * discarding phantom local rows whose ID was reassigned on the server or that expired.
 */
export function reconcileSyncedRows(
  existingRows = [],
  incomingRows = [],
  { pendingKeys = new Set(), maxPendingAgeMs = 120000, nowMs = Date.now() } = {}
) {
  const map = new Map();
  const incomingKeys = new Set();
  const incomingSubmissionKeys = new Set();

  incomingRows.forEach((row) => {
    const key = recordKey(row);
    map.set(key, row);
    incomingKeys.add(key);
    if (row.timestamp) {
      incomingSubmissionKeys.add(`${row.timestamp}|${row.estado || row.tipoRegistro || ''}`);
    }
  });

  const remainingPendingKeys = new Set();

  existingRows.forEach((row) => {
    const key = recordKey(row);
    if (!pendingKeys.has(key)) {
      return;
    }
    if (incomingKeys.has(key)) {
      return;
    }
    const subKey = row.timestamp
      ? `${row.timestamp}|${row.estado || row.tipoRegistro || ''}`
      : '';
    if (subKey && incomingSubmissionKeys.has(subKey)) {
      return;
    }
    const ts = Date.parse(row.timestamp);
    const isFresh = !Number.isNaN(ts) && nowMs - ts < maxPendingAgeMs;
    if (isFresh && !map.has(key)) {
      map.set(key, row);
      remainingPendingKeys.add(key);
    }
  });

  return {
    rows: Array.from(map.values()),
    remainingPendingKeys,
  };
}

const DEFAULT_OBSERVATIONS_BY_FAULT = {
  hubPower: {
    INICIO: 'Se presenta afectación eléctrica en el HUB',
    ACTUALIZACION: 'Continúa la afectación eléctrica en el HUB',
    FINALIZACION: 'Se restableció la energía eléctrica en el HUB',
  },
  sectorialPower: {
    INICIO: 'Se presenta afectación eléctrica en el sectorial',
    ACTUALIZACION: 'Continúa la afectación eléctrica en el sectorial',
    FINALIZACION: 'Se restableció la energía eléctrica en el sectorial',
  },
};

const ALL_DEFAULT_OBSERVATIONS = new Set(
  Object.values(DEFAULT_OBSERVATIONS_BY_FAULT).flatMap((byEstado) =>
    Object.values(byEstado)
  )
);

function resolveDefaultObservationCategory(tipoFalla) {
  const normalized = normalizeSearchText(tipoFalla);
  if (
    !normalized.includes('falla') ||
    (!normalized.includes('electrica') && !normalized.includes('energia'))
  ) {
    return '';
  }
  if (normalized.includes('hub')) {
    return 'hubPower';
  }
  if (normalized.includes('sectorial')) {
    return 'sectorialPower';
  }
  return '';
}

/**
 * Returns the default observation message for HUB/sectorial power-failure events by estado.
 */
export function getDefaultObservation(tipoFalla, estado) {
  const category = resolveDefaultObservationCategory(tipoFalla);
  if (!category) return '';
  const normalizedEstado = String(estado ?? '').trim().toUpperCase();
  return DEFAULT_OBSERVATIONS_BY_FAULT[category]?.[normalizedEstado] || '';
}

/**
 * Returns true when text matches one of the auto-populated default observation messages.
 */
export function isDefaultObservation(text) {
  return ALL_DEFAULT_OBSERVATIONS.has(String(text ?? '').trim());
}
