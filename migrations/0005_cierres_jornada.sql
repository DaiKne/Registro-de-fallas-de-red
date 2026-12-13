-- Tabla persistente y fuertemente consistente para cierres de jornada en Cloudflare D1

CREATE TABLE IF NOT EXISTS cierres_jornada (
  id TEXT PRIMARY KEY,
  turno TEXT NOT NULL,
  fecha TEXT NOT NULL,
  fecha_iso TEXT NOT NULL DEFAULT '',
  hora TEXT NOT NULL,
  analista_id INTEGER DEFAULT NULL REFERENCES analistas(id) ON DELETE SET NULL ON UPDATE CASCADE,
  analista_nombre TEXT NOT NULL DEFAULT '',
  proveedor TEXT NOT NULL DEFAULT '',
  antenas TEXT NOT NULL DEFAULT '',
  adicional TEXT NOT NULL DEFAULT '',
  eventos_json TEXT NOT NULL DEFAULT '[]',
  total_eventos INTEGER NOT NULL DEFAULT 0,
  activos INTEGER NOT NULL DEFAULT 0,
  finalizados INTEGER NOT NULL DEFAULT 0,
  mensaje_completo TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cierres_jornada_fecha_iso ON cierres_jornada(fecha_iso);
CREATE INDEX IF NOT EXISTS idx_cierres_jornada_created_at ON cierres_jornada(created_at);
