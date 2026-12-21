import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { crc32, inflateRawSync } from 'node:zlib';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import worker from '../worker/index.js';
import {
  SYSTEM_SNAPSHOT_ASSET_PATH,
  SYSTEM_SNAPSHOT_META_PATH,
  buildSystemSnapshotZip,
  shouldIncludeSnapshotPath,
} from '../scripts/lib/systemSnapshotZip.mjs';

function parseZipEntries(zipBytes) {
  const buf = Buffer.from(zipBytes);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  assert.notEqual(eocdOffset, -1, 'ZIP EOCD signature 0x06054b50 must be present');

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const centralDirSize = buf.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = buf.readUInt32LE(eocdOffset + 16);
  assert.equal(centralDirOffset + centralDirSize, eocdOffset);

  const extracted = new Map();
  let cursor = centralDirOffset;
  for (let idx = 0; idx < totalEntries; idx += 1) {
    assert.equal(buf.readUInt32LE(cursor), 0x02014b50, 'Central directory signature');
    const method = buf.readUInt16LE(cursor + 10);
    const centralCrc = buf.readUInt32LE(cursor + 16);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLength = buf.readUInt16LE(cursor + 28);
    const extraLength = buf.readUInt16LE(cursor + 30);
    const commentLength = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);
    const fileName = buf.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');

    assert.equal(buf.readUInt32LE(localHeaderOffset), 0x04034b50, 'Local header signature');
    const localFlag = buf.readUInt16LE(localHeaderOffset + 6);
    assert.equal(localFlag & 0x0800, 0x0800, 'UTF-8 bit 0x0800 must be set');
    const localMethod = buf.readUInt16LE(localHeaderOffset + 8);
    const localCrc = buf.readUInt32LE(localHeaderOffset + 14);
    const localCompressedSize = buf.readUInt32LE(localHeaderOffset + 18);
    const localUncompressedSize = buf.readUInt32LE(localHeaderOffset + 22);
    const localNameLength = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLength = buf.readUInt16LE(localHeaderOffset + 28);
    const localFileName = buf
      .subarray(localHeaderOffset + 30, localHeaderOffset + 30 + localNameLength)
      .toString('utf8');

    assert.equal(localMethod, method, `Method mismatch for ${fileName}`);
    assert.equal(localCrc, centralCrc, `CRC-32 header mismatch for ${fileName}`);
    assert.equal(localCompressedSize, compressedSize, `Compressed size mismatch for ${fileName}`);
    assert.equal(localUncompressedSize, uncompressedSize, `Uncompressed size mismatch for ${fileName}`);
    assert.equal(localFileName, fileName, `File name mismatch for ${fileName}`);

    const dataStart = localHeaderOffset + 30 + localNameLength + localExtraLength;
    const compressedSlice = buf.subarray(dataStart, dataStart + compressedSize);

    let contentBuf;
    if (method === 8) {
      contentBuf = inflateRawSync(compressedSlice);
    } else if (method === 0) {
      contentBuf = compressedSlice;
    } else {
      assert.fail(`Unsupported compression method: ${method}`);
    }

    assert.equal(contentBuf.length, uncompressedSize);
    assert.equal(crc32(contentBuf) >>> 0, localCrc, `CRC-32 content mismatch for ${fileName}`);
    extracted.set(fileName, {
      method,
      content: contentBuf,
    });

    cursor += 46 + nameLength + extraLength + commentLength;
  }

  return extracted;
}

describe('systemSnapshotZip and /_internal isolation', () => {
  it('excludes sensitive paths and normalizes Windows/leading separators', () => {
    assert.equal(SYSTEM_SNAPSHOT_ASSET_PATH, '/_internal/system-snapshot.zip');
    assert.equal(SYSTEM_SNAPSHOT_META_PATH, '/_internal/system-snapshot.json');

    const excluded = [
      '.git/HEAD',
      'node_modules/vite/index.js',
      'dist/index.html',
      '.cloudflare/wrangler.json',
      '.superpowers/sdd/plan.md',
      '.dev.vars',
      './.dev.vars',
      '.dev.vars.production',
      '.env',
      '.env.local',
      '.env.smartolt-agent',
      '/api/config.local.php',
      '\\api\\config.local.php',
      'migrations/9999_imported_history.sql',
      'api/data/cierres.json',
      'api/data/cierres.lock',
      'certs/server.pem',
      'keys/private.key',
      'certs/bundle.p12',
      'certs/legacy.pfx',
      '_internal/system-snapshot.zip',
      '/_internal/system-snapshot.json',
      '../secret.txt',
      '..\\outside\\file.js',
      'api/./config.local.php',
      'api//config.local.php',
      'migrations/./9999_imported_history.sql',
      'a/../_internal/system-snapshot.zip',
      '.ENV',
      'API/config.local.php',
      '_INTERNAL/foo',
      '.GIT/config',
    ];
    for (const p of excluded) {
      assert.equal(shouldIncludeSnapshotPath(p), false, `Expected ${p} to be excluded`);
    }

    const included = [
      'worker/index.js',
      '\\worker\\index.js',
      './migrations/0001_initial_schema.sql',
      '/api/config.example.php',
      'api/data/.htaccess',
      'scripts/smartolt-agent.env.example',
      'index.html',
    ];
    for (const p of included) {
      assert.equal(shouldIncludeSnapshotPath(p), true, `Expected ${p} to be included`);
    }
  });

  it('builds a valid DEFLATE ZIP in a temp directory, verifies sha256, and excludes sensitive files', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'registro-noc-zip-'));
    try {
      const writeFile = (relPath, content) => {
        const full = path.join(tmpDir, relPath);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content, 'utf8');
      };

      const bigWorkerContent = `${'// worker code line for compression\n'.repeat(80)}export default {};\n`;
      const migrationContent = 'CREATE TABLE IF NOT EXISTS test (id INTEGER PRIMARY KEY);\n';
      const exampleConfigContent = '<?php return ["db" => "example"];\n';

      writeFile('worker/index.js', bigWorkerContent);
      writeFile('migrations/0001_initial_schema.sql', migrationContent);
      writeFile('api/config.example.php', exampleConfigContent);
      writeFile('empty.txt', '');

      // Sensitive / ignored files that must NOT enter the ZIP
      writeFile('.dev.vars', 'SECRET=123');
      writeFile('.env.production', 'TOKEN=abc');
      writeFile('api/config.local.php', '<?php return ["pass" => "secret"];');
      writeFile('node_modules/pkg/index.js', 'module.exports = 1;');
      writeFile('.git/config', '[core]');
      writeFile('api/data/cierres.json', '{}');
      writeFile('certs/key.pem', 'PRIVATE KEY');
      writeFile('_internal/system-snapshot.zip', 'old');

      const fixedNow = new Date('2026-12-20T19:45:00.000Z');
      const { zipBytes, metadata } = buildSystemSnapshotZip(tmpDir, { now: fixedNow });

      assert.ok(zipBytes instanceof Uint8Array);
      const expectedSha256 = createHash('sha256').update(zipBytes).digest('hex');

      assert.equal(metadata.generatedAt, '2026-12-20T19:45:00.000Z');
      assert.equal(metadata.sha256, expectedSha256);
      assert.equal(metadata.compressedBytes, zipBytes.byteLength);
      assert.deepEqual(metadata.files, [
        'api/config.example.php',
        'empty.txt',
        'migrations/0001_initial_schema.sql',
        'worker/index.js',
      ]);
      assert.equal(metadata.fileCount, 4);
      assert.equal(
        metadata.uncompressedBytes,
        Buffer.byteLength(bigWorkerContent) +
          Buffer.byteLength(migrationContent) +
          Buffer.byteLength(exampleConfigContent)
      );

      const entries = parseZipEntries(zipBytes);
      assert.deepEqual(Array.from(entries.keys()), metadata.files);
      assert.equal(entries.get('worker/index.js').method, 8);
      assert.equal(entries.get('worker/index.js').content.toString('utf8'), bigWorkerContent);
      assert.equal(entries.get('migrations/0001_initial_schema.sql').content.toString('utf8'), migrationContent);
      assert.equal(entries.get('api/config.example.php').content.toString('utf8'), exampleConfigContent);
      assert.equal(entries.get('empty.txt').method, 0);
      assert.equal(entries.get('empty.txt').content.toString('utf8'), '');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('blocks /_internal routes with HTTP 404 in worker.fetch without invoking env.ASSETS.fetch', async () => {
    const assetCalls = [];
    const env = {
      ASSETS: {
        async fetch(req) {
          assetCalls.push(new URL(req.url).pathname);
          return new Response('should-not-leak', { status: 200 });
        },
      },
    };

    for (const targetPath of [
      '/_internal/system-snapshot.zip',
      '/_internal/system-snapshot.json',
      '/_internal',
      '//_internal/system-snapshot.zip',
      '/%5finternal/system-snapshot.zip',
      '/_internal%2fsystem-snapshot.json',
      '/_INTERNAL/system-snapshot.zip',
      '/_internal%2Fsystem-snapshot.zip',
    ]) {
      const res = await worker.fetch(
        new Request(`https://registro-noc.workers.dev${targetPath}`, { method: 'GET' }),
        env
      );
      assert.equal(res.status, 404, `Expected 404 for ${targetPath}`);
    }

    assert.deepEqual(assetCalls, []);
  });
});
