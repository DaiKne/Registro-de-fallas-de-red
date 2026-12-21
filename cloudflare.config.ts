import { bindings, defineConfig, triggers } from 'cf/config';
import * as entrypoint from './worker/index.js' with { type: 'cf-worker' };

const LOCAL_DEV_D1_ID = '11111111-1111-4111-8111-111111111111';

export default defineConfig(({ mode }) => {
  const prodDatabaseId = process.env.CLOUDFLARE_D1_ID?.trim();
  const databaseId = prodDatabaseId || (mode === 'development' ? LOCAL_DEV_D1_ID : undefined);
  const kvNamespaceId = process.env.CLOUDFLARE_CIERRES_KV_ID?.trim();

  return {
    worker: {
      name: 'registro-noc',
      compatibilityDate: '2026-12-11',
      compatibilityFlags: ['nodejs_compat'],
      entrypoint,
      triggers: [triggers.scheduled({ schedule: '*/1 * * * *' })],
      assets: {
        runWorkerFirst: ['/api/*', '/_internal/*'],
      },
      env: {
        ASSETS: bindings.assets(),
        DB: bindings.d1({
          name: 'registro-noc-db',
          ...(databaseId ? { id: databaseId } : {}),
        }),
        CIERRES_KV: bindings.kv({
          ...(kvNamespaceId ? { id: kvNamespaceId } : {}),
        }),
        CORS_ALLOWED_ORIGINS: bindings.text('*'),
        SAE_BASE_URL: bindings.text('https://fibextelecom.saeplus.com'),
        SAE_EMPRESA: bindings.text('wave'),
        SAE_USER: bindings.secret(),
        SAE_PASSWORD: bindings.secret(),
        ADMINOLT_BASE_URL: bindings.text('https://wave.adminolt.com'),
        ADMINOLT_USER: bindings.secret(),
        ADMINOLT_PASSWORD: bindings.secret(),
        VAPID_PUBLIC_KEY: bindings.secret(),
        VAPID_PRIVATE_KEY: bindings.secret(),
        VAPID_SUBJECT: bindings.text('https://registro-noc.workers.dev'),
        SMARTOLT_INGEST_TOKEN: bindings.secret(),
        SMARTOLT_STALE_AFTER_SECONDS: bindings.text('180'),
        AUTH_TOKEN_SECRET: bindings.secret(),
        // Secretos opcionales para respaldo/desmantelamiento en Google Drive (Gestión → Sistema).
        // Se configuran en Cloudflare vía `cf workers secrets update --worker registro-noc --type secret_text <NAME>`
        // cuando se desee habilitar esa función; mientras falten, el endpoint reporta `ready: false`.
        // GOOGLE_DRIVE_CLIENT_ID: bindings.secret(),
        // GOOGLE_DRIVE_CLIENT_SECRET: bindings.secret(),
        // GOOGLE_DRIVE_REFRESH_TOKEN: bindings.secret(),
        // GOOGLE_DRIVE_FOLDER_ID: bindings.secret(),
        GOOGLE_DRIVE_TARGET_EMAIL: bindings.text('indriagodiego6@gmail.com'),
        GOOGLE_DRIVE_ROOT_FOLDER_NAME: bindings.text('Respaldos Registro-NOC'),
        // CLOUDFLARE_API_TOKEN: bindings.secret(),
        // CLOUDFLARE_ACCOUNT_ID: bindings.secret(),
        CLOUDFLARE_WORKER_NAME: bindings.text('registro-noc'),
      },
      observability: {
        enabled: true,
        logs: {
          enabled: true,
          headSamplingRate: 1,
        },
        traces: {
          enabled: true,
          headSamplingRate: 0.05,
        },
      },
    },
  };
});
