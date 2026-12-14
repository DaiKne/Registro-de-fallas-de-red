import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createD1Mock, createKvMock } from './helpers/d1Mock.js';
import { HttpError } from '../worker/errors.js';
import worker from '../worker/index.js';

function makeRequest(urlPath, { method = 'GET', body, origin = 'https://noc.example' } = {}) {
  const headers = new Headers({ Accept: 'application/json' });
  if (origin) headers.set('Origin', origin);
  const init = { method, headers };
  if (body !== undefined) {
    headers.set('Content-Type', 'application/json');
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  return new Request(`https://registro-noc.workers.dev${urlPath}`, init);
}

describe('worker/router and worker/index integration', () => {
  it('handles /api/health, /api/catalogs CRUD, /api/stats, /api/next-id, /api/registros, and /api/cierres', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const kv = createKvMock();
    const assetCalls = [];
    const env = {
      DB: db,
      CIERRES_KV: kv,
      CORS_ALLOWED_ORIGINS: '*',
      ASSETS: {
        async fetch(req) {
          assetCalls.push(new URL(req.url).pathname);
          return new Response('asset-ok', { status: 200 });
        },
      },
    };

    try {
      // Non-API routes delegate to env.ASSETS
      const indexRes = await worker.fetch(makeRequest('/index.html'), env);
      assert.equal(indexRes.status, 200);
      assert.equal(await indexRes.text(), 'asset-ok');
      const cssRes = await worker.fetch(makeRequest('/css/layout.css'), env);
      assert.equal(cssRes.status, 200);
      assert.deepEqual(assetCalls, ['/index.html', '/css/layout.css']);

      // /api/health
      const healthRes = await worker.fetch(makeRequest('/api/health'), env);
      assert.equal(healthRes.status, 200);
      const healthBody = await healthRes.json();
      assert.equal(healthBody.ok, true);
      assert.equal(healthBody.database, 'connected');
      assert.deepEqual(healthBody.capabilities, {
        hasAcciones: true,
        hasFechaAccion: true,
        hasCreatedAt: true,
        hasClientUid: true,
        hasFechaActualizacion: true,
        hasObservacionActualizacion: true,
        hasCierresTable: true,
        hasCorrelativoSeq: true,
        equipoDescMaxLength: 150,
        coordenadasMaxLength: null,
      });

      // /api/catalogs & CRUD
      const catRes = await worker.fetch(makeRequest('/api/catalogs'), env);
      assert.equal(catRes.status, 200);
      const catJson = await catRes.json();
      assert.equal(catJson.data.analistas.length, 14);

      const postAna = await worker.fetch(
        makeRequest('/api/catalogs/analistas', { method: 'POST', body: { nombre: 'Ana Nueva' } }),
        env
      );
      assert.equal(postAna.status, 201);
      const createdAna = (await postAna.json()).data;

      const putAna = await worker.fetch(
        makeRequest(`/api/catalogs/analistas/${createdAna.id}`, { method: 'PUT', body: { nombre: 'Ana Editada' } }),
        env
      );
      assert.equal(putAna.status, 200);
      assert.equal((await putAna.json()).data.nombre, 'Ana Editada');

      const delAna = await worker.fetch(
        makeRequest(`/api/catalogs/analistas/${createdAna.id}`, { method: 'DELETE' }),
        env
      );
      assert.equal(delAna.status, 200);
      assert.equal((await delAna.json()).deleted, true);

      // /api/next-id & /api/registros lifecycle
      const nextRes = await worker.fetch(makeRequest('/api/next-id'), env);
      assert.equal(nextRes.status, 200);
      assert.equal((await nextRes.json()).id, 'EV-I-0000001');

      const createRegRes = await worker.fetch(
        makeRequest('/api/registros', {
          method: 'POST',
          body: {
            estado: 'INICIO',
            analista: 'David Moro',
            fecha: '2026-12-11',
            hora: '10:00',
            tipoFalla: 'Avería de Red',
            olt: 'HUB-CARUPANO',
            observacion: 'Falla de enlace',
            clientUid: 'router-uid-1',
          },
        }),
        env
      );
      assert.equal(createRegRes.status, 201);
      const createdReg = await createRegRes.json();
      assert.equal(createdReg.id, 'EV-I-0000002');

      const dupRegRes = await worker.fetch(
        makeRequest('/api/registros', {
          method: 'POST',
          body: {
            estado: 'INICIO',
            fecha: '2026-12-11',
            hora: '10:00',
            tipoFalla: 'Avería de Red',
            olt: 'HUB-CARUPANO',
            observacion: 'Falla de enlace',
            clientUid: 'router-uid-1',
          },
        }),
        env
      );
      assert.equal(dupRegRes.status, 200);
      assert.equal((await dupRegRes.json()).deduplicated, true);

      const badRegRes = await worker.fetch(
        makeRequest('/api/registros', { method: 'POST', body: { estado: 'INICIO' } }),
        env
      );
      assert.equal(badRegRes.status, 400);

      const finRes = await worker.fetch(
        makeRequest('/api/registros', {
          method: 'POST',
          body: {
            id: 'EV-I-0000002',
            estado: 'FINALIZACION',
            fecha: '2026-12-11',
            hora: '10:00',
            horaAccion: '11:00',
            tipoFalla: 'Avería de Red',
            olt: 'HUB-CARUPANO',
            observacionActualizacion: 'Solventado',
          },
        }),
        env
      );
      assert.equal(finRes.status, 201);

      const finConflictRes = await worker.fetch(
        makeRequest('/api/registros', {
          method: 'POST',
          body: {
            id: 'EV-I-0000002',
            estado: 'FINALIZACION',
            fecha: '2026-12-11',
            hora: '10:00',
            tipoFalla: 'Avería de Red',
            olt: 'HUB-CARUPANO',
            observacion: 'Cierre duplicado',
          },
        }),
        env
      );
      assert.equal(finConflictRes.status, 409);

      const corrRes = await worker.fetch(makeRequest('/api/registros/0000002'), env);
      assert.equal(corrRes.status, 200);
      assert.equal((await corrRes.json()).data.length, 2);

      const missingCorrRes = await worker.fetch(makeRequest('/api/registros/999999'), env);
      assert.equal(missingCorrRes.status, 404);

      const listRes = await worker.fetch(makeRequest('/api/registros'), env);
      assert.equal(listRes.status, 200);
      assert.equal((await listRes.json()).totalCount, 2);

      const statsRes = await worker.fetch(makeRequest('/api/stats'), env);
      assert.equal(statsRes.status, 200);
      assert.equal((await statsRes.json()).data.finalizacion, 1);

      // /api/cierres (KV JSON) & /api/cierres/export
      const postCierre = await worker.fetch(
        makeRequest('/api/cierres', {
          method: 'POST',
          body: {
            turno: 'Diurno',
            fecha: '11/12/2026',
            hora: '18:00:00',
            analista: 'David Moro',
            mensajeCompleto: 'Cierre OK',
          },
        }),
        env
      );
      assert.equal(postCierre.status, 201);
      const postCierreBody = await postCierre.json();
      assert.equal(postCierreBody.storage, 'd1+kv');

      const getCierres = await worker.fetch(makeRequest('/api/cierres?month=2026-12'), env);
      assert.equal(getCierres.status, 200);
      const getCierresBody = await getCierres.json();
      assert.equal(getCierresBody.storage, 'd1+kv');
      assert.equal(getCierresBody.data.length, 1);

      const exportCierresRes = await worker.fetch(makeRequest('/api/cierres/export?month=2026-12'), env);
      assert.equal(exportCierresRes.status, 200);
      assert.equal(
        exportCierresRes.headers.get('Content-Disposition'),
        'attachment; filename="cierres_jornada_2026-12.json"'
      );
      const exportedJson = JSON.parse(await exportCierresRes.text());
      assert.equal(exportedJson.total, 1);
      assert.equal(exportedJson.cierres[0].mensajeCompleto, 'Cierre OK');

      // OPTIONS, 404, 405, INVALID_JSON
      const optRes = await worker.fetch(makeRequest('/api/registros', { method: 'OPTIONS' }), env);
      assert.equal(optRes.status, 204);
      assert.equal(optRes.headers.get('Access-Control-Allow-Origin'), '*');

      const notFoundRes = await worker.fetch(makeRequest('/api/no-existe'), env);
      assert.equal(notFoundRes.status, 404);
      assert.equal((await notFoundRes.json()).code, 'NOT_FOUND');

      const methodRes = await worker.fetch(makeRequest('/api/health', { method: 'DELETE' }), env);
      assert.equal(methodRes.status, 405);
      assert.equal((await methodRes.json()).code, 'METHOD_NOT_ALLOWED');

      const invalidJsonRes = await worker.fetch(
        makeRequest('/api/registros', { method: 'POST', body: '{bad' }),
        env
      );
      assert.equal(invalidJsonRes.status, 400);
      assert.equal((await invalidJsonRes.json()).code, 'INVALID_JSON');
    } finally {
      close();
    }
  });

  it('handles GET /api/noc/ordenes independently of D1, supports refresh=1, 405, 503, and 502', async () => {
    const calls = [];
    const mockClient = {
      async fetchAsignarImprimirOrdenes({ forceRefresh = false } = {}) {
        calls.push({ forceRefresh });
        return {
          orders: [
            {
              idOrden: 'ORD1',
              nroOrden: 'WM1001',
              nroContrato: 'WM0001',
              cliente: 'Abonado Demo',
              statusOrden: 'CREADA',
              tipoOrden: 'ORDEN DE SERVICIOS',
              detalleTipoOrden: 'SOPORTE',
              fechaOrden: '11/12/2026',
              fechaCompromiso: '11/12/2026',
              observacion: 'Demo obs',
              franquicia: 'WAVE MGTA',
              ciudad: 'PORLAMAR',
              sector: 'CENTRO',
              grupoTrabajo: '',
              razon: '',
              tiempoAtencion: '24 horas',
              tiempoTranscurrido: '120 min',
              sla: 'danger',
              slaLabel: 'Vencida',
              hasRejections: false,
            },
          ],
          totalCount: 1,
          returnedCount: 1,
          truncated: false,
          fetchedAt: '2026-12-11T18:00:00.000Z',
          fromCache: false,
        };
      },
    };

    const envWithoutDb = {
      CORS_ALLOWED_ORIGINS: '*',
      SAE_CLIENT: mockClient,
    };

    const res = await worker.fetch(makeRequest('/api/noc/ordenes'), envWithoutDb);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.totalCount, 1);
    assert.equal(body.returnedCount, 1);
    assert.equal(body.truncated, false);
    assert.equal(body.fromCache, false);
    assert.equal(body.queriedAt, '2026-12-11T18:00:00.000Z');
    assert.equal(body.data.length, 1);
    assert.equal(body.data[0].nroOrden, 'WM1001');
    assert.deepEqual(calls[0], { forceRefresh: false });

    const refreshRes = await worker.fetch(makeRequest('/api/noc/ordenes?refresh=1'), envWithoutDb);
    assert.equal(refreshRes.status, 200);
    assert.deepEqual(calls[1], { forceRefresh: true });

    const postRes = await worker.fetch(
      makeRequest('/api/noc/ordenes', { method: 'POST', body: {} }),
      envWithoutDb
    );
    assert.equal(postRes.status, 405);
    assert.equal((await postRes.json()).code, 'METHOD_NOT_ALLOWED');

    const unconfiguredRes = await worker.fetch(
      makeRequest('/api/noc/ordenes'),
      { CORS_ALLOWED_ORIGINS: '*' }
    );
    assert.equal(unconfiguredRes.status, 503);
    assert.equal((await unconfiguredRes.json()).code, 'SAE_NOT_CONFIGURED');

    const contractErrorRes = await worker.fetch(makeRequest('/api/noc/ordenes'), {
      CORS_ALLOWED_ORIGINS: '*',
      SAE_CLIENT: {
        async fetchAsignarImprimirOrdenes() {
          throw new HttpError(502, 'SaePlus devolvió una respuesta inesperada', 'SAE_CONTRACT_ERROR');
        },
      },
    });
    assert.equal(contractErrorRes.status, 502);
    assert.equal((await contractErrorRes.json()).code, 'SAE_CONTRACT_ERROR');
  });

  it('handles worker.scheduled cron trigger via SAE_CLIENT.keepAlive and swallows errors safely', async () => {
    let keepAliveCalls = 0;
    const waited = [];
    const ctx = {
      waitUntil(promise) {
        waited.push(promise);
      },
    };

    await worker.scheduled(
      { cron: '*/5 * * * *' },
      {
        SAE_CLIENT: {
          async keepAlive() {
            keepAliveCalls += 1;
            return { ok: true, serverTime: '12:00:00' };
          },
        },
      },
      ctx
    );
    assert.equal(waited.length, 1);
    await Promise.all(waited);
    assert.equal(keepAliveCalls, 1);

    // Error during keepAlive must not cause unhandled rejection or block pushSync
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    try {
      let fetchOrdersCalls = 0;
      const waitedErr = [];
      await worker.scheduled(
        { cron: '*/2 * * * *' },
        {
          DB: db,
          PUSH_SENDER: async () => ({ ok: true, status: 201, expired: false }),
          SAE_CLIENT: {
            async keepAlive() {
              throw new HttpError(502, 'Upstream down', 'SAE_UPSTREAM_ERROR');
            },
            async fetchAsignarImprimirOrdenes({ forceRefresh }) {
              fetchOrdersCalls += 1;
              assert.equal(forceRefresh, true);
              return { orders: [] };
            },
          },
        },
        {
          waitUntil(p) {
            waitedErr.push(p);
          },
        }
      );
      await Promise.all(waitedErr);
      assert.equal(fetchOrdersCalls, 1);
    } finally {
      close();
    }
  });
});
