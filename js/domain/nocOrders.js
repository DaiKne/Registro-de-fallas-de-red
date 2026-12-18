import { normalizeSearchText } from './olt.js';

export const NOC_ALLOWED_GROUPS = [
  'Revisiones NOC',
  'Soporte nivel 1',
  'Soporte nivel 2',
  'NOC',
];

export const NOC_EXCLUDED_GROUPS = [
  'Operaciones',
  'Soporte NOC',
];

export const NOC_OBSERVATION_KEYWORDS = [
  'SOPORTE L1 Y L2 (NOC)',
];

export const NOC_EXPIRED_THRESHOLD_MINUTES = 15;
const FUTURE_CLOCK_SKEW_TOLERANCE_MS = 5 * 60_000;

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildGroupPattern(group) {
  const normalized = escapeRegex(normalizeSearchText(group));
  return new RegExp(`(?:^|[^a-z0-9])${normalized}(?:$|[^a-z0-9])`);
}

const ALLOWED_GROUP_PATTERNS = NOC_ALLOWED_GROUPS.map(buildGroupPattern);
const EXCLUDED_GROUP_PATTERNS = NOC_EXCLUDED_GROUPS.map(buildGroupPattern);
const EXCLUDED_TEXT_KEYWORDS = [normalizeSearchText('Soporte NOC')];
const NORMALIZED_OBS_KEYWORDS = NOC_OBSERVATION_KEYWORDS.map((kw) => normalizeSearchText(kw));

/**
 * Returns true when an order belongs to an allowed NOC work group or mentions allowed NOC keywords,
 * while excluding orders assigned to Operaciones or tagged as Soporte NOC.
 */
export function isNocRelevantOrder(order) {
  if (!order || typeof order !== 'object') return false;

  const normalizedGroup = normalizeSearchText(order.grupoTrabajo);
  if (normalizedGroup && EXCLUDED_GROUP_PATTERNS.some((re) => re.test(normalizedGroup))) {
    return false;
  }

  const normalizedObs = normalizeSearchText(order.observacion);
  const normalizedTipo = normalizeSearchText(order.tipoOrden);
  const normalizedDetalle = normalizeSearchText(order.detalleTipoOrden);
  if (
    EXCLUDED_TEXT_KEYWORDS.some(
      (kw) =>
        normalizedObs.includes(kw) ||
        normalizedTipo.includes(kw) ||
        normalizedDetalle.includes(kw)
    )
  ) {
    return false;
  }

  if (normalizedGroup && ALLOWED_GROUP_PATTERNS.some((re) => re.test(normalizedGroup))) {
    return true;
  }
  if (!normalizedObs) return false;
  return NORMALIZED_OBS_KEYWORDS.some((kw) => normalizedObs.includes(kw));
}

/**
 * Filters an order list to only orders relevant to the NOC scope.
 */
export function filterNocScopedOrders(orders = []) {
  const list = Array.isArray(orders) ? orders : [];
  return list.filter(isNocRelevantOrder);
}

function parseDateParts(rawDate) {
  const clean = String(rawDate ?? '').trim();
  if (!clean) return null;
  const dmy = clean.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  const ymd = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  let year;
  let month;
  let day;
  if (dmy) {
    day = Number(dmy[1]);
    month = Number(dmy[2]);
    year = Number(dmy[3]);
  } else if (ymd) {
    year = Number(ymd[1]);
    month = Number(ymd[2]);
    day = Number(ymd[3]);
  } else {
    return null;
  }

  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function parseTimeParts(rawTime) {
  const clean = String(rawTime ?? '').trim();
  if (!clean) return null;
  const match = clean.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([AaPp])\.?\s*[Mm]\.?)?$/);
  if (!match) return null;

  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = match[3] !== undefined ? Number(match[3]) : 0;
  const meridiem = match[4] ? match[4].toUpperCase() : '';

  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    if (meridiem === 'A') {
      hour = hour === 12 ? 0 : hour;
    } else {
      hour = hour === 12 ? 12 : hour + 12;
    }
  } else if (hour < 0 || hour > 23) {
    return null;
  }

  if (minute < 0 || minute > 59 || second < 0 || second > 59) {
    return null;
  }
  return { hour, minute, second };
}

function parseOrderDateMs(fecha) {
  const raw = String(fecha ?? '').trim();
  if (!raw) return -Infinity;
  const dmy = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:[T ].*)?$/);
  if (dmy) {
    const ms = Date.UTC(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]));
    return Number.isFinite(ms) ? ms : -Infinity;
  }
  const ymd = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/);
  if (ymd) {
    const ms = Date.UTC(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]));
    return Number.isFinite(ms) ? ms : -Infinity;
  }
  return -Infinity;
}

/**
 * Resolves an order's creation timestamp in epoch ms (Venezuela UTC-4 when parsed from fechaOrden + horaOrden).
 */
export function parseOrderCreationMs(order) {
  if (!order || typeof order !== 'object') return null;
  const createdAtRaw = String(order.createdAt ?? '').trim();
  if (createdAtRaw) {
    const parsedIso = Date.parse(createdAtRaw);
    if (Number.isFinite(parsedIso)) {
      return parsedIso;
    }
  }

  const dateRaw = String(order.fechaOrden ?? '').trim();
  if (!dateRaw) return null;

  let dateParts = null;
  let timeParts = null;
  const fullDmy = dateRaw.match(/^(\d{2}\/\d{2}\/\d{4})[T ](\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AaPp]\.?\s*[Mm]\.?)?)$/);
  const fullYmd = dateRaw.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AaPp]\.?\s*[Mm]\.?)?)$/);

  if (fullDmy) {
    dateParts = parseDateParts(fullDmy[1]);
    timeParts = parseTimeParts(fullDmy[2]);
  } else if (fullYmd) {
    dateParts = parseDateParts(fullYmd[1]);
    timeParts = parseTimeParts(fullYmd[2]);
  } else {
    dateParts = parseDateParts(dateRaw);
    timeParts = parseTimeParts(order.horaOrden);
  }

  if (!dateParts || !timeParts) return null;

  const createdMs =
    Date.UTC(
      dateParts.year,
      dateParts.month - 1,
      dateParts.day,
      timeParts.hour,
      timeParts.minute,
      timeParts.second
    ) +
    4 * 3600 * 1000;

  return Number.isFinite(createdMs) ? createdMs : null;
}

/**
 * Computes whole elapsed minutes from an order's creation timestamp to a reference query timestamp.
 */
export function computeRealElapsedMinutes(order, referenceNowMs = null) {
  const createdMs = parseOrderCreationMs(order);
  if (createdMs === null) return null;

  let refMs = NaN;
  if (typeof referenceNowMs === 'number') {
    refMs = referenceNowMs;
  } else if (typeof referenceNowMs === 'string' && referenceNowMs.trim() !== '') {
    refMs = Date.parse(referenceNowMs.trim());
  }
  if (!Number.isFinite(refMs)) return null;

  const diffMs = refMs - createdMs;
  if (diffMs >= 0) {
    return Math.floor(diffMs / 60000);
  }
  if (diffMs >= -FUTURE_CLOCK_SKEW_TOLERANCE_MS) {
    return 0;
  }
  return null;
}

/**
 * Parses an elapsed duration string into total minutes, returning null when empty or unparseable.
 */
export function parseElapsedMinutes(raw) {
  const clean = normalizeSearchText(raw);
  if (!clean) return null;

  const hhmm = clean.match(/^(\d{1,3}):(\d{2})(?::(\d{2}))?$/);
  if (hhmm) {
    const hours = Number(hhmm[1]);
    const minutes = Number(hhmm[2]);
    const seconds = hhmm[3] !== undefined ? Number(hhmm[3]) : 0;
    return hours * 60 + minutes + seconds / 60;
  }

  const unitRe =
    /(\d+(?:[.,]\d+)?)\s*(sem(?:ana)?s?|d(?:ia)?s?|h(?:oras?)?|min(?:utos?)?|m|seg(?:undos?)?)(?![a-z])/g;
  let total = 0;
  let matched = false;
  let match;
  while ((match = unitRe.exec(clean)) !== null) {
    matched = true;
    const value = Number(match[1].replace(',', '.'));
    if (!Number.isFinite(value)) continue;
    const unit = match[2];
    if (unit.startsWith('sem')) total += value * 10080;
    else if (unit.startsWith('d')) total += value * 1440;
    else if (unit.startsWith('h')) total += value * 60;
    else if (unit.startsWith('min') || unit === 'm') total += value;
    else if (unit.startsWith('seg')) total += value / 60;
  }
  if (matched) return total;

  if (/^\d+(?:[.,]\d+)?$/.test(clean)) {
    const numeric = Number(clean.replace(',', '.'));
    return Number.isFinite(numeric) ? numeric : null;
  }

  return null;
}

/**
 * Formats an elapsed duration string into whole minutes ("X min"), preserving unparseable strings.
 */
export function formatElapsedMinutes(raw) {
  const parsed = parseElapsedMinutes(raw);
  if (parsed === null) {
    return String(raw ?? '').trim();
  }
  return `${Math.max(0, Math.floor(parsed))} min`;
}

/**
 * Resolves the SLA bucket and Spanish label for an order using the 15-minute threshold.
 */
export function resolveNocOrderSla(
  order,
  { thresholdMinutes = NOC_EXPIRED_THRESHOLD_MINUTES, referenceNowMs = null } = {}
) {
  const realElapsed = computeRealElapsedMinutes(order, referenceNowMs);
  if (realElapsed !== null) {
    return realElapsed >= thresholdMinutes
      ? { sla: 'danger', slaLabel: 'Vencida' }
      : { sla: 'ok', slaLabel: 'Con tiempo' };
  }
  const elapsed = parseElapsedMinutes(order?.tiempoTranscurrido);
  if (elapsed !== null) {
    return Math.floor(elapsed) >= thresholdMinutes
      ? { sla: 'danger', slaLabel: 'Vencida' }
      : { sla: 'ok', slaLabel: 'Con tiempo' };
  }
  const rawSla = order?.sla;
  if (rawSla === 'danger') {
    return { sla: 'danger', slaLabel: 'Vencida' };
  }
  if (rawSla === 'ok' || rawSla === 'warning') {
    return { sla: 'ok', slaLabel: 'Con tiempo' };
  }
  return { sla: 'unknown', slaLabel: 'Sin indicador' };
}

/**
 * Normalizes an order's elapsed time (in minutes) and SLA indicator for NOC UI consumption.
 */
export function normalizeNocOrderForView(order = {}, { referenceNowMs = null } = {}) {
  const safeOrder = order && typeof order === 'object' ? order : {};
  const realMinutes = referenceNowMs !== null ? computeRealElapsedMinutes(safeOrder, referenceNowMs) : null;
  const tiempoTranscurrido =
    realMinutes !== null ? `${realMinutes} min` : formatElapsedMinutes(safeOrder.tiempoTranscurrido);
  const { sla, slaLabel } = resolveNocOrderSla(
    { ...safeOrder, tiempoTranscurrido },
    { referenceNowMs }
  );
  return {
    ...safeOrder,
    tiempoTranscurrido,
    sla,
    slaLabel,
  };
}

function extractOrderNumber(nroOrden) {
  const match = String(nroOrden ?? '').match(/(\d+)/);
  if (!match) return -Infinity;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) ? parsed : -Infinity;
}

/**
 * Sorts NOC orders from newest to oldest by creation timestamp/date, elapsed time, and order number.
 */
export function sortNocOrdersNewestFirst(orders = []) {
  const list = Array.isArray(orders) ? [...orders] : [];
  return list.sort((a, b) => {
    const createdA = parseOrderCreationMs(a);
    const createdB = parseOrderCreationMs(b);
    if (createdA !== null && createdB !== null && createdB !== createdA) {
      return createdB - createdA;
    }

    const dateDiff = parseOrderDateMs(b?.fechaOrden) - parseOrderDateMs(a?.fechaOrden);
    if (dateDiff !== 0 && !Number.isNaN(dateDiff)) return dateDiff;

    const elapsedA = parseElapsedMinutes(a?.tiempoTranscurrido) ?? Infinity;
    const elapsedB = parseElapsedMinutes(b?.tiempoTranscurrido) ?? Infinity;
    if (elapsedA !== elapsedB) return elapsedA - elapsedB;

    const numDiff = extractOrderNumber(b?.nroOrden) - extractOrderNumber(a?.nroOrden);
    if (numDiff !== 0 && !Number.isNaN(numDiff)) return numDiff;

    return String(b?.nroOrden || b?.idOrden || '').localeCompare(
      String(a?.nroOrden || a?.idOrden || ''),
      'es'
    );
  });
}

/**
 * Computes SLA distribution counts for a list of normalized SaePlus technical orders.
 */
export function computeNocOrderStats(orders = []) {
  const list = Array.isArray(orders) ? orders : [];
  const stats = {
    total: list.length,
    ok: 0,
    danger: 0,
    unknown: 0,
  };

  for (const order of list) {
    const { sla } = resolveNocOrderSla(order);
    if (sla === 'ok') stats.ok += 1;
    else if (sla === 'danger') stats.danger += 1;
    else stats.unknown += 1;
  }

  return stats;
}

/**
 * Extracts sorted, unique non-empty franchise and order type options from orders.
 */
export function extractNocFilterOptions(orders = []) {
  const list = Array.isArray(orders) ? orders : [];
  const franqSet = new Set();
  const tipoSet = new Set();

  for (const order of list) {
    const franq = String(order?.franquicia ?? '').trim();
    const tipo = String(order?.tipoOrden ?? '').trim();
    if (franq) franqSet.add(franq);
    if (tipo) tipoSet.add(tipo);
  }

  const sortEs = (a, b) => a.localeCompare(b, 'es');
  return {
    franquicias: Array.from(franqSet).sort(sortEs),
    tipos: Array.from(tipoSet).sort(sortEs),
  };
}

/**
 * Filters NOC orders by SLA bucket, franchise, order type, and accent-insensitive query.
 */
export function filterNocOrders(
  orders = [],
  { sla = '', franquicia = '', tipo = '', query = '' } = {}
) {
  const list = Array.isArray(orders) ? orders : [];
  const cleanSla = String(sla ?? '').trim();
  const cleanFranq = String(franquicia ?? '').trim();
  const cleanTipo = String(tipo ?? '').trim();
  const words = normalizeSearchText(query).split(' ').filter(Boolean);

  return list.filter((order) => {
    if (cleanSla && resolveNocOrderSla(order).sla !== cleanSla) return false;
    if (cleanFranq && String(order?.franquicia ?? '').trim() !== cleanFranq) return false;
    if (cleanTipo && String(order?.tipoOrden ?? '').trim() !== cleanTipo) return false;

    if (words.length > 0) {
      const haystack = normalizeSearchText(
        [
          order?.nroOrden,
          order?.nroContrato,
          order?.cliente,
          order?.tipoOrden,
          order?.detalleTipoOrden,
          order?.observacion,
          order?.franquicia,
          order?.ciudad,
          order?.sector,
          order?.grupoTrabajo,
          order?.razon,
          order?.statusOrden,
        ].join(' ')
      );
      if (!words.every((w) => haystack.includes(w))) {
        return false;
      }
    }

    return true;
  });
}

/**
 * Formats a plain-text summary of a SaePlus order suitable for clipboard sharing.
 */
export function formatNocOrderSummary(rawOrder = {}) {
  const order = normalizeNocOrderForView(rawOrder);
  const location = [order.franquicia, order.ciudad, order.sector]
    .map((v) => String(v ?? '').trim())
    .filter(Boolean)
    .join(' · ');

  const lines = [
    `Orden: ${order.nroOrden || '—'} | Abonado: ${order.nroContrato || '—'}`,
    `Cliente: ${order.cliente || '—'}`,
    `Estado: ${order.statusOrden || '—'} | SLA: ${order.slaLabel || '—'}`,
    `Tipo: ${[order.tipoOrden, order.detalleTipoOrden].filter(Boolean).join(' · ') || '—'}`,
    `Ubicación: ${location || '—'}`,
  ];

  if (order.grupoTrabajo) {
    lines.push(`Grupo de trabajo: ${order.grupoTrabajo}`);
  }
  if (order.fechaOrden || order.horaOrden || order.fechaCompromiso) {
    const creacionLabel = order.fechaOrden
      ? `${order.fechaOrden}${order.horaOrden ? ` ${order.horaOrden}` : ''}`
      : order.horaOrden || '—';
    lines.push(
      `Fechas: Creación ${creacionLabel} | Compromiso ${order.fechaCompromiso || '—'}`
    );
  }
  if (order.tiempoAtencion || order.tiempoTranscurrido) {
    lines.push(
      `Tiempos: Atención ${order.tiempoAtencion || '—'} | Transcurrido ${order.tiempoTranscurrido || '—'}`
    );
  }
  if (order.razon) {
    lines.push(`Razón: ${order.razon}`);
  }
  if (order.observacion) {
    lines.push(`Observación: ${order.observacion}`);
  }

  return lines.join('\n');
}
