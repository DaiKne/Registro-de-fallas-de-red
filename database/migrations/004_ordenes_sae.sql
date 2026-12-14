-- Migración 004: tabla ordenes_sae y seguimiento automático de 30 minutos
-- Compatible con MariaDB 10.4+ (XAMPP) y MySQL 8.0+

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS `ordenes_sae` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `descripcion` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL CHECK (json_valid(`descripcion`)),
  `analista_id` int(11) DEFAULT NULL,
  `fecha_registro` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `fk_ordenes_sae_analista` (`analista_id`),
  CONSTRAINT `fk_ordenes_sae_analista`
    FOREIGN KEY (`analista_id`) REFERENCES `analistas` (`id`)
    ON DELETE SET NULL
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `ordenes_sae_seguimiento` (
  `id_orden` varchar(64) NOT NULL,
  `nro_orden` varchar(64) NOT NULL DEFAULT '',
  `first_seen_at` datetime NOT NULL,
  `watch_until` datetime NOT NULL,
  `status` varchar(20) NOT NULL DEFAULT 'TRACKING',
  `last_checked_at` datetime DEFAULT NULL,
  `resolved_at` datetime DEFAULT NULL,
  `ordenes_sae_id` int(11) DEFAULT NULL,
  `order_snapshot_json` longtext NOT NULL,
  PRIMARY KEY (`id_orden`),
  KEY `idx_ordenes_sae_seg_status_watch` (`status`, `watch_until`),
  KEY `fk_ordenes_sae_seg_orden` (`ordenes_sae_id`),
  CONSTRAINT `fk_ordenes_sae_seg_orden`
    FOREIGN KEY (`ordenes_sae_id`) REFERENCES `ordenes_sae` (`id`)
    ON DELETE SET NULL
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
