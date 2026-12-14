import { HttpError } from './errors.js';
import {
  MONITORED_HUB_ONUS,
  filterMonitoredOlts,
  isExcludedOltName,
  normalizeHubOnuEntry,
  normalizeOltEntry,
} from '../js/domain/adminOlt.js';

const DEFAULT_BASE_URL = 'https://wave.adminolt.com';
const DEFAULT_CACHE_TTL_MS = 45_000;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_WS_TIMEOUT_MS = 12_000;
const DEFAULT_SESSION_TTL_MS = 1800_000;

const ALLOWED_ROUTES = new Set([
  'GET /accounts/login/',
  'POST /accounts/login/',
  'GET /profile/validation-permission/',
  'GET /api/onu/get-onu-dashboard-stats/',
  'GET /olt/list/json/',
  'GET /olt/list-v2/refresh/',
  'POST /onu/list/authorized-columns-v2/',
]);

const clientCache = new Map();

function cleanStr(val) {
  if (val === null || val === undefined) return '';
  return String(val).trim();
}

function toWsBaseUrl(httpBaseUrl) {
  return httpBaseUrl.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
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
    const expiredByMaxAge = parts.slice(1).some((attr) => {
      const trimmed = attr.trim();
      return /^max-age\s*=\s*0+$/i.test(trimmed) || /^max-age\s*=\s*-\d+$/i.test(trimmed);
    });
    if (value === '' || expiredByMaxAge) {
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

function extractCsrfToken(html) {
  const inputMatches = String(html || '').match(/<input\b[^>]*>/gi) || [];
  for (const tag of inputMatches) {
    if (!/\bname\s*=\s*['"]csrfmiddlewaretoken['"]/i.test(tag)) continue;
    const valueMatch = tag.match(/\bvalue\s*=\s*['"]([^'"]+)['"]/i);
    if (valueMatch && valueMatch[1]) {
      return valueMatch[1];
    }
  }
  return '';
}

function findExactHubOnuRow(rows, sourceName) {
  if (!Array.isArray(rows)) return null;
  const expected = cleanStr(sourceName);
  if (!expected) return null;

  const exact = rows.find((row) => row && typeof row === 'object' && cleanStr(row.name) === expected);
  if (exact) return exact;

  const expectedLower = expected.toLowerCase();
  return (
    rows.find(
      (row) => row && typeof row === 'object' && cleanStr(row.name).toLowerCase() === expectedLower
    ) || null
  );
}

function attachWsListener(ws, eventName, handler) {
  if (typeof ws.addEventListener === 'function') {
    ws.addEventListener(eventName, handler);
    return () => {
      if (typeof ws.removeEventListener === 'function') {
        ws.removeEventListener(eventName, handler);
      }
    };
  }
  const prop = `on${eventName}`;
  ws[prop] = handler;
  return () => {
    if (ws[prop] === handler) ws[prop] = null;
  };
}

function safeCloseWs(ws) {
  if (!ws || typeof ws.close !== 'function') return;
  try {
    ws.close();
  } catch {
    // Ignore close errors during cleanup
  }
}

function resolveSameOriginNonLoginRedirect(rawLocation, baseUrl, baseOrigin) {
  const trimmed = cleanStr(rawLocation);
  if (!trimmed) return null;
  let resolved;
  try {
    resolved = new URL(trimmed, `${baseUrl}/`);
  } catch {
    return null;
  }
  if (resolved.origin !== baseOrigin) return null;
  if (resolved.pathname.toLowerCase().startsWith('/accounts/login')) return null;
  return resolved;
}

function logEvent(level, payload) {
  const line = JSON.stringify({
    level,
    scope: 'adminolt',
    action: payload.action || '',
    status: payload.status ?? 0,
    ok: Boolean(payload.ok),
    count: payload.count ?? 0,
    durationMs: payload.durationMs ?? 0,
    ...(payload.code ? { code: payload.code } : {}),
  });
  if (level === 'error') {
    console.error(line);
  } else {
    console.log(line);
  }
}

/**
 * Creates a read-only AdminOLT client with request-scoped Django cookie jars,
 * Channels WebSocket live OLT resolution, parallel HUB ONU querying, and snapshot cache.
 */
export function createAdminOltClient(options = {}) {
  const baseUrl = cleanStr(options.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const wsBase = toWsBaseUrl(baseUrl);
  const baseOrigin = new URL(baseUrl).origin;
  const user = cleanStr(options.user);
  const password = String(options.password ?? '');
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const webSocketFactory = options.webSocketFactory || ((url) => new WebSocket(url));
  const uuidFactory = options.uuidFactory || (() => crypto.randomUUID());
  const now = options.now || (() => Date.now());
  const cacheTtlMs = Number(options.cacheTtlMs) || DEFAULT_CACHE_TTL_MS;
  const timeoutMs = Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS;
  const wsTimeoutMs = Number(options.wsTimeoutMs) || DEFAULT_WS_TIMEOUT_MS;
  const sessionTtlMs = Number(options.sessionTtlMs) || DEFAULT_SESSION_TTL_MS;

  const sharedCookies = new Map();
  let authenticatedAt = 0;
  let lastActivityAt = 0;
  let snapshotCache = null;
  let snapshotAt = 0;

  function assertConfigured() {
    if (!user || !password) {
      throw new HttpError(
        503,
        'Credenciales de AdminOLT no configuradas en el servidor',
        'ADMINOLT_NOT_CONFIGURED'
      );
    }
  }

  function createCallSession() {
    return {
      jar: new Map(sharedCookies),
      authenticatedAt,
      lastActivityAt,
      loginGeneration: 0,
      reloginUsed: false,
      reloginPromise: null,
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
    snapshotCache = null;
    snapshotAt = 0;
  }

  async function rawRequest(
    pathWithQuery,
    { method = 'GET', form = null, headers: extraHeaders = {}, signal: externalSignal = null, session } = {}
  ) {
    const upperMethod = String(method).toUpperCase();
    const targetUrl = new URL(pathWithQuery, `${baseUrl}/`);
    if (targetUrl.origin !== baseOrigin || !ALLOWED_ROUTES.has(`${upperMethod} ${targetUrl.pathname}`)) {
      throw new HttpError(500, 'Ruta AdminOLT no autorizada', 'ADMINOLT_ALLOWLIST_ERROR');
    }

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    let detachAbort = null;
    if (controller && externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else if (typeof externalSignal.addEventListener === 'function') {
        const onAbort = () => controller.abort();
        externalSignal.addEventListener('abort', onAbort, { once: true });
        detachAbort = () => externalSignal.removeEventListener('abort', onAbort);
      }
    }

    const headers = { ...extraHeaders };
    const cookieStr = serializeCookies(session.jar);
    if (cookieStr) {
      headers.Cookie = cookieStr;
    }

    const init = {
      method: upperMethod,
      redirect: 'manual',
      headers,
      ...(controller ? { signal: controller.signal } : {}),
    };

    if (upperMethod === 'POST') {
      headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
      init.body = new URLSearchParams(form || {}).toString();
    }

    try {
      const response = await fetchImpl(targetUrl.toString(), init);
      if (!controller?.signal?.aborted) {
        absorbCookies(session.jar, response);
      }
      return response;
    } catch (err) {
      if (err?.name === 'AbortError' || controller?.signal?.aborted) {
        throw new HttpError(504, 'Tiempo de espera agotado al consultar AdminOLT', 'ADMINOLT_UPSTREAM_ERROR');
      }
      throw new HttpError(502, 'Error de conexión con AdminOLT', 'ADMINOLT_UPSTREAM_ERROR');
    } finally {
      if (timer !== null) clearTimeout(timer);
      if (detachAbort) detachAbort();
    }
  }

  async function parseJsonBody(response, actionLabel, startedAt) {
    let text = '';
    if (typeof response.text === 'function') {
      text = await response.text();
    } else if (typeof response.json === 'function') {
      try {
        return await response.json();
      } catch {
        logEvent('error', {
          action: actionLabel,
          status: Number(response?.status ?? 0),
          ok: false,
          durationMs: Math.max(0, now() - startedAt),
          code: 'ADMINOLT_CONTRACT_ERROR',
        });
        throw new HttpError(502, 'AdminOLT devolvió una respuesta inesperada', 'ADMINOLT_CONTRACT_ERROR');
      }
    }

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      logEvent('error', {
        action: actionLabel,
        status: Number(response?.status ?? 0),
        ok: false,
        durationMs: Math.max(0, now() - startedAt),
        code: 'ADMINOLT_CONTRACT_ERROR',
      });
      throw new HttpError(502, 'AdminOLT devolvió una respuesta inesperada', 'ADMINOLT_CONTRACT_ERROR');
    }

    if (!parsed || typeof parsed !== 'object') {
      logEvent('error', {
        action: actionLabel,
        status: Number(response?.status ?? 0),
        ok: false,
        durationMs: Math.max(0, now() - startedAt),
        code: 'ADMINOLT_CONTRACT_ERROR',
      });
      throw new HttpError(502, 'AdminOLT devolvió una respuesta inesperada', 'ADMINOLT_CONTRACT_ERROR');
    }

    return parsed;
  }

  function classifyAuthOrExpiry(res, actionLabel, startedAt, session) {
    const status = Number(res?.status ?? 0);
    if (status === 203) {
      clearCallSession(session);
      invalidateSharedSession();
      logEvent('error', {
        action: actionLabel,
        status,
        ok: false,
        durationMs: Math.max(0, now() - startedAt),
        code: 'ADMINOLT_AUTH_ERROR',
      });
      throw new HttpError(502, 'AdminOLT rechazó la autenticación', 'ADMINOLT_AUTH_ERROR');
    }
    if (status === 302 || status === 401 || status === 403) {
      return 'expired';
    }
    return 'ok';
  }

  async function login(session) {
    clearCallSession(session);
    invalidateSharedSession();
    const startedAt = now();

    const loginPageRes = await rawRequest('/accounts/login/', { method: 'GET', session });
    if (loginPageRes.status === 203 || loginPageRes.status === 401) {
      throw new HttpError(502, 'AdminOLT rechazó la autenticación', 'ADMINOLT_AUTH_ERROR');
    }
    if (!loginPageRes.ok) {
      throw new HttpError(502, 'AdminOLT no está disponible en este momento', 'ADMINOLT_UPSTREAM_ERROR');
    }

    const loginHtml = typeof loginPageRes.text === 'function' ? await loginPageRes.text() : '';
    const csrfMiddlewareToken = extractCsrfToken(loginHtml);
    if (!csrfMiddlewareToken) {
      throw new HttpError(502, 'AdminOLT devolvió una respuesta inesperada', 'ADMINOLT_CONTRACT_ERROR');
    }

    const loginPostRes = await rawRequest('/accounts/login/', {
      method: 'POST',
      headers: {
        Referer: `${baseUrl}/accounts/login/`,
        Origin: baseUrl,
      },
      form: {
        csrfmiddlewaretoken: csrfMiddlewareToken,
        login: user,
        password,
        remember: 'on',
      },
      session,
    });

    if (loginPostRes.status === 203 || loginPostRes.status === 401 || !session.jar.has('sessionid')) {
      clearCallSession(session);
      invalidateSharedSession();
      logEvent('error', {
        action: 'accounts.login',
        status: Number(loginPostRes?.status ?? 0),
        ok: false,
        durationMs: Math.max(0, now() - startedAt),
        code: 'ADMINOLT_AUTH_ERROR',
      });
      throw new HttpError(
        502,
        'No se pudo autenticar en AdminOLT con las credenciales configuradas',
        'ADMINOLT_AUTH_ERROR'
      );
    }

    const rawLocation = cleanStr(loginPostRes.headers?.get?.('location')) || '/profile/validation-permission/';
    const resolvedLocation = resolveSameOriginNonLoginRedirect(rawLocation, baseUrl, baseOrigin);
    if (!resolvedLocation) {
      clearCallSession(session);
      invalidateSharedSession();
      throw new HttpError(
        502,
        'No se pudo autenticar en AdminOLT con las credenciales configuradas',
        'ADMINOLT_AUTH_ERROR'
      );
    }

    const validationRes = await rawRequest(`${resolvedLocation.pathname}${resolvedLocation.search}`, {
      method: 'GET',
      headers: {
        Referer: `${baseUrl}/accounts/login/`,
      },
      session,
    });
    const validationStatus = Number(validationRes?.status ?? 0);
    if (validationStatus === 203 || validationStatus === 401 || validationStatus === 403) {
      clearCallSession(session);
      invalidateSharedSession();
      throw new HttpError(
        502,
        'No se pudo validar la sesión en AdminOLT',
        'ADMINOLT_AUTH_ERROR'
      );
    }
    if (validationStatus >= 300 && validationStatus < 400) {
      const validationLocation = validationRes.headers?.get?.('location');
      if (!resolveSameOriginNonLoginRedirect(validationLocation, baseUrl, baseOrigin)) {
        clearCallSession(session);
        invalidateSharedSession();
        throw new HttpError(
          502,
          'No se pudo validar la sesión en AdminOLT',
          'ADMINOLT_AUTH_ERROR'
        );
      }
    } else if (!validationRes.ok) {
      clearCallSession(session);
      invalidateSharedSession();
      throw new HttpError(502, 'Error al validar la sesión en AdminOLT', 'ADMINOLT_UPSTREAM_ERROR');
    }

    session.authenticatedAt = now();
    session.lastActivityAt = session.authenticatedAt;
    session.loginGeneration += 1;
    commitCallSession(session);
    logEvent('info', {
      action: 'accounts.login',
      status: Number(validationRes.status ?? 200),
      ok: true,
      durationMs: Math.max(0, now() - startedAt),
    });
  }

  function hasActiveSession(session) {
    const latestActivity = Math.max(session.authenticatedAt, session.lastActivityAt);
    return (
      session.authenticatedAt > 0 &&
      session.jar.has('sessionid') &&
      now() - latestActivity < sessionTtlMs
    );
  }

  async function ensureSession(session) {
    if (hasActiveSession(session)) {
      return;
    }
    if (session.reloginPromise) {
      await session.reloginPromise;
      return;
    }
    const pending = login(session);
    session.reloginPromise = pending;
    try {
      await pending;
    } finally {
      if (session.reloginPromise === pending) {
        session.reloginPromise = null;
      }
    }
  }

  async function withSessionRetry(operation, session) {
    await ensureSession(session);
    const genBefore = session.loginGeneration;
    const first = await operation();
    if (!first.expired) {
      commitCallSession(session);
      return first.value;
    }

    if (session.loginGeneration > genBefore && session.jar.has('sessionid')) {
      // Another parallel call in this same request already refreshed the session.
    } else if (session.reloginPromise) {
      await session.reloginPromise;
    } else if (session.reloginUsed) {
      clearCallSession(session);
      invalidateSharedSession();
      throw new HttpError(502, 'La sesión de AdminOLT expiró', 'ADMINOLT_AUTH_ERROR');
    } else {
      session.reloginUsed = true;
      const pending = (async () => {
        clearCallSession(session);
        invalidateSharedSession();
        await login(session);
      })();
      session.reloginPromise = pending;
      try {
        await pending;
      } finally {
        if (session.reloginPromise === pending) {
          session.reloginPromise = null;
        }
      }
    }

    const second = await operation();
    if (second.expired) {
      clearCallSession(session);
      invalidateSharedSession();
      throw new HttpError(502, 'La sesión de AdminOLT expiró', 'ADMINOLT_AUTH_ERROR');
    }
    commitCallSession(session);
    return second.value;
  }

  async function fetchOltCatalog(session) {
    return withSessionRetry(async () => {
      const startedAt = now();
      const res = await rawRequest('/olt/list/json/', {
        method: 'GET',
        headers: {
          Referer: `${baseUrl}/olt/list/`,
          'X-Requested-With': 'XMLHttpRequest',
        },
        session,
      });

      if (classifyAuthOrExpiry(res, 'olt.list.json', startedAt, session) === 'expired') {
        return { expired: true, value: null };
      }

      const body = await parseJsonBody(res, 'olt.list.json', startedAt);
      if (!res.ok) {
        throw new HttpError(502, 'AdminOLT devolvió una respuesta inesperada', 'ADMINOLT_CONTRACT_ERROR');
      }
      const rawList = Array.isArray(body)
        ? body
        : Array.isArray(body?.data)
          ? body.data
          : Array.isArray(body?.olts)
            ? body.olts
            : null;

      if (!rawList) {
        throw new HttpError(502, 'AdminOLT devolvió una respuesta inesperada', 'ADMINOLT_CONTRACT_ERROR');
      }

      const excludedCount = rawList.filter(
        (entry) => entry && typeof entry === 'object' && isExcludedOltName(entry.name)
      ).length;
      const monitoredCatalog = filterMonitoredOlts(rawList);
      session.lastActivityAt = now();
      logEvent('info', {
        action: 'olt.list.json',
        status: Number(res.status ?? 200),
        ok: true,
        count: monitoredCatalog.length,
        durationMs: Math.max(0, now() - startedAt),
      });

      return {
        expired: false,
        value: { monitoredCatalog, excludedCount },
      };
    }, session);
  }

  function absorbCachedStatuses(liveStatusById, cached, monitoredIds) {
    if (!cached) return;
    const entries = Array.isArray(cached)
      ? cached
      : typeof cached === 'object'
        ? Object.entries(cached).map(([k, v]) => ({ olt_id: v?.olt_id ?? k, ...v }))
        : [];
    for (const item of entries) {
      const oltId = Number(item?.olt_id);
      if (monitoredIds.has(oltId)) {
        liveStatusById.set(oltId, item);
      }
    }
  }

  async function fetchLiveOltStatusesOnce(monitoredIds, session) {
    const startedAt = now();
    const room = `olt-list-${uuidFactory()}`;
    const wsUrl = `${wsBase}/ws/channel/${room}/`;
    const liveStatusById = new Map();
    let ws;
    try {
      ws = webSocketFactory(wsUrl);
    } catch {
      logEvent('error', {
        action: 'olt.live.ws',
        status: 502,
        ok: false,
        count: 0,
        durationMs: Math.max(0, now() - startedAt),
        code: 'ADMINOLT_WS_ERROR',
      });
      throw new HttpError(
        502,
        'No se pudo obtener el estado en vivo de las OLTs desde AdminOLT',
        'ADMINOLT_WS_ERROR'
      );
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      let closingIntentionally = false;
      const detachFns = [];
      const refreshController = typeof AbortController === 'function' ? new AbortController() : null;

      const timer = setTimeout(() => {
        finishTimeoutOrClose();
      }, wsTimeoutMs);

      function cleanup() {
        clearTimeout(timer);
        if (refreshController && !refreshController.signal.aborted) {
          refreshController.abort();
        }
        while (detachFns.length > 0) {
          const detach = detachFns.pop();
          detach();
        }
        closingIntentionally = true;
        safeCloseWs(ws);
      }

      function settleSuccess() {
        if (settled) return;
        settled = true;
        cleanup();
        for (const id of monitoredIds) {
          if (!liveStatusById.has(id)) {
            liveStatusById.set(id, { olt_id: id, online: false, timedOut: true });
          }
        }
        logEvent('info', {
          action: 'olt.live.ws',
          status: 200,
          ok: true,
          count: liveStatusById.size,
          durationMs: Math.max(0, now() - startedAt),
        });
        resolve({ expired: false, value: liveStatusById });
      }

      function settleExpired() {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ expired: true, value: null });
      }

      function settleFailure(err) {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      }

      function finishTimeoutOrClose() {
        if (settled) return;
        if (liveStatusById.size === 0) {
          logEvent('error', {
            action: 'olt.live.ws',
            status: 502,
            ok: false,
            count: 0,
            durationMs: Math.max(0, now() - startedAt),
            code: 'ADMINOLT_WS_ERROR',
          });
          settleFailure(
            new HttpError(
              502,
              'No se pudo obtener el estado en vivo de las OLTs desde AdminOLT',
              'ADMINOLT_WS_ERROR'
            )
          );
          return;
        }
        settleSuccess();
      }

      detachFns.push(
        attachWsListener(ws, 'message', (event) => {
          if (settled) return;
          try {
            const rawData = typeof event?.data === 'string' ? event.data : String(event?.data ?? '');
            const parsed = JSON.parse(rawData);
            const msg = parsed?.message && typeof parsed.message === 'object' ? parsed.message : parsed;
            const oltId = Number(msg?.olt_id);
            if (monitoredIds.has(oltId)) {
              liveStatusById.set(oltId, msg);
              if (liveStatusById.size >= monitoredIds.size) {
                settleSuccess();
              }
            }
          } catch {
            // Ignore malformed individual WS frames
          }
        })
      );

      detachFns.push(
        attachWsListener(ws, 'error', () => {
          finishTimeoutOrClose();
        })
      );

      detachFns.push(
        attachWsListener(ws, 'close', () => {
          if (closingIntentionally) return;
          finishTimeoutOrClose();
        })
      );

      const onOpened = async () => {
        if (settled) return;
        try {
          const refreshStartedAt = now();
          const res = await rawRequest(
            `/olt/list-v2/refresh/?room=${encodeURIComponent(room)}&use_cache=0`,
            {
              method: 'GET',
              headers: {
                Referer: `${baseUrl}/olt/list/`,
                'X-Requested-With': 'XMLHttpRequest',
              },
              signal: refreshController?.signal ?? null,
              session,
            }
          );

          if (settled || refreshController?.signal?.aborted) return;

          if (classifyAuthOrExpiry(res, 'olt.list-v2.refresh', refreshStartedAt, session) === 'expired') {
            settleExpired();
            return;
          }

          const body = await parseJsonBody(res, 'olt.list-v2.refresh', refreshStartedAt);
          if (!res.ok) {
            throw new HttpError(502, 'AdminOLT devolvió una respuesta inesperada', 'ADMINOLT_CONTRACT_ERROR');
          }
          absorbCachedStatuses(liveStatusById, body?.cached, monitoredIds);
          session.lastActivityAt = now();

          if (liveStatusById.size >= monitoredIds.size) {
            settleSuccess();
          }
        } catch (err) {
          settleFailure(err);
        }
      };

      if (ws.readyState === 1) {
        onOpened();
      } else {
        detachFns.push(attachWsListener(ws, 'open', onOpened));
      }
    });
  }

  async function fetchLiveOltStatuses(monitoredIds, session) {
    if (monitoredIds.size === 0) {
      return new Map();
    }
    return withSessionRetry(() => fetchLiveOltStatusesOnce(monitoredIds, session), session);
  }

  async function fetchHubOnu(target, session) {
    return withSessionRetry(async () => {
      const startedAt = now();
      const res = await rawRequest('/onu/list/authorized-columns-v2/', {
        method: 'POST',
        headers: {
          'X-CSRFToken': session.jar.get('csrftoken') || '',
          Referer: `${baseUrl}/onu/list/authorized/`,
          Origin: baseUrl,
          'X-Requested-With': 'XMLHttpRequest',
        },
        form: {
          draw: '1',
          start: '0',
          length: '10',
          'search[value]': target.sourceName,
          'search[regex]': 'false',
        },
        session,
      });

      if (classifyAuthOrExpiry(res, 'onu.authorized-columns-v2', startedAt, session) === 'expired') {
        return { expired: true, value: null };
      }

      const body = await parseJsonBody(res, 'onu.authorized-columns-v2', startedAt);
      if (!res.ok || !body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.data)) {
        throw new HttpError(502, 'AdminOLT devolvió una respuesta inesperada', 'ADMINOLT_CONTRACT_ERROR');
      }

      const matched = findExactHubOnuRow(body.data, target.sourceName);

      session.lastActivityAt = now();
      logEvent('info', {
        action: 'onu.authorized-columns-v2',
        status: Number(res.status ?? 200),
        ok: true,
        count: matched ? 1 : 0,
        durationMs: Math.max(0, now() - startedAt),
      });

      return {
        expired: false,
        value: normalizeHubOnuEntry(target, matched),
      };
    }, session);
  }

  async function fetchFreshSnapshot(session) {
    const { monitoredCatalog, excludedCount } = await fetchOltCatalog(session);
    const monitoredIds = new Set(
      monitoredCatalog.map((olt) => Number(olt.id)).filter((id) => Number.isFinite(id) && id > 0)
    );
    const liveStatusById = await fetchLiveOltStatuses(monitoredIds, session);
    const olts = monitoredCatalog.map((rawOlt) =>
      normalizeOltEntry(rawOlt, liveStatusById.get(Number(rawOlt.id)) || null)
    );

    const hubOnus = await Promise.all(
      MONITORED_HUB_ONUS.map((target) => fetchHubOnu(target, session))
    );

    const snapshot = {
      olts,
      hubOnus,
      excludedCount,
      fetchedAt: new Date(now()).toISOString(),
    };

    snapshotCache = snapshot;
    snapshotAt = now();
    return { ...snapshot, fromCache: false };
  }

  async function fetchMonitorSnapshot({ forceRefresh = false } = {}) {
    assertConfigured();

    if (!forceRefresh && snapshotCache && now() - snapshotAt < cacheTtlMs) {
      return { ...snapshotCache, fromCache: true };
    }

    const session = createCallSession();
    return fetchFreshSnapshot(session);
  }

  async function keepAlive() {
    assertConfigured();

    const session = createCallSession();
    return withSessionRetry(async () => {
      const startedAt = now();
      const res = await rawRequest('/api/onu/get-onu-dashboard-stats/', {
        method: 'GET',
        headers: {
          Referer: `${baseUrl}/`,
          'X-Requested-With': 'XMLHttpRequest',
        },
        session,
      });

      if (classifyAuthOrExpiry(res, 'api.onu.dashboard-stats', startedAt, session) === 'expired') {
        return { expired: true, value: null };
      }

      await parseJsonBody(res, 'api.onu.dashboard-stats', startedAt);
      if (!res.ok) {
        throw new HttpError(502, 'AdminOLT devolvió una respuesta inesperada', 'ADMINOLT_CONTRACT_ERROR');
      }
      session.lastActivityAt = now();
      logEvent('info', {
        action: 'api.onu.dashboard-stats',
        status: Number(res.status ?? 200),
        ok: true,
        durationMs: Math.max(0, now() - startedAt),
      });

      return {
        expired: false,
        value: {
          ok: true,
          checkedAt: new Date(now()).toISOString(),
        },
      };
    }, session);
  }

  return {
    fetchMonitorSnapshot,
    keepAlive,
    clearState,
  };
}

/**
 * Returns a cached AdminOLT client keyed by base URL and case-insensitive username.
 */
export function getAdminOltClient(env, overrides = {}) {
  const baseUrl = cleanStr(overrides.baseUrl || env?.ADMINOLT_BASE_URL || DEFAULT_BASE_URL).replace(
    /\/+$/,
    ''
  );
  const user = cleanStr(overrides.user ?? env?.ADMINOLT_USER);
  const password = String(overrides.password ?? env?.ADMINOLT_PASSWORD ?? '');

  if (!user || !password) {
    return createAdminOltClient({ baseUrl, user, password, ...overrides });
  }

  const key = `${baseUrl}|${user.toLowerCase()}`;
  if (!clientCache.has(key)) {
    clientCache.set(key, createAdminOltClient({ baseUrl, user, password, ...overrides }));
  }
  return clientCache.get(key);
}

/**
 * Clears module-level cached AdminOLT clients (used in unit tests).
 */
export function resetAdminOltClients() {
  clientCache.clear();
}
