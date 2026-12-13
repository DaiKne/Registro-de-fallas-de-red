-- Snapshot más reciente y estado persistido de notificaciones push para el monitor SmartOLT

CREATE TABLE IF NOT EXISTS smartolt_snapshot (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  snapshot_json TEXT,
  agent_health_json TEXT NOT NULL,
  collected_at TEXT,
  received_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS push_smartolt_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  states_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);
