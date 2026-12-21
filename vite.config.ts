import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import { cloudflare } from '@cloudflare/vite-plugin';
import {
  SYSTEM_SNAPSHOT_ASSET_PATH,
  SYSTEM_SNAPSHOT_META_PATH,
  buildSystemSnapshotZip,
} from './scripts/lib/systemSnapshotZip.mjs';

function nocStaticCompatibilityPlugin() {
  return {
    name: 'noc-static-compatibility',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        return html
          .replace(/(href="\/?css\/[^"?]+\.css)\?v=\d+"/g, '$1"')
          .replace(/(src="\/?js\/(?:main|tecnicos)\.js)\?v=\d+"/g, '$1"');
      },
    },
    generateBundle() {
      if (this.environment?.name && this.environment.name !== 'client') {
        return;
      }
      const versionScriptPath = path.resolve(process.cwd(), 'js', 'version.js');
      if (fs.existsSync(versionScriptPath)) {
        this.emitFile({
          type: 'asset',
          fileName: 'js/version.js',
          source: fs.readFileSync(versionScriptPath, 'utf8'),
        });
      }
      const soundPath = path.resolve(process.cwd(), 'audio', 'noc-notification.mp3');
      if (fs.existsSync(soundPath)) {
        this.emitFile({
          type: 'asset',
          fileName: 'audio/noc-notification.mp3',
          source: fs.readFileSync(soundPath),
        });
      }
      const swPath = path.resolve(process.cwd(), 'sw.js');
      if (fs.existsSync(swPath)) {
        this.emitFile({
          type: 'asset',
          fileName: 'sw.js',
          source: fs.readFileSync(swPath, 'utf8'),
        });
      }
      const manifestPath = path.resolve(process.cwd(), 'manifest.webmanifest');
      if (fs.existsSync(manifestPath)) {
        this.emitFile({
          type: 'asset',
          fileName: 'manifest.webmanifest',
          source: fs.readFileSync(manifestPath, 'utf8'),
        });
      }
      const tecnicosManifestPath = path.resolve(process.cwd(), 'manifest-tecnicos.webmanifest');
      if (fs.existsSync(tecnicosManifestPath)) {
        this.emitFile({
          type: 'asset',
          fileName: 'manifest-tecnicos.webmanifest',
          source: fs.readFileSync(tecnicosManifestPath, 'utf8'),
        });
      }
      const iconFiles = [
        'icons/favicon-32.png',
        'icons/icon-192.png',
        'icons/icon-512.png',
        'icons/apple-touch-icon.png',
        'icons/badge-96.png',
      ];
      for (const relPath of iconFiles) {
        const iconPath = path.resolve(process.cwd(), relPath);
        if (fs.existsSync(iconPath)) {
          this.emitFile({
            type: 'asset',
            fileName: relPath,
            source: fs.readFileSync(iconPath),
          });
        }
      }

      const { zipBytes, metadata } = buildSystemSnapshotZip(process.cwd());
      this.emitFile({
        type: 'asset',
        fileName: SYSTEM_SNAPSHOT_ASSET_PATH.slice(1),
        source: zipBytes,
      });
      this.emitFile({
        type: 'asset',
        fileName: SYSTEM_SNAPSHOT_META_PATH.slice(1),
        source: JSON.stringify(metadata, null, 2),
      });
    },
  };
}

function nocStaticManifestRestorePlugin() {
  return {
    name: 'noc-static-manifest-restore',
    enforce: 'post',
    generateBundle(_options, bundle) {
      if (this.environment?.name && this.environment.name !== 'client') {
        return;
      }
      for (const [fileName, item] of Object.entries(bundle)) {
        if (fileName.endsWith('.html') && item?.type === 'asset' && typeof item.source === 'string') {
          item.source = item.source
            .replace(/href="[^"]*manifest-tecnicos[^"]*\.webmanifest"/g, 'href="manifest-tecnicos.webmanifest"')
            .replace(/href="[^"]*manifest(?![^"]*tecnicos)[^"]*\.webmanifest"/g, 'href="manifest.webmanifest"');
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [nocStaticCompatibilityPlugin(), nocStaticManifestRestorePlugin(), cloudflare()],
  environments: {
    client: {
      build: {
        rollupOptions: {
          input: {
            main: path.resolve(process.cwd(), 'index.html'),
            tecnicos: path.resolve(process.cwd(), 'tecnicos.html'),
          },
        },
      },
    },
  },
});
