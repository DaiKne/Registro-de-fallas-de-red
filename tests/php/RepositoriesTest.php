<?php
declare(strict_types=1);

$srcDir = dirname(__DIR__, 2) . '/api/src';

require_once $srcDir . '/HttpException.php';
require_once $srcDir . '/RecordMapper.php';
require_once $srcDir . '/SchemaInspector.php';
require_once $srcDir . '/CatalogRepository.php';
require_once $srcDir . '/RegistroRepository.php';
require_once $srcDir . '/CierreJsonStore.php';
require_once $srcDir . '/CierreRepository.php';
require_once $srcDir . '/SaePlusClient.php';
require_once $srcDir . '/OrdenSaeRepository.php';

/**
 * Creates an in-memory SQLite PDO matching the intact 4-table base schema of database/registros_noc.sql.
 */
function repoTest_createBaseSqlitePdo(bool $seed = true): PDO
{
    $pdo = new PDO('sqlite::memory:', null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
    ]);
    $pdo->exec('PRAGMA foreign_keys = ON');

    $pdo->exec(<<<'SQL'
CREATE TABLE analistas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre TEXT NOT NULL,
    nivel TEXT DEFAULT NULL
);

CREATE TABLE equipo_hub_olt (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    descripcion TEXT NOT NULL UNIQUE
);

CREATE TABLE tipos_de_fallas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    descripcion TEXT NOT NULL
);

CREATE TABLE registros (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    id_evento TEXT NOT NULL,
    estado TEXT NOT NULL CHECK (estado IN ('INICIO', 'ACTUALIZACION', 'FINALIZACION')),
    analista_id INTEGER DEFAULT NULL,
    fecha_inicio TEXT NOT NULL,
    hora_inicio TEXT NOT NULL,
    hora_accion TEXT DEFAULT NULL,
    tipo_falla_id INTEGER DEFAULT NULL,
    equipo_id INTEGER DEFAULT NULL,
    origen TEXT DEFAULT NULL,
    tarjeta TEXT DEFAULT NULL,
    pon TEXT DEFAULT NULL,
    caja_nap TEXT DEFAULT NULL,
    coordenadas TEXT DEFAULT NULL,
    usuarios INTEGER DEFAULT NULL,
    ticket TEXT DEFAULT NULL,
    tiempo_afectacion TEXT DEFAULT NULL,
    observacion TEXT DEFAULT NULL,
    FOREIGN KEY (analista_id) REFERENCES analistas(id) ON DELETE SET NULL ON UPDATE CASCADE,
    FOREIGN KEY (tipo_falla_id) REFERENCES tipos_de_fallas(id) ON DELETE SET NULL ON UPDATE CASCADE,
    FOREIGN KEY (equipo_id) REFERENCES equipo_hub_olt(id) ON DELETE SET NULL ON UPDATE CASCADE
);
SQL);

    if ($seed) {
        repoTest_seedBaseData($pdo);
    }

    return $pdo;
}

/**
 * Creates an in-memory SQLite PDO matching base schema + 001_enhancements.sql migration.
 */
function repoTest_createEnhancedSqlitePdo(bool $seed = true): PDO
{
    $pdo = repoTest_createBaseSqlitePdo(false);

    $pdo->exec(<<<'SQL'
ALTER TABLE registros ADD COLUMN fecha_accion TEXT DEFAULT NULL;
ALTER TABLE registros ADD COLUMN acciones TEXT DEFAULT NULL;
ALTER TABLE registros ADD COLUMN created_at TEXT DEFAULT NULL;
ALTER TABLE registros ADD COLUMN client_uid TEXT DEFAULT NULL;
CREATE UNIQUE INDEX uq_registros_client_uid ON registros(client_uid);

CREATE TABLE cierres_jornada (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    turno TEXT NOT NULL,
    fecha TEXT NOT NULL,
    hora TEXT NOT NULL,
    analista_id INTEGER DEFAULT NULL,
    analista_nombre TEXT DEFAULT NULL,
    mensaje_completo TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (analista_id) REFERENCES analistas(id) ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE TABLE correlativo_secuencia (
    id INTEGER PRIMARY KEY,
    last_corr INTEGER NOT NULL
);
SQL);

    if ($seed) {
        repoTest_seedBaseData($pdo);
        $pdo->exec("INSERT INTO correlativo_secuencia (id, last_corr) VALUES (1, 279)");
    }

    return $pdo;
}

function repoTest_seedBaseData(PDO $pdo): void
{
    $pdo->exec(<<<'SQL'
INSERT INTO analistas (id, nombre, nivel) VALUES
    (2, 'Andres Rodriguez', '2'),
    (5, 'Kailyn Carrión', '1'),
    (10, 'Valentina Noriega', '1'),
    (12, 'Wuilmer Pulgar', '1');

INSERT INTO tipos_de_fallas (id, descripcion) VALUES
    (1, 'Afectación OLT'),
    (4, 'Falla eléctrica en el HUB'),
    (6, 'LOS Total-OLT');

INSERT INTO equipo_hub_olt (id, descripcion) VALUES
    (7, 'OLT1-N9-R1-ZONA3-MGTA'),
    (14, 'HUB-ATAMO-CORPOELEC'),
    (22, 'HUB-VISTA-HERMOSA-CORPOELEC');

INSERT INTO registros (
    id, id_evento, estado, analista_id, fecha_inicio, hora_inicio, hora_accion,
    tipo_falla_id, equipo_id, origen, tarjeta, pon, caja_nap, coordenadas,
    usuarios, ticket, tiempo_afectacion, observacion
) VALUES
    (1, 'EV-I-0000155', 'INICIO', 10, '2026-11-20', '16:36:00', NULL,
     4, 22, 'LEGACY', NULL, NULL, NULL, NULL,
     0, 'ST', NULL, 'Se presenta falla eléctrica en el HUB'),
    (2, 'EV-I-0000277', 'INICIO', NULL, '2026-12-07', '15:48:00', NULL,
     NULL, 7, NULL, NULL, NULL, NULL, NULL,
     NULL, NULL, NULL, 'Se presenta falla sin analista ni tipo'),
    (3, 'EV-I-0000279', 'INICIO', NULL, '2026-12-08', '08:00:00', NULL,
     1, 7, NULL, NULL, NULL, NULL, NULL,
     NULL, 'WM9001', NULL, 'Reinicio de OLT detectado'),
    (4, 'EV-F-0000279', 'FINALIZACION', NULL, '2026-12-08', '08:00:00', '08:18:00',
     1, 7, NULL, NULL, NULL, NULL, NULL,
     NULL, 'WM9001', '18 min', 'Servicios operativos');
SQL);
}

/**
 * Creates an in-memory SQLite PDO matching base schema + 003_update_tracking_columns.sql.
 */
function repoTest_createTrackingSqlitePdo(bool $seed = true): PDO
{
    $pdo = repoTest_createBaseSqlitePdo(false);

    $pdo->exec(<<<'SQL'
ALTER TABLE registros ADD COLUMN fecha_actualizacion TEXT DEFAULT NULL;
ALTER TABLE registros ADD COLUMN observacion_actualizacion TEXT DEFAULT NULL;
SQL);

    if ($seed) {
        repoTest_seedBaseData($pdo);
    }

    return $pdo;
}

/**
 * @return array<string, mixed>
 */
function repoTest_baseCapabilities(): array
{
    return [
        'hasAcciones' => false,
        'hasFechaAccion' => false,
        'hasCreatedAt' => false,
        'hasClientUid' => false,
        'hasFechaActualizacion' => false,
        'hasObservacionActualizacion' => false,
        'hasCierresTable' => false,
        'hasCorrelativoSeq' => false,
        'coordenadasMaxLength' => 100,
        'equipoDescMaxLength' => 150,
    ];
}

/**
 * @return array<string, mixed>
 */
function repoTest_trackingCapabilities(): array
{
    return [
        'hasAcciones' => false,
        'hasFechaAccion' => false,
        'hasCreatedAt' => false,
        'hasClientUid' => false,
        'hasFechaActualizacion' => true,
        'hasObservacionActualizacion' => true,
        'hasCierresTable' => false,
        'hasCorrelativoSeq' => false,
        'coordenadasMaxLength' => 100,
        'equipoDescMaxLength' => 150,
    ];
}

/**
 * @return array<string, mixed>
 */
function repoTest_enhancedCapabilities(): array
{
    return [
        'hasAcciones' => true,
        'hasFechaAccion' => true,
        'hasCreatedAt' => true,
        'hasClientUid' => true,
        'hasCierresTable' => true,
        'hasCorrelativoSeq' => true,
        'coordenadasMaxLength' => 65535,
        'equipoDescMaxLength' => 150,
    ];
}

test('CatalogRepository::normalizeLabel removes accents, lowercases, collapses whitespace, and trims', function (): void {
    assertSame('andres rodriguez', CatalogRepository::normalizeLabel('  Andrés   Rodríguez  '));
    assertSame('kailyn carrion', CatalogRepository::normalizeLabel('Kailyn Carrión'));
    assertSame('yunay carreno', CatalogRepository::normalizeLabel('Yunay Carreño'));
    assertSame('267 - olt-huawei-marino-bluesky-ii(wave)', CatalogRepository::normalizeLabel('267 - OLT-HUAWEI-MARIÑO-BLUESKY-II(Wave)'));
    // NFD combining acute accent ("e" + U+0301)
    assertSame('andres', CatalogRepository::normalizeLabel("Andre\u{0301}s"));
});

test('CatalogRepository::getAll returns analistas, tiposFalla, and equipos with integer IDs', function (): void {
    $pdo = repoTest_createBaseSqlitePdo();
    $catalogs = CatalogRepository::getAll($pdo);

    assertArrayHasKey('analistas', $catalogs);
    assertArrayHasKey('tiposFalla', $catalogs);
    assertArrayHasKey('equipos', $catalogs);

    assertSame(4, count($catalogs['analistas']));
    assertSame(3, count($catalogs['tiposFalla']));
    assertSame(3, count($catalogs['equipos']));

    assertSame(2, $catalogs['analistas'][0]['id']);
    assertSame('Andres Rodriguez', $catalogs['analistas'][0]['nombre']);
});

test('CatalogRepository::resolveAnalistaId matches accent-insensitively and maps S/A or empty to null', function (): void {
    $pdo = repoTest_createBaseSqlitePdo();

    assertSame(2, CatalogRepository::resolveAnalistaId($pdo, null, 'Andrés Rodríguez'));
    assertSame(5, CatalogRepository::resolveAnalistaId($pdo, null, 'Kailyn Carrion'));
    assertSame(10, CatalogRepository::resolveAnalistaId($pdo, '10', null));
    assertNull(CatalogRepository::resolveAnalistaId($pdo, null, 'S/A'));
    assertNull(CatalogRepository::resolveAnalistaId($pdo, null, ' s/a '));
    assertNull(CatalogRepository::resolveAnalistaId($pdo, null, ''));
    assertNull(CatalogRepository::resolveAnalistaId($pdo, null, null));

    $ex = assertThrows(HttpException::class, static function () use ($pdo): void {
        CatalogRepository::resolveAnalistaId($pdo, 999, null);
    });
    assertTrue($ex instanceof HttpException);
    assertSame(400, $ex->getStatusCode());
});

test('CatalogRepository::resolveTipoFallaId resolves descriptions accent-insensitively and rejects unknown types', function (): void {
    $pdo = repoTest_createBaseSqlitePdo();

    assertSame(4, CatalogRepository::resolveTipoFallaId($pdo, null, 'Falla electrica en el HUB'));
    assertSame(1, CatalogRepository::resolveTipoFallaId($pdo, 1, null));
    assertNull(CatalogRepository::resolveTipoFallaId($pdo, null, ''));

    $ex = assertThrows(HttpException::class, static function () use ($pdo): void {
        CatalogRepository::resolveTipoFallaId($pdo, null, 'Falla Inexistente');
    });
    assertTrue($ex instanceof HttpException);
    assertSame(400, $ex->getStatusCode());
});

test('CatalogRepository::resolveOrCreateEquipoId reuses existing, inserts new combined equipment, and enforces maxLength', function (): void {
    $pdo = repoTest_createBaseSqlitePdo();

    assertSame(7, CatalogRepository::resolveOrCreateEquipoId($pdo, null, 'OLT1-N9-R1-ZONA3-MGTA', 150));
    assertSame(14, CatalogRepository::resolveOrCreateEquipoId($pdo, null, 'hub-atamo-corpoelec', 150));

    $newId = CatalogRepository::resolveOrCreateEquipoId($pdo, null, 'OLT A / OLT B', 150);
    assertNotNull($newId);
    assertTrue($newId > 22);

    // Repeating same combined equipment must return the exact same ID without creating duplicates
    assertSame($newId, CatalogRepository::resolveOrCreateEquipoId($pdo, null, 'OLT A / OLT B', 150));
    $count = (int) $pdo->query("SELECT COUNT(*) FROM equipo_hub_olt WHERE descripcion = 'OLT A / OLT B'")->fetchColumn();
    assertSame(1, $count);

    $tooLong = str_repeat('X', 151);
    $ex = assertThrows(HttpException::class, static function () use ($pdo, $tooLong): void {
        CatalogRepository::resolveOrCreateEquipoId($pdo, null, $tooLong, 150);
    });
    assertTrue($ex instanceof HttpException);
    assertSame(400, $ex->getStatusCode());
});

test('RegistroRepository::list uses LEFT JOIN for null FKs, supports since_id with global counts, and filters by estado and q', function (): void {
    $pdo = repoTest_createBaseSqlitePdo();
    $caps = repoTest_baseCapabilities();

    $all = RegistroRepository::list($pdo, [], $caps, 'America/Caracas');
    assertSame(4, $all['totalCount']);
    assertSame(4, $all['maxId']);
    assertSame(4, count($all['data']));

    // Row 2 has NULL analista_id and NULL tipo_falla_id and must NOT be discarded
    assertSame(2, $all['data'][1]['dbId']);
    assertSame('', $all['data'][1]['analista']);
    assertNull($all['data'][1]['analistaId']);
    assertSame('', $all['data'][1]['tipoFalla']);
    assertNull($all['data'][1]['tipoFallaId']);

    // Row 1 preserves usuarios = 0
    assertSame(0, $all['data'][0]['usuarios']);

    // Incremental since_id filter returns only id > 2 while keeping global totalCount and maxId
    $inc = RegistroRepository::list($pdo, ['since_id' => 2], $caps, 'America/Caracas');
    assertSame(4, $inc['totalCount']);
    assertSame(4, $inc['maxId']);
    assertSame(2, count($inc['data']));
    assertSame(3, $inc['data'][0]['dbId']);
    assertSame(4, $inc['data'][1]['dbId']);

    // Filter by estado
    $finalizados = RegistroRepository::list($pdo, ['estado' => 'FINALIZACION'], $caps, 'America/Caracas');
    assertSame(1, count($finalizados['data']));
    assertSame('EV-F-0000279', $finalizados['data'][0]['id']);

    // Filter by q across joined fields and ticket
    $search = RegistroRepository::list($pdo, ['q' => 'WM9001'], $caps, 'America/Caracas');
    assertSame(2, count($search['data']));
});

test('RegistroRepository::findByCorrelativo returns full ordered history and empty array when absent', function (): void {
    $pdo = repoTest_createBaseSqlitePdo();
    $caps = repoTest_baseCapabilities();

    $history = RegistroRepository::findByCorrelativo($pdo, '0000279', $caps, 'America/Caracas');
    assertSame(2, count($history));
    assertSame('EV-I-0000279', $history[0]['id']);
    assertSame('EV-F-0000279', $history[1]['id']);

    $byFullId = RegistroRepository::findByCorrelativo($pdo, 'EV-I-0000279', $caps, 'America/Caracas');
    assertSame(2, count($byFullId));

    assertSame([], RegistroRepository::findByCorrelativo($pdo, '9999999', $caps, 'America/Caracas'));
});

test('RegistroRepository::getStats computes consolidated event counts plus totalRows and maxId', function (): void {
    $pdo = repoTest_createBaseSqlitePdo();
    $stats = RegistroRepository::getStats($pdo);

    // Events: 155 (INICIO), 277 (INICIO), 279 (FINALIZACION) => total 3, active 2, inicio 2, finalizacion 1
    assertSame(3, $stats['total']);
    assertSame(2, $stats['active']);
    assertSame(2, $stats['inicio']);
    assertSame(0, $stats['actualizacion']);
    assertSame(1, $stats['finalizacion']);
    assertSame(4, $stats['totalRows']);
    assertSame(4, $stats['maxId']);
});

test('RegistroRepository::create validates required fields, usuarios, and coordenadasMaxLength', function (): void {
    $pdo = repoTest_createBaseSqlitePdo();
    $caps = repoTest_baseCapabilities();

    // Missing required fields
    $missingEx = assertThrows(HttpException::class, static function () use ($pdo, $caps): void {
        RegistroRepository::create($pdo, ['estado' => 'INICIO'], $caps, 'America/Caracas');
    });
    assertTrue($missingEx instanceof HttpException);
    assertSame(400, $missingEx->getStatusCode());

    // Invalid negative usuarios
    $usersEx = assertThrows(HttpException::class, static function () use ($pdo, $caps): void {
        RegistroRepository::create($pdo, [
            'estado' => 'INICIO',
            'fecha' => '2026-12-08',
            'hora' => '10:00',
            'tipoFalla' => 'Afectación OLT',
            'olt' => 'OLT1-N9-R1-ZONA3-MGTA',
            'observacion' => 'Prueba',
            'usuarios' => '-5',
        ], $caps, 'America/Caracas');
    });
    assertTrue($usersEx instanceof HttpException);
    assertSame(400, $usersEx->getStatusCode());

    // Coordenadas exceeding coordenadasMaxLength = 100 on intact schema
    $coordEx = assertThrows(HttpException::class, static function () use ($pdo, $caps): void {
        RegistroRepository::create($pdo, [
            'estado' => 'INICIO',
            'fecha' => '2026-12-08',
            'hora' => '10:00',
            'tipoFalla' => 'Afectación OLT',
            'olt' => 'OLT1-N9-R1-ZONA3-MGTA',
            'observacion' => 'Prueba',
            'coordenadasNap' => str_repeat('1', 101),
        ], $caps, 'America/Caracas');
    });
    assertTrue($coordEx instanceof HttpException);
    assertSame(400, $coordEx->getStatusCode());
});

test('RegistroRepository::create assigns consecutive correlativo, reassigns collisions, sets origen=NULL, and blocks duplicate FINALIZACION with 409', function (): void {
    $pdo = repoTest_createBaseSqlitePdo();
    $caps = repoTest_baseCapabilities();

    // New INICIO without ID -> allocates max + 1 = 0000280
    $created = RegistroRepository::create($pdo, [
        'estado' => 'INICIO',
        'analista' => 'Andrés Rodríguez',
        'fecha' => '2026-12-08',
        'hora' => '11:15',
        'tipoFalla' => 'LOS Total-OLT',
        'olt' => 'OLT A / OLT B',
        'usuarios' => '0',
        'observacion' => 'Caída de enlace',
    ], $caps, 'America/Caracas');

    assertSame('0000280', $created['corr']);
    assertSame('EV-I-0000280', $created['id']);
    assertFalse($created['reassigned']);
    assertFalse($created['deduplicated']);
    assertSame(0, $created['data']['usuarios']);
    assertSame('Andres Rodriguez', $created['data']['analista']);
    assertSame('OLT A / OLT B', $created['data']['olt']);
    assertArrayNotHasKey('origen', $created['data']);

    $rawOrigen = $pdo->query("SELECT origen FROM registros WHERE id_evento = 'EV-I-0000280'")->fetchColumn();
    assertNull($rawOrigen);

    // Submitting INICIO with already-existing correlativo 0000280 must reassign to 0000281
    $reassigned = RegistroRepository::create($pdo, [
        'id' => 'EV-I-0000280',
        'estado' => 'INICIO',
        'fecha' => '2026-12-08',
        'hora' => '11:20',
        'tipoFalla' => 'LOS Total-OLT',
        'olt' => 'HUB-ATAMO-CORPOELEC',
        'observacion' => 'Otro evento simultáneo',
    ], $caps, 'America/Caracas');

    assertTrue($reassigned['reassigned']);
    assertSame('0000281', $reassigned['corr']);
    assertSame('EV-I-0000281', $reassigned['id']);

    // Duplicate FINALIZACION on already finalized event 0000279 must throw HttpException(409)
    $dupFinEx = assertThrows(HttpException::class, static function () use ($pdo, $caps): void {
        RegistroRepository::create($pdo, [
            'id' => 'EV-I-0000279',
            'estado' => 'FINALIZACION',
            'fecha' => '2026-12-08',
            'hora' => '08:00',
            'horaAccion' => '09:00',
            'tipoFalla' => 'Afectación OLT',
            'olt' => 'OLT1-N9-R1-ZONA3-MGTA',
            'observacion' => 'Segundo cierre',
        ], $caps, 'America/Caracas');
    });
    assertTrue($dupFinEx instanceof HttpException);
    assertSame(409, $dupFinEx->getStatusCode());
});

test('RegistroRepository::create preserves acciones inside observacion when hasAcciones=false', function (): void {
    $pdo = repoTest_createBaseSqlitePdo();
    $caps = repoTest_baseCapabilities();

    $res = RegistroRepository::create($pdo, [
        'id' => 'EV-I-0000277',
        'estado' => 'ACTUALIZACION',
        'fecha' => '2026-12-07',
        'hora' => '15:48',
        'horaAccion' => '16:30',
        'tipoFalla' => 'Falla eléctrica en el HUB',
        'olt' => 'OLT1-N9-R1-ZONA3-MGTA',
        'observacion' => 'Cuadrilla en sitio',
        'acciones' => 'Se enciende planta eléctrica',
    ], $caps, 'America/Caracas');

    assertSame('EV-A-0000277', $res['id']);
    assertStringContains("\n\nAcciones implementadas: Se enciende planta eléctrica", $res['data']['observacion']);

    // When UI sends both initial observacion and observacionActualizacion on a base schema without new columns,
    // follow-up row must persist the new update observation (plus acciones) instead of discarding it.
    $resUiBase = RegistroRepository::create($pdo, [
        'id' => 'EV-I-0000277',
        'estado' => 'ACTUALIZACION',
        'fecha' => '2026-12-07',
        'hora' => '15:48',
        'horaAccion' => '17:00',
        'tipoFalla' => 'Falla eléctrica en el HUB',
        'olt' => 'OLT1-N9-R1-ZONA3-MGTA',
        'observacion' => 'Se presenta falla sin analista ni tipo',
        'observacionActualizacion' => 'Planta operativa en respaldo',
        'acciones' => 'Carga transferida',
    ], $caps, 'America/Caracas');

    assertSame(
        "Planta operativa en respaldo\n\nAcciones implementadas: Carga transferida",
        $resUiBase['data']['observacion']
    );
});

test('RegistroRepository supports enhanced schema columns, correlativo_secuencia, and client_uid deduplication', function (): void {
    $pdo = repoTest_createEnhancedSqlitePdo();
    $caps = repoTest_enhancedCapabilities();

    $alloc1 = RegistroRepository::allocateNextCorrelativo($pdo, $caps);
    $alloc2 = RegistroRepository::allocateNextCorrelativo($pdo, $caps);
    assertSame('0000280', $alloc1['corr']);
    assertSame('EV-I-0000280', $alloc1['id']);
    assertSame('0000281', $alloc2['corr']);
    assertSame('EV-I-0000281', $alloc2['id']);

    $payload = [
        'id' => $alloc1['id'],
        'estado' => 'INICIO',
        'analista' => 'Wuilmer Pulgar',
        'fecha' => '2026-12-08',
        'hora' => '12:00',
        'fechaAccion' => '2026-12-08',
        'tipoFalla' => 'Afectación OLT',
        'olt' => 'OLT1-N9-R1-ZONA3-MGTA',
        'coordenadasNap' => str_repeat('10.12345,', 15), // > 100 chars, allowed on enhanced TEXT column
        'observacion' => 'Observación principal',
        'acciones' => 'Revisión de fibra',
        'clientUid' => 'uid-abc-123',
    ];

    $first = RegistroRepository::create($pdo, $payload, $caps, 'America/Caracas');
    assertFalse($first['deduplicated']);
    assertSame('EV-I-0000280', $first['id']);
    assertSame('Observación principal', $first['data']['observacion']);
    assertSame('Revisión de fibra', $first['data']['acciones']);

    // Retry with identical client_uid must deduplicate and return the same dbId
    $retry = RegistroRepository::create($pdo, $payload, $caps, 'America/Caracas');
    assertTrue($retry['deduplicated']);
    assertSame($first['data']['dbId'], $retry['data']['dbId']);
    assertSame('EV-I-0000280', $retry['id']);

    $count = (int) $pdo->query("SELECT COUNT(*) FROM registros WHERE client_uid = 'uid-abc-123'")->fetchColumn();
    assertSame(1, $count);
});

test('CierreRepository returns migrationRequired=true and throws 501 MIGRATION_REQUIRED when hasCierresTable=false', function (): void {
    $pdo = repoTest_createBaseSqlitePdo();
    $caps = repoTest_baseCapabilities();

    $list = CierreRepository::list($pdo, $caps);
    assertSame(['data' => [], 'migrationRequired' => true], $list);

    $ex = assertThrows(HttpException::class, static function () use ($pdo, $caps): void {
        CierreRepository::create($pdo, [
            'turno' => 'Diurno',
            'fecha' => '08/12/2026',
            'hora' => '18:00:00',
            'analista' => 'Andrés Rodríguez',
            'mensajeCompleto' => 'Reporte de prueba',
        ], $caps);
    });
    assertTrue($ex instanceof HttpException);
    assertSame(501, $ex->getStatusCode());
    assertSame('MIGRATION_REQUIRED', $ex->getErrorCode());
});

test('CierreRepository inserts and lists cierres when hasCierresTable=true', function (): void {
    $pdo = repoTest_createEnhancedSqlitePdo();
    $caps = repoTest_enhancedCapabilities();

    $badEx = assertThrows(HttpException::class, static function () use ($pdo, $caps): void {
        CierreRepository::create($pdo, ['turno' => 'Diurno'], $caps);
    });
    assertTrue($badEx instanceof HttpException);
    assertSame(400, $badEx->getStatusCode());

    $res1 = CierreRepository::create($pdo, [
        'turno' => 'Diurno',
        'fecha' => '08/12/2026',
        'hora' => '18:00:00',
        'analista' => 'Andrés Rodríguez',
        'mensajeCompleto' => 'Cierre turno diurno sin novedades',
    ], $caps);

    assertTrue($res1['persisted']);
    assertSame(1, $res1['id']);
    assertSame(2, $res1['data']['analistaId']);

    $res2 = CierreRepository::create($pdo, [
        'turno' => 'Nocturno',
        'fecha' => '08/12/2026',
        'hora' => '23:55:00',
        'analista' => 'Guardia Nocturna',
        'mensajeCompleto' => 'Cierre turno nocturno',
    ], $caps);
    assertTrue($res2['persisted']);
    assertNull($res2['data']['analistaId']);
    assertSame('Guardia Nocturna', $res2['data']['analistaNombre']);

    $list = CierreRepository::list($pdo, $caps, 10);
    assertFalse($list['migrationRequired']);
    assertSame(2, count($list['data']));
    // Ordered newest first (id DESC)
    assertSame('Nocturno', $list['data'][0]['turno']);
    assertSame('Diurno', $list['data'][1]['turno']);
});

test('Repositories reject non-scalar (array/bool/object) values in inputs and filters with HttpException 400 INVALID_FIELD_TYPE', function (): void {
    $pdo = repoTest_createEnhancedSqlitePdo();
    $caps = repoTest_enhancedCapabilities();

    $validBase = [
        'estado' => 'INICIO',
        'fecha' => '2026-12-08',
        'hora' => '12:00',
        'tipoFalla' => 'Afectación OLT',
        'olt' => 'OLT1-N9-R1-ZONA3-MGTA',
        'observacion' => 'Prueba de tipo escalar',
    ];

    // RegistroRepository::create rejects array/bool/object in string fields
    foreach ([
        ['tarjeta' => ['a']],
        ['observacion' => true],
        ['analista' => (object) ['name' => 'Andres']],
        ['acciones' => ['paso 1']],
        ['coordenadasNap' => ['10.0', '-63.0']],
    ] as $badOverride) {
        $payload = array_merge($validBase, $badOverride);
        $ex = assertThrows(HttpException::class, static function () use ($pdo, $payload, $caps): void {
            RegistroRepository::create($pdo, $payload, $caps, 'America/Caracas');
        });
        assertTrue($ex instanceof HttpException);
        assertSame(400, $ex->getStatusCode());
        assertSame('INVALID_FIELD_TYPE', $ex->getErrorCode());
    }

    // Legitimate integer scalar values like ticket: 12345 or tarjeta: 2 still persist as strings
    $numericScalars = RegistroRepository::create($pdo, array_merge($validBase, [
        'tarjeta' => 2,
        'ticket' => 12345,
    ]), $caps, 'America/Caracas');
    assertSame('2', $numericScalars['data']['tarjeta']);
    assertSame('12345', $numericScalars['data']['ticket']);

    // RegistroRepository::list rejects array/bool/object in query filters
    foreach ([
        ['q' => ['test']],
        ['estado' => ['INICIO']],
        ['since_id' => ['1']],
        ['limit' => true],
    ] as $badFilter) {
        $ex = assertThrows(HttpException::class, static function () use ($pdo, $badFilter, $caps): void {
            RegistroRepository::list($pdo, $badFilter, $caps, 'America/Caracas');
        });
        assertTrue($ex instanceof HttpException);
        assertSame(400, $ex->getStatusCode());
        assertSame('INVALID_FIELD_TYPE', $ex->getErrorCode());
    }

    // CierreRepository::create rejects array/bool/object in string fields
    foreach ([
        [
            'turno' => ['Diurno'],
            'fecha' => '08/12/2026',
            'hora' => '18:00:00',
            'mensajeCompleto' => 'Reporte válido',
        ],
        [
            'turno' => 'Diurno',
            'fecha' => '08/12/2026',
            'hora' => '18:00:00',
            'analista' => ['Andrés'],
            'mensajeCompleto' => 'Reporte válido',
        ],
        [
            'turno' => 'Diurno',
            'fecha' => '08/12/2026',
            'hora' => '18:00:00',
            'mensajeCompleto' => false,
        ],
    ] as $badCierre) {
        $ex = assertThrows(HttpException::class, static function () use ($pdo, $badCierre, $caps): void {
            CierreRepository::create($pdo, $badCierre, $caps);
        });
        assertTrue($ex instanceof HttpException);
        assertSame(400, $ex->getStatusCode());
        assertSame('INVALID_FIELD_TYPE', $ex->getErrorCode());
    }

    // CatalogRepository resolvers reject array/bool/object directly with INVALID_FIELD_TYPE
    foreach ([
        static fn () => CatalogRepository::resolveAnalistaId($pdo, null, ['Andres']),
        static fn () => CatalogRepository::resolveTipoFallaId($pdo, null, true),
        static fn () => CatalogRepository::resolveOrCreateEquipoId($pdo, null, (object) ['olt' => 'X']),
    ] as $call) {
        $ex = assertThrows(HttpException::class, $call);
        assertTrue($ex instanceof HttpException);
        assertSame(400, $ex->getStatusCode());
        assertSame('INVALID_FIELD_TYPE', $ex->getErrorCode());
    }
});

test('CatalogRepository CRUD creates, updates, deletes analistas, equipos, and tipos_de_fallas and validates duplicates/limits', function (): void {
    $pdo = repoTest_createBaseSqlitePdo();

    // Analista CRUD
    $createdAna = CatalogRepository::createAnalista($pdo, ['nombre' => 'María Pérez']);
    assertTrue($createdAna['id'] > 0);
    assertSame('María Pérez', $createdAna['nombre']);

    // Duplicate accent-insensitive fails with 409
    $dupAnaEx = assertThrows(HttpException::class, static function () use ($pdo): void {
        CatalogRepository::createAnalista($pdo, ['nombre' => 'maria perez']);
    });
    assertSame(409, $dupAnaEx->getStatusCode());
    assertSame('DUPLICATE_CATALOG_ITEM', $dupAnaEx->getErrorCode());

    // S/A and empty rejected with 400
    $saEx = assertThrows(HttpException::class, static function () use ($pdo): void {
        CatalogRepository::createAnalista($pdo, ['nombre' => 'S/A']);
    });
    assertSame(400, $saEx->getStatusCode());
    $emptyAnaEx = assertThrows(HttpException::class, static function () use ($pdo): void {
        CatalogRepository::createAnalista($pdo, ['nombre' => '   ']);
    });
    assertSame(400, $emptyAnaEx->getStatusCode());

    // Update same row with accent/casing fix succeeds
    $updatedAna = CatalogRepository::updateAnalista($pdo, $createdAna['id'], ['nombre' => 'María José Pérez']);
    assertSame('María José Pérez', $updatedAna['nombre']);

    // Update to another existing analyst fails with 409
    $dupUpdateAnaEx = assertThrows(HttpException::class, static function () use ($pdo, $createdAna): void {
        CatalogRepository::updateAnalista($pdo, $createdAna['id'], ['nombre' => 'Andrés Rodríguez']);
    });
    assertSame(409, $dupUpdateAnaEx->getStatusCode());

    // Delete analyst referenced by registro id=1 (analista_id=10) sets analista_id=NULL while preserving registro row
    $delRefAna = CatalogRepository::deleteAnalista($pdo, 10);
    assertTrue($delRefAna['deleted']);
    $row1AnaId = $pdo->query('SELECT analista_id FROM registros WHERE id = 1')->fetchColumn();
    assertNull($row1AnaId);

    // Delete missing analyst throws 404
    $notFoundAnaEx = assertThrows(HttpException::class, static function () use ($pdo): void {
        CatalogRepository::deleteAnalista($pdo, 9999);
    });
    assertSame(404, $notFoundAnaEx->getStatusCode());

    // Equipo CRUD
    $createdEq = CatalogRepository::createEquipo($pdo, ['descripcion' => 'HUB-NUEVO-ESTE'], 150);
    assertTrue($createdEq['id'] > 0);
    assertSame('HUB-NUEVO-ESTE', $createdEq['descripcion']);

    $dupEqEx = assertThrows(HttpException::class, static function () use ($pdo): void {
        CatalogRepository::createEquipo($pdo, ['descripcion' => 'hub-nuevo-este'], 150);
    });
    assertSame(409, $dupEqEx->getStatusCode());

    $longEqEx = assertThrows(HttpException::class, static function () use ($pdo): void {
        CatalogRepository::createEquipo($pdo, ['descripcion' => str_repeat('E', 151)], 150);
    });
    assertSame(400, $longEqEx->getStatusCode());
    assertSame('EQUIPO_TOO_LONG', $longEqEx->getErrorCode());

    $updatedEq = CatalogRepository::updateEquipo($pdo, $createdEq['id'], ['descripcion' => 'HUB-NUEVO-OESTE'], 150);
    assertSame('HUB-NUEVO-OESTE', $updatedEq['descripcion']);

    $delEq = CatalogRepository::deleteEquipo($pdo, $createdEq['id']);
    assertTrue($delEq['deleted']);

    // Tipo de falla CRUD
    $createdTipo = CatalogRepository::createTipoFalla($pdo, ['descripcion' => 'Corte de energía']);
    assertTrue($createdTipo['id'] > 0);
    assertSame('Corte de energía', $createdTipo['descripcion']);

    $dupTipoEx = assertThrows(HttpException::class, static function () use ($pdo): void {
        CatalogRepository::createTipoFalla($pdo, ['descripcion' => 'CORTE DE ENERGIA']);
    });
    assertSame(409, $dupTipoEx->getStatusCode());

    $longTipoEx = assertThrows(HttpException::class, static function () use ($pdo): void {
        CatalogRepository::createTipoFalla($pdo, ['descripcion' => str_repeat('T', 101)], 100);
    });
    assertSame(400, $longTipoEx->getStatusCode());
    assertSame('VALUE_TOO_LONG', $longTipoEx->getErrorCode());

    $updatedTipo = CatalogRepository::updateTipoFalla($pdo, $createdTipo['id'], ['descripcion' => 'Corte de Energía Total']);
    assertSame('Corte de Energía Total', $updatedTipo['descripcion']);

    $delTipo = CatalogRepository::deleteTipoFalla($pdo, $createdTipo['id']);
    assertTrue($delTipo['deleted']);

    // Missing ID on update throws 404
    $missingUpdateEx = assertThrows(HttpException::class, static function () use ($pdo): void {
        CatalogRepository::updateTipoFalla($pdo, 9999, ['descripcion' => 'Inexistente']);
    });
    assertSame(404, $missingUpdateEx->getStatusCode());
});

test('RegistroRepository::create duplicates base fields, preserves initial observacion, and accumulates observacion_actualizacion', function (): void {
    $pdo = repoTest_createTrackingSqlitePdo();
    $caps = repoTest_trackingCapabilities();

    // 1) Create INICIO event
    $inicio = RegistroRepository::create($pdo, [
        'estado' => 'INICIO',
        'analista' => 'Andrés Rodríguez',
        'fecha' => '2026-12-08',
        'hora' => '09:00',
        'tipoFalla' => 'Falla eléctrica en el HUB',
        'olt' => 'OLT1-N9-R1-ZONA3-MGTA',
        'tarjeta' => '3',
        'pon' => '12',
        'cajaNap' => 'NAP-312',
        'coordenadasNap' => '10.95,-63.85',
        'usuarios' => 24,
        'ticket' => 'TK-900',
        'observacion' => 'Falla eléctrica inicial',
    ], $caps, 'America/Caracas');

    assertSame('Falla eléctrica inicial', $inicio['data']['observacion']);
    assertSame('', $inicio['data']['fechaActualizacion']);
    assertSame('', $inicio['data']['observacionActualizacion']);

    // 2) First ACTUALIZACION with omitted optional fields -> server duplicates them from existing event
    $upd1 = RegistroRepository::create($pdo, [
        'id' => $inicio['id'],
        'estado' => 'ACTUALIZACION',
        'analista' => 'Kailyn Carrión',
        'fecha' => '2026-12-08',
        'hora' => '09:00',
        'fechaAccion' => '2026-12-08',
        'horaAccion' => '10:15',
        'tipoFalla' => 'Falla eléctrica en el HUB',
        'olt' => 'OLT1-N9-R1-ZONA3-MGTA',
        'observacion' => 'Falla eléctrica inicial',
        'observacionActualizacion' => 'Cuadrilla en camino',
        'acciones' => 'Despacho de técnico',
    ], $caps, 'America/Caracas');

    assertSame('Falla eléctrica inicial', $upd1['data']['observacion']);
    assertSame('3', $upd1['data']['tarjeta']);
    assertSame('12', $upd1['data']['pon']);
    assertSame('NAP-312', $upd1['data']['cajaNap']);
    assertSame('10.95,-63.85', $upd1['data']['coordenadasNap']);
    assertSame(24, $upd1['data']['usuarios']);
    assertSame('TK-900', $upd1['data']['ticket']);
    assertSame('2026-12-08 10:15:00', $upd1['data']['fechaActualizacion']);
    assertSame("Cuadrilla en camino\nAcciones implementadas: Despacho de técnico", $upd1['data']['observacionActualizacion']);

    // 3) Second ACTUALIZACION -> preserves previous update AND initial observacion
    $upd2 = RegistroRepository::create($pdo, [
        'id' => $inicio['id'],
        'estado' => 'ACTUALIZACION',
        'analista' => 'Wuilmer Pulgar',
        'fecha' => '2026-12-08',
        'hora' => '09:00',
        'horaAccion' => '11:30',
        'tipoFalla' => 'Falla eléctrica en el HUB',
        'olt' => 'OLT1-N9-R1-ZONA3-MGTA',
        'observacionActualizacion' => 'Planta encendida',
    ], $caps, 'America/Caracas');

    assertSame('Falla eléctrica inicial', $upd2['data']['observacion']);
    $obsAct2 = $upd2['data']['observacionActualizacion'];
    assertSame(
        "Cuadrilla en camino\nAcciones implementadas: Despacho de técnico\n\nPlanta encendida",
        $obsAct2
    );
    assertFalse(str_contains($obsAct2, '[2026-'));

    // 4) FINALIZACION -> preserves initial observacion and all previous updates
    $fin = RegistroRepository::create($pdo, [
        'id' => $inicio['id'],
        'estado' => 'FINALIZACION',
        'fecha' => '2026-12-08',
        'hora' => '09:00',
        'fechaAccion' => '2026-12-09',
        'horaAccion' => '01:05',
        'tipoFalla' => 'Falla eléctrica en el HUB',
        'olt' => 'OLT1-N9-R1-ZONA3-MGTA',
        'observacionActualizacion' => 'Servicio restablecido',
    ], $caps, 'America/Caracas');

    assertSame('Falla eléctrica inicial', $fin['data']['observacion']);
    assertSame('2026-12-09 01:05:00', $fin['data']['fechaActualizacion']);
    $obsFin = $fin['data']['observacionActualizacion'];
    assertSame(
        "Cuadrilla en camino\nAcciones implementadas: Despacho de técnico\n\nPlanta encendida\n\nServicio restablecido",
        $obsFin
    );

    // 5) Search via RegistroRepository::list matches observacion_actualizacion
    $found = RegistroRepository::list($pdo, ['q' => 'Planta encendida'], $caps, 'America/Caracas');
    assertTrue(count($found['data']) >= 2);

    // 6) Legacy event migration on new update (prior legacy EV-I + EV-A with NULL observacion_actualizacion)
    $pdo->exec("
        INSERT INTO registros (id, id_evento, estado, analista_id, fecha_inicio, hora_inicio, hora_accion, tipo_falla_id, equipo_id, observacion, fecha_actualizacion, observacion_actualizacion)
        VALUES
        (500, 'EV-I-0000500', 'INICIO', 2, '2026-12-06', '10:00:00', NULL, 1, 7, 'Inicio legacy', NULL, NULL),
        (501, 'EV-A-0000500', 'ACTUALIZACION', 5, '2026-12-06', '10:00:00', '11:20:00', 1, 7, 'Seguimiento legacy', NULL, NULL)
    ");
    $legacyUpd = RegistroRepository::create($pdo, [
        'id' => 'EV-I-0000500',
        'estado' => 'ACTUALIZACION',
        'analista' => 'Valentina Noriega',
        'fecha' => '2026-12-06',
        'hora' => '10:00',
        'fechaAccion' => '2026-12-08',
        'horaAccion' => '14:00',
        'tipoFalla' => 'Afectación OLT',
        'olt' => 'OLT1-N9-R1-ZONA3-MGTA',
        'observacionActualizacion' => 'Nueva nota post-migración',
    ], $caps, 'America/Caracas');

    assertSame('Inicio legacy', $legacyUpd['data']['observacion']);
    assertSame("Seguimiento legacy\n\nNueva nota post-migración", $legacyUpd['data']['observacionActualizacion']);
});

test('CierreJsonStore normalizes DD/MM/YYYY dates strictly and detects corrupt JSON files', function (): void {
    assertSame('2026-11-05', CierreJsonStore::normalizeFechaIso('05/11/2026', '2026-12-11 09:00:00'));
    assertSame('2026-12-11', CierreJsonStore::normalizeFechaIso('2026-12-11', ''));
    assertSame('2026-12-11', CierreJsonStore::normalizeFechaIso('31/02/2026', '2026-12-11 09:00:00'));
    assertSame('', CierreJsonStore::normalizeFechaIso('invalid', ''));

    $tmpPath = sys_get_temp_dir() . '/noc_cierre_corrupt_' . uniqid('', true) . '.json';
    try {
        assertSame([], CierreJsonStore::readAll($tmpPath));

        file_put_contents($tmpPath, '{corrupt json');
        $ex = assertThrows(HttpException::class, static function () use ($tmpPath): void {
            CierreJsonStore::readAll($tmpPath);
        });
        assertTrue($ex instanceof HttpException);
        assertSame(500, $ex->getStatusCode());
        assertSame('CORRUPT_JSON_STORE', $ex->getErrorCode());
    } finally {
        @unlink($tmpPath);
        @unlink($tmpPath . '.lock');
    }
});

test('CierreRepository persists structured JSON when hasCierresTable=false and merges with legacy MySQL rows when true', function (): void {
    $tmpJson = sys_get_temp_dir() . '/noc_cierre_repo_' . uniqid('', true) . '.json';

    try {
        // 1) Without MySQL cierres_jornada table -> saves and reads structured JSON
        $basePdo = repoTest_createBaseSqlitePdo();
        $baseCaps = repoTest_baseCapabilities();

        $nov = CierreRepository::create($basePdo, [
            'turno' => 'Nocturno',
            'fecha' => '05/11/2026',
            'hora' => '23:30:00',
            'analista' => 'Andrés Rodríguez',
            'proveedor' => 'Sin novedad en enlace',
            'antenas' => 'Nodo Pinamar estable',
            'adicional' => 'Turno tranquilo',
            'eventos' => [
                [
                    'id' => 'EV-I-0000100',
                    'corr' => '0000100',
                    'estado' => 'INICIO',
                    'tipoFalla' => 'Avería de Red',
                    'olt' => 'HUB-CARUPANO',
                    'ticket' => 'TK-100',
                    'usuarios' => 12,
                    'tiempoAfectacion' => '',
                ],
                [
                    'id' => 'EV-F-0000101',
                    'corr' => '0000101',
                    'estado' => 'FINALIZACION',
                    'tipoFalla' => 'Afectación OLT',
                    'olt' => 'OLT6-ZONA1',
                    'ticket' => 'TK-101',
                    'usuarios' => 25,
                    'tiempoAfectacion' => '45 minuto(s)',
                ],
            ],
            'mensajeCompleto' => 'REPORTE NOVIEMBRE',
        ], $baseCaps, $tmpJson, 'America/Caracas');

        assertTrue($nov['persisted']);
        assertSame('json', $nov['storage']);
        assertTrue(is_string($nov['id']) && str_starts_with($nov['id'], 'cierre-'));
        assertSame('2026-11-05', $nov['data']['fechaIso']);
        assertSame('Sin novedad en enlace', $nov['data']['proveedor']);
        assertSame('Nodo Pinamar estable', $nov['data']['antenas']);
        assertSame('Turno tranquilo', $nov['data']['adicional']);
        assertSame(2, $nov['data']['resumen']['totalEventos']);
        assertSame(1, $nov['data']['resumen']['activos']);
        assertSame(1, $nov['data']['resumen']['finalizados']);

        $dec = CierreRepository::create($basePdo, [
            'turno' => 'Diurno',
            'fecha' => '11/12/2026',
            'hora' => '18:00:00',
            'analista' => 'Kailyn Carrión',
            'mensajeCompleto' => 'REPORTE DICIEMBRE',
        ], $baseCaps, $tmpJson, 'America/Caracas');
        assertSame('json', $dec['storage']);
        assertSame('2026-12-11', $dec['data']['fechaIso']);

        $allJson = CierreRepository::list($basePdo, $baseCaps, 30, $tmpJson);
        assertFalse($allJson['migrationRequired']);
        assertSame('json', $allJson['storage']);
        assertSame(2, count($allJson['data']));

        $onlyNov = CierreRepository::list($basePdo, $baseCaps, 30, $tmpJson, '2026-11');
        assertSame(1, count($onlyNov['data']));
        assertSame('05/11/2026', $onlyNov['data'][0]['fecha']);

        $badMonthEx = assertThrows(HttpException::class, static function () use ($basePdo, $baseCaps, $tmpJson): void {
            CierreRepository::list($basePdo, $baseCaps, 30, $tmpJson, '2026-13');
        });
        assertSame(400, $badMonthEx->getStatusCode());
        assertSame('INVALID_FILTER', $badMonthEx->getErrorCode());

        // 2) With MySQL cierres_jornada table -> merges legacy MySQL rows without duplicating JSON+MySQL entries
        $enhPdo = repoTest_createEnhancedSqlitePdo();
        $enhCaps = repoTest_enhancedCapabilities();
        $enhPdo->exec("
            INSERT INTO cierres_jornada (id, turno, fecha, hora, analista_id, analista_nombre, mensaje_completo, created_at)
            VALUES (50, 'Diurno', '01/12/2026', '18:00:00', 2, 'Andres Rodriguez', 'Cierre legacy MySQL', '2026-12-01 18:00:00')
        ");

        $dual = CierreRepository::create($enhPdo, [
            'turno' => 'Nocturno',
            'fecha' => '11/12/2026',
            'hora' => '23:00:00',
            'analista' => 'Wuilmer Pulgar',
            'mensajeCompleto' => 'Cierre dual mysql+json',
        ], $enhCaps, $tmpJson, 'America/Caracas');
        assertSame('mysql+json', $dual['storage']);
        assertTrue(is_int($dual['id']) && $dual['id'] > 50);
        assertSame($dual['id'], $dual['data']['dbId']);

        $merged = CierreRepository::list($enhPdo, $enhCaps, 30, $tmpJson);
        assertSame('mysql+json', $merged['storage']);
        // 2 JSON entries from step 1 + 1 new dual entry + 1 legacy MySQL row (id=50) = 4 total (no duplicate for new dual entry)
        assertSame(4, count($merged['data']));
    } finally {
        @unlink($tmpJson);
        @unlink($tmpJson . '.lock');
    }
});

// Optional live MySQL integration check when TEST_MYSQL_DSN is configured
$mysqlDsn = getenv('TEST_MYSQL_DSN');
if (is_string($mysqlDsn) && trim($mysqlDsn) !== '') {
    test('MySQL integration smoke test via TEST_MYSQL_DSN', function () use ($mysqlDsn): void {
        $user = getenv('TEST_MYSQL_USER') ?: 'root';
        $pass = getenv('TEST_MYSQL_PASS');
        $pass = $pass === false ? '' : $pass;

        $pdo = new PDO($mysqlDsn, $user, $pass, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
        ]);

        $caps = SchemaInspector::inspect($pdo);
        $catalogs = CatalogRepository::getAll($pdo);
        assertTrue(count($catalogs['analistas']) > 0);
        assertTrue(count($catalogs['tiposFalla']) > 0);
        assertTrue(count($catalogs['equipos']) > 0);

        $list = RegistroRepository::list($pdo, ['limit' => 5], $caps, 'America/Caracas');
        assertTrue($list['totalCount'] >= 0);
        assertTrue(count($list['data']) <= 5);

        $stats = RegistroRepository::getStats($pdo);
        assertSame($list['totalCount'], $stats['totalRows']);
    });
}

test('OrdenSaeRepository tracks NOC orders for 30 min, saves FINALIZADA once, ignores CANCELADA/EXPIRED, and lists with filters', function (): void {
    $pdo = repoTest_createEnhancedSqlitePdo();
    $config = ['timezone' => 'America/Caracas'];
    $t0Ms = (int) (strtotime('2026-12-14T14:00:00Z') * 1000);

    $openOrderFin = [
        'idOrden' => 'PHP-ORD-1',
        'nroOrden' => 'WM30001',
        'nroContrato' => 'WM010001',
        'cliente' => 'Cliente PHP',
        'statusOrden' => 'CREADA',
        'tipoOrden' => 'ORDEN DE RECLAMOS WAVE',
        'detalleTipoOrden' => 'SIN NAVEGACION',
        'fechaOrden' => '2026-12-14',
        'horaOrden' => '10:00:00',
        'createdAt' => '2026-12-14T14:00:00.000Z',
        'observacion' => 'SOPORTE L1 Y L2 (NOC): Revisión',
        'franquicia' => 'WAVE MGTA',
        'ciudad' => 'PORLAMAR',
        'sector' => 'CENTRO',
        'grupoTrabajo' => 'Soporte nivel 1',
    ];
    $openOrderCancel = array_merge($openOrderFin, ['idOrden' => 'PHP-ORD-2', 'nroOrden' => 'WM30002']);
    $openOrderExpire = array_merge($openOrderFin, ['idOrden' => 'PHP-ORD-3', 'nroOrden' => 'WM30003']);
    $excludedOps = array_merge($openOrderFin, ['idOrden' => 'PHP-ORD-4', 'nroOrden' => 'WM30004', 'grupoTrabajo' => 'OPERACIONES']);

    // Cycle 1: 3 scoped orders enter TRACKING
    $c1 = OrdenSaeRepository::syncTrackedOrders(
        $pdo,
        $config,
        [$openOrderFin, $openOrderCancel, $openOrderExpire, $excludedOps],
        $t0Ms,
        static fn (string $id): ?array => null,
        static fn (): array => []
    );
    assertSame(3, $c1['trackedAdded']);
    assertSame(3, $c1['activeTracking']);

    // Cycle 2 (+8 min): PHP-ORD-1 FINALIZADA, PHP-ORD-2 CANCELADA, PHP-ORD-3 still open
    $detailCalls = [];
    $c2 = OrdenSaeRepository::syncTrackedOrders(
        $pdo,
        $config,
        [$openOrderExpire],
        $t0Ms + (8 * 60 * 1000),
        static function (string $id) use (&$detailCalls): ?array {
            $detailCalls[] = $id;
            if ($id === 'PHP-ORD-1') {
                return [
                    'idOrden' => 'PHP-ORD-1',
                    'nroOrden' => 'WM30001',
                    'nroContrato' => 'WM010001',
                    'cliente' => 'Cliente PHP',
                    'statusOrden' => 'FINALIZADA',
                    'tipoOrden' => 'ORDEN DE RECLAMOS WAVE',
                    'detalleTipoOrden' => 'SIN NAVEGACION',
                    'grupoTrabajo' => 'Soporte nivel 1',
                    'franquicia' => 'WAVE MGTA',
                    'ciudad' => 'PORLAMAR',
                    'sector' => 'CENTRO',
                    'observacion' => 'SOPORTE L1 Y L2 (NOC): Revisión',
                    'comentarioFinalizacion' => 'Listo',
                    'fechaOrden' => '2026-12-14',
                    'horaEmi' => '10:00:00',
                    'fechaFinal' => '2026-12-14',
                    'horaFin' => '10:08:35',
                    'loginEmi' => 'WVMIGUEL',
                    'loginImp' => 'WVDAVID',
                    'loginFin' => 'WVANDRES',
                ];
            }
            if ($id === 'PHP-ORD-2') {
                return [
                    'idOrden' => 'PHP-ORD-2',
                    'nroOrden' => 'WM30002',
                    'statusOrden' => 'CANCELADA',
                    'fechaOrden' => '2026-12-14',
                    'horaEmi' => '10:00:00',
                ];
            }
            return null;
        },
        static fn (): array => [
            'WVANDRES' => ['login' => 'WVANDRES', 'nombre' => 'ANDRES ENRIQUE', 'apellido' => 'RODRIGUEZ MARTINEZ', 'fullName' => 'ANDRES ENRIQUE RODRIGUEZ MARTINEZ'],
        ]
    );
    assertSame(2, $c2['checked']);
    assertSame(1, $c2['finalizedSaved']);
    assertSame(1, $c2['cancelledStopped']);
    assertSame(1, $c2['activeTracking']);

    // Cycle 3 (+45 min): PHP-ORD-3 stays TRACKING when still open beyond 30 min
    $c3Renew = OrdenSaeRepository::syncTrackedOrders(
        $pdo,
        $config,
        [$openOrderExpire],
        $t0Ms + (45 * 60 * 1000),
        static fn (string $id): ?array => ['idOrden' => $id, 'statusOrden' => 'CREADA'],
        static fn (): array => []
    );
    assertSame(0, $c3Renew['checked']);
    assertSame(0, $c3Renew['expiredStopped']);
    assertSame(1, $c3Renew['activeTracking']);

    // Cycle 4 (+25 h while missing from open list): PHP-ORD-3 hits 24h limit -> checked & marked EXPIRED
    $c3 = OrdenSaeRepository::syncTrackedOrders(
        $pdo,
        $config,
        [],
        $t0Ms + (45 * 60 * 1000) + ((OrdenSaeRepository::WATCH_WINDOW_SECONDS + 60) * 1000),
        static fn (string $id): ?array => ['idOrden' => $id, 'statusOrden' => 'CREADA'],
        static fn (): array => []
    );
    assertSame(1, $c3['checked']);
    assertSame(1, $c3['expiredStopped']);
    assertSame(0, $c3['activeTracking']);

    $list = OrdenSaeRepository::list($pdo, ['q' => 'WM30001', 'analista_id' => '2']);
    assertSame(1, count($list['data']));
    assertSame('WM30001', $list['data'][0]['nroOrden']);
    assertSame(2, $list['data'][0]['analistaId']);
    assertSame('Andres Rodriguez', $list['data'][0]['analistaNombre']);
    assertSame(515, $list['data'][0]['tiempoTranscurridoSeg']);
    assertSame('8 min 35 seg', $list['data'][0]['tiempoTranscurridoTexto']);
    assertSame('8 min 35 seg', $list['stats']['avgTexto']);

    assertSame('0 min 0 seg', OrdenSaeRepository::formatElapsedDuration(0));
    assertSame('0 min 45 seg', OrdenSaeRepository::formatElapsedDuration(45));
    assertSame('9 min 30 seg', OrdenSaeRepository::formatElapsedDuration(570));
    assertSame('75 min 25 seg', OrdenSaeRepository::formatElapsedDuration(4525));

    // Legacy row with tiempoTranscurridoSeg=901 is re-formatted and counted outside SLA
    $pdo->prepare('INSERT INTO ordenes_sae (descripcion, analista_id, fecha_registro) VALUES (?, ?, ?)')
        ->execute([
            json_encode([
                'idOrden' => 'PHP-LEG-901',
                'nroOrden' => 'WM30901',
                'statusOrden' => 'FINALIZADA',
                'tiempoTranscurridoSeg' => 901,
                'tiempoTranscurridoMin' => 15,
                'tiempoTranscurridoTexto' => '15 min',
            ]),
            2,
            '2026-12-14 10:25:00',
        ]);
    $allList = OrdenSaeRepository::list($pdo, ['analista_id' => '2']);
    assertSame(2, count($allList['data']));
    assertSame('15 min 1 seg', $allList['data'][0]['tiempoTranscurridoTexto']);
    assertSame(1, $allList['stats']['withinSla']);
    assertSame(1, $allList['stats']['outsideSla']);
});

test('OrdenSaeRepository::isNocScopedOrder includes NOC token groups while preserving exclusions and boundaries', function (): void {
    assertSame(true, OrdenSaeRepository::isNocScopedOrder(['grupoTrabajo' => 'NOC']));
    assertSame(true, OrdenSaeRepository::isNocScopedOrder(['grupoTrabajo' => 'Monitoreo NOC']));
    assertSame(true, OrdenSaeRepository::isNocScopedOrder(['grupoTrabajo' => 'NOC_L1']));
    assertSame(true, OrdenSaeRepository::isNocScopedOrder(['grupoTrabajo' => 'Equipo (NOC)']));

    assertSame(false, OrdenSaeRepository::isNocScopedOrder(['grupoTrabajo' => 'Soporte NOC']));
    assertSame(false, OrdenSaeRepository::isNocScopedOrder(['grupoTrabajo' => 'OPERACIONES NOC']));
    assertSame(false, OrdenSaeRepository::isNocScopedOrder(['grupoTrabajo' => 'Monitoreo NOC', 'observacion' => 'Derivado a Soporte NOC']));
    assertSame(false, OrdenSaeRepository::isNocScopedOrder(['grupoTrabajo' => 'Guardia Nocturna']));
});

