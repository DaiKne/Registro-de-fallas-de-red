<?php
declare(strict_types=1);

/**
 * Repository for persisting and querying structured JSON notifications across SQLite and MySQL.
 */
final class NotificacionesRepository
{
    public const DEFAULT_LIMIT = 200;
    public const MAX_LIMIT = 1000;
    private const MAX_TITULO_LENGTH = 255;
    private const MAX_MENSAJE_LENGTH = 2000;

    /** @var array<int, string> */
    public const VALID_DESTINOS = ['noc', 'tecnico'];

    /** @var array<int, string> */
    public const VALID_CATEGORIAS = [
        'operaciones',
        'derivacion',
        'sae',
        'adminolt',
        'smartolt',
        'registro',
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
CREATE TABLE IF NOT EXISTS notificaciones (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tipo TEXT NOT NULL,
    categoria TEXT NOT NULL DEFAULT 'operaciones',
    destino_rol TEXT NOT NULL DEFAULT 'noc',
    titulo TEXT NOT NULL,
    mensaje TEXT NOT NULL DEFAULT '',
    actor_usuario_id INTEGER DEFAULT NULL REFERENCES usuarios(id) ON DELETE SET NULL ON UPDATE CASCADE,
    actor_nombre TEXT DEFAULT NULL,
    derivacion_id INTEGER DEFAULT NULL REFERENCES derivaciones(id) ON DELETE SET NULL ON UPDATE CASCADE,
    correlativo TEXT DEFAULT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notificaciones_destino_id ON notificaciones(destino_rol, id);
CREATE INDEX IF NOT EXISTS idx_notificaciones_destino_cat_id ON notificaciones(destino_rol, categoria, id);
CREATE INDEX IF NOT EXISTS idx_notificaciones_tipo_created ON notificaciones(tipo, created_at);
CREATE INDEX IF NOT EXISTS idx_notificaciones_created_at ON notificaciones(created_at);
SQL);
        } else {
            $pdo->exec(<<<'SQL'
CREATE TABLE IF NOT EXISTS `notificaciones` (
    `id` int(11) NOT NULL AUTO_INCREMENT,
    `tipo` varchar(64) NOT NULL,
    `categoria` varchar(40) NOT NULL DEFAULT 'operaciones',
    `destino_rol` varchar(20) NOT NULL DEFAULT 'noc',
    `titulo` varchar(255) NOT NULL,
    `mensaje` text NOT NULL,
    `actor_usuario_id` int(11) DEFAULT NULL,
    `actor_nombre` varchar(150) DEFAULT NULL,
    `derivacion_id` int(11) DEFAULT NULL,
    `correlativo` varchar(50) DEFAULT NULL,
    `payload_json` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL CHECK (json_valid(`payload_json`)),
    `created_at` datetime NOT NULL,
    PRIMARY KEY (`id`),
    KEY `idx_notificaciones_destino_id` (`destino_rol`, `id`),
    KEY `idx_notificaciones_destino_cat_id` (`destino_rol`, `categoria`, `id`),
    KEY `idx_notificaciones_tipo_created` (`tipo`, `created_at`),
    KEY `idx_notificaciones_created_at` (`created_at`),
    KEY `fk_notificaciones_actor` (`actor_usuario_id`),
    KEY `fk_notificaciones_derivacion` (`derivacion_id`),
    CONSTRAINT `fk_notificaciones_actor`
        FOREIGN KEY (`actor_usuario_id`) REFERENCES `usuarios` (`id`)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    CONSTRAINT `fk_notificaciones_derivacion`
        FOREIGN KEY (`derivacion_id`) REFERENCES `derivaciones` (`id`)
        ON DELETE SET NULL
        ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
SQL);
        }

        self::$ensuredPdos[$pdo] = true;
    }

    private static function parseOptionalPositiveInt(mixed $val): ?int
    {
        if ($val === null || $val === '') {
            return null;
        }
        if (is_int($val)) {
            return $val > 0 ? $val : null;
        }
        if (is_numeric($val)) {
            $num = (int) $val;
            return $num > 0 ? $num : null;
        }
        return null;
    }

    private static function boundedText(mixed $val, int $maxLength): string
    {
        $clean = trim((string) ($val ?? ''));
        if ($clean === '') {
            return '';
        }
        if (function_exists('mb_substr')) {
            return mb_substr($clean, 0, $maxLength, 'UTF-8');
        }
        return substr($clean, 0, $maxLength);
    }

    private static function escapeLikeLiteral(string $value): string
    {
        return str_replace(['!', '%', '_'], ['!!', '!%', '!_'], $value);
    }

    /**
     * @param array<string, mixed> $row
     * @return array<string, mixed>
     */
    private static function mapRow(array $row): array
    {
        $payload = [];
        $rawPayload = (string) ($row['payload_json'] ?? '{}');
        $decoded = json_decode($rawPayload, true);
        if (is_array($decoded)) {
            $payload = $decoded;
        }

        $actorNombre = isset($row['actor_nombre']) && trim((string) $row['actor_nombre']) !== ''
            ? trim((string) $row['actor_nombre'])
            : null;
        $correlativo = isset($row['correlativo']) && trim((string) $row['correlativo']) !== ''
            ? trim((string) $row['correlativo'])
            : null;

        return [
            'id' => (int) ($row['id'] ?? 0),
            'tipo' => (string) ($row['tipo'] ?? ''),
            'categoria' => (string) ($row['categoria'] ?? 'operaciones'),
            'destinoRol' => (string) ($row['destino_rol'] ?? 'noc'),
            'titulo' => (string) ($row['titulo'] ?? ''),
            'mensaje' => (string) ($row['mensaje'] ?? ''),
            'actorUsuarioId' => self::parseOptionalPositiveInt($row['actor_usuario_id'] ?? null),
            'actorNombre' => $actorNombre,
            'derivacionId' => self::parseOptionalPositiveInt($row['derivacion_id'] ?? null),
            'correlativo' => $correlativo,
            'payload' => $payload,
            'createdAt' => (string) ($row['created_at'] ?? ''),
        ];
    }

    /**
     * @param array<string, mixed> $input
     * @return array<string, mixed>
     */
    public static function saveNotificacion(PDO $pdo, array $input, string $timezone = 'America/Caracas'): array
    {
        self::ensureSchema($pdo);

        $tipo = self::boundedText($input['tipo'] ?? 'evento', 64);
        if ($tipo === '') {
            $tipo = 'evento';
        }
        $rawCategoria = strtolower(trim((string) ($input['categoria'] ?? 'operaciones')));
        $categoria = in_array($rawCategoria, self::VALID_CATEGORIAS, true) ? $rawCategoria : 'operaciones';
        $rawDestino = strtolower(trim((string) ($input['destinoRol'] ?? $input['destino_rol'] ?? 'noc')));
        $destinoRol = in_array($rawDestino, self::VALID_DESTINOS, true) ? $rawDestino : 'noc';
        $titulo = self::boundedText($input['titulo'] ?? 'Notificación NOC', self::MAX_TITULO_LENGTH);
        if ($titulo === '') {
            $titulo = 'Notificación NOC';
        }
        $mensaje = self::boundedText($input['mensaje'] ?? '', self::MAX_MENSAJE_LENGTH);
        $actorUsuarioId = self::parseOptionalPositiveInt($input['actorUsuarioId'] ?? $input['actor_usuario_id'] ?? null);
        $actorNombreClean = self::boundedText($input['actorNombre'] ?? $input['actor_nombre'] ?? '', 150);
        $actorNombre = $actorNombreClean !== '' ? $actorNombreClean : null;
        $derivacionId = self::parseOptionalPositiveInt($input['derivacionId'] ?? $input['derivacion_id'] ?? null);
        $corrClean = self::boundedText($input['correlativo'] ?? '', 50);
        $correlativo = $corrClean !== '' ? $corrClean : null;

        $rawPayload = $input['payload'] ?? $input['payloadJson'] ?? $input['payload_json'] ?? [];
        if (is_string($rawPayload)) {
            $decoded = json_decode($rawPayload, true);
            $payloadObj = is_array($decoded) ? $decoded : [];
        } elseif (is_array($rawPayload)) {
            $payloadObj = $rawPayload;
        } else {
            $payloadObj = [];
        }
        $encodedPayload = json_encode($payloadObj, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if ($encodedPayload === false) {
            $encodedPayload = '{}';
        }

        $createdAt = AuthRepository::nowTimezoneSql($timezone);

        $stmt = $pdo->prepare(
            'INSERT INTO notificaciones ' .
            '(tipo, categoria, destino_rol, titulo, mensaje, actor_usuario_id, actor_nombre, derivacion_id, correlativo, payload_json, created_at) ' .
            'VALUES (:tipo, :categoria, :destino_rol, :titulo, :mensaje, :actor_id, :actor_nombre, :derivacion_id, :correlativo, :payload_json, :created_at)'
        );
        $stmt->execute([
            ':tipo' => $tipo,
            ':categoria' => $categoria,
            ':destino_rol' => $destinoRol,
            ':titulo' => $titulo,
            ':mensaje' => $mensaje,
            ':actor_id' => $actorUsuarioId,
            ':actor_nombre' => $actorNombre,
            ':derivacion_id' => $derivacionId,
            ':correlativo' => $correlativo,
            ':payload_json' => $encodedPayload,
            ':created_at' => $createdAt,
        ]);

        $insertedId = (int) $pdo->lastInsertId();
        if ($insertedId > 0) {
            $lookup = $pdo->prepare('SELECT * FROM notificaciones WHERE id = :id LIMIT 1');
            $lookup->execute([':id' => $insertedId]);
            $row = $lookup->fetch(PDO::FETCH_ASSOC);
            if ($row) {
                return self::mapRow($row);
            }
        }

        return [
            'id' => $insertedId,
            'tipo' => $tipo,
            'categoria' => $categoria,
            'destinoRol' => $destinoRol,
            'titulo' => $titulo,
            'mensaje' => $mensaje,
            'actorUsuarioId' => $actorUsuarioId,
            'actorNombre' => $actorNombre,
            'derivacionId' => $derivacionId,
            'correlativo' => $correlativo,
            'payload' => $payloadObj,
            'createdAt' => $createdAt,
        ];
    }

    /**
     * @param array<string, mixed> $filters
     * @return array{data: array<int, array<string, mixed>>, maxId: int, total: int, page: int, limit: int, totalPages: int, hasMore: bool}
     */
    public static function listNotificaciones(PDO $pdo, array $filters = []): array
    {
        self::ensureSchema($pdo);

        $where = [];
        $params = [];
        $maxWhere = [];
        $maxParams = [];

        $destino = strtolower(CatalogRepository::readScalarString($filters['destino'] ?? $filters['destinoRol'] ?? null, 'destino'));
        if ($destino !== '') {
            if (!in_array($destino, self::VALID_DESTINOS, true)) {
                throw new HttpException(400, "Destino de notificación inválido: {$destino}", 'INVALID_FILTER');
            }
            $where[] = 'destino_rol = :destino';
            $params[':destino'] = $destino;
            $maxWhere[] = 'destino_rol = :destino';
            $maxParams[':destino'] = $destino;
        }

        $categoria = strtolower(CatalogRepository::readScalarString($filters['categoria'] ?? null, 'categoria'));
        if ($categoria !== '') {
            if (!in_array($categoria, self::VALID_CATEGORIAS, true)) {
                throw new HttpException(400, "Categoría de notificación inválida: {$categoria}", 'INVALID_FILTER');
            }
            $where[] = 'categoria = :categoria';
            $params[':categoria'] = $categoria;
            $maxWhere[] = 'categoria = :categoria';
            $maxParams[':categoria'] = $categoria;
        }

        $tipo = CatalogRepository::readScalarString($filters['tipo'] ?? null, 'tipo');
        if ($tipo !== '') {
            $where[] = 'tipo = :tipo';
            $params[':tipo'] = $tipo;
            $maxWhere[] = 'tipo = :tipo';
            $maxParams[':tipo'] = $tipo;
        }

        $month = CatalogRepository::readScalarString($filters['month'] ?? null, 'month');
        if ($month !== '') {
            if (preg_match('/^\d{4}-(0[1-9]|1[0-2])$/', $month) !== 1) {
                throw new HttpException(400, 'El parámetro month debe tener formato YYYY-MM', 'INVALID_FILTER');
            }
            $where[] = 'created_at LIKE :month_prefix';
            $params[':month_prefix'] = $month . '%';
        }

        $date = CatalogRepository::readScalarString($filters['date'] ?? null, 'date');
        if ($date !== '') {
            if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $date) !== 1) {
                throw new HttpException(400, 'El parámetro date debe tener formato YYYY-MM-DD', 'INVALID_FILTER');
            }
            $where[] = 'created_at LIKE :date_prefix';
            $params[':date_prefix'] = $date . '%';
        }

        $rawSinceId = CatalogRepository::readScalarString($filters['since_id'] ?? $filters['sinceId'] ?? null, 'since_id');
        $sinceId = 0;
        if ($rawSinceId !== '') {
            if (preg_match('/^\d+$/', $rawSinceId) !== 1) {
                throw new HttpException(400, 'El parámetro since_id es inválido', 'INVALID_FILTER');
            }
            $sinceId = (int) $rawSinceId;
            if ($sinceId > 0) {
                $where[] = 'id > :since_id';
                $params[':since_id'] = $sinceId;
            }
        }

        $q = trim(CatalogRepository::readScalarString($filters['q'] ?? null, 'q'));
        if ($q !== '') {
            $qLower = function_exists('mb_strtolower') ? mb_strtolower($q, 'UTF-8') : strtolower($q);
            $likePattern = '%' . self::escapeLikeLiteral($qLower) . '%';
            $params[':q1'] = $likePattern;
            $params[':q2'] = $likePattern;
            $params[':q3'] = $likePattern;
            $params[':q4'] = $likePattern;
            $params[':q5'] = $likePattern;
            $where[] = "(LOWER(titulo) LIKE :q1 ESCAPE '!' "
                . "OR LOWER(mensaje) LIKE :q2 ESCAPE '!' "
                . "OR LOWER(COALESCE(actor_nombre, '')) LIKE :q3 ESCAPE '!' "
                . "OR LOWER(COALESCE(correlativo, '')) LIKE :q4 ESCAPE '!' "
                . "OR LOWER(tipo) LIKE :q5 ESCAPE '!')";
        }

        $limit = self::DEFAULT_LIMIT;
        $rawLimit = CatalogRepository::readScalarString($filters['limit'] ?? null, 'limit');
        if ($rawLimit !== '') {
            if (preg_match('/^\d+$/', $rawLimit) !== 1 || (int) $rawLimit <= 0) {
                throw new HttpException(400, 'El parámetro limit es inválido', 'INVALID_FILTER');
            }
            $limit = min(self::MAX_LIMIT, (int) $rawLimit);
        }

        $page = 1;
        $rawPage = CatalogRepository::readScalarString($filters['page'] ?? null, 'page');
        if ($rawPage !== '') {
            if (preg_match('/^\d+$/', $rawPage) !== 1 || (int) $rawPage <= 0) {
                throw new HttpException(400, 'El parámetro page es inválido', 'INVALID_FILTER');
            }
            $page = (int) $rawPage;
        }

        $whereSql = $where !== [] ? ' WHERE ' . implode(' AND ', $where) : '';
        $isIncrementalPoll = $sinceId > 0 && $page === 1 && $month === '' && $date === '' && $q === '';

        if ($isIncrementalPoll) {
            $incSql = 'SELECT * FROM notificaciones' . $whereSql . ' ORDER BY id DESC LIMIT ' . ($limit + 1);
            $stmt = $pdo->prepare($incSql);
            $stmt->execute($params);
            $rawRows = $stmt->fetchAll(PDO::FETCH_ASSOC);
            $hasMore = count($rawRows) > $limit;
            if ($hasMore) {
                $rawRows = array_slice($rawRows, 0, $limit);
            }
            $items = array_map([self::class, 'mapRow'], $rawRows);
            $maxId = $sinceId;
            foreach ($items as $item) {
                $itemId = (int) ($item['id'] ?? 0);
                if ($itemId > $maxId) {
                    $maxId = $itemId;
                }
            }
            $total = count($items);
            return [
                'data' => $items,
                'maxId' => $maxId,
                'total' => $total,
                'page' => 1,
                'limit' => $limit,
                'totalPages' => $hasMore ? 2 : 1,
                'hasMore' => $hasMore,
            ];
        }

        $offset = ($page - 1) * $limit;

        $sql = 'SELECT * FROM notificaciones' . $whereSql . ' ORDER BY id DESC LIMIT ' . $limit . ' OFFSET ' . $offset;
        $stmt = $pdo->prepare($sql);
        $stmt->execute($params);
        $items = array_map([self::class, 'mapRow'], $stmt->fetchAll(PDO::FETCH_ASSOC));

        $countSql = 'SELECT COUNT(*) AS total_count FROM notificaciones' . $whereSql;
        $countStmt = $pdo->prepare($countSql);
        $countStmt->execute($params);
        $countRow = $countStmt->fetch(PDO::FETCH_ASSOC);
        $total = (int) ($countRow['total_count'] ?? count($items));
        $totalPages = max(1, (int) ceil($total / $limit));

        $maxSql = 'SELECT COALESCE(MAX(id), 0) AS max_id FROM notificaciones';
        if ($maxWhere !== []) {
            $maxSql .= ' WHERE ' . implode(' AND ', $maxWhere);
        }
        $maxStmt = $pdo->prepare($maxSql);
        $maxStmt->execute($maxParams);
        $maxRow = $maxStmt->fetch(PDO::FETCH_ASSOC);
        $maxId = (int) ($maxRow['max_id'] ?? 0);

        return [
            'data' => $items,
            'maxId' => $maxId,
            'total' => $total,
            'page' => $page,
            'limit' => $limit,
            'totalPages' => $totalPages,
            'hasMore' => ($page * $limit) < $total,
        ];
    }
}
