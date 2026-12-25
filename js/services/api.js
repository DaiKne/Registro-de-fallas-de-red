import { DEFAULT_API_BASE } from '../config.js';
import { getSessionToken } from './auth.js';

/**
 * Structured error thrown when the MySQL/PHP REST API responds with an error status.
 */
export class ApiError extends Error {
  constructor(message, { status = 0, code = null, details = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * Builds a normalized REST API endpoint URL with optional query parameters,
 * ignoring undefined, null, and empty-string parameter values.
 */
export function buildApiUrl(apiBase, endpointPath, params = {}) {
  const rawBase = typeof apiBase === 'string' ? apiBase.trim() : '';
  const base = rawBase === '' ? DEFAULT_API_BASE : rawBase.replace(/\/+$/, '');
  const rawPath = String(endpointPath ?? '').trim().replace(/^\/+/, '');
  const path = rawPath ? `/${rawPath}` : '';
  const url = `${base}${path}` || '/';

  const search = new URLSearchParams();
  if (params && typeof params === 'object') {
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null || value === '') {
        continue;
      }
      search.set(key, String(value));
    }
  }

  const queryString = search.toString();
  if (!queryString) {
    return url;
  }
  return `${url}${url.includes('?') ? '&' : '?'}${queryString}`;
}

async function parseJsonSafe(response) {
  if (!response || typeof response.json !== 'function') {
    return null;
  }
  try {
    return await response.json();
  } catch {
    return null;
  }
}

let unauthorizedHandler = null;

/**
 * Registers a callback invoked whenever an authenticated API request receives HTTP 401.
 */
export function setUnauthorizedHandler(handler) {
  unauthorizedHandler = typeof handler === 'function' ? handler : null;
}

function buildApiError(response, body) {
  const status = response?.status ?? 0;
  const message =
    (body && (body.error || body.message)) || `HTTP ${status || 'Error'}`;
  const code = body?.code ?? null;
  const details = body?.details ?? null;
  return new ApiError(message, { status, code, details });
}

async function requestJson(
  url,
  { method = 'GET', body, allowStatuses = [], headers: customHeaders = {}, authToken } = {},
  fetchImpl = globalThis.fetch
) {
  const headers = { Accept: 'application/json', ...customHeaders };
  const hasAuthHeader = Object.keys(headers).some(
    (key) => key.toLowerCase() === 'authorization'
  );
  if (!hasAuthHeader && authToken !== false) {
    const resolvedToken =
      typeof authToken === 'string' && authToken.trim() !== ''
        ? authToken.trim()
        : getSessionToken();
    if (resolvedToken) {
      headers.Authorization = `Bearer ${resolvedToken}`;
    }
  }
  const options = {
    method,
    cache: 'no-store',
    headers,
  };

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }

  const response = await fetchImpl(url, options);
  const parsed =
    response?.status === 204 ? null : await parseJsonSafe(response);

  if (!response.ok && !allowStatuses.includes(response.status)) {
    const apiErr = buildApiError(response, parsed);
    if (response.status === 401 && authToken !== false && unauthorizedHandler) {
      try {
        unauthorizedHandler(apiErr);
      } catch {
        // Ignore handler errors so caller still receives ApiError
      }
    }
    throw apiErr;
  }

  if (
    response.ok &&
    response.status !== 204 &&
    (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
  ) {
    throw new ApiError('Respuesta JSON inválida del servidor', {
      status: response.status,
      code: 'INVALID_JSON',
    });
  }

  return { response, body: parsed };
}

/**
 * Checks API and MySQL database connectivity and schema capabilities (GET /health).
 */
export async function fetchHealth(apiBase, fetchImpl = globalThis.fetch) {
  const url = buildApiUrl(apiBase, '/health', { t: Date.now() });
  const { body } = await requestJson(url, { method: 'GET' }, fetchImpl);
  return {
    ok: Boolean(body?.ok),
    database: body?.database ?? 'unknown',
    capabilities:
      body?.capabilities && typeof body.capabilities === 'object'
        ? body.capabilities
        : {},
  };
}

/**
 * Fetches normalized catalog lists from GET /catalogs.
 */
export async function fetchCatalogs(apiBase, fetchImpl = globalThis.fetch) {
  const url = buildApiUrl(apiBase, '/catalogs', { t: Date.now() });
  const { body } = await requestJson(url, { method: 'GET' }, fetchImpl);
  const data =
    body?.data && typeof body.data === 'object' && !Array.isArray(body.data)
      ? body.data
      : body;
  return {
    analistas: Array.isArray(data?.analistas) ? data.analistas : [],
    tiposFalla: Array.isArray(data?.tiposFalla) ? data.tiposFalla : [],
    equipos: Array.isArray(data?.equipos) ? data.equipos : [],
  };
}

/**
 * Fetches failure records from GET /registros with optional incremental and search filters.
 */
export async function fetchRegistros(
  apiBase,
  { sinceId, estado, q, limit, skipTotal = false } = {},
  fetchImpl = globalThis.fetch
) {
  const url = buildApiUrl(apiBase, '/registros', {
    since_id: sinceId,
    estado,
    q,
    limit,
    skip_total: skipTotal ? '1' : undefined,
    t: Date.now(),
  });
  const { body } = await requestJson(url, { method: 'GET' }, fetchImpl);
  return {
    data: Array.isArray(body?.data) ? body.data : [],
    maxId: Number(body?.maxId ?? 0),
    totalCount: body?.totalCount === null ? null : Number(body?.totalCount ?? 0),
  };
}

/**
 * Creates a new failure event record via POST /registros with JSON payload.
 */
export async function createRegistro(
  apiBase,
  payload,
  fetchImpl = globalThis.fetch
) {
  const url = buildApiUrl(apiBase, '/registros');
  const { body } = await requestJson(
    url,
    { method: 'POST', body: payload ?? {} },
    fetchImpl
  );
  return {
    ok: body?.ok !== false,
    data: body?.data ?? null,
    id: body?.id ?? payload?.id ?? '',
    corr: body?.corr ?? '',
    reassigned: Boolean(body?.reassigned),
    deduplicated: Boolean(body?.deduplicated),
  };
}

/**
 * Persists a shift-closing report via POST /cierres, gracefully handling HTTP 501 MIGRATION_REQUIRED.
 */
export async function saveCierreJornada(
  apiBase,
  payload,
  fetchImpl = globalThis.fetch
) {
  const url = buildApiUrl(apiBase, '/cierres');
  const { response, body } = await requestJson(
    url,
    { method: 'POST', body: payload ?? {}, allowStatuses: [501] },
    fetchImpl
  );

  if (response.status === 501) {
    return {
      ok: false,
      persisted: false,
      id: null,
      code: body?.code || 'MIGRATION_REQUIRED',
      message:
        body?.error ||
        body?.message ||
        'La tabla cierres_jornada no está instalada',
    };
  }

  return {
    ok: body?.ok !== false,
    persisted: body?.persisted !== false,
    id: body?.id ?? null,
    data: body?.data ?? null,
    storage: body?.storage ?? null,
  };
}

/**
 * Lists persisted shift-closing reports via GET /cierres with optional limit and month filters.
 */
export async function fetchCierres(
  apiBase,
  optionsOrFetch = {},
  fetchImpl = globalThis.fetch
) {
  const isFn = typeof optionsOrFetch === 'function';
  const options = !isFn && optionsOrFetch && typeof optionsOrFetch === 'object' ? optionsOrFetch : {};
  const resolvedFetch = isFn ? optionsOrFetch : fetchImpl;
  const { limit, month } = options;

  const url = buildApiUrl(apiBase, '/cierres', {
    limit,
    month,
    t: Date.now(),
  });
  const { body } = await requestJson(url, { method: 'GET' }, resolvedFetch);
  return {
    data: Array.isArray(body?.data) ? body.data : [],
    migrationRequired: Boolean(body?.migrationRequired),
    storage: body?.storage ?? null,
  };
}

const VALID_CATALOG_RESOURCES = new Set(['analistas', 'equipos', 'tipos-falla']);

function normalizeCatalogResource(resource) {
  const clean = String(resource ?? '').trim();
  if (!VALID_CATALOG_RESOURCES.has(clean)) {
    throw new ApiError(`Recurso de catálogo inválido: ${clean}`, {
      status: 400,
      code: 'INVALID_CATALOG_RESOURCE',
    });
  }
  return clean;
}

/**
 * Creates a catalog item via POST /catalogs/{resource}.
 */
export async function createCatalogItem(
  apiBase,
  resource,
  payload,
  fetchImpl = globalThis.fetch
) {
  const validResource = normalizeCatalogResource(resource);
  const url = buildApiUrl(apiBase, `/catalogs/${validResource}`);
  const { body } = await requestJson(
    url,
    { method: 'POST', body: payload ?? {} },
    fetchImpl
  );
  return {
    ok: body?.ok !== false,
    data: body?.data ?? null,
  };
}

/**
 * Updates a catalog item via PUT /catalogs/{resource}/{id}.
 */
export async function updateCatalogItem(
  apiBase,
  resource,
  id,
  payload,
  fetchImpl = globalThis.fetch
) {
  const validResource = normalizeCatalogResource(resource);
  const url = buildApiUrl(apiBase, `/catalogs/${validResource}/${encodeURIComponent(id)}`);
  const { body } = await requestJson(
    url,
    { method: 'PUT', body: payload ?? {} },
    fetchImpl
  );
  return {
    ok: body?.ok !== false,
    data: body?.data ?? null,
  };
}

/**
 * Deletes a catalog item via DELETE /catalogs/{resource}/{id}.
 */
export async function deleteCatalogItem(
  apiBase,
  resource,
  id,
  fetchImpl = globalThis.fetch
) {
  const validResource = normalizeCatalogResource(resource);
  const url = buildApiUrl(apiBase, `/catalogs/${validResource}/${encodeURIComponent(id)}`);
  const { body } = await requestJson(
    url,
    { method: 'DELETE' },
    fetchImpl
  );
  return {
    ok: body?.ok !== false,
    id: body?.id ?? id,
    deleted: body?.deleted !== false,
  };
}

/**
 * Fetches read-only technical orders from SaePlus via GET /noc/ordenes.
 */
export async function fetchNocOrdenes(
  apiBase,
  { refresh = false } = {},
  fetchImpl = globalThis.fetch
) {
  const url = buildApiUrl(apiBase, '/noc/ordenes', {
    refresh: refresh ? '1' : undefined,
    t: Date.now(),
  });
  const { body } = await requestJson(url, { method: 'GET' }, fetchImpl);
  return {
    data: Array.isArray(body?.data) ? body.data : [],
    totalCount: Number(body?.totalCount ?? 0),
    returnedCount: Number(body?.returnedCount ?? (Array.isArray(body?.data) ? body.data.length : 0)),
    truncated: Boolean(body?.truncated),
    fetchedAt: String(body?.fetchedAt ?? ''),
    ...(body?.queriedAt ? { queriedAt: String(body.queriedAt) } : {}),
    fromCache: Boolean(body?.fromCache),
    ...(body?.disabled === true
      ? {
          disabled: true,
          disabledAt: body?.disabledAt ?? null,
          disabledBy: body?.disabledBy ?? null,
        }
      : {}),
  };
}

/**
 * Fetches finalized NOC orders persisted in `ordenes_sae` (Admin-only via X-Noc-Role header).
 */
export async function fetchOrdenesSae(
  apiBase,
  { month, analistaId, q, limit, role = '', sync = false } = {},
  fetchImpl = globalThis.fetch
) {
  const url = buildApiUrl(apiBase, '/ordenes-sae', {
    month,
    analista_id: analistaId,
    q,
    limit,
    sync: sync ? '1' : '',
    t: Date.now(),
  });
  const extraHeaders = {};
  if (String(role || '').trim().toLowerCase() === 'admin') {
    extraHeaders['X-Noc-Role'] = 'admin';
  }
  const { body } = await requestJson(
    url,
    { method: 'GET', headers: extraHeaders },
    fetchImpl
  );
  const stats =
    body?.stats && typeof body.stats === 'object' && !Array.isArray(body.stats)
      ? body.stats
      : {};
  return {
    data: Array.isArray(body?.data) ? body.data : [],
    stats: {
      total: Number(stats.total ?? (Array.isArray(body?.data) ? body.data.length : 0)),
      activeTracking: Number(stats.activeTracking ?? 0),
      avgMinutes:
        stats.avgMinutes !== null &&
        stats.avgMinutes !== undefined &&
        Number.isFinite(Number(stats.avgMinutes))
          ? Number(stats.avgMinutes)
          : null,
      withinSla: Number(stats.withinSla ?? 0),
      outsideSla: Number(stats.outsideSla ?? 0),
    },
  };
}

/**
 * Fetches normalized OLT and HUB ONU live status from GET /adminolt/status.
 */
export async function fetchAdminOltStatus(
  apiBase,
  { refresh = false } = {},
  fetchImpl = globalThis.fetch
) {
  const url = buildApiUrl(apiBase, '/adminolt/status', {
    refresh: refresh ? '1' : undefined,
    t: Date.now(),
  });
  const { body } = await requestJson(url, { method: 'GET' }, fetchImpl);
  const data =
    body?.data && typeof body.data === 'object' && !Array.isArray(body.data)
      ? body.data
      : null;
  return {
    olts: Array.isArray(data?.olts) ? data.olts : [],
    hubOnus: Array.isArray(data?.hubOnus) ? data.hubOnus : [],
    excludedCount: Number(body?.excludedCount ?? 0),
    fetchedAt: String(body?.fetchedAt ?? ''),
    fromCache: Boolean(body?.fromCache),
    ...(Array.isArray(body?.mutedNotificationKeys)
      ? { mutedNotificationKeys: body.mutedNotificationKeys }
      : {}),
    ...(body?.disabled === true
      ? {
          disabled: true,
          disabledAt: body?.disabledAt ?? null,
          disabledBy: body?.disabledBy ?? null,
        }
      : {}),
  };
}

/**
 * Fetches persisted SmartOLT snapshot, freshness, and agent health from GET /smartolt/status.
 */
export async function fetchSmartOltStatus(
  apiBase,
  fetchImpl = globalThis.fetch
) {
  const url = buildApiUrl(apiBase, '/smartolt/status', { t: Date.now() });
  const { body } = await requestJson(url, { method: 'GET' }, fetchImpl);
  const data =
    body?.data && typeof body.data === 'object' && !Array.isArray(body.data)
      ? body.data
      : null;
  const agentHealth =
    body?.agentHealth &&
    typeof body.agentHealth === 'object' &&
    !Array.isArray(body.agentHealth)
      ? body.agentHealth
      : { status: 'unknown' };
  const rawAge = body?.ageSeconds;
  const ageSeconds =
    rawAge !== null && rawAge !== undefined && Number.isFinite(Number(rawAge))
      ? Number(rawAge)
      : null;

  return {
    ok: body?.ok !== false,
    hasData: Boolean(body?.hasData && data),
    stale: body?.stale !== undefined ? Boolean(body.stale) : true,
    ageSeconds,
    agentHealth,
    data,
    collectedAt: body?.collectedAt ?? null,
    receivedAt: body?.receivedAt ?? null,
    ...(Array.isArray(body?.mutedNotificationKeys)
      ? { mutedNotificationKeys: body.mutedNotificationKeys }
      : {}),
    ...(body?.disabled === true
      ? {
          disabled: true,
          disabledAt: body?.disabledAt ?? null,
          disabledBy: body?.disabledBy ?? null,
        }
      : {}),
  };
}

/**
 * Fetches the server VAPID public key configuration via GET /push/public-key.
 * Returns { configured: false, publicKey: '' } when the backend does not expose Push (e.g. PHP/XAMPP).
 */
export async function fetchPushPublicKey(apiBase, fetchImpl = globalThis.fetch) {
  const url = buildApiUrl(apiBase, '/push/public-key', { t: Date.now() });
  try {
    const { response, body } = await requestJson(
      url,
      { method: 'GET', allowStatuses: [404, 501] },
      fetchImpl
    );
    if (!response.ok) {
      return { configured: false, publicKey: '' };
    }
    const configured = Boolean(body?.configured && body?.publicKey);
    return {
      configured,
      publicKey: configured ? String(body.publicKey) : '',
    };
  } catch {
    return { configured: false, publicKey: '' };
  }
}

/**
 * Registers or updates a Web Push subscription via POST /push/subscribe.
 */
export async function subscribePush(apiBase, subscription, fetchImpl = globalThis.fetch) {
  const url = buildApiUrl(apiBase, '/push/subscribe');
  const { body } = await requestJson(
    url,
    { method: 'POST', body: subscription ?? {} },
    fetchImpl
  );
  return {
    ok: body?.ok !== false,
    subscribed: body?.subscribed !== false,
    endpoint: String(body?.endpoint ?? subscription?.endpoint ?? ''),
  };
}

/**
 * Removes a Web Push subscription via POST /push/unsubscribe.
 */
export async function unsubscribePush(
  apiBase,
  endpoint,
  fetchImpl = globalThis.fetch,
  { authToken } = {}
) {
  const url = buildApiUrl(apiBase, '/push/unsubscribe');
  const { body } = await requestJson(
    url,
    { method: 'POST', body: { endpoint: String(endpoint ?? '') }, authToken },
    fetchImpl
  );
  return {
    ok: body?.ok !== false,
    unsubscribed: body?.unsubscribed !== false,
    deleted: Boolean(body?.deleted),
  };
}

/**
 * Lists persisted notifications in JSON format from GET /notificaciones.
 */
export async function fetchNotificaciones(
  apiBase,
  {
    sinceId = '',
    month = '',
    date = '',
    categoria = '',
    tipo = '',
    destino = '',
    q = '',
    page = '',
    limit = 200,
  } = {},
  fetchImpl = globalThis.fetch
) {
  const url = buildApiUrl(apiBase, '/notificaciones', {
    since_id: sinceId,
    month,
    date,
    categoria,
    tipo,
    destino,
    q,
    page,
    limit,
    t: Date.now(),
  });
  const { body } = await requestJson(url, { method: 'GET' }, fetchImpl);
  const data = Array.isArray(body?.data) ? body.data : [];
  const total = Number(body?.total ?? data.length);
  const effectiveLimit = Number(body?.limit ?? limit) || 200;
  const effectivePage = Number(body?.page ?? (Number(page) > 0 ? Number(page) : 1));
  const totalPages = Number(
    body?.totalPages ?? Math.max(1, Math.ceil(total / Math.max(1, effectiveLimit)))
  );
  const hasMore =
    body?.hasMore !== undefined ? Boolean(body.hasMore) : effectivePage * effectiveLimit < total;

  return {
    ok: body?.ok !== false,
    data,
    maxId: Number(body?.maxId ?? 0),
    total,
    page: effectivePage,
    limit: effectiveLimit,
    totalPages,
    hasMore,
  };
}

/**
 * Authenticates an access key via POST /auth/login for the given portal scope ('noc' | 'tecnico').
 */
export async function loginAuth(
  apiBase,
  { clave, scope = 'noc' } = {},
  fetchImpl = globalThis.fetch
) {
  const url = buildApiUrl(apiBase, '/auth/login');
  const { body } = await requestJson(
    url,
    {
      method: 'POST',
      body: { clave: String(clave ?? ''), scope },
      authToken: false,
    },
    fetchImpl
  );
  return {
    ok: body?.ok !== false,
    token: String(body?.token ?? ''),
    user: body?.user && typeof body.user === 'object' ? body.user : null,
    createdAt: body?.createdAt ?? null,
    expiresAt: body?.expiresAt ?? null,
  };
}

/**
 * Validates the current Bearer session against GET /auth/me.
 */
export async function fetchAuthMe(apiBase, fetchImpl = globalThis.fetch) {
  const url = buildApiUrl(apiBase, '/auth/me', { t: Date.now() });
  const { body } = await requestJson(url, { method: 'GET' }, fetchImpl);
  return {
    ok: body?.ok !== false,
    user: body?.user && typeof body.user === 'object' ? body.user : null,
    expiresAt: body?.expiresAt ?? null,
  };
}

/**
 * Lists user accounts visible to the active actor role via GET /usuarios.
 */
export async function fetchUsuarios(apiBase, fetchImpl = globalThis.fetch) {
  const url = buildApiUrl(apiBase, '/usuarios', { t: Date.now() });
  const { body } = await requestJson(url, { method: 'GET' }, fetchImpl);
  return {
    ok: body?.ok !== false,
    data: Array.isArray(body?.data) ? body.data : [],
  };
}

/**
 * Creates a user account via POST /usuarios.
 */
export async function createUsuario(apiBase, payload, fetchImpl = globalThis.fetch) {
  const url = buildApiUrl(apiBase, '/usuarios');
  const { body } = await requestJson(
    url,
    { method: 'POST', body: payload ?? {} },
    fetchImpl
  );
  return {
    ok: body?.ok !== false,
    data: body?.data ?? null,
  };
}

/**
 * Updates a user account (and optionally rotates its clave) via PUT /usuarios/{id}.
 */
export async function updateUsuario(apiBase, id, payload, fetchImpl = globalThis.fetch) {
  const url = buildApiUrl(apiBase, `/usuarios/${encodeURIComponent(id)}`);
  const { body } = await requestJson(
    url,
    { method: 'PUT', body: payload ?? {} },
    fetchImpl
  );
  return {
    ok: body?.ok !== false,
    data: body?.data ?? null,
  };
}

/**
 * Deletes a user account via DELETE /usuarios/{id}.
 */
export async function deleteUsuario(apiBase, id, fetchImpl = globalThis.fetch) {
  const url = buildApiUrl(apiBase, `/usuarios/${encodeURIComponent(id)}`);
  const { body } = await requestJson(url, { method: 'DELETE' }, fetchImpl);
  return {
    ok: body?.ok !== false,
    id: body?.id ?? id,
    deleted: body?.deleted !== false,
  };
}

/**
 * Lists active field technicians available for NOC event remissions via GET /derivaciones/destinos.
 */
export async function fetchDerivacionDestinos(apiBase, fetchImpl = globalThis.fetch) {
  const url = buildApiUrl(apiBase, '/derivaciones/destinos', { t: Date.now() });
  const { body } = await requestJson(url, { method: 'GET' }, fetchImpl);
  return Array.isArray(body?.data) ? body.data : [];
}

/**
 * Fetches remitted NOC events and status KPIs via GET /derivaciones.
 */
export async function fetchDerivaciones(
  apiBase,
  { estado, tecnicoUsuarioId, q, month, limit, includeHidden = false } = {},
  fetchImpl = globalThis.fetch
) {
  const url = buildApiUrl(apiBase, '/derivaciones', {
    estado,
    tecnico_usuario_id: tecnicoUsuarioId,
    q,
    month,
    limit,
    include_hidden: includeHidden ? '1' : undefined,
    t: Date.now(),
  });
  const { body } = await requestJson(url, { method: 'GET' }, fetchImpl);
  const data = Array.isArray(body?.data) ? body.data : [];
  const rawStats =
    body?.stats && typeof body.stats === 'object' && !Array.isArray(body.stats)
      ? body.stats
      : {};
  return {
    data,
    stats: {
      total: Number(rawStats.total ?? data.length),
      pendiente: Number(rawStats.pendiente ?? 0),
      enProceso: Number(rawStats.enProceso ?? 0),
      resuelto: Number(rawStats.resuelto ?? 0),
      ocultos: Number(rawStats.ocultos ?? 0),
    },
  };
}

/**
 * Updates a remitted derivation (fields, estado, or hidden flag) via PUT /derivaciones/{id} (superadmin only).
 */
export async function updateDerivacion(
  apiBase,
  id,
  payload,
  fetchImpl = globalThis.fetch
) {
  const url = buildApiUrl(apiBase, `/derivaciones/${encodeURIComponent(id)}`);
  const { body } = await requestJson(
    url,
    { method: 'PUT', body: payload ?? {} },
    fetchImpl
  );
  return {
    ok: body?.ok !== false,
    data: body?.data ?? null,
  };
}

/**
 * Deletes a remitted derivation via DELETE /derivaciones/{id} (superadmin only).
 */
export async function deleteDerivacion(
  apiBase,
  id,
  fetchImpl = globalThis.fetch
) {
  const url = buildApiUrl(apiBase, `/derivaciones/${encodeURIComponent(id)}`);
  const { body } = await requestJson(url, { method: 'DELETE' }, fetchImpl);
  return {
    ok: body?.ok !== false,
    id: body?.id ?? id,
    deleted: body?.deleted !== false,
  };
}

/**
 * Atomically finalizes an active event and creates a technician derivation via POST /derivaciones.
 */
export async function createDerivacion(
  apiBase,
  payload,
  fetchImpl = globalThis.fetch
) {
  const url = buildApiUrl(apiBase, '/derivaciones');
  const { body } = await requestJson(
    url,
    { method: 'POST', body: payload ?? {} },
    fetchImpl
  );
  return {
    ok: body?.ok !== false,
    data: body?.data ?? null,
    registroFinalizado: body?.registroFinalizado ?? null,
  };
}

/**
 * Deletes a persisted finalized order from `ordenes_sae` via DELETE /ordenes-sae/{id} (superadmin only).
 */
export async function deleteOrdenSae(apiBase, id, fetchImpl = globalThis.fetch) {
  const url = buildApiUrl(apiBase, `/ordenes-sae/${encodeURIComponent(id)}`);
  const { body } = await requestJson(url, { method: 'DELETE' }, fetchImpl);
  return {
    ok: body?.ok !== false,
    id: body?.id ?? id,
    deleted: body?.deleted !== false,
  };
}

/**
 * Updates shared fields and/or latest estado of an event via PUT /registros/{corr} (superadmin only).
 */
export async function updateRegistroEvent(apiBase, corr, payload, fetchImpl = globalThis.fetch) {
  const url = buildApiUrl(apiBase, `/registros/${encodeURIComponent(corr)}`);
  const { body } = await requestJson(
    url,
    { method: 'PUT', body: payload ?? {} },
    fetchImpl
  );
  return {
    ok: body?.ok !== false,
    corr: body?.corr ?? corr,
    data: Array.isArray(body?.data) ? body.data : [],
  };
}

/**
 * Permanently deletes an entire event and its history rows via DELETE /registros/{corr} (superadmin only).
 */
export async function deleteRegistroEvent(apiBase, corr, fetchImpl = globalThis.fetch) {
  const url = buildApiUrl(apiBase, `/registros/${encodeURIComponent(corr)}`);
  const { body } = await requestJson(url, { method: 'DELETE' }, fetchImpl);
  return {
    ok: body?.ok !== false,
    corr: body?.corr ?? corr,
    deleted: body?.deleted !== false,
    deletedRows: Number(body?.deletedRows ?? 0),
  };
}

/**
 * Fetches pre-flight readiness checks and data inventory for full backup and teardown (superadmin only).
 */
export async function fetchSystemTeardownStatus(apiBase, fetchImpl = globalThis.fetch) {
  const url = buildApiUrl(apiBase, '/system/teardown/status', { t: Date.now() });
  const { body } = await requestJson(url, { method: 'GET' }, fetchImpl);
  return {
    ...(body && typeof body === 'object' ? body : {}),
    ok: body?.ok !== false,
  };
}

/**
 * Executes verified Google Drive backup followed by KV, D1, and Worker teardown (superadmin only).
 */
export async function executeSystemBackupAndDestroy(
  apiBase,
  { confirmText, clave } = {},
  fetchImpl = globalThis.fetch
) {
  const url = buildApiUrl(apiBase, '/system/backup-and-destroy');
  const { body } = await requestJson(
    url,
    {
      method: 'POST',
      body: { confirmText, clave },
    },
    fetchImpl
  );
  return {
    ...(body && typeof body === 'object' ? body : {}),
    ok: body?.ok !== false,
  };
}

/**
 * Fetches temporary enable/disable state for SaePlus, SmartOLT, and AdminOLT.
 */
export async function fetchSystemIntegrations(apiBase, fetchImpl = globalThis.fetch) {
  const url = buildApiUrl(apiBase, '/system/integrations', { t: Date.now() });
  const { body } = await requestJson(url, { method: 'GET' }, fetchImpl);
  return {
    ok: body?.ok !== false,
    integrations:
      body?.integrations && typeof body.integrations === 'object' ? body.integrations : {},
    allEnabled: Boolean(body?.allEnabled),
    allDisabled: Boolean(body?.allDisabled),
  };
}

/**
 * Updates temporary enable/disable state for SaePlus, SmartOLT, and AdminOLT (superadmin only).
 */
export async function updateSystemIntegrations(
  apiBase,
  payload,
  fetchImpl = globalThis.fetch
) {
  const url = buildApiUrl(apiBase, '/system/integrations');
  const { body } = await requestJson(
    url,
    {
      method: 'PUT',
      body: payload ?? {},
    },
    fetchImpl
  );
  return {
    ok: body?.ok !== false,
    integrations:
      body?.integrations && typeof body.integrations === 'object' ? body.integrations : {},
    allEnabled: Boolean(body?.allEnabled),
    allDisabled: Boolean(body?.allDisabled),
  };
}

/**
 * Fetches unified AdminOLT and SmartOLT equipment/HUB/sectorial notification targets.
 */
export async function fetchSystemNotificationTargets(apiBase, fetchImpl = globalThis.fetch) {
  const url = buildApiUrl(apiBase, '/system/notification-targets', { t: Date.now() });
  const { body } = await requestJson(url, { method: 'GET' }, fetchImpl);
  return {
    ok: body?.ok !== false,
    items: Array.isArray(body?.items) ? body.items : [],
    mutedKeys: {
      adminolt: Array.isArray(body?.mutedKeys?.adminolt) ? body.mutedKeys.adminolt : [],
      smartolt: Array.isArray(body?.mutedKeys?.smartolt) ? body.mutedKeys.smartolt : [],
    },
    summary:
      body?.summary && typeof body.summary === 'object'
        ? body.summary
        : {
            total: 0,
            enabledCount: 0,
            mutedCount: 0,
            bySource: {
              adminolt: { total: 0, enabledCount: 0, mutedCount: 0 },
              smartolt: { total: 0, enabledCount: 0, mutedCount: 0 },
            },
          },
  };
}

/**
 * Updates one or more AdminOLT/SmartOLT notification target mute/enable rules (superadmin only).
 */
export async function updateSystemNotificationTargets(
  apiBase,
  payload,
  fetchImpl = globalThis.fetch
) {
  const url = buildApiUrl(apiBase, '/system/notification-targets');
  const { body } = await requestJson(
    url,
    {
      method: 'PUT',
      body: payload ?? {},
    },
    fetchImpl
  );
  return {
    ok: body?.ok !== false,
    items: Array.isArray(body?.items) ? body.items : [],
    mutedKeys: {
      adminolt: Array.isArray(body?.mutedKeys?.adminolt) ? body.mutedKeys.adminolt : [],
      smartolt: Array.isArray(body?.mutedKeys?.smartolt) ? body.mutedKeys.smartolt : [],
    },
    summary:
      body?.summary && typeof body.summary === 'object'
        ? body.summary
        : {
            total: 0,
            enabledCount: 0,
            mutedCount: 0,
            bySource: {
              adminolt: { total: 0, enabledCount: 0, mutedCount: 0 },
              smartolt: { total: 0, enabledCount: 0, mutedCount: 0 },
            },
          },
  };
}
