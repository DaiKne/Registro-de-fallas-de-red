# Guía de Despliegue en Cloudflare (Plan Gratuito)

Esta guía explica paso a paso cómo publicar **Registro-NOC** en una cuenta gratuita de **Cloudflare** usando **Workers + D1 (SQLite) + Static Assets**, sin alterar el entorno local de XAMPP/PHP.

> [!NOTE]
> En Windows PowerShell, ejecuta los binarios `.cmd` (`.\node_modules\.bin\cf.cmd` o `cf.cmd`) para evitar bloqueos por la política de ejecución de scripts `.ps1`.

---

## Requisitos previos

- Node.js `>= 22.18` instalado (validado con `v26.13.1`).
- Dependencias locales instaladas (`npm.cmd install`).
- Cuenta gratuita de Cloudflare (`https://dash.cloudflare.com`).

---

## 1. Iniciar sesión en Cloudflare

```powershell
.\node_modules\.bin\cf.cmd auth login
.\node_modules\.bin\cf.cmd auth whoami
```

Esto abrirá el navegador para autorizar el CLI `cf` y mostrará tu cuenta y correo activos.

---

## 2. Crear la base de datos D1 en Cloudflare

```powershell
.\node_modules\.bin\cf.cmd d1 create --name registro-noc-db
```

El comando devolverá un identificador `uuid` de la base de datos. Si deseas enlazar explícitamente el ID en [cloudflare.config.ts](file:///c:/xampp/htdocs/Registro-noc/cloudflare.config.ts), agrégalo dentro de `bindings.d1({ name: 'registro-noc-db', id: '<DATABASE_UUID>' })`.

---

## 3. Aplicar migraciones en producción (esquema + catálogos iniciales)

Aplica [migrations/0001_initial_schema.sql](file:///c:/xampp/htdocs/Registro-noc/migrations/0001_initial_schema.sql) y [migrations/0002_seed_catalogs.sql](file:///c:/xampp/htdocs/Registro-noc/migrations/0002_seed_catalogs.sql) sobre la base de datos remota (usando el `<DATABASE_UUID>` o nombre creado):

```powershell
.\node_modules\.bin\cf.cmd d1 migrations apply <DATABASE_UUID> --dir ./migrations
```

Esto crea las 5 tablas en D1 (`analistas`, `equipo_hub_olt`, `tipos_de_fallas`, `registros`, `correlativo_secuencia`) y carga los 14 analistas, 8 tipos de falla y 50 equipos HUB/OLT.

Los **Cierres de jornada** se guardan automáticamente como un archivo JSON estructurado (`cierres_jornada.json`) en **Cloudflare KV** (`CIERRES_KV`) en lugar de una tabla de base de datos, y pueden descargarse en **CSV** o **JSON** desde la pestaña **Exportar datos** (o vía `GET /api/cierres/export`).

---

## 4. (Opcional) Importar datos históricos desde MySQL / XAMPP

Si ya tienes incidencias en `database/registros_noc.sql` (o un volcado reciente de phpMyAdmin) y quieres llevarlas a D1:

1. Convierte el volcado MySQL a SQL compatible con D1:

```powershell
node scripts/export-mysql-dump-to-d1.mjs database/registros_noc.sql .cloudflare/import-history.sql
```

2. Verifica primero localmente sobre una base de datos simulada o ejecuta en D1 remoto dividiendo si el archivo supera el tamaño máximo de lote permitido por el API de D1. Puedes ejecutar consultas puntuales con:

```powershell
.\node_modules\.bin\cf.cmd d1 query <DATABASE_UUID> --sql "SELECT COUNT(*) AS total FROM registros"
```

---

## 5. Probar localmente antes de publicar

1. Aplica migraciones en la base D1 local (usa el ID local configurado en [cloudflare.config.ts](file:///c:/xampp/htdocs/Registro-noc/cloudflare.config.ts) para modo `development`):

```powershell
.\node_modules\.bin\cf.cmd d1 migrations apply 11111111-1111-4111-8111-111111111111 --dir ./migrations --local
```

2. Inicia el servidor local de Cloudflare Workers + Vite:

```powershell
.\node_modules\.bin\cf.cmd dev
```

3. Verifica en el navegador:
   - `/` (interfaz principal carga correctamente sin errores en consola)
   - `/api/health` (`ok: true`, `database: "connected"`)
   - `/api/noc/ordenes` (órdenes técnicas de SaePlus para la sección **NOC**, una vez configurados los secretos locales)
   - `/api/adminolt/status` (estado en vivo de OLTs y ONUs HUB para la sección **AdminOLT**, una vez configurados los secretos locales)
   - Crear un reporte de prueba, editar un catálogo en **Gestión** y guardar un **Cierre de jornada**.

### Secretos de SaePlus (Sección NOC)

La sección **NOC** consulta en solo lectura las órdenes de **Operaciones / Órdenes Técnicas / Asignar/Imprimir Orden** desde el servidor mediante `SAE_USER` y `SAE_PASSWORD` (nunca en el navegador ni en el repositorio):

1. **En desarrollo local (`cf dev`)**: crea un archivo `.dev.vars` (ignorado por Git) en la raíz del proyecto:

```dotenv
SAE_USER=<USUARIO_SAEPLUS>
SAE_PASSWORD=<CONTRASENA_SAEPLUS>
```

2. **En producción (Cloudflare Workers)**: registra los secretos antes o durante el despliegue (`cf` usa Wrangler para secretos individuales):

```powershell
npx wrangler secret put SAE_USER --name registro-noc
npx wrangler secret put SAE_PASSWORD --name registro-noc
```

3. **En XAMPP / PHP (`api/`)**: define `sae_user` y `sae_password` dentro de `api/config.local.php` (o mediante variables de entorno `SAE_USER` / `SAE_PASSWORD`).

### Secretos de AdminOLT (Sección AdminOLT)

La sección **AdminOLT** consulta en solo lectura el estado de OLTs y ONUs HUB mediante `/api/adminolt/status` usando `ADMINOLT_USER` y `ADMINOLT_PASSWORD` en el servidor (nunca en el navegador ni en el repositorio):

1. **Aplica la migración `0004_push_adminolt_state.sql`** en D1 (local y remoto) para el estado persistido de alertas Push de AdminOLT:

```powershell
.\node_modules\.bin\cf.cmd d1 migrations apply <DATABASE_UUID> --dir ./migrations
```

2. **En desarrollo local (`cf dev`)**: agrega las variables en `.dev.vars` (ignorado por Git):

```dotenv
ADMINOLT_USER=<USUARIO_ADMINOLT>
ADMINOLT_PASSWORD=<CONTRASENA_ADMINOLT>
```

3. **En producción (Cloudflare Workers)**: registra los secretos con Wrangler:

```powershell
npx wrangler secret put ADMINOLT_USER --name registro-noc
npx wrangler secret put ADMINOLT_PASSWORD --name registro-noc
```

4. **En XAMPP / PHP (`api/`)**: define `adminolt_user` y `adminolt_password` dentro de `api/config.local.php` (o mediante variables de entorno `ADMINOLT_USER` / `ADMINOLT_PASSWORD`).

### Notificaciones Push (Web Push / VAPID)

Las notificaciones en tiempo real de nuevas incidencias NOC y órdenes técnicas de SaePlus pueden enviarse también como **notificaciones Push** (incluso con la pestaña cerrada en navegadores compatibles) mediante Service Worker (`sw.js`) + VAPID + cifrado RFC 8291:

1. **Aplica la migración `0003_push_subscriptions.sql`** en D1 (local y remoto):

```powershell
.\node_modules\.bin\cf.cmd d1 migrations apply <DATABASE_UUID> --dir ./migrations
```

2. **Genera el par de claves VAPID**:

```powershell
node scripts/generate-vapid-keys.mjs
```

3. **Configura las claves**:
   - **En desarrollo local (`cf dev`)**: copia `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` y `VAPID_SUBJECT` en `.dev.vars`.
   - **En producción (Cloudflare Workers)**:
     ```powershell
     npx wrangler secret put VAPID_PUBLIC_KEY --name registro-noc
     npx wrangler secret put VAPID_PRIVATE_KEY --name registro-noc
     ```

> [!NOTE]
> Si no se configuran claves VAPID (por ejemplo en XAMPP local), la aplicación activa automáticamente las **notificaciones de escritorio del navegador** (`Notification API`) mientras la pestaña esté abierta.

---

## 6. Compilar y publicar en Cloudflare

1. Ejecuta primero una compilación y simulación de despliegue:

```powershell
.\node_modules\.bin\cf.cmd build
.\node_modules\.bin\cf.cmd deploy --dry-run
```

2. Publica en producción:

```powershell
.\node_modules\.bin\cf.cmd deploy
```

Al finalizar, `cf` mostrará la URL pública generada (`https://registro-noc.<tu-subdominio>.workers.dev`). El namespace KV `CIERRES_KV` para `cierres_jornada.json` se aprovisiona automáticamente en el primer deploy (o puedes fijar un namespace existente con `CLOUDFLARE_CIERRES_KV_ID`). Como el frontend y `/api/*` viven en el mismo origen, en **Configuración de conexión API MySQL** el valor por defecto `api` funciona automáticamente sin configuraciones adicionales.

---

## 7. Seguridad recomendada (Cloudflare Access + Cabeceras HTTP)

- **Cabeceras de seguridad:** [public/_headers](file:///c:/xampp/htdocs/Registro-noc/public/_headers) aplica `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin` y desactiva permisos innecesarios de navegador, además de `Cache-Control: no-cache` en `/` y `/index.html`.
- **Proteger el acceso del NOC (gratis hasta 50 usuarios):**
  1. En el panel de Cloudflare ve a **Zero Trust → Access → Applications → Add an application → Self-hosted**.
  2. Configura el dominio `registro-noc.<tu-subdominio>.workers.dev`.
  3. Crea una política **Allow** con **Emails** o **Emails ending in** autorizando solo al equipo del NOC.
  4. Si solo accederán desde la misma URL, puedes restringir `CORS_ALLOWED_ORIGINS` en [cloudflare.config.ts](file:///c:/xampp/htdocs/Registro-noc/cloudflare.config.ts) al dominio exacto de producción en lugar de `*`.

---

## 8. Monitoreo de cuota gratuita

- **Workers Free:** 100,000 peticiones/día (1 petición cada 8 s por pestaña abierta equivale a ~450 req/hora por analista).
- **D1 Free:** 5 millones de lecturas/día y 100,000 escrituras/día.
- Si aumenta mucho el número de analistas simultáneos, puedes subir `POLL_INTERVAL_MS` en [js/config.js](file:///c:/xampp/htdocs/Registro-noc/js/config.js) de `8000` (8 s) a `15000` o `30000` ms para reducir el consumo a la mitad o cuarta parte.

---

## 9. Respaldo Total en Google Drive y Eliminación de Despliegue (Superadmin)

La pestaña **Gestión → Sistema** (visible y accesible únicamente para el rol **superadmin**) permite respaldar de forma verificada todo el sistema en Google Drive antes de eliminar `CIERRES_KV`, todas las tablas de **D1** y el **Worker** desplegado.

### Destino fijado por defecto

- **Correo destino (`GOOGLE_DRIVE_TARGET_EMAIL`):** `indriagodiego6@gmail.com`
- **Carpeta raíz automática (`GOOGLE_DRIVE_ROOT_FOLDER_NAME`):** `Respaldos Registro-NOC`
- `GOOGLE_DRIVE_FOLDER_ID` es **opcional**: si no se configura, el sistema busca automáticamente la carpeta `Respaldos Registro-NOC` en **Mi Unidad** de `indriagodiego6@gmail.com` (y la crea si no existe).

### Snapshot interno del código fuente

Durante `cf build` se empaqueta automáticamente el archivo `_internal/system-snapshot.zip` (junto con `_internal/system-snapshot.json`) usando [scripts/build-system-snapshot.mjs](file:///c:/xampp/htdocs/Registro-noc/scripts/build-system-snapshot.mjs). Este paquete excluye secretos y está bloqueado con `404` para peticiones públicas en el Worker.

### 1. Crear credenciales OAuth2 de Google Drive

1. Abre [Google Cloud Console](https://console.cloud.google.com/) y crea o selecciona un proyecto.
2. Habilita la API **Google Drive API**.
3. Configura la **pantalla de consentimiento OAuth** y agrega `indriagodiego6@gmail.com` como usuario de prueba (si la app está en modo *Testing*).
4. Ve a **APIs y servicios → Credenciales → Crear credenciales → ID de cliente OAuth**:
   - Guarda `GOOGLE_DRIVE_CLIENT_ID` y `GOOGLE_DRIVE_CLIENT_SECRET`.
5. Autoriza la aplicación **iniciando sesión con la cuenta `indriagodiego6@gmail.com`** usando únicamente el alcance mínimo:

   ```text
   https://www.googleapis.com/auth/drive.file
   ```

6. Intercambia el código de autorización por un *refresh token* (por ejemplo, desde OAuth2 Playground con tus propias credenciales OAuth o tu flujo local) y guarda el valor en `GOOGLE_DRIVE_REFRESH_TOKEN`.

### 2. Crear `CLOUDFLARE_API_TOKEN` y obtener `CLOUDFLARE_ACCOUNT_ID`

1. En el panel de Cloudflare ve a **My Profile → API Tokens → Create Token → Create Custom Token**.
2. Asigna el permiso mínimo requerido:
   - `Account` → `Workers Scripts` → `Edit`
3. Restringe el alcance **Account Resources** únicamente a tu cuenta y guarda el token como `CLOUDFLARE_API_TOKEN`.
4. Copia el **Account ID** desde la vista general de tu cuenta en Cloudflare (o desde el CLI) y guárdalo como `CLOUDFLARE_ACCOUNT_ID`.

### 3. Variables en `.dev.vars` (desarrollo local)

Agrega estas variables al archivo `.dev.vars` (ignorado por Git):

```dotenv
GOOGLE_DRIVE_CLIENT_ID=<TU_CLIENT_ID>
GOOGLE_DRIVE_CLIENT_SECRET=<TU_CLIENT_SECRET>
GOOGLE_DRIVE_REFRESH_TOKEN=<TU_REFRESH_TOKEN>
# Opcional: si se omite, se busca o crea "Respaldos Registro-NOC" automáticamente
# GOOGLE_DRIVE_FOLDER_ID=<ID_DE_CARPETA_OPCIONAL>
CLOUDFLARE_API_TOKEN=<TU_API_TOKEN_MINIMO>
CLOUDFLARE_ACCOUNT_ID=<TU_ACCOUNT_ID>
```

> [!NOTE]
> `GOOGLE_DRIVE_TARGET_EMAIL` (`indriagodiego6@gmail.com`) y `GOOGLE_DRIVE_ROOT_FOLDER_NAME` (`Respaldos Registro-NOC`) ya están definidos en [cloudflare.config.ts](file:///c:/xampp/htdocs/Registro-noc/cloudflare.config.ts).

### 4. Secretos en producción (cuando decidas desplegar)

Registra los secretos con Wrangler (solo cuando vayas a desplegar en producción):

```powershell
npx wrangler secret put GOOGLE_DRIVE_CLIENT_ID --name registro-noc
npx wrangler secret put GOOGLE_DRIVE_CLIENT_SECRET --name registro-noc
npx wrangler secret put GOOGLE_DRIVE_REFRESH_TOKEN --name registro-noc
# Opcional:
# npx wrangler secret put GOOGLE_DRIVE_FOLDER_ID --name registro-noc
npx wrangler secret put CLOUDFLARE_API_TOKEN --name registro-noc
npx wrangler secret put CLOUDFLARE_ACCOUNT_ID --name registro-noc
```
