-- ============================================================================
-- Registro-NOC: Base de datos combinada para Cloudflare D1 (SQLite)
-- ============================================================================
-- Fuentes combinadas (solo lectura sobre Cloudflare D1, sin cambios remotos):
--   1) Volcado MySQL adjunto (registros_noc, 14-12-2026 16:24:02): 406 registros (id 1..406)
--   2) Cloudflare D1 (registro-noc-db): 65 registros (id 407..471)
-- Total combinado: 471 registros
-- Rango de correlativos EV: EV-*-0000001 .. EV-*-0000164 (164 eventos únicos)
-- Eventos unificados (continuaciones en Cloudflare D1 unidas a su evento histórico):
--   * D1 EV-*-0000003 (2026-12-04 08:52, equipo 4) -> MySQL 0000249 -> EV-*-0000112
--   * D1 EV-*-0000005 (2026-12-03 10:27, equipo 4) -> MySQL 0000240 -> EV-*-0000103
-- Catálogo equipo_hub_olt: 53 equipos (1..52 de D1 + id 53 "OLT2- R1-ZONA3" del adjunto id 34)
-- NOTA D1: Sin transacciones explícitas para compatibilidad con Cloudflare D1.
-- ============================================================================

-- Esquema inicial de Registro-NOC para Cloudflare D1 (SQLite)

CREATE TABLE IF NOT EXISTS analistas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  nivel TEXT DEFAULT NULL
);

CREATE TABLE IF NOT EXISTS equipo_hub_olt (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  descripcion TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS tipos_de_fallas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  descripcion TEXT NOT NULL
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

CREATE UNIQUE INDEX IF NOT EXISTS uq_registros_client_uid
  ON registros(client_uid) WHERE client_uid IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_registros_id_evento ON registros(id_evento);
CREATE INDEX IF NOT EXISTS idx_registros_fecha_estado ON registros(fecha_inicio, estado);
CREATE INDEX IF NOT EXISTS idx_registros_analista ON registros(analista_id);
CREATE INDEX IF NOT EXISTS idx_registros_tipo_falla ON registros(tipo_falla_id);
CREATE INDEX IF NOT EXISTS idx_registros_equipo ON registros(equipo_id);

CREATE TABLE IF NOT EXISTS correlativo_secuencia (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_corr INTEGER NOT NULL DEFAULT 0
);

-- Catálogo analistas (14 filas)
INSERT OR IGNORE INTO analistas (id, nombre, nivel) VALUES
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

-- Catálogo tipos_de_fallas (8 filas)
INSERT OR IGNORE INTO tipos_de_fallas (id, descripcion) VALUES
  (1, 'Afectación OLT'),
  (2, 'Avería de Red'),
  (3, 'Falla de energía en sectorial (RF)'),
  (4, 'Falla eléctrica en el HUB'),
  (5, 'LOS Parcial-OLT'),
  (6, 'LOS Total-OLT'),
  (7, 'Mtto. de Red óptica'),
  (8, 'Problemas en NAP');

-- Catálogo equipo_hub_olt (53 filas)
INSERT OR IGNORE INTO equipo_hub_olt (id, descripcion) VALUES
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
  (50, 'Nodo Alaqua'),
  (51, 'OLT2-R1-ZONA3'),
  (52, 'OLT3-N4BDR-ZONA3 / OLT4-N4BDR-ZONA3 / OLT5-N4BDR-ZONA3'),
  (53, 'OLT2- R1-ZONA3');

-- Limpieza segura de registros y secuencia antes de reinsertar el histórico unificado
DELETE FROM registros;
DELETE FROM correlativo_secuencia;

INSERT INTO registros (id, id_evento, estado, analista_id, fecha_inicio, hora_inicio, hora_accion, fecha_accion, tipo_falla_id, equipo_id, origen, tarjeta, pon, caja_nap, coordenadas, usuarios, ticket, tiempo_afectacion, observacion, acciones, created_at, client_uid, fecha_actualizacion, observacion_actualizacion) VALUES
  (1, 'EV-I-0000003', 'INICIO', 12, '2026-11-18', '09:19:00', NULL, NULL, 4, 14, NULL, '', 'prueba 0', 'prueba 0', 'prueba 0', 22, 'prueba 0', NULL, 'prueba 0', NULL, NULL, NULL, NULL, NULL),
  (2, 'EV-A-0000003', 'ACTUALIZACION', 12, '2026-11-18', '09:19:00', '11:22:00', NULL, 4, 14, NULL, 'prueba 0', 'prueba 0', 'prueba 0', 'prueba 0', 22, 'prueba 0', '2 horas 3 minutos', 'prueba 1', NULL, NULL, NULL, NULL, NULL),
  (3, 'EV-F-0000003', 'FINALIZACION', 12, '2026-11-18', '09:19:00', '11:22:00', NULL, 4, 14, NULL, 'prueba 0', 'prueba 0', 'prueba 0', 'prueba 0', 22, 'prueba 0', '2 horas 3 minutos', 'fin prueba', NULL, NULL, NULL, NULL, NULL),
  (4, 'EV-F-0000002', 'FINALIZACION', 11, '2026-11-17', '11:38:00', '13:35:00', NULL, 5, 3, NULL, '2', '3', 'H2T2P3N2 | NAP-469 (C.UPC 1*16)', '11.124760, -63.862604', 5, 'WM3535', '1 día 1 hora 57 minutos', 'CIERRE AUTOMATICO POR CORRECCION DE DATOS', NULL, NULL, NULL, NULL, NULL),
  (5, 'EV-F-0000001', 'FINALIZACION', 11, '2026-11-17', '11:11:00', '13:38:00', NULL, 6, 7, NULL, NULL, '5', 'Z3N901P5N1 - Z3N901P5N3 - Z3N901P5N5', '10.9205927301, -63.8879045785', 18, 'WM3529', '1 día 2 horas 27 minutos', 'CIERRE AUTOMATICO POR CORRECCION DE DATOS', NULL, NULL, NULL, NULL, NULL),
  (6, 'EV-F-0000004', 'FINALIZACION', 12, '2026-11-17', '11:11:00', '13:40:00', NULL, 6, 7, NULL, NULL, '5', 'Z3N901P5N1 - Z3N901P5N3 - Z3N901P5N5', '10.9205927301, -63.8879045785', 18, 'WM3529', '1 día 2 horas 29 minutos', 'PF NEW', NULL, NULL, NULL, NULL, NULL),
  (7, 'EV-I-0000005', 'INICIO', 11, '2026-11-18', '14:22:00', NULL, NULL, 6, 33, NULL, '2', '9', 'H6T2P9N8 | EL GUAMACHE (C.UCP 1*16)', '10.895721389046287, -64.06759636591055', 3, 'WM3737', NULL, 'Se presenta falla Loss en la zona El Guamache
WM014864 - IDAKNYS LUISANGELY DEL VALLE MARVAL RODRIGUEZ
WM015110 - HUMBERT JESUS REQUENA MENDEZ
WM015044 - AGUSMARYS DEL VALLE MARVAL LEON', NULL, NULL, NULL, NULL, NULL),
  (8, 'EV-F-0000005', 'FINALIZACION', 11, '2026-11-18', '14:22:00', '14:42:00', NULL, 6, 33, NULL, '2', '9', 'H6T2P9N8 | EL GUAMACHE (C.UCP 1*16)', '10.895721389046287, -64.06759636591055', 3, 'WM3737', '20 minutos', 'Servicio restablecido, abonados con servicios', NULL, NULL, NULL, NULL, NULL),
  (9, 'EV-I-0000006', 'INICIO', 7, '2026-11-18', '18:41:00', NULL, NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Falla eléctrica', NULL, NULL, NULL, NULL, NULL),
  (10, 'EV-F-0000006', 'FINALIZACION', 7, '2026-11-18', '23:08:00', '18:53:00', NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Error: Fecha final menor a la inicial', 'Solventado', NULL, NULL, NULL, NULL, NULL),
  (11, 'EV-I-0000007', 'INICIO', 14, '2026-11-18', '19:30:00', NULL, NULL, 8, 9, NULL, NULL, '3', NULL, NULL, 66, 'WM3800', NULL, 'Se verifica usuarios asociados al PON 3 en falla loss.', NULL, NULL, NULL, NULL, NULL),
  (12, 'EV-A-0000007', 'ACTUALIZACION', 3, '2026-11-18', '23:57:00', '08:11:00', NULL, 8, 9, NULL, NULL, '3', NULL, NULL, 66, 'WM3800', '8 horas 14 minutos', 'Se continúa presentando falla los en el PON 3.', NULL, NULL, NULL, NULL, NULL),
  (13, 'EV-A-0000007', 'ACTUALIZACION', 3, '2026-11-18', '04:24:00', '09:08:00', NULL, 8, 9, NULL, NULL, '3', NULL, NULL, 66, 'WM3800', '1 día 4 horas 44 minutos', 'Se continúa presentando falla los en el PON 3. 
Zona: EL MANGLILLO', NULL, NULL, NULL, NULL, NULL),
  (14, 'EV-I-0000009', 'INICIO', 12, '2026-11-19', '09:16:00', NULL, NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla electrica en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (15, 'EV-F-0000009', 'FINALIZACION', 12, '2026-11-19', '09:16:00', '09:47:00', NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '31 minutos', 'Se solventó la falla electrica en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (16, 'EV-A-0000007', 'ACTUALIZACION', 11, '2026-11-18', '23:57:00', '11:00:00', NULL, 8, 9, NULL, NULL, '3', NULL, NULL, 66, 'WM3800', '11 horas 3 minutos', 'Se mantiene avería en la OLT2-N5BDPZ-ZONA3 - El Manglillo', NULL, NULL, NULL, NULL, NULL),
  (17, 'EV-F-0000007', 'FINALIZACION', 9, '2026-11-18', '23:57:00', '13:24:00', NULL, 8, 9, NULL, NULL, '3', NULL, NULL, 66, 'WM3800', '13 horas 27 minutos', 'Se verifica PON ONLINE, se observan tres abonados afectados: 
WM014562-Francys-Marin (offline)
WM014600-Keila-Cedeno (offline)
WM011473-Anelmarys Del Valle Bellorin (perdio credenciales)

Se requiere informacion de acciones implementadas en campo (evidencia fotografica)', NULL, NULL, NULL, NULL, NULL),
  (18, 'EV-I-0000010', 'INICIO', 9, '2026-11-19', '13:30:00', NULL, NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Laborando bajo respaldo electrico', NULL, NULL, NULL, NULL, NULL),
  (19, 'EV-F-0000008', 'FINALIZACION', 12, '2026-11-19', '13:43:00', '13:42:00', NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Error: Fecha final menor a la inicial', 'error', NULL, NULL, NULL, NULL, NULL),
  (20, 'EV-A-0000010', 'ACTUALIZACION', 12, '2026-11-19', '13:30:00', '14:35:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 15 minutos', 'Se mantiene falla electrica en el hub', NULL, NULL, NULL, NULL, NULL),
  (21, 'EV-F-0000010', 'FINALIZACION', 12, '2026-11-19', '13:30:00', '15:04:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 34 minutos', 'Se restableció el servicio electrico en el hub.', NULL, NULL, NULL, NULL, NULL),
  (22, 'EV-I-0000011', 'INICIO', 11, '2026-11-20', '08:30:00', NULL, NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', NULL, 'Falla eléctrica en el HUB', NULL, NULL, NULL, NULL, NULL),
  (23, 'EV-F-0000011', 'FINALIZACION', 11, '2026-11-20', '08:30:00', '08:36:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', '6 minutos', 'Se restablece servicio eléctrico', NULL, NULL, NULL, NULL, NULL),
  (24, 'EV-I-0000012', 'INICIO', 11, '2026-11-20', '08:37:00', NULL, NULL, 4, 18, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', NULL, 'Falla eléctrica en el HUB', NULL, NULL, NULL, NULL, NULL),
  (25, 'EV-F-0000012', 'FINALIZACION', 11, '2026-11-20', '08:37:00', '09:28:00', NULL, 4, 18, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', '51 minutos', 'Se restablece servicio eléctrico en el HUB', NULL, NULL, NULL, NULL, NULL),
  (26, 'EV-I-0000013', 'INICIO', 9, '2026-11-20', '12:55:00', NULL, NULL, 4, 6, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Falla eléctrica en la zona del Hub Boca de pozo
Laborando bajo respaldo eléctrico', NULL, NULL, NULL, NULL, NULL),
  (27, 'EV-I-0000014', 'INICIO', NULL, '2026-11-20', '13:28:00', NULL, NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla de fluido eléctrico en la zona donde se ubica el HUB. Generador con 90% de reserva de combustible', NULL, NULL, NULL, NULL, NULL),
  (28, 'EV-I-0000015', 'INICIO', 9, '2026-11-20', '13:28:00', NULL, NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Laborando bajo respaldo eléctrico', NULL, NULL, NULL, NULL, NULL),
  (29, 'EV-F-0000015', 'FINALIZACION', 9, '2026-11-20', '13:28:00', '13:31:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 minutos', 'restablecido servicio eléctrico', NULL, NULL, NULL, NULL, NULL),
  (30, 'EV-F-0000014', 'FINALIZACION', NULL, '2026-11-20', '13:28:00', '13:47:00', NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '19 minutos', 'Se restableció el fluido eléctrico en la zona', NULL, NULL, NULL, NULL, NULL),
  (31, 'EV-I-0000016', 'INICIO', 9, '2026-11-20', '13:57:00', NULL, NULL, 1, 6, NULL, NULL, NULL, NULL, NULL, 1219, NULL, NULL, 'OLT OFFLINE', NULL, NULL, NULL, NULL, NULL),
  (32, 'EV-I-0000017', 'INICIO', 1, '2026-11-20', '14:04:00', NULL, NULL, 8, 2, NULL, '14', '13', 'H1T14P13N4 | NAP Entrada La Comarca, H1T14P13N7 | NAP C.LOS ALTOS DE LA COMARCA, H1T14P13N5 | NAP C. Altos de La Comarca, H1T14P13N6 | NAP C. Juan Pablo III, H4T4P7N8 | LA COMARCA', '10.9852096527, -63.8647190084, 10.9858901363, -63.8633019212, 10.9868969339, -63.8631555642, 10.9852', 18, 'WM4051', NULL, 'Se presenta afectación general, por favor verificar la zona', NULL, NULL, NULL, NULL, NULL),
  (33, 'EV-F-0000016', 'FINALIZACION', 9, '2026-11-20', '13:57:00', '14:26:00', NULL, 1, 6, NULL, NULL, NULL, NULL, NULL, 1219, NULL, '29 minutos', 'Restablecido servicio eléctrico en la zona: Boca de Pozo', NULL, NULL, NULL, NULL, NULL),
  (34, 'EV-F-0000013', 'FINALIZACION', 9, '2026-11-20', '12:55:00', '14:27:00', NULL, 4, 6, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 32 minutos', 'restablecido servicio electrico', NULL, NULL, NULL, NULL, NULL),
  (35, 'EV-F-0000017', 'FINALIZACION', 1, '2026-11-20', '14:04:00', '14:47:00', NULL, 8, 2, NULL, '14', '13', 'H1T14P13N4 | NAP Entrada La Comarca, H1T14P13N7 | NAP C.LOS ALTOS DE LA COMARCA, H1T14P13N5 | NAP C. Altos de La Comarca, H1T14P13N6 | NAP C. Juan Pablo III, H4T4P7N8 | LA COMARCA', '10.9852096527, -63.8647190084, 10.9858901363, -63.8633019212, 10.9868969339, -63.8631555642, 10.9852', 18, 'WM4051', '43 minutos', 'CIERRE AUTOMATICO POR CORRECCION DE DATOS', NULL, NULL, NULL, NULL, NULL),
  (36, 'EV-F-0000017', 'FINALIZACION', 1, '2026-11-20', '14:04:00', '16:34:00', NULL, 8, 2, NULL, '14', '13', 'H1T14P13N4 | NAP Entrada La Comarca, H1T14P13N7 | NAP C.LOS ALTOS DE LA COMARCA, H1T14P13N5 | NAP C. Altos de La Comarca, H1T14P13N6 | NAP C. Juan Pablo III, H4T4P7N8 | LA COMARCA', '10.9852096527, -63.8647190084, 10.9858901363, -63.8633019212, 10.9868969339, -63.8631555642, 10.9852', 18, 'WM4051', '2 horas 30 minutos', 'CIERRE AUTOMATICO POR CORRECCION DE DATOS', NULL, NULL, NULL, NULL, NULL),
  (37, 'EV-I-0000018', 'INICIO', 10, '2026-11-20', '16:36:00', NULL, NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, 0, 'ST', NULL, 'Se presenta falla eléctrica en el HUB', NULL, NULL, NULL, NULL, NULL),
  (38, 'EV-A-0000018', 'ACTUALIZACION', 8, '2026-11-20', '16:36:00', '17:40:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '1 hora 4 minutos', 'Persiste afectacion electrica.', NULL, NULL, NULL, NULL, NULL),
  (39, 'EV-I-0000019', 'INICIO', 12, '2026-11-20', '18:35:00', NULL, NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla electrica en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (40, 'EV-A-0000018', 'ACTUALIZACION', 8, '2026-11-20', '16:36:00', '18:52:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '2 horas 16 minutos', 'Persiste afectacion electrica.', NULL, NULL, NULL, NULL, NULL),
  (41, 'EV-A-0000019', 'ACTUALIZACION', 12, '2026-11-20', '18:35:00', '19:38:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 3 minutos', 'Se mantiene afectación electrica en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (42, 'EV-A-0000018', 'ACTUALIZACION', 8, '2026-11-20', '16:36:00', '19:40:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '3 horas 4 minutos', 'Persiste afectacion electrica', NULL, NULL, NULL, NULL, NULL),
  (43, 'EV-I-0000020', 'INICIO', 12, '2026-11-20', '18:35:00', NULL, NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Posible falla eléctrica.', NULL, NULL, NULL, NULL, NULL),
  (44, 'EV-F-0000020', 'FINALIZACION', 12, '2026-11-20', '18:35:00', '20:24:00', NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 49 minutos', 'Restituido el servicio eléctrico en el nodo.', NULL, NULL, NULL, NULL, NULL),
  (45, 'EV-A-0000018', 'ACTUALIZACION', 8, '2026-11-20', '16:36:00', '20:40:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '4 horas 4 minutos', 'Persiste falla eléctrica en el sector.', NULL, NULL, NULL, NULL, NULL),
  (46, 'EV-A-0000019', 'ACTUALIZACION', 12, '2026-11-20', '18:35:00', '20:42:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 7 minutos', 'Se mantiene afectación electrica en el hub.', NULL, NULL, NULL, NULL, NULL),
  (47, 'EV-A-0000018', 'ACTUALIZACION', 8, '2026-11-20', '16:36:00', '21:06:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '4 horas 30 minutos', 'Persiste falla eléctrica en el sector (CORPOELEC).', NULL, NULL, NULL, NULL, NULL),
  (48, 'EV-F-0000018', 'FINALIZACION', 8, '2026-11-20', '16:36:00', '21:52:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '5 horas 16 minutos', 'Restablecido el suministro de energía eléctrica (CORPOELEC) en el HUB Vista Hermosa.', NULL, NULL, NULL, NULL, NULL),
  (49, 'EV-A-0000019', 'ACTUALIZACION', 12, '2026-11-20', '18:35:00', '22:29:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 54 minutos', 'Se mantiene afectación electrica en el hub.', NULL, NULL, NULL, NULL, NULL),
  (50, 'EV-A-0000019', 'ACTUALIZACION', 12, '2026-11-20', '18:35:00', '23:39:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '5 horas 4 minutos', 'Se mantiene afectación electrica en el hub.', NULL, NULL, NULL, NULL, NULL);

INSERT INTO registros (id, id_evento, estado, analista_id, fecha_inicio, hora_inicio, hora_accion, fecha_accion, tipo_falla_id, equipo_id, origen, tarjeta, pon, caja_nap, coordenadas, usuarios, ticket, tiempo_afectacion, observacion, acciones, created_at, client_uid, fecha_actualizacion, observacion_actualizacion) VALUES
  (51, 'EV-I-0000021', 'INICIO', 14, '2026-11-21', '23:43:00', NULL, NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Origen eléctrico', NULL, NULL, NULL, NULL, NULL),
  (52, 'EV-F-0000021', 'FINALIZACION', 14, '2026-11-21', '23:43:00', '23:54:00', NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '11 minutos', 'CIERRE AUTOMATICO POR CORRECCION DE DATOS', NULL, NULL, NULL, NULL, NULL),
  (53, 'EV-I-0000022', 'INICIO', 14, '2026-11-20', '23:47:00', NULL, NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Origen eléctrico', NULL, NULL, NULL, NULL, NULL),
  (54, 'EV-F-0000022', 'FINALIZACION', 14, '2026-11-20', '23:47:00', '01:24:00', NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 37 minutos', 'Se restableció afectación eléctrica', NULL, NULL, NULL, NULL, NULL),
  (55, 'EV-F-0000019', 'FINALIZACION', 12, '2026-11-20', '18:35:00', '01:25:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '6 horas 50 minutos', 'Se restablece el servicio eléctrico', NULL, NULL, NULL, NULL, NULL),
  (56, 'EV-I-0000023', 'INICIO', 11, '2026-11-21', '10:29:00', NULL, NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', NULL, 'Falla eléctrica en el HUB', NULL, NULL, NULL, NULL, NULL),
  (57, 'EV-I-0000024', 'INICIO', 10, '2026-11-21', '10:22:00', NULL, NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, 0, 'ST', NULL, 'Se presenta falla eléctrica en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (58, 'EV-A-0000023', 'ACTUALIZACION', 11, '2026-11-21', '10:29:00', '11:54:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', '1 hora 25 minutos', 'Se mantiene falla eléctrica', NULL, NULL, NULL, NULL, NULL),
  (59, 'EV-F-0000024', 'FINALIZACION', 10, '2026-11-21', '10:22:00', '11:54:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '1 hora 32 minutos', 'CIERRE AUTOMATICO POR CORRECCION DE DATOS', NULL, NULL, NULL, NULL, NULL),
  (60, 'EV-I-0000025', 'INICIO', 9, '2026-11-21', '23:45:00', NULL, NULL, 2, 4, NULL, '5', '5', 'H4T5P5N9 | NAP 9 Santa Isabel - Calle El Datil  y  H4T5P5N1 | NAP 10 Santa Isabel', '11.0477758521, -63.8651547971    y   11.0484186665, -63.8653304981', 3, 'WM4185', NULL, 'Reportado Cable caido por paso de camion', NULL, NULL, NULL, NULL, NULL),
  (61, 'EV-F-0000025', 'FINALIZACION', 9, '2026-11-21', '23:45:00', '12:29:00', NULL, 2, 4, NULL, '5', '5', 'H4T5P5N9 | NAP 9 Santa Isabel - Calle El Datil  y  H4T5P5N1 | NAP 10 Santa Isabel', '11.0477758521, -63.8651547971    y   11.0484186665, -63.8653304981', 3, 'WM4185', 'Error: Fecha final menor a la inicial', 'CIERRE AUTOMATICO POR CORRECCION DE DATOS', NULL, NULL, NULL, NULL, NULL),
  (62, 'EV-F-0000023', 'FINALIZACION', 11, '2026-11-21', '10:29:00', '12:41:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', '2 horas 12 minutos', 'El HUB se observa nuevamente Online', NULL, NULL, NULL, NULL, NULL),
  (63, 'EV-I-0000026', 'INICIO', 10, '2026-11-21', '13:18:00', NULL, NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, 0, 'ST', NULL, 'Se presenta falla eléctrica en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (64, 'EV-A-0000026', 'ACTUALIZACION', 10, '2026-11-21', '13:18:00', '14:46:00', NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '1 hora 28 minutos', 'Periste falla eléctrica en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (65, 'EV-F-0000026', 'FINALIZACION', 10, '2026-11-21', '13:18:00', '15:20:00', NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '2 horas 2 minutos', 'Se restablece servicio eléctrico en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (66, 'EV-I-0000027', 'INICIO', 7, '2026-11-21', '18:49:00', NULL, NULL, 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Falla eléctrica', NULL, NULL, NULL, NULL, NULL),
  (67, 'EV-F-0000027', 'FINALIZACION', 14, '2026-11-21', '18:49:00', '19:36:00', NULL, 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '47 minutos', 'Se restablece el servicio eléctrico', NULL, NULL, NULL, NULL, NULL),
  (68, 'EV-I-0000028', 'INICIO', 7, '2026-11-22', '19:30:00', NULL, NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Falla eléctrica', NULL, NULL, NULL, NULL, NULL),
  (69, 'EV-A-0000028', 'ACTUALIZACION', 2, '2026-11-22', '19:30:00', '20:37:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 7 minutos', 'Se continúa sin servicio eléctrico.', NULL, NULL, NULL, NULL, NULL),
  (70, 'EV-F-0000028', 'FINALIZACION', 7, '2026-11-22', '19:30:00', '21:32:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 2 minutos', 'Persiste falla eléctrica', NULL, NULL, NULL, NULL, NULL),
  (71, 'EV-I-0000029', 'INICIO', 7, '2026-11-23', '19:30:00', NULL, NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Falla eléctrica', NULL, NULL, NULL, NULL, NULL),
  (72, 'EV-A-0000029', 'ACTUALIZACION', 7, '2026-11-23', '19:30:00', '23:02:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 32 minutos', 'Persiste falla eléctrica', NULL, NULL, NULL, NULL, NULL),
  (73, 'EV-F-0000028', 'FINALIZACION', 2, '2026-11-22', '19:30:00', '23:15:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 45 minutos', 'Se restablece servicio eléctrico.', NULL, NULL, NULL, NULL, NULL),
  (74, 'EV-I-0000030', 'INICIO', 1, '2026-11-23', '10:47:00', NULL, NULL, 3, 32, NULL, '0', '0', '0', '0', 0, '0', NULL, 'Se presenta afectación eléctrica (Pinamar)', NULL, NULL, NULL, NULL, NULL),
  (75, 'EV-F-0000030', 'FINALIZACION', 1, '2026-11-23', '10:47:00', '11:08:00', NULL, 3, 32, NULL, '0', '0', '0', '0', 0, '0', '21 minutos', 'Se restablece afectación eléctrica (Pinamar)', NULL, NULL, NULL, NULL, NULL),
  (76, 'EV-I-0000031', 'INICIO', 4, '2026-11-23', '15:16:00', NULL, NULL, 4, 23, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en la zona', NULL, NULL, NULL, NULL, NULL),
  (77, 'EV-A-0000031', 'ACTUALIZACION', 12, '2026-11-23', '15:16:00', '16:16:00', NULL, 4, 23, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora', 'Se mantiene afectación electrica en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (78, 'EV-A-0000031', 'ACTUALIZACION', 4, '2026-11-23', '15:16:00', '16:46:00', NULL, 4, 23, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 30 minutos', 'Persiste la falla eléctrica', NULL, NULL, NULL, NULL, NULL),
  (79, 'EV-F-0000031', 'FINALIZACION', 2, '2026-11-23', '15:16:00', '17:04:00', NULL, 4, 23, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 48 minutos', 'se restablece servicio eléctrico.', NULL, NULL, NULL, NULL, NULL),
  (80, 'EV-F-0000029', 'FINALIZACION', 7, '2026-11-23', '19:30:00', '17:06:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Error: Fecha final menor a la inicial', 'Solventado', NULL, NULL, NULL, NULL, NULL),
  (81, 'EV-I-0000032', 'INICIO', 8, '2026-11-23', '18:59:00', NULL, NULL, 8, 2, NULL, '3', '2', 'H1T3P2N5', '11.022906295228516, -63.80329945803808', 4, 'WM014411', NULL, 'AF. OLT HUAWEI T3 PON 2 - ABONADOS AFECTADOS 4: WM013095 - 3493143 - MARIA DE LOS ANGELES MAECA GERARDI DE LOPEZ MENDEZ - WM014411 - 9419421- CARLO PANICCIA PETROSINO - WM014282 - 5473271 - DIEGO DEL JESUS VILLARROEL', NULL, NULL, NULL, NULL, NULL),
  (82, 'EV-I-0000033', 'INICIO', 8, '2026-11-23', '23:21:00', NULL, NULL, 8, 2, NULL, '3', '3', 'H1T3P3N9  -  H1T3P3N6  - H1T3P3N1', '11.023121609315922, -63.803418966912844', 6, 'WM4495', NULL, 'SOPORTE NOC: AF. OLT HUAWEI T3 PON 3 - ABONADOS AFECTADOS 5: WM013091 - 14726355 - ROSEMERY SALAS RIVERO  - WM015199 - 5303729 - MUNES ANTONIO BAZZI BAZZI -  WM013085 - 13293923 - MARIALUISA PROSPERI CASTILLO - WM013093 - 30209700 - ANGELYS GABRIELA MORENO CHACIN  - WM013075 - 4583845 - GERMAN JESUS MOYA LEON', NULL, NULL, NULL, NULL, NULL),
  (83, 'EV-A-0000033', 'ACTUALIZACION', 12, '2026-11-23', '23:21:00', '08:29:00', NULL, 8, 2, NULL, '3', '3', 'H1T3P3N9  -  H1T3P3N6  - H1T3P3N1', '11.023121609315922, -63.803418966912844', 6, 'WM4495', '9 horas 8 minutos', 'Se mantiene falla en la zona.', NULL, NULL, NULL, NULL, NULL),
  (84, 'EV-A-0000032', 'ACTUALIZACION', 11, '2026-11-23', '18:59:00', '08:30:00', NULL, 8, 2, NULL, '3', '2', 'H1T3P2N5', '11.022906295228516, -63.80329945803808', 4, 'WM014411', '13 horas 31 minutos', 'Se mantiene falla en la zona', NULL, NULL, NULL, NULL, NULL),
  (85, 'EV-I-0000034', 'INICIO', 12, '2026-11-24', '08:59:00', NULL, NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla eléctrica en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (86, 'EV-I-0000035', 'INICIO', 11, '2026-11-24', '09:43:00', NULL, NULL, 6, 3, NULL, '5', '15', 'H2T5P15N2 | C. LA MIRA, H2T5P15N1 | C. LA MIRA, H2T5P15N6 | C. LA MIRA', '11.142880164504021, -63.87055998886312', 5, 'WM4520', NULL, 'Falla los en la zona: Av Av 31 De Julio, La Mira Sn, Playa El Agua, Municipio Antolin Del Campo
Abonados asociados: 
Aquí tienes los datos extraídos de los abonados que aparecen en la imagen:
GREGORY JOSE PATInO RODRIGUEZ WM014601
ADRIANA BERNARDA CORREA WM015468
BRUNILDE MARIA RODRIGUE WM013531
REBECA ISABEL SUBERO GONZALEZ WM013723
JOSE ANGEL HERNANDEZ RONDON WM013218', NULL, NULL, NULL, NULL, NULL),
  (87, 'EV-F-0000034', 'FINALIZACION', 12, '2026-11-24', '08:59:00', '10:02:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 3 minutos', 'Se restableció la electricidad en el hub.', NULL, NULL, NULL, NULL, NULL),
  (88, 'EV-A-0000032', 'ACTUALIZACION', 11, '2026-11-23', '18:59:00', '10:34:00', NULL, 8, 2, NULL, '3', '2', 'H1T3P2N5', '11.022906295228516, -63.80329945803808', 4, 'WM014411', '15 horas 35 minutos', 'SE MANTIENE LA AFECTACIÓN.
COORDENADAS: 11.022906295228516, -63.80329945803808

SECTOR: GASPARICO', NULL, NULL, NULL, NULL, NULL),
  (89, 'EV-A-0000033', 'ACTUALIZACION', 12, '2026-11-23', '23:21:00', '10:37:00', NULL, 8, 2, NULL, '3', '3', 'H1T3P3N9  -  H1T3P3N6  - H1T3P3N1', '11.023121609315922, -63.803418966912844', 6, 'WM4495', '11 horas 16 minutos', 'SE MANTIENE LA AFECTACIÓN.

CAJAS: H1T3P3N9 - H1T3P3N6 - H1T3P3N1

COORDENADAS: 11.023121609315922, -63.803418966912844

SECTOR: GASPARICO', NULL, NULL, NULL, NULL, NULL),
  (90, 'EV-F-0000035', 'FINALIZACION', 11, '2026-11-24', '09:43:00', '11:55:00', NULL, 6, 3, NULL, '5', '15', 'H2T5P15N2 | C. LA MIRA, H2T5P15N1 | C. LA MIRA, H2T5P15N6 | C. LA MIRA', '11.142880164504021, -63.87055998886312', 5, 'WM4520', '2 horas 12 minutos', 'Se observan PON online', NULL, NULL, NULL, NULL, NULL),
  (91, 'EV-I-0000036', 'INICIO', 4, '2026-11-24', '12:45:00', NULL, NULL, 4, 18, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se observa falla eléctrica en la zona', NULL, NULL, NULL, NULL, NULL),
  (92, 'EV-I-0000037', 'INICIO', 3, '2026-11-24', '13:03:00', NULL, NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Afectación eléctrica en el Sectorial de Riomar', NULL, NULL, NULL, NULL, NULL),
  (93, 'EV-F-0000037', 'FINALIZACION', 3, '2026-11-24', '13:03:00', '13:57:00', NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '54 minutos', 'Afectación eléctrica solventada', NULL, NULL, NULL, NULL, NULL),
  (94, 'EV-A-0000036', 'ACTUALIZACION', 4, '2026-11-24', '12:45:00', '14:03:00', NULL, 4, 18, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 18 minutos', 'Sin servicio electrico', NULL, NULL, NULL, NULL, NULL),
  (95, 'EV-F-0000036', 'FINALIZACION', 12, '2026-11-24', '12:45:00', '15:10:00', NULL, 4, 18, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 25 minutos', 'Se restableció el servicio eléctrico en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (96, 'EV-F-0000036', 'FINALIZACION', 5, '2026-11-24', '12:45:00', '15:16:00', NULL, 4, 18, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 31 minutos', 'Se restablece el servicio electrico', NULL, NULL, NULL, NULL, NULL),
  (97, 'EV-I-0000038', 'INICIO', 3, '2026-11-24', '13:04:00', NULL, NULL, 8, 24, NULL, NULL, '5', 'Z3N4O4P5N2', '10.9574069387,-64.1800906575', 7, 'WM5510', NULL, 'Caja en Los

Abonados afectados: 

006149	V-27870737	Elvis Emigdio Hernandez Marin
007344	V-15675787	Jenny Jose Seijas Marin
007655	V-31993696	Leonela Isabel Marin Vasquez	
008289	V-12194757	Kuei Miguel Jaramillo Siu
009412	V-17897961	Dianelys Adriana Romero Serrano
009525	V-4653261	Roberto Jose Rodriguez Marin
012385	V-17899002	Victor Manuel Marin Hernandez', NULL, NULL, NULL, NULL, NULL),
  (98, 'EV-I-0000039', 'INICIO', 3, '2026-11-24', '15:46:00', NULL, NULL, 3, 26, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Afectación eléctrica en el Sectorial de Garden.', NULL, NULL, NULL, NULL, NULL),
  (99, 'EV-I-0000040', 'INICIO', 4, '2026-11-24', '16:22:00', NULL, NULL, 6, 4, NULL, NULL, NULL, NULL, NULL, 453, NULL, NULL, 'Se observa afectación en la OLT-HUAWEI-MGTA-ARISMENDI(Wave)', NULL, NULL, NULL, NULL, NULL),
  (100, 'EV-F-0000040', 'FINALIZACION', 4, '2026-11-24', '16:22:00', '16:44:00', NULL, 6, 4, NULL, NULL, NULL, NULL, NULL, 453, NULL, '22 minutos', 'Se verifica OLT ONLINE.', NULL, NULL, NULL, NULL, NULL);

INSERT INTO registros (id, id_evento, estado, analista_id, fecha_inicio, hora_inicio, hora_accion, fecha_accion, tipo_falla_id, equipo_id, origen, tarjeta, pon, caja_nap, coordenadas, usuarios, ticket, tiempo_afectacion, observacion, acciones, created_at, client_uid, fecha_actualizacion, observacion_actualizacion) VALUES
  (101, 'EV-F-0000032', 'FINALIZACION', 11, '2026-11-23', '18:59:00', '16:57:00', NULL, 8, 2, NULL, '3', '2', 'H1T3P2N5', '11.022906295228516, -63.80329945803808', 4, 'WM014411', '21 horas 58 minutos', 'Se restablece servicio, abonados online', NULL, NULL, NULL, NULL, NULL),
  (102, 'EV-F-0000033', 'FINALIZACION', 12, '2026-11-23', '23:21:00', '16:59:00', NULL, 8, 2, NULL, '3', '3', 'H1T3P3N9  -  H1T3P3N6  - H1T3P3N1', '11.023121609315922, -63.803418966912844', 6, 'WM4495', '17 horas 38 minutos', 'Se restablece servicio, abonados online', NULL, NULL, NULL, NULL, NULL),
  (103, 'EV-F-0000038', 'FINALIZACION', 3, '2026-11-24', '13:04:00', '17:02:00', NULL, 8, 24, NULL, NULL, '5', 'Z3N4O4P5N2', '10.9574069387,-64.1800906575', 7, 'WM5510', '3 horas 58 minutos', 'Se observa con servicio a los abonado de la caja reportada. Sin embargo, abonado: 12385 V-17899002	Victor Manuel Marin Hernandez aun se observa (offline)', NULL, NULL, NULL, NULL, NULL),
  (104, 'EV-I-0000041', 'INICIO', 14, '2026-11-24', '17:08:00', NULL, NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Origen eléctrico', NULL, NULL, NULL, NULL, NULL),
  (105, 'EV-I-0000042', 'INICIO', 14, '2026-11-24', '18:05:00', NULL, NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Origen eléctrico', NULL, NULL, NULL, NULL, NULL),
  (106, 'EV-A-0000041', 'ACTUALIZACION', 2, '2026-11-24', '17:08:00', '18:09:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 1 minuto', 'Continuamos bajo soporte de baterías, sin servicio electrico en hub', NULL, NULL, NULL, NULL, NULL),
  (107, 'EV-F-0000042', 'FINALIZACION', 14, '2026-11-24', '18:05:00', '18:12:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '7 minutos', 'Se restablece el servicio eléctrico', NULL, NULL, NULL, NULL, NULL),
  (108, 'EV-I-0000043', 'INICIO', 14, '2026-11-24', '18:16:00', NULL, NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Origen eléctrico', NULL, NULL, NULL, NULL, NULL),
  (109, 'EV-F-0000043', 'FINALIZACION', 14, '2026-11-24', '18:16:00', '18:40:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '24 minutos', 'Se restablece el servicio eléctrico', NULL, NULL, NULL, NULL, NULL),
  (110, 'EV-F-0000039', 'FINALIZACION', 14, '2026-11-24', '15:46:00', '18:45:00', NULL, 3, 26, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 59 minutos', 'Se restablece el servicio eléctrico', NULL, NULL, NULL, NULL, NULL),
  (111, 'EV-A-0000041', 'ACTUALIZACION', 7, '2026-11-24', '17:08:00', '19:14:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 6 minutos', 'Persiste la falla eléctrica', NULL, NULL, NULL, NULL, NULL),
  (112, 'EV-A-0000041', 'ACTUALIZACION', 7, '2026-11-24', '17:08:00', '20:09:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 1 minuto', 'Persiste falla eléctrica', NULL, NULL, NULL, NULL, NULL),
  (113, 'EV-I-0000044', 'INICIO', 8, '2026-11-24', '20:16:00', NULL, NULL, 3, 28, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Falla eléctrica.', NULL, NULL, NULL, NULL, NULL),
  (114, 'EV-F-0000044', 'FINALIZACION', 8, '2026-11-24', '20:16:00', '21:21:00', NULL, 3, 28, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 5 minutos', 'Retorno el servicio electrico.', NULL, NULL, NULL, NULL, NULL),
  (115, 'EV-A-0000041', 'ACTUALIZACION', 2, '2026-11-24', '17:08:00', '21:23:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '4 horas 15 minutos', 'Persiste falla electrica.', NULL, NULL, NULL, NULL, NULL),
  (116, 'EV-I-0000045', 'INICIO', 14, '2026-11-25', '21:36:00', NULL, NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Origen eléctrico', NULL, NULL, NULL, NULL, NULL),
  (117, 'EV-F-0000045', 'FINALIZACION', 14, '2026-11-25', '21:36:00', '21:37:00', NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 minuto', 'CIERRE AUTOMATICO POR CORRECCION DE DATOS', NULL, NULL, NULL, NULL, NULL),
  (118, 'EV-I-0000046', 'INICIO', 14, '2026-11-25', '21:28:00', NULL, NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Origen eléctrico', NULL, NULL, NULL, NULL, NULL),
  (119, 'EV-A-0000041', 'ACTUALIZACION', 7, '2026-11-24', '17:08:00', '22:18:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '5 horas 10 minutos', 'Persiste falla eléctrica', NULL, NULL, NULL, NULL, NULL),
  (120, 'EV-F-0000046', 'FINALIZACION', 14, '2026-11-25', '21:28:00', '22:24:00', NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '56 minutos', 'Servicio eléctrico restablecido', NULL, NULL, NULL, NULL, NULL),
  (121, 'EV-F-0000041', 'FINALIZACION', 2, '2026-11-24', '17:08:00', '23:24:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '6 horas 16 minutos', 'Restituido el servicio electrico.', NULL, NULL, NULL, NULL, NULL),
  (122, 'EV-I-0000047', 'INICIO', 3, '2026-11-25', '09:09:00', NULL, NULL, 3, 26, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Afectación eléctrica en el Nodo de Casa Alta', NULL, NULL, NULL, NULL, NULL),
  (123, 'EV-I-0000047', 'INICIO', 5, '2026-11-25', '09:08:00', NULL, NULL, 8, 4, NULL, '1', '13', 'H4T1P13N6', '11.002121046, -63.8622111693', 6, 'WM5828', NULL, 'Caja nap con la potencia degradada:
-Palmedis Otilio Gonzalez Lopez V-11006772
-Luisa Andrea Moreno Leon V-17846354
-Ana Gabriela Diaz Lopez  V-17624566
-Rocio Maryeli Cortes V-13668416
-Frankyelys Karolina Bravo Velasquez  V-31649694
-EMP. BOLIVARIANA MINERA DEL EDO NVA ESPARTA (EBOMINE, S.A)  G-200112085', NULL, NULL, NULL, NULL, NULL),
  (124, 'EV-I-0000048', 'INICIO', 12, '2026-11-25', '11:59:00', NULL, NULL, 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla eléctrica en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (125, 'EV-A-0000048', 'ACTUALIZACION', 5, '2026-11-25', '11:59:00', '13:20:00', NULL, 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 21 minutos', 'Continua sin servicio electrico', NULL, NULL, NULL, NULL, NULL),
  (126, 'EV-I-0000049', 'INICIO', NULL, '2026-11-25', '13:24:00', NULL, NULL, 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla eléctrica en la zona.', NULL, NULL, NULL, NULL, NULL),
  (127, 'EV-F-0000049', 'FINALIZACION', NULL, '2026-11-25', '13:24:00', '13:42:00', NULL, 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '18 minutos', 'Se restableció el sistema eléctrico', NULL, NULL, NULL, NULL, NULL),
  (128, 'EV-A-0000048', 'ACTUALIZACION', 12, '2026-11-25', '11:59:00', '14:16:00', NULL, 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 17 minutos', 'Se mantiene afectación eléctrica.', NULL, NULL, NULL, NULL, NULL),
  (129, 'EV-A-0000048', 'ACTUALIZACION', 5, '2026-11-25', '11:59:00', '15:25:00', NULL, 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 26 minutos', 'Se mantiene afectación eléctrica.', NULL, NULL, NULL, NULL, NULL),
  (130, 'EV-I-0000050', 'INICIO', NULL, '2026-11-25', '15:44:00', NULL, NULL, 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla eléctrica en la zona', NULL, NULL, NULL, NULL, NULL),
  (131, 'EV-F-0000048', 'FINALIZACION', 12, '2026-11-25', '11:59:00', '15:56:00', NULL, 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 57 minutos', 'Se restablece servicio eléctrico en el hub.', NULL, NULL, NULL, NULL, NULL),
  (132, 'EV-I-0000051', 'INICIO', 1, '2026-11-25', '16:13:00', NULL, NULL, 1, 8, NULL, '0', '0', '0', '0', 0, '0', NULL, 'Se presenta afectación en la zona. (Las Guevaras)', NULL, NULL, NULL, NULL, NULL),
  (133, 'EV-F-0000050', 'FINALIZACION', NULL, '2026-11-25', '15:44:00', '16:30:00', NULL, 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '46 minutos', 'Se restableció el servicio eléctrico', NULL, NULL, NULL, NULL, NULL),
  (134, 'EV-F-0000051', 'FINALIZACION', 1, '2026-11-25', '16:13:00', '16:33:00', NULL, 1, 8, NULL, '0', '0', '0', '0', 0, '0', '20 minutos', 'alerta visual', NULL, NULL, NULL, NULL, NULL),
  (135, 'EV-I-0000052', 'INICIO', 2, '2026-11-25', '17:40:00', NULL, NULL, 1, 6, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación en las OLTs OLT1-N5BDPZ-ZONA3 y OLT2-N5BDPZ-ZONA3
Status: Ofline
Se observa a los usuarios sin consumo.', NULL, NULL, NULL, NULL, NULL),
  (136, 'EV-F-0000052', 'FINALIZACION', 2, '2026-11-25', '17:40:00', '17:52:00', NULL, 1, 6, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '12 minutos', 'CIERRE AUTOMATICO POR CORRECCION DE DATOS', NULL, NULL, NULL, NULL, NULL),
  (137, 'EV-I-0000053', 'INICIO', 2, '2026-11-25', '17:40:00', NULL, NULL, 1, 6, NULL, NULL, NULL, NULL, NULL, 1222, NULL, NULL, 'Se presenta afectación en las OLTs OLT1-N5BDPZ-ZONA3 y OLT2-N5BDPZ-ZONA3
Status: Ofline
Se observa a los usuarios sin consumo.', NULL, NULL, NULL, NULL, NULL),
  (138, 'EV-I-0000052', 'INICIO', 14, '2026-11-25', '17:35:00', NULL, NULL, 4, 18, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Origen eléctrico', NULL, NULL, NULL, NULL, NULL),
  (139, 'EV-F-0000052', 'FINALIZACION', 14, '2026-11-25', '17:35:00', '18:20:00', NULL, 4, 18, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '45 minutos', 'CIERRE AUTOMATICO POR CORRECCION DE DATOS', NULL, NULL, NULL, NULL, NULL),
  (140, 'EV-I-0000053', 'INICIO', 14, '2026-11-25', '18:16:00', NULL, NULL, 4, 18, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Origen eléctrico', NULL, NULL, NULL, NULL, NULL),
  (141, 'EV-F-0000053', 'FINALIZACION', 2, '2026-11-25', '17:40:00', '19:16:00', NULL, 1, 6, NULL, NULL, NULL, NULL, NULL, 1222, NULL, '1 hora 36 minutos', 'CIERRE AUTOMATICO POR CORRECCION DE DATOS', NULL, NULL, NULL, NULL, NULL),
  (142, 'EV-I-0000054', 'INICIO', 2, '2026-11-25', '18:16:00', NULL, NULL, 1, 6, NULL, NULL, NULL, NULL, NULL, 1222, NULL, NULL, 'Se presenta afectación en las OLTs OLT1-N5BDPZ-ZONA3 y OLT2-N5BDPZ-ZONA3
Status: Ofline
Se observa a los usuarios sin consumo.', NULL, NULL, NULL, NULL, NULL),
  (143, 'EV-F-0000054', 'FINALIZACION', 7, '2026-11-25', '18:16:00', '20:17:00', NULL, 1, 6, NULL, NULL, NULL, NULL, NULL, 1222, NULL, '2 horas 37 minutos', 'Solventado', NULL, NULL, NULL, NULL, NULL),
  (144, 'EV-I-0000055', 'INICIO', 5, '2026-11-26', '14:23:00', NULL, NULL, 4, 9, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Sin servicio eléctrico', NULL, NULL, NULL, NULL, NULL),
  (145, 'EV-F-0000055', 'FINALIZACION', 5, '2026-11-26', '14:23:00', '15:59:00', NULL, 4, 9, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 36 minutos', 'Volvio el servicio electrico', NULL, NULL, NULL, NULL, NULL),
  (146, 'EV-I-0000056', 'INICIO', 14, '2026-11-26', '17:21:00', NULL, NULL, 3, 27, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Origen eléctrico', NULL, NULL, NULL, NULL, NULL),
  (147, 'EV-I-0000057', 'INICIO', 2, '2026-11-26', '18:01:00', NULL, NULL, 3, 28, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Sin servicio eléctrico en sectorial Genoves.', NULL, NULL, NULL, NULL, NULL),
  (148, 'EV-I-0000058', 'INICIO', 12, '2026-11-26', '19:28:00', NULL, NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla eléctrica en el hub.', NULL, NULL, NULL, NULL, NULL),
  (149, 'EV-A-0000056', 'ACTUALIZACION', 8, '2026-11-26', '17:21:00', '19:34:00', NULL, 3, 27, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 13 minutos', 'Persiste afectacion electrica.', NULL, NULL, NULL, NULL, NULL),
  (150, 'EV-A-0000057', 'ACTUALIZACION', 12, '2026-11-26', '18:01:00', '19:34:00', NULL, 3, 28, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 33 minutos', 'Persiste afectación eléctrica.', NULL, NULL, NULL, NULL, NULL);

INSERT INTO registros (id, id_evento, estado, analista_id, fecha_inicio, hora_inicio, hora_accion, fecha_accion, tipo_falla_id, equipo_id, origen, tarjeta, pon, caja_nap, coordenadas, usuarios, ticket, tiempo_afectacion, observacion, acciones, created_at, client_uid, fecha_actualizacion, observacion_actualizacion) VALUES
  (151, 'EV-F-0000058', 'FINALIZACION', 8, '2026-11-26', '19:28:00', '20:55:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 27 minutos', 'Servicio restablecido en su totalidad tras el retorno del suministro eléctrico', NULL, NULL, NULL, NULL, NULL),
  (152, 'EV-A-0000056', 'ACTUALIZACION', 8, '2026-11-26', '17:21:00', '20:58:00', NULL, 3, 27, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 37 minutos', 'Se mantiene la afectación por falla de suministro eléctrico.', NULL, NULL, NULL, NULL, NULL),
  (153, 'EV-A-0000057', 'ACTUALIZACION', 12, '2026-11-26', '18:01:00', '20:59:00', NULL, 3, 28, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 58 minutos', 'Se mantiene la afectación por falla de suministro eléctrico.', NULL, NULL, NULL, NULL, NULL),
  (154, 'EV-I-0000057', 'INICIO', 14, '2026-11-26', '21:27:00', NULL, NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Origen eléctrico', NULL, NULL, NULL, NULL, NULL),
  (155, 'EV-F-0000056', 'FINALIZACION', 12, '2026-11-26', '17:21:00', '21:35:00', NULL, 3, 27, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '4 horas 14 minutos', 'Retornó el servicio eléctrico.', NULL, NULL, NULL, NULL, NULL),
  (156, 'EV-I-0000059', 'INICIO', NULL, '2026-11-26', '21:56:00', NULL, NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Afectación por falla de suministro eléctrico.', NULL, NULL, NULL, NULL, NULL),
  (157, 'EV-I-0000059', 'INICIO', NULL, '2026-11-26', '22:07:00', NULL, NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla de fluido eléctrico en la zona', NULL, NULL, NULL, NULL, NULL),
  (158, 'EV-A-0000057', 'ACTUALIZACION', 2, '2026-11-26', '18:01:00', '22:31:00', NULL, 3, 28, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 horas 05 minutos', 'Se mantiene afectación eléctrica en el .', NULL, NULL, NULL, NULL, NULL),
  (159, 'EV-F-0000057', 'FINALIZACION', 12, '2026-11-26', '18:01:00', '21:42:00', NULL, 3, 28, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 41 minutos', 'Retornó el servicio eléctrico.', NULL, NULL, NULL, NULL, NULL),
  (160, 'EV-I-0000060', 'INICIO', 12, '2026-11-26', '21:27:00', NULL, NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Origen eléctrico.', NULL, NULL, NULL, NULL, NULL),
  (161, 'EV-A-0000060', 'ACTUALIZACION', 12, '2026-11-26', '21:27:00', '22:46:00', NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 19 minutos', 'Origen eléctrico', NULL, NULL, NULL, NULL, NULL),
  (162, 'EV-A-0000059', 'ACTUALIZACION', NULL, '2026-11-26', '21:56:00', '23:37:00', NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 41 minutos', 'Persiste afectación eléctrica', NULL, NULL, NULL, NULL, NULL),
  (163, 'EV-A-0000060', 'ACTUALIZACION', 14, '2026-11-26', '21:27:00', '23:39:00', NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 12 minutos', 'Persiste afectación eléctrica.', NULL, NULL, NULL, NULL, NULL),
  (164, 'EV-F-0000059', 'FINALIZACION', 11, '2026-11-26', '21:56:00', '00:00:00', NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 4 minutos', 'Establecimiento de fluido eléctrico en el HUB', NULL, NULL, NULL, NULL, NULL),
  (165, 'EV-I-0000061', 'INICIO', 4, '2026-11-27', '09:06:00', NULL, NULL, 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla eléctrica en la zona del HUB', NULL, NULL, NULL, NULL, NULL),
  (166, 'EV-F-0000060', 'FINALIZACION', 12, '2026-11-26', '21:27:00', '00:00:00', NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 33 minutos', 'Se restableció fluido eléctrico', NULL, NULL, NULL, NULL, NULL),
  (167, 'EV-A-0000061', 'ACTUALIZACION', 4, '2026-11-27', '09:06:00', '11:25:00', NULL, 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 19 minutos', 'Persiste falla eléctrica en la zona del HUB', NULL, NULL, NULL, NULL, NULL),
  (168, 'EV-I-0000062', 'INICIO', 1, '2026-11-27', '12:35:00', NULL, NULL, 3, 29, NULL, '0', '0', '0', '0', 0, '0', NULL, 'Se presenta afectación eléctrica', NULL, NULL, NULL, NULL, NULL),
  (169, 'EV-F-0000061', 'FINALIZACION', 4, '2026-11-27', '09:06:00', '13:16:00', NULL, 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '4 horas 10 minutos', 'Se restablece afectación eléctrica', NULL, NULL, NULL, NULL, NULL),
  (170, 'EV-I-0000063', 'INICIO', 1, '2026-11-27', '14:05:00', NULL, NULL, 4, 15, NULL, '0', '0', '0', '0', 0, '0', NULL, 'Se presenta afectación eléctrica', NULL, NULL, NULL, NULL, NULL),
  (171, 'EV-F-0000063', 'FINALIZACION', 1, '2026-11-27', '14:05:00', '14:15:00', NULL, 4, 15, NULL, '0', '0', '0', '0', 0, '0', '10 minutos', 'Se restablece afectación eléctrica.', NULL, NULL, NULL, NULL, NULL),
  (172, 'EV-I-0000064', 'INICIO', NULL, '2026-11-27', '14:21:00', NULL, NULL, 5, 1, NULL, '5', '8, 9, 10, 11, 12, 13, 14, 15', NULL, NULL, 197, NULL, NULL, 'Se visualización afectación en el sector Playa Grande. LOSS Parcial (cajas asociadas a la del sector)', NULL, NULL, NULL, NULL, NULL),
  (173, 'EV-I-0000065', 'INICIO', 10, '2026-11-27', '15:13:00', NULL, NULL, 3, 27, NULL, NULL, NULL, NULL, NULL, 0, 'ST', NULL, 'Se presenta falla eléctrica en el sectorial.', NULL, NULL, NULL, NULL, NULL),
  (174, 'EV-F-0000065', 'FINALIZACION', 10, '2026-11-27', '15:13:00', '15:33:00', NULL, 3, 27, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '20 minutos', 'Se restablece servicio n el sectorial.', NULL, NULL, NULL, NULL, NULL),
  (175, 'EV-I-0000066', 'INICIO', 4, '2026-11-27', '15:33:00', NULL, NULL, 4, 12, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se observa reinicio de la OLT', NULL, NULL, NULL, NULL, NULL),
  (176, 'EV-F-0000064', 'FINALIZACION', 1, '2026-11-27', '14:21:00', '15:39:00', NULL, 5, 1, NULL, '5', '8, 9, 10, 11, 12, 13, 14, 15', NULL, NULL, 197, NULL, '1 hora 18 minutos', 'Se restablece el servicio (usuarios online)', NULL, NULL, NULL, NULL, NULL),
  (177, 'EV-I-0000067', 'INICIO', 14, '2026-11-27', '17:58:00', NULL, NULL, 3, 26, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Origen eléctrico', NULL, NULL, NULL, NULL, NULL),
  (178, 'EV-I-0000068', 'INICIO', 9, '2026-11-27', '20:00:00', NULL, NULL, 3, 31, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'afectación en el sectorial', NULL, NULL, NULL, NULL, NULL),
  (179, 'EV-I-0000069', 'INICIO', 9, '2026-11-28', '20:20:00', NULL, NULL, 1, 6, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Offline', NULL, NULL, NULL, NULL, NULL),
  (180, 'EV-F-0000067', 'FINALIZACION', 10, '2026-11-27', '17:58:00', '21:48:00', NULL, 3, 26, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 50 minutos', 'Se restablece servicio eléctrico en el sectorial.', NULL, NULL, NULL, NULL, NULL),
  (181, 'EV-F-0000069', 'FINALIZACION', 9, '2026-11-28', '20:20:00', '22:12:00', NULL, 1, 6, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 52 minutos', 'CIERRE AUTOMATICO POR CORRECCION DE DATOS', NULL, NULL, NULL, NULL, NULL),
  (182, 'EV-I-0000070', 'INICIO', 9, '2026-11-28', '09:30:00', NULL, NULL, 3, 26, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'afectación eléctrica en el sectorial', NULL, NULL, NULL, NULL, NULL),
  (183, 'EV-F-0000070', 'FINALIZACION', 9, '2026-11-28', '09:30:00', '09:42:00', NULL, 3, 26, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '12 minutos', 'Restablecido', NULL, NULL, NULL, NULL, NULL),
  (184, 'EV-I-0000071', 'INICIO', 11, '2026-11-28', '09:50:00', NULL, NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', NULL, 'Falla eléctrica en el HUB', NULL, NULL, NULL, NULL, NULL),
  (185, 'EV-F-0000068', 'FINALIZACION', 9, '2026-11-27', '20:00:00', '00:00:00', NULL, 3, 31, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '4 horas', 'solventado', NULL, NULL, NULL, NULL, NULL),
  (186, 'EV-F-0000062', 'FINALIZACION', 1, '2026-11-27', '12:35:00', '00:00:00', NULL, 3, 29, NULL, '0', '0', '0', '0', 0, '0', '11 horas 25 minutos', 'solventado', NULL, NULL, NULL, NULL, NULL),
  (187, 'EV-F-0000066', 'FINALIZACION', 4, '2026-11-27', '15:33:00', '16:03:00', NULL, 4, 12, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '30 minutos', 'solventado', NULL, NULL, NULL, NULL, NULL),
  (188, 'EV-A-0000071', 'ACTUALIZACION', 9, '2026-11-28', '09:50:00', '12:21:00', NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', '2 horas 31 minutos', 'Falla eléctrica en el Hub, laborando bajo respaldo electrico', NULL, NULL, NULL, NULL, NULL),
  (189, 'EV-I-0000072', 'INICIO', 11, '2026-11-28', '13:23:00', NULL, NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', NULL, 'Falla en el fluido eléctrico del HUB', NULL, NULL, NULL, NULL, NULL),
  (190, 'EV-A-0000071', 'ACTUALIZACION', 11, '2026-11-28', '09:50:00', '13:25:00', NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', '3 horas 35 minutos', 'Se mantiene falla eléctrica en el HUB', NULL, NULL, NULL, NULL, NULL),
  (191, 'EV-F-0000071', 'FINALIZACION', 11, '2026-11-28', '09:50:00', '13:46:00', NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', '3 horas 56 minutos', 'Se restablece servicio eléctrico', NULL, NULL, NULL, NULL, NULL),
  (192, 'EV-A-0000072', 'ACTUALIZACION', 11, '2026-11-28', '13:23:00', '14:25:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', '1 hora 2 minutos', 'Se mantiene falla eléctrica', NULL, NULL, NULL, NULL, NULL),
  (193, 'EV-I-0000073', 'INICIO', 11, '2026-11-28', '14:24:00', NULL, NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', NULL, 'Falla eléctrica en el HUB', NULL, NULL, NULL, NULL, NULL),
  (194, 'EV-A-0000073', 'ACTUALIZACION', 11, '2026-11-28', '14:24:00', '15:43:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', '1 hora 19 minutos', 'Se mantiene falla de servicio eléctrico', NULL, NULL, NULL, NULL, NULL),
  (195, 'EV-A-0000072', 'ACTUALIZACION', 11, '2026-11-28', '13:23:00', '15:47:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', '2 horas 24 minutos', 'Se mantiene falla de servicio eléctrico', NULL, NULL, NULL, NULL, NULL),
  (196, 'EV-A-0000072', 'ACTUALIZACION', 7, '2026-11-28', '13:23:00', '16:23:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', '3 horas', 'Persiste falla eléctrica', NULL, NULL, NULL, NULL, NULL),
  (197, 'EV-A-0000073', 'ACTUALIZACION', 10, '2026-11-28', '14:24:00', '16:25:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', '2 horas 1 minuto', 'Persiste falla eléctrica en el HUB', NULL, NULL, NULL, NULL, NULL),
  (198, 'EV-F-0000073', 'FINALIZACION', 7, '2026-11-28', '14:24:00', '17:26:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', '3 horas 2 minutos', 'SOLVENTADO', NULL, NULL, NULL, NULL, NULL),
  (199, 'EV-A-0000072', 'ACTUALIZACION', 10, '2026-11-28', '13:23:00', '17:26:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', '4 horas 3 minutos', 'Persiste falla en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (200, 'EV-A-0000072', 'ACTUALIZACION', 7, '2026-11-28', '13:23:00', '18:28:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', '5 horas 5 minutos', 'Persiste falla eléctrica', NULL, NULL, NULL, NULL, NULL);

INSERT INTO registros (id, id_evento, estado, analista_id, fecha_inicio, hora_inicio, hora_accion, fecha_accion, tipo_falla_id, equipo_id, origen, tarjeta, pon, caja_nap, coordenadas, usuarios, ticket, tiempo_afectacion, observacion, acciones, created_at, client_uid, fecha_actualizacion, observacion_actualizacion) VALUES
  (201, 'EV-I-0000074', 'INICIO', 14, '2026-11-28', '18:36:00', NULL, NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Origen eléctrico', NULL, NULL, NULL, NULL, NULL),
  (202, 'EV-F-0000072', 'FINALIZACION', 10, '2026-11-28', '13:23:00', '19:30:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', '6 horas 7 minutos', 'Se restablece falla eléctrica en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (203, 'EV-I-0000075', 'INICIO', 14, '2026-11-28', '19:15:00', NULL, NULL, 3, 28, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Origen eléctrico', NULL, NULL, NULL, NULL, NULL),
  (204, 'EV-A-0000074', 'ACTUALIZACION', 14, '2026-11-28', '18:36:00', '20:38:00', NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 2 minutos', 'Persiste afectación', NULL, NULL, NULL, NULL, NULL),
  (205, 'EV-A-0000075', 'ACTUALIZACION', 14, '2026-11-28', '19:15:00', '20:39:00', NULL, 3, 28, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 24 minutos', 'Persiste afectación', NULL, NULL, NULL, NULL, NULL),
  (206, 'EV-I-0000075', 'INICIO', 10, '2026-11-28', '21:15:00', NULL, NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, 0, 'ST', NULL, 'Se presenta falla eléctrica en el HUB', NULL, NULL, NULL, NULL, NULL),
  (207, 'EV-F-0000075', 'FINALIZACION', 14, '2026-11-28', '19:15:00', '21:35:00', NULL, 3, 28, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 día 2 horas 20 minutos', 'CIERRE AUTOMATICO POR CORRECCION DE DATOS', NULL, NULL, NULL, NULL, NULL),
  (208, 'EV-F-0000074', 'FINALIZACION', 10, '2026-11-28', '18:36:00', '22:29:00', NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 53 minutos', 'Se restablece servicio eléctrico en el sectorial', NULL, NULL, NULL, NULL, NULL),
  (209, 'EV-I-0000076', 'INICIO', 4, '2026-11-29', '13:02:00', NULL, NULL, 4, 18, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla eléctrica en la zona del HUB', NULL, NULL, NULL, NULL, NULL),
  (210, 'EV-F-0000076', 'FINALIZACION', 12, '2026-11-29', '13:02:00', '13:22:00', NULL, 4, 18, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '20 minutos', 'Se restableció el servicio eléctrico.', NULL, NULL, NULL, NULL, NULL),
  (211, 'EV-I-0000077', 'INICIO', NULL, '2026-11-29', '14:25:00', NULL, NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Laborando bajo generador eléctrico.', NULL, NULL, NULL, NULL, NULL),
  (212, 'EV-F-0000077', 'FINALIZACION', NULL, '2026-11-29', '14:25:00', '14:46:00', NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '21 minutos', 'Se restableció el servicio eléctrico; nivel de combustible del generador eléctrico: 68%.', NULL, NULL, NULL, NULL, NULL),
  (213, 'EV-I-0000078', 'INICIO', NULL, '2026-11-29', '15:01:00', NULL, NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Trabajando bajo generador eléctrico.', NULL, NULL, NULL, NULL, NULL),
  (214, 'EV-F-0000078', 'FINALIZACION', NULL, '2026-11-29', '15:01:00', '15:18:00', NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '17 minutos', 'Se restableció el servicio eléctrico; nivel de combustible del generador eléctrico: 63%.', NULL, NULL, NULL, NULL, NULL),
  (215, 'EV-I-0000079', 'INICIO', 4, '2026-11-29', '15:58:00', NULL, NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla eléctrica en la zona del HUB', NULL, NULL, NULL, NULL, NULL),
  (216, 'EV-F-0000079', 'FINALIZACION', 10, '2026-11-29', '15:58:00', '16:55:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '57 minutos', 'Se restablece servicio eléctrico en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (217, 'EV-I-0000080', 'INICIO', 10, '2026-11-29', '17:54:00', NULL, NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, 0, 'ST', NULL, 'Se presenta falla eléctrica en el HUB', NULL, NULL, NULL, NULL, NULL),
  (218, 'EV-I-0000081', 'INICIO', 7, '2026-11-29', '18:33:00', NULL, NULL, 3, 27, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Falla eléctrica', NULL, NULL, NULL, NULL, NULL),
  (219, 'EV-I-0000081', 'INICIO', 10, '2026-11-29', '19:00:00', NULL, NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, 0, 'ST', NULL, 'Se presenta falla eléctrica en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (220, 'EV-F-0000081', 'FINALIZACION', 7, '2026-11-29', '18:33:00', '19:25:00', NULL, 3, 27, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '25 minutos', 'Se restablece servicio eléctrico en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (221, 'EV-I-0000082', 'INICIO', 7, '2026-11-29', '19:49:00', NULL, NULL, 4, 20, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Falla eléctrica', NULL, NULL, NULL, NULL, NULL),
  (222, 'EV-I-0000083', 'INICIO', 2, '2026-11-29', '19:55:00', NULL, NULL, 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla eléctrica en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (223, 'EV-A-0000082', 'ACTUALIZACION', 7, '2026-11-29', '19:49:00', '20:52:00', NULL, 4, 20, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 3 minutos', 'Sin servicio electricoen hub', NULL, NULL, NULL, NULL, NULL),
  (224, 'EV-A-0000080', 'ACTUALIZACION', 10, '2026-11-29', '17:54:00', '21:19:00', NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '3 horas 25 minutos', 'Continuamos sin servicio eléctrico, gasolina de la planta en un 47%', NULL, NULL, NULL, NULL, NULL),
  (225, 'EV-A-0000080', 'ACTUALIZACION', 2, '2026-11-29', '17:54:00', '22:17:00', NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '4 horas 23 minutos', '_Continuamos sin servicio eléctrico, gasolina de la planta en un 30%_', NULL, NULL, NULL, NULL, NULL),
  (226, 'EV-A-0000082', 'ACTUALIZACION', 7, '2026-11-29', '19:49:00', '22:36:00', NULL, 4, 20, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 47 minutos', 'Persiste falla eléctrica', NULL, NULL, NULL, NULL, NULL),
  (227, 'EV-F-0000082', 'FINALIZACION', 7, '2026-11-29', '19:49:00', '22:53:00', NULL, 4, 20, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 4 minutos', 'solventado', NULL, NULL, NULL, NULL, NULL),
  (228, 'EV-A-0000080', 'ACTUALIZACION', 7, '2026-11-29', '17:54:00', '23:01:00', NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '5 horas 7 minutos', 'Persiste falla eléctrica', NULL, NULL, NULL, NULL, NULL),
  (229, 'EV-A-0000080', 'ACTUALIZACION', 10, '2026-11-29', '17:54:00', '23:55:00', NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '6 horas 1 minuto', 'Persiste falla eléctrica', NULL, NULL, NULL, NULL, NULL),
  (230, 'EV-A-0000080', 'ACTUALIZACION', 10, '2026-11-29', '17:54:00', '00:48:00', NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '6 horas 54 minutos', 'Persiste falla eléctrica', NULL, NULL, NULL, NULL, NULL),
  (231, 'EV-F-0000080', 'FINALIZACION', 2, '2026-11-29', '17:54:00', '01:03:00', NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '7 horas 9 minutos', 'Se restablece servicio electrico en hub', NULL, NULL, NULL, NULL, NULL),
  (232, 'EV-F-0000083', 'FINALIZACION', 2, '2026-11-29', '19:55:00', '23:53:00', NULL, 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 4 minutos', 'solventado', NULL, NULL, NULL, NULL, NULL),
  (233, 'EV-I-0000084', 'INICIO', 5, '2026-11-30', '09:30:00', NULL, NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Soporte NOC: Sin servicio eléctrico', NULL, NULL, NULL, NULL, NULL),
  (234, 'EV-I-0000084', 'INICIO', 12, '2026-11-30', '09:28:00', NULL, NULL, 4, 18, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla eléctrica en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (235, 'EV-F-0000084', 'FINALIZACION', 5, '2026-11-30', '09:30:00', '10:06:00', NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '36 minutos', 'Se restableció el servicio eléctrico.', NULL, NULL, NULL, NULL, NULL),
  (236, 'EV-I-0000085', 'INICIO', 12, '2026-11-30', '11:48:00', NULL, NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla eléctrica en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (237, 'EV-A-0000085', 'ACTUALIZACION', 12, '2026-11-30', '11:48:00', '12:51:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 3 minutos', 'Se mantiene afectación eléctrica.', NULL, NULL, NULL, NULL, NULL),
  (238, 'EV-I-0000086', 'INICIO', 9, '2026-11-30', '13:25:00', NULL, NULL, 4, 6, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Laborando bajo el respaldo eléctrico', NULL, NULL, NULL, NULL, NULL),
  (239, 'EV-F-0000085', 'FINALIZACION', 1, '2026-11-30', '11:48:00', '13:39:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 51 minutos', 'Continua afectación eléctrica.', NULL, NULL, NULL, NULL, NULL),
  (240, 'EV-I-0000087', 'INICIO', 1, '2026-11-30', '13:45:00', NULL, NULL, 3, 29, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica', NULL, NULL, NULL, NULL, NULL),
  (241, 'EV-I-0000088', 'INICIO', 1, '2026-11-30', '11:50:00', NULL, NULL, 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Respaldo electrico', NULL, NULL, NULL, NULL, NULL),
  (242, 'EV-A-0000088', 'ACTUALIZACION', 1, '2026-11-30', '11:50:00', '15:00:00', NULL, 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 10 minutos', 'Continua afectación eléctrica', NULL, NULL, NULL, NULL, NULL),
  (243, 'EV-F-0000086', 'FINALIZACION', 9, '2026-11-30', '13:25:00', '15:00:00', NULL, 4, 6, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 35 minutos', 'Se restablece la afectación eléctrica.', NULL, NULL, NULL, NULL, NULL),
  (244, 'EV-A-0000088', 'ACTUALIZACION', 1, '2026-11-30', '11:50:00', '15:48:00', NULL, 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 58 minutos', 'CONTINUA AFECTACION ELECTRICA.', NULL, NULL, NULL, NULL, NULL),
  (245, 'EV-A-0000088', 'ACTUALIZACION', 12, '2026-11-30', '11:50:00', '16:41:00', NULL, 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '4 horas 51 minutos', 'Se mantiene afectación eléctrica.', NULL, NULL, NULL, NULL, NULL),
  (246, 'EV-A-0000088', 'ACTUALIZACION', 10, '2026-11-30', '11:50:00', '17:36:00', NULL, 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '5 horas 46 minutos', 'Persiste falla eléctrica en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (247, 'EV-A-0000088', 'ACTUALIZACION', 10, '2026-11-30', '11:50:00', '18:49:00', NULL, 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '6 horas 59 minutos', 'Persiste falla en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (248, 'EV-F-0000088', 'FINALIZACION', 10, '2026-11-30', '11:50:00', '18:54:00', NULL, 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '7 horas 4 minutos', 'Se restablece servicio eléctrico en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (249, 'EV-I-0000089', 'INICIO', 10, '2026-11-30', '17:27:00', NULL, NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, 0, 'ST', NULL, 'Se presenta falla eléctrica en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (250, 'EV-F-0000089', 'FINALIZACION', 10, '2026-11-30', '17:27:00', '19:13:00', NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '1 hora 46 minutos', 'CIERRE AUTOMATICO POR CORRECCION DE DATOS', NULL, NULL, NULL, NULL, NULL);

INSERT INTO registros (id, id_evento, estado, analista_id, fecha_inicio, hora_inicio, hora_accion, fecha_accion, tipo_falla_id, equipo_id, origen, tarjeta, pon, caja_nap, coordenadas, usuarios, ticket, tiempo_afectacion, observacion, acciones, created_at, client_uid, fecha_actualizacion, observacion_actualizacion) VALUES
  (251, 'EV-I-0000090', 'INICIO', 10, '2026-11-30', '18:50:00', NULL, NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, 0, 'ST', NULL, 'Se presenta falla eléctrica en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (252, 'EV-I-0000089', 'INICIO', 2, '2026-11-30', '18:53:00', NULL, NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Sin servicio electrico en hub.', NULL, NULL, NULL, NULL, NULL),
  (253, 'EV-I-0000091', 'INICIO', 10, '2026-12-01', '20:00:00', NULL, NULL, 4, 18, NULL, NULL, NULL, NULL, NULL, 0, 'ST', NULL, 'Se presenta falla eléctrica en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (254, 'EV-A-0000089', 'ACTUALIZACION', 10, '2026-11-30', '17:27:00', '20:38:00', NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '3 horas 11 minutos', 'Persiste falla eléctrica en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (255, 'EV-F-0000090', 'FINALIZACION', 10, '2026-11-30', '18:50:00', '20:40:00', NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '1 día 1 hora 50 minutos', 'CIERRE AUTOMATICO POR CORRECCION DE DATOS', NULL, NULL, NULL, NULL, NULL),
  (256, 'EV-A-0000090', 'ACTUALIZACION', 10, '2026-11-30', '18:50:00', '20:40:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '1 día 1 hora 50 minutos', 'Persiste falla eléctrica en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (257, 'EV-F-0000089', 'FINALIZACION', 10, '2026-11-30', '17:27:00', '20:55:00', NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '3 horas 28 minutos', 'Se restablece servicio eléctrico en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (258, 'EV-F-0000091', 'FINALIZACION', 10, '2026-12-01', '20:00:00', '21:23:00', NULL, 4, 18, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '1 hora 23 minutos', 'Se restablece servicio eléctrico en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (259, 'EV-A-0000090', 'ACTUALIZACION', 7, '2026-11-30', '18:50:00', '21:46:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '2 horas 56 minutos', 'Persste falla eléctrica.', NULL, NULL, NULL, NULL, NULL),
  (260, 'EV-F-0000090', 'FINALIZACION', 7, '2026-11-30', '18:50:00', '22:42:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, 0, 'ST', '3 horas 52 minutos', 'solventado', NULL, NULL, NULL, NULL, NULL),
  (261, 'EV-F-0000087', 'FINALIZACION', 1, '2026-11-30', '13:45:00', '01:50:00', NULL, 3, 29, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '12 horas 5 minutos', 'Se restablece servicio eléctrico en el Sectorial', NULL, NULL, NULL, NULL, NULL),
  (262, 'EV-I-0000092', 'INICIO', 11, '2026-12-01', '11:03:00', NULL, NULL, 5, 2, NULL, '15', '3', 'Z1O2P2N4 | NAP 2 Redoma', '10.990168955208665, -63.83909958408711', 5, 'WM6740', NULL, 'Se reporta falla Los en la OLT HUAWEI-MARIÑO-BLUESKY(Wave)	Tarjeta/Puerto 15 / 3
Abonados asociados:
WM015570 - 500927533 - CESSWIMWEAR, C.A
WM003841 - 304218419 - PETALOS DE ROSAS PETALOS CA
WM001153 - 315102560 - ESCUELA PRACTICA DE NEGOCIOS EPRAN, C.A.
WM010447 - 297556279 - DISTRIBUIDORA EL PORTICO 2009,
WM003918 - 27000124 - ALEJANDRO JESUS DIAZ MARVA', NULL, NULL, NULL, NULL, NULL),
  (263, 'EV-I-0000093', 'INICIO', 5, '2026-12-01', '13:41:00', NULL, NULL, 3, 27, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Soporte NOC: Corte de fluido eléctrico', NULL, NULL, NULL, NULL, NULL),
  (264, 'EV-I-0000094', 'INICIO', 1, '2026-12-01', '16:02:00', NULL, NULL, 3, 29, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica', NULL, NULL, NULL, NULL, NULL),
  (265, 'EV-F-0000093', 'FINALIZACION', 5, '2026-12-01', '13:41:00', '16:00:00', NULL, 3, 27, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 19 minutos', 'Se restablece afectación eléctrica', NULL, NULL, NULL, NULL, NULL),
  (266, 'EV-F-0000094', 'FINALIZACION', 14, '2026-12-01', '16:02:00', '16:15:00', NULL, 3, 29, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '13 minutos', 'Se restablece servicio eléctrico', NULL, NULL, NULL, NULL, NULL),
  (267, 'EV-I-0000095', 'INICIO', NULL, '2026-12-01', '16:12:00', NULL, NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Origen eléctrico', NULL, NULL, NULL, NULL, NULL),
  (268, 'EV-A-0000095', 'ACTUALIZACION', 14, '2026-12-01', '16:12:00', '18:19:00', NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 7 minutos', 'Origen eléctrico', NULL, NULL, NULL, NULL, NULL),
  (269, 'EV-A-0000095', 'ACTUALIZACION', 14, '2026-12-01', '16:12:00', '19:38:00', NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 26 minutos', 'Persiste afectación, 35% de reserva en generador', NULL, NULL, NULL, NULL, NULL),
  (270, 'EV-F-0000095', 'FINALIZACION', 14, '2026-12-01', '16:12:00', '19:57:00', NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 45 minutos', 'Restablecido el servicio eléctrico', NULL, NULL, NULL, NULL, NULL),
  (271, 'EV-I-0000096', 'INICIO', 14, '2026-12-01', '19:48:00', NULL, NULL, 1, 11, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Reinicio en las OLTs registrado', NULL, NULL, NULL, NULL, NULL),
  (272, 'EV-F-0000096', 'FINALIZACION', 14, '2026-12-01', '19:48:00', '19:56:00', NULL, 1, 11, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '8 minutos', 'Se verifican usuarios afectados por reinicio', NULL, NULL, NULL, NULL, NULL),
  (273, 'EV-I-0000097', 'INICIO', 14, '2026-12-02', '20:45:00', NULL, NULL, 1, 6, NULL, NULL, NULL, NULL, NULL, 1226, NULL, NULL, 'Afectación en las OLTs', NULL, NULL, NULL, NULL, NULL),
  (274, 'EV-F-0000097', 'FINALIZACION', 14, '2026-12-02', '20:45:00', '21:11:00', NULL, 1, 6, NULL, NULL, NULL, NULL, NULL, 1226, NULL, '26 minutos', 'CIERRE AUTOMATICO POR CORRECCION DE DATOS', NULL, NULL, NULL, NULL, NULL),
  (275, 'EV-I-0000098', 'INICIO', 14, '2026-12-02', '20:57:00', NULL, NULL, 1, 6, NULL, NULL, NULL, NULL, NULL, 1226, NULL, NULL, 'Afectación en las OLTs', NULL, NULL, NULL, NULL, NULL),
  (276, 'EV-F-0000098', 'FINALIZACION', 14, '2026-12-02', '20:57:00', '22:10:00', NULL, 1, 6, NULL, NULL, NULL, NULL, NULL, 1226, NULL, '1 hora 13 minutos', 'Servicios online.', NULL, NULL, NULL, NULL, NULL),
  (277, 'EV-I-0000099', 'INICIO', NULL, '2026-12-02', '08:00:00', NULL, NULL, 4, 23, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'SE PRESENTA FALLA ELÉCTRICA EN LA ZONA DONDE SE ENCUENTRA EL HUB VISTA HERMOSA. LA FALLA SE REGISTRA DESDE LAS 01:00:00 AM (7 HORAS CONTINUAS SIN ENERGÍA)', NULL, NULL, NULL, NULL, NULL),
  (278, 'EV-A-0000099', 'ACTUALIZACION', 9, '2026-12-02', '08:00:00', '09:19:00', NULL, 4, 23, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 19 minutos', 'SE PRESENTA FALLA ELÉCTRICA EN LA ZONA DONDE SE ENCUENTRA EL HUB VISTA HERMOSA. LA FALLA SE REGISTRA DESDE LAS 01:00:00 AM (8 HORAS CON 20 MINUTOS CONTINUAS SIN ENERGÍA)', NULL, NULL, NULL, NULL, NULL),
  (279, 'EV-A-0000099', 'ACTUALIZACION', 9, '2026-12-02', '08:00:00', '10:12:00', NULL, 4, 23, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 12 minutos', 'SE PRESENTA FALLA ELÉCTRICA EN LA ZONA DONDE SE ENCUENTRA EL HUB VISTA HERMOSA. LA FALLA SE REGISTRA DESDE LAS 01:00:00 AM (9 HORAS CON 12 MINUTOS CONTINUAS SIN ENERGÍA)', NULL, NULL, NULL, NULL, NULL),
  (280, 'EV-A-0000099', 'ACTUALIZACION', 9, '2026-12-02', '08:00:00', '10:47:00', NULL, 4, 23, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '9 horas 47 minutos', 'SE PRESENTA FALLA ELÉCTRICA EN LA ZONA DONDE SE ENCUENTRA EL HUB VISTA HERMOSA. LA FALLA SE REGISTRA DESDE LAS 01:00:00 AM (9 HORAS CON 47 MINUTOS CONTINUAS SIN ENERGÍA)', NULL, NULL, NULL, NULL, NULL),
  (281, 'EV-A-0000099', 'ACTUALIZACION', 9, '2026-12-02', '08:00:00', '12:10:00', NULL, 4, 23, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '12 horas 15 minutos', 'SE PRESENTA FALLA ELÉCTRICA EN LA ZONA DONDE SE ENCUENTRA EL HUB VISTA HERMOSA. LA FALLA SE REGISTRA DESDE LAS 01:00:00 AM (12 HORAS CON 15 MINUTOS CONTINUAS SIN ENERGÍA)', NULL, NULL, NULL, NULL, NULL),
  (282, 'EV-F-0000092', 'FINALIZACION', 11, '2026-12-01', '11:03:00', '13:14:00', NULL, 5, 2, NULL, '15', '3', 'Z1O2P2N4 | NAP 2 Redoma', '10.990168955208665, -63.83909958408711', 5, 'WM6740', '1 día 2 horas 11 minutos', 'CIERRE AUTOMATICO POR CORRECCION DE DATOS', NULL, NULL, NULL, NULL, NULL),
  (283, 'EV-A-0000099', 'ACTUALIZACION', 9, '2026-12-02', '08:00:00', '13:48:00', NULL, 4, 23, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '12 horas 48 minutos', 'SE PRESENTA FALLA ELÉCTRICA EN LA ZONA DONDE SE ENCUENTRA EL HUB VISTA HERMOSA. LA FALLA SE REGISTRA DESDE LAS 01:00:00 AM (12 HORAS CON 48 MINUTOS CONTINUAS SIN ENERGÍA)', NULL, NULL, NULL, NULL, NULL),
  (284, 'EV-I-0000100', 'INICIO', 9, '2026-12-02', '13:57:00', NULL, NULL, 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Laborando bajo respaldo eléctrico', NULL, NULL, NULL, NULL, NULL),
  (285, 'EV-A-0000099', 'ACTUALIZACION', 9, '2026-12-02', '08:00:00', '14:30:00', NULL, 4, 23, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '13 horas 30 minutos', 'SE PRESENTA FALLA ELÉCTRICA EN LA ZONA DONDE SE ENCUENTRA EL HUB VISTA HERMOSA. LA FALLA SE REGISTRA DESDE LAS 01:00:00 AM (13 HORAS CON 30 MINUTOS CONTINUAS SIN ENERGÍA)', NULL, NULL, NULL, NULL, NULL),
  (286, 'EV-A-0000099', 'ACTUALIZACION', 9, '2026-12-02', '08:00:00', '14:40:00', NULL, 4, 23, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '13 horas 40 minutos', 'SE PRESENTA FALLA ELÉCTRICA EN LA ZONA DONDE SE ENCUENTRA EL HUB VISTA HERMOSA. 
LA FALLA SE REGISTRA DESDE LAS 01:00:00 AM (13 HORAS CON 40 MINUTOS CONTINUAS SIN ENERGÍA)

Se encuentra laborando bajo respaldo eléctrico', NULL, NULL, NULL, NULL, NULL),
  (287, 'EV-F-0000099', 'FINALIZACION', 12, '2026-12-02', '08:00:00', '14:55:00', NULL, 4, 23, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '13 horas 55 minutos', 'Onu online', NULL, NULL, NULL, NULL, NULL),
  (288, 'EV-A-0000100', 'ACTUALIZACION', 12, '2026-12-02', '13:57:00', '14:58:00', NULL, 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 1 minuto', 'Laborando bajo respaldo eléctrico', NULL, NULL, NULL, NULL, NULL),
  (289, 'EV-A-0000100', 'ACTUALIZACION', 12, '2026-12-02', '13:57:00', '16:13:00', NULL, 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 16 minutos', 'Se mantiene afectación eléctrica.', NULL, NULL, NULL, NULL, NULL),
  (290, 'EV-A-0000100', 'ACTUALIZACION', 12, '2026-12-02', '13:57:00', '16:56:00', NULL, 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 01 minutos', 'Se mantiene afectación eléctrica en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (291, 'EV-F-0000100', 'FINALIZACION', 12, '2026-12-02', '13:57:00', '17:45:00', NULL, 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 48 minutos', 'Se restablece el servicio eléctrico en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (292, 'EV-I-0000101', 'INICIO', 7, '2026-12-02', '18:19:00', NULL, NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Posible falla eléctrica', NULL, NULL, NULL, NULL, NULL),
  (293, 'EV-A-0000101', 'ACTUALIZACION', 8, '2026-12-02', '18:19:00', '19:29:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 10 minutos', 'Persiste falla eléctrica.', NULL, NULL, NULL, NULL, NULL),
  (294, 'EV-I-0000102', 'INICIO', 8, '2026-12-02', '19:09:00', NULL, NULL, 3, 28, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'SE PRESENTA FALLA ELÉCTRICA EN LA ZONA.', NULL, NULL, NULL, NULL, NULL),
  (295, 'EV-A-0000101', 'ACTUALIZACION', 8, '2026-12-02', '18:19:00', '20:20:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 1 minuto', 'Persiste afectación eléctrica.', NULL, NULL, NULL, NULL, NULL),
  (296, 'EV-A-0000102', 'ACTUALIZACION', 8, '2026-12-02', '19:09:00', '20:22:00', NULL, 3, 28, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 13 minutos', 'Persiste afectación eléctrica.', NULL, NULL, NULL, NULL, NULL),
  (297, 'EV-A-0000101', 'ACTUALIZACION', 14, '2026-12-02', '18:19:00', '21:45:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 26 minutos', 'Persiste afectación', NULL, NULL, NULL, NULL, NULL),
  (298, 'EV-F-0000102', 'FINALIZACION', 14, '2026-12-02', '19:09:00', '22:05:00', NULL, 3, 28, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 56 minutos', 'Se restablece el servicio', NULL, NULL, NULL, NULL, NULL),
  (299, 'EV-A-0000101', 'ACTUALIZACION', 8, '2026-12-02', '18:19:00', '22:26:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '4 horas 7 minutos', 'Persiste afectación.', NULL, NULL, NULL, NULL, NULL),
  (300, 'EV-F-0000101', 'FINALIZACION', 8, '2026-12-02', '18:19:00', '23:24:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '5 horas 5 minutos', 'Se restablece servicio eléctrico en el HUB.', NULL, NULL, NULL, NULL, NULL);

INSERT INTO registros (id, id_evento, estado, analista_id, fecha_inicio, hora_inicio, hora_accion, fecha_accion, tipo_falla_id, equipo_id, origen, tarjeta, pon, caja_nap, coordenadas, usuarios, ticket, tiempo_afectacion, observacion, acciones, created_at, client_uid, fecha_actualizacion, observacion_actualizacion) VALUES
  (301, 'EV-A-0000047', 'ACTUALIZACION', 5, '2026-11-25', '09:09:00', '08:56:00', NULL, 3, 26, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '7 días 23 horas 47 minutos', 'Algunos abonados continúan con la potencia elevada', NULL, NULL, NULL, NULL, NULL),
  (302, 'EV-I-0000103', 'INICIO', 1, '2026-12-03', '10:27:00', NULL, NULL, 6, 4, NULL, '1', '13', 'H4T1P13', '11.0035201242, -63.8615378703', 35, NULL, NULL, 'Mantenimiento correctivo por parte del equipo de operaciones', NULL, NULL, NULL, NULL, NULL),
  (303, 'EV-I-0000104', 'INICIO', 1, '2026-12-03', '10:40:00', NULL, NULL, 3, 26, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica', NULL, NULL, NULL, NULL, NULL),
  (304, 'EV-F-0000047', 'FINALIZACION', 5, '2026-11-25', '09:09:00', '10:46:00', NULL, 3, 26, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '8 días 1 hora 37 minutos', 'pf', NULL, NULL, NULL, NULL, NULL),
  (305, 'EV-I-0000105', 'INICIO', NULL, '2026-12-03', '10:49:00', NULL, NULL, 5, 1, NULL, '9', '4', NULL, NULL, 9, NULL, NULL, 'SE PRESENTA ALERTA LOS PARCIAL. AL OBTENER MAYOR INFORMACIÓN SE ENVIARA POR ESTE MEDIO.', NULL, NULL, NULL, NULL, NULL),
  (306, 'EV-A-0000105', 'ACTUALIZACION', NULL, '2026-12-03', '10:49:00', '11:08:00', NULL, 5, 1, NULL, '9', '4', NULL, NULL, 9, NULL, '19 minutos', 'SE PRESENTA ALERTA LOS PARCIAL. 

Caja NAP: T9P4N9
* WS003510 | C.I: 15244000 – Ancelis Celeste Caraballo Campos
* WS000785 | C.I: 10884961 – Lilioska Bernardette Totesautt Riquezes
* WS003971 | C.I: 32215455 – Alexandra Nazareth Figueroa Romero
* WS001547 | C.I: 18788590 – Gerardo Alberto Albino Riera
* WS000682 | C.I: 29583209 – Jesús David Zabaleta Marín
* WS003954 | C.I: 5864991 – Fernando Del Valle Loran

Caja NAP: T9P9N2
* WS003666 | C.I: 32803066 – Pedro José Suárez Noriega

Caja NAP: T4P1N7
* WS003944 | C.I: 13273452 – Teodardo Rafael Alcalá Jiménez
SE PRESENTA ALERTA LOS PARCIAL. 

Caja NAP: T9P4N8
* WS000757 | C.I: 26422259 – Héctor Alejandro Quijada Ugas', NULL, NULL, NULL, NULL, NULL),
  (307, 'EV-I-0000106', 'INICIO', NULL, '2026-12-03', '11:19:00', NULL, NULL, 1, 6, NULL, NULL, NULL, NULL, NULL, 1229, NULL, NULL, 'Se registra evento en HUB BOCA DE POZO: *OLT OFFLINE*. Usuarios asociados 1229.', NULL, NULL, NULL, NULL, NULL),
  (308, 'EV-I-0000107', 'INICIO', NULL, '2026-12-03', '11:31:00', NULL, NULL, 4, 25, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla de energía en la zona donde se ubica el HUB BOCA DE RÍO. Bajo soporte de banco de baterías', NULL, NULL, NULL, NULL, NULL),
  (309, 'EV-F-0000107', 'FINALIZACION', NULL, '2026-12-03', '11:31:00', '11:39:00', NULL, 4, 25, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '8 minutos', 'Restablecido el servicio eléctrico', NULL, NULL, NULL, NULL, NULL),
  (310, 'EV-F-0000105', 'FINALIZACION', NULL, '2026-12-03', '10:49:00', '13:10:00', NULL, 5, 1, NULL, '9', '4', NULL, NULL, 9, NULL, '2 horas 21 minutos', 'Se observa PON ONLINE', NULL, NULL, NULL, NULL, NULL),
  (311, 'EV-F-0000106', 'FINALIZACION', NULL, '2026-12-03', '11:19:00', '13:13:00', NULL, 1, 6, NULL, NULL, NULL, NULL, NULL, 1229, NULL, '1 hora 54 minutos', 'Se observa ONLINE las OLT´s HUB BOCA DE POZO', NULL, NULL, NULL, NULL, NULL),
  (312, 'EV-F-0000104', 'FINALIZACION', 1, '2026-12-03', '10:40:00', '13:17:00', NULL, 3, 26, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 37 minutos', 'Se restablece el servicio eléctrico', NULL, NULL, NULL, NULL, NULL),
  (313, 'EV-I-0000108', 'INICIO', NULL, '2026-12-03', '13:16:00', NULL, NULL, 4, 19, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se registra falla eléctrica en el sector donde se encuentra el HUB. Bajo soporte de banco de baterías.', NULL, NULL, NULL, NULL, NULL),
  (314, 'EV-A-0000108', 'ACTUALIZACION', NULL, '2026-12-03', '13:16:00', '14:19:00', NULL, 4, 19, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 3 minutos', 'Se mantiene falla eléctrica en la zona', NULL, NULL, NULL, NULL, NULL),
  (315, 'EV-A-0000108', 'ACTUALIZACION', NULL, '2026-12-03', '13:16:00', '14:22:00', NULL, 4, 19, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 6 minutos', 'Soporte NOC: Continúa sin servicio electrico', NULL, NULL, NULL, NULL, NULL),
  (316, 'EV-I-0000109', 'INICIO', 1, '2026-12-03', '14:36:00', NULL, NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica', NULL, NULL, NULL, NULL, NULL),
  (317, 'EV-F-0000109', 'FINALIZACION', 1, '2026-12-03', '14:36:00', '14:48:00', NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '12 minutos', 'CIERRE AUTOMATICO POR CORRECCION DE DATOS', NULL, NULL, NULL, NULL, NULL),
  (318, 'EV-I-0000110', 'INICIO', 1, '2026-12-03', '15:17:00', NULL, NULL, 3, 29, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica', NULL, NULL, NULL, NULL, NULL),
  (319, 'EV-A-0000108', 'ACTUALIZACION', NULL, '2026-12-03', '13:16:00', '15:23:00', NULL, 4, 19, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 7 minutos', 'Se mantiene falla eléctrica en la zona', NULL, NULL, NULL, NULL, NULL),
  (320, 'EV-F-0000108', 'FINALIZACION', NULL, '2026-12-03', '13:16:00', '16:23:00', NULL, 4, 19, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 7 minutos', 'Se restablece afectación eléctrica', NULL, NULL, NULL, NULL, NULL),
  (321, 'EV-F-0000110', 'FINALIZACION', 8, '2026-12-03', '15:17:00', '17:51:00', NULL, 3, 29, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 34 minutos', 'Se restablece el servicio eléctrico en el sector tras falla de energía en el Nodo Pinamar.', NULL, NULL, NULL, NULL, NULL),
  (322, 'EV-I-0000111', 'INICIO', 8, '2026-12-03', '22:44:00', NULL, NULL, 3, 31, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se registra caída de enlaces RF en el Nodo Spartasuits motivada por corte del servicio eléctrico.', NULL, NULL, NULL, NULL, NULL),
  (323, 'EV-F-0000111', 'FINALIZACION', 8, '2026-12-03', '22:44:00', '23:10:00', NULL, 3, 31, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '26 minutos', 'Restablecimiento del servicio eléctrico en la zona.', NULL, NULL, NULL, NULL, NULL),
  (324, 'EV-I-0000112', 'INICIO', 5, '2026-12-04', '08:52:00', NULL, NULL, 7, 4, NULL, '1', '13', 'H4T1P13N4', '11.0035201242, -63.8615378703', 5, 'WM7598', NULL, 'Soporte NOC: Caja nap con la potencia elevada, usuarios afectados: 
WM000722 | C.I: 14010733 – Berkys Trinidad Rojas

WM002431 | C.I: 18399096 – José Alejandro Carreño 

WM008680 | C.I: 30008609 – Rafael Alejandro Serra Mundarain 

WM010783 | C.I: 27547241 – Diosmaris Del Valle Astudillo Patiño', NULL, NULL, NULL, NULL, NULL),
  (325, 'EV-I-0000113', 'INICIO', 6, '2026-12-04', '08:55:00', NULL, NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se registra caída de fluido eléctrico en el HUB', NULL, NULL, NULL, NULL, NULL),
  (326, 'EV-A-0000113', 'ACTUALIZACION', 6, '2026-12-04', '08:55:00', '09:49:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '54 minutos', 'Se registra caída de fluido eléctrico en el HUB', NULL, NULL, NULL, NULL, NULL),
  (327, 'EV-I-0000114', 'INICIO', 5, '2026-12-04', '09:53:00', NULL, NULL, 7, 10, NULL, '9', '4', 'Z3O9P4N22', '10.969235, -64.177909', NULL, NULL, NULL, 'Se estarán realizando mantenimientos en la caja Z3O9P4N22', NULL, NULL, NULL, NULL, NULL),
  (328, 'EV-A-0000113', 'ACTUALIZACION', 6, '2026-12-04', '08:55:00', '10:45:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 50 minutos', 'Persiste la falla de fluido eléctrico en el HUB. Se mantiene el monitoreo operativo.', NULL, NULL, NULL, NULL, NULL),
  (329, 'EV-A-0000113', 'ACTUALIZACION', 5, '2026-12-04', '08:55:00', '11:43:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 48 minutos', 'Continua sin servicio electrico', NULL, NULL, NULL, NULL, NULL),
  (330, 'EV-F-0000113', 'FINALIZACION', 6, '2026-12-04', '08:55:00', '11:51:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 56 minutos', 'Se restableció el fluido eléctrico en el HUB', NULL, NULL, NULL, NULL, NULL),
  (331, 'EV-A-0000115', 'ACTUALIZACION', 5, '2026-12-04', '10:04:00', '12:39:00', NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 35 minutos', 'Continúa sin servicio eléctrico.', NULL, NULL, NULL, NULL, NULL),
  (332, 'EV-I-0000116', 'INICIO', 5, '2026-12-04', '11:45:00', NULL, NULL, 3, 27, NULL, '2', '12', NULL, NULL, NULL, NULL, NULL, 'Sin servicio electrico', NULL, NULL, NULL, NULL, NULL),
  (333, 'EV-I-0000117', 'INICIO', NULL, '2026-12-04', '13:37:00', NULL, NULL, 6, 1, NULL, '11', '6', 'T11P6N9; T11P6N12', '10.612636, -63.254471', 12, NULL, NULL, 'Se presenta caída total en los. Se inicia diagnóstico y monitoreo operativo.', NULL, NULL, NULL, NULL, NULL),
  (334, 'EV-I-0000118', 'INICIO', NULL, '2026-12-04', '15:06:00', NULL, NULL, 4, 20, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'se presenta falla de energía en la zona.', NULL, NULL, NULL, NULL, NULL),
  (335, 'EV-F-0000116', 'FINALIZACION', 5, '2026-12-04', '11:45:00', '15:51:00', NULL, 3, 27, NULL, '2', '12', NULL, NULL, NULL, NULL, '4 horas 6 minutos', 'Soporte NOC: Se restablece servicio eléctrico.', NULL, NULL, NULL, NULL, NULL),
  (336, 'EV-A-0000115', 'ACTUALIZACION', 5, '2026-12-04', '10:04:00', '15:52:00', NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '4 horas y 41 minutos', 'Soporte NOC: Continúa sin servicio eléctrico.', NULL, NULL, NULL, NULL, NULL),
  (337, 'EV-A-0000118', 'ACTUALIZACION', NULL, '2026-12-04', '15:06:00', '16:07:00', NULL, 4, 20, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 1 minuto', 'Continúa sin servicio eléctrico.', NULL, NULL, NULL, NULL, NULL),
  (338, 'EV-F-0000115', 'FINALIZACION', 5, '2026-12-04', '10:04:00', '16:33:00', NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '6 horas 29 minutos', 'Se restableció el servicio eléctrico.', NULL, NULL, NULL, NULL, NULL),
  (339, 'EV-A-0000118', 'ACTUALIZACION', 10, '2026-12-04', '15:06:00', '17:12:00', NULL, 4, 20, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 6 minutos', 'Persiste afectación en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (340, 'EV-A-0000118', 'ACTUALIZACION', 10, '2026-12-04', '15:06:00', '18:40:00', NULL, 4, 20, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 34 minutos', 'Persiste afectación en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (341, 'EV-F-0000118', 'FINALIZACION', NULL, '2026-12-04', '15:06:00', '19:32:00', NULL, 4, 20, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '4 horas 26 minutos', 'Se restablece servicio en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (342, 'EV-I-0000119', 'INICIO', NULL, '2026-12-04', '19:10:00', NULL, NULL, 3, 28, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Afectación eléctrica en el sectorial.', NULL, NULL, NULL, NULL, NULL),
  (343, 'EV-F-0000119', 'FINALIZACION', NULL, '2026-12-04', '19:10:00', '20:00:00', NULL, 3, 28, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 día 50 minutos', 'CIERRE AUTOMATICO POR CORRECCION DE DATOS', NULL, NULL, NULL, NULL, NULL),
  (344, 'EV-I-0000120', 'INICIO', NULL, '2026-12-04', '19:40:00', NULL, NULL, 3, 28, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Afectación eléctrica en el sectorial.', NULL, NULL, NULL, NULL, NULL),
  (345, 'EV-A-0000120', 'ACTUALIZACION', 14, '2026-12-04', '19:40:00', '22:08:00', NULL, 3, 28, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 28 minutos', 'Persiste afectación', NULL, NULL, NULL, NULL, NULL),
  (346, 'EV-F-0000120', 'FINALIZACION', 14, '2026-12-04', '19:40:00', '22:09:00', NULL, 3, 28, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 29 minutos', 'Se restablece el servicio', NULL, NULL, NULL, NULL, NULL),
  (347, 'EV-I-0000121', 'INICIO', 1, '2026-12-05', '08:00:00', NULL, NULL, 5, 5, NULL, '1', '8', 'H3T1P7N5, H3T1P7N6', '10.936884974898712, -63.89750605462823, 10.937713936037836, -63.89809889992028', 2, 'WM6714, WM14809', NULL, 'Se presenta alerta de LOSS Parcial', NULL, NULL, NULL, NULL, NULL),
  (348, 'EV-I-0000122', 'INICIO', 6, '2026-12-05', '10:22:00', NULL, NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta caída del fluido eléctrico en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (349, 'EV-I-0000123', 'INICIO', 6, '2026-12-05', '10:23:00', NULL, NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Falla de fluido eléctrico registrada en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (350, 'EV-F-0000117', 'FINALIZACION', NULL, '2026-12-04', '13:37:00', '20:18:00', NULL, 6, 1, NULL, '11', '6', 'T11P6N9; T11P6N12', '10.612636, -63.254471', 12, NULL, '6 horas 41 minutos', 'Abonados online', NULL, NULL, NULL, NULL, NULL);

INSERT INTO registros (id, id_evento, estado, analista_id, fecha_inicio, hora_inicio, hora_accion, fecha_accion, tipo_falla_id, equipo_id, origen, tarjeta, pon, caja_nap, coordenadas, usuarios, ticket, tiempo_afectacion, observacion, acciones, created_at, client_uid, fecha_actualizacion, observacion_actualizacion) VALUES
  (351, 'EV-A-0000122', 'ACTUALIZACION', 11, '2026-12-05', '10:22:00', '11:36:00', NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 14 minutos', 'Se mantiene falla eléctrica en el HUB', NULL, NULL, NULL, NULL, NULL),
  (352, 'EV-A-0000123', 'ACTUALIZACION', 6, '2026-12-05', '10:23:00', '11:37:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 hora 14 minutos', 'Se mantiene falla eléctrica en el HUB', NULL, NULL, NULL, NULL, NULL),
  (353, 'EV-I-0000124', 'INICIO', 11, '2026-12-05', '12:45:00', NULL, NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', NULL, 'Falla eléctrica en el HUB', NULL, NULL, NULL, NULL, NULL),
  (354, 'EV-A-0000122', 'ACTUALIZACION', 11, '2026-12-05', '10:22:00', '12:51:00', NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 29 minutos', 'Se mantiene falla eléctrica en el HUB', NULL, NULL, NULL, NULL, NULL),
  (355, 'EV-A-0000123', 'ACTUALIZACION', 6, '2026-12-05', '10:23:00', '12:52:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 29 minutos', 'Se mantiene falla eléctrica en el HUB', NULL, NULL, NULL, NULL, NULL),
  (356, 'EV-F-0000124', 'FINALIZACION', 11, '2026-12-05', '12:45:00', '13:05:00', NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', '20 minutos', 'Se restablece falla eléctrica en el HUB', NULL, NULL, NULL, NULL, NULL),
  (357, 'EV-I-0000125', 'INICIO', 4, '2026-12-05', '13:26:00', NULL, NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla eléctrica en la zona del HUB', NULL, NULL, NULL, NULL, NULL),
  (358, 'EV-I-0000126', 'INICIO', 4, '2026-12-05', '13:28:00', NULL, NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla eléctrica en el HUB', NULL, NULL, NULL, NULL, NULL),
  (359, 'EV-I-0000127', 'INICIO', 4, '2026-12-05', '13:31:00', NULL, NULL, 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla eléctrica en la zona del HUB', NULL, NULL, NULL, NULL, NULL),
  (360, 'EV-I-0000127', 'INICIO', 1, '2026-12-05', '13:31:00', NULL, NULL, 4, 18, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla eléctrica en el HUB', NULL, NULL, NULL, NULL, NULL),
  (361, 'EV-I-0000128', 'INICIO', 4, '2026-12-05', '13:34:00', NULL, NULL, 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla eléctrica en el HUB', NULL, NULL, NULL, NULL, NULL),
  (362, 'EV-F-0000122', 'FINALIZACION', 1, '2026-12-05', '10:22:00', '13:35:00', NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 13 minutos', 'Se restablece afectación eléctrica', NULL, NULL, NULL, NULL, NULL),
  (363, 'EV-A-0000123', 'ACTUALIZACION', 1, '2026-12-05', '10:23:00', '13:39:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 16 minutos', 'Se mantiene falla eléctrica en el HUB', NULL, NULL, NULL, NULL, NULL),
  (364, 'EV-F-0000127', 'FINALIZACION', 4, '2026-12-05', '13:31:00', '13:41:00', NULL, 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '10 minutos', 'Se restableció el servicio eléctrico en el HUB', NULL, NULL, NULL, NULL, NULL),
  (365, 'EV-F-0000128', 'FINALIZACION', 4, '2026-12-05', '13:34:00', '13:48:00', NULL, 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '14 minutos', 'Se restableció el servicio eléctrico en el HUB', NULL, NULL, NULL, NULL, NULL),
  (366, 'EV-F-0000126', 'FINALIZACION', 1, '2026-12-05', '13:28:00', '13:51:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '23 minutos', 'Se restableció el servicio eléctrico en el HUB', NULL, NULL, NULL, NULL, NULL),
  (367, 'EV-A-0000123', 'ACTUALIZACION', 1, '2026-12-05', '10:23:00', '14:21:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 horas 58 minutos', 'Se mantiene falla eléctrica en el HUB', NULL, NULL, NULL, NULL, NULL),
  (368, 'EV-I-0000129', 'INICIO', 11, '2026-12-05', '15:03:00', NULL, NULL, 4, 18, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', NULL, 'Falla eléctrica en el HUB', NULL, NULL, NULL, NULL, NULL),
  (369, 'EV-A-0000123', 'ACTUALIZACION', 11, '2026-12-05', '10:23:00', '15:23:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '5 horas', 'Se mantiene falla eléctrica', NULL, NULL, NULL, NULL, NULL),
  (370, 'EV-F-0000129', 'FINALIZACION', 11, '2026-12-05', '15:03:00', '15:20:00', NULL, 4, 18, NULL, NULL, NULL, NULL, NULL, NULL, 'ST', '17 minutos', 'Se restablece servicio eléctrico', NULL, NULL, NULL, NULL, NULL),
  (371, 'EV-A-0000114', 'ACTUALIZACION', 11, '2026-12-04', '09:53:00', '15:35:00', NULL, 7, 10, NULL, '9', '4', 'Z3O9P4N22', '10.969235, -64.177909', NULL, NULL, '1 día 5 horas 42 minutos', 'Se mantiene degradación del servicio', NULL, NULL, NULL, NULL, NULL),
  (372, 'EV-A-0000103', 'ACTUALIZACION', 11, '2026-12-03', '10:27:00', '15:39:00', NULL, 6, 4, NULL, '1', '13', 'H4T1P13', '11.0035201242, -63.8615378703', 35, NULL, '2 días 5 horas 12 minutos', 'Se mantiene degradación del servicio', NULL, NULL, NULL, NULL, NULL),
  (373, 'EV-F-0000112', 'FINALIZACION', 5, '2026-12-04', '08:52:00', '15:39:00', NULL, 7, 4, NULL, '1', '13', 'H4T1P13N4', '11.0035201242, -63.8615378703', 5, 'WM7598', '1 día 6 horas 47 minutos', 'CIERRE AUTOMATICO POR CORRECCION DE DATOS', NULL, NULL, NULL, NULL, NULL),
  (374, 'EV-A-0000112', 'ACTUALIZACION', 4, '2026-12-04', '08:52:00', '15:45:00', NULL, 8, 4, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 día 6 horas 53 minutos', 'Caja con potencia degradada', NULL, NULL, NULL, NULL, NULL),
  (375, 'EV-A-0000123', 'ACTUALIZACION', 12, '2026-12-05', '10:23:00', '16:21:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '6 horas 02 minutos', 'Se mantiene afectación eléctrica.', NULL, NULL, NULL, NULL, NULL),
  (376, 'EV-F-0000123', 'FINALIZACION', 12, '2026-12-05', '10:23:00', '17:46:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '6 horas 23 minutos', 'Se restableció servicio electrico.', NULL, NULL, NULL, NULL, NULL),
  (377, 'EV-F-0000125', 'FINALIZACION', 4, '2026-12-05', '13:26:00', '17:47:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '4 horas 21 minutos', 'se restablecio servicio electrico', NULL, NULL, NULL, NULL, NULL),
  (378, 'EV-I-0000130', 'INICIO', 14, '2026-12-05', '18:26:00', NULL, NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Origen eléctrico', NULL, NULL, NULL, NULL, NULL),
  (379, 'EV-F-0000130', 'FINALIZACION', 14, '2026-12-05', '18:26:00', '18:27:00', NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 minuto', 'CIERRE AUTOMATICO POR CORRECCION DE DATOS', NULL, NULL, NULL, NULL, NULL),
  (380, 'EV-I-0000131', 'INICIO', 14, '2026-12-05', '18:17:00', NULL, NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Origen eléctrico', NULL, NULL, NULL, NULL, NULL),
  (381, 'EV-F-0000131', 'FINALIZACION', 14, '2026-12-05', '18:17:00', '18:30:00', NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '13 minutos', 'Se restablece', NULL, NULL, NULL, NULL, NULL),
  (382, 'EV-I-0000132', 'INICIO', 14, '2026-12-05', '19:27:00', NULL, NULL, 3, 28, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Origen eléctrico', NULL, NULL, NULL, NULL, NULL),
  (383, 'EV-I-0000133', 'INICIO', 12, '2026-12-06', '20:54:00', NULL, NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica.', NULL, NULL, NULL, NULL, NULL),
  (384, 'EV-F-0000133', 'FINALIZACION', 3, '2026-12-06', '20:54:00', '21:24:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '0 min', 'Se restableció falla eléctrica en el hub', NULL, NULL, NULL, NULL, NULL),
  (385, 'EV-F-0000132', 'FINALIZACION', 14, '2026-12-05', '19:27:00', '21:48:00', NULL, 3, 28, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 horas 21 minutos', 'Se restablece el servicio', NULL, NULL, NULL, NULL, NULL),
  (386, 'EV-I-0000134', 'INICIO', NULL, '2026-12-05', '23:26:00', NULL, NULL, 4, 19, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'PRUEBA 2', NULL, NULL, NULL, NULL, NULL),
  (387, 'EV-F-0000134', 'FINALIZACION', NULL, '2026-12-05', '23:26:00', '23:34:00', NULL, 4, 19, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '8 min', 'FP', NULL, NULL, NULL, NULL, NULL),
  (388, 'EV-I-0000135', 'INICIO', 10, '2026-12-06', '08:50:00', NULL, NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Laborando bajo respaldo de batería.', NULL, NULL, NULL, NULL, NULL),
  (389, 'EV-I-0000135', 'INICIO', 10, '2026-12-06', '08:50:00', NULL, NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Laborando bajo respaldo de batería.', NULL, NULL, NULL, NULL, NULL),
  (390, 'EV-A-0000135', 'ACTUALIZACION', 10, '2026-12-06', '08:50:00', '09:52:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 2 min', 'Continúa sin servicio eléctrico.', NULL, NULL, NULL, NULL, NULL),
  (391, 'EV-F-0000135', 'FINALIZACION', 10, '2026-12-06', '08:50:00', '10:29:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 39 min', 'Se restablece servicio en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (392, 'EV-F-0000135', 'FINALIZACION', 10, '2026-12-06', '08:50:00', '10:29:00', NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 39 min', 'Se restablece servicio en el HUB.', NULL, NULL, NULL, NULL, NULL),
  (393, 'EV-F-0000136', 'FINALIZACION', 5, '2026-12-06', '09:51:00', '14:28:00', NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '4 h 37 min', 'Soporte NOC: Se restablece el servicio eléctrico.', NULL, NULL, NULL, NULL, NULL),
  (394, 'EV-I-0000137', 'INICIO', 10, '2026-12-06', '14:49:00', NULL, NULL, 4, 18, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Laborando bajo respaldo de batería.', NULL, NULL, NULL, NULL, NULL),
  (395, 'EV-A-0000137', 'ACTUALIZACION', 10, '2026-12-06', '14:49:00', '16:26:00', NULL, 4, 18, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 37 min', 'Se restableció el servicio electrico en el hub', NULL, NULL, NULL, NULL, NULL),
  (396, 'EV-F-0000137', 'FINALIZACION', 10, '2026-12-06', '14:49:00', '22:32:00', NULL, 4, 18, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '7 h 43 min', 'origen electrico', NULL, NULL, NULL, NULL, NULL),
  (397, 'EV-I-0000138', 'INICIO', 1, '2026-12-07', '08:19:00', NULL, NULL, 3, 29, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica', NULL, NULL, NULL, NULL, NULL),
  (398, 'EV-F-0000121', 'FINALIZACION', 1, '2026-12-05', '08:00:00', '08:30:00', NULL, 5, 5, NULL, '1', '8', 'H3T1P7N5, H3T1P7N6', '10.936884974898712, -63.89750605462823, 10.937713936037836, -63.89809889992028', 2, 'WM6714, WM14809', '48 h 30 min', 'Visita realizada al abonado: 
WM013978 - 10201432 - EDMUNDO JOSE CARREnO VILLARROEL
Visita pendiente: 
WM015201 - 19896881 - ALVYS JOSE MARCANO MARIN', NULL, NULL, NULL, NULL, NULL),
  (399, 'EV-A-0000114', 'ACTUALIZACION', 11, '2026-12-04', '09:53:00', '08:36:00', NULL, 7, 10, NULL, '9', '4', 'Z3O9P4N22', '10.969235, -64.177909', NULL, NULL, '70 h 43 min', 'Se mantienen trabajos de actualización de migración de caja NAP por parte de Operaciones', NULL, NULL, NULL, NULL, NULL),
  (400, 'EV-F-0000139', 'FINALIZACION', 4, '2026-12-07', '12:40:00', '13:00:00', NULL, 4, 13, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '20 min', 'Flujo electico restablecido en el HUB', NULL, NULL, NULL, NULL, NULL);

INSERT INTO registros (id, id_evento, estado, analista_id, fecha_inicio, hora_inicio, hora_accion, fecha_accion, tipo_falla_id, equipo_id, origen, tarjeta, pon, caja_nap, coordenadas, usuarios, ticket, tiempo_afectacion, observacion, acciones, created_at, client_uid, fecha_actualizacion, observacion_actualizacion) VALUES
  (401, 'EV-F-0000138', 'FINALIZACION', 1, '2026-12-07', '08:19:00', '15:04:00', NULL, 3, 29, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '6 h 45 min', 'Se solvento falla eléctrica en el sectorial', NULL, NULL, NULL, NULL, NULL),
  (402, 'EV-I-0000140', 'INICIO', 4, '2026-12-07', '15:48:00', NULL, NULL, NULL, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla eléctrica en el Nodo Riomar', NULL, NULL, NULL, NULL, NULL),
  (403, 'EV-F-0000141', 'FINALIZACION', 8, '2026-12-07', '12:58:00', '19:48:00', NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '6 hora(s) 50 minuto(s)', '_Servicio restablecido. _', NULL, NULL, NULL, NULL, NULL),
  (404, 'EV-F-0000140', 'FINALIZACION', 4, '2026-12-07', '15:48:00', '22:50:00', NULL, NULL, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '7 h 2 min', 'Origen eléctrico', NULL, NULL, NULL, NULL, NULL),
  (405, 'EV-I-0000142', 'INICIO', NULL, '2026-12-08', '08:00:00', NULL, NULL, 1, 7, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'se visualiza reinicio de OLT. Servicios operativos, bajo monitoreo', NULL, NULL, NULL, NULL, NULL),
  (406, 'EV-F-0000142', 'FINALIZACION', NULL, '2026-12-08', '08:00:00', '08:18:00', NULL, 1, 7, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '18 min', 'Se registro reinicio de OLT. servicios operativos.', NULL, NULL, NULL, NULL, NULL),
  (407, 'EV-I-0000143', 'INICIO', 4, '2026-12-11', '12:05:00', NULL, NULL, 2, 13, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Prueba', NULL, '2026-12-11 12:05:55', 'fe54cb2c-4b44-4f68-9256-da0a404cf0f5', NULL, NULL),
  (408, 'EV-F-0000143', 'FINALIZACION', 4, '2026-12-11', '12:05:00', '12:06:00', '2026-12-11', 2, 13, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 min', 'Prueba', NULL, '2026-12-11 12:06:17', 'dc191b78-eacf-40c9-8eaa-77b8516df8da', '2026-12-11 12:06:00', 'Prueba'),
  (409, 'EV-I-0000144', 'INICIO', 4, '2026-12-11', '12:07:00', NULL, NULL, 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta falla eléctrica en la zona del HUB', NULL, '2026-12-11 12:49:38', '4a5acebf-5b6b-4516-9951-4c54bc9dfa45', NULL, NULL),
  (410, 'EV-A-0000144', 'ACTUALIZACION', 4, '2026-12-11', '12:07:00', '14:31:00', '2026-12-11', 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 h 24 min', 'Se presenta falla eléctrica en la zona del HUB', NULL, '2026-12-11 14:32:38', '548d5384-f53f-49f3-8bd9-0711b2b10bfb', '2026-12-11 14:31:00', 'Se presenta falla eléctrica en la zona del HUB'),
  (411, 'EV-A-0000144', 'ACTUALIZACION', 4, '2026-12-11', '12:07:00', '16:05:00', '2026-12-11', 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 h 58 min', 'Se presenta falla eléctrica en la zona del HUB', NULL, '2026-12-11 16:07:21', 'c41af450-afb9-409d-a14e-942c9763b5ee', '2026-12-11 16:05:00', 'Se presenta falla eléctrica en la zona del HUB

Continua la afectación eléctrica en el HUB'),
  (412, 'EV-A-0000112', 'ACTUALIZACION', 4, '2026-12-04', '08:52:00', '16:36:00', '2026-12-11', 8, 4, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '175 hora(s) 44 minuto(s)', 'Caja con potencia degradada', NULL, '2026-12-11 16:42:28', '718b73f0-a295-4159-a109-b00cfb92101f', '2026-12-11 16:36:00', 'Caja con potencia degradada'),
  (413, 'EV-A-0000145', 'ACTUALIZACION', 14, '2026-12-09', '19:30:00', '16:45:00', '2026-12-11', 8, 40, NULL, NULL, NULL, 'Z3O2P4N15 | NAP 5 Francisco de Miranda', '10.9559185769, -63.94626397', 7, 'WM18041', '45 hora(s) 15 minuto(s)', 'Se mantiene avería en la caja Z3O2P4N15 Francisco de Miranda', NULL, '2026-12-11 16:47:32', 'e9a584bc-535b-4794-b91f-eb042350a5c7', '2026-12-11 16:45:00', 'Se mantiene avería en la caja Z3O2P4N15 Francisco de Miranda'),
  (414, 'EV-A-0000103', 'ACTUALIZACION', 11, '2026-12-03', '10:27:00', '16:55:00', '2026-12-11', 6, 4, NULL, '1', '13', 'H4T1P13', '11.0035201242, -63.8615378703', 35, NULL, '198 hora(s) 28 minuto(s)', 'Se mantiene incidencia', NULL, '2026-12-11 16:57:19', 'ba37c618-9aee-46e4-9b85-caa16d74dc83', '2026-12-11 16:55:00', 'Se mantiene incidencia'),
  (415, 'EV-I-0000146', 'INICIO', 12, '2026-12-11', '14:32:00', NULL, NULL, 8, 3, NULL, '2', '3', 'H2T2P3N8, H2T2P3N1, H2T2P3N4, H2T2P3N5, H2T2P3N8', NULL, NULL, 'WM18994', NULL, 'Potencia degradada en la zona de Antolin del campo Aricagua, afectando a los abonados de la tarjeta 2 PON 3', NULL, '2026-12-11 17:00:25', '2262ac7c-9c16-4500-9dc9-61b6a8b27b36', NULL, NULL),
  (416, 'EV-A-0000144', 'ACTUALIZACION', 10, '2026-12-11', '12:07:00', '17:09:00', '2026-12-11', 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '5 h 2 min', 'Se presenta falla eléctrica en la zona del HUB', NULL, '2026-12-11 17:09:47', 'ad75917d-cb8b-446c-af89-8b4de614b5a5', '2026-12-11 17:09:00', 'Se presenta falla eléctrica en la zona del HUB

Continua la afectación eléctrica en el HUB

Persiste afectación en el HUB.'),
  (417, 'EV-F-0000144', 'FINALIZACION', 10, '2026-12-11', '12:07:00', '17:41:00', '2026-12-11', 4, 21, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '5 h 34 min', 'Se presenta falla eléctrica en la zona del HUB', NULL, '2026-12-11 17:41:49', '8521c239-e5e3-4bc6-a6e4-3e180663896b', '2026-12-11 17:41:00', 'Se presenta falla eléctrica en la zona del HUB

Continua la afectación eléctrica en el HUB

Persiste afectación en el HUB.

Se restablece servicio eléctrico en el HUB.'),
  (418, 'EV-I-0000147', 'INICIO', 14, '2026-12-11', '18:16:00', NULL, NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Origen eléctrico', NULL, '2026-12-11 18:29:51', '547e65d8-82de-40f7-99b7-0961f323289c', NULL, NULL),
  (419, 'EV-A-0000147', 'ACTUALIZACION', 14, '2026-12-11', '18:16:00', '19:34:00', '2026-12-11', 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 18 min', 'Origen eléctrico', NULL, '2026-12-11 19:34:39', 'ffe9bf2a-9b55-40b3-ad62-00e1095001d3', '2026-12-11 19:34:00', 'Persiste falla eléctrica en el HUB.'),
  (420, 'EV-A-0000147', 'ACTUALIZACION', 10, '2026-12-11', '18:16:00', '20:28:00', '2026-12-11', 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 h 12 min', 'Origen eléctrico', NULL, '2026-12-11 20:29:16', '2f871d73-89eb-4c06-8c85-c3004b5acbcc', '2026-12-11 20:28:00', 'Persiste falla eléctrica en el HUB.

Persiste afectación en el HUB.'),
  (421, 'EV-A-0000147', 'ACTUALIZACION', 10, '2026-12-11', '18:16:00', '21:21:00', '2026-12-11', 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 h 5 min', 'Origen eléctrico', NULL, '2026-12-11 21:21:36', 'b7b618d4-54c6-4269-a42b-9e9189b11aab', '2026-12-11 21:21:00', 'Persiste falla eléctrica en el HUB.

Persiste afectación en el HUB.

Persiste afectación en el HUB.'),
  (422, 'EV-A-0000147', 'ACTUALIZACION', 14, '2026-12-11', '18:16:00', '22:24:00', '2026-12-11', 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '4 h 8 min', 'Origen eléctrico', NULL, '2026-12-11 22:24:47', '0dcb727e-3cce-4fe5-a039-7975ae53c686', '2026-12-11 22:24:00', 'Persiste falla eléctrica en el HUB.

Persiste afectación en el HUB.

Persiste afectación en el HUB.

Persiste afectación'),
  (423, 'EV-A-0000147', 'ACTUALIZACION', 14, '2026-12-11', '18:16:00', '23:28:00', '2026-12-11', 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '5 h 12 min', 'Origen eléctrico', NULL, '2026-12-11 23:28:54', 'f0726409-0bcc-4d8e-a4ee-5a61adfcded7', '2026-12-11 23:28:00', 'Persiste falla eléctrica en el HUB.

Persiste afectación en el HUB.

Persiste afectación en el HUB.

Persiste afectación

Persiste afectación en el HUB.'),
  (424, 'EV-F-0000147', 'FINALIZACION', 14, '2026-12-11', '18:16:00', '00:01:00', '2026-12-12', 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '5 h 45 min', 'Origen eléctrico', NULL, '2026-12-12 08:18:17', '1243335b-36bc-4767-a697-9c9e4311a9f7', '2026-12-12 00:01:00', 'Persiste falla eléctrica en el HUB.

Persiste afectación en el HUB.

Persiste afectación en el HUB.

Persiste afectación

Persiste afectación en el HUB.

Se restableció afectacion electrica'),
  (425, 'EV-I-0000148', 'INICIO', 12, '2026-12-12', '09:55:00', NULL, NULL, 3, 26, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-12 10:10:21', 'a09f55b7-14a7-435b-b17b-41eed360a6b3', NULL, NULL),
  (426, 'EV-F-0000148', 'FINALIZACION', 12, '2026-12-12', '09:55:00', '11:05:00', '2026-12-12', 3, 26, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 10 min', 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-12 11:05:41', '69e9ff4d-c6ea-4ce0-9f36-273023ea97d2', '2026-12-12 11:05:00', 'Se restableció la energía eléctrica en el sectorial'),
  (427, 'EV-I-0000149', 'INICIO', 12, '2026-12-12', '12:00:00', NULL, NULL, 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 12:11:44', 'dc73e9dc-30f5-402b-b404-79063074bffd', NULL, NULL),
  (428, 'EV-A-0000149', 'ACTUALIZACION', 12, '2026-12-12', '12:00:00', '13:23:00', '2026-12-12', 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 23 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 13:23:52', '83abdc26-d330-4e1e-b2e8-3ce4465e4c81', '2026-12-12 13:23:00', 'Continúa la afectación eléctrica en el HUB'),
  (429, 'EV-I-0000150', 'INICIO', 12, '2026-12-12', '14:00:00', NULL, NULL, 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 14:18:36', '388f7473-7cd1-4d8b-90f6-fefd08b43147', NULL, NULL),
  (430, 'EV-I-0000151', 'INICIO', 12, '2026-12-12', '14:06:00', NULL, NULL, 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 14:19:59', 'a6924c1d-1c18-4a1a-b6f2-0ee7548711c8', NULL, NULL),
  (431, 'EV-F-0000149', 'FINALIZACION', 12, '2026-12-12', '12:00:00', '14:05:00', '2026-12-12', 4, 14, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 h 5 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 14:21:22', '31146242-f576-4c35-8d87-3918c2f0a9a5', '2026-12-12 14:05:00', 'Continúa la afectación eléctrica en el HUB

Se restableció la energía eléctrica en el HUB'),
  (432, 'EV-F-0000151', 'FINALIZACION', 12, '2026-12-12', '14:06:00', '15:18:00', '2026-12-12', 4, 17, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 12 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 15:26:17', '37a6011b-1b27-4eea-984f-475274eccbb1', '2026-12-12 15:18:00', 'Se restableció la energía eléctrica en el HUB'),
  (433, 'EV-A-0000150', 'ACTUALIZACION', 12, '2026-12-12', '14:00:00', '15:27:00', '2026-12-12', 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 27 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 15:27:47', 'b7f21b79-13c5-4e6f-8008-2b7570d55fb0', '2026-12-12 15:27:00', 'Continúa la afectación eléctrica en el HUB'),
  (434, 'EV-A-0000150', 'ACTUALIZACION', 12, '2026-12-12', '14:00:00', '15:42:00', '2026-12-12', 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 42 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 15:42:04', 'ac2e0034-6256-4524-a9bb-6706dcada5cc', '2026-12-12 15:42:00', 'Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB'),
  (435, 'EV-A-0000150', 'ACTUALIZACION', 12, '2026-12-12', '14:00:00', '15:54:00', '2026-12-12', 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 54 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 15:55:36', '55d9c8fa-7885-46b7-9138-a11ed767be9e', '2026-12-12 15:54:00', 'Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB'),
  (436, 'EV-A-0000150', 'ACTUALIZACION', 12, '2026-12-12', '14:00:00', '15:56:00', '2026-12-12', 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 56 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 15:56:08', '9804826e-2d09-48b2-b8c2-1bc1d68cd4be', '2026-12-12 15:56:00', 'Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB'),
  (437, 'EV-A-0000150', 'ACTUALIZACION', 7, '2026-12-12', '14:00:00', '16:49:00', '2026-12-12', 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 h 49 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 16:49:38', '1474bd11-9cb7-4133-b732-cbf154b8afe6', '2026-12-12 16:49:00', 'Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB'),
  (438, 'EV-F-0000150', 'FINALIZACION', 10, '2026-12-12', '14:00:00', '17:00:00', '2026-12-12', 4, 22, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 h 0 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-12 17:01:23', 'b03cc9f7-560f-4adb-aa9f-387e6456bd24', '2026-12-12 17:00:00', 'Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Se restableció la energía eléctrica en el HUB.'),
  (439, 'EV-F-0000112', 'FINALIZACION', 14, '2026-12-04', '08:52:00', '17:39:00', '2026-12-12', 8, 4, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '200 h 47 min', 'Caja con potencia degradada', NULL, '2026-12-12 17:41:06', '6deaf86f-5cf4-435e-b3b2-40c5e77a09e5', '2026-12-12 17:39:00', 'Caja con potencia degradada

Ticket sin detalles, se finaliza como prueba'),
  (440, 'EV-F-0000145', 'FINALIZACION', 14, '2026-12-09', '19:30:00', '22:30:00', '2026-12-11', 8, 40, NULL, NULL, NULL, 'Z3O2P4N15 | NAP 5 Francisco de Miranda', '10.9559185769, -63.94626397', 7, 'WM18041', '51 h 0 min', 'Se mantiene avería en la caja Z3O2P4N15 Francisco de Miranda', NULL, '2026-12-12 22:31:57', 'b9ae025b-0126-450c-b959-e1518be7f342', '2026-12-11 22:30:00', 'Se mantiene avería en la caja Z3O2P4N15 Francisco de Miranda

Fusión'),
  (441, 'EV-A-0000103', 'ACTUALIZACION', 11, '2026-12-03', '10:27:00', '23:35:00', '2026-12-12', 6, 4, NULL, '1', '13', 'H4T1P13', '11.0035201242, -63.8615378703', 35, NULL, '229 h 8 min', 'Se mantiene incidencia', NULL, '2026-12-12 23:36:20', '3daf20b5-f403-4268-a1f9-ef6ec7308d8a', '2026-12-12 23:35:00', 'Se mantiene incidencia

_Se mantiene fallas en el servicio de los siguientes abonados por degradación en potencia óptica de la caja H4T1P13N4
Coordenada: 11.0035201242, -63.8615378703
WM000722 - 14010733 - BERKYS TRINIDAD ROJAS
WM002431 - 18399096 - JOSE ALEJANDRO CARREnO
WM008680 - 30008609 - RAFAEL ALEJANDRO SERRA MUNDARAIN
WM010783 - 27547241 - DIOSMARIS DEL VALLE ASTUDILLO PATInO_'),
  (442, 'EV-I-0000152', 'INICIO', 9, '2026-12-13', '05:10:00', NULL, NULL, 4, 18, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-13 08:17:33', 'ba2e2e46-7f1d-41be-9979-c83083a07f1b', NULL, NULL),
  (443, 'EV-I-0000153', 'INICIO', 9, '2026-12-13', '05:10:00', NULL, NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 08:19:01', '9e8da388-1702-44b8-beb7-cee04e3ccc29', NULL, NULL),
  (444, 'EV-I-0000154', 'INICIO', 9, '2026-12-13', '05:10:00', NULL, NULL, 3, 27, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 08:20:27', 'fa7b1d6e-c3ab-4c01-8f75-3b9c108bf1fd', NULL, NULL),
  (445, 'EV-I-0000155', 'INICIO', 12, '2026-12-13', '05:10:00', NULL, NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 08:20:50', '90e5cbf6-ef53-46d7-bc76-42367383b854', NULL, NULL),
  (446, 'EV-F-0000155', 'FINALIZACION', 12, '2026-12-13', '05:10:00', '08:21:00', '2026-12-13', 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 h 11 min', 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 08:21:16', '58fb2d35-e395-4be7-91ce-581e169d2701', '2026-12-13 08:21:00', 'Se restableció la energía eléctrica en el sectorial'),
  (447, 'EV-F-0000152', 'FINALIZACION', 9, '2026-12-13', '05:10:00', '08:20:00', '2026-12-13', 4, 18, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 h 10 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-13 08:21:18', 'b8cc5f2e-b331-4072-b99f-f3896eef07aa', '2026-12-13 08:20:00', 'Se restableció la energía eléctrica en el HUB'),
  (448, 'EV-F-0000153', 'FINALIZACION', 12, '2026-12-13', '05:10:00', '08:33:00', '2026-12-13', 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 h 23 min', 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 08:39:01', '4dfa5d7d-722c-4312-ac53-296eb69086f7', '2026-12-13 08:33:00', 'Se restableció la energía eléctrica en el sectorial'),
  (449, 'EV-F-0000154', 'FINALIZACION', 12, '2026-12-13', '05:10:00', '08:32:00', '2026-12-13', 3, 27, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 h 22 min', 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 08:40:01', 'd452635b-382b-4dee-993c-c2d013c7fb15', '2026-12-13 08:32:00', 'Se restableció la energía eléctrica en el sectorial'),
  (450, 'EV-I-0000156', 'INICIO', 4, '2026-12-13', '11:50:00', NULL, NULL, 1, 52, NULL, NULL, NULL, NULL, NULL, 1196, NULL, NULL, 'Se observa reinicio de las OLT´s de Boca de Rio, se están validando los servicios asociados', NULL, '2026-12-13 11:57:22', '21ea51e1-b5b4-41ea-836f-0f2943c5f885', NULL, NULL);

INSERT INTO registros (id, id_evento, estado, analista_id, fecha_inicio, hora_inicio, hora_accion, fecha_accion, tipo_falla_id, equipo_id, origen, tarjeta, pon, caja_nap, coordenadas, usuarios, ticket, tiempo_afectacion, observacion, acciones, created_at, client_uid, fecha_actualizacion, observacion_actualizacion) VALUES
  (451, 'EV-I-0000157', 'INICIO', 9, '2026-12-13', '11:55:00', NULL, NULL, 4, 24, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el HUB
Laborando bajo respaldo de bateria', NULL, '2026-12-13 12:04:35', '8b13cac7-a5a8-4936-bd1b-6873440df7f4', NULL, NULL),
  (452, 'EV-A-0000157', 'ACTUALIZACION', 9, '2026-12-13', '11:55:00', '13:12:00', '2026-12-13', 4, 24, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 17 min', 'Se presenta afectación eléctrica en el HUB
Laborando bajo respaldo de bateria', NULL, '2026-12-13 13:12:45', '888141be-7a8b-4428-bd5d-c9d598d8529e', '2026-12-13 13:12:00', 'Continúa la afectación eléctrica en el HUB'),
  (453, 'EV-I-0000158', 'INICIO', 12, '2026-12-13', '12:35:00', NULL, NULL, 3, 26, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 13:51:09', 'a30edecb-9493-4bc0-912e-138d978bc9e7', NULL, NULL),
  (454, 'EV-F-0000157', 'FINALIZACION', 4, '2026-12-13', '11:55:00', '15:02:00', '2026-12-13', 4, 24, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 h 7 min', 'Se presenta afectación eléctrica en el HUB
Laborando bajo respaldo de bateria', NULL, '2026-12-13 15:02:29', 'c0725271-eb62-445f-8744-cd39aa8a6d4d', '2026-12-13 15:02:00', 'Continúa la afectación eléctrica en el HUB

Se restableció la energía eléctrica en el HUB'),
  (455, 'EV-F-0000156', 'FINALIZACION', 9, '2026-12-13', '11:50:00', '11:55:00', '2026-12-13', 1, 52, NULL, NULL, NULL, NULL, NULL, 1196, NULL, '5 min', 'Se observa reinicio de las OLT´s de Boca de Rio, se están validando los servicios asociados', NULL, '2026-12-13 15:12:48', '048006f8-4c08-4005-8589-4e4c9a858346', '2026-12-13 11:55:00', 'reinicio'),
  (456, 'EV-I-0000159', 'INICIO', 4, '2026-12-13', '15:21:00', NULL, NULL, 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 15:23:23', 'a3117faf-4ba6-4465-a9fc-536a1fbebfc0', NULL, NULL),
  (457, 'EV-F-0000159', 'FINALIZACION', 4, '2026-12-13', '15:21:00', '15:34:00', '2026-12-13', 3, 30, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '13 min', 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 15:34:21', 'cefc36c0-deed-4e9a-b17b-14f80bbf7808', '2026-12-13 15:34:00', 'Se restableció la energía eléctrica en el sectorial'),
  (458, 'EV-F-0000158', 'FINALIZACION', 7, '2026-12-13', '12:35:00', '16:25:00', '2026-12-13', 3, 26, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 h 50 min', 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 16:25:53', 'b4e18499-a253-4860-969d-a1e8857bbf24', '2026-12-13 16:25:00', 'Se restableció la energía eléctrica en el sectorial'),
  (459, 'EV-I-0000160', 'INICIO', 7, '2026-12-13', '16:26:00', NULL, NULL, 3, 29, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 16:27:07', '72959b2a-1b1f-4411-b36c-554ae01d4ec2', NULL, NULL),
  (460, 'EV-I-0000161', 'INICIO', 8, '2026-12-13', '17:41:00', NULL, NULL, 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-13 17:41:48', '1af07105-e7ea-4d4d-9827-1ab6aed29a51', NULL, NULL),
  (461, 'EV-A-0000161', 'ACTUALIZACION', 10, '2026-12-13', '17:41:00', '18:43:00', '2026-12-13', 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 h 2 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-13 18:43:23', '5bc6cf0d-56d1-440d-abac-b9873a53668b', '2026-12-13 18:43:00', 'Continúa la afectación eléctrica en el HUB'),
  (462, 'EV-F-0000160', 'FINALIZACION', 8, '2026-12-13', '16:26:00', '19:29:00', '2026-12-13', 3, 29, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 h 3 min', 'Se presenta afectación eléctrica en el sectorial', NULL, '2026-12-13 19:29:37', 'c2eb1557-c409-44b5-90dc-20935eff64c6', '2026-12-13 19:29:00', 'Se restableció la energía eléctrica en el sectorial'),
  (463, 'EV-A-0000161', 'ACTUALIZACION', 8, '2026-12-13', '17:41:00', '20:03:00', '2026-12-13', 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2 h 22 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-13 20:03:09', 'e01949c6-e507-4538-a6a8-ef4089502203', '2026-12-13 20:03:00', 'Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB'),
  (464, 'EV-A-0000161', 'ACTUALIZACION', 8, '2026-12-13', '17:41:00', '20:45:00', '2026-12-13', 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '3 h 4 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-13 20:45:56', '03c8a67b-5e9b-4912-9cb3-b6faf1c391a7', '2026-12-13 20:45:00', 'Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB'),
  (465, 'EV-A-0000161', 'ACTUALIZACION', 10, '2026-12-13', '17:41:00', '21:48:00', '2026-12-13', 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '4 h 7 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-13 21:48:15', '5b1cf4d6-198d-4f4e-99cc-c666f3620da7', '2026-12-13 21:48:00', 'Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB'),
  (466, 'EV-A-0000161', 'ACTUALIZACION', 10, '2026-12-13', '17:41:00', '22:42:00', '2026-12-13', 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '5 h 1 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-13 22:42:50', 'c4005624-7723-4e71-b92b-9e1c58ce3d74', '2026-12-13 22:42:00', 'Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB'),
  (467, 'EV-F-0000161', 'FINALIZACION', 10, '2026-12-13', '17:41:00', '23:00:00', '2026-12-13', 4, 16, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '5 h 19 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-13 23:08:22', 'a0d277b7-fedf-41d2-b7fa-00e462b8a677', '2026-12-13 23:00:00', 'Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Continúa la afectación eléctrica en el HUB

Se restableció la energía eléctrica en el HUB'),
  (468, 'EV-I-0000162', 'INICIO', 10, '2026-12-14', '00:02:00', NULL, NULL, 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-14 00:02:49', '80c02373-d9db-4566-97dc-810b7de698a2', NULL, NULL),
  (469, 'EV-F-0000162', 'FINALIZACION', 10, '2026-12-14', '00:02:00', '00:03:00', '2026-12-14', 4, 15, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '1 min', 'Se presenta afectación eléctrica en el HUB', NULL, '2026-12-14 00:03:39', 'ded557e7-03ce-476b-be2f-75d95d06e239', '2026-12-14 00:03:00', 'Se restableció la energía eléctrica en el HUB'),
  (470, 'EV-I-0000163', 'INICIO', NULL, '2026-12-14', '10:43:00', NULL, NULL, 1, 7, NULL, NULL, NULL, NULL, NULL, 320, NULL, NULL, 'Se presenta evento en el HUB La Isleta. OLT en estado OFFLINE.', NULL, '2026-12-14 10:45:21', '7d062292-d13d-4591-a727-c2724ef8b5fb', NULL, NULL),
  (471, 'EV-I-0000164', 'INICIO', 9, '2026-12-14', '11:02:00', NULL, NULL, 3, 28, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'Afectación eléctrica en el sectorial', NULL, '2026-12-14 11:06:40', '3c8c17cd-4ef7-4313-8f39-6ab402f0dc7e', NULL, NULL);

-- Actualización de secuencia correlativa al máximo EV combinado
INSERT INTO correlativo_secuencia (id, last_corr) VALUES (1, 164)
  ON CONFLICT(id) DO UPDATE SET last_corr = excluded.last_corr;
