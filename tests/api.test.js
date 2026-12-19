import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ApiError,
  buildApiUrl,
  createCatalogItem,
  createRegistro,
  deleteCatalogItem,
  fetchCatalogs,
  fetchCierres,
  fetchAdminOltStatus,
  fetchHealth,
  fetchNocOrdenes,
  fetchNotificaciones,
  fetchPushPublicKey,
  fetchRegistros,
  fetchSmartOltStatus,
  saveCierreJornada,
  subscribePush,
  unsubscribePush,
  updateCatalogItem,
} from '../js/services/api.js';

describe('buildApiUrl', () => {
  it('handles relative, root-relative, and absolute base URLs cleanly', () => {
    assert.equal(buildApiUrl('api', '/health'), 'api/health');
    assert.equal(buildApiUrl('/api', '/health'), '/api/health');
    assert.equal(
      buildApiUrl('https://noc.example.com/api/', '/registros'),
      'https://noc.example.com/api/registros'
    );
    assert.equal(buildApiUrl('/', 'catalogs'), '/catalogs');
  });

  it('appends defined non-empty query parameters and skips undefined, null, and empty string', () => {
    const url = buildApiUrl('api', '/registros', {
      since_id: 406,
      estado: '',
      q: undefined,
      limit: null,
      t: 1700000000,
    });
    assert.equal(url, 'api/registros?since_id=406&t=1700000000');
  });
});

describe('fetchHealth and fetchCatalogs', () => {
  it('fetches health status with no-store cache and Accept JSON header', async () => {
    const calls = [];
    const mockFetch = async (url, opts) => {
      calls.push({ url, opts });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          database: 'connected',
          capabilities: { hasCierresTable: true },
        }),
      };
    };

    const health = await fetchHealth('api', mockFetch);
    assert.match(calls[0].url, /^api\/health\?t=\d+$/);
    assert.equal(calls[0].opts.method, 'GET');
    assert.equal(calls[0].opts.cache, 'no-store');
    assert.equal(calls[0].opts.headers.Accept, 'application/json');
    assert.deepEqual(health, {
      ok: true,
      database: 'connected',
      capabilities: { hasCierresTable: true },
    });
  });

  it('fetches catalogs from GET /catalogs', async () => {
    const calls = [];
    const mockFetch = async (url, opts) => {
      calls.push({ url, opts });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          data: {
            analistas: [{ id: 1, nombre: 'Jose' }],
            tiposFalla: [{ id: 2, descripcion: 'CORTE DE FIBRA' }],
            equipos: [{ id: 3, descripcion: 'HUB-CARUPANO' }],
          },
        }),
      };
    };

    const catalogs = await fetchCatalogs('/api', mockFetch);
    assert.match(calls[0].url, /^\/api\/catalogs\?t=\d+$/);
    assert.deepEqual(catalogs, {
      analistas: [{ id: 1, nombre: 'Jose' }],
      tiposFalla: [{ id: 2, descripcion: 'CORTE DE FIBRA' }],
      equipos: [{ id: 3, descripcion: 'HUB-CARUPANO' }],
    });
  });
});

describe('fetchRegistros', () => {
  it('fetches full list when no filters are supplied', async () => {
    const calls = [];
    const mockFetch = async (url, opts) => {
      calls.push({ url, opts });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          data: [{ id: 'EV-I-0000406', estado: 'INICIO' }],
          maxId: 406,
          totalCount: 406,
        }),
      };
    };

    const res = await fetchRegistros('api', {}, mockFetch);
    assert.match(calls[0].url, /^api\/registros\?t=\d+$/);
    assert.deepEqual(res, {
      data: [{ id: 'EV-I-0000406', estado: 'INICIO' }],
      maxId: 406,
      totalCount: 406,
    });
  });

  it('passes incremental and search filters as query params', async () => {
    const calls = [];
    const mockFetch = async (url) => {
      calls.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          data: [],
          maxId: 410,
          totalCount: 410,
        }),
      };
    };

    const res = await fetchRegistros(
      'https://noc.example.com/api/',
      { sinceId: 406, estado: 'INICIO', q: 'FIBRA', limit: 50 },
      mockFetch
    );
    assert.match(
      calls[0],
      /^https:\/\/noc\.example\.com\/api\/registros\?since_id=406&estado=INICIO&q=FIBRA&limit=50&t=\d+$/
    );
    assert.deepEqual(res, { data: [], maxId: 410, totalCount: 410 });
  });
});

describe('createRegistro', () => {
  it('sends POST /registros as JSON and returns server assignment metadata', async () => {
    const calls = [];
    const mockFetch = async (url, opts) => {
      calls.push({ url, opts });
      return {
        ok: true,
        status: 201,
        json: async () => ({
          ok: true,
          data: { id: 'EV-I-0000407', estado: 'INICIO' },
          id: 'EV-I-0000407',
          corr: '0000407',
          reassigned: true,
          deduplicated: false,
        }),
      };
    };

    const payload = { estado: 'INICIO', equipo: 'HUB-CARUPANO' };
    const res = await createRegistro('api', payload, mockFetch);

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'api/registros');
    assert.equal(calls[0].opts.method, 'POST');
    assert.equal(calls[0].opts.cache, 'no-store');
    assert.equal(calls[0].opts.mode, undefined);
    assert.equal(calls[0].opts.headers['Content-Type'], 'application/json');
    assert.equal(calls[0].opts.headers.Accept, 'application/json');
    assert.equal(calls[0].opts.body, JSON.stringify(payload));
    assert.deepEqual(res, {
      ok: true,
      data: { id: 'EV-I-0000407', estado: 'INICIO' },
      id: 'EV-I-0000407',
      corr: '0000407',
      reassigned: true,
      deduplicated: false,
    });
  });

  it('throws ApiError with status, code, and message on 400, 409, and 500 without no-cors fallback', async () => {
    for (const [status, code, errorMsg] of [
      [400, 'MISSING_REQUIRED_FIELDS', 'Faltan campos obligatorios'],
      [409, 'DUPLICATE_FINALIZACION', 'El evento ya fue finalizado'],
      [500, 'INTERNAL_ERROR', 'Error interno del servidor'],
    ]) {
      const calls = [];
      const mockFetch = async (url, opts) => {
        calls.push({ url, opts });
        return {
          ok: false,
          status,
          json: async () => ({
            ok: false,
            error: errorMsg,
            code,
            details: { status },
          }),
        };
      };

      await assert.rejects(
        () => createRegistro('api', { estado: 'INICIO' }, mockFetch),
        (err) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.status, status);
          assert.equal(err.code, code);
          assert.equal(err.message, errorMsg);
          assert.deepEqual(err.details, { status });
          return true;
        }
      );
      assert.equal(calls.length, 1);
    }
  });
});

describe('cierres endpoints', () => {
  it('saveCierreJornada returns persisted result on 201', async () => {
    const calls = [];
    const mockFetch = async (url, opts) => {
      calls.push({ url, opts });
      return {
        ok: true,
        status: 201,
        json: async () => ({
          ok: true,
          persisted: true,
          id: 14,
          data: { id: 14, turno: 'DIURNO' },
        }),
      };
    };

    const res = await saveCierreJornada('api', { turno: 'DIURNO' }, mockFetch);
    assert.equal(calls[0].url, 'api/cierres');
    assert.equal(calls[0].opts.method, 'POST');
    assert.equal(calls[0].opts.headers['Content-Type'], 'application/json');
    assert.deepEqual(res, {
      ok: true,
      persisted: true,
      id: 14,
      data: { id: 14, turno: 'DIURNO' },
      storage: null,
    });
  });

  it('saveCierreJornada handles 501 MIGRATION_REQUIRED gracefully without throwing', async () => {
    const mockFetch = async () => ({
      ok: false,
      status: 501,
      json: async () => ({
        ok: false,
        error: 'La tabla cierres_jornada no está instalada',
        code: 'MIGRATION_REQUIRED',
      }),
    });

    const res = await saveCierreJornada('api', { turno: 'DIURNO' }, mockFetch);
    assert.deepEqual(res, {
      ok: false,
      persisted: false,
      id: null,
      code: 'MIGRATION_REQUIRED',
      message: 'La tabla cierres_jornada no está instalada',
    });
  });

  it('saveCierreJornada throws ApiError on other HTTP errors like 400 and 500', async () => {
    for (const [status, code, msg] of [
      [400, 'MISSING_REQUIRED_FIELDS', 'Faltan campos'],
      [500, 'INTERNAL_ERROR', 'Error de base de datos'],
    ]) {
      await assert.rejects(
        () =>
          saveCierreJornada('api', { turno: 'DIURNO' }, async () => ({
            ok: false,
            status,
            json: async () => ({ ok: false, code, error: msg }),
          })),
        (err) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.status, status);
          assert.equal(err.code, code);
          assert.equal(err.message, msg);
          return true;
        }
      );
    }
  });

  it('fetchCierres fetches GET /cierres and returns data and migrationRequired', async () => {
    const calls = [];
    const mockFetch = async (url, opts) => {
      calls.push({ url, opts });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          data: [{ id: 1, turno: 'DIURNO' }],
          migrationRequired: false,
        }),
      };
    };

    const res = await fetchCierres('api', mockFetch);
    assert.match(calls[0].url, /^api\/cierres\?t=\d+$/);
    assert.deepEqual(res, {
      data: [{ id: 1, turno: 'DIURNO' }],
      migrationRequired: false,
      storage: null,
    });

    const filteredRes = await fetchCierres('api', { limit: 50, month: '2026-11' }, mockFetch);
    assert.match(calls[1].url, /^api\/cierres\?limit=50&month=2026-11&t=\d+$/);
    assert.equal(filteredRes.data.length, 1);
  });
});

describe('2xx invalid JSON or non-object payload handling', () => {
  it('rejects fetchCatalogs, fetchRegistros, createRegistro, and saveCierreJornada with ApiError INVALID_JSON on 200 HTML/invalid JSON', async () => {
    const html200Fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => JSON.parse('<html><body>Not JSON</body></html>'),
    });

    const cases = [
      () => fetchCatalogs('api', html200Fetch),
      () => fetchRegistros('api', {}, html200Fetch),
      () => createRegistro('api', { estado: 'INICIO' }, html200Fetch),
      () => saveCierreJornada('api', { turno: 'DIURNO' }, html200Fetch),
    ];

    for (const invoke of cases) {
      await assert.rejects(invoke, (err) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.code, 'INVALID_JSON');
        assert.equal(err.status, 200);
        return true;
      });
    }
  });

  it('rejects fetchCatalogs, fetchRegistros, createRegistro, and saveCierreJornada with ApiError INVALID_JSON when 200 returns array, scalar, or null', async () => {
    for (const invalidPayload of [[], 'ok', 123, true, null]) {
      const mockFetch = async () => ({
        ok: true,
        status: 200,
        json: async () => invalidPayload,
      });

      const cases = [
        () => fetchCatalogs('api', mockFetch),
        () => fetchRegistros('api', {}, mockFetch),
        () => createRegistro('api', { estado: 'INICIO' }, mockFetch),
        () => saveCierreJornada('api', { turno: 'DIURNO' }, mockFetch),
      ];

      for (const invoke of cases) {
        await assert.rejects(invoke, (err) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.code, 'INVALID_JSON');
          assert.equal(err.status, 200);
          return true;
        });
      }
    }
  });

  it('allows 204 No Content responses without throwing INVALID_JSON', async () => {
    const mock204Fetch = async () => ({
      ok: true,
      status: 204,
      json: async () => {
        throw new SyntaxError('Unexpected end of JSON input');
      },
    });

    const res = await saveCierreJornada('api', { turno: 'DIURNO' }, mock204Fetch);
    assert.deepEqual(res, {
      ok: true,
      persisted: true,
      id: null,
      data: null,
      storage: null,
    });
  });
});

describe('catalog CRUD endpoints', () => {
  it('createCatalogItem sends POST /catalogs/{resource} and returns created item', async () => {
    const calls = [];
    const mockFetch = async (url, opts) => {
      calls.push({ url, opts });
      return {
        ok: true,
        status: 201,
        json: async () => ({
          ok: true,
          data: { id: 15, nombre: 'Carlos Ruiz', nivel: null },
        }),
      };
    };

    const res = await createCatalogItem(
      'api',
      'analistas',
      { nombre: 'Carlos Ruiz' },
      mockFetch
    );
    assert.equal(calls[0].url, 'api/catalogs/analistas');
    assert.equal(calls[0].opts.method, 'POST');
    assert.equal(calls[0].opts.headers['Content-Type'], 'application/json');
    assert.equal(calls[0].opts.body, JSON.stringify({ nombre: 'Carlos Ruiz' }));
    assert.deepEqual(res, {
      ok: true,
      data: { id: 15, nombre: 'Carlos Ruiz', nivel: null },
    });
  });

  it('updateCatalogItem sends PUT /catalogs/{resource}/{id} and returns updated item', async () => {
    const calls = [];
    const mockFetch = async (url, opts) => {
      calls.push({ url, opts });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          data: { id: 3, descripcion: 'HUB-NUEVO' },
        }),
      };
    };

    const res = await updateCatalogItem(
      '/api',
      'equipos',
      3,
      { descripcion: 'HUB-NUEVO' },
      mockFetch
    );
    assert.equal(calls[0].url, '/api/catalogs/equipos/3');
    assert.equal(calls[0].opts.method, 'PUT');
    assert.equal(calls[0].opts.body, JSON.stringify({ descripcion: 'HUB-NUEVO' }));
    assert.deepEqual(res, { ok: true, data: { id: 3, descripcion: 'HUB-NUEVO' } });
  });

  it('deleteCatalogItem sends DELETE /catalogs/{resource}/{id} and propagates ApiError on 400/404/409', async () => {
    const calls = [];
    const mockFetch = async (url, opts) => {
      calls.push({ url, opts });
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, id: 4, deleted: true }),
      };
    };

    const res = await deleteCatalogItem('api', 'tipos-falla', 4, mockFetch);
    assert.equal(calls[0].url, 'api/catalogs/tipos-falla/4');
    assert.equal(calls[0].opts.method, 'DELETE');
    assert.deepEqual(res, { ok: true, id: 4, deleted: true });

    for (const [status, code, msg] of [
      [400, 'INVALID_ID', 'ID inválido'],
      [404, 'NOT_FOUND', 'Elemento no encontrado'],
      [409, 'DUPLICATE_CATALOG_ITEM', 'Ya existe'],
    ]) {
      await assert.rejects(
        () =>
          updateCatalogItem(
            'api',
            'analistas',
            1,
            { nombre: 'Duplicado' },
            async () => ({
              ok: false,
              status,
              json: async () => ({ ok: false, code, error: msg }),
            })
          ),
        (err) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.status, status);
          assert.equal(err.code, code);
          assert.equal(err.message, msg);
          return true;
        }
      );
    }
  });

  it('rejects invalid catalog resource names before fetching', async () => {
    let called = false;
    await assert.rejects(
      () =>
        createCatalogItem('api', 'usuarios', { nombre: 'X' }, async () => {
          called = true;
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }),
      (err) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.code, 'INVALID_CATALOG_RESOURCE');
        return true;
      }
    );
    assert.equal(called, false);
  });
});

describe('fetchNocOrdenes', () => {
  it('fetches GET /noc/ordenes with cache no-store and supports refresh=true', async () => {
    const calls = [];
    const mockFetch = async (url, opts) => {
      calls.push({ url, opts });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          data: [{ idOrden: 'ORD1', nroOrden: 'WM1001', sla: 'warning' }],
          totalCount: 1,
          returnedCount: 1,
          truncated: false,
          fetchedAt: '2026-12-11T18:00:00.000Z',
          fromCache: true,
        }),
      };
    };

    const res = await fetchNocOrdenes('api', {}, mockFetch);
    assert.match(calls[0].url, /^api\/noc\/ordenes\?t=\d+$/);
    assert.equal(calls[0].opts.method, 'GET');
    assert.equal(calls[0].opts.cache, 'no-store');
    assert.deepEqual(res, {
      data: [{ idOrden: 'ORD1', nroOrden: 'WM1001', sla: 'warning' }],
      totalCount: 1,
      returnedCount: 1,
      truncated: false,
      fetchedAt: '2026-12-11T18:00:00.000Z',
      fromCache: true,
    });

    await fetchNocOrdenes('/api', { refresh: true }, mockFetch);
    assert.match(calls[1].url, /^\/api\/noc\/ordenes\?refresh=1&t=\d+$/);

    const withQueriedAt = await fetchNocOrdenes('api', {}, async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        data: [],
        totalCount: 0,
        returnedCount: 0,
        truncated: false,
        fetchedAt: '2026-12-14T13:00:00.000Z',
        queriedAt: '2026-12-14T13:00:30.000Z',
        fromCache: true,
      }),
    }));
    assert.equal(withQueriedAt.queriedAt, '2026-12-14T13:00:30.000Z');
  });

  it('propagates ApiError on 503 SAE_NOT_CONFIGURED and 502 SAE_CONTRACT_ERROR', async () => {
    for (const [status, code, errorMsg] of [
      [503, 'SAE_NOT_CONFIGURED', 'Credenciales no configuradas'],
      [502, 'SAE_CONTRACT_ERROR', 'Respuesta inesperada'],
    ]) {
      await assert.rejects(
        () =>
          fetchNocOrdenes('api', {}, async () => ({
            ok: false,
            status,
            json: async () => ({ ok: false, code, error: errorMsg }),
          })),
        (err) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.status, status);
          assert.equal(err.code, code);
          assert.equal(err.message, errorMsg);
          return true;
        }
      );
    }
  });
});

describe('Push API client endpoints', () => {
  it('fetches public key, degrades gracefully on 404, and posts subscribe/unsubscribe', async () => {
    const configured = await fetchPushPublicKey('api', async (url) => {
      assert.match(url, /^api\/push\/public-key\?t=\d+$/);
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, configured: true, publicKey: 'BPubKey123' }),
      };
    });
    assert.deepEqual(configured, { configured: true, publicKey: 'BPubKey123' });

    const missing = await fetchPushPublicKey('api', async () => ({
      ok: false,
      status: 404,
      json: async () => ({ ok: false, error: 'Not found' }),
    }));
    assert.deepEqual(missing, { configured: false, publicKey: '' });

    const subCalls = [];
    const subRes = await subscribePush(
      'api',
      { endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } },
      async (url, opts) => {
        subCalls.push({ url, opts });
        return {
          ok: true,
          status: 201,
          json: async () => ({ ok: true, subscribed: true, endpoint: 'https://push.example/1' }),
        };
      }
    );
    assert.equal(subCalls[0].url, 'api/push/subscribe');
    assert.equal(subCalls[0].opts.method, 'POST');
    assert.equal(subRes.subscribed, true);

    const unsubRes = await unsubscribePush(
      'api',
      'https://push.example/1',
      async (url, opts) => {
        assert.equal(url, 'api/push/unsubscribe');
        assert.deepEqual(JSON.parse(opts.body), { endpoint: 'https://push.example/1' });
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, unsubscribed: true, deleted: true }),
        };
      }
    );
    assert.equal(unsubRes.deleted, true);
  });
});

describe('fetchAdminOltStatus', () => {
  it('fetches GET /adminolt/status with cache no-store, parses payload, and supports refresh=true', async () => {
    const calls = [];
    const mockFetch = async (url, opts) => {
      calls.push({ url, opts });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          data: {
            olts: [{ id: 1, key: 'olt:1', name: 'OLT-TEST', statusCode: 'online' }],
            hubOnus: [{ key: 'hub-isleta', stateKey: 'onu:hub-isleta', statusCode: 'offline' }],
          },
          excludedCount: 4,
          fetchedAt: '2026-12-12T17:00:00.000Z',
          fromCache: true,
        }),
      };
    };

    const res = await fetchAdminOltStatus('api', {}, mockFetch);
    assert.match(calls[0].url, /^api\/adminolt\/status\?t=\d+$/);
    assert.equal(calls[0].opts.method, 'GET');
    assert.equal(calls[0].opts.cache, 'no-store');
    assert.equal(calls[0].opts.headers.Accept, 'application/json');
    assert.deepEqual(res, {
      olts: [{ id: 1, key: 'olt:1', name: 'OLT-TEST', statusCode: 'online' }],
      hubOnus: [{ key: 'hub-isleta', stateKey: 'onu:hub-isleta', statusCode: 'offline' }],
      excludedCount: 4,
      fetchedAt: '2026-12-12T17:00:00.000Z',
      fromCache: true,
    });

    await fetchAdminOltStatus('/api', { refresh: true }, mockFetch);
    assert.match(calls[1].url, /^\/api\/adminolt\/status\?refresh=1&t=\d+$/);
  });

  it('propagates ApiError on 502 and 503 responses', async () => {
    for (const [status, code, errorMsg] of [
      [503, 'ADMINOLT_NOT_CONFIGURED', 'AdminOLT no configurado'],
      [502, 'ADMINOLT_UPSTREAM_ERROR', 'Error de conexión con AdminOLT'],
    ]) {
      await assert.rejects(
        () =>
          fetchAdminOltStatus('api', {}, async () => ({
            ok: false,
            status,
            json: async () => ({ ok: false, code, error: errorMsg }),
          })),
        (err) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.status, status);
          assert.equal(err.code, code);
          assert.equal(err.message, errorMsg);
          return true;
        }
      );
    }
  });
});

describe('fetchSmartOltStatus', () => {
  it('fetches GET /smartolt/status with cache no-store and returns full snapshot envelope', async () => {
    const calls = [];
    const sampleData = {
      kpis: { totalOlts: 9, oltsOnline: 9, oltsOffline: 0, totalAlerts: 0 },
      onuStats: { online: 7470, totalOffline: 446, powerFail: 251, los: 36, offline: 159, disabled: 2594, waitingAuth: 168, signalCritical: 408, signalWarning: 1339, totalSignalLow: 1747 },
      olts: [{ id: 202, key: 'olt:202', name: 'OLT-HUAWEI-CARUPANO(Wavered)', statusCode: 'online', statusLabel: 'Online', totalOnus: 3530, uptime: '99.9%' }],
      hubs: [],
      sectoriales: [],
      sections: {
        vipAffected: [],
        hiddenVipCount: 0,
        signalVariations: [],
        partialLos: [],
        fullLos: [],
        powerFail: [],
        offline: [],
      },
    };
    const mockFetch = async (url, opts) => {
      calls.push({ url, opts });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          hasData: true,
          stale: false,
          ageSeconds: 25,
          agentHealth: { status: 'ok', lastSuccessAt: '2026-12-13T15:00:00.000Z' },
          data: sampleData,
          collectedAt: '2026-12-13T14:59:55.000Z',
          receivedAt: '2026-12-13T15:00:00.000Z',
        }),
      };
    };

    const res = await fetchSmartOltStatus('api', mockFetch);
    assert.match(calls[0].url, /^api\/smartolt\/status\?t=\d+$/);
    assert.equal(calls[0].opts.method, 'GET');
    assert.equal(calls[0].opts.cache, 'no-store');
    assert.equal(calls[0].opts.headers.Accept, 'application/json');
    assert.deepEqual(res, {
      ok: true,
      hasData: true,
      stale: false,
      ageSeconds: 25,
      agentHealth: { status: 'ok', lastSuccessAt: '2026-12-13T15:00:00.000Z' },
      data: sampleData,
      collectedAt: '2026-12-13T14:59:55.000Z',
      receivedAt: '2026-12-13T15:00:00.000Z',
    });
  });

  it('handles empty waiting state when hasData is false and data is null', async () => {
    const mockFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        hasData: false,
        stale: true,
        ageSeconds: null,
        agentHealth: { status: 'unknown' },
        data: null,
        collectedAt: null,
        receivedAt: null,
      }),
    });

    const res = await fetchSmartOltStatus('/api', mockFetch);
    assert.deepEqual(res, {
      ok: true,
      hasData: false,
      stale: true,
      ageSeconds: null,
      agentHealth: { status: 'unknown' },
      data: null,
      collectedAt: null,
      receivedAt: null,
    });
  });

  it('propagates ApiError on 500 or invalid JSON response', async () => {
    await assert.rejects(
      () =>
        fetchSmartOltStatus('api', async () => ({
          ok: false,
          status: 500,
          json: async () => ({ ok: false, code: 'INTERNAL_ERROR', error: 'Error D1' }),
        })),
      (err) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 500);
        assert.equal(err.code, 'INTERNAL_ERROR');
        assert.equal(err.message, 'Error D1');
        return true;
      }
    );
  });
});

describe('fetchNotificaciones', () => {
  it('forwards q and page params and parses pagination metadata with safe fallbacks', async () => {
    const calls = [];
    const mockFetch = async (url, opts) => {
      calls.push({ url, opts });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          data: [{ id: 10, titulo: 'Corte fibra' }],
          maxId: 10,
          total: 60,
          page: 2,
          limit: 25,
          totalPages: 3,
          hasMore: true,
        }),
      };
    };

    const res = await fetchNotificaciones(
      '/api',
      { categoria: 'operaciones', destino: 'noc', q: 'fibra', page: 2, limit: 25 },
      mockFetch
    );
    assert.match(calls[0].url, /\/notificaciones\?/);
    assert.match(calls[0].url, /categoria=operaciones/);
    assert.match(calls[0].url, /destino=noc/);
    assert.match(calls[0].url, /q=fibra/);
    assert.match(calls[0].url, /page=2/);
    assert.match(calls[0].url, /limit=25/);
    assert.deepEqual(res, {
      ok: true,
      data: [{ id: 10, titulo: 'Corte fibra' }],
      maxId: 10,
      total: 60,
      page: 2,
      limit: 25,
      totalPages: 3,
      hasMore: true,
    });

    const fallbackRes = await fetchNotificaciones(
      'api',
      { limit: 10 },
      async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, data: [{ id: 1 }] }),
      })
    );
    assert.deepEqual(fallbackRes, {
      ok: true,
      data: [{ id: 1 }],
      maxId: 0,
      total: 1,
      page: 1,
      limit: 10,
      totalPages: 1,
      hasMore: false,
    });
  });
});
