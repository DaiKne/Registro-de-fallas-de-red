import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createD1Mock } from './helpers/d1Mock.js';
import worker from '../worker/index.js';
import { normalizeSaeOrderDetail, parseOrderCreationTimestamp } from '../worker/saePlusClient.js';
import {
  SAE_ORDER_WATCH_WINDOW_MS,
  classifySaeOrderTerminalStatus,
  computeFinalizedTiming,
  ensureOrdenesSaeTables,
  formatElapsedDuration,
  listOrdenesSae,
  matchAnalistaFromSaeLogin,
  syncTrackedSaeOrders,
} from '../worker/ordenesSaeRepository.js';

function makeOrder(overrides = {}) {
  return {
    idOrden: 'WM20001',
    nroOrden: 'WM20001',
    nroContrato: 'WM001234',
    cliente: 'Cliente Demo',
    statusOrden: 'CREADA',
    tipoOrden: 'ORDEN DE RECLAMOS WAVE',
    detalleTipoOrden: 'SIN NAVEGACION',
    fechaOrden: '2026-12-14',
    horaOrden: '10:00:00',
    createdAt: '2026-12-14T14:00:00.000Z',
    observacion: 'SOPORTE L1 Y L2 (NOC): Revisar potencia',
    franquicia: 'WAVE MGTA',
    ciudad: 'PORLAMAR',
    sector: 'CENTRO',
    grupoTrabajo: 'Soporte nivel 1',
    ...overrides,
  };
}

describe('migrations/0008_ordenes_sae.sql and timestamp parsing', () => {
  it('applies cleanly on SQLite after base schema and parses fractional-second SaePlus times', () => {
    const sqlite = new DatabaseSync(':memory:');
    try {
      sqlite.exec('PRAGMA foreign_keys = ON;');
      sqlite.exec(fs.readFileSync(path.join(process.cwd(), 'migrations/0001_initial_schema.sql'), 'utf8'));
      sqlite.exec(fs.readFileSync(path.join(process.cwd(), 'migrations/0008_ordenes_sae.sql'), 'utf8'));

      const tables = sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'ordenes_sae%' ORDER BY name ASC")
        .all()
        .map((r) => r.name);
      assert.deepEqual(tables, ['ordenes_sae', 'ordenes_sae_seguimiento']);

      const parsed = parseOrderCreationTimestamp('2026-12-14', '10:15:30.915314');
      assert.ok(parsed);
      assert.equal(parsed.horaOrden, '10:15:30');
      assert.equal(parsed.createdAtIso, '2026-12-14T14:15:30.000Z');

      const normDetail = normalizeSaeOrderDetail({
        id_orden: 'WM99',
        nro_orden: 'WM20999',
        nombrecli: 'MARIA',
        apellidocli: 'PEREZ',
        status_orden: 'finalizada',
        fecha_orden: '2026-12-14',
        hora_emi: '10:00:00',
        fecha_final: '2026-12-14',
        hora_fin: '10:12:45.654321',
        login_fin: 'wvdavid',
      });
      assert.equal(normDetail.cliente, 'MARIA PEREZ');
      assert.equal(normDetail.statusOrden, 'FINALIZADA');
      assert.equal(normDetail.horaFin, '10:12:45');
      assert.equal(normDetail.loginFin, 'WVDAVID');
    } finally {
      sqlite.close();
    }
  });
});

describe('ordenesSaeRepository analyst matching and timing helpers', () => {
  it('matches SaePlus logins via verUsuarios full names (including Yunay/Yunnay) and leaves unknown logins nullable', () => {
    const dbAnalistas = [
      { id: 3, nombre: 'David Moro' },
      { id: 6, nombre: 'Leonardo Hernandez' },
      { id: 14, nombre: 'Yunay Carreño' },
    ];
    const saeUsers = new Map([
      ['WVDAVID', { login: 'WVDAVID', nombre: 'DAVID', apellido: 'MORO', fullName: 'DAVID MORO' }],
      [
        'WVYUNNAY',
        {
          login: 'WVYUNNAY',
          nombre: 'YUNNAY DE LOS ANGELES',
          apellido: 'CARREÑO GONZALEZ',
          fullName: 'YUNNAY DE LOS ANGELES CARREÑO GONZALEZ',
        },
      ],
      [
        'WVEXTERNO',
        { login: 'WVEXTERNO', nombre: 'CARLOS', apellido: 'MEDINA', fullName: 'CARLOS MEDINA' },
      ],
    ]);

    assert.deepEqual(matchAnalistaFromSaeLogin('WVDAVID', saeUsers, dbAnalistas), {
      analistaId: 3,
      analistaNombre: 'David Moro',
      loginFinalizacion: 'WVDAVID',
    });
    assert.deepEqual(matchAnalistaFromSaeLogin('WVYUNNAY', saeUsers, dbAnalistas), {
      analistaId: 14,
      analistaNombre: 'Yunay Carreño',
      loginFinalizacion: 'WVYUNNAY',
    });
    assert.deepEqual(matchAnalistaFromSaeLogin('WVEXTERNO', saeUsers, dbAnalistas), {
      analistaId: null,
      analistaNombre: 'Carlos Medina',
      loginFinalizacion: 'WVEXTERNO',
    });
  });

  it('computes elapsed duration from creation time to finalization time and classifies terminal statuses', () => {
    assert.equal(classifySaeOrderTerminalStatus('FINALIZADA'), 'FINALIZADA');
    assert.equal(classifySaeOrderTerminalStatus('CANCELADA'), 'CANCELADA');
    assert.equal(classifySaeOrderTerminalStatus('ANULADA'), 'CANCELADA');
    assert.equal(classifySaeOrderTerminalStatus('CREADA'), null);
    assert.equal(classifySaeOrderTerminalStatus('IMPRESA'), null);

    assert.equal(formatElapsedDuration(0), '0 min 0 seg');
    assert.equal(formatElapsedDuration(45), '0 min 45 seg');
    assert.equal(formatElapsedDuration(750), '12 min 30 seg');
    assert.equal(formatElapsedDuration(4500), '75 min 0 seg');
    assert.equal(formatElapsedDuration(4525), '75 min 25 seg');

    const timing = computeFinalizedTiming(
      {
        fechaOrden: '2026-12-14',
        horaEmi: '10:00:00',
        fechaFinal: '2026-12-14',
        horaFin: '10:18:30',
      },
      {}
    );
    assert.equal(timing.fechaInicio, '2026-12-14');
    assert.equal(timing.horaInicio, '10:00:00');
    assert.equal(timing.fechaFinalizacion, '2026-12-14');
    assert.equal(timing.horaFinalizacion, '10:18:30');
    assert.equal(timing.tiempoTranscurridoSeg, 1110);
    assert.equal(timing.tiempoTranscurridoMin, 18);
    assert.equal(timing.tiempoTranscurridoTexto, '18 min 30 seg');
  });
});

describe('syncTrackedSaeOrders 24-hour lifecycle, Worker routes, and scheduled sync', () => {
  it('tracks scoped NOC orders, renews open orders past 30 min, saves FINALIZADA once, and expires after 24h missing', async () => {
    assert.equal(SAE_ORDER_WATCH_WINDOW_MS, 24 * 60 * 60 * 1000);
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const detailCalls = [];
    const detailsById = new Map();

    const mockSaeClient = {
      async fetchOrderDetailById(id) {
        detailCalls.push(id);
        return detailsById.get(id) ?? null;
      },
      async fetchSaeUsersMap() {
        return new Map([
          ['WVDAVID', { login: 'WVDAVID', nombre: 'DAVID', apellido: 'MORO', fullName: 'DAVID MORO' }],
        ]);
      },
    };

    try {
      const t0 = Date.parse('2026-12-14T14:00:00.000Z');
      const orderFinal = makeOrder({ idOrden: 'ORD-FIN', nroOrden: 'WM20001', cliente: 'Cliente Final' });
      const orderCancel = makeOrder({ idOrden: 'ORD-CANC', nroOrden: 'WM20002', cliente: 'Cliente Canc' });
      const orderExpire = makeOrder({ idOrden: 'ORD-EXP', nroOrden: 'WM20003', cliente: 'Cliente Exp' });
      const orderOpsExcluded = makeOrder({
        idOrden: 'ORD-OPS',
        nroOrden: 'WM20004',
        grupoTrabajo: 'OPERACIONES',
      });
      const orderSoporteNocExcluded = makeOrder({
        idOrden: 'ORD-SNOC',
        nroOrden: 'WM20005',
        grupoTrabajo: '',
        observacion: 'Escalado a Soporte NOC',
      });

      // Cycle 1: 3 scoped orders added to tracking; excluded orders ignored; 0 detail calls while still open
      const c1 = await syncTrackedSaeOrders(
        db,
        mockSaeClient,
        [orderFinal, orderCancel, orderExpire, orderOpsExcluded, orderSoporteNocExcluded],
        { nowMs: t0 }
      );
      assert.equal(c1.trackedAdded, 3);
      assert.equal(c1.checked, 0);
      assert.equal(c1.activeTracking, 3);
      assert.equal(detailCalls.length, 0);

      // Cycle 2 (+10 min): ORD-FIN & ORD-CANC disappeared from open list; ORD-EXP still open
      const t1 = t0 + 10 * 60 * 1000;
      detailsById.set(
        'ORD-FIN',
        normalizeSaeOrderDetail({
          id_orden: 'ORD-FIN',
          nro_orden: 'WM20001',
          nombrecli: 'Cliente',
          apellidocli: 'Final',
          status_orden: 'FINALIZADA',
          nombre_tipo_orden: 'ORDEN DE RECLAMOS WAVE',
          nombre_det_orden: 'SIN NAVEGACION',
          nombre_grupo: 'Soporte nivel 1',
          nombre_franq: 'WAVE MGTA',
          nombre_ciudad: 'PORLAMAR',
          nombre_sector: 'CENTRO',
          detalle_orden: 'SOPORTE L1 Y L2 (NOC): Revisar potencia',
          comentario_orden: 'Potencia normalizada',
          fecha_orden: '2026-12-14',
          hora_emi: '10:00:00',
          fecha_final: '2026-12-14',
          hora_fin: '10:09:30.123456',
          login_emi: 'WVMIGUEL',
          login_fin: 'WVDAVID',
        })
      );
      detailsById.set(
        'ORD-CANC',
        normalizeSaeOrderDetail({
          id_orden: 'ORD-CANC',
          nro_orden: 'WM20002',
          status_orden: 'CANCELADA',
          fecha_orden: '2026-12-14',
          hora_emi: '10:00:00',
          login_fin: 'WVDAVID',
        })
      );

      const c2 = await syncTrackedSaeOrders(db, mockSaeClient, [orderExpire], { nowMs: t1 });
      assert.equal(c2.checked, 2);
      assert.equal(c2.finalizedSaved, 1);
      assert.equal(c2.cancelledStopped, 1);
      assert.equal(c2.activeTracking, 1);
      assert.deepEqual(detailCalls, ['ORD-FIN', 'ORD-CANC']);

      // Re-running must NOT re-check ORD-FIN or ORD-CANC or duplicate inserts
      detailCalls.length = 0;
      const c2Repeat = await syncTrackedSaeOrders(db, mockSaeClient, [orderExpire], {
        nowMs: t1 + 60_000,
      });
      assert.equal(c2Repeat.checked, 0);
      assert.equal(c2Repeat.finalizedSaved, 0);

      // Cycle 3 (+45 min): ORD-EXP is STILL in open list -> renewed beyond old 30 min limit, still TRACKING
      const t45m = t0 + 45 * 60 * 1000;
      const c3Renew = await syncTrackedSaeOrders(db, mockSaeClient, [orderExpire], { nowMs: t45m });
      assert.equal(c3Renew.checked, 0);
      assert.equal(c3Renew.expiredStopped, 0);
      assert.equal(c3Renew.activeTracking, 1);

      // Cycle 4 (+25 h after renewal while missing from open list): ORD-EXP checked once, still CREADA -> marked EXPIRED
      const t2 = t45m + SAE_ORDER_WATCH_WINDOW_MS + 60_000;
      detailsById.set(
        'ORD-EXP',
        normalizeSaeOrderDetail({
          id_orden: 'ORD-EXP',
          nro_orden: 'WM20003',
          status_orden: 'CREADA',
          fecha_orden: '2026-12-14',
          hora_emi: '10:00:00',
        })
      );
      const c4 = await syncTrackedSaeOrders(db, mockSaeClient, [], { nowMs: t2 });
      assert.equal(c4.checked, 1);
      assert.equal(c4.expiredStopped, 1);
      assert.equal(c4.activeTracking, 0);
      assert.deepEqual(detailCalls, ['ORD-EXP']);

      // Subsequent cycle: if ORD-EXP reappears in open list, it is re-activated into TRACKING and saved once finalized
      detailCalls.length = 0;
      const c5Revive = await syncTrackedSaeOrders(db, mockSaeClient, [orderExpire], {
        nowMs: t2 + 60_000,
      });
      assert.equal(c5Revive.trackedAdded, 1);
      assert.equal(c5Revive.activeTracking, 1);

      // Cancel ORD-EXP cleanly so final listing assertion below stays at 1 saved order
      detailsById.set(
        'ORD-EXP',
        normalizeSaeOrderDetail({
          id_orden: 'ORD-EXP',
          nro_orden: 'WM20003',
          status_orden: 'CANCELADA',
          fecha_orden: '2026-12-14',
          hora_emi: '10:00:00',
        })
      );
      const c6Cleanup = await syncTrackedSaeOrders(db, mockSaeClient, [], { nowMs: t2 + 120_000 });
      assert.equal(c6Cleanup.cancelledStopped, 1);
      assert.equal(c6Cleanup.activeTracking, 0);

      // Only the 1 FINALIZADA order exists in ordenes_sae
      const listed = await listOrdenesSae(db);
      assert.equal(listed.data.length, 1);
      assert.equal(listed.data[0].nroOrden, 'WM20001');
      assert.equal(listed.data[0].analistaId, 3);
      assert.equal(listed.data[0].analistaNombre, 'David Moro');
      assert.equal(listed.data[0].horaInicio, '10:00:00');
      assert.equal(listed.data[0].horaFinalizacion, '10:09:30');
      assert.equal(listed.data[0].tiempoTranscurridoMin, 9);
      assert.equal(listed.data[0].tiempoTranscurridoTexto, '9 min 30 seg');
      assert.equal(listed.stats.total, 1);
      assert.equal(listed.stats.withinSla, 1);
      assert.equal(listed.stats.avgTexto, '9 min 30 seg');
      assert.equal(listed.stats.activeTracking, 0);
      assert.equal(listed.stats.cancelledTracking, 2);
      assert.equal(listed.stats.expiredTracking, 0);
    } finally {
      close();
    }
  });

  it('enforces admin-only access on GET /api/ordenes-sae and tracks during scheduled cron even without Push', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const orderOpen = makeOrder({ idOrden: 'ORD-CRON-1', nroOrden: 'WM21001' });
    let openBatch = [orderOpen];
    let fetchDetalleCalls = 0;

    const env = {
      DB: db,
      CORS_ALLOWED_ORIGINS: '*',
      SAE_CLIENT: {
        async keepAlive() {
          return { ok: true };
        },
        async fetchAsignarImprimirOrdenes() {
          return {
            orders: openBatch,
            totalCount: openBatch.length,
            returnedCount: openBatch.length,
            truncated: false,
            fetchedAt: '2026-12-14T15:00:00.000Z',
            fromCache: false,
          };
        },
        async fetchOrderDetailById(id) {
          fetchDetalleCalls += 1;
          return normalizeSaeOrderDetail({
            id_orden: id,
            nro_orden: 'WM21001',
            nombrecli: 'Usuario',
            apellidocli: 'Cron',
            status_orden: 'FINALIZADA',
            nombre_grupo: 'Revisiones NOC',
            fecha_orden: '2026-12-14',
            hora_emi: '10:00:00',
            fecha_final: '2026-12-14',
            hora_fin: '10:07:00',
            login_fin: 'WVDAVID',
          });
        },
        async fetchSaeUsersMap() {
          return new Map([
            ['WVDAVID', { login: 'WVDAVID', nombre: 'DAVID', apellido: 'MORO', fullName: 'DAVID MORO' }],
          ]);
        },
      },
    };

    try {
      // 1) Scheduled tick registers ORD-CRON-1 into tracking
      await worker.scheduled({ scheduledTime: 0 }, env, {});
      assert.equal(fetchDetalleCalls, 0);

      // 2) Next scheduled tick after ORD-CRON-1 disappears from open list -> finalizes & inserts
      openBatch = [];
      await worker.scheduled({ scheduledTime: 120_000 }, env, {});
      assert.equal(fetchDetalleCalls, 1);

      // Non-admin request must fail with 403 ADMIN_ONLY
      const unauthRes = await worker.fetch(
        new Request('https://registro-noc.workers.dev/api/ordenes-sae', { method: 'GET' }),
        env
      );
      assert.equal(unauthRes.status, 403);
      assert.equal((await unauthRes.json()).code, 'ADMIN_ONLY');

      const analistaRes = await worker.fetch(
        new Request('https://registro-noc.workers.dev/api/ordenes-sae', {
          method: 'GET',
          headers: { 'X-Noc-Role': 'analista' },
        }),
        env
      );
      assert.equal(analistaRes.status, 403);

      // Admin request with sync=1 syncs on demand and returns sync summary
      openBatch = [makeOrder({ idOrden: 'ORD-CRON-2', nroOrden: 'WM21002' })];
      const syncRes = await worker.fetch(
        new Request('https://registro-noc.workers.dev/api/ordenes-sae?sync=1', {
          method: 'GET',
          headers: { 'X-Noc-Role': 'admin' },
        }),
        env
      );
      assert.equal(syncRes.status, 200);
      const syncBody = await syncRes.json();
      assert.equal(syncBody.sync?.attempted, true);
      assert.equal(syncBody.sync?.ok, true);
      assert.equal(syncBody.sync?.trackedAdded, 1);

      // Admin request succeeds and supports filters
      const adminRes = await worker.fetch(
        new Request('https://registro-noc.workers.dev/api/ordenes-sae?q=WM21001&analista_id=3', {
          method: 'GET',
          headers: { 'X-Noc-Role': 'admin' },
        }),
        env
      );
      assert.equal(adminRes.status, 200);
      const body = await adminRes.json();
      assert.equal(body.ok, true);
      assert.equal(body.data.length, 1);
      assert.equal(body.data[0].nroOrden, 'WM21001');
      assert.equal(body.data[0].tiempoTranscurridoTexto, '7 min 0 seg');
    } finally {
      close();
    }
  });

  it('re-formats legacy stored rows with tiempoTranscurridoSeg and evaluates 900s vs 901s SLA boundary', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    try {
      await ensureOrdenesSaeTables(db);
      await db
        .prepare('INSERT INTO ordenes_sae (descripcion, analista_id, fecha_registro) VALUES (?, ?, ?)')
        .bind(
          JSON.stringify({
            idOrden: 'LEG-1',
            nroOrden: 'WM90001',
            statusOrden: 'FINALIZADA',
            tiempoTranscurridoSeg: 570,
            tiempoTranscurridoMin: 9,
            tiempoTranscurridoTexto: '9 min',
          }),
          3,
          '2026-12-14 10:10:00'
        )
        .run();
      await db
        .prepare('INSERT INTO ordenes_sae (descripcion, analista_id, fecha_registro) VALUES (?, ?, ?)')
        .bind(
          JSON.stringify({
            idOrden: 'SLA-OK',
            nroOrden: 'WM90002',
            statusOrden: 'FINALIZADA',
            tiempoTranscurridoSeg: 900,
            tiempoTranscurridoMin: 15,
            tiempoTranscurridoTexto: '15 min',
          }),
          3,
          '2026-12-14 10:20:00'
        )
        .run();
      await db
        .prepare('INSERT INTO ordenes_sae (descripcion, analista_id, fecha_registro) VALUES (?, ?, ?)')
        .bind(
          JSON.stringify({
            idOrden: 'SLA-OUT',
            nroOrden: 'WM90003',
            statusOrden: 'FINALIZADA',
            tiempoTranscurridoSeg: 901,
            tiempoTranscurridoMin: 15,
            tiempoTranscurridoTexto: '15 min',
          }),
          3,
          '2026-12-14 10:30:00'
        )
        .run();

      const listed = await listOrdenesSae(db);
      assert.equal(listed.data.length, 3);
      const byNro = new Map(listed.data.map((r) => [r.nroOrden, r]));
      assert.equal(byNro.get('WM90001').tiempoTranscurridoTexto, '9 min 30 seg');
      assert.equal(byNro.get('WM90002').tiempoTranscurridoTexto, '15 min 0 seg');
      assert.equal(byNro.get('WM90003').tiempoTranscurridoTexto, '15 min 1 seg');
      assert.equal(listed.stats.withinSla, 2);
      assert.equal(listed.stats.outsideSla, 1);
      assert.equal(listed.stats.avgSeconds, 790);
      assert.equal(listed.stats.avgTexto, '13 min 10 seg');
    } finally {
      close();
    }
  });
});
