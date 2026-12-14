import {
  MONITORED_SMARTOLT_HUBS,
  MONITORED_SMARTOLT_SECTORIALES,
  normalizeSmartOltSnapshot,
  parseConfiguredOnuRowsHtml,
  parseOltNamesFromDashboardHtml,
  parseOutageSummarySections,
  parsePonIslandSectionHtml,
  parseSignalVariationsHtml,
  parseVipAffectedHtml,
  stripHtmlAndDecode,
} from '../../js/domain/smartOlt.js';

const DEFAULT_BASE_URL = 'https://fibextelecom.smartolt.com';
const DEFAULT_MIN_DELAY_MS = 500;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_SESSION_TTL_MS = 6_000_000;
const DEFAULT_IPS_COOLDOWN_MS = 1_800_000;
const DEFAULT_LOGIN_COOLDOWN_MS = 900_000;
const FIRST_NETWORK_COOLDOWN_MS = 900_000;
const DEFAULT_RETRY_AFTER_SEC = 60;
const MIN_RETRY_AFTER_SEC = 10;
const MAX_RETRY_AFTER_SEC = 1800;

const LOCAL_OFFLINE_ERROR_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'EAI_NONAME',
  'ENETUNREACH',
  'ENETDOWN',
  'EHOSTUNREACH',
  'EADDRNOTAVAIL',
  'ERR_NETWORK_IO_SUSPENDED',
]);

function extractNetworkErrorInfo(err) {
  const codes = [];
  const visited = new Set();
  const stack = [err];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || typeof current !== 'object' || visited.has(current)) continue;
    visited.add(current);
    if (typeof current.code === 'string' && current.code.trim()) {
      codes.push(current.code.trim().toUpperCase());
    }
    if (current.cause) {
      stack.push(current.cause);
    }
    if (Array.isArray(current.errors)) {
      for (let i = current.errors.length - 1; i >= 0; i -= 1) {
        stack.push(current.errors[i]);
      }
    }
  }
  const isLocalOffline =
    codes.length > 0 && codes.every((code) => LOCAL_OFFLINE_ERROR_CODES.has(code));
  const nonLocalCode = codes.find((code) => !LOCAL_OFFLINE_ERROR_CODES.has(code));
  const primaryCode =
    (isLocalOffline ? codes[0] : nonLocalCode || codes[0]) ||
    (typeof err?.name === 'string' && err.name !== 'Error' ? err.name : null);
  return { primaryCode, isLocalOffline };
}

function createFrozenRouteSet(routes) {
  const set = new Set(routes);
  const rejectMutation = () => {
    throw new TypeError('ALLOWED_ROUTES is frozen and cannot be modified');
  };
  Object.defineProperties(set, {
    add: { value: rejectMutation, enumerable: false },
    delete: { value: rejectMutation, enumerable: false },
    clear: { value: rejectMutation, enumerable: false },
  });
  return Object.freeze(set);
}

/**
 * Strict read-only allowlist of verified SmartOLT routes.
 */
export const ALLOWED_ROUTES = createFrozenRouteSet([
  'POST /auth/login',
  'GET /',
  'GET /dashboard/get_onus_stats/',
  'GET /dashboard/get_waiting_auth/',
  'GET /dashboard/get_onus_signals/',
  'GET /dashboard/get_olts_state/',
  'GET /dashboard/get_outage_pons/',
  'GET /dashboard/get_outage_section/vip',
  'GET /dashboard/get_outage_section/degradation',
  'GET /dashboard/get_outage_section/partial_los',
  'GET /dashboard/get_outage_section/los',
  'GET /dashboard/get_outage_section/power',
  'GET /dashboard/get_outage_section/offline',
  'GET /onu/get_configured_list?free_text=HUB',
  'GET /onu/get_configured_list?free_text=NODO',
  'GET /auth/logout',
]);

/**
 * Typed error raised by the SmartOLT local agent HTTP client.
 */
export class SmartOltAgentError extends Error {
  constructor(message, code, details = {}) {
    super(message);
    this.name = 'SmartOltAgentError';
    this.code = code;
    if (details.status !== undefined) this.status = details.status;
    if (details.cooldownUntil !== undefined) this.cooldownUntil = details.cooldownUntil;
    if (details.retryAfterSec !== undefined) this.retryAfterSec = details.retryAfterSec;
    if (details.reason !== undefined) this.reason = details.reason;
    if (details.networkCode !== undefined) this.networkCode = details.networkCode;
    if (details.cause !== undefined) this.cause = details.cause;
  }
}

class SessionExpiredError extends Error {
  constructor() {
    super('SmartOLT session expired');
    this.name = 'SessionExpiredError';
  }
}

/**
 * Validates that a method + path/query pair is present in ALLOWED_ROUTES before any network call.
 */
export function assertAllowedRoute(method, pathAndQuery) {
  const upperMethod = String(method || 'GET').trim().toUpperCase();
  const raw = String(pathAndQuery || '').trim();
  if (!raw.startsWith('/') || raw.startsWith('//')) {
    throw new SmartOltAgentError(
      `Ruta SmartOLT no permitida: ${upperMethod} ${raw}`,
      'SMARTOLT_ROUTE_NOT_ALLOWED'
    );
  }
  let parsed;
  try {
    parsed = new URL(raw, 'https://smartolt.local');
  } catch {
    throw new SmartOltAgentError(
      `Ruta SmartOLT inválida: ${upperMethod} ${raw}`,
      'SMARTOLT_ROUTE_NOT_ALLOWED'
    );
  }
  const routeKey = `${upperMethod} ${parsed.pathname}${parsed.search}`;
  if (!ALLOWED_ROUTES.has(routeKey)) {
    throw new SmartOltAgentError(
      `Ruta SmartOLT no permitida: ${routeKey}`,
      'SMARTOLT_ROUTE_NOT_ALLOWED'
    );
  }
  return routeKey;
}

function extractSetCookieHeaders(headers) {
  if (!headers) return [];
  if (typeof headers.getSetCookie === 'function') {
    const list = headers.getSetCookie();
    if (Array.isArray(list)) return list;
  }
  const single = typeof headers.get === 'function' ? headers.get('set-cookie') : null;
  if (!single) return [];
  return String(single).split(/,(?=\s*[^;,\s]+=)/);
}

function absorbCookies(jar, response) {
  for (const raw of extractSetCookieHeaders(response?.headers)) {
    const parts = String(raw).split(';');
    const pair = parts[0];
    if (!pair || !pair.includes('=')) continue;
    const idx = pair.indexOf('=');
    const name = pair.slice(0, idx).trim();
    if (!name) continue;
    const value = pair.slice(idx + 1).trim();
    const expired = parts.slice(1).some((attr) => {
      const trimmed = attr.trim();
      return /^max-age\s*=\s*(?:0+|-\d+)$/i.test(trimmed);
    });
    if (value === '' || expired) {
      jar.delete(name);
    } else {
      jar.set(name, value);
    }
  }
}

function serializeCookies(jar) {
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function extractWebToken(html) {
  const match = String(html ?? '').match(/X_TOKEN\s*:\s*['"]([0-9a-fA-F]{64})['"]/i);
  return match ? match[1] : '';
}

function parseRetryAfterSeconds(headers) {
  const raw = typeof headers?.get === 'function' ? headers.get('retry-after') : null;
  const parsed = Number.parseInt(String(raw ?? '').trim(), 10);
  if (!Number.isFinite(parsed)) {
    return DEFAULT_RETRY_AFTER_SEC;
  }
  return Math.min(MAX_RETRY_AFTER_SEC, Math.max(MIN_RETRY_AFTER_SEC, parsed));
}

function isLoginRedirectResponse(response, baseUrl) {
  if (!response || response.status !== 307) return false;
  const loc = typeof response.headers?.get === 'function' ? response.headers.get('location') : '';
  if (!loc) return false;
  try {
    const resolved = new URL(loc, `${baseUrl}/`);
    return resolved.pathname.toLowerCase().startsWith('/auth/login');
  } catch {
    return false;
  }
}

function mapOltsState(oltsState, oltNames) {
  const rawOlts = Array.isArray(oltsState?.olts) ? oltsState.olts : [];
  return rawOlts.map((olt) => {
    const id = Number(olt?.id) || 0;
    const dot = String(olt?.status_dot ?? '').trim().toLowerCase();
    const title = String(olt?.status_title ?? '').trim();
    let statusCode = 'unknown';
    if (dot === 'online' || dot === 'green' || /^online\b|^en\s*l[ií]nea\b/i.test(title)) {
      statusCode = 'online';
    } else if (
      dot === 'offline' ||
      dot === 'red' ||
      dot === 'danger' ||
      /^offline\b|^desconectad[oa]\b|^fuera\s+de\s+l[ií]nea\b/i.test(title)
    ) {
      statusCode = 'offline';
    }
    const shortLabel =
      statusCode === 'online' ? 'Online' : statusCode === 'offline' ? 'Offline' : 'Desconocido';
    const pingDetail = String(olt?.uptime || '').trim() || (title && title !== shortLabel ? title : '');
    return {
      id,
      key: id ? `olt:${id}` : undefined,
      name: (id && oltNames[id]) || olt?.name || '',
      statusCode,
      statusLabel: shortLabel,
      totalOnus: Number(olt?.onus_count ?? olt?.total_onus ?? olt?.totalOnus) || 0,
      uptime: pingDetail,
    };
  });
}

function mapOnuStats(stats, waitingAuth, signals) {
  return {
    online: Number(stats?.online) || 0,
    offline: Number(stats?.offline) || 0,
    powerFail: Number(stats?.power_fail) || 0,
    los: Number(stats?.los) || 0,
    totalOffline: Number(stats?.total_offline) || 0,
    totalAuth: Number(stats?.total_auth) || 0,
    disabled: Number(stats?.disabled) || 0,
    disabledDown: Number(stats?.disabled_down) || 0,
    waitingAuth: Number(waitingAuth?.waiting_auth) || 0,
    gponWaitingAuth: Number(waitingAuth?.gpon_waiting_auth) || 0,
    eponWaitingAuth: Number(waitingAuth?.epon_waiting_auth) || 0,
    signalCritical: Number(signals?.signal_critical) || 0,
    signalWarning: Number(signals?.signal_warning) || 0,
    totalSignalLow: Number(signals?.total_signal_low) || 0,
    updatedDate: stripHtmlAndDecode(stats?.updated_date ?? ''),
  };
}

function selectOutageSectionsToFetch(summary) {
  const sections = [];
  const active = Array.isArray(summary?.activeSections) ? summary.activeSections : [];
  for (const sec of active) {
    if (sec === 'degradation') {
      if (summary?.hasLazyDegradation && !sections.includes('degradation')) {
        sections.push('degradation');
      }
    } else if (!sections.includes(sec)) {
      sections.push(sec);
    }
  }
  if (summary?.hasLazyDegradation && !sections.includes('degradation')) {
    sections.push('degradation');
  }
  return sections;
}

async function readJsonPayload(response, pathAndQuery) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new SmartOltAgentError(
      `Respuesta JSON inválida desde ${pathAndQuery}`,
      'SMARTOLT_INVALID_RESPONSE',
      { status: response.status }
    );
  }
}

async function readHtmlOrEmbeddedHtml(response) {
  const text = await response.text();
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && typeof parsed.html === 'string') {
        return parsed.html;
      }
    } catch {
      // Treat as raw HTML if JSON parsing fails
    }
  }
  return text;
}

/**
 * Creates a read-only SmartOLT web-session client with strict route allowlist,
 * CodeIgniter 200+Refresh auth, request pacing, and anti-IPS circuit breaker.
 */
export function createSmartOltAgentClient(options = {}) {
  const baseUrl = String(options.baseUrl ?? DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  const baseOrigin = new URL(baseUrl).origin;
  const identity = String(options.identity ?? '').trim();
  const password = String(options.password ?? '');
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const sleepImpl = options.sleepImpl ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const nowImpl = options.nowImpl ?? (() => Date.now());
  const minDelayMs = Number(options.minDelayMs ?? DEFAULT_MIN_DELAY_MS);
  const requestTimeoutMs = Number(options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
  const sessionTtlMs = Number(options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS);
  const ipsCooldownMs = Number(options.ipsCooldownMs ?? DEFAULT_IPS_COOLDOWN_MS);
  const loginCooldownMs = Number(options.loginCooldownMs ?? DEFAULT_LOGIN_COOLDOWN_MS);

  const jar = new Map();
  let webToken = '';
  let oltNames = {};
  let sessionCreatedAt = 0;
  let lastRequestAt = 0;
  let collecting = false;
  let consecutiveNetworkFailures = 0;

  let circuitReason = null;
  let circuitOpenedAt = null;
  let circuitCooldownUntil = null;

  function clearSession() {
    jar.clear();
    webToken = '';
    oltNames = {};
    sessionCreatedAt = 0;
  }

  function openCircuit(reason, durationMs) {
    const openedAt = nowImpl();
    circuitReason = reason;
    circuitOpenedAt = openedAt;
    circuitCooldownUntil = openedAt + Math.max(0, durationMs);
  }

  function getCircuitState() {
    if (circuitCooldownUntil === null || nowImpl() >= circuitCooldownUntil) {
      return {
        open: false,
        reason: null,
        openedAt: null,
        cooldownUntil: null,
      };
    }
    return {
      open: true,
      reason: circuitReason,
      openedAt: circuitOpenedAt,
      cooldownUntil: circuitCooldownUntil,
    };
  }

  function assertCircuitClosed() {
    const state = getCircuitState();
    if (state.open) {
      throw new SmartOltAgentError('Circuit breaker abierto', 'SMARTOLT_CIRCUIT_OPEN', {
        reason: state.reason,
        cooldownUntil: state.cooldownUntil,
      });
    }
  }

  async function paceRequest() {
    if (lastRequestAt <= 0 || minDelayMs <= 0) return;
    const elapsed = Math.max(0, nowImpl() - lastRequestAt);
    const waitMs = Math.max(0, minDelayMs - elapsed);
    if (waitMs > 0) {
      await sleepImpl(waitMs);
    }
  }

  async function rawRequest(method, pathAndQuery, { body, headers: extraHeaders = {} } = {}) {
    assertAllowedRoute(method, pathAndQuery);
    const targetUrl = new URL(pathAndQuery, `${baseUrl}/`);
    if (targetUrl.origin !== baseOrigin) {
      throw new SmartOltAgentError(
        `Origen SmartOLT no permitido: ${targetUrl.origin}`,
        'SMARTOLT_ROUTE_NOT_ALLOWED'
      );
    }

    await paceRequest();

    const headers = { ...extraHeaders };
    const cookieHeader = serializeCookies(jar);
    if (cookieHeader) {
      headers.Cookie = cookieHeader;
    }

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer =
      controller && requestTimeoutMs > 0
        ? setTimeout(() => controller.abort(), requestTimeoutMs)
        : null;

    let response;
    try {
      lastRequestAt = nowImpl();
      response = await fetchImpl(targetUrl.toString(), {
        method: String(method).toUpperCase(),
        redirect: 'manual',
        headers,
        ...(body !== undefined ? { body } : {}),
        ...(controller ? { signal: controller.signal } : {}),
      });
    } catch (err) {
      const { primaryCode, isLocalOffline } = extractNetworkErrorInfo(err);
      clearSession();
      if (isLocalOffline) {
        throw new SmartOltAgentError(
          'Sin conectividad local o DNS al conectar con SmartOLT',
          'SMARTOLT_LOCAL_OFFLINE',
          {
            reason: 'LOCAL_NETWORK_OFFLINE',
            networkCode: primaryCode,
            cause: err,
          }
        );
      }
      consecutiveNetworkFailures += 1;
      const cooldownMs =
        consecutiveNetworkFailures >= 2 ? ipsCooldownMs : FIRST_NETWORK_COOLDOWN_MS;
      openCircuit('NETWORK_OR_IPS_BLOCK', cooldownMs);
      throw new SmartOltAgentError(
        'Error de red o timeout al conectar con SmartOLT',
        'SMARTOLT_NETWORK_ERROR',
        {
          reason: 'NETWORK_OR_IPS_BLOCK',
          networkCode: primaryCode,
          cooldownUntil: circuitCooldownUntil,
          cause: err,
        }
      );
    } finally {
      if (timer !== null) clearTimeout(timer);
    }

    consecutiveNetworkFailures = 0;
    absorbCookies(jar, response);

    if (response.status === 404) {
      clearSession();
      openCircuit('HTTP_404_IPS_GUARD', ipsCooldownMs);
      throw new SmartOltAgentError(
        `SmartOLT devolvió HTTP 404 en ${pathAndQuery}; circuit breaker activado`,
        'SMARTOLT_HTTP_404',
        {
          status: 404,
          reason: 'HTTP_404_IPS_GUARD',
          cooldownUntil: circuitCooldownUntil,
        }
      );
    }

    if (response.status === 429) {
      const retryAfterSec = parseRetryAfterSeconds(response.headers);
      openCircuit('RATE_LIMITED', retryAfterSec * 1000);
      throw new SmartOltAgentError(
        `SmartOLT devolvió HTTP 429; pausa de ${retryAfterSec}s`,
        'SMARTOLT_RATE_LIMITED',
        {
          status: 429,
          retryAfterSec,
          reason: 'RATE_LIMITED',
          cooldownUntil: circuitCooldownUntil,
        }
      );
    }

    return response;
  }

  async function loginAndBootstrap() {
    clearSession();

    const formBody = new URLSearchParams({
      referrer: '',
      identity,
      password,
    }).toString();

    const loginRes = await rawRequest('POST', '/auth/login', {
      body: formBody,
      headers: {
        Referer: `${baseUrl}/auth/login`,
        Origin: baseUrl,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
    });

    const refreshHeader =
      typeof loginRes.headers?.get === 'function' ? loginRes.headers.get('refresh') : null;
    const hasSessionCookie = Boolean(jar.get('fibextelecom_session'));

    if (loginRes.status !== 200 || !String(refreshHeader ?? '').trim() || !hasSessionCookie) {
      clearSession();
      openCircuit('LOGIN_FAILED', loginCooldownMs);
      throw new SmartOltAgentError(
        'Autenticación fallida en SmartOLT',
        'SMARTOLT_LOGIN_FAILED',
        {
          status: loginRes.status,
          reason: 'LOGIN_FAILED',
          cooldownUntil: circuitCooldownUntil,
        }
      );
    }

    const dashRes = await rawRequest('GET', '/', {
      headers: {
        Referer: `${baseUrl}/`,
        Accept: 'text/html,application/xhtml+xml',
      },
    });

    if (isLoginRedirectResponse(dashRes, baseUrl) || dashRes.status !== 200) {
      clearSession();
      openCircuit('LOGIN_FAILED', loginCooldownMs);
      throw new SmartOltAgentError(
        'No se pudo inicializar sesión en dashboard SmartOLT',
        'SMARTOLT_LOGIN_FAILED',
        {
          status: dashRes.status,
          reason: 'LOGIN_FAILED',
          cooldownUntil: circuitCooldownUntil,
        }
      );
    }

    const dashHtml = await dashRes.text();
    webToken = extractWebToken(dashHtml);
    oltNames = parseOltNamesFromDashboardHtml(dashHtml);
    sessionCreatedAt = nowImpl();
  }

  async function ensureSession() {
    const hasSession = Boolean(jar.get('fibextelecom_session'));
    const sessionFresh =
      sessionCreatedAt > 0 && Math.max(0, nowImpl() - sessionCreatedAt) < sessionTtlMs;
    if (hasSession && sessionFresh) {
      return;
    }
    await loginAndBootstrap();
  }

  async function fetchReadEndpoint(pathAndQuery) {
    const headers = {
      Referer: `${baseUrl}/`,
      'X-Requested-With': 'XMLHttpRequest',
      Accept: 'application/json, text/html, */*',
    };
    if (webToken) {
      headers['X-Token'] = webToken;
    }

    const res = await rawRequest('GET', pathAndQuery, { headers });
    if (isLoginRedirectResponse(res, baseUrl)) {
      throw new SessionExpiredError();
    }
    if (res.status < 200 || res.status >= 300) {
      throw new SmartOltAgentError(
        `Error HTTP ${res.status} en ${pathAndQuery}`,
        'SMARTOLT_HTTP_ERROR',
        { status: res.status }
      );
    }
    return res;
  }

  async function runCollectionPass() {
    const stats = await readJsonPayload(
      await fetchReadEndpoint('/dashboard/get_onus_stats/'),
      '/dashboard/get_onus_stats/'
    );
    const waitingAuth = await readJsonPayload(
      await fetchReadEndpoint('/dashboard/get_waiting_auth/'),
      '/dashboard/get_waiting_auth/'
    );
    const signals = await readJsonPayload(
      await fetchReadEndpoint('/dashboard/get_onus_signals/'),
      '/dashboard/get_onus_signals/'
    );
    const oltsState = await readJsonPayload(
      await fetchReadEndpoint('/dashboard/get_olts_state/'),
      '/dashboard/get_olts_state/'
    );
    const outagePonsJson = await readJsonPayload(
      await fetchReadEndpoint('/dashboard/get_outage_pons/'),
      '/dashboard/get_outage_pons/'
    );

    const summary = parseOutageSummarySections(outagePonsJson?.html ?? '');
    const sectionsToFetch = selectOutageSectionsToFetch(summary);
    const sectionHtmls = {};
    for (const sec of sectionsToFetch) {
      const res = await fetchReadEndpoint(`/dashboard/get_outage_section/${sec}`);
      sectionHtmls[sec] = await readHtmlOrEmbeddedHtml(res);
    }

    const configuredHubsHtml = await readHtmlOrEmbeddedHtml(
      await fetchReadEndpoint('/onu/get_configured_list?free_text=HUB')
    );
    const configuredNodosHtml = await readHtmlOrEmbeddedHtml(
      await fetchReadEndpoint('/onu/get_configured_list?free_text=NODO')
    );

    const olts = mapOltsState(oltsState, oltNames);
    const hubs = parseConfiguredOnuRowsHtml(configuredHubsHtml, MONITORED_SMARTOLT_HUBS, 'hub');
    const sectoriales = parseConfiguredOnuRowsHtml(
      configuredNodosHtml,
      MONITORED_SMARTOLT_SECTORIALES,
      'sectorial'
    );

    const normalized = normalizeSmartOltSnapshot({
      olts,
      hubs,
      sectoriales,
      sections: {
        vipAffected: sectionHtmls.vip ? parseVipAffectedHtml(sectionHtmls.vip) : [],
        signalVariations: sectionHtmls.degradation
          ? parseSignalVariationsHtml(sectionHtmls.degradation)
          : [],
        partialLos: sectionHtmls.partial_los
          ? parsePonIslandSectionHtml('partial_los', sectionHtmls.partial_los)
          : [],
        fullLos: sectionHtmls.los ? parsePonIslandSectionHtml('los', sectionHtmls.los) : [],
        powerFail: sectionHtmls.power
          ? parsePonIslandSectionHtml('power', sectionHtmls.power)
          : [],
        offline: sectionHtmls.offline
          ? parsePonIslandSectionHtml('offline', sectionHtmls.offline)
          : [],
      },
    });

    return {
      collectedAt: new Date(nowImpl()).toISOString(),
      ...normalized,
      onuStats: mapOnuStats(stats, waitingAuth, signals),
    };
  }

  async function collectSnapshot() {
    if (collecting) {
      throw new SmartOltAgentError('Recolección SmartOLT en curso', 'SMARTOLT_BUSY');
    }
    if (!identity || !password) {
      throw new SmartOltAgentError(
        'Credenciales SmartOLT no configuradas',
        'SMARTOLT_NOT_CONFIGURED'
      );
    }
    assertCircuitClosed();

    collecting = true;
    try {
      await ensureSession();

      let reloginAttempted = false;
      while (true) {
        try {
          return await runCollectionPass();
        } catch (err) {
          if (err instanceof SessionExpiredError) {
            if (reloginAttempted) {
              clearSession();
              openCircuit('SESSION_EXPIRED_RELOGIN_FAILED', loginCooldownMs);
              throw new SmartOltAgentError(
                'Sesión SmartOLT expirada tras re-login',
                'SMARTOLT_LOGIN_FAILED',
                {
                  status: 307,
                  reason: 'SESSION_EXPIRED_RELOGIN_FAILED',
                  cooldownUntil: circuitCooldownUntil,
                }
              );
            }
            reloginAttempted = true;
            await loginAndBootstrap();
            continue;
          }
          throw err;
        }
      }
    } finally {
      collecting = false;
    }
  }

  async function logout() {
    const hasSession = jar.has('fibextelecom_session') || jar.size > 0;
    const circuit = getCircuitState();

    if (!hasSession || circuit.open) {
      clearSession();
      return;
    }

    try {
      assertAllowedRoute('GET', '/auth/logout');
      const headers = {
        Cookie: serializeCookies(jar),
        Referer: `${baseUrl}/`,
      };
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const timer =
        controller && requestTimeoutMs > 0
          ? setTimeout(() => controller.abort(), requestTimeoutMs)
          : null;
      try {
        await fetchImpl(`${baseUrl}/auth/logout`, {
          method: 'GET',
          redirect: 'manual',
          headers,
          ...(controller ? { signal: controller.signal } : {}),
        });
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    } catch {
      // Ignore logout failures during shutdown
    } finally {
      clearSession();
    }
  }

  return {
    collectSnapshot,
    logout,
    getCircuitState,
  };
}
