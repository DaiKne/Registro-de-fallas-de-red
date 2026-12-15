-- Migración 0009: tabla usuarios (roles y claves), derivaciones técnicas y push con alcance por rol/usuario

CREATE TABLE IF NOT EXISTS usuarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  rol TEXT NOT NULL CHECK (rol IN ('superadmin', 'admin', 'analista', 'tecnico')),
  area TEXT DEFAULT NULL,
  clave_hash TEXT NOT NULL UNIQUE,
  activo INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_usuarios_rol_activo ON usuarios(rol, activo);
CREATE INDEX IF NOT EXISTS idx_usuarios_area ON usuarios(area);

INSERT OR IGNORE INTO usuarios (nombre, rol, area, clave_hash, activo) VALUES
  ('Superadmin', 'superadmin', NULL, 'd9aafc7650c588f489df88b94873adbeec5bf89d73da18b3c43ff37f8ee7ea8b', 1),
  ('Administrador', 'admin', NULL, '92808e56f8bfa5800cab1959b3cc3decb3dc200bc29f8e720a5ed7951669a8e5', 1),
  ('Analista NOC', 'analista', NULL, '8eb6ea41709bd8341b830146565ca507257218a515369c136334dd8c8e933433', 1);

CREATE TABLE IF NOT EXISTS derivaciones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  registro_id INTEGER NOT NULL REFERENCES registros(id) ON DELETE CASCADE ON UPDATE CASCADE,
  correlativo TEXT DEFAULT NULL,
  tecnico_usuario_id INTEGER DEFAULT NULL REFERENCES usuarios(id) ON DELETE SET NULL ON UPDATE CASCADE,
  observacion_derivacion TEXT DEFAULT NULL,
  fecha_derivacion TEXT DEFAULT (datetime('now')),
  area_derivada TEXT DEFAULT NULL,
  remitido_por TEXT DEFAULT NULL,
  estado TEXT NOT NULL DEFAULT 'PENDIENTE' CHECK (estado IN ('PENDIENTE', 'EN_PROCESO', 'RESUELTO')),
  registro_area_derivada TEXT DEFAULT NULL,
  observacion_area TEXT DEFAULT NULL
);

CREATE INDEX IF NOT EXISTS idx_derivaciones_registro_id ON derivaciones(registro_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_derivaciones_correlativo
  ON derivaciones(correlativo) WHERE correlativo IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_derivaciones_tecnico_estado ON derivaciones(tecnico_usuario_id, estado);
CREATE INDEX IF NOT EXISTS idx_derivaciones_area_estado ON derivaciones(area_derivada, estado);
CREATE INDEX IF NOT EXISTS idx_derivaciones_fecha ON derivaciones(fecha_derivacion);

ALTER TABLE push_subscriptions ADD COLUMN user_id INTEGER DEFAULT NULL REFERENCES usuarios(id) ON DELETE CASCADE;
ALTER TABLE push_subscriptions ADD COLUMN role TEXT NOT NULL DEFAULT 'noc';

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_role_user ON push_subscriptions(role, user_id);
