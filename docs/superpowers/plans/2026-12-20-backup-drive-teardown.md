# Respaldo Total en Google Drive y Eliminación de Despliegue (Superadmin) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Regla del proyecto:** Omitir todos los pasos de Git (`git add`, `git commit`, ramas o worktrees) conforme a `.agents/rules/no-git-actions.md`.
> **Restricción del usuario:** No subir ni desplegar nada aún a Cloudflare (`cf deploy` y `wrangler secret put` remotos quedan diferidos hasta que el usuario lo autorice).

**Goal:** Añadir en la sección **Gestión** (sub-pestaña exclusiva de `superadmin`) un botón de zona de peligro con doble confirmación (frase exacta + reingreso de clave de superadmin) que genere un respaldo completo de D1 (SQL + JSON), `CIERRES_KV` y el código fuente completo del proyecto (`.zip` empaquetado en build sin secretos), lo suba y verifique en Google Drive vía OAuth2 Refresh Token, y solo tras confirmar integridad elimine las claves de KV, todas las tablas de D1 y el Worker desplegado vía API de Cloudflare.

**Architecture:** En tiempo de compilación (`cf build` / Vite), un módulo empaquetador genera `_internal/system-snapshot.zip` y `_internal/system-snapshot.json` (excluyendo secretos, `.git` y `node_modules`) como assets internos bloqueados al acceso público mediante `runWorkerFirst: ['/api/*', '/_internal/*']` y un guard `404` en `worker/index.js`. En runtime, `worker/systemTeardownService.js` coordina un pipeline estrictamente fail-safe: validación de rol `superadmin` + frase exacta + clave del usuario activo → pre-flight de credenciales (Drive + Cloudflare + snapshot) → volcado completo de D1/KV (`worker/systemBackupRepository.js`) → subida y verificación MD5/tamaño en Google Drive (`worker/googleDriveClient.js`) → purga de KV, `DROP TABLE` de tablas de usuario en D1 y `DELETE` del Worker en Cloudflare (`worker/cloudflareTeardownClient.js`). El frontend añade `js/ui/sistemaGestion.js` como pestaña `Sistema` en `#pGestion` con modal de confirmación `#systemTeardownModal` y pantalla final persistente con enlace directo a la carpeta creada en Google Drive.

**Tech Stack:** Vanilla JS (ES Modules), Cloudflare Workers + D1 (SQLite) + KV, Google Drive REST API v3 (OAuth2 Refresh Token, multipart + resumable upload), Cloudflare REST API v4, Vite / `cf build`, Node.js built-in test runner (`node --test`).

**Spec:** Requisitos acordados con el usuario en conversación:
- Drive: Google Drive automático con OAuth2 Refresh Token en secretos del servidor (compatible con Gmail personal y Workspace), enviando exclusivamente a la cuenta `indriagodiego6@gmail.com` (carpeta raíz `Respaldos Registro-NOC` automática o `GOOGLE_DRIVE_FOLDER_ID` opcional si se fija explícitamente).
- Alcance de eliminación: Desmantelamiento total en Cloudflare tras verificar subida en Drive (eliminar claves de KV, eliminar tablas/datos de D1 y eliminar el Worker desplegado vía Cloudflare REST API).
- Contenido del respaldo: Volcado completo de D1 (`.sql` + `.json`) + `CIERRES_KV` + ZIP del código fuente completo del proyecto empaquetado en build (excluyendo secretos, `.git` y `node_modules`) + `backup-manifest.json`.
- Acceso y confirmación: Exclusivo de `superadmin` en una nueva sub-pestaña de **Gestión** ("Sistema"), exigiendo frase exacta `ELIMINAR TODO REGISTRO-NOC` + reingreso de clave del `superadmin` autenticado.

## Global Constraints

- Prohibido ejecutar cualquier comando de Git (`.agents/rules/no-git-actions.md`).
- Prohibido ejecutar `cf deploy`, `wrangler secret put` remoto o cualquier acción que suba o altere recursos en Cloudflare.
- En Windows PowerShell usar `node --test` y `.\node_modules\.bin\cf.cmd build` (no `npm` ni `cf` sin `.cmd`, porque `npm.ps1` está bloqueado por política de ejecución).
- Nunca incluir secretos (`.dev.vars`, `.env*`, `api/config.local.php`, `*.pem`, `*.key`, `*.p12`, ni valores de `env`) dentro del ZIP del sistema ni en respuestas HTTP.
- Nunca ejecutar ninguna acción destructiva (KV, D1 ni Worker) si falla cualquier paso previo de lectura, volcado, subida o verificación MD5/tamaño en Google Drive.
- Mantener intacto el aislamiento estático de `/tecnicos` auditado por `tests/tecnicos-portal.test.js`.
- Todos los textos visibles al usuario en español, escapando contenido dinámico con `escapeHtml`.
- Al finalizar los cambios de frontend, incrementar `APP_VERSION` (`76` → `77`) en todos los puntos de cache-busting y validar `node --test tests/*.test.js` + `.\node_modules\.bin\cf.cmd build`.

## Review Focus

1. **Fallo antes de la fase destructiva (OAuth2 inválido, error de Drive, MD5/tamaño distinto o snapshot faltante):** Cualquier error antes de verificar los 4 archivos en Drive debe abortar con `destructiveStepReached: false` y dejar intactas las claves KV, las tablas D1 y el Worker (0 llamadas destructivas). → Cubierto en Task 3 y Task 5.
2. **Exposición pública del código fuente o filtración de credenciales en el ZIP:** Una petición HTTP externa a `GET /_internal/system-snapshot.zip` o `/_internal/system-snapshot.json` debe responder siempre `404`, y el ZIP generado debe excluir `.dev.vars`, `.env*`, `api/config.local.php`, `.git`, `node_modules`, `dist`, `.cloudflare`, `.superpowers`, `api/data/*.json` y `*.pem`/`*.key`/`*.p12`. → Cubierto en Task 1 y Task 5.
3. **Escalada de privilegios, clave ajena o doble ejecución concurrente:** `admin`, `analista` y `tecnico` reciben `403 FORBIDDEN_ROLE`; un `superadmin` que ingrese una frase con texto/mayúsculas distintas recibe `400 INVALID_CONFIRMATION_TEXT`; si ingresa la clave válida de *otro* usuario (o incorrecta) recibe `403 INVALID_SUPERADMIN_CLAVE`; dos peticiones simultáneas devuelven `409 TEARDOWN_IN_PROGRESS` en la segunda. → Cubierto en Task 5 y Task 7.
4. **Claves foráneas activas (`PRAGMA foreign_keys = ON`) y tablas internas de SQLite/D1 (`sqlite_*`, `_cf_*`):** El volcado y el borrado deben ignorar `sqlite_%` y `_cf_%`, eliminar todas las tablas de usuario en múltiples pasadas sin fallar por restricciones FK, y generar un `database-backup.sql` con escape correcto de comillas, saltos de línea, `NULL` y blobs que pueda re-ejecutarse limpiamente sobre una base SQLite vacía. → Cubierto en Task 2.
5. **Subidas >4 MiB a Google Drive y pantalla post-desmantelamiento en UI:** El cliente de Drive debe cambiar automáticamente a `uploadType=resumable` para archivos >4 MiB; al recibir `200 OK` del teardown en el navegador, la UI debe detener todos los pollers/timers y limpiar la sesión local **manteniendo visible** la tarjeta de resultado con el enlace a Google Drive (sin redirigir a la pantalla de login de un Worker ya eliminado). → Cubierto en Task 3 y Task 7.

---

## File Structure

- **Create:** `scripts/lib/systemSnapshotZip.mjs` — Generador ZIP DEFLATE (usando `node:zlib` y `node:crypto`) del repositorio excluyendo secretos y artefactos locales, con metadatos y SHA-256.
- **Create:** `scripts/build-system-snapshot.mjs` — Script CLI local para probar/generar el snapshot del sistema sin tocar Cloudflare.
- **Modify:** `vite.config.ts` — Emitir `_internal/system-snapshot.zip` y `_internal/system-snapshot.json` en `generateBundle()` del entorno `client`.
- **Modify:** `cloudflare.config.ts` — Añadir `/_internal/*` a `assets.runWorkerFirst` y declarar los secretos/variables de Google Drive y Cloudflare API.
- **Modify:** `worker/index.js` — Bloquear con `404` cualquier petición HTTP directa a `/_internal` o `/_internal/*`.
- **Modify:** `package.json` — Añadir script `"snapshot:build": "node scripts/build-system-snapshot.mjs"`.
- **Create:** `worker/systemBackupRepository.js` — Inventario, exportación completa de D1 (SQL restaurable + JSON) y `CIERRES_KV`, purga paginada de KV y borrado ordenado multi-pasada de tablas de usuario en D1.
- **Modify:** `tests/helpers/d1Mock.js` — Añadir soporte `list({ cursor, limit, prefix })` en `createKvMock`.
- **Create:** `worker/googleDriveClient.js` — Cliente OAuth2 Refresh Token para Google Drive API v3 (crear carpeta, subida multipart/resumable y verificación obligatoria de tamaño + MD5).
- **Create:** `worker/cloudflareTeardownClient.js` — Cliente Cloudflare REST API v4 para pre-flight (`GET` del script) y eliminación definitiva del Worker (`DELETE ...?force=true`).
- **Modify:** `worker/authRepository.js` — Añadir `verifyCurrentUserClave(db, session, clave)` validando `session.userId` activo y comparación en tiempo constante (`timingSafeEqual`).
- **Create:** `worker/systemTeardownService.js` — Orquestador fail-safe (`getTeardownStatus`, `executeBackupAndTeardown`, `TEARDOWN_CONFIRMATION_PHRASE`) con lock anti-reentrada.
- **Modify:** `worker/router.js` — Registrar `GET /system/teardown/status` y `POST /system/backup-and-destroy` exclusivos de `superadmin`.
- **Modify:** `js/services/api.js` — Añadir `fetchSystemTeardownStatus` y `executeSystemBackupAndDestroy`.
- **Create:** `js/ui/sistemaGestion.js` — Sub-pestaña **Sistema** (checklist de pre-requisitos, tarjeta de zona de peligro, modal `#systemTeardownModal` de doble confirmación y pantalla final post-eliminación con enlace a Drive).
- **Modify:** `index.html` — Añadir botón `data-g-tab="sistema" data-superadmin-only="true"` en `#gTabs` y modal `#systemTeardownModal`.
- **Modify:** `css/components.css` — Estilos de zona de peligro, checklist de pre-requisitos, bloque de frase de confirmación y pantalla de resultado final (modo claro y oscuro).
- **Modify:** `js/ui/gestionView.js` — Registrar tab `sistema` en `SUPERADMIN_ONLY_TABS`, ocultar/restaurar `.gestion-search-bar` y delegar render/carga a `sistemaGestion.js`.
- **Modify:** `js/main.js` — Inicializar `initSistemaGestion` con `onSystemDestroyed` (detener polling/timers y limpiar sesión sin abrir `showAuthGate`) y precargar estado al entrar a Gestión como `superadmin`.
- **Modify:** `docs/CLOUDFLARE_DEPLOY.md` — Documentar configuración de secretos de Google Drive OAuth2 y `CLOUDFLARE_API_TOKEN` para cuando el usuario decida desplegar.
- **Modify (cache-busting):** `js/config.js`, `js/version.js`, `index.html`, `tecnicos.html` (bump `76` → `77`) y pruebas de versión existentes.
- **Create Tests:** `tests/system-snapshot-zip.test.js`, `tests/worker-system-backup.test.js`, `tests/worker-google-drive.test.js`, `tests/worker-cloudflare-teardown.test.js`, `tests/worker-system-teardown-router.test.js`, `tests/sistema-gestion.test.js`.

---

### Task 1: Empaquetador ZIP del sistema completo en build + aislamiento `/_internal/*`

**Files:**
- Create: `scripts/lib/systemSnapshotZip.mjs`
- Create: `scripts/build-system-snapshot.mjs`
- Create: `tests/system-snapshot-zip.test.js`
- Modify: `vite.config.ts:17-80`
- Modify: `cloudflare.config.ts:18-45`
- Modify: `worker/index.js:12-40`
- Modify: `package.json:5-16`

**Interfaces:**
- Consumes: `node:fs`, `node:path`, `node:zlib` (`deflateRawSync`), `node:crypto` (`createHash`).
- Produces:
  - `SYSTEM_SNAPSHOT_ASSET_PATH = '/_internal/system-snapshot.zip'`
  - `SYSTEM_SNAPSHOT_META_PATH = '/_internal/system-snapshot.json'`
  - `shouldIncludeSnapshotPath(relativePosixPath: string) -> boolean`
  - `buildSystemSnapshotZip(rootDir: string, options?: { now?: Date }) -> { zipBytes: Uint8Array, metadata: { generatedAt: string, fileCount: number, uncompressedBytes: number, compressedBytes: number, sha256: string, files: string[] } }`
  - Bindings en `cloudflare.config.ts`: `GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET`, `GOOGLE_DRIVE_REFRESH_TOKEN`, `GOOGLE_DRIVE_FOLDER_ID` (opcional, todos `bindings.secret()`), `GOOGLE_DRIVE_TARGET_EMAIL` (`bindings.text('indriagodiego6@gmail.com')`), `GOOGLE_DRIVE_ROOT_FOLDER_NAME` (`bindings.text('Respaldos Registro-NOC')`), `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` (`bindings.secret()`), `CLOUDFLARE_WORKER_NAME` (`bindings.text('registro-noc')`).

- [ ] **Step 1: Write the failing tests in `tests/system-snapshot-zip.test.js`**

```js
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import {
  buildSystemSnapshotZip,
  shouldIncludeSnapshotPath,
} from '../scripts/lib/systemSnapshotZip.mjs';
import worker from '../worker/index.js';

function parseZipEntries(zipBytes) {
  const dv = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const decoder = new TextDecoder();
  const entries = new Map();
  let offset = 0;
  while (offset + 4 <= zipBytes.length && dv.getUint32(offset, true) === 0x04034b50) {
    const method = dv.getUint16(offset + 8, true);
    const compSize = dv.getUint32(offset + 18, true);
    const nameLen = dv.getUint16(offset + 26, true);
    const extraLen = dv.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const name = decoder.decode(zipBytes.subarray(nameStart, nameStart + nameLen));
    const dataStart = nameStart + nameLen + extraLen;
    const raw = zipBytes.subarray(dataStart, dataStart + compSize);
    const data = method === 8 ? inflateRawSync(raw) : raw;
    entries.set(name, data);
    offset = dataStart + compSize;
  }
  return entries;
}

describe('systemSnapshotZip and /_internal isolation', () => {
  it('excludes secrets, local env files, .git, node_modules, dist, .cloudflare, and private keys', () => {
    assert.equal(shouldIncludeSnapshotPath('worker/index.js'), true);
    assert.equal(shouldIncludeSnapshotPath('migrations/0001_initial_schema.sql'), true);
    assert.equal(shouldIncludeSnapshotPath('api/config.example.php'), true);

    for (const blocked of [
      '.dev.vars',
      '.dev.vars.local',
      '.env',
      '.env.smartolt-agent',
      'api/config.local.php',
      'api/data/cierres_jornada.json',
      'api/data/cierres.lock',
      '.git/config',
      'node_modules/vite/index.js',
      'dist/client/index.html',
      '.cloudflare/state.json',
      '.superpowers/cache.json',
      'migrations/9999_imported_history.sql',
      'certs/server.pem',
      'certs/private.key',
      'certs/bundle.p12',
    ]) {
      assert.equal(shouldIncludeSnapshotPath(blocked), false, `must exclude ${blocked}`);
    }
  });

  it('builds a valid DEFLATE ZIP from a temp workspace omitting sensitive files and computing sha256', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'noc-snap-'));
    try {
      fs.mkdirSync(path.join(tmp, 'worker'), { recursive: true });
      fs.mkdirSync(path.join(tmp, 'node_modules', 'pkg'), { recursive: true });
      fs.mkdirSync(path.join(tmp, 'api'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'worker', 'index.js'), 'export default {};\n', 'utf8');
      fs.writeFileSync(path.join(tmp, 'api', 'config.example.php'), '<?php return [];\n', 'utf8');
      fs.writeFileSync(path.join(tmp, 'api', 'config.local.php'), '<?php return ["pass"=>"SECRET"];\n', 'utf8');
      fs.writeFileSync(path.join(tmp, '.dev.vars'), 'GOOGLE_DRIVE_REFRESH_TOKEN=SECRET\n', 'utf8');
      fs.writeFileSync(path.join(tmp, 'node_modules', 'pkg', 'a.js'), 'ignored', 'utf8');

      const { zipBytes, metadata } = buildSystemSnapshotZip(tmp, { now: new Date('2026-12-20T15:00:00Z') });
      assert.equal(zipBytes[0], 0x50);
      assert.equal(zipBytes[1], 0x4b);
      assert.equal(metadata.fileCount, 2);
      assert.match(metadata.sha256, /^[0-9a-f]{64}$/);
      assert.deepEqual(metadata.files, ['api/config.example.php', 'worker/index.js']);

      const entries = parseZipEntries(zipBytes);
      assert.equal(entries.has('worker/index.js'), true);
      assert.equal(entries.has('api/config.example.php'), true);
      assert.equal(entries.has('.dev.vars'), false);
      assert.equal(entries.has('api/config.local.php'), false);
      assert.equal(entries.has('node_modules/pkg/a.js'), false);
      assert.equal(entries.get('worker/index.js').toString('utf8'), 'export default {};\n');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('blocks external HTTP access to /_internal/system-snapshot.zip and /_internal/system-snapshot.json with 404', async () => {
    let assetsFetchCalled = false;
    const env = {
      ASSETS: {
        async fetch() {
          assetsFetchCalled = true;
          return new Response('SHOULD_NOT_LEAK', { status: 200 });
        },
      },
    };
    const res1 = await worker.fetch(new Request('https://registro-noc.workers.dev/_internal/system-snapshot.zip'), env);
    const res2 = await worker.fetch(new Request('https://registro-noc.workers.dev/_internal/system-snapshot.json'), env);
    const res3 = await worker.fetch(new Request('https://registro-noc.workers.dev/_internal'), env);
    assert.equal(res1.status, 404);
    assert.equal(res2.status, 404);
    assert.equal(res3.status, 404);
    assert.equal(assetsFetchCalled, false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/system-snapshot-zip.test.js`
Expected: FAIL con error de módulo no encontrado (`scripts/lib/systemSnapshotZip.mjs`).

- [ ] **Step 3: Implement `scripts/lib/systemSnapshotZip.mjs` and `scripts/build-system-snapshot.mjs`**

Implementar en `scripts/lib/systemSnapshotZip.mjs`:
- Exportar `SYSTEM_SNAPSHOT_ASSET_PATH = '/_internal/system-snapshot.zip'`, `SYSTEM_SNAPSHOT_META_PATH = '/_internal/system-snapshot.json'`, `shouldIncludeSnapshotPath(relativePosixPath)` y `buildSystemSnapshotZip(rootDir, { now = new Date() } = {})`.
- Reglas de exclusión exactas en `shouldIncludeSnapshotPath`:
  - Segmentos de directorio bloqueados: `.git`, `node_modules`, `dist`, `.cloudflare`, `.superpowers`.
  - Archivos exactos/patrones bloqueados: `.dev.vars`, `.dev.vars.*`, `.env`, `.env.*`, `api/config.local.php`, `migrations/9999_imported_history.sql`, `api/data/*.json`, `api/data/*.lock`, cualquier archivo con extensión `.pem`, `.key`, `.p12`, `.pfx`, y cualquier ruta que empiece por `_internal/`.
- Comprimir cada archivo con `deflateRawSync(buf, { level: 6 })` (método ZIP `8` cuando el resultado es menor que el original, o método `0` STORE si no reduce tamaño), calcular CRC-32 IEEE 802.3, ensamblar encabezados locales, directorio central y EOCD en orden determinista alfabético (`files.sort()`), y calcular `sha256` del `zipBytes` final.
- Crear `scripts/build-system-snapshot.mjs` que ejecute `buildSystemSnapshotZip(process.cwd())`, escriba opcionalmente a la ruta pasada por `process.argv[2]` (default `.cloudflare/system-snapshot.zip`) e imprima resumen (`fileCount`, `compressedBytes`, `sha256`).

- [ ] **Step 4: Wire build emission and `/_internal/*` guard in `vite.config.ts`, `cloudflare.config.ts`, `worker/index.js`, and `package.json`**

- En `vite.config.ts`: importar `buildSystemSnapshotZip` desde `./scripts/lib/systemSnapshotZip.mjs` y, dentro de `nocStaticCompatibilityPlugin().generateBundle()` (solo cuando `!this.environment?.name || this.environment.name === 'client'`), emitir `fileName: '_internal/system-snapshot.zip'` (`source: zipBytes`) y `fileName: '_internal/system-snapshot.json'` (`source: JSON.stringify(metadata, null, 2)`).
- En `cloudflare.config.ts`:
  - Cambiar `assets: { runWorkerFirst: ['/api/*', '/_internal/*'] }`.
  - Añadir a `worker.env`:
    - `GOOGLE_DRIVE_CLIENT_ID: bindings.secret()`
    - `GOOGLE_DRIVE_CLIENT_SECRET: bindings.secret()`
    - `GOOGLE_DRIVE_REFRESH_TOKEN: bindings.secret()`
    - `GOOGLE_DRIVE_FOLDER_ID: bindings.secret()` (opcional)
    - `GOOGLE_DRIVE_TARGET_EMAIL: bindings.text('indriagodiego6@gmail.com')`
    - `GOOGLE_DRIVE_ROOT_FOLDER_NAME: bindings.text('Respaldos Registro-NOC')`
    - `CLOUDFLARE_API_TOKEN: bindings.secret()`
    - `CLOUDFLARE_ACCOUNT_ID: bindings.secret()`
    - `CLOUDFLARE_WORKER_NAME: bindings.text('registro-noc')`
- En `worker/index.js`: al inicio de `fetch(request, env, ctx)`, antes del bloque `if (env?.ASSETS ...)`, rechazar `url.pathname === '/_internal' || url.pathname.startsWith('/_internal/')` con `return new Response('Not Found', { status: 404 });`.
- En `package.json`: añadir `"snapshot:build": "node scripts/build-system-snapshot.mjs"`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `node --test tests/system-snapshot-zip.test.js`
Expected: PASS (3/3 tests).

---

### Task 2: Volcado completo D1 (SQL + JSON) y KV + borrado seguro multi-pasada (`worker/systemBackupRepository.js`)

**Files:**
- Modify: `tests/helpers/d1Mock.js:169-183`
- Create: `worker/systemBackupRepository.js`
- Create: `tests/worker-system-backup.test.js`

**Interfaces:**
- Consumes: `env.DB` (D1 binding), `env.CIERRES_KV` (KV binding), `nowCaracasSql` de `./mappers.js`, `HttpError` de `./errors.js`.
- Produces:
  - `listUserTables(db) -> Promise<Array<{ name: string, sql: string }>>`
  - `getSystemInventory(db, kv) -> Promise<{ tableCount: number, totalRows: number, kvKeyCount: number, tables: Array<{ name: string, rowCount: number }> }>`
  - `exportFullDatabaseBackup(db, kv, options?: { workerName?: string, actor?: { userId?: number, nombre?: string, rol?: string }, now?: Date }) -> Promise<{ sqlText: string, jsonText: string, summary: { tableCount: number, totalRows: number, kvKeyCount: number }, tables: Record<string, { sql: string, rowCount: number, rows: object[] }>, kv: { available: boolean, keys: Array<{ name: string, value: string | null, expiration: number | null, metadata: unknown }> } }>`
  - `purgeAllKvKeys(kv) -> Promise<{ deletedCount: number, deletedKeys: string[], remainingCount: number }>`
  - `dropAllUserTables(db) -> Promise<{ droppedCount: number, droppedTables: string[], remainingTables: string[] }>`

- [ ] **Step 1: Extend `createKvMock` in `tests/helpers/d1Mock.js` to support `list({ cursor, limit, prefix })`**

Añadir `async list({ cursor, limit = 1000, prefix = '' } = {})` a `createKvMock` en `tests/helpers/d1Mock.js` devolviendo `{ keys: [{ name }], list_complete, cursor }` con paginación determinista por índice numérico en string para poder probar iteración de cursor.

- [ ] **Step 2: Write the failing tests in `tests/worker-system-backup.test.js`**

```js
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createD1Mock, createKvMock } from './helpers/d1Mock.js';
import {
  dropAllUserTables,
  exportFullDatabaseBackup,
  getSystemInventory,
  listUserTables,
  purgeAllKvKeys,
} from '../worker/systemBackupRepository.js';

describe('worker/systemBackupRepository', () => {
  it('exports all user D1 tables (with SQL escaping for quotes, newlines, NULL) + KV keys, and SQL restores cleanly into empty SQLite', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const kv = createKvMock({
      'cierres_jornada.json': JSON.stringify({ version: 1, cierres: [{ id: 'c1' }] }),
      'extra_key': 'valor-prueba',
    });

    try {
      await db
        .prepare(
          `INSERT INTO registros (correlativo, estado, fecha_inicio, hora_inicio, tipo_falla_id, equipo_id, observacion)
           VALUES ('0000001', 'INICIO', '2026-12-20', '10:00', 1, 1, ?)`
        )
        .bind("Corte en fibra O'Higgins\nSegunda línea con 'comillas'")
        .run();

      const inv = await getSystemInventory(db, kv);
      assert.ok(inv.tableCount >= 10);
      assert.ok(inv.totalRows > 0);
      assert.equal(inv.kvKeyCount, 2);

      const backup = await exportFullDatabaseBackup(db, kv, {
        workerName: 'registro-noc',
        actor: { userId: 1, nombre: 'Superadmin', rol: 'superadmin' },
        now: new Date('2026-12-20T18:00:00Z'),
      });

      assert.equal(backup.summary.kvKeyCount, 2);
      assert.equal(backup.kv.keys.length, 2);
      assert.equal(backup.tables.registros.rowCount, 1);

      const parsedJson = JSON.parse(backup.jsonText);
      assert.equal(parsedJson.version, 1);
      assert.equal(parsedJson.workerName, 'registro-noc');
      assert.equal(parsedJson.tables.registros.rows[0].observacion, "Corte en fibra O'Higgins\nSegunda línea con 'comillas'");

      // Round-trip: restaurar sqlText en una BD SQLite virgen
      const restored = new DatabaseSync(':memory:');
      try {
        restored.exec(backup.sqlText);
        const row = restored.prepare("SELECT observacion FROM registros WHERE correlativo = '0000001'").get();
        assert.equal(row.observacion, "Corte en fibra O'Higgins\nSegunda línea con 'comillas'");
      } finally {
        restored.close();
      }
    } finally {
      close();
    }
  });

  it('purges all KV keys across cursor pages and drops all user D1 tables even with foreign_keys = ON', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const kv = createKvMock({ a: '1', b: '2', c: '3' });
    // Forzar paginación pequeña en list()
    const origList = kv.list.bind(kv);
    kv.list = (opts = {}) => origList({ ...opts, limit: 1 });

    try {
      await db
        .prepare(
          `INSERT INTO registros (correlativo, estado, fecha_inicio, hora_inicio, tipo_falla_id, equipo_id, observacion)
           VALUES ('0000001', 'INICIO', '2026-12-20', '10:00', 1, 1, 'Con FK activa')`
        )
        .run();

      const kvResult = await purgeAllKvKeys(kv);
      assert.equal(kvResult.deletedCount, 3);
      assert.equal(kvResult.remainingCount, 0);
      assert.equal(kv.store.size, 0);

      const d1Result = await dropAllUserTables(db);
      assert.ok(d1Result.droppedCount >= 10);
      assert.deepEqual(d1Result.remainingTables, []);
      assert.deepEqual(await listUserTables(db), []);
    } finally {
      close();
    }
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `node --test tests/worker-system-backup.test.js`
Expected: FAIL con módulo no encontrado (`worker/systemBackupRepository.js`).

- [ ] **Step 4: Implement `worker/systemBackupRepository.js`**

- `listUserTables(db)`: consulta `SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND sql IS NOT NULL ORDER BY name ASC`.
- `listSchemaObjects(db)`: consulta tablas, índices, triggers y vistas (`name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND sql IS NOT NULL`), ordenando tablas primero y luego índices/triggers/vistas.
- `exportFullDatabaseBackup(db, kv, options)`:
  - Pagina cada tabla en lotes de `500` (`SELECT * FROM "<escapedName>" LIMIT ? OFFSET ?`).
  - Construye `sqlText` con cabecera de metadatos, `PRAGMA foreign_keys = OFF;`, `BEGIN TRANSACTION;`, `CREATE TABLE` de todas las tablas, todos los `INSERT INTO "<tabla>" (...) VALUES (...);` (con función `sqlLiteral(val)` que maneja `null`, `number`, `boolean`, `Uint8Array` como `X'...'`, `string` con `'` → `''` y NUL bytes si los hubiera), luego `CREATE INDEX`/`TRIGGER`/`VIEW`, `COMMIT;` y `PRAGMA foreign_keys = ON;`.
  - Lee todas las claves de `kv` paginando con `cursor` hasta `list_complete === true` (si `kv` no tiene `list`, fallback a `['cierres_jornada.json']`).
  - Construye `jsonText` serializando `{ version: 1, exportedAt, exportedAtCaracas, workerName, actor, summary, tables, kv }`.
- `purgeAllKvKeys(kv)`: lista con cursor todas las claves de `kv`, ejecuta `kv.delete(name)` en cada una, y hace un `kv.list({ limit: 10 })` final para reportar `remainingCount`.
- `dropAllUserTables(db)`: primero consulta `PRAGMA foreign_key_list` o intenta `DROP TABLE IF EXISTS "<name>"` en bucle de múltiples pasadas (máximo `tables.length + 2` rondas): en cada pasada dropea las tablas que no fallen por restricción FK, acumulando las bloqueadas para la siguiente ronda (tras caer las hijas, caen las padres en la ronda siguiente). Al terminar vuelve a consultar `listUserTables(db)` y verifica que `remainingTables.length === 0`; si queda alguna tabla, lanza `HttpError(500, ..., 'D1_DROP_INCOMPLETE')`.

- [ ] **Step 5: Run test to verify it passes**

Run: `node --test tests/worker-system-backup.test.js`
Expected: PASS (2/2 tests).

---

### Task 3: Cliente Google Drive OAuth2 Refresh Token con verificación MD5/tamaño (`worker/googleDriveClient.js`)

**Files:**
- Create: `worker/googleDriveClient.js`
- Create: `tests/worker-google-drive.test.js`

**Interfaces:**
- Consumes: `HttpError` de `./errors.js`, `node:crypto` (`createHash`).
- Produces:
  - `DRIVE_MULTIPART_MAX_BYTES = 4 * 1024 * 1024`
  - `DEFAULT_GOOGLE_DRIVE_TARGET_EMAIL = 'indriagodiego6@gmail.com'`
  - `DEFAULT_GOOGLE_DRIVE_ROOT_FOLDER_NAME = 'Respaldos Registro-NOC'`
  - `getGoogleDriveConfig(env) -> { configured: boolean, clientId: string, clientSecret: string, refreshToken: string, folderId: string, targetEmail: string, rootFolderName: string, missing: string[] }` (`GOOGLE_DRIVE_FOLDER_ID` es opcional; `missing` solo requiere `GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET`, `GOOGLE_DRIVE_REFRESH_TOKEN`)
  - `createGoogleDriveClient(env, options?: { fetchImpl?: typeof fetch, multipartMaxBytes?: number }) -> { exchangeRefreshToken(), verifyTargetAccount(accessToken), resolveParentFolderId(accessToken), createFolder(name, parentId), uploadFile({ name, mimeType, bytes, parentId }), verifyFile({ fileId, expectedSize, expectedMd5 }), uploadAndVerifyBackupBundle({ folderName, files }) }`

- [ ] **Step 1: Write the failing tests in `tests/worker-google-drive.test.js`**

```js
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  createGoogleDriveClient,
  getGoogleDriveConfig,
} from '../worker/googleDriveClient.js';

function md5Hex(bytes) {
  return createHash('md5').update(bytes).digest('hex');
}

describe('worker/googleDriveClient', () => {
  it('reports missing secrets cleanly without exposing values', () => {
    const cfg = getGoogleDriveConfig({ GOOGLE_DRIVE_CLIENT_ID: 'cid' });
    assert.equal(cfg.configured, false);
    assert.deepEqual(cfg.missing, [
      'GOOGLE_DRIVE_CLIENT_SECRET',
      'GOOGLE_DRIVE_REFRESH_TOKEN',
      'GOOGLE_DRIVE_FOLDER_ID',
    ]);
  });

  it('exchanges refresh token, creates folder, uploads multipart & resumable files, and verifies size + md5', async () => {
    const calls = [];
    const smallBytes = new TextEncoder().encode('SELECT 1;\n');
    const largeBytes = new Uint8Array(64).fill(0x41); // forzaremos multipartMaxBytes: 32
    const md5ById = {
      f_small: { size: String(smallBytes.byteLength), md5Checksum: md5Hex(smallBytes) },
      f_large: { size: String(largeBytes.byteLength), md5Checksum: md5Hex(largeBytes) },
    };

    const fetchImpl = async (url, init = {}) => {
      const u = String(url);
      calls.push({ url: u, method: init.method || 'GET', headers: init.headers });

      if (u === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'ya29.test-token', expires_in: 3600 }), { status: 200 });
      }
      if (u.startsWith('https://www.googleapis.com/drive/v3/files?') && init.method === 'POST') {
        return new Response(
          JSON.stringify({ id: 'folder_123', name: 'backup-1', webViewLink: 'https://drive.google.com/drive/folders/folder_123' }),
          { status: 200 }
        );
      }
      if (u.includes('uploadType=multipart')) {
        return new Response(
          JSON.stringify({ id: 'f_small', name: 'db.sql', ...md5ById.f_small, webViewLink: 'https://drive.google.com/file/d/f_small/view' }),
          { status: 200 }
        );
      }
      if (u.includes('uploadType=resumable')) {
        return new Response('', {
          status: 200,
          headers: { Location: 'https://www.googleapis.com/upload/drive/v3/files?upload_id=sess_1' },
        });
      }
      if (u.includes('upload_id=sess_1') && init.method === 'PUT') {
        return new Response(
          JSON.stringify({ id: 'f_large', name: 'sistema.zip', ...md5ById.f_large, webViewLink: 'https://drive.google.com/file/d/f_large/view' }),
          { status: 200 }
        );
      }
      const verifyMatch = u.match(/\/drive\/v3\/files\/([^?]+)/);
      if (verifyMatch && (!init.method || init.method === 'GET')) {
        const id = verifyMatch[1];
        return new Response(JSON.stringify({ id, name: id, trashed: false, ...md5ById[id] }), { status: 200 });
      }
      return new Response('unexpected', { status: 500 });
    };

    const client = createGoogleDriveClient(
      {
        GOOGLE_DRIVE_CLIENT_ID: 'cid',
        GOOGLE_DRIVE_CLIENT_SECRET: 'csec',
        GOOGLE_DRIVE_REFRESH_TOKEN: 'rtok',
        GOOGLE_DRIVE_FOLDER_ID: 'root_folder',
      },
      { fetchImpl, multipartMaxBytes: 32 }
    );

    const res = await client.uploadAndVerifyBackupBundle({
      folderName: 'registro-noc-backup-20261220-180000',
      files: [
        { name: 'db.sql', mimeType: 'application/sql', bytes: smallBytes },
        { name: 'sistema.zip', mimeType: 'application/zip', bytes: largeBytes },
      ],
    });

    assert.equal(res.folderId, 'folder_123');
    assert.equal(res.folderUrl, 'https://drive.google.com/drive/folders/folder_123');
    assert.equal(res.files.length, 2);
    assert.equal(calls.some((c) => c.url.includes('uploadType=multipart')), true);
    assert.equal(calls.some((c) => c.url.includes('uploadType=resumable')), true);
  });

  it('rejects with DRIVE_VERIFICATION_FAILED if Drive returns mismatched MD5 or size', async () => {
    const bytes = new TextEncoder().encode('hello world');
    const fetchImpl = async (url, init = {}) => {
      const u = String(url);
      if (u === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'tok' }), { status: 200 });
      }
      if (u.startsWith('https://www.googleapis.com/drive/v3/files?') && init.method === 'POST') {
        return new Response(JSON.stringify({ id: 'fld1', name: 'b1' }), { status: 200 });
      }
      if (u.includes('uploadType=multipart')) {
        return new Response(JSON.stringify({ id: 'f1', name: 'a.sql', size: String(bytes.byteLength), md5Checksum: 'badmd5' }), { status: 200 });
      }
      if (u.includes('/drive/v3/files/f1?')) {
        return new Response(JSON.stringify({ id: 'f1', name: 'a.sql', trashed: false, size: String(bytes.byteLength), md5Checksum: 'badmd5' }), { status: 200 });
      }
      return new Response('err', { status: 500 });
    };

    const client = createGoogleDriveClient(
      {
        GOOGLE_DRIVE_CLIENT_ID: 'cid',
        GOOGLE_DRIVE_CLIENT_SECRET: 'csec',
        GOOGLE_DRIVE_REFRESH_TOKEN: 'rtok',
        GOOGLE_DRIVE_FOLDER_ID: 'root',
      },
      { fetchImpl }
    );

    await assert.rejects(
      () => client.uploadAndVerifyBackupBundle({ folderName: 'b1', files: [{ name: 'a.sql', mimeType: 'text/plain', bytes }] }),
      (err) => err?.code === 'DRIVE_VERIFICATION_FAILED' && err?.status === 502
    );
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/worker-google-drive.test.js`
Expected: FAIL con módulo no encontrado (`worker/googleDriveClient.js`).

- [ ] **Step 3: Implement `worker/googleDriveClient.js`**

- `getGoogleDriveConfig(env)`: lee y recorta `GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET`, `GOOGLE_DRIVE_REFRESH_TOKEN`, `GOOGLE_DRIVE_FOLDER_ID`, devolviendo `configured` y `missing`.
- `exchangeRefreshToken()`: `POST https://oauth2.googleapis.com/token` con `URLSearchParams({ client_id, client_secret, refresh_token, grant_type: 'refresh_token' })`; lanza `HttpError(502, ..., 'DRIVE_AUTH_FAILED')` si no devuelve HTTP 200 + `access_token`.
- `createFolder(name, parentId)`: `POST https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id,name,webViewLink`.
- `uploadFile({ name, mimeType, bytes, parentId }, accessToken)`:
  - Si `bytes.byteLength <= multipartMaxBytes` (default 4 MiB): construye cuerpo `multipart/related; boundary=...` combinando metadata JSON y binario `Uint8Array` (sin convertir binarios a UTF-8!) hacia `uploadType=multipart`.
  - Si `bytes.byteLength > multipartMaxBytes`: inicia sesión `POST ...?uploadType=resumable&supportsAllDrives=true` enviando metadata JSON + `X-Upload-Content-Type` + `X-Upload-Content-Length`, lee cabecera `Location`, y envía `PUT` con los `bytes` crudos.
- `verifyFile({ fileId, expectedSize, expectedMd5 }, accessToken)`: consulta `GET https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,size,md5Checksum,trashed,webViewLink&supportsAllDrives=true` y exige `trashed !== true`, `Number(meta.size) === expectedSize`, y `String(meta.md5Checksum).toLowerCase() === expectedMd5.toLowerCase()`; ante cualquier discrepancia lanza `HttpError(502, ..., 'DRIVE_VERIFICATION_FAILED')`.
- `uploadAndVerifyBackupBundle({ folderName, files })`: calcula `md5` y `sha256` de cada archivo, crea carpeta hija dentro de `cfg.folderId`, sube y verifica cada archivo en orden, y devuelve `{ folderId, folderName, folderUrl, files }`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/worker-google-drive.test.js`
Expected: PASS (3/3 tests).

---

### Task 4: Cliente de desmantelamiento en Cloudflare REST API (`worker/cloudflareTeardownClient.js`)

**Files:**
- Create: `worker/cloudflareTeardownClient.js`
- Create: `tests/worker-cloudflare-teardown.test.js`

**Interfaces:**
- Consumes: `HttpError` de `./errors.js`.
- Produces:
  - `getCloudflareTeardownConfig(env) -> { configured: boolean, apiToken: string, accountId: string, workerName: string, missing: string[] }`
  - `createCloudflareTeardownClient(env, options?: { fetchImpl?: typeof fetch }) -> { verifyWorkerAccess(), deleteDeployedWorker() }`

- [ ] **Step 1: Write the failing tests in `tests/worker-cloudflare-teardown.test.js`**

```js
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createCloudflareTeardownClient,
  getCloudflareTeardownConfig,
} from '../worker/cloudflareTeardownClient.js';

describe('worker/cloudflareTeardownClient', () => {
  it('validates required env vars and defaults workerName to registro-noc', () => {
    const missingCfg = getCloudflareTeardownConfig({});
    assert.equal(missingCfg.configured, false);
    assert.equal(missingCfg.workerName, 'registro-noc');
    assert.deepEqual(missingCfg.missing, ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID']);

    const okCfg = getCloudflareTeardownConfig({
      CLOUDFLARE_API_TOKEN: 'cf-tok',
      CLOUDFLARE_ACCOUNT_ID: 'acc-123',
      CLOUDFLARE_WORKER_NAME: 'registro-noc-prod',
    });
    assert.equal(okCfg.configured, true);
    assert.equal(okCfg.workerName, 'registro-noc-prod');
  });

  it('performs GET pre-flight check and DELETE with ?force=true against Cloudflare API v4', async () => {
    const requests = [];
    const fetchImpl = async (url, init = {}) => {
      requests.push({ url: String(url), method: init.method || 'GET', auth: init.headers?.Authorization });
      if ((init.method || 'GET') === 'GET') {
        return new Response('export default {}', { status: 200 });
      }
      if (init.method === 'DELETE') {
        return new Response(JSON.stringify({ success: true, result: { id: 'registro-noc' } }), { status: 200 });
      }
      return new Response('err', { status: 500 });
    };

    const client = createCloudflareTeardownClient(
      { CLOUDFLARE_API_TOKEN: 'tok_xyz', CLOUDFLARE_ACCOUNT_ID: 'acc_999' },
      { fetchImpl }
    );

    const check = await client.verifyWorkerAccess();
    assert.equal(check.accessible, true);
    assert.equal(check.workerName, 'registro-noc');

    const deleted = await client.deleteDeployedWorker();
    assert.equal(deleted.deleted, true);
    assert.equal(deleted.workerName, 'registro-noc');
    assert.equal(
      requests[0].url,
      'https://api.cloudflare.com/client/v4/accounts/acc_999/workers/scripts/registro-noc'
    );
    assert.equal(
      requests[1].url,
      'https://api.cloudflare.com/client/v4/accounts/acc_999/workers/scripts/registro-noc?force=true'
    );
    assert.equal(requests[1].auth, 'Bearer tok_xyz');
  });

  it('throws CLOUDFLARE_API_ERROR (502) when pre-flight or DELETE fails', async () => {
    const client = createCloudflareTeardownClient(
      { CLOUDFLARE_API_TOKEN: 'bad', CLOUDFLARE_ACCOUNT_ID: 'acc_999' },
      {
        fetchImpl: async () =>
          new Response(JSON.stringify({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }), {
            status: 403,
          }),
      }
    );

    await assert.rejects(
      () => client.verifyWorkerAccess(),
      (err) => err?.code === 'CLOUDFLARE_API_ERROR' && err?.status === 502
    );
    await assert.rejects(
      () => client.deleteDeployedWorker(),
      (err) => err?.code === 'CLOUDFLARE_API_ERROR' && err?.status === 502
    );
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/worker-cloudflare-teardown.test.js`
Expected: FAIL con módulo no encontrado (`worker/cloudflareTeardownClient.js`).

- [ ] **Step 3: Implement `worker/cloudflareTeardownClient.js`**

- `getCloudflareTeardownConfig(env)`: lee `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_WORKER_NAME` (default `'registro-noc'`).
- `verifyWorkerAccess()`: llama `GET https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${workerName}` con `Authorization: Bearer ${apiToken}`; si `!res.ok`, extrae mensaje de `errors[0].message` si es JSON y lanza `HttpError(502, ..., 'CLOUDFLARE_API_ERROR')`.
- `deleteDeployedWorker()`: llama `DELETE https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${workerName}?force=true` con `Authorization: Bearer ${apiToken}`; verifica `res.ok && body?.success === true`, devolviendo `{ deleted: true, workerName, accountId }`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/worker-cloudflare-teardown.test.js`
Expected: PASS (3/3 tests).

---

### Task 5: Orquestador fail-safe, re-verificación de clave superadmin y rutas API (`worker/systemTeardownService.js`, `worker/authRepository.js`, `worker/router.js`)

**Files:**
- Modify: `worker/authRepository.js:235-247`
- Create: `worker/systemTeardownService.js`
- Modify: `worker/router.js:50-75,126-155,480-515`
- Create: `tests/worker-system-teardown-router.test.js`

**Interfaces:**
- Consumes:
  - `authenticateRequest`, `requireRoles`, `hashClave` de `./authRepository.js`
  - `getSystemInventory`, `exportFullDatabaseBackup`, `purgeAllKvKeys`, `dropAllUserTables` de `./systemBackupRepository.js`
  - `getGoogleDriveConfig`, `createGoogleDriveClient` de `./googleDriveClient.js`
  - `getCloudflareTeardownConfig`, `createCloudflareTeardownClient` de `./cloudflareTeardownClient.js`
  - `SYSTEM_SNAPSHOT_ASSET_PATH`, `SYSTEM_SNAPSHOT_META_PATH` (constantes locales `'/_internal/system-snapshot.zip'` y `'/_internal/system-snapshot.json'`)
- Produces:
  - En `worker/authRepository.js`: `verifyCurrentUserClave(db, session, clave) -> Promise<true>` (lanza `HttpError(403, ..., 'INVALID_SUPERADMIN_CLAVE')` si la clave no coincide con el `clave_hash` del `session.userId` activo).
  - En `worker/systemTeardownService.js`:
    - `TEARDOWN_CONFIRMATION_PHRASE = 'ELIMINAR TODO REGISTRO-NOC'`
    - `getTeardownStatus(env, db, kv) -> Promise<{ confirmationPhrase, targetEmail, rootFolderName, workerName, ready, checks, missingSecrets, inventory }>`
    - `executeBackupAndTeardown(env, db, kv, session, { confirmText, clave, now }) -> Promise<{ backup, teardown }>` (incluye `targetDriveEmail` en `backup-manifest.json` y `targetEmail` en `backup`)
  - Rutas en `worker/router.js`:
    - `GET /api/system/teardown/status` (solo `superadmin`)
    - `POST /api/system/backup-and-destroy` (solo `superadmin`)

- [ ] **Step 1: Write the failing tests in `tests/worker-system-teardown-router.test.js`**

```js
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createD1Mock, createKvMock } from './helpers/d1Mock.js';
import worker from '../worker/index.js';
import { hashClave, signSessionToken } from '../worker/authRepository.js';
import { TEARDOWN_CONFIRMATION_PHRASE } from '../worker/systemTeardownService.js';

const FAKE_ZIP = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);

async function seedUsers(db) {
  await db
    .prepare("INSERT INTO usuarios (nombre, rol, clave_hash, activo) VALUES ('Super Root', 'superadmin', ?, 1)")
    .bind(hashClave('SUPER-9999'))
    .run();
  await db
    .prepare("INSERT INTO usuarios (nombre, rol, clave_hash, activo) VALUES ('Admin User', 'admin', ?, 1)")
    .bind(hashClave('ADMIN-1111'))
    .run();
  const sRow = await db.prepare("SELECT id, nombre, rol FROM usuarios WHERE rol = 'superadmin' LIMIT 1").first();
  const aRow = await db.prepare("SELECT id, nombre, rol FROM usuarios WHERE rol = 'admin' LIMIT 1").first();
  return { sRow, aRow };
}

function makeToken(user, env) {
  const now = Date.now();
  return signSessionToken({ sub: user.id, rol: user.rol, nombre: user.nombre, area: null, iat: now, exp: now + 3600_000 }, env);
}

function createFakeAssets() {
  return {
    async fetch(req) {
      const p = new URL(req.url).pathname;
      if (p === '/_internal/system-snapshot.zip') return new Response(FAKE_ZIP, { status: 200 });
      if (p === '/_internal/system-snapshot.json') {
        return new Response(JSON.stringify({ generatedAt: '2026-12-20T18:00:00Z', fileCount: 120, compressedBytes: FAKE_ZIP.byteLength }), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    },
  };
}

describe('Worker system backup & teardown endpoints', () => {
  it('denies non-superadmin, wrong confirmation text, and another user clave without touching data', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const kv = createKvMock({ 'cierres_jornada.json': '{"cierres":[]}' });
    try {
      const { sRow, aRow } = await seedUsers(db);
      const env = { DB: db, CIERRES_KV: kv, ASSETS: createFakeAssets() };
      const adminTok = makeToken(aRow, env);
      const superTok = makeToken(sRow, env);

      // Admin -> 403 en status y destroy
      const rAdminStatus = await worker.fetch(
        new Request('https://x.test/api/system/teardown/status', { headers: { Authorization: `Bearer ${adminTok}` } }),
        env
      );
      assert.equal(rAdminStatus.status, 403);

      // Superadmin con frase incorrecta -> 400
      const rBadPhrase = await worker.fetch(
        new Request('https://x.test/api/system/backup-and-destroy', {
          method: 'POST',
          headers: { Authorization: `Bearer ${superTok}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmText: 'eliminar todo registro-noc', clave: 'SUPER-9999' }),
        }),
        env
      );
      assert.equal(rBadPhrase.status, 400);
      assert.equal((await rBadPhrase.json()).code, 'INVALID_CONFIRMATION_TEXT');

      // Superadmin ingresando la clave de Admin (otro usuario) -> 403
      const rOtherClave = await worker.fetch(
        new Request('https://x.test/api/system/backup-and-destroy', {
          method: 'POST',
          headers: { Authorization: `Bearer ${superTok}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmText: TEARDOWN_CONFIRMATION_PHRASE, clave: 'ADMIN-1111' }),
        }),
        env
      );
      assert.equal(rOtherClave.status, 403);
      assert.equal((await rOtherClave.json()).code, 'INVALID_SUPERADMIN_CLAVE');
      assert.equal(kv.store.size, 1);
    } finally {
      close();
    }
  });

  it('aborts BEFORE deleting KV, D1, or Worker if Drive upload fails (fail-safe)', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const kv = createKvMock({ 'cierres_jornada.json': '{"cierres":[]}' });
    let workerDeleteCalled = false;
    try {
      const { sRow } = await seedUsers(db);
      const env = {
        DB: db,
        CIERRES_KV: kv,
        ASSETS: createFakeAssets(),
        GOOGLE_DRIVE_CLIENT_ID: 'c',
        GOOGLE_DRIVE_CLIENT_SECRET: 's',
        GOOGLE_DRIVE_REFRESH_TOKEN: 'r',
        GOOGLE_DRIVE_FOLDER_ID: 'f',
        CLOUDFLARE_API_TOKEN: 't',
        CLOUDFLARE_ACCOUNT_ID: 'a',
        GOOGLE_DRIVE_CLIENT: {
          async uploadAndVerifyBackupBundle() {
            throw Object.assign(new Error('Drive quota exceeded'), { status: 502, code: 'DRIVE_UPLOAD_FAILED' });
          },
        },
        CLOUDFLARE_TEARDOWN_CLIENT: {
          async verifyWorkerAccess() {
            return { accessible: true, workerName: 'registro-noc' };
          },
          async deleteDeployedWorker() {
            workerDeleteCalled = true;
            return { deleted: true, workerName: 'registro-noc' };
          },
        },
      };
      const superTok = makeToken(sRow, env);

      const res = await worker.fetch(
        new Request('https://x.test/api/system/backup-and-destroy', {
          method: 'POST',
          headers: { Authorization: `Bearer ${superTok}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmText: TEARDOWN_CONFIRMATION_PHRASE, clave: 'SUPER-9999' }),
        }),
        env
      );
      assert.equal(res.status, 502);
      const body = await res.json();
      assert.equal(body.details?.destructiveStepReached, false);
      assert.equal(workerDeleteCalled, false);
      assert.equal(kv.store.size, 1);
      const userCount = await db.prepare('SELECT COUNT(*) AS c FROM usuarios').first('c');
      assert.equal(Number(userCount), 2);
    } finally {
      close();
    }
  });

  it('executes full ordered sequence: preflight -> Drive upload+verify -> KV purge -> D1 drop -> Worker delete', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const kv = createKvMock({ 'cierres_jornada.json': '{"cierres":[{"id":"c1"}]}' });
    const order = [];
    let uploadedFiles = [];
    try {
      const { sRow } = await seedUsers(db);
      const env = {
        DB: db,
        CIERRES_KV: kv,
        ASSETS: createFakeAssets(),
        GOOGLE_DRIVE_CLIENT_ID: 'c',
        GOOGLE_DRIVE_CLIENT_SECRET: 's',
        GOOGLE_DRIVE_REFRESH_TOKEN: 'r',
        GOOGLE_DRIVE_FOLDER_ID: 'f',
        CLOUDFLARE_API_TOKEN: 't',
        CLOUDFLARE_ACCOUNT_ID: 'a',
        GOOGLE_DRIVE_CLIENT: {
          async uploadAndVerifyBackupBundle({ folderName, files }) {
            order.push('drive_upload_verify');
            uploadedFiles = files.map((x) => x.name);
            return {
              folderId: 'drv_folder_1',
              folderName,
              folderUrl: 'https://drive.google.com/drive/folders/drv_folder_1',
              files: files.map((x, idx) => ({ id: `f_${idx}`, name: x.name, size: x.bytes.byteLength, md5: 'ok', sha256: 'ok' })),
            };
          },
        },
        CLOUDFLARE_TEARDOWN_CLIENT: {
          async verifyWorkerAccess() {
            order.push('cf_preflight');
            return { accessible: true, workerName: 'registro-noc' };
          },
          async deleteDeployedWorker() {
            order.push('cf_delete_worker');
            return { deleted: true, workerName: 'registro-noc' };
          },
        },
      };
      const superTok = makeToken(sRow, env);

      const statusRes = await worker.fetch(
        new Request('https://x.test/api/system/teardown/status', { headers: { Authorization: `Bearer ${superTok}` } }),
        env
      );
      assert.equal(statusRes.status, 200);
      const statusBody = await statusRes.json();
      assert.equal(statusBody.ready, true);
      assert.equal(statusBody.confirmationPhrase, TEARDOWN_CONFIRMATION_PHRASE);

      const destroyRes = await worker.fetch(
        new Request('https://x.test/api/system/backup-and-destroy', {
          method: 'POST',
          headers: { Authorization: `Bearer ${superTok}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmText: TEARDOWN_CONFIRMATION_PHRASE, clave: 'SUPER-9999' }),
        }),
        env
      );
      assert.equal(destroyRes.status, 200);
      const body = await destroyRes.json();
      assert.equal(body.ok, true);
      assert.equal(body.backup.folderUrl, 'https://drive.google.com/drive/folders/drv_folder_1');
      assert.deepEqual(uploadedFiles.sort(), [
        'backup-manifest.json',
        'database-backup.json',
        'database-backup.sql',
        'sistema-completo.zip',
      ]);
      assert.deepEqual(order, ['cf_preflight', 'drive_upload_verify', 'cf_delete_worker']);
      assert.equal(kv.store.size, 0);
      const remainingTables = await db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'")
        .all();
      assert.equal(remainingTables.results.length, 0);
    } finally {
      close();
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/worker-system-teardown-router.test.js`
Expected: FAIL con módulo/función no encontrada (`worker/systemTeardownService.js`).

- [ ] **Step 3: Implement `verifyCurrentUserClave`, `worker/systemTeardownService.js`, and routes in `worker/router.js`**

- En `worker/authRepository.js`: añadir `verifyCurrentUserClave(db, session, clave)` que verifique `session?.userId`, consulte `SELECT id, rol, activo, clave_hash FROM usuarios WHERE id = ? LIMIT 1`, valide `activo === 1` y `rol === 'superadmin'`, y compare `Buffer.from(hashClave(clave), 'hex')` contra `Buffer.from(String(row.clave_hash || ''), 'hex')` con `timingSafeEqual`. Si falla lanza `HttpError(403, 'Clave de superadmin incorrecta', 'INVALID_SUPERADMIN_CLAVE')`.
- En `worker/systemTeardownService.js`:
  - Exportar `TEARDOWN_CONFIRMATION_PHRASE = 'ELIMINAR TODO REGISTRO-NOC'`.
  - Mantener `let isTeardownInFlight = false;` (liberado siempre en `finally`).
  - Helper `loadSystemSnapshot(env)`: usa `env.SYSTEM_SNAPSHOT_LOADER` si existe, o `env.ASSETS.fetch(new Request('https://assets.local/_internal/system-snapshot.zip'))` y `/_internal/system-snapshot.json`; valida firma ZIP `PK\x03\x04` y bytes > 0.
  - `getTeardownStatus(env, db, kv)`: evalúa `getGoogleDriveConfig(env)`, `getCloudflareTeardownConfig(env)`, disponibilidad del snapshot (leyendo metadata o HEAD/GET de `_internal/system-snapshot.json`), disponibilidad de `db`/`kv` e inventario de `getSystemInventory(db, kv)`. Nunca expone valores de secretos.
  - `executeBackupAndTeardown(env, db, kv, session, { confirmText, clave, now = new Date() })`:
    1. Si `isTeardownInFlight` → `HttpError(409, 'Ya existe un proceso de respaldo y eliminación en curso', 'TEARDOWN_IN_PROGRESS')`.
    2. Valida `readScalarString(confirmText, 'confirmText') === TEARDOWN_CONFIRMATION_PHRASE` → si no, `HttpError(400, ..., 'INVALID_CONFIRMATION_TEXT')`.
    3. Llama `await verifyCurrentUserClave(db, session, clave)`.
    4. Pre-flight (con `destructiveStepReached: false` si cualquiera falla):
       - Verifica `driveCfg.configured` (o `env.GOOGLE_DRIVE_CLIENT`), `cfCfg.configured` (o `env.CLOUDFLARE_TEARDOWN_CLIENT`), `db` disponible, y carga `snapshotBytes`.
       - Ejecuta `await cfClient.verifyWorkerAccess()`.
       - Ejecuta `await exportFullDatabaseBackup(db, kv, { workerName: cfCfg.workerName, actor: session, now })`.
       - Construye `backup-manifest.json` con SHA-256 de `database-backup.sql`, `database-backup.json` y `sistema-completo.zip`, metadatos de inventario y actor.
       - Sube y verifica los 4 archivos en Google Drive mediante `await driveClient.uploadAndVerifyBackupBundle({ folderName, files })`.
    5. Fase destructiva (solo tras retorno exitoso de Drive; si falla aquí, lanza `HttpError(500, ..., 'TEARDOWN_PARTIAL_FAILURE', { destructiveStepReached: true, backup, partialTeardown, failedStep })`):
       - Paso A: `purgeAllKvKeys(kv)` (si `kv` enlazado).
       - Paso B: `dropAllUserTables(db)`.
       - Paso C: `cfClient.deleteDeployedWorker()`.
    6. Devuelve `{ backup: { ...driveResult, dbTablesCount, dbRowsCount, kvKeysCount, snapshotBytes }, teardown: { kvDeletedKeys, d1DroppedTables, workerDeleted: true, workerName, completedAt } }`.
- En `worker/router.js`:
  - Añadir a `STATIC_ROUTES`:
    - `'/system/teardown/status': ['GET']`
    - `'/system/backup-and-destroy': ['POST']`
  - Añadir handlers exigiendo `requireRoles(session, ['superadmin'])` antes de delegar a `getTeardownStatus` y `executeBackupAndTeardown`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/worker-system-teardown-router.test.js`
Expected: PASS (3/3 tests).

---

### Task 6: Capa cliente API y panel de zona de peligro en Gestión (`js/services/api.js`, `js/ui/sistemaGestion.js`, `index.html`, `css/components.css`)

**Files:**
- Modify: `js/services/api.js:835-849`
- Create: `js/ui/sistemaGestion.js`
- Modify: `index.html:1172-1182,1858-1868`
- Modify: `css/components.css`

**Interfaces:**
- Consumes: `requestJson`, `buildApiUrl` de `js/services/api.js`; `AUTH_ROLES` de `js/config.js`; `escapeHtml` de `js/domain/formatters.js`; `loadSession` de `js/services/auth.js`; `store` de `js/state/store.js`; `$`, `showToast` de `js/ui/dom.js`; `renderIcon` de `js/ui/icons.js`.
- Produces:
  - En `js/services/api.js`:
    - `fetchSystemTeardownStatus(apiBase, fetchImpl?)`
    - `executeSystemBackupAndDestroy(apiBase, { confirmText, clave }, fetchImpl?)`
  - En `js/ui/sistemaGestion.js`:
    - `SYSTEM_CONFIRMATION_PHRASE = 'ELIMINAR TODO REGISTRO-NOC'`
    - `initSistemaGestion({ getRole, onSystemDestroyed, onUnauthorized } = {})`
    - `loadSistemaTeardownStatus(actorRole?)`
    - `renderSistemaGestion(actorRole?)`
    - `openSystemTeardownModal(actorRole?)`
    - `closeSystemTeardownModal({ force = false } = {})`
    - `resetSistemaGestionState({ preserveDestroyedResult = false } = {})`

- [ ] **Step 1: Add API client functions to `js/services/api.js`**

Añadir al final de `js/services/api.js`:
- `fetchSystemTeardownStatus(apiBase, fetchImpl = globalThis.fetch)` → `GET /system/teardown/status` con `{ t: Date.now() }`.
- `executeSystemBackupAndDestroy(apiBase, { confirmText, clave }, fetchImpl = globalThis.fetch)` → `POST /system/backup-and-destroy` enviando `{ confirmText, clave }`.

- [ ] **Step 2: Add `Sistema` tab button and `#systemTeardownModal` in `index.html` and styles in `css/components.css`**

- En `index.html`, dentro de `#gTabs` (después del botón `data-g-tab="reportes"`):
  ```html
  <button type="button" class="filter-btn filter-btn--danger is-hidden" data-g-tab="sistema" data-superadmin-only="true">
    <span>Sistema</span>
  </button>
  ```
- En `index.html`, antes de `<div class="toast" id="toast"></div>`, añadir el modal `#systemTeardownModal` (`.sheet` > `.sbox.sbox--danger`) con:
  - Botón cerrar `#btnCloseSystemTeardownModal`
  - Bloque con la frase exacta `#stExpectedPhrase` (`ELIMINAR TODO REGISTRO-NOC`)
  - Input de texto `#stConfirmText` (`autocomplete="off"`, `spellcheck="false"`)
  - Input contraseña `#stSuperadminClave` (`type="password"`, `autocomplete="current-password"`)
  - Banner de estado/progreso/error `#stModalStatus`
  - Botón peligro `#btnConfirmSystemTeardown` (deshabilitado por defecto) y `#btnCancelSystemTeardown`
- En `css/components.css`: añadir estilos coherentes con variables de tema claro/oscuro (`--danger`, `--surface`, `--border`) para `.filter-btn--danger`, `.danger-zone-card`, `.teardown-checklist`, `.teardown-check-item`, `.teardown-phrase-box`, `.teardown-result-card`, `.sbox--danger`.

- [ ] **Step 3: Implement `js/ui/sistemaGestion.js`**

- Control de acceso estricto `isSuperadmin(actorRole)`: si no es `superadmin`, renderizar mensaje de acceso restringido y bloquear `openSystemTeardownModal`.
- Estados internos: `statusData`, `isLoading`, `loadError`, `isExecuting`, `destroyedResult` (si `destroyedResult` está poblado, renderizar la pantalla persistente de éxito con el enlace clickeable `target="_blank" rel="noopener noreferrer"` a `folderUrl`, lista de los 4 archivos con tamaño/MD5 y conteo de KV/D1/Worker eliminados).
- En `renderSistemaGestion()`:
  - Actualiza `#gSectionTitle` = `'Sistema · Respaldo y desmantelamiento'` y `#gSectionSubtitle` con resumen del inventario o estado.
  - Si `destroyedResult` existe: renderiza la tarjeta de finalización `.teardown-result-card` (sin botón destructivo).
  - Si no: renderiza la tarjeta de pre-requisitos (Drive OAuth2, Cloudflare API, Snapshot de código, Base de datos D1 + KV, inventario de tablas/filas/claves, lista de secretos faltantes si `!ready`, botón `Reverificar estado`) + la tarjeta de zona de peligro con botón `[data-sistema-open-teardown]` (`disabled` si `!statusData?.ready || isLoading || isExecuting`).
- En el modal `#systemTeardownModal`:
  - Listener `input` en `#stConfirmText` y `#stSuperadminClave` que habilita `#btnConfirmSystemTeardown` únicamente cuando `stConfirmText.value.trim() === expectedPhrase` y `stSuperadminClave.value.trim() !== ''` y `!isExecuting`.
  - Al pulsar `#btnConfirmSystemTeardown`: deshabilita botones, muestra estado `"Respaldando base de datos y sistema en Google Drive..."`, llama `executeSystemBackupAndDestroy(store.apiBaseUrl, { confirmText, clave })`.
  - Si responde `200 OK`: guarda `destroyedResult`, cierra modal (`force: true`), invoca `onSystemDestroyed(result)` y renderiza el resumen persistente con enlace a Drive.
  - Si falla con `401`: cierra modal e invoca `onUnauthorized()`.
  - Si falla con `TEARDOWN_PARTIAL_FAILURE` y trae `details.backup.folderUrl`: muestra el error junto con el enlace al respaldo en Google Drive en `#stModalStatus` para que el superadmin no pierda el link.
  - Si falla con cualquier otro error (`destructiveStepReached === false`): muestra mensaje claro indicando que **no se eliminó ningún dato**.

---

### Task 7: Integración en `gestionView.js` y `main.js`, pruebas frontend, documentación y cache-busting (`76` → `77`)

**Files:**
- Modify: `js/ui/gestionView.js:30-85,140-185,448-476`
- Modify: `js/main.js:40-75,194-225,307-318,700-725`
- Create: `tests/sistema-gestion.test.js`
- Modify: `docs/CLOUDFLARE_DEPLOY.md`
- Modify: `js/config.js:1`, `js/version.js:2`, `index.html:21-23,1866`, `tecnicos.html:22-24,425`
- Modify: `tests/adminolt-view.test.js`, `tests/ordenes-sae-view.test.js`, `tests/push-notifications.test.js`, `tests/remitir-and-remitidos-view.test.js`, `tests/smartolt-view.test.js`, `tests/tecnicos-portal.test.js`, `tests/ui.test.js`

**Interfaces:**
- Consumes: `initSistemaGestion`, `loadSistemaTeardownStatus`, `renderSistemaGestion`, `resetSistemaGestionState` de `js/ui/sistemaGestion.js`.
- Produces: Integración completa en `#pGestion` + parada limpia de pollers post-desmantelamiento en `js/main.js` + documentación de secretos en `docs/CLOUDFLARE_DEPLOY.md`.

- [ ] **Step 1: Write the failing frontend tests in `tests/sistema-gestion.test.js`**

Tests que verifiquen:
1. Un usuario `admin` no puede activar la pestaña `sistema` ni abrir `#systemTeardownModal`.
2. Como `superadmin`, `loadSistemaTeardownStatus` renderiza checklist de pre-requisitos e inventario; si `ready: false`, el botón `[data-sistema-open-teardown]` aparece deshabilitado y lista los secretos faltantes.
3. Si `ready: true`, abrir el modal mantiene `#btnConfirmSystemTeardown` deshabilitado hasta que `#stConfirmText` coincida exactamente con `'ELIMINAR TODO REGISTRO-NOC'` y `#stSuperadminClave` no esté vacío.
4. Al confirmar, envía `POST .../system/backup-and-destroy` con `{ confirmText, clave }`, invoca `onSystemDestroyed(result)` y renderiza el enlace `https://drive.google.com/drive/folders/...` en `#gList` sin borrar la pantalla de resultado.
5. Si el servidor devuelve error con `destructiveStepReached: false`, muestra el aviso de que no se eliminó ningún dato y mantiene el modal abierto para reintentar o cancelar.
6. Verificación estática de `index.html`: contiene `data-g-tab="sistema" data-superadmin-only="true"`, `#systemTeardownModal`, `#stConfirmText`, `#stSuperadminClave` y `#btnConfirmSystemTeardown`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/sistema-gestion.test.js`
Expected: FAIL (tab `sistema` aún no conectado en `gestionView.js`).

- [ ] **Step 3: Wire `js/ui/gestionView.js` and `js/main.js`**

- En `js/ui/gestionView.js`:
  - Importar `loadSistemaTeardownStatus`, `renderSistemaGestion` desde `./sistemaGestion.js`.
  - Añadir `'sistema'` a `SUPERADMIN_ONLY_TABS = new Set(['remitidos', 'ordenes-sae', 'reportes', 'sistema'])`.
  - En `renderGestionView()`: alternar visibilidad de `.gestion-search-bar` (`document.querySelector('.gestion-search-bar')?.classList?.toggle('is-hidden', activeTab === 'sistema')`) y si `activeTab === 'sistema'` delegar a `renderSistemaGestion(); return;`.
  - En el listener de `#gTabs`: al cambiar a `activeTab === 'sistema'`, llamar `void loadSistemaTeardownStatus()`.
- En `js/main.js`:
  - Importar `initSistemaGestion`, `loadSistemaTeardownStatus`, `resetSistemaGestionState` desde `./ui/sistemaGestion.js`.
  - En `stopAllBackgroundActivity({ preserveSystemDestroyed = false } = {})`: llamar `resetSistemaGestionState({ preserveDestroyedResult: preserveSystemDestroyed })`.
  - En `navigateTo('gestion')`: si `activeSession?.role === AUTH_ROLES.SUPERADMIN`, precargar `void loadSistemaTeardownStatus()`.
  - En `init()`: registrar `initSistemaGestion({ getRole: () => activeSession?.role || '', onSystemDestroyed: () => { clearSessionExpiryTimer(); clearSession(); activeSession = null; stopAllBackgroundActivity({ preserveSystemDestroyed: true }); }, onUnauthorized: () => lockApp({ message: 'Tu sesión fue revocada o expiró. Ingresa tu clave nuevamente.' }) })`.

- [ ] **Step 4: Document secrets setup in `docs/CLOUDFLARE_DEPLOY.md` and bump `APP_VERSION` (`76` → `77`)**

- En `docs/CLOUDFLARE_DEPLOY.md`: añadir sección **"Respaldo en Google Drive y Eliminación de Despliegue (Superadmin)"** explicando:
  - Cómo crear credenciales OAuth2 en Google Cloud Console (alcance `https://www.googleapis.com/auth/drive.file`) específicamente para la cuenta `indriagodiego6@gmail.com` y obtener el `GOOGLE_DRIVE_REFRESH_TOKEN` (indicando que `GOOGLE_DRIVE_FOLDER_ID` es opcional porque si no se define se crea/usa automáticamente la carpeta `Respaldos Registro-NOC` en Mi Unidad de `indriagodiego6@gmail.com`).
  - Cómo crear `CLOUDFLARE_API_TOKEN` con permiso mínimo `Account → Workers Scripts: Edit` y obtener `CLOUDFLARE_ACCOUNT_ID`.
  - Variables para `.dev.vars` local y comandos `npx wrangler secret put ... --name registro-noc` para cuando se decida desplegar.
- Actualizar `APP_VERSION` de `76` a `77` en `js/config.js`, `js/version.js`, `index.html`, `tecnicos.html` y en las aserciones de versión de los 7 tests listados en **Files**.

- [ ] **Step 5: Run full local verification suite (sin desplegar a Cloudflare)**

Run: `node --test tests/*.test.js`
Expected: PASS (0 failures).

Run: `.\node_modules\.bin\cf.cmd build`
Expected: Exit code `0`, generando `dist/client/_internal/system-snapshot.zip` y `dist/client/_internal/system-snapshot.json` dentro del bundle compilado local (sin ejecutar `cf deploy`).

Run: `node scripts/build-system-snapshot.mjs`
Expected: Exit code `0` mostrando `fileCount`, tamaño comprimido y `sha256` sin incluir `.dev.vars` ni `api/config.local.php`.
