import { DEFAULT_API_BASE } from '../config.js';

/**
 * Structured error thrown when a technician portal API request fails.
 */
export class TecnicoApiError extends Error {
  constructor(message, { status = 0, code = null, details = null } = {}) {
    super(message);
    this.name = 'TecnicoApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function normalizeApiBase(apiBase) {
  const raw = typeof apiBase === 'string' ? apiBase.trim() : '';
  const selected = raw === '' ? DEFAULT_API_BASE : raw;
  const trimmed = selected.replace(/\/+$/, '');
  return trimmed || DEFAULT_API_BASE;
}

/**
 * Builds a normalized API URL rooted at `/api/...` (or the given absolute origin) with optional query params.
 */
export function buildTecnicoApiUrl(apiBase, endpointPath, params = {}) {
  const base = normalizeApiBase(apiBase);
  const cleanPath = String(endpointPath ?? '').trim().replace(/^\/+/, '');
  const fullPath = cleanPath ? `${base}/${cleanPath}` : base;

  const search = new URLSearchParams();
  if (params && typeof params === 'object') {
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null || String(value).trim() === '') {
        continue;
      }
      search.set(key, String(value).trim());
    }
  }

  const query = search.toString();
  return query ? `${fullPath}?${query}` : fullPath;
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

async function requestTecnicoJson(
  url,
  { method = 'GET', token = '', body } = {},
  fetchImpl = globalThis.fetch
) {
  if (typeof fetchImpl !== 'function') {
    throw new TecnicoApiError('Cliente HTTP no disponible', { code: 'FETCH_UNAVAILABLE' });
  }

  const headers = { Accept: 'application/json' };
  const cleanToken = String(token ?? '').trim();
  if (cleanToken) {
    headers.Authorization = `Bearer ${cleanToken}`;
  }

  const init = {
    method,
    cache: 'no-store',
    headers,
  };

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  const res = await fetchImpl(url, init);
  const payload = await parseJsonSafe(res);

  if (!res.ok || payload?.ok === false) {
    const message =
      (payload && (payload.error || payload.message)) || `HTTP ${res.status || 'Error'}`;
    throw new TecnicoApiError(message, {
      status: Number(res.status || 0),
      code: payload?.code ?? null,
      details: payload?.details ?? null,
    });
  }

  return payload;
}

/**
 * Authenticates a technician clave using scope `'tecnico'`.
 */
export async function loginTecnico(apiBase, clave, fetchImpl = globalThis.fetch) {
  const url = buildTecnicoApiUrl(apiBase, 'auth/login');
  return requestTecnicoJson(
    url,
    {
      method: 'POST',
      body: { clave: String(clave ?? '').trim(), scope: 'tecnico' },
    },
    fetchImpl
  );
}

/**
 * Validates and fetches the authenticated technician profile.
 */
export async function fetchTecnicoMe(apiBase, token, fetchImpl = globalThis.fetch) {
  const url = buildTecnicoApiUrl(apiBase, 'auth/me');
  return requestTecnicoJson(url, { method: 'GET', token }, fetchImpl);
}

/**
 * Fetches derivations assigned to the authenticated technician.
 */
export async function fetchTecnicoDerivaciones(
  apiBase,
  token,
  { estado, q } = {},
  fetchImpl = globalThis.fetch
) {
  const url = buildTecnicoApiUrl(apiBase, 'tecnico/derivaciones', { estado, q });
  return requestTecnicoJson(url, { method: 'GET', token }, fetchImpl);
}

/**
 * Stamps `visto_at` (first-seen timestamp) on visible derivations for the authenticated technician.
 */
export async function markTecnicoDerivacionesVisto(
  apiBase,
  token,
  ids,
  fetchImpl = globalThis.fetch
) {
  const url = buildTecnicoApiUrl(apiBase, 'tecnico/derivaciones/visto');
  return requestTecnicoJson(
    url,
    {
      method: 'POST',
      token,
      body: { ids: Array.isArray(ids) ? ids : [] },
    },
    fetchImpl
  );
}

/**
 * Confirms receipt of an assigned derivation (`EN_PROCESO` + `recibido: true`).
 */
export async function confirmTecnicoDerivacionRecibido(
  apiBase,
  token,
  id,
  fetchImpl = globalThis.fetch
) {
  const cleanId = encodeURIComponent(String(id ?? '').trim());
  const url = buildTecnicoApiUrl(apiBase, `tecnico/derivaciones/${cleanId}`);
  return requestTecnicoJson(
    url,
    {
      method: 'PATCH',
      token,
      body: { estado: 'EN_PROCESO', recibido: true },
    },
    fetchImpl
  );
}

/**
 * Marks a derivation as finalized (`RESUELTO` + `finalizado: true`).
 */
export async function finalizeTecnicoDerivacion(
  apiBase,
  token,
  id,
  fetchImpl = globalThis.fetch
) {
  const cleanId = encodeURIComponent(String(id ?? '').trim());
  const url = buildTecnicoApiUrl(apiBase, `tecnico/derivaciones/${cleanId}`);
  return requestTecnicoJson(
    url,
    {
      method: 'PATCH',
      token,
      body: { estado: 'RESUELTO', finalizado: true },
    },
    fetchImpl
  );
}

/**
 * Saves a technician comment (`observacionArea`) without changing receipt status.
 */
export async function saveTecnicoDerivacionComentario(
  apiBase,
  token,
  id,
  observacionArea,
  fetchImpl = globalThis.fetch
) {
  const cleanId = encodeURIComponent(String(id ?? '').trim());
  const url = buildTecnicoApiUrl(apiBase, `tecnico/derivaciones/${cleanId}`);
  return requestTecnicoJson(
    url,
    {
      method: 'PATCH',
      token,
      body: { observacionArea: String(observacionArea ?? '').trim() },
    },
    fetchImpl
  );
}

/**
 * Updates estado and observacionArea for a technician's assigned derivation.
 */
export async function updateTecnicoDerivacion(
  apiBase,
  token,
  id,
  { estado, observacionArea } = {},
  fetchImpl = globalThis.fetch
) {
  const cleanId = encodeURIComponent(String(id ?? '').trim());
  const url = buildTecnicoApiUrl(apiBase, `tecnico/derivaciones/${cleanId}`);
  return requestTecnicoJson(
    url,
    {
      method: 'PATCH',
      token,
      body: { estado, observacionArea },
    },
    fetchImpl
  );
}

/**
 * Fetches the server VAPID public key configuration for Web Push.
 */
export async function fetchTecnicoPushPublicKey(apiBase, fetchImpl = globalThis.fetch) {
  const url = buildTecnicoApiUrl(apiBase, 'push/public-key');
  return requestTecnicoJson(url, { method: 'GET' }, fetchImpl);
}

/**
 * Registers or refreshes the technician's authenticated Web Push subscription.
 */
export async function subscribeTecnicoPush(
  apiBase,
  token,
  subscription,
  fetchImpl = globalThis.fetch
) {
  const url = buildTecnicoApiUrl(apiBase, 'push/subscribe');
  return requestTecnicoJson(
    url,
    {
      method: 'POST',
      token,
      body: subscription,
    },
    fetchImpl
  );
}

/**
 * Unsubscribes a Web Push endpoint (attaching Bearer token when available).
 */
export async function unsubscribeTecnicoPush(
  apiBase,
  token,
  endpoint,
  fetchImpl = globalThis.fetch
) {
  const url = buildTecnicoApiUrl(apiBase, 'push/unsubscribe');
  return requestTecnicoJson(
    url,
    {
      method: 'POST',
      token,
      body: { endpoint: String(endpoint ?? '').trim() },
    },
    fetchImpl
  );
}
