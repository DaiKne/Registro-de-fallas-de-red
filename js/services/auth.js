import {
  AUTH_ROLES,
  AUTH_SESSION_TTL_MS,
  AUTH_STORAGE_KEY,
  ROLE_ALLOWED_PAGES,
} from '../config.js';
import { loginAuth } from './api.js';

const PIN_ROLE_MAP = Object.freeze({
  wave123: AUTH_ROLES.ANALISTA,
  wave2026: AUTH_ROLES.ADMIN,
});

const ROLE_LABELS = Object.freeze({
  [AUTH_ROLES.SUPERADMIN]: 'Control total',
  [AUTH_ROLES.ADMIN]: 'Coordinador',
  [AUTH_ROLES.ANALISTA]: 'Analista',
  [AUTH_ROLES.TECNICO]: 'Técnico',
});

function resolveSessionStorage(storage) {
  if (storage !== undefined) {
    return storage;
  }
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * Validates a raw PIN string (trimmed, exact case-sensitive match) and returns the role or null.
 */
export function authenticatePin(pin) {
  const normalized = String(pin ?? '').trim();
  if (!normalized) {
    return null;
  }
  return Object.prototype.hasOwnProperty.call(PIN_ROLE_MAP, normalized)
    ? PIN_ROLE_MAP[normalized]
    : null;
}

/**
 * Returns the human-readable label for a role ('Administrador' | 'Analista' | '').
 */
export function getRoleLabel(role) {
  return Object.prototype.hasOwnProperty.call(ROLE_LABELS, role)
    ? ROLE_LABELS[role]
    : '';
}

/**
 * Returns the immutable list of allowed page keys for a role.
 */
export function getAllowedPages(role) {
  return Object.prototype.hasOwnProperty.call(ROLE_ALLOWED_PAGES, role)
    ? ROLE_ALLOWED_PAGES[role]
    : [];
}

/**
 * Checks whether a role is allowed to access the given page key.
 */
export function isPageAllowed(role, pageName) {
  return getAllowedPages(role).includes(pageName);
}

/**
 * Clears any persisted session from sessionStorage.
 */
export function clearSession({ storage } = {}) {
  const targetStorage = resolveSessionStorage(storage);
  if (!targetStorage) return;
  try {
    if (typeof targetStorage.removeItem === 'function') {
      targetStorage.removeItem(AUTH_STORAGE_KEY);
    } else if (typeof targetStorage.setItem === 'function') {
      targetStorage.setItem(AUTH_STORAGE_KEY, '');
    }
  } catch {
    // Ignore storage access errors
  }
}

/**
 * Creates and persists a session for a valid role with a 6-hour TTL in sessionStorage.
 */
export function createSession(
  role,
  {
    storage,
    now = Date.now(),
    token = '',
    userId = null,
    nombre = '',
    area = null,
  } = {}
) {
  if (!Object.prototype.hasOwnProperty.call(ROLE_ALLOWED_PAGES, role)) {
    return null;
  }
  const createdAt = Number.isFinite(now) ? now : Date.now();
  const normalizedToken = typeof token === 'string' ? token : '';
  const numericUserId =
    userId !== null &&
    userId !== undefined &&
    Number.isInteger(Number(userId)) &&
    Number(userId) > 0
      ? Number(userId)
      : null;
  const normalizedNombre = typeof nombre === 'string' ? nombre : '';
  const normalizedArea =
    area !== null && area !== undefined && String(area).trim() !== ''
      ? String(area).trim()
      : null;

  const session = {
    role,
    token: normalizedToken,
    userId: numericUserId,
    nombre: normalizedNombre,
    area: normalizedArea,
    createdAt,
    expiresAt: createdAt + AUTH_SESSION_TTL_MS,
  };
  const targetStorage = resolveSessionStorage(storage);
  if (targetStorage && typeof targetStorage.setItem === 'function') {
    try {
      targetStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
    } catch {
      // Ignore storage quota or private-mode errors
    }
  }
  return session;
}

/**
 * Authenticates a PIN locally and creates a persisted session when valid.
 */
export function loginWithPin(pin, { storage, now = Date.now() } = {}) {
  const role = authenticatePin(pin);
  if (!role) {
    return { ok: false, session: null };
  }
  const session = createSession(role, { storage, now });
  return { ok: Boolean(session), session };
}

/**
 * Authenticates a clave against POST /api/auth/login and persists the server-issued session.
 */
export async function loginWithClaveApi(
  apiBase,
  pin,
  { scope = 'noc', storage, fetchImpl = globalThis.fetch } = {}
) {
  const normalized = String(pin ?? '').trim();
  if (!normalized) {
    return {
      ok: false,
      session: null,
      status: 400,
      code: 'MISSING_CLAVE',
      error: 'Ingresa tu PIN de acceso.',
    };
  }

  let authResult;
  try {
    authResult = await loginAuth(apiBase, { clave: normalized, scope }, fetchImpl);
  } catch (err) {
    if (err?.name === 'ApiError') {
      return {
        ok: false,
        session: null,
        status: Number(err.status || 0),
        code: err.code || null,
        error: err.message || 'Error de autenticación',
      };
    }
    return {
      ok: false,
      session: null,
      status: 0,
      code: 'NETWORK_ERROR',
      error: 'No se pudo validar el acceso con el servidor.',
    };
  }

  const user = authResult?.user;
  const role = String(user?.rol ?? '').trim().toLowerCase();
  const token = String(authResult?.token ?? '').trim();
  if (!token || !Object.prototype.hasOwnProperty.call(ROLE_ALLOWED_PAGES, role)) {
    return {
      ok: false,
      session: null,
      status: 500,
      code: 'INVALID_LOGIN_RESPONSE',
      error: 'Respuesta de autenticación inválida del servidor.',
    };
  }

  const session = createSession(role, {
    storage,
    token,
    userId: user?.id ?? null,
    nombre: user?.nombre ?? '',
    area: user?.area ?? null,
  });
  if (!session) {
    return {
      ok: false,
      session: null,
      status: 403,
      code: 'INVALID_ROLE',
      error: 'Rol no permitido para este panel.',
    };
  }

  return { ok: true, session };
}

/**
 * Loads and validates the current session from sessionStorage, clearing invalid or expired sessions.
 */
export function loadSession({ storage, now = Date.now() } = {}) {
  const targetStorage = resolveSessionStorage(storage);
  if (!targetStorage || typeof targetStorage.getItem !== 'function') {
    return null;
  }
  let raw = '';
  try {
    raw = targetStorage.getItem(AUTH_STORAGE_KEY) || '';
  } catch {
    return null;
  }
  if (!raw) {
    return null;
  }

  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    clearSession({ storage: targetStorage });
    return null;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    clearSession({ storage: targetStorage });
    return null;
  }

  const { role, createdAt, expiresAt } = parsed;
  const currentNow = Number.isFinite(now) ? now : Date.now();
  const validRole = Object.prototype.hasOwnProperty.call(ROLE_ALLOWED_PAGES, role);
  const validTimes =
    typeof createdAt === 'number' &&
    typeof expiresAt === 'number' &&
    Number.isFinite(createdAt) &&
    Number.isFinite(expiresAt) &&
    createdAt > 0 &&
    expiresAt > createdAt &&
    expiresAt - createdAt <= AUTH_SESSION_TTL_MS;

  if (!validRole || !validTimes || currentNow >= expiresAt) {
    clearSession({ storage: targetStorage });
    return null;
  }

  const token = typeof parsed.token === 'string' ? parsed.token : '';
  const userId =
    parsed.userId !== null &&
    parsed.userId !== undefined &&
    Number.isInteger(Number(parsed.userId)) &&
    Number(parsed.userId) > 0
      ? Number(parsed.userId)
      : null;
  const nombre = typeof parsed.nombre === 'string' ? parsed.nombre : '';
  const area =
    parsed.area !== null && parsed.area !== undefined && String(parsed.area).trim() !== ''
      ? String(parsed.area).trim()
      : null;

  return {
    role,
    token,
    userId,
    nombre,
    area,
    createdAt,
    expiresAt,
  };
}

/**
 * Returns the Bearer token from the active persisted session, or an empty string.
 */
export function getSessionToken({ storage, now = Date.now() } = {}) {
  return loadSession({ storage, now })?.token || '';
}

/**
 * Returns remaining milliseconds before session expiration (clamped to >= 0).
 */
export function getSessionRemainingMs(session, now = Date.now()) {
  const expiresAt = Number(session?.expiresAt ?? 0);
  const currentNow = Number.isFinite(now) ? now : Date.now();
  if (!Number.isFinite(expiresAt) || expiresAt <= currentNow) {
    return 0;
  }
  return expiresAt - currentNow;
}
