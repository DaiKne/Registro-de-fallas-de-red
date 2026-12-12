<?php
declare(strict_types=1);

/**
 * Read-only HTTP + TLS WebSocket (RFC 6455) adapter for AdminOLT status monitoring.
 *
 * Strictly restricted to read-only allowlisted routes and in-memory cookies only.
 */
final class AdminOltClient
{
    private const DEFAULT_BASE_URL = 'https://wave.adminolt.com';
    private const DEFAULT_HTTP_TIMEOUT_SECONDS = 15;
    private const DEFAULT_CONNECT_TIMEOUT_SECONDS = 10;
    private const DEFAULT_WS_TIMEOUT_SECONDS = 20;
    private const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

    /** @var array<int, string> */
    private const ALLOWED_HTTP_ROUTES = [
        'GET /accounts/login/',
        'POST /accounts/login/',
        'GET /profile/validation-permission/',
        'GET /olt/list/json/',
        'GET /olt/list-v2/refresh/',
        'POST /onu/list/authorized-columns-v2/',
    ];

    /** @var array<int, string> */
    private const EXCLUDED_OLT_NAMES = [
        'OLT1-R1-CGNAT1-CRPN',
        'OLT2-R1-CGNAT1-CRPN',
        'OLT2-Z2-ATAMO',
        'OLT1-R2-CGNAT1-CRPN',
    ];

    /** @var array<int, array{key: string, sourceName: string, displayName: string}> */
    public const MONITORED_HUB_ONUS = [
        [
            'key' => 'hub-isleta',
            'sourceName' => '4861-Kelvin-Rodriguez-HUB-Tortu',
            'displayName' => 'HUB - Isleta',
        ],
        [
            'key' => 'hub-boca-de-rio',
            'sourceName' => '17938-WAVE-HUB-BDR',
            'displayName' => 'HUB - Boca de Rio',
        ],
        [
            'key' => 'hub-boca-de-pozo',
            'sourceName' => '17992-HUB-BDPZ',
            'displayName' => 'HUB - Boca de Pozo',
        ],
        [
            'key' => 'hub-boca-de-pozo-corpoelec',
            'sourceName' => '17993-BDPZ-CORPOELEC',
            'displayName' => 'HUB - Boca de Pozo - Corpoelec',
        ],
    ];

    /**
     * Returns true if the given OLT name matches an excluded OLT (case- and whitespace-insensitive).
     */
    public static function isExcludedOltName(mixed $name): bool
    {
        $normalized = strtoupper(self::cleanStr($name));
        if ($normalized === '') {
            return false;
        }
        return in_array($normalized, self::EXCLUDED_OLT_NAMES, true);
    }

    /**
     * Normalizes a raw AdminOLT catalog OLT and optional live status, stripping credentials and raw HTML.
     *
     * @param array<string, mixed> $rawCatalog
     * @param ?array<string, mixed> $liveStatus
     * @return array<string, mixed>
     */
    public static function normalizeOltEntry(array $rawCatalog, ?array $liveStatus = null): array
    {
        $rawId = $rawCatalog['id'] ?? null;
        $id = (is_numeric($rawId) && (int) $rawId > 0) ? (int) $rawId : 0;

        $rawTotal = $rawCatalog['total_onus'] ?? null;
        $totalOnus = is_numeric($rawTotal) ? max(0, (int) $rawTotal) : 0;

        $statusCode = 'unknown';
        $statusLabel = 'Desconocido';
        $uptime = '—';
        $uptimeShort = '—';
        $updatedAt = '';

        if ($liveStatus !== null && ($liveStatus['online'] ?? null) === true) {
            $statusCode = 'online';
            $statusLabel = 'Online';
            $full = self::cleanStr($liveStatus['uptime_full'] ?? null);
            $short = self::cleanStr($liveStatus['uptime'] ?? null);
            $uptime = $full !== '' ? $full : ($short !== '' ? $short : '—');
            $uptimeShort = $short !== '' ? $short : ($full !== '' ? $full : '—');
            $updatedAt = self::cleanStr($liveStatus['updated_at'] ?? null);
        } elseif ($liveStatus !== null && ($liveStatus['online'] ?? null) === false) {
            $statusCode = 'offline';
            $statusLabel = !empty($liveStatus['timedOut']) ? 'Offline (sin respuesta)' : 'Offline';
            $updatedAt = self::cleanStr($liveStatus['updated_at'] ?? null);
        }

        return [
            'id' => $id,
            'key' => 'olt:' . $id,
            'name' => self::cleanStr($rawCatalog['name'] ?? null),
            'statusCode' => $statusCode,
            'statusLabel' => $statusLabel,
            'totalOnus' => $totalOnus,
            'uptime' => $uptime,
            'uptimeShort' => $uptimeShort,
            'updatedAt' => $updatedAt,
        ];
    }

    /**
     * Maps a raw AdminOLT ONU status string into canonical statusCode, statusLabel, and statusRaw.
     *
     * @return array{statusCode: string, statusLabel: string, statusRaw: string}
     */
    public static function normalizeHubOnuStatus(mixed $rawStatus): array
    {
        $trimmed = self::cleanStr($rawStatus);
        if ($trimmed === '') {
            return [
                'statusCode' => 'unknown',
                'statusLabel' => 'No encontrada',
                'statusRaw' => '',
            ];
        }
        if (strtolower($trimmed) === 'online') {
            return [
                'statusCode' => 'online',
                'statusLabel' => 'Online',
                'statusRaw' => $trimmed,
            ];
        }
        return [
            'statusCode' => 'offline',
            'statusLabel' => $trimmed,
            'statusRaw' => $trimmed,
        ];
    }

    /**
     * Normalizes a monitored HUB ONU entry from its target definition and optional AdminOLT row, stripping PII.
     *
     * @param array<string, mixed> $target
     * @param ?array<string, mixed> $rawRow
     * @return array<string, mixed>
     */
    public static function normalizeHubOnuEntry(array $target, ?array $rawRow = null): array
    {
        $key = self::cleanStr($target['key'] ?? null);
        $rawId = $rawRow['id'] ?? null;
        $rawIdStr = self::cleanStr($rawId);
        $onuId = ($rawIdStr !== '' && is_numeric($rawIdStr)) ? (int) $rawIdStr : null;
        $rawStatusOnu = self::cleanStr($rawRow['status_onu'] ?? null);
        $rawStatus = $rawStatusOnu !== '' ? $rawStatusOnu : self::cleanStr($rawRow['status'] ?? null);
        $status = self::normalizeHubOnuStatus($rawStatus);

        return [
            'key' => $key,
            'stateKey' => 'onu:' . $key,
            'sourceName' => self::cleanStr($target['sourceName'] ?? null),
            'displayName' => self::cleanStr($target['displayName'] ?? null),
            'onuId' => $onuId,
            'oltName' => self::cleanStr($rawRow['olt__name'] ?? null),
            'statusCode' => $status['statusCode'],
            'statusLabel' => $status['statusLabel'],
            'statusRaw' => $status['statusRaw'],
        ];
    }

    /**
     * Fetches a live read-only monitor snapshot (OLTs + 4 monitored HUB ONUs) from AdminOLT.
     *
     * @param array<string, mixed> $config
     * @return array{
     *   olts: array<int, array<string, mixed>>,
     *   hubOnus: array<int, array<string, mixed>>,
     *   excludedCount: int,
     *   fetchedAt: string,
     *   fromCache: bool
     * }
     */
    public static function fetchMonitorSnapshot(array $config, bool $forceRefresh = false): array
    {
        unset($forceRefresh);

        $baseUrl = rtrim(trim((string) ($config['adminolt_base_url'] ?? self::DEFAULT_BASE_URL)), '/');
        if ($baseUrl === '') {
            $baseUrl = self::DEFAULT_BASE_URL;
        }
        $user = trim((string) ($config['adminolt_user'] ?? ''));
        $password = (string) ($config['adminolt_password'] ?? '');

        if ($user === '' || $password === '') {
            throw new HttpException(
                503,
                'Credenciales de AdminOLT no configuradas en el servidor',
                'ADMINOLT_NOT_CONFIGURED'
            );
        }

        if (!function_exists('curl_init')) {
            throw new HttpException(
                500,
                'La extensión cURL de PHP es obligatoria para consultar AdminOLT',
                'ADMINOLT_CURL_UNAVAILABLE'
            );
        }

        $parsedBase = parse_url($baseUrl);
        if (!is_array($parsedBase) || empty($parsedBase['scheme']) || empty($parsedBase['host'])) {
            throw new HttpException(500, 'URL base de AdminOLT inválida', 'ADMINOLT_CONFIG_ERROR');
        }
        $baseOrigin = self::buildOrigin($parsedBase);

        $ch = curl_init();
        if ($ch === false) {
            throw new HttpException(500, 'No se pudo inicializar el cliente HTTP', 'ADMINOLT_UPSTREAM_ERROR');
        }

        /** @var array<string, string> $cookies */
        $cookies = [];

        $httpRequest = static function (
            string $pathWithQuery,
            string $method = 'GET',
            array $form = [],
            array $extraHeaders = []
        ) use ($ch, $baseUrl, &$cookies): array {
            $upperMethod = strtoupper($method);
            $routeOnly = strtok($pathWithQuery, '?');
            if ($routeOnly === false || !in_array($upperMethod . ' ' . $routeOnly, self::ALLOWED_HTTP_ROUTES, true)) {
                throw new HttpException(500, 'Ruta AdminOLT no autorizada', 'ADMINOLT_ALLOWLIST_ERROR');
            }

            $responseHeaders = [];
            $headers = $extraHeaders;
            if ($cookies !== []) {
                $cookiePairs = [];
                foreach ($cookies as $cookieName => $cookieVal) {
                    $cookiePairs[] = $cookieName . '=' . $cookieVal;
                }
                $headers[] = 'Cookie: ' . implode('; ', $cookiePairs);
            }

            curl_reset($ch);
            curl_setopt_array($ch, [
                CURLOPT_URL => $baseUrl . $pathWithQuery,
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_TIMEOUT => self::DEFAULT_HTTP_TIMEOUT_SECONDS,
                CURLOPT_CONNECTTIMEOUT => self::DEFAULT_CONNECT_TIMEOUT_SECONDS,
                CURLOPT_FOLLOWLOCATION => false,
                // Empty string enables cURL's in-memory cookie engine without touching disk.
                CURLOPT_COOKIEFILE => '',
                CURLOPT_HEADERFUNCTION => static function ($curl, string $headerLine) use (&$cookies, &$responseHeaders): int {
                    unset($curl);
                    $colonPos = strpos($headerLine, ':');
                    if ($colonPos !== false) {
                        $headerName = strtolower(trim(substr($headerLine, 0, $colonPos)));
                        $headerVal = trim(substr($headerLine, $colonPos + 1));
                        if ($headerName === 'set-cookie') {
                            self::absorbSetCookieHeader($cookies, $headerVal);
                        } elseif ($headerName !== '') {
                            $responseHeaders[$headerName] = $headerVal;
                        }
                    }
                    return strlen($headerLine);
                },
            ]);

            if ($upperMethod === 'POST') {
                $headers[] = 'Content-Type: application/x-www-form-urlencoded; charset=UTF-8';
                curl_setopt($ch, CURLOPT_POST, true);
                curl_setopt($ch, CURLOPT_POSTFIELDS, http_build_query($form));
            }

            if ($headers !== []) {
                curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
            }

            $rawBody = curl_exec($ch);
            if ($rawBody === false) {
                $errno = curl_errno($ch);
                if ($errno === CURLE_OPERATION_TIMEDOUT) {
                    throw new HttpException(504, 'Tiempo de espera agotado al consultar AdminOLT', 'ADMINOLT_UPSTREAM_ERROR');
                }
                throw new HttpException(502, 'Error de conexión con AdminOLT', 'ADMINOLT_UPSTREAM_ERROR');
            }

            return [
                'status' => (int) curl_getinfo($ch, CURLINFO_HTTP_CODE),
                'body' => (string) $rawBody,
                'headers' => $responseHeaders,
            ];
        };

        try {
            $loginFn = static function () use (&$cookies, $httpRequest, $baseUrl, $baseOrigin, $user, $password): void {
                $cookies = [];

                $loginPage = $httpRequest('/accounts/login/', 'GET');
                if ($loginPage['status'] === 203 || $loginPage['status'] === 401) {
                    throw new HttpException(502, 'AdminOLT rechazó la autenticación', 'ADMINOLT_AUTH_ERROR');
                }
                if ($loginPage['status'] < 200 || $loginPage['status'] >= 300) {
                    throw new HttpException(502, 'AdminOLT no está disponible en este momento', 'ADMINOLT_UPSTREAM_ERROR');
                }

                $csrfToken = self::extractCsrfToken($loginPage['body']);
                if ($csrfToken === '') {
                    throw new HttpException(502, 'AdminOLT devolvió una respuesta inesperada', 'ADMINOLT_CONTRACT_ERROR');
                }

                $loginPost = $httpRequest(
                    '/accounts/login/',
                    'POST',
                    [
                        'csrfmiddlewaretoken' => $csrfToken,
                        'login' => $user,
                        'password' => $password,
                        'remember' => 'on',
                    ],
                    [
                        'Referer: ' . $baseUrl . '/accounts/login/',
                        'Origin: ' . $baseOrigin,
                    ]
                );

                if ($loginPost['status'] === 203 || $loginPost['status'] === 401 || empty($cookies['sessionid'])) {
                    throw new HttpException(
                        502,
                        'No se pudo autenticar en AdminOLT con las credenciales configuradas',
                        'ADMINOLT_AUTH_ERROR'
                    );
                }

                $rawLocation = trim((string) ($loginPost['headers']['location'] ?? ''));
                $resolvedPath = $rawLocation === ''
                    ? '/profile/validation-permission/'
                    : self::resolveSameOriginRedirectPath($rawLocation, $baseUrl, $baseOrigin);
                if ($resolvedPath === null) {
                    $cookies = [];
                    throw new HttpException(
                        502,
                        'No se pudo autenticar en AdminOLT con las credenciales configuradas',
                        'ADMINOLT_AUTH_ERROR'
                    );
                }

                $validationRes = $httpRequest($resolvedPath, 'GET', [], [
                    'Referer: ' . $baseUrl . '/accounts/login/',
                ]);
                $validationStatus = $validationRes['status'];
                if (in_array($validationStatus, [203, 401, 403], true)) {
                    $cookies = [];
                    throw new HttpException(502, 'No se pudo validar la sesión en AdminOLT', 'ADMINOLT_AUTH_ERROR');
                }
                if ($validationStatus >= 300 && $validationStatus < 400) {
                    $validationLocation = (string) ($validationRes['headers']['location'] ?? '');
                    if (self::resolveSameOriginRedirectPath($validationLocation, $baseUrl, $baseOrigin) === null) {
                        $cookies = [];
                        throw new HttpException(502, 'No se pudo validar la sesión en AdminOLT', 'ADMINOLT_AUTH_ERROR');
                    }
                } elseif ($validationStatus < 200 || $validationStatus >= 300) {
                    $cookies = [];
                    throw new HttpException(502, 'Error al validar la sesión en AdminOLT', 'ADMINOLT_UPSTREAM_ERROR');
                }
            };

            $loginFn();

            $catalogRes = $httpRequest('/olt/list/json/', 'GET', [], [
                'Referer: ' . $baseUrl . '/olt/list/',
                'X-Requested-With: XMLHttpRequest',
            ]);
            $catalogJson = self::decodeApiJsonResponse($catalogRes['status'], $catalogRes['body']);

            $rawList = null;
            if (array_is_list($catalogJson)) {
                $rawList = $catalogJson;
            } elseif (isset($catalogJson['data']) && is_array($catalogJson['data'])) {
                $rawList = $catalogJson['data'];
            } elseif (isset($catalogJson['olts']) && is_array($catalogJson['olts'])) {
                $rawList = $catalogJson['olts'];
            }

            if ($rawList === null) {
                throw new HttpException(502, 'AdminOLT devolvió una respuesta inesperada', 'ADMINOLT_CONTRACT_ERROR');
            }

            $excludedCount = 0;
            $monitoredCatalog = [];
            foreach ($rawList as $entry) {
                if (!is_array($entry)) {
                    continue;
                }
                if (self::isExcludedOltName($entry['name'] ?? null)) {
                    $excludedCount++;
                    continue;
                }
                $monitoredCatalog[] = $entry;
            }
            self::sortMonitoredOlts($monitoredCatalog);

            /** @var array<int, true> $monitoredIdSet */
            $monitoredIdSet = [];
            foreach ($monitoredCatalog as $entry) {
                $oltId = is_numeric($entry['id'] ?? null) ? (int) $entry['id'] : 0;
                if ($oltId > 0) {
                    $monitoredIdSet[$oltId] = true;
                }
            }

            $liveStatusById = self::fetchLiveOltStatuses(
                $parsedBase,
                $baseUrl,
                $baseOrigin,
                $cookies,
                $monitoredIdSet,
                $httpRequest
            );

            $olts = [];
            foreach ($monitoredCatalog as $rawOlt) {
                $oltId = is_numeric($rawOlt['id'] ?? null) ? (int) $rawOlt['id'] : 0;
                $olts[] = self::normalizeOltEntry($rawOlt, $liveStatusById[$oltId] ?? null);
            }

            $hubOnus = [];
            foreach (self::MONITORED_HUB_ONUS as $target) {
                $hubRes = $httpRequest(
                    '/onu/list/authorized-columns-v2/',
                    'POST',
                    [
                        'draw' => '1',
                        'start' => '0',
                        'length' => '10',
                        'search[value]' => $target['sourceName'],
                        'search[regex]' => 'false',
                    ],
                    [
                        'X-CSRFToken: ' . ($cookies['csrftoken'] ?? ''),
                        'Referer: ' . $baseUrl . '/onu/list/authorized/',
                        'Origin: ' . $baseOrigin,
                        'X-Requested-With: XMLHttpRequest',
                    ]
                );

                $hubJson = self::decodeApiJsonResponse($hubRes['status'], $hubRes['body']);
                if (array_is_list($hubJson) || !isset($hubJson['data']) || !is_array($hubJson['data'])) {
                    throw new HttpException(502, 'AdminOLT devolvió una respuesta inesperada', 'ADMINOLT_CONTRACT_ERROR');
                }

                $matched = self::findExactHubOnuRow($hubJson['data'], $target['sourceName']);
                $hubOnus[] = self::normalizeHubOnuEntry($target, $matched);
            }

            return [
                'olts' => $olts,
                'hubOnus' => $hubOnus,
                'excludedCount' => $excludedCount,
                'fetchedAt' => gmdate('c'),
                'fromCache' => false,
            ];
        } finally {
            curl_close($ch);
        }
    }

    /**
     * Opens a pure-PHP TLS RFC 6455 WebSocket, triggers /olt/list-v2/refresh/, and collects live statuses.
     *
     * @param array<string, mixed> $parsedBase
     * @param array<string, string> $cookies
     * @param array<int, true> $monitoredIdSet
     * @return array<int, array<string, mixed>>
     */
    private static function fetchLiveOltStatuses(
        array $parsedBase,
        string $baseUrl,
        string $baseOrigin,
        array $cookies,
        array $monitoredIdSet,
        callable $httpRequest
    ): array {
        if ($monitoredIdSet === []) {
            return [];
        }

        $room = 'olt-list-' . self::generateUuidV4();
        $wsPath = '/ws/channel/' . $room . '/';
        [$socket, $wsBuffer] = self::openWebSocket($parsedBase, $wsPath, $baseOrigin, $cookies);

        /** @var array<int, array<string, mixed>> $liveStatusById */
        $liveStatusById = [];

        try {
            $refreshPath = '/olt/list-v2/refresh/?room=' . rawurlencode($room) . '&use_cache=0';
            $refreshRes = $httpRequest($refreshPath, 'GET', [], [
                'Referer: ' . $baseUrl . '/olt/list/',
                'X-Requested-With: XMLHttpRequest',
            ]);
            $refreshJson = self::decodeApiJsonResponse($refreshRes['status'], $refreshRes['body']);
            self::absorbCachedStatuses($liveStatusById, $refreshJson['cached'] ?? null, $monitoredIdSet);

            $deadline = microtime(true) + self::DEFAULT_WS_TIMEOUT_SECONDS;
            $fragmentBuffer = '';
            $socketClosed = false;

            while (count($liveStatusById) < count($monitoredIdSet) && microtime(true) < $deadline) {
                while (($frame = self::popWebSocketFrame($wsBuffer)) !== null) {
                    $opcode = $frame['opcode'];
                    $fin = $frame['fin'];
                    $payload = $frame['payload'];

                    if ($opcode === 0x8) {
                        // Server sent close frame
                        break 2;
                    }
                    if ($opcode === 0x9) {
                        // Respond to Ping with masked Pong frame
                        @fwrite($socket, self::encodeWebSocketFrame(0xA, $payload));
                        continue;
                    }
                    if ($opcode === 0xA) {
                        continue;
                    }
                    if ($opcode === 0x1 || $opcode === 0x2) {
                        $fragmentBuffer = $payload;
                    } elseif ($opcode === 0x0) {
                        $fragmentBuffer .= $payload;
                    } else {
                        continue;
                    }

                    if ($fin) {
                        self::absorbWsMessage($liveStatusById, $fragmentBuffer, $monitoredIdSet);
                        $fragmentBuffer = '';
                        if (count($liveStatusById) >= count($monitoredIdSet)) {
                            break 2;
                        }
                    }
                }

                if ($socketClosed) {
                    break;
                }

                $remaining = $deadline - microtime(true);
                if ($remaining <= 0) {
                    break;
                }

                $read = [$socket];
                $write = null;
                $except = null;
                $waitSec = (int) floor(min(1.0, $remaining));
                $waitUsec = (int) ((min(1.0, $remaining) - $waitSec) * 1_000_000);
                $selected = @stream_select($read, $write, $except, $waitSec, $waitUsec);
                if ($selected === false) {
                    break;
                }
                if ($selected === 0) {
                    continue;
                }

                $drainedAny = false;
                while (($chunk = @fread($socket, 8192)) !== false && $chunk !== '') {
                    $wsBuffer .= $chunk;
                    $drainedAny = true;
                }
                if ($chunk === false || feof($socket)) {
                    $socketClosed = true;
                    if (!$drainedAny) {
                        break;
                    }
                }
            }
        } finally {
            @fwrite($socket, self::encodeWebSocketFrame(0x8, ''));
            @fclose($socket);
        }

        if ($liveStatusById === []) {
            throw new HttpException(
                502,
                'No se pudo obtener el estado en vivo de las OLTs desde AdminOLT',
                'ADMINOLT_WS_ERROR'
            );
        }

        foreach ($monitoredIdSet as $oltId => $present) {
            unset($present);
            if (!isset($liveStatusById[$oltId])) {
                $liveStatusById[$oltId] = [
                    'olt_id' => $oltId,
                    'online' => false,
                    'timedOut' => true,
                ];
            }
        }

        return $liveStatusById;
    }

    /**
     * Establishes a pure-PHP TLS (or TCP) RFC 6455 WebSocket connection and completes the 101 handshake.
     *
     * @param array<string, mixed> $parsedBase
     * @param array<string, string> $cookies
     * @return array{0: resource, 1: string}
     */
    private static function openWebSocket(
        array $parsedBase,
        string $wsPath,
        string $baseOrigin,
        array $cookies
    ): array {
        $scheme = strtolower((string) ($parsedBase['scheme'] ?? 'https'));
        $host = (string) ($parsedBase['host'] ?? '');
        $port = isset($parsedBase['port']) ? (int) $parsedBase['port'] : ($scheme === 'http' ? 80 : 443);
        $transport = $scheme === 'http' ? 'tcp' : 'tls';
        $remote = $transport . '://' . $host . ':' . $port;

        $contextOptions = [];
        if ($transport === 'tls') {
            $contextOptions['ssl'] = [
                'verify_peer' => true,
                'verify_peer_name' => true,
                'SNI_enabled' => true,
                'peer_name' => $host,
            ];
        }
        $context = stream_context_create($contextOptions);

        $errno = 0;
        $errstr = '';
        $socket = @stream_socket_client(
            $remote,
            $errno,
            $errstr,
            self::DEFAULT_HTTP_TIMEOUT_SECONDS,
            STREAM_CLIENT_CONNECT,
            $context
        );
        if (!is_resource($socket)) {
            throw new HttpException(
                502,
                'No se pudo obtener el estado en vivo de las OLTs desde AdminOLT',
                'ADMINOLT_WS_ERROR'
            );
        }

        stream_set_timeout($socket, self::DEFAULT_HTTP_TIMEOUT_SECONDS);

        $secKey = base64_encode(random_bytes(16));
        $isDefaultPort = ($scheme === 'https' && $port === 443) || ($scheme === 'http' && $port === 80);
        $hostHeader = $isDefaultPort ? $host : ($host . ':' . $port);

        $requestLines = [
            'GET ' . $wsPath . ' HTTP/1.1',
            'Host: ' . $hostHeader,
            'Upgrade: websocket',
            'Connection: Upgrade',
            'Sec-WebSocket-Key: ' . $secKey,
            'Sec-WebSocket-Version: 13',
            'Origin: ' . $baseOrigin,
        ];
        if ($cookies !== []) {
            $pairs = [];
            foreach ($cookies as $name => $val) {
                $pairs[] = $name . '=' . $val;
            }
            $requestLines[] = 'Cookie: ' . implode('; ', $pairs);
        }
        $requestRaw = implode("\r\n", $requestLines) . "\r\n\r\n";

        if (@fwrite($socket, $requestRaw) === false) {
            @fclose($socket);
            throw new HttpException(
                502,
                'No se pudo obtener el estado en vivo de las OLTs desde AdminOLT',
                'ADMINOLT_WS_ERROR'
            );
        }

        $headerBuffer = '';
        $headerEndPos = false;
        $handshakeDeadline = microtime(true) + self::DEFAULT_HTTP_TIMEOUT_SECONDS;

        while (($headerEndPos = strpos($headerBuffer, "\r\n\r\n")) === false && microtime(true) < $handshakeDeadline) {
            $chunk = @fread($socket, 2048);
            if ($chunk === false || $chunk === '') {
                break;
            }
            $headerBuffer .= $chunk;
            if (strlen($headerBuffer) > 32768) {
                break;
            }
        }

        if ($headerEndPos === false) {
            @fclose($socket);
            throw new HttpException(
                502,
                'No se pudo obtener el estado en vivo de las OLTs desde AdminOLT',
                'ADMINOLT_WS_ERROR'
            );
        }

        $rawHeaders = substr($headerBuffer, 0, $headerEndPos);
        $leftoverBytes = substr($headerBuffer, $headerEndPos + 4);
        $lines = explode("\r\n", $rawHeaders);
        $statusLine = $lines[0] ?? '';

        if (preg_match('#^HTTP/\S+\s+101\b#i', $statusLine) !== 1) {
            @fclose($socket);
            throw new HttpException(
                502,
                'No se pudo obtener el estado en vivo de las OLTs desde AdminOLT',
                'ADMINOLT_WS_ERROR'
            );
        }

        $expectedAccept = base64_encode(sha1($secKey . self::WS_GUID, true));
        $actualAccept = '';
        foreach (array_slice($lines, 1) as $line) {
            $colon = strpos($line, ':');
            if ($colon === false) {
                continue;
            }
            $name = strtolower(trim(substr($line, 0, $colon)));
            if ($name === 'sec-websocket-accept') {
                $actualAccept = trim(substr($line, $colon + 1));
                break;
            }
        }

        if ($actualAccept === '' || !hash_equals($expectedAccept, $actualAccept)) {
            @fclose($socket);
            throw new HttpException(
                502,
                'No se pudo obtener el estado en vivo de las OLTs desde AdminOLT',
                'ADMINOLT_WS_ERROR'
            );
        }

        stream_set_blocking($socket, false);
        return [$socket, $leftoverBytes];
    }

    /**
     * Decodes a single complete RFC 6455 WebSocket frame from the buffer, consuming its bytes.
     *
     * @return ?array{fin: bool, opcode: int, payload: string}
     */
    private static function popWebSocketFrame(string &$buffer): ?array
    {
        $len = strlen($buffer);
        if ($len < 2) {
            return null;
        }

        $b1 = ord($buffer[0]);
        $b2 = ord($buffer[1]);
        $fin = ($b1 & 0x80) !== 0;
        $opcode = $b1 & 0x0F;
        $masked = ($b2 & 0x80) !== 0;
        $payloadLen = $b2 & 0x7F;
        $offset = 2;

        if ($payloadLen === 126) {
            if ($len < $offset + 2) {
                return null;
            }
            $unpacked = unpack('nlen', substr($buffer, $offset, 2));
            $payloadLen = (int) $unpacked['len'];
            $offset += 2;
        } elseif ($payloadLen === 127) {
            if ($len < $offset + 8) {
                return null;
            }
            $unpacked = unpack('Jlen', substr($buffer, $offset, 8));
            $payloadLen = (int) $unpacked['len'];
            $offset += 8;
        }

        $maskKey = '';
        if ($masked) {
            if ($len < $offset + 4) {
                return null;
            }
            $maskKey = substr($buffer, $offset, 4);
            $offset += 4;
        }

        if ($payloadLen < 0 || $len < $offset + $payloadLen) {
            return null;
        }

        $payload = substr($buffer, $offset, $payloadLen);
        $buffer = substr($buffer, $offset + $payloadLen);

        if ($masked && $payload !== '') {
            $unmasked = '';
            for ($i = 0; $i < $payloadLen; $i++) {
                $unmasked .= $payload[$i] ^ $maskKey[$i % 4];
            }
            $payload = $unmasked;
        }

        return [
            'fin' => $fin,
            'opcode' => $opcode,
            'payload' => $payload,
        ];
    }

    /**
     * Encodes a masked client-to-server RFC 6455 WebSocket frame.
     */
    private static function encodeWebSocketFrame(int $opcode, string $payload): string
    {
        $finOpcode = chr(0x80 | ($opcode & 0x0F));
        $length = strlen($payload);
        $maskKey = random_bytes(4);

        if ($length <= 125) {
            $header = $finOpcode . chr(0x80 | $length);
        } elseif ($length <= 65535) {
            $header = $finOpcode . chr(0x80 | 126) . pack('n', $length);
        } else {
            $header = $finOpcode . chr(0x80 | 127) . pack('J', $length);
        }

        $maskedPayload = '';
        for ($i = 0; $i < $length; $i++) {
            $maskedPayload .= $payload[$i] ^ $maskKey[$i % 4];
        }

        return $header . $maskKey . $maskedPayload;
    }

    /**
     * @param array<int, array<string, mixed>> $liveStatusById
     * @param array<int, true> $monitoredIdSet
     */
    private static function absorbCachedStatuses(array &$liveStatusById, mixed $cached, array $monitoredIdSet): void
    {
        if (!is_array($cached)) {
            return;
        }
        $entries = [];
        if (array_is_list($cached)) {
            $entries = $cached;
        } else {
            foreach ($cached as $key => $val) {
                if (is_array($val)) {
                    if (!isset($val['olt_id'])) {
                        $val['olt_id'] = $key;
                    }
                    $entries[] = $val;
                }
            }
        }

        foreach ($entries as $item) {
            if (!is_array($item)) {
                continue;
            }
            $oltId = is_numeric($item['olt_id'] ?? null) ? (int) $item['olt_id'] : 0;
            if (isset($monitoredIdSet[$oltId])) {
                $liveStatusById[$oltId] = $item;
            }
        }
    }

    /**
     * @param array<int, array<string, mixed>> $liveStatusById
     * @param array<int, true> $monitoredIdSet
     */
    private static function absorbWsMessage(array &$liveStatusById, string $rawPayload, array $monitoredIdSet): void
    {
        try {
            $parsed = json_decode($rawPayload, true, 512, JSON_THROW_ON_ERROR);
        } catch (JsonException) {
            return;
        }
        if (!is_array($parsed)) {
            return;
        }
        $msg = (isset($parsed['message']) && is_array($parsed['message'])) ? $parsed['message'] : $parsed;
        $oltId = is_numeric($msg['olt_id'] ?? null) ? (int) $msg['olt_id'] : 0;
        if (isset($monitoredIdSet[$oltId])) {
            $liveStatusById[$oltId] = $msg;
        }
    }

    /**
     * Validates HTTP status and decodes JSON payload, guarding against 203/401 auth errors and HTML/non-JSON responses.
     *
     * @return array<mixed>
     */
    private static function decodeApiJsonResponse(int $statusCode, string $rawBody): array
    {
        if ($statusCode === 203 || $statusCode === 401 || $statusCode === 403 || $statusCode === 302) {
            throw new HttpException(502, 'AdminOLT rechazó la autenticación', 'ADMINOLT_AUTH_ERROR');
        }
        if ($statusCode < 200 || $statusCode >= 300) {
            throw new HttpException(502, 'AdminOLT devolvió una respuesta inesperada', 'ADMINOLT_CONTRACT_ERROR');
        }
        if (str_starts_with(ltrim($rawBody), '<')) {
            throw new HttpException(502, 'AdminOLT devolvió una respuesta inesperada', 'ADMINOLT_CONTRACT_ERROR');
        }

        try {
            $decoded = json_decode($rawBody, true, 512, JSON_THROW_ON_ERROR);
        } catch (JsonException) {
            throw new HttpException(502, 'AdminOLT devolvió una respuesta inesperada', 'ADMINOLT_CONTRACT_ERROR');
        }

        if (!is_array($decoded)) {
            throw new HttpException(502, 'AdminOLT devolvió una respuesta inesperada', 'ADMINOLT_CONTRACT_ERROR');
        }

        return $decoded;
    }

    /**
     * @param array<string, string> $cookies
     */
    private static function absorbSetCookieHeader(array &$cookies, string $rawHeader): void
    {
        $parts = explode(';', $rawHeader);
        $pair = $parts[0] ?? '';
        $eqPos = strpos($pair, '=');
        if ($eqPos === false) {
            return;
        }
        $name = trim(substr($pair, 0, $eqPos));
        if ($name === '') {
            return;
        }
        $value = trim(substr($pair, $eqPos + 1));
        $expired = false;
        foreach (array_slice($parts, 1) as $attr) {
            if (preg_match('/^max-age\s*=\s*(?:0+|-\d+)$/i', trim($attr)) === 1) {
                $expired = true;
                break;
            }
        }
        if ($value === '' || $expired) {
            unset($cookies[$name]);
        } else {
            $cookies[$name] = $value;
        }
    }

    private static function extractCsrfToken(string $html): string
    {
        if (preg_match_all('/<input\b[^>]*>/i', $html, $matches) === 0) {
            return '';
        }
        foreach ($matches[0] as $tag) {
            if (preg_match('/\bname\s*=\s*[\'"]csrfmiddlewaretoken[\'"]/i', $tag) !== 1) {
                continue;
            }
            if (preg_match('/\bvalue\s*=\s*[\'"]([^\'"]+)[\'"]/i', $tag, $valueMatch) === 1) {
                return $valueMatch[1];
            }
        }
        return '';
    }

    public static function resolveSameOriginRedirectPath(string $rawLocation, string $baseUrl, string $baseOrigin): ?string
    {
        $location = trim($rawLocation);
        if ($location === '') {
            return null;
        }
        if (str_starts_with($location, '//')) {
            $scheme = (string) (parse_url($baseUrl, PHP_URL_SCHEME) ?: 'https');
            $parsed = parse_url($scheme . ':' . $location);
        } elseif (str_starts_with($location, '/')) {
            $parsed = parse_url($baseUrl . $location);
        } else {
            $parsed = parse_url($location);
        }
        if (!is_array($parsed) || empty($parsed['scheme']) || empty($parsed['host'])) {
            return null;
        }
        if (self::buildOrigin($parsed) !== $baseOrigin) {
            return null;
        }
        $path = $parsed['path'] ?? '/';
        if (str_starts_with(strtolower($path), '/accounts/login')) {
            return null;
        }
        $query = isset($parsed['query']) && $parsed['query'] !== '' ? '?' . $parsed['query'] : '';
        return $path . $query;
    }

    /**
     * @param array<string, mixed> $parsedUrl
     */
    private static function buildOrigin(array $parsedUrl): string
    {
        $scheme = strtolower((string) ($parsedUrl['scheme'] ?? 'https'));
        $host = strtolower((string) ($parsedUrl['host'] ?? ''));
        $port = isset($parsedUrl['port']) ? ':' . (int) $parsedUrl['port'] : '';
        return $scheme . '://' . $host . $port;
    }

    /**
     * @param array<int, array<string, mixed>> $olts
     */
    private static function sortMonitoredOlts(array &$olts): void
    {
        $collator = class_exists('Collator') ? new Collator('es') : null;
        usort($olts, static function (array $a, array $b) use ($collator): int {
            $nameA = self::cleanStr($a['name'] ?? null);
            $nameB = self::cleanStr($b['name'] ?? null);
            if ($collator !== null) {
                $cmp = $collator->compare($nameA, $nameB);
                if ($cmp !== false) {
                    return $cmp;
                }
            }
            return strnatcasecmp($nameA, $nameB);
        });
    }

    /**
     * @param array<int, mixed> $rows
     * @return ?array<string, mixed>
     */
    private static function findExactHubOnuRow(array $rows, string $sourceName): ?array
    {
        $expected = trim($sourceName);
        if ($expected === '') {
            return null;
        }
        foreach ($rows as $row) {
            if (is_array($row) && self::cleanStr($row['name'] ?? null) === $expected) {
                return $row;
            }
        }
        $expectedLower = strtolower($expected);
        foreach ($rows as $row) {
            if (is_array($row) && strtolower(self::cleanStr($row['name'] ?? null)) === $expectedLower) {
                return $row;
            }
        }
        return null;
    }

    private static function generateUuidV4(): string
    {
        $bytes = random_bytes(16);
        $bytes[6] = chr((ord($bytes[6]) & 0x0F) | 0x40);
        $bytes[8] = chr((ord($bytes[8]) & 0x3F) | 0x80);
        return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($bytes), 4));
    }

    private static function cleanStr(mixed $value): string
    {
        if (!is_scalar($value) || is_bool($value)) {
            return '';
        }
        return trim((string) $value);
    }
}
