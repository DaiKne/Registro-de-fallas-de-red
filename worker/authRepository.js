/**
 * Authentication helpers, HMAC-SHA256 session tokens, and role guards for Worker routes.
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { HttpError } from './errors.js';
import { readScalarString } from './catalogRepository.js';

export const AUTH_SESSION_TTL_MS = 6 * 60 * 60 * 1000;

const CLAVE_HASH_PREFIX = 'registro-noc:clave:v1:';
const DEFAULT_LOCAL_AUTH_SECRET = 'registro-noc-local-dev-secret';
const VALID_SCOPES = new Set(['noc', 'tecnico']);

function getTokenSecret(env) {
  const raw = typeof env?.AUTH_TOKEN_SECRET === 'string' ? env.AUTH_TOKEN_SECRET.trim() : '';
  return raw || DEFAULT_LOCAL_AUTH_SECRET;
}

function normalizeArea(value) {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  return trimmed !== '' ? trimmed : null;
}

/**
 * Hashes an access key using the canonical salted SHA-256 hex scheme.
 */
export function hashClave(clave) {
  const normalized = String(clave ?? '').trim();
  return createHash('sha256')
    .update(`${CLAVE_HASH_PREFIX}${normalized}`, 'utf8')
    .digest('hex');
}

/**
 * Signs a session payload as a base64url HMAC-SHA256 token (<payloadB64>.<sigB64>).
 */
export function signSessionToken(payload, env) {
  const body = {
    sub: Number(payload?.sub),
    rol: String(payload?.rol ?? ''),
    nombre: String(payload?.nombre ?? ''),
    area: normalizeArea(payload?.area),
    iat: Number(payload?.iat),
    exp: Number(payload?.exp),
  };
  const payloadB64 = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
  const sigB64 = createHmac('sha256', getTokenSecret(env))
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sigB64}`;
}

/**
 * Verifies a signed session token's HMAC signature and expiry timestamp.
 */
export function verifySessionToken(token, env, nowMs = Date.now()) {
  if (typeof token !== 'string') return null;
  const trimmed = token.trim();
  if (!trimmed) return null;

  const parts = trimmed.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  let actualSig;
  try {
    actualSig = Buffer.from(sigB64, 'base64url');
  } catch {
    return null;
  }
  if (actualSig.toString('base64url') !== sigB64) {
    return null;
  }

  const expectedSig = createHmac('sha256', getTokenSecret(env)).update(payloadB64).digest();
  if (actualSig.length !== expectedSig.length || !timingSafeEqual(actualSig, expectedSig)) {
    return null;
  }

  let decoded;
  try {
    decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
    return null;
  }

  const sub = Number(decoded.sub);
  const iat = Number(decoded.iat);
  const exp = Number(decoded.exp);
  const rol = typeof decoded.rol === 'string' ? decoded.rol : '';

  if (!Number.isInteger(sub) || sub <= 0 || !rol || !Number.isFinite(iat) || !Number.isFinite(exp)) {
    return null;
  }

  const checkNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  if (exp <= checkNow) {
    return null;
  }

  return {
    sub,
    rol,
    nombre: typeof decoded.nombre === 'string' ? decoded.nombre : '',
    area: normalizeArea(decoded.area),
    iat,
    exp,
  };
}

/**
 * Authenticates a user by clave and portal scope ('noc' or 'tecnico'), issuing a 6-hour token.
 */
export async function loginWithClave(db, env, { clave, scope = 'noc' } = {}) {
  const normalizedScope =
    scope === undefined || scope === null
      ? 'noc'
      : readScalarString(scope, 'scope').toLowerCase();

  if (!VALID_SCOPES.has(normalizedScope)) {
    throw new HttpError(400, 'El alcance de portal debe ser "noc" o "tecnico"', 'INVALID_SCOPE', {
      field: 'scope',
    });
  }

  const claveStr = readScalarString(clave, 'clave');
  if (claveStr === '') {
    throw new HttpError(401, 'Clave de acceso inválida o usuario inactivo', 'INVALID_CREDENTIALS');
  }

  const claveHash = hashClave(claveStr);
  const row = await db
    .prepare('SELECT id, nombre, rol, area, activo FROM usuarios WHERE clave_hash = ? LIMIT 1')
    .bind(claveHash)
    .first();

  if (!row || Number(row.activo) !== 1) {
    throw new HttpError(401, 'Clave de acceso inválida o usuario inactivo', 'INVALID_CREDENTIALS');
  }

  const rol = String(row.rol ?? '').trim().toLowerCase();
  if (normalizedScope === 'noc' && rol === 'tecnico') {
    throw new HttpError(
      403,
      'Los usuarios técnicos deben iniciar sesión en el portal de técnicos',
      'INVALID_PORTAL_ROLE'
    );
  }
  if (normalizedScope === 'tecnico' && rol !== 'tecnico') {
    throw new HttpError(
      403,
      'Este portal es exclusivo para usuarios con rol técnico',
      'INVALID_PORTAL_ROLE'
    );
  }

  const iat = Date.now();
  const exp = iat + AUTH_SESSION_TTL_MS;
  const user = {
    id: Number(row.id),
    nombre: String(row.nombre ?? ''),
    rol,
    area: normalizeArea(row.area),
  };

  const token = signSessionToken(
    {
      sub: user.id,
      rol: user.rol,
      nombre: user.nombre,
      area: user.area,
      iat,
      exp,
    },
    env
  );

  return {
    token,
    user,
    createdAt: new Date(iat).toISOString(),
    expiresAt: new Date(exp).toISOString(),
  };
}

/**
 * Extracts and verifies the Bearer token and checks live user status in D1.
 */
export async function authenticateRequest(request, env, db, { required = false } = {}) {
  const authHeader =
    typeof request?.headers?.get === 'function' ? request.headers.get('Authorization') : null;

  if (authHeader === null || String(authHeader).trim() === '') {
    if (required) {
      throw new HttpError(401, 'Autenticación requerida', 'UNAUTHORIZED');
    }
    return null;
  }

  const match = String(authHeader).trim().match(/^Bearer\s+(.+)$/i);
  const token = match ? match[1].trim() : '';
  if (!token) {
    throw new HttpError(401, 'Token de autenticación inválido', 'UNAUTHORIZED');
  }

  const payload = verifySessionToken(token, env);
  if (!payload) {
    throw new HttpError(401, 'Sesión expirada o token inválido', 'UNAUTHORIZED');
  }

  const row = await db
    .prepare('SELECT id, nombre, rol, area, activo FROM usuarios WHERE id = ? LIMIT 1')
    .bind(payload.sub)
    .first();

  if (!row || Number(row.activo) !== 1) {
    throw new HttpError(401, 'Sesión revocada: usuario inactivo o eliminado', 'UNAUTHORIZED');
  }

  return {
    userId: Number(row.id),
    nombre: String(row.nombre ?? ''),
    rol: String(row.rol ?? '').trim().toLowerCase(),
    area: normalizeArea(row.area),
    token,
    exp: payload.exp,
  };
}

/**
 * Enforces that an authenticated session exists and has one of the allowed roles.
 */
export function requireRoles(session, allowedRoles) {
  if (!session) {
    throw new HttpError(401, 'Autenticación requerida', 'UNAUTHORIZED');
  }
  if (!Array.isArray(allowedRoles) || !allowedRoles.includes(session.rol)) {
    throw new HttpError(403, 'No tienes permisos para realizar esta operación', 'FORBIDDEN_ROLE');
  }
}

/**
 * Re-verifies the current superadmin session user's access key in D1 using timing-safe comparison.
 */
export async function verifyCurrentUserClave(db, session, clave) {
  const userId = Number(session?.userId);
  if (!Number.isInteger(userId) || userId <= 0 || session?.rol !== 'superadmin') {
    throw new HttpError(403, 'Clave de acceso incorrecta', 'INVALID_SUPERADMIN_CLAVE');
  }

  const claveStr = readScalarString(clave, 'clave');
  if (claveStr === '') {
    throw new HttpError(403, 'Clave de acceso incorrecta', 'INVALID_SUPERADMIN_CLAVE');
  }

  const row = await db
    .prepare('SELECT id, rol, activo, clave_hash FROM usuarios WHERE id = ? LIMIT 1')
    .bind(userId)
    .first();

  if (
    !row ||
    Number(row.activo) !== 1 ||
    String(row.rol ?? '').trim().toLowerCase() !== 'superadmin'
  ) {
    throw new HttpError(403, 'Clave de acceso incorrecta', 'INVALID_SUPERADMIN_CLAVE');
  }

  const actualBuf = Buffer.from(hashClave(claveStr), 'hex');
  const expectedBuf = Buffer.from(String(row.clave_hash || ''), 'hex');
  if (actualBuf.length === 0 || actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    throw new HttpError(403, 'Clave de acceso incorrecta', 'INVALID_SUPERADMIN_CLAVE');
  }

  return true;
}
