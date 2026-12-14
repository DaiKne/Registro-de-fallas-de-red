-- Seguimiento por 30 minutos y almacenamiento de órdenes técnicas SaePlus finalizadas

CREATE TABLE IF NOT EXISTS ordenes_sae (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  descripcion TEXT NOT NULL,
  analista_id INTEGER DEFAULT NULL REFERENCES analistas(id) ON DELETE SET NULL ON UPDATE CASCADE,
  fecha_registro TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_ordenes_sae_analista ON ordenes_sae(analista_id);
CREATE INDEX IF NOT EXISTS idx_ordenes_sae_fecha_registro ON ordenes_sae(fecha_registro);

CREATE TABLE IF NOT EXISTS ordenes_sae_seguimiento (
  id_orden TEXT PRIMARY KEY,
  nro_orden TEXT NOT NULL DEFAULT '',
  first_seen_at TEXT NOT NULL,
  watch_until TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'TRACKING' CHECK (status IN ('TRACKING', 'FINALIZADA', 'CANCELADA', 'EXPIRED')),
  last_checked_at TEXT DEFAULT NULL,
  resolved_at TEXT DEFAULT NULL,
  ordenes_sae_id INTEGER DEFAULT NULL REFERENCES ordenes_sae(id) ON DELETE SET NULL ON UPDATE CASCADE,
  order_snapshot_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_ordenes_sae_seg_status_watch
  ON ordenes_sae_seguimiento(status, watch_until);
