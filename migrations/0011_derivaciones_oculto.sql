-- Migración 0011: soporte para ocultar/mostrar derivaciones desde Gestión (solo superadmin)

ALTER TABLE derivaciones ADD COLUMN oculto INTEGER NOT NULL DEFAULT 0 CHECK (oculto IN (0, 1));

CREATE INDEX IF NOT EXISTS idx_derivaciones_oculto ON derivaciones(oculto);
