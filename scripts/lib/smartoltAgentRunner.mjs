import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Computes the next polling delay in [baseMs, baseMs + jitterMaxMs].
 */
export function computeNextDelayMs(baseMs = 60_000, jitterMaxMs = 15_000, randomFn = Math.random) {
  const safeBase = Math.max(0, Number(baseMs) || 0);
  const safeJitter = Math.max(0, Number(jitterMaxMs) || 0);
  const ratio = Math.max(0, Math.min(0.999999999, Number(randomFn()) || 0));
  return safeBase + Math.floor(ratio * safeJitter);
}

/**
 * Parses KEY=VALUE env file text, ignoring comments and blank lines and stripping matching quotes.
 */
export function parseEnvFileContent(content) {
  const result = {};
  const lines = String(content ?? '').split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;

    let key = trimmed.slice(0, eqIdx).trim();
    if (key.startsWith('export ')) {
      key = key.slice(7).trim();
    }
    if (!key) continue;

    let value = trimmed.slice(eqIdx + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }

    result[key] = value;
  }

  return result;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

async function writeExclusiveLock(lockPath) {
  await fs.mkdir(path.dirname(lockPath), { recursive: true });
  const handle = await fs.open(lockPath, 'wx');
  try {
    await handle.writeFile(`${process.pid}\n`, 'utf8');
  } finally {
    await handle.close();
  }
}

/**
 * Acquires a single-instance PID lock file and returns an async release() cleanup function.
 */
export async function acquireLockFile(lockPath) {
  try {
    await writeExclusiveLock(lockPath);
  } catch (err) {
    if (err?.code !== 'EEXIST') throw err;

    let raw = '';
    try {
      raw = await fs.readFile(lockPath, 'utf8');
    } catch (readErr) {
      if (readErr?.code !== 'ENOENT') throw readErr;
    }

    const existingPid = Number.parseInt(String(raw).trim(), 10);
    if (isPidAlive(existingPid) && existingPid !== process.pid) {
      const runningErr = new Error(`SmartOLT agent already running (PID ${existingPid})`);
      runningErr.code = 'AGENT_ALREADY_RUNNING';
      throw runningErr;
    }

    try {
      await fs.unlink(lockPath);
    } catch (unlinkErr) {
      if (unlinkErr?.code !== 'ENOENT') throw unlinkErr;
    }

    try {
      await writeExclusiveLock(lockPath);
    } catch (retryErr) {
      if (retryErr?.code === 'EEXIST') {
        const runningErr = new Error('SmartOLT agent already running');
        runningErr.code = 'AGENT_ALREADY_RUNNING';
        throw runningErr;
      }
      throw retryErr;
    }
  }

  let released = false;
  return async function release() {
    if (released) return;
    released = true;
    try {
      await fs.unlink(lockPath);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
  };
}

function buildCircuitOpenHealth(circuit) {
  return {
    status: 'circuit_open',
    reason: circuit?.reason ?? null,
    cooldownUntil: circuit?.cooldownUntil
      ? new Date(circuit.cooldownUntil).toISOString()
      : null,
  };
}

async function postIngest({ ingestUrl, ingestToken, fetchImpl, requestTimeoutMs, payload }) {
  const signal =
    requestTimeoutMs > 0 && typeof AbortSignal?.timeout === 'function'
      ? AbortSignal.timeout(requestTimeoutMs)
      : undefined;

  const res = await fetchImpl(ingestUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${ingestToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    ...(signal ? { signal } : {}),
  });

  if (!res.ok) {
    throw new Error(`Error al enviar datos al ingest SmartOLT (HTTP ${res.status})`);
  }

  return res;
}

async function trySendHealthReport({
  ingestUrl,
  ingestToken,
  fetchImpl,
  requestTimeoutMs,
  agentHealth,
}) {
  try {
    await postIngest({
      ingestUrl,
      ingestToken,
      fetchImpl,
      requestTimeoutMs,
      payload: { agentHealth },
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Runs one SmartOLT collection and ingest cycle, respecting anti-IPS circuit breaker deduplication.
 */
export async function runSmartOltAgentCycle({
  client,
  ingestUrl,
  ingestToken,
  fetchImpl = globalThis.fetch,
  nowImpl = () => Date.now(),
  requestTimeoutMs = 15_000,
  lastReportedCircuitAt = null,
}) {
  const circuit = client.getCircuitState();
  if (circuit?.open === true) {
    const cooldownUntil = circuit.cooldownUntil
      ? new Date(circuit.cooldownUntil).toISOString()
      : null;

    if (lastReportedCircuitAt === circuit.openedAt) {
      return {
        ok: false,
        status: 'circuit_open',
        cooldownUntil,
        sentIngest: false,
        reportedCircuitAt: lastReportedCircuitAt,
      };
    }

    const sentIngest = await trySendHealthReport({
      ingestUrl,
      ingestToken,
      fetchImpl,
      requestTimeoutMs,
      agentHealth: buildCircuitOpenHealth(circuit),
    });

    return {
      ok: false,
      status: 'circuit_open',
      reason: circuit.reason ?? null,
      cooldownUntil,
      sentIngest,
      reportedCircuitAt: sentIngest ? circuit.openedAt : lastReportedCircuitAt,
    };
  }

  let snapshot;
  try {
    snapshot = await client.collectSnapshot();
  } catch (err) {
    const afterCircuit = client.getCircuitState();
    if (afterCircuit?.open) {
      const shouldSend = lastReportedCircuitAt !== afterCircuit.openedAt;
      const sentIngest = shouldSend
        ? await trySendHealthReport({
            ingestUrl,
            ingestToken,
            fetchImpl,
            requestTimeoutMs,
            agentHealth: buildCircuitOpenHealth(afterCircuit),
          })
        : false;

      return {
        ok: false,
        status: 'circuit_open',
        reason: afterCircuit.reason ?? null,
        cooldownUntil: afterCircuit.cooldownUntil
          ? new Date(afterCircuit.cooldownUntil).toISOString()
          : null,
        sentIngest,
        reportedCircuitAt: sentIngest ? afterCircuit.openedAt : lastReportedCircuitAt,
        error: err?.message || 'Circuit breaker opened',
        ...(err?.networkCode ? { networkCode: err.networkCode } : {}),
      };
    }

    const reason = err?.code || 'AGENT_ERROR';
    await trySendHealthReport({
      ingestUrl,
      ingestToken,
      fetchImpl,
      requestTimeoutMs,
      agentHealth: {
        status: 'error',
        reason,
        cooldownUntil: null,
      },
    });

    return {
      ok: false,
      status: 'error',
      reason,
      error: err?.message || 'Agent error',
      ...(err?.networkCode ? { networkCode: err.networkCode } : {}),
    };
  }

  await postIngest({
    ingestUrl,
    ingestToken,
    fetchImpl,
    requestTimeoutMs,
    payload: {
      agentHealth: { status: 'ok', reason: null, cooldownUntil: null },
      snapshot,
    },
  });

  return {
    ok: true,
    status: 'ok',
    sentIngest: true,
    reportedCircuitAt: null,
    collectedAt: snapshot?.collectedAt ?? new Date(nowImpl()).toISOString(),
  };
}
