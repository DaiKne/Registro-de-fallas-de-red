/**
 * Fail-safe backup and teardown orchestrator for Registro-NOC.
 * Guarantees verified Google Drive backup upload before any KV, D1, or Worker deletion.
 */

import { createHash } from 'node:crypto';
import { HttpError } from './errors.js';
import { readScalarString } from './catalogRepository.js';
import { verifyCurrentUserClave } from './authRepository.js';
import {
  dropAllUserTables,
  exportFullDatabaseBackup,
  getSystemInventory,
  purgeAllKvKeys,
} from './systemBackupRepository.js';
import {
  createGoogleDriveClient,
  getGoogleDriveConfig,
} from './googleDriveClient.js';
import {
  createCloudflareTeardownClient,
  getCloudflareTeardownConfig,
} from './cloudflareTeardownClient.js';

export const TEARDOWN_CONFIRMATION_PHRASE = 'ELIMINAR TODO REGISTRO-NOC';
export const SYSTEM_SNAPSHOT_ASSET_PATH = '/_internal/system-snapshot.zip';
export const SYSTEM_SNAPSHOT_META_PATH = '/_internal/system-snapshot.json';

const ZIP_MAGIC_BYTES = [0x50, 0x4b, 0x03, 0x04];
const textEncoder = new TextEncoder();

let isTeardownInFlight = false;

function toUint8Array(value) {
  if (value instanceof Uint8Array) {
    return value;
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return null;
}

function hasZipSignature(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < ZIP_MAGIC_BYTES.length) {
    return false;
  }
  for (let i = 0; i < ZIP_MAGIC_BYTES.length; i += 1) {
    if (bytes[i] !== ZIP_MAGIC_BYTES[i]) {
      return false;
    }
  }
  return true;
}

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function formatUtcStamp(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
  );
}

function attachDestructiveStepFalse(err) {
  if (err instanceof HttpError) {
    err.details = {
      ...(err.details && typeof err.details === 'object' ? err.details : {}),
      destructiveStepReached: false,
    };
    return err;
  }
  return new HttpError(
    500,
    err instanceof Error ? err.message : String(err),
    'TEARDOWN_PRECHECK_FAILED',
    { destructiveStepReached: false }
  );
}

function createMissingSnapshotError() {
  return new HttpError(
    500,
    'Paquete del sistema no disponible en el despliegue',
    'SYSTEM_SNAPSHOT_MISSING'
  );
}

function normalizeSnapshotMetadata(metadata, fallbackBytesLength = null) {
  const src = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {};
  const compressedBytesRaw = Number(src.compressedBytes);
  return {
    fileCount: Number.isFinite(Number(src.fileCount)) ? Number(src.fileCount) : null,
    compressedBytes: Number.isFinite(compressedBytesRaw)
      ? compressedBytesRaw
      : fallbackBytesLength,
    generatedAt: typeof src.generatedAt === 'string' && src.generatedAt.trim() !== ''
      ? src.generatedAt.trim()
      : null,
    sha256: typeof src.sha256 === 'string' && src.sha256.trim() !== ''
      ? src.sha256.trim()
      : null,
  };
}

async function loadSystemSnapshot(env) {
  if (typeof env?.SYSTEM_SNAPSHOT_LOADER === 'function') {
    let loaded;
    try {
      loaded = await env.SYSTEM_SNAPSHOT_LOADER();
    } catch {
      throw createMissingSnapshotError();
    }
    const zipBytes = toUint8Array(loaded?.zipBytes);
    if (!hasZipSignature(zipBytes)) {
      throw createMissingSnapshotError();
    }
    return {
      zipBytes,
      metadata: loaded?.metadata ?? null,
    };
  }

  if (!env?.ASSETS || typeof env.ASSETS.fetch !== 'function') {
    throw createMissingSnapshotError();
  }

  let zipRes;
  let metaRes;
  try {
    [zipRes, metaRes] = await Promise.all([
      env.ASSETS.fetch(`https://assets.local${SYSTEM_SNAPSHOT_ASSET_PATH}`),
      env.ASSETS.fetch(`https://assets.local${SYSTEM_SNAPSHOT_META_PATH}`),
    ]);
  } catch {
    throw createMissingSnapshotError();
  }

  if (!zipRes || !zipRes.ok) {
    throw createMissingSnapshotError();
  }

  let zipBytes;
  try {
    zipBytes = new Uint8Array(await zipRes.arrayBuffer());
  } catch {
    throw createMissingSnapshotError();
  }
  if (!hasZipSignature(zipBytes)) {
    throw createMissingSnapshotError();
  }

  let metadata = null;
  if (metaRes && metaRes.ok) {
    try {
      metadata = await metaRes.json();
    } catch {
      metadata = null;
    }
  }

  return { zipBytes, metadata };
}

async function checkSnapshotAvailability(env) {
  const unavailable = {
    ok: false,
    fileCount: null,
    compressedBytes: null,
    generatedAt: null,
    sha256: null,
  };

  if (typeof env?.SYSTEM_SNAPSHOT_LOADER === 'function') {
    try {
      const loaded = await env.SYSTEM_SNAPSHOT_LOADER();
      const zipBytes = toUint8Array(loaded?.zipBytes);
      if (!hasZipSignature(zipBytes)) {
        return unavailable;
      }
      return {
        ok: true,
        ...normalizeSnapshotMetadata(loaded?.metadata, zipBytes.byteLength),
      };
    } catch {
      return unavailable;
    }
  }

  if (!env?.ASSETS || typeof env.ASSETS.fetch !== 'function') {
    return unavailable;
  }

  try {
    const metaRes = await env.ASSETS.fetch(`https://assets.local${SYSTEM_SNAPSHOT_META_PATH}`);
    if (!metaRes || !metaRes.ok) {
      return unavailable;
    }
    const meta = await metaRes.json();
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
      return unavailable;
    }
    return {
      ok: true,
      ...normalizeSnapshotMetadata(meta, null),
    };
  } catch {
    return unavailable;
  }
}

function hasDriveClientOverride(env) {
  return Boolean(
    env?.GOOGLE_DRIVE_CLIENT &&
      typeof env.GOOGLE_DRIVE_CLIENT.uploadAndVerifyBackupBundle === 'function'
  );
}

function hasCloudflareClientOverride(env) {
  return Boolean(
    env?.CLOUDFLARE_TEARDOWN_CLIENT &&
      typeof env.CLOUDFLARE_TEARDOWN_CLIENT.verifyWorkerAccess === 'function' &&
      typeof env.CLOUDFLARE_TEARDOWN_CLIENT.deleteDeployedWorker === 'function'
  );
}

/**
 * Returns readiness checks, missing secret names (never secret values), and current data inventory.
 */
export async function getTeardownStatus(env, db, kv) {
  const driveCfg = getGoogleDriveConfig(env);
  const cfCfg = getCloudflareTeardownConfig(env);
  const driveOverride = hasDriveClientOverride(env);
  const cfOverride = hasCloudflareClientOverride(env);

  const driveMissing = driveOverride ? [] : driveCfg.missing;
  const cfMissing = cfOverride ? [] : cfCfg.missing;
  const missingSecrets = Array.from(new Set([...driveMissing, ...cfMissing]));

  const snapshot = await checkSnapshotAvailability(env);
  const dbOk = Boolean(db && typeof db.prepare === 'function');
  const kvBound = Boolean(kv && typeof kv.get === 'function');

  const inventory = dbOk
    ? await getSystemInventory(db, kv)
    : { tableCount: 0, totalRows: 0, kvKeyCount: 0, tables: [] };

  const checks = {
    drive: {
      ok: driveOverride || driveCfg.configured,
      targetEmail: driveCfg.targetEmail,
      rootFolderName: driveCfg.rootFolderName,
      folderIdConfigured: Boolean(driveCfg.folderId),
      missing: driveMissing,
    },
    cloudflare: {
      ok: cfOverride || cfCfg.configured,
      workerName: cfCfg.workerName,
      missing: cfMissing,
    },
    snapshot,
    database: {
      ok: dbOk,
      kvBound,
    },
  };

  return {
    confirmationPhrase: TEARDOWN_CONFIRMATION_PHRASE,
    targetEmail: driveCfg.targetEmail,
    rootFolderName: driveCfg.rootFolderName,
    workerName: cfCfg.workerName,
    ready:
      checks.drive.ok &&
      checks.cloudflare.ok &&
      checks.snapshot.ok &&
      checks.database.ok,
    checks,
    missingSecrets,
    inventory,
  };
}

/**
 * Executes the fail-safe backup-and-destroy flow:
 * 1) Validates lock, confirmation phrase, and current superadmin clave.
 * 2) Runs non-destructive prechecks, snapshot loading, full backup export, and verified Drive upload.
 * 3) Only after Drive confirms all artifacts, purges KV, drops all D1 user tables/views, and deletes the Worker.
 */
export async function executeBackupAndTeardown(
  env,
  db,
  kv,
  session,
  { confirmText, clave, now = new Date() } = {}
) {
  if (isTeardownInFlight) {
    throw new HttpError(
      409,
      'Ya existe un proceso de respaldo y eliminación en curso',
      'TEARDOWN_IN_PROGRESS'
    );
  }

  isTeardownInFlight = true;
  try {
    const nowDate =
      now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();

    let confirmStr;
    try {
      confirmStr = readScalarString(confirmText, 'confirmText');
    } catch (err) {
      throw attachDestructiveStepFalse(err);
    }

    if (confirmStr !== TEARDOWN_CONFIRMATION_PHRASE) {
      throw new HttpError(
        400,
        `Debes escribir exactamente "${TEARDOWN_CONFIRMATION_PHRASE}" para confirmar`,
        'INVALID_CONFIRMATION_TEXT',
        { destructiveStepReached: false }
      );
    }

    try {
      await verifyCurrentUserClave(db, session, clave);
    } catch (err) {
      throw attachDestructiveStepFalse(err);
    }

    let driveCfg;
    let cfCfg;
    let cfClient;
    let snapshot;
    let dbBackup;
    let folderName;
    let driveResult;

    // --- Non-destructive phase ---
    try {
      if (!db || typeof db.prepare !== 'function') {
        throw new HttpError(500, 'Base de datos D1 no configurada', 'D1_NOT_BOUND');
      }

      driveCfg = getGoogleDriveConfig(env);
      cfCfg = getCloudflareTeardownConfig(env);

      const driveClient = hasDriveClientOverride(env)
        ? env.GOOGLE_DRIVE_CLIENT
        : driveCfg.configured
          ? createGoogleDriveClient(env)
          : null;
      if (!driveClient) {
        throw new HttpError(
          503,
          'Integración de Google Drive no configurada',
          'DRIVE_NOT_CONFIGURED',
          { missing: driveCfg.missing }
        );
      }

      cfClient = hasCloudflareClientOverride(env)
        ? env.CLOUDFLARE_TEARDOWN_CLIENT
        : cfCfg.configured
          ? createCloudflareTeardownClient(env)
          : null;
      if (!cfClient) {
        throw new HttpError(
          503,
          'Integración de desmantelamiento en Cloudflare no configurada',
          'CLOUDFLARE_NOT_CONFIGURED',
          { missing: cfCfg.missing }
        );
      }

      snapshot = await loadSystemSnapshot(env);
      await cfClient.verifyWorkerAccess();

      const actor = {
        userId: session.userId,
        nombre: session.nombre,
        rol: session.rol,
      };
      dbBackup = await exportFullDatabaseBackup(db, kv, {
        workerName: cfCfg.workerName,
        actor,
        now: nowDate,
      });

      const sqlBytes = textEncoder.encode(dbBackup.sqlText);
      const jsonBytes = textEncoder.encode(dbBackup.jsonText);
      const zipBytes = snapshot.zipBytes;

      const manifest = {
        version: 1,
        createdAt: nowDate.toISOString(),
        workerName: cfCfg.workerName,
        targetDriveEmail: driveCfg.targetEmail,
        rootFolderName: driveCfg.rootFolderName,
        actor,
        summary: dbBackup.summary,
        files: [
          {
            name: 'database-backup.sql',
            size: sqlBytes.byteLength,
            sha256: sha256Hex(sqlBytes),
          },
          {
            name: 'database-backup.json',
            size: jsonBytes.byteLength,
            sha256: sha256Hex(jsonBytes),
          },
          {
            name: 'sistema-completo.zip',
            size: zipBytes.byteLength,
            sha256: sha256Hex(zipBytes),
          },
        ],
      };
      const manifestBytes = textEncoder.encode(JSON.stringify(manifest, null, 2));

      folderName = `registro-noc-backup-${formatUtcStamp(nowDate)}`;
      driveResult = await driveClient.uploadAndVerifyBackupBundle({
        folderName,
        files: [
          {
            name: 'database-backup.sql',
            mimeType: 'application/sql; charset=utf-8',
            bytes: sqlBytes,
          },
          {
            name: 'database-backup.json',
            mimeType: 'application/json; charset=utf-8',
            bytes: jsonBytes,
          },
          {
            name: 'sistema-completo.zip',
            mimeType: 'application/zip',
            bytes: zipBytes,
          },
          {
            name: 'backup-manifest.json',
            mimeType: 'application/json; charset=utf-8',
            bytes: manifestBytes,
          },
        ],
      });
    } catch (err) {
      throw attachDestructiveStepFalse(err);
    }

    const backupSummary = {
      targetEmail: driveResult.targetEmail || driveCfg.targetEmail,
      accountEmail: driveResult.accountEmail || driveCfg.targetEmail,
      folderId: driveResult.folderId,
      folderName: driveResult.folderName || folderName,
      folderUrl: driveResult.folderUrl,
      files: driveResult.files,
      dbTablesCount: dbBackup.summary.tableCount,
      dbRowsCount: dbBackup.summary.totalRows,
      kvKeysCount: dbBackup.summary.kvKeyCount,
      snapshotBytes: snapshot.zipBytes.byteLength,
    };

    // --- Destructive phase (only after verified Drive upload) ---
    const partialTeardown = {
      kvDeletedKeys: 0,
      kvRemainingKeys: null,
      d1DroppedTables: 0,
      workerDeleted: false,
    };
    let failedStep = '';

    try {
      failedStep = 'kv_purge';
      if (kv) {
        const kvRes = await purgeAllKvKeys(kv);
        partialTeardown.kvDeletedKeys = kvRes.deletedCount;
        partialTeardown.kvRemainingKeys = kvRes.remainingCount;
        if (kvRes.remainingCount > 0) {
          throw new HttpError(
            500,
            'No se pudieron eliminar todas las claves de KV',
            'KV_PURGE_INCOMPLETE'
          );
        }
      }

      failedStep = 'd1_drop';
      const d1Res = await dropAllUserTables(db);
      partialTeardown.d1DroppedTables = d1Res.droppedCount;

      failedStep = 'worker_delete';
      await cfClient.deleteDeployedWorker();
      partialTeardown.workerDeleted = true;
    } catch (err) {
      throw new HttpError(
        500,
        'El respaldo se verificó en Google Drive, pero falló un paso de eliminación',
        'TEARDOWN_PARTIAL_FAILURE',
        {
          destructiveStepReached: true,
          failedStep,
          backup: backupSummary,
          partialTeardown,
          errorMessage: err instanceof Error ? err.message : String(err),
        }
      );
    }

    return {
      backup: backupSummary,
      teardown: {
        kvDeletedKeys: partialTeardown.kvDeletedKeys,
        d1DroppedTables: partialTeardown.d1DroppedTables,
        workerDeleted: true,
        workerName: cfCfg.workerName,
        completedAt: new Date().toISOString(),
      },
    };
  } finally {
    isTeardownInFlight = false;
  }
}
