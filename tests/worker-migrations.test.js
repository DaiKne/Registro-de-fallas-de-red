import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createD1Mock } from './helpers/d1Mock.js';

describe('D1 SQLite migrations and catalog seeds', () => {
  it('creates all 11 tables with expected columns, foreign keys, and seeds catalogs and default users idempotently', async () => {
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
          'derivaciones',
          'equipo_hub_olt',
          'notificaciones',
          'push_adminolt_state',
          'push_noc_state',
          'push_subscriptions',
          'registros',
          'tipos_de_fallas',
          'usuarios',
        ]
      );

      const derivacionesColsRes = await db.prepare('PRAGMA table_info(derivaciones)').all();
      assert.deepEqual(
        derivacionesColsRes.results.map((c) => c.name),
        [
          'id',
          'registro_id',
          'correlativo',
          'tecnico_usuario_id',
          'observacion_derivacion',
          'fecha_derivacion',
          'area_derivada',
          'remitido_por',
          'estado',
          'registro_area_derivada',
          'observacion_area',
          'visto_at',
          'recibido_at',
          'oculto',
          'recibido_por_usuario_id',
          'recibido_por_nombre',
          'comentario_at',
          'comentario_por_usuario_id',
          'comentario_por_nombre',
        ]
      );

      const derivacionesFkRes = await db.prepare('PRAGMA foreign_key_list(derivaciones)').all();
      const fkByFrom = new Map(derivacionesFkRes.results.map((fk) => [fk.from, fk]));
      assert.equal(fkByFrom.get('registro_id')?.table, 'registros');
      assert.equal(fkByFrom.get('registro_id')?.on_delete, 'CASCADE');
      assert.equal(fkByFrom.get('registro_id')?.on_update, 'CASCADE');
      assert.equal(fkByFrom.get('tecnico_usuario_id')?.table, 'usuarios');
      assert.equal(fkByFrom.get('tecnico_usuario_id')?.on_delete, 'SET NULL');
      assert.equal(fkByFrom.get('tecnico_usuario_id')?.on_update, 'CASCADE');

      const usuariosColsRes = await db.prepare('PRAGMA table_info(usuarios)').all();
      assert.deepEqual(
        usuariosColsRes.results.map((c) => c.name),
        ['id', 'nombre', 'rol', 'area', 'clave_hash', 'activo', 'created_at', 'updated_at']
      );

      const pushColsRes = await db.prepare('PRAGMA table_info(push_subscriptions)').all();
      const pushColNames = pushColsRes.results.map((c) => c.name);
      assert.ok(pushColNames.includes('user_id'));
      assert.ok(pushColNames.includes('role'));

      const seededUsersRes = await db
        .prepare('SELECT rol, nombre, activo FROM usuarios ORDER BY id ASC')
        .all();
      assert.deepEqual(seededUsersRes.results, [
        { rol: 'superadmin', nombre: 'Superadmin', activo: 1 },
        { rol: 'admin', nombre: 'Administrador', activo: 1 },
        { rol: 'analista', nombre: 'Analista NOC', activo: 1 },
      ]);

      const analistas = await db.prepare('SELECT COUNT(*) AS total FROM analistas').first();
      const tipos = await db.prepare('SELECT COUNT(*) AS total FROM tipos_de_fallas').first();
      const equipos = await db.prepare('SELECT COUNT(*) AS total FROM equipo_hub_olt').first();
      assert.equal(analistas.total, 14);
      assert.equal(tipos.total, 8);
      assert.equal(equipos.total, 50);

      // Re-applying seed SQL must remain idempotent
      const { db: db2, close: close2 } = createD1Mock({ applyMigrations: true, applySeeds: true });
      const equipos2 = await db2.prepare('SELECT COUNT(*) AS total FROM equipo_hub_olt').first();
      const usuarios2 = await db2.prepare('SELECT COUNT(*) AS total FROM usuarios').first();
      assert.equal(equipos2.total, 50);
      assert.equal(usuarios2.total, 3);
      close2();
    } finally {
      close();
    }
  });
});
