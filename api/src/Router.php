<?php
declare(strict_types=1);

/**
 * HTTP REST router, CORS origin resolver, URL path normalizer, and JSON body parser.
 */
final class Router
{
    /** @var array<string, array<int, string>> */
    private const STATIC_ROUTES = [
        '/health' => ['GET'],
        '/auth/login' => ['POST'],
        '/auth/me' => ['GET'],
        '/usuarios' => ['GET', 'POST'],
        '/derivaciones/destinos' => ['GET'],
        '/derivaciones' => ['GET', 'POST'],
        '/tecnico/derivaciones' => ['GET'],
        '/tecnico/derivaciones/visto' => ['POST'],
        '/notificaciones' => ['GET'],
        '/push/public-key' => ['GET'],
        '/push/subscribe' => ['POST'],
        '/push/unsubscribe' => ['POST'],
        '/catalogs' => ['GET'],
        '/catalogs/analistas' => ['GET', 'POST'],
        '/catalogs/equipos' => ['GET', 'POST'],
        '/catalogs/tipos-falla' => ['GET', 'POST'],
        '/stats' => ['GET'],
        '/next-id' => ['GET'],
        '/registros' => ['GET', 'POST'],
        '/cierres' => ['GET', 'POST'],
        '/noc/ordenes' => ['GET'],
        '/ordenes-sae' => ['GET'],
        '/adminolt/status' => ['GET'],
    ];

    /**
     * Resolves the allowed Access-Control-Allow-Origin value or null if blocked.
     *
     * @param array<int, mixed> $allowedOrigins
     */
    public static function resolveCorsOrigin(?string $requestOrigin, array $allowedOrigins): ?string
    {
        if ($requestOrigin !== null && preg_match('/[\r\n]/', $requestOrigin) === 1) {
            return null;
        }

        $normalizedAllowed = [];
        foreach ($allowedOrigins as $entry) {
            if (!is_scalar($entry) || is_bool($entry)) {
                continue;
            }
            $trimmed = trim((string) $entry);
            if ($trimmed !== '') {
                $normalizedAllowed[] = $trimmed;
            }
        }

        if ($normalizedAllowed === []) {
            return null;
        }

        if (in_array('*', $normalizedAllowed, true)) {
            return '*';
        }

        if ($requestOrigin === null) {
            return null;
        }

        $origin = trim($requestOrigin);
        if ($origin === '') {
            return null;
        }

        $normalizedOrigin = rtrim($origin, '/');
        foreach ($normalizedAllowed as $allowed) {
            $normalizedEntry = rtrim($allowed, '/');
            if ($normalizedOrigin === $normalizedEntry || strcasecmp($normalizedOrigin, $normalizedEntry) === 0) {
                return $origin;
            }
        }

        return null;
    }

    /**
     * Normalizes an HTTP request URI relative to the executing script path (root or XAMPP subfolder).
     */
    public static function normalizePath(string $requestUri, string $scriptName): string
    {
        $path = $requestUri;
        $queryPos = strpos($path, '?');
        if ($queryPos !== false) {
            $path = substr($path, 0, $queryPos);
        }
        $fragmentPos = strpos($path, '#');
        if ($fragmentPos !== false) {
            $path = substr($path, 0, $fragmentPos);
        }

        if (preg_match('#^https?://[^/]+(/.*)?$#i', $path, $urlMatch) === 1) {
            $path = $urlMatch[1] ?? '/';
        }

        $path = rawurldecode($path);
        $path = self::normalizeSlashes($path);

        $normalizedScript = self::normalizeSlashes($scriptName);
        $lastSlash = strrpos($normalizedScript, '/');
        $scriptDir = ($lastSlash !== false && $lastSlash > 0)
            ? substr($normalizedScript, 0, $lastSlash)
            : '';

        $prefixStripped = false;

        if ($normalizedScript !== '/' && str_ends_with(strtolower($normalizedScript), '.php')) {
            $stripped = self::stripRoutePrefix($path, $normalizedScript);
            if ($stripped !== null) {
                $path = $stripped;
                $prefixStripped = true;
            } elseif ($scriptDir !== '') {
                $strippedDir = self::stripRoutePrefix($path, $scriptDir);
                if ($strippedDir !== null) {
                    $path = $strippedDir;
                    $prefixStripped = true;
                }
            }
        } elseif ($normalizedScript !== '/') {
            $stripped = self::stripRoutePrefix($path, $normalizedScript);
            if ($stripped !== null) {
                $path = $stripped;
                $prefixStripped = true;
            }
        }

        // Fallback when front controller runs behind a rewrite/router without matching SCRIPT_NAME.
        if (!$prefixStripped) {
            $strippedApi = self::stripRoutePrefix($path, '/api');
            if ($strippedApi !== null) {
                $path = $strippedApi;
            }
        }

        return self::trimTrailingSlash($path);
    }

    /**
     * Parses and validates a raw JSON request body as a JSON object (associative array).
     *
     * @return array<string, mixed>
     */
    public static function parseJsonBody(string $rawBody): array
    {
        if (trim($rawBody) === '') {
            throw new HttpException(400, 'El cuerpo JSON de la solicitud es obligatorio', 'INVALID_JSON');
        }

        try {
            // Decode first as stdClass/scalar/array so "{}" is accepted while "[]" is rejected.
            $objectCheck = json_decode($rawBody, false, 512, JSON_THROW_ON_ERROR);
            if (!is_object($objectCheck)) {
                throw new HttpException(400, 'El cuerpo JSON debe ser un objeto válido', 'INVALID_JSON');
            }
            $decoded = json_decode($rawBody, true, 512, JSON_THROW_ON_ERROR);
        } catch (JsonException) {
            throw new HttpException(400, 'JSON inválido en el cuerpo de la solicitud', 'INVALID_JSON');
        }

        if (!is_array($decoded)) {
            throw new HttpException(400, 'El cuerpo JSON debe ser un objeto válido', 'INVALID_JSON');
        }

        return $decoded;
    }

    /**
     * Maps an HttpException to a structured REST response array.
     *
     * @return array{status: int, body: array<string, mixed>}
     */
    public static function fromHttpException(HttpException $e): array
    {
        return self::errorResponse(
            $e->getStatusCode(),
            $e->getMessage(),
            $e->getErrorCode(),
            $e->getDetails()
        );
    }

    /**
     * Dispatches a normalized REST API request against repositories and returns status + JSON body.
     *
     * @param array<string, mixed> $query
     * @param ?array<string, mixed> $body
     * @param array<string, mixed> $config
     * @param ?array<string, mixed> $capabilities
     * @return array{status: int, body: array<string, mixed>}
     */
    public static function dispatch(
        string $method,
        string $path,
        array $query,
        ?array $body,
        ?PDO $pdo,
        array $config,
        ?array $capabilities = null,
        ?callable $saeFetcher = null,
        ?callable $adminOltFetcher = null,
        string $requestRole = '',
        string $authHeader = ''
    ): array {
        $httpMethod = strtoupper(trim($method));
        $routePath = self::trimTrailingSlash(self::normalizeSlashes($path));

        $corrParam = null;
        $catalogResource = null;
        $catalogIdParam = null;
        $userIdParam = null;
        $derivacionIdParam = null;
        $tecnicoDerivIdParam = null;
        $ordenSaeIdParam = null;
        $allowedMethods = self::STATIC_ROUTES[$routePath] ?? null;

        if ($allowedMethods === null && preg_match('#^/ordenes-sae/([^/]+)$#', $routePath, $ordenSaeMatches) === 1) {
            $allowedMethods = ['DELETE'];
            $ordenSaeIdParam = $ordenSaeMatches[1];
        } elseif ($allowedMethods === null && preg_match('#^/usuarios/([^/]+)$#', $routePath, $userMatches) === 1) {
            $allowedMethods = ['PUT', 'DELETE'];
            $userIdParam = $userMatches[1];
        } elseif ($allowedMethods === null && preg_match('#^/derivaciones/([^/]+)$#', $routePath, $derivMatches) === 1) {
            $allowedMethods = ['PUT', 'DELETE'];
            $derivacionIdParam = $derivMatches[1];
        } elseif ($allowedMethods === null && preg_match('#^/tecnico/derivaciones/([^/]+)$#', $routePath, $tecMatches) === 1) {
            $allowedMethods = ['PATCH'];
            $tecnicoDerivIdParam = $tecMatches[1];
        } elseif ($allowedMethods === null && preg_match('#^/catalogs/(analistas|equipos|tipos-falla)/([^/]+)$#', $routePath, $catalogMatches) === 1) {
            $allowedMethods = ['PUT', 'DELETE'];
            $catalogResource = $catalogMatches[1];
            $catalogIdParam = $catalogMatches[2];
        } elseif ($allowedMethods === null && preg_match('#^/registros/([^/]+)$#', $routePath, $matches) === 1) {
            $allowedMethods = ['GET', 'PUT', 'DELETE'];
            $corrParam = $matches[1];
        }

        if ($allowedMethods === null) {
            return self::errorResponse(404, 'Ruta no encontrada', 'NOT_FOUND');
        }

        if ($httpMethod === 'OPTIONS') {
            return ['status' => 204, 'body' => []];
        }

        if (!in_array($httpMethod, $allowedMethods, true)) {
            return self::errorResponse(405, 'Método no permitido', 'METHOD_NOT_ALLOWED');
        }

        $timezone = isset($config['timezone']) && is_string($config['timezone']) && trim($config['timezone']) !== ''
            ? trim($config['timezone'])
            : 'America/Caracas';

        $resolvedCapabilities = $capabilities;
        $getCapabilities = static function () use (&$resolvedCapabilities, $pdo): array {
            if ($resolvedCapabilities === null) {
                if ($pdo === null) {
                    throw new HttpException(500, 'Base de datos no disponible', 'DB_NOT_CONNECTED');
                }
                $resolvedCapabilities = SchemaInspector::inspect($pdo);
            }
            return $resolvedCapabilities;
        };

        try {
            if ($routePath === '/push/public-key') {
                return [
                    'status' => 200,
                    'body' => [
                        'ok' => true,
                        'configured' => false,
                        'publicKey' => '',
                    ],
                ];
            }

            $session = null;
            if ($pdo !== null && $routePath !== '/health' && $routePath !== '/auth/login') {
                $session = AuthRepository::authenticateRequest($authHeader, $config, $pdo, false);
            }

            if ($session !== null && $session['rol'] === 'tecnico') {
                $isTecnicoAllowed = in_array($routePath, [
                    '/health',
                    '/auth/login',
                    '/auth/me',
                    '/tecnico/derivaciones',
                    '/tecnico/derivaciones/visto',
                    '/push/public-key',
                    '/push/subscribe',
                    '/push/unsubscribe',
                ], true) || $tecnicoDerivIdParam !== null;

                if (!$isTecnicoAllowed) {
                    return self::errorResponse(403, 'Acceso restringido al portal de técnicos', 'FORBIDDEN_ROLE');
                }
            }
            if ($routePath === '/noc/ordenes') {
                $refreshStr = strtolower(CatalogRepository::readScalarString($query['refresh'] ?? null, 'refresh'));
                $forceRefresh = $refreshStr === '1' || $refreshStr === 'true';
                $result = $saeFetcher !== null
                    ? $saeFetcher($config, $forceRefresh)
                    : SaePlusClient::fetchAsignarImprimirOrdenes($config, $forceRefresh);

                if (empty($result['fromCache']) && $pdo !== null && $saeFetcher === null) {
                    try {
                        OrdenSaeRepository::syncTrackedOrders($pdo, $config, is_array($result['orders'] ?? null) ? $result['orders'] : []);
                    } catch (Throwable $syncErr) {
                        error_log('[NOC SAE syncTrackedOrders] ' . $syncErr->getMessage());
                    }
                }

                return [
                    'status' => 200,
                    'body' => [
                        'ok' => true,
                        'data' => $result['orders'] ?? [],
                        'totalCount' => (int) ($result['totalCount'] ?? 0),
                        'returnedCount' => (int) ($result['returnedCount'] ?? 0),
                        'truncated' => (bool) ($result['truncated'] ?? false),
                        'fetchedAt' => (string) ($result['fetchedAt'] ?? gmdate('c')),
                        'queriedAt' => (string) ($result['queriedAt'] ?? $result['fetchedAt'] ?? gmdate('c')),
                        'fromCache' => (bool) ($result['fromCache'] ?? false),
                    ],
                ];
            }

            if ($routePath === '/adminolt/status') {
                $refreshStr = strtolower(CatalogRepository::readScalarString($query['refresh'] ?? null, 'refresh'));
                $forceRefresh = $refreshStr === '1' || $refreshStr === 'true';
                $result = $adminOltFetcher !== null
                    ? $adminOltFetcher($config, $forceRefresh)
                    : AdminOltClient::fetchMonitorSnapshot($config, $forceRefresh);

                return [
                    'status' => 200,
                    'body' => [
                        'ok' => true,
                        'data' => [
                            'olts' => $result['olts'] ?? [],
                            'hubOnus' => $result['hubOnus'] ?? [],
                        ],
                        'excludedCount' => (int) ($result['excludedCount'] ?? 0),
                        'fetchedAt' => (string) ($result['fetchedAt'] ?? gmdate('c')),
                        'fromCache' => (bool) ($result['fromCache'] ?? false),
                    ],
                ];
            }

            if ($pdo === null) {
                throw new HttpException(500, 'Base de datos no disponible', 'DB_NOT_CONNECTED');
            }

            if ($routePath === '/auth/login') {
                if ($body === null) {
                    return self::errorResponse(400, 'El cuerpo JSON de la solicitud es obligatorio', 'INVALID_JSON');
                }
                $loginResult = AuthRepository::loginWithClave($pdo, $config, $body);
                return [
                    'status' => 200,
                    'body' => [
                        'ok' => true,
                        ...$loginResult,
                    ],
                ];
            }

            if ($routePath === '/auth/me') {
                $authed = AuthRepository::authenticateRequest($authHeader, $config, $pdo, true);
                return [
                    'status' => 200,
                    'body' => [
                        'ok' => true,
                        'user' => [
                            'id' => $authed['userId'],
                            'nombre' => $authed['nombre'],
                            'rol' => $authed['rol'],
                            'area' => $authed['area'],
                        ],
                    ],
                ];
            }

            if ($routePath === '/usuarios') {
                AuthRepository::requireRoles($session, ['superadmin', 'admin']);
                if ($httpMethod === 'GET') {
                    return [
                        'status' => 200,
                        'body' => [
                            'ok' => true,
                            'data' => UserRepository::listUsers($pdo, $session['rol']),
                        ],
                    ];
                }
                if ($body === null) {
                    return self::errorResponse(400, 'El cuerpo JSON de la solicitud es obligatorio', 'INVALID_JSON');
                }
                $createdUser = UserRepository::createUser($pdo, $body, $session['rol'], $timezone);
                return [
                    'status' => 201,
                    'body' => [
                        'ok' => true,
                        'data' => $createdUser,
                    ],
                ];
            }

            if ($userIdParam !== null) {
                AuthRepository::requireRoles($session, ['superadmin', 'admin']);
                $targetUserId = CatalogRepository::parseRequiredPositiveId($userIdParam, 'El ID de usuario es inválido', 'INVALID_ID');
                if ($httpMethod === 'PUT') {
                    if ($body === null) {
                        return self::errorResponse(400, 'El cuerpo JSON de la solicitud es obligatorio', 'INVALID_JSON');
                    }
                    $updatedUser = UserRepository::updateUser($pdo, $targetUserId, $body, $session['rol'], $timezone);
                    return [
                        'status' => 200,
                        'body' => [
                            'ok' => true,
                            'data' => $updatedUser,
                        ],
                    ];
                }
                $deletedUser = UserRepository::deleteUser($pdo, $targetUserId, $session['rol']);
                return [
                    'status' => 200,
                    'body' => [
                        'ok' => true,
                        'id' => $deletedUser['id'],
                        'deleted' => true,
                    ],
                ];
            }

            if ($routePath === '/derivaciones/destinos') {
                AuthRepository::requireRoles($session, ['superadmin', 'admin', 'analista']);
                return [
                    'status' => 200,
                    'body' => [
                        'ok' => true,
                        'data' => UserRepository::listActiveTechnicians($pdo),
                    ],
                ];
            }

            if ($routePath === '/derivaciones') {
                AuthRepository::requireRoles($session, ['superadmin', 'admin', 'analista']);
                if ($httpMethod === 'GET') {
                    $rawIncludeHidden = strtolower(CatalogRepository::readScalarString(
                        $query['include_hidden'] ?? $query['includeHidden'] ?? null,
                        'include_hidden'
                    ));
                    $includeHidden = ($session['rol'] === 'superadmin') && ($rawIncludeHidden === '1' || $rawIncludeHidden === 'true');
                    $result = DerivacionesRepository::listDerivaciones($pdo, $query, $getCapabilities(), $includeHidden);
                    return [
                        'status' => 200,
                        'body' => [
                            'ok' => true,
                            'data' => $result['data'],
                            'stats' => $result['stats'],
                        ],
                    ];
                }
                if ($body === null) {
                    return self::errorResponse(400, 'El cuerpo JSON de la solicitud es obligatorio', 'INVALID_JSON');
                }
                $createdDeriv = DerivacionesRepository::createDerivacion($pdo, $body, $session, $getCapabilities(), $timezone);
                $deriv = $createdDeriv['derivacion'] ?? [];
                if (class_exists('NotificacionesRepository') && is_array($deriv) && !empty($deriv['id'])) {
                    $idEvento = trim((string) ($deriv['idEvento'] ?? $deriv['correlativo'] ?? 'NOC'));
                    $bodyParts = array_values(array_filter([
                        trim((string) ($deriv['tipoFalla'] ?? '')),
                        trim((string) ($deriv['olt'] ?? '')),
                        trim((string) ($deriv['observacionDerivacion'] ?? '')),
                    ], static fn (string $s): bool => $s !== ''));
                    NotificacionesRepository::saveNotificacion($pdo, [
                        'tipo' => 'derivacion_creada',
                        'categoria' => 'derivacion',
                        'destinoRol' => 'tecnico',
                        'titulo' => 'Nuevo reporte remitido · ' . ($idEvento !== '' ? $idEvento : 'NOC'),
                        'mensaje' => $bodyParts !== [] ? implode(' · ', $bodyParts) : 'Tienes un nuevo reporte remitido en tu portal',
                        'actorNombre' => trim((string) ($deriv['remitidoPor'] ?? 'NOC')),
                        'derivacionId' => (int) $deriv['id'],
                        'correlativo' => (string) ($deriv['correlativo'] ?? ''),
                        'payload' => [
                            'derivacionId' => (int) $deriv['id'],
                            'correlativo' => (string) ($deriv['correlativo'] ?? ''),
                            'idEvento' => (string) ($deriv['idEvento'] ?? ''),
                            'tipoFalla' => (string) ($deriv['tipoFalla'] ?? ''),
                            'olt' => (string) ($deriv['olt'] ?? ''),
                            'areaDerivada' => (string) ($deriv['areaDerivada'] ?? ''),
                            'tecnicoUsuarioId' => $deriv['tecnicoUsuarioId'] ?? null,
                            'tecnicoNombre' => (string) ($deriv['tecnicoNombre'] ?? ''),
                            'remitidoPor' => (string) ($deriv['remitidoPor'] ?? ''),
                            'observacionDerivacion' => (string) ($deriv['observacionDerivacion'] ?? ''),
                        ],
                    ], $timezone);
                }
                return [
                    'status' => 201,
                    'body' => [
                        'ok' => true,
                        'data' => $createdDeriv['derivacion'],
                        'registroFinalizado' => $createdDeriv['registroFinalizado'],
                    ],
                ];
            }

            if ($routePath === '/notificaciones') {
                AuthRepository::requireRoles($session, ['superadmin', 'admin', 'analista']);
                $requestedCategoria = strtolower(CatalogRepository::readScalarString($query['categoria'] ?? null, 'categoria'));
                $requestedDestino = strtolower(CatalogRepository::readScalarString($query['destino'] ?? $query['destinoRol'] ?? null, 'destino'));
                if ($session['rol'] === 'analista') {
                    if (($requestedDestino !== '' && $requestedDestino !== 'noc')
                        || ($requestedCategoria !== '' && $requestedCategoria !== 'operaciones')) {
                        throw new HttpException(
                            403,
                            'Solo administradores pueden consultar el historial completo de notificaciones',
                            'FORBIDDEN_ROLE'
                        );
                    }
                    $effectiveQuery = $query;
                    $effectiveQuery['categoria'] = 'operaciones';
                    $effectiveQuery['destino'] = 'noc';
                } else {
                    $effectiveQuery = $query;
                }
                $result = NotificacionesRepository::listNotificaciones($pdo, $effectiveQuery);
                return [
                    'status' => 200,
                    'body' => [
                        'ok' => true,
                        'data' => $result['data'],
                        'maxId' => $result['maxId'],
                        'total' => $result['total'],
                        'page' => $result['page'],
                        'limit' => $result['limit'],
                        'totalPages' => $result['totalPages'],
                        'hasMore' => $result['hasMore'],
                    ],
                ];
            }

            if ($derivacionIdParam !== null) {
                AuthRepository::requireRoles($session, ['superadmin']);
                $derivId = CatalogRepository::parseRequiredPositiveId($derivacionIdParam, 'El ID de derivación es inválido', 'INVALID_ID');
                if ($httpMethod === 'PUT') {
                    if ($body === null) {
                        return self::errorResponse(400, 'El cuerpo JSON de la solicitud es obligatorio', 'INVALID_JSON');
                    }
                    $updatedDeriv = DerivacionesRepository::updateDerivacionBySuperadmin(
                        $pdo,
                        $derivId,
                        $body,
                        $getCapabilities(),
                        $timezone
                    );
                    return [
                        'status' => 200,
                        'body' => [
                            'ok' => true,
                            'data' => $updatedDeriv,
                        ],
                    ];
                }
                $deletedDeriv = DerivacionesRepository::deleteDerivacionBySuperadmin($pdo, $derivId);
                return [
                    'status' => 200,
                    'body' => [
                        'ok' => true,
                        'id' => $deletedDeriv['id'],
                        'deleted' => true,
                    ],
                ];
            }

            if ($routePath === '/tecnico/derivaciones') {
                AuthRepository::requireRoles($session, ['tecnico']);
                $result = DerivacionesRepository::listDerivacionesForTecnico($pdo, (int) $session['userId'], $query, $getCapabilities());
                return [
                    'status' => 200,
                    'body' => [
                        'ok' => true,
                        'data' => $result['data'],
                        'stats' => $result['stats'],
                    ],
                ];
            }

            if ($routePath === '/tecnico/derivaciones/visto') {
                AuthRepository::requireRoles($session, ['tecnico']);
                if ($body === null) {
                    return self::errorResponse(400, 'El cuerpo JSON de la solicitud es obligatorio', 'INVALID_JSON');
                }
                $result = DerivacionesRepository::markDerivacionesVistoByTecnico(
                    $pdo,
                    (int) $session['userId'],
                    $body,
                    $timezone
                );
                return [
                    'status' => 200,
                    'body' => [
                        'ok' => true,
                        ...$result,
                    ],
                ];
            }

            if ($tecnicoDerivIdParam !== null) {
                AuthRepository::requireRoles($session, ['tecnico']);
                $derivId = CatalogRepository::parseRequiredPositiveId($tecnicoDerivIdParam, 'El ID de derivación es inválido', 'INVALID_ID');
                if ($body === null) {
                    return self::errorResponse(400, 'El cuerpo JSON de la solicitud es obligatorio', 'INVALID_JSON');
                }
                $result = DerivacionesRepository::updateDerivacionByTecnicoWithEvent(
                    $pdo,
                    $derivId,
                    (int) $session['userId'],
                    $body,
                    $getCapabilities(),
                    $timezone
                );
                $updatedDeriv = $result['derivacion'];
                $notifEvent = $result['notificationEvent'] ?? null;
                if (is_array($notifEvent) && class_exists('NotificacionesRepository')) {
                    $tipo = (string) ($notifEvent['tipo'] ?? '');
                    $actorNombre = trim((string) ($notifEvent['actorNombre'] ?? 'Operaciones'));
                    $comentario = trim((string) ($notifEvent['comentario'] ?? ''));
                    $idEvento = trim((string) ($updatedDeriv['idEvento'] ?? $updatedDeriv['correlativo'] ?? ('#' . ($updatedDeriv['id'] ?? ''))));
                    $contextParts = array_values(array_filter([
                        trim((string) ($updatedDeriv['tipoFalla'] ?? '')),
                        trim((string) ($updatedDeriv['olt'] ?? '')),
                    ], static fn (string $s): bool => $s !== ''));
                    $contextSuffix = $contextParts !== [] ? ' (' . implode(' · ', $contextParts) . ')' : '';
                    $commentSuffix = $comentario !== '' ? ' · "' . $comentario . '"' : '';

                    $titulo = 'Actualización de Operaciones · ' . $idEvento;
                    $mensaje = $actorNombre . ' actualizó la orden' . $contextSuffix;
                    if ($tipo === 'operaciones_finalizada') {
                        $titulo = 'Operaciones finalizó · ' . $idEvento;
                        $mensaje = $actorNombre . ' marcó como finalizada la orden' . $contextSuffix . $commentSuffix;
                    } elseif ($tipo === 'operaciones_recibida') {
                        $titulo = 'Operaciones recibió · ' . $idEvento;
                        $mensaje = $actorNombre . ' marcó como recibida la orden' . $contextSuffix . $commentSuffix;
                    } elseif ($tipo === 'operaciones_comentario') {
                        $titulo = 'Comentario de Operaciones · ' . $idEvento;
                        $mensaje = $actorNombre . ': ' . $comentario;
                    }

                    NotificacionesRepository::saveNotificacion($pdo, [
                        'tipo' => $tipo,
                        'categoria' => 'operaciones',
                        'destinoRol' => 'noc',
                        'titulo' => $titulo,
                        'mensaje' => $mensaje,
                        'actorUsuarioId' => $notifEvent['actorUsuarioId'] ?? null,
                        'actorNombre' => $actorNombre,
                        'derivacionId' => (int) ($updatedDeriv['id'] ?? 0),
                        'correlativo' => (string) ($updatedDeriv['correlativo'] ?? ''),
                        'payload' => [
                            'derivacionId' => (int) ($updatedDeriv['id'] ?? 0),
                            'correlativo' => (string) ($updatedDeriv['correlativo'] ?? ''),
                            'idEvento' => (string) ($updatedDeriv['idEvento'] ?? ''),
                            'tipoFalla' => (string) ($updatedDeriv['tipoFalla'] ?? ''),
                            'olt' => (string) ($updatedDeriv['olt'] ?? ''),
                            'cajaNap' => (string) ($updatedDeriv['cajaNap'] ?? ''),
                            'areaDerivada' => (string) ($updatedDeriv['areaDerivada'] ?? ''),
                            'estado' => (string) ($updatedDeriv['estado'] ?? ''),
                            'actorUsuarioId' => $notifEvent['actorUsuarioId'] ?? null,
                            'actorNombre' => $actorNombre,
                            'recibidoPorNombre' => $updatedDeriv['recibidoPorNombre'] ?? null,
                            'recibidoAt' => $updatedDeriv['recibidoAt'] ?? null,
                            'comentario' => $comentario,
                            'comentarioAt' => $updatedDeriv['comentarioAt'] ?? null,
                        ],
                    ], $timezone);
                }
                return [
                    'status' => 200,
                    'body' => [
                        'ok' => true,
                        'data' => $updatedDeriv,
                    ],
                ];
            }

            if ($routePath === '/push/subscribe') {
                return [
                    'status' => 200,
                    'body' => ['ok' => true, 'subscribed' => false, 'configured' => false],
                ];
            }

            if ($routePath === '/push/unsubscribe') {
                return [
                    'status' => 200,
                    'body' => ['ok' => true, 'unsubscribed' => true, 'deleted' => false],
                ];
            }

            if ($ordenSaeIdParam !== null) {
                AuthRepository::requireRoles($session, ['superadmin']);
                $deletedOrden = OrdenSaeRepository::deleteOrden($pdo, $ordenSaeIdParam);
                return [
                    'status' => 200,
                    'body' => [
                        'ok' => true,
                        'id' => $deletedOrden['id'],
                        'deleted' => true,
                    ],
                ];
            }

            if ($routePath === '/ordenes-sae') {
                $bearerRole = $session !== null ? strtolower(trim((string) ($session['rol'] ?? ''))) : '';
                $hasBearerAdmin = $session !== null && in_array($bearerRole, ['admin', 'superadmin'], true);
                $hasLegacyAdminHeader = $session === null && strtolower(trim($requestRole)) === 'admin';
                if (!$hasBearerAdmin && !$hasLegacyAdminHeader) {
                    return self::errorResponse(403, 'Acceso restringido a administradores', 'ADMIN_ONLY');
                }

                $syncParam = strtolower(CatalogRepository::readScalarString($query['sync'] ?? null, 'sync'));
                $syncSummary = null;
                if ($syncParam === '1' || $syncParam === 'true') {
                    try {
                        $liveRes = $saeFetcher !== null
                            ? $saeFetcher($config, true)
                            : SaePlusClient::fetchAsignarImprimirOrdenes($config, true);
                        $syncStats = OrdenSaeRepository::syncTrackedOrders(
                            $pdo,
                            $config,
                            is_array($liveRes['orders'] ?? null) ? $liveRes['orders'] : []
                        );
                        $syncSummary = array_merge(['attempted' => true, 'ok' => true], $syncStats);
                    } catch (Throwable $syncErr) {
                        error_log('[NOC /ordenes-sae sync] ' . $syncErr->getMessage());
                        $syncSummary = [
                            'attempted' => true,
                            'ok' => false,
                            'trackedAdded' => 0,
                            'checked' => 0,
                            'finalizedSaved' => 0,
                            'cancelledStopped' => 0,
                            'expiredStopped' => 0,
                            'error' => $syncErr->getMessage(),
                        ];
                    }
                }

                $result = OrdenSaeRepository::list($pdo, $query);
                $bodyOut = [
                    'ok' => true,
                    'data' => $result['data'],
                    'stats' => $result['stats'],
                ];
                if ($syncSummary !== null) {
                    $bodyOut['sync'] = $syncSummary;
                }
                return [
                    'status' => 200,
                    'body' => $bodyOut,
                ];
            }

            if ($routePath === '/health') {
                $pingStmt = $pdo->prepare('SELECT 1');
                $pingStmt->execute();
                return [
                    'status' => 200,
                    'body' => [
                        'ok' => true,
                        'database' => 'connected',
                        'capabilities' => $getCapabilities(),
                    ],
                ];
            }

            if ($routePath === '/catalogs') {
                return [
                    'status' => 200,
                    'body' => [
                        'ok' => true,
                        'data' => CatalogRepository::getAll($pdo),
                    ],
                ];
            }

            if (preg_match('#^/catalogs/(analistas|equipos|tipos-falla)$#', $routePath, $staticCatalogMatch) === 1) {
                $resource = $staticCatalogMatch[1];
                if ($httpMethod === 'GET') {
                    $allCatalogs = CatalogRepository::getAll($pdo);
                    $key = $resource === 'tipos-falla' ? 'tiposFalla' : $resource;
                    return [
                        'status' => 200,
                        'body' => [
                            'ok' => true,
                            'data' => $allCatalogs[$key],
                        ],
                    ];
                }

                if ($body === null) {
                    return self::errorResponse(400, 'El cuerpo JSON de la solicitud es obligatorio', 'INVALID_JSON');
                }

                $created = match ($resource) {
                    'analistas' => CatalogRepository::createAnalista($pdo, $body),
                    'equipos' => CatalogRepository::createEquipo(
                        $pdo,
                        $body,
                        isset($getCapabilities()['equipoDescMaxLength']) ? (int) $getCapabilities()['equipoDescMaxLength'] : 150
                    ),
                    'tipos-falla' => CatalogRepository::createTipoFalla($pdo, $body),
                };

                return [
                    'status' => 201,
                    'body' => [
                        'ok' => true,
                        'data' => $created,
                    ],
                ];
            }

            if ($catalogResource !== null && $catalogIdParam !== null) {
                $itemId = CatalogRepository::parseRequiredPositiveId($catalogIdParam, 'El ID del catálogo es inválido', 'INVALID_ID');

                if ($httpMethod === 'PUT') {
                    if ($body === null) {
                        return self::errorResponse(400, 'El cuerpo JSON de la solicitud es obligatorio', 'INVALID_JSON');
                    }

                    $updated = match ($catalogResource) {
                        'analistas' => CatalogRepository::updateAnalista($pdo, $itemId, $body),
                        'equipos' => CatalogRepository::updateEquipo(
                            $pdo,
                            $itemId,
                            $body,
                            isset($getCapabilities()['equipoDescMaxLength']) ? (int) $getCapabilities()['equipoDescMaxLength'] : 150
                        ),
                        'tipos-falla' => CatalogRepository::updateTipoFalla($pdo, $itemId, $body),
                    };

                    return [
                        'status' => 200,
                        'body' => [
                            'ok' => true,
                            'data' => $updated,
                        ],
                    ];
                }

                $deleted = match ($catalogResource) {
                    'analistas' => CatalogRepository::deleteAnalista($pdo, $itemId),
                    'equipos' => CatalogRepository::deleteEquipo($pdo, $itemId),
                    'tipos-falla' => CatalogRepository::deleteTipoFalla($pdo, $itemId),
                };

                return [
                    'status' => 200,
                    'body' => [
                        'ok' => true,
                        'id' => $deleted['id'],
                        'deleted' => true,
                    ],
                ];
            }

            if ($routePath === '/stats') {
                return [
                    'status' => 200,
                    'body' => [
                        'ok' => true,
                        'data' => RegistroRepository::getStats($pdo),
                    ],
                ];
            }

            if ($routePath === '/next-id') {
                $next = RegistroRepository::allocateNextCorrelativo($pdo, $getCapabilities());
                return [
                    'status' => 200,
                    'body' => [
                        'ok' => true,
                        'corr' => $next['corr'],
                        'id' => $next['id'],
                    ],
                ];
            }

            if ($corrParam !== null) {
                if ($httpMethod === 'PUT') {
                    AuthRepository::requireRoles($session, ['superadmin']);
                    if ($body === null) {
                        return self::errorResponse(400, 'El cuerpo JSON de la solicitud es obligatorio', 'INVALID_JSON');
                    }
                    $updatedEvent = RegistroRepository::updateEvent($pdo, $corrParam, $body, $getCapabilities(), $timezone);
                    return [
                        'status' => 200,
                        'body' => [
                            'ok' => true,
                            'corr' => $updatedEvent['corr'],
                            'data' => $updatedEvent['data'],
                        ],
                    ];
                }
                if ($httpMethod === 'DELETE') {
                    AuthRepository::requireRoles($session, ['superadmin']);
                    $deletedEvent = RegistroRepository::deleteEvent($pdo, $corrParam);
                    return [
                        'status' => 200,
                        'body' => [
                            'ok' => true,
                            'corr' => $deletedEvent['corr'],
                            'deleted' => true,
                            'deletedRows' => $deletedEvent['deletedRows'],
                        ],
                    ];
                }
                $rows = RegistroRepository::findByCorrelativo($pdo, $corrParam, $getCapabilities(), $timezone);
                if ($rows === []) {
                    return self::errorResponse(404, 'Evento no encontrado', 'NOT_FOUND');
                }
                return [
                    'status' => 200,
                    'body' => [
                        'ok' => true,
                        'data' => $rows,
                    ],
                ];
            }

            if ($routePath === '/registros') {
                if ($httpMethod === 'GET') {
                    $result = RegistroRepository::list($pdo, $query, $getCapabilities(), $timezone);
                    return [
                        'status' => 200,
                        'body' => [
                            'ok' => true,
                            'data' => $result['data'],
                            'maxId' => $result['maxId'],
                            'totalCount' => $result['totalCount'],
                        ],
                    ];
                }

                if ($body === null) {
                    return self::errorResponse(400, 'El cuerpo JSON de la solicitud es obligatorio', 'INVALID_JSON');
                }

                $created = RegistroRepository::create($pdo, $body, $getCapabilities(), $timezone);
                return [
                    'status' => !empty($created['deduplicated']) ? 200 : 201,
                    'body' => [
                        'ok' => true,
                        'data' => $created['data'],
                        'id' => $created['id'],
                        'corr' => $created['corr'],
                        'reassigned' => $created['reassigned'],
                        'deduplicated' => $created['deduplicated'],
                    ],
                ];
            }

            if ($routePath === '/cierres') {
                $jsonPath = isset($config['cierres_json_path']) && is_string($config['cierres_json_path']) && trim($config['cierres_json_path']) !== ''
                    ? trim($config['cierres_json_path'])
                    : null;

                if ($httpMethod === 'GET') {
                    $limit = self::parseOptionalPositiveLimit($query['limit'] ?? null, 30);
                    $month = CatalogRepository::readScalarString($query['month'] ?? null, 'month');
                    $result = CierreRepository::list(
                        $pdo,
                        $getCapabilities(),
                        $limit,
                        $jsonPath,
                        $month !== '' ? $month : null
                    );
                    $resBody = [
                        'ok' => true,
                        'data' => $result['data'],
                        'migrationRequired' => $result['migrationRequired'],
                    ];
                    if (array_key_exists('storage', $result)) {
                        $resBody['storage'] = $result['storage'];
                    }
                    return [
                        'status' => 200,
                        'body' => $resBody,
                    ];
                }

                if ($body === null) {
                    return self::errorResponse(400, 'El cuerpo JSON de la solicitud es obligatorio', 'INVALID_JSON');
                }

                $created = CierreRepository::create($pdo, $body, $getCapabilities(), $jsonPath, $timezone);
                return [
                    'status' => 201,
                    'body' => [
                        'ok' => true,
                        'id' => $created['id'],
                        'persisted' => $created['persisted'],
                        'storage' => $created['storage'],
                        'data' => $created['data'],
                    ],
                ];
            }

            return self::errorResponse(404, 'Ruta no encontrada', 'NOT_FOUND');
        } catch (HttpException $e) {
            return self::fromHttpException($e);
        }
    }

    private static function parseOptionalPositiveLimit(mixed $rawLimit, int $default): int
    {
        $limitStr = CatalogRepository::readScalarString($rawLimit, 'limit');
        if ($limitStr === '') {
            return $default;
        }
        if (preg_match('/^\d+$/', $limitStr) !== 1 || (int) $limitStr <= 0) {
            throw new HttpException(400, 'El parámetro limit es inválido', 'INVALID_FILTER');
        }
        return (int) $limitStr;
    }

    /**
     * @param array<string, mixed> $details
     * @return array{status: int, body: array<string, mixed>}
     */
    private static function errorResponse(
        int $status,
        string $message,
        ?string $code = null,
        array $details = []
    ): array {
        $body = [
            'ok' => false,
            'error' => $message,
        ];
        if ($code !== null && $code !== '') {
            $body['code'] = $code;
        }
        if ($details !== []) {
            $body['details'] = $details;
        }

        return [
            'status' => $status,
            'body' => $body,
        ];
    }

    private static function normalizeSlashes(string $path): string
    {
        $slashed = str_replace('\\', '/', trim($path));
        $collapsed = preg_replace('#/+#', '/', $slashed);
        $clean = $collapsed !== null ? $collapsed : $slashed;
        return '/' . ltrim($clean, '/');
    }

    private static function stripRoutePrefix(string $path, string $prefix): ?string
    {
        if ($prefix === '' || $prefix === '/') {
            return null;
        }
        if (strcasecmp($path, $prefix) === 0) {
            return '/';
        }
        $prefixWithSlash = $prefix . '/';
        if (strncasecmp($path, $prefixWithSlash, strlen($prefixWithSlash)) === 0) {
            $rest = substr($path, strlen($prefix));
            return $rest === '' ? '/' : $rest;
        }
        if (function_exists('mb_strtolower') && function_exists('mb_strlen') && function_exists('mb_substr')) {
            $pathLower = mb_strtolower($path, 'UTF-8');
            $prefixLower = mb_strtolower($prefix, 'UTF-8');
            if ($pathLower === $prefixLower) {
                return '/';
            }
            $prefixLen = mb_strlen($prefix, 'UTF-8');
            if (
                mb_strlen($prefixLower, 'UTF-8') === $prefixLen
                && str_starts_with($pathLower, $prefixLower . '/')
            ) {
                $rest = mb_substr($path, $prefixLen, null, 'UTF-8');
                return $rest === '' ? '/' : $rest;
            }
        }
        return null;
    }

    private static function trimTrailingSlash(string $path): string
    {
        if ($path === '' || $path === '/') {
            return '/';
        }
        $trimmed = rtrim($path, '/');
        return $trimmed === '' ? '/' : $trimmed;
    }
}
