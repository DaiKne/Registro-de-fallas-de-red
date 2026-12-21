/**
 * Google Drive OAuth2 refresh-token client with target-account verification,
 * root folder resolution, multipart/resumable uploads, and MD5/size verification.
 */

import { createHash } from 'node:crypto';
import { HttpError } from './errors.js';

export const DRIVE_MULTIPART_MAX_BYTES = 4 * 1024 * 1024;
export const DEFAULT_GOOGLE_DRIVE_TARGET_EMAIL = 'indriagodiego6@gmail.com';
export const DEFAULT_GOOGLE_DRIVE_ROOT_FOLDER_NAME = 'Respaldos Registro-NOC';

const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DRIVE_ABOUT_URL =
  'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)';
const DRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files';
const DRIVE_FILE_FIELDS = 'id,name,size,md5Checksum,webViewLink';
const DRIVE_FOLDER_FIELDS = 'id,name,webViewLink';

const textEncoder = new TextEncoder();

function cleanEnvString(value) {
  if (typeof value !== 'string') return '';
  return value.trim();
}

function escapeDriveQueryLiteral(value) {
  return String(value ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function sanitizeHeaderValue(value, fallback) {
  const cleaned = String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
  return cleaned || fallback;
}

function normalizeBytes(bytes) {
  if (bytes instanceof Uint8Array) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  if (bytes instanceof ArrayBuffer) {
    return new Uint8Array(bytes);
  }
  if (ArrayBuffer.isView(bytes)) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  if (typeof bytes === 'string') {
    return textEncoder.encode(bytes);
  }
  throw new HttpError(400, 'Contenido binario inválido para subir a Google Drive', 'DRIVE_INVALID_PAYLOAD');
}

function buildDriveFolderUrl(folderId, webViewLink) {
  const link = typeof webViewLink === 'string' ? webViewLink.trim() : '';
  return link || `https://drive.google.com/drive/folders/${folderId}`;
}

function parseByteSize(value) {
  return typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')
    ? Number(value)
    : Number.NaN;
}

function assertGoogleApisResumableUrl(uploadUrl) {
  let parsed;
  try {
    parsed = new URL(uploadUrl);
  } catch {
    throw new HttpError(502, 'URL de sesión resumible de Google Drive inválida', 'DRIVE_UPLOAD_FAILED');
  }
  if (
    parsed.protocol !== 'https:' ||
    !(parsed.hostname === 'www.googleapis.com' || parsed.hostname.endsWith('.googleapis.com'))
  ) {
    throw new HttpError(502, 'URL de sesión resumible de Google Drive inválida', 'DRIVE_UPLOAD_FAILED');
  }
}

async function readJsonSafe(response) {
  try {
    if (typeof response?.json === 'function') {
      return await response.json();
    }
    if (typeof response?.text === 'function') {
      const raw = await response.text();
      return raw ? JSON.parse(raw) : null;
    }
  } catch {
    return null;
  }
  return null;
}

function buildMultipartBody(metadata, mimeType, payloadBytes, boundary) {
  const partHeader = textEncoder.encode(
    `--${boundary}\r\n` +
      'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: ${mimeType}\r\n\r\n`,
  );
  const closing = textEncoder.encode(`\r\n--${boundary}--`);

  const body = new Uint8Array(partHeader.byteLength + payloadBytes.byteLength + closing.byteLength);
  body.set(partHeader, 0);
  body.set(payloadBytes, partHeader.byteLength);
  body.set(closing, partHeader.byteLength + payloadBytes.byteLength);
  return body;
}

/**
 * Extracts and validates Google Drive OAuth2 configuration from Worker env bindings.
 */
export function getGoogleDriveConfig(env = {}) {
  const source = env && typeof env === 'object' ? env : {};
  const clientId = cleanEnvString(source.GOOGLE_DRIVE_CLIENT_ID);
  const clientSecret = cleanEnvString(source.GOOGLE_DRIVE_CLIENT_SECRET);
  const refreshToken = cleanEnvString(source.GOOGLE_DRIVE_REFRESH_TOKEN);
  const folderId = cleanEnvString(source.GOOGLE_DRIVE_FOLDER_ID);
  const targetEmail = cleanEnvString(source.GOOGLE_DRIVE_TARGET_EMAIL) || DEFAULT_GOOGLE_DRIVE_TARGET_EMAIL;
  const rootFolderName =
    cleanEnvString(source.GOOGLE_DRIVE_ROOT_FOLDER_NAME) || DEFAULT_GOOGLE_DRIVE_ROOT_FOLDER_NAME;

  const missing = [];
  if (!clientId) missing.push('GOOGLE_DRIVE_CLIENT_ID');
  if (!clientSecret) missing.push('GOOGLE_DRIVE_CLIENT_SECRET');
  if (!refreshToken) missing.push('GOOGLE_DRIVE_REFRESH_TOKEN');

  return {
    configured: missing.length === 0,
    clientId,
    clientSecret,
    refreshToken,
    folderId,
    targetEmail,
    rootFolderName,
    missing,
  };
}

/**
 * Creates a Google Drive client bound to env configuration and optional fetch/threshold overrides.
 */
export function createGoogleDriveClient(env, options = {}) {
  const cfg = getGoogleDriveConfig(env);
  const fetchFn =
    options?.fetchImpl ??
    ((...args) => {
      if (typeof globalThis.fetch !== 'function') {
        throw new HttpError(500, 'fetch no disponible en el entorno de ejecución', 'FETCH_UNAVAILABLE');
      }
      return globalThis.fetch(...args);
    });

  const multipartMaxBytes =
    typeof options?.multipartMaxBytes === 'number' &&
    Number.isFinite(options.multipartMaxBytes) &&
    options.multipartMaxBytes >= 0
      ? options.multipartMaxBytes
      : DRIVE_MULTIPART_MAX_BYTES;

  async function executeFetch(url, init, errorCode, networkMessage) {
    try {
      return await fetchFn(url, init);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(502, networkMessage, errorCode);
    }
  }

  async function exchangeRefreshToken() {
    if (!cfg.configured) {
      throw new HttpError(503, 'Integración de Google Drive no configurada', 'DRIVE_NOT_CONFIGURED', {
        missing: cfg.missing,
      });
    }

    const params = new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      refresh_token: cfg.refreshToken,
      grant_type: 'refresh_token',
    });

    const res = await executeFetch(
      OAUTH_TOKEN_URL,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params.toString(),
      },
      'DRIVE_AUTH_FAILED',
      'No se pudo conectar con Google OAuth2 para renovar el token de acceso',
    );

    const data = await readJsonSafe(res);
    const accessToken = typeof data?.access_token === 'string' ? data.access_token.trim() : '';

    if (!res.ok || !accessToken) {
      const rawOauthError = typeof data?.error === 'string' ? data.error.trim() : '';
      const oauthError = /^[a-z0-9_.-]{1,64}$/i.test(rawOauthError) ? ` (${rawOauthError})` : '';
      throw new HttpError(
        502,
        `Error de autenticación OAuth2 con Google Drive (HTTP ${res.status})${oauthError}`,
        'DRIVE_AUTH_FAILED',
      );
    }

    return accessToken;
  }

  async function verifyTargetAccount(accessToken) {
    const res = await executeFetch(
      DRIVE_ABOUT_URL,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      },
      'DRIVE_ACCOUNT_CHECK_FAILED',
      'No se pudo verificar la cuenta autenticada en Google Drive',
    );

    const data = await readJsonSafe(res);
    const emailAddress =
      typeof data?.user?.emailAddress === 'string' ? data.user.emailAddress.trim() : '';
    const displayName =
      typeof data?.user?.displayName === 'string' ? data.user.displayName.trim() : '';

    if (!res.ok || !emailAddress) {
      throw new HttpError(
        502,
        `No se pudo obtener la cuenta de Google Drive autenticada (HTTP ${res.status})`,
        'DRIVE_ACCOUNT_CHECK_FAILED',
      );
    }

    if (emailAddress.toLowerCase() !== cfg.targetEmail.toLowerCase()) {
      throw new HttpError(
        502,
        `La cuenta de Google Drive autenticada (${emailAddress}) no coincide con el destino requerido (${cfg.targetEmail})`,
        'DRIVE_ACCOUNT_MISMATCH',
      );
    }

    return { emailAddress, displayName };
  }

  async function createFolder(name, parentId, accessToken) {
    const folderName = String(name ?? '').trim();
    const metadata = {
      name: folderName,
      mimeType: 'application/vnd.google-apps.folder',
    };
    const parent = typeof parentId === 'string' ? parentId.trim() : '';
    if (parent) {
      metadata.parents = [parent];
    }

    const res = await executeFetch(
      `${DRIVE_FILES_URL}?supportsAllDrives=true&fields=${DRIVE_FOLDER_FIELDS}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=utf-8',
        },
        body: JSON.stringify(metadata),
      },
      'DRIVE_FOLDER_FAILED',
      'Error de red al crear carpeta en Google Drive',
    );

    const data = await readJsonSafe(res);
    const id = typeof data?.id === 'string' ? data.id.trim() : '';
    if (!res.ok || !id) {
      throw new HttpError(
        502,
        `No se pudo crear la carpeta en Google Drive (HTTP ${res.status})`,
        'DRIVE_FOLDER_FAILED',
      );
    }

    return {
      id,
      name: typeof data?.name === 'string' && data.name.trim() ? data.name.trim() : folderName,
      webViewLink: typeof data?.webViewLink === 'string' ? data.webViewLink.trim() : '',
    };
  }

  async function resolveParentFolderId(accessToken) {
    if (cfg.folderId) {
      return cfg.folderId;
    }

    const escapedName = escapeDriveQueryLiteral(cfg.rootFolderName);
    const q = `name = '${escapedName}' and mimeType = 'application/vnd.google-apps.folder' and 'root' in parents and trashed = false`;
    const searchUrl = `${DRIVE_FILES_URL}?q=${encodeURIComponent(q)}&fields=files(id,name)&supportsAllDrives=true&includeItemsFromAllDrives=true`;

    const res = await executeFetch(
      searchUrl,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      },
      'DRIVE_FOLDER_FAILED',
      'Error de red al buscar carpeta raíz en Google Drive',
    );

    const data = await readJsonSafe(res);
    if (!res.ok || !data || !Array.isArray(data.files)) {
      throw new HttpError(
        502,
        `No se pudo consultar la carpeta raíz en Google Drive (HTTP ${res.status})`,
        'DRIVE_FOLDER_FAILED',
      );
    }

    const existingId = typeof data.files[0]?.id === 'string' ? data.files[0].id.trim() : '';
    if (existingId) {
      return existingId;
    }

    const created = await createFolder(cfg.rootFolderName, 'root', accessToken);
    return created.id;
  }

  async function uploadMultipart(metadata, mimeType, payloadBytes, accessToken) {
    const boundary = `noc-drive-${crypto.randomUUID().replace(/-/g, '')}`;
    const body = buildMultipartBody(metadata, mimeType, payloadBytes, boundary);

    const res = await executeFetch(
      `${DRIVE_UPLOAD_URL}?uploadType=multipart&supportsAllDrives=true&fields=${DRIVE_FILE_FIELDS}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body,
      },
      'DRIVE_UPLOAD_FAILED',
      'Error de red al subir archivo por multipart a Google Drive',
    );

    const data = await readJsonSafe(res);
    const id = typeof data?.id === 'string' ? data.id.trim() : '';
    if (!res.ok || !id) {
      throw new HttpError(
        502,
        `Error al subir archivo a Google Drive (HTTP ${res.status})`,
        'DRIVE_UPLOAD_FAILED',
      );
    }

    return data;
  }

  async function uploadResumable(metadata, mimeType, payloadBytes, accessToken) {
    const initRes = await executeFetch(
      `${DRIVE_UPLOAD_URL}?uploadType=resumable&supportsAllDrives=true&fields=${DRIVE_FILE_FIELDS}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': mimeType,
          'X-Upload-Content-Length': String(payloadBytes.byteLength),
        },
        body: JSON.stringify(metadata),
      },
      'DRIVE_UPLOAD_FAILED',
      'Error de red al iniciar subida resumible en Google Drive',
    );

    const location =
      initRes?.headers?.get?.('Location') ?? initRes?.headers?.get?.('location') ?? '';
    const uploadUrl = typeof location === 'string' ? location.trim() : '';

    if (!initRes.ok || !uploadUrl) {
      throw new HttpError(
        502,
        `No se obtuvo URL de sesión resumible de Google Drive (HTTP ${initRes.status})`,
        'DRIVE_UPLOAD_FAILED',
      );
    }

    assertGoogleApisResumableUrl(uploadUrl);

    const putRes = await executeFetch(
      uploadUrl,
      {
        method: 'PUT',
        headers: {
          'Content-Type': mimeType,
          'Content-Length': String(payloadBytes.byteLength),
        },
        body: payloadBytes,
      },
      'DRIVE_UPLOAD_FAILED',
      'Error de red al enviar bytes de subida resumible a Google Drive',
    );

    const data = await readJsonSafe(putRes);
    const id = typeof data?.id === 'string' ? data.id.trim() : '';
    if (!putRes.ok || !id) {
      throw new HttpError(
        502,
        `Error al completar subida resumible en Google Drive (HTTP ${putRes.status})`,
        'DRIVE_UPLOAD_FAILED',
      );
    }

    return data;
  }

  async function uploadFile({ name, mimeType, bytes, parentId }, accessToken) {
    const payloadBytes = normalizeBytes(bytes);
    const fileName = String(name ?? '').trim();
    const safeMimeType = sanitizeHeaderValue(mimeType, 'application/octet-stream');
    const metadata = {
      name: fileName,
      mimeType: safeMimeType,
    };
    const parent = typeof parentId === 'string' ? parentId.trim() : '';
    if (parent) {
      metadata.parents = [parent];
    }

    const data =
      payloadBytes.byteLength <= multipartMaxBytes
        ? await uploadMultipart(metadata, safeMimeType, payloadBytes, accessToken)
        : await uploadResumable(metadata, safeMimeType, payloadBytes, accessToken);

    const coercedSize = parseByteSize(data.size);
    const parsedSize = Number.isFinite(coercedSize) ? coercedSize : payloadBytes.byteLength;

    return {
      id: String(data.id).trim(),
      name: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : fileName,
      size: parsedSize,
      md5Checksum: typeof data.md5Checksum === 'string' ? data.md5Checksum.trim() : '',
      webViewLink: typeof data.webViewLink === 'string' ? data.webViewLink.trim() : '',
    };
  }

  async function verifyFile({ fileId, expectedSize, expectedMd5 }, accessToken) {
    const id = String(fileId ?? '').trim();
    const url = `${DRIVE_FILES_URL}/${encodeURIComponent(id)}?fields=id,name,size,md5Checksum,trashed,webViewLink&supportsAllDrives=true`;

    const res = await executeFetch(
      url,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      },
      'DRIVE_VERIFICATION_FAILED',
      'Error de red al verificar archivo subido en Google Drive',
    );

    const meta = await readJsonSafe(res);
    if (!res.ok || !meta || typeof meta !== 'object') {
      throw new HttpError(
        502,
        `No se pudo verificar el archivo ${id} en Google Drive (HTTP ${res.status})`,
        'DRIVE_VERIFICATION_FAILED',
      );
    }

    const actualSize = parseByteSize(meta.size);
    const actualMd5 = String(meta.md5Checksum || '').trim().toLowerCase();
    const targetMd5 = String(expectedMd5 || '').trim().toLowerCase();

    if (
      meta.trashed === true ||
      !Number.isFinite(actualSize) ||
      actualSize !== expectedSize ||
      !targetMd5 ||
      actualMd5 !== targetMd5
    ) {
      throw new HttpError(
        502,
        `La verificación de integridad en Google Drive falló para el archivo ${id}`,
        'DRIVE_VERIFICATION_FAILED',
      );
    }

    return {
      id: typeof meta.id === 'string' && meta.id.trim() ? meta.id.trim() : id,
      name: typeof meta.name === 'string' ? meta.name.trim() : '',
      size: actualSize,
      md5Checksum: actualMd5,
      webViewLink: typeof meta.webViewLink === 'string' ? meta.webViewLink.trim() : '',
    };
  }

  async function uploadAndVerifyBackupBundle({ folderName, files }) {
    if (!cfg.configured) {
      throw new HttpError(503, 'Integración de Google Drive no configurada', 'DRIVE_NOT_CONFIGURED', {
        missing: cfg.missing,
      });
    }

    const normalizedFolderName = String(folderName ?? '').trim();
    if (!normalizedFolderName) {
      throw new HttpError(400, 'El nombre de carpeta de respaldo es obligatorio', 'DRIVE_INVALID_FOLDER_NAME');
    }

    const fileList = Array.isArray(files) ? files : [];

    const accessToken = await exchangeRefreshToken();
    const account = await verifyTargetAccount(accessToken);
    const parentFolderId = await resolveParentFolderId(accessToken);
    const folder = await createFolder(normalizedFolderName, parentFolderId, accessToken);

    const verifiedFiles = [];
    for (const item of fileList) {
      const payloadBytes = normalizeBytes(item?.bytes);
      const md5 = createHash('md5').update(payloadBytes).digest('hex');
      const sha256 = createHash('sha256').update(payloadBytes).digest('hex');

      const uploaded = await uploadFile(
        {
          name: item?.name,
          mimeType: item?.mimeType,
          bytes: payloadBytes,
          parentId: folder.id,
        },
        accessToken,
      );

      const verified = await verifyFile(
        {
          fileId: uploaded.id,
          expectedSize: payloadBytes.byteLength,
          expectedMd5: md5,
        },
        accessToken,
      );

      verifiedFiles.push({
        id: verified.id,
        name: verified.name || String(item?.name ?? '').trim(),
        size: payloadBytes.byteLength,
        md5,
        sha256,
        webViewLink: verified.webViewLink || uploaded.webViewLink || '',
      });
    }

    return {
      targetEmail: cfg.targetEmail,
      accountEmail: account.emailAddress,
      folderId: folder.id,
      folderName: normalizedFolderName,
      folderUrl: buildDriveFolderUrl(folder.id, folder.webViewLink),
      files: verifiedFiles,
    };
  }

  return {
    exchangeRefreshToken,
    verifyTargetAccount,
    resolveParentFolderId,
    createFolder,
    uploadFile,
    verifyFile,
    uploadAndVerifyBackupBundle,
  };
}
