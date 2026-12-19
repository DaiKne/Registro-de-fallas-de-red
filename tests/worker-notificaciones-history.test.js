import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createD1Mock } from './helpers/d1Mock.js';
import worker from '../worker/index.js';
import { HttpError } from '../worker/errors.js';
import { listNotificaciones, saveNotificacion } from '../worker/notificacionesRepository.js';

function makeRequest(urlPath, { method = 'GET', body, token } = {}) {
  const headers = new Headers({
    Accept: 'application/json',
    Origin: 'https://noc.example',
  });
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const init = { method, headers };
  if (body !== undefined) {
    headers.set('Content-Type', 'application/json');
    init.body = JSON.stringify(body);
  }
  return new Request(`https://registro-noc.workers.dev${urlPath}`, init);
}

function makeEnv(db) {
  return {
    DB: db,
    CORS_ALLOWED_ORIGINS: '*',
    AUTH_TOKEN_SECRET: 'test-secret-notificaciones-history',
  };
}

async function loginAs(env, clave, scope = 'noc') {
  const res = await worker.fetch(
    makeRequest('/api/auth/login', { method: 'POST', body: { clave, scope } }),
    env
  );
  assert.equal(res.status, 200);
  const json = await res.json();
  return json.token;
}

describe('notificacionesRepository pagination and search', () => {
  it('paginates results with real COUNT(*) total, totalPages, and hasMore', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    try {
      const insertedIds = [];
      for (let i = 1; i <= 5; i += 1) {
        const saved = await saveNotificacion(db, {
          tipo: 'operaciones_recibida',
          categoria: 'operaciones',
          destinoRol: 'noc',
          titulo: `Notificación #${i}`,
          mensaje: `Detalle ${i}`,
        });
        insertedIds.push(saved.id);
      }

      const page1 = await listNotificaciones(db, { limit: 2, page: 1 });
      const page2 = await listNotificaciones(db, { limit: 2, page: 2 });
      const page3 = await listNotificaciones(db, { limit: 2, page: 3 });

      assert.equal(page1.total, 5);
      assert.equal(page1.page, 1);
      assert.equal(page1.limit, 2);
      assert.equal(page1.totalPages, 3);
      assert.equal(page1.hasMore, true);
      assert.deepEqual(
        page1.data.map((n) => n.id),
        [insertedIds[4], insertedIds[3]]
      );

      assert.equal(page2.total, 5);
      assert.equal(page2.page, 2);
      assert.equal(page2.totalPages, 3);
      assert.equal(page2.hasMore, true);
      assert.deepEqual(
        page2.data.map((n) => n.id),
        [insertedIds[2], insertedIds[1]]
      );

      assert.equal(page3.total, 5);
      assert.equal(page3.page, 3);
      assert.equal(page3.totalPages, 3);
      assert.equal(page3.hasMore, false);
      assert.deepEqual(
        page3.data.map((n) => n.id),
        [insertedIds[0]]
      );

      const allIds = [...page1.data, ...page2.data, ...page3.data].map((n) => n.id);
      assert.equal(new Set(allIds).size, 5);
    } finally {
      close();
    }
  });

  it('rejects invalid page values with 400 INVALID_FILTER', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    try {
      for (const badPage of ['0', '-1', 'abc']) {
        await assert.rejects(
          () => listNotificaciones(db, { page: badPage }),
          (err) => {
            assert.ok(err instanceof HttpError);
            assert.equal(err.status, 400);
            assert.equal(err.code, 'INVALID_FILTER');
            return true;
          }
        );
      }
    } finally {
      close();
    }
  });

  it('filters by case-insensitive q across titulo, mensaje, actor_nombre, correlativo, tipo, and escapes SQL wildcards', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    try {
      await saveNotificacion(db, {
        tipo: 'operaciones_comentario',
        categoria: 'operaciones',
        destinoRol: 'noc',
        titulo: 'Corte 100% fibra',
        mensaje: 'Se requiere empalme urgente',
        actorNombre: 'Operador Norte',
      });
      await saveNotificacion(db, {
        tipo: 'operaciones_recibida',
        categoria: 'operaciones',
        destinoRol: 'noc',
        titulo: 'Orden asignada',
        mensaje: 'Cuadrilla en ruta',
        actorNombre: 'Carlos Pérez',
      });
      await saveNotificacion(db, {
        tipo: 'derivacion_creada',
        categoria: 'derivacion',
        destinoRol: 'tecnico',
        titulo: 'Nuevo reporte remitido',
        mensaje: 'Revisar caja NAP',
        correlativo: 'CORR-77',
      });
      await saveNotificacion(db, {
        tipo: 'adminolt_estado',
        categoria: 'adminolt',
        destinoRol: 'noc',
        titulo: 'Estado normal',
        mensaje: 'Sin incidentes',
        actorNombre: 'Sistema',
      });

      const byActor = await listNotificaciones(db, { q: 'carlos' });
      assert.equal(byActor.total, 1);
      assert.equal(byActor.data[0].actorNombre, 'Carlos Pérez');

      const byCorr = await listNotificaciones(db, { q: 'corr-77' });
      assert.equal(byCorr.total, 1);
      assert.equal(byCorr.data[0].correlativo, 'CORR-77');

      const byPercent = await listNotificaciones(db, { q: '100%' });
      assert.equal(byPercent.total, 1);
      assert.equal(byPercent.data[0].titulo, 'Corte 100% fibra');

      const byLiteralUnderscore = await listNotificaciones(db, { q: 'estado_normal' });
      assert.equal(byLiteralUnderscore.total, 0);

      const byLiteralTypeUnderscore = await listNotificaciones(db, { q: 'adminolt_estado' });
      assert.equal(byLiteralTypeUnderscore.total, 1);
      assert.equal(byLiteralTypeUnderscore.data[0].titulo, 'Estado normal');

      const byMessage = await listNotificaciones(db, { q: 'empalme urgente' });
      assert.equal(byMessage.total, 1);
      assert.equal(byMessage.data[0].titulo, 'Corte 100% fibra');

      const byEscapeBang = await listNotificaciones(db, { q: '!' });
      assert.equal(byEscapeBang.total, 0);
    } finally {
      close();
    }
  });
});

describe('GET /api/notificaciones role scoping & pagination', () => {
  it('allows admin and superadmin full paginated search while strictly scoping analista to operaciones/noc', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const env = makeEnv(db);
    try {
      const superToken = await loginAs(env, '31241', 'noc');
      const adminToken = await loginAs(env, 'wave2026', 'noc');
      const analistaToken = await loginAs(env, 'wave123', 'noc');

      const createTechRes = await worker.fetch(
        makeRequest('/api/usuarios', {
          method: 'POST',
          token: adminToken,
          body: { nombre: 'Técnico Hist', rol: 'tecnico', area: 'Operaciones', clave: 'techhist1' },
        }),
        env
      );
      assert.equal(createTechRes.status, 201);
      const techToken = await loginAs(env, 'techhist1', 'tecnico');

      await saveNotificacion(db, {
        tipo: 'operaciones_recibida',
        categoria: 'operaciones',
        destinoRol: 'noc',
        titulo: 'Orden recibida',
        mensaje: 'Confirmada por cuadrilla',
        actorNombre: 'Técnico Hist',
      });
      await saveNotificacion(db, {
        tipo: 'derivacion_creada',
        categoria: 'derivacion',
        destinoRol: 'tecnico',
        titulo: 'Nuevo reporte remitido',
        mensaje: 'Asignado a Operaciones',
        actorNombre: 'Analista NOC',
      });
      await saveNotificacion(db, {
        tipo: 'adminolt_estado',
        categoria: 'adminolt',
        destinoRol: 'noc',
        titulo: 'AdminOLT · OLT1',
        mensaje: 'ONLINE → OFFLINE',
      });

      // admin & superadmin paginated full history
      for (const token of [adminToken, superToken]) {
        const res = await worker.fetch(
          makeRequest('/api/notificaciones?limit=2&page=1', { token }),
          env
        );
        assert.equal(res.status, 200);
        const json = await res.json();
        assert.equal(json.ok, true);
        assert.equal(json.total, 3);
        assert.equal(json.data.length, 2);
        assert.equal(json.page, 1);
        assert.equal(json.limit, 2);
        assert.equal(json.totalPages, 2);
        assert.equal(json.hasMore, true);
      }

      // admin filtered by destino + q
      const filteredRes = await worker.fetch(
        makeRequest('/api/notificaciones?destino=tecnico&q=remitido', { token: adminToken }),
        env
      );
      assert.equal(filteredRes.status, 200);
      const filteredJson = await filteredRes.json();
      assert.equal(filteredJson.total, 1);
      assert.equal(filteredJson.data[0].categoria, 'derivacion');

      // analista without filters is forced to operaciones/noc
      const anaDefaultRes = await worker.fetch(
        makeRequest('/api/notificaciones', { token: analistaToken }),
        env
      );
      assert.equal(anaDefaultRes.status, 200);
      const anaDefaultJson = await anaDefaultRes.json();
      assert.equal(anaDefaultJson.total, 1);
      assert.equal(anaDefaultJson.data[0].categoria, 'operaciones');
      assert.equal(anaDefaultJson.data[0].destinoRol, 'noc');

      // analista requesting adminolt or destino=tecnico is forbidden
      for (const qs of ['categoria=adminolt', 'destino=tecnico']) {
        const deniedRes = await worker.fetch(
          makeRequest(`/api/notificaciones?${qs}`, { token: analistaToken }),
          env
        );
        assert.equal(deniedRes.status, 403);
        const deniedJson = await deniedRes.json();
        assert.equal(deniedJson.code, 'FORBIDDEN_ROLE');
      }

      // analista polling endpoint continues to work
      const anaPollRes = await worker.fetch(
        makeRequest('/api/notificaciones?categoria=operaciones&destino=noc&limit=100', {
          token: analistaToken,
        }),
        env
      );
      assert.equal(anaPollRes.status, 200);
      assert.equal((await anaPollRes.json()).total, 1);

      // tecnico remains blocked
      const techRes = await worker.fetch(
        makeRequest('/api/notificaciones', { token: techToken }),
        env
      );
      assert.equal(techRes.status, 403);
    } finally {
      close();
    }
  });
});

describe('PHP NotificacionesRepository MySQL prepared-statement parity', () => {
  it('uses distinct :q1..:q5 placeholders instead of repeating :q_like (ATTR_EMULATE_PREPARES=false)', () => {
    const phpPath = path.resolve(process.cwd(), 'api/src/NotificacionesRepository.php');
    const phpSrc = fs.readFileSync(phpPath, 'utf8');
    assert.doesNotMatch(phpSrc, /:q_like\b/);
    for (let i = 1; i <= 5; i += 1) {
      assert.match(phpSrc, new RegExp(`:q${i}\\b`));
    }
  });
});
