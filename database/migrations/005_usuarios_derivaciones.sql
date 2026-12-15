-- Migración 005: tablas usuarios y derivaciones para portal de técnicos y remisiones
-- Compatible con MariaDB 10.4+ (XAMPP) y MySQL 8.0+

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS `usuarios` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `nombre` varchar(150) NOT NULL,
  `rol` enum('superadmin','admin','analista','tecnico') NOT NULL,
  `area` varchar(100) DEFAULT NULL,
  `clave_hash` char(64) NOT NULL,
  `activo` tinyint(1) NOT NULL DEFAULT 1,
  `created_at` datetime NOT NULL DEFAULT current_timestamp(),
  `updated_at` datetime NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_usuarios_clave_hash` (`clave_hash`),
  KEY `idx_usuarios_rol_activo` (`rol`, `activo`),
  KEY `idx_usuarios_area` (`area`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `usuarios` (`nombre`, `rol`, `area`, `clave_hash`, `activo`) VALUES
  ('Superadmin', 'superadmin', NULL, 'd9aafc7650c588f489df88b94873adbeec5bf89d73da18b3c43ff37f8ee7ea8b', 1),
  ('Administrador', 'admin', NULL, '92808e56f8bfa5800cab1959b3cc3decb3dc200bc29f8e720a5ed7951669a8e5', 1),
  ('Analista NOC', 'analista', NULL, '8eb6ea41709bd8341b830146565ca507257218a515369c136334dd8c8e933433', 1);

CREATE TABLE IF NOT EXISTS `derivaciones` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `registro_id` int(11) NOT NULL,
  `correlativo` varchar(50) DEFAULT NULL,
  `tecnico_usuario_id` int(11) DEFAULT NULL,
  `observacion_derivacion` text DEFAULT NULL,
  `fecha_derivacion` datetime DEFAULT current_timestamp(),
  `area_derivada` varchar(100) DEFAULT NULL,
  `remitido_por` varchar(150) DEFAULT NULL,
  `estado` enum('PENDIENTE','EN_PROCESO','RESUELTO') NOT NULL DEFAULT 'PENDIENTE',
  `registro_area_derivada` varchar(100) DEFAULT NULL,
  `observacion_area` text DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_derivaciones_correlativo` (`correlativo`),
  KEY `idx_derivaciones_registro_id` (`registro_id`),
  KEY `idx_derivaciones_tecnico_estado` (`tecnico_usuario_id`, `estado`),
  KEY `idx_derivaciones_area_estado` (`area_derivada`, `estado`),
  KEY `idx_derivaciones_fecha` (`fecha_derivacion`),
  CONSTRAINT `fk_derivaciones_registro`
    FOREIGN KEY (`registro_id`) REFERENCES `registros` (`id`)
    ON DELETE CASCADE
    ON UPDATE CASCADE,
  CONSTRAINT `fk_derivaciones_tecnico_usuario`
    FOREIGN KEY (`tecnico_usuario_id`) REFERENCES `usuarios` (`id`)
    ON DELETE SET NULL
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
