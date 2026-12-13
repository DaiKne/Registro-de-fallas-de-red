# AGENTS.md — Integración con SmartOLT (`fibextelecom.smartolt.com`)

Este documento fija las reglas operativas, contratos verificados y convenciones para integrar aplicaciones externas (como **Registro-noc**) con la instancia **SmartOLT** del tenant **`fibextelecom`** (`https://fibextelecom.smartolt.com`, marca visible `FIBEX TELECOM`). SmartOLT expone una **API REST oficial v1.0** (`/api/*`, OpenAPI en `https://www.smartolt.com/openapi.json`) y una interfaz web PHP/CodeIgniter con endpoints JSON internos.

Documento de referencia obligatorio: [`INFORME-SmartOLT.md`](./INFORME-SmartOLT.md).

---

## 1. Reglas no negociables

1. **Solo lectura por defecto.** Ninguna acción que modifique OLTs, ONUs, puertos CATV, perfiles de velocidad, parámetros TR-069, presets de autorización, tickets, mapas/ODBs o preferencias (`authorize_with_preset`, `enable`, `disable`, `reboot`, `delete`, `set_*_enabled`, `/api/system/write`, `tickets/add`) se ejecuta sin autorización explícita y por escrito, con _dry-run_ y plan de contingencia.
2. **Cero secretos en el repositorio.** API Keys (`X-Token`), usuario/contraseña de sesión web, cookies (`fibextelecom_session`) y tokens internos (`config.X_TOKEN`) se leen exclusivamente desde variables de entorno o _secret manager_ (`.dev.vars`, Cloudflare Secrets, `api/config.local.php`). Nunca en código, tests, fixtures, capturas ni documentación.
3. **No eludir controles.** No intentar evadir la restricción por **IP allowlist** (red WiFi autorizada), el IPS/Firewall, los permisos RBAC (`403 forbidden`) ni los límites de tasa (`429`). Si una ruta o API devuelve `403` por permisos de rol, reportar al administrador de SmartOLT.
4. **Prohibido sondear rutas no verificadas (`404`).** Una ráfaga de ~**9 respuestas `404` consecutivas** dispara el bloqueo temporal de la IP de origen en el IPS de SmartOLT (`ECONNRESET` / `ConnectTimeoutError` en `:443`). Dado que la red WiFi comparte IP pública, un sondeo o bug de rutas erróneas puede desconectar a todo el equipo NOC. Usar **únicamente** rutas del catálogo verificado (§8) o de `openapi.json`.
5. **No aprovechar hallazgos de seguridad.** La ausencia de token CSRF en `/auth/login`, el logout por `GET /auth/logout` o la omisión de `X-Token` en `/dashboard/get_onus_stats/` se documentan; nunca se explotan ni se asumen como comportamiento seguro.
6. **Protección de datos personales (PII):** las vistas y endpoints de ONUs, tickets y mapas exponen nombres, direcciones, coordenadas GPS, números de serie y notas. Aplicar minimización, nunca registrar PII en logs ni guardar volcados completos en claro sin cifrado.
7. **Credenciales dedicadas:** solicitar al administrador de `fibextelecom.smartolt.com` una **API Key oficial** dedicada (de solo lectura inicialmente) o, en su defecto, una cuenta de servicio con rol mínimo. Nunca usar credenciales personales en producción.
8. **Respetar cuotas y hardware OLT:** usar SSE/Webhooks en lugar de polling continuo; aplicar caché con TTL (`45–60 s`) y retardo aleatorio (*jitter*) en tareas programadas; usar `async=1` en lotes aprobados y respetar `Retry-After` en `429`.
9. **Autorización previa** para cambios que afecten a 2+ archivos, dependencias, esquema de datos o cualquier operación de escritura.

---

## 2. Hechos del sistema (verificados)

| Elemento | Valor |
|---|---|
| Base URL | `https://fibextelecom.smartolt.com` (versión `3.63.0`, nodo `fra1.smartolt.com`) |
| Restricción de red | **IP Allowlist:** accesible únicamente desde la IP de la red WiFi autorizada |
| Protección IPS | Bloqueo temporal de IP tras ráfaga de ~9 `404` consecutivos (`ECONNRESET` → DROP `:443`) |
| Backend web | Apache + PHP + **CodeIgniter 3** + **Ion Auth** |
| API REST oficial | `https://fibextelecom.smartolt.com/api/*` (OpenAPI v1.0 en `https://www.smartolt.com/openapi.json`, **144 endpoints**: 45 GET / 99 POST) |
| Autenticación oficial | Cabecera `X-Token: <API_KEY>` |
| Login web | `POST /auth/login` → **HTTP `200`** (`Content-Length: 0`) + cabecera **`Refresh: 0;url=...`** (NO `302 Location`) |
| Cookie de sesión web | `fibextelecom_session` (`Secure`, `HttpOnly`, `SameSite=Lax`, `Max-Age=7200` = 2 h) |
| Token AJAX interno | `config.X_TOKEN` (64 hex) inyectado en el HTML de `/`; requerido en `/header_bell/poll` (`405` si falta) |
| Tiempo real | Oficial: SSE `/api/onu/get_event_stream` + Webhooks; Frontend: `SmartOLTStatusPush` (SSE `:8443`) + `SmartOLTPolling` (60 s) |
| CORS | Cerrado (`Access-Control-Allow-Origin` ausente en `OPTIONS` y respuestas) |
| Alcance del perfil NOC | **9 OLTs** (`202, 207, 208, 233, 257, 267, 270, 271, 282`), sin acceso a `/settings/*` ni permisos en `/api/system/*` (`403 forbidden`) |
| Cuotas API oficial | `1.000` llamadas/h (normal), `5.000` llamadas/h (`async=1`), `15` llamadas/s (bloqueo 10 s); `429` + `Retry-After` |

> El detalle completo de pruebas, cabeceras y hallazgos está en [`INFORME-SmartOLT.md`](./INFORME-SmartOLT.md).

---

## 3. Secuencia canónica de autenticación y sesión

### Modo A — API Key oficial (recomendado)

```text
Toda petición a /api/*:
  X-Token: <SMARTOLT_API_TOKEN>
  Accept: application/json
```

- Validar `res.status === 200` y `body.status === true`.
- Ante `res.status === 429`, leer `Retry-After` y `X-RateLimit-Reset` y pausar antes de reintentar.

### Modo B — Sesión web CodeIgniter / Ion Auth (alternativa transitoria de solo lectura)

```text
1. GET  /auth/login              -> 200 HTML (no emite cookies ni token CSRF)
2. POST /auth/login              -> 200 (len 0) + cabecera Refresh: 0;url=https://fibextelecom.smartolt.com/
     (enviar referrer='', identity, password; emite cookie fibextelecom_session)
3. GET  /                        -> 200 HTML dashboard; extraer config.X_TOKEN (64 hex)
4. GET  /dashboard/get_*         -> 200 JSON (enviar Cookie + X-Token + X-Requested-With)
5. GET  /header_bell/poll        -> 200 JSON (exige Cookie + X-Token; sin X-Token responde 405)
6. (logout) GET /auth/logout     -> 200 + Refresh; invalida la sesión en servidor inmediatamente
```

### Modo C — Eventos en tiempo real

- **Vía API oficial (recomendada):** consumir `GET /api/onu/get_event_stream` (SSE) con `X-Token` o registrar un Webhook HTTPS en SmartOLT para recibir los 14 tipos de eventos (`onu.status_changed`, `pon.outage_started`, `olt.outage_started`, etc.).
- **Vía frontend (referencia):** el navegador abre `EventSource` contra `smartolt-status-push` (`https://*:8443`) y hace fallback a `SmartOLTPolling` cada 60 s.

Reglas operativas de sesión:

- **Un `CookieJar` por sesión** en memoria; nunca persistir cookies en claro en disco o KV sin cifrado.
- **Nunca reintentar automáticamente un login fallido** con contraseña.
- **Relogin único proactivo** ante `307` hacia `/auth/login?referrer=...` (o cada `~105 min` antes de vencer `Max-Age=7200`).
- **Circuit breaker ante `404` / `ConnectTimeout`:** si una petición interna devuelve `404` o timeout de conexión, **detener inmediatamente** el cliente y alertar para no desencadenar ni prolongar un bloqueo IPS en la red WiFi.

---

## 4. Cómo invocar una operación

### Lectura vía API oficial (`X-Token`)

```ts
const olts = await smartOltApi.getOlts();                 // GET /api/system/get_olts
const statuses = await smartOltApi.getOnusStatuses();     // GET /api/onu/get_onus_statuses
const outages = await smartOltApi.getOutagePons(202);    // GET /api/system/get_outage_pons/202
```

### Lectura vía sesión web (endpoints ligeros del dashboard)

```ts
const stats = await smartOltSession.getJson<OnuStats>('/dashboard/get_onus_stats/');
const signals = await smartOltSession.getJson<OnuSignals>('/dashboard/get_onus_signals/');
const oltsState = await smartOltSession.getJson<OltsState>('/dashboard/get_olts_state/');
```

Checklist para incorporar una nueva operación:

- [ ] Verificar primero en `https://www.smartolt.com/openapi.json` si ya existe en la API oficial.
- [ ] Si es interna, capturarla desde DevTools del navegador (`Network` → XHR/Fetch) — **prohibido** adivinar rutas contra el servidor.
- [ ] Definir DTO de entrada y salida (`unknown` + _type guards_, prohibido `any`).
- [ ] Si la respuesta embebe HTML (`get_outage_pons`, `get_info_items`), extraer datos estructurados o sanear/escapar estrictamente antes de renderizar.
- [ ] Añadir fixture anonimizada y prueba de contrato (incluyendo `200+Refresh`, `307`, `403`, `405`, `429` y `404`).
- [ ] Registrar en el catálogo (§8) y confirmar que es de solo lectura (`R`) o cuenta con aprobación escrita (`W`).

---

## 5. Convenciones de código

- **TypeScript `strict`** (o JSDoc + validación estricta en runtime en JS/PHP); `any` prohibido.
- Capas: `domain` (DTOs/puertos) → `integration/smartolt` (HTTP, auth, SSE, acciones, parsers) → `services` (caché/casos de uso) → `api` (endpoints propios).
- **Puerto/adaptador:** los consumidores dependen de la interfaz `SmartOltClient`, nunca directamente de `fetch`.
- **Taxonomía de errores:**
  - `SmartOltAuthError`: fallo de login (`200` sin `Refresh`/cookie), `307` hacia `/auth/login`, o `403 Invalid API key` / `Clave API inválida`.
  - `SmartOltPermissionError`: `403` con `error_code: "forbidden"` (`Prohibido`).
  - `SmartOltMethodTokenError`: `405 {"status":false}` por falta o invalidez de `config.X_TOKEN`.
  - `SmartOltRateLimitError`: `429` con `Retry-After` y `violation_type`.
  - `SmartOltIpBlockedError`: `ConnectTimeoutError` / `ECONNRESET` en `:443` (IP no autorizada en allowlist o bloqueada por IPS).
  - `SmartOltContractError`: HTML inesperado donde se espera JSON (p. ej. `404 Page Not Found` de CodeIgniter 3; dispara circuit breaker).
  - `SmartOltBusinessError`: JSON con `status === false` y mensaje `error`.
- **Saneamiento estricto:**
  - No inyectar nunca el HTML de `get_outage_pons` o `get_info_items` con `innerHTML` sin sanitizar; extraer campos con parser o escapar con `escapeHtml()`.
  - Descartar PII innecesaria en respuestas y logs.
- **Timeouts y logs:** timeout explícito (`<= 15 s`), caché con TTL (`45–60 s`) + jitter aleatorio; logs estructurados únicamente con `{ endpoint, status, durationMs, bytes, rateLimitRemaining }`.

---

## 6. Estructura sugerida del repositorio

```text
├── src/
│   ├── domain/
│   │   ├── models/            # OnuStats, OnuSignals, OltState, PonOutage
│   │   └── ports/             # SmartOltClient
│   ├── integration/smartolt/
│   │   ├── http/              # HttpClient, guarda 307/403/405/429/404, CookieJar, CircuitBreaker
│   │   ├── auth/              # ApiKeyAuth (X-Token) y WebSessionAuth (200+Refresh)
│   │   ├── stream/            # Cliente SSE (/api/onu/get_event_stream)
│   │   ├── parsers/           # Extractores seguros para HTML embebido
│   │   └── actions/           # Funciones tipadas de solo lectura
│   ├── services/              # Caché TTL (45-60 s) + jitter
│   ├── api/                   # Endpoints propios expuestos a la app
│   └── config/                # Validación de variables SMARTOLT_*
├── tests/
│   ├── fixtures/              # Respuestas JSON reales anonimizadas
│   ├── contract/              # Cobertura 200+Refresh, 307, 403, 405, 429, 404 HTML
│   └── integration/           # Solo lectura desde IP autorizada, opt-in (SMARTOLT_LIVE=1)
├── .env.example
└── AGENTS.md
```

---

## 7. Configuración

```dotenv
SMARTOLT_BASE_URL=https://fibextelecom.smartolt.com
SMARTOLT_AUTH_MODE=api_key        # api_key | session
SMARTOLT_API_TOKEN=
SMARTOLT_USER=
SMARTOLT_PASSWORD=
SMARTOLT_EGRESS_PROXY_URL=        # Opcional si el servicio externo sale por proxy en IP autorizada
SMARTOLT_ALLOW_WRITE=false        # Mantener en false salvo autorización explícita
SMARTOLT_REQUEST_TIMEOUT_MS=15000
SMARTOLT_CACHE_TTL_SECONDS=60
SMARTOLT_RATE_LIMIT_PER_MINUTE=15
```

- Validar todas las variables al arrancar (fallar rápido si falta `SMARTOLT_API_TOKEN` en modo `api_key` o `SMARTOLT_USER`/`SMARTOLT_PASSWORD` en modo `session`).
- `.env` y `.dev.vars` siempre en `.gitignore`; secretos de producción en Cloudflare Secrets / `api/config.local.php` / gestor de secretos.

---

## 8. Catálogo de endpoints y acciones

### A. Verificados en vivo en `fibextelecom.smartolt.com` (solo lectura)

| Endpoint | Método | Auth | Tipo | Uso y notas |
|---|---|---|---|---|
| `/auth/login` | `GET`/`POST` | Pública | R/W | `POST` responde `200` + `Refresh` + `fibextelecom_session` |
| `/auth/logout` | `GET` | Sesión | W | Invalida sesión inmediatamente (`200` + `Refresh`) |
| `/` | `GET` | Sesión | R | Dashboard HTML (`264.825 B`); entrega `config.X_TOKEN` (64 hex) |
| `/dashboard/get_onus_stats/` | `GET` | Sesión | R | KPIs agregados (`268 B`: `online`, `offline`, `power_fail`, `los`, `total_auth`, `disabled`) |
| `/dashboard/get_waiting_auth/` | `GET` | Sesión | R | ONUs pendientes de autorización (`138 B`: GPON/EPON) |
| `/dashboard/get_onus_signals/` | `GET` | Sesión | R | Conteo de señales bajas (`73 B`: `signal_critical`, `signal_warning`, `total_signal_low`) |
| `/dashboard/get_onus_auth_per_day/` | `GET` | Sesión | R | Serie diaria de 31 días (`1.764 B`) |
| `/dashboard/get_outage_pons/` | `GET` | Sesión | R | Cortes PON (`56.935 B`, incluye `html` embebido) |
| `/dashboard/get_network_problems/` | `GET` | Sesión | R | Problemas de red (`35 B`) |
| `/dashboard/get_olts_state/` | `GET` | Sesión | R | Estado de las 9 OLTs en alcance (`5.354 B`) |
| `/dashboard/get_info_items/` | `GET` | Sesión | R | Eventos informativos recientes (`2.902 B`, incluye `html` con enlaces `/onu/view/<id>`) |
| `/dashboard/get_snmp_trap_alerts/` | `GET` | Sesión | R | Alertas SNMP trap (`36 B`) |
| `/olt/get_olt_uptime_batch` | `GET` | Sesión | R | Uptime en lote (`2 B` cuando vacío) |
| `/header_bell/poll` | `GET` | Sesión + `X-Token` | R | Notificaciones de tickets/alertas (devuelve `405` sin `config.X_TOKEN`) |
| `/olt`, `/olt/listing`, `/onu/configured`, `/onu/unconfigured`, `/diagnostics`, `/events`, `/tickets`, `/reports/*`, `/info`, `/changelog` | `GET` | Sesión | R | Vistas HTML (`63 KB`–`449 KB`) |
| `/onu_map` | `GET` | Sesión | R | Mapa FTTx HTML (`3.042.511 B` — evitar descarga automatizada) |

**Endpoints internos observados en el HTML/JS del frontend (no sondeados individualmente):** `/api/olt/get_local_olt_boards/`, `/api/olt/get_local_olt_board_ports/`, `/api/olt/export_olts`, `/api/onu/pon_refresh/`, `/events/feed?`, `/reports/get_authorizations_list`, `/tickets/` *(R)*; `/onu_tickets/acknowledge`, `/dashboard/save_pon_outage_prefs`, `/dashboard/dismiss_snmp_trap_alert/`, `/dashboard/save_graph_line_colors`, `/events/add_event_note`, `/tickets/add`, `/onu_authorization/authorize_with_preset`, `/api/system/write` *(W — prohibidas por defecto)*.

### B. Superficie oficial OpenAPI (`https://www.smartolt.com/openapi.json`)

> **Advertencia:** las operaciones `W` actúan sobre equipos GPON reales. Prohibido habilitarlas sin autorización escrita y `SMARTOLT_ALLOW_WRITE=true`.

- **Lecturas recomendadas (`R`, requieren API Key `X-Token` con permisos):** `GET /api/onu/get_event_stream` *(SSE)*, `GET /api/system/get_olts`, `GET /api/olt/get_olts_uptime_and_env_temperature`, `GET /api/olt/get_olt_uptime_and_env_temperature/{olt_id}`, `GET /api/system/get_olt_cards_details/{olt_id}`, `GET /api/system/get_olt_pon_ports_details/{olt_id}`, `GET /api/system/get_outage_pons/{olt_id}`, `GET /api/system/get_olt_uplink_ports_details/{olt_id}`, `GET /api/system/get_zones`, `GET /api/system/get_odbs/{zone_id}`, `GET /api/system/get_cabinets/{zone_id}`, `GET /api/system/get_onu_types`, `GET /api/system/get_speed_profiles`, endpoints de consulta ONU por ID externo/SN/MAC e historial hasta 365 días.
- **Escrituras restringidas (`W` — prohibidas por defecto):** `authorize`, `enable`, `disable`, `bulk_enable`, `bulk_disable`, `enable_catv`, `disable_catv`, `update_onu_speed_profiles`, `bulk_apply_configuration_preset`, `enable_tr069`, configuración WiFi/WAN TR-069, CRUD de zonas/ODBs/gabinetes/tipos de ONU y gestión de usuarios.

---

## 9. Pruebas

- **Unitarias:** parsers de respuestas JSON/HTML embebido, DTOs y manejo de errores usando fixtures anonimizadas (sin PII, IPs reales ni credenciales).
- **Contrato:** cubrir obligatoriamente:
  - `POST /auth/login` con `200` + `Refresh` + `fibextelecom_session` (y fallo si falta `Refresh` o cookie).
  - `307` hacia `/auth/login?referrer=...` tratado como sesión expirada.
  - `403 Invalid API key` / `Clave API inválida` vs `403 forbidden`.
  - `405 {"status":false}` cuando falta `X-Token` en `/header_bell/poll`.
  - `429` con `Retry-After` y cabeceras `X-RateLimit-*`.
  - `404` HTML de CodeIgniter 3 disparando apertura inmediata del circuit breaker.
- **Integración (live):** ejecutada manualmente (`SMARTOLT_LIVE=1`), **únicamente desde una IP autorizada**, **estrictamente en solo lectura** y sin pruebas contra rutas desconocidas para no activar el IPS.
- **Prohibido en CI:** credenciales reales, API Keys reales, pruebas de escritura y ráfagas de peticiones.

---

## 10. Seguridad

- No exponer `SMARTOLT_API_TOKEN`, cookies `fibextelecom_session` ni `config.X_TOKEN` al navegador del usuario final ni en logs.
- Aplicar _allowlist_ estricta de rutas permitidas en el adaptador (nunca construir URLs dinámicas con rutas no verificadas que puedan generar `404`s repetidos).
- Sanear cualquier fragmento proveniente de `/dashboard/get_outage_pons/` o `/dashboard/get_info_items/` antes de mostrarlo en UI.
- No cachear en disco sin cifrado listados masivos de ONUs o tickets con PII.
- Reportar hallazgos del sistema únicamente por el canal interno acordado.

---

## 11. Verificación antes de cerrar un cambio

Ejecutar las validaciones nativas del proyecto donde se integre el adaptador (por ejemplo en `Registro-noc`: `npm test`, `.\node_modules\.bin\cf.cmd build`, chequeo de sintaxis PHP según aplique), además de:

- [ ] Requisito original cubierto 1:1 en modo solo lectura.
- [ ] Consumidores del código cambiado localizados y verificados.
- [ ] Cero secretos, tokens, cookies ni PII en los archivos modificados.
- [ ] Circuit breaker contra `404` y manejo de `200+Refresh` / `405` / `429` cubiertos por pruebas.

Reportar siempre qué comando se ejecutó y cuál fue el resultado observado. *(Nota del proyecto `Registro-noc`: omitir todos los comandos de Git salvo solicitud explícita del usuario.)*

---

## 12. Errores conocidos y cómo interpretarlos

| Síntoma | Causa probable | Acción recomendada |
|---|---|---|
| `ConnectTimeoutError` o `ECONNRESET` en `:443` | IP no está en la allowlist de SmartOLT o fue bloqueada temporalmente por el IPS tras `404`s | Abrir circuit breaker; verificar IP de salida y esperar expiración del bloqueo sin reintentar en bucle |
| `POST /auth/login` devuelve `200` sin `location` | Comportamiento normal de SmartOLT: usa cabecera `Refresh: 0;url=...` | Verificar cookie `fibextelecom_session` y cabecera `Refresh` en lugar de `302` |
| `307` hacia `/auth/login?referrer=...` | Sesión expirada (> 2 h) o cerrada por `GET /auth/logout` | Lanzar `SmartOltAuthError` y ejecutar un único relogin |
| `405` `{"status":false}` en `/header_bell/poll` | Falta cabecera `X-Token` o no coincide con `config.X_TOKEN` de la sesión | Extraer `config.X_TOKEN` tras `GET /` y enviarlo en `X-Token` |
| `403` `Invalid API key ` / `Clave API inválida ` | API Key ausente o inválida en `/api/*` (el mensaje se localiza si hay sesión ES) | Revisar `SMARTOLT_API_TOKEN`; no confundir con `config.X_TOKEN` del panel web |
| `403` `{"status":false,"error":"Prohibido","error_code":"forbidden"}` | El token o cuenta NOC carece de permisos para ese endpoint `/api/*` (o la OLT tiene suscripción expirada) | Reportar falta de permisos; no reintentar |
| `429` con `Retry-After` y `violation_type` | Exceso de cuota (`1.000/h`, `5.000/h` async o `15/s`) | Esperar al menos `Retry-After` segundos y aumentar TTL de caché |
| `404` HTML `404 Page Not Found` (`1.130 B`) | Ruta inexistente o no habilitada | **Abortar de inmediato** (circuit breaker); ráfagas de `404` bloquean la IP |
| `JSON` con `html` embebido en `get_outage_pons` / `get_info_items` | El backend entrega fragmentos HTML listos para insertar en Bootstrap | Extraer campos estructurados con parser y escapar texto |

---

## 13. Glosario

- **IP Allowlist:** lista blanca de IPs autorizadas en SmartOLT (actualmente restringida a la IP de la red WiFi).
- **IPS:** sistema de prevención de intrusiones que bloquea temporalmente la IP origen tras ~9 respuestas `404` seguidas.
- **`config.X_TOKEN`:** token hexadecimal de 64 caracteres inyectado en el dashboard web para AJAX internos; distinto de la API Key oficial.
- **`Refresh` header:** cabecera HTTP usada por Ion Auth/SmartOLT para redirigir tras `POST /auth/login` y `GET /auth/logout` con código `200`.
- **SSE (`EventSource`):** canal *Server-Sent Events* usado en `/api/onu/get_event_stream` y `smartolt-status-push:8443`.
- **OLT / ONU / PON / ODB:** equipo de cabecera GPON/EPON, equipo terminal óptico, puerto óptico pasivo y caja óptica.

---

## 14. Notas de integración con `Registro-noc`

Si se integra SmartOLT en `Registro-noc` (Cloudflare Workers en `worker/` y/o backend PHP en `api/`):

1. **Topología de red obligatoria (restricción IP WiFi):** un Cloudflare Worker estándar sale por IPs dinámicas de Cloudflare que **no** están en la allowlist de `fibextelecom.smartolt.com`. Por tanto, la comunicación hacia SmartOLT debe ejecutarse desde un servidor/proxy con IP estática autorizada en SmartOLT o desde un conector/túnel alojado dentro de la red WiFi autorizada (p. ej. backend PHP local en XAMPP o servicio puente interno).
2. **Lecturas recomendadas para monitoreo NOC:**
   - KPIs globales: `/dashboard/get_onus_stats/` (`268 B`) + `/dashboard/get_waiting_auth/` (`138 B`) + `/dashboard/get_onus_signals/` (`73 B`) con caché de `45–60 s` y jitter aleatorio (o sus equivalentes en `/api/*` una vez emitida la API Key oficial).
   - Estado de las 9 OLTs y cortes PON: `/dashboard/get_olts_state/` (`5.354 B`) y `/dashboard/get_outage_pons/` (extrayendo los datos de los PONs caídos sin inyectar HTML crudo).
   - Evitar descargar `/onu_map` (`3,04 MB`) ni `/onu/configured` (`449 KB`) en endpoints interactivos.
3. **Secretos:** declarar `SMARTOLT_BASE_URL`, `SMARTOLT_API_TOKEN` (o credenciales de servicio) únicamente en `.dev.vars` / Cloudflare Secrets y `api/config.local.php` (ignorados por Git).

---

## 15. TODO / próximos pasos

- [ ] Solicitar al administrador de `fibextelecom.smartolt.com` una **API Key oficial** de solo lectura (y autorización de IP fija si el conector se despliega fuera de la red WiFi).
- [ ] Confirmar la arquitectura de conectividad (conector local en red WiFi vs IP estática autorizada) para `Registro-noc`.
- [ ] Implementar el adaptador `smartOltClient` en modo **solo lectura** con circuit breaker anti-`404`, manejo de `429 Retry-After` y parser de `200 + Refresh`.
- [ ] Crear suite de pruebas unitarias y de contrato con fixtures anonimizadas.
- [ ] Reportar internamente los hallazgos de seguridad (Logout CSRF por `GET`, ausencia de CSRF en login, validación parcial de `X-Token` y CSP `Report-Only`).
