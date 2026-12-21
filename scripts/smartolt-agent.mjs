import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSmartOltAgentClient } from './lib/smartoltAgentClient.mjs';
import {
  acquireLockFile,
  computeNextDelayMs,
  parseEnvFileContent,
  runSmartOltAgentCycle,
} from './lib/smartoltAgentRunner.mjs';

const DEFAULT_BASE_URL = 'https://fibextelecom.smartolt.com';
const DEFAULT_ENV_FILENAME = '.env.smartolt-agent';
const DEFAULT_LOG_FILENAME = 'smartolt-agent.log';
const MAX_LOG_BYTES = 512 * 1024;
const LOCK_FILENAME = 'registro-noc-smartolt-agent.lock';
const BASE_INTERVAL_MS = 60_000;
const JITTER_MAX_MS = 15_000;
const RESUME_DETECT_DRIFT_MS = 30_000;
const RESUME_SETTLE_DELAY_MS = 15_000;

let activeLogFilePath = '';
let logWriteChain = Promise.resolve();

function appendLogLine(line) {
  if (!activeLogFilePath) return;
  const targetPath = activeLogFilePath;
  logWriteChain = logWriteChain
    .then(async () => {
      try {
        const st = await fs.stat(targetPath);
        if (st.size > MAX_LOG_BYTES) {
          await fs.writeFile(targetPath, `${line}\n`, 'utf8');
          return;
        }
      } catch {
        // File does not exist yet
      }
      await fs.appendFile(targetPath, `${line}\n`, 'utf8');
    })
    .catch(() => {});
}

function logEvent(level, action, fields = {}) {
  const entry = {
    ts: new Date().toISOString(),
    level,
    scope: 'smartolt-agent',
    action,
    ...fields,
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    process.stderr.write(`${line}\n`);
  } else {
    process.stdout.write(`${line}\n`);
  }
  appendLogLine(line);
}

function redactErrorMessage(err, secrets = []) {
  let msg = String(err?.message || err || 'Unknown error');
  for (const secret of secrets) {
    if (secret && msg.includes(secret)) {
      msg = msg.split(secret).join('[REDACTED]');
    }
  }
  return msg;
}

async function loadFallbackEnv(
  env = process.env,
  cwd = process.cwd(),
  execDir = path.dirname(process.execPath)
) {
  const explicitPath = String(env.SMARTOLT_ENV_FILE ?? '').trim();
  if (explicitPath) {
    const envPath = path.resolve(cwd, explicitPath);
    try {
      const content = await fs.readFile(envPath, 'utf8');
      return parseEnvFileContent(content);
    } catch (err) {
      throw new Error(
        `No se pudo leer el archivo de entorno SmartOLT (${path.basename(envPath)}): ${err?.code || 'READ_ERROR'}`
      );
    }
  }

  const candidates = [path.join(cwd, DEFAULT_ENV_FILENAME)];
  if (execDir && path.resolve(execDir) !== path.resolve(cwd)) {
    candidates.push(path.join(execDir, DEFAULT_ENV_FILENAME));
  }

  for (const envPath of candidates) {
    try {
      const content = await fs.readFile(envPath, 'utf8');
      return parseEnvFileContent(content);
    } catch (err) {
      if (err?.code === 'ENOENT') continue;
      throw new Error(
        `No se pudo leer el archivo de entorno SmartOLT (${path.basename(envPath)}): ${err?.code || 'READ_ERROR'}`
      );
    }
  }

  return {};
}

function resolveLogFilePath(argv = [], env = process.env, cwd = process.cwd()) {
  const explicit = String(env.SMARTOLT_LOG_FILE ?? '').trim();
  if (explicit) {
    return path.resolve(cwd, explicit);
  }
  if (!argv.includes('--log-file')) {
    return '';
  }
  const execBase = path.basename(process.execPath || '').toLowerCase();
  const isNodeBinary = execBase === 'node' || execBase === 'node.exe';
  const baseDir = isNodeBinary ? cwd : path.dirname(process.execPath);
  return path.join(baseDir, DEFAULT_LOG_FILENAME);
}

function resolveValidatedConfig(env = process.env, fileEnv = {}) {
  const getVal = (key) => {
    if (env[key] !== undefined) {
      return String(env[key]).trim();
    }
    if (fileEnv[key] !== undefined) {
      return String(fileEnv[key]).trim();
    }
    return '';
  };

  const baseUrl = getVal('SMARTOLT_BASE_URL') || DEFAULT_BASE_URL;
  const user = getVal('SMARTOLT_USER');
  const password = getVal('SMARTOLT_PASSWORD');
  const ingestUrl = getVal('SMARTOLT_INGEST_URL');
  const ingestToken = getVal('SMARTOLT_INGEST_TOKEN');

  const missing = [];
  if (!baseUrl) missing.push('SMARTOLT_BASE_URL');
  if (!user) missing.push('SMARTOLT_USER');
  if (!password) missing.push('SMARTOLT_PASSWORD');
  if (!ingestUrl) missing.push('SMARTOLT_INGEST_URL');
  if (!ingestToken) missing.push('SMARTOLT_INGEST_TOKEN');

  if (missing.length > 0) {
    throw new Error(`Faltan variables requeridas para smartolt-agent: ${missing.join(', ')}`);
  }

  for (const [name, rawUrl] of [
    ['SMARTOLT_BASE_URL', baseUrl],
    ['SMARTOLT_INGEST_URL', ingestUrl],
  ]) {
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error(`URL inválida en ${name}`);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error(`Protocolo no soportado en ${name}`);
    }
  }

  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    user,
    password,
    ingestUrl,
    ingestToken,
  };
}

function createAbortableSleeper() {
  let activeTimer = null;
  let activeResolve = null;

  function sleep(ms) {
    return new Promise((resolve) => {
      activeResolve = resolve;
      activeTimer = setTimeout(() => {
        activeTimer = null;
        activeResolve = null;
        resolve();
      }, ms);
    });
  }

  function cancel() {
    if (activeTimer !== null) {
      clearTimeout(activeTimer);
      activeTimer = null;
    }
    if (activeResolve !== null) {
      const resolve = activeResolve;
      activeResolve = null;
      resolve();
    }
  }

  return { sleep, cancel };
}

async function checkRemoteSmartOltPaused({
  ingestUrl,
  ingestToken,
  requestTimeoutMs = 10_000,
}) {
  try {
    const signal =
      requestTimeoutMs > 0 && typeof AbortSignal?.timeout === 'function'
        ? AbortSignal.timeout(requestTimeoutMs)
        : undefined;
    const res = await fetch(ingestUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${ingestToken}`,
        Accept: 'application/json',
      },
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) {
      return false;
    }
    const body = await res.json();
    return Boolean(body?.disabled === true || body?.enabled === false);
  } catch {
    return false;
  }
}

export async function main(argv = process.argv.slice(2)) {
  const runOnce = argv.includes('--once');
  activeLogFilePath = resolveLogFilePath(argv, process.env, process.cwd());
  const lockPath = path.join(os.tmpdir(), LOCK_FILENAME);

  let config;
  try {
    const fileEnv = await loadFallbackEnv(process.env, process.cwd());
    config = resolveValidatedConfig(process.env, fileEnv);
  } catch (err) {
    logEvent('error', 'startup', {
      status: 'config_error',
      durationMs: 0,
      error: redactErrorMessage(err),
    });
    return 1;
  }

  const secrets = [config.password, config.ingestToken];
  let releaseLock = null;
  try {
    releaseLock = await acquireLockFile(lockPath);
  } catch (err) {
    logEvent('error', 'lock', {
      status: err?.code === 'AGENT_ALREADY_RUNNING' ? 'already_running' : 'lock_error',
      durationMs: 0,
      error: redactErrorMessage(err, secrets),
    });
    return 1;
  }

  const client = createSmartOltAgentClient({
    baseUrl: config.baseUrl,
    identity: config.user,
    password: config.password,
  });

  const sleeper = createAbortableSleeper();
  let shuttingDown = false;
  let signalReceived = null;

  const onSignal = (sig) => {
    if (shuttingDown) return;
    shuttingDown = true;
    signalReceived = sig;
    logEvent('info', 'shutdown_signal', {
      status: 'stopping',
      durationMs: 0,
      signal: sig,
    });
    sleeper.cancel();
  };

  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  logEvent('info', 'startup', {
    status: 'started',
    durationMs: 0,
    mode: runOnce ? 'once' : 'daemon',
    baseUrl: config.baseUrl,
  });

  let exitCode = 0;
  let lastReportedCircuitAt = null;

  try {
    while (!shuttingDown) {
      const cycleStart = Date.now();
      let cycleOk = false;

      try {
        const remotePaused = await checkRemoteSmartOltPaused({
          ingestUrl: config.ingestUrl,
          ingestToken: config.ingestToken,
        });
        if (remotePaused) {
          cycleOk = true;
          logEvent('info', 'cycle', {
            status: 'paused_by_superadmin',
            durationMs: Date.now() - cycleStart,
            sentIngest: false,
          });
          if (runOnce) {
            exitCode = 0;
            break;
          }
        } else {
          const result = await runSmartOltAgentCycle({
            client,
            ingestUrl: config.ingestUrl,
            ingestToken: config.ingestToken,
            lastReportedCircuitAt,
          });

          if (result.status === 'circuit_open' && result.reportedCircuitAt !== undefined) {
            lastReportedCircuitAt = result.reportedCircuitAt;
          } else if (result.ok) {
            lastReportedCircuitAt = null;
          }

          cycleOk = Boolean(result.ok);
          logEvent(result.ok ? 'info' : 'warn', 'cycle', {
            status: result.status,
            durationMs: Date.now() - cycleStart,
            sentIngest: Boolean(result.sentIngest),
            ...(result.reason ? { reason: result.reason } : {}),
            ...(result.cooldownUntil ? { cooldownUntil: result.cooldownUntil } : {}),
            ...(result.networkCode ? { networkCode: result.networkCode } : {}),
            ...(result.collectedAt ? { collectedAt: result.collectedAt } : {}),
            ...(result.error ? { error: redactErrorMessage(result.error, secrets) } : {}),
          });
        }
      } catch (err) {
        logEvent('error', 'cycle', {
          status: 'ingest_error',
          durationMs: Date.now() - cycleStart,
          error: redactErrorMessage(err, secrets),
        });
      }

      if (runOnce) {
        exitCode = cycleOk ? 0 : 1;
        break;
      }

      if (shuttingDown) break;

      const delayMs = computeNextDelayMs(BASE_INTERVAL_MS, JITTER_MAX_MS);
      logEvent('info', 'sleep', {
        status: 'waiting',
        durationMs: delayMs,
      });
      const sleepStartedAt = Date.now();
      await sleeper.sleep(delayMs);

      if (!shuttingDown) {
        const actualSleptMs = Date.now() - sleepStartedAt;
        if (actualSleptMs > delayMs + RESUME_DETECT_DRIFT_MS) {
          logEvent('info', 'resume_wait', {
            status: 'waiting',
            sleptMs: actualSleptMs,
            durationMs: RESUME_SETTLE_DELAY_MS,
          });
          await sleeper.sleep(RESUME_SETTLE_DELAY_MS);
        }
      }
    }
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);

    const shutdownStart = Date.now();
    try {
      await client.logout();
      logEvent('info', 'logout', {
        status: 'ok',
        durationMs: Date.now() - shutdownStart,
        ...(signalReceived ? { signal: signalReceived } : {}),
      });
    } catch (err) {
      logEvent('warn', 'logout', {
        status: 'error',
        durationMs: Date.now() - shutdownStart,
        error: redactErrorMessage(err, secrets),
      });
    }

    if (releaseLock) {
      try {
        await releaseLock();
      } catch (err) {
        logEvent('warn', 'lock_release', {
          status: 'error',
          durationMs: 0,
          error: redactErrorMessage(err, secrets),
        });
      }
    }
  }

  return exitCode;
}

const currentModuleUrl = typeof import.meta !== 'undefined' ? import.meta.url : '';
const isEntrypoint =
  Boolean(currentModuleUrl) &&
  Boolean(process.argv[1]) &&
  pathToFileURL(path.resolve(process.argv[1])).href === currentModuleUrl;
const isSeaBinary =
  Boolean(process.argv[0]) &&
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[0]).toLowerCase() === path.resolve(process.argv[1]).toLowerCase();

if (isEntrypoint && !isSeaBinary) {
  main().then((code) => {
    process.exitCode = code;
  });
}
