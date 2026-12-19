# Historial de Notificaciones en Gestión (Admin / Superadmin) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Regla del proyecto:** Omitir todos los pasos de Git (`git add`, `git commit`, ramas o worktrees) conforme a `.agents/rules/no-git-actions.md`.

**Goal:** Integrar una sub-pestaña **Notificaciones** dentro de la sección **Gestión** (`#pGestion`, Opción B), accesible exclusivamente para los roles `admin` y `superadmin`, con filtros combinables, búsqueda textual, paginación real en backend, modal de inspección JSON con enlace a Remitidos y exportación JSON filtrada.

**Architecture:** Se amplía el endpoint existente `GET /api/notificaciones` (en Cloudflare Worker y en paridad PHP/MySQL) para soportar búsqueda textual (`q`), paginación real (`page`, `total` con `COUNT(*)`, `totalPages`, `hasMore`) y blindaje de alcance por rol (`analista` acotado estrictamente a su polling `categoria=operaciones&destino=noc`; `admin` y `superadmin` con acceso completo). En frontend se añade un módulo dedicado `js/ui/notificacionesGestion.js` siguiendo el mismo patrón arquitectónico de `usuariosGestion.js` y `remitidosGestion.js`, integrado como sub-pestaña dentro de `#pGestion` y acompañado de un modal de detalle `#notifDetailModal`.

**Tech Stack:** Vanilla JS (ES Modules), Cloudflare Workers + D1 (SQLite), PHP 8.2 + PDO (MySQL/SQLite parity), Node.js built-in test runner (`node --test`), Vite / `cf build`.

**Spec:** Requisitos acordados en conversación (Opción B: sub-pestaña dentro de `#pGestion` visible para `admin` y `superadmin`, reutilizando la tabla `notificaciones` de la migración `0012` / `007`).

## Global Constraints

- Prohibido ejecutar cualquier comando de Git (`.agents/rules/no-git-actions.md`).
- Mantener paridad estricta entre Cloudflare Worker (`worker/*`) y PHP (`api/src/*`).
- Mantener intacto el aislamiento estático de `/tecnicos` auditado por `tests/tecnicos-portal.test.js`.
- Mantener compatibilidad hacia atrás con el polling operativo de `remitidosView.js` (`GET /api/notificaciones?categoria=operaciones&destino=noc&limit=100`).
- Todos los textos visibles al usuario en español, escapando contenido dinámico con `escapeHtml`.
- Al finalizar los cambios de frontend, incrementar `APP_VERSION` (`75` → `76`) en todos los puntos de cache-busting y validar `node --test tests/*.test.js` + `.\node_modules\.bin\cf.cmd build`.

## Review Focus

1. **Escalada de privilegios por `analista` en `GET /api/notificaciones`:** Un `analista` que llame sin parámetros o pida `destino=tecnico` / `categoria=sae` nunca debe ver historial administrativo (`403 FORBIDDEN_ROLE` si pide un filtro fuera de `operaciones`/`noc`, y forzar `categoria=operaciones` + `destino=noc` si los omite). → Cubierto en Task 2.
2. **Caracteres comodín SQL (`%`, `_`, `\`) en la búsqueda `q`:** Buscar `%` o `_` no debe coincidir con toda la tabla ni lanzar error SQL; deben escaparse con `ESCAPE '\'`. → Cubierto en Task 1.
3. **Respuestas fuera de orden (race condition) al cambiar filtros o paginar rápido:** Si una petición lenta anterior responde después de un cambio de filtro/página o tras cerrar sesión, debe descartarse mediante `requestEpoch`. → Cubierto en Task 4.
4. **Exportación JSON filtrada cuando el total supera una página (`pageSize = 25`):** Pulsar "Exportar JSON" en la página 1 de 60 resultados debe consultar `limit: 1000` con los filtros activos (`categoria`, `destino`, `month`, `date`, `q`), no exportar solo los 25 elementos visibles. → Cubierto en Task 4.
5. **Frontera de roles en `#pGestion` (`admin` vs `superadmin` vs `analista`):** `admin` y `superadmin` ven y usan la sub-pestaña `Notificaciones` (con `#btnGestionAdd` oculto en esa pestaña), mientras `admin` sigue bloqueado en `SUPERADMIN_ONLY_TABS` (`remitidos`, `ordenes-sae`, `reportes`) y al volver a `analistas`/`usuarios` se restaura `#btnGestionAdd` y el placeholder de `#gSearch`. → Cubierto en Task 5.

---

## File Structure

- **Modify:** `worker/notificacionesRepository.js` — Añadir filtro textual `q` (con escape `LIKE ... ESCAPE '\'`), parámetro `page`, consulta `COUNT(*)` real y metadatos de paginación (`total`, `page`, `limit`, `totalPages`, `hasMore`).
- **Modify:** `api/src/NotificacionesRepository.php` — Paridad exacta de `q`, `page`, `COUNT(*)` y metadatos de paginación para SQLite y MySQL.
- **Modify:** `worker/router.js` — Pasar `q` y `page` en `GET /notificaciones`, devolver metadatos de paginación y restringir el alcance del rol `analista` a `categoria=operaciones&destino=noc`.
- **Modify:** `api/src/Router.php` — Paridad exacta del alcance por rol y respuesta paginada en `GET /notificaciones`.
- **Modify:** `js/services/api.js` — Extender `fetchNotificaciones` con `q`, `page` y retorno `{ ok, data, maxId, total, page, limit, totalPages, hasMore }`.
- **Create:** `js/ui/notificacionesGestion.js` — Módulo autocontenido para la sub-pestaña **Notificaciones** en Gestión (filtros, tabla paginada, búsqueda con debounce, modal de detalle JSON `#notifDetailModal`, copia al portapapeles, enlace a Remitidos y exportación JSON filtrada).
- **Modify:** `index.html` — Añadir botón `data-g-tab="notificaciones"` en `#gTabs` (visible para `admin` y `superadmin`) y modal `#notifDetailModal`.
- **Modify:** `css/components.css` — Estilos de barra de filtros, badges por categoría/destino, filas del historial, barra de paginación y bloque `<pre class="notif-json-pre">` (modo claro y oscuro).
- **Modify:** `js/ui/gestionView.js` — Registrar tab `notificaciones`, ocultar `#btnGestionAdd` en tabs de solo lectura (`NO_ADD_TABS`), sincronizar contador y delegar render/búsqueda/carga a `notificacionesGestion.js`.
- **Modify:** `js/main.js` — Inicializar `initNotificacionesGestion` (con callback `onOpenRemitido`), precargar al entrar a `gestion` y limpiar estado en `stopAllBackgroundActivity`.
- **Modify (cache-busting):** `js/config.js`, `js/version.js`, `index.html`, `tecnicos.html` (bump `75` → `76`) y aserciones de versión en tests existentes.
- **Create / Modify Tests:** `tests/worker-notificaciones-history.test.js`, `tests/notificaciones-gestion.test.js`, `tests/api.test.js`, `tests/php/AuthAndDerivacionesTest.php`.

---

### Task 1: Búsqueda textual `q` y paginación real en `notificacionesRepository` (Worker + PHP)

**Files:**
- Modify: `worker/notificacionesRepository.js:202-321`
- Modify: `api/src/NotificacionesRepository.php:248-355`
- Create: `tests/worker-notificaciones-history.test.js`
- Modify: `tests/php/AuthAndDerivacionesTest.php`

**Interfaces:**
- Consumes: Tabla `notificaciones` creada por `ensureNotificacionesTable(db)` / `NotificacionesRepository::ensureSchema($pdo)`.
- Produces:
  - Worker: `listNotificaciones(db, { destino, destinoRol, categoria, tipo, month, date, sinceId, since_id, q, page, limit })` → `Promise<{ data: Array, maxId: number, total: number, page: number, limit: number, totalPages: number, hasMore: boolean }>`
  - PHP: `NotificacionesRepository::listNotificaciones(PDO $pdo, array $filters = []): array` con exactamente las mismas claves (`data`, `maxId`, `total`, `page`, `limit`, `totalPages`, `hasMore`).

- [ ] **Step 1: Write failing tests for pagination, `COUNT(*)`, `q` search, and SQL wildcard escaping**

Crear `tests/worker-notificaciones-history.test.js` usando `createD1Mock({ applyMigrations: true, applySeeds: true })` y `saveNotificacion` / `listNotificaciones` de `worker/notificacionesRepository.js` con tres casos:
1. `paginates results with real COUNT(*) total, totalPages, and hasMore`: inserta 5 notificaciones, consulta `{ limit: 2, page: 1 }`, `{ limit: 2, page: 2 }` y `{ limit: 2, page: 3 }`; verifica `total === 5`, `totalPages === 3`, `hasMore === true/true/false`, `data.length === 2/2/1` y orden descendente por `id` sin duplicados entre páginas.
2. `rejects invalid page values with 400 INVALID_FILTER`: verifica que `page: '0'`, `page: '-1'` y `page: 'abc'` lancen `HttpError` con `status === 400` y `code === 'INVALID_FILTER'`.
3. `filters by case-insensitive q across titulo, mensaje, actor_nombre, correlativo, tipo, and escapes SQL wildcards`: inserta notificaciones con título `"Corte 100% fibra"`, actor `"Carlos Pérez"`, correlativo `"CORR-77"` y otro registro sin coincidencias; verifica que `q: 'carlos'` devuelve solo 1, `q: 'corr-77'` devuelve solo 1 y `q: '100%'` devuelve únicamente `"Corte 100% fibra"` (no todos los registros).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/worker-notificaciones-history.test.js`
Expected: FAIL (`page`/`q` no aplicados y `totalPages`/`hasMore` son `undefined`).

- [ ] **Step 3: Implement `q`, `page`, `OFFSET`, and `COUNT(*)` in `worker/notificacionesRepository.js`**

En `listNotificaciones(db, filters = {})`:
- Añadir helper `escapeLikeLiteral(text)` que escapa `\`, `%` y `_` anteponiendo `\`.
- Leer `q = readScalarString(filters?.q, 'q').trim()`; si no está vacío, añadir condición:
  `(LOWER(titulo) LIKE ? ESCAPE '\' OR LOWER(mensaje) LIKE ? ESCAPE '\' OR LOWER(COALESCE(actor_nombre, '')) LIKE ? ESCAPE '\' OR LOWER(COALESCE(correlativo, '')) LIKE ? ESCAPE '\' OR LOWER(tipo) LIKE ? ESCAPE '\')` con el patrón `%${escapeLikeLiteral(q.toLowerCase())}%`.
- Leer `rawPage = readScalarString(filters?.page, 'page')`; validar `/^\d+$/` y `>= 1` (si no, `HttpError(400, 'El parámetro page es inválido', 'INVALID_FILTER', { field: 'page' })`); por defecto `page = 1`.
- Calcular `offset = (page - 1) * limit`.
- Ejecutar en paralelo `SELECT * FROM notificaciones [WHERE ...] ORDER BY id DESC LIMIT ? OFFSET ?`, `SELECT COUNT(*) AS total_count FROM notificaciones [WHERE ...]` y `SELECT COALESCE(MAX(id), 0) AS max_id FROM notificaciones [maxWhere...]`.
- Devolver `{ data: items, maxId, total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)), hasMore: page * limit < total }`.

- [ ] **Step 4: Replicate exact parity in `api/src/NotificacionesRepository.php` and update `tests/php/AuthAndDerivacionesTest.php`**

- En `NotificacionesRepository::listNotificaciones`: añadir la misma validación de `page` (400 `INVALID_FILTER`), filtro `q` con `ESCAPE '\'` (en PDO usar parámetros nombrados `:q_like` escapando `\`, `%`, `_`), `LIMIT {$limit} OFFSET {$offset}`, `SELECT COUNT(*) AS total_count` y retornar `total`, `page`, `limit`, `totalPages`, `hasMore`.
- En `tests/php/AuthAndDerivacionesTest.php`: añadir verificación de paginación (`page`, `total`, `totalPages`, `hasMore`) y búsqueda `q` con `%` literal.

- [ ] **Step 5: Run tests to verify they pass**

Run: `node --test tests/worker-notificaciones-history.test.js tests/worker-derivaciones.test.js`
Expected: PASS (0 failures).

---

### Task 2: Blindaje de roles y parámetros `q` / `page` en `GET /api/notificaciones` (Worker + PHP)

**Files:**
- Modify: `worker/router.js:555-575`
- Modify: `api/src/Router.php:517-529`
- Modify: `tests/worker-notificaciones-history.test.js`
- Modify: `tests/php/AuthAndDerivacionesTest.php`

**Interfaces:**
- Consumes: `listNotificaciones` (Task 1) y `requireRoles(session, ['superadmin', 'admin', 'analista'])`.
- Produces: Respuesta HTTP `200` de `GET /api/notificaciones`:
  `{ ok: true, data, maxId, total, page, limit, totalPages, hasMore }`.
  Reglas de rol:
  - `superadmin` y `admin`: todos los filtros libres (`q`, `page`, `limit`, `destino`, `categoria`, `tipo`, `month`, `date`, `since_id`).
  - `analista`: si envía `destino` distinto de `'noc'` o `categoria` distinta de `'operaciones'` → `403 FORBIDDEN_ROLE`; en caso contrario se fuerzan `destino = 'noc'` y `categoria = 'operaciones'` aunque se hayan omitido.
  - `tecnico`: `403 FORBIDDEN_ROLE` (sin cambios).

- [ ] **Step 1: Write failing router tests for role scoping and paginated response**

Agregar en `tests/worker-notificaciones-history.test.js` un `describe('GET /api/notificaciones role scoping & pagination')` llamando a `worker.fetch` con sesiones `superadmin`, `admin`, `analista` y `tecnico` tras sembrar 1 notificación `operaciones`/`noc`, 1 `derivacion`/`tecnico` y 1 `adminolt`/`noc`:
1. `admin` y `superadmin` en `GET /api/notificaciones?limit=2&page=1` reciben `200`, `total === 3`, `data.length === 2`, `totalPages === 2`, `hasMore === true`; y en `GET /api/notificaciones?destino=tecnico&q=remitido` reciben solo la derivación.
2. `analista` en `GET /api/notificaciones` (sin filtros) recibe `200` pero **únicamente** la notificación `operaciones`/`noc` (`total === 1`).
3. `analista` en `GET /api/notificaciones?categoria=adminolt` o `GET /api/notificaciones?destino=tecnico` recibe `403` con `code === 'FORBIDDEN_ROLE'`.
4. `analista` en `GET /api/notificaciones?categoria=operaciones&destino=noc&limit=100` recibe `200` (polling intacto).
5. `tecnico` recibe `403`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/worker-notificaciones-history.test.js`
Expected: FAIL (`analista` hoy recibe las 3 notificaciones y `403` no se dispara para `categoria=adminolt`).

- [ ] **Step 3: Update `GET /notificaciones` handler in `worker/router.js` and `api/src/Router.php`**

- En ambos routers, tras `requireRoles(session, ['superadmin', 'admin', 'analista'])`:
  - Leer `requestedCategoria` y `requestedDestino` (normalizados en minúsculas).
  - Si `session.rol === 'analista'`:
    - Si `requestedDestino !== '' && requestedDestino !== 'noc'` o `requestedCategoria !== '' && requestedCategoria !== 'operaciones'`, lanzar `HttpError(403, 'Solo administradores pueden consultar el historial completo de notificaciones', 'FORBIDDEN_ROLE')` (PHP: `HttpException(403, ..., 'FORBIDDEN_ROLE')`).
    - Forzar `effectiveDestino = 'noc'` y `effectiveCategoria = 'operaciones'`.
  - Pasar `q` y `page` a `listNotificaciones`.
  - Retornar `{ ok: true, data, maxId, total, page, limit, totalPages, hasMore }`.
- Actualizar `tests/php/AuthAndDerivacionesTest.php` con las mismas aserciones de `analista` vs `admin`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/worker-notificaciones-history.test.js tests/worker-derivaciones.test.js tests/worker-router.test.js`
Expected: PASS (0 failures).

---

### Task 3: Cliente `fetchNotificaciones` actualizado en `js/services/api.js`

**Files:**
- Modify: `js/services/api.js:554-580`
- Modify: `tests/api.test.js`

**Interfaces:**
- Consumes: `GET /api/notificaciones` (Task 2).
- Produces:
  `fetchNotificaciones(apiBase, { sinceId = '', month = '', date = '', categoria = '', tipo = '', destino = '', q = '', page = '', limit = 200 } = {}, fetchImpl = globalThis.fetch)` → `Promise<{ ok: boolean, data: Array, maxId: number, total: number, page: number, limit: number, totalPages: number, hasMore: boolean }>`

- [ ] **Step 1: Write failing test in `tests/api.test.js`**

Añadir test `'fetchNotificaciones forwards q and page params and parses pagination metadata'` que verifica que la URL construida incluye `q=fibra`, `page=2`, `limit=25`, `categoria=operaciones`, `destino=noc` y que la respuesta mapea `{ ok: true, data, maxId, total: 60, page: 2, limit: 25, totalPages: 3, hasMore: true }` (y valores por defecto seguros cuando el backend omita algún campo).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/api.test.js`
Expected: FAIL (`q`/`page` no incluidos en query string y `totalPages`/`hasMore` ausentes).

- [ ] **Step 3: Update `fetchNotificaciones` in `js/services/api.js`**

Añadir `q = ''` y `page = ''` a los parámetros y a `buildApiUrl`, y devolver `page`, `limit`, `totalPages`, `hasMore` calculando fallbacks consistentes (`page: Number(body?.page ?? 1)`, `limit: Number(body?.limit ?? limit)`, `totalPages: Number(body?.totalPages ?? 1)`, `hasMore: Boolean(body?.hasMore)`).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/api.test.js`
Expected: PASS (0 failures).

---

### Task 4: Módulo `js/ui/notificacionesGestion.js` y modal `#notifDetailModal`

**Files:**
- Create: `js/ui/notificacionesGestion.js`
- Create: `tests/notificaciones-gestion.test.js`

**Interfaces:**
- Consumes:
  - `AUTH_ROLES` de `../config.js`
  - `fetchNotificaciones` de `../services/api.js` (Task 3)
  - `buildNotificacionesJson`, `buildNotificacionesExportFilename` de `../domain/export.js`
  - `escapeHtml` de `../domain/formatters.js`
  - `loadSession` de `../services/auth.js`, `store` de `../state/store.js`, `$`, `showToast` de `./dom.js`, `renderIcon` de `./icons.js`
- Produces:
  - `initNotificacionesGestion({ getRole, onOpenRemitido, onUnauthorized, fetchNotificacionesImpl, debounceMs } = {})`
  - `loadNotificacionesGestion({ page, resetPage } = {})` → `Promise<boolean>`
  - `renderNotificacionesGestion(actorRole)`
  - `syncNotificacionesGestionCountBadge(actorRole)`
  - `handleNotificacionesGestionSearch()`
  - `openNotificacionDetailModal(notifId, actorRole)` → `boolean`
  - `closeNotificacionDetailModal()`
  - `resetNotificacionesGestionState()`
  - `getNotificacionesGestionState()` → `{ items, total, page, pageSize, totalPages, hasMore, categoria, destino, month, date, isLoading, loadError }`

- [ ] **Step 1: Write failing tests in `tests/notificaciones-gestion.test.js`**

Siguiendo el harness de DOM mock de `tests/remitidos-gestion.test.js`, crear tests para:
1. **Acceso por rol**: `admin` y `superadmin` renderizan la tabla, controles de filtro y badge `[data-gcount="notificaciones"]` con el `total` real; `analista` muestra mensaje de acceso restringido y badge `'0'`.
2. **Filtros y paginación**: cambiar `categoria`, `destino`, `month`, `date` reinicia `page = 1` y llama `fetchNotificaciones` con esos filtros; pulsar `Siguiente` llama `page = 2`; `Anterior` está deshabilitado en página 1 y `Siguiente` cuando `hasMore === false`.
3. **Race condition (`requestEpoch`)**: dos llamadas solapadas donde la primera resuelve después de la segunda — el estado final conserva la respuesta de la segunda petición (y `resetNotificacionesGestionState()` invalida peticiones en vuelo).
4. **Modal de detalle `#notifDetailModal`**: al abrir una notificación con `derivacionId: 42`, muestra el JSON formateado en `#ndPayload`, muestra `#btnNotifOpenRemitido` y al pulsarlo invoca `onOpenRemitido(42)`; para una notificación sin `derivacionId` (ej. `adminolt`), oculta `#btnNotifOpenRemitido`.
5. **Exportación JSON filtrada (`limit: 1000`)**: estando en página 1 (`pageSize = 25`, `total = 60`) con `categoria = 'operaciones'`, al disparar `data-notif-action="export"` llama `fetchNotificaciones` con `{ categoria: 'operaciones', limit: 1000, page: 1 }` (respetando también `destino`, `month`, `date`, `q`) y dispara descarga `.json` con nombre generado por `buildNotificacionesExportFilename`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/notificaciones-gestion.test.js`
Expected: FAIL (`Cannot find module '../js/ui/notificacionesGestion.js'`).

- [ ] **Step 3: Implement `js/ui/notificacionesGestion.js`**

Implementar el módulo respetando:
- `PAGE_SIZE = 25`, `EXPORT_LIMIT = 1000`, `DEFAULT_SEARCH_DEBOUNCE_MS = 250`.
- `isAdminOrSuperadmin(actorRole)` valida `role === AUTH_ROLES.ADMIN || role === AUTH_ROLES.SUPERADMIN`.
- Metadata visual de categorías (`operaciones`, `derivacion`, `sae`, `adminolt`, `smartolt`, `registro`) y destinos (`noc` → `'NOC'`, `tecnico` → `'Operaciones'`).
- Renderizado dentro de `#gList`:
  - Barra de filtros `.gestion-notif-filter-bar` con `select[data-notif-filter="categoria"]`, `select[data-notif-filter="destino"]`, `input[type="month"][data-notif-filter="month"]`, `input[type="date"][data-notif-filter="date"]`, botones `Actualizar` (`data-notif-action="refresh"`), `Limpiar` (`data-notif-action="clear"`) y `Exportar JSON` (`data-notif-action="export"`).
  - Cabecera + filas `.notif-gestion-row` mostrando `#id`, fecha/hora, badges de categoría y destino, título + mensaje, actor + correlativo, botón `Ver JSON` (`data-notif-detail="<id>"`).
  - Pie `.notif-pagination-bar` con `Mostrando X–Y de Z` + botones `Anterior` (`data-notif-page="prev"`) y `Siguiente` (`data-notif-page="next"`).
- Delegación de eventos con `bindOnce` sobre `#gList` (`change` para filtros, `click` para detalle, paginación y acciones) y botones de `#notifDetailModal` (`#btnCloseNotifDetailModal`, `#btnCloseNotifDetailFooter`, `#btnNotifCopyJson`, `#btnNotifOpenRemitido`).
- Manejo de error `401` llamando `onUnauthorizedHandler()`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/notificaciones-gestion.test.js`
Expected: PASS (0 failures).

---

### Task 5: Integración en `index.html`, `css/components.css`, `js/ui/gestionView.js` y `js/main.js`

**Files:**
- Modify: `index.html:1160-1177` (botón tab en `#gTabs`) y al final antes de `<div class="toast" id="toast">` (modal `#notifDetailModal`)
- Modify: `css/components.css` (estilos `.gestion-notif-filter-bar`, `.notif-gestion-row`, `.notif-cat-badge`, `.notif-dest-badge`, `.notif-pagination-bar`, `.notif-json-pre`)
- Modify: `js/ui/gestionView.js:1-160, 424-465`
- Modify: `js/main.js:1-130, 189-215, 295-315, 635-700`
- Modify: `tests/notificaciones-gestion.test.js` y `tests/superadmin-gestion.test.js`

**Interfaces:**
- Consumes: Todos los exports de `js/ui/notificacionesGestion.js` (Task 4) y `openRemitidoDetailModal` / `loadRemitidos` existentes en `js/main.js`.
- Produces: Flujo completo end-to-end en **Gestión → Notificaciones** para `admin` y `superadmin`.

- [ ] **Step 1: Write failing integration tests for `#pGestion` tab visibility, `#btnGestionAdd` toggling, and HTML contract**

Añadir tests en `tests/notificaciones-gestion.test.js`:
1. Auditoría de `index.html`: existe `button[data-g-tab="notificaciones"]` dentro de `#gTabs` **sin** atributo `data-superadmin-only`, contiene `[data-gcount="notificaciones"]`, y existe `#notifDetailModal` con `#ndTitle`, `#ndSubtitle`, `#ndMeta`, `#ndMessage`, `#ndPayload`, `#btnNotifOpenRemitido`, `#btnNotifCopyJson`, `#btnCloseNotifDetailModal`, `#btnCloseNotifDetailFooter`.
2. Interacción con `gestionView.js`: con rol `admin`, `setActiveGestionTab('notificaciones')` funciona, `#btnGestionAdd` queda con clase `is-hidden`, `#gSearch` actualiza su placeholder a búsqueda de notificaciones; `setActiveGestionTab('remitidos')` sigue bloqueado para `admin`; volver a `setActiveGestionTab('analistas')` vuelve a mostrar `#btnGestionAdd`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/notificaciones-gestion.test.js`
Expected: FAIL (tab `notificaciones` y `#notifDetailModal` aún no existen en `index.html` ni en `gestionView.js`).

- [ ] **Step 3: Wire HTML, CSS, `gestionView.js`, and `main.js`**

- **`index.html`**:
  - En `#gTabs`, justo después de `data-g-tab="usuarios"` y antes de `data-g-tab="remitidos"`:
    ```html
    <button type="button" class="filter-btn" data-g-tab="notificaciones">
      <span>Notificaciones</span>
      <span class="tab-count" data-gcount="notificaciones">0</span>
    </button>
    ```
  - Antes de `<div class="toast" id="toast">`, añadir `#notifDetailModal` con la estructura `.sheet > .sbox`, encabezado (`#ndTitle`, `#ndSubtitle`, `#btnCloseNotifDetailModal`), grid de metadatos `#ndMeta`, bloque de mensaje `#ndMessage`, bloque `<pre class="notif-json-pre" id="ndPayload"></pre>` y barra de acciones (`#btnNotifOpenRemitido`, `#btnNotifCopyJson`, `#btnCloseNotifDetailFooter`).
- **`css/components.css`**:
  - Añadir estilos responsivos (escritorio y móvil) y compatibles con `[data-theme="dark"]` para `.gestion-notif-filter-bar`, `.notif-gestion-head`, `.notif-gestion-row`, `.notif-cat-badge` (`--operaciones`, `--derivacion`, `--sae`, `--adminolt`, `--smartolt`, `--registro`), `.notif-dest-badge`, `.notif-pagination-bar` y `.notif-json-pre`.
- **`js/ui/gestionView.js`**:
  - Importar `handleNotificacionesGestionSearch`, `loadNotificacionesGestion`, `renderNotificacionesGestion`, `syncNotificacionesGestionCountBadge` de `./notificacionesGestion.js`.
  - Definir `const NO_ADD_TABS = new Set(['notificaciones', ...SUPERADMIN_ONLY_TABS]);` y `const VALID_TABS = new Set([...Object.keys(CATALOG_META), 'usuarios', 'notificaciones', ...SUPERADMIN_ONLY_TABS]);`.
  - Llamar `syncNotificacionesGestionCountBadge()` en `syncTabCounts()`.
  - En `renderGestionView()`: `$('btnGestionAdd')?.classList?.toggle('is-hidden', NO_ADD_TABS.has(activeTab));` y despachar `if (activeTab === 'notificaciones') { renderNotificacionesGestion(); return; }`.
  - En `#gTabs` click: si `activeTab === 'notificaciones'`, invocar `void loadNotificacionesGestion({ resetPage: true });`.
  - En `#gSearch` input: si `activeTab === 'notificaciones'`, invocar `handleNotificacionesGestionSearch();` en lugar de solo `renderGestionView()`.
- **`js/main.js`**:
  - Importar `initNotificacionesGestion`, `loadNotificacionesGestion`, `resetNotificacionesGestionState` de `./ui/notificacionesGestion.js`.
  - En `stopAllBackgroundActivity()`: añadir `resetNotificacionesGestionState();`.
  - En `navigateTo('gestion')`: llamar `void loadNotificacionesGestion({ resetPage: false });` (junto a `void loadUsuariosGestion();`).
  - En `initAppViewsOnce()`: inicializar `initNotificacionesGestion({ getRole: () => activeSession?.role || '', onOpenRemitido: (derivId) => { navigateTo('remitidos'); if (derivId > 0 && !openRemitidoDetailModal(derivId)) { void loadRemitidos({ manual: false }).then((ok) => { if (ok) openRemitidoDetailModal(derivId); }); } }, onUnauthorized: () => lockApp({ message: 'Tu sesión fue revocada o expiró. Ingresa tu clave nuevamente.' }) });`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/notificaciones-gestion.test.js tests/superadmin-gestion.test.js tests/remitidos-gestion.test.js tests/auth.test.js`
Expected: PASS (0 failures).

---

### Task 6: Bump de cache-busting (`75` → `76`) y verificación completa

**Files:**
- Modify: `js/config.js` (`APP_VERSION = '76'`)
- Modify: `js/version.js` (`'76'`)
- Modify: `index.html` (`?v=76`)
- Modify: `tecnicos.html` (`?v=76`)
- Modify (version assertions): `tests/adminolt-view.test.js`, `tests/ordenes-sae-view.test.js`, `tests/push-notifications.test.js`, `tests/remitir-and-remitidos-view.test.js`, `tests/smartolt-view.test.js`, `tests/tecnicos-portal.test.js`, `tests/ui.test.js`

**Interfaces:**
- Consumes: Todos los archivos modificados en Tasks 1–5.
- Produces: Bundle de producción válido y suite de tests en verde.

- [ ] **Step 1: Update `APP_VERSION` from `'75'` to `'76'` across app files and test assertions**

Actualizar las referencias `?v=75` / `'75'` a `'76'` en `js/config.js`, `js/version.js`, `index.html`, `tecnicos.html` y en los 7 archivos de test que verifican la versión sincronizada.

- [ ] **Step 2: Run full Node test suite**

Run: `node --test tests/*.test.js`
Expected: Exit code `0`, 0 failures (incluyendo `tests/tecnicos-portal.test.js`, `tests/worker-notificaciones-history.test.js` y `tests/notificaciones-gestion.test.js`).

- [ ] **Step 3: Run Cloudflare production build**

Run: `.\node_modules\.bin\cf.cmd build`
Expected: Exit code `0`, `Build complete`.
