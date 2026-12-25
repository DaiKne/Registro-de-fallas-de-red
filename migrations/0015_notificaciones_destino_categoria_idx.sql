-- Índice compuesto para acelerar el polling incremental de notificaciones por destino_rol + categoria + id
CREATE INDEX IF NOT EXISTS idx_notificaciones_destino_cat_id
  ON notificaciones(destino_rol, categoria, id);
