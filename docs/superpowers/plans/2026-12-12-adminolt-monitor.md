# Sección AdminOLT — Monitoreo de OLTs, ONUs HUB y Notificaciones en Segundo Plano Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Omit ALL Git commands (`git add`, `git commit`, etc.) per `.agents/rules/no-git-actions.md`.

**Goal:** Add a new **AdminOLT** section to Registro-NOC that monitors all AdminOLT OLTs (excluding 4 specified OLTs) with Nombre, Estado actual, ONU's, and Tiempo encendidas, plus 4 specific HUB ONUs with custom display names and live status, refreshing every 60 seconds and sending state-change notifications even when the page is in the background or closed.

**Architecture:** Implement a strictly read-only server-side AdminOLT adapter (`worker/adminOltClient.js` for Cloudflare Workers and `api/src/AdminOltClient.php` for XAMPP/PHP parity) that maintains a persistent Django session (`remember=on`, in-memory `CookieJar`, single-flight mutex, single re-login on expiry), fetches the OLT list via `GET /olt/list/json/` (discarding credentials immediately), resolves live `online` and `uptime_full` via Django Channels WebSocket (`wss://wave.adminolt.com/ws/channel/olt-list-<uuid>/`) + `GET /olt/list-v2/refresh/?room=...&use_cache=0` (closing as soon as all monitored non-excluded OLTs report in ~1.2 s), and queries the 4 HUB ONUs via server-side DataTables `POST /onu/list/authorized-columns-v2/` (discarding all PII). Expose `GET /api/adminolt/status`, run a 1-minute Cloudflare Cron (`*/1 * * * *`) that persists last known states in D1 (`push_adminolt_state`) and broadcasts RFC 8291 Web Push on state changes, and pair it on the frontend with an unthrottled Dedicated Web Worker 60 s poller (`createBackgroundInterval`), unified notification bell (`js/ui/notificationCenter.js`), deterministic deduplication tags, and `#pAdminolt` UI matching Registro-NOC's light/dark design system.

**Tech Stack:** Cloudflare Workers (`cloudflare.config.ts`, `nodejs_compat`, D1 SQLite, Cron Triggers, outbound `WebSocket`, Web Push RFC 8291 + `sw.js`), Vanilla ES Modules JS, HTML5, CSS3 design tokens (`css/variables.css`), PHP 8+ cURL & TLS WebSocket (`api/`), Node test runner (`node --test`), Vite + `@cloudflare/vite-plugin` (`.\node_modules\.bin\cf.cmd build`).

**Spec:** User request (`/writing-plans`) + `docs/adminolt/AGENTS.md` + `docs/adminolt/INFORME-AdminOLT.md` + live read-only contract verification on `https://wave.adminolt.com`:
1. Add sidebar navigation section named **AdminOLT** (`data-go="adminolt"`, `#pAdminolt`).
2. Display a table of all OLTs registered in AdminOLT **except**:
   - `OLT1-R1-CGNAT1-CRPN`
   - `OLT2-R1-CGNAT1-CRPN`
   - `OLT2-Z2-ATAMO`
   - `OLT1-R2-CGNAT1-CRPN`
   Columns: **Nombre**, **Estado actual**, **ONU's**, **Tiempo encendidas**.
3. Display the 4 monitored HUB ONUs with their live status and exact display names:
   - `4861-Kelvin-Rodriguez-HUB-Tortu` → `HUB - Isleta`
   - `17938-WAVE-HUB-BDR` → `HUB - Boca de Rio`
   - `17992-HUB-BDPZ` → `HUB - Boca de Pozo`
   - `17993-BDPZ-CORPOELEC` → `HUB - Boca de Pozo - Corpoelec`
4. Verified live AdminOLT data contract:
   - Auth: `GET /accounts/login/` (CSRF) → `POST /accounts/login/` (`csrfmiddlewaretoken`, `login`, `password`, `remember=on`, `Referer`, `Origin`) → `302` + `sessionid` (14 days) + rotated `csrftoken` → `GET /profile/validation-permission/`.
   - OLT catalog + ONU counts: `GET /olt/list/json/` (`Content-Type: applications/json`) returns array of OLTs with `id`, `name`, `total_onus` (integer) — `state` and `uptime` in this endpoint are Bootstrap spinner HTML placeholders, NOT real status.
   - Live OLT status & uptime: open `wss://wave.adminolt.com/ws/channel/olt-list-<uuid>/` then `GET /olt/list-v2/refresh/?room=olt-list-<uuid>&use_cache=0` (`Referer: https://wave.adminolt.com/olt/list/`, `X-Requested-With: XMLHttpRequest`). Receives `{ message: { olt_id, status, online, temperature, uptime, uptime_full, updated_at, uptime_seconds } }` per OLT (all 11 monitored OLTs respond in ~1.2 s; the 4 excluded OLTs time out past 20 s).
   - Monitored HUB ONUs: `POST /onu/list/authorized-columns-v2/` (`Cookie`, `X-CSRFToken`, `Referer: https://wave.adminolt.com/onu/list/authorized/`, `X-Requested-With: XMLHttpRequest`, form `draw=1&start=0&length=10&search[value]=<sourceName>&search[regex]=false`) returns `{ data: [{ id, name, olt__name, status_onu, ... }] }`.
5. Refresh every 60 seconds and send a notification whenever any monitored OLT or HUB ONU changes state — including when the page is in the background or closed.
6. Keep the AdminOLT session continuously open using the credentials provided by the user, stored strictly in gitignored local secret files (`.dev.vars`, `api/config.local.php`) and Cloudflare Secrets (`ADMINOLT_USER`, `ADMINOLT_PASSWORD`), never hardcoded in tracked files.

## Global Constraints

- **Strictly read-only AdminOLT allowlist:** ONLY `GET /accounts/login/`, `POST /accounts/login/`, `GET /profile/validation-permission/`, `GET /api/onu/get-onu-dashboard-stats/`, `GET /olt/list/json/`, `GET /olt/list-v2/refresh/`, `POST /onu/list/authorized-columns-v2/`, and `wss://<host>/ws/channel/olt-list-<uuid>/`. Zero write/mutation endpoints; never call `/accounts/logout/` during active monitoring so the session stays open.
- **Zero credentials or PII in tracked files:** Never put real AdminOLT usernames, passwords, cookies, tokens, OLT credentials, or subscriber PII in source code, tests, fixtures, plans, or `.example` files. Configure the user-supplied credentials ONLY in gitignored `.dev.vars` and `api/config.local.php` (and Cloudflare Secrets for production).
- **Mandatory field stripping:** Immediately discard `username`, `password`, `host`, `ssh_port`, `olt`, `actions`, `list_tools_to_hide` from `/olt/list/json/` and ALL PII (`phone`, `address`, `latitude`, `longitude`, `sn`, `wan_ip_onu`, `comment`, etc.) from `/onu/list/authorized-columns-v2/`.
- **Single-flight serialized session & lockout guard:** Never run concurrent HTTP requests on the same `CookieJar`; never persist cookies in clear on disk/KV; re-login at most **once** on read expiry (`302`/`401`/`403` CSRF), and NEVER auto-retry a failed password login.
- **No Git commands:** Omit all `git` steps per `.agents/rules/no-git-actions.md`.
- **XSS safety & visual parity:** Strip all raw HTML server-side (never forward `<div class="spinner-border">` or raw HTML), escape every rendered value via `escapeHtml()`, and use `css/variables.css` tokens across light/dark modes and breakpoints (`1240px`, `1120px`, `768px`, `560px`).
- **Cache-busting & verification:** Bump `APP_VERSION` `54` → `55` in `js/config.js`, `js/version.js`, and `index.html`; verify with `node --test`, `php tests/php/run.php` (when PHP CLI is available), and `.\node_modules\.bin\cf.cmd build`.

## Review Focus

1. **Placeholder spinners in `/olt/list/json/` & WS timeout on excluded/unreachable OLTs:** `/olt/list/json/` returns `<div class="spinner-border">` for `state`/`uptime` and the 4 excluded OLTs hang past 20 s on `use_cache=0`. The adapter must resolve live `online`/`uptime_full` via Django Channels WebSocket + `/olt/list-v2/refresh/?use_cache=0`, close as soon as all non-excluded OLTs report, treat an individual non-responding OLT as `offline` (`Offline (sin respuesta)`) only when `receivedCount > 0`, and throw `ADMINOLT_WS_ERROR` when `receivedCount === 0` so a broken WS bus never fires 11 false offline alerts. (Pinned in Task 2.)
2. **Protocol quirks & sensitive data stripping (`HTTP 203`, `applications/json`, `302` expiry, CSRF + `Referer`, OLT creds & ONU PII):** Parse JSON via `res.text()` to tolerate `Content-Type: applications/json` and reject unexpected HTML; treat HTTP `203` as auth error (`ADMINOLT_AUTH_ERROR`); drop OLT `username`/`password`/`host`/`ssh_port` and ONU `comment`/PII immediately; re-login at most once on expired session; never retry failed login. (Pinned in Task 2 & Task 4.)
3. **No false notifications on baseline, transient `'unknown'`, or duplicate Cron + tab detection:** First sync initializes baseline silently; `'unknown'` states never trigger notifications and never overwrite a known `'online'`/`'offline'` state in the baseline; deterministic transition tags (`adminolt-change-<fingerprint>`) deduplicate notifications across Cloudflare Cron Web Push and background-tab polling. (Pinned in Task 1, Task 3 & Task 6.)
4. **Background-tab & closed-tab delivery + unified notification bell without breaking SAE tests:** AdminOLT polling starts in `bootstrap()` via `createBackgroundInterval` (Dedicated Web Worker) + Web Lock; Cloudflare Cron runs `*/1 * * * *` (keeping SaePlus on even minutes or when `scheduledTime` is absent); `#nocNotifBadge`, `#nocNotifList`, and `document.title` unify SAE orders and AdminOLT alerts while keeping `"Sin órdenes nuevas por ahora."` when empty so existing `tests/ui.test.js` assertions stay green. (Pinned in Task 3, Task 5 & Task 6.)
5. **Graceful degradation & XSS safety in `#pAdminolt`:** If a 60 s poll fails after data is already rendered, keep showing the last synchronized OLT & HUB ONU tables with a non-destructive `#adminOltBanner` warning and "Reintentar" button; escape all strings via `escapeHtml()`. (Pinned in Task 6.)

---

### Task 1: Shared AdminOLT Domain Model, Filters, HUB Mapping & State-Change Detection

**Files:**
- Create: `js/domain/adminOlt.js`
- Test: `tests/adminolt-domain.test.js`

**Interfaces:**
- Consumes: none (pure ES module, shared by Worker and browser).
- Produces in `js/domain/adminOlt.js`:
  - `EXCLUDED_OLT_NAMES`: frozen array `['OLT1-R1-CGNAT1-CRPN', 'OLT2-R1-CGNAT1-CRPN', 'OLT2-Z2-ATAMO', 'OLT1-R2-CGNAT1-CRPN']`
  - `MONITORED_HUB_ONUS`: frozen array of 4 objects `{ key, sourceName, displayName }`:
    - `{ key: 'hub-isleta', sourceName: '4861-Kelvin-Rodriguez-HUB-Tortu', displayName: 'HUB - Isleta' }`
    - `{ key: 'hub-boca-de-rio', sourceName: '17938-WAVE-HUB-BDR', displayName: 'HUB - Boca de Rio' }`
    - `{ key: 'hub-boca-de-pozo', sourceName: '17992-HUB-BDPZ', displayName: 'HUB - Boca de Pozo' }`
    - `{ key: 'hub-boca-de-pozo-corpoelec', sourceName: '17993-BDPZ-CORPOELEC', displayName: 'HUB - Boca de Pozo - Corpoelec' }`
  - `isExcludedOltName(name: unknown): boolean` — case-insensitive trimmed match against `EXCLUDED_OLT_NAMES`.
  - `filterMonitoredOlts(olts: unknown[]): AdminOltItem[]` — drops excluded OLTs and sorts alphabetically by `name` (`es` locale).
  - `normalizeOltEntry(rawCatalog: Record<string, unknown>, liveStatus?: Record<string, unknown> | null): AdminOltItem`
    - Returns `{ id: number, key: string, name: string, statusCode: 'online' | 'offline' | 'unknown', statusLabel: string, totalOnus: number, uptime: string, uptimeShort: string, updatedAt: string }` (key = `olt:${id}`; NEVER includes `username`, `password`, `host`, `ssh_port`, `olt`, `actions`, or raw HTML).
    - When `liveStatus?.online === true`: `statusCode: 'online'`, `statusLabel: 'Online'`, `uptime: clean(liveStatus.uptime_full || liveStatus.uptime) || '—'`.
    - When `liveStatus?.online === false`: `statusCode: 'offline'`, `statusLabel: liveStatus.timedOut ? 'Offline (sin respuesta)' : 'Offline'`, `uptime: '—'`.
    - When `liveStatus == null`: `statusCode: 'unknown'`, `statusLabel: 'Desconocido'`, `uptime: '—'`.
  - `normalizeHubOnuStatus(rawStatus: unknown): { statusCode: 'online' | 'offline' | 'unknown', statusLabel: string, statusRaw: string }`
    - Maps `'Online'` (case-insensitive) → `statusCode: 'online'`, `statusLabel: 'Online'`.
    - Maps non-empty offline/fault strings (`'Offline'`, `'LOS'`, `'Power fail'`, `'Dying Gasp'`, `'Wire Down'`, etc.) → `statusCode: 'offline'`, `statusLabel: trimmedRaw`.
    - Maps empty/missing/not-found → `statusCode: 'unknown'`, `statusLabel: 'No encontrada'`.
  - `normalizeHubOnuEntry(target: { key, sourceName, displayName }, rawRow?: Record<string, unknown> | null): AdminOltHubOnu`
    - Returns `{ key: string, stateKey: string, sourceName: string, displayName: string, onuId: number | null, oltName: string, statusCode: 'online' | 'offline' | 'unknown', statusLabel: string, statusRaw: string }` (`stateKey = 'onu:' + target.key`; NEVER includes `phone`, `address`, `latitude`, `longitude`, `sn`, `wan_ip_onu`, `comment`).
  - `computeAdminOltStats({ olts, hubOnus }): { totalOlts, oltsOnline, oltsOffline, oltsUnknown, totalOnus, totalHubs, hubsOnline, hubsOffline, hubsUnknown }`
  - `filterAdminOltItems({ olts, hubOnus }, { status = '', query = '' }): { olts: AdminOltItem[], hubOnus: AdminOltHubOnu[] }`
  - `buildAdminOltStateMap({ olts, hubOnus }, prevMap?: Record<string, StateEntry>): Record<string, { kind: 'olt' | 'onu', name: string, statusCode: string, statusLabel: string }>`
    - Preserves previous known `'online'`/`'offline'` entry if current reading is `'unknown'` (Review Focus #3).
  - `detectAdminOltStateChanges(prevMap: Record<string, StateEntry>, snapshot: { olts, hubOnus }): AdminOltStateChange[]`
    - Returns array of `{ itemKey, kind: 'olt' | 'onu', name, prevStatusCode, prevStatusLabel, nextStatusCode, nextStatusLabel }` ONLY when both previous and current `statusCode !== 'unknown'` AND `(prevStatusCode !== nextStatusCode || prevStatusLabel.toLowerCase() !== nextStatusLabel.toLowerCase())`.
  - `buildAdminOltChangeFingerprint(changes: AdminOltStateChange[]): string` — deterministic short key sorted by `itemKey` (`itemKey:prev->next`) for notification deduplication tags.

- [ ] **Step 1: Write failing tests in `tests/adminolt-domain.test.js`**

Write assertions covering:
1. `isExcludedOltName` & `filterMonitoredOlts`: excludes all 4 exact names (case- and whitespace-insensitive) while keeping all other OLTs (including newly added OLTs).
2. `normalizeOltEntry`: strips `username`, `password`, `host`, `ssh_port`, raw HTML spinner strings; maps `online: true` (`uptime_full`), `online: false` (`uptime: '—'`), `timedOut: true` (`Offline (sin respuesta)`), and `null` (`unknown`).
3. `MONITORED_HUB_ONUS` & `normalizeHubOnuEntry`: maps all 4 exact `sourceName` → `displayName` pairs, normalizes `'Online'`, `'Power fail'`, `'LOS'`, `'Offline'`, and missing row (`'No encontrada'` / `'unknown'`), and drops `phone`, `address`, `sn`, `comment`, `latitude`, `longitude`.
4. `computeAdminOltStats` and `filterAdminOltItems`: accurate counts and filtering by `status` (`'' | 'online' | 'offline'`) and `query`.
5. `buildAdminOltStateMap` & `detectAdminOltStateChanges` (Review Focus #3):
   - Detects `online → offline`, `offline → online`, and ONU `Online → Power fail` / `Power fail → LOS`.
   - Ignores transitions to/from `'unknown'` and preserves previous real state in `buildAdminOltStateMap` when current reading is `'unknown'`.
   - Ignores newly appearing OLTs that were not in `prevMap`.
   - Produces identical `buildAdminOltChangeFingerprint` regardless of input order.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/adminolt-domain.test.js`
Expected: FAIL with module not found (`js/domain/adminOlt.js`).

- [ ] **Step 3: Implement `js/domain/adminOlt.js`**

Implement all exported constants and pure functions per the Interfaces block above.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/adminolt-domain.test.js`
Expected: PASS (all assertions green).

---

### Task 2: Cloudflare Worker Read-Only AdminOLT Client & Env Bindings

**Files:**
- Create: `worker/adminOltClient.js`
- Modify: `cloudflare.config.ts:21-38`
- Test: `tests/worker-adminolt.test.js`

**Interfaces:**
- Consumes: `HttpError` from `worker/errors.js`; `EXCLUDED_OLT_NAMES`, `MONITORED_HUB_ONUS`, `filterMonitoredOlts`, `isExcludedOltName`, `normalizeHubOnuEntry`, `normalizeOltEntry` from `../js/domain/adminOlt.js`.
- Produces in `worker/adminOltClient.js`:
  - `createAdminOltClient(options): { fetchMonitorSnapshot({ forceRefresh?: boolean }): Promise<AdminOltSnapshot>, keepAlive(): Promise<{ ok: boolean, checkedAt: string }>, clearState(): void }`
    - `options`: `{ baseUrl = 'https://wave.adminolt.com', user, password, fetchImpl = globalThis.fetch, webSocketFactory = (url) => new WebSocket(url), uuidFactory = () => crypto.randomUUID(), now = () => Date.now(), cacheTtlMs = 45_000, timeoutMs = 15_000, wsTimeoutMs = 20_000 }`
    - `AdminOltSnapshot`: `{ olts: AdminOltItem[], hubOnus: AdminOltHubOnu[], excludedCount: number, fetchedAt: string, fromCache: boolean }`
  - `getAdminOltClient(env, overrides?): AdminOltClient` — caches one instance per `(baseUrl, user.toLowerCase())` in module memory.
  - `resetAdminOltClients(): void` — clears module cache for tests.
- Produces in `cloudflare.config.ts`:
  - `env.ADMINOLT_BASE_URL: bindings.text('https://wave.adminolt.com')`
  - `env.ADMINOLT_USER: bindings.secret()`
  - `env.ADMINOLT_PASSWORD: bindings.secret()`

- [ ] **Step 1: Write failing tests in `tests/worker-adminolt.test.js`**

Cover with deterministic mock `fetchImpl` and fake `webSocketFactory` (zero real credentials or PII):
1. Missing `user` or `password` throws `HttpError(503, ..., 'ADMINOLT_NOT_CONFIGURED')` before any network call.
2. Full read-only snapshot flow:
   - Login sequence: `GET /accounts/login/` (extracts `csrfmiddlewaretoken` + `csrftoken` cookie) → `POST /accounts/login/` (`remember=on`, `Referer`, `Origin`) → `302 /profile/validation-permission/` + `sessionid` + rotated `csrftoken` → `GET /profile/validation-permission/`.
   - OLT list: `GET /olt/list/json/` with typo `Content-Type: applications/json` and synthetic `username`/`password`/`host`/`ssh_port` fields; verifies all 4 excluded OLTs are removed and zero credential fields survive in output (Review Focus #2).
   - Live OLT status via WebSocket (Review Focus #1): opens `wss://wave.adminolt.com/ws/channel/olt-list-<uuid>/`, calls `GET /olt/list-v2/refresh/?room=olt-list-<uuid>&use_cache=0` with `Referer: https://wave.adminolt.com/olt/list/`, resolves immediately once all monitored (non-excluded) OLT IDs arrive without waiting for excluded OLT IDs, and absorbs any `data.cached` entries.
   - HUB ONUs: calls `POST /onu/list/authorized-columns-v2/` for each of the 4 `MONITORED_HUB_ONUS` with `X-CSRFToken`, `Referer: https://wave.adminolt.com/onu/list/authorized/`, `X-Requested-With: XMLHttpRequest`, matches exact `row.name`, maps custom `displayName`, and drops `phone`/`address`/`sn`/`comment`.
3. Partial vs total WebSocket timeout guard (Review Focus #1):
   - When `receivedCount > 0` and 1 monitored OLT never replies before `wsTimeoutMs`, marks that OLT `statusCode: 'offline'`, `statusLabel: 'Offline (sin respuesta)'`.
   - When `receivedCount === 0` before `wsTimeoutMs` (broken WS bus), throws `HttpError(502, ..., 'ADMINOLT_WS_ERROR')` instead of returning all OLTs offline.
4. Protocol error guards (Review Focus #2):
   - HTTP `203` (`text/html` with `{"message_status": "..."}`) throws `HttpError(502, ..., 'ADMINOLT_AUTH_ERROR')`.
   - Unexpected HTML (`404` or `200` HTML page) throws `HttpError(502, ..., 'ADMINOLT_CONTRACT_ERROR')`.
   - Expired session (`302` → `/accounts/login/` or `403` CSRF on read) triggers **at most one** re-login + retry and succeeds.
   - Failed `POST /accounts/login/` (no `sessionid`) throws `HttpError(502, ..., 'ADMINOLT_AUTH_ERROR')` after **1** attempt (never retries login).
5. Single-flight coalescing & 45 s cache:
   - Two simultaneous `fetchMonitorSnapshot()` calls trigger 1 upstream cycle; second call within 45 s returns `fromCache: true`; `{ forceRefresh: true }` bypasses cache while reusing the open `sessionid`.
6. `keepAlive()` pings `GET /api/onu/get-onu-dashboard-stats/` reusing open session (and re-logins once if `302`/`401`).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/worker-adminolt.test.js`
Expected: FAIL with module not found (`worker/adminOltClient.js`).

- [ ] **Step 3: Implement `worker/adminOltClient.js` and update `cloudflare.config.ts`**

1. Create `worker/adminOltClient.js` enforcing the read-only path allowlist (`ALLOWED_PATHS`), single-flight promise mutex, `AbortController` timeouts, `res.text()` + `JSON.parse()` contract guard, HTTP `203`/`401`/`403`/`302` handling, WebSocket channel collector (waiting only on monitored OLT IDs + optional `data.cached`), HUB ONU exact-name lookup, structured sanitized logging (`{ level, scope: 'adminolt', action, status, ok, count, durationMs }`), and `getAdminOltClient`/`resetAdminOltClients`.
2. Add `ADMINOLT_BASE_URL`, `ADMINOLT_USER: bindings.secret()`, `ADMINOLT_PASSWORD: bindings.secret()` to `cloudflare.config.ts`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/worker-adminolt.test.js`
Expected: PASS (all assertions green).

---

### Task 3: D1 State Table, AdminOLT Web Push Broadcast, Worker Route & 1-Minute Cron

**Files:**
- Create: `migrations/0004_push_adminolt_state.sql`
- Modify: `worker/pushRepository.js:15-40, 200-370`
- Modify: `worker/router.js:30-57, 174-200`
- Modify: `worker/index.js:1-71`
- Modify: `cloudflare.config.ts:17`
- Test: `tests/worker-adminolt-push.test.js`

**Interfaces:**
- Consumes: `buildAdminOltChangeFingerprint`, `buildAdminOltStateMap`, `detectAdminOltStateChanges` from `../js/domain/adminOlt.js`; `getAdminOltClient` from `./adminOltClient.js`; `broadcastWebPush` from `./pushRepository.js`.
- Produces in `migrations/0004_push_adminolt_state.sql`:
  - `CREATE TABLE IF NOT EXISTS push_adminolt_state (id INTEGER PRIMARY KEY CHECK (id = 1), states_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL);`
- Produces in `worker/pushRepository.js`:
  - `ensurePushTables(db)` also ensures `push_adminolt_state`.
  - `buildAdminOltChangesPushPayload(changes: AdminOltStateChange[]): { title, body, tag, data }`
    - Single change: `title: 'AdminOLT · <name>'`, `body: '<prevStatusLabel> → <nextStatusLabel>'`.
    - Multiple changes: `title: 'AdminOLT: <N> cambios de estado'`, `body: '<name1> (<prev> → <next>), ...'` (max 3 listed + `+M más`).
    - `tag: 'adminolt-change-' + buildAdminOltChangeFingerprint(changes)`.
    - `data: { type: 'adminolt', itemKey, changes: changes.slice(0, 10), url: '/#open=adminolt' }`.
  - `processAdminOltStatusChangesForPush(db, env, snapshot, { fetchImpl }?): Promise<{ baselineInitialized: boolean, changeCount: number, changes: AdminOltStateChange[], sent: number, failed: number, pruned: number }>`
- Produces in `worker/router.js`:
  - Static route `GET /api/adminolt/status` (`?refresh=1|true` forces refresh; uses `env.ADMINOLT_CLIENT` override in tests or `getAdminOltClient(env)`).
  - Returns HTTP `200`: `{ ok: true, data: { olts, hubOnus }, excludedCount, fetchedAt, fromCache }`.
  - When `!result.fromCache && env?.DB && isPushEnabled(env)`, runs `processAdminOltStatusChangesForPush(env.DB, env, result)` via `runBackgroundTask(ctx, ...)`.
- Produces in `worker/index.js` & `cloudflare.config.ts`:
  - Cron trigger in `cloudflare.config.ts` updated to `triggers.scheduled({ schedule: '*/1 * * * *' })`.
  - `scheduled(controller, env, ctx)` polls AdminOLT every minute (`fetchMonitorSnapshot({ forceRefresh: true })` → `processAdminOltStatusChangesForPush` when DB + push active, or `keepAlive()` fallback), and runs SaePlus keepAlive/pushSync when `controller?.scheduledTime` is absent OR `Math.floor(controller.scheduledTime / 60000) % 2 === 0` (preserving 2-minute SaePlus cadence in production and 100% compatibility with existing `tests/worker-push.test.js`).

- [ ] **Step 1: Write failing tests in `tests/worker-adminolt-push.test.js`**

Test with `createD1Mock({ applyMigrations: true })`, mock `ADMINOLT_CLIENT`, and mock `PUSH_SENDER`:
1. `GET /api/adminolt/status` returns `{ ok: true, data: { olts, hubOnus }, excludedCount, fetchedAt, fromCache }` and initializes `push_adminolt_state` baseline without sending push notifications (Review Focus #3).
2. `scheduled()` tick with no status change sends 0 pushes; next tick where an OLT changes `Online → Offline` and a HUB ONU changes `Online → Power fail` broadcasts 1 Web Push with `data.type === 'adminolt'`, `data.url === '/#open=adminolt'`, deterministic `tag`, and updated `push_adminolt_state` (Review Focus #4).
3. Subsequent tick where an OLT temporarily reports `statusCode: 'unknown'` sends 0 pushes and preserves `'offline'` in `push_adminolt_state`; recovery tick `Offline → Online` sends 1 recovery push (Review Focus #3).
4. `GET /api/adminolt/status?refresh=1` passes `{ forceRefresh: true }` to `ADMINOLT_CLIENT`, and rejects `POST /api/adminolt/status` with HTTP `405`.
5. AdminOLT cron failure is logged cleanly and does NOT block SaePlus `scheduled()` work (and vice versa).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/worker-adminolt-push.test.js`
Expected: FAIL (404 route not found / missing migration & push helper).

- [ ] **Step 3: Implement migration, push state diffing, router endpoint, and 1-minute cron**

1. Create `migrations/0004_push_adminolt_state.sql`.
2. Update `worker/pushRepository.js` (`ensurePushTables`, `buildAdminOltChangesPushPayload`, `processAdminOltStatusChangesForPush`).
3. Update `worker/router.js` (`STATIC_ROUTES['/adminolt/status'] = ['GET']` + handler).
4. Update `worker/index.js` (`scheduled()` runs AdminOLT every minute + SaePlus on even minutes or when `scheduledTime` is unset) and `cloudflare.config.ts` (`schedule: '*/1 * * * *'`).

- [ ] **Step 4: Run Worker & Push tests to verify pass**

Run: `node --test tests/worker-adminolt-push.test.js tests/worker-push.test.js tests/worker-router.test.js tests/worker-migrations.test.js`
Expected: PASS (all assertions green).

---

### Task 4: PHP / XAMPP Backend Parity (`GET /api/adminolt/status`)

**Files:**
- Create: `api/src/AdminOltClient.php`
- Modify: `api/src/Config.php:10-115`
- Modify: `api/config.example.php:35-41`
- Modify: `api/src/Router.php:10-25, 187-265`
- Modify: `api/index.php:15-20, 74-77`
- Test: `tests/php/RouterTest.php`

**Interfaces:**
- Consumes: `HttpException` from `api/src/HttpException.php`.
- Produces in `api/src/Config.php`:
  - Config keys `adminolt_base_url` (default `'https://wave.adminolt.com'`), `adminolt_user` (env `ADMINOLT_USER`), `adminolt_password` (env `ADMINOLT_PASSWORD`).
- Produces in `api/src/AdminOltClient.php`:
  - `AdminOltClient::fetchMonitorSnapshot(array $config, bool $forceRefresh = false): array` returning `['olts' => [...], 'hubOnus' => [...], 'excludedCount' => int, 'fetchedAt' => string, 'fromCache' => false]` with exact same schema, exclusion list, 4 HUB ONU display names, credential/PII stripping, in-memory cURL cookies (`CURLOPT_COOKIEFILE => ''`), and pure-PHP TLS RFC 6455 WebSocket collector for `wss://<host>/ws/channel/olt-list-<uuid>/`.
- Produces in `api/src/Router.php` & `api/index.php`:
  - Static route `'/adminolt/status' => ['GET']`, optional `?callable $adminOltFetcher = null` parameter on `Router::dispatch(...)` for unit testing, and skip DB connection in `api/index.php` when `in_array($path, ['/noc/ordenes', '/adminolt/status'], true)`.

- [ ] **Step 1: Add failing PHP router & AdminOLT normalization tests in `tests/php/RouterTest.php`**

Add test cases verifying:
1. `GET /adminolt/status` dispatches to `$adminOltFetcher` and returns `200` with `{ ok: true, data: { olts, hubOnus }, excludedCount, fetchedAt, fromCache }` without requiring `$pdo`.
2. `POST /adminolt/status` returns `405 METHOD_NOT_ALLOWED`.
3. `AdminOltClient::normalizeOltEntry` strips `username`/`password`/`host`/`ssh_port` and excludes the 4 forbidden OLT names; `AdminOltClient::normalizeHubOnuEntry` maps the 4 HUB names and drops PII (`phone`, `address`, `comment`, `sn`).

- [ ] **Step 2: Implement `api/src/AdminOltClient.php` and wire `Config.php`, `config.example.php`, `Router.php`, `index.php`**

Implement per Interfaces block, keeping zero hardcoded credentials and zero cookie writes to disk.

- [ ] **Step 3: Run PHP syntax check and PHP test suite**

Run: `C:\xampp\php\php.exe -l api/src/AdminOltClient.php; C:\xampp\php\php.exe -l api/src/Config.php; C:\xampp\php\php.exe -l api/src/Router.php; C:\xampp\php\php.exe -l api/index.php; C:\xampp\php\php.exe tests/php/run.php`
Expected: `No syntax errors detected` for all files and all PHP tests PASS.

---

### Task 5: Frontend API Service, Unified Notification Center & Push Helpers

**Files:**
- Modify: `js/config.js:1-12`
- Modify: `js/services/api.js:330-355`
- Create: `js/ui/notificationCenter.js`
- Modify: `js/ui/pushNotifications.js:355-390`
- Modify: `js/ui/nocView.js:12-20, 168-218, 426-445, 510-540, 619-645`
- Test: `tests/api.test.js`
- Test: `tests/push-notifications.test.js`

**Interfaces:**
- Produces in `js/config.js`:
  - `ADMINOLT_POLL_INTERVAL_MS = 60000`
  - `APP_VERSION = '55'`
- Produces in `js/services/api.js`:
  - `fetchAdminOltStatus(apiBase, { refresh = false } = {}, fetchImpl = globalThis.fetch): Promise<{ olts, hubOnus, excludedCount, fetchedAt, fromCache }>` calling `GET /adminolt/status` (with `refresh: '1'` when `refresh` is true).
- Produces in `js/ui/notificationCenter.js`:
  - `setNocUnreadOrders(orders: NocOrder[]): void`
  - `addAdminOltAlerts(changes: AdminOltStateChange[]): void`
  - `dismissAdminOltAlert(alertId: string): void`
  - `clearAllUnreadNotifications(): void`
  - `getAdminOltUnreadAlerts(): AdminOltAlert[]`
  - `renderNotificationCenter(): void` — updates `#nocNotifBadge`, `#btnNocNotifClear`, `#nocNotifList` (rendering both `[data-notif-adminolt]` and `[data-notif-order]` items; keeping `"Sin órdenes nuevas por ahora."` when total unread === 0 for full backward compatibility with `tests/ui.test.js`), and calls `syncAppBadgeAndTitle(totalCount)` (Review Focus #4).
  - `resetNotificationCenterState(): void`
- Produces in `js/ui/pushNotifications.js`:
  - `notifyAdminOltChangesPush(changes: AdminOltStateChange[]): Promise<boolean>` — calls `notifyPush` with matching deterministic tag `'adminolt-change-' + buildAdminOltChangeFingerprint(changes)` and `data: { type: 'adminolt', itemKey, url: '/#open=adminolt' }` (Review Focus #3).

- [ ] **Step 1: Write failing tests in `tests/api.test.js` and `tests/push-notifications.test.js`**

1. In `tests/api.test.js`: test `fetchAdminOltStatus` builds `/adminolt/status?t=...` (and `refresh=1`), parses `{ data: { olts, hubOnus }, excludedCount, fetchedAt, fromCache }`, and throws `ApiError` on `502`/`503`.
2. In `tests/push-notifications.test.js`: test `notifyAdminOltChangesPush` for single change and multi-change payloads, verifying deterministic `tag`, Spanish summary body (`Online → Offline`), and `data.type === 'adminolt'`.

- [ ] **Step 2: Run tests to verify failure**

Run: `node --test tests/api.test.js tests/push-notifications.test.js`
Expected: FAIL (`fetchAdminOltStatus` / `notifyAdminOltChangesPush` not exported).

- [ ] **Step 3: Implement `js/config.js`, `js/services/api.js`, `js/ui/notificationCenter.js`, `js/ui/pushNotifications.js`, and wire `js/ui/nocView.js`**

Wire `nocView.js` to sync its `unreadOrders` through `notificationCenter.js` while keeping `getNocUnreadOrders()`, `renderNocNotifications()`, `resetNocViewState()`, and all existing `#nocNotif*` click handlers working identically (and clearing both SAE + AdminOLT alerts on `#btnNocNotifClear`).

- [ ] **Step 4: Run tests to verify pass**

Run: `node --test tests/api.test.js tests/push-notifications.test.js tests/ui.test.js`
Expected: PASS (all existing UI + new API/push assertions green).

---

### Task 6: AdminOLT UI Section, Styling, Background Polling, Deep Links, Local Secret Setup & Full Verification

**Files:**
- Create: `js/ui/adminOltView.js`
- Modify: `index.html:14-17, 165-220, 395-402, 955-961`
- Modify: `css/components.css:1760-1842`
- Modify: `js/main.js:1-65, 88-120, 260-397`
- Modify: `js/version.js:1-11`
- Modify: `docs/CLOUDFLARE_DEPLOY.md:90-145`
- Local gitignored config (NOT committed): `.dev.vars`, `api/config.local.php`
- Test: `tests/adminolt-view.test.js`
- Test: `tests/ui.test.js`

**Interfaces:**
- Consumes: `ADMINOLT_POLL_INTERVAL_MS` from `../config.js`; `escapeHtml` from `../domain/formatters.js`; `buildAdminOltStateMap`, `computeAdminOltStats`, `detectAdminOltStateChanges`, `filterAdminOltItems` from `../domain/adminOlt.js`; `fetchAdminOltStatus` from `../services/api.js`; `createBackgroundInterval` from `../services/backgroundKeepAlive.js`; `addAdminOltAlerts`, `dismissAdminOltAlert`, `renderNotificationCenter` from `./notificationCenter.js`; `notifyAdminOltChangesPush` from `./pushNotifications.js`; `playNotificationSound` from `./sound.js`.
- Produces in `js/ui/adminOltView.js`:
  - `initAdminOltView({ fetchStatusImpl, pollIntervalMs, onNavigateToAdminOlt, playSoundImpl, notifyChangesPushImpl }?): void`
  - `loadAdminOltStatus({ manual?: boolean, forceRefresh?: boolean }?): Promise<boolean>`
  - `startAdminOltPolling(): void`
  - `stopAdminOltPolling(): void`
  - `renderAdminOltView(): void`
  - `resetAdminOltViewState(): void`
- Produces in `index.html`:
  - SVG symbol `#icon-server` in sprite.
  - Sidebar nav button `<button type="button" class="nav-item" data-go="adminolt">...<span>AdminOLT</span></button>` right after `SAE`.
  - Section `<section class="page" id="pAdminolt">` containing:
    - `#adminOltBanner` (non-destructive warning banner on transient errors)
    - Status strip with `#adminOltSyncInfo` and `#btnAdminOltRefresh`
    - `#adminOltKpiGrid` (4 KPI cards: `OLTs monitoreadas`, `OLTs Online`, `OLTs Offline`, `HUBs Online`)
    - Panel 1 (`ONUs HUB Monitoreadas`, `#adminOltHubList`): displays `HUB - Isleta`, `HUB - Boca de Rio`, `HUB - Boca de Pozo`, `HUB - Boca de Pozo - Corpoelec` with `Estado actual` pill and parent `OLT`.
    - Panel 2 (`OLTs en AdminOLT`, `#adminOltChips` filter tabs `Todas | Online | Offline`, `#adminOltSearch`, `#adminOltTable`): 4-column table showing **Nombre**, **Estado actual**, **ONU's**, **Tiempo encendidas**.
  - Cache-bust query params updated from `?v=54` to `?v=55`.
- Produces in `js/main.js`:
  - `PAGE_TITLES.adminolt = 'AdminOLT'`
  - `navigateTo('adminolt')` ensures `startAdminOltPolling()`.
  - `handlePushDeepLinkData` & `parseInitialPushHash` support `type === 'adminolt'` / `#open=adminolt`.
  - `initPushNotifications` `onPushReceived`: when `data?.type === 'adminolt'`, triggers `loadAdminOltStatus({ manual: false, forceRefresh: false })`.
  - `bootstrap()` initializes `initAdminOltView({ onNavigateToAdminOlt: () => navigateTo('adminolt') })` and starts `startAdminOltPolling()` immediately so background polling runs regardless of active tab (Review Focus #4).

- [ ] **Step 1: Write failing tests in `tests/adminolt-view.test.js`**

Cover:
1. Initial load renders all non-excluded OLTs (`Nombre`, `Estado actual`, `ONU's`, `Tiempo encendidas`) and the 4 HUB ONUs (`HUB - Isleta`, `HUB - Boca de Rio`, `HUB - Boca de Pozo`, `HUB - Boca de Pozo - Corpoelec`) without triggering notifications on baseline (Review Focus #3).
2. Second poll where an OLT changes `Online → Offline` and a HUB ONU changes `Online → LOS` triggers `playSoundImpl`, `notifyChangesPushImpl`, updates `#nocNotifBadge` / `#nocNotifList` / `document.title`, and clicking the `[data-notif-adminolt]` item dismisses it and calls `onNavigateToAdminOlt` (Review Focus #4).
3. Transient poll error (`502`) after data is loaded preserves existing tables and renders `#adminOltBanner` warning with `Reintentar` button; initial load error renders empty error state with `Reintentar` (Review Focus #5).
4. XSS payloads in OLT `name`, `uptime`, or ONU `statusLabel` are escaped via `escapeHtml()` and never injected as raw HTML (Review Focus #5).
5. `index.html` contains `data-go="adminolt"`, `id="pAdminolt"`, `id="adminOltTable"`, `id="adminOltHubList"`, and `?v=55`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/adminolt-view.test.js`
Expected: FAIL (`js/ui/adminOltView.js` not found).

- [ ] **Step 3: Implement `js/ui/adminOltView.js`, update `index.html`, `css/components.css`, `js/main.js`, `js/version.js`, and `docs/CLOUDFLARE_DEPLOY.md`**

1. Build `js/ui/adminOltView.js` with `createBackgroundInterval` (60 s), `visibilitychange` and `online` catch-up, KPI/tab/search filters, OLT table + HUB ONU cards/table, state-change notifications, and banner degradation.
2. Add `#icon-server`, sidebar `AdminOLT` button, `#pAdminolt` markup, and `?v=55` in `index.html` and `js/version.js`.
3. Add responsive `.adminolt-*` styles in `css/components.css` using `css/variables.css` tokens for light and dark themes.
4. Wire `js/main.js` (navigation, `bootstrap()`, push deep-links, `NOC_PUSH_RECEIVED`).
5. Update `docs/CLOUDFLARE_DEPLOY.md` with AdminOLT secrets (`ADMINOLT_USER`, `ADMINOLT_PASSWORD`) and migration `0004_push_adminolt_state.sql` instructions (with placeholders only — zero real secrets).
6. **Local gitignored secret configuration (execution time only):** Add the user-supplied `ADMINOLT_USER` and `ADMINOLT_PASSWORD` into the gitignored `.dev.vars` and `api/config.local.php` files so local `cf dev` and XAMPP immediately authenticate and maintain the session without ever placing credentials in tracked files.

- [ ] **Step 4: Run full verification suite**

Run:
1. `node --test` → Expected: ALL tests PASS (0 failed).
2. `.\node_modules\.bin\cf.cmd build` → Expected: clean build with exit code 0.
3. `C:\xampp\php\php.exe tests/php/run.php` → Expected: all PHP tests PASS.
4. Security secret grep across tracked files (`worker/`, `js/`, `api/src/`, `api/config.example.php`, `tests/`, `docs/`, `migrations/`, `index.html`, `cloudflare.config.ts`) confirming zero occurrences of the real user email/password or OLT credentials.
