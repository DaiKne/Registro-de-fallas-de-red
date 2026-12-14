-- ============================================================================
-- Registro-NOC: Respaldo completo actual de Cloudflare D1 (SQLite)
-- ============================================================================
-- Base de datos: registro-noc-db (8e82d504-85f2-49b8-9db1-468b03b69419)
-- Capturado (UTC): 2026-12-14T16:00:26.596Z
-- Conteo exacto de filas por tabla:
--   * analistas: 14
--   * tipos_de_fallas: 8
--   * equipo_hub_olt: 52
--   * registros: 66
--   * cierres_jornada: 0
--   * correlativo_secuencia: 1
--   * push_subscriptions: 9
--   * push_noc_state: 1
--   * push_adminolt_state: 1
--   * push_smartolt_state: 1
--   * adminolt_snapshot: 1
--   * smartolt_snapshot: 1
--   * d1_migrations: 7
-- NOTA D1: Sin transacciones explícitas para compatibilidad con cf d1 execute.
-- ============================================================================

-- 1. Estructura de tablas

CREATE TABLE IF NOT EXISTS analistas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  nivel TEXT DEFAULT NULL
);

CREATE TABLE IF NOT EXISTS tipos_de_fallas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  descripcion TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS equipo_hub_olt (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  descripcion TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS registros (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  id_evento TEXT NOT NULL,
  estado TEXT NOT NULL CHECK (estado IN ('INICIO', 'ACTUALIZACION', 'FINALIZACION')),
  analista_id INTEGER DEFAULT NULL REFERENCES analistas(id) ON DELETE SET NULL ON UPDATE CASCADE,
  fecha_inicio TEXT NOT NULL,
  hora_inicio TEXT NOT NULL,
  hora_accion TEXT DEFAULT NULL,
  fecha_accion TEXT DEFAULT NULL,
  tipo_falla_id INTEGER DEFAULT NULL REFERENCES tipos_de_fallas(id) ON DELETE SET NULL ON UPDATE CASCADE,
  equipo_id INTEGER DEFAULT NULL REFERENCES equipo_hub_olt(id) ON DELETE SET NULL ON UPDATE CASCADE,
  origen TEXT DEFAULT NULL,
  tarjeta TEXT DEFAULT NULL,
  pon TEXT DEFAULT NULL,
  caja_nap TEXT DEFAULT NULL,
  coordenadas TEXT DEFAULT NULL,
  usuarios INTEGER DEFAULT NULL,
  ticket TEXT DEFAULT NULL,
  tiempo_afectacion TEXT DEFAULT NULL,
  observacion TEXT DEFAULT NULL,
  acciones TEXT DEFAULT NULL,
  created_at TEXT DEFAULT NULL,
  client_uid TEXT DEFAULT NULL,
  fecha_actualizacion TEXT DEFAULT NULL,
  observacion_actualizacion TEXT DEFAULT NULL
);

CREATE TABLE IF NOT EXISTS cierres_jornada (
  id TEXT PRIMARY KEY,
  turno TEXT NOT NULL,
  fecha TEXT NOT NULL,
  fecha_iso TEXT NOT NULL DEFAULT '',
  hora TEXT NOT NULL,
  analista_id INTEGER DEFAULT NULL REFERENCES analistas(id) ON DELETE SET NULL ON UPDATE CASCADE,
  analista_nombre TEXT NOT NULL DEFAULT '',
  proveedor TEXT NOT NULL DEFAULT '',
  antenas TEXT NOT NULL DEFAULT '',
  adicional TEXT NOT NULL DEFAULT '',
  eventos_json TEXT NOT NULL DEFAULT '[]',
  total_eventos INTEGER NOT NULL DEFAULT 0,
  activos INTEGER NOT NULL DEFAULT 0,
  finalizados INTEGER NOT NULL DEFAULT 0,
  mensaje_completo TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS correlativo_secuencia (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_corr INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT DEFAULT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS push_noc_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  seen_ids_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS push_adminolt_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  states_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS push_smartolt_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  states_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS adminolt_snapshot (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  snapshot_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  excluded_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS smartolt_snapshot (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  snapshot_json TEXT,
  agent_health_json TEXT NOT NULL,
  collected_at TEXT,
  received_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS "d1_migrations"(
		id         INTEGER PRIMARY KEY AUTOINCREMENT,
		name       TEXT UNIQUE,
		applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);

-- 2. Índices

CREATE INDEX IF NOT EXISTS idx_cierres_jornada_created_at ON cierres_jornada(created_at);
CREATE INDEX IF NOT EXISTS idx_cierres_jornada_fecha_iso ON cierres_jornada(fecha_iso);
CREATE INDEX IF NOT EXISTS idx_registros_analista ON registros(analista_id);
CREATE INDEX IF NOT EXISTS idx_registros_equipo ON registros(equipo_id);
CREATE INDEX IF NOT EXISTS idx_registros_fecha_estado ON registros(fecha_inicio, estado);
CREATE INDEX IF NOT EXISTS idx_registros_id_evento ON registros(id_evento);
CREATE INDEX IF NOT EXISTS idx_registros_tipo_falla ON registros(tipo_falla_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_registros_client_uid
  ON registros(client_uid) WHERE client_uid IS NOT NULL;

-- 3. Limpieza previa para restauración completa (sin tocar d1_migrations)

DELETE FROM registros;
DELETE FROM cierres_jornada;
DELETE FROM correlativo_secuencia;
DELETE FROM push_subscriptions;
DELETE FROM push_noc_state;
DELETE FROM push_adminolt_state;
DELETE FROM push_smartolt_state;
DELETE FROM adminolt_snapshot;
DELETE FROM smartolt_snapshot;
DELETE FROM equipo_hub_olt;
DELETE FROM tipos_de_fallas;
DELETE FROM analistas;

-- 4. Volcado de datos

-- Tabla analistas: 14 fila(s)
INSERT INTO analistas (id, nombre, nivel) VALUES
  (1, 'Adaylouise Marin', '2'),
  (2, 'Andres Rodriguez', '2'),
  (3, 'David Moro', '2'),
  (4, 'Diego Indriago', '1'),
  (5, 'Kailyn Carrión', '1'),
  (6, 'Leonardo Hernandez', '1'),
  (7, 'Lucia Silva', '1'),
  (8, 'Moises Gómez', '1'),
  (9, 'Oscar Ramirez', '2'),
  (10, 'Valentina Noriega', '1'),
  (11, 'Verónica Cardona', '1'),
  (12, 'Wuilmer Pulgar', '1'),
  (13, 'Juan Valerio', '2'),
  (14, 'Yunay Carreño', '2');

-- Tabla tipos_de_fallas: 8 fila(s)
INSERT INTO tipos_de_fallas (id, descripcion) VALUES
  (1, 'Afectación OLT'),
  (2, 'Avería de Red'),
  (3, 'Falla de energía en sectorial (RF)'),
  (4, 'Falla eléctrica en el HUB'),
  (5, 'LOS Parcial-OLT'),
  (6, 'LOS Total-OLT'),
  (7, 'Mtto. de Red óptica'),
  (8, 'Problemas en NAP');

-- Tabla equipo_hub_olt: 52 fila(s)
INSERT INTO equipo_hub_olt (id, descripcion) VALUES
  (1, '202 - OLT-HUAWEI-CARUPANO(Wavered)'),
  (2, '207 - OLT-HUAWEI-MARIÑO-BLUESKY(Wave)'),
  (3, '208 - OLT-HUAWEI-ANTOLIN-VISTA-HERMOSA(Wave)'),
  (4, '233 - OLT-HUAWEI-MGTA-ARISMENDI(Wave)'),
  (5, '257 - OLT-HUAWEI-GARCIA-VILLAROSA(Wave)'),
  (6, 'OLT1-N5BDPZ-ZONA3 / OLT2-N5BDPZ-ZONA3'),
  (7, 'OLT1-N9-R1-ZONA3-MGTA'),
  (8, 'OLT1-R3-ZONA1'),
  (9, 'OLT2-N5BDPZ-ZONA3'),
  (10, 'OLT3-N4BDR-ZONA3'),
  (11, 'OLT3-N4BDR-ZONA3 / OLT5-N4BDR-ZONA3 / OLT4-N4BDR-ZONA3'),
  (12, 'OLT5-N4BDR-ZONA3'),
  (13, '5261-HUB-VISTA-HERMOSA'),
  (14, 'HUB-ATAMO-CORPOELEC'),
  (15, 'HUB-BLUESKY'),
  (16, 'HUB-CARUPANO'),
  (17, 'HUB-CARUPANO-CORPOELEC'),
  (18, 'HUB-PUNTA-DE-PIEDRA-CORPOELEC'),
  (19, 'HUB-PUNTA-DE-PIEDRAS'),
  (20, 'HUB-VILLA-ROSA'),
  (21, 'HUB-VILLA-ROSA-CORPOELEC'),
  (22, 'HUB-VISTA-HERMOSA-CORPOELEC'),
  (23, 'HUB-VISTA-HERMOSA-CORPOELEC / 5261-HUB-VISTA-HERMOSA'),
  (24, 'Hub VSol - Boca de Pozo'),
  (25, 'Hub VSol - Boca del Rio'),
  (26, 'Nodo Casa Alta'),
  (27, 'Nodo Espartacus'),
  (28, 'Nodo Genoves'),
  (29, 'Nodo Pinamar'),
  (30, 'Nodo Riomar'),
  (31, 'Nodo Spartasuits'),
  (32, 'Nodo Villamar'),
  (33, '270 - OLT-HUAWEI-MARGARITA-TUBORES(W'),
  (34, 'HUB-ATAMO-ARISMENDI'),
  (35, '267 - OLT-HUAWEI-MARIÑO-BLUESKY-II(Wave)'),
  (36, '271 - OLT-HUAWEI-CARUPANO-II Wave'),
  (37, 'OLT4-Z2-VENETUR'),
  (38, 'OLT6-ZONA1'),
  (39, 'OLT1-N5BDPZ-ZONA3'),
  (40, 'OLT2-R3-ZONA1'),
  (41, 'OLT2-R2-ZONA1-MGTA'),
  (42, 'OLT4-N4BDR-ZONA3'),
  (43, 'Hub VSol - La Isleta'),
  (44, 'Nodo Garden'),
  (45, 'Nodo La sierra'),
  (46, 'Nodo Las Guevaras'),
  (47, 'Nodo Venetur'),
  (48, 'Nodo Las Olas'),
  (49, 'Nodo Lomas del Encanto'),
  (50, 'Nodo Alaqua');
INSERT INTO equipo_hub_olt (id, descripcion) VALUES
  (51, 'OLT2-R1-ZONA3'),
  (52, 'OLT3-N4BDR-ZONA3 / OLT4-N4BDR-ZONA3 / OLT5-N4BDR-ZONA3');

-- Tabla registros: 66 fila(s)
INSERT INTO registros (id, id_evento, estado, analista_id, fecha_inicio, hora_inicio, hora_accion, fecha_accion, tipo_falla_id, equipo_id, origen, tarjeta, pon, caja_nap, coordenadas, usuarios, ticket, tiempo_afectacion, observacion, acciones, created_at, client_uid, fecha_actualizacion, observacion_actualizacion) VALUES
  (1, 'EV-I-0000001', 'INICIO', 4, '2026-12-11', '12:05:00', NULL, NULL, 2, 13, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Prueba', NULL, '2026-12-11 12:05:55', 'fe54cb2c-4b44-4f68-9256-da0a404cf0f5', NULL, NULL),
  (2, 'EV-F-0000001', 'FINALIZACION', 4, '2026-12-11', '12:05:00', '12:06:00', '2026-12-11', 2, 13, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 min', 'Prueba', NULL, '2026-12-11 12:06:17', 'dc191b78-eacf-40c9-8eaa-77b8516df8da', '2026-12-11 12:06:00', 'Prueba'),
  (3, 'EV-I-0000002', 'INICIO', 4, '2026-12-11', '12:07:00', NULL, NULL, 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla eléctrica en la zona del HUB', NULL, '2026-12-11 12:49:38', '4a5acebf-5b6b-4516-9951-4c54bc9dfa45', NULL, NULL),
  (4, 'EV-A-0000002', 'ACTUALIZACION', 4, '2026-12-11', '12:07:00', '14:31:00', '2026-12-11', 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 h 24 min', 'Se presenta falla eléctrica en la zona del HUB', NULL, '2026-12-11 14:32:38', '548d5384-f53f-49f3-8bd9-0711b2b10bfb', '2026-12-11 14:31:00', 'Se presenta falla eléctrica en la zona del HUB'),
  (5, 'EV-A-0000002', 'ACTUALIZACION', 4, '2026-12-11', '12:07:00', '16:05:00', '2026-12-11', 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 h 58 min', 'Se presenta falla eléctrica en la zona del HUB', NULL, '2026-12-11 16:07:21', 'c41af450-afb9-409d-a14e-942c9763b5ee', '2026-12-11 16:05:00', 'Se presenta falla eléctrica en la zona del HUB

Continua la afectación eléctrica en el HUB'),
  (6, 'EV-A-0000003', 'ACTUALIZACION', 4, '2026-12-04', '08:52:00', '16:36:00', '2026-12-11', 8, 4, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '175 hora(s) 44 minuto(s)', 'Caja con potencia degradada', NULL, '2026-12-11 16:42:28', '718b73f0-a295-4159-a109-b00cfb92101f', '2026-12-11 16:36:00', 'Caja con potencia degradada'),
  (7, 'EV-A-0000004', 'ACTUALIZACION', 14, '2026-12-09', '19:30:00', '16:45:00', '2026-12-11', 8, 40, NULL, NULL, NULL, 'Z3O2P4N15 | NAP 5 Francisco de Miranda', '10.9559185769, -63.94626397', 7, 'WM18041', '45 hora(s) 15 minuto(s)', 'Se mantiene avería en la caja Z3O2P4N15 Francisco de Miranda', NULL, '2026-12-11 16:47:32', 'e9a584bc-535b-4794-b91f-eb042350a5c7', '2026-12-11 16:45:00', 'Se mantiene avería en la caja Z3O2P4N15 Francisco de Miranda'),
  (8, 'EV-A-0000005', 'ACTUALIZACION', 11, '2026-12-03', '10:27:00', '16:55:00', '2026-12-11', 6, 4, NULL, '1', '13', 'H4T1P13', '11.0035201242, -63.8615378703', 35, NULL, '198 hora(s) 28 minuto(s)', 'Se mantiene incidencia', NULL, '2026-12-11 16:57:19', 'ba37c618-9aee-46e4-9b85-caa16d74dc83', '2026-12-11 16:55:00', 'Se mantiene incidencia'),
  (9, 'EV-I-0000006', 'INICIO', 12, '2026-12-11', '14:32:00', NULL, NULL, 8, 3, NULL, '2', '3', 'H2T2P3N8, H2T2P3N1, H2T2P3N4, H2T2P3N5, H2T2P3N8', NULL, NULL, 'WM18994', NULL, 'Potencia degradada en la zona de Antolin del campo Aricagua, afectando a los abonados de la tarjeta 2 PON 3', NULL, '2026-12-11 17:00:25', '2262ac7c-9c16-4500-9dc9-61b6a8b27b36', NULL, NULL),
  (10, 'EV-A-0000002', 'ACTUALIZACION', 10, '2026-12-11', '12:07:00', '17:09:00', '2026-12-11', 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '5 h 2 min', 'Se presenta falla eléctrica en la zona del HUB', NULL, '2026-12-11 17:09:47', 'ad75917d-cb8b-446c-af89-8b4de614b5a5', '2026-12-11 17:09:00', 'Se presenta falla eléctrica en la zona del HUB

Continua la afectación eléctrica en el HUB

Persiste afectación en el HUB.'),
  (11, 'EV-F-0000002', 'FINALIZACION', 10, '2026-12-11', '12:07:00', '17:41:00', '2026-12-11', 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '5 h 34 min', 'Se presenta falla eléctrica en la zona del HUB', NULL, '2026-12-11 17:41:49', '8521c239-e5e3-4bc6-a6e4-3e180663896b', '2026-12-11 17:41:00', 'Se presenta falla eléctrica en la zona del HUB

Continua la afectación eléctrica en el HUB

Persiste afectación en el HUB.

Se restablece servicio eléctrico en el HUB.'),
  (12, 'EV-I-0000007', 'INICIO', 14, '2026-12-11', '18:16:00', NULL, NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Origen eléctrico', NULL, '2026-12-11 18:29:51', '547e65d8-82de-40f7-99b7-0961f323289c', NULL, NULL),
  (13, 'EV-A-0000007', 'ACTUALIZACION', 14, '2026-12-11', '18:16:00', '19:34:00', '2026-12-11', 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 18 min', 'Origen eléctrico', NULL, '2026-12-11 19:34:39', 'ffe9bf2a-9b55-40b3-ad62-00e1095001d3', '2026-12-11 19:34:00', 'Persiste falla eléctrica en el HUB.'),
  (14, 'EV-A-0000007', 'ACTUALIZACION', 10, '2026-12-11', '18:16:00', '20:28:00', '2026-12-11', 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 h 12 min', 'Origen eléctrico', NULL, '2026-12-11 20:29:16', '2f871d73-89eb-4c06-8c85-c3004b5acbcc', '2026-12-11 20:28:00', 'Persiste falla eléctrica en el HUB.

Persiste afectación en el HUB.'),
  (15, 'EV-A-0000007', 'ACTUALIZACION', 10, '2026-12-11', '18:16:00', '21:21:00', '2026-12-11', 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 h 5 min', 'Origen eléctrico', NULL, '2026-12-11 21:21:36', 'b7b618d4-54c6-4269-a42b-9e9189b11aab', '2026-12-11 21:21:00', 'Persiste falla eléctrica en el HUB.

Persiste afectación en el HUB.

Persiste afectación en el HUB.'),
  (16, 'EV-A-0000007', 'ACTUALIZACION', 14, '2026-12-11', '18:16:00', '22:24:00', '2026-12-11', 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '4 h 8 min', 'Origen eléctrico', NULL, '2026-12-11 22:24:47', '0dcb727e-3cce-4fe5-a039-7975ae53c686', '2026-12-11 22:24:00', 'Persiste falla eléctrica en el HUB.

Persiste afectación en el HUB.

Persiste afectación en el HUB.

Persiste afectación'),
  (17, 'EV-A-0000007', 'ACTUALIZACION', 14, '2026-12-11', '18:16:00', '23:28:00', '2026-12-11', 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '5 h 12 min', 'Origen eléctrico', NULL, '2026-12-11 23:28:54', 'f0726409-0bcc-4d8e-a4ee-5a61adfcded7', '2026-12-11 23:28:00', 'Persiste falla eléctrica en el HUB.

Persiste afectación en el HUB.

Persiste afectación en el HUB.

Persiste afectación

Persiste afectación en el HUB.'),
  (18, 'EV-F-0000007', 'FINALIZACION', 14, '2026-12-11', '18:16:00', '00:01:00', '2026-12-12', 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '5 h 45 min', 'Origen eléctrico', NULL, '2026-12-12 08:18:17', '1243335b-36bc-4767-a697-9c9e4311a9f7', '2026-12-12 00:01:00', 'Persiste falla eléctrica en el HUB.

Persiste afectación en el HUB.

Persiste afectación en el HUB.

Persiste afectación

Persiste afectación en el HUB.

Se restableció afectacion electrica'),
  (19, 'EV-I-0000008', 'INICIO', 12, '2026-12-12', '09:55:00', NULL, NULL, 3, 26, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-12 10:10:21', 'a09f55b7-14a7-435b-b17b-41eed360a6b3', NULL, NULL),
  (20, 'EV-F-0000008', 'FINALIZACION', 12, '2026-12-12', '09:55:00', '11:05:00', '2026-12-12', 3, 26, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 10 min', 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-12 11:05:41', '69e9ff4d-c6ea-4ce0-9f36-273023ea97d2', '2026-12-12 11:05:00', 'Se restableció la energía eléctrica en el sectorial'),
  (21, 'EV-I-0000009', 'INICIO', 12, '2026-12-12', '12:00:00', NULL, NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 12:11:44', 'dc73e9dc-30f5-402b-b404-79063074bffd', NULL, NULL),
  (22, 'EV-A-0000009', 'ACTUALIZACION', 12, '2026-12-12', '12:00:00', '13:23:00', '2026-12-12', 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 23 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 13:23:52', '83abdc26-d330-4e1e-b2e8-3ce4465e4c81', '2026-12-12 13:23:00', 'Continúa la afectación eléctrica en el HUB'),
  (23, 'EV-I-0000010', 'INICIO', 12, '2026-12-12', '14:00:00', NULL, NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 14:18:36', '388f7473-7cd1-4d8b-90f6-fefd08b43147', NULL, NULL),
  (24, 'EV-I-0000011', 'INICIO', 12, '2026-12-12', '14:06:00', NULL, NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 14:19:59', 'a6924c1d-1c18-4a1a-b6f2-0ee7548711c8', NULL, NULL),
  (25, 'EV-F-0000009', 'FINALIZACION', 12, '2026-12-12', '12:00:00', '14:05:00', '2026-12-12', 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 h 5 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 14:21:22', '31146242-f576-4c35-8d87-3918c2f0a9a5', '2026-12-12 14:05:00', 'Continúa la afectación eléctrica en el HUB

Se restableció la energía eléctrica en el HUB'),
  (26, 'EV-F-0000011', 'FINALIZACION', 12, '2026-12-12', '14:06:00', '15:18:00', '2026-12-12', 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 12 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 15:26:17', '37a6011b-1b27-4eea-984f-475274eccbb1', '2026-12-12 15:18:00', 'Se restableció la energía eléctrica en el HUB'),
  (27, 'EV-A-0000010', 'ACTUALIZACION', 12, '2026-12-12', '14:00:00', '15:27:00', '2026-12-12', 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 27 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 15:27:47', 'b7f21b79-13c5-4e6f-8008-2b7570d55fb0', '2026-12-12 15:27:00', 'Continúa la afectación eléctrica en el HUB'),
  (28, 'EV-A-0000010', 'ACTUALIZACION', 12, '2026-12-12', '14:00:00', '15:42:00', '2026-12-12', 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 42 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 15:42:04', 'ac2e0034-6256-4524-a9bb-6706dcada5cc', '2026-12-12 15:42:00', 'Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB'),
  (29, 'EV-A-0000010', 'ACTUALIZACION', 12, '2026-12-12', '14:00:00', '15:54:00', '2026-12-12', 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 54 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 15:55:36', '55d9c8fa-7885-46b7-9138-a11ed767be9e', '2026-12-12 15:54:00', 'Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB'),
  (30, 'EV-A-0000010', 'ACTUALIZACION', 12, '2026-12-12', '14:00:00', '15:56:00', '2026-12-12', 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 56 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 15:56:08', '9804826e-2d09-48b2-b8c2-1bc1d68cd4be', '2026-12-12 15:56:00', 'Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB'),
  (31, 'EV-A-0000010', 'ACTUALIZACION', 7, '2026-12-12', '14:00:00', '16:49:00', '2026-12-12', 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 h 49 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 16:49:38', '1474bd11-9cb7-4133-b732-cbf154b8afe6', '2026-12-12 16:49:00', 'Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB'),
  (32, 'EV-F-0000010', 'FINALIZACION', 10, '2026-12-12', '14:00:00', '17:00:00', '2026-12-12', 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 h 0 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 17:01:23', 'b03cc9f7-560f-4adb-aa9f-387e6456bd24', '2026-12-12 17:00:00', 'Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Se restableció la energía eléctrica en el HUB.'),
  (33, 'EV-F-0000003', 'FINALIZACION', 14, '2026-12-04', '08:52:00', '17:39:00', '2026-12-12', 8, 4, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '200 h 47 min', 'Caja con potencia degradada', NULL, '2026-12-12 17:41:06', '6deaf86f-5cf4-435e-b3b2-40c5e77a09e5', '2026-12-12 17:39:00', 'Caja con potencia degradada

Ticket sin detalles, se finaliza como prueba'),
  (34, 'EV-F-0000004', 'FINALIZACION', 14, '2026-12-09', '19:30:00', '22:30:00', '2026-12-11', 8, 40, NULL, NULL, NULL, 'Z3O2P4N15 | NAP 5 Francisco de Miranda', '10.9559185769, -63.94626397', 7, 'WM18041', '51 h 0 min', 'Se mantiene avería en la caja Z3O2P4N15 Francisco de Miranda', NULL, '2026-12-12 22:31:57', 'b9ae025b-0126-450c-b959-e1518be7f342', '2026-12-11 22:30:00', 'Se mantiene avería en la caja Z3O2P4N15 Francisco de Miranda

Fusión'),
  (35, 'EV-A-0000005', 'ACTUALIZACION', 11, '2026-12-03', '10:27:00', '23:35:00', '2026-12-12', 6, 4, NULL, '1', '13', 'H4T1P13', '11.0035201242, -63.8615378703', 35, NULL, '229 h 8 min', 'Se mantiene incidencia', NULL, '2026-12-12 23:36:20', '3daf20b5-f403-4268-a1f9-ef6ec7308d8a', '2026-12-12 23:35:00', 'Se mantiene incidencia

_Se mantiene fallas en el servicio de los siguientes abonados por degradación en potencia óptica de la caja H4T1P13N4
Coordenada: 11.0035201242, -63.8615378703
WM000722 - 14010733 - BERKYS TRINIDAD ROJAS
WM002431 - 18399096 - JOSE ALEJANDRO CARREnO
WM008680 - 30008609 - RAFAEL ALEJANDRO SERRA MUNDARAIN
WM010783 - 27547241 - DIOSMARIS DEL VALLE ASTUDILLO PATInO_'),
  (36, 'EV-I-0000012', 'INICIO', 9, '2026-12-13', '05:10:00', NULL, NULL, 4, 18, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-13 08:17:33', 'ba2e2e46-7f1d-41be-9979-c83083a07f1b', NULL, NULL),
  (37, 'EV-I-0000013', 'INICIO', 9, '2026-12-13', '05:10:00', NULL, NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 08:19:01', '9e8da388-1702-44b8-beb7-cee04e3ccc29', NULL, NULL),
  (38, 'EV-I-0000014', 'INICIO', 9, '2026-12-13', '05:10:00', NULL, NULL, 3, 27, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 08:20:27', 'fa7b1d6e-c3ab-4c01-8f75-3b9c108bf1fd', NULL, NULL),
  (39, 'EV-I-0000015', 'INICIO', 12, '2026-12-13', '05:10:00', NULL, NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 08:20:50', '90e5cbf6-ef53-46d7-bc76-42367383b854', NULL, NULL),
  (40, 'EV-F-0000015', 'FINALIZACION', 12, '2026-12-13', '05:10:00', '08:21:00', '2026-12-13', 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 h 11 min', 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 08:21:16', '58fb2d35-e395-4be7-91ce-581e169d2701', '2026-12-13 08:21:00', 'Se restableció la energía eléctrica en el sectorial'),
  (41, 'EV-F-0000012', 'FINALIZACION', 9, '2026-12-13', '05:10:00', '08:20:00', '2026-12-13', 4, 18, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 h 10 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-13 08:21:18', 'b8cc5f2e-b331-4072-b99f-f3896eef07aa', '2026-12-13 08:20:00', 'Se restableció la energía eléctrica en el HUB'),
  (42, 'EV-F-0000013', 'FINALIZACION', 12, '2026-12-13', '05:10:00', '08:33:00', '2026-12-13', 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 h 23 min', 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 08:39:01', '4dfa5d7d-722c-4312-ac53-296eb69086f7', '2026-12-13 08:33:00', 'Se restableció la energía eléctrica en el sectorial'),
  (43, 'EV-F-0000014', 'FINALIZACION', 12, '2026-12-13', '05:10:00', '08:32:00', '2026-12-13', 3, 27, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 h 22 min', 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 08:40:01', 'd452635b-382b-4dee-993c-c2d013c7fb15', '2026-12-13 08:32:00', 'Se restableció la energía eléctrica en el sectorial'),
  (44, 'EV-I-0000016', 'INICIO', 4, '2026-12-13', '11:50:00', NULL, NULL, 1, 52, NULL, NULL, NULL, NULL, NULL, 1196, NULL, NULL, 'Se observa reinicio de las OLT´s de Boca de Rio, se están validando los servicios asociados', NULL, '2026-12-13 11:57:22', '21ea51e1-b5b4-41ea-836f-0f2943c5f885', NULL, NULL),
  (45, 'EV-I-0000017', 'INICIO', 9, '2026-12-13', '11:55:00', NULL, NULL, 4, 24, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el HUB
Laborando bajo respaldo de bateria', NULL, '2026-12-13 12:04:35', '8b13cac7-a5a8-4936-bd1b-6873440df7f4', NULL, NULL),
  (46, 'EV-A-0000017', 'ACTUALIZACION', 9, '2026-12-13', '11:55:00', '13:12:00', '2026-12-13', 4, 24, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 17 min', 'Se presenta afectación eléctrica en el HUB
Laborando bajo respaldo de bateria', NULL, '2026-12-13 13:12:45', '888141be-7a8b-4428-bd5d-c9d598d8529e', '2026-12-13 13:12:00', 'Continúa la afectación eléctrica en el HUB'),
  (47, 'EV-I-0000018', 'INICIO', 12, '2026-12-13', '12:35:00', NULL, NULL, 3, 26, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 13:51:09', 'a30edecb-9493-4bc0-912e-138d978bc9e7', NULL, NULL),
  (48, 'EV-F-0000017', 'FINALIZACION', 4, '2026-12-13', '11:55:00', '15:02:00', '2026-12-13', 4, 24, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 h 7 min', 'Se presenta afectación eléctrica en el HUB
Laborando bajo respaldo de bateria', NULL, '2026-12-13 15:02:29', 'c0725271-eb62-445f-8744-cd39aa8a6d4d', '2026-12-13 15:02:00', 'Continúa la afectación eléctrica en el HUB

Se restableció la energía eléctrica en el HUB'),
  (49, 'EV-F-0000016', 'FINALIZACION', 9, '2026-12-13', '11:50:00', '11:55:00', '2026-12-13', 1, 52, NULL, NULL, NULL, NULL, NULL, 1196, NULL, '5 min', 'Se observa reinicio de las OLT´s de Boca de Rio, se están validando los servicios asociados', NULL, '2026-12-13 15:12:48', '048006f8-4c08-4005-8589-4e4c9a858346', '2026-12-13 11:55:00', 'reinicio'),
  (50, 'EV-I-0000019', 'INICIO', 4, '2026-12-13', '15:21:00', NULL, NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 15:23:23', 'a3117faf-4ba6-4465-a9fc-536a1fbebfc0', NULL, NULL);
INSERT INTO registros (id, id_evento, estado, analista_id, fecha_inicio, hora_inicio, hora_accion, fecha_accion, tipo_falla_id, equipo_id, origen, tarjeta, pon, caja_nap, coordenadas, usuarios, ticket, tiempo_afectacion, observacion, acciones, created_at, client_uid, fecha_actualizacion, observacion_actualizacion) VALUES
  (51, 'EV-F-0000019', 'FINALIZACION', 4, '2026-12-13', '15:21:00', '15:34:00', '2026-12-13', 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '13 min', 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 15:34:21', 'cefc36c0-deed-4e9a-b17b-14f80bbf7808', '2026-12-13 15:34:00', 'Se restableció la energía eléctrica en el sectorial'),
  (52, 'EV-F-0000018', 'FINALIZACION', 7, '2026-12-13', '12:35:00', '16:25:00', '2026-12-13', 3, 26, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 h 50 min', 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 16:25:53', 'b4e18499-a253-4860-969d-a1e8857bbf24', '2026-12-13 16:25:00', 'Se restableció la energía eléctrica en el sectorial'),
  (53, 'EV-I-0000020', 'INICIO', 7, '2026-12-13', '16:26:00', NULL, NULL, 3, 29, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 16:27:07', '72959b2a-1b1f-4411-b36c-554ae01d4ec2', NULL, NULL),
  (54, 'EV-I-0000021', 'INICIO', 8, '2026-12-13', '17:41:00', NULL, NULL, 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-13 17:41:48', '1af07105-e7ea-4d4d-9827-1ab6aed29a51', NULL, NULL),
  (55, 'EV-A-0000021', 'ACTUALIZACION', 10, '2026-12-13', '17:41:00', '18:43:00', '2026-12-13', 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 2 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-13 18:43:23', '5bc6cf0d-56d1-440d-abac-b9873a53668b', '2026-12-13 18:43:00', 'Continúa la afectación eléctrica en el HUB'),
  (56, 'EV-F-0000020', 'FINALIZACION', 8, '2026-12-13', '16:26:00', '19:29:00', '2026-12-13', 3, 29, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 h 3 min', 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 19:29:37', 'c2eb1557-c409-44b5-90dc-20935eff64c6', '2026-12-13 19:29:00', 'Se restableció la energía eléctrica en el sectorial'),
  (57, 'EV-A-0000021', 'ACTUALIZACION', 8, '2026-12-13', '17:41:00', '20:03:00', '2026-12-13', 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 h 22 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-13 20:03:09', 'e01949c6-e507-4538-a6a8-ef4089502203', '2026-12-13 20:03:00', 'Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB'),
  (58, 'EV-A-0000021', 'ACTUALIZACION', 8, '2026-12-13', '17:41:00', '20:45:00', '2026-12-13', 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 h 4 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-13 20:45:56', '03c8a67b-5e9b-4912-9cb3-b6faf1c391a7', '2026-12-13 20:45:00', 'Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB'),
  (59, 'EV-A-0000021', 'ACTUALIZACION', 10, '2026-12-13', '17:41:00', '21:48:00', '2026-12-13', 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '4 h 7 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-13 21:48:15', '5b1cf4d6-198d-4f4e-99cc-c666f3620da7', '2026-12-13 21:48:00', 'Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB'),
  (60, 'EV-A-0000021', 'ACTUALIZACION', 10, '2026-12-13', '17:41:00', '22:42:00', '2026-12-13', 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '5 h 1 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-13 22:42:50', 'c4005624-7723-4e71-b92b-9e1c58ce3d74', '2026-12-13 22:42:00', 'Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB'),
  (61, 'EV-F-0000021', 'FINALIZACION', 10, '2026-12-13', '17:41:00', '23:00:00', '2026-12-13', 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '5 h 19 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-13 23:08:22', 'a0d277b7-fedf-41d2-b7fa-00e462b8a677', '2026-12-13 23:00:00', 'Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Se restableció la energía eléctrica en el HUB'),
  (62, 'EV-I-0000022', 'INICIO', 10, '2026-12-14', '00:02:00', NULL, NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-14 00:02:49', '80c02373-d9db-4566-97dc-810b7de698a2', NULL, NULL),
  (63, 'EV-F-0000022', 'FINALIZACION', 10, '2026-12-14', '00:02:00', '00:03:00', '2026-12-14', 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-14 00:03:39', 'ded557e7-03ce-476b-be2f-75d95d06e239', '2026-12-14 00:03:00', 'Se restableció la energía eléctrica en el HUB'),
  (64, 'EV-I-0000023', 'INICIO', NULL, '2026-12-14', '10:43:00', NULL, NULL, 1, 7, NULL, NULL, NULL, NULL, NULL, 320, NULL, NULL, 'Se presenta evento en el HUB La Isleta. OLT en estado OFFLINE.', NULL, '2026-12-14 10:45:21', '7d062292-d13d-4591-a727-c2724ef8b5fb', NULL, NULL),
  (65, 'EV-I-0000024', 'INICIO', 9, '2026-12-14', '11:02:00', NULL, NULL, 3, 28, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Afectación eléctrica en el sectorial', NULL, '2026-12-14 11:06:40', '3c8c17cd-4ef7-4313-8f39-6ab402f0dc7e', NULL, NULL),
  (66, 'EV-A-0000023', 'ACTUALIZACION', 4, '2026-12-14', '10:43:00', '11:43:00', '2026-12-14', 1, 7, NULL, NULL, NULL, NULL, NULL, 320, NULL, '1 h 0 min', 'Se presenta evento en el HUB La Isleta. OLT en estado OFFLINE.', NULL, '2026-12-14 11:43:39', '8c6f17aa-3c4e-41fe-a2b7-bf3747a12048', '2026-12-14 11:43:00', 'Persiste la afectación en la OLT');

-- Tabla cierres_jornada: 0 filas

-- Tabla correlativo_secuencia: 1 fila(s)
INSERT INTO correlativo_secuencia (id, last_corr) VALUES
  (1, 24);

-- Tabla push_subscriptions: 9 fila(s)
INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, user_agent, created_at, updated_at) VALUES
  (5, 'https://fcm.googleapis.com/fcm/send/c53QPYCPIks:APA91bGNJdwR5KkxuCv4BY9IuAcMCfYzfWPeL4INRAW550PDM1otht7Wf9mQJkgQIJQ1_emG2QwOgX66Py1a5ROF9eIF5HWggdxLArL8kPwVa_2Fmo2YCbKV4LLgbxAYCucuHxwHKLp3', 'BEl6uqg6miU42z1ltY9ccmFfKlfUVIuNhLAzFWZpIkLtsT5J8Mlndbvc5FUTfH6DNvmjdosLi235p-JUgIelVtg', '4VAlXIN61_nMqlgkJoHpFw', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36', '2026-12-12 10:28:00', '2026-12-14 10:41:04'),
  (31, 'https://fcm.googleapis.com/fcm/send/emAKNnVaYK8:APA91bGHDJLGLqbRPBpKHuq1lBBQ1yVgJ9m_ufNYTfD_izw0IfNFm2ULQCbLF_ao-WcQW6EYFYMXq_Dup2II4zIJpzfszpSAHApHnzgUKuPo5h20Vt0ArwJGPks0B6lsu_Nc9-UPFcuC', 'BN0gNz4aH2b70tXCizViGltbdJ7ccN8FkS1a-FNj_voYhJ9haABc95frXt0YoGrwiGtJbbt1RJQcFzM6bFK4D-g', 'Dek4p9zO7YjibB7ui6rbDg', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36', '2026-12-12 16:03:03', '2026-12-12 22:45:16'),
  (33, 'https://wns2-bl2p.notify.windows.com/w/?token=BQYAAAA4%2b8EvAEfsyYX9yICqfCelqZnUaZCbmZeHGMYe8ZVhciQGvJFaGMGr56NbGQqTkCSLbbdhsQHycLGbid52pjbEKLqYvDlsqxaEEdZlcuftWmFnAlaWQkAqgaShC6VOv2rQZqZnOjNIPZ5wLiaXFRTGQBo%2f61SR5p5bD44qT%2fwZBvb1ua43RI6bAtKKFF8uh8aE9L1sPORb%2fj6yEFYr5%2fbGJF70Lk7R0mZDV6%2fxL6gkRZi5SZsGFxQkNl06AmB42v5PYogd7YONvLNsbFL%2bGnHFpuLyF%2bAOJ1T%2f3QsdpoFzGxCQ7nST7Qu8NS9pICAQlQM9vnNPQaXrod3l0324CAcTH3HmLBXsLD1BZhwB70iFvA%3d%3d', 'BJfnS_u0XDOtQ_fBiAInjhwi7rUGt0kR1lA0RSee0ARglJprOLtppkSsDN1v6yTZCbEVA1A4OPYndl8S8L_-hWk', 'uwfQ2sZkqB1-x0R1NH88PA', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0', '2026-12-12 16:04:48', '2026-12-12 22:54:47'),
  (61, 'https://fcm.googleapis.com/fcm/send/fgsTnJyOjjo:APA91bEoGUlx_D-RzPmC6Q55RJDMecGlwDGOR62wOyaDcEkFehRLTmA8T11ZudwOgsamsA-E8u9Z1O8aTv7GS3njlNRFYPqDeGlkPwllyi7CR6Xwbe_8RgQhB8FD7rqSwp2K0dM5DC41', 'BCCtFHc5NnU12VLR4WsHXuT_Bl_sPItgDVswbC8gGQeErze7Nb4gJto8uaQEg543t257EnZW5rDzY-KMJIjI_Vg', 'z_kx51jlMa-xcP9tonfMgw', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36', '2026-12-13 09:00:09', '2026-12-14 11:05:36'),
  (62, 'https://fcm.googleapis.com/fcm/send/eLFvA7RReSM:APA91bEgRuW0PRf6eXlYwn8gwu3thj06dmGpp8XTwxPAD6tT8KTSTMVG422YJ-e1jDhS1obDeX2fPner3UZmgyS_Wzbe-Xi6YYN205qB4bUFeaxdj39NyCPhEKiapzLqOrbwdVfFXBMn', 'BPohcs-5Pvb4VkxjAp7aSVMgGubTnH-tKSZJtC2lIRbQRghYdJF5v0FnIZJu63wObLJDF2zZbaHiyc02Ma8FBWc', 'HowLXxSncrhgZypvJIuUQg', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36', '2026-12-13 09:07:34', '2026-12-14 09:02:31'),
  (76, 'https://fcm.googleapis.com/fcm/send/fjCpSnQBWxA:APA91bHf2RaeKqfVIRW0g-6S4bUXl8-k9czrvcYbLb8wVRgGVq9SS4hTn8AMdVWwJg4rLOWAYvghimMXzADNVZ0ebQlfWijiisS2NOpLu6boAQyeTUmVkC7QyOqLFkbbJk4B2NTsnaVj', 'BN60ZQ-Fa188yKRIJwT6o5yasukskor3FnqcuqjXxeMvvqr2C6yfg7IUF06FrImKYWXY3HAktHeG3aH284lmM7A', '3QZbGkOz5Qz69QFO1RfZHw', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36', '2026-12-13 12:00:17', '2026-12-14 11:46:50'),
  (97, 'https://wns2-bl2p.notify.windows.com/w/?token=BQYAAACn2910G6hg4Q4tf5bbiSfEJoFlZe%2fkLoKyZheDZdOErZ5AvCQFAU%2b0VGk5dUEwWF7hoKL3kMEPj0A%2fytjakLmSWbIQ7T8osshaHsi4U9uQp8B6d9NqMmd1g%2f0IfnrcMZMNFw0RGCVTEw2WlsEshg4Y3pNbiPjktfKURQBxCmAFxpCqyugJmGJir1OJvP%2b2Nnskn%2bIrifcsTE41BMKHDkSni6ZDunSQASu7OrwdGrnPSoTZYQkcUTqJqAQfCtPaaWkcO%2fL9VIIbc04wcnhtbulxKnTf7LWYDlf2FprHA8vj4EZi%2fvj6THhSssdz0WP%2bnbGLxUJ32XxipA1zLEeMLb8AiLyGcpk9VXZJJvqbWzzrfA%3d%3d', 'BC-CQjF49IR97wKSUCtM9sU2mYzk4sh0Zz_zM3Dq-Y1ZX-PsbTEsImb_H7LROIZa7T5Rb_zuUXNND7VA5qITYAo', 'YJIQyfB4nnaATfPUKmQbrg', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0', '2026-12-13 15:21:27', '2026-12-14 11:34:25'),
  (101, 'https://wns2-bl2p.notify.windows.com/w/?token=BQYAAAB9m%2f9T2AWU4Qc0ox%2f1JzAbjiDwKh%2bggf9BUULM0SH2GdPhlUUTd23Sz0WTggjnPm7%2fetC09JEbMCdd5uUm7A7vqKhgZIMyIx%2bQ5K7eSfk6TwUcY4qekEoqZw25ffbwiGwmRFTFaOpb5w6Ul7NwgfjUsV%2feiVRjlqn6aV%2fYAZWTaC5hXS5aJbmCaCtLhbatGLE%2f0yeqauHpQh1RkfYYofsTX6IrfisWPH1xl9cY7H%2fjwkrC9XkFTI7wgFgSd5J%2bhDMLmDfbcKS7HZYszNkewL9G0LGL4d0FcTmHGvUS4pk35Xh4RVQNf5MyVDPHpEGrRLOZaGXSGiyLLbTeiafpNfMhYDPSZ34LAnLYig3VCrErdw%3d%3d', 'BLoBbd5dxIyuXXgysKPx1Il1yz4CJI9bRXCq76Q9WN6aqKG3JeeZpcp0SQci1Z-d300232AC4vlsJf-b0eynN0k', 'cF9t6zLEV5NxbR8NJMh6vw', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0', '2026-12-13 15:56:22', '2026-12-13 22:12:44'),
  (120, 'https://fcm.googleapis.com/fcm/send/fQK6pt1n7PY:APA91bFK89yTmOvDQgUaIbiQhdvygvATCwcb0GOlLZkvUlPeg6U7ylyJurzW1Vp_AxKsczdmvndvnukPAIYWPo9Wq5cj3IQ0zgBIuj9VBHW6mm37hUYtMpwoQ3AGRDc1kcqIp_1EY2pE', 'BHZP1FpjMAEc3RaFsRrglVHZ81nFRemQ_3-yQMxXNV2-hYGNqr5bQ_YNjzKVXrmRNP8lIDuKmAUXbsq85An3IWw', 'BV8UFp-vlQsL0hhZ_kkSvg', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36', '2026-12-14 09:19:29', '2026-12-14 11:16:28');

-- Tabla push_noc_state: 1 fila(s)
INSERT INTO push_noc_state (id, seen_ids_json, updated_at) VALUES
  (1, '["WM200C142FC6A5434312","WM2000A301D089672944","WM1FFEFF3F4251180558","WM1FE775964587736395","WM1FE0C4275FE0875490","WM1FCFA41F6D68345078","WM1F17442E6A21343404","WM1F0609C5A7A6506965","WM1EEA947141F7809014","WM1EE7FBDA6CC1160578","WM1EDD90F0BAF3408391","WM1ED6D52F7248811690","WM1ECF2ED33532042852","WM1ECC8BB593D0525380","WM1E98C52E8F19526077","WM1E1C2D658D21627681","WM1DF02FAA6073321932","WM1E0591CE2230194544","WM1DDEDF481339413061","WM1DCE0037B198977100","WM1DD4D6873C74665104","WM1DD26352D3A5272888","WM1DC10F6ADD96933516","WM1DB7CB436AB7929852","WM1DB805E2F0E4355754","WM1DB17CCE6671401024","WM1DAE50902653272540","WM1D8D1465D636799064","WM1D75C8D22E83828582","WM1D6A5B5EEC02889753","WM1D695EDF77C2603863","WM1D63838FF645959356","WM1D1E1F63BF84107303","WM1D5CAB80C203832058","WM1D57A945F604097572","WM1D576DAC03A1853054"]', '2026-12-14 11:59:26');

-- Tabla push_adminolt_state: 1 fila(s)
INSERT INTO push_adminolt_state (id, states_json, updated_at) VALUES
  (1, '{"olt:4":{"kind":"olt","name":"OLT1-N5BDPZ-ZONA3","statusCode":"online","statusLabel":"Online"},"olt:14":{"kind":"olt","name":"OLT1-N9-R1-ZONA3-MGTA","statusCode":"offline","statusLabel":"Offline (sin respuesta)"},"olt:6":{"kind":"olt","name":"OLT1-R3-ZONA1","statusCode":"online","statusLabel":"Online"},"olt:5":{"kind":"olt","name":"OLT2-N5BDPZ-ZONA3","statusCode":"online","statusLabel":"Online"},"olt:13":{"kind":"olt","name":"OLT2-R2-ZONA1-MGTA","statusCode":"online","statusLabel":"Online"},"olt:9":{"kind":"olt","name":"OLT2-R3-ZONA1","statusCode":"online","statusLabel":"Online"},"olt:1":{"kind":"olt","name":"OLT3-N4BDR-ZONA3","statusCode":"online","statusLabel":"Online"},"olt:15":{"kind":"olt","name":"OLT4-N4BDR-ZONA3","statusCode":"online","statusLabel":"Online"},"olt:2":{"kind":"olt","name":"OLT4-Z2-VENETUR","statusCode":"online","statusLabel":"Online"},"olt:12":{"kind":"olt","name":"OLT5-N4BDR-ZONA3","statusCode":"online","statusLabel":"Online"},"olt:3":{"kind":"olt","name":"OLT6-ZONA1","statusCode":"online","statusLabel":"Online"},"onu:hub-isleta":{"kind":"onu","name":"HUB - Isleta","statusCode":"offline","statusLabel":"No se encontro"},"onu:hub-boca-de-rio":{"kind":"onu","name":"HUB - Boca de Rio","statusCode":"online","statusLabel":"Online"},"onu:hub-boca-de-pozo":{"kind":"onu","name":"HUB - Boca de Pozo","statusCode":"online","statusLabel":"Online"},"onu:hub-boca-de-pozo-corpoelec":{"kind":"onu","name":"HUB - Boca de Pozo - Corpoelec","statusCode":"online","statusLabel":"Online"}}', '2026-12-14 11:59:39');

-- Tabla push_smartolt_state: 1 fila(s)
INSERT INTO push_smartolt_state (id, states_json, updated_at) VALUES
  (1, '{"olt:202":{"kind":"olt","name":"OLT-HUAWEI-CARUPANO(Wavered)","statusCode":"online","statusLabel":"Online"},"olt:207":{"kind":"olt","name":"OLT-HUAWEI-MARIÑO-BLUESKY(Wave)","statusCode":"online","statusLabel":"Online"},"olt:208":{"kind":"olt","name":"OLT-HUAWEI-ANTOLIN-VISTA-HERMOSA(Wave)","statusCode":"online","statusLabel":"Online"},"olt:233":{"kind":"olt","name":"OLT-HUAWEI-MGTA-ARISMENDI(Wave)","statusCode":"online","statusLabel":"Online"},"olt:257":{"kind":"olt","name":"OLT-HUAWEI-GARCIA-VILLAROSA(Wave)","statusCode":"online","statusLabel":"Online"},"olt:267":{"kind":"olt","name":"OLT-HUAWEI-MARIÑO-BLUESKY-II(Wave)","statusCode":"online","statusLabel":"Online"},"olt:270":{"kind":"olt","name":"OLT-HUAWEI-MARGARITA-TUBORES(Wave)","statusCode":"online","statusLabel":"Online"},"olt:271":{"kind":"olt","name":"OLT-HUAWEI-CARUPANO-II Wave","statusCode":"online","statusLabel":"Online"},"olt:282":{"kind":"olt","name":"OLT2-VSOL-R2-ZONA1","statusCode":"online","statusLabel":"Online"},"hub:hub-punta-de-piedras-corpoelec":{"kind":"hub","name":"HUB-PUNTA-DE-PIEDRAS-CORPOELEC","statusCode":"online","statusLabel":"Online"},"hub:hub-vista-hermosa-corpoelec":{"kind":"hub","name":"HUB-VISTA-HERMOSA-CORPOELEC","statusCode":"online","statusLabel":"Online"},"hub:hub-punta-de-piedras":{"kind":"hub","name":"HUB-PUNTA-DE-PIEDRAS","statusCode":"online","statusLabel":"Online"},"hub:hub-vista-hermosa":{"kind":"hub","name":"HUB-VISTA-HERMOSA","statusCode":"online","statusLabel":"Online"},"hub:hub-carupano":{"kind":"hub","name":"HUB-CARUPANO","statusCode":"online","statusLabel":"Online"},"hub:hub-villa-rosa-corpoelec":{"kind":"hub","name":"HUB-VILLA-ROSA-CORPOELEC","statusCode":"online","statusLabel":"Online"},"hub:hub-carupano-corpoelec":{"kind":"hub","name":"HUB-CARUPANO-CORPOELEC","statusCode":"online","statusLabel":"Online"},"hub:hub-villa-rosa":{"kind":"hub","name":"HUB-VILLA-ROSA","statusCode":"online","statusLabel":"Online"},"hub:hub-atamo-corpoelec":{"kind":"hub","name":"HUB-ATAMO-CORPOELEC","statusCode":"online","statusLabel":"Online"},"hub:hub-atamo-arismendi":{"kind":"hub","name":"HUB-ATAMO-ARISMENDI","statusCode":"online","statusLabel":"Online"},"hub:hub-bluesky":{"kind":"hub","name":"HUB-BLUESKY","statusCode":"online","statusLabel":"Online"},"sectorial:nodo-casa-alta":{"kind":"sectorial","name":"NODO-CASA-ALTA","statusCode":"online","statusLabel":"Online"},"sectorial:nodo-espartacus":{"kind":"sectorial","name":"NODO ESPARTACUS","statusCode":"online","statusLabel":"Online"},"sectorial:nodo-spartasuites":{"kind":"sectorial","name":"NODO SPARTASUITES","statusCode":"online","statusLabel":"Online"},"sectorial:nodo-riomar":{"kind":"sectorial","name":"NODO RIOMAR","statusCode":"online","statusLabel":"Online"},"los:208:2:3":{"kind":"los","name":"OLT-HUAWEI-ANTOLIN-VISTA-HERMOSA(Wave) · PON 2/3 · 1","statusCode":"active","statusLabel":"LOS Total"},"power:233:4:9":{"kind":"power","name":"OLT-HUAWEI-MGTA-ARISMENDI(Wave) · PON 4/9 · 1","statusCode":"active","statusLabel":"Fallo de energía"},"power:257:1:0":{"kind":"power","name":"OLT-HUAWEI-GARCIA-VILLAROSA(Wave) · PON 1/0 · 1","statusCode":"active","statusLabel":"Fallo de energía"},"power:257:1:1":{"kind":"power","name":"OLT-HUAWEI-GARCIA-VILLAROSA(Wave) · PON 1/1 · 1","statusCode":"active","statusLabel":"Fallo de energía"},"power:257:1:2":{"kind":"power","name":"OLT-HUAWEI-GARCIA-VILLAROSA(Wave) · PON 1/2 · 1","statusCode":"active","statusLabel":"Fallo de energía"},"power:257:1:4":{"kind":"power","name":"OLT-HUAWEI-GARCIA-VILLAROSA(Wave) · PON 1/4 · 1","statusCode":"active","statusLabel":"Fallo de energía"},"power:257:1:6":{"kind":"power","name":"OLT-HUAWEI-GARCIA-VILLAROSA(Wave) · PON 1/6 · 1","statusCode":"active","statusLabel":"Fallo de energía"},"power:257:1:7":{"kind":"power","name":"OLT-HUAWEI-GARCIA-VILLAROSA(Wave) · PON 1/7 · 1","statusCode":"active","statusLabel":"Fallo de energía"},"power:257:1:8":{"kind":"power","name":"OLT-HUAWEI-GARCIA-VILLAROSA(Wave) · PON 1/8 · 1","statusCode":"active","statusLabel":"Fallo de energía"},"offline:282:0:7":{"kind":"offline","name":"OLT2-VSOL-R2-ZONA1 · PON 0/7 · Zone 1","statusCode":"active","statusLabel":"Offline"},"offline:282:0:9":{"kind":"offline","name":"OLT2-VSOL-R2-ZONA1 · PON 0/9 · Zone 1","statusCode":"active","statusLabel":"Offline"},"offline:282:0:10":{"kind":"offline","name":"OLT2-VSOL-R2-ZONA1 · PON 0/10 · Zone 1","statusCode":"active","statusLabel":"Offline"},"offline:282:0:16":{"kind":"offline","name":"OLT2-VSOL-R2-ZONA1 · PON 0/16 · Zone 1","statusCode":"active","statusLabel":"Offline"},"offline:202:2:8":{"kind":"offline","name":"OLT-HUAWEI-CARUPANO(Wavered) · PON 2/8 · 1","statusCode":"active","statusLabel":"Offline"},"degradation:sig:0":{"kind":"degradation","name":"OLT2-VSOL-R2-ZONA1","statusCode":"active","statusLabel":"Degradación de señal"},"degradation:sig:1":{"kind":"degradation","name":"sig:1","statusCode":"active","statusLabel":"Degradación de señal"}}', '2026-12-14 12:00:21');

-- Tabla adminolt_snapshot: 1 fila(s)
INSERT INTO adminolt_snapshot (id, snapshot_json, fetched_at, excluded_count, updated_at) VALUES
  (1, '{"olts":[{"id":4,"key":"olt:4","name":"OLT1-N5BDPZ-ZONA3","statusCode":"online","statusLabel":"Online","totalOnus":723,"uptime":"317 days, 8:33:53","uptimeShort":"317d 8h","updatedAt":"2026-12-14T15:59:26.812958+00:00"},{"id":14,"key":"olt:14","name":"OLT1-N9-R1-ZONA3-MGTA","statusCode":"offline","statusLabel":"Offline (sin respuesta)","totalOnus":320,"uptime":"—","uptimeShort":"—","updatedAt":""},{"id":6,"key":"olt:6","name":"OLT1-R3-ZONA1","statusCode":"online","statusLabel":"Online","totalOnus":515,"uptime":"5 days, 20:10:49","uptimeShort":"5d 20h","updatedAt":"2026-12-14T15:59:26.810137+00:00"},{"id":5,"key":"olt:5","name":"OLT2-N5BDPZ-ZONA3","statusCode":"online","statusLabel":"Online","totalOnus":525,"uptime":"6:26:28","uptimeShort":"6h 26m","updatedAt":"2026-12-14T15:59:26.804630+00:00"},{"id":13,"key":"olt:13","name":"OLT2-R2-ZONA1-MGTA","statusCode":"online","statusLabel":"Online","totalOnus":101,"uptime":"10 days, 20:44:00","uptimeShort":"10d 20h","updatedAt":"2026-12-14T15:59:26.818483+00:00"},{"id":9,"key":"olt:9","name":"OLT2-R3-ZONA1","statusCode":"online","statusLabel":"Online","totalOnus":317,"uptime":"43 days, 2:36:06","uptimeShort":"43d 2h","updatedAt":"2026-12-14T15:59:26.820577+00:00"},{"id":1,"key":"olt:1","name":"OLT3-N4BDR-ZONA3","statusCode":"online","statusLabel":"Online","totalOnus":467,"uptime":"145 days, 7:07:50","uptimeShort":"145d 7h","updatedAt":"2026-12-14T15:59:26.828789+00:00"},{"id":15,"key":"olt:15","name":"OLT4-N4BDR-ZONA3","statusCode":"online","statusLabel":"Online","totalOnus":612,"uptime":"8:33:42","uptimeShort":"8h 33m","updatedAt":"2026-12-14T15:59:26.845560+00:00"},{"id":2,"key":"olt:2","name":"OLT4-Z2-VENETUR","statusCode":"online","statusLabel":"Online","totalOnus":262,"uptime":"7 days, 2:08:49","uptimeShort":"7d 2h","updatedAt":"2026-12-14T15:59:26.831974+00:00"},{"id":12,"key":"olt:12","name":"OLT5-N4BDR-ZONA3","statusCode":"online","statusLabel":"Online","totalOnus":137,"uptime":"8:33:41","uptimeShort":"8h 33m","updatedAt":"2026-12-14T15:59:26.821505+00:00"},{"id":3,"key":"olt:3","name":"OLT6-ZONA1","statusCode":"online","statusLabel":"Online","totalOnus":848,"uptime":"43 days, 2:36:04","uptimeShort":"43d 2h","updatedAt":"2026-12-14T15:59:26.843770+00:00"}],"hubOnus":[{"key":"hub-isleta","stateKey":"onu:hub-isleta","sourceName":"4861-Kelvin-Rodriguez-HUB-Tortu","displayName":"HUB - Isleta","onuId":7640,"oltName":"OLT1-N9-R1-ZONA3-MGTA","statusCode":"offline","statusLabel":"No se encontro","statusRaw":"No se encontro"},{"key":"hub-boca-de-rio","stateKey":"onu:hub-boca-de-rio","sourceName":"17938-WAVE-HUB-BDR","displayName":"HUB - Boca de Rio","onuId":8448,"oltName":"OLT4-N4BDR-ZONA3","statusCode":"online","statusLabel":"Online","statusRaw":"Online"},{"key":"hub-boca-de-pozo","stateKey":"onu:hub-boca-de-pozo","sourceName":"17992-HUB-BDPZ","displayName":"HUB - Boca de Pozo","onuId":8648,"oltName":"OLT2-N5BDPZ-ZONA3","statusCode":"online","statusLabel":"Online","statusRaw":"Online"},{"key":"hub-boca-de-pozo-corpoelec","stateKey":"onu:hub-boca-de-pozo-corpoelec","sourceName":"17993-BDPZ-CORPOELEC","displayName":"HUB - Boca de Pozo - Corpoelec","onuId":8647,"oltName":"OLT2-N5BDPZ-ZONA3","statusCode":"online","statusLabel":"Online","statusRaw":"Online"}]}', '2026-12-14T15:59:38.923Z', 4, '2026-12-14 11:59:38');

-- Tabla smartolt_snapshot: 1 fila(s)
INSERT INTO smartolt_snapshot (id, snapshot_json, agent_health_json, collected_at, received_at, updated_at) VALUES
  (1, '{"collectedAt":"2026-12-14T16:00:20.296Z","kpis":{"totalOlts":9,"oltsOnline":9,"oltsOffline":0,"hubsOnline":11,"hubsOffline":0,"sectorialesOnline":4,"sectorialesOffline":0,"totalAlerts":16},"olts":[{"id":202,"key":"olt:202","name":"OLT-HUAWEI-CARUPANO(Wavered)","statusCode":"online","statusLabel":"Online","totalOnus":3534,"uptime":"En línea (contactado a las 14-Dic-2026 11:59). Ping: 3 de 3 respuestas, promedio de 44.1 ms."},{"id":207,"key":"olt:207","name":"OLT-HUAWEI-MARIÑO-BLUESKY(Wave)","statusCode":"online","statusLabel":"Online","totalOnus":3001,"uptime":"En línea (contactado a las 14-Dic-2026 12:00). Ping: 3 de 3 respuestas, promedio de 48.7 ms."},{"id":208,"key":"olt:208","name":"OLT-HUAWEI-ANTOLIN-VISTA-HERMOSA(Wave)","statusCode":"online","statusLabel":"Online","totalOnus":1018,"uptime":"En línea (contactado a las 14-Dic-2026 12:00). Ping: 3 de 3 respuestas, promedio de 48.7 ms."},{"id":233,"key":"olt:233","name":"OLT-HUAWEI-MGTA-ARISMENDI(Wave)","statusCode":"online","statusLabel":"Online","totalOnus":467,"uptime":"En línea (contactado a las 14-Dic-2026 11:59). Ping: 3 de 3 respuestas, promedio de 48.7 ms."},{"id":257,"key":"olt:257","name":"OLT-HUAWEI-GARCIA-VILLAROSA(Wave)","statusCode":"online","statusLabel":"Online","totalOnus":223,"uptime":"En línea (contactado a las 14-Dic-2026 12:00). Ping: 3 de 3 respuestas, promedio de 48.7 ms."},{"id":267,"key":"olt:267","name":"OLT-HUAWEI-MARIÑO-BLUESKY-II(Wave)","statusCode":"online","statusLabel":"Online","totalOnus":1102,"uptime":"En línea (contactado a las 14-Dic-2026 12:00). Ping: 3 de 3 respuestas, promedio de 48.7 ms."},{"id":270,"key":"olt:270","name":"OLT-HUAWEI-MARGARITA-TUBORES(Wave)","statusCode":"online","statusLabel":"Online","totalOnus":672,"uptime":"En línea (contactado a las 14-Dic-2026 11:59). Ping: 3 de 3 respuestas, promedio de 48.7 ms."},{"id":271,"key":"olt:271","name":"OLT-HUAWEI-CARUPANO-II Wave","statusCode":"online","statusLabel":"Online","totalOnus":394,"uptime":"En línea (contactado a las 14-Dic-2026 11:59). Ping: 3 de 3 respuestas, promedio de 44.1 ms."},{"id":282,"key":"olt:282","name":"OLT2-VSOL-R2-ZONA1","statusCode":"online","statusLabel":"Online","totalOnus":110,"uptime":"En línea (contactado a las 14-Dic-2026 11:59). Ping: 3 de 3 respuestas, promedio de 51.6 ms."}],"hubs":[{"key":"hub-punta-de-piedras-corpoelec","kind":"hub","displayName":"HUB-PUNTA-DE-PIEDRAS-CORPOELEC","sourceName":"HUB-PUNTA-DE-PIEDRAS-CORPOELEC","onuId":948045,"statusCode":"online","statusLabel":"Online","oltName":"OLT-HUAWEI-MARGARITA-TUBORES(Wave)","ponPort":"gpon-onu_0/9/15:0","signalRx1490":"-13.91 dBm","signalRx1310":"-17.26 dBm","lastStatusChange":"2026-12-13 08:18:52.512030","lastStatusChangeAgo":"1 día hace","isVip":true},{"key":"hub-vista-hermosa-corpoelec","kind":"hub","displayName":"HUB-VISTA-HERMOSA-CORPOELEC","sourceName":"WM004565 - 500765967 - HUB VISTA HERMOSA - CORPOELEC","onuId":939313,"statusCode":"online","statusLabel":"Online","oltName":"OLT-HUAWEI-ANTOLIN-VISTA-HERMOSA(Wave)","ponPort":"gpon-onu_0/1/9:4","signalRx1490":"-18.6 dBm","signalRx1310":"-23.88 dBm","lastStatusChange":"2026-12-12 16:53:53.507839","lastStatusChangeAgo":"1 día hace","isVip":true},{"key":"hub-punta-de-piedras","kind":"hub","displayName":"HUB-PUNTA-DE-PIEDRAS","sourceName":"HUB-PUNTA-DE-PIEDRAS","onuId":886679,"statusCode":"online","statusLabel":"Online","oltName":"OLT-HUAWEI-MARGARITA-TUBORES(Wave)","ponPort":"gpon-onu_0/9/15:1","signalRx1490":"-13.23 dBm","signalRx1310":"-17.22 dBm","lastStatusChange":"2026-11-25 10:25:24.470732","lastStatusChangeAgo":"2 semanas hace","isVip":true},{"key":"hub-vista-hermosa","kind":"hub","displayName":"HUB-VISTA-HERMOSA","sourceName":"HUB - VISTA - HERMOSA","onuId":865026,"statusCode":"online","statusLabel":"Online","oltName":"OLT-HUAWEI-ANTOLIN-VISTA-HERMOSA(Wave)","ponPort":"gpon-onu_0/1/9:16","signalRx1490":"-19.2 dBm","signalRx1310":"-24.09 dBm","lastStatusChange":"2026-12-08 11:43:47.073561","lastStatusChangeAgo":"6 días hace","isVip":true},{"key":"hub-carupano","kind":"hub","displayName":"HUB-CARUPANO","sourceName":"HUB-CARUPANO","onuId":847576,"statusCode":"online","statusLabel":"Online","oltName":"OLT-HUAWEI-CARUPANO(Wavered)","ponPort":"gpon-onu_0/5/0:1","signalRx1490":"-16.55 dBm","signalRx1310":"-14.61 dBm","lastStatusChange":"2026-09-23 17:16:41.060994","lastStatusChangeAgo":"2 meses hace","isVip":true},{"key":"hub-villa-rosa-corpoelec","kind":"hub","displayName":"HUB-VILLA-ROSA-CORPOELEC","sourceName":"HUB-VILLA-ROSA-CORPOELEC","onuId":829782,"statusCode":"online","statusLabel":"Online","oltName":"OLT-HUAWEI-GARCIA-VILLAROSA(Wave)","ponPort":"gpon-onu_0/14/15:0","signalRx1490":"-7.49 dBm","signalRx1310":"-8.65 dBm","lastStatusChange":"2026-12-14 05:53:34.484950","lastStatusChangeAgo":"6 horas hace","isVip":true},{"key":"hub-carupano-corpoelec","kind":"hub","displayName":"HUB-CARUPANO-CORPOELEC","sourceName":"HUB-CARUPANO-CORPOELEC","onuId":829780,"statusCode":"online","statusLabel":"Online","oltName":"OLT-HUAWEI-CARUPANO(Wavered)","ponPort":"gpon-onu_0/5/0:0","signalRx1490":"-27.69 dBm","signalRx1310":"-19.83 dBm","lastStatusChange":"2026-12-13 23:00:05.176297","lastStatusChangeAgo":"13 horas hace","isVip":true},{"key":"hub-villa-rosa","kind":"hub","displayName":"HUB-VILLA-ROSA","sourceName":"HUB-VILLA-ROSA","onuId":775520,"statusCode":"online","statusLabel":"Online","oltName":"OLT-HUAWEI-GARCIA-VILLAROSA(Wave)","ponPort":"gpon-onu_0/14/14:0","signalRx1490":"-17.59 dBm","signalRx1310":"-9.95 dBm","lastStatusChange":"2026-11-11 13:21:44.791267","lastStatusChangeAgo":"1 mes hace","isVip":true},{"key":"hub-atamo-corpoelec","kind":"hub","displayName":"HUB-ATAMO-CORPOELEC","sourceName":"HUB-ATAMO-CORPOELEC","onuId":737420,"statusCode":"online","statusLabel":"Online","oltName":"OLT-HUAWEI-MGTA-ARISMENDI(Wave)","ponPort":"gpon-onu_0/1/15:1","signalRx1490":"-25.68 dBm","signalRx1310":"-23.47 dBm","lastStatusChange":"2026-12-12 13:58:53.968164","lastStatusChangeAgo":"1 día hace","isVip":true},{"key":"hub-atamo-arismendi","kind":"hub","displayName":"HUB-ATAMO-ARISMENDI","sourceName":"HUB-ATAMO-ARISMENDI","onuId":732346,"statusCode":"online","statusLabel":"Online","oltName":"OLT-HUAWEI-MGTA-ARISMENDI(Wave)","ponPort":"gpon-onu_0/1/15:0","signalRx1490":"-21.36 dBm","signalRx1310":"-18.42 dBm","lastStatusChange":"2026-11-03 13:55:52.182955","lastStatusChangeAgo":"1 mes hace","isVip":true},{"key":"hub-bluesky","kind":"hub","displayName":"HUB-BLUESKY","sourceName":"HUB-BLUESKY","onuId":559101,"statusCode":"online","statusLabel":"Online","oltName":"OLT-HUAWEI-MARIÑO-BLUESKY(Wave)","ponPort":"gpon-onu_0/16/15:1","signalRx1490":"-6.39 dBm","signalRx1310":"-11.49 dBm","lastStatusChange":"2026-11-10 16:07:23.001488","lastStatusChangeAgo":"1 mes hace","isVip":true}],"sectoriales":[{"key":"nodo-casa-alta","kind":"sectorial","displayName":"NODO-CASA-ALTA","sourceName":"NODO-CASA-ALTA","onuId":976956,"statusCode":"online","statusLabel":"Online","oltName":"OLT-HUAWEI-MGTA-ARISMENDI(Wave)","ponPort":"gpon-onu_0/2/3:9","signalRx1490":"-10.18 dBm","signalRx1310":"-25.09 dBm","lastStatusChange":"2026-12-13 15:53:25.764661","lastStatusChangeAgo":"20 horas hace","isVip":true},{"key":"nodo-espartacus","kind":"sectorial","displayName":"NODO ESPARTACUS","sourceName":"WM014499 - 500765967 - CORPORACION WAVERED DE VENEZUELA NODO ESPARTACUS","onuId":946795,"statusCode":"online","statusLabel":"Online","oltName":"OLT-HUAWEI-MARIÑO-BLUESKY-II(Wave)","ponPort":"gpon-onu_0/2/12:6","signalRx1490":"-9.6 dBm","signalRx1310":"-24.82 dBm","lastStatusChange":"2026-12-13 08:32:53.864022","lastStatusChangeAgo":"1 día hace","isVip":true},{"key":"nodo-spartasuites","kind":"sectorial","displayName":"NODO SPARTASUITES","sourceName":"WM014404 - 500765967 - CORPORACION WAVERED DE VENEZUELA NODO SPARTASUITES","onuId":943288,"statusCode":"online","statusLabel":"Online","oltName":"OLT-HUAWEI-MARIÑO-BLUESKY(Wave)","ponPort":"gpon-onu_0/13/9:21","signalRx1490":"-9.54 dBm","signalRx1310":"-26.39 dBm","lastStatusChange":"2026-12-13 08:21:57.174592","lastStatusChangeAgo":"1 día hace","isVip":true},{"key":"nodo-riomar","kind":"sectorial","displayName":"NODO RIOMAR","sourceName":"WM014406 - 500765967 - CORPORACION WAVERED DE VENEZUELA NODO RIOMAR","onuId":931255,"statusCode":"online","statusLabel":"Online","oltName":"OLT-HUAWEI-MARIÑO-BLUESKY-II(Wave)","ponPort":"gpon-onu_0/2/13:22","signalRx1490":"-28.24 dBm","signalRx1310":"","lastStatusChange":"2026-12-14 07:25:01.306241","lastStatusChangeAgo":"4 horas hace","isVip":true}],"sections":{"vipAffected":[],"hiddenVipCount":0,"signalVariations":[{"key":"sig:0","onuId":null,"name":"","oltId":282,"oltName":"OLT2-VSOL-R2-ZONA1","board":"","port":"","detail":"0 / 4","sinceLabel":""},{"key":"sig:1","onuId":null,"name":"","oltId":0,"oltName":"","board":"","port":"","detail":"","sinceLabel":""}],"partialLos":[],"fullLos":[{"key":"208:2:3","section":"los","oltId":208,"oltName":"OLT-HUAWEI-ANTOLIN-VISTA-HERMOSA(Wave)","board":"2","port":"3","zoneName":"1","totalOnus":33,"affectedOnus":null,"affectedPercent":null,"sinceEpoch":1797263830,"sinceLabel":"3 minutos hace","sinceTitle":"14-Dic-2026 11:57:10","vips":[]}],"powerFail":[{"key":"233:4:9","section":"power","oltId":233,"oltName":"OLT-HUAWEI-MGTA-ARISMENDI(Wave)","board":"4","port":"9","zoneName":"1","totalOnus":1,"affectedOnus":null,"affectedPercent":null,"sinceEpoch":1797207988,"sinceLabel":"15 horas hace","sinceTitle":"13-Dic-2026 20:26:28","vips":[]},{"key":"257:1:0","section":"power","oltId":257,"oltName":"OLT-HUAWEI-GARCIA-VILLAROSA(Wave)","board":"1","port":"0","zoneName":"1","totalOnus":4,"affectedOnus":null,"affectedPercent":null,"sinceEpoch":1797261773,"sinceLabel":"37 minutos hace","sinceTitle":"14-Dic-2026 11:22:53","vips":[]},{"key":"257:1:1","section":"power","oltId":257,"oltName":"OLT-HUAWEI-GARCIA-VILLAROSA(Wave)","board":"1","port":"1","zoneName":"1","totalOnus":8,"affectedOnus":null,"affectedPercent":null,"sinceEpoch":1797261773,"sinceLabel":"37 minutos hace","sinceTitle":"14-Dic-2026 11:22:53","vips":[]},{"key":"257:1:2","section":"power","oltId":257,"oltName":"OLT-HUAWEI-GARCIA-VILLAROSA(Wave)","board":"1","port":"2","zoneName":"1","totalOnus":12,"affectedOnus":null,"affectedPercent":null,"sinceEpoch":1797261773,"sinceLabel":"37 minutos hace","sinceTitle":"14-Dic-2026 11:22:53","vips":[]},{"key":"257:1:4","section":"power","oltId":257,"oltName":"OLT-HUAWEI-GARCIA-VILLAROSA(Wave)","board":"1","port":"4","zoneName":"1","totalOnus":5,"affectedOnus":null,"affectedPercent":null,"sinceEpoch":1797261773,"sinceLabel":"37 minutos hace","sinceTitle":"14-Dic-2026 11:22:53","vips":[]},{"key":"257:1:6","section":"power","oltId":257,"oltName":"OLT-HUAWEI-GARCIA-VILLAROSA(Wave)","board":"1","port":"6","zoneName":"1","totalOnus":4,"affectedOnus":null,"affectedPercent":null,"sinceEpoch":1797261773,"sinceLabel":"37 minutos hace","sinceTitle":"14-Dic-2026 11:22:53","vips":[]},{"key":"257:1:7","section":"power","oltId":257,"oltName":"OLT-HUAWEI-GARCIA-VILLAROSA(Wave)","board":"1","port":"7","zoneName":"1","totalOnus":9,"affectedOnus":null,"affectedPercent":null,"sinceEpoch":1797261773,"sinceLabel":"37 minutos hace","sinceTitle":"14-Dic-2026 11:22:53","vips":[]},{"key":"257:1:8","section":"power","oltId":257,"oltName":"OLT-HUAWEI-GARCIA-VILLAROSA(Wave)","board":"1","port":"8","zoneName":"1","totalOnus":6,"affectedOnus":null,"affectedPercent":null,"sinceEpoch":1797261773,"sinceLabel":"37 minutos hace","sinceTitle":"14-Dic-2026 11:22:53","vips":[]}],"offline":[{"key":"282:0:7","section":"offline","oltId":282,"oltName":"OLT2-VSOL-R2-ZONA1","board":"0","port":"7","zoneName":"Zone 1","totalOnus":2,"affectedOnus":null,"affectedPercent":null,"sinceEpoch":1796326652,"sinceLabel":"1 semana hace","sinceTitle":"03-Dic-2026 15:37:32","vips":[]},{"key":"282:0:9","section":"offline","oltId":282,"oltName":"OLT2-VSOL-R2-ZONA1","board":"0","port":"9","zoneName":"Zone 1","totalOnus":1,"affectedOnus":null,"affectedPercent":null,"sinceEpoch":1796326652,"sinceLabel":"1 semana hace","sinceTitle":"03-Dic-2026 15:37:32","vips":[]},{"key":"282:0:10","section":"offline","oltId":282,"oltName":"OLT2-VSOL-R2-ZONA1","board":"0","port":"10","zoneName":"Zone 1","totalOnus":1,"affectedOnus":null,"affectedPercent":null,"sinceEpoch":1796326662,"sinceLabel":"1 semana hace","sinceTitle":"03-Dic-2026 15:37:42","vips":[]},{"key":"282:0:16","section":"offline","oltId":282,"oltName":"OLT2-VSOL-R2-ZONA1","board":"0","port":"16","zoneName":"Zone 1","totalOnus":4,"affectedOnus":null,"affectedPercent":null,"sinceEpoch":1796326740,"sinceLabel":"1 semana hace","sinceTitle":"03-Dic-2026 15:39:00","vips":[]},{"key":"202:2:8","section":"offline","oltId":202,"oltName":"OLT-HUAWEI-CARUPANO(Wavered)","board":"2","port":"8","zoneName":"1","totalOnus":1,"affectedOnus":null,"affectedPercent":null,"sinceEpoch":1786806696,"sinceLabel":"3 meses hace","sinceTitle":"15-Ago-2026 11:11:36","vips":[]}]},"onuStats":{"online":7467,"offline":163,"powerFail":291,"los":71,"totalOffline":525,"totalAuth":10521,"disabled":2530,"disabledDown":2528,"waitingAuth":166,"gponWaitingAuth":166,"eponWaitingAuth":0,"signalCritical":419,"signalWarning":1344,"totalSignalLow":1763,"updatedDate":"Información válida a las 11:58"}}', '{"status":"ok","reason":null,"cooldownUntil":null}', '2026-12-14T16:00:20.296Z', '2026-12-14T16:00:21.559Z', '2026-12-14 12:00:21');

-- 5. Registro de migraciones D1

-- Tabla d1_migrations: 7 fila(s)
INSERT OR IGNORE INTO d1_migrations (id, name, applied_at) VALUES
  (1, '0001_initial_schema.sql', '2026-12-11 15:56:22'),
  (2, '0002_seed_catalogs.sql', '2026-12-11 15:56:23'),
  (3, '0003_push_subscriptions.sql', '2026-12-12 13:56:39'),
  (4, '0004_push_adminolt_state.sql', '2026-12-12 19:30:48'),
  (5, '0005_cierres_jornada.sql', '2026-12-13 12:54:37'),
  (6, '0006_smartolt_monitor.sql', '2026-12-13 15:50:22'),
  (7, '0007_adminolt_snapshot.sql', '2026-12-14 15:09:56');

