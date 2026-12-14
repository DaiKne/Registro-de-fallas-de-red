import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import { cloudflare } from '@cloudflare/vite-plugin';

function nocStaticCompatibilityPlugin() {
  return {
    name: 'noc-static-compatibility',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        return html
          .replace(/(href="css\/[^"?]+\.css)\?v=\d+"/g, '$1"')
          .replace(/(src="js\/main\.js)\?v=\d+"/g, '$1"');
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
    },
  };
}

export default defineConfig({
  plugins: [nocStaticCompatibilityPlugin(), cloudflare()],
});
