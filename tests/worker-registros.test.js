import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createD1Mock } from './helpers/d1Mock.js';
import { HttpError } from '../worker/errors.js';
import {
  allocateNextCorrelativo,
  createRegistro,
  findRegistrosByCorrelativo,
  getRegistroStats,
  listRegistros,
  updateRegistroEvent,
} from '../worker/registroRepository.js';

describe('worker/registroRepository on D1', () => {
  it('allocates atomic sequential correlativos and deduplicates clientUid on createRegistro', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    try {
      const next1 = await allocateNextCorrelativo(db);
      const next2 = await allocateNextCorrelativo(db);
      assert.deepEqual(next1, { corr: '0000001', id: 'EV-I-0000001' });
      assert.deepEqual(next2, { corr: '0000002', id: 'EV-I-0000002' });

      const first = await createRegistro(db, {
        estado: 'INICIO',
        analista: 'S/A',
        fecha: '2026-12-11',
        hora: '10:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        usuarios: 0,
        observacion: 'Falla en enlace 100%',
        acciones: 'Revisión inicial',
        clientUid: 'uid-dedup-1',
      });
      assert.equal(first.id, 'EV-I-0000003');
      assert.equal(first.corr, '0000003');
      assert.equal(first.reassigned, false);
      assert.equal(first.deduplicated, false);
      assert.equal(first.data.analista, '');
      assert.equal(first.data.usuarios, 0);
      assert.equal(first.data.acciones, 'Revisión inicial');

      // Duplicate submission with same clientUid returns existing record cleanly
      const dup = await createRegistro(db, {
        estado: 'INICIO',
        analista: 'David Moro',
        fecha: '2026-12-11',
        hora: '10:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Falla en enlace 100%',
        clientUid: 'uid-dedup-1',
      });
      assert.equal(dup.deduplicated, true);
      assert.equal(dup.id, 'EV-I-0000003');

      // Requesting INICIO with colliding id reassigns cleanly
      const colliding = await createRegistro(db, {
        id: 'EV-I-0000003',
        estado: 'INICIO',
        fecha: '2026-12-11',
        hora: '10:15',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Otro evento',
      });
      assert.equal(colliding.reassigned, true);
      assert.equal(colliding.corr, '0000004');
      assert.equal(colliding.id, 'EV-I-0000004');
    } finally {
      close();
    }
  });

  it('validates inputs, handles follow-ups with base field inheritance, update history, and 409 finalized conflict', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    try {
      await assert.rejects(
        () => createRegistro(db, { estado: 'INICIO' }),
        (e) => e instanceof HttpError && e.status === 400 && e.code === 'MISSING_REQUIRED_FIELDS'
      );
      await assert.rejects(
        () =>
          createRegistro(db, {
            estado: 'INICIO',
            fecha: '2026-12-11',
            hora: '09:00',
            tipoFalla: 'Avería de Red',
            olt: 'HUB-CARUPANO',
            usuarios: -1,
            observacion: 'Test',
          }),
        (e) => e instanceof HttpError && e.status === 400 && e.code === 'INVALID_USUARIOS'
      );

      const init = await createRegistro(db, {
        estado: 'INICIO',
        analista: 'David Moro',
        fecha: '2026-12-11',
        hora: '09:00',
        tipoFalla: 'Problemas en NAP',
        olt: 'HUB-CARUPANO',
        tarjeta: '2',
        pon: '9',
        cajaNap: 'NAP-10',
        coordenadasNap: '10.99, -63.80',
        usuarios: 15,
        ticket: 'TK-100',
        observacion: 'Caja degradada inicial',
      });

      const upd1 = await createRegistro(db, {
        id: init.id,
        estado: 'ACTUALIZACION',
        analista: 'Oscar Ramirez',
        fecha: '2026-12-11',
        hora: '09:00',
        fechaAccion: '2026-12-11',
        horaAccion: '10:30',
        tipoFalla: 'Problemas en NAP',
        olt: 'HUB-CARUPANO',
        observacion: 'Caja degradada inicial',
        observacionActualizacion: 'Cuadrilla en sitio',
        acciones: 'Revisión de fusión',
        tiempoAfectacion: '1 hora 30 minutos',
      });
      assert.equal(upd1.data.tarjeta, '2');
      assert.equal(upd1.data.pon, '9');
      assert.equal(upd1.data.cajaNap, 'NAP-10');
      assert.equal(upd1.data.usuarios, 15);
      assert.equal(upd1.data.ticket, 'TK-100');
      assert.equal(upd1.data.observacion, 'Caja degradada inicial');
      assert.equal(upd1.data.observacionActualizacion, 'Cuadrilla en sitio');
      assert.equal(upd1.data.fechaActualizacion, '2026-12-11 10:30:00');

      const fin = await createRegistro(db, {
        id: init.id,
        estado: 'FINALIZACION',
        analista: 'Oscar Ramirez',
        fecha: '2026-12-11',
        hora: '09:00',
        fechaAccion: '2026-12-11',
        horaAccion: '11:00',
        tipoFalla: 'Problemas en NAP',
        olt: 'HUB-CARUPANO',
        observacionActualizacion: 'Servicio normalizado',
        tiempoAfectacion: '2 horas',
      });
      assert.equal(fin.id, 'EV-F-0000001');
      assert.equal(fin.data.observacion, 'Caja degradada inicial');
      assert.equal(fin.data.observacionActualizacion, 'Cuadrilla en sitio\n\nServicio normalizado');

      await assert.rejects(
        () =>
          createRegistro(db, {
            id: init.id,
            estado: 'FINALIZACION',
            fecha: '2026-12-11',
            hora: '09:00',
            tipoFalla: 'Problemas en NAP',
            olt: 'HUB-CARUPANO',
            observacion: 'Otro cierre',
          }),
        (e) => e instanceof HttpError && e.status === 409 && e.code === 'EVENT_ALREADY_FINALIZED'
      );

      const history = await findRegistrosByCorrelativo(db, '0000001');
      assert.equal(history.length, 3);
      assert.deepEqual(
        history.map((r) => r.estado),
        ['INICIO', 'ACTUALIZACION', 'FINALIZACION']
      );

      // List with since_id, q escaping %, acciones/observacion_actualizacion search, and stats
      const inc = await listRegistros(db, { sinceId: 2 });
      assert.equal(inc.data.length, 1);
      assert.equal(inc.totalCount, 3);
      assert.equal(inc.maxId, 3);

      const qAction = await listRegistros(db, { q: 'fusión' });
      assert.equal(qAction.data.length, 1);

      const stats = await getRegistroStats(db);
      assert.deepEqual(stats, {
        total: 1,
        active: 0,
        inicio: 0,
        actualizacion: 0,
        finalizacion: 1,
        totalRows: 3,
        maxId: 3,
      });
    } finally {
      close();
    }
  });

  it('allows re-finalizing a reopened event via createRegistro and updateRegistroEvent', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    try {
      const init = await createRegistro(db, {
        estado: 'INICIO',
        analista: 'David Moro',
        fecha: '2026-12-20',
        hora: '10:11',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Afectación eléctrica en el HUB',
      });

      await createRegistro(db, {
        id: init.id,
        estado: 'FINALIZACION',
        analista: 'David Moro',
        fecha: '2026-12-20',
        hora: '10:11',
        fechaAccion: '2026-12-20',
        horaAccion: '11:58',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacionActualizacion: 'Energía restablecida',
      });

      // Reopen via ACTUALIZACION after FINALIZACION
      await createRegistro(db, {
        id: init.id,
        estado: 'ACTUALIZACION',
        analista: 'David Moro',
        fecha: '2026-12-20',
        hora: '10:11',
        fechaAccion: '2026-12-20',
        horaAccion: '12:02',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacionActualizacion: 'Continúa la afectación eléctrica',
      });

      // Must allow finalizing again since the latest row is ACTUALIZACION
      const secondFin = await createRegistro(db, {
        id: init.id,
        estado: 'FINALIZACION',
        analista: 'David Moro',
        fecha: '2026-12-20',
        hora: '10:11',
        fechaAccion: '2026-12-20',
        horaAccion: '13:30',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacionActualizacion: 'Energía restablecida definitivamente',
      });
      assert.equal(secondFin.data.estado, 'FINALIZACION');

      // Immediate duplicate FINALIZACION must still be rejected with 409
      await assert.rejects(
        () =>
          createRegistro(db, {
            id: init.id,
            estado: 'FINALIZACION',
            fecha: '2026-12-20',
            hora: '10:11',
            tipoFalla: 'Avería de Red',
            olt: 'HUB-CARUPANO',
            observacionActualizacion: 'Cierre duplicado',
          }),
        (e) => e instanceof HttpError && e.status === 409 && e.code === 'EVENT_ALREADY_FINALIZED'
      );

      // Simulate latest row reverted to INICIO (like EV-I-0000070) and verify updateRegistroEvent allows FINALIZACION
      await updateRegistroEvent(db, init.corr, { estado: 'INICIO' });
      const reFinalized = await updateRegistroEvent(db, init.corr, { estado: 'FINALIZACION' });
      const latestAfterUpdate = reFinalized.data[reFinalized.data.length - 1];
      assert.equal(latestAfterUpdate.estado, 'FINALIZACION');
    } finally {
      close();
    }
  });
});
