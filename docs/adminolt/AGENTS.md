# AGENTS.md — Integración con AdminOLT (`wave.adminolt.com`)

Este documento define las reglas, contratos técnicos y convenciones para integrar aplicaciones externas (como **Registro-noc**) con la instancia **AdminOLT** del tenant **`wave`** (`https://wave.adminolt.com`). A diferencia de otros sistemas sin API, AdminOLT ofrece una **API REST oficial v1.0.0** (`/api/*`) complementada por endpoints internos de DataTables y WebSockets Celery.

Documento de referencia obligatorio: [`INFORME-AdminOLT.md`](./INFORME-AdminOLT.md).

---

## 1. Reglas no negociables

1. **Solo lectura por defecto.** Ninguna acción que modifique OLTs, ONUs, puertos CATV/HTTP, perfiles de velocidad, Wi-Fi TR069, zonas o configuración (`authorize`, `reboot`, `disable`, `enable`, `restore`, `delete`, `update`, `traffic-table`) se ejecuta sin autorización explícita y por escrito, con _dry-run_ y plan de contingencia.
2. **Cero secretos en el repositorio.** API Tokens (`Authorization: Token ...`), usuario/contraseña de sesión web y credenciales de OLTs se leen exclusivamente desde variables de entorno o _secret manager_ (`.dev.vars`, Cloudflare Secrets, `api/config.local.php`). Nunca en código, tests, fixtures, capturas ni documentación.
3. **No eludir controles.** No intentar evadir Cloudflare Bot Management, permisos RBAC (`403 Permisos requeridos`), CSRF ni 2FA. Si el token o la cuenta de servicio carece de permisos (p. ej. `/settings/tokens/`), se reporta al administrador.
4. **No aprovechar hallazgos de seguridad.** El hecho de que `GET /olt/list/json/` devuelva `username` y `password` de las OLTs en claro no autoriza a leerlos, almacenarlos ni usarlos. Descartar esos campos de inmediato en el adaptador y preferir `GET /api/olt-list/`.
5. **Protección de datos personales (PII):** las respuestas de ONUs exponen `name`, `phone`, `address`, `longitude`, `latitude`, `sn` y `wan_ip_onu`. Aplicar minimización, no registrar PII en logs, no persistir volcados completos de `/api/onus/authorized/` en claro y definir retención.
6. **Credenciales dedicadas:** usar un **API Token oficial** de servicio (solicitado a un Admin en `/settings/tokens/`) o, en su defecto, una cuenta de servicio dedicada con el rol mínimo necesario. Nunca usar credenciales personales en producción.
7. **Respetar las OLTs y el SaaS:** las operaciones asíncronas (`facility` + WebSocket) ejecutan tareas Celery que interrogan hardware GPON real. Aplicar _rate limiting_, caché con TTL y serialización por OLT.
8. **Autorización previa** para cambios que afecten a 2+ archivos, dependencias, esquema de datos o cualquier operación de escritura.

---

## 2. Hechos del sistema (verificados)

| Elemento | Valor |
|---|---|
| Base URL | `https://wave.adminolt.com` (configurable por tenant/subdominio) |
| Tenant (`schema_name`) | `wave` |
| Backend | Python / Django + `django-allauth` + Django REST Framework + Celery |
| API REST oficial | `https://wave.adminolt.com/api/*` (docs OpenAPI v1.0.0 en `https://adminolt.com/system/api-doc/`) |
| Autenticación oficial | Cabecera `Authorization: Token <token>` (también acepta sesión Django) |
| Cookies de sesión web | `sessionid` (`HttpOnly`, `SameSite=Lax`, 14 días) y `csrftoken` (`SameSite=Lax`) — **sin flag `Secure`** |
| Reglas `POST` internos | Exigen cookie `csrftoken`, cabecera `X-CSRFToken` **y** `Referer` del mismo origen HTTPS |
| Tiempo real / Asíncrono | WebSockets `ws4redis` (`wss://wave.adminolt.com/ws/<facility>?subscribe-broadcast`) y Django Channels |
| Trampa crítica (`203`) | Token inválido en `/api/*` devuelve **HTTP `203`** (`text/html`) con JSON `{"message_status": "..."}` (`res.ok === true` en `fetch`) |
| Paginación `/api/onus/authorized/` | **No paginada** (ignora `?page`/`?page_size`): devuelve 5.614 ONUs (~5,16 MB) de una vez |
| Paginación DataTables | `POST /onu/list/authorized-columns-v2/` sí pagina y filtra en servidor (`start`, `length`, `search[value]`) |
| MIME atípico | `/olt/list/json/` y `/system/list/onu-types/json/` responden `Content-Type: applications/json` |

> El detalle completo de pruebas, cabeceras y hallazgos está en [`INFORME-AdminOLT.md`](./INFORME-AdminOLT.md).

---

## 3. Secuencia canónica de autenticación y sesión

### Modo A — API Token oficial (recomendado)

```text
Toda petición a /api/*:
  Authorization: Token <ADMINOLT_API_TOKEN>
  Accept: application/json
```

- Validar explícitamente `res.status === 200` (nunca confiar solo en `res.ok`, ya que HTTP `203` indica token inválido).

### Modo B — Sesión web Django (para DataTables paginado o si aún no hay Token)

```text
1. GET  /accounts/login/                  -> obtiene csrftoken (cookie + input oculto)
2. POST /accounts/login/                  -> 302 /profile/validation-permission/ + sessionid + csrftoken rotado
     (enviar csrfmiddlewaretoken, login, password, remember=on + Referer + Origin)
3. GET  /profile/validation-permission/   -> 302 /panel/
4. GET  /api/* o /olt/list/json/          -> requiere sessionid
5. POST /onu/list/authorized-columns-v2/  -> requiere sessionid + csrftoken + X-CSRFToken + Referer
6. (logout) GET /accounts/logout/         -> obtiene csrfmiddlewaretoken de confirmación (NO cierra sesión)
            POST /accounts/logout/        -> 302 /accounts/login/ (invalida sessionid)
```

### Modo C — Flujo asíncrono Celery + WebSocket

```text
1. GET /api/<endpoint-asincrono>/   -> 200 {"facility": "<uuid>"}
2. Abrir WSS: wss://wave.adminolt.com/ws/<facility>?subscribe-broadcast
3. Esperar mensaje JSON con status === "DONE" (timeout explícito, ej. 30 s)
```

Reglas operativas de sesión:

- **Un `CookieJar` por instancia/sesión** en memoria; nunca persistir cookies en claro en disco o KV sin cifrado.
- **Nunca reintentar automáticamente un login fallido** con contraseña (evitar bloqueos de cuenta o alertas de seguridad / Cloudflare).
- **Relogin único proactivo** ante redirección `302` hacia `/accounts/login/` en una operación de lectura (si falla, abortar y alertar).
- **Throttling por OLT:** nunca disparar consultas asíncronas simultáneas contra la misma OLT.

---

## 4. Cómo invocar una operación

### Lectura síncrona (API oficial)

```ts
const stats = await adminOlt.getDashboardStats(); // GET /api/onu/get-onu-dashboard-stats/
const olts = await adminOlt.listOlts();           // GET /api/olt-list/
const onu = await adminOlt.findOnuBySn(sn);       // GET /api/onus/authorized-by-sn/<sn>/
```

### Búsqueda paginada (DataTables server-side)

```ts
// Evitar descargar 5,16 MB de /api/onus/authorized/ en búsquedas interactivas:
const page = await adminOltSession.searchAuthorizedOnus({
  search: snOrName,
  start: 0,
  length: 25,
}); // POST /onu/list/authorized-columns-v2/
```

Checklist para incorporar una nueva operación:

- [ ] Verificar primero si existe en la API oficial (`https://adminolt.com/system/api-doc/`).
- [ ] Si es interna, capturarla en DevTools (`Network` → XHR/WS) y anotar método, cabeceras (`X-CSRFToken`, `Referer`) y forma del payload.
- [ ] Definir DTO de entrada y salida (`unknown` + _type guards_, prohibido `any`).
- [ ] Descartar explícitamente campos sensibles no autorizados (p. ej. `username`/`password` de OLTs) o PII innecesaria.
- [ ] Añadir fixture anonimizada y prueba de contrato (incluyendo HTTP `203`, `403` y HTML inesperado).
- [ ] Registrar en el catálogo (§8) y confirmar que es de solo lectura (`R`) o cuenta con aprobación escrita (`W`).

---

## 5. Convenciones de código

- **TypeScript `strict`** (o JSDoc + validación estricta en runtime en JS/PHP); `any` prohibido.
- Capas: `domain` (DTOs/puertos) → `integration/adminolt` (HTTP, auth, WS, acciones, sanitización) → `services` (caché/casos de uso) → `api` (endpoints propios).
- **Puerto/adaptador:** los módulos consumidores dependen de la interfaz `AdminOltClient`, nunca directamente de `fetch` ni de los esquemas crudos de AdminOLT.
- **Taxonomía de errores:**
  - `AdminOltAuthError`: HTTP `401`, HTTP `203` (`message_status`), fallo de login o redirección `302` a `/accounts/login/`.
  - `AdminOltPermissionError`: HTTP `403` con título `Permisos requeridos | AdminOLT`.
  - `AdminOltCsrfError`: HTTP `403` `403 Forbidden` por falta de `X-CSRFToken` o `Referer`.
  - `AdminOltBusinessError`: HTTP `200` con `data[0].error` (p. ej. ONU inexistente en `authorized-by-sn`).
  - `AdminOltContractError`: respuesta HTML inesperada donde se espera JSON (ej. `404` HTML de 116 KB o cambio de versión).
  - `AdminOltAsyncTimeoutError`: el WebSocket de `facility` no entrega `DONE` dentro del timeout.
- **Saneamiento estricto:**
  - Parsear JSON manualmente sobre `res.text()` para tolerar `Content-Type: applications/json` y detectar HTML.
  - Descartar cualquier campo HTML embebido (`olt`, `actions`, `image` HTML) o sanear/escapar siempre en UI (`escapeHtml()`).
  - Nunca propagar `username`, `password`, `ssh_port` de `/olt/list/json/` hacia DTOs o respuestas de API propia.
- **Timeouts y logs:** timeout explícito por petición (`<= 15 s` HTTP, `<= 30 s` WS); logs estructurados solo con `{ action, status, ok, count, bytes, durationMs }`.

---

## 6. Estructura sugerida del repositorio

```text
├── src/
│   ├── domain/
│   │   ├── models/            # OltSummary, OnuSummary, DashboardStats, Zone, Nap
│   │   └── ports/             # AdminOltClient
│   ├── integration/adminolt/
│   │   ├── http/              # HttpClient, guarda HTTP 203/HTML, CookieJar, rateLimit
│   │   ├── auth/              # TokenAuth, SessionAuth (login/logout Django)
│   │   ├── ws/                # WsFacilitySubscriber (ws4redis / Channels)
│   │   └── actions/           # Funciones tipadas de solo lectura
│   ├── services/              # Caché TTL (dashboard 60 s, catálogos 10 min)
│   ├── api/                   # Endpoints propios expuestos a la app
│   └── config/                # Validación de variables ADMINOLT_*
├── tests/
│   ├── fixtures/              # Respuestas JSON reales anonimizadas
│   ├── contract/              # Cobertura de 203, 401, 403 CSRF/RBAC, 404 HTML, MIME typo
│   └── integration/           # Solo lectura contra entorno real, opt-in (ADMINOLT_LIVE=1)
├── .env.example
└── AGENTS.md
```

---

## 7. Configuración

```dotenv
ADMINOLT_BASE_URL=https://wave.adminolt.com
ADMINOLT_AUTH_MODE=token          # token | session
ADMINOLT_API_TOKEN=
ADMINOLT_USER=
ADMINOLT_PASSWORD=
ADMINOLT_ALLOW_WRITE=false        # Mantener en false salvo autorización explícita
ADMINOLT_REQUEST_TIMEOUT_MS=15000
ADMINOLT_WS_TIMEOUT_MS=30000
ADMINOLT_CACHE_TTL_SECONDS=60
ADMINOLT_RATE_LIMIT_PER_MINUTE=30
```

- Validar todas las variables al arrancar (fallar rápido si falta el token en modo `token` o usuario/clave en modo `session`).
- `.env` y `.dev.vars` siempre en `.gitignore`; secretos de producción en Cloudflare Secrets / gestor de secretos.

---

## 8. Catálogo de endpoints y acciones

### A. Endpoints verificados en vivo (`wave.adminolt.com`)

| Endpoint | Método | Auth | Tipo | Uso y notas |
|---|---|---|---|---|
| `/accounts/login/` | `GET`/`POST` | Pública + CSRF | R/W | Emite `sessionid` + `csrftoken` |
| `/profile/validation-permission/` | `GET` | Sesión | R | Redirección intermedia post-login hacia `/panel/` |
| `/accounts/logout/` | `POST` | Sesión + CSRF | W | Cierre de sesión (`GET` solo muestra formulario) |
| `/api/onu/get-onu-dashboard-stats/` | `GET` | Token / Sesión | R | KPIs del dashboard (`schema_name`, totales, online/offline) |
| `/api/olt-list/` | `GET` | Token / Sesión | R | 15 OLTs sin credenciales (`id, name, host, plan, hw, sw`) |
| `/api/zones/` | `GET` | Token / Sesión | R | 4 zonas (`id, name, description`). Soporta `POST` (W) |
| `/api/naps/` | `GET` | Token / Sesión | R | 304 NAPs (`id, odb_splitter`) |
| `/api/onu-types/` | `GET` | Token / Sesión | R | 10 modelos ONU (`id, onu_type, capability_type, image`) |
| `/api/speedprofiles/download/` | `GET` | Token / Sesión | R | 4 planes de bajada |
| `/api/speedprofiles/upload/` | `GET` | Token / Sesión | R | 3 planes de subida |
| `/api/list-maps/` | `GET` | Token / Sesión | R | Mapas FTTx configurados (`{"1": ..., "2": ...}`) |
| `/api/onus/authorized/` | `GET` | Token / Sesión | R | **Precaución:** 5.614 ONUs (~5,16 MB) sin paginación |
| `/api/onus/authorized-by-sn/<sn>/` | `GET` | Token / Sesión | R | Consulta puntual; si no existe devuelve HTTP `200` con `error` |
| `/api/vlans/<olt_id>/` | `GET` | Token / Sesión | R | Asíncrono: devuelve `{"facility":"<uuid>"}` (requiere WS) |
| `/api/olt/line-profiles/<olt_id>/` | `GET` | Token / Sesión | R | Perfiles de línea de una OLT |
| `/api/olt/get-info-panel-2/` | `GET` | Token / Sesión | R | Asíncrono (`facility`): métricas de panel de OLTs |
| `/olt/list/json/` | `GET` | Sesión | R | MIME `applications/json`. **Descartar `username`/`password`/`olt`/`actions`** |
| `/onu/list/authorized-columns-v2/` | `POST` | Sesión + CSRF + Referer | R | DataTables paginado y buscable (`5.621` registros totales) |
| `/alarms/dashboard/json/` | `GET` | Sesión | R | DataTables alarmas (`0` filas) |
| `/system/list/onu-types/json/` | `GET` | Sesión | R | DataTables modelos ONU (`applications/json`, `10` filas) |
| `/system/logs/json/` | `GET` | Sesión | R | DataTables auditoría (`11.093` filas) |

### B. Superficie adicional documentada en API oficial (`adminolt.com/system/api-doc/`)

> **Advertencia:** las operaciones `W` actúan sobre equipos GPON reales. Prohibido habilitarlas sin autorización escrita y `ADMINOLT_ALLOW_WRITE=true`.

- **Lecturas adicionales (R):** `GET /api/onu/unauthorized/` *(WS)*, `GET /api/onu/olt-rx-signal/<id_onu>/` *(WS)*, `GET /api/info-onu-authorized/run-status-onu/<id_onu>/` *(WS)*, `GET /api/onu/per-date-api/`, `GET /api/onu/get-info-panel/` *(WS)*, `GET /api/onu/get-info-unauthorized-panel/` *(WS)*, `GET /api/onu/get-bad-signal/` *(WS)*, `GET /api/map/<id_map>/`, `GET /api/list-markers/<id_map>/`, `GET /api/list-cables/<id_map>/`, `GET /api/list-shapes/<id_map>/`, `GET /api/list-polygons/<id_map>/`.
- **Escrituras restringidas (W — prohibidas por defecto):** `POST /api/onu/authorize/`, `reboot/<id>`, `enable/<id>`, `disable/<id>`, `restore/<id>`, `enable-catv/`, `disable-catv/`, `enable-http/`, `disable-http/`, `create/wan-ip/<id>/`, `enable-internet-catv/`, `disable-internet-catv/`, `update-onu-adminolt/<sn>/`, `speed-profile/update-by-sn/<sn>/`, `GET /api/onu/delete/` *(WS)*, `POST/PUT/DELETE /api/zones/...`, `PUT /api/traffic-table/<olt_id>/<speed_profile_id>/`, `POST /api/tr069/wifi/<sn>/`, `POST /api/tr069/wifi-configuration/<sn>/`.

---

## 9. Pruebas

- **Unitarias:** parsers, DTOs y saneamiento de campos usando fixtures reales anonimizadas (sin PII, sin IPs ni seriales reales, sin credenciales OLT).
- **Contrato:** verificar manejo obligatorio de HTTP `203` como error de token, HTTP `401`, HTTP `403` (CSRF vs `Permisos requeridos`), HTTP `404` HTML de 116 KB, HTTP `200` con `error` en `authorized-by-sn`, y MIME `applications/json`.
- **Integración (live):** ejecutada manualmente (`ADMINOLT_LIVE=1`), **estrictamente de solo lectura** (p. ej. `/api/onu/get-onu-dashboard-stats/` y `/api/olt-list/`), con cuenta o token de servicio.
- **Prohibido en CI:** credenciales reales, tokens reales, pruebas de escritura y ráfagas concurrentes contra OLTs.

---

## 10. Seguridad

- No exponer `ADMINOLT_API_TOKEN` ni cookies de sesión en código cliente del navegador (aunque `/api/*` envíe `Access-Control-Allow-Origin: *`, el secreto debe permanecer exclusivamente en servidor).
- No registrar cabeceras `Authorization`, `Cookie`, `X-CSRFToken`, contraseñas ni respuestas con PII en logs o sistemas de telemetría.
- Aplicar _allowlist_ explícita de rutas permitidas en el adaptador.
- Si se usa `/olt/list/json/` en algún flujo interno, filtrar los campos en el servidor inmediatamente después de `JSON.parse` para no retener ni propagar `username` ni `password`.
- No cachear en disco sin cifrado datos de `/api/onus/authorized/`.

---

## 11. Verificación antes de cerrar un cambio

Ejecutar las validaciones nativas del proyecto donde se integre el adaptador (por ejemplo en `Registro-noc`: `npm test`, `.\node_modules\.bin\cf.cmd build`, chequeo de sintaxis PHP según aplique), además de:

- [ ] Requisito original cubierto 1:1 en modo solo lectura.
- [ ] Consumidores del código cambiado localizados y verificados.
- [ ] Cero secretos, tokens, cookies, contraseñas de OLT ni PII en los archivos modificados.
- [ ] Pruebas unitarias y de contrato en verde (cubriendo HTTP `203` y respuestas HTML).

Reportar siempre qué comando se ejecutó y cuál fue el resultado observado. *(Nota del proyecto `Registro-noc`: omitir todos los comandos de Git salvo solicitud explícita del usuario.)*

---

## 12. Errores conocidos y cómo interpretarlos

| Síntoma | Causa probable | Acción recomendada |
|---|---|---|
| HTTP `203` con `text/html` y `{"message_status": "El token enviado no es valido"}` | Token inválido o revocado en `/api/*` | Tratar `status === 203` como `AdminOltAuthError` (no confiar en `res.ok`) |
| HTTP `401` `{"detail":"Las credenciales de autenticación no se proveyeron."}` | Falta cabecera `Authorization: Token` o `sessionid` | Verificar inyección de credenciales / relogin |
| HTTP `403` HTML `403 Forbidden` en `POST` | Falta `X-CSRFToken`, cookie `csrftoken` o cabecera `Referer` HTTPS | Enviar los tres elementos desde el `CookieJar` |
| HTTP `403` HTML `Permisos requeridos | AdminOLT` | El usuario no tiene rol administrador (ej. `/settings/tokens/`) | Reportar limitación de permisos; no reintentar |
| HTTP `200` `{"data":[{"error":"La ONU - ..., no existe..."}]}` | Serial no registrado en `/api/onus/authorized-by-sn/<sn>/` | Mapear a resultado `not_found` o `AdminOltBusinessError` |
| HTTP `404` HTML ~116 KB (`Pagina no encontrada | AdminOLT`) | Ruta mal escrita o parámetro faltante en `/api/*` | Lanzar `AdminOltContractError` sin intentar `JSON.parse` |
| HTTP `302` hacia `/accounts/login/?next=...` | `sessionid` expirado o invalidado | Ejecutar un único relogin y reintentar la lectura |
| `Content-Type: applications/json` en `/olt/list/json/` | Typo del backend en cabecera MIME | Parsear desde `res.text()` sin exigir `application/json` |
| `"Websocket connection is broken!"` o timeout en `facility` | Caída de WS o OLT sin respuesta | Timeout acotado + reconexión WS con backoff |
| Descarga de ~5,16 MB lenta o truncada en Worker | Uso de `/api/onus/authorized/` sin paginación | Usar `POST /onu/list/authorized-columns-v2/` o `/api/onus/authorized-by-sn/<sn>/` |

---

## 13. Glosario

- **`facility`:** UUID devuelto por endpoints asíncronos de AdminOLT para escuchar el progreso en `wss://.../ws/<facility>?subscribe-broadcast`.
- **`ws4redis`:** bus WebSocket sobre Redis usado por tareas Celery clásicas de AdminOLT.
- **Channels:** Django Channels, usado en vistas v2 como `/olt/list-v2/refresh/`.
- **`schema_name`:** identificador del tenant aislado en AdminOLT (aquí `wave`).
- **ONU / OLT / NAP:** equipos terminales ópticos, cabeceras GPON y cajas de distribución FTTx gestionados en la plataforma.

---

## 14. Notas de integración con `Registro-noc`

Si se integra AdminOLT en `Registro-noc` (Cloudflare Workers en `worker/` y/o backend PHP en `api/`):

1. **KPIs de red:** consumir `GET /api/onu/get-onu-dashboard-stats/` con caché en memoria de 45–60 s (payload de ~238 B).
2. **Catálogo de OLTs:** consumir `GET /api/olt-list/` (15 OLTs, ~3,6 KB, libre de credenciales); evitar `/olt/list/json/` por exponer `username`/`password`.
3. **Búsqueda de ONU por serial (enlace directo desde Tickets/NOC):** usar `GET /api/onus/authorized-by-sn/<sn>/` (cuando se disponga de API Token o sesión) o `POST /onu/list/authorized-columns-v2/` con `length=20` y `search[value]`. **No** descargar `/api/onus/authorized/` (~5,16 MB) dentro de un Worker por petición de usuario para no exceder límites de CPU/memoria ni latencia.
4. **Secretos:** declarar `ADMINOLT_BASE_URL`, `ADMINOLT_API_TOKEN` (o credenciales de servicio) únicamente en `.dev.vars` / Cloudflare Secrets y `api/config.local.php` (ignorados por Git).

---

## 15. TODO / próximos pasos

- [ ] Solicitar al administrador de `wave` un **API Token oficial** dedicado en `/settings/tokens/` para la integración de `Registro-noc`.
- [ ] Reportar internamente la exposición de `username`/`password` en `GET /olt/list/json/` para el rol NOC.
- [ ] Implementar el cliente `adminOltClient` en modo **solo lectura** con guarda contra HTTP `203` y caché con TTL.
- [ ] Crear suite de pruebas unitarias y de contrato con fixtures anonimizadas.
- [ ] Definir qué vistas o métricas de AdminOLT (KPIs de ONUs, búsqueda por SN, alarmas) se expondrán en `Registro-noc` antes de escribir código de producción.
