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
require_once $srcDir . '/NotificacionesRepository.php';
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

test('PHP superadmin endpoints: DELETE /ordenes-sae/:id and PUT/DELETE /registros/:corr', function (): void {
    $pdo = routerTest_createEnhancedPdo();
    $config = ['timezone' => 'America/Caracas', 'auth_token_secret' => 'php-test-secret'];
    $caps = authTest_caps();

    $superRes = Router::dispatch('POST', '/auth/login', [], ['clave' => '31241', 'scope' => 'noc'], $pdo, $config, $caps);
    $superToken = (string) $superRes['body']['token'];
    $adminRes = Router::dispatch('POST', '/auth/login', [], ['clave' => 'wave2026', 'scope' => 'noc'], $pdo, $config, $caps);
    $adminToken = (string) $adminRes['body']['token'];
    $anaRes = Router::dispatch('POST', '/auth/login', [], ['clave' => 'wave123', 'scope' => 'noc'], $pdo, $config, $caps);
    $anaToken = (string) $anaRes['body']['token'];

    // 1) DELETE /ordenes-sae/:id
    OrdenSaeRepository::ensureTables($pdo);
    $pdo->prepare('INSERT INTO ordenes_sae (descripcion, analista_id, fecha_registro) VALUES (?, ?, ?)')
        ->execute([
            json_encode(['idOrden' => 'PHP-SAE-1', 'nroOrden' => 'WM88001', 'statusOrden' => 'FINALIZADA']),
            2,
            '2026-12-18 10:00:00',
        ]);
    $saeId = (int) $pdo->lastInsertId();
    $pdo->prepare(
        "INSERT INTO ordenes_sae_seguimiento (id_orden, nro_orden, first_seen_at, watch_until, status, ordenes_sae_id) "
        . "VALUES (?, ?, '2026-12-18T14:00:00Z', '2026-12-19T14:00:00Z', 'FINALIZADA', ?)"
    )->execute(['PHP-SAE-1', 'WM88001', $saeId]);

    $denySae = Router::dispatch('DELETE', '/ordenes-sae/' . $saeId, [], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $adminToken);
    assertSame(403, $denySae['status']);

    $okDelSae = Router::dispatch('DELETE', '/ordenes-sae/' . $saeId, [], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $superToken);
    assertSame(200, $okDelSae['status']);
    assertSame(true, $okDelSae['body']['deleted']);
    assertSame(false, $pdo->query('SELECT id FROM ordenes_sae WHERE id = ' . $saeId)->fetch());
    assertSame(null, $pdo->query("SELECT ordenes_sae_id FROM ordenes_sae_seguimiento WHERE id_orden = 'PHP-SAE-1'")->fetchColumn());

    // 2) PUT & DELETE /registros/:corr
    $c1 = Router::dispatch('POST', '/registros', [], [
        'estado' => 'INICIO',
        'analista' => 'Andres Rodriguez',
        'fecha' => '2026-12-18',
        'hora' => '09:00',
        'tipoFalla' => 'Afectación OLT',
        'olt' => 'OLT-1',
        'observacion' => 'Obs inicial',
    ], $pdo, $config, $caps, null, null, '', 'Bearer ' . $anaToken);
    assertSame(201, $c1['status']);
    $corr = (string) $c1['body']['corr'];

    $c2 = Router::dispatch('POST', '/registros', [], [
        'id' => 'EV-A-' . $corr,
        'estado' => 'ACTUALIZACION',
        'analista' => 'Andres Rodriguez',
        'fecha' => '2026-12-18',
        'hora' => '09:00',
        'horaAccion' => '09:20',
        'tipoFalla' => 'Afectación OLT',
        'olt' => 'OLT-1',
        'observacionActualizacion' => 'En sitio',
    ], $pdo, $config, $caps, null, null, '', 'Bearer ' . $anaToken);
    assertSame(201, $c2['status']);

    $denyPutReg = Router::dispatch('PUT', '/registros/' . $corr, [], ['observacion' => 'X'], $pdo, $config, $caps, null, null, '', 'Bearer ' . $adminToken);
    assertSame(403, $denyPutReg['status']);
    $denyDelReg = Router::dispatch('DELETE', '/registros/' . $corr, [], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $adminToken);
    assertSame(403, $denyDelReg['status']);

    $okPutReg = Router::dispatch('PUT', '/registros/' . $corr, [], [
        'estado' => 'FINALIZACION',
        'tipoFalla' => 'LOS Total-OLT',
        'olt' => 'OLT-EDITADA',
        'ticket' => 'TK-77',
        'usuarios' => 30,
        'observacion' => 'Obs editada',
    ], $pdo, $config, $caps, null, null, '', 'Bearer ' . $superToken);
    assertSame(200, $okPutReg['status']);
    assertSame(2, count($okPutReg['body']['data']));
    assertSame('OLT-EDITADA', $okPutReg['body']['data'][0]['olt']);
    assertSame('FINALIZACION', $okPutReg['body']['data'][1]['estado']);
    assertSame('EV-F-' . $corr, $okPutReg['body']['data'][1]['id']);
    assertSame('TK-77', $okPutReg['body']['data'][1]['ticket']);
    assertSame(30, $okPutReg['body']['data'][1]['usuarios']);

    $okDelReg = Router::dispatch('DELETE', '/registros/' . $corr, [], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $superToken);
    assertSame(200, $okDelReg['status']);
    assertSame(true, $okDelReg['body']['deleted']);
    assertSame(2, $okDelReg['body']['deletedRows']);

    $afterDelReg = Router::dispatch('GET', '/registros/' . $corr, [], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $superToken);
    assertSame(404, $afterDelReg['status']);
});

test('PHP department sharing, recibidoPorNombre, comentarioAt, and GET /notificaciones', function (): void {
    $pdo = routerTest_createEnhancedPdo();
    $config = ['timezone' => 'America/Caracas', 'auth_token_secret' => 'php-test-secret'];
    $caps = authTest_caps();

    $adminRes = Router::dispatch('POST', '/auth/login', [], ['clave' => 'wave2026', 'scope' => 'noc'], $pdo, $config, $caps);
    $adminToken = (string) $adminRes['body']['token'];
    $anaRes = Router::dispatch('POST', '/auth/login', [], ['clave' => 'wave123', 'scope' => 'noc'], $pdo, $config, $caps);
    $anaToken = (string) $anaRes['body']['token'];

    $u1 = Router::dispatch('POST', '/usuarios', [], [
        'nombre' => 'Operador Uno',
        'rol' => 'tecnico',
        'area' => 'Operaciones',
        'clave' => 'op-uno-1',
    ], $pdo, $config, $caps, null, null, '', 'Bearer ' . $adminToken);
    assertSame(201, $u1['status']);
    $u1Id = (int) $u1['body']['data']['id'];

    $u2 = Router::dispatch('POST', '/usuarios', [], [
        'nombre' => 'Operador Dos',
        'rol' => 'tecnico',
        'area' => 'Operaciones',
        'clave' => 'op-dos-2',
    ], $pdo, $config, $caps, null, null, '', 'Bearer ' . $adminToken);
    assertSame(201, $u2['status']);

    $uOther = Router::dispatch('POST', '/usuarios', [], [
        'nombre' => 'Empalmador Tres',
        'rol' => 'tecnico',
        'area' => 'Empalme',
        'clave' => 'emp-tres-3',
    ], $pdo, $config, $caps, null, null, '', 'Bearer ' . $adminToken);
    assertSame(201, $uOther['status']);

    $u1Login = Router::dispatch('POST', '/auth/login', [], ['clave' => 'op-uno-1', 'scope' => 'tecnico'], $pdo, $config, $caps);
    $u2Login = Router::dispatch('POST', '/auth/login', [], ['clave' => 'op-dos-2', 'scope' => 'tecnico'], $pdo, $config, $caps);
    $uOtherLogin = Router::dispatch('POST', '/auth/login', [], ['clave' => 'emp-tres-3', 'scope' => 'tecnico'], $pdo, $config, $caps);
    $u1Token = (string) $u1Login['body']['token'];
    $u2Token = (string) $u2Login['body']['token'];
    $uOtherToken = (string) $uOtherLogin['body']['token'];

    $rep = Router::dispatch('POST', '/registros', [], [
        'estado' => 'INICIO',
        'analista' => 'Andres Rodriguez',
        'fecha' => '2026-12-18',
        'hora' => '09:00',
        'tipoFalla' => 'Avería de Red',
        'olt' => 'HUB-CARUPANO',
        'ticket' => 'TK-PHP-1',
        'observacion' => 'Atenuación crítica',
    ], $pdo, $config, $caps, null, null, '', 'Bearer ' . $anaToken);
    assertSame(201, $rep['status']);
    $corr = (string) $rep['body']['corr'];

    $remit = Router::dispatch('POST', '/derivaciones', [], [
        'corr' => $corr,
        'tecnicoUsuarioId' => $u1Id,
        'observacionDerivacion' => 'Revisar en sitio',
    ], $pdo, $config, $caps, null, null, '', 'Bearer ' . $anaToken);
    assertSame(201, $remit['status']);
    $derivId = (int) $remit['body']['data']['id'];

    // U2 (same department Operaciones) sees the order, while Empalme does not
    $listU2 = Router::dispatch('GET', '/tecnico/derivaciones', [], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $u2Token);
    assertSame(200, $listU2['status']);
    assertSame(1, count($listU2['body']['data']));

    $listOther = Router::dispatch('GET', '/tecnico/derivaciones', [], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $uOtherToken);
    assertSame(200, $listOther['status']);
    assertSame(0, count($listOther['body']['data']));

    // U2 confirms recibido -> stamps recibidoPorNombre = Operador Dos
    $recRes = Router::dispatch('PATCH', '/tecnico/derivaciones/' . $derivId, [], [
        'recibido' => true,
    ], $pdo, $config, $caps, null, null, '', 'Bearer ' . $u2Token);
    assertSame(200, $recRes['status']);
    assertSame('Operador Dos', $recRes['body']['data']['recibidoPorNombre']);

    // U1 adds comment -> stamps comentarioAt & comentarioPorNombre = Operador Uno
    $comRes = Router::dispatch('PATCH', '/tecnico/derivaciones/' . $derivId, [], [
        'observacionArea' => 'En sitio trabajando',
    ], $pdo, $config, $caps, null, null, '', 'Bearer ' . $u1Token);
    assertSame(200, $comRes['status']);
    assertSame('Operador Uno', $comRes['body']['data']['comentarioPorNombre']);
    assertTrue(trim((string) ($comRes['body']['data']['comentarioAt'] ?? '')) !== '');

    // Technician is denied /notificaciones, NOC can fetch persisted JSON notifications
    $denyNotif = Router::dispatch('GET', '/notificaciones', [], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $u1Token);
    assertSame(403, $denyNotif['status']);

    $nocNotif = Router::dispatch('GET', '/notificaciones', ['categoria' => 'operaciones', 'destino' => 'noc'], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $anaToken);
    assertSame(200, $nocNotif['status']);
    assertSame(2, count($nocNotif['body']['data']));
    assertSame('operaciones_comentario', $nocNotif['body']['data'][0]['tipo']);
    assertSame('operaciones_recibida', $nocNotif['body']['data'][1]['tipo']);

    // Analista is scoped to operaciones/noc and blocked from other categories/destinations
    $anaDefault = Router::dispatch('GET', '/notificaciones', [], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $anaToken);
    assertSame(200, $anaDefault['status']);
    assertSame(2, $anaDefault['body']['total']);
    assertSame('operaciones', $anaDefault['body']['data'][0]['categoria']);

    $anaDeniedCat = Router::dispatch('GET', '/notificaciones', ['categoria' => 'adminolt'], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $anaToken);
    assertSame(403, $anaDeniedCat['status']);
    assertSame('FORBIDDEN_ROLE', $anaDeniedCat['body']['code']);

    $anaDeniedDest = Router::dispatch('GET', '/notificaciones', ['destino' => 'tecnico'], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $anaToken);
    assertSame(403, $anaDeniedDest['status']);
    assertSame('FORBIDDEN_ROLE', $anaDeniedDest['body']['code']);

    // Admin sees full history (derivacion + operaciones) with pagination & escaped q search
    $adminPage1 = Router::dispatch('GET', '/notificaciones', ['limit' => '2', 'page' => '1'], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $adminToken);
    assertSame(200, $adminPage1['status']);
    assertSame(3, $adminPage1['body']['total']);
    assertSame(2, count($adminPage1['body']['data']));
    assertSame(1, $adminPage1['body']['page']);
    assertSame(2, $adminPage1['body']['totalPages']);
    assertSame(true, $adminPage1['body']['hasMore']);

    $adminPercent = Router::dispatch('GET', '/notificaciones', ['q' => '100%'], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $adminToken);
    assertSame(200, $adminPercent['status']);
    assertSame(0, $adminPercent['body']['total']);

    $adminSearch = Router::dispatch('GET', '/notificaciones', ['destino' => 'tecnico', 'q' => 'remitido'], null, $pdo, $config, $caps, null, null, '', 'Bearer ' . $adminToken);
    assertSame(200, $adminSearch['status']);
    assertSame(1, $adminSearch['body']['total']);
    assertSame('derivacion', $adminSearch['body']['data'][0]['categoria']);
});
