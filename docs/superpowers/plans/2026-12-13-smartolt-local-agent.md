# SmartOLT Local Push Agent (Opción C) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Omit ALL Git commands (`git add`, `git commit`, etc.) per `.agents/rules/no-git-actions.md`.

**Goal:** Incorporar monitoreo en solo lectura de SmartOLT (KPIs de ONUs, estado de las 9 OLTs, VIP afectados deduplicados, Variaciones de señal, LOS Parcial, LOS Total, Fallo de energía, Offline, 11 HUBs y 4 Sectoriales, además de alertas Web Push) en el panel de `Registro-noc` desplegado en Cloudflare Workers, mediante un agente local dentro de la red WiFi autorizada que publica snapshots normalizados hacia Cloudflare sin exponer puertos entrantes y protegiendo la IP compartida contra el IPS de SmartOLT.

**Architecture:** Un proceso ligero en Node.js (`scripts/smartolt-agent.mjs`) ejecutado en una máquina de la red WiFi autorizada se autentica contra `https://fibextelecom.smartolt.com` usando exclusivamente una lista blanca de rutas verificadas y un circuit breaker estricto anti-IPS que detiene el ciclo ante el primer `404`, timeout o fallo de login. En cada ciclo (60 s + jitter aleatorio de 0–15 s), extrae métricas JSON del dashboard, los detalles de secciones de corte/VIP/señal (`/dashboard/get_outage_section/*` solo cuando hay alertas activas) y las tablas de los 11 HUBs y 4 Sectoriales (`/onu/get_configured_list?free_text=HUB|NODO`), aplica la deduplicación VIP (ocultando de VIP cualquier elemento presente en otra sección) y envía el snapshot limpio por HTTPS `POST /api/smartolt/ingest` (límite `128 KB`, sin HTML crudo ni SNs) autenticado con Bearer token hacia el Cloudflare Worker; el Worker lo persiste en D1 (`smartolt_snapshot`), dispara notificaciones Web Push ante cambios (`push_smartolt_state`), y expone `GET /api/smartolt/status` con cálculo de frescura (`stale`, `ageSeconds`) para la vista web `#pSmartolt` (`js/ui/smartOltView.js`).

**Tech Stack:** Node.js 26 ESM (sin dependencias externas nuevas, `fetch` nativo, `node:test`), Cloudflare Workers + D1 SQLite + Cron/Web Push (`cloudflare.config.ts`, `cf` CLI / Vite), Vanilla ES Modules (`js/domain/`, `js/services/`, `js/ui/`), HTML5 y CSS3 (`css/variables.css`).

**Spec:** [`docs/smartolt/INFORME-SmartOLT.md`](../../smartolt/INFORME-SmartOLT.md), [`docs/smartolt/AGENTS.md`](../../smartolt/AGENTS.md), patrón de referencia [`docs/superpowers/plans/2026-12-12-adminolt-monitor.md`](./2026-12-12-adminolt-monitor.md), y requisitos ampliados del usuario:
1. Mostrar **Estado de las OLTs**, **VIP afectados** (excluyendo los ya mostrados en cualquier otra sección), **Variaciones de señal**, **LOS Parcial**, **LOS Total**, **Fallo de energía**, **Offline**, **11 HUBs** (`HUB-PUNTA-DE-PIEDRAS-CORPOELEC`, `HUB-VISTA-HERMOSA-CORPOELEC`, `HUB-PUNTA-DE-PIEDRAS`, `HUB-VISTA-HERMOSA`, `HUB-CARUPANO`, `HUB-VILLA-ROSA-CORPOELEC`, `HUB-CARUPANO-CORPOELEC`, `HUB-VILLA-ROSA`, `HUB-ATAMO-CORPOELEC`, `HUB-ATAMO-ARISMENDI`, `HUB-BLUESKY`) y **4 Sectoriales** (`NODO-CASA-ALTA`, `NODO ESPARTACUS`, `NODO SPARTASUITES`, `NODO RIOMAR`).

## Global Constraints

- **Solo lectura en SmartOLT:** `ALLOWED_ROUTES` cerrado a `POST /auth/login`, `GET /`, `GET /dashboard/get_onus_stats/`, `GET /dashboard/get_waiting_auth/`, `GET /dashboard/get_onus_signals/`, `GET /dashboard/get_olts_state/`, `GET /dashboard/get_outage_pons/`, `GET /dashboard/get_outage_section/{vip|degradation|partial_los|los|power|offline}`, `GET /onu/get_configured_list?free_text=HUB`, `GET /onu/get_configured_list?free_text=NODO` y `GET /auth/logout`; prohibida cualquier escritura sobre OLTs/ONUs/tickets/presets.
- **Protección anti-IPS (regla crítica):** **1 solo HTTP `404`** aborta inmediatamente las lecturas restantes del ciclo y abre el circuit breaker por `30 min` (`1_800_000 ms`) para proteger la IP pública compartida de la red WiFi. Solo pedir `/dashboard/get_outage_section/<sec>` si el resumen indica alerta activa.
- **Login CodeIgniter sin `302`:** `POST /auth/login` responde `HTTP 200` (`Content-Length: 0`) con cabecera `Refresh: 0;url=...` y cookie `fibextelecom_session`; usar siempre `redirect: 'manual'` y nunca reintentar un login fallido automáticamente (abre circuito `15 min` = `900_000 ms`).
- **Tasa y pausas conservadoras:** mínimo `500 ms` entre peticiones dentro de un ciclo, intervalo base `60_000 ms` + jitter aleatorio `0..15_000 ms`, y archivo lock de instancia única para impedir procesos duplicados.
- **Cero HTML crudo ni PII/SNs en Cloudflare:** el agente parsea todas las tablas/JSON embebidos a texto plano estructurado (descartando SNs `SKYWB...` y HTML crudo) antes del `POST /api/smartolt/ingest`; el Worker rechaza payloads con HTML crudo o tamaño `> 131_072` bytes (`128 KB`).
- **Cero secretos en el repositorio:** `SMARTOLT_USER`, `SMARTOLT_PASSWORD` y `SMARTOLT_INGEST_TOKEN` se almacenan únicamente en `.env.smartolt-agent` local (ignorado por `.env.*` en `.gitignore`) y Cloudflare Secrets (`bindings.secret()`).
- **Sin comandos de Git:** según `.agents/rules/no-git-actions.md`, omitir todos los pasos de `git add`, `git commit`, ramas o worktrees.
- **Pruebas nativas sin red real:** toda la suite en `npm test` (`node --test`) usa `fetch` mockeado y `d1Mock.js`; nunca conecta contra `fibextelecom.smartolt.com`.
- **Cache-busting y verificación:** incrementar `APP_VERSION` (`'61'` → `'62'`) en `js/config.js`, `js/version.js` e `index.html`, y verificar al cierre con `npm test` y `.\node_modules\.bin\cf.cmd build`.

## Review Focus

1. **Un único `404` en cualquier endpoint de SmartOLT** → debe abortar inmediatamente las lecturas restantes del ciclo y abrir el circuit breaker durante `30 min` (`1_800_000 ms`), sin emitir nuevos `fetch` mientras dure el enfriamiento (cubierto en Task 5).
2. **`POST /auth/login` con `200` pero sin cabecera `Refresh` o sin cookie `fibextelecom_session`** → debe fallar como `SMARTOLT_LOGIN_FAILED`, abrir el circuit breaker `15 min` (`900_000 ms`) y no reintentar en el ciclo (cubierto en Task 5).
3. **Agente local caído o sin conexión WiFi por `> 180 s`** → `GET /api/smartolt/status` debe devolver `stale: true` y `ageSeconds`, y la UI debe mostrar badge de datos desactualizados sin fingir estado en vivo (cubierto en Tasks 1, 2 y 7).
4. **HTML inesperado o etiquetas `<script>`/`<style>` en `get_outage_pons` o payload malicioso hacia `POST /api/smartolt/ingest`** → el parser extrae texto limpio sin etiquetas y el Worker rechaza campos `html` crudos (`400`) o cuerpos `> 64 KB` (`413`) (cubierto en Tasks 1, 2 y 4).
5. **Bearer token ausente/inválido en `POST /api/smartolt/ingest`, o primer ingest con OLTs/PONs caídos** → token inválido devuelve `401` sin alterar D1; el primer ingest válido solo siembra el baseline en `push_smartolt_state` sin disparar notificaciones Push masivas (cubierto en Tasks 2, 3 y 4).

---

## File Structure

| Archivo | Acción | Responsabilidad |
|---|---|---|
| `js/domain/smartOlt.js` | Create | Normalización de KPIs, 9 OLTs, parser seguro de `get_outage_pons`, detección de cambios OLT/PON para Push, cálculo de frescura (`stale`) y validación de payload de ingest |
| `migrations/0006_smartolt_monitor.sql` | Create | Tablas D1 `smartolt_snapshot` y `push_smartolt_state` |
| `worker/smartOltRepository.js` | Create | Persistencia D1 del último snapshot y salud del agente, verificación en tiempo constante de `SMARTOLT_INGEST_TOKEN` y cálculo de `stale`/`ageSeconds` |
| `worker/pushRepository.js` | Modify | Agregar `processSmartOltStatusChangesForPush(db, env, snapshot)` con baseline inicial y deduplicación |
| `worker/router.js` | Modify | Exponer `POST /smartolt/ingest` (límite 64 KB + auth Bearer) y `GET /smartolt/status` |
| `cloudflare.config.ts` | Modify | Declarar `SMARTOLT_INGEST_TOKEN` (`bindings.secret()`) y `SMARTOLT_STALE_AFTER_SECONDS` (`'180'`) |
| `scripts/lib/smartoltAgentClient.mjs` | Create | Cliente HTTP de solo lectura contra SmartOLT con `ALLOWED_ROUTES`, `CookieJar`, login `200+Refresh`, `config.X_TOKEN`, pausas `>= 400 ms` y circuit breaker anti-IPS |
| `scripts/lib/smartoltAgentRunner.mjs` | Create | Ejecución de ciclo hacia `/api/smartolt/ingest`, reporte `circuit_open`, jitter `[60s, 75s]` y lock de instancia única |
| `scripts/smartolt-agent.mjs` | Create | CLI local con carga de `.env.smartolt-agent`, soporte `--once` y cierre limpio con `logout()` en `SIGINT`/`SIGTERM` |
| `scripts/smartolt-agent.env.example` | Create | Plantilla sin secretos para configurar el agente local (evita colisión con `.env.*` en `.gitignore`) |
| `package.json` | Modify | Agregar script `"smartolt:agent": "node scripts/smartolt-agent.mjs"` |
| `js/config.js`, `js/version.js`, `index.html`, `js/main.js` | Modify | Registrar sección `smartolt` (`#pSmartolt`, roles `ANALISTA`/`ADMIN`) y bump `APP_VERSION` `'61'` → `'62'` |
| `js/services/api.js` | Modify | Agregar `fetchSmartOltStatus(apiBase, fetchImpl)` |
| `js/ui/smartOltView.js` | Create | Vista SmartOLT: badge de frescura/IPS del agente, KPIs, filtro/tabla de 9 OLTs y cortes PON sin HTML crudo |
| `tests/smartolt-domain.test.js` | Create | Pruebas unitarias de parser, normalización, validación, cambios Push y frescura |
| `tests/worker-smartolt-repo.test.js` | Create | Pruebas de repositorio D1, Bearer auth y conservación de datos en `circuit_open` |
| `tests/worker-smartolt-push.test.js` | Create | Pruebas de baseline silencioso y alertas Push OLT/PON |
| `tests/worker-smartolt-router.test.js` | Create | Pruebas HTTP del router para `401`, `413`, `400`, `200` ingest/status y estado vacío |
| `tests/smartolt-agent-client.test.js` | Create | Pruebas del cliente SmartOLT, anti-IPS (`404` -> 30 min), login sin `Refresh` (-> 15 min) y relogin `307` |
| `tests/smartolt-agent-runner.test.js` | Create | Pruebas del runner, reporte `circuit_open`, rango de jitter y lock de instancia única |
| `tests/smartolt-view.test.js`, `tests/api.test.js` | Create / Modify | Pruebas de renderizado UI (`stale`, `circuit_open`, escape XSS) y cliente frontend `fetchSmartOltStatus` |

---

### Task 1: Dominio compartido, parser seguro y validación de ingest

**Files:**
- Create: `js/domain/smartOlt.js`
- Test: `tests/smartolt-domain.test.js`

**Interfaces:**
- Consumes: ninguno (módulo ES puro compartido entre agente local, Worker y navegador).
- Produces en `js/domain/smartOlt.js`:
  - `parseOutagePonsHtml(rawHtml: unknown): Array<{ key: string, oltName: string, ponPort: string, affectedCount: number, reason: string }>`
  - `normalizeSmartOltSnapshot(raw: { stats?: unknown, waitingAuth?: unknown, signals?: unknown, oltsState?: unknown, outagePons?: unknown, collectedAt?: string }): SmartOltSnapshot`
  - `validateSmartOltIngestPayload(body: unknown): SmartOltIngestPayload`
  - `buildSmartOltStateMap(snapshot: SmartOltSnapshot): Record<string, { kind: 'olt' | 'pon', name: string, status: string }>`
  - `detectSmartOltStateChanges(prevMap: Record<string, unknown>, snapshot: SmartOltSnapshot): Array<{ itemKey: string, kind: 'olt' | 'pon', name: string, prevStatus: string, nextStatus: string }>`
  - `computeSnapshotFreshness(receivedAtIso: string | null | undefined, nowMs?: number, staleAfterMs?: number): { stale: boolean, ageSeconds: number | null }`

- [ ] **Step 1: Write the failing tests in `tests/smartolt-domain.test.js`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseOutagePonsHtml,
  normalizeSmartOltSnapshot,
  validateSmartOltIngestPayload,
  buildSmartOltStateMap,
  detectSmartOltStateChanges,
  computeSnapshotFreshness,
} from '../js/domain/smartOlt.js';

test('parseOutagePonsHtml strips style/script tags and extracts plain text rows', () => {
  const html = `
    <style>.pon-outage-wrap { color: red; }</style>
    <script>alert(1)</script>
    <table class="table"><tbody>
      <tr onclick="x()"><td>202 - OLT-HUAWEI-CARUPANO</td><td>0/1/4</td><td>18 ONUs</td><td>LOS</td></tr>
    </tbody></table>`;
  const rows = parseOutagePonsHtml(html);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].oltName, '202 - OLT-HUAWEI-CARUPANO');
  assert.equal(rows[0].ponPort, '0/1/4');
  assert.equal(rows[0].affectedCount, 18);
  assert.equal(rows[0].reason, 'LOS');
  assert.ok(!JSON.stringify(rows).includes('<'));
});

test('normalizeSmartOltSnapshot builds KPIs, OLTs and outagePons without raw HTML', () => {
  const snap = normalizeSmartOltSnapshot({
    stats: { online: 7470, offline: 159, power_fail: 251, los: 36, total_offline: 446, total_auth: 10508, disabled: 2594, updated_date: '09:43' },
    waitingAuth: { waiting_auth: 168, gpon_waiting_auth: 168, epon_waiting_auth: 0 },
    signals: { signal_critical: '408', signal_warning: '1339', total_signal_low: 1747 },
    oltsState: { olts: [{ id: 202, status_dot: 'green', status_title: 'Online', onus_count: '3530', trap_state: 'ok', trap_title: 'Traps OK' }] },
    outagePons: { status: true, count: 1, html: '<table><tr><td>202 - OLT</td><td>0/2/1</td><td>5</td><td>Power fail</td></tr></table>' },
    collectedAt: '2026-12-13T14:00:00.000Z',
  });
  assert.equal(snap.kpis.online, 7470);
  assert.equal(snap.kpis.waitingAuth, 168);
  assert.equal(snap.kpis.signalCritical, 408);
  assert.equal(snap.olts.length, 1);
  assert.equal(snap.olts[0].statusCode, 'online');
  assert.equal(snap.outagePons.length, 1);
});

test('validateSmartOltIngestPayload rejects payloads containing raw html fields or markup', () => {
  assert.throws(
    () => validateSmartOltIngestPayload({ agentHealth: { status: 'ok' }, snapshot: { html: '<div>bad</div>' } }),
    /html/i
  );
  const valid = validateSmartOltIngestPayload({
    agentHealth: { status: 'circuit_open', reason: 'HTTP_404_IPS_GUARD', cooldownUntil: '2026-12-13T14:30:00.000Z' },
  });
  assert.equal(valid.agentHealth.status, 'circuit_open');
});

test('detectSmartOltStateChanges detects OLT drop and new/cleared PON outages', () => {
  const prevSnap = normalizeSmartOltSnapshot({
    oltsState: { olts: [{ id: 202, status_dot: 'green', status_title: 'Online', onus_count: 100 }] },
    outagePons: { count: 0, html: '' },
  });
  const prevMap = buildSmartOltStateMap(prevSnap);
  const nextSnap = normalizeSmartOltSnapshot({
    oltsState: { olts: [{ id: 202, status_dot: 'red', status_title: 'Offline', onus_count: 100 }] },
    outagePons: { count: 1, html: '<table><tr><td>202 - OLT</td><td>0/1/1</td><td>12</td><td>LOS</td></tr></table>' },
  });
  const changes = detectSmartOltStateChanges(prevMap, nextSnap);
  assert.equal(changes.length, 2);
  assert.equal(changes.some((c) => c.kind === 'olt' && c.nextStatus === 'offline'), true);
  assert.equal(changes.some((c) => c.kind === 'pon' && c.nextStatus === 'outage'), true);
});

test('computeSnapshotFreshness marks stale after 180 seconds', () => {
  const now = Date.parse('2026-12-13T14:05:00.000Z');
  assert.deepEqual(computeSnapshotFreshness('2026-12-13T14:04:00.000Z', now, 180_000), { stale: false, ageSeconds: 60 });
  assert.deepEqual(computeSnapshotFreshness('2026-12-13T14:01:59.000Z', now, 180_000), { stale: true, ageSeconds: 181 });
  assert.deepEqual(computeSnapshotFreshness(null, now, 180_000), { stale: true, ageSeconds: null });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/smartolt-domain.test.js`
Expected: FAIL with module not found `js/domain/smartOlt.js`.

- [ ] **Step 3: Implement `js/domain/smartOlt.js`**

Implementar en `js/domain/smartOlt.js` las 6 funciones exportadas:
- `parseOutagePonsHtml(rawHtml)`: remover bloques `<style>...</style>` y `<script>...</script>`, extraer filas `<tr>...</tr>` y celdas `<td>...</td>`, decodificar entidades HTML básicas y limpiar cualquier etiqueta residual (`/<[^>]*>/g`) dejando texto plano (`oltName`, `ponPort`, `affectedCount`, `reason`, `key = "${oltName}::${ponPort}"`).
- `normalizeSmartOltSnapshot(raw)`: mapear valores numéricos seguros (`Number(...) || 0`), normalizar `status_dot` (`green` → `'online'`, `red`/`danger` → `'offline'`, otros → `'unknown'`), y devolver `{ collectedAt, kpis, olts, outageCount, outagePons }`.
- `validateSmartOltIngestPayload(body)`: validar `agentHealth.status` en `['ok', 'circuit_open', 'error']`; recorrer recursivamente el objeto y rechazar con `Error('El payload no puede incluir HTML crudo')` si alguna clave se llama `html` o algún string contiene `<style`, `<script` o `<table`; cuando `agentHealth.status === 'ok'`, exigir `snapshot` normalizado válido.
- `buildSmartOltStateMap` y `detectSmartOltStateChanges`: generar mapa determinista por `olt:<id>` y `pon:<key>` detectando cambios `online <-> offline` y aparición/resolución (`outage <-> cleared`) de cortes PON.
- `computeSnapshotFreshness`: calcular diferencia en segundos y devolver `stale: true` cuando falta timestamp o `ageSeconds * 1000 > staleAfterMs`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/smartolt-domain.test.js`
Expected: PASS (5/5 tests green).

---

### Task 2: Migración D1 y repositorio Worker (`worker/smartOltRepository.js`)

**Files:**
- Create: `migrations/0006_smartolt_monitor.sql`
- Create: `worker/smartOltRepository.js`
- Test: `tests/worker-smartolt-repo.test.js`

**Interfaces:**
- Consumes: `validateSmartOltIngestPayload`, `computeSnapshotFreshness` (`js/domain/smartOlt.js`); `HttpError` (`worker/errors.js`); `nowCaracasSql` (`worker/mappers.js`).
- Produces en `worker/smartOltRepository.js`:
  - `ensureSmartOltTables(db): Promise<void>`
  - `verifySmartOltIngestToken(request, env): void` (lanza `HttpError(503, ..., 'SMARTOLT_NOT_CONFIGURED')` si no existe `env.SMARTOLT_INGEST_TOKEN`, o `HttpError(401, ..., 'UNAUTHORIZED')` si el header `Authorization: Bearer ...` falta o no coincide en comparación de tiempo constante)
  - `saveSmartOltSnapshot(db, payload, receivedAtIso?: string): Promise<{ receivedAt: string, agentStatus: string }>`
  - `getSmartOltSnapshot(db, options?: { nowMs?: number, staleAfterMs?: number }): Promise<{ hasData: boolean, stale: boolean, ageSeconds: number | null, agentHealth: object, data: object | null, collectedAt: string | null, receivedAt: string | null }>`

- [ ] **Step 1: Create `migrations/0006_smartolt_monitor.sql`**

Definir dos tablas idempotentes (`CREATE TABLE IF NOT EXISTS`):
- `smartolt_snapshot`: `id INTEGER PRIMARY KEY CHECK (id = 1)`, `snapshot_json TEXT`, `agent_health_json TEXT NOT NULL`, `collected_at TEXT`, `received_at TEXT`, `updated_at TEXT NOT NULL`.
- `push_smartolt_state`: `id INTEGER PRIMARY KEY CHECK (id = 1)`, `states_json TEXT NOT NULL DEFAULT '{}'`, `updated_at TEXT NOT NULL`.

- [ ] **Step 2: Write the failing tests in `tests/worker-smartolt-repo.test.js`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockD1 } from './helpers/d1Mock.js';
import {
  verifySmartOltIngestToken,
  saveSmartOltSnapshot,
  getSmartOltSnapshot,
} from '../worker/smartOltRepository.js';

test('verifySmartOltIngestToken enforces 503 when unconfigured and 401 on mismatch', () => {
  const reqNoAuth = new Request('https://example.test/api/smartolt/ingest', { method: 'POST' });
  assert.throws(() => verifySmartOltIngestToken(reqNoAuth, {}), { status: 503 });
  assert.throws(() => verifySmartOltIngestToken(reqNoAuth, { SMARTOLT_INGEST_TOKEN: 'sec-123' }), { status: 401 });
  const reqBad = new Request('https://example.test/api/smartolt/ingest', {
    method: 'POST',
    headers: { Authorization: 'Bearer wrong-token' },
  });
  assert.throws(() => verifySmartOltIngestToken(reqBad, { SMARTOLT_INGEST_TOKEN: 'sec-123' }), { status: 401 });
  const reqOk = new Request('https://example.test/api/smartolt/ingest', {
    method: 'POST',
    headers: { Authorization: 'Bearer sec-123' },
  });
  assert.doesNotThrow(() => verifySmartOltIngestToken(reqOk, { SMARTOLT_INGEST_TOKEN: 'sec-123' }));
});

test('saveSmartOltSnapshot preserves last snapshot when agent reports circuit_open', async () => {
  const db = createMockD1();
  await saveSmartOltSnapshot(
    db,
    {
      agentHealth: { status: 'ok' },
      snapshot: {
        collectedAt: '2026-12-13T14:00:00.000Z',
        kpis: { online: 7470, offline: 446, powerFail: 251, los: 36, offlineOther: 159, disabled: 2594, totalAuth: 10508, waitingAuth: 168, signalCritical: 408, signalWarning: 1339, totalSignalLow: 1747, updatedDate: '10:00' },
        olts: [{ id: 202, name: 'OLT-202', statusCode: 'online', statusLabel: 'Online', onusCount: 3530 }],
        outageCount: 0,
        outagePons: [],
      },
    },
    '2026-12-13T14:00:05.000Z'
  );

  await saveSmartOltSnapshot(
    db,
    { agentHealth: { status: 'circuit_open', reason: 'HTTP_404_IPS_GUARD', cooldownUntil: '2026-12-13T14:30:00.000Z' } },
    '2026-12-13T14:01:00.000Z'
  );

  const res = await getSmartOltSnapshot(db, {
    nowMs: Date.parse('2026-12-13T14:04:00.000Z'),
    staleAfterMs: 180_000,
  });
  assert.equal(res.hasData, true);
  assert.equal(res.data.olts.length, 1);
  assert.equal(res.agentHealth.status, 'circuit_open');
  assert.equal(res.stale, true);
  assert.equal(res.ageSeconds, 235);
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `node --test tests/worker-smartolt-repo.test.js`
Expected: FAIL with module not found `worker/smartOltRepository.js`.

- [ ] **Step 4: Implement `worker/smartOltRepository.js`**

Implementar `ensureSmartOltTables`, `verifySmartOltIngestToken` (comparación XOR de longitud fija en tiempo constante), `saveSmartOltSnapshot` (actualizando `snapshot_json` + `received_at` solo cuando llega `snapshot` válido y actualizando `agent_health_json` siempre, para que un reporte `circuit_open` no borre la última lectura útil), y `getSmartOltSnapshot` (usando `computeSnapshotFreshness`).

- [ ] **Step 5: Run test to verify it passes**

Run: `node --test tests/worker-smartolt-repo.test.js`
Expected: PASS.

---

### Task 3: Alertas Web Push de SmartOLT (`worker/pushRepository.js`)

**Files:**
- Modify: `worker/pushRepository.js`
- Test: `tests/worker-smartolt-push.test.js`

**Interfaces:**
- Consumes: `buildSmartOltStateMap`, `detectSmartOltStateChanges` (`js/domain/smartOlt.js`); `sendWebPushMessage`, `getVapidConfig` (`worker/webPush.js`).
- Produces en `worker/pushRepository.js`:
  - `processSmartOltStatusChangesForPush(db, env, snapshot): Promise<{ seeded: boolean, changesCount: number, sent: number }>`

- [ ] **Step 1: Write the failing tests in `tests/worker-smartolt-push.test.js`**

Escribir pruebas verificando:
1. Primer ingest con `push_smartolt_state` vacío siembra el mapa inicial sin enviar Push (`seeded: true, sent: 0`).
2. Segundo ingest donde OLT 202 pasa de `online` a `offline` o aparece un nuevo corte PON envía Push a suscriptores registrados con tag determinista `smartolt-change-...` y `url: '/?page=smartolt'`.
3. Tercer ingest con idéntico estado devuelve `{ seeded: false, changesCount: 0, sent: 0 }`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/worker-smartolt-push.test.js`
Expected: FAIL (`processSmartOltStatusChangesForPush` not exported).

- [ ] **Step 3: Add `processSmartOltStatusChangesForPush(db, env, snapshot)` to `worker/pushRepository.js`**

Asegurar tabla `push_smartolt_state` en `ensurePushTables(db)`, replicando el patrón de `processAdminOltStatusChangesForPush` (lectura de fila `id = 1`, seed silencioso en primera ejecución, envío por `PUSH_SENDER` o `sendWebPushMessage`, limpieza de suscripciones `404`/`410`, y actualización de `states_json`).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/worker-smartolt-push.test.js`
Expected: PASS.

---

### Task 4: Rutas del Worker y configuración Cloudflare (`worker/router.js`, `cloudflare.config.ts`)

**Files:**
- Modify: `worker/router.js`
- Modify: `cloudflare.config.ts`
- Test: `tests/worker-smartolt-router.test.js`

**Interfaces:**
- Consumes: `verifySmartOltIngestToken`, `saveSmartOltSnapshot`, `getSmartOltSnapshot` (`worker/smartOltRepository.js`); `processSmartOltStatusChangesForPush` (`worker/pushRepository.js`).
- Produces en `worker/router.js`:
  - `POST /api/smartolt/ingest` → `200 { ok: true, receivedAt, agentStatus }` (rechaza `> 65_536` bytes con `413 PAYLOAD_TOO_LARGE`, JSON inválido o HTML crudo con `400`, token inválido con `401`)
  - `GET /api/smartolt/status` → `200 { ok: true, hasData, stale, ageSeconds, agentHealth, data, collectedAt, receivedAt }`

- [ ] **Step 1: Write the failing tests in `tests/worker-smartolt-router.test.js`**

Probar contra `handleApiRequest(request, env)`:
- `POST /api/smartolt/ingest` sin Bearer → `401`.
- `POST /api/smartolt/ingest` con payload `> 65_536` bytes → `413`.
- `POST /api/smartolt/ingest` con `{ snapshot: { html: '<script>' } }` → `400`.
- `GET /api/smartolt/status` antes de cualquier ingest → `200` con `hasData: false, stale: true, data: null`.
- `POST /api/smartolt/ingest` válido con Bearer correcto → `200`, dispara `PUSH_SENDER` en segundo ingest con caída, y `GET /api/smartolt/status` posterior retorna `hasData: true, stale: false`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/worker-smartolt-router.test.js`
Expected: FAIL (`404 Ruta no encontrada`).

- [ ] **Step 3: Update `worker/router.js` and `cloudflare.config.ts`**

- En `worker/router.js`: agregar `'/smartolt/ingest': ['POST']` y `'/smartolt/status': ['GET']` a `STATIC_ROUTES`; en `POST /smartolt/ingest`, validar `verifySmartOltIngestToken(request, env)`, verificar tamaño máximo `65_536` bytes sobre `request.text()` (`413`), guardar vía `saveSmartOltSnapshot`, y si `agentHealth.status === 'ok'` e `isPushEnabled(env)`, encolar `processSmartOltStatusChangesForPush` con `runBackgroundTask(ctx, ...)`.
- En `cloudflare.config.ts`: agregar `SMARTOLT_INGEST_TOKEN: bindings.secret()` y `SMARTOLT_STALE_AFTER_SECONDS: bindings.text('180')`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/worker-smartolt-router.test.js`
Expected: PASS.

---

### Task 5: Cliente local SmartOLT con protección anti-IPS (`scripts/lib/smartoltAgentClient.mjs`)

**Files:**
- Create: `scripts/lib/smartoltAgentClient.mjs`
- Test: `tests/smartolt-agent-client.test.js`

**Interfaces:**
- Consumes: `normalizeSmartOltSnapshot` (`js/domain/smartOlt.js`).
- Produces en `scripts/lib/smartoltAgentClient.mjs`:
  - `ALLOWED_ROUTES`: `Set` congelado con las 8 rutas exactas (`POST /auth/login`, `GET /`, `GET /dashboard/get_onus_stats/`, `GET /dashboard/get_waiting_auth/`, `GET /dashboard/get_onus_signals/`, `GET /dashboard/get_olts_state/`, `GET /dashboard/get_outage_pons/`, `GET /auth/logout`).
  - `createSmartOltAgentClient({ baseUrl, identity, password, fetchImpl, sleepImpl, nowImpl, minDelayMs = 400, requestTimeoutMs = 15_000, sessionTtlMs = 6_000_000, ipsCooldownMs = 1_800_000, loginCooldownMs = 900_000 })`:
    - `collectSnapshot(): Promise<SmartOltSnapshot>`
    - `logout(): Promise<void>`
    - `getCircuitState(): { open: boolean, reason: string | null, openedAt: number | null, cooldownUntil: number | null }`

- [ ] **Step 1: Write the failing tests in `tests/smartolt-agent-client.test.js`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSmartOltAgentClient } from '../scripts/lib/smartoltAgentClient.mjs';

test('collectSnapshot logs in via 200+Refresh, extracts X_TOKEN, waits between calls and normalizes data', async () => {
  const calls = [];
  const delays = [];
  const fakeFetch = async (url, init = {}) => {
    calls.push(`${init.method || 'GET'} ${new URL(url).pathname}`);
    if (url.endsWith('/auth/login')) {
      return new Response('', {
        status: 200,
        headers: {
          Refresh: '0;url=https://fibextelecom.smartolt.com/',
          'Set-Cookie': 'fibextelecom_session=abc; Path=/; HttpOnly; Secure; SameSite=Lax',
        },
      });
    }
    if (new URL(url).pathname === '/') {
      return new Response(`<script>config = { X_TOKEN: '${'a'.repeat(64)}' }</script>`, { status: 200 });
    }
    if (url.includes('get_onus_stats')) return Response.json({ online: 10, total_auth: 12 });
    if (url.includes('get_waiting_auth')) return Response.json({ waiting_auth: 1 });
    if (url.includes('get_onus_signals')) return Response.json({ total_signal_low: 2 });
    if (url.includes('get_olts_state')) return Response.json({ olts: [{ id: 202, status_dot: 'green', status_title: 'Online', onus_count: 10 }] });
    if (url.includes('get_outage_pons')) return Response.json({ status: true, count: 0, html: '' });
    throw new Error('Unexpected URL ' + url);
  };
  const client = createSmartOltAgentClient({
    baseUrl: 'https://fibextelecom.smartolt.com',
    identity: 'svc',
    password: 'pw',
    fetchImpl: fakeFetch,
    sleepImpl: async (ms) => { delays.push(ms); },
    nowImpl: () => 1_700_000_000_000,
  });
  const snap = await client.collectSnapshot();
  assert.equal(snap.kpis.online, 10);
  assert.ok(delays.every((d) => d >= 400));
  assert.equal(calls[0], 'POST /auth/login');
});

test('single HTTP 404 aborts remaining endpoints and opens circuit breaker for 30 minutes', async () => {
  let now = 1_700_000_000_000;
  const calls = [];
  const fakeFetch = async (url, init = {}) => {
    const p = new URL(url).pathname;
    calls.push(p);
    if (p === '/auth/login') {
      return new Response('', { status: 200, headers: { Refresh: '0;url=/', 'Set-Cookie': 'fibextelecom_session=s1; Path=/' } });
    }
    if (p === '/') return new Response(`config = { X_TOKEN: '${'b'.repeat(64)}' }`, { status: 200 });
    if (p === '/dashboard/get_onus_stats/') return Response.json({ online: 1 });
    if (p === '/dashboard/get_waiting_auth/') return new Response('Not Found', { status: 404 });
    throw new Error('Should not reach ' + p);
  };
  const client = createSmartOltAgentClient({
    baseUrl: 'https://fibextelecom.smartolt.com',
    identity: 'svc',
    password: 'pw',
    fetchImpl: fakeFetch,
    sleepImpl: async () => {},
    nowImpl: () => now,
  });

  await assert.rejects(() => client.collectSnapshot(), (err) => err.code === 'SMARTOLT_HTTP_404');
  assert.deepEqual(calls, ['/auth/login', '/', '/dashboard/get_onus_stats/', '/dashboard/get_waiting_auth/']);
  const state = client.getCircuitState();
  assert.equal(state.open, true);
  assert.equal(state.reason, 'HTTP_404_IPS_GUARD');
  assert.equal(state.cooldownUntil, now + 1_800_000);

  // Within 30 min cooldown, zero fetch calls are allowed
  now += 60_000;
  await assert.rejects(() => client.collectSnapshot(), (err) => err.code === 'SMARTOLT_CIRCUIT_OPEN');
  assert.equal(calls.length, 4);
});

test('login returning 200 without Refresh header opens circuit breaker for 15 minutes without retry', async () => {
  let loginAttempts = 0;
  const client = createSmartOltAgentClient({
    baseUrl: 'https://fibextelecom.smartolt.com',
    identity: 'svc',
    password: 'pw',
    fetchImpl: async () => {
      loginAttempts += 1;
      return new Response('<html>Login failed</html>', { status: 200 });
    },
    sleepImpl: async () => {},
    nowImpl: () => 1_700_000_000_000,
  });
  await assert.rejects(() => client.collectSnapshot(), (err) => err.code === 'SMARTOLT_LOGIN_FAILED');
  assert.equal(loginAttempts, 1);
  assert.equal(client.getCircuitState().open, true);
  assert.equal(client.getCircuitState().cooldownUntil, 1_700_000_000_000 + 900_000);
});

test('307 redirect on dashboard endpoint triggers exactly one relogin and succeeds', async () => {
  let loginCount = 0;
  let statsCount = 0;
  const fakeFetch = async (url) => {
    const p = new URL(url).pathname;
    if (p === '/auth/login') {
      loginCount += 1;
      return new Response('', {
        status: 200,
        headers: { Refresh: '0;url=/', 'Set-Cookie': `fibextelecom_session=s${loginCount}; Path=/` },
      });
    }
    if (p === '/') return new Response(`config = { X_TOKEN: '${'c'.repeat(64)}' }`, { status: 200 });
    if (p === '/dashboard/get_onus_stats/') {
      statsCount += 1;
      if (statsCount === 1) {
        return new Response('', { status: 307, headers: { Location: 'https://fibextelecom.smartolt.com/auth/login' } });
      }
      return Response.json({ online: 50, total_auth: 55 });
    }
    if (p === '/dashboard/get_waiting_auth/') return Response.json({ waiting_auth: 0 });
    if (p === '/dashboard/get_onus_signals/') return Response.json({ total_signal_low: 0 });
    if (p === '/dashboard/get_olts_state/') return Response.json({ olts: [] });
    if (p === '/dashboard/get_outage_pons/') return Response.json({ status: true, count: 0, html: '' });
    throw new Error('Unexpected ' + p);
  };
  const client = createSmartOltAgentClient({
    baseUrl: 'https://fibextelecom.smartolt.com',
    identity: 'svc',
    password: 'pw',
    fetchImpl: fakeFetch,
    sleepImpl: async () => {},
    nowImpl: () => 1_700_000_000_000,
  });
  const snap = await client.collectSnapshot();
  assert.equal(loginCount, 2);
  assert.equal(statsCount, 2);
  assert.equal(snap.kpis.online, 50);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/smartolt-agent-client.test.js`
Expected: FAIL with module not found `scripts/lib/smartoltAgentClient.mjs`.

- [ ] **Step 3: Implement `scripts/lib/smartoltAgentClient.mjs`**

Implementar `ALLOWED_ROUTES` (lanzar `SMARTOLT_ROUTE_NOT_ALLOWED` antes de `fetch` si no pertenece), `CookieJar` en memoria, `guardedFetch` con `redirect: 'manual'` y `AbortSignal.timeout(requestTimeoutMs)`, validación de `200 + Refresh + fibextelecom_session` en login, pausa `sleepImpl(minDelayMs)` entre peticiones, apertura inmediata de circuito ante `404` (`1_800_000 ms`), login fallido (`900_000 ms`), o errores de red/timeout (`900_000 ms` escalable a `1_800_000 ms`), y 1 único relogin ante `307` hacia `/auth/login`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/smartolt-agent-client.test.js`
Expected: PASS.

---

### Task 6: Runner del agente local, CLI y plantilla de configuración

**Files:**
- Create: `scripts/lib/smartoltAgentRunner.mjs`
- Create: `scripts/smartolt-agent.mjs`
- Create: `scripts/smartolt-agent.env.example`
- Modify: `package.json`
- Test: `tests/smartolt-agent-runner.test.js`

**Interfaces:**
- Consumes: `createSmartOltAgentClient` (`scripts/lib/smartoltAgentClient.mjs`).
- Produces en `scripts/lib/smartoltAgentRunner.mjs`:
  - `computeNextDelayMs(baseMs?: number, jitterMaxMs?: number, randomFn?: () => number): number`
  - `runSmartOltAgentCycle({ client, ingestUrl, ingestToken, fetchImpl, nowImpl, lastReportedCircuitAt }): Promise<{ ok: boolean, status: string, sentIngest: boolean }>`
  - `acquireLockFile(lockPath: string): Promise<() => Promise<void>>`

- [ ] **Step 1: Write the failing tests in `tests/smartolt-agent-runner.test.js`**

Probar:
1. `runSmartOltAgentCycle` exitoso recolecta snapshot y envía `POST ingestUrl` con `Authorization: Bearer <token>` y `agentHealth: { status: 'ok' }`.
2. Cuando `collectSnapshot()` abre el circuito o el circuito ya está abierto, envía un reporte `agentHealth: { status: 'circuit_open', reason, cooldownUntil }` una sola vez por apertura sin volver a tocar SmartOLT.
3. `computeNextDelayMs(60_000, 15_000, fn)` siempre retorna valores en `[60_000, 75_000]`.
4. `acquireLockFile` en un directorio temporal bloquea una segunda instancia activa con el mismo archivo lock y se libera al llamar el cleanup devuelto.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/smartolt-agent-runner.test.js`
Expected: FAIL with module not found `scripts/lib/smartoltAgentRunner.mjs`.

- [ ] **Step 3: Implement `scripts/lib/smartoltAgentRunner.mjs`, `scripts/smartolt-agent.mjs`, `scripts/smartolt-agent.env.example` and update `package.json`**

- `smartoltAgentRunner.mjs`: orquesta ciclo, reporte `circuit_open` deduplicado, `computeNextDelayMs` y lock file verificando si el PID guardado sigue vivo antes de rechazar.
- `smartolt-agent.mjs`: lee `.env.smartolt-agent` (sin imprimir credenciales en logs), soporta `--once`, corre el loop con `computeNextDelayMs(60_000, 15_000)` y en `SIGINT`/`SIGTERM` invoca `await client.logout()` y libera el lock.
- `scripts/smartolt-agent.env.example`: documentar `SMARTOLT_BASE_URL`, `SMARTOLT_USER`, `SMARTOLT_PASSWORD`, `SMARTOLT_INGEST_URL`, `SMARTOLT_INGEST_TOKEN` (con valores vacíos/marcadores).
- `package.json`: añadir `"smartolt:agent": "node scripts/smartolt-agent.mjs"`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/smartolt-agent-runner.test.js`
Expected: PASS.

---

### Task 7: Interfaz web SmartOLT en `Registro-noc`

**Files:**
- Modify: `js/config.js`
- Modify: `js/version.js`
- Modify: `js/services/api.js`
- Create: `js/ui/smartOltView.js`
- Modify: `index.html`
- Modify: `js/main.js`
- Test: `tests/smartolt-view.test.js`
- Modify: `tests/api.test.js`

**Interfaces:**
- Consumes: `GET /api/smartolt/status` (Task 4), `computeSnapshotFreshness` (`js/domain/smartOlt.js`), `escapeHtml` (`js/domain/formatters.js`).
- Produces:
  - `fetchSmartOltStatus(apiBase, fetchImpl)` en `js/services/api.js`
  - `initSmartOltView(options)` / `refreshSmartOltView()` en `js/ui/smartOltView.js`
  - Navegación `data-go="smartolt"` y sección `#pSmartolt` en `index.html` y `js/main.js`.

- [ ] **Step 1: Write the failing tests in `tests/smartolt-view.test.js` and `tests/api.test.js`**

Probar:
- `fetchSmartOltStatus` normaliza respuesta `{ hasData, stale, ageSeconds, agentHealth, data, collectedAt, receivedAt }`.
- `smartOltView` renderiza:
  - Estado `stale: true` con badge `"Desactualizado"` y antigüedad legible.
  - Estado `agentHealth.status === 'circuit_open'` con aviso visible de protección IPS (`cooldownUntil`).
  - KPIs (`online`, `totalOffline`, `waitingAuth`, `totalSignalLow`), tabla de 9 OLTs con filtro por texto y estado, y tabla de cortes PON escapando todo texto con `escapeHtml()` (sin interpretar `<script>`/`<img onerror>`).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/smartolt-view.test.js tests/api.test.js`
Expected: FAIL.

- [ ] **Step 3: Implement `fetchSmartOltStatus`, `js/ui/smartOltView.js`, and wire `js/config.js`, `js/version.js`, `index.html`, `js/main.js`**

- En `js/config.js`, `js/version.js` e `index.html`: subir `APP_VERSION` / `VERSION` de `'61'` a `'62'`, agregar `'smartolt'` a `ROLE_ALLOWED_PAGES.analista` y `ROLE_ALLOWED_PAGES.admin`.
- En `index.html` y `js/main.js`: añadir botón de navegación lateral `SmartOLT` (`data-go="smartolt"`) y sección `#pSmartolt` con badge de estado del agente local, tarjetas KPI, barra de filtros de OLTs, tabla de OLTs, tabla de cortes PON, botón `"Actualizar"` (consulta `GET /api/smartolt/status`) y enlace externo informativo `"Abrir SmartOLT"` (`https://fibextelecom.smartolt.com`, `target="_blank" rel="noopener noreferrer"`).
- En `js/ui/smartOltView.js`: poller cada 60 s con `createBackgroundInterval`, render seguro usando exclusivamente `escapeHtml()` y disparo de alerta sonora/Web Push si está habilitado.

- [ ] **Step 4: Run test and build verification**

Run: `node --test`
Expected: ALL tests PASS (sin red real contra SmartOLT).
Run: `.\node_modules\.bin\cf.cmd build`
Expected: Build completes with exit code 0.
