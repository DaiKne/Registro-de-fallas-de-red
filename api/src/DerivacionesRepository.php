<?php
declare(strict_types=1);

/**
 * Repository for field derivations (remitir active reports, NOC Remitidos list, and technician updates).
 */
final class DerivacionesRepository
{
    public const VALID_ESTADOS = ['PENDIENTE', 'EN_PROCESO', 'RESUELTO'];
    private const MAX_LIST_LIMIT = 1000;
    private const MAX_AREA_LENGTH = 100;
    private const MAX_REMITIDO_POR_LENGTH = 150;
    private const MAX_OBSERVACION_LENGTH = 2000;

    /** @var ?WeakMap<PDO, bool> */
    private static ?WeakMap $ensuredPdos = null;

    public static function ensureSchema(PDO $pdo): void
    {
        AuthRepository::ensureSchema($pdo);
        if (self::$ensuredPdos === null) {
            self::$ensuredPdos = new WeakMap();
        }
        if (isset(self::$ensuredPdos[$pdo])) {
            return;
        }

        $driver = strtolower((string) $pdo->getAttribute(PDO::ATTR_DRIVER_NAME));
        if ($driver === 'sqlite') {
            $pdo->exec(<<<'SQL'
CREATE TABLE IF NOT EXISTS derivaciones (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    registro_id INTEGER NOT NULL REFERENCES registros(id) ON DELETE CASCADE ON UPDATE CASCADE,
    correlativo TEXT DEFAULT NULL,
    tecnico_usuario_id INTEGER DEFAULT NULL REFERENCES usuarios(id) ON DELETE SET NULL ON UPDATE CASCADE,
    observacion_derivacion TEXT DEFAULT NULL,
    fecha_derivacion TEXT DEFAULT (datetime('now')),
    area_derivada TEXT DEFAULT NULL,
    remitido_por TEXT DEFAULT NULL,
    estado TEXT NOT NULL DEFAULT 'PENDIENTE' CHECK (estado IN ('PENDIENTE', 'EN_PROCESO', 'RESUELTO')),
    visto_at TEXT DEFAULT NULL,
    recibido_at TEXT DEFAULT NULL,
    recibido_por_usuario_id INTEGER DEFAULT NULL REFERENCES usuarios(id) ON DELETE SET NULL ON UPDATE CASCADE,
    recibido_por_nombre TEXT DEFAULT NULL,
    registro_area_derivada TEXT DEFAULT NULL,
    observacion_area TEXT DEFAULT NULL,
    comentario_at TEXT DEFAULT NULL,
    comentario_por_usuario_id INTEGER DEFAULT NULL REFERENCES usuarios(id) ON DELETE SET NULL ON UPDATE CASCADE,
    comentario_por_nombre TEXT DEFAULT NULL,
    oculto INTEGER NOT NULL DEFAULT 0 CHECK (oculto IN (0, 1))
);
CREATE INDEX IF NOT EXISTS idx_derivaciones_registro_id ON derivaciones(registro_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_derivaciones_correlativo ON derivaciones(correlativo) WHERE correlativo IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_derivaciones_tecnico_estado ON derivaciones(tecnico_usuario_id, estado);
CREATE INDEX IF NOT EXISTS idx_derivaciones_area_estado ON derivaciones(area_derivada, estado);
CREATE INDEX IF NOT EXISTS idx_derivaciones_fecha ON derivaciones(fecha_derivacion);
CREATE INDEX IF NOT EXISTS idx_derivaciones_oculto ON derivaciones(oculto);
SQL);
            $colsStmt = $pdo->query('PRAGMA table_info(derivaciones)');
            $existingCols = [];
            if ($colsStmt !== false) {
                foreach ($colsStmt->fetchAll(PDO::FETCH_ASSOC) as $col) {
                    $existingCols[strtolower((string) ($col['name'] ?? ''))] = true;
                }
            }
            if (!isset($existingCols['visto_at'])) {
                $pdo->exec('ALTER TABLE derivaciones ADD COLUMN visto_at TEXT DEFAULT NULL');
            }
            if (!isset($existingCols['recibido_at'])) {
                $pdo->exec('ALTER TABLE derivaciones ADD COLUMN recibido_at TEXT DEFAULT NULL');
            }
            if (!isset($existingCols['oculto'])) {
                $pdo->exec('ALTER TABLE derivaciones ADD COLUMN oculto INTEGER NOT NULL DEFAULT 0');
            }
            if (!isset($existingCols['recibido_por_usuario_id'])) {
                $pdo->exec('ALTER TABLE derivaciones ADD COLUMN recibido_por_usuario_id INTEGER DEFAULT NULL');
            }
            if (!isset($existingCols['recibido_por_nombre'])) {
                $pdo->exec('ALTER TABLE derivaciones ADD COLUMN recibido_por_nombre TEXT DEFAULT NULL');
            }
            if (!isset($existingCols['comentario_at'])) {
                $pdo->exec('ALTER TABLE derivaciones ADD COLUMN comentario_at TEXT DEFAULT NULL');
            }
            if (!isset($existingCols['comentario_por_usuario_id'])) {
                $pdo->exec('ALTER TABLE derivaciones ADD COLUMN comentario_por_usuario_id INTEGER DEFAULT NULL');
            }
            if (!isset($existingCols['comentario_por_nombre'])) {
                $pdo->exec('ALTER TABLE derivaciones ADD COLUMN comentario_por_nombre TEXT DEFAULT NULL');
            }
        } else {
            $pdo->exec(<<<'SQL'
CREATE TABLE IF NOT EXISTS `derivaciones` (
    `id` int(11) NOT NULL AUTO_INCREMENT,
    `registro_id` int(11) NOT NULL,
    `correlativo` varchar(50) DEFAULT NULL,
    `tecnico_usuario_id` int(11) DEFAULT NULL,
    `observacion_derivacion` text DEFAULT NULL,
    `fecha_derivacion` datetime DEFAULT current_timestamp(),
    `area_derivada` varchar(100) DEFAULT NULL,
    `remitido_por` varchar(150) DEFAULT NULL,
    `estado` enum('PENDIENTE','EN_PROCESO','RESUELTO') NOT NULL DEFAULT 'PENDIENTE',
    `visto_at` datetime DEFAULT NULL,
    `recibido_at` datetime DEFAULT NULL,
    `recibido_por_usuario_id` int(11) DEFAULT NULL,
    `recibido_por_nombre` varchar(150) DEFAULT NULL,
    `registro_area_derivada` varchar(100) DEFAULT NULL,
    `observacion_area` text DEFAULT NULL,
    `comentario_at` datetime DEFAULT NULL,
    `comentario_por_usuario_id` int(11) DEFAULT NULL,
    `comentario_por_nombre` varchar(150) DEFAULT NULL,
    `oculto` tinyint(1) NOT NULL DEFAULT 0,
    PRIMARY KEY (`id`),
    UNIQUE KEY `uq_derivaciones_correlativo` (`correlativo`),
    KEY `idx_derivaciones_registro_id` (`registro_id`),
    KEY `idx_derivaciones_tecnico_estado` (`tecnico_usuario_id`, `estado`),
    KEY `idx_derivaciones_area_estado` (`area_derivada`, `estado`),
    KEY `idx_derivaciones_fecha` (`fecha_derivacion`),
    KEY `idx_derivaciones_oculto` (`oculto`),
    CONSTRAINT `fk_derivaciones_registro`
        FOREIGN KEY (`registro_id`) REFERENCES `registros` (`id`)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    CONSTRAINT `fk_derivaciones_tecnico_usuario`
        FOREIGN KEY (`tecnico_usuario_id`) REFERENCES `usuarios` (`id`)
        ON DELETE SET NULL
        ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
SQL);
            $colsStmt = $pdo->query('SHOW COLUMNS FROM `derivaciones`');
            $existingCols = [];
            if ($colsStmt !== false) {
                foreach ($colsStmt->fetchAll(PDO::FETCH_ASSOC) as $col) {
                    $existingCols[strtolower((string) ($col['Field'] ?? ''))] = true;
                }
            }
            if (!isset($existingCols['visto_at'])) {
                $pdo->exec('ALTER TABLE `derivaciones` ADD COLUMN `visto_at` datetime DEFAULT NULL AFTER `estado`');
            }
            if (!isset($existingCols['recibido_at'])) {
                $pdo->exec('ALTER TABLE `derivaciones` ADD COLUMN `recibido_at` datetime DEFAULT NULL AFTER `visto_at`');
            }
            if (!isset($existingCols['recibido_por_usuario_id'])) {
                $pdo->exec('ALTER TABLE `derivaciones` ADD COLUMN `recibido_por_usuario_id` int(11) DEFAULT NULL AFTER `recibido_at`');
            }
            if (!isset($existingCols['recibido_por_nombre'])) {
                $pdo->exec('ALTER TABLE `derivaciones` ADD COLUMN `recibido_por_nombre` varchar(150) DEFAULT NULL AFTER `recibido_por_usuario_id`');
            }
            if (!isset($existingCols['comentario_at'])) {
                $pdo->exec('ALTER TABLE `derivaciones` ADD COLUMN `comentario_at` datetime DEFAULT NULL AFTER `observacion_area`');
            }
            if (!isset($existingCols['comentario_por_usuario_id'])) {
                $pdo->exec('ALTER TABLE `derivaciones` ADD COLUMN `comentario_por_usuario_id` int(11) DEFAULT NULL AFTER `comentario_at`');
            }
            if (!isset($existingCols['comentario_por_nombre'])) {
                $pdo->exec('ALTER TABLE `derivaciones` ADD COLUMN `comentario_por_nombre` varchar(150) DEFAULT NULL AFTER `comentario_por_usuario_id`');
            }
            if (!isset($existingCols['oculto'])) {
                $pdo->exec('ALTER TABLE `derivaciones` ADD COLUMN `oculto` tinyint(1) NOT NULL DEFAULT 0 AFTER `comentario_por_nombre`');
            }
        }

        self::$ensuredPdos[$pdo] = true;
    }

    /**
     * @param array<string, mixed> $row
     * @return array<string, mixed>
     */
    private static function mapDerivacionRow(array $row): array
    {
        $rawUsuarios = $row['usuarios'] ?? null;
        $usuarios = ($rawUsuarios !== null && $rawUsuarios !== '' && is_numeric($rawUsuarios))
            ? (int) $rawUsuarios
            : null;

        $corr = trim((string) ($row['correlativo'] ?? ''));
        if ($corr === '' && !empty($row['id_evento'])) {
            $extracted = RecordMapper::extractCorrelativo((string) $row['id_evento']);
            $corr = $extracted > 0 ? RecordMapper::padCorrelativo($extracted) : '';
        }

        $estado = strtoupper(trim((string) ($row['estado'] ?? 'PENDIENTE')));
        $regAreaClean = isset($row['registro_area_derivada']) && trim((string) $row['registro_area_derivada']) !== ''
            ? trim((string) $row['registro_area_derivada'])
            : null;
        $vistoAt = isset($row['visto_at']) && trim((string) $row['visto_at']) !== ''
            ? trim((string) $row['visto_at'])
            : null;
        $recibidoAtExplicit = isset($row['recibido_at']) && trim((string) $row['recibido_at']) !== ''
            ? trim((string) $row['recibido_at'])
            : null;
        $recibidoAt = $recibidoAtExplicit ?? ($estado === 'RESUELTO' ? $regAreaClean : null);
        $observacionArea = trim((string) ($row['observacion_area'] ?? ''));
        $tecnicoNombre = trim((string) ($row['tecnico_nombre'] ?? ''));

        $recibidoPorUsuarioId = isset($row['recibido_por_usuario_id']) && $row['recibido_por_usuario_id'] !== null && $row['recibido_por_usuario_id'] !== ''
            ? (int) $row['recibido_por_usuario_id']
            : null;
        $recibidoPorNombreExplicit = isset($row['recibido_por_nombre']) && trim((string) $row['recibido_por_nombre']) !== ''
            ? trim((string) $row['recibido_por_nombre'])
            : null;
        $recibidoPorNombre = $recibidoPorNombreExplicit ?? ($recibidoAt !== null && $tecnicoNombre !== '' ? $tecnicoNombre : null);

        $comentarioAtExplicit = isset($row['comentario_at']) && trim((string) $row['comentario_at']) !== ''
            ? trim((string) $row['comentario_at'])
            : null;
        $comentarioAt = $comentarioAtExplicit ?? ($observacionArea !== '' ? $regAreaClean : null);
        $comentarioPorUsuarioId = isset($row['comentario_por_usuario_id']) && $row['comentario_por_usuario_id'] !== null && $row['comentario_por_usuario_id'] !== ''
            ? (int) $row['comentario_por_usuario_id']
            : null;
        $comentarioPorNombreExplicit = isset($row['comentario_por_nombre']) && trim((string) $row['comentario_por_nombre']) !== ''
            ? trim((string) $row['comentario_por_nombre'])
            : null;
        $comentarioPorNombre = $comentarioPorNombreExplicit ?? ($observacionArea !== '' && $tecnicoNombre !== '' ? $tecnicoNombre : null);

        return [
            'id' => (int) ($row['id'] ?? 0),
            'registroId' => (int) ($row['registro_id'] ?? 0),
            'correlativo' => $corr,
            'idEvento' => (string) ($row['id_evento'] ?? ''),
            'registroEstado' => (string) ($row['registro_estado'] ?? ''),
            'analistaNombre' => trim((string) ($row['analista_nombre'] ?? '')),
            'tipoFalla' => (string) ($row['tipo_falla_desc'] ?? ''),
            'olt' => (string) ($row['equipo_desc'] ?? ''),
            'tarjeta' => (string) ($row['tarjeta'] ?? ''),
            'pon' => (string) ($row['pon'] ?? ''),
            'cajaNap' => (string) ($row['caja_nap'] ?? ''),
            'coordenadas' => (string) ($row['coordenadas'] ?? ''),
            'usuarios' => $usuarios,
            'ticket' => (string) ($row['ticket'] ?? ''),
            'fechaInicio' => (string) ($row['fecha_inicio'] ?? ''),
            'horaInicio' => RecordMapper::normalizeTime(isset($row['hora_inicio']) ? (string) $row['hora_inicio'] : null),
            'fechaAccion' => (string) ($row['fecha_accion'] ?? ''),
            'horaAccion' => RecordMapper::normalizeTime(isset($row['hora_accion']) ? (string) $row['hora_accion'] : null),
            'fechaActualizacion' => (string) ($row['fecha_actualizacion'] ?? ''),
            'tiempoAfectacion' => (string) ($row['tiempo_afectacion'] ?? ''),
            'acciones' => (string) ($row['acciones'] ?? ''),
            'observacion' => (string) ($row['observacion'] ?? ''),
            'observacionActualizacion' => (string) ($row['observacion_actualizacion'] ?? ''),
            'tecnicoUsuarioId' => isset($row['tecnico_usuario_id']) && $row['tecnico_usuario_id'] !== null && $row['tecnico_usuario_id'] !== ''
                ? (int) $row['tecnico_usuario_id']
                : null,
            'tecnicoNombre' => $tecnicoNombre,
            'tecnicoArea' => trim((string) ($row['tecnico_area'] ?? '')),
            'areaDerivada' => trim((string) ($row['area_derivada'] ?? '')),
            'remitidoPor' => trim((string) ($row['remitido_por'] ?? '')),
            'observacionDerivacion' => trim((string) ($row['observacion_derivacion'] ?? '')),
            'fechaDerivacion' => trim((string) ($row['fecha_derivacion'] ?? '')),
            'estado' => $estado,
            'vistoAt' => $vistoAt,
            'recibidoAt' => $recibidoAt,
            'recibidoPorUsuarioId' => $recibidoPorUsuarioId,
            'recibidoPorNombre' => $recibidoPorNombre,
            'registroAreaDerivada' => $regAreaClean,
            'observacionArea' => $observacionArea,
            'comentarioAt' => $comentarioAt,
            'comentarioPorUsuarioId' => $comentarioPorUsuarioId,
            'comentarioPorNombre' => $comentarioPorNombre,
            'oculto' => ((int) ($row['oculto'] ?? 0)) === 1,
        ];
    }

    private static function baseSelectSql(array $capabilities): string
    {
        $obsActExpr = !empty($capabilities['hasObservacionActualizacion'])
            ? 'r.observacion_actualizacion'
            : 'NULL AS observacion_actualizacion';
        $fechaActExpr = !empty($capabilities['hasFechaActualizacion'])
            ? 'r.fecha_actualizacion'
            : 'NULL AS fecha_actualizacion';
        $fechaAccionExpr = !empty($capabilities['hasFechaAccion'])
            ? 'r.fecha_accion'
            : 'NULL AS fecha_accion';
        $accionesExpr = !empty($capabilities['hasAcciones'])
            ? 'r.acciones'
            : 'NULL AS acciones';

        return 'SELECT d.*, ' .
            'r.id_evento, r.estado AS registro_estado, r.fecha_inicio, r.hora_inicio, ' .
            $fechaAccionExpr . ', r.hora_accion, ' . $fechaActExpr . ', ' .
            'r.tarjeta, r.pon, r.caja_nap, r.coordenadas, r.usuarios, r.ticket, r.tiempo_afectacion, r.observacion, ' .
            $obsActExpr . ', ' . $accionesExpr . ', ' .
            'a.nombre AS analista_nombre, ' .
            'tf.descripcion AS tipo_falla_desc, ' .
            'e.descripcion AS equipo_desc, ' .
            'u.nombre AS tecnico_nombre, ' .
            'u.area AS tecnico_area ' .
            'FROM derivaciones d ' .
            'INNER JOIN registros r ON r.id = d.registro_id ' .
            'LEFT JOIN analistas a ON a.id = r.analista_id ' .
            'LEFT JOIN tipos_de_fallas tf ON tf.id = r.tipo_falla_id ' .
            'LEFT JOIN equipo_hub_olt e ON e.id = r.equipo_id ' .
            'LEFT JOIN usuarios u ON u.id = d.tecnico_usuario_id';
    }

    private static function normalizeAreaKey(mixed $value): string
    {
        return strtolower(trim((string) ($value ?? '')));
    }

    private static function effectiveAreaExpr(): string
    {
        return "LOWER(TRIM(COALESCE(NULLIF(TRIM(d.area_derivada), ''), u.area, '')))";
    }

    /**
     * @return array{id: int, nombre: string, rol: string, area: string, areaKey: string, activo: bool}
     */
    private static function resolveTecnicoUser(PDO $pdo, int $tecnicoUserId): array
    {
        $tecId = CatalogRepository::parseRequiredPositiveId($tecnicoUserId, 'ID de técnico inválido', 'INVALID_TECNICO_ID');
        $stmt = $pdo->prepare('SELECT id, nombre, rol, area, activo FROM usuarios WHERE id = :id LIMIT 1');
        $stmt->execute([':id' => $tecId]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!$row) {
            throw new HttpException(404, 'Técnico no encontrado', 'NOT_FOUND');
        }
        $nombre = trim((string) ($row['nombre'] ?? ''));
        $area = trim((string) ($row['area'] ?? ''));
        return [
            'id' => (int) $row['id'],
            'nombre' => $nombre !== '' ? $nombre : 'Técnico',
            'rol' => strtolower(trim((string) ($row['rol'] ?? ''))),
            'area' => $area,
            'areaKey' => self::normalizeAreaKey($area),
            'activo' => ((int) ($row['activo'] ?? 0)) === 1,
        ];
    }

    /**
     * @return ?array<string, mixed>
     */
    private static function fetchDerivacionById(PDO $pdo, int $id, array $capabilities): ?array
    {
        $sql = self::baseSelectSql($capabilities) . ' WHERE d.id = :id LIMIT 1';
        $stmt = $pdo->prepare($sql);
        $stmt->execute([':id' => $id]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        return $row ? self::mapDerivacionRow($row) : null;
    }

    private static function computeCaracasElapsedText(string $fechaInicio, string $horaInicio, DateTimeImmutable $nowDt): string
    {
        $tz = $nowDt->getTimezone();
        $cleanTime = trim($horaInicio);
        if (preg_match('/^\d{1,2}:\d{2}$/', $cleanTime) === 1) {
            $cleanTime .= ':00';
        }
        $startDt = DateTimeImmutable::createFromFormat('!Y-m-d H:i:s', trim($fechaInicio) . ' ' . $cleanTime, $tz);
        if ($startDt === false) {
            return '0 min';
        }
        $diffMin = max(0, (int) floor(($nowDt->getTimestamp() - $startDt->getTimestamp()) / 60));
        if ($diffMin < 60) {
            return $diffMin . ' min';
        }
        $hours = intdiv($diffMin, 60);
        $mins = $diffMin % 60;
        if ($hours < 24) {
            return $mins > 0 ? "{$hours} hr {$mins} min" : "{$hours} hr";
        }
        $days = intdiv($hours, 24);
        $remHours = $hours % 24;
        $parts = ["{$days} d"];
        if ($remHours > 0) {
            $parts[] = "{$remHours} hr";
        }
        if ($mins > 0) {
            $parts[] = "{$mins} min";
        }
        return implode(' ', $parts);
    }

    /**
     * @param array<int, array<string, mixed>> $items
     * @return array{total: int, pendiente: int, enProceso: int, resuelto: int}
     */
    private static function computeStats(array $items): array
    {
        $stats = ['total' => count($items), 'pendiente' => 0, 'enProceso' => 0, 'resuelto' => 0];
        foreach ($items as $item) {
            $est = strtoupper((string) ($item['estado'] ?? ''));
            if ($est === 'PENDIENTE') {
                $stats['pendiente']++;
            } elseif ($est === 'EN_PROCESO') {
                $stats['enProceso']++;
            } elseif ($est === 'RESUELTO') {
                $stats['resuelto']++;
            }
        }
        return $stats;
    }

    /**
     * @param array<string, mixed> $body
     * @param array<string, mixed> $session
     * @param array<string, mixed> $capabilities
     * @return array{derivacion: array<string, mixed>, registroFinalizado: array<string, mixed>}
     */
    public static function createDerivacion(
        PDO $pdo,
        array $body,
        array $session,
        array $capabilities,
        string $timezone = 'America/Caracas'
    ): array {
        self::ensureSchema($pdo);

        $rawTecId = $body['tecnicoUsuarioId'] ?? $body['tecnico_usuario_id'] ?? null;
        $tecnicoUsuarioId = CatalogRepository::parseRequiredPositiveId(
            $rawTecId,
            'El técnico / área destino es obligatorio',
            'INVALID_TECNICO_ID'
        );

        $tecStmt = $pdo->prepare(
            "SELECT id, nombre, rol, area, activo FROM usuarios WHERE id = :id AND rol = 'tecnico' AND activo = 1 LIMIT 1"
        );
        $tecStmt->execute([':id' => $tecnicoUsuarioId]);
        $tecnico = $tecStmt->fetch(PDO::FETCH_ASSOC);
        if (!$tecnico) {
            throw new HttpException(404, 'El técnico seleccionado no existe o está inactivo', 'TECNICO_NOT_FOUND');
        }

        $rawRemitidoPor = CatalogRepository::readScalarString(
            $body['remitidoPor'] ?? $body['remitido_por'] ?? null,
            'remitidoPor'
        );
        $remitidoPor = $rawRemitidoPor !== '' ? $rawRemitidoPor : trim((string) ($session['nombre'] ?? 'NOC'));
        if ($remitidoPor === '') {
            throw new HttpException(400, 'El campo remitido_por es obligatorio', 'MISSING_REMITIDO_POR');
        }

        $observacionDerivacion = CatalogRepository::readScalarString(
            $body['observacionDerivacion'] ?? $body['observacion_derivacion'] ?? null,
            'observacionDerivacion'
        );
        $acciones = CatalogRepository::readScalarString($body['acciones'] ?? null, 'acciones');

        $rawRegistroId = $body['registroId'] ?? $body['registro_id'] ?? null;
        $rawCorr = CatalogRepository::readScalarString($body['corr'] ?? $body['idEvento'] ?? null, 'corr');

        $corrNum = 0;
        if ($rawCorr !== '') {
            $corrNum = RecordMapper::extractCorrelativo($rawCorr);
            if ($corrNum <= 0) {
                throw new HttpException(400, 'El correlativo del reporte es inválido', 'INVALID_ID');
            }
        } elseif ($rawRegistroId !== null && $rawRegistroId !== '') {
            $registroId = CatalogRepository::parseRequiredPositiveId(
                $rawRegistroId,
                'El ID del registro es inválido',
                'INVALID_ID'
            );
            $regLookup = $pdo->prepare('SELECT id, id_evento FROM registros WHERE id = :id LIMIT 1');
            $regLookup->execute([':id' => $registroId]);
            $regRow = $regLookup->fetch(PDO::FETCH_ASSOC);
            if (!$regRow) {
                throw new HttpException(404, 'Reporte no encontrado', 'NOT_FOUND');
            }
            $corrNum = RecordMapper::extractCorrelativo((string) ($regRow['id_evento'] ?? ''));
            if ($corrNum <= 0) {
                throw new HttpException(400, 'El reporte no tiene un correlativo válido', 'INVALID_ID');
            }
        } else {
            throw new HttpException(400, 'Se requiere registroId o corr para remitir el reporte', 'MISSING_EVENT_REF');
        }

        $paddedCorr = RecordMapper::padCorrelativo($corrNum);
        $eventRows = RegistroRepository::findByCorrelativo($pdo, $paddedCorr, $capabilities, $timezone);
        if ($eventRows === []) {
            throw new HttpException(404, 'Evento no encontrado', 'NOT_FOUND');
        }

        foreach ($eventRows as $row) {
            if (strtoupper(trim((string) ($row['estado'] ?? ''))) === 'FINALIZACION') {
                throw new HttpException(
                    409,
                    'Este evento ya se encuentra finalizado',
                    'EVENT_ALREADY_FINALIZED',
                    ['corr' => $paddedCorr]
                );
            }
        }

        $existingDerivStmt = $pdo->prepare('SELECT id FROM derivaciones WHERE correlativo = :corr LIMIT 1');
        $existingDerivStmt->execute([':corr' => $paddedCorr]);
        if ($existingDerivStmt->fetch(PDO::FETCH_ASSOC)) {
            throw new HttpException(
                409,
                'Este evento ya fue remitido anteriormente',
                'EVENT_ALREADY_FINALIZED',
                ['corr' => $paddedCorr]
            );
        }

        $inicioRow = $eventRows[0];
        $latestRow = $eventRows[count($eventRows) - 1];
        $rawTecArea = $tecnico['area'] ?? null;
        $areaDerivada = (is_string($rawTecArea) && trim($rawTecArea) !== '')
            ? trim($rawTecArea)
            : trim((string) ($tecnico['nombre'] ?? 'Técnico'));

        try {
            $tz = new DateTimeZone($timezone !== '' ? $timezone : 'America/Caracas');
        } catch (Throwable) {
            $tz = new DateTimeZone('America/Caracas');
        }
        $nowDt = new DateTimeImmutable('now', $tz);
        $fechaAccion = $nowDt->format('Y-m-d');
        $horaAccion = $nowDt->format('H:i');
        $nowSql = $nowDt->format('Y-m-d H:i:s');

        $fechaInicio = (string) ($inicioRow['fecha'] ?? $fechaAccion);
        $horaInicio = (string) ($inicioRow['hora'] ?? $horaAccion);
        $tiempoAfectacion = self::computeCaracasElapsedText($fechaInicio, $horaInicio, $nowDt);

        $observacionActualizacion = $observacionDerivacion !== ''
            ? "Remitido a {$areaDerivada}: {$observacionDerivacion}"
            : "Remitido a {$areaDerivada}";

        $analistaParaRegistro = 'S/A';
        try {
            CatalogRepository::resolveAnalistaId($pdo, null, $remitidoPor);
            $analistaParaRegistro = $remitidoPor;
        } catch (Throwable) {
            $latestAnalista = trim((string) ($latestRow['analista'] ?? ''));
            $analistaParaRegistro = $latestAnalista !== '' ? $latestAnalista : 'S/A';
        }

        $createdReg = RegistroRepository::create(
            $pdo,
            [
                'id' => RecordMapper::formatEventId('FINALIZACION', $corrNum),
                'estado' => 'FINALIZACION',
                'analista' => $analistaParaRegistro,
                'fecha' => $fechaInicio,
                'hora' => $horaInicio,
                'fechaAccion' => $fechaAccion,
                'horaAccion' => $horaAccion,
                'fechaActualizacion' => $nowSql,
                'tipoFalla' => (string) ($latestRow['tipoFalla'] ?? $inicioRow['tipoFalla'] ?? ''),
                'olt' => (string) ($latestRow['olt'] ?? $inicioRow['olt'] ?? ''),
                'tarjeta' => (string) ($latestRow['tarjeta'] ?? $inicioRow['tarjeta'] ?? ''),
                'pon' => (string) ($latestRow['pon'] ?? $inicioRow['pon'] ?? ''),
                'cajaNap' => (string) ($latestRow['cajaNap'] ?? $inicioRow['cajaNap'] ?? ''),
                'coordenadasNap' => (string) ($latestRow['coordenadasNap'] ?? $inicioRow['coordenadasNap'] ?? ''),
                'usuarios' => $latestRow['usuarios'] ?? $inicioRow['usuarios'] ?? '',
                'ticket' => (string) ($latestRow['ticket'] ?? $inicioRow['ticket'] ?? ''),
                'tiempoAfectacion' => $tiempoAfectacion,
                'observacion' => (string) ($inicioRow['observacion'] ?? $observacionActualizacion),
                'observacionActualizacion' => $observacionActualizacion,
                'acciones' => $acciones !== '' ? $acciones : (string) ($latestRow['acciones'] ?? ''),
            ],
            $capabilities,
            $timezone
        );

        $finalizedDbId = (int) ($createdReg['data']['dbId'] ?? 0);

        try {
            $insStmt = $pdo->prepare(
                'INSERT INTO derivaciones ' .
                '(registro_id, correlativo, tecnico_usuario_id, observacion_derivacion, fecha_derivacion, area_derivada, remitido_por, estado) ' .
                'VALUES (:registro_id, :corr, :tecnico_id, :obs, :fecha, :area, :remitido_por, :estado)'
            );
            $insStmt->execute([
                ':registro_id' => $finalizedDbId,
                ':corr' => $paddedCorr,
                ':tecnico_id' => $tecnicoUsuarioId,
                ':obs' => $observacionDerivacion !== '' ? $observacionDerivacion : null,
                ':fecha' => $nowSql,
                ':area' => $areaDerivada,
                ':remitido_por' => $remitidoPor,
                ':estado' => 'PENDIENTE',
            ]);
            $derivacionId = (int) $pdo->lastInsertId();
        } catch (Throwable $e) {
            try {
                $delStmt = $pdo->prepare('DELETE FROM registros WHERE id = :id');
                $delStmt->execute([':id' => $finalizedDbId]);
            } catch (Throwable) {
                // Ignore rollback cleanup failure
            }
            $msg = $e->getMessage();
            if (stripos($msg, 'UNIQUE') !== false || stripos($msg, 'Duplicate entry') !== false || (string) $e->getCode() === '23000') {
                throw new HttpException(
                    409,
                    'Este evento ya fue remitido anteriormente',
                    'EVENT_ALREADY_FINALIZED',
                    ['corr' => $paddedCorr]
                );
            }
            throw $e;
        }

        $derivacion = self::fetchDerivacionById($pdo, $derivacionId, $capabilities);
        if ($derivacion === null) {
            throw new HttpException(500, 'No se pudo recuperar la derivación creada', 'DERIVACION_LOOKUP_FAILED');
        }

        return [
            'derivacion' => $derivacion,
            'registroFinalizado' => $createdReg['data'],
        ];
    }

    /**
     * @param array<string, mixed> $filters
     * @return array{data: array<int, array<string, mixed>>, stats: array{total: int, pendiente: int, enProceso: int, resuelto: int, ocultos: int}}
     */
    public static function listDerivaciones(PDO $pdo, array $filters, array $capabilities, bool $includeHidden = false): array
    {
        self::ensureSchema($pdo);

        $where = [];
        $params = [];
        $statsWhere = [];
        $statsParams = [];

        if (!$includeHidden) {
            $where[] = 'COALESCE(d.oculto, 0) = 0';
            $statsWhere[] = 'COALESCE(oculto, 0) = 0';
        }

        $estado = strtoupper(CatalogRepository::readScalarString($filters['estado'] ?? null, 'estado'));
        if ($estado !== '') {
            if (!in_array($estado, self::VALID_ESTADOS, true)) {
                throw new HttpException(400, "Estado de derivación inválido: {$estado}", 'INVALID_ESTADO');
            }
            $where[] = 'd.estado = :estado';
            $params[':estado'] = $estado;
        }

        $rawTecId = CatalogRepository::readScalarString($filters['tecnico_usuario_id'] ?? null, 'tecnico_usuario_id');
        if ($rawTecId !== '') {
            $tecId = CatalogRepository::parseRequiredPositiveId($rawTecId, 'El filtro tecnico_usuario_id es inválido', 'INVALID_FILTER');
            $where[] = 'd.tecnico_usuario_id = :tec_id';
            $params[':tec_id'] = $tecId;
        }

        $month = CatalogRepository::readScalarString($filters['month'] ?? null, 'month');
        if ($month !== '') {
            if (preg_match('/^\d{4}-\d{2}$/', $month) !== 1) {
                throw new HttpException(400, 'El parámetro month debe tener formato YYYY-MM', 'INVALID_FILTER');
            }
            $where[] = 'd.fecha_derivacion LIKE :month_prefix';
            $params[':month_prefix'] = $month . '%';
            $statsWhere[] = 'fecha_derivacion LIKE :month_prefix';
            $statsParams[':month_prefix'] = $month . '%';
        }

        $q = CatalogRepository::readScalarString($filters['q'] ?? null, 'q');
        if ($q !== '') {
            $escaped = str_replace(['!', '%', '_'], ['!!', '!%', '!_'], $q);
            $like = '%' . $escaped . '%';
            $searchCols = [
                "COALESCE(r.id_evento, '') LIKE :q1 ESCAPE '!'",
                "COALESCE(d.correlativo, '') LIKE :q2 ESCAPE '!'",
                "COALESCE(d.area_derivada, '') LIKE :q3 ESCAPE '!'",
                "COALESCE(d.remitido_por, '') LIKE :q4 ESCAPE '!'",
                "COALESCE(d.observacion_derivacion, '') LIKE :q5 ESCAPE '!'",
                "COALESCE(d.observacion_area, '') LIKE :q6 ESCAPE '!'",
                "COALESCE(d.recibido_por_nombre, '') LIKE :q11 ESCAPE '!'",
                "COALESCE(tf.descripcion, '') LIKE :q7 ESCAPE '!'",
                "COALESCE(e.descripcion, '') LIKE :q8 ESCAPE '!'",
                "COALESCE(u.nombre, '') LIKE :q9 ESCAPE '!'",
                "COALESCE(r.caja_nap, '') LIKE :q10 ESCAPE '!'",
            ];
            for ($i = 1; $i <= 11; $i++) {
                $params[':q' . $i] = $like;
            }
            $where[] = '(' . implode(' OR ', $searchCols) . ')';
        }

        $limit = 200;
        $rawLimit = CatalogRepository::readScalarString($filters['limit'] ?? null, 'limit');
        if ($rawLimit !== '') {
            if (preg_match('/^\d+$/', $rawLimit) !== 1 || (int) $rawLimit <= 0) {
                throw new HttpException(400, 'El parámetro limit es inválido', 'INVALID_FILTER');
            }
            $limit = min(self::MAX_LIST_LIMIT, (int) $rawLimit);
        }

        $sql = self::baseSelectSql($capabilities);
        if ($where !== []) {
            $sql .= ' WHERE ' . implode(' AND ', $where);
        }
        $sql .= ' ORDER BY d.fecha_derivacion DESC, d.id DESC LIMIT ' . $limit;

        $stmt = $pdo->prepare($sql);
        $stmt->execute($params);
        $items = array_map([self::class, 'mapDerivacionRow'], $stmt->fetchAll(PDO::FETCH_ASSOC));

        $statsSql = 'SELECT estado, COALESCE(oculto, 0) AS is_oculto, COUNT(*) AS total FROM derivaciones';
        if ($statsWhere !== []) {
            $statsSql .= ' WHERE ' . implode(' AND ', $statsWhere);
        }
        $statsSql .= ' GROUP BY estado, COALESCE(oculto, 0)';
        $statsStmt = $pdo->prepare($statsSql);
        $statsStmt->execute($statsParams);
        $stats = ['total' => 0, 'pendiente' => 0, 'enProceso' => 0, 'resuelto' => 0, 'ocultos' => 0];
        foreach ($statsStmt->fetchAll(PDO::FETCH_ASSOC) as $sRow) {
            $cnt = (int) ($sRow['total'] ?? 0);
            $est = strtoupper((string) ($sRow['estado'] ?? ''));
            $isOculto = ((int) ($sRow['is_oculto'] ?? 0)) === 1;
            $stats['total'] += $cnt;
            if ($isOculto) {
                $stats['ocultos'] += $cnt;
            }
            if ($est === 'PENDIENTE') {
                $stats['pendiente'] += $cnt;
            } elseif ($est === 'EN_PROCESO') {
                $stats['enProceso'] += $cnt;
            } elseif ($est === 'RESUELTO') {
                $stats['resuelto'] += $cnt;
            }
        }

        return [
            'data' => $items,
            'stats' => $stats,
        ];
    }

    /**
     * @param array<string, mixed> $filters
     * @return array{data: array<int, array<string, mixed>>, stats: array{total: int, pendiente: int, enProceso: int, resuelto: int}}
     */
    public static function listDerivacionesForTecnico(PDO $pdo, int $tecnicoUserId, array $filters, array $capabilities): array
    {
        self::ensureSchema($pdo);
        $actor = self::resolveTecnicoUser($pdo, $tecnicoUserId);

        $scopeClause = $actor['areaKey'] !== ''
            ? '(d.tecnico_usuario_id = :tec_id OR ' . self::effectiveAreaExpr() . ' = :area_key)'
            : 'd.tecnico_usuario_id = :tec_id';
        $scopeParams = [':tec_id' => $actor['id']];
        if ($actor['areaKey'] !== '') {
            $scopeParams[':area_key'] = $actor['areaKey'];
        }

        $allStmt = $pdo->prepare(
            self::baseSelectSql($capabilities) .
            " WHERE {$scopeClause} AND COALESCE(d.oculto, 0) = 0 ORDER BY d.fecha_derivacion DESC, d.id DESC"
        );
        $allStmt->execute($scopeParams);
        $allItems = array_map([self::class, 'mapDerivacionRow'], $allStmt->fetchAll(PDO::FETCH_ASSOC));
        $stats = self::computeStats($allItems);

        $estado = strtoupper(CatalogRepository::readScalarString($filters['estado'] ?? null, 'estado'));
        if ($estado !== '' && !in_array($estado, self::VALID_ESTADOS, true)) {
            throw new HttpException(400, "Estado de derivación inválido: {$estado}", 'INVALID_ESTADO');
        }
        $q = strtolower(CatalogRepository::readScalarString($filters['q'] ?? null, 'q'));

        $filtered = array_values(array_filter($allItems, static function (array $item) use ($estado, $q): bool {
            if ($estado !== '' && $item['estado'] !== $estado) {
                return false;
            }
            if ($q !== '') {
                $haystack = strtolower(implode(' ', [
                    (string) $item['idEvento'],
                    (string) $item['tipoFalla'],
                    (string) $item['olt'],
                    (string) $item['cajaNap'],
                    (string) $item['remitidoPor'],
                    (string) $item['tecnicoNombre'],
                    (string) $item['recibidoPorNombre'],
                    (string) $item['areaDerivada'],
                    (string) $item['observacionDerivacion'],
                    (string) $item['observacionArea'],
                ]));
                if (!str_contains($haystack, $q)) {
                    return false;
                }
            }
            return true;
        }));

        return [
            'data' => $filtered,
            'stats' => $stats,
        ];
    }

    /**
     * Stamps `visto_at` (first-seen timestamp) on one or more derivations visible to the technician/department.
     *
     * @param array<string, mixed> $body
     * @return array{updatedCount: int, vistoAt: ?string}
     */
    public static function markDerivacionesVistoByTecnico(
        PDO $pdo,
        int $tecnicoUserId,
        array $body,
        string $timezone = 'America/Caracas'
    ): array {
        self::ensureSchema($pdo);
        $actor = self::resolveTecnicoUser($pdo, $tecnicoUserId);

        $rawList = [];
        if (isset($body['ids']) && is_array($body['ids'])) {
            $rawList = $body['ids'];
        } elseif (array_key_exists('id', $body) && $body['id'] !== null) {
            $rawList = [$body['id']];
        }

        $cleanIds = [];
        $seen = [];
        foreach ($rawList as $rawId) {
            $id = CatalogRepository::parseRequiredPositiveId($rawId, 'El ID de la derivación es inválido', 'INVALID_ID');
            if (!isset($seen[$id])) {
                $seen[$id] = true;
                $cleanIds[] = $id;
            }
            if (count($cleanIds) >= 200) {
                break;
            }
        }

        if ($cleanIds === []) {
            return ['updatedCount' => 0, 'vistoAt' => null];
        }

        $scopeClause = $actor['areaKey'] !== ''
            ? '(d.tecnico_usuario_id = ? OR ' . self::effectiveAreaExpr() . ' = ?)'
            : 'd.tecnico_usuario_id = ?';
        $scopeParams = $actor['areaKey'] !== '' ? [$actor['id'], $actor['areaKey']] : [$actor['id']];
        $placeholders = implode(', ', array_fill(0, count($cleanIds), '?'));

        $eligibleStmt = $pdo->prepare(
            'SELECT d.id FROM derivaciones d LEFT JOIN usuarios u ON u.id = d.tecnico_usuario_id ' .
            "WHERE {$scopeClause} AND COALESCE(d.oculto, 0) = 0 AND d.visto_at IS NULL AND d.id IN ({$placeholders})"
        );
        $eligibleStmt->execute(array_merge($scopeParams, $cleanIds));
        $eligibleIds = [];
        foreach ($eligibleStmt->fetchAll(PDO::FETCH_ASSOC) as $r) {
            $rid = (int) ($r['id'] ?? 0);
            if ($rid > 0) {
                $eligibleIds[] = $rid;
            }
        }

        if ($eligibleIds === []) {
            return ['updatedCount' => 0, 'vistoAt' => null];
        }

        $nowSql = AuthRepository::nowTimezoneSql($timezone);
        $updPlaceholders = implode(', ', array_fill(0, count($eligibleIds), '?'));
        $stmt = $pdo->prepare(
            "UPDATE derivaciones SET visto_at = ? WHERE visto_at IS NULL AND id IN ({$updPlaceholders})"
        );
        $stmt->execute(array_merge([$nowSql], $eligibleIds));

        return [
            'updatedCount' => $stmt->rowCount(),
            'vistoAt' => $nowSql,
        ];
    }

    /**
     * @param array<string, mixed> $body
     * @return array{derivacion: array<string, mixed>, notificationEvent: ?array<string, mixed>}
     */
    public static function updateDerivacionByTecnicoWithEvent(
        PDO $pdo,
        int $derivacionId,
        int $tecnicoUserId,
        array $body,
        array $capabilities,
        string $timezone = 'America/Caracas'
    ): array {
        self::ensureSchema($pdo);
        $actor = self::resolveTecnicoUser($pdo, $tecnicoUserId);

        $existStmt = $pdo->prepare(
            'SELECT d.id, d.tecnico_usuario_id, d.area_derivada, d.estado, d.observacion_area, ' .
            'd.recibido_at, d.recibido_por_usuario_id, d.recibido_por_nombre, ' .
            'd.comentario_at, d.comentario_por_usuario_id, d.comentario_por_nombre, ' .
            'd.oculto, u.area AS tecnico_area ' .
            'FROM derivaciones d LEFT JOIN usuarios u ON u.id = d.tecnico_usuario_id ' .
            'WHERE d.id = :id LIMIT 1'
        );
        $existStmt->execute([':id' => $derivacionId]);
        $existing = $existStmt->fetch(PDO::FETCH_ASSOC);
        if (!$existing || ((int) ($existing['oculto'] ?? 0)) === 1) {
            throw new HttpException(404, 'Derivación no encontrada', 'NOT_FOUND');
        }

        $rawDerivArea = trim((string) ($existing['area_derivada'] ?? '')) !== ''
            ? $existing['area_derivada']
            : ($existing['tecnico_area'] ?? '');
        $derivAreaKey = self::normalizeAreaKey($rawDerivArea);
        $isOwner = ((int) ($existing['tecnico_usuario_id'] ?? 0)) === $actor['id'];
        $isSameDepartment = $actor['areaKey'] !== '' && $derivAreaKey !== '' && $actor['areaKey'] === $derivAreaKey;
        if (!$isOwner && !$isSameDepartment) {
            throw new HttpException(403, 'No tienes permisos para actualizar esta derivación', 'FORBIDDEN_ROLE');
        }

        $rawRecibido = $body['recibido'] ?? null;
        $isRecibidoFlag = $rawRecibido === true || $rawRecibido === 1 || $rawRecibido === '1';
        $rawFinalizado = $body['finalizado'] ?? null;
        $isFinalizadoFlag = $rawFinalizado === true || $rawFinalizado === 1 || $rawFinalizado === '1';
        $rawInputEstado = strtoupper(CatalogRepository::readScalarString($body['estado'] ?? null, 'estado'));
        $normalizedEstado = match ($rawInputEstado) {
            'RECIBIDO' => 'EN_PROCESO',
            'FINALIZADO' => 'RESUELTO',
            default => $rawInputEstado,
        };
        $hasObs = array_key_exists('observacionArea', $body) || array_key_exists('observacion_area', $body);

        if ($normalizedEstado !== '' && !in_array($normalizedEstado, self::VALID_ESTADOS, true)) {
            throw new HttpException(400, "Estado de derivación inválido: {$rawInputEstado}", 'INVALID_ESTADO');
        }
        if ($normalizedEstado === '' && !$isRecibidoFlag && !$isFinalizadoFlag && !$hasObs) {
            throw new HttpException(400, 'El estado es obligatorio', 'INVALID_ESTADO');
        }

        $prevEstado = strtoupper(trim((string) ($existing['estado'] ?? 'PENDIENTE')));
        if ($prevEstado === '') {
            $prevEstado = 'PENDIENTE';
        }
        $prevObsArea = trim((string) ($existing['observacion_area'] ?? ''));

        $estado = $normalizedEstado !== ''
            ? $normalizedEstado
            : ($isFinalizadoFlag
                ? 'RESUELTO'
                : ($isRecibidoFlag ? 'EN_PROCESO' : $prevEstado));
        $shouldStampRecibido = ($isRecibidoFlag || $estado === 'EN_PROCESO' || $estado === 'RESUELTO');

        $observacionArea = $hasObs
            ? CatalogRepository::readScalarString($body['observacionArea'] ?? $body['observacion_area'] ?? null, 'observacionArea')
            : $prevObsArea;
        $commentChanged = $hasObs && ($observacionArea !== $prevObsArea);
        $nextCommentAddedOrEdited = $hasObs && $observacionArea !== '' && $commentChanged;

        $nowSql = AuthRepository::nowTimezoneSql($timezone);

        $nextComentarioAt = $existing['comentario_at'] ?? null;
        $nextComentarioPorId = isset($existing['comentario_por_usuario_id']) && $existing['comentario_por_usuario_id'] !== null && $existing['comentario_por_usuario_id'] !== ''
            ? (int) $existing['comentario_por_usuario_id']
            : null;
        $nextComentarioPorNombre = $existing['comentario_por_nombre'] ?? null;

        if ($hasObs) {
            if ($observacionArea === '') {
                $nextComentarioAt = null;
                $nextComentarioPorId = null;
                $nextComentarioPorNombre = null;
            } elseif ($commentChanged) {
                $nextComentarioAt = $nowSql;
                $nextComentarioPorId = $actor['id'];
                $nextComentarioPorNombre = $actor['nombre'];
            }
        }

        if ($shouldStampRecibido) {
            $updStmt = $pdo->prepare(
                'UPDATE derivaciones SET estado = :estado, observacion_area = :obs, registro_area_derivada = :reg_at, ' .
                'visto_at = COALESCE(visto_at, :visto_at), ' .
                'recibido_at = COALESCE(recibido_at, :recibido_at), ' .
                'recibido_por_usuario_id = COALESCE(recibido_por_usuario_id, :recibido_por_id), ' .
                'recibido_por_nombre = COALESCE(recibido_por_nombre, :recibido_por_nombre), ' .
                'comentario_at = :comentario_at, comentario_por_usuario_id = :comentario_por_id, comentario_por_nombre = :comentario_por_nombre ' .
                'WHERE id = :id'
            );
            $updStmt->execute([
                ':estado' => $estado,
                ':obs' => $observacionArea !== '' ? $observacionArea : null,
                ':reg_at' => $nowSql,
                ':visto_at' => $nowSql,
                ':recibido_at' => $nowSql,
                ':recibido_por_id' => $actor['id'],
                ':recibido_por_nombre' => $actor['nombre'],
                ':comentario_at' => $nextComentarioAt,
                ':comentario_por_id' => $nextComentarioPorId,
                ':comentario_por_nombre' => $nextComentarioPorNombre,
                ':id' => $derivacionId,
            ]);
        } else {
            $updStmt = $pdo->prepare(
                'UPDATE derivaciones SET estado = :estado, observacion_area = :obs, registro_area_derivada = :reg_at, ' .
                'visto_at = COALESCE(visto_at, :visto_at), ' .
                'comentario_at = :comentario_at, comentario_por_usuario_id = :comentario_por_id, comentario_por_nombre = :comentario_por_nombre ' .
                'WHERE id = :id'
            );
            $updStmt->execute([
                ':estado' => $estado,
                ':obs' => $observacionArea !== '' ? $observacionArea : null,
                ':reg_at' => $nowSql,
                ':visto_at' => $nowSql,
                ':comentario_at' => $nextComentarioAt,
                ':comentario_por_id' => $nextComentarioPorId,
                ':comentario_por_nombre' => $nextComentarioPorNombre,
                ':id' => $derivacionId,
            ]);
        }

        $updated = self::fetchDerivacionById($pdo, $derivacionId, $capabilities);
        if ($updated === null) {
            throw new HttpException(404, 'Derivación no encontrada', 'NOT_FOUND');
        }

        $markedFinalizado = ($prevEstado !== 'RESUELTO' && $estado === 'RESUELTO');
        $markedRecibido = (!$markedFinalizado && $shouldStampRecibido && (empty($existing['recibido_at']) || $prevEstado === 'PENDIENTE'));

        $notificationEvent = null;
        if ($markedFinalizado) {
            $notificationEvent = [
                'tipo' => 'operaciones_finalizada',
                'actorUsuarioId' => $actor['id'],
                'actorNombre' => $actor['nombre'],
                'comentario' => $observacionArea,
            ];
        } elseif ($markedRecibido) {
            $notificationEvent = [
                'tipo' => 'operaciones_recibida',
                'actorUsuarioId' => $actor['id'],
                'actorNombre' => $actor['nombre'],
                'comentario' => $observacionArea,
            ];
        } elseif ($nextCommentAddedOrEdited) {
            $notificationEvent = [
                'tipo' => 'operaciones_comentario',
                'actorUsuarioId' => $actor['id'],
                'actorNombre' => $actor['nombre'],
                'comentario' => $observacionArea,
            ];
        }

        return [
            'derivacion' => $updated,
            'notificationEvent' => $notificationEvent,
        ];
    }

    /**
     * @param array<string, mixed> $body
     * @return array<string, mixed>
     */
    public static function updateDerivacionByTecnico(
        PDO $pdo,
        int $derivacionId,
        int $tecnicoUserId,
        array $body,
        array $capabilities,
        string $timezone = 'America/Caracas'
    ): array {
        $result = self::updateDerivacionByTecnicoWithEvent(
            $pdo,
            $derivacionId,
            $tecnicoUserId,
            $body,
            $capabilities,
            $timezone
        );
        return $result['derivacion'];
    }

    private static function coerceOcultoFlag(mixed $raw): int
    {
        if ($raw === true || $raw === 1 || $raw === '1') {
            return 1;
        }
        if ($raw === false || $raw === 0 || $raw === '0') {
            return 0;
        }
        if (is_string($raw)) {
            $clean = strtolower(trim($raw));
            if ($clean === 'true' || $clean === '1') {
                return 1;
            }
            if ($clean === 'false' || $clean === '0') {
                return 0;
            }
        }
        throw new HttpException(400, 'El campo oculto debe ser booleano', 'INVALID_FIELD_TYPE', ['field' => 'oculto']);
    }

    private static function validateBoundedText(mixed $rawValue, string $fieldName, int $maxLength): string
    {
        $trimmed = CatalogRepository::readScalarString($rawValue, $fieldName);
        if ($trimmed !== '') {
            $len = function_exists('mb_strlen') ? mb_strlen($trimmed, 'UTF-8') : strlen($trimmed);
            if ($len > $maxLength) {
                throw new HttpException(
                    400,
                    "El campo {$fieldName} excede el máximo de {$maxLength} caracteres",
                    'VALUE_TOO_LONG',
                    ['field' => $fieldName, 'maxLength' => $maxLength]
                );
            }
        }
        return $trimmed;
    }

    /**
     * Allows superadmin to edit any derivation field, toggle hidden status, or change estado.
     *
     * @param array<string, mixed> $body
     * @param array<string, mixed> $capabilities
     * @return array<string, mixed>
     */
    public static function updateDerivacionBySuperadmin(
        PDO $pdo,
        int $derivacionId,
        array $body,
        array $capabilities,
        string $timezone = 'America/Caracas'
    ): array {
        self::ensureSchema($pdo);
        $id = CatalogRepository::parseRequiredPositiveId($derivacionId, 'El ID de la derivación es inválido', 'INVALID_ID');

        $existStmt = $pdo->prepare('SELECT * FROM derivaciones WHERE id = :id LIMIT 1');
        $existStmt->execute([':id' => $id]);
        $existing = $existStmt->fetch(PDO::FETCH_ASSOC);
        if (!$existing) {
            throw new HttpException(404, 'Derivación no encontrada', 'NOT_FOUND');
        }

        $hasTecnico = array_key_exists('tecnicoUsuarioId', $body) || array_key_exists('tecnico_usuario_id', $body);
        $hasArea = array_key_exists('areaDerivada', $body) || array_key_exists('area_derivada', $body);
        $hasRemitidoPor = array_key_exists('remitidoPor', $body) || array_key_exists('remitido_por', $body);
        $hasEstado = array_key_exists('estado', $body);
        $hasObsDeriv = array_key_exists('observacionDerivacion', $body) || array_key_exists('observacion_derivacion', $body);
        $hasObsArea = array_key_exists('observacionArea', $body) || array_key_exists('observacion_area', $body);
        $hasOculto = array_key_exists('oculto', $body);

        if (!$hasTecnico && !$hasArea && !$hasRemitidoPor && !$hasEstado && !$hasObsDeriv && !$hasObsArea && !$hasOculto) {
            throw new HttpException(400, 'No se enviaron campos válidos para actualizar', 'MISSING_REQUIRED_FIELDS');
        }

        $nextTecnicoId = isset($existing['tecnico_usuario_id']) && $existing['tecnico_usuario_id'] !== null && $existing['tecnico_usuario_id'] !== ''
            ? (int) $existing['tecnico_usuario_id']
            : null;
        $nextAreaDerivada = $existing['area_derivada'] ?? null;

        if ($hasTecnico) {
            $rawTec = $body['tecnicoUsuarioId'] ?? $body['tecnico_usuario_id'] ?? null;
            $parsedTecId = CatalogRepository::parseRequiredPositiveId($rawTec, 'El técnico asignado es inválido', 'INVALID_TECNICO_ID');
            $tecStmt = $pdo->prepare('SELECT id, rol, area FROM usuarios WHERE id = :id LIMIT 1');
            $tecStmt->execute([':id' => $parsedTecId]);
            $tecRow = $tecStmt->fetch(PDO::FETCH_ASSOC);
            if (!$tecRow || strtolower(trim((string) ($tecRow['rol'] ?? ''))) !== 'tecnico') {
                throw new HttpException(400, 'El usuario seleccionado no es un técnico válido', 'INVALID_TECNICO', ['field' => 'tecnicoUsuarioId']);
            }
            $nextTecnicoId = (int) $tecRow['id'];
            if (!$hasArea && isset($tecRow['area']) && trim((string) $tecRow['area']) !== '') {
                $nextAreaDerivada = trim((string) $tecRow['area']);
            }
        }

        if ($hasArea) {
            $areaText = self::validateBoundedText($body['areaDerivada'] ?? $body['area_derivada'] ?? null, 'areaDerivada', self::MAX_AREA_LENGTH);
            $nextAreaDerivada = $areaText !== '' ? $areaText : null;
        }

        $nextRemitidoPor = $existing['remitido_por'] ?? null;
        if ($hasRemitidoPor) {
            $remText = self::validateBoundedText($body['remitidoPor'] ?? $body['remitido_por'] ?? null, 'remitidoPor', self::MAX_REMITIDO_POR_LENGTH);
            $nextRemitidoPor = $remText !== '' ? $remText : null;
        }

        $nextEstado = strtoupper(trim((string) ($existing['estado'] ?? 'PENDIENTE')));
        if ($nextEstado === '') {
            $nextEstado = 'PENDIENTE';
        }
        $nextRecibidoAt = $existing['recibido_at'] ?? null;
        $nextRegistroArea = $existing['registro_area_derivada'] ?? null;
        $nextRecibidoPorId = isset($existing['recibido_por_usuario_id']) && $existing['recibido_por_usuario_id'] !== null && $existing['recibido_por_usuario_id'] !== ''
            ? (int) $existing['recibido_por_usuario_id']
            : null;
        $nextRecibidoPorNombre = $existing['recibido_por_nombre'] ?? null;
        $nowSql = AuthRepository::nowTimezoneSql($timezone);

        if ($hasEstado) {
            $rawEstado = strtoupper(CatalogRepository::readScalarString($body['estado'] ?? null, 'estado'));
            $normalized = match ($rawEstado) {
                'RECIBIDO' => 'EN_PROCESO',
                'FINALIZADO' => 'RESUELTO',
                default => $rawEstado,
            };
            if (!in_array($normalized, self::VALID_ESTADOS, true)) {
                throw new HttpException(400, "Estado de derivación inválido: {$rawEstado}", 'INVALID_ESTADO', ['field' => 'estado']);
            }
            $nextEstado = $normalized;
            if ($nextEstado === 'PENDIENTE') {
                $nextRecibidoAt = null;
                $nextRegistroArea = null;
                $nextRecibidoPorId = null;
                $nextRecibidoPorNombre = null;
            } elseif ($nextEstado === 'EN_PROCESO') {
                $nextRecibidoAt = !empty($existing['recibido_at']) ? $existing['recibido_at'] : $nowSql;
                $nextRegistroArea = null;
            } elseif ($nextEstado === 'RESUELTO') {
                $nextRecibidoAt = !empty($existing['recibido_at']) ? $existing['recibido_at'] : $nowSql;
                $nextRegistroArea = !empty($existing['registro_area_derivada']) ? $existing['registro_area_derivada'] : $nowSql;
            }
        }

        $nextObsDeriv = $existing['observacion_derivacion'] ?? null;
        if ($hasObsDeriv) {
            $txt = self::validateBoundedText($body['observacionDerivacion'] ?? $body['observacion_derivacion'] ?? null, 'observacionDerivacion', self::MAX_OBSERVACION_LENGTH);
            $nextObsDeriv = $txt !== '' ? $txt : null;
        }

        $nextObsArea = $existing['observacion_area'] ?? null;
        $nextComentarioAt = $existing['comentario_at'] ?? null;
        $nextComentarioPorId = isset($existing['comentario_por_usuario_id']) && $existing['comentario_por_usuario_id'] !== null && $existing['comentario_por_usuario_id'] !== ''
            ? (int) $existing['comentario_por_usuario_id']
            : null;
        $nextComentarioPorNombre = $existing['comentario_por_nombre'] ?? null;

        if ($hasObsArea) {
            $txt = self::validateBoundedText($body['observacionArea'] ?? $body['observacion_area'] ?? null, 'observacionArea', self::MAX_OBSERVACION_LENGTH);
            $nextObsArea = $txt !== '' ? $txt : null;
            if ($nextObsArea === null) {
                $nextComentarioAt = null;
                $nextComentarioPorId = null;
                $nextComentarioPorNombre = null;
            } elseif ($txt !== trim((string) ($existing['observacion_area'] ?? ''))) {
                $nextComentarioAt = $nowSql;
            }
        }

        $nextOculto = $hasOculto ? self::coerceOcultoFlag($body['oculto']) : (int) ($existing['oculto'] ?? 0);

        $updStmt = $pdo->prepare(
            'UPDATE derivaciones SET tecnico_usuario_id = :tec_id, area_derivada = :area, remitido_por = :remitido_por, ' .
            'estado = :estado, observacion_derivacion = :obs_deriv, observacion_area = :obs_area, ' .
            'recibido_at = :recibido_at, recibido_por_usuario_id = :recibido_por_id, recibido_por_nombre = :recibido_por_nombre, ' .
            'comentario_at = :comentario_at, comentario_por_usuario_id = :comentario_por_id, comentario_por_nombre = :comentario_por_nombre, ' .
            'registro_area_derivada = :reg_area, oculto = :oculto WHERE id = :id'
        );
        $updStmt->execute([
            ':tec_id' => $nextTecnicoId,
            ':area' => $nextAreaDerivada,
            ':remitido_por' => $nextRemitidoPor,
            ':estado' => $nextEstado,
            ':obs_deriv' => $nextObsDeriv,
            ':obs_area' => $nextObsArea,
            ':recibido_at' => $nextRecibidoAt,
            ':recibido_por_id' => $nextRecibidoPorId,
            ':recibido_por_nombre' => $nextRecibidoPorNombre,
            ':comentario_at' => $nextComentarioAt,
            ':comentario_por_id' => $nextComentarioPorId,
            ':comentario_por_nombre' => $nextComentarioPorNombre,
            ':reg_area' => $nextRegistroArea,
            ':oculto' => $nextOculto,
            ':id' => $id,
        ]);

        $updated = self::fetchDerivacionById($pdo, $id, $capabilities);
        if ($updated === null) {
            throw new HttpException(404, 'Derivación no encontrada', 'NOT_FOUND');
        }
        return $updated;
    }

    /**
     * Permanently deletes a derivation record by ID (superadmin only), preserving historical `registros`.
     *
     * @return array{id: int, deleted: bool}
     */
    public static function deleteDerivacionBySuperadmin(PDO $pdo, int $derivacionId): array
    {
        self::ensureSchema($pdo);
        $id = CatalogRepository::parseRequiredPositiveId($derivacionId, 'El ID de la derivación es inválido', 'INVALID_ID');

        $existStmt = $pdo->prepare('SELECT id FROM derivaciones WHERE id = :id LIMIT 1');
        $existStmt->execute([':id' => $id]);
        if (!$existStmt->fetch(PDO::FETCH_ASSOC)) {
            throw new HttpException(404, 'Derivación no encontrada', 'NOT_FOUND');
        }

        $delStmt = $pdo->prepare('DELETE FROM derivaciones WHERE id = :id');
        $delStmt->execute([':id' => $id]);

        return [
            'id' => $id,
            'deleted' => true,
        ];
    }
}
