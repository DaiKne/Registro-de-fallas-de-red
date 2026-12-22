-- Configuración superadmin de equipos/HUBs/sectoriales con notificaciones activas o silenciadas (AdminOLT y SmartOLT)
CREATE TABLE IF NOT EXISTS system_notification_targets (
  source TEXT NOT NULL CHECK (source IN ('adminolt', 'smartolt')),
  item_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('olt', 'hub', 'sectorial')),
  display_name TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  updated_at TEXT NOT NULL,
  updated_by_user_id INTEGER DEFAULT NULL REFERENCES usuarios(id) ON DELETE SET NULL ON UPDATE CASCADE,
  updated_by_nombre TEXT DEFAULT NULL,
  PRIMARY KEY (source, item_key)
);

CREATE INDEX IF NOT EXISTS idx_notification_targets_source_enabled
  ON system_notification_targets(source, enabled);
