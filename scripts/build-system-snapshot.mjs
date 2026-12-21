import fs from 'node:fs';
import path from 'node:path';
import { buildSystemSnapshotZip } from './lib/systemSnapshotZip.mjs';

const outputArg = process.argv[2] || '.cloudflare/system-snapshot.zip';
const outputPath = path.resolve(process.cwd(), outputArg);
const { zipBytes, metadata } = buildSystemSnapshotZip(process.cwd());

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, zipBytes);

console.log(
  JSON.stringify(
    {
      fileCount: metadata.fileCount,
      uncompressedBytes: metadata.uncompressedBytes,
      compressedBytes: metadata.compressedBytes,
      sha256: metadata.sha256,
      outputPath,
    },
    null,
    2
  )
);
