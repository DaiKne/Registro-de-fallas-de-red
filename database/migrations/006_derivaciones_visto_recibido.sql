ALTER TABLE `derivaciones`
  ADD COLUMN `visto_at` datetime DEFAULT NULL AFTER `estado`,
  ADD COLUMN `recibido_at` datetime DEFAULT NULL AFTER `visto_at`;
