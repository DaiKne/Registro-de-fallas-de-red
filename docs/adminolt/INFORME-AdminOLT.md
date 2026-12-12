# Informe técnico — Funcionamiento interno de `wave.adminolt.com` e integración de aplicaciones externas

| Campo | Valor |
|---|---|
| Fecha | 2026-12-12 |
| Entorno analizado | `https://wave.adminolt.com` (tenant/schema **`wave`**) |
| Usuario de prueba | Entregado por el solicitante (no se reproduce en este documento) |
| Perfil observado | Operador NOC sin permisos administrativos (`403` en tokens, empresa, staff y tokens TR069) |
| Autorización | Explícita del solicitante para pruebas sobre su propia cuenta |
| Alcance | Análisis de arquitectura, protocolo de autenticación, API oficial y contrato de datos del frontend. Pruebas **de solo lectura** |
| Herramientas | Navegador automatizado + cliente HTTP propio en Node.js (cookie jar manual) |
| Resultado | API oficial documentada + sesión web Django reproducible al 100 % desde cliente externo |

> **Nota de responsabilidad:** este informe documenta el comportamiento observado de un sistema propiedad del solicitante/tercero. No incluye credenciales, tokens, datos personales de terceros, IPs ni seriales reales de equipos, ni pasos de explotación. Las automatizaciones deben respetar los términos de servicio de AdminOLT y la normativa de protección de datos aplicable.

---

## 1. Resumen ejecutivo

1. **A diferencia de sistemas legacy cerrados, AdminOLT SÍ expone una API REST oficial documentada** (v1.0.0, basada en OpenAPI/Redocly en `https://adminolt.com/system/api-doc/`), con **45 endpoints públicos** bajo `/api/` sobre **Django REST Framework (DRF)**.
2. **Doble vía de autenticación verificada:** el sistema soporta `Authorization: Token <token>` (gestionado por administradores en `/settings/tokens/`) **y** sesiones web estándar de Django (`sessionid` + `csrftoken`), las cuales **también autentican directamente** las llamadas a `/api/*` gracias a `SessionAuthentication`.
3. **La sesión web es 100 % reproducible sin navegador:** se demostró login y navegación completa desde Node.js con `fetch` + cookie jar, superando el JavaScript Detection (JSD) pasivo de Cloudflare sin fricción ni CAPTCHA.
4. **Patrón híbrido síncrono / asíncrono vía WebSockets:** las consultas de catálogo y dashboard responden JSON directo, mientras que las operaciones sobre OLTs/ONUs devuelven `{"facility": "<uuid>"}` y entregan el resultado por WebSocket (`ws4redis` o Django Channels) desde workers Celery.
5. **Asimetría crítica de paginación en ONUs:** el endpoint oficial `GET /api/onus/authorized/` ignora parámetros de paginación y devuelve las **5.614 ONUs en un solo payload de ~5,16 MB**, mientras que el endpoint interno del frontend (`POST /onu/list/authorized-columns-v2/`) sí soporta paginación y búsqueda server-side estilo DataTables.
6. **Integración recomendada:** un *adaptador del lado servidor* usando preferentemente el **API Token oficial** para operaciones de API y, solo cuando sea indispensable paginar o consultar vistas no expuestas, una sesión Django autenticada con usuario de servicio. **No** integrar credenciales o tokens en el navegador del usuario final.
7. **Hallazgos relevantes detectados:** exposición de credenciales en claro de las OLTs (`username`, `password`, `host`, `ssh_port`) en `GET /olt/list/json/` a un usuario NOC sin permisos admin; retorno de **HTTP `203`** ante token inválido; ausencia de flag `Secure` en cookies de sesión y de cabeceras `HSTS`/`CSP`; y CORS abierto (`*`) en `/api/*`.

---

## 2. Metodología

- Inspección previa al login de `https://wave.adminolt.com/` y `https://wave.adminolt.com/accounts/login/` (HTML, formularios, scripts, cabeceras HTTP y cookies).
- Navegación autenticada en navegador automatizado (solo lectura) por los 14 módulos del menú lateral y la documentación oficial en `https://adminolt.com/system/api-doc/`.
- **Reproducción del flujo completo fuera del navegador** en Node.js (`fetch` nativo y cookie jar implementado manualmente, sin seguimiento automático de redirecciones para inspeccionar cada salto).
- Pruebas de robustez y controles: acceso anónimo a UI y `/api/*`, token inválido, `OPTIONS` CORS, `POST` DataTables sin `X-CSRFToken`, con `X-CSRFToken` inválido, sin cabecera `Referer`, reutilización de `sessionid` sin `csrftoken`, filtro server-side inexistente, cierre de sesión por `GET` vs `POST` y rutas inexistentes (`404`).
- **No** se ejecutaron acciones mutadoras (autorizar, reiniciar, habilitar/deshabilitar ONUs, editar OLTs, generar tokens, crear zonas ni cambios de perfil) ni pruebas de fuerza bruta.
- No se intentó explotar ninguna vulnerabilidad ni se almacenaron datos personales de abonados.

---

## 3. Arquitectura general

### 3.1 Stack observado

| Capa | Evidencia |
|---|---|
| Borde / CDN / WAF | Cloudflare (`server: cloudflare`, `cf-cache-status: DYNAMIC`, script pasivo `/cdn-cgi/challenge-platform/h/b/scripts/jsd/...`) |
| Backend | Python + **Django** (`django-allauth` en `/accounts/*`, `csrfmiddlewaretoken`) + **Django REST Framework** (`/api/*`, cabecera `Allow`) |
| Tareas asíncronas | **Celery** + doble bus WebSocket: **`ws4redis`** (`ws4redis.<hash>.js`, `websocket-celery.<hash>.js`) y **Django Channels** (`websocket-celery-channels.<hash>.js`) |
| Observabilidad / APM | New Relic Browser RUM & APM (`nr-loader-spa-1.324.1.min.js`, cabecera `x-newrelic-app-data`) |
| Multi-tenant | Subdominio por operador (`wave.adminolt.com`) mapeado a `schema_name: "wave"` |
| Frontend | Bootstrap + tema propio (`admin-theme.<hash>.css/.js`, `base.<hash>.css`), MetisMenu, jQuery (`1.7.2` en login; versión actualizada en panel interno), DataTables, Select2, Google Charts v51, Highlight.js, FontAwesome + MDI |
| Estáticos y tema | `ManifestStaticFilesStorage` (hashes de 12 caracteres hex, ej. `base.34db98bd1b92.css`), querystring `?v=2` en `home/index.<hash>.js`, tema claro/oscuro vía `localStorage` (`adminolt-ui-theme`) |
| Widgets externos | Google Tag Manager, soporte WhatsApp (`whatsapp_crminbox.<hash>.js`), Google Maps plugin |

### 3.2 Diagrama lógico

```text
App externa (servidor)
   │  HTTPS + (Authorization: Token ...  ó  Cookie sessionid + X-CSRFToken)
   ▼
[Cloudflare Edge + JSD pasivo]
   │
   ▼
[Django / Tenant "wave"]
   ├──► /accounts/login/ & /logout/       → Autenticación web (allauth)
   ├──► /panel/, /olt/*, /onu/*, /system/* → Vistas HTML + feeds DataTables JSON
   ├──► /api/*                            → DRF REST API v1.0.0 (Token o Sesión)
   │        ├── Síncrono (BD local)       → HTTP 200 JSON inmediato
   │        └── Asíncrono (OLT/SSH/SNMP)  → HTTP 200 {"facility":"<uuid>"}
   │                                           │
   │                                           ▼
   │                                    [Celery Worker] ──► OLTs / Red GPON
   │                                           │
   └──► wss://wave.adminolt.com/ws/<facility> ◄┘ (ws4redis / Channels -> "DONE")
```

### 3.3 Estructura de URLs relevante

| Ruta | Función |
|---|---|
| `/` | Página de aterrizaje/pre-login con enlace `Iniciar Sesión` |
| `/accounts/login/`, `/accounts/logout/`, `/accounts/password/reset/`, `/accounts/password/change/` | Ciclo de autenticación `django-allauth` |
| `/profile/validation-permission/`, `/profile/update/` | Paso intermedio post-login y edición de perfil |
| `/panel/` | Dashboard principal (`Dashboard - wave`) |
| `/api/*` | **API REST oficial** (DRF): OLTs, ONUs, zonas, NAPs, planes, mapas, TR069 |
| `/olt/list/`, `/olt/list/json/`, `/olt/list-v2/refresh/` | Gestión de OLTs, feed JSON y disparo asíncrono Channels |
| `/onu/list/authorized/`, `/onu/list/authorized-columns-v2/` | Listado HTML y feed DataTables POST paginado de ONUs |
| `/onu/list/unauthorized/`, `/onu/pre-authorize/` | ONUs sin autorizar y pre-autorización |
| `/alarms/dashboard/`, `/alarms/dashboard/json/` | Dashboard y feed JSON de alarmas |
| `/system/logs/`, `/system/logs/json/`, `/system/list/onu-types/json/` | Auditoría de cambios y catálogos DataTables |
| `/settings/tokens/` | Administración de tokens API (`403` para rol operador NOC) |
| `/pre-message_async/` | Fragmento HTML de anuncios en barra superior |
| `https://adminolt.com/system/api-doc/` | Documentación oficial Redocly / OpenAPI v1.0.0 |

---

## 4. Autenticación y sesión

### 4.1 Dos mecanismos soportados

| Mecanismo | Cabecera / Transporte | Alcance verificado | Quién lo gestiona |
|---|---|---|---|
| **API Token (DRF)** | `Authorization: Token <token>` | Todos los endpoints `/api/*` | Usuario Admin en `/settings/tokens/` |
| **Sesión web Django** | Cookies `sessionid` + `csrftoken` (y `X-CSRFToken` + `Referer` en `POST`) | Vistas web, DataTables internos **y también** `/api/*` | Cualquier usuario con acceso web válido |

### 4.2 Secuencia canónica de login y logout (verificada en Node.js)

| # | Petición | Propósito | Respuesta observada |
|---|---|---|---|
| 1 | `GET /accounts/login/` | Obtiene el formulario y cookie CSRF inicial | `200`, `Set-Cookie: csrftoken=…` + `<input name="csrfmiddlewaretoken">` |
| 2 | `POST /accounts/login/` | Envía `csrfmiddlewaretoken`, `login`, `password`, `remember=on` | `302` → `/profile/validation-permission/`, emite `sessionid`, `csrftoken` rotado, `messages` |
| 3 | `GET /profile/validation-permission/` | Valida permisos del tenant/usuario | `302` → `/panel/` |
| 4 | `GET /panel/` | Carga el dashboard autenticado | `200` (`Dashboard - wave`) |
| 5 | `GET /accounts/logout/` | Muestra pantalla de confirmación (`Cerrar sesión - wave`) | `200` — **no cierra la sesión** |
| 6 | `POST /accounts/logout/` | Envía `csrfmiddlewaretoken` + `Referer` válido | `302` → `/accounts/login/`; invalida `sessionid` |

### 4.3 Envío de credenciales, CSRF y validación de `Referer`

- **Contraseña sin hash en cliente:** a diferencia de sistemas con MD5/SHA-1 en navegador, el formulario envía `password` en claro dentro del cuerpo `application/x-www-form-urlencoded` sobre TLS.
- **Protección CSRF estricta en `POST`:** comprobada sobre `POST /onu/list/authorized-columns-v2/`:
  - Con `X-CSRFToken` coincidente con la cookie `csrftoken` **y** `Referer: https://wave.adminolt.com/...` → `200` JSON.
  - Sin `X-CSRFToken` → `403 Forbidden` (HTML de ~82,5 KB).
  - Con `X-CSRFToken` inválido → `403 Forbidden`.
  - Con `X-CSRFToken` válido pero **sin `Referer`** → `403 Forbidden` (comportamiento estándar de Django sobre HTTPS).
- **Peticiones `GET` autenticadas:** una cookie `sessionid` válida **sin** `csrftoken` es suficiente para `GET /olt/list/json/` y `GET /api/*`.

### 4.4 Cookies observadas

| Cookie | Flags observados | Rol | Duración (`Max-Age`) | ¿Necesaria? |
|---|---|---|---|---|
| `sessionid` | `HttpOnly`, `SameSite=Lax`, **sin `Secure`** | Sesión autenticada Django (32 chars) | `1209600` (14 días) | **Sí** (en modo sesión web) |
| `csrftoken` | `SameSite=Lax`, **sin `HttpOnly`**, **sin `Secure`** | Token anti-CSRF (64 chars) | `31449600` (1 año) | **Sí** en peticiones `POST`/`PUT`/`DELETE` de sesión |
| `messages` | `HttpOnly`, `SameSite=Lax`, **sin `Secure`** | Mensajes flash Django tras login | Sesión | No para llamadas API/JSON |

> **Observación de seguridad:** ninguna de las tres cookies incluye el atributo `Secure`, lo que depende exclusivamente de redirecciones HTTPS/Cloudflare para evitar exposición ante navegación HTTP accidental.

### 4.5 Ciclo de vida, RBAC y 2FA

- **TTL de sesión:** 14 días (`Max-Age=1209600`) mientras no se ejecute `POST /accounts/logout/`.
- **Control de acceso basado en roles (RBAC):** la cuenta evaluada posee rol de operador NOC; las vistas `/settings/tokens/`, `/company/staff/`, `/company/update/` y `/tr069/save-tokens-tr069/` devuelven HTTP `403` (`Permisos requeridos | AdminOLT`).
- **2FA:** en `/settings/configuration-system/` existe el campo `cli_2fa`; el acceso web de esta cuenta no requirió segundo factor.
- **Cloudflare Bot Management (JSD):** se observaron scripts bajo `/cdn-cgi/challenge-platform/h/b/scripts/jsd/...` en segundo plano; durante las pruebas automatizadas con `fetch` desde Node.js no se presentó desafío interactivo ni bloqueo.

---

## 5. Capa de datos: API REST oficial y endpoints internos

### 5.1 API REST oficial v1.0.0 (`/api/*`)

Documentada en `https://adminolt.com/system/api-doc/` (45 endpoints en OpenAPI modular). Principales grupos:

| Dominio | Ejemplos verificados / documentados | Tipo | Notas |
|---|---|---|---|
| **Dashboard / Métricas** | `GET /api/onu/get-onu-dashboard-stats/` | R | Devuelve conteos globales en ~250 ms |
| **OLTs** | `GET /api/olt-list/`, `GET /api/vlans/<olt_id>/` *(WS)*, `GET /api/olt/line-profiles/<olt_id>/` | R | `/api/olt-list/` omite credenciales OLT |
| **ONUs (lectura)** | `GET /api/onus/authorized/`, `GET /api/onus/authorized-by-sn/<sn>/`, `GET /api/onu-types/`, `GET /api/onu/unauthorized/` *(WS)*, `GET /api/onu/olt-rx-signal/<id>/` *(WS)*, `GET /api/info-onu-authorized/run-status-onu/<id>/` *(WS)*, `GET /api/onu/get-info-panel/` *(WS)*, `GET /api/onu/get-bad-signal/` *(WS)* | R | Varios requieren WebSocket para el resultado de la OLT |
| **ONUs (mutación)** | `POST /api/onu/authorize/`, `reboot`, `enable`, `disable`, `restore`, `enable-catv`, `disable-catv`, `enable-http`, `disable-http`, `create/wan-ip/<id>/`, `update-onu-adminolt/<sn>/`, `speed-profile/update-by-sn/<sn>/`, `GET /api/onu/delete/` *(WS)* | W | **Afectan equipo en campo**; prohibido ejecutar sin autorización |
| **Catálogos FTTx / Red** | `GET/POST/PUT/DELETE /api/zones/`, `GET /api/naps/`, `GET /api/speedprofiles/download/`, `GET /api/speedprofiles/upload/`, `PUT /api/traffic-table/<olt>/<plan>/`, `GET /api/list-maps/`, `/api/map/<id>/`, `/api/list-markers/<id>/`, `/api/list-cables/<id>/`, `/api/list-shapes/<id>/`, `/api/list-polygons/<id>/` | R / W | CRUD en `/api/zones/` (`Allow: GET, POST, HEAD, OPTIONS`) |
| **TR069 Wi-Fi** | `POST /api/tr069/wifi/<sn>/`, `POST /api/tr069/wifi-configuration/<sn>/` | W | Cambian configuración Wi-Fi del cliente |

### 5.2 Patrón asíncrono Celery + WebSockets

Las consultas que interrogan directamente una OLT por SSH/Telnet/SNMP no bloquean la petición HTTP:

1. El cliente invoca el endpoint (ej. `GET /api/vlans/1/` o `GET /api/olt/get-info-panel-2/`).
2. El servidor responde HTTP `200` inmediato: `{"facility": "<uuid>"}`.
3. El cliente abre WebSocket a `wss://wave.adminolt.com/ws/<facility>?subscribe-broadcast` (patrón `ws4redis`) o escucha el canal equivalente en Django Channels (ej. `/olt/list-v2/refresh/?room=olt-list-<uuid>&use_cache=1`).
4. Cuando la tarea Celery concluye, el bus publica el mensaje con `status: "DONE"` y el payload resultante.

> **Nota observada:** en el navegador autenticado sobre `/panel/` se registró en consola el mensaje `"Websocket connection is broken!"` en ciertas condiciones de inactividad/red, por lo que una integración debe implementar reconexión o polling acotado de respaldo cuando exista endpoint de estado.

### 5.3 Endpoints internos del frontend (DataTables y JSON)

| Endpoint | Método | Parámetros clave | Respuesta verificada (`wave`) |
|---|---|---|---|
| `/olt/list/json/` | `GET` | `?_=<ts>` (opcional) | Array de **15 OLTs** (35.795 B). Incluye `id, olt (HTML), name, host, state, temperature, uptime, total_onus, ssh_port, username, password, pon_type, hardware_version, software_version, actions (HTML), list_tools_to_hide` |
| `/onu/list/authorized-columns-v2/` | `POST` | `draw`, `start`, `length`, `search[value]` + `X-CSRFToken` + `Referer` | `{draw, recordsTotal: 5621, recordsFiltered, data[]}` (35 campos por ONU) |
| `/alarms/dashboard/json/` | `GET` | `draw`, `start`, `length`, `columns[...]` | `{draw, recordsTotal: 0, recordsFiltered: 0, data: []}` |
| `/system/list/onu-types/json/` | `GET` | `draw`, `start`, `length` | `{draw, recordsTotal: 10, recordsFiltered: 10, data[]}` |
| `/system/logs/json/` | `GET` | `draw`, `start`, `length` | `{draw, recordsTotal: 11093, recordsFiltered: 11093, data[]}` (`description, action, olt, updated_by, updated_at, before, after`) |
| `/pre-message_async/` | `GET` | — | Fragmento HTML de anuncios (~119 KB) |

### 5.4 Asimetría de paginación y rendimiento

| Comparativa | `GET /api/onus/authorized/` | `POST /onu/list/authorized-columns-v2/` |
|---|---|---|
| Autenticación | Token o Sesión | Sesión + `X-CSRFToken` + `Referer` |
| Paginación server-side | **No** (ignora `?page=1&page_size=2`) | **Sí** (`start`, `length`, `search[value]`) |
| Tamaño de respuesta | **5.157.500 bytes (~5,16 MB)** | **~1.983 bytes** para `length=2` |
| Tiempo observado | ~1.129 ms | ~408 ms |
| Registros devueltos | 5.614 (array completo) | Página solicitada (total `5.621`) |

### 5.5 Formatos de error y peculiaridades del protocolo

| Caso | HTTP | `Content-Type` | Cuerpo observado |
|---|---|---|---|
| `/api/*` sin credenciales | `401` | `application/json; charset=utf-8` | `{"detail":"Las credenciales de autenticación no se proveyeron."}` |
| `/api/*` con `Authorization: Token <inválido>` | **`203`** | **`text/html; charset=utf-8`** | `{"message_status": "El token enviado no es valido"}` |
| `/api/onus/authorized-by-sn/<inexistente>/` | **`200`** | `application/json; charset=utf-8` | `{"data":[{"error":"La ONU - ..., no existe en el sistema, verifique los datos"}]}` |
| Vista web o `/olt/list/json/` sin sesión | `302` | `text/html; charset=utf-8` | Redirección a `/accounts/login/?next=...` |
| `POST` sin CSRF o sin `Referer` | `403` | `text/html; charset=utf-8` | HTML `403 Forbidden` (~82,5 KB) |
| Recurso restringido por rol | `403` | `text/html; charset=utf-8` | HTML `Permisos requeridos | AdminOLT` (~116 KB) |
| Ruta inexistente (web o `/api/*`) | `404` | `text/html; charset=utf-8` | HTML `Pagina no encontrada | AdminOLT` (~116 KB, sin stack trace) |
| `/olt/list/json/` y `/system/list/onu-types/json/` | `200` | **`applications/json`** *(typo)* | JSON válido a pesar del MIME erróneo |

---

## 6. Catálogo funcional

El menú lateral (`.metismenu`) expone **14 secciones** principales. Conteos y rutas verificados en el tenant `wave`:

| Módulo | Rutas principales | Datos / Conteos observados (`wave`) |
|---|---|---|
| **Dashboard** | `/panel/` | 5.621 ONUs en sistema, 4.818 en OLT, 29 sin autorizar, 3.165 online, 2.441 offline, 334 señal baja (`last_update: 12/12/2026, 10:23:30`) |
| **Alarmas** | `/alarms/dashboard/` | `0` alarmas activas en JSON |
| **OLT** | `/olt/list/` | **15 OLTs** registradas (`/olt/update/<id>/`, `/olt/check-connection/<id>/`, `/olt/graphs/<id>/`) |
| **ONU** | `/onu/list/authorized/`, `/onu/list/unauthorized/`, `/onu/pre-authorize/` | 5.621 autorizadas; 29 sin autorizar; acciones individuales (`/onu/info-onu-authorized-v5/<id>/`, `/onu/wan-ip/list/<id>/`, `/onu/wifi-config/<id>/`, etc.) y masivas |
| **Mapas FTTx** | `/ftth/dashboard-ftth/`, `/ftth/map-fttx/`, `/ftth/list-maps-ftth/`, `/ftth/list-elements-ftth/`, `/ftth/onus-map-fttx/`, `/ftth/coverage-map-fttx/`, `/ftth/state-signal-map-fttx/`, `/ftth/upload-adminolt-onus/` | 2 mapas configurados en `/api/list-maps/` |
| **Sistema** | `/onu/list/onu-types/`, `/system/list-zones/`, `/system/list-naps/`, `/system/download-speed-plan/`, `/system/dba-profiles/`, `/system/alerts/whatsapp/`, `/system/alerts/telegram/`, `/system/list-users-ftp/`, `/system/logs/` | 10 modelos ONU, 4 zonas, 304 NAPs, 4 planes bajada, 3 planes subida, 4 perfiles DBA, 11.093 registros en logs |
| **Ajustes** | `/settings/google-maps-api/`, `/settings/tokens/` *(403)*, `/settings/upload-onus/`, `/system/import-nap/`, `/settings/configuration-system/`, `/onu/columns-visible/`, mantenimiento (`/settings/list-unrelated-*`, `/onu/list/index-available/`) | Incluye `version_unauthorized_onu` y `cli_2fa` |
| **Empresa** | `/company/update/` *(403)*, `/invoice/list/`, `/tickets/`, `/company/balance/`, `/company/staff/` *(403)*, `/quejas-sugerencia/` | Facturación y soporte del tenant |
| **Afiliado** | `/afiliado/` | Programa de afiliados |
| **TR069** | `/tr069/list-users-vpn-tr069/`, `/tr069/list-red-lan-tr069/`, `/tr069/list-servers-tr069/`, `/tr069/save-tokens-tr069/` *(403)* | Gestión de servidores y VPN TR069 |
| **Ayuda / Docs** | `/documentacion/home-1/`, `https://adminolt.com/system/api-doc/`, `/documentacion/actualizaciones/`, `/documentacion/articulo/soportes-personalizados-183/` | Manual, API OpenAPI, changelog |

---

## 7. Integración de una aplicación externa

### 7.1 Restricciones reales

| Restricción | Impacto |
|---|---|
| Secreto del API Token / credenciales | **Nunca** pueden enviarse al navegador del usuario final; la integración debe vivir en backend (Worker/API propia). |
| HTTP `203` en token inválido | `fetch()` estándar evalúa `res.ok === true` para códigos `2xx` (incluido `203`). Sin validar `res.status === 200`, un error de autenticación pasaría como éxito. |
| `GET /api/onus/authorized/` sin paginar | Descarga **~5,16 MB** por llamada. No apto para consultas interactivas sin caché o alternativa DataTables. |
| MIME `applications/json` | Clientes estrictos que verifiquen `Content-Type === 'application/json'` fallarán en `/olt/list/json/` y `/system/list/onu-types/json/`. |
| CSRF + `Referer` en `POST` internos | Toda llamada `POST` al frontend interno requiere `Cookie: sessionid; csrftoken`, cabecera `X-CSRFToken` y `Referer` del mismo origen HTTPS. |
| Operaciones WebSocket | Requieren cliente WS (`ws4redis`) con manejo de timeouts cuando la OLT no responde o la conexión cae. |
| Límites físicos de las OLTs | Consultar estado o VLANs dispara comandos reales en equipo GPON; ráfagas concurrentes pueden saturar la OLT o las colas Celery. |

### 7.2 Opciones de integración

| Opción | Descripción | Pros | Contras | Veredicto |
|---|---|---|---|---|
| **A. API REST oficial con Token** | `Authorization: Token <token>` sobre `/api/*` | Contrato documentado, estable, sin cookie jar ni CSRF, `/api/olt-list/` sin credenciales OLT | Requiere solicitar token a un Admin; `/api/onus/authorized/` devuelve 5,16 MB sin paginación; algunas lecturas usan WS | **Recomendada** |
| **B. Híbrida (Token + Sesión Django)** | Token para `/api/*` + sesión web solo para `POST /onu/list/authorized-columns-v2/` o `/system/logs/json/` | Permite paginación y búsqueda server-side rápida de ONUs (~2 KB vs 5,16 MB) | Acoplada a endpoints internos; requiere gestionar `sessionid`, `csrftoken` y `Referer` | **Recomendada para búsqueda paginada** |
| **C. Navegador headless** | Playwright contra la UI | Cubre cualquier pantalla sin analizar XHR | Pesado, frágil ante Cloudflare JSD o cambios HTML, alto consumo RAM | Solo respaldo excepcional |

### 7.3 Diseño de referencia (capas)

```text
app-externa/
├── src/
│   ├── domain/                 # DTOs limpios (Olt, Onu, DashboardStats) y puertos (AdminOltClient)
│   ├── integration/adminolt/
│   │   ├── http/               # Cliente HTTP, guarda HTTP 203/HTML, CookieJar, rate limiter
│   │   ├── auth/               # TokenAuth y SessionAuth (login/logout Django)
│   │   ├── ws/                 # Suscriptor wss://.../ws/<facility>?subscribe-broadcast
│   │   └── actions/            # Funciones tipadas de solo lectura (+ escrituras aisladas con guard)
│   ├── services/               # Caché con TTL (ej. 60 s dashboard, 5 min catálogos)
│   └── api/                    # Endpoints propios consumidos por el frontend de la app
└── tests/
    ├── fixtures/               # JSON reales anonimizados (sin PII ni passwords de OLT)
    └── contract/               # Pruebas de regresión (203, 403, HTML 404, applications/json)
```

### 7.4 Cliente mínimo funcional (referencia TypeScript)

```ts
// Credenciales y tokens SIEMPRE desde variables de entorno / secrets.
const BASE = process.env.ADMINOLT_BASE_URL!; // https://wave.adminolt.com

export class AdminOltError extends Error {
  constructor(public code: string, message: string, public status?: number) {
    super(message);
  }
}

async function parseSafeJson<T>(res: Response): Promise<T> {
  if (res.status === 203) {
    throw new AdminOltError('AUTH_INVALID_TOKEN', 'Token rechazado por AdminOLT (HTTP 203)', 203);
  }
  if (res.status === 401) {
    throw new AdminOltError('AUTH_REQUIRED', 'Credenciales no provistas', 401);
  }
  if (res.status === 403) {
    throw new AdminOltError('FORBIDDEN', 'Permisos insuficientes o fallo CSRF/Referer', 403);
  }
  const text = await res.text();
  if (!res.ok) {
    throw new AdminOltError('HTTP_ERROR', `Error HTTP ${res.status}`, res.status);
  }
  try {
    return JSON.parse(text) as T; // Tolerante a "applications/json" y "text/html" con JSON
  } catch {
    throw new AdminOltError('CONTRACT_ERROR', 'Respuesta HTML inesperada en lugar de JSON', res.status);
  }
}

// Modo A: API REST Oficial con Token
export async function apiGet<T>(path: string, token: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    headers: { Authorization: `Token ${token}`, Accept: 'application/json' },
  });
  return parseSafeJson<T>(res);
}

// Modo B: Sesión Django + DataTables paginado (solo lectura)
export class AdminOltSession {
  private cookies = new Map<string, string>();

  private absorb(res: Response) {
    for (const raw of res.headers.getSetCookie()) {
      const [pair] = raw.split(';');
      const i = pair.indexOf('=');
      if (i <= 0) continue;
      const k = pair.slice(0, i).trim();
      const v = pair.slice(i + 1).trim();
      if (!v || /max-age=0/i.test(raw)) this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
  }

  private cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async login(user: string, password: string) {
    const getRes = await fetch(`${BASE}/accounts/login/`, { redirect: 'manual' });
    this.absorb(getRes);
    const html = await getRes.text();
    const csrf = html.match(/name=["']csrfmiddlewaretoken["'][^>]*value=["']([^"']+)["']/i)?.[1] ?? '';

    const postRes = await fetch(`${BASE}/accounts/login/`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: this.cookieHeader(),
        Referer: `${BASE}/accounts/login/`,
        Origin: BASE,
      },
      body: new URLSearchParams({ csrfmiddlewaretoken: csrf, login: user, password, remember: 'on' }),
    });
    this.absorb(postRes);
    if (!this.cookies.has('sessionid')) {
      throw new AdminOltError('LOGIN_FAILED', 'No se obtuvo sessionid');
    }
    const permRes = await fetch(`${BASE}${postRes.headers.get('location') ?? '/profile/validation-permission/'}`, {
      redirect: 'manual',
      headers: { Cookie: this.cookieHeader() },
    });
    this.absorb(permRes);
  }

  async searchAuthorizedOnus(search: string, start = 0, length = 25) {
    const res = await fetch(`${BASE}/onu/list/authorized-columns-v2/`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Cookie: this.cookieHeader(),
        'X-CSRFToken': this.cookies.get('csrftoken') ?? '',
        Referer: `${BASE}/onu/list/authorized/`,
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: new URLSearchParams({
        draw: '1',
        start: String(start),
        length: String(length),
        'search[value]': search,
        'search[regex]': 'false',
      }),
    });
    if (res.status === 302) throw new AdminOltError('SESSION_EXPIRED', 'Sesión expirada', 302);
    return parseSafeJson<{ draw: string; recordsTotal: number; recordsFiltered: number; data: unknown[] }>(res);
  }
}
```

### 7.5 Operación

- **Caché y rate limiting:** cachear `/api/onu/get-onu-dashboard-stats/` (30–60 s) y catálogos (`/api/olt-list/`, `/api/zones/`, `/api/naps/`, `/api/onu-types/`) por 5–15 min. Evitar polling continuo de `/api/onus/authorized/` (~5,16 MB).
- **Protección de OLTs:** serializar o limitar por OLT las llamadas asíncronas (`facility` + WebSocket) que consultan hardware real.
- **Reintentos:** solo ante errores de red o HTTP `5xx` en operaciones de lectura **síncronas**; **nunca** reintentar en bucle un login fallido ni operaciones mutadoras.
- **Observabilidad:** registrar `endpoint`, `status`, `durationMs` y `bytes`; nunca registrar cabeceras `Authorization`, `Cookie`, `password` ni payloads con PII de abonados.

### 7.6 Cómo descubrir una operación nueva

1. Consultar primero la especificación oficial en `https://adminolt.com/system/api-doc/`.
2. Si no existe en `/api/*`, abrir la pantalla correspondiente en `wave.adminolt.com` con DevTools → Network.
3. Inspeccionar peticiones XHR/JSON (DataTables `GET`/`POST`) y mensajes WebSocket (`facility`).
4. Confirmar las cabeceras requeridas (`X-CSRFToken`, `Referer`) y verificar si la operación es de solo lectura antes de incorporarla al adaptador.

---

## 8. Hallazgos de seguridad

> Probados de forma no destructiva. No se intentó explotar ninguna vulnerabilidad.

| # | Severidad | Hallazgo | Evidencia verificada | Remediación sugerida |
|---|---|---|---|---|
| 1 | **Alta** | **Exposición de credenciales OLT en claro a operador NOC:** `GET /olt/list/json/` devuelve `username`, `password`, `host` y `ssh_port` sin enmascarar a un usuario sin privilegios admin | Auditoría de campos de `/olt/list/json/` (`username` len 22, `password` len 35, `looksMasked: false`) mientras `/settings/tokens/` devuelve `403` | Excluir o enmascarar `username`/`password` en el serializador JSON para roles no administradores (como ya hace `/api/olt-list/`) |
| 2 | **Media** | **Cookies de sesión sin flag `Secure`:** `sessionid`, `csrftoken` y `messages` carecen del atributo `Secure` | Cabeceras `Set-Cookie` en `POST /accounts/login/` | Habilitar `SESSION_COOKIE_SECURE = True` y `CSRF_COOKIE_SECURE = True` en Django |
| 3 | **Media** | **Ausencia de cabeceras `HSTS` y `CSP`** | Cabeceras HTTP de `/accounts/login/`, `/panel/` y `/api/*` | Configurar `Strict-Transport-Security` y `Content-Security-Policy` restrictiva |
| 4 | **Media** | **Volcado masivo de PII sin paginación ni límites:** un único `GET /api/onus/authorized/` entrega 5.614 registros con nombre, teléfono, dirección y coordenadas (~5,16 MB) | Respuesta de `GET /api/onus/authorized/?page=1&page_size=2` (5.157.500 bytes) | Implementar paginación obligatoria y minimizar campos PII según rol/alcance del token |
| 5 | **Baja** | **Token inválido devuelve HTTP `203` con `Content-Type: text/html`:** puede confundir a clientes HTTP que confían en `2xx` (`res.ok`) | `GET /api/olt-list/` con `Authorization: Token invalid_test_token` → `203` `{"message_status": "..."}` | Devolver HTTP `401 Unauthorized` con `Content-Type: application/json` estándar de DRF |
| 6 | **Baja** | **CORS permisivo (`Access-Control-Allow-Origin: *`) en `/api/*`:** permite lecturas desde cualquier origen web si existe sesión/autenticación aplicable | `GET` y `OPTIONS` en `/api/olt-list/` (`ACAO: *`, `ACAM: DELETE, GET, OPTIONS, PATCH, POST, PUT`) | Restringir orígenes permitidos o deshabilitar `SessionAuthentication` en endpoints `/api/*` con CORS abierto |
| 7 | **Baja** | **jQuery `1.7.2` en página de login** (librería obsoleta con vulnerabilidades conocidas en versiones antiguas) | Script `jquery1.7.2.min.<hash>.js` observado en `/accounts/login/` | Unificar con la versión moderna de jQuery usada en el panel interno |
| 8 | **Info** | **`Content-Type: applications/json`** (plural) en feeds internos | Observado en `/olt/list/json/` y `/system/list/onu-types/json/` | Corregir a `application/json` |
| 9 | **Info** | **Controles positivos verificados:** CSRF + `Referer` estrictos en `POST`, `POST` obligatorio en `/accounts/logout/`, `DEBUG=False` (`404` sin trazas), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, RBAC activo (`403` en vistas admin) | Pruebas de matriz CSRF, logout y rutas inexistentes | Mantener estos controles y extender la segregación de credenciales a `/olt/list/json/` |

---

## 9. Riesgos de integración y cumplimiento

- **Impacto físico en red GPON:** a diferencia de un ERP administrativo, las acciones de escritura en AdminOLT (`authorize`, `reboot`, `disable`, `restore`, `traffic-table`, `wifi-configuration`) modifican equipos reales en campo y pueden dejar sin servicio a decenas o miles de abonados. **Toda integración inicial debe ser estrictamente de solo lectura.**
- **Protección de datos personales (PII):** las vistas de ONUs contienen nombre completo, teléfono, dirección, coordenadas GPS, IP WAN y número de serie. Aplicar minimización de campos, nunca persistir volcados completos en claro y excluir PII de logs.
- **Credenciales de infraestructura:** dado que `/olt/list/json/` expone usuario y contraseña de las OLTs, el adaptador debe descartar esos campos en el parser y preferir `/api/olt-list/`.
- **Bot Management de Cloudflare:** aunque no bloqueó las pruebas desde Node.js, ráfagas anómalas o cambios de IP/User-Agent pueden activar reglas WAF o desafíos JS de Cloudflare. Respetar *rate limits* conservadores.
- **Términos de servicio y token dedicado:** solicitar al administrador de `wave` un API Token dedicado para la aplicación integradora (o una cuenta de servicio dedicada) y validar el uso permitido con el proveedor.

---

## 10. Recomendaciones priorizadas

1. **Solicitar un API Token oficial** al administrador del tenant `wave` en `/settings/tokens/` para consumir `/api/*` sin depender de sesiones web ni `CookieJar`.
2. **Construir un adaptador backend de solo lectura** (§7) usando `/api/onu/get-onu-dashboard-stats/` para KPIs, `/api/olt-list/` para OLTs y `/api/onus/authorized-by-sn/<sn>/` o DataTables paginado (`/onu/list/authorized-columns-v2/`) para búsquedas puntuales de ONUs (evitando descargar los 5,16 MB de `/api/onus/authorized/`).
3. **Reportar internamente el hallazgo #1 de seguridad** (`username`/`password` expuestos en `/olt/list/json/` al rol NOC) y las mejoras #2–#5 (flag `Secure` en cookies, HSTS/CSP, paginación y HTTP `401` estándar).
4. **Implementar guarda explícita contra HTTP `203` y respuestas HTML** en el cliente HTTP para evitar falsos positivos de éxito.
5. **Documentar y aprobar por escrito** cualquier futura acción de escritura (p. ej. reinicio o consulta de señal en tiempo real) antes de habilitarla en el adaptador.

---

## 11. Anexos

### A. Endpoints verificados en vivo (solo lectura)

| Método | Endpoint | Auth | Formato / Tamaño |
|---|---|---|---|
| `GET` | `/` | No | HTML pre-login (~243 KB) |
| `GET` / `POST` | `/accounts/login/` | No / CSRF | HTML / `302` login |
| `GET` / `POST` | `/accounts/logout/` | Sesión / +CSRF | `200` confirmación / `302` logout |
| `GET` | `/panel/` | Sesión | HTML dashboard (~191 KB) |
| `GET` | `/api/onu/get-onu-dashboard-stats/` | Token o Sesión | JSON (238 B) |
| `GET` | `/api/olt-list/` | Token o Sesión | JSON (15 OLTs, ~3,6 KB) |
| `GET` | `/api/zones/` | Token o Sesión | JSON (4 zonas, 171 B) |
| `GET` | `/api/naps/` | Token o Sesión | JSON (304 NAPs, ~18,1 KB) |
| `GET` | `/api/onu-types/` | Token o Sesión | JSON (10 modelos, ~1,5 KB) |
| `GET` | `/api/speedprofiles/download/` y `/upload/` | Token o Sesión | JSON (4 y 3 planes) |
| `GET` | `/api/list-maps/` | Token o Sesión | JSON (2 mapas, 218 B) |
| `GET` | `/api/onus/authorized/` | Token o Sesión | JSON (**5.614 ONUs, ~5,16 MB**, sin paginar) |
| `GET` | `/api/onus/authorized-by-sn/<sn>/` | Token o Sesión | JSON (`200` incluso si no existe) |
| `GET` | `/api/vlans/<olt_id>/` | Token o Sesión | JSON `{"facility":"<uuid>"}` (WS) |
| `GET` | `/api/olt/line-profiles/<olt_id>/` | Token o Sesión | JSON `{"id","line_profiles"}` |
| `GET` | `/olt/list/json/` | Sesión | `applications/json` (15 OLTs, ~35,8 KB) |
| `POST` | `/onu/list/authorized-columns-v2/` | Sesión + CSRF + Referer | JSON DataTables (paginado, 5.621 total) |
| `GET` | `/alarms/dashboard/json/` | Sesión | JSON DataTables (`0` filas) |
| `GET` | `/system/list/onu-types/json/` | Sesión | `applications/json` DataTables (`10` filas) |
| `GET` | `/system/logs/json/` | Sesión | JSON DataTables (`11.093` filas) |

### B. Payloads de referencia

**Login web (`POST /accounts/login/`):**

```http
POST /accounts/login/ HTTP/1.1
Content-Type: application/x-www-form-urlencoded
Referer: https://wave.adminolt.com/accounts/login/
Origin: https://wave.adminolt.com
Cookie: csrftoken=<CSR_TOKEN>

csrfmiddlewaretoken=<CSR_TOKEN_HTML>&login=<USUARIO>&password=<CLAVE>&remember=on
```

**Búsqueda paginada de ONUs (`POST /onu/list/authorized-columns-v2/`):**

```http
POST /onu/list/authorized-columns-v2/ HTTP/1.1
Content-Type: application/x-www-form-urlencoded; charset=UTF-8
X-Requested-With: XMLHttpRequest
X-CSRFToken: <COOKIE_CSR_TOKEN>
Referer: https://wave.adminolt.com/onu/list/authorized/
Cookie: sessionid=<SESSION_ID>; csrftoken=<COOKIE_CSR_TOKEN>

draw=1&start=0&length=25&search[value]=<TERMINO>&search[regex]=false
```

### C. Resultados de pruebas (resumen)

| Prueba | Resultado observado |
|---|---|
| `GET /panel/` y `/olt/list/json/` sin sesión | `302` → `/accounts/login/?next=...` |
| `GET /api/olt-list/` sin auth | `401` JSON `{"detail":"Las credenciales..."}` |
| `GET /api/olt-list/` con `Authorization: Token` inválido | `203` `text/html` `{"message_status":"El token enviado no es valido"}` |
| `OPTIONS /api/olt-list/` | `200` con `Access-Control-Allow-Origin: *` |
| Login completo desde Node.js (`fetch` + cookie jar) | `302` → `/profile/validation-permission/` → `/panel/` (`200`) |
| Reutilización de `sessionid` sin `csrftoken` en `GET /olt/list/json/` | `200` JSON (15 OLTs) |
| Sesión web contra endpoints `/api/*` | `200` JSON en los 11 endpoints probados |
| `POST /onu/list/authorized-columns-v2/` con CSRF + `Referer` | `200` JSON paginado (`recordsTotal: 5621`) |
| `POST /onu/list/authorized-columns-v2/` sin `X-CSRFToken` | `403 Forbidden` (HTML) |
| `POST /onu/list/authorized-columns-v2/` con `X-CSRFToken` inválido | `403 Forbidden` (HTML) |
| `POST /onu/list/authorized-columns-v2/` sin `Referer` | `403 Forbidden` (HTML) |
| `GET /settings/tokens/` y `/company/staff/` con cuenta NOC | `403` `Permisos requeridos | AdminOLT` |
| `GET /accounts/logout/` | `200` pantalla de confirmación (sesión sigue activa) |
| `POST /accounts/logout/` con CSRF + `Referer` | `302` → `/accounts/login/` (sesión invalidada) |
| Ruta inexistente (`/nonexistent-404-check/`, `/api/...`) | `404` HTML personalizado (`Pagina no encontrada | AdminOLT`) |

### D. Glosario

- **DRF (Django REST Framework):** framework sobre Django que sirve `/api/*` con soporte de `TokenAuthentication` y `SessionAuthentication`.
- **`facility`:** UUID devuelto por endpoints asíncronos para suscribirse al canal WebSocket del resultado Celery.
- **`ws4redis`:** librería WebSocket sobre Redis usada en AdminOLT (`wss://.../ws/<facility>?subscribe-broadcast`).
- **Tenant / `schema_name`:** instancia lógica aislada del operador (`wave`).
- **DataTables Server-Side:** protocolo `draw`/`start`/`length`/`search[value]` usado por las tablas internas del panel.

---

*Fin del informe.*
