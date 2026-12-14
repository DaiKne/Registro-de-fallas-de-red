<?php
declare(strict_types=1);

/**
 * Read-only HTTP adapter for SaePlus (Operaciones -> Órdenes Técnicas -> Asignar/Imprimir Orden).
 */
final class SaePlusClient
{
    private const DEFAULT_BASE_URL = 'https://fibextelecom.saeplus.com';
    private const DEFAULT_EMPRESA = 'wave';
    private const DEFAULT_TIMEOUT_SECONDS = 20;
    private const DEFAULT_MAX_LENGTH = 500;
    private const EXPIRED_THRESHOLD_MINUTES = 15;
    private const MAX_ENRICH_PER_FETCH = 25;
    private const FUTURE_CLOCK_SKEW_TOLERANCE_MS = 300000;

    /** @var array<string, array{code: string, label: string}> */
    private const SLA_COLOR_MAP = [
        '#A9D86E' => ['code' => 'ok', 'label' => 'Con tiempo'],
        '#FCB322' => ['code' => 'ok', 'label' => 'Con tiempo'],
        '#FF6C60' => ['code' => 'danger', 'label' => 'Vencida'],
    ];

    /**
     * @return array{code: string, label: string}
     */
    public static function parseSlaFromColor(mixed $colorHtml): array
    {
        $raw = is_scalar($colorHtml) ? trim((string) $colorHtml) : '';
        if ($raw === '') {
            return ['code' => 'unknown', 'label' => 'Sin indicador'];
        }
        if (preg_match('/color\s*:\s*(#[0-9a-f]{6})\b/i', $raw, $matches) !== 1) {
            return ['code' => 'unknown', 'label' => 'Sin indicador'];
        }
        $hex = strtoupper($matches[1]);
        return self::SLA_COLOR_MAP[$hex] ?? ['code' => 'unknown', 'label' => 'Sin indicador'];
    }

    private static function parseElapsedMinutesFromText(string $raw): ?float
    {
        $clean = strtolower(trim($raw));
        if ($clean === '') {
            return null;
        }
        $clean = strtr($clean, [
            'á' => 'a',
            'é' => 'e',
            'í' => 'i',
            'ó' => 'o',
            'ú' => 'u',
            'ü' => 'u',
        ]);

        if (preg_match('/^(\d{1,3}):(\d{2})(?::(\d{2}))?$/', $clean, $hhmm) === 1) {
            $hours = (int) $hhmm[1];
            $minutes = (int) $hhmm[2];
            $seconds = isset($hhmm[3]) ? (int) $hhmm[3] : 0;
            return $hours * 60 + $minutes + ($seconds / 60);
        }

        if (preg_match_all('/(\d+(?:[.,]\d+)?)\s*(sem(?:ana)?s?|d(?:ia)?s?|h(?:oras?)?|min(?:utos?)?|m|seg(?:undos?)?)(?![a-z])/', $clean, $matches, PREG_SET_ORDER) > 0) {
            $total = 0.0;
            foreach ($matches as $m) {
                $value = (float) str_replace(',', '.', $m[1]);
                $unit = $m[2];
                if (str_starts_with($unit, 'sem')) {
                    $total += $value * 10080;
                } elseif (str_starts_with($unit, 'd')) {
                    $total += $value * 1440;
                } elseif (str_starts_with($unit, 'h')) {
                    $total += $value * 60;
                } elseif (str_starts_with($unit, 'min') || $unit === 'm') {
                    $total += $value;
                } elseif (str_starts_with($unit, 'seg')) {
                    $total += $value / 60;
                }
            }
            return $total;
        }

        if (preg_match('/^\d+(?:[.,]\d+)?$/', $clean) === 1) {
            return (float) str_replace(',', '.', $clean);
        }

        return null;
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

    /**
     * @return array{year: int, month: int, day: int}|null
     */
    private static function parseDateParts(string $rawDate): ?array
    {
        $clean = trim($rawDate);
        if ($clean === '') {
            return null;
        }
        if (preg_match('/^(\d{2})\/(\d{2})\/(\d{4})$/', $clean, $m) === 1) {
            $day = (int) $m[1];
            $month = (int) $m[2];
            $year = (int) $m[3];
        } elseif (preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $clean, $m) === 1) {
            $year = (int) $m[1];
            $month = (int) $m[2];
            $day = (int) $m[3];
        } else {
            return null;
        }

        if (!checkdate($month, $day, $year)) {
            return null;
        }
        return ['year' => $year, 'month' => $month, 'day' => $day];
    }

    /**
     * @return array{hour: int, minute: int, second: int}|null
     */
    private static function parseTimeParts(string $rawTime): ?array
    {
        $clean = trim($rawTime);
        if ($clean === '') {
            return null;
        }
        if (preg_match('/^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:\s*([AaPp])\.?\s*[Mm]\.?)?$/', $clean, $m) !== 1) {
            return null;
        }

        $hour = (int) $m[1];
        $minute = (int) $m[2];
        $second = isset($m[3]) && $m[3] !== '' ? (int) $m[3] : 0;
        $meridiem = isset($m[4]) ? strtoupper($m[4]) : '';

        if ($meridiem !== '') {
            if ($hour < 1 || $hour > 12) {
                return null;
            }
            if ($meridiem === 'A') {
                $hour = $hour === 12 ? 0 : $hour;
            } else {
                $hour = $hour === 12 ? 12 : $hour + 12;
            }
        } elseif ($hour < 0 || $hour > 23) {
            return null;
        }

        if ($minute < 0 || $minute > 59 || $second < 0 || $second > 59) {
            return null;
        }

        return ['hour' => $hour, 'minute' => $minute, 'second' => $second];
    }

    /**
     * Parses an order's creation date and time (America/Caracas, UTC-4) into epoch ms, ISO UTC, and HH:MM:SS.
     *
     * @return array{createdAtMs: int, createdAtIso: string, horaOrden: string}|null
     */
    public static function parseOrderCreationTimestamp(string $fechaOrden, string $horaOrden = ''): ?array
    {
        $dateRaw = trim($fechaOrden);
        if ($dateRaw === '') {
            return null;
        }

        $dateParts = null;
        $timeParts = null;

        if (preg_match('/^(\d{2}\/\d{2}\/\d{4})[T ](\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:\s*[AaPp]\.?\s*[Mm]\.?)?)$/', $dateRaw, $m) === 1) {
            $dateParts = self::parseDateParts($m[1]);
            $timeParts = self::parseTimeParts($m[2]);
        } elseif (preg_match('/^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:\s*[AaPp]\.?\s*[Mm]\.?)?)$/', $dateRaw, $m) === 1) {
            $dateParts = self::parseDateParts($m[1]);
            $timeParts = self::parseTimeParts($m[2]);
        } else {
            $dateParts = self::parseDateParts($dateRaw);
            $timeParts = self::parseTimeParts($horaOrden);
        }

        if ($dateParts === null || $timeParts === null) {
            return null;
        }

        $utcSeconds = gmmktime(
            $timeParts['hour'],
            $timeParts['minute'],
            $timeParts['second'],
            $dateParts['month'],
            $dateParts['day'],
            $dateParts['year']
        );
        if ($utcSeconds === false) {
            return null;
        }

        $createdAtMs = ($utcSeconds + (4 * 3600)) * 1000;
        $createdAtIso = gmdate('Y-m-d\TH:i:s.000\Z', (int) floor($createdAtMs / 1000));
        $horaFormatted = sprintf('%02d:%02d:%02d', $timeParts['hour'], $timeParts['minute'], $timeParts['second']);

        return [
            'createdAtMs' => $createdAtMs,
            'createdAtIso' => $createdAtIso,
            'horaOrden' => $horaFormatted,
        ];
    }

    private static function computeElapsedMinutesFromTimestamp(int $createdAtMs, int $nowMs): ?int
    {
        $diffMs = $nowMs - $createdAtMs;
        if ($diffMs >= 0) {
            return (int) floor($diffMs / 60000);
        }
        if ($diffMs >= -self::FUTURE_CLOCK_SKEW_TOLERANCE_MS) {
            return 0;
        }
        return null;
    }

    /**
     * @param array<string, mixed> $raw
     */
    private static function isNocRelevantRawRow(array $raw): bool
    {
        $group = self::normalizeSearchText($raw['nombre_grupo'] ?? '');
        if ($group !== '') {
            foreach (['operaciones', 'soporte noc'] as $excluded) {
                $pattern = '/(?:^|[\s\-–—.\/(])' . preg_quote($excluded, '/') . '(?:$|[\s\-–—.\/)])/';
                if (preg_match($pattern, $group) === 1) {
                    return false;
                }
            }
        }

        $obs = self::normalizeSearchText($raw['detalle_orden'] ?? '');
        $tipo = self::normalizeSearchText($raw['nombre_tipo_orden'] ?? '');
        $detalle = self::normalizeSearchText($raw['nombre_det_orden'] ?? '');
        if (
            str_contains($obs, 'soporte noc') ||
            str_contains($tipo, 'soporte noc') ||
            str_contains($detalle, 'soporte noc')
        ) {
            return false;
        }

        if ($group !== '') {
            foreach (['revisiones noc', 'soporte nivel 1', 'soporte nivel 2'] as $allowed) {
                $pattern = '/(?:^|[\s\-–—.\/(])' . preg_quote($allowed, '/') . '(?:$|[\s\-–—.\/)])/';
                if (preg_match($pattern, $group) === 1) {
                    return true;
                }
            }
        }

        return $obs !== '' && str_contains($obs, 'soporte l1 y l2 (noc)');
    }

    /**
     * @param array<string, mixed> $raw
     * @return array<string, mixed>
     */
    public static function normalizeOrder(array $raw, ?int $nowMs = null): array
    {
        $sla = self::parseSlaFromColor($raw['color'] ?? null);
        $clean = static function (string $key) use ($raw): string {
            $val = $raw[$key] ?? '';
            return is_scalar($val) ? trim((string) $val) : '';
        };

        $resolvedNowMs = $nowMs ?? (int) round(microtime(true) * 1000);
        $rawHora = $clean('hora_emi');
        if ($rawHora === '') {
            $rawHora = $clean('hora_orden');
        }
        if ($rawHora === '') {
            $rawHora = $clean('hora_creacion');
        }

        $creation = self::parseOrderCreationTimestamp($clean('fecha_orden'), $rawHora);
        $fromCreation = $creation !== null
            ? self::computeElapsedMinutesFromTimestamp($creation['createdAtMs'], $resolvedNowMs)
            : null;

        $rawElapsed = $clean('tiempo_transcurrido');
        if ($fromCreation !== null) {
            $tiempoTranscurrido = $fromCreation . ' min';
            $sla = $fromCreation >= self::EXPIRED_THRESHOLD_MINUTES
                ? ['code' => 'danger', 'label' => 'Vencida']
                : ['code' => 'ok', 'label' => 'Con tiempo'];
        } else {
            $parsedMinutes = self::parseElapsedMinutesFromText($rawElapsed);
            if ($parsedMinutes !== null) {
                $wholeMinutes = max(0, (int) floor($parsedMinutes));
                $tiempoTranscurrido = $wholeMinutes . ' min';
                $sla = $wholeMinutes >= self::EXPIRED_THRESHOLD_MINUTES
                    ? ['code' => 'danger', 'label' => 'Vencida']
                    : ['code' => 'ok', 'label' => 'Con tiempo'];
            } else {
                $tiempoTranscurrido = $rawElapsed;
            }
        }

        return [
            'idOrden' => $clean('id_orden'),
            'nroOrden' => $clean('nro_orden'),
            'nroContrato' => $clean('nro_contrato'),
            'cliente' => $clean('cliente'),
            'statusOrden' => $clean('status_orden'),
            'tipoOrden' => $clean('nombre_tipo_orden'),
            'detalleTipoOrden' => $clean('nombre_det_orden'),
            'fechaOrden' => $clean('fecha_orden'),
            'horaOrden' => $creation !== null ? $creation['horaOrden'] : '',
            'createdAt' => $creation !== null ? $creation['createdAtIso'] : '',
            'fechaCompromiso' => $clean('fecha_compromiso'),
            'observacion' => $clean('detalle_orden'),
            'franquicia' => $clean('nombre_franq'),
            'ciudad' => $clean('nombre_ciudad'),
            'sector' => $clean('nombre_sector'),
            'grupoTrabajo' => $clean('nombre_grupo'),
            'razon' => $clean('nombre_razon'),
            'tiempoAtencion' => $clean('tiempo_atencion'),
            'tiempoTranscurrido' => $tiempoTranscurrido,
            'sla' => $sla['code'],
            'slaLabel' => $sla['label'],
            'hasRejections' => strtolower($clean('histrech')) === 't',
        ];
    }

    private static function stripFractionalSeconds(string $rawTime): string
    {
        $clean = trim($rawTime);
        if ($clean === '') {
            return '';
        }
        $replaced = preg_replace('/^(\d{1,2}:\d{2}:\d{2})\.\d+(.*)$/', '$1$2', $clean);
        return $replaced !== null ? $replaced : $clean;
    }

    /**
     * Normalizes a raw SaePlus order detail record from `ordenes_tecnicos.buscar_id_ordenes_tecnicos`.
     *
     * @param array<string, mixed> $raw
     * @return array<string, string>
     */
    public static function normalizeOrderDetail(array $raw): array
    {
        $clean = static fn (mixed $v): string => is_scalar($v) ? trim((string) $v) : '';
        $nombre = $clean($raw['nombrecli'] ?? '');
        $apellido = $clean($raw['apellidocli'] ?? '');
        $cliente = trim($nombre . ($nombre !== '' && $apellido !== '' ? ' ' : '') . $apellido);
        if ($cliente === '') {
            $cliente = $clean($raw['cliente'] ?? '');
        }
        $fechaFinal = $clean($raw['fecha_final'] ?? '');
        if ($fechaFinal === '') {
            $fechaFinal = $clean($raw['fecha_cierre'] ?? '');
        }

        $horaEmiRaw = $clean($raw['hora_emi'] ?? $raw['hora_orden'] ?? $raw['hora_creacion'] ?? '');

        return [
            'idOrden' => $clean($raw['id_orden'] ?? ''),
            'nroOrden' => $clean($raw['nro_orden'] ?? ''),
            'nroContrato' => $clean($raw['nro_contrato'] ?? ''),
            'cliente' => $cliente,
            'statusOrden' => strtoupper($clean($raw['status_orden'] ?? '')),
            'tipoOrden' => $clean($raw['nombre_tipo_orden'] ?? ''),
            'detalleTipoOrden' => $clean($raw['nombre_det_orden'] ?? ''),
            'grupoTrabajo' => $clean($raw['nombre_grupo'] ?? ''),
            'franquicia' => $clean($raw['nombre_franq'] ?? ''),
            'ciudad' => $clean($raw['nombre_ciudad'] ?? ''),
            'sector' => $clean($raw['nombre_sector'] ?? ''),
            'observacion' => $clean($raw['detalle_orden'] ?? ''),
            'comentarioFinalizacion' => $clean($raw['comentario_orden'] ?? ''),
            'fechaOrden' => $clean($raw['fecha_orden'] ?? ''),
            'horaEmi' => self::stripFractionalSeconds($horaEmiRaw),
            'fechaFinal' => $fechaFinal,
            'horaFin' => self::stripFractionalSeconds($clean($raw['hora_fin'] ?? '')),
            'fechaCanc' => $clean($raw['fecha_canc'] ?? ''),
            'loginEmi' => strtoupper($clean($raw['login_emi'] ?? '')),
            'loginImp' => strtoupper($clean($raw['login_imp'] ?? '')),
            'loginFin' => strtoupper($clean($raw['login_fin'] ?? '')),
        ];
    }

    /**
     * Runs a callback with an authenticated SaePlus session and cleans up the session afterwards.
     *
     * @template T
     * @param array<string, mixed> $config
     * @param callable(callable(string, string, mixed): array<string, mixed>, callable(string, string=, array<string, mixed>=): string, callable(string): array<string, mixed>): T $callback
     * @return T
     */
    public static function withAuthenticatedSession(array $config, callable $callback): mixed
    {
        $baseUrl = rtrim(trim((string) ($config['sae_base_url'] ?? self::DEFAULT_BASE_URL)), '/');
        if ($baseUrl === '') {
            $baseUrl = self::DEFAULT_BASE_URL;
        }
        $empresa = trim((string) ($config['sae_empresa'] ?? self::DEFAULT_EMPRESA));
        if ($empresa === '') {
            $empresa = self::DEFAULT_EMPRESA;
        }
        $user = trim((string) ($config['sae_user'] ?? ''));
        $password = (string) ($config['sae_password'] ?? '');

        if ($user === '' || $password === '') {
            throw new HttpException(
                503,
                'Credenciales de SaePlus no configuradas en el servidor',
                'SAE_NOT_CONFIGURED'
            );
        }

        if (!function_exists('curl_init')) {
            throw new HttpException(
                500,
                'La extensión cURL de PHP es obligatoria para consultar SaePlus',
                'SAE_CURL_UNAVAILABLE'
            );
        }

        $ch = curl_init();
        if ($ch === false) {
            throw new HttpException(500, 'No se pudo inicializar el cliente HTTP', 'SAE_UPSTREAM_ERROR');
        }

        $cookies = [];
        $loggedIn = false;

        $request = static function (string $path, string $method = 'GET', array $form = []) use ($ch, $baseUrl, &$cookies): string {
            $headers = ['Referer: ' . $baseUrl . '/'];
            if ($cookies !== []) {
                $pairs = [];
                foreach ($cookies as $k => $v) {
                    $pairs[] = $k . '=' . $v;
                }
                $headers[] = 'Cookie: ' . implode('; ', $pairs);
            }

            curl_reset($ch);
            curl_setopt_array($ch, [
                CURLOPT_URL => $baseUrl . $path,
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_TIMEOUT => self::DEFAULT_TIMEOUT_SECONDS,
                CURLOPT_CONNECTTIMEOUT => 10,
                CURLOPT_FOLLOWLOCATION => false,
                CURLOPT_HEADERFUNCTION => static function ($curl, string $headerLine) use (&$cookies): int {
                    unset($curl);
                    if (stripos($headerLine, 'Set-Cookie:') === 0) {
                        $raw = trim(substr($headerLine, strlen('Set-Cookie:')));
                        $parts = explode(';', $raw, 2);
                        $pair = $parts[0] ?? '';
                        $eqPos = strpos($pair, '=');
                        if ($eqPos !== false) {
                            $name = trim(substr($pair, 0, $eqPos));
                            $value = trim(substr($pair, $eqPos + 1));
                            if ($name !== '') {
                                $cookies[$name] = $value;
                            }
                        }
                    }
                    return strlen($headerLine);
                },
            ]);

            if ($method === 'POST') {
                $headers[] = 'Content-Type: application/x-www-form-urlencoded; charset=UTF-8';
                $headers[] = 'X-Requested-With: XMLHttpRequest';
                if (isset($cookies['XSRF-TOKEN'])) {
                    $headers[] = 'X-CSRF-Token: ' . $cookies['XSRF-TOKEN'];
                }
                curl_setopt($ch, CURLOPT_POST, true);
                curl_setopt($ch, CURLOPT_POSTFIELDS, http_build_query($form));
            }

            curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
            $result = curl_exec($ch);
            if ($result === false) {
                $errno = curl_errno($ch);
                if ($errno === CURLE_OPERATION_TIMEDOUT) {
                    throw new HttpException(504, 'Tiempo de espera agotado al consultar SaePlus', 'SAE_UPSTREAM_ERROR');
                }
                throw new HttpException(502, 'Error de conexión con SaePlus', 'SAE_UPSTREAM_ERROR');
            }

            $statusCode = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
            if ($statusCode < 200 || $statusCode >= 300) {
                throw new HttpException(502, 'SaePlus no está disponible en este momento', 'SAE_UPSTREAM_ERROR');
            }

            return (string) $result;
        };

        $decodeJson = static function (string $raw): array {
            try {
                $decoded = json_decode($raw, true, 512, JSON_THROW_ON_ERROR);
            } catch (JsonException) {
                throw new HttpException(502, 'SaePlus devolvió una respuesta inesperada', 'SAE_CONTRACT_ERROR');
            }
            if (!is_array($decoded)) {
                throw new HttpException(502, 'SaePlus devolvió una respuesta inesperada', 'SAE_CONTRACT_ERROR');
            }
            return $decoded;
        };

        $callControlador = static function (string $clase, string $accion, mixed $datos) use ($request, $decodeJson): array {
            $payload = json_encode([[
                'clase' => $clase,
                'accion' => $accion,
                'datos' => $datos,
            ]], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            return $decodeJson($request('/controlador.php', 'POST', [
                'parametros' => $payload === false ? '[]' : $payload,
            ]));
        };

        try {
            $request('/', 'GET');
            if (empty($cookies['PHPSESSID'])) {
                throw new HttpException(502, 'SaePlus no devolvió cookie de sesión', 'SAE_CONTRACT_ERROR');
            }
            $request('/Seguridad/cargador.php', 'POST', [
                'data[accion]' => 'cargar_formulario',
                'data[form]' => 'login',
            ]);

            $md5Pass = md5($password);
            $sha1Md5Pass = sha1($md5Pass);

            $loginRes = $callControlador('Seguridad', 'iniciar_sesion', [
                'login' => strtoupper($user),
                'remember_usuario' => 'NO',
                'remember_password' => 'NO',
                'empresa' => $empresa,
                'pass_key' => $sha1Md5Pass,
                'v_key' => '',
                'hab_dos_pasos' => false,
                'code_pass' => '',
                'key_to_sms' => $md5Pass,
                'pass_key2' => '',
                'csrf_token' => $cookies['XSRF-TOKEN'] ?? '',
            ]);

            if (empty($loginRes['success']) || empty($cookies['id_dispositivo'])) {
                throw new HttpException(
                    502,
                    'No se pudo autenticar en SaePlus con las credenciales configuradas',
                    'SAE_AUTH_ERROR'
                );
            }
            $loggedIn = true;

            return $callback($callControlador, $request, $decodeJson);
        } finally {
            if ($loggedIn) {
                try {
                    $callControlador('Seguridad', 'destruir_sesion', new stdClass());
                } catch (Throwable) {
                    // Best-effort session cleanup
                }
            }
            curl_close($ch);
        }
    }

    /**
     * Fetches a single normalized order detail record inside an already-authenticated session.
     *
     * @param callable(string, string, mixed): array<string, mixed> $callControlador
     * @return array<string, string>|null
     */
    public static function fetchOrderDetailWithCaller(callable $callControlador, string $idOrden): ?array
    {
        $cleanId = trim($idOrden);
        if ($cleanId === '') {
            return null;
        }
        $res = $callControlador('ordenes_tecnicos', 'buscar_id_ordenes_tecnicos', ['id_orden' => $cleanId]);
        if (empty($res['success'])) {
            throw new HttpException(502, 'Error al consultar detalle de orden en SaePlus', 'SAE_CONTRACT_ERROR');
        }
        $row = is_array($res['retorno'] ?? null) ? ($res['retorno'][0] ?? null) : null;
        return is_array($row) ? self::normalizeOrderDetail($row) : null;
    }

    /**
     * Fetches the SaePlus users map keyed by uppercase login inside an authenticated session.
     *
     * @param callable(string, string, mixed): array<string, mixed> $callControlador
     * @return array<string, array{login: string, nombre: string, apellido: string, fullName: string}>
     */
    public static function fetchSaeUsersMapWithCaller(callable $callControlador): array
    {
        $res = $callControlador('filtro', 'verUsuarios', null);
        if (empty($res['success']) || !is_array($res['retorno'] ?? null)) {
            throw new HttpException(502, 'Error al consultar usuarios de SaePlus', 'SAE_CONTRACT_ERROR');
        }
        $map = [];
        foreach ($res['retorno'] as $item) {
            if (!is_array($item)) {
                continue;
            }
            $login = strtoupper(trim((string) ($item['login'] ?? '')));
            if ($login === '') {
                continue;
            }
            $nombre = trim((string) ($item['nombre'] ?? ''));
            $apellido = trim((string) ($item['apellido'] ?? ''));
            $fullName = trim($nombre . ($nombre !== '' && $apellido !== '' ? ' ' : '') . $apellido);
            $map[$login] = [
                'login' => $login,
                'nombre' => $nombre,
                'apellido' => $apellido,
                'fullName' => $fullName,
            ];
        }
        return $map;
    }

    /**
     * Fetches a single order detail record by id_orden in read-only mode.
     *
     * @param array<string, mixed> $config
     * @return array<string, string>|null
     */
    public static function fetchOrderDetailById(array $config, string $idOrden): ?array
    {
        return self::withAuthenticatedSession(
            $config,
            static fn (callable $callControlador): ?array => self::fetchOrderDetailWithCaller($callControlador, $idOrden)
        );
    }

    /**
     * Fetches all SaePlus users keyed by uppercase login.
     *
     * @param array<string, mixed> $config
     * @return array<string, array{login: string, nombre: string, apellido: string, fullName: string}>
     */
    public static function fetchSaeUsersMap(array $config): array
    {
        return self::withAuthenticatedSession(
            $config,
            static fn (callable $callControlador): array => self::fetchSaeUsersMapWithCaller($callControlador)
        );
    }

    /**
     * Fetches the read-only Asignar/Imprimir Orden list from SaePlus.
     *
     * @param array<string, mixed> $config
     * @return array{
     *   orders: array<int, array<string, mixed>>,
     *   totalCount: int,
     *   returnedCount: int,
     *   truncated: bool,
     *   fetchedAt: string,
     *   fromCache: bool
     * }
     */
    public static function fetchAsignarImprimirOrdenes(array $config, bool $forceRefresh = false): array
    {
        unset($forceRefresh);

        return self::withAuthenticatedSession($config, static function (callable $callControlador, callable $request, callable $decodeJson): array {
            $camposRes = $callControlador('ordenes_tecnicos', 'cargar_campos_listado', [
                'reporte' => 'ASIGNAR_IMPRIMIR_ORDEN',
            ]);

            if (empty($camposRes['success']) || !is_array($camposRes['retorno'] ?? null)) {
                throw new HttpException(502, 'Error al consultar columnas de SaePlus', 'SAE_CONTRACT_ERROR');
            }

            $datosTablaC = [];
            foreach ($camposRes['retorno'] as $col) {
                if (!is_array($col)) {
                    continue;
                }
                if (($col['mostrar'] ?? '') === 't' && !empty($col['data'])) {
                    $entry = [
                        'data' => (string) $col['data'],
                        'sql' => $col['sql'] ?? '',
                    ];
                    if (isset($col['tabla_campo']) || isset($col['tabla'])) {
                        $entry['tabla'] = $col['tabla_campo'] ?? $col['tabla'];
                    }
                    $datosTablaC[] = $entry;
                }
            }

            $dtPayload = json_encode([
                'clase' => 'ordenes_tecnicos',
                'accion' => 'LitsdoAsiganrImprimirOrden_new',
                'tipo_fecha' => 'ORDEN',
                'desde' => '',
                'hasta' => '',
                'id_tipo_orden' => '',
                'id_det_orden' => '',
                'id_gt' => '',
                'id_franq' => '',
                'id_ciudad' => '',
                'id_sector' => '',
                'observacion' => '',
                'nro_orden' => '',
                'id_contrato' => '',
                'datos_tabla_c' => $datosTablaC,
                'draw' => 1,
                'start' => 0,
                'length' => self::DEFAULT_MAX_LENGTH,
                'search' => ['value' => '', 'regex' => false],
                'order' => [],
                'columns' => [],
            ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);

            $dtRes = $decodeJson($request('/controlador_datatable.php', 'POST', [
                'datos' => $dtPayload === false ? '{}' : $dtPayload,
            ]));

            $hasDatatableError =
                (($dtRes['success'] ?? true) === false) ||
                (($dtRes['retorno'] ?? null) === false) ||
                (isset($dtRes['error']) && is_string($dtRes['error']) && trim($dtRes['error']) !== '');

            if ($hasDatatableError || !isset($dtRes['data']) || !is_array($dtRes['data'])) {
                throw new HttpException(502, 'SaePlus devolvió un listado inválido de órdenes', 'SAE_CONTRACT_ERROR');
            }

            $rawRows = [];
            $candidateIndices = [];
            foreach ($dtRes['data'] as $row) {
                if (!is_array($row)) {
                    continue;
                }
                $idx = count($rawRows);
                $rawRows[] = $row;

                $inlineHora = trim((string) ($row['hora_emi'] ?? $row['hora_orden'] ?? $row['hora_creacion'] ?? ''));
                $fechaRaw = trim((string) ($row['fecha_orden'] ?? ''));
                if (self::parseOrderCreationTimestamp($fechaRaw, $inlineHora) !== null) {
                    continue;
                }

                $idOrden = trim((string) ($row['id_orden'] ?? ''));
                if ($idOrden !== '' && self::isNocRelevantRawRow($row)) {
                    $candidateIndices[] = $idx;
                }
            }

            if ($candidateIndices !== []) {
                usort($candidateIndices, static function (int $a, int $b) use ($rawRows): int {
                    $da = self::parseDateParts((string) ($rawRows[$a]['fecha_orden'] ?? ''));
                    $db = self::parseDateParts((string) ($rawRows[$b]['fecha_orden'] ?? ''));
                    $ta = $da !== null ? (int) gmmktime(0, 0, 0, $da['month'], $da['day'], $da['year']) : PHP_INT_MIN;
                    $tb = $db !== null ? (int) gmmktime(0, 0, 0, $db['month'], $db['day'], $db['year']) : PHP_INT_MIN;
                    return $tb <=> $ta;
                });

                $toEnrich = array_slice($candidateIndices, 0, self::MAX_ENRICH_PER_FETCH);
                foreach ($toEnrich as $idx) {
                    $idOrden = trim((string) ($rawRows[$idx]['id_orden'] ?? ''));
                    if ($idOrden === '') {
                        continue;
                    }
                    try {
                        $detailRes = $callControlador('ordenes_tecnicos', 'buscar_id_ordenes_tecnicos', [
                            'id_orden' => $idOrden,
                        ]);
                        if (!empty($detailRes['success']) && is_array($detailRes['retorno'] ?? null) && isset($detailRes['retorno'][0]) && is_array($detailRes['retorno'][0])) {
                            $detail = $detailRes['retorno'][0];
                            $horaEmi = trim((string) ($detail['hora_emi'] ?? $detail['hora_orden'] ?? ''));
                            if ($horaEmi !== '') {
                                $rawRows[$idx]['hora_emi'] = $horaEmi;
                                if (trim((string) ($rawRows[$idx]['fecha_orden'] ?? '')) === '' && !empty($detail['fecha_orden'])) {
                                    $rawRows[$idx]['fecha_orden'] = trim((string) $detail['fecha_orden']);
                                }
                            }
                        }
                    } catch (Throwable) {
                        // Best-effort creation-time enrichment
                    }
                }
            }

            $queryNowMs = (int) round(microtime(true) * 1000);
            $orders = [];
            foreach ($rawRows as $row) {
                $orders[] = self::normalizeOrder($row, $queryNowMs);
            }

            $returnedCount = count($orders);
            $rawTotal = (int) ($dtRes['recordsTotal'] ?? 0);
            $rawFiltered = (int) ($dtRes['recordsFiltered'] ?? 0);
            $totalCount = max($returnedCount, $rawTotal, $rawFiltered);
            $queryIso = gmdate('c', (int) floor($queryNowMs / 1000));

            return [
                'orders' => $orders,
                'totalCount' => $totalCount,
                'returnedCount' => $returnedCount,
                'truncated' => $totalCount > $returnedCount,
                'fetchedAt' => $queryIso,
                'queriedAt' => $queryIso,
                'fromCache' => false,
            ];
        });
    }
}
