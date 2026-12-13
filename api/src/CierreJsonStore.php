<?php
declare(strict_types=1);

/**
 * File-backed JSON store for structured shift-closing (cierre de jornada) reports.
 */
final class CierreJsonStore
{
    /**
     * Normalizes DD/MM/YYYY or YYYY-MM-DD dates into canonical YYYY-MM-DD, falling back to createdAt.
     */
    public static function normalizeFechaIso(string $fecha, string $fallbackCreatedAt = ''): string
    {
        $clean = trim($fecha);

        if (preg_match('/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/', $clean, $m) === 1) {
            $day = (int) $m[1];
            $month = (int) $m[2];
            $year = (int) $m[3];
            if (checkdate($month, $day, $year)) {
                return sprintf('%04d-%02d-%02d', $year, $month, $day);
            }
        } elseif (preg_match('/^(\d{4})-(\d{1,2})-(\d{1,2})$/', $clean, $m) === 1) {
            $year = (int) $m[1];
            $month = (int) $m[2];
            $day = (int) $m[3];
            if (checkdate($month, $day, $year)) {
                return sprintf('%04d-%02d-%02d', $year, $month, $day);
            }
        }

        $fallback = trim($fallbackCreatedAt);
        if (preg_match('/^(\d{4})-(\d{2})-(\d{2})/', $fallback, $fm) === 1) {
            $year = (int) $fm[1];
            $month = (int) $fm[2];
            $day = (int) $fm[3];
            if (checkdate($month, $day, $year)) {
                return sprintf('%04d-%02d-%02d', $year, $month, $day);
            }
        }

        return '';
    }

    /**
     * Reads all stored cierre entries from a JSON file, throwing CORRUPT_JSON_STORE if malformed.
     *
     * @return array<int, array<string, mixed>>
     */
    public static function readAll(string $filePath): array
    {
        if (!is_file($filePath)) {
            return [];
        }

        $raw = @file_get_contents($filePath);
        if ($raw === false) {
            throw new HttpException(500, 'No se pudo leer el archivo JSON de cierres', 'JSON_STORE_IO_ERROR');
        }

        if (trim($raw) === '') {
            return [];
        }

        try {
            $decoded = json_decode($raw, true, 512, JSON_THROW_ON_ERROR);
        } catch (JsonException) {
            throw new HttpException(500, 'Archivo JSON de cierres dañado', 'CORRUPT_JSON_STORE');
        }

        if (!is_array($decoded) || !array_key_exists('cierres', $decoded) || !is_array($decoded['cierres'])) {
            throw new HttpException(500, 'Archivo JSON de cierres dañado', 'CORRUPT_JSON_STORE');
        }

        $entries = [];
        foreach ($decoded['cierres'] as $item) {
            if (is_array($item)) {
                $entries[] = self::normalizeEntry($item);
            }
        }

        return self::sortEntriesNewestFirst($entries);
    }

    /**
     * Appends a structured cierre entry under an exclusive file lock and writes the JSON atomically.
     *
     * @param array<string, mixed> $entry
     * @return array<string, mixed>
     */
    public static function append(string $filePath, array $entry, string $timezone = 'America/Caracas'): array
    {
        $dir = dirname($filePath);
        if (!is_dir($dir) && !@mkdir($dir, 0775, true) && !is_dir($dir)) {
            throw new HttpException(500, 'No se pudo crear el directorio de cierres JSON', 'JSON_STORE_IO_ERROR');
        }

        $lockPath = $filePath . '.lock';
        $lockFp = @fopen($lockPath, 'c+');
        if ($lockFp === false) {
            throw new HttpException(500, 'No se pudo bloquear el archivo JSON de cierres', 'JSON_STORE_IO_ERROR');
        }

        try {
            if (!flock($lockFp, LOCK_EX)) {
                throw new HttpException(500, 'No se pudo adquirir el bloqueo del archivo JSON de cierres', 'JSON_STORE_IO_ERROR');
            }

            $entries = self::readAll($filePath);
            $normalized = self::normalizeEntry($entry);
            array_unshift($entries, $normalized);
            $entries = self::sortEntriesNewestFirst($entries);

            $tz = new DateTimeZone($timezone !== '' ? $timezone : 'America/Caracas');
            $updatedAt = (new DateTimeImmutable('now', $tz))->format('Y-m-d H:i:s');

            $payload = [
                'version' => 1,
                'updatedAt' => $updatedAt,
                'cierres' => array_values($entries),
            ];

            $encoded = json_encode(
                $payload,
                JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE
            );
            if ($encoded === false) {
                throw new HttpException(500, 'No se pudo serializar el historial JSON de cierres', 'JSON_STORE_IO_ERROR');
            }

            $tmpPath = $filePath . '.tmp.' . bin2hex(random_bytes(4));
            $written = @file_put_contents($tmpPath, $encoded . PHP_EOL, LOCK_EX);
            if ($written === false) {
                throw new HttpException(500, 'No se pudo escribir el archivo JSON de cierres', 'JSON_STORE_IO_ERROR');
            }

            if (!@rename($tmpPath, $filePath)) {
                $fallbackWrite = @file_put_contents($filePath, $encoded . PHP_EOL, LOCK_EX);
                @unlink($tmpPath);
                if ($fallbackWrite === false) {
                    throw new HttpException(500, 'No se pudo actualizar el archivo JSON de cierres', 'JSON_STORE_IO_ERROR');
                }
            }

            return $normalized;
        } finally {
            @flock($lockFp, LOCK_UN);
            @fclose($lockFp);
        }
    }

    /**
     * Sorts cierre entries newest-first by createdAt, fechaIso, and id.
     *
     * @param array<int, array<string, mixed>> $entries
     * @return array<int, array<string, mixed>>
     */
    public static function sortEntriesNewestFirst(array $entries): array
    {
        usort($entries, static function (array $a, array $b): int {
            $ca = (string) ($a['createdAt'] ?? '');
            $cb = (string) ($b['createdAt'] ?? '');
            if ($ca !== $cb) {
                return strcmp($cb, $ca);
            }

            $fa = (string) ($a['fechaIso'] ?? '');
            $fb = (string) ($b['fechaIso'] ?? '');
            if ($fa !== $fb) {
                return strcmp($fb, $fa);
            }

            $ha = (string) ($a['hora'] ?? '');
            $hb = (string) ($b['hora'] ?? '');
            if ($ha !== $hb) {
                return strcmp($hb, $ha);
            }

            return strcmp((string) ($b['id'] ?? ''), (string) ($a['id'] ?? ''));
        });

        return array_values($entries);
    }

    /**
     * Normalizes a single stored cierre entry to a consistent shape.
     *
     * @param array<string, mixed> $item
     * @return array<string, mixed>
     */
    private static function normalizeEntry(array $item): array
    {
        $fecha = (string) ($item['fecha'] ?? '');
        $createdAt = (string) ($item['createdAt'] ?? '');
        $fechaIso = (string) ($item['fechaIso'] ?? '');
        if ($fechaIso === '') {
            $fechaIso = self::normalizeFechaIso($fecha, $createdAt);
        }

        $eventos = is_array($item['eventos'] ?? null) ? array_values($item['eventos']) : [];
        $resumenRaw = is_array($item['resumen'] ?? null) ? $item['resumen'] : [];
        $activos = 0;
        $finalizados = 0;
        foreach ($eventos as $ev) {
            if (!is_array($ev)) {
                continue;
            }
            if (strtoupper((string) ($ev['estado'] ?? '')) === 'FINALIZACION') {
                $finalizados += 1;
            } else {
                $activos += 1;
            }
        }

        $dbId = $item['dbId'] ?? null;
        $normalizedDbId = ($dbId !== null && $dbId !== '' && is_numeric($dbId)) ? (int) $dbId : null;
        $analistaId = $item['analistaId'] ?? null;
        $normalizedAnalistaId = ($analistaId !== null && $analistaId !== '' && is_numeric($analistaId))
            ? (int) $analistaId
            : null;

        return [
            'id' => $item['id'] ?? '',
            'dbId' => $normalizedDbId,
            'turno' => (string) ($item['turno'] ?? ''),
            'fecha' => $fecha,
            'fechaIso' => $fechaIso,
            'hora' => (string) ($item['hora'] ?? ''),
            'analistaId' => $normalizedAnalistaId,
            'analistaNombre' => (string) ($item['analistaNombre'] ?? ''),
            'proveedor' => (string) ($item['proveedor'] ?? ''),
            'antenas' => (string) ($item['antenas'] ?? ''),
            'adicional' => (string) ($item['adicional'] ?? ''),
            'eventos' => $eventos,
            'resumen' => [
                'totalEventos' => isset($resumenRaw['totalEventos']) ? (int) $resumenRaw['totalEventos'] : count($eventos),
                'activos' => isset($resumenRaw['activos']) ? (int) $resumenRaw['activos'] : $activos,
                'finalizados' => isset($resumenRaw['finalizados']) ? (int) $resumenRaw['finalizados'] : $finalizados,
            ],
            'mensajeCompleto' => (string) ($item['mensajeCompleto'] ?? ''),
            'createdAt' => $createdAt,
        ];
    }
}
