# Portal de Técnicos, Gestión de Usuarios y Remisiones Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. **Git rule:** `.agents/rules/no-git-actions.md` strictly forbids all Git commands — omit all `git add`, `git commit`, branch, and worktree steps and leave changes in the working tree.

**Goal:** Implement a separate `/tecnicos` portal with isolated login, technician-scoped Web Push notifications, database-backed user/key management in Gestión (with a `superadmin` using clave `31241` protected from `admin`), a `derivaciones` persistence model, a "Remitir" action on active reports that finalizes the event, and a new "Remitidos" section in the NOC panel.

**Architecture:** The Cloudflare Worker + D1 backend becomes the source of truth for authentication (`usuarios` + HMAC-SHA256 Bearer tokens) and derivations (`derivaciones` linked to `registros.id` and `usuarios.id`), with MySQL migration parity in `database/migrations/`. Push subscriptions are tagged server-side with `(role, user_id)` so NOC alerts (SAE, AdminOLT, SmartOLT) only reach `role = 'noc'` and derivation pushes only reach the assigned `tecnico_usuario_id`. Technicians use a completely separate Vite multi-page entry (`tecnicos.html` + `js/tecnicos.js`, served at `/tecnicos`) that imports zero NOC views/stores and only calls `/api/auth/*`, `/api/tecnico/derivaciones*`, and `/api/push/*`.

**Tech Stack:** Vanilla ES Modules PWA, Vite 8 (`@cloudflare/vite-plugin`), Cloudflare Workers (`nodejs_compat`), Cloudflare D1 (SQLite) + MySQL migration parity, Web Push (VAPID), Node native test runner (`node --test`).

**Spec:** User requirements in this conversation + attached `derivaciones` SQL schema dump.

## Global Constraints

- **No Git actions:** Never run any `git` command (`.agents/rules/no-git-actions.md`).
- **Windows shell:** Run tests via `node --test` (not `npm test`, since PowerShell blocks `.ps1` shims) and builds via `node ./node_modules/vite/bin/vite.js build` or `.\node_modules\.bin\cf.cmd build`.
- **Superadmin invariant:** Seeded `superadmin` has initial clave `"31241"`. Role `admin` must never see, create, edit, rotate keys for, deactivate, or delete any `superadmin` user (HTTP `403`, code `FORBIDDEN_SUPERADMIN`).
- **Technician isolation:** `/tecnicos` must load zero NOC modules and make zero HTTP requests to `/api/noc/ordenes`, `/api/adminolt/status`, `/api/smartolt/status`, `/api/registros`, `/api/catalogs`, `/api/cierres`, or `/api/ordenes-sae`. The Worker must also return `403 FORBIDDEN_ROLE` if a `tecnico` token calls any of those endpoints.
- **Technician push isolation:** A technician session must never receive Web Push notifications for SAE, AdminOLT, SmartOLT, general NOC events, or derivations assigned to other technicians — only derivations remitted to their own `user_id`.
- **Database schema (`derivaciones`):** Must preserve all columns from the provided schema (`id`, `registro_id` FK `registros(id) ON DELETE CASCADE ON UPDATE CASCADE`, `observacion_derivacion`, `fecha_derivacion`, `area_derivada`, `registro_area_derivada`, `observacion_area`) and add `remitido_por`, `estado` (`PENDIENTE` | `EN_PROCESO` | `RESUELTO`), `tecnico_usuario_id` (FK `usuarios(id) ON DELETE SET NULL`), and `correlativo`.
- **Remitir workflow:** Active reports in the Reportes table (`#list`, `js/ui/liveView.js`) get a "Remitir" button; submitting atomically finalizes the event (`estado = 'FINALIZACION'` in `registros`), inserts the row in `derivaciones`, pushes to the assigned technician, and exposes the remitted report in the new "Remitidos" section (`#pRemitidos`).
- **Cache-busting compatibility:** Keep `?v=74` consistent with existing tests unless intentionally updating version assertions across `tests/`.
- **Backward compatibility for existing default PINs:** Seed `admin` with clave `"wave2026"`, `analista` with clave `"wave123"`, and `superadmin` with clave `"31241"` so existing workflows continue working immediately.

## Review Focus

1. **Privilege escalation or superadmin tampering by `admin`:** Direct HTTP calls by an `admin` to `GET /api/usuarios`, `POST /api/usuarios` with `rol: 'superadmin'`, or `PUT`/`DELETE /api/usuarios/<superadminId>` must hide superadmins and reject mutations with `403 FORBIDDEN_SUPERADMIN` (pinned in Task 2).
2. **Cross-role push leakage & shared-device session switching:** Triggering SaePlus/AdminOLT/SmartOLT pushes or remitting to Technician B must deliver 0 pushes to Technician A; re-subscribing the same browser endpoint under a different session must overwrite `(role, user_id)` and logout must unsubscribe (pinned in Task 4 & Task 7).
3. **Technician calling NOC APIs or loading NOC bundles:** A `tecnico` Bearer token requesting any NOC endpoint must receive `403 FORBIDDEN_ROLE`, and booting `/tecnicos` must issue zero requests to non-technician endpoints (pinned in Task 3 & Task 7).
4. **Concurrent or duplicate remissions on finalized events:** Attempting to remit an already `FINALIZACION` report (or two concurrent remit clicks) must return `409 EVENT_ALREADY_FINALIZED` without creating duplicate `FINALIZACION` rows or orphan `derivaciones` (pinned in Task 3).
5. **Deactivated/deleted user with an unexpired 6h token:** Once an admin sets `activo = 0` or deletes a user, any subsequent request using that user's previously issued token must immediately fail with `401 UNAUTHORIZED` (pinned in Task 2).

---

## File Structure

- **Create:** `migrations/0009_usuarios_derivaciones.sql` — D1 schema for `usuarios`, `derivaciones`, `push_subscriptions` scoping columns (`user_id`, `role`), and idempotent default user seeds.
- **Create:** `database/migrations/005_usuarios_derivaciones.sql` — MySQL InnoDB parity migration matching the attached `derivaciones` dump + new columns + `usuarios`.
- **Modify:** `tests/helpers/d1Mock.js` — Apply `0009_usuarios_derivaciones.sql` in test SQLite databases.
- **Create:** `worker/authRepository.js` — Deterministic clave hashing (`sha256` with domain prefix), HMAC-SHA256 Bearer token signing/verification, live DB active-user check, login with portal scope (`'noc'` | `'tecnico'`), and role guards.
- **Create:** `worker/userRepository.js` — CRUD for `usuarios` enforcing `superadmin` invisibility/immutability against `admin`, unique claves, and last-superadmin protection.
- **Create:** `worker/derivacionesRepository.js` — Atomic remit (`createDerivacion`: finalize `registros` + insert `derivaciones`), NOC listing (`listDerivaciones`), active technician destinations (`listActiveTechnicians`), and technician-scoped read/update (`listDerivacionesForTecnico`, `updateDerivacionByTecnico`).
- **Modify:** `worker/pushRepository.js` — Persist `(user_id, role)` on `push_subscriptions`; default `broadcastWebPush` to `targetRole = 'noc'`; add `buildDerivacionPushPayload` and `sendDerivacionPushToTecnico`.
- **Modify:** `worker/router.js` — Mount `/auth/login`, `/auth/me`, `/usuarios`, `/usuarios/:id`, `/derivaciones`, `/derivaciones/destinos`, `/tecnico/derivaciones`, `/tecnico/derivaciones/:id`; enforce `tecnico` block on all NOC routes; require auth on `/push/subscribe`.
- **Modify:** `worker/index.js` & `cloudflare.config.ts` — Rewrite `/tecnicos` and `/tecnicos/` to `/tecnicos.html`; declare `AUTH_TOKEN_SECRET` binding and `runWorkerFirst` rules.
- **Modify:** `js/config.js`, `js/services/auth.js`, `js/services/api.js`, `js/ui/authView.js` — Add `SUPERADMIN`/`TECNICO` roles, `remitidos` page permission, server-backed login, automatic Bearer header injection, and new API client methods.
- **Create:** `js/ui/usuariosGestion.js` — Gestión → Usuarios tab rendering and create/edit/delete/clave-rotation modal logic.
- **Modify:** `js/ui/gestionView.js` — Integrate `usuarios` tab alongside `analistas`, `equipos`, `tipos-falla`.
- **Create:** `js/ui/remitirModal.js` & `js/ui/remitidosView.js` — Remit modal triggered from active reports and full "Remitidos" section with KPIs, filters, and detail modal.
- **Modify:** `js/ui/liveView.js`, `js/main.js`, `index.html`, `css/components.css` — Add "Remitir" button on active rows, sidebar nav + `#pRemitidos`, `#remitirModal`, `#remitidoDetailModal`, `#userModal`, and push unsubscribe on logout.
- **Create:** `tecnicos.html`, `manifest-tecnicos.webmanifest`, `js/services/tecnicoApi.js`, `js/tecnicos.js` — Completely isolated mobile-first technician portal.
- **Modify:** `vite.config.ts`, `sw.js` — Multi-page Vite build (`index.html` + `tecnicos.html`), manifest emission, and `/tecnicos#derivacion=<id>` notification click routing.
- **Tests:** Create `tests/worker-auth-users.test.js`, `tests/worker-derivaciones.test.js`, `tests/worker-push-scoping.test.js`, `tests/remitir-and-remitidos-view.test.js`, `tests/tecnicos-portal.test.js`; update `tests/worker-migrations.test.js` and `tests/auth.test.js`.

---

### Task 1: Database Migrations (`usuarios`, `derivaciones`, Scoped Push) & D1 Mock

**Files:**
- Create: `migrations/0009_usuarios_derivaciones.sql`
- Create: `database/migrations/005_usuarios_derivaciones.sql`
- Modify: `tests/helpers/d1Mock.js:76-101`
- Modify: `tests/worker-migrations.test.js:1-43`

**Interfaces:**
- Produces D1 tables:
  - `usuarios(id, nombre, rol, area, clave_hash UNIQUE, activo, created_at, updated_at)` with `rol IN ('superadmin','admin','analista','tecnico')`
  - `derivaciones(id, registro_id, correlativo, tecnico_usuario_id, observacion_derivacion, fecha_derivacion, area_derivada, remitido_por, estado, registro_area_derivada, observacion_area)` with `estado IN ('PENDIENTE','EN_PROCESO','RESUELTO')`, FK `registro_id -> registros(id) ON DELETE CASCADE ON UPDATE CASCADE`, FK `tecnico_usuario_id -> usuarios(id) ON DELETE SET NULL ON UPDATE CASCADE`
  - `push_subscriptions` extended with `user_id INTEGER DEFAULT NULL REFERENCES usuarios(id) ON DELETE CASCADE` and `role TEXT NOT NULL DEFAULT 'noc'`
- Produces seeded users (idempotent `INSERT OR IGNORE` using deterministic SHA-256 hex of `'registro-noc:clave:v1:' + clave`):
  - `Superadmin` (`rol = 'superadmin'`, clave `'31241'`)
  - `Administrador` (`rol = 'admin'`, clave `'wave2026'`)
  - `Analista NOC` (`rol = 'analista'`, clave `'wave123'`)

- [ ] **Step 1: Update `tests/worker-migrations.test.js` to assert the new tables, columns, foreign keys, and seeded users**

Add assertions to `tests/worker-migrations.test.js` verifying:
- `sqlite_master` table list includes `derivaciones` and `usuarios` (11 tables total when migrations `0001..0009` applied in `d1Mock`).
- `PRAGMA table_info(derivaciones)` contains exact columns: `id`, `registro_id`, `correlativo`, `tecnico_usuario_id`, `observacion_derivacion`, `fecha_derivacion`, `area_derivada`, `remitido_por`, `estado`, `registro_area_derivada`, `observacion_area`.
- `PRAGMA table_info(push_subscriptions)` contains `user_id` and `role`.
- `SELECT rol, nombre, activo FROM usuarios ORDER BY id` returns the 3 seeded users (`superadmin`, `admin`, `analista`) idempotently.

- [ ] **Step 2: Run migration test to verify it fails**

Run: `node --test tests/worker-migrations.test.js`
Expected: FAIL because `derivaciones` and `usuarios` do not exist yet.

- [ ] **Step 3: Create `migrations/0009_usuarios_derivaciones.sql` and `database/migrations/005_usuarios_derivaciones.sql`, and load `0009` in `tests/helpers/d1Mock.js`**

Compute exact SHA-256 hex digests for `'registro-noc:clave:v1:31241'`, `'registro-noc:clave:v1:wave2026'`, and `'registro-noc:clave:v1:wave123'` via `node -e "import('node:crypto').then(c => ['31241','wave2026','wave123'].forEach(k => console.log(k, c.createHash('sha256').update('registro-noc:clave:v1:'+k).digest('hex'))))"` and embed them in the idempotent `INSERT OR IGNORE INTO usuarios` seed statements. Add `ALTER TABLE push_subscriptions ADD COLUMN user_id ...` and `ALTER TABLE push_subscriptions ADD COLUMN role TEXT NOT NULL DEFAULT 'noc'` plus indexes on `derivaciones` and `push_subscriptions(role, user_id)`. Mirror the tables in `database/migrations/005_usuarios_derivaciones.sql` using MySQL `InnoDB` / `utf8mb4_unicode_ci` matching the user's dump. In `tests/helpers/d1Mock.js`, execute `0009_usuarios_derivaciones.sql` inside `if (applyMigrations)`.

- [ ] **Step 4: Run migration test to verify it passes**

Run: `node --test tests/worker-migrations.test.js`
Expected: PASS

---

### Task 2: Worker Authentication & User Management (`superadmin` Protected)

**Files:**
- Create: `worker/authRepository.js`
- Create: `worker/userRepository.js`
- Modify: `worker/router.js` (wire `/auth/login`, `/auth/me`, `/usuarios`, `/usuarios/:id`)
- Modify: `cloudflare.config.ts:21-44` (add `AUTH_TOKEN_SECRET: bindings.secret()`)
- Test: `tests/worker-auth-users.test.js`

**Interfaces:**
- Consumes: D1 `usuarios` table from Task 1; `HttpError` from `worker/errors.js`; `nowCaracasSql` from `worker/mappers.js`; `readScalarString`, `parseRequiredPositiveId` from `worker/catalogRepository.js`.
- Produces in `worker/authRepository.js`:
  - `AUTH_SESSION_TTL_MS = 6 * 60 * 60 * 1000`
  - `hashClave(clave: string): string` — SHA-256 hex of `'registro-noc:clave:v1:' + String(clave).trim()`
  - `signSessionToken(payload: { sub: number, rol: string, nombre: string, area: string|null, iat: number, exp: number }, env): string`
  - `verifySessionToken(token: string, env, nowMs?: number): { sub: number, rol: string, nombre: string, area: string|null, iat: number, exp: number } | null`
  - `loginWithClave(db, env, { clave, scope = 'noc' }): Promise<{ token, user: { id, nombre, rol, area }, createdAt, expiresAt }>` — rejects invalid/inactive clave (`401 INVALID_CREDENTIALS`), rejects `tecnico` on `scope === 'noc'` or non-`tecnico` on `scope === 'tecnico'` (`403 INVALID_PORTAL_ROLE`)
  - `authenticateRequest(request, env, db, { required = false } = {}): Promise<{ userId, nombre, rol, area, token, exp } | null>` — reads `Authorization: Bearer <token>`, verifies HMAC signature & expiry, and queries `SELECT id, nombre, rol, area, activo FROM usuarios WHERE id = ?` so deactivated/deleted users immediately fail with `401 UNAUTHORIZED`
  - `requireRoles(session, allowedRoles: string[]): void` — throws `401` if `!session`, `403 FORBIDDEN_ROLE` if role not in `allowedRoles`
- Produces in `worker/userRepository.js`:
  - `listUsers(db, actorRole: string): Promise<Array<{ id, nombre, rol, area, activo, createdAt, updatedAt }>>` — omits `rol = 'superadmin'` when `actorRole !== 'superadmin'`; NEVER returns `clave_hash`
  - `listActiveTechnicians(db): Promise<Array<{ id, nombre, area }>>`
  - `createUser(db, body, actorRole: string): Promise<UserDto>` — requires `nombre`, `rol`, `clave` (min 4 chars); enforces `403 FORBIDDEN_SUPERADMIN` if `actorRole !== 'superadmin' && rol === 'superadmin'`; `409 DUPLICATE_CLAVE` on duplicate clave
  - `updateUser(db, id, body, actorRole: string, actorUserId?: number): Promise<UserDto>` — blocks `admin` touching `superadmin` target or setting `rol = 'superadmin'` (`403 FORBIDDEN_SUPERADMIN`); optional `clave` updates `clave_hash`; blocks deactivating/demoting the last active `superadmin` (`409 CANNOT_MODIFY_LAST_SUPERADMIN`)
  - `deleteUser(db, id, actorRole: string): Promise<{ id: number }>` — blocks `admin` deleting `superadmin` (`403 FORBIDDEN_SUPERADMIN`); blocks deleting last active `superadmin` (`409 CANNOT_DELETE_LAST_SUPERADMIN`)

- [ ] **Step 1: Write failing tests in `tests/worker-auth-users.test.js`**

Cover:
1. `POST /api/auth/login` with clave `'31241'` (`scope: 'noc'`) succeeds with `rol: 'superadmin'`; `'wave2026'` returns `rol: 'admin'`; `'wave123'` returns `rol: 'analista'`.
2. Creating a `tecnico` user as `admin` works; that technician can log in with `scope: 'tecnico'` and is rejected (`403 INVALID_PORTAL_ROLE`) with `scope: 'noc'`; an `admin` is rejected (`403 INVALID_PORTAL_ROLE`) with `scope: 'tecnico'`.
3. **Review Focus #1:** `admin` calling `GET /api/usuarios` does NOT receive `superadmin` rows; `admin` calling `POST /api/usuarios` with `rol: 'superadmin'` or `PUT`/`DELETE /api/usuarios/<superadminId>` receives `403 FORBIDDEN_SUPERADMIN`; `superadmin` CAN list all users including `superadmin` and manage `admin`/`analista`/`tecnico`.
4. Rotating a user's clave via `PUT /api/usuarios/:id` immediately invalidates the old clave and allows login with the new clave; duplicate clave returns `409 DUPLICATE_CLAVE`; response never contains `clave_hash`.
5. **Review Focus #5:** After deactivating (`activo: 0`) or deleting a technician, calling `GET /api/auth/me` with their still-unexpired Bearer token returns `401 UNAUTHORIZED`.
6. `analista` and `tecnico` calling `/api/usuarios` receive `403 FORBIDDEN_ROLE`.

- [ ] **Step 2: Run auth/users test to verify it fails**

Run: `node --test tests/worker-auth-users.test.js`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `worker/authRepository.js`, `worker/userRepository.js`, wire routes in `worker/router.js`, and add `AUTH_TOKEN_SECRET` binding in `cloudflare.config.ts`**

Use `node:crypto` (`createHash`, `createHmac`, `timingSafeEqual`) for hashing and token signing (fallback secret `'registro-noc-local-dev-secret'` when `env.AUTH_TOKEN_SECRET` is unset). Wire routes in `worker/router.js`:
- `POST /auth/login`
- `GET /auth/me`
- `GET /usuarios`, `POST /usuarios` (`requireRoles(session, ['superadmin', 'admin'])`)
- `PUT /usuarios/:id`, `DELETE /usuarios/:id` (`requireRoles(session, ['superadmin', 'admin'])`)
Also update `/ordenes-sae` authorization in `worker/router.js` to accept either a valid `admin`/`superadmin` Bearer session OR legacy `X-Noc-Role: admin` header so existing `worker-ordenes-sae.test.js` stays green.

- [ ] **Step 4: Run auth/users and router tests to verify they pass**

Run: `node --test tests/worker-auth-users.test.js tests/worker-router.test.js tests/worker-ordenes-sae.test.js`
Expected: PASS

---

### Task 3: Worker `derivaciones` Repository, Atomic Remit & Strict Technician Route Blocking

**Files:**
- Create: `worker/derivacionesRepository.js`
- Modify: `worker/router.js` (wire `/derivaciones`, `/derivaciones/destinos`, `/tecnico/derivaciones`, `/tecnico/derivaciones/:id`; block `tecnico` token from all NOC endpoints)
- Test: `tests/worker-derivaciones.test.js`

**Interfaces:**
- Consumes: `createRegistro`, `findRegistrosByCorrelativo` from `worker/registroRepository.js`; `authenticateRequest`, `requireRoles` from `worker/authRepository.js`; `listActiveTechnicians` from `worker/userRepository.js`; `nowCaracasSql`, `extractCorrelativo`, `formatEventId`, `calculateElapsedSinceStart` from `worker/mappers.js`.
- Produces in `worker/derivacionesRepository.js`:
  - `VALID_DERIVACION_ESTADOS = new Set(['PENDIENTE', 'EN_PROCESO', 'RESUELTO'])`
  - `createDerivacion(db, body, session): Promise<{ derivacion: DerivacionDto, registroFinalizado: object }>`
    - Accepts `{ registroId?, corr?, tecnicoUsuarioId, observacionDerivacion, remitidoPor?, acciones? }`.
    - Resolves the event's rows in `registros`; throws `404 NOT_FOUND` if missing; throws `409 EVENT_ALREADY_FINALIZED` if any row for that correlativo already has `estado = 'FINALIZACION'` (also rejects if a derivation already exists for that `correlativo` with `409 ALREADY_DERIVED`).
    - Validates `tecnicoUsuarioId` refers to an active `usuarios` row with `rol = 'tecnico'`.
    - Creates the `FINALIZACION` row in `registros` via `createRegistro(db, ...)` using the event's base fields (`fecha`, `hora`, `tipoFalla`, `olt`, `tarjeta`, `pon`, `cajaNap`, `coordenadasNap`, `usuarios`, `ticket`), `estado: 'FINALIZACION'`, `analista: remitidoPor`, `observacionActualizacion: 'Remitido a ' + areaDerivada + ': ' + observacionDerivacion`, current Caracas date/time, and calculated duration.
    - Inserts row into `derivaciones` with `registro_id = finalizedRegistro.dbId`, `correlativo`, `tecnico_usuario_id`, `observacion_derivacion`, `fecha_derivacion = nowCaracasSql()`, `area_derivada = tecnico.area || tecnico.nombre`, `remitido_por`, `estado = 'PENDIENTE'`.
  - `listDerivaciones(db, { estado, tecnicoUsuarioId, q, month, limit }): Promise<{ data: DerivacionDto[], stats: { total, pendiente, enProceso, resuelto } }>` — joins `derivaciones` with `registros`, `tipos_de_fallas`, `equipo_hub_olt`, and `usuarios`.
  - `listDerivacionesForTecnico(db, tecnicoUserId: number, { estado, q }): Promise<{ data: DerivacionDto[], stats: { total, pendiente, enProceso, resuelto } }>` — strictly filters `WHERE d.tecnico_usuario_id = ?`.
  - `updateDerivacionByTecnico(db, derivacionId: number, tecnicoUserId: number, { estado, observacionArea }): Promise<DerivacionDto>` — verifies `d.tecnico_usuario_id === tecnicoUserId` (else `404`/`403`), updates `estado` (`EN_PROCESO` | `RESUELTO`), `observacion_area`, and `registro_area_derivada = nowCaracasSql()`.

- [ ] **Step 1: Write failing tests in `tests/worker-derivaciones.test.js`**

Cover:
1. Remitting an active `INICIO` report via `POST /api/derivaciones` (as `analista`) inserts a `FINALIZACION` row (`EV-F-...`) in `registros`, inserts a row in `derivaciones` with `registro_id`, `observacion_derivacion`, `fecha_derivacion`, `area_derivada`, `remitido_por`, `estado = 'PENDIENTE'`, and returns both `data` and `registroFinalizado`.
2. **Review Focus #4:** Remitting the same event a second time (or remitting an already-finalized event) returns `409 EVENT_ALREADY_FINALIZED` and does not insert duplicate `registros` or `derivaciones`.
3. `GET /api/derivaciones` returns all remitted reports for NOC (`analista`, `admin`, `superadmin`) with status stats and filters (`estado`, `tecnico_usuario_id`, `q`, `month`).
4. `GET /api/tecnico/derivaciones` returns ONLY derivations belonging to the authenticated technician (never Technician B's derivations).
5. `PATCH /api/tecnico/derivaciones/:id` lets Technician A set `estado = 'EN_PROCESO'` or `'RESUELTO'` and `observacionArea`, populating `registro_area_derivada`; attempting to patch Technician B's derivation returns `403`/`404`.
6. **Review Focus #3:** Calling `/api/noc/ordenes`, `/api/adminolt/status`, `/api/smartolt/status`, `/api/registros`, `/api/catalogs`, `/api/cierres`, `/api/ordenes-sae`, `/api/usuarios`, or `/api/derivaciones` with a `tecnico` Bearer token returns `403 FORBIDDEN_ROLE`.

- [ ] **Step 2: Run derivaciones test to verify it fails**

Run: `node --test tests/worker-derivaciones.test.js`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `worker/derivacionesRepository.js` and wire routes + technician guard in `worker/router.js`**

In `worker/router.js`:
- At the top of `dispatchApi` (after `OPTIONS` / method checks and `/health` / `/auth/login` / `/push/public-key`), parse optional Bearer session via `authenticateRequest(request, env, db)`.
- If `session?.rol === 'tecnico'` and `routePath` is NOT in `['/auth/me', '/tecnico/derivaciones', '/push/public-key', '/push/subscribe', '/push/unsubscribe']` and does not match `/^\/tecnico\/derivaciones\/[^/]+$/`, immediately return `errorPayload(403, 'Acceso restringido al portal de técnicos', 'FORBIDDEN_ROLE')`.
- Wire:
  - `GET /derivaciones/destinos` (`requireRoles(session, ['superadmin', 'admin', 'analista'])`)
  - `GET /derivaciones` (`requireRoles(session, ['superadmin', 'admin', 'analista'])`)
  - `POST /derivaciones` (`requireRoles(session, ['superadmin', 'admin', 'analista'])`)
  - `GET /tecnico/derivaciones` (`requireRoles(session, ['tecnico'])`)
  - `PATCH /tecnico/derivaciones/:id` (`requireRoles(session, ['tecnico'])`)

- [ ] **Step 4: Run derivaciones and router tests to verify they pass**

Run: `node --test tests/worker-derivaciones.test.js tests/worker-router.test.js`
Expected: PASS

---

### Task 4: Scoped Web Push Notifications (`worker/pushRepository.js`, `sw.js`)

**Files:**
- Modify: `worker/pushRepository.js:27-350`
- Modify: `worker/router.js` (pass authenticated session to `upsertPushSubscription`, trigger `sendDerivacionPushToTecnico` in `POST /derivaciones`)
- Modify: `sw.js:53-155`
- Test: `tests/worker-push-scoping.test.js`

**Interfaces:**
- Consumes: `authenticateRequest` from `worker/authRepository.js`; `derivacion` DTO from Task 3.
- Produces in `worker/pushRepository.js`:
  - `upsertPushSubscription(db, body, userAgent = '', { userId = null, role = 'noc' } = {})` — persists `user_id` and `role` (`'noc'` | `'tecnico'`) and updates them on `ON CONFLICT(endpoint) DO UPDATE`.
  - `listPushSubscriptions(db, { role = null, userId = null } = {})` — filters by `role` and/or `user_id` in SQL.
  - `broadcastWebPush(db, env, payload, { excludeEndpoint = '', targetRole = 'noc', targetUserId = null, fetchImpl = globalThis.fetch } = {})` — defaults `targetRole` to `'noc'` so SaePlus, AdminOLT, and SmartOLT NEVER hit technician devices.
  - `buildDerivacionPushPayload(derivacion): { title, body, tag, data: { type: 'derivacion', derivacionId, url: '/tecnicos#derivacion=...' } }`
  - `sendDerivacionPushToTecnico(db, env, derivacion, { fetchImpl } = {})` — calls `broadcastWebPush` with `{ targetRole: 'tecnico', targetUserId: derivacion.tecnicoUsuarioId }`.

- [ ] **Step 1: Write failing tests in `tests/worker-push-scoping.test.js`**

Cover (**Review Focus #2**):
1. Subscribe 3 endpoints: NOC analyst (`role = 'noc'`), Technician A (`role = 'tecnico', userId = A`), Technician B (`role = 'tecnico', userId = B`).
2. `processNewNocOrdersForPush`, `processAdminOltStatusChangesForPush`, and `processSmartOltStatusChangesForPush` send pushes ONLY to the NOC endpoint — 0 pushes to Technician A or Technician B.
3. Remitting a report (`POST /api/derivaciones`) to Technician A sends a push with `data.type === 'derivacion'` and `url: '/tecnicos#derivacion=...'` ONLY to Technician A — 0 pushes to NOC analyst and 0 pushes to Technician B.
4. Re-subscribing the same `endpoint` URL after switching from NOC analyst to Technician A updates `(role, user_id)` in `push_subscriptions` so subsequent NOC alerts stop reaching that endpoint.
5. `POST /api/push/subscribe` with a technician token ignores any spoofed `role: 'noc'` in the request body and persists `role = 'tecnico', user_id = session.userId`.
6. Verify `sw.js` resolves `/tecnicos#derivacion=42` to the `/tecnicos` pathname without rewriting it to `/`.

- [ ] **Step 2: Run push scoping test to verify it fails**

Run: `node --test tests/worker-push-scoping.test.js`
Expected: FAIL because `broadcastWebPush` currently notifies all endpoints.

- [ ] **Step 3: Update `worker/pushRepository.js`, `worker/router.js`, and `sw.js`**

In `worker/pushRepository.js`:
- Ensure `ensurePushTables` gracefully adds `user_id` and `role` columns if absent (`PRAGMA table_info(push_subscriptions)`).
- Update `upsertPushSubscription`, `listPushSubscriptions`, `broadcastWebPush`, and add `buildDerivacionPushPayload` + `sendDerivacionPushToTecnico`.
In `worker/router.js`:
- In `POST /push/subscribe`, resolve `session = await authenticateRequest(request, env, db)` (keep backward compatibility if existing unit test calls `/push/subscribe` without token by defaulting to `role: 'noc', userId: null`, while ALWAYS deriving `role`/`userId` from `session` whenever a token is present).
- In `POST /derivaciones`, call `await runBackgroundTask(ctx, sendDerivacionPushToTecnico(db, env, created.derivacion))` when `isPushEnabled(env)`.
In `sw.js`:
- Update `resolveNotificationTargetUrl` so paths starting with `/tecnicos` resolve to `new URL(clean, self.location.origin).href`, and in `notificationclick`, when `data.type === 'derivacion'`, match only windows whose URL pathname starts with `/tecnicos` before opening a new window.

- [ ] **Step 4: Run push tests (new + existing) to verify they pass**

Run: `node --test tests/worker-push-scoping.test.js tests/worker-push.test.js tests/worker-adminolt-push.test.js tests/worker-smartolt-push.test.js`
Expected: PASS

---

### Task 5: NOC Frontend Auth Upgrade & Gestión → Usuarios Tab

**Files:**
- Modify: `js/config.js:8-33`
- Modify: `js/services/auth.js:1-185`
- Modify: `js/services/api.js:64-102` (plus new user & auth API functions)
- Modify: `js/ui/authView.js:1-206`
- Create: `js/ui/usuariosGestion.js`
- Modify: `js/ui/gestionView.js:1-260`
- Modify: `index.html` (`#gTabs` add `Usuarios` tab, add `#userModal`)
- Modify: `tests/auth.test.js`

**Interfaces:**
- Consumes: `/api/auth/login`, `/api/auth/me`, `/api/usuarios`, `/api/usuarios/:id` from Task 2.
- Produces:
  - `js/config.js`: `AUTH_ROLES = { SUPERADMIN: 'superadmin', ADMIN: 'admin', ANALISTA: 'analista', TECNICO: 'tecnico' }`; `ROLE_ALLOWED_PAGES[SUPERADMIN]` & `[ADMIN]` include `'remitidos'`, `'gestion'`, etc.; `ROLE_ALLOWED_PAGES[ANALISTA]` includes `'remitidos'`; `TECNICO_AUTH_STORAGE_KEY = 'nocMovil_tecnico_session'`; `TECNICO_POLL_INTERVAL_MS = 60000`.
  - `js/services/auth.js`: `loginWithClaveApi(apiBase, pin, { scope = 'noc', storage, fetchImpl })`, `getSessionToken({ storage })`, `getRoleLabel(role)` (`'Superadmin' | 'Administrador' | 'Analista' | 'Técnico'`), keeping `loadSession` validating `{ role, token, userId, nombre, createdAt, expiresAt }` (still supporting legacy unit-test sessions without `token` when created via `createSession`).
  - `js/services/api.js`: `requestJson` automatically attaches `Authorization: Bearer <token>` from `getSessionToken()` when present (unless overridden in `headers`); exports `loginAuth`, `fetchAuthMe`, `fetchUsuarios`, `createUsuario`, `updateUsuario`, `deleteUsuario`.
  - `js/ui/usuariosGestion.js`: `initUsuariosGestion({ onUsersChanged })`, `loadUsuariosGestion()`, `renderUsuariosGestion(actorRole)`, `openUsuarioCreateModal(actorRole)`, `openUsuarioEditModal(userId, actorRole)`.

- [ ] **Step 1: Update `tests/auth.test.js` and add unit tests for `superadmin` role, async login, and Gestión → Usuarios UI**

Assert:
- `AUTH_ROLES.SUPERADMIN === 'superadmin'` and `AUTH_ROLES.TECNICO === 'tecnico'`.
- `isPageAllowed('superadmin', 'gestion') === true`, `isPageAllowed('analista', 'remitidos') === true`, `isPageAllowed('analista', 'gestion') === false`.
- `loginWithClaveApi` calls `POST /api/auth/login` with `{ clave, scope: 'noc' }`, persists `{ role, token, userId, nombre, area, createdAt, expiresAt }`, and `requestJson` sends `Authorization: Bearer <token>`.
- `renderUsuariosGestion('admin')` omits `superadmin` option from `#uRol` select; `renderUsuariosGestion('superadmin')` includes it.

- [ ] **Step 2: Run auth tests to verify new assertions fail**

Run: `node --test tests/auth.test.js`
Expected: FAIL on missing `SUPERADMIN` / `loginWithClaveApi`.

- [ ] **Step 3: Implement auth upgrade, API client methods, and `js/ui/usuariosGestion.js` + `js/ui/gestionView.js` + `index.html` markup**

In `index.html`:
- Add `<button type="button" class="filter-btn" data-g-tab="usuarios"><span>Usuarios</span><span class="tab-count" data-gcount="usuarios">0</span></button>` inside `#gTabs`.
- Add `#userModal` sheet with fields: `#uNombre`, `#uRol`, `#uArea`, `#uClave` (with show/hide toggle and hint *"Obligatoria al crear; deja vacío al editar para mantener la actual"*), `#uActivo`, `#btnGuardarUsuario`, `#btnCancelarUsuario`.
In `js/ui/gestionView.js`:
- Allow `activeTab === 'usuarios'` and route rendering, search filtering, and `#btnGestionAdd` to `usuariosGestion.js` when `activeTab === 'usuarios'`.
In `js/ui/authView.js`:
- Make form submit `async`, call `loginWithClaveApi(apiBase, pin, { scope: 'noc' })`, disable submit while in flight, show server error message (e.g. if a technician enters their clave on `/`, display `"Esta clave pertenece al portal de técnicos (/tecnicos)"`).

- [ ] **Step 4: Run auth and API tests to verify they pass**

Run: `node --test tests/auth.test.js tests/api.test.js`
Expected: PASS

---

### Task 6: NOC "Remitir" Button on Active Reports & "Remitidos" Section

**Files:**
- Modify: `js/services/api.js` (add `fetchDerivacionDestinos`, `fetchDerivaciones`, `createDerivacion`)
- Create: `js/ui/remitirModal.js`
- Create: `js/ui/remitidosView.js`
- Modify: `js/ui/liveView.js:56-94, 281-323`
- Modify: `js/main.js` (add `remitidos` page title, nav wiring, `initRemitirModal`, `initRemitidosView`, `loadUsuariosGestion` on `gestion`, push unsubscribe on logout)
- Modify: `index.html` (sidebar nav `data-go="remitidos"`, `<section class="page" id="pRemitidos">`, `#remitirModal`, `#remitidoDetailModal`)
- Modify: `css/components.css` (styles for `.btn-remitir`, `.remitidos-*`, `.usuario-role-pill`)
- Test: `tests/remitir-and-remitidos-view.test.js`

**Interfaces:**
- Consumes: `GET /api/derivaciones/destinos`, `GET /api/derivaciones`, `POST /api/derivaciones` from Task 3; `addLocalRecord`, `getConsolidated`, `markOwnRecord` from `js/state/store.js`.
- Produces:
  - `js/ui/remitirModal.js`: `initRemitirModal({ onRemitted })`, `openRemitirModal(corr)`, `closeRemitirModal()`.
  - `js/ui/remitidosView.js`: `initRemitidosView()`, `loadRemitidos({ manual = false } = {})`, `renderRemitidosView()`.
  - `js/ui/liveView.js`: active rows (`r.estado !== 'FINALIZACION'`) render `<button type="button" class="btn-action btn-remitir" data-action="remitir" data-corr="${corrAttr}">...Remitir</button>`; clicking dispatches `onOpenRemitir(corr)`.

- [ ] **Step 1: Write failing tests in `tests/remitir-and-remitidos-view.test.js`**

Cover:
1. `renderLiveList()` renders the `Remitir` button (`data-action="remitir"`) ONLY on active reports (`INICIO` / `ACTUALIZACION`) and NOT on `FINALIZACION` rows; clicking it invokes `onOpenRemitir(corr)`.
2. Submitting `#remitirModal` calls `POST /api/derivaciones` with `{ registroId, corr, tecnicoUsuarioId, remitidoPor, observacionDerivacion }`, adds the returned `registroFinalizado` to `store` (transitioning the event to `FINALIZACION`), closes the modal, and fires `onRemitted`.
3. `renderRemitidosView()` renders KPI counts (`Total`, `Pendientes`, `En proceso`, `Resueltos`), filters by `estado`, `area_derivada`, and search query, and shows `remitido_por`, `area_derivada`, `observacion_derivacion`, `estado`, `registro_area_derivada`, and `observacion_area` with proper XSS escaping.
4. Verify `index.html` contains `data-go="remitidos"`, `id="pRemitidos"`, `id="remitirModal"`, and `id="remitidoDetailModal"`.

- [ ] **Step 2: Run remitir/remitidos test to verify it fails**

Run: `node --test tests/remitir-and-remitidos-view.test.js`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `remitirModal.js`, `remitidosView.js`, and wire into `liveView.js`, `main.js`, `index.html`, and `css/components.css`**

In `js/main.js`:
- Add `remitidos: 'Remitidos'` to `PAGE_TITLES`.
- When navigating to `'remitidos'`, call `void loadRemitidos({ manual: false })`.
- When navigating to `'gestion'`, call `renderGestionView()`, `loadCatalogsFromApi()`, and `void loadUsuariosGestion()`.
- On `onRemitted` from `initRemitirModal`, call `refreshAllViews()` and `void loadRemitidos({ manual: false })`.
- On logout (`btnLogout`), call `await unsubscribePushOnLogout()` before clearing session so a logged-out browser stops receiving NOC pushes.

- [ ] **Step 4: Run remitir/remitidos and UI tests to verify they pass**

Run: `node --test tests/remitir-and-remitidos-view.test.js tests/ui.test.js`
Expected: PASS

---

### Task 7: Separate Technician Portal Route (`/tecnicos`)

**Files:**
- Create: `tecnicos.html`
- Create: `manifest-tecnicos.webmanifest`
- Create: `js/services/tecnicoApi.js`
- Create: `js/tecnicos.js`
- Modify: `vite.config.ts:6-76` (multi-page `rollupOptions.input`, strip `?v=` on `js/tecnicos.js`, emit `manifest-tecnicos.webmanifest`)
- Modify: `worker/index.js:12-25` (rewrite `/tecnicos` and `/tecnicos/` to `/tecnicos.html` before `env.ASSETS.fetch`)
- Modify: `cloudflare.config.ts:18-20` (`runWorkerFirst: ['/api/*', '/tecnicos', '/tecnicos/']`)
- Test: `tests/tecnicos-portal.test.js`

**Interfaces:**
- Consumes: `POST /api/auth/login` (`scope: 'tecnico'`), `GET /api/auth/me`, `GET /api/tecnico/derivaciones`, `PATCH /api/tecnico/derivaciones/:id`, `GET /api/push/public-key`, `POST /api/push/subscribe`, `POST /api/push/unsubscribe`.
- Produces:
  - Standalone route `/tecnicos` serving `tecnicos.html` + `js/tecnicos.js`.
  - `js/services/tecnicoApi.js`: `loginTecnico(apiBase, clave, fetchImpl)`, `fetchTecnicoMe(apiBase, token, fetchImpl)`, `fetchTecnicoDerivaciones(apiBase, token, params, fetchImpl)`, `updateTecnicoDerivacion(apiBase, token, id, payload, fetchImpl)`, `fetchTecnicoPushPublicKey(apiBase, fetchImpl)`, `subscribeTecnicoPush(apiBase, token, sub, fetchImpl)`, `unsubscribeTecnicoPush(apiBase, token, endpoint, fetchImpl)`.
  - `js/tecnicos.js`: isolated controller with:
    - Login gate (`#tecAuthGate`, `#tecAuthForm`, `#tecPinInput`) storing session in `TECNICO_AUTH_STORAGE_KEY`.
    - Header showing technician's `nombre` / `area`, Push toggle button (`#btnTecPush`), Refresh button, Theme toggle, and Logout button (which unsubscribes push + clears session).
    - Filter chips (`Pendientes`, `En proceso`, `Resueltos`, `Todos`) and search input.
    - Mobile-first cards showing event ID, tipo de falla, equipo/OLT, tarjeta/PON/caja NAP, usuarios afectados, `remitido_por`, `fecha_derivacion`, `observacion_derivacion`, direct Google Maps button when `coordenadas` is present (`https://www.google.com/maps?q=...`), and action modal to update `estado` (`EN_PROCESO` | `RESUELTO`) + `observacion_area`.
    - Lightweight 60s poll ONLY of `GET /api/tecnico/derivaciones`, plus immediate refresh on SW `NOC_PUSH_RECEIVED` when `data.type === 'derivacion'`.

- [ ] **Step 1: Write failing tests in `tests/tecnicos-portal.test.js`**

Cover (**Review Focus #2 & #3**):
1. Worker routing test: `GET /tecnicos` and `GET /tecnicos/` rewrite to `/tecnicos.html` when invoking `env.ASSETS.fetch`.
2. Static isolation audit: assert `js/tecnicos.js` and `js/services/tecnicoApi.js` contain ZERO imports or string references to `nocView`, `adminOltView`, `smartOltView`, `liveView`, `overviewView`, `cierreView`, `exportView`, `gestionView`, `ordenesSaeView`, `/noc/ordenes`, `/adminolt/status`, `/smartolt/status`, `/registros`, `/catalogs`, `/cierres`, `/ordenes-sae`.
3. Runtime isolation test: authenticating on `/tecnicos` and loading the inbox calls ONLY `/api/auth/login` (with `scope: 'tecnico'`) and `/api/tecnico/derivaciones` — assert every `fetch` URL called is strictly within `/api/auth/*`, `/api/tecnico/derivaciones*`, or `/api/push/*`.
4. Technician updating a derivation calls `PATCH /api/tecnico/derivaciones/:id` with `{ estado, observacionArea }` and re-renders the updated status + `observacion_area`.
5. Technician logout calls `/api/push/unsubscribe` (when push active) and clears `TECNICO_AUTH_STORAGE_KEY`.

- [ ] **Step 2: Run tecnicos portal test to verify it fails**

Run: `node --test tests/tecnicos-portal.test.js`
Expected: FAIL with module not found.

- [ ] **Step 3: Create `tecnicos.html`, `manifest-tecnicos.webmanifest`, `js/services/tecnicoApi.js`, `js/tecnicos.js`, and update `vite.config.ts`, `worker/index.js`, `cloudflare.config.ts`**

Reuse existing `css/variables.css`, `css/layout.css`, `css/components.css` so `/tecnicos` matches the exact visual identity and dark mode of Registro-NOC while loading ZERO NOC scripts. In `tecnicos.html`, include an iOS PWA push hint banner when `isIosMobileDevice() && !isStandaloneDisplayMode()`.

- [ ] **Step 4: Run tecnicos portal and router tests to verify they pass**

Run: `node --test tests/tecnicos-portal.test.js tests/worker-router.test.js`
Expected: PASS

---

### Task 8: Full Verification & Production Build Check

**Files:**
- Verify all modified and created files without running any Git commands.

- [ ] **Step 1: Run the complete test suite**

Run: `node --test`
Expected: All new tests (`worker-migrations`, `worker-auth-users`, `worker-derivaciones`, `worker-push-scoping`, `remitir-and-remitidos-view`, `tecnicos-portal`, `worker-router`, `worker-push`, `auth`, `api`, `ui`) PASS. Note any pre-existing unrelated failures (such as the pre-existing `id="authRoleBadge"` check in `tests/auth.test.js` if not addressed in Task 5).

- [ ] **Step 2: Run Vite / Cloudflare build to verify multi-page bundling**

Run: `node ./node_modules/vite/bin/vite.js build`
Expected: Exits 0 and emits both `index.html` and `tecnicos.html` (plus `manifest-tecnicos.webmanifest` and `sw.js`) in `dist/client/` (or configured output dir) without bundling NOC views into `tecnicos` entry chunk.

- [ ] **Step 3: Document deployment steps for the user**

Remind the user (without running production deploy commands) of the two Cloudflare steps needed when ready to deploy:
1. Apply migration `0009_usuarios_derivaciones.sql` to D1 (`.\node_modules\.bin\cf.cmd d1 migrations apply <DB_ID> --dir ./migrations`).
2. Configure `AUTH_TOKEN_SECRET` secret in Cloudflare Workers (`.\node_modules\.bin\cf.cmd secret put AUTH_TOKEN_SECRET`).
