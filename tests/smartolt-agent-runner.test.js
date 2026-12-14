import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  SmartOltAgentError,
  createSmartOltAgentClient,
} from '../scripts/lib/smartoltAgentClient.mjs';
import {
  acquireLockFile,
  computeNextDelayMs,
  parseEnvFileContent,
  runSmartOltAgentCycle,
} from '../scripts/lib/smartoltAgentRunner.mjs';

const INGEST_URL = 'https://noc-worker.example.workers.dev/api/smartolt/ingest';
const INGEST_TOKEN = 'synthetic-ingest-token-for-unit-tests';

function makeOkResponse(body = { ok: true }) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

async function createTempDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'smartolt-agent-runner-test-'));
}

async function spawnSleeperProcess() {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
    stdio: 'ignore',
  });
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  return child;
}

describe('computeNextDelayMs', () => {
  it('always returns a delay within [baseMs, baseMs + jitterMaxMs]', () => {
    assert.equal(computeNextDelayMs(60_000, 15_000, () => 0), 60_000);
    assert.equal(computeNextDelayMs(60_000, 15_000, () => 0.5), 67_500);

    const upper = computeNextDelayMs(60_000, 15_000, () => 0.999999999);
    assert.ok(upper >= 60_000 && upper <= 75_000);

    const clampedHigh = computeNextDelayMs(60_000, 15_000, () => 1.5);
    assert.ok(clampedHigh >= 60_000 && clampedHigh <= 75_000);

    const clampedLow = computeNextDelayMs(60_000, 15_000, () => -0.5);
    assert.equal(clampedLow, 60_000);

    const clampedNan = computeNextDelayMs(60_000, 15_000, () => Number.NaN);
    assert.equal(clampedNan, 60_000);
  });
});

describe('parseEnvFileContent', () => {
  it('parses KEY=VALUE lines, ignores comments/blank lines, and strips matching quotes', () => {
    const raw = [
      '# SmartOLT local agent env',
      '',
      '   # indented comment',
      'SMARTOLT_BASE_URL=https://fibextelecom.smartolt.com',
      'SMARTOLT_USER="noc_operator"',
      "SMARTOLT_PASSWORD='p@ss=word#1'",
      'SMARTOLT_INGEST_TOKEN=tok_abc==',
      'MISMATCHED="value\'',
      'INVALID_LINE_WITHOUT_EQUALS',
      '',
    ].join('\n');

    const parsed = parseEnvFileContent(raw);
    assert.deepEqual(parsed, {
      SMARTOLT_BASE_URL: 'https://fibextelecom.smartolt.com',
      SMARTOLT_USER: 'noc_operator',
      SMARTOLT_PASSWORD: 'p@ss=word#1',
      SMARTOLT_INGEST_TOKEN: 'tok_abc==',
      MISMATCHED: '"value\'',
    });
  });
});

describe('acquireLockFile', () => {
  it('writes PID, prevents second active instance, cleans stale/dead locks, and releases cleanly', async () => {
    const dir = await createTempDir();
    const lockPath = path.join(dir, 'agent.lock');

    try {
      const release = await acquireLockFile(lockPath);
      const writtenPid = await fs.readFile(lockPath, 'utf8');
      assert.equal(Number.parseInt(writtenPid.trim(), 10), process.pid);

      await release();
      await release();
      await assert.rejects(() => fs.stat(lockPath), { code: 'ENOENT' });

      // Stale / invalid PID is cleaned up and replaced
      await fs.writeFile(lockPath, 'not-a-pid', 'utf8');
      const releaseInvalid = await acquireLockFile(lockPath);
      const afterInvalid = await fs.readFile(lockPath, 'utf8');
      assert.equal(Number.parseInt(afterInvalid.trim(), 10), process.pid);
      await releaseInvalid();

      // Dead numeric PID (ESRCH) is cleaned up and replaced
      await fs.writeFile(lockPath, '999999', 'utf8');
      const releaseStale = await acquireLockFile(lockPath);
      const afterStale = await fs.readFile(lockPath, 'utf8');
      assert.equal(Number.parseInt(afterStale.trim(), 10), process.pid);
      await releaseStale();

      // Active external process PID causes AGENT_ALREADY_RUNNING
      const child = await spawnSleeperProcess();
      try {
        await fs.writeFile(lockPath, `${child.pid}\n`, 'utf8');
        await assert.rejects(
          () => acquireLockFile(lockPath),
          (err) => err?.code === 'AGENT_ALREADY_RUNNING'
        );
      } finally {
        child.kill();
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('runSmartOltAgentCycle', () => {
  it('posts snapshot with Bearer token and agentHealth.status=ok on success', async () => {
    const snapshot = {
      collectedAt: '2026-12-13T15:00:00.000Z',
      olts: [],
      hubs: [],
      sectoriales: [],
      onuStats: { online: 100 },
    };
    const calls = [];
    const client = {
      getCircuitState: () => ({ open: false, reason: null, openedAt: null, cooldownUntil: null }),
      collectSnapshot: async () => snapshot,
    };
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return makeOkResponse({ ok: true });
    };

    const result = await runSmartOltAgentCycle({
      client,
      ingestUrl: INGEST_URL,
      ingestToken: INGEST_TOKEN,
      fetchImpl,
      requestTimeoutMs: 5000,
    });

    assert.deepEqual(result, {
      ok: true,
      status: 'ok',
      sentIngest: true,
      reportedCircuitAt: null,
      collectedAt: snapshot.collectedAt,
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, INGEST_URL);
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.headers.Authorization, `Bearer ${INGEST_TOKEN}`);
    assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
    assert.ok(calls[0].init.signal instanceof AbortSignal);

    const payload = JSON.parse(calls[0].init.body);
    assert.deepEqual(payload, {
      agentHealth: { status: 'ok', reason: null, cooldownUntil: null },
      snapshot,
    });
  });

  it('throws descriptive error without leaking ingestToken when ingest returns non-ok', async () => {
    const client = {
      getCircuitState: () => ({ open: false, reason: null, openedAt: null, cooldownUntil: null }),
      collectSnapshot: async () => ({ collectedAt: '2026-12-13T15:00:00.000Z' }),
    };
    const fetchImpl = async () => new Response('Unauthorized', { status: 401 });

    await assert.rejects(
      () =>
        runSmartOltAgentCycle({
          client,
          ingestUrl: INGEST_URL,
          ingestToken: INGEST_TOKEN,
          fetchImpl,
        }),
      (err) => {
        assert.ok(err.message.includes('401'));
        assert.ok(!err.message.includes(INGEST_TOKEN));
        return true;
      }
    );
  });

  it('skips collectSnapshot when circuit is already open and reports circuit_open only once per openedAt', async () => {
    const openedAt = 1_700_000_000_000;
    const cooldownUntil = openedAt + 1_800_000;
    let collectCalls = 0;
    const ingestCalls = [];

    const client = {
      getCircuitState: () => ({
        open: true,
        reason: 'HTTP_404_IPS_GUARD',
        openedAt,
        cooldownUntil,
      }),
      collectSnapshot: async () => {
        collectCalls += 1;
        throw new Error('Should not be called');
      },
    };
    const fetchImpl = async (url, init) => {
      ingestCalls.push({ url, init });
      return makeOkResponse({ ok: true });
    };

    const first = await runSmartOltAgentCycle({
      client,
      ingestUrl: INGEST_URL,
      ingestToken: INGEST_TOKEN,
      fetchImpl,
      lastReportedCircuitAt: null,
    });

    assert.equal(collectCalls, 0);
    assert.equal(ingestCalls.length, 1);
    assert.equal(ingestCalls[0].init.headers.Authorization, `Bearer ${INGEST_TOKEN}`);
    assert.deepEqual(JSON.parse(ingestCalls[0].init.body), {
      agentHealth: {
        status: 'circuit_open',
        reason: 'HTTP_404_IPS_GUARD',
        cooldownUntil: new Date(cooldownUntil).toISOString(),
      },
    });
    assert.equal(first.ok, false);
    assert.equal(first.status, 'circuit_open');
    assert.equal(first.sentIngest, true);
    assert.equal(first.reportedCircuitAt, openedAt);

    // Second cycle with same openedAt skips both collectSnapshot and ingest
    const second = await runSmartOltAgentCycle({
      client,
      ingestUrl: INGEST_URL,
      ingestToken: INGEST_TOKEN,
      fetchImpl,
      lastReportedCircuitAt: first.reportedCircuitAt,
    });

    assert.equal(collectCalls, 0);
    assert.equal(ingestCalls.length, 1);
    assert.deepEqual(second, {
      ok: false,
      status: 'circuit_open',
      cooldownUntil: new Date(cooldownUntil).toISOString(),
      sentIngest: false,
      reportedCircuitAt: openedAt,
    });
  });

  it('reports newly opened circuit on 404/login failure once and skips subsequent cycles', async () => {
    let nowMs = 1_700_000_100_000;
    const smartOltRequests = [];
    const ingestRequests = [];

    const client = createSmartOltAgentClient({
      baseUrl: 'https://fibextelecom.smartolt.com',
      identity: 'test-operator',
      password: 'test-password',
      minDelayMs: 0,
      nowImpl: () => nowMs,
      fetchImpl: async (url) => {
        smartOltRequests.push(url);
        return new Response('Not Found', { status: 404 });
      },
    });

    const ingestFetch = async (url, init) => {
      ingestRequests.push({ url, body: JSON.parse(init.body) });
      return makeOkResponse({ ok: true });
    };

    const first = await runSmartOltAgentCycle({
      client,
      ingestUrl: INGEST_URL,
      ingestToken: INGEST_TOKEN,
      fetchImpl: ingestFetch,
      lastReportedCircuitAt: null,
    });

    assert.equal(smartOltRequests.length, 1);
    assert.equal(first.ok, false);
    assert.equal(first.status, 'circuit_open');
    assert.equal(first.reason, 'HTTP_404_IPS_GUARD');
    assert.equal(first.sentIngest, true);
    assert.equal(first.reportedCircuitAt, nowMs);
    assert.equal(ingestRequests.length, 1);
    assert.equal(ingestRequests[0].body.agentHealth.status, 'circuit_open');
    assert.equal(ingestRequests[0].body.agentHealth.reason, 'HTTP_404_IPS_GUARD');

    // Subsequent cycle while circuit remains open must not call SmartOLT or ingest again
    nowMs += 60_000;
    const second = await runSmartOltAgentCycle({
      client,
      ingestUrl: INGEST_URL,
      ingestToken: INGEST_TOKEN,
      fetchImpl: ingestFetch,
      lastReportedCircuitAt: first.reportedCircuitAt,
    });

    assert.equal(smartOltRequests.length, 1);
    assert.equal(ingestRequests.length, 1);
    assert.equal(second.ok, false);
    assert.equal(second.status, 'circuit_open');
    assert.equal(second.sentIngest, false);
    assert.equal(second.reportedCircuitAt, first.reportedCircuitAt);
  });

  it('swallows ingest failure when reporting newly opened circuit and reports transient errors best-effort', async () => {
    const openedAt = 1_700_000_200_000;
    let isOpen = false;
    const circuitClient = {
      getCircuitState: () =>
        isOpen
          ? {
              open: true,
              reason: 'LOGIN_FAILED',
              openedAt,
              cooldownUntil: openedAt + 900_000,
            }
          : { open: false, reason: null, openedAt: null, cooldownUntil: null },
      collectSnapshot: async () => {
        isOpen = true;
        throw new SmartOltAgentError('Login failed', 'SMARTOLT_LOGIN_FAILED');
      },
    };

    const circuitRes = await runSmartOltAgentCycle({
      client: circuitClient,
      ingestUrl: INGEST_URL,
      ingestToken: INGEST_TOKEN,
      fetchImpl: async () => {
        throw new Error('Ingest unreachable');
      },
    });

    assert.equal(circuitRes.ok, false);
    assert.equal(circuitRes.status, 'circuit_open');
    assert.equal(circuitRes.reason, 'LOGIN_FAILED');
    assert.equal(circuitRes.sentIngest, false);
    assert.equal(circuitRes.reportedCircuitAt, null);
    assert.equal(circuitRes.cooldownUntil, new Date(openedAt + 900_000).toISOString());
    assert.equal(circuitRes.error, 'Login failed');

    // Once internet/ingest recovers, next cycle reports circuit_open once and deduplicates thereafter
    const recoveredIngestCalls = [];
    const recoveredFetch = async (_url, init) => {
      recoveredIngestCalls.push(JSON.parse(init.body));
      return makeOkResponse({ ok: true });
    };

    const reportedRes = await runSmartOltAgentCycle({
      client: circuitClient,
      ingestUrl: INGEST_URL,
      ingestToken: INGEST_TOKEN,
      fetchImpl: recoveredFetch,
      lastReportedCircuitAt: circuitRes.reportedCircuitAt,
    });
    assert.equal(reportedRes.ok, false);
    assert.equal(reportedRes.status, 'circuit_open');
    assert.equal(reportedRes.sentIngest, true);
    assert.equal(reportedRes.reportedCircuitAt, openedAt);
    assert.equal(recoveredIngestCalls.length, 1);
    assert.equal(recoveredIngestCalls[0].agentHealth.status, 'circuit_open');

    const dedupedRes = await runSmartOltAgentCycle({
      client: circuitClient,
      ingestUrl: INGEST_URL,
      ingestToken: INGEST_TOKEN,
      fetchImpl: recoveredFetch,
      lastReportedCircuitAt: reportedRes.reportedCircuitAt,
    });
    assert.equal(dedupedRes.ok, false);
    assert.equal(dedupedRes.status, 'circuit_open');
    assert.equal(dedupedRes.sentIngest, false);
    assert.equal(dedupedRes.reportedCircuitAt, openedAt);
    assert.equal(recoveredIngestCalls.length, 1);

    const ingestPayloads = [];
    const transientClient = {
      getCircuitState: () => ({ open: false, reason: null, openedAt: null, cooldownUntil: null }),
      collectSnapshot: async () => {
        throw new SmartOltAgentError('JSON invalido', 'SMARTOLT_INVALID_RESPONSE');
      },
    };

    const transientRes = await runSmartOltAgentCycle({
      client: transientClient,
      ingestUrl: INGEST_URL,
      ingestToken: INGEST_TOKEN,
      fetchImpl: async (_url, init) => {
        ingestPayloads.push(JSON.parse(init.body));
        return makeOkResponse({ ok: true });
      },
    });

    assert.equal(transientRes.ok, false);
    assert.equal(transientRes.status, 'error');
    assert.equal(transientRes.reason, 'SMARTOLT_INVALID_RESPONSE');
    assert.equal(transientRes.error, 'JSON invalido');
    assert.deepEqual(ingestPayloads, [
      {
        agentHealth: {
          status: 'error',
          reason: 'SMARTOLT_INVALID_RESPONSE',
          cooldownUntil: null,
        },
      },
    ]);
  });

  it('reports SMARTOLT_LOCAL_OFFLINE with networkCode and keeps circuit closed', async () => {
    const client = createSmartOltAgentClient({
      baseUrl: 'https://fibextelecom.smartolt.com',
      identity: 'test-operator',
      password: 'test-password',
      minDelayMs: 0,
      fetchImpl: async () => {
        const err = new TypeError('fetch failed');
        err.cause = Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
        throw err;
      },
    });

    const result = await runSmartOltAgentCycle({
      client,
      ingestUrl: INGEST_URL,
      ingestToken: INGEST_TOKEN,
      fetchImpl: async () => {
        throw new Error('Ingest also offline');
      },
    });

    assert.equal(client.getCircuitState().open, false);
    assert.equal(result.ok, false);
    assert.equal(result.status, 'error');
    assert.equal(result.reason, 'SMARTOLT_LOCAL_OFFLINE');
    assert.equal(result.networkCode, 'ENOTFOUND');
  });
});

describe('smartolt-agent CLI startup validation', () => {
  it('fails fast with structured JSON log when required config is missing without leaking secrets', async () => {
    const dir = await createTempDir();
    const envFile = path.join(dir, 'agent.env');
    const secretPass = 'synthetic-secret-pass-999';

    try {
      await fs.writeFile(
        envFile,
        [
          'SMARTOLT_BASE_URL=https://fibextelecom.smartolt.com',
          'SMARTOLT_USER=synthetic-user',
          `SMARTOLT_PASSWORD=${secretPass}`,
          `SMARTOLT_INGEST_URL=${INGEST_URL}`,
          // Intentionally omit SMARTOLT_INGEST_TOKEN
        ].join('\n'),
        'utf8'
      );

      const child = spawn(process.execPath, ['scripts/smartolt-agent.mjs', '--once'], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          SMARTOLT_ENV_FILE: envFile,
          SMARTOLT_INGEST_TOKEN: '',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString();
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
      });

      const code = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', resolve);
      });

      assert.equal(code, 1);
      assert.equal(stdout.trim(), '');
      assert.ok(!stderr.includes(secretPass));
      const logLine = JSON.parse(stderr.trim().split(/\r?\n/)[0]);
      assert.equal(logLine.level, 'error');
      assert.equal(logLine.scope, 'smartolt-agent');
      assert.equal(logLine.action, 'startup');
      assert.equal(logLine.status, 'config_error');
      assert.ok(logLine.error.includes('SMARTOLT_INGEST_TOKEN'));
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
