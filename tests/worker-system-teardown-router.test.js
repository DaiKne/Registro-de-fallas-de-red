import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createD1Mock, createKvMock } from './helpers/d1Mock.js';
import { HttpError } from '../worker/errors.js';
import worker from '../worker/index.js';
import { listUserTables } from '../worker/systemBackupRepository.js';

const CONFIRM_PHRASE = 'ELIMINAR TODO REGISTRO-NOC';
const SUPERADMIN_CLAVE = '31241';
const ADMIN_CLAVE = 'wave2026';
const ANALISTA_CLAVE = 'wave123';
const TARGET_EMAIL = 'indriagodiego6@gmail.com';
const VALID_ZIP_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x00, 0x00]);
const VALID_SNAPSHOT_META = {
  fileCount: 42,
  compressedBytes: VALID_ZIP_BYTES.byteLength,
  generatedAt: '2026-12-20T18:00:00.000Z',
  sha256: 'deadbeef'.repeat(8),
};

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

async function loginAs(env, clave, scope = 'noc') {
  const res = await worker.fetch(
    makeRequest('/api/auth/login', {
      method: 'POST',
      body: { clave, scope },
    }),
    env
  );
  const json = await res.json();
  assert.equal(res.status, 200, `Login failed for ${clave}: ${JSON.stringify(json)}`);
  return json.token;
}

function makeDriveClientMock(calls, impl) {
  return {
    async uploadAndVerifyBackupBundle(payload) {
      calls.push('drive_upload_verify');
      if (impl) return impl(payload);
      return {
        targetEmail: TARGET_EMAIL,
        accountEmail: TARGET_EMAIL,
        folderId: 'folder-123',
        folderName: payload.folderName,
        folderUrl: 'https://drive.google.com/drive/folders/folder-123',
        files: payload.files.map((f, idx) => ({
          id: `file-${idx + 1}`,
          name: f.name,
          size: f.bytes.byteLength,
          md5: `md5-${idx + 1}`,
          sha256: `sha-${idx + 1}`,
          webViewLink: `https://drive.google.com/file/d/file-${idx + 1}/view`,
        })),
      };
    },
  };
}

function makeCfClientMock(calls, { verifyImpl, deleteImpl } = {}) {
  return {
    async verifyWorkerAccess() {
      calls.push('cf_preflight');
      if (verifyImpl) return verifyImpl();
      return { accessible: true, workerName: 'registro-noc', accountId: 'acc-123' };
    },
    async deleteDeployedWorker() {
      calls.push('cf_delete_worker');
      if (deleteImpl) return deleteImpl();
      return { deleted: true, workerName: 'registro-noc', accountId: 'acc-123' };
    },
  };
}

function makeAssetsMock({ zipBytes = VALID_ZIP_BYTES, meta = VALID_SNAPSHOT_META, zipStatus = 200, metaStatus = 200 } = {}) {
  return {
    async fetch(req) {
      const url = typeof req === 'string' ? new URL(req) : new URL(req.url);
      if (url.pathname === '/_internal/system-snapshot.zip') {
        return new Response(zipStatus === 200 ? zipBytes : 'not found', { status: zipStatus });
      }
      if (url.pathname === '/_internal/system-snapshot.json') {
        return new Response(metaStatus === 200 ? JSON.stringify(meta) : 'not found', {
          status: metaStatus,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('missing', { status: 404 });
    },
  };
}

function createFixture(overrides = {}) {
  const { db, sqlite, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
  const kv = createKvMock({
    'cierres_jornada.json': JSON.stringify([{ id: 1, turno: 'Mañana' }]),
    'extra:key': 'valor-prueba',
  });
  const calls = [];
  const env = {
    DB: db,
    CIERRES_KV: kv,
    CORS_ALLOWED_ORIGINS: '*',
    AUTH_TOKEN_SECRET: 'test-teardown-secret',
    ASSETS: makeAssetsMock(),
    GOOGLE_DRIVE_CLIENT: makeDriveClientMock(calls),
    CLOUDFLARE_TEARDOWN_CLIENT: makeCfClientMock(calls),
    ...overrides,
  };
  return { db, sqlite, kv, calls, env, close };
}

async function listUserViews(db) {
  const res = await db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'view' AND lower(name) NOT LIKE 'sqlite\\_%' ESCAPE '\\'")
    .all();
  return (res?.results ?? []).map((r) => r.name);
}

describe('system teardown orchestrator and router', () => {
  it('enforces superadmin-only access on status and backup-and-destroy endpoints', async () => {
    const { env, close } = createFixture();
    try {
      const adminToken = await loginAs(env, ADMIN_CLAVE);
      const analistaToken = await loginAs(env, ANALISTA_CLAVE);

      // Unauthenticated -> 401
      const noAuthStatus = await worker.fetch(makeRequest('/api/system/teardown/status'), env);
      assert.equal(noAuthStatus.status, 401);

      const noAuthPost = await worker.fetch(
        makeRequest('/api/system/backup-and-destroy', {
          method: 'POST',
          body: { confirmText: CONFIRM_PHRASE, clave: SUPERADMIN_CLAVE },
        }),
        env
      );
      assert.equal(noAuthPost.status, 401);

      // admin -> 403
      const adminStatus = await worker.fetch(
        makeRequest('/api/system/teardown/status', { token: adminToken }),
        env
      );
      assert.equal(adminStatus.status, 403);

      const adminPost = await worker.fetch(
        makeRequest('/api/system/backup-and-destroy', {
          method: 'POST',
          token: adminToken,
          body: { confirmText: CONFIRM_PHRASE, clave: SUPERADMIN_CLAVE },
        }),
        env
      );
      assert.equal(adminPost.status, 403);

      // analista -> 403
      const analistaStatus = await worker.fetch(
        makeRequest('/api/system/teardown/status', { token: analistaToken }),
        env
      );
      assert.equal(analistaStatus.status, 403);

      const analistaPost = await worker.fetch(
        makeRequest('/api/system/backup-and-destroy', {
          method: 'POST',
          token: analistaToken,
          body: { confirmText: CONFIRM_PHRASE, clave: SUPERADMIN_CLAVE },
        }),
        env
      );
      assert.equal(analistaPost.status, 403);
    } finally {
      close();
    }
  });

  it('rejects wrong or lowercase confirmation phrase without touching data or external services', async () => {
    const { db, kv, calls, env, close } = createFixture();
    try {
      const superToken = await loginAs(env, SUPERADMIN_CLAVE);
      const initialTables = (await listUserTables(db)).length;

      for (const badPhrase of ['eliminar todo registro-noc', 'ELIMINAR TODO', '']) {
        const res = await worker.fetch(
          makeRequest('/api/system/backup-and-destroy', {
            method: 'POST',
            token: superToken,
            body: { confirmText: badPhrase, clave: SUPERADMIN_CLAVE },
          }),
          env
        );
        const json = await res.json();
        assert.equal(res.status, 400);
        assert.equal(json.code, 'INVALID_CONFIRMATION_TEXT');
        assert.equal(json.details?.destructiveStepReached, false);
      }

      assert.deepEqual(calls, []);
      assert.equal(kv.store.size, 2);
      assert.equal((await listUserTables(db)).length, initialTables);
    } finally {
      close();
    }
  });

  it('rejects invalid superadmin clave or another user valid clave (admin) without touching data', async () => {
    const { db, kv, calls, env, close } = createFixture();
    try {
      const superToken = await loginAs(env, SUPERADMIN_CLAVE);
      const initialTables = (await listUserTables(db)).length;

      for (const badClave of [ADMIN_CLAVE, ANALISTA_CLAVE, 'clave-incorrecta', '']) {
        const res = await worker.fetch(
          makeRequest('/api/system/backup-and-destroy', {
            method: 'POST',
            token: superToken,
            body: { confirmText: CONFIRM_PHRASE, clave: badClave },
          }),
          env
        );
        const json = await res.json();
        assert.equal(res.status, 403);
        assert.equal(json.code, 'INVALID_SUPERADMIN_CLAVE');
        assert.equal(json.details?.destructiveStepReached, false);
      }

      assert.deepEqual(calls, []);
      assert.equal(kv.store.size, 2);
      assert.equal((await listUserTables(db)).length, initialTables);
    } finally {
      close();
    }
  });

  it('aborts safely with destructiveStepReached=false when Drive upload fails', async () => {
    const { db, kv, calls, env, close } = createFixture();
    env.GOOGLE_DRIVE_CLIENT = makeDriveClientMock(calls, async () => {
      throw new HttpError(502, 'Error subiendo respaldo a Drive', 'DRIVE_UPLOAD_FAILED');
    });

    try {
      const superToken = await loginAs(env, SUPERADMIN_CLAVE);
      const initialTables = (await listUserTables(db)).length;

      const res = await worker.fetch(
        makeRequest('/api/system/backup-and-destroy', {
          method: 'POST',
          token: superToken,
          body: { confirmText: CONFIRM_PHRASE, clave: SUPERADMIN_CLAVE },
        }),
        env
      );
      const json = await res.json();

      assert.equal(res.status, 502);
      assert.equal(json.code, 'DRIVE_UPLOAD_FAILED');
      assert.equal(json.details?.destructiveStepReached, false);
      assert.deepEqual(calls, ['cf_preflight', 'drive_upload_verify']);
      assert.equal(kv.store.size, 2);
      assert.equal((await listUserTables(db)).length, initialTables);
    } finally {
      close();
    }
  });

  it('aborts safely before Drive when Cloudflare preflight fails or snapshot is missing/corrupt', async () => {
    // 1. CF preflight fails
    {
      const { db, kv, calls, env, close } = createFixture();
      env.CLOUDFLARE_TEARDOWN_CLIENT = makeCfClientMock(calls, {
        verifyImpl: async () => {
          throw new HttpError(502, 'Sin acceso al Worker', 'CLOUDFLARE_API_ERROR');
        },
      });
      try {
        const superToken = await loginAs(env, SUPERADMIN_CLAVE);
        const initialTables = (await listUserTables(db)).length;
        const res = await worker.fetch(
          makeRequest('/api/system/backup-and-destroy', {
            method: 'POST',
            token: superToken,
            body: { confirmText: CONFIRM_PHRASE, clave: SUPERADMIN_CLAVE },
          }),
          env
        );
        const json = await res.json();
        assert.equal(res.status, 502);
        assert.equal(json.details?.destructiveStepReached, false);
        assert.deepEqual(calls, ['cf_preflight']);
        assert.equal(kv.store.size, 2);
        assert.equal((await listUserTables(db)).length, initialTables);
      } finally {
        close();
      }
    }

    // 2. Snapshot missing
    {
      const { db, kv, calls, env, close } = createFixture({
        ASSETS: makeAssetsMock({ zipStatus: 404, metaStatus: 404 }),
      });
      try {
        const superToken = await loginAs(env, SUPERADMIN_CLAVE);
        const initialTables = (await listUserTables(db)).length;
        const res = await worker.fetch(
          makeRequest('/api/system/backup-and-destroy', {
            method: 'POST',
            token: superToken,
            body: { confirmText: CONFIRM_PHRASE, clave: SUPERADMIN_CLAVE },
          }),
          env
        );
        const json = await res.json();
        assert.equal(res.status, 500);
        assert.equal(json.code, 'SYSTEM_SNAPSHOT_MISSING');
        assert.equal(json.details?.destructiveStepReached, false);
        assert.deepEqual(calls, []);
        assert.equal(kv.store.size, 2);
        assert.equal((await listUserTables(db)).length, initialTables);
      } finally {
        close();
      }
    }

    // 3. Snapshot corrupt (bad magic bytes)
    {
      const { db, kv, calls, env, close } = createFixture({
        ASSETS: makeAssetsMock({ zipBytes: new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04]) }),
      });
      try {
        const superToken = await loginAs(env, SUPERADMIN_CLAVE);
        const initialTables = (await listUserTables(db)).length;
        const res = await worker.fetch(
          makeRequest('/api/system/backup-and-destroy', {
            method: 'POST',
            token: superToken,
            body: { confirmText: CONFIRM_PHRASE, clave: SUPERADMIN_CLAVE },
          }),
          env
        );
        const json = await res.json();
        assert.equal(res.status, 500);
        assert.equal(json.code, 'SYSTEM_SNAPSHOT_MISSING');
        assert.equal(json.details?.destructiveStepReached, false);
        assert.deepEqual(calls, []);
        assert.equal(kv.store.size, 2);
        assert.equal((await listUserTables(db)).length, initialTables);
      } finally {
        close();
      }
    }
  });

  it('reports TEARDOWN_PARTIAL_FAILURE with backup URL when destructive worker_delete fails', async () => {
    const { calls, env, close } = createFixture();
    env.CLOUDFLARE_TEARDOWN_CLIENT = makeCfClientMock(calls, {
      deleteImpl: async () => {
        throw new HttpError(502, 'Fallo eliminando Worker en Cloudflare', 'CLOUDFLARE_API_ERROR');
      },
    });

    try {
      const superToken = await loginAs(env, SUPERADMIN_CLAVE);
      const res = await worker.fetch(
        makeRequest('/api/system/backup-and-destroy', {
          method: 'POST',
          token: superToken,
          body: { confirmText: CONFIRM_PHRASE, clave: SUPERADMIN_CLAVE },
        }),
        env
      );
      const json = await res.json();

      assert.equal(res.status, 500);
      assert.equal(json.code, 'TEARDOWN_PARTIAL_FAILURE');
      assert.equal(json.details?.destructiveStepReached, true);
      assert.equal(json.details?.failedStep, 'worker_delete');
      assert.equal(json.details?.backup?.folderUrl, 'https://drive.google.com/drive/folders/folder-123');
      assert.equal(json.details?.partialTeardown?.kvDeletedKeys, 2);
      assert.ok(json.details?.partialTeardown?.d1DroppedTables > 0);
      assert.equal(json.details?.partialTeardown?.workerDeleted, false);
      assert.deepEqual(calls, ['cf_preflight', 'drive_upload_verify', 'cf_delete_worker']);
    } finally {
      close();
    }
  });

  it('prevents concurrent executions with 409 TEARDOWN_IN_PROGRESS', async () => {
    const { calls, env, close } = createFixture();
    let releaseDrive;
    let markDriveStarted;
    const driveStarted = new Promise((resolve) => {
      markDriveStarted = resolve;
    });
    const driveGate = new Promise((resolve) => {
      releaseDrive = resolve;
    });

    env.GOOGLE_DRIVE_CLIENT = makeDriveClientMock(calls, async (payload) => {
      markDriveStarted();
      await driveGate;
      return {
        targetEmail: TARGET_EMAIL,
        accountEmail: TARGET_EMAIL,
        folderId: 'folder-concurrent',
        folderName: payload.folderName,
        folderUrl: 'https://drive.google.com/drive/folders/folder-concurrent',
        files: payload.files.map((f, idx) => ({
          id: `c-${idx}`,
          name: f.name,
          size: f.bytes.byteLength,
          md5: `md5-${idx}`,
          sha256: `sha-${idx}`,
        })),
      };
    });

    try {
      const superToken = await loginAs(env, SUPERADMIN_CLAVE);

      const firstPromise = worker.fetch(
        makeRequest('/api/system/backup-and-destroy', {
          method: 'POST',
          token: superToken,
          body: { confirmText: CONFIRM_PHRASE, clave: SUPERADMIN_CLAVE },
        }),
        env
      );

      await driveStarted;

      const secondRes = await worker.fetch(
        makeRequest('/api/system/backup-and-destroy', {
          method: 'POST',
          token: superToken,
          body: { confirmText: CONFIRM_PHRASE, clave: SUPERADMIN_CLAVE },
        }),
        env
      );
      const secondJson = await secondRes.json();
      assert.equal(secondRes.status, 409);
      assert.equal(secondJson.code, 'TEARDOWN_IN_PROGRESS');

      releaseDrive();
      const firstRes = await firstPromise;
      assert.equal(firstRes.status, 200);
    } finally {
      releaseDrive?.();
      close();
    }
  });

  it('completes full status check, ordered backup bundle upload, KV purge, D1 drop, and Worker delete', async () => {
    const { db, sqlite, kv, calls, env, close } = createFixture({
      GOOGLE_DRIVE_CLIENT_SECRET: 'super-secret-value-never-expose',
      CLOUDFLARE_API_TOKEN: 'cf-secret-token-never-expose',
    });

    let uploadedPayload = null;
    env.GOOGLE_DRIVE_CLIENT = makeDriveClientMock(calls, async (payload) => {
      uploadedPayload = payload;
      return {
        targetEmail: TARGET_EMAIL,
        accountEmail: TARGET_EMAIL,
        folderId: 'folder-ok',
        folderName: payload.folderName,
        folderUrl: 'https://drive.google.com/drive/folders/folder-ok',
        files: payload.files.map((f, idx) => ({
          id: `ok-${idx + 1}`,
          name: f.name,
          size: f.bytes.byteLength,
          md5: `md5-${idx + 1}`,
          sha256: `sha-${idx + 1}`,
          webViewLink: `https://drive.google.com/file/d/ok-${idx + 1}/view`,
        })),
      };
    });

    // Add a user view to verify views are dropped too
    sqlite.exec('CREATE VIEW v_analistas_activos AS SELECT id, nombre FROM usuarios WHERE activo = 1;');

    try {
      const superToken = await loginAs(env, SUPERADMIN_CLAVE);

      const statusRes = await worker.fetch(
        makeRequest('/api/system/teardown/status', { token: superToken }),
        env
      );
      const statusText = await statusRes.text();
      assert.equal(statusRes.status, 200);
      assert.equal(statusText.includes('super-secret-value-never-expose'), false);
      assert.equal(statusText.includes('cf-secret-token-never-expose'), false);

      const statusJson = JSON.parse(statusText);
      assert.equal(statusJson.ok, true);
      assert.equal(statusJson.ready, true);
      assert.equal(statusJson.targetEmail, TARGET_EMAIL);
      assert.equal(statusJson.confirmationPhrase, CONFIRM_PHRASE);
      assert.equal(statusJson.checks.drive.ok, true);
      assert.equal(statusJson.checks.cloudflare.ok, true);
      assert.equal(statusJson.checks.snapshot.ok, true);
      assert.equal(statusJson.checks.snapshot.fileCount, 42);
      assert.equal(statusJson.checks.database.ok, true);
      assert.equal(statusJson.checks.database.kvBound, true);
      assert.deepEqual(statusJson.missingSecrets, []);
      assert.ok(statusJson.inventory.tableCount > 0);
      assert.equal(statusJson.inventory.kvKeyCount, 2);

      const execRes = await worker.fetch(
        makeRequest('/api/system/backup-and-destroy', {
          method: 'POST',
          token: superToken,
          body: { confirmText: CONFIRM_PHRASE, clave: SUPERADMIN_CLAVE },
        }),
        env
      );
      const execJson = await execRes.json();

      assert.equal(execRes.status, 200);
      assert.equal(execJson.ok, true);
      assert.deepEqual(calls, ['cf_preflight', 'drive_upload_verify', 'cf_delete_worker']);

      assert.ok(uploadedPayload);
      assert.match(uploadedPayload.folderName, /^registro-noc-backup-\d{8}-\d{6}$/);
      const uploadedNames = uploadedPayload.files.map((f) => f.name).sort();
      assert.deepEqual(uploadedNames, [
        'backup-manifest.json',
        'database-backup.json',
        'database-backup.sql',
        'sistema-completo.zip',
      ]);

      const manifestFile = uploadedPayload.files.find((f) => f.name === 'backup-manifest.json');
      const manifest = JSON.parse(new TextDecoder().decode(manifestFile.bytes));
      assert.equal(manifest.version, 1);
      assert.equal(manifest.targetDriveEmail, TARGET_EMAIL);
      assert.equal(manifest.workerName, 'registro-noc');
      assert.equal(manifest.files.length, 3);
      assert.deepEqual(
        manifest.files.map((f) => f.name).sort(),
        ['database-backup.json', 'database-backup.sql', 'sistema-completo.zip']
      );

      assert.equal(execJson.backup.targetEmail, TARGET_EMAIL);
      assert.equal(execJson.backup.folderUrl, 'https://drive.google.com/drive/folders/folder-ok');
      assert.equal(execJson.teardown.kvDeletedKeys, 2);
      assert.ok(execJson.teardown.d1DroppedTables > 0);
      assert.equal(execJson.teardown.workerDeleted, true);
      assert.equal(execJson.teardown.workerName, 'registro-noc');

      assert.equal(kv.store.size, 0);
      assert.deepEqual(await listUserTables(db), []);
      assert.deepEqual(await listUserViews(db), []);
    } finally {
      close();
    }
  });
});
