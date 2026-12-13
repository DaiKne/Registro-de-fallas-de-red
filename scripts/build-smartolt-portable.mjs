import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = process.cwd();
const BUILD_DIR = path.join(ROOT_DIR, 'dist', 'smartolt-agent-build');
const PORTABLE_DIR = path.join(ROOT_DIR, 'dist', 'smartolt-agent-portable');
const ZIP_PATH = path.join(ROOT_DIR, 'dist', 'smartolt-agent-portable.zip');

const ENTRY_FILE = path.join(ROOT_DIR, 'scripts', 'smartolt-agent-sea-entry.mjs');
const BUNDLE_FILE = path.join(BUILD_DIR, 'bundle.cjs');
const SEA_CONFIG_FILE = path.join(BUILD_DIR, 'sea-config.json');
const OUTPUT_EXE = path.join(PORTABLE_DIR, 'smartolt-agent.exe');

function runBin(binPath, args) {
  execFileSync(binPath, args, {
    cwd: ROOT_DIR,
    stdio: 'inherit',
    shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(binPath),
  });
}

function writeCrlf(filePath, content) {
  const normalized = content.replace(/\r?\n/g, '\r\n');
  fs.writeFileSync(filePath, normalized, 'utf8');
}

function buildPortable() {
  fs.rmSync(BUILD_DIR, { recursive: true, force: true });
  fs.rmSync(PORTABLE_DIR, { recursive: true, force: true });
  fs.rmSync(ZIP_PATH, { force: true });

  fs.mkdirSync(BUILD_DIR, { recursive: true });
  fs.mkdirSync(PORTABLE_DIR, { recursive: true });

  const rolldownBin = path.join(
    ROOT_DIR,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'rolldown.cmd' : 'rolldown'
  );
  if (!fs.existsSync(rolldownBin)) {
    throw new Error(`No se encontró rolldown en ${rolldownBin}`);
  }

  runBin(rolldownBin, [
    '--format',
    'cjs',
    '--platform',
    'node',
    '--file',
    BUNDLE_FILE,
    ENTRY_FILE,
  ]);

  const seaConfig = {
    main: BUNDLE_FILE,
    output: OUTPUT_EXE,
    disableExperimentalSEAWarning: true,
    useCodeCache: false,
  };
  fs.writeFileSync(SEA_CONFIG_FILE, `${JSON.stringify(seaConfig, null, 2)}\n`, 'utf8');

  runBin(process.execPath, ['--build-sea', SEA_CONFIG_FILE]);

  writeCrlf(
    path.join(PORTABLE_DIR, 'iniciar-agente.bat'),
    `@echo off
cd /d "%~dp0"
title Registro-NOC SmartOLT Agent
"%~dp0smartolt-agent.exe" --log-file
if errorlevel 1 (
  echo.
  echo El agente finalizo con errores. Revisa smartolt-agent.log o .env.smartolt-agent
  pause
)
`
  );

  writeCrlf(
    path.join(PORTABLE_DIR, 'iniciar-oculto.vbs'),
    `Option Explicit
Dim fso, shell, dir, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = dir
cmd = """" & dir & "\\smartolt-agent.exe"" --log-file"
shell.Run cmd, 0, False
`
  );

  writeCrlf(
    path.join(PORTABLE_DIR, 'instalar-arranque-windows.bat'),
    `@echo off
setlocal
set "APP_DIR=%~dp0"
if "%APP_DIR:~-1%"=="\\" set "APP_DIR=%APP_DIR:~0,-1%"
set "STARTUP_DIR=%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Startup"
if not exist "%STARTUP_DIR%" mkdir "%STARTUP_DIR%"
set "STARTUP_VBS=%STARTUP_DIR%\\RegistroNOC-SmartOLT-Agent.vbs"

> "%STARTUP_VBS%" (
  echo Option Explicit
  echo Dim shell, target
  echo Set shell = CreateObject^("WScript.Shell"^)
  echo target = """" ^& "%APP_DIR%\\iniciar-oculto.vbs" ^& """"
  echo shell.Run "wscript.exe " ^& target, 0, False
)

wscript.exe "%APP_DIR%\\iniciar-oculto.vbs"
echo Arranque automatico instalado en:
echo   %STARTUP_VBS%
echo El agente SmartOLT ya fue iniciado en segundo plano.
echo Revisa smartolt-agent.log en unos segundos.
if /I not "%~1"=="--silent" pause
`
  );

  writeCrlf(
    path.join(PORTABLE_DIR, 'desinstalar-arranque-windows.bat'),
    `@echo off
setlocal
set "STARTUP_VBS=%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\RegistroNOC-SmartOLT-Agent.vbs"
if exist "%STARTUP_VBS%" (
  del /f /q "%STARTUP_VBS%"
  echo Arranque automatico eliminado.
) else (
  echo No habia arranque automatico instalado.
)
taskkill /IM smartolt-agent.exe /T /F >nul 2>&1
echo Proceso smartolt-agent.exe detenido (si estaba activo).
if /I not "%~1"=="--silent" pause
`
  );

  const exampleEnvSrc = path.join(ROOT_DIR, 'scripts', 'smartolt-agent.env.example');
  if (fs.existsSync(exampleEnvSrc)) {
    fs.copyFileSync(exampleEnvSrc, path.join(PORTABLE_DIR, 'smartolt-agent.env.example'));
  }

  const localEnvSrc = path.join(ROOT_DIR, '.env.smartolt-agent');
  if (fs.existsSync(localEnvSrc)) {
    fs.copyFileSync(localEnvSrc, path.join(PORTABLE_DIR, '.env.smartolt-agent'));
  }

  writeCrlf(
    path.join(PORTABLE_DIR, 'LEEME.txt'),
    `REGISTRO-NOC — AGENTE PORTABLE SMARTOLT
=======================================

1. REQUISITOS EN LA OTRA PC
   - Windows 10/11 conectado a la red WiFi autorizada en SmartOLT.
   - NO necesita instalar Node.js ni dependencias adicionales.
   - El archivo ".env.smartolt-agent" debe estar en esta misma carpeta junto a "smartolt-agent.exe".
     (Si falta, copia "smartolt-agent.env.example" a ".env.smartolt-agent" y rellena tus datos).

2. EJECUCION MANUAL
   - Ventana visible (para ver logs en tiempo real): doble clic en "iniciar-agente.bat".
   - Segundo plano (sin ventana): doble clic en "iniciar-oculto.vbs" (escribe en "smartolt-agent.log").

3. ARRANQUE AUTOMATICO AL INICIAR WINDOWS
   - Doble clic en "instalar-arranque-windows.bat".
   - Para desactivarlo y detener el agente: doble clic en "desinstalar-arranque-windows.bat".

4. IMPORTANTE (SEGURIDAD / ANTI-IPS)
   - Mantener SOLO 1 PC ejecutando el agente al mismo tiempo dentro de la red WiFi.
   - Si mueves esta carpeta a una PC de respaldo, deten primero el agente en la PC anterior.
`
  );

  if (process.platform === 'win32') {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `$ProgressPreference = 'SilentlyContinue'; Compress-Archive -Path '${PORTABLE_DIR}\\*' -DestinationPath '${ZIP_PATH}' -Force`,
      ],
      { stdio: 'inherit' }
    );
  }

  const exeSizeMb = (fs.statSync(OUTPUT_EXE).size / (1024 * 1024)).toFixed(2);
  const zipSizeMb = fs.existsSync(ZIP_PATH)
    ? (fs.statSync(ZIP_PATH).size / (1024 * 1024)).toFixed(2)
    : 'N/A';

  console.log(`PORTABLE_BUILD_OK: exe=${exeSizeMb}MB zip=${zipSizeMb}MB dir=${PORTABLE_DIR}`);
}

buildPortable();
