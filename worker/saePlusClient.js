import { createHash } from 'node:crypto';
import { HttpError } from './errors.js';
import { isNocRelevantOrder } from '../js/domain/nocOrders.js';

const DEFAULT_BASE_URL = 'https://fibextelecom.saeplus.com';
const DEFAULT_EMPRESA = 'wave';
const DEFAULT_SESSION_TTL_MS = 1200_000;
const DEFAULT_CAMPOS_TTL_MS = 600_000;
const DEFAULT_CACHE_TTL_MS = 45_000;
const DEFAULT_USERS_TTL_MS = 3_600_000;
const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_LENGTH = 500;
const DEFAULT_MAX_ENRICH_PER_FETCH = 25;
const CREATION_CACHE_MAX_SIZE = 500;
const FUTURE_CLOCK_SKEW_TOLERANCE_MS = 5 * 60_000;

const ALLOWED_PATHS = new Set([
  '/',
  '/Seguridad/cargador.php',
  '/controlador.php',
  '/controlador_datatable.php',
]);

const ALLOWED_CONTROLADOR_ACTIONS = new Set([
  'Seguridad.iniciar_sesion',
  'Seguridad.session_activa',
  'ordenes_tecnicos.cargar_campos_listado',
  'ordenes_tecnicos.buscar_id_ordenes_tecnicos',
  'filtro.verUsuarios',
]);

const ALLOWED_DATATABLE_ACTIONS = new Set([
  'ordenes_tecnicos.LitsdoAsiganrImprimirOrden_new',
]);

const SLA_COLOR_MAP = {
  '#A9D86E': { code: 'ok', label: 'Con tiempo' },
  '#FCB322': { code: 'ok', label: 'Con tiempo' },
  '#FF6C60': { code: 'danger', label: 'Vencida' },
};

export const SAE_EXPIRED_THRESHOLD_MINUTES = 15;

const clientCache = new Map();

function md5Hex(text) {
  return createHash('md5').update(String(text)).digest('hex');
}

function sha1Hex(text) {
  return createHash('sha1').update(String(text)).digest('hex');
}

function cleanStr(val) {
  if (val === null || val === undefined) return '';
  return String(val).trim();
}

function extractSetCookieHeaders(headers) {
  if (!headers) return [];
  if (typeof headers.getSetCookie === 'function') {
    const list = headers.getSetCookie();
    if (Array.isArray(list)) return list;
  }
  const single = typeof headers.get === 'function' ? headers.get('set-cookie') : null;
  if (!single) return [];
  return String(single).split(/,(?=[^;,\s]+=)/);
}

function absorbCookies(jar, response) {
  for (const raw of extractSetCookieHeaders(response?.headers)) {
    const [pair] = String(raw).split(';');
    if (!pair || !pair.includes('=')) continue;
    const idx = pair.indexOf('=');
    const name = pair.slice(0, idx).trim();
    if (!name) continue;
    jar.set(name, pair.slice(idx + 1).trim());
  }
}

function serializeCookies(jar) {
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

/**
 * Parses SaePlus raw HTML color indicator into a normalized SLA enum without retaining HTML.
 */
export function parseSlaFromColor(colorHtml) {
  const raw = cleanStr(colorHtml);
  if (!raw) {
    return { code: 'unknown', label: 'Sin indicador' };
  }
  const match = raw.match(/color\s*:\s*(#[0-9a-f]{6})\b/i);
  if (!match) {
    return { code: 'unknown', label: 'Sin indicador' };
  }
  const hex = match[1].toUpperCase();
  return SLA_COLOR_MAP[hex] || { code: 'unknown', label: 'Sin indicador' };
}

function normalizeElapsedText(raw) {
  return cleanStr(raw)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function parseElapsedMinutesFromText(raw) {
  const clean = normalizeElapsedText(raw);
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
  if (matched) {
    return total;
  }

  if (/^\d+(?:[.,]\d+)?$/.test(clean)) {
    const numeric = Number(clean.replace(',', '.'));
    return Number.isFinite(numeric) ? numeric : null;
  }

  return null;
}

function parseTimeParts(rawTime) {
  const clean = cleanStr(rawTime);
  if (!clean) return null;
  const match = clean.match(/^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:\s*([AaPp])\.?\s*[Mm]\.?)?$/);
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

function parseDateParts(rawDate) {
  const clean = cleanStr(rawDate);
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

function pad2(value) {
  return String(value).padStart(2, '0');
}

/**
 * Parses an order's creation date and time (America/Caracas, UTC-4) into epoch ms, ISO UTC, and 24h HH:MM:SS.
 */
export function parseOrderCreationTimestamp(fechaOrden, horaOrden = '') {
  const dateRaw = cleanStr(fechaOrden);
  if (!dateRaw) return null;

  let dateParts = null;
  let timeParts = null;

  const fullDmy = dateRaw.match(/^(\d{2}\/\d{2}\/\d{4})[T ](\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:\s*[AaPp]\.?\s*[Mm]\.?)?)$/);
  const fullYmd = dateRaw.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:\s*[AaPp]\.?\s*[Mm]\.?)?)$/);

  if (fullDmy) {
    dateParts = parseDateParts(fullDmy[1]);
    timeParts = parseTimeParts(fullDmy[2]);
  } else if (fullYmd) {
    dateParts = parseDateParts(fullYmd[1]);
    timeParts = parseTimeParts(fullYmd[2]);
  } else {
    dateParts = parseDateParts(dateRaw);
    timeParts = parseTimeParts(horaOrden);
  }

  if (!dateParts || !timeParts) return null;

  const createdAtMs =
    Date.UTC(
      dateParts.year,
      dateParts.month - 1,
      dateParts.day,
      timeParts.hour,
      timeParts.minute,
      timeParts.second
    ) +
    4 * 3600 * 1000;

  if (!Number.isFinite(createdAtMs)) return null;

  return {
    createdAtMs,
    createdAtIso: new Date(createdAtMs).toISOString(),
    horaOrden: `${pad2(timeParts.hour)}:${pad2(timeParts.minute)}:${pad2(timeParts.second)}`,
  };
}

function computeElapsedMinutesFromTimestamp(createdAtMs, nowMs) {
  if (!Number.isFinite(createdAtMs) || !Number.isFinite(nowMs)) return null;
  const diffMs = nowMs - createdAtMs;
  if (diffMs >= 0) {
    return Math.floor(diffMs / 60000);
  }
  if (diffMs >= -FUTURE_CLOCK_SKEW_TOLERANCE_MS) {
    return 0;
  }
  return null;
}

function resolveElapsedAndSla(rawRow, colorSla, nowMs = Date.now()) {
  const rawElapsed = cleanStr(rawRow.tiempo_transcurrido);
  const rawHora = cleanStr(rawRow.hora_emi || rawRow.hora_orden || rawRow.hora_creacion);
  const creation = parseOrderCreationTimestamp(rawRow.fecha_orden, rawHora);
  const fromCreation = creation
    ? computeElapsedMinutesFromTimestamp(creation.createdAtMs, nowMs)
    : null;

  if (fromCreation !== null) {
    const slaInfo =
      fromCreation >= SAE_EXPIRED_THRESHOLD_MINUTES
        ? { code: 'danger', label: 'Vencida' }
        : { code: 'ok', label: 'Con tiempo' };
    return {
      tiempoTranscurrido: `${fromCreation} min`,
      sla: slaInfo.code,
      slaLabel: slaInfo.label,
      horaOrden: creation.horaOrden,
      createdAt: creation.createdAtIso,
    };
  }

  const parsed = parseElapsedMinutesFromText(rawElapsed);
  if (parsed !== null) {
    const wholeMinutes = Math.max(0, Math.floor(parsed));
    const slaInfo =
      wholeMinutes >= SAE_EXPIRED_THRESHOLD_MINUTES
        ? { code: 'danger', label: 'Vencida' }
        : { code: 'ok', label: 'Con tiempo' };
    return {
      tiempoTranscurrido: `${wholeMinutes} min`,
      sla: slaInfo.code,
      slaLabel: slaInfo.label,
      horaOrden: creation?.horaOrden || '',
      createdAt: creation?.createdAtIso || '',
    };
  }

  return {
    tiempoTranscurrido: rawElapsed,
    sla: colorSla.code,
    slaLabel: colorSla.label,
    horaOrden: creation?.horaOrden || '',
    createdAt: creation?.createdAtIso || '',
  };
}

function recalculateOrderElapsed(order, nowMs) {
  if (!order || typeof order !== 'object' || !order.createdAt) return order;
  const createdAtMs = Date.parse(order.createdAt);
  const minutes = computeElapsedMinutesFromTimestamp(createdAtMs, nowMs);
  if (minutes === null) return order;

  const isExpired = minutes >= SAE_EXPIRED_THRESHOLD_MINUTES;
  return {
    ...order,
    tiempoTranscurrido: `${minutes} min`,
    sla: isExpired ? 'danger' : 'ok',
    slaLabel: isExpired ? 'Vencida' : 'Con tiempo',
  };
}

function recalculateSnapshotAt(snapshot, nowMs) {
  if (!snapshot || typeof snapshot !== 'object') return snapshot;
  const orders = Array.isArray(snapshot.orders)
    ? snapshot.orders.map((order) => recalculateOrderElapsed(order, nowMs))
    : [];
  return {
    ...snapshot,
    orders,
    queriedAt: new Date(nowMs).toISOString(),
  };
}

function stripFractionalSeconds(rawTime) {
  const clean = cleanStr(rawTime);
  if (!clean) return '';
  return clean.replace(/^(\d{1,2}:\d{2}:\d{2})\.\d+(.*)$/, '$1$2');
}

/**
 * Normalizes a raw SaePlus order detail record from `ordenes_tecnicos.buscar_id_ordenes_tecnicos`.
 */
export function normalizeSaeOrderDetail(raw) {
  const row = raw && typeof raw === 'object' ? raw : {};
  const cliente = [cleanStr(row.nombrecli), cleanStr(row.apellidocli)]
    .filter(Boolean)
    .join(' ');
  const fechaFinal = cleanStr(row.fecha_final || row.fecha_cierre);

  return {
    idOrden: cleanStr(row.id_orden),
    nroOrden: cleanStr(row.nro_orden),
    nroContrato: cleanStr(row.nro_contrato),
    cliente: cliente || cleanStr(row.cliente),
    statusOrden: cleanStr(row.status_orden).toUpperCase(),
    tipoOrden: cleanStr(row.nombre_tipo_orden),
    detalleTipoOrden: cleanStr(row.nombre_det_orden),
    grupoTrabajo: cleanStr(row.nombre_grupo),
    franquicia: cleanStr(row.nombre_franq),
    ciudad: cleanStr(row.nombre_ciudad),
    sector: cleanStr(row.nombre_sector),
    observacion: cleanStr(row.detalle_orden),
    comentarioFinalizacion: cleanStr(row.comentario_orden),
    fechaOrden: cleanStr(row.fecha_orden),
    horaEmi: stripFractionalSeconds(row.hora_emi || row.hora_orden || row.hora_creacion),
    fechaFinal,
    horaFin: stripFractionalSeconds(row.hora_fin),
    fechaCanc: cleanStr(row.fecha_canc),
    loginEmi: cleanStr(row.login_emi).toUpperCase(),
    loginImp: cleanStr(row.login_imp).toUpperCase(),
    loginFin: cleanStr(row.login_fin).toUpperCase(),
  };
}

/**
 * Normalizes a raw SaePlus datatable row into a safe, PII-sanitized-structure DTO (no raw HTML).
 */
export function normalizeSaeOrder(raw, nowMs = Date.now()) {
  const row = raw && typeof raw === 'object' ? raw : {};
  const colorSla = parseSlaFromColor(row.color);
  const { tiempoTranscurrido, sla, slaLabel, horaOrden, createdAt } = resolveElapsedAndSla(
    row,
    colorSla,
    nowMs
  );

  return {
    idOrden: cleanStr(row.id_orden),
    nroOrden: cleanStr(row.nro_orden),
    nroContrato: cleanStr(row.nro_contrato),
    cliente: cleanStr(row.cliente),
    statusOrden: cleanStr(row.status_orden),
    tipoOrden: cleanStr(row.nombre_tipo_orden),
    detalleTipoOrden: cleanStr(row.nombre_det_orden),
    fechaOrden: cleanStr(row.fecha_orden),
    horaOrden,
    createdAt,
    fechaCompromiso: cleanStr(row.fecha_compromiso),
    observacion: cleanStr(row.detalle_orden),
    franquicia: cleanStr(row.nombre_franq),
    ciudad: cleanStr(row.nombre_ciudad),
    sector: cleanStr(row.nombre_sector),
    grupoTrabajo: cleanStr(row.nombre_grupo),
    razon: cleanStr(row.nombre_razon),
    tiempoAtencion: cleanStr(row.tiempo_atencion),
    tiempoTranscurrido,
    sla,
    slaLabel,
    hasRejections: cleanStr(row.histrech).toLowerCase() === 't',
  };
}

function logEvent(level, payload) {
  const line = JSON.stringify({ level, scope: 'saeplus', ...payload });
  if (level === 'error') {
    console.error(line);
  } else {
    console.log(line);
  }
}

/**
 * Creates a read-only, single-flight SaePlus client with in-memory cookie jar and snapshot cache.
 */
export function createSaePlusClient(options = {}) {
  const baseUrl = cleanStr(options.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const empresa = cleanStr(options.empresa || DEFAULT_EMPRESA);
  const user = cleanStr(options.user);
  const password = String(options.password ?? '');
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const now = options.now || (() => Date.now());
  const sessionTtlMs = Number(options.sessionTtlMs) || DEFAULT_SESSION_TTL_MS;
  const camposTtlMs = Number(options.camposTtlMs) || DEFAULT_CAMPOS_TTL_MS;
  const cacheTtlMs = Number(options.cacheTtlMs) || DEFAULT_CACHE_TTL_MS;
  const usersTtlMs = Number(options.usersTtlMs) || DEFAULT_USERS_TTL_MS;
  const timeoutMs = Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS;
  const maxLength = Number(options.maxLength) || DEFAULT_MAX_LENGTH;
  const maxEnrichPerFetch =
    options.maxEnrichPerFetch !== undefined
      ? Math.max(0, Number(options.maxEnrichPerFetch) || 0)
      : DEFAULT_MAX_ENRICH_PER_FETCH;

  const sharedCookies = new Map();
  const creationCache = new Map();
  let authenticatedAt = 0;
  let lastActivityAt = 0;
  let cachedCampos = null;
  let cachedCamposAt = 0;
  let cachedUsersMap = null;
  let cachedUsersAt = 0;
  let snapshotCache = null;
  let snapshotAt = 0;

  function createCallSession() {
    return {
      jar: new Map(sharedCookies),
      authenticatedAt,
      lastActivityAt,
    };
  }

  function clearCallSession(session) {
    session.jar.clear();
    session.authenticatedAt = 0;
    session.lastActivityAt = 0;
  }

  function invalidateSharedSession() {
    sharedCookies.clear();
    authenticatedAt = 0;
    lastActivityAt = 0;
  }

  function commitCallSession(session) {
    sharedCookies.clear();
    for (const [k, v] of session.jar.entries()) {
      sharedCookies.set(k, v);
    }
    authenticatedAt = session.authenticatedAt;
    lastActivityAt = session.lastActivityAt;
  }

  function clearState() {
    invalidateSharedSession();
    creationCache.clear();
    cachedCampos = null;
    cachedCamposAt = 0;
    cachedUsersMap = null;
    cachedUsersAt = 0;
    snapshotCache = null;
    snapshotAt = 0;
  }

  async function rawRequest(path, { method = 'GET', form = null, session } = {}) {
    if (!ALLOWED_PATHS.has(path)) {
      throw new HttpError(500, 'Ruta SaePlus no autorizada', 'SAE_ALLOWLIST_ERROR');
    }

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    const headers = {
      Referer: `${baseUrl}/`,
    };
    const cookieStr = serializeCookies(session.jar);
    if (cookieStr) {
      headers.Cookie = cookieStr;
    }

    const init = {
      method,
      headers,
      ...(controller ? { signal: controller.signal } : {}),
    };

    if (method === 'POST') {
      headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
      headers['X-Requested-With'] = 'XMLHttpRequest';
      if (session.jar.has('XSRF-TOKEN')) {
        headers['X-CSRF-Token'] = session.jar.get('XSRF-TOKEN');
      }
      init.body = new URLSearchParams(form || {}).toString();
    }

    try {
      const response = await fetchImpl(`${baseUrl}${path}`, init);
      absorbCookies(session.jar, response);
      return response;
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw new HttpError(504, 'Tiempo de espera agotado al consultar SaePlus', 'SAE_UPSTREAM_ERROR');
      }
      throw new HttpError(502, 'Error de conexión con SaePlus', 'SAE_UPSTREAM_ERROR');
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  async function parseJsonContract(response, actionLabel) {
    let text = '';
    if (typeof response.text === 'function') {
      text = await response.text();
    } else if (typeof response.json === 'function') {
      const parsed = await response.json();
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new HttpError(502, 'SaePlus devolvió una respuesta inesperada', 'SAE_CONTRACT_ERROR');
      }
      return parsed;
    }

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      logEvent('error', { action: actionLabel, status: response?.status ?? 0, ok: false, code: 'SAE_CONTRACT_ERROR' });
      throw new HttpError(502, 'SaePlus devolvió una respuesta inesperada', 'SAE_CONTRACT_ERROR');
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new HttpError(502, 'SaePlus devolvió una respuesta inesperada', 'SAE_CONTRACT_ERROR');
    }
    return parsed;
  }

  function isSessionRejected(status, body) {
    return (
      body?.retorno === false ||
      status === 401 ||
      status === 403 ||
      Number(body?.code) === 401 ||
      Number(body?.code) === 403
    );
  }

  function isDatatableError(status, body) {
    return (
      isSessionRejected(status, body) ||
      body?.success === false ||
      (typeof body?.error === 'string' && body.error.trim() !== '')
    );
  }

  async function callControladorWithStatus(clase, accion, datos, session) {
    const key = `${clase}.${accion}`;
    if (!ALLOWED_CONTROLADOR_ACTIONS.has(key)) {
      throw new HttpError(500, 'Acción SaePlus no autorizada', 'SAE_ALLOWLIST_ERROR');
    }
    const startedAt = now();
    const res = await rawRequest('/controlador.php', {
      method: 'POST',
      form: {
        parametros: JSON.stringify([{ clase, accion, datos }]),
      },
      session,
    });
    const status = Number(res?.status ?? 200);
    const ok = Boolean(res?.ok);
    const body = await parseJsonContract(res, key);
    logEvent('info', {
      action: key,
      status,
      ok: ok && Boolean(body.success),
      durationMs: Math.max(0, now() - startedAt),
    });
    if (ok && key !== 'Seguridad.iniciar_sesion' && body.success && body.retorno !== false) {
      session.lastActivityAt = now();
    }
    return { status, ok, body };
  }

  async function callControlador(clase, accion, datos, session) {
    const { body } = await callControladorWithStatus(clase, accion, datos, session);
    return body;
  }

  async function callDatatableWithStatus(clase, accion, payload, session) {
    const key = `${clase}.${accion}`;
    if (!ALLOWED_DATATABLE_ACTIONS.has(key)) {
      throw new HttpError(500, 'Acción datatable SaePlus no autorizada', 'SAE_ALLOWLIST_ERROR');
    }
    const startedAt = now();
    const res = await rawRequest('/controlador_datatable.php', {
      method: 'POST',
      form: {
        datos: JSON.stringify({ clase, accion, ...payload }),
      },
      session,
    });
    const status = Number(res?.status ?? 200);
    const ok = Boolean(res?.ok);
    const body = await parseJsonContract(res, key);
    const validData = ok && !isDatatableError(status, body) && Array.isArray(body.data);
    logEvent('info', {
      action: key,
      status,
      ok: validData,
      count: validData ? body.data.length : 0,
      durationMs: Math.max(0, now() - startedAt),
    });
    if (validData) {
      session.lastActivityAt = now();
    }
    return { status, ok, body };
  }

  async function login(session) {
    clearCallSession(session);
    invalidateSharedSession();
    const resInit = await rawRequest('/', { method: 'GET', session });
    if (!resInit?.ok) {
      throw new HttpError(502, 'SaePlus no está disponible en este momento', 'SAE_UPSTREAM_ERROR');
    }
    if (!session.jar.has('PHPSESSID')) {
      throw new HttpError(502, 'SaePlus no devolvió cookie de sesión', 'SAE_CONTRACT_ERROR');
    }

    const resCargador = await rawRequest('/Seguridad/cargador.php', {
      method: 'POST',
      form: {
        'data[accion]': 'cargar_formulario',
        'data[form]': 'login',
      },
      session,
    });
    if (!resCargador?.ok) {
      throw new HttpError(502, 'Error al cargar formulario de acceso en SaePlus', 'SAE_UPSTREAM_ERROR');
    }

    const md5Pass = md5Hex(password);
    const sha1Md5Pass = sha1Hex(md5Pass);

    const loginRes = await callControlador(
      'Seguridad',
      'iniciar_sesion',
      {
        login: user.toUpperCase(),
        remember_usuario: 'NO',
        remember_password: 'NO',
        empresa,
        pass_key: sha1Md5Pass,
        v_key: '',
        hab_dos_pasos: false,
        code_pass: '',
        key_to_sms: md5Pass,
        pass_key2: '',
        csrf_token: session.jar.get('XSRF-TOKEN') || '',
      },
      session
    );

    if (!loginRes.success || !session.jar.has('id_dispositivo')) {
      clearCallSession(session);
      invalidateSharedSession();
      throw new HttpError(
        502,
        'No se pudo autenticar en SaePlus con las credenciales configuradas',
        'SAE_AUTH_ERROR'
      );
    }

    session.authenticatedAt = now();
    session.lastActivityAt = session.authenticatedAt;
    commitCallSession(session);
  }

  function hasActiveSession(session) {
    const latestActivity = Math.max(session.authenticatedAt, session.lastActivityAt);
    return (
      session.authenticatedAt > 0 &&
      session.jar.has('PHPSESSID') &&
      session.jar.has('id_dispositivo') &&
      now() - latestActivity < sessionTtlMs
    );
  }

  async function ensureSession(session) {
    if (!hasActiveSession(session)) {
      await login(session);
    }
  }

  async function withSessionRetry(operation, session) {
    await ensureSession(session);
    const first = await operation();
    if (first.expired) {
      clearCallSession(session);
      invalidateSharedSession();
      cachedCampos = null;
      cachedCamposAt = 0;
      await login(session);
      const second = await operation();
      if (second.expired) {
        clearCallSession(session);
        invalidateSharedSession();
        cachedCampos = null;
        cachedCamposAt = 0;
        throw new HttpError(502, 'La sesión de SaePlus expiró', 'SAE_AUTH_ERROR');
      }
      commitCallSession(session);
      return second.value;
    }
    commitCallSession(session);
    return first.value;
  }

  async function fetchColumnDefsFromApi(session) {
    const cols = await withSessionRetry(async () => {
      const { status, body } = await callControladorWithStatus(
        'ordenes_tecnicos',
        'cargar_campos_listado',
        { reporte: 'ASIGNAR_IMPRIMIR_ORDEN' },
        session
      );
      if (isSessionRejected(status, body)) {
        return { expired: true, value: null };
      }
      if (!body.success || !Array.isArray(body.retorno)) {
        clearCallSession(session);
        invalidateSharedSession();
        throw new HttpError(502, 'Error al consultar columnas de SaePlus', 'SAE_CONTRACT_ERROR');
      }
      return {
        expired: false,
        value: body.retorno
          .filter((c) => c && c.mostrar === 't' && c.data)
          .map((c) => ({
            data: String(c.data),
            sql: c.sql ?? '',
            tabla: c.tabla_campo ?? c.tabla ?? undefined,
          })),
      };
    }, session);

    if (cols.length > 0) {
      cachedCampos = cols;
      cachedCamposAt = now();
    }
    return cols;
  }

  async function loadColumnDefs(session) {
    if (cachedCampos && cachedCampos.length > 0 && now() - cachedCamposAt < camposTtlMs) {
      return cachedCampos;
    }
    return fetchColumnDefsFromApi(session);
  }

  function pruneCreationCache(activeIds) {
    if (creationCache.size <= CREATION_CACHE_MAX_SIZE) return;
    for (const key of creationCache.keys()) {
      if (!activeIds.has(key)) {
        creationCache.delete(key);
        if (creationCache.size <= CREATION_CACHE_MAX_SIZE) return;
      }
    }
    while (creationCache.size > CREATION_CACHE_MAX_SIZE) {
      const oldestKey = creationCache.keys().next().value;
      if (oldestKey === undefined) break;
      creationCache.delete(oldestKey);
    }
  }

  async function enrichRowsWithCreationTime(rows, session) {
    const list = Array.isArray(rows) ? rows : [];
    const activeIds = new Set();
    const enriched = list.map((row) => {
      if (!row || typeof row !== 'object') return row;
      const idOrden = cleanStr(row.id_orden);
      if (idOrden) activeIds.add(idOrden);
      return { ...row };
    });

    const candidates = [];
    for (let idx = 0; idx < enriched.length; idx += 1) {
      const row = enriched[idx];
      if (!row || typeof row !== 'object') continue;
      const inlineHora = cleanStr(row.hora_emi || row.hora_orden || row.hora_creacion);
      if (parseOrderCreationTimestamp(row.fecha_orden, inlineHora) !== null) {
        continue;
      }

      const idOrden = cleanStr(row.id_orden);
      if (!idOrden) continue;

      const cached = creationCache.get(idOrden);
      if (cached) {
        row.hora_emi = cached.horaEmi;
        if (!cleanStr(row.fecha_orden) && cached.fechaOrden) {
          row.fecha_orden = cached.fechaOrden;
        }
        continue;
      }

      if (
        isNocRelevantOrder({
          grupoTrabajo: row.nombre_grupo,
          observacion: row.detalle_orden,
          tipoOrden: row.nombre_tipo_orden,
          detalleTipoOrden: row.nombre_det_orden,
        })
      ) {
        candidates.push(row);
      }
    }

    if (candidates.length > 0 && maxEnrichPerFetch > 0) {
      candidates.sort((a, b) => {
        const da = parseDateParts(a.fecha_orden);
        const db = parseDateParts(b.fecha_orden);
        const ma = da ? Date.UTC(da.year, da.month - 1, da.day) : -Infinity;
        const mb = db ? Date.UTC(db.year, db.month - 1, db.day) : -Infinity;
        return mb - ma;
      });

      const toEnrich = candidates.slice(0, maxEnrichPerFetch);
      for (const row of toEnrich) {
        const idOrden = cleanStr(row.id_orden);
        if (!idOrden) continue;
        try {
          const { status, ok, body } = await callControladorWithStatus(
            'ordenes_tecnicos',
            'buscar_id_ordenes_tecnicos',
            { id_orden: idOrden },
            session
          );
          if (isSessionRejected(status, body)) {
            break;
          }
          if (ok && body?.success && Array.isArray(body.retorno) && body.retorno[0]) {
            const detail = body.retorno[0];
            const horaEmi = cleanStr(detail.hora_emi || detail.hora_orden);
            const fechaOrd = cleanStr(detail.fecha_orden || row.fecha_orden);
            if (horaEmi) {
              creationCache.set(idOrden, { fechaOrden: fechaOrd, horaEmi });
              row.hora_emi = horaEmi;
              if (!cleanStr(row.fecha_orden) && fechaOrd) {
                row.fecha_orden = fechaOrd;
              }
            }
          }
        } catch (err) {
          logEvent('warn', {
            action: 'ordenes_tecnicos.buscar_id_ordenes_tecnicos',
            ok: false,
            code: err?.code || 'SAE_ENRICH_ERROR',
          });
        }
      }
    }

    pruneCreationCache(activeIds);
    return enriched;
  }

  async function fetchFreshOrders(session) {
    const dtBody = await withSessionRetry(async () => {
      const datosTablaC = await loadColumnDefs(session);
      const { status, body } = await callDatatableWithStatus(
        'ordenes_tecnicos',
        'LitsdoAsiganrImprimirOrden_new',
        {
          tipo_fecha: 'ORDEN',
          desde: '',
          hasta: '',
          id_tipo_orden: '',
          id_det_orden: '',
          id_gt: '',
          id_franq: '',
          id_ciudad: '',
          id_sector: '',
          observacion: '',
          nro_orden: '',
          id_contrato: '',
          datos_tabla_c: datosTablaC,
          draw: 1,
          start: 0,
          length: maxLength,
          search: { value: '', regex: false },
          order: [],
          columns: [],
        },
        session
      );

      if (isDatatableError(status, body)) {
        return { expired: true, value: null };
      }
      if (!Array.isArray(body.data)) {
        clearCallSession(session);
        invalidateSharedSession();
        throw new HttpError(502, 'SaePlus devolvió un listado inválido de órdenes', 'SAE_CONTRACT_ERROR');
      }
      return { expired: false, value: body };
    }, session);

    const enrichedRows = await enrichRowsWithCreationTime(dtBody.data, session);
    commitCallSession(session);
    const queryNow = now();
    const orders = enrichedRows.map((row) => normalizeSaeOrder(row, queryNow));
    const parsedTotal = Number(dtBody.recordsTotal);
    const parsedFiltered = Number(dtBody.recordsFiltered);
    const totalCount = Math.max(
      orders.length,
      Number.isFinite(parsedTotal) ? parsedTotal : 0,
      Number.isFinite(parsedFiltered) ? parsedFiltered : 0
    );
    const queryIso = new Date(queryNow).toISOString();
    const snapshot = {
      orders,
      totalCount,
      returnedCount: orders.length,
      truncated: totalCount > orders.length,
      fetchedAt: queryIso,
      queriedAt: queryIso,
    };

    snapshotCache = snapshot;
    snapshotAt = queryNow;
    return { ...snapshot, fromCache: false };
  }

  async function fetchAsignarImprimirOrdenes({ forceRefresh = false } = {}) {
    if (!user || !password) {
      throw new HttpError(
        503,
        'Credenciales de SaePlus no configuradas en el servidor',
        'SAE_NOT_CONFIGURED'
      );
    }

    const requestNow = now();
    if (!forceRefresh && snapshotCache && requestNow - snapshotAt < cacheTtlMs) {
      return { ...recalculateSnapshotAt(snapshotCache, requestNow), fromCache: true };
    }

    const session = createCallSession();
    return fetchFreshOrders(session);
  }

  async function keepAlive() {
    if (!user || !password) {
      throw new HttpError(
        503,
        'Credenciales de SaePlus no configuradas en el servidor',
        'SAE_NOT_CONFIGURED'
      );
    }

    const session = createCallSession();
    const result = await withSessionRetry(async () => {
      const { status, body } = await callControladorWithStatus('Seguridad', 'session_activa', {}, session);
      if (body?.retorno === false || status === 401 || Number(body?.code) === 401) {
        return { expired: true, value: null };
      }
      if (status === 403 || Number(body?.code) === 403) {
        return { expired: false, value: { forbidden: true } };
      }
      if (!body?.success) {
        throw new HttpError(502, 'Error al mantener sesión activa en SaePlus', 'SAE_CONTRACT_ERROR');
      }
      return {
        expired: false,
        value: {
          ok: true,
          serverTime: cleanStr(body.retorno),
        },
      };
    }, session);

    if (result?.forbidden) {
      await fetchColumnDefsFromApi(session);
      return {
        ok: true,
        serverTime: '',
        fallback: 'cargar_campos_listado',
      };
    }
    return result;
  }

  async function fetchOrderDetailById(idOrden) {
    if (!user || !password) {
      throw new HttpError(
        503,
        'Credenciales de SaePlus no configuradas en el servidor',
        'SAE_NOT_CONFIGURED'
      );
    }
    const cleanId = cleanStr(idOrden);
    if (!cleanId) return null;

    const session = createCallSession();
    return withSessionRetry(async () => {
      const { status, body } = await callControladorWithStatus(
        'ordenes_tecnicos',
        'buscar_id_ordenes_tecnicos',
        { id_orden: cleanId },
        session
      );
      if (isSessionRejected(status, body)) {
        return { expired: true, value: null };
      }
      if (!body?.success) {
        throw new HttpError(502, 'Error al consultar detalle de orden en SaePlus', 'SAE_CONTRACT_ERROR');
      }
      const row = Array.isArray(body.retorno) ? body.retorno[0] : null;
      return {
        expired: false,
        value: row && typeof row === 'object' ? normalizeSaeOrderDetail(row) : null,
      };
    }, session);
  }

  async function fetchSaeUsersMap({ forceRefresh = false } = {}) {
    if (!user || !password) {
      throw new HttpError(
        503,
        'Credenciales de SaePlus no configuradas en el servidor',
        'SAE_NOT_CONFIGURED'
      );
    }
    if (!forceRefresh && cachedUsersMap && now() - cachedUsersAt < usersTtlMs) {
      return cachedUsersMap;
    }

    const session = createCallSession();
    const usersList = await withSessionRetry(async () => {
      const { status, body } = await callControladorWithStatus(
        'filtro',
        'verUsuarios',
        null,
        session
      );
      if (isSessionRejected(status, body)) {
        return { expired: true, value: null };
      }
      if (!body?.success || !Array.isArray(body.retorno)) {
        throw new HttpError(502, 'Error al consultar usuarios de SaePlus', 'SAE_CONTRACT_ERROR');
      }
      return {
        expired: false,
        value: body.retorno,
      };
    }, session);

    const map = new Map();
    for (const item of usersList) {
      if (!item || typeof item !== 'object') continue;
      const login = cleanStr(item.login).toUpperCase();
      if (!login) continue;
      const nombre = cleanStr(item.nombre);
      const apellido = cleanStr(item.apellido);
      const fullName = [nombre, apellido].filter(Boolean).join(' ');
      map.set(login, { login, nombre, apellido, fullName });
    }

    cachedUsersMap = map;
    cachedUsersAt = now();
    return map;
  }

  return {
    fetchAsignarImprimirOrdenes,
    fetchOrderDetailById,
    fetchSaeUsersMap,
    keepAlive,
    clearState,
  };
}

/**
 * Returns a cached SaePlus client keyed by tenant base URL, empresa, and user.
 */
export function getSaePlusClient(env, overrides = {}) {
  const baseUrl = cleanStr(overrides.baseUrl || env?.SAE_BASE_URL || DEFAULT_BASE_URL);
  const empresa = cleanStr(overrides.empresa || env?.SAE_EMPRESA || DEFAULT_EMPRESA);
  const user = cleanStr(overrides.user ?? env?.SAE_USER);
  const password = String(overrides.password ?? env?.SAE_PASSWORD ?? '');

  if (!user || !password) {
    return createSaePlusClient({ baseUrl, empresa, user, password, ...overrides });
  }

  const key = `${baseUrl}|${empresa}|${user.toUpperCase()}`;
  if (!clientCache.has(key)) {
    clientCache.set(
      key,
      createSaePlusClient({ baseUrl, empresa, user, password, ...overrides })
    );
  }
  return clientCache.get(key);
}

/**
 * Clears module-level cached SaePlus clients (used in unit tests).
 */
export function resetSaePlusClients() {
  clientCache.clear();
}
