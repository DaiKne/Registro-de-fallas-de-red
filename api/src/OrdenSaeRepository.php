<?php
declare(strict_types=1);

/**
 * Persists NOC-scoped SaePlus orders finalized within a 30-minute observation window
 * into `ordenes_sae` + `ordenes_sae_seguimiento`, and serves admin queries.
 */
final class OrdenSaeRepository
{
    public const WATCH_WINDOW_SECONDS = 86400; // 24 hours
    public const MAX_CHECKS_PER_CYCLE = 50;
    private const SLA_TARGET_MINUTES = 15;
    private const SLA_TARGET_SECONDS = 900;
    private const DEFAULT_LIMIT = 500;
    private const MAX_LIMIT = 1000;

    /**
     * Ensures `ordenes_sae` and `ordenes_sae_seguimiento` exist across MySQL and SQLite.
     */
    public static function ensureTables(PDO $pdo): void
    {
        $driver = strtolower((string) $pdo->getAttribute(PDO::ATTR_DRIVER_NAME));
        if ($driver === 'sqlite') {
            $pdo->exec(<<<'SQL'
CREATE TABLE IF NOT EXISTS ordenes_sae (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    descripcion TEXT NOT NULL,
    analista_id INTEGER DEFAULT NULL REFERENCES analistas(id) ON DELETE SET NULL ON UPDATE CASCADE,
    fecha_registro TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ordenes_sae_analista ON ordenes_sae(analista_id);
CREATE INDEX IF NOT EXISTS idx_ordenes_sae_fecha_registro ON ordenes_sae(fecha_registro);

CREATE TABLE IF NOT EXISTS ordenes_sae_seguimiento (
    id_orden TEXT PRIMARY KEY,
    nro_orden TEXT NOT NULL DEFAULT '',
    first_seen_at TEXT NOT NULL,
    watch_until TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'TRACKING' CHECK (status IN ('TRACKING', 'FINALIZADA', 'CANCELADA', 'EXPIRED')),
    last_checked_at TEXT DEFAULT NULL,
    resolved_at TEXT DEFAULT NULL,
    ordenes_sae_id INTEGER DEFAULT NULL REFERENCES ordenes_sae(id) ON DELETE SET NULL ON UPDATE CASCADE,
    order_snapshot_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_ordenes_sae_seg_status_watch ON ordenes_sae_seguimiento(status, watch_until);
SQL);
            return;
        }

        $pdo->exec(<<<'SQL'
CREATE TABLE IF NOT EXISTS `ordenes_sae` (
    `id` int(11) NOT NULL AUTO_INCREMENT,
    `descripcion` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL CHECK (json_valid(`descripcion`)),
    `analista_id` int(11) DEFAULT NULL,
    `fecha_registro` timestamp NOT NULL DEFAULT current_timestamp(),
    PRIMARY KEY (`id`),
    KEY `fk_ordenes_sae_analista` (`analista_id`),
    CONSTRAINT `fk_ordenes_sae_analista`
        FOREIGN KEY (`analista_id`) REFERENCES `analistas` (`id`)
        ON DELETE SET NULL
        ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
SQL);

        $pdo->exec(<<<'SQL'
CREATE TABLE IF NOT EXISTS `ordenes_sae_seguimiento` (
    `id_orden` varchar(64) NOT NULL,
    `nro_orden` varchar(64) NOT NULL DEFAULT '',
    `first_seen_at` varchar(40) NOT NULL,
    `watch_until` varchar(40) NOT NULL,
    `status` varchar(20) NOT NULL DEFAULT 'TRACKING',
    `last_checked_at` varchar(40) DEFAULT NULL,
    `resolved_at` varchar(40) DEFAULT NULL,
    `ordenes_sae_id` int(11) DEFAULT NULL,
    `order_snapshot_json` longtext NOT NULL,
    PRIMARY KEY (`id_orden`),
    KEY `idx_ordenes_sae_seg_status_watch` (`status`, `watch_until`),
    KEY `fk_ordenes_sae_seg_orden` (`ordenes_sae_id`),
    CONSTRAINT `fk_ordenes_sae_seg_orden`
        FOREIGN KEY (`ordenes_sae_id`) REFERENCES `ordenes_sae` (`id`)
        ON DELETE SET NULL
        ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
SQL);
    }

    public static function classifyTerminalStatus(?string $statusOrden): ?string
    {
        $upper = strtoupper(trim((string) ($statusOrden ?? '')));
        if ($upper === '') {
            return null;
        }
        if (str_starts_with($upper, 'FINALIZAD')) {
            return 'FINALIZADA';
        }
        if (str_starts_with($upper, 'CANCELAD') || str_starts_with($upper, 'ANULAD')) {
            return 'CANCELADA';
        }
        return null;
    }

    public static function formatElapsedDuration(int $diffSeconds): string
    {
        $safe = max(0, $diffSeconds);
        $totalMin = (int) floor($safe / 60);
        $secs = $safe % 60;
        return $totalMin . ' min ' . $secs . ' seg';
    }

    /**
     * @param array<string, mixed> $order
     */
    public static function isNocScopedOrder(array $order): bool
    {
        $norm = static fn (mixed $val): string => self::normalizeSearchText($val);

        $group = $norm($order['grupoTrabajo'] ?? '');
        if ($group !== '') {
            foreach (['operaciones', 'soporte noc'] as $excluded) {
                $re = '/(?:^|[^a-z0-9])' . preg_quote($excluded, '/') . '(?:$|[^a-z0-9])/';
                if (preg_match($re, $group) === 1) {
                    return false;
                }
            }
        }

        $obs = $norm($order['observacion'] ?? '');
        $tipo = $norm($order['tipoOrden'] ?? '');
        $detalle = $norm($order['detalleTipoOrden'] ?? '');
        if (
            str_contains($obs, 'soporte noc') ||
            str_contains($tipo, 'soporte noc') ||
            str_contains($detalle, 'soporte noc')
        ) {
            return false;
        }

        if ($group !== '') {
            foreach (['revisiones noc', 'soporte nivel 1', 'soporte nivel 2', 'noc'] as $allowed) {
                $re = '/(?:^|[^a-z0-9])' . preg_quote($allowed, '/') . '(?:$|[^a-z0-9])/';
                if (preg_match($re, $group) === 1) {
                    return true;
                }
            }
        }

        return $obs !== '' && str_contains($obs, 'soporte l1 y l2 (noc)');
    }

    /**
     * @param array<string, mixed> $detail
     * @param array<string, mixed> $snapshot
     * @return array{
     *   fechaInicio: string,
     *   horaInicio: string,
     *   inicioIso: string,
     *   fechaFinalizacion: string,
     *   horaFinalizacion: string,
     *   finalizacionIso: string,
     *   tiempoTranscurridoSeg: ?int,
     *   tiempoTranscurridoMin: ?int,
     *   tiempoTranscurridoTexto: string
     * }
     */
    public static function computeFinalizedTiming(array $detail, array $snapshot): array
    {
        $fechaInicioRaw = trim((string) (($detail['fechaOrden'] ?? '') !== '' ? $detail['fechaOrden'] : ($snapshot['fechaOrden'] ?? '')));
        $horaInicioRaw = trim((string) (($detail['horaEmi'] ?? '') !== '' ? $detail['horaEmi'] : ($snapshot['horaOrden'] ?? '')));

        $parsedStart = SaePlusClient::parseOrderCreationTimestamp($fechaInicioRaw, $horaInicioRaw);
        $startMs = $parsedStart !== null ? $parsedStart['createdAtMs'] : null;
        if ($startMs === null && !empty($snapshot['createdAt'])) {
            $ts = strtotime((string) $snapshot['createdAt']);
            if ($ts !== false) {
                $startMs = $ts * 1000;
            }
        }

        $fechaFinRaw = trim((string) (($detail['fechaFinal'] ?? '') !== '' ? $detail['fechaFinal'] : $fechaInicioRaw));
        $horaFinRaw = trim((string) ($detail['horaFin'] ?? ''));
        $parsedEnd = SaePlusClient::parseOrderCreationTimestamp($fechaFinRaw, $horaFinRaw);
        $endMs = $parsedEnd !== null ? $parsedEnd['createdAtMs'] : null;

        $diffSeconds = null;
        $diffMinutes = null;
        $elapsedText = '—';
        if ($startMs !== null && $endMs !== null) {
            $diffSeconds = max(0, (int) floor(($endMs - $startMs) / 1000));
            $diffMinutes = (int) floor($diffSeconds / 60);
            $elapsedText = self::formatElapsedDuration($diffSeconds);
        }

        return [
            'fechaInicio' => self::normalizeDateYmd($fechaInicioRaw),
            'horaInicio' => $parsedStart !== null ? $parsedStart['horaOrden'] : $horaInicioRaw,
            'inicioIso' => $startMs !== null ? gmdate('Y-m-d\TH:i:s.000\Z', (int) floor($startMs / 1000)) : '',
            'fechaFinalizacion' => self::normalizeDateYmd($fechaFinRaw),
            'horaFinalizacion' => $parsedEnd !== null ? $parsedEnd['horaOrden'] : $horaFinRaw,
            'finalizacionIso' => $endMs !== null ? gmdate('Y-m-d\TH:i:s.000\Z', (int) floor($endMs / 1000)) : '',
            'tiempoTranscurridoSeg' => $diffSeconds,
            'tiempoTranscurridoMin' => $diffMinutes,
            'tiempoTranscurridoTexto' => $elapsedText,
        ];
    }

    /**
     * @param array<string, array{login: string, nombre: string, apellido: string, fullName: string}> $saeUsersMap
     * @param array<int, array{id: int|string, nombre: string}> $dbAnalistas
     * @return array{analistaId: ?int, analistaNombre: string, loginFinalizacion: string}
     */
    public static function matchAnalistaFromSaeLogin(string $loginFin, array $saeUsersMap, array $dbAnalistas): array
    {
        $cleanLogin = strtoupper(trim($loginFin));
        $saeUser = $cleanLogin !== '' && isset($saeUsersMap[$cleanLogin]) ? $saeUsersMap[$cleanLogin] : null;
        $saeFullName = is_array($saeUser) ? trim((string) ($saeUser['fullName'] ?? '')) : '';
        $normSaeFull = self::collapseDoubles(self::normalizeMatchText($saeFullName));
        $saeTokens = $normSaeFull !== '' ? array_flip(array_values(array_filter(explode(' ', $normSaeFull)))) : [];

        $matched = null;
        if ($saeTokens !== []) {
            $scored = [];
            foreach ($dbAnalistas as $row) {
                $nombre = trim((string) ($row['nombre'] ?? ''));
                if ($nombre === '') {
                    continue;
                }
                $tokens = array_values(array_filter(explode(' ', self::collapseDoubles(self::normalizeMatchText($nombre)))));
                if ($tokens === []) {
                    continue;
                }
                $allMatch = true;
                foreach ($tokens as $tok) {
                    if (!isset($saeTokens[$tok])) {
                        $allMatch = false;
                        break;
                    }
                }
                if ($allMatch) {
                    $scored[] = ['row' => $row, 'score' => count($tokens)];
                }
            }
            if (count($scored) === 1) {
                $matched = $scored[0]['row'];
            } elseif (count($scored) > 1) {
                usort($scored, static fn (array $a, array $b): int => $b['score'] <=> $a['score']);
                if ($scored[0]['score'] > $scored[1]['score']) {
                    $matched = $scored[0]['row'];
                }
            }
        }

        if ($matched === null && $cleanLogin !== '') {
            $stripped = self::collapseDoubles(strtolower((string) preg_replace('/^WV/i', '', $cleanLogin)));
            if (strlen($stripped) >= 3) {
                $candidates = [];
                foreach ($dbAnalistas as $row) {
                    $nombre = trim((string) ($row['nombre'] ?? ''));
                    if ($nombre === '') {
                        continue;
                    }
                    $tokens = array_values(array_filter(explode(' ', self::collapseDoubles(self::normalizeMatchText($nombre)))));
                    if ($tokens === []) {
                        continue;
                    }
                    $first = $tokens[0];
                    $compactFull = implode('', $tokens);
                    $secondInitial = isset($tokens[1]) ? $tokens[1][0] : '';
                    if (
                        $stripped === $first ||
                        ($secondInitial !== '' && $stripped === $first . $secondInitial) ||
                        str_starts_with($compactFull, $stripped)
                    ) {
                        $candidates[] = $row;
                    }
                }
                if (count($candidates) === 1) {
                    $matched = $candidates[0];
                }
            }
        }

        $matchedName = is_array($matched) ? trim((string) ($matched['nombre'] ?? '')) : '';
        $analistaId = is_array($matched) && isset($matched['id']) && is_numeric($matched['id'])
            ? (int) $matched['id']
            : null;
        $fallbackName = $saeFullName !== '' ? self::toTitleCase($saeFullName) : $cleanLogin;

        return [
            'analistaId' => $analistaId,
            'analistaNombre' => $matchedName !== '' ? $matchedName : $fallbackName,
            'loginFinalizacion' => $cleanLogin,
        ];
    }

    /**
     * Tracks NOC-scoped SaePlus orders for 30 minutes and stores finalized orders into `ordenes_sae`.
     *
     * @param array<string, mixed> $config
     * @param array<int, array<string, mixed>> $rawOrders
     * @param ?callable(string): ?array<string, mixed> $detailFetcherOverride
     * @param ?callable(): array<string, array{login: string, nombre: string, apellido: string, fullName: string}> $usersFetcherOverride
     * @return array<string, int>
     */
    public static function syncTrackedOrders(
        PDO $pdo,
        array $config,
        array $rawOrders,
        ?int $nowMs = null,
        ?callable $detailFetcherOverride = null,
        ?callable $usersFetcherOverride = null
    ): array {
        self::ensureTables($pdo);

        $currentNowMs = $nowMs ?? (int) round(microtime(true) * 1000);
        $nowIso = gmdate('Y-m-d\TH:i:s.000\Z', (int) floor($currentNowMs / 1000));
        $watchUntilIso = gmdate('Y-m-d\TH:i:s.000\Z', (int) floor(($currentNowMs + (self::WATCH_WINDOW_SECONDS * 1000)) / 1000));

        $openStatusById = [];
        $scopedOrders = [];
        foreach ($rawOrders as $order) {
            if (!is_array($order)) {
                continue;
            }
            $idOrden = trim((string) ($order['idOrden'] ?? ''));
            if ($idOrden !== '') {
                $openStatusById[$idOrden] = strtoupper(trim((string) ($order['statusOrden'] ?? '')));
            }
            if (self::isNocScopedOrder($order)) {
                $scopedOrders[] = $order;
            }
        }

        $trackedAdded = 0;
        $selSegStmt = $pdo->prepare('SELECT status, ordenes_sae_id FROM ordenes_sae_seguimiento WHERE id_orden = ? LIMIT 1');
        $insSegStmt = $pdo->prepare(
            'INSERT INTO ordenes_sae_seguimiento '
            . '(id_orden, nro_orden, first_seen_at, watch_until, status, last_checked_at, order_snapshot_json) '
            . "VALUES (?, ?, ?, ?, 'TRACKING', ?, ?)"
        );
        $updSnapStmt = $pdo->prepare(
            'UPDATE ordenes_sae_seguimiento '
            . "SET nro_orden = CASE WHEN ? != '' THEN ? ELSE nro_orden END, "
            . 'watch_until = ?, last_checked_at = ?, order_snapshot_json = ? '
            . "WHERE id_orden = ? AND status = 'TRACKING'"
        );
        $reviveStmt = $pdo->prepare(
            'UPDATE ordenes_sae_seguimiento '
            . "SET status = 'TRACKING', nro_orden = CASE WHEN ? != '' THEN ? ELSE nro_orden END, "
            . 'watch_until = ?, last_checked_at = ?, resolved_at = NULL, order_snapshot_json = ? '
            . "WHERE id_orden = ? AND status = 'EXPIRED' AND ordenes_sae_id IS NULL"
        );

        foreach ($scopedOrders as $order) {
            $idOrden = trim((string) ($order['idOrden'] ?? ''));
            if ($idOrden === '') {
                continue;
            }
            $nroOrden = trim((string) ($order['nroOrden'] ?? ''));
            $snapJson = json_encode($order, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) ?: '{}';

            $selSegStmt->execute([$idOrden]);
            $existing = $selSegStmt->fetch(PDO::FETCH_ASSOC);
            if ($existing === false) {
                $insSegStmt->execute([$idOrden, $nroOrden, $nowIso, $watchUntilIso, $nowIso, $snapJson]);
                $trackedAdded++;
            } elseif (($existing['status'] ?? '') === 'TRACKING') {
                $updSnapStmt->execute([$nroOrden, $nroOrden, $watchUntilIso, $nowIso, $snapJson, $idOrden]);
            } elseif (($existing['status'] ?? '') === 'EXPIRED' && ($existing['ordenes_sae_id'] ?? null) === null) {
                $reviveStmt->execute([$nroOrden, $nroOrden, $watchUntilIso, $nowIso, $snapJson, $idOrden]);
                $trackedAdded++;
            }
        }

        $trackingRows = $pdo->query(
            'SELECT id_orden, nro_orden, first_seen_at, watch_until, order_snapshot_json '
            . "FROM ordenes_sae_seguimiento WHERE status = 'TRACKING' ORDER BY first_seen_at ASC"
        )->fetchAll(PDO::FETCH_ASSOC);

        $candidates = [];
        foreach ($trackingRows as $row) {
            $idOrden = trim((string) ($row['id_orden'] ?? ''));
            $openStatus = $openStatusById[$idOrden] ?? null;
            $missingFromOpen = !array_key_exists($idOrden, $openStatusById);
            $terminalInOpen = self::classifyTerminalStatus($openStatus) !== null;
            $watchTs = strtotime((string) ($row['watch_until'] ?? ''));
            $isOverdue = $watchTs !== false && $currentNowMs >= ($watchTs * 1000);
            if ($missingFromOpen || $terminalInOpen || $isOverdue) {
                $candidates[] = $row;
            }
        }

        $candidates = array_slice($candidates, 0, self::MAX_CHECKS_PER_CYCLE);
        $checked = 0;
        $finalizedSaved = 0;
        $cancelledStopped = 0;
        $expiredStopped = 0;

        if ($candidates !== []) {
            $processBatch = function (callable $fetchDetail, callable $fetchUsers) use (
                $pdo,
                $config,
                $candidates,
                $currentNowMs,
                $nowIso,
                &$checked,
                &$finalizedSaved,
                &$cancelledStopped,
                &$expiredStopped
            ): void {
                $saeUsersLoaded = false;
                $saeUsersMap = [];
                $dbAnalistasLoaded = false;
                $dbAnalistas = [];

                $checkStmt = $pdo->prepare('SELECT status, ordenes_sae_id FROM ordenes_sae_seguimiento WHERE id_orden = ? LIMIT 1');
                $insOrdenStmt = $pdo->prepare('INSERT INTO ordenes_sae (descripcion, analista_id, fecha_registro) VALUES (?, ?, ?)');
                $updFinalStmt = $pdo->prepare(
                    "UPDATE ordenes_sae_seguimiento SET status = 'FINALIZADA', last_checked_at = ?, resolved_at = ?, ordenes_sae_id = ? "
                    . "WHERE id_orden = ? AND status = 'TRACKING'"
                );
                $updTerminalStmt = $pdo->prepare(
                    'UPDATE ordenes_sae_seguimiento SET status = ?, last_checked_at = ?, resolved_at = ? '
                    . "WHERE id_orden = ? AND status = 'TRACKING'"
                );
                $updTouchStmt = $pdo->prepare(
                    "UPDATE ordenes_sae_seguimiento SET last_checked_at = ? WHERE id_orden = ? AND status = 'TRACKING'"
                );

                foreach ($candidates as $row) {
                    $idOrden = trim((string) ($row['id_orden'] ?? ''));
                    $watchTs = strtotime((string) ($row['watch_until'] ?? ''));
                    $isOverdue = $watchTs !== false && $currentNowMs >= ($watchTs * 1000);

                    try {
                        $detail = $fetchDetail($idOrden);
                        $checked++;
                    } catch (Throwable) {
                        continue;
                    }

                    if (!is_array($detail)) {
                        if ($isOverdue) {
                            $updTerminalStmt->execute(['EXPIRED', $nowIso, $nowIso, $idOrden]);
                            $expiredStopped++;
                        } else {
                            $updTouchStmt->execute([$nowIso, $idOrden]);
                        }
                        continue;
                    }

                    $terminal = self::classifyTerminalStatus((string) ($detail['statusOrden'] ?? ''));
                    if ($terminal === 'FINALIZADA') {
                        $checkStmt->execute([$idOrden]);
                        $seg = $checkStmt->fetch(PDO::FETCH_ASSOC);
                        if ($seg === false || ($seg['status'] ?? '') !== 'TRACKING' || ($seg['ordenes_sae_id'] ?? null) !== null) {
                            continue;
                        }

                        if (!$saeUsersLoaded) {
                            $saeUsersLoaded = true;
                            try {
                                $saeUsersMap = $fetchUsers();
                            } catch (Throwable) {
                                $saeUsersMap = [];
                            }
                        }
                        if (!$dbAnalistasLoaded) {
                            $dbAnalistasLoaded = true;
                            $dbAnalistas = $pdo->query('SELECT id, nombre FROM analistas ORDER BY id ASC')->fetchAll(PDO::FETCH_ASSOC);
                        }

                        $snapshot = json_decode((string) ($row['order_snapshot_json'] ?? '{}'), true);
                        if (!is_array($snapshot)) {
                            $snapshot = [];
                        }
                        $timing = self::computeFinalizedTiming($detail, $snapshot);
                        $analystInfo = self::matchAnalistaFromSaeLogin((string) ($detail['loginFin'] ?? ''), $saeUsersMap, $dbAnalistas);

                        $payload = [
                            'idOrden' => trim((string) (($detail['idOrden'] ?? '') !== '' ? $detail['idOrden'] : ($snapshot['idOrden'] ?? ''))),
                            'nroOrden' => trim((string) (($detail['nroOrden'] ?? '') !== '' ? $detail['nroOrden'] : ($snapshot['nroOrden'] ?? ''))),
                            'nroContrato' => trim((string) (($detail['nroContrato'] ?? '') !== '' ? $detail['nroContrato'] : ($snapshot['nroContrato'] ?? ''))),
                            'cliente' => trim((string) (($detail['cliente'] ?? '') !== '' ? $detail['cliente'] : ($snapshot['cliente'] ?? ''))),
                            'statusOrden' => 'FINALIZADA',
                            'tipoOrden' => trim((string) (($detail['tipoOrden'] ?? '') !== '' ? $detail['tipoOrden'] : ($snapshot['tipoOrden'] ?? ''))),
                            'detalleTipoOrden' => trim((string) (($detail['detalleTipoOrden'] ?? '') !== '' ? $detail['detalleTipoOrden'] : ($snapshot['detalleTipoOrden'] ?? ''))),
                            'grupoTrabajo' => trim((string) (($detail['grupoTrabajo'] ?? '') !== '' ? $detail['grupoTrabajo'] : ($snapshot['grupoTrabajo'] ?? ''))),
                            'franquicia' => trim((string) (($detail['franquicia'] ?? '') !== '' ? $detail['franquicia'] : ($snapshot['franquicia'] ?? ''))),
                            'ciudad' => trim((string) (($detail['ciudad'] ?? '') !== '' ? $detail['ciudad'] : ($snapshot['ciudad'] ?? ''))),
                            'sector' => trim((string) (($detail['sector'] ?? '') !== '' ? $detail['sector'] : ($snapshot['sector'] ?? ''))),
                            'observacion' => trim((string) (($detail['observacion'] ?? '') !== '' ? $detail['observacion'] : ($snapshot['observacion'] ?? ''))),
                            'comentarioFinalizacion' => trim((string) ($detail['comentarioFinalizacion'] ?? '')),
                            'loginEmision' => trim((string) ($detail['loginEmi'] ?? '')),
                            'loginImpresion' => trim((string) ($detail['loginImp'] ?? '')),
                            'loginFinalizacion' => $analystInfo['loginFinalizacion'],
                            'analistaNombre' => $analystInfo['analistaNombre'],
                            'fechaInicio' => $timing['fechaInicio'],
                            'horaInicio' => $timing['horaInicio'],
                            'inicioIso' => $timing['inicioIso'],
                            'fechaFinalizacion' => $timing['fechaFinalizacion'],
                            'horaFinalizacion' => $timing['horaFinalizacion'],
                            'finalizacionIso' => $timing['finalizacionIso'],
                            'tiempoTranscurridoSeg' => $timing['tiempoTranscurridoSeg'],
                            'tiempoTranscurridoMin' => $timing['tiempoTranscurridoMin'],
                            'tiempoTranscurridoTexto' => $timing['tiempoTranscurridoTexto'],
                        ];

                        $timezone = isset($config['timezone']) && is_string($config['timezone']) && trim($config['timezone']) !== ''
                            ? trim($config['timezone'])
                            : 'America/Caracas';
                        $tz = new DateTimeZone($timezone);
                        $dtNow = (new DateTimeImmutable('@' . (int) floor($currentNowMs / 1000)))->setTimezone($tz);
                        $fechaRegistro = $dtNow->format('Y-m-d H:i:s');

                        $jsonDesc = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) ?: '{}';
                        $insOrdenStmt->execute([$jsonDesc, $analystInfo['analistaId'], $fechaRegistro]);
                        $insertedId = (int) $pdo->lastInsertId();
                        $updFinalStmt->execute([$nowIso, $nowIso, $insertedId > 0 ? $insertedId : null, $idOrden]);
                        $finalizedSaved++;
                    } elseif ($terminal === 'CANCELADA') {
                        $updTerminalStmt->execute(['CANCELADA', $nowIso, $nowIso, $idOrden]);
                        $cancelledStopped++;
                    } elseif ($isOverdue) {
                        $updTerminalStmt->execute(['EXPIRED', $nowIso, $nowIso, $idOrden]);
                        $expiredStopped++;
                    } else {
                        $updTouchStmt->execute([$nowIso, $idOrden]);
                    }
                }
            };

            if ($detailFetcherOverride !== null) {
                $usersFn = $usersFetcherOverride ?? static fn (): array => [];
                $processBatch($detailFetcherOverride, $usersFn);
            } else {
                SaePlusClient::withAuthenticatedSession(
                    $config,
                    static function (callable $callControlador) use ($processBatch): void {
                        $processBatch(
                            static fn (string $id): ?array => SaePlusClient::fetchOrderDetailWithCaller($callControlador, $id),
                            static fn (): array => SaePlusClient::fetchSaeUsersMapWithCaller($callControlador)
                        );
                    }
                );
            }
        }

        $activeCount = (int) $pdo->query("SELECT COUNT(*) FROM ordenes_sae_seguimiento WHERE status = 'TRACKING'")->fetchColumn();

        return [
            'trackedAdded' => $trackedAdded,
            'checked' => $checked,
            'finalizedSaved' => $finalizedSaved,
            'cancelledStopped' => $cancelledStopped,
            'expiredStopped' => $expiredStopped,
            'activeTracking' => $activeCount,
        ];
    }

    /**
     * Lists persisted finalized SaePlus orders with filtering and aggregate SLA stats.
     *
     * @param array<string, mixed> $query
     * @return array{data: array<int, array<string, mixed>>, stats: array<string, mixed>}
     */
    public static function list(PDO $pdo, array $query = []): array
    {
        self::ensureTables($pdo);

        $cleanMonth = CatalogRepository::readScalarString($query['month'] ?? null, 'month');
        if ($cleanMonth !== '' && preg_match('/^\d{4}-(0[1-9]|1[0-2])$/', $cleanMonth) !== 1) {
            throw new HttpException(400, 'El parámetro month debe tener formato YYYY-MM', 'INVALID_FILTER');
        }

        $analistaRaw = CatalogRepository::readScalarString($query['analista_id'] ?? null, 'analista_id');
        $parsedAnalistaId = null;
        if ($analistaRaw !== '') {
            if (preg_match('/^\d+$/', $analistaRaw) !== 1 || (int) $analistaRaw <= 0) {
                throw new HttpException(400, 'El parámetro analista_id es inválido', 'INVALID_FILTER');
            }
            $parsedAnalistaId = (int) $analistaRaw;
        }

        $q = CatalogRepository::readScalarString($query['q'] ?? null, 'q');
        $limitRaw = CatalogRepository::readScalarString($query['limit'] ?? null, 'limit');
        $limit = self::DEFAULT_LIMIT;
        if ($limitRaw !== '') {
            if (preg_match('/^\d+$/', $limitRaw) !== 1 || (int) $limitRaw <= 0) {
                throw new HttpException(400, 'El parámetro limit es inválido', 'INVALID_FILTER');
            }
            $limit = min(self::MAX_LIMIT, max(1, (int) $limitRaw));
        }

        $stmt = $pdo->prepare(
            'SELECT o.id, o.descripcion, o.analista_id, o.fecha_registro, a.nombre AS analista_nombre_db '
            . 'FROM ordenes_sae o '
            . 'LEFT JOIN analistas a ON a.id = o.analista_id '
            . 'ORDER BY o.id DESC '
            . 'LIMIT ?'
        );
        $stmt->bindValue(1, $limit, PDO::PARAM_INT);
        $stmt->execute();
        $rawRows = $stmt->fetchAll(PDO::FETCH_ASSOC);

        $activeTracking = 0;
        $expiredTracking = 0;
        $cancelledTracking = 0;
        $segCountsRows = $pdo->query('SELECT status, COUNT(*) AS total FROM ordenes_sae_seguimiento GROUP BY status')->fetchAll(PDO::FETCH_ASSOC);
        foreach ($segCountsRows as $sRow) {
            $st = strtoupper(trim((string) ($sRow['status'] ?? '')));
            $cnt = (int) ($sRow['total'] ?? 0);
            if ($st === 'TRACKING') {
                $activeTracking += $cnt;
            } elseif ($st === 'EXPIRED') {
                $expiredTracking += $cnt;
            } elseif ($st === 'CANCELADA') {
                $cancelledTracking += $cnt;
            }
        }

        $words = array_values(array_filter(explode(' ', self::normalizeMatchText($q))));
        $filtered = [];
        $secondsSum = 0;
        $secondsCount = 0;
        $withinSla = 0;
        $outsideSla = 0;

        foreach ($rawRows as $row) {
            $item = self::parseStoredRow($row);
            if ($cleanMonth !== '') {
                $ref = $item['fechaFinalizacion'] !== ''
                    ? $item['fechaFinalizacion']
                    : ($item['fechaInicio'] !== '' ? $item['fechaInicio'] : $item['fechaRegistro']);
                if (substr($ref, 0, 7) !== $cleanMonth) {
                    continue;
                }
            }
            if ($parsedAnalistaId !== null && $item['analistaId'] !== $parsedAnalistaId) {
                continue;
            }
            if ($words !== []) {
                $haystack = self::normalizeMatchText(implode(' ', [
                    $item['nroOrden'],
                    $item['nroContrato'],
                    $item['cliente'],
                    $item['tipoOrden'],
                    $item['detalleTipoOrden'],
                    $item['grupoTrabajo'],
                    $item['franquicia'],
                    $item['ciudad'],
                    $item['sector'],
                    $item['observacion'],
                    $item['comentarioFinalizacion'],
                    $item['analistaNombre'],
                    $item['loginFinalizacion'],
                ]));
                $allMatched = true;
                foreach ($words as $w) {
                    if (!str_contains($haystack, $w)) {
                        $allMatched = false;
                        break;
                    }
                }
                if (!$allMatched) {
                    continue;
                }
            }

            $secs = $item['tiempoTranscurridoSeg'] !== null
                ? $item['tiempoTranscurridoSeg']
                : ($item['tiempoTranscurridoMin'] !== null ? $item['tiempoTranscurridoMin'] * 60 : null);
            if ($secs !== null) {
                $secondsSum += $secs;
                $secondsCount++;
                if ($secs <= self::SLA_TARGET_SECONDS) {
                    $withinSla++;
                } else {
                    $outsideSla++;
                }
            }
            $filtered[] = $item;
        }

        $avgSeconds = $secondsCount > 0 ? (int) round($secondsSum / $secondsCount) : null;
        $avgMinutes = $secondsCount > 0 ? round(($secondsSum / $secondsCount) / 60, 1) : null;
        $avgTexto = $avgSeconds !== null ? self::formatElapsedDuration($avgSeconds) : null;

        return [
            'data' => $filtered,
            'stats' => [
                'total' => count($filtered),
                'activeTracking' => $activeTracking,
                'expiredTracking' => $expiredTracking,
                'cancelledTracking' => $cancelledTracking,
                'avgMinutes' => $avgMinutes,
                'avgSeconds' => $avgSeconds,
                'avgTexto' => $avgTexto,
                'withinSla' => $withinSla,
                'outsideSla' => $outsideSla,
            ],
        ];
    }

    /**
     * Superadmin-only: permanently deletes a finalized order saved in `ordenes_sae`.
     * The tracking row is kept (detached) so the same order is never saved again.
     *
     * @return array{id: int}
     */
    public static function deleteOrden(PDO $pdo, mixed $id): array
    {
        self::ensureTables($pdo);
        $orderId = CatalogRepository::parseRequiredPositiveId($id, 'El ID de la orden SAE es inválido', 'INVALID_ID');

        $existStmt = $pdo->prepare('SELECT id FROM ordenes_sae WHERE id = :id LIMIT 1');
        $existStmt->bindValue(':id', $orderId, PDO::PARAM_INT);
        $existStmt->execute();
        if ($existStmt->fetch(PDO::FETCH_ASSOC) === false) {
            throw new HttpException(404, 'Orden SAE no encontrada', 'NOT_FOUND');
        }

        $detachStmt = $pdo->prepare('UPDATE ordenes_sae_seguimiento SET ordenes_sae_id = NULL WHERE ordenes_sae_id = :id');
        $detachStmt->bindValue(':id', $orderId, PDO::PARAM_INT);
        $detachStmt->execute();

        $delStmt = $pdo->prepare('DELETE FROM ordenes_sae WHERE id = :id');
        $delStmt->bindValue(':id', $orderId, PDO::PARAM_INT);
        $delStmt->execute();

        return ['id' => $orderId];
    }

    /**
     * @param array<string, mixed> $row
     * @return array<string, mixed>
     */
    private static function parseStoredRow(array $row): array
    {
        $desc = json_decode((string) ($row['descripcion'] ?? '{}'), true);
        if (!is_array($desc)) {
            $desc = [];
        }

        $analistaId = isset($row['analista_id']) && is_numeric($row['analista_id'])
            ? (int) $row['analista_id']
            : null;
        $dbNombre = trim((string) ($row['analista_nombre_db'] ?? ''));
        $descNombre = trim((string) ($desc['analistaNombre'] ?? ''));
        $loginFin = trim((string) ($desc['loginFinalizacion'] ?? ''));
        $tiempoMin = isset($desc['tiempoTranscurridoMin']) && is_numeric($desc['tiempoTranscurridoMin'])
            ? (int) $desc['tiempoTranscurridoMin']
            : null;
        $tiempoSeg = isset($desc['tiempoTranscurridoSeg']) && is_numeric($desc['tiempoTranscurridoSeg'])
            ? max(0, (int) floor((float) $desc['tiempoTranscurridoSeg']))
            : null;
        $tiempoTexto = $tiempoSeg !== null
            ? self::formatElapsedDuration($tiempoSeg)
            : trim((string) ($desc['tiempoTranscurridoTexto'] ?? '—'));

        return [
            'id' => (int) ($row['id'] ?? 0),
            'idOrden' => trim((string) ($desc['idOrden'] ?? '')),
            'nroOrden' => trim((string) ($desc['nroOrden'] ?? '')),
            'nroContrato' => trim((string) ($desc['nroContrato'] ?? '')),
            'cliente' => trim((string) ($desc['cliente'] ?? '')),
            'statusOrden' => trim((string) ($desc['statusOrden'] ?? 'FINALIZADA')),
            'tipoOrden' => trim((string) ($desc['tipoOrden'] ?? '')),
            'detalleTipoOrden' => trim((string) ($desc['detalleTipoOrden'] ?? '')),
            'grupoTrabajo' => trim((string) ($desc['grupoTrabajo'] ?? '')),
            'franquicia' => trim((string) ($desc['franquicia'] ?? '')),
            'ciudad' => trim((string) ($desc['ciudad'] ?? '')),
            'sector' => trim((string) ($desc['sector'] ?? '')),
            'observacion' => trim((string) ($desc['observacion'] ?? '')),
            'comentarioFinalizacion' => trim((string) ($desc['comentarioFinalizacion'] ?? '')),
            'loginEmision' => trim((string) ($desc['loginEmision'] ?? '')),
            'loginImpresion' => trim((string) ($desc['loginImpresion'] ?? '')),
            'loginFinalizacion' => $loginFin,
            'analistaId' => $analistaId,
            'analistaNombre' => $dbNombre !== '' ? $dbNombre : ($descNombre !== '' ? $descNombre : $loginFin),
            'fechaInicio' => trim((string) ($desc['fechaInicio'] ?? '')),
            'horaInicio' => trim((string) ($desc['horaInicio'] ?? '')),
            'inicioIso' => trim((string) ($desc['inicioIso'] ?? '')),
            'fechaFinalizacion' => trim((string) ($desc['fechaFinalizacion'] ?? '')),
            'horaFinalizacion' => trim((string) ($desc['horaFinalizacion'] ?? '')),
            'finalizacionIso' => trim((string) ($desc['finalizacionIso'] ?? '')),
            'tiempoTranscurridoSeg' => $tiempoSeg,
            'tiempoTranscurridoMin' => $tiempoMin,
            'tiempoTranscurridoTexto' => $tiempoTexto,
            'fechaRegistro' => trim((string) ($row['fecha_registro'] ?? '')),
            'descripcion' => $desc,
        ];
    }

    private static function normalizeSearchText(mixed $val): string
    {
        $str = is_scalar($val) ? trim((string) $val) : '';
        if ($str === '') {
            return '';
        }
        $str = strtolower(strtr($str, [
            'Á' => 'a', 'É' => 'e', 'Í' => 'i', 'Ó' => 'o', 'Ú' => 'u', 'Ü' => 'u', 'Ñ' => 'n',
            'á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u', 'ü' => 'u', 'ñ' => 'n',
        ]));
        return preg_replace('/\s+/', ' ', $str) ?? $str;
    }

    private static function normalizeMatchText(string $value): string
    {
        $lower = self::normalizeSearchText($value);
        $clean = preg_replace('/[^a-z0-9\s]/', ' ', $lower) ?? $lower;
        return trim(preg_replace('/\s+/', ' ', $clean) ?? $clean);
    }

    private static function collapseDoubles(string $value): string
    {
        $collapsed = preg_replace('/(.)\1+/', '$1', $value);
        return $collapsed !== null ? $collapsed : $value;
    }

    private static function toTitleCase(string $value): string
    {
        $words = array_values(array_filter(explode(' ', trim(strtolower($value)))));
        return implode(' ', array_map(static fn (string $w): string => ucfirst($w), $words));
    }

    private static function normalizeDateYmd(string $raw): string
    {
        $clean = trim($raw);
        if ($clean === '') {
            return '';
        }
        if (preg_match('/^(\d{2})\/(\d{2})\/(\d{4})(?:[T ].*)?$/', $clean, $m) === 1) {
            return $m[3] . '-' . $m[2] . '-' . $m[1];
        }
        if (preg_match('/^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/', $clean, $m) === 1) {
            return $m[1] . '-' . $m[2] . '-' . $m[3];
        }
        return '';
    }
}
