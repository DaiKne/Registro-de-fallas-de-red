/**
 * Cloudflare REST API v4 teardown client for verifying Worker script access
 * and deleting a deployed Worker script before decommissioning.
 */

import { HttpError } from './errors.js';

export const DEFAULT_CLOUDFLARE_WORKER_NAME = 'registro-noc';

const CLOUDFLARE_API_BASE = 'https://api.cloudflare.com/client/v4';
const MAX_ERROR_DETAIL_LENGTH = 240;

function cleanEnvString(value) {
  if (typeof value !== 'string') return '';
  return value.trim();
}

function sanitizeCloudflareErrorMessage(rawMessage, apiToken) {
  if (typeof rawMessage !== 'string') return '';

  let cleaned = rawMessage;
  if (apiToken) {
    cleaned = cleaned.split(apiToken).join('[REDACTED]');
    const encodedToken = encodeURIComponent(apiToken);
    if (encodedToken && encodedToken !== apiToken) {
      cleaned = cleaned.split(encodedToken).join('[REDACTED]');
    }
  }

  cleaned = cleaned
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length > MAX_ERROR_DETAIL_LENGTH) {
    cleaned = `${cleaned.slice(0, MAX_ERROR_DETAIL_LENGTH - 3)}...`;
  }

  return cleaned;
}

async function readBodySafe(response) {
  try {
    if (typeof response?.text === 'function') {
      const raw = await response.text();
      if (!raw || !raw.trim()) {
        return { text: '', json: null };
      }
      try {
        return { text: raw, json: JSON.parse(raw) };
      } catch {
        return { text: raw, json: null };
      }
    }
    if (typeof response?.json === 'function') {
      const json = await response.json();
      return { text: '', json };
    }
  } catch {
    return { text: '', json: null };
  }
  return { text: '', json: null };
}

function buildApiErrorMessage(baseMessage, status, json, apiToken) {
  const rawDetail = typeof json?.errors?.[0]?.message === 'string' ? json.errors[0].message : '';
  const detail = sanitizeCloudflareErrorMessage(rawDetail, apiToken);
  const statusPart = Number.isFinite(status) ? ` (HTTP ${status})` : '';
  return detail ? `${baseMessage}${statusPart}: ${detail}` : `${baseMessage}${statusPart}`;
}

function isHtmlPayload(response, rawText) {
  const contentType = String(response?.headers?.get?.('content-type') || '').toLowerCase();
  if (contentType.includes('text/html')) {
    return true;
  }
  return /^\s*<(?:!doctype\s+html|html)\b/i.test(rawText);
}

/**
 * Extracts and validates Cloudflare teardown configuration from Worker env bindings.
 */
export function getCloudflareTeardownConfig(env = {}) {
  const source = env && typeof env === 'object' ? env : {};
  const apiToken = cleanEnvString(source.CLOUDFLARE_API_TOKEN);
  const accountId = cleanEnvString(source.CLOUDFLARE_ACCOUNT_ID);
  const workerName = cleanEnvString(source.CLOUDFLARE_WORKER_NAME) || DEFAULT_CLOUDFLARE_WORKER_NAME;

  const missing = [];
  if (!apiToken) missing.push('CLOUDFLARE_API_TOKEN');
  if (!accountId) missing.push('CLOUDFLARE_ACCOUNT_ID');

  return {
    configured: missing.length === 0,
    apiToken,
    accountId,
    workerName,
    missing,
  };
}

/**
 * Creates a Cloudflare REST API client bound to env configuration and optional fetch override.
 */
export function createCloudflareTeardownClient(env, options = {}) {
  const cfg = getCloudflareTeardownConfig(env);
  const fetchFn =
    options?.fetchImpl ??
    ((...args) => {
      if (typeof globalThis.fetch !== 'function') {
        throw new HttpError(500, 'fetch no disponible en el entorno de ejecución', 'FETCH_UNAVAILABLE');
      }
      return globalThis.fetch(...args);
    });

  function assertConfigured() {
    if (!cfg.configured) {
      throw new HttpError(
        503,
        'Integración de desmantelamiento en Cloudflare no configurada',
        'CLOUDFLARE_NOT_CONFIGURED',
        { missing: cfg.missing },
      );
    }
  }

  function buildScriptUrl() {
    return `${CLOUDFLARE_API_BASE}/accounts/${encodeURIComponent(cfg.accountId)}/workers/scripts/${encodeURIComponent(cfg.workerName)}`;
  }

  async function requestCloudflare(url, method, networkErrorMessage) {
    try {
      return await fetchFn(url, {
        method,
        headers: {
          Authorization: `Bearer ${cfg.apiToken}`,
        },
      });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(502, networkErrorMessage, 'CLOUDFLARE_API_ERROR');
    }
  }

  async function verifyWorkerAccess() {
    assertConfigured();

    const res = await requestCloudflare(
      buildScriptUrl(),
      'GET',
      'No se pudo conectar con la API de Cloudflare para verificar el Worker',
    );
    const { text, json } = await readBodySafe(res);

    if (!res.ok || json?.success === false || isHtmlPayload(res, text)) {
      throw new HttpError(
        502,
        buildApiErrorMessage(
          'Error de la API de Cloudflare al verificar acceso al Worker',
          res.status,
          json,
          cfg.apiToken,
        ),
        'CLOUDFLARE_API_ERROR',
      );
    }

    return {
      accessible: true,
      workerName: cfg.workerName,
      accountId: cfg.accountId,
    };
  }

  async function deleteDeployedWorker() {
    assertConfigured();

    const res = await requestCloudflare(
      `${buildScriptUrl()}?force=true`,
      'DELETE',
      'No se pudo conectar con la API de Cloudflare para eliminar el Worker',
    );
    const { json } = await readBodySafe(res);

    if (!res.ok || json?.success !== true) {
      throw new HttpError(
        502,
        buildApiErrorMessage(
          'Error de la API de Cloudflare al eliminar el Worker desplegado',
          res.status,
          json,
          cfg.apiToken,
        ),
        'CLOUDFLARE_API_ERROR',
      );
    }

    return {
      deleted: true,
      workerName: cfg.workerName,
      accountId: cfg.accountId,
    };
  }

  return {
    verifyWorkerAccess,
    deleteDeployedWorker,
  };
}
