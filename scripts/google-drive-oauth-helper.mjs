#!/usr/bin/env node
/**
 * Asistente local OAuth2 para obtener GOOGLE_DRIVE_REFRESH_TOKEN
 * verificado contra indriagodiego6@gmail.com y guardarlo en .dev.vars.
 *
 * Uso:
 *   node scripts/google-drive-oauth-helper.mjs
 *   node scripts/google-drive-oauth-helper.mjs --port=3333
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';

const TARGET_EMAIL = 'indriagodiego6@gmail.com';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const DEFAULT_PORT = 3333;
const DEV_VARS_PATH = path.resolve(process.cwd(), '.dev.vars');

function parsePort(argv) {
  for (const arg of argv) {
    const match = /^--port=(\d+)$/.exec(arg);
    if (match) {
      const port = Number.parseInt(match[1], 10);
      if (Number.isInteger(port) && port >= 1024 && port <= 65535) {
        return port;
      }
      console.error(`Puerto inválido: ${match[1]}. Debe estar entre 1024 y 65535.`);
      process.exit(1);
    }
  }
  return DEFAULT_PORT;
}

function parseDotEnv(content) {
  const vars = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim();
    vars[key] = value;
  }
  return vars;
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderHtmlPage({ title, heading, message, ok }) {
  const accent = ok ? '#059669' : '#dc2626';
  const bg = ok ? '#ecfdf5' : '#fef2f2';
  const border = ok ? '#a7f3d0' : '#fecaca';
  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(title)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #f8fafc; display: flex; min-height: 100vh; align-items: center; justify-content: center; margin: 0; padding: 24px; box-sizing: border-box; }
    .card { max-width: 520px; width: 100%; background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 28px; box-shadow: 0 20px 40px rgba(0,0,0,0.35); }
    .badge { display: inline-block; background: ${bg}; color: ${accent}; border: 1px solid ${border}; font-weight: 600; font-size: 13px; padding: 4px 10px; border-radius: 999px; margin-bottom: 12px; }
    h1 { margin: 0 0 12px; font-size: 20px; }
    p { margin: 0; line-height: 1.5; color: #cbd5e1; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${ok ? 'Autorización verificada' : 'Error de autorización'}</div>
    <h1>${escapeHtml(heading)}</h1>
    <p>${escapeHtml(message)}</p>
  </div>
</body>
</html>`;
}

function sendHtml(res, statusCode, page) {
  const body = renderHtmlPage(page);
  res.writeHead(statusCode, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function updateRefreshTokenInDevVars(filePath, refreshToken) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.split(/\r?\n/);
  let replaced = false;

  const updatedLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('#') && /^GOOGLE_DRIVE_REFRESH_TOKEN\s*=/.test(trimmed)) {
      replaced = true;
      return `GOOGLE_DRIVE_REFRESH_TOKEN=${refreshToken}`;
    }
    return line;
  });

  if (!replaced) {
    if (updatedLines.length > 0 && updatedLines[updatedLines.length - 1] !== '') {
      updatedLines.push(`GOOGLE_DRIVE_REFRESH_TOKEN=${refreshToken}`);
    } else if (updatedLines.length > 0) {
      updatedLines.splice(updatedLines.length - 1, 0, `GOOGLE_DRIVE_REFRESH_TOKEN=${refreshToken}`);
    } else {
      updatedLines.push(`GOOGLE_DRIVE_REFRESH_TOKEN=${refreshToken}`);
    }
  }

  fs.writeFileSync(filePath, updatedLines.join(eol), 'utf8');
}

function isValidState(expected, received) {
  if (typeof received !== 'string' || received.length === 0) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(received, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

async function main() {
  const port = parsePort(process.argv.slice(2));

  if (!fs.existsSync(DEV_VARS_PATH)) {
    console.error(`No se encontró el archivo ${DEV_VARS_PATH}.`);
    process.exit(1);
  }

  const vars = parseDotEnv(fs.readFileSync(DEV_VARS_PATH, 'utf8'));
  const clientId = String(vars.GOOGLE_DRIVE_CLIENT_ID || '').trim();
  const clientSecret = String(vars.GOOGLE_DRIVE_CLIENT_SECRET || '').trim();
  const targetEmail = String(vars.GOOGLE_DRIVE_TARGET_EMAIL || TARGET_EMAIL).trim();

  if (!clientId || !clientId.endsWith('.apps.googleusercontent.com')) {
    console.error(
      'Falta GOOGLE_DRIVE_CLIENT_ID válido en .dev.vars (debe terminar en .apps.googleusercontent.com).'
    );
    process.exit(1);
  }
  if (!clientSecret) {
    console.error('Falta GOOGLE_DRIVE_CLIENT_SECRET en .dev.vars.');
    process.exit(1);
  }

  const redirectUri = `http://localhost:${port}/callback`;
  const state = randomBytes(16).toString('hex');

  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', DRIVE_SCOPE);
  authUrl.searchParams.set('access_type', 'offline');
  authUrl.searchParams.set('prompt', 'consent');
  authUrl.searchParams.set('login_hint', targetEmail);
  authUrl.searchParams.set('state', state);

  let handled = false;
  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://localhost:${port}`);
    if (reqUrl.pathname !== '/callback') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Ruta no encontrada. Completa el flujo desde la URL de autorización.');
      return;
    }
    if (handled) {
      res.writeHead(409, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Callback ya procesado.');
      return;
    }

    const oauthError = reqUrl.searchParams.get('error');
    if (oauthError) {
      handled = true;
      console.error(`Autorización rechazada por Google (error: ${oauthError}).`);
      sendHtml(res, 400, {
        ok: false,
        title: 'Error de autorización',
        heading: 'Google rechazó o canceló la autorización',
        message: `Código devuelto: ${oauthError}. No se modificó .dev.vars.`,
      });
      server.close(() => process.exit(1));
      return;
    }

    const receivedState = reqUrl.searchParams.get('state') || '';
    if (!isValidState(state, receivedState)) {
      console.error('Parámetro state inválido (posible solicitud CSRF o pestaña antigua).');
      sendHtml(res, 400, {
        ok: false,
        title: 'State inválido',
        heading: 'No se pudo verificar la sesión OAuth',
        message: 'Abre nuevamente la URL exacta impresa en la terminal. No se modificó .dev.vars.',
      });
      return;
    }

    const code = reqUrl.searchParams.get('code') || '';
    if (!code) {
      handled = true;
      console.error('No se recibió el código de autorización de Google.');
      sendHtml(res, 400, {
        ok: false,
        title: 'Falta código',
        heading: 'No se recibió código de autorización',
        message: 'Intenta ejecutar el asistente nuevamente. No se modificó .dev.vars.',
      });
      server.close(() => process.exit(1));
      return;
    }

    handled = true;
    try {
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }),
      });

      const tokenJson = await tokenRes.json().catch(() => null);
      if (!tokenRes.ok || !tokenJson?.access_token) {
        const errCode = typeof tokenJson?.error === 'string' ? tokenJson.error : `HTTP_${tokenRes.status}`;
        console.error(`Error al intercambiar código por tokens (${errCode}).`);
        sendHtml(res, 502, {
          ok: false,
          title: 'Error de tokens',
          heading: 'Google no aceptó el intercambio de tokens',
          message: `Respuesta: ${errCode}. Verifica GOOGLE_DRIVE_CLIENT_ID y GOOGLE_DRIVE_CLIENT_SECRET en .dev.vars. No se modificó .dev.vars.`,
        });
        server.close(() => process.exit(1));
        return;
      }

      if (!tokenJson.refresh_token) {
        console.error('Google no devolvió refresh_token. Intenta revocar el acceso previo o reintentar con prompt=consent.');
        sendHtml(res, 502, {
          ok: false,
          title: 'Falta refresh_token',
          heading: 'Google no devolvió un Refresh Token',
          message: 'Asegúrate de aprobar el consentimiento completo y vuelve a intentar. No se modificó .dev.vars.',
        });
        server.close(() => process.exit(1));
        return;
      }

      const aboutRes = await fetch(
        'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)',
        {
          headers: { Authorization: `Bearer ${tokenJson.access_token}` },
        }
      );
      const aboutJson = await aboutRes.json().catch(() => null);
      const actualEmail = String(aboutJson?.user?.emailAddress || '').trim();

      if (!aboutRes.ok || !actualEmail) {
        console.error(`No se pudo verificar el correo de Google Drive (HTTP ${aboutRes.status}).`);
        sendHtml(res, 502, {
          ok: false,
          title: 'Error de verificación',
          heading: 'No se pudo verificar la cuenta de Google Drive',
          message: 'Confirma que Google Drive API esté habilitada en tu proyecto. No se modificó .dev.vars.',
        });
        server.close(() => process.exit(1));
        return;
      }

      if (actualEmail.toLowerCase() !== targetEmail.toLowerCase()) {
        console.error(
          `Cuenta incorrecta: se autorizó "${actualEmail}", pero el destino requerido es "${targetEmail}". No se modificó .dev.vars.`
        );
        sendHtml(res, 403, {
          ok: false,
          title: 'Cuenta incorrecta',
          heading: 'La cuenta autorizada no coincide con el destino',
          message: `Autorizaste "${actualEmail}", pero el sistema exige "${targetEmail}". No se modificó .dev.vars.`,
        });
        server.close(() => process.exit(1));
        return;
      }

      updateRefreshTokenInDevVars(DEV_VARS_PATH, String(tokenJson.refresh_token).trim());

      console.log('');
      console.log(`✅ Cuenta verificada: ${actualEmail}`);
      console.log('✅ GOOGLE_DRIVE_REFRESH_TOKEN actualizado correctamente en .dev.vars.');
      console.log(`   Alcance: ${DRIVE_SCOPE}`);
      console.log('   (Los valores secretos no se muestran por seguridad.)');

      sendHtml(res, 200, {
        ok: true,
        title: 'Google Drive configurado',
        heading: 'GOOGLE_DRIVE_REFRESH_TOKEN guardado con éxito',
        message: `Cuenta verificada: ${actualEmail}. Ya puedes cerrar esta pestaña y volver a la terminal.`,
      });
      server.close(() => process.exit(0));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`Error inesperado en el flujo OAuth: ${msg}`);
      sendHtml(res, 500, {
        ok: false,
        title: 'Error inesperado',
        heading: 'Ocurrió un error al completar la autorización',
        message: 'Revisa la salida de la terminal. No se modificó .dev.vars.',
      });
      server.close(() => process.exit(1));
    }
  });

  server.on('error', (err) => {
    console.error(`No se pudo iniciar el servidor local en 127.0.0.1:${port}: ${err.message}`);
    console.error('Puedes probar otro puerto con: node scripts/google-drive-oauth-helper.mjs --port=3334');
    process.exit(1);
  });

  server.listen(port, '127.0.0.1', () => {
    console.log('');
    console.log('=== Asistente OAuth2 local de Google Drive ===');
    console.log(`Destino obligatorio: ${targetEmail}`);
    console.log(`Alcance solicitado:  ${DRIVE_SCOPE}`);
    console.log('');
    console.log('1) Asegúrate de tener agregado este URI en Google Cloud Console');
    console.log('   (Google Auth Platform / Credenciales -> tu Cliente OAuth Web -> URIs de redireccionamiento autorizados):');
    console.log(`   ${redirectUri}`);
    console.log('');
    console.log('2) Abre esta URL en tu navegador e inicia sesión con ' + targetEmail + ':');
    console.log(authUrl.toString());
    console.log('');
    console.log(`Esperando respuesta en ${redirectUri} ... (Ctrl+C para cancelar)`);
  });
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
