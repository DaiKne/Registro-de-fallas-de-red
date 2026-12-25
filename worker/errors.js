/**
 * Structured HTTP error and JSON/CORS utilities for Cloudflare Workers.
 */

export class HttpError extends Error {
  constructor(status, message, code = null, details = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details && typeof details === 'object' ? details : {};
  }
}

export function resolveCorsOrigin(requestOrigin, allowedOrigins) {
  if (typeof requestOrigin === 'string' && /[\r\n]/.test(requestOrigin)) {
    return null;
  }

  const normalizedAllowed = [];
  if (Array.isArray(allowedOrigins)) {
    for (const entry of allowedOrigins) {
      if (typeof entry !== 'string' && typeof entry !== 'number') continue;
      const trimmed = String(entry).trim();
      if (trimmed !== '') {
        normalizedAllowed.push(trimmed);
      }
    }
  }

  if (normalizedAllowed.length === 0) {
    return null;
  }

  if (normalizedAllowed.includes('*')) {
    return '*';
  }

  if (requestOrigin === null || requestOrigin === undefined) {
    return null;
  }

  const origin = String(requestOrigin).trim();
  if (origin === '') {
    return null;
  }

  const normalizedOrigin = origin.replace(/\/+$/, '').toLowerCase();
  for (const allowed of normalizedAllowed) {
    const normalizedEntry = allowed.replace(/\/+$/, '').toLowerCase();
    if (normalizedOrigin === normalizedEntry) {
      return origin;
    }
  }

  return null;
}

export function parseJsonObject(rawBody) {
  if (typeof rawBody !== 'string' || rawBody.trim() === '') {
    throw new HttpError(400, 'El cuerpo JSON de la solicitud es obligatorio', 'INVALID_JSON');
  }

  let decoded;
  try {
    decoded = JSON.parse(rawBody);
  } catch {
    throw new HttpError(400, 'JSON inválido en el cuerpo de la solicitud', 'INVALID_JSON');
  }

  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
    throw new HttpError(400, 'El cuerpo JSON debe ser un objeto válido', 'INVALID_JSON');
  }

  return decoded;
}

export function errorPayload(status, message, code = null, details = {}) {
  const body = {
    ok: false,
    error: message,
  };
  if (code !== null && code !== '') {
    body.code = code;
  }
  if (details && typeof details === 'object' && Object.keys(details).length > 0) {
    body.details = details;
  }
  return { status, body };
}

export function applyCorsHeaders(headers, corsOrigin) {
  if (corsOrigin !== null && corsOrigin !== '') {
    headers.set('Access-Control-Allow-Origin', corsOrigin);
    headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization, X-Noc-Role');
    if (corsOrigin !== '*') {
      headers.set('Vary', 'Origin');
    }
  }
}

const D1_QUOTA_ERROR_RE =
  /D1_ERROR.*(exceeded.*limit|daily.*row.*(read|write).*limit|quota)|exceeded D1'?s .*limit/i;
const D1_UNAVAILABLE_ERROR_RE =
  /D1_ERROR.*(overloaded|database is locked|SQLITE_BUSY|network connection lost|reset because its code was updated|temporarily unavailable)/i;

/**
 * Maps known Cloudflare D1 quota or transient availability errors to HTTP 503 HttpError.
 */
export function classifyDatabaseError(err) {
  if (!err) return null;
  const messages = [];
  if (typeof err === 'string') {
    messages.push(err);
  } else {
    if (typeof err.message === 'string') messages.push(err.message);
    if (err.cause && typeof err.cause.message === 'string') messages.push(err.cause.message);
    if (messages.length === 0) messages.push(String(err));
  }

  if (messages.some((msg) => D1_QUOTA_ERROR_RE.test(msg))) {
    return new HttpError(
      503,
      'Límite diario de consultas de la base de datos alcanzado. Intenta nuevamente más tarde.',
      'D1_QUOTA_EXCEEDED',
      { retryable: true }
    );
  }

  if (messages.some((msg) => D1_UNAVAILABLE_ERROR_RE.test(msg))) {
    return new HttpError(
      503,
      'Base de datos temporalmente ocupada. Intenta nuevamente en unos segundos.',
      'D1_UNAVAILABLE',
      { retryable: true }
    );
  }

  return null;
}

export function jsonResponse(body, { status = 200, corsOrigin = null } = {}) {
  const headers = new Headers({
    'Cache-Control': 'no-store, no-cache, must-revalidate',
  });

  applyCorsHeaders(headers, corsOrigin);

  if (status === 204) {
    return new Response(null, { status: 204, headers });
  }

  headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(body), { status, headers });
}
