<?php
declare(strict_types=1);

/**
 * Repository for querying, creating, and consolidating NOC network failure records.
 */
final class RegistroRepository
{
    /** @var array<int, string> */
    private const VALID_ESTADOS = ['INICIO', 'ACTUALIZACION', 'FINALIZACION'];

    /**
     * Lists records with LEFT JOIN catalogs, optional incremental since_id/estado/q/limit filters,
     * and global totalCount / maxId metadata.
     *
     * @param array<string, mixed> $filters
     * @param array<string, mixed> $capabilities
     * @return array{data: array<int, array<string, mixed>>, maxId: int, totalCount: int}
     */
    public static function list(
        PDO $pdo,
        array $filters,
        array $capabilities,
        string $timezone = 'America/Caracas'
    ): array {
        $metaStmt = $pdo->prepare('SELECT COUNT(*) AS total_count, COALESCE(MAX(id), 0) AS max_id FROM registros');
        $metaStmt->execute();
        $meta = $metaStmt->fetch(PDO::FETCH_ASSOC) ?: ['total_count' => 0, 'max_id' => 0];

        $whereClauses = [];
        $params = [];

        $rawSinceId = $filters['since_id'] ?? $filters['sinceId'] ?? null;
        $sinceStr = CatalogRepository::readScalarString($rawSinceId, 'since_id');
        if ($sinceStr !== '') {
            if (preg_match('/^\d+$/', $sinceStr) !== 1) {
                throw new HttpException(400, 'El parámetro since_id es inválido', 'INVALID_FILTER');
            }
            $sinceId = (int) $sinceStr;
            if ($sinceId > 0) {
                $whereClauses[] = 'r.id > :since_id';
                $params[':since_id'] = $sinceId;
            }
        }

        $estado = strtoupper(CatalogRepository::readScalarString($filters['estado'] ?? null, 'estado'));
        if ($estado !== '') {
            $whereClauses[] = 'r.estado = :estado';
            $params[':estado'] = $estado;
        }

        $q = CatalogRepository::readScalarString($filters['q'] ?? null, 'q');
        if ($q !== '') {
            $escaped = str_replace(['!', '%', '_'], ['!!', '!%', '!_'], $q);
            $likeValue = '%' . $escaped . '%';

            $searchCols = [
                "COALESCE(r.id_evento, '') LIKE :q1 ESCAPE '!'",
                "COALESCE(r.estado, '') LIKE :q2 ESCAPE '!'",
                "COALESCE(a.nombre, '') LIKE :q3 ESCAPE '!'",
                "COALESCE(tf.descripcion, '') LIKE :q4 ESCAPE '!'",
                "COALESCE(e.descripcion, '') LIKE :q5 ESCAPE '!'",
                "COALESCE(r.ticket, '') LIKE :q6 ESCAPE '!'",
                "COALESCE(r.caja_nap, '') LIKE :q7 ESCAPE '!'",
                "COALESCE(r.observacion, '') LIKE :q8 ESCAPE '!'",
                "COALESCE(r.fecha_inicio, '') LIKE :q9 ESCAPE '!'",
            ];
            for ($i = 1; $i <= 9; $i++) {
                $params[':q' . $i] = $likeValue;
            }
            if (!empty($capabilities['hasAcciones'])) {
                $searchCols[] = "COALESCE(r.acciones, '') LIKE :q10 ESCAPE '!'";
                $params[':q10'] = $likeValue;
            }
            if (!empty($capabilities['hasObservacionActualizacion'])) {
                $searchCols[] = "COALESCE(r.observacion_actualizacion, '') LIKE :q11 ESCAPE '!'";
                $params[':q11'] = $likeValue;
            }

            $whereClauses[] = '(' . implode(' OR ', $searchCols) . ')';
        }

        $sql = self::baseSelectSql();
        if ($whereClauses !== []) {
            $sql .= ' WHERE ' . implode(' AND ', $whereClauses);
        }
        $sql .= ' ORDER BY r.id ASC';

        $limitStr = CatalogRepository::readScalarString($filters['limit'] ?? null, 'limit');
        if ($limitStr !== '') {
            if (preg_match('/^\d+$/', $limitStr) !== 1 || (int) $limitStr <= 0) {
                throw new HttpException(400, 'El parámetro limit es inválido', 'INVALID_FILTER');
            }
            $sql .= ' LIMIT :limit';
            $params[':limit'] = min(5000, (int) $limitStr);
        }

        $stmt = $pdo->prepare($sql);
        self::bindTypedParams($stmt, $params);
        $stmt->execute();

        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
        $mapped = array_map(
            static fn (array $row): array => RecordMapper::mapRowToFrontend($row, $timezone),
            $rows
        );

        return [
            'data' => $mapped,
            'maxId' => (int) ($meta['max_id'] ?? 0),
            'totalCount' => (int) ($meta['total_count'] ?? 0),
        ];
    }

    /**
     * Returns all records belonging to the given correlativo ordered chronologically by id ASC.
     *
     * @param array<string, mixed> $capabilities
     * @return array<int, array<string, mixed>>
     */
    public static function findByCorrelativo(
        PDO $pdo,
        string $corr,
        array $capabilities,
        string $timezone = 'America/Caracas'
    ): array {
        $corrNum = RecordMapper::extractCorrelativo($corr);
        if ($corrNum <= 0) {
            return [];
        }

        $rows = self::fetchJoinedRowsByCorrelativo($pdo, $corrNum);
        return array_map(
            static fn (array $row): array => RecordMapper::mapRowToFrontend($row, $timezone),
            $rows
        );
    }

    /**
     * Atomically reserves and returns the next 7-digit correlativo and EV-I ID.
     *
     * @param array<string, mixed> $capabilities
     * @return array{corr: string, id: string}
     */
    public static function allocateNextCorrelativo(PDO $pdo, array $capabilities): array
    {
        $needsWrite = !empty($capabilities['hasCorrelativoSeq']);
        $next = self::withCorrelativoLock(
            $pdo,
            $needsWrite,
            static fn (): int => self::computeAndAdvanceCorrelativo($pdo, $capabilities)
        );

        return [
            'corr' => RecordMapper::padCorrelativo($next),
            'id' => RecordMapper::formatEventId('INICIO', $next),
        ];
    }

    /**
     * Validates, resolves catalogs, assigns/re-assigns correlativo atomically, and persists a new record.
     *
     * @param array<string, mixed> $input
     * @param array<string, mixed> $capabilities
     * @return array{
     *   data: array<string, mixed>,
     *   id: string,
     *   corr: string,
     *   reassigned: bool,
     *   deduplicated: bool
     * }
     */
    public static function create(
        PDO $pdo,
        array $input,
        array $capabilities,
        string $timezone = 'America/Caracas'
    ): array {
        $validated = self::validateAndNormalizeCreateInput($input, $capabilities, $timezone);

        return self::withCorrelativoLock(
            $pdo,
            true,
            static function () use ($pdo, $validated, $capabilities, $timezone): array {
                if (!empty($capabilities['hasClientUid']) && $validated['clientUid'] !== null) {
                    $existingByUid = self::findByClientUid($pdo, $validated['clientUid']);
                    if ($existingByUid !== null) {
                        $existingCorr = RecordMapper::extractCorrelativo((string) ($existingByUid['id_evento'] ?? ''));
                        return [
                            'data' => RecordMapper::mapRowToFrontend($existingByUid, $timezone),
                            'id' => (string) ($existingByUid['id_evento'] ?? ''),
                            'corr' => RecordMapper::padCorrelativo($existingCorr),
                            'reassigned' => false,
                            'deduplicated' => true,
                        ];
                    }
                }

                $analistaId = CatalogRepository::resolveAnalistaId(
                    $pdo,
                    $validated['analistaId'],
                    $validated['analistaNombre']
                );
                $tipoFallaId = CatalogRepository::resolveTipoFallaId(
                    $pdo,
                    $validated['tipoFallaId'],
                    $validated['tipoFallaDesc']
                );

                $requestedCorr = $validated['requestedCorr'];
                $reassigned = false;
                $existingRows = [];

                if ($requestedCorr === null) {
                    $corrNum = self::computeAndAdvanceCorrelativo($pdo, $capabilities);
                } else {
                    $existingRows = self::fetchJoinedRowsByCorrelativo($pdo, $requestedCorr);
                    if ($validated['estado'] === 'INICIO' && $existingRows !== []) {
                        $corrNum = self::computeAndAdvanceCorrelativo($pdo, $capabilities);
                        $reassigned = true;
                        $existingRows = [];
                    } else {
                        if ($validated['estado'] === 'FINALIZACION') {
                            foreach ($existingRows as $existingRow) {
                                if (strtoupper(trim((string) ($existingRow['estado'] ?? ''))) === 'FINALIZACION') {
                                    throw new HttpException(
                                        409,
                                        'Este evento ya se encuentra finalizado',
                                        'EVENT_ALREADY_FINALIZED',
                                        ['corr' => RecordMapper::padCorrelativo($requestedCorr)]
                                    );
                                }
                            }
                        }
                        $corrNum = $requestedCorr;
                        if (!empty($capabilities['hasCorrelativoSeq']) && $existingRows === []) {
                            self::syncCorrelativoSeq($pdo, $corrNum);
                        }
                    }
                }

                $equipoId = CatalogRepository::resolveOrCreateEquipoId(
                    $pdo,
                    $validated['equipoId'],
                    $validated['equipoDesc'],
                    $validated['equipoMaxLength']
                );

                $isFollowUp = $validated['estado'] !== 'INICIO';
                $inicioRow = $existingRows !== [] ? self::findInicioRow($existingRows) : null;
                $latestRow = $existingRows !== [] ? $existingRows[count($existingRows) - 1] : null;

                if ($isFollowUp && $latestRow !== null && $inicioRow !== null) {
                    $tarjeta = $validated['tarjeta'] ?? self::pickExistingText($latestRow, $inicioRow, 'tarjeta');
                    $pon = $validated['pon'] ?? self::pickExistingText($latestRow, $inicioRow, 'pon');
                    $cajaNap = $validated['cajaNap'] ?? self::pickExistingText($latestRow, $inicioRow, 'caja_nap');
                    $coordenadas = $validated['coordenadas'] ?? self::pickExistingText($latestRow, $inicioRow, 'coordenadas');
                    $ticket = $validated['ticket'] ?? self::pickExistingText($latestRow, $inicioRow, 'ticket');
                    $usuarios = $validated['usuarios'] ?? self::pickExistingInt($latestRow, $inicioRow, 'usuarios');
                } else {
                    $tarjeta = $validated['tarjeta'];
                    $pon = $validated['pon'];
                    $cajaNap = $validated['cajaNap'];
                    $coordenadas = $validated['coordenadas'];
                    $ticket = $validated['ticket'];
                    $usuarios = $validated['usuarios'];
                }

                $idEvento = RecordMapper::formatEventId($validated['estado'], $corrNum);
                $paddedCorr = RecordMapper::padCorrelativo($corrNum);

                $observacionValue = $validated['observacion'];
                $fechaActualizacionValue = null;
                $observacionActualizacionValue = null;

                if ($isFollowUp) {
                    $fechaActualizacionValue = self::resolveFechaActualizacion(
                        $validated['fechaActualizacion'],
                        $validated['fechaAccion'],
                        $validated['horaAccion'],
                        (string) ($inicioRow['fecha_inicio'] ?? $validated['fechaInicio']),
                        (string) ($inicioRow['hora_inicio'] ?? $validated['horaInicio']),
                        $validated['createdAt']
                    );

                    if (!empty($capabilities['hasObservacionActualizacion'])) {
                        $inicioObs = $inicioRow !== null ? trim((string) ($inicioRow['observacion'] ?? '')) : '';
                        $observacionValue = $inicioObs !== '' ? $inicioObs : ($observacionValue !== '' ? $observacionValue : $validated['observacionActualizacion']);

                        $newUpdateText = $validated['observacionActualizacion'] !== ''
                            ? $validated['observacionActualizacion']
                            : $validated['observacion'];
                        if (empty($capabilities['hasAcciones']) && $validated['acciones'] !== null && $newUpdateText !== '') {
                            $newUpdateText .= "\nAcciones implementadas: " . $validated['acciones'];
                        }

                        if ($newUpdateText !== '') {
                            $priorUpdates = $existingRows !== []
                                ? self::extractPriorUpdateHistory($existingRows, $inicioObs)
                                : '';
                            $observacionActualizacionValue = $priorUpdates !== ''
                                ? $priorUpdates . "\n\n" . $newUpdateText
                                : $newUpdateText;
                        }
                    } else {
                        if ($validated['observacionActualizacion'] !== '') {
                            $observacionValue = $validated['observacionActualizacion'];
                        }
                        if (empty($capabilities['hasAcciones']) && $validated['acciones'] !== null) {
                            $observacionValue = $observacionValue !== ''
                                ? $observacionValue . "\n\nAcciones implementadas: " . $validated['acciones']
                                : 'Acciones implementadas: ' . $validated['acciones'];
                        }
                    }
                } elseif (empty($capabilities['hasAcciones']) && $validated['acciones'] !== null) {
                    $observacionValue = $observacionValue !== ''
                        ? $observacionValue . "\n\nAcciones implementadas: " . $validated['acciones']
                        : 'Acciones implementadas: ' . $validated['acciones'];
                }

                $columns = [
                    'id_evento' => $idEvento,
                    'estado' => $validated['estado'],
                    'analista_id' => $analistaId,
                    'fecha_inicio' => $validated['fechaInicio'],
                    'hora_inicio' => $validated['horaInicio'],
                    'hora_accion' => $validated['horaAccion'],
                    'tipo_falla_id' => $tipoFallaId,
                    'equipo_id' => $equipoId,
                    'origen' => null,
                    'tarjeta' => $tarjeta,
                    'pon' => $pon,
                    'caja_nap' => $cajaNap,
                    'coordenadas' => $coordenadas,
                    'usuarios' => $usuarios,
                    'ticket' => $ticket,
                    'tiempo_afectacion' => $validated['tiempoAfectacion'],
                    'observacion' => $observacionValue,
                ];

                if (!empty($capabilities['hasFechaAccion'])) {
                    $columns['fecha_accion'] = $validated['fechaAccion'];
                }
                if (!empty($capabilities['hasAcciones'])) {
                    $columns['acciones'] = $validated['acciones'];
                }
                if (!empty($capabilities['hasCreatedAt'])) {
                    $columns['created_at'] = $validated['createdAt'];
                }
                if (!empty($capabilities['hasClientUid'])) {
                    $columns['client_uid'] = $validated['clientUid'];
                }
                if (!empty($capabilities['hasFechaActualizacion'])) {
                    $columns['fecha_actualizacion'] = $fechaActualizacionValue;
                }
                if (!empty($capabilities['hasObservacionActualizacion'])) {
                    $columns['observacion_actualizacion'] = $observacionActualizacionValue;
                }

                $colNames = array_keys($columns);
                $placeholders = array_map(static fn (string $col): string => ':' . $col, $colNames);
                $insertSql = sprintf(
                    'INSERT INTO registros (%s) VALUES (%s)',
                    implode(', ', $colNames),
                    implode(', ', $placeholders)
                );

                $bindMap = [];
                foreach ($columns as $col => $val) {
                    $bindMap[':' . $col] = $val;
                }

                $insertStmt = $pdo->prepare($insertSql);
                self::bindTypedParams($insertStmt, $bindMap);
                $insertStmt->execute();

                $insertedId = (int) $pdo->lastInsertId();
                $insertedRow = self::findByDbId($pdo, $insertedId);
                if ($insertedRow === null) {
                    throw new HttpException(500, 'No se pudo recuperar el registro insertado', 'INSERT_LOOKUP_FAILED');
                }

                return [
                    'data' => RecordMapper::mapRowToFrontend($insertedRow, $timezone),
                    'id' => $idEvento,
                    'corr' => $paddedCorr,
                    'reassigned' => $reassigned,
                    'deduplicated' => false,
                ];
            }
        );
    }

    /**
     * Computes consolidated event KPIs plus raw totalRows and maxId.
     *
     * @return array{
     *   total: int,
     *   active: int,
     *   inicio: int,
     *   actualizacion: int,
     *   finalizacion: int,
     *   totalRows: int,
     *   maxId: int
     * }
     */
    public static function getStats(PDO $pdo): array
    {
        $stmt = $pdo->prepare('SELECT id, id_evento, estado FROM registros ORDER BY id ASC');
        $stmt->execute();
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);

        $totalRows = count($rows);
        $maxId = 0;
        /** @var array<string, string> $latestByEvent */
        $latestByEvent = [];

        foreach ($rows as $row) {
            $dbId = (int) ($row['id'] ?? 0);
            if ($dbId > $maxId) {
                $maxId = $dbId;
            }
            $corr = RecordMapper::extractCorrelativo(isset($row['id_evento']) ? (string) $row['id_evento'] : null);
            $eventKey = $corr > 0 ? (string) $corr : 'raw_' . $dbId;
            $latestByEvent[$eventKey] = strtoupper(trim((string) ($row['estado'] ?? '')));
        }

        $inicio = 0;
        $actualizacion = 0;
        $finalizacion = 0;

        foreach ($latestByEvent as $estado) {
            if ($estado === 'INICIO') {
                $inicio++;
            } elseif ($estado === 'ACTUALIZACION') {
                $actualizacion++;
            } elseif ($estado === 'FINALIZACION') {
                $finalizacion++;
            }
        }

        return [
            'total' => count($latestByEvent),
            'active' => $inicio + $actualizacion,
            'inicio' => $inicio,
            'actualizacion' => $actualizacion,
            'finalizacion' => $finalizacion,
            'totalRows' => $totalRows,
            'maxId' => $maxId,
        ];
    }

    /**
     * Superadmin-only: edits shared fields of every row of an event (and the estado of its latest row).
     *
     * @param array<string, mixed> $input
     * @param array<string, mixed> $capabilities
     * @return array{corr: string, data: array<int, array<string, mixed>>}
     */
    public static function updateEvent(
        PDO $pdo,
        string $corr,
        array $input,
        array $capabilities,
        string $timezone = 'America/Caracas'
    ): array {
        $corrNum = RecordMapper::extractCorrelativo($corr);
        if ($corrNum <= 0) {
            throw new HttpException(400, 'ID de evento inválido', 'INVALID_EVENT_ID');
        }

        $rows = self::fetchJoinedRowsByCorrelativo($pdo, $corrNum);
        if ($rows === []) {
            throw new HttpException(404, 'Evento no encontrado', 'NOT_FOUND');
        }

        $has = static function (string ...$keys) use ($input): bool {
            foreach ($keys as $key) {
                if (array_key_exists($key, $input)) {
                    return true;
                }
            }
            return false;
        };

        /** @var array<string, mixed> $sets */
        $sets = [];

        if ($has('analistaId', 'analista')) {
            $sets['analista_id'] = CatalogRepository::resolveAnalistaId(
                $pdo,
                $input['analistaId'] ?? null,
                $input['analista'] ?? null
            );
        }

        if ($has('tipoFallaId', 'tipoFalla')) {
            $tipoFallaId = CatalogRepository::resolveTipoFallaId(
                $pdo,
                $input['tipoFallaId'] ?? null,
                $input['tipoFalla'] ?? null
            );
            if ($tipoFallaId === null) {
                throw new HttpException(400, 'Falta completar: Tipo de falla', 'MISSING_REQUIRED_FIELDS');
            }
            $sets['tipo_falla_id'] = $tipoFallaId;
        }

        if ($has('equipoId', 'olt')) {
            $equipoMax = array_key_exists('equipoDescMaxLength', $capabilities)
                ? ($capabilities['equipoDescMaxLength'] !== null ? (int) $capabilities['equipoDescMaxLength'] : null)
                : 150;
            $equipoId = CatalogRepository::resolveOrCreateEquipoId(
                $pdo,
                $input['equipoId'] ?? null,
                $input['olt'] ?? null,
                $equipoMax
            );
            if ($equipoId === null) {
                throw new HttpException(400, 'Falta completar: HUB / OLT', 'MISSING_REQUIRED_FIELDS');
            }
            $sets['equipo_id'] = $equipoId;
        }

        if ($has('tarjeta')) {
            $sets['tarjeta'] = self::normalizeOptionalText($input['tarjeta'], 50, 'Tarjeta');
        }
        if ($has('pon')) {
            $sets['pon'] = self::normalizeOptionalText($input['pon'], 50, 'PON');
        }
        if ($has('cajaNap')) {
            $sets['caja_nap'] = self::normalizeOptionalText($input['cajaNap'], null, 'Caja NAP');
        }
        if ($has('coordenadasNap')) {
            $sets['coordenadas'] = self::normalizeOptionalText($input['coordenadasNap'], null, 'Coordenadas NAP');
        }
        if ($has('ticket')) {
            $sets['ticket'] = self::normalizeOptionalText($input['ticket'], 50, 'Ticket');
        }
        if ($has('tiempoAfectacion')) {
            $sets['tiempo_afectacion'] = self::normalizeOptionalText(
                $input['tiempoAfectacion'],
                50,
                'Tiempo de afectación'
            );
        }
        if ($has('usuarios')) {
            $sets['usuarios'] = self::parseOptionalNonNegativeInt($input['usuarios']);
        }

        if ($has('observacion')) {
            $observacion = CatalogRepository::readScalarString($input['observacion'], 'observacion');
            if ($observacion === '') {
                throw new HttpException(400, 'Falta completar: Observación', 'MISSING_REQUIRED_FIELDS');
            }
            $sets['observacion'] = $observacion;
        }

        $ids = array_map(static fn (array $row): int => (int) $row['id'], $rows);
        $latestRow = $rows[count($rows) - 1];
        $estadoUpdate = null;

        if ($has('estado')) {
            $nextEstado = strtoupper(CatalogRepository::readScalarString($input['estado'], 'estado'));
            if (!in_array($nextEstado, self::VALID_ESTADOS, true)) {
                throw new HttpException(
                    400,
                    'Estado de evento inválido; usa INICIO, ACTUALIZACION o FINALIZACION',
                    'INVALID_ESTADO'
                );
            }
            $currentEstado = strtoupper(trim((string) ($latestRow['estado'] ?? '')));
            if ($nextEstado !== $currentEstado) {
                if ($nextEstado === 'FINALIZACION') {
                    foreach ($rows as $row) {
                        if (
                            (int) $row['id'] !== (int) $latestRow['id']
                            && strtoupper(trim((string) ($row['estado'] ?? ''))) === 'FINALIZACION'
                        ) {
                            throw new HttpException(
                                409,
                                'Este evento ya se encuentra finalizado',
                                'EVENT_ALREADY_FINALIZED',
                                ['corr' => RecordMapper::padCorrelativo($corrNum)]
                            );
                        }
                    }
                }
                $estadoUpdate = [
                    'id' => (int) $latestRow['id'],
                    'estado' => $nextEstado,
                    'idEvento' => RecordMapper::formatEventId($nextEstado, $corrNum),
                ];
            }
        }

        $startedTransaction = false;
        if (!$pdo->inTransaction()) {
            $pdo->beginTransaction();
            $startedTransaction = true;
        }

        try {
            if ($sets !== []) {
                $columns = array_keys($sets);
                $sql = 'UPDATE registros SET '
                    . implode(', ', array_map(static fn (string $col): string => $col . ' = ?', $columns))
                    . ' WHERE id IN (' . implode(', ', array_fill(0, count($ids), '?')) . ')';
                $stmt = $pdo->prepare($sql);
                $position = 1;
                foreach ($columns as $column) {
                    self::bindPositionalValue($stmt, $position++, $sets[$column]);
                }
                foreach ($ids as $id) {
                    $stmt->bindValue($position++, $id, PDO::PARAM_INT);
                }
                $stmt->execute();
            }

            if ($estadoUpdate !== null) {
                $estadoStmt = $pdo->prepare('UPDATE registros SET estado = :estado, id_evento = :id_evento WHERE id = :id');
                $estadoStmt->bindValue(':estado', $estadoUpdate['estado'], PDO::PARAM_STR);
                $estadoStmt->bindValue(':id_evento', $estadoUpdate['idEvento'], PDO::PARAM_STR);
                $estadoStmt->bindValue(':id', $estadoUpdate['id'], PDO::PARAM_INT);
                $estadoStmt->execute();
            }

            if ($startedTransaction && $pdo->inTransaction()) {
                $pdo->commit();
            }
        } catch (Throwable $e) {
            if ($startedTransaction && $pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }

        $updatedRows = self::fetchJoinedRowsByCorrelativo($pdo, $corrNum);
        return [
            'corr' => RecordMapper::padCorrelativo($corrNum),
            'data' => array_map(
                static fn (array $row): array => RecordMapper::mapRowToFrontend($row, $timezone),
                $updatedRows
            ),
        ];
    }

    /**
     * Superadmin-only: permanently deletes every row of an event (and its derivaciones).
     *
     * @return array{corr: string, deletedRows: int}
     */
    public static function deleteEvent(PDO $pdo, string $corr): array
    {
        $corrNum = RecordMapper::extractCorrelativo($corr);
        if ($corrNum <= 0) {
            throw new HttpException(400, 'ID de evento inválido', 'INVALID_EVENT_ID');
        }

        $rows = self::fetchJoinedRowsByCorrelativo($pdo, $corrNum);
        if ($rows === []) {
            throw new HttpException(404, 'Evento no encontrado', 'NOT_FOUND');
        }

        $ids = array_map(static fn (array $row): int => (int) $row['id'], $rows);
        $placeholders = implode(', ', array_fill(0, count($ids), '?'));

        $startedTransaction = false;
        if (!$pdo->inTransaction()) {
            $pdo->beginTransaction();
            $startedTransaction = true;
        }

        try {
            try {
                $derivStmt = $pdo->prepare('DELETE FROM derivaciones WHERE registro_id IN (' . $placeholders . ')');
                foreach ($ids as $index => $id) {
                    $derivStmt->bindValue($index + 1, $id, PDO::PARAM_INT);
                }
                $derivStmt->execute();
            } catch (PDOException $e) {
                // The derivaciones table may not exist in legacy schemas.
                if (stripos($e->getMessage(), 'derivaciones') === false) {
                    throw $e;
                }
            }

            $delStmt = $pdo->prepare('DELETE FROM registros WHERE id IN (' . $placeholders . ')');
            foreach ($ids as $index => $id) {
                $delStmt->bindValue($index + 1, $id, PDO::PARAM_INT);
            }
            $delStmt->execute();

            if ($startedTransaction && $pdo->inTransaction()) {
                $pdo->commit();
            }
        } catch (Throwable $e) {
            if ($startedTransaction && $pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }

        return [
            'corr' => RecordMapper::padCorrelativo($corrNum),
            'deletedRows' => count($ids),
        ];
    }

    private static function bindPositionalValue(PDOStatement $stmt, int $position, mixed $value): void
    {
        if ($value === null) {
            $stmt->bindValue($position, null, PDO::PARAM_NULL);
        } elseif (is_int($value)) {
            $stmt->bindValue($position, $value, PDO::PARAM_INT);
        } else {
            $stmt->bindValue($position, (string) $value, PDO::PARAM_STR);
        }
    }

    private static function baseSelectSql(): string
    {
        return 'SELECT r.*, a.nombre AS analista_nombre, tf.descripcion AS tipo_falla_desc, e.descripcion AS equipo_desc '
            . 'FROM registros r '
            . 'LEFT JOIN analistas a ON a.id = r.analista_id '
            . 'LEFT JOIN tipos_de_fallas tf ON tf.id = r.tipo_falla_id '
            . 'LEFT JOIN equipo_hub_olt e ON e.id = r.equipo_id';
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    private static function fetchJoinedRowsByCorrelativo(PDO $pdo, int $corrNum): array
    {
        $padded = RecordMapper::padCorrelativo($corrNum);
        $sql = self::baseSelectSql()
            . ' WHERE r.id_evento IN (:evI, :evA, :evF, :padded, :unpadded) OR r.id_evento LIKE :suffix'
            . ' ORDER BY r.id ASC';

        $stmt = $pdo->prepare($sql);
        $stmt->execute([
            ':evI' => 'EV-I-' . $padded,
            ':evA' => 'EV-A-' . $padded,
            ':evF' => 'EV-F-' . $padded,
            ':padded' => $padded,
            ':unpadded' => (string) $corrNum,
            ':suffix' => '%-' . $corrNum,
        ]);

        $candidates = $stmt->fetchAll(PDO::FETCH_ASSOC);
        return array_values(array_filter(
            $candidates,
            static fn (array $row): bool => RecordMapper::extractCorrelativo(
                isset($row['id_evento']) ? (string) $row['id_evento'] : null
            ) === $corrNum
        ));
    }

    /**
     * @return ?array<string, mixed>
     */
    private static function findByClientUid(PDO $pdo, string $clientUid): ?array
    {
        $stmt = $pdo->prepare(self::baseSelectSql() . ' WHERE r.client_uid = :client_uid LIMIT 1');
        $stmt->execute([':client_uid' => $clientUid]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        return $row === false ? null : $row;
    }

    /**
     * @return ?array<string, mixed>
     */
    private static function findByDbId(PDO $pdo, int $dbId): ?array
    {
        $stmt = $pdo->prepare(self::baseSelectSql() . ' WHERE r.id = :id LIMIT 1');
        self::bindTypedParams($stmt, [':id' => $dbId]);
        $stmt->execute();
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        return $row === false ? null : $row;
    }

    /**
     * @template T
     * @param callable(): T $callback
     * @return T
     */
    private static function withCorrelativoLock(PDO $pdo, bool $useTransaction, callable $callback): mixed
    {
        $driver = strtolower((string) $pdo->getAttribute(PDO::ATTR_DRIVER_NAME));
        $lockAcquired = false;
        $startedTransaction = false;

        if ($driver === 'mysql') {
            $lockStmt = $pdo->prepare("SELECT GET_LOCK('registros_noc_corr', 10) AS lock_acquired");
            $lockStmt->execute();
            $lockRow = $lockStmt->fetch(PDO::FETCH_ASSOC);
            if ($lockRow === false || (int) ($lockRow['lock_acquired'] ?? 0) !== 1) {
                throw new HttpException(
                    503,
                    'El servidor está ocupado asignando correlativos; intenta nuevamente',
                    'CORRELATIVO_LOCK_TIMEOUT'
                );
            }
            $lockAcquired = true;
        }

        try {
            if ($useTransaction && !$pdo->inTransaction()) {
                $pdo->beginTransaction();
                $startedTransaction = true;
            }

            $result = $callback();

            if ($startedTransaction && $pdo->inTransaction()) {
                $pdo->commit();
            }

            return $result;
        } catch (Throwable $e) {
            if ($startedTransaction && $pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        } finally {
            if ($lockAcquired) {
                try {
                    $releaseStmt = $pdo->prepare("DO RELEASE_LOCK('registros_noc_corr')");
                    $releaseStmt->execute();
                } catch (Throwable) {
                    try {
                        $fallbackRelease = $pdo->prepare("SELECT RELEASE_LOCK('registros_noc_corr')");
                        $fallbackRelease->execute();
                    } catch (Throwable) {
                        // Best-effort lock release; connection close also releases MySQL session locks.
                    }
                }
            }
        }
    }

    /**
     * @param array<string, mixed> $capabilities
     */
    private static function computeAndAdvanceCorrelativo(PDO $pdo, array $capabilities): int
    {
        $maxInRegistros = self::getMaxCorrelativoInRegistros($pdo);

        if (empty($capabilities['hasCorrelativoSeq'])) {
            return $maxInRegistros + 1;
        }

        $driver = strtolower((string) $pdo->getAttribute(PDO::ATTR_DRIVER_NAME));
        $selectSql = $driver === 'mysql'
            ? 'SELECT last_corr FROM correlativo_secuencia WHERE id = 1 FOR UPDATE'
            : 'SELECT last_corr FROM correlativo_secuencia WHERE id = 1';

        $seqStmt = $pdo->prepare($selectSql);
        $seqStmt->execute();
        $row = $seqStmt->fetch(PDO::FETCH_ASSOC);
        $stored = $row !== false ? (int) ($row['last_corr'] ?? 0) : 0;

        $next = max($stored, $maxInRegistros) + 1;
        self::syncCorrelativoSeq($pdo, $next);

        return $next;
    }

    private static function syncCorrelativoSeq(PDO $pdo, int $corrNum): void
    {
        $driver = strtolower((string) $pdo->getAttribute(PDO::ATTR_DRIVER_NAME));
        if ($driver === 'sqlite') {
            $sql = 'INSERT INTO correlativo_secuencia (id, last_corr) VALUES (1, :next_ins) '
                . 'ON CONFLICT(id) DO UPDATE SET last_corr = MAX(last_corr, excluded.last_corr)';
        } else {
            $sql = 'INSERT INTO correlativo_secuencia (id, last_corr) VALUES (1, :next_ins) '
                . 'ON DUPLICATE KEY UPDATE last_corr = GREATEST(last_corr, VALUES(last_corr))';
        }

        $stmt = $pdo->prepare($sql);
        self::bindTypedParams($stmt, [':next_ins' => $corrNum]);
        $stmt->execute();
    }

    private static function getMaxCorrelativoInRegistros(PDO $pdo): int
    {
        $stmt = $pdo->prepare('SELECT id_evento FROM registros');
        $stmt->execute();

        $max = 0;
        while (($idEvento = $stmt->fetchColumn()) !== false) {
            $num = RecordMapper::extractCorrelativo(is_string($idEvento) ? $idEvento : (string) $idEvento);
            if ($num > $max) {
                $max = $num;
            }
        }

        return $max;
    }

    /**
     * @param array<string, mixed> $input
     * @param array<string, mixed> $capabilities
     * @return array<string, mixed>
     */
    private static function validateAndNormalizeCreateInput(
        array $input,
        array $capabilities,
        string $timezone
    ): array {
        $estado = strtoupper(CatalogRepository::readScalarString($input['estado'] ?? null, 'estado'));
        $fechaRaw = CatalogRepository::readScalarString(
            $input['fecha'] ?? $input['fechaInicio'] ?? $input['fecha_inicio'] ?? null,
            'fecha'
        );
        $horaRaw = CatalogRepository::readScalarString(
            $input['hora'] ?? $input['horaInicio'] ?? $input['hora_inicio'] ?? null,
            'hora'
        );

        $tipoFallaId = $input['tipoFallaId'] ?? $input['tipo_falla_id'] ?? null;
        $tipoFallaDesc = CatalogRepository::readScalarString(
            $input['tipoFalla'] ?? $input['tipo_falla'] ?? null,
            'tipoFalla'
        );

        $equipoId = $input['equipoId'] ?? $input['equipo_id'] ?? null;
        $equipoDesc = CatalogRepository::readScalarString(
            $input['olt'] ?? $input['equipo'] ?? $input['equipoDesc'] ?? null,
            'olt'
        );

        $observacion = CatalogRepository::readScalarString($input['observacion'] ?? null, 'observacion');
        $observacionActualizacion = CatalogRepository::readScalarString(
            $input['observacionActualizacion'] ?? $input['observacion_actualizacion'] ?? null,
            'observacionActualizacion'
        );
        $analistaNombreRaw = CatalogRepository::readScalarString($input['analista'] ?? null, 'analista');

        $missing = [];
        if ($estado === '') {
            $missing[] = 'Estado del evento';
        }
        if ($fechaRaw === '') {
            $missing[] = 'Fecha de inicio';
        }
        if ($horaRaw === '') {
            $missing[] = 'Hora de inicio';
        }
        if ($tipoFallaDesc === '' && !self::hasPositiveNumericValue($tipoFallaId)) {
            $missing[] = 'Tipo de falla';
        }
        if ($equipoDesc === '' && !self::hasPositiveNumericValue($equipoId)) {
            $missing[] = 'HUB / OLT';
        }
        if ($observacion === '' && ($estado === 'INICIO' || $observacionActualizacion === '')) {
            $missing[] = 'Observación';
        }

        if ($missing !== []) {
            $message = count($missing) === 1
                ? 'Falta completar: ' . $missing[0]
                : 'Completa los campos obligatorios: ' . implode(', ', $missing);
            throw new HttpException(400, $message, 'MISSING_REQUIRED_FIELDS', ['missing' => $missing]);
        }

        if (!in_array($estado, self::VALID_ESTADOS, true)) {
            throw new HttpException(
                400,
                'Estado de evento inválido; usa INICIO, ACTUALIZACION o FINALIZACION',
                'INVALID_ESTADO'
            );
        }

        $fechaInicio = self::validateIsoDate($fechaRaw, 'Fecha de inicio inválida (formato esperado YYYY-MM-DD)');
        $horaInicio = self::validateSqlTime($horaRaw, 'Hora de inicio inválida (formato esperado HH:MM)');

        $fechaAccionRaw = CatalogRepository::readScalarString(
            $input['fechaAccion'] ?? $input['fecha_accion'] ?? null,
            'fechaAccion'
        );
        $fechaAccion = $fechaAccionRaw !== ''
            ? self::validateIsoDate($fechaAccionRaw, 'Fecha de acción inválida (formato esperado YYYY-MM-DD)')
            : null;

        $horaAccionRaw = CatalogRepository::readScalarString(
            $input['horaAccion'] ?? $input['hora_accion'] ?? null,
            'horaAccion'
        );
        $horaAccion = $horaAccionRaw !== ''
            ? self::validateSqlTime($horaAccionRaw, 'Hora de acción inválida (formato esperado HH:MM)')
            : null;

        $fechaActualizacionRaw = CatalogRepository::readScalarString(
            $input['fechaActualizacion'] ?? $input['fecha_actualizacion'] ?? null,
            'fechaActualizacion'
        );
        $fechaActualizacion = $fechaActualizacionRaw !== ''
            ? self::validateSqlDateTime($fechaActualizacionRaw, 'Fecha de actualización inválida (formato esperado YYYY-MM-DD HH:MM)')
            : null;

        $usuarios = self::parseOptionalNonNegativeInt($input['usuarios'] ?? null);

        $coordenadasRaw = CatalogRepository::readScalarString(
            $input['coordenadasNap'] ?? $input['coordenadas_nap'] ?? $input['coordenadas'] ?? null,
            'coordenadasNap'
        );
        $coordenadas = $coordenadasRaw !== '' ? $coordenadasRaw : null;
        $coordMax = array_key_exists('coordenadasMaxLength', $capabilities)
            ? $capabilities['coordenadasMaxLength']
            : 100;
        if ($coordenadas !== null && $coordMax !== null && (int) $coordMax > 0) {
            $maxLen = (int) $coordMax;
            if (CatalogRepository::utf8Length($coordenadas) > $maxLen) {
                throw new HttpException(
                    400,
                    "Las coordenadas exceden el máximo de {$maxLen} caracteres",
                    'COORDENADAS_TOO_LONG',
                    ['maxLength' => $maxLen]
                );
            }
        }

        $equipoMaxLength = array_key_exists('equipoDescMaxLength', $capabilities)
            ? ($capabilities['equipoDescMaxLength'] !== null ? (int) $capabilities['equipoDescMaxLength'] : null)
            : 150;
        if ($equipoDesc !== '' && $equipoMaxLength !== null && $equipoMaxLength > 0) {
            if (CatalogRepository::utf8Length($equipoDesc) > $equipoMaxLength) {
                throw new HttpException(
                    400,
                    "La descripción del equipo HUB/OLT excede el máximo de {$equipoMaxLength} caracteres",
                    'EQUIPO_TOO_LONG',
                    ['maxLength' => $equipoMaxLength]
                );
            }
        }

        $tarjeta = self::normalizeOptionalText($input['tarjeta'] ?? null, 50, 'Tarjeta');
        $pon = self::normalizeOptionalText($input['pon'] ?? null, 50, 'PON');
        $cajaNap = self::normalizeOptionalText($input['cajaNap'] ?? $input['caja_nap'] ?? null, null, 'Caja NAP');
        $ticket = self::normalizeOptionalText($input['ticket'] ?? null, 50, 'Ticket');
        $tiempoAfectacion = self::normalizeOptionalText(
            $input['tiempoAfectacion'] ?? $input['tiempo_afectacion'] ?? null,
            50,
            'Tiempo de afectación'
        );

        $clientUid = self::normalizeOptionalText($input['clientUid'] ?? $input['client_uid'] ?? null, 64, 'clientUid');

        $accionesRaw = CatalogRepository::readScalarString($input['acciones'] ?? null, 'acciones');
        $acciones = $accionesRaw !== '' ? $accionesRaw : null;

        $rawId = CatalogRepository::readScalarString(
            $input['id'] ?? $input['idEvento'] ?? $input['id_evento'] ?? null,
            'id'
        );
        $requestedCorr = null;
        if ($rawId !== '') {
            $parsedCorr = RecordMapper::extractCorrelativo($rawId);
            if ($parsedCorr <= 0) {
                throw new HttpException(400, 'ID de evento inválido', 'INVALID_EVENT_ID');
            }
            $requestedCorr = $parsedCorr;
        }

        try {
            $tz = new DateTimeZone($timezone !== '' ? $timezone : 'America/Caracas');
        } catch (Throwable) {
            $tz = new DateTimeZone('America/Caracas');
        }
        $createdAt = (new DateTimeImmutable('now', $tz))->format('Y-m-d H:i:s');

        return [
            'estado' => $estado,
            'requestedCorr' => $requestedCorr,
            'analistaId' => $input['analistaId'] ?? $input['analista_id'] ?? null,
            'analistaNombre' => $analistaNombreRaw !== '' ? $analistaNombreRaw : null,
            'fechaInicio' => $fechaInicio,
            'horaInicio' => $horaInicio,
            'fechaAccion' => $fechaAccion,
            'horaAccion' => $horaAccion,
            'tipoFallaId' => $tipoFallaId,
            'tipoFallaDesc' => $tipoFallaDesc,
            'equipoId' => $equipoId,
            'equipoDesc' => $equipoDesc,
            'equipoMaxLength' => $equipoMaxLength,
            'tarjeta' => $tarjeta,
            'pon' => $pon,
            'cajaNap' => $cajaNap,
            'coordenadas' => $coordenadas,
            'usuarios' => $usuarios,
            'ticket' => $ticket,
            'tiempoAfectacion' => $tiempoAfectacion,
            'observacion' => $observacion,
            'observacionActualizacion' => $observacionActualizacion,
            'fechaActualizacion' => $fechaActualizacion,
            'acciones' => $acciones,
            'clientUid' => $clientUid,
            'createdAt' => $createdAt,
        ];
    }

    /**
     * @param array<int, array<string, mixed>> $existingRows
     * @return array<string, mixed>
     */
    private static function findInicioRow(array $existingRows): array
    {
        foreach ($existingRows as $row) {
            if (strtoupper(trim((string) ($row['estado'] ?? ''))) === 'INICIO') {
                return $row;
            }
        }
        return $existingRows[0];
    }

    /**
     * @param array<string, mixed> $latestRow
     * @param array<string, mixed> $inicioRow
     */
    private static function pickExistingText(array $latestRow, array $inicioRow, string $column): ?string
    {
        $latest = trim((string) ($latestRow[$column] ?? ''));
        if ($latest !== '') {
            return $latest;
        }
        $inicio = trim((string) ($inicioRow[$column] ?? ''));
        return $inicio !== '' ? $inicio : null;
    }

    /**
     * @param array<string, mixed> $latestRow
     * @param array<string, mixed> $inicioRow
     */
    private static function pickExistingInt(array $latestRow, array $inicioRow, string $column): ?int
    {
        foreach ([$latestRow, $inicioRow] as $row) {
            $raw = $row[$column] ?? null;
            if ($raw !== null && $raw !== '' && is_numeric($raw)) {
                return (int) $raw;
            }
        }
        return null;
    }

    private static function resolveFechaActualizacion(
        ?string $explicitFechaActualizacion,
        ?string $fechaAccion,
        ?string $horaAccion,
        string $fechaInicio,
        string $horaInicio,
        string $createdAt
    ): string {
        if ($explicitFechaActualizacion !== null) {
            return $explicitFechaActualizacion;
        }
        if ($fechaAccion !== null && $horaAccion !== null) {
            return $fechaAccion . ' ' . $horaAccion;
        }
        if ($horaAccion !== null && preg_match('/^\d{4}-\d{2}-\d{2}$/', $fechaInicio) === 1) {
            $baseDate = $fechaInicio;
            $normStart = self::normalizeOptionalSqlTime($horaInicio);
            if ($normStart !== null && $horaAccion < $normStart) {
                $dt = DateTimeImmutable::createFromFormat('!Y-m-d', $fechaInicio);
                if ($dt !== false) {
                    $baseDate = $dt->modify('+1 day')->format('Y-m-d');
                }
            }
            return $baseDate . ' ' . $horaAccion;
        }
        return $createdAt;
    }

    private static function normalizeOptionalSqlTime(string $value): ?string
    {
        if (preg_match('/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/', trim($value), $matches) !== 1) {
            return null;
        }
        return sprintf('%02d:%02d:%02d', (int) $matches[1], (int) $matches[2], isset($matches[3]) ? (int) $matches[3] : 0);
    }

    /**
     * @param array<int, array<string, mixed>> $existingRows
     */
    private static function extractPriorUpdateHistory(array $existingRows, string $inicioObs): string
    {
        for ($i = count($existingRows) - 1; $i >= 0; $i--) {
            $existingHistory = trim((string) ($existingRows[$i]['observacion_actualizacion'] ?? ''));
            if ($existingHistory !== '') {
                return $existingHistory;
            }
        }

        $legacyEntries = [];
        foreach ($existingRows as $row) {
            $estado = strtoupper(trim((string) ($row['estado'] ?? '')));
            if ($estado === 'INICIO') {
                continue;
            }
            $obs = trim((string) ($row['observacion'] ?? ''));
            if ($obs === '' || $obs === $inicioObs) {
                continue;
            }
            $legacyEntries[] = $obs;
        }

        return implode("\n\n", $legacyEntries);
    }

    private static function validateSqlDateTime(string $value, string $errorMessage): string
    {
        $trimmed = trim($value);
        if (preg_match('/^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?$/', $trimmed, $m) !== 1) {
            throw new HttpException(400, $errorMessage, 'INVALID_DATE');
        }
        if (!checkdate((int) $m[2], (int) $m[3], (int) $m[1])) {
            throw new HttpException(400, $errorMessage, 'INVALID_DATE');
        }
        $hour = (int) $m[4];
        $minute = (int) $m[5];
        $second = isset($m[6]) ? (int) $m[6] : 0;
        if ($hour < 0 || $hour > 23 || $minute < 0 || $minute > 59 || $second < 0 || $second > 59) {
            throw new HttpException(400, $errorMessage, 'INVALID_TIME');
        }
        return sprintf('%04d-%02d-%02d %02d:%02d:%02d', (int) $m[1], (int) $m[2], (int) $m[3], $hour, $minute, $second);
    }

    private static function hasPositiveNumericValue(mixed $value): bool
    {
        if (is_int($value)) {
            return $value > 0;
        }
        if (is_string($value)) {
            $trimmed = trim($value);
            return preg_match('/^\d+$/', $trimmed) === 1 && (int) $trimmed > 0;
        }
        return false;
    }

    private static function validateIsoDate(string $value, string $errorMessage): string
    {
        if (preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $value, $matches) !== 1) {
            throw new HttpException(400, $errorMessage, 'INVALID_DATE');
        }
        if (!checkdate((int) $matches[2], (int) $matches[3], (int) $matches[1])) {
            throw new HttpException(400, $errorMessage, 'INVALID_DATE');
        }
        return $value;
    }

    private static function validateSqlTime(string $value, string $errorMessage): string
    {
        if (preg_match('/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/', $value, $matches) !== 1) {
            throw new HttpException(400, $errorMessage, 'INVALID_TIME');
        }
        $hour = (int) $matches[1];
        $minute = (int) $matches[2];
        $second = isset($matches[3]) ? (int) $matches[3] : 0;

        if ($hour < 0 || $hour > 23 || $minute < 0 || $minute > 59 || $second < 0 || $second > 59) {
            throw new HttpException(400, $errorMessage, 'INVALID_TIME');
        }

        return sprintf('%02d:%02d:%02d', $hour, $minute, $second);
    }

    private static function parseOptionalNonNegativeInt(mixed $value): ?int
    {
        if ($value === null) {
            return null;
        }
        if (is_bool($value) || is_array($value) || is_object($value) || is_float($value)) {
            throw new HttpException(
                400,
                'El campo usuarios debe ser un número entero mayor o igual a 0',
                'INVALID_USUARIOS'
            );
        }
        if (is_int($value)) {
            if ($value < 0) {
                throw new HttpException(
                    400,
                    'El campo usuarios debe ser un número entero mayor o igual a 0',
                    'INVALID_USUARIOS'
                );
            }
            return $value;
        }

        $trimmed = trim((string) $value);
        if ($trimmed === '') {
            return null;
        }
        if (preg_match('/^\d+$/', $trimmed) !== 1) {
            throw new HttpException(
                400,
                'El campo usuarios debe ser un número entero mayor o igual a 0',
                'INVALID_USUARIOS'
            );
        }

        return (int) $trimmed;
    }

    private static function normalizeOptionalText(mixed $value, ?int $maxLength, string $label): ?string
    {
        $trimmed = CatalogRepository::readScalarString($value, $label);
        if ($trimmed === '') {
            return null;
        }
        if ($maxLength !== null && CatalogRepository::utf8Length($trimmed) > $maxLength) {
            throw new HttpException(
                400,
                "{$label} excede el máximo de {$maxLength} caracteres",
                'FIELD_TOO_LONG',
                ['field' => $label, 'maxLength' => $maxLength]
            );
        }
        return $trimmed;
    }

    /**
     * @param array<string, mixed> $params
     */
    private static function bindTypedParams(PDOStatement $stmt, array $params): void
    {
        foreach ($params as $name => $value) {
            if ($value === null) {
                $stmt->bindValue($name, null, PDO::PARAM_NULL);
            } elseif (is_int($value)) {
                $stmt->bindValue($name, $value, PDO::PARAM_INT);
            } else {
                $stmt->bindValue($name, (string) $value, PDO::PARAM_STR);
            }
        }
    }
}
