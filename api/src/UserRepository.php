<?php
declare(strict_types=1);

/**
 * User CRUD repository for usuarios table with strict superadmin protection against admin actors.
 */
final class UserRepository
{
    private const MIN_CLAVE_LENGTH = 4;
    private const MAX_NOMBRE_LENGTH = 150;
    private const MAX_AREA_LENGTH = 100;

    /**
     * @param array<string, mixed> $row
     * @return array<string, mixed>
     */
    private static function mapUserRow(array $row): array
    {
        $rawArea = $row['area'] ?? null;
        return [
            'id' => (int) $row['id'],
            'nombre' => trim((string) ($row['nombre'] ?? '')),
            'rol' => strtolower(trim((string) ($row['rol'] ?? ''))),
            'area' => is_string($rawArea) && trim($rawArea) !== '' ? trim($rawArea) : null,
            'activo' => (int) ($row['activo'] ?? 0) === 1,
            'createdAt' => $row['created_at'] ?? null,
            'updatedAt' => $row['updated_at'] ?? null,
        ];
    }

    private static function normalizeArea(mixed $rawArea): ?string
    {
        $val = CatalogRepository::readScalarString($rawArea, 'area');
        if ($val === '') {
            return null;
        }
        if (CatalogRepository::utf8Length($val) > self::MAX_AREA_LENGTH) {
            throw new HttpException(400, 'El área no puede superar 100 caracteres', 'INVALID_FIELD_LENGTH');
        }
        return $val;
    }

    private static function parseActivoValue(mixed $rawActivo, bool $defaultValue = true): int
    {
        if ($rawActivo === null) {
            return $defaultValue ? 1 : 0;
        }
        if (is_bool($rawActivo)) {
            return $rawActivo ? 1 : 0;
        }
        if (is_int($rawActivo) || is_float($rawActivo)) {
            if ((int) $rawActivo === 1) {
                return 1;
            }
            if ((int) $rawActivo === 0) {
                return 0;
            }
        }
        if (is_string($rawActivo)) {
            $clean = strtolower(trim($rawActivo));
            if ($clean === '') {
                return $defaultValue ? 1 : 0;
            }
            if (in_array($clean, ['1', 'true', 'si', 'activo'], true)) {
                return 1;
            }
            if (in_array($clean, ['0', 'false', 'no', 'inactivo'], true)) {
                return 0;
            }
        }
        throw new HttpException(400, 'El campo activo debe ser booleano o 0/1', 'INVALID_ACTIVO');
    }

    private static function countOtherActiveSuperadmins(PDO $pdo, int $excludeId): int
    {
        $stmt = $pdo->prepare(
            "SELECT COUNT(*) AS total FROM usuarios WHERE rol = 'superadmin' AND activo = 1 AND id != :id"
        );
        $stmt->execute([':id' => $excludeId]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        return (int) ($row['total'] ?? 0);
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    public static function listUsers(PDO $pdo, string $actorRole): array
    {
        AuthRepository::ensureSchema($pdo);
        $actor = strtolower(trim($actorRole));
        $sql = 'SELECT id, nombre, rol, area, activo, created_at, updated_at FROM usuarios';
        if ($actor !== 'superadmin') {
            $sql .= " WHERE rol != 'superadmin'";
        }
        $sql .= ' ORDER BY id ASC';

        $stmt = $pdo->prepare($sql);
        $stmt->execute();
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
        return array_map([self::class, 'mapUserRow'], $rows);
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    public static function listActiveTechnicians(PDO $pdo): array
    {
        AuthRepository::ensureSchema($pdo);
        $stmt = $pdo->prepare(
            "SELECT id, nombre, area FROM usuarios WHERE rol = 'tecnico' AND activo = 1 ORDER BY nombre ASC, id ASC"
        );
        $stmt->execute();
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
        return array_map(static function (array $row): array {
            $rawArea = $row['area'] ?? null;
            return [
                'id' => (int) $row['id'],
                'nombre' => trim((string) ($row['nombre'] ?? '')),
                'area' => is_string($rawArea) && trim($rawArea) !== '' ? trim($rawArea) : null,
            ];
        }, $rows);
    }

    /**
     * @param array<string, mixed> $body
     * @return array<string, mixed>
     */
    public static function createUser(PDO $pdo, array $body, string $actorRole, string $timezone = 'America/Caracas'): array
    {
        AuthRepository::ensureSchema($pdo);
        $actor = strtolower(trim($actorRole));

        $nombre = CatalogRepository::readScalarString($body['nombre'] ?? null, 'nombre');
        $rol = strtolower(CatalogRepository::readScalarString($body['rol'] ?? null, 'rol'));
        $clave = CatalogRepository::readScalarString($body['clave'] ?? null, 'clave');
        $area = self::normalizeArea($body['area'] ?? null);
        $activo = self::parseActivoValue($body['activo'] ?? null, true);

        if ($nombre === '') {
            throw new HttpException(400, 'El nombre del usuario es obligatorio', 'MISSING_NOMBRE');
        }
        if (CatalogRepository::utf8Length($nombre) > self::MAX_NOMBRE_LENGTH) {
            throw new HttpException(400, 'El nombre no puede superar 150 caracteres', 'INVALID_FIELD_LENGTH');
        }
        if (!in_array($rol, AuthRepository::VALID_ROLES, true)) {
            throw new HttpException(400, 'Rol de usuario inválido', 'INVALID_ROLE');
        }
        if ($actor !== 'superadmin' && $rol === 'superadmin') {
            throw new HttpException(403, 'Solo un superadmin puede crear usuarios superadmin', 'FORBIDDEN_SUPERADMIN');
        }
        if (CatalogRepository::utf8Length($clave) < self::MIN_CLAVE_LENGTH) {
            throw new HttpException(400, 'La clave de acceso debe tener al menos 4 caracteres', 'INVALID_CLAVE');
        }

        $claveHash = AuthRepository::hashClave($clave);
        $dupStmt = $pdo->prepare('SELECT id FROM usuarios WHERE clave_hash = :hash LIMIT 1');
        $dupStmt->execute([':hash' => $claveHash]);
        if ($dupStmt->fetch(PDO::FETCH_ASSOC)) {
            throw new HttpException(409, 'La clave de acceso ya está en uso por otro usuario', 'DUPLICATE_CLAVE');
        }

        $now = AuthRepository::nowTimezoneSql($timezone);
        $insertStmt = $pdo->prepare(
            'INSERT INTO usuarios (nombre, rol, area, clave_hash, activo, created_at, updated_at) VALUES (:nombre, :rol, :area, :hash, :activo, :created, :updated)'
        );
        $insertStmt->execute([
            ':nombre' => $nombre,
            ':rol' => $rol,
            ':area' => $area,
            ':hash' => $claveHash,
            ':activo' => $activo,
            ':created' => $now,
            ':updated' => $now,
        ]);

        $newId = (int) $pdo->lastInsertId();
        $rowStmt = $pdo->prepare('SELECT id, nombre, rol, area, activo, created_at, updated_at FROM usuarios WHERE id = :id LIMIT 1');
        $rowStmt->execute([':id' => $newId]);
        $created = $rowStmt->fetch(PDO::FETCH_ASSOC);
        if (!$created) {
            throw new HttpException(500, 'No se pudo recuperar el usuario creado', 'USER_LOOKUP_FAILED');
        }
        return self::mapUserRow($created);
    }

    /**
     * @param array<string, mixed> $body
     * @return array<string, mixed>
     */
    public static function updateUser(PDO $pdo, int $id, array $body, string $actorRole, string $timezone = 'America/Caracas'): array
    {
        AuthRepository::ensureSchema($pdo);
        $actor = strtolower(trim($actorRole));

        $existStmt = $pdo->prepare('SELECT id, nombre, rol, area, activo FROM usuarios WHERE id = :id LIMIT 1');
        $existStmt->execute([':id' => $id]);
        $existing = $existStmt->fetch(PDO::FETCH_ASSOC);
        if (!$existing) {
            throw new HttpException(404, 'Usuario no encontrado', 'NOT_FOUND');
        }

        $existingRol = strtolower(trim((string) ($existing['rol'] ?? '')));
        if ($actor !== 'superadmin' && $existingRol === 'superadmin') {
            throw new HttpException(403, 'No tienes permisos para modificar a un superadmin', 'FORBIDDEN_SUPERADMIN');
        }

        $nombre = array_key_exists('nombre', $body)
            ? CatalogRepository::readScalarString($body['nombre'], 'nombre')
            : trim((string) ($existing['nombre'] ?? ''));
        $nextRol = array_key_exists('rol', $body)
            ? strtolower(CatalogRepository::readScalarString($body['rol'], 'rol'))
            : $existingRol;
        $area = array_key_exists('area', $body)
            ? self::normalizeArea($body['area'])
            : (is_string($existing['area'] ?? null) && trim((string) $existing['area']) !== '' ? trim((string) $existing['area']) : null);
        $activo = array_key_exists('activo', $body)
            ? self::parseActivoValue($body['activo'], (int) $existing['activo'] === 1)
            : ((int) $existing['activo'] === 1 ? 1 : 0);

        if ($actor !== 'superadmin' && $nextRol === 'superadmin') {
            throw new HttpException(403, 'Solo un superadmin puede asignar el rol superadmin', 'FORBIDDEN_SUPERADMIN');
        }
        if ($nombre === '') {
            throw new HttpException(400, 'El nombre del usuario es obligatorio', 'MISSING_NOMBRE');
        }
        if (CatalogRepository::utf8Length($nombre) > self::MAX_NOMBRE_LENGTH) {
            throw new HttpException(400, 'El nombre no puede superar 150 caracteres', 'INVALID_FIELD_LENGTH');
        }
        if (!in_array($nextRol, AuthRepository::VALID_ROLES, true)) {
            throw new HttpException(400, 'Rol de usuario inválido', 'INVALID_ROLE');
        }

        if ($existingRol === 'superadmin' && ($nextRol !== 'superadmin' || $activo !== 1)) {
            if (self::countOtherActiveSuperadmins($pdo, $id) === 0) {
                throw new HttpException(
                    409,
                    'No se puede desactivar ni cambiar el rol del último superadmin activo',
                    'CANNOT_MODIFY_LAST_SUPERADMIN'
                );
            }
        }

        $clave = array_key_exists('clave', $body)
            ? CatalogRepository::readScalarString($body['clave'], 'clave')
            : '';
        $nextClaveHash = null;
        if ($clave !== '') {
            if (CatalogRepository::utf8Length($clave) < self::MIN_CLAVE_LENGTH) {
                throw new HttpException(400, 'La clave de acceso debe tener al menos 4 caracteres', 'INVALID_CLAVE');
            }
            $nextClaveHash = AuthRepository::hashClave($clave);
            $dupStmt = $pdo->prepare('SELECT id FROM usuarios WHERE clave_hash = :hash AND id != :id LIMIT 1');
            $dupStmt->execute([':hash' => $nextClaveHash, ':id' => $id]);
            if ($dupStmt->fetch(PDO::FETCH_ASSOC)) {
                throw new HttpException(409, 'La clave de acceso ya está en uso por otro usuario', 'DUPLICATE_CLAVE');
            }
        }

        $now = AuthRepository::nowTimezoneSql($timezone);
        if ($nextClaveHash !== null) {
            $updStmt = $pdo->prepare(
                'UPDATE usuarios SET nombre = :nombre, rol = :rol, area = :area, clave_hash = :hash, activo = :activo, updated_at = :updated WHERE id = :id'
            );
            $updStmt->execute([
                ':nombre' => $nombre,
                ':rol' => $nextRol,
                ':area' => $area,
                ':hash' => $nextClaveHash,
                ':activo' => $activo,
                ':updated' => $now,
                ':id' => $id,
            ]);
        } else {
            $updStmt = $pdo->prepare(
                'UPDATE usuarios SET nombre = :nombre, rol = :rol, area = :area, activo = :activo, updated_at = :updated WHERE id = :id'
            );
            $updStmt->execute([
                ':nombre' => $nombre,
                ':rol' => $nextRol,
                ':area' => $area,
                ':activo' => $activo,
                ':updated' => $now,
                ':id' => $id,
            ]);
        }

        $rowStmt = $pdo->prepare('SELECT id, nombre, rol, area, activo, created_at, updated_at FROM usuarios WHERE id = :id LIMIT 1');
        $rowStmt->execute([':id' => $id]);
        $updated = $rowStmt->fetch(PDO::FETCH_ASSOC);
        if (!$updated) {
            throw new HttpException(404, 'Usuario no encontrado', 'NOT_FOUND');
        }
        return self::mapUserRow($updated);
    }

    /**
     * @return array{id: int}
     */
    public static function deleteUser(PDO $pdo, int $id, string $actorRole): array
    {
        AuthRepository::ensureSchema($pdo);
        $actor = strtolower(trim($actorRole));

        $existStmt = $pdo->prepare('SELECT id, rol, activo FROM usuarios WHERE id = :id LIMIT 1');
        $existStmt->execute([':id' => $id]);
        $existing = $existStmt->fetch(PDO::FETCH_ASSOC);
        if (!$existing) {
            throw new HttpException(404, 'Usuario no encontrado', 'NOT_FOUND');
        }

        $existingRol = strtolower(trim((string) ($existing['rol'] ?? '')));
        if ($actor !== 'superadmin' && $existingRol === 'superadmin') {
            throw new HttpException(403, 'No tienes permisos para eliminar a un superadmin', 'FORBIDDEN_SUPERADMIN');
        }

        if ($existingRol === 'superadmin' && (int) ($existing['activo'] ?? 0) === 1) {
            if (self::countOtherActiveSuperadmins($pdo, $id) === 0) {
                throw new HttpException(409, 'No se puede eliminar al último superadmin activo', 'CANNOT_DELETE_LAST_SUPERADMIN');
            }
        }

        $delStmt = $pdo->prepare('DELETE FROM usuarios WHERE id = :id');
        $delStmt->execute([':id' => $id]);
        return ['id' => $id];
    }
}
