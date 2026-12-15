import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createD1Mock } from './helpers/d1Mock.js';
import worker from '../worker/index.js';
import {
  AUTH_SESSION_TTL_MS,
  hashClave,
  signSessionToken,
  verifySessionToken,
} from '../worker/authRepository.js';
import { listActiveTechnicians } from '../worker/userRepository.js';

function makeRequest(urlPath, { method = 'GET', body, token, headers: extraHeaders = {} } = {}) {
  const headers = new Headers({
    Accept: 'application/json',
    ...extraHeaders,
  });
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
    AUTH_TOKEN_SECRET: 'test-secret-key-for-auth',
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

describe('worker auth and user management', () => {
  it('verifies token signing, expiry, and default seeded login roles (superadmin, admin, analista)', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const env = makeEnv(db);

    try {
      assert.equal(AUTH_SESSION_TTL_MS, 6 * 60 * 60 * 1000);
      assert.equal(
        hashClave('31241'),
        'd9aafc7650c588f489df88b94873adbeec5bf89d73da18b3c43ff37f8ee7ea8b'
      );

      const now = 1_700_000_000_000;
      const token = signSessionToken(
        {
          sub: 1,
          rol: 'superadmin',
          nombre: 'Superadmin',
          area: null,
          iat: now,
          exp: now + 60_000,
        },
        env
      );
      const verified = verifySessionToken(token, env, now + 30_000);
      assert.equal(verified?.sub, 1);
      assert.equal(verified?.rol, 'superadmin');
      assert.equal(verifySessionToken(token, env, now + 60_000), null);
      assert.equal(verifySessionToken(`${token}tampered`, env, now + 1_000), null);

      const superLogin = await loginAs(env, '31241', 'noc');
      assert.equal(superLogin.status, 200);
      assert.equal(superLogin.json.ok, true);
      assert.equal(superLogin.json.user.rol, 'superadmin');
      assert.ok(superLogin.json.token);

      const adminLogin = await loginAs(env, 'wave2026', 'noc');
      assert.equal(adminLogin.status, 200);
      assert.equal(adminLogin.json.user.rol, 'admin');

      const analistaLogin = await loginAs(env, 'wave123', 'noc');
      assert.equal(analistaLogin.status, 200);
      assert.equal(analistaLogin.json.user.rol, 'analista');

      const badLogin = await loginAs(env, 'clave-inexistente', 'noc');
      assert.equal(badLogin.status, 401);
      assert.equal(badLogin.json.code, 'INVALID_CREDENTIALS');

      const badScope = await loginAs(env, 'wave2026', 'desconocido');
      assert.equal(badScope.status, 400);
    } finally {
      close();
    }
  });

  it('allows admin to create a tecnico and enforces portal scope rules', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const env = makeEnv(db);

    try {
      const adminLogin = await loginAs(env, 'wave2026', 'noc');
      assert.equal(adminLogin.status, 200);
      const adminToken = adminLogin.json.token;

      const createTechRes = await worker.fetch(
        makeRequest('/api/usuarios', {
          method: 'POST',
          token: adminToken,
          body: {
            nombre: 'Carlos Técnico',
            rol: 'tecnico',
            area: 'Planta Externa',
            clave: 'tech2026',
          },
        }),
        env
      );
      assert.equal(createTechRes.status, 201);
      const createTechJson = await createTechRes.json();
      assert.equal(createTechJson.ok, true);
      assert.equal(createTechJson.data.rol, 'tecnico');
      assert.equal(createTechJson.data.area, 'Planta Externa');
      assert.equal('clave_hash' in createTechJson.data, false);

      const activeTechs = await listActiveTechnicians(db);
      assert.equal(activeTechs.length, 1);
      assert.equal(activeTechs[0].nombre, 'Carlos Técnico');

      const techLoginOk = await loginAs(env, 'tech2026', 'tecnico');
      assert.equal(techLoginOk.status, 200);
      assert.equal(techLoginOk.json.user.rol, 'tecnico');

      const techInNoc = await loginAs(env, 'tech2026', 'noc');
      assert.equal(techInNoc.status, 403);
      assert.equal(techInNoc.json.code, 'INVALID_PORTAL_ROLE');

      const adminInTech = await loginAs(env, 'wave2026', 'tecnico');
      assert.equal(adminInTech.status, 403);
      assert.equal(adminInTech.json.code, 'INVALID_PORTAL_ROLE');
    } finally {
      close();
    }
  });

  it('enforces superadmin visibility and mutation protection against admin while allowing superadmin full control', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const env = makeEnv(db);

    try {
      const superLogin = await loginAs(env, '31241', 'noc');
      const superToken = superLogin.json.token;
      const superId = superLogin.json.user.id;

      const adminLogin = await loginAs(env, 'wave2026', 'noc');
      const adminToken = adminLogin.json.token;

      // Admin listing omits superadmin
      const adminListRes = await worker.fetch(
        makeRequest('/api/usuarios', { token: adminToken }),
        env
      );
      assert.equal(adminListRes.status, 200);
      const adminListJson = await adminListRes.json();
      assert.equal(
        adminListJson.data.some((u) => u.rol === 'superadmin'),
        false
      );
      for (const u of adminListJson.data) {
        assert.equal('clave_hash' in u, false);
      }

      // Admin cannot create superadmin
      const createSuperAsAdmin = await worker.fetch(
        makeRequest('/api/usuarios', {
          method: 'POST',
          token: adminToken,
          body: { nombre: 'Rogue Super', rol: 'superadmin', clave: 'rogue999' },
        }),
        env
      );
      assert.equal(createSuperAsAdmin.status, 403);
      assert.equal((await createSuperAsAdmin.json()).code, 'FORBIDDEN_SUPERADMIN');

      // Admin cannot update or delete superadmin
      const putSuperAsAdmin = await worker.fetch(
        makeRequest(`/api/usuarios/${superId}`, {
          method: 'PUT',
          token: adminToken,
          body: { nombre: 'Hijacked', clave: 'hijack99' },
        }),
        env
      );
      assert.equal(putSuperAsAdmin.status, 403);
      assert.equal((await putSuperAsAdmin.json()).code, 'FORBIDDEN_SUPERADMIN');

      const delSuperAsAdmin = await worker.fetch(
        makeRequest(`/api/usuarios/${superId}`, {
          method: 'DELETE',
          token: adminToken,
        }),
        env
      );
      assert.equal(delSuperAsAdmin.status, 403);
      assert.equal((await delSuperAsAdmin.json()).code, 'FORBIDDEN_SUPERADMIN');

      // Superadmin sees all users including superadmin
      const superListRes = await worker.fetch(
        makeRequest('/api/usuarios', { token: superToken }),
        env
      );
      assert.equal(superListRes.status, 200);
      const superListJson = await superListRes.json();
      assert.equal(
        superListJson.data.some((u) => u.rol === 'superadmin'),
        true
      );

      // Last active superadmin cannot be deactivated, demoted, or deleted even by superadmin
      const deactivateLastSuper = await worker.fetch(
        makeRequest(`/api/usuarios/${superId}`, {
          method: 'PUT',
          token: superToken,
          body: { activo: 0 },
        }),
        env
      );
      assert.equal(deactivateLastSuper.status, 409);
      assert.equal((await deactivateLastSuper.json()).code, 'CANNOT_MODIFY_LAST_SUPERADMIN');

      const demoteLastSuper = await worker.fetch(
        makeRequest(`/api/usuarios/${superId}`, {
          method: 'PUT',
          token: superToken,
          body: { rol: 'admin' },
        }),
        env
      );
      assert.equal(demoteLastSuper.status, 409);
      assert.equal((await demoteLastSuper.json()).code, 'CANNOT_MODIFY_LAST_SUPERADMIN');

      const deleteLastSuper = await worker.fetch(
        makeRequest(`/api/usuarios/${superId}`, {
          method: 'DELETE',
          token: superToken,
        }),
        env
      );
      assert.equal(deleteLastSuper.status, 409);
      assert.equal((await deleteLastSuper.json()).code, 'CANNOT_DELETE_LAST_SUPERADMIN');

      // Superadmin can manage admin/analista/tecnico
      const newAnalistaRes = await worker.fetch(
        makeRequest('/api/usuarios', {
          method: 'POST',
          token: superToken,
          body: { nombre: 'Analista Dos', rol: 'analista', clave: 'ana2222' },
        }),
        env
      );
      assert.equal(newAnalistaRes.status, 201);
      const newAnalistaId = (await newAnalistaRes.json()).data.id;

      const editAnalistaRes = await worker.fetch(
        makeRequest(`/api/usuarios/${newAnalistaId}`, {
          method: 'PUT',
          token: superToken,
          body: { nombre: 'Analista Editado' },
        }),
        env
      );
      assert.equal(editAnalistaRes.status, 200);
      assert.equal((await editAnalistaRes.json()).data.nombre, 'Analista Editado');
    } finally {
      close();
    }
  });

  it('rotates claves immediately, enforces duplicate clave conflict, and never leaks clave_hash', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const env = makeEnv(db);

    try {
      const adminToken = (await loginAs(env, 'wave2026', 'noc')).json.token;

      const createdRes = await worker.fetch(
        makeRequest('/api/usuarios', {
          method: 'POST',
          token: adminToken,
          body: { nombre: 'Luis Operador', rol: 'analista', clave: 'oldkey1' },
        }),
        env
      );
      assert.equal(createdRes.status, 201);
      const createdJson = await createdRes.json();
      assert.equal('clave_hash' in createdJson.data, false);
      const userId = createdJson.data.id;

      // Duplicate clave on create
      const dupCreateRes = await worker.fetch(
        makeRequest('/api/usuarios', {
          method: 'POST',
          token: adminToken,
          body: { nombre: 'Otro', rol: 'analista', clave: 'oldkey1' },
        }),
        env
      );
      assert.equal(dupCreateRes.status, 409);
      assert.equal((await dupCreateRes.json()).code, 'DUPLICATE_CLAVE');

      // Duplicate clave on update
      const dupUpdateRes = await worker.fetch(
        makeRequest(`/api/usuarios/${userId}`, {
          method: 'PUT',
          token: adminToken,
          body: { clave: 'wave123' },
        }),
        env
      );
      assert.equal(dupUpdateRes.status, 409);
      assert.equal((await dupUpdateRes.json()).code, 'DUPLICATE_CLAVE');

      // Rotate clave
      const rotateRes = await worker.fetch(
        makeRequest(`/api/usuarios/${userId}`, {
          method: 'PUT',
          token: adminToken,
          body: { clave: 'newkey2' },
        }),
        env
      );
      assert.equal(rotateRes.status, 200);
      const rotateJson = await rotateRes.json();
      assert.equal('clave_hash' in rotateJson.data, false);

      // Old clave fails, new clave succeeds
      const oldLogin = await loginAs(env, 'oldkey1', 'noc');
      assert.equal(oldLogin.status, 401);

      const newLogin = await loginAs(env, 'newkey2', 'noc');
      assert.equal(newLogin.status, 200);
      assert.equal(newLogin.json.user.id, userId);
    } finally {
      close();
    }
  });

  it('immediately revokes unexpired tokens when a user is deactivated or deleted', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const env = makeEnv(db);

    try {
      const adminToken = (await loginAs(env, 'wave2026', 'noc')).json.token;

      // Create tech 1 -> login -> verify /auth/me -> deactivate -> verify /auth/me returns 401
      const tech1Res = await worker.fetch(
        makeRequest('/api/usuarios', {
          method: 'POST',
          token: adminToken,
          body: { nombre: 'Tech Uno', rol: 'tecnico', area: 'Fibra', clave: 'tech111' },
        }),
        env
      );
      const tech1Id = (await tech1Res.json()).data.id;
      const tech1Token = (await loginAs(env, 'tech111', 'tecnico')).json.token;

      const meOk = await worker.fetch(makeRequest('/api/auth/me', { token: tech1Token }), env);
      assert.equal(meOk.status, 200);
      assert.equal((await meOk.json()).user.id, tech1Id);

      const deactivateRes = await worker.fetch(
        makeRequest(`/api/usuarios/${tech1Id}`, {
          method: 'PUT',
          token: adminToken,
          body: { activo: 0 },
        }),
        env
      );
      assert.equal(deactivateRes.status, 200);
      assert.equal((await deactivateRes.json()).data.activo, false);

      const meAfterDeactivate = await worker.fetch(
        makeRequest('/api/auth/me', { token: tech1Token }),
        env
      );
      assert.equal(meAfterDeactivate.status, 401);
      assert.equal((await meAfterDeactivate.json()).code, 'UNAUTHORIZED');

      // Create tech 2 -> login -> delete -> verify /auth/me returns 401
      const tech2Res = await worker.fetch(
        makeRequest('/api/usuarios', {
          method: 'POST',
          token: adminToken,
          body: { nombre: 'Tech Dos', rol: 'tecnico', area: 'NOC', clave: 'tech222' },
        }),
        env
      );
      const tech2Id = (await tech2Res.json()).data.id;
      const tech2Token = (await loginAs(env, 'tech222', 'tecnico')).json.token;

      const delRes = await worker.fetch(
        makeRequest(`/api/usuarios/${tech2Id}`, {
          method: 'DELETE',
          token: adminToken,
        }),
        env
      );
      assert.equal(delRes.status, 200);

      const meAfterDelete = await worker.fetch(
        makeRequest('/api/auth/me', { token: tech2Token }),
        env
      );
      assert.equal(meAfterDelete.status, 401);
      assert.equal((await meAfterDelete.json()).code, 'UNAUTHORIZED');
    } finally {
      close();
    }
  });

  it('rejects unauthenticated and non-admin roles on /api/usuarios and /api/auth/me, and supports Bearer on /api/ordenes-sae', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const env = makeEnv(db);

    try {
      // Unauthenticated requests
      const unauthMe = await worker.fetch(makeRequest('/api/auth/me'), env);
      assert.equal(unauthMe.status, 401);
      assert.equal((await unauthMe.json()).code, 'UNAUTHORIZED');

      const unauthUsers = await worker.fetch(makeRequest('/api/usuarios'), env);
      assert.equal(unauthUsers.status, 401);
      assert.equal((await unauthUsers.json()).code, 'UNAUTHORIZED');

      const unauthCreate = await worker.fetch(
        makeRequest('/api/usuarios', {
          method: 'POST',
          body: { nombre: 'X', rol: 'analista', clave: 'xxxx' },
        }),
        env
      );
      assert.equal(unauthCreate.status, 401);

      // Analista & tecnico forbidden on /api/usuarios
      const analistaToken = (await loginAs(env, 'wave123', 'noc')).json.token;
      const adminToken = (await loginAs(env, 'wave2026', 'noc')).json.token;

      const techRes = await worker.fetch(
        makeRequest('/api/usuarios', {
          method: 'POST',
          token: adminToken,
          body: { nombre: 'Tech Tres', rol: 'tecnico', clave: 'tech333' },
        }),
        env
      );
      assert.equal(techRes.status, 201);
      const techToken = (await loginAs(env, 'tech333', 'tecnico')).json.token;

      for (const token of [analistaToken, techToken]) {
        const listRes = await worker.fetch(makeRequest('/api/usuarios', { token }), env);
        assert.equal(listRes.status, 403);
        assert.equal((await listRes.json()).code, 'FORBIDDEN_ROLE');

        const postRes = await worker.fetch(
          makeRequest('/api/usuarios', {
            method: 'POST',
            token,
            body: { nombre: 'X', rol: 'analista', clave: 'xxxx' },
          }),
          env
        );
        assert.equal(postRes.status, 403);
        assert.equal((await postRes.json()).code, 'FORBIDDEN_ROLE');
      }

      // /api/ordenes-sae accepts admin/superadmin Bearer session
      const saeAdminRes = await worker.fetch(
        makeRequest('/api/ordenes-sae', { token: adminToken }),
        env
      );
      assert.equal(saeAdminRes.status, 200);

      const saeAnalistaRes = await worker.fetch(
        makeRequest('/api/ordenes-sae', { token: analistaToken }),
        env
      );
      assert.equal(saeAnalistaRes.status, 403);
    } finally {
      close();
    }
  });
});
