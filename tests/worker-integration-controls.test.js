import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import { createUser } from '../worker/userRepository.js';
import {
  getIntegrationControls,
  isIntegrationEnabled,
  updateIntegrationControls,
} from '../worker/integrationControlsRepository.js';
import { createD1Mock } from './helpers/d1Mock.js';

function makeRequest(path, { method = 'GET', body, token, headers = {} } = {}) {
  const reqHeaders = new Headers({
    Accept: 'application/json',
    ...headers,
  });
  if (token) {
    reqHeaders.set('Authorization', `Bearer ${token}`);
  }
  const init = {
    method,
    headers: reqHeaders,
  };
  if (body !== undefined) {
    reqHeaders.set('Content-Type', 'application/json');
    init.body = JSON.stringify(body);
  }
  return new Request(`https://registro-noc.example${path}`, init);
}

async function loginRole(env, clave, scope = 'noc') {
  const res = await worker.fetch(
    makeRequest('/api/auth/login', {
      method: 'POST',
      body: { clave, scope },
    }),
    env
  );
  assert.equal(res.status, 200);
  const json = await res.json();
  return json.token;
}

describe('integrationControlsRepository', () => {
  it('defaults all three services to enabled and persists master/granular updates', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    try {
      const initial = await getIntegrationControls(db);
      assert.equal(initial.allEnabled, true);
      assert.equal(initial.allDisabled, false);
      assert.equal(initial.integrations.saeplus.enabled, true);
      assert.equal(initial.integrations.smartolt.enabled, true);
      assert.equal(initial.integrations.adminolt.enabled, true);

      const single = await isIntegrationEnabled(db, 'saeplus');
      assert.equal(single.enabled, true);
      assert.equal(single.updatedAt, null);

      const disabledAll = await updateIntegrationControls(
        db,
        { enabled: false },
        { userId: 1, nombre: 'Superadmin' }
      );
      assert.equal(disabledAll.allEnabled, false);
      assert.equal(disabledAll.allDisabled, true);
      assert.equal(disabledAll.integrations.saeplus.enabled, false);
      assert.equal(disabledAll.integrations.smartolt.enabled, false);
      assert.equal(disabledAll.integrations.adminolt.enabled, false);
      assert.equal(disabledAll.integrations.saeplus.updatedBy, 'Superadmin');
      assert.ok(disabledAll.integrations.saeplus.updatedAt);

      const mixed = await updateIntegrationControls(
        db,
        { services: { smartolt: true } },
        { userId: 1, nombre: 'Superadmin' }
      );
      assert.equal(mixed.allEnabled, false);
      assert.equal(mixed.allDisabled, false);
      assert.equal(mixed.integrations.saeplus.enabled, false);
      assert.equal(mixed.integrations.adminolt.enabled, false);
      assert.equal(mixed.integrations.smartolt.enabled, true);

      const enabledAll = await updateIntegrationControls(
        db,
        { enabled: true },
        { userId: 1, nombre: 'Superadmin' }
      );
      assert.equal(enabledAll.allEnabled, true);
      assert.equal(enabledAll.allDisabled, false);
    } finally {
      close();
    }
  });

  it('rejects invalid payloads and invalid service keys with 400', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    try {
      for (const badPayload of [
        null,
        [],
        {},
        { enabled: 'false' },
        { services: {} },
        { services: { unknown: false } },
        { services: { saeplus: 0 } },
      ]) {
        await assert.rejects(
          () => updateIntegrationControls(db, badPayload),
          (err) => err?.status === 400 && err?.code === 'INVALID_INTEGRATION_PAYLOAD'
        );
      }

      await assert.rejects(
        () => isIntegrationEnabled(db, 'other'),
        (err) => err?.status === 400 && err?.code === 'INVALID_INTEGRATION_KEY'
      );
    } finally {
      close();
    }
  });
});

describe('integration controls router authorization and enforcement', () => {
  it('enforces role checks on GET and PUT /api/system/integrations', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    try {
      await createUser(
        db,
        { nombre: 'Tec Campo', rol: 'tecnico', area: 'Fibra', clave: 'tec-clave-test', activo: true },
        'superadmin'
      );

      const env = {
        DB: db,
        AUTH_TOKEN_SECRET: 'test-auth-secret-integrations',
        CORS_ALLOWED_ORIGINS: '*',
      };

      const superToken = await loginRole(env, '31241', 'noc');
      const adminToken = await loginRole(env, 'wave2026', 'noc');
      const analistaToken = await loginRole(env, 'wave123', 'noc');
      const tecToken = await loginRole(env, 'tec-clave-test', 'tecnico');

      // Unauthenticated
      assert.equal((await worker.fetch(makeRequest('/api/system/integrations'), env)).status, 401);
      assert.equal(
        (
          await worker.fetch(
            makeRequest('/api/system/integrations', { method: 'PUT', body: { enabled: false } }),
            env
          )
        ).status,
        401
      );

      // Tecnico blocked on both
      assert.equal(
        (await worker.fetch(makeRequest('/api/system/integrations', { token: tecToken }), env)).status,
        403
      );
      assert.equal(
        (
          await worker.fetch(
            makeRequest('/api/system/integrations', {
              method: 'PUT',
              token: tecToken,
              body: { enabled: false },
            }),
            env
          )
        ).status,
        403
      );

      // Analista and admin can GET, cannot PUT
      assert.equal(
        (await worker.fetch(makeRequest('/api/system/integrations', { token: analistaToken }), env))
          .status,
        200
      );
      assert.equal(
        (await worker.fetch(makeRequest('/api/system/integrations', { token: adminToken }), env))
          .status,
        200
      );
      assert.equal(
        (
          await worker.fetch(
            makeRequest('/api/system/integrations', {
              method: 'PUT',
              token: analistaToken,
              body: { enabled: false },
            }),
            env
          )
        ).status,
        403
      );
      assert.equal(
        (
          await worker.fetch(
            makeRequest('/api/system/integrations', {
              method: 'PUT',
              token: adminToken,
              body: { enabled: false },
            }),
            env
          )
        ).status,
        403
      );

      // Superadmin can PUT
      const putRes = await worker.fetch(
        makeRequest('/api/system/integrations', {
          method: 'PUT',
          token: superToken,
          body: { enabled: false },
        }),
        env
      );
      assert.equal(putRes.status, 200);
      const putJson = await putRes.json();
      assert.equal(putJson.ok, true);
      assert.equal(putJson.allDisabled, true);
    } finally {
      close();
    }
  });

  it('blocks SaePlus, AdminOLT, SmartOLT endpoints and scheduled() when disabled, and resumes when re-enabled', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    try {
      let saeFetchCalls = 0;
      let saeKeepAliveCalls = 0;
      let adminOltSnapshotCalls = 0;
      let adminOltKeepAliveCalls = 0;
      let pushCalls = 0;

      const env = {
        DB: db,
        AUTH_TOKEN_SECRET: 'test-auth-secret-enforcement',
        CORS_ALLOWED_ORIGINS: '*',
        SMARTOLT_INGEST_TOKEN: 'smartolt-secret-tok',
        PUSH_SENDER: async () => {
          pushCalls += 1;
          return { ok: true, status: 201, expired: false };
        },
        SAE_CLIENT: {
          async keepAlive() {
            saeKeepAliveCalls += 1;
            return { ok: true };
          },
          async fetchAsignarImprimirOrdenes() {
            saeFetchCalls += 1;
            return {
              orders: [],
              totalCount: 0,
              returnedCount: 0,
              truncated: false,
              fetchedAt: '2026-12-21T13:00:00.000Z',
              fromCache: false,
            };
          },
        },
        ADMINOLT_CLIENT: {
          async keepAlive() {
            adminOltKeepAliveCalls += 1;
            return { ok: true };
          },
          async fetchMonitorSnapshot() {
            adminOltSnapshotCalls += 1;
            return {
              olts: [],
              hubOnus: [],
              excludedCount: 0,
              fetchedAt: '2026-12-21T13:00:00.000Z',
              fromCache: false,
            };
          },
        },
      };

      const superToken = await loginRole(env, '31241', 'noc');

      // Disable all 3
      const disableRes = await worker.fetch(
        makeRequest('/api/system/integrations', {
          method: 'PUT',
          token: superToken,
          body: { enabled: false },
        }),
        env
      );
      assert.equal(disableRes.status, 200);

      // SaePlus /noc/ordenes blocked
      const nocRes = await worker.fetch(makeRequest('/api/noc/ordenes?refresh=1', { token: superToken }), env);
      assert.equal(nocRes.status, 200);
      const nocJson = await nocRes.json();
      assert.equal(nocJson.disabled, true);
      assert.deepEqual(nocJson.data, []);
      assert.equal(saeFetchCalls, 0);

      // SaePlus /ordenes-sae?sync=1 skips sync but returns history
      const osRes = await worker.fetch(makeRequest('/api/ordenes-sae?sync=1', { token: superToken }), env);
      assert.equal(osRes.status, 200);
      const osJson = await osRes.json();
      assert.equal(osJson.ok, true);
      assert.equal(osJson.sync.disabled, true);
      assert.equal(osJson.sync.attempted, false);
      assert.equal(saeFetchCalls, 0);

      // AdminOLT /adminolt/status blocked (both normal and refresh=1)
      const admRes = await worker.fetch(makeRequest('/api/adminolt/status', { token: superToken }), env);
      assert.equal(admRes.status, 200);
      const admJson = await admRes.json();
      assert.equal(admJson.disabled, true);
      assert.deepEqual(admJson.data, { olts: [], hubOnus: [] });

      const admRefreshRes = await worker.fetch(
        makeRequest('/api/adminolt/status?refresh=1', { token: superToken }),
        env
      );
      assert.equal((await admRefreshRes.json()).disabled, true);
      assert.equal(adminOltSnapshotCalls, 0);

      // SmartOLT /smartolt/status blocked
      const smartStatusRes = await worker.fetch(
        makeRequest('/api/smartolt/status', { token: superToken }),
        env
      );
      assert.equal(smartStatusRes.status, 200);
      const smartStatusJson = await smartStatusRes.json();
      assert.equal(smartStatusJson.disabled, true);
      assert.equal(smartStatusJson.hasData, false);
      assert.equal(smartStatusJson.agentHealth.status, 'disabled');

      // SmartOLT /smartolt/ingest GET requires token and reports paused
      const ingestGetNoAuth = await worker.fetch(makeRequest('/api/smartolt/ingest'), env);
      assert.equal(ingestGetNoAuth.status, 401);

      const ingestGetRes = await worker.fetch(
        makeRequest('/api/smartolt/ingest', { token: 'smartolt-secret-tok' }),
        env
      );
      assert.equal(ingestGetRes.status, 200);
      const ingestGetJson = await ingestGetRes.json();
      assert.equal(ingestGetJson.enabled, false);
      assert.equal(ingestGetJson.disabled, true);

      // SmartOLT /smartolt/ingest POST ignores payload while disabled
      const ingestPostRes = await worker.fetch(
        makeRequest('/api/smartolt/ingest', {
          method: 'POST',
          token: 'smartolt-secret-tok',
          body: {
            agentHealth: { status: 'ok', reason: null, cooldownUntil: null },
            snapshot: { collectedAt: '2026-12-21T13:00:00.000Z', olts: [], hubs: [], sectoriales: [] },
          },
        }),
        env
      );
      assert.equal(ingestPostRes.status, 200);
      const ingestPostJson = await ingestPostRes.json();
      assert.equal(ingestPostJson.disabled, true);
      assert.equal(ingestPostJson.ignored, true);
      assert.equal(ingestPostJson.agentStatus, 'disabled');
      assert.equal(pushCalls, 0);

      // scheduled() must skip both SaePlus and AdminOLT
      await worker.scheduled({ scheduledTime: 0 }, env, {});
      assert.equal(saeKeepAliveCalls, 0);
      assert.equal(saeFetchCalls, 0);
      assert.equal(adminOltSnapshotCalls, 0);
      assert.equal(adminOltKeepAliveCalls, 0);

      // Re-enable all 3
      const enableRes = await worker.fetch(
        makeRequest('/api/system/integrations', {
          method: 'PUT',
          token: superToken,
          body: { enabled: true },
        }),
        env
      );
      assert.equal(enableRes.status, 200);

      const nocAfter = await worker.fetch(makeRequest('/api/noc/ordenes?refresh=1', { token: superToken }), env);
      assert.equal((await nocAfter.json()).disabled, undefined);
      assert.equal(saeFetchCalls, 1);

      const admAfter = await worker.fetch(makeRequest('/api/adminolt/status?refresh=1', { token: superToken }), env);
      assert.equal((await admAfter.json()).disabled, undefined);
      assert.equal(adminOltSnapshotCalls, 1);

      const ingestGetAfter = await worker.fetch(
        makeRequest('/api/smartolt/ingest', { token: 'smartolt-secret-tok' }),
        env
      );
      assert.equal((await ingestGetAfter.json()).enabled, true);

      await worker.scheduled({ scheduledTime: 0 }, env, {});
      assert.equal(saeKeepAliveCalls, 1);
      assert.equal(saeFetchCalls, 2);
      assert.equal(adminOltSnapshotCalls, 2);
    } finally {
      close();
    }
  });
});
