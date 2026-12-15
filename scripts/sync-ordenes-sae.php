<?php
declare(strict_types=1);

/**
 * Script CLI para sincronizar órdenes SaePlus pendientes hacia `ordenes_sae` en entornos XAMPP/PHP.
 * Uso recomendado con el Programador de Tareas o cron cada 2-5 minutos:
 *   C:\xampp\php\php.exe scripts/sync-ordenes-sae.php
 */

$rootDir = dirname(__DIR__);
$srcDir = $rootDir . '/api/src';

require_once $srcDir . '/HttpException.php';
require_once $srcDir . '/Config.php';
require_once $srcDir . '/Database.php';
require_once $srcDir . '/SchemaInspector.php';
require_once $srcDir . '/RecordMapper.php';
require_once $srcDir . '/CatalogRepository.php';
require_once $srcDir . '/SaePlusClient.php';
require_once $srcDir . '/OrdenSaeRepository.php';

try {
    $config = Config::load();
    $timezone = trim((string) ($config['timezone'] ?? ''));
    if ($timezone === '') {
        $timezone = 'America/Caracas';
    }
    if (!@date_default_timezone_set($timezone)) {
        date_default_timezone_set('America/Caracas');
    }

    $pdo = Database::createPdo($config);
    $liveRes = SaePlusClient::fetchAsignarImprimirOrdenes($config, true);
    $orders = is_array($liveRes['orders'] ?? null) ? $liveRes['orders'] : [];
    $syncStats = OrdenSaeRepository::syncTrackedOrders($pdo, $config, $orders);

    $out = array_merge([
        'ok' => true,
        'fetched' => count($orders),
        'timestamp' => gmdate('c'),
    ], $syncStats);

    echo json_encode($out, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) . PHP_EOL;
    exit(0);
} catch (Throwable $e) {
    fwrite(
        STDERR,
        json_encode([
            'ok' => false,
            'error' => $e->getMessage(),
            'timestamp' => gmdate('c'),
        ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) . PHP_EOL
    );
    exit(1);
}
