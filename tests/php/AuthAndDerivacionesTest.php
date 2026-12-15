<?php
declare(strict_types=1);

$srcDir = dirname(__DIR__, 2) . '/api/src';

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
require_once $srcDir . '/DerivacionesRepository.php';
require_once $srcDir . '/Router.php';
require_once __DIR__ . '/RouterTest.php';

function authTest_caps(): array
{
    return [
        'hasAcciones' => true,
        'hasFechaAccion' => true,
        'hasCreatedAt' => true,
        'hasClientUid' => true,
        'hasFechaActualizacion' => false,
        'hasObservacionActualizacion' => false,
        'hasCierresTable' => true,
        'hasCorrelativoSeq' => true,
        'coordenadasMaxLength' => null,
        'equipoDescMaxLength' => 150,
    ];
}

test('PHP AuthRepository & UserRepository: login, superadmin protection, clave rotation, and 401 revocation', function (): void {
    $pdo = routerTest_createEnhancedPdo();
    $config = ['timezone' => 'America/Caracas', 'auth_token_secret' => 'php-test-secret'];
    $caps = authTest_caps();

    // Seeded users login
    $superRes = Router::dispatch('POST', '/auth/login', [], ['clave' => '31241', 'scope' => 'noc'], $pdo, $config, $caps);
    assertSame(200, $superRes['status']);
    assertSame('superadmin', $superRes['body']['user']['rol']);
    $superToken = (string) $superRes['body']['token'];

    $adminRes = Router::dispatch('POST', '/auth/login', [], ['clave' => 'wave2026', 'scope' => 'noc'], $pdo, $config, $caps);
    assertSame(200, $adminRes['status']);
    assertSame('admin', $adminRes['body']['user']['rol']);
    $adminToken = (string) $adminRes['body']['token'];

    $anaRes = Router::dispatch('POST', '/auth/login', [], ['clave' => 'wave123', 'scope' => 'noc'], $pdo, $config, $caps);
    assertSame(200, $anaRes['status']);
    assertSame('analista', $anaRes['body']['user']['rol']);
    $anaToken = (string) $anaRes['body']['token'];

    // Admin cannot see superadmin in GET /usuarios
    $listByAdmin = Router::dispatch('GET', '/usuarios', [], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $adminToken);
    assertSame(200, $listByAdmin['status']);
    foreach ($listByAdmin['body']['data'] as $u) {
        assertTrue($u['rol'] !== 'superadmin', 'admin must never see superadmin');
    }

    // Admin cannot create, update, or delete superadmin
    $createSuper = Router::dispatch('POST', '/usuarios', [], [
        'nombre' => 'Otro Super',
        'rol' => 'superadmin',
        'clave' => '99999',
    ], $pdo, $config, $caps, null, null, '', 'Bearer ' . $adminToken);
    assertSame(403, $createSuper['status']);
    assertSame('FORBIDDEN_SUPERADMIN', $createSuper['body']['code']);

    $updSuper = Router::dispatch('PUT', '/usuarios/1', [], ['clave' => '00000'], $pdo, $config, $caps, null, null, '', 'Bearer ' . $adminToken);
    assertSame(403, $updSuper['status']);
    assertSame('FORBIDDEN_SUPERADMIN', $updSuper['body']['code']);

    $delSuper = Router::dispatch('DELETE', '/usuarios/1', [], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $adminToken);
    assertSame(403, $delSuper['status']);
    assertSame('FORBIDDEN_SUPERADMIN', $delSuper['body']['code']);

    // Superadmin can list all including superadmin
    $listBySuper = Router::dispatch('GET', '/usuarios', [], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $superToken);
    assertSame(200, $listBySuper['status']);
    assertSame('superadmin', $listBySuper['body']['data'][0]['rol']);

    // Admin creates technician, rotates clave, and verifies revocation
    $createTech = Router::dispatch('POST', '/usuarios', [], [
        'nombre' => 'Carlos Campo',
        'rol' => 'tecnico',
        'area' => 'Planta Externa',
        'clave' => 'tec111',
    ], $pdo, $config, $caps, null, null, '', 'Bearer ' . $adminToken);
    assertSame(201, $createTech['status']);
    $techId = (int) $createTech['body']['data']['id'];

    // Technician rejected on scope=noc
    $wrongScope = Router::dispatch('POST', '/auth/login', [], ['clave' => 'tec111', 'scope' => 'noc'], $pdo, $config, $caps);
    assertSame(403, $wrongScope['status']);
    assertSame('INVALID_PORTAL_ROLE', $wrongScope['body']['code']);

    // Technician logs in on scope=tecnico
    $techLogin = Router::dispatch('POST', '/auth/login', [], ['clave' => 'tec111', 'scope' => 'tecnico'], $pdo, $config, $caps);
    assertSame(200, $techLogin['status']);
    $techToken = (string) $techLogin['body']['token'];

    // Rotate clave
    $rotRes = Router::dispatch('PUT', '/usuarios/' . $techId, [], ['clave' => 'tec222'], $pdo, $config, $caps, null, null, '', 'Bearer ' . $adminToken);
    assertSame(200, $rotRes['status']);
    $oldLogin = Router::dispatch('POST', '/auth/login', [], ['clave' => 'tec111', 'scope' => 'tecnico'], $pdo, $config, $caps);
    assertSame(401, $oldLogin['status']);

    // Deactivate technician -> existing unexpired token immediately returns 401
    $deactRes = Router::dispatch('PUT', '/usuarios/' . $techId, [], ['activo' => false], $pdo, $config, $caps, null, null, '', 'Bearer ' . $adminToken);
    assertSame(200, $deactRes['status']);
    $meAfterDeact = Router::dispatch('GET', '/auth/me', [], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $techToken);
    assertSame(401, $meAfterDeact['status']);

    // Analista blocked from /usuarios
    $anaUsers = Router::dispatch('GET', '/usuarios', [], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $anaToken);
    assertSame(403, $anaUsers['status']);
});

test('PHP DerivacionesRepository: atomic remit, 409 duplicate, technician scoping, and NOC route blocking', function (): void {
    $pdo = routerTest_createEnhancedPdo();
    $config = ['timezone' => 'America/Caracas', 'auth_token_secret' => 'php-test-secret'];
    $caps = authTest_caps();

    $adminRes = Router::dispatch('POST', '/auth/login', [], ['clave' => 'wave2026', 'scope' => 'noc'], $pdo, $config, $caps);
    $adminToken = (string) $adminRes['body']['token'];
    $anaRes = Router::dispatch('POST', '/auth/login', [], ['clave' => 'wave123', 'scope' => 'noc'], $pdo, $config, $caps);
    $anaToken = (string) $anaRes['body']['token'];

    $techA = Router::dispatch('POST', '/usuarios', [], [
        'nombre' => 'Tec Norte',
        'rol' => 'tecnico',
        'area' => 'Zona Norte',
        'clave' => 'norte123',
    ], $pdo, $config, $caps, null, null, '', 'Bearer ' . $adminToken)['body']['data'];
    $techB = Router::dispatch('POST', '/usuarios', [], [
        'nombre' => 'Tec Sur',
        'rol' => 'tecnico',
        'area' => 'Zona Sur',
        'clave' => 'sur123',
    ], $pdo, $config, $caps, null, null, '', 'Bearer ' . $adminToken)['body']['data'];

    $techAToken = (string) Router::dispatch('POST', '/auth/login', [], ['clave' => 'norte123', 'scope' => 'tecnico'], $pdo, $config, $caps)['body']['token'];
    $techBToken = (string) Router::dispatch('POST', '/auth/login', [], ['clave' => 'sur123', 'scope' => 'tecnico'], $pdo, $config, $caps)['body']['token'];

    // Create active report
    $regRes = Router::dispatch('POST', '/registros', [], [
        'estado' => 'INICIO',
        'fecha' => '2026-12-15',
        'hora' => '09:00',
        'tipoFalla' => 'Afectación OLT',
        'olt' => 'OLT1-N9-R1-ZONA3-MGTA',
        'observacion' => 'Falla en campo',
    ], $pdo, $config, $caps, null, null, '', 'Bearer ' . $anaToken);
    assertSame(201, $regRes['status']);
    $corr = (string) $regRes['body']['corr'];

    // Destinos returns active technicians
    $destRes = Router::dispatch('GET', '/derivaciones/destinos', [], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $anaToken);
    assertSame(200, $destRes['status']);
    assertSame(2, count($destRes['body']['data']));

    // Remitir report -> creates FINALIZACION + derivacion
    $remitRes = Router::dispatch('POST', '/derivaciones', [], [
        'corr' => $corr,
        'tecnicoUsuarioId' => $techA['id'],
        'observacionDerivacion' => 'Revisar nodo',
    ], $pdo, $config, $caps, null, null, '', 'Bearer ' . $anaToken);
    assertSame(201, $remitRes['status']);
    assertSame('FINALIZACION', $remitRes['body']['registroFinalizado']['estado']);
    assertSame('PENDIENTE', $remitRes['body']['data']['estado']);
    assertSame('Zona Norte', $remitRes['body']['data']['areaDerivada']);
    assertSame('Analista NOC', $remitRes['body']['data']['remitidoPor']);
    $derivId = (int) $remitRes['body']['data']['id'];

    // Duplicate remit returns 409
    $dupRemit = Router::dispatch('POST', '/derivaciones', [], [
        'corr' => $corr,
        'tecnicoUsuarioId' => $techA['id'],
        'observacionDerivacion' => 'Segunda',
    ], $pdo, $config, $caps, null, null, '', 'Bearer ' . $anaToken);
    assertSame(409, $dupRemit['status']);
    assertSame('EVENT_ALREADY_FINALIZED', $dupRemit['body']['code']);

    // Technician A sees it, Technician B does not
    $listA = Router::dispatch('GET', '/tecnico/derivaciones', [], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $techAToken);
    assertSame(200, $listA['status']);
    assertSame(1, count($listA['body']['data']));

    $listB = Router::dispatch('GET', '/tecnico/derivaciones', [], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $techBToken);
    assertSame(200, $listB['status']);
    assertSame(0, count($listB['body']['data']));

    // Technician B cannot PATCH Technician A's derivation
    $patchByB = Router::dispatch('PATCH', '/tecnico/derivaciones/' . $derivId, [], [
        'estado' => 'RESUELTO',
        'observacionArea' => 'Intruso',
    ], $pdo, $config, $caps, null, null, '', 'Bearer ' . $techBToken);
    assertSame(403, $patchByB['status']);

    // Technician A marks derivation as visto once (preserving first-seen timestamp)
    $vistoByB = Router::dispatch('POST', '/tecnico/derivaciones/visto', [], ['ids' => [$derivId]], $pdo, $config, $caps, null, null, '', 'Bearer ' . $techBToken);
    assertSame(200, $vistoByB['status']);
    assertSame(0, $vistoByB['body']['updatedCount']);

    $vistoByA1 = Router::dispatch('POST', '/tecnico/derivaciones/visto', [], ['ids' => [$derivId]], $pdo, $config, $caps, null, null, '', 'Bearer ' . $techAToken);
    assertSame(200, $vistoByA1['status']);
    assertSame(1, $vistoByA1['body']['updatedCount']);
    $firstVisto = (string) $vistoByA1['body']['vistoAt'];
    assertSame(true, $firstVisto !== '');

    $vistoByA2 = Router::dispatch('POST', '/tecnico/derivaciones/visto', [], ['ids' => [$derivId]], $pdo, $config, $caps, null, null, '', 'Bearer ' . $techAToken);
    assertSame(200, $vistoByA2['status']);
    assertSame(0, $vistoByA2['body']['updatedCount']);

    // Technician A adds comment only -> preserves PENDIENTE estado and recibidoAt = null
    $commentByA = Router::dispatch('PATCH', '/tecnico/derivaciones/' . $derivId, [], [
        'observacionArea' => 'Revisando manga en poste 4',
    ], $pdo, $config, $caps, null, null, '', 'Bearer ' . $techAToken);
    assertSame(200, $commentByA['status']);
    assertSame('PENDIENTE', $commentByA['body']['data']['estado']);
    assertSame('Revisando manga en poste 4', $commentByA['body']['data']['observacionArea']);
    assertSame(null, $commentByA['body']['data']['recibidoAt']);

    // Technician A confirms receipt via single button ({ estado: 'EN_PROCESO', recibido: true })
    $patchByA = Router::dispatch('PATCH', '/tecnico/derivaciones/' . $derivId, [], [
        'estado' => 'EN_PROCESO',
        'recibido' => true,
        'observacionArea' => 'Empalme en revisión',
    ], $pdo, $config, $caps, null, null, '', 'Bearer ' . $techAToken);
    assertSame(200, $patchByA['status']);
    assertSame('EN_PROCESO', $patchByA['body']['data']['estado']);
    $recibidoAt = $patchByA['body']['data']['recibidoAt'] ?? '';
    assertTrue($recibidoAt !== '', 'Recibido timestamp should be stamped');

    // Technician A finalizes the order ({ estado: 'RESUELTO', finalizado: true })
    $finalizeByA = Router::dispatch('PATCH', '/tecnico/derivaciones/' . $derivId, [], [
        'estado' => 'RESUELTO',
        'finalizado' => true,
        'observacionArea' => 'Empalme listo',
    ], $pdo, $config, $caps, null, null, '', 'Bearer ' . $techAToken);
    assertSame(200, $finalizeByA['status']);
    assertSame('RESUELTO', $finalizeByA['body']['data']['estado']);
    assertSame($recibidoAt, $finalizeByA['body']['data']['recibidoAt'] ?? '');
    assertTrue(($finalizeByA['body']['data']['registroAreaDerivada'] ?? '') !== '', 'Finalized timestamp should be stamped');
    assertSame('Empalme listo', $finalizeByA['body']['data']['observacionArea']);
    assertSame($firstVisto, $finalizeByA['body']['data']['vistoAt']);
    assertSame(true, trim((string) ($finalizeByA['body']['data']['recibidoAt'] ?? '')) !== '');

    // NOC sees update, vistoAt, and recibidoAt in GET /derivaciones
    $nocList = Router::dispatch('GET', '/derivaciones', [], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $anaToken);
    assertSame(200, $nocList['status']);
    assertSame(1, $nocList['body']['stats']['resuelto']);
    assertSame($firstVisto, $nocList['body']['data'][0]['vistoAt']);
    assertSame($patchByA['body']['data']['recibidoAt'], $nocList['body']['data'][0]['recibidoAt']);

    // Technician blocked from all NOC endpoints
    foreach (['/noc/ordenes', '/adminolt/status', '/registros', '/catalogs', '/usuarios', '/derivaciones', '/cierres'] as $blockedPath) {
        $blocked = Router::dispatch('GET', $blockedPath, [], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $techAToken);
        assertSame(403, $blocked['status'], "Expected 403 for tecnico on {$blockedPath}");
        assertSame('FORBIDDEN_ROLE', $blocked['body']['code']);
    }

    // Superadmin-only edit, hide/show, and delete of derivaciones
    $superRes = Router::dispatch('POST', '/auth/login', [], ['clave' => '31241', 'scope' => 'noc'], $pdo, $config, $caps);
    $superToken = (string) $superRes['body']['token'];

    foreach ([$adminToken, $anaToken] as $nonSuperToken) {
        $denyPut = Router::dispatch('PUT', '/derivaciones/' . $derivId, [], ['oculto' => true], $pdo, $config, $caps, null, null, '', 'Bearer ' . $nonSuperToken);
        assertSame(403, $denyPut['status']);
        assertSame('FORBIDDEN_ROLE', $denyPut['body']['code']);

        $denyDel = Router::dispatch('DELETE', '/derivaciones/' . $derivId, [], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $nonSuperToken);
        assertSame(403, $denyDel['status']);
        assertSame('FORBIDDEN_ROLE', $denyDel['body']['code']);
    }

    $superEdit = Router::dispatch('PUT', '/derivaciones/' . $derivId, [], [
        'tecnicoUsuarioId' => $techB['id'],
        'remitidoPor' => 'Supervisor NOC',
        'estado' => 'EN_PROCESO',
        'observacionDerivacion' => 'Reasignado a Zona Sur',
        'observacionArea' => 'En ruta',
        'oculto' => true,
    ], $pdo, $config, $caps, null, null, '', 'Bearer ' . $superToken);
    assertSame(200, $superEdit['status']);
    assertSame((int) $techB['id'], $superEdit['body']['data']['tecnicoUsuarioId']);
    assertSame('Zona Sur', $superEdit['body']['data']['areaDerivada']);
    assertSame('EN_PROCESO', $superEdit['body']['data']['estado']);
    assertSame(true, $superEdit['body']['data']['oculto']);

    // Hidden record is excluded from admin?include_hidden=1 and technician portal
    $adminHiddenList = Router::dispatch('GET', '/derivaciones', ['include_hidden' => '1'], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $adminToken);
    assertSame(200, $adminHiddenList['status']);
    assertSame(0, count($adminHiddenList['body']['data']));

    $techBHiddenList = Router::dispatch('GET', '/tecnico/derivaciones', [], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $techBToken);
    assertSame(200, $techBHiddenList['status']);
    assertSame(0, count($techBHiddenList['body']['data']));

    $superHiddenList = Router::dispatch('GET', '/derivaciones', ['include_hidden' => '1'], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $superToken);
    assertSame(200, $superHiddenList['status']);
    assertSame(1, count($superHiddenList['body']['data']));
    assertSame(1, $superHiddenList['body']['stats']['ocultos']);

    // Unhide
    $superUnhide = Router::dispatch('PUT', '/derivaciones/' . $derivId, [], ['oculto' => false], $pdo, $config, $caps, null, null, '', 'Bearer ' . $superToken);
    assertSame(200, $superUnhide['status']);
    assertSame(false, $superUnhide['body']['data']['oculto']);

    $techBVisibleList = Router::dispatch('GET', '/tecnico/derivaciones', [], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $techBToken);
    assertSame(1, count($techBVisibleList['body']['data']));

    // Delete
    $superDel = Router::dispatch('DELETE', '/derivaciones/' . $derivId, [], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $superToken);
    assertSame(200, $superDel['status']);
    assertSame(true, $superDel['body']['deleted']);

    $afterDel = Router::dispatch('GET', '/derivaciones', ['include_hidden' => '1'], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $superToken);
    assertSame(0, count($afterDel['body']['data']));
});
