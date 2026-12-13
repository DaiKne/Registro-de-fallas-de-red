import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createD1Mock, createKvMock } from './helpers/d1Mock.js';
import { HttpError } from '../worker/errors.js';
import {
  createCierre,
  exportCierresJson,
  listCierres,
  normalizeFechaIso,
} from '../worker/cierreRepository.js';

describe('worker/cierreRepository on KV JSON', () => {
  it('normalizes DD/MM/YYYY, D/M/YYYY, and YYYY-MM-DD dates strictly and falls back on invalid calendar dates', () => {
    assert.equal(normalizeFechaIso('11/12/2026'), '2026-12-11');
    assert.equal(normalizeFechaIso('5/12/2026'), '2026-12-05');
    assert.equal(normalizeFechaIso('2026-6-3'), '2026-06-03');
    assert.equal(normalizeFechaIso('2026-11-30'), '2026-11-30');
    assert.equal(normalizeFechaIso('31/02/2026', '2026-12-11 22:00:00'), '2026-12-11');
    assert.equal(normalizeFechaIso('bad', ''), '');
  });

  it('guards missing KV binding and corrupt JSON payload', async () => {
    await assert.rejects(
      () => listCierres(null),
      (e) => e instanceof HttpError && e.status === 500 && e.code === 'KV_NOT_BOUND'
    );

    const badKv = createKvMock({ 'cierres_jornada.json': '{corrupt-json' });
    await assert.rejects(
      () => listCierres(badKv),
      (e) => e instanceof HttpError && e.status === 500 && e.code === 'CORRUPT_JSON_STORE'
    );
  });

  it('validates, persists structured cierres in D1+KV using Caracas time, filters by month, and exports .json', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const kv = createKvMock();
    try {
      await assert.rejects(
        () => createCierre(kv, db, { turno: 'Diurno' }),
        (e) => e instanceof HttpError && e.status === 400 && e.code === 'MISSING_REQUIRED_FIELDS'
      );
      await assert.rejects(
        () =>
          createCierre(kv, db, {
            turno: 'X'.repeat(31),
            fecha: '11/12/2026',
            hora: '22:00:00',
            mensajeCompleto: 'Reporte',
          }),
        (e) => e instanceof HttpError && e.status === 400 && e.code === 'FIELD_TOO_LONG'
      );

      const nov = await createCierre(
        kv,
        db,
        {
          turno: 'Diurno',
          fecha: '28/11/2026',
          hora: '18:00:00',
          analista: 'David Moro',
          proveedor: 'Sin novedades.',
          antenas: 'Sin novedades.',
          adicional: 'Turno tranquilo.',
          eventos: [
            { id: 'EV-I-0000001', corr: '0000001', estado: 'INICIO', tipoFalla: 'Avería', olt: 'HUB-1', usuarios: 10 },
            { id: 'EV-F-0000002', corr: '0000002', estado: 'FINALIZACION', tipoFalla: 'OLT', olt: 'OLT-2', usuarios: '5' },
          ],
          mensajeCompleto: 'CIERRE NOV',
        },
        new Date('2026-11-28T22:00:00Z')
      );

      assert.equal(nov.persisted, true);
      assert.equal(nov.storage, 'd1+kv');
      assert.match(nov.id, /^cierre-\d{8}-\d{6}-[0-9a-f]{6}$/);
      assert.equal(nov.data.analistaId, 3);
      assert.equal(nov.data.fechaIso, '2026-11-28');
      assert.deepEqual(nov.data.resumen, { totalEventos: 2, activos: 1, finalizados: 1 });

      // 2026-12-12T02:30:00Z = 2026-12-11 22:30:00 in America/Caracas
      const dec = await createCierre(
        kv,
        db,
        {
          turno: 'Nocturno',
          fecha: '11/12/2026',
          hora: '22:30:00',
          analista: 'Oscar Ramirez',
          eventos: [],
          mensajeCompleto: 'CIERRE DIC',
        },
        new Date('2026-12-12T02:30:00Z')
      );
      assert.equal(dec.data.createdAt, '2026-12-11 22:30:00');
      assert.equal(dec.data.fechaIso, '2026-12-11');

      // Raw KV document is valid formatted JSON AND D1 table holds both rows
      const storedDoc = JSON.parse(await kv.get('cierres_jornada.json'));
      assert.equal(storedDoc.version, 1);
      assert.equal(storedDoc.cierres.length, 2);
      const dbCount = await db.prepare('SELECT COUNT(*) AS total FROM cierres_jornada').first('total');
      assert.equal(dbCount, 2);

      const allRes = await listCierres(kv, { limit: 10, db });
      assert.equal(allRes.migrationRequired, false);
      assert.equal(allRes.storage, 'd1+kv');
      assert.equal(allRes.data.length, 2);
      assert.equal(allRes.data[0].mensajeCompleto, 'CIERRE DIC');
      assert.equal(allRes.data[1].eventos.length, 2);

      const novOnly = await listCierres(kv, { month: '2026-11', db });
      assert.equal(novOnly.data.length, 1);
      assert.equal(novOnly.data[0].fechaIso, '2026-11-28');

      const exportedAll = await exportCierresJson(kv, { db }, new Date('2026-12-12T02:30:00Z'));
      assert.equal(exportedAll.filename, 'cierres_jornada.json');
      assert.equal(exportedAll.count, 2);
      assert.equal(JSON.parse(exportedAll.content).cierres.length, 2);

      const exportedNov = await exportCierresJson(kv, { month: '2026-11', db });
      assert.equal(exportedNov.filename, 'cierres_jornada_2026-11.json');
      assert.equal(exportedNov.count, 1);
      assert.equal(JSON.parse(exportedNov.content).month, '2026-11');

      await assert.rejects(
        () => listCierres(kv, { month: '2026-13', db }),
        (e) => e instanceof HttpError && e.status === 400 && e.code === 'INVALID_FILTER'
      );
    } finally {
      close();
    }
  });

  it('persists and exports cierres strongly via D1 even when KV is unbound or returns stale edge cache, and auto-creates table if 0005 was not applied', async () => {
    // 1. D1 only (kv = null), without 0005 pre-applied
    const { db, close } = createD1Mock({ applyMigrations: false, applySeeds: false });
    try {
      const saved = await createCierre(
        null,
        db,
        {
          turno: 'Diurno',
          fecha: '5/12/2026',
          hora: '18:00:00',
          analista: 'David Moro',
          proveedor: 'Sin fallas',
          antenas: 'Operativas',
          adicional: 'Auto-migración',
          eventos: [{ id: 'EV-I-0000010', corr: '0000010', estado: 'INICIO', tipoFalla: 'Fibra', olt: 'HUB-1', usuarios: 8 }],
          mensajeCompleto: 'CIERRE D1 SOLO',
        },
        new Date('2026-12-05T22:00:00Z')
      );
      assert.equal(saved.persisted, true);
      assert.equal(saved.storage, 'd1');
      assert.equal(saved.data.fechaIso, '2026-12-05');

      const listed = await listCierres(null, { db });
      assert.equal(listed.storage, 'd1');
      assert.equal(listed.data.length, 1);
      assert.equal(listed.data[0].id, saved.id);

      // 2. Stale KV edge cache returning null on get() must NOT hide D1 saves or lose consecutive writes
      const staleKv = {
        writes: [],
        async get() {
          return null; // Simulates 60s stale KV negative cache
        },
        async put(key, val) {
          this.writes.push({ key, parsed: JSON.parse(val) });
        },
      };

      const second = await createCierre(
        staleKv,
        db,
        {
          turno: 'Nocturno',
          fecha: '13/12/2026',
          hora: '23:00:00',
          analista: 'Ana Pérez',
          mensajeCompleto: 'CIERRE CON KV STALE',
        },
        new Date('2026-12-14T03:00:00Z')
      );
      assert.equal(second.storage, 'd1+kv');
      // Because KV put reads D1, both cierres are included in the KV write even though staleKv.get() returned null
      assert.equal(staleKv.writes[0].parsed.cierres.length, 2);

      const immediateList = await listCierres(staleKv, { db });
      assert.equal(immediateList.data.length, 2);
      assert.equal(immediateList.data[0].id, second.id);
      assert.equal(immediateList.data[1].id, saved.id);

      const immediateExport = await exportCierresJson(staleKv, { db });
      assert.equal(immediateExport.count, 2);
    } finally {
      close();
    }
  });
});
