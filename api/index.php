<?php
declare(strict_types=1);

@ini_set('display_errors', '0');

$srcDir = __DIR__ . '/src';
require_once $srcDir . '/HttpException.php';
require_once $srcDir . '/Config.php';
require_once $srcDir . '/Database.php';
require_once $srcDir . '/SchemaInspector.php';
require_once $srcDir . '/RecordMapper.php';
require_once $srcDir . '/CatalogRepository.php';
require_once $srcDir . '/RegistroRepository.php';
require_once $srcDir . '/CierreJsonStore.php';
require_once $srcDir . '/CierreRepository.php';
require_once $srcDir . '/OrdenSaeRepository.php';
require_once $srcDir . '/SaePlusClient.php';
require_once $srcDir . '/AdminOltClient.php';
require_once $srcDir . '/AuthRepository.php';
require_once $srcDir . '/UserRepository.php';
require_once $srcDir . '/NotificacionesRepository.php';
require_once $srcDir . '/DerivacionesRepository.php';
require_once $srcDir . '/Router.php';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

$sendJson = static function (int $status, array $payload): void {
    http_response_code($status);
    $encoded = json_encode(
        $payload,
        JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE
    );
    if ($encoded === false) {
        http_response_code(500);
        echo '{"ok":false,"error":"Error interno del servidor","code":"INTERNAL_ERROR"}';
        return;
    }
    echo $encoded;
};

try {
    $config = Config::load();

    $rawTimezone = trim((string) ($config['timezone'] ?? ''));
    $timezone = $rawTimezone !== '' ? $rawTimezone : 'America/Caracas';
    if (!@date_default_timezone_set($timezone)) {
        date_default_timezone_set('America/Caracas');
    }

    $requestOrigin = isset($_SERVER['HTTP_ORIGIN']) ? (string) $_SERVER['HTTP_ORIGIN'] : null;
    $allowedOrigins = is_array($config['cors_allowed_origins'] ?? null)
        ? $config['cors_allowed_origins']
        : ['*'];
    $corsOrigin = Router::resolveCorsOrigin($requestOrigin, $allowedOrigins);

    if ($corsOrigin !== null) {
        header('Access-Control-Allow-Origin: ' . $corsOrigin);
    }
    if ($corsOrigin !== '*') {
        header('Vary: Origin');
    }
    header('Access-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE, OPTIONS');
    header('Access-Control-Allow-Headers: Content-Type, Accept, Authorization, X-Noc-Role');

    $method = strtoupper(trim((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET')));
    if ($method === 'OPTIONS') {
        http_response_code(204);
    } else {
        $body = null;
        if (in_array($method, ['POST', 'PUT', 'PATCH'], true)) {
            $rawInput = file_get_contents('php://input');
            $body = Router::parseJsonBody($rawInput === false ? '' : $rawInput);
        }

        $requestUri = (string) ($_SERVER['REQUEST_URI'] ?? '/');
        $scriptName = (string) ($_SERVER['SCRIPT_NAME'] ?? '/api/index.php');
        $path = Router::normalizePath($requestUri, $scriptName);

        $pdo = null;
        if ($path === '/noc/ordenes' || $path === '/push/public-key') {
            try {
                $pdo = Database::createPdo($config);
            } catch (Throwable) {
                $pdo = null;
            }
        } elseif ($path !== '/adminolt/status') {
            $pdo = Database::createPdo($config);
        }

        $authHeader = '';
        if (isset($_SERVER['HTTP_AUTHORIZATION']) && trim((string) $_SERVER['HTTP_AUTHORIZATION']) !== '') {
            $authHeader = (string) $_SERVER['HTTP_AUTHORIZATION'];
        } elseif (isset($_SERVER['REDIRECT_HTTP_AUTHORIZATION']) && trim((string) $_SERVER['REDIRECT_HTTP_AUTHORIZATION']) !== '') {
            $authHeader = (string) $_SERVER['REDIRECT_HTTP_AUTHORIZATION'];
        } elseif (function_exists('getallheaders')) {
            $allHeaders = getallheaders();
            if (is_array($allHeaders)) {
                foreach ($allHeaders as $hName => $hVal) {
                    if (strcasecmp((string) $hName, 'Authorization') === 0 && trim((string) $hVal) !== '') {
                        $authHeader = (string) $hVal;
                        break;
                    }
                }
            }
        }

        $requestRole = strtolower(trim((string) ($_SERVER['HTTP_X_NOC_ROLE'] ?? '')));
        $response = Router::dispatch($method, $path, $_GET, $body, $pdo, $config, null, null, null, $requestRole, $authHeader);

        $sendJson($response['status'], $response['body']);
    }
} catch (HttpException $e) {
    $response = Router::fromHttpException($e);
    $sendJson($response['status'], $response['body']);
} catch (Throwable) {
    $sendJson(500, [
        'ok' => false,
        'error' => 'Error interno del servidor',
        'code' => 'INTERNAL_ERROR',
    ]);
}
