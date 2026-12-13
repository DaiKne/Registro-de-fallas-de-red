# Informe técnico — Funcionamiento interno de `fibextelecom.smartolt.com` e integración de aplicaciones externas

| Campo | Valor |
|---|---|
| Fecha | 2026-12-13 |
| Entorno analizado | `https://fibextelecom.smartolt.com` (tenant **`fibextelecom`**, marca **`FIBEX TELECOM`**, versión **`3.63.0`**, nodo de reporte `fra1.smartolt.com`) |
| Usuario de prueba | Entregado por el solicitante (no se reproduce en este documento) |
| Perfil observado | Operador NOC con alcance limitado a **9 OLTs** (Wave / Zona 1), sin acceso a configuración global ni gestión de API keys (`/auth` redirige `307 -> /`; `/api/system/get_olts` y `/api/system/get_zones` devuelven `403 forbidden` con sesión web) |
| Restricción de red | Acceso restringido por **IP allowlist** únicamente a la dirección IP de la red WiFi del solicitante |
| Autorización | Explícita del solicitante para pruebas sobre su propia cuenta |
| Alcance | Análisis de arquitectura, protocolo de autenticación, API REST oficial OpenAPI y contrato de datos del frontend. Pruebas **de solo lectura** |
| Herramientas | Cliente HTTP propio en Node.js 26 (`fetch` nativo + cookie jar manual sin seguimiento automático de redirecciones) + análisis de la especificación OpenAPI oficial (`https://www.smartolt.com/openapi.json`) |
| Resultado | API REST oficial documentada (144 endpoints) + sesión web CodeIgniter/Ion Auth reproducible al 100 % desde cliente externo, condicionados a la restricción de IP y controles IPS |

> **Nota de responsabilidad:** este informe documenta el comportamiento observado de un sistema propiedad del solicitante/tercero. No incluye credenciales, tokens, datos personales de terceros, IPs ni seriales reales de equipos, ni pasos de explotación. Las automatizaciones deben respetar los términos de servicio de SmartOLT y la normativa de protección de datos aplicable.

---

## 1. Resumen ejecutivo

1. **SmartOLT SÍ dispone de una API REST oficial, completa y documentada** (OpenAPI v1.0 en `https://www.smartolt.com/openapi.json`, actualizada el `06/12/2026`), con **144 endpoints** (`45 GET` y `99 POST`), autenticación por cabecera `X-Token`, eventos en tiempo real por **SSE y Webhooks**, y operaciones masivas asíncronas (`async=1`) de hasta **10.000 ONUs**.
2. **Restricción crítica de red (IP allowlist):** el acceso a `fibextelecom.smartolt.com` está permitido únicamente desde la dirección IP de la red WiFi autorizada. Un backend cloud sin IP estática incluida en esa lista (p. ej. Workers efímeros sin egress proxy autorizado) no puede conectarse directamente al portal ni a su API.
3. **La sesión web es 100 % reproducible sin navegador:** el panel es una aplicación PHP clásica (**Apache + CodeIgniter 3 + Ion Auth + jQuery/Bootstrap 3/SB Admin 2**). El login presenta una particularidad clave: `POST /auth/login` responde **HTTP `200 OK` con `Content-Length: 0` y cabecera `Refresh: 0;url=https://fibextelecom.smartolt.com/`** (no `302 Location`), emitiendo la cookie `fibextelecom_session` (`Secure`, `HttpOnly`, `SameSite=Lax`, `Max-Age=7200`).
4. **Doble papel y asimetría de `X-Token`:** el HTML autenticado inyecta `config.X_TOKEN` (64 caracteres hexadecimales). Endpoints como `/header_bell/poll` lo exigen en cabecera (devolviendo HTTP `405` si falta o es inválido), mientras otros como `/dashboard/get_onus_stats/` responden `200` solo con la cookie de sesión. En `/api/*`, enviar `cookie + config.X_TOKEN` supera la validación de clave (`Invalid API key`), pero para el perfil NOC analizado recibe `403 {"status":false,"error":"Prohibido","error_code":"forbidden"}`.
5. **Doble canal de tiempo real:** el frontend web utiliza `SmartOLTStatusPush` (SSE `EventSource` contra el servicio `smartolt-status-push` en puerto `:8443`, coordinado con `SmartOLTPolling` cada 60 s con pausa por pestaña oculta o inactividad de 5 min), mientras que la API oficial expone `GET /api/onu/get_event_stream` (SSE) y Webhooks configurables.
6. **Protección activa IPS/Fail2Ban ante ráfagas de `404`:** tras **9 respuestas `404` consecutivas** al sondear rutas administrativas inexistentes (`/settings/*`), el borde cerró la conexión (`ECONNRESET`) y aplicó un bloqueo temporal por IP (`ConnectTimeoutError` en el puerto `:443`). Cualquier integración debe evitar por completo rutas no verificadas.
7. **Integración recomendada:** utilizar la **API REST oficial con una API Key dedicada** (`X-Token`) y **SSE/Webhooks** desde un servidor o proxy cuya IP estática esté autorizada en SmartOLT; usar el adaptador de sesión web únicamente como alternativa transitoria de solo lectura sobre los endpoints JSON ligeros del dashboard mientras se gestiona el API Key.

---

## 2. Metodología

- Inspección inicial sin autenticar de `https://fibextelecom.smartolt.com/` y `https://fibextelecom.smartolt.com/auth/login` (cabeceras HTTP, CSP, cookies, formulario HTML y recursos estáticos).
- Reproducción completa del flujo de login y logout en Node.js 26 (`fetch` nativo, `redirect: 'manual'`, cookie jar implementado manualmente) desde la red WiFi autorizada.
- Inspección del HTML autenticado del dashboard (`/`), menús, scripts internos (`status_push.js`, `polling.js`, `common.js`, `manifest.webmanifest`) y **11 endpoints AJAX de lectura** del panel.
- Matriz de pruebas de autenticación y controles: acceso anónimo, solo cookie de sesión, cookie + `X-Token` inválido, cookie + `config.X_TOKEN`, solo `config.X_TOKEN`, `OPTIONS` CORS, reutilización de cookie tras `GET /auth/logout` y análisis de la especificación pública `https://www.smartolt.com/openapi.json`.
- Detención inmediata de pruebas de red tras observar el bloqueo temporal IPS desencadenado por 9 respuestas `404` consecutivas en `/settings/*` (sin intentar evadir el bloqueo ni repetir ráfagas).
- Estricto modo **solo lectura**: no se ejecutaron escrituras sobre OLTs, ONUs, presets, tickets ni preferencias, ni pruebas de fuerza bruta.

---

## 3. Arquitectura general

### 3.1 Stack observado

| Capa | Evidencia |
|---|---|
| Servidor / Borde | `Server: Apache`, `Keep-Alive: timeout=5, max=50`, protección IPS por IP + IP allowlist de cliente, CSP report URI en `https://fra1.smartolt.com/csp-report` |
| Backend | **PHP** sobre **CodeIgniter 3** (plantilla `404 Page Not Found` característica, `Expires: Thu, 19 Nov 1981 08:52:00 GMT`) + librería de autenticación **Ion Auth** (`/auth/login`, `/auth/logout`, `/auth/forgot_password`, campos `identity`/`password`/`remember`) |
| API REST oficial | `/api/*` con especificación OpenAPI v1.0 (`https://www.smartolt.com/openapi.json`), esquema `ApiKeyAuth` en cabecera `X-Token` |
| Tiempo real (frontend) | `SmartOLTStatusPush` vía **Server-Sent Events (`EventSource`)** contra servicio `smartolt-status-push` en `https://*:8443`, respaldado por `SmartOLTPolling` cada 60 s |
| Multi-tenant | Subdominio por operador (`fibextelecom.smartolt.com`), marca blanca parcial en PWA (`manifest.webmanifest`: `name: "FIBEX TELECOM"`, `short_name: "FIBEX"`) |
| Frontend | jQuery, Bootstrap 3 (`bootstrap-custom.css`, `bootstrap-multiselect.js`), SB Admin 2 (`sb-admin-2.js`), Startmin (`startmin.css/.js`), MetisMenu, Chart.js, Moment + Moment Timezone, jQuery UI `1.12.1` + timepicker addon, Coloris, `jquery-loading-overlay` `1.5.3`, `jquery-message-box` `2.2.1`, Font Awesome e Inter |
| Versionado de estáticos | Querystring por versión de plataforma (`?v=3.63.0.<build>`, ej. `dashboard-smartolt-night.js?v=3.63.0.68`, `common.js?v=3.63.0.1795638442`) |
| Mapas y terceros | OpenStreetMap (`tile.openstreetmap.org`, `nominatim`, `routing.openstreetmap.de`), `tiles.xponcloud.com`, `api.maptiler.com`, `maps.geoapify.com`, `tile.googleapis.com` |

### 3.2 Diagrama lógico

```text
App externa (servidor / proxy)
   │  HTTPS + (X-Token: <API_KEY>  ó  Cookie fibextelecom_session + X-Token web)
   ▼
[IP Allowlist WiFi + IPS / Firewall]
   │
   ▼
[Apache + PHP / CodeIgniter 3 — Tenant "fibextelecom"]
   ├──► /auth/login, /auth/logout         → Ion Auth (200 + Refresh + fibextelecom_session)
   ├──► /, /olt, /onu/*, /tickets, ...    → Vistas HTML + config.X_TOKEN (64 hex)
   ├──► /dashboard/get_*, /header_bell/*  → Feeds AJAX JSON (algunos con HTML embebido)
   └──► /api/*                            → API REST oficial v1.0 (X-Token)
            ├── Síncrono (BD local)       → HTTP 200 JSON inmediato
            ├── Asíncrono (async=1)       → Cola + check_bulk_task_status
            └── Tiempo real (SSE/Webhook) → /api/onu/get_event_stream | Webhook POST
                                               ▲
[Servicio smartolt-status-push :8443] ─────────┘ (SSE en vivo al navegador)
   │
   ▼
[OLTs / Red GPON (9 OLTs en alcance)]
```

### 3.3 Estructura de URLs relevante

| Ruta | Función |
|---|---|
| `/` | Dashboard principal (anónimo redirige `307` a `/auth/login`) |
| `/auth/login`, `/auth/logout`, `/auth/forgot_password` | Ciclo de autenticación Ion Auth (`/auth` redirige `307 -> /` para el rol analizado) |
| `/dashboard/get_*`, `/olt/get_olt_uptime_batch` | Endpoints JSON internos del dashboard (KPIs, señales, OLT state, cortes PON) |
| `/header_bell/poll`, `/onu_tickets/acknowledge` | Polling de novedades/tickets de cabecera (requieren `X-Token` web) |
| `/olt`, `/olt/listing`, `/api/olt/export_olts` | Listado de OLTs en alcance y exportación |
| `/onu/configured`, `/onu/unconfigured`, `/onu/view/<id>` | Gestión de ONUs autorizadas, pendientes de autorización y ficha de ONU |
| `/onu_map`, `/onu_map/*`, `/fiber_routes/*`, `/fiber_splices/*` | Mapa de red FTTx, rutas de fibra y empalmes |
| `/diagnostics`, `/events`, `/tickets`, `/info`, `/changelog` | Diagnósticos, eventos de red, tickets, alertas informativas y registro de cambios |
| `/reports/authorizations/list`, `/reports/pon_occupancy` | Reportes de autorizaciones y ocupación de puertos PON |
| `/api/*` | **API REST oficial** (OpenAPI v1.0, `X-Token`) y endpoints internos `/api/` usados por la UI |
| `https://www.smartolt.com/openapi.json` | Especificación OpenAPI v1.0 legible por máquina (`794.828` bytes) |

---

## 4. Autenticación y sesión

### 4.1 Dos mecanismos soportados

| Mecanismo | Cabecera / Transporte | Alcance verificado | Quién lo gestiona |
|---|---|---|---|
| **API Key oficial** | `X-Token: <API_KEY>` | Todos los endpoints públicos `/api/*` (según permisos de la clave) | Administrador en SmartOLT (`General > API key` / perfil admin) |
| **Sesión web CodeIgniter** | Cookie `fibextelecom_session` (+ cabecera `X-Token: <config.X_TOKEN>` en rutas que lo validan) | Vistas HTML y feeds AJAX internos (`/dashboard/*`, `/header_bell/poll`, `/events/feed?`, etc.) | Cualquier usuario con acceso web desde IP autorizada |

### 4.2 Secuencia canónica de login y logout (verificada en Node.js)

| # | Petición | Propósito | Respuesta observada |
|---|---|---|---|
| 1 | `GET /` | Punto de entrada sin sesión | `307` → `Location: https://fibextelecom.smartolt.com/auth/login` |
| 2 | `GET /auth/login` | Entrega formulario HTML (sin emitir cookies ni token CSRF) | `200`, `5.517` B, `Set-Cookie: []`, campos `referrer`, `identity`, `password`, `remember` |
| 3 | `POST /auth/login` | Envía `application/x-www-form-urlencoded` con `identity` y `password` | **`200`** (`Content-Length: 0`), **`Refresh: 0;url=https://fibextelecom.smartolt.com/`**, `Set-Cookie: fibextelecom_session=...` |
| 4 | `GET /` | Carga dashboard autenticado e inyecta `config.X_TOKEN` (64 hex) | `200`, `264.825` B (`Dashboard - FIBEX TELECOM`) |
| 5 | `GET /auth/logout` | Cierra la sesión en servidor de forma inmediata | `200`, `Refresh: 0;url=https://fibextelecom.smartolt.com/auth/login`; la cookie previa queda invalidada (`307` en peticiones posteriores) |

### 4.3 Papel dual y asimetría de `config.X_TOKEN`

El código JS inyectado en el HTML autenticado define `config = { X_TOKEN: '<64 hex>' }` y lo envía en la cabecera `X-Token` en llamadas AJAX específicas. La matriz de pruebas demostró tres comportamientos distintos:

| Endpoint probado | Anónimo | Solo cookie | Cookie + `X-Token` inválido | Cookie + `config.X_TOKEN` | Solo `config.X_TOKEN` |
|---|---|---|---|---|---|
| `GET /dashboard/get_onus_stats/` | `307` → login | **`200` JSON** | **`200` JSON** | **`200` JSON** | `307` → login |
| `GET /header_bell/poll` | `307` → login | `405` `{"status":false}` | `405` `{"status":false}` | **`200` JSON** | `307` → login |
| `GET /api/system/get_olts` | `403` `Invalid API key ` | `403` `Clave API inválida ` | `403` `Invalid API key ` | **`403` `Prohibido` (`forbidden`)** | `403` `Invalid API key ` |
| `GET /api/system/get_zones` | — | — | — | **`403` `Prohibido` (`forbidden`)** | — |

**Conclusiones de la matriz:**

1. `config.X_TOKEN` **no** sustituye a un API Key oficial para consumir `/api/*`: si se envía sin cookie de sesión devuelve `Invalid API key `; si se envía junto con la cookie de sesión del perfil NOC analizado, supera el chequeo de clave pero falla por permisos RBAC (`error_code: "forbidden"`).
2. Algunos endpoints internos (como `/dashboard/get_onus_stats/`) ignoran `X-Token` y autorizan solo por cookie, mientras otros (como `/header_bell/poll`) lo validan estrictamente y devuelven **`405`** cuando falta o no coincide.
3. Cuando existe una cookie de sesión activa con idioma español (`LANGUAGE = "es"`), incluso el error de clave API inválida en `/api/*` se localiza (`"Clave API inválida "` vs `"Invalid API key "`).

### 4.4 Cookies y ciclo de vida de la sesión

| Cookie | Flags observados | Rol | Duración (`Max-Age`) | ¿Necesaria? |
|---|---|---|---|---|
| `fibextelecom_session` | `Secure`, `HttpOnly`, `SameSite=Lax` | Sesión PHP / CodeIgniter autenticada | `7200` (2 horas) | **Sí** (en modo sesión web) |

- **Opción "Mantener sesión" (`remember=1`):** el formulario incluye el checkbox `remember` (30 días en UI). En el login probado sin `remember`, el servidor fijó `Max-Age=7200` (2 h).
- **Expiración:** las peticiones AJAX sin sesión válida reciben `307` hacia `/auth/login?referrer=<ruta>`. En el frontend, el helper `reload_if_ajax_call_forbidden()` recarga la página ante un `Forbidden` siempre que `responseJSON.error` no contenga la palabra `'billing'` (diferenciando muro de pago de sesión caída).
- **Cierre de sesión:** `GET /auth/logout` invalida la sesión en servidor inmediatamente (comprobado reutilizando la cookie anterior contra `/dashboard/get_onus_stats/`, que devolvió `307` al login).

### 4.5 Restricción por IP y protección IPS

- **IP Allowlist:** la instancia solo acepta conexiones desde la IP de la red WiFi autorizada por el solicitante.
- **IPS / Anti-escaneo por `404`:** durante el mapeo de rutas administrativas (`/settings`, `/settings/general`, `/settings/api`, `/settings/zones`, `/settings/odbs`, `/settings/vlans`, `/settings/speed_profiles`, `/settings/onu_types`, `/settings/vpn`), todas respondieron `404` (`1.130 B`). Al llegar a la décima petición (`/settings/billing`) se produjo `ECONNRESET` y las conexiones siguientes a `fibextelecom.smartolt.com:443` pasaron a agotar timeout (`ConnectTimeoutError`), comportamiento típico de un IPS/Fail2Ban que bloquea temporalmente la IP origen tras ráfagas de `404`.

---

## 5. Capa de datos: API REST oficial vs endpoints internos

### 5.1 API REST oficial (`https://www.smartolt.com/openapi.json`)

La especificación oficial v1.0 (`794.828` bytes, actualizada el `06/12/2026`) documenta **144 endpoints** (`45 GET`, `99 POST`) distribuidos en 5 dominios:

| Tag OpenAPI | Endpoints | Cobertura principal |
|---|---|---|
| `Real-time events` | `1` | `GET /api/onu/get_event_stream` (SSE en tiempo real; también configurable por Webhook en `General > API key > Edit > Webhook`) |
| `system` | `22` | OLTs, tarjetas/puertos PON/uplink, tipos de ONU, zonas, ODBs, gabinetes, perfiles de velocidad, planes/billing |
| `olt` | `6` | Uptime/temperatura ambiental, recolección de MACs por OLT (`start_onus_macs` / `onus_macs_result`) |
| `onu` | `109` | Estado, señales, autorización/pre-autorización, habilitar/deshabilitar, CATV, perfiles, historial hasta 365 días, MACs detrás de ONU, acciones bulk, TR-069 (WiFi, WAN DHCP/Static/PPPoE, hosts) |
| `user` | `6` | Gestión de usuarios y permisos |

**Reglas y capacidades clave del contrato oficial:**

- **Formato de respuesta estándar:** toda respuesta incluye `"status": boolean`; cuando es `false`, entrega `"error"` y opcionalmente `"error_code"`.
- **Cuotas y HTTP `429`:** presupuesto por defecto de **1.000 llamadas/hora** (normal), **5.000 llamadas/hora** para llamadas asíncronas (`async=1`), y **15 llamadas/segundo** (excederlas bloquea 10 s). Ante exceso responde **HTTP `429`** con cabecera `Retry-After`, cabeceras `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` y cuerpo con `response_code: "rate_limit_exceeded"` y `violation_type` (`per_hour`, `per_10min` o `per_second`).
- **Lotes y asincronía (`async=1`):** hasta **10.000 ONU IDs** en una sola petición masiva con `async=1` (frente a un máximo de **50 ONU IDs** en modo síncrono). `"queued": true` indica únicamente aceptación en cola; la finalización real se verifica consultando `check_bulk_task_status` hasta obtener `succeeded`.
- **14 tipos de eventos en tiempo real (SSE / Webhook):** `onu.status_changed`, `onu.authorized`, `onu.updated`, `onu.deleted`, `onu.signal_changed`, `onu.signal_reading`, `onu.rx1490_reading`, `pon.outage_started`, `pon.outage_ended`, `olt.outage_started`, `olt.outage_ended`, `olt.status_stale`, `olt.status_fresh`, `onu.unconfigured_detected`.
- **Suscripciones expiradas por OLT:** si una OLT tiene suscripción vencida, las consultas puntuales retornan `403` (`error_code: "forbidden"`) y las globales omiten sus ONUs añadiendo `expired_olts: [{"olt_id": ..., "olt_name": "..."}]`.

### 5.2 Endpoints internos AJAX del frontend (verificados en vivo)

| Endpoint | Método | Tamaño | Estructura / Datos observados (tenant `fibextelecom`) |
|---|---|---|---|
| `/dashboard/get_onus_stats/` | `GET` | `268 B` | `{"online":7470,"offline":159,"power_fail":251,"los":36,"total_offline":446,"updated_date":"...","last_observed_microtime":...,"server_microtime":...,"total_auth":10508,"disabled":2594,"disabled_down":2592}` |
| `/dashboard/get_waiting_auth/` | `GET` | `138 B` | `{"gpon_waiting_auth":168,"epon_waiting_auth":0,"waiting_auth":168,"disabled_waiting_auth":0,"move_waiting_auth":0,"auth_waiting_auth":168}` |
| `/dashboard/get_onus_signals/` | `GET` | `73 B` | `{"signal_critical":"408","signal_warning":"1339","total_signal_low":1747}` |
| `/dashboard/get_onus_auth_per_day/` | `GET` | `1.764 B` | Array de `31` días con `{epon_total, gpon_total, date}` |
| `/dashboard/get_outage_pons/` | `GET` | `56.935 B` | `{"status":true,"count":7,"html":"<style>...</style>..."}` (**HTML embebido**) |
| `/dashboard/get_network_problems/` | `GET` | `35 B` | `{"status":true,"count":0,"html":""}` |
| `/dashboard/get_olts_state/` | `GET` | `5.354 B` | `{"olts":[9 objetos: id,status_dot,status_title,onus_count,trap_state,trap_title],"realtime":false,"partial":true,"traps_info":"<span>...","server_ms":...}` |
| `/dashboard/get_info_items/` | `GET` | `2.902 B` | `{"status":true,"html":"<a href=\"/onu/view/...\">..."}` (**HTML embebido**) |
| `/dashboard/get_snmp_trap_alerts/` | `GET` | `36 B` | `{"status":false,"count":0,"html":""}` |
| `/olt/get_olt_uptime_batch` | `GET` | `2 B` | `[]` |
| `/header_bell/poll` | `GET` | JSON | Exige `X-Token`; devuelve `{"status":true,"count":0,"tickets":{count,new_count,latest_event_id,items},"access":null,"alerts":null}` |

Además, la inspección estática de las vistas del frontend reveló los siguientes endpoints internos invocados por el navegador:

- **Vistas de ONUs y OLTs:** `/api/olt/get_local_olt_boards/`, `/api/olt/get_local_olt_board_ports/`, `/api/olt/export_olts`, `/api/onu/pon_refresh/`, `/api/system/write`, `/onu_authorization_presets/get_presets_for_apply`, `/onu_authorization/authorize_with_preset`, `/onu_batch_actions/get_move_source_ports`, `/onu_batch_actions/set_change_onu_mode_enabled`, `/onu_batch_actions/set_resync_enabled`, `/onu_batch_actions/set_delete_enabled`.
- **Eventos, tickets, reportes y mapa:** `/events/feed?`, `/events/event_notes`, `/events/add_event_note`, `/tickets/`, `/tickets/assignable/`, `/tickets/add`, `/onu_tickets/acknowledge`, `/reports/get_authorizations_list`, `/onu_map/reverse_geocode`, `/onu_map/element_addresses`, `/onu_map/update_odb_ports`, `/fiber_routes/*`, `/fiber_splices/node`.

### 5.3 Tiempo real en el frontend (`status_push.js` + `polling.js`)

El cliente web combina dos módulos en `window`:

- **`SmartOLTStatusPush`** (`/vendor/smartolt/scripts/status_push.js`): abre un stream `EventSource` contra el nodo `smartolt-status-push` (`connect-src https://*:8443`). Cierra automáticamente tras `3` fallos consecutivos (`MAX_FAILURES=3`, esperando `10 min` antes de reintentar) o tras `60 s` con la pestaña oculta (`HIDDEN_CLOSE_AFTER_MS`), y renueva el `{url, token}` en el siguiente poll si faltan menos de `30 s` para expirar (`TOKEN_REUSE_MARGIN_MS`).
- **`SmartOLTPolling`** (`/vendor/smartolt/scripts/polling.js`): centraliza intervalos (p. ej. `60 s` en `/header_bell/poll`) y los pausa cuando la pestaña está oculta o tras `5 min` sin actividad del usuario (`IDLE_AFTER_MS`), rearmándolos al volver al primer plano.

### 5.4 Formato de errores y trampas del contrato

| Caso | HTTP | `Content-Type` / Cabecera | Cuerpo / Comportamiento observado |
|---|---|---|---|
| Login exitoso | `200` | `Refresh: 0;url=https://fibextelecom.smartolt.com/` | Cuerpo vacío (`Content-Length: 0`) + `Set-Cookie: fibextelecom_session=...` |
| Endpoint web sin sesión | `307` | `Location: .../auth/login?referrer=...` | Cuerpo vacío (`Redirect` con `307`, no `302`) |
| Endpoint con `X-Token` estricto sin cabecera | `405` | `application/json; charset=UTF-8` | `{"status":false}` en `/header_bell/poll` |
| `/api/*` con `X-Token` inválido (sin cookie) | `403` | `application/json; charset=utf-8` | `{"status":false,"error":"Invalid API key "}` |
| `/api/*` con cookie de sesión (sin `X-Token` válido) | `403` | `application/json; charset=utf-8` | `{"status":false,"error":"Clave API inválida "}` |
| `/api/*` con cookie + `config.X_TOKEN` (rol NOC) | `403` | `application/json; charset=utf-8` | `{"status":false,"error":"Prohibido","error_code":"forbidden"}` |
| Ruta inexistente | `404` | `text/html; charset=UTF-8` | HTML CodeIgniter 3 (`404 Page Not Found`, `1.130 B`) |
| Cuota de API oficial excedida | `429` | `Retry-After` + `X-RateLimit-*` | `response_code: "rate_limit_exceeded"`, `violation_type` |
| Ráfaga de `404` contra el dominio | — | TCP Reset / Drop | `ECONNRESET` seguido de bloqueo temporal (`ConnectTimeoutError` en `:443`) |
| `get_outage_pons` / `get_info_items` | `200` | `application/json; charset=UTF-8` | JSON que incluye fragmentos HTML completos (incluyendo etiquetas `<style>`) |

---

## 6. Catálogo funcional y perfil RBAC observado

La cuenta evaluada tiene acceso de **operador NOC** acotado a **9 OLTs** (IDs `202`, `207`, `208`, `233`, `257`, `267`, `270`, `271`, `282`), con las siguientes métricas agregadas observadas en el momento de la inspección:

- **ONUs autorizadas:** `10.508` (`7.470` en línea, `446` desconectadas [`159` offline, `251` power fail, `36` LoS], `2.594` deshabilitadas).
- **Pendientes de autorización:** `168` GPON (`0` EPON).
- **Señales bajas:** `1.747` (`408` críticas, `1.339` advertencia).
- **Cortes PON activos:** `7` PONs reportados en `/dashboard/get_outage_pons/`.

| Módulo / Ruta | Estado HTTP | Tamaño HTML | Observaciones |
|---|---|---|---|
| Dashboard (`/`) | `200` | `264.825 B` | Selector de las 9 OLTs, KPIs, gráficas y feed info |
| OLTs (`/olt`, `/olt/listing`) | `200` | `~98.3 KB` | Listado de las 9 OLTs en alcance |
| ONUs configuradas (`/onu/configured`) | `200` | `448.970 B` | Filtros por OLT/tablero/puerto y acciones por lote |
| ONUs sin configurar (`/onu/unconfigured`) | `200` | `85.511 B` | Presets de autorización |
| Diagnósticos (`/diagnostics`) | `200` | `118.880 B` | Señales bajas (`warning`, `critical`) y refresco PON |
| Eventos de red (`/events`) | `200` | `212.712 B` | Feed de eventos y notas |
| Tickets (`/tickets`) | `200` | `267.192 B` | Bandeja de tickets y asignación |
| Mapa de red (`/onu_map`) | `200` | `3.042.511 B` | **Payload HTML > 3 MB** (evitar descarga programática) |
| Reportes (`/reports/authorizations/list`, `/reports/pon_occupancy`) | `200` | `101.4 KB` / `63.2 KB` | Autorizaciones y ocupación PON |
| Información y cambios (`/info`, `/changelog`) | `200` | `105.7 KB` / `116.8 KB` | Alertas del panel y changelog `3.63.0` |
| Perfil (`/auth`) | `307` → `/` | `0 B` | Redirige al dashboard |
| Configuración (`/settings/*`) | `404` | `1.130 B` | No expuesto al perfil NOC (y las rutas `/settings/*` disparan el IPS tras múltiples `404`) |

---

## 7. Integración de una aplicación externa

### 7.1 Restricciones reales

| Restricción | Impacto |
|---|---|
| **IP Allowlist (solo IP de red WiFi)** | Impide conectar directamente desde funciones serverless/cloud con IPs dinámicas o compartidas no autorizadas. |
| **Bloqueo IPS por `404`** | Si un adaptador o script envía ráfagas de rutas inexistentes, **bloquea la IP compartida de toda la oficina/WiFi**. |
| **CORS cerrado (`ACAO: null`)** | El navegador del usuario final en otro dominio no puede leer respuestas de `fibextelecom.smartolt.com` (`OPTIONS` no devuelve `Access-Control-Allow-Origin`). |
| **Cookie `SameSite=Lax` + `HttpOnly`** | Impide reutilizar la sesión web desde frontends externos cross-site. |
| **Cuotas de API oficial** | 1.000/h (síncrono), 5.000/h (`async=1`), 15/s; excederlas devuelve `429` o arriesga revocación. |
| **Login por `200 + Refresh`** | Clientes HTTP que esperan `302 Location` en `POST /auth/login` creerán que el login no redirigió o fallarán al verificar estado. |
| **Páginas HTML muy pesadas** | `/onu_map` supera `3,04 MB` y `/onu/configured` alcanza `449 KB`: no aptas para scraping recurrente en Workers con límite de CPU/memoria. |

### 7.2 Estrategia de red frente a la restricción de IP

1. **Solicitar alta de IP estática del servidor/egress en SmartOLT (Recomendada):** si la aplicación externa corre en un servidor o VPS con IP fija (o un proxy NAT con IP dedicada), solicitar al administrador agregar esa IP a la lista blanca de SmartOLT.
2. **Conector/Proxy local dentro de la red WiFi autorizada (Alternativa pragmática):** desplegar el servicio adaptador (o un túnel saliente controlado, p. ej. conector local PHP/Node.js o Cloudflare Tunnel cuyo tráfico hacia SmartOLT salga por la red WiFi autorizada). **Requiere extremo cuidado con los `404`** para no bloquear la salida a Internet hacia SmartOLT del resto del equipo NOC.
3. **VPN con salida por IP autorizada:** enrutar únicamente el tráfico hacia `fibextelecom.smartolt.com` a través de un túnel con la IP autorizada.

### 7.3 Opciones de integración

| Opción | Descripción | Pros | Contras | Veredicto |
|---|---|---|---|---|
| **A. API REST oficial (`X-Token`) + SSE/Webhooks** | Solicitar API Key de servicio y consumir `/api/*` + `/api/onu/get_event_stream` | Contrato OpenAPI versionado, estable, sin cookie jar ni HTML scraping, soporta `async=1` | Requiere que un Admin genere la API Key y autorice la IP de origen | **Recomendada** |
| **B. Cliente HTTP + cookie jar (sesión web)** | Reproducir `POST /auth/login` + consumir `/dashboard/get_*` | Funciona hoy con la cuenta NOC actual; JSONs de dashboard muy ligeros (`73 B`–`5,3 KB`) | Acoplado a endpoints internos; sesión caduca cada 2 h; algunos endpoints devuelven HTML embebido | **Alternativa transitoria (solo lectura)** |
| **C. Navegador headless** | Playwright/Puppeteer | Tolera JS complejo | Alto consumo RAM/CPU, lento, mayor riesgo de disparar peticiones no controladas | **No recomendada** |

### 7.4 Diseño de referencia (capas)

```text
app-externa/
├── src/
│   ├── domain/                  # DTOs (OltState, OnuStats, PonOutage) y puerto SmartOltClient
│   ├── integration/smartolt/
│   │   ├── http/                # HttpClient, manejo 429/307/405/404, CookieJar, CircuitBreaker
│   │   ├── auth/                # ApiKeyAuth (X-Token) y SessionAuth (200+Refresh, logout)
│   │   ├── stream/              # Consumidor SSE (/api/onu/get_event_stream)
│   │   └── actions/             # Lecturas tipadas (+ escrituras aisladas tras guard)
│   ├── services/                # Caché con TTL (45-60 s) + jitter aleatorio
│   └── api/                     # Endpoints internos propios
└── tests/
    ├── fixtures/                # Respuestas JSON reales anonimizadas (sin PII ni seriales)
    └── contract/                # Regresión: 200+Refresh, 307, 403, 405, 429 Retry-After, 404 HTML
```

### 7.5 Cliente mínimo funcional (referencia TypeScript)

```ts
// Credenciales y API Key SIEMPRE desde variables de entorno / secret manager.
const BASE = process.env.SMARTOLT_BASE_URL!; // https://fibextelecom.smartolt.com

export class SmartOltError extends Error {
  constructor(public code: string, message: string, public status?: number, public retryAfterSec?: number) {
    super(message);
  }
}

// Modo A (Recomendado): API REST oficial con X-Token
export async function smartOltApiGet<T>(path: string, apiKey: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    redirect: 'manual',
    headers: { 'X-Token': apiKey, Accept: 'application/json' },
  });
  if (res.status === 429) {
    const retry = Number(res.headers.get('retry-after') ?? '10');
    throw new SmartOltError('RATE_LIMIT', 'Cuota de SmartOLT excedida', 429, retry);
  }
  const text = await res.text();
  if (res.status === 403) {
    throw new SmartOltError('FORBIDDEN', 'API Key inválida o sin permisos', 403);
  }
  if (!res.ok) {
    throw new SmartOltError('HTTP_ERROR', `Error HTTP ${res.status}`, res.status);
  }
  const data = JSON.parse(text) as T & { status?: boolean; error?: string };
  if (data && typeof data === 'object' && data.status === false) {
    throw new SmartOltError('BUSINESS_ERROR', data.error ?? 'Operación rechazada', res.status);
  }
  return data;
}

// Modo B (Transitorio solo lectura): Sesión web CodeIgniter/Ion Auth
export class SmartOltWebSession {
  private cookies = new Map<string, string>();
  private webToken = '';

  private absorb(res: Response) {
    for (const raw of res.headers.getSetCookie()) {
      const [pair] = raw.split(';');
      const i = pair.indexOf('=');
      if (i > 0) this.cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
  }

  private cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async login(identity: string, password: string): Promise<void> {
    const res = await fetch(`${BASE}/auth/login`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Referer: `${BASE}/auth/login`,
        Origin: BASE,
      },
      body: new URLSearchParams({ referrer: '', identity, password }),
    });
    this.absorb(res);
    // SmartOLT responde 200 con cabecera Refresh (no 302 Location)
    if (!this.cookies.has('fibextelecom_session') || !res.headers.get('refresh')) {
      throw new SmartOltError('LOGIN_FAILED', 'Credenciales rechazadas o IP no autorizada', res.status);
    }
    const dash = await fetch(`${BASE}/`, { redirect: 'manual', headers: { Cookie: this.cookieHeader() } });
    if (dash.status !== 200) throw new SmartOltError('DASHBOARD_ERROR', `HTTP ${dash.status}`, dash.status);
    const html = await dash.text();
    this.webToken = html.match(/X_TOKEN:\s*'([0-9a-fA-F]+)'/)?.[1] ?? '';
  }

  async getJson<T>(path: string): Promise<T> {
    const res = await fetch(`${BASE}${path}`, {
      redirect: 'manual',
      headers: {
        Cookie: this.cookieHeader(),
        'X-Token': this.webToken,
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
    if (res.status === 307) throw new SmartOltError('SESSION_EXPIRED', 'Sesión expirada', 307);
    if (res.status === 405) throw new SmartOltError('TOKEN_REQUIRED', 'Falta X-Token web válido', 405);
    if (res.status === 404) throw new SmartOltError('NOT_FOUND_ABORT', 'Ruta 404: abortar para evitar bloqueo IPS', 404);
    if (!res.ok) throw new SmartOltError('HTTP_ERROR', `Error HTTP ${res.status}`, res.status);
    return (await res.json()) as T;
  }

  async logout(): Promise<void> {
    await fetch(`${BASE}/auth/logout`, { redirect: 'manual', headers: { Cookie: this.cookieHeader() } });
    this.cookies.clear();
    this.webToken = '';
  }
}
```

### 7.6 Operación

- **TTL de sesión y relogin:** en modo web, la cookie dura `7200 s` (2 h); renovar de forma proactiva a los `~105 min` o ante un único `307 -> /auth/login`. **Nunca** reintentar automáticamente un login fallido.
- **Caché + Jitter aleatorio:** cachear KPIs (`/dashboard/get_onus_stats/`, `get_waiting_auth/`, `get_onus_signals/`, `get_olts_state/`) durante `45–60 s` y añadir un retardo aleatorio (*jitter*) en tareas programadas, tal como exige la guía oficial de SmartOLT.
- **Circuit breaker estricto ante `404` / `ConnectTimeout`:** ante cualquier `404` en rutas internas o timeout de red (`UND_ERR_CONNECT_TIMEOUT` / `ECONNRESET`), abrir el circuito de inmediato durante al menos 15 min y alertar, evitando que el IPS bloquee la IP compartida de la oficina.
- **Observabilidad:** registrar `endpoint`, `status`, `durationMs`, `bytes` y cabeceras `X-RateLimit-Remaining`; nunca registrar `X-Token`, `Cookie`, contraseñas ni datos de abonados.

### 7.7 Cómo descubrir una operación nueva

1. Consultar **primero** la especificación oficial en `https://www.smartolt.com/openapi.json` (no hacer fuerza bruta ni sondear URLs contra `fibextelecom.smartolt.com` por el bloqueo IPS de `404`).
2. Si la operación no figura en la API oficial, abrir la pantalla correspondiente en el navegador con DevTools → Network y capturar la petición exacta XHR/SSE.
3. Confirmar método, necesidad de `X-Token` (cabecera `config.X_TOKEN`) y estructura de respuesta antes de añadirla a la lista blanca del adaptador.

---

## 8. Hallazgos de seguridad

> Probados de forma no destructiva. No se intentó explotar ninguna vulnerabilidad.

| # | Severidad | Hallazgo | Evidencia verificada | Remediación sugerida |
|---|---|---|---|---|
| 1 | **Media** | **Logout CSRF por `GET`:** `GET /auth/logout` cierra e invalida la sesión inmediatamente sin confirmación `POST` ni token CSRF | `GET /auth/logout` devolvió `Refresh: 0;url=/auth/login` e invalidó la cookie previa en la petición siguiente (`307`) | Exigir petición `POST` con token CSRF para cerrar sesión |
| 2 | **Media** | **Formulario de login sin token anti-CSRF (`GET /auth/login`):** no genera cookie ni campo oculto anti-CSRF | HTML de `/auth/login` solo incluye `referrer`, `identity`, `password` y `remember`, con `Set-Cookie: []` | Emitir token anti-CSRF por formulario en `/auth/login` (Login CSRF protection) |
| 3 | **Media** | **Validación inconsistente de `config.X_TOKEN` en endpoints internos:** `/header_bell/poll` lo exige (`405` si falta), mientras `/dashboard/get_onus_stats/` lo omite y responde `200` solo con cookie | Matriz de pruebas de autenticación (§4.3) | Unificar validación de token anti-CSRF en todas las rutas AJAX internas y mutadoras |
| 4 | **Media** | **`Content-Security-Policy` en modo `Report-Only` con `'unsafe-inline'`:** la política no bloquea scripts inline mientras `config.X_TOKEN` se imprime en un `<script>` inline | Cabecera `content-security-policy-report-only` en `/` y `/auth/login` | Pasar CSP a modo enforce eliminando `'unsafe-inline'` mediante nonces/hashes |
| 5 | **Baja** | **Divulgación de tecnología y dependencias legacy:** cabeceras `Server: Apache`, `Expires: Thu, 19 Nov 1981`, plantilla `404` estándar de CodeIgniter 3, Bootstrap 3, jQuery UI `1.12.1` y referencias `oss.maxcdn.com` | Respuestas HTTP de `/` y rutas `404` | Ocultar firmas de servidor, personalizar página `404` y actualizar librerías frontend |
| 6 | **Info** | **Controles positivos verificados:** cookie `fibextelecom_session` con `Secure`, `HttpOnly` y `SameSite=Lax`; `Strict-Transport-Security: max-age=31536000`; `X-Frame-Options: SAMEORIGIN`; `X-Content-Type-Options: nosniff`; `Referrer-Policy: strict-origin-when-cross-origin`; `X-Robots-Tag`; IP allowlist; IPS activo contra ráfagas de `404`; RBAC estricto en `/api/*` (`403 forbidden`); CORS cerrado (`ACAO: null`) | Cabeceras HTTP y pruebas de matriz (§4 y §5) | Mantener estos controles; ampliar cobertura CSRF/CSP |

---

## 9. Riesgos de integración y cumplimiento

- **Autobloqueo de la IP de oficina (IPS):** dado que la instancia es accesible únicamente desde la IP de la red WiFi y el firewall bloquea temporalmente la IP tras ~9 `404` seguidos, un bug en el adaptador que consulte rutas erróneas puede dejar **sin acceso a SmartOLT a todo el equipo NOC en esa red**.
- **Dependencia de IP WiFi dinámica:** si el ISP de la oficina cambia la IP pública de la red WiFi, la integración y el acceso dejarán de funcionar hasta actualizar la lista blanca en SmartOLT.
- **Impacto físico en red GPON:** acciones de escritura en SmartOLT (`authorize`, `disable`, `reboot`, cambios de perfil/CATV/TR-069) actúan directamente sobre OLTs y ONUs en producción. Toda integración inicial debe limitarse a **solo lectura**.
- **Protección de datos personales (PII):** los endpoints de ONUs, mapas y tickets manejan nombres, direcciones, coordenadas GPS, números de serie y logs. Aplicar minimización, cifrado en tránsito/reposo y cero PII en logs.
- **Cuotas y términos de servicio:** respetar el límite de `1.000` llamadas/hora (y `15/s`), usar SSE/Webhooks para estado en tiempo real y gestionar una API Key dedicada con el administrador de SmartOLT.

---

## 10. Recomendaciones priorizadas

1. **Solicitar una API Key oficial dedicada** a un administrador de `fibextelecom.smartolt.com` (con permisos de **solo lectura** inicialmente) para consumir `/api/*` y el stream SSE `/api/onu/get_event_stream` sin depender de sesiones web.
2. **Resolver la conectividad de IP fija:** autorizar la IP de salida (egress) del servidor integrador en SmartOLT o desplegar un conector/proxy controlado dentro de la red WiFi autorizada.
3. **Implementar un adaptador transitorio de solo lectura** (§7) solo si se requiere consumo inmediato de KPIs mientras se aprueba la API Key, usando exclusivamente los endpoints JSON ligeros verificados (`/dashboard/get_onus_stats/`, `get_waiting_auth/`, `get_onus_signals/`, `get_olts_state/`) y caché de `45–60 s`.
4. **Incorporar circuit breaker estricto contra `404` y `429`:** abortar ante el primer `404` en rutas internas para impedir el bloqueo IPS de la red WiFi y respetar `Retry-After` en `429`.
5. **Evitar descargar vistas HTML pesadas** (`/onu_map` de `3,04 MB`, `/onu/configured` de `449 KB`) en procesos automatizados.
6. **Reportar internamente** los hallazgos #1–#4 del §8 (Logout CSRF por `GET`, ausencia de CSRF en login, validación parcial de `X-Token` y CSP `Report-Only`) al proveedor/administrador cuando corresponda.

---

## 11. Anexos

### A. Endpoints verificados en vivo (solo lectura)

| Método | Endpoint | Auth | Formato / Tamaño |
|---|---|---|---|
| `GET` | `/` (anónimo) | No | `307` → `/auth/login` (`0 B`) |
| `GET` / `POST` | `/auth/login` | No | `200` HTML (`5.517 B`) / `200` + `Refresh` + `fibextelecom_session` (`0 B`) |
| `GET` | `/auth/logout` | Sesión | `200` + `Refresh` (invalida sesión en servidor) |
| `GET` | `/` (autenticado) | Sesión | `200` HTML dashboard (`264.825 B`, inyecta `config.X_TOKEN`) |
| `GET` | `/dashboard/get_onus_stats/` | Sesión | `200` JSON (`268 B`) |
| `GET` | `/dashboard/get_waiting_auth/` | Sesión | `200` JSON (`138 B`) |
| `GET` | `/dashboard/get_onus_signals/` | Sesión | `200` JSON (`73 B`) |
| `GET` | `/dashboard/get_onus_auth_per_day/` | Sesión | `200` JSON (`1.764 B`, 31 días) |
| `GET` | `/dashboard/get_outage_pons/` | Sesión | `200` JSON + HTML (`56.935 B`, 7 PONs) |
| `GET` | `/dashboard/get_network_problems/` | Sesión | `200` JSON (`35 B`) |
| `GET` | `/dashboard/get_olts_state/` | Sesión | `200` JSON (`5.354 B`, 9 OLTs) |
| `GET` | `/dashboard/get_info_items/` | Sesión | `200` JSON + HTML (`2.902 B`) |
| `GET` | `/dashboard/get_snmp_trap_alerts/` | Sesión | `200` JSON (`36 B`) |
| `GET` | `/olt/get_olt_uptime_batch` | Sesión | `200` JSON (`2 B`, `[]`) |
| `GET` | `/header_bell/poll` | Sesión + `X-Token` | `200` JSON (`405` sin `X-Token` válido) |
| `GET` | `/olt`, `/onu/configured`, `/onu/unconfigured`, `/diagnostics`, `/events`, `/tickets`, `/reports/*`, `/info`, `/changelog` | Sesión | `200` HTML (`63 KB`–`449 KB`) |
| `GET` | `/onu_map` | Sesión | `200` HTML (`3.042.511 B`) |

### B. Resultados de pruebas de autenticación, CORS y controles

| Prueba | Resultado observado |
|---|---|
| `GET /dashboard/get_onus_stats/` anónimo | `307` → `https://fibextelecom.smartolt.com/auth/login?referrer=%2Fdashboard%2Fget_onus_stats%2F` |
| Login completo desde Node.js (`fetch` + cookie jar) | `200` + `Refresh: 0;url=...` + cookie `fibextelecom_session` (`Secure`, `HttpOnly`, `SameSite=Lax`, `Max-Age=7200`) |
| `/dashboard/get_onus_stats/` solo con cookie (sin `X-Token`) | `200` JSON válido |
| `/dashboard/get_onus_stats/` con `X-Token` inválido + cookie | `200` JSON válido |
| `/header_bell/poll` solo con cookie o con `X-Token` inválido | `405` `{"status":false}` |
| `/header_bell/poll` con cookie + `config.X_TOKEN` | `200` `{"status":true,"count":0,...}` |
| `/api/system/get_olts` anónimo / con `X-Token` inválido / solo `config.X_TOKEN` | `403` `{"status":false,"error":"Invalid API key "}` |
| `/api/system/get_olts` solo con cookie de sesión | `403` `{"status":false,"error":"Clave API inválida "}` |
| `/api/system/get_olts` y `/api/system/get_zones` con cookie + `config.X_TOKEN` | `403` `{"status":false,"error":"Prohibido","error_code":"forbidden"}` |
| `/api/v2/onu/get_all_onus_full` solo con `config.X_TOKEN` | `404` HTML (`404 Page Not Found`) |
| `OPTIONS` CORS (`/api/system/get_olts`, `/dashboard/...`, `/header_bell/poll`) | `200` / `303` / `303`, todos con `Access-Control-Allow-Origin: null` |
| `GET /auth/logout` y reutilización de la cookie anterior | `200` + `Refresh`; la cookie anterior devuelve `307` → login (invalidada) |
| 9 respuestas `404` consecutivas en `/settings/*` | `404` (`1.130 B`) seguido de `ECONNRESET` en la 10.ª y bloqueo temporal IPS (`ConnectTimeoutError`) en `:443` |

### C. Resumen del esquema OpenAPI oficial v1.0 (`openapi.json`)

- **Especificación:** `SmartOLT API` `v1.0`, `https://www.smartolt.com/openapi.json` (`794.828` bytes), base `https://{subdomain}.smartolt.com`.
- **Autenticación:** `ApiKeyAuth` en cabecera `X-Token`.
- **Volumen:** `144` rutas (`45 GET`, `99 POST`) — `onu` (`109`), `system` (`22`), `olt` (`6`), `user` (`6`), `Real-time events` (`1`).
- **Capacidades destacadas:** streaming SSE (`/api/onu/get_event_stream`), Webhooks configurables, acciones masivas `async=1` hasta `10.000` ONUs, historial de estado hasta `365` días, consulta de MACs por ONU y búsqueda por MAC, gestión TR-069.

### D. Glosario

- **IP Allowlist:** lista blanca de direcciones IP autorizadas para acceder a la instancia (`fibextelecom.smartolt.com` restringido a la IP de la red WiFi).
- **IPS (Intrusion Prevention System):** control perimetral que bloquea temporalmente la IP origen ante ráfagas de errores `404` o escaneos.
- **`config.X_TOKEN`:** token hexadecimal de 64 caracteres inyectado en el HTML del panel web para validar peticiones AJAX específicas (distinto del API Key oficial de `/api/*`).
- **`Refresh` header:** cabecera HTTP no estándar usada por SmartOLT tras login y logout (`200 OK` + `Refresh: 0;url=...`) en lugar de `302 Location`.
- **SSE (`EventSource`):** *Server-Sent Events*, canal unidireccional de eventos en tiempo real utilizado tanto por `smartolt-status-push` (`:8443`) como por `/api/onu/get_event_stream`.
- **OLT / ONU / PON / ODB:** equipo de cabecera GPON/EPON, terminal óptico de abonado, puerto óptico pasivo y caja de distribución óptica.

---

*Fin del informe.*
