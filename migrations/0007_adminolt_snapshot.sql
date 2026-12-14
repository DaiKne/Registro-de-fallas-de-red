-- Último snapshot sincronizado del monitor AdminOLT para lectura rápida y resiliencia entre isolates

CREATE TABLE IF NOT EXISTS adminolt_snapshot (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  snapshot_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  excluded_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
