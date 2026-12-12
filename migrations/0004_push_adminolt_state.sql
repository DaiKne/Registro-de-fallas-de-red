-- Estado persistido de OLTs y HUB ONUs monitoreadas en AdminOLT

CREATE TABLE IF NOT EXISTS push_adminolt_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  states_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);
