-- Control temporal (activar/desactivar) de integraciones externas por superadmin
CREATE TABLE IF NOT EXISTS system_integration_controls (
  service_key TEXT PRIMARY KEY CHECK (service_key IN ('saeplus', 'smartolt', 'adminolt')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  updated_at TEXT NOT NULL,
  updated_by_user_id INTEGER DEFAULT NULL REFERENCES usuarios(id) ON DELETE SET NULL ON UPDATE CASCADE,
  updated_by_nombre TEXT DEFAULT NULL
);
