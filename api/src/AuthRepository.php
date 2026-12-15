<?php
declare(strict_types=1);

/**
 * Authentication repository for usuarios table, clave hashing, HMAC-SHA256 Bearer tokens, and role checks.
 */
final class AuthRepository
{
    public const SESSION_TTL_MS = 21600000; // 6 hours
    private const CLAVE_HASH_PREFIX = 'registro-noc:clave:v1:';
    private const DEFAULT_DEV_TOKEN_SECRET = 'registro-noc-local-dev-secret';
    public const VALID_ROLES = ['superadmin', 'admin', 'analista', 'tecnico'];

    private const SEEDED_USERS = [
        [
            'nombre' => 'Superadmin',
            'rol' => 'superadmin',
            'area' => null,
            'clave_hash' => 'd9aafc7650c588f489df88b94873adbeec5bf89d73da18b3c43ff37f8ee7ea8b',
        ],
        [
            'nombre' => 'Administrador',
            'rol' => 'admin',
            'area' => null,
            'clave_hash' => '92808e56f8bfa5800cab1959b3cc3decb3dc200bc29f8e720a5ed7951669a8e5',
        ],
        [
            'nombre' => 'Analista NOC',
            'rol' => 'analista',
            'area' => null,
            'clave_hash' => '8eb6ea41709bd8341b830146565ca507257218a515369c136334dd8c8e933433',
        ],
    ];

    /** @var ?WeakMap<PDO, bool> */
    private static ?WeakMap $ensuredPdos = null;

    public static function ensureSchema(PDO $pdo): void
    {
        if (self::$ensuredPdos === null) {
            self::$ensuredPdos = new WeakMap();
        }
        if (isset(self::$ensuredPdos[$pdo])) {
            return;
        }

        $driver = strtolower((string) $pdo->getAttribute(PDO::ATTR_DRIVER_NAME));
        if ($driver === 'sqlite') {
            $pdo->exec(<<<'SQL'
CREATE TABLE IF NOT EXISTS usuarios (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre TEXT NOT NULL,
    rol TEXT NOT NULL CHECK (rol IN ('superadmin', 'admin', 'analista', 'tecnico')),
    area TEXT DEFAULT NULL,
    clave_hash TEXT NOT NULL UNIQUE,
    activo INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_usuarios_rol_activo ON usuarios(rol, activo);
CREATE INDEX IF NOT EXISTS idx_usuarios_area ON usuarios(area);
SQL);
            $stmt = $pdo->prepare(
                'INSERT OR IGNORE INTO usuarios (nombre, rol, area, clave_hash, activo) VALUES (:nombre, :rol, :area, :clave_hash, 1)'
            );
        } else {
            $pdo->exec(<<<'SQL'
CREATE TABLE IF NOT EXISTS `usuarios` (
    `id` int(11) NOT NULL AUTO_INCREMENT,
    `nombre` varchar(150) NOT NULL,
    `rol` enum('superadmin','admin','analista','tecnico') NOT NULL,
    `area` varchar(100) DEFAULT NULL,
    `clave_hash` char(64) NOT NULL,
    `activo` tinyint(1) NOT NULL DEFAULT 1,
    `created_at` datetime NOT NULL DEFAULT current_timestamp(),
    `updated_at` datetime NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
    PRIMARY KEY (`id`),
    UNIQUE KEY `uq_usuarios_clave_hash` (`clave_hash`),
    KEY `idx_usuarios_rol_activo` (`rol`, `activo`),
    KEY `idx_usuarios_area` (`area`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
SQL);
            $stmt = $pdo->prepare(
                'INSERT IGNORE INTO usuarios (nombre, rol, area, clave_hash, activo) VALUES (:nombre, :rol, :area, :clave_hash, 1)'
            );
        }

        foreach (self::SEEDED_USERS as $seed) {
            $stmt->execute([
                ':nombre' => $seed['nombre'],
                ':rol' => $seed['rol'],
                ':area' => $seed['area'],
                ':clave_hash' => $seed['clave_hash'],
            ]);
        }

        self::$ensuredPdos[$pdo] = true;
    }

    public static function hashClave(string $clave): string
    {
        $normalized = trim($clave);
        if ($normalized === '') {
            return '';
        }
        return hash('sha256', self::CLAVE_HASH_PREFIX . $normalized);
    }

    public static function nowTimezoneSql(string $timezone = 'America/Caracas'): string
    {
        try {
            $tz = new DateTimeZone($timezone !== '' ? $timezone : 'America/Caracas');
        } catch (Throwable) {
            $tz = new DateTimeZone('America/Caracas');
        }
        return (new DateTimeImmutable('now', $tz))->format('Y-m-d H:i:s');
    }

    private static function resolveTokenSecret(array $config = []): string
    {
        $raw = isset($config['auth_token_secret']) ? trim((string) $config['auth_token_secret']) : '';
        return $raw !== '' ? $raw : self::DEFAULT_DEV_TOKEN_SECRET;
    }

    private static function base64UrlEncode(string $raw): string
    {
        return rtrim(strtr(base64_encode($raw), '+/', '-_'), '=');
    }

    private static function base64UrlDecode(string $encoded): ?string
    {
        $clean = trim($encoded);
        if ($clean === '' || preg_match('/^[A-Za-z0-9_-]+$/', $clean) !== 1) {
            return null;
        }
        $pad = (4 - (strlen($clean) % 4)) % 4;
        $b64 = strtr($clean . str_repeat('=', $pad), '-_', '+/');
        $decoded = base64_decode($b64, true);
        return $decoded === false ? null : $decoded;
    }

    /**
     * @param array<string, mixed> $payload
     */
    public static function signSessionToken(array $payload, array $config = []): string
    {
        $json = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if ($json === false) {
            throw new HttpException(500, 'No se pudo firmar el token de sesión', 'TOKEN_SIGN_ERROR');
        }
        $payloadB64 = self::base64UrlEncode($json);
        $sig = hash_hmac('sha256', $payloadB64, self::resolveTokenSecret($config), true);
        return $payloadB64 . '.' . self::base64UrlEncode($sig);
    }

    /**
     * @return ?array<string, mixed>
     */
    public static function verifySessionToken(string $token, array $config = [], ?int $nowMs = null): ?array
    {
        $parts = explode('.', trim($token));
        if (count($parts) !== 2) {
            return null;
        }
        [$payloadB64, $sigB64] = $parts;
        if ($payloadB64 === '' || $sigB64 === '') {
            return null;
        }

        $expectedRaw = hash_hmac('sha256', $payloadB64, self::resolveTokenSecret($config), true);
        $expectedB64 = self::base64UrlEncode($expectedRaw);
        if (!hash_equals($expectedB64, $sigB64)) {
            return null;
        }

        $decodedJson = self::base64UrlDecode($payloadB64);
        if ($decodedJson === null) {
            return null;
        }

        $decoded = json_decode($decodedJson, true);
        if (!is_array($decoded)) {
            return null;
        }

        $sub = isset($decoded['sub']) && is_numeric($decoded['sub']) ? (int) $decoded['sub'] : 0;
        $rol = strtolower(trim((string) ($decoded['rol'] ?? '')));
        $exp = isset($decoded['exp']) && is_numeric($decoded['exp']) ? (int) $decoded['exp'] : 0;
        $iat = isset($decoded['iat']) && is_numeric($decoded['iat']) ? (int) $decoded['iat'] : 0;
        if ($sub <= 0 || !in_array($rol, self::VALID_ROLES, true) || $exp <= 0 || $iat <= 0 || $exp <= $iat) {
            return null;
        }

        $checkNow = $nowMs ?? (int) floor(microtime(true) * 1000);
        if ($exp <= $checkNow) {
            return null;
        }

        $rawArea = $decoded['area'] ?? null;
        $area = is_string($rawArea) && trim($rawArea) !== '' ? trim($rawArea) : null;

        return [
            'sub' => $sub,
            'rol' => $rol,
            'nombre' => trim((string) ($decoded['nombre'] ?? '')),
            'area' => $area,
            'iat' => $iat,
            'exp' => $exp,
        ];
    }

    /**
     * @param array<string, mixed> $body
     * @return array<string, mixed>
     */
    public static function loginWithClave(PDO $pdo, array $config, array $body, ?int $nowMs = null): array
    {
        self::ensureSchema($pdo);
        $clave = CatalogRepository::readScalarString($body['clave'] ?? $body['pin'] ?? null, 'clave');
        $rawScope = CatalogRepository::readScalarString($body['scope'] ?? 'noc', 'scope');
        $scope = strtolower($rawScope !== '' ? $rawScope : 'noc');

        if (!in_array($scope, ['noc', 'tecnico'], true)) {
            throw new HttpException(400, 'El alcance de portal debe ser "noc" o "tecnico"', 'INVALID_SCOPE');
        }
        if ($clave === '') {
            throw new HttpException(400, 'Ingresa tu clave de acceso', 'MISSING_CLAVE');
        }

        $claveHash = self::hashClave($clave);
        $stmt = $pdo->prepare('SELECT id, nombre, rol, area, activo FROM usuarios WHERE clave_hash = :hash LIMIT 1');
        $stmt->execute([':hash' => $claveHash]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);

        if (!$row || (int) ($row['activo'] ?? 0) !== 1) {
            throw new HttpException(401, 'Clave de acceso inválida o usuario inactivo', 'INVALID_CREDENTIALS');
        }

        $rol = strtolower(trim((string) ($row['rol'] ?? '')));
        if ($scope === 'noc' && $rol === 'tecnico') {
            throw new HttpException(403, 'Los usuarios técnicos deben iniciar sesión en el portal de técnicos', 'INVALID_PORTAL_ROLE');
        }
        if ($scope === 'tecnico' && $rol !== 'tecnico') {
            throw new HttpException(403, 'Este portal es exclusivo para usuarios con rol técnico', 'INVALID_PORTAL_ROLE');
        }

        $issuedAt = $nowMs ?? (int) floor(microtime(true) * 1000);
        $expiresAt = $issuedAt + self::SESSION_TTL_MS;
        $rawArea = $row['area'] ?? null;
        $area = is_string($rawArea) && trim($rawArea) !== '' ? trim($rawArea) : null;

        $user = [
            'id' => (int) $row['id'],
            'nombre' => trim((string) $row['nombre']),
            'rol' => $rol,
            'area' => $area,
        ];

        $token = self::signSessionToken([
            'sub' => $user['id'],
            'rol' => $user['rol'],
            'nombre' => $user['nombre'],
            'area' => $user['area'],
            'iat' => $issuedAt,
            'exp' => $expiresAt,
        ], $config);

        return [
            'token' => $token,
            'user' => $user,
            'createdAt' => $issuedAt,
            'expiresAt' => $expiresAt,
        ];
    }

    /**
     * @return ?array<string, mixed>
     */
    public static function authenticateRequest(
        string $authHeader,
        array $config,
        PDO $pdo,
        bool $required = false,
        ?int $nowMs = null
    ): ?array {
        $trimmedHeader = trim($authHeader);
        if ($trimmedHeader === '') {
            if ($required) {
                throw new HttpException(401, 'Autenticación requerida', 'UNAUTHORIZED');
            }
            return null;
        }

        if (preg_match('/^Bearer\s+(.+)$/i', $trimmedHeader, $matches) !== 1) {
            throw new HttpException(401, 'Token de autenticación inválido', 'UNAUTHORIZED');
        }

        $token = trim($matches[1]);
        $claims = self::verifySessionToken($token, $config, $nowMs);
        if ($claims === null) {
            throw new HttpException(401, 'Sesión inválida o expirada', 'UNAUTHORIZED');
        }

        self::ensureSchema($pdo);
        $stmt = $pdo->prepare('SELECT id, nombre, rol, area, activo FROM usuarios WHERE id = :id LIMIT 1');
        $stmt->execute([':id' => (int) $claims['sub']]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);

        if (!$row || (int) ($row['activo'] ?? 0) !== 1) {
            throw new HttpException(401, 'Sesión revocada: usuario inactivo o eliminado', 'UNAUTHORIZED');
        }

        $rawArea = $row['area'] ?? null;
        return [
            'userId' => (int) $row['id'],
            'nombre' => trim((string) $row['nombre']),
            'rol' => strtolower(trim((string) $row['rol'])),
            'area' => is_string($rawArea) && trim($rawArea) !== '' ? trim($rawArea) : null,
            'token' => $token,
            'exp' => (int) $claims['exp'],
        ];
    }

    /**
     * @param ?array<string, mixed> $session
     * @param array<int, string> $allowedRoles
     */
    public static function requireRoles(?array $session, array $allowedRoles): void
    {
        if ($session === null) {
            throw new HttpException(401, 'Autenticación requerida', 'UNAUTHORIZED');
        }
        $rol = strtolower(trim((string) ($session['rol'] ?? '')));
        if (!in_array($rol, $allowedRoles, true)) {
            throw new HttpException(403, 'No tienes permisos para acceder a este recurso', 'FORBIDDEN_ROLE');
        }
    }
}
