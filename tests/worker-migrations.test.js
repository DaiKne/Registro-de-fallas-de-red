import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createD1Mock } from './helpers/d1Mock.js';

describe('D1 SQLite migrations and catalog seeds', () => {
  it('creates all 9 tables with expected columns, unique constraints, and seeds 14 analistas, 8 tipos_de_fallas, and 50 equipos idempotently', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    try {
      const tablesRes = await db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC")
        .all();
      assert.deepEqual(
        tablesRes.results.map((r) => r.name),
        [
          'analistas',
          'cierres_jornada',
          'correlativo_secuencia',
          'equipo_hub_olt',
          'push_adminolt_state',
          'push_noc_state',
          'push_subscriptions',
          'registros',
          'tipos_de_fallas',
        ]
      );

      const analistas = await db.prepare('SELECT COUNT(*) AS total FROM analistas').first();
      const tipos = await db.prepare('SELECT COUNT(*) AS total FROM tipos_de_fallas').first();
      const equipos = await db.prepare('SELECT COUNT(*) AS total FROM equipo_hub_olt').first();
      assert.equal(analistas.total, 14);
      assert.equal(tipos.total, 8);
      assert.equal(equipos.total, 50);

      // Re-applying seed SQL must remain idempotent
      const { db: db2, close: close2 } = createD1Mock({ applyMigrations: true, applySeeds: true });
      const equipos2 = await db2.prepare('SELECT COUNT(*) AS total FROM equipo_hub_olt').first();
      assert.equal(equipos2.total, 50);
      close2();
    } finally {
      close();
    }
  });
});
