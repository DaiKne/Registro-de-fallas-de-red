import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createD1Mock } from './helpers/d1Mock.js';
import { handleApiRequest } from '../worker/router.js';
import { base64UrlEncode } from '../worker/webPush.js';
import { upsertPushSubscription } from '../worker/pushRepository.js';

const INGEST_TOKEN = 'test-smartolt-ingest-secret';

function makeRequest(
  urlPath,
  { method = 'GET', body, token = null, headers: extraHeaders = {} } = {}
) {
  const headers = new Headers({
    Accept: 'application/json',
    ...extraHeaders,
  });
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const init = { method, headers };
  if (body !== undefined) {
    if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  return new Request(`https://registro-noc.workers.dev${urlPath}`, init);
}

function makeFakeSubscription(endpoint = 'https://push.example/sub/smartolt-router') {
  const p256dh = new Uint8Array(65);
  p256dh[0] = 0x04;
  p256dh[1] = 0x42;
  const auth = new Uint8Array(16).fill(0x24);
  return {
    endpoint,
    keys: {
      p256dh: base64UrlEncode(p256dh),
      auth: base64UrlEncode(auth),
    },
  };
}

function makeFullSnapshot({ oltStatusCode = 'online', oltStatusLabel = 'Online' } = {}) {
  return {
    collectedAt: '2026-12-13T15:00:00.000Z',
    olts: [
      {
        id: 202,
        key: 'olt:202',
        name: 'OLT-HUAWEI-CARUPANO(Wavered)',
        statusCode: oltStatusCode,
        statusLabel: oltStatusLabel,
      },
      {
        id: 207,
        key: 'olt:207',
        name: 'OLT-HUAWEI-MARIÑO-BLUESKY(Wave)',
        statusCode: 'online',
        statusLabel: 'Online',
      },
    ],
    hubs: [
      {
        key: 'hub-carupano',
        displayName: 'HUB-CARUPANO',
        statusCode: 'online',
        statusLabel: 'Online',
      },
    ],
    sectoriales: [
      {
        key: 'nodo-casa-alta',
        displayName: 'NODO-CASA-ALTA',
        statusCode: 'online',
        statusLabel: 'Online',
      },
    ],
    sections: {
      partialLos: [
        {
          key: '202:0/1:1',
          name: 'Zona Centro (0/1/1)',
          statusCode: 'active',
          statusLabel: 'Partial LOS',
        },
      ],
      fullLos: [],
      powerFail: [],
      offline: [],
      signalVariations: [
        {
          key: 'sig-1',
          name: 'Sector Norte',
          statusCode: 'active',
          statusLabel: 'Degradación',
        },
      ],
      vipAffected: [],
    },
  };
}

describe('SmartOLT router integration (/api/smartolt/*)', () => {
  it('GET /api/smartolt/status returns empty stale state before any ingest', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: false });
    const env = { DB: db, CORS_ALLOWED_ORIGINS: '*' };

    try {
      const res = await handleApiRequest(makeRequest('/api/smartolt/status'), env);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.ok, true);
      assert.equal(body.hasData, false);
      assert.equal(body.stale, true);
      assert.equal(body.data, null);
    } finally {
      close();
    }
  });

  it('POST /api/smartolt/ingest returns 503 when SMARTOLT_INGEST_TOKEN is unset and 401 without valid Bearer', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: false });

    try {
      const unconfiguredRes = await handleApiRequest(
        makeRequest('/api/smartolt/ingest', {
          method: 'POST',
          token: INGEST_TOKEN,
          body: { agentHealth: { status: 'ok' }, snapshot: makeFullSnapshot() },
        }),
        { DB: db, CORS_ALLOWED_ORIGINS: '*' }
      );
      assert.equal(unconfiguredRes.status, 503);
      assert.equal((await unconfiguredRes.json()).code, 'SMARTOLT_NOT_CONFIGURED');

      const missingAuthRes = await handleApiRequest(
        makeRequest('/api/smartolt/ingest', {
          method: 'POST',
          body: { agentHealth: { status: 'ok' }, snapshot: makeFullSnapshot() },
        }),
        { DB: db, CORS_ALLOWED_ORIGINS: '*', SMARTOLT_INGEST_TOKEN: INGEST_TOKEN }
      );
      assert.equal(missingAuthRes.status, 401);
      assert.equal((await missingAuthRes.json()).code, 'UNAUTHORIZED');

      const wrongAuthRes = await handleApiRequest(
        makeRequest('/api/smartolt/ingest', {
          method: 'POST',
          token: 'wrong-token',
          body: { agentHealth: { status: 'ok' }, snapshot: makeFullSnapshot() },
        }),
        { DB: db, CORS_ALLOWED_ORIGINS: '*', SMARTOLT_INGEST_TOKEN: INGEST_TOKEN }
      );
      assert.equal(wrongAuthRes.status, 401);
      assert.equal((await wrongAuthRes.json()).code, 'UNAUTHORIZED');
    } finally {
      close();
    }
  });

  it('POST /api/smartolt/ingest rejects payloads larger than 131_072 bytes with 413 PAYLOAD_TOO_LARGE', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: false });
    const env = {
      DB: db,
      CORS_ALLOWED_ORIGINS: '*',
      SMARTOLT_INGEST_TOKEN: INGEST_TOKEN,
    };

    try {
      // Fast-fail via Content-Length header
      const headerTooLargeRes = await handleApiRequest(
        makeRequest('/api/smartolt/ingest', {
          method: 'POST',
          token: INGEST_TOKEN,
          headers: { 'Content-Length': String(131_073) },
          body: { agentHealth: { status: 'ok' }, snapshot: {} },
        }),
        env
      );
      assert.equal(headerTooLargeRes.status, 413);
      assert.equal((await headerTooLargeRes.json()).code, 'PAYLOAD_TOO_LARGE');

      // Actual UTF-8 body exceeding 131_072 bytes without Content-Length header
      const oversizedText = 'é'.repeat(70_000); // 140_000 UTF-8 bytes
      const bodyTooLargeRes = await handleApiRequest(
        makeRequest('/api/smartolt/ingest', {
          method: 'POST',
          token: INGEST_TOKEN,
          body: JSON.stringify({
            agentHealth: { status: 'ok' },
            snapshot: { note: oversizedText },
          }),
        }),
        env
      );
      assert.equal(bodyTooLargeRes.status, 413);
      assert.equal((await bodyTooLargeRes.json()).code, 'PAYLOAD_TOO_LARGE');
    } finally {
      close();
    }
  });

  it('POST /api/smartolt/ingest rejects raw HTML payloads with 400', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: false });
    const env = {
      DB: db,
      CORS_ALLOWED_ORIGINS: '*',
      SMARTOLT_INGEST_TOKEN: INGEST_TOKEN,
    };

    try {
      const res = await handleApiRequest(
        makeRequest('/api/smartolt/ingest', {
          method: 'POST',
          token: INGEST_TOKEN,
          body: {
            agentHealth: { status: 'ok' },
            snapshot: { html: '<script>x</script>' },
          },
        }),
        env
      );
      assert.equal(res.status, 400);
      assert.equal((await res.json()).code, 'INVALID_SMARTOLT_PAYLOAD');
    } finally {
      close();
    }
  });

  it('POST /api/smartolt/ingest seeds push silently, triggers push on OLT offline, and updates GET /api/smartolt/status', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: false });
    const sentMessages = [];
    const env = {
      DB: db,
      CORS_ALLOWED_ORIGINS: '*',
      SMARTOLT_INGEST_TOKEN: INGEST_TOKEN,
      SMARTOLT_STALE_AFTER_SECONDS: '180',
      PUSH_SENDER: async (sub, payload) => {
        sentMessages.push({ endpoint: sub.endpoint, payload });
        return { ok: true, status: 201, expired: false };
      },
    };

    try {
      await upsertPushSubscription(db, makeFakeSubscription(), 'NOC-Test/1.0');

      const waited1 = [];
      const ctx1 = { waitUntil: (p) => waited1.push(p) };
      const firstIngestRes = await handleApiRequest(
        makeRequest('/api/smartolt/ingest', {
          method: 'POST',
          token: INGEST_TOKEN,
          body: {
            agentHealth: { status: 'ok', lastSuccessAt: '2026-12-13T15:00:00.000Z' },
            snapshot: makeFullSnapshot({ oltStatusCode: 'online', oltStatusLabel: 'Online' }),
          },
        }),
        env,
        ctx1
      );
      await Promise.all(waited1);

      assert.equal(firstIngestRes.status, 200);
      const firstBody = await firstIngestRes.json();
      assert.equal(firstBody.ok, true);
      assert.equal(firstBody.agentStatus, 'ok');
      assert.equal(typeof firstBody.receivedAt, 'string');
      assert.equal(sentMessages.length, 0);

      const waited2 = [];
      const ctx2 = { waitUntil: (p) => waited2.push(p) };
      const secondSnapshot = makeFullSnapshot({ oltStatusCode: 'offline', oltStatusLabel: 'Offline' });
      const secondIngestRes = await handleApiRequest(
        makeRequest('/api/smartolt/ingest', {
          method: 'POST',
          token: INGEST_TOKEN,
          body: {
            agentHealth: { status: 'ok', lastSuccessAt: '2026-12-13T15:01:00.000Z' },
            snapshot: secondSnapshot,
          },
        }),
        env,
        ctx2
      );
      await Promise.all(waited2);

      assert.equal(secondIngestRes.status, 200);
      assert.equal(sentMessages.length, 1);
      assert.match(sentMessages[0].payload.title, /OLT-HUAWEI-CARUPANO/);
      assert.match(sentMessages[0].payload.body, /Online\s*→\s*Offline/);
      assert.equal(sentMessages[0].payload.url, '/#open=smartolt');
      assert.equal(sentMessages[0].payload.data.type, 'smartolt');

      const statusRes = await handleApiRequest(makeRequest('/api/smartolt/status'), env);
      assert.equal(statusRes.status, 200);
      const statusBody = await statusRes.json();
      assert.equal(statusBody.ok, true);
      assert.equal(statusBody.hasData, true);
      assert.equal(statusBody.stale, false);
      assert.equal(statusBody.agentHealth.status, 'ok');
      assert.equal(statusBody.data.olts.length, 2);
      assert.equal(statusBody.data.olts[0].statusCode, 'offline');
      assert.equal(statusBody.data.hubs.length, 1);
      assert.equal(statusBody.data.sectoriales.length, 1);
      assert.equal(statusBody.data.sections.partialLos.length, 1);
      assert.equal(statusBody.data.sections.signalVariations.length, 1);
    } finally {
      close();
    }
  });
});
