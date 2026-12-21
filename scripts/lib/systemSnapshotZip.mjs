import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';

export const SYSTEM_SNAPSHOT_ASSET_PATH = '/_internal/system-snapshot.zip';
export const SYSTEM_SNAPSHOT_META_PATH = '/_internal/system-snapshot.json';

const BLOCKED_DIR_SEGMENTS = new Set([
  '.git',
  'node_modules',
  'dist',
  '.cloudflare',
  '.superpowers',
]);

const BLOCKED_EXACT_PATHS = new Set([
  'api/config.local.php',
  'migrations/9999_imported_history.sql',
]);

const BLOCKED_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx'];

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosDateTime(date) {
  const year = Math.max(1980, Math.min(2107, date.getUTCFullYear()));
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);
  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

function normalizeRelativePosixPath(inputPath) {
  const raw = String(inputPath ?? '').replace(/\\/g, '/');
  if (!raw || raw.split('/').includes('..')) {
    return '';
  }

  let normalized = path.posix.normalize(raw);
  while (normalized.startsWith('./') || normalized.startsWith('/')) {
    normalized = normalized.startsWith('./') ? normalized.slice(2) : normalized.slice(1);
  }
  if (normalized === '.' || normalized === '..') {
    return '';
  }
  return normalized;
}

/**
 * Determines whether a repository-relative path should be included in the system snapshot ZIP.
 *
 * @param {string} relativePosixPath
 * @returns {boolean}
 */
export function shouldIncludeSnapshotPath(relativePosixPath) {
  const normalized = normalizeRelativePosixPath(relativePosixPath);
  if (!normalized || normalized.endsWith('/')) {
    return false;
  }

  const lowerNormalized = normalized.toLowerCase();
  if (lowerNormalized === '_internal' || lowerNormalized.startsWith('_internal/')) {
    return false;
  }

  const segments = lowerNormalized.split('/').filter(Boolean);
  if (segments.length === 0) {
    return false;
  }

  if (segments.some((segment) => BLOCKED_DIR_SEGMENTS.has(segment))) {
    return false;
  }

  if (BLOCKED_EXACT_PATHS.has(lowerNormalized)) {
    return false;
  }

  const lowerBase = segments[segments.length - 1];
  if (
    lowerBase === '.dev.vars' ||
    lowerBase.startsWith('.dev.vars.') ||
    lowerBase === '.env' ||
    lowerBase.startsWith('.env.')
  ) {
    return false;
  }

  if (/^api\/data\/.*\.(json|lock)$/.test(lowerNormalized)) {
    return false;
  }

  if (BLOCKED_EXTENSIONS.some((ext) => lowerBase.endsWith(ext))) {
    return false;
  }

  return true;
}

function collectFiles(rootDir) {
  const files = [];

  function walk(currentDir, relativeDir) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }

      const relPosix = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      const lowerRelPosix = relPosix.toLowerCase();
      const fullPath = path.join(currentDir, entry.name);

      if (entry.isDirectory()) {
        if (
          BLOCKED_DIR_SEGMENTS.has(entry.name.toLowerCase()) ||
          lowerRelPosix === '_internal' ||
          lowerRelPosix.startsWith('_internal/')
        ) {
          continue;
        }
        walk(fullPath, relPosix);
        continue;
      }

      if (entry.isFile() && shouldIncludeSnapshotPath(relPosix)) {
        files.push(relPosix);
      }
    }
  }

  walk(rootDir, '');
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return files;
}

/**
 * Packages the eligible repository files into a deterministic ZIP archive.
 *
 * @param {string} rootDir
 * @param {{ now?: Date }} [options]
 * @returns {{
 *   zipBytes: Uint8Array,
 *   metadata: {
 *     generatedAt: string,
 *     fileCount: number,
 *     uncompressedBytes: number,
 *     compressedBytes: number,
 *     sha256: string,
 *     files: string[]
 *   }
 * }}
 */
export function buildSystemSnapshotZip(rootDir, options = {}) {
  const safeNow =
    options?.now instanceof Date && !Number.isNaN(options.now.getTime())
      ? options.now
      : new Date();
  const { dosTime, dosDate } = toDosDateTime(safeNow);
  const files = collectFiles(rootDir);

  const localChunks = [];
  const centralChunks = [];
  let offset = 0;
  let uncompressedBytes = 0;

  for (const relPosix of files) {
    const fullPath = path.join(rootDir, ...relPosix.split('/'));
    const rawBuf = fs.readFileSync(fullPath);
    uncompressedBytes += rawBuf.length;

    const nameBuf = Buffer.from(relPosix, 'utf8');
    const crc = crc32(rawBuf);
    const deflated = deflateRawSync(rawBuf, { level: 6 });
    const useDeflate = deflated.length < rawBuf.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflated : rawBuf;

    const localHeader = Buffer.allocUnsafe(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.allocUnsafe(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localChunks.push(localHeader, nameBuf, payload);
    centralChunks.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirOffset = offset;
  let centralDirSize = 0;
  for (const chunk of centralChunks) {
    centralDirSize += chunk.length;
  }

  const eocd = Buffer.allocUnsafe(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirSize, 12);
  eocd.writeUInt32LE(centralDirOffset, 16);
  eocd.writeUInt16LE(0, 20);

  const finalBuffer = Buffer.concat([...localChunks, ...centralChunks, eocd]);
  const zipBytes = new Uint8Array(
    finalBuffer.buffer,
    finalBuffer.byteOffset,
    finalBuffer.byteLength
  );
  const sha256 = createHash('sha256').update(zipBytes).digest('hex');

  return {
    zipBytes,
    metadata: {
      generatedAt: safeNow.toISOString(),
      fileCount: files.length,
      uncompressedBytes,
      compressedBytes: zipBytes.byteLength,
      sha256,
      files,
    },
  };
}
