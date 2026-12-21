import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createD1Mock } from './helpers/d1Mock.js';
import worker from '../worker/index.js';

function makeRequest(
  urlPath,
  { method = 'GET', body, token, origin = 'https://noc.example', headers: extraHeaders = {} } = {}
) {
  const headers = new Headers({
    Accept: 'application/json',
    ...extraHeaders,
  });
  if (origin) headers.set('Origin', origin);
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const init = { method, headers };
  if (body !== undefined) {
    headers.set('Content-Type', 'application/json');
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  return new Request(`https://registro-noc.workers.dev${urlPath}`, init);
}

function makeEnv(db, overrides = {}) {
  return {
    DB: db,
    CORS_ALLOWED_ORIGINS: '*',
    AUTH_TOKEN_SECRET: 'test-secret-key-for-derivaciones',
    SAE_CLIENT: {
      async fetchAsignarImprimirOrdenes() {
        return { orders: [], totalCount: 0, returnedCount: 0, truncated: false, fetchedAt: '', fromCache: true };
      },
    },
    ADMINOLT_CLIENT: {
      async fetchMonitorSnapshot() {
        return { olts: [], hubOnus: [], excludedCount: 0, fetchedAt: '', fromCache: true };
      },
    },
    ...overrides,
  };
}

async function loginAs(env, clave, scope = 'noc') {
  const res = await worker.fetch(
    makeRequest('/api/auth/login', {
      method: 'POST',
      body: { clave, scope },
    }),
    env
  );
  const json = await res.json();
  return { status: res.status, json };
}

async function seedTechniciansAndReport(env) {
  const adminLogin = await loginAs(env, 'wave2026', 'noc');
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.json.token;

  const analistaLogin = await loginAs(env, 'wave123', 'noc');
  assert.equal(analistaLogin.status, 200);
  const analistaToken = analistaLogin.json.token;

  const superLogin = await loginAs(env, '31241', 'noc');
  assert.equal(superLogin.status, 200);
  const superToken = superLogin.json.token;

  const createTechA = await worker.fetch(
    makeRequest('/api/usuarios', {
      method: 'POST',
      token: adminToken,
      body: { nombre: 'Técnico Planta A', rol: 'tecnico', area: 'Planta Externa', clave: 'techa2026' },
    }),
    env
  );
  assert.equal(createTechA.status, 201);
  const techA = (await createTechA.json()).data;

  const createTechB = await worker.fetch(
    makeRequest('/api/usuarios', {
      method: 'POST',
      token: adminToken,
      body: { nombre: 'Técnico Fibra B', rol: 'tecnico', area: 'Empalme', clave: 'techb2026' },
    }),
    env
  );
  assert.equal(createTechB.status, 201);
  const techB = (await createTechB.json()).data;

  const techALogin = await loginAs(env, 'techa2026', 'tecnico');
  assert.equal(techALogin.status, 200);
  const techAToken = techALogin.json.token;

  const techBLogin = await loginAs(env, 'techb2026', 'tecnico');
  assert.equal(techBLogin.status, 200);
  const techBToken = techBLogin.json.token;

  const createReport = async (overrides = {}) => {
    const res = await worker.fetch(
      makeRequest('/api/registros', {
        method: 'POST',
        token: analistaToken,
        body: {
          estado: 'INICIO',
          analista: 'David Moro',
          fecha: '2026-12-15',
          hora: '09:30',
          tipoFalla: 'Avería de Red',
          olt: 'HUB-CARUPANO',
          tarjeta: '3',
          pon: '12',
          cajaNap: 'NAP-C01',
          coordenadasNap: '10.66,-63.25',
          usuarios: 24,
          ticket: 'TK-9001',
          observacion: 'Corte de fibra troncal',
          ...overrides,
        },
      }),
      env
    );
    assert.equal(res.status, 201);
    return res.json();
  };

  return {
    adminToken,
    analistaToken,
    superToken,
    techA,
    techB,
    techAToken,
    techBToken,
    createReport,
  };
}

describe('worker derivaciones, atomic remit, and technician isolation', () => {
  it('remits an active INICIO report atomically, creates FINALIZACION + derivacion, and lists destinos', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const env = makeEnv(db);

    try {
      const ctx = await seedTechniciansAndReport(env);
      const createdReg = await ctx.createReport();
      const corr = createdReg.corr;

      const destinosRes = await worker.fetch(
        makeRequest('/api/derivaciones/destinos', { token: ctx.analistaToken }),
        env
      );
      assert.equal(destinosRes.status, 200);
      const destinosJson = await destinosRes.json();
      assert.equal(destinosJson.ok, true);
      assert.equal(destinosJson.data.length, 2);
      assert.deepEqual(
        destinosJson.data.map((t) => t.nombre),
        ['Técnico Fibra B', 'Técnico Planta A']
      );

      const remitRes = await worker.fetch(
        makeRequest('/api/derivaciones', {
          method: 'POST',
          token: ctx.analistaToken,
          body: {
            corr,
            tecnicoUsuarioId: ctx.techA.id,
            observacionDerivacion: 'Verificar empalme en manga principal',
          },
        }),
        env
      );
      assert.equal(remitRes.status, 201);
      const remitJson = await remitRes.json();
      assert.equal(remitJson.ok, true);
      assert.equal(remitJson.registroFinalizado.estado, 'FINALIZACION');
      assert.equal(remitJson.registroFinalizado.id, `EV-F-${corr}`);
      assert.equal(remitJson.data.registroId, remitJson.registroFinalizado.dbId);
      assert.equal(remitJson.data.correlativo, corr);
      assert.equal(remitJson.data.tecnicoUsuarioId, ctx.techA.id);
      assert.equal(remitJson.data.areaDerivada, 'Planta Externa');
      assert.equal(remitJson.data.remitidoPor, 'Analista NOC');
      assert.equal(remitJson.data.observacionDerivacion, 'Verificar empalme en manga principal');
      assert.equal(remitJson.data.estado, 'PENDIENTE');
      assert.ok(remitJson.data.fechaDerivacion);

      const regRows = await db
        .prepare('SELECT id, id_evento, estado FROM registros ORDER BY id ASC')
        .all();
      assert.equal(regRows.results.length, 2);
      assert.equal(regRows.results[1].estado, 'FINALIZACION');
      assert.equal(regRows.results[1].id_evento, `EV-F-${corr}`);

      const derivRow = await db
        .prepare('SELECT * FROM derivaciones WHERE id = ?')
        .bind(remitJson.data.id)
        .first();
      assert.equal(Number(derivRow.registro_id), remitJson.registroFinalizado.dbId);
      assert.equal(derivRow.observacion_derivacion, 'Verificar empalme en manga principal');
      assert.equal(derivRow.area_derivada, 'Planta Externa');
      assert.equal(derivRow.remitido_por, 'Analista NOC');
      assert.equal(derivRow.estado, 'PENDIENTE');
    } finally {
      close();
    }
  });

  it('rejects duplicate, already-finalized, and concurrent remissions with 409 EVENT_ALREADY_FINALIZED', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const env = makeEnv(db);

    try {
      const ctx = await seedTechniciansAndReport(env);
      const report1 = await ctx.createReport({ ticket: 'TK-9010' });
      const report2 = await ctx.createReport({ ticket: 'TK-9011' });
      const report3 = await ctx.createReport({ ticket: 'TK-9012' });

      // 1) Sequential duplicate remit
      const firstRemit = await worker.fetch(
        makeRequest('/api/derivaciones', {
          method: 'POST',
          token: ctx.analistaToken,
          body: {
            registroId: report1.data.dbId,
            tecnicoUsuarioId: ctx.techA.id,
            observacionDerivacion: 'Primer envío',
          },
        }),
        env
      );
      assert.equal(firstRemit.status, 201);

      const secondRemit = await worker.fetch(
        makeRequest('/api/derivaciones', {
          method: 'POST',
          token: ctx.analistaToken,
          body: {
            corr: report1.corr,
            tecnicoUsuarioId: ctx.techB.id,
            observacionDerivacion: 'Segundo envío duplicado',
          },
        }),
        env
      );
      assert.equal(secondRemit.status, 409);
      assert.equal((await secondRemit.json()).code, 'EVENT_ALREADY_FINALIZED');

      // 2) Already finalized via /api/registros before remit attempt
      const manualFin = await worker.fetch(
        makeRequest('/api/registros', {
          method: 'POST',
          token: ctx.analistaToken,
          body: {
            id: report2.id,
            estado: 'FINALIZACION',
            fecha: '2026-12-15',
            hora: '09:30',
            horaAccion: '10:00',
            tipoFalla: 'Avería de Red',
            olt: 'HUB-CARUPANO',
            observacionActualizacion: 'Cerrado directo en NOC',
          },
        }),
        env
      );
      assert.equal(manualFin.status, 201);

      const remitOnFinalized = await worker.fetch(
        makeRequest('/api/derivaciones', {
          method: 'POST',
          token: ctx.analistaToken,
          body: {
            corr: report2.corr,
            tecnicoUsuarioId: ctx.techA.id,
            observacionDerivacion: 'Intento sobre evento finalizado',
          },
        }),
        env
      );
      assert.equal(remitOnFinalized.status, 409);
      assert.equal((await remitOnFinalized.json()).code, 'EVENT_ALREADY_FINALIZED');

      // 3) Concurrent double-click remit on report3
      const [concA, concB] = await Promise.all([
        worker.fetch(
          makeRequest('/api/derivaciones', {
            method: 'POST',
            token: ctx.analistaToken,
            body: {
              corr: report3.corr,
              tecnicoUsuarioId: ctx.techA.id,
              observacionDerivacion: 'Click concurrente A',
            },
          }),
          env
        ),
        worker.fetch(
          makeRequest('/api/derivaciones', {
            method: 'POST',
            token: ctx.analistaToken,
            body: {
              corr: report3.corr,
              tecnicoUsuarioId: ctx.techB.id,
              observacionDerivacion: 'Click concurrente B',
            },
          }),
          env
        ),
      ]);

      const statuses = [concA.status, concB.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [201, 409]);
      const conflictRes = concA.status === 409 ? concA : concB;
      assert.equal((await conflictRes.json()).code, 'EVENT_ALREADY_FINALIZED');

      const finCountReport3 = await db
        .prepare("SELECT COUNT(*) AS total FROM registros WHERE id_evento = ? AND estado = 'FINALIZACION'")
        .bind(`EV-F-${report3.corr}`)
        .first();
      assert.equal(Number(finCountReport3.total), 1);

      const derivCountReport3 = await db
        .prepare('SELECT COUNT(*) AS total FROM derivaciones WHERE correlativo = ?')
        .bind(report3.corr)
        .first();
      assert.equal(Number(derivCountReport3.total), 1);
    } finally {
      close();
    }
  });

  it('allows remitting a reopened event that had a prior FINALIZACION but no derivacion', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const env = makeEnv(db);

    try {
      const ctx = await seedTechniciansAndReport(env);
      const report = await ctx.createReport({ ticket: 'TK-9099' });

      const firstFin = await worker.fetch(
        makeRequest('/api/registros', {
          method: 'POST',
          token: ctx.analistaToken,
          body: {
            id: report.id,
            estado: 'FINALIZACION',
            fecha: '2026-12-20',
            hora: '10:11',
            fechaAccion: '2026-12-20',
            horaAccion: '11:58',
            tipoFalla: 'Avería de Red',
            olt: 'HUB-CARUPANO',
            observacionActualizacion: 'Cierre temporal',
          },
        }),
        env
      );
      assert.equal(firstFin.status, 201);

      const reopened = await worker.fetch(
        makeRequest('/api/registros', {
          method: 'POST',
          token: ctx.analistaToken,
          body: {
            id: report.id,
            estado: 'ACTUALIZACION',
            fecha: '2026-12-20',
            hora: '10:11',
            fechaAccion: '2026-12-20',
            horaAccion: '12:02',
            tipoFalla: 'Avería de Red',
            olt: 'HUB-CARUPANO',
            observacionActualizacion: 'Falla volvió a presentarse',
          },
        }),
        env
      );
      assert.equal(reopened.status, 201);

      const remitRes = await worker.fetch(
        makeRequest('/api/derivaciones', {
          method: 'POST',
          token: ctx.analistaToken,
          body: {
            corr: report.corr,
            tecnicoUsuarioId: ctx.techA.id,
            observacionDerivacion: 'Se remite tras reapertura',
          },
        }),
        env
      );
      assert.equal(remitRes.status, 201);
      const remitJson = await remitRes.json();
      assert.equal(remitJson.registroFinalizado.estado, 'FINALIZACION');
      assert.equal(remitJson.data.correlativo, report.corr);
    } finally {
      close();
    }
  });

  it('lists derivaciones for NOC roles with stats and filters (estado, tecnico_usuario_id, q, month)', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const env = makeEnv(db);

    try {
      const ctx = await seedTechniciansAndReport(env);
      const r1 = await ctx.createReport({ cajaNap: 'NAP-ALFA', ticket: 'TK-101' });
      const r2 = await ctx.createReport({ cajaNap: 'NAP-BETA', ticket: 'TK-202' });

      const d1Res = await worker.fetch(
        makeRequest('/api/derivaciones', {
          method: 'POST',
          token: ctx.analistaToken,
          body: {
            corr: r1.corr,
            tecnicoUsuarioId: ctx.techA.id,
            observacionDerivacion: 'Revisar potencia óptica',
          },
        }),
        env
      );
      assert.equal(d1Res.status, 201);
      const d1 = (await d1Res.json()).data;

      const d2Res = await worker.fetch(
        makeRequest('/api/derivaciones', {
          method: 'POST',
          token: ctx.adminToken,
          body: {
            corr: r2.corr,
            tecnicoUsuarioId: ctx.techB.id,
            observacionDerivacion: 'Cambiar splitter',
          },
        }),
        env
      );
      assert.equal(d2Res.status, 201);

      // Technician A moves d1 to EN_PROCESO
      const patchRes = await worker.fetch(
        makeRequest(`/api/tecnico/derivaciones/${d1.id}`, {
          method: 'PATCH',
          token: ctx.techAToken,
          body: { estado: 'EN_PROCESO', observacionArea: 'En sitio' },
        }),
        env
      );
      assert.equal(patchRes.status, 200);

      // NOC analista, admin, superadmin can list
      for (const token of [ctx.analistaToken, ctx.adminToken, ctx.superToken]) {
        const listRes = await worker.fetch(makeRequest('/api/derivaciones', { token }), env);
        assert.equal(listRes.status, 200);
        const listJson = await listRes.json();
        assert.equal(listJson.ok, true);
        assert.equal(listJson.data.length, 2);
        assert.deepEqual(listJson.stats, {
          total: 2,
          pendiente: 1,
          enProceso: 1,
          resuelto: 0,
          ocultos: 0,
        });
      }

      // Filter by estado
      const byEstado = await worker.fetch(
        makeRequest('/api/derivaciones?estado=EN_PROCESO', { token: ctx.analistaToken }),
        env
      );
      const byEstadoJson = await byEstado.json();
      assert.equal(byEstadoJson.data.length, 1);
      assert.equal(byEstadoJson.data[0].id, d1.id);
      assert.equal(byEstadoJson.stats.total, 2);

      // Filter by tecnico_usuario_id
      const byTech = await worker.fetch(
        makeRequest(`/api/derivaciones?tecnico_usuario_id=${ctx.techB.id}`, { token: ctx.analistaToken }),
        env
      );
      const byTechJson = await byTech.json();
      assert.equal(byTechJson.data.length, 1);
      assert.equal(byTechJson.data[0].tecnicoUsuarioId, ctx.techB.id);

      // Filter by q
      const byQ = await worker.fetch(
        makeRequest('/api/derivaciones?q=NAP-BETA', { token: ctx.analistaToken }),
        env
      );
      const byQJson = await byQ.json();
      assert.equal(byQJson.data.length, 1);
      assert.equal(byQJson.data[0].cajaNap, 'NAP-BETA');

      // Filter by month (current Caracas month vs non-matching month)
      const currentMonth = d1.fechaDerivacion.slice(0, 7);
      const byMonth = await worker.fetch(
        makeRequest(`/api/derivaciones?month=${currentMonth}`, { token: ctx.analistaToken }),
        env
      );
      assert.equal((await byMonth.json()).data.length, 2);

      const byOtherMonth = await worker.fetch(
        makeRequest('/api/derivaciones?month=2020-01', { token: ctx.analistaToken }),
        env
      );
      const byOtherMonthJson = await byOtherMonth.json();
      assert.equal(byOtherMonthJson.data.length, 0);
      assert.deepEqual(byOtherMonthJson.stats, {
        total: 0,
        pendiente: 0,
        enProceso: 0,
        resuelto: 0,
        ocultos: 0,
      });
    } finally {
      close();
    }
  });

  it('scopes GET /api/tecnico/derivaciones strictly to the authenticated technician', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const env = makeEnv(db);

    try {
      const ctx = await seedTechniciansAndReport(env);
      const rA = await ctx.createReport({ cajaNap: 'NAP-SOLO-A' });
      const rB = await ctx.createReport({ cajaNap: 'NAP-SOLO-B' });

      await worker.fetch(
        makeRequest('/api/derivaciones', {
          method: 'POST',
          token: ctx.analistaToken,
          body: { corr: rA.corr, tecnicoUsuarioId: ctx.techA.id, observacionDerivacion: 'Para A' },
        }),
        env
      );
      await worker.fetch(
        makeRequest('/api/derivaciones', {
          method: 'POST',
          token: ctx.analistaToken,
          body: { corr: rB.corr, tecnicoUsuarioId: ctx.techB.id, observacionDerivacion: 'Para B' },
        }),
        env
      );

      const listA = await worker.fetch(
        makeRequest('/api/tecnico/derivaciones', { token: ctx.techAToken }),
        env
      );
      assert.equal(listA.status, 200);
      const jsonA = await listA.json();
      assert.equal(jsonA.data.length, 1);
      assert.equal(jsonA.data[0].tecnicoUsuarioId, ctx.techA.id);
      assert.equal(jsonA.data[0].cajaNap, 'NAP-SOLO-A');
      assert.deepEqual(jsonA.stats, {
        total: 1,
        pendiente: 1,
        enProceso: 0,
        resuelto: 0,
        ocultos: 0,
      });

      const listB = await worker.fetch(
        makeRequest('/api/tecnico/derivaciones', { token: ctx.techBToken }),
        env
      );
      assert.equal(listB.status, 200);
      const jsonB = await listB.json();
      assert.equal(jsonB.data.length, 1);
      assert.equal(jsonB.data[0].tecnicoUsuarioId, ctx.techB.id);
      assert.equal(jsonB.data[0].cajaNap, 'NAP-SOLO-B');
    } finally {
      close();
    }
  });

  it('allows technician to PATCH own derivation estado and observacionArea, and blocks patching others', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const env = makeEnv(db);

    try {
      const ctx = await seedTechniciansAndReport(env);
      const rA = await ctx.createReport();
      const createdRes = await worker.fetch(
        makeRequest('/api/derivaciones', {
          method: 'POST',
          token: ctx.analistaToken,
          body: {
            corr: rA.corr,
            tecnicoUsuarioId: ctx.techA.id,
            observacionDerivacion: 'Revisar conector',
          },
        }),
        env
      );
      const derivA = (await createdRes.json()).data;

      const patchEnProceso = await worker.fetch(
        makeRequest(`/api/tecnico/derivaciones/${derivA.id}`, {
          method: 'PATCH',
          token: ctx.techAToken,
          body: { estado: 'EN_PROCESO', observacionArea: 'En camino a nodo' },
        }),
        env
      );
      assert.equal(patchEnProceso.status, 200);
      const enProcesoJson = await patchEnProceso.json();
      assert.equal(enProcesoJson.data.estado, 'EN_PROCESO');
      assert.equal(enProcesoJson.data.observacionArea, 'En camino a nodo');
      assert.ok(enProcesoJson.data.registroAreaDerivada);

      const patchResuelto = await worker.fetch(
        makeRequest(`/api/tecnico/derivaciones/${derivA.id}`, {
          method: 'PATCH',
          token: ctx.techAToken,
          body: { estado: 'RESUELTO', observacionArea: 'Empalme fusionado y niveles OK' },
        }),
        env
      );
      assert.equal(patchResuelto.status, 200);
      const resueltoJson = await patchResuelto.json();
      assert.equal(resueltoJson.data.estado, 'RESUELTO');
      assert.equal(resueltoJson.data.observacionArea, 'Empalme fusionado y niveles OK');

      // Technician B cannot patch Technician A's derivation
      const patchByOther = await worker.fetch(
        makeRequest(`/api/tecnico/derivaciones/${derivA.id}`, {
          method: 'PATCH',
          token: ctx.techBToken,
          body: { estado: 'RESUELTO', observacionArea: 'Intento ajeno' },
        }),
        env
      );
      assert.equal(patchByOther.status, 403);
      assert.equal((await patchByOther.json()).code, 'FORBIDDEN_ROLE');

      // Invalid estado rejected with 400
      const invalidEstado = await worker.fetch(
        makeRequest(`/api/tecnico/derivaciones/${derivA.id}`, {
          method: 'PATCH',
          token: ctx.techAToken,
          body: { estado: 'CERRADO_INVALIDO', observacionArea: 'Test' },
        }),
        env
      );
      assert.equal(invalidEstado.status, 400);
    } finally {
      close();
    }
  });

  it('strictly blocks tecnico tokens from all NOC endpoints with 403 FORBIDDEN_ROLE and allows CORS Authorization', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const env = makeEnv(db);

    try {
      const ctx = await seedTechniciansAndReport(env);
      await ctx.createReport();

      const blockedPaths = [
        { path: '/api/noc/ordenes', method: 'GET' },
        { path: '/api/adminolt/status', method: 'GET' },
        { path: '/api/smartolt/status', method: 'GET' },
        { path: '/api/registros', method: 'GET' },
        { path: '/api/registros', method: 'POST', body: { estado: 'INICIO' } },
        { path: '/api/registros/0000001', method: 'GET' },
        { path: '/api/catalogs', method: 'GET' },
        { path: '/api/catalogs/analistas', method: 'POST', body: { nombre: 'Hacker' } },
        { path: '/api/cierres', method: 'GET' },
        { path: '/api/cierres/export', method: 'GET' },
        { path: '/api/ordenes-sae', method: 'GET' },
        { path: '/api/stats', method: 'GET' },
        { path: '/api/next-id', method: 'GET' },
        { path: '/api/usuarios', method: 'GET' },
        { path: '/api/derivaciones', method: 'GET' },
        { path: '/api/derivaciones/destinos', method: 'GET' },
      ];

      for (const endpoint of blockedPaths) {
        const res = await worker.fetch(
          makeRequest(endpoint.path, {
            method: endpoint.method,
            token: ctx.techAToken,
            body: endpoint.body,
          }),
          env
        );
        assert.equal(
          res.status,
          403,
          `Expected 403 for tecnico calling ${endpoint.method} ${endpoint.path}, got ${res.status}`
        );
        const json = await res.json();
        assert.equal(json.code, 'FORBIDDEN_ROLE');
      }

      // Allowed endpoints for tecnico + CORS preflight check
      const meRes = await worker.fetch(makeRequest('/api/auth/me', { token: ctx.techAToken }), env);
      assert.equal(meRes.status, 200);
      assert.equal((await meRes.json()).user.rol, 'tecnico');

      const healthRes = await worker.fetch(makeRequest('/api/health', { token: ctx.techAToken }), env);
      assert.equal(healthRes.status, 200);

      const publicKeyRes = await worker.fetch(
        makeRequest('/api/push/public-key', { token: ctx.techAToken }),
        env
      );
      assert.equal(publicKeyRes.status, 200);

      const corsOpt = await worker.fetch(
        makeRequest('/api/tecnico/derivaciones/1', { method: 'OPTIONS' }),
        env
      );
      assert.equal(corsOpt.status, 204);
      const allowHeaders = corsOpt.headers.get('Access-Control-Allow-Headers') || '';
      assert.ok(allowHeaders.includes('Authorization'));
      const allowMethods = corsOpt.headers.get('Access-Control-Allow-Methods') || '';
      assert.ok(allowMethods.includes('PATCH'));

      // Verify DB-level UNIQUE index uq_derivaciones_correlativo enforces uniqueness across isolates
      const regForUnique = await worker.fetch(
        makeRequest('/api/registros', {
          method: 'POST',
          token: ctx.analistaToken,
          body: {
            estado: 'INICIO',
            fecha: '2026-12-15',
            hora: '12:00',
            tipoFalla: 'Avería de Red',
            olt: 'HUB-CARUPANO',
            observacion: 'Prueba unique',
          },
        }),
        env
      );
      assert.equal(regForUnique.status, 201);
      const regUniqueBody = await regForUnique.json();
      const remitUniqueRes = await worker.fetch(
        makeRequest('/api/derivaciones', {
          method: 'POST',
          token: ctx.analistaToken,
          body: {
            corr: regUniqueBody.corr,
            tecnicoUsuarioId: ctx.techA.id,
            observacionDerivacion: 'Primera',
          },
        }),
        env
      );
      assert.equal(remitUniqueRes.status, 201);
      await assert.rejects(
        () =>
          db
            .prepare(
              'INSERT INTO derivaciones (registro_id, correlativo, tecnico_usuario_id, observacion_derivacion, area_derivada, remitido_por, estado) VALUES (?, ?, ?, ?, ?, ?, ?)'
            )
            .bind(
              regUniqueBody.data.dbId,
              regUniqueBody.corr,
              ctx.techA.id,
              'Duplicada directa',
              'Zona Norte',
              'Analista NOC',
              'PENDIENTE'
            )
            .run(),
        /UNIQUE/i
      );

      // Verify POST /api/tecnico/derivaciones/visto + PATCH { recibido: true } stamp vistoAt and recibidoAt cleanly
      const listUniqueTechA = await worker.fetch(
        makeRequest('/api/tecnico/derivaciones', { token: ctx.techAToken }),
        env
      );
      const listUniqueJson = await listUniqueTechA.json();
      const targetItem = listUniqueJson.data.find((d) => d.correlativo === regUniqueBody.corr);
      assert.ok(targetItem);
      assert.equal(targetItem.vistoAt, null);
      assert.equal(targetItem.recibidoAt, null);

      // Technician B cannot mark Technician A's derivation as visto
      const vistoByB = await worker.fetch(
        makeRequest('/api/tecnico/derivaciones/visto', {
          method: 'POST',
          token: ctx.techBToken,
          body: { ids: [targetItem.id] },
        }),
        env
      );
      assert.equal(vistoByB.status, 200);
      assert.equal((await vistoByB.json()).updatedCount, 0);

      // Technician A marks as visto -> sets vistoAt once and preserves first-seen value on repeat
      const vistoByA1 = await worker.fetch(
        makeRequest('/api/tecnico/derivaciones/visto', {
          method: 'POST',
          token: ctx.techAToken,
          body: { ids: [targetItem.id] },
        }),
        env
      );
      assert.equal(vistoByA1.status, 200);
      const vistoJson1 = await vistoByA1.json();
      assert.equal(vistoJson1.updatedCount, 1);
      assert.ok(vistoJson1.vistoAt);

      const vistoByA2 = await worker.fetch(
        makeRequest('/api/tecnico/derivaciones/visto', {
          method: 'POST',
          token: ctx.techAToken,
          body: { ids: [targetItem.id] },
        }),
        env
      );
      assert.equal(vistoByA2.status, 200);
      assert.equal((await vistoByA2.json()).updatedCount, 0);

      // Technician A adds comment without changing estado -> stays PENDIENTE and recibidoAt = null
      const commentOnlyRes = await worker.fetch(
        makeRequest(`/api/tecnico/derivaciones/${targetItem.id}`, {
          method: 'PATCH',
          token: ctx.techAToken,
          body: { observacionArea: 'Cuadrilla en camino al sitio' },
        }),
        env
      );
      assert.equal(commentOnlyRes.status, 200);
      const commentOnlyJson = await commentOnlyRes.json();
      assert.equal(commentOnlyJson.data.estado, 'PENDIENTE');
      assert.equal(commentOnlyJson.data.observacionArea, 'Cuadrilla en camino al sitio');
      assert.equal(commentOnlyJson.data.recibidoAt, null);

      // Technician A confirms receipt with single-button payload { estado: 'EN_PROCESO', recibido: true }
      const confirmRes = await worker.fetch(
        makeRequest(`/api/tecnico/derivaciones/${targetItem.id}`, {
          method: 'PATCH',
          token: ctx.techAToken,
          body: { estado: 'EN_PROCESO', recibido: true },
        }),
        env
      );
      assert.equal(confirmRes.status, 200);
      const confirmJson = await confirmRes.json();
      assert.equal(confirmJson.data.estado, 'EN_PROCESO');
      assert.equal(confirmJson.data.vistoAt, vistoJson1.vistoAt);
      assert.ok(confirmJson.data.recibidoAt);

      // Technician A finalizes order with { estado: 'RESUELTO', finalizado: true }
      const finalizeRes = await worker.fetch(
        makeRequest(`/api/tecnico/derivaciones/${targetItem.id}`, {
          method: 'PATCH',
          token: ctx.techAToken,
          body: { estado: 'RESUELTO', finalizado: true },
        }),
        env
      );
      assert.equal(finalizeRes.status, 200);
      const finalizeJson = await finalizeRes.json();
      assert.equal(finalizeJson.data.estado, 'RESUELTO');
      assert.equal(finalizeJson.data.vistoAt, vistoJson1.vistoAt);
      assert.equal(finalizeJson.data.recibidoAt, confirmJson.data.recibidoAt);
      assert.ok(finalizeJson.data.registroAreaDerivada);

      // NOC GET /api/derivaciones exposes vistoAt and recibidoAt
      const nocRemRes = await worker.fetch(
        makeRequest(`/api/derivaciones?q=${encodeURIComponent(regUniqueBody.corr)}`, {
          token: ctx.analistaToken,
        }),
        env
      );
      assert.equal(nocRemRes.status, 200);
      const nocRemJson = await nocRemRes.json();
      const nocItem = nocRemJson.data.find((d) => d.id === targetItem.id);
      assert.ok(nocItem);
      assert.equal(nocItem.vistoAt, vistoJson1.vistoAt);
      assert.equal(nocItem.recibidoAt, confirmJson.data.recibidoAt);
    } finally {
      close();
    }
  });

  it('allows ONLY superadmin to edit, hide/show, and delete derivations while isolating hidden rows from NOC & technicians', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    try {
      const env = makeEnv(db);
      const ctx = await seedTechniciansAndReport(env);
      const rep = await ctx.createReport();

      const remitRes = await worker.fetch(
        makeRequest('/api/derivaciones', {
          method: 'POST',
          token: ctx.analistaToken,
          body: {
            corr: rep.corr,
            tecnicoUsuarioId: ctx.techA.id,
            observacionDerivacion: 'Revisar empalme inicial',
          },
        }),
        env
      );
      assert.equal(remitRes.status, 201);
      const derivId = (await remitRes.json()).data.id;

      // Non-superadmin (admin & analista) get 403 on PUT & DELETE /api/derivaciones/:id
      for (const token of [ctx.adminToken, ctx.analistaToken]) {
        const denyPut = await worker.fetch(
          makeRequest(`/api/derivaciones/${derivId}`, {
            method: 'PUT',
            token,
            body: { oculto: true },
          }),
          env
        );
        assert.equal(denyPut.status, 403);
        assert.equal((await denyPut.json()).code, 'FORBIDDEN_ROLE');

        const denyDel = await worker.fetch(
          makeRequest(`/api/derivaciones/${derivId}`, {
            method: 'DELETE',
            token,
          }),
          env
        );
        assert.equal(denyDel.status, 403);
        assert.equal((await denyDel.json()).code, 'FORBIDDEN_ROLE');
      }

      // Superadmin edits technician, area, estado, observations
      const editRes = await worker.fetch(
        makeRequest(`/api/derivaciones/${derivId}`, {
          method: 'PUT',
          token: ctx.superToken,
          body: {
            tecnicoUsuarioId: ctx.techB.id,
            remitidoPor: 'Supervisor Superadmin',
            estado: 'EN_PROCESO',
            observacionDerivacion: 'Editado <script>alert(1)</script>',
            observacionArea: 'Cuadrilla B asignada',
          },
        }),
        env
      );
      assert.equal(editRes.status, 200);
      const editJson = await editRes.json();
      assert.equal(editJson.data.tecnicoUsuarioId, ctx.techB.id);
      assert.equal(editJson.data.areaDerivada, 'Empalme');
      assert.equal(editJson.data.remitidoPor, 'Supervisor Superadmin');
      assert.equal(editJson.data.estado, 'EN_PROCESO');
      assert.equal(editJson.data.observacionDerivacion, 'Editado <script>alert(1)</script>');
      assert.equal(editJson.data.observacionArea, 'Cuadrilla B asignada');
      assert.ok(editJson.data.recibidoAt);
      assert.equal(editJson.data.oculto, false);

      // Superadmin hides derivation -> excluded from normal NOC, admin?include_hidden=1, and technician
      const hideRes = await worker.fetch(
        makeRequest(`/api/derivaciones/${derivId}`, {
          method: 'PUT',
          token: ctx.superToken,
          body: { oculto: true },
        }),
        env
      );
      assert.equal(hideRes.status, 200);
      assert.equal((await hideRes.json()).data.oculto, true);

      const adminListHiddenAttempt = await worker.fetch(
        makeRequest('/api/derivaciones?include_hidden=1', { token: ctx.adminToken }),
        env
      );
      assert.equal(adminListHiddenAttempt.status, 200);
      const adminListJson = await adminListHiddenAttempt.json();
      assert.equal(adminListJson.data.some((d) => d.id === derivId), false);
      assert.equal(adminListJson.stats.total, 0);

      const techBListHidden = await worker.fetch(
        makeRequest('/api/tecnico/derivaciones', { token: ctx.techBToken }),
        env
      );
      assert.equal(techBListHidden.status, 200);
      assert.equal((await techBListHidden.json()).data.length, 0);

      const techPatchHidden = await worker.fetch(
        makeRequest(`/api/tecnico/derivaciones/${derivId}`, {
          method: 'PATCH',
          token: ctx.techBToken,
          body: { observacionArea: 'Intento oculto' },
        }),
        env
      );
      assert.equal(techPatchHidden.status, 404);

      const superListHidden = await worker.fetch(
        makeRequest('/api/derivaciones?include_hidden=1', { token: ctx.superToken }),
        env
      );
      assert.equal(superListHidden.status, 200);
      const superListJson = await superListHidden.json();
      assert.equal(superListJson.stats.ocultos, 1);
      assert.equal(superListJson.data.find((d) => d.id === derivId)?.oculto, true);

      // Superadmin unhides derivation -> reappears in NOC & technician portals
      const unhideRes = await worker.fetch(
        makeRequest(`/api/derivaciones/${derivId}`, {
          method: 'PUT',
          token: ctx.superToken,
          body: { oculto: false },
        }),
        env
      );
      assert.equal(unhideRes.status, 200);
      assert.equal((await unhideRes.json()).data.oculto, false);

      const techBListVisible = await worker.fetch(
        makeRequest('/api/tecnico/derivaciones', { token: ctx.techBToken }),
        env
      );
      assert.equal((await techBListVisible.json()).data.length, 1);

      // Superadmin deletes derivation -> 200 deleted, historical registros preserved
      const delRes = await worker.fetch(
        makeRequest(`/api/derivaciones/${derivId}`, {
          method: 'DELETE',
          token: ctx.superToken,
        }),
        env
      );
      assert.equal(delRes.status, 200);
      assert.equal((await delRes.json()).deleted, true);

      const afterDelSuper = await worker.fetch(
        makeRequest('/api/derivaciones?include_hidden=1', { token: ctx.superToken }),
        env
      );
      assert.equal((await afterDelSuper.json()).data.length, 0);

      const regStillExists = await db
        .prepare('SELECT COUNT(*) AS cnt FROM registros WHERE id_evento LIKE ?')
        .bind(`%${rep.corr}`)
        .first();
      assert.ok(Number(regStillExists.cnt) >= 2);
    } finally {
      close();
    }
  });

  it('shares department orders across same-area technicians, records recibidoPor/comentarioAt/extended fields, and persists JSON notifications for NOC', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const env = makeEnv(db);

    try {
      const ctx = await seedTechniciansAndReport(env);

      // Create a second technician in the SAME department ('Planta Externa') as techA
      const createTechA2 = await worker.fetch(
        makeRequest('/api/usuarios', {
          method: 'POST',
          token: ctx.adminToken,
          body: {
            nombre: 'Técnico Planta A2',
            rol: 'tecnico',
            area: 'Planta Externa',
            clave: 'techa2-2026',
          },
        }),
        env
      );
      assert.equal(createTechA2.status, 201);
      const techA2 = (await createTechA2.json()).data;
      const techA2Login = await loginAs(env, 'techa2-2026', 'tecnico');
      const techA2Token = techA2Login.json.token;

      // Create a report with ticket, acciones, etc., and remit it to techA (Planta Externa)
      const rep = await ctx.createReport({
        ticket: 'TK-9001',
        observacion: 'Fibra cortada en poste 12',
        acciones: 'Verificación de potencia en OLT',
      });
      const derivRes = await worker.fetch(
        makeRequest('/api/derivaciones', {
          method: 'POST',
          token: ctx.analistaToken,
          body: {
            corr: rep.corr,
            tecnicoUsuarioId: ctx.techA.id,
            observacionDerivacion: 'Atender empalme en campo',
            acciones: 'Verificación inicial NOC',
          },
        }),
        env
      );
      assert.equal(derivRes.status, 201);
      const deriv = (await derivRes.json()).data;

      // Tech A2 (same department 'Planta Externa') sees the derivation and extended fields
      const listA2 = await worker.fetch(
        makeRequest('/api/tecnico/derivaciones', { token: techA2Token }),
        env
      );
      assert.equal(listA2.status, 200);
      const listA2Json = await listA2.json();
      assert.equal(listA2Json.data.length, 1);
      assert.equal(listA2Json.data[0].id, deriv.id);
      assert.equal(listA2Json.data[0].ticket, 'TK-9001');
      assert.equal(listA2Json.data[0].acciones, 'Verificación inicial NOC');
      assert.equal(listA2Json.data[0].registroEstado, 'FINALIZACION');

      // Tech B (different department 'Empalme') still does NOT see it
      const listB = await worker.fetch(
        makeRequest('/api/tecnico/derivaciones', { token: ctx.techBToken }),
        env
      );
      assert.equal((await listB.json()).data.length, 0);

      // Tech A2 marks visto and recibido -> records recibidoPorNombre = 'Técnico Planta A2' and emits notification
      const vistoA2 = await worker.fetch(
        makeRequest('/api/tecnico/derivaciones/visto', {
          method: 'POST',
          token: techA2Token,
          body: { ids: [deriv.id] },
        }),
        env
      );
      assert.equal(vistoA2.status, 200);
      assert.equal((await vistoA2.json()).updatedCount, 1);

      const recibidoRes = await worker.fetch(
        makeRequest(`/api/tecnico/derivaciones/${deriv.id}`, {
          method: 'PATCH',
          token: techA2Token,
          body: { recibido: true },
        }),
        env
      );
      assert.equal(recibidoRes.status, 200);
      const recibidoData = (await recibidoRes.json()).data;
      assert.equal(recibidoData.estado, 'EN_PROCESO');
      assert.equal(recibidoData.recibidoPorUsuarioId, techA2.id);
      assert.equal(recibidoData.recibidoPorNombre, 'Técnico Planta A2');
      assert.ok(recibidoData.recibidoAt);

      // Tech A adds a comment -> records comentarioAt & comentarioPorNombre without overwriting recibidoPorNombre
      const commentRes = await worker.fetch(
        makeRequest(`/api/tecnico/derivaciones/${deriv.id}`, {
          method: 'PATCH',
          token: ctx.techAToken,
          body: { observacionArea: 'Cuadrilla en sitio revisando manga' },
        }),
        env
      );
      assert.equal(commentRes.status, 200);
      const commentData = (await commentRes.json()).data;
      assert.equal(commentData.recibidoPorNombre, 'Técnico Planta A2');
      assert.equal(commentData.comentarioPorNombre, 'Técnico Planta A');
      assert.ok(commentData.comentarioAt);

      // Tech A2 marks as finalizada
      const finRes = await worker.fetch(
        makeRequest(`/api/tecnico/derivaciones/${deriv.id}`, {
          method: 'PATCH',
          token: techA2Token,
          body: { finalizado: true },
        }),
        env
      );
      assert.equal(finRes.status, 200);
      assert.equal((await finRes.json()).data.estado, 'RESUELTO');

      // NOC sees recibidoPorNombre and comentarioAt in GET /api/derivaciones
      const nocDeriv = await worker.fetch(
        makeRequest('/api/derivaciones', { token: ctx.analistaToken }),
        env
      );
      assert.equal(nocDeriv.status, 200);
      const nocItem = (await nocDeriv.json()).data.find((d) => d.id === deriv.id);
      assert.equal(nocItem.recibidoPorNombre, 'Técnico Planta A2');
      assert.equal(nocItem.comentarioPorNombre, 'Técnico Planta A');
      assert.ok(nocItem.comentarioAt);

      // Technician is blocked from GET /api/notificaciones
      const denyNotifs = await worker.fetch(
        makeRequest('/api/notificaciones', { token: techA2Token }),
        env
      );
      assert.equal(denyNotifs.status, 403);

      // NOC can query GET /api/notificaciones (JSON records for recibida, comentario, finalizada)
      const notifsRes = await worker.fetch(
        makeRequest('/api/notificaciones?categoria=operaciones&destino=noc', {
          token: ctx.analistaToken,
        }),
        env
      );
      assert.equal(notifsRes.status, 200);
      const notifsJson = await notifsRes.json();
      assert.equal(notifsJson.ok, true);
      assert.equal(notifsJson.data.length, 3);
      assert.deepEqual(
        notifsJson.data.map((n) => n.tipo),
        ['operaciones_finalizada', 'operaciones_comentario', 'operaciones_recibida']
      );
      assert.equal(notifsJson.data[0].payload.derivacionId, deriv.id);
      assert.equal(notifsJson.data[0].payload.recibidoPorNombre, 'Técnico Planta A2');
      assert.equal(notifsJson.data[1].payload.comentario, 'Cuadrilla en sitio revisando manga');

      // since_id filter works incrementally
      const minId = notifsJson.data[2].id;
      const incRes = await worker.fetch(
        makeRequest(`/api/notificaciones?categoria=operaciones&since_id=${minId}`, {
          token: ctx.adminToken,
        }),
        env
      );
      assert.equal(incRes.status, 200);
      const incJson = await incRes.json();
      assert.equal(incJson.data.length, 2);
      assert.equal(incJson.maxId, notifsJson.data[0].id);
    } finally {
      close();
    }
  });
});
