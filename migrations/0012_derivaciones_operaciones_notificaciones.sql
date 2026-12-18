-- Migración 0012: auditoría de usuario receptor y hora de comentario en derivaciones + tabla notificaciones en formato JSON

ALTER TABLE derivaciones ADD COLUMN recibido_por_usuario_id INTEGER DEFAULT NULL REFERENCES usuarios(id) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE derivaciones ADD COLUMN recibido_por_nombre TEXT DEFAULT NULL;
ALTER TABLE derivaciones ADD COLUMN comentario_at TEXT DEFAULT NULL;
ALTER TABLE derivaciones ADD COLUMN comentario_por_usuario_id INTEGER DEFAULT NULL REFERENCES usuarios(id) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE derivaciones ADD COLUMN comentario_por_nombre TEXT DEFAULT NULL;

CREATE TABLE IF NOT EXISTS notificaciones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tipo TEXT NOT NULL,
  categoria TEXT NOT NULL DEFAULT 'operaciones',
  destino_rol TEXT NOT NULL DEFAULT 'noc',
  titulo TEXT NOT NULL,
  mensaje TEXT NOT NULL DEFAULT '',
  actor_usuario_id INTEGER DEFAULT NULL REFERENCES usuarios(id) ON DELETE SET NULL ON UPDATE CASCADE,
  actor_nombre TEXT DEFAULT NULL,
  derivacion_id INTEGER DEFAULT NULL REFERENCES derivaciones(id) ON DELETE SET NULL ON UPDATE CASCADE,
  correlativo TEXT DEFAULT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_notificaciones_destino_id ON notificaciones(destino_rol, id);
CREATE INDEX IF NOT EXISTS idx_notificaciones_tipo_created ON notificaciones(tipo, created_at);
CREATE INDEX IF NOT EXISTS idx_notificaciones_created_at ON notificaciones(created_at);
