-- Migración 007: auditoría de usuario receptor y hora de comentario en derivaciones + tabla notificaciones
-- Compatible con MariaDB 10.4+ (XAMPP) y MySQL 8.0+

SET NAMES utf8mb4;

ALTER TABLE `derivaciones`
  ADD COLUMN `recibido_por_usuario_id` int(11) DEFAULT NULL AFTER `recibido_at`,
  ADD COLUMN `recibido_por_nombre` varchar(150) DEFAULT NULL AFTER `recibido_por_usuario_id`,
  ADD COLUMN `comentario_at` datetime DEFAULT NULL AFTER `observacion_area`,
  ADD COLUMN `comentario_por_usuario_id` int(11) DEFAULT NULL AFTER `comentario_at`,
  ADD COLUMN `comentario_por_nombre` varchar(150) DEFAULT NULL AFTER `comentario_por_usuario_id`,
  ADD KEY `fk_derivaciones_recibido_por` (`recibido_por_usuario_id`),
  ADD KEY `fk_derivaciones_comentario_por` (`comentario_por_usuario_id`),
  ADD CONSTRAINT `fk_derivaciones_recibido_por`
    FOREIGN KEY (`recibido_por_usuario_id`) REFERENCES `usuarios` (`id`)
    ON DELETE SET NULL
    ON UPDATE CASCADE,
  ADD CONSTRAINT `fk_derivaciones_comentario_por`
    FOREIGN KEY (`comentario_por_usuario_id`) REFERENCES `usuarios` (`id`)
    ON DELETE SET NULL
    ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS `notificaciones` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `tipo` varchar(64) NOT NULL,
  `categoria` varchar(40) NOT NULL DEFAULT 'operaciones',
  `destino_rol` varchar(20) NOT NULL DEFAULT 'noc',
  `titulo` varchar(255) NOT NULL,
  `mensaje` text NOT NULL,
  `actor_usuario_id` int(11) DEFAULT NULL,
  `actor_nombre` varchar(150) DEFAULT NULL,
  `derivacion_id` int(11) DEFAULT NULL,
  `correlativo` varchar(50) DEFAULT NULL,
  `payload_json` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL CHECK (json_valid(`payload_json`)),
  `created_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_notificaciones_destino_id` (`destino_rol`, `id`),
  KEY `idx_notificaciones_tipo_created` (`tipo`, `created_at`),
  KEY `idx_notificaciones_created_at` (`created_at`),
  KEY `fk_notificaciones_actor` (`actor_usuario_id`),
  KEY `fk_notificaciones_derivacion` (`derivacion_id`),
  CONSTRAINT `fk_notificaciones_actor`
    FOREIGN KEY (`actor_usuario_id`) REFERENCES `usuarios` (`id`)
    ON DELETE SET NULL
    ON UPDATE CASCADE,
  CONSTRAINT `fk_notificaciones_derivacion`
    FOREIGN KEY (`derivacion_id`) REFERENCES `derivaciones` (`id`)
    ON DELETE SET NULL
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
