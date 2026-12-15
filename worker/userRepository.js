/**
 * D1 repository and role-protected user management for the `usuarios` table.
 */

import { HttpError } from './errors.js';
import { hashClave } from './authRepository.js';
import { parseRequiredPositiveId, readScalarString, utf8Length } from './catalogRepository.js';
import { nowCaracasSql } from './mappers.js';

const VALID_ROLES = new Set(['superadmin', 'admin', 'analista', 'tecnico']);
const MIN_CLAVE_LENGTH = 4;
const MAX_NOMBRE_LENGTH = 120;
const MAX_AREA_LENGTH = 100;

function normalizeAreaInput(value) {
  if (value === null || value === undefined) {
    return null;
  }
  const trimmed = readScalarString(value, 'area');
  if (trimmed === '') {
    return null;
  }
  if (utf8Length(trimmed) > MAX_AREA_LENGTH) {
    throw new HttpError(
      400,
      `El área excede el máximo de ${MAX_AREA_LENGTH} caracteres`,
      'VALUE_TOO_LONG',
      { field: 'area', maxLength: MAX_AREA_LENGTH }
    );
  }
  return trimmed;
}

function parseActivoFlag(value) {
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  if (typeof value === 'number') {
    if (value === 1) return 1;
    if (value === 0) return 0;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (trimmed === '1' || trimmed === 'true') return 1;
    if (trimmed === '0' || trimmed === 'false') return 0;
  }
  throw new HttpError(400, 'El campo activo debe ser 0/1 o booleano', 'INVALID_FIELD_TYPE', {
    field: 'activo',
  });
}

function validateRole(rawRole, { required = true } = {}) {
  const rol = readScalarString(rawRole, 'rol').toLowerCase();
  if (rol === '') {
    if (required) {
      throw new HttpError(400, 'El rol es obligatorio', 'MISSING_REQUIRED_FIELDS', { field: 'rol' });
    }
    return '';
  }
  if (!VALID_ROLES.has(rol)) {
    throw new HttpError(400, `Rol inválido: ${rol}`, 'INVALID_ROLE', { field: 'rol' });
  }
  return rol;
}

function validateNombre(rawNombre) {
  const nombre = readScalarString(rawNombre, 'nombre');
  if (nombre === '') {
    throw new HttpError(400, 'El nombre es obligatorio', 'MISSING_REQUIRED_FIELDS', {
      field: 'nombre',
    });
  }
  if (utf8Length(nombre) > MAX_NOMBRE_LENGTH) {
    throw new HttpError(
      400,
      `El nombre excede el máximo de ${MAX_NOMBRE_LENGTH} caracteres`,
      'VALUE_TOO_LONG',
      { field: 'nombre', maxLength: MAX_NOMBRE_LENGTH }
    );
  }
  return nombre;
}

function validateClave(rawClave, { required = true } = {}) {
  const clave = readScalarString(rawClave, 'clave');
  if (clave === '') {
    if (required) {
      throw new HttpError(400, 'La clave de acceso es obligatoria', 'MISSING_REQUIRED_FIELDS', {
        field: 'clave',
      });
    }
    return '';
  }
  if (utf8Length(clave) < MIN_CLAVE_LENGTH) {
    throw new HttpError(
      400,
      `La clave de acceso debe tener al menos ${MIN_CLAVE_LENGTH} caracteres`,
      'INVALID_CLAVE',
      { field: 'clave', minLength: MIN_CLAVE_LENGTH }
    );
  }
  return clave;
}

function mapUserRow(row) {
  const area = row?.area !== null && row?.area !== undefined && String(row.area).trim() !== ''
    ? String(row.area)
    : null;
  return {
    id: Number(row.id),
    nombre: String(row.nombre ?? ''),
    rol: String(row.rol ?? ''),
    area,
    activo: Number(row.activo) === 1,
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

async function countOtherActiveSuperadmins(db, excludeUserId) {
  const row = await db
    .prepare("SELECT COUNT(*) AS total FROM usuarios WHERE rol = 'superadmin' AND activo = 1 AND id != ?")
    .bind(excludeUserId)
    .first();
  return Number(row?.total ?? 0);
}

async function assertUniqueClaveHash(db, claveHash, excludeUserId = null) {
  const sql =
    excludeUserId !== null
      ? 'SELECT id FROM usuarios WHERE clave_hash = ? AND id != ? LIMIT 1'
      : 'SELECT id FROM usuarios WHERE clave_hash = ? LIMIT 1';
  const stmt = excludeUserId !== null ? db.prepare(sql).bind(claveHash, excludeUserId) : db.prepare(sql).bind(claveHash);
  const existing = await stmt.first();
  if (existing) {
    throw new HttpError(409, 'La clave de acceso ya está en uso por otro usuario', 'DUPLICATE_CLAVE', {
      field: 'clave',
    });
  }
}

/**
 * Lists users visible to the requesting actor role, never exposing clave_hash.
 */
export async function listUsers(db, actorRole) {
  const sql =
    actorRole === 'superadmin'
      ? 'SELECT id, nombre, rol, area, activo, created_at, updated_at FROM usuarios ORDER BY id ASC'
      : "SELECT id, nombre, rol, area, activo, created_at, updated_at FROM usuarios WHERE rol != 'superadmin' ORDER BY id ASC";
  const { results } = await db.prepare(sql).all();
  return (results || []).map(mapUserRow);
}

/**
 * Lists active technician accounts for assignment pickers.
 */
export async function listActiveTechnicians(db) {
  const { results } = await db
    .prepare("SELECT id, nombre, area FROM usuarios WHERE rol = 'tecnico' AND activo = 1 ORDER BY nombre ASC, id ASC")
    .all();
  return (results || []).map((row) => ({
    id: Number(row.id),
    nombre: String(row.nombre ?? ''),
    area:
      row.area !== null && row.area !== undefined && String(row.area).trim() !== ''
        ? String(row.area)
        : null,
  }));
}

/**
 * Creates a new user account, protecting the superadmin role and enforcing unique clave_hash.
 */
export async function createUser(db, body, actorRole) {
  const rol = validateRole(body?.rol, { required: true });
  if (actorRole !== 'superadmin' && rol === 'superadmin') {
    throw new HttpError(403, 'Solo un superadmin puede crear usuarios superadmin', 'FORBIDDEN_SUPERADMIN');
  }

  const nombre = validateNombre(body?.nombre);
  const clave = validateClave(body?.clave, { required: true });
  const area = normalizeAreaInput(body?.area);
  const activo =
    body?.activo === undefined || body?.activo === null ? 1 : parseActivoFlag(body.activo);

  const claveHash = hashClave(clave);
  await assertUniqueClaveHash(db, claveHash, null);

  const now = nowCaracasSql();
  let insertRes;
  try {
    insertRes = await db
      .prepare(
        'INSERT INTO usuarios (nombre, rol, area, clave_hash, activo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(nombre, rol, area, claveHash, activo, now, now)
      .run();
  } catch (err) {
    if (String(err?.message ?? '').includes('UNIQUE')) {
      throw new HttpError(409, 'La clave de acceso ya está en uso por otro usuario', 'DUPLICATE_CLAVE', {
        field: 'clave',
      });
    }
    throw err;
  }

  const createdId = Number(insertRes?.meta?.last_row_id ?? 0);
  const created = await db
    .prepare('SELECT id, nombre, rol, area, activo, created_at, updated_at FROM usuarios WHERE id = ? LIMIT 1')
    .bind(createdId)
    .first();

  return mapUserRow(created);
}

/**
 * Updates an existing user account with superadmin tampering and last-superadmin safeguards.
 */
export async function updateUser(db, id, body, actorRole, _actorUserId) {
  const userId = parseRequiredPositiveId(id, 'El ID del usuario es inválido', 'INVALID_ID');

  const existing = await db
    .prepare('SELECT id, nombre, rol, area, activo, created_at, updated_at FROM usuarios WHERE id = ? LIMIT 1')
    .bind(userId)
    .first();
  if (!existing) {
    throw new HttpError(404, 'Usuario no encontrado', 'NOT_FOUND');
  }

  if (actorRole !== 'superadmin' && existing.rol === 'superadmin') {
    throw new HttpError(403, 'No tienes permisos para modificar a un superadmin', 'FORBIDDEN_SUPERADMIN');
  }

  const nextRol = body?.rol !== undefined ? validateRole(body.rol, { required: true }) : String(existing.rol);
  if (actorRole !== 'superadmin' && nextRol === 'superadmin') {
    throw new HttpError(403, 'Solo un superadmin puede asignar el rol superadmin', 'FORBIDDEN_SUPERADMIN');
  }

  const nextNombre = body?.nombre !== undefined ? validateNombre(body.nombre) : String(existing.nombre);
  const nextArea =
    body?.area !== undefined
      ? normalizeAreaInput(body.area)
      : existing.area !== null && existing.area !== undefined && String(existing.area).trim() !== ''
        ? String(existing.area)
        : null;
  const nextActivo = body?.activo !== undefined ? parseActivoFlag(body.activo) : Number(existing.activo);

  if (
    existing.rol === 'superadmin' &&
    Number(existing.activo) === 1 &&
    (nextRol !== 'superadmin' || nextActivo !== 1)
  ) {
    const otherActive = await countOtherActiveSuperadmins(db, userId);
    if (otherActive === 0) {
      throw new HttpError(
        409,
        'No se puede desactivar ni cambiar el rol del último superadmin activo',
        'CANNOT_MODIFY_LAST_SUPERADMIN'
      );
    }
  }

  const nextClave = body?.clave !== undefined && body?.clave !== null ? validateClave(body.clave, { required: false }) : '';
  let nextClaveHash = null;
  if (nextClave !== '') {
    nextClaveHash = hashClave(nextClave);
    await assertUniqueClaveHash(db, nextClaveHash, userId);
  }

  const now = nowCaracasSql();
  try {
    if (nextClaveHash !== null) {
      await db
        .prepare(
          'UPDATE usuarios SET nombre = ?, rol = ?, area = ?, clave_hash = ?, activo = ?, updated_at = ? WHERE id = ?'
        )
        .bind(nextNombre, nextRol, nextArea, nextClaveHash, nextActivo, now, userId)
        .run();
    } else {
      await db
        .prepare('UPDATE usuarios SET nombre = ?, rol = ?, area = ?, activo = ?, updated_at = ? WHERE id = ?')
        .bind(nextNombre, nextRol, nextArea, nextActivo, now, userId)
        .run();
    }
  } catch (err) {
    if (String(err?.message ?? '').includes('UNIQUE')) {
      throw new HttpError(409, 'La clave de acceso ya está en uso por otro usuario', 'DUPLICATE_CLAVE', {
        field: 'clave',
      });
    }
    throw err;
  }

  const updated = await db
    .prepare('SELECT id, nombre, rol, area, activo, created_at, updated_at FROM usuarios WHERE id = ? LIMIT 1')
    .bind(userId)
    .first();

  return mapUserRow(updated);
}

/**
 * Deletes a user account while preventing admin tampering with superadmins or deleting the last superadmin.
 */
export async function deleteUser(db, id, actorRole) {
  const userId = parseRequiredPositiveId(id, 'El ID del usuario es inválido', 'INVALID_ID');

  const existing = await db
    .prepare('SELECT id, rol, activo FROM usuarios WHERE id = ? LIMIT 1')
    .bind(userId)
    .first();
  if (!existing) {
    throw new HttpError(404, 'Usuario no encontrado', 'NOT_FOUND');
  }

  if (actorRole !== 'superadmin' && existing.rol === 'superadmin') {
    throw new HttpError(403, 'No tienes permisos para eliminar a un superadmin', 'FORBIDDEN_SUPERADMIN');
  }

  if (existing.rol === 'superadmin' && Number(existing.activo) === 1) {
    const otherActive = await countOtherActiveSuperadmins(db, userId);
    if (otherActive === 0) {
      throw new HttpError(
        409,
        'No se puede eliminar al último superadmin activo',
        'CANNOT_DELETE_LAST_SUPERADMIN'
      );
    }
  }

  await db.prepare('DELETE FROM usuarios WHERE id = ?').bind(userId).run();
  return { id: userId };
}
